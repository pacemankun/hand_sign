import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Lock,
  Navigation,
  PenTool,
  ShieldCheck,
} from 'lucide-react';
import type { SignEnvelopeViewResponse } from '@hand-sign/shared';
import { fetchSignEnvelope, submitSignature, unlockSignEnvelope } from '../lib/api';
import { formatDateTimeCn, isWeChatBrowser } from '../lib/format';
import { loadPdfDocument, type PdfDocumentHandle } from '../lib/pdf-viewer';
import { Modal } from '../components/Modal';
import { SignaturePad } from '../components/SignaturePad';
import { PdfPageOverlay } from '../components/PdfPageOverlay';

export function SignEnvelopePage({ signToken }: { signToken: string }) {
  const [view, setView] = useState<SignEnvelopeViewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');

  // 口令解锁
  const [passcodeInput, setPasscodeInput] = useState('');
  const [unlocking, setUnlocking] = useState(false);

  // PDF 文档
  const [pdfDoc, setPdfDoc] = useState<PdfDocumentHandle | null>(null);

  // 房东手写签名
  const [signModalOpen, setSignModalOpen] = useState(false);
  const [confirmLockOpen, setConfirmLockOpen] = useState(false);
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const fieldRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const inWeChat = isWeChatBrowser();

  const loadView = useCallback(async (poll = false) => {
    setLoading(true);
    setErrorMsg('');
    try {
      const data = await fetchSignEnvelope(signToken, poll);
      setView(data);
      if (data.status === 'pending_counterparty' && data.unlocked) {
        const doc = await loadPdfDocument(`/api/sign/${encodeURIComponent(signToken)}/document.pdf`);
        setPdfDoc(doc);
      } else {
        setPdfDoc(null);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '加载合同失败');
    } finally {
      setLoading(false);
    }
  }, [signToken]);

  useEffect(() => {
    void loadView(false);
  }, [loadView]);

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passcodeInput.trim()) return;
    setUnlocking(true);
    setErrorMsg('');
    try {
      await unlockSignEnvelope(signToken, passcodeInput.trim());
      setPasscodeInput('');
      await loadView(true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '口令验证失败');
    } finally {
      setUnlocking(false);
    }
  };

  const counterpartyFields = (view?.fields ?? []).filter((f) => f.role === 'counterparty');

  const jumpToFirstSignField = () => {
    const first = counterpartyFields[0];
    if (!first) return;
    const el = fieldRefs.current.get(first.id);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  const handleFinalSubmit = async () => {
    if (!previewDataUrl) return;
    setSubmitting(true);
    setErrorMsg('');
    try {
      await submitSignature(signToken, previewDataUrl);
      setConfirmLockOpen(false);
      await loadView(true);
    } catch (err) {
      setConfirmLockOpen(false);
      setErrorMsg(err instanceof Error ? err.message : '提交签名失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading && !view) {
    return (
      <div className="flex min-h-screen items-center justify-center p-6 text-sm text-[#53606c]">
        正在加载合同...
      </div>
    );
  }

  if (!view) {
    return (
      <div className="flex min-h-screen items-center justify-center p-4">
        <div className="w-full max-w-sm rounded-2xl border border-[#e3e1da] bg-white p-6 text-center">
          <AlertCircle className="mx-auto h-10 w-10 text-rose-500" />
          <h1 className="mt-3 text-lg font-semibold text-[#17222b]">无法打开签署链接</h1>
          <p className="mt-1.5 text-sm text-[#53606c]">{errorMsg || '链接无效或已失效'}</p>
        </div>
      </div>
    );
  }

  // 口令解锁态（优先于已失效以外的所有内容）
  if (view.requiresPasscode && !view.unlocked && view.status !== 'voided' && view.status !== 'expired') {
    return (
      <div className="flex min-h-screen items-center justify-center p-4">
        <div className="w-full max-w-sm rounded-2xl border border-[#e3e1da] bg-white p-6 shadow-sm">
          <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-[#e6f2f5] text-[#0f5c6e]">
            <Lock className="h-6 w-6" />
          </div>
          <h1 className="text-lg font-semibold text-[#17222b]">{view.title}</h1>
          <p className="mt-1.5 text-sm leading-relaxed text-[#53606c]">
            {view.initiatorName}邀请您在线签署该合同。为保护隐私，请输入对方单独告知您的查看口令。
          </p>
          <form onSubmit={handleUnlock} className="mt-5 space-y-3">
            <input
              type="text"
              inputMode="text"
              value={passcodeInput}
              onChange={(e) => setPasscodeInput(e.target.value)}
              maxLength={6}
              placeholder="请输入 4~6 位查看口令"
              autoFocus
              className="h-12 w-full rounded-xl border border-[#d6d3ca] px-4 text-center text-lg tracking-widest outline-none focus:border-[#0f5c6e] focus:ring-2 focus:ring-[#0f5c6e]/15"
            />
            {errorMsg && <p className="text-xs text-rose-600">{errorMsg}</p>}
            <button
              type="submit"
              disabled={unlocking || !passcodeInput.trim()}
              className="h-12 w-full rounded-xl bg-[#0f5c6e] text-sm font-medium text-white hover:bg-[#0b4654] disabled:opacity-45"
            >
              {unlocking ? '正在解锁...' : '解锁并查看合同'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  // 已作废 / 已过期
  if (view.status === 'voided' || view.status === 'expired') {
    return (
      <div className="flex min-h-screen items-center justify-center p-4">
        <div className="w-full max-w-sm rounded-2xl border border-[#e3e1da] bg-white p-6 text-center shadow-sm">
          <AlertCircle className="mx-auto h-10 w-10 text-amber-600" />
          <h1 className="mt-3 text-lg font-semibold text-[#17222b]">
            {view.status === 'voided' ? '该合同已作废' : '该签署链接已过期'}
          </h1>
          <p className="mt-2 text-sm text-[#53606c]">
            《{view.title}》当前已不可签署。如需继续签署，请联系{view.initiatorName}重新发送链接。
          </p>
        </div>
      </div>
    );
  }

  // 签署完成态
  if (view.status === 'completed') {
    return (
      <div className="flex min-h-screen items-center justify-center p-4">
        <div className="w-full max-w-md space-y-5 rounded-2xl border border-emerald-200 bg-white p-6 text-center shadow-sm">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
            <CheckCircle2 className="h-8 w-8" />
          </div>
          <div>
            <h1 className="text-xl font-semibold text-[#17222b]">签署完成</h1>
            <p className="mt-1.5 text-sm text-[#53606c]">
              《{view.title}》已完成双方签署并锁定，防篡改数字签名已写入文件。
            </p>
          </div>

          {view.signedSha256 && (
            <div className="rounded-xl bg-[#faf9f6] p-3 text-left text-xs">
              <div className="text-[#53606c]">最终文件 SHA-256 指纹</div>
              <div className="mt-1 break-all font-mono-hash text-[#17222b]">
                {view.signedSha256}
              </div>
              {view.completedAt && (
                <div className="mt-2 text-[#53606c]">
                  完成时间：{formatDateTimeCn(view.completedAt)}（UTC+8）
                </div>
              )}
            </div>
          )}

          {view.downloadUrl && (
            <a
              href={view.downloadUrl}
              className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 text-sm font-medium text-white hover:bg-emerald-800"
            >
              <Download className="h-4 w-4" />
              下载最终合同（PDF）
            </a>
          )}

          {inWeChat && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-left text-xs leading-relaxed text-amber-900">
              提示：如微信内无法直接保存文件，请点击右上角 <strong>···</strong> 选择「<strong>在默认浏览器中打开</strong>」后再点击下载。
            </div>
          )}

          <p className="text-[11px] leading-relaxed text-[#6c7781]">
            本文件附加本地自签名数字签名以验证签后未被篡改，提供技术留痕，不等同于第三方权威 CA 实名认证或司法区块链存证。
          </p>
        </div>
      </div>
    );
  }

  // 待签浏览态（手机微信优先）
  return (
    <div className="min-h-screen pb-28">
      <header className="sticky top-0 z-30 border-b border-[#e3e1da] bg-white/95 px-4 py-3 backdrop-blur">
        <div className="mx-auto max-w-3xl">
          <div className="truncate text-sm font-semibold text-[#17222b]">{view.title}</div>
          <div className="mt-0.5 flex items-center gap-1.5 text-xs text-[#53606c]">
            <ShieldCheck className="h-3.5 w-3.5 text-[#0f5c6e]" />
            <span>
              {view.initiatorName}已签字，请您核对内容后完成{view.counterpartyName}签名
            </span>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-5 px-3 pt-4 sm:px-4">
        {errorMsg && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
            {errorMsg}
          </div>
        )}

        {!pdfDoc ? (
          <div className="rounded-2xl border border-[#e3e1da] bg-white p-10 text-center text-sm text-[#53606c]">
            正在加载合同页面...
          </div>
        ) : (
          Array.from({ length: view.pageCount ?? 0 }, (_, pageIndex) => (
            <PdfPageOverlay
              key={pageIndex}
              pdfDoc={pdfDoc}
              pageIndex={pageIndex}
              fields={view.fields ?? []}
              initiatorName={view.initiatorName}
              counterpartyName={view.counterpartyName}
              counterpartyPreviewDataUrl={previewDataUrl}
              onClickCounterpartyField={() => setSignModalOpen(true)}
              registerFieldElement={(id, el) => {
                if (el) fieldRefs.current.set(id, el);
                else fieldRefs.current.delete(id);
              }}
            />
          ))
        )}

        <p className="pb-4 text-center text-[11px] leading-relaxed text-[#6c7781]">
          本系统采用本地自签名数字签名提供防篡改完整性校验与签署留痕，不等同于第三方权威 CA 实名出证。
        </p>
      </main>

      {/* 底部固定悬浮操作栏 */}
      <div className="fixed right-0 bottom-0 left-0 z-40 border-t border-[#e3e1da] bg-white/95 px-4 py-3 backdrop-blur">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-2.5">
          <button
            type="button"
            onClick={jumpToFirstSignField}
            className="inline-flex h-12 shrink-0 items-center gap-1.5 rounded-xl border border-[#d6d3ca] bg-white px-3.5 text-sm font-medium text-slate-700 active:bg-slate-100"
          >
            <Navigation className="h-4 w-4 text-[#c25e00]" />
            <span>跳到签名处</span>
          </button>

          {!previewDataUrl ? (
            <button
              type="button"
              onClick={() => setSignModalOpen(true)}
              className="inline-flex h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-[#c25e00] px-5 text-sm font-semibold text-white shadow-sm active:bg-[#9c4c00]"
            >
              <PenTool className="h-4 w-4" />
              开始签字（共 {counterpartyFields.length} 处）
            </button>
          ) : (
            <div className="flex flex-1 items-center gap-2">
              <button
                type="button"
                onClick={() => setSignModalOpen(true)}
                className="inline-flex h-12 shrink-0 items-center justify-center rounded-xl border border-[#d6d3ca] bg-white px-3.5 text-sm font-medium text-slate-700 active:bg-slate-100"
              >
                重签
              </button>
              <button
                type="button"
                onClick={() => setConfirmLockOpen(true)}
                className="inline-flex h-12 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#0f5c6e] px-4 text-sm font-semibold text-white active:bg-[#0b4654]"
              >
                <CheckCircle2 className="h-4 w-4" />
                确认提交签名
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 手写签字弹窗 */}
      <Modal
        open={signModalOpen}
        title={`${view.counterpartyName}手写签名`}
        onClose={() => setSignModalOpen(false)}
        maxWidthClass="max-w-lg"
      >
        <p className="mb-3 text-xs text-[#53606c]">
          该笔签名将自动同步到合同中的全部 {counterpartyFields.length} 处签名位置。手机端可点击下方「横屏大屏签字」获得更宽敞的书写空间。
        </p>
        <SignaturePad
          height={210}
          onCancel={() => setSignModalOpen(false)}
          onConfirm={(dataUrl) => {
            setPreviewDataUrl(dataUrl);
            setSignModalOpen(false);
            setTimeout(jumpToFirstSignField, 150);
          }}
        />
      </Modal>

      {/* 二次锁定确认弹窗 */}
      <Modal
        open={confirmLockOpen}
        title="确认提交并锁定合同？"
        onClose={() => setConfirmLockOpen(false)}
      >
        <p className="text-sm leading-relaxed text-[#53606c]">
          提交后，您的签名将与{view.initiatorName}签名正式合入《{view.title}》，合同将<strong>永久锁定不可修改</strong>，双方即可下载保存同一份最终 PDF。
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setConfirmLockOpen(false)}
            className="h-11 rounded-xl border border-[#d6d3ca] bg-white px-4 text-sm font-medium text-slate-700"
          >
            再核对一下
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={handleFinalSubmit}
            className="h-11 rounded-xl bg-[#0f5c6e] px-5 text-sm font-semibold text-white hover:bg-[#0b4654] disabled:opacity-50"
          >
            {submitting ? '正在合成签署...' : '确认无误并提交'}
          </button>
        </div>
      </Modal>
    </div>
  );
}
