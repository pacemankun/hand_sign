import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  Copy,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  Lock,
  MessageSquare,
  Plus,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  DEFAULT_COUNTERPARTY_NAME,
  DEFAULT_EXPIRE_DAYS,
  DEFAULT_INITIATOR_NAME,
  type AppConfig,
  type PrepareEnvelopeResponse,
  type PublishEnvelopeResponse,
  type SignerRole,
} from '@hand-sign/shared';
import {
  ApiClientError,
  fetchConfig,
  prepareEnvelope,
  publishEnvelope,
  verifyAdminPasscode,
} from '../lib/api';
import { preprocessContractImage } from '../lib/image-preprocess';
import { loadPdfDocument, type PdfDocumentHandle } from '../lib/pdf-viewer';
import { copyToClipboard } from '../lib/format';
import { SignaturePad } from '../components/SignaturePad';
import { PdfPageOverlay, type OverlayField } from '../components/PdfPageOverlay';

interface SelectedImageItem {
  id: string;
  file: File;
  previewUrl: string;
}

export function CreateWizardPage({ navigate }: { navigate: (to: string) => void }) {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [adminInput, setAdminInput] = useState('');
  const [authError, setAuthError] = useState('');
  const [authLoading, setAuthLoading] = useState(false);

  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [errorMsg, setErrorMsg] = useState('');
  const [busyMsg, setBusyMsg] = useState('');

  // 步骤 1：上传文件
  const [uploadMode, setUploadMode] = useState<'none' | 'pdf' | 'images'>('none');
  const [selectedPdf, setSelectedPdf] = useState<File | null>(null);
  const [selectedImages, setSelectedImages] = useState<SelectedImageItem[]>([]);
  const selectedImagesRef = useRef<SelectedImageItem[]>([]);
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // 标准化后的草稿
  const [draft, setDraft] = useState<PrepareEnvelopeResponse | null>(null);
  const [pdfDoc, setPdfDoc] = useState<PdfDocumentHandle | null>(null);

  // 步骤 2：角色与签名框
  const [initiatorName, setInitiatorName] = useState(DEFAULT_INITIATOR_NAME);
  const [counterpartyName, setCounterpartyName] = useState(DEFAULT_COUNTERPARTY_NAME);
  const [activePage, setActivePage] = useState(0);
  const [fields, setFields] = useState<OverlayField[]>([]);

  // 步骤 3：发布信息与发起方签名
  const [title, setTitle] = useState('');
  const [counterpartyPasscode, setCounterpartyPasscode] = useState('');
  const [expireDays, setExpireDays] = useState(DEFAULT_EXPIRE_DAYS);
  const [signatureDataUrl, setSignatureDataUrl] = useState<string | null>(null);

  // 步骤 4：发布结果
  const [published, setPublished] = useState<PublishEnvelopeResponse | null>(null);
  const [copiedKey, setCopiedKey] = useState<'sign' | 'share' | 'admin' | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const cfg = await fetchConfig();
        setConfig(cfg);
        setExpireDays(cfg.defaultExpireDays);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : '加载配置失败');
      }
    })();
  }, []);

  useEffect(() => {
    selectedImagesRef.current = selectedImages;
  }, [selectedImages]);

  useEffect(() => {
    return () => {
      selectedImagesRef.current.forEach((item) => URL.revokeObjectURL(item.previewUrl));
    };
  }, []);

  const handleAdminUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminInput.trim()) return;
    setAuthLoading(true);
    setAuthError('');
    try {
      await verifyAdminPasscode(adminInput.trim());
      setConfig((prev) => (prev ? { ...prev, adminAuthenticated: true } : prev));
      setAdminInput('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : '验证失败');
    } finally {
      setAuthLoading(false);
    }
  };

  const ingestFiles = (incoming: FileList | File[]) => {
    setErrorMsg('');
    const list = Array.from(incoming);
    if (list.length === 0) return;

    const isPdf = (f: File) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
    const isImg = (f: File) => /^image\/(jpeg|png)$/i.test(f.type) || /\.(jpe?g|png)$/i.test(f.name);

    const pdfs = list.filter(isPdf);
    const imgs = list.filter(isImg);

    if (pdfs.length === 0 && imgs.length === 0) {
      setErrorMsg('仅支持上传 PDF、JPG 或 PNG 文件。如为 Word 文档，请先另存为 PDF 再上传。');
      return;
    }
    if (pdfs.length > 0 && (pdfs.length > 1 || imgs.length > 0)) {
      setErrorMsg('每次可上传 1 份 PDF，或多张 JPG/PNG 合同照片（不支持混传）。');
      return;
    }

    if (pdfs.length === 1) {
      selectedImages.forEach((item) => URL.revokeObjectURL(item.previewUrl));
      setSelectedImages([]);
      setSelectedPdf(pdfs[0]);
      setUploadMode('pdf');
      return;
    }

    // 追加图片
    setSelectedPdf(null);
    setUploadMode('images');
    const newItems: SelectedImageItem[] = imgs.map((file) => ({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      file,
      previewUrl: URL.createObjectURL(file),
    }));
    setSelectedImages((prev) => [...prev, ...newItems]);
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) ingestFiles(e.target.files);
    e.target.value = '';
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files) ingestFiles(e.dataTransfer.files);
  };

  const moveImage = (idx: number, delta: -1 | 1) => {
    setSelectedImages((prev) => {
      const target = idx + delta;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  };

  const removeImage = (id: string) => {
    setSelectedImages((prev) => {
      const found = prev.find((i) => i.id === id);
      if (found) URL.revokeObjectURL(found.previewUrl);
      const next = prev.filter((i) => i.id !== id);
      if (next.length === 0) setUploadMode('none');
      return next;
    });
  };

  const handlePrepare = async () => {
    setErrorMsg('');
    try {
      let uploadFiles: File[] = [];
      if (uploadMode === 'pdf' && selectedPdf) {
        uploadFiles = [selectedPdf];
      } else if (uploadMode === 'images' && selectedImages.length > 0) {
        setBusyMsg(`正在优化图片方向与清晰度（共 ${selectedImages.length} 张）...`);
        const processed: File[] = [];
        for (const item of selectedImages) {
          processed.push(await preprocessContractImage(item.file));
        }
        uploadFiles = processed;
      } else {
        setErrorMsg('请先选择需要签署的 PDF 或合同照片。');
        return;
      }

      setBusyMsg('正在上传并标准化合同文档...');
      const res = await prepareEnvelope(uploadFiles);
      setDraft(res);
      setTitle(res.originalFilename.replace(/\.pdf$/i, ''));

      setBusyMsg('正在加载合同预览...');
      const loaded = await loadPdfDocument(`/api/envelopes/${encodeURIComponent(res.id)}/original.pdf`);
      setPdfDoc(loaded);
      const lastPage = Math.max(0, res.pageCount - 1);
      setActivePage(lastPage);

      // 默认在最后一页底部预置双方各 1 个签名位，减少操作步骤
      setFields([
        {
          id: `f-init-${Date.now()}`,
          role: 'initiator',
          pageIndex: lastPage,
          xRatio: 0.1,
          yRatio: 0.78,
          widthRatio: 0.28,
          heightRatio: 0.085,
          includeDate: true,
        },
        {
          id: `f-counter-${Date.now() + 1}`,
          role: 'counterparty',
          pageIndex: lastPage,
          xRatio: 0.6,
          yRatio: 0.78,
          widthRatio: 0.28,
          heightRatio: 0.085,
          includeDate: true,
        },
      ]);
      setStep(2);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        setConfig((prev) => (prev ? { ...prev, adminAuthenticated: false } : prev));
      }
      setErrorMsg(err instanceof Error ? err.message : '上传处理失败，请重试');
    } finally {
      setBusyMsg('');
    }
  };

  const addField = (role: SignerRole) => {
    const offset = (fields.filter((f) => f.pageIndex === activePage).length % 4) * 0.03;
    setFields((prev) => [
      ...prev,
      {
        id: `f-${role}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        role,
        pageIndex: activePage,
        xRatio: role === 'initiator' ? Math.min(0.68, 0.12 + offset) : Math.min(0.68, 0.56 - offset),
        yRatio: Math.min(0.84, 0.62 + offset),
        widthRatio: 0.26,
        heightRatio: 0.085,
        includeDate: true,
      },
    ]);
  };

  const updateField = (id: string, patch: Partial<OverlayField>) => {
    setFields((prev) => prev.map((f) => (f.id === id ? { ...f, ...patch } : f)));
  };

  const deleteField = (id: string) => {
    setFields((prev) => prev.filter((f) => f.id !== id));
  };

  const initCount = fields.filter((f) => f.role === 'initiator').length;
  const counterCount = fields.filter((f) => f.role === 'counterparty').length;

  const handlePublish = async () => {
    if (!draft) return;
    setErrorMsg('');
    if (!title.trim()) {
      setErrorMsg('请填写合同标题');
      return;
    }
    const cleanPass = counterpartyPasscode.trim();
    if (cleanPass && !/^[A-Za-z0-9]{4,6}$/.test(cleanPass)) {
      setErrorMsg('查看口令须为 4~6 位数字或字母（不需要可留空）');
      return;
    }
    if (!signatureDataUrl) {
      setErrorMsg('请先在下方手写签名画板中签好您的姓名');
      return;
    }

    setBusyMsg('正在生成专属签署链接...');
    try {
      const res = await publishEnvelope(draft.id, {
        title: title.trim(),
        initiatorName: initiatorName.trim() || DEFAULT_INITIATOR_NAME,
        counterpartyName: counterpartyName.trim() || DEFAULT_COUNTERPARTY_NAME,
        counterpartyPasscode: cleanPass || undefined,
        expireDays,
        fields: fields.map((f) => ({
          role: f.role,
          pageIndex: f.pageIndex,
          xRatio: f.xRatio,
          yRatio: f.yRatio,
          widthRatio: f.widthRatio,
          heightRatio: f.heightRatio,
          includeDate: f.includeDate,
        })),
        signatureDataUrl,
      });
      setPublished(res);
      setStep(4);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '发布失败，请重试');
    } finally {
      setBusyMsg('');
    }
  };

  const handleCopy = async (key: 'sign' | 'share' | 'admin', value: string) => {
    const ok = await copyToClipboard(value);
    if (ok) {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    }
  };

  // 加载配置中
  if (!config) {
    return (
      <div className="flex min-h-screen items-center justify-center p-6 text-sm text-[#53606c]">
        {errorMsg || '正在加载服务配置...'}
      </div>
    );
  }

  // 全局发起口令门禁
  if (config.adminPasscodeRequired && !config.adminAuthenticated) {
    return (
      <div className="flex min-h-screen items-center justify-center p-4">
        <div className="w-full max-w-sm rounded-2xl border border-[#e3e1da] bg-white p-6 shadow-sm">
          <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-[#e6f2f5] text-[#0f5c6e]">
            <Lock className="h-6 w-6" />
          </div>
          <h1 className="text-xl font-semibold text-[#17222b]">HandSign 发起验证</h1>
          <p className="mt-1.5 text-sm leading-relaxed text-[#53606c]">
            此实例已开启发起口令保护。请输入管理口令后上传合同并发起双签。
          </p>
          <form onSubmit={handleAdminUnlock} className="mt-5 space-y-3">
            <input
              type="password"
              value={adminInput}
              onChange={(e) => setAdminInput(e.target.value)}
              placeholder="请输入管理口令"
              autoFocus
              className="h-11 w-full rounded-xl border border-[#d6d3ca] px-3.5 text-sm outline-none transition focus:border-[#0f5c6e] focus:ring-2 focus:ring-[#0f5c6e]/15"
            />
            {authError && <p className="text-xs text-rose-600">{authError}</p>}
            <button
              type="submit"
              disabled={authLoading || !adminInput.trim()}
              className="h-11 w-full rounded-xl bg-[#0f5c6e] text-sm font-medium text-white transition hover:bg-[#0b4654] disabled:opacity-50"
            >
              {authLoading ? '验证中...' : '解锁并开始'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen pb-14">
      {/* 顶部栏 */}
      <header className="sticky top-0 z-30 border-b border-[#e3e1da] bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#0f5c6e] text-sm font-bold text-white">
              签
            </div>
            <div>
              <div className="text-sm font-semibold leading-none text-[#17222b]">HandSign</div>
              <div className="mt-0.5 text-[11px] text-[#53606c]">精简版在线电子双签</div>
            </div>
          </div>

          {step <= 3 && (
            <div className="flex items-center gap-1.5 text-xs font-medium sm:gap-2">
              {[
                { num: 1, label: '上传合同' },
                { num: 2, label: '摆放签名位' },
                { num: 3, label: '签字发链接' },
              ].map((s) => (
                <div
                  key={s.num}
                  className={`flex items-center gap-1 rounded-full px-2.5 py-1 ${
                    step === s.num
                      ? 'bg-[#e6f2f5] text-[#0f5c6e]'
                      : step > s.num
                        ? 'text-emerald-700'
                        : 'text-slate-400'
                  }`}
                >
                  <span
                    className={`flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-bold ${
                      step === s.num
                        ? 'bg-[#0f5c6e] text-white'
                        : step > s.num
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-200 text-slate-600'
                    }`}
                  >
                    {s.num}
                  </span>
                  <span className="hidden sm:inline">{s.label}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 pt-6">
        {errorMsg && (
          <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
            {errorMsg}
          </div>
        )}

        {/* 步骤 1：上传合同 */}
        {step === 1 && (
          <div className="mx-auto max-w-2xl space-y-5">
            <div>
              <h1 className="text-2xl font-semibold text-[#17222b]">发起在线合同双签</h1>
              <p className="mt-1.5 text-sm text-[#53606c]">
                上传内容已定稿的合同或文件，您先签字并生成专属签署链接，对方在手机或电脑点开即可直接签署。
              </p>
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              className={`cursor-pointer rounded-2xl border-2 border-dashed bg-white p-8 text-center transition ${
                dragging
                  ? 'border-[#0f5c6e] bg-[#e6f2f5]/40'
                  : 'border-[#d3d0c7] hover:border-[#0f5c6e]/60'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,application/pdf,image/jpeg,image/png,.jpg,.jpeg,.png"
                multiple
                onChange={handleFileChange}
                className="hidden"
              />
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-[#e6f2f5] text-[#0f5c6e]">
                <Upload className="h-6 w-6" />
              </div>
              <p className="mt-3 text-sm font-medium text-[#17222b]">
                点击选择或拖拽上传 PDF / 多张合同照片
              </p>
              <p className="mt-1 text-xs text-[#53606c]">
                支持单份 PDF，或多张 JPG/PNG 图片自动合并（单文件 ≤ {config.maxFileSizeMb}MB，最多 {config.maxPages} 页）
              </p>
            </div>

            <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs leading-relaxed text-amber-900">
              温馨提示：上传文件需为<strong>内容已定稿</strong>的版本；如为 Word（.docx）文件，请先另存/导出为 PDF 再上传，避免跨设备排版错位。
            </div>

            {uploadMode === 'pdf' && selectedPdf && (
              <div className="flex items-center justify-between rounded-xl border border-[#e3e1da] bg-white px-4 py-3">
                <div className="flex min-w-0 items-center gap-3">
                  <FileText className="h-5 w-5 shrink-0 text-[#0f5c6e]" />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-[#17222b]">
                      {selectedPdf.name}
                    </div>
                    <div className="text-xs text-[#53606c]">
                      {(selectedPdf.size / (1024 * 1024)).toFixed(2)} MB
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedPdf(null);
                    setUploadMode('none');
                  }}
                  className="rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-rose-600"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            )}

            {uploadMode === 'images' && selectedImages.length > 0 && (
              <div className="space-y-2 rounded-2xl border border-[#e3e1da] bg-white p-4">
                <div className="flex items-center justify-between text-xs text-[#53606c]">
                  <span>已选择 {selectedImages.length} 张图片（将按此顺序拼成 PDF）</span>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="font-medium text-[#0f5c6e] hover:underline"
                  >
                    + 继续追加图片
                  </button>
                </div>
                <div className="divide-y divide-[#efede8]">
                  {selectedImages.map((item, idx) => (
                    <div key={item.id} className="flex items-center gap-3 py-2.5">
                      <img
                        src={item.previewUrl}
                        alt={item.file.name}
                        className="h-14 w-11 rounded border border-[#e3e1da] object-cover"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium text-[#17222b]">
                          第 {idx + 1} 页 · {item.file.name}
                        </div>
                        <div className="text-xs text-[#53606c]">
                          {(item.file.size / (1024 * 1024)).toFixed(2)} MB
                        </div>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => moveImage(idx, -1)}
                          className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 disabled:opacity-30"
                          title="上移"
                        >
                          <ArrowUp className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === selectedImages.length - 1}
                          onClick={() => moveImage(idx, 1)}
                          className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 disabled:opacity-30"
                          title="下移"
                        >
                          <ArrowDown className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => removeImage(item.id)}
                          className="rounded-lg p-2 text-rose-500 hover:bg-rose-50"
                          title="移除"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="button"
                disabled={uploadMode === 'none' || Boolean(busyMsg)}
                onClick={handlePrepare}
                className="inline-flex h-11 items-center gap-2 rounded-xl bg-[#0f5c6e] px-6 text-sm font-medium text-white transition hover:bg-[#0b4654] disabled:opacity-45"
              >
                {busyMsg ? (
                  busyMsg
                ) : (
                  <>
                    下一步：摆放签名位
                    <ArrowRight className="h-4 w-4" />
                  </>
                )}
              </button>
            </div>

            <div className="flex items-center justify-center gap-2 pt-4 text-xs text-[#6c7781]">
              <ShieldCheck className="h-4 w-4 text-[#0f5c6e]" />
              本地自签名防篡改存证 · 适合各类合同、协议、确认函与收据在线双签
            </div>
          </div>
        )}

        {/* 步骤 2：摆放签名位置 */}
        {step === 2 && draft && pdfDoc && (
          <div className="space-y-4">
            <div className="flex flex-col gap-3 rounded-2xl border border-[#e3e1da] bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
                <label className="flex items-center gap-1.5 text-xs text-[#53606c]">
                  <span className="h-2.5 w-2.5 rounded-full bg-[#0f5c6e]" />
                  我方：
                  <input
                    value={initiatorName}
                    onChange={(e) => setInitiatorName(e.target.value)}
                    className="h-9 w-28 rounded-lg border border-[#d6d3ca] px-2 text-xs font-medium text-[#17222b] outline-none focus:border-[#0f5c6e]"
                  />
                </label>
                <label className="flex items-center gap-1.5 text-xs text-[#53606c]">
                  <span className="h-2.5 w-2.5 rounded-full bg-[#c25e00]" />
                  对方：
                  <input
                    value={counterpartyName}
                    onChange={(e) => setCounterpartyName(e.target.value)}
                    className="h-9 w-28 rounded-lg border border-[#d6d3ca] px-2 text-xs font-medium text-[#17222b] outline-none focus:border-[#c25e00]"
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => addField('initiator')}
                  className="inline-flex h-10 items-center gap-1 rounded-lg border border-[#0f5c6e]/40 bg-[#e6f2f5] px-3 text-xs font-medium text-[#0f5c6e] hover:bg-[#d7ebf0]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  加我方签名位（{initCount}）
                </button>
                <button
                  type="button"
                  onClick={() => addField('counterparty')}
                  className="inline-flex h-10 items-center gap-1 rounded-lg border border-[#c25e00]/40 bg-[#fff5ea] px-3 text-xs font-medium text-[#a34d00] hover:bg-[#ffe8cf]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  加对方签名位（{counterCount}）
                </button>
              </div>
            </div>

            {draft.pageCount > 1 && (
              <div className="flex flex-wrap items-center justify-center gap-1.5">
                {Array.from({ length: draft.pageCount }, (_, i) => {
                  const hasFields = fields.some((f) => f.pageIndex === i);
                  return (
                    <button
                      key={i}
                      type="button"
                      onClick={() => setActivePage(i)}
                      className={`h-9 rounded-lg border px-3 text-xs font-medium transition ${
                        activePage === i
                          ? 'border-[#0f5c6e] bg-[#0f5c6e] text-white'
                          : 'border-[#d6d3ca] bg-white text-[#53606c] hover:bg-slate-50'
                      }`}
                    >
                      第 {i + 1} 页{hasFields ? ' •' : ''}
                    </button>
                  );
                })}
              </div>
            )}

            <p className="text-center text-xs text-[#53606c]">
              拖动签名框调整位置，拖动右下角黑点调整大小；点击签名框上方日历图标可开关附带日期
            </p>

            <PdfPageOverlay
              pdfDoc={pdfDoc}
              pageIndex={activePage}
              fields={fields}
              editable
              initiatorName={initiatorName || DEFAULT_INITIATOR_NAME}
              counterpartyName={counterpartyName || DEFAULT_COUNTERPARTY_NAME}
              onUpdateField={updateField}
              onDeleteField={deleteField}
            />

            <div className="flex items-center justify-between pt-2">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="inline-flex h-11 items-center gap-1.5 rounded-xl border border-[#d6d3ca] bg-white px-5 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                <ArrowLeft className="h-4 w-4" />
                重新上传
              </button>
              <button
                type="button"
                disabled={initCount < 1 || counterCount < 1}
                onClick={() => {
                  setErrorMsg('');
                  setStep(3);
                }}
                className="inline-flex h-11 items-center gap-2 rounded-xl bg-[#0f5c6e] px-6 text-sm font-medium text-white hover:bg-[#0b4654] disabled:opacity-45"
              >
                下一步：我先签字
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {/* 步骤 3：配置与发起方先签 */}
        {step === 3 && draft && (
          <div className="mx-auto max-w-2xl space-y-5">
            <div>
              <h2 className="text-xl font-semibold text-[#17222b]">填写合同信息并先签字</h2>
              <p className="mt-1 text-sm text-[#53606c]">
                您的签名将同步应用到全部 {initCount} 处「{initiatorName}」签名位；完成后生成对方专属签署链接。
              </p>
            </div>

            <div className="space-y-4 rounded-2xl border border-[#e3e1da] bg-white p-5">
              <div>
                <label className="mb-1.5 block text-sm font-medium text-[#17222b]">合同标题</label>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  maxLength={100}
                  placeholder="例如：合作协议 / 项目确认单"
                  className="h-11 w-full rounded-xl border border-[#d6d3ca] px-3.5 text-sm outline-none focus:border-[#0f5c6e] focus:ring-2 focus:ring-[#0f5c6e]/15"
                />
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-sm font-medium text-[#17222b]">
                    查看口令（可选）
                  </label>
                  <input
                    value={counterpartyPasscode}
                    onChange={(e) => setCounterpartyPasscode(e.target.value)}
                    maxLength={6}
                    placeholder="4~6 位数字或字母，留空免密"
                    className="h-11 w-full rounded-xl border border-[#d6d3ca] px-3.5 text-sm outline-none focus:border-[#0f5c6e] focus:ring-2 focus:ring-[#0f5c6e]/15"
                  />
                  <p className="mt-1 text-[11px] text-[#53606c]">
                    为保护隐私，一键复制的微信文案中不会包含明文口令。
                  </p>
                </div>

                <div>
                  <label className="mb-1.5 block text-sm font-medium text-[#17222b]">
                    链接有效期（天）
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={30}
                    value={expireDays}
                    onChange={(e) => setExpireDays(Math.max(1, Math.min(30, Number(e.target.value) || 7)))}
                    className="h-11 w-full rounded-xl border border-[#d6d3ca] px-3.5 text-sm outline-none focus:border-[#0f5c6e] focus:ring-2 focus:ring-[#0f5c6e]/15"
                  />
                </div>
              </div>
            </div>

            <div className="rounded-2xl border border-[#e3e1da] bg-white p-5">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[#17222b]">
                  {initiatorName}手写签名
                </h3>
                {signatureDataUrl && (
                  <span className="text-xs font-medium text-emerald-700">已录入签名</span>
                )}
              </div>
              <SignaturePad
                onChange={setSignatureDataUrl}
                height={190}
                placeholder="请在此区域签写您的姓名"
              />
            </div>

            <div className="flex items-center justify-between pt-1">
              <button
                type="button"
                onClick={() => setStep(2)}
                className="inline-flex h-11 items-center gap-1.5 rounded-xl border border-[#d6d3ca] bg-white px-5 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                <ArrowLeft className="h-4 w-4" />
                返回调整位置
              </button>
              <button
                type="button"
                disabled={Boolean(busyMsg) || !signatureDataUrl}
                onClick={handlePublish}
                className="inline-flex h-11 items-center gap-2 rounded-xl bg-[#0f5c6e] px-6 text-sm font-medium text-white transition hover:bg-[#0b4654] disabled:opacity-45"
              >
                {busyMsg || '确认签字并生成专属链接'}
              </button>
            </div>
          </div>
        )}

        {/* 步骤 4：发布成功 */}
        {step === 4 && published && (
          <div className="mx-auto max-w-2xl space-y-5">
            <div className="rounded-2xl border border-emerald-200 bg-white p-6 text-center shadow-sm">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
                <CheckCircle2 className="h-8 w-8" />
              </div>
              <h2 className="mt-3 text-xl font-semibold text-[#17222b]">已生成专属签署链接</h2>
              <p className="mt-1 text-sm text-[#53606c]">
                您的签名已登记。把下方链接或文案发到微信里，对方打开即可免登录直接签字。
              </p>
            </div>

            <div className="space-y-3 rounded-2xl border border-[#e3e1da] bg-white p-5">
              <div className="text-sm font-semibold text-[#17222b]">1. 发给对方的专属签署链接</div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  readOnly
                  value={published.signUrl}
                  className="h-11 flex-1 rounded-xl border border-[#d6d3ca] bg-[#faf9f6] px-3 font-mono-hash text-xs text-[#17222b]"
                />
                <button
                  type="button"
                  onClick={() => handleCopy('sign', published.signUrl)}
                  className="inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#0f5c6e] px-4 text-sm font-medium text-white hover:bg-[#0b4654]"
                >
                  <Copy className="h-4 w-4" />
                  {copiedKey === 'sign' ? '已复制' : '复制链接'}
                </button>
              </div>

              <div className="pt-2">
                <div className="mb-1.5 flex items-center gap-1.5 text-sm font-semibold text-[#17222b]">
                  <MessageSquare className="h-4 w-4 text-emerald-600" />
                  一键复制微信发送文案
                </div>
                <textarea
                  readOnly
                  rows={4}
                  value={published.shareText}
                  className="w-full rounded-xl border border-[#d6d3ca] bg-[#faf9f6] p-3 text-xs leading-relaxed text-[#17222b]"
                />
                <button
                  type="button"
                  onClick={() => handleCopy('share', published.shareText)}
                  className="mt-2 inline-flex h-10 items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-4 text-sm font-medium text-emerald-800 hover:bg-emerald-100"
                >
                  <Copy className="h-4 w-4" />
                  {copiedKey === 'share' ? '文案已复制，去微信粘贴发送' : '复制微信文案'}
                </button>
                {published.hasPasscode && (
                  <p className="mt-2 text-xs text-amber-800">
                    提醒：您已设置查看口令，上方文案不含明文口令，请单独发一条消息告知对方口令。
                  </p>
                )}
              </div>
            </div>

            <div className="space-y-3 rounded-2xl border border-amber-200 bg-amber-50/60 p-5">
              <div className="text-sm font-semibold text-amber-950">
                2. 您的管理链接（请务必收藏保存）
              </div>
              <p className="text-xs text-amber-900">
                后续查看签署进度、重新复制签署链接、作废或下载最终合同都通过此链接进入。数据库仅保存其哈希，关闭后无法反查。
              </p>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  readOnly
                  value={published.adminUrl}
                  className="h-11 flex-1 rounded-xl border border-amber-300 bg-white px-3 font-mono-hash text-xs text-[#17222b]"
                />
                <button
                  type="button"
                  onClick={() => handleCopy('admin', published.adminUrl)}
                  className="inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-amber-400 bg-white px-4 text-sm font-medium text-amber-950 hover:bg-amber-100"
                >
                  <Copy className="h-4 w-4" />
                  {copiedKey === 'admin' ? '已复制' : '复制管理链接'}
                </button>
                <button
                  type="button"
                  onClick={() => navigate(`/manage/${published.adminToken}`)}
                  className="inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-amber-700 px-4 text-sm font-medium text-white hover:bg-amber-800"
                >
                  <ExternalLink className="h-4 w-4" />
                  打开管理页
                </button>
              </div>
            </div>

            <div className="text-center">
              <button
                type="button"
                onClick={() => {
                  selectedImagesRef.current.forEach((item) => URL.revokeObjectURL(item.previewUrl));
                  setStep(1);
                  setDraft(null);
                  setPdfDoc(null);
                  setPublished(null);
                  setSelectedPdf(null);
                  setSelectedImages([]);
                  setUploadMode('none');
                  setSignatureDataUrl(null);
                  setCounterpartyPasscode('');
                  setFields([]);
                }}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg text-sm font-medium text-[#0f5c6e] hover:underline"
              >
                <ImageIcon className="h-4 w-4" />
                再发起一份新合同
              </button>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
