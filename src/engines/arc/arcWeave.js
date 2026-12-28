/**
 * 故事链 v2.0 纯机械「织布引擎」。
 *
 * 本模块只做确定性状态推演与抽牌，不发起任何网络 / LLM / 后台任务：
 *   - resolveArcSubState：实时子态（七枚举）
 *   - drawArcHand：反饥饿题材轮转 + 落子/高潮双材编织 + 14 维 70/30 镜头 + 分阶段暗牌
 *   - ensure / reroll / lock / focus / arm / skip / jump：手牌与挂挡操作
 *   - hydrateArcState：读档 / 切聊后的派生字段与非破坏性补牌
 *   - buildArcTurnDecision：给 promptComposer 的只读快照
 */
import {
  ARC_CARD_SUB_STATES,
  ARC_ENDINGS,
  ARC_MANUAL_OVERRIDES,
  ARC_ONION_MODES,
  ARC_PACES,
  ARC_SUB_STATES,
  ARC_REMIND_INTERVAL_DEFAULT,
  normalizeArcRemindInterval,
  STORY_DOMAIN_IDS,
  STORY_VECTOR_IDS,
} from '../../core/schema.js';
import { isAnyStoryVectorId, isAnyToneId } from '../../constants.js';

export const STORY_VECTOR_CYCLE_MAX = 14;
export const STORY_RECENT_VECTOR_MAX = 3;
export const STORY_USED_WORD_MAX = 24;
export const STORY_RECYCLE_COOLDOWN = 5;

export const SUB_STATE_LABELS = Object.freeze({
  plant: '切入',
  play_rest: '呼吸',
  play_weave: '织招',
  pivot: '落子',
  finale_plant: '尾声',
  finale_afterglow_card: '余韵牌',
  finale_afterglow: '余韵',
});

export const SUB_STATE_ICONS = Object.freeze({
  plant: '🌱',
  play_rest: '🫧',
  play_weave: '🧵',
  pivot: '⚡',
  finale_plant: '🎬',
  finale_afterglow_card: '🃏',
  finale_afterglow: '🌙',
});

export const HAND_STATE_LABELS = Object.freeze({
  plant: '切入牌',
  play_weave: '织招牌',
  pivot: '落子双牌',
  finale_plant: '尾声牌',
  finale_afterglow_card: '余韵牌',
});

const INTENSITY_RANK = { light: 0, tension: 1, intense: 2 };
const PHASE_ORDER = ['P1', 'P2', 'P3', 'P4'];
const VECTOR_PHASE_FALLBACK = {
  P1: ['V01', 'V03', 'V04', 'V06', 'V08', 'V09', 'V10', 'V13', 'V14'],
  P2: ['V02', 'V03', 'V04', 'V05', 'V06', 'V07', 'V08', 'V09', 'V10', 'V11', 'V13', 'V14'],
  P3: ['V01', 'V02', 'V03', 'V04', 'V05', 'V06', 'V07', 'V10', 'V11', 'V13', 'V14'],
  P4: ['V03', 'V08', 'V09', 'V12'],
};

const asArray = (value) => (Array.isArray(value) ? value : value == null ? [] : [value]);
const asText = (value, max = 240) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const clampInt = (value, min, max, fallback = 0) => {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};

function hashShort(text) {
  let h = 2166136261;
  const str = String(text ?? '');
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36).slice(0, 8);
}

function uniqueIds(list) {
  const out = [];
  for (const item of list || []) {
    if (typeof item !== 'string' || !item || out.includes(item)) continue;
    out.push(item);
  }
  return out;
}

function pickRandom(list, rng) {
  if (!Array.isArray(list) || list.length === 0) return null;
  const index = Math.max(0, Math.min(list.length - 1, Math.floor(Number(rng()) * list.length)));
  return list[index] || null;
}

const lexiconIndexCache = new WeakMap();

function phaseCardsOf(module, phase) {
  const bucket = module?.phases?.[phase];
  if (Array.isArray(bucket)) return bucket;
  if (bucket && Array.isArray(bucket.vectors)) return bucket.vectors;
  if (Array.isArray(module?.vectors)) return module.vectors.filter((entry) => entry?.phase === phase);
  return [];
}

function getLexiconIndex(lexicon) {
  if (!lexicon || typeof lexicon !== 'object') {
    return {
      modules: [], moduleById: new Map(), moduleCardById: new Map(), moduleNameById: new Map(),
      dimensions: [], vectorCardById: new Map(), vectorDimById: new Map(),
      skeletons: [], skeletonById: new Map(), twists: [], twistById: new Map(),
      endingById: new Map(), endingTones: [],
    };
  }
  if (lexiconIndexCache.has(lexicon)) return lexiconIndexCache.get(lexicon);
  const modules = Array.isArray(lexicon.modules) ? lexicon.modules : [];
  const moduleById = new Map(modules.map((m) => [m.id, m]));
  const moduleCardById = new Map();
  const moduleNameById = new Map();
  for (const module of modules) {
    moduleNameById.set(module.id, module.name || module.id);
    for (const phase of PHASE_ORDER) {
      for (const entry of phaseCardsOf(module, phase)) {
        if (!entry || !entry.id) continue;
        moduleCardById.set(entry.id, {
          id: entry.id,
          moduleId: module.id,
          moduleName: module.name || module.id,
          phase: entry.phase || phase,
          text: asText(entry.text, 260),
        });
      }
    }
  }
  const dimensions = Array.isArray(lexicon.dimensions) ? lexicon.dimensions : [];
  const vectorCardById = new Map();
  const vectorDimById = new Map();
  for (const dim of dimensions) {
    vectorDimById.set(dim.id, dim);
    for (const entry of Array.isArray(dim.vectors) ? dim.vectors : []) {
      if (!entry || !entry.id) continue;
      vectorCardById.set(entry.id, {
        id: entry.id,
        dimId: dim.id,
        dimName: dim.name || dim.id,
        text: asText(entry.text, 260),
      });
    }
  }
  const skeletons = Array.isArray(lexicon.skeletons) ? lexicon.skeletons : [];
  const twists = Array.isArray(lexicon.twists) ? lexicon.twists : [];
  const endingTones = Array.isArray(lexicon.endingTones) ? lexicon.endingTones : [];
  const index = {
    modules,
    moduleById,
    moduleCardById,
    moduleNameById,
    dimensions,
    vectorCardById,
    vectorDimById,
    skeletons,
    skeletonById: new Map(skeletons.map((s) => [s.id, s])),
    twists,
    twistById: new Map(twists.map((t) => [t.id, t])),
    endingTones,
    endingById: new Map(endingTones.map((t) => [t.id, t])),
  };
  lexiconIndexCache.set(lexicon, index);
  return index;
}

