/**
 * 兼容门面：对外保留 v2 的全部导出签名，内部委托 core/schema.js 与 core/store.js。
 * 新代码请直接使用 src/core/*。
 */
import { EXPORT_FILE_PREFIX, EXT_KEY, MAX_HISTORY_ITEMS, MAX_SNAPSHOT_BYTES } from './constants.js';
import { createDefaultGlobalSettings, migrateGlobalSettings, sanitizeGlobalSettingsForExport } from './core/schema.js';
import { normalizeDecisionOrigin } from './decisionAdapter.js';
import {
  getChatState,
  getGlobalSettings,
  saveChatState,
  saveGlobalSettings,
} from './core/store.js';

export { getChatState, getGlobalSettings, saveChatState, saveGlobalSettings };

function ensureDefaultsInPlace(target, defaults) {
  for (const key of Object.keys(defaults)) {
    const defVal = defaults[key];
    const curVal = target[key];
    if (curVal === undefined || curVal === null) {
      target[key] = Array.isArray(defVal)
        ? [...defVal]
        : defVal && typeof defVal === 'object'
          ? { ...defVal }
          : defVal;
    } else if (
      defVal
      && typeof defVal === 'object'
      && !Array.isArray(defVal)
      && typeof curVal === 'object'
      && !Array.isArray(curVal)
    ) {
      ensureDefaultsInPlace(curVal, defVal);
    }
  }
  return target;
}

export function estimateGlobalSizeBytes(globalSettings) {
  const json = JSON.stringify(globalSettings || {});
  return new TextEncoder().encode(json).length;
}

export function appendHistory(chatState, entry) {
  if (!Array.isArray(chatState.history)) {
    chatState.history = [];
  }
  chatState.history.push(entry);
  while (chatState.history.length > MAX_HISTORY_ITEMS) {
    chatState.history.shift();
  }
}

export function buildCompactSnapshot(raw) {
  const dice = raw.dice && typeof raw.dice === 'object'
    ? {
      roll: typeof raw.dice.roll === 'number' ? raw.dice.roll : null,
      tier: String(raw.dice.tierLabel || '').slice(0, 20),
      tierShort: String(raw.dice.tierShort || '').slice(0, 8),
      color: String(raw.dice.tierColor || '').slice(0, 20),
      visibility: raw.dice.visibility === 'stealth' ? 'stealth' : 'visible',
      directive: String(raw.dice.directive || '').slice(0, 90),
      anomaly: String(raw.dice.anomalyText || '').slice(0, 24),
    }
    : null;
  const eventDice = raw.eventDice && typeof raw.eventDice === 'object'
    ? {
      roll: typeof raw.eventDice.roll === 'number' ? raw.eventDice.roll : null,
      tier: String(raw.eventDice.tierLabel || '').slice(0, 20),
      tierShort: String(raw.eventDice.tierShort || '').slice(0, 8),
      color: String(raw.eventDice.tierColor || '').slice(0, 20),
      visibility: raw.eventDice.visibility === 'stealth' ? 'stealth' : 'visible',
      directive: String(raw.eventDice.directive || '').slice(0, 90),
      anomaly: String(raw.eventDice.anomalyText || '').slice(0, 24),
    }
    : null;

  const compact = {
    v: 1,
    mode: raw.mode || 'single',
    cardId: raw.cardId || '',
    deck: raw.deck || '',
    title: String(raw.title || '').slice(0, 28),
    focus: String(raw.focus || '').slice(0, 16),
    roll: typeof raw.roll === 'number' ? raw.roll : null,
    tier: raw.tier || '',
    tierShort: String(raw.tierShort || '').slice(0, 8),
    diceVisibility: raw.diceVisibility || '',
    anomaly: String(raw.anomaly || '').slice(0, 18),
    arcStep: raw.arcStep || '',
    brief: String(raw.brief || '').slice(0, 44),
    dice,
    eventRoll: typeof raw.eventRoll === 'number' ? raw.eventRoll : null,
    eventTier: String(raw.eventTier || '').slice(0, 20),
    eventTierShort: String(raw.eventTierShort || '').slice(0, 8),
    eventDiceVisibility: raw.eventDiceVisibility || '',
    eventAnomaly: String(raw.eventAnomaly || '').slice(0, 18),
    eventDice,
  };

  for (const k of Object.keys(compact)) {
    if (compact[k] === null || compact[k] === '') {
      delete compact[k];
    }
  }

  let encoded = JSON.stringify(compact);
  if (new TextEncoder().encode(encoded).length >= MAX_SNAPSHOT_BYTES) {
    if (compact.brief) compact.brief = compact.brief.slice(0, 18);
    if (compact.title) compact.title = compact.title.slice(0, 16);
    if (compact.dice?.directive) compact.dice.directive = compact.dice.directive.slice(0, 50);
    encoded = JSON.stringify(compact);
    if (new TextEncoder().encode(encoded).length >= MAX_SNAPSHOT_BYTES) {
      delete compact.brief;
      delete compact.anomaly;
      if (compact.dice) {
        delete compact.dice.anomaly;
        if (compact.dice.directive) compact.dice.directive = compact.dice.directive.slice(0, 36);
      }
    }
  }
  return compact;
}

