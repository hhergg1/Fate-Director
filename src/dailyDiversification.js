/**
 * 日常多元化纯函数库（v1.1.0 / 词库 v5.2）。
 *
 * 单一职责：把「日常这一轮到底产出什么」拆成可独立开关的轨道——
 *   核心轨（互斥择一）：主题卡 / 槽位 / 熔炉 / 错频对撞 / 伏笔埋笔或回收
 *   修饰层（至多一条）：导演减法禁令
 *
 * 全部函数不读写外部状态、不访问 DOM、不依赖 SillyTavern，且一律支持注入 rng，
 * 因此本地模式与决策模型模式可以复用同一套候选生成逻辑。
 */
import { MODULE_ORDER } from './constants.js';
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

export const CORE_TRACK_KEYS = Object.freeze(['cards', 'slots', 'furnace', 'contrast', 'foreshadowing']);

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
    const st = blocks[mod.id] || 'off';
    if (st === 'x1' || st === 'x2' || st === 'x3') {
      if (!checkItemEligibility(mod, probe, globalSettings)) continue;
      explicitActive.push({ mod, weight: (st === 'x3' ? 3 : st === 'x2' ? 2 : 1) * moduleRoutingMultiplier(mod, probe) });
    }
  }

  if (explicitActive.length > 0) return explicitActive;

  const safePool = new Set(
    Array.isArray(globalSettings?.safeRandomPool) && globalSettings.safeRandomPool.length > 0
      ? globalSettings.safeRandomPool
      : MODULE_ORDER.filter((m) => m.safeRandom).map((m) => m.id)
  );

  const fallback = [];
  for (const mod of modules) {
    const st = blocks[mod.id] || 'off';
    if (st === 'blocked') continue;
    if (!safePool.has(mod.id)) continue;
    if (!checkItemEligibility(mod, probe, globalSettings)) continue;
    fallback.push({ mod, weight: moduleRoutingMultiplier(mod, probe) });
  }
  return fallback;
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

export function fillSlotTemplate(mod, runtimeData, rng = Math.random) {
  const templates = runtimeData?.furnaceAndSlots?.slotTemplates || [];
  const banks = runtimeData?.furnaceAndSlots?.slotBanks || {};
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

  return { id: tpl.id, title: `槽位·${tpl.name}`, text: filled, level: 'L1' };
}

export function drawFurnaceSparks(mod, runtimeData, rng = Math.random) {
  const furnace = runtimeData?.furnaceAndSlots?.furnace;
  if (!furnace) return null;

  let trackKey = 'general';
  if (mod.id === 'edge_tease' || mod.id === 'nsfw_play') trackKey = 'intimate';
  else if (mod.id === 'combat_tactic') trackKey = 'combat';
  else if (['mystery_hook', 'dilemma_bargain', 'bond_depth'].includes(mod.id)) trackKey = 'dramatic';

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
  });
}