export function isCardSubState(subState) {
  return ARC_CARD_SUB_STATES.includes(subState);
}

export function resolveArcSubState(activeArc) {
  if (!activeArc || !Array.isArray(activeArc.beats) || activeArc.beats.length === 0) return 'plant';
  const stage = clampInt(activeArc.stageIndex, 0, Math.max(0, activeArc.beats.length - 1), 0);
  const turns = Math.max(0, Math.floor(Number(activeArc.turnsInBeat) || 0));
  const finalStage = stage >= activeArc.beats.length - 1;
  const manual = ARC_MANUAL_OVERRIDES.includes(activeArc.manualRestOverride)
    ? activeArc.manualRestOverride
    : null;
  if (finalStage) {
    if (turns === 0) return 'finale_plant';
    if (manual === 'force_weave') return 'finale_afterglow_card';
    return 'finale_afterglow';
  }
  if (turns === 0) return 'plant';
  if (activeArc.pivotArmed === true) return 'pivot';
  if (manual === 'force_rest') return 'play_rest';
  if (manual === 'force_weave') return 'play_weave';
  const twist = activeArc.twist;
  if (
    twist && twist.triggered !== true
    && stage === twist.targetStageIndex
    && (twist.lifecycle === 'mid_ambush' || twist.lifecycle === 'two_stage')
    && turns === 1
  ) {
    return 'play_weave';
  }
  if (activeArc.paceMode === 'compact') return 'play_weave';
  return turns % 2 === 1 ? 'play_rest' : 'play_weave';
}

/**
 * 阶段推进提醒是否到点：暂停 / 挂起落子 / 关闭提醒时一律不提醒。
 * 纯读取，不改 activeArc；Swipe 重投的轮数正确性由快照回滚保证。
 */
export function isArcAdvanceRemindDue(activeArc) {
  return Boolean(
    activeArc
    && !activeArc.paused
    && activeArc.remindInterval > 0
    && !activeArc.pivotArmed
    && activeArc.nextRemindTurn != null
    && activeArc.turnsInBeat >= activeArc.nextRemindTurn,
  );
}

/** 新节从 0 轮开始时，下一次提醒落在第 remindInterval 轮；关闭则 null。 */
export function nextRemindTurnForNewBeat(activeArc) {
  const interval = normalizeArcRemindInterval(activeArc?.remindInterval, ARC_REMIND_INTERVAL_DEFAULT);
  return interval > 0 ? interval : null;
}

/** 「⏳ X 轮后再说」：仅当提醒开启时，从当前已演轮数顺延 X 轮。 */
export function snoozeArcAdvanceReminder(activeArc) {
  if (!activeArc || typeof activeArc !== 'object') return null;
  if (!(activeArc.remindInterval > 0)) return activeArc.nextRemindTurn ?? null;
  const turns = Math.max(0, Math.floor(Number(activeArc.turnsInBeat) || 0));
  activeArc.nextRemindTurn = turns + Number(activeArc.remindInterval);
  return activeArc.nextRemindTurn;
}

/**
 * 运行中修改提醒间隔，并让下一次提醒符合直觉：
 * - 关闭、或此前已到点：从当前轮数重新顺延 X 轮；
 * - 此前未到点：设为 max(当前+1, X)，若当前轮数已 ≥ X 则设为 当前+X。
 */
export function setArcRemindInterval(activeArc, nextX) {
  if (!activeArc || typeof activeArc !== 'object') return 0;
  const turns = Math.max(0, Math.floor(Number(activeArc.turnsInBeat) || 0));
  const prevInterval = normalizeArcRemindInterval(activeArc.remindInterval, ARC_REMIND_INTERVAL_DEFAULT);
  const prevNextRaw = activeArc.nextRemindTurn;
  const prevNext = prevNextRaw === null || prevNextRaw === undefined || prevNextRaw === ''
    ? null
    : Number(prevNextRaw);
  const wasTriggered = prevInterval > 0
    && prevNext !== null
    && Number.isFinite(prevNext)
    && turns >= prevNext;
  const interval = normalizeArcRemindInterval(nextX, prevInterval);
  activeArc.remindInterval = interval;
  if (interval === 0) {
    activeArc.nextRemindTurn = null;
  } else if (prevInterval === 0 || wasTriggered) {
    activeArc.nextRemindTurn = turns + interval;
  } else if (turns >= interval) {
    activeArc.nextRemindTurn = turns + interval;
  } else {
    activeArc.nextRemindTurn = Math.max(turns + 1, interval);
  }
  return interval;
}

/** @deprecated v7 名称兼容别名，等价于 resolveArcSubState。 */
export const resolveArcTurnState = resolveArcSubState;

export function computeArcDomains(selectedThemes, lexicon) {
  const idx = getLexiconIndex(lexicon);
  const out = new Set();
  for (const theme of selectedThemes || []) {
    const module = idx.moduleById.get(theme?.id);
    for (const domain of asArray(module?.domains)) {
      if (typeof domain === 'string' && domain) out.add(domain);
    }
  }
  return [
    ...STORY_DOMAIN_IDS.filter((domain) => out.has(domain)),
    ...[...out].filter((domain) => !STORY_DOMAIN_IDS.includes(domain)).sort(),
  ];
}

export function computeIntensityTier(selectedThemes, lexicon) {
  const idx = getLexiconIndex(lexicon);
  const primaries = (selectedThemes || []).filter((theme) => theme?.primary === true);
  const use = primaries.length > 0 ? primaries : (selectedThemes || []);
  let rank = -1;
  for (const theme of use) {
    const module = idx.moduleById.get(theme?.id);
    const tier = module?.intensity && INTENSITY_RANK[module.intensity] != null
      ? INTENSITY_RANK[module.intensity]
      : INTENSITY_RANK.tension;
    if (tier > rank) rank = tier;
  }
  if (rank < 0) return 'tension';
  return Object.keys(INTENSITY_RANK).find((key) => INTENSITY_RANK[key] === rank) || 'tension';
}

function sortedThemes(activeArc, lexicon) {
  const idx = getLexiconIndex(lexicon);
  const starve = activeArc?.starvation && typeof activeArc.starvation === 'object' ? activeArc.starvation : {};
  return (activeArc?.selectedThemes || [])
    .map((theme, order) => ({
      ...theme,
      order,
      module: idx.moduleById.get(theme.id) || null,
      score: (theme.primary ? 1.5 : 1.0) + Math.max(0, Number(starve[theme.id]) || 0) * 0.65,
    }))
    .filter((theme) => theme.module)
    .sort((a, b) => b.score - a.score || (b.primary ? 1 : 0) - (a.primary ? 1 : 0) || a.order - b.order);
}