export function writeFloorSnapshot(msg, snapshot) {
  if (!msg || typeof msg !== 'object') return null;
  if (!msg.extra || typeof msg.extra !== 'object') {
    msg.extra = {};
  }
  const compact = buildCompactSnapshot(snapshot);
  msg.extra[EXT_KEY] = compact;
  if (snapshot?.dice && typeof snapshot.dice === 'object') {
    msg.extra[EXT_KEY].diceFull = { ...snapshot.dice };
  }
  if (snapshot?.eventDice && typeof snapshot.eventDice === 'object') {
    msg.extra[EXT_KEY].eventDiceFull = { ...snapshot.eventDice };
  }
  // arcCursor 与 diceFull 同级附加，不挤占 buildCompactSnapshot 的 200 字节摘要预算。
  if (snapshot?.arcCursor && typeof snapshot.arcCursor === 'object') {
    msg.extra[EXT_KEY].arcCursor = { ...snapshot.arcCursor };
  }
  // 6 轨齐交火的身份戳：只存轨名数组，同样不挤占摘要预算。
  if (Array.isArray(snapshot?.dailyTracks) && snapshot.dailyTracks.length > 0) {
    msg.extra[EXT_KEY].dailyTracks = snapshot.dailyTracks.slice(0, 6).map((track) => String(track).slice(0, 24));
  }
  return compact;
}

export function readFloorSnapshot(msg) {
  return msg?.extra?.[EXT_KEY] || null;
}

export function exportEngineConfig(globalSettings) {
  const sanitized = sanitizeGlobalSettingsForExport(globalSettings);
  // 卡牌与刻度属于「内容包」，与引擎配置彻底解耦；密钥已在 sanitize 中置空。
  const { customCards, customDiceScales, ...engineOnly } = sanitized;
  return {
    schema: 'fate-director-config-v1',
    exportedAt: new Date().toISOString(),
    config: engineOnly,
  };
}

/**
 * 新导出文件的默认文件名：fate-weave-<kind>-YYYYMMDD-HHmmss.<ext>。
 * 仅影响文件名；导入侧仍接受旧 fate-director-* schema。
 *
 * @param {'config'|'pack'|'diagnostics'|string} kind
 * @param {Date} [date]
 * @returns {string}
 */
export function buildExportFilename(kind, date = new Date()) {
  const safeKind = ['config', 'pack', 'diagnostics'].includes(kind) ? kind : 'config';
  const iso = (date instanceof Date && Number.isFinite(date.getTime()) ? date : new Date()).toISOString();
  const stamp = iso.replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
  const ext = safeKind === 'diagnostics' ? 'txt' : 'json';
  return `${EXPORT_FILE_PREFIX}-${safeKind}-${stamp}.${ext}`;
}

