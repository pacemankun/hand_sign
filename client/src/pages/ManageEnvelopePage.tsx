import { useCallback, useEffect, useState } from 'react';
import {
  Ban,
  CheckCircle2,
  Copy,
  Download,
  FileCheck2,
  Home,
  MessageSquare,
  RefreshCw,
} from 'lucide-react';
import type { ManageEnvelopeResponse } from '@hand-sign/shared';
import { fetchManageEnvelope, voidEnvelope } from '../lib/api';
import { AUDIT_EVENT_LABEL, copyToClipboard, formatDateTimeCn } from '../lib/format';
import { StatusBadge } from '../components/StatusBadge';
import { Modal } from '../components/Modal';

export function ManageEnvelopePage({
  adminToken,
  navigate,
}: {
  adminToken: string;
  navigate: (to: string) => void;
}) {
  const [data, setData] = useState<ManageEnvelopeResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [voidModalOpen, setVoidModalOpen] = useState(false);
  const [voiding, setVoiding] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await fetchManageEnvelope(adminToken);
      setData(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '加载管理信息失败');
    } finally {
      setLoading(false);
    }
  }, [adminToken]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCopy = async (key: string, text: string) => {
    if (await copyToClipboard(text)) {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    }
  };

  const handleConfirmVoid = async () => {
    setVoiding(true);
    setErrorMsg('');
    try {
      await voidEnvelope(adminToken);
      setVoidModalOpen(false);
      await load();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '作废失败');
    } finally {
      setVoiding(false);
    }
  };

  return (
    <div className="min-h-screen pb-14">
      <header className="sticky top-0 z-30 border-b border-[#e3e1da] bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-4xl items-center justify-between px-4">
          <button
            type="button"
            onClick={() => navigate('/')}
            className="flex items-center gap-2 text-sm font-semibold text-[#17222b]"
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#0f5c6e] text-sm font-bold text-white">
              签
            </div>
            HandSign 管理页
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={load}
              className="inline-flex h-9 items-center gap-1 rounded-lg border border-[#d6d3ca] bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              刷新
            </button>
            <button
              type="button"
              onClick={() => navigate('/')}
              className="inline-flex h-9 items-center gap-1 rounded-lg bg-[#e6f2f5] px-3 text-xs font-medium text-[#0f5c6e] hover:bg-[#d7ebf0]"
            >
              <Home className="h-3.5 w-3.5" />
              新合同
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl space-y-5 px-4 pt-6">
        {loading && !data && (
          <div className="rounded-2xl border border-[#e3e1da] bg-white p-10 text-center text-sm text-[#53606c]">
            正在加载合同信息...
          </div>
        )}

        {errorMsg && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
            {errorMsg}
          </div>
        )}

        {data && (
          <>
            {/* 头部概览卡片 */}
            <div className="rounded-2xl border border-[#e3e1da] bg-white p-5 sm:p-6">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h1 className="text-xl font-semibold text-[#17222b]">{data.title}</h1>
                  <p className="mt-1 text-xs text-[#53606c]">
                    {data.initiatorName}（{data.fieldsSummary.initiatorCount} 处） ·{' '}
                    {data.counterpartyName}（{data.fieldsSummary.counterpartyCount} 处） · 共 {data.pageCount} 页
                  </p>
                </div>
                <StatusBadge status={data.status} />
              </div>

              <div className="mt-4 grid gap-3 border-t border-[#efede8] pt-4 text-xs sm:grid-cols-3">
                <div>
                  <div className="text-[#53606c]">创建时间（UTC+8）</div>
                  <div className="mt-0.5 font-medium text-[#17222b]">{formatDateTimeCn(data.createdAt)}</div>
                </div>
                <div>
                  <div className="text-[#53606c]">链接到期时间（UTC+8）</div>
                  <div className="mt-0.5 font-medium text-[#17222b]">{formatDateTimeCn(data.expiresAt)}</div>
                </div>
                <div>
                  <div className="text-[#53606c]">查看口令保护</div>
                  <div className="mt-0.5 font-medium text-[#17222b]">
                    {data.hasPasscode ? '已设置（单独告知对方）' : '未设置'}
                  </div>
                </div>
              </div>

              {/* 已完成下载主操作 */}
              {data.status === 'completed' && data.downloadUrl && (
                <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/70 p-4">
                  <div className="flex items-center gap-2.5 text-sm font-medium text-emerald-900">
                    <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                    双方已完成签署并写入数字防篡改签名，合同已永久锁定
                  </div>
                  <a
                    href={data.downloadUrl}
                    className="inline-flex h-11 items-center gap-2 rounded-xl bg-emerald-700 px-5 text-sm font-medium text-white hover:bg-emerald-800"
                  >
                    <Download className="h-4 w-4" />
                    下载最终合同（PDF）
                  </a>
                </div>
              )}
            </div>

            {/* 待签状态：重新复制原签署链接与文案 / 作废 */}
            {data.status === 'pending_counterparty' && data.signUrl && (
              <div className="space-y-4 rounded-2xl border border-[#e3e1da] bg-white p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-[#17222b]">对方专属签署链接</h2>
                  <button
                    type="button"
                    onClick={() => setVoidModalOpen(true)}
                    className="inline-flex h-9 items-center gap-1 rounded-lg border border-rose-200 px-3 text-xs font-medium text-rose-700 hover:bg-rose-50"
                  >
                    <Ban className="h-3.5 w-3.5" />
                    作废合同
                  </button>
                </div>

                <div className="flex flex-col gap-2 sm:flex-row">
                  <input
                    readOnly
                    value={data.signUrl}
                    className="h-11 flex-1 rounded-xl border border-[#d6d3ca] bg-[#faf9f6] px-3 font-mono-hash text-xs text-[#17222b]"
                  />
                  <button
                    type="button"
                    onClick={() => handleCopy('sign', data.signUrl!)}
                    className="inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#0f5c6e] px-4 text-sm font-medium text-white hover:bg-[#0b4654]"
                  >
                    <Copy className="h-4 w-4" />
                    {copiedKey === 'sign' ? '已复制' : '复制原链接'}
                  </button>
                </div>

                {data.shareText && (
                  <div>
                    <textarea
                      readOnly
                      rows={3}
                      value={data.shareText}
                      className="w-full rounded-xl border border-[#d6d3ca] bg-[#faf9f6] p-3 text-xs leading-relaxed text-[#17222b]"
                    />
                    <button
                      type="button"
                      onClick={() => handleCopy('share', data.shareText!)}
                      className="mt-2 inline-flex h-9 items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100"
                    >
                      <MessageSquare className="h-3.5 w-3.5" />
                      {copiedKey === 'share' ? '已复制微信文案' : '复制微信文案（不含明文口令）'}
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* 完整性 SHA-256 指纹 */}
            <div className="space-y-3 rounded-2xl border border-[#e3e1da] bg-white p-5">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#17222b]">
                <FileCheck2 className="h-4 w-4 text-[#0f5c6e]" />
                文件完整性指纹（SHA-256）
              </div>
              <div className="space-y-2.5 text-xs">
                <div className="flex flex-col gap-1 rounded-xl bg-[#faf9f6] p-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="text-[#53606c]">原始标准化 PDF</div>
                    <div className="mt-0.5 truncate font-mono-hash text-[#17222b]">
                      {data.originalSha256}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopy('orig', data.originalSha256)}
                    className="shrink-0 self-start rounded-lg border border-[#d6d3ca] bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 sm:self-center"
                  >
                    {copiedKey === 'orig' ? '已复制' : '复制'}
                  </button>
                </div>

                {data.signedSha256 && (
                  <div className="flex flex-col gap-1 rounded-xl bg-emerald-50/60 p-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <div className="text-emerald-800">最终已签署 PDF</div>
                      <div className="mt-0.5 truncate font-mono-hash text-emerald-950">
                        {data.signedSha256}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleCopy('signed', data.signedSha256!)}
                      className="shrink-0 self-start rounded-lg border border-emerald-300 bg-white px-2.5 py-1 text-[11px] font-medium text-emerald-800 hover:bg-emerald-100 sm:self-center"
                    >
                      {copiedKey === 'signed' ? '已复制' : '复制'}
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* 审计时间线 */}
            <div className="rounded-2xl border border-[#e3e1da] bg-white p-5">
              <h2 className="mb-4 text-sm font-semibold text-[#17222b]">签署与操作时间线</h2>
              <div className="space-y-3 border-l-2 border-[#e3e1da] pl-4">
                {data.auditEvents.map((ev) => (
                  <div key={ev.id} className="relative">
                    <span className="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-white bg-[#0f5c6e]" />
                    <div className="text-sm font-medium text-[#17222b]">
                      {AUDIT_EVENT_LABEL[ev.eventType] ?? ev.eventType}
                    </div>
                    <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-[#53606c]">
                      <span>{formatDateTimeCn(ev.createdAt)}</span>
                      {ev.ipAddress && <span>IP：{ev.ipAddress}</span>}
                      {ev.userAgent && <span className="truncate max-w-xs">{ev.userAgent}</span>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </>
        )}
      </main>

      <Modal open={voidModalOpen} title="确认作废该合同？" onClose={() => setVoidModalOpen(false)}>
        <p className="text-sm leading-relaxed text-[#53606c]">
          作废后，对方手中的签署链接将立即失效，无法再继续签字。此操作不可撤销。
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setVoidModalOpen(false)}
            className="h-10 rounded-xl border border-[#d6d3ca] bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            取消
          </button>
          <button
            type="button"
            disabled={voiding}
            onClick={handleConfirmVoid}
            className="h-10 rounded-xl bg-rose-600 px-5 text-sm font-medium text-white hover:bg-rose-700 disabled:opacity-50"
          >
            {voiding ? '处理中...' : '确认作废'}
          </button>
        </div>
      </Modal>
    </div>
  );
}
