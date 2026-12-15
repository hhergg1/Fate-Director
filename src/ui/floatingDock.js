/**
 * 双态悬浮窗：贴边智能球 ↔ 悬浮版快捷顶栏。
 *
 * 所有 fixed 元素只写 left / top，并显式把 right / bottom 置为 auto：
 * 酒馆移动端 html 高度可能塌缩为 0，任何 bottom: 0 / inset: 0 都会飞出视口。
 */
import { normalizeFloatingPos } from '../core/schema.js';
import { saveGlobalSettings } from '../storage.js';
import { showToastMessage } from './dom.js';
import { APP_DISPLAY_NAME } from '../constants.js';

export const ORB_SIZE = 42;
export const SAFE_MARGIN = 8;
export const DRAG_THRESHOLD = 6;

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
 * 计算贴边球位置：始终落在视口安全区，纵向比例映射到可移动区间。
 * 纯函数，便于在 375×667 / 375×812 / 1280×800 下直接断言。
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
 * 计算展开态快捷条位置：贴合同一边缘，纵向跟随球体并防出界。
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

/** 指针位移 <= 6px 视为点击，> 6px 进入拖拽。 */
export function classifyPointerGesture({ dx = 0, dy = 0, threshold = DRAG_THRESHOLD } = {}) {
  const distance = Math.hypot(Number(dx) || 0, Number(dy) || 0);
  return distance > Math.max(0, Number(threshold) || 0) ? 'drag' : 'click';
}

/** 松手后按球心最近边缘磁吸，并把纵向位置换算为可持久化比例。 */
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

/**
 * @param {{
 *   kernel: ReturnType<typeof import('./capsuleKernel.js').createCapsuleKernel>,
 *   host: object,
 *   getGlobalSettings: () => object,
 *   getChatState: () => object,
 *   onOpenPanel?: Function,
 *   onModeChanged?: Function,
 *   isOverlayOpen?: () => boolean,
 * }} deps
 */