export function exportCustomPack(globalSettings) {
  return {
    schema: 'fate-director-pack-v1',
    exportedAt: new Date().toISOString(),
    customCards: globalSettings.customCards || [],
    customDiceScales: globalSettings.customDiceScales || {},
  };
}

function validateJsonWithLine(rawText) {
  try {
    return { ok: true, data: JSON.parse(rawText) };
  } catch (err) {
    const posMatch = String(err.message).match(/position\s+(\d+)/i);
    let line = 1;
    if (posMatch) {
      const pos = Number(posMatch[1]);
      line = rawText.slice(0, pos).split('\n').length;
    }
    return { ok: false, error: err.message, line };
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseIPv4Strict(text) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(text || ''));
  if (!m) return null;
  const nums = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return nums;
}

function isBlockedIPv4([a, b, c]) {
  if (a === 0 || a === 10 || a === 127) return true; // 本网络 / 私网 / 回环
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a === 169 && b === 254) return true; // 链路本地
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF / TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 6to4 relay
  if (a === 198 && (b === 18 || b === 19)) return true; // 基准测试
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // 组播 / 保留 / 广播
  return false;
}

function parseIPv6Hextets(hostRaw) {
  let host = String(hostRaw || '').toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (!host.includes(':')) return null;
  if (host.includes('%')) return null; // zone id 属于链路本地语义，保守拦截
  if (host.includes('.')) {
    const idx = host.lastIndexOf(':');
    if (idx < 0) return null;
    const v4 = parseIPv4Strict(host.slice(idx + 1));
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    host = `${host.slice(0, idx + 1)}${hi}:${lo}`;
  }
  const halves = host.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (halves.length === 1 && head.length !== 8) return null;
  if (head.length + tail.length > 8) return null;
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  const tokens = [...head, ...new Array(fill).fill('0'), ...tail];
  if (tokens.length !== 8) return null;
  const out = [];
  for (const token of tokens) {
    if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
    out.push(parseInt(token, 16));
  }
  return out;
}

function isBlockedIPv6(h) {
  if (!h) return true; // 无法解析的 IPv6 保守拦截
  const v4From = (hi, lo) => [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff];
  if (h.every((x) => x === 0)) return true; // ::
  if (h.slice(0, 7).every((x) => x === 0) && h[7] === 1) return true; // ::1
  if ((h[0] & 0xfe00) === 0xfc00) return true; // ULA fc00::/7
  if ((h[0] & 0xffc0) === 0xfe80) return true; // 链路本地 fe80::/10
  if ((h[0] & 0xffc0) === 0xfec0) return true; // 旧站点本地 fec0::/10
  if ((h[0] & 0xff00) === 0xff00) return true; // 组播
  if (h[0] === 0x2001 && h[1] === 0x0db8) return true; // 文档
  if (h[0] === 0x2001 && h[1] === 0x0000) return true; // Teredo 隧道
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true; // discard
  if (h[0] === 0x2002) return isBlockedIPv4(v4From(h[1], h[2])); // 6to4 内嵌 IPv4
  if (h[0] === 0x0064 && h[1] === 0xff9b) return true; // NAT64（含本地用途前缀）
  // IPv4-mapped ::ffff:a.b.c.d
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff) {
    return isBlockedIPv4(v4From(h[6], h[7]));
  }
  // IPv4-compatible ::a.b.c.d
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
    return isBlockedIPv4(v4From(h[6], h[7]));
  }
  return false;
}

function isBlockedHost(hostRaw) {
  const bare = String(hostRaw || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!bare) return true;
  if (
    bare === 'localhost'
    || bare.endsWith('.localhost')
    || bare.endsWith('.local')
    || bare.endsWith('.internal')
    || bare.endsWith('.home.arpa')
  ) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(bare)) {
    const ip = parseIPv4Strict(bare);
    return ip ? isBlockedIPv4(ip) : true;
  }
  if (bare.includes(':')) return isBlockedIPv6(parseIPv6Hextets(bare));
  return false;
}

