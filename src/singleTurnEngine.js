import { MODULE_ORDER, normalizeAudienceMode } from './constants.js';
import { checkItemEligibility } from './contextProbe.js';
import { getDecisionConfig, isDecisionAvailable, scoreCandidates } from './decisionGateway.js';
import {
  computeCardWeight,
  isPhaseAllowed,
  phaseGate,
  stratifiedDecisionSample,
} from './scheduling.js';
import {
  NOISE_CANDIDATE_TEXT,
  SILENCE_CANDIDATE_TEXT,
  buildSchedulingContext,
  detectContextSignal,
  drawFromShuffleBag,
  getEffectiveModuleWeights,
  isItemEligibleForTurn,
  normalizeNegativeRatio,
  pickForeshadowBranch,
  pickGravityFocus,
  planDailyLocal,
  resolveEffectiveTurnPolarity,
  resolveLens,
  rollTurnPolarity,
} from './dailyDiversification.js';

/** 模块权重既可能是 'off/x1/x2/x3/blocked' 状态串，也可能是数字权重。 */
function weightOf(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.max(0, value) : 0;
  if (value === 'x3') return 3;
  if (value === 'x2') return 2;
  if (value === 'x1') return 1;
  return 0;
}

/**
 * 全域域绑定（Domain Binding）：由「当前启用的题材模块」推导本轮可用的语义域。
 *
 * - activeModules：权重 > 0 且未被屏蔽的模块 id；
 * - activeDomains：这些模块覆盖的域（life / romance / social / world）；
 * - isPureSolo：只启用 `solo_ambient` 的纯单人独处态，此时多人模板 / 意象必须被挡掉。
 *
 * @param {Record<string, string|number>} moduleWeights chatState.blocks 或自定义权重表
 * @param {string[]|Set<string>} [blockedModules] 额外屏蔽列表（'blocked' 状态会自动计入）
 * @returns {{ activeModules: string[], activeDomains: string[], isPureSolo: boolean }}
 */
export function resolveActiveDomains(moduleWeights = {}, blockedModules = [], modules = null) {
  const blocked = new Set(blockedModules || []);
  const activeModules = [];
  const activeDomains = new Set();
  const allowSoloIds = new Set();
  // runtimeData.singleTurnPool.modules 可能含官方模块、旧 customCards 归属模块与工坊自定义大类。
  // 未传入时退回官方静态 MODULE_ORDER，保持纯函数与旧测试调用兼容。
  const catalog = Array.isArray(modules) && modules.length > 0 ? modules : MODULE_ORDER;
  for (const mod of catalog) {
    if (!mod || !mod.id) continue;
    if (blocked.has(mod.id)) continue;
    const state = moduleWeights?.[mod.id];
    if (state === 'blocked') continue;
    if (weightOf(state) <= 0) continue;
    activeModules.push(mod.id);
    if (mod.allowSolo === true) allowSoloIds.add(mod.id);
    const domains = Array.isArray(mod.domains) && mod.domains.length > 0
      ? mod.domains
      : (mod.domain ? [mod.domain] : []);
    for (const domain of domains) {
      if (typeof domain === 'string' && domain) activeDomains.add(domain);
    }
  }
  // 纯单人独处态：solo_ambient 开启，且其余同时启用的自建大类都声明了 allowSolo。
  // 未声明 allowSolo 的模块会打破纯单人态（保持旧行为）；仅 solo_ambient 独启也保持旧行为。
  const isPureSolo = activeModules.includes('solo_ambient')
    && activeModules.every((id) => id === 'solo_ambient' || allowSoloIds.has(id));
  return { activeModules, activeDomains: [...activeDomains], isPureSolo };
}

/**
 * 带题材安全锁的域上下文：锁开启时把锁单并入屏蔽列表，
 * 使被锁题材对应的槽位 / 熔炉 / 伏笔 / 减法 / 错频在运行时同步静音。
 * 纯读：绝不修改 chatState.blocks 或全局设置。
 *
 * @param {object} globalSettings
 * @param {object} chatState
 * @returns {{ activeModules: string[], activeDomains: string[], isPureSolo: boolean }}
 */
