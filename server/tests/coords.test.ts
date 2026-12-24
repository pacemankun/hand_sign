import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeContainImageRect,
  computeDateAnchor,
  mapNormalizedFieldToPdfRect,
  type PageBoxInfo,
} from '../src/pdf/coords.js';

/** 将 pdf-lib 绘制空间中的局部点 (lx, ly) 映射回可视化左上角坐标，用于验证旋转往返精度 */
function pdfLocalToVisualTopLeft(
  anchorX: number,
  anchorY: number,
  rotateDeg: 0 | 90 | 180 | 270,
  lx: number,
  ly: number,
  page: PageBoxInfo,
): { vx: number; vy: number } {
  const rad = (rotateDeg * Math.PI) / 180;
  // pdf-lib 绕绘制原点 (anchorX, anchorY) 逆时针旋转 rotateDeg
  const px = anchorX + lx * Math.cos(rad) - ly * Math.sin(rad);
  const py = anchorY + lx * Math.sin(rad) + ly * Math.cos(rad);
  // 转到未旋转 CropBox 局部坐标
  const cx = px - page.x;
  const cy = py - page.y;
  const W = page.width;
  const H = page.height;
  // PDF Viewer 对页面执行顺时针 /Rotate 变换后的可视化左上角坐标
  switch (page.rotation) {
    case 0:
      return { vx: cx, vy: H - cy };
    case 90:
      return { vx: cy, vy: cx };
    case 180:
      return { vx: W - cx, vy: cy };
    case 270:
      return { vx: H - cy, vy: W - cx };
  }
}

describe('pdf coords mapping', () => {
  const rotations: Array<0 | 90 | 180 | 270> = [0, 90, 180, 270];

  for (const rotation of rotations) {
    it(`旋转 ${rotation}° 且含非零 CropBox 时，4 个角点往返映射误差 < 1e-6`, () => {
      const page: PageBoxInfo = {
        x: 36,
        y: 48,
        width: 520,
        height: 740,
        rotation,
      };
      const field = {
        xRatio: 0.15,
        yRatio: 0.62,
        widthRatio: 0.28,
        heightRatio: 0.09,
      };
      const t = mapNormalizedFieldToPdfRect(field, page);
      const expectedVisW = rotation === 90 || rotation === 270 ? page.height : page.width;
      const expectedVisH = rotation === 90 || rotation === 270 ? page.width : page.height;
      assert.equal(t.visualWidth, expectedVisW);
      assert.equal(t.visualHeight, expectedVisH);

      const expectedVx = field.xRatio * expectedVisW;
      const expectedVy = field.yRatio * expectedVisH;
      const expectedW = field.widthRatio * expectedVisW;
      const expectedH = field.heightRatio * expectedVisH;

      // 检查绘制矩形局部 4 个角：左下(0,0)、右下(w,0)、左上(0,h)、右上(w,h)
      const bl = pdfLocalToVisualTopLeft(t.x, t.y, t.rotateDegrees, 0, 0, page);
      const br = pdfLocalToVisualTopLeft(t.x, t.y, t.rotateDegrees, t.width, 0, page);
      const tl = pdfLocalToVisualTopLeft(t.x, t.y, t.rotateDegrees, 0, t.height, page);
      const tr = pdfLocalToVisualTopLeft(t.x, t.y, t.rotateDegrees, t.width, t.height, page);

      assert.ok(Math.abs(bl.vx - expectedVx) < 1e-6, `rot=${rotation} bl.vx`);
      assert.ok(Math.abs(bl.vy - (expectedVy + expectedH)) < 1e-6, `rot=${rotation} bl.vy`);
      assert.ok(Math.abs(br.vx - (expectedVx + expectedW)) < 1e-6, `rot=${rotation} br.vx`);
      assert.ok(Math.abs(br.vy - (expectedVy + expectedH)) < 1e-6, `rot=${rotation} br.vy`);
      assert.ok(Math.abs(tl.vx - expectedVx) < 1e-6, `rot=${rotation} tl.vx`);
      assert.ok(Math.abs(tl.vy - expectedVy) < 1e-6, `rot=${rotation} tl.vy`);
      assert.ok(Math.abs(tr.vx - (expectedVx + expectedW)) < 1e-6, `rot=${rotation} tr.vx`);
      assert.ok(Math.abs(tr.vy - expectedVy) < 1e-6, `rot=${rotation} tr.vy`);
    });
  }

  it('computeContainImageRect 保持纵横比且在目标框内居中', () => {
    const wide = computeContainImageRect(400, 100, 200, 100);
    assert.equal(wide.drawW, 200);
    assert.equal(wide.drawH, 50);
    assert.equal(wide.offsetX, 0);
    assert.equal(wide.offsetY, 25);

    const tall = computeContainImageRect(100, 400, 200, 100);
    assert.equal(tall.drawW, 25);
    assert.equal(tall.drawH, 100);
    assert.equal(tall.offsetX, 87.5);
    assert.equal(tall.offsetY, 0);
  });

  it('computeDateAnchor 靠近底边时自动内收不越界', () => {
    const page: PageBoxInfo = { x: 0, y: 0, width: 595, height: 842, rotation: 0 };
    const normal = computeDateAnchor(
      { xRatio: 0.2, yRatio: 0.5, widthRatio: 0.3, heightRatio: 0.08 },
      page,
    );
    assert.ok(normal.y > 0 && normal.y < 400);

    const bottom = computeDateAnchor(
      { xRatio: 0.2, yRatio: 0.91, widthRatio: 0.3, heightRatio: 0.088 },
      page,
    );
    assert.ok(bottom.y >= 4, `靠近底边日期 y=${bottom.y} 应内收在页面内`);
  });
});