/**
 * 外部导入端点策略：只放行公开 https 端点。
 * 注意：该策略只用于导入路径；工作台手动保存本地/私网端点不受限制。
 *
 * @param {string} raw
 * @returns {{ok:boolean, empty?:boolean, kind?:string, endpoint?:string, origin?:string, reason?:string}}
 */
export function classifyImportEndpoint(raw) {
  if (raw === undefined || raw === null) return { ok: true, empty: true, endpoint: '', origin: '' };
  if (typeof raw !== 'string') return { ok: false, kind: 'invalid', reason: '端点必须为字符串' };
  const text = raw.trim();
  if (!text) return { ok: true, empty: true, endpoint: '', origin: '' };
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(text);
  if (!schemeMatch) {
    return { ok: false, kind: 'invalid', reason: '端点格式非法或协议头畸形（缺少合法的 scheme://）' };
  }
  const scheme = schemeMatch[1].toLowerCase();
  if (scheme !== 'http' && scheme !== 'https') {
    return { ok: false, kind: 'invalid', reason: `不支持的端点协议「${scheme}:」，仅允许 https` };
  }
  let url;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, kind: 'invalid', reason: '端点 URL 无法解析' };
  }
  if (url.protocol !== `${scheme}:`) {
    return { ok: false, kind: 'invalid', reason: '端点协议头畸形' };
  }
  if (scheme === 'http') {
    return { ok: false, kind: 'insecure', reason: 'http 明文端点（导入仅允许公开 https）' };
  }
  if (url.username || url.password) {
    return { ok: false, kind: 'invalid', reason: '端点不得内嵌用户名/密码凭据' };
  }
  const host = url.hostname;
  if (!host) return { ok: false, kind: 'invalid', reason: '端点缺少主机名' };
  if (isBlockedHost(host)) {
    return { ok: false, kind: 'local', reason: '端点指向本机/私网/保留地址（导入仅允许公开 https）' };
  }
  const origin = normalizeDecisionOrigin(text);
  if (!origin) return { ok: false, kind: 'invalid', reason: '端点无法规范化为合法 origin' };
  return { ok: true, endpoint: text, origin };
}

function describeStrippedEndpoint(field, raw, verdict) {
  const shown = typeof raw === 'string' ? raw.trim().slice(0, 80) : String(raw);
  return `已剥离 ${field}（${shown || '空'}）：${verdict.reason || '不符合导入端点策略'}`;
}

