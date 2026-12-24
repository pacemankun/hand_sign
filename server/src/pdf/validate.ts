import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { MAX_SIGNATURE_PNG_BYTES } from '@hand-sign/shared';

export type DetectedFileKind = 'pdf' | 'png' | 'jpeg' | 'unknown';

export class FileValidationError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status: number = 400,
  ) {
    super(message);
    this.name = 'FileValidationError';
  }
}

const A4_WIDTH = 595.28;
const A4_HEIGHT = 841.89;
const IMAGE_MARGIN = 24;

/** 通过 Magic Bytes 检测真实文件类型，严禁信任扩展名或 MIME */
export function detectFileKind(bytes: Uint8Array): DetectedFileKind {
  if (bytes.length >= 5) {
    // %PDF-
    if (
      bytes[0] === 0x25 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x44 &&
      bytes[3] === 0x46 &&
      bytes[4] === 0x2d
    ) {
      return 'pdf';
    }
  }
  if (bytes.length >= 8) {
    // 89 50 4E 47 0D 0A 1A 0A
    if (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    ) {
      return 'png';
    }
  }
  if (bytes.length >= 3) {
    // FF D8 FF
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return 'jpeg';
    }
  }
  return 'unknown';
}

/** 校验手写签名 PNG Data URL，返回解码后的 Buffer */
export function validateSignaturePng(
  dataUrl: string,
  maxBytes: number = MAX_SIGNATURE_PNG_BYTES,
): Buffer {
  const prefix = 'data:image/png;base64,';
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith(prefix)) {
    throw new FileValidationError('签名图片格式无效，必须为 PNG 格式', 'INVALID_SIGNATURE_IMAGE');
  }
  const base64 = dataUrl.slice(prefix.length).trim();
  if (!base64) {
    throw new FileValidationError('请先完成手写签名后再提交', 'EMPTY_SIGNATURE');
  }
  const buffer = Buffer.from(base64, 'base64');
  if (buffer.length === 0 || buffer.length > maxBytes) {
    throw new FileValidationError('签名图片大小超出限制（最大 2MB）', 'SIGNATURE_TOO_LARGE');
  }
  if (detectFileKind(buffer) !== 'png') {
    throw new FileValidationError('签名图片内容不是有效的 PNG 文件', 'INVALID_SIGNATURE_IMAGE');
  }
  return buffer;
}

/** 检测 PDF 是否包含既有数字签名域（/FT /Sig 或 /Type /Sig） */
function hasExistingDigitalSignature(pdfDoc: PDFDocument): boolean {
  const sigName = PDFName.of('Sig');
  const ftKey = PDFName.of('FT');
  const typeKey = PDFName.of('Type');
  for (const [, obj] of pdfDoc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFDict) {
      const ft = obj.get(ftKey);
      const type = obj.get(typeKey);
      if (ft === sigName || type === sigName) {
        return true;
      }
    }
  }
  return false;
}

