/**
 * 日常多元化纯函数库（v1.1.0 / 词库 v5.2）。
 *
 * 单一职责：把「日常这一轮到底产出什么」拆成 6 条可独立开关、独立概率、并行齐交火的轨道——
 *   现成事件卡 / 三段拼剧情 / 双词给灵感 / 气氛反差 / 跨轮伏笔 / 防套路禁令
 * 每轮每条轨各自掷点，命中即叠加，产出统一收进组合包（items[]）。
 *
 * 全部函数不读写外部状态、不访问 DOM、不依赖 SillyTavern，且一律支持注入 rng，
 * 因此本地模式与决策模型模式可以复用同一套候选生成逻辑。
 */
import {
  DAILY_CORE_TRACK_KEYS,
  DAILY_INDEPENDENT_TRACK_KEYS,
  DAILY_TRACKS,
  DAILY_TRACK_BY_KEY,
  DEFAULT_DAILY_TRACK_WEIGHTS,
  MODULE_ORDER,
  isModuleLocked,
} from './constants.js';
import { checkItemEligibility } from './contextProbe.js';
import {
  RECENT_CARD_WINDOW,
  computeCardWeight,
  isPhaseAllowed,
  phaseGate,
  pickFurnacePair,
  pickLens,
} from './scheduling.js';

export const DAILY_SUBMODULE_KEYS = Object.freeze([
  'cards', 'slots', 'furnace', 'contrast', 'foreshadowing', 'negativeConstraints',
]);

/** 第 2 层 4 选 1 主产出轨。 */
export const CORE_TRACK_KEYS = DAILY_CORE_TRACK_KEYS;

/** 第 3 层独立增强轨（各自独立判定，不占 4 选 1 配比）。 */
export const INDEPENDENT_TRACK_KEYS = DAILY_INDEPENDENT_TRACK_KEYS;

/** 伏笔埋设概率（沿用 v5.1 的 12%）。 */
export const FORESHADOW_PLANT_RATE = 0.12;

/** 本地伏笔分支与氛围的亲和映射：只读 lastMood，绝不读取任何骰点。 */
export const MOOD_BRANCH_AFFINITY = Object.freeze({
  温情: 'warm', 走心: 'warm', 暧昧: 'warm', 擦边: 'warm', 色色: 'warm',
  搞怪: 'comedic', 轻松: 'comedic',
  悬疑: 'suspense', 严肃: 'suspense',
});

/** 决策模型 A 区的两条参考线（与单轮静默/噪音语义一致）。 */
export const SILENCE_CANDIDATE_TEXT = '当前对话正处于高光情感爆发、严肃危机或紧凑对话中，不宜强行插入额外随机事件，本轮应保持静默由原剧情自然延续。';
export const NOISE_CANDIDATE_TEXT = '与当前场景氛围、在场人物和当前话题毫无关联的生硬乱入或重复桥段。';

export function pickWeighted(items, weightFn, rng = Math.random) {
  if (!items.length) return null;
  let total = 0;
  const weights = items.map((it) => {
    const w = Math.max(0, Number(weightFn(it)) || 0);
    total += w;
    return w;
  });
  if (total <= 0) return items[Math.floor(rng() * items.length)];
  let r = rng() * total;
  for (let i = 0; i < items.length; i++) {
    r -= weights[i];
    if (r <= 0) return items[i];
  }
  return items[items.length - 1];
}

/**
 * 三层漏斗的第 2 层：把 4 项权重归一化成真实出场占比。
 *
 * - `shares`：引擎抽选用（0..1，合计 ≈ 1；全关/全 0 时全为 0）；
 * - `percents`：UI 展示用整数百分比，最大余数法保证合计恒为 100；
 * - `total`：有效权重和，0 表示本轮不会产出主事件。
 *
 * 纯函数：UI 与引擎调用同一实现，保证展示值与真实抽取概率 1:1。
 */
export function computeTrackShares(weights = {}, subs = {}) {
  const effective = {};
  let total = 0;
  for (const key of DAILY_CORE_TRACK_KEYS) {
    const raw = Math.floor(Number(weights?.[key]));
    const weight = subs?.[key] === false ? 0 : (Number.isFinite(raw) ? Math.max(0, Math.min(100, raw)) : 0);
    effective[key] = weight;
    total += weight;
  }
  const shares = {};
  const percents = {};
  if (total <= 0) {
    for (const key of DAILY_CORE_TRACK_KEYS) {
      shares[key] = 0;
      percents[key] = 0;
    }
    return { shares, percents, effective, total: 0 };
  }
  const remainders = [];
  let assigned = 0;
  for (const key of DAILY_CORE_TRACK_KEYS) {
    shares[key] = effective[key] / total;
    const exact = effective[key] * 100 / total;
    percents[key] = Math.floor(exact);
    assigned += percents[key];
    remainders.push({ key, frac: exact - percents[key] });
  }
  remainders.sort((a, b) => b.frac - a.frac || DAILY_CORE_TRACK_KEYS.indexOf(a.key) - DAILY_CORE_TRACK_KEYS.indexOf(b.key));
  let left = 100 - assigned;
  for (let i = 0; i < remainders.length && left > 0; i += 1, left -= 1) percents[remainders[i].key] += 1;
  return { shares, percents, effective, total };
}

