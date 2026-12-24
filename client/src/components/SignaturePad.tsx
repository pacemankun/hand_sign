import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Check, Eraser, RotateCcw, Smartphone, X } from 'lucide-react';

interface SignaturePadProps {
  /** 每次笔迹变动回调；无笔迹时传 null */
  onChange?: (dataUrl: string | null) => void;
  /** 初始高度（内联模式） */
  height?: number;
  /** 提示水印文案 */
  placeholder?: string;
  /** 启用独立“确认使用此签名”按钮（弹窗模式下常用） */
  onConfirm?: (dataUrl: string) => void;
  /** 弹窗取消按钮 */
  onCancel?: () => void;
  /** 显示横屏放大签字按钮 */
  allowLandscapeFullscreen?: boolean;
  /** 直接进入横屏全屏模式 */
  defaultLandscape?: boolean;
}

interface StrokePoint {
  x: number;
  y: number;
  t: number;
}

/** 裁剪透明画布留白并导出正向 PNG Data URL */
function exportTrimmedPng(sourceCanvas: HTMLCanvasElement): string | null {
  const w = sourceCanvas.width;
  const h = sourceCanvas.height;
  const ctx = sourceCanvas.getContext('2d');
  if (!ctx) return null;
  const data = ctx.getImageData(0, 0, w, h).data;

  let minX = w;
  let minY = h;
  let maxX = 0;
  let maxY = 0;
  let hasInk = false;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const alpha = data[(y * w + x) * 4 + 3];
      if (alpha > 16) {
        hasInk = true;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (!hasInk) return null;

  const pad = Math.round(Math.min(w, h) * 0.04);
  const sx = Math.max(0, minX - pad);
  const sy = Math.max(0, minY - pad);
  const sw = Math.min(w - sx, maxX - minX + pad * 2 + 1);
  const sh = Math.min(h - sy, maxY - minY + pad * 2 + 1);

  const out = document.createElement('canvas');
  out.width = Math.max(1, sw);
  out.height = Math.max(1, sh);
  const outCtx = out.getContext('2d');
  if (!outCtx) return null;
  outCtx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
  return out.toDataURL('image/png');
}

/** 手写签字画板（支持 Pointer Events、平滑笔迹、resize 保留笔迹与手机横屏全屏模式） */
export function SignaturePad({
  onChange,
  height = 190,
  placeholder = '请在此区域用手指或鼠标工整签署姓名',
  onConfirm,
  onCancel,
  allowLandscapeFullscreen = true,
  defaultLandscape = false,
}: SignaturePadProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const lastPointRef = useRef<StrokePoint | null>(null);
  const lastMidRef = useRef<{ x: number; y: number } | null>(null);
  const lastSizeRef = useRef<{ w: number; h: number; landscape: boolean }>({
    w: 0,
    h: 0,
    landscape: defaultLandscape,
  });

  const [hasInk, setHasInk] = useState(false);
  const [landscapeMode, setLandscapeMode] = useState(defaultLandscape);
  /** 内联模式从横屏签字完成后的稳定回显图，避免退出横屏重挂载丢失笔迹 */
  const [savedDataUrl, setSavedDataUrl] = useState<string | null>(null);

  const configureContext = (canvas: HTMLCanvasElement, dpr: number) => {
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#141b24';
    }
    return ctx;
  };

  const resizeCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    // 在 CSS rotate(90deg) 横屏模式下，视觉宽/高与 getBoundingClientRect() 对调
    const logicalW = Math.round(landscapeMode ? rect.height : rect.width);
    const logicalH = Math.round(landscapeMode ? rect.width : rect.height);

    const prev = lastSizeRef.current;
    if (
      prev.landscape === landscapeMode &&
      Math.abs(prev.w - logicalW) <= 2 &&
      Math.abs(prev.h - logicalH) <= 2 &&
      canvas.width > 0 &&
      canvas.height > 0
    ) {
      // 移动端滚动导致地址栏微调时尺寸基本不变，直接跳过保留现有笔迹
      return;
    }

    // 尺寸确有变化时，先保存离屏快照再重设尺寸并等比居中重绘
    let snapshot: HTMLCanvasElement | null = null;
    if (canvas.width > 0 && canvas.height > 0 && prev.landscape === landscapeMode) {
      snapshot = document.createElement('canvas');
      snapshot.width = canvas.width;
      snapshot.height = canvas.height;
      const snapCtx = snapshot.getContext('2d');
      snapCtx?.drawImage(canvas, 0, 0);
    }

    canvas.width = Math.max(1, Math.round(logicalW * dpr));
    canvas.height = Math.max(1, Math.round(logicalH * dpr));
    lastSizeRef.current = { w: logicalW, h: logicalH, landscape: landscapeMode };

    const ctx = configureContext(canvas, dpr);
    if (snapshot && ctx && hasInk) {
      const scale = Math.min(logicalW / (prev.w || logicalW), logicalH / (prev.h || logicalH));
      const drawW = (prev.w || logicalW) * scale;
      const drawH = (prev.h || logicalH) * scale;
      ctx.drawImage(snapshot, (logicalW - drawW) / 2, (logicalH - drawH) / 2, drawW, drawH);
    }
  }, [landscapeMode, hasInk]);

  useEffect(() => {
    if (savedDataUrl && !landscapeMode) return;
    const timer = requestAnimationFrame(resizeCanvas);
    window.addEventListener('resize', resizeCanvas);
    return () => {
      cancelAnimationFrame(timer);
      window.removeEventListener('resize', resizeCanvas);
    };
  }, [resizeCanvas, savedDataUrl, landscapeMode]);

  // 横屏全屏模式锁定底层页面滚动
  useEffect(() => {
    if (!landscapeMode) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [landscapeMode]);

  /** 将指针坐标转换到画布局部逻辑坐标（兼容 CSS rotate(90deg) 横屏模式） */
  const getPoint = (e: ReactPointerEvent<HTMLCanvasElement>): StrokePoint => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    if (landscapeMode) {
      // 元素顺时针旋转 90° 后：画布 +X 对应屏幕 +Y，画布 +Y 对应屏幕 -X
      return {
        x: e.clientY - rect.top,
        y: rect.right - e.clientX,
        t: Date.now(),
      };
    }
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      t: Date.now(),
    };
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);
    const p = getPoint(e);
    drawingRef.current = true;
    lastPointRef.current = p;
    lastMidRef.current = { x: p.x, y: p.y };

    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.beginPath();
      ctx.fillStyle = '#141b24';
      ctx.arc(p.x, p.y, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
    if (!hasInk) setHasInk(true);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    e.preventDefault();
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    const prev = lastPointRef.current;
    const prevMid = lastMidRef.current;
    if (!ctx || !prev || !prevMid) return;

    const curr = getPoint(e);
    const dx = curr.x - prev.x;
    const dy = curr.y - prev.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 1.2) return;

    const dt = Math.max(1, curr.t - prev.t);
    const speed = dist / dt;
    // 根据书写速度平滑微调笔锋粗细
    const lineWidth = Math.max(2.1, Math.min(4.4, 4.2 - speed * 1.4));

    const mid = { x: (prev.x + curr.x) / 2, y: (prev.y + curr.y) / 2 };
    ctx.beginPath();
    ctx.moveTo(prevMid.x, prevMid.y);
    ctx.quadraticCurveTo(prev.x, prev.y, mid.x, mid.y);
    ctx.lineWidth = lineWidth;
    ctx.strokeStyle = '#141b24';
    ctx.stroke();

    lastPointRef.current = curr;
    lastMidRef.current = mid;
  };

  const finishStroke = () => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    lastPointRef.current = null;
    lastMidRef.current = null;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const exported = exportTrimmedPng(canvas);
    setHasInk(Boolean(exported));
    if (!landscapeMode) {
      onChange?.(exported);
    }
  };

  const handleClear = () => {
    setSavedDataUrl(null);
    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.restore();
      }
    }
    setHasInk(false);
    onChange?.(null);
  };

  const handleConfirmClick = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const exported = exportTrimmedPng(canvas);
    if (!exported) return;
    if (onConfirm) {
      onConfirm(exported);
    } else {
      setSavedDataUrl(exported);
      setHasInk(true);
      onChange?.(exported);
      setLandscapeMode(false);
    }
  };

  const enterLandscape = () => {
    lastSizeRef.current = { w: 0, h: 0, landscape: true };
    setHasInk(false);
    setLandscapeMode(true);
  };

  const exitLandscapeCancel = () => {
    lastSizeRef.current = { w: 0, h: 0, landscape: false };
    setHasInk(Boolean(savedDataUrl));
    setLandscapeMode(false);
    if (defaultLandscape) onCancel?.();
  };

  // 横屏全屏签字界面
  if (landscapeMode) {
    return (
      <div className="fixed inset-0 z-[70] bg-[#101820]/80">
        <div className="landscape-pad-rotated flex flex-col bg-white p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-medium text-[#17222b]">
              <Smartphone className="h-4 w-4 rotate-90 text-[#0f5c6e]" />
              横屏手写签名（签完自动转回正向）
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleClear}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-[#d6d3ca] bg-white px-3.5 text-sm font-medium text-slate-700 active:bg-slate-100"
              >
                <Eraser className="h-4 w-4" />
                重写
              </button>
              <button
                type="button"
                onClick={exitLandscapeCancel}
                className="inline-flex h-10 items-center gap-1 rounded-lg border border-[#d6d3ca] bg-white px-3 text-sm text-slate-600 active:bg-slate-100"
              >
                <X className="h-4 w-4" />
                取消
              </button>
              <button
                type="button"
                disabled={!hasInk}
                onClick={handleConfirmClick}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-[#0f5c6e] px-5 text-sm font-medium text-white disabled:opacity-40 active:bg-[#0b4654]"
              >
                <Check className="h-4 w-4" />
                完成签名
              </button>
            </div>
          </div>

          <div className="relative flex-1 overflow-hidden rounded-xl border-2 border-dashed border-[#cfd6dc] bg-[#faf9f6]">
            {!hasInk && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-base text-slate-400">
                请横握手机，在此工整签字
              </div>
            )}
            <canvas
              ref={canvasRef}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={finishStroke}
              onPointerCancel={finishStroke}
              className="sign-canvas block h-full w-full cursor-crosshair"
            />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2.5">
      <div
        className="relative overflow-hidden rounded-xl border-2 border-dashed border-[#cfd6dc] bg-[#faf9f6]"
        style={{ height }}
      >
        {savedDataUrl ? (
          <img
            src={savedDataUrl}
            alt="已手写签名预览"
            className="h-full w-full object-contain p-3"
          />
        ) : (
          <>
            {!hasInk && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center px-4 text-center text-sm text-slate-400">
                {placeholder}
              </div>
            )}
            <canvas
              ref={canvasRef}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={finishStroke}
              onPointerCancel={finishStroke}
              className="sign-canvas block h-full w-full cursor-crosshair"
            />
          </>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleClear}
            className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-[#d6d3ca] bg-white px-3.5 text-sm font-medium text-slate-700 transition hover:bg-slate-50 active:bg-slate-100"
          >
            <RotateCcw className="h-4 w-4" />
            清空重写
          </button>
          {allowLandscapeFullscreen && (
            <button
              type="button"
              onClick={enterLandscape}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-[#0f5c6e]/30 bg-[#e6f2f5] px-3.5 text-sm font-medium text-[#0f5c6e] transition hover:bg-[#d7ebf0]"
            >
              <Smartphone className="h-4 w-4 rotate-90" />
              横屏大屏签字
            </button>
          )}
        </div>

        {(onCancel || onConfirm) && (
          <div className="flex items-center gap-2">
            {onCancel && (
              <button
                type="button"
                onClick={onCancel}
                className="inline-flex h-10 items-center rounded-lg border border-[#d6d3ca] bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                取消
              </button>
            )}
            {onConfirm && (
              <button
                type="button"
                disabled={!hasInk}
                onClick={handleConfirmClick}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-[#0f5c6e] px-5 text-sm font-medium text-white transition hover:bg-[#0b4654] disabled:opacity-40"
              >
                <Check className="h-4 w-4" />
                使用此签名
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
