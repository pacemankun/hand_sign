import fs from 'node:fs';
import fontkit from '@pdf-lib/fontkit';
import { degrees, PDFDocument, rgb, StandardFonts, type PDFFont, type PDFPage } from 'pdf-lib';
import { pdflibAddPlaceholder } from '@signpdf/placeholder-pdf-lib';
import { P12Signer } from '@signpdf/signer-p12';
import signpdfModule from '@signpdf/signpdf';
import type { SignerRole } from '@hand-sign/shared';
import { sha256Hex } from '../crypto.js';
import { formatShanghaiDate, formatShanghaiDateTime, summarizeUserAgent } from '../http-utils.js';
import {
  computeContainImageRect,
  computeDateAnchor,
  mapNormalizedFieldToPdfRect,
  normalizeRotation,
  type PageBoxInfo,
} from './coords.js';
import { resolveCjkFontCandidates } from './font.js';

export interface FinalizeFieldInput {
  role: SignerRole;
  pageIndex: number;
  xRatio: number;
  yRatio: number;
  widthRatio: number;
  heightRatio: number;
  includeDate: boolean;
}

export interface FinalizePdfInput {
  originalPdfBytes: Buffer;
  envelopeId: string;
  title: string;
  initiatorName: string;
  counterpartyName: string;
  originalSha256: string;
  initiatorSignedAt: string;
  initiatorIp: string | null;
  initiatorUserAgent: string | null;
  counterpartySignedAt: string;
  counterpartyIp: string | null;
  counterpartyUserAgent: string | null;
  fields: FinalizeFieldInput[];
  initiatorSignaturePng: Buffer;
  counterpartySignaturePng: Buffer;
  p12Buffer: Buffer;
  p12Passphrase: string;
  cjkFontPath?: string;
}

export interface FinalizePdfOutput {
  signedPdfBytes: Buffer;
  signedSha256: string;
  usedCjkFont: boolean;
}

const A4_WIDTH = 595.28;
const A4_HEIGHT = 841.89;

/** 读取页面可视化裁剪框（无 CropBox 时回退 MediaBox）与旋转角度 */
function getPageBoxInfo(page: PDFPage): PageBoxInfo {
  const crop = page.getCropBox() ?? page.getMediaBox();
  const rot = normalizeRotation(page.getRotation().angle);
  return {
    x: crop.x,
    y: crop.y,
    width: crop.width,
    height: crop.height,
    rotation: rot,
  };
}

/** 将局部未旋转偏移 (lx, ly) 绕锚点按 rotateDeg 旋转到 PDF 坐标 */
function offsetInRotatedBox(
  anchorX: number,
  anchorY: number,
  lx: number,
  ly: number,
  rotateDeg: 0 | 90 | 180 | 270,
): { x: number; y: number } {
  const rad = (rotateDeg * Math.PI) / 180;
  return {
    x: anchorX + lx * Math.cos(rad) - ly * Math.sin(rad),
    y: anchorY + lx * Math.sin(rad) + ly * Math.cos(rad),
  };
}

/** 在纯英文降级模式下将非 ASCII 字符替换为安全字符，避免 WinAnsi 编码异常 */
function toSafeLatin(text: string): string {
  return text.replace(/[^\x20-\x7E]/g, '?');
}

