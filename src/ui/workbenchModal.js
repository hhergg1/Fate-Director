import {
  DEFAULT_SAFE_RANDOM_POOL,
  EXT_KEY,
  L2_POSITIONS,
  MODULE_ORDER,
  THEMES,
} from '../constants.js';
import {
  estimateGlobalSizeBytes,
  exportCustomPack,
  exportEngineConfig,
  saveChatState,
  saveGlobalSettings,
  validateAndImportConfig,
  validateAndImportPack,
} from '../storage.js';
import { listAvailableProfiles, testWriterConnection } from '../storyArcEngine.js';
import { testDecisionGateway } from '../decisionGateway.js';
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
import { bindEscapeToClose, escapeHtml, withButtonLock } from './dom.js';
import { clearDiagnostics, getDiagnostics, reportError } from '../core/diagnostics.js';

/** 扩展版本：manifest 由打包流程维护，排障报告这里用兜底展示值。 */
const EXTENSION_VERSION = '3.0.0';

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
    '=== Fate Director 排障报告 ===',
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

// ---------- 三档运行模式与高级调优的静态映射 ----------

// 与 lifecycle.setArcEngineMode / setDailySelectorMode 使用同一套映射。
const RUN_TIER_PRESETS = {
  local: { arcEngineMode: 'mechanical', dailySelectorMode: 'random', decisionEnabled: false },
  writer: { arcEngineMode: 'llm_only', dailySelectorMode: 'random', decisionEnabled: false },
  dual: { arcEngineMode: 'dual_core', dailySelectorMode: 'decision', decisionEnabled: true },
};

const RUN_TIER_META = {
  local: { icon: '🛜', name: '纯本地零 API', desc: '机械故事链 + 随机洗牌袋，零 API 调用' },
  writer: { icon: '🤖', name: '编剧 LLM 单核', desc: 'LLM 故事链 + 随机洗牌袋' },
  dual: { icon: '⚡', name: '满血双核', desc: '双核故事链 + 决策智选' },
};

/** 由当前设置反推所处档位；返回 '' 表示自定义组合。 */
function currentRunTier(gs) {
  const arcMode = gs?.arcEngineMode || 'dual_core';
  const selector = gs?.dailySelectorMode || 'random';
  const decisionOn = Boolean(gs?.decision?.enabled);
  for (const [tierId, preset] of Object.entries(RUN_TIER_PRESETS)) {
    if (preset.arcEngineMode === arcMode && preset.dailySelectorMode === selector && preset.decisionEnabled === decisionOn) {
      return tierId;
    }
  }
  return '';
}

// ammoWeights 实际以弹药类型为键（卡牌 / 槽位 / 熔炉），与 schema 默认值保持一致。
const AMMO_WEIGHT_FIELDS = [
  { key: 'card', label: '卡牌 card', icon: '🃏' },
  { key: 'slot', label: '槽位 slot（向量模板）', icon: '🧩' },
  { key: 'furnace', label: '熔炉 furnace（火花锻造）', icon: '🔥' },
];
const AMMO_WEIGHT_DEFAULTS = { card: 65, slot: 20, furnace: 15 };

const NAV_TABS = [
  { id: 'overview', label: '🧭 总览与试抽' },
  { id: 'cards', label: '🃏 日常卡池与词库' },
  { id: 'arc', label: '📖 故事链与编剧通道' },
  { id: 'decision', label: '🧠 决策模型网关' },
  { id: 'dice', label: '🎲 1d100 命运刻度' },
  { id: 'appearance', label: '🎨 外观与交互' },
  { id: 'data', label: '💾 数据与备份' },
];

