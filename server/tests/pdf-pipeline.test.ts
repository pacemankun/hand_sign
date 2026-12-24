import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import forge from 'node-forge';
import { degrees, PDFDocument, rgb } from 'pdf-lib';
import { ensureSigningCertificate } from '../src/crypto.js';
import { finalizeSignedPdf } from '../src/pdf/finalize.js';

const MINIMAL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

/** 解析 PDF 的 /ByteRange 与 /Contents 并用 node-forge 校验 PKCS#7 签名完整性 */
function verifyPdfPkcs7Signature(pdfBytes: Buffer): boolean {
  const latin1 = pdfBytes.toString('latin1');
  const brMatch = latin1.match(/\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/);
  if (!brMatch) return false;

  const [b1Start, b1Len, b2Start, b2Len] = brMatch.slice(1).map((n) => Number.parseInt(n, 10));
  const signedData = Buffer.concat([
    pdfBytes.subarray(b1Start, b1Start + b1Len),
    pdfBytes.subarray(b2Start, b2Start + b2Len),
  ]);

  // /Contents hex 位于第一段结尾 '<' 到第二段开头 '>' 之间
  const rawContents = pdfBytes.subarray(b1Start + b1Len, b2Start).toString('latin1').trim();
  const hexMatch = rawContents.match(/^<([0-9a-fA-F]+)>$/);
  if (!hexMatch) return false;
  const derBytes = Buffer.from(hexMatch[1], 'hex').toString('binary');
  const asn1 = forge.asn1.fromDer(derBytes, { parseAllBytes: false });
  const p7 = forge.pkcs7.messageFromAsn1(asn1) as forge.pkcs7.PkcsSignedData;

  const rawCapture = (p7 as unknown as { rawCapture: { authenticatedAttributes?: forge.asn1.Asn1[]; signature?: string } }).rawCapture;
  if (!rawCapture || !p7.certificates || p7.certificates.length === 0 || !rawCapture.signature) {
    return false;
  }

  const cert = p7.certificates[0];
  const pubKey = cert.publicKey as forge.pki.rsa.PublicKey;

  // 计算 ByteRange 拼接内容的 SHA-256（兼容 signpdf 默认 SHA-256）
  const contentDigest = crypto.createHash('sha256').update(signedData).digest();

  // 从 authenticatedAttributes 中提取 messageDigest 并验证匹配
  if (rawCapture.authenticatedAttributes && rawCapture.authenticatedAttributes.length > 0) {
    const attrsDer = forge.asn1.toDer(
      forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SET, true, rawCapture.authenticatedAttributes),
    ).getBytes();

    const attrsMd = forge.md.sha256.create();
    attrsMd.update(attrsDer);
    const sigValid = pubKey.verify(attrsMd.digest().bytes(), rawCapture.signature);

    // 校验 messageDigest 属性值与当前 PDF ByteRange 哈希一致
    const attrsHex = Buffer.from(attrsDer, 'binary').toString('hex');
    const digestMatches = attrsHex.includes(contentDigest.toString('hex'));
    return sigValid && digestMatches;
  }

  const md = forge.md.sha256.create();
  md.update(signedData.toString('binary'));
  return pubKey.verify(md.digest().bytes(), rawCapture.signature);
}

async function makeTwoPagePdfWithRotation(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const p1 = doc.addPage([595.28, 841.89]);
  p1.drawText('Lease Contract Page 1', { x: 60, y: 760, size: 18, color: rgb(0.1, 0.1, 0.1) });
  const p2 = doc.addPage([595.28, 841.89]);
  p2.setRotation(degrees(90));
  p2.drawText('Lease Contract Page 2 (Rotated 90)', { x: 60, y: 400, size: 16 });
  return Buffer.from(await doc.save());
}