/** 按最大宽度简单折行绘制文本 */
function wrapText(text: string, font: PDFFont, fontSize: number, maxWidth: number): string[] {
  const lines: string[] = [];
  let current = '';
  for (const char of text) {
    const candidate = current + char;
    if (font.widthOfTextAtSize(candidate, fontSize) > maxWidth && current.length > 0) {
      lines.push(current);
      current = char;
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines;
}

/** 加载存证页字体（支持 CJK 自动探测与无字体英文降级） */
async function loadAuditFonts(
  pdfDoc: PDFDocument,
  configuredPath?: string,
): Promise<{ bodyFont: PDFFont; boldFont: PDFFont; isCjk: boolean }> {
  const fallbackBody = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fallbackBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  if (configuredPath === '__FORCE_NO_FONT__') {
    return { bodyFont: fallbackBody, boldFont: fallbackBold, isCjk: false };
  }

  const candidates = resolveCjkFontCandidates(configuredPath);
  if (candidates.length === 0) {
    console.warn('[hand_sign] 未找到可用中文字体，存证页将降级为英文标签');
    return { bodyFont: fallbackBody, boldFont: fallbackBold, isCjk: false };
  }

  pdfDoc.registerFontkit(fontkit);
  for (const fontPath of candidates) {
    try {
      const fontBytes = fs.readFileSync(fontPath);
      try {
        const cjk = await pdfDoc.embedFont(fontBytes, { subset: true });
        return { bodyFont: cjk, boldFont: cjk, isCjk: true };
      } catch {
        const cjk = await pdfDoc.embedFont(fontBytes, { subset: false });
        return { bodyFont: cjk, boldFont: cjk, isCjk: true };
      }
    } catch {
      // 当前候选字体不兼容 fontkit，继续尝试下一个候选
    }
  }

  console.warn('[hand_sign] 所有候选字体均嵌入失败，存证页将降级为英文标签');
  return { bodyFont: fallbackBody, boldFont: fallbackBold, isCjk: false };
}

/** 合成双方签名、追加存证页并写入标准 P12 数字签名 */
export async function finalizeSignedPdf(input: FinalizePdfInput): Promise<FinalizePdfOutput> {
  const pdfDoc = await PDFDocument.load(input.originalPdfBytes);
  const pages = pdfDoc.getPages();
  const dateFont = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const initImg = await pdfDoc.embedPng(input.initiatorSignaturePng);
  const counterImg = await pdfDoc.embedPng(input.counterpartySignaturePng);

  // 1. 将双方签名与可选日期精准绘制到对应页面
  for (const field of input.fields) {
    const page = pages[field.pageIndex];
    if (!page) continue;
    const pageBox = getPageBoxInfo(page);
    const transform = mapNormalizedFieldToPdfRect(field, pageBox);

    const img = field.role === 'initiator' ? initImg : counterImg;
    const contain = computeContainImageRect(
      img.width,
      img.height,
      transform.width,
      transform.height,
    );
    const imgOrigin = offsetInRotatedBox(
      transform.x,
      transform.y,
      contain.offsetX,
      contain.offsetY,
      transform.rotateDegrees,
    );

    page.drawImage(img, {
      x: imgOrigin.x,
      y: imgOrigin.y,
      width: contain.drawW,
      height: contain.drawH,
      rotate: degrees(transform.rotateDegrees),
    });

    if (field.includeDate) {
      const signedAtIso =
        field.role === 'initiator' ? input.initiatorSignedAt : input.counterpartySignedAt;
      const dateText = formatShanghaiDate(signedAtIso);
      const anchor = computeDateAnchor(field, pageBox);
      page.drawText(dateText, {
        x: anchor.x,
        y: anchor.y,
        size: anchor.fontSize,
        font: dateFont,
        color: rgb(0.2, 0.24, 0.3),
        rotate: degrees(anchor.rotateDegrees),
      });
    }
  }

  // 2. 在末尾追加一页 A4 存证记录
  const { bodyFont, boldFont, isCjk } = await loadAuditFonts(pdfDoc, input.cjkFontPath);
  const auditPage = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
  const safeText = (t: string) => (isCjk ? t : toSafeLatin(t));

  const margin = 48;
  const contentW = A4_WIDTH - margin * 2;
  let y = A4_HEIGHT - 60;

  // 顶部装饰条
  auditPage.drawRectangle({
    x: 0,
    y: A4_HEIGHT - 10,
    width: A4_WIDTH,
    height: 10,
    color: rgb(0.08, 0.35, 0.45),
  });

  auditPage.drawText(isCjk ? '电子签署存证记录' : 'Electronic Signature Certificate', {
    x: margin,
    y,
    size: 20,
    font: boldFont,
    color: rgb(0.08, 0.16, 0.22),
  });
  y -= 22;

  auditPage.drawText(
    isCjk
      ? '本页由 HandSign 自托管电子签名系统在双方签署完成后自动附加'
      : 'Automatically appended by HandSign self-hosted signing system upon completion',
    {
      x: margin,
      y,
      size: 9.5,
      font: bodyFont,
      color: rgb(0.4, 0.45, 0.5),
    },
  );
  y -= 20;

  auditPage.drawLine({
    start: { x: margin, y },
    end: { x: A4_WIDTH - margin, y },
    thickness: 1,
    color: rgb(0.82, 0.86, 0.9),
  });
  y -= 26;

  const drawRow = (label: string, value: string, mono = false) => {
    const f = mono ? dateFont : bodyFont;
    auditPage.drawText(label, {
      x: margin,
      y,
      size: 10,
      font: boldFont,
      color: rgb(0.32, 0.38, 0.44),
    });
    const valX = margin + 125;
    const valMaxW = contentW - 125;
    const lines = wrapText(value, f, mono ? 8.5 : 10, valMaxW);
    for (const line of lines) {
      auditPage.drawText(line, {
        x: valX,
        y,
        size: mono ? 8.5 : 10,
        font: f,
        color: rgb(0.12, 0.15, 0.18),
      });
      y -= 15;
    }
    y -= 6;
  };

  drawRow(isCjk ? '合同标题' : 'Document Title', safeText(input.title));
  drawRow(isCjk ? '合同编号' : 'Envelope ID', input.envelopeId, true);
  drawRow(isCjk ? '签署状态' : 'Status', isCjk ? '已完成并永久锁定' : 'Completed & Locked');
  drawRow(isCjk ? '原文件 SHA-256' : 'Original SHA-256', input.originalSha256, true);
  drawRow(
    isCjk ? '完成时间 (CST)' : 'Completed At',
    `${formatShanghaiDateTime(input.counterpartySignedAt)} (UTC+8) / ${input.counterpartySignedAt}`,
    true,
  );

  y -= 14;
  auditPage.drawText(isCjk ? '签署方记录' : 'Signer Records', {
    x: margin,
    y,
    size: 13,
    font: boldFont,
    color: rgb(0.08, 0.16, 0.22),
  });
  y -= 16;

  const signers = [
    {
      heading: isCjk ? `发起方：${input.initiatorName}` : 'Initiator',
      signedAt: input.initiatorSignedAt,
      ip: input.initiatorIp || 'unknown',
      device: isCjk
        ? summarizeUserAgent(input.initiatorUserAgent ?? undefined)
        : toSafeLatin(input.initiatorUserAgent || 'Unknown Device'),
    },
    {
      heading: isCjk ? `签署方：${input.counterpartyName}` : 'Counterparty',
      signedAt: input.counterpartySignedAt,
      ip: input.counterpartyIp || 'unknown',
      device: isCjk
        ? summarizeUserAgent(input.counterpartyUserAgent ?? undefined)
        : toSafeLatin(input.counterpartyUserAgent || 'Unknown Device'),
    },
  ];

  for (const s of signers) {
    const boxHeight = 96;
    y -= boxHeight;
    auditPage.drawRectangle({
      x: margin,
      y,
      width: contentW,
      height: boxHeight,
      color: rgb(0.97, 0.98, 0.99),
      borderColor: rgb(0.84, 0.87, 0.91),
      borderWidth: 1,
    });
    let ly = y + boxHeight - 22;
    auditPage.drawText(s.heading, {
      x: margin + 16,
      y: ly,
      size: 11,
      font: boldFont,
      color: rgb(0.08, 0.35, 0.45),
    });
    ly -= 20;
    auditPage.drawText(
      `${isCjk ? '签署时间：' : 'Signed At: '}${formatShanghaiDateTime(s.signedAt)} (UTC+8) | ${s.signedAt}`,
      {
        x: margin + 16,
        y: ly,
        size: 9,
        font: bodyFont,
        color: rgb(0.2, 0.24, 0.28),
      },
    );
    ly -= 18;
    auditPage.drawText(`${isCjk ? '客户端 IP：' : 'Client IP: '}${s.ip}`, {
      x: margin + 16,
      y: ly,
      size: 9,
      font: bodyFont,
      color: rgb(0.2, 0.24, 0.28),
    });
    ly -= 18;
    auditPage.drawText(`${isCjk ? '设备信息：' : 'Device: '}${s.device.slice(0, 72)}`, {
      x: margin + 16,
      y: ly,
      size: 9,
      font: bodyFont,
      color: rgb(0.2, 0.24, 0.28),
    });
    y -= 18;
  }

  y -= 14;
  auditPage.drawText(isCjk ? '防篡改与法律声明' : 'Integrity & Legal Disclaimer', {
    x: margin,
    y,
    size: 12,
    font: boldFont,
    color: rgb(0.08, 0.16, 0.22),
  });
  y -= 18;

  const disclaimer = isCjk
    ? '本文件由自托管电子签名系统生成，已附加本地 RSA-2048 自签名 X.509 数字签名，用于验证签署完成后文件内容未被篡改。双方可对比本页记录的原文件 SHA-256 与最终已签名 PDF 的 SHA-256 指纹核验一致性。本存证页仅提供技术防篡改与操作留痕，不等同于第三方权威 CA 实名认证或司法区块链存证。'
    : 'This document was generated by a self-hosted electronic signature system with a local RSA-2048 self-signed X.509 digital signature to detect post-signing tampering. This certificate provides technical audit trail only and does not replace third-party CA identity verification or judicial notarization.';

  for (const line of wrapText(disclaimer, bodyFont, 9.5, contentW)) {
    auditPage.drawText(line, {
      x: margin,
      y,
      size: 9.5,
      font: bodyFont,
      color: rgb(0.35, 0.4, 0.45),
    });
    y -= 16;
  }

  // 3. 添加标准 PDF 数字签名占位符（必须关闭 ObjectStreams 以兼容 @signpdf）
  pdflibAddPlaceholder({
    pdfDoc,
    pdfPage: auditPage,
    reason: 'HandSign dual-party electronic signature completion',
    contactInfo: 'HandSign Self-Hosted',
    name: 'HandSign Self-Hosted Signer',
    location: 'Self-Hosted',
    signingTime: new Date(input.counterpartySignedAt),
  });

  const pdfWithPlaceholder = Buffer.from(await pdfDoc.save({ useObjectStreams: false }));

  // 4. 使用本地 PKCS#12 证书写入真实数字签名
  const signer = new P12Signer(input.p12Buffer, { passphrase: input.p12Passphrase });
  const signPdfInstance =
    (signpdfModule as unknown as { default?: { sign: (pdf: Buffer, s: P12Signer, t?: Date) => Promise<Buffer> } })
      .default ?? (signpdfModule as unknown as { sign: (pdf: Buffer, s: P12Signer, t?: Date) => Promise<Buffer> });
  const signedPdfBytes = await signPdfInstance.sign(
    pdfWithPlaceholder,
    signer,
    new Date(input.counterpartySignedAt),
  );

  return {
    signedPdfBytes: Buffer.from(signedPdfBytes),
    signedSha256: sha256Hex(signedPdfBytes),
    usedCjkFont: isCjk,
  };
}
