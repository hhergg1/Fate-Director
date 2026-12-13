/**
 * SillyTavern 扩展设置抽屉（原生 ESM / 零依赖）。
 *
 * 挂载到 #extensions_settings2（回退 #extensions_settings），内部使用酒馆原生
 * .inline-drawer 结构，但展开/收起完全由本模块自己监听（动态插入节点拿不到
 * ST 的委托事件）。所有动态文本都先经过 escapeHtml；本模块在顶层不访问
 * document/window，因此 Node 下可安全导入。
 */
import { THEMES } from '../constants.js';
import { reportError } from '../core/diagnostics.js';
import { t } from '../core/i18n.js';
import { escapeHtml } from '../ui/dom.js';

const VALID_THEME_IDS = new Set(THEMES.map((theme) => theme.id));

const MODE_I18N = {
  local: { name: 'mode.local.short', desc: 'mode.local.desc' },
  writer: { name: 'mode.writer.short', desc: 'mode.writer.desc' },
  dual: { name: 'mode.dual.short', desc: 'mode.dual.desc' },
};

// 复用 style.css 里已有的 .fd-* 原子类，仅用少量内联样式补布局（不改 style.css）。
const STYLE = {
  header: 'display:flex;align-items:center;justify-content:space-between;gap:8px;cursor:pointer;user-select:none;',
  headerMain: 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;',
  version: 'font-size:10px;line-height:1;opacity:0.68;border:1px solid var(--fd-border);border-radius:999px;padding:1px 5px;',
  headActions: 'display:flex;align-items:center;gap:8px;flex-shrink:0;',
  chevron: 'font-size:11px;opacity:0.75;width:12px;text-align:center;',
  content: 'flex-direction:column;gap:8px;padding-top:4px;',
};

function themeIdOf(globalSettings) {
  const id = globalSettings?.theme;
  return VALID_THEME_IDS.has(id) ? id : 'native';
}

/**
 * 三种快捷运行模式的派生（只读，不落盘）：
 * - dual：决策模型已启用，且故事链走双核 / 决策极速；
 * - writer：故事链走纯 LLM，或已选非机械引擎但决策模型未启用（外部编剧在跑）；
 * - local：其余（纯机械或零外部通道）。
 */
export function deriveRunMode(globalSettings) {
  const gs = globalSettings || {};
  const decisionEnabled = gs?.decision?.enabled === true;
  // schema 的默认引擎就是 dual_core：缺省值按默认引擎解释，避免旧配置误判。
  const arcEngineMode = gs.arcEngineMode || 'dual_core';
  if (decisionEnabled && (arcEngineMode === 'dual_core' || arcEngineMode === 'decision_fast')) {
    return 'dual';
  }
  if (arcEngineMode === 'llm_only' || (arcEngineMode !== 'mechanical' && !decisionEnabled)) {
    return 'writer';
  }
  return 'local';
}

function describeState(globalSettings, chatState) {
  if (globalSettings?.enabled === false) return t('drawer.state.disabled');
  const snoozeTurns = Math.max(0, Math.floor(Number(chatState?.snoozeTurns) || 0));
  if (snoozeTurns > 0) return t('drawer.state.sleeping', { turns: snoozeTurns });
  if (chatState?.activeArc?.paused === true) return t('drawer.state.paused');
  return t('drawer.state.running');
}

