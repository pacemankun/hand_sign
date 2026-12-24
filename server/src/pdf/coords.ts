export interface NormalizedBox {
  xRatio: number;
  yRatio: number;
  widthRatio: number;
  heightRatio: number;
}

export interface PageBoxInfo {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: 0 | 90 | 180 | 270;
}

export interface PdfDrawTransform {
  x: number;
  y: number;
  width: number;
  height: number;
  rotateDegrees: 0 | 90 | 180 | 270;
  visualWidth: number;
  visualHeight: number;
}

/** 标准化页面旋转角度为 0/90/180/270 */
export function normalizeRotation(angle: number): 0 | 90 | 180 | 270 {
  const norm = ((Math.round(angle / 90) * 90) % 360 + 360) % 360;
  if (norm === 90 || norm === 180 || norm === 270) return norm;
  return 0;
}

/** 将可视化左上角坐标转换为 pdf-lib 底层坐标 */
function visualTopLeftToPdf(
  vx: number,
  vy: number,
  page: PageBoxInfo,
): { x: number; y: number } {
  switch (page.rotation) {
    case 0:
      return { x: page.x + vx, y: page.y + page.height - vy };
    case 90:
      return { x: page.x + vy, y: page.y + vx };
    case 180:
      return { x: page.x + page.width - vx, y: page.y + vy };
    case 270:
      return { x: page.x + page.width - vy, y: page.y + page.height - vx };
  }
}

/** 将归一化比例矩形映射到 pdf-lib 绘制坐标与旋转角（误差 < 1e-6 pt） */
export function mapNormalizedFieldToPdfRect(
  field: NormalizedBox,
  page: PageBoxInfo,
): PdfDrawTransform {
  const visualWidth = page.rotation === 90 || page.rotation === 270 ? page.height : page.width;
  const visualHeight = page.rotation === 90 || page.rotation === 270 ? page.width : page.height;

  const vx0 = field.xRatio * visualWidth;
  const vy0 = field.yRatio * visualHeight;
  const vw = field.widthRatio * visualWidth;
  const vh = field.heightRatio * visualHeight;

  // 绘制锚点为可视化矩形的左下角 (vx0, vy0 + vh)
  const anchor = visualTopLeftToPdf(vx0, vy0 + vh, page);

  return {
    x: anchor.x,
    y: anchor.y,
    width: vw,
    height: vh,
    rotateDegrees: page.rotation,
    visualWidth,
    visualHeight,
  };
}

/** 在目标矩形框内保持原始纵横比等比缩放并居中 */
export function computeContainImageRect(
  imgW: number,
  imgH: number,
  boxW: number,
  boxH: number,
): { offsetX: number; offsetY: number; drawW: number; drawH: number } {
  if (imgW <= 0 || imgH <= 0 || boxW <= 0 || boxH <= 0) {
    return { offsetX: 0, offsetY: 0, drawW: 0, drawH: 0 };
  }
  const scale = Math.min(boxW / imgW, boxH / imgH);
  const drawW = imgW * scale;
  const drawH = imgH * scale;
  return {
    offsetX: (boxW - drawW) / 2,
    offsetY: (boxH - drawH) / 2,
    drawW,
    drawH,
  };
}

/** 计算签名框下方日期文字的绘制锚点（靠近底边时自动内收避免越界） */
export function computeDateAnchor(
  field: NormalizedBox,
  page: PageBoxInfo,
): { x: number; y: number; fontSize: number; rotateDegrees: 0 | 90 | 180 | 270 } {
  const visualWidth = page.rotation === 90 || page.rotation === 270 ? page.height : page.width;
  const visualHeight = page.rotation === 90 || page.rotation === 270 ? page.width : page.height;
  const fontSize = Math.max(8, Math.min(11, Math.round(field.heightRatio * visualHeight * 0.22)));

  const vx = field.xRatio * visualWidth;
  // 紧贴签名框下沿 2pt + 行高；若超过页面底边则内收至距离底边 4pt
  const rawBottomVy = (field.yRatio + field.heightRatio) * visualHeight + 2 + fontSize;
  const clampedVy = Math.min(rawBottomVy, visualHeight - 4);
  const anchor = visualTopLeftToPdf(vx, clampedVy, page);

  return {
    x: anchor.x,
    y: anchor.y,
    fontSize,
    rotateDegrees: page.rotation,
  };
}