function isSoloOnlySelection(activeArc, lexicon, dailyIsPureSolo) {
  if (dailyIsPureSolo) return true;
  const idx = getLexiconIndex(lexicon);
  const themes = Array.isArray(activeArc?.selectedThemes) ? activeArc.selectedThemes : [];
  if (themes.length === 0) return false;
  return themes.every((theme) => idx.moduleById.get(theme.id)?.soloOnly === true);
}

function allowedPhasesForDraw(phase) {
  if (phase === 'P1') return ['P1', 'P2'];
  if (phase === 'P2') return ['P2', 'P1', 'P3'];
  if (phase === 'P3') return ['P3', 'P2'];
  return ['P4'];
}

/**
 * 单题材抽牌：当前相位 → 无倒挂相邻相位 → 同相位回收（近 5 轮冷却优先）。
 * 绝不把 P4 借给 P1/P2/P3。
 */
function pickCardForModule(module, phase, usedWordIds, excludeIds, rng) {
  const used = new Set(usedWordIds || []);
  const excluded = new Set(excludeIds || []);
  const phases = allowedPhasesForDraw(phase);
  const allEntries = [];
  const entriesByPhase = new Map();
  for (const p of phases) {
    const entries = phaseCardsOf(module, p)
      .filter((entry) => entry && entry.id && !excluded.has(entry.id))
      .map((entry) => ({
        id: entry.id,
        moduleId: module.id,
        moduleName: module.name || module.id,
        phase: entry.phase || p,
        text: asText(entry.text, 260),
      }));
    entriesByPhase.set(p, entries);
    allEntries.push(...entries);
  }
  // 第一层：当前相位
  const fresh = (entriesByPhase.get(phase) || []).filter((entry) => !used.has(entry.id));
  if (fresh.length > 0) return pickRandom(fresh, rng);
  // 第二层：相邻无倒挂相位借牌
  for (const p of phases.slice(1)) {
    const borrow = (entriesByPhase.get(p) || []).filter((entry) => !used.has(entry.id));
    if (borrow.length > 0) return pickRandom(borrow, rng);
  }
  // 第三层：回收已用池（保留最近冷却屏蔽）
  const recentUsed = new Set((usedWordIds || []).slice(-STORY_RECYCLE_COOLDOWN));
  const recycled = allEntries.filter((entry) => !recentUsed.has(entry.id));
  if (recycled.length > 0) return pickRandom(recycled, rng);
  // 第四层：冷却也清空后的最后兜底，保证绝不因抽空而报错
  if (allEntries.length > 0) return pickRandom(allEntries, rng);
  return null;
}

function pickThemesForHand(activeArc, lexicon, subState) {
  const sorted = sortedThemes(activeArc, lexicon);
  if (sorted.length === 0) return [];
  const primaryPool = sorted.filter((item) => item.primary);
  const firstPool = primaryPool.length > 0 ? primaryPool : sorted;
  let first = firstPool[0] || null;
  if (subState === 'play_weave' || subState === 'finale_afterglow_card') {
    first = sorted[0] || null;
  }
  const wantsDouble = subState === 'pivot' || subState === 'finale_plant'
    || (subState === 'play_weave' && activeArc?.beats?.[activeArc.stageIndex]?.phase === 'P3');
  let second = null;
  if (wantsDouble && sorted.length >= 2 && first) {
    const rest = sorted.filter((item) => item.id !== first.id);
    const flavors = rest.filter((item) => !item.primary);
    const flavorPool = flavors.length > 0 ? flavors : rest;
    second = flavorPool[0] || null;
  }
  return [first, second].filter(Boolean);
}

function vectorConflictSet(activeArc, lexicon, handModules) {
  const idx = getLexiconIndex(lexicon);
  const tags = new Set();
  for (const moduleId of handModules) {
    const module = idx.moduleById.get(moduleId);
    for (const tag of asArray(module?.conflictTags)) {
      if (typeof tag === 'string' && tag) tags.add(tag);
    }
  }
  return tags;
}

function pickVectorDimension(activeArc, lexicon, beat, {
  dailyIsPureSolo = false,
  handModules = [],
  excludeVectorIds = [],
  usedWordIds = [],
  rng = Math.random,
} = {}) {
  const idx = getLexiconIndex(lexicon);
  const recent = new Set(asArray(activeArc.recentVectorIds));
  const cycle = new Set(asArray(activeArc.usedVectorCycle));
  const exclude = new Set(excludeVectorIds);
  const usedWords = new Set(usedWordIds);
  const conflicts = vectorConflictSet(activeArc, lexicon, handModules);
  const soloOnly = isSoloOnlySelection(activeArc, lexicon, dailyIsPureSolo);
  const phase = beat?.phase || 'P1';
  const affinity = new Set(asArray(beat?.vectorAffinity));
  const legal = [];
  for (const dim of idx.dimensions) {
    if (!isAnyStoryVectorId(dim.id)) continue;
    const allowedPhases = asArray(dim.phaseAffinity);
    if (allowedPhases.length > 0 && !allowedPhases.includes(phase)) continue;
    if (dim.id === 'V10' && soloOnly) continue;
    const dimTags = asArray(dim.conflictTags);
    if (dimTags.some((tag) => conflicts.has(tag))) continue;
    legal.push(dim);
  }
  if (legal.length === 0) return null;
  const notRecent = legal.filter((dim) => !recent.has(dim.id));
  const poolBase = notRecent.length > 0 ? notRecent : legal;
  const notCycle = poolBase.filter((dim) => !cycle.has(dim.id));
  const usable = notCycle.length > 0 ? notCycle : poolBase;
  const affinityPool = usable.filter((dim) => affinity.has(dim.id));
  const crossPool = usable.filter((dim) => !affinity.has(dim.id));
  const roll = Number(rng());
  let pool = roll < 0.7 ? affinityPool : crossPool;
  if (pool.length === 0) pool = roll < 0.7 ? crossPool : affinityPool;
  if (pool.length === 0) pool = usable;
  const dim = pickRandom(pool, rng);
  if (!dim) return null;
  const entries = (Array.isArray(dim.vectors) ? dim.vectors : [])
    .filter((entry) => entry && entry.id && !exclude.has(entry.id) && !usedWords.has(entry.id))
    .map((entry) => ({ id: entry.id, dimId: dim.id, dimName: dim.name || dim.id, text: asText(entry.text, 260) }));
  if (entries.length === 0) {
    const fallbackEntries = (Array.isArray(dim.vectors) ? dim.vectors : [])
      .filter((entry) => entry && entry.id && !exclude.has(entry.id))
      .map((entry) => ({ id: entry.id, dimId: dim.id, dimName: dim.name || dim.id, text: asText(entry.text, 260) }));
    return pickRandom(fallbackEntries, rng);
  }
  return pickRandom(entries, rng);
}

