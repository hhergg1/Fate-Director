/**
 * v5.1 调度算法纯函数库。
 *
 * 全部函数都不读写任何外部状态、不依赖 SillyTavern，并且一律支持注入 `rng`
 * （默认 `Math.random`），因此单测可以用固定 seed 100% 复现。
 *
 * 三层结构：
 * 1. 阶段状态机（phaseCursors）——连续轨道按步数放权，命中终局归零。
 * 2. 三层连乘衰减洗牌袋（卡片 / 模块 / 母题）。
 * 3. 氛围惯性 + 熵增呼吸（马尔可夫邻接表 + 高压降温 + 连空加压）。
 */

export const PHASE_SEQUENCE = {
  nsfw_play: ['foreplay', 'sensory', 'tempo', 'reversal', 'aftercare'],
  edge_tease: ['light_tease', 'brink_tension'],
  combat_tactic: ['opening', 'clash', 'climax', 'aftermath'],
};

export const PHASE_CURSOR_IDS = Object.keys(PHASE_SEQUENCE);
export const MAX_PHASE_CURSOR = 20;
export const MOTIF_COOLDOWN_TURNS = 5;
export const MOTIF_DECAY_FACTOR = 0.15;
export const MAX_MOTIF_KEYS = 20;
export const RECENT_CARD_WINDOW = 18;
export const RECENT_CARD_FACTOR = 0.02;
export const MODULE_DECAY_LADDER = [0.4, 0.7, 0.9];

/** 氛围邻接表：同氛围彼此强化，相邻氛围平滑过渡，其余视为冲突。 */
export const MOOD_NEIGHBORS = {
  轻松: ['搞怪', '温情'],
  搞怪: ['轻松', '暧昧'],
  温情: ['走心', '轻松', '暧昧'],
  走心: ['温情', '悬疑'],
  暧昧: ['擦边', '温情', '搞怪'],
  擦边: ['暧昧', '色色'],
  色色: ['擦边'],
  悬疑: ['严肃', '走心'],
  严肃: ['悬疑', '走心'],
};

export const MOOD_FACTORS = { same: 1.25, adjacent: 1.1, conflict: 0.35 };

export function moodAffinityMultiplier(lastMood, mood, { presetLocked = false } = {}) {
  // 玩家显式选定了模块（预设芯片 / 手动开关）时尊重用户意图，不做氛围干预。
  if (presetLocked || !lastMood || !mood) return 1;
  if (lastMood === mood) return MOOD_FACTORS.same;
  if ((MOOD_NEIGHBORS[lastMood] || []).includes(mood)) return MOOD_FACTORS.adjacent;
  return MOOD_FACTORS.conflict;
}

// ---------------------------------------------------------------- 阶段状态机

/** 当前游标下允许出现的阶段；没有阶段的模块返回 null 表示不门控。 */
export function allowedPhases(moduleId, cursor = 0, contextSignal = null) {
  const step = Math.max(0, Number(cursor) || 0);
  if (moduleId === 'nsfw_play') {
    if (contextSignal?.closing === true) return [...PHASE_SEQUENCE.nsfw_play];
    if (step <= 1) return ['foreplay', 'sensory'];
    if (step <= 3) return ['sensory', 'tempo', 'reversal'];
    return ['tempo', 'reversal', 'aftercare'];
  }
  if (moduleId === 'edge_tease') {
    if (step <= 1) return ['light_tease'];
    if (step <= 3) return ['light_tease', 'brink_tension'];
    return ['brink_tension'];
  }
  if (moduleId === 'combat_tactic') {
    if (step <= 0) return ['opening', 'clash'];
    if (step <= 2) return ['clash', 'climax'];
    if (step <= 3) return ['climax'];
    return ['aftermath'];
  }
  return null;
}

export function phaseGate({ moduleId, cursor = 0, contextSignal = null } = {}) {
  const allowed = allowedPhases(moduleId, cursor, contextSignal);
  return allowed ? { gated: true, moduleId, allowed } : { gated: false, moduleId, allowed: null };
}

export function isPhaseAllowed(card, gate) {
  if (!gate?.gated) return true;
  // 没有阶段标记的卡片（模块通用条目）永远放行，避免阶段机把整条轨道锁死。
  if (!card?.phase) return true;
  return gate.allowed.includes(card.phase);
}

export function isTerminalPhase(moduleId, phase) {
  const seq = PHASE_SEQUENCE[moduleId];
  if (!seq || !phase) return false;
  return seq[seq.length - 1] === phase;
}