/**
 * 按归一化占比抽恰好 1 条核心轨。
 *
 * @param {Record<string, number>} shares computeTrackShares().shares
 * @param {() => number} [rng]
 * @param {string[]} [availableKeys] 此刻真正可用的轨（会按它们的占比重新归一化）
 * @returns {string|null} 全 0 / 无可用轨时返回 null
 */
export function pickCoreTrack(shares = {}, rng = Math.random, availableKeys = DAILY_CORE_TRACK_KEYS) {
  const keys = availableKeys.filter((key) => Number(shares?.[key]) > 0);
  const total = keys.reduce((sum, key) => sum + Number(shares[key]), 0);
  if (!keys.length || total <= 0) return null;
  let r = rng() * total;
  for (const key of keys) {
    r -= Number(shares[key]);
    if (r <= 0) return key;
  }
  return keys[keys.length - 1];
}

/**
 * 解析 6 个日常子模块开关。数据包缺少对应词库时，该轨强制不可用，
 * 绝不因为 setting 是 true 就抽空数组。
 */
export function resolveDailySubModules(globalSettings, runtimeData = null) {
  const src = globalSettings?.dailySubModules || {};
  const hasContrast = (runtimeData?.singleTurnPool?.contrastFormulas || []).length > 0;
  const hasConstraints = (runtimeData?.singleTurnPool?.negativeConstraints || []).length > 0;
  return {
    cards: src.cards !== false,
    slots: src.slots !== false,
    furnace: src.furnace !== false,
    contrast: src.contrast !== false && (runtimeData ? hasContrast : true),
    foreshadowing: src.foreshadowing !== false,
    negativeConstraints: src.negativeConstraints !== false && (runtimeData ? hasConstraints : true),
  };
}

/** 域绑定空上下文：没有上下文信息时等价于「不过滤」。 */
const EMPTY_DOMAIN_CONTEXT = Object.freeze({ activeModules: [], activeDomains: [], isPureSolo: false });

/**
 * 域匹配：`['*']` 是通用条目；strict 模式下纯独处态只认独处专用条目，
 * 避免单人局凭空冒出多人互动。
 */
export function domainAllowed(domains, domainContext, { strict = false } = {}) {
  const list = Array.isArray(domains) ? domains : [];
  if (list.length === 0) return true;
  const ctx = domainContext || EMPTY_DOMAIN_CONTEXT;
  if (list.includes('*')) return strict && ctx.isPureSolo ? false : true;
  const active = new Set(ctx.activeDomains || []);
  return list.some((d) => active.has(d));
}

// ---------------------------------------------------------------- 模块权重与抽卡

function moduleRoutingMultiplier(mod, probe) {
  const solo = probe?.soloScene === true;
  let mult = 1;
  if (mod.id === 'solo_ambient') mult *= solo ? 3 : 1;
  if (solo && ['ensemble_banter', 'jealousy_arena', 'stranger_clash'].includes(mod.id)) mult *= 0.2;
  return mult;
}

export function getEffectiveModuleWeights(chatState, globalSettings, runtimeData, probe) {
  const blocks = chatState?.blocks || {};
  const modules = runtimeData?.singleTurnPool?.modules || [];
  const explicitActive = [];

  for (const mod of modules) {
    // 题材安全锁：只在这里拦截，绝不改写 chatState.blocks 里玩家设的原始权重。
    if (isModuleLocked(globalSettings, mod.id)) continue;
    const st = blocks[mod.id] || 'off';
    if (st === 'x1' || st === 'x2' || st === 'x3') {
      if (!checkItemEligibility(mod, probe, globalSettings)) continue;
      explicitActive.push({ mod, weight: (st === 'x3' ? 3 : st === 'x2' ? 2 : 1) * moduleRoutingMultiplier(mod, probe) });
    }
  }
  // 透明原则：用户权重是唯一事实来源。全部关闭就是全部关闭，
  // 绝不再偷偷换成「安全随机池」黑盒继续抽卡。
  return explicitActive;
}

export function drawFromShuffleBag(mod, chatState, globalSettings, probe, forceL1Only, excludeSet, rng = Math.random, sched = null, gate = null) {
  const globalBlocked = new Set(globalSettings?.blockedCardsGlobal || []);
  const chatBlocked = new Set(chatState?.blockedCardsChat || []);
  const likedMap = chatState?.likedCards || {};
  const drawnSet = new Set(chatState?.shuffleBags?.[mod.id] || []);

  const isCardAllowed = (card) => {
    if (globalBlocked.has(card.id) || chatBlocked.has(card.id)) return false;
    if (forceL1Only && card.level !== 'L1') return false;
    if (!isPhaseAllowed(card, gate)) return false;
    return checkItemEligibility(card, probe, globalSettings);
  };

  let candidates = mod.cards.filter((c) => isCardAllowed(c) && !drawnSet.has(c.id) && !excludeSet?.has(c.id));
  let bagReset = false;

  if (candidates.length === 0) candidates = mod.cards.filter((c) => isCardAllowed(c) && !drawnSet.has(c.id));

  if (candidates.length === 0) {
    bagReset = true;
    candidates = mod.cards.filter((c) => isCardAllowed(c) && !excludeSet?.has(c.id));
    if (candidates.length === 0) candidates = mod.cards.filter(isCardAllowed);
    if (candidates.length === 0) return null;
  }

  const chosen = pickWeighted(
    candidates,
    (c) => computeCardWeight({
      base: likedMap[c.id] ? Number(likedMap[c.id]) : 1,
      card: c,
      ...(sched || {}),
    }),
    rng
  );
  return { card: chosen, bagReset };
}