function resolveTwistAction(activeArc, subState) {
  const twist = activeArc?.twist;
  if (!twist || twist.triggered === true) return null;
  const stage = clampInt(activeArc.stageIndex, 0, Math.max(0, (activeArc.beats?.length || 1) - 1), 0);
  const base = {
    id: twist.id || '',
    title: twist.title || '',
  };
  if (twist.lifecycle === 'two_stage') {
    if (subState === 'plant' && stage === twist.seedStageIndex && twist.seeded !== true) {
      return { ...base, mode: 'seed', text: twist.seedCue || '' };
    }
    if ((subState === 'pivot' || subState === 'play_weave') && stage === twist.targetStageIndex) {
      return { ...base, mode: 'reveal', text: twist.revealCue || '' };
    }
    return null;
  }
  if (twist.lifecycle === 'mid_ambush') {
    if ((subState === 'pivot' || subState === 'play_weave') && stage === twist.targetStageIndex) {
      return { ...base, mode: 'reveal', text: twist.revealCue || '' };
    }
    return null;
  }
  if (twist.lifecycle === 'finale_encore' && subState === 'finale_plant') {
    return { ...base, mode: 'reveal', text: twist.revealCue || '' };
  }
  return null;
}

/**
 * 零副作用抽一手牌。返回 pendingHand 或 null（无牌态 / 无可用题材）。
 *
 * @param {object} activeArc
 * @param {object} lexicon
 * @param {{excludeCardIds?:string[],excludeVectorIds?:string[],dailyIsPureSolo?:boolean,rng?:Function,subState?:string}} [options]
 */
export function drawArcHand(activeArc, lexicon, options = {}) {
  if (!activeArc || !Array.isArray(activeArc.beats) || activeArc.beats.length === 0) return null;
  const subState = options.subState || resolveArcSubState(activeArc);
  if (!isCardSubState(subState)) return null;
  const stage = clampInt(activeArc.stageIndex, 0, Math.max(0, activeArc.beats.length - 1), 0);
  const beat = activeArc.beats[stage] || activeArc.beats[0];
  const rng = typeof options.rng === 'function' ? options.rng : Math.random;
  const idx = getLexiconIndex(lexicon);
  if (idx.modules.length === 0) return null;
  const themes = pickThemesForHand(activeArc, lexicon, subState);
  if (themes.length === 0) return null;
  const usedWordIds = uniqueIds(activeArc.usedWordIds || []);
  const exclude = new Set(options.excludeCardIds || []);
  const drawn = [];
  const handModules = [];
  const primaryTheme = themes[0]?.module || null;
  const primaryCard = primaryTheme
    ? pickCardForModule(primaryTheme, beat.phase, usedWordIds, [...exclude, ...drawn], rng)
    : null;
  if (!primaryCard) return null;
  drawn.push(primaryCard.id);
  handModules.push(primaryCard.moduleId);
  let secondaryCard = null;
  if (themes[1]?.module) {
    secondaryCard = pickCardForModule(themes[1].module, beat.phase, usedWordIds, [...exclude, ...drawn], rng);
    if (secondaryCard) {
      drawn.push(secondaryCard.id);
      handModules.push(secondaryCard.moduleId);
    }
  }
  const vectorCard = pickVectorDimension(activeArc, lexicon, beat, {
    dailyIsPureSolo: options.dailyIsPureSolo === true,
    handModules,
    excludeVectorIds: options.excludeVectorIds || [],
    usedWordIds,
    rng,
  });
  const twistAction = resolveTwistAction(activeArc, subState);
  const handId = `hand_${subState}_${hashShort([
    activeArc.stageIndex,
    activeArc.turnsInBeat,
    primaryCard.id,
    secondaryCard?.id || '',
    vectorCard?.id || '',
    twistAction?.mode || '',
  ].join('|'))}`;
  return {
    handId,
    subState,
    primaryCard,
    secondaryCard,
    vectorCard,
    twistAction,
    locked: options.locked === true,
  };
}

export function getArcHandCardIds(hand) {
  if (!hand || typeof hand !== 'object') return [];
  return [hand.primaryCard?.id, hand.secondaryCard?.id, hand.vectorCard?.id].filter((id) => typeof id === 'string' && id);
}

function handModulesCompatible(activeArc, hand, lexicon) {
  if (!hand) return false;
  if (hand.manualOverride === true && (hand.primaryCard?.text || hand.primaryCard?.id)) {
    return true;
  }
  const idx = getLexiconIndex(lexicon);
  const allowed = new Set((activeArc.selectedThemes || []).map((theme) => theme.id));
  const modules = [hand.primaryCard?.moduleId, hand.secondaryCard?.moduleId].filter(Boolean);
  if (modules.length === 0 || modules.some((id) => !allowed.has(id) || !idx.moduleById.has(id))) return false;
  if (hand.twistAction) {
    const twist = activeArc.twist;
    if (!twist || twist.id !== hand.twistAction.id) return false;
    if (hand.twistAction.mode === 'reveal' && twist.triggered === true) return false;
  }
  return true;
}

/**
 * 有牌态确保存在预抽手牌（可写 activeArc）；无牌态清空 pendingHand。
 * 仅当状态不匹配、现有手牌失效、或 force 时重抽；旧牌 ID 默认排除。
 */
export function ensurePendingHand(activeArc, lexicon, options = {}) {
  if (!activeArc) return null;
  const state = options.subState || resolveArcSubState(activeArc);
  if (!isCardSubState(state)) {
    activeArc.pendingHand = null;
    return null;
  }
  const current = activeArc.pendingHand;
  const compatible = current
    && current.subState === state
    && handModulesCompatible(activeArc, current, lexicon);
  if (compatible && options.force !== true) return current;
  const oldIds = current && options.excludeOld !== false ? getArcHandCardIds(current) : [];
  const oldVectorIds = current?.vectorCard?.id ? [current.vectorCard.id] : [];
  const hand = drawArcHand(activeArc, lexicon, {
    subState: state,
    excludeCardIds: [...oldIds, ...(options.excludeCardIds || [])],
    excludeVectorIds: [...oldVectorIds, ...(options.excludeVectorIds || [])],
    dailyIsPureSolo: options.dailyIsPureSolo === true,
    rng: options.rng,
  });
  activeArc.pendingHand = hand;
  return hand;
}