export function buildFurnaceDecision({ mod, sparks, focus }) {
  return baseDecision(mod, {
    kind: 'furnace', cardId: sparks.id, title: sparks.title, level: sparks.level,
    focus: focus?.name || '', cueText: sparks.text,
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

/** 埋设新伏笔：已有活动伏笔时绝不叠加（并发上限 1）。 */
export function plantForeshadow({ chatState, runtimeData, probe, rng = Math.random }) {
  if (chatState?.activeForeshadowing) return null;
  const seeds = runtimeData?.singleTurnPool?.delayedSeeds || [];
  if (seeds.length === 0) return null;
  if (rng() >= FORESHADOW_PLANT_RATE) return null;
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

// ---------------------------------------------------------------- 核心轨分配

function tryModuleTrack(kind, { chatState, globalSettings, runtimeData, probe, rng, excludeSet, forceL1Only, sched, gate, focus, subs }) {
  const eligibleMods = getEffectiveModuleWeights(chatState, globalSettings, runtimeData, probe);
  if (eligibleMods.length === 0) return null;
  const mod = pickWeighted(eligibleMods, (e) => e.weight, rng)?.mod;
  if (!mod) return null;

  if (kind === 'slot') {
    const slot = fillSlotTemplate(mod, runtimeData, rng);
    if (slot) return buildSlotDecision({ mod, slot, focus });
    if (subs?.furnace === false) {
      const draw = drawFromShuffleBag(mod, chatState, globalSettings, probe, forceL1Only, excludeSet, rng, sched, gate);
      return draw?.card ? buildCardDecision({ mod, card: draw.card, focus, lens: resolveLens(mod.id, runtimeData, rng) }) : null;
    }
  }
  if (kind === 'furnace') {
    const sparks = drawFurnaceSparks(mod, runtimeData, rng);
    if (sparks) return buildFurnaceDecision({ mod, sparks, focus });
  }
  const draw = drawFromShuffleBag(mod, chatState, globalSettings, probe, forceL1Only, excludeSet, rng, sched, gate);
  if (draw?.card) {
    return buildCardDecision({ mod, card: draw.card, focus, lens: resolveLens(mod.id, runtimeData, rng) });
  }
  if (kind !== 'furnace' && subs?.furnace !== false) {
    const sparks = drawFurnaceSparks(mod, runtimeData, rng);
    if (sparks) return buildFurnaceDecision({ mod, sparks, focus });
  }
  return null;
}

/**
 * 本地核心轨分配：伏笔到期优先；否则按 卡/槽/炉/错频 的权重抽一条可行轨。
 * 任何一条轨抽空都会自动换轨重试，全不可行时返回 null（调用方安全空跑）。
 */
export function pickCoreTrack({ chatState, globalSettings, runtimeData, probe, rng = Math.random, excludeSet = null, forceL1Only = false, excludeContrastId = null }) {
  const subs = resolveDailySubModules(globalSettings, runtimeData);
  const ammoW = globalSettings?.ammoWeights || { card: 65, slot: 20, furnace: 15 };
  const contrastRate = Math.max(0, Math.min(0.5, Number(globalSettings?.contrastRate ?? 0.12)));
  const formulas = runtimeData?.singleTurnPool?.contrastFormulas || [];

  const tracks = [];
  if (subs.cards) tracks.push({ kind: 'card', w: Number(ammoW.card ?? 65) });
  if (subs.slots) tracks.push({ kind: 'slot', w: Number(ammoW.slot ?? 20) });
  if (subs.furnace) tracks.push({ kind: 'furnace', w: Number(ammoW.furnace ?? 15) });
  if (subs.contrast && formulas.length) tracks.push({ kind: 'contrast', w: Math.max(1, contrastRate * 100) });

  const sched = buildSchedulingContext(chatState);
  const gate = phaseGate({ moduleId: null, cursor: 0, contextSignal: detectContextSignal(probe) });
  const focus = pickGravityFocus(runtimeData, probe, rng);

  const pool = tracks.filter((t) => t.w > 0);
  while (pool.length > 0) {
    const picked = pickWeighted(pool, (t) => t.w, rng);
    const idx = pool.indexOf(picked);
    if (idx >= 0) pool.splice(idx, 1);
    if (!picked) break;
    if (picked.kind === 'contrast') {
      const recipe = pickContrastRecipe({ formulas, chatState, rng, excludeId: excludeContrastId });
      if (recipe) return buildContrastDecision(recipe, focus);
      continue;
    }
    const res = tryModuleTrack(
      picked.kind === 'card' ? 'card' : picked.kind,
      { chatState, globalSettings, runtimeData, probe, rng, excludeSet, forceL1Only, sched, gate, focus, subs },
    );
    if (res) return res;
  }
  return null;
}

/**
 * 完整本地日常流程：休眠 → 到期伏笔 → 冷却 → 触发率 → 埋笔 → 核心轨 → 减法层。
 * 返回值与旧 planSingleTurn 完全兼容，额外携带 contrast / subtraction / foreshadow 字段。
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
} = {}) {
  const excludeSet = excludeCardIds ? new Set(excludeCardIds) : null;
  if (chatState?.snoozeTurns > 0) return { triggered: false, reason: 'snoozed' };

  const subs = resolveDailySubModules(globalSettings, runtimeData);

  // 到期伏笔优先于触发率与冷却：这是上一轮埋下的债，必须兑现。
  if (subs.foreshadowing && !noSeeds) {
    const matured = maturedForeshadow({ chatState, runtimeData });
    if (matured) return matured;
  }

  if (!forceTrigger && chatState?.cooldownTurns > 0) return { triggered: false, reason: 'cooldown' };

  let rate = Number(globalSettings?.triggerRate ?? 70);
  if (arcSqueeze) rate = Number(globalSettings?.arcSingleTurnFreq ?? 35);
  else if ((chatState?.emptyStreak || 0) >= Number(globalSettings?.pityThreshold ?? 2)) rate = 95;
  if (!forceTrigger && rng() * 100 >= rate) return { triggered: false, reason: 'rolled_empty' };

  // 轻量埋笔：与其它核心轨互斥，成功即本轮主产出。
  if (subs.foreshadowing && !noSeeds) {
    const planted = plantForeshadow({ chatState, runtimeData, probe, rng });
    if (planted) return planted;
  }

  const core = pickCoreTrack({
    chatState, globalSettings, runtimeData, probe, rng, excludeSet,
    forceL1Only: l1Only || arcSqueeze, excludeContrastId,
  });
  if (!core) {
    const noCore = !CORE_TRACK_KEYS.some((key) => subs[key]);
    return { triggered: false, reason: noCore ? 'daily_all_off' : 'empty_pool' };
  }

  if (subs.negativeConstraints && rng() < Number(globalSettings?.negativeConstraintRate ?? 0.30)) {
    const subtraction = pickNegativeConstraint({
      constraints: runtimeData?.singleTurnPool?.negativeConstraints || [],
      primaryModuleId: core.moduleId,
      allowPlayerImpersonation: globalSettings?.allowPlayerImpersonation === true,
      rng,
    });
    if (subtraction) core.subtraction = subtraction;
  }
  return core;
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
 * - 单卡全池直扫或每模块代表卡；
 * - 槽位 / 熔炉各预拼 2 条；
 * - 8 套错频配方全部进场。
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
}) {
  const excludeSet = excludeCardIds ? new Set(excludeCardIds) : null;
  const subs = resolveDailySubModules(globalSettings, runtimeData);
  const entries = [];
  if (!subs.cards && !subs.slots && !subs.furnace && !subs.contrast) return entries;

  const eligibleMods = getEffectiveModuleWeights(chatState, globalSettings, runtimeData, probe);
  const sched = buildSchedulingContext(chatState);
  const focus = pickGravityFocus(runtimeData, probe, rng);
  const fixedCount = (subs.slots ? 2 : 0) + (subs.furnace ? 2 : 0) + (subs.contrast ? 8 : 0);
  const cardBudget = Math.max(0, maxCandidates - fixedCount);
  const totalEligibleCards = eligibleMods.reduce((sum, e) => sum + (e.mod.cards?.length || 0), 0);

  if (subs.cards && cardBudget > 0 && eligibleMods.length > 0) {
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
  if (modForAmmo && subs.slots) {
    for (let i = 0; i < 2; i += 1) {
      const slot = fillSlotTemplate(modForAmmo, runtimeData, rng);
      if (slot) entries.push({
        track: 'slot',
        label: `🧩 ${slot.title}`,
        text: slot.text,
        decision: buildSlotDecision({ mod: modForAmmo, slot, focus }),
      });
    }
  }
  if (modForAmmo && subs.furnace) {
    for (let i = 0; i < 2; i += 1) {
      const sparks = drawFurnaceSparks(modForAmmo, runtimeData, rng);
      if (sparks) entries.push({
        track: 'furnace',
        label: `🔥 ${sparks.title}`,
        text: sparks.text,
        decision: buildFurnaceDecision({ mod: modForAmmo, sparks, focus }),
      });
    }
  }
  if (subs.contrast) {
    for (const recipe of (runtimeData?.singleTurnPool?.contrastFormulas || [])) {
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
