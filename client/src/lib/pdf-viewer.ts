import * as pdfjsLib from 'pdfjs-dist';
// 强制自托管 worker 资源，禁止引用外网 CDN（保障国内微信稳定加载）
import pdfjsWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerUrl;

export type PdfDocumentHandle = pdfjsLib.PDFDocumentProxy;

/** 加载 PDF 文档（支持受 Cookie 保护的相对接口 URL） */
export async function loadPdfDocument(url: string): Promise<PdfDocumentHandle> {
  const res = await fetch(url, { credentials: 'include' });
  if (!res.ok) {
    throw new Error(`合同文件加载失败（${res.status}）`);
  }
  const bytes = await res.arrayBuffer();
  const task = pdfjsLib.getDocument({ data: new Uint8Array(bytes) });
  return task.promise;
}