export function pickGravityFocus(runtimeData, probe, rng = Math.random) {
  const dims = (runtimeData?.singleTurnPool?.gravityDimensions || []).filter(
    (d) => typeof d.minTurn !== 'number' || probe.turnCount >= d.minTurn
  );
  return pickWeighted(dims, (d) => d.weight, rng);
}

export function fillSlotTemplate(mod, runtimeData, rng = Math.random, domainContext = null) {
  const allTemplates = runtimeData?.furnaceAndSlots?.slotTemplates || [];
  const banks = runtimeData?.furnaceAndSlots?.slotBanks || {};
  // 域绑定：只从当前启用模块覆盖的域里挑模板；纯独处态再排除多人模板。
  const templates = allTemplates.filter((tpl) => {
    if (!domainContext) return true;
    if (domainContext.isPureSolo && tpl.allowSolo === false) return false;
    return domainAllowed(tpl.domains, domainContext, { strict: true });
  });
  if (!templates.length) return null;

  let tierMatch = 'general';
  if (mod.id === 'edge_tease') tierMatch = 'edge_tease';
  else if (mod.id === 'nsfw_play') tierMatch = 'nsfw_play';
  else if (['romance_sweet', 'bond_depth', 'caretaking_vuln'].includes(mod.id)) tierMatch = 'dramatic';

  let pool = templates.filter((t) => t.tier === tierMatch);
  if (pool.length === 0) pool = templates.filter((t) => t.tier === 'general');
  if (pool.length === 0) pool = templates;

  const tpl = pool[Math.floor(rng() * pool.length)];
  const filled = tpl.template.replace(/\{\{slot:([^}]+)\}\}/g, (_, bankName) => {
    const bank = banks[bankName];
    if (!Array.isArray(bank) || bank.length === 0) return bankName;
    return bank[Math.floor(rng() * bank.length)];
  });

  return { id: tpl.id, title: `槽位·${tpl.name}`, text: filled, level: 'L1', domains: tpl.domains || [], allowSolo: tpl.allowSolo !== false };
}

export function drawFurnaceSparks(mod, runtimeData, rng = Math.random, domainContext = null) {
  const furnace = runtimeData?.furnaceAndSlots?.furnace;
  if (!furnace) return null;

  let trackKey = 'general';
  if (mod.id === 'edge_tease' || mod.id === 'nsfw_play') trackKey = 'intimate';
  else if (mod.id === 'combat_tactic') trackKey = 'combat';
  else if (['mystery_hook', 'dilemma_bargain', 'bond_depth'].includes(mod.id)) trackKey = 'dramatic';
  else if (mod.id === 'coop_craft') trackKey = 'craft';
  else if (mod.id === 'journey_wander' || mod.id === 'crisis_eerie') trackKey = 'journey';
  else if (mod.id === 'power_shadow' || mod.id === 'social_mask') trackKey = 'social';
  else if (mod.id === 'friction_repair') trackKey = 'dramatic';
  // 纯独处态只走旅途 / 探索轨，杜绝多人意象。
  if (domainContext?.isPureSolo) trackKey = furnace.journey ? 'journey' : 'general';

  const track = furnace[trackKey] || furnace.general;
  if (!track?.action?.length || !track?.image?.length) return null;

  const pair = pickFurnacePair({
    action: track.action,
    image: track.image,
    actionGroups: track.actionGroups,
    imageGroups: track.imageGroups,
    rng,
  });
  if (!pair) return null;
  const a1 = pair.left;
  const i1 = pair.right;
  let a2 = track.action[Math.floor(rng() * track.action.length)];
  if (a2 === a1 && track.action.length > 1) a2 = track.action[(track.action.indexOf(a1) + 1) % track.action.length];

  return {
    id: `furnace_${trackKey}`,
    trackKey,
    title: `火花·${a1}×${i1}`,
    text: `以「${a1}」与「${i1}」为意象火花（辅以「${a2}」的微偏折），自然长出贴合当前人设与场景的细节反应。`,
    level: 'L1',
  };
}

export function resolveLens(moduleId, runtimeData, rng) {
  const lens = pickLens({
    moduleId,
    lensPool: runtimeData?.singleTurnPool?.gravityDimensions || [],
    rng,
  });
  return lens ? { id: lens.id, name: lens.name, guide: lens.guide } : null;
}

const CLOSING_SIGNAL_RE = /(收尾|结束|高潮|最后|战后|善后|余韵|释放|落幕|告别|收场|不行了|要到了|瘫软|平复)/;

export function detectContextSignal(probe) {
  return { closing: CLOSING_SIGNAL_RE.test(String(probe?.lastUserText || '')) };
}

export function buildSchedulingContext(chatState) {
  const history = Array.isArray(chatState?.history) ? chatState.history : [];
  const recentIds = [];
  const historyModuleIds = [];
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const entry = history[i];
    if (!entry || typeof entry !== 'object') continue;
    if (entry.cardId && recentIds.length < RECENT_CARD_WINDOW) recentIds.push(entry.cardId);
    const moduleId = entry.moduleId || entry.deck;
    if (moduleId) historyModuleIds.push(moduleId);
  }
  const presetId = String(chatState?.activePresetId || '');
  return {
    recentIds,
    historyModuleIds,
    motifCooldowns: chatState?.motifCooldowns || {},
    lastMood: chatState?.lastMood || null,
    consecutiveFlatTurns: Number(chatState?.consecutiveFlatTurns) || 0,
    postHighCooldown: Number(chatState?.postHighCooldown) || 0,
    presetLocked: Boolean(presetId) && presetId !== 'daily' && presetId !== 'random_all',
    phaseCursors: chatState?.phaseCursors || {},
  };
}

