import fs from 'node:fs';

/** 优先探测独立 TTF/OTF 中文字体，再回退到 TTC 集合，最大化 @pdf-lib/fontkit 兼容性 */
const CANDIDATE_CJK_FONTS = [
  // macOS（纯 TTF 优先）
  '/System/Library/Fonts/Supplemental/Arial Unicode.ttf',
  '/Library/Fonts/Arial Unicode.ttf',
  // Linux 常见开源独立 TTF/OTF 中文字体
  '/usr/share/fonts/truetype/noto/NotoSansSC-Regular.ttf',
  '/usr/share/fonts/opentype/noto/NotoSansSC-Regular.otf',
  '/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf',
  // TTC 集合兜底（部分环境 fontkit 不支持，由上层逐个尝试）
  '/System/Library/Fonts/Hiragino Sans GB.ttc',
  '/System/Library/Fonts/STHeiti Medium.ttc',
  '/System/Library/Fonts/STHeiti Light.ttc',
  '/System/Library/Fonts/Supplemental/Songti.ttc',
  '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
  '/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc',
  '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc',
  '/usr/share/fonts/truetype/wqy/wqy-microhei.ttc',
];

/** 返回按优先级排序且实际存在的全部中文字体候选路径 */
export function resolveCjkFontCandidates(configuredPath?: string): string[] {
  const candidates: string[] = [];
  const custom = configuredPath?.trim();
  if (custom && fs.existsSync(custom)) {
    candidates.push(custom);
  }
  for (const candidate of CANDIDATE_CJK_FONTS) {
    if (fs.existsSync(candidate) && !candidates.includes(candidate)) {
      candidates.push(candidate);
    }
  }
  return candidates;
}

/** 解析首选存证页中文字体路径；无可用字体时返回 null */
export function resolveCjkFontPath(configuredPath?: string): string | null {
  return resolveCjkFontCandidates(configuredPath)[0] ?? null;
}