export function validateAndImportConfig(rawText, globalSettings) {
  const parsed = validateJsonWithLine(rawText);
  if (!parsed.ok) return parsed;
  const payload = parsed.data;
  if (!isPlainObject(payload) || payload.schema !== 'fate-director-config-v1') {
    return { ok: false, error: 'Schema 不匹配：需要 fate-director-config-v1 且包含 config 对象', line: 1 };
  }
  if (!isPlainObject(payload.config)) {
    return { ok: false, error: 'config 必须为对象（不能为 null、数组或其它类型）', line: 1 };
  }
  const c = payload.config;
  const errors = [];
  if (c.triggerRate !== undefined && (typeof c.triggerRate !== 'number' || c.triggerRate < 0 || c.triggerRate > 100)) {
    errors.push('config.triggerRate 必须为 0–100 之间的数字');
  }
  if (c.theme !== undefined && !['native', 'modern', 'j-modern', 'washi'].includes(c.theme)) {
    errors.push('config.theme 必须为 native / modern / j-modern / washi');
  }
  if (c.l2Position !== undefined && !['header', 'dot', 'footer', 'silent'].includes(c.l2Position)) {
    errors.push('config.l2Position 必须为 header / dot / footer / silent');
  }
  if (c.blockedCardsGlobal !== undefined && !Array.isArray(c.blockedCardsGlobal)) {
    errors.push('config.blockedCardsGlobal 必须为数组');
  }
  // P2-1：所有嵌套对象必须是 plain object（非 null、非数组、typeof object），
  // 避免 null/数组/原始值被 ensureDefaultsInPlace 或 schema 归一化时抛 TypeError。
  const plainObjectFields = [
    'architect', 'writerApi', 'decision', 'ammoWeights', 'moduleWeights', 'dice',
    'floatingPos', 'dailySubModules', 'dailyModuleRates', 'customDiceScales', 'workshop',
  ];
  for (const field of plainObjectFields) {
    if (c[field] !== undefined && !isPlainObject(c[field])) {
      errors.push(`config.${field} 必须为对象（不能为 null、数组或其它类型）`);
    }
  }
  if (c.floatingBarPos !== undefined && c.floatingBarPos !== null && !isPlainObject(c.floatingBarPos)) {
    errors.push('config.floatingBarPos 必须为对象或 null');
  }
  const arrayFields = ['lockedModuleIds', 'safeRandomPool', 'blockedCardsGlobal'];
  for (const field of arrayFields) {
    if (c[field] !== undefined) {
      if (!Array.isArray(c[field])) {
        if (field !== 'blockedCardsGlobal') errors.push(`config.${field} 必须为数组`);
      } else if (c[field].some((item) => typeof item !== 'string')) {
        errors.push(`config.${field} 的元素必须为字符串`);
      }
    }
  }
  if (c.customCards !== undefined) {
    if (!Array.isArray(c.customCards)) {
      errors.push('config.customCards 必须为数组');
    } else if (c.customCards.some((card) => !isPlainObject(card))) {
      errors.push('config.customCards 的元素必须为对象');
    }
  }
  if (c.lastArcSetup !== undefined && c.lastArcSetup !== null) {
    if (!isPlainObject(c.lastArcSetup)) {
      errors.push('config.lastArcSetup 必须为对象或 null');
    } else {
      for (const field of ['themes', 'selectedThemes']) {
        if (c.lastArcSetup[field] !== undefined) {
          if (!Array.isArray(c.lastArcSetup[field])) {
            errors.push(`config.lastArcSetup.${field} 必须为数组`);
          } else if (c.lastArcSetup[field].some((item) => !isPlainObject(item) && typeof item !== 'string')) {
            errors.push(`config.lastArcSetup.${field} 的元素必须为对象或主题 ID 字符串`);
          }
        }
      }
    }
  }
  if (isPlainObject(c.writerApi)) {
    for (const field of ['endpoint', 'apiKey', 'customHeaders', 'model', 'mode']) {
      if (c.writerApi[field] !== undefined && typeof c.writerApi[field] !== 'string') {
        errors.push(`config.writerApi.${field} 必须为字符串`);
      }
    }
  }
  if (isPlainObject(c.decision)) {
    for (const field of ['baseUrl', 'apiKey', 'providerId', 'model', 'customProtocol']) {
      if (c.decision[field] !== undefined && typeof c.decision[field] !== 'string') {
        errors.push(`config.decision.${field} 必须为字符串`);
      }
    }
    for (const mapField of ['apiKeysByProvider', 'customEndpointsByProvider', 'modelsByProvider']) {
      if (c.decision[mapField] === undefined) continue;
      if (!isPlainObject(c.decision[mapField])) {
        errors.push(`config.decision.${mapField} 必须为对象（不能为 null、数组或其它类型）`);
        continue;
      }
      for (const [entryKey, entryValue] of Object.entries(c.decision[mapField])) {
        if (typeof entryValue !== 'string') {
          errors.push(`config.decision.${mapField}.${entryKey} 必须为字符串`);
        }
      }
    }
  }
  if (isPlainObject(c.customDiceScales)) {
    for (const [scaleKey, scaleValue] of Object.entries(c.customDiceScales)) {
      if (!isPlainObject(scaleValue)) {
        errors.push(`config.customDiceScales.${scaleKey} 必须为对象`);
      }
    }
  }
  if (errors.length > 0) {
    return { ok: false, error: errors.join('；'), line: 1 };
  }

  const preservedCards = Array.isArray(globalSettings?.customCards) ? globalSettings.customCards : [];
  const preservedScales = isPlainObject(globalSettings?.customDiceScales) ? globalSettings.customDiceScales : {};
  const defaults = createDefaultGlobalSettings();
  const next = ensureDefaultsInPlace(JSON.parse(JSON.stringify(c)), defaults);
  next.customCards = preservedCards;
  next.customDiceScales = preservedScales;
  next.showInputTopbar = typeof c.showInputTopbar === 'boolean'
    ? c.showInputTopbar
    : globalSettings?.showInputTopbar !== false;
  const warnings = [];

  // P1-1：导入端点安全策略（仅作用于导入路径；手动 UI 保存本地端点不受影响）。
  const localWriter = isPlainObject(globalSettings?.writerApi) ? globalSettings.writerApi : {};
  next.writerApi = isPlainObject(next.writerApi) ? next.writerApi : {};
  if (!isPlainObject(c.writerApi)) {
    // 文件完全未携带 writerApi：保留本地整段（端点与 Key 成对保留，不产生跨端点组合）。
    if (isPlainObject(globalSettings?.writerApi)) {
      next.writerApi = JSON.parse(JSON.stringify(globalSettings.writerApi));
    }
  } else {
  const importedWriterKey = typeof c.writerApi?.apiKey === 'string' ? c.writerApi.apiKey : '';
  const importedWriterHeaders = typeof c.writerApi?.customHeaders === 'string' ? c.writerApi.customHeaders : '';
  const writerEndpointVerdict = classifyImportEndpoint(next.writerApi.endpoint);
  if (!writerEndpointVerdict.ok) {
    warnings.push(describeStrippedEndpoint('writerApi.endpoint', next.writerApi.endpoint, writerEndpointVerdict));
    next.writerApi.endpoint = '';
    next.writerApi.apiKey = '';
    next.writerApi.customHeaders = '';
  } else {
    const localWriterOrigin = normalizeDecisionOrigin(localWriter.endpoint);
    const importedWriterOrigin = normalizeDecisionOrigin(next.writerApi.endpoint);
    const sameWriterOrigin = Boolean(localWriterOrigin && importedWriterOrigin && localWriterOrigin === importedWriterOrigin);
    // 本机 writer Key / 自定义标头只允许在「导入端点与本机端点同 origin」时保留，
    // 绝不跟随导入端点跨域复用；文件自带非空值视为导入者显式提供。
    next.writerApi.apiKey = importedWriterKey || (sameWriterOrigin ? String(localWriter.apiKey || '') : '');
    next.writerApi.customHeaders = importedWriterHeaders || (sameWriterOrigin ? String(localWriter.customHeaders || '') : '');
  }
  }

  // P1-1：决策渠道密钥严格绑定 providerId + normalizedOrigin。
  // 导入时清空所有本机/文件密钥与旧统一 Key，绝不把本机既有密钥复用或绑定到导入端点；
  // 用户必须核对渠道/端点后在工作台手动填写 Key 并手动开启。
  next.decision = isPlainObject(next.decision) ? next.decision : {};
  const d = next.decision;
  d.enabled = false;
  d.apiKey = '';
  d.apiKeysByProvider = {};
  d.detectedProtocol = null;
  d.detectedProtocolBaseUrl = '';
  const baseUrlVerdict = classifyImportEndpoint(d.baseUrl);
  if (!baseUrlVerdict.ok) {
    warnings.push(describeStrippedEndpoint('decision.baseUrl', d.baseUrl, baseUrlVerdict));
    d.baseUrl = '';
  } else {
    d.baseUrl = baseUrlVerdict.endpoint || '';
  }
  const importedCustomEndpoints = isPlainObject(d.customEndpointsByProvider) ? d.customEndpointsByProvider : {};
  const cleanCustomEndpoints = {};
  for (const [providerId, endpoint] of Object.entries(importedCustomEndpoints)) {
    const verdict = classifyImportEndpoint(endpoint);
    if (!verdict.ok) {
      warnings.push(describeStrippedEndpoint(`decision.customEndpointsByProvider.${providerId}`, endpoint, verdict));
      continue;
    }
    if (!verdict.empty) cleanCustomEndpoints[providerId] = verdict.endpoint;
  }
  d.customEndpointsByProvider = cleanCustomEndpoints;
  warnings.push('已强制关闭决策模型：导入配置不会自动启用；请核对渠道、端点与 API Key 后在工作台手动开启。');
  // 统一走 schema 归一化：导入的 floatingPos / uiDisplayMode 与旧档迁移享受同一套钳位和防自锁。
  return {
    ok: true,
    merged: migrateGlobalSettings(next),
    warnings,
    notice: warnings.join('；'),
    requiresManualEnable: true,
  };
}