export function resolveDomainContext(globalSettings, chatState, runtimeOrModules = null) {
  const locked = globalSettings?.moduleLockEnabled === false ? [] : (globalSettings?.lockedModuleIds || []);
  const modules = Array.isArray(runtimeOrModules)
    ? runtimeOrModules
    : (runtimeOrModules?.singleTurnPool?.modules || null);
  return resolveActiveDomains(chatState?.blocks || {}, locked, modules);
}


/**
 * 纯无状态预抽：复用完整调度权重（阶段游标 / 三层母题衰减 / 氛围惯性 / 独处路由 / 副透镜）
 * 抽一张「下轮日常卡」，**绝不写任何状态**（不推进游标、不写冷却、不碰 lastTurnReport / history）。
 * 传入 excludeCardId 可保证连续重抽每次必换新卡。
 */
export function previewNextDailyCue(chatState, globalSettings, runtimeData, options = {}) {
  const rng = options.rng || Math.random;
  const probe = options.probe || {
    turnCount: Array.isArray(chatState?.history) ? chatState.history.length : 0,
    isGroup: false,
    npcCount: null,
    affinityTier: null,
    lastUserIndex: -1,
    lastUserText: '',
    lastUserHash: '',
  };
  const decision = planSingleTurn(chatState, globalSettings, runtimeData, probe, {
    rng,
    forceTrigger: true,
    noSeeds: true,
    valveMode: options.valveMode || 'open',
    excludeCardIds: options.excludeCardId ? [options.excludeCardId] : (Array.isArray(options.excludeCardIds) ? options.excludeCardIds : null),
    excludeContrastId: options.excludeContrastId || null,
    crossPoolBorrow: options.crossPoolBorrow === true,
    onlyModuleId: options.onlyModuleId || '',
    // 手抽永远要有可见结果：6 轨全未中时按概率加权保底抽中 1 轨。
    guarantee: true,
  });
  if (!decision?.triggered) return null;
  return {
    cardId: decision.cardId || '',
    title: decision.title || '',
    moduleId: decision.moduleId || '',
    moduleName: decision.moduleName || '',
    moduleIcon: decision.moduleIcon || '🃏',
    cue: decision.cueText || '',
    cueText: decision.cueText || '',
    items: Array.isArray(decision.items) ? decision.items : [],
    intensity: decision.level || 'L1',
    mood: decision.mood || '',
    lens: decision.lens || null,
    templateText: decision.kind === 'slot' ? (decision.cueText || '') : '',
    mode: decision.kind || 'card',
    motifs: Array.isArray(decision.motifs) ? decision.motifs : [],
    phase: decision.phase || null,
    focus: decision.focus || '',
    contrast: decision.contrast || null,
    subtraction: decision.subtraction || null,
    foreshadow: decision.foreshadow || null,
    turnPolarity: decision.turnPolarity ?? null,
    requestedPolarity: decision.requestedPolarity ?? null,
    audienceMode: decision.audienceMode ?? null,
    activeForeshadowing: chatState?.activeForeshadowing || null,
    rolledAt: Date.now(),
  };
}

export function planSingleTurn(chatState, globalSettings, runtimeData, probe, options = {}) {
  const domainContext = options.domainContext || resolveDomainContext(globalSettings, chatState, runtimeData);
  const valveMode = ['escort', 'blend', 'open'].includes(options.valveMode)
    ? options.valveMode
    : (options.escort === true ? 'escort' : 'open');
  const audienceMode = normalizeAudienceMode(options.audienceMode ?? options.dailyAudienceMode ?? chatState?.dailyAudienceMode, 'duo');
  return planDailyLocal({
    chatState, globalSettings, runtimeData, probe,
    rng: options.rng || Math.random,
    forceTrigger: Boolean(options.forceTrigger),
    excludeCardIds: options.excludeCardIds || null,
    crossPoolBorrow: options.crossPoolBorrow === true,
    onlyModuleId: options.onlyModuleId || '',
    noSeeds: Boolean(options.noSeeds),
    excludeContrastId: options.excludeContrastId || null,
    guarantee: Boolean(options.guarantee),
    domainContext,
    audienceMode,
    turnPolarity: options.turnPolarity || null,
    // v2.0：三档分流阀（护航 / 混音 / 全开），不再靠降频或 L1-only 挤压日常。
    valveMode,
    escort: valveMode === 'escort',
    escortDomains: options.escortDomains || null,
  });
}
// ===================== 🧠 决策智选（System One） =====================

