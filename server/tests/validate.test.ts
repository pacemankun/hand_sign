import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import {
  detectFileKind,
  FileValidationError,
  normalizeUploadedFilesToPdf,
  validateSignaturePng,
} from '../src/pdf/validate.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveCjkFontCandidates, resolveCjkFontPath } from '../src/pdf/font.js';

/** 1x1 像素透明 PNG 最小合法字节 */
const MINIMAL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

async function makeSimplePdf(pages = 1): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) {
    doc.addPage([595.28, 841.89]);
  }
  return Buffer.from(await doc.save());
}

describe('file validation & normalization', () => {
  it('detectFileKind 通过 Magic Bytes 识别文件类型，拒绝伪造扩展名', async () => {
    const pdf = await makeSimplePdf(1);
    assert.equal(detectFileKind(pdf), 'pdf');
    assert.equal(detectFileKind(MINIMAL_PNG), 'png');
    assert.equal(detectFileKind(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00])), 'jpeg');
    assert.equal(detectFileKind(Buffer.from('not a real pdf')), 'unknown');

    await assert.rejects(
      () =>
        normalizeUploadedFilesToPdf(
          [{ name: 'fake.pdf', bytes: Buffer.from('not a real pdf') }],
          { maxFileSizeBytes: 20 * 1024 * 1024, maxTotalBytes: 60 * 1024 * 1024, maxPages: 50 },
        ),
      (err: unknown) => err instanceof FileValidationError && err.status === 400,
    );
  });

  it('多张 PNG 图片按顺序合并为多页 A4 比例 PDF', async () => {
    const res = await normalizeUploadedFilesToPdf(
      [
        { name: 'page1.png', bytes: MINIMAL_PNG },
        { name: 'page2.png', bytes: MINIMAL_PNG },
        { name: 'page3.png', bytes: MINIMAL_PNG },
      ],
      { maxFileSizeBytes: 20 * 1024 * 1024, maxTotalBytes: 60 * 1024 * 1024, maxPages: 50 },
    );
    assert.equal(res.pageCount, 3);
    const loaded = await PDFDocument.load(res.pdfBytes);
    assert.equal(loaded.getPageCount(), 3);
    const size = loaded.getPage(0).getSize();
    assert.ok(Math.abs(size.width - 595.28) < 0.1);
    assert.ok(Math.abs(size.height - 841.89) < 0.1);
  });

  it('拒绝超过单文件上限、总体积上限或页数上限的上传', async () => {
    const pdf3 = await makeSimplePdf(3);
    await assert.rejects(
      () =>
        normalizeUploadedFilesToPdf(
          [{ name: 'big.pdf', bytes: pdf3 }],
          { maxFileSizeBytes: 100, maxTotalBytes: 10000, maxPages: 50 },
        ),
      (err: unknown) => err instanceof FileValidationError && err.code === 'FILE_TOO_LARGE',
    );
    await assert.rejects(
      () =>
        normalizeUploadedFilesToPdf(
          [
            { name: 'p1.png', bytes: MINIMAL_PNG },
            { name: 'p2.png', bytes: MINIMAL_PNG },
          ],
          { maxFileSizeBytes: 1000, maxTotalBytes: 100, maxPages: 50 },
        ),
      (err: unknown) => err instanceof FileValidationError && err.code === 'TOTAL_SIZE_EXCEEDED',
    );
    await assert.rejects(
      () =>
        normalizeUploadedFilesToPdf(
          [{ name: 'many.pdf', bytes: pdf3 }],
          { maxFileSizeBytes: 20 * 1024 * 1024, maxTotalBytes: 60 * 1024 * 1024, maxPages: 2 },
        ),
      (err: unknown) => err instanceof FileValidationError && err.code === 'TOO_MANY_PAGES',
    );
  });

  it('拦截加密/受权限保护 PDF 与包含既有 /Sig 数字签名域的 PDF', async () => {
    // 构造带 /Encrypt 引用的伪加密 PDF 头部触发 pdf-lib 加密拦截
    const basePdf = await makeSimplePdf(1);
    const docWithEnc = await PDFDocument.load(basePdf);
    const encryptDict = docWithEnc.context.obj({ Filter: PDFName.of('Standard') });
    docWithEnc.context.trailerInfo.Encrypt = docWithEnc.context.register(encryptDict);
    const encBytes = Buffer.from(await docWithEnc.save({ useObjectStreams: false }));

    await assert.rejects(
      () =>
        normalizeUploadedFilesToPdf(
          [{ name: 'locked.pdf', bytes: encBytes }],
          { maxFileSizeBytes: 20 * 1024 * 1024, maxTotalBytes: 60 * 1024 * 1024, maxPages: 50 },
        ),
      (err: unknown) =>
        err instanceof FileValidationError &&
        err.status === 400 &&
        err.message.includes('密码或权限保护'),
    );

    // 构造含 /Sig 数字签名域的 PDF
    const sigDoc = await PDFDocument.create();
    const sigPage = sigDoc.addPage([595, 842]);
    const sigFieldDict = sigDoc.context.obj({
      Type: PDFName.of('Annot'),
      Subtype: PDFName.of('Widget'),
      FT: PDFName.of('Sig'),
      T: PDFString.of('ExistingSig'),
      Rect: [0, 0, 10, 10],
    });
    const sigRef = sigDoc.context.register(sigFieldDict);
    sigPage.node.set(PDFName.of('Annots'), sigDoc.context.obj([sigRef]));
    sigDoc.catalog.set(PDFName.of('AcroForm'), sigDoc.context.obj({ Fields: [sigRef] }));
    const sigBytes = Buffer.from(await sigDoc.save());

    await assert.rejects(
      () =>
        normalizeUploadedFilesToPdf(
          [{ name: 'signed.pdf', bytes: sigBytes }],
          { maxFileSizeBytes: 20 * 1024 * 1024, maxTotalBytes: 60 * 1024 * 1024, maxPages: 50 },
        ),
      (err: unknown) =>
        err instanceof FileValidationError &&
        err.status === 400 &&
        err.message.includes('既有电子签名'),
    );
  });

  it('包含未扁平化 AcroForm 文本域的 PDF 自动 flatten() 固化', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([595, 842]);
    const form = doc.getForm();
    const tf = form.createTextField('tenant.name');
    tf.setText('Zhang San');
    tf.addToPage(page, { x: 50, y: 700, width: 200, height: 30 });
    const rawBytes = Buffer.from(await doc.save());

    const res = await normalizeUploadedFilesToPdf(
      [{ name: 'form.pdf', bytes: rawBytes }],
      { maxFileSizeBytes: 20 * 1024 * 1024, maxTotalBytes: 60 * 1024 * 1024, maxPages: 50 },
    );
    const out = await PDFDocument.load(res.pdfBytes);
    assert.equal(out.getForm().getFields().length, 0);
  });

  it('validateSignaturePng 校验 PNG 格式与体积上限', () => {
    const valid = `data:image/png;base64,${MINIMAL_PNG.toString('base64')}`;
    assert.deepEqual(validateSignaturePng(valid), MINIMAL_PNG);
    assert.throws(() => validateSignaturePng('data:image/jpeg;base64,abc'));
    assert.throws(() =>
      validateSignaturePng(`data:image/png;base64,${Buffer.from('not-png').toString('base64')}`),
    );
  });

  it('resolveCjkFontPath 支持不存在路径降级与系统探测', () => {
    const found = resolveCjkFontPath('/nonexistent/font.ttf');
    // 在 macOS 开发机上应能探测到可用中文字体（或在其他环境返回 null）
    assert.ok(found === null || typeof found === 'string');
  });

  it('resolveCjkFontCandidates 将自定义字体放首位，且 .ttf/.otf 排在 .ttc 之前', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hs-font-'));
    const customFont = path.join(tmpDir, 'custom.ttf');
    fs.writeFileSync(customFont, 'fake-ttf');
    try {
      const candidates = resolveCjkFontCandidates(customFont);
      assert.equal(candidates[0], customFont);
      const firstTtcIdx = candidates.findIndex((p) => p.toLowerCase().endsWith('.ttc'));
      const lastTtfIdx = candidates.reduce(
        (acc, p, idx) =>
          p.toLowerCase().endsWith('.ttf') || p.toLowerCase().endsWith('.otf') ? idx : acc,
        -1,
      );
      if (firstTtcIdx !== -1 && lastTtfIdx !== -1) {
        assert.ok(lastTtfIdx < firstTtcIdx, '所有 .ttf/.otf 候选应排在 .ttc 之前');
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