export function rerollPendingHand(activeArc, lexicon, options = {}) {
  if (!activeArc) return null;
  const state = resolveArcSubState(activeArc);
  if (!isCardSubState(state)) {
    activeArc.pendingHand = null;
    return null;
  }
  const old = activeArc.pendingHand && activeArc.pendingHand.subState === state ? activeArc.pendingHand : null;
  const hand = drawArcHand(activeArc, lexicon, {
    subState: state,
    excludeCardIds: old ? getArcHandCardIds(old) : [],
    excludeVectorIds: old?.vectorCard?.id ? [old.vectorCard.id] : [],
    dailyIsPureSolo: options.dailyIsPureSolo === true,
    rng: options.rng,
  });
  if (!hand) return null;
  hand.twistAction = old?.twistAction || hand.twistAction;
  hand.locked = false;
  activeArc.pendingHand = hand;
  return hand;
}

function makeHandId(activeArc, subState, primaryCard, secondaryCard, vectorCard, twistAction) {
  return `hand_${subState}_${hashShort([
    activeArc.stageIndex,
    activeArc.turnsInBeat,
    primaryCard?.id || '',
    secondaryCard?.id || '',
    vectorCard?.id || '',
    twistAction?.mode || '',
  ].join('|'))}`;
}

function drawMovesForHand(activeArc, lexicon, subState, phase, usedWordIds, excludeIds, rng) {
  const themes = pickThemesForHand(activeArc, lexicon, subState);
  if (themes.length === 0) return null;
  const primaryCard = pickCardForModule(themes[0].module, phase, usedWordIds, excludeIds, rng);
  if (!primaryCard) return null;
  const drawn = [primaryCard.id];
  let secondaryCard = null;
  if (themes[1]?.module) {
    secondaryCard = pickCardForModule(themes[1].module, phase, usedWordIds, [...excludeIds, ...drawn], rng);
  }
  return { primaryCard, secondaryCard };
}

/**
 * 只换「招式」（主卡 + 副卡），保留当前 14+N 维镜头、暗牌动作与锁牌态。
 * 优先排除当前招式 ID；不改变已选主题、相位与节拍。
 */
export function rerollHandMoveOnly(activeArc, lexicon, options = {}) {
  if (!activeArc) return null;
  const opts = options && typeof options === 'object' ? options : {};
  const state = resolveArcSubState(activeArc);
  if (!isCardSubState(state)) {
    activeArc.pendingHand = null;
    return null;
  }
  const old = activeArc.pendingHand && activeArc.pendingHand.subState === state ? activeArc.pendingHand : null;
  if (!old) return rerollPendingHand(activeArc, lexicon, opts);
  const stage = clampInt(activeArc.stageIndex, 0, Math.max(0, (activeArc.beats?.length || 1) - 1), 0);
  const beat = activeArc.beats?.[stage] || activeArc.beats?.[0];
  if (!beat) return null;
  const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;
  const usedWordIds = uniqueIds(activeArc.usedWordIds || []);
  const extraExclude = Array.isArray(opts.excludeCardIds) ? opts.excludeCardIds : [];
  const oldIds = getArcHandCardIds(old);
  let moves = drawMovesForHand(activeArc, lexicon, state, beat.phase, usedWordIds, [...oldIds, ...extraExclude], rng);
  if (!moves) {
    moves = drawMovesForHand(activeArc, lexicon, state, beat.phase, usedWordIds, [...extraExclude], rng);
  }
  if (!moves) return null;
  const hand = {
    handId: makeHandId(activeArc, state, moves.primaryCard, moves.secondaryCard, old.vectorCard, old.twistAction),
    subState: state,
    primaryCard: moves.primaryCard,
    secondaryCard: moves.secondaryCard || null,
    vectorCard: old.vectorCard || null,
    twistAction: old.twistAction || null,
    locked: old.locked === true,
    manualOverride: old.manualOverride === true,
  };
  activeArc.pendingHand = hand;
  return hand;
}

/**
 * 只换「镜头」（14+N 维），保留当前招式（主/副卡）、暗牌动作与锁牌态。
 * 按当前节合法相位、正交避撞与最近镜头冷却重抽，优先排除当前镜头 ID。
 */
export function rerollHandLensOnly(activeArc, lexicon, options = {}) {
  if (!activeArc) return null;
  const opts = options && typeof options === 'object' ? options : {};
  const state = resolveArcSubState(activeArc);
  if (!isCardSubState(state)) {
    activeArc.pendingHand = null;
    return null;
  }
  const old = activeArc.pendingHand && activeArc.pendingHand.subState === state ? activeArc.pendingHand : null;
  if (!old) return rerollPendingHand(activeArc, lexicon, opts);
  const stage = clampInt(activeArc.stageIndex, 0, Math.max(0, (activeArc.beats?.length || 1) - 1), 0);
  const beat = activeArc.beats?.[stage] || activeArc.beats?.[0];
  if (!beat) return null;
  const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;
  const handModules = [old.primaryCard?.moduleId, old.secondaryCard?.moduleId].filter(Boolean);
  const excludeVectorIds = [
    ...(old.vectorCard?.id ? [old.vectorCard.id] : []),
    ...(Array.isArray(opts.excludeVectorIds) ? opts.excludeVectorIds : []),
  ];
  const vectorCard = pickVectorDimension(activeArc, lexicon, beat, {
    dailyIsPureSolo: opts.dailyIsPureSolo === true || opts.isPureSolo === true,
    handModules,
    excludeVectorIds,
    usedWordIds: uniqueIds(activeArc.usedWordIds || []),
    rng,
  });
  if (!vectorCard) return null;
  const hand = {
    handId: makeHandId(activeArc, state, old.primaryCard, old.secondaryCard, vectorCard, old.twistAction),
    subState: state,
    primaryCard: old.primaryCard,
    secondaryCard: old.secondaryCard || null,
    vectorCard,
    twistAction: old.twistAction || null,
    locked: old.locked === true,
    manualOverride: old.manualOverride === true,
  };
  activeArc.pendingHand = hand;
  return hand;
}