// ---------------------------------------------------------------- 决策基元

function baseDecision(mod, extra) {
  return {
    triggered: true,
    moduleId: mod?.id || '',
    moduleName: mod?.name || '',
    moduleIcon: mod?.icon || '🃏',
    level: 'L1',
    ...extra,
  };
}

export function buildCardDecision({ mod, card, focus, lens }) {
  let cueText = card.text;
  if (card.subtags?.includes('memory')) {
    cueText += '（仅限呼应前文真实发生过的细节，严禁凭空捏造；若无素材则自然转为当下新细节）';
  }
  return {
    ...baseDecision(mod, {
      kind: 'card',
      cardId: card.id,
      title: card.title,
      level: card.level,
      mood: card.mood,
      focus: focus?.name || '',
      cueText,
      phase: card.phase || null,
      motifs: card.motifs || [],
      lens: lens || null,
    }),
    shuffleUpdate: { moduleId: mod.id, cardId: card.id, reset: false },
  };
}

export function buildSlotDecision({ mod, slot, focus }) {
  return baseDecision(mod, {
    kind: 'slot', cardId: slot.id, title: slot.title, level: slot.level,
    focus: focus?.name || '', cueText: slot.text,
    slotDomains: slot.domains || [], slotAllowSolo: slot.allowSolo !== false,
  });
}

export function buildFurnaceDecision({ mod, sparks, focus }) {
  return baseDecision(mod, {
    kind: 'furnace', cardId: sparks.id, title: sparks.title, level: sparks.level,
    focus: focus?.name || '', cueText: sparks.text, furnaceTrack: sparks.trackKey || '',
  });
}

export function buildContrastDecision(recipe, focus) {
  return {
    triggered: true,
    kind: 'contrast',
    moduleId: 'contrast',
    moduleName: '意外反差',
    moduleIcon: '⚡',
    cardId: `contrast:${recipe.id}`,
    title: `错频·${recipe.title}`,
    level: 'L1',
    mood: '',
    focus: focus?.name || '反差破功',
    cueText: recipe.cue,
    contrast: recipe,
  };
}

// ---------------------------------------------------------------- v5.2 新轨

/** 从 8 套错频配方里抽一套；最近 6 轮出现过的 id 优先回避（简单防连抽冷却）。 */
export function pickContrastRecipe({ formulas = [], chatState = null, rng = Math.random, excludeId = null } = {}) {
  if (!Array.isArray(formulas) || formulas.length === 0) return null;
  const recent = new Set();
  for (const entry of (chatState?.history || []).slice(-6)) {
    if (entry && typeof entry.contrastId === 'string') recent.add(entry.contrastId);
  }
  if (excludeId) recent.add(excludeId);
  let pool = formulas.filter((f) => !recent.has(f.id));
  if (pool.length === 0) pool = formulas;
  return pool[Math.floor(rng() * pool.length)] || null;
}

/** 抽一条减法禁令：与主产出模块互斥的条款直接跳过；抢话模式下再过滤玩家视角条款。 */
export function pickNegativeConstraint({
  constraints = [],
  primaryModuleId = '',
  allowPlayerImpersonation = false,
  rng = Math.random,
} = {}) {
  if (!Array.isArray(constraints) || constraints.length === 0) return null;
  const pool = constraints.filter((c) => {
    if (!c || typeof c.constraintText !== 'string') return false;
    if (Array.isArray(c.excludeModules) && c.excludeModules.includes(primaryModuleId)) return false;
    if (allowPlayerImpersonation && /(玩家视角|代写玩家|禁止玩家)/.test(c.constraintText)) return false;
    return true;
  });
  if (pool.length === 0) return null;
  const picked = pool[Math.floor(rng() * pool.length)];
  return { id: picked.id, label: picked.label, text: picked.constraintText };
}

/** 本地分支选择：完全由 lastMood 亲和度决定，绝不读取骰点。 */
export function pickForeshadowBranch(seed, lastMood) {
  const preferred = MOOD_BRANCH_AFFINITY[lastMood] || 'warm';
  const branches = seed?.branches || {};
  if (branches[preferred]) return preferred;
  for (const key of ['warm', 'comedic', 'suspense']) if (branches[key]) return key;
  return 'warm';
}

/** 到期伏笔：只在开关开启时返回可回收决策；绝不消费状态（消费在回合提交时）。 */
export function maturedForeshadow({ chatState, runtimeData }) {
  const active = chatState?.activeForeshadowing;
  if (!active || Number(active.turnsLeft) > 0) return null;
  const seed = (runtimeData?.singleTurnPool?.delayedSeeds || []).find((s) => s.id === active.id);
  if (!seed) return null;
  const branch = pickForeshadowBranch(seed, chatState?.lastMood);
  const text = seed.branches?.[branch] || seed.stage2 || '';
  return {
    triggered: true,
    kind: 'seed_branch',
    moduleId: 'world_alive',
    moduleName: '跨轮伏笔',
    moduleIcon: '🌱',
    cardId: seed.id,
    title: `伏笔回收·${seed.name}`,
    level: 'L2',
    focus: '旧线回流',
    cueText: text,
    foreshadow: { id: seed.id, branch, text },
    foreshadowConsumedId: seed.id,
  };
}