describe('PDF finalize & digital signature pipeline', () => {
  it('合成双方签名、追加存证页、写入可验证 P12 数字签名，且篡改 1 字节后验签失败', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hs-pdf-'));
    try {
      const { p12Buffer, passphrase } = ensureSigningCertificate(tmpDir);
      const originalPdfBytes = await makeTwoPagePdfWithRotation();
      const originalSha256 = crypto.createHash('sha256').update(originalPdfBytes).digest('hex');

      const result = await finalizeSignedPdf({
        originalPdfBytes,
        envelopeId: 'env-test-001',
        title: '阳光花园3栋802室租房合同',
        initiatorName: '乙方（租客）',
        counterpartyName: '甲方（房东）',
        originalSha256,
        initiatorSignedAt: '2026-12-24T12:00:00.000Z',
        initiatorIp: '203.0.113.10',
        initiatorUserAgent: 'Chrome / macOS',
        counterpartySignedAt: '2026-12-24T12:15:00.000Z',
        counterpartyIp: '198.51.100.20',
        counterpartyUserAgent: '微信内置浏览器 / iPhone',
        fields: [
          {
            role: 'initiator',
            pageIndex: 0,
            xRatio: 0.15,
            yRatio: 0.72,
            widthRatio: 0.25,
            heightRatio: 0.08,
            includeDate: true,
          },
          {
            role: 'counterparty',
            pageIndex: 1,
            xRatio: 0.55,
            yRatio: 0.72,
            widthRatio: 0.25,
            heightRatio: 0.08,
            includeDate: true,
          },
        ],
        initiatorSignaturePng: MINIMAL_PNG,
        counterpartySignaturePng: MINIMAL_PNG,
        p12Buffer,
        p12Passphrase: passphrase,
      });

      assert.equal(
        result.signedSha256,
        crypto.createHash('sha256').update(result.signedPdfBytes).digest('hex'),
      );

      // 页数增加 1 页（存证页）
      const parsed = await PDFDocument.load(result.signedPdfBytes);
      assert.equal(parsed.getPageCount(), 3);

      // 包含数字签名结构
      const text = result.signedPdfBytes.toString('latin1');
      assert.ok(text.includes('/ByteRange'));
      assert.ok(text.includes('/SubFilter'));

      // 原始签名 PDF 验签通过
      assert.equal(verifyPdfPkcs7Signature(result.signedPdfBytes), true);

      // 篡改 ByteRange 范围内的任意 1 字节后验签必须失败
      const tampered = Buffer.from(result.signedPdfBytes);
      tampered[120] = tampered[120] ^ 0xff;
      assert.equal(verifyPdfPkcs7Signature(tampered), false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('无可用中文字体时优雅降级为英文存证页且不抛错', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hs-pdf-nocjk-'));
    try {
      const { p12Buffer, passphrase } = ensureSigningCertificate(tmpDir);
      const doc = await PDFDocument.create();
      doc.addPage([595.28, 841.89]);
      const originalPdfBytes = Buffer.from(await doc.save());

      const result = await finalizeSignedPdf({
        originalPdfBytes,
        envelopeId: 'env-test-fallback',
        title: '测试合同',
        initiatorName: '乙方（租客）',
        counterpartyName: '甲方（房东）',
        originalSha256: crypto.createHash('sha256').update(originalPdfBytes).digest('hex'),
        initiatorSignedAt: '2026-12-24T12:00:00.000Z',
        initiatorIp: '127.0.0.1',
        initiatorUserAgent: 'TestAgent',
        counterpartySignedAt: '2026-12-24T12:10:00.000Z',
        counterpartyIp: '127.0.0.1',
        counterpartyUserAgent: 'TestAgent',
        fields: [
          {
            role: 'initiator',
            pageIndex: 0,
            xRatio: 0.1,
            yRatio: 0.7,
            widthRatio: 0.25,
            heightRatio: 0.08,
            includeDate: true,
          },
          {
            role: 'counterparty',
            pageIndex: 0,
            xRatio: 0.6,
            yRatio: 0.7,
            widthRatio: 0.25,
            heightRatio: 0.08,
            includeDate: true,
          },
        ],
        initiatorSignaturePng: MINIMAL_PNG,
        counterpartySignaturePng: MINIMAL_PNG,
        p12Buffer,
        p12Passphrase: passphrase,
        cjkFontPath: '__FORCE_NO_FONT__',
      });

      assert.equal(result.usedCjkFont, false);
      assert.equal(verifyPdfPkcs7Signature(result.signedPdfBytes), true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
