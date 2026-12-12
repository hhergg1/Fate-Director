import {
  EXT_KEY,
  MAX_HISTORY_ITEMS,
  MAX_SNAPSHOT_BYTES,
  createDefaultGlobalSettings,
  createDefaultChatState,
  createDefaultBlocks,
} from './constants.js';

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
      defVal &&
      typeof defVal === 'object' &&
      !Array.isArray(defVal) &&
      typeof curVal === 'object' &&
      !Array.isArray(curVal)
    ) {
      ensureDefaultsInPlace(curVal, defVal);
    }
  }
  return target;
}

export function getGlobalSettings(host) {
  const store = host?.extensionSettings;
  const defaults = createDefaultGlobalSettings();
  defaults.dice = { visibilityMode: 'visible', followFlavor: true, defaultScaleId: '' };
  defaults.customDiceScales = {};
  defaults.showInputTopbar = true;
  defaults.dailySelectorMode = 'random';
  defaults.rerollOnSwipe = false;
  defaults.arcEngineMode = 'dual_core';
  defaults.decision = {
    enabled: false,
    protocol: 'auto',
    baseUrl: '',
    apiKey: '',
    model: '',
    batchSize: 50,
    concurrency: 2,
    minIntervalMs: 0,
    timeoutMs: 4500,
    arcTimeoutMs: 12000,
    highHeatPolicy: 'fallback_local',
    temperature: 0.85,
    smartSilence: true,
    detectedProtocol: null,
  };
  if (!store) return defaults;
  if (!store[EXT_KEY] || typeof store[EXT_KEY] !== 'object') {
    store[EXT_KEY] = defaults;
  } else {
    const existing = store[EXT_KEY];
    const alreadyMigratedV2 = Boolean(existing?.writerApi?.timeoutMigratedV2);
    const alreadyMigratedV3 = Boolean(existing?.writerApi?.timeoutMigratedV3);
    const alreadyMigratedMaxTokens = Boolean(existing?.architect?.maxTokensMigrated);

    ensureDefaultsInPlace(existing, defaults);

    const api = existing.writerApi;
    if (api && !alreadyMigratedV2) {
      if (Number(api.timeoutMs) !== 0 && (!api.timeoutMs || Number(api.timeoutMs) <= 20000)) {
        api.timeoutMs = 90000;
      }
      api.timeoutMigratedV2 = true;
    }
    // V3：旧版单阶段超时 <= 45s（含 45000）统一放宽到 90s；0 表示不限时，保持不动。
    if (api && !alreadyMigratedV3) {
      const timeout = Number(api.timeoutMs);
      const isUnlimited = api.timeoutMs !== null && api.timeoutMs !== undefined && api.timeoutMs !== '' && timeout === 0;
      if (!isUnlimited && (!Number.isFinite(timeout) || timeout <= 45000)) {
        api.timeoutMs = 90000;
      }
      api.timeoutMigratedV3 = true;
    }

    if (!existing.architect || typeof existing.architect !== 'object') {
      existing.architect = { maxTokens: 0, maxTokensMigrated: true };
    }
    // 旧默认输出上限（1600 / 1800 / 4096）迁移为 0（不限制）。
    if (!alreadyMigratedMaxTokens) {
      const oldMax = Number(existing.architect.maxTokens);
      if (!Number.isFinite(oldMax) || [1600, 1800, 4096].includes(oldMax)) {
        existing.architect.maxTokens = 0;
      }
      existing.architect.maxTokensMigrated = true;
    }

    if (!existing.dice || typeof existing.dice !== 'object') existing.dice = { ...defaults.dice };
    if (existing.dice.visibilityMode !== 'stealth') existing.dice.visibilityMode = 'visible';
    if (existing.dice.followFlavor === undefined) existing.dice.followFlavor = true;
    existing.dice.defaultScaleId = String(existing.dice.defaultScaleId || '');
    if (!existing.customDiceScales || typeof existing.customDiceScales !== 'object' || Array.isArray(existing.customDiceScales)) {
      existing.customDiceScales = {};
    }
    if (typeof existing.showInputTopbar !== 'boolean') existing.showInputTopbar = true;
    if (!['random', 'decision'].includes(existing.dailySelectorMode)) existing.dailySelectorMode = 'random';
    existing.rerollOnSwipe = existing.rerollOnSwipe === true;
    if (!['dual_core', 'decision_fast', 'llm_only', 'mechanical'].includes(existing.arcEngineMode)) {
      existing.arcEngineMode = 'dual_core';
    }
    if (!existing.decision || typeof existing.decision !== 'object' || Array.isArray(existing.decision)) {
      existing.decision = { ...defaults.decision };
    } else {
      for (const [key, def] of Object.entries(defaults.decision)) {
        if (existing.decision[key] === undefined) existing.decision[key] = def;
      }
      if (!['auto', 'state', 'input', 'rerank'].includes(existing.decision.protocol)) existing.decision.protocol = 'auto';
      if (existing.decision.detectedProtocol && !['state', 'input', 'rerank'].includes(existing.decision.detectedProtocol)) {
        existing.decision.detectedProtocol = null;
      }
    }
  }
  return store[EXT_KEY];
}