/** 落地推进：命中终局阶段归零（并由调用方挂起降温），其余 +1。 */
export function advancePhaseCursor(cursors, { moduleId, phase } = {}) {
  const out = {};
  for (const id of PHASE_CURSOR_IDS) out[id] = Math.max(0, Math.min(MAX_PHASE_CURSOR, Math.floor(Number(cursors?.[id]) || 0)));
  if (!PHASE_SEQUENCE[moduleId] || !phase) return out;
  if (isTerminalPhase(moduleId, phase)) out[moduleId] = 0;
  else out[moduleId] = Math.min(MAX_PHASE_CURSOR, out[moduleId] + 1);
  return out;
}

/** 未触发的轨道每轮自然衰减，切轨后不会永久停在深水区。 */
export function decayPhaseCursors(cursors, activeModuleId = null) {
  const out = {};
  for (const id of PHASE_CURSOR_IDS) {
    const cur = Math.max(0, Math.min(MAX_PHASE_CURSOR, Math.floor(Number(cursors?.[id]) || 0)));
    out[id] = id === activeModuleId ? cur : Math.max(0, cur - 1);
  }
  return out;
}

// ---------------------------------------------------------------- 母题冷却

export function normalizeMotifCooldowns(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const entries = Object.entries(value)
    .filter(([key, turns]) => typeof key === 'string' && key.length > 0 && key.length <= 32 && Number.isFinite(Number(turns)))
    .map(([key, turns]) => [key, Math.max(0, Math.min(MOTIF_COOLDOWN_TURNS, Math.floor(Number(turns))))])
    .filter(([, turns]) => turns > 0);
  return Object.fromEntries(entries.slice(-MAX_MOTIF_KEYS));
}

/** 每轮先自然衰减，再给本轮命中的母题挂满冷却。 */
export function decayMotifCooldowns(map) {
  const out = {};
  for (const [key, turns] of Object.entries(normalizeMotifCooldowns(map))) {
    const next = turns - 1;
    if (next > 0) out[key] = next;
  }
  return out;
}

export function applyMotifCooldowns(map, motifs = []) {
  const out = { ...normalizeMotifCooldowns(map) };
  for (const motif of motifs || []) {
    if (typeof motif === 'string' && motif.length > 0 && motif.length <= 32) out[motif] = MOTIF_COOLDOWN_TURNS;
  }
  return normalizeMotifCooldowns(out);
}

export function motifDecayMultiplier(cooldowns, motifs = []) {
  let mult = 1;
  for (const motif of motifs || []) {
    if ((cooldowns?.[motif] || 0) > 0) mult *= MOTIF_DECAY_FACTOR;
  }
  return mult;
}

// ---------------------------------------------------------------- 卡片 / 模块衰减

export function cardDecayMultiplier(recentIds, cardId) {
  if (!cardId || !Array.isArray(recentIds)) return 1;
  const window = recentIds.slice(-RECENT_CARD_WINDOW);
  return window.includes(cardId) ? RECENT_CARD_FACTOR : 1;
}

/** history 里最近落地的模块（最新在前）：上一轮 ×0.4，随后 0.7 / 0.9 逐轮恢复。 */
export function moduleDecayMultiplier(historyModuleIds, moduleId) {
  if (!moduleId || !Array.isArray(historyModuleIds)) return 1;
  const idx = historyModuleIds.slice(0, MODULE_DECAY_LADDER.length).indexOf(moduleId);
  return idx >= 0 ? MODULE_DECAY_LADDER[idx] : 1;
}

// ---------------------------------------------------------------- 张力呼吸

export function tensionMultiplier({ level, moduleId, consecutiveFlatTurns = 0, postHighCooldown = 0 } = {}) {
  let mult = 1;
  if (postHighCooldown > 0) {
    if (level === 'L3') mult *= 0.3;
    if (level === 'L1') mult *= 1.3;
    if (moduleId === 'slice_vibe' || moduleId === 'caretaking_vuln') mult *= 1.2;
  }
  if (consecutiveFlatTurns >= 3) {
    // 每多一轮白开水再加 15%，封顶 +60%，避免无限膨胀。
    const pressure = Math.min(0.6, 0.15 * (consecutiveFlatTurns - 2));
    if (level === 'L2') mult *= 1 + pressure;
    if (moduleId === 'human_quirk' || moduleId === 'mystery_hook') mult *= 1 + pressure;
  }
  return mult;
}

/**
 * 三层连乘总权重：W = W_base × D_card × D_module × Π D_motif × D_mood × D_tension。
 */
export function computeCardWeight({
  base = 1,
  card,
  recentIds = [],
  historyModuleIds = [],
  motifCooldowns = {},
  lastMood = null,
  consecutiveFlatTurns = 0,
  postHighCooldown = 0,
  presetLocked = false,
} = {}) {
  let weight = Math.max(0, Number(base) || 0);
  if (weight <= 0) return 0;
  weight *= cardDecayMultiplier(recentIds, card?.id);
  weight *= moduleDecayMultiplier(historyModuleIds, card?.moduleId);
  weight *= motifDecayMultiplier(motifCooldowns, card?.motifs);
  weight *= moodAffinityMultiplier(lastMood, card?.mood, { presetLocked });
  weight *= tensionMultiplier({ level: card?.level, moduleId: card?.moduleId, consecutiveFlatTurns, postHighCooldown });
  return weight;
}

