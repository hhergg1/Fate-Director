/**
 * 悬浮层：电脑端常驻迷你条；手机端贴边浮球 ↔ 紧凑迷你条。
 *
 * 严格分离：
 * - 这里的 DOM（#fd-floating-root）永远只是迷你控制条 / 浮球，绝不包含 L1 Tab 面板；
 * - L1 面板由 microPanel 独立创建，点胶囊文字时临时弹出，关闭后悬浮层自动恢复。
 *
 * 所有 fixed 元素只写 left / top，并显式 right/bottom:auto、transform:none：
 * 酒馆移动端 html 高度可能塌缩为 0，任何 bottom:0 / inset:0 都会飞出视口。
 */
import { normalizeFloatingBarPos, normalizeFloatingPos } from '../core/schema.js';
import { saveGlobalSettings } from '../storage.js';
import { showToastMessage } from './dom.js';
import { APP_DISPLAY_NAME } from '../constants.js';

export const ORB_SIZE = 40;
export const SAFE_MARGIN = 8;
export const DRAG_THRESHOLD = 5;
export const COMPACT_BREAKPOINT = 640;

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function viewportSize() {
  if (typeof window === 'undefined') return { width: 1024, height: 768 };
  const vv = window.visualViewport;
  return {
    width: Math.max(240, Number(vv?.width) || window.innerWidth || 1024),
    height: Math.max(240, Number(vv?.height) || window.innerHeight || 768),
  };
}

/**
 * 当前焦点是否落在可编辑控件上（输入框 / 文本域 / 可编辑区）。
 * 安卓 Chrome 默认 resize 模式下软键盘会同时压矮布局视口，单靠视口高差无法识别。
 */
function isEditableFocused() {
  if (typeof document === 'undefined') return false;
  const active = document.activeElement;
  if (!active) return false;
  const tag = String(active.tagName || '').toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = String(active.type || 'text').toLowerCase();
    return !['button', 'checkbox', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'].includes(type);
  }
  return Boolean(active.isContentEditable);
}

/**
 * 软键盘弹起时 visualViewport 会明显矮于布局视口（innerHeight / clientHeight），
 * 或者焦点正停留在可编辑控件上。此时拖拽夹取只服务于当前可见区域，
 * 松手坐标不得写回存储，避免键盘收起后入口“跳走”。
 */
function isSoftwareKeyboardOpen() {
  if (isEditableFocused()) return true;
  if (typeof window === 'undefined') return false;
  const vv = window.visualViewport;
  if (!vv) return false;
  const layoutHeight = Math.max(
    Number(window.innerHeight) || 0,
    typeof document !== 'undefined' ? Number(document.documentElement?.clientHeight) || 0 : 0,
  );
  const visualHeight = Number(vv.height) || 0;
  return layoutHeight > 0 && visualHeight > 0 && layoutHeight - visualHeight > 120;
}

/** 电脑端使用常驻迷你条，手机端使用浮球 / 紧凑条。 */
export function isDesktopViewport(viewportWidth) {
  return (Number(viewportWidth) || 0) > COMPACT_BREAKPOINT;
}

/**
 * 计算手机端贴边球位置：纵向比例映射到可移动区间，始终落在安全区。
 */
export function computeOrbPosition({
  viewportWidth,
  viewportHeight,
  edge = 'right',
  yRatio = 0.35,
  orbSize = ORB_SIZE,
  margin = SAFE_MARGIN,
} = {}) {
  const vw = Math.max(orbSize + margin * 2, Number(viewportWidth) || 1024);
  const vh = Math.max(orbSize + margin * 2, Number(viewportHeight) || 768);
  const size = Math.max(16, Number(orbSize) || ORB_SIZE);
  const safe = Math.max(0, Number(margin) || 0);
  const maxLeft = Math.max(safe, vw - size - safe);
  const maxTop = Math.max(safe, vh - size - safe);
  const ratio = clamp(Number.isFinite(Number(yRatio)) ? Number(yRatio) : 0.35, 0.08, 0.88);
  return {
    left: Math.round(edge === 'left' ? safe : maxLeft),
    top: Math.round(clamp(ratio * (vh - size), safe, maxTop)),
  };
}