export function getChatState(host) {
  const meta = host?.chatMetadata;
  const defaults = createDefaultChatState();
  defaults.stagedRoll = null;
  defaults.diceAutoEveryTurn = false;
  defaults.dailyEnabled = true;
  defaults.arcDailyMode = 'coexist_full';
  if (!meta) return defaults;
  if (!meta[EXT_KEY] || typeof meta[EXT_KEY] !== 'object') {
    meta[EXT_KEY] = defaults;
  } else {
    ensureDefaultsInPlace(meta[EXT_KEY], defaults);
    if (!meta[EXT_KEY].blocks || typeof meta[EXT_KEY].blocks !== 'object') {
      meta[EXT_KEY].blocks = createDefaultBlocks();
    }
    if (!Object.prototype.hasOwnProperty.call(meta[EXT_KEY], 'stagedRoll')) meta[EXT_KEY].stagedRoll = null;
    meta[EXT_KEY].diceAutoEveryTurn = meta[EXT_KEY].diceAutoEveryTurn === true;
    meta[EXT_KEY].dailyEnabled = meta[EXT_KEY].dailyEnabled !== false;
    if (!['coexist_full', 'coexist_l1', 'arc_only'].includes(meta[EXT_KEY].arcDailyMode)) {
      meta[EXT_KEY].arcDailyMode = 'coexist_full';
    }
    if (meta[EXT_KEY].stagedRoll && typeof meta[EXT_KEY].stagedRoll === 'object') {
      const staged = meta[EXT_KEY].stagedRoll;
      if (staged.visibility !== 'stealth') staged.visibility = 'visible';
    } else {
      meta[EXT_KEY].stagedRoll = null;
    }
    normalizeActiveArc(meta[EXT_KEY]);
  }
  return meta[EXT_KEY];
}

const normalizedArcObjects = new WeakSet();

