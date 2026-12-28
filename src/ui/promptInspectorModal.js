/**
 * 独立全局「📥 总体注入」检视器。
 *
 * 顶部双视角：上轮实际发送 / 下轮实时预览。预览零副作用、零网络、零写入，
 * 直接复用 composeDirectorPrompt 与当前锁定手牌 / 挂起日常 / 挂起骰子。
 * 面板 position: fixed，动态计算 top / left / max-height，绝不写 bottom / inset。
 */
import { escapeHtml, createFocusTrap, registerEscapeLayer } from './dom.js';
import { buildLastPromptView, buildInspectorPreview, formatDailyEngineSummary, VALVE_SHORT } from './promptPreview.js';
import { EVENT_TARGET_SHORT } from '../promptComposer.js';
import { attachDesktopWindow } from './windowManager.js';
import { bindMobileKeyboardGuard, preserveScrollPositions } from './domUtils.js';

const TRACK_META = Object.freeze([
  { key: 'playerDice', icon: '🎲', label: '玩家行动骰' },
  { key: 'arc', icon: '📖', label: '故事链' },
  { key: 'daily', icon: '🃏', label: '日常 · 七板块' },
  { key: 'eventDice', icon: '🌍', label: '事件骰' },
]);

async function copyText(text) {
  const nav = globalThis.navigator;
  if (nav?.clipboard?.writeText) {
    try {
      await nav.clipboard.writeText(text);
      return true;
    } catch {
      // 回退到临时 textarea。
    }
  }
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') return false;
  let area = null;
  try {
    area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', 'readonly');
    area.style.position = 'fixed';
    area.style.top = '0';
    area.style.left = '0';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    return Boolean(document.execCommand('copy'));
  } catch {
    return false;
  } finally {
    area?.remove();
  }
}

function fmt(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(2) : '0.00';
}

function xrayHtml(decisionMeta, open) {
  if (!decisionMeta || typeof decisionMeta !== 'object') return '';
  const lines = [];
  if (decisionMeta.mode === 'local') {
    lines.push('本地多元轨道 · 未调用决策模型（零请求）');
  } else if (decisionMeta.mode === '4-in-1') {
    const iv = decisionMeta.intervention || {};
    lines.push(`介入判定 ${fmt(iv.topScore)} ${iv.intervened ? '>' : '≤'} 静默线 ${fmt(iv.silenceScore)} · ${iv.intervened ? '已介入' : '保持静默'}`);
    for (const row of decisionMeta.tracks || []) {
      lines.push(`${row.passed ? '✅' : '·'} ${row.track || row.name || '轨道'} ${fmt(row.score)} / 门槛 ${fmt(row.threshold)}`);
    }
    if (decisionMeta.winner) {
      lines.push(`跨轨胜出：${decisionMeta.winner.label || decisionMeta.winner.track || '候选'} ${fmt(decisionMeta.winner.score)}${decisionMeta.runnerUp ? ` > ${decisionMeta.runnerUp.label || ''} ${fmt(decisionMeta.runnerUp.score)}` : ''}`);
    }
    if (decisionMeta.diagnosis) {
      lines.push(`导演禁令：✂️ ${decisionMeta.diagnosis.label || ''} ${fmt(decisionMeta.diagnosis.score)}${decisionMeta.diagnosis.applied ? '' : '（互斥未挂）'}`);
    }
    if (decisionMeta.foreshadowBranch) {
      lines.push(`伏笔分支：${decisionMeta.foreshadowBranch.branch || ''} ${fmt(decisionMeta.foreshadowBranch.score)}`);
    }
  } else {
    const candidates = Array.isArray(decisionMeta.topCandidates) ? decisionMeta.topCandidates.slice(0, 3) : [];
    for (const [index, candidate] of candidates.entries()) {
      lines.push(`${index + 1}. ${candidate?.title || candidate?.id || '候选'}${candidate?.moduleName ? ` · ${candidate.moduleName}` : ''} · ${fmt(candidate?.score)} 分`);
    }
    if (decisionMeta.threshold != null) lines.push(`静默参考线 ${fmt(decisionMeta.threshold)}`);
    if (decisionMeta.noiseScore != null || decisionMeta.sentinel != null) {
      lines.push(`无关内容线 ${fmt(decisionMeta.noiseScore ?? decisionMeta.sentinel)}`);
    }
    if (decisionMeta.selectionReason) lines.push(`选择理由：${decisionMeta.selectionReason}`);
    if (Array.isArray(decisionMeta.lines)) lines.push(...decisionMeta.lines.map((line) => String(line)));
  }
  if (lines.length === 0) lines.push('本轮没有可用的决策模型归因数据。');
  return `
    <details class="fd-xray fd-inspector-xray" ${open ? 'open' : ''}>
      <summary>🧠 决策模型 X-Ray 归因</summary>
      <div class="fd-xray-body">${lines.map((line) => `<div class="fd-xray-line">${escapeHtml(line)}</div>`).join('')}</div>
    </details>`;
}

