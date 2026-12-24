import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Calendar, PenTool, Trash2 } from 'lucide-react';
import type { SignerRole } from '@hand-sign/shared';
import type { PdfDocumentHandle } from '../lib/pdf-viewer';
import { formatDateFromIso, formatTodayDateCn } from '../lib/format';

export interface OverlayField {
  id: string;
  role: SignerRole;
  pageIndex: number;
  xRatio: number;
  yRatio: number;
  widthRatio: number;
  heightRatio: number;
  includeDate: boolean;
  signedAt?: string | null;
  imageUrl?: string | null;
}

interface PdfPageOverlayProps {
  pdfDoc: PdfDocumentHandle;
  pageIndex: number;
  fields: OverlayField[];
  /** 编辑模式（发起方步骤 2 拖拽/缩放签名位） */
  editable?: boolean;
  initiatorName: string;
  counterpartyName: string;
  /** 签署模式下房东已画好但尚未提交的预览签名 */
  counterpartyPreviewDataUrl?: string | null;
  onUpdateField?: (id: string, patch: Partial<OverlayField>) => void;
  onDeleteField?: (id: string) => void;
  onClickCounterpartyField?: (fieldId: string) => void;
  /** 给父组件挂 ref 以便“跳到签名处”滚动定位 */
  registerFieldElement?: (id: string, el: HTMLDivElement | null) => void;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

export function PdfPageOverlay({
  pdfDoc,
  pageIndex,
  fields,
  editable = false,
  initiatorName,
  counterpartyName,
  counterpartyPreviewDataUrl,
  onUpdateField,
  onDeleteField,
  onClickCounterpartyField,
  registerFieldElement,
}: PdfPageOverlayProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [aspectRatio, setAspectRatio] = useState(595.28 / 841.89);
  const [renderError, setRenderError] = useState<string | null>(null);

  const dragStateRef = useRef<{
    id: string;
    mode: 'move' | 'resize';
    startX: number;
    startY: number;
    orig: OverlayField;
    rectW: number;
    rectH: number;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    let renderTask: { cancel: () => void } | null = null;

    const renderPage = async () => {
      try {
        setRenderError(null);
        const page = await pdfDoc.getPage(pageIndex + 1);
        if (cancelled) return;
        const baseViewport = page.getViewport({ scale: 1 });
        setAspectRatio(baseViewport.width / baseViewport.height);

        const canvas = canvasRef.current;
        const container = containerRef.current;
        if (!canvas || !container) return;

        const targetCssWidth = Math.max(280, Math.min(container.clientWidth || 720, 960));
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const scale = (targetCssWidth * dpr) / baseViewport.width;
        const viewport = page.getViewport({ scale });

        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);

        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const task = page.render({ canvas, canvasContext: ctx, viewport });
        renderTask = task;
        await task.promise;
      } catch (err) {
        if (!cancelled && (err as { name?: string })?.name !== 'RenderingCancelledException') {
          setRenderError('页面渲染失败，请刷新重试');
        }
      }
    };

    void renderPage();
    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [pdfDoc, pageIndex]);