/** 埋设新伏笔：已有活动伏笔时绝不叠加（并发上限 1）。rate 由 6 轨概率表提供。 */
export function plantForeshadow({ chatState, runtimeData, probe, rng = Math.random, rate = FORESHADOW_PLANT_RATE, domainContext = null }) {
  if (chatState?.activeForeshadowing) return null;
  const seeds = (runtimeData?.singleTurnPool?.delayedSeeds || [])
    .filter((seed) => domainAllowed(seed.domains, domainContext));
  if (seeds.length === 0) return null;
  const chance = Math.max(0, Math.min(1, Number(rate) || 0));
  if (chance <= 0) return null;
  if (chance < 1 && rng() >= chance) return null;
  const seed = seeds[Math.floor(rng() * seeds.length)];
  const minDelay = Math.max(1, Number(seed.minDelay) || 1);
  const maxDelay = Math.max(minDelay, Number(seed.maxDelay) || minDelay);
  const delay = Math.floor(rng() * (maxDelay - minDelay + 1)) + minDelay;
  return {
    triggered: true,
    kind: 'seed_stage1',
    moduleId: 'world_alive',
    moduleName: '跨轮伏笔',
    moduleIcon: '🌱',
    cardId: seed.id,
    title: `轻埋伏笔·${seed.name}`,
    level: 'L1',
    focus: '生态埋线',
    cueText: seed.stage1,
    foreshadow: { id: seed.id, branch: null, delay },
    foreshadowPlanted: {
      id: seed.id,
      turnsLeft: delay,
      plantedTurn: Math.max(0, Math.floor(Number(probe?.turnCount) || 0)),
    },
  };
}

// ---------------------------------------------------------------- 6 轨独立并行

/** 短名：顶栏 / 悬浮条胶囊在多模块齐交火时用它拼「领衔项 +N」。 */
const TRACK_SHORT_LABELS = Object.freeze({
  cards: '事件卡',
  slots: '三段',
  furnace: '双词',
  contrast: '反差',
  foreshadowing: '伏笔',
  negativeConstraints: '禁令',
});

/** 读出 6 轨独立概率：缺键回落默认，永远钳位 0..1。 */
export function resolveDailyModuleRates(globalSettings) {
  const src = globalSettings?.dailyModuleRates || {};
  const out = {};
  for (const track of DAILY_TRACKS) {
    const n = Number(src[track.key]);
    out[track.key] = Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : track.rate;
  }
  return out;
}

/** 读出第 2 层 4 选 1 权重（整数 0..100）：缺键回落默认，非法值钳位。 */
export function resolveDailyTrackWeights(globalSettings) {
  const src = globalSettings?.dailyTrackWeights || {};
  const out = {};
  for (const key of DAILY_CORE_TRACK_KEYS) {
    const n = Math.floor(Number(src[key]));
    out[key] = Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : DEFAULT_DAILY_TRACK_WEIGHTS[key];
  }
  return out;
}

/** 单轨是否命中：rate<=0 必不中，rate>=1 必中（不消耗 rng），其余 rng()<rate。 */
export function rollTrackRate(rate, rng = Math.random) {
  const r = Math.max(0, Math.min(1, Number(rate) || 0));
  if (r <= 0) return false;
  if (r >= 1) return true;
  return rng() < r;
}

/** 把既有 decision 基元统一包装成「组合包条目」。 */
function toItem(track, decision) {
  if (!decision) return null;
  const meta = DAILY_TRACK_BY_KEY[track] || {};
  const moduleShort = MODULE_ORDER.find((m) => m.id === decision.moduleId)?.short || '';
  return {
    ...decision,
    track,
    id: decision.cardId || track,
    text: decision.cueText || '',
    trackName: meta.name || track,
    trackIcon: meta.icon || '🃏',
    moduleIcon: decision.moduleIcon || meta.icon || '🃏',
    moduleName: decision.moduleName || meta.name || track,
    shortLabel: track === 'cards' ? (moduleShort || TRACK_SHORT_LABELS.cards) : (TRACK_SHORT_LABELS[track] || track),
  };
}

/** 对外暴露的条目包装：决策模型侧的胜出项也要走同一套字段。 */
export function toDailyBundleItem(track, decision) {
  return toItem(track, decision);
}

/** 防套路禁令基元：本地轨与四合一 B 区共用，保证两边字段完全一致。 */
export function buildSubtractionDecision(constraint) {
  if (!constraint) return null;
  return {
    triggered: true,
    kind: 'subtraction',
    moduleId: 'negativeConstraints',
    moduleName: DAILY_TRACK_BY_KEY.negativeConstraints.name,
    moduleIcon: DAILY_TRACK_BY_KEY.negativeConstraints.icon,
    cardId: `sub:${constraint.id}`,
    title: constraint.label,
    level: 'L1',
    focus: '',
    cueText: constraint.constraintText || constraint.text || '',
    subtraction: {
      id: constraint.id,
      label: constraint.label,
      text: constraint.constraintText || constraint.text || '',
    },
  };
}