/**
 * 计算电脑端迷你条位置：xRatio / yRatio 都是「可移动区间」的比例。
 */
export function computeDesktopBarPosition({
  viewportWidth,
  viewportHeight,
  barWidth = 520,
  barHeight = 36,
  xRatio = 0.72,
  yRatio = 0.35,
  margin = SAFE_MARGIN,
} = {}) {
  const vw = Math.max(160, Number(viewportWidth) || 1024);
  const vh = Math.max(120, Number(viewportHeight) || 768);
  const safe = Math.max(0, Number(margin) || 0);
  const width = clamp(Number(barWidth) || 520, 120, Math.max(120, vw - safe * 2));
  const height = clamp(Number(barHeight) || 36, 24, Math.max(24, vh - safe * 2));
  const x = clamp(Number(xRatio) || 0, 0, 1);
  const y = clamp(Number(yRatio) || 0, 0, 1);
  return {
    left: Math.round(clamp(x * (vw - width), safe, Math.max(safe, vw - width - safe))),
    top: Math.round(clamp(y * (vh - height), safe, Math.max(safe, vh - height - safe))),
    width,
    height,
  };
}

/**
 * 恢复电脑端自由悬浮条的保存位置：优先新字段 floatingBarPos，旧档回退
 * floatingPos，再按当前视口重新计算并钳制在安全范围内（缩屏不会飞出）。
 */
export function resolveFloatingBarPosition({
  floatingBarPos,
  floatingPos,
  viewportWidth,
  viewportHeight,
  barWidth = 520,
  barHeight = 36,
  margin = SAFE_MARGIN,
} = {}) {
  const stored = normalizeFloatingBarPos(floatingBarPos);
  const legacy = normalizeFloatingPos(floatingPos && typeof floatingPos === 'object' ? floatingPos : {});
  return computeDesktopBarPosition({
    viewportWidth,
    viewportHeight,
    barWidth,
    barHeight,
    margin,
    xRatio: stored ? stored.xRatio : legacy.xRatio,
    yRatio: stored ? stored.yRatio : legacy.yRatio,
  });
}

/**
 * 计算手机端展开态迷你条位置：贴合同一边缘，纵向跟随球体并防出界。
 */
export function computeDockPosition({
  viewportWidth,
  viewportHeight,
  edge = 'right',
  orbTop = 0,
  dockWidth = 336,
  dockHeight = 76,
  margin = SAFE_MARGIN,
} = {}) {
  const vw = Math.max(160, Number(viewportWidth) || 1024);
  const vh = Math.max(160, Number(viewportHeight) || 768);
  const safe = Math.max(0, Number(margin) || 0);
  const width = clamp(Number(dockWidth) || 336, 120, Math.max(120, vw - safe * 2));
  const height = Math.max(24, Number(dockHeight) || 76);
  const left = edge === 'left' ? safe : Math.max(safe, vw - width - safe);
  const top = clamp(Number(orbTop) || safe, safe, Math.max(safe, vh - height - safe));
  return { left: Math.round(left), top: Math.round(top), width };
}

/** 指针位移 <= 5px 视为点击，> 5px 进入拖拽。 */
export function classifyPointerGesture({ dx = 0, dy = 0, threshold = DRAG_THRESHOLD } = {}) {
  const distance = Math.hypot(Number(dx) || 0, Number(dy) || 0);
  return distance > Math.max(0, Number(threshold) || 0) ? 'drag' : 'click';
}

/** 手机端松手后按球心最近边缘磁吸，并把纵向位置换算为可持久化比例。 */
export function resolveFloatingPosFromPoint({
  left = 0,
  top = 0,
  viewportWidth,
  viewportHeight,
  orbSize = ORB_SIZE,
  margin = SAFE_MARGIN,
} = {}) {
  const vw = Math.max(orbSize + margin * 2, Number(viewportWidth) || 1024);
  const vh = Math.max(orbSize + margin * 2, Number(viewportHeight) || 768);
  const size = Math.max(16, Number(orbSize) || ORB_SIZE);
  const safe = Math.max(0, Number(margin) || 0);
  const centerX = (Number(left) || 0) + size / 2;
  const maxTop = Math.max(safe, vh - size - safe);
  const topClamped = clamp(Number(top) || 0, safe, maxTop);
  return normalizeFloatingPos({
    edge: centerX < vw / 2 ? 'left' : 'right',
    yRatio: topClamped / Math.max(1, vh - size),
  });
}