  const startDrag = (
    e: ReactPointerEvent<HTMLElement>,
    field: OverlayField,
    mode: 'move' | 'resize',
  ) => {
    if (!editable || !containerRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = containerRef.current.getBoundingClientRect();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragStateRef.current = {
      id: field.id,
      mode,
      startX: e.clientX,
      startY: e.clientY,
      orig: field,
      rectW: rect.width,
      rectH: rect.height,
    };
  };

  const handleDragMove = (e: ReactPointerEvent<HTMLElement>) => {
    const drag = dragStateRef.current;
    if (!drag || !onUpdateField) return;
    e.preventDefault();
    const dxRatio = (e.clientX - drag.startX) / drag.rectW;
    const dyRatio = (e.clientY - drag.startY) / drag.rectH;

    if (drag.mode === 'move') {
      onUpdateField(drag.id, {
        xRatio: clamp(drag.orig.xRatio + dxRatio, 0, 1 - drag.orig.widthRatio),
        yRatio: clamp(drag.orig.yRatio + dyRatio, 0, 1 - drag.orig.heightRatio),
      });
    } else {
      onUpdateField(drag.id, {
        widthRatio: clamp(drag.orig.widthRatio + dxRatio, 0.1, 1 - drag.orig.xRatio),
        heightRatio: clamp(drag.orig.heightRatio + dyRatio, 0.04, Math.min(0.25, 1 - drag.orig.yRatio)),
      });
    }
  };

  const endDrag = () => {
    dragStateRef.current = null;
  };

  const pageFields = fields.filter((f) => f.pageIndex === pageIndex);

  return (
    <div className="mx-auto w-full max-w-[820px]">
      <div className="mb-1.5 flex items-center justify-between px-1 text-xs text-[#53606c]">
        <span>第 {pageIndex + 1} 页</span>
      </div>

      <div
        ref={containerRef}
        className="relative w-full overflow-hidden rounded-lg border border-[#d8d5cc] bg-white shadow-sm"
        style={{ aspectRatio: String(aspectRatio) }}
      >
        <canvas ref={canvasRef} className="block h-full w-full" />

        {renderError && (
          <div className="absolute inset-0 flex items-center justify-center bg-white/90 text-sm text-rose-600">
            {renderError}
          </div>
        )}

        {pageFields.map((field) => {
          const isInit = field.role === 'initiator';
          const roleLabel = isInit ? initiatorName : counterpartyName;
          const borderColor = isInit ? 'border-[#0f5c6e]' : 'border-[#c25e00]';
          const bgColor = isInit ? 'bg-[#e6f2f5]/75' : 'bg-[#fff5ea]/80';
          const textColor = isInit ? 'text-[#0f5c6e]' : 'text-[#a34d00]';

          if (editable) {
            return (
              <div
                key={field.id}
                onPointerDown={(e) => startDrag(e, field, 'move')}
                onPointerMove={handleDragMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                className={`absolute flex select-none flex-col items-center justify-center rounded-md border-2 border-dashed ${borderColor} ${bgColor} ${textColor} cursor-move touch-none shadow-sm`}
                style={{
                  left: `${field.xRatio * 100}%`,
                  top: `${field.yRatio * 100}%`,
                  width: `${field.widthRatio * 100}%`,
                  height: `${field.heightRatio * 100}%`,
                }}
              >
                <span className="pointer-events-none truncate px-1 text-[11px] font-semibold sm:text-xs">
                  {roleLabel}
                </span>
                {field.includeDate && (
                  <span className="pointer-events-none text-[10px] opacity-80">含签署日期</span>
                )}

                {/* 顶部悬浮工具按钮 */}
                <div
                  className="absolute -top-8 right-0 flex items-center gap-1 rounded-md border border-[#d8d5cc] bg-white px-1 py-0.5 shadow"
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    title="切换是否附带日期"
                    onClick={() => onUpdateField?.(field.id, { includeDate: !field.includeDate })}
                    className={`rounded p-1 text-xs ${
                      field.includeDate ? 'bg-[#e6f2f5] text-[#0f5c6e]' : 'text-slate-400 hover:bg-slate-100'
                    }`}
                  >
                    <Calendar className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    title="删除签名位"
                    onClick={() => onDeleteField?.(field.id)}
                    className="rounded p-1 text-rose-500 hover:bg-rose-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>

                {/* 右下角缩放手柄 */}
                <div
                  onPointerDown={(e) => startDrag(e, field, 'resize')}
                  onPointerMove={handleDragMove}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                  title="拖动调整大小"
                  className="absolute -right-1.5 -bottom-1.5 h-5 w-5 cursor-nwse-resize touch-none rounded-sm border border-white bg-slate-700/80 shadow"
                />
              </div>
            );
          }

          // 只读 / 房东签署视图
          const hasPreviewImg = isInit ? Boolean(field.imageUrl) : Boolean(counterpartyPreviewDataUrl);
          const dateText = isInit ? formatDateFromIso(field.signedAt) : formatTodayDateCn();

          return (
            <div
              key={field.id}
              ref={(el) => registerFieldElement?.(field.id, el)}
              onClick={() => {
                if (!isInit) onClickCounterpartyField?.(field.id);
              }}
              className={`absolute flex flex-col justify-center rounded-md ${
                isInit
                  ? 'border border-[#0f5c6e]/40 bg-transparent'
                  : hasPreviewImg
                    ? 'cursor-pointer border-2 border-[#c25e00]/70 bg-[#fff5ea]/45'
                    : 'cursor-pointer border-2 border-dashed border-[#c25e00] bg-[#fff5ea]/85 shadow-sm ring-2 ring-[#c25e00]/20'
              }`}
              style={{
                left: `${field.xRatio * 100}%`,
                top: `${field.yRatio * 100}%`,
                width: `${field.widthRatio * 100}%`,
                height: `${field.heightRatio * 100}%`,
              }}
            >
              {isInit && field.imageUrl ? (
                <img
                  src={field.imageUrl}
                  alt={`${initiatorName}签名`}
                  className="h-full w-full object-contain p-0.5"
                />
              ) : !isInit && counterpartyPreviewDataUrl ? (
                <img
                  src={counterpartyPreviewDataUrl}
                  alt="我的签名预览"
                  className="h-full w-full object-contain p-0.5"
                />
              ) : (
                <div className="flex items-center justify-center gap-1 px-1 text-[11px] font-semibold text-[#a34d00] sm:text-xs">
                  <PenTool className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">点此签名</span>
                </div>
              )}

              {field.includeDate && (isInit || counterpartyPreviewDataUrl) && (
                <span className="pointer-events-none absolute top-full left-0 mt-0.5 font-mono-hash text-[9px] leading-none text-slate-700 sm:text-[10px]">
                  {dateText}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
