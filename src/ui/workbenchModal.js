import {
  APP_DISPLAY_NAME,
  ARC_PACE_COPY,
  DAILY_TRACKS,
  DAILY_SECTION_META_BY_TRACK,
  DEFAULT_LOCKED_MODULE_IDS,
  EXT_KEY,
  L2_POSITIONS,
  MODULE_DOMAIN_GROUPS,
  MODULE_ORDER,
  THEMES,
} from '../constants.js';
import { resolveDailyModuleRates } from '../dailyDiversification.js';
import {
  buildExportFilename,
  estimateGlobalSizeBytes,
  exportCustomPack,
  exportEngineConfig,
  saveChatState as rawSaveChatState,
  saveGlobalSettings as rawSaveGlobalSettings,
  validateAndImportConfig,
  validateAndImportPack,
} from '../storage.js';
import { listAvailableProfiles, testWriterConnection } from '../core/writerChannel.js';
import { invalidateLexiconCache } from '../core/lexiconRegistry.js';
import { callDecisionModel, makeDecisionKeyId, normalizeDecisionOrigin } from '../decisionAdapter.js';
import { describeDecisionProvider, getDecisionProvider, listDecisionProviders } from '../decisionProviders.js';
import {
  clearDecisionFailureCooldown,
  getDecisionConfig,
  getDecisionReadiness,
  resolveDecisionEndpoint,
  resolveProviderKey,
} from '../decisionGateway.js';
import { clearAllExtensionPrompts } from '../engines/pipeline/turnTransaction.js';
import {
  DICE_TIER_COLORS,
  autoAlignDiceScale,
  cloneDiceScale,
  listDiceScales,
  newCustomDiceScale,
  rollWithScale,
  validateDiceScale,
} from '../diceEngine.js';
import { applyTheme } from './themeManager.js';
import { createWorkshopView } from './workshopView.js';
import { loadWorkshopPrefs, updateWorkshopPrefs } from './workshopV2Prefs.js';
import {
  createFocusTrap,
  escapeHtml,
  registerEscapeLayer,
  renderSegmented,
  renderSettingRow,
  renderStatusPill,
  withButtonLock,
} from './dom.js';
import { clearDiagnostics, getDiagnostics, reportError } from '../core/diagnostics.js';
import {
  ARC_REMIND_INTERVAL_DEFAULT,
  createDefaultGlobalSettings,
  enforceUiDisplayInvariants,
  FLOATING_BAR_MODES,
  FLOOR_CAPSULE_POSITIONS,
  normalizeArcRemindInterval,
} from '../core/schema.js';
import { fetchModelList } from '../core/modelFetcher.js';
import { attachDesktopWindow } from './windowManager.js';
import {
  attachSafeTextDelegation,
  bindMobileKeyboardGuard,
  debounce,
  enhanceRangeWithDefaultTick,
  preserveScrollPositions,
} from './domUtils.js';
import {
  fontScaleQuickHtml,
  fontScaleSettingsCardHtml,
  getAppliedFontScale,
  handleFontScaleQuickClick,
  syncFontScaleUi,
} from './uiScaleManager.js';

/** 卡片所属域：创意工坊的 4 大分组筛选按它归类。 */
const domainOfModule = (moduleId) => MODULE_ORDER.find((m) => m.id === moduleId)?.domain || '';

/** 扩展版本：manifest 由打包流程维护，排障报告这里用兜底展示值。 */
const EXTENSION_VERSION = '1.4.1.1';

// ---------- 纯函数工具（可导出复用，不在顶层触碰 DOM / 全局设置） ----------

/** 通用整数钳制：非法值回退 fallback，否则夹在 [min, max]。 */
const clampInt = (value, min, max, fallback) => {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
};

/** 读取并归一化一个外部接口地址：去首尾空白，缺失时视为空串。 */
function normalizeEndpoint(value) {
  return typeof value === 'string' ? value.trim() : String(value ?? '').trim();
}

/**
 * 检测导入配置会覆盖哪些外部接口地址。
 * 仅比较 writerApi.endpoint 与 decision.baseUrl：去空白后相等（含空→空）不算变更。
 * 传入导出文件原始 payload（含 config 包裹）或已合并的设置对象均可。
 *
 * @param {object} incoming 待导入的配置
 * @param {object} current 当前生效的配置
 * @returns {{ field: 'writerApi.endpoint' | 'decision.baseUrl', oldValue: string, newValue: string }[]}
 */
export function detectExternalEndpointChanges(incoming, current) {
  const unwrap = (settings) => {
    if (!settings || typeof settings !== 'object') return {};
    const cfg = settings.config;
    return cfg && typeof cfg === 'object' && !Array.isArray(cfg) ? cfg : settings;
  };
  const incomingRoot = unwrap(incoming);
  const currentRoot = unwrap(current);
  const hasOwn = (obj, key) => Boolean(obj) && Object.prototype.hasOwnProperty.call(obj, key);
  const readers = [
    { field: 'writerApi.endpoint', read: (root) => normalizeEndpoint(root?.writerApi?.endpoint), present: (root) => hasOwn(root?.writerApi, 'endpoint') },
    { field: 'decision.baseUrl', read: (root) => normalizeEndpoint(root?.decision?.baseUrl), present: (root) => hasOwn(root?.decision, 'baseUrl') },
  ];
  const changes = [];
  for (const { field, read, present } of readers) {
    // 字段缺失代表「不覆盖」，不是「清空」；显式空串才视为真实变更。
    if (!present(incomingRoot)) continue;
    const oldValue = read(currentRoot);
    const newValue = read(incomingRoot);
    if (oldValue === newValue) continue;
    changes.push({ field, oldValue, newValue });
  }
  return changes;
}

/** 敏感字段名：命中时整个值掩蔽。 */
const SENSITIVE_FIELD_RE = /(api[-_]?key|authorization|access[-_]?token|refresh[-_]?token|secret|password|cookie)/i;

