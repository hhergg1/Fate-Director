import { APP_DISPLAY_NAME, DAILY_TRACK_BY_KEY, DAILY_TRACKS, DEFAULT_DAILY_MODULE_RATES, MODULE_DOMAIN_GROUPS, MODULE_ORDER, isModuleLocked } from '../constants.js';
import { saveChatState, saveGlobalSettings } from '../storage.js';
import { getEphemeralState, setEphemeralState } from '../core/store.js';
import {
  DICE_DIFFICULTIES,
  PLAYER_FLAVOR_OPTIONS,
  describeArmedRoll,
  getDiceSettings,
  listDiceScales,
  resolveDiceScaleId,
} from '../diceEngine.js';
import {
  advanceArcNode,
  cancelActiveArc,
  createStoryArc,
  extendCurrentArcBeat,
  fadeOutArc,
  resolveArcIntensityPreference,
  resolveArcTurnState,
  resolveNodeBudget,
  reweaveCurrentAct,
  resolveActNodeCount,
  SUB_STATE_ICONS,
  SUB_STATE_LABELS,
} from '../storyArcEngine.js';
import { resolveDomainContext } from '../singleTurnEngine.js';
import { isDecisionAvailable } from '../decisionGateway.js';
import { resolveDailyModuleRates } from '../dailyDiversification.js';
import { t } from '../core/i18n.js';
import { recordDiagnostic, reportError } from '../core/diagnostics.js';
import { escapeHtml, renderSegmented, renderSettingRow, showToastMessage, withButtonLock } from './dom.js';

/**
 * 移动端 L1 面板几何：钳位 top 并收敛 maxHeight，保证
 * `top + maxHeight <= viewportHeight - 8`，底边永远落在可视视口内。
 * 纯函数，便于在 375×667 / 375×812 等视口下直接断言。
 *
 * @param {{ viewportHeight?: number, targetTop?: number, margin?: number }} opts
 * @returns {{ top: number, maxHeight: number }}
 */
export function computePanelGeometry({ viewportHeight, targetTop, margin = 8 } = {}) {
  const vh = Math.max(240, Number(viewportHeight) || 768);
  const safeMargin = Math.max(0, Number(margin) || 8);
  const desired = Number.isFinite(Number(targetTop)) ? Number(targetTop) : safeMargin;
  const top = Math.min(Math.max(safeMargin, desired), Math.max(safeMargin, vh - 320));
  const maxHeight = Math.max(220, Math.floor(vh - top - 12));
  return { top: Math.round(top), maxHeight };
}

/** L1 三标签定义：id 同时用于 DOM 定位与状态记忆。 */
const L1_TABS = [
  { id: 'vibe', icon: '🎭', labelKey: 'l1.tab.vibe' },
  { id: 'arc', icon: '📖', labelKey: 'l1.tab.arc' },
  { id: 'dice', icon: '🎲', labelKey: 'l1.tab.dice' },
];

/** 合法的 Tab id 集合。 */
const L1_TAB_IDS = new Set(L1_TABS.map((tab) => tab.id));

/**
 * 把任意输入归一化为合法 Tab id；非法值返回 null（调用方保留原状态）。
 *
 * @param {unknown} tab
 * @returns {'vibe'|'arc'|'dice'|null}
 */
function normalizeTab(tab) {
  const id = tab === null || tab === undefined ? '' : String(tab);
  return L1_TAB_IDS.has(id) ? id : null;
}

/** 烈度短标签（起链反馈 / 运行态元信息共用）。 */
const INTENSITY_SHORT_LABELS = { light: '轻日常', tension: '情感张力', intense: '强冲突' };

/** 事件骰四态的界面短标签。 */
const EVENT_TARGET_SHORT = { both: '同步联动：📖 故事链 + 🃏 日常', arc: '专注：📖 故事链节拍', daily: '专注：🃏 日常火花', ambient: '外部局势' };

/**
 * 起链卡主题框正下方的 1 行实时模式反馈（纯函数）。
 *
 * @param {{pitch?:string, moduleCount?:number, isPureSolo?:boolean,
 *   intensityAligned?:boolean, intensity?:string, guidedModuleName?:string}} [opts]
 * @returns {string}
 */
export function describeLauncherMode({
  pitch = '', moduleCount = 0, isPureSolo = false,
  intensityAligned = false, intensity = 'auto', guidedModuleName = '',
} = {}) {
  const hasPitch = String(pitch || '').trim().length > 0;
  const hasModules = Number(moduleCount) > 0;
  const tail = [
    isPureSolo ? '独行适配' : '',
    intensityAligned ? `自动匹配${INTENSITY_SHORT_LABELS[intensity] || ''}` : '',
  ].filter(Boolean).join(' · ');
  const suffix = tail ? ` · ${tail}` : '';
  if (!hasPitch) return `🎲 双模块混血：自动抽风味词 + 骨架节奏 + 逐轮切口${suffix}`;
  if (!hasModules) return '🧲 纯净主题模式：严格围绕你的主题推演，不掺杂外来题材词';
  return `🎯 主题 + 指定风味：${guidedModuleName || `${moduleCount} 个模块`}`;
}

/**
 * 「本轮生效」里的四轨归因（纯函数，便于单测）。只读报告里的极短字段。
 *
 * @param {object|null} report
 * @returns {string} HTML
 */
export function renderTrackAttribution(report) {
  if (!report || report.status !== 'injected') return '';
  const lines = [];
  if (report.arcSubState) {
    const label = SUB_STATE_LABELS[report.arcSubState] || report.arcSubState;
    const stage = report.arcStage ? `第 ${report.arcStage} 节 · ` : '';
    const cut = report.arcCut ? ` · 12维切口：${report.arcCut}` : '';
    const twist = report.arcTwist ? ' · 🃏 拐点暗牌触发' : '';
    lines.push(`📖 ${stage}${label}${cut}${twist}`);
  }
  if (report.dailyYieldedToArc) {
    const why = report.yieldReason === 'finale' ? '收束' : '切入';
    lines.push(`🛡️ 日常轻量护航（让位给故事链${why} · 保留分域减法）`);
  }
  if (report.eventDieTarget) {
    lines.push(`🎲 事件骰 → ${EVENT_TARGET_SHORT[report.eventDieTarget] || report.eventDieTarget}`);
  }
  if (lines.length === 0) return '';
  return `<div class="fd-track-attr">${lines.map((line) => `<div class="fd-track-attr-line">${escapeHtml(line)}</div>`).join('')}</div>`;
}

/**
 * 渲染 Decision X-Ray 透视条（纯函数，便于单测）。
 * 仅在上一轮真实走了决策模型（source === 'decision'）时返回内容，否则返回空串。
 *
 * @param {object|null|undefined} decisionMeta
 * @param {{ open?: boolean }} [opts]
 * @returns {string}
 */
export function renderDecisionXray(decisionMeta, { open = false } = {}) {
  if (!decisionMeta) return '';
  const fmt = (value) => (Number(value) || 0).toFixed(2);
  if (decisionMeta.mode === '4-in-1' || decisionMeta.mode === 'local') {
    const lines = [];
    if (decisionMeta.mode === 'local') {
      lines.push('本地多元轨道 · 未调用决策模型（零请求）');
    } else {
      const iv = decisionMeta.intervention || {};
      lines.push(`介入判定 ${fmt(iv.topScore)} ${iv.intervened ? '>' : '≤'} 静默线 ${fmt(iv.silenceScore)} · ${iv.intervened ? '已介入' : '保持静默'}`);
      for (const row of decisionMeta.tracks || []) {
        const name = DAILY_TRACK_BY_KEY[row.track]?.name || row.track;
        lines.push(`${row.passed ? '✅' : '·'} ${name} ${fmt(row.score)} / 门槛 ${fmt(row.threshold)}`);
      }
      if (decisionMeta.winner) {
        lines.push(`跨轨胜出：${decisionMeta.winner.label} ${fmt(decisionMeta.winner.score)}${decisionMeta.runnerUp ? ` > ${decisionMeta.runnerUp.label} ${fmt(decisionMeta.runnerUp.score)}` : ''}`);
      }
      if (decisionMeta.diagnosis) {
        lines.push(`导演禁令：✂️ ${decisionMeta.diagnosis.label} ${fmt(decisionMeta.diagnosis.score)}${decisionMeta.diagnosis.applied ? '' : '（互斥未挂）'}`);
      }
      if (decisionMeta.foreshadowBranch) lines.push(`伏笔分支：${decisionMeta.foreshadowBranch.branch} ${fmt(decisionMeta.foreshadowBranch.score)}`);
      if (decisionMeta.arcJudge) lines.push(`故事链裁判：${fmt(decisionMeta.arcJudge.score)} · ${decisionMeta.arcJudge.advanced ? '推进下一节' : '留在本节'}`);
    }
    return `
      <details class="fd-xray" ${open ? 'open' : ''}>
        <summary>🔍 ${t('l1.report.xray')}</summary>
        <div class="fd-xray-body">${lines.map((line) => `<div class="fd-xray-line">${escapeHtml(line)}</div>`).join('')}</div>
      </details>`;
  }
  if (decisionMeta.source !== 'decision') return '';
  const candidates = Array.isArray(decisionMeta.topCandidates) ? decisionMeta.topCandidates.slice(0, 3) : [];
  const threshold = Number(decisionMeta.threshold) || 0;
  const noise = Number(decisionMeta.noiseScore ?? decisionMeta.sentinel) || 0;
  const maxAbs = Math.max(
    1e-6,
    ...candidates.map((c) => Math.abs(Number(c?.score) || 0)),
    Math.abs(threshold),
    Math.abs(noise),
  );
  // label 由调用方负责转义后再传入：动态内容（候选标题/模块名）必须在来源处 escapeHtml，
  // 避免这里二次转义把 &lt;img&gt; 变成 &amp;lt;img&amp;gt;。
  const row = (label, value, cls) => `
    <div class="fd-xray-row ${cls}">
      <span class="fd-xray-label">${label}</span>
      <div class="fd-xray-track"><div class="fd-xray-fill" style="width:${Math.max(2, Math.min(100, (Math.abs(Number(value) || 0) / maxAbs) * 100))}%"></div></div>
      <span class="fd-num">${(Number(value) || 0).toFixed(2)}</span>
    </div>`;
  return `
    <details class="fd-xray" ${open ? 'open' : ''}>
      <summary>🔍 ${t('l1.report.xray')}</summary>
      <div class="fd-xray-body">
        ${candidates.map((c, i) => row(`${i + 1}. ${escapeHtml(c?.title || c?.id || '候选')}${c?.moduleName ? ` · ${escapeHtml(c.moduleName)}` : ''}`, c?.score, 'fd-xray-cand')).join('')}
        ${row(escapeHtml('静默参考线'), threshold, 'fd-xray-threshold')}
        ${row(escapeHtml('无关内容线'), noise, 'fd-xray-noise')}
      </div>
    </details>`;
}

/**
 * 复制文本到剪贴板：优先 Clipboard API，失败时回退到临时 textarea。
 * 两条失败路径都会留下诊断记录，绝不静默。
 *
 * @param {string} text
 * @returns {Promise<boolean>}
 */