/** 电脑端松手后保存自由位置比例。 */
export function resolveDesktopFloatingPosFromPoint({
  left = 0,
  top = 0,
  viewportWidth,
  viewportHeight,
  barWidth = 520,
  barHeight = 36,
  margin = SAFE_MARGIN,
} = {}) {
  const vw = Math.max(160, Number(viewportWidth) || 1024);
  const vh = Math.max(120, Number(viewportHeight) || 768);
  const safe = Math.max(0, Number(margin) || 0);
  const width = clamp(Number(barWidth) || 520, 120, Math.max(120, vw - safe * 2));
  const height = clamp(Number(barHeight) || 36, 24, Math.max(24, vh - safe * 2));
  const leftClamped = clamp(Number(left) || 0, safe, Math.max(safe, vw - width - safe));
  const topClamped = clamp(Number(top) || 0, safe, Math.max(safe, vh - height - safe));
  return {
    xRatio: leftClamped / Math.max(1, vw - width),
    yRatio: clamp(topClamped / Math.max(1, vh - height), 0, 1),
  };
}

/**
 * @param {{
 *   kernel: ReturnType<typeof import('./capsuleKernel.js').createCapsuleKernel>,
 *   host: object,
 *   getGlobalSettings: () => object,
 *   getChatState: () => object,
 *   onSetDisplayMode?: (mode: 'floor'|'floating'|'wand_only') => void,
 *   closePanel?: () => void,
 *   isOverlayOpen?: () => boolean,
 * }} deps
 */