function tracksHtml(tracks) {
  const flags = tracks && typeof tracks === 'object' ? tracks : {};
  return `<div class="fd-inspector-tracks" aria-label="四轨参与情况">${TRACK_META.map((track) => `
    <span class="fd-inspector-track${flags[track.key] ? ' fd-on' : ' fd-off'}">${track.icon} ${escapeHtml(track.label)}</span>`).join('')}</div>`;
}

function segmentsHtml(view) {
  const segments = Array.isArray(view.segments) && view.segments.length > 0
    ? view.segments
    : (view.text ? [{ key: 'full', label: '完整总令', source: '同一份 composeDirectorPrompt 输出', text: view.text, color: '#9aa3b5' }] : []);
  if (segments.length === 0) {
    return '<div class="fd-inspector-empty">当前没有可展示的总令。发送一轮或开启故事链 / 日常 / 骰子后，这里会出现真实内容。</div>';
  }
  const lensBadges = (text) => {
    const raw = String(text || '');
    const badges = [];
    if (/叙事镜头（/.test(raw)) badges.push('<span class="fd-inspector-lens-badge fd-lens-daily">叙事镜头（日常）</span>');
    if (/镜头切口：/.test(raw)) badges.push('<span class="fd-inspector-lens-badge fd-lens-story">14维镜头（故事链）</span>');
    return badges.join('');
  };
  return `<div class="fd-inspector-segments">${segments.map((segment) => `
    <section class="fd-inspector-seg" data-seg-key="${escapeHtml(segment.key || 'segment')}" style="--fd-seg-color:${escapeHtml(segment.color || '#9aa3b5')};">
      <header class="fd-inspector-seg-head">
        <span class="fd-inspector-seg-title">${escapeHtml(segment.label || segment.key || '片段')}</span>
        ${lensBadges(segment.text)}
        ${segment.source ? `<span class="fd-inspector-seg-source">${escapeHtml(segment.source)}</span>` : ''}
        ${segment.placeholder ? '<span class="fd-inspector-placeholder-tag">发送时动态抽选</span>' : ''}
      </header>
      <pre class="fd-inspector-seg-text">${escapeHtml(segment.text || '')}</pre>
    </section>`).join('')}</div>`;
}

export function computeInspectorGeometry({ vw, vh } = {}) {
  const viewportW = Math.max(240, Number(vw) || 1024);
  const viewportH = Math.max(240, Number(vh) || 768);
  // 桌面临界（>=769px）随视口放宽；窄屏保持原来的近全宽弹窗。
  const width = viewportW >= 769
    ? Math.max(520, Math.min(820, Math.floor(viewportW * 0.54), viewportW - 32))
    : Math.max(260, Math.min(780, viewportW - 16));
  const left = Math.max(8, Math.round((viewportW - width) / 2));
  const top = viewportW <= 680 ? 8 : 16;
  const maxHeight = Math.max(220, viewportH - top - 8);
  return { width: Math.round(width), left, top, maxHeight: Math.round(maxHeight) };
}

