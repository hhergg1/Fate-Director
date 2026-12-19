/**
 * 手牌 / 推进提醒浮层的共享视口几何：
 * - 只计算 fixed 浮层的 top / left / width / maxHeight，不使用 bottom / inset；
 * - 优先放在锚点下方；下方剩余高度放不下实际浮层高度时自动翻到锚点上方：
 *   `top = Math.max(8, anchorRect.top - popoverHeight - 8)`；
 * - 水平方向按锚点对齐并钳制在 8px 安全边距内，避免 375px 视口裁切。
 */

function clampNumber(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function readAnchorRect(anchorRect) {
  if (!anchorRect) return null;
  const top = Number(anchorRect.top);
  const bottom = Number(anchorRect.bottom);
  const left = Number(anchorRect.left);
  const width = Number(anchorRect.width);
  const height = Number(anchorRect.height);
  if (![top, bottom, left].every(Number.isFinite)) return null;
  if (!(width > 0 || height > 0 || bottom > top)) return null;
  return {
    top,
    bottom,
    left,
    width: Number.isFinite(width) && width > 0 ? width : 0,
  };
}

/**
 * @param {object} opts
 * @param {{top:number,bottom:number,left:number,width:number}|null} opts.anchorRect
 * @param {number} opts.vw visualViewport.width
 * @param {number} opts.vh visualViewport.height
 * @param {number} opts.width 期望宽度（会自动钳制到视口安全边距内）
 * @param {number} opts.popoverHeight 实测浮层自然高度
 * @param {'center'|'start'} [opts.align]
 * @param {number} [opts.margin]
 */
export function computeAnchoredPopoverGeometry({
  anchorRect = null,
  vw = 1024,
  vh = 768,
  width = 280,
  popoverHeight = 140,
  align = 'center',
  margin = 8,
  gapBelow = 6,
  gapAbove = 8,
} = {}) {
  const viewportW = Math.max(240, Number(vw) || 1024);
  const viewportH = Math.max(240, Number(vh) || 768);
  const safe = Math.max(0, Number(margin) || 8);
  const usableWidth = Math.max(1, viewportW - safe * 2);
  const w = clampNumber(Math.round(Number(width) || 280), 1, usableWidth);
  const rect = readAnchorRect(anchorRect);
  const measuredHeight = Math.max(0, Number(popoverHeight) || 0);
  let left = (viewportW - w) / 2;
  let top = safe;
  let placement = 'below';

  if (rect) {
    const belowTop = rect.bottom + gapBelow;
    const fitsBelow = belowTop + measuredHeight <= viewportH - safe;
    if (fitsBelow) {
      top = belowTop;
      placement = 'below';
    } else {
      top = Math.max(safe, rect.top - gapAbove - measuredHeight);
      placement = 'above';
    }
    const anchorCenter = rect.left + rect.width / 2;
    const preferredLeft = align === 'center' ? anchorCenter - w / 2 : rect.left;
    left = clampNumber(preferredLeft, safe, Math.max(safe, viewportW - w - safe));
  }

  const finalTop = Math.max(safe, Math.round(top));
  const finalLeft = Math.round(clampNumber(left, safe, Math.max(safe, viewportW - w - safe)));
  const maxHeight = Math.max(0, Math.floor(viewportH - finalTop - safe));
  return { top: finalTop, left: finalLeft, width: w, maxHeight, placement };
}

export function computeNudgeGeometry({ anchorRect = null, vw = 1024, vh = 768, popoverHeight = 150 } = {}) {
  const viewportW = Math.max(240, Number(vw) || 1024);
  // 桌面视口放宽提醒浮层；768px 及以下保持原窄屏宽度，避免 375px 溢出。
  const width = viewportW >= 769
    ? Math.round(Math.max(320, Math.min(460, viewportW * 0.24)))
    : Math.round(Math.min(304, Math.max(240, viewportW - 16)));
  return computeAnchoredPopoverGeometry({
    anchorRect,
    vw: viewportW,
    vh,
    width,
    popoverHeight,
    align: 'center',
    margin: 8,
    gapBelow: 6,
    gapAbove: 8,
  });
}

export function computeHandPopoverGeometry({ anchorRect = null, vw = 1024, vh = 768, popoverHeight = 280 } = {}) {
  const viewportW = Math.max(240, Number(vw) || 1024);
  const width = viewportW >= 769
    ? Math.round(Math.max(340, Math.min(480, viewportW * 0.27)))
    : Math.round(Math.min(330, Math.max(238, viewportW - 16)));
  return computeAnchoredPopoverGeometry({
    anchorRect,
    vw: viewportW,
    vh,
    width,
    popoverHeight,
    align: 'start',
    margin: 8,
    gapBelow: 6,
    gapAbove: 8,
  });
}