/** 轨序 = 导演通告单渲染优先级（主事件 → … → 写法硬约束）。 */
function trackRank(track) {
  const idx = DAILY_TRACKS.findIndex((t) => t.key === track);
  return idx < 0 ? DAILY_TRACKS.length : idx;
}

/**
 * 组合包：单轮可携带多项并行结果。
 * 兼容字段（kind / cardId / title / cueText …）一律取优先级最高的领衔项，
 * 顶栏、挂起卡、旧测试可无缝衔接；完整内容永远在 items 里。
 */
export function buildDailyBundle(items = []) {
  const list = items.filter(Boolean).sort((a, b) => trackRank(a.track) - trackRank(b.track));
  if (list.length === 0) return null;
  const lead = list[0];
  const subtractionItem = list.find((i) => i.track === 'negativeConstraints');
  return {
    triggered: true,
    items: list,
    kind: lead.kind || lead.track,
    moduleId: lead.moduleId || '',
    moduleName: lead.moduleName || '',
    moduleIcon: lead.moduleIcon || '🃏',
    cardId: lead.cardId || lead.id || '',
    title: lead.title || '',
    level: lead.level || 'L1',
    mood: lead.mood || '',
    focus: lead.focus || '',
    motifs: Array.isArray(lead.motifs) ? lead.motifs : [],
    phase: lead.phase || null,
    lens: lead.lens || null,
    contrast: lead.contrast || null,
    subtraction: subtractionItem
      ? { id: subtractionItem.id, label: subtractionItem.title, text: subtractionItem.text }
      : (lead.subtraction || null),
    foreshadow: lead.foreshadow || null,
    foreshadowPlanted: lead.foreshadowPlanted || null,
    foreshadowConsumedId: lead.foreshadowConsumedId || null,
    shuffleUpdate: list.find((i) => i.shuffleUpdate)?.shuffleUpdate || null,
    cueText: list.map((i) => i.text).filter(Boolean).join('；'),
  };
}

/** 每轨的抽签动作：全部返回条目或 null，绝不互相吞并。 */
const TRACK_ATTEMPTS = {
  cards(ctx) {
    const mod = pickModuleForTrack(ctx);
    if (!mod) return null;
    const gate = ctx.gateFor(mod);
    const draw = drawFromShuffleBag(mod, ctx.chatState, ctx.globalSettings, ctx.probe, ctx.forceL1Only, ctx.excludeSet, ctx.rng, ctx.sched, gate);
    if (!draw?.card) return null;
    return toItem('cards', buildCardDecision({ mod, card: draw.card, focus: ctx.focus, lens: resolveLens(mod.id, ctx.runtimeData, ctx.rng) }));
  },
  slots(ctx) {
    const mod = pickModuleForTrack(ctx);
    if (!mod) return null;
    const slot = fillSlotTemplate(mod, ctx.runtimeData, ctx.rng, ctx.domainContext);
    return slot ? toItem('slots', buildSlotDecision({ mod, slot, focus: ctx.focus })) : null;
  },
  furnace(ctx) {
    const mod = pickModuleForTrack(ctx);
    if (!mod) return null;
    const sparks = drawFurnaceSparks(mod, ctx.runtimeData, ctx.rng, ctx.domainContext);
    return sparks ? toItem('furnace', buildFurnaceDecision({ mod, sparks, focus: ctx.focus })) : null;
  },
  contrast(ctx) {
    const formulas = (ctx.runtimeData?.singleTurnPool?.contrastFormulas || [])
      .filter((f) => domainAllowed(f.domains, ctx.domainContext, { strict: true }));
    const recipe = pickContrastRecipe({ formulas, chatState: ctx.chatState, rng: ctx.rng, excludeId: ctx.excludeContrastId });
    return recipe ? toItem('contrast', buildContrastDecision(recipe, ctx.focus)) : null;
  },
  foreshadowing(ctx) {
    const planted = plantForeshadow({
      chatState: ctx.chatState,
      runtimeData: ctx.runtimeData,
      probe: ctx.probe,
      rng: ctx.rng,
      rate: ctx.rates.foreshadowing,
      domainContext: ctx.domainContext,
    });
    return planted ? toItem('foreshadowing', planted) : null;
  },
  negativeConstraints(ctx) {
    const constraints = (ctx.runtimeData?.singleTurnPool?.negativeConstraints || [])
      .filter((c) => domainAllowed(c.domains, ctx.domainContext));
    const picked = pickNegativeConstraint({
      constraints,
      primaryModuleId: ctx.primaryModuleId || '',
      allowPlayerImpersonation: ctx.globalSettings?.allowPlayerImpersonation === true,
      rng: ctx.rng,
    });
    if (!picked) return null;
    return toItem('negativeConstraints', buildSubtractionDecision(picked));
  },
};

function pickModuleForTrack(ctx) {
  const eligibleMods = getEffectiveModuleWeights(ctx.chatState, ctx.globalSettings, ctx.runtimeData, ctx.probe);
  if (eligibleMods.length === 0) return null;
  return pickWeighted(eligibleMods, (e) => e.weight, ctx.rng)?.mod || null;
}