export function createFloatingDock({
  kernel,
  host,
  getGlobalSettings,
  getChatState,
  onSetDisplayMode,
  closePanel,
  isOverlayOpen,
}) {
  let rootEl = null;
  let orbEl = null;
  let miniBarEl = null;
  let capsulesEl = null;
  let view = null;
  let lastArgs = null;
  let expanded = false;
  let idleTimer = null;
  let snapTimer = null;
  let snapAnim = null;
  let drag = null;
  let suppressClickUntil = 0;
  let currentLeft = 0;
  let currentTop = 0;
  let currentWidth = ORB_SIZE;
  let currentHeight = ORB_SIZE;
  let documentClickListener = null;
  let resizeListener = null;
  let visualViewportListener = null;
  let globalPointerEndListener = null;
  let lastMode = null;
  let overlayWasOpen = false;
  let resizeTimer = null;
  let dockedActive = false;

  function isDesktop() {
    return isDesktopViewport(viewportSize().width);
  }

  function applyFixedPosition(el, left, top) {
    if (!el) return;
    el.style.position = 'fixed';
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
    el.style.right = 'auto';
    el.style.bottom = 'auto';
    el.style.transform = 'none';
  }

  function rectSize(el, fallbackWidth, fallbackHeight) {
    const rect = typeof el?.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
    const width = Number(rect?.width);
    const height = Number(rect?.height);
    return {
      width: Number.isFinite(width) && width > 100 ? width : fallbackWidth,
      height: Number.isFinite(height) && height > 24 ? height : fallbackHeight,
    };
  }

  function resolveFormSheld() {
    if (typeof document === 'undefined') return null;
    try {
      return document.getElementById?.('form_sheld')
        || document.querySelector?.('#form_sheld')
        || null;
    } catch {
      return null;
    }
  }

  function attachDockedBar(formEl) {
    if (!miniBarEl || !formEl) return;
    if (miniBarEl.parentNode !== formEl) {
      if (typeof formEl.insertBefore === 'function') {
        try {
          formEl.insertBefore(miniBarEl, formEl.firstChild || null);
        } catch {
          formEl.appendChild?.(miniBarEl);
        }
      } else {
        formEl.appendChild?.(miniBarEl);
      }
    }
    miniBarEl.classList?.add?.('fd-floating-bar--docked');
    dockedActive = true;
  }

  function leaveDocked() {
    if (miniBarEl) {
      miniBarEl.classList?.remove?.('fd-floating-bar--docked');
      const parent = miniBarEl.parentNode;
      if (parent && parent !== rootEl) {
        if (typeof parent.removeChild === 'function') parent.removeChild(miniBarEl);
        else miniBarEl.remove?.();
      }
      if (rootEl && miniBarEl.parentNode !== rootEl) rootEl.appendChild(miniBarEl);
    }
    dockedActive = false;
  }

  // ---------- DOM ----------

  function ensureRoot() {
    if (typeof document === 'undefined' || !document.body) return null;
    if (rootEl?.isConnected) return rootEl;

    rootEl = document.createElement('div');
    rootEl.id = 'fd-floating-root';
    rootEl.className = 'fd-floating-root fd-portal-root';

    orbEl = document.createElement('button');
    orbEl.type = 'button';
    orbEl.id = 'fd-floating-orb';
    orbEl.className = 'fd-floating-orb fw-compact-fixed-ui';
    orbEl.setAttribute('aria-label', `${APP_DISPLAY_NAME} 悬浮窗`);
    orbEl.setAttribute('aria-expanded', 'false');
    orbEl.innerHTML = '<span class="fd-floating-orb-icon">🎲</span><span class="fd-floating-orb-sleep">💤</span><span class="fd-floating-orb-armed">⏳</span>';
    orbEl.addEventListener('pointerdown', onTriggerPointerDown);
    orbEl.addEventListener('click', onOrbClick);
    orbEl.addEventListener('pointerenter', wake);
    orbEl.addEventListener('pointerleave', scheduleIdleFade);
    orbEl.addEventListener('touchstart', wake, { passive: true });
    orbEl.addEventListener('focus', wake);
    orbEl.addEventListener('blur', scheduleIdleFade);

    miniBarEl = document.createElement('div');
    miniBarEl.id = 'fd-floating-minibar';
    miniBarEl.className = 'fd-floating-minibar fw-compact-fixed-ui';
    miniBarEl.setAttribute('role', 'toolbar');
    miniBarEl.setAttribute('aria-label', `${APP_DISPLAY_NAME} 悬浮快捷条`);
    miniBarEl.addEventListener('pointerdown', onBarPointerDown);
    miniBarEl.addEventListener('pointerenter', wake);
    miniBarEl.addEventListener('pointerleave', scheduleIdleFade);

    const handle = document.createElement('span');
    handle.className = 'fd-floating-drag-handle';
    handle.id = 'fd-floating-drag-handle';
    handle.textContent = '⋮⋮';
    handle.title = '按住拖动悬浮条';
    handle.addEventListener('pointerdown', onTriggerPointerDown);

    capsulesEl = document.createElement('div');
    capsulesEl.className = 'fd-floating-capsules';
    view = kernel.createEngineBar();
    capsulesEl.appendChild(view.groups.dice.group);
    capsulesEl.appendChild(view.groups.daily.group);
    capsulesEl.appendChild(view.groups.arc.group);

    const tail = document.createElement('div');
    tail.className = 'fd-floating-tail';

    const pinDesktop = document.createElement('button');
    pinDesktop.type = 'button';
    pinDesktop.className = 'fd-floating-tail-btn fd-floating-pin-desktop';
    pinDesktop.id = 'fd-floating-pin-desktop';
    pinDesktop.textContent = '📌';
    pinDesktop.title = '切回楼层顶栏模式';
    pinDesktop.setAttribute('aria-label', '切回楼层顶栏模式');
    pinDesktop.addEventListener('click', requestFloorMode);

    const pinMobile = document.createElement('button');
    pinMobile.type = 'button';
    pinMobile.className = 'fd-floating-tail-btn fd-floating-pin-mobile';
    pinMobile.id = 'fd-floating-pin';
    pinMobile.textContent = '📌 贴回顶栏';
    pinMobile.title = '切回楼层顶栏模式';
    pinMobile.addEventListener('click', requestFloorMode);

    const collapseBtn = document.createElement('button');
    collapseBtn.type = 'button';
    collapseBtn.className = 'fd-floating-tail-btn fd-floating-collapse';
    collapseBtn.id = 'fd-floating-collapse';
    collapseBtn.textContent = '›';
    collapseBtn.title = '收起为贴边球';
    collapseBtn.setAttribute('aria-label', '收起悬浮快捷条');
    collapseBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      collapse();
    });

    tail.appendChild(pinDesktop);
    tail.appendChild(pinMobile);
    tail.appendChild(collapseBtn);

    miniBarEl.appendChild(handle);
    miniBarEl.appendChild(capsulesEl);
    miniBarEl.appendChild(tail);
    rootEl.appendChild(orbEl);
    rootEl.appendChild(miniBarEl);
    document.body.appendChild(rootEl);

    // 拖拽结束后浏览器仍会派发一次 click：捕获阶段一次性吞掉。
    rootEl.addEventListener('click', (e) => {
      if (Date.now() >= suppressClickUntil) return;
      e.preventDefault?.();
      e.stopPropagation?.();
    }, true);
    rootEl.addEventListener('pointermove', onPointerMove);
    rootEl.addEventListener('pointerup', onPointerUp);
    rootEl.addEventListener('pointercancel', onPointerCancel);
    // 裸触摸 / 指针落在入口任意区域（含按钮与展开条）都立即恢复不透明。
    rootEl.addEventListener('pointerdown', wake, { passive: true });
    rootEl.addEventListener('touchstart', wake, { passive: true });
    rootEl.addEventListener('pointerenter', wake);
    rootEl.addEventListener('pointerleave', scheduleIdleFade);

    bindGlobalListeners();
    return rootEl;
  }

  function teardownRoot() {
    clearTimeout(idleTimer);
    clearTimeout(snapTimer);
    clearTimeout(resizeTimer);
    try {
      snapAnim?.cancel?.();
    } catch {
      // 宿主不支持 WAAPI 取消：忽略。
    }
    snapAnim = null;
    idleTimer = null;
    snapTimer = null;
    resizeTimer = null;
    drag = null;
    expanded = false;
    if (view) kernel.destroyView(view);
    view = null;
    if (miniBarEl?.parentNode && miniBarEl.parentNode !== rootEl) {
      const parent = miniBarEl.parentNode;
      if (typeof parent.removeChild === 'function') parent.removeChild(miniBarEl);
      else miniBarEl.remove?.();
    }
    rootEl?.remove?.();
    rootEl = null;
    orbEl = null;
    miniBarEl = null;
    capsulesEl = null;
    dockedActive = false;
    unbindGlobalListeners();
  }

  // ---------- 全局监听 ----------

  function bindGlobalListeners() {
    if (typeof document === 'undefined') return;
    if (!documentClickListener && typeof document.addEventListener === 'function') {
      documentClickListener = (e) => {
        if (!rootEl || !expanded || isDesktop()) return;
        const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
        if (path.includes(rootEl) || rootEl.contains?.(e.target)) return;
        collapse();
      };
      document.addEventListener('click', documentClickListener);
    }
    if (typeof window !== 'undefined' && !resizeListener) {
      resizeListener = () => onViewportChange();
      window.addEventListener('resize', resizeListener);
      visualViewportListener = () => onViewportChange();
      window.visualViewport?.addEventListener?.('resize', visualViewportListener);
    }
    if (typeof window !== 'undefined' && !globalPointerEndListener) {
      // Pointer Events 不可用或捕获丢失时，鼠标 / 触摸松手仍必须落盘位置。
      globalPointerEndListener = () => onPointerUp();
      window.addEventListener('pointerup', globalPointerEndListener);
      window.addEventListener('mouseup', globalPointerEndListener);
      window.addEventListener('touchend', globalPointerEndListener);
    }
  }

  function unbindGlobalListeners() {
    if (documentClickListener && typeof document !== 'undefined') {
      document.removeEventListener?.('click', documentClickListener);
    }
    documentClickListener = null;
    if (resizeListener && typeof window !== 'undefined') {
      window.removeEventListener?.('resize', resizeListener);
      window.visualViewport?.removeEventListener?.('resize', visualViewportListener);
    }
    resizeListener = null;
    visualViewportListener = null;
    if (globalPointerEndListener && typeof window !== 'undefined') {
      window.removeEventListener?.('pointerup', globalPointerEndListener);
      window.removeEventListener?.('mouseup', globalPointerEndListener);
      window.removeEventListener?.('touchend', globalPointerEndListener);
    }
    globalPointerEndListener = null;
  }

  function onViewportChange() {
    if (!rootEl) return;
    if (isDesktop()) expanded = false;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      if (rootEl) syncLayout();
    }, 80);
  }

  // ---------- 定位 ----------

  function positionRoot({ snap = false } = {}) {
    if (!rootEl) return;
    const gs = getGlobalSettings();
    const { width: vw, height: vh } = viewportSize();
    const pos = gs.floatingPos || {};
    const desktop = isDesktopViewport(vw);
    const prevLeft = currentLeft;
    const prevTop = currentTop;

    if (desktop) {
      const size = rectSize(miniBarEl, 520, 36);
      currentWidth = size.width;
      currentHeight = size.height;
      const next = resolveFloatingBarPosition({
        floatingBarPos: gs.floatingBarPos,
        floatingPos: gs.floatingPos,
        viewportWidth: vw,
        viewportHeight: vh,
        barWidth: size.width,
        barHeight: size.height,
      });
      currentLeft = next.left;
      currentTop = next.top;
    } else if (expanded) {
      const size = rectSize(miniBarEl, 336, 76);
      currentWidth = size.width;
      currentHeight = size.height;
      const orb = computeOrbPosition({
        viewportWidth: vw,
        viewportHeight: vh,
        edge: pos.edge,
        yRatio: pos.yRatio,
      });
      const next = computeDockPosition({
        viewportWidth: vw,
        viewportHeight: vh,
        edge: pos.edge,
        orbTop: orb.top,
        dockWidth: size.width,
        dockHeight: size.height,
      });
      currentLeft = next.left;
      currentTop = next.top;
    } else {
      currentWidth = ORB_SIZE;
      currentHeight = ORB_SIZE;
      const next = computeOrbPosition({
        viewportWidth: vw,
        viewportHeight: vh,
        edge: pos.edge,
        yRatio: pos.yRatio,
      });
      currentLeft = next.left;
      currentTop = next.top;
    }

    rootEl.classList.toggle('fd-floating-snap', snap);
    const snapDx = snap ? prevLeft - currentLeft : 0;
    const snapDy = snap ? prevTop - currentTop : 0;
    applyFixedPosition(rootEl, currentLeft, currentTop);
    // 吸附回弹只用 transform（WAAPI 一次性 180ms，结束即释放），不改左/上定位与存储。
    if (snap && (snapDx || snapDy) && typeof rootEl.animate === 'function') {
      try {
        snapAnim?.cancel?.();
        snapAnim = rootEl.animate(
          [{ transform: `translate(${snapDx}px, ${snapDy}px)` }, { transform: 'translate(0, 0)' }],
          { duration: 180, easing: 'ease' },
        );
      } catch {
        // 不支持 Web Animations 的宿主直接落位，不影响持久化。
      }
    }
    if (snap) {
      clearTimeout(snapTimer);
      snapTimer = setTimeout(() => rootEl?.classList.remove('fd-floating-snap'), 220);
    }
  }

  // ---------- 拖拽 ----------

  function beginDrag(e) {
    if (!rootEl || dockedActive || (e.button != null && e.button !== 0)) return;
    wake();
    drag = {
      id: e.pointerId,
      startX: Number(e.clientX) || 0,
      startY: Number(e.clientY) || 0,
      startLeft: currentLeft,
      startTop: currentTop,
      moved: false,
    };
    rootEl.classList.add('fd-floating-dragging');
    try {
      rootEl.setPointerCapture?.(e.pointerId);
    } catch {
      // 某些宿主不允许在此刻 capture：move/up 仍通过 root 上的监听兜底。
    }
  }

  function onTriggerPointerDown(e) {
    beginDrag(e);
  }

  function onBarPointerDown(e) {
    if (dockedActive || !isDesktop()) return;
    if (e.target?.closest?.('button, input, a, [data-no-drag]')) return;
    beginDrag(e);
  }

  function onPointerMove(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = (Number(e.clientX) || 0) - drag.startX;
    const dy = (Number(e.clientY) || 0) - drag.startY;
    if (!drag.moved && classifyPointerGesture({ dx, dy }) !== 'drag') return;
    drag.moved = true;
    const { width: vw, height: vh } = viewportSize();
    currentLeft = clamp(drag.startLeft + dx, SAFE_MARGIN, Math.max(SAFE_MARGIN, vw - currentWidth - SAFE_MARGIN));
    currentTop = clamp(drag.startTop + dy, SAFE_MARGIN, Math.max(SAFE_MARGIN, vh - currentHeight - SAFE_MARGIN));
    rootEl.style.transition = 'none';
    applyFixedPosition(rootEl, currentLeft, currentTop);
    e.preventDefault?.();
  }

  function finishDrag() {
    if (!drag) return;
    const wasDrag = drag.moved;
    try {
      rootEl?.releasePointerCapture?.(drag.id);
    } catch {
      // 指针已失效：忽略。
    }
    drag = null;
    rootEl?.classList.remove('fd-floating-dragging');
    if (rootEl) rootEl.style.transition = '';
    if (!wasDrag) return;
    suppressClickUntil = Date.now() + 350;

    const gs = getGlobalSettings();
    const { width: vw, height: vh } = viewportSize();
    if (isDesktopViewport(vw)) {
      const pos = resolveDesktopFloatingPosFromPoint({
        left: currentLeft,
        top: currentTop,
        viewportWidth: vw,
        viewportHeight: vh,
        barWidth: currentWidth,
        barHeight: currentHeight,
      });
      gs.floatingBarPos = normalizeFloatingBarPos(pos);
      saveGlobalSettings(host);
      positionRoot();
    } else if (isSoftwareKeyboardOpen()) {
      // 软键盘临时压矮视口：本次松手不落盘，只按已存位置在当前可见区夹取显示；
      // 键盘收起触发 resize 后，positionRoot 会按存储值在完整视口重新定位。
      positionRoot({ snap: true });
    } else {
      const pos = resolveFloatingPosFromPoint({
        left: currentLeft,
        top: currentTop,
        viewportWidth: vw,
        viewportHeight: vh,
      });
      gs.floatingPos = normalizeFloatingPos({ ...(gs.floatingPos || {}), ...pos });
      saveGlobalSettings(host);
      positionRoot({ snap: true });
    }
    // 松手后重新开始 2.5s 静置计时，入口会再次淡到 0.38。
    scheduleIdleFade();
  }

  function onPointerUp() {
    finishDrag();
  }

  function onPointerCancel() {
    drag = null;
    rootEl?.classList.remove('fd-floating-dragging');
    if (rootEl) rootEl.style.transition = '';
    scheduleIdleFade();
  }

  // ---------- 展开 / 收起（手机） ----------

  function expand() {
    if (dockedActive || isDesktop()) return;
    expanded = true;
    orbEl?.setAttribute('aria-expanded', 'true');
    wake();
    syncLayout();
  }

  function collapse() {
    expanded = false;
    orbEl?.setAttribute('aria-expanded', 'false');
    syncLayout();
    scheduleIdleFade();
  }

  function onOrbClick(e) {
    if (Date.now() < suppressClickUntil) {
      e.preventDefault?.();
      e.stopPropagation?.();
      return;
    }
    if (isDesktop()) return;
    if (expanded) collapse();
    else expand();
  }

  // ---------- 状态 ----------

  function updateOrbStatus() {
    if (!lastArgs) return;
    const { globalSettings = {}, chatState = {} } = lastArgs;
    const snapshot = kernel.getSnapshot(lastArgs);
    const off = globalSettings.enabled === false;
    const sleeping = Number(chatState.snoozeTurns) > 0 || Boolean(chatState.skipNextTurn);
    const armed = Boolean(snapshot?.dice?.armedPlayer || snapshot?.dice?.armedEvent || snapshot?.daily?.armed);
    orbEl?.classList.toggle('fd-orb-off', off);
    orbEl?.classList.toggle('fd-orb-sleep', !off && sleeping);
    orbEl?.classList.toggle('fd-orb-running', !off && !sleeping);
    orbEl?.classList.toggle('fd-orb-armed', armed);
    if (orbEl) {
      orbEl.title = off
        ? `${APP_DISPLAY_NAME} 已停用 · 点开悬浮条查看`
        : sleeping
          ? `${APP_DISPLAY_NAME} 休眠 / 跳过中 · 点开悬浮条唤醒`
          : armed
            ? '有下轮挂起项 · 点开悬浮条继续操作'
            : `${APP_DISPLAY_NAME} 运行中 · 点开悬浮快捷条`;
    }
  }

  function applyTheme() {
    const theme = getGlobalSettings()?.theme || 'native';
    rootEl?.setAttribute('data-fd-theme', theme);
    miniBarEl?.setAttribute('data-fd-theme', theme);
  }

  function wake() {
    clearTimeout(idleTimer);
    idleTimer = null;
    rootEl?.classList.remove('fd-floating-idle');
    orbEl?.classList.remove('fd-orb-idle');
  }

  function scheduleIdleFade() {
    if (!rootEl || idleTimer || drag) return;
    if (!isDesktop() && expanded) return;
    if (rootEl.classList.contains('fd-floating-idle') || orbEl?.classList.contains('fd-orb-idle')) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (!rootEl || drag) return;
      if (isDesktop()) rootEl.classList.add('fd-floating-idle');
      else if (!expanded) orbEl?.classList.add('fd-orb-idle');
    }, 2500);
  }

  function syncLayout() {
    if (!rootEl) return;
    const desktop = isDesktop();
    const overlay = Boolean(isOverlayOpen?.());
    const gs = getGlobalSettings() || {};
    const wantsDocked = (gs.floatingBarMode || 'floating') === 'docked_input';
    const formEl = wantsDocked ? resolveFormSheld() : null;
    const useDocked = wantsDocked && Boolean(formEl);
    applyTheme();
    updateOrbStatus();

    if (useDocked) {
      overlayWasOpen = overlay;
      expanded = false;
      orbEl?.setAttribute?.('aria-expanded', 'false');
      attachDockedBar(formEl);
      if (orbEl) orbEl.style.display = 'none';
      if (miniBarEl) miniBarEl.style.display = overlay ? 'none' : '';
      rootEl.style.display = 'none';
      return;
    }
    if (dockedActive) leaveDocked();

    if (overlay) {
      overlayWasOpen = true;
      wake();
      rootEl.style.display = 'none';
      return;
    }
    if (overlayWasOpen) {
      overlayWasOpen = false;
      // 手机端从 L1 面板回来时回到贴边小球；桌面端常驻迷你条不受影响。
      if (!desktop) expanded = false;
    }
    rootEl.style.display = '';
    if (desktop) {
      expanded = false;
      if (orbEl) orbEl.style.display = 'none';
      if (miniBarEl) miniBarEl.style.display = '';
    } else if (expanded) {
      if (orbEl) orbEl.style.display = 'none';
      if (miniBarEl) miniBarEl.style.display = '';
    } else {
      if (miniBarEl) miniBarEl.style.display = 'none';
      if (orbEl) orbEl.style.display = '';
    }
    if (!drag) positionRoot();
    scheduleIdleFade();
  }

  // ---------- 对外 ----------

  function syncDisplayMode({ closeMicroPanel = true } = {}) {
    if (closeMicroPanel) closePanel?.();
    const mode = getGlobalSettings()?.uiDisplayMode || 'floor';
    lastMode = mode;
    if (mode !== 'floating') {
      teardownRoot();
      return;
    }
    ensureRoot();
    syncLayout();
  }

  function update(args = {}) {
    lastArgs = args;
    const mode = getGlobalSettings()?.uiDisplayMode || 'floor';
    if (mode !== lastMode) {
      lastMode = mode;
      if (mode !== 'floating') teardownRoot();
      else ensureRoot();
    }
    if (mode === 'floating' && rootEl) syncLayout();
  }

  function requestFloorMode(e) {
    e?.preventDefault?.();
    e?.stopPropagation?.();
    if (onSetDisplayMode) {
      onSetDisplayMode('floor');
      return;
    }
    showToastMessage('📌 已切回楼层顶栏模式');
    const gs = getGlobalSettings();
    gs.uiDisplayMode = 'floor';
    saveGlobalSettings(host);
    syncDisplayMode();
  }

  function destroy() {
    teardownRoot();
  }

  return {
    update,
    syncDisplayMode,
    syncVisibility: syncLayout,
    isExpanded: () => expanded,
    expand,
    collapse,
    destroy,
    getRootElement: () => rootEl,
    isDocked: () => dockedActive,
  };
}
