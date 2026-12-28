import {
  APP_DISPLAY_NAME,
  ARC_PACE_COPY,
  ARC_REMIND_QUICK_VALUES,
  DAILY_TRACK_BY_KEY,
  DAILY_TRACKS,
  DEFAULT_DAILY_MODULE_RATES,
  MODULE_DOMAIN_GROUPS,
  MODULE_ORDER,
  formatRemindHint,
  isAudienceAllowed,
  isModuleLocked,
  normalizeAudienceMode,
  normalizeItemAudience,
  normalizePolarity,
} from '../constants.js';
import {
  ARC_REMIND_INTERVAL_DEFAULT,
  normalizeArcRemindInterval,
} from '../core/schema.js';
import { saveChatState, saveGlobalSettings } from '../storage.js';
import { clearAllExtensionPrompts } from '../engines/pipeline/turnTransaction.js';
import { resolvePromptGates } from '../promptComposer.js';
import { attachDesktopWindow } from './windowManager.js';
import {
  fontScaleQuickHtml,
  handleFontScaleQuickClick,
} from './uiScaleManager.js';
import {
  DICE_DIFFICULTIES,
  PLAYER_FLAVOR_OPTIONS,
  describeArmedRoll,
  getDiceSettings,
  listDiceScales,
  resolveDiceScaleId,
} from '../diceEngine.js';
import {
  ArcSetupError,
  HAND_STATE_LABELS,
  SUB_STATE_ICONS,
  SUB_STATE_LABELS,
  VALVE_LABELS,
  armPivotNextTurn,
  buildSetupFromBlueprint,
  cancelActiveArc,
  concludeArc,
  dismissConcludedArc,
  ensurePendingHand,
  jumpToFinale,
  resolveArcSubState,
  resolveDailyValveMode,
  skipToNextBeat,
  startArc,
  toggleArcPaused,
  undoConcludeArc,
  validateArcSetup,
} from '../storyArcEngine.js';
import { resolveDomainContext } from '../singleTurnEngine.js';
import { isDecisionAvailable } from '../decisionGateway.js';
import { normalizeNegativeRatio, resolveDailyModuleRates } from '../dailyDiversification.js';
import { t } from '../core/i18n.js';
import { recordDiagnostic, reportError } from '../core/diagnostics.js';
import { escapeHtml, registerEscapeLayer, renderSegmented, renderSettingRow, showToastMessage, withButtonLock } from './dom.js';
import {
  attachSafeTextDelegation,
  bindMobileKeyboardGuard,
  debounce,
  enhanceRangeWithDefaultTick,
  preserveScrollPositions,
} from './domUtils.js';
import { createDebouncedDraftSaver, loadDraft, clearDraft } from './draftStorage.js';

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

const EVENT_TARGET_SHORT = { both: '联动', arc: '主线', daily: '日常', ambient: '外部' };
const ARC_VALVE_SHORT = { escort: '护航1/7', blend: '混音3/7', open: '全开7/7' };
const ARC_ENDING_FALLBACK = [
  { id: 'return_normal', icon: '🌿', name: '落定归常' },
  { id: 'open_hook', icon: '🪝', name: '留白暗钩' },
  { id: 'with_cost', icon: '⚖️', name: '带价破局' },
  { id: 'aftershock', icon: '💫', name: '开放余震' },
];

export const ARC_INTENSITY_LABELS = Object.freeze({
  light: '轻快',
  tension: '拉扯',
  intense: '烈性',
});

export const ARC_TWIST_LIFECYCLE_LABELS = Object.freeze({
  mid_ambush: '中段暗袭',
  finale_encore: '尾声翻盘',
  two_stage: '两段伏笔',
});

export function formatArcIntensityLabel(value) {
  const key = String(value ?? '').trim();
  if (!key) return '';
  return ARC_INTENSITY_LABELS[key] || key;
}

export function formatArcTwistLifecycleLabel(value) {
  const key = String(value ?? '').trim();
  if (!key) return '中段暗袭';
  return ARC_TWIST_LIFECYCLE_LABELS[key] || key;
}

export function formatVectorDimLabel(lexicon, vectorCard) {
  if (!vectorCard) return '';
  if (vectorCard.dimName && String(vectorCard.dimName).trim()) return String(vectorCard.dimName).trim();
  if (vectorCard.label && String(vectorCard.label).trim()) return String(vectorCard.label).trim();
  const dimId = String(vectorCard.dimId || '').trim();
  if (dimId && Array.isArray(lexicon?.dimensions)) {
    const dim = lexicon.dimensions.find((item) => item?.id === dimId);
    if (dim?.name) return String(dim.name).trim();
  }
  return '叙事镜头';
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

/** 微面板正/负板块折叠态只存本机，不进入 settings.json。 */
export const POLARITY_FOLD_STORAGE_KEY = 'fw_mp_polarity_fold_v1';

/** 4 颗一键口味胶囊：值即负面占比。 */
export const DAILY_RATIO_PRESETS = Object.freeze([
  { value: 0, label: '纯甜 100/0', title: '纯甜 100/0：正面 100% · 负面 0%' },
  { value: 20, label: '微辣 80/20', title: '微辣 80/20：正面 80% · 负面 20%' },
  { value: 40, label: '拉扯 60/40', title: '拉扯 60/40：正面 60% · 负面 40%' },
  { value: 70, label: '高压 30/70', title: '高压 30/70：正面 30% · 负面 70%' },
]);

/** 归一化折叠态：缺省全部展开，只有显式 false 才收起。 */
export function normalizePolarityFoldState(raw) {
  const state = { positive: true, negative: true };
  if (raw && typeof raw === 'object') {
    if (raw.positive === false) state.positive = false;
    if (raw.negative === false) state.negative = false;
  }
  return state;
}

/** 读取本机折叠态；localStorage 不可用或 JSON 损坏时回退默认展开。 */
export function readPolarityFoldState(storage) {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    const raw = store?.getItem?.(POLARITY_FOLD_STORAGE_KEY);
    if (!raw) return normalizePolarityFoldState(null);
    return normalizePolarityFoldState(JSON.parse(raw));
  } catch {
    return normalizePolarityFoldState(null);
  }
}