function normalizeActiveArc(chatState) {
  const arc = chatState?.activeArc;
  if (!arc || typeof arc !== 'object') {
    if (chatState) chatState.activeArc = null;
    return;
  }
  if (normalizedArcObjects.has(arc)) return;
  normalizedArcObjects.add(arc);
  // 旧版纯向量微表情故事链（pickedVectors）与宏观局势模型不兼容，安全丢弃旧链。
  const firstNode = Array.isArray(arc.nodes) ? arc.nodes[0] : null;
  if (!firstNode || !Array.isArray(firstNode.eventVectors)) {
    chatState.activeArc = null;
    return;
  }
  arc.realHooks = Array.isArray(arc.realHooks) ? arc.realHooks : [];
  arc.plannedTurns = Math.max(0, Number(arc.plannedTurns ?? arc.totalTurns) || 0);
  arc.totalTurns = arc.plannedTurns;
  arc.totalTurnsSpent = Math.max(0, Number(arc.totalTurnsSpent) || 0);
  arc.actIndex = Math.max(1, Number(arc.actIndex) || 1);
  arc.actHistory = Array.isArray(arc.actHistory) ? arc.actHistory.filter((x) => typeof x === 'string').slice(-6) : [];
  arc.usedEventIds = Array.isArray(arc.usedEventIds) ? arc.usedEventIds : [];
  arc.actTitle = String(arc.actTitle || '');
  arc.actPremise = String(arc.actPremise || '');
  arc.alreadyHappened = String(arc.alreadyHappened || '');
  arc.nodes = arc.nodes.map((node, idx) => ({
    ...node,
    index: idx + 1,
    status: node.status === 'done' ? 'done' : 'ready',
    turnsSpent: Math.max(0, Number(node.turnsSpent) || 0),
    suggestedTurns: String(node.suggestedTurns || '1-2'),
    eventVectors: Array.isArray(node.eventVectors) ? node.eventVectors : [],
    situationGoal: String(node.situationGoal || ''),
    exitCriteria: String(node.exitCriteria || ''),
    lastJudge: node.lastJudge || null,
  }));
  arc.totalStages = arc.nodes.length;
  arc.isFinalAct = Boolean(arc.isFinalAct) || (arc.plannedTurns > 0 && arc.plannedTurns - arc.totalTurnsSpent <= 8);
  arc.pacingMode = ['ai_judge', 'fixed_turns', 'manual', 'decision_judge'].includes(arc.pacingMode) ? arc.pacingMode : 'fixed_turns';
  arc.bgStatus = 'idle';
  arc.bgStatusText = '';
  arc.paused = arc.paused === true;
  arc.isFadingOut = Boolean(arc.isFadingOut);
  arc.debug = arc.debug && typeof arc.debug === 'object'
    ? arc.debug
    : { lastRawPreview: '', lastError: '' };
}

export function saveGlobalSettings(host) {
  try {
    host?.saveSettingsDebounced?.();
  } catch (err) {
    console.warn('[FateDirector] saveSettingsDebounced failed:', err);
  }
}

export function saveChatState(host) {
  try {
    if (typeof host?.saveMetadata === 'function') {
      return host.saveMetadata();
    }
    if (typeof host?.saveMetadataDebounced === 'function') {
      return host.saveMetadataDebounced();
    }
  } catch (err) {
    console.warn('[FateDirector] saveMetadata failed:', err);
  }
  return undefined;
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
  return compact;
}

export function readFloorSnapshot(msg) {
  return msg?.extra?.[EXT_KEY] || null;
}

export function exportEngineConfig(globalSettings) {
  const { customCards, customDiceScales, ...engineOnly } = globalSettings;
  // 所有密钥与自定义标头仅保存在本地，导出时永远剥离；导入空值时保留本地原值。
  engineOnly.writerApi = { ...(engineOnly.writerApi || {}), apiKey: '', customHeaders: '' };
  engineOnly.decision = { ...(engineOnly.decision || {}), apiKey: '' };
  return {
    schema: 'fate-director-config-v1',
    exportedAt: new Date().toISOString(),
    config: engineOnly,
  };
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
  next.writerApi = next.writerApi || {};
  next.writerApi.apiKey = c.writerApi?.apiKey || globalSettings?.writerApi?.apiKey || '';
  next.writerApi.customHeaders = c.writerApi?.customHeaders || globalSettings?.writerApi?.customHeaders || '';
  next.decision = next.decision || {};
  next.decision.apiKey = c.decision?.apiKey || globalSettings?.decision?.apiKey || '';
  next.decision.detectedProtocol = globalSettings?.decision?.detectedProtocol || null;
  next.decision.detectedProtocolBaseUrl = globalSettings?.decision?.detectedProtocolBaseUrl || '';
  return { ok: true, merged: next };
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
      ...(Array.isArray(card.context_req) ? { context_req: card.context_req } : {}),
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