const S_SKIP_TEXT = SILENCE_CANDIDATE_TEXT;
const S_NOISE_TEXT = NOISE_CANDIDATE_TEXT;
// 候选池打分使用显式候选 ID 对齐；哨兵使用固定保留 ID，与卡片/伏笔/线头 ID 隔离。
const DECISION_SKIP_ID = '__fd_sentinel_skip__';
const DECISION_NOISE_ID = '__fd_sentinel_noise__';

const DECISION_INSTRUCTIONS = [
  '你是沉浸式 Roleplay 的【日常微事件筛选器】。逐条评估候选发展方向是否适合自然织入下一轮剧情。',
  '打分规则（务必拉开差距，否则一律 0 分）：',
  '1. 与当前场景、在场人物、当前话题高度相关，并能自然推动互动或关系位移 → 高分。',
  '2. 与当前强情绪/严肃氛围冲突、重复最近 3 轮刚演过的内容、角色当下物理无法触发、或仅因字面词沾边而无实质互动价值 → 最低分 0 分。',
  '3. 若当前剧情本身极为紧凑、不适合插入额外微事件，请给「静默」候选高分。',
  '4. 末尾「噪音」项代表生硬乱入，正常应显著低于所有真实候选。',
].join('\n');

let decisionPoolCache = null;

export function clearDecisionPoolCache() {
  decisionPoolCache = null;
}

export function getDecisionPoolMeta() {
  if (!decisionPoolCache) return null;
  return {
    key: decisionPoolCache.key,
    poolSize: decisionPoolCache.entries.length,
    sentinel: Math.max(decisionPoolCache.skipScore, decisionPoolCache.noiseScore),
    skipScore: decisionPoolCache.skipScore,
    noiseScore: decisionPoolCache.noiseScore,
    durationMs: decisionPoolCache.durationMs,
    protocolUsed: decisionPoolCache.protocolUsed,
    supportsSilenceGate: decisionPoolCache.supportsSilenceGate,
  };
}

function trimAtPunctuation(text, max) {
  const str = String(text ?? '').trim();
  if (str.length <= max) return str;
  const head = str.slice(0, max);
  const idx = Math.max(...['。', '！', '？', '；', '…', '\n'].map((p) => head.lastIndexOf(p)));
  if (idx >= max * 0.5) return head.slice(0, idx + 1);
  const comma = Math.max(head.lastIndexOf('，'), head.lastIndexOf('、'), head.lastIndexOf('：'));
  if (comma >= max * 0.6) return `${head.slice(0, comma)}…`;
  return `${head.replace(/[，、：；,\s]+$/, '')}…`;
}