export function createSettingsDrawer({
  host,
  getGlobalSettings,
  getChatState,
  saveGlobalSettings,
  onOpenMicroPanel,
  onOpenWorkbench,
  onOpenArcReview,
  onOpenDiagnostics,
  getDiagnostics,
  getErrorCount,
  onStateChanged,
}) {
  let rootEl = null;
  let headerEl = null;
  let contentEl = null;
  let stateEl = null;
  let toggleEl = null;
  let chevronEl = null;
  let isOpen = false;

  function safeGlobalSettings() {
    try {
      const gs = typeof getGlobalSettings === 'function' ? getGlobalSettings() : null;
      return gs && typeof gs === 'object' ? gs : {};
    } catch (err) {
      reportError('drawerSettings.getGlobalSettings', err);
      return {};
    }
  }

  function safeChatState() {
    try {
      const cs = typeof getChatState === 'function' ? getChatState() : null;
      return cs && typeof cs === 'object' ? cs : {};
    } catch (err) {
      reportError('drawerSettings.getChatState', err);
      return {};
    }
  }

  function persistGlobal() {
    try {
      saveGlobalSettings?.();
      return true;
    } catch (err) {
      reportError('drawerSettings.saveGlobalSettings', err);
      return false;
    }
  }

  function setOpen(next) {
    isOpen = Boolean(next);
    if (contentEl) contentEl.style.display = isOpen ? 'flex' : 'none';
    if (headerEl) headerEl.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    if (chevronEl) chevronEl.textContent = isOpen ? '▾' : '▸';
    rootEl?.classList?.toggle('fd-open', isOpen);
  }

  function renderHeader() {
    if (!rootEl) return;
    const gs = safeGlobalSettings();
    const cs = safeChatState();
    if (stateEl) stateEl.textContent = describeState(gs, cs);
    if (toggleEl) {
      const enabled = gs.enabled !== false;
      toggleEl.setAttribute('aria-checked', enabled ? 'true' : 'false');
      toggleEl.setAttribute('aria-label', enabled ? t('drawer.toggle.on') : t('drawer.toggle.off'));
      toggleEl.title = t('drawer.toggle');
    }
  }

  /**
   * 抽屉只保留三件事：总开关（标题栏）、进入工作台的大按钮、一句核心状态概览。
   * 细碎设置全部归口到工作台，避免两处重复维护。
   */
  function renderContent() {
    if (!contentEl) return;
    const gs = safeGlobalSettings();
    const cs = safeChatState();
    const mode = deriveRunMode(gs);
    const arc = cs?.activeArc;
    const arcText = arc && Array.isArray(arc.nodes) && arc.nodes.length
      ? `故事链 ${Math.min((arc.currentNodeIndex || 0) + 1, arc.nodes.length)}/${arc.nodes.length} 节${arc.paused ? '（已暂停）' : ''}`
      : '故事链未开启';
    const decisionText = gs?.decision?.enabled ? 'AI 选卡已开' : 'AI 选卡未开';
    const stateLine = `${t(MODE_I18N[mode].name)} · ${arcText} · ${decisionText}`;

    contentEl.innerHTML = `
      <button type="button" class="fd-btn fd-btn-primary fd-drawer-main-btn" data-fd-action="workbench">
        <span class="fd-drawer-main-title">⚙️ 打开深度工作台</span>
        <span class="fd-drawer-main-sub">规则 · 模型 · 创意工坊 · 调试备份</span>
      </button>
      <div class="fd-muted-note fd-drawer-state-line">${escapeHtml(stateLine)}</div>`;
  }

  function refresh() {
    if (!rootEl || rootEl.isConnected === false) return false;
    try {
      rootEl.setAttribute('data-fd-theme', themeIdOf(safeGlobalSettings()));
      renderHeader();
      renderContent();
      return true;
    } catch (err) {
      reportError('drawerSettings.refresh', err);
      return false;
    }
  }

  function toggleMaster() {
    const gs = safeGlobalSettings();
    gs.enabled = gs.enabled === false;
    persistGlobal();
    onStateChanged?.();
    refresh();
  }

  function runAction(action) {
    const callbacks = {
      'micro-panel': onOpenMicroPanel,
      workbench: onOpenWorkbench,
      'arc-review': onOpenArcReview,
      diagnostics: onOpenDiagnostics,
    };
    const callback = callbacks[action];
    if (typeof callback !== 'function') return;
    try {
      callback();
    } catch (err) {
      reportError('drawerSettings.action', err, { action });
    }
  }

  function handleClick(event) {
    const target = event?.target;
    if (!target || typeof target.closest !== 'function') return;

    const toggle = target.closest('[data-fd-role="master-toggle"]');
    if (toggle) {
      event.preventDefault?.();
      event.stopPropagation?.();
      toggleMaster();
      return;
    }

    const actionBtn = target.closest('[data-fd-action]');
    if (actionBtn) {
      event.preventDefault?.();
      runAction(actionBtn.getAttribute('data-fd-action'));
      return;
    }

    if (target.closest('.fd-drawer-header')) {
      event.preventDefault?.();
      setOpen(!isOpen);
    }
  }

  function handleHeaderKeydown(event) {
    if (!event) return;
    if (event.target?.closest?.('[data-fd-role="master-toggle"]')) return;
    if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
      event.preventDefault?.();
      setOpen(!isOpen);
    }
  }

  function mount() {
    if (typeof document === 'undefined' || !document) return false;
    const container = document.querySelector('#extensions_settings2') || document.querySelector('#extensions_settings');
    if (!container) return false;

    if (rootEl && rootEl.isConnected !== false && typeof container.contains === 'function' && container.contains(rootEl)) {
      refresh();
      return true;
    }
    if (rootEl) {
      try {
        rootEl.remove();
      } catch (err) {
        reportError('drawerSettings.mount.replaceOldRoot', err);
      }
    }

    const gs = safeGlobalSettings();
    rootEl = document.createElement('div');
    rootEl.className = 'fd-drawer-root';
    rootEl.setAttribute('data-fd-theme', themeIdOf(gs));
    rootEl.innerHTML = `
      <div class="inline-drawer">
        <div class="inline-drawer-header fd-drawer-header" role="button" tabindex="0" aria-expanded="false" style="${STYLE.header}">
          <div style="${STYLE.headerMain}">
            <span class="fd-drawer-title" style="font-weight:600;">${escapeHtml(t('drawer.title'))}</span>
            <span class="fd-drawer-version" style="${STYLE.version}">${escapeHtml(t('drawer.subtitle'))}</span>
            <span class="fd-muted-note" data-fd-role="state"></span>
          </div>
          <div style="${STYLE.headActions}">
            <button type="button" class="fd-switch" data-fd-role="master-toggle" role="switch" aria-checked="true" title="${escapeHtml(t('drawer.toggle'))}"></button>
            <span data-fd-role="chevron" style="${STYLE.chevron}" aria-hidden="true">▸</span>
          </div>
        </div>
        <div class="inline-drawer-content fd-drawer-content" style="display:none;${STYLE.content}"></div>
      </div>`;

    container.append(rootEl);
    headerEl = rootEl.querySelector('.fd-drawer-header');
    contentEl = rootEl.querySelector('.fd-drawer-content');
    stateEl = rootEl.querySelector('[data-fd-role="state"]');
    toggleEl = rootEl.querySelector('[data-fd-role="master-toggle"]');
    chevronEl = rootEl.querySelector('[data-fd-role="chevron"]');

    rootEl.addEventListener('click', handleClick);
    headerEl?.addEventListener('keydown', handleHeaderKeydown);

    setOpen(isOpen);
    refresh();
    return true;
  }

  function destroy() {
    if (rootEl) {
      rootEl.removeEventListener?.('click', handleClick);
      headerEl?.removeEventListener?.('keydown', handleHeaderKeydown);
      rootEl.remove();
    }
    rootEl = null;
    headerEl = null;
    contentEl = null;
    stateEl = null;
    toggleEl = null;
    chevronEl = null;
  }

  return { mount, refresh, destroy };
}
