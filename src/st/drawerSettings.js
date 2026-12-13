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

const MODE_IDS = ['local', 'writer', 'dual'];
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
  modeGrid: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:6px;',
  modeCard: 'flex-direction:column;align-items:flex-start;justify-content:flex-start;text-align:left;gap:3px;padding:7px 8px;height:auto;',
  modeName: 'font-size:12px;font-weight:600;line-height:1.3;',
  modeDesc: 'font-size:10.5px;line-height:1.4;text-align:left;',
  quickGrid: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:6px;',
  quickBtn: 'justify-content:flex-start;gap:6px;padding:6px 9px;',
  errorBadge: 'margin-left:auto;font-size:10px;font-weight:700;line-height:1;color:#fca5a5;background:rgba(239,68,68,0.16);border:1px solid rgba(239,68,68,0.55);border-radius:999px;padding:2px 5px;',
  footer: 'display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;',
};

function themeIdOf(globalSettings) {
  const id = globalSettings?.theme;
  return VALID_THEME_IDS.has(id) ? id : 'native';
}

function themeNameOf(themeId) {
  return THEMES.find((theme) => theme.id === themeId)?.name || THEMES[0].name;
}

/** 三种快捷运行模式：decision 开 + daily 用 decision + 双核 → 满血双核。 */
export function deriveRunMode(globalSettings) {
  const gs = globalSettings || {};
  const decisionEnabled = gs?.decision?.enabled === true;
  if (decisionEnabled && gs.dailySelectorMode === 'decision' && gs.arcEngineMode === 'dual_core') {
    return 'dual';
  }
  if (gs.arcEngineMode === 'llm_only') return 'writer';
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
  saveChatState,
  onOpenMicroPanel,
  onOpenWorkbench,
  onOpenArcReview,
  onOpenDiagnostics,
  getDiagnostics,
  getErrorCount,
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

  function countErrors() {
    try {
      if (typeof getErrorCount === 'function') {
        const n = Math.floor(Number(getErrorCount()));
        return Number.isFinite(n) && n > 0 ? n : 0;
      }
      const entries = typeof getDiagnostics === 'function' ? getDiagnostics() : [];
      if (!Array.isArray(entries)) return 0;
      return entries.filter((entry) => entry && entry.level === 'error').length;
    } catch (err) {
      reportError('drawerSettings.errorCount', err);
      return 0;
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

  function persistChat() {
    try {
      saveChatState?.();
      return true;
    } catch (err) {
      reportError('drawerSettings.saveChatState', err);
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

  function renderContent() {
    if (!contentEl) return;
    const gs = safeGlobalSettings();
    const cs = safeChatState();
    const currentMode = deriveRunMode(gs);
    const errorCount = countErrors();
    const themeId = themeIdOf(gs);
    const topbarStyle = gs.topbarStyle === 'full' ? 'full' : 'capsule';

    const modeCards = MODE_IDS.map((modeId) => {
      const active = modeId === currentMode;
      const label = t(MODE_I18N[modeId].name);
      const desc = t(MODE_I18N[modeId].desc);
      const activeSuffix = active ? ` · ${t('drawer.mode.active')}` : '';
      return `<button type="button" class="fd-btn${active ? ' fd-btn-primary' : ''}" data-fd-mode="${modeId}" aria-pressed="${active ? 'true' : 'false'}" style="${STYLE.modeCard}">
          <span style="${STYLE.modeName}">${escapeHtml(label + activeSuffix)}</span>
          <span class="fd-muted-note" style="${STYLE.modeDesc}">${escapeHtml(desc)}</span>
        </button>`;
    }).join('');

    const quickItems = [
      ['micro-panel', 'drawer.quick.microPanel'],
      ['workbench', 'drawer.quick.workbench'],
      ['arc-review', 'drawer.quick.arcReview'],
      ['diagnostics', 'drawer.quick.diagnostics'],
    ];
    const quickButtons = quickItems.map(([action, key]) => {
      const badge = action === 'diagnostics' && errorCount > 0
        ? `<span style="${STYLE.errorBadge}" title="${escapeHtml(t('drawer.errorBadge', { count: errorCount }))}">⚠ ${errorCount}</span>`
        : '';
      return `<button type="button" class="fd-btn" data-fd-action="${action}" style="${STYLE.quickBtn}">
          <span>${escapeHtml(t(key))}</span>${badge}
        </button>`;
    }).join('');

    const topbarLabel = topbarStyle === 'full' ? t('drawer.topbar.full') : t('drawer.topbar.capsule');

    contentEl.innerHTML = `
      <div class="fd-card">
        <div class="fd-card-title">
          <span>${escapeHtml(t('drawer.section.mode'))}</span>
          <span class="fd-muted-note">${escapeHtml(t('drawer.mode.current', { name: t(MODE_I18N[currentMode].name) }))}</span>
        </div>
        <div style="${STYLE.modeGrid}">${modeCards}</div>
      </div>
      <div class="fd-card">
        <div class="fd-card-title"><span>${escapeHtml(t('drawer.section.quick'))}</span></div>
        <div style="${STYLE.quickGrid}">${quickButtons}</div>
      </div>
      <div class="fd-hint-bar" style="${STYLE.footer}">
        <span class="fd-muted-note">${escapeHtml(t('drawer.footer.theme', { name: themeNameOf(themeId) }))}</span>
        <button type="button" class="fd-btn fd-btn-ghost" data-fd-action="toggle-topbar" title="${escapeHtml(t('drawer.footer.topbarToggle'))}">
          ${escapeHtml(t('drawer.footer.topbar', { style: topbarLabel }))}
        </button>
      </div>`;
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

  function applyMode(modeId) {
    if (!MODE_IDS.includes(modeId)) return false;
    const gs = safeGlobalSettings();
    if (!gs.decision || typeof gs.decision !== 'object') gs.decision = {};
    if (modeId === 'local') {
      gs.arcEngineMode = 'mechanical';
      gs.dailySelectorMode = 'random';
      gs.decision.enabled = false;
    } else if (modeId === 'writer') {
      gs.arcEngineMode = 'llm_only';
      gs.dailySelectorMode = 'random';
      gs.decision.enabled = false;
    } else {
      gs.arcEngineMode = 'dual_core';
      gs.dailySelectorMode = 'decision';
      gs.decision.enabled = true;
    }
    persistGlobal();
    refresh();
    return true;
  }

  function toggleMaster() {
    const gs = safeGlobalSettings();
    gs.enabled = gs.enabled === false;
    persistGlobal();
    refresh();
  }

  function toggleTopbarStyle() {
    const gs = safeGlobalSettings();
    gs.topbarStyle = gs.topbarStyle === 'full' ? 'capsule' : 'full';
    persistGlobal();
    refresh();
  }

  function runAction(action) {
    if (action === 'toggle-topbar') {
      toggleTopbarStyle();
      return;
    }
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

    const modeBtn = target.closest('[data-fd-mode]');
    if (modeBtn) {
      event.preventDefault?.();
      applyMode(modeBtn.getAttribute('data-fd-mode'));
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
