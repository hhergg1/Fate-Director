/**
 * Fate & Weave — 桌面端可拖拽 / 可缩放窗口运行时。
 *
 * 纯逻辑（几何钳制、居中、最大化、窄化断点、localStorage 几何记忆）全部导出，
 * 可在 Node 下直接测试。运行时 attachDesktopWindow 只在桌面宽度（>=769px）
 * 启用；窄屏立即清掉内联坐标，交回原有移动端 CSS，绝不写 bottom:0 / inset:0。
 */

export const WINDOW_GEOMETRY_STORAGE_KEY = 'fw_win_geo_v1';
export const WINDOW_GEOMETRY_DESKTOP_BREAKPOINT = 769;
export const WINDOW_LAYER_BASE = Object.freeze({
  // 快捷浮窗基准与 CSS --fd-z-panel (35010 = --tt-z-modal 35000 + 10) 对齐，
  // 上限 35014 严守在 popover (35020) 之下；工作台 35040 起、编辑器 35060 起永远更高。
  // 全部普通弹窗 / 浮窗 < 45000，低于全局 toast (--tt-z-toast = 51000)。
  float: 35010,
  workbench: 35040,
  editor: 35060,
});

const WINDOW_LAYER_SPAN = Object.freeze({
  float: 4,
  workbench: 19,
  editor: 19,
});

function toFiniteNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(value, min, max) {
  const lo = Number.isFinite(min) ? min : value;
  const hi = Number.isFinite(max) ? Math.max(lo, max) : value;
  return Math.min(hi, Math.max(lo, value));
}

function viewportSize(viewport) {
  const vw = Math.max(0, Math.round(toFiniteNumber(viewport?.width, 0)));
  const vh = Math.max(0, Math.round(toFiniteNumber(viewport?.height, 0)));
  return { width: vw, height: vh };
}

function boundsSize(bounds) {
  return {
    minWidth: Math.max(1, Math.round(toFiniteNumber(bounds?.minWidth, 320))),
    minHeight: Math.max(1, Math.round(toFiniteNumber(bounds?.minHeight, 300))),
  };
}

/**
 * 把窗口矩形钳回视口：
 *  width  ∈ [min(minWidth, vw-16), max(1, vw-16)]
 *  height ∈ [min(minHeight, vh-16), max(1, vh-16)]
 *  top    ∈ [8, max(8, vh-48)]
 *  left   ∈ [160-width, vw-160]   （左右各留 160px 可抓取边）
 */
export function clampWindowGeometry(rect, viewport, bounds = {}) {
  const vp = viewportSize(viewport);
  const { minWidth, minHeight } = boundsSize(bounds);
  const availableW = Math.max(1, vp.width - 16);
  const availableH = Math.max(1, vp.height - 16);
  const maxW = availableW;
  const maxH = availableH;
  const minW = Math.min(minWidth, maxW);
  const minH = Math.min(minHeight, maxH);
  const width = clamp(Math.round(toFiniteNumber(rect?.width, minW)), minW, maxW);
  const height = clamp(Math.round(toFiniteNumber(rect?.height, minH)), minH, maxH);
  const top = clamp(Math.round(toFiniteNumber(rect?.top, 8)), 8, Math.max(8, vp.height - 48));
  const leftLow = 160 - width;
  const leftHigh = Math.max(leftLow, vp.width - 160);
  const left = clamp(Math.round(toFiniteNumber(rect?.left, 0)), leftLow, leftHigh);
  return { left, top, width, height };
}

/** 默认尺寸居中（并钳回视口）。 */
export function computeCenteredGeometry(defaultSize, viewport, bounds = {}) {
  const vp = viewportSize(viewport);
  const { minWidth, minHeight } = boundsSize(bounds);
  const rawW = Math.round(toFiniteNumber(defaultSize?.width, minWidth));
  const rawH = Math.round(toFiniteNumber(defaultSize?.height, minHeight));
  const probe = clampWindowGeometry({ left: 0, top: 8, width: rawW, height: rawH }, vp, { minWidth, minHeight });
  const left = Math.round((vp.width - probe.width) / 2);
  const top = Math.round((vp.height - probe.height) / 2);
  return clampWindowGeometry({ left, top, width: probe.width, height: probe.height }, vp, { minWidth, minHeight });
}