// ---------------------------------------------------------------- 顶栏胶囊

/**
 * 顶栏唯一「手抽 / 手掷」按钮的职责判定。
 * - 日常开启：手抽下一轮日常卡；
 * - 日常关闭但命运骰开启（自动骰 / 已有挂起）：手掷或重掷骰点；
 * - 纯故事链模式（日常与骰子全关）或总开关关闭：直接隐藏按钮。
 */
/** 故事链顶栏胶囊文案：迷雾模式只给进度数字，幕间休整期给倒计时。 */
export function formatArcCapsule({
  idx = 0, nodes = 0, stage = '', fog = false, rest = 0,
  paused = false, busy = false, creating = false, hasArc = false,
} = {}) {
  if (!hasArc && creating) return '📖 构思中…';
  if (hasArc && paused) return `📖 暂停 ${idx}/${nodes}`;
  if (hasArc && busy) return '📖 续编中…';
  if (hasArc && rest > 0) return `📖 休整 ${rest} 轮`;
  if (!hasArc) return '📖 无故事链';
  return `📖 ${idx}/${nodes}${fog ? '' : ` ${stage}`}`;
}

// ---------------------------------------------------------------- 正交副透镜

export const LENS_TONE = {
  F01: 'soft', F02: 'sharp', F03: 'sensory', F04: 'soft', F05: 'soft', F06: 'rhythm',
  F07: 'sharp', F08: 'sensory', F09: 'power', F10: 'sharp', F11: 'sharp', F12: 'power',
  // v7.1 新增 6 维：F17/F18 为负面运镜，但仍映射到通用色调（极性由数据层门控）。
  F13: 'soft', F14: 'sensory', F15: 'sharp', F16: 'power',
  F17: 'power', F18: 'sharp',
};

const MODULE_LENS_TONES = {
  life_friction: ['soft', 'sensory', 'rhythm'],
  human_quirk: ['soft', 'sharp', 'rhythm'],
  romance_sweet: ['soft', 'sensory', 'power'],
  ensemble_banter: ['soft', 'sharp', 'rhythm'],
  world_alive: ['soft', 'sensory', 'rhythm'],
  mystery_hook: ['sharp', 'rhythm'],
  dilemma_bargain: ['sharp', 'power', 'rhythm'],
  slice_vibe: ['soft', 'sensory', 'rhythm'],
  edge_tease: ['sensory', 'rhythm', 'power'],
  nsfw_play: ['sensory', 'rhythm', 'power'],
  bond_depth: ['soft', 'sensory', 'power'],
  comedy_chaos: ['soft', 'sharp', 'rhythm'],
  caretaking_vuln: ['soft', 'sensory'],
  jealousy_arena: ['sharp', 'power'],
  combat_tactic: ['sharp', 'rhythm', 'power'],
  stranger_clash: ['sharp', 'power'],
  solo_ambient: ['sensory', 'soft'],
  // v7.1 新增负面模块：与各自语境匹配的副透镜色调。
  life_setback: ['soft', 'sensory', 'sharp'],
  emotional_crash: ['soft', 'sensory', 'sharp'],
  romance_quarrel: ['sharp', 'power'],
  romance_coldwar: ['sharp', 'rhythm'],
  high_stakes_arena: ['sharp', 'power'],
  obsessive_pull: ['sensory', 'power'],
  social_rupture: ['sharp', 'power'],
  external_pressure: ['sharp', 'rhythm'],
  power_shadow: ['power', 'sharp'],
  social_mask: ['sharp', 'rhythm'],
  crisis_eerie: ['sharp', 'sensory'],
  journey_wander: ['sensory', 'soft', 'rhythm'],
};

export const LENS_PROBABILITY = 0.55;

/**
 * 主方向确定后再叠一条「副透镜」：只做演出切角的微调，永不改变事件内核。
 * 按模块 → 允许色调 → 透镜做两级过滤，`slice_vibe` 之类的柔性模块永远配不到冲突/两难透镜。
 */
export function pickLens({ moduleId, lensPool = [], rng = Math.random, probability = LENS_PROBABILITY } = {}) {
  if (!Array.isArray(lensPool) || lensPool.length === 0) return null;
  if (rng() >= probability) return null;
  const allowedTones = MODULE_LENS_TONES[moduleId] || ['soft', 'sensory', 'rhythm'];
  const candidates = lensPool.filter((lens) => lens && allowedTones.includes(LENS_TONE[lens.id]));
  if (candidates.length === 0) return null;
  return candidates[Math.floor(rng() * candidates.length)];
}

// ---------------------------------------------------------------- 熔炉异组配对