async function copyText(text) {
  const nav = globalThis.navigator;
  if (nav?.clipboard?.writeText) {
    try {
      await nav.clipboard.writeText(text);
      return true;
    } catch (err) {
      recordDiagnostic({ scope: 'microPanel.copy', level: 'debug', code: 'CLIPBOARD_FAILED', message: err?.message || '剪贴板写入失败' });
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
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    return Boolean(document.execCommand('copy'));
  } catch (err) {
    recordDiagnostic({ scope: 'microPanel.copyFallback', level: 'debug', code: 'COPY_FALLBACK_FAILED', message: err?.message || '复制回退失败' });
    return false;
  } finally {
    area?.remove();
  }
}

export function createMicroPanel({
  host,
  lifecycle,
  getProbe,
  getGlobalSettings,
  getChatState,
  getRuntimeData,
  onStateChanged,
  onOpenWorkbench,
  onOpenArcReview,
  onOverlayVisibilityChanged,
  onSetDisplayMode,
}) {
  let panelEl = null;
  let isOpen = false;
  let snoozeMenuOpen = false;
  let showPayloadTail = false;
  let showReportDetail = false;
  let launcherDeepOpen = false;
  let launcherPitch = '';
  let launcherOpenReview = true;
  let launcherModules = [];
  let launcherContextTurns = null;
  let launcherCustomTurns = 12;
  let launcherTurns = '12';
  // null = 尚未初始化：首次打开起链卡时从全局设置读取上次记忆。
  let launcherBeatCount = null;
  let launcherCustomBeat = 6;
  let cancelArcConfirm = false;
  let reweaveConfirm = false;
  // 题材权重池折叠状态：null / true = 展开（默认常开，任何预设都不再自动折叠）；false = 用户手动收起。
  let themePoolOpen = null;
  // 最近点过的多元引擎：白话举例条实时展示它，解决手机端无 hover。
  // 命运骰 Tab：优劣势/修正抽屉与本次手操目标轨。
  let diceAdvancedOpen = false;
  let diceRollTarget = 'player';
  let swipeTipText = '';
  let xrayOpen = false;
  let lastAnchorEl = null;
  let documentListenersBound = false;
  // 长按屏蔽的时间兜底：长按会触发重渲染，旧按钮节点已脱链，
  // 光靠闭包里的 longPressed 拦不住落在新节点上的那次 click。
  let suppressClickUntil = 0;
  let progressTimer = null;
  let panelResizeObserver = null;
  let windowResizeHandler = null;
  let visualViewportHandler = null;
  // 同会话记忆：关闭再打开时回到上次停留的 Tab；openLauncher 会强制切到「故事链」。
  let rememberedTab = 'vibe';
  let activeTab = 'vibe';
  // 上一次真正绘制的 Tab：用于区分「同 Tab 重渲染保留滚动位置」与「切 Tab 归零」。
  let lastRenderedTab = null;

  function clearProgressTimer() {
    if (progressTimer) {
      clearInterval(progressTimer);
      progressTimer = null;
    }
  }

  function detachPositionObservers() {
    if (panelResizeObserver) {
      panelResizeObserver.disconnect();
      panelResizeObserver = null;
    }
    if (windowResizeHandler) {
      window.removeEventListener('resize', windowResizeHandler);
      windowResizeHandler = null;
    }
    if (visualViewportHandler) {
      window.visualViewport?.removeEventListener?.('resize', visualViewportHandler);
      visualViewportHandler = null;
    }
  }

  function close() {
    isOpen = false;
    snoozeMenuOpen = false;
    cancelArcConfirm = false;
    reweaveConfirm = false;
    clearProgressTimer();
    detachPositionObservers();
    if (panelEl) panelEl.style.display = 'none';
    onOverlayVisibilityChanged?.();
  }

  function requestReposition() {
    if (!isOpen || !panelEl) return;
    const run = () => {
      if (isOpen && panelEl) positionPanel(lastAnchorEl);
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else run();
  }

  function attachPositionObservers() {
    if (panelEl && typeof ResizeObserver !== 'undefined' && !panelResizeObserver) {
      panelResizeObserver = new ResizeObserver(() => requestReposition());
      panelResizeObserver.observe(panelEl);
    }
    if (typeof window !== 'undefined' && !windowResizeHandler) {
      windowResizeHandler = () => requestReposition();
      window.addEventListener('resize', windowResizeHandler);
    }
    // 地址栏收起 / 软键盘弹出只改变 visualViewport，不触发 window.resize。
    if (typeof window !== 'undefined' && window.visualViewport && !visualViewportHandler) {
      visualViewportHandler = () => requestReposition();
      window.visualViewport.addEventListener('resize', visualViewportHandler);
    }
  }

  /**
   * L1 微面板定位：只基于 top 计算，绝不写 bottom。
   *
   * SillyTavern 的 html 带 transform/perspective（成为 position:fixed 的包含块），
   * 移动端/窄屏下 body 又是 position:fixed，导致 html 高度塌缩为 0；
   * 此时任何依赖 bottom 的定位都会把面板算到负坐标、飞出视口。
   * 这里统一用视口高度（优先 visualViewport）与锚点矩形计算 top 并双向钳制。
   */
  function positionPanel(anchorEl) {
    if (!panelEl) return;
    const anchor = (anchorEl && anchorEl.isConnected !== false)
      ? anchorEl
      : (lastAnchorEl && lastAnchorEl.isConnected !== false ? lastAnchorEl : null);

    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    const vw = Math.max(240, Number(vv?.width) || window.innerWidth || document.documentElement.clientWidth || 1024);
    const vh = Math.max(240, Number(vv?.height) || window.innerHeight || document.documentElement.clientHeight || 768);
    const margin = 8;

    panelEl.style.visibility = 'hidden';
    panelEl.style.display = 'flex';
    panelEl.style.top = 'auto';
    panelEl.style.bottom = 'auto';
    panelEl.style.maxHeight = 'none';
    const panelRect = panelEl.getBoundingClientRect();
    const panelWidth = panelRect.width || 364;
    const measuredH = panelRect.height || 0;

    const anchorRect = anchor && typeof anchor.getBoundingClientRect === 'function'
      ? anchor.getBoundingClientRect()
      : null;
    const anchorUsable = Boolean(anchorRect && (anchorRect.width > 0 || anchorRect.height > 0));

    let top;
    let maxH;
    if (!anchorUsable) {
      // 无锚点（悬浮窗 / 小魔棒打开）：水平居中，贴顶部安全区展开。
      // 只算 top 与 maxHeight，绝不写 bottom / inset。
      top = margin;
      maxH = Math.max(220, vh - top - 12);
      panelEl.style.left = `${Math.round(Math.max(margin, (vw - panelWidth) / 2))}px`;
    } else if (anchorRect.top < vh * 0.55) {
      // 锚点在视口上半区：向下展开。
      maxH = Math.max(220, vh - anchorRect.bottom - 16);
      const effH = Math.min(measuredH || maxH, maxH);
      top = Math.min(vh - effH - margin, anchorRect.bottom + 6);
    } else {
      // 锚点在视口下半区：向上展开（仍然只用 top，不用 bottom）。
      maxH = Math.max(220, anchorRect.top - 16);
      const effH = Math.min(measuredH || maxH, maxH);
      top = anchorRect.top - effH - 6;
    }

    const effH = Math.min(measuredH || maxH, maxH);
    top = Math.max(margin, Math.min(top, vh - effH - margin));
    let appliedMaxHeight = Math.min(maxH, vh - 16);
    if (vw <= 640) {
      // 窄屏：top 与 max-height 同时收敛，绝不让面板底边滑出可视视口。
      const geometry = computePanelGeometry({ viewportHeight: vh, targetTop: top, margin });
      top = geometry.top;
      appliedMaxHeight = geometry.maxHeight;
    }
    panelEl.style.top = `${Math.round(top)}px`;
    panelEl.style.bottom = 'auto';
    panelEl.style.maxHeight = `${Math.round(appliedMaxHeight)}px`;

    if (anchorUsable) {
      const left = Math.min(Math.max(margin, anchorRect.left), Math.max(margin, vw - panelWidth - margin));
      panelEl.style.left = `${Math.round(left)}px`;
    }
    panelEl.style.visibility = 'visible';
  }

  function ensureEl() {
    if (typeof document === 'undefined') return null;
    if (panelEl && document.body.contains(panelEl)) return panelEl;
    if (panelEl) detachPositionObservers();

    panelEl = document.createElement('div');
    panelEl.className = 'fd-root fd-l1-panel fd-micro-panel fd-portal-root';
    panelEl.style.display = 'none';
    document.body.appendChild(panelEl);

    // 延迟到下一轮事件循环再挂载外部点击监听：打开面板的那一次 click 不会再把它同帧关掉。
    if (!documentListenersBound) {
      documentListenersBound = true;
      setTimeout(() => {
        document.addEventListener('click', (e) => {
          if (!isOpen || !panelEl) return;
          // 按钮点击常触发重渲染（innerHTML 替换），冒泡到 document 时原 target 已脱链。
          // 必须先用事件派发时固化的 composedPath 判定，再对脱链 target 做保护。
          const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
          if (path.includes(panelEl) || (lastAnchorEl && path.includes(lastAnchorEl))) return;
          if (!e.target || !e.target.isConnected) return;
          if (panelEl.contains(e.target)) return;
          if (lastAnchorEl && (lastAnchorEl === e.target || lastAnchorEl.contains(e.target))) return;
          if (e.target.closest?.('.fd-l0-wrap')) return;
          if (e.target.closest?.('.fd-mes-controls')) return;
          if (e.target.closest?.('.fd-l2-popover')) return;
          if (e.target.closest?.('.fd-empty-entry')) return;
          close();
        });

        document.addEventListener('keydown', (e) => {
          if (e.key === 'Escape' && isOpen) close();
        });
      }, 0);
    }

    return panelEl;
  }

  // ---------- 输入焦点保护：重渲染后无感恢复输入值与光标 ----------
  const FOCUSABLE_INPUT_TYPES = new Set(['text', 'search', 'textarea', 'password', 'url', 'tel', 'number']);

  function captureFocusState() {
    if (typeof document === 'undefined' || !panelEl) return null;
    const active = document.activeElement;
    if (!active || !active.id || !panelEl.contains(active)) return null;
    const state = {
      id: active.id,
      value: 'value' in active ? active.value : undefined,
      start: typeof active.selectionStart === 'number' ? active.selectionStart : null,
      end: typeof active.selectionEnd === 'number' ? active.selectionEnd : null,
    };
    return state;
  }

  function restoreFocusState(state) {
    if (!state || !panelEl) return;
    const next = panelEl.querySelector(`#${state.id}`);
    if (!next) return;
    if (state.value !== undefined && 'value' in next && next.value !== state.value) next.value = state.value;
    next.focus?.({ preventScroll: true });
    const type = next.type || (next.tagName === 'TEXTAREA' ? 'textarea' : 'text');
    if (state.start != null && FOCUSABLE_INPUT_TYPES.has(type) && typeof next.setSelectionRange === 'function') {
      next.setSelectionRange(state.start, state.end);
    }
  }

  function applyPreset(preset) {
    const globalSettings = getGlobalSettings();
    const chatState = getChatState();
    // 题材安全锁：预设只改未上锁题材，锁单内的原始权重原样保留（无损）。
    const lockedSnapshot = {};
    for (const m of MODULE_ORDER) {
      if (isModuleLocked(globalSettings, m.id)) lockedSnapshot[m.id] = chatState.blocks[m.id];
    }

    for (const m of MODULE_ORDER) {
      chatState.blocks[m.id] = 'off';
    }
    if (preset.isFullRandom) {
      // 全随机 = 透明批量赋值：绝不忽略用户权重去走黑盒安全池。
      // 题材锁开：锁单内题材保持原值；锁关：24 个全部 ×1。
      for (const m of MODULE_ORDER) {
        if (isModuleLocked(globalSettings, m.id)) continue;
        chatState.blocks[m.id] = 'x1';
      }
    } else {
      for (const [id, w] of Object.entries(preset.weights || {})) {
        if (isModuleLocked(globalSettings, id)) continue;
        if (w >= 3) chatState.blocks[id] = 'x3';
        else if (w >= 2) chatState.blocks[id] = 'x2';
        else if (w >= 1) chatState.blocks[id] = 'x1';
      }
    }
    Object.assign(chatState.blocks, lockedSnapshot);
    chatState.activePresetId = preset.id || preset.name;
    // 一键定调只联动玩家骰风味，绝不覆盖用户已选好的难度。
    if (preset.flavor) {
      globalSettings.dice = globalSettings.dice || {};
      globalSettings.dice.playerDiceFlavor = preset.flavor;
      saveGlobalSettings(host);
    }
    saveChatState(host);
    onStateChanged?.();
    render();
  }

  function toggleBlock(modId, makeX2 = false) {
    const globalSettings = getGlobalSettings();
    const chatState = getChatState();
    if (isModuleLocked(globalSettings, modId)) {
      showToastMessage('该题材已被题材锁锁定，解锁或移出锁单后可调');
      return;
    }
    const cur = chatState.blocks[modId] || 'off';
    if (!makeX2) {
      chatState.blocks[modId] = cur === 'off' || cur === 'blocked'
        ? 'x1'
        : cur === 'x1' ? 'x2' : cur === 'x2' ? 'x3' : 'off';
    } else if (cur === 'x1' || cur === 'x2' || cur === 'x3') {
      chatState.blocks[modId] = cur === 'x1' ? 'x2' : cur === 'x2' ? 'x3' : 'x1';
    }
    chatState.activePresetId = '';
    saveChatState(host);
    onStateChanged?.();
    render();
  }

  function toggleBlockBlacklist(modId) {
    const globalSettings = getGlobalSettings();
    if (isModuleLocked(globalSettings, modId)) {
      showToastMessage('该题材已被题材锁锁定，解锁或移出锁单后可调');
      return;
    }
    const chatState = getChatState();
    const cur = chatState.blocks[modId] || 'off';
    chatState.blocks[modId] = cur === 'blocked' ? 'off' : 'blocked';
    chatState.activePresetId = '';
    saveChatState(host);
    onStateChanged?.();
    render();
  }

  async function handleStartArc(turns, beatCount = 'auto') {
    if (getEphemeralState('arcCreationStatus')?.active) return;
    const globalSettings = getGlobalSettings();
    const chatState = getChatState();
    const runtimeData = getRuntimeData();

    const pitch = launcherPitch.trim();
    const chosenMods = [...launcherModules];
    const openReviewAfter = launcherOpenReview;
    const ctxTurns = launcherContextTurns ?? globalSettings.arcContextTurns ?? 20;
    // 记忆用户最近一次节点数选择：起链与之后的工作台 / 续幕共用同一份配置。
    globalSettings.arcBeatCount = normalizeBeatChoice(beatCount) === 'auto' ? 'auto' : normalizeBeatChoice(beatCount);
    saveGlobalSettings(host);

    launcherDeepOpen = false;
    rememberedTab = 'arc';
    setEphemeralState('arcCreationStatus', {
      active: true,
      phaseText: '🤖 1/2 读上下文诊断选库',
      startedAt: Date.now(),
    });
    onStateChanged?.();
    render();

    clearProgressTimer();
    progressTimer = setInterval(() => {
      if (!getEphemeralState('arcCreationStatus')?.active) {
        clearProgressTimer();
        return;
      }
      onStateChanged?.();
      if (isOpen) render();
    }, 1000);

    try {
      const arc = await createStoryArc({
        chatState,
        globalSettings,
        runtimeData,
        probe: getProbe?.(),
        host,
        totalTurns: turns,
        beatCount: normalizeBeatChoice(beatCount),
        userPitch: pitch,
        customModuleIds: chosenMods.length ? chosenMods : null,
        contextTurns: ctxTurns,
        spiceMix: globalSettings.arcSpiceMix || 'light',
        intensityPreference: globalSettings.arcIntensityPreference || 'auto',
        twistEnabled: globalSettings.arcTwistEnabled !== false,
        // ∞ 连载 = 季播模式：每幕有限节数，演完休整后再开下一幕。
        serialMode: turns === 0,
        onProgress: (p) => {
          setEphemeralState('arcCreationStatus', {
            active: true,
            phaseText: `🤖 ${p.label || '构思中'}`,
            startedAt: getEphemeralState('arcCreationStatus')?.startedAt || Date.now(),
          });
          onStateChanged?.();
          if (isOpen) render();
        },
      });
      chatState.activeArc = arc;
      resetLauncherDraft();
      setEphemeralState('arcCreationStatus', null);
      saveChatState(host);
      clearProgressTimer();
      onStateChanged?.();
      if (openReviewAfter) {
        close();
        onOpenArcReview?.();
      } else if (isOpen) {
        render();
      }
    } catch (err) {
      setEphemeralState('arcCreationStatus', null);
      clearProgressTimer();
      swipeTipText = `起链异常：${err.message || err}`;
      onStateChanged?.();
      if (isOpen) render();
    }
  }

  // ---------- 派生状态 ----------

  /** 每个引擎当前是否真的在跑（用于 Tab 上的 6px 绿点）。 */
  function getEngineActivity({ globalSettings, chatState, activeDice }) {
    const masterOn = globalSettings.enabled !== false;
    const snoozed = Number(chatState.snoozeTurns) > 0;
    const arc = chatState.activeArc;
    return {
      vibe: masterOn && !snoozed && chatState.dailyEnabled !== false,
      arc: Boolean(arc && !arc.paused && masterOn && !snoozed),
      dice: Boolean(chatState.diceAutoEveryTurn || activeDice),
    };
  }

  /** 解析本次要展示的 Tab：显式指定优先，其次记忆值。 */
  function resolveTab(tab) {
    const explicit = normalizeTab(tab);
    if (explicit) rememberedTab = explicit;
    activeTab = rememberedTab;
    return activeTab;
  }

  // ---------- 顶部区 ----------

  function buildHeaderHtml({ globalSettings, chatState }) {
    const snoozeLabel = Number(chatState.snoozeTurns) > 0 ? String(chatState.snoozeTurns) : '💤';
    const displayMode = globalSettings.uiDisplayMode || 'floor';
    const displayIcon = displayMode === 'floating' ? '📌' : '🫧';
    const displayTitle = displayMode === 'floating'
      ? '切回楼层胶囊模式'
      : '切到悬浮窗模式（手机/美化推荐）';
    return `
      <div class="fd-l1-header">
        <div class="fd-l1-title-group">
          <span class="fd-l1-status-label">🎭 ${t('l1.title')}</span>
          <span class="fd-scope-badge">${t('l1.scope.chat')}</span>
        </div>
        <div class="fd-l1-tools">
          <button type="button" class="fd-switch" id="fd_main_switch" role="switch" aria-checked="${globalSettings.enabled ? 'true' : 'false'}" title="${APP_DISPLAY_NAME} 总开关"></button>
          <button type="button" class="fd-btn fd-icon-btn${chatState.snoozeTurns > 0 ? ' fd-active' : ''}" id="fd_btn_snooze" title="休眠倒计时">${snoozeLabel}</button>
          <button type="button" class="fd-btn fd-icon-btn${chatState.blindMode ? ' fd-active' : ''}" id="fd_btn_blind" title="${chatState.blindMode ? '盲抽模式已开启（防剧透）' : '盲抽模式已关闭'}">${chatState.blindMode ? '🙈' : '👁️'}</button>
          <button type="button" class="fd-btn fd-icon-btn" id="fd_btn_display_mode" title="${displayTitle}" aria-label="${displayTitle}">${displayIcon}</button>
          <button type="button" class="fd-btn fd-icon-btn" id="fd_btn_workbench" title="打开工作台（设置 / API / 试抽）">⚙️</button>
          <button type="button" class="fd-btn fd-icon-btn fd-panel-close" id="fd_panel_close" title="关闭微面板" aria-label="关闭微面板">✕</button>
        </div>
      </div>
      ${snoozeMenuOpen ? `
        <div class="fd-snooze-menu">
          <span>${t('l1.snooze.title')}</span>
          <div style="display:flex;gap:3px;">
            <button type="button" class="fd-btn fd-mini-chip" data-fd-snooze="3">${t('l1.snooze.3')}</button>
            <button type="button" class="fd-btn fd-mini-chip" data-fd-snooze="5">${t('l1.snooze.5')}</button>
            <button type="button" class="fd-btn fd-mini-chip" data-fd-snooze="0">${t('l1.snooze.resume')}</button>
          </div>
        </div>
      ` : ''}
    `;
  }

  function buildPreviewHtml({ globalSettings, chatState, inFlight, forceNext, armedRoll, armedInfo, armedEventInfo, armedDaily }) {
    const chip = (tab, cls, text) => `<button type="button" class="fd-preview-chip${cls ? ` ${cls}` : ''}" data-fd-goto="${tab}">${text}</button>`;
    const cancelChip = (kind, text) => `<button type="button" class="fd-preview-chip fd-staged" data-fd-cancel="${kind}" title="点击取消该待命干预">${text} ×</button>`;
    const chips = [];
    const masterOn = globalSettings.enabled !== false;
    const snoozed = Number(chatState.snoozeTurns) > 0;

    if (inFlight) chips.push('<span class="fd-preview-chip fd-active">⏳ 命运演算中…</span>');
    if (!masterOn) chips.push(chip('vibe', 'fd-muted', `⏸ ${t('l1.preview.disabled')}`));
    if (snoozed) chips.push(chip('vibe', 'fd-staged', t('l1.preview.snooze', { turns: chatState.snoozeTurns })));
    if (chatState.skipNextTurn) chips.push(cancelChip('skip', '待命：跳过下轮'));

    // 玩家主动挂起的下轮干预：手掷骰点属于玩家已知信息，直接展示并支持取消；
    // 系统自动抽取的内容（下轮卡）依旧只显示存在性，绝不泄露牌面。
    if (armedDaily) {
      const shortTitle = Array.from(String(armedDaily.title || '')).slice(0, 8).join('');
      chips.push(inFlight
        ? `<span class="fd-preview-chip fd-active">演算中 · 已挂起 ${escapeHtml(shortTitle)}</span>`
        : cancelChip('daily-armed', `下轮已挂起 · ${escapeHtml(shortTitle)}`));
    } else if (forceNext) {
      chips.push(cancelChip('force', '待命：下轮必触发'));
    }
    if (armedInfo) {
      const label = armedInfo.stealth ? '下轮已挂起 · 暗骰' : `下轮已挂起 ${armedInfo.roll} ${armedInfo.tierShort}`;
      chips.push(inFlight
        ? `<span class="fd-preview-chip fd-active">演算中 · 已挂起 ${armedInfo.stealth ? '暗骰' : armedInfo.roll}</span>`
        : cancelChip('dice', label));
    }
    if (armedEventInfo) {
      const label = armedEventInfo.stealth ? '事件骰已挂起 · 暗骰' : `事件骰已挂起 ${armedEventInfo.roll} ${armedEventInfo.tierShort}`;
      chips.push(inFlight
        ? `<span class="fd-preview-chip fd-active">演算中 · 事件骰已挂起 ${armedEventInfo.stealth ? '暗骰' : armedEventInfo.roll}</span>`
        : cancelChip('event', label));
    }
    // 已挂起具体日常卡时，绝不再并列渲染「待命：下轮卡」，否则两颗胶囊互相打架。
    if (chatState.stagedCue && !armedDaily) chips.push(cancelChip('cue', '待命：下轮卡'));

    // 常态信息（日常开、骰子自动、第 N 幕 x/y 节）已在各 Tab 内完整呈现：
    // 这一行只保留真正需要玩家留意的瞬态干预，避免复读噪音。
    // 没有任何瞬态标签时整行不渲染，绝不留空框占首屏高度。
    if (chips.length === 0) return '';
    return `<div class="fd-next-preview" title="${t('l1.preview.clickHint')}"><span class="fd-next-preview-label">${t('l1.preview.label')}</span>${chips.join('')}</div>`;
  }

  /**
   * 手机端一次性轻提示：仅在窄屏 + 楼层模式 + 未关闭时出现。
   * 两个按钮都会写入 mobileFloatTipDismissed，保证永不再打扰。
   */
  function buildMobileFloatTipHtml(globalSettings) {
    const isMobile = typeof window !== 'undefined' && Number(window.innerWidth) <= 640;
    if (!isMobile) return '';
    if ((globalSettings.uiDisplayMode || 'floor') !== 'floor') return '';
    if (globalSettings.mobileFloatTipDismissed) return '';
    return `
      <div class="fd-mobile-float-tip" id="fd_mobile_float_tip">
        <span class="fd-mobile-float-tip-text">📱 手机端易被主题挤压，试试悬浮窗？</span>
        <span class="fd-mobile-float-tip-actions">
          <button type="button" class="fd-btn fd-mini-chip fd-btn-primary" id="fd_mobile_float_tip_switch">一键切换</button>
          <button type="button" class="fd-btn fd-mini-chip fd-btn-ghost" id="fd_mobile_float_tip_dismiss">以后再说</button>
        </span>
      </div>`;
  }

  /**
   * 跨 Tab 置顶的「下轮已挂起」完整预览区：
   * - 无任何挂起项时整体返回空串，不占任何高度；
   * - 日常与骰子同时挂起时上下并列，各自独立重抽 / 取消；
   * - 玩家主动挂起的内容全程可见（含在途回合），与「系统自动抽取防剧透」严格区分。
   */
  /** 挂起日常的多元附加信息：与真正注入的内容一一对应，绝不偷偷追加。 */
  function armedDailyExtraHtml(armedDaily) {
    const parts = [];
    const items = Array.isArray(armedDaily.items) ? armedDaily.items.filter(Boolean) : [];
    if (items.length > 1) {
      parts.push(items.map((i) => `${i.trackIcon || i.moduleIcon || '•'} ${escapeHtml(i.trackName || i.moduleName || '')}`).join(' · '));
    }
    if (armedDaily.contrast?.title) parts.push(`⚡ 错频·${escapeHtml(armedDaily.contrast.title)}`);
    if (armedDaily.subtraction?.label) parts.push(`✂️ 减法·${escapeHtml(armedDaily.subtraction.label)}`);
    if (armedDaily.foreshadow?.id) parts.push(`🔮 伏笔 ${escapeHtml(armedDaily.foreshadow.id)}`);
    if (armedDaily.activeForeshadowing) parts.push(`⏳ 伏笔倒计时 ${Number(armedDaily.activeForeshadowing.turnsLeft) || 0} 轮`);
    return parts.length ? `<div class="fd-armed-preview-lens">${parts.join(' · ')}</div>` : '';
  }

  /**
   * 多模块齐交火的逐条清单：挂起卡与「本轮生效」共用。
   * 同时兼容决策条目（trackIcon / trackName）与报告摘要（icon / name）。
   */
  function dailyItemsListHtml(items, { compact = false } = {}) {
    const list = Array.isArray(items) ? items.filter((i) => i && (i.text || i.title)) : [];
    if (list.length <= 1) return '';
    return `<div class="fd-daily-items">${list.map((i) => `
      <div class="fd-daily-item">
        <span class="fd-daily-item-tag">${escapeHtml(i.trackIcon || i.icon || '•')} ${escapeHtml(i.trackName || i.name || '')}</span>
        <span class="fd-daily-item-text">${escapeHtml(compact ? (i.title || i.text || '') : (i.text || i.title || ''))}</span>
      </div>`).join('')}</div>`;
  }

  function buildArmedPreviewHtml({ armedDaily, armedInfo, armedEventInfo, inFlight }) {
    if (!armedDaily && !armedInfo && !armedEventInfo) return '';
    const busyNote = inFlight
      ? '<div class="fd-armed-preview-busy">⏳ 本轮演算中 · 已使用挂起；此处改动只影响下一轮</div>'
      : '';

    const dailyCard = armedDaily
      ? `
        <div class="fd-armed-preview" data-fd-armed-kind="daily">
          <div class="fd-armed-preview-head">
            <span class="fd-armed-preview-title">🎴 下轮日常 · <strong>${escapeHtml(armedDaily.title || '已挂起')}${Array.isArray(armedDaily.items) && armedDaily.items.length > 1 ? ` +${armedDaily.items.length - 1}` : ''}</strong></span>
            <span class="fd-armed-preview-tag">${escapeHtml(armedDaily.moduleIcon || '🃏')} ${escapeHtml(armedDaily.moduleName || '')}${armedDaily.intensity ? ` · ${escapeHtml(armedDaily.intensity)}` : ''}</span>
            <span class="fd-armed-preview-actions">
              <button type="button" class="fd-btn fd-mini-chip" id="fd_preview_daily_reroll">🔄 重抽</button>
              <button type="button" class="fd-btn fd-mini-chip fd-btn-ghost" id="fd_preview_daily_cancel">✕ 取消</button>
            </span>
          </div>
          <div class="fd-armed-preview-cue">${escapeHtml(armedDaily.cue || '')}</div>
          ${dailyItemsListHtml(armedDaily.items)}
          ${armedDailyExtraHtml(armedDaily)}
          ${armedDaily.lens?.name ? `<div class="fd-armed-preview-lens">🎯 副透镜 · ${escapeHtml(armedDaily.lens.name)}${armedDaily.lens.guide ? `：${escapeHtml(armedDaily.lens.guide)}` : ''}</div>` : ''}
        </div>`
      : '';

    const diceCard = armedInfo
      ? `
        <div class="fd-armed-preview" data-fd-armed-kind="dice">
          <div class="fd-armed-preview-head">
            <span class="fd-armed-preview-title">🎲 下轮玩家行动骰 · <strong style="color:${escapeHtml(armedInfo.tierColor || 'inherit')};">${armedInfo.stealth ? '暗骰' : `${armedInfo.roll} ${escapeHtml(armedInfo.tierShort || '')}`}</strong></span>
            <span class="fd-armed-preview-tag">${escapeHtml(armedInfo.scaleIcon || '🎲')} ${escapeHtml(armedInfo.scaleName || '')}${armedInfo.stealth ? '' : ` · ${escapeHtml(armedInfo.tierLabel || '')}`}</span>
            <span class="fd-armed-preview-actions">
              <button type="button" class="fd-btn fd-mini-chip" id="fd_preview_dice_reroll">🔄 重掷</button>
              <button type="button" class="fd-btn fd-mini-chip fd-btn-ghost" id="fd_preview_dice_cancel">✕ 取消</button>
            </span>
          </div>
          <div class="fd-armed-preview-cue">${armedInfo.stealth
            ? '🙈 暗骰：点数与 Cue 在落地后揭晓（明暗只影响展示，不影响判定）'
            : escapeHtml(armedInfo.directive || '当前刻度暂无额外 Cue，按档位自然演出。')}</div>
          ${armedInfo.stealth ? '' : `<div class="fd-armed-preview-lens">🎯 ${escapeHtml(armedInfo.tierLabel || '')}${armedInfo.intent ? ` · 意图「${escapeHtml(armedInfo.intent)}」` : ''} · 切换刻度盘时此处实时同步</div>`}
        </div>`
      : '';

    const eventCard = armedEventInfo
      ? `
        <div class="fd-armed-preview" data-fd-armed-kind="event-dice">
          <div class="fd-armed-preview-head">
            <span class="fd-armed-preview-title">🌍 下轮客观事件骰 · <strong style="color:${escapeHtml(armedEventInfo.tierColor || 'inherit')};">${armedEventInfo.stealth ? '暗骰' : `${armedEventInfo.roll} ${escapeHtml(armedEventInfo.tierShort || '')}`}</strong></span>
            <span class="fd-armed-preview-tag">🌍 万象通用·客观事件${armedEventInfo.stealth ? '' : ` · ${escapeHtml(armedEventInfo.tierLabel || '')}`}</span>
            <span class="fd-armed-preview-actions">
              <button type="button" class="fd-btn fd-mini-chip" id="fd_preview_event_dice_reroll">🔄 重掷</button>
              <button type="button" class="fd-btn fd-mini-chip fd-btn-ghost" id="fd_preview_event_dice_cancel">✕ 取消</button>
            </span>
          </div>
          <div class="fd-armed-preview-cue">${armedEventInfo.stealth
            ? '🙈 暗骰：点数与 Cue 在落地后揭晓（明暗只影响展示，不影响判定）'
            : escapeHtml(armedEventInfo.directive || '当前档位暂无额外 Cue，按局势自然演出。')}</div>
        </div>`
      : '';

    return `<div class="fd-armed-zone" id="fd_armed_zone">${busyNote}${dailyCard}${diceCard}${eventCard}</div>`;
  }

  function buildNoticesHtml({ globalSettings, drift }) {
    const notices = [];
    // 删楼/分支回溯提示永远置顶，且与当前 Tab 无关。
    if (drift?.drifted) {
      notices.push(`
        <div class="fd-notice fd-notice-warn" data-fd-notice="drift">
          <span class="fd-notice-text">${t('l1.notice.drift', { act: drift.targetCursor?.actIndex || 1, node: (drift.targetCursor?.nodeIndex || 0) + 1 })}</span>
          <span class="fd-notice-actions">
            <button type="button" class="fd-btn fd-mini-chip fd-btn-primary" id="fd_arc_drift_rollback">${t('l1.notice.driftRollback')}</button>
            <button type="button" class="fd-btn fd-mini-chip" id="fd_arc_drift_dismiss">${t('l1.notice.driftDismiss')}</button>
          </span>
        </div>`);
    }
    if (globalSettings.firstHintDismissed === false) {
      notices.push(`
        <div class="fd-notice fd-notice-muted fd-onboard-card" data-fd-notice="hint">
          <div class="fd-onboard-head">
            <span class="fd-onboard-title">🚀 3 步上手</span>
            <button type="button" class="fd-btn fd-mini-chip fd-onboard-btn" id="fd_onboard_ok">${t('l1.notice.gotIt')}</button>
          </div>
          <ol class="fd-onboard-steps">
            <li><strong>直接发消息</strong>：默认随机盲盒触发，回复落地后再揭晓本轮彩蛋。</li>
            <li><strong>想提前定调</strong>：点顶栏卡片或骰子旁的 <code>🔄</code> 随时手抽下轮，不满意重抽或点 <code>✕</code> 取消。</li>
            <li><strong>跑长线剧本</strong>：切到「故事链」自选轮数与节点数开拍（零 API Key 机械词库也能直接跑）。</li>
          </ol>
          <div class="fd-onboard-foot">${t('l1.notice.firstHint')}</div>
        </div>`);
    }
    return notices.join('');
  }

  function buildTabsHtml(engineActivity) {
    return `<nav class="fd-l1-tabs">${L1_TABS.map((tab) => `
      <button type="button" class="fd-l1-tab${activeTab === tab.id ? ' fd-active' : ''}" data-fd-tab="${tab.id}">
        ${tab.icon} ${t(tab.labelKey)}${engineActivity[tab.id] ? '<span class="fd-l1-tab-dot"></span>' : ''}
      </button>`).join('')}</nav>`;
  }

  // ---------- Tab 1：氛围 ----------

  function buildVibeTab({
    globalSettings,
    chatState,
    presetsHtml,
    cellsHtml,
    staged,
    report,
    inFlight,
    decisionAvailable,
    armedDaily,
  }) {
    const dailyOn = chatState.dailyEnabled !== false;
    const subs = globalSettings.dailySubModules || {};
    const lockOn = globalSettings.moduleLockEnabled !== false;
    const lockedCount = Array.isArray(globalSettings.lockedModuleIds) ? globalSettings.lockedModuleIds.length : 0;
    const strengthSeg = renderSegmented({
      name: 'strength',
      value: globalSettings.directiveStrength || 'standard',
      attrName: 'data-fd-strength',
      size: 'sm',
      options: [
        { value: 'gentle', label: '柔' },
        { value: 'standard', label: '标' },
        { value: 'strong', label: '强' },
      ],
    });
    const selectorSeg = decisionAvailable ? renderSegmented({
      name: 'selector',
      value: globalSettings.dailySelectorMode === 'decision' ? 'decision' : 'random',
      attrName: 'data-fd-selector',
      size: 'sm',
      options: [{ value: 'random', label: '🎲 随机' }, { value: 'decision', label: '🧠 智选' }],
    }) : '';
    const surpriseSeg = globalSettings.dailySelectorMode === 'decision' && decisionAvailable ? renderSegmented({
      name: 'surprise',
      value: Number(globalSettings.decision?.temperature) || 0.85,
      attrName: 'data-fd-surprise',
      size: 'sm',
      options: [
        { value: 0.45, label: '稳健' },
        { value: 0.85, label: '平衡' },
        { value: 1.35, label: '大胆' },
      ],
    }) : '';

    const rates = resolveDailyModuleRates(globalSettings);
    const triggerRate = Math.max(0, Math.min(100, Math.round(Number(globalSettings.triggerRate ?? 70))));
    const allTracksOff = DAILY_TRACKS.every((track) => subs[track.key] === false);
    // 每张卡完全自包含：独立 Toggle + 内嵌 step=1 滑块 + 可编辑数字框（无共享底部调参栏）。
    const trackCardsHtml = DAILY_TRACKS.map((track) => {
      const on = subs[track.key] !== false;
      const value = Math.round((Number(rates[track.key]) || 0) * 100);
      return `<div class="fd-engine-card${on ? ' fd-on' : ''}${on ? '' : ' fd-off'}" data-fd-subengine="${track.key}">
        <div class="fd-engine-card-head">
          <span class="fd-engine-card-name">${track.icon} ${track.name}</span>
          <label class="fd-switch" title="${on ? '关闭该模块' : '开启该模块'}">
            <input type="checkbox" id="fd_daily_sub_${track.key}" data-fd-engine-toggle="${track.key}" ${on ? 'checked' : ''}>
            <span class="fd-switch-track" aria-hidden="true"></span>
          </label>
        </div>
        <div class="fd-engine-card-sub">${track.sub}</div>
        <div class="fd-engine-card-slider">
          <input type="range" class="fd-slider" min="0" max="100" step="1" value="${value}" data-fd-engine-range="${track.key}" ${on ? '' : 'disabled'} aria-label="${track.name} ${track.rateLabel}">
          <input type="number" class="fd-input fd-engine-num" min="0" max="100" step="1" value="${value}" data-fd-engine-num="${track.key}" ${on ? '' : 'disabled'} aria-label="${track.name} ${track.rateLabel}">
          <span class="fd-engine-unit">%</span>
        </div>
      </div>`;
    }).join('');

    return `
      <div class="fd-tab-pane" data-fd-pane="vibe">
        <div class="fd-tab-title-row fd-daily-title-row">
          <span class="fd-tab-title">🎭 日常微导演</span>
          <div class="fd-daily-head-actions">
            <button type="button" class="fd-lock-pill${lockOn ? ' fd-on' : ''}" data-fd-lock-toggle="1" title="题材安全锁：锁住的题材在运行时权重视为 0，但绝不改动你设的 ×1/×2/×3">${lockOn ? `🔒 题材锁 (${lockedCount})` : '🔓 题材锁'}</button>
            <button type="button" class="fd-lock-gear" data-fd-lock-config="1" title="自定义锁单" aria-label="自定义锁单">⚙</button>
            <button type="button" class="fd-btn fd-mini-chip${chatState.skipNextTurn ? ' fd-btn-warn' : ''}" id="fd_btn_skip_next">⏭️ ${chatState.skipNextTurn ? '已跳过' : '跳过下轮'}</button>
            <button type="button" class="fd-btn fd-mini-chip fd-daily-toggle-pill${dailyOn ? ' fd-btn-primary fd-on' : ''}" id="fd_btn_daily_toggle" aria-pressed="${dailyOn ? 'true' : 'false'}" title="日常微导演独立开关（与骰点、故事链互不误伤）"><span class="fd-daily-toggle-dot"></span>${dailyOn ? '开' : '关'}</button>
          </div>
        </div>
        ${lockOn && lockedCount ? `<div class="fd-muted-note" id="fd_lock_note">🔒 题材锁已开启（${lockedCount} 个题材）：被锁题材灰显，运行时权重视为 0，原权重保留。</div>` : ''}

        ${presetsHtml ? `<div class="fd-presets-row" id="fd_presets_row">${presetsHtml}</div>` : ''}

        <div class="fd-engine-section">
          <div class="fd-engine-section-title">日常玩法模块</div>
          <div class="fd-trigger-control" id="fd_trigger_control">
            <div class="fd-trigger-head">
              <span class="fd-trigger-title">🎯 日常插话概率（总阀）</span>
              <span class="fd-trigger-desc">每轮触发日常模块的总概率</span>
            </div>
            ${decisionAvailable && globalSettings.decisionControlsTrigger !== false
              ? '<div class="fd-trigger-note">🧠 决策接管中 · 仅作离线兜底</div>'
              : ''}
            <div class="fd-trigger-row">
              <input type="range" class="fd-slider" id="fd_trigger_rate" min="0" max="100" step="1" value="${triggerRate}" style="--fd-fill:${triggerRate}%" aria-label="日常插话概率">
              <input type="number" class="fd-input fd-trigger-num" id="fd_trigger_rate_num" min="0" max="100" step="1" value="${triggerRate}" aria-label="日常插话概率">
              <span class="fd-trigger-unit">%</span>
            </div>
          </div>
          <div class="fd-engine-grid">${trackCardsHtml}</div>
        </div>
        <div class="fd-engine-empty" id="fd_daily_all_off" ${allTracksOff ? '' : 'hidden'}>⚠️ 日常模块已全部关闭 <button type="button" class="fd-btn fd-mini-chip" id="fd_daily_restore_recommended">恢复默认</button></div>

        ${cellsHtml}

        ${armedDaily ? `
        <div class="fd-armed-card${inFlight ? ' fd-armed-card-busy' : ''}">
          <div class="fd-armed-card-head">
            <span>${inFlight ? '⏳ 命运演算中 · 使用已挂起' : '🎴 下轮已挂起日常'}</span>
            <span class="fd-armed-card-tier" style="color:var(--fd-accent);">${escapeHtml(armedDaily.moduleIcon || '🃏')} ${escapeHtml(armedDaily.moduleName || '')}${Array.isArray(armedDaily.items) && armedDaily.items.length > 1 ? ` +${armedDaily.items.length - 1}` : ''}</span>
          </div>
          <div class="fd-armed-card-cue"><strong>${escapeHtml(armedDaily.title || '')}</strong></div>
          ${dailyItemsListHtml(armedDaily.items)}
          ${armedDailyExtraHtml(armedDaily)}
          ${armedDaily.lens?.name ? `<div class="fd-muted-note">🎯 ${t('l1.daily.lens', { name: escapeHtml(armedDaily.lens.name) })}</div>` : ''}
          <div class="fd-armed-card-cue">${escapeHtml(armedDaily.cue || '')}</div>
          ${inFlight ? '' : `<div class="fd-armed-card-actions">
            <button type="button" class="fd-btn fd-mini-chip" id="fd_armed_daily_reroll">${t('l1.dice.reroll')}</button>
            <button type="button" class="fd-btn fd-mini-chip fd-btn-ghost" id="fd_armed_daily_cancel">${t('l1.dice.clear')}</button>
          </div>`}
        </div>` : ''}

        <div class="fd-section-card">
          <div class="fd-section-title">🃏 ${t('l1.daily.committed')}</div>
          ${inFlight ? `<div class="fd-muted-note">⏳ ${t('l1.daily.inFlight')}</div>` : ''}
          ${!report || report.status === 'never'
            ? `<div class="fd-muted-note">${t('l1.report.none')}</div>`
            : report.rawCue
              ? `<div class="fd-report-raw">${escapeHtml(report.rawCue)}</div>
                 ${report.singleLens?.name ? `<div class="fd-muted-note">🎯 ${t('l1.daily.lens', { name: escapeHtml(report.singleLens.name) })}</div>` : ''}`
              : `<div class="fd-muted-note">${report.dailyDecisionMeta?.silence ? t('l1.daily.committedSilence') : t('l1.daily.committedEmpty')}</div>`}
        </div>

        <div class="fd-section-card">
          <div class="fd-section-title">🃏 ${t('l1.daily.staged')}</div>
          ${staged ? `
            <div class="fd-row">
              <span class="fd-muted-note">已挂起一张卡（内容保密，发送后揭晓）</span>
              <div style="display:flex;gap:3px;flex-wrap:wrap;justify-content:flex-end;">
                <button type="button" class="fd-btn fd-mini-chip" id="fd_btn_stage_draw">${t('l1.daily.swap')}</button>
                <button type="button" class="fd-btn fd-mini-chip" id="fd_btn_staged_discard">${t('l1.daily.discard')}</button>
              </div>
            </div>
          ` : `
            <div class="fd-muted-note">${t('l1.daily.stagedEmpty')}</div>
          `}
        </div>

        <div class="fd-daily-quick-actions">
          <button type="button" class="fd-btn fd-mini-chip fd-btn-primary" id="fd_btn_arm_daily">🎴 手抽下轮试试</button>
          <button type="button" class="fd-link-btn" id="fd_open_rules">⚙️ 调概率与规则 →</button>
        </div>

        <div class="fd-section-card fd-quick-bar">
          ${renderSettingRow({ title: t('l1.daily.strength'), controlHtml: strengthSeg })}
          ${decisionAvailable ? renderSettingRow({ title: t('l1.daily.selector'), controlHtml: selectorSeg }) : ''}
          ${renderSettingRow({
            title: 'Swipe 联动重抽',
            controlHtml: `<button type="button" class="fd-btn fd-mini-chip${globalSettings.swipePolicy === 'reroll' ? ' fd-btn-primary' : ''}" id="fd_reroll_on_swipe">${globalSettings.swipePolicy === 'reroll' ? '🔄 开' : '🔄 关'}</button>`,
          })}
          ${surpriseSeg ? renderSettingRow({
            title: t('l1.daily.surprise'),
            controlHtml: `${surpriseSeg}<label style="display:inline-flex;align-items:center;gap:3px;cursor:pointer;font-size:10.5px;"><input type="checkbox" id="fd_smart_silence" ${globalSettings.decision?.smartSilence !== false ? 'checked' : ''}> ${t('l1.daily.smartSilence')}</label>`,
          }) : ''}
        </div>
      </div>
    `;
  }

  // ---------- Tab 2：故事链 ----------

  /** 起链节点数：'auto' 或 1..20 的整数；非法输入一律安全回落自动。 */
  /** 起链草稿复位：成功后或用户点「清空」时调用；关闭面板本身不清空（重开自动恢复）。 */
  function resetLauncherDraft() {
    launcherPitch = '';
    launcherTurns = '12';
    launcherCustomTurns = 12;
    launcherBeatCount = null;
    launcherCustomBeat = 6;
  }

  function normalizeBeatChoice(value) {
    if (value === 'auto' || value == null || value === '') return 'auto';
    const n = Math.floor(Number(value));
    return Number.isFinite(n) && n >= 1 ? Math.min(20, n) : 'auto';
  }

  /** 节点数控件当前真正代表的值（自定义时读输入框）。 */
  function launcherBeatValue() {
    if (launcherBeatCount === 'custom') return normalizeBeatChoice(launcherCustomBeat);
    return normalizeBeatChoice(launcherBeatCount);
  }

  /** 当前 4 档节奏中真正命中的一档；任何非预设组合都归入「自定义」。 */
  function currentLauncherPacing() {
    if (launcherTurns === 'custom' || launcherBeatCount === 'custom') return 'custom';
    const key = `${launcherTurns}:${launcherBeatCount}`;
    if (key === '6:3') return 'short';
    if (key === '12:4') return 'medium';
    if (key === '30:6') return 'long';
    return 'custom';
  }

  /** 当前「篇幅」选择对应的计划轮数（0 = ∞ 连载）。 */
  function launcherPlannedTurns() {
    const raw = launcherTurns === 'custom' ? String(launcherCustomTurns ?? '').trim() : String(launcherTurns);
    return raw === '' ? 0 : Math.max(0, Math.floor(Number(raw) || 0));
  }

  /** 起链摘要用：严格复用运行时的同一套节数解析，保证所见即所得。 */
  function resolveLauncherNodeCount(plannedTurns) {
    return resolveActNodeCount(Math.max(0, Number(plannedTurns) || 0), 0, launcherBeatValue());
  }

  function buildArcTab({ globalSettings, chatState, runtimeData, drift }) {
    const arc = chatState.activeArc;
    const creatingArc = getEphemeralState('arcCreationStatus')?.active;
    const decisionAvailable = isDecisionAvailable(globalSettings);
    const writerApi = globalSettings.writerApi || {};
    const hasWriterChannel = Boolean(
      writerApi.mode && writerApi.mode !== 'mechanical' &&
      (writerApi.mode === 'st_profile' || writerApi.endpoint),
    );

    if (creatingArc) {
      const creation = getEphemeralState('arcCreationStatus') || {};
      const elapsed = Math.max(0, Math.floor((Date.now() - (creation.startedAt || Date.now())) / 1000));
      return `
        <div class="fd-tab-pane" data-fd-pane="arc">
          <div class="fd-section-card">
            <div class="fd-section-title">📖 故事链</div>
            <div class="fd-arc-strip"><span class="fd-arc-strip-text">${escapeHtml(creation.phaseText || '🤖 AI 构思中')}（<span class="fd-num">${elapsed}s</span>）</span></div>
            <div class="fd-tab-hint">正在读上下文、诊断场景并挑选骨架与模块，请稍候…</div>
          </div>
        </div>`;
    }

    if (arc) {
      const actNodes = arc.nodes?.length || 1;
      const node = arc.nodes?.[arc.currentNodeIndex] || arc.nodes?.[0];
      const idx = Math.min((arc.currentNodeIndex || 0) + 1, actNodes);
      const plannedText = arc.plannedTurns > 0 ? `${arc.plannedTurns}轮` : '∞';
      const engBadge = arc.decisionFast ? '🧠 决策' : arc.engineType === 'ai' ? '🤖 AI' : '⚙️ 机械';
      const vectorText = (node?.eventVectors || []).map((v) => v.text).join(' ＋ ');
      const goalText = node?.situationGoal || vectorText || '局势推进';
      const judgeText = node?.lastJudge
        ? `${node.lastJudge.decision === 'STAY' ? '留1轮' : node.lastJudge.decision === 'WRAP' ? '收尾' : '推进'}：${node.lastJudge.reason || ''}`
        : '';
      const bgText = arc.bgStatus === 'judging'
        ? '⏳ 裁判中…'
        : arc.bgStatus === 'rolling_act'
          ? `⏳ ${arc.bgStatusText || '续编下一幕…'}`
          : arc.bgStatus === 'rerolling_node'
            ? '⏳ 即时重roll中…'
            : '';
      const canSwitchEngine = Boolean(decisionAvailable || hasWriterChannel);
      const engineSeg = renderSegmented({
        name: 'arc-engine',
        value: globalSettings.arcEngineMode || 'dual_core',
        attrName: 'data-fd-arc-engine',
        size: 'sm',
        options: [
          { value: 'dual_core', label: '⚡ 双核', disabled: !decisionAvailable && !hasWriterChannel },
          { value: 'decision_fast', label: '🧠 决策', disabled: !decisionAvailable },
          { value: 'llm_only', label: '🤖 LLM', disabled: !hasWriterChannel },
          { value: 'mechanical', label: '⚙️ 机械' },
        ],
      });
      const dailySeg = renderSegmented({
        name: 'arc-daily',
        value: chatState.arcDailyMode || 'coexist_full',
        attrName: 'data-fd-arc-daily',
        size: 'sm',
        options: [
          { value: 'coexist_full', label: t('l1.arc.dailyFull') },
          { value: 'coexist_l1', label: t('l1.arc.dailyL1') },
          { value: 'arc_only', label: t('l1.arc.dailyMute') },
        ],
      });
      const foreshadowActive = chatState.activeForeshadowing;
      const seedsLine = foreshadowActive
        ? `<div class="fd-tab-hint">⏳ 分支伏笔 ${escapeHtml(foreshadowActive.id)} · ${Number(foreshadowActive.turnsLeft) || 0} 轮后到期</div>`
        : '';
      const arcName = arc.arcMode === 'custom_pure'
        ? '纯净主题'
        : ((runtimeData?.storyArcVectors?.modules || []).find((m) => m.id === arc.mainModule)?.name
          || arc.skeletonName || arc.actTitle || arc.arcTitle || '未命名局势');
      const arcDot = arc.isFadingOut || arc.completed ? 'fd-dot-warn' : arc.paused ? 'fd-dot-muted' : 'fd-dot-ok';
      // 节内子态完全由纯函数实时算出：这里只读，绝不写任何标记。
      const rhythm = resolveArcTurnState(arc);
      const budget = rhythm.budgetTurns || resolveNodeBudget(node);
      const turnLabel = `${Math.min(budget, (rhythm.turnsSpent || 0) + 1)}/${budget} 轮`;
      const serialBadge = arc.serialMode ? '<span class="fd-status-pill fd-pill-muted">连载</span>' : '';
      const subStateChip = `<span class="fd-arc-substate" data-state="${rhythm.subState}">${SUB_STATE_ICONS[rhythm.subState] || ''} ${SUB_STATE_LABELS[rhythm.subState] || '推进'}${rhythm.subState === 'escalate' ? ` · ${escapeHtml(rhythm.escalateTactic)}` : ''}</span>`;
      const lockChip = rhythm.onionLocked
        ? '<span class="fd-arc-lock" title="剥洋葱锁：核心悬念不提前清零，只顺势露出更深一层">🧅 悬念保活</span>'
        : '<span class="fd-arc-lock" data-state="open" title="本节收尾：正面回收核心悬念">🔓 本节收尾</span>';
      const gravityLine = arc.arcGravity
        ? (globalSettings.arcFogCapsule && arc.arcMode !== 'custom_pure'
          ? `<details class="fd-expert-fold"><summary class="fd-tab-hint">🧲 主轴已折叠（迷雾模式）</summary><div class="fd-tab-hint">${escapeHtml(arc.arcGravity)}</div></details>`
          : `<div class="fd-arc-gravity" title="全幕长线主轴：始终最高锚点">🧲 主轴：${escapeHtml(arc.arcGravity)}</div>`)
        : '';
      const beats = (arc.nodes || []).map((n, i) => {
        const beatState = i < (arc.currentNodeIndex || 0) || n.status === 'done'
          ? 'done'
          : i === (arc.currentNodeIndex || 0) ? 'current' : 'upcoming';
        return `<span class="fd-arc-beat" data-state="${beatState}" title="第 ${i + 1} 节 · ${escapeHtml(n.stage || '推进')}"></span>`;
      }).join('');

      return `
        <div class="fd-tab-pane" data-fd-pane="arc">
          <div class="fd-arc-card">
            ${arc.needsReweave ? `
              <div class="fd-notice fd-notice-warn">
                <span class="fd-notice-text">已跨幕回退，建议重构本幕以对齐当前剧情</span>
                <span class="fd-notice-actions">
                  <button type="button" class="fd-btn fd-mini-chip fd-btn-primary" id="fd_arc_needs_reweave">立即重构本幕</button>
                </span>
              </div>` : ''}
            <div class="fd-arc-headline">
              <span class="fd-arc-headline-title"><span class="fd-arc-dot ${arcDot}"></span>第${arc.actIndex || 1}幕 · ${escapeHtml(arcName)} ${serialBadge}</span>
              <span class="fd-arc-headline-meta">${idx}/${actNodes} 节 · 本节 ${turnLabel}</span>
            </div>
            <div class="fd-arc-beats" style="gap:${actNodes > 10 ? 1 : 3}px;">${beats}</div>
            <div class="fd-arc-progress-meta">
              <span>${escapeHtml(node?.stage || '推进')}</span>
              <span>${arc.totalTurnsSpent || 0}/${plannedText} · ${engBadge}${arc.paused ? ' · 已暂停' : ''}${arc.isFadingOut ? ' · 收束中' : ''}</span>
            </div>
            <div class="fd-arc-chip-row">${subStateChip}${lockChip}</div>
            ${gravityLine}
            ${globalSettings.arcFogCapsule
              ? `<details class="fd-expert-fold"><summary class="fd-tab-hint">🎯 目标已折叠（迷雾模式）</summary><div class="fd-tab-hint">${escapeHtml(goalText)}</div></details>`
              : `<div class="fd-tab-hint" title="${escapeHtml(`${goalText}｜${arc.selectionReason || ''}`)}">目标：${escapeHtml(goalText)}</div>`}
            ${judgeText ? `<div class="fd-tab-hint">⚖️ ${escapeHtml(judgeText)}</div>` : ''}
            ${bgText ? `<div class="fd-tab-hint">${escapeHtml(bgText)}</div>` : ''}
            ${chatState.arcCooldownRemaining > 0 ? `<div class="fd-tab-hint">⏸️ 幕间休整中（还剩 ${chatState.arcCooldownRemaining} 轮）· 点「换新幕」可立即续幕</div>` : ''}
            ${seedsLine}

            <div class="fd-arc-main-actions fd-arc-actions-3">
              <button type="button" class="fd-btn fd-action-btn" id="fd_arc_extend" title="本节多演 1 轮：立刻刷新轮数与子态">+1 轮</button>
              <button type="button" class="fd-btn fd-action-btn fd-btn-primary" id="fd_arc_next">⏭️ 下一节</button>
              <button type="button" class="fd-btn fd-action-btn" id="fd_arc_review">📜 剧本大纲</button>
            </div>

            <div class="fd-arc-secondary-actions">
              <button type="button" class="fd-link-btn${arc.paused ? ' fd-btn-warn' : ''}" id="fd_arc_pause">${arc.paused ? '▶️ 恢复' : '⏸ 暂停'}</button>
              <span class="fd-dot-sep">·</span>
              <button type="button" class="fd-link-btn" id="fd_arc_reweave">🔄 换新幕</button>
              <span class="fd-dot-sep">·</span>
              <button type="button" class="fd-link-btn fd-link-danger" id="fd_arc_cancel_btn">✕ 结束</button>
            </div>

            ${cancelArcConfirm ? `
              <div class="fd-notice fd-notice-warn">
                <span class="fd-notice-text">${t('l1.arc.cancelConfirm')}</span>
                <span class="fd-notice-actions">
                  <button type="button" class="fd-btn fd-mini-chip fd-btn-warn" id="fd_arc_cancel_yes">${t('l1.arc.cancelYes')}</button>
                  <button type="button" class="fd-btn fd-mini-chip" id="fd_arc_cancel_no">${t('l1.arc.cancelNo')}</button>
                </span>
              </div>` : ''}
            ${reweaveConfirm ? `
              <div class="fd-notice fd-notice-warn">
                <span class="fd-notice-text">当前幕已有进度，换条新幕会丢弃未演完的节拍，确定继续？</span>
                <span class="fd-notice-actions">
                  <button type="button" class="fd-btn fd-mini-chip fd-btn-warn" id="fd_arc_reweave_yes">确定换幕</button>
                  <button type="button" class="fd-btn fd-mini-chip" id="fd_arc_reweave_no">再想想</button>
                </span>
              </div>` : ''}

            <details class="fd-expert-fold fd-arc-advanced">
              <summary>⚙️ 高级（链中日常 / 编剧引擎 / 模块）</summary>
              ${renderSettingRow({ title: t('l1.arc.dailyMode'), controlHtml: dailySeg })}
              ${canSwitchEngine ? renderSettingRow({ title: t('l1.arc.engine'), controlHtml: engineSeg }) : ''}
              <div class="fd-row" style="justify-content:flex-start;gap:4px;">
                <button type="button" class="fd-btn fd-mini-chip" id="fd_arc_fade">${t('l1.arc.fade')}</button>
              </div>
              ${arc.mainModule || arc.spiceModule || arc.spiceModuleId || arc.twistModifier?.name
                ? `<div class="fd-tab-hint">${[
                  arc.mainModule ? `主 ${escapeHtml(arc.mainModule)}` : '',
                  (arc.spiceModule || arc.spiceModuleId) ? `调 ${escapeHtml(arc.spiceModule || arc.spiceModuleId)}` : '',
                  arc.twistModifier?.name ? `突变 ${escapeHtml(arc.twistModifier.name)}` : '',
                ].filter(Boolean).join(' · ')}</div>` : ''}
              ${!decisionAvailable && !hasWriterChannel ? `
                <div class="fd-tab-hint fd-row" style="justify-content:flex-start;">
                  <span>${t('l1.arc.localOnly')}</span>
                  <button type="button" class="fd-btn fd-mini-chip" data-fd-open-writer="1">${t('l1.arc.configureAi')}</button>
                </div>` : ''}
            </details>
          </div>
        </div>`;
    }

    // 未开链：极简三行开拍卡片
    const ctxVal = launcherContextTurns ?? globalSettings.arcContextTurns ?? 20;
    const all28 = runtimeData?.storyArcVectors?.modules || [];
    const aiReady = Boolean(decisionAvailable || hasWriterChannel);
    // 首次打开：沿用上次记忆的节数；没有记忆时默认「中篇（12轮·4节）」。
    if (launcherBeatCount == null) {
      const saved = normalizeBeatChoice(globalSettings.arcBeatCount);
      if (saved === 'auto') {
        launcherTurns = '12';
        launcherBeatCount = '4';
      } else {
        launcherTurns = 'custom';
        launcherBeatCount = 'custom';
        launcherCustomBeat = saved;
      }
    }
    const pacingTier = currentLauncherPacing();
    const plannedTurns = launcherPlannedTurns();
    const nodeCount = resolveLauncherNodeCount(plannedTurns);
    const pacingSeg = renderSegmented({
      name: 'arc-pacing',
      value: pacingTier,
      attrName: 'data-fd-launch-pacing',
      size: 'sm',
      block: true,
      options: [
        { value: 'short', label: '短篇（6轮·3节）' },
        { value: 'medium', label: '中篇（12轮·4节）' },
        { value: 'long', label: '长篇（30轮·6节）' },
        { value: 'custom', label: '自定义' },
      ],
    });
    const spiceSeg = renderSegmented({
      name: 'arc-spice',
      value: globalSettings.arcSpiceMix || 'light',
      attrName: 'data-fd-spice',
      size: 'sm',
      options: [
        { value: 'off', label: '不掺杂' },
        { value: 'light', label: '轻度' },
        { value: 'bold', label: '大胆' },
      ],
    });
    const foreshadowActive = chatState.activeForeshadowing;
    const seedsLine = foreshadowActive
      ? `<div class="fd-tab-hint">⏳ 分支伏笔 ${escapeHtml(foreshadowActive.id)} · ${Number(foreshadowActive.turnsLeft) || 0} 轮后到期</div>`
      : '';
    // ---- 起链实时反馈 + 烈度偏好（折叠区） ----
    const domainContext = { ...resolveDomainContext(globalSettings, chatState), dailyEnabled: chatState?.dailyEnabled !== false };
    const intensityPref = resolveArcIntensityPreference(globalSettings.arcIntensityPreference, globalSettings, domainContext);
    const guidedModuleName = launcherModules
      .map((id) => all28.find((m) => m.id === id)?.name || id)
      .join(' + ');
    const modeHint = describeLauncherMode({
      pitch: launcherPitch,
      moduleCount: launcherModules.length,
      isPureSolo: domainContext.isPureSolo === true,
      intensityAligned: intensityPref.aligned,
      intensity: intensityPref.intensity,
      guidedModuleName,
    });
    const intensitySeg = renderSegmented({
      name: 'arc-intensity',
      value: globalSettings.arcIntensityPreference || 'auto',
      attrName: 'data-fd-intensity',
      size: 'sm',
      block: true,
      options: [
        { value: 'auto', label: '自动' },
        { value: 'light', label: '轻日常' },
        { value: 'tension', label: '情感张力' },
        { value: 'intense', label: '强冲突' },
      ],
    });

    return `
      <div class="fd-tab-pane" data-fd-pane="arc">
        <div class="fd-section-card fd-arc-launcher-card">
          <div class="fd-row" style="gap:4px;">
            <input type="text" class="fd-input" id="fd_arc_pitch" style="flex:1;min-width:0;" value="${escapeHtml(launcherPitch)}" placeholder="${t('l1.arc.pitch')}">
            <button type="button" class="fd-mode-badge" data-fd-open-writer="1" title="打开工作台 · 模型通道">${aiReady ? '✨ AI编剧' : '⚙️ 机械词库'}</button>
            <button type="button" class="fd-btn fd-mini-chip fd-btn-ghost" id="fd_arc_clear_draft" title="清空未提交的起链草稿">✕</button>
          </div>
          <div class="fd-tab-hint fd-arc-mode-hint" id="fd_arc_mode_hint">${escapeHtml(modeHint)}</div>
          <div class="fd-launch-label">节奏档位</div>
          ${pacingSeg}
          ${pacingTier === 'custom' ? `
            <div class="fd-row fd-launch-custom">
              <input type="number" min="0" class="fd-input" id="fd_arc_custom_turns" value="${escapeHtml(launcherCustomTurns)}" placeholder="12">
              <button type="button" class="fd-btn fd-mini-chip${String(launcherCustomTurns) === '0' ? ' fd-btn-primary' : ''}" id="fd_arc_custom_inf" title="不限总轮数：每幕仍是有限节数，幕间休整后自动续下一幕">∞ 季播连载</button>
              <span class="fd-muted-note">总轮数</span>
            </div>
            <div class="fd-row fd-launch-custom">
              <input type="number" min="1" max="20" class="fd-input" id="fd_arc_custom_beat" value="${escapeHtml(launcherCustomBeat === 'auto' ? '' : launcherCustomBeat)}" placeholder="自动">
              <span class="fd-muted-note">节数（留空自动 · 软护栏 1–20）</span>
            </div>` : ''}
          <div class="fd-tab-hint fd-num" id="fd_arc_pacing_summary">${plannedTurns > 0
            ? `共 ${nodeCount} 节 · 约 ${plannedTurns} 轮（平均 ${(plannedTurns / Math.max(1, nodeCount)).toFixed(1)} 轮/节）`
            : `∞ 季播连载（每幕 ${nodeCount} 节循环）· 幕间休整后自动续下一幕`}</div>
          <button type="button" class="fd-btn fd-btn-primary fd-w-full" id="fd_arc_start">${t('l1.arc.start')}</button>
          ${seedsLine}

          <details class="fd-expert-fold fd-arc-advanced" ${launcherDeepOpen ? 'open' : ''}>
            <summary class="fd-expert-link">自定义骨架 / 风格 ▾</summary>
            <div class="fd-setting-row">
              <div class="fd-setting-main"><div class="fd-setting-title">${t('l1.arc.contextTurns')}</div></div>
              <div class="fd-setting-control">
                ${[10, 20, 40].map((n) => `<button type="button" class="fd-btn fd-mini-chip${Number(ctxVal) === n ? ' fd-btn-primary' : ''}" data-fd-ctx-turns="${n}">${n} 层</button>`).join('')}
              </div>
            </div>
            ${renderSettingRow({ title: t('l1.arc.spice'), controlHtml: spiceSeg })}
            ${renderSettingRow({ title: '烈度偏好', desc: '自动 = 跟随日常模块软协同；手动选择则 100% 服从。', controlHtml: intensitySeg })}
            <div class="fd-row" style="justify-content:flex-start;margin-top:2px;">
              <label style="display:inline-flex;align-items:center;gap:3px;cursor:pointer;font-size:10.5px;">
                <input type="checkbox" id="fd_arc_twist_enabled" ${globalSettings.arcTwistEnabled !== false ? 'checked' : ''}> 🃏 启用拐点暗牌突变器
              </label>
            </div>
            <div class="fd-row" style="justify-content:flex-start;margin-top:4px;">
              <label style="display:inline-flex;align-items:center;gap:3px;cursor:pointer;font-size:10.5px;">
                <input type="checkbox" id="fd_arc_open_review" ${launcherOpenReview ? 'checked' : ''}> ${t('l1.arc.openReview')}
              </label>
            </div>
            <button type="button" class="fd-btn fd-mini-chip fd-btn-ghost" id="fd_arc_toggle_deep">${launcherDeepOpen ? '▴ 收起' : '▾ 展开'} ${t('l1.arc.deepModules', { count: all28.length })}（默认由 AI 场记自主精选）</button>
            ${launcherDeepOpen ? `
              <div style="display:flex;flex-wrap:wrap;gap:3px;max-height:110px;overflow-y:auto;margin-top:4px;">
                ${all28.map((m) => `<button type="button" class="fd-btn fd-mini-chip${launcherModules.includes(m.id) ? ' fd-btn-primary' : ''}" data-fd-pick-m="${m.id}">${escapeHtml(m.id)} ${escapeHtml(m.name)}</button>`).join('')}
              </div>` : ''}
          </details>
        </div>
      </div>`;
  }

  // ---------- Tab 3：命运骰 ----------

  function buildDiceTab({
    globalSettings,
    chatState,
    activeDiceVisibility,
    diceMode,
    diceModifier,
    diceIntent,
    diceScales,
    lastReport,
    inFlight,
    armedInfo,
    armedEventInfo,
  }) {
    const settings = getDiceSettings(globalSettings);
    const playerOn = settings.playerDiceEnabled !== false;
    const eventOn = settings.eventDiceEnabled === true;
    const diffMeta = (id) => DICE_DIFFICULTIES.find((d) => d.id === id) || DICE_DIFFICULTIES[1];
    const lastRoll = lastReport?.diceRoll;
    const lastStealth = lastReport?.diceVisibility === 'stealth';
    const lastEvent = lastReport?.eventDiceRoll;
    const lastEventStealth = lastReport?.eventDiceVisibility === 'stealth';

    const difficultySeg = (attr, value) => renderSegmented({
      name: attr,
      value,
      attrName: `data-fd-${attr}`,
      size: 'sm',
      block: true,
      options: DICE_DIFFICULTIES.map((d) => ({ value: d.id, label: `${d.icon}${d.label}` })),
    });

    const builtInFlavorIds = new Set(['daily', 'romance', 'edge_tease', 'nsfw_play', 'combat']);
    const diyFlavors = diceScales
      .filter((scale) => !builtInFlavorIds.has(scale.id))
      .map((scale) => ({ id: scale.id, label: scale.name, icon: scale.icon || '🎨' }));
    const flavorOptions = [...PLAYER_FLAVOR_OPTIONS, ...diyFlavors];
    const flavorChips = flavorOptions.map((flavor) => `<button type="button" class="fd-flavor-chip${settings.playerDiceFlavor === flavor.id ? ' fd-active' : ''}" data-fd-flavor="${escapeHtml(flavor.id)}">${escapeHtml(`${flavor.icon} ${flavor.label}`)}</button>`).join('');

    const heroFor = (track, value, stealth, tierShort, color) => `
      <div class="fd-dice-hero fd-dice-hero-sm" data-fd-dice-hero="${value != null ? 'visible' : 'idle'}"${track === 'event' ? ' data-fd-dice-hero-event="1"' : ''}>
        <div class="fd-muted-note">${track === 'event' ? '🌍 事件' : '🎲 玩家'} · ${inFlight ? '演算中' : '本轮'}</div>
        <div class="fd-dice-hero-num" style="color:${escapeHtml(color || 'inherit')};">${value == null ? '–' : (stealth ? '🙈' : value)}</div>
        <div class="fd-dice-hero-tier">${escapeHtml(stealth ? '盲掷' : (tierShort || '待判定'))}</div>
      </div>`;

    const playerArmedCard = armedInfo ? `
      <div class="fd-armed-card${inFlight ? ' fd-armed-card-busy' : ''}">
        <div class="fd-armed-card-head">
          <span>${inFlight ? '⏳ 演算中 · 使用已挂起' : '⏳ 玩家骰已挂起'}</span>
          <span class="fd-armed-card-num" style="color:${escapeHtml(armedInfo.tierColor)};">${armedInfo.stealth ? '🙈' : armedInfo.roll}</span>
        </div>
        <div class="fd-armed-card-tier" style="color:${escapeHtml(armedInfo.tierColor)};">${escapeHtml(armedInfo.scaleIcon)} ${escapeHtml(armedInfo.scaleName)} · ${armedInfo.stealth ? '暗骰（落地后揭晓）' : escapeHtml(armedInfo.tierLabel)}</div>
        ${armedInfo.stealth || !armedInfo.directive ? '' : `<div class="fd-armed-card-cue">${escapeHtml(armedInfo.directive)}</div>`}
        ${inFlight ? '' : `<div class="fd-armed-card-actions">
          <button type="button" class="fd-btn fd-mini-chip" id="fd_armed_reroll">${t('l1.dice.reroll')}</button>
          <button type="button" class="fd-btn fd-mini-chip fd-btn-ghost" id="fd_armed_cancel">${t('l1.dice.clear')}</button>
        </div>`}
      </div>` : '';

    const eventArmedCard = armedEventInfo ? `
      <div class="fd-armed-card${inFlight ? ' fd-armed-card-busy' : ''}">
        <div class="fd-armed-card-head">
          <span>${inFlight ? '⏳ 演算中 · 使用已挂起' : '⏳ 事件骰已挂起'}</span>
          <span class="fd-armed-card-num" style="color:${escapeHtml(armedEventInfo.tierColor)};">${armedEventInfo.stealth ? '🙈' : armedEventInfo.roll}</span>
        </div>
        <div class="fd-armed-card-tier" style="color:${escapeHtml(armedEventInfo.tierColor)};">🌍 万象通用·客观事件 · ${armedEventInfo.stealth ? '暗骰（落地后揭晓）' : escapeHtml(armedEventInfo.tierLabel)}</div>
        ${armedEventInfo.stealth || !armedEventInfo.directive ? '' : `<div class="fd-armed-card-cue">${escapeHtml(armedEventInfo.directive)}</div>`}
        ${inFlight ? '' : `<div class="fd-armed-card-actions">
          <button type="button" class="fd-btn fd-mini-chip" id="fd_event_armed_reroll">${t('l1.dice.reroll')}</button>
          <button type="button" class="fd-btn fd-mini-chip fd-btn-ghost" id="fd_event_armed_cancel">${t('l1.dice.clear')}</button>
        </div>`}
      </div>` : '';

    const manualRow = `
      <div class="fd-dice-manual-row">
        ${playerOn ? `<button type="button" class="fd-btn fd-mini-chip${armedInfo ? ' fd-btn-primary' : ''}" id="fd_btn_arm_dice">${armedInfo ? '🔄 重掷玩家骰' : '🎲 手掷玩家骰'}</button>` : ''}
        ${eventOn ? `<button type="button" class="fd-btn fd-mini-chip${armedEventInfo ? ' fd-btn-primary' : ''}" id="fd_btn_arm_event">${armedEventInfo ? '🔄 重掷事件骰' : '🌍 手掷事件骰'}</button>` : ''}
        <button type="button" class="fd-link-btn" id="fd_dice_advanced_toggle">🛠️ 优劣势/修正 ${diceAdvancedOpen ? '▴' : '▾'}</button>
      </div>`;

    const advancedDrawer = diceAdvancedOpen ? `
      <div class="fd-dice-advanced" id="fd_dice_advanced">
        ${playerOn && eventOn ? `<div class="fd-row fd-dice-advanced-row"><span class="fd-muted-note">目标轨</span>${renderSegmented({
          name: 'roll-target',
          value: diceRollTarget,
          attrName: 'data-fd-roll-target',
          size: 'sm',
          options: [{ value: 'player', label: '🎲 玩家' }, { value: 'event', label: '🌍 事件' }],
        })}</div>` : ''}
        <div class="fd-row fd-dice-advanced-row"><span class="fd-muted-note">优劣势</span>${renderSegmented({
          name: 'dice-mode',
          value: diceMode,
          attrName: 'data-fd-dice-mode',
          size: 'sm',
          options: [
            { value: 'dis', label: t('l1.dice.mode.dis') },
            { value: 'normal', label: t('l1.dice.mode.normal') },
            { value: 'adv', label: t('l1.dice.mode.adv') },
          ],
        })}</div>
        <div class="fd-row fd-dice-advanced-row"><span class="fd-muted-note">修正</span>
          <div class="fd-stepper">
            <button type="button" class="fd-btn fd-mini-chip fd-stepper-btn" data-fd-mod-delta="-1">−</button>
            <span class="fd-stepper-value fd-num" id="fd_dice_modifier_value">${diceModifier > 0 ? '+' : ''}${diceModifier}</span>
            <button type="button" class="fd-btn fd-mini-chip fd-stepper-btn" data-fd-mod-delta="1">＋</button>
          </div>
        </div>
        <div class="fd-row fd-dice-advanced-row"><span class="fd-muted-note">意图</span>
          <input type="text" class="fd-input" id="fd_dice_intent" value="${escapeHtml(diceIntent)}" placeholder="${t('l1.dice.intentPlaceholder')}" style="min-width:0;flex:1;">
        </div>
      </div>` : '';

    return `
      <div class="fd-tab-pane" data-fd-pane="dice">
        <div class="fd-tab-hint">🎲 ${t('l1.dice.independent')}</div>
        <div class="fd-dice-global-row">
          <button type="button" class="fd-btn fd-mini-chip${chatState.diceAutoEveryTurn ? ' fd-btn-primary' : ''}" id="fd_dice_auto_toggle">${chatState.diceAutoEveryTurn ? '[x] 每轮自动' : '[ ] 每轮自动'}</button>
          ${renderSegmented({
            name: 'dice-vis',
            value: activeDiceVisibility,
            attrName: 'data-fd-dice-vis',
            size: 'sm',
            options: [{ value: 'visible', label: t('l1.dice.visible') }, { value: 'stealth', label: t('l1.dice.stealth') }],
          })}
        </div>

        <div class="fd-dice-track-card" data-fd-dice-card="player">
          <div class="fd-dice-track-head">
            <span class="fd-dice-track-title">🎲 玩家行动骰</span>
            <span class="fd-dice-track-sub">判定你的言行成败</span>
            <button type="button" class="fd-btn fd-mini-chip${playerOn ? ' fd-btn-primary' : ''}" id="fd_player_dice_toggle">${playerOn ? '[x]' : '[ ]'}</button>
          </div>
          ${playerOn ? `
            <div class="fd-dice-track-row"><span class="fd-dice-track-label">难度</span>${difficultySeg('dice-difficulty', settings.playerDiceDifficulty)}</div>
            <div class="fd-dice-track-row fd-dice-flavor-row">
              <span class="fd-dice-track-label">风味</span>
              <div class="fd-dice-flavor-chips">${flavorChips}</div>
              <button type="button" class="fd-link-btn" id="fd_dice_diy" title="打开工作台命运刻度 DIY">🛠️ DIY →</button>
            </div>` : `<div class="fd-dice-track-off">[ ] 玩家行动骰 · 已关闭 <button type="button" class="fd-btn fd-mini-chip" id="fd_player_dice_enable">开启</button></div>`}
        </div>

        <div class="fd-dice-track-card" data-fd-dice-card="event">
          <div class="fd-dice-track-head">
            <span class="fd-dice-track-title">🌍 客观事件骰</span>
            <span class="fd-dice-track-sub">判定外界局势 · 恒定万象通用</span>
            <button type="button" class="fd-btn fd-mini-chip${eventOn ? ' fd-btn-primary' : ''}" id="fd_event_dice_toggle">${eventOn ? '[x]' : '[ ]'}</button>
          </div>
          ${eventOn
            ? `<div class="fd-dice-track-row"><span class="fd-dice-track-label">难度</span>${difficultySeg('event-difficulty', settings.eventDiceDifficulty)}</div>`
            : `<div class="fd-dice-track-off">[ ] 客观事件骰 · 已关闭 <button type="button" class="fd-btn fd-mini-chip" id="fd_event_dice_enable">开启</button></div>`}
        </div>

        <div class="fd-dice-summary" id="fd_dice_summary">当前：${playerOn ? `玩家${diffMeta(settings.playerDiceDifficulty).label}(${diffMeta(settings.playerDiceDifficulty).hint})` : '玩家骰关闭'}${eventOn ? ` · 外界${diffMeta(settings.eventDiceDifficulty).label}(${diffMeta(settings.eventDiceDifficulty).hint})` : ''}</div>

        ${playerArmedCard}
        ${eventArmedCard}
        <div class="fd-dice-hero-row">
          ${heroFor('player', lastRoll, lastStealth, lastReport?.diceTierShort || lastReport?.diceTier, lastReport?.diceTierColor)}
          ${eventOn || lastEvent != null ? heroFor('event', lastEvent, lastEventStealth, lastReport?.eventDiceTierShort || lastReport?.eventDiceTier, lastReport?.eventDiceTierColor) : ''}
        </div>

        ${manualRow}
        ${advancedDrawer}
      </div>
    `;
  }

  // ---------- 底部：上轮实况 ----------

  function buildFooterHtml({ report, lastDiceHtml, lastEventDiceHtml, decisionAvailable, decisionMeta, forceNext, inFlight }) {
    let reportIcon = '○';
    let reportText = t('l1.report.none');
    if (inFlight) {
      reportIcon = '⏳';
      const previous = report && report.status !== 'never'
        ? (report.status === 'injected'
          ? `上一轮：${report.summaryTitle || '已注入'}`
          : `上一轮：${report.dailyDecisionMeta?.silence ? t('l1.report.silence') : (report.reasonText || '未插话')}`)
        : '尚无上一轮结果';
      reportText = `命运演算中…（${previous}）`;
    } else if (report?.status === 'injected') {
      reportIcon = '●';
      const score = Number(decisionMeta?.score);
      reportText = `${t('l1.report.injected')}：🃏 ${report.summaryTitle || '日常卡'}（${report.charCount || 0}字）${Number.isFinite(score) ? ` · ${score.toFixed(2)}分` : ''}`;
    } else if (report && report.status !== 'never') {
      reportText = report.dailyDecisionMeta?.silence
        ? t('l1.report.silence')
        : `${t('l1.report.notInjected')}（${report.reasonText || report.status}）`;
    }

    const deliveryHtml = report?.status === 'injected'
      ? (report.deliveryCheck?.attached
        ? `<div class="fd-delivery-ok"><span>${t('l1.report.deliveryOk')}</span><button type="button" class="fd-btn fd-mini-chip" id="fd_toggle_tail">${showPayloadTail ? t('l1.report.payloadHide') : t('l1.report.payloadTail')}</button></div>`
        : `<div class="fd-delivery-warn">${t('l1.report.deliveryWarn')}</div>`)
      : '';

    const bias = Number(decisionMeta?.silenceBias ?? getGlobalSettings().decision?.silenceBias) || 0;
    const aggrHtml = decisionAvailable ? `
      <div class="fd-row" style="justify-content:flex-start;gap:6px;">
        <span class="fd-muted-note">${t('l1.report.aggr')}</span>
        ${renderSegmented({
          name: 'aggr',
          value: bias,
          attrName: 'data-fd-silence-bias',
          size: 'sm',
          options: [
            { value: -0.15, label: t('l1.report.aggr.eager') },
            { value: 0, label: t('l1.report.aggr.balanced') },
            { value: 0.15, label: t('l1.report.aggr.reserved') },
          ],
        })}
        <span class="fd-muted-note">${t('l1.report.aggrHint')}</span>
      </div>` : '';

    // 实际注入原文：新档优先 appendedTail（精确追加文本），旧档自动回退 rawCue。
    const injectedText = report?.deliveryCheck?.appendedTail || report?.rawCue || '';
    const injectedChars = Number(report?.deliveryCheck?.charCount) || injectedText.length;
    const injectedTokens = Number(report?.deliveryCheck?.estTokens) || Math.ceil(injectedText.length / 1.5);
    const injectedChannel = report?.deliveryCheck?.channel || 'cue';
    const injectedPosition = report?.deliveryCheck?.position || '';

    const detailHtml = showReportDetail ? `
      <div class="fd-report-detail">
        ${injectedText ? `
          <details class="fd-inject-inspect" ${showPayloadTail ? 'open' : ''}>
            <summary>查看实际发送给 AI 的注入原文（约 ${injectedTokens} tokens · ${injectedChars} 字）</summary>
            <div class="fd-inject-meta">
              <span>注入方式：${escapeHtml(injectedChannel)}</span>
              <span>位置：${escapeHtml(injectedPosition || '默认')}</span>
              <span>${injectedChars} 字</span>
              <span>≈ ${injectedTokens} tokens</span>
              <button type="button" class="fd-btn fd-mini-chip" id="fd_copy_injected">📋 复制实际注入原文</button>
            </div>
            <div class="fd-report-raw">${escapeHtml(injectedText)}</div>
          </details>
        ` : `<div class="fd-muted-note">${t('common.empty')}</div>`}
        ${deliveryHtml}
        ${dailyItemsListHtml(report?.dailyItems)}
        <div class="fd-row" style="justify-content:flex-start;">
          ${report?.status === 'injected' ? `<button type="button" class="fd-btn fd-mini-chip" id="fd_btn_swipe_reroll">${t('l1.report.swipe')}</button>` : ''}
          ${report?.diceRoll != null ? `<button type="button" class="fd-btn fd-mini-chip" id="fd_btn_reroll_last_dice">${t('l1.report.rerollDice')}</button>` : ''}
          <button type="button" class="fd-btn fd-mini-chip${forceNext ? ' fd-btn-primary' : ''}" id="fd_btn_force_next">${forceNext ? t('l1.report.forceNextActive') : t('l1.report.forceNext')}</button>
        </div>
        ${swipeTipText ? `<div class="fd-muted-note">${escapeHtml(swipeTipText)}</div>` : ''}
        ${aggrHtml}
        ${renderTrackAttribution(report)}
        ${renderDecisionXray(report?.decisionXray || decisionMeta, { open: xrayOpen })}
      </div>` : '';

    return `
      <div class="fd-report-line">
        <span class="fd-report-summary" title="${escapeHtml(reportText)}"><span class="${reportIcon === '●' ? 'fd-report-dot-on' : 'fd-report-dot-off'}">${reportIcon}</span>${escapeHtml(reportText)}</span>
        ${lastDiceHtml}
        ${lastEventDiceHtml}
        <button type="button" class="fd-btn fd-mini-chip" id="fd_toggle_report_detail">${showReportDetail ? '收起 ▴' : '展开 ▾'}</button>
      </div>
      ${detailHtml}
    `;
  }

  // ---------- 主渲染 ----------

  function render() {
    const el = ensureEl();
    if (!el || !isOpen) return;
    const focusState = captureFocusState();
    // innerHTML 替换会丢失滚动位置：先记录，同 Tab 重绘后精确还原。
    const bodyBefore = el.querySelector('.fd-l1-body');
    const scrollBefore = bodyBefore ? (bodyBefore.scrollTop || 0) : 0;

    const globalSettings = getGlobalSettings();
    const chatState = getChatState();
    const runtimeData = getRuntimeData();
    el.setAttribute('data-fd-theme', globalSettings.theme || 'native');

    // ---- 日常模块与占比 ----
    const blocks = chatState.blocks || {};
    const isLocked = (id) => isModuleLocked(globalSettings, id);
    const storedEntries = MODULE_ORDER.map((m) => ({
      mod: m,
      weight: blocks[m.id] === 'x3' ? 3 : blocks[m.id] === 'x2' ? 2 : blocks[m.id] === 'x1' ? 1 : 0,
    })).filter((x) => x.weight > 0);
    // 占比条 / 摘要只统计「真实生效」的题材；锁单内的原权重仍原样保留在 blocks 里。
    const activeEntries = storedEntries.filter((x) => !isLocked(x.mod.id));
    const totalWeight = activeEntries.reduce((sum, x) => sum + x.weight, 0);
    const isRandomMode = storedEntries.length === 0;

    const presets = [...(runtimeData?.diceAndPresets?.presets || [])];
    const presetsHtml = presets
      .map((p) => {
        const active = (p.id && chatState.activePresetId === p.id) || (p.isFullRandom && isRandomMode);
        const locked = isLocked(p.id);
        return `<button type="button" class="fd-preset-chip${active ? ' fd-active' : ''}${locked ? ' fd-lock-dim' : ''}" data-fd-preset="${escapeHtml(p.id || p.name)}" title="${locked ? '题材锁开启中：该预设涉及的题材已被锁定' : ''}">${escapeHtml(p.icon ? `${p.icon} ${p.name}` : p.name)}</button>`;
      })
      .join('');

    const ratioHtml = activeEntries.length > 0
      ? activeEntries.map(({ mod, weight }) => {
        const pct = Math.round((weight / totalWeight) * 100);
        return `<div class="fd-ratio-seg" style="width:${(weight / totalWeight) * 100}%;background:${mod.color};" title="${escapeHtml(mod.name)} ${pct}%"></div>`;
      }).join('')
      : `<div class="fd-ratio-seg" style="width:100%;background:var(--fd-border);opacity:0.45;" title="尚无启用题材：点任一题材标签即刻开始"></div>`;

    // 24 题材 = 4 大语义分组 × 6 格：桌面 3 列 × 2 行，手机 2 列 × 3 行。
    const themeGroups = MODULE_DOMAIN_GROUPS.map((group) => ({
      id: group.domain,
      title: group.title,
      ids: MODULE_ORDER.filter((m) => m.domain === group.domain).map((m) => m.id),
    }));
    const modById = Object.fromEntries(MODULE_ORDER.map((m) => [m.id, m]));
    const chipFor = (id) => {
      const m = modById[id];
      if (!m) return '';
      const state = blocks[id] || 'off';
      const weight = state === 'x3' ? 3 : state === 'x2' ? 2 : state === 'x1' ? 1 : 0;
      const locked = isLocked(id);
      return `<button type="button" class="fd-theme-chip${locked ? ' fd-theme-locked' : ''}" data-fd-mod="${id}" data-fd-state="${state}" style="--fd-block-color:${m.color};" title="${escapeHtml(m.name)}（左键 关→×1→×2→×3 · 右键/长按屏蔽）${locked ? ' · 题材锁锁定中' : ''}">
        <span class="fd-theme-chip-name">${escapeHtml(`${m.icon}${m.short}`)}</span>
        ${weight >= 2 ? `<span class="fd-theme-badge" data-fd-x2="${id}" title="点击降权">×${weight}</span>` : ''}
        ${locked ? '<span class="fd-theme-lock">🔒</span>' : ''}
      </button>`;
    };
    const themeGroupsHtml = themeGroups.map((group) => {
      // 分组计数 = 真实生效数（被锁题材不计入），另附锁单命中数。
      const onCount = group.ids.filter((id) => ['x1', 'x2', 'x3'].includes(blocks[id]) && !isLocked(id)).length;
      const lockedCount = group.ids.filter((id) => isLocked(id)).length;
      return `
      <div class="fd-theme-group" data-fd-group="${group.id}">
        <div class="fd-theme-group-head">
          <span class="fd-theme-group-title">${group.title} · ${onCount}/${group.ids.length}${lockedCount ? ` · 🔒${lockedCount}` : ''}</span>
          <span class="fd-theme-group-actions">
            <button type="button" class="fd-theme-mini" data-fd-group-fill="${group.id}" title="只把这一组 6 个模块设为 ×1（跳过题材锁锁住的）">全开</button>
            <button type="button" class="fd-theme-mini" data-fd-group-clear="${group.id}" title="只把这一组 6 个模块清零">全关</button>
          </span>
        </div>
        <div class="fd-theme-chips">${group.ids.map(chipFor).join('')}</div>
      </div>`;
    }).join('');
    const summaryText = activeEntries.length === 0
      ? `生效 0/${MODULE_ORDER.length}${storedEntries.length ? ` · 已设 ${storedEntries.length}（被锁 ${storedEntries.length}）` : ' · 点题材标签开始'}`
      : `生效 ${activeEntries.length}/${MODULE_ORDER.length}${storedEntries.length > activeEntries.length ? ` · 🔒${storedEntries.length - activeEntries.length}` : ''} · ${activeEntries.slice(0, 2).map((x) => `${x.mod.short}×${x.weight}`).join(' · ')}${activeEntries.length > 2 ? ' …' : ''}`;
    // 默认常开：任何预设（含全随机）之后题材标签都必须保持可点，绝不因预设而折叠。
    const poolOpen = themePoolOpen !== false;
    const cellsHtml = `
      <details class="fd-theme-pool" id="fd_theme_pool" ${poolOpen ? 'open' : ''}>
        <summary class="fd-theme-pool-head">
          <span class="fd-theme-pool-title">题材权重池 · ${escapeHtml(summaryText)}</span>
          <span class="fd-theme-pool-actions">
            <button type="button" class="fd-theme-mini" data-fd-pool-fill="1" title="把可用题材全部设为 ×1（跳过题材锁锁住的）">全开×1</button>
            <button type="button" class="fd-theme-mini" data-fd-pool-clear="1" title="把全部题材清零">全清</button>
            <span class="fd-theme-pool-hint">${poolOpen ? '收起 ▴' : '展开微调 ▾'}</span>
          </span>
        </summary>
        <div class="fd-theme-groups">${themeGroupsHtml}</div>
        <div class="fd-ratio-bar">${ratioHtml}</div>
        <div class="fd-muted-note">左键 关→×1→×2→×3 · 右键/长按 屏蔽</div>
      </details>`;

    const report = lifecycle.getLastTurnReport();
    const forceNext = lifecycle.getForceNextTrigger();
    const inFlight = lifecycle.getInFlightTurn();
    const staged = chatState.stagedCue;
    const armedDaily = lifecycle.getArmedDailyCue();
    const decisionMeta = report?.dailyDecisionMeta;
    const decisionAvailable = isDecisionAvailable(globalSettings);

    // ---- 命运骰（主视图只用已提交结果；待命项只给非剧透标签）----
    const armedRoll = lifecycle.getArmedRoll();
    const diceState = typeof lifecycle.getDiceState === 'function'
      ? lifecycle.getDiceState()
      : { visibility: getDiceSettings(globalSettings).visibilityMode, staged: chatState.stagedRoll || null, effective: armedRoll };
    const activeDice = diceState.staged || diceState.effective || null;
    // 挂起骰只锁点数：档位 / 色标 / Cue 每次渲染都按当前激活刻度实时解析。
    const armedInfo = describeArmedRoll(activeDice, chatState, runtimeData, globalSettings);
    const armedEventRoll = typeof lifecycle.getArmedEventRoll === 'function' ? lifecycle.getArmedEventRoll() : null;
    const armedEventInfo = describeArmedRoll(armedEventRoll, chatState, runtimeData, globalSettings);
    const activeDiceVisibility = activeDice?.visibility || diceState.visibility || 'visible';
    const diceScales = listDiceScales(globalSettings, runtimeData);
    const currentScaleId = activeDice?.scaleId || resolveDiceScaleId(chatState, runtimeData, globalSettings);
    const diceMode = activeDice?.mode || 'normal';
    const diceModifier = Number(activeDice?.modifier || 0);
    const diceIntent = activeDice?.intent || '';
    const lastDiceHtml = report?.diceRoll != null
      ? `<span class="fd-report-summary" style="flex:0 0 auto;color:${escapeHtml(report.diceTierColor || 'var(--fd-text-muted)')};" title="${escapeHtml(report.diceDirective || '')}">🎲 ${report.diceVisibility === 'stealth' ? '盲掷' : `${report.diceRoll}${report.diceTierShort ? ` ${report.diceTierShort}` : ''}`}</span>`
      : '';
    const lastEventDiceHtml = report?.eventDiceRoll != null
      ? `<span class="fd-report-summary" style="flex:0 0 auto;color:${escapeHtml(report.eventDiceTierColor || 'var(--fd-text-muted)')};" title="${escapeHtml(report.eventDiceDirective || '')}">🌍 ${report.eventDiceVisibility === 'stealth' ? '盲掷' : `${report.eventDiceRoll}${report.eventDiceTierShort ? ` ${report.eventDiceTierShort}` : ''}`}</span>`
      : '';

    const drift = getEphemeralState('arcDrift');
    const engineActivity = getEngineActivity({ globalSettings, chatState, activeDice });
    resolveTab();
    const keepScroll = lastRenderedTab === activeTab;

    const bodyHtml = activeTab === 'arc'
      ? buildArcTab({ globalSettings, chatState, runtimeData, drift })
      : activeTab === 'dice'
        ? buildDiceTab({
          globalSettings,
          chatState,
          activeDice,
          activeDiceVisibility,
          diceMode,
          diceModifier,
          diceIntent,
          diceScales,
          currentScaleId,
          lastReport: report,
          inFlight,
          armedInfo,
          armedEventInfo,
        })
        : buildVibeTab({
          globalSettings,
          chatState,
          presets,
          presetsHtml,
          cellsHtml,
          staged,
          report,
          inFlight,
          decisionAvailable,
          armedDaily,
        });

    el.innerHTML = `
      <div class="fd-l1-top">
        ${buildHeaderHtml({ globalSettings, chatState })}
        ${buildMobileFloatTipHtml(globalSettings)}
        ${buildPreviewHtml({ globalSettings, chatState, inFlight, forceNext, armedRoll, armedInfo, armedEventInfo, armedDaily })}
        ${buildArmedPreviewHtml({ armedDaily, armedInfo, armedEventInfo, inFlight })}
        ${buildNoticesHtml({ globalSettings, drift })}
      </div>
      ${buildTabsHtml(engineActivity)}
      <div class="fd-l1-body">${bodyHtml}</div>
      <div class="fd-l1-bottom">
        ${buildFooterHtml({ report, lastDiceHtml, lastEventDiceHtml, decisionAvailable, decisionMeta, forceNext, inFlight })}
      </div>
    `;

    bindEvents(el);
    restoreFocusState(focusState);
    const bodyAfter = el.querySelector('.fd-l1-body');
    if (bodyAfter) bodyAfter.scrollTop = keepScroll ? scrollBefore : 0;
    lastRenderedTab = activeTab;
    requestReposition();
  }

  function bindEvents(el) {
    // ---------- 头部 ----------
    el.querySelector('#fd_main_switch')?.addEventListener('click', () => {
      const gs = getGlobalSettings();
      const cs = getChatState();
      gs.enabled = !gs.enabled;
      // 总开关作为三引擎的门控：关闭时同步收起日常与暂停故事链，避免顶栏显示与实跑错位。
      cs.dailyEnabled = gs.enabled;
      if (cs.activeArc) cs.activeArc.paused = !gs.enabled;
      saveGlobalSettings(host);
      saveChatState(host);
      onStateChanged?.();
      render();
    });

    el.querySelector('#fd_btn_snooze')?.addEventListener('click', () => {
      snoozeMenuOpen = !snoozeMenuOpen;
      render();
    });

    for (const btn of el.querySelectorAll('[data-fd-snooze]')) {
      btn.addEventListener('click', () => {
        const cs = getChatState();
        cs.snoozeTurns = Number(btn.getAttribute('data-fd-snooze')) || 0;
        snoozeMenuOpen = false;
        saveChatState(host);
        onStateChanged?.();
        render();
      });
    }

    el.querySelector('#fd_btn_blind')?.addEventListener('click', () => {
      const cs = getChatState();
      cs.blindMode = !cs.blindMode;
      saveChatState(host);
      onStateChanged?.();
      render();
    });

    el.querySelector('#fd_btn_display_mode')?.addEventListener('click', () => {
      const gs = getGlobalSettings();
      const current = gs.uiDisplayMode || 'floor';
      const next = current === 'floating' ? 'floor' : 'floating';
      if (onSetDisplayMode) {
        onSetDisplayMode(next);
        return;
      }
      gs.uiDisplayMode = next;
      saveGlobalSettings(host);
      showToastMessage(next === 'floating' ? '🫧 已切换为悬浮窗模式，可自由拖动贴边' : '📌 已切回楼层胶囊模式');
      onStateChanged?.();
      close();
    });

    el.querySelector('#fd_panel_close')?.addEventListener('click', (e) => {
      e.preventDefault?.();
      e.stopPropagation?.();
      close();
    });

    el.querySelector('#fd_mobile_float_tip_switch')?.addEventListener('click', () => {
      const gs = getGlobalSettings();
      gs.uiDisplayMode = 'floating';
      gs.mobileFloatTipDismissed = true;
      saveGlobalSettings(host);
      showToastMessage('🫧 已切换为悬浮窗模式，可自由拖动贴边');
      onStateChanged?.();
      render();
    });

    el.querySelector('#fd_mobile_float_tip_dismiss')?.addEventListener('click', () => {
      const gs = getGlobalSettings();
      gs.mobileFloatTipDismissed = true;
      saveGlobalSettings(host);
      render();
    });

    el.querySelector('#fd_btn_workbench')?.addEventListener('click', () => {
      close();
      onOpenWorkbench?.();
    });

    // ---------- Tab / 预告芯片 ----------
    for (const tabBtn of el.querySelectorAll('[data-fd-tab]')) {
      tabBtn.addEventListener('click', () => {
        const next = normalizeTab(tabBtn.getAttribute('data-fd-tab'));
        if (!next) return;
        rememberedTab = next;
        render();
      });
    }
    for (const chip of el.querySelectorAll('[data-fd-goto]')) {
      chip.addEventListener('click', () => {
        const next = normalizeTab(chip.getAttribute('data-fd-goto'));
        if (!next) return;
        rememberedTab = next;
        render();
      });
    }

    // 待命干预的小标签：点 × 直接取消，不触发任何新抽取。
    for (const chip of el.querySelectorAll('[data-fd-cancel]')) {
      chip.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const kind = chip.getAttribute('data-fd-cancel');
        if (kind === 'force') lifecycle.setForceNextTrigger(false);
        else if (kind === 'dice') lifecycle.cancelArmedRoll();
        else if (kind === 'event') lifecycle.clearArmedEventRoll();
        else if (kind === 'cue') lifecycle.discardStagedCue();
        else if (kind === 'daily-armed') lifecycle.cancelArmedDaily();
        else if (kind === 'skip' && getChatState().skipNextTurn) lifecycle.toggleSkipNextTurn();
        onStateChanged?.();
        render();
      });
    }

    // ---------- 通知槽 ----------
    el.querySelector('#fd_onboard_ok')?.addEventListener('click', () => {
      const gs = getGlobalSettings();
      gs.firstHintDismissed = true;
      saveGlobalSettings(host);
      render();
    });

    // ---------- 氛围 Tab ----------
    const pRow = el.querySelector('#fd_presets_row');
    pRow?.addEventListener('wheel', (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        pRow.scrollLeft += e.deltaY;
      }
    }, { passive: false });

    const allPresets = [...(getRuntimeData()?.diceAndPresets?.presets || [])];
    for (const chip of el.querySelectorAll('[data-fd-preset]')) {
      chip.addEventListener('click', () => {
        const key = chip.getAttribute('data-fd-preset');
        const found = allPresets.find((p) => p.id === key || p.name === key);
        if (found) applyPreset(found);
      });
    }

    for (const cell of el.querySelectorAll('[data-fd-mod]')) {
      const modId = cell.getAttribute('data-fd-mod');
      let pressTimer = null;
      let longPressed = false;
      let moved = false;
      let pressing = false;
      let startX = 0;
      let startY = 0;

      const clearPress = () => {
        if (pressTimer) {
          clearTimeout(pressTimer);
          pressTimer = null;
        }
      };
      const pointOf = (e) => e?.touches?.[0] || e?.changedTouches?.[0] || e;
      /**
       * 绝不 preventDefault：竖向滑动必须 100% 交还浏览器原生滚动。
       * 关键：无论鼠标还是触屏都必须复位标志位；长按计时只给触屏类指针开。
       * 旧实现里鼠标 pointerdown 直接 return，导致 moved 被上一次 pointermove 置脏后，
       * 下一次普通点击被 click 守卫吞掉 —— 这就是「题材标签要点两下」的根因。
       */
      const onPressStart = (e) => {
        pressing = true;
        longPressed = false;
        moved = false;
        const point = pointOf(e);
        startX = Number(point?.clientX) || 0;
        startY = Number(point?.clientY) || 0;
        clearPress();
        const isMouse = e?.pointerType === 'mouse' || (e?.type === 'mousedown');
        if (isMouse) return; // 鼠标没有长按屏蔽，只保留位移判定
        pressTimer = setTimeout(() => {
          pressTimer = null;
          longPressed = true;
          suppressClickUntil = Date.now() + 600;
          toggleBlockBlacklist(modId);
        }, 400);
      };
      const onPressMove = (e) => {
        if (!pressing) return; // 没按住时的移动绝不允许污染下一次点击
        const point = pointOf(e);
        const dx = (Number(point?.clientX) || 0) - startX;
        const dy = (Number(point?.clientY) || 0) - startY;
        if (Math.hypot(dx, dy) > 8) {
          moved = true;
          clearPress(); // 位移超过阈值 = 滑动意图，立即取消长按
        }
      };
      const onPressEnd = () => {
        pressing = false;
        clearPress();
      };

      cell.addEventListener('click', (e) => {
        if (Date.now() < suppressClickUntil) return;
        if (longPressed || moved) {
          longPressed = false;
          moved = false;
          return;
        }
        if (e.target.closest?.('[data-fd-x2]')) return;
        toggleBlock(modId, e.shiftKey);
      });

      cell.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        // 滑动中或长按已处理：只阻止系统菜单，绝不二次切换。
        if (moved || longPressed) return;
        toggleBlockBlacklist(modId);
      });

      // 只用一套指针事件：PointerEvent 可用时不再叠加 touch* 造成双份计时器。
      if (typeof window !== 'undefined' && window.PointerEvent) {
        cell.addEventListener('pointerdown', onPressStart, { passive: true });
        cell.addEventListener('pointermove', onPressMove, { passive: true });
        for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
          cell.addEventListener(type, onPressEnd, { passive: true });
        }
      } else {
        for (const type of ['touchstart', 'mousedown']) {
          cell.addEventListener(type, onPressStart, { passive: true });
        }
        for (const type of ['touchmove', 'mousemove']) {
          cell.addEventListener(type, onPressMove, { passive: true });
        }
        for (const type of ['touchend', 'touchcancel', 'mouseup', 'mouseleave']) {
          cell.addEventListener(type, onPressEnd, { passive: true });
        }
      }
    }

    for (const badge of el.querySelectorAll('[data-fd-x2]')) {
      badge.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleBlock(badge.getAttribute('data-fd-x2'), true);
      });
    }

    el.querySelector('[data-fd-lock-toggle]')?.addEventListener('click', () => {
      const gs = getGlobalSettings();
      gs.moduleLockEnabled = gs.moduleLockEnabled === false;
      saveGlobalSettings(host);
      onStateChanged?.();
      render();
    });
    el.querySelector('[data-fd-lock-config]')?.addEventListener('click', () => {
      close();
      onOpenWorkbench?.('lock');
    });

    // 6 卡完全自包含：只有独立 Toggle 启停；滑块 / 数字框拖动期间零重绘、零落盘。
    const syncAllOffRow = () => {
      const gs = getGlobalSettings();
      const allOff = DAILY_TRACKS.every((track) => gs.dailySubModules?.[track.key] === false);
      const emptyRow = el.querySelector('#fd_daily_all_off');
      if (emptyRow) emptyRow.hidden = !allOff;
    };
    const commitTrackValue = (key, value) => {
      const gs = getGlobalSettings();
      gs.dailyModuleRates = { ...resolveDailyModuleRates(gs), [key]: value / 100 };
      saveGlobalSettings(host);
    };
    for (const range of el.querySelectorAll('[data-fd-engine-range]')) {
      const key = range.getAttribute('data-fd-engine-range');
      const num = el.querySelector(`[data-fd-engine-num="${key}"]`);
      const paint = () => range.style.setProperty('--fd-fill', `${range.value}%`);
      paint();
      range.addEventListener('input', () => {
        if (num) num.value = range.value;
        paint();
      });
      range.addEventListener('change', () => commitTrackValue(key, Math.max(0, Math.min(100, Number(range.value) || 0))));
    }
    for (const num of el.querySelectorAll('[data-fd-engine-num]')) {
      const key = num.getAttribute('data-fd-engine-num');
      const range = el.querySelector(`[data-fd-engine-range="${key}"]`);
      num.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          num.blur();
        }
      });
      num.addEventListener('change', () => {
        const value = Math.max(0, Math.min(100, Math.round(Number(num.value) || 0)));
        num.value = String(value);
        if (range) {
          range.value = String(value);
          range.style.setProperty('--fd-fill', `${value}%`);
        }
        commitTrackValue(key, value);
      });
    }
    for (const box of el.querySelectorAll('[data-fd-engine-toggle]')) {
      const key = box.getAttribute('data-fd-engine-toggle');
      box.addEventListener('change', () => {
        const gs = getGlobalSettings();
        gs.dailySubModules = { ...(gs.dailySubModules || {}), [key]: box.checked };
        const card = box.closest('[data-fd-subengine]');
        card?.classList.toggle('fd-on', box.checked);
        card?.classList.toggle('fd-off', !box.checked);
        const range = el.querySelector(`[data-fd-engine-range="${key}"]`);
        const num = el.querySelector(`[data-fd-engine-num="${key}"]`);
        if (range) range.disabled = !box.checked;
        if (num) num.disabled = !box.checked;
        saveGlobalSettings(host);
        syncAllOffRow();
      });
    }

    // 总阀：拖动只同步数字框与轨道填充，松手 / 失焦 / Enter 才落盘。
    {
      const range = el.querySelector('#fd_trigger_rate');
      const num = el.querySelector('#fd_trigger_rate_num');
      const paint = (value) => {
        if (range) {
          range.value = String(value);
          range.style.setProperty('--fd-fill', `${value}%`);
        }
        if (num) num.value = String(value);
      };
      range?.addEventListener('input', () => {
        if (num) num.value = range.value;
        range.style.setProperty('--fd-fill', `${range.value}%`);
      });
      range?.addEventListener('change', () => {
        const value = Math.max(0, Math.min(100, Math.round(Number(range.value) || 0)));
        getGlobalSettings().triggerRate = value;
        paint(value);
        saveGlobalSettings(host);
      });
      num?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          num.blur();
        }
      });
      num?.addEventListener('change', () => {
        const value = Math.max(0, Math.min(100, Math.round(Number(num.value) || 0)));
        getGlobalSettings().triggerRate = value;
        paint(value);
        saveGlobalSettings(host);
      });
    }

    el.querySelector('#fd_daily_restore_recommended')?.addEventListener('click', () => {
      const gs = getGlobalSettings();
      gs.dailySubModules = {
        cards: true, slots: true, furnace: true, contrast: true, foreshadowing: true, negativeConstraints: true,
      };
      gs.dailyModuleRates = { ...DEFAULT_DAILY_MODULE_RATES };
      saveGlobalSettings(host);
      onStateChanged?.();
      render();
    });

    el.querySelector('#fd_theme_pool')?.addEventListener('toggle', (e) => {
      themePoolOpen = Boolean(e.target.open);
      // 折叠头文案必须与真实开合状态严格同步（旧的静态「展开微调 ▾」永远不更新）。
      const hint = e.target.querySelector('.fd-theme-pool-hint');
      if (hint) hint.textContent = themePoolOpen ? '收起 ▴' : '展开微调 ▾';
    });

    // 题材池快捷钮：全开×1 跳过题材锁锁住的（保留其原权重）；全清一律清零；都必须阻止冒泡。
    el.querySelector('[data-fd-pool-fill]')?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const cs = getChatState();
      const gs = getGlobalSettings();
      for (const m of MODULE_ORDER) {
        if (cs.blocks[m.id] === 'blocked') continue;
        if (isModuleLocked(gs, m.id)) continue;
        cs.blocks[m.id] = 'x1';
      }
      cs.activePresetId = '';
      saveChatState(host);
      onStateChanged?.();
      render();
    });
    el.querySelector('[data-fd-pool-clear]')?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const cs = getChatState();
      for (const m of MODULE_ORDER) cs.blocks[m.id] = 'off';
      cs.activePresetId = '';
      saveChatState(host);
      onStateChanged?.();
      render();
    });

    // 分组一键微操：只动本组 6 个模块，其余 18 格纹丝不动。
    const applyGroup = (domain, fill) => {
      const cs = getChatState();
      const gs = getGlobalSettings();
      for (const m of MODULE_ORDER.filter((mod) => mod.domain === domain)) {
        if (cs.blocks[m.id] === 'blocked') continue;
        if (!fill) {
          cs.blocks[m.id] = 'off';
          continue;
        }
        if (isModuleLocked(gs, m.id)) continue;
        cs.blocks[m.id] = 'x1';
      }
      cs.activePresetId = '';
      saveChatState(host);
      onStateChanged?.();
      render();
    };
    for (const btn of el.querySelectorAll('[data-fd-group-fill]')) {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        applyGroup(btn.getAttribute('data-fd-group-fill'), true);
      });
    }
    for (const btn of el.querySelectorAll('[data-fd-group-clear]')) {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        applyGroup(btn.getAttribute('data-fd-group-clear'), false);
      });
    }

    el.querySelector('#fd_open_rules')?.addEventListener('click', () => {
      close();
      onOpenWorkbench?.('rules');
    });

    el.querySelector('#fd_btn_daily_toggle')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      await lifecycle.toggleDailyEnabled();
      onStateChanged?.();
      render();
    }));

    el.querySelector('#fd_btn_skip_next')?.addEventListener('click', () => {
      lifecycle.toggleSkipNextTurn();
      swipeTipText = '';
      onStateChanged?.();
      render();
    });

    el.querySelector('#fd_btn_stage_draw')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      const res = await lifecycle.stageNextCue();
      swipeTipText = res ? '' : '当前过滤条件下未抽到可用卡';
      onStateChanged?.();
      render();
    }));

    el.querySelector('#fd_btn_staged_discard')?.addEventListener('click', () => {
      lifecycle.discardStagedCue();
      onStateChanged?.();
      render();
    });

    // 已挂起的下轮日常卡：手抽 / 原地重抽 / 取消。全部走零副作用预览。
    el.querySelector('#fd_btn_arm_daily')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      await lifecycle.armNextDailyCue({ excludeCardId: lifecycle.getArmedDailyCue()?.cardId || null });
      onStateChanged?.();
      render();
    }));
    el.querySelector('#fd_armed_daily_reroll')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      await lifecycle.rerollArmedDailyCue();
      onStateChanged?.();
      render();
    }));
    el.querySelector('#fd_armed_daily_cancel')?.addEventListener('click', () => {
      lifecycle.cancelArmedDaily();
      onStateChanged?.();
      render();
    });

    // 跨 Tab 置顶挂起卡：重抽 / 重掷 / 取消三处入口共用同一条统一清理路径。
    el.querySelector('#fd_preview_daily_reroll')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      await lifecycle.rerollArmedDailyCue();
      onStateChanged?.();
      render();
    }));
    el.querySelector('#fd_preview_daily_cancel')?.addEventListener('click', () => {
      lifecycle.cancelArmedDaily();
      onStateChanged?.();
      render();
    });
    el.querySelector('#fd_preview_dice_reroll')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      await applyDiceSpec({}, 'player');
    }));
    el.querySelector('#fd_preview_event_dice_reroll')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      await lifecycle.rerollTopbarEventDice();
      onStateChanged?.();
      render();
    }));
    el.querySelector('#fd_preview_event_dice_cancel')?.addEventListener('click', () => {
      lifecycle.clearArmedEventRoll();
      onStateChanged?.();
      render();
    });
    el.querySelector('#fd_preview_dice_cancel')?.addEventListener('click', () => {
      lifecycle.cancelArmedRoll();
      onStateChanged?.();
      render();
    });

    for (const btn of el.querySelectorAll('[data-fd-strength]')) {
      btn.addEventListener('click', () => {
        const gs = getGlobalSettings();
        gs.directiveStrength = btn.getAttribute('data-fd-strength');
        saveGlobalSettings(host);
        onStateChanged?.();
        render();
      });
    }

    for (const btn of el.querySelectorAll('[data-fd-selector]')) {
      btn.addEventListener('click', () => {
        lifecycle.setDailySelectorMode(btn.getAttribute('data-fd-selector') === 'decision' ? 'decision' : 'random');
        onStateChanged?.();
        render();
      });
    }

    el.querySelector('#fd_reroll_on_swipe')?.addEventListener('click', () => {
      lifecycle.setRerollOnSwipe(getGlobalSettings().swipePolicy !== 'reroll');
      onStateChanged?.();
      render();
    });

    for (const btn of el.querySelectorAll('[data-fd-surprise]')) {
      btn.addEventListener('click', () => {
        const gs = getGlobalSettings();
        gs.decision = gs.decision || {};
        gs.decision.temperature = Number(btn.getAttribute('data-fd-surprise'));
        saveGlobalSettings(host);
        onStateChanged?.();
        render();
      });
    }

    el.querySelector('#fd_smart_silence')?.addEventListener('change', (e) => {
      const gs = getGlobalSettings();
      gs.decision = gs.decision || {};
      gs.decision.smartSilence = e.target.checked;
      saveGlobalSettings(host);
    });

    // ---------- 故事链 Tab ----------
    el.querySelector('#fd_arc_pitch')?.addEventListener('input', (e) => {
      launcherPitch = e.target.value;
      // 主题输入框正下方的模式反馈必须随输入实时更新。
      render();
    });

    el.querySelector('#fd_arc_clear_draft')?.addEventListener('click', () => {
      resetLauncherDraft();
      render();
    });

    el.querySelector('#fd_arc_open_review')?.addEventListener('change', (e) => {
      launcherOpenReview = e.target.checked;
    });

    for (const btn of el.querySelectorAll('[data-fd-launch-pacing]')) {
      btn.addEventListener('click', () => {
        const tier = btn.getAttribute('data-fd-launch-pacing');
        if (tier === 'custom') {
          launcherTurns = 'custom';
          launcherBeatCount = 'custom';
        } else {
          const preset = { short: ['6', '3'], medium: ['12', '4'], long: ['30', '6'] }[tier];
          if (preset) {
            launcherTurns = preset[0];
            launcherBeatCount = preset[1];
          }
        }
        render();
      });
    }

    el.querySelector('#fd_arc_custom_turns')?.addEventListener('input', (e) => {
      launcherCustomTurns = e.target.value;
      render();
    });

    el.querySelector('#fd_arc_custom_beat')?.addEventListener('input', (e) => {
      launcherCustomBeat = e.target.value;
      render();
    });

    el.querySelector('#fd_arc_custom_inf')?.addEventListener('click', () => {
      launcherCustomTurns = '0';
      render();
    });

    el.querySelector('#fd_arc_start')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      const raw = launcherTurns === 'custom' ? String(launcherCustomTurns ?? '').trim() : String(launcherTurns);
      const turns = raw === '' ? 0 : Math.max(0, Math.floor(Number(raw) || 0));
      await handleStartArc(turns, launcherBeatValue());
    }, '⏳ 构思中…'));

    for (const btn of el.querySelectorAll('[data-fd-ctx-turns]')) {
      btn.addEventListener('click', () => {
        launcherContextTurns = Number(btn.getAttribute('data-fd-ctx-turns'));
        render();
      });
    }

    for (const btn of el.querySelectorAll('[data-fd-spice]')) {
      btn.addEventListener('click', () => {
        const gs = getGlobalSettings();
        gs.arcSpiceMix = btn.getAttribute('data-fd-spice');
        saveGlobalSettings(host);
        render();
      });
    }

    for (const btn of el.querySelectorAll('[data-fd-intensity]')) {
      btn.addEventListener('click', () => {
        const gs = getGlobalSettings();
        gs.arcIntensityPreference = btn.getAttribute('data-fd-intensity');
        saveGlobalSettings(host);
        onStateChanged?.();
        render();
      });
    }

    el.querySelector('#fd_arc_twist_enabled')?.addEventListener('change', (e) => {
      const gs = getGlobalSettings();
      gs.arcTwistEnabled = e.target.checked;
      saveGlobalSettings(host);
      onStateChanged?.();
      render();
    });

    el.querySelector('#fd_arc_toggle_deep')?.addEventListener('click', () => {
      launcherDeepOpen = !launcherDeepOpen;
      render();
    });

    for (const btn of el.querySelectorAll('[data-fd-pick-m]')) {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-fd-pick-m');
        if (launcherModules.includes(id)) {
          launcherModules = launcherModules.filter((x) => x !== id);
        } else {
          launcherModules.push(id);
        }
        render();
      });
    }

    el.querySelector('#fd_arc_pause')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      await lifecycle.toggleArcPaused();
      onStateChanged?.();
      render();
    }));

    el.querySelector('#fd_arc_review')?.addEventListener('click', () => {
      close();
      onOpenArcReview?.();
    });

    el.querySelector('#fd_arc_extend')?.addEventListener('click', () => {
      const cs = getChatState();
      extendCurrentArcBeat(cs);
      saveChatState(host);
      onStateChanged?.();
      render();
    });

    el.querySelector('#fd_arc_next')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      const cs = getChatState();
      const arc = cs.activeArc;
      if (!arc) return;
      await advanceArcNode(arc, {
        chatState: cs,
        globalSettings: getGlobalSettings(),
        runtimeData: getRuntimeData(),
        probe: getProbe?.(),
        host,
      });
      saveChatState(host);
      onStateChanged?.();
      render();
    }));

    el.querySelector('#fd_arc_fade')?.addEventListener('click', () => {
      const cs = getChatState();
      fadeOutArc(cs);
      saveChatState(host);
      onStateChanged?.();
      render();
    });

    const reweaveAct = async () => {
      const cs = getChatState();
      const arc = cs.activeArc;
      if (!arc) return;
      await reweaveCurrentAct(arc, {
        chatState: cs,
        globalSettings: getGlobalSettings(),
        runtimeData: getRuntimeData(),
        probe: getProbe?.(),
        host,
      });
      saveChatState(host);
      onStateChanged?.();
      render();
    };

    // 「换条新幕」：已有进度时必须行内二次确认，绝不一键丢掉未演完的节拍。
    el.querySelector('#fd_arc_reweave')?.addEventListener('click', (e) => {
      const arc = getChatState()?.activeArc;
      const hasProgress = Boolean(arc && ((arc.totalTurnsSpent || 0) > 0 || (arc.actIndex || 1) > 1));
      if (hasProgress && !reweaveConfirm) {
        reweaveConfirm = true;
        render();
        return;
      }
      reweaveConfirm = false;
      withButtonLock(e.currentTarget, reweaveAct);
    });
    el.querySelector('#fd_arc_reweave_no')?.addEventListener('click', () => {
      reweaveConfirm = false;
      render();
    });
    el.querySelector('#fd_arc_reweave_yes')?.addEventListener('click', (e) => {
      reweaveConfirm = false;
      withButtonLock(e.currentTarget, reweaveAct);
    });
    el.querySelector('#fd_arc_needs_reweave')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, reweaveAct));

    el.querySelector('#fd_arc_cancel_btn')?.addEventListener('click', () => {
      cancelArcConfirm = !cancelArcConfirm;
      render();
    });

    el.querySelector('#fd_arc_cancel_no')?.addEventListener('click', () => {
      cancelArcConfirm = false;
      render();
    });

    el.querySelector('#fd_arc_cancel_yes')?.addEventListener('click', () => {
      const cs = getChatState();
      cancelActiveArc(cs);
      cancelArcConfirm = false;
      saveChatState(host);
      onStateChanged?.();
      render();
    });

    for (const btn of el.querySelectorAll('[data-fd-arc-daily]')) {
      btn.addEventListener('click', () => {
        lifecycle.setArcDailyMode(btn.getAttribute('data-fd-arc-daily'));
        onStateChanged?.();
        render();
      });
    }

    for (const btn of el.querySelectorAll('[data-fd-arc-engine]')) {
      btn.addEventListener('click', () => {
        lifecycle.setArcEngineMode(btn.getAttribute('data-fd-arc-engine'));
        onStateChanged?.();
        render();
      });
    }

    el.querySelector('[data-fd-open-writer]')?.addEventListener('click', () => {
      close();
      onOpenWorkbench?.('models');
    });

    // 回溯提示条始终置顶，与 Tab 无关。
    el.querySelector('#fd_arc_drift_rollback')?.addEventListener('click', () => {
      lifecycle.rollbackArcToLatestFloor();
      onStateChanged?.();
      render();
    });

    el.querySelector('#fd_arc_drift_dismiss')?.addEventListener('click', () => {
      lifecycle.dismissArcDrift();
      render();
    });

    // ---------- 命运骰 Tab ----------
    el.querySelector('#fd_dice_auto_toggle')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      await lifecycle.toggleDiceAutoEveryTurn();
      onStateChanged?.();
      render();
    }));

    for (const btn of el.querySelectorAll('[data-fd-dice-vis]')) {
      btn.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
        await lifecycle.setDiceVisibility(btn.getAttribute('data-fd-dice-vis') === 'stealth' ? 'stealth' : 'visible');
        onStateChanged?.();
        render();
      }));
    }

    const applyDiceSpec = async (patch = {}, targetOverride = null) => {
      const target = targetOverride || diceRollTarget;
      if (target === 'event') {
        const base = lifecycle.getArmedEventRoll() || {};
        await lifecycle.stageEventRoll({
          mode: patch.mode ?? base.mode ?? 'normal',
          modifier: patch.modifier ?? base.modifier ?? 0,
          intent: patch.intent ?? base.intent ?? '',
        });
      } else {
        const state = typeof lifecycle.getDiceState === 'function' ? lifecycle.getDiceState() : null;
        const base = state?.effective || state?.staged || lifecycle.getArmedRoll() || {};
        await lifecycle.stageDiceRoll({
          mode: patch.mode ?? base.mode ?? 'normal',
          modifier: patch.modifier ?? base.modifier ?? 0,
          intent: patch.intent ?? base.intent ?? '',
          scaleId: patch.scaleId ?? base.scaleId ?? null,
        });
      }
      onStateChanged?.();
      render();
    };

    el.querySelector('#fd_btn_arm_dice')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      await applyDiceSpec({}, 'player');
    }));
    el.querySelector('#fd_btn_cancel_armed_dice')?.addEventListener('click', () => {
      lifecycle.cancelArmedRoll();
      onStateChanged?.();
      render();
    });
    el.querySelector('#fd_btn_cancel_armed_daily')?.addEventListener('click', () => {
      lifecycle.cancelArmedDaily();
      onStateChanged?.();
      render();
    });

    el.querySelector('#fd_dice_reroll')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      await applyDiceSpec({});
    }));

    // 挂起卡片：原地重掷（只换点数，不碰本轮结果 / 游标 / 冷却）与一键取消。
    el.querySelector('#fd_armed_reroll')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      await applyDiceSpec({}, 'player');
    }));
    el.querySelector('#fd_armed_cancel')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      lifecycle.cancelArmedRoll();
      onStateChanged?.();
      render();
    }));

    // ---- 命运骰 2.0：双轨独立开关 / 难度 / 风味 / 手掷 ----
    for (const btn of el.querySelectorAll('[data-fd-dice-difficulty]')) {
      btn.addEventListener('click', () => {
        const gs = getGlobalSettings();
        gs.dice.playerDiceDifficulty = btn.getAttribute('data-fd-dice-difficulty');
        saveGlobalSettings(host);
        onStateChanged?.();
        render();
      });
    }
    for (const btn of el.querySelectorAll('[data-fd-event-difficulty]')) {
      btn.addEventListener('click', () => {
        const gs = getGlobalSettings();
        gs.dice.eventDiceDifficulty = btn.getAttribute('data-fd-event-difficulty');
        saveGlobalSettings(host);
        onStateChanged?.();
        render();
      });
    }
    for (const btn of el.querySelectorAll('[data-fd-flavor]')) {
      btn.addEventListener('click', () => {
        const gs = getGlobalSettings();
        gs.dice.playerDiceFlavor = btn.getAttribute('data-fd-flavor') || 'none';
        const cs = getChatState();
        cs.dialOverride = 'auto';
        saveGlobalSettings(host);
        saveChatState(host);
        onStateChanged?.();
        render();
      });
    }
    el.querySelector('#fd_player_dice_toggle')?.addEventListener('click', () => {
      lifecycle.togglePlayerDiceEnabled();
      onStateChanged?.();
      render();
    });
    el.querySelector('#fd_player_dice_enable')?.addEventListener('click', () => {
      lifecycle.setPlayerDiceEnabled(true);
      onStateChanged?.();
      render();
    });
    el.querySelector('#fd_event_dice_toggle')?.addEventListener('click', () => {
      lifecycle.toggleEventDiceEnabled();
      onStateChanged?.();
      render();
    });
    el.querySelector('#fd_event_dice_enable')?.addEventListener('click', () => {
      const gs = getGlobalSettings();
      gs.dice.eventDiceEnabled = true;
      saveGlobalSettings(host);
      onStateChanged?.();
      render();
    });
    el.querySelector('#fd_btn_arm_event')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      await lifecycle.stageEventRoll({});
      onStateChanged?.();
      render();
    }));
    el.querySelector('#fd_event_armed_reroll')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      await lifecycle.rerollTopbarEventDice();
      onStateChanged?.();
      render();
    }));
    el.querySelector('#fd_event_armed_cancel')?.addEventListener('click', () => {
      lifecycle.clearArmedEventRoll();
      onStateChanged?.();
      render();
    });
    el.querySelector('#fd_dice_advanced_toggle')?.addEventListener('click', () => {
      diceAdvancedOpen = !diceAdvancedOpen;
      render();
    });
    for (const btn of el.querySelectorAll('[data-fd-roll-target]')) {
      btn.addEventListener('click', () => {
        diceRollTarget = btn.getAttribute('data-fd-roll-target') === 'event' ? 'event' : 'player';
        render();
      });
    }

    for (const btn of el.querySelectorAll('[data-fd-dice-mode]')) {
      btn.addEventListener('click', () => {
        const mode = btn.getAttribute('data-fd-dice-mode');
        const state = typeof lifecycle.getDiceState === 'function' ? lifecycle.getDiceState() : null;
        const curMode = state?.effective?.mode || state?.staged?.mode || 'normal';
        applyDiceSpec({ mode: curMode === mode ? 'normal' : mode });
      });
    }

    for (const btn of el.querySelectorAll('[data-fd-mod-delta]')) {
      btn.addEventListener('click', () => {
        const state = typeof lifecycle.getDiceState === 'function' ? lifecycle.getDiceState() : null;
        const base = state?.effective || state?.staged || lifecycle.getArmedRoll() || {};
        const next = Math.max(-50, Math.min(50, Number(base.modifier || 0) + Number(btn.getAttribute('data-fd-mod-delta') || 0)));
        applyDiceSpec({ modifier: next });
      });
    }

    el.querySelector('#fd_dice_intent')?.addEventListener('change', (e) => {
      applyDiceSpec({ intent: e.target.value });
    });

    for (const btn of el.querySelectorAll('[data-fd-scale]')) {
      btn.addEventListener('click', () => {
        applyDiceSpec({ scaleId: btn.getAttribute('data-fd-scale') });
      });
    }

    el.querySelector('#fd_dice_diy')?.addEventListener('click', () => {
      close();
      onOpenWorkbench?.('dice');
    });

    // ---------- 底部实况 ----------
    el.querySelector('#fd_toggle_report_detail')?.addEventListener('click', () => {
      showReportDetail = !showReportDetail;
      render();
    });

    el.querySelector('#fd_toggle_tail')?.addEventListener('click', () => {
      showPayloadTail = !showPayloadTail;
      render();
    });

    el.querySelector('#fd_copy_raw')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      const report = lifecycle.getLastTurnReport();
      const text = showPayloadTail && report?.deliveryCheck?.tailPreview ? report.deliveryCheck.tailPreview : (report?.rawCue || '');
      const ok = await copyText(text);
      swipeTipText = ok ? t('l1.report.copied') : '复制失败：当前环境不支持剪贴板';
      render();
    }));

    el.querySelector('#fd_copy_injected')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      const report = lifecycle.getLastTurnReport();
      const text = report?.deliveryCheck?.appendedTail || report?.rawCue || '';
      const ok = await copyText(text);
      swipeTipText = ok ? '已复制实际注入原文' : '复制失败：当前环境不支持剪贴板';
      render();
    }));

    el.querySelector('#fd_btn_force_next')?.addEventListener('click', () => {
      lifecycle.toggleForceNextTrigger();
      onStateChanged?.();
      render();
    });

    el.querySelector('#fd_btn_swipe_reroll')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      const res = await lifecycle.rerollForSwipe();
      swipeTipText = res ? `已换好新卡「${res.title}」，点酒馆重生成即可生效` : '暂无可抽取的替换卡';
      onStateChanged?.();
      render();
    }));

    el.querySelector('#fd_btn_reroll_last_dice')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      const res = await lifecycle.rerollLastDiceForSwipe();
      swipeTipText = res
        ? (res.visibility === 'stealth'
          ? '已重roll（无感态隐藏点数），点酒馆重生成即生效'
          : `已重roll：🎲 ${res.roll}/100 · ${res.tierLabel}，点酒馆重生成即生效`)
        : '本轮没有可重roll的命运骰';
      onStateChanged?.();
      render();
    }));

    for (const btn of el.querySelectorAll('[data-fd-silence-bias]')) {
      btn.addEventListener('click', () => {
        const gs = getGlobalSettings();
        gs.decision = gs.decision || {};
        gs.decision.silenceBias = Number(btn.getAttribute('data-fd-silence-bias')) || 0;
        saveGlobalSettings(host);
        onStateChanged?.();
        render();
      });
    }

    el.querySelector('.fd-xray')?.addEventListener('toggle', (e) => {
      xrayOpen = Boolean(e.target.open);
    });
  }

  function setTab(tab) {
    const next = normalizeTab(tab);
    if (!next) return;
    rememberedTab = next;
    if (isOpen) render();
  }

  function toggle(anchorEl, tab) {
    // 显式传 null 表示「本次没有锚点」，必须清掉旧锚点；undefined 才保留上次。
    if (anchorEl !== undefined) lastAnchorEl = anchorEl;
    if (isOpen) {
      close();
      return;
    }
    if (normalizeTab(tab)) rememberedTab = normalizeTab(tab);
    isOpen = true;
    ensureEl();
    attachPositionObservers();
    render();
    positionPanel(lastAnchorEl);
    onOverlayVisibilityChanged?.();
  }

  function open(anchorEl, tab) {
    if (anchorEl !== undefined) lastAnchorEl = anchorEl;
    if (normalizeTab(tab)) rememberedTab = normalizeTab(tab);
    isOpen = true;
    ensureEl();
    attachPositionObservers();
    render();
    positionPanel(lastAnchorEl);
    onOverlayVisibilityChanged?.();
  }

  function openLauncher(anchorEl) {
    open(anchorEl, 'arc');
  }

  return {
    toggle,
    open,
    openLauncher,
    close,
    setTab,
    render: () => { if (isOpen) render(); },
    isOpen: () => isOpen,
    getActiveTab: () => activeTab,
  };
}