/** 写入本机折叠态；任何存储异常都静默忽略，绝不影响面板交互。 */
export function writePolarityFoldState(state, storage) {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    if (typeof store?.setItem !== 'function') return false;
    store.setItem(POLARITY_FOLD_STORAGE_KEY, JSON.stringify(normalizePolarityFoldState(state)));
    return true;
  } catch {
    return false;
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
  onOpenPromptInspector,
  onOpenHandPopover,
  onOverlayVisibilityChanged,
  onSetDisplayMode,
  fontScale = null,
}) {
  let panelEl = null;
  let microWindow = null;
  let isOpen = false;
  let escapeUnsubscribe = null;
  let snoozeMenuOpen = false;
  let mobileToolsOpen = false;
  let arcAdvancedOpen = false;
  let launcherGravity = '';
  let launcherGravityHydratedChatId = null;
  let launcherThemes = [];
  let launcherSkeletonId = '';
  let launcherEndingTone = '';
  let launcherPreferredTwistLifecycle = 'mid_ambush';
  let launcherTwistEnabled = null;
  let launcherUndercurrentMode = null;
  const clearPromptSlots = () => {
    if (typeof lifecycle?.clearAllExtensionPrompts === 'function') return lifecycle.clearAllExtensionPrompts();
    return clearAllExtensionPrompts(host);
  };
  // v1.4.0：日常题材池由运行时词库驱动，自定义大类与官方 31 模块并排展示、同样可调权重。
  const dailyModuleCatalog = () => {
    const runtimeModules = getRuntimeData()?.singleTurnPool?.modules;
    if (!Array.isArray(runtimeModules) || runtimeModules.length === 0) return MODULE_ORDER;
    return runtimeModules.map((m) => ({
      ...m,
      short: m.short || String(m.name || m.id || '').slice(0, 4),
      icon: m.icon || '✨',
      color: m.color || '#8f8fa8',
      domain: m.domain || 'life',
    }));
  };
  const modulePolarity = (mod) => normalizePolarity(mod?.polarity, 'positive');
  const moduleAudience = (mod) => normalizeItemAudience(mod?.audience, 'need_duo');

  function audienceRestrictionLabel(audience, mode) {
    if (isAudienceAllowed(audience, mode)) return '';
    return audience === 'need_group' ? '需多人' : '需双人';
  }

  function polarityMetaHtml(polarity, negativeRatio, modules, blocks, isLocked) {
    const list = modules.filter((mod) => modulePolarity(mod) === polarity);
    const onCount = list.filter((mod) => ['x1', 'x2', 'x3'].includes(blocks[mod.id]) && !isLocked(mod.id)).length;
    const silent = polarity === 'positive' ? negativeRatio >= 100 : negativeRatio <= 0;
    const pct = polarity === 'positive' ? 100 - negativeRatio : negativeRatio;
    return `占比 ${pct}% · 已启 ${onCount}/${list.length}${silent ? ' <em class="fd-polarity-silent" data-fd-polarity-silent="1">当前静默</em>' : ''}`;
  }

  function polarityGroupsFor(polarity, modules) {
    const list = modules.filter((mod) => modulePolarity(mod) === polarity);
    const groups = MODULE_DOMAIN_GROUPS.map((group) => ({
      id: group.domain,
      title: group.title,
      ids: list.filter((mod) => mod.category !== 'custom' && mod.domain === group.domain).map((mod) => mod.id),
    })).filter((group) => group.ids.length > 0);
    const custom = list.filter((mod) => mod.category === 'custom');
    if (custom.length > 0) {
      groups.push({ id: 'custom', title: '✨ 自定义扩展', ids: custom.map((mod) => mod.id) });
    }
    return groups.map((group) => ({ ...group, key: `${polarity}:${group.id}` }));
  }

  // ---------- v1.6 题材权重锁：本地防误触，不改变任何抽选/注入语义 ----------
  const weightsLockedNow = () => getGlobalSettings()?.dailyWeightsLocked === true;

  function warnWeightsLocked() {
    showToastMessage('权重已锁定，点上方解锁后修改', { duration: 1500 });
    const btn = panelEl?.querySelector?.('#fd_daily_weights_lock');
    if (!btn) return;
    btn.classList.remove('fd-lock-flash');
    // 强制重排以重启动画（不依赖 getComputedStyle，fake DOM 也安全）。
    void btn.offsetWidth;
    btn.classList.add('fd-lock-flash');
    setTimeout(() => btn.classList.remove('fd-lock-flash'), 650);
  }

  function ensureWeightsEditable() {
    if (!weightsLockedNow()) return true;
    warnWeightsLocked();
    return false;
  }

  function syncWeightsLockDom() {
    const locked = weightsLockedNow();
    const btn = panelEl?.querySelector?.('#fd_daily_weights_lock');
    if (btn) {
      btn.classList.toggle('fd-locked', locked);
      btn.textContent = locked ? '🛡️ 权重已锁' : '🛡️ 权重未锁';
      btn.setAttribute('aria-pressed', locked ? 'true' : 'false');
      btn.setAttribute('title', locked
        ? '🛡️ 权重已锁：锁住比例尺与权重格防误触，点击解锁'
        : '🛡️ 权重未锁：点击锁定比例尺与权重格，防误触（不影响题材锁）');
    }
    const pane = panelEl?.querySelector?.('[data-fd-pane="vibe"]');
    if (pane) pane.classList.toggle('fd-weights-locked', locked);
    const note = panelEl?.querySelector?.('#fd_weight_lock_note');
    if (note) note.hidden = !locked;
  }

  /**
   * 比例尺/口味胶囊/大板块头部局部同步：只写文本与样式，不重建列表 DOM。
   * ratioOverride 用于拖动中的实时预览；未传时读 globalSettings。
   */
  function patchPolarityDom(ratioOverride) {
    const el = panelEl;
    if (!el) return;
    const gs = getGlobalSettings();
    const cs = getChatState();
    const blocks = cs.blocks || {};
    const audienceMode = normalizeAudienceMode(cs.dailyAudienceMode, 'duo');
    const modules = dailyModuleCatalog();
    const isLocked = (id) => isModuleLocked(gs, id);
    const neg = ratioOverride === undefined
      ? normalizeNegativeRatio(gs.dailyNegativeRatio)
      : normalizeNegativeRatio(ratioOverride);

    const slider = el.querySelector('#fd_negative_ratio');
    if (slider) {
      slider.value = String(neg);
      slider.style.setProperty('--fd-fill', `${neg}%`);
      const wrap = slider.closest?.('.fw-range-wrap');
      if (wrap) {
        wrap.style?.setProperty?.('--fd-fill', `${neg}%`);
        const atDefault = neg === 20;
        wrap.classList?.toggle?.('fw-range-at-default', atDefault);
        wrap.querySelector?.('.fw-range-tick')?.classList?.toggle?.('fw-range-tick-snap', atDefault);
        wrap.querySelector?.('.fw-range-default-marker')?.classList?.toggle?.('fw-range-at-default', atDefault);
      }
      slider.setAttribute('aria-label', `负面冲突占比（${neg}%）`);
    }
    const readout = el.querySelector('#fd_ratio_readout');
    if (readout) {
      readout.innerHTML = `<strong class="fd-ratio-readout-neg">${neg}%</strong><span class="fd-ratio-readout-pos"> · 正面 ${100 - neg}%</span>`;
    }
    for (const chip of el.querySelectorAll('[data-fd-ratio-preset]')) {
      const value = Number(chip.getAttribute('data-fd-ratio-preset'));
      const active = value === neg;
      chip.classList.toggle('fd-active', active);
      chip.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    for (const section of el.querySelectorAll('[data-fd-polarity-section]')) {
      const polarity = section.getAttribute('data-fd-polarity-section');
      const silent = polarity === 'positive' ? neg >= 100 : neg <= 0;
      section.setAttribute('data-fd-silent', silent ? 'true' : 'false');
      const meta = section.querySelector('[data-fd-polarity-meta]');
      if (meta) meta.innerHTML = polarityMetaHtml(polarity, neg, modules, blocks, isLocked);
    }
  }

  /** 三态场景门控局部同步：切按钮高亮，再刷新模块静默角标（保留权重与滚动）。 */
  function patchAudienceDom() {
    const el = panelEl;
    if (!el) return;
    const mode = normalizeAudienceMode(getChatState()?.dailyAudienceMode, 'duo');
    for (const btn of el.querySelectorAll('[data-fd-audience]')) {
      const active = normalizeAudienceMode(btn.getAttribute('data-fd-audience'), 'duo') === mode;
      btn.classList.toggle('fd-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    patchWeightDom();
  }

  /**
   * 权重变化后的局部同步：只更新 chip 状态/徽标、分组计数、权重池汇总、占比条与预设高亮。
   * 绝不重建整棵 DOM，因此滚动位置、折叠状态、展开分组与焦点全部原地保留。
   */
  function patchWeightDom() {
    const el = panelEl;
    if (!el) return;
    const gs = getGlobalSettings();
    const cs = getChatState();
    const blocks = cs.blocks || {};
    const modules = dailyModuleCatalog();
    const isLocked = (id) => isModuleLocked(gs, id);
    const audienceMode = normalizeAudienceMode(cs.dailyAudienceMode, 'duo');
    const storedEntries = modules.map((mod) => ({
      mod,
      weight: blocks[mod.id] === 'x3' ? 3 : blocks[mod.id] === 'x2' ? 2 : blocks[mod.id] === 'x1' ? 1 : 0,
    })).filter((x) => x.weight > 0);
    const activeEntries = storedEntries.filter((x) => !isLocked(x.mod.id));
    const totalWeight = activeEntries.reduce((sum, x) => sum + x.weight, 0);
    const isRandomMode = storedEntries.length === 0;
    const doc = el.ownerDocument || document;

    for (const chip of el.querySelectorAll('[data-fd-mod]')) {
      const id = chip.getAttribute('data-fd-mod');
      const mod = modules.find((m) => m.id === id);
      if (!mod) continue;
      const state = blocks[id] || 'off';
      const weight = state === 'x3' ? 3 : state === 'x2' ? 2 : state === 'x1' ? 1 : 0;
      const locked = isLocked(id);
      const aud = moduleAudience(mod);
      const restrictedLabel = audienceRestrictionLabel(aud, audienceMode);
      const restricted = Boolean(restrictedLabel);
      chip.setAttribute('data-fd-state', state);
      chip.classList.toggle('fd-theme-locked', locked);
      chip.classList.toggle('fd-theme-quiet', restricted);
      chip.setAttribute('title', `${mod.name}（左键 关→×1→×2→×3 · 右键/长按屏蔽）${locked ? ' · 题材锁锁定中' : ''}${restricted ? ` · 当前场景${restrictedLabel}，保留权重但不抽选` : ''}`);

      let audBadge = chip.querySelector('[data-fd-audience-badge]');
      if (!audBadge) {
        audBadge = doc.createElement('span');
        audBadge.className = 'fd-theme-audience';
        audBadge.setAttribute('data-fd-audience-badge', id);
        const x2Badge = chip.querySelector('[data-fd-x2]');
        const lockEl = chip.querySelector('.fd-theme-lock');
        if (x2Badge) chip.insertBefore(audBadge, x2Badge);
        else if (lockEl) chip.insertBefore(audBadge, lockEl);
        else chip.appendChild(audBadge);
      }
      audBadge.textContent = restrictedLabel;
      audBadge.hidden = !restricted;

      let badge = chip.querySelector('[data-fd-x2]');
      if (weight >= 2) {
        if (!badge) {
          badge = doc.createElement('span');
          badge.className = 'fd-theme-badge';
          badge.setAttribute('data-fd-x2', id);
          badge.setAttribute('title', '点击降权');
          badge.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            toggleBlock(id, true);
          });
          const lockEl = chip.querySelector('.fd-theme-lock');
          if (lockEl) chip.insertBefore(badge, lockEl); else chip.appendChild(badge);
        }
        badge.textContent = `×${weight}`;
      } else if (badge) {
        badge.remove();
      }

      let lockEl = chip.querySelector('.fd-theme-lock');
      if (locked && !lockEl) {
        lockEl = doc.createElement('span');
        lockEl.className = 'fd-theme-lock';
        lockEl.textContent = '🔒';
        chip.appendChild(lockEl);
      } else if (!locked && lockEl) {
        lockEl.remove();
      }
    }

    const titleByGroup = new Map(MODULE_DOMAIN_GROUPS.map((group) => [group.domain, group.title]));
    titleByGroup.set('custom', '✨ 自定义扩展');
    for (const groupEl of el.querySelectorAll('.fd-theme-group[data-fd-group]')) {
      const groupId = groupEl.getAttribute('data-fd-group');
      const sep = groupId.indexOf(':');
      const polarityKey = sep >= 0 ? groupId.slice(0, sep) : '';
      const domainKey = sep >= 0 ? groupId.slice(sep + 1) : groupId;
      const groupModules = modules.filter((mod) => {
        if (polarityKey && modulePolarity(mod) !== polarityKey) return false;
        return domainKey === 'custom'
          ? mod.category === 'custom'
          : mod.category !== 'custom' && mod.domain === domainKey;
      });
      const onCount = groupModules.filter((mod) => ['x1', 'x2', 'x3'].includes(blocks[mod.id]) && !isLocked(mod.id)).length;
      const lockedCount = groupModules.filter((mod) => isLocked(mod.id)).length;
      const titleEl = groupEl.querySelector('.fd-theme-group-title');
      if (titleEl) titleEl.textContent = `${titleByGroup.get(domainKey) || domainKey} · ${onCount}/${groupModules.length}${lockedCount ? ` · 🔒${lockedCount}` : ''}`;
    }

    const summaryText = activeEntries.length === 0
      ? `生效 0/${modules.length}${storedEntries.length ? ` · 已设 ${storedEntries.length}（被锁 ${storedEntries.length}）` : ' · 点题材标签开始'}`
      : `生效 ${activeEntries.length}/${modules.length}${storedEntries.length > activeEntries.length ? ` · 🔒${storedEntries.length - activeEntries.length}` : ''} · ${activeEntries.slice(0, 2).map((x) => `${x.mod.short}×${x.weight}`).join(' · ')}${activeEntries.length > 2 ? ' …' : ''}`;
    const poolTitle = el.querySelector('.fd-theme-pool-title');
    if (poolTitle) poolTitle.textContent = `题材权重池 · ${summaryText}`;
    const ratio = el.querySelector('.fd-ratio-bar');
    if (ratio) {
      ratio.innerHTML = activeEntries.length > 0
        ? activeEntries.map(({ mod, weight }) => {
          const pct = Math.round((weight / totalWeight) * 100);
          return `<div class="fd-ratio-seg" style="width:${(weight / totalWeight) * 100}%;background:${mod.color};" title="${escapeHtml(mod.name)} ${pct}%"></div>`;
        }).join('')
        : '<div class="fd-ratio-seg" style="width:100%;background:var(--fd-border);opacity:0.45;" title="尚无启用题材：点任一题材标签即刻开始"></div>';
    }

    const presets = [...(getRuntimeData()?.diceAndPresets?.presets || [])];
    for (const chip of el.querySelectorAll('[data-fd-preset]')) {
      const key = chip.getAttribute('data-fd-preset');
      const preset = presets.find((p) => p.id === key || p.name === key);
      const active = Boolean(preset && ((preset.id && cs.activePresetId === preset.id) || (preset.isFullRandom && isRandomMode)));
      chip.classList.toggle('fd-active', active);
    }
    patchPolarityDom();
  }

  function afterWeightMutation() {
    // 其它 UI（顶栏胶囊等）需要同步，但微面板自身用局部更新，绝不整页重绘。
    onStateChanged?.({ skipMicroPanel: true });
    patchWeightDom();
  }

  let launcherPaceMode = null;
  let launcherRemindInterval = null;
  let launcherSandboxPhases = ['P1', 'P2', 'P3', 'P4'];
  let launcherFromConcluded = false;
  let launcherShowRefs = false;
  let gravityRefOffset = 0;
  let launcherError = '';
  let arcThemePickerOpen = false;
  let arcThemeSearch = '';
  let arcThemeFamily = 'all';
  let arcSkeletonPickerOpen = false;
  let arcBlueprintPickerOpen = false;
  let arcBlueprintCategory = 'all';
  let selectedBlueprintId = '';
  let cancelArcConfirm = false;
  let earlyFinaleConfirm = false;
  // 题材权重池折叠状态：null / true = 展开（默认常开，任何预设都不再自动折叠）；false = 用户手动收起。
  let themePoolOpen = null;
  // 最近点过的多元引擎：白话举例条实时展示它，解决手机端无 hover。
  // 命运骰 Tab：优劣势/修正抽屉与本次手操目标轨。
  let diceAdvancedOpen = false;
  let diceRollTarget = 'player';
  let swipeTipText = '';
  let lastAnchorEl = null;
  let documentListenersBound = false;
  // v1.4.2：日常预览取消后的 6 秒撤回提示（纯 UI 状态，不落盘）。
  let dailyUndoPromptUntil = 0;
  let dailyUndoPromptTimer = null;
  // 长按屏蔽的时间兜底：长按会触发重渲染，旧按钮节点已脱链，
  // 光靠闭包里的 longPressed 拦不住落在新节点上的那次 click。
  let suppressClickUntil = 0;
  let panelResizeObserver = null;
  let windowResizeHandler = null;
  let visualViewportHandler = null;
  let keyboardGuard = null;
  let safeTextGuard = null;
  let rangeTickCleanups = [];
  const debouncedArcThemeSearch = debounce(() => {
    if (isOpen && panelEl) render();
  }, 180);
  const getChatId = () => {
    try { return host?.getContext?.()?.chatId || 'default'; } catch { return 'default'; }
  };
  const gravityDraftSaver = createDebouncedDraftSaver(getChatId, 'arc_launcher_gravity', 200);
  let borrowModulePickerOpen = false;
  // 同会话记忆：关闭再打开时回到上次停留的 Tab；openLauncher 会强制切到「故事链」。
  let rememberedTab = 'vibe';
  let activeTab = 'vibe';
  // 上一次真正绘制的 Tab：用于区分「同 Tab 重渲染保留滚动位置」与「切 Tab 归零」。
  let lastRenderedTab = null;

  function clearRangeTicks() {
    for (const cleanup of rangeTickCleanups) {
      try { cleanup?.(); } catch { /* noop */ }
    }
    rangeTickCleanups = [];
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
    if (keyboardGuard) {
      keyboardGuard.destroy();
      keyboardGuard = null;
    }
  }

  function bindMicroPanelEscapeLayer() {
    escapeUnsubscribe?.();
    escapeUnsubscribe = registerEscapeLayer('micro-panel', close);
  }

  function close() {
    escapeUnsubscribe?.();
    escapeUnsubscribe = null;
    isOpen = false;
    snoozeMenuOpen = false;
    mobileToolsOpen = false;
    cancelArcConfirm = false;
    earlyFinaleConfirm = false;
    arcThemePickerOpen = false;
    arcSkeletonPickerOpen = false;
    arcBlueprintPickerOpen = false;
    debouncedArcThemeSearch.cancel();
    clearRangeTicks();
    detachPositionObservers();
    microWindow?.destroy?.();
    microWindow = null;
    if (panelEl) panelEl.style.display = 'none';
    onOverlayVisibilityChanged?.();
  }

  // 微面板关闭后再开工作台时，按钮已隐藏；先把焦点交给仍可见的胶囊入口，
  // 工作台即可把它记为 restoreFocusEl，关闭时焦点回到可操作的可见控件。
  function focusPaletteAfterClose() {
    const trigger = typeof document !== 'undefined' ? document.querySelector?.('.fd-mes-palette') : null;
    trigger?.focus?.({ preventScroll: true });
  }

  function clearDailyUndoPrompt() {
    dailyUndoPromptUntil = 0;
    if (dailyUndoPromptTimer) {
      clearTimeout(dailyUndoPromptTimer);
      dailyUndoPromptTimer = null;
    }
  }

  function armDailyUndoPrompt() {
    const history = typeof lifecycle.getDailyPreviewHistory === 'function'
      ? lifecycle.getDailyPreviewHistory()
      : [];
    if (!history.length) return;
    dailyUndoPromptUntil = Date.now() + 6000;
    if (dailyUndoPromptTimer) clearTimeout(dailyUndoPromptTimer);
    dailyUndoPromptTimer = setTimeout(() => {
      dailyUndoPromptUntil = 0;
      dailyUndoPromptTimer = null;
      if (isOpen && panelEl && panelEl.style.display !== 'none') render();
    }, 6000);
    // Node 测试环境不因这个提示定时器而挂住进程。
    dailyUndoPromptTimer?.unref?.();
  }

  function cancelDailyPreviewFromUi() {
    const cancelled = lifecycle.cancelArmedDaily();
    if (cancelled) armDailyUndoPrompt();
    onStateChanged?.();
    render();
  }

  function undoDailyPreviewFromUi() {
    if (typeof lifecycle.undoDailyPreview !== 'function') return;
    const restored = lifecycle.undoDailyPreview();
    if (!restored) return;
    clearDailyUndoPrompt();
    onStateChanged?.();
    render();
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
    if (panelEl && !keyboardGuard) {
      keyboardGuard = bindMobileKeyboardGuard(panelEl);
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
    if (microWindow?.isActive?.()) {
      panelEl.style.display = 'flex';
      panelEl.style.visibility = 'visible';
      return;
    }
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
    const isNarrowMobile = vw <= 768;
    if (isNarrowMobile) {
      // 移动端绝不因中段锚点将面板锁死在半屏：默认享有完整安全可用高度，
      // 软键盘避让由 bindMobileKeyboardGuard 的 .fw-kb-open 状态机独立控制。
      top = margin;
      maxH = Math.max(240, vh - margin * 2);
      panelEl.style.left = '0px';
      panelEl.style.width = '100vw';
      panelEl.style.maxWidth = '100vw';
      panelEl.style.top = `${margin}px`;
      panelEl.style.bottom = 'auto';
      panelEl.style.maxHeight = `${Math.round(maxH)}px`;
      panelEl.style.removeProperty?.('height');
      panelEl.style.visibility = 'visible';
      keyboardGuard?.update?.();
      return;
    }
    panelEl.style.removeProperty?.('width');
    panelEl.style.removeProperty?.('max-width');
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
    const appliedMaxHeight = Math.min(maxH, vh - 16);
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
    panelEl.addEventListener('click', (e) => {
      if (handleFontScaleQuickClick(e, fontScale)) e.stopPropagation?.();
    });
    safeTextGuard?.destroy?.();
    safeTextGuard = attachSafeTextDelegation(panelEl, {
      allowEscape: true,
      onCompositionEnd: (ev) => {
        if (ev?.target?.id === 'fd_arc_theme_search') {
          arcThemeSearch = ev.target.value;
          debouncedArcThemeSearch();
        } else if (ev?.target?.id === 'fd_arc_gravity') {
          launcherGravity = ev.target.value;
          gravityDraftSaver.schedule(launcherGravity);
          updateLauncherGate(panelEl);
        }
      },
    });

    // 延迟到下一轮事件循环再挂载外部点击监听：打开面板的那一次 click 不会再把它同帧关掉。
    if (!documentListenersBound) {
      documentListenersBound = true;
      setTimeout(() => {
        document.addEventListener('click', (e) => {
          if (!isOpen || !panelEl) return;
          // 桌面可拖浮窗模式下，外部点击（包括背后聊天）不关闭面板。
          if (typeof window !== 'undefined' && Number(window.innerWidth) >= 769) return;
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
          if (e.target.closest?.('.fd-hand-popover')) return;
          if (e.target.closest?.('.fd-prompt-inspector')) return;
          if (e.target.closest?.('.fd-prompt-inspector-backdrop')) return;
          if (e.target.closest?.('.fd-empty-entry')) return;
          close();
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
    if (!ensureWeightsEditable()) return;
    const globalSettings = getGlobalSettings();
    const chatState = getChatState();
    const modules = dailyModuleCatalog();
    // 题材安全锁：预设只改未上锁题材，锁单内的原始权重原样保留（无损）。
    const lockedSnapshot = {};
    for (const m of modules) {
      if (isModuleLocked(globalSettings, m.id)) lockedSnapshot[m.id] = chatState.blocks[m.id];
    }

    for (const m of modules) {
      chatState.blocks[m.id] = 'off';
    }
    if (preset.isFullRandom) {
      // 全随机 = 透明批量赋值：绝不忽略用户权重去走黑盒安全池。
      // 题材锁开：锁单内题材保持原值；锁关：全部官方+自定义题材 ×1。
      for (const m of modules) {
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
    afterWeightMutation();
  }

  function toggleBlock(modId, makeX2 = false) {
    if (!ensureWeightsEditable()) return;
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
    afterWeightMutation();
  }

  function toggleBlockBlacklist(modId) {
    if (!ensureWeightsEditable()) return;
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
    afterWeightMutation();
  }

  function buildLauncherSetup(globalSettings) {
    const skeleton = (getRuntimeData()?.storyLexicon?.skeletons || []).find((item) => item.id === launcherSkeletonId);
    const endingTone = launcherEndingTone || skeleton?.defaultEndingTone || 'return_normal';
    return {
      arcGravity: String(launcherGravity || '').trim(),
      selectedThemes: launcherThemes.map((theme) => ({ id: theme.id, primary: theme.primary === true })),
      skeletonId: launcherSkeletonId,
      twistEnabled: launcherTwistEnabled ?? (globalSettings.arcTwistEnabled !== false),
      undercurrentMode: launcherUndercurrentMode === true,
      preferredTwistLifecycle: launcherPreferredTwistLifecycle || 'mid_ambush',
      endingTone,
      paceMode: launcherPace(globalSettings),
      remindInterval: launcherRemind(globalSettings),
      sandboxPhases: launcherSandboxPhases.slice(),
    };
  }

  function handleStartArc() {
    const globalSettings = getGlobalSettings();
    const chatState = getChatState();
    const runtimeData = getRuntimeData();
    const lexicon = runtimeData?.storyLexicon || null;
    const setup = buildLauncherSetup(globalSettings);
    launcherError = '';
    try {
      const domainContext = resolveDomainContext(globalSettings, chatState, runtimeData);
      const isSolo = domainContext?.isPureSolo === true;
      const check = validateArcSetup({ setup, lexicon, globalSettings, dailyIsPureSolo: isSolo });
      if (!check.ok) {
        launcherError = check.message || check.errors?.[0]?.message || '起幕条件不完整。';
        if (isOpen) render();
        return;
      }
      startArc({
        chatState,
        globalSettings,
        setup,
        lexicon,
        dailyIsPureSolo: isSolo,
      });
      resetLauncherDraft();
      gravityDraftSaver.clear();
      rememberedTab = 'arc';
      saveChatState(host);
      saveGlobalSettings(host);
      onStateChanged?.();
      if (isOpen) render();
    } catch (err) {
      launcherError = err instanceof ArcSetupError || err?.message ? (err.message || '起幕失败。') : '起幕失败。';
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
    const lastReport = typeof lifecycle.getLastTurnReport === 'function' ? lifecycle.getLastTurnReport() : null;
    const hasPrompt = Boolean(lastReport && (lastReport.composedPrompt || lastReport.rawCue || lastReport.deliveryCheck?.appendedTail || lastReport.status === 'injected'));
    const displayMode = globalSettings.uiDisplayMode || 'floor';
    const displayIcon = displayMode === 'floating' ? '📌' : '🫧';
    const displayTitle = displayMode === 'floating'
      ? '切回楼层胶囊模式'
      : '切到悬浮窗模式（手机/美化推荐）';
    return `
      <div class="fd-l1-header${mobileToolsOpen ? ' fd-tools-expanded' : ''}">
        <div class="fd-l1-title-group">
          <span class="fd-l1-status-label">🎭 ${t('l1.title')}</span>
          <span class="fd-scope-badge">${t('l1.scope.chat')}</span>
        </div>
        <div class="fd-l1-tools">
          <button type="button" class="fd-btn fd-mini-chip fd-inspector-entry" id="fd_open_prompt_inspector" title="打开四轨导演总令检视器（上轮实际发送 / 下轮实时预览）">📥 <span class="fd-inspector-label-full">总体注入</span><span class="fd-inspector-label-short">注入</span><span class="fd-inspector-dot${hasPrompt ? ' fd-on' : ''}"></span></button>
          <div class="fd-l1-tools-secondary" id="fd_l1_tools_secondary">
            <button type="button" class="fd-switch" id="fd_main_switch" role="switch" aria-checked="${globalSettings.enabled ? 'true' : 'false'}" title="${APP_DISPLAY_NAME} 总开关"></button>
            <button type="button" class="fd-btn fd-icon-btn${chatState.snoozeTurns > 0 ? ' fd-active' : ''}" id="fd_btn_snooze" title="休眠倒计时">${snoozeLabel}</button>
            <button type="button" class="fd-btn fd-icon-btn${chatState.blindMode ? ' fd-active' : ''}" id="fd_btn_blind" title="${chatState.blindMode ? '盲抽模式已开启（防剧透）' : '盲抽模式已关闭'}">${chatState.blindMode ? '🙈' : '👁️'}</button>
            <button type="button" class="fd-btn fd-icon-btn" id="fd_btn_display_mode" title="${displayTitle}" aria-label="${displayTitle}">${displayIcon}</button>
            ${fontScaleQuickHtml()}
          </div>
          <button type="button" class="fd-btn fd-icon-btn" id="fd_btn_workbench" title="打开工作台（设置 / API / 试抽）">⚙️</button>
          <button type="button" class="fd-btn fd-icon-btn fd-mobile-tools-btn${mobileToolsOpen ? ' fd-active' : ''}" id="fd_btn_mobile_tools" title="展开更多快捷工具与字号调节" aria-label="更多工具" aria-expanded="${mobileToolsOpen ? 'true' : 'false'}">⋯</button>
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
    const gates = resolvePromptGates({ globalSettings, chatState });
    const snoozed = Number(chatState.snoozeTurns) > 0;

    if (inFlight) chips.push('<span class="fd-preview-chip fd-active">⏳ 命运演算中…</span>');
    if (gates.disabled) chips.push(chip('vibe', 'fd-muted', `⏸ ${t('l1.preview.disabled')}`));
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

  /** 手机窄屏（<=768px）判定：首开只保留 1 条精简新手引导卡，且引导不放固定头部。 */
  function isMobileCompactViewport() {
    return typeof window !== 'undefined' && Number(window.innerWidth) <= 768;
  }

  /** 3 步上手内容：桌面完整卡与手机精简卡共用，避免两处文案漂移。 */
  function buildOnboardStepsHtml() {
    return `<ol class="fd-onboard-steps">
            <li><strong>直接发消息</strong>：默认随机盲盒触发，回复落地后再揭晓本轮彩蛋。</li>
            <li><strong>想提前定调</strong>：点顶栏卡片或骰子旁的 <code>🔄</code> 随时手抽下轮，不满意重抽或点 <code>✕</code> 取消。</li>
            <li><strong>跑长线剧本</strong>：切到「故事链」，填写主题、选至少 1 个题材与结构骨架即可零 API 开拍；手牌小气泡随时看牌、换牌、加戏。</li>
          </ol>`;
  }

  /**
   * 手机端一次性轻提示：仅在窄屏 + 楼层模式 + 未关闭时出现。
   * 两个按钮都会写入 mobileFloatTipDismissed，保证永不再打扰。
   * 注：<=768px 时 doRender 走精简引导分支，不再把本提示塞进固定头部。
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
    const armedPolarityHtml = (cue) => {
      let polarity = normalizePolarity(cue?.turnPolarity, '*');
      if (polarity === '*') {
        const mod = dailyModuleCatalog().find((item) => item.id === cue?.moduleId);
        polarity = mod ? modulePolarity(mod) : '*';
      }
      if (polarity !== 'positive' && polarity !== 'negative') return '';
      return `<span class="fd-armed-preview-polarity fd-pol-${polarity}" data-fd-armed-polarity="${polarity}">${polarity === 'positive' ? '☀️ 正面' : '⚡ 负面'}</span>`;
    };
    const historyCount = typeof lifecycle.getDailyPreviewHistory === 'function'
      ? lifecycle.getDailyPreviewHistory().length
      : 0;
    const showUndoPrompt = !armedDaily && Date.now() < dailyUndoPromptUntil && historyCount > 0;
    if (!armedDaily && !armedInfo && !armedEventInfo && !showUndoPrompt) return '';
    const busyNote = inFlight
      ? '<div class="fd-armed-preview-busy">⏳ 本轮演算中 · 已使用挂起；此处改动只影响下一轮</div>'
      : '';
    const undoPrompt = showUndoPrompt
      ? `<div class="fd-daily-undo-prompt" id="fd_daily_undo_prompt" role="status">已取消预览 · <button type="button" class="fd-daily-undo-inline" id="fd_preview_daily_undo_inline">↩️ 撤回</button></div>`
      : '';

    const borrowScope = typeof lifecycle.getDailyBorrowScope === 'function'
      ? lifecycle.getDailyBorrowScope()
      : 'selected';
    const borrowPickerHtml = borrowModulePickerOpen
      ? `<div class="fd-borrow-mod-picker" id="fd_borrow_mod_picker">${dailyModuleCatalog().filter((m) => !isModuleLocked(globalSettings, m.id)).map((m) => `<button type="button" class="fd-btn fd-mini-chip fd-borrow-mod-item" data-fd-borrow-mod="${escapeHtml(m.id)}">${escapeHtml(`${m.icon || '🃏'} ${m.short || m.name}`)}</button>`).join('')}</div>`
      : '';
    const dailyCard = armedDaily
      ? `
        <div class="fd-armed-preview fd-armed-preview-daily" data-fd-armed-kind="daily">
          <div class="fd-armed-preview-controls">
            <button type="button" class="fd-btn fd-mini-chip" id="fd_preview_daily_reroll">🔄 重抽</button>
            <button type="button" class="fd-btn fd-mini-chip fd-btn-ghost fd-preview-undo" id="fd_preview_daily_undo" ${historyCount > 0 ? '' : 'disabled'} title="${historyCount > 0 ? '恢复上一条挂起预览' : '暂无上一条'}">↩️ 上一条</button>
            <span class="fd-armed-preview-spacer" aria-hidden="true"></span>
            <button type="button" class="fd-btn fd-mini-chip fd-btn-ghost fd-preview-close" id="fd_preview_daily_cancel" title="取消当前挂起" aria-label="取消当前挂起">✕</button>
          </div>
          <div class="fd-armed-preview-body">
            <div class="fd-borrow-bar" id="fd_daily_borrow_bar">
              <div class="fd-borrow-scope" role="group" aria-label="借抽作用域">
                <button type="button" class="fd-borrow-chip${borrowScope === 'selected' ? ' fd-active' : ''}" data-fd-borrow-scope="selected" aria-pressed="${borrowScope === 'selected' ? 'true' : 'false'}" title="只在当前已开启权重模块中抽取">🎯 已选池</button>
                <button type="button" class="fd-borrow-chip${borrowScope === 'all' ? ' fd-active' : ''}" data-fd-borrow-scope="all" aria-pressed="${borrowScope === 'all' ? 'true' : 'false'}" title="跨全库借抽（仅影响手动重抽，不改写模块权重）">🌐 全库借抽</button>
              </div>
              <button type="button" class="fd-borrow-chip" id="fd_borrow_mod_toggle" aria-expanded="${borrowModulePickerOpen ? 'true' : 'false'}" title="临时挑任意模块单抽 1 条（不改权重）">📂 挑模块</button>
            </div>
            ${borrowPickerHtml}
            <div class="fd-armed-preview-head">
              <span class="fd-armed-preview-title">🎴 下轮日常 · <strong>${escapeHtml(armedDaily.title || '已挂起')}${Array.isArray(armedDaily.items) && armedDaily.items.length > 1 ? ` +${armedDaily.items.length - 1}` : ''}</strong></span>
              <span class="fd-armed-preview-tag">${escapeHtml(armedDaily.moduleIcon || '🃏')} ${escapeHtml(armedDaily.moduleName || '')}${armedDaily.intensity ? ` · ${escapeHtml(armedDaily.intensity)}` : ''}</span>
            </div>
            <div class="fd-armed-preview-cue">${armedPolarityHtml(armedDaily)}${escapeHtml(armedDaily.cue || '')}</div>
            ${dailyItemsListHtml(armedDaily.items)}
            ${armedDailyExtraHtml(armedDaily)}
            ${armedDaily.lens?.name ? `<div class="fd-armed-preview-lens">🎯 副透镜 · ${escapeHtml(armedDaily.lens.name)}${armedDaily.lens.guide ? `：${escapeHtml(armedDaily.lens.guide)}` : ''}</div>` : ''}
          </div>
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

    return `<div class="fd-armed-zone" id="fd_armed_zone">${busyNote}${undoPrompt}${dailyCard}${diceCard}${eventCard}</div>`;
  }

  function buildNoticesHtml({ globalSettings }) {
    const notices = [];
    if (globalSettings.firstHintDismissed === false) {
      notices.push(`
        <div class="fd-notice fd-notice-muted fd-onboard-card" data-fd-notice="hint">
          <div class="fd-onboard-head">
            <span class="fd-onboard-title">🚀 3 步上手</span>
            <button type="button" class="fd-btn fd-mini-chip fd-onboard-btn" id="fd_onboard_ok">${t('l1.notice.gotIt')}</button>
          </div>
          ${buildOnboardStepsHtml()}
          <div class="fd-onboard-foot">${t('l1.notice.firstHint')}</div>
        </div>`);
    }
    return notices.join('');
  }

  /**
   * 手机窄屏首开引导：只保留 1 条精简、可收起/可关闭的卡片，由 doRender 放到
   * 可滚动主体 `.fd-l1-body` 顶部（不进固定头部 `.fd-l1-top`）。
   * - 3 步详情默认收起（原生 <details>），首屏只占标题行 + 一行摘要；
   * - 关闭按钮沿用 `#fd_onboard_ok`，继续走既有「写入 firstHintDismissed」逻辑；
   * - 与 buildNoticesHtml 的桌面完整卡按视口互斥，不会同时出现两个同名 id。
   */
  function buildMobileOnboardHtml(globalSettings) {
    if (!isMobileCompactViewport()) return '';
    if (globalSettings.firstHintDismissed !== false) return '';
    return `
      <div class="fd-notice fd-notice-muted fd-onboard-card fd-mobile-onboard" data-fd-notice="hint" data-fd-onboard-variant="mobile">
        <div class="fd-onboard-head fd-mobile-onboard-head">
          <span class="fd-onboard-title">🚀 3 步上手</span>
          <button type="button" class="fd-btn fd-mini-chip fd-onboard-btn" id="fd_onboard_ok">${t('l1.notice.gotIt')}</button>
        </div>
        <details class="fd-mobile-onboard-detail">
          <summary class="fd-mobile-onboard-summary">直接发消息即盲盒触发；点开看 3 步</summary>
          ${buildOnboardStepsHtml()}
        </details>
      </div>`;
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
    const weightsLocked = globalSettings.dailyWeightsLocked === true;
    const negativeRatio = normalizeNegativeRatio(globalSettings.dailyNegativeRatio);
    const audienceMode = normalizeAudienceMode(chatState.dailyAudienceMode, 'duo');
    const audienceOptions = [
      { value: 'solo', label: '🌙 独处', title: '独处：仅放行独处可用的模块，其余模块保留权重但静默' },
      { value: 'duo', label: '👥 双人', title: '双人：放行独处可用与需双人的模块，屏蔽群像多角色卡' },
      { value: 'group', label: '🎭 群像', title: '群像：全部放行' },
    ];
    const audienceSegHtml = `<div class="fd-segmented fd-segmented-sm fd-audience-seg" data-fd-audience-seg="1" role="group" aria-label="场景人数门控">${audienceOptions.map((option) => {
      const active = audienceMode === option.value;
      return `<button type="button" class="fd-segmented-item${active ? ' fd-active' : ''}" data-fd-audience="${option.value}" aria-pressed="${active ? 'true' : 'false'}" title="${escapeHtml(option.title)}">${escapeHtml(option.label)}</button>`;
    }).join('')}</div>`;
    const ratioPresetsHtml = [
      { value: 0, label: '纯甜 0%', title: '纯甜：100% 正面，绝不抽负面' },
      { value: 20, label: '微辣 20%', title: '微辣（默认）：正面 80% / 负面 20%' },
      { value: 40, label: '拉扯 40%', title: '拉扯：正面 60% / 负面 40%' },
      { value: 70, label: '高压 70%', title: '高压：正面 30% / 负面 70%' },
    ].map((preset) => {
      const active = negativeRatio === preset.value;
      return `<button type="button" class="fd-ratio-preset${active ? ' fd-active' : ''}" data-fd-ratio-preset="${preset.value}" aria-pressed="${active ? 'true' : 'false'}" title="${escapeHtml(preset.title)}">${escapeHtml(preset.label)}</button>`;
    }).join('');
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
    const trackIsOn = (trackKey) => (trackKey === 'vectors'
      ? globalSettings.dailyVectorEnabled !== false
      : subs[trackKey] !== false);
    const allTracksOff = DAILY_TRACKS.every((track) => !trackIsOn(track.key));
    // 每张卡完全自包含：独立 Toggle + 内嵌 step=1 滑块 + 可编辑数字框（无共享底部调参栏）。
    const trackCardsHtml = DAILY_TRACKS.map((track) => {
      const isVector = track.key === 'vectors';
      const on = trackIsOn(track.key);
      const value = isVector
        ? Math.max(0, Math.min(100, Math.round(Number(globalSettings.dailyVectorChance ?? 50))))
        : Math.round((Number(rates[track.key]) || 0) * 100);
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
      <div class="fd-tab-pane${weightsLocked ? ' fd-weights-locked' : ''}" data-fd-pane="vibe">
        <div class="fd-tab-title-row fd-daily-title-row">
          <span class="fd-tab-title">🎭 日常微导演</span>
          <div class="fd-daily-head-actions">
            <button type="button" class="fd-lock-pill${lockOn ? ' fd-on' : ''}" data-fd-lock-toggle="1" title="题材安全锁：锁住的题材在运行时权重视为 0，但绝不改动你设的 ×1/×2/×3">${lockOn ? `🔒 题材锁 (${lockedCount})` : '🔓 题材锁'}</button>
            <button type="button" class="fd-lock-gear" data-fd-lock-config="1" title="自定义锁单" aria-label="自定义锁单">⚙</button>
            <button type="button" class="fd-btn fd-mini-chip${chatState.skipNextTurn ? ' fd-btn-warn' : ''}" id="fd_btn_skip_next">⏭️ ${chatState.skipNextTurn ? '已跳过' : '跳过下轮'}</button>
            <button type="button" class="fd-btn fd-mini-chip fd-daily-toggle-pill${dailyOn ? ' fd-btn-primary fd-on' : ''}" id="fd_btn_daily_toggle" aria-pressed="${dailyOn ? 'true' : 'false'}" title="日常微导演独立开关（与骰点、故事链互不误伤）"><span class="fd-daily-toggle-dot"></span>${dailyOn ? '开' : '关'}</button>
          </div>
        </div>
        <div class="fd-daily-control-card" id="fd_daily_control_card">
          <div class="fd-daily-gate-row" id="fd_daily_gate_row">
            <div class="fd-daily-gate-left">
              <span class="fd-daily-control-label">场景门控</span>
              ${audienceSegHtml}
            </div>
            <button type="button" class="fd-weight-lock-pill${weightsLocked ? ' fd-locked' : ''}" id="fd_daily_weights_lock" aria-pressed="${weightsLocked ? 'true' : 'false'}" title="${weightsLocked ? '🛡️ 权重已锁：锁住比例尺与权重格防误触，点击解锁' : '🛡️ 权重未锁：点击锁定比例尺与权重格，防误触（不影响题材锁）'}">${weightsLocked ? '🛡️ 权重已锁' : '🛡️ 权重未锁'}</button>
          </div>
          <div class="fd-daily-divider" aria-hidden="true"></div>
          <div class="fd-daily-ratio-row" id="fd_daily_ratio_row">
            <div class="fd-ratio-head-row">
              <div class="fd-ratio-meta">
                <span class="fd-daily-control-label fd-ratio-title" title="控制日常每轮抽到负面板块的概率，剩余概率归正面板块">⚡ 负面冲突占比</span>
                <span class="fd-ratio-readout" id="fd_ratio_readout"><strong class="fd-ratio-readout-neg">${negativeRatio}%</strong><span class="fd-ratio-readout-pos"> · 正面 ${100 - negativeRatio}%</span></span>
              </div>
              <div class="fd-ratio-presets" role="group" aria-label="口味快捷配比">${ratioPresetsHtml}</div>
            </div>
            <div class="fd-ratio-slider-row">
              <span class="fd-ratio-side fd-ratio-side-min" id="fd_ratio_min_text">0%</span>
              <input type="range" class="fd-slider fd-ratio-slider" id="fd_negative_ratio" data-fd-ratio-slider="1" min="0" max="100" step="5" value="${negativeRatio}" style="--fd-fill:${negativeRatio}%" aria-label="负面冲突占比（${negativeRatio}%）">
              <span class="fd-ratio-side fd-ratio-side-max" id="fd_ratio_max_text">100%</span>
            </div>
          </div>
        </div>
        ${lockOn && lockedCount ? `<div class="fd-muted-note" id="fd_lock_note">🔒 题材锁已开启（${lockedCount} 个题材）：被锁题材灰显，运行时权重视为 0，原权重保留。</div>` : ''}
        <div class="fd-muted-note fd-weight-lock-note" id="fd_weight_lock_note" ${weightsLocked ? '' : 'hidden'}>🔒 权重已锁定：解锁后可调整题材权重（当前显示保持不变）</div>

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
          <div class="fd-section-title">🃏 本轮日常</div>
          ${inFlight ? `<div class="fd-muted-note">⏳ ${t('l1.daily.inFlight')}</div>` : ''}
          ${!report || report.status === 'never'
            ? `<div class="fd-muted-note">${t('l1.report.none')}</div>`
            : (report.dailySummary || report.summaryTitle || report.rawCue)
              ? `<div class="fd-muted-note">${escapeHtml(report.dailySummary || report.summaryTitle || '已注入')}${report.singleLens?.name ? ` · 🎯 ${escapeHtml(report.singleLens.name)}` : ''}</div>`
              : `<div class="fd-muted-note">${report.dailyDecisionMeta?.silence ? t('l1.daily.committedSilence') : t('l1.daily.committedEmpty')}</div>`}
          <div class="fd-row" style="justify-content:flex-start;">
            <button type="button" class="fd-link-btn" data-fd-open-inspector="1">📥 在「总体注入」查看完整总令 →</button>
          </div>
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

  // ---------- Tab 2：故事链（纯机械织布引擎 v2.0） ----------

  const ARC_SANDBOX_PHASE_NAMES = { P1: '起势', P2: '展开', P3: '拐点', P4: '余韵' };

  function hydrateLauncherDraftIfNeeded() {
    const chatId = getChatId();
    if (launcherGravityHydratedChatId === chatId) return;
    launcherGravityHydratedChatId = chatId;
    if (!String(launcherGravity || '').trim()) {
      const saved = String(loadDraft(chatId, 'arc_launcher_gravity') || '');
      if (saved) launcherGravity = saved;
    }
  }

  /** 起幕草稿复位：成功后或用户手动清空时调用；关闭面板本身不清空（重开自动恢复）。 */
  function resetLauncherDraft() {
    launcherGravity = '';
    launcherGravityHydratedChatId = getChatId();
    launcherThemes = [];
    launcherSkeletonId = '';
    launcherEndingTone = '';
    launcherPreferredTwistLifecycle = 'mid_ambush';
    launcherTwistEnabled = null;
    launcherUndercurrentMode = null;
    launcherPaceMode = null;
    launcherRemindInterval = null;
    launcherSandboxPhases = ['P1', 'P2', 'P3', 'P4'];
    launcherFromConcluded = false;
    launcherShowRefs = false;
    gravityRefOffset = 0;
    launcherError = '';
    arcThemePickerOpen = false;
    arcThemeSearch = '';
    arcThemeFamily = 'all';
    arcSkeletonPickerOpen = false;
    arcBlueprintPickerOpen = false;
    arcBlueprintCategory = 'all';
    selectedBlueprintId = '';
  }

  function arcLexicon(runtimeData) {
    return runtimeData?.storyLexicon || null;
  }

  function arcSkeletonOf(lexicon, id) {
    return (lexicon?.skeletons || []).find((item) => item.id === id) || null;
  }

  function arcModuleOf(lexicon, id) {
    return (lexicon?.modules || []).find((item) => item.id === id) || null;
  }

  function arcModuleLabel(lexicon, id) {
    const mod = arcModuleOf(lexicon, id);
    return mod ? `${mod.id} ${mod.name || mod.id}` : id;
  }

  function isSandboxSkeleton(skeleton) {
    return Boolean(skeleton && (skeleton.id === 'sk_sandbox' || skeleton.editable === true || skeleton.fixedBeats === '2-8'));
  }

  function launcherPace(globalSettings) {
    if (launcherPaceMode === 'compact' || launcherPaceMode === 'natural') return launcherPaceMode;
    return globalSettings?.arcDefaultPace === 'compact' ? 'compact' : 'natural';
  }

  function launcherRemind(globalSettings) {
    if (launcherRemindInterval !== null && launcherRemindInterval !== undefined) {
      return normalizeArcRemindInterval(launcherRemindInterval, ARC_REMIND_INTERVAL_DEFAULT);
    }
    return normalizeArcRemindInterval(globalSettings?.arcDefaultRemindInterval, ARC_REMIND_INTERVAL_DEFAULT);
  }

  /** 只更新提醒快捷胶囊与说明，不重绘整张表单（保留数字输入焦点）。 */
  function syncLauncherRemindUi(el, value) {
    if (!el) return;
    const normalized = normalizeArcRemindInterval(value, ARC_REMIND_INTERVAL_DEFAULT);
    for (const btn of el.querySelectorAll('[data-fd-arc-remind]')) {
      const active = Number(btn.getAttribute('data-fd-arc-remind')) === normalized;
      btn.classList.toggle('fd-btn-primary', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    const hint = el.querySelector('#fd_arc_remind_hint');
    if (hint) hint.textContent = formatRemindHint(normalized);
  }

  function paceHintText(pace) {
    return (ARC_PACE_COPY[pace] || ARC_PACE_COPY.natural).desc;
  }

  function endingToneOptions(lexicon) {
    const list = Array.isArray(lexicon?.endingTones) && lexicon.endingTones.length > 0
      ? lexicon.endingTones
      : ARC_ENDING_FALLBACK;
    return list.map((tone) => ({
      id: tone.id,
      label: `${tone.icon || ''} ${tone.name || tone.title || tone.id}`.replace(/\s+/g, ' ').trim(),
    }));
  }

  function endingToneLabel(lexicon, id) {
    const found = endingToneOptions(lexicon).find((tone) => tone.id === id);
    return found ? found.label : id;
  }

  function gravityReferences(lexicon) {
    const raw = Array.isArray(lexicon?.gravityReferences) ? lexicon.gravityReferences : [];
    return raw.map((item) => {
      if (typeof item === 'string') return { id: item, text: item, group: '', groupName: '' };
      return {
        id: item?.id || item?.text || '',
        text: item?.text || item?.title || '',
        group: item?.group || '',
        groupName: item?.groupName || '',
      };
    }).filter((item) => item.text);
  }

  function arcFamilies(lexicon) {
    if (Array.isArray(lexicon?.families) && lexicon.families.length > 0) {
      return lexicon.families.map((fam) => ({ id: fam.id, name: fam.name || fam.id }));
    }
    const map = new Map();
    for (const mod of lexicon?.modules || []) {
      const id = mod.family || mod.familyName || 'other';
      if (!map.has(id)) map.set(id, { id, name: mod.familyName || mod.family || '其他' });
    }
    return [...map.values()];
  }

  function missingLauncherFields(globalSettings) {
    const missing = [];
    if (!String(launcherGravity || '').trim()) missing.push('核心主题');
    if (launcherThemes.length === 0) missing.push('题材（至少 1 个）');
    if (launcherThemes.length > 0 && !launcherThemes.some((theme) => theme.primary === true)) missing.push('主核题材');
    if (launcherThemes.filter((theme) => theme.primary === true).length > 2) missing.push('主核题材最多 2 个');
    if (!launcherSkeletonId) missing.push('结构骨架');
    const lexicon = arcLexicon(getRuntimeData());
    const skeleton = arcSkeletonOf(lexicon, launcherSkeletonId);
    if (skeleton && isSandboxSkeleton(skeleton) && (launcherSandboxPhases.length < 2 || launcherSandboxPhases.length > 8)) {
      missing.push('自由积木（2–8 节）');
    }
    if (lexicon && (!Array.isArray(lexicon.modules) || lexicon.modules.length === 0)) missing.push('故事链词库');
    return missing;
  }

  function updateLauncherGate(el) {
    if (!el) return;
    const missing = missingLauncherFields(getGlobalSettings());
    const startBtn = el.querySelector('#fd_arc_start');
    if (startBtn) {
      const incomplete = missing.length > 0;
      startBtn.removeAttribute('disabled');
      startBtn.disabled = false;
      startBtn.classList?.toggle?.('is-incomplete', incomplete);
      startBtn.setAttribute('aria-disabled', incomplete ? 'true' : 'false');
    }
    const hint = el.querySelector('#fd_arc_missing_hint');
    if (hint) {
      hint.textContent = missing.length > 0 ? `还缺：${missing.join('、')}` : '条件齐备，可以开拍。';
      hint.classList.toggle('fd-arc-missing', missing.length > 0);
    }
    const stepGravity = el.querySelector('[data-fd-arc-step="gravity"]');
    if (stepGravity) {
      const done = Boolean(String(launcherGravity || '').trim());
      stepGravity.classList?.toggle?.('is-done', done);
      const badge = stepGravity.querySelector('.fd-arc-step-state');
      if (badge) badge.textContent = done ? '✓' : '○';
    }
  }

  function applySetupToForm(setup, { includeGravity = false } = {}) {
    if (!setup || typeof setup !== 'object') return;
    if (includeGravity && typeof setup.arcGravity === 'string') launcherGravity = setup.arcGravity;
    const incomingThemes = setup.selectedThemes || setup.themes;
    if (Array.isArray(incomingThemes)) {
      launcherThemes = incomingThemes
        .filter((theme) => theme && typeof theme.id === 'string')
        .map((theme) => ({ id: theme.id, primary: theme.primary === true }));
      if (launcherThemes.length > 0 && !launcherThemes.some((theme) => theme.primary)) launcherThemes[0].primary = true;
    }
    if (typeof setup.skeletonId === 'string') launcherSkeletonId = setup.skeletonId;
    if (typeof setup.endingTone === 'string' && setup.endingTone) launcherEndingTone = setup.endingTone;
    if (typeof setup.preferredTwistLifecycle === 'string') launcherPreferredTwistLifecycle = setup.preferredTwistLifecycle;
    if (typeof setup.twistEnabled === 'boolean') launcherTwistEnabled = setup.twistEnabled;
    if (typeof setup.undercurrentMode === 'boolean') launcherUndercurrentMode = setup.undercurrentMode;
    if (setup.paceMode === 'natural' || setup.paceMode === 'compact') launcherPaceMode = setup.paceMode;
    if (setup.remindInterval !== undefined && setup.remindInterval !== null && setup.remindInterval !== '') {
      launcherRemindInterval = normalizeArcRemindInterval(setup.remindInterval, ARC_REMIND_INTERVAL_DEFAULT);
    }
    if (Array.isArray(setup.sandboxPhases)) {
      launcherSandboxPhases = setup.sandboxPhases.map((phase) => (['P1', 'P2', 'P3', 'P4'].includes(phase) ? phase : 'P1')).slice(0, 8);
    }
  }

  function applyBlueprintToForm(blueprint, globalSettings) {
    if (!blueprint) return;
    const setup = buildSetupFromBlueprint(blueprint, {
      paceMode: launcherPace(globalSettings),
      remindInterval: launcherRemind(globalSettings),
      undercurrentMode: launcherUndercurrentMode === true,
    });
    if (!setup) return;
    selectedBlueprintId = blueprint.id || '';
    applySetupToForm(setup, { includeGravity: false });
    const lexicon = arcLexicon(getRuntimeData());
    const skeleton = arcSkeletonOf(lexicon, setup.skeletonId);
    if (isSandboxSkeleton(skeleton) && launcherSandboxPhases.length === 0) {
      launcherSandboxPhases = ['P1', 'P2', 'P3', 'P4'];
    }
    launcherError = '';
  }

  function buildGravityRefsHtml(lexicon) {
    const refs = gravityReferences(lexicon);
    const total = refs.length;
    if (total === 0) return '';
    const safeOffset = ((gravityRefOffset % total) + total) % total;
    const count = Math.min(3, total);
    const chips = Array.from({ length: count }, (_, idx) => refs[(safeOffset + idx) % total]).filter(Boolean);
    return `
      <div class="fd-arc-refs">
        <button type="button" class="fd-link-btn fd-arc-refs-toggle" id="fd_arc_gravity_refs_toggle" aria-expanded="${launcherShowRefs ? 'true' : 'false'}">没灵感？点选主轴参考 ${launcherShowRefs ? '▴' : '▾'}</button>
        ${launcherShowRefs ? `
          <div class="fd-arc-refs-body">
            <div class="fd-arc-refs-head">
              <span class="fd-muted-note">只填入主题输入框供你修改，不会自动开始，也不会被后台注入。</span>
              ${total > 3 ? '<button type="button" class="fd-btn fd-mini-chip" id="fd_arc_gravity_refs_shuffle">🎲 换一批</button>' : ''}
            </div>
            <div class="fd-arc-refs-chips">
              ${chips.map((ref) => `<button type="button" class="fd-arc-ref-chip" data-fd-gravity-ref="${escapeHtml(ref.id)}" title="${escapeHtml(ref.groupName || '')}">
                ${ref.groupName ? `<span class="fd-arc-ref-group">${escapeHtml(ref.groupName)}</span>` : ''}
                <span>${escapeHtml(ref.text)}</span>
              </button>`).join('')}
            </div>
          </div>` : ''}
      </div>`;
  }

  function buildThemePickerHtml(lexicon) {
    if (!arcThemePickerOpen) return '';
    const families = arcFamilies(lexicon);
    const query = String(arcThemeSearch || '').trim().toLowerCase();
    const modules = (lexicon?.modules || []).filter((mod) => {
      if (arcThemeFamily !== 'all' && (mod.family || 'other') !== arcThemeFamily) return false;
      if (!query) return true;
      const hay = `${mod.id} ${mod.name || ''} ${mod.familyName || ''} ${(mod.domains || []).join(' ')}`.toLowerCase();
      return hay.includes(query);
    });
    const selectedIds = new Set(launcherThemes.map((theme) => theme.id));
    const primaryNames = launcherThemes.filter((t) => t.primary).map((t) => arcModuleOf(lexicon, t.id)?.name || t.id);
    return `
      <div class="fd-arc-picker-overlay" id="fd_arc_theme_picker_overlay" role="dialog" aria-modal="true" aria-label="选择题材模块">
        <div class="fd-arc-picker-sheet fd-arc-picker-sheet-fixed" id="fd_arc_theme_picker">
          <div class="fd-arc-picker-fixed-top">
            <div class="fd-arc-picker-head">
              <strong>🎭 多选题材（至少 1 个，不限上限）</strong>
              <button type="button" class="fd-btn fd-btn-ghost fd-icon-btn fd-picker-close-btn" data-fd-arc-picker-close="theme" aria-label="关闭题材选择">✕</button>
            </div>
            <input type="search" class="fd-input" id="fd_arc_theme_search" value="${escapeHtml(arcThemeSearch)}" placeholder="搜索题材（名称 / 语义域）" autocomplete="off">
            <div class="fd-arc-family-tabs" role="tablist">
              <button type="button" class="fd-arc-family-tab${arcThemeFamily === 'all' ? ' fd-active' : ''}" data-fd-theme-family="all">全部 ${lexicon?.modules?.length || 0}</button>
              ${families.map((fam) => {
                const count = (lexicon?.modules || []).filter((mod) => (mod.family || 'other') === fam.id).length;
                return `<button type="button" class="fd-arc-family-tab${arcThemeFamily === fam.id ? ' fd-active' : ''}" data-fd-theme-family="${escapeHtml(fam.id)}">${escapeHtml(fam.name)} ${count}</button>`;
              }).join('')}
            </div>
          </div>
          <div class="fd-arc-picker-scroll" data-scroll-key="arc-picker-scroll">
            <div class="fd-arc-picker-grid">
              ${modules.length > 0 ? modules.map((mod) => {
                const selected = selectedIds.has(mod.id);
                const primary = launcherThemes.find((theme) => theme.id === mod.id)?.primary === true;
                const intensityLabel = formatArcIntensityLabel(mod.intensity);
                return `<button type="button" class="fd-arc-theme-card${selected ? ' fd-selected' : ''}${primary ? ' fd-primary' : ''}" data-fd-pick-theme="${escapeHtml(mod.id)}" aria-pressed="${selected ? 'true' : 'false'}">
                  <span class="fd-arc-theme-card-name">${escapeHtml(mod.name || mod.id)}</span>
                  <span class="fd-arc-theme-card-meta">${escapeHtml(intensityLabel)}${mod.allowSolo === false ? `${intensityLabel ? ' · ' : ''}多人` : ''}</span>
                  <span class="fd-arc-theme-card-mark"${selected ? '' : ' hidden'}>${primary ? '★ 主核' : '✦ 已选'}</span>
                </button>`;
              }).join('') : '<div class="fd-muted-note">没有匹配的题材，换个关键词或家族试试。</div>'}
            </div>
          </div>
          <div class="fd-arc-picker-foot">
            <span class="fd-muted-note fd-arc-picker-summary" id="fd_arc_theme_picker_summary">已选 ${launcherThemes.length} 个${primaryNames.length ? ` · 主核：★ ${escapeHtml(primaryNames.join('、'))}` : ''}</span>
            <button type="button" class="fd-btn fd-mini-chip fd-btn-primary" data-fd-arc-picker-close="theme">✓ 完成选择</button>
          </div>
        </div>
      </div>`;
  }

  function buildSkeletonPickerHtml(lexicon) {
    if (!arcSkeletonPickerOpen) return '';
    const skeletons = lexicon?.skeletons || [];
    const selected = arcSkeletonOf(lexicon, launcherSkeletonId);
    return `
      <div class="fd-arc-picker-overlay" id="fd_arc_skeleton_picker_overlay" role="dialog" aria-modal="true" aria-label="选择结构骨架">
        <div class="fd-arc-picker-sheet fd-arc-picker-sheet-fixed" id="fd_arc_skeleton_picker">
          <div class="fd-arc-picker-fixed-top">
            <div class="fd-arc-picker-head">
              <strong>🧱 结构骨架（必选 1 个）</strong>
              <button type="button" class="fd-btn fd-btn-ghost fd-icon-btn fd-picker-close-btn" data-fd-arc-picker-close="skeleton" aria-label="关闭骨架选择">✕</button>
            </div>
          </div>
          <div class="fd-arc-picker-scroll" data-scroll-key="arc-picker-scroll">
            <div class="fd-arc-picker-grid fd-skeleton-grid">
              ${skeletons.length > 0 ? skeletons.map((skeleton) => {
                const isSelected = skeleton.id === launcherSkeletonId;
                const beats = Array.isArray(skeleton.beats) ? skeleton.beats : [];
                const fixed = isSandboxSkeleton(skeleton) ? '2–8 节 · 自由积木' : `固定 ${skeleton.fixedBeats || beats.length} 节`;
                return `<button type="button" class="fd-skeleton-card${isSelected ? ' fd-active' : ''}" data-fd-pick-skeleton="${escapeHtml(skeleton.id)}" aria-pressed="${isSelected ? 'true' : 'false'}">
                  <span class="fd-skeleton-name">${escapeHtml(skeleton.name || skeleton.title || skeleton.id)}</span>
                  <span class="fd-skeleton-rhythm">${escapeHtml(skeleton.rhythm || beats.map((beat) => beat.phase || '').join(' → '))}</span>
                  <span class="fd-skeleton-phases">${beats.map((beat) => `<i class="fd-skeleton-phase" data-phase="${escapeHtml(beat.phase || 'P1')}">${escapeHtml(beat.phase || 'P1')}</i>`).join('')}</span>
                  <span class="fd-skeleton-meta">${escapeHtml(fixed)} · 默认 ${escapeHtml(endingToneLabel(lexicon, skeleton.defaultEndingTone || 'return_normal'))}</span>
                </button>`;
              }).join('') : '<div class="fd-muted-note">故事链词库尚未加载，暂时无法选择骨架。</div>'}
            </div>
          </div>
          <div class="fd-arc-picker-foot">
            <span class="fd-muted-note fd-arc-picker-summary" id="fd_arc_skeleton_picker_summary">${selected ? `已选：${escapeHtml(selected.name || selected.title || selected.id)}` : '请点选 1 个结构骨架'}</span>
            <button type="button" class="fd-btn fd-mini-chip fd-btn-primary" data-fd-arc-picker-close="skeleton">✓ 完成选择</button>
          </div>
        </div>
      </div>`;
  }

  function buildBlueprintPickerHtml(lexicon) {
    if (!arcBlueprintPickerOpen) return '';
    const blueprints = lexicon?.blueprints || [];
    const skeletons = lexicon?.skeletons || [];
    const usedSkeletonIds = [...new Set(blueprints.map((bp) => bp.skeletonId).filter(Boolean))];
    const categoryCount = usedSkeletonIds.length > 1;
    const filtered = arcBlueprintCategory === 'all'
      ? blueprints
      : blueprints.filter((bp) => bp.skeletonId === arcBlueprintCategory);
    return `
      <div class="fd-arc-picker-overlay" id="fd_arc_blueprint_picker_overlay" role="dialog" aria-modal="true" aria-label="导演蓝图选卡">
        <div class="fd-arc-picker-sheet fd-arc-picker-sheet-fixed" id="fd_arc_blueprint_picker">
          <div class="fd-arc-picker-fixed-top">
            <div class="fd-arc-picker-head">
              <strong>🎬 导演蓝图（${blueprints.length} 套 · 仅预填）</strong>
              <button type="button" class="fd-btn fd-btn-ghost fd-icon-btn fd-picker-close-btn" data-fd-arc-picker-close="blueprint" aria-label="关闭导演蓝图">✕</button>
            </div>
            ${categoryCount ? `<div class="fd-arc-family-tabs" role="tablist">
              <button type="button" class="fd-arc-family-tab${arcBlueprintCategory === 'all' ? ' fd-active' : ''}" data-fd-blueprint-category="all">全部</button>
              ${usedSkeletonIds.map((id) => {
                const sk = skeletons.find((item) => item.id === id);
                return `<button type="button" class="fd-arc-family-tab${arcBlueprintCategory === id ? ' fd-active' : ''}" data-fd-blueprint-category="${escapeHtml(id)}">${escapeHtml(sk?.name || sk?.title || id)}</button>`;
              }).join('')}
            </div>` : ''}
          </div>
          <div class="fd-arc-picker-scroll" data-scroll-key="arc-picker-scroll">
            <div class="fd-arc-picker-grid fd-blueprint-grid">
              ${filtered.length > 0 ? filtered.map((bp) => {
                const sk = skeletons.find((item) => item.id === bp.skeletonId);
                return `<button type="button" class="fd-blueprint-card${selectedBlueprintId === bp.id ? ' fd-active' : ''}" data-fd-blueprint="${escapeHtml(bp.id)}" aria-pressed="${selectedBlueprintId === bp.id ? 'true' : 'false'}">
                  <span class="fd-blueprint-name">${escapeHtml(bp.name || bp.id)}</span>
                  <span class="fd-blueprint-skeleton">${escapeHtml(sk?.name || sk?.title || bp.skeletonId)}</span>
                  <span class="fd-blueprint-themes">${(bp.themes || []).map((theme) => `<i class="${theme.primary ? 'fd-primary' : ''}">${theme.primary ? '★' : '✦'} ${escapeHtml(arcModuleOf(lexicon, theme.id)?.name || theme.id)}</i>`).join('')}</span>
                  <span class="fd-blueprint-meta">暗牌 ${escapeHtml(formatArcTwistLifecycleLabel(bp.recommendedTwistLifecycle))} · 尾声 ${escapeHtml(endingToneLabel(lexicon, bp.defaultEndingTone || 'return_normal'))}</span>
                </button>`;
              }).join('') : '<div class="fd-muted-note">没有符合条件的蓝图。</div>'}
            </div>
          </div>
          <div class="fd-arc-picker-foot">
            <span class="fd-muted-note">点蓝图预填表单；核心主题仍由你决定。</span>
            <button type="button" class="fd-btn fd-mini-chip fd-btn-primary" data-fd-arc-picker-close="blueprint">✓ 完成选择</button>
          </div>
        </div>
      </div>`;
  }

  function buildArcPickerOverlayHtml({ chatState, runtimeData }) {
    if (activeTab !== 'arc' || chatState.activeArc) return '';
    const lexicon = arcLexicon(runtimeData);
    if (arcThemePickerOpen) return buildThemePickerHtml(lexicon);
    if (arcSkeletonPickerOpen) return buildSkeletonPickerHtml(lexicon);
    if (arcBlueprintPickerOpen) return buildBlueprintPickerHtml(lexicon);
    return '';
  }

  function buildSandboxEditorHtml(skeleton) {
    if (!isSandboxSkeleton(skeleton)) return '';
    const phases = launcherSandboxPhases.length >= 2 ? launcherSandboxPhases : ['P1', 'P2', 'P3', 'P4'];
    return `
      <div class="fd-sandbox-editor">
        <div class="fd-muted-note">自由积木：自定 2–8 节，每节选择相位；最后一节会自动作为收束节。</div>
        ${phases.map((phase, index) => `
          <div class="fd-sandbox-row">
            <span class="fd-sandbox-index">第 ${index + 1} 节</span>
            <select class="fd-input" data-fd-sandbox-phase="${index}" aria-label="第 ${index + 1} 节相位">
              ${['P1', 'P2', 'P3', 'P4'].map((id) => `<option value="${id}" ${phase === id ? 'selected' : ''}>${id} · ${ARC_SANDBOX_PHASE_NAMES[id]}</option>`).join('')}
            </select>
            <button type="button" class="fd-btn fd-mini-chip fd-btn-ghost" data-fd-sandbox-remove="${index}" ${phases.length <= 2 ? 'disabled' : ''} title="移除这一节">✕</button>
          </div>`).join('')}
        <button type="button" class="fd-btn fd-mini-chip" id="fd_sandbox_add" ${phases.length >= 8 ? 'disabled' : ''}>＋ 添加一节</button>
      </div>`;
  }

  function buildThemeChipsHtml(lexicon) {
    if (launcherThemes.length === 0) {
      return '<span class="fd-muted-note">尚未选择题材（至少 1 个，不限上限）</span>';
    }
    return launcherThemes.map((theme) => `
        <span class="fd-arc-theme-chip${theme.primary ? ' fd-primary' : ''}">
          <button type="button" class="fd-arc-theme-star" data-fd-arc-theme-star="${escapeHtml(theme.id)}" title="${theme.primary ? '主核题材（点击取消主核）' : '设为主核'}">${theme.primary ? '★' : '☆'}</button>
          <span class="fd-arc-theme-name">${escapeHtml(arcModuleOf(lexicon, theme.id)?.name || theme.id)}</span>
          <button type="button" class="fd-arc-theme-remove" data-fd-arc-theme-remove="${escapeHtml(theme.id)}" title="移除题材" aria-label="移除题材">✕</button>
        </span>`).join('');
  }

  function buildArcLauncherHtml({ globalSettings, runtimeData }) {
    hydrateLauncherDraftIfNeeded();
    const lexicon = arcLexicon(runtimeData);
    const modules = lexicon?.modules || [];
    const blueprints = lexicon?.blueprints || [];
    const selectedSkeleton = arcSkeletonOf(lexicon, launcherSkeletonId);
    const endingOpts = endingToneOptions(lexicon);
    const endingValue = launcherEndingTone || selectedSkeleton?.defaultEndingTone || 'return_normal';
    const pace = launcherPace(globalSettings);
    const remind = launcherRemind(globalSettings);
    const twistOn = launcherTwistEnabled ?? (globalSettings.arcTwistEnabled !== false);
    const undercurrentOn = launcherUndercurrentMode === true;
    const missing = missingLauncherFields(globalSettings);
    const incomplete = missing.length > 0;
    const lastSetup = globalSettings.lastArcSetup || null;
    const selectedBlueprint = blueprints.find((bp) => bp.id === selectedBlueprintId) || null;
    const gravityDone = Boolean(String(launcherGravity || '').trim());
    const themesDone = launcherThemes.length > 0 && launcherThemes.some((theme) => theme.primary === true);
    const skeletonDone = Boolean(selectedSkeleton);
    const skeletonLabel = selectedSkeleton ? (selectedSkeleton.name || selectedSkeleton.title || selectedSkeleton.id) : '必选';
    const advSummary = `${twistOn ? '暗牌' : '明牌'} · ${pace === 'compact' ? '紧凑节奏' : '常规节奏'} · ${remind === 0 ? '关闭提醒' : `${remind}轮提醒`}`;

    return `
      <div class="fd-tab-pane" data-fd-pane="arc">
        <div class="fd-section-card fd-arc-launcher-card">
          <div class="fd-tab-title-row">
            <span class="fd-tab-title">🧵 故事链 · 开拍筹备</span>
          </div>

          <div class="fd-arc-stepper" role="navigation" aria-label="筹备进度">
            <button type="button" class="fd-arc-step${gravityDone ? ' is-done' : ''}" data-fd-arc-step="gravity">
              <span class="fd-arc-step-state">${gravityDone ? '✓' : '○'}</span>
              <span class="fd-arc-step-label">① 主题</span>
            </button>
            <button type="button" class="fd-arc-step${themesDone ? ' is-done' : ''}" data-fd-arc-step="theme">
              <span class="fd-arc-step-state">${themesDone ? '✓' : '○'}</span>
              <span class="fd-arc-step-label">② 题材${launcherThemes.length > 0 ? `(${launcherThemes.length})` : ''}</span>
            </button>
            <button type="button" class="fd-arc-step${skeletonDone ? ' is-done' : ''}" data-fd-arc-step="skeleton">
              <span class="fd-arc-step-state">${skeletonDone ? '✓' : '○'}</span>
              <span class="fd-arc-step-label">③ ${escapeHtml(skeletonDone ? skeletonLabel : '骨架')}</span>
            </button>
          </div>

          <div class="fd-arc-quick-row">
            <button type="button" class="fd-btn fd-mini-chip${arcBlueprintPickerOpen ? ' fd-btn-primary' : ''}" data-fd-arc-picker-toggle="blueprint" id="fd_arc_blueprints_open">🎬 导演蓝图（${blueprints.length}套）</button>
            ${lastSetup ? '<button type="button" class="fd-btn fd-mini-chip" id="fd_arc_use_last">🕘 沿用上次</button>' : ''}
            ${selectedBlueprint ? '<button type="button" class="fd-btn fd-mini-chip" id="fd_arc_apply_blueprint" title="把当前选中的蓝图填进下方表单">✨ 预填</button>' : ''}
          </div>
          ${selectedBlueprint ? `<div class="fd-muted-note">当前蓝图：${escapeHtml(selectedBlueprint.name || selectedBlueprint.id)}</div>` : ''}

          ${!lexicon || modules.length === 0 ? '<div class="fd-error-box">故事链词库尚未加载，暂时无法起幕；请刷新页面或运行构建脚本。</div>' : ''}

          <div class="fd-arc-field" data-fd-arc-field="gravity">
            <label class="fd-launch-label" for="fd_arc_gravity">1. 核心主题 <span class="fd-required">必填</span></label>
            <input type="text" class="fd-input" id="fd_arc_gravity" maxlength="160" value="${escapeHtml(launcherGravity)}" placeholder="一句话写下这一幕的长线方向：谁、想要什么、卡在哪里" autocomplete="off">
            ${buildGravityRefsHtml(lexicon)}
          </div>

          <div class="fd-arc-field" data-fd-arc-field="theme">
            <div class="fd-arc-field-head">
              <span class="fd-launch-label">2. 多选题材（至少 1 个，不限上限）</span>
              <button type="button" class="fd-btn fd-mini-chip" data-fd-arc-picker-toggle="theme" id="fd_arc_theme_picker_open">${launcherThemes.length > 0 ? '修改题材' : '＋ 选择题材'} · 已选 ${launcherThemes.length} 个</button>
            </div>
            <div class="fd-arc-theme-chips" id="fd_arc_theme_chips">${buildThemeChipsHtml(lexicon)}</div>
            <div class="fd-muted-note">点芯片上的 ★/☆ 可在 1–2 个主核间切换。</div>
          </div>

          <div class="fd-arc-field" data-fd-arc-field="skeleton">
            <div class="fd-arc-field-head">
              <span class="fd-launch-label">3. 结构骨架 <span class="fd-required">必选</span></span>
              <button type="button" class="fd-btn fd-mini-chip" data-fd-arc-picker-toggle="skeleton" id="fd_arc_skeleton_picker_open">${selectedSkeleton ? '更换骨架' : '选择骨架'}</button>
            </div>
            <div class="fd-arc-skeleton-selected${selectedSkeleton ? '' : ' fd-empty'}" id="fd_arc_skeleton_selected">
              ${selectedSkeleton
                ? `<strong>${escapeHtml(selectedSkeleton.name || selectedSkeleton.title || selectedSkeleton.id)}</strong>
                   <span class="fd-muted-note">${isSandboxSkeleton(selectedSkeleton) ? '自由积木 · 2–8 节' : `固定 ${selectedSkeleton.fixedBeats || selectedSkeleton.beats?.length || 0} 节`} · ${escapeHtml(selectedSkeleton.rhythm || (selectedSkeleton.beats || []).map((beat) => beat.phase).join(' → '))}</span>`
                : '<span class="fd-muted-note">尚未选择结构骨架</span>'}
            </div>
            ${buildSandboxEditorHtml(selectedSkeleton)}
          </div>

          <details class="fd-arc-advanced" id="fd_arc_advanced"${arcAdvancedOpen ? ' open' : ''}>
            <summary class="fd-arc-advanced-head">
              <span>⚙️ 高级导演设定（默认即可开拍）</span>
              <span class="fd-muted-note fd-arc-advanced-summary" id="fd_arc_advanced_summary">${escapeHtml(advSummary)}</span>
            </summary>
            <div class="fd-arc-advanced-body">
              <div class="fd-arc-options-row">
                <label class="fd-arc-option" title="开启后，每幕会按骨架锚点与所选蓝图挂载一张分阶段暗牌">
                  <input type="checkbox" id="fd_arc_twist_enabled" ${twistOn ? 'checked' : ''}> 🃏 暗牌
                </label>
                <label class="fd-arc-option" title="前期只埋细节不直奔主题，适合慢热与悬疑（高潮与尾声自动解除）">
                  <input type="checkbox" id="fd_arc_undercurrent_mode" ${undercurrentOn ? 'checked' : ''}> 🌊 暗线潜行
                </label>
                <label class="fd-arc-option fd-arc-ending-label">
                  <span>尾声风味</span>
                  <select class="fd-input fd-arc-ending-select" id="fd_arc_ending_tone">
                    ${endingOpts.map((tone) => `<option value="${escapeHtml(tone.id)}" ${tone.id === endingValue ? 'selected' : ''}>${escapeHtml(tone.label)}</option>`).join('')}
                  </select>
                </label>
              </div>

              <div class="fd-arc-pace-block">
                <span class="fd-launch-label">🎴 出牌节奏</span>
                <div class="fd-arc-pace-toggle" role="group" aria-label="出牌节奏">
                  <button type="button" id="fd_arc_pace_natural" class="fd-btn fd-mini-chip${pace === 'natural' ? ' fd-btn-primary' : ''}" data-fd-arc-pace="natural" aria-pressed="${pace === 'natural' ? 'true' : 'false'}">${escapeHtml(ARC_PACE_COPY.natural.label)}</button>
                  <button type="button" id="fd_arc_pace_compact" class="fd-btn fd-mini-chip${pace === 'compact' ? ' fd-btn-primary' : ''}" data-fd-arc-pace="compact" aria-pressed="${pace === 'compact' ? 'true' : 'false'}">${escapeHtml(ARC_PACE_COPY.compact.label)}</button>
                </div>
                <div class="fd-arc-pace-hint" id="fd_arc_pace_hint">${escapeHtml(paceHintText(pace))}</div>
              </div>

              <div class="fd-arc-remind-block">
                <div class="fd-arc-remind-row" role="group" aria-label="推进提醒">
                  <span class="fd-launch-label">⏰ 推进提醒</span>
                  <div class="fd-arc-remind-quick">
                    ${ARC_REMIND_QUICK_VALUES.map((value) => `<button type="button" class="fd-btn fd-mini-chip${remind === value ? ' fd-btn-primary' : ''}" data-fd-arc-remind="${value}" aria-pressed="${remind === value ? 'true' : 'false'}">${value === 0 ? '关' : `${value}轮`}</button>`).join('')}
                  </div>
                  <label class="fd-arc-remind-custom" title="可输入 1–20 轮；0 表示关闭">
                    <input type="number" id="fd_arc_remind_interval" class="fd-input fd-arc-remind-input" min="0" max="20" step="1" inputmode="numeric" value="${remind}" aria-label="每 X 轮提醒推进（0 关闭）">
                    <span>轮</span>
                  </label>
                </div>
                <div class="fd-muted-note" id="fd_arc_remind_hint">${escapeHtml(formatRemindHint(remind))}</div>
              </div>
            </div>
          </details>

          <div class="fd-arc-launch-error${incomplete ? ' fd-arc-missing' : ''}" id="fd_arc_missing_hint">${incomplete ? `还缺：${escapeHtml(missing.join('、'))}` : '条件齐备，可以开拍。'}</div>
          ${launcherError ? `<div class="fd-error-box">${escapeHtml(launcherError)}</div>` : ''}
          <button type="button" class="fd-btn fd-btn-primary fd-w-full${incomplete ? ' is-incomplete' : ''}" id="fd_arc_start" aria-disabled="${incomplete ? 'true' : 'false'}">🎬 开始执导</button>
        </div>
      </div>`;
  }

  function buildArcRunningHtml({ globalSettings, chatState, runtimeData }) {
    const arc = chatState.activeArc;
    const lexicon = arcLexicon(runtimeData);
    const beats = Array.isArray(arc.beats) ? arc.beats : [];
    const stage = Math.max(0, Math.min(Number(arc.stageIndex) || 0, Math.max(0, beats.length - 1)));
    const beat = beats[stage] || {};
    const subState = resolveArcSubState(arc);
    const hand = arc.pendingHand || null;
    const inFlight = Boolean(lifecycle.getInFlightTurn?.());
    const fog = globalSettings.arcFogOfWar !== false;
    const finalStage = stage >= beats.length - 1;
    const skeleton = arcSkeletonOf(lexicon, arc.skeletonId);
    const valve = resolveDailyValveMode(arc, globalSettings, { armedDailyCue: lifecycle.getArmedDailyCue?.() || null });
    const stateIcon = SUB_STATE_ICONS[subState] || '🃏';
    const stateLabel = SUB_STATE_LABELS[subState] || '推进';
    const handLabel = HAND_STATE_LABELS[subState] || '手牌';
    const lockLabel = beat.onionLockMode === 'half' ? '🧅 半开·高潮可揭破' : beat.onionLockMode === 'off' ? '🔓 尾声收束' : '🧅 悬念保活';
    const disabledAttr = inFlight ? ' disabled' : '';
    const hot = !finalStage && (Number(arc.turnsInBeat) || 0) >= 4;
    const handSummary = hand
      ? (fog
        ? '🌫️ 手牌已遮蔽 · 点开查看 / 换牌 / 加戏'
        : [
          hand.primaryCard?.text ? `★ ${hand.primaryCard.text}` : '',
          hand.secondaryCard?.text ? `✦ ${hand.secondaryCard.text}` : '',
          hand.vectorCard ? `🎯 ${formatVectorDimLabel(lexicon, hand.vectorCard)}` : '',
          hand.twistAction ? (hand.twistAction.mode === 'seed' ? '🪡 暗牌埋线' : '🃏 暗牌翻盘') : '',
        ].filter(Boolean).join(' ｜ '))
      : '';
    const handStrip = hand
      ? `<button type="button" class="fd-hand-strip fw-compact-fixed-ui${fog ? ' fd-hand-strip-fog' : ''}" data-fd-hand-strip="1" title="点开手牌浮层：换一招 / 加戏 / 锁牌 / 收起本轮" aria-label="打开本轮手牌浮层">
          <span class="fd-hand-strip-state">${escapeHtml(`${stateIcon} ${handLabel}`)}${hand.locked ? ' · 🔒 已锁' : ''}${hand.twistAction ? ' · 🃏 暗牌' : ''}</span>
          <span class="fd-hand-strip-text">${escapeHtml(handSummary)}</span>
          <span class="fd-hand-strip-arrow" aria-hidden="true">▸</span>
        </button>`
      : `<div class="fd-hand-strip fd-hand-strip-rest fw-compact-fixed-ui">
          <span class="fd-hand-strip-state">${subState === 'finale_afterglow' ? '🌙 无限余韵（日常6轨全开）' : '🫧 本轮呼吸（日常6轨全开）'}</span>
          <span class="fd-hand-strip-text">${escapeHtml(beat.beatFocusNote || '把整轮让给日常七轨，由主线压舱石轻轻牵引。')}</span>
          <button type="button" class="fd-btn fd-mini-chip fd-btn-primary" id="fd_arc_draw_one" ${disabledAttr} title="立即为这一节摸一张牌并打开手牌">🃏 织招 · 摸一招</button>
        </div>`;
    const beatSegments = beats.map((item, index) => {
      const state = index < stage ? 'done' : index === stage ? 'current' : 'upcoming';
      return `<div class="fd-arc-beat-seg" data-state="${state}">
        <span class="fd-arc-beat-bar"></span>
        <span class="fd-arc-beat-name">${escapeHtml(item.title || item.phase || `第${index + 1}节`)}</span>
      </div>`;
    }).join('');

    return `
      <div class="fd-tab-pane" data-fd-pane="arc">
        <div class="fd-arc-card">
          <div class="fd-arc-headline">
            <span class="fd-arc-headline-title"><span class="fd-arc-dot ${arc.paused ? 'fd-dot-muted' : 'fd-dot-ok'}"></span>第${Number(arc.actNumber) || 1}幕 · ${escapeHtml(skeleton?.name || skeleton?.title || arc.skeletonId || '未命名骨架')}</span>
            <span class="fd-arc-headline-meta">${stage + 1}/${beats.length} 节 · 本节已演 ${Number(arc.turnsInBeat) || 0} 轮</span>
          </div>
          <div class="fd-arc-beat-track" aria-label="节拍进度">${beatSegments}</div>
          <div class="fd-arc-chip-row">
            <span class="fd-arc-substate" data-state="${escapeHtml(subState)}">${escapeHtml(`${stateIcon} ${stateLabel}`)}</span>
            <span class="fd-arc-lock">${escapeHtml(lockLabel)}</span>
            <span class="fd-arc-valve">${escapeHtml(VALVE_LABELS[valve] || '')}</span>
            ${arc.paused ? '<span class="fd-status-pill fd-pill-muted">已暂停</span>' : ''}
            ${inFlight ? '<span class="fd-status-pill fd-pill-warn">命运演算中</span>' : ''}
          </div>
          <div class="fd-arc-gravity" title="全幕长线主轴：始终最高锚点">🧲 主轴：${escapeHtml(arc.arcGravity || '（未填写）')}</div>
          ${beat.beatFocusNote ? `<div class="fd-arc-focus-note">✏️ 本节加戏：${escapeHtml(beat.beatFocusNote)}</div>` : ''}
          ${handStrip}

          <div class="fd-arc-main-actions">
            ${finalStage ? `
              <button type="button" class="fd-btn fd-action-btn fd-btn-primary" id="fd_arc_conclude" ${disabledAttr}>🏁 正式落幕</button>
              <button type="button" class="fd-btn fd-action-btn" id="fd_arc_finale_card" ${disabledAttr}>🃏 摸一张余韵牌</button>` : `
              <button type="button" class="fd-btn fd-action-btn${arc.pivotArmed ? ' fd-btn-primary fd-armed' : ''}${hot ? ' fd-arc-pivot-hot' : ''}" id="fd_arc_pivot_toggle" aria-pressed="${arc.pivotArmed ? 'true' : 'false'}" ${disabledAttr} title="${hot ? '已经演了 4 轮以上，火候渐足；随时可以收口进下一节，也完全可以继续演' : '挂起后下一轮使用落子双牌收口，提交后自动进入下一节'}">⚡ 下轮收口进下节</button>
              <button type="button" class="fd-btn fd-action-btn" id="fd_arc_skip_next" ${disabledAttr}>⏭️ 直接进下节</button>`}
          </div>

          <div class="fd-arc-secondary-actions">
            <button type="button" class="fd-link-btn" id="fd_arc_review">📜 剧本大纲</button>
            <span class="fd-dot-sep">·</span>
            ${!finalStage ? `<button type="button" class="fd-link-btn" id="fd_arc_early_finale" ${disabledAttr}>⏭ 提前收尾</button><span class="fd-dot-sep">·</span>` : ''}
            <button type="button" class="fd-link-btn${arc.paused ? ' fd-btn-warn' : ''}" id="fd_arc_pause">${arc.paused ? '▶️ 恢复' : '⏸ 暂停'}</button>
            <span class="fd-dot-sep">·</span>
            <button type="button" class="fd-link-btn fd-link-danger" id="fd_arc_cancel_btn">✕ 结束</button>
          </div>

          ${cancelArcConfirm ? `
            <div class="fd-notice fd-notice-warn">
              <span class="fd-notice-text">结束本幕会丢弃未演完的节拍与当前手牌，确定结束？</span>
              <span class="fd-notice-actions">
                <button type="button" class="fd-btn fd-mini-chip fd-btn-warn" id="fd_arc_cancel_yes">确定结束</button>
                <button type="button" class="fd-btn fd-mini-chip" id="fd_arc_cancel_no">再想想</button>
              </span>
            </div>` : ''}
          ${earlyFinaleConfirm ? `
            <div class="fd-notice fd-notice-warn">
              <span class="fd-notice-text">提前收尾会直接跳到最后一节，已演内容不会丢失，仍可继续演完收束。</span>
              <span class="fd-notice-actions">
                <button type="button" class="fd-btn fd-mini-chip fd-btn-primary" id="fd_arc_early_finale_yes">进尾声</button>
                <button type="button" class="fd-btn fd-mini-chip" id="fd_arc_early_finale_no">继续本节</button>
              </span>
            </div>` : ''}
          ${arc.paused ? '<div class="fd-tab-hint">⏸ 已暂停：不再产生新的节拍注入；已保存的进度与手牌完整保留，恢复后继续。</div>' : ''}
          ${inFlight ? '<div class="fd-tab-hint">⏳ 命运演算中：手牌操作与换挡已临时锁定，回复落地后再继续。</div>' : ''}
        </div>
      </div>`;
  }

  function buildConcludedArcHtml({ globalSettings, chatState, runtimeData }) {
    const concluded = chatState.lastConcludedArc;
    if (!concluded) return '';
    const lexicon = arcLexicon(runtimeData);
    const arc = concluded.arc || {};
    const skeleton = arcSkeletonOf(lexicon, arc.skeletonId);
    const themeNames = (arc.selectedThemes || []).map((theme) => arcModuleLabel(lexicon, theme.id)).join(' + ');
    const gravity = arc.arcGravity || '（未填写主轴）';
    return `
      <div class="fd-tab-pane" data-fd-pane="arc">
        <div class="fd-arc-card fd-concluded-card">
          <div class="fd-arc-headline">
            <span class="fd-arc-headline-title">🏁 第${Number(concluded.actNumber) || Number(arc.actNumber) || 1}幕 · 已正式落幕</span>
            <span class="fd-arc-headline-meta">${escapeHtml(skeleton?.name || skeleton?.title || arc.skeletonId || '')}</span>
          </div>
          <div class="fd-concluded-summary">${escapeHtml(concluded.summary || '')}</div>
          <div class="fd-arc-gravity">🧲 主线：${escapeHtml(gravity)}</div>
          ${themeNames ? `<div class="fd-tab-hint">🎭 题材：${escapeHtml(themeNames)}</div>` : ''}
          <div class="fd-arc-main-actions fd-concluded-actions">
            <button type="button" class="fd-btn fd-action-btn fd-btn-primary" id="fd_concluded_undo">↩️ 没收干净？补演 1 轮尾声</button>
            <button type="button" class="fd-btn fd-action-btn" id="fd_concluded_dismiss">🌿 结束归常</button>
            <button type="button" class="fd-btn fd-action-btn" id="fd_concluded_next">➡️ 带着前情开下一幕</button>
          </div>
          <div class="fd-muted-note">「补演」会原地恢复进尾声并可摸一张余韵牌；「带着前情」会保留第 ${Number(concluded.actNumber) || 1} 幕为上一幕，新一幕自动编号为第 ${(Number(concluded.actNumber) || 1) + 1} 幕。</div>
        </div>
      </div>`;
  }

  function buildArcTab({ globalSettings, chatState, runtimeData }) {
    if (chatState.activeArc) {
      return buildArcRunningHtml({ globalSettings, chatState, runtimeData });
    }
    if (chatState.lastConcludedArc && !launcherFromConcluded) {
      return buildConcludedArcHtml({ globalSettings, chatState, runtimeData });
    }
    return buildArcLauncherHtml({ globalSettings, runtimeData });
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

  // ---------- 底部：上轮实况 + 跨 Tab 总览条 ----------

  function buildFooterHtml({ report, lastDiceHtml, lastEventDiceHtml, decisionAvailable, decisionMeta, forceNext, inFlight }) {
    let reportIcon = '○';
    let reportText = t('l1.report.none');
    const promptText = report?.composedPrompt || report?.deliveryCheck?.appendedTail || report?.rawCue || '';
    const charCount = Number(report?.charCount) || promptText.length;
    if (inFlight) {
      reportIcon = '⏳';
      const previous = report && report.status !== 'never'
        ? (report.status === 'injected'
          ? `上一轮：${report.summaryTitle || report.dailySummary || '已注入'}`
          : `上一轮：${report.dailyDecisionMeta?.silence ? t('l1.report.silence') : (report.reasonText || '未插话')}`)
        : '尚无上一轮结果';
      reportText = `命运演算中…（${previous}）`;
    } else if (report?.status === 'injected' || promptText) {
      reportIcon = '●';
      const summary = report?.summaryTitle || report?.dailySummary || report?.storyHandSummary || '四轨导演总令';
      reportText = `${t('l1.report.injected')}：${summary}（${charCount}字）`;
    } else if (report && report.status !== 'never') {
      reportText = report.dailyDecisionMeta?.silence
        ? t('l1.report.silence')
        : `${t('l1.report.notInjected')}（${report.reasonText || report.status}）`;
    }

    const bias = Number(decisionMeta?.silenceBias ?? getGlobalSettings().decision?.silenceBias) || 0;
    const aggrHtml = decisionAvailable ? `
      <div class="fd-row fd-footer-aggr" style="justify-content:flex-start;gap:6px;">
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

    return `
      <div class="fd-report-line">
        <span class="fd-report-summary" title="${escapeHtml(reportText)}"><span class="${reportIcon === '●' ? 'fd-report-dot-on' : 'fd-report-dot-off'}">${reportIcon}</span>${escapeHtml(reportText)}</span>
        ${lastDiceHtml}
        ${lastEventDiceHtml}
      </div>
      <div class="fd-footer-actions">
        ${report?.status === 'injected' ? `<button type="button" class="fd-btn fd-mini-chip" id="fd_btn_swipe_reroll">${t('l1.report.swipe')}</button>` : ''}
        ${report?.diceRoll != null ? `<button type="button" class="fd-btn fd-mini-chip" id="fd_btn_reroll_last_dice">${t('l1.report.rerollDice')}</button>` : ''}
        <button type="button" class="fd-btn fd-mini-chip${forceNext ? ' fd-btn-primary' : ''}" id="fd_btn_force_next">${forceNext ? t('l1.report.forceNextActive') : t('l1.report.forceNext')}</button>
        <button type="button" class="fd-link-btn" data-fd-open-inspector="1">📥 总体注入</button>
      </div>
      ${swipeTipText ? `<div class="fd-muted-note">${escapeHtml(swipeTipText)}</div>` : ''}
      ${aggrHtml}
    `;
  }

  function buildGlobalSummaryBar({ chatState }) {
    const report = typeof lifecycle.getLastTurnReport === 'function' ? lifecycle.getLastTurnReport() : null;
    const promptText = report?.composedPrompt || report?.deliveryCheck?.appendedTail || report?.rawCue || '';
    const chars = Number(report?.charCount) || promptText.length;
    const arc = chatState?.activeArc;
    let arcShort = '无链';
    if (arc && Array.isArray(arc.beats) && arc.beats.length > 0) {
      const stage = Math.max(0, Math.min(Number(arc.stageIndex) || 0, arc.beats.length - 1));
      const subState = resolveArcSubState(arc);
      arcShort = `${stage + 1}/${arc.beats.length}${SUB_STATE_LABELS[subState] || '推进'}`;
    }
    const valveShort = report?.valveMode && ARC_VALVE_SHORT[report.valveMode] ? ARC_VALVE_SHORT[report.valveMode] : '';
    const eventShort = report?.eventDieTarget
      ? `${report.eventDiceRoll != null ? `${report.eventDiceRoll}→` : ''}${EVENT_TARGET_SHORT[report.eventDieTarget] || report.eventDieTarget}`
      : '';
    const summary = [
      `上轮总令：${chars > 0 ? chars : '暂无'}`,
      arcShort,
      valveShort,
      eventShort,
    ].filter(Boolean).join(' · ');
    return `
      <div class="fd-global-summary" id="fd_global_summary_bar">
        <span class="fd-global-summary-text" title="${escapeHtml(summary)}">${escapeHtml(summary)}</span>
        <button type="button" class="fd-link-btn fd-global-summary-open" data-fd-open-inspector="1">查看总体注入词 ▸</button>
      </div>`;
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
    const modules = dailyModuleCatalog();
    const storedEntries = modules.map((m) => ({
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

    // v7.1：31 模块按 polarity 拆成 ☀️ 正面 / ⚡ 负面双大板块；自定义模块按 polarity 自动归队。
    const negativeRatio = normalizeNegativeRatio(globalSettings.dailyNegativeRatio);
    const audienceMode = normalizeAudienceMode(chatState.dailyAudienceMode, 'duo');
    const foldState = readPolarityFoldState();
    const modById = Object.fromEntries(modules.map((m) => [m.id, m]));
    const chipFor = (id) => {
      const m = modById[id];
      if (!m) return '';
      const state = blocks[id] || 'off';
      const weight = state === 'x3' ? 3 : state === 'x2' ? 2 : state === 'x1' ? 1 : 0;
      const locked = isLocked(id);
      const aud = moduleAudience(m);
      const restrictedLabel = audienceRestrictionLabel(aud, audienceMode);
      const restricted = Boolean(restrictedLabel);
      return `<button type="button" class="fd-theme-chip${locked ? ' fd-theme-locked' : ''}${restricted ? ' fd-theme-quiet' : ''}" data-fd-mod="${id}" data-fd-state="${state}" data-fd-audience-state="${aud}" style="--fd-block-color:${m.color};" title="${escapeHtml(m.name)}（左键 关→×1→×2→×3 · 右键/长按屏蔽）${locked ? ' · 题材锁锁定中' : ''}${restricted ? ` · 当前场景${restrictedLabel}，保留权重但不抽选` : ''}">
        <span class="fd-theme-chip-name">${escapeHtml(`${m.icon}${m.short}`)}</span>
        <span class="fd-theme-audience" data-fd-audience-badge="${id}"${restricted ? '' : ' hidden'}>${restrictedLabel}</span>
        ${weight >= 2 ? `<span class="fd-theme-badge" data-fd-x2="${id}" title="点击降权">×${weight}</span>` : ''}
        ${locked ? '<span class="fd-theme-lock">🔒</span>' : ''}
      </button>`;
    };
    const themeGroupsHtmlFor = (polarity) => polarityGroupsFor(polarity, modules).map((group) => {
      // 分组计数 = 真实生效数（被锁题材不计入），另附锁单命中数。
      const onCount = group.ids.filter((id) => ['x1', 'x2', 'x3'].includes(blocks[id]) && !isLocked(id)).length;
      const lockedCount = group.ids.filter((id) => isLocked(id)).length;
      return `
      <div class="fd-theme-group" data-fd-group="${group.key}">
        <div class="fd-theme-group-head">
          <span class="fd-theme-group-title">${group.title} · ${onCount}/${group.ids.length}${lockedCount ? ` · 🔒${lockedCount}` : ''}</span>
          <span class="fd-theme-group-actions">
            <button type="button" class="fd-theme-mini" data-fd-group-fill="${group.key}" title="只把这一组模块设为 ×1（跳过题材锁锁住的）">全开</button>
            <button type="button" class="fd-theme-mini" data-fd-group-clear="${group.key}" title="只把这一组模块清零">全关</button>
          </span>
        </div>
        <div class="fd-theme-chips">${group.ids.map(chipFor).join('')}</div>
      </div>`;
    }).join('');
    const polaritySectionsHtml = ['positive', 'negative'].map((polarity) => {
      const title = polarity === 'positive' ? '☀️ 正面板块' : '⚡ 负面板块';
      const expanded = foldState[polarity] !== false;
      const bodyHtml = themeGroupsHtmlFor(polarity);
      return `
      <section class="fd-polarity-section${expanded ? '' : ' fd-polarity-collapsed'}" data-fd-polarity-section="${polarity}" data-fd-silent="${(polarity === 'positive' ? negativeRatio >= 100 : negativeRatio <= 0) ? 'true' : 'false'}">
        <button type="button" class="fd-polarity-head" data-fd-polarity-toggle="${polarity}" aria-expanded="${expanded ? 'true' : 'false'}" title="${expanded ? `收起${title}` : `展开${title}`}">
          <span class="fd-polarity-title">${title}</span>
          <span class="fd-polarity-meta" data-fd-polarity-meta="${polarity}">${polarityMetaHtml(polarity, negativeRatio, modules, blocks, isLocked)}</span>
          <span class="fd-polarity-chevron" aria-hidden="true">▾</span>
        </button>
        <div class="fd-polarity-body">${bodyHtml || '<div class="fd-muted-note">此板块暂无可用模块</div>'}</div>
      </section>`;
    }).join('');
    const summaryText = activeEntries.length === 0
      ? `生效 0/${modules.length}${storedEntries.length ? ` · 已设 ${storedEntries.length}（被锁 ${storedEntries.length}）` : ' · 点题材标签开始'}`
      : `生效 ${activeEntries.length}/${modules.length}${storedEntries.length > activeEntries.length ? ` · 🔒${storedEntries.length - activeEntries.length}` : ''} · ${activeEntries.slice(0, 2).map((x) => `${x.mod.short}×${x.weight}`).join(' · ')}${activeEntries.length > 2 ? ' …' : ''}`;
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
        <div class="fd-polarity-sections">${polaritySectionsHtml}</div>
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

    const engineActivity = getEngineActivity({ globalSettings, chatState, activeDice });
    resolveTab();
    const keepScroll = lastRenderedTab === activeTab;

    const bodyHtml = activeTab === 'arc'
      ? buildArcTab({ globalSettings, chatState, runtimeData })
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

    const compactOnboard = isMobileCompactViewport();
    const doRender = () => {
      clearRangeTicks();
      el.innerHTML = `
      <div class="fd-l1-top" data-scroll-key="l1-top">
        ${buildHeaderHtml({ globalSettings, chatState })}
        ${compactOnboard ? '' : buildMobileFloatTipHtml(globalSettings)}
        ${buildPreviewHtml({ globalSettings, chatState, inFlight, forceNext, armedRoll, armedInfo, armedEventInfo, armedDaily })}
        ${buildArmedPreviewHtml({ armedDaily, armedInfo, armedEventInfo, inFlight })}
        ${compactOnboard ? '' : buildNoticesHtml({ globalSettings })}
      </div>
      ${buildTabsHtml(engineActivity)}
      <div class="fd-l1-body" data-scroll-key="l1-body">${compactOnboard ? buildMobileOnboardHtml(globalSettings) : ''}${bodyHtml}</div>
      <div class="fd-l1-bottom" data-scroll-key="l1-bottom">
        ${buildFooterHtml({ report, lastDiceHtml, lastEventDiceHtml, decisionAvailable, decisionMeta, forceNext, inFlight })}
        ${buildGlobalSummaryBar({ chatState })}
      </div>
      ${buildArcPickerOverlayHtml({ chatState, runtimeData })}
    `;
      bindEvents(el);
    };
    if (keepScroll) preserveScrollPositions(el, doRender);
    else doRender();
    mountMicroWindow();
    restoreFocusState(focusState);
    if (!keepScroll) {
      const bodyAfter = el.querySelector('.fd-l1-body');
      if (bodyAfter) bodyAfter.scrollTop = 0;
    }
    lastRenderedTab = activeTab;
    requestReposition();
  }

  function mountMicroWindow() {
    if (!panelEl) return;
    // 窗口已经挂载时只同步新 DOM（标题栏/复位键/缩放手柄），绝不销毁重来：
    // 销毁会清掉内联宽高，正在拖动/缩放或刚记住的几何会被默认值覆盖。
    if (microWindow?.isActive?.()) {
      microWindow.refresh?.();
      return;
    }
    microWindow?.destroy?.();
    microWindow = null;
    microWindow = attachDesktopWindow({
      winId: 'micro_panel',
      winEl: panelEl,
      headerEl: panelEl.querySelector?.('.fd-l1-header'),
      defaultSize: ({ viewport }) => ({
        width: Math.min(640, Math.max(420, Math.round(viewport.width * 0.4))),
        height: Math.min(640, Math.max(460, viewport.height - 80)),
      }),
      minSize: { minWidth: 320, minHeight: 300 },
      compactThreshold: 520,
      resizable: true,
      nonBlocking: true,
      layer: 'float',
      onExitDesktop: () => {
        if (isOpen && panelEl) positionPanel(lastAnchorEl);
      },
    });
  }

  function bindEvents(el) {
    // ---------- 头部 ----------
    el.querySelector('#fd_main_switch')?.addEventListener('click', () => {
      const gs = getGlobalSettings();
      gs.enabled = !gs.enabled;
      // 总开关只做统一遮罩，不改写日常/故事链子开关与暂停状态。
      clearPromptSlots();
      saveGlobalSettings(host);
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

    el.querySelector('#fd_btn_mobile_tools')?.addEventListener('click', (e) => {
      e.preventDefault?.();
      e.stopPropagation?.();
      mobileToolsOpen = !mobileToolsOpen;
      const header = el.querySelector('.fd-l1-header');
      header?.classList?.toggle?.('fd-tools-expanded', mobileToolsOpen);
      const btn = e.currentTarget;
      btn?.classList?.toggle?.('fd-active', mobileToolsOpen);
      btn?.setAttribute?.('aria-expanded', mobileToolsOpen ? 'true' : 'false');
      requestReposition();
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
      focusPaletteAfterClose();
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
        else if (kind === 'daily-armed') {
          const cancelled = lifecycle.cancelArmedDaily();
          if (cancelled) armDailyUndoPrompt();
        }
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
      focusPaletteAfterClose();
      onOpenWorkbench?.('lock');
    });

    // 6 卡完全自包含：只有独立 Toggle 启停；滑块 / 数字框拖动期间零重绘、零落盘。
    const syncAllOffRow = () => {
      const gs = getGlobalSettings();
      const allOff = DAILY_TRACKS.every((track) => (track.key === 'vectors'
        ? gs.dailyVectorEnabled === false
        : gs.dailySubModules?.[track.key] === false));
      const emptyRow = el.querySelector('#fd_daily_all_off');
      if (emptyRow) emptyRow.hidden = !allOff;
    };
    const commitTrackValue = (key, value) => {
      const gs = getGlobalSettings();
      if (key === 'vectors') gs.dailyVectorChance = value;
      else gs.dailyModuleRates = { ...resolveDailyModuleRates(gs), [key]: value / 100 };
      saveGlobalSettings(host);
    };
    for (const range of el.querySelectorAll('[data-fd-engine-range]')) {
      const key = range.getAttribute('data-fd-engine-range');
      const num = el.querySelector(`[data-fd-engine-num="${key}"]`);
      const paint = () => {
        range.style.setProperty('--fd-fill', `${range.value}%`);
        range.closest?.('.fw-range-wrap')?.style?.setProperty?.('--fd-fill', `${range.value}%`);
      };
      paint();
      range.addEventListener('input', () => {
        if (num) num.value = range.value;
        paint();
      });
      range.addEventListener('change', () => commitTrackValue(key, Math.max(0, Math.min(100, Number(range.value) || 0))));
      const defaultTrackPct = key === 'vectors'
        ? 50
        : Math.round((Number(DEFAULT_DAILY_MODULE_RATES[key]) || 0) * 100);
      const tickCtrl = enhanceRangeWithDefaultTick(range, {
        min: 0,
        max: 100,
        step: 1,
        defaultValue: defaultTrackPct,
        unit: '%',
        onReset: (val) => {
          if (num) num.value = String(val);
          paint();
          commitTrackValue(key, val);
        },
      });
      rangeTickCleanups.push(() => tickCtrl.destroy());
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
          range.closest?.('.fw-range-wrap')?.style?.setProperty?.('--fd-fill', `${value}%`);
        }
        commitTrackValue(key, value);
      });
    }
    for (const box of el.querySelectorAll('[data-fd-engine-toggle]')) {
      const key = box.getAttribute('data-fd-engine-toggle');
      box.addEventListener('change', () => {
        const gs = getGlobalSettings();
        if (key === 'vectors') gs.dailyVectorEnabled = box.checked;
        else gs.dailySubModules = { ...(gs.dailySubModules || {}), [key]: box.checked };
        const card = box.closest('[data-fd-subengine]');
        card?.classList.toggle('fd-on', box.checked);
        card?.classList.toggle('fd-off', !box.checked);
        const range = el.querySelector(`[data-fd-engine-range="${key}"]`);
        const num = el.querySelector(`[data-fd-engine-num="${key}"]`);
        if (range) range.disabled = !box.checked;
        if (num) num.disabled = !box.checked;
        clearPromptSlots();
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
          range.closest?.('.fw-range-wrap')?.style?.setProperty?.('--fd-fill', `${value}%`);
        }
        if (num) num.value = String(value);
      };
      range?.addEventListener('input', () => {
        if (num) num.value = range.value;
        range.style.setProperty('--fd-fill', `${range.value}%`);
        range.closest?.('.fw-range-wrap')?.style?.setProperty?.('--fd-fill', `${range.value}%`);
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
      if (range) {
        const tickCtrl = enhanceRangeWithDefaultTick(range, {
          min: 0,
          max: 100,
          step: 1,
          defaultValue: 70,
          unit: '%',
          onReset: (val) => {
            getGlobalSettings().triggerRate = val;
            paint(val);
            saveGlobalSettings(host);
          },
        });
        rangeTickCleanups.push(() => tickCtrl.destroy());
      }
    }

    el.querySelector('#fd_daily_restore_recommended')?.addEventListener('click', () => {
      const gs = getGlobalSettings();
      gs.dailySubModules = {
        cards: true, slots: true, furnace: true, contrast: true, foreshadowing: true, negativeConstraints: true,
      };
      gs.dailyModuleRates = { ...DEFAULT_DAILY_MODULE_RATES };
      gs.dailyVectorEnabled = true;
      gs.dailyVectorChance = 50;
      clearPromptSlots();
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

    // ---------- v7.1 场景门控 / 正负配比 / 双板块折叠 ----------
    for (const btn of el.querySelectorAll('[data-fd-audience]')) {
      btn.addEventListener('click', (e) => {
        e.preventDefault?.();
        const next = normalizeAudienceMode(btn.getAttribute('data-fd-audience'), 'duo');
        const cs = getChatState();
        if (normalizeAudienceMode(cs.dailyAudienceMode, 'duo') === next) return;
        // 三态门控是场景语义，不受权重锁限制；只改门控，不动任何权重。
        cs.dailyAudienceMode = next;
        clearPromptSlots();
        saveChatState(host);
        patchAudienceDom();
        onStateChanged?.({ skipMicroPanel: true });
      });
    }

    for (const chip of el.querySelectorAll('[data-fd-ratio-preset]')) {
      chip.addEventListener('click', (e) => {
        e.preventDefault?.();
        if (!ensureWeightsEditable()) {
          patchPolarityDom();
          return;
        }
        const value = normalizeNegativeRatio(Number(chip.getAttribute('data-fd-ratio-preset')));
        const gs = getGlobalSettings();
        if (normalizeNegativeRatio(gs.dailyNegativeRatio) === value) {
          patchPolarityDom();
          return;
        }
        gs.dailyNegativeRatio = value;
        clearPromptSlots();
        saveGlobalSettings(host);
        patchPolarityDom();
        onStateChanged?.({ skipMicroPanel: true });
      });
    }

    const ratioSlider = el.querySelector('#fd_negative_ratio');
    ratioSlider?.addEventListener('input', () => {
      if (!ensureWeightsEditable()) {
        patchPolarityDom();
        return;
      }
      // 拖动中仅做本地预览，绝不写 settings / 不重绘。
      patchPolarityDom(Number(ratioSlider.value));
    });
    ratioSlider?.addEventListener('change', () => {
      if (!ensureWeightsEditable()) {
        patchPolarityDom();
        return;
      }
      const value = normalizeNegativeRatio(Number(ratioSlider.value));
      const gs = getGlobalSettings();
      gs.dailyNegativeRatio = value;
      clearPromptSlots();
      saveGlobalSettings(host);
      patchPolarityDom();
      onStateChanged?.({ skipMicroPanel: true });
    });
    if (ratioSlider) {
      const ratioTick = enhanceRangeWithDefaultTick(ratioSlider, {
        min: 0,
        max: 100,
        step: 5,
        defaultValue: 20,
        unit: '%',
        label: '默认负面冲突占比 20%（正面 80%），点此或双击滑块归位',
        canEdit: () => !weightsLockedNow(),
        onBlocked: () => {
          ensureWeightsEditable();
          patchPolarityDom();
        },
        onReset: (val) => {
          if (!ensureWeightsEditable()) {
            patchPolarityDom();
            return;
          }
          const gs = getGlobalSettings();
          gs.dailyNegativeRatio = normalizeNegativeRatio(val);
          clearPromptSlots();
          saveGlobalSettings(host);
          patchPolarityDom();
          onStateChanged?.({ skipMicroPanel: true });
        },
      });
      rangeTickCleanups.push(() => ratioTick.destroy());
    }

    for (const btn of el.querySelectorAll('[data-fd-polarity-toggle]')) {
      btn.addEventListener('click', (e) => {
        e.preventDefault?.();
        e.stopPropagation?.();
        const polarity = btn.getAttribute('data-fd-polarity-toggle') === 'negative' ? 'negative' : 'positive';
        const section = btn.closest?.('[data-fd-polarity-section]');
        const next = btn.getAttribute('aria-expanded') !== 'true';
        btn.setAttribute('aria-expanded', next ? 'true' : 'false');
        section?.classList?.toggle('fd-polarity-collapsed', !next);
        const state = readPolarityFoldState();
        state[polarity] = next;
        writePolarityFoldState(state);
        // 折叠只改本机展示态，不重建 DOM、不触发任何保存或抽选。
      });
    }

    el.querySelector('#fd_daily_weights_lock')?.addEventListener('click', (e) => {
      e.preventDefault?.();
      e.stopPropagation?.();
      const gs = getGlobalSettings();
      gs.dailyWeightsLocked = gs.dailyWeightsLocked !== true;
      saveGlobalSettings(host);
      syncWeightsLockDom();
    });

    // 题材池快捷钮：全开×1 跳过题材锁锁住的（保留其原权重）；全清一律清零；都必须阻止冒泡。
    el.querySelector('[data-fd-pool-fill]')?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!ensureWeightsEditable()) return;
      const cs = getChatState();
      const gs = getGlobalSettings();
      for (const m of dailyModuleCatalog()) {
        if (cs.blocks[m.id] === 'blocked') continue;
        if (isModuleLocked(gs, m.id)) continue;
        cs.blocks[m.id] = 'x1';
      }
      cs.activePresetId = '';
      clearPromptSlots();
      saveChatState(host);
      afterWeightMutation();
    });
    el.querySelector('[data-fd-pool-clear]')?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!ensureWeightsEditable()) return;
      const cs = getChatState();
      for (const m of dailyModuleCatalog()) cs.blocks[m.id] = 'off';
      cs.activePresetId = '';
      clearPromptSlots();
      saveChatState(host);
      afterWeightMutation();
    });

    // 分组一键微操：只动本组模块，其余组纹丝不动。
    const applyGroup = (groupId, fill) => {
      if (!ensureWeightsEditable()) return;
      const cs = getChatState();
      const gs = getGlobalSettings();
      const rawGroupId = String(groupId || '');
      const splitAt = rawGroupId.indexOf(':');
      const polarity = splitAt >= 0 ? rawGroupId.slice(0, splitAt) : '';
      const domain = splitAt >= 0 ? rawGroupId.slice(splitAt + 1) : rawGroupId;
      const groupModules = dailyModuleCatalog().filter((mod) => {
        if (polarity && modulePolarity(mod) !== polarity) return false;
        return domain === 'custom'
          ? mod.category === 'custom'
          : mod.category !== 'custom' && mod.domain === domain;
      });
      for (const m of groupModules) {
        if (cs.blocks[m.id] === 'blocked') continue;
        if (!fill) {
          cs.blocks[m.id] = 'off';
          continue;
        }
        if (isModuleLocked(gs, m.id)) continue;
        cs.blocks[m.id] = 'x1';
      }
      cs.activePresetId = '';
      clearPromptSlots();
      saveChatState(host);
      afterWeightMutation();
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
      focusPaletteAfterClose();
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
      clearDailyUndoPrompt();
      onStateChanged?.();
      render();
    }));
    el.querySelector('#fd_armed_daily_reroll')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      await lifecycle.rerollArmedDailyCue();
      clearDailyUndoPrompt();
      onStateChanged?.();
      render();
    }));
    el.querySelector('#fd_armed_daily_cancel')?.addEventListener('click', () => {
      cancelDailyPreviewFromUi();
    });

    // 跨 Tab 置顶挂起卡：重抽 / 重掷 / 取消三处入口共用同一条统一清理路径。
    el.querySelector('#fd_preview_daily_reroll')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      await lifecycle.rerollArmedDailyCue();
      clearDailyUndoPrompt();
      onStateChanged?.();
      render();
    }));
    for (const scopeBtn of el.querySelectorAll('[data-fd-borrow-scope]')) {
      scopeBtn.addEventListener('click', () => {
        const next = scopeBtn.getAttribute('data-fd-borrow-scope') === 'all' ? 'all' : 'selected';
        lifecycle.setDailyBorrowScope?.(next);
        render();
      });
    }
    el.querySelector('#fd_borrow_mod_toggle')?.addEventListener('click', () => {
      borrowModulePickerOpen = !borrowModulePickerOpen;
      render();
    });
    for (const modBtn of el.querySelectorAll('[data-fd-borrow-mod]')) {
      modBtn.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
        const modId = modBtn.getAttribute('data-fd-borrow-mod');
        if (!modId) return;
        borrowModulePickerOpen = false;
        await lifecycle.armDailyFromModule?.(modId);
        clearDailyUndoPrompt();
        onStateChanged?.();
        render();
      }));
    }
    el.querySelector('#fd_preview_daily_undo')?.addEventListener('click', () => {
      undoDailyPreviewFromUi();
    });
    el.querySelector('#fd_preview_daily_undo_inline')?.addEventListener('click', () => {
      undoDailyPreviewFromUi();
    });
    el.querySelector('#fd_preview_daily_cancel')?.addEventListener('click', () => {
      cancelDailyPreviewFromUi();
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

    // ---------- 故事链 Tab（纯机械织布 + 手牌气泡） ----------
    const arcPane = el.querySelector('[data-fd-pane="arc"]');
    const isPureSolo = () => {
      try {
        return resolveDomainContext(getGlobalSettings(), getChatState(), getRuntimeData?.())?.isPureSolo === true;
      } catch {
        return false;
      }
    };
    const saveAndRefresh = () => {
      saveChatState(host);
      onStateChanged?.();
      if (isOpen) render();
    };

    el.querySelector('#fd_open_prompt_inspector')?.addEventListener('click', () => {
      onOpenPromptInspector?.();
    });
    for (const btn of el.querySelectorAll('[data-fd-open-inspector]')) {
      btn.addEventListener('click', () => {
        onOpenPromptInspector?.();
      });
    }

    // 故事链步骤条跳转、高级设定折叠记忆、独立覆盖选择器原位交互（Zero Jump）
    const focusMissingArcField = (fieldKey) => {
      const target = el.querySelector(`[data-fd-arc-field="${fieldKey}"]`);
      if (!target) return;
      target.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      target.classList?.remove?.('fd-arc-step-pulse');
      // 触发重排以重播脉冲动画
      void target.offsetWidth;
      target.classList?.add?.('fd-arc-step-pulse');
      setTimeout(() => {
        try { target.classList?.remove?.('fd-arc-step-pulse'); } catch { /* noop */ }
      }, 1050);
    };

    const syncArcLauncherLiveStatus = () => {
      const lexicon = arcLexicon(getRuntimeData());
      const gs = getGlobalSettings();
      const chipsWrap = el.querySelector('#fd_arc_theme_chips');
      if (chipsWrap) chipsWrap.innerHTML = buildThemeChipsHtml(lexicon);
      const themeToggleBtn = el.querySelector('#fd_arc_theme_picker_open');
      if (themeToggleBtn) {
        themeToggleBtn.textContent = `${launcherThemes.length > 0 ? '修改题材' : '＋ 选择题材'} · 已选 ${launcherThemes.length} 个`;
      }
      const themeStep = el.querySelector('[data-fd-arc-step="theme"]');
      if (themeStep) {
        const done = launcherThemes.length > 0 && launcherThemes.some((t) => t.primary === true);
        themeStep.classList?.toggle?.('is-done', done);
        const st = themeStep.querySelector('.fd-arc-step-state');
        if (st) st.textContent = done ? '✓' : '○';
        const lbl = themeStep.querySelector('.fd-arc-step-label');
        if (lbl) lbl.textContent = `② 题材${launcherThemes.length > 0 ? `(${launcherThemes.length})` : ''}`;
      }
      const selectedSkeleton = arcSkeletonOf(lexicon, launcherSkeletonId);
      const skWrap = el.querySelector('#fd_arc_skeleton_selected');
      if (skWrap) {
        skWrap.classList?.toggle?.('fd-empty', !selectedSkeleton);
        skWrap.innerHTML = selectedSkeleton
          ? `<strong>${escapeHtml(selectedSkeleton.name || selectedSkeleton.title || selectedSkeleton.id)}</strong>
             <span class="fd-muted-note">${isSandboxSkeleton(selectedSkeleton) ? '自由积木 · 2–8 节' : `固定 ${selectedSkeleton.fixedBeats || selectedSkeleton.beats?.length || 0} 节`} · ${escapeHtml(selectedSkeleton.rhythm || (selectedSkeleton.beats || []).map((beat) => beat.phase).join(' → '))}</span>`
          : '<span class="fd-muted-note">尚未选择结构骨架</span>';
      }
      const skToggleBtn = el.querySelector('#fd_arc_skeleton_picker_open');
      if (skToggleBtn) skToggleBtn.textContent = selectedSkeleton ? '更换骨架' : '选择骨架';
      const skStep = el.querySelector('[data-fd-arc-step="skeleton"]');
      if (skStep) {
        const done = Boolean(selectedSkeleton);
        skStep.classList?.toggle?.('is-done', done);
        const st = skStep.querySelector('.fd-arc-step-state');
        if (st) st.textContent = done ? '✓' : '○';
        const lbl = skStep.querySelector('.fd-arc-step-label');
        if (lbl) lbl.textContent = `③ ${done ? (selectedSkeleton.name || selectedSkeleton.title || selectedSkeleton.id) : '骨架'}`;
      }
      updateLauncherGate(el);
    };

    const syncArcAdvancedSummary = () => {
      const gs = getGlobalSettings();
      const twistOn = launcherTwistEnabled ?? (gs.arcTwistEnabled !== false);
      const pace = launcherPace(gs);
      const remind = launcherRemind(gs);
      const sum = el.querySelector('#fd_arc_advanced_summary');
      if (sum) sum.textContent = `${twistOn ? '暗牌' : '明牌'} · ${pace === 'compact' ? '紧凑节奏' : '常规节奏'} · ${remind === 0 ? '关闭提醒' : `${remind}轮提醒`}`;
    };

    const advDetails = el.querySelector('#fd_arc_advanced');
    advDetails?.addEventListener('toggle', () => {
      arcAdvancedOpen = Boolean(advDetails.open);
    });

    for (const stepBtn of el.querySelectorAll('[data-fd-arc-step]')) {
      stepBtn.addEventListener('click', () => {
        focusMissingArcField(stepBtn.getAttribute('data-fd-arc-step'));
      });
    }

    const pickerOverlay = el.querySelector('.fd-arc-picker-overlay');
    pickerOverlay?.addEventListener('click', (e) => {
      const target = e.target;
      if (target === pickerOverlay) {
        arcThemePickerOpen = false;
        arcSkeletonPickerOpen = false;
        arcBlueprintPickerOpen = false;
        render();
        return;
      }
      const pickerClose = target.closest?.('[data-fd-arc-picker-close]');
      if (pickerClose) {
        const kind = pickerClose.getAttribute('data-fd-arc-picker-close');
        if (kind === 'theme') arcThemePickerOpen = false;
        else if (kind === 'skeleton') arcSkeletonPickerOpen = false;
        else if (kind === 'blueprint') arcBlueprintPickerOpen = false;
        render();
        return;
      }
      const familyBtn = target.closest?.('[data-fd-theme-family]');
      if (familyBtn) {
        arcThemeFamily = familyBtn.getAttribute('data-fd-theme-family') || 'all';
        render();
        return;
      }
      const blueprintTab = target.closest?.('[data-fd-blueprint-category]');
      if (blueprintTab) {
        arcBlueprintCategory = blueprintTab.getAttribute('data-fd-blueprint-category') || 'all';
        render();
        return;
      }
      const pickThemeBtn = target.closest?.('[data-fd-pick-theme]');
      if (pickThemeBtn) {
        const id = pickThemeBtn.getAttribute('data-fd-pick-theme');
        const existing = launcherThemes.find((theme) => theme.id === id);
        if (existing) {
          if (launcherThemes.length <= 1) {
            showToastMessage('至少保留 1 个题材');
            return;
          }
          launcherThemes = launcherThemes.filter((theme) => theme.id !== id);
          if (launcherThemes.length > 0 && !launcherThemes.some((theme) => theme.primary)) launcherThemes[0].primary = true;
        } else {
          launcherThemes = [...launcherThemes, { id, primary: launcherThemes.length === 0 }];
        }
        launcherError = '';
        // 原位局部 DOM 切换：不重建微面板、不触碰搜索框焦点、0px 滚动/位置漂移。
        const lexicon = arcLexicon(getRuntimeData());
        const selMap = new Map(launcherThemes.map((t) => [t.id, t]));
        for (const card of pickerOverlay.querySelectorAll('[data-fd-pick-theme]')) {
          const cid = card.getAttribute('data-fd-pick-theme');
          const picked = selMap.get(cid);
          const isSel = Boolean(picked);
          const isPri = picked?.primary === true;
          card.classList?.toggle?.('fd-selected', isSel);
          card.classList?.toggle?.('fd-primary', isPri);
          card.setAttribute?.('aria-pressed', isSel ? 'true' : 'false');
          const mark = card.querySelector('.fd-arc-theme-card-mark');
          if (mark) {
            mark.hidden = !isSel;
            if (isSel) mark.textContent = isPri ? '★ 主核' : '✦ 已选';
          }
        }
        const summaryEl = pickerOverlay.querySelector('#fd_arc_theme_picker_summary');
        if (summaryEl) {
          const primaryNames = launcherThemes.filter((t) => t.primary).map((t) => arcModuleOf(lexicon, t.id)?.name || t.id);
          summaryEl.textContent = `已选 ${launcherThemes.length} 个${primaryNames.length ? ` · 主核：★ ${primaryNames.join('、')}` : ''}`;
        }
        syncArcLauncherLiveStatus();
        return;
      }
      const skeletonBtn = target.closest?.('[data-fd-pick-skeleton]');
      if (skeletonBtn) {
        const id = skeletonBtn.getAttribute('data-fd-pick-skeleton');
        const lexicon = arcLexicon(getRuntimeData());
        const skeleton = arcSkeletonOf(lexicon, id);
        if (!skeleton) return;
        launcherSkeletonId = id;
        const tones = endingToneOptions(lexicon);
        if (skeleton.defaultEndingTone && tones.some((tone) => tone.id === skeleton.defaultEndingTone)) {
          launcherEndingTone = skeleton.defaultEndingTone;
        }
        if (isSandboxSkeleton(skeleton)) {
          const phases = (skeleton.beats || []).map((beat) => beat.phase).filter((phase) => ['P1', 'P2', 'P3', 'P4'].includes(phase));
          launcherSandboxPhases = phases.length >= 2 ? phases.slice(0, 8) : ['P1', 'P2', 'P3', 'P4'];
        }
        launcherError = '';
        // 原位局部切换选中态：保留覆盖层由用户点「✓ 完成选择」关闭，0px 跳动。
        for (const card of pickerOverlay.querySelectorAll('[data-fd-pick-skeleton]')) {
          const isSel = card.getAttribute('data-fd-pick-skeleton') === id;
          card.classList?.toggle?.('fd-active', isSel);
          card.setAttribute?.('aria-pressed', isSel ? 'true' : 'false');
        }
        const summaryEl = pickerOverlay.querySelector('#fd_arc_skeleton_picker_summary');
        if (summaryEl) summaryEl.textContent = `已选：${skeleton.name || skeleton.title || skeleton.id}`;
        syncArcLauncherLiveStatus();
        return;
      }
      const blueprintBtn = target.closest?.('[data-fd-blueprint]');
      if (blueprintBtn) {
        const id = blueprintBtn.getAttribute('data-fd-blueprint');
        const lexicon = arcLexicon(getRuntimeData());
        const bp = (lexicon?.blueprints || []).find((item) => item.id === id);
        if (!bp) return;
        applyBlueprintToForm(bp, getGlobalSettings());
        arcBlueprintPickerOpen = false;
        render();
      }
    });

    pickerOverlay?.addEventListener('input', (e) => {
      if (e?.isComposing || safeTextGuard?.isEventComposing?.(e)) return;
      if (e.target?.id === 'fd_arc_theme_search') {
        arcThemeSearch = e.target.value;
        debouncedArcThemeSearch();
      }
    });

    if (arcPane) {
      arcPane.addEventListener('click', (e) => {
        const target = e.target;
        const pickerToggle = target.closest?.('[data-fd-arc-picker-toggle]');
        if (pickerToggle) {
          const kind = pickerToggle.getAttribute('data-fd-arc-picker-toggle');
          if (kind === 'theme') {
            arcThemePickerOpen = !arcThemePickerOpen;
            arcSkeletonPickerOpen = false;
            arcBlueprintPickerOpen = false;
          } else if (kind === 'skeleton') {
            arcSkeletonPickerOpen = !arcSkeletonPickerOpen;
            arcThemePickerOpen = false;
            arcBlueprintPickerOpen = false;
          } else {
            arcBlueprintPickerOpen = !arcBlueprintPickerOpen;
            arcThemePickerOpen = false;
            arcSkeletonPickerOpen = false;
          }
          render();
          return;
        }
        const pickerClose = target.closest?.('[data-fd-arc-picker-close]');
        if (pickerClose) {
          const kind = pickerClose.getAttribute('data-fd-arc-picker-close');
          if (kind === 'theme') arcThemePickerOpen = false;
          else if (kind === 'skeleton') arcSkeletonPickerOpen = false;
          else if (kind === 'blueprint') arcBlueprintPickerOpen = false;
          render();
          return;
        }
        const familyBtn = target.closest?.('[data-fd-theme-family]');
        if (familyBtn) {
          arcThemeFamily = familyBtn.getAttribute('data-fd-theme-family') || 'all';
          render();
          return;
        }
        const blueprintTab = target.closest?.('[data-fd-blueprint-category]');
        if (blueprintTab) {
          arcBlueprintCategory = blueprintTab.getAttribute('data-fd-blueprint-category') || 'all';
          render();
          return;
        }
        const pickThemeBtn = target.closest?.('[data-fd-pick-theme]');
        if (pickThemeBtn) {
          const id = pickThemeBtn.getAttribute('data-fd-pick-theme');
          const existing = launcherThemes.find((theme) => theme.id === id);
          if (existing) {
            if (launcherThemes.length <= 1) {
              showToastMessage('至少保留 1 个题材');
              return;
            }
            launcherThemes = launcherThemes.filter((theme) => theme.id !== id);
            if (launcherThemes.length > 0 && !launcherThemes.some((theme) => theme.primary)) launcherThemes[0].primary = true;
          } else {
            launcherThemes = [...launcherThemes, { id, primary: launcherThemes.length === 0 }];
          }
          launcherError = '';
          render();
          return;
        }
        const starBtn = target.closest?.('[data-fd-arc-theme-star]');
        if (starBtn) {
          const id = starBtn.getAttribute('data-fd-arc-theme-star');
          const targetTheme = launcherThemes.find((theme) => theme.id === id);
          if (!targetTheme) return;
          const primaryCount = launcherThemes.filter((theme) => theme.primary).length;
          if (targetTheme.primary) {
            if (primaryCount <= 1) {
              showToastMessage('至少保留 1 个 ★ 主核题材');
              return;
            }
            targetTheme.primary = false;
          } else {
            if (primaryCount >= 2) {
              showToastMessage('最多 2 个 ★ 主核题材');
              return;
            }
            targetTheme.primary = true;
          }
          render();
          return;
        }
        const removeThemeBtn = target.closest?.('[data-fd-arc-theme-remove]');
        if (removeThemeBtn) {
          if (launcherThemes.length <= 1) {
            showToastMessage('至少保留 1 个题材');
            return;
          }
          const id = removeThemeBtn.getAttribute('data-fd-arc-theme-remove');
          launcherThemes = launcherThemes.filter((theme) => theme.id !== id);
          if (launcherThemes.length > 0 && !launcherThemes.some((theme) => theme.primary)) launcherThemes[0].primary = true;
          render();
          return;
        }
        const skeletonBtn = target.closest?.('[data-fd-pick-skeleton]');
        if (skeletonBtn) {
          const id = skeletonBtn.getAttribute('data-fd-pick-skeleton');
          const lexicon = arcLexicon(getRuntimeData());
          const skeleton = arcSkeletonOf(lexicon, id);
          if (!skeleton) return;
          launcherSkeletonId = id;
          const tones = endingToneOptions(lexicon);
          if (skeleton.defaultEndingTone && tones.some((tone) => tone.id === skeleton.defaultEndingTone)) {
            launcherEndingTone = skeleton.defaultEndingTone;
          }
          if (isSandboxSkeleton(skeleton)) {
            const phases = (skeleton.beats || []).map((beat) => beat.phase).filter((phase) => ['P1', 'P2', 'P3', 'P4'].includes(phase));
            launcherSandboxPhases = phases.length >= 2 ? phases.slice(0, 8) : ['P1', 'P2', 'P3', 'P4'];
          }
          arcSkeletonPickerOpen = false;
          launcherError = '';
          render();
          return;
        }
        const blueprintBtn = target.closest?.('[data-fd-blueprint]');
        if (blueprintBtn) {
          const id = blueprintBtn.getAttribute('data-fd-blueprint');
          const lexicon = arcLexicon(getRuntimeData());
          const bp = (lexicon?.blueprints || []).find((item) => item.id === id);
          if (!bp) return;
          applyBlueprintToForm(bp, getGlobalSettings());
          render();
          return;
        }
        if (target.id === 'fd_arc_apply_blueprint') {
          const lexicon = arcLexicon(getRuntimeData());
          const bp = (lexicon?.blueprints || []).find((item) => item.id === selectedBlueprintId);
          if (bp) {
            applyBlueprintToForm(bp, getGlobalSettings());
            arcBlueprintPickerOpen = false;
            render();
          }
          return;
        }
        if (target.id === 'fd_arc_use_last') {
          const setup = getGlobalSettings().lastArcSetup;
          if (setup) {
            applySetupToForm(setup, { includeGravity: false });
            if (Array.isArray(setup.sandboxPhases)) launcherSandboxPhases = setup.sandboxPhases.slice(0, 8);
            launcherError = '';
            render();
          }
          return;
        }
        if (target.id === 'fd_arc_gravity_refs_toggle') {
          launcherShowRefs = !launcherShowRefs;
          render();
          return;
        }
        if (target.id === 'fd_arc_gravity_refs_shuffle') {
          const lexicon = arcLexicon(getRuntimeData());
          const total = gravityReferences(lexicon).length;
          gravityRefOffset = total > 0 ? (gravityRefOffset + 3) % total : 0;
          render();
          return;
        }
        const refBtn = target.closest?.('[data-fd-gravity-ref]');
        if (refBtn) {
          const lexicon = arcLexicon(getRuntimeData());
          const id = refBtn.getAttribute('data-fd-gravity-ref');
          const ref = gravityReferences(lexicon).find((item) => item.id === id);
          if (ref) {
            launcherGravity = ref.text;
            launcherShowRefs = false;
            launcherError = '';
            render();
          }
          return;
        }
        const paceBtn = target.closest?.('[data-fd-arc-pace]');
        if (paceBtn) {
          const next = paceBtn.getAttribute('data-fd-arc-pace');
          if (next === 'natural' || next === 'compact') {
            launcherPaceMode = next;
            launcherError = '';
            render();
          }
          return;
        }
        const remindBtn = target.closest?.('[data-fd-arc-remind]');
        if (remindBtn) {
          launcherRemindInterval = normalizeArcRemindInterval(
            remindBtn.getAttribute('data-fd-arc-remind'),
            launcherRemind(getGlobalSettings()),
          );
          render();
          return;
        }
        if (target.id === 'fd_arc_start' || target.closest?.('#fd_arc_start')) {
          const missing = missingLauncherFields(getGlobalSettings());
          if (missing.length > 0) {
            showToastMessage(`请先完成：${missing.join('、')}`);
            updateLauncherGate(el);
            const firstField = !String(launcherGravity || '').trim()
              ? 'gravity'
              : (launcherThemes.length === 0 || !launcherThemes.some((t) => t.primary === true)
                ? 'theme'
                : 'skeleton');
            focusMissingArcField(firstField);
            return;
          }
          handleStartArc();
          return;
        }

        // 运行态
        const handStrip = target.closest?.('[data-fd-hand-strip]');
        if (handStrip) {
          onOpenHandPopover?.(handStrip);
          return;
        }
        if (target.id === 'fd_arc_draw_one') {
          if (lifecycle.getInFlightTurn?.()) return;
          const arc = getChatState()?.activeArc;
          if (!arc) return;
          const lexicon = arcLexicon(getRuntimeData());
          arc.manualRestOverride = 'force_weave';
          ensurePendingHand(arc, lexicon, { force: true, dailyIsPureSolo: isPureSolo() });
          saveAndRefresh();
          return;
        }
        if (target.id === 'fd_arc_pivot_toggle') {
          if (lifecycle.getInFlightTurn?.()) return;
          const arc = getChatState()?.activeArc;
          if (!arc) return;
          const lexicon = arcLexicon(getRuntimeData());
          armPivotNextTurn(arc, arc.pivotArmed !== true, lexicon, { dailyIsPureSolo: isPureSolo() });
          saveAndRefresh();
          return;
        }
        if (target.id === 'fd_arc_skip_next') {
          if (lifecycle.getInFlightTurn?.()) return;
          const arc = getChatState()?.activeArc;
          if (!arc) return;
          skipToNextBeat(arc, arcLexicon(getRuntimeData()), { dailyIsPureSolo: isPureSolo() });
          saveAndRefresh();
          return;
        }
        if (target.id === 'fd_arc_conclude') {
          if (lifecycle.getInFlightTurn?.()) return;
          const chatState = getChatState();
          if (!chatState?.activeArc) return;
          concludeArc(chatState, arcLexicon(getRuntimeData()));
          saveAndRefresh();
          return;
        }
        if (target.id === 'fd_arc_finale_card') {
          if (lifecycle.getInFlightTurn?.()) return;
          const arc = getChatState()?.activeArc;
          if (!arc) return;
          arc.manualRestOverride = 'force_weave';
          ensurePendingHand(arc, arcLexicon(getRuntimeData()), { force: true, dailyIsPureSolo: isPureSolo() });
          saveAndRefresh();
          return;
        }
        if (target.id === 'fd_arc_review') {
          close();
          focusPaletteAfterClose();
          onOpenArcReview?.();
          return;
        }
        if (target.id === 'fd_arc_early_finale') {
          if (lifecycle.getInFlightTurn?.()) return;
          earlyFinaleConfirm = !earlyFinaleConfirm;
          cancelArcConfirm = false;
          render();
          return;
        }
        if (target.id === 'fd_arc_early_finale_yes') {
          if (lifecycle.getInFlightTurn?.()) return;
          const arc = getChatState()?.activeArc;
          earlyFinaleConfirm = false;
          if (arc) {
            jumpToFinale(arc, arcLexicon(getRuntimeData()), { dailyIsPureSolo: isPureSolo() });
            clearPromptSlots();
            saveAndRefresh();
          } else {
            render();
          }
          return;
        }
        if (target.id === 'fd_arc_early_finale_no') {
          earlyFinaleConfirm = false;
          render();
          return;
        }
        if (target.id === 'fd_arc_pause') {
          const arc = getChatState()?.activeArc;
          if (!arc) return;
          if (typeof lifecycle.setArcPaused === 'function') {
            lifecycle.setArcPaused(!arc.paused);
          } else {
            toggleArcPaused(arc);
            clearPromptSlots();
          }
          saveAndRefresh();
          return;
        }
        if (target.id === 'fd_arc_cancel_btn') {
          cancelArcConfirm = !cancelArcConfirm;
          earlyFinaleConfirm = false;
          render();
          return;
        }
        if (target.id === 'fd_arc_cancel_yes') {
          const cs = getChatState();
          cancelActiveArc(cs);
          clearPromptSlots();
          cancelArcConfirm = false;
          saveAndRefresh();
          return;
        }
        if (target.id === 'fd_arc_cancel_no') {
          cancelArcConfirm = false;
          render();
          return;
        }

        // 结案软着陆
        if (target.id === 'fd_concluded_undo') {
          const cs = getChatState();
          undoConcludeArc(cs, arcLexicon(getRuntimeData()), { dailyIsPureSolo: isPureSolo() });
          saveAndRefresh();
          return;
        }
        if (target.id === 'fd_concluded_dismiss') {
          dismissConcludedArc(getChatState());
          saveAndRefresh();
          return;
        }
        if (target.id === 'fd_concluded_next') {
          const concluded = getChatState()?.lastConcludedArc;
          const prev = concluded?.arc;
          if (prev) {
            launcherFromConcluded = true;
            selectedBlueprintId = '';
            launcherError = '';
            launcherGravity = prev.arcGravity || '';
            launcherThemes = (prev.selectedThemes || []).map((theme) => ({ id: theme.id, primary: theme.primary === true }));
            launcherSkeletonId = prev.skeletonId || '';
            launcherEndingTone = prev.endingTone || '';
            launcherPaceMode = prev.paceMode || null;
            launcherRemindInterval = prev.remindInterval !== undefined && prev.remindInterval !== null
              ? normalizeArcRemindInterval(prev.remindInterval, ARC_REMIND_INTERVAL_DEFAULT)
              : null;
            launcherPreferredTwistLifecycle = prev.twist?.lifecycle || 'mid_ambush';
            launcherTwistEnabled = Boolean(prev.twist);
            launcherUndercurrentMode = prev.undercurrentMode === true;
            const prevPhases = (prev.beats || []).map((beat) => beat.phase).filter((phase) => ['P1', 'P2', 'P3', 'P4'].includes(phase));
            launcherSandboxPhases = prevPhases.length >= 2 ? prevPhases.slice(0, 8) : ['P1', 'P2', 'P3', 'P4'];
          }
          render();
          return;
        }
        if (target.id === 'fd_sandbox_add') {
          if (launcherSandboxPhases.length >= 8) return;
          launcherSandboxPhases = [...launcherSandboxPhases, 'P2'];
          render();
          return;
        }
        const sandboxRemove = target.closest?.('[data-fd-sandbox-remove]');
        if (sandboxRemove) {
          if (launcherSandboxPhases.length <= 2) return;
          const idx = Number(sandboxRemove.getAttribute('data-fd-sandbox-remove'));
          launcherSandboxPhases = launcherSandboxPhases.filter((_, i) => i !== idx);
          render();
          return;
        }
      });
    }

    arcPane?.addEventListener('input', (e) => {
      if (e?.isComposing || safeTextGuard?.isEventComposing?.(e)) return;
      if (e.target?.id === 'fd_arc_remind_interval') {
        const raw = String(e.target.value ?? '').trim();
        if (raw === '') return;
        launcherRemindInterval = normalizeArcRemindInterval(raw, launcherRemind(getGlobalSettings()));
        syncLauncherRemindUi(el, launcherRemindInterval);
        return;
      }
      if (e.target?.id === 'fd_arc_gravity') {
        launcherGravity = e.target.value;
        gravityDraftSaver.schedule(launcherGravity);
        updateLauncherGate(el);
        return;
      }
      if (e.target?.id === 'fd_arc_theme_search') {
        arcThemeSearch = e.target.value;
        // 防抖重绘，杜绝打字期打断中文 IME 组合态。
        debouncedArcThemeSearch();
      }
    });
    arcPane?.addEventListener('change', (e) => {
      const t = e.target;
      if (!t) return;
      if (t.id === 'fd_arc_remind_interval') {
        launcherRemindInterval = normalizeArcRemindInterval(t.value, launcherRemind(getGlobalSettings()));
        render();
        return;
      }
      if (t.id === 'fd_arc_ending_tone') {
        launcherEndingTone = t.value;
        return;
      }
      if (t.id === 'fd_arc_twist_enabled') {
        launcherTwistEnabled = Boolean(t.checked);
        syncArcAdvancedSummary();
        return;
      }
      if (t.id === 'fd_arc_undercurrent_mode') {
        launcherUndercurrentMode = Boolean(t.checked);
        return;
      }
      if (t.hasAttribute?.('data-fd-sandbox-phase')) {
        const idx = Number(t.getAttribute('data-fd-sandbox-phase'));
        if (Number.isFinite(idx) && launcherSandboxPhases[idx]) {
          launcherSandboxPhases = launcherSandboxPhases.map((phase, i) => (i === idx ? t.value : phase));
        }
      }
    });
    // 废除无条件强制抢焦点回搜索框：仅当重绘前用户正在搜索框内输入时，由 restoreFocusState 恢复焦点。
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
      cancelDailyPreviewFromUi();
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
      if (typeof lifecycle.setEventDiceEnabled === 'function') {
        lifecycle.setEventDiceEnabled(true);
      } else {
        const gs = getGlobalSettings();
        gs.dice = gs.dice || {};
        gs.dice.eventDiceEnabled = true;
        clearPromptSlots();
        saveGlobalSettings(host);
      }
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
      focusPaletteAfterClose();
      onOpenWorkbench?.('dice');
    });

    // ---------- 底部实况 ----------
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
    hydrateLauncherDraftIfNeeded();
    isOpen = true;
    bindMicroPanelEscapeLayer();
    ensureEl();
    attachPositionObservers();
    render();
    positionPanel(lastAnchorEl);
    onOverlayVisibilityChanged?.();
  }

  function open(anchorEl, tab) {
    if (anchorEl !== undefined) lastAnchorEl = anchorEl;
    if (normalizeTab(tab)) rememberedTab = normalizeTab(tab);
    hydrateLauncherDraftIfNeeded();
    isOpen = true;
    bindMicroPanelEscapeLayer();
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
    notifyDailyPreviewCancelled: () => armDailyUndoPrompt(),
    clearDailyUndoPrompt,
    flushDrafts: () => gravityDraftSaver.flush(),
  };
}