/** 校验并标准化上传的文件（1 个 PDF 或多张 JPG/PNG），统一输出标准 PDF 字节流 */
export async function normalizeUploadedFilesToPdf(
  files: Array<{ name: string; bytes: Uint8Array }>,
  limits: { maxFileSizeBytes: number; maxTotalBytes: number; maxPages: number },
): Promise<{ pdfBytes: Buffer; pageCount: number; displayFilename: string }> {
  if (!files || files.length === 0) {
    throw new FileValidationError('请至少上传一份 PDF 或合同图片', 'NO_FILES');
  }

  let totalBytes = 0;
  const detected: Array<{ name: string; bytes: Uint8Array; kind: DetectedFileKind }> = [];

  for (const file of files) {
    if (file.bytes.length === 0) {
      throw new FileValidationError(`文件「${file.name}」为空，请重新选择`, 'EMPTY_FILE');
    }
    if (file.bytes.length > limits.maxFileSizeBytes) {
      const mb = Math.round(limits.maxFileSizeBytes / (1024 * 1024));
      throw new FileValidationError(
        `文件「${file.name}」超过单文件大小上限（${mb}MB）`,
        'FILE_TOO_LARGE',
      );
    }
    totalBytes += file.bytes.length;
    if (totalBytes > limits.maxTotalBytes) {
      const totalMb = Math.round(limits.maxTotalBytes / (1024 * 1024));
      throw new FileValidationError(
        `上传文件总大小超过上限（${totalMb}MB）`,
        'TOTAL_SIZE_EXCEEDED',
      );
    }
    const kind = detectFileKind(file.bytes);
    if (kind === 'unknown') {
      throw new FileValidationError(
        `不支持的文件格式：「${file.name}」。仅支持 PDF、JPG 或 PNG（Word 文档请先导出为 PDF）`,
        'UNSUPPORTED_FILE_TYPE',
      );
    }
    detected.push({ ...file, kind });
  }

  const pdfCount = detected.filter((f) => f.kind === 'pdf').length;
  if (pdfCount > 0 && detected.length > 1) {
    throw new FileValidationError('不支持同时上传多个 PDF 或混传图片与 PDF', 'MIXED_UPLOAD');
  }

  // 单 PDF 校验与标准化
  if (pdfCount === 1) {
    const file = detected[0];
    let pdfDoc: PDFDocument;
    try {
      pdfDoc = await PDFDocument.load(file.bytes, { ignoreEncryption: false });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (/encrypt|password/i.test(msg)) {
        throw new FileValidationError(
          '该 PDF 受密码或权限保护，请先打印或另存为普通 PDF 后再上传',
          'PDF_ENCRYPTED',
        );
      }
      throw new FileValidationError('PDF 文件已损坏或无法解析，请重新导出后上传', 'INVALID_PDF');
    }

    if (hasExistingDigitalSignature(pdfDoc)) {
      throw new FileValidationError(
        '该 PDF 已包含既有电子签名，再次修改会破坏原签名，请上传未签名的定稿 PDF',
        'PDF_ALREADY_SIGNED',
      );
    }

    // 尝试扁平化未固化的 AcroForm 表单域，确保预览与最终合成一致
    let hasFields = false;
    try {
      const form = pdfDoc.getForm();
      hasFields = form.getFields().length > 0;
      if (hasFields) {
        form.flatten();
      }
    } catch {
      if (hasFields) {
        throw new FileValidationError(
          '该 PDF 含无法自动固化的表单控件，请先打印或另存为普通 PDF 后再上传',
          'PDF_FLATTEN_FAILED',
        );
      }
    }

    const pageCount = pdfDoc.getPageCount();
    if (pageCount < 1) {
      throw new FileValidationError('PDF 文档不包含任何页面', 'INVALID_PDF');
    }
    if (pageCount > limits.maxPages) {
      throw new FileValidationError(
        `PDF 页数（${pageCount}）超出上限（最多 ${limits.maxPages} 页）`,
        'TOO_MANY_PAGES',
      );
    }

    const saved = await pdfDoc.save({ useObjectStreams: false });
    return {
      pdfBytes: Buffer.from(saved),
      pageCount,
      displayFilename: file.name || 'contract.pdf',
    };
  }

  // 多图合并为标准 A4 比例 PDF
  if (detected.length > limits.maxPages) {
    throw new FileValidationError(
      `图片数量（${detected.length}）超出最大页数上限（最多 ${limits.maxPages} 页）`,
      'TOO_MANY_PAGES',
    );
  }

  const outPdf = await PDFDocument.create();
  for (const imgFile of detected) {
    const embedded =
      imgFile.kind === 'png'
        ? await outPdf.embedPng(imgFile.bytes)
        : await outPdf.embedJpg(imgFile.bytes);

    // 若图片明显为横向则使用横向 A4，确保拍照横图不被过度缩小
    const isLandscape = embedded.width > embedded.height * 1.15;
    const pageW = isLandscape ? A4_HEIGHT : A4_WIDTH;
    const pageH = isLandscape ? A4_WIDTH : A4_HEIGHT;
    const page = outPdf.addPage([pageW, pageH]);

    const availW = pageW - IMAGE_MARGIN * 2;
    const availH = pageH - IMAGE_MARGIN * 2;
    const scale = Math.min(availW / embedded.width, availH / embedded.height);
    const drawW = embedded.width * scale;
    const drawH = embedded.height * scale;

    page.drawImage(embedded, {
      x: (pageW - drawW) / 2,
      y: (pageH - drawH) / 2,
      width: drawW,
      height: drawH,
    });
  }

  const saved = await outPdf.save({ useObjectStreams: false });
  const firstBase = detected[0].name.replace(/\.[^.]+$/, '') || '合同图片';
  const displayFilename = detected.length > 1 ? `${firstBase}_共${detected.length}页.pdf` : `${firstBase}.pdf`;

  return {
    pdfBytes: Buffer.from(saved),
    pageCount: outPdf.getPageCount(),
    displayFilename,
  };
}