export function createWorkbenchModal({
  host,
  lifecycle,
  getGlobalSettings,
  getChatState,
  getRuntimeData,
  rebuildRuntimeData,
  onStateChanged,
}) {
  let backdrop = null;
  let activeTab = 'overview';
  let dryRunResults = [];
  let cardSearchQuery = '';
  let cardModuleFilter = 'ALL';
  let newCardModule = 'life_friction';
  let newCardTitle = '';
  let newCardLevel = 'L1';
  let newCardText = '';
  let apiTestStatus = '';
  let importText = '';
  let dataNotice = { type: '', msg: '' };
  let activeDialId = 'daily';
  let diceTestPreview = '';
  let decisionTestStatus = '';
  let escapeUnsubscribe = null;
  let pendingImport = null;
  let diagNotice = { type: '', msg: '' };
  let expertFoldOpen = false;
  let advancedFoldOpen = false;

  function close() {
    escapeUnsubscribe?.();
    escapeUnsubscribe = null;
    backdrop?.remove();
    backdrop = null;
  }

  function renderRunTierCard(gs) {
    const activeTier = currentRunTier(gs);
    return `
      <div class="fd-card">
        <div class="fd-card-title">
          <span>🚀 三档运行模式</span>
          <span class="fd-muted-note">${activeTier ? `当前：${escapeHtml(RUN_TIER_META[activeTier].name)}` : '当前：自定义组合'}</span>
        </div>
        <div class="fd-row" style="justify-content:flex-start;">
          ${Object.keys(RUN_TIER_PRESETS).map((tierId) => {
            const meta = RUN_TIER_META[tierId];
            return `<button type="button" class="fd-btn${activeTier === tierId ? ' fd-btn-primary' : ''}" data-fd-run-tier="${tierId}" title="${escapeHtml(meta.desc)}">${meta.icon} ${escapeHtml(meta.name)}</button>`;
          }).join('')}
        </div>
        <div class="fd-muted-note">切换即整组套用并保存：纯本地 = 机械链 + 随机袋；编剧单核 = LLM 链；满血双核 = 决策网关 + LLM 链。</div>
      </div>
    `;
  }

  function renderExpertNetFold(gs) {
    const d = gs.decision || {};
    const api = gs.writerApi || {};
    return `
      <details class="fd-expert-fold" id="fd_expert_fold" ${expertFoldOpen ? 'open' : ''}>
        <summary>专家网络调优</summary>
        <div class="fd-muted-note" style="margin-bottom:6px;">默认值开箱即用；仅在某端点限流或超时时再调。</div>
        <div class="fd-grid-2">
          <label>batchSize（每批候选上限）
            <input type="number" class="fd-input" id="fd_decision_batch" min="4" max="200" value="${clampInt(d.batchSize, 4, 200, 50)}">
          </label>
          <label>concurrency（最大并发批数）
            <input type="number" class="fd-input" id="fd_decision_conc" min="1" max="6" value="${clampInt(d.concurrency, 1, 6, 2)}">
          </label>
          <label>minIntervalMs（节流间隔）
            <input type="number" class="fd-input" id="fd_decision_interval" min="0" max="10000" value="${clampInt(d.minIntervalMs, 0, 10000, 0)}">
          </label>
          <label>timeoutMs（日常硬超时）
            <input type="number" class="fd-input" id="fd_decision_timeout" min="500" max="60000" value="${clampInt(d.timeoutMs, 500, 60000, 4500)}">
          </label>
          <label>arcTimeoutMs（起幕/裁判超时）
            <input type="number" class="fd-input" id="fd_decision_arc_timeout" min="1000" max="120000" value="${clampInt(d.arcTimeoutMs, 1000, 120000, 12000)}">
          </label>
          <label>跨域转发（CORS 代理）
            <select class="fd-input" id="fd_api_cors_proxy">
              <option value="auto" ${(api.corsProxy || 'auto') === 'auto' ? 'selected' : ''}>自动转发（直连被 CORS 拦截时改走酒馆 /proxy/）</option>
              <option value="always" ${api.corsProxy === 'always' ? 'selected' : ''}>强制走酒馆 /proxy/（OpenCode 等无 CORS 端推荐）</option>
              <option value="never" ${api.corsProxy === 'never' ? 'selected' : ''}>仅浏览器直连（不走代理）</option>
            </select>
          </label>
        </div>
        <div class="fd-muted-note">💡 直连报 Failed to fetch 多为服务端未返还 CORS 头：可改「强制走 /proxy/」、在酒馆 config.yaml 启用 enableCorsProxy，或改用 Connection Profile。</div>
      </details>
    `;
  }

  function renderAdvancedFold(gs) {
    const ammo = gs.ammoWeights || {};
    const readAmmo = ({ key }) => clampInt(ammo[key], 0, 100, AMMO_WEIGHT_DEFAULTS[key]);
    const total = AMMO_WEIGHT_FIELDS.reduce((sum, field) => sum + readAmmo(field), 0);
    const fields = AMMO_WEIGHT_FIELDS.map(({ key, label, icon }) => `
      <label>${icon} ${escapeHtml(label)}
        <input type="number" class="fd-input" min="0" max="100" data-fd-ammo-weight="${key}" value="${readAmmo({ key })}">
      </label>
    `).join('');
    return `
      <details class="fd-expert-fold" id="fd_advanced_fold" ${advancedFoldOpen ? 'open' : ''}>
        <summary>高级调优</summary>
        <div class="fd-muted-note" style="margin-bottom:6px;">此前只能改 JSON 的隐藏配置，改动即时保存。</div>
        <div class="fd-grid-2">
          <label>故事链单轮触发率 arcSingleTurnFreq（0~100）
            <input type="number" class="fd-input" id="fd_adv_arc_freq" min="0" max="100" value="${clampInt(gs.arcSingleTurnFreq, 0, 100, 35)}">
          </label>
          <label style="display:flex;align-items:center;gap:4px;">
            <input type="checkbox" id="fd_adv_arc_fog" ${gs.arcFogOfWar !== false ? 'checked' : ''}> 审稿室战争迷雾 arcFogOfWar
          </label>
        </div>
        <div class="fd-muted-note" style="margin-top:6px;">弹药权重 ammoWeights（合计 ${total}；三项相对比例决定卡牌 / 槽位 / 熔炉的抽取概率）</div>
        <div class="fd-grid-2">${fields}</div>
      </details>
    `;
  }

  function renderOverviewPane(gs, cs) {
    const dryHtml = dryRunResults.length
      ? dryRunResults.map((r, i) => `
          <div class="fd-code-box">
            <strong>第 ${i + 1} 轮试抽</strong>（${escapeHtml(r.singleDecision?.title || r.arcDecision?.arcTitle || '自然留白')} · <span class="fd-num">${(r.cueText || '').length}</span> 字）
            <div style="margin-top:4px;">${escapeHtml(r.cueText || '(本轮自然留白)')}</div>
          </div>
        `).join('')
      : `<div class="fd-muted-note">点击上方按钮立即模拟抽取 3 轮，不消耗 API 也不修改存档洗牌袋。</div>`;

    const safeSet = new Set(gs.safeRandomPool || DEFAULT_SAFE_RANDOM_POOL);
    const recent10 = (cs.history || []).slice(-10).reverse();

    return `
      ${renderRunTierCard(gs)}
      ${renderExpertNetFold(gs)}
      ${renderAdvancedFold(gs)}

      <div class="fd-card">
        <div class="fd-card-title">
          <span>🎲 模拟抽 3 轮（Dry-Run 预览）</span>
          <button type="button" class="fd-btn fd-btn-primary" id="fd_wb_dryrun">模拟抽 3 轮</button>
        </div>
        ${dryHtml}
      </div>

      <div class="fd-card">
        <div class="fd-card-title"><span>⚙️ 核心导演参数</span><span class="fd-muted-note fd-num">配置体积 ${estimateGlobalSizeBytes(gs)} B</span></div>
        <div class="fd-grid-2">
          <label>注入方式
            <select class="fd-input" id="fd_wb_inj_mode">
              <option value="user_tail" ${(gs.injectionMode || 'user_tail') === 'user_tail' ? 'selected' : ''}>随用户正文尾部瞬时附着（推荐）</option>
              <option value="d0_system" ${gs.injectionMode === 'd0_system' ? 'selected' : ''}>传统 @D0 系统提示槽位</option>
            </select>
          </label>
          <label>指令力度
            <select class="fd-input" id="fd_wb_strength">
              <option value="gentle" ${gs.directiveStrength === 'gentle' ? 'selected' : ''}>柔推（轻暗示）</option>
              <option value="standard" ${(gs.directiveStrength || 'standard') === 'standard' ? 'selected' : ''}>标准（默认）</option>
              <option value="strong" ${gs.directiveStrength === 'strong' ? 'selected' : ''}>强导演（强引导）</option>
            </select>
          </label>
          <label>日常触发率（<span class="fd-num" id="fd_wb_trig_val">${gs.triggerRate ?? 70}%</span>）
            <input type="range" min="10" max="100" step="5" value="${gs.triggerRate ?? 70}" id="fd_wb_trig" style="width:100%;">
          </label>
          <label>防连空保底（连空 N 轮后拉至 95%）
            <input type="number" class="fd-input" min="1" max="10" value="${gs.pityThreshold ?? 2}" id="fd_wb_pity">
          </label>
          <label>高热自动回日常轮数（0=关闭）
            <input type="number" class="fd-input" min="0" max="30" value="${gs.highHeatRevertTurns ?? 6}" id="fd_wb_heat_turns">
          </label>
          <div style="display:flex;align-items:center;">
            <label><input type="checkbox" id="fd_wb_cd" ${gs.cooldownOnHighLevel !== false ? 'checked' : ''}> 触发高能（L2/L3）后冷静休息 1 轮</label>
          </div>
        </div>
        <div class="fd-row">
          <label><input type="checkbox" id="fd_wb_swipe_lock" ${(gs.swipePolicy || 'lock') === 'lock' ? 'checked' : ''}> 重生成/Swipe 锁定本轮命运（防 SL）</label>
          <label><input type="checkbox" id="fd_wb_group_first" ${gs.groupFirstOnly !== false ? 'checked' : ''}> 群聊每轮仅首个回复角色触发</label>
        </div>
      </div>

      <div class="fd-card">
        <div class="fd-card-title"><span>🎯 全随机安全底池勾选</span></div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;">
          ${MODULE_ORDER.map((m) => `
            <label style="display:inline-flex;align-items:center;gap:3px;font-size:12px;">
              <input type="checkbox" data-fd-safe-mod="${m.id}" ${safeSet.has(m.id) ? 'checked' : ''}> ${escapeHtml(`${m.icon}${m.short}`)}
            </label>
          `).join('')}
        </div>
      </div>

      <details class="fd-card">
        <summary class="fd-card-title" style="cursor:pointer;"><span>📜 最近 10 轮注入记录</span><span class="fd-muted-note">共 ${recent10.length} 条</span></summary>
        ${recent10.length ? recent10.map((h) => `
          <div class="fd-code-box" style="margin-top:6px;">
            <div><strong>#${escapeHtml(h.msgIndex ?? '?')}</strong> · ${escapeHtml(h.status === 'injected' ? `已注入：${h.title}` : `未注入：${h.title || h.status}`)}（<span class="fd-num">${h.charCount || 0}</span>字）</div>
            ${h.rawCue ? `<div class="fd-muted-note" style="margin-top:3px;">${escapeHtml(h.rawCue)}</div>` : ''}
          </div>
        `).join('') : `<div class="fd-muted-note">暂无记录。</div>`}
      </details>
    `;
  }

  function renderCardsPane(gs, _cs, runtimeData) {
    const pool = runtimeData?.singleTurnPool;
    const modules = pool?.modules || [];
    const customCards = gs.customCards || [];
    const allCards = [];
    for (const m of modules) {
      for (const c of m.cards || []) {
        allCards.push({ ...c, moduleId: m.id, moduleName: m.name });
      }
    }
    for (const c of customCards) {
      if (!allCards.some((x) => x.id === c.id)) allCards.push({ ...c, isCustom: true });
    }

    const q = cardSearchQuery.trim().toLowerCase();
    const filtered = allCards.filter((c) => {
      if (cardModuleFilter !== 'ALL' && c.moduleId !== cardModuleFilter) return false;
      if (!q) return true;
      return `${c.title} ${c.text} ${c.id}`.toLowerCase().includes(q);
    }).slice(0, 60);

    const permBlocked = gs.blockedCardsGlobal || [];

    return `
      <div class="fd-card">
        <div class="fd-card-title"><span>➕ 新增自定义纯方向卡</span></div>
        <div class="fd-grid-2">
          <label>所属模块
            <select class="fd-input" id="fd_nc_mod">
              ${MODULE_ORDER.map((m) => `<option value="${m.id}" ${newCardModule === m.id ? 'selected' : ''}>${escapeHtml(m.name)}</option>`).join('')}
            </select>
          </label>
          <label>层级
            <select class="fd-input" id="fd_nc_lvl">
              <option value="L1" ${newCardLevel === 'L1' ? 'selected' : ''}>L1 轻摩擦</option>
              <option value="L2" ${newCardLevel === 'L2' ? 'selected' : ''}>L2 小波澜</option>
              <option value="L3" ${newCardLevel === 'L3' ? 'selected' : ''}>L3 戏剧转折</option>
            </select>
          </label>
        </div>
        <input type="text" class="fd-input" id="fd_nc_title" value="${escapeHtml(newCardTitle)}" placeholder="简短标题（如：藏不住的心虚）">
        <input type="text" class="fd-input" id="fd_nc_text" value="${escapeHtml(newCardText)}" placeholder="纯方向演出指令文本">
        <div class="fd-row">
          <button type="button" class="fd-btn fd-btn-primary" id="fd_nc_add">添加到自定义卡包</button>
          <button type="button" class="fd-btn" id="fd_reset_bag">🔄 重置本档不重复抽牌堆</button>
        </div>
      </div>

      ${permBlocked.length ? `
        <div class="fd-card">
          <div class="fd-card-title"><span>⛔ 已永久屏蔽卡牌（${permBlocked.length}）</span></div>
          <div style="display:flex;flex-wrap:wrap;gap:4px;">
            ${permBlocked.map((id) => `<button type="button" class="fd-btn fd-mini-chip" data-fd-unblock-perm="${escapeHtml(id)}">${escapeHtml(id)} ✕ 还原</button>`).join('')}
          </div>
        </div>
      ` : ''}

      <div class="fd-card">
        <div class="fd-card-title"><span>🔍 浏览词库卡片（${allCards.length} 条，显示前 ${filtered.length} 条）</span></div>
        <div class="fd-row">
          <input type="text" class="fd-input" style="flex:1;" id="fd_card_search" value="${escapeHtml(cardSearchQuery)}" placeholder="搜索标题 / 文本 / ID...">
          <select class="fd-input" style="width:160px;" id="fd_card_filter">
            <option value="ALL">全部 14 模块</option>
            ${MODULE_ORDER.map((m) => `<option value="${m.id}" ${cardModuleFilter === m.id ? 'selected' : ''}>${escapeHtml(m.short)}</option>`).join('')}
          </select>
        </div>
        <div style="display:flex;flex-direction:column;gap:6px;max-height:260px;overflow-y:auto;">
          ${filtered.map((c) => `
            <div class="fd-code-box">
              <div><strong>${escapeHtml(c.id)}</strong> [${escapeHtml(c.level || 'L1')}] ${escapeHtml(c.title)} ${c.isCustom ? '<span class="fd-btn fd-mini-chip">自定义</span>' : ''}</div>
              <div class="fd-muted-note">${escapeHtml(c.text)}</div>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }

  function renderArcPane(gs, runtimeData) {
    const api = gs.writerApi || {};
    const profiles = listAvailableProfiles(host);
    const skeletons = runtimeData?.storyArcSkeletons?.skeletons || [];
    const arcMods = runtimeData?.storyArcVectors?.modules || [];
    const families = new Map();
    for (const m of arcMods) {
      const fam = m.familyName || m.family || '其他';
      if (!families.has(fam)) families.set(fam, []);
      families.get(fam).push(m);
    }
    const showEndpointFields = api.mode !== 'st_profile' && api.mode !== 'mechanical';

    return `
      <div class="fd-card">
        <div class="fd-card-title"><span>🤖 独立旁路 AI 编剧通道</span><span class="fd-muted-note">绝不走主预设</span></div>
        <div class="fd-grid-2">
          <label>编剧引擎模式
            <select class="fd-input" id="fd_api_mode">
              <option value="auto" ${(api.mode || 'auto') === 'auto' ? 'selected' : ''}>自动优先（填URL/Key或选Profile均生效）</option>
              <option value="openai" ${api.mode === 'openai' ? 'selected' : ''}>OpenAI 兼容独立 API</option>
              <option value="gemini" ${api.mode === 'gemini' ? 'selected' : ''}>Google Gemini 独立 API</option>
              <option value="st_profile" ${api.mode === 'st_profile' ? 'selected' : ''}>酒馆已配 Connection Profile（Raw旁路）</option>
              <option value="mechanical" ${api.mode === 'mechanical' ? 'selected' : ''}>纯本地机械组装（零 API）</option>
            </select>
          </label>
          <label>单阶段超时毫秒（0=不限超时，默认 90000）
            <input type="number" class="fd-input" min="0" max="600000" step="1000" id="fd_api_timeout" value="${api.timeoutMs ?? 90000}">
          </label>
          <label>最大输出 Tokens（0=不限制，默认 0）
            <input type="number" class="fd-input" min="0" max="65536" step="128" id="fd_architect_max_tokens" value="${gs.architect?.maxTokens ?? 0}">
          </label>
        </div>

        ${(api.mode === 'st_profile' || api.mode === 'auto') ? `
          <label>选择酒馆 Connection Profile（可选）
            <select class="fd-input" id="fd_api_profile">
              <option value="">-- 不使用或手动填写下方 URL --</option>
              ${profiles.map((p) => `<option value="${escapeHtml(p.id)}" ${api.profileId === p.id ? 'selected' : ''}>${escapeHtml(p.name)}</option>`).join('')}
            </select>
          </label>
        ` : ''}

        ${showEndpointFields ? `
          <div class="fd-grid-2">
            <label>Base URL / Endpoint（OpenAI 填到 /v1）
              <input type="text" class="fd-input" id="fd_api_url" value="${escapeHtml(api.endpoint || '')}" placeholder="https://api.openai.com/v1">
            </label>
            <label>Model 名称
              <input type="text" class="fd-input" id="fd_api_model" value="${escapeHtml(api.model || '')}" placeholder="gemini-2.5-flash / gpt-4o-mini">
            </label>
          </div>
          <label>API Key（支持 Bearer Key）
            <input type="password" class="fd-input" id="fd_api_key" value="${escapeHtml(api.apiKey || '')}" placeholder="sk-...">
          </label>
          <div class="fd-muted-note">💡 提示：跨域转发（CORS 代理）已收口到首屏「专家网络调优」；如 OpenCode Zen 等服务端不返还浏览器 CORS 头会报 Failed to fetch，可在酒馆 config.yaml 启用 enableCorsProxy: true，或改用 Connection Profile。</div>
        ` : ''}

        ${api.mode !== 'mechanical' ? `
          <label>自定义请求标头（Custom Headers · 直连与 Profile 均生效）
            <textarea class="fd-textarea" id="fd_api_headers" style="min-height:66px;" placeholder="每行一项 HeaderName: Value，或 JSON 对象，例如：&#10;x-opencode-session: st-ocg-session-01">${escapeHtml(api.customHeaders || '')}</textarea>
          </label>
        ` : ''}

        <div class="fd-row">
          <button type="button" class="fd-btn fd-btn-primary" id="fd_test_writer_api">📡 测试连通</button>
        </div>
        ${apiTestStatus ? `<div class="${apiTestStatus.startsWith('✅') ? 'fd-success-box' : apiTestStatus.startsWith('❌') ? 'fd-error-box' : 'fd-muted-note'}">${escapeHtml(apiTestStatus)}</div>` : ''}
      </div>

      <div class="fd-card">
        <div class="fd-card-title"><span>🎬 宏观局势与口味设置</span></div>
        <div class="fd-grid-2">
          <label>读取上下文层数（0~80 层）
            <input type="number" class="fd-input" min="0" max="80" id="fd_arc_ctx_turns" value="${gs.arcContextTurns ?? 20}">
          </label>
          <label>单节轮数上限（0=不限，AI裁判可一直STAY）
            <input type="number" class="fd-input" min="0" max="30" id="fd_arc_node_max_turns" value="${gs.arcNodeMaxTurns ?? 0}">
          </label>
          <label>异质风味掺杂（Spice Mix）
            <select class="fd-input" id="fd_arc_spice">
              <option value="off" ${gs.arcSpiceMix === 'off' ? 'selected' : ''}>关闭（纯稳妥契合）</option>
              <option value="light" ${(gs.arcSpiceMix || 'light') === 'light' ? 'selected' : ''}>轻度掺杂 1 个调剂模块（默认）</option>
              <option value="bold" ${gs.arcSpiceMix === 'bold' ? 'selected' : ''}>大胆混搭反差风味</option>
            </select>
          </label>
        </div>
      </div>

      <details class="fd-card">
        <summary class="fd-card-title" style="cursor:pointer;"><span>📚 24 套纯方向骨架 & 28 模块图鉴</span></summary>
        <div style="margin-top:6px;display:flex;flex-direction:column;gap:4px;">
          <div><strong>24 骨架：</strong>${skeletons.map((s) => `${escapeHtml(s.id)} ${escapeHtml(s.title || s.name)}`).join(' ｜ ')}</div>
          ${Array.from(families.entries()).map(([fam, mods]) => `
            <div><strong>${escapeHtml(fam)}：</strong>${mods.map((m) => `${escapeHtml(m.id)} ${escapeHtml(m.name)}(${m.vectors?.length || m.count || 0})`).join(' · ')}</div>
          `).join('')}
        </div>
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
        <div class="fd-grid-2">
          <label>当前方案
            <select class="fd-input" id="fd_dice_scale_pick">
              ${scales.map((scale) => `<option value="${escapeHtml(scale.id)}" ${scale.id === activeDialId ? 'selected' : ''}>${escapeHtml(`${scale.icon || '🎲'} ${scale.name}${customScales[scale.id] ? '（自定义/覆写）' : ''}`)}</option>`).join('')}
            </select>
          </label>
          <label>设为默认刻度
            <select class="fd-input" id="fd_dice_default_scale">
              <option value="">（跟随风向自动切换）</option>
              ${scales.map((scale) => `<option value="${escapeHtml(scale.id)}" ${dice.defaultScaleId === scale.id ? 'selected' : ''}>${escapeHtml(scale.name)}</option>`).join('')}
            </select>
          </label>
        </div>
        <div class="fd-row" style="justify-content:flex-start;">
          <button type="button" class="fd-btn fd-mini-chip" id="fd_dice_scale_new">＋ 新建刻度方案</button>
          <button type="button" class="fd-btn fd-mini-chip" id="fd_dice_scale_copy">📄 复制当前方案</button>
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
        <div class="fd-card-title">
          <span>🛠️ 档位编辑器（2~12 档，完全自由 DIY）</span>
          <div style="display:flex;gap:4px;">
            <button type="button" class="fd-btn fd-mini-chip" id="fd_dice_auto_align">🪄 一键自动对齐 1~100</button>
            <button type="button" class="fd-btn fd-mini-chip fd-btn-primary" id="fd_dice_test_roll">🎲 试掷一次</button>
          </div>
        </div>
        <label>方案名称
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
        <label><input type="checkbox" id="fd_dice_anom" ${gs.diceDoubleAnomaly !== false ? 'checked' : ''}> 启用 11/22/33...99 双数异变熔炉偏折附加风味</label>
      </div>
    `;
  }

  function renderAppearancePane(gs) {
    return `
      <div class="fd-card">
        <div class="fd-card-title"><span>🎨 主题皮肤（零 blur 高性能纯 CSS 变量）</span></div>
        <div class="fd-grid-2">
          ${THEMES.map((t) => `
            <button type="button" class="fd-btn${gs.theme === t.id ? ' fd-btn-primary' : ''}" data-fd-theme-pick="${t.id}">
              <span>${escapeHtml(t.name)}</span>
              <span class="fd-muted-note">${escapeHtml(t.desc)}</span>
            </button>
          `).join('')}
        </div>
      </div>

      <div class="fd-card">
        <div class="fd-card-title"><span>📍 L2 楼层角标位置与交互热键</span></div>
        <div class="fd-grid-2">
          <label>L2 角标形态
            <select class="fd-input" id="fd_l2_pos">
              ${L2_POSITIONS.map((p) => `<option value="${p.id}" ${(gs.l2Position || 'header') === p.id ? 'selected' : ''}>${escapeHtml(p.name)}</option>`).join('')}
            </select>
          </label>
          <div style="display:flex;flex-direction:column;gap:6px;justify-content:center;">
            <label><input type="checkbox" id="fd_show_topbar" ${gs.showInputTopbar !== false ? 'checked' : ''}> 显示消息栏顶部快捷条（三引擎独立开关 + 即时重roll）</label>
            <label><input type="checkbox" id="fd_hotkeys" ${gs.hotkeysEnabled !== false ? 'checked' : ''}> 启用快捷键（Alt+D 面板 / Alt+R 掷骰）</label>
            <label><input type="checkbox" id="fd_r18_main" ${gs.r18Lock !== false ? 'checked' : ''}> R18 物理安全锁（锁定亲密实战）</label>
            <label><input type="checkbox" id="fd_r18_edge" ${gs.lockEdgeTease ? 'checked' : ''}> 连同「⑨ 极致擦边」一并锁定</label>
          </div>
        </div>
      </div>
    `;
  }

  /** 诊断时间戳 → 本地可读时间（HH:mm:ss 足够定位问题）。 */
  function formatDiagnosticTime(at) {
    const date = new Date(Number(at));
    if (Number.isNaN(date.getTime())) return '-';
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }

  function renderDiagnosticsCard() {
    const entries = getDiagnostics();
    return `
      <div class="fd-card">
        <div class="fd-card-title">
          <span>🩺 诊断与排障日志（${entries.length} 条）</span>
          <div style="display:flex;gap:4px;flex-wrap:wrap;">
            <button type="button" class="fd-btn fd-mini-chip fd-btn-primary" id="fd_diag_copy">一键复制脱敏排障报告</button>
            <button type="button" class="fd-btn fd-mini-chip" id="fd_diag_clear">清空日志</button>
          </div>
        </div>
        <div style="display:flex;flex-direction:column;gap:4px;max-height:220px;overflow-y:auto;">
          ${entries.length ? entries.map((entry, idx) => `
            <div class="fd-code-box" style="font-size:12px;">
              <div>
                <strong>#${idx + 1} ${escapeHtml(String(entry.level || 'info').toUpperCase())}</strong>
                · ${escapeHtml(entry.code || '-')}
                · <span class="fd-muted-note">${escapeHtml(formatDiagnosticTime(entry.at))}</span>
              </div>
              <div>${escapeHtml(redactSensitiveString(entry.message || ''))}</div>
            </div>
          `).join('') : '<div class="fd-muted-note">暂无诊断日志。</div>'}
        </div>
        ${diagNotice.msg ? `<div class="${diagNotice.type === 'ok' ? 'fd-success-box' : 'fd-error-box'}">${escapeHtml(diagNotice.msg)}</div>` : ''}
      </div>
    `;
  }

  function renderDataPane() {
    return `
      <div class="fd-card">
        <div class="fd-card-title"><span>📤 导出（配置与内容彻底解耦）</span></div>
        <div class="fd-row">
          <button type="button" class="fd-btn" id="fd_exp_config">导出引擎配置 JSON</button>
          <button type="button" class="fd-btn" id="fd_exp_pack">导出自定义卡包 JSON</button>
        </div>
      </div>

      <div class="fd-card">
        <div class="fd-card-title"><span>📥 导入与严格 Schema 校验</span></div>
        <textarea class="fd-textarea" id="fd_import_area" placeholder="在此粘贴要导入的配置或卡包 JSON（也可点击导出按钮直接预览生成内容）">${escapeHtml(importText)}</textarea>
        <div class="fd-row">
          <button type="button" class="fd-btn fd-btn-primary" id="fd_imp_config">校验并导入配置</button>
          <button type="button" class="fd-btn fd-btn-primary" id="fd_imp_pack">校验并导入卡包</button>
        </div>
        ${pendingImport ? `
          <div class="fd-error-box" style="border:1px solid #d9843b;background:rgba(217,132,59,0.16);">
            <div><strong>⚠️ 导入将覆盖外部接口地址</strong>（二次确认后才会写入）</div>
            ${pendingImport.changes.map((change) => `
              <div style="margin-top:3px;">
                <code>${escapeHtml(change.field)}</code>：
                <span style="text-decoration:line-through;opacity:0.75;">${escapeHtml(change.oldValue || '(空)')}</span>
                →
                <strong>${escapeHtml(change.newValue || '(空)')}</strong>
              </div>
            `).join('')}
            <div class="fd-row" style="margin-top:6px;">
              <button type="button" class="fd-btn fd-btn-warn" id="fd_imp_config_confirm">确认覆盖外部接口</button>
              <button type="button" class="fd-btn" id="fd_imp_config_cancel">取消导入</button>
            </div>
          </div>
        ` : ''}
        ${dataNotice.msg ? `<div class="${dataNotice.type === 'ok' ? 'fd-success-box' : 'fd-error-box'}">${escapeHtml(dataNotice.msg)}</div>` : ''}
      </div>

      ${renderDiagnosticsCard()}
    `;
  }

  function renderDecisionPane(gs) {
    const d = gs.decision || {};
    return `
      <div class="fd-card">
        <div class="fd-card-title">
          <span>🧠 决策模型网关（System One · 无状态概率判别）</span>
          <button type="button" class="fd-btn fd-btn-primary fd-mini-chip" id="fd_decision_test">🧪 双候选实测连通</button>
        </div>
        <div class="fd-grid-2">
          <label>协议
            <select class="fd-input" id="fd_decision_protocol">
              ${[['auto', 'auto 自动协商'], ['state', 'state（System One）'], ['input', 'input（Decisions）'], ['rerank', 'rerank（/v1/rerank）']].map(([v, label]) => `<option value="${v}" ${(d.protocol || 'auto') === v ? 'selected' : ''}>${label}</option>`).join('')}
            </select>
          </label>
          <label>模型名（如 subq-snap-1.3 / d1.3-ultra / drex-max-v1.2 / Qwen3-Reranker）
            <input class="fd-input" id="fd_decision_model" value="${escapeHtml(d.model || '')}" placeholder="留空则用端点默认模型">
          </label>
        </div>
        <label>Base URL（官方端点或自定义反代）
          <input class="fd-input" id="fd_decision_base" value="${escapeHtml(d.baseUrl || '')}" placeholder="https://api.example.com/v1">
        </label>
        <label>API Key（仅本地保存，导出配置时自动剥离）
          <input type="password" class="fd-input" id="fd_decision_key" value="${escapeHtml(d.apiKey || '')}" placeholder="sk-...">
        </label>
        <div class="fd-grid-2">
          <label>高热策略
            <select class="fd-input" id="fd_decision_heat">
              <option value="fallback_local" ${(d.highHeatPolicy || 'fallback_local') === 'fallback_local' ? 'selected' : ''}>fallback_local（擦边/色色切本地防审查）</option>
              <option value="always_api" ${d.highHeatPolicy === 'always_api' ? 'selected' : ''}>always_api（始终走决策模型）</option>
            </select>
          </label>
        </div>
        <div class="fd-muted-note">⚙️ batchSize / concurrency / minIntervalMs / timeoutMs / arcTimeoutMs 已收口到首屏「专家网络调优」折叠区。</div>
        <label><input type="checkbox" id="fd_decision_enabled" ${d.enabled ? 'checked' : ''}> 启用决策模型网关</label>
        ${d.detectedProtocol ? `<div class="fd-muted-note">auto 协商已缓存命中协议：<strong>${escapeHtml(d.detectedProtocol)}</strong></div>` : ''}
        ${decisionTestStatus ? `<div class="fd-code-box">${escapeHtml(decisionTestStatus)}</div>` : ''}
      </div>
      <div class="fd-card">
        <div class="fd-card-title"><span>🎛️ 日常选择器与采样</span></div>
        <div class="fd-row">
          <button type="button" class="fd-btn${(gs.dailySelectorMode || 'random') === 'random' ? ' fd-btn-primary' : ''}" data-fd-daily-selector="random">🎲 随机洗牌袋</button>
          <button type="button" class="fd-btn${gs.dailySelectorMode === 'decision' ? ' fd-btn-primary' : ''}" data-fd-daily-selector="decision">🧠 决策智选</button>
        </div>
        <label>惊喜度 temperature（0.45 稳健 / 0.85 平衡 / 1.35 大胆）
          <input type="number" class="fd-input" id="fd_decision_temp" min="0.1" max="3" step="0.05" value="${Number(d.temperature) || 0.85}">
        </label>
        <label><input type="checkbox" id="fd_decision_silence" ${d.smartSilence !== false ? 'checked' : ''}> 智能静默门控（跑输静默哨兵时不插嘴；rerank 协议自动关闭）</label>
      </div>
    `;
  }

  function render() {
    if (!backdrop) return;
    const gs = getGlobalSettings();
    const cs = getChatState();
    const runtimeData = getRuntimeData();
    backdrop.setAttribute('data-fd-theme', gs.theme || 'native');

    let paneHtml = '';
    if (activeTab === 'overview') paneHtml = renderOverviewPane(gs, cs);
    else if (activeTab === 'cards') paneHtml = renderCardsPane(gs, cs, runtimeData);
    else if (activeTab === 'arc') paneHtml = renderArcPane(gs, runtimeData);
    else if (activeTab === 'dice') paneHtml = renderDicePane(gs, runtimeData);
    else if (activeTab === 'decision') paneHtml = renderDecisionPane(gs);
    else if (activeTab === 'appearance') paneHtml = renderAppearancePane(gs);
    else paneHtml = renderDataPane();

    backdrop.innerHTML = `
      <div class="fd-modal" role="dialog" aria-label="Fate Director 深度工作台">
        <div class="fd-modal-head">
          <strong>⚙️ Fate Director 工作台</strong>
          <button type="button" class="fd-btn fd-btn-ghost fd-icon-btn" id="fd_wb_close">✕</button>
        </div>
        <div class="fd-modal-body">
          <nav class="fd-modal-nav">
            ${NAV_TABS.map((t) => `<button type="button" class="fd-btn fd-nav-item${activeTab === t.id ? ' fd-active' : ''}" data-fd-tab="${t.id}">${escapeHtml(t.label)}</button>`).join('')}
          </nav>
          <div class="fd-modal-pane">${paneHtml}</div>
        </div>
      </div>
    `;

    bindEvents();
  }

  function bindEvents() {
    if (!backdrop) return;
    const gs = getGlobalSettings();
    const cs = getChatState();
    const runtimeData = getRuntimeData();

    backdrop.querySelector('#fd_wb_close')?.addEventListener('click', close);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) close();
    });

    for (const nav of backdrop.querySelectorAll('[data-fd-tab]')) {
      nav.addEventListener('click', () => {
        activeTab = nav.getAttribute('data-fd-tab');
        render();
      });
    }

    backdrop.querySelector('#fd_wb_dryrun')?.addEventListener('click', async () => {
      dryRunResults = await lifecycle.dryRunPreview(3);
      render();
    });
    backdrop.querySelector('#fd_wb_inj_mode')?.addEventListener('change', (e) => {
      gs.injectionMode = e.target.value;
      saveGlobalSettings(host);
      onStateChanged?.();
    });
    backdrop.querySelector('#fd_wb_strength')?.addEventListener('change', (e) => {
      gs.directiveStrength = e.target.value;
      saveGlobalSettings(host);
      onStateChanged?.();
    });
    backdrop.querySelector('#fd_wb_trig')?.addEventListener('input', (e) => {
      const val = Number(e.target.value);
      gs.triggerRate = val;
      const lbl = backdrop.querySelector('#fd_wb_trig_val');
      if (lbl) lbl.textContent = `${val}%`;
      saveGlobalSettings(host);
    });
    backdrop.querySelector('#fd_wb_pity')?.addEventListener('change', (e) => {
      gs.pityThreshold = Math.max(1, Number(e.target.value) || 2);
      saveGlobalSettings(host);
    });
    backdrop.querySelector('#fd_wb_heat_turns')?.addEventListener('change', (e) => {
      const val = Math.max(0, Number(e.target.value) || 0);
      gs.highHeatRevertTurns = val;
      gs.highHeatAutoRevert = val > 0;
      saveGlobalSettings(host);
    });
    backdrop.querySelector('#fd_wb_cd')?.addEventListener('change', (e) => {
      gs.cooldownOnHighLevel = e.target.checked;
      saveGlobalSettings(host);
    });
    backdrop.querySelector('#fd_wb_swipe_lock')?.addEventListener('change', (e) => {
      gs.swipePolicy = e.target.checked ? 'lock' : 'free';
      saveGlobalSettings(host);
    });
    backdrop.querySelector('#fd_wb_group_first')?.addEventListener('change', (e) => {
      gs.groupFirstOnly = e.target.checked;
      saveGlobalSettings(host);
    });
    for (const cb of backdrop.querySelectorAll('[data-fd-safe-mod]')) {
      cb.addEventListener('change', () => {
        const id = cb.getAttribute('data-fd-safe-mod');
        const set = new Set(gs.safeRandomPool || DEFAULT_SAFE_RANDOM_POOL);
        if (cb.checked) set.add(id);
        else set.delete(id);
        gs.safeRandomPool = Array.from(set);
        saveGlobalSettings(host);
        onStateChanged?.();
      });
    }

    // ---------- 三档运行模式 + 专家 / 高级调优折叠区 ----------
    for (const btn of backdrop.querySelectorAll('[data-fd-run-tier]')) {
      btn.addEventListener('click', () => {
        const preset = RUN_TIER_PRESETS[btn.getAttribute('data-fd-run-tier')];
        if (!preset) return;
        gs.arcEngineMode = preset.arcEngineMode;
        gs.dailySelectorMode = preset.dailySelectorMode;
        gs.decision = gs.decision || {};
        gs.decision.enabled = preset.decisionEnabled;
        saveGlobalSettings(host);
        onStateChanged?.();
        render();
      });
    }
    // 折叠开关状态跨 render 保留，避免调参时面板反复收起。
    const expertFoldEl = backdrop.querySelector('#fd_expert_fold');
    expertFoldEl?.addEventListener('toggle', () => { expertFoldOpen = expertFoldEl.open; });
    const advancedFoldEl = backdrop.querySelector('#fd_advanced_fold');
    advancedFoldEl?.addEventListener('toggle', () => { advancedFoldOpen = advancedFoldEl.open; });
    for (const inp of backdrop.querySelectorAll('[data-fd-ammo-weight]')) {
      inp.addEventListener('change', () => {
        const key = inp.getAttribute('data-fd-ammo-weight');
        if (!AMMO_WEIGHT_FIELDS.some((field) => field.key === key)) return;
        gs.ammoWeights = gs.ammoWeights || {};
        gs.ammoWeights[key] = clampInt(inp.value, 0, 100, AMMO_WEIGHT_DEFAULTS[key] ?? 0);
        inp.value = String(gs.ammoWeights[key]);
        saveGlobalSettings(host);
      });
    }
    backdrop.querySelector('#fd_adv_arc_freq')?.addEventListener('change', (e) => {
      gs.arcSingleTurnFreq = clampInt(e.target.value, 0, 100, 35);
      e.target.value = String(gs.arcSingleTurnFreq);
      saveGlobalSettings(host);
      onStateChanged?.();
    });
    backdrop.querySelector('#fd_adv_arc_fog')?.addEventListener('change', (e) => {
      gs.arcFogOfWar = e.target.checked;
      saveGlobalSettings(host);
      onStateChanged?.();
    });

    backdrop.querySelector('#fd_nc_mod')?.addEventListener('change', (e) => { newCardModule = e.target.value; });
    backdrop.querySelector('#fd_nc_lvl')?.addEventListener('change', (e) => { newCardLevel = e.target.value; });
    backdrop.querySelector('#fd_nc_title')?.addEventListener('input', (e) => { newCardTitle = e.target.value; });
    backdrop.querySelector('#fd_nc_text')?.addEventListener('input', (e) => { newCardText = e.target.value; });
    backdrop.querySelector('#fd_nc_add')?.addEventListener('click', () => {
      if (!newCardTitle.trim() || !newCardText.trim()) return;
      gs.customCards = gs.customCards || [];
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
      newCardTitle = '';
      newCardText = '';
      saveGlobalSettings(host);
      rebuildRuntimeData?.();
      render();
    });
    backdrop.querySelector('#fd_reset_bag')?.addEventListener('click', () => {
      cs.shuffleBags = {};
      saveChatState(host);
      onStateChanged?.();
    });
    for (const btn of backdrop.querySelectorAll('[data-fd-unblock-perm]')) {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-fd-unblock-perm');
        gs.blockedCardsGlobal = (gs.blockedCardsGlobal || []).filter((x) => x !== id);
        saveGlobalSettings(host);
        render();
      });
    }
    backdrop.querySelector('#fd_card_search')?.addEventListener('input', (e) => {
      cardSearchQuery = e.target.value;
      render();
    });
    backdrop.querySelector('#fd_card_filter')?.addEventListener('change', (e) => {
      cardModuleFilter = e.target.value;
      render();
    });

    backdrop.querySelector('#fd_api_mode')?.addEventListener('change', (e) => {
      gs.writerApi.mode = e.target.value;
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
    backdrop.querySelector('#fd_api_cors_proxy')?.addEventListener('change', (e) => {
      gs.writerApi.corsProxy = e.target.value;
      saveGlobalSettings(host);
    });
    backdrop.querySelector('#fd_arc_ctx_turns')?.addEventListener('change', (e) => {
      gs.arcContextTurns = Math.min(80, Math.max(0, Number(e.target.value) || 20));
      saveGlobalSettings(host);
    });
    backdrop.querySelector('#fd_arc_node_max_turns')?.addEventListener('change', (e) => {
      gs.arcNodeMaxTurns = Math.max(0, Math.min(30, Number(e.target.value) || 0));
      saveGlobalSettings(host);
    });
    backdrop.querySelector('#fd_arc_spice')?.addEventListener('change', (e) => {
      gs.arcSpiceMix = e.target.value;
      saveGlobalSettings(host);
    });

    backdrop.querySelector('#fd_test_writer_api')?.addEventListener('click', async () => {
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
    });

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

    backdrop.querySelector('#fd_dice_set_default')?.addEventListener('click', () => {
      gs.dice = gs.dice || {};
      gs.dice.defaultScaleId = activeDialId;
      gs.dice.followFlavor = false;
      saveGlobalSettings(host);
      onStateChanged?.();
      dataNotice = { type: 'ok', msg: `已设「${getActiveDiceScale()?.name || activeDialId}」为默认刻度。` };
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

    for (const btn of backdrop.querySelectorAll('[data-fd-theme-pick]')) {
      btn.addEventListener('click', () => {
        gs.theme = applyTheme(btn.getAttribute('data-fd-theme-pick'));
        saveGlobalSettings(host);
        onStateChanged?.();
        render();
      });
    }
    backdrop.querySelector('#fd_l2_pos')?.addEventListener('change', (e) => {
      gs.l2Position = e.target.value;
      saveGlobalSettings(host);
      onStateChanged?.();
    });
    backdrop.querySelector('#fd_show_topbar')?.addEventListener('change', (e) => {
      gs.showInputTopbar = e.target.checked;
      saveGlobalSettings(host);
      onStateChanged?.();
    });
    backdrop.querySelector('#fd_hotkeys')?.addEventListener('change', (e) => {
      gs.hotkeysEnabled = e.target.checked;
      saveGlobalSettings(host);
    });
    backdrop.querySelector('#fd_r18_main')?.addEventListener('change', (e) => {
      gs.r18Lock = e.target.checked;
      saveGlobalSettings(host);
      onStateChanged?.();
    });
    backdrop.querySelector('#fd_r18_edge')?.addEventListener('change', (e) => {
      gs.lockEdgeTease = e.target.checked;
      saveGlobalSettings(host);
      onStateChanged?.();
    });

    backdrop.querySelector('#fd_import_area')?.addEventListener('input', (e) => {
      importText = e.target.value;
    });
    backdrop.querySelector('#fd_exp_config')?.addEventListener('click', () => {
      importText = JSON.stringify(exportEngineConfig(gs), null, 2);
      dataNotice = { type: 'ok', msg: '已生成引擎配置 JSON 到下方文本框，请复制保存。' };
      render();
    });
    backdrop.querySelector('#fd_exp_pack')?.addEventListener('click', () => {
      importText = JSON.stringify(exportCustomPack(gs), null, 2);
      dataNotice = { type: 'ok', msg: '已生成自定义卡包 JSON 到下方文本框，请复制保存。' };
      render();
    });
    const applyImportedConfig = (merged) => {
      if (host?.extensionSettings) host.extensionSettings[EXT_KEY] = merged;
      Object.assign(gs, merged);
      saveGlobalSettings(host);
      applyTheme(gs.theme);
      onStateChanged?.();
      pendingImport = null;
      dataNotice = { type: 'ok', msg: '引擎配置导入成功并已立即生效。' };
      render();
    };
    backdrop.querySelector('#fd_imp_config')?.addEventListener('click', () => {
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
        pendingImport = { merged: res.merged, changes, rawText: importText };
        dataNotice = { type: 'err', msg: '检测到外部接口地址将被覆盖，请在下方二次确认。' };
        render();
        return;
      }
      applyImportedConfig(res.merged);
    });
    backdrop.querySelector('#fd_imp_config_confirm')?.addEventListener('click', () => {
      if (!pendingImport) return;
      if (pendingImport.rawText !== importText) {
        pendingImport = null;
        dataNotice = { type: 'err', msg: '导入文本已改动，请重新点击「校验并导入配置」。' };
        render();
        return;
      }
      const { merged } = pendingImport;
      applyImportedConfig(merged);
    });
    backdrop.querySelector('#fd_imp_config_cancel')?.addEventListener('click', () => {
      pendingImport = null;
      dataNotice = { type: 'ok', msg: '已取消导入，未写入任何配置。' };
      render();
    });
    backdrop.querySelector('#fd_imp_pack')?.addEventListener('click', () => {
      const res = validateAndImportPack(importText, gs);
      if (res.ok) {
        gs.customCards = res.customCards;
        gs.customDiceScales = res.customDiceScales;
        saveGlobalSettings(host);
        rebuildRuntimeData?.();
        onStateChanged?.();
        dataNotice = { type: 'ok', msg: `自定义卡包导入成功（${res.customCards.length} 张卡片）。` };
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
          ? { type: 'ok', msg: `已复制脱敏排障报告（${entries.length} 条日志）。` }
          : { type: 'err', msg: '复制失败：当前环境不支持剪贴板，请手动展开日志复制。' };
        render();
      });
      task.catch((err) => reportError('workbench.copyDiagnostics', err));
    });
    backdrop.querySelector('#fd_diag_clear')?.addEventListener('click', () => {
      clearDiagnostics();
      diagNotice = { type: 'ok', msg: '诊断日志已清空。' };
      render();
    });

    const saveDecisionField = (key, value) => {
      gs.decision = gs.decision || {};
      gs.decision[key] = value;
      saveGlobalSettings(host);
      onStateChanged?.();
    };
    backdrop.querySelector('#fd_decision_enabled')?.addEventListener('change', (e) => saveDecisionField('enabled', e.target.checked));
    backdrop.querySelector('#fd_decision_protocol')?.addEventListener('change', (e) => {
      saveDecisionField('protocol', e.target.value);
      saveDecisionField('detectedProtocol', null);
    });
    backdrop.querySelector('#fd_decision_model')?.addEventListener('change', (e) => saveDecisionField('model', e.target.value.trim()));
    backdrop.querySelector('#fd_decision_base')?.addEventListener('change', (e) => {
      saveDecisionField('baseUrl', e.target.value.trim());
      saveDecisionField('detectedProtocol', null);
    });
    backdrop.querySelector('#fd_decision_key')?.addEventListener('change', (e) => saveDecisionField('apiKey', e.target.value));
    backdrop.querySelector('#fd_decision_batch')?.addEventListener('change', (e) => saveDecisionField('batchSize', Number(e.target.value) || 50));
    backdrop.querySelector('#fd_decision_conc')?.addEventListener('change', (e) => saveDecisionField('concurrency', Number(e.target.value) || 2));
    backdrop.querySelector('#fd_decision_interval')?.addEventListener('change', (e) => saveDecisionField('minIntervalMs', Number(e.target.value) || 0));
    backdrop.querySelector('#fd_decision_timeout')?.addEventListener('change', (e) => saveDecisionField('timeoutMs', Number(e.target.value) || 4500));
    backdrop.querySelector('#fd_decision_arc_timeout')?.addEventListener('change', (e) => saveDecisionField('arcTimeoutMs', Number(e.target.value) || 12000));
    backdrop.querySelector('#fd_decision_heat')?.addEventListener('change', (e) => saveDecisionField('highHeatPolicy', e.target.value));
    backdrop.querySelector('#fd_decision_temp')?.addEventListener('change', (e) => saveDecisionField('temperature', Number(e.target.value) || 0.85));
    backdrop.querySelector('#fd_decision_silence')?.addEventListener('change', (e) => saveDecisionField('smartSilence', e.target.checked));
    for (const btn of backdrop.querySelectorAll('[data-fd-daily-selector]')) {
      btn.addEventListener('click', () => {
        gs.dailySelectorMode = btn.getAttribute('data-fd-daily-selector') === 'decision' ? 'decision' : 'random';
        saveGlobalSettings(host);
        onStateChanged?.();
        render();
      });
    }
    backdrop.querySelector('#fd_decision_test')?.addEventListener('click', async () => {
      const draft = {
        ...(gs.decision || {}),
        enabled: true,
        protocol: backdrop.querySelector('#fd_decision_protocol')?.value || 'auto',
        baseUrl: backdrop.querySelector('#fd_decision_base')?.value?.trim() || '',
        apiKey: backdrop.querySelector('#fd_decision_key')?.value || '',
        model: backdrop.querySelector('#fd_decision_model')?.value?.trim() || '',
        timeoutMs: Number(backdrop.querySelector('#fd_decision_timeout')?.value) || Number(gs.decision?.timeoutMs) || 4500,
      };
      decisionTestStatus = '⏳ 正在发起双候选实测...';
      render();
      const res = await testDecisionGateway(draft);
      decisionTestStatus = `${res.message}${res.supportsSilenceGate === false ? '\n（rerank 协议：已自动关闭智能静默门控，仅作相对排序）' : ''}`;
      render();
    });
  }

  function open(tab = 'overview') {
    if (typeof document === 'undefined') return;
    activeTab = tab;
    if (!backdrop) {
      backdrop = document.createElement('div');
      backdrop.className = 'fd-modal-backdrop fd-portal-root';
      document.body.appendChild(backdrop);
    }
    // 可重复打开：仅在未绑定时挂一次 Esc，close() 里解绑以便下次重开重新绑定。
    if (!escapeUnsubscribe) escapeUnsubscribe = bindEscapeToClose(() => Boolean(backdrop), close);
    render();
  }

  return { open, close, render };
}