export function createPromptInspectorModal({
  host,
  getGlobalSettings,
  getChatState,
  getRuntimeData,
  getLastReport,
  getArmedDailyCue,
  getArmedRoll,
  getArmedEventRoll,
  onOverlayVisibilityChanged,
} = {}) {
  let backdropEl = null;
  let panelEl = null;
  let isOpen = false;
  let activeTab = 'last';
  let xrayOpen = false;
  let copyMessage = '';
  let escapeUnsubscribe = null;
  let focusTrap = null;
  let resizeBound = false;
  let inspectorWindow = null;
  let inspectorWindowEl = null;
  let outsideUnsubscribe = null;
  let keyboardGuard = null;

  function safeCall(fn, fallback = null) {
    try {
      const value = typeof fn === 'function' ? fn() : fallback;
      return value === undefined ? fallback : value;
    } catch {
      return fallback;
    }
  }

  function viewport() {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    return {
      vw: Math.max(240, Number(vv?.width) || (typeof window !== 'undefined' ? window.innerWidth : 0) || 1024),
      vh: Math.max(240, Number(vv?.height) || (typeof window !== 'undefined' ? window.innerHeight : 0) || 768),
    };
  }

  function position() {
    if (!panelEl) return;
    if (inspectorWindow?.isActive?.()) {
      panelEl.style.visibility = 'visible';
      // 桌面浮动窗由 windowManager 写 top/left/width/height；仍显式给出 max-height，
      // 避免旧样式或关闭前后的最大高度残留限制窗口。
      panelEl.style.maxHeight = 'none';
      return;
    }
    const { vw, vh } = viewport();
    const geo = computeInspectorGeometry({ vw, vh });
    panelEl.style.width = `${geo.width}px`;
    panelEl.style.maxWidth = `${Math.max(240, vw - 8)}px`;
    panelEl.style.left = `${geo.left}px`;
    panelEl.style.top = `${geo.top}px`;
    panelEl.style.maxHeight = `${geo.maxHeight}px`;
    panelEl.style.visibility = 'visible';
  }

  function onGeometryChange() {
    if (isOpen) position();
  }

  function bindWindowListeners() {
    if (resizeBound || typeof window === 'undefined') return;
    resizeBound = true;
    window.addEventListener('resize', onGeometryChange);
    window.visualViewport?.addEventListener?.('resize', onGeometryChange);
    window.visualViewport?.addEventListener?.('scroll', onGeometryChange);
  }

  function unbindWindowListeners() {
    if (!resizeBound || typeof window === 'undefined') return;
    resizeBound = false;
    window.removeEventListener('resize', onGeometryChange);
    window.visualViewport?.removeEventListener?.('resize', onGeometryChange);
    window.visualViewport?.removeEventListener?.('scroll', onGeometryChange);
  }

  function ensureEl() {
    if (typeof document === 'undefined') return;
    if (panelEl && document.body.contains(panelEl)) return;
    backdropEl = document.createElement('div');
    backdropEl.className = 'fd-root fd-prompt-inspector-backdrop';
    backdropEl.style.display = 'none';
    panelEl = document.createElement('div');
    panelEl.className = 'fd-root fd-prompt-inspector fd-inspector-modal';
    panelEl.setAttribute('role', 'dialog');
    panelEl.setAttribute('aria-modal', 'true');
    panelEl.setAttribute('aria-label', '总体注入词（四轨导演总令）');
    panelEl.style.display = 'none';
    document.body.appendChild(backdropEl);
    document.body.appendChild(panelEl);
    backdropEl.addEventListener('click', (e) => {
      if (e.target === backdropEl) close();
    });
    panelEl.addEventListener('click', handleClick);
    panelEl.addEventListener('toggle', (e) => {
      if (e.target?.classList?.contains?.('fd-inspector-xray')) xrayOpen = Boolean(e.target.open);
    }, true);
    bindWindowListeners();
  }

  function buildState() {
    const chatState = safeCall(getChatState, {}) || {};
    const globalSettings = safeCall(getGlobalSettings, {}) || {};
    const runtimeData = safeCall(getRuntimeData, null);
    const report = safeCall(getLastReport, null) || chatState.lastTurnReport || null;
    const lastView = buildLastPromptView(report);
    const preview = buildInspectorPreview({
      chatState,
      globalSettings,
      runtimeData,
      armedDailyCue: safeCall(getArmedDailyCue, null),
      stagedCue: chatState?.stagedCue || null,
      armedRoll: safeCall(getArmedRoll, null),
      armedEventRoll: safeCall(getArmedEventRoll, null),
    });
    return { chatState, globalSettings, runtimeData, report, lastView, preview };
  }

  function activeTabOf(state) {
    if (activeTab === 'preview') return 'preview';
    if (activeTab === 'last') return 'last';
    return state.lastView.available ? 'last' : 'preview';
  }

  function headerMetaHtml(state, tab) {
    if (tab === 'last') {
      const view = state.lastView;
      if (view.empty) {
        return `
          <div class="fd-inspector-meta">
            <span class="fd-inspector-meta-tag fd-off">🚫 上轮空注入</span>
            <span class="fd-inspector-meta-item">${escapeHtml(view.reasonText || view.status || '未注入')}</span>
          </div>`;
      }
      const parts = [];
      parts.push(`注入位置：${escapeHtml(view.injectSlot || '默认')}`);
      parts.push(`${escapeHtml(view.chars)} 字`);
      parts.push(`≈ ${escapeHtml(view.estTokens)} tokens`);
      if (view.valveMode) parts.push(`阀位：${escapeHtml(VALVE_SHORT[view.valveMode] || view.valveMode)}`);
      if (view.eventDieTarget) parts.push(`事件骰：${escapeHtml(EVENT_TARGET_SHORT[view.eventDieTarget] || view.eventDieTarget)}`);
      const daily = formatDailyEngineSummary({
        polarity: view.polarity,
        requestedPolarity: view.requestedPolarity,
        negativeRatio: state.globalSettings?.dailyNegativeRatio,
        audienceMode: view.audienceMode || state.chatState?.dailyAudienceMode,
        placeholder: '未记录',
      });
      return `
        <div class="fd-inspector-meta">
          <span class="fd-inspector-meta-tag fd-on">📨 上轮真实发送</span>
          ${parts.map((part) => `<span class="fd-inspector-meta-item">${part}</span>`).join('')}
        </div>
        <div class="fd-inspector-daily" data-fd-inspector-daily="last">
          <span class="fd-inspector-daily-item fd-inspector-daily-polarity">${escapeHtml(daily.polarityText)}</span>
          <span class="fd-inspector-daily-item">${escapeHtml(daily.ratioText)}</span>
          <span class="fd-inspector-daily-item">${escapeHtml(daily.audienceText)}</span>
        </div>`;
    }
    const view = state.preview;
    const parts = [`${escapeHtml(view.chars)} 字`, `≈ ${escapeHtml(view.estTokens)} tokens`];
    if (view.valveMode) parts.push(`阀位：${escapeHtml(view.valveShort || view.valveMode)}`);
    parts.push(view.eventDieTarget
      ? `事件骰：${escapeHtml(EVENT_TARGET_SHORT[view.eventDieTarget] || view.eventDieTarget)}`
      : '事件骰：发送时动态判定');
    const daily = formatDailyEngineSummary({
      polarity: view.dailyStatus?.polarity,
      requestedPolarity: view.dailyStatus?.requestedPolarity,
      negativeRatio: view.dailyStatus?.negativeRatio ?? state.globalSettings?.dailyNegativeRatio,
      audienceMode: view.dailyStatus?.audienceMode ?? state.chatState?.dailyAudienceMode,
      placeholder: '发送时抽取',
    });
    return `
      <div class="fd-inspector-meta">
        <span class="fd-inspector-meta-tag fd-preview">🔮 下轮实时预览 · 零副作用</span>
        ${parts.map((part) => `<span class="fd-inspector-meta-item">${part}</span>`).join('')}
        <span class="fd-inspector-meta-item fd-muted">未摇出的内容以 [发送时动态抽选] 标注</span>
      </div>
      <div class="fd-inspector-daily" data-fd-inspector-daily="preview">
        <span class="fd-inspector-daily-item fd-inspector-daily-polarity">${escapeHtml(daily.polarityText)}</span>
        <span class="fd-inspector-daily-item">${escapeHtml(daily.ratioText)}</span>
        <span class="fd-inspector-daily-item">${escapeHtml(daily.audienceText)}</span>
      </div>`;
  }

  function render() {
    if (!panelEl || !isOpen) return;
    const state = buildState();
    panelEl.setAttribute('data-fd-theme', state.globalSettings.theme || 'native');
    const tab = activeTabOf(state);
    activeTab = tab;
    const view = tab === 'last' ? state.lastView : state.preview;
    const segments = tab === 'last'
      ? { text: state.lastView.text, segments: state.lastView.segments }
      : { text: state.preview.fullText, segments: state.preview.segments };
    const copyValue = segments.text || view.fullText || view.text || '';
    const tracks = tab === 'last' ? state.lastView.tracks : state.preview.meta?.tracks;
    panelEl.innerHTML = `
      <div class="fd-inspector-head">
        <div class="fd-inspector-title-group">
          <strong class="fd-inspector-title">📥 总体注入词（四轨导演总令）</strong>
          <span class="fd-inspector-sub">实际注入与预览 100% 同源</span>
        </div>
        <button type="button" class="fd-btn fd-btn-ghost fd-icon-btn" data-fd-inspector-action="close" aria-label="关闭总体注入词检视器">✕</button>
      </div>
      <div class="fd-inspector-tabs" role="tablist">
        <button type="button" role="tab" class="fd-inspector-tab${tab === 'last' ? ' fd-active' : ''}" data-fd-inspector-tab="last" aria-selected="${tab === 'last' ? 'true' : 'false'}">📨 上轮实际发送${state.lastView.available ? '' : ' · 暂无'}</button>
        <button type="button" role="tab" class="fd-inspector-tab${tab === 'preview' ? ' fd-active' : ''}" data-fd-inspector-tab="preview" aria-selected="${tab === 'preview' ? 'true' : 'false'}">🔮 下轮实时预览</button>
      </div>
      <div class="fd-inspector-body">
        ${headerMetaHtml(state, tab)}
        ${tracksHtml(tracks)}
        ${tab === 'last' && !state.lastView.available
          ? '<div class="fd-inspector-empty">还没有上一轮的真实注入记录。先发一条消息，或切到「下轮实时预览」查看本轮会发送什么。</div>'
          : (tab === 'last' && state.lastView.empty
            ? `<div class="fd-inspector-empty fd-inspector-disabled">🚫 上轮为空注入：${escapeHtml(state.lastView.reasonText || state.lastView.status || '未注入')}</div>`
            : (tab === 'preview' && state.preview.disabled
            ? `<div class="fd-inspector-empty fd-inspector-disabled">🚫 ${escapeHtml(state.preview.disabledReason || '当前插件总开关或所有功能模块均已关闭，下一轮不会注入任何提示词')}</div>`
            : segmentsHtml(segments)))}
        ${tab === 'last' && state.lastView.available ? xrayHtml(state.lastView.decisionXray, xrayOpen) : ''}
        ${tab === 'preview' ? '<div class="fd-inspector-preview-note">这是完全无副作用的预演：不会抽牌、不会摇骰、不会写入任何存档。改完手牌、挂起日常或调整开关后，再点开这里即可验证。</div>' : ''}
      </div>
      <div class="fd-inspector-foot">
        <button type="button" class="fd-btn fd-btn-primary fd-mini-chip" data-fd-inspector-action="copy" ${copyValue ? '' : 'disabled'}>📋 一键复制完整总令</button>
        ${copyMessage ? `<span class="fd-inspector-copy-msg">${escapeHtml(copyMessage)}</span>` : ''}
        <span class="fd-inspector-foot-spacer"></span>
        ${tab === 'last' ? '<span class="fd-muted-note">上轮实录</span>' : '<span class="fd-muted-note">预览不会发送</span>'}
      </div>
    `;
    mountInspectorWindow();
  }

  function renderWithScroll() {
    if (!panelEl || !isOpen) return;
    preserveScrollPositions(panelEl, () => render());
    position();
  }

  function mountInspectorWindow() {
    if (!panelEl) return;
    // 同一个窗口节点只 refresh（重挂标题栏/手柄），不要销毁重建：重建会清掉内联宽高。
    if (inspectorWindow?.isActive?.() && inspectorWindowEl === panelEl) {
      inspectorWindow.refresh?.();
      return;
    }
    inspectorWindow?.destroy?.();
    inspectorWindow = null;
    inspectorWindowEl = panelEl;
    inspectorWindow = attachDesktopWindow({
      winId: 'prompt_inspector',
      winEl: panelEl,
      headerEl: panelEl.querySelector?.('.fd-inspector-head'),
      backdropEl,
      defaultSize: ({ viewport }) => ({
        width: Math.min(700, Math.max(360, viewport.width - 80)),
        height: Math.min(620, Math.max(320, viewport.height - 80)),
      }),
      minSize: { minWidth: 320, minHeight: 300 },
      compactThreshold: 580,
      resizable: true,
      nonBlocking: true,
      layer: 'float',
    });
  }

  function handleClick(e) {
    const tabBtn = e.target?.closest?.('[data-fd-inspector-tab]');
    if (tabBtn) {
      e.preventDefault();
      activeTab = tabBtn.getAttribute('data-fd-inspector-tab') === 'preview' ? 'preview' : 'last';
      copyMessage = '';
      renderWithScroll();
      return;
    }
    const actionBtn = e.target?.closest?.('[data-fd-inspector-action]');
    if (!actionBtn) return;
    e.preventDefault();
    const action = actionBtn.getAttribute('data-fd-inspector-action');
    if (action === 'close') {
      close();
      return;
    }
    if (action === 'copy') {
      const state = buildState();
      const text = activeTab === 'last' ? state.lastView.text : state.preview.fullText;
      if (!text) return;
      actionBtn.disabled = true;
      copyText(text).then((ok) => {
        copyMessage = ok ? '已复制完整总令' : '复制失败：当前环境不支持剪贴板';
        renderWithScroll();
      });
    }
  }

  function open(initialTab) {
    const wasOpen = isOpen;
    const triggerEl = wasOpen ? null : document.activeElement;
    if (initialTab === 'preview' || initialTab === 'last') activeTab = initialTab;
    else if (!isOpen) {
      const state = buildState();
      // 尚无上轮报告（lifecycle 返回 status='never' 的占位对象）时默认展示下轮实时预览，
      // 这样顶部的日常极性/配比/门控摘要不会落在空的「上轮空注入」页。
      activeTab = state.lastView.available && state.lastView.status !== 'never' ? 'last' : 'preview';
    }
    ensureEl();
    bindWindowListeners();
    if (panelEl && !keyboardGuard) keyboardGuard = bindMobileKeyboardGuard(panelEl);
    isOpen = true;
    backdropEl.style.display = 'block';
    panelEl.style.display = 'flex';
    panelEl.style.visibility = 'hidden';
    copyMessage = '';
    if (!escapeUnsubscribe) escapeUnsubscribe = registerEscapeLayer('prompt-inspector', close);
    if (!outsideUnsubscribe && typeof document.addEventListener === 'function') {
      const onDocClick = (event) => {
        if (!isOpen) return;
        // 桌面浮窗模式不拦截背后聊天。
        if (typeof window !== 'undefined' && Number(window.innerWidth) >= 769) return;
        if (panelEl?.contains?.(event.target)) return;
        close();
      };
      document.addEventListener('click', onDocClick, true);
      outsideUnsubscribe = () => document.removeEventListener('click', onDocClick, true);
    }
    if (document?.body?.contains(panelEl)) {
      // 保持节点顺序：遮罩永远在面板下方。
      panelEl.style.zIndex = 'calc(var(--tt-z-modal, 35000) + 31)';
    }
    render();
    position();
    onOverlayVisibilityChanged?.();
    if (!wasOpen) {
      focusTrap = createFocusTrap(panelEl, {
        restoreFocusEl: triggerEl,
        label: '总体注入词（四轨导演总令）',
      });
      focusTrap.activate();
    }
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    copyMessage = '';
    focusTrap?.deactivate?.();
    focusTrap = null;
    escapeUnsubscribe?.();
    escapeUnsubscribe = null;
    outsideUnsubscribe?.();
    outsideUnsubscribe = null;
    unbindWindowListeners();
    keyboardGuard?.destroy?.();
    keyboardGuard = null;
    inspectorWindow?.destroy?.();
    inspectorWindow = null;
    inspectorWindowEl = null;
    if (panelEl) panelEl.style.display = 'none';
    if (backdropEl) backdropEl.style.display = 'none';
    onOverlayVisibilityChanged?.();
  }

  function refresh() {
    if (!isOpen) return;
    renderWithScroll();
  }

  function destroy() {
    close();
    backdropEl?.remove?.();
    panelEl?.remove?.();
    backdropEl = null;
    panelEl = null;
  }

  return {
    open,
    close,
    refresh,
    render: refresh,
    isOpen: () => isOpen,
    getActiveTab: () => activeTab,
    destroy,
  };
}