function groupAt(groups, index) {
  const g = Array.isArray(groups) ? groups[index] : null;
  return typeof g === 'string' && g ? g : `G${(index % 4) + 1}`;
}

/**
 * 双词熔炉：强制左右词不同语义组，杜绝「喘息 × 呼吸」「停顿 × 留白」这类同义废组合。
 * 随机重试 maxTries 次后改用确定性扫描兜底，保证永远有解。
 */
export function pickFurnacePair({ action = [], image = [], actionGroups = [], imageGroups = [], rng = Math.random, maxTries = 24 } = {}) {
  if (!action.length || !image.length) return null;
  for (let i = 0; i < maxTries; i += 1) {
    const ai = Math.floor(rng() * action.length);
    const ii = Math.floor(rng() * image.length);
    if (groupAt(actionGroups, ai) !== groupAt(imageGroups, ii)) {
      return { left: action[ai], right: image[ii], leftIndex: ai, rightIndex: ii };
    }
  }
  for (let ai = 0; ai < action.length; ai += 1) {
    for (let ii = 0; ii < image.length; ii += 1) {
      if (groupAt(actionGroups, ai) !== groupAt(imageGroups, ii)) {
        return { left: action[ai], right: image[ii], leftIndex: ai, rightIndex: ii };
      }
    }
  }
  return { left: action[0], right: image[0], leftIndex: 0, rightIndex: 0 };
}

// ---------------------------------------------------------------- 决策分层投喂

export const DECISION_QUOTAS = { same: 0.4, adjacent: 0.3, contrast: 0.2, callback: 0.1 };
const DECISION_BUCKET_ORDER = ['same', 'adjacent', 'contrast', 'callback'];

function sampleWithoutReplacement(entries, count, rng) {
  const pool = [...entries];
  const picked = [];
  while (pool.length > 0 && picked.length < count) {
    let total = 0;
    const weights = pool.map((e) => {
      const w = Math.max(0.001, (Number(e.weight) || 1) * (Number(e.likeWeight) || 1));
      total += w;
      return w;
    });
    let r = rng() * total;
    let idx = pool.length - 1;
    for (let i = 0; i < pool.length; i += 1) {
      r -= weights[i];
      if (r <= 0) { idx = i; break; }
    }
    picked.push(pool.splice(idx, 1)[0]);
  }
  return picked;
}

export function decisionBucketOf(entry, primaryMood = null) {
  if (!entry) return 'same';
  if (entry.kind === 'seed' || entry.kind === 'hook' || entry.card?.subtags?.includes('memory')) return 'callback';
  const mood = entry.card?.mood;
  if (!primaryMood || !mood || mood === primaryMood) return 'same';
  if ((MOOD_NEIGHBORS[primaryMood] || []).includes(mood)) return 'adjacent';
  return 'contrast';
}

/**
 * 分层多样性投喂：主氛围 / 相邻过渡 / 高反差奇兵 / 回忆伏笔。
 * 某一层数量不足时，配额按剩余层的容量比例重分配，绝不返回空池。
 */
export function stratifiedDecisionSample(entries, {
  rng = Math.random,
  limit = 70,
  quotas = DECISION_QUOTAS,
  primaryMood = null,
} = {}) {
  if (!Array.isArray(entries) || entries.length === 0) return [];
  const buckets = { same: [], adjacent: [], contrast: [], callback: [] };
  for (const entry of entries) buckets[decisionBucketOf(entry, primaryMood)].push(entry);

  const counts = { same: 0, adjacent: 0, contrast: 0, callback: 0 };
  let remaining = Math.min(limit, entries.length);
  let active = DECISION_BUCKET_ORDER.filter((key) => buckets[key].length > 0);
  let guard = 0;

  while (remaining > 0 && active.length > 0 && guard < 12) {
    guard += 1;
    const quotaSum = active.reduce((sum, key) => sum + (quotas[key] || 0), 0) || active.length;
    let assigned = 0;
    for (const key of active) {
      const capacity = buckets[key].length - counts[key];
      const share = Math.floor(remaining * ((quotas[key] || 0) / quotaSum));
      const take = Math.max(0, Math.min(share, capacity));
      counts[key] += take;
      assigned += take;
    }
    remaining -= assigned;
    active = active.filter((key) => buckets[key].length - counts[key] > 0);
    if (assigned === 0 && active.length > 0) {
      const key = active.reduce((best, cur) => (
        buckets[cur].length - counts[cur] > buckets[best].length - counts[best] ? cur : best
      ), active[0]);
      counts[key] += 1;
      remaining -= 1;
    }
  }

  const picked = [];
  for (const key of DECISION_BUCKET_ORDER) {
    if (counts[key] > 0) picked.push(...sampleWithoutReplacement(buckets[key], counts[key], rng));
  }
  return picked;
}