function stripForDecisionContext(mes) {
  return String(mes ?? '')
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '')
    .replace(/<thought\b[^>]*>[\s\S]*?<\/thought>/gi, '')
    .replace(/<details\b[^>]*>[\s\S]*?<\/details>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/【当前状态信息】[\s\S]*$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function packDecisionContext(host, layers = 4, maxChars = 1200) {
  const chat = Array.isArray(host?.chat) ? host.chat : [];
  const parts = [];
  let used = 0;
  for (let i = chat.length - 1; i >= 0 && parts.length < layers; i--) {
    const m = chat[i];
    if (!m || m.is_system) continue;
    const text = stripForDecisionContext(m.mes);
    if (!text) continue;
    const speaker = m.is_user ? '玩家' : (m.name || '角色');
    const line = `${speaker}：${text}`;
    const remain = maxChars - used;
    if (remain <= 40) break;
    const clipped = line.length > remain ? trimAtPunctuation(line, remain) : line;
    parts.unshift(clipped);
    used += clipped.length;
  }
  return parts.join('\n');
}

function buildDecksSignature(chatState, globalSettings, modules = null, {
  audienceMode = 'duo',
  turnPolarity = '*',
  negativeRatio = 20,
} = {}) {
  const blocks = chatState?.blocks || {};
  const catalog = Array.isArray(modules) && modules.length > 0 ? modules : MODULE_ORDER;
  const active = catalog
    .filter((m) => ['x1', 'x2', 'x3'].includes(blocks[m.id]))
    .map((m) => `${m.id}${blocks[m.id] === 'x3' ? '3' : blocks[m.id] === 'x2' ? '2' : '1'}`)
    .sort();
  return [
    active.join(','),
    chatState?.activePresetId || '',
    globalSettings?.dailySelectorMode || 'random',
    chatState?.blindMode ? 'blind' : '',
    audienceMode,
    turnPolarity,
    negativeRatio,
  ].join('|');
}

function collectDecisionEntries(chatState, globalSettings, runtimeData, probe, excludeSet, rng, l1Only = false, {
  audienceMode = 'duo',
  turnPolarity = '*',
} = {}) {
  const eligibleMods = getEffectiveModuleWeights(chatState, globalSettings, runtimeData, probe, { audienceMode, turnPolarity });
  const globalBlocked = new Set(globalSettings?.blockedCardsGlobal || []);
  const chatBlocked = new Set(chatState?.blockedCardsChat || []);
  const liked = chatState?.likedCards || {};
  const sched = buildSchedulingContext(chatState);
  const contextSignal = detectContextSignal(probe);
  const pool = [];

  for (const { mod, weight } of eligibleMods) {
    const bag = new Set(chatState?.shuffleBags?.[mod.id] || []);
    const gate = phaseGate({ moduleId: mod.id, cursor: sched.phaseCursors?.[mod.id] || 0, contextSignal });
    for (const card of mod.cards || []) {
      if (globalBlocked.has(card.id) || chatBlocked.has(card.id)) continue;
      if (excludeSet.has(card.id)) continue;
      if (l1Only && card.level !== 'L1') continue;
      if (!isPhaseAllowed(card, gate)) continue;
      if (!isItemEligibleForTurn(card, {
        turnPolarity,
        audienceMode,
        fallbackPolarity: mod.polarity ?? '*',
        fallbackAudience: mod.audience ?? 'need_duo',
      })) continue;
      if (!checkItemEligibility(card, probe, globalSettings, audienceMode)) continue;
      const cardText = typeof card.text === 'string' ? card.text.trim() : '';
      if (!cardText) continue; // 空文本/非字符串自定义卡不进入候选池，避免打分通道错位
      const cardId = typeof card.id === 'string' ? card.id.trim() : '';
      if (!cardId) continue;
      pool.push({
        id: cardId,
        text: cardText,
        kind: 'card',
        moduleId: mod.id,
        moduleName: mod.name,
        moduleIcon: mod.icon,
        card,
        weight: computeCardWeight({
          base: weight * (bag.has(card.id) ? 0.35 : 1),
          card,
          ...sched,
        }),
        likeWeight: Number(liked[card.id]) || 1,
        selectable: true,
      });
    }
  }

  const activeForeshadowing = chatState?.activeForeshadowing;
  const foreshadowSeed = activeForeshadowing
    ? (runtimeData?.singleTurnPool?.delayedSeeds || []).find((s) => s.id === activeForeshadowing.id)
    : null;
  const seedEntries = l1Only || !foreshadowSeed || !isItemEligibleForTurn(foreshadowSeed, {
    turnPolarity,
    audienceMode,
    fallbackPolarity: '*',
    fallbackAudience: 'need_duo',
  }) ? [] : (() => {
    const branch = pickForeshadowBranch(foreshadowSeed, chatState?.lastMood);
    const text = String(foreshadowSeed.branches?.[branch] || foreshadowSeed.stage2 || '').trim();
    const seedId = foreshadowSeed.id === undefined || foreshadowSeed.id === null ? '' : String(foreshadowSeed.id).trim();
    if (!text || !seedId) return [];
    return [{
      id: `foreshadow:${seedId}`,
      text,
      kind: 'seed',
      moduleId: 'world_alive',
      moduleName: '分支伏笔',
      moduleIcon: '🌱',
      seed: { id: foreshadowSeed.id, name: foreshadowSeed.name, branch, text },
      weight: 1,
      likeWeight: 1,
      selectable: (activeForeshadowing.turnsLeft ?? 1) <= 0,
    }];
  })();

  const hookEntries = ((chatState?.activeArc?.realHooks) || [])
    .filter((h) => h.enabled !== false && !h.used)
    .slice(0, 5)
    .map((hook) => {
      const hookText = typeof hook?.text === 'string' ? hook.text.trim() : '';
      const hookId = hook?.id === undefined || hook?.id === null ? '' : String(hook.id).trim();
      if (!hookText || !hookId) return null;
      return {
        id: `hook:${hookId}`,
        text: `可顺手回收的真实线头：${hookText}`,
        kind: 'hook',
        moduleId: 'arc_hook',
        moduleName: '故事链伏笔',
        moduleIcon: '🧵',
        hook,
        weight: 1,
        likeWeight: 1,
        selectable: false,
      };
    })
    .filter(Boolean);

  // 决策题数硬上限：卡片 + 伏笔 + 故事链线头 + 静默/噪音双哨兵 <= 60。
  const cardBudget = Math.max(0, 58 - seedEntries.length - hookEntries.length);
  // 分层多样性投喂：主氛围 40% / 相邻 30% / 反差 20% / 回忆伏笔 10%。
  const cardEntries = stratifiedDecisionSample(pool, { rng, limit: cardBudget, primaryMood: sched.lastMood });
  return [...cardEntries, ...seedEntries, ...hookEntries];
}

function meanStd(values) {
  if (!values.length) return { mean: 0, sigma: 0 };
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
  return { mean, sigma: Math.sqrt(variance) };
}

async function ensureDecisionPool({
  chatState,
  globalSettings,
  runtimeData,
  probe,
  host,
  rng,
  excludeIds,
  force,
  l1Only = false,
  signal = null,
  audienceMode = 'duo',
  turnPolarity = '*',
  negativeRatio = 20,
}) {
  const key = `${probe?.lastUserHash || ''}|${buildDecksSignature(chatState, globalSettings, runtimeData?.singleTurnPool?.modules, { audienceMode, turnPolarity, negativeRatio })}|${l1Only ? 'l1' : 'full'}`;
  const excludes = new Set(excludeIds || []);

  if (decisionPoolCache && decisionPoolCache.key === key) {
    for (const id of excludes) decisionPoolCache.tried.add(id);
    const remaining = decisionPoolCache.entries.filter((e) => !decisionPoolCache.tried.has(e.id));
    if (remaining.length > 0) return decisionPoolCache;
    excludes.clear();
    for (const id of decisionPoolCache.tried) excludes.add(id);
  }

  const entries = collectDecisionEntries(chatState, globalSettings, runtimeData, probe, excludes, rng, l1Only, { audienceMode, turnPolarity });
  // 仅发送文本非空且 ID 有效的候选；哨兵使用显式保留 ID，结果一律按 ID 对齐。
  const entryIds = new Set(entries.map((e) => e.id));
  const skipId = entryIds.has(DECISION_SKIP_ID) ? `${DECISION_SKIP_ID}_2` : DECISION_SKIP_ID;
  const noiseId = entryIds.has(DECISION_NOISE_ID) ? `${DECISION_NOISE_ID}_2` : DECISION_NOISE_ID;
  const items = [
    ...entries.map((e) => ({ id: e.id, text: e.text })),
    { id: skipId, text: S_SKIP_TEXT },
    { id: noiseId, text: S_NOISE_TEXT },
  ];
  const state = packDecisionContext(host);
  const res = await scoreCandidates({
    items,
    state,
    instructions: DECISION_INSTRUCTIONS,
    globalSettings,
    host,
    signal,
  });

  const scoreById = (id) => {
    const value = res?.scoresById?.[id];
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  };
  const scored = entries.map((entry) => ({ ...entry, score: scoreById(entry.id) }));
  const skipScore = scoreById(skipId);
  const noiseScore = scoreById(noiseId);

  decisionPoolCache = {
    key,
    entries: scored,
    skipScore,
    noiseScore,
    durationMs: res.durationMs,
    protocolUsed: res.protocolUsed,
    supportsSilenceGate: res.supportsSilenceGate,
    tried: new Set(excludes),
    forceUsed: Boolean(force),
  };
  return decisionPoolCache;
}

function candidateTitle(entry) {
  if (!entry) return '';
  if (entry.kind === 'seed') return `伏笔·${entry.seed?.name || ''}`;
  return entry.card?.title || '';
}

/**
 * 纯函数静默闸门：双哨兵 + 标准差阈值 + 插嘴积极度偏移。
 * silenceBias 为负更积极（阈值更低），为正更克制（阈值更高）；sigma 为 0 时仍按单位方差平滑生效。
 */
export function gateDecisionPool(pool, { smartSilence, force, silenceBias = 0 }) {
  const realEntries = pool.entries.filter((e) => e.selectable);
  const selectableScores = realEntries.map((e) => e.score);
  const { sigma } = meanStd(selectableScores);
  const sentinel = Math.max(pool.skipScore, pool.noiseScore);
  const threshold = sentinel + (0.1 + silenceBias) * (sigma || 1);
  const topCandidates = [...realEntries]
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((e) => ({ id: e.id, title: candidateTitle(e), moduleName: e.moduleName || '', score: e.score }));

  const skipLeads = realEntries.length === 0
    || pool.skipScore > Math.max(...realEntries.map((e) => e.score));

  if (smartSilence && pool.supportsSilenceGate && skipLeads && !force) {
    return { silence: true, entries: [], sentinel, sigma, threshold, topCandidates };
  }

  const passed = realEntries.filter((e) => e.score > threshold);
  if (passed.length > 0) {
    return { silence: false, entries: passed.slice(0, 12), sentinel, sigma, threshold, topCandidates };
  }
  if (force) {
    const top = [...realEntries].sort((a, b) => b.score - a.score).slice(0, 6);
    if (top.length > 0) return { silence: false, entries: top, sentinel, sigma, threshold, topCandidates, relaxed: true };
  }
  return { silence: true, entries: [], sentinel, sigma, threshold, topCandidates };
}

function softmaxSampleEntries(entries, temperature, rng) {
  if (!entries.length) return null;
  const scores = entries.map((e) => e.score);
  const { mean, sigma } = meanStd(scores);
  const sd = sigma || 1;
  const T = Math.max(0.1, Number(temperature) || 0.85);
  const logits = entries.map((e) => {
    const z = (e.score - mean) / sd;
    const w = Math.max(1e-6, (e.weight || 1) * (e.likeWeight || 1));
    return z / T + Math.log(w);
  });
  const maxLogit = Math.max(...logits);
  const exps = logits.map((l) => Math.exp(l - maxLogit));
  const total = exps.reduce((a, b) => a + b, 0);
  let r = rng() * total;
  for (let i = 0; i < entries.length; i++) {
    r -= exps[i];
    if (r <= 0) return entries[i];
  }
  return entries[entries.length - 1];
}

function entryToDecision(entry, runtimeData, probe, rng, { turnPolarity = '*', audienceMode = 'duo' } = {}) {
  const focus = pickGravityFocus(runtimeData, probe, rng);
  if (entry.kind === 'seed') {
    const seed = entry.seed;
    return {
      triggered: true,
      kind: 'seed_branch',
      moduleId: 'world_alive',
      moduleName: '分支伏笔',
      moduleIcon: '🌱',
      cardId: seed.id,
      title: `分支伏笔·${seed.name}`,
      level: 'L2',
      focus: '旧线回流',
      cueText: seed.text,
      foreshadow: { id: seed.id, branch: seed.branch, text: seed.text },
      foreshadowConsumedId: seed.id,
      turnPolarity,
      audienceMode,
    };
  }
  const card = entry.card;
  let cueText = card.text;
  if (card.subtags?.includes('memory')) {
    cueText += '（仅限呼应前文真实发生过的细节，严禁凭空捏造；若无素材则自然转为当下新细节）';
  }
  return {
    triggered: true,
    kind: 'card',
    moduleId: entry.moduleId,
    moduleName: entry.moduleName,
    moduleIcon: entry.moduleIcon,
    cardId: card.id,
    title: card.title,
    level: card.level,
    mood: card.mood,
    focus: focus?.name || '',
    cueText,
    phase: card.phase || null,
    motifs: card.motifs || [],
    lens: resolveLens(entry.moduleId, runtimeData, rng, { turnPolarity, audienceMode }),
    shuffleUpdate: { moduleId: entry.moduleId, cardId: card.id, reset: false },
    turnPolarity,
    audienceMode,
  };
}

function isHighHeat(chatState) {
  const b = chatState?.blocks || {};
  return ['x1', 'x2', 'x3'].includes(b.edge_tease) || ['x1', 'x2', 'x3'].includes(b.nsfw_play);
}

/**
 * 日常智选入口：决策网关可用时用双哨兵校准 + 温度 Softmax 采样，
 * 否则/超时/报错时静默降级回本地洗牌袋。
 */
export async function planSingleTurnSmart(chatState, globalSettings, runtimeData, probe, options = {}) {
  const rng = options.rng || Math.random;
  const decisionOn = globalSettings?.dailySelectorMode === 'decision' && isDecisionAvailable(globalSettings);
  if (!decisionOn) {
    return planSingleTurn(chatState, globalSettings, runtimeData, probe, options);
  }
  const cfg = getDecisionConfig(globalSettings);
  const audienceMode = normalizeAudienceMode(options.audienceMode ?? options.dailyAudienceMode ?? chatState?.dailyAudienceMode, 'duo');
  const negativeRatio = normalizeNegativeRatio(globalSettings?.dailyNegativeRatio);
  const requestedPolarity = options.turnPolarity || rollTurnPolarity({ dailyNegativeRatio: negativeRatio }, rng);
  const effectivePolarity = resolveEffectiveTurnPolarity({
    chatState,
    globalSettings,
    runtimeData,
    probe,
    audienceMode,
    turnPolarity: requestedPolarity,
    rng,
  });
  const lockedPolarity = effectivePolarity || requestedPolarity;
  const localOptions = {
    ...options,
    audienceMode,
    turnPolarity: lockedPolarity,
  };
  if (cfg.highHeatPolicy === 'fallback_local' && isHighHeat(chatState)) {
    const local = planSingleTurn(chatState, globalSettings, runtimeData, probe, localOptions);
    return { ...local, decisionMeta: { source: 'local', degraded: true, reason: '高热内容自动切本地防审查' } };
  }

  try {
    const pool = options.poolOverride || await ensureDecisionPool({
      chatState,
      globalSettings,
      runtimeData,
      probe,
      host: options.host,
      rng,
      excludeIds: options.excludeCardIds,
      force: options.force,
      l1Only: Boolean(options.arcActive && options.dailyFull !== true),
      signal: options.signal || null,
      audienceMode,
      turnPolarity: lockedPolarity,
      negativeRatio,
    });
    const gated = gateDecisionPool(pool, { smartSilence: cfg.smartSilence, force: options.force, silenceBias: cfg.silenceBias });
    const baseMeta = {
      source: 'decision',
      durationMs: pool.durationMs,
      protocolUsed: pool.protocolUsed,
      supportsSilenceGate: pool.supportsSilenceGate,
      sentinel: gated.sentinel,
      threshold: gated.threshold,
      silenceBias: cfg.silenceBias,
      topCandidates: gated.topCandidates,
      poolSize: gated.entries.length,
      skipScore: pool.skipScore,
      noiseScore: pool.noiseScore,
      cached: true,
      polarity: lockedPolarity,
      audienceMode,
    };
    if (gated.silence) {
      return {
        triggered: false,
        reason: 'decision_silence',
        decisionMeta: { ...baseMeta, silence: true },
      };
    }
    const picked = softmaxSampleEntries(gated.entries, cfg.temperature, rng);
    if (!picked) {
      return { triggered: false, reason: 'decision_silence', decisionMeta: { ...baseMeta, silence: true } };
    }
    pool.tried.add(picked.id);
    const decision = entryToDecision(picked, runtimeData, probe, rng, { turnPolarity: lockedPolarity, audienceMode });
    return {
      ...decision,
      decisionMeta: {
        ...baseMeta,
        score: picked.score,
        cardId: picked.id,
        title: candidateTitle(picked),
        temperature: cfg.temperature,
      },
    };
  } catch (err) {
    const local = planSingleTurn(chatState, globalSettings, runtimeData, probe, localOptions);
    return { ...local, decisionMeta: { source: 'local', degraded: true, reason: err?.message || String(err) } };
  }
}
