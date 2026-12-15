/**
 * 兼容门面：对外保留 v2 的全部导出签名，内部委托 core/schema.js 与 core/store.js。
 * 新代码请直接使用 src/core/*。
 */
import { EXPORT_FILE_PREFIX, EXT_KEY, MAX_HISTORY_ITEMS, MAX_SNAPSHOT_BYTES } from './constants.js';
import { createDefaultGlobalSettings, migrateGlobalSettings, sanitizeGlobalSettingsForExport } from './core/schema.js';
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

export function validateAndImportConfig(rawText, globalSettings) {
  const parsed = validateJsonWithLine(rawText);
  if (!parsed.ok) return parsed;
  const payload = parsed.data;
  if (!payload || payload.schema !== 'fate-director-config-v1' || typeof payload.config !== 'object') {
    return { ok: false, error: 'Schema 不匹配：需要 fate-director-config-v1 且包含 config 对象', line: 1 };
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
  if (errors.length > 0) {
    return { ok: false, error: errors.join('；'), line: 1 };
  }

  const preservedCards = globalSettings.customCards || [];
  const preservedScales = globalSettings.customDiceScales || {};
  const defaults = createDefaultGlobalSettings();
  const next = ensureDefaultsInPlace(JSON.parse(JSON.stringify(c)), defaults);
  next.customCards = preservedCards;
  next.customDiceScales = preservedScales;
  next.showInputTopbar = typeof c.showInputTopbar === 'boolean'
    ? c.showInputTopbar
    : globalSettings?.showInputTopbar !== false;
  // 空密钥/空标头意味着「导出时被剥离」，导入时必须保留本地原值。
  next.writerApi = next.writerApi || {};
  next.writerApi.apiKey = c.writerApi?.apiKey || globalSettings?.writerApi?.apiKey || '';
  next.writerApi.customHeaders = c.writerApi?.customHeaders || globalSettings?.writerApi?.customHeaders || '';
  next.decision = next.decision || {};
  next.decision.apiKey = c.decision?.apiKey || globalSettings?.decision?.apiKey || '';
  // 每渠道 Key 在导出时被清空：导入遇到空值必须保留本地原 Key，绝不清空其他渠道。
  const importedProviderKeys = next.decision.apiKeysByProvider && typeof next.decision.apiKeysByProvider === 'object'
    ? next.decision.apiKeysByProvider
    : {};
  for (const [providerId, localKey] of Object.entries(globalSettings?.decision?.apiKeysByProvider || {})) {
    if (!importedProviderKeys[providerId]) importedProviderKeys[providerId] = localKey;
  }
  next.decision.apiKeysByProvider = importedProviderKeys;
  next.decision.detectedProtocol = globalSettings?.decision?.detectedProtocol || null;
  next.decision.detectedProtocolBaseUrl = globalSettings?.decision?.detectedProtocolBaseUrl || '';
  // 统一走 schema 归一化：导入的 floatingPos / uiDisplayMode 与旧档迁移享受同一套钳位和防自锁。
  return { ok: true, merged: migrateGlobalSettings(next) };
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
  for (let i = 0; i < (payload.customCards || []).length; i++) {
    const card = payload.customCards[i];
    if (!card || typeof card.id !== 'string' || typeof card.moduleId !== 'string' || typeof card.text !== 'string') {
      return { ok: false, error: `customCards[${i}] 缺少必填字段 id / moduleId / text`, line: 1 };
    }
    validatedCards.push({
      id: card.id,
      moduleId: card.moduleId,
      level: ['L1', 'L2', 'L3'].includes(card.level) ? card.level : 'L1',
      mood: card.mood || '轻松',
      subtags: Array.isArray(card.subtags) ? card.subtags : [],
      title: card.title || '自定义指令',
      text: card.text,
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
  };
}