/** 该轨此刻是否真的可以参选（词库存在、状态允许）。 */
function isTrackAvailable(key, ctx) {
  if (key === 'foreshadowing') {
    if (ctx.noSeeds || ctx.chatState?.activeForeshadowing) return false;
    return (ctx.runtimeData?.singleTurnPool?.delayedSeeds || []).length > 0;
  }
  if (key === 'contrast') return (ctx.runtimeData?.singleTurnPool?.contrastFormulas || []).length > 0;
  if (key === 'negativeConstraints') return (ctx.runtimeData?.singleTurnPool?.negativeConstraints || []).length > 0;
  if (key === 'slots') return (ctx.runtimeData?.furnaceAndSlots?.slotTemplates || []).length > 0;
  if (key === 'furnace') return Boolean(ctx.runtimeData?.furnaceAndSlots?.furnace);
  return true;
}

/**
 * 手抽保底：三层全未中时，按「第 2 层份额 → 第 3 层概率」加权必抽中 1 项。
 * 权重全为 0 时退化为等权，保证手抽永远有可见结果。
 */
function guaranteeOneTrack(ctx) {
  const pool = [
    ...DAILY_CORE_TRACK_KEYS.filter((key) => ctx.subs[key]),
    ...DAILY_INDEPENDENT_TRACK_KEYS.filter((key) => ctx.subs[key]),
  ].filter((key) => isTrackAvailable(key, ctx));
  const weightOf = (key) => (CORE_TRACK_KEYS.includes(key) ? ctx.shares[key] : ctx.rates[key]);
  while (pool.length > 0) {
    const picked = pickWeighted(pool, weightOf, ctx.rng) || pool[0];
    const idx = pool.indexOf(picked);
    if (idx >= 0) pool.splice(idx, 1);
    const item = TRACK_ATTEMPTS[picked]?.(ctx);
    if (item) return item;
  }
  return null;
}

/**
 * 完整本地日常流程（三层漏斗）：
 *   休眠 → 到期伏笔强回收 → 冷却 → 第 1 层总阀 → 第 2 层 4 选 1 → 第 3 层独立增强 → 组合包。
 *
 * 第 2 层与 UI 共用 computeTrackShares/pickCoreTrack：真实抽取概率严格等于展示占比。
 * 返回值保留旧 planSingleTurn 的全部兼容字段，并额外携带 items[]（本轮全部条目）。
 */
export function planDailyLocal({
  chatState,
  globalSettings,
  runtimeData,
  probe,
  rng = Math.random,
  forceTrigger = false,
  arcSqueeze = false,
  excludeCardIds = null,
  noSeeds = false,
  l1Only = false,
  excludeContrastId = null,
  guarantee = false,
  domainContext = null,
} = {}) {
  const excludeSet = excludeCardIds ? new Set(excludeCardIds) : null;
  if (chatState?.snoozeTurns > 0) return { triggered: false, reason: 'snoozed' };

  const subs = resolveDailySubModules(globalSettings, runtimeData);
  const rates = resolveDailyModuleRates(globalSettings);
  const { shares } = computeTrackShares(resolveDailyTrackWeights(globalSettings), subs);

  // 到期伏笔优先于触发率与冷却：这是上一轮埋下的债，必须兑现。
  if (subs.foreshadowing && !noSeeds) {
    const matured = maturedForeshadow({ chatState, runtimeData });
    if (matured) return buildDailyBundle([toItem('foreshadowing', matured)]);
  }

  if (!forceTrigger && chatState?.cooldownTurns > 0) return { triggered: false, reason: 'cooldown' };

  let rate = Number(globalSettings?.triggerRate ?? 70);
  if (arcSqueeze) rate = Number(globalSettings?.arcSingleTurnFreq ?? 35);
  else if ((chatState?.emptyStreak || 0) >= Number(globalSettings?.pityThreshold ?? 2)) rate = 95;
  if (!forceTrigger && rng() * 100 >= rate) return { triggered: false, reason: 'rolled_empty' };

  const ctx = {
    chatState,
    globalSettings,
    runtimeData,
    probe,
    rng,
    rates,
    subs,
    shares,
    noSeeds,
    excludeSet,
    forceL1Only: l1Only || arcSqueeze,
    excludeContrastId,
    domainContext,
    sched: buildSchedulingContext(chatState),
    focus: pickGravityFocus(runtimeData, probe, rng),
    primaryModuleId: '',
    gateFor: (mod) => phaseGate({
      moduleId: mod?.id || null,
      cursor: 0,
      contextSignal: detectContextSignal(probe),
    }),
  };

  const items = [];

  // 第 2 层 · 4 选 1 主玩法：恰好尝试 1 轨（不可用的轨按剩余占比重新归一化）。
  const coreAvailable = DAILY_CORE_TRACK_KEYS.filter((key) => subs[key] && shares[key] > 0 && isTrackAvailable(key, ctx));
  const coreTrack = pickCoreTrack(shares, rng, coreAvailable);
  if (coreTrack) {
    const item = TRACK_ATTEMPTS[coreTrack]?.(ctx);
    if (item) items.push(item);
  }

  // 第 3 层 · 独立增强：伏笔（无在途伏笔时才埋）与禁令（仅本轮确实出手时附带）。
  if (subs.foreshadowing && isTrackAvailable('foreshadowing', ctx) && rollTrackRate(rates.foreshadowing, rng)) {
    const item = TRACK_ATTEMPTS.foreshadowing(ctx);
    if (item) items.push(item);
  }
  if (items.length > 0 && subs.negativeConstraints && isTrackAvailable('negativeConstraints', ctx) && rollTrackRate(rates.negativeConstraints, rng)) {
    const item = TRACK_ATTEMPTS.negativeConstraints(ctx);
    if (item) items.push(item);
  }

  if (items.length === 0 && guarantee) {
    const forced = guaranteeOneTrack(ctx);
    if (forced) items.push(forced);
  }
  if (items.length === 0) {
    const anyEnabled = DAILY_TRACKS.some((track) => subs[track.key]);
    return { triggered: false, reason: anyEnabled ? 'empty_pool' : 'daily_all_off' };
  }
  return buildDailyBundle(items);
}