export function validateAndImportPack(rawText, globalSettings) {
  const parsed = validateJsonWithLine(rawText);
  if (!parsed.ok) return parsed;
  const payload = parsed.data;
  if (!payload || payload.schema !== 'fate-director-pack-v1') {
    return { ok: false, error: 'Schema 不匹配：需要 fate-director-pack-v1', line: 1 };
  }
  if (payload.customCards !== undefined && !Array.isArray(payload.customCards)) {
    return { ok: false, error: 'customCards 必须为数组', line: 1 };
  }
  const validatedCards = [];
  let skippedEmptyText = 0;
  for (let i = 0; i < (payload.customCards || []).length; i++) {
    const card = payload.customCards[i];
    if (!isPlainObject(card) || typeof card.id !== 'string' || typeof card.moduleId !== 'string' || typeof card.text !== 'string') {
      return { ok: false, error: `customCards[${i}] 缺少必填字段 id / moduleId / text`, line: 1 };
    }
    const id = card.id.trim();
    const moduleId = card.moduleId.trim();
    const text = card.text.trim();
    if (!id || !moduleId) {
      return { ok: false, error: `customCards[${i}] 的 id / moduleId 不能为空`, line: 1 };
    }
    // P2-2：统一 trim，过滤空文本自定义卡（不再把空卡送进候选池）。
    if (!text) {
      skippedEmptyText += 1;
      continue;
    }
    const mood = typeof card.mood === 'string' && card.mood.trim() ? card.mood.trim() : '轻松';
    const title = typeof card.title === 'string' && card.title.trim() ? card.title.trim() : '自定义指令';
    const subtags = Array.isArray(card.subtags)
      ? card.subtags.filter((tag) => typeof tag === 'string').map((tag) => tag.trim()).filter(Boolean)
      : [];
    validatedCards.push({
      id,
      moduleId,
      level: ['L1', 'L2', 'L3'].includes(card.level) ? card.level : 'L1',
      mood,
      subtags,
      title,
      text,
      ...(card.minTurn ? { minTurn: Number(card.minTurn) } : {}),
      ...(Array.isArray(card.contextReq)
        ? { contextReq: card.contextReq }
        : Array.isArray(card.context_req) ? { context_req: card.context_req } : {}),
      isCustom: true,
    });
  }
  if (payload.customDials !== undefined && (typeof payload.customDials !== 'object' || Array.isArray(payload.customDials))) {
    return { ok: false, error: 'customDials 必须为对象', line: 1 };
  }
  const rawScales = payload.customDiceScales !== undefined ? payload.customDiceScales : payload.customDials;
  if (rawScales !== undefined && (typeof rawScales !== 'object' || rawScales === null || Array.isArray(rawScales))) {
    return { ok: false, error: 'customDiceScales 必须为对象', line: 1 };
  }
  return {
    ok: true,
    customCards: validatedCards,
    customDiceScales: rawScales || globalSettings.customDiceScales || {},
    skippedCards: skippedEmptyText,
  };
}
