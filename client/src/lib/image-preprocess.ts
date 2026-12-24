/** 在浏览器端完成合同图片的 EXIF 方向纠偏与超大图压缩（后端保持零原生依赖） */
export async function preprocessContractImage(
  file: File,
  maxLongEdge = 2400,
  jpegQuality = 0.88,
): Promise<File> {
  // 尝试用 createImageBitmap 自动按 EXIF 方向解码
  let bitmap: ImageBitmap | null = null;
  let width = 0;
  let height = 0;

  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    width = bitmap.width;
    height = bitmap.height;
  } catch {
    // 兼容旧版浏览器或 WebView：回退到 HTMLImageElement
    const img = await loadHtmlImage(file);
    width = img.naturalWidth;
    height = img.naturalHeight;
    return drawAndExport(img, width, height, file, maxLongEdge, jpegQuality);
  }

  try {
    return await drawAndExport(bitmap, width, height, file, maxLongEdge, jpegQuality);
  } finally {
    bitmap.close();
  }
}

function loadHtmlImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`无法读取图片「${file.name}」`));
    };
    img.src = url;
  });
}

async function drawAndExport(
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  originalFile: File,
  maxLongEdge: number,
  jpegQuality: number,
): Promise<File> {
  const longEdge = Math.max(srcW, srcH);
  const scale = longEdge > maxLongEdge ? maxLongEdge / longEdge : 1;
  const outW = Math.max(1, Math.round(srcW * scale));
  const outH = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return originalFile;

  // 白底填充，避免透明 PNG 转 JPEG 出现黑底
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, outW, outH);
  ctx.drawImage(source, 0, 0, outW, outH);

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', jpegQuality),
  );
  if (!blob) return originalFile;

  // 若原图已较小且未缩放且无需转 JPEG（PNG 小图），保留原图以保持文字锐度
  if (scale === 1 && originalFile.type === 'image/png' && originalFile.size <= 1.5 * 1024 * 1024) {
    return originalFile;
  }

  const baseName = originalFile.name.replace(/\.[^.]+$/, '') || 'page';
  return new File([blob], `${baseName}.jpg`, { type: 'image/jpeg' });
}