// ---------------------------------------------------------------- 决策模型 A 区候选

function cardEntry(mod, card, focus, lens) {
  const decision = buildCardDecision({ mod, card, focus, lens });
  return {
    track: 'card',
    label: `${mod.icon || '🃏'} ${card.title}`,
    text: card.text,
    decision,
  };
}

/**
 * 为四合一决策的 A 区组装候选：
 * 三层漏斗下 A 区只竞标**唯一被选中的核心轨**（coreTrack）：
 * - cards：单卡全池直扫或每模块代表卡；
 * - slots / furnace：各预拼 2 条；
 * - contrast：轮换抽取若干套错频配方。
 * 纯函数：绝不推进洗牌袋、游标或冷却。
 */
export function buildDailyBrainCandidates({
  chatState,
  globalSettings,
  runtimeData,
  probe,
  rng = Math.random,
  excludeCardIds = null,
  l1Only = false,
  maxCandidates = 48,
  domainContext = null,
  contrastBudget = 5,
  coreTrack = null,
}) {
  const excludeSet = excludeCardIds ? new Set(excludeCardIds) : null;
  const subs = resolveDailySubModules(globalSettings, runtimeData);
  const entries = [];
  if (!coreTrack || !CORE_TRACK_KEYS.includes(coreTrack) || !subs[coreTrack]) return entries;

  const eligibleMods = getEffectiveModuleWeights(chatState, globalSettings, runtimeData, probe);
  const sched = buildSchedulingContext(chatState);
  const focus = pickGravityFocus(runtimeData, probe, rng);
  const formulas = (runtimeData?.singleTurnPool?.contrastFormulas || [])
    .filter((f) => domainAllowed(f.domains, domainContext, { strict: true }));
  const cardBudget = Math.max(0, maxCandidates);
  const totalEligibleCards = eligibleMods.reduce((sum, e) => sum + (e.mod.cards?.length || 0), 0);

  if (coreTrack === 'cards' && cardBudget > 0 && eligibleMods.length > 0) {
    const gateFor = (mod) => phaseGate({ moduleId: mod.id, cursor: sched.phaseCursors?.[mod.id] || 0, contextSignal: detectContextSignal(probe) });
    if (totalEligibleCards <= cardBudget) {
      for (const { mod } of eligibleMods) {
        const gate = gateFor(mod);
        for (const card of mod.cards || []) {
          if (excludeSet?.has(card.id)) continue;
          if (l1Only && card.level !== 'L1') continue;
          if (!isPhaseAllowed(card, gate)) continue;
          if (!checkItemEligibility(card, probe, globalSettings)) continue;
          entries.push(cardEntry(mod, card, focus, null));
        }
      }
    } else {
      for (const { mod } of eligibleMods) {
        if (entries.length >= cardBudget) break;
        const draw = drawFromShuffleBag(mod, chatState, globalSettings, probe, l1Only, excludeSet, rng, sched, gateFor(mod));
        if (draw?.card) entries.push(cardEntry(mod, draw.card, focus, resolveLens(mod.id, runtimeData, rng)));
      }
    }
  }

  const modForAmmo = eligibleMods.length
    ? pickWeighted(eligibleMods, (e) => e.weight, rng)?.mod
    : (runtimeData?.singleTurnPool?.modules || [])[0];
  if (modForAmmo && coreTrack === 'slots') {
    for (let i = 0; i < 2; i += 1) {
      const slot = fillSlotTemplate(modForAmmo, runtimeData, rng, domainContext);
      if (slot) entries.push({
        track: 'slot',
        label: `🧩 ${slot.title}`,
        text: slot.text,
        decision: buildSlotDecision({ mod: modForAmmo, slot, focus }),
      });
    }
  }
  if (modForAmmo && coreTrack === 'furnace') {
    for (let i = 0; i < 2; i += 1) {
      const sparks = drawFurnaceSparks(modForAmmo, runtimeData, rng, domainContext);
      if (sparks) entries.push({
        track: 'furnace',
        label: `🔥 ${sparks.title}`,
        text: sparks.text,
        decision: buildFurnaceDecision({ mod: modForAmmo, sparks, focus }),
      });
    }
  }
  const contrastPool = coreTrack === 'contrast' ? Math.min(formulas.length, Math.max(0, contrastBudget)) : 0;
  if (contrastPool > 0) {
    // 每轮轮换抽取 4–6 套进场竞标，绝不把 16 套全塞死挤爆单卡额度。
    const offset = Math.floor(rng() * Math.max(1, formulas.length));
    const rotated = [...formulas.slice(offset), ...formulas.slice(0, offset)].slice(0, contrastPool);
    for (const recipe of rotated) {
      entries.push({
        track: 'contrast',
        label: `⚡ 错频·${recipe.title}`,
        text: `${recipe.container} × ${recipe.payload}：${recipe.cue}`,
        decision: buildContrastDecision(recipe, focus),
      });
    }
  }
  return entries;
}