/**
 * Wave B：只重抽「双材副招（secondaryCard）」，保留主招、镜头、暗牌动作与锁牌态。
 * 优先排除当前副招与主招 ID；不改变已选主题、相位与节拍。
 */
export function rerollHandSecondaryMoveOnly(activeArc, lexicon, options = {}) {
  if (!activeArc) return null;
  const opts = options && typeof options === 'object' ? options : {};
  const state = resolveArcSubState(activeArc);
  const old = activeArc.pendingHand;
  if (!old || !old.primaryCard) return null;
  const stage = clampInt(activeArc.stageIndex, 0, Math.max(0, (activeArc.beats?.length || 1) - 1), 0);
  const beat = activeArc.beats?.[stage] || activeArc.beats?.[0];
  if (!beat) return null;
  const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;
  const idx = getLexiconIndex(lexicon);
  const usedWordIds = uniqueIds(activeArc.usedWordIds || []);
  const excludeIds = [
    ...(old.primaryCard?.id ? [old.primaryCard.id] : []),
    ...(old.secondaryCard?.id ? [old.secondaryCard.id] : []),
    ...(Array.isArray(opts.excludeCardIds) ? opts.excludeCardIds : []),
  ];
  const selectedIds = (activeArc.selectedThemes || []).map((t) => t.id).filter((id) => idx.moduleById.has(id));
  const poolModuleIds = selectedIds.length > 0 ? selectedIds : idx.modules.map((m) => m.id);
  const otherModules = poolModuleIds.filter((id) => id !== old.primaryCard?.moduleId);
  const pickPool = otherModules.length > 0 ? otherModules : poolModuleIds;
  let secondaryCard = null;
  const shuffled = pickPool.slice();
  if (shuffled.length > 1) {
    const startIdx = Math.floor(rng() * shuffled.length) % shuffled.length;
    shuffled.push(...shuffled.splice(0, startIdx));
  }
  for (const modId of shuffled) {
    const mod = idx.moduleById.get(modId);
    if (!mod) continue;
    secondaryCard = pickCardForModule(mod, beat.phase, usedWordIds, excludeIds, rng);
    if (secondaryCard) break;
  }
  if (!secondaryCard) {
    for (const modId of shuffled) {
      const mod = idx.moduleById.get(modId);
      if (!mod) continue;
      secondaryCard = pickCardForModule(mod, beat.phase, [], old.secondaryCard?.id ? [old.secondaryCard.id] : [], rng);
      if (secondaryCard) break;
    }
  }
  if (!secondaryCard) return null;
  const hand = {
    handId: makeHandId(activeArc, old.subState || state, old.primaryCard, secondaryCard, old.vectorCard, old.twistAction),
    subState: old.subState || state,
    primaryCard: old.primaryCard,
    secondaryCard,
    vectorCard: old.vectorCard || null,
    twistAction: old.twistAction || null,
    locked: old.locked === true,
    manualOverride: old.manualOverride === true,
  };
  activeArc.pendingHand = hand;
  return hand;
}

/**
 * Wave B：仅清除双材副招（secondaryCard），保留主招、镜头、暗牌与锁牌态。
 */
export function removeHandSecondaryMove(activeArc) {
  const old = activeArc?.pendingHand;
  if (!old) return null;
  const hand = {
    handId: makeHandId(activeArc, old.subState || resolveArcSubState(activeArc), old.primaryCard, null, old.vectorCard, old.twistAction),
    subState: old.subState || resolveArcSubState(activeArc),
    primaryCard: old.primaryCard,
    secondaryCard: null,
    vectorCard: old.vectorCard || null,
    twistAction: old.twistAction || null,
    locked: old.locked === true,
    manualOverride: old.manualOverride === true,
  };
  activeArc.pendingHand = hand;
  return hand;
}

/**
 * Wave B：手动自选 / 自定义本轮手牌（可跨出已选题材池与自定义招式文案）。
 * 自动标记 manualOverride=true 并保持/启用 locked 态，防止 Swipe 误洗。
 */
export function applyManualHandSelection(activeArc, lexicon, {
  primaryCard = undefined,
  secondaryCard = undefined,
  vectorCard = undefined,
  customMoveText = undefined,
  keepLocked = true,
} = {}) {
  if (!activeArc) return null;
  const state = resolveArcSubState(activeArc);
  const effectiveSubState = isCardSubState(state) ? state : 'play_weave';
  const old = activeArc.pendingHand || {
    subState: effectiveSubState,
    primaryCard: null,
    secondaryCard: null,
    vectorCard: null,
    twistAction: null,
    locked: false,
  };
  let nextPrimary = old.primaryCard;
  if (typeof customMoveText === 'string' && customMoveText.trim()) {
    const text = customMoveText.replace(/\r\n?/g, '\n').trim();
    nextPrimary = {
      id: `manual_move_${Date.now().toString(36)}`,
      moduleId: 'custom_manual',
      moduleName: '自定义招式',
      text,
      phase: old.primaryCard?.phase || 'P2',
      manual: true,
    };
  } else if (primaryCard !== undefined) {
    nextPrimary = primaryCard ? { ...primaryCard } : null;
  }
  const nextSecondary = secondaryCard !== undefined ? (secondaryCard ? { ...secondaryCard } : null) : old.secondaryCard;
  const nextVector = vectorCard !== undefined ? (vectorCard ? { ...vectorCard } : null) : old.vectorCard;
  if (!nextPrimary) return null;
  const hand = {
    handId: makeHandId(activeArc, old.subState || effectiveSubState, nextPrimary, nextSecondary, nextVector, old.twistAction),
    subState: old.subState || effectiveSubState,
    primaryCard: nextPrimary,
    secondaryCard: nextSecondary || null,
    vectorCard: nextVector || null,
    twistAction: old.twistAction || null,
    locked: keepLocked === true ? true : old.locked === true,
    manualOverride: true,
  };
  activeArc.pendingHand = hand;
  return hand;
}

export function togglePendingHandLock(activeArc) {
  if (!activeArc?.pendingHand) return false;
  activeArc.pendingHand.locked = !activeArc.pendingHand.locked;
  return activeArc.pendingHand.locked;
}

export function setCurrentBeatFocus(activeArc, text) {
  if (!activeArc || !Array.isArray(activeArc.beats) || activeArc.beats.length === 0) return '';
  const beat = activeArc.beats[clampInt(activeArc.stageIndex, 0, activeArc.beats.length - 1, 0)];
  if (!beat) return '';
  beat.beatFocusNote = asText(text, 120);
  return beat.beatFocusNote;
}

