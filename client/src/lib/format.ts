import type { AuditEventType, EnvelopeStatus } from '@hand-sign/shared';
import { SHANGHAI_TIMEZONE } from '@hand-sign/shared';

export function formatDateTimeCn(isoUtc: string | null | undefined): string {
  if (!isoUtc) return '-';
  const d = new Date(isoUtc);
  if (Number.isNaN(d.getTime())) return isoUtc;
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: SHANGHAI_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(d);
}

export function formatTodayDateCn(): string {
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: SHANGHAI_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === 'year')?.value ?? '';
  const m = parts.find((p) => p.type === 'month')?.value ?? '';
  const d = parts.find((p) => p.type === 'day')?.value ?? '';
  return `${y}-${m}-${d}`;
}

export function formatDateFromIso(isoUtc: string | null | undefined): string {
  if (!isoUtc) return formatTodayDateCn();
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: SHANGHAI_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(isoUtc));
  const y = parts.find((p) => p.type === 'year')?.value ?? '';
  const m = parts.find((p) => p.type === 'month')?.value ?? '';
  const d = parts.find((p) => p.type === 'day')?.value ?? '';
  return `${y}-${m}-${d}`;
}

export function isWeChatBrowser(): boolean {
  return typeof navigator !== 'undefined' && /MicroMessenger/i.test(navigator.userAgent);
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 回退到 textarea 复制方案
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  document.body.appendChild(textarea);
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(textarea);
  return ok;
}

export const STATUS_LABEL: Record<EnvelopeStatus, string> = {
  draft: '草稿中',
  pending_counterparty: '等待对方签署',
  completed: '已完成并锁定',
  voided: '已作废',
  expired: '已过期',
};

export const AUDIT_EVENT_LABEL: Record<AuditEventType, string> = {
  created: '上传并标准化合同',
  published: '发起方已签字并生成链接',
  viewed: '对方打开签署页面',
  unlock_failed: '口令校验失败',
  unlocked: '对方已通过口令解锁',
  signed: '对方已提交手写签名',
  completed: '合成防篡改 PDF 并锁定',
  voided: '发起方作废合同',
  expired: '签署链接已过期',
};