/** 近似全屏：宽 94vw、高 90vh 居中并钳制。 */
export function computeMaximizedGeometry(viewport, bounds = {}) {
  const vp = viewportSize(viewport);
  const width = Math.max(1, Math.round(vp.width * 0.94));
  const height = Math.max(1, Math.round(vp.height * 0.90));
  const left = Math.round((vp.width - width) / 2);
  const top = Math.round((vp.height - height) / 2);
  return clampWindowGeometry({ left, top, width, height }, vp, bounds);
}

/** 容器宽度严格小于阈值时进入紧凑布局（759 true / 760 false）。 */
export function resolveContainerCompactState(winWidth, threshold = 760) {
  const w = Number(winWidth);
  const t = Number(threshold);
  if (!Number.isFinite(w) || !Number.isFinite(t)) return false;
  return w < t;
}

function defaultStorage(win) {
  try {
    return win?.localStorage || globalThis.localStorage || null;
  } catch {
    return null;
  }
}

function readGeometryMap(storage) {
  try {
    const raw = storage?.getItem?.(WINDOW_GEOMETRY_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function sanitizeStoredRect(value) {
  if (!value || typeof value !== 'object') return null;
  const left = Number(value.left);
  const top = Number(value.top);
  const width = Number(value.width);
  const height = Number(value.height);
  if (![left, top, width, height].every(Number.isFinite)) return null;
  if (width <= 0 || height <= 0) return null;
  return { left: Math.round(left), top: Math.round(top), width: Math.round(width), height: Math.round(height) };
}

export function loadWindowGeometry(winId, storage = defaultStorage(globalThis.window)) {
  const id = String(winId || '');
  if (!id) return null;
  const map = readGeometryMap(storage);
  return sanitizeStoredRect(map[id]);
}

export function saveWindowGeometry(winId, rect, storage = defaultStorage(globalThis.window)) {
  const id = String(winId || '');
  if (!id) return null;
  const safe = sanitizeStoredRect(rect);
  if (!safe) return null;
  const map = readGeometryMap(storage);
  map[id] = safe;
  try {
    storage?.setItem?.(WINDOW_GEOMETRY_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // 隐私模式 / 配额满：几何本次会话仍可用。
  }
  return safe;
}

export function clearWindowGeometry(winId, storage = defaultStorage(globalThis.window)) {
  const id = String(winId || '');
  if (!id) return false;
  const map = readGeometryMap(storage);
  if (!(id in map)) return false;
  delete map[id];
  try {
    storage?.setItem?.(WINDOW_GEOMETRY_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore write failure
  }
  return true;
}

const INTERACTIVE_SELECTOR = 'button,input,select,textarea,a,label,[data-no-drag],[contenteditable="true"]';
// 只在当前存活的同层窗口之间排 z；避免每次重挂（innerHTML 重绘）把层内 z 顶到
// 上限后，所有浮窗挤在同一值而无法再次置顶。
const LAYER_STACKS = { float: [], workbench: [], editor: [] };

function layerBucket(layer) {
  return layer === 'workbench' ? 'workbench' : layer === 'editor' ? 'editor' : 'float';
}

function nextLayerZ(layer) {
  const key = layerBucket(layer);
  const span = WINDOW_LAYER_SPAN[key] ?? 19;
  const highest = LAYER_STACKS[key].reduce((max, entry) => Math.max(max, Number(entry?.z) || 0), WINDOW_LAYER_BASE[key]);
  return Math.min(WINDOW_LAYER_BASE[key] + span, highest + 1);
}

function orderLayer(layer, topEntry = null) {
  const key = layerBucket(layer);
  const stack = LAYER_STACKS[key];
  const base = WINDOW_LAYER_BASE[key];
  const span = WINDOW_LAYER_SPAN[key] ?? 19;
  if (!topEntry) return;
  if (!stack.includes(topEntry)) stack.push(topEntry);
  const others = stack.filter((entry) => entry !== topEntry);
  const highestOther = others.reduce((max, entry) => Math.max(max, Number(entry?.z) || 0), base);
  const topZ = Number(topEntry.z) || 0;
  // 已经严格位于同层最上方时，不重复抬升。
  if (topZ > highestOther && others.every((entry) => (Number(entry?.z) || 0) < topZ)) return;
  // 正常情况只给置顶窗口分配一个更高的 z，保留其它窗口原值（避免每次重绘整体降层）。
  if (highestOther < base + span) {
    try { topEntry.setZ?.(highestOther + 1); } catch { /* ignore */ }
    return;
  }
  // 档位耗尽时压缩重排：仍保证本次窗口严格最高，且严格不超过本层封顶。
  const ordered = stack.slice().sort((a, b) => (Number(a?.z) || 0) - (Number(b?.z) || 0));
  const index = ordered.indexOf(topEntry);
  if (index >= 0) ordered.splice(index, 1);
  ordered.push(topEntry);
  ordered.forEach((entry, slot) => {
    try { entry?.setZ?.(Math.min(base + span, base + slot + 1)); } catch { /* ignore */ }
  });
}

function registerLayerEntry(entry) {
  const bucket = layerBucket(entry.key);
  if (!LAYER_STACKS[bucket].includes(entry)) LAYER_STACKS[bucket].push(entry);
  orderLayer(bucket, entry);
}

function unregisterLayerEntry(entry) {
  const bucket = layerBucket(entry.key);
  const index = LAYER_STACKS[bucket].indexOf(entry);
  if (index >= 0) LAYER_STACKS[bucket].splice(index, 1);
}

function raiseLayerEntry(entry) {
  const bucket = layerBucket(entry.key);
  if (!LAYER_STACKS[bucket].includes(entry)) LAYER_STACKS[bucket].push(entry);
  orderLayer(bucket, entry);
}

function isInteractiveTarget(target) {
  try {
    if (target && typeof target.closest === 'function') {
      if (target.closest('button, input, select, textarea, a, label, [data-no-drag], [contenteditable="true"]')) return true;
    }
    const tag = String(target?.tagName || '').toLowerCase();
    return ['button', 'input', 'select', 'textarea', 'a', 'label'].includes(tag);
  } catch {
    return false;
  }
}

/**
 * 接入桌面窗口：拖动标题栏、双击最大化切换、↺ 复位、可缩放、内存几何、紧凑类。
 * 仅在 window.innerWidth >= 769 启用；窄屏清理内联坐标与注入的桌面手柄。
 */
export function attachDesktopWindow(options = {}) {
  const {
    winId = 'window',
    winEl = null,
    headerEl = null,
    backdropEl = null,
    defaultSize = { width: 640, height: 520 },
    minSize = { width: 320, height: 300 },
    compactThreshold = 760,
    resizable = true,
    nonBlocking = false,
    onReset = null,
    onExitDesktop = null,
    layer = null,
    storage = null,
    win: injectedWin = null,
    doc: injectedDoc = null,
  } = options;

  const noopController = { destroy() {}, refresh() {}, reset() {}, isActive: () => false, getGeometry: () => null };
  if (!winEl || typeof winEl.addEventListener !== 'function') return noopController;

  const doc = injectedDoc || winEl.ownerDocument || globalThis.document || null;
  const win = injectedWin || doc?.defaultView || globalThis.window || null;
  if (!win) return noopController;
  const store = storage || defaultStorage(win);
  const layerKey = layer || (winId === 'workbench' ? 'workbench' : winId === 'workshop-editor' ? 'editor' : 'float');
  const minBounds = {
    minWidth: Math.max(1, Math.round(toFiniteNumber(minSize?.minWidth ?? minSize?.width, 320))),
    minHeight: Math.max(1, Math.round(toFiniteNumber(minSize?.minHeight ?? minSize?.height, 300))),
  };

  let active = false;
  let destroyed = false;
  let currentRect = null;
  let previousRect = null;
  let isMaximized = false;
  let compact = false;
  let wide = false;
  let resetBtn = null;
  let handles = [];
  let resetClickHandler = null;
  let handleList = [];
  let resizeObserver = null;
  let drag = null;
  let resize = null;
  let zValue = null;
  let header = null;
  let resizeTimer = null;
  let lastResizeAt = 0;
  const layerEntry = {
    key: layerKey,
    z: 0,
    setZ(next) {
      zValue = next;
      this.z = next;
      applyZ();
    },
  };

  function viewport() {
    return {
      width: Math.max(1, Math.round(toFiniteNumber(win.innerWidth, 1024))),
      height: Math.max(1, Math.round(toFiniteNumber(win.innerHeight, 768))),
    };
  }

  function resolveDefaultSize() {
    if (typeof defaultSize === 'function') {
      try {
        const vp = viewport();
        const computed = defaultSize({ viewport: vp, width: vp.width, height: vp.height });
        if (computed && typeof computed === 'object') return computed;
      } catch { /* ignore */ }
      return { width: 640, height: 520 };
    }
    return defaultSize || { width: 640, height: 520 };
  }

  const isDesktopViewport = () => viewport().width >= WINDOW_GEOMETRY_DESKTOP_BREAKPOINT;

  function applyZ() {
    if (zValue == null) return;
    if (winEl.style) winEl.style.zIndex = String(zValue);
    if (backdropEl && backdropEl !== winEl && backdropEl.style) {
      backdropEl.style.zIndex = String(zValue);
    }
  }

  function raise() {
    if (!active || !nonBlocking) return;
    raiseLayerEntry(layerEntry);
  }

  function applyRect(rect, { writeStyle = true } = {}) {
    currentRect = { left: Math.round(rect.left), top: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) };
    if (writeStyle && winEl.style) {
      winEl.style.position = 'fixed';
      winEl.style.left = `${currentRect.left}px`;
      winEl.style.top = `${currentRect.top}px`;
      winEl.style.width = `${currentRect.width}px`;
      winEl.style.height = `${currentRect.height}px`;
      winEl.style.margin = '0';
    }
    return currentRect;
  }

  function updateCompact(overrideWidth) {
    if (!active) return;
    let width = Number.isFinite(overrideWidth) && overrideWidth > 0 ? overrideWidth : 0;
    try {
      if (!width) {
        const measured = typeof winEl.getBoundingClientRect === 'function' ? winEl.getBoundingClientRect()?.width : 0;
        if (Number.isFinite(measured) && measured > 0) width = measured;
      }
    } catch { /* ignore */ }
    if (!Number.isFinite(width) || width <= 0) width = currentRect?.width || 0;
    const next = resolveContainerCompactState(width, compactThreshold);
    compact = next;
    if (winEl.classList) winEl.classList.toggle('fw-win-compact', next);
    wide = Number.isFinite(width) && width >= 1200;
    if (winEl.classList) winEl.classList.toggle('fw-win-wide', !next && wide);
  }

  function setBackdropMode() {
    if (!backdropEl?.classList) return;
    backdropEl.classList.add('fw-win-backdrop');
    backdropEl.classList.toggle('fw-win-backdrop-docked', nonBlocking === true);
  }

  function removeBackdropMode() {
    if (!backdropEl?.classList) return;
    backdropEl.classList.remove('fw-win-backdrop');
    backdropEl.classList.remove('fw-win-backdrop-docked');
  }

  function createControls() {
    if (header && typeof doc?.createElement === 'function') {
      try {
        resetBtn = doc.createElement('button');
        resetBtn.type = 'button';
        resetBtn.className = 'fw-win-btn fw-win-reset';
        resetBtn.setAttribute('data-no-drag', '');
        resetBtn.setAttribute('data-fw-win-reset', winId);
        resetBtn.setAttribute('title', '恢复默认位置与大小');
        resetBtn.setAttribute('aria-label', '恢复默认位置与大小');
        resetBtn.textContent = '↺';
        resetClickHandler = (e) => onResetClick(e);
        resetBtn.addEventListener('click', resetClickHandler);
        const actions = header.querySelector?.('[data-fw-win-actions], .fd-l1-tools, .fd-ws-editor-head-actions, .fd-modal-head-actions');
        if (actions && typeof actions.appendChild === 'function') {
          const closeBtn = actions.querySelector?.('.fd-panel-close, .fd-modal-close, .fd-icon-btn[aria-label*="关闭"], [data-fd-ws-act="editor-close"]');
          if (closeBtn && typeof actions.insertBefore === 'function') actions.insertBefore(resetBtn, closeBtn);
          else actions.appendChild(resetBtn);
        }
        else if (header.lastElementChild && header.children?.length > 1) header.insertBefore(resetBtn, header.lastElementChild);
        else header.appendChild(resetBtn);
      } catch {
        resetBtn = null;
        resetClickHandler = null;
      }
    }
    if (resizable && typeof doc?.createElement === 'function') {
      for (const dir of ['e', 's', 'se']) {
        try {
          const handle = doc.createElement('div');
          handle.className = `fw-win-resize-handle fw-win-resize-${dir}`;
          handle.setAttribute('data-fw-resize', dir);
          handle.setAttribute('aria-hidden', 'true');
          if (dir === 'se') handle.textContent = '◿';
          handle.addEventListener('pointerdown', onResizePointerDown);
          handleList.push({ handle, listener: onResizePointerDown });
          winEl.appendChild(handle);
          handles.push(handle);
        } catch { /* ignore */ }
      }
    }
  }

  function removeControls() {
    try {
      if (resetBtn && resetClickHandler) resetBtn.removeEventListener('click', resetClickHandler);
      resetBtn?.remove?.();
    } catch { /* ignore */ }
    resetBtn = null;
    resetClickHandler = null;
    for (const entry of handleList) {
      try { entry.handle?.removeEventListener?.('pointerdown', entry.listener); entry.handle?.remove?.(); } catch { /* ignore */ }
    }
    handleList = [];
    handles = [];
  }

  function resolveHeader() {
    return winEl.querySelector?.('.fd-modal-head, .fd-l1-header, .fd-inspector-head, .fd-ws-editor-head, [data-fw-drag-handle]')
      || winEl.firstElementChild
      || null;
  }

  /**
   * 宿主重写 innerHTML 后调用：不重置当前窗口几何，只把标题栏/复位键/缩放手柄重新挂到新 DOM。
   */
  function syncDom() {
    if (destroyed || !active) return;
    const nextHeader = resolveHeader();
    const headerChanged = nextHeader !== header;
    if (headerChanged) {
      if (header && typeof header.removeEventListener === 'function') {
        header.removeEventListener('pointerdown', onHeaderPointerDown);
        header.removeEventListener('dblclick', onHeaderDoubleClick);
        header.removeAttribute?.('data-fw-drag-handle');
      }
      header = nextHeader;
      if (header) {
        header.setAttribute?.('data-fw-drag-handle', '');
        header.addEventListener?.('pointerdown', onHeaderPointerDown);
        header.addEventListener?.('dblclick', onHeaderDoubleClick);
      }
    }
    const controlsAlive = resetBtn && (typeof winEl.contains !== 'function' || winEl.contains(resetBtn))
      && handles.length > 0 && handles.every((h) => typeof winEl.contains !== 'function' || winEl.contains(h));
    if (headerChanged || !controlsAlive) {
      removeControls();
      createControls();
    }
    updateCompact();
  }

  function applyInitialGeometry() {
    const vp = viewport();
    const saved = loadWindowGeometry(winId, store);
    const rect = saved
      ? clampWindowGeometry(saved, vp, minBounds)
      : computeCenteredGeometry(resolveDefaultSize(), vp, minBounds);
    applyRect(rect);
    updateCompact();
  }

  function clearMobileInlineGeometry() {
    if (winEl.classList) {
      winEl.classList.remove('fw-win', 'fw-desktop-win', 'fw-win-attached', 'fw-win-compact', 'fw-win-wide', 'fw-win-maximized', 'fw-win-dragging', 'fw-win-resizing');
    }
    try {
      if (winEl.style) {
        winEl.style.removeProperty('position');
        winEl.style.removeProperty('left');
        winEl.style.removeProperty('top');
        winEl.style.removeProperty('width');
        winEl.style.removeProperty('height');
        winEl.style.removeProperty('max-height');
        winEl.style.removeProperty('max-width');
        winEl.style.removeProperty('transform');
        winEl.style.removeProperty('margin');
        winEl.style.removeProperty('z-index');
      }
    } catch { /* ignore */ }
    removeBackdropMode();
    try {
      if (backdropEl && backdropEl !== winEl && backdropEl.style) backdropEl.style.removeProperty('z-index');
    } catch { /* ignore */ }
  }

  function cleanupActive() {
    unregisterLayerEntry(layerEntry);
    removeControls();
    if (header && typeof header.removeEventListener === 'function') {
      header.removeEventListener('pointerdown', onHeaderPointerDown);
      header.removeEventListener('dblclick', onHeaderDoubleClick);
      header.removeAttribute?.('data-fw-drag-handle');
    }
    try { winEl.removeEventListener?.('pointerdown', onWindowPointerDown, true); } catch { /* ignore */ }
    header = null;
    win.removeEventListener('pointermove', onPointerMove);
    win.removeEventListener('pointerup', onPointerEnd);
    win.removeEventListener('pointercancel', onPointerEnd);
    try { resizeObserver?.disconnect?.(); } catch { /* ignore */ }
    resizeObserver = null;
    clearMobileInlineGeometry();
    active = false;
    currentRect = null;
    previousRect = null;
    isMaximized = false;
    compact = false;
    wide = false;
    zValue = null;
    drag = null;
    resize = null;
  }

  function activate() {
    if (active || destroyed) return;
    active = true;
    header = headerEl
      || winEl.querySelector?.('.fd-modal-head, .fd-l1-header, .fd-inspector-head, .fd-ws-editor-head, [data-fw-drag-handle]')
      || winEl.firstElementChild
      || null;
    if (winEl.classList) winEl.classList.add('fw-win', 'fw-win-attached');
    setBackdropMode();
    if (header && typeof header.addEventListener === 'function') {
      header.setAttribute('data-fw-drag-handle', '');
      header.addEventListener('pointerdown', onHeaderPointerDown);
      header.addEventListener('dblclick', onHeaderDoubleClick);
    }
    if (typeof winEl.addEventListener === 'function') winEl.addEventListener('pointerdown', onWindowPointerDown, true);
    createControls();
    zValue = null;
    layerEntry.z = 0;
    registerLayerEntry(layerEntry);
    applyInitialGeometry();
    if (win?.ResizeObserver) {
      try {
        resizeObserver = new win.ResizeObserver((entries) => {
          const observedWidth = Number(entries?.[0]?.contentRect?.width);
          updateCompact(Number.isFinite(observedWidth) ? observedWidth : undefined);
        });
        resizeObserver.observe(winEl);
      } catch { resizeObserver = null; }
    }
  }

  function onWindowPointerDown() {
    raise();
  }

  function onHeaderPointerDown(e) {
    if (!active) return;
    if (e.button !== undefined && e.button !== 0) return;
    if (isInteractiveTarget(e.target)) return;
    if (!currentRect) return;
    drag = {
      pointerId: e.pointerId,
      startX: Number(e.clientX) || 0,
      startY: Number(e.clientY) || 0,
      startRect: { ...currentRect },
      target: e.currentTarget,
    };
    if (winEl.classList) winEl.classList.add('fw-win-dragging');
    try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
    win.addEventListener('pointermove', onPointerMove);
    win.addEventListener('pointerup', onPointerEnd);
    win.addEventListener('pointercancel', onPointerEnd);
  }

  function onResizePointerDown(e) {
    if (!active || !currentRect) return;
    if (e.button !== undefined && e.button !== 0) return;
    const dir = e.currentTarget?.getAttribute?.('data-fw-resize') || 'se';
    resize = {
      pointerId: e.pointerId,
      dir,
      startX: Number(e.clientX) || 0,
      startY: Number(e.clientY) || 0,
      startRect: { ...currentRect },
      target: e.currentTarget,
    };
    if (winEl.classList) winEl.classList.add('fw-win-resizing');
    try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
    try { e.stopPropagation?.(); e.preventDefault?.(); } catch { /* ignore */ }
    win.addEventListener('pointermove', onPointerMove);
    win.addEventListener('pointerup', onPointerEnd);
    win.addEventListener('pointercancel', onPointerEnd);
  }

  function onPointerMove(e) {
    if (!active) return;
    if (drag) {
      if (isMaximized) {
        // 拖动直接离开最大化状态，后续双击可回到拖动前几何。
        isMaximized = false;
        if (winEl.classList) winEl.classList.remove('fw-win-maximized');
      }
      const dx = (Number(e.clientX) || 0) - drag.startX;
      const dy = (Number(e.clientY) || 0) - drag.startY;
      const moved = clampWindowGeometry({ ...drag.startRect, left: drag.startRect.left + dx, top: drag.startRect.top + dy }, viewport(), minBounds);
      applyRect(moved);
      return;
    }
    if (resize) {
      const dx = (Number(e.clientX) || 0) - resize.startX;
      const dy = (Number(e.clientY) || 0) - resize.startY;
      const vp = viewport();
      const minW = Math.min(minBounds.minWidth, Math.max(1, vp.width - 16));
      const minH = Math.min(minBounds.minHeight, Math.max(1, vp.height - 16));
      const start = resize.startRect;
      let width = start.width;
      let height = start.height;
      if (resize.dir === 'e' || resize.dir === 'se') {
        width = clamp(start.width + dx, minW, Math.min(Math.max(1, vp.width - 16), Math.max(minW, vp.width - start.left)));
      }
      if (resize.dir === 's' || resize.dir === 'se') {
        height = clamp(start.height + dy, minH, Math.min(Math.max(1, vp.height - 16), Math.max(minH, vp.height - start.top)));
      }
      applyRect({ ...start, width, height });
    }
  }

  function onPointerEnd(e) {
    if (drag) {
      try { drag.target?.releasePointerCapture?.(drag.pointerId); } catch { /* ignore */ }
      drag = null;
      if (winEl.classList) winEl.classList.remove('fw-win-dragging');
      const clamped = clampWindowGeometry(currentRect, viewport(), minBounds);
      applyRect(clamped);
      saveWindowGeometry(winId, clamped, store);
      updateCompact();
    }
    if (resize) {
      try { resize.target?.releasePointerCapture?.(resize.pointerId); } catch { /* ignore */ }
      resize = null;
      if (winEl.classList) winEl.classList.remove('fw-win-resizing');
      const clamped = clampWindowGeometry(currentRect, viewport(), minBounds);
      applyRect(clamped);
      saveWindowGeometry(winId, clamped, store);
      updateCompact();
    }
    win.removeEventListener('pointermove', onPointerMove);
    win.removeEventListener('pointerup', onPointerEnd);
    win.removeEventListener('pointercancel', onPointerEnd);
  }

  function onHeaderDoubleClick(e) {
    if (!active) return;
    if (isInteractiveTarget(e.target)) return;
    e.preventDefault?.();
    const vp = viewport();
    const maxGeo = computeMaximizedGeometry(vp, minBounds);
    const alreadyMax = isMaximized || (currentRect
      && Math.abs(currentRect.width - maxGeo.width) < 2 && Math.abs(currentRect.height - maxGeo.height) < 2);
    if (alreadyMax) {
      const restoreTo = previousRect || computeCenteredGeometry(resolveDefaultSize(), vp, minBounds);
      applyRect(clampWindowGeometry(restoreTo, vp, minBounds));
      isMaximized = false;
      previousRect = null;
      if (winEl.classList) winEl.classList.remove('fw-win-maximized');
    } else {
      previousRect = currentRect ? { ...currentRect } : null;
      applyRect(maxGeo);
      isMaximized = true;
      if (winEl.classList) winEl.classList.add('fw-win-maximized');
    }
    saveWindowGeometry(winId, currentRect, store);
    updateCompact();
  }

  function onResetClick(e) {
    e?.preventDefault?.();
    e?.stopPropagation?.();
    if (typeof onReset === 'function') {
      try { onReset(); } catch { /* ignore */ }
    }
    clearWindowGeometry(winId, store);
    previousRect = null;
    isMaximized = false;
    if (winEl.classList) winEl.classList.remove('fw-win-maximized');
    applyRect(computeCenteredGeometry(resolveDefaultSize(), viewport(), minBounds));
    updateCompact();
  }

  function applyViewportResize() {
    refresh();
    if (active && !drag && !resize) saveWindowGeometry(winId, currentRect, store);
  }

  function onViewportResize() {
    const now = Date.now();
    const minGap = 60;
    if (now - lastResizeAt >= minGap) {
      lastResizeAt = now;
      if (resizeTimer) {
        try { clearTimeout(resizeTimer); } catch { /* ignore */ }
        resizeTimer = null;
      }
      applyViewportResize();
      return;
    }
    if (resizeTimer) return;
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      lastResizeAt = Date.now();
      applyViewportResize();
    }, minGap);
  }

  function refresh() {
    if (destroyed) return;
    if (!isDesktopViewport()) {
      const wasActive = active;
      if (active) cleanupActive();
      else clearMobileInlineGeometry();
      if (wasActive && typeof onExitDesktop === 'function') {
        try { onExitDesktop(); } catch { /* ignore */ }
      }
      return;
    }
    if (!active) {
      activate();
      return;
    }
    syncDom();
    if (currentRect) {
      applyRect(clampWindowGeometry(currentRect, viewport(), minBounds));
      updateCompact();
    }
  }

  function reset() {
    onResetClick(null);
  }

  // 初始状态：移动端不挂任何桌面坐标，并主动清掉可能残留的内联尺寸；桌面才启用。
  win.addEventListener('resize', onViewportResize);
  if (isDesktopViewport()) activate();
  else clearMobileInlineGeometry();

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (resizeTimer) {
      try { clearTimeout(resizeTimer); } catch { /* ignore */ }
      resizeTimer = null;
    }
    win.removeEventListener('resize', onViewportResize);
    win.removeEventListener('pointermove', onPointerMove);
    win.removeEventListener('pointerup', onPointerEnd);
    win.removeEventListener('pointercancel', onPointerEnd);
    if (header && typeof header.removeEventListener === 'function') {
      header.removeEventListener('pointerdown', onHeaderPointerDown);
      header.removeEventListener('dblclick', onHeaderDoubleClick);
      header.removeAttribute?.('data-fw-drag-handle');
    }
    try { winEl.removeEventListener?.('pointerdown', onWindowPointerDown, true); } catch { /* ignore */ }
    try { resizeObserver?.disconnect?.(); } catch { /* ignore */ }
    resizeObserver = null;
    cleanupActive();
  }

  return {
    refresh,
    syncDom,
    reset,
    destroy,
    isActive: () => active,
    isCompact: () => compact,
    getGeometry: () => (currentRect ? { ...currentRect } : null),
  };
}

export default {
  WINDOW_GEOMETRY_STORAGE_KEY,
  WINDOW_GEOMETRY_DESKTOP_BREAKPOINT,
  WINDOW_LAYER_BASE,
  clampWindowGeometry,
  computeCenteredGeometry,
  computeMaximizedGeometry,
  resolveContainerCompactState,
  loadWindowGeometry,
  saveWindowGeometry,
  clearWindowGeometry,
  attachDesktopWindow,
  nextLayerZ,
};