export function armPivotNextTurn(activeArc, armed, lexicon, options = {}) {
  if (!activeArc || !Array.isArray(activeArc.beats) || activeArc.beats.length === 0) return null;
  const last = activeArc.beats.length - 1;
  if (activeArc.stageIndex >= last) {
    activeArc.pivotArmed = false;
    return null;
  }
  activeArc.pivotArmed = armed === true;
  if (armed !== true) {
    // 撤销「下轮收口」：当前已有手牌只要仍可用（含手动/自定义/锁牌）就原样保留，
    // 仅把子状态对齐回取消后的真实态，绝不 force 重抽。
    const state = resolveArcSubState(activeArc);
    const current = activeArc.pendingHand;
    if (
      current
      && isCardSubState(state)
      && current.primaryCard
      && (handModulesCompatible(activeArc, current, lexicon) || current.locked === true)
    ) {
      if (current.subState !== state) current.subState = state;
      activeArc.pendingHand = current;
      return current;
    }
    return ensurePendingHand(activeArc, lexicon, {
      force: false,
      excludeOld: false,
      dailyIsPureSolo: options.dailyIsPureSolo === true,
      rng: options.rng,
    });
  }
  return ensurePendingHand(activeArc, lexicon, {
    force: true,
    excludeOld: true,
    dailyIsPureSolo: options.dailyIsPureSolo === true,
    rng: options.rng,
  });
}

export function skipToNextBeat(activeArc, lexicon, options = {}) {
  if (!activeArc || !Array.isArray(activeArc.beats)) return false;
  if (activeArc.stageIndex >= activeArc.beats.length - 1) return false;
  activeArc.stageIndex += 1;
  activeArc.turnsInBeat = 0;
  activeArc.nextRemindTurn = nextRemindTurnForNewBeat(activeArc);
  activeArc.pivotArmed = false;
  activeArc.manualRestOverride = null;
  activeArc.lastFloorSnapshot = null;
  activeArc.pendingHand = null;
  ensurePendingHand(activeArc, lexicon, {
    force: true,
    dailyIsPureSolo: options.dailyIsPureSolo === true,
    rng: options.rng,
  });
  return true;
}

export function jumpToFinale(activeArc, lexicon, options = {}) {
  if (!activeArc || !Array.isArray(activeArc.beats) || activeArc.beats.length === 0) return false;
  activeArc.stageIndex = activeArc.beats.length - 1;
  activeArc.turnsInBeat = 0;
  activeArc.nextRemindTurn = nextRemindTurnForNewBeat(activeArc);
  activeArc.pivotArmed = false;
  activeArc.manualRestOverride = null;
  activeArc.lastFloorSnapshot = null;
  activeArc.pendingHand = null;
  ensurePendingHand(activeArc, lexicon, {
    force: true,
    dailyIsPureSolo: options.dailyIsPureSolo === true,
    rng: options.rng,
  });
  return true;
}

/** 从 compact snapshot 手牌（仅 ID）按词库还原为可复投 / 可展示的手牌。 */
export function hydrateHandFromSnapshot(compactHand, lexicon) {
  if (!compactHand || typeof compactHand !== 'object') return null;
  if (!isCardSubState(compactHand.subState)) return null;
  const idx = getLexiconIndex(lexicon);
  const reviveModuleCard = (raw) => {
    if (!raw || typeof raw !== 'object') return null;
    const id = typeof raw.id === 'string' ? raw.id : '';
    const builtin = id ? idx.moduleCardById.get(id) : null;
    const manual = raw.manual === true || raw.moduleId === 'custom_manual' || /^manual_move_/.test(id);
    const text = typeof raw.text === 'string' && raw.text ? raw.text : (builtin?.text || '');
    if (manual) {
      if (!id || !text) return null;
      return {
        id,
        moduleId: raw.moduleId || 'custom_manual',
        moduleName: raw.moduleName || '自定义招式',
        phase: raw.phase || builtin?.phase || 'P2',
        text,
        manual: true,
      };
    }
    if (!builtin && !text) return null;
    return {
      id: id || builtin.id,
      moduleId: raw.moduleId || builtin?.moduleId || '',
      moduleName: raw.moduleName || builtin?.moduleName || '',
      phase: raw.phase || builtin?.phase || '',
      text,
    };
  };
  const reviveVectorCard = (raw) => {
    if (!raw || typeof raw !== 'object' || !raw.id) return null;
    const builtin = idx.vectorCardById.get(raw.id);
    const text = typeof raw.text === 'string' && raw.text ? raw.text : (builtin?.text || '');
    if (!builtin && !text) return null;
    return {
      id: raw.id,
      dimId: raw.dimId || builtin?.dimId || String(raw.id).slice(0, 3),
      dimName: raw.dimName || builtin?.dimName || '',
      text,
    };
  };
  const primary = reviveModuleCard(compactHand.primaryCard);
  if (!primary) return null;
  const secondary = reviveModuleCard(compactHand.secondaryCard);
  const vector = reviveVectorCard(compactHand.vectorCard);
  const manualOverride = compactHand.manualOverride === true || primary.manual === true;
  return {
    handId: compactHand.handId || '',
    subState: compactHand.subState,
    primaryCard: primary,
    secondaryCard: secondary,
    vectorCard: vector,
    twistAction: compactHand.twistAction || null,
    locked: compactHand.locked === true,
    manualOverride,
  };
}

/**
 * 读档 / 切聊后的幂等会话补全：重算派生域 / 烈度 / 饥饿键，并补预抽手牌。
 * 不覆盖已有有效手牌；若词库缺失则保持原样。
 */
export function hydrateArcState(chatState, lexicon, options = {}) {
  const arc = chatState?.activeArc;
  if (!arc || typeof arc !== 'object') return null;
  const idx = getLexiconIndex(lexicon);
  if (idx.modules.length > 0 && Array.isArray(arc.selectedThemes)) {
    const valid = [];
    for (const theme of arc.selectedThemes) {
      if (theme && idx.moduleById.has(theme.id) && !valid.some((t) => t.id === theme.id)) {
        valid.push({ id: theme.id, primary: theme.primary === true });
      }
    }
    if (valid.length === 0) valid.push({ id: idx.moduleById.has('M01') ? 'M01' : idx.modules[0].id, primary: true });
    let primaryCount = 0;
    for (const theme of valid) {
      if (theme.primary && ++primaryCount > 2) theme.primary = false;
    }
    if (!valid.some((t) => t.primary)) valid[0].primary = true;
    arc.selectedThemes = valid;
    arc.arcDomains = computeArcDomains(valid, lexicon);
    arc.intensityTier = computeIntensityTier(valid, lexicon);
    const starvation = {};
    for (const theme of valid) {
      starvation[theme.id] = Math.max(0, Math.floor(Number(arc.starvation?.[theme.id]) || 0));
    }
    arc.starvation = starvation;
    if (!idx.skeletonById.has(arc.skeletonId)) arc.skeletonId = 'sk_classic_4';
  }
  const state = resolveArcSubState(arc);
  if (isCardSubState(state)) {
    ensurePendingHand(arc, lexicon, {
      force: false,
      excludeOld: false,
      dailyIsPureSolo: options.dailyIsPureSolo === true,
      rng: options.rng,
    });
  } else {
    arc.pendingHand = null;
  }
  return arc;
}

