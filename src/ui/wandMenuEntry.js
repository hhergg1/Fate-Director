/**
 * 原生小魔棒菜单入口：在 #extensionsMenu 内幂等挂载固定 1 行。
 *
 * 该入口是「仅小魔棒」形态的唯一出口，因此 wand_only 时必须强制存在；
 * 其余形态由 showWandEntry 独立控制。
 */
import { APP_DISPLAY_NAME } from '../constants.js';

/**
 * 解析入口右侧的紧凑实时状态。
 * 优先级：总开关关闭 > 休眠/跳过 > 任意挂起项 > 正常运行。
 */
export function resolveWandEntryStatus({
  globalSettings = {},
  chatState = {},
  armedDailyCue = null,
  armedRoll = null,
  armedEventRoll = null,
} = {}) {
  if (globalSettings.enabled === false) return { id: 'off', label: '已停用', icon: '⏸' };
  if (Number(chatState.snoozeTurns) > 0 || chatState.skipNextTurn) return { id: 'sleep', label: '休眠', icon: '💤' };
  if (armedDailyCue || armedRoll || armedEventRoll || chatState.stagedRoll || chatState.stagedCue) {
    return { id: 'armed', label: '已挂起', icon: '⏳' };
  }
  return { id: 'running', label: '运行中', icon: '▶' };
}

/**
 * @param {{
 *   getGlobalSettings: () => object,
 *   getChatState: () => object,
 *   getArmedState?: () => { armedDailyCue?: object|null, armedRoll?: object|null, armedEventRoll?: object|null },
 *   onOpenPanel?: Function,
 * }} deps
 */
export function createWandMenuEntry({
  getGlobalSettings,
  getChatState,
  getArmedState,
  onOpenPanel,
}) {
  let entryEl = null;
  let statusEl = null;
  let retryTimer = null;
  let retryCount = 0;

  function menuEl() {
    if (typeof document === 'undefined') return null;
    return typeof document.getElementById === 'function'
      ? document.getElementById('extensionsMenu')
      : document.querySelector?.('#extensionsMenu') || null;
  }

  function closeExtensionsMenu() {
    const menu = menuEl();
    if (menu) {
      menu.style.display = 'none';
      menu.setAttribute('aria-hidden', 'true');
    }
    document.getElementById?.('extensionsMenuButton')?.classList?.remove?.('open');
  }

  function currentStatus() {
    const armed = getArmedState?.() || {};
    return resolveWandEntryStatus({
      globalSettings: getGlobalSettings?.() || {},
      chatState: getChatState?.() || {},
      armedDailyCue: armed.armedDailyCue || null,
      armedRoll: armed.armedRoll || null,
      armedEventRoll: armed.armedEventRoll || null,
    });
  }

  function applyStatus() {
    if (!statusEl) return;
    const status = currentStatus();
    statusEl.className = `fd-wand-status fd-wand-status-${status.id}`;
    statusEl.textContent = `${status.icon} ${status.label}`;
  }

  function buildEntry() {
    entryEl = document.createElement('div');
    entryEl.id = 'fd-wand-entry';
    entryEl.className = 'list-group-item flex-container fd-wand-entry';
    entryEl.setAttribute('role', 'button');
    entryEl.setAttribute('tabindex', '0');
    entryEl.title = `打开 ${APP_DISPLAY_NAME} 微面板`;

    const name = document.createElement('span');
    name.className = 'fd-wand-name';
    name.textContent = `🎭 ${APP_DISPLAY_NAME}`;
    statusEl = document.createElement('span');
    statusEl.className = 'fd-wand-status';
    entryEl.appendChild(name);
    entryEl.appendChild(statusEl);

    const activate = (e) => {
      e.preventDefault?.();
      e.stopPropagation?.();
      closeExtensionsMenu();
      onOpenPanel?.(entryEl);
    };
    entryEl.addEventListener('click', activate);
    entryEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') activate(e);
    });
  }

  function removeEntry() {
    entryEl?.remove?.();
    entryEl = null;
    statusEl = null;
  }

  /**
   * 菜单延迟渲染时的轻量补挂：最多重试 40 次（约 20 秒），找到即停。
   * 刻意不用全局 MutationObserver，避免长聊天高频 DOM 变更带来的额外开销。
   */
  function scheduleRetry() {
    if (retryTimer || retryCount >= 40) return;
    retryCount += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      ensureMounted();
    }, 500);
  }

  function ensureMounted() {
    if (typeof document === 'undefined') return null;
    const gs = getGlobalSettings?.() || {};
    // 防自锁：wand_only 形态无条件保留入口。
    const shouldShow = gs.showWandEntry !== false || gs.uiDisplayMode === 'wand_only';
    if (!shouldShow) {
      removeEntry();
      return null;
    }
    const menu = menuEl();
    if (!menu) {
      scheduleRetry();
      return null;
    }
    retryCount = 0;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }

    // 幂等：菜单重绘 / 重复调用时只保留唯一一行。
    for (const node of document.querySelectorAll?.('#fd-wand-entry') || []) {
      if (!entryEl || node !== entryEl) node.remove?.();
    }
    if (!entryEl) buildEntry();
    if (entryEl.parentElement !== menu) menu.appendChild(entryEl);
    applyStatus();
    return entryEl;
  }

  function update() {
    ensureMounted();
    applyStatus();
  }

  function destroy() {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    retryCount = 0;
    removeEntry();
  }

  return { ensureMounted, update, destroy, getElement: () => entryEl };
}
