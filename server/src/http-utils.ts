import type { Context } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';
import { SHANGHAI_TIMEZONE } from '@hand-sign/shared';

/** 提取真实客户端 IP（适配 Cloudflare Tunnel） */
export function extractClientIp(headers: Headers, remoteAddress?: string): string {
  const cfIp = headers.get('cf-connecting-ip')?.trim();
  if (cfIp) return cfIp;

  const forwarded = headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }

  return remoteAddress?.trim() || 'unknown';
}

/** 从 Hono Context 提取真实客户端 IP（含 Socket remoteAddress 兜底） */
export function getRequestClientIp(c: Context): string {
  let remoteAddress: string | undefined;
  try {
    remoteAddress = getConnInfo(c).remote.address;
  } catch {
    // 单元测试直接调用 app.request() 时无真实 TCP Socket
    remoteAddress = undefined;
  }
  return extractClientIp(c.req.raw.headers, remoteAddress);
}

/** 推导公网基础 URL（优先使用 PUBLIC_BASE_URL） */
export function resolvePublicBaseUrl(headers: Headers, configuredBaseUrl?: string): string {
  const cleaned = configuredBaseUrl?.trim().replace(/\/+$/, '');
  if (cleaned) return cleaned;

  const protoHeader = headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  const proto = protoHeader === 'https' ? 'https' : 'http';
  const host = headers.get('host')?.trim() || 'localhost:3000';
  return `${proto}://${host}`;
}

/** 构建微信发送文案（严格不包含明文口令） */
export function buildShareText(params: {
  title: string;
  signUrl: string;
  hasPasscode: boolean;
  counterpartyName: string;
}): string {
  const lines = [
    `${params.counterpartyName}您好，我已签好《${params.title}》，请点击下方链接在线查看并完成签名：`,
    params.signUrl,
  ];
  if (params.hasPasscode) {
    lines.push('（打开后需输入查看口令，口令将单独发给您）');
  }
  lines.push('签完后合同自动锁定，双方均可直接下载保存最终 PDF。');
  return lines.join('\n');
}

/** 生成兼容中文文件名的 Content-Disposition 响应头 */
export function encodeContentDisposition(filename: string): string {
  const safeFallback = filename.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_') || 'signed.pdf';
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (c) =>
    `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${safeFallback}"; filename*=UTF-8''${encoded}`;
}

/** 精简 User-Agent 为可读设备摘要 */
export function summarizeUserAgent(ua: string | undefined): string {
  if (!ua) return '未知设备';
  const parts: string[] = [];
  if (/MicroMessenger/i.test(ua)) parts.push('微信内置浏览器');
  else if (/Edg\//i.test(ua)) parts.push('Edge');
  else if (/Chrome\//i.test(ua)) parts.push('Chrome');
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) parts.push('Safari');
  else if (/Firefox\//i.test(ua)) parts.push('Firefox');

  if (/iPhone/i.test(ua)) parts.push('iPhone');
  else if (/iPad/i.test(ua)) parts.push('iPad');
  else if (/Android/i.test(ua)) parts.push('Android');
  else if (/Macintosh|Mac OS X/i.test(ua)) parts.push('macOS');
  else if (/Windows/i.test(ua)) parts.push('Windows');

  return parts.length > 0 ? parts.join(' / ') : ua.slice(0, 60);
}

/** 格式化为 Asia/Shanghai 时区 YYYY-MM-DD */
export function formatShanghaiDate(isoUtc: string): string {
  const d = new Date(isoUtc);
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: SHANGHAI_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const year = parts.find((p) => p.type === 'year')?.value ?? '1970';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

/** 格式化为 Asia/Shanghai 时区 YYYY-MM-DD HH:mm:ss */
export function formatShanghaiDateTime(isoUtc: string): string {
  const d = new Date(isoUtc);
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: SHANGHAI_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')}`;
}