export function buildArcBallast(activeArc, subState = null) {
  const state = subState || resolveArcSubState(activeArc);
  if (state !== 'play_rest' && state !== 'finale_afterglow') return '';
  const gravity = String(activeArc?.arcGravity || '').replace(/\s+/g, '').replace(/[。！？!?，,；;：:「」『』]/g, '');
  let text;
  if (gravity) {
    const clip = Array.from(gravity).slice(0, 13).join('');
    text = `主线仍向「${clip}」延续。`;
  } else {
    text = '主线仍循既定方向安静延续。';
  }
  const chars = Array.from(text);
  if (chars.length > 25) {
    text = `${chars.slice(0, 23).join('')}。`;
  }
  return text;
}

function cardForDecision(card, idx, kind) {
  if (!card) return null;
  if (kind === 'vector') {
    const found = idx.vectorCardById.get(card.id);
    return {
      id: card.id,
      dimId: card.dimId || found?.dimId || '',
      dimName: card.dimName || found?.dimName || '',
      text: asText(card.text || found?.text, 260),
    };
  }
  const found = idx.moduleCardById.get(card.id);
  return {
    id: card.id,
    moduleId: card.moduleId || found?.moduleId || '',
    moduleName: card.moduleName || found?.moduleName || idx.moduleNameById.get(card.moduleId) || '',
    phase: card.phase || found?.phase || '',
    text: card.manual === true ? asText(card.text || found?.text, 4000) : asText(card.text || found?.text, 260),
  };
}

/**
 * 给 prompt / 检视器的只读快照。绝不抽新牌、不写 activeArc。
 */
export function buildArcTurnDecision(activeArc, lexicon, options = {}) {
  if (!activeArc || !Array.isArray(activeArc.beats) || activeArc.beats.length === 0) return null;
  const idx = getLexiconIndex(lexicon);
  const subState = options.subState || resolveArcSubState(activeArc);
  const stage = clampInt(activeArc.stageIndex, 0, activeArc.beats.length - 1, 0);
  const beat = activeArc.beats[stage] || activeArc.beats[0];
  const skeleton = idx.skeletonById.get(activeArc.skeletonId);
  const ending = idx.endingById.get(activeArc.endingTone)
    || idx.endingById.get(ARC_ENDINGS[0])
    || { id: activeArc.endingTone || 'return_normal', name: '', icon: '', cue: '' };
  const hand = isCardSubState(subState) && activeArc.pendingHand?.subState === subState
    ? activeArc.pendingHand
    : null;
  const isFinal = stage === activeArc.beats.length - 1;
  const ballast = buildArcBallast(activeArc, subState);
  const selected = Array.isArray(activeArc.selectedThemes) ? activeArc.selectedThemes : [];
  const allThemesSoloOnly = selected.length > 0
    && selected.every((theme) => idx.moduleById.get(theme?.id)?.soloOnly === true);
  const isPureSolo = options.isPureSolo === true || options.dailyIsPureSolo === true || allThemesSoloOnly;
  return {
    kind: 'arc',
    active: true,
    paused: activeArc.paused === true,
    actNumber: Math.max(1, Number(activeArc.actNumber) || 1),
    skeletonId: activeArc.skeletonId || '',
    skeletonName: skeleton?.name || skeleton?.title || activeArc.skeletonId || '',
    beatIndex: stage,
    beatCount: activeArc.beats.length,
    beatTitle: beat.title || '',
    phase: beat.phase || 'P1',
    stageIndex: stage,
    subState,
    hasCard: isCardSubState(subState),
    isFinalStage: isFinal,
    arcGravity: String(activeArc.arcGravity || ''),
    structuralTask: beat.structuralTask || '',
    beatFocusNote: beat.beatFocusNote || '',
    primaryCard: cardForDecision(hand?.primaryCard, idx, 'module'),
    secondaryCard: cardForDecision(hand?.secondaryCard, idx, 'module'),
    vectorCard: cardForDecision(hand?.vectorCard, idx, 'vector'),
    twistAction: hand?.twistAction ? { ...hand.twistAction } : null,
    twistTitle: activeArc.twist?.title || '',
    onionLockMode: ARC_ONION_MODES.includes(beat.onionLockMode) ? beat.onionLockMode : 'full',
    endingTone: isAnyToneId(activeArc.endingTone) ? activeArc.endingTone : 'return_normal',
    endingToneName: ending.name || '',
    endingToneIcon: ending.icon || '',
    endingToneCue: ending.cue || '',
    ballast,
    valveMode: options.valveMode || null,
    isFinal: isFinal,
    isPureSolo,
    pacing: ARC_PACES.includes(activeArc.paceMode) ? activeArc.paceMode : 'natural',
    undercurrentMode: activeArc.undercurrentMode === true,
    foreshadowNotes: Array.isArray(activeArc.foreshadowNotes)
      ? activeArc.foreshadowNotes
        .filter((note) => note && typeof note.text === 'string' && note.text.trim())
        .map((note) => ({ id: note.id, text: note.text.replace(/\r\n?/g, '\n').trim(), resolved: note.resolved === true }))
      : [],
  };
}

export function summarizeArcHand(hand) {
  if (!hand) return '';
  const parts = [];
  if (hand.primaryCard?.text) parts.push(asText(hand.primaryCard.text, 16));
  if (hand.secondaryCard?.text) parts.push(asText(hand.secondaryCard.text, 16));
  if (hand.vectorCard?.id) parts.push(hand.vectorCard.id.split('_')[0]);
  if (hand.twistAction) parts.push(hand.twistAction.mode === 'seed' ? '暗牌埋线' : '暗牌翻盘');
  return parts.join('＋').slice(0, 64);
}

export function resolveArcTwistAction(activeArc) {
  return resolveTwistAction(activeArc, resolveArcSubState(activeArc));
}

export { getLexiconIndex };