/** 脱敏单个字符串：剥离 URL 查询串，掩蔽 sk-… / Bearer … 与 key=value 形式的密钥。 */
function redactSensitiveString(value) {
  let out = String(value ?? '');
  // URL 的查询串/锚点常携带 key=...，先整体剥掉。
  out = out.replace(/https?:\/\/[^\s"'<>]+/gi, (url) => url.replace(/[?#][\s\S]*$/, ''));
  out = out.replace(/\bsk-[A-Za-z0-9_-]{3,}/g, 'sk-***');
  out = out.replace(/\bBearer\s+[^\s"',;]+/gi, 'Bearer ***');
  out = out.replace(/\b(api[-_]?key|token|secret|password)=([^&\s"']+)/gi, '$1=***');
  return out;
}

/** 递归脱敏 detail：敏感字段名整值掩蔽，普通字符串按内容脱敏，深度上限防爆栈。 */
function redactSensitiveValue(value, key = '', depth = 0) {
  if (depth > 8) return '[深度截断]';
  if (typeof value === 'string') return SENSITIVE_FIELD_RE.test(key) ? '***' : redactSensitiveString(value);
  if (Array.isArray(value)) return value.map((item) => redactSensitiveValue(item, key, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [childKey, childValue] of Object.entries(value)) {
      out[childKey] = redactSensitiveValue(childValue, childKey, depth + 1);
    }
    return out;
  }
  return value;
}

/** 安全 JSON 序列化：用 replacer 处理循环引用与 BigInt，不抛错。 */
function safeJsonStringify(value) {
  const seen = new WeakSet();
  return JSON.stringify(value, (_key, val) => {
    if (typeof val === 'bigint') return `${val}n`;
    if (val && typeof val === 'object') {
      if (seen.has(val)) return '[循环引用]';
      seen.add(val);
    }
    return val;
  });
}

/**
 * 构建可分享的脱敏排障报告（纯函数：不读 DOM、不改全局状态）。
 *
 * @param {Array<object>} entries getDiagnostics() 的日志条目
 * @param {{ version?: string, timestamp?: string, userAgent?: string, theme?: string }} [meta] 环境信息
 * @returns {string} 纯文本报告，可直接复制给开发者
 */
export function buildDiagnosticsReport(entries, meta = {}) {
  const list = Array.isArray(entries) ? entries : [];
  const safeMeta = meta && typeof meta === 'object' ? meta : {};
  const lines = [
    `=== ${APP_DISPLAY_NAME} 排障报告 ===`,
    `版本: ${safeMeta.version ? String(safeMeta.version) : 'unknown'}`,
    `时间: ${safeMeta.timestamp ? String(safeMeta.timestamp) : '-'}`,
    `主题: ${safeMeta.theme ? String(safeMeta.theme) : '-'}`,
    `UA: ${safeMeta.userAgent ? String(safeMeta.userAgent) : '-'}`,
    `诊断条目: ${list.length}`,
  ];
  list.forEach((entry, idx) => {
    const item = entry && typeof entry === 'object' ? entry : {};
    const atMs = Number(item.at);
    const at = Number.isFinite(atMs) && atMs > 0 ? new Date(atMs).toISOString() : '-';
    const scope = item.scope ? ` (${String(item.scope)})` : '';
    lines.push('');
    lines.push(`#${idx + 1} ${at} [${String(item.level || 'info').toUpperCase()}] ${String(item.code || '-')}${scope}`);
    lines.push(`  ${redactSensitiveString(item.message || '')}`);
    if (item.detail !== null && item.detail !== undefined) {
      lines.push(`  detail: ${safeJsonStringify(redactSensitiveValue(item.detail))}`);
    }
  });
  return lines.join('\n');
}

/** 复制文本到剪贴板：优先 Clipboard API，失败时退回临时 textarea。 */
async function copyTextToClipboard(text) {
  const nav = globalThis.navigator;
  if (nav?.clipboard?.writeText) {
    try {
      await nav.clipboard.writeText(text);
      return true;
    } catch (err) {
      reportError('workbench.copyDiagnostics', err);
    }
  }
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') return false;
  let area = null;
  try {
    area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', 'readonly');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    return Boolean(document.execCommand('copy'));
  } catch (err) {
    reportError('workbench.copyDiagnosticsFallback', err);
    return false;
  } finally {
    area?.remove();
  }
}

/**
 * 触发一次本地文件下载。浏览器不支持 Blob URL 时安全返回 false，
 * 界面仍保留「生成到文本框」的复制路径。
 */
function downloadTextFile(filename, text, mime = 'application/json;charset=utf-8') {
  const UrlCtor = globalThis.URL;
  const BlobCtor = globalThis.Blob;
  if (typeof document === 'undefined' || typeof UrlCtor?.createObjectURL !== 'function' || typeof BlobCtor !== 'function') {
    return false;
  }
  let url = '';
  let anchor = null;
  try {
    url = UrlCtor.createObjectURL(new BlobCtor([text], { type: mime }));
    anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click?.();
    return true;
  } catch (err) {
    reportError('workbench.downloadTextFile', err);
    return false;
  } finally {
    anchor?.remove?.();
    if (url) setTimeout(() => UrlCtor.revokeObjectURL?.(url), 0);
  }
}

// ---------- 4 大中心路由（旧 7 页签 id 全部兼容，未知 id 安全回落） ----------

/**
 * 把历史页签 id 解析为新信息架构落点。
 * 返回 { tab, subTab?, focusCard? }；未知 id 一律回落 rules，绝不产生死链。
 *
 * @param {unknown} tab 旧/新页签 id
 * @returns {{ tab: 'rules'|'models'|'studio'|'debug', subTab?: 'studio'|'cards'|'dice', focusCard?: 'writer'|'decision'|'lock' }}
 */
export function resolveWorkbenchTarget(tab) {
  const map = {
    overview: { tab: 'rules' }, appearance: { tab: 'rules' }, rules: { tab: 'rules' },
    lock: { tab: 'rules', focusCard: 'lock' },
    arc: { tab: 'rules' }, decision: { tab: 'models', focusCard: 'decision' },
    models: { tab: 'models' },
    // 新创意工坊为默认落点：旧入口 cards / studio 都进入 3 主轨工坊；旧卡池保留为显式入口 cardpool。
    cards: { tab: 'studio', subTab: 'studio' }, studio: { tab: 'studio', subTab: 'studio' },
    cardpool: { tab: 'studio', subTab: 'cards' }, dice: { tab: 'studio', subTab: 'dice' },
    data: { tab: 'debug' }, diagnostics: { tab: 'debug' }, debug: { tab: 'debug' },
  };
  const key = String(tab ?? '');
  // 用 hasOwnProperty 而不是直接取值：避免 '__proto__' / 'constructor' 等原型键被误当成落点。
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : { tab: 'rules' };
}

// ---------- 三档运行模式与高级调优的静态映射 ----------

// 故事链 v2.0 是纯机械引擎；运行模式只决定日常是否启用决策模型（Zone A/B/C）。
const RUN_TIER_PRESETS = {
  local: { dailySelectorMode: 'random', decisionEnabled: false },
  decision: { dailySelectorMode: 'decision', decisionEnabled: true },
};

const RUN_TIER_META = {
  local: { icon: '🛜', name: '纯本地零 API', desc: '机械故事链 + 日常随机袋，零 API 调用' },
  decision: { icon: '🧠', name: '决策智选', desc: '机械故事链 + 日常决策模型（Zone A/B/C）' },
};

/** 由当前设置反推所处档位；返回 '' 表示自定义组合。 */
function currentRunTier(gs) {
  const selector = gs?.dailySelectorMode || 'random';
  const decisionOn = Boolean(gs?.decision?.enabled);
  for (const [tierId, preset] of Object.entries(RUN_TIER_PRESETS)) {
    if (preset.dailySelectorMode === selector && preset.decisionEnabled === decisionOn) {
      return tierId;
    }
  }
  return '';
}

const HUBS = [
  { id: 'rules', label: '导演规则', shortLabel: '规则' },
  { id: 'models', label: '模型通道', shortLabel: '模型' },
  { id: 'studio', label: '创意工坊', shortLabel: '工坊' },
  { id: 'debug', label: '调试与备份', shortLabel: '调试' },
];

// 统一的内联 SVG 图标：不依赖系统 emoji 字体，四个页签风格与对齐完全一致。
const HUB_ICONS = {
  rules: '<path d="M4 6h8M16 6h4M4 12h4M12 12h8M4 18h10M18 18h2"/><circle cx="14" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="16" cy="18" r="2"/>',
  models: '<rect x="7" y="7" width="10" height="10" rx="2"/><path d="M9 3v4M15 3v4M9 17v4M15 17v4M3 9h4M3 15h4M17 9h4M17 15h4"/>',
  studio: '<path d="M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 0-4h-1a2 2 0 0 1 0-4h3a5 5 0 0 0 5-5c0-3-3.5-5-8-5Z"/><circle cx="8" cy="9" r="1"/><circle cx="12" cy="7" r="1"/><circle cx="16" cy="9" r="1"/>',
  debug: '<rect x="8" y="7" width="8" height="10" rx="4"/><path d="M8 11H4M20 11h-4M8 15H5M19 15h-3M9 7 7 5M15 7l2-2M9 17l-2 2M15 17l2 2"/>',
};

const hubIcon = (id) => `<svg class="fd-nav-icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${HUB_ICONS[id] || ''}</svg>`;

// 主题色板只做视觉预览，真实配色仍由 themeManager / CSS 变量提供。
const THEME_SWATCHES = {
  native: 'linear-gradient(135deg, #4b5563, #9ca3af)',
  modern: 'linear-gradient(135deg, #1f2937, #60a5fa)',
  'j-modern': 'linear-gradient(135deg, #f3e8e3, #d8a7a7)',
  washi: 'linear-gradient(135deg, #f5efe2, #8b5e3c)',
};

export function createWorkbenchModal({
  host,
  lifecycle,
  getGlobalSettings,
  getChatState,
  getRuntimeData,
  getWorkshopLexicon,
  onTrial,
  onArmTrial,
  rebuildRuntimeData,
  onStateChanged,
  onOverlayVisibilityChanged,
  onSetDisplayMode,
  fontScale = null,
}) {
  let backdrop = null;
  let workbenchWindow = null;
  let editorWindow = null;
  let workbenchWindowEl = null;
  let editorWindowEl = null;
  let activeHub = 'rules';
  let activeSubTab = 'studio';
  let wbRailExpanded = loadWorkshopPrefs().railExpanded === true;
  let focusCard = null;
  // 新创意工坊视图（状态跨 workbench 重绘保留；工作台关闭时清理编辑/试演浮层）。
  let workshopView = null;
  // 上一次真正绘制的「中心:子页」：同页重渲染保留滚动位置，切页归零。
  let lastRenderedHubKey = null;
  let dryRunResults = [];
  let cardSearchQuery = '';
let cardModuleFilter = 'ALL';
let cardDomainFilter = 'ALL';
  let cardStatusFilter = 'all';
  let newCardModule = 'life_friction';
  let newCardTitle = '';
  let newCardLevel = 'L1';
  let newCardText = '';
  let newCardFormOpen = false;
  let editingCardId = null;
  let pendingDeleteCardId = null;
  // 展开全文的卡片 id（跨 render 保留）。
  const expandedCardIds = new Set();
  const clearPromptSlots = () => {
    if (typeof lifecycle?.clearAllExtensionPrompts === 'function') return lifecycle.clearAllExtensionPrompts();
    return clearAllExtensionPrompts(host);
  };
// 首屏全量渲染阈值：≤600 条一次画完（v7.1 共 660 卡）；更多则用 IntersectionObserver 滚动追加，绝不设不可达上限。
const CARD_RENDER_ALL_LIMIT = 600;
  const CARD_RENDER_CHUNK = 200;
  let cardRenderLimit = CARD_RENDER_ALL_LIMIT;
  let cardSentinelObserver = null;
  // 危险操作的二次确认：null | 'soft' | 'hard'。
  let pendingReset = null;
  let apiTestStatus = '';
  let importText = '';
  let dataNotice = { type: '', msg: '' };
  let activeDialId = 'daily';
  let diceTestPreview = '';
  let decisionTestStatus = '';
  // 双通道「拉取模型」状态：工作台会话内保留，切换端点 / 渠道或关窗时按需清理。
  const createModelFetchState = () => ({ models: [], open: false, filter: '', status: '', tone: 'muted', loading: false });
  const writerModelState = createModelFetchState();
  const decisionModelState = createModelFetchState();
  let writerModelAbort = null;
  let decisionModelAbort = null;
  // 异步测试按钮的在飞标志：render() 会重建按钮，按钮级锁挡不住新节点，必须再加状态锁。
  let writerTestInFlight = false;
  let decisionTestInFlight = false;
  let dryRunInFlight = false;
  let escapeUnsubscribe = null;
  let focusTrap = null;
  // 内嵌编辑器浮在工作台之上：编辑器打开时单独收拢 Tab/焦点，避免穿到底层工坊控件。
  let editorFocusTrap = null;
  let keyboardGuard = null;
  let safeTextGuard = null;
  let rangeTickCleanups = [];
  let pendingImport = null;
  let diagNotice = { type: '', msg: '' };
  // P2-5：工作台里大量设置/聊天态写入是即点即存；这里统一观察保存结果，
  // 失败时在弹窗顶部保留可见警报，不让 console.warn 成为唯一的失败信号。
  const saveAlert = { global: '', chat: '' };

  function applySaveOutcome(key, label, result) {
    const hadAlert = Boolean(saveAlert[key]);
    if (result?.ok === false) {
      const error = result.error || '未知错误';
      saveAlert[key] = `${label}保存失败：${error}`;
      dataNotice = { type: 'err', msg: `${saveAlert[key]}。本次更改尚未写入磁盘，仅当前会话有效，请检查宿主存储后重试。` };
      if (backdrop) setTimeout(() => { if (backdrop) render(); }, 0);
    } else if (hadAlert) {
      saveAlert[key] = '';
      if (backdrop) setTimeout(() => { if (backdrop) render(); }, 0);
    }
  }

  function observeSaveResult(key, label, result) {
    if (result && typeof result.then === 'function') {
      result.then(
        (resolved) => applySaveOutcome(key, label, resolved),
        (err) => applySaveOutcome(key, label, { ok: false, error: err?.message || String(err || '未知错误') }),
      );
    } else {
      applySaveOutcome(key, label, result);
    }
    return result;
  }

  function saveGlobalSettings(host) {
    return observeSaveResult('global', '全局设置', rawSaveGlobalSettings(host));
  }

  function saveChatState(host) {
    return observeSaveResult('chat', '聊天状态', rawSaveChatState(host));
  }
  const debouncedCardSearch = debounce(() => {
    cardRenderLimit = CARD_RENDER_ALL_LIMIT;
    render();
  }, 180);
  const debouncedModelSearch = debounce(() => {
    render();
  }, 180);

  function clearRangeTicks() {
    for (const cleanup of rangeTickCleanups) {
      try { cleanup?.(); } catch { /* noop */ }
    }
    rangeTickCleanups = [];
  }

  // <details> 的 open 状态按元素 id 跨 render 保留，避免调参时面板反复收起。
  const foldOpenState = {};
  const foldAttr = (id) => (foldOpenState[id] ? ' open' : '');

  const pill = (tone, text) => renderStatusPill({ tone, text });
  const segmented = (opts) => renderSegmented(opts);
  const settingRow = (opts) => renderSettingRow(opts);

  // ---------- 新创意工坊接线（v1.4.0） ----------

  /**
   * 统一提交入口：先落盘设置 + 聊天态，再失效词库缓存，最后通知主程序重建 runtimeData / 重绘。
   * 注意顺序：invalidateLexiconCache() 必须在 onStateChanged() 之前，否则 refreshUI 会读到旧合并视图。
   */
  function normalizeCommitResult(result) {
    if (result && typeof result === 'object' && typeof result.ok === 'boolean') {
      return { ok: result.ok, error: result.ok ? '' : String(result.error || '未知错误') };
    }
    if (result === false) return { ok: false, error: '宿主保存接口返回失败' };
    // 兼容只返回 undefined / true 的旧宿主适配器和测试替身。
    return { ok: true, error: '' };
  }

  function commitWorkbench({ render: shouldRender = true } = {}) {
    let globalResult;
    let chatResult;
    try {
      globalResult = saveGlobalSettings(host);
      chatResult = saveChatState(host);
    } catch (err) {
      const error = err?.message || String(err || '未知错误');
      globalResult = globalResult ?? { ok: false, error };
      chatResult = chatResult ?? { ok: false, error };
    }
    const finish = (rawGlobal, rawChat) => {
      const global = normalizeCommitResult(rawGlobal);
      const chat = normalizeCommitResult(rawChat);
      invalidateLexiconCache();
      onStateChanged?.();
      if (shouldRender) render();
      const failed = [global, chat].filter((item) => !item.ok);
      return {
        ok: failed.length === 0,
        error: failed.map((item) => item.error).filter(Boolean).join('；') || '',
        global,
        chat,
      };
    };
    const asyncResult = (globalResult && typeof globalResult.then === 'function')
      || (chatResult && typeof chatResult.then === 'function');
    if (!asyncResult) return finish(globalResult, chatResult);
    const normalizeAsync = (value) => Promise.resolve(value).then(
      normalizeCommitResult,
      (err) => ({ ok: false, error: err?.message || String(err || '未知错误') }),
    );
    return Promise.all([normalizeAsync(globalResult), normalizeAsync(chatResult)])
      .then(([global, chat]) => finish(global, chat));
  }

  /**
   * 设置保存统一入口：await 宿主保存结果；失败时明确落到 dataNotice（不假装成功）。
   * 返回 { ok, error }，供调用方决定是否还能提示「成功」。
   */
  async function persistGlobalSettings() {
    const result = await saveGlobalSettings(host);
    if (result?.ok === true) return { ok: true, error: '' };
    const error = result?.error || '未知错误';
    dataNotice = { type: 'err', msg: `保存失败：${error}。本次更改尚未写入磁盘，仅当前会话有效，请检查宿主存储后重试。` };
    render();
    return { ok: false, error };
  }

  /**
   * 新建/复制自定义日常大类或新卡后，保证该大类在聊天态里默认低权 'x1'（开箱即亮）。
   * 只在不存在 / 'off' 时补默认值；绝不覆盖用户已有的权重或显式屏蔽（'blocked'）。
   */
  function ensureModuleWeight(moduleId) {
    const id = String(moduleId || '');
    if (!id) return;
    let cs = null;
    try { cs = getChatState(); } catch { cs = null; }
    if (!cs || typeof cs !== 'object') return;
    if (!cs.blocks || typeof cs.blocks !== 'object') cs.blocks = {};
    const cur = cs.blocks[id];
    if (cur === undefined || cur === null || cur === '' || cur === 'off') {
      cs.blocks[id] = 'x1';
      saveChatState(host);
    }
  }

  /** 新创意工坊视图单例：显式注入读写/试演回调，避免视图层依赖全局状态。 */
  function ensureWorkshopView() {
    if (workshopView) return workshopView;
    workshopView = createWorkshopView({
      getGlobalSettings,
      getChatState,
      getRuntimeData,
      getWorkshopLexicon: typeof getWorkshopLexicon === 'function' ? getWorkshopLexicon : undefined,
      onTrial: typeof onTrial === 'function' ? onTrial : undefined,
      onArmTrial: typeof onArmTrial === 'function' ? onArmTrial : undefined,
      ensureModuleWeight,
      commit: (opts = {}) => commitWorkbench(opts),
      rerender: () => render(),
      renderLegacyPane: (pane) => (pane === 'cards'
        ? renderCardsPane(getGlobalSettings(), getChatState(), getRuntimeData())
        : ''),
      renderDicePane: (gs, runtimeData) => renderDicePane(gs, runtimeData),
      scrollTop: (value) => {
        const pane = backdrop?.querySelector('.fd-modal-pane');
        if (pane) pane.scrollTop = Number(value) || 0;
      },
      setSubTab: (tab) => {
        const view = workshopView;
        if (!view || !['studio', 'cards', 'dice'].includes(tab)) return;
        const st = view.getState();
        if (tab === 'dice') {
          st.track = 'dice';
          st.section = '';
        } else if (tab === 'cards') {
          st.track = 'pack';
          st.section = '';
          st.compatView = 'cards';
        }
        activeSubTab = 'studio';
        render();
      },
    });
    return workshopView;
  }

  /**
   * 在当前 pane 的 #fd_ws_host 挂载新工坊：bind 只对 host 元素绑定一次委托，
   * 之后 view.rerender 走整个 workbench render()（保留 activeId 焦点恢复与滚动位置）。
   */
  function mountWorkshop() {
    if (!backdrop || activeHub !== 'studio' || activeSubTab !== 'studio') return;
    const hostEl = backdrop.querySelector('#fd_ws_host');
    if (!hostEl) return;
    const view = ensureWorkshopView();
    const vs = view.getState();
    if (activeSubTab === 'cards') {
      vs.track = 'pack';
      vs.section = '';
      vs.compatView = 'cards';
      activeSubTab = 'studio';
    } else if (activeSubTab === 'dice') {
      vs.track = 'dice';
      vs.section = '';
      activeSubTab = 'studio';
    }
    view.bind(hostEl);
    hostEl.innerHTML = view.render(getGlobalSettings(), getChatState(), getRuntimeData());
  }

  function close() {
    // 防丢稿：卡片编辑器有未保存改动时，先拦截关闭并就地弹出轻确认。
    const editorState = workshopView?.getState?.()?.editor;
    if (editorState) {
      const dirty = typeof workshopView?.isEditorDirty === 'function'
        ? workshopView.isEditorDirty(editorState)
        : false;
      if (dirty) {
        // 确认放弃/保存当前草稿后继续执行这次工作台关闭。
        workshopView.requestEditorClose?.(false, () => { close(); });
        return;
      }
    }
    // 关窗立即中止在飞的模型拉取，避免结果回写到已关闭的弹窗。
    writerModelAbort?.abort();
    decisionModelAbort?.abort();
    writerModelAbort = null;
    decisionModelAbort = null;
    writerModelState.loading = false;
    decisionModelState.loading = false;
    editorFocusTrap?.deactivate?.();
    editorFocusTrap = null;
    focusTrap?.deactivate?.();
    focusTrap = null;
    escapeUnsubscribe?.();
    escapeUnsubscribe = null;
    debouncedCardSearch.cancel();
    debouncedModelSearch.cancel();
    clearRangeTicks();
    keyboardGuard?.destroy?.();
    keyboardGuard = null;
    safeTextGuard?.destroy?.();
    safeTextGuard = null;
    workbenchWindow?.destroy?.();
    workbenchWindow = null;
    workbenchWindowEl = null;
    editorWindow?.destroy?.();
    editorWindow = null;
    editorWindowEl = null;
    try { workshopView?.destroy?.(); } catch { /* noop */ }
    backdrop?.remove();
    backdrop = null;
    // 工作台关闭后不保留编辑/试演/手机二级钻取态：下次打开回到工坊主列表。
    if (workshopView) {
      try {
        const st = workshopView.getState();
        if (st) {
          st.editor = null;
          st.trial = null;
          st.mobileOpen = false;
          st.reasonKey = '';
          st.pendingDelete = null;
          st.pendingUninstall = null;
        }
      } catch { /* 忽略状态清理失败 */ }
    }
    onOverlayVisibilityChanged?.();
  }

  // 内嵌卡片编辑器也是独立弹层；Escape 先还给它，只有主工作台在最上层时才关窗。
  function closeFromEscape() {
    const workshopState = workshopView?.getState?.();
    if (workshopState?.editor?.open) {
      // 全局栈已自动出栈，但模块仍持有旧解绑器；先清空，关闭编辑器后重新压回。
      escapeUnsubscribe = null;
      workshopView.requestEditorClose?.();
      // 全局 Escape 栈会在回调前自动出栈；这次只收掉了上层编辑器，工作台仍开着，
      // 必须把工作台重新压回栈顶，下一次 Escape 才会关闭它而不是穿透到更底层。
      if (backdrop && !escapeUnsubscribe) escapeUnsubscribe = registerEscapeLayer('workbench-modal', closeFromEscape);
      return;
    }
    close();
  }

  // ---------- 状态胶囊：模型通道实时状态 ----------

  function writerStatus(gs) {
    const api = gs.writerApi || {};
    if (apiTestStatus.startsWith('❌')) return { tone: 'err', text: '上次测试失败' };
    if (apiTestStatus.startsWith('✅')) return { tone: 'ok', text: '已就绪' };
    if (apiTestStatus.startsWith('正在')) return { tone: 'warn', text: '测试中…' };
    if ((api.mode || 'auto') === 'mechanical') return { tone: 'muted', text: '纯本地机械' };
    if (api.mode === 'st_profile') return api.profileId ? { tone: 'ok', text: '已就绪' } : { tone: 'muted', text: '未配置' };
    if (api.endpoint && api.model) return { tone: 'ok', text: '已就绪' };
    if (api.endpoint || api.model) return { tone: 'warn', text: '配置不完整' };
    return { tone: 'muted', text: '未配置' };
  }

  function decisionStatus(gs) {
    if (decisionTestStatus.startsWith('❌')) return { tone: 'err', text: '上次测试失败' };
    if (decisionTestStatus.startsWith('⚠️')) return { tone: 'warn', text: '判别倒挂' };
    if (decisionTestStatus.startsWith('✅')) return { tone: 'ok', text: '已就绪' };
    // 与运行时 isDecisionAvailable 共用同一就绪度判定，杜绝「显示已就绪但实际不可用」。
    const { reason } = getDecisionReadiness(gs);
    if (reason === 'disabled') return { tone: 'muted', text: '未启用' };
    if (reason === 'no_endpoint') return { tone: 'muted', text: '未配置端点' };
    if (reason === 'no_key') return { tone: 'warn', text: '缺 Key' };
    if (reason === 'cooldown') return { tone: 'warn', text: '失败冷却中' };
    return { tone: 'ok', text: '已就绪' };
  }

  /** 就地刷新决策状态胶囊：输入 Key 时不重绘整个表单，避免丢失焦点。 */
  function updateDecisionStatusPill() {
    const pillEl = backdrop?.querySelector('#fd_decision_card .fd-status-pill');
    if (!pillEl) return;
    const status = decisionStatus(getGlobalSettings());
    const tone = ['ok', 'warn', 'err'].includes(status.tone) ? status.tone : 'muted';
    pillEl.className = `fd-status-pill fd-pill-${tone}`;
    pillEl.textContent = status.text;
  }

  // ---------- 导演规则中心 ----------

  function renderRunTierCard(gs) {
    const activeTier = currentRunTier(gs);
    return `
      <section class="fd-section-card">
        <div class="fd-hub-head">
          <div class="fd-hub-title">🚀 运行模式</div>
          <span class="fd-muted-note">${activeTier ? `当前：${escapeHtml(RUN_TIER_META[activeTier].name)}` : '当前：自定义组合'}</span>
        </div>
        <div class="fd-tier-grid">
          ${Object.keys(RUN_TIER_PRESETS).map((tierId) => {
            const meta = RUN_TIER_META[tierId];
            return `
              <button type="button" class="fd-tier-card${activeTier === tierId ? ' fd-active' : ''}" data-fd-run-tier="${tierId}" title="${escapeHtml(meta.desc)}">
                <span class="fd-tier-icon">${meta.icon}</span>
                <span class="fd-tier-name">${escapeHtml(meta.name)}</span>
                <span class="fd-tier-desc">${escapeHtml(meta.desc)}</span>
              </button>
            `;
          }).join('')}
        </div>
        <div class="fd-muted-note">故事链 v2.0 始终是纯机械织布引擎，不调用任何模型。切换只决定日常是否启用决策模型（Zone A/B/C）。</div>
      </section>
    `;
  }

  /**
   * 单张自包含的玩法卡片：独立 Toggle + 内嵌 step=1 滑块 + 可编辑数字框。
   * 6 项全部是独立概率，互不共享配比。
   */
  function renderFunnelCard(gs, track, rates) {
    const isVector = track.key === 'vectors';
    const on = isVector ? gs.dailyVectorEnabled !== false : gs.dailySubModules?.[track.key] !== false;
    const value = isVector
      ? Math.max(0, Math.min(100, Math.round(Number(gs.dailyVectorChance ?? 50))))
      : Math.round((Number(rates[track.key]) || 0) * 100);
    return `
      <div class="fd-funnel-card${on ? '' : ' fd-off'}" data-fd-funnel="${track.key}">
        <div class="fd-funnel-head">
          <span class="fd-funnel-name">${track.icon} ${escapeHtml(track.name)}</span>
          <label class="fd-switch" title="${on ? '关闭该模块' : '开启该模块'}">
            <input type="checkbox" id="fd_daily_sub_${track.key}" data-fd-funnel-toggle="${track.key}" ${on ? 'checked' : ''}>
            <span class="fd-switch-track" aria-hidden="true"></span>
          </label>
        </div>
        <div class="fd-funnel-card-desc">${escapeHtml(track.funnelSub || track.sub)} <button type="button" class="fd-link-btn fd-funnel-jump" data-fd-ws-jump="${track.key}" title="打开创意工坊对应板块">词库</button></div>
        <div class="fd-funnel-slider-row">
          <span class="fd-funnel-slider-label">${escapeHtml(track.rateLabel)}</span>
          <input type="range" class="fd-slider" min="0" max="100" step="1" value="${value}" data-fd-funnel-range="${track.key}" style="--fd-fill:${value}%" ${on ? '' : 'disabled'} aria-label="${escapeHtml(track.name)} ${escapeHtml(track.rateLabel)}">
          <input type="number" class="fd-input fd-funnel-num" min="0" max="100" step="1" value="${value}" data-fd-funnel-num="${track.key}" ${on ? '' : 'disabled'} aria-label="${escapeHtml(track.name)} ${escapeHtml(track.rateLabel)}">
          <span class="fd-funnel-unit">%</span>
        </div>
      </div>`;
  }

  /** 日常玩法 7 项：全部独立概率；总阀滑块只在微面板顶部，保持单一入口。 */
  function renderDailyModules(gs) {
    const rates = resolveDailyModuleRates(gs);
    const allOff = DAILY_TRACKS.every((track) => (track.key === 'vectors'
      ? gs.dailyVectorEnabled === false
      : gs.dailySubModules?.[track.key] === false));
    return `
      <section class="fd-section-card" id="fd_daily_funnel_section">
        <div class="fd-section-title">🧩 日常玩法模块</div>
        <div class="fd-muted-note">7 项各自独立开关、独立概率，同一轮可多轨叠加；总触发概率请在微面板「日常微导演」顶部调节（单一入口）。与命运骰、故事链完全解耦。</div>
        <div class="fd-funnel-grid">${DAILY_TRACKS.map((track) => renderFunnelCard(gs, track, rates)).join('')}</div>
        ${allOff ? '<div class="fd-muted-note" id="fd_daily_all_off_hint">⚠️ 至少开启一项日常产出模块，否则日常会安全空跑（不注入、不报错）。</div>' : ''}
      </section>`;
  }

  /** 题材安全锁：总开关 + 4 组 24 题材锁单 + 恢复默认。 */
  function renderModuleLockSection(gs) {
    const locked = new Set(Array.isArray(gs.lockedModuleIds) ? gs.lockedModuleIds : []);
    const enabled = gs.moduleLockEnabled !== false;
    return `
      <div class="fd-lock-section" id="fd_module_lock_section">
        <div class="fd-setting-title">🔒 题材安全锁</div>
        <div class="fd-setting-desc" style="margin-bottom:4px;">锁住的题材在运行时权重视为 0；绝不改动你在题材池里设的 ×1/×2/×3，解锁即恢复。</div>
        ${settingRow({
          title: '启用题材安全锁',
          desc: '关闭后锁单不生效（锁单内容仍保留，随时可再开）。',
          controlHtml: `<input type="checkbox" id="fd_module_lock_enabled" ${enabled ? 'checked' : ''}>`,
        })}
        <div class="fd-lock-head">
          <span class="fd-lock-count" id="fd_lock_count">已锁 ${locked.size} / ${MODULE_ORDER.length}</span>
          <button type="button" class="fd-btn fd-mini-chip" id="fd_lock_restore_default">恢复默认 R18</button>
        </div>
        <div class="fd-lock-groups">
          ${MODULE_DOMAIN_GROUPS.map((group) => `
            <div class="fd-lock-group">
              <div class="fd-lock-group-title">${group.title}</div>
              <div class="fd-lock-chips">
                ${MODULE_ORDER.filter((m) => m.domain === group.domain).map((m) => `
                  <label class="fd-lock-chip${locked.has(m.id) ? ' fd-on' : ''}">
                    <input type="checkbox" data-fd-lock-mod="${m.id}" ${locked.has(m.id) ? 'checked' : ''}>
                    <span>${m.icon} ${escapeHtml(m.short)}</span>
                  </label>`).join('')}
              </div>
            </div>`).join('')}
        </div>
      </div>`;
  }

  function renderRulesHub(gs, cs) {
    const injectionSeg = segmented({
      name: 'injection',
      value: gs.injectionMode || 'user_tail',
      attrName: 'data-fd-inj-mode',
      size: 'sm',
      options: [
        { value: 'user_tail', label: '跟在消息末尾' },
        { value: 'd0_system', label: '系统提示位' },
      ],
    });
    const strengthSeg = segmented({
      name: 'strength',
      value: gs.directiveStrength || 'standard',
      attrName: 'data-fd-strength',
      size: 'sm',
      options: [
        { value: 'gentle', label: '轻微' },
        { value: 'standard', label: '标准' },
        { value: 'strong', label: '强烈' },
      ],
    });
    const swipeSeg = segmented({
      name: 'swipe-policy',
      value: gs.swipePolicy || 'lock',
      attrName: 'data-fd-swipe-policy',
      size: 'sm',
      options: [
        { value: 'lock', label: '锁定本轮' },
        { value: 'reroll', label: '重新抽' },
        { value: 'free', label: '完全自由' },
      ],
    });
    const l2Seg = segmented({
      name: 'l2-position',
      value: gs.l2Position || 'header',
      attrName: 'data-fd-l2-pos',
      size: 'sm',
      options: L2_POSITIONS.map((p) => ({ value: p.id, label: p.name })),
    });
    const arcValveSeg = segmented({
      name: 'arc-valve',
      value: gs.arcDailyValveMode === 'unrestricted' ? 'unrestricted' : 'smart',
      attrName: 'data-fd-arc-valve',
      size: 'sm',
      options: [
        { value: 'smart', label: '智能三档' },
        { value: 'unrestricted', label: '无限制全叠' },
      ],
    });
    const arcPaceSeg = segmented({
      name: 'arc-default-pace',
      value: gs.arcDefaultPace === 'compact' ? 'compact' : 'natural',
      attrName: 'data-fd-arc-default-pace',
      size: 'sm',
      block: true,
      options: [
        { value: 'natural', label: ARC_PACE_COPY.natural.label },
        { value: 'compact', label: ARC_PACE_COPY.compact.label },
      ],
    });
    const arcRemindNow = normalizeArcRemindInterval(gs.arcDefaultRemindInterval, ARC_REMIND_INTERVAL_DEFAULT);
    const displayModeSeg = segmented({
      name: 'display-mode',
      value: gs.uiDisplayMode || 'floor',
      attrName: 'data-fd-display-mode',
      size: 'sm',
      options: [
        { value: 'floor', label: '📌 楼层胶囊' },
        { value: 'floating', label: '🫧 悬浮窗' },
        { value: 'wand_only', label: '🪄 仅小魔棒' },
      ],
    });
    const floorCapsuleSeg = segmented({
      name: 'floor-capsule-position',
      value: gs.floorCapsulePosition === 'below_text' ? 'below_text' : 'name_row',
      attrName: 'data-fd-floor-capsule',
      size: 'sm',
      block: true,
      options: [
        { value: 'name_row', label: '消息名字行' },
        { value: 'below_text', label: '正文下方' },
      ],
    });
    const floatingBarSeg = segmented({
      name: 'floating-bar-mode',
      value: gs.floatingBarMode === 'docked_input' ? 'docked_input' : 'floating',
      attrName: 'data-fd-floating-bar-mode',
      size: 'sm',
      block: true,
      options: [
        { value: 'floating', label: '自由悬浮（记住位置）' },
        { value: 'docked_input', label: '停靠输入区上方' },
      ],
    });

    return `
      <div class="fd-hub-head">
        <div class="fd-hub-title">⚙️ 导演规则</div>
        <span class="fd-muted-note fd-num">配置大小约 ${(estimateGlobalSizeBytes(gs) / 1024).toFixed(1)} KB</span>
      </div>

      ${renderRunTierCard(gs)}

      <section class="fd-section-card" id="fd_ui_entry_section">
        <div class="fd-section-title">🖥️ 界面与入口</div>
        <div class="fd-muted-note" style="margin-bottom:4px;">决定 ${APP_DISPLAY_NAME} 平时以什么形态出现在聊天界面；随时可一键互切。</div>
        ${settingRow({
          title: '显示形态',
          desc: '楼层胶囊跟随最新 AI 楼层；悬浮窗可自由拖动贴边；仅小魔棒只保留扩展菜单入口。',
          controlHtml: displayModeSeg,
        })}
        ${settingRow({
          title: '🪄 在小魔棒菜单显示入口',
          desc: (gs.uiDisplayMode || 'floor') === 'wand_only'
            ? '仅小魔棒形态必须保留入口，否则将无法再打开面板（已自动锁定）。'
            : `关闭后扩展菜单里不再出现「${APP_DISPLAY_NAME}」一行。`,
          controlHtml: `<input type="checkbox" id="fd_show_wand_entry" ${gs.showWandEntry !== false || (gs.uiDisplayMode || 'floor') === 'wand_only' ? 'checked' : ''} ${(gs.uiDisplayMode || 'floor') === 'wand_only' ? 'disabled' : ''}>`,
        })}
        ${settingRow({
          title: '楼层胶囊位置',
          desc: '「消息名字行」在角色名右侧显示三引擎胶囊；「正文下方」挂到消息正文之后，避免窄屏挤占名字行。',
          controlHtml: floorCapsuleSeg,
        })}
        ${settingRow({
          title: '悬浮条显示方式',
          desc: '自由悬浮可拖动并记住位置；停靠输入区上方会全宽贴合输入框工具区顶部，不遮挡既有按钮。仅「悬浮窗」形态生效，选择停靠会自动切到悬浮窗。',
          controlHtml: floatingBarSeg,
        })}
        ${settingRow({
          title: '重置悬浮条位置',
          desc: '清除已记住的自由悬浮坐标并恢复默认位置；不改变当前显示形态。',
          controlHtml: '<button type="button" class="fd-btn fd-mini-chip" id="fd_reset_floating_bar_pos" data-fd-reset-floating-bar>↺ 重置位置</button>',
        })}
      </section>

      ${fontScaleSettingsCardHtml()}

      <section class="fd-section-card">
        <div class="fd-section-title">🎯 常用设置</div>
        <div class="fd-setting-desc" style="margin-bottom:4px;">平时最常动的几项；数字阈值和底层选项都收进下方「进阶调参」。</div>
        ${settingRow({ title: '导演力度', desc: '简报措辞有多强：轻微更含蓄，强烈更明确。', controlHtml: strengthSeg })}
        ${settingRow({ title: '重新生成时', desc: '锁定本轮结果、重新抽一张，还是完全自由。', controlHtml: swipeSeg })}
        ${settingRow({
          title: '兼容抢话预设',
          desc: '默认会约束 AI 严禁代写玩家言行；如果你使用抢话 / 小说模式 / 自动推进预设，请开启此项解除插件限制，交由主预设自行控制。',
          controlHtml: `<input type="checkbox" id="fd_allow_impersonation" ${gs.allowPlayerImpersonation === true ? 'checked' : ''}>`,
        })}
      </section>

      <section class="fd-section-card" id="fd_arc_prefs_section">
        <div class="fd-section-title">📖 故事链偏好</div>
        <div class="fd-muted-note">故事链 v2.0 为纯机械织布引擎，以下只控制节奏、翻滚与防剧透，不涉及任何模型通道。</div>
        ${settingRow({
          title: '日常六板块三档分流阀',
          desc: '智能三档：切入 / 落子 / 尾声放行 1/7（减法护航），织招放行 3/7（错频 + 伏笔 + 减法），呼吸放行 7/7；无限制全叠：永远七轨全开。',
          controlHtml: arcValveSeg,
        })}
        ${settingRow({
          title: '故事链跟随本层重roll',
          desc: '开启后，Swipe / 重新生成该楼会同步重抽故事链同相位手牌；关闭或锁牌时原样复投。',
          controlHtml: `<input type="checkbox" id="fd_arc_reroll_on_swipe" ${gs.arcRerollOnSwipe !== false ? 'checked' : ''}>`,
        })}
        ${settingRow({
          title: '默认出牌节奏',
          desc: `${ARC_PACE_COPY.natural.label}：${ARC_PACE_COPY.natural.desc}。${ARC_PACE_COPY.compact.label}：${ARC_PACE_COPY.compact.desc}。`,
          controlHtml: arcPaceSeg,
        })}
        ${settingRow({
          title: '每 X 轮提醒进入下一阶段',
          desc: '默认每隔 X 轮在顶栏故事链胶囊下方提醒是否推进；0 = 关闭。只计真实推进的新楼层，本层 Swipe / 重roll 不计数。',
          controlHtml: `<label class="fd-remind-inline" title="可输入 1–20 轮；0 表示关闭"><input type="number" id="fd_arc_default_remind" class="fd-input fd-arc-remind-input" min="0" max="20" step="1" inputmode="numeric" value="${arcRemindNow}" aria-label="默认每 X 轮提醒进入下一阶段（0 关闭）"><span>轮</span></label>`,
        })}
        ${settingRow({
          title: '顶栏迷雾防剧透',
          desc: '开启后顶栏胶囊只显示进度数字，手牌浮层默认遮罩，暗牌需要点「窥视」才展开。',
          controlHtml: `<input type="checkbox" id="fd_arc_fog_of_war" ${gs.arcFogOfWar !== false ? 'checked' : ''}>`,
        })}
      </section>

      ${renderDailyModules(gs)}

      <section class="fd-section-card">
        <div class="fd-section-title">🛡️ 安全与外观</div>
        ${renderModuleLockSection(gs)}
        <div class="fd-setting-title">🎨 主题皮肤</div>
        <div class="fd-theme-grid">
          ${THEMES.map((theme) => `
            <button type="button" class="fd-theme-card${gs.theme === theme.id ? ' fd-active' : ''}" data-fd-theme-pick="${escapeHtml(theme.id)}">
              <span class="fd-theme-swatch" style="background:${THEME_SWATCHES[theme.id] || THEME_SWATCHES.native};"></span>
              <span class="fd-theme-meta">
                <span class="fd-theme-name">${escapeHtml(theme.name)}</span>
                <span class="fd-theme-desc">${escapeHtml(theme.desc)}</span>
              </span>
            </button>
          `).join('')}
        </div>
        ${settingRow({ title: '楼层角标位置', desc: '每层消息上的小角标放在哪里。', controlHtml: `<div id="fd_l2_pos">${l2Seg}</div>` })}
        ${settingRow({
          title: '显示楼层控制条',
          desc: '最新一楼的三引擎开关 + 即时重掷。',
          controlHtml: `<input type="checkbox" id="fd_show_topbar" ${gs.showInputTopbar !== false ? 'checked' : ''}>`,
        })}
        ${settingRow({
          title: '启用快捷键',
          desc: 'Alt+D 打开面板，Alt+R 掷骰。',
          controlHtml: `<input type="checkbox" id="fd_hotkeys" ${gs.hotkeysEnabled !== false ? 'checked' : ''}>`,
        })}
      </section>

      <details class="fd-advanced-fold" id="fd_advanced_fold" data-fd-fold${foldAttr('fd_advanced_fold')}>
        <summary>🔧 进阶调参（数字阈值 / 底层选项）</summary>
        <div class="fd-muted-note" style="margin-bottom:6px;">不常用；不确定就保持默认，改错也不会坏档。</div>

        ${settingRow({ title: '插话放在哪里', desc: '跟在消息末尾最稳；系统提示位更隐蔽。', controlHtml: injectionSeg })}
        ${settingRow({
          title: '连续空抽保底',
          desc: '连续空 N 轮后，下一轮概率拉到 95%。',
          controlHtml: `<input type="number" class="fd-input" min="1" max="10" value="${clampInt(gs.pityThreshold, 1, 10, 2)}" id="fd_wb_pity">`,
        })}
        ${settingRow({
          title: '高能后冷静一轮',
          desc: '避免连续轰炸。',
          controlHtml: `<input type="checkbox" id="fd_wb_cd" ${gs.cooldownOnHighLevel !== false ? 'checked' : ''}>`,
        })}
        ${settingRow({
          title: '群聊只触发首条',
          desc: '群聊每轮只让第一个回复的角色触发。',
          controlHtml: `<input type="checkbox" id="fd_wb_group_first" ${gs.groupFirstOnly !== false ? 'checked' : ''}>`,
        })}
      </details>
    `;
  }

  // ---------- 模型通道中心 ----------

  function renderArcCatalog(runtimeData) {
    const lexicon = runtimeData?.storyLexicon || {};
    const skeletons = Array.isArray(lexicon.skeletons) ? lexicon.skeletons : [];
    const arcMods = Array.isArray(lexicon.modules) ? lexicon.modules : [];
    const families = new Map();
    for (const m of arcMods) {
      const fam = m.familyName || m.family || '其他';
      if (!families.has(fam)) families.set(fam, []);
      families.get(fam).push(m);
    }
    return `
      <details class="fd-expert-fold" id="fd_arc_catalog" data-fd-fold${foldAttr('fd_arc_catalog')}>
        <summary>📚 ${skeletons.length} 套纯结构骨架 &amp; ${arcMods.length} 模块图鉴</summary>
        <div style="margin-top:6px;display:flex;flex-direction:column;gap:4px;">
          <div><strong>${skeletons.length} 骨架：</strong>${skeletons.map((s) => `${escapeHtml(s.id)} ${escapeHtml(s.title || s.name)}`).join(' ｜ ')}</div>
          ${Array.from(families.entries()).map(([fam, mods]) => `
            <div><strong>${escapeHtml(fam)}：</strong>${mods.map((m) => `${escapeHtml(m.id)} ${escapeHtml(m.name)}(${m.count || 0})`).join(' · ')}</div>
          `).join('')}
        </div>
      </details>
    `;
  }

  // ---------- 模型通道：编剧 / 决策双通道通用「拉取模型」 ----------

  const modelStateOf = (kind) => (kind === 'writer' ? writerModelState : decisionModelState);

  /** 切换端点 / 渠道时清空临时拉取结果（绝不动用户已保存的模型名）。 */
  function resetModelFetchState(kind) {
    const state = modelStateOf(kind);
    (kind === 'writer' ? writerModelAbort : decisionModelAbort)?.abort();
    state.models = [];
    state.open = false;
    state.filter = '';
    state.status = '';
    state.tone = 'muted';
    // 不整页重绘（避免打断用户正在输入的 URL），只就地移除旧列表与状态行。
    backdrop?.querySelector(`[data-fd-model-picker="${kind}"]`)?.remove();
    const statusEl = backdrop?.querySelector(`#fd_${kind}_model_status`);
    if (statusEl) statusEl.textContent = '';
  }

  function modelStatusHtml(kind, state) {
    if (!state.status) return '';
    // 已拉取过但列表收起时，提供零请求的「展开列表」，本次会话内随时重开挑选。
    const reopen = state.models.length && !state.open
      ? ` <button type="button" class="fd-btn fd-mini-chip" id="fd_${kind}_model_reopen">展开列表</button>`
      : '';
    return `<div class="fd-model-status fd-model-status-${escapeHtml(state.tone || 'muted')}" id="fd_${kind}_model_status">${escapeHtml(state.status)}${reopen}</div>`;
  }

  function modelPickerHtml(kind, state, currentValue, preferredModels = []) {
    if (!state.open || !state.models.length) return '';
    const query = state.filter.trim().toLowerCase();
    const preferred = new Set(preferredModels);
    const list = state.models.filter((id) => !query || id.toLowerCase().includes(query));
    return `
      <div class="fd-model-picker" data-fd-model-picker="${kind}">
        <div class="fd-model-picker-head">
          <input type="text" class="fd-input" id="fd_${kind}_model_search" value="${escapeHtml(state.filter)}" placeholder="筛选模型名…">
          <button type="button" class="fd-btn fd-mini-chip" id="fd_${kind}_model_collapse">收起</button>
        </div>
        <div class="fd-model-list">
          ${list.length ? list.map((id) => `
            <button type="button" class="fd-model-item${id === currentValue ? ' fd-active' : ''}" data-fd-model-pick="${kind}" data-fd-model-id="${escapeHtml(id)}">
              <span class="fd-model-name">${escapeHtml(id)}</span>
              ${preferred.has(id) ? '<span class="fd-model-tag">推荐</span>' : ''}
            </button>`).join('') : '<div class="fd-muted-note">没有匹配的模型</div>'}
        </div>
      </div>`;
  }

  function writerModelFieldHtml(api) {
    const state = writerModelState;
    return `
      <label class="fd-muted-note">Model 名称
        <span class="fd-row fd-model-row">
          <input type="text" class="fd-input" id="fd_api_model" value="${escapeHtml(api.model || '')}" placeholder="gemini-2.5-flash / gpt-4o-mini">
          <button type="button" class="fd-btn fd-mini-chip" id="fd_writer_model_fetch" ${state.loading ? 'disabled' : ''}>${state.loading ? '拉取中…' : '🔄 拉取模型'}</button>
        </span>
      </label>
      ${modelStatusHtml('writer', state)}
      ${modelPickerHtml('writer', state, api.model || '')}`;
  }

  function renderWriterCard(gs, runtimeData) {
    const api = gs.writerApi || {};
    const mode = api.mode || 'auto';
    const status = writerStatus(gs);
    const focused = focusCard === 'writer';
    const focusChip = focused ? '<span class="fd-preview-chip fd-active">🎯 已聚焦</span>' : '';

    if (mode === 'mechanical') {
      return `
        <section class="fd-section-card${focused ? ' fd-card-focused' : ''}" id="fd_writer_card" data-fd-focus-card="writer"${focused ? ' data-fd-focused="writer"' : ''}>
          <div class="fd-hub-head">
            <div>
              <div class="fd-setting-title">🔌 模型通道 · 编剧接口 ${pill(status.tone, status.text)}</div>
              <div class="fd-setting-desc">仅保留既有 API 配置与连通性测试；故事链 v2.0 为纯机械引擎，不再调用此通道。</div>
            </div>
            ${focusChip}
          </div>
          <div class="fd-muted-note">当前为纯本地零 API，外部模型通道未启用；已有端点与密钥仍完整保存在配置里，展开后即可编辑。</div>
          <button type="button" class="fd-btn fd-btn-primary" id="fd_enable_writer">启用此通道</button>
          <details class="fd-expert-fold" id="fd_writer_offline_fold" data-fd-fold${foldAttr('fd_writer_offline_fold')}>
            <summary>展开已有配置（可编辑，不启用）</summary>
            <div class="fd-row" style="justify-content:flex-start;">
              <button type="button" class="fd-btn fd-btn-primary fd-mini-chip" id="fd_test_writer_api">⚡ 测试连通</button>
            </div>
            <div class="fd-grid-2">
              <label class="fd-muted-note">Base URL / Endpoint
                <input type="text" class="fd-input" id="fd_api_url" value="${escapeHtml(api.endpoint || '')}" placeholder="https://api.openai.com/v1">
              </label>
              <div>${writerModelFieldHtml(api)}</div>
            </div>
            <label class="fd-muted-note">API Key
              <input type="password" class="fd-input" id="fd_api_key" value="${escapeHtml(api.apiKey || '')}" placeholder="sk-...">
            </label>
            <div class="fd-grid-2">
              <label class="fd-muted-note">单阶段超时毫秒
                <input type="number" class="fd-input" min="0" max="600000" step="1000" id="fd_api_timeout" value="${clampInt(api.timeoutMs, 0, 600000, 90000)}">
              </label>
              <label class="fd-muted-note">最大输出 Tokens
                <input type="number" class="fd-input" min="0" max="65536" step="128" id="fd_architect_max_tokens" value="${clampInt(gs.architect?.maxTokens, 0, 65536, 0)}">
              </label>
            </div>
            <label class="fd-muted-note">自定义请求标头
              <textarea class="fd-textarea" id="fd_api_headers" style="min-height:66px;">${escapeHtml(api.customHeaders || '')}</textarea>
            </label>
            <div class="fd-setting-row">
              <div class="fd-setting-main"><div class="fd-setting-title">跨域转发（CORS 代理）</div></div>
              <div class="fd-setting-control" id="fd_api_cors_proxy">
                ${segmented({
                  name: 'cors-proxy',
                  value: api.corsProxy || 'auto',
                  attrName: 'data-fd-cors-proxy',
                  size: 'sm',
                  options: [
                    { value: 'auto', label: '自动' },
                    { value: 'always', label: '强制 /proxy/' },
                    { value: 'never', label: '仅直连' },
                  ],
                })}
              </div>
            </div>
          </details>
        </section>
      `;
    }

    const profiles = listAvailableProfiles(host);
    const showEndpointFields = mode !== 'st_profile';
    const modeSeg = segmented({
      name: 'writer-mode',
      value: mode,
      attrName: 'data-fd-writer-mode',
      block: true,
      options: [
        { value: 'auto', label: '自动' },
        { value: 'openai', label: 'OpenAI' },
        { value: 'gemini', label: 'Gemini' },
        { value: 'st_profile', label: '连接配置' },
        { value: 'mechanical', label: '纯本地' },
      ],
    });
    const profileSelect = (mode === 'st_profile' || mode === 'auto') ? `
      <label class="fd-muted-note">酒馆 Connection Profile
        <select class="fd-input" id="fd_api_profile">
          <option value="">-- 不使用或手动填写下方 URL --</option>
          ${profiles.map((p) => `<option value="${escapeHtml(p.id)}" ${api.profileId === p.id ? 'selected' : ''}>${escapeHtml(p.name)}</option>`).join('')}
        </select>
      </label>
    ` : '';
    const endpointFields = showEndpointFields ? `
      <div class="fd-grid-2">
        <label class="fd-muted-note">Base URL / Endpoint（OpenAI 填到 /v1）
          <input type="text" class="fd-input" id="fd_api_url" value="${escapeHtml(api.endpoint || '')}" placeholder="https://api.openai.com/v1">
        </label>
        <div>${writerModelFieldHtml(api)}</div>
      </div>
      <label class="fd-muted-note">API Key（支持 Bearer Key）
        <input type="password" class="fd-input" id="fd_api_key" value="${escapeHtml(api.apiKey || '')}" placeholder="sk-...">
      </label>
    ` : '';
    const testBox = apiTestStatus
      ? `<div class="${apiTestStatus.startsWith('✅') ? 'fd-success-box' : apiTestStatus.startsWith('❌') ? 'fd-error-box' : 'fd-muted-note'}">${escapeHtml(apiTestStatus)}</div>`
      : '';

    return `
      <section class="fd-section-card${focused ? ' fd-card-focused' : ''}" id="fd_writer_card" data-fd-focus-card="writer"${focused ? ' data-fd-focused="writer"' : ''}>
        <div class="fd-hub-head">
          <div>
            <div class="fd-setting-title">🔌 模型通道 · 编剧接口 ${pill(status.tone, status.text)}</div>
            <div class="fd-setting-desc">仅保留既有 API 配置与连通性测试；故事链 v2.0 为纯机械引擎，不再调用此通道。</div>
          </div>
          <div class="fd-row" style="gap:4px;">
            ${focusChip}
            <button type="button" class="fd-btn fd-btn-primary fd-mini-chip" id="fd_test_writer_api">⚡ 测试连通</button>
          </div>
        </div>

        <div class="fd-setting-row">
          <div class="fd-setting-main"><div class="fd-setting-title">接入模式</div></div>
          <div class="fd-setting-control" style="max-width:100%;">${modeSeg}</div>
        </div>

        ${profileSelect}

        ${endpointFields}

        ${testBox}

        <details class="fd-expert-fold" id="fd_writer_net_fold" data-fd-fold${foldAttr('fd_writer_net_fold')}>
          <summary>网络与进阶参数</summary>
          <div class="fd-grid-2">
            <label class="fd-muted-note">单阶段超时毫秒（0=不限超时）
              <input type="number" class="fd-input" min="0" max="600000" step="1000" id="fd_api_timeout" value="${clampInt(api.timeoutMs, 0, 600000, 90000)}">
            </label>
            <label class="fd-muted-note">最大输出 Tokens（0=不限制）
              <input type="number" class="fd-input" min="0" max="65536" step="128" id="fd_architect_max_tokens" value="${clampInt(gs.architect?.maxTokens, 0, 65536, 0)}">
            </label>
          </div>
          <label class="fd-muted-note">自定义请求标头（Custom Headers · 直连与 Profile 均生效）
            <textarea class="fd-textarea" id="fd_api_headers" style="min-height:66px;" placeholder="每行一项 HeaderName: Value，或 JSON 对象">${escapeHtml(api.customHeaders || '')}</textarea>
          </label>
          ${settingRow({
            title: '跨域转发（CORS 代理）',
            desc: '浏览器直连失败时自动改走酒馆 /proxy/。',
            controlHtml: `<div id="fd_api_cors_proxy">${segmented({
              name: 'cors-proxy',
              value: api.corsProxy || 'auto',
              attrName: 'data-fd-cors-proxy',
              size: 'sm',
              options: [
                { value: 'auto', label: '自动' },
                { value: 'always', label: '强制 /proxy/' },
                { value: 'never', label: '仅直连' },
              ],
            })}</div>`,
          })}
          <div class="fd-muted-note">💡 直连报 Failed to fetch 多为服务端未返还 CORS 头：可改「强制走 /proxy/」、在酒馆 config.yaml 启用 enableCorsProxy，或改用 Connection Profile。</div>
        </details>

        ${renderArcCatalog(runtimeData)}
      </section>
    `;
  }

  /** 渠道表单：选渠道 → 填 Key → 选/填模型。 */
  function renderDecisionChannelForm(d) {
    // 先走一次迁移/规范化：旧 plain Key 会固化到当前端点的绑定，回显只认当前
    // providerId + origin 绑定，切换端点后不会把旧端点的 Key 显示/复用到新端点。
    const decisionView = getDecisionConfig({ decision: d });
    const providerId = decisionView.providerId || 'subq';
    const provider = getDecisionProvider(providerId);
    const keyValue = String(resolveProviderKey(decisionView, providerId) || '');
    const savedModel = String(decisionView.modelsByProvider?.[providerId] || '');
    const modelValue = savedModel || provider.defaultModel || '';
    const providerOptions = listDecisionProviders()
      .map((p) => `<option value="${escapeHtml(p.id)}"${p.id === providerId ? ' selected' : ''}>${escapeHtml(describeDecisionProvider(p))}</option>`)
      .join('');
    const keyPlaceholder = provider.requiresKey ? 'sk-...（仅本地保存）' : '本地免 Key，可选留空';
    const ctxText = provider.contextWindow >= 1000 ? `${Math.round(provider.contextWindow / 1000)}K` : String(provider.contextWindow);

    return `
      <label class="fd-muted-note">决策渠道
        <select class="fd-input" id="fd_decision_provider">${providerOptions}</select>
      </label>
      <div class="fd-muted-note">${escapeHtml(provider.note || '')} · 上下文 ${ctxText} · 单批上限 ${provider.maxQuestionsPerBatch} 题</div>
      <label class="fd-muted-note">API Key（各渠道独立保存，切换渠道不会覆盖；导出时自动剥离）
        <span class="fd-row" style="gap:4px;flex-wrap:nowrap;justify-content:flex-start;">
          <input type="password" class="fd-input" id="fd_decision_key" value="${escapeHtml(keyValue)}" placeholder="${escapeHtml(keyPlaceholder)}" style="flex:1;">
          <button type="button" class="fd-btn fd-mini-chip" id="fd_decision_key_toggle" aria-label="显示或隐藏 API Key">👁️</button>
        </span>
      </label>
      <label class="fd-muted-note">模型（可手填，或点右侧拉取该渠道列表）
        <span class="fd-row fd-model-row">
          <input type="text" class="fd-input" id="fd_decision_model" value="${escapeHtml(modelValue)}" placeholder="${escapeHtml(provider.defaultModel || '手填模型名')}">
          <button type="button" class="fd-btn fd-mini-chip" id="fd_decision_model_fetch" ${decisionModelState.loading ? 'disabled' : ''}>${decisionModelState.loading ? '拉取中…' : '🔄 拉取模型'}</button>
        </span>
      </label>
      ${modelStatusHtml('decision', decisionModelState)}
      ${modelPickerHtml('decision', decisionModelState, modelValue, provider.models || [])}
      ${decisionTestStatus ? `<div class="fd-code-box">${escapeHtml(decisionTestStatus)}</div>` : ''}
    `;
  }

  /** 高级项：端点覆写 / 自定义协议 / 节流。 */
  function renderDecisionAdvanced(d) {
    const providerId = d.providerId || 'custom';
    const provider = getDecisionProvider(providerId);
    const endpointValue = String(d.customEndpointsByProvider?.[providerId] || '');
    const protocolSelect = providerId === 'custom'
      ? `<label class="fd-muted-note">自定义协议
          <select class="fd-input" id="fd_decision_custom_protocol">
            ${[['auto', '自动识别（推荐）'], ['systemone', 'systemone'], ['gemini_decisions', 'gemini_decisions'], ['openai_decisions', 'openai_decisions']]
    .map(([value, label]) => `<option value="${value}"${(d.customProtocol || 'auto') === value ? ' selected' : ''}>${label}</option>`)
    .join('')}
          </select>
        </label>`
      : '';
    return `
      <label class="fd-muted-note">自定义端点 / 反代 URL（留空使用官方默认）
        <input type="text" class="fd-input" id="fd_decision_endpoint" value="${escapeHtml(endpointValue)}" placeholder="${escapeHtml(provider.endpoint || 'https://your-proxy.example/v1/systemone')}">
      </label>
      ${protocolSelect}
      <label class="fd-muted-note">请求间隔节流 ms（0 表示不限；Nace / Gemini 建议保留渠道默认）
        <input type="number" class="fd-input" id="fd_decision_interval" min="0" max="10000" value="${clampInt(d.minIntervalMs, 0, 10000, 0)}">
      </label>
    `;
  }

  function renderDecisionCard(gs) {
    const d = gs.decision || {};
    const status = decisionStatus(gs);
    const focused = focusCard === 'decision';
    const focusChip = focused ? '<span class="fd-preview-chip fd-active">🎯 已聚焦</span>' : '';
    const heatSeg = segmented({
      name: 'decision-heat',
      value: d.highHeatPolicy || 'fallback_local',
      attrName: 'data-fd-decision-heat',
      size: 'sm',
      options: [
        { value: 'fallback_local', label: '本地兜底' },
        { value: 'always_api', label: '始终 API' },
      ],
    });
    const dailySeg = segmented({
      name: 'daily-selector',
      value: gs.dailySelectorMode || 'random',
      attrName: 'data-fd-daily-selector',
      size: 'sm',
      options: [
        { value: 'random', label: '🎲 本地随机' },
        { value: 'decision', label: '🧠 AI 智能挑选' },
      ],
    });

    if (!d.enabled) {
      return `
        <section class="fd-section-card${focused ? ' fd-card-focused' : ''}" id="fd_decision_card" data-fd-focus-card="decision"${focused ? ' data-fd-focused="decision"' : ''}>
          <div class="fd-hub-head">
            <div>
              <div class="fd-setting-title">🧠 AI 智能选卡 ${pill(status.tone, status.text)}</div>
              <div class="fd-setting-desc">让 AI 帮你挑最合适的下一张卡；不配置也能玩，会自动用本地随机。</div>
            </div>
            ${focusChip}
          </div>
          <div class="fd-muted-note">未启用时自动用本地随机；启用后决策模型只参与日常六轨（Zone A/B/C），故事链 v2.0 始终由纯机械织布引擎推进。</div>
          <button type="button" class="fd-btn fd-btn-primary" id="fd_enable_decision">启用 AI 智能选卡</button>
          <details class="fd-expert-fold" id="fd_decision_offline_fold" data-fd-fold${foldAttr('fd_decision_offline_fold')}>
            <summary>展开已有配置（可编辑，不启用）</summary>
            <div class="fd-row" style="justify-content:flex-start;">
              <button type="button" class="fd-btn fd-btn-primary fd-mini-chip" id="fd_decision_test">🧪 测试连接</button>
            </div>
            ${renderDecisionChannelForm(d)}
            <details class="fd-expert-fold" id="fd_decision_adv_fold" data-fd-fold${foldAttr('fd_decision_adv_fold')}>
              <summary>高级：接口地址 / 协议 / 限速</summary>
              ${renderDecisionAdvanced(d)}
            </details>
            ${settingRow({
              title: '启用 AI 智能选卡',
              desc: '关闭后所有决策自动降级本地随机。',
              controlHtml: `<input type="checkbox" id="fd_decision_enabled" ${d.enabled ? 'checked' : ''}>`,
            })}
            ${settingRow({ title: '高热策略', desc: '擦边/色色内容是否切本地防审查。', controlHtml: `<div id="fd_decision_heat">${heatSeg}</div>` })}
            ${settingRow({
              title: '智能静默门控',
              desc: '判断为「不适合插话」时自动跳过；纯排序协议不支持该功能。',
              controlHtml: `<input type="checkbox" id="fd_decision_silence" ${d.smartSilence !== false ? 'checked' : ''}>`,
            })}
            ${settingRow({ title: '日常选择器', desc: '本地随机，或让 AI 按剧情挑。', controlHtml: dailySeg })}
          </details>
        </section>
      `;
    }

    return `
      <section class="fd-section-card${focused ? ' fd-card-focused' : ''}" id="fd_decision_card" data-fd-focus-card="decision"${focused ? ' data-fd-focused="decision"' : ''}>
        <div class="fd-hub-head">
          <div>
            <div class="fd-setting-title">🧠 AI 智能选卡 ${pill(status.tone, status.text)}</div>
            <div class="fd-setting-desc">让 AI 帮你挑最合适的下一张卡；不配置也能玩，会自动用本地随机。</div>
          </div>
          <div class="fd-row" style="gap:4px;">
            ${focusChip}
            <button type="button" class="fd-btn fd-btn-primary fd-mini-chip" id="fd_decision_test">🧪 测试连接</button>
          </div>
        </div>

        ${settingRow({
          title: '启用 AI 智能选卡',
          desc: '关闭后所有决策自动降级本地随机。',
          controlHtml: `<input type="checkbox" id="fd_decision_enabled" ${d.enabled ? 'checked' : ''}>`,
        })}
        ${renderDecisionChannelForm(d)}

        <details class="fd-expert-fold" id="fd_decision_net_fold" data-fd-fold${foldAttr('fd_decision_net_fold')}>
          <summary>高级：接口 / 限速 / 引擎参数</summary>
          ${renderDecisionAdvanced(d)}
          <div class="fd-grid-2">
            <label class="fd-muted-note">每批最多几道题
              <input type="number" class="fd-input" id="fd_decision_batch" min="4" max="200" value="${clampInt(d.batchSize, 4, 200, 50)}">
            </label>
            <label class="fd-muted-note">同时发几批
              <input type="number" class="fd-input" id="fd_decision_conc" min="1" max="6" value="${clampInt(d.concurrency, 1, 6, 2)}">
            </label>
            <label class="fd-muted-note">日常超时（毫秒）
              <input type="number" class="fd-input" id="fd_decision_timeout" min="500" max="60000" value="${clampInt(d.timeoutMs, 500, 60000, 4500)}">
            </label>
            <label class="fd-muted-note">起幕 / 裁判超时（毫秒）
              <input type="number" class="fd-input" id="fd_decision_arc_timeout" min="1000" max="120000" value="${clampInt(d.arcTimeoutMs, 1000, 120000, 12000)}">
            </label>
            <label class="fd-muted-note">惊喜度（0.45 稳健 / 0.85 平衡 / 1.35 大胆）
              <input type="number" class="fd-input" id="fd_decision_temp" min="0.1" max="3" step="0.05" value="${Number(d.temperature) || 0.85}">
            </label>
          </div>
          ${settingRow({ title: '高热策略', desc: '擦边/色色内容是否切本地防审查。', controlHtml: `<div id="fd_decision_heat">${heatSeg}</div>` })}
          ${settingRow({
            title: '智能静默门控',
            desc: '判断为「不适合插话」时自动跳过；纯排序协议不支持该功能。',
            controlHtml: `<input type="checkbox" id="fd_decision_silence" ${d.smartSilence !== false ? 'checked' : ''}>`,
          })}
          ${settingRow({ title: '日常选择器', desc: '本地随机，或让 AI 按剧情挑。', controlHtml: dailySeg })}
          ${settingRow({
            title: '由决策模型判断插话时机',
            desc: '开启后由 AI 与静默线竞标决定本轮是否插话；关闭则先按触发概率抛硬币，更省请求次数。',
            controlHtml: `<input type="checkbox" id="fd_decision_controls_trigger" ${gs.decisionControlsTrigger !== false ? 'checked' : ''}>`,
          })}
        </details>
      </section>
    `;
  }

  function renderModelsHub(gs, runtimeData) {
    return `
      <div class="fd-hub-head">
        <div class="fd-hub-title">🔌 模型通道</div>
        <span class="fd-muted-note">独立旁路 · 绝不走主预设</span>
      </div>
      ${renderWriterCard(gs, runtimeData)}
      ${renderDecisionCard(gs)}
    `;
  }

  // ---------- 创意工坊中心 ----------

  /**
   * 1~100 覆盖可视化：每档宽度 = 覆盖点数（1 point = 1%）。
   * 断层用红色斜纹，重叠档位加琥珀描边；每次 render 都按当前 tiers 重算。
   */
  function renderScaleViz(scale) {
    const rawTiers = Array.isArray(scale?.tiers) ? scale.tiers : [];
    const tiers = rawTiers.map((tier, idx) => {
      const rawMin = Number(tier?.min);
      const rawMax = Number(tier?.max);
      const min = Number.isFinite(rawMin) ? Math.max(1, Math.min(100, Math.round(rawMin))) : 1;
      const max = Number.isFinite(rawMax) ? Math.max(1, Math.min(100, Math.round(rawMax))) : 100;
      return {
        min,
        max,
        label: String(tier?.label || `档位${idx + 1}`),
        color: String(tier?.color || DICE_TIER_COLORS[idx % DICE_TIER_COLORS.length]),
      };
    }).sort((a, b) => a.min - b.min || a.max - b.max);

    const coverage = new Array(101).fill(0);
    for (const tier of tiers) {
      for (let point = Math.max(1, tier.min); point <= Math.min(100, tier.max); point += 1) {
        coverage[point] += 1;
      }
    }
    const rangesOf = (predicate) => {
      const out = [];
      let start = null;
      for (let point = 1; point <= 100; point += 1) {
        if (predicate(point)) {
          if (start === null) start = point;
        } else if (start !== null) {
          out.push([start, point - 1]);
          start = null;
        }
      }
      if (start !== null) out.push([start, 100]);
      return out.map(([from, to]) => (from === to ? `${from}` : `${from}~${to}`));
    };
    const gapRanges = rangesOf((point) => coverage[point] === 0);
    const overlapRanges = rangesOf((point) => coverage[point] > 1);

    const overlapsAny = (tier, idx) => tiers.some((other, otherIdx) => otherIdx !== idx && other.min <= tier.max && other.max >= tier.min);

    let cursor = 1;
    const track = [];
    tiers.forEach((tier, idx) => {
      if (tier.min > cursor) {
        const width = tier.min - cursor;
        track.push(`<div class="fd-scale-gap" style="width:${width}%;" title="${escapeHtml(`未覆盖 ${cursor}~${tier.min - 1}`)}"></div>`);
      }
      const width = Math.max(0, tier.max - tier.min + 1);
      const shortLabel = tier.label.length > 4 ? tier.label.slice(0, 4) : tier.label;
      track.push(`<div class="fd-scale-seg${overlapsAny(tier, idx) ? ' fd-scale-overlap' : ''}" style="width:${width}%;background:${escapeHtml(tier.color)};" title="${escapeHtml(`${tier.label} ${tier.min}~${tier.max}`)}">${escapeHtml(shortLabel)}</div>`);
      cursor = Math.max(cursor, tier.max + 1);
    });
    if (cursor <= 100) {
      track.push(`<div class="fd-scale-gap" style="width:${101 - cursor}%;" title="${escapeHtml(`未覆盖 ${cursor}~100`)}"></div>`);
    }

    const ticks = [1, 25, 50, 75, 100]
      .map((n) => `<span class="fd-scale-tick" style="left:${n}%;">${n}</span>`)
      .join('');
    const legend = tiers.map((tier) => `
      <span class="fd-scale-legend-item">
        <span class="fd-scale-swatch" style="background:${escapeHtml(tier.color)};"></span>${escapeHtml(tier.label)} ${tier.min}~${tier.max}
      </span>
    `).join('');
    const gapWarn = gapRanges.length ? `<div class="fd-scale-warn">存在未覆盖空白段：${escapeHtml(gapRanges.join('、'))}</div>` : '';
    const overlapWarn = overlapRanges.length ? `<div class="fd-scale-warn">存在区间重叠：${escapeHtml(overlapRanges.join('、'))}</div>` : '';
    const okLine = !gapRanges.length && !overlapRanges.length ? '<div class="fd-scale-ok">覆盖完整 1~100，无断层无重叠。</div>' : '';

    return `
      <div class="fd-scale-viz" data-fd-scale-viz="1">
        <div class="fd-scale-track">${track.join('')}</div>
        <div class="fd-scale-ticks">${ticks}</div>
        <div class="fd-scale-legend">${legend}</div>
        ${gapWarn}
        ${overlapWarn}
        ${okLine}
      </div>
    `;
  }

  function moduleNameOf(moduleId) {
    return MODULE_ORDER.find((m) => m.id === moduleId)?.name || moduleId || '未分组';
  }

  function renderCardsPane(gs, cs, runtimeData) {
    const pool = runtimeData?.singleTurnPool;
    const modules = pool?.modules || [];
    const customCards = Array.isArray(gs.customCards) ? gs.customCards : [];
    const customIds = new Set(customCards.map((c) => c.id));
    const allCards = [];
    for (const m of modules) {
      for (const c of m.cards || []) {
        allCards.push({ ...c, moduleId: m.id, moduleName: m.name });
      }
    }
    for (const c of customCards) {
      if (!allCards.some((x) => x.id === c.id)) {
        allCards.push({ ...c, moduleName: moduleNameOf(c.moduleId), isCustom: true });
      }
    }
    for (const c of allCards) if (customIds.has(c.id)) c.isCustom = true;

    const q = cardSearchQuery.trim().toLowerCase();
    const blockedChat = new Set(Array.isArray(cs?.blockedCardsChat) ? cs.blockedCardsChat : []);
    const blockedGlobal = new Set(Array.isArray(gs.blockedCardsGlobal) ? gs.blockedCardsGlobal : []);
    const isBlocked = (c) => blockedChat.has(c.id) || blockedGlobal.has(c.id);

    const matched = allCards.filter((c) => {
      if (cardDomainFilter !== 'ALL' && domainOfModule(c.moduleId) !== cardDomainFilter) return false;
      if (cardModuleFilter !== 'ALL' && c.moduleId !== cardModuleFilter) return false;
      if (cardStatusFilter === 'custom' && c.isCustom !== true) return false;
      if (cardStatusFilter === 'blocked' && !isBlocked(c)) return false;
      if (!q) return true;
      return `${c.title} ${c.text} ${c.id}`.toLowerCase().includes(q);
    });
    const hasFilter = Boolean(q) || cardModuleFilter !== 'ALL' || cardDomainFilter !== 'ALL' || cardStatusFilter !== 'all';
    const countText = hasFilter ? `匹配 ${matched.length} / ${allCards.length} 条` : `共 ${allCards.length} 条`;
    // ≤500 条一次渲染完；更多时由 IntersectionObserver 滚动追加，绝不设不可达上限。
    const visible = matched.length > CARD_RENDER_ALL_LIMIT ? matched.slice(0, cardRenderLimit) : matched;
    const hasMore = visible.length < matched.length;
    const permaBlocked = Array.isArray(gs.blockedCardsGlobal) ? gs.blockedCardsGlobal : [];

    const rowHtml = (c) => {
      const expanded = expandedCardIds.has(c.id);
      const blocked = isBlocked(c);
      const custom = c.isCustom === true;
      const pendingDelete = pendingDeleteCardId === c.id;
      return `
        <article class="fd-card-row${expanded ? ' fd-card-open' : ''}${blocked ? ' fd-card-blocked' : ''}" data-fd-card-row="${escapeHtml(c.id)}">
          <div class="fd-card-row-head">
            <button type="button" class="fd-card-row-title" data-fd-card-toggle="${escapeHtml(c.id)}" title="点击展开 / 收起全文">${escapeHtml(c.title || '未命名卡片')}</button>
            <span class="fd-mini-tag">${escapeHtml(c.moduleName || moduleNameOf(c.moduleId))}</span>
            <span class="fd-mini-tag">${escapeHtml(c.level || 'L1')}</span>
            ${custom ? '<span class="fd-mini-tag fd-mini-tag-accent">自定义</span>' : ''}
            <div class="fd-card-row-actions">
              ${pendingDelete ? `
                <span class="fd-card-confirm">确认删除？</span>
                <button type="button" class="fd-btn fd-mini-chip fd-btn-warn" data-fd-card-delete-confirm="${escapeHtml(c.id)}">删除</button>
                <button type="button" class="fd-btn fd-mini-chip" data-fd-card-delete-cancel="1">取消</button>
              ` : `
                <label class="fd-mini-check" title="${blocked ? '已屏蔽：点击启用' : '启用中：点击屏蔽'}">
                  <input type="checkbox" data-fd-card-block="${escapeHtml(c.id)}" ${blocked ? '' : 'checked'}>
                  <span>${blocked ? '已屏蔽' : '启用'}</span>
                </label>
                ${custom
                  ? `<button type="button" class="fd-btn fd-mini-chip" data-fd-card-edit="${escapeHtml(c.id)}">编辑</button>
                     <button type="button" class="fd-btn fd-mini-chip fd-btn-warn" data-fd-card-delete="${escapeHtml(c.id)}">删除</button>`
                  : `<button type="button" class="fd-btn fd-mini-chip" data-fd-card-clone="${escapeHtml(c.id)}">复制并改写</button>`}
              `}
            </div>
          </div>
          <div class="fd-card-row-text" data-fd-card-toggle="${escapeHtml(c.id)}">${escapeHtml(c.text || '')}</div>
          ${expanded ? `
            <div class="fd-card-row-foot">
              <code class="fd-card-id">${escapeHtml(c.id)}</code>
              ${c.mood ? `<span>情绪：${escapeHtml(c.mood)}</span>` : ''}
              ${Array.isArray(c.subtags) && c.subtags.length ? `<span>标签：${escapeHtml(c.subtags.join('、'))}</span>` : ''}
              ${blockedGlobal.has(c.id) ? '<span class="fd-mini-tag fd-mini-tag-danger">已永久屏蔽</span>' : ''}
            </div>` : ''}
        </article>`;
    };

    const moduleOptions = MODULE_ORDER
      .map((m) => `<option value="${m.id}" ${cardModuleFilter === m.id ? 'selected' : ''}>${escapeHtml(m.short)}</option>`)
      .join('');
    const editing = editingCardId ? customCards.find((c) => c.id === editingCardId) || null : null;

    return `
      <div class="fd-studio-toolbar">
        <input type="text" class="fd-input fd-studio-search" id="fd_card_search" value="${escapeHtml(cardSearchQuery)}" placeholder="搜索标题或内容...">
        <select class="fd-input fd-studio-filter" id="fd_card_filter">
          <option value="ALL">全部模块</option>
          ${moduleOptions}
        </select>
        <select class="fd-input fd-studio-filter" id="fd_card_domain_filter">
          <option value="ALL">全部分组</option>
          ${MODULE_DOMAIN_GROUPS.map((g) => `<option value="${g.domain}" ${cardDomainFilter === g.domain ? 'selected' : ''}>${escapeHtml(g.title)}</option>`).join('')}
        </select>
        <select class="fd-input fd-studio-filter" id="fd_card_status">
          <option value="all" ${cardStatusFilter === 'all' ? 'selected' : ''}>全部状态</option>
          <option value="custom" ${cardStatusFilter === 'custom' ? 'selected' : ''}>仅自定义</option>
          <option value="blocked" ${cardStatusFilter === 'blocked' ? 'selected' : ''}>已屏蔽</option>
        </select>
        <button type="button" class="fd-btn fd-btn-primary fd-studio-new" id="fd_new_card_toggle">${newCardFormOpen ? '✕ 收起' : '＋ 新建卡片'}</button>
      </div>

      ${newCardFormOpen ? `
        <div class="fd-card fd-new-card-form" id="fd_new_card_form">
          <div class="fd-card-title">
            <span>${editing ? '✏️ 编辑自定义卡' : '➕ 新建自定义卡'}${!editing && (newCardTitle || newCardText) ? ' · <span class="fd-muted-note">草稿已暂存</span>' : ''}</span>
            <button type="button" class="fd-btn fd-mini-chip" id="fd_nc_cancel">取消</button>
          </div>
          <div class="fd-grid-2">
            <label class="fd-muted-note">所属模块
              <select class="fd-input" id="fd_nc_mod">
                ${MODULE_ORDER.map((m) => `<option value="${m.id}" ${newCardModule === m.id ? 'selected' : ''}>${escapeHtml(m.name)}</option>`).join('')}
              </select>
            </label>
            <div class="fd-muted-note">层级
              <div id="fd_nc_lvl">
                ${segmented({
                  name: 'new-card-level',
                  value: newCardLevel,
                  attrName: 'data-fd-nc-level',
                  size: 'sm',
                  options: [
                    { value: 'L1', label: 'L1 轻摩擦' },
                    { value: 'L2', label: 'L2 小波澜' },
                    { value: 'L3', label: 'L3 戏剧转折' },
                  ],
                })}
              </div>
            </div>
          </div>
          <input type="text" class="fd-input" id="fd_nc_title" value="${escapeHtml(newCardTitle)}" placeholder="简短标题（如：藏不住的心虚）">
          <input type="text" class="fd-input" id="fd_nc_text" value="${escapeHtml(newCardText)}" placeholder="纯方向演出指令文本">
          <div class="fd-row" style="justify-content:flex-start;">
            <button type="button" class="fd-btn fd-btn-primary" id="fd_nc_add">${editing ? '保存修改' : '添加到自定义卡包'}</button>
          </div>
        </div>
      ` : ''}

      <div class="fd-card fd-card-list-card">
        <div class="fd-card-title">
          <span>🃏 词库卡片</span>
          <span class="fd-muted-note fd-num">${countText}</span>
        </div>
        <div class="fd-card-list">
          ${visible.length ? visible.map(rowHtml).join('') : '<div class="fd-muted-note">没有匹配的卡片，试试清空搜索或切换模块。</div>'}
        </div>
        ${hasMore ? `<div class="fd-card-more" id="fd_card_sentinel">向下滚动自动加载（已显示 ${visible.length} / ${matched.length}）</div>` : ''}
      </div>

      ${permaBlocked.length ? `
        <details class="fd-advanced-fold" id="fd_perm_block_fold" data-fd-fold${foldAttr('fd_perm_block_fold')}>
          <summary>⛔ 已永久屏蔽（${permaBlocked.length}）</summary>
          <div class="fd-chip-wrap">
            ${permaBlocked.map((id) => `<button type="button" class="fd-btn fd-mini-chip" data-fd-unblock-perm="${escapeHtml(id)}">${escapeHtml(id)} ✕ 还原</button>`).join('')}
          </div>
        </details>` : ''}

      <details class="fd-advanced-fold" id="fd_card_advanced_fold" data-fd-fold${foldAttr('fd_card_advanced_fold')}>
        <summary>高级：抽牌堆与本档记录</summary>
        <div class="fd-row" style="justify-content:flex-start;">
          <button type="button" class="fd-btn fd-mini-chip" id="fd_reset_bag">🔄 重置本档不重复抽牌堆</button>
        </div>
        <div class="fd-muted-note">重置后，本档已抽过的卡片会重新进入候选池。</div>
      </details>
    `;
  }
  function renderDicePane(gs, runtimeData) {
    const scales = listDiceScales(gs, runtimeData);
    if (!scales.some((scale) => scale.id === activeDialId)) activeDialId = scales[0]?.id || 'daily';
    const current = scales.find((scale) => scale.id === activeDialId) || scales[0];
    const customScales = gs.customDiceScales || {};
    const dice = gs.dice || {};
    const isOverridden = Boolean(current && customScales[current.id]);
    const isNewCustom = Boolean(current && String(current.id).startsWith('custom_'));
    const warning = current ? validateDiceScale(current) : { ok: false, messages: ['没有可用刻度方案'] };
    const tiers = current?.tiers || [];
    const colorDots = (idx, activeColor) => DICE_TIER_COLORS.map((color) => `
      <span data-fd-tier-color="${color}" data-fd-tier-index="${idx}" title="${color}"
        style="display:inline-block;width:14px;height:14px;border-radius:50%;background:${color};cursor:pointer;border:2px solid ${activeColor === color ? 'var(--fd-text)' : 'transparent'};"></span>
    `).join('');

    return `
      <div class="fd-card">
        <div class="fd-card-title"><span>🎚️ 1d100 命运刻度方案管理</span></div>
        <div class="fd-muted-note">DIY 刻度会作为「玩家行动骰」的特化风味使用，自动兼容全部 4 级难度：难度只决定 11 档索引；若 DIY 不是 11 档，则按其自身区间优雅解析。</div>
        <div class="fd-grid-2">
          <label class="fd-muted-note">当前方案
            <select class="fd-input" id="fd_dice_scale_pick">
              ${scales.map((scale) => `<option value="${escapeHtml(scale.id)}" ${scale.id === activeDialId ? 'selected' : ''}>${escapeHtml(`${scale.icon || '🎲'} ${scale.name}${customScales[scale.id] ? '（自定义/覆写）' : ''}`)}</option>`).join('')}
            </select>
          </label>
          <label class="fd-muted-note">设为默认刻度
            <select class="fd-input" id="fd_dice_default_scale">
              <option value="">（跟随风向自动切换）</option>
              ${scales.map((scale) => `<option value="${escapeHtml(scale.id)}" ${dice.defaultScaleId === scale.id ? 'selected' : ''}>${escapeHtml(scale.name)}</option>`).join('')}
            </select>
          </label>
        </div>
        <div class="fd-row" style="justify-content:flex-start;">
          <button type="button" class="fd-btn fd-mini-chip fd-btn-primary" id="fd_dice_scale_new">＋ 新建刻度方案</button>
          <button type="button" class="fd-btn fd-mini-chip" id="fd_dice_scale_copy">📄 复制一份来改</button>
          ${isOverridden ? `<button type="button" class="fd-btn fd-mini-chip" id="fd_dice_scale_restore">↩️ 还原此方案默认</button>` : ''}
          ${isNewCustom ? `<button type="button" class="fd-btn fd-mini-chip fd-btn-warn" id="fd_dice_scale_delete">🗑️ 删除方案</button>` : ''}
          <label class="fd-muted-note" style="display:inline-flex;align-items:center;gap:4px;">
            <input type="checkbox" id="fd_dice_follow_flavor" ${dice.followFlavor !== false ? 'checked' : ''}> 跟随风向自动切换
          </label>
          <label class="fd-muted-note" style="display:inline-flex;align-items:center;gap:4px;">
            <input type="checkbox" id="fd_dice_stealth" ${dice.visibilityMode === 'stealth' ? 'checked' : ''}> 🙈 无感盲掷模式
          </label>
          <button type="button" class="fd-btn fd-mini-chip" id="fd_dice_set_default">📌 设为默认刻度</button>
        </div>
      </div>

      <div class="fd-card">
        <div class="fd-card-title"><span>📊 1~100 实时比例可视化</span></div>
        <div class="fd-muted-note">每段宽度 = 该档覆盖点数占比；红色斜纹为断层，琥珀描边为重叠。</div>
        ${renderScaleViz(current)}
      </div>

      <div class="fd-card">
        <div class="fd-card-title">
          <span>🛠️ 档位编辑器（2~12 档，完全自由 DIY）</span>
          <div style="display:flex;gap:4px;">
            <button type="button" class="fd-btn fd-mini-chip" id="fd_dice_auto_align">🪄 一键自动对齐 1~100</button>
            <button type="button" class="fd-btn fd-mini-chip fd-btn-primary" id="fd_dice_test_roll">🎲 试掷一次</button>
          </div>
        </div>
        <label class="fd-muted-note">方案名称
          <input type="text" class="fd-input" id="fd_dice_scale_name" value="${escapeHtml(current?.name || '')}" maxlength="20">
        </label>
        ${warning.ok ? '' : `<div class="fd-error-box">${warning.messages.map((msg) => escapeHtml(msg)).join('<br>')}</div>`}
        <div style="display:flex;flex-direction:column;gap:6px;">
          ${tiers.map((tier, idx) => `
            <div class="fd-code-box" data-fd-dice-tier-card="${idx}">
              <div class="fd-row" style="gap:4px;justify-content:flex-start;">
                <input type="number" class="fd-input" min="1" max="100" style="width:58px;" data-fd-tier-min="${idx}" value="${Number(tier.min) || 1}" title="min">
                <span class="fd-muted-note">~</span>
                <input type="number" class="fd-input" min="1" max="100" style="width:58px;" data-fd-tier-max="${idx}" value="${Number(tier.max) || 100}" title="max">
                <input type="text" class="fd-input" style="flex:1;min-width:90px;" data-fd-tier-label="${idx}" value="${escapeHtml(tier.label || '')}" placeholder="档位名称">
                <button type="button" class="fd-btn fd-mini-chip" data-fd-tier-up="${idx}" ${idx === 0 ? 'disabled' : ''}>↑</button>
                <button type="button" class="fd-btn fd-mini-chip" data-fd-tier-down="${idx}" ${idx === tiers.length - 1 ? 'disabled' : ''}>↓</button>
                <button type="button" class="fd-btn fd-mini-chip fd-btn-warn" data-fd-tier-del="${idx}" ${tiers.length <= 2 ? 'disabled' : ''}>删</button>
              </div>
              <div style="display:flex;gap:4px;align-items:center;margin-top:4px;">
                ${colorDots(idx, tier.color || '')}
              </div>
              <textarea class="fd-textarea" style="min-height:46px;margin-top:4px;" data-fd-tier-cue="${idx}" placeholder="命中该档位后注入给 AI 的真实指令文案">${escapeHtml(tier.cue || '')}</textarea>
            </div>
          `).join('')}
        </div>
        <div class="fd-row">
          <button type="button" class="fd-btn fd-mini-chip" id="fd_dice_tier_add">＋ 新增档位</button>
          <span class="fd-muted-note">最少 2 档，最多 12 档；区间需无缝覆盖 1~100。</span>
        </div>
        ${diceTestPreview ? `<div class="fd-success-box">${escapeHtml(diceTestPreview)}</div>` : ''}
      </div>

      <div class="fd-card">
        <div class="fd-card-title"><span>✨ 双数异变（roll % 11 === 0）</span></div>
        <label class="fd-muted-note"><input type="checkbox" id="fd_dice_anom" ${gs.diceDoubleAnomaly !== false ? 'checked' : ''}> 启用 11/22/33...99 双数异变熔炉偏折附加风味</label>
      </div>
    `;
  }

  function renderStudioHub(gs, cs, runtimeData) {
    return '<div id="fd_ws_host" class="fd-ws-host"></div>';
  }

  // ---------- 调试与备份中心 ----------

  /** 诊断时间戳 → 本地可读时间（HH:mm:ss 足够定位问题）。 */
  function formatDiagnosticTime(at) {
    const date = new Date(Number(at));
    if (Number.isNaN(date.getTime())) return '-';
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }

  function diagnosticLevelPill(level) {
    const lv = String(level || 'info').toLowerCase();
    if (lv === 'error') return pill('err', 'ERROR');
    if (lv === 'warn' || lv === 'warning') return pill('warn', 'WARN');
    if (lv === 'info') return pill('ok', 'INFO');
    return pill('muted', lv.toUpperCase());
  }

  function renderDiagnosticsCard() {
    const entries = getDiagnostics();
    return `
      <section class="fd-section-card">
        <div class="fd-hub-head">
          <div class="fd-hub-title">🩺 诊断与排障（${entries.length} 条）</div>
          <div class="fd-row" style="gap:4px;">
            <button type="button" class="fd-btn fd-mini-chip fd-btn-primary" id="fd_diag_copy">一键复制脱敏排障报告</button>
            <button type="button" class="fd-btn fd-mini-chip" id="fd_diag_download">下载报告</button>
            <button type="button" class="fd-btn fd-mini-chip" id="fd_diag_clear">清空日志</button>
          </div>
        </div>
        <div style="display:flex;flex-direction:column;gap:4px;max-height:220px;overflow-y:auto;">
          ${entries.length ? entries.map((entry, idx) => `
            <div class="fd-code-box" style="font-size:12px;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong>#${idx + 1}</strong>
                ${diagnosticLevelPill(entry.level)}
                <span>${escapeHtml(entry.code || '-')}</span>
                <span class="fd-muted-note">${escapeHtml(formatDiagnosticTime(entry.at))}</span>
              </div>
              <div>${escapeHtml(redactSensitiveString(entry.message || ''))}</div>
            </div>
          `).join('') : '<div class="fd-muted-note">暂无诊断日志。</div>'}
        </div>
        ${diagNotice.msg ? `<div class="${diagNotice.type === 'ok' ? 'fd-success-box' : 'fd-error-box'}">${escapeHtml(diagNotice.msg)}</div>` : ''}
      </section>
    `;
  }

  function renderDebugHub(gs, cs) {
    const dryHtml = dryRunResults.length
      ? dryRunResults.map((r, i) => `
          <div class="fd-code-box">
            <strong>第 ${i + 1} 轮试抽</strong>（${escapeHtml(r.singleDecision?.title || r.arcDecision?.arcTitle || '自然留白')} · <span class="fd-num">${(r.cueText || '').length}</span> 字）
            <div style="margin-top:4px;">${escapeHtml(r.cueText || '(本轮自然留白)')}</div>
          </div>
        `).join('')
      : '<div class="fd-muted-note">点击按钮立即模拟抽取 3 轮，不消耗 API 也不修改存档。</div>';
    const recentHistory = (cs.history || []).slice().reverse();

    return `
      <div class="fd-hub-head">
        <div class="fd-hub-title">🧪 调试与备份</div>
        <span class="fd-muted-note">试抽 · 排障 · 导入导出</span>
      </div>

      <section class="fd-section-card">
        <div class="fd-hub-head">
          <div class="fd-hub-title">🎁 分享卡包与刻度</div>
          <span class="fd-muted-note">只含内容，不含任何密钥</span>
        </div>
        <div class="fd-btn-row">
          <button type="button" class="fd-btn" id="fd_exp_pack">导出自定义卡包 JSON</button>
          <button type="button" class="fd-btn" id="fd_dl_pack">下载卡包文件</button>
        </div>
        <div class="fd-muted-note">把自定义卡片与命运刻度打包分享给朋友；对方导入后即可使用。</div>
      </section>

      <section class="fd-section-card">
        <div class="fd-hub-head">
          <div class="fd-hub-title">💾 配置备份</div>
          <span class="fd-muted-note">默认不含密钥</span>
        </div>
        <div class="fd-btn-row">
          <button type="button" class="fd-btn" id="fd_exp_config">导出引擎配置 JSON</button>
          <button type="button" class="fd-btn" id="fd_dl_config">下载配置文件</button>
        </div>
        <textarea class="fd-textarea" id="fd_import_area" placeholder="在此粘贴要导入的配置或卡包 JSON（也可点击导出按钮直接预览生成内容）">${escapeHtml(importText)}</textarea>
        <div class="fd-btn-row">
          <button type="button" class="fd-btn fd-btn-primary" id="fd_imp_config">校验并导入配置</button>
          <button type="button" class="fd-btn fd-btn-primary" id="fd_imp_pack">校验并导入卡包</button>
        </div>
        <div class="fd-muted-note">导出的配置已自动隐去密钥；导入不会复用本机任何 API Key，且会强制关闭决策模型，请核对渠道/端点并手动填写 Key 后自行开启。本地/私网端点导入会被剥离（手动在工作台填写不受影响）。</div>
        ${pendingImport ? `
          <div class="fd-error-box" style="border:1px solid #d9843b;background:rgba(217,132,59,0.16);">
            <div><strong>⚠️ 导入将覆盖外部接口地址</strong>（二次确认后才会写入）</div>
            ${pendingImport.changes.map((change) => `
              <div style="margin-top:3px;">
                <code>${escapeHtml(change.field)}</code>：
                <span style="text-decoration:line-through;opacity:0.75;">${escapeHtml(redactSensitiveString(change.oldValue) || '(空)')}</span>
                →
                <strong>${escapeHtml(redactSensitiveString(change.newValue) || '(空)')}</strong>
              </div>
            `).join('')}
            ${(pendingImport.warnings || []).map((warning) => `
              <div style="margin-top:3px;">⚠️ ${escapeHtml(warning)}</div>
            `).join('')}
            <div class="fd-btn-row" style="margin-top:6px;">
              <button type="button" class="fd-btn fd-btn-warn" id="fd_imp_config_confirm">确认覆盖外部接口</button>
              <button type="button" class="fd-btn" id="fd_imp_config_cancel">取消导入</button>
            </div>
          </div>
        ` : ''}
        ${dataNotice.msg ? `<div class="${dataNotice.type === 'ok' ? 'fd-success-box' : 'fd-error-box'}">${escapeHtml(dataNotice.msg)}</div>` : ''}
      </section>

      <section class="fd-section-card">
        <div class="fd-hub-head">
          <div class="fd-hub-title">🩺 问题排查与运行状态</div>
          <button type="button" class="fd-btn fd-btn-primary" id="fd_wb_dryrun">模拟试抽 3 轮</button>
        </div>
        <div class="fd-muted-note">零存档污染；展示完整拼装后的导演简报。</div>
        ${dryHtml}
        <details class="fd-advanced-fold" id="fd_recent_history_fold" data-fd-fold${foldAttr('fd_recent_history_fold')}>
          <summary>📜 本档注入记录（共 ${recentHistory.length} 条）</summary>
          ${recentHistory.length ? recentHistory.map((h) => `
            <div class="fd-code-box" style="margin-top:6px;">
              <div><strong>#${escapeHtml(h.msgIndex ?? '?')}</strong> · ${escapeHtml(h.status === 'injected' ? `已注入：${h.title}` : `未注入：${h.title || h.status}`)}（<span class="fd-num">${h.charCount || 0}</span>字）</div>
              ${h.rawCue ? `<div class="fd-muted-note" style="margin-top:3px;">${escapeHtml(h.rawCue)}</div>` : ''}
            </div>
          `).join('') : '<div class="fd-muted-note" style="margin-top:6px;">暂无记录。</div>'}
        </details>
      </section>

      ${renderDiagnosticsCard()}

      <section class="fd-section-card fd-danger-zone">
        <div class="fd-hub-head">
          <div class="fd-hub-title">🧨 重置与恢复</div>
          <span class="fd-muted-note">危险操作，都会二次确认</span>
        </div>
        <div class="fd-btn-row">
          <button type="button" class="fd-btn" id="fd_clear_history">清空本档注入记录</button>
          <button type="button" class="fd-btn fd-btn-warn" id="fd_reset_settings">恢复默认设置…</button>
        </div>
        ${pendingReset ? `
          <div class="fd-error-box">
            <div><strong>${pendingReset === 'hard' ? '彻底清空' : '恢复默认设置'}</strong>：${pendingReset === 'hard'
              ? '将同时清除已填的 API Key 与自定义词库，且不可撤销。'
              : '保留已填的 API Key、模型通道配置与自定义词库，其余恢复默认。'}</div>
            <div class="fd-btn-row" style="margin-top:6px;">
              <button type="button" class="fd-btn fd-btn-warn" id="fd_reset_confirm">确认${pendingReset === 'hard' ? '彻底清空' : '恢复默认'}</button>
              ${pendingReset === 'soft' ? '<button type="button" class="fd-btn fd-btn-warn" id="fd_reset_hard">改成彻底清空…</button>' : ''}
              <button type="button" class="fd-btn" id="fd_reset_cancel">取消</button>
            </div>
          </div>` : ''}
        <div class="fd-muted-note">恢复默认不会动你的 API Key 和自定义卡包 / 刻度；需要彻底清空请点「改成彻底清空」。</div>
      </section>
    `;
  }

  // ---------- 统一渲染 ----------

  function render() {
    if (!backdrop) return;
    cardSentinelObserver?.disconnect();
    cardSentinelObserver = null;
    const gs = getGlobalSettings();
    const cs = getChatState();
    const runtimeData = getRuntimeData();
    backdrop.setAttribute('data-fd-theme', gs.theme || 'native');
    // innerHTML 替换会丢失滚动位置与输入焦点：先记录，重绘后精确还原。
    const paneBefore = backdrop.querySelector('.fd-modal-pane');
    const scrollBefore = paneBefore ? (paneBefore.scrollTop || 0) : 0;
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    const activeId = activeEl?.id || '';
    const activeSelection = typeof activeEl?.selectionStart === 'number' ? activeEl.selectionStart : null;
    const hubKey = `${activeHub}:${activeSubTab}`;
    const keepScroll = lastRenderedHubKey === hubKey;

    let paneHtml = '';
    if (activeHub === 'models') paneHtml = renderModelsHub(gs, runtimeData);
    else if (activeHub === 'studio') paneHtml = renderStudioHub(gs, cs, runtimeData);
    else if (activeHub === 'debug') paneHtml = renderDebugHub(gs, cs);
    else paneHtml = renderRulesHub(gs, cs);

    const doRender = () => {
      const railCollapsed = activeHub === 'studio' && !wbRailExpanded;
      clearRangeTicks();
      backdrop.innerHTML = `
      <div class="fd-modal fd-workbench-modal${railCollapsed ? ' fw-wb-rail-collapsed' : ''}" role="dialog" aria-modal="true" aria-label="${APP_DISPLAY_NAME} 深度工作台" tabindex="-1">
        <div class="fd-modal-head">
          <strong class="fd-modal-title">${APP_DISPLAY_NAME} 工作台 <span class="fd-scope-badge">全局默认</span></strong>
          ${fontScaleQuickHtml()}
          <button type="button" class="fd-btn fd-btn-ghost fd-icon-btn fd-modal-close" id="fd_wb_close" aria-label="关闭工作台">✕</button>
        </div>
        ${saveAlert.global || saveAlert.chat ? `<div class="fd-error-box fd-wb-save-alert" role="alert">${escapeHtml([saveAlert.global, saveAlert.chat].filter(Boolean).join('；'))}。本次更改尚未写入磁盘，仅当前会话有效，请检查宿主存储后重试。</div>` : ''}
        <div class="fd-modal-body" data-scroll-key="wb-body">
          <nav class="fd-modal-nav" data-scroll-key="wb-nav">
            <button type="button" class="fd-btn fd-nav-rail-toggle" id="fd_wb_rail_toggle" title="${wbRailExpanded ? '折叠主导航' : '展开主导航'}" aria-label="${wbRailExpanded ? '折叠主导航' : '展开主导航'}" aria-expanded="${wbRailExpanded ? 'true' : 'false'}">${wbRailExpanded ? '«' : '»'}</button>
            ${HUBS.map((hub) => `<button type="button" class="fd-btn fd-nav-item${activeHub === hub.id ? ' fd-active' : ''}" data-fd-tab="${hub.id}" title="${escapeHtml(hub.label)}" aria-label="${escapeHtml(hub.label)}">${hubIcon(hub.id)}<span class="fd-nav-label-full">${escapeHtml(hub.label)}</span><span class="fd-nav-label-short">${escapeHtml(hub.shortLabel || hub.label)}</span></button>`).join('')}
          </nav>
          <div class="fd-modal-pane" data-scroll-key="wb-pane">${paneHtml}</div>
        </div>
      </div>
    `;
      bindEvents();
      mountWorkshop();
      mountWorkbenchWindow();
    };
    if (keepScroll) preserveScrollPositions(backdrop, doRender);
    else doRender();
    const paneAfter = backdrop.querySelector('.fd-modal-pane');
    if (paneAfter && !keepScroll) paneAfter.scrollTop = 0;
    if (activeId) {
      const restored = backdrop.querySelector(`#${activeId}`);
      if (restored) {
        restored.focus?.({ preventScroll: true });
        if (activeSelection !== null && typeof restored.setSelectionRange === 'function') {
          try {
            restored.setSelectionRange(activeSelection, activeSelection);
          } catch {
            // number / select 等输入不支持选区，忽略即可。
          }
        }
      }
    }
    if (focusTrap?.isActive?.() && backdrop) {
      const focusedNow = typeof document !== 'undefined' ? document.activeElement : null;
      const editorEl = editorFocusTrap?.isActive?.() ? backdrop.querySelector('.fd-ws-editor') : null;
      if (editorEl) {
        if (!editorEl.contains(focusedNow)) editorFocusTrap.refresh?.();
      } else {
        const modalEl = backdrop.querySelector('.fd-workbench-modal');
        if (modalEl && !modalEl.contains(focusedNow)) focusTrap.refresh?.();
      }
    }
    lastRenderedHubKey = hubKey;
  }

  function mountWorkbenchWindow() {
    const modal = backdrop?.querySelector?.('.fd-workbench-modal');
    if (!modal) return;
    keyboardGuard?.destroy?.();
    keyboardGuard = bindMobileKeyboardGuard(modal);
    // 同一个窗口节点只 refresh（重挂标题栏/手柄），不要销毁重建：重建会清掉内联宽高。
    if (workbenchWindow?.isActive?.() && workbenchWindowEl === modal) {
      workbenchWindow.refresh?.();
    } else {
      workbenchWindow?.destroy?.();
      workbenchWindow = null;
      workbenchWindowEl = modal;
      workbenchWindow = attachDesktopWindow({
        winId: 'workbench',
        winEl: modal,
        headerEl: modal.querySelector?.('.fd-modal-head'),
        backdropEl: backdrop,
        defaultSize: ({ viewport }) => ({
          width: Math.min(1120, Math.max(680, Math.round(viewport.width * 0.72))),
          height: Math.min(Math.max(720, viewport.height - 48), Math.max(520, Math.round(viewport.height * 0.82))),
        }),
        minSize: { minWidth: 480, minHeight: 420 },
        compactThreshold: 760,
        resizable: true,
        nonBlocking: false,
        layer: 'workbench',
      });
    }
    const editor = modal.querySelector?.('.fd-ws-editor');
    if (editor) {
      if (editorWindow?.isActive?.() && editorWindowEl === editor) {
        editorWindow.refresh?.();
      } else {
        editorWindow?.destroy?.();
        editorWindow = null;
        editorWindowEl = editor;
        editorWindow = attachDesktopWindow({
          winId: 'workshop_editor',
          winEl: editor,
          headerEl: editor.querySelector?.('.fd-ws-editor-head'),
          defaultSize: ({ viewport }) => ({
            width: Math.min(940, Math.max(480, viewport.width - 80)),
            height: Math.min(680, Math.max(400, viewport.height - 80)),
          }),
          minSize: { minWidth: 460, minHeight: 380 },
          compactThreshold: 740,
          resizable: true,
          nonBlocking: false,
          layer: 'editor',
        });
      }
      if (!editorFocusTrap) {
        editorFocusTrap = createFocusTrap(editor, {
          restoreFocusEl: null,
          container: () => backdrop?.querySelector?.('.fd-ws-editor') || null,
          label: `${APP_DISPLAY_NAME} 创意工坊编辑器`,
        });
      }
      if (!editorFocusTrap.isActive?.()) editorFocusTrap.activate();
    } else if (editorWindow) {
      editorWindow.destroy?.();
      editorWindow = null;
      editorWindowEl = null;
      editorFocusTrap?.deactivate?.();
      editorFocusTrap = null;
    }
  }

  function syncScaleCard() {
    const scale = getAppliedFontScale();
    const section = backdrop?.querySelector?.('#fd_font_scale_section');
    if (!section) return;
    const percent = `${Math.round(scale * 100)}%`;
    const range = section.querySelector?.('#fd_font_scale_range');
    if (range) {
      const pctNum = Math.round(scale * 100);
      range.value = String(pctNum);
      const fillPct = Math.max(0, Math.min(100, ((pctNum - 85) / (140 - 85)) * 100));
      range.style?.setProperty?.('--fd-fill', `${fillPct.toFixed(4)}%`);
      const wrap = range.closest?.('.fw-range-wrap');
      if (wrap) {
        wrap.style?.setProperty?.('--fd-fill', `${fillPct.toFixed(4)}%`);
        const atDefault = Math.abs(pctNum - 100) < 0.001;
        wrap.classList?.toggle?.('fw-range-at-default', atDefault);
        wrap.querySelector?.('.fw-range-tick')?.classList?.toggle?.('fw-range-tick-snap', atDefault);
        wrap.querySelector?.('.fw-range-default-marker')?.classList?.toggle?.('fw-range-at-default', atDefault);
      }
    }
    const value = section.querySelector?.('#fd_font_scale_value');
    if (value) value.textContent = percent;
    for (const btn of section.querySelectorAll?.('[data-fw-scale-preset]') || []) {
      const preset = Number(btn.getAttribute('data-fw-scale-preset'));
      btn.classList?.toggle?.('fd-btn-primary', Math.abs(preset - scale) < 0.001);
    }
    syncFontScaleUi();
  }

  // ---------- 事件绑定（每次 render 后重建；选择器只用最简形式） ----------

  /** 异步按钮统一锁：防连点，并兜底上报未处理的 rejection（绝不静默）。 */
  function lockClick(btn, asyncFn) {
    Promise.resolve(withButtonLock(btn, asyncFn)).catch((err) => reportError('workbench.action', err));
  }

  function bindEvents() {
    if (!backdrop) return;
    const gs = getGlobalSettings();
    const cs = getChatState();
    const runtimeData = getRuntimeData();

    backdrop.querySelector('#fd_wb_close')?.addEventListener('click', close);
    backdrop.querySelector('#fd_wb_rail_toggle')?.addEventListener('click', () => {
      wbRailExpanded = !wbRailExpanded;
      updateWorkshopPrefs({ railExpanded: wbRailExpanded });
      render();
    });
    safeTextGuard?.destroy?.();
    safeTextGuard = attachSafeTextDelegation(backdrop, {
      allowEscape: true,
      onCompositionEnd: (ev) => {
        const id = ev?.target?.id || '';
        if (id === 'fd_card_search') {
          cardSearchQuery = ev.target.value;
          debouncedCardSearch();
        } else if (id === 'fd_writer_model_search' || id === 'fd_decision_model_search') {
          const kind = id === 'fd_writer_model_search' ? 'writer' : 'decision';
          modelStateOf(kind).filter = ev.target.value;
          debouncedModelSearch();
        }
      },
    });
    const fontScaleRange = backdrop.querySelector('#fd_font_scale_range');
    fontScaleRange?.addEventListener('input', (e) => {
      const next = Number(e.target.value) / 100;
      if (!fontScale || !Number.isFinite(next)) return;
      // 拖动期仅预览不落盘，松手（change）再写入 localStorage，避免高频冗余写盘。
      fontScale.setScale(next, { persist: false });
      syncScaleCard();
    });
    fontScaleRange?.addEventListener('change', (e) => {
      const next = Number(e.target.value) / 100;
      if (!fontScale || !Number.isFinite(next)) return;
      fontScale.setScale(next, { persist: true });
      syncScaleCard();
    });
    if (fontScaleRange) {
      const scaleTick = enhanceRangeWithDefaultTick(fontScaleRange, {
        min: 85,
        max: 140,
        step: 5,
        defaultValue: 100,
        unit: '%',
        label: '默认字号：100%，点此或双击滑块归位',
        onReset: () => {
          fontScale?.resetScale?.();
          syncScaleCard();
        },
      });
      rangeTickCleanups.push(() => scaleTick.destroy());
    }

    for (const nav of backdrop.querySelectorAll('[data-fd-tab]')) {
      nav.addEventListener('click', () => {
        const target = resolveWorkbenchTarget(nav.getAttribute('data-fd-tab'));
        activeHub = target.tab;
        if (target.subTab) activeSubTab = target.subTab;
        focusCard = null;
        render();
      });
    }
    for (const sub of backdrop.querySelectorAll('[data-fd-subtab]')) {
      sub.addEventListener('click', () => {
        const next = sub.getAttribute('data-fd-subtab');
        activeSubTab = ['studio', 'cards', 'dice'].includes(next) ? next : 'studio';
        render();
      });
    }

    // 通用分段控制器：attrName 是最简属性选择器，事件统一委托到该属性。
    const bindSegmented = (attr, onPick) => {
      for (const btn of backdrop.querySelectorAll(`[${attr}]`)) {
        btn.addEventListener('click', () => onPick(btn.getAttribute(attr)));
      }
    };

    // ---------- 折叠区 open 状态跨 render 保留 ----------
    for (const fold of backdrop.querySelectorAll('[data-fd-fold]')) {
      fold.addEventListener('toggle', () => {
        const id = fold.id;
        if (id) foldOpenState[id] = Boolean(fold.open);
      });
    }

    // ---------- 导演规则中心 ----------
    bindSegmented('data-fd-inj-mode', (value) => {
      gs.injectionMode = value === 'd0_system' ? 'd0_system' : 'user_tail';
      saveGlobalSettings(host);
      onStateChanged?.();
      render();
    });
    bindSegmented('data-fd-strength', (value) => {
      gs.directiveStrength = ['gentle', 'standard', 'strong'].includes(value) ? value : 'standard';
      saveGlobalSettings(host);
      onStateChanged?.();
      render();
    });
    bindSegmented('data-fd-swipe-policy', (value) => {
      gs.swipePolicy = ['lock', 'reroll', 'free'].includes(value) ? value : 'lock';
      saveGlobalSettings(host);
      render();
    });
    backdrop.querySelector('#fd_wb_pity')?.addEventListener('change', (e) => {
      gs.pityThreshold = Math.max(1, Number(e.target.value) || 2);
      saveGlobalSettings(host);
    });
    backdrop.querySelector('#fd_wb_cd')?.addEventListener('change', (e) => {
      gs.cooldownOnHighLevel = e.target.checked;
      saveGlobalSettings(host);
    });
    backdrop.querySelector('#fd_wb_group_first')?.addEventListener('change', (e) => {
      gs.groupFirstOnly = e.target.checked;
      saveGlobalSettings(host);
    });
    for (const btn of backdrop.querySelectorAll('[data-fd-run-tier]')) {
      btn.addEventListener('click', () => {
        const preset = RUN_TIER_PRESETS[btn.getAttribute('data-fd-run-tier')];
        if (!preset) return;
        gs.dailySelectorMode = preset.dailySelectorMode;
        gs.decision = gs.decision || {};
        gs.decision.enabled = preset.decisionEnabled;
        clearPromptSlots();
        saveGlobalSettings(host);
        onStateChanged?.();
        render();
      });
    }
    bindSegmented('data-fd-arc-valve', (value) => {
      gs.arcDailyValveMode = value === 'unrestricted' ? 'unrestricted' : 'smart';
      saveGlobalSettings(host);
      onStateChanged?.();
      render();
    });
    bindSegmented('data-fd-arc-default-pace', (value) => {
      gs.arcDefaultPace = value === 'compact' ? 'compact' : 'natural';
      saveGlobalSettings(host);
      onStateChanged?.();
      render();
    });
    backdrop.querySelector('#fd_arc_reroll_on_swipe')?.addEventListener('change', (e) => {
      gs.arcRerollOnSwipe = Boolean(e.target.checked);
      saveGlobalSettings(host);
      onStateChanged?.();
    });
    backdrop.querySelector('#fd_arc_default_remind')?.addEventListener('change', (e) => {
      gs.arcDefaultRemindInterval = normalizeArcRemindInterval(e.target.value, ARC_REMIND_INTERVAL_DEFAULT);
      saveGlobalSettings(host);
      onStateChanged?.();
      render();
    });
    backdrop.querySelector('#fd_arc_fog_of_war')?.addEventListener('change', (e) => {
      gs.arcFogOfWar = Boolean(e.target.checked);
      saveGlobalSettings(host);
      onStateChanged?.();
    });

    // ---------- 创意工坊：卡池 ----------
    const findCardById = (id) => {
      for (const m of runtimeData?.singleTurnPool?.modules || []) {
        const found = (m.cards || []).find((c) => c.id === id);
        if (found) return { ...found, moduleId: m.id, moduleName: m.name };
      }
      return (gs.customCards || []).find((c) => c.id === id) || null;
    };
    const openCardEditor = (card, { asCopy = false } = {}) => {
      editingCardId = asCopy ? null : (card?.id || null);
      newCardModule = card?.moduleId || newCardModule;
      newCardLevel = ['L1', 'L2', 'L3'].includes(card?.level) ? card.level : 'L1';
      newCardTitle = asCopy ? `${card?.title || '未命名'}（改写）` : (card?.title || '');
      newCardText = card?.text || '';
      newCardFormOpen = true;
      pendingDeleteCardId = null;
      render();
    };
    const closeCardEditor = () => {
      editingCardId = null;
      newCardTitle = '';
      newCardText = '';
      newCardFormOpen = false;
      render();
    };
    backdrop.querySelector('#fd_new_card_toggle')?.addEventListener('click', () => {
      if (newCardFormOpen) closeCardEditor();
      else {
        newCardFormOpen = true;
        editingCardId = null;
        render();
      }
    });
    backdrop.querySelector('#fd_nc_cancel')?.addEventListener('click', closeCardEditor);
    backdrop.querySelector('#fd_nc_mod')?.addEventListener('change', (e) => { newCardModule = e.target.value; });
    bindSegmented('data-fd-nc-level', (value) => {
      newCardLevel = ['L1', 'L2', 'L3'].includes(value) ? value : 'L1';
      render();
    });
    backdrop.querySelector('#fd_nc_title')?.addEventListener('input', (e) => { newCardTitle = e.target.value; });
    backdrop.querySelector('#fd_nc_text')?.addEventListener('input', (e) => { newCardText = e.target.value; });
    backdrop.querySelector('#fd_nc_add')?.addEventListener('click', () => {
      if (!newCardTitle.trim() || !newCardText.trim()) return;
      gs.customCards = gs.customCards || [];
      if (editingCardId) {
        const idx = gs.customCards.findIndex((c) => c.id === editingCardId);
        if (idx >= 0) {
          gs.customCards[idx] = {
            ...gs.customCards[idx],
            moduleId: newCardModule,
            title: newCardTitle.trim(),
            text: newCardText.trim(),
            level: newCardLevel,
          };
        }
      } else {
        gs.customCards.push({
          id: `CUSTOM_${Date.now().toString(36)}`,
          moduleId: newCardModule,
          title: newCardTitle.trim(),
          text: newCardText.trim(),
          level: newCardLevel,
          mood: '轻松',
          subtags: [],
          isCustom: true,
        });
      }
      editingCardId = null;
      newCardTitle = '';
      newCardText = '';
      newCardFormOpen = false;
      saveGlobalSettings(host);
      rebuildRuntimeData?.();
      render();
    });
    backdrop.querySelector('#fd_card_search')?.addEventListener('input', (e) => {
      if (e?.isComposing || safeTextGuard?.isEventComposing?.(e)) return;
      cardSearchQuery = e.target.value;
      debouncedCardSearch();
    });
    backdrop.querySelector('#fd_card_filter')?.addEventListener('change', (e) => {
      cardModuleFilter = e.target.value;
      cardRenderLimit = CARD_RENDER_ALL_LIMIT;
      render();
    });
    backdrop.querySelector('#fd_card_domain_filter')?.addEventListener('change', (e) => {
      cardDomainFilter = e.target.value;
      cardModuleFilter = 'ALL';
      cardRenderLimit = CARD_RENDER_ALL_LIMIT;
      render();
    });
    backdrop.querySelector('#fd_card_status')?.addEventListener('change', (e) => {
      cardStatusFilter = ['custom', 'blocked'].includes(e.target.value) ? e.target.value : 'all';
      cardRenderLimit = CARD_RENDER_ALL_LIMIT;
      render();
    });

    // 卡片列表统一事件委托：即使未来上千条也不逐个绑定监听器。
    const cardList = backdrop.querySelector('.fd-card-list-card');
    cardList?.addEventListener('click', (e) => {
      const target = e.target;
      const toggle = target.closest?.('[data-fd-card-toggle]');
      if (toggle) {
        const id = toggle.getAttribute('data-fd-card-toggle');
        if (expandedCardIds.has(id)) expandedCardIds.delete(id);
        else expandedCardIds.add(id);
        render();
        return;
      }
      const cloneBtn = target.closest?.('[data-fd-card-clone]');
      if (cloneBtn) {
        const card = findCardById(cloneBtn.getAttribute('data-fd-card-clone'));
        if (card) openCardEditor(card, { asCopy: true });
        return;
      }
      const editBtn = target.closest?.('[data-fd-card-edit]');
      if (editBtn) {
        const card = findCardById(editBtn.getAttribute('data-fd-card-edit'));
        if (card) openCardEditor(card);
        return;
      }
      const delBtn = target.closest?.('[data-fd-card-delete]');
      if (delBtn) {
        pendingDeleteCardId = delBtn.getAttribute('data-fd-card-delete');
        render();
        return;
      }
      const delConfirm = target.closest?.('[data-fd-card-delete-confirm]');
      if (delConfirm) {
        const id = delConfirm.getAttribute('data-fd-card-delete-confirm');
        gs.customCards = (gs.customCards || []).filter((c) => c.id !== id);
        if (editingCardId === id) editingCardId = null;
        pendingDeleteCardId = null;
        saveGlobalSettings(host);
        rebuildRuntimeData?.();
        render();
        return;
      }
      if (target.closest?.('[data-fd-card-delete-cancel]')) {
        pendingDeleteCardId = null;
        render();
      }
    });
    cardList?.addEventListener('change', (e) => {
      const box = e.target.closest?.('[data-fd-card-block]');
      if (!box) return;
      const id = box.getAttribute('data-fd-card-block');
      if (!Array.isArray(cs.blockedCardsChat)) cs.blockedCardsChat = [];
      if (box.checked) cs.blockedCardsChat = cs.blockedCardsChat.filter((x) => x !== id);
      else if (!cs.blockedCardsChat.includes(id)) cs.blockedCardsChat.push(id);
      saveChatState(host);
      onStateChanged?.();
      render();
    });
    for (const btn of backdrop.querySelectorAll('[data-fd-unblock-perm]')) {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-fd-unblock-perm');
        gs.blockedCardsGlobal = (gs.blockedCardsGlobal || []).filter((x) => x !== id);
        saveGlobalSettings(host);
        render();
      });
    }
    backdrop.querySelector('#fd_reset_bag')?.addEventListener('click', () => {
      cs.shuffleBags = {};
      saveChatState(host);
      onStateChanged?.();
    });

    // 超过 500 条时才启用滚动追加；没有任何「仅显示前 N 条」的不可达上限。
    const sentinel = backdrop.querySelector('#fd_card_sentinel');
    if (sentinel && typeof IntersectionObserver !== 'undefined') {
      cardSentinelObserver = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          cardRenderLimit += CARD_RENDER_CHUNK;
          render();
        }
      }, { root: backdrop.querySelector('.fd-modal-pane'), rootMargin: '160px 0px' });
      cardSentinelObserver.observe(sentinel);
    }

    // ---------- 创意工坊：命运刻度 ----------
    backdrop.querySelector('#fd_dice_anom')?.addEventListener('change', (e) => {
      gs.diceDoubleAnomaly = e.target.checked;
      saveGlobalSettings(host);
    });

    const getDiceScaleList = () => listDiceScales(gs, runtimeData);
    const getActiveDiceScale = () => {
      const scales = getDiceScaleList();
      return scales.find((scale) => scale.id === activeDialId) || scales[0] || null;
    };
    const persistDiceScale = (scale) => {
      if (!scale) return;
      gs.customDiceScales = gs.customDiceScales || {};
      gs.customDiceScales[scale.id] = {
        ...scale,
        id: scale.id,
        isCustom: true,
        tiers: (scale.tiers || []).map((tier) => ({ ...tier })),
      };
      saveGlobalSettings(host);
    };
    const mutateDiceScale = (mutator) => {
      const scale = getActiveDiceScale();
      if (!scale) return;
      const next = { ...scale, tiers: (scale.tiers || []).map((tier) => ({ ...tier })) };
      mutator(next);
      persistDiceScale(next);
      diceTestPreview = '';
      render();
    };

    backdrop.querySelector('#fd_dice_scale_pick')?.addEventListener('change', (e) => {
      activeDialId = e.target.value;
      diceTestPreview = '';
      render();
    });
    backdrop.querySelector('#fd_dice_default_scale')?.addEventListener('change', (e) => {
      gs.dice = gs.dice || {};
      gs.dice.defaultScaleId = e.target.value;
      gs.dice.followFlavor = false;
      saveGlobalSettings(host);
      onStateChanged?.();
      render();
    });
    backdrop.querySelector('#fd_dice_follow_flavor')?.addEventListener('change', (e) => {
      gs.dice = gs.dice || {};
      gs.dice.followFlavor = e.target.checked;
      saveGlobalSettings(host);
      onStateChanged?.();
      render();
    });
    backdrop.querySelector('#fd_dice_stealth')?.addEventListener('change', (e) => {
      gs.dice = gs.dice || {};
      gs.dice.visibilityMode = e.target.checked ? 'stealth' : 'visible';
      saveGlobalSettings(host);
      onStateChanged?.();
      render();
    });
    backdrop.querySelector('#fd_dice_set_default')?.addEventListener('click', async () => {
      gs.dice = gs.dice || {};
      gs.dice.defaultScaleId = activeDialId;
      gs.dice.followFlavor = false;
      onStateChanged?.();
      const saved = await persistGlobalSettings();
      if (saved.ok) {
        dataNotice = { type: 'ok', msg: `已设「${getActiveDiceScale()?.name || activeDialId}」为默认刻度。` };
      }
      render();
    });
    backdrop.querySelector('#fd_dice_scale_new')?.addEventListener('click', () => {
      const id = `custom_${Date.now().toString(36)}`;
      const scale = newCustomDiceScale(id, `自定义刻度${Object.keys(gs.customDiceScales || {}).length + 1}`);
      gs.customDiceScales = gs.customDiceScales || {};
      gs.customDiceScales[id] = scale;
      activeDialId = id;
      diceTestPreview = '';
      saveGlobalSettings(host);
      render();
    });
    backdrop.querySelector('#fd_dice_scale_copy')?.addEventListener('click', () => {
      const current = getActiveDiceScale();
      if (!current) return;
      const id = `custom_${Date.now().toString(36)}`;
      const copy = cloneDiceScale(current, id, `${current.name}副本`);
      gs.customDiceScales = gs.customDiceScales || {};
      gs.customDiceScales[id] = copy;
      activeDialId = id;
      diceTestPreview = '';
      saveGlobalSettings(host);
      render();
    });
    backdrop.querySelector('#fd_dice_scale_delete')?.addEventListener('click', () => {
      if (!String(activeDialId).startsWith('custom_')) return;
      gs.customDiceScales = gs.customDiceScales || {};
      delete gs.customDiceScales[activeDialId];
      activeDialId = getDiceScaleList()[0]?.id || 'daily';
      saveGlobalSettings(host);
      render();
    });
    backdrop.querySelector('#fd_dice_scale_restore')?.addEventListener('click', () => {
      gs.customDiceScales = gs.customDiceScales || {};
      delete gs.customDiceScales[activeDialId];
      saveGlobalSettings(host);
      render();
    });
    backdrop.querySelector('#fd_dice_scale_name')?.addEventListener('change', (e) => {
      const scale = getActiveDiceScale();
      if (!scale) return;
      scale.name = e.target.value.trim().slice(0, 20) || '未命名刻度';
      persistDiceScale(scale);
      render();
    });
    backdrop.querySelector('#fd_dice_auto_align')?.addEventListener('click', () => {
      const scale = getActiveDiceScale();
      if (!scale) return;
      persistDiceScale(autoAlignDiceScale(scale));
      diceTestPreview = '';
      render();
    });
    backdrop.querySelector('#fd_dice_test_roll')?.addEventListener('click', () => {
      const scale = getActiveDiceScale();
      if (!scale) return;
      const result = rollWithScale(scale, { mode: 'normal', modifier: 0, intent: '' }, gs, Math.random, runtimeData);
      diceTestPreview = `🎲 试掷 ${result.roll}/100 · ${result.tierLabel}｜将注入：${result.directive}${result.anomaly ? `（异变：${result.anomaly}）` : ''}`;
      render();
    });
    backdrop.querySelector('#fd_dice_tier_add')?.addEventListener('click', () => {
      mutateDiceScale((scale) => {
        if (scale.tiers.length >= 12) return;
        const lastMax = Number(scale.tiers[scale.tiers.length - 1]?.max) || 100;
        scale.tiers.push({
          min: Math.min(100, lastMax + 1),
          max: 100,
          tier: `custom_${scale.tiers.length + 1}`,
          label: '新档位',
          color: DICE_TIER_COLORS[scale.tiers.length % DICE_TIER_COLORS.length],
          cue: '命中该档位后的命运走向。',
        });
      });
    });
    for (const inp of backdrop.querySelectorAll('[data-fd-tier-min]')) {
      inp.addEventListener('change', () => {
        const idx = Number(inp.getAttribute('data-fd-tier-min'));
        mutateDiceScale((scale) => {
          if (scale.tiers[idx]) scale.tiers[idx].min = Math.max(1, Math.min(100, Number(inp.value) || 1));
        });
      });
    }
    for (const inp of backdrop.querySelectorAll('[data-fd-tier-max]')) {
      inp.addEventListener('change', () => {
        const idx = Number(inp.getAttribute('data-fd-tier-max'));
        mutateDiceScale((scale) => {
          if (scale.tiers[idx]) scale.tiers[idx].max = Math.max(1, Math.min(100, Number(inp.value) || 100));
        });
      });
    }
    for (const inp of backdrop.querySelectorAll('[data-fd-tier-label]')) {
      inp.addEventListener('change', () => {
        const idx = Number(inp.getAttribute('data-fd-tier-label'));
        mutateDiceScale((scale) => {
          if (scale.tiers[idx]) scale.tiers[idx].label = inp.value.trim().slice(0, 20) || '未命名';
        });
      });
    }
    for (const inp of backdrop.querySelectorAll('[data-fd-tier-cue]')) {
      inp.addEventListener('change', () => {
        const idx = Number(inp.getAttribute('data-fd-tier-cue'));
        mutateDiceScale((scale) => {
          if (scale.tiers[idx]) scale.tiers[idx].cue = inp.value.trim();
        });
      });
    }
    for (const dot of backdrop.querySelectorAll('[data-fd-tier-color]')) {
      dot.addEventListener('click', () => {
        const idx = Number(dot.getAttribute('data-fd-tier-index'));
        const color = dot.getAttribute('data-fd-tier-color');
        mutateDiceScale((scale) => {
          if (scale.tiers[idx]) scale.tiers[idx].color = color;
        });
      });
    }
    for (const btn of backdrop.querySelectorAll('[data-fd-tier-up]')) {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-fd-tier-up'));
        mutateDiceScale((scale) => {
          if (idx > 0 && scale.tiers[idx]) {
            [scale.tiers[idx - 1], scale.tiers[idx]] = [scale.tiers[idx], scale.tiers[idx - 1]];
          }
        });
      });
    }
    for (const btn of backdrop.querySelectorAll('[data-fd-tier-down]')) {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-fd-tier-down'));
        mutateDiceScale((scale) => {
          if (idx < scale.tiers.length - 1) {
            [scale.tiers[idx + 1], scale.tiers[idx]] = [scale.tiers[idx], scale.tiers[idx + 1]];
          }
        });
      });
    }
    for (const btn of backdrop.querySelectorAll('[data-fd-tier-del]')) {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-fd-tier-del'));
        mutateDiceScale((scale) => {
          if (scale.tiers.length > 2) scale.tiers.splice(idx, 1);
        });
      });
    }

    // ---------- 模型通道：编剧 ----------
    bindSegmented('data-fd-writer-mode', (value) => {
      gs.writerApi = gs.writerApi || {};
      gs.writerApi.mode = ['auto', 'openai', 'gemini', 'st_profile', 'mechanical'].includes(value) ? value : 'auto';
      resetModelFetchState('writer');
      saveGlobalSettings(host);
      render();
    });
    backdrop.querySelector('#fd_enable_writer')?.addEventListener('click', () => {
      gs.writerApi = gs.writerApi || {};
      gs.writerApi.mode = 'auto';
      saveGlobalSettings(host);
      render();
    });
    backdrop.querySelector('#fd_api_timeout')?.addEventListener('change', (e) => {
      const n = Number(e.target.value);
      gs.writerApi.timeoutMs = Number.isFinite(n) ? Math.max(0, Math.min(600000, n)) : 90000;
      saveGlobalSettings(host);
    });
    backdrop.querySelector('#fd_architect_max_tokens')?.addEventListener('change', (e) => {
      const n = Number(e.target.value);
      gs.architect = gs.architect || {};
      gs.architect.maxTokens = Number.isFinite(n) ? Math.max(0, Math.min(65536, Math.floor(n))) : 0;
      saveGlobalSettings(host);
    });
    backdrop.querySelector('#fd_api_profile')?.addEventListener('change', (e) => {
      gs.writerApi.profileId = e.target.value;
      saveGlobalSettings(host);
    });
    backdrop.querySelector('#fd_api_url')?.addEventListener('input', (e) => {
      gs.writerApi.endpoint = e.target.value;
      // 端点变了：旧端点的临时模型列表立即作废（已保存的模型名不动）。
      resetModelFetchState('writer');
      saveGlobalSettings(host);
    });
    backdrop.querySelector('#fd_api_model')?.addEventListener('input', (e) => {
      gs.writerApi.model = e.target.value;
      saveGlobalSettings(host);
    });
    backdrop.querySelector('#fd_api_key')?.addEventListener('input', (e) => {
      gs.writerApi.apiKey = e.target.value;
      saveGlobalSettings(host);
    });
    backdrop.querySelector('#fd_api_headers')?.addEventListener('input', (e) => {
      gs.writerApi.customHeaders = e.target.value;
      saveGlobalSettings(host);
    });
    bindSegmented('data-fd-cors-proxy', (value) => {
      gs.writerApi.corsProxy = ['auto', 'always', 'never'].includes(value) ? value : 'auto';
      saveGlobalSettings(host);
      render();
    });
    backdrop.querySelector('#fd_test_writer_api')?.addEventListener('click', (e) => lockClick(e.currentTarget, async () => {
      if (writerTestInFlight) return;
      writerTestInFlight = true;
      try {
        const api = gs.writerApi || {};
        if (api.mode === 'mechanical') {
          apiTestStatus = '当前为纯机械组装模式，无需外部 API。';
          render();
          return;
        }
        apiTestStatus = '正在发送测试请求...';
        render();
        try {
          const res = await testWriterConnection(gs, host);
          const parts = [`${res.durationMs}ms`];
          if (res.viaProxy) parts.push('经酒馆 /proxy/ 转发');
          if (res.headerCount) parts.push(`含 ${res.headerCount} 项自定义标头`);
          apiTestStatus = `✅ 连通成功（${parts.join(' · ')}）`;
        } catch (err) {
          reportError('workbench.testWriterConnection', err);
          const msg = err?.code === 'NO_API'
            ? '请先填写 Base URL 与 Model 名称（或选择 Connection Profile）'
            : err?.name === 'AbortError' || String(err?.message).includes('timeout')
              ? '请求超时'
              : (err?.message || String(err));
          apiTestStatus = `❌ 失败：${msg}`;
        }
        render();
      } finally {
        writerTestInFlight = false;
      }
    }));

    // ---------- 模型通道：决策 ----------
    const saveDecisionField = (key, value) => {
      gs.decision = gs.decision || {};
      gs.decision[key] = value;
      saveGlobalSettings(host);
      onStateChanged?.();
    };
    const currentProviderId = () => getDecisionProvider(gs.decision?.providerId).id;
    const providerMap = (key) => {
      gs.decision = gs.decision || {};
      if (!gs.decision[key] || typeof gs.decision[key] !== 'object' || Array.isArray(gs.decision[key])) gs.decision[key] = {};
      return gs.decision[key];
    };
    // 把当前渠道的 Key / 模型 / 端点同步回旧字段，保证 scoreCandidates 旧链路继续可用。
    // Key 一律取当前 providerId + 生效端点 origin 的绑定值；换端点后旧 Key 不会迁移。
    const syncLegacyDecisionFields = () => {
      const dcfg = getDecisionConfig(gs);
      const pid = currentProviderId();
      const provider = getDecisionProvider(pid);
      const endpoint = resolveDecisionEndpoint({ ...dcfg, providerId: pid });
      dcfg.baseUrl = endpoint;
      dcfg.apiKey = resolveProviderKey(dcfg, pid);
      dcfg.model = String(providerMap('modelsByProvider')[pid] || provider.defaultModel || '');
      dcfg.detectedProtocol = null;
      dcfg.detectedProtocolBaseUrl = '';
    };

    // ---------- 双通道「拉取模型」：编剧 + 决策共用一套交互 ----------
    const runModelFetch = async (kind) => {
      const state = modelStateOf(kind);
      if (state.loading) return;
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      if (kind === 'writer') writerModelAbort = controller;
      else decisionModelAbort = controller;
      state.loading = true;
      state.status = '⏳ 正在拉取模型列表…';
      state.tone = 'muted';
      render();
      try {
        let res;
        if (kind === 'writer') {
          const api = gs.writerApi || {};
          res = await fetchModelList({
            rawUrl: api.endpoint,
            protocolHint: api.mode === 'gemini' ? 'gemini' : 'openai',
            apiKey: api.apiKey,
            kind: 'writer',
            host,
            corsProxyMode: api.corsProxy || 'auto',
            signal: controller?.signal,
          });
        } else {
          const dcfg = getDecisionConfig(gs);
          const pid = currentProviderId();
          const provider = getDecisionProvider(pid);
          const endpoint = resolveDecisionEndpoint({ ...dcfg, providerId: pid });
          res = await fetchModelList({
            rawUrl: provider.modelsEndpoint || endpoint,
            protocolHint: provider.protocol === 'gemini_decisions' ? 'gemini_decisions' : pid === 'ollama' ? 'ollama' : 'openai',
            apiKey: resolveProviderKey(dcfg, pid),
            providerId: pid,
            kind: 'decision',
            preferredModels: provider.models || [],
            host,
            signal: controller?.signal,
          });
        }
        state.models = res.models;
        state.open = true;
        state.status = `✅ 已拉取 ${res.models.length} 个模型，点击下方选择或输入关键词过滤`;
        state.tone = 'ok';
      } catch (err) {
        if (err?.code === 'ABORTED') {
          state.status = '';
        } else {
          state.status = `${err?.tone === 'muted' ? 'ℹ️' : '❌'} ${err?.message || err}`;
          state.tone = err?.tone || 'err';
        }
      } finally {
        state.loading = false;
        if (kind === 'writer') writerModelAbort = null;
        else decisionModelAbort = null;
        render();
      }
    };

    backdrop.querySelector('#fd_writer_model_fetch')?.addEventListener('click', (e) => lockClick(e.currentTarget, () => runModelFetch('writer')));
    backdrop.querySelector('#fd_decision_model_fetch')?.addEventListener('click', (e) => lockClick(e.currentTarget, () => runModelFetch('decision')));

    for (const kind of ['writer', 'decision']) {
      backdrop.querySelector(`#fd_${kind}_model_search`)?.addEventListener('input', (e) => {
        if (e?.isComposing || safeTextGuard?.isEventComposing?.(e)) return;
        const state = modelStateOf(kind);
        state.filter = e.target.value;
        debouncedModelSearch();
      });
      backdrop.querySelector(`#fd_${kind}_model_collapse`)?.addEventListener('click', () => {
        modelStateOf(kind).open = false;
        render();
      });
      backdrop.querySelector(`#fd_${kind}_model_reopen`)?.addEventListener('click', () => {
        modelStateOf(kind).open = true;
        render();
      });
      for (const item of backdrop.querySelectorAll(`[data-fd-model-pick="${kind}"]`)) {
        item.addEventListener('click', () => {
          const id = item.getAttribute('data-fd-model-id') || '';
          if (!id) return;
          const state = modelStateOf(kind);
          if (kind === 'writer') {
            gs.writerApi.model = id;
          } else {
            providerMap('modelsByProvider')[currentProviderId()] = id;
            gs.decision.model = id;
            clearDecisionFailureCooldown();
            onStateChanged?.();
          }
          state.open = false;
          state.status = `已选择 ${id}`;
          state.tone = 'ok';
          saveGlobalSettings(host);
          render();
        });
      }
    }

    backdrop.querySelector('#fd_enable_decision')?.addEventListener('click', () => {
      gs.decision = gs.decision || {};
      gs.decision.enabled = true;
      clearDecisionFailureCooldown();
      syncLegacyDecisionFields();
      clearPromptSlots();
      saveGlobalSettings(host);
      onStateChanged?.();
      render();
    });
    backdrop.querySelector('#fd_decision_enabled')?.addEventListener('change', (e) => {
      gs.decision = gs.decision || {};
      gs.decision.enabled = e.target.checked;
      if (e.target.checked) syncLegacyDecisionFields();
      clearDecisionFailureCooldown();
      clearPromptSlots();
      saveGlobalSettings(host);
      onStateChanged?.();
      render();
    });
    backdrop.querySelector('#fd_decision_provider')?.addEventListener('change', (e) => {
      const pid = getDecisionProvider(e.target.value).id;
      const provider = getDecisionProvider(pid);
      gs.decision.providerId = pid;
      gs.decision.minIntervalMs = provider.defaultMinIntervalMs;
      // 换渠道：上一渠道的临时拉取结果与缓存全部作废（已保存模型名不动）。
      resetModelFetchState('decision');
      clearDecisionFailureCooldown();
      syncLegacyDecisionFields();
      saveGlobalSettings(host);
      onStateChanged?.();
      render();
    });
    backdrop.querySelector('#fd_decision_key')?.addEventListener('input', (e) => {
      const value = e.target.value;
      const pid = currentProviderId();
      const dcfg = getDecisionConfig(gs);
      const endpoint = resolveDecisionEndpoint({ ...dcfg, providerId: pid });
      const bindingId = makeDecisionKeyId(pid, endpoint);
      const keyMap = providerMap('apiKeysByProvider');
      // 绑定 ID 是运行时唯一来源；plain 键仅作旧字段镜像（同 origin 时跟随当前绑定）。
      keyMap[pid] = value;
      if (bindingId) keyMap[bindingId] = value;
      gs.decision.apiKey = bindingId ? value : '';
      clearDecisionFailureCooldown(pid);
      syncLegacyDecisionFields();
      saveGlobalSettings(host);
      updateDecisionStatusPill();
    });
    backdrop.querySelector('#fd_decision_key_toggle')?.addEventListener('click', () => {
      const input = backdrop.querySelector('#fd_decision_key');
      if (!input) return;
      input.setAttribute('type', input.getAttribute('type') === 'password' ? 'text' : 'password');
    });
    backdrop.querySelector('#fd_decision_model')?.addEventListener('input', (e) => {
      const value = e.target.value.trim();
      providerMap('modelsByProvider')[currentProviderId()] = value;
      gs.decision.model = value;
      clearDecisionFailureCooldown();
      saveGlobalSettings(host);
    });
    backdrop.querySelector('#fd_decision_endpoint')?.addEventListener('input', (e) => {
      const pid = currentProviderId();
      const value = e.target.value.trim();
      providerMap('customEndpointsByProvider')[pid] = value;
      gs.decision.baseUrl = (value || getDecisionProvider(pid).endpoint || '').replace(/\/+$/, '');
      gs.decision.detectedProtocol = null;
      gs.decision.detectedProtocolBaseUrl = '';
      resetModelFetchState('decision');
      clearDecisionFailureCooldown(pid);
      saveGlobalSettings(host);
    });
    backdrop.querySelector('#fd_decision_custom_protocol')?.addEventListener('change', (e) => {
      saveDecisionField('customProtocol', e.target.value);
      clearDecisionFailureCooldown();
    });
    backdrop.querySelector('#fd_decision_batch')?.addEventListener('change', (e) => saveDecisionField('batchSize', Number(e.target.value) || 50));
    backdrop.querySelector('#fd_decision_conc')?.addEventListener('change', (e) => saveDecisionField('concurrency', Number(e.target.value) || 2));
    backdrop.querySelector('#fd_decision_timeout')?.addEventListener('change', (e) => saveDecisionField('timeoutMs', Number(e.target.value) || 4500));
    backdrop.querySelector('#fd_decision_arc_timeout')?.addEventListener('change', (e) => saveDecisionField('arcTimeoutMs', Number(e.target.value) || 12000));
    bindSegmented('data-fd-decision-heat', (value) => {
      saveDecisionField('highHeatPolicy', value === 'always_api' ? 'always_api' : 'fallback_local');
      render();
    });
    backdrop.querySelector('#fd_decision_temp')?.addEventListener('change', (e) => saveDecisionField('temperature', Number(e.target.value) || 0.85));
    backdrop.querySelector('#fd_decision_silence')?.addEventListener('change', (e) => saveDecisionField('smartSilence', e.target.checked));
    backdrop.querySelector('#fd_decision_controls_trigger')?.addEventListener('change', (e) => {
      gs.decisionControlsTrigger = Boolean(e.target.checked);
      saveGlobalSettings(host);
    });
    bindSegmented('data-fd-daily-selector', (value) => {
      gs.dailySelectorMode = value === 'decision' ? 'decision' : 'random';
      saveGlobalSettings(host);
      onStateChanged?.();
      render();
    });
    backdrop.querySelector('#fd_decision_test')?.addEventListener('click', (e) => lockClick(e.currentTarget, async () => {
      if (decisionTestInFlight) return;
      decisionTestInFlight = true;
      try {
        const dcfg = getDecisionConfig(gs);
        const pid = currentProviderId();
        const provider = getDecisionProvider(pid);
        const providerConfig = {
          providerId: pid,
          apiKey: resolveProviderKey(dcfg, pid),
          model: String(providerMap('modelsByProvider')[pid] || provider.defaultModel || ''),
          endpoint: resolveDecisionEndpoint({ ...dcfg, providerId: pid }),
          customProtocol: gs.decision.customProtocol || 'auto',
          minIntervalMs: Number(gs.decision.minIntervalMs) || 0,
        };
        decisionTestStatus = '⏳ 正在发送 1 题 noul 探针...';
        render();
        try {
          const res = await callDecisionModel({
            providerConfig,
            state: '连通性测试：这是一个极简探针请求，只需回答一个问题。',
            questions: { probe: { type: 'noul', instructions: '判断「1 + 1 等于 2」是否成立，并给出 0~1 的置信概率。' } },
            timeoutMs: Number(gs.decision.timeoutMs) || 4500,
          });
          const noul = res.answers?.probe?.noul;
          clearDecisionFailureCooldown();
          decisionTestStatus = `✅ 连接成功 · 通道 ${res.protocol} · 延迟 ${res.latencyMs}ms · 实际返回模型 ${res.model}${Number.isFinite(noul) ? ` · 置信度 ${noul.toFixed(3)}` : ''}`;
        } catch (err) {
          reportError('workbench.testDecisionProvider', err);
          decisionTestStatus = `❌ ${err?.message || err}`;
        }
        render();
      } finally {
        decisionTestInFlight = false;
      }
    }));

    // ---------- 调试与备份 ----------
    backdrop.querySelector('#fd_wb_dryrun')?.addEventListener('click', (e) => lockClick(e.currentTarget, async () => {
      if (dryRunInFlight) return;
      dryRunInFlight = true;
      try {
        try {
          dryRunResults = await lifecycle.dryRunPreview(3);
        } catch (err) {
          reportError('workbench.dryRun', err);
          dryRunResults = [];
          diagNotice = { type: 'err', msg: `模拟试抽失败：${err?.message || err}` };
        }
        render();
      } finally {
        dryRunInFlight = false;
      }
    }));
    backdrop.querySelector('#fd_import_area')?.addEventListener('input', (e) => {
      importText = e.target.value;
    });
    backdrop.querySelector('#fd_exp_config')?.addEventListener('click', () => {
      importText = JSON.stringify(exportEngineConfig(gs), null, 2);
      dataNotice = { type: 'ok', msg: `已生成引擎配置 JSON（默认文件名 ${buildExportFilename('config')}）到下方文本框，请复制保存。` };
      render();
    });
    backdrop.querySelector('#fd_exp_pack')?.addEventListener('click', () => {
      importText = JSON.stringify(exportCustomPack(gs), null, 2);
      dataNotice = { type: 'ok', msg: `已生成自定义卡包 JSON（默认文件名 ${buildExportFilename('pack')}）到下方文本框，请复制保存。` };
      render();
    });
    backdrop.querySelector('#fd_dl_config')?.addEventListener('click', () => {
      const filename = buildExportFilename('config');
      if (downloadTextFile(filename, JSON.stringify(exportEngineConfig(gs), null, 2))) {
        dataNotice = { type: 'ok', msg: `已下载配置备份：${filename}` };
      } else {
        dataNotice = { type: 'err', msg: '当前环境不支持文件下载，请用左侧「导出引擎配置 JSON」后手动复制。' };
      }
      render();
    });
    backdrop.querySelector('#fd_dl_pack')?.addEventListener('click', () => {
      const filename = buildExportFilename('pack');
      if (downloadTextFile(filename, JSON.stringify(exportCustomPack(gs), null, 2))) {
        dataNotice = { type: 'ok', msg: `已下载自定义卡包：${filename}` };
      } else {
        dataNotice = { type: 'err', msg: '当前环境不支持文件下载，请用左侧「导出自定义卡包 JSON」后手动复制。' };
      }
      render();
    });
    const applyImportedConfig = async (merged, warnings = []) => {
      if (host?.extensionSettings) host.extensionSettings[EXT_KEY] = merged;
      Object.assign(gs, merged);
      applyTheme(gs.theme);
      onStateChanged?.();
      pendingImport = null;
      const saved = await persistGlobalSettings();
      if (!saved.ok) {
        render();
        return;
      }
      const notes = (Array.isArray(warnings) ? warnings : []).filter((w) => typeof w === 'string' && w);
      dataNotice = {
        type: 'ok',
        msg: `引擎配置导入成功并已保存。${notes.length ? ` ${notes.join('；')}` : ''}`,
      };
      render();
    };
    backdrop.querySelector('#fd_imp_config')?.addEventListener('click', async () => {
      const res = validateAndImportConfig(importText, gs);
      if (!res.ok || !res.merged) {
        pendingImport = null;
        dataNotice = { type: 'err', msg: `第 ${res.line || 1} 行错误：${res.error}` };
        render();
        return;
      }
      // 外部接口地址变更必须二次确认，避免一键覆盖已调通的端点。
      const changes = detectExternalEndpointChanges(res.merged, gs);
      if (changes.length > 0) {
        pendingImport = { merged: res.merged, changes, rawText: importText, warnings: res.warnings || [] };
        dataNotice = { type: 'err', msg: '检测到外部接口地址将被覆盖，请在下方二次确认。' };
        render();
        return;
      }
      await applyImportedConfig(res.merged, res.warnings || []);
    });
    backdrop.querySelector('#fd_imp_config_confirm')?.addEventListener('click', async () => {
      if (!pendingImport) return;
      if (pendingImport.rawText !== importText) {
        pendingImport = null;
        dataNotice = { type: 'err', msg: '导入文本已改动，请重新点击「校验并导入配置」。' };
        render();
        return;
      }
      const { merged, warnings } = pendingImport;
      await applyImportedConfig(merged, warnings || []);
    });
    backdrop.querySelector('#fd_imp_config_cancel')?.addEventListener('click', () => {
      pendingImport = null;
      dataNotice = { type: 'ok', msg: '已取消导入，未写入任何配置。' };
      render();
    });
    backdrop.querySelector('#fd_imp_pack')?.addEventListener('click', async () => {
      const res = validateAndImportPack(importText, gs);
      if (res.ok) {
        gs.customCards = res.customCards;
        gs.customDiceScales = res.customDiceScales;
        rebuildRuntimeData?.();
        onStateChanged?.();
        const saved = await persistGlobalSettings();
        if (saved.ok) {
          const skipped = Number(res.skippedCards) || 0;
          dataNotice = {
            type: 'ok',
            msg: `自定义卡包导入成功（${res.customCards.length} 张卡片${skipped > 0 ? `，已过滤 ${skipped} 张空文本卡` : ''}）。`,
          };
        }
      } else {
        dataNotice = { type: 'err', msg: `第 ${res.line || 1} 行错误：${res.error}` };
      }
      render();
    });
    backdrop.querySelector('#fd_diag_copy')?.addEventListener('click', (e) => {
      const btn = e.currentTarget;
      const task = withButtonLock(btn, async () => {
        const entries = getDiagnostics();
        const report = buildDiagnosticsReport(entries, {
          version: EXTENSION_VERSION,
          timestamp: new Date().toISOString(),
          theme: gs.theme || 'native',
          userAgent: globalThis.navigator?.userAgent || '',
        });
        const copied = await copyTextToClipboard(report);
        diagNotice = copied
          ? { type: 'ok', msg: `已复制脱敏排障报告（${entries.length} 条日志，默认文件名 ${buildExportFilename('diagnostics')}）。` }
          : { type: 'err', msg: '复制失败：当前环境不支持剪贴板，请手动展开日志复制。' };
        render();
      });
      task.catch((err) => reportError('workbench.copyDiagnostics', err));
    });
    backdrop.querySelector('#fd_diag_download')?.addEventListener('click', () => {
      const entries = getDiagnostics();
      const report = buildDiagnosticsReport(entries, {
        version: EXTENSION_VERSION,
        timestamp: new Date().toISOString(),
        theme: gs.theme || 'native',
        userAgent: globalThis.navigator?.userAgent || '',
      });
      const filename = buildExportFilename('diagnostics');
      diagNotice = downloadTextFile(filename, report, 'text/plain;charset=utf-8')
        ? { type: 'ok', msg: `已下载脱敏排障报告：${filename}` }
        : { type: 'err', msg: '当前环境不支持文件下载，请用「一键复制脱敏排障报告」。' };
      render();
    });
    backdrop.querySelector('#fd_diag_clear')?.addEventListener('click', () => {
      clearDiagnostics();
      diagNotice = { type: 'ok', msg: '诊断日志已清空。' };
      render();
    });

    // ---------- 重置与恢复（危险操作，二次确认） ----------
    backdrop.querySelector('#fd_clear_history')?.addEventListener('click', async () => {
      cs.history = [];
      const saved = await saveChatState(host);
      onStateChanged?.();
      dataNotice = saved?.ok === false
        ? { type: 'err', msg: `注入记录已清空，但保存失败：${saved?.error || '未知错误'}。仅当前会话有效。` }
        : { type: 'ok', msg: '本档注入记录已清空（不影响卡片与设置）。' };
      render();
    });
    backdrop.querySelector('#fd_reset_settings')?.addEventListener('click', () => {
      pendingReset = 'soft';
      render();
    });
    backdrop.querySelector('#fd_reset_hard')?.addEventListener('click', () => {
      pendingReset = 'hard';
      render();
    });
    backdrop.querySelector('#fd_reset_cancel')?.addEventListener('click', () => {
      pendingReset = null;
      render();
    });
    backdrop.querySelector('#fd_reset_confirm')?.addEventListener('click', async () => {
      const mode = pendingReset;
      const defaults = createDefaultGlobalSettings();
      // 软恢复：保留 API Key、模型通道配置与用户自定义内容，其余回到默认。
      const preserved = mode === 'soft'
        ? {
          writerApi: JSON.parse(JSON.stringify(gs.writerApi || {})),
          decision: JSON.parse(JSON.stringify(gs.decision || {})),
          customCards: JSON.parse(JSON.stringify(gs.customCards || [])),
          customDiceScales: JSON.parse(JSON.stringify(gs.customDiceScales || {})),
        }
        : {};
      for (const key of Object.keys(gs)) delete gs[key];
      Object.assign(gs, defaults, preserved);
      pendingReset = null;
      clearDecisionFailureCooldown();
      rebuildRuntimeData?.();
      applyTheme(gs.theme);
      onStateChanged?.();
      const saved = await persistGlobalSettings();
      if (saved.ok) {
        dataNotice = {
          type: 'ok',
          msg: mode === 'hard' ? '已彻底清空并恢复默认（含密钥与自定义内容）。' : '已恢复默认设置（API Key 与自定义内容已保留）。',
        };
      }
      render();
    });

    // ---------- 导演规则中心：外观 ----------
    bindSegmented('data-fd-display-mode', (value) => {
      if (onSetDisplayMode) {
        onSetDisplayMode(['floor', 'floating', 'wand_only'].includes(value) ? value : 'floor');
        render();
        return;
      }
      gs.uiDisplayMode = ['floor', 'floating', 'wand_only'].includes(value) ? value : 'floor';
      enforceUiDisplayInvariants(gs);
      saveGlobalSettings(host);
      onStateChanged?.();
      render();
    });
    bindSegmented('data-fd-floor-capsule', (value) => {
      gs.floorCapsulePosition = FLOOR_CAPSULE_POSITIONS.includes(value) ? value : 'name_row';
      saveGlobalSettings(host);
      onStateChanged?.();
      render();
    });
    bindSegmented('data-fd-floating-bar-mode', (value) => {
      const nextMode = FLOATING_BAR_MODES.includes(value) ? value : 'floating';
      gs.floatingBarMode = nextMode;
      if (nextMode === 'docked_input' && gs.uiDisplayMode !== 'floating') {
        gs.uiDisplayMode = 'floating';
        enforceUiDisplayInvariants(gs);
      }
      saveGlobalSettings(host);
      onStateChanged?.();
      render();
    });
    backdrop.querySelector('#fd_reset_floating_bar_pos')?.addEventListener('click', () => {
      const defaults = createDefaultGlobalSettings();
      gs.floatingBarPos = null;
      gs.floatingPos = defaults.floatingPos;
      saveGlobalSettings(host);
      onStateChanged?.();
      render();
    });
    backdrop.querySelector('#fd_show_wand_entry')?.addEventListener('change', (e) => {
      gs.showWandEntry = Boolean(e.target.checked);
      enforceUiDisplayInvariants(gs);
      saveGlobalSettings(host);
      onStateChanged?.();
      render();
    });
    for (const btn of backdrop.querySelectorAll('[data-fd-theme-pick]')) {
      btn.addEventListener('click', () => {
        gs.theme = applyTheme(btn.getAttribute('data-fd-theme-pick'));
        saveGlobalSettings(host);
        onStateChanged?.();
        render();
      });
    }
    bindSegmented('data-fd-l2-pos', (value) => {
      gs.l2Position = L2_POSITIONS.some((p) => p.id === value) ? value : 'header';
      saveGlobalSettings(host);
      onStateChanged?.();
      render();
    });
    backdrop.querySelector('#fd_show_topbar')?.addEventListener('change', (e) => {
      gs.showInputTopbar = e.target.checked;
      saveGlobalSettings(host);
      onStateChanged?.();
    });
    backdrop.querySelector('#fd_allow_impersonation')?.addEventListener('change', (e) => {
      gs.allowPlayerImpersonation = e.target.checked;
      saveGlobalSettings(host);
      onStateChanged?.();
    });
    // ---------- 日常 7 项独立概率：拖动零重绘 / 零落盘，只有 change / blur / Enter 提交 ----------
    {
      const commit = (key, value) => {
        if (key === 'vectors') gs.dailyVectorChance = value;
        else gs.dailyModuleRates = { ...resolveDailyModuleRates(gs), [key]: value / 100 };
        saveGlobalSettings(host);
      };
      for (const range of backdrop.querySelectorAll('[data-fd-funnel-range]')) {
        const key = range.getAttribute('data-fd-funnel-range');
        const num = backdrop.querySelector(`[data-fd-funnel-num="${key}"]`);
        range.addEventListener('input', () => {
          if (num) num.value = range.value;
          range.style.setProperty('--fd-fill', `${range.value}%`);
          range.closest?.('.fw-range-wrap')?.style?.setProperty?.('--fd-fill', `${range.value}%`);
        });
        range.addEventListener('change', () => commit(key, clampInt(range.value, 0, 100, 0)));
        const defaultTrackPct = key === 'vectors'
          ? 50
          : Math.round((Number(DAILY_TRACKS.find((t) => t.key === key)?.rate) || 0) * 100);
        const tickCtrl = enhanceRangeWithDefaultTick(range, {
          min: 0,
          max: 100,
          step: 1,
          defaultValue: defaultTrackPct,
          unit: '%',
          onReset: (val) => {
            if (num) num.value = String(val);
            range.style.setProperty('--fd-fill', `${val}%`);
            range.closest?.('.fw-range-wrap')?.style?.setProperty?.('--fd-fill', `${val}%`);
            commit(key, val);
          },
        });
        rangeTickCleanups.push(() => tickCtrl.destroy());
      }
      for (const num of backdrop.querySelectorAll('[data-fd-funnel-num]')) {
        const key = num.getAttribute('data-fd-funnel-num');
        const range = backdrop.querySelector(`[data-fd-funnel-range="${key}"]`);
        num.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            num.blur();
          }
        });
        num.addEventListener('change', () => {
          const value = clampInt(num.value, 0, 100, 0);
          num.value = String(value);
          if (range) {
            range.value = String(value);
            range.style.setProperty('--fd-fill', `${value}%`);
            range.closest?.('.fw-range-wrap')?.style?.setProperty?.('--fd-fill', `${value}%`);
          }
          commit(key, value);
        });
      }
      for (const box of backdrop.querySelectorAll('[data-fd-funnel-toggle]')) {
        const key = box.getAttribute('data-fd-funnel-toggle');
        box.addEventListener('change', () => {
          if (key === 'vectors') gs.dailyVectorEnabled = box.checked;
          else gs.dailySubModules = { ...(gs.dailySubModules || {}), [key]: box.checked };
          box.closest('[data-fd-funnel]')?.classList.toggle('fd-off', !box.checked);
          const range = backdrop.querySelector(`[data-fd-funnel-range="${key}"]`);
          const num = backdrop.querySelector(`[data-fd-funnel-num="${key}"]`);
          if (range) range.disabled = !box.checked;
          if (num) num.disabled = !box.checked;
          clearPromptSlots();
          saveGlobalSettings(host);
        });
      }
      // 词库快捷跳转：切到工坊对应板块（view 状态由工作台直接驱动，不再另设入口）。
      for (const btn of backdrop.querySelectorAll('[data-fd-ws-jump]')) {
        btn.addEventListener('click', () => {
          const meta = DAILY_SECTION_META_BY_TRACK[btn.getAttribute('data-fd-ws-jump')];
          const view = ensureWorkshopView();
          const st = view.getState();
          if (!meta || !st) return;
          st.track = 'daily';
          st.section = meta.sectionId;
          st.navFilter = null;
          st.phaseFilter = '';
          st.subFilter = '';
          st.slotWordInput = '';
          st.slotWordEdit = -1;
          st.wordVisible = 0;
          st.search = '';
          st.filter = 'all';
          st.visibleCount = 24;
          st.mobileOpen = true;
          st.editor = null;
          st.trial = null;
          activeHub = 'studio';
          activeSubTab = 'studio';
          focusCard = null;
          render();
        });
      }
    }
    backdrop.querySelector('#fd_hotkeys')?.addEventListener('change', (e) => {
      gs.hotkeysEnabled = e.target.checked;
      saveGlobalSettings(host);
    });
    // ---------- 题材安全锁 ----------
    backdrop.querySelector('#fd_module_lock_enabled')?.addEventListener('change', (e) => {
      gs.moduleLockEnabled = e.target.checked;
      saveGlobalSettings(host);
      onStateChanged?.();
    });
    for (const box of backdrop.querySelectorAll('[data-fd-lock-mod]')) {
      box.addEventListener('change', () => {
        const id = box.getAttribute('data-fd-lock-mod');
        const wanted = new Set(gs.lockedModuleIds || []);
        if (box.checked) wanted.add(id);
        else wanted.delete(id);
        gs.lockedModuleIds = MODULE_ORDER.filter((m) => wanted.has(m.id)).map((m) => m.id);
        box.closest('.fd-lock-chip')?.classList.toggle('fd-on', box.checked);
        const count = backdrop.querySelector('#fd_lock_count');
        if (count) count.textContent = `已锁 ${gs.lockedModuleIds.length} / ${MODULE_ORDER.length}`;
        saveGlobalSettings(host);
        onStateChanged?.();
      });
    }
    backdrop.querySelector('#fd_lock_restore_default')?.addEventListener('click', () => {
      gs.moduleLockEnabled = true;
      gs.lockedModuleIds = [...DEFAULT_LOCKED_MODULE_IDS];
      saveGlobalSettings(host);
      onStateChanged?.();
      render();
    });
  }

  function open(tab = 'rules') {
    if (typeof document === 'undefined') return;
    const wasOpen = Boolean(backdrop);
    wbRailExpanded = loadWorkshopPrefs().railExpanded === true;
    const triggerEl = wasOpen ? null : document.activeElement;
    const target = resolveWorkbenchTarget(tab);
    activeHub = target.tab;
    if (target.subTab) activeSubTab = target.subTab;
    focusCard = target.focusCard || null;
    if (!backdrop) {
      backdrop = document.createElement('div');
      backdrop.className = 'fd-modal-backdrop fd-portal-root';
      backdrop.addEventListener('click', (e) => {
        if (handleFontScaleQuickClick(e, fontScale)) {
          syncScaleCard();
          e.stopPropagation?.();
          return;
        }
        if (e.target === backdrop) close();
      });
      document.body.appendChild(backdrop);
      // 全新打开：不要继承上次关闭前的滚动位置。
      lastRenderedHubKey = null;
    }
    if (!escapeUnsubscribe) escapeUnsubscribe = registerEscapeLayer('workbench-modal', closeFromEscape);
    render();
    if (!wasOpen) {
      focusTrap = createFocusTrap(backdrop, {
        restoreFocusEl: triggerEl,
        container: () => backdrop?.querySelector?.('.fd-workbench-modal') || backdrop,
        label: `${APP_DISPLAY_NAME} 深度工作台`,
      });
      focusTrap.activate();
    }
    // 旧入口（arc / decision）聚焦到对应模型卡片时，把它滚进可视区（假 DOM 无此方法则跳过）。
    if (focusCard) {
      const focusSelector = focusCard === 'writer'
        ? '#fd_writer_card'
        : focusCard === 'lock' ? '#fd_module_lock_section' : '#fd_decision_card';
      backdrop.querySelector(focusSelector)?.scrollIntoView?.({ block: 'nearest' });
    }
    onOverlayVisibilityChanged?.();
  }

  return { open, close, render, refreshFontScale: syncScaleCard };
}