export function createFloatingDock({
  kernel,
  host,
  getGlobalSettings,
  getChatState,
  onOpenPanel,
  onModeChanged,
  isOverlayOpen,
}) {
  let orbEl = null;
  let dockEl = null;
  let capsulesEl = null;
  let view = null;
  let lastArgs = null;
  let expanded = false;
  let idleTimer = null;
  let snapTimer = null;
  let documentListenerBound = false;
  let resizeBound = false;
  let dragging = null;
  let suppressClick = false;
  let currentLeft = 0;
  let currentTop = 0;

  function ensureEls() {
    if (typeof document === 'undefined' || !document.body) return;
    if (!orbEl) {
      orbEl = document.createElement('button');
      orbEl.type = 'button';
      orbEl.id = 'fd-floating-orb';
      orbEl.className = 'fd-floating-orb';
      orbEl.setAttribute('aria-label', `${APP_DISPLAY_NAME} 悬浮窗`);
      orbEl.setAttribute('aria-expanded', 'false');
      orbEl.innerHTML = '<span class="fd-floating-orb-icon">🎲</span><span class="fd-floating-orb-sleep">💤</span><span class="fd-floating-orb-armed">⏳</span>';
      orbEl.style.display = 'none';
      orbEl.addEventListener('pointerdown', onOrbPointerDown);
      orbEl.addEventListener('pointermove', onOrbPointerMove);
      orbEl.addEventListener('pointerup', onOrbPointerUp);
      orbEl.addEventListener('pointercancel', onOrbPointerCancel);
      orbEl.addEventListener('click', onOrbClick);
      orbEl.addEventListener('pointerenter', wakeOrb);
      orbEl.addEventListener('pointerleave', scheduleIdleFade);
      orbEl.addEventListener('touchstart', wakeOrb, { passive: true });
      orbEl.addEventListener('focus', wakeOrb);
      orbEl.addEventListener('blur', scheduleIdleFade);
      document.body.appendChild(orbEl);
    }
    if (!dockEl) {
      dockEl = document.createElement('div');
      dockEl.id = 'fd-floating-dock';
      dockEl.className = 'fd-floating-dock';
      dockEl.setAttribute('role', 'toolbar');
      dockEl.setAttribute('aria-label', `${APP_DISPLAY_NAME} 悬浮快捷条`);
      dockEl.style.display = 'none';

      capsulesEl = document.createElement('div');
      capsulesEl.className = 'fd-floating-capsules';
      view = kernel.createEngineBar();
      capsulesEl.appendChild(view.groups.dice.group);
      capsulesEl.appendChild(view.groups.daily.group);
      capsulesEl.appendChild(view.groups.arc.group);
      dockEl.appendChild(capsulesEl);

      const tail = document.createElement('div');
      tail.className = 'fd-floating-tail';

      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'fd-floating-tail-btn';
      openBtn.id = 'fd-floating-open-panel';
      openBtn.textContent = '⚙️ 面板';
      openBtn.title = '打开 L1 微面板';
      openBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        onOpenPanel?.(openBtn);
      });

      const pinBtn = document.createElement('button');
      pinBtn.type = 'button';
      pinBtn.className = 'fd-floating-tail-btn';
      pinBtn.id = 'fd-floating-pin';
      pinBtn.textContent = '↩ 贴回楼层';
      pinBtn.title = '切回楼层胶囊模式';
      pinBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const gs = getGlobalSettings();
        gs.uiDisplayMode = 'floor';
        saveGlobalSettings(host);
        collapse();
        showToastMessage('📌 已切回楼层胶囊模式');
        onModeChanged?.();
      });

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

      tail.appendChild(openBtn);
      tail.appendChild(pinBtn);
      tail.appendChild(collapseBtn);
      dockEl.appendChild(tail);
      document.body.appendChild(dockEl);
    }

    if (!documentListenerBound && typeof document.addEventListener === 'function') {
      documentListenerBound = true;
      document.addEventListener('click', (e) => {
        if (!expanded) return;
        const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
        if (path.includes(orbEl) || path.includes(dockEl)) return;
        if (orbEl?.contains?.(e.target) || dockEl?.contains?.(e.target)) return;
        collapse();
      });
    }
    if (!resizeBound && typeof window !== 'undefined') {
      resizeBound = true;
      window.addEventListener('resize', onViewportResize);
      window.visualViewport?.addEventListener?.('resize', onViewportResize);
    }
  }

  function applyFixedPosition(el, left, top) {
    if (!el) return;
    el.style.position = 'fixed';
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
    el.style.right = 'auto';
    el.style.bottom = 'auto';
  }

  function applyTheme() {
    const theme = getGlobalSettings()?.theme || 'native';
    orbEl?.setAttribute('data-fd-theme', theme);
    dockEl?.setAttribute('data-fd-theme', theme);
  }

  function positionOrb() {
    const gs = getGlobalSettings();
    const { width, height } = viewportSize();
    const pos = computeOrbPosition({
      viewportWidth: width,
      viewportHeight: height,
      edge: gs.floatingPos?.edge,
      yRatio: gs.floatingPos?.yRatio,
    });
    currentLeft = pos.left;
    currentTop = pos.top;
    applyFixedPosition(orbEl, pos.left, pos.top);
  }

  function positionDock() {
    if (!dockEl) return;
    const gs = getGlobalSettings();
    const { width, height } = viewportSize();
    // 手机端收成 336px 小浮卡；桌面端允许横向铺开，仍绝不越出视口。
    dockEl.style.maxWidth = width <= 640
      ? `min(336px, calc(100vw - ${SAFE_MARGIN * 2}px))`
      : `min(620px, calc(100vw - ${SAFE_MARGIN * 2}px))`;
    const rect = typeof dockEl.getBoundingClientRect === 'function' ? dockEl.getBoundingClientRect() : null;
    const pos = computeDockPosition({
      viewportWidth: width,
      viewportHeight: height,
      edge: gs.floatingPos?.edge,
      orbTop: currentTop,
      dockWidth: rect?.width || 336,
      dockHeight: rect?.height || 76,
    });
    applyFixedPosition(dockEl, pos.left, pos.top);
  }

  function onViewportResize() {
    if (!orbEl) return;
    positionOrb();
    if (expanded) positionDock();
  }

  // ---------- 收起态：贴边球 ----------

  function wakeOrb() {
    clearTimeout(idleTimer);
    idleTimer = null;
    orbEl?.classList.remove('fd-orb-idle');
  }

  function scheduleIdleFade() {
    if (expanded || idleTimer || orbEl?.classList.contains('fd-orb-idle')) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (!expanded) orbEl?.classList.add('fd-orb-idle');
    }, 3000);
  }

  function onOrbPointerDown(e) {
    if (e.button != null && e.button !== 0) return;
    wakeOrb();
    dragging = {
      id: e.pointerId,
      startX: Number(e.clientX) || 0,
      startY: Number(e.clientY) || 0,
      startLeft: currentLeft,
      startTop: currentTop,
      moved: false,
    };
    orbEl.classList.remove('fd-orb-snap');
    orbEl.classList.add('fd-orb-dragging');
    orbEl.setPointerCapture?.(e.pointerId);
  }

  function onOrbPointerMove(e) {
    if (!dragging || e.pointerId !== dragging.id) return;
    const dx = (Number(e.clientX) || 0) - dragging.startX;
    const dy = (Number(e.clientY) || 0) - dragging.startY;
    if (classifyPointerGesture({ dx, dy }) !== 'drag') return;
    dragging.moved = true;
    const { width, height } = viewportSize();
    currentLeft = clamp(dragging.startLeft + dx, SAFE_MARGIN, Math.max(SAFE_MARGIN, width - ORB_SIZE - SAFE_MARGIN));
    currentTop = clamp(dragging.startTop + dy, SAFE_MARGIN, Math.max(SAFE_MARGIN, height - ORB_SIZE - SAFE_MARGIN));
    applyFixedPosition(orbEl, currentLeft, currentTop);
    e.preventDefault?.();
  }

  function finishPointerGesture() {
    if (!dragging) return;
    const wasDrag = dragging.moved;
    try {
      orbEl?.releasePointerCapture?.(dragging.id);
    } catch {
      // 指针已失效时 release 会抛错：忽略即可。
    }
    dragging = null;
    orbEl?.classList.remove('fd-orb-dragging');
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 0);
    if (!wasDrag) {
      toggleExpanded();
      return;
    }
    const gs = getGlobalSettings();
    const { width, height } = viewportSize();
    gs.floatingPos = resolveFloatingPosFromPoint({
      left: currentLeft,
      top: currentTop,
      viewportWidth: width,
      viewportHeight: height,
    });
    saveGlobalSettings(host);
    orbEl?.classList.add('fd-orb-snap');
    clearTimeout(snapTimer);
    snapTimer = setTimeout(() => orbEl?.classList.remove('fd-orb-snap'), 220);
    positionOrb();
  }

  function onOrbPointerUp() {
    finishPointerGesture();
  }

  function onOrbPointerCancel() {
    dragging = null;
    orbEl?.classList.remove('fd-orb-dragging');
  }

  function onOrbClick(e) {
    if (suppressClick) {
      suppressClick = false;
      e.preventDefault?.();
      e.stopPropagation?.();
      return;
    }
    // 键盘 Enter / Space 没有 pointerup，这里兜底。
    if (dragging) return;
    toggleExpanded();
  }

  // ---------- 展开态：悬浮快捷顶栏 ----------

  function expand() {
    if (!dockEl || !orbEl) return;
    expanded = true;
    clearTimeout(idleTimer);
    orbEl.classList.remove('fd-orb-idle');
    orbEl.style.display = 'none';
    orbEl.setAttribute('aria-expanded', 'true');
    dockEl.style.display = '';
    positionDock();
  }

  function collapse() {
    expanded = false;
    if (dockEl) dockEl.style.display = 'none';
    if (orbEl) {
      orbEl.style.display = '';
      orbEl.setAttribute('aria-expanded', 'false');
      positionOrb();
    }
    scheduleIdleFade();
  }

  function toggleExpanded() {
    if (expanded) collapse();
    else expand();
  }

  // ---------- 状态与可见性 ----------

  function updateOrbStatus() {
    if (!orbEl || !lastArgs) return;
    const { globalSettings = {}, chatState = {} } = lastArgs;
    const snapshot = kernel.getSnapshot(lastArgs);
    const off = globalSettings.enabled === false;
    const sleeping = Number(chatState.snoozeTurns) > 0 || Boolean(chatState.skipNextTurn);
    const armed = Boolean(snapshot?.dice?.armedPlayer || snapshot?.dice?.armedEvent || snapshot?.daily?.armed);
    orbEl.classList.toggle('fd-orb-off', off);
    orbEl.classList.toggle('fd-orb-sleep', !off && sleeping);
    orbEl.classList.toggle('fd-orb-running', !off && !sleeping);
    orbEl.classList.toggle('fd-orb-armed', armed);
    orbEl.title = off
      ? `${APP_DISPLAY_NAME} 已停用 · 点开悬浮条查看`
      : sleeping
        ? `${APP_DISPLAY_NAME} 休眠 / 跳过中 · 点开悬浮条唤醒`
        : armed
          ? '有下轮挂起项 · 点开悬浮条继续操作'
          : `${APP_DISPLAY_NAME} 运行中 · 点开悬浮快捷条`;
  }

  function sync() {
    if (typeof document === 'undefined' || !document.body) return;
    ensureEls();
    applyTheme();
    const gs = getGlobalSettings();
    const mode = gs.uiDisplayMode || 'floor';
    const overlay = Boolean(isOverlayOpen?.());

    if (mode !== 'floating') {
      expanded = false;
      clearTimeout(idleTimer);
      idleTimer = null;
      orbEl?.classList.remove('fd-orb-idle');
      if (orbEl) orbEl.style.display = 'none';
      if (dockEl) dockEl.style.display = 'none';
      return;
    }

    updateOrbStatus();
    if (overlay) {
      if (orbEl) orbEl.style.display = 'none';
      if (dockEl) dockEl.style.display = 'none';
      return;
    }

    if (expanded) {
      if (orbEl) orbEl.style.display = 'none';
      if (dockEl) dockEl.style.display = '';
      positionDock();
    } else {
      if (dockEl) dockEl.style.display = 'none';
      if (orbEl) orbEl.style.display = '';
      positionOrb();
      scheduleIdleFade();
    }
  }

  function update(args = {}) {
    lastArgs = args;
    sync();
  }

  function destroy() {
    clearTimeout(idleTimer);
    clearTimeout(snapTimer);
    if (view) kernel.destroyView(view);
    view = null;
    orbEl?.remove();
    dockEl?.remove();
    orbEl = null;
    dockEl = null;
    capsulesEl = null;
    expanded = false;
    dragging = null;
  }

  return {
    update,
    syncVisibility: sync,
    isExpanded: () => expanded,
    expand,
    collapse,
    destroy,
  };
}
