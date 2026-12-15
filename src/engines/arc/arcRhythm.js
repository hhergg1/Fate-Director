/**
 * 故事链节内节奏（纯函数层）。
 *
 * 职责：把「这一轮在故事链的哪个位置、该用什么姿态推进」完全由 activeArc 的
 * 只读字段实时算出，绝不落任何易脏的子态标记：
 *
 *   切入 plant → 加压 escalate（3 套战术轮换）→ 落子 pivot → 收束 finale
 *   预算只有 1 轮时直接单轮快切 single_pivot。
 *
 * 另外负责每轮的机械拼装素材：12 维切口向量（周期轮换 + 近 3 轮硬屏蔽）、
 * 模块微词（仅混血 / 指定风味模式）、拐点暗牌（只在目标节的落子轮揭晓一次）。
 *
 * 本模块零 IO、零网络、零宿主依赖，随机性全部可注入，方便确定性单测。
 */

/** 加压阶段的 3 套战术动词：按 escalateStep 轮换，彻底消灭长篇复读免疫。 */
export const ESCALATE_TACTICS = Object.freeze([
  '放大细节与信息差',
  '收窄回避空间、推高张力',
  '制造僵持拉扯或次生变数',
]);

/** 子态的界面标签与图标（微面板 / 报告共用同一份真源）。 */
export const SUB_STATE_LABELS = Object.freeze({
  plant: '切入',
  escalate: '加压',
  pivot: '落子',
  single_pivot: '单轮快切',
  finale: '收束',
});

export const SUB_STATE_ICONS = Object.freeze({
  plant: '🌱',
  escalate: '📈',
  pivot: '⚡',
  single_pivot: '⚡',
  finale: '🎬',
});

/** 故事链 12 维周期容量（与日常 16 维完全隔离）。 */
export const STORY_VECTOR_CYCLE_SIZE = 12;

/** 近 3 轮硬屏蔽窗口。 */
export const STORY_RECENT_WINDOW = 3;

/** 本幕已用模块微词的保留上限（守 4KB 存储红线）。 */
export const STORY_USED_WORD_LIMIT = 24;

/** 子态 → 亲和维度（起势不挖坑、收尾不另起新线）。 */
const SUB_STATE_DIM_AFFINITY = Object.freeze({
  plant: ['V01', 'V04', 'V09', 'V10'],
  escalate: ['V03', 'V06', 'V08', 'V09', 'V02', 'V07'],
  pivot: ['V05', 'V07', 'V11', 'V02'],
  single_pivot: ['V02', 'V04', 'V07', 'V11'],
  finale: ['V12', 'V08', 'V03'],
});

function asStringList(value, max) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string' || !item || out.includes(item)) continue;
    out.push(item);
    if (out.length >= max) break;
  }
  return out;
}

function pickWeighted(items, weightFn, rng) {
  if (!Array.isArray(items) || items.length === 0) return null;
  const weights = items.map((item) => Math.max(0, Number(weightFn(item)) || 0));
  const total = weights.reduce((sum, w) => sum + w, 0);
  if (total <= 0) return items[Math.floor(rng() * items.length)] || items[0];
  let r = rng() * total;
  for (let i = 0; i < items.length; i += 1) {
    r -= weights[i];
    if (r <= 0) return items[i];
  }
  return items[items.length - 1];
}

/**
 * 本节预算轮数：显式 budgetTurns 优先，否则取 suggestedTurns 的上限（默认 2）。
 * 永不小于 1，也不超过单节 20 轮的工程软上限。
 */
export function resolveNodeBudget(node) {
  const explicit = Math.floor(Number(node?.budgetTurns));
  if (Number.isFinite(explicit) && explicit >= 1) return Math.min(20, explicit);
  const nums = String(node?.suggestedTurns || '1-2').match(/\d+/g);
  const suggested = nums && nums.length ? Number(nums[nums.length - 1]) : 2;
  return Math.max(1, Math.min(20, Number.isFinite(suggested) ? suggested : 2));
}

/**
 * 实时计算本轮子态：严格按 finale → single_pivot → plant → pivot → escalate 的顺序判定。
 * 纯读，不写 activeArc 的任何字段。
 *
 * @param {object} activeArc
 * @returns {{subState:string, escalateStep:number, escalateTactic:string,
 *   isFinalStage:boolean, stageIndex:number, totalStages:number,
 *   budgetTurns:number, turnsSpent:number, onionLocked:boolean}}
 */
export function resolveArcTurnState(activeArc) {
  const nodes = Array.isArray(activeArc?.nodes) ? activeArc.nodes : [];
  const totalStages = Math.max(1, nodes.length);
  const stageIndex = Math.max(0, Math.min(totalStages - 1, Math.floor(Number(activeArc?.currentNodeIndex) || 0)));
  const node = nodes[stageIndex] || null;
  const budgetTurns = resolveNodeBudget(node);
  const turnsSpent = Math.max(0, Math.floor(Number(node?.turnsSpent) || 0));
  const isFinalStage = stageIndex >= totalStages - 1;

  let subState = 'plant';
  let escalateStep = 0;
  if (isFinalStage && (budgetTurns <= 1 || turnsSpent + 1 >= budgetTurns)) {
    subState = 'finale';
  } else if (budgetTurns <= 1) {
    subState = 'single_pivot';
  } else if (turnsSpent === 0) {
    subState = 'plant';
  } else if (turnsSpent + 1 >= budgetTurns) {
    subState = 'pivot';
  } else {
    subState = 'escalate';
    escalateStep = ((turnsSpent - 1) % ESCALATE_TACTICS.length + ESCALATE_TACTICS.length) % ESCALATE_TACTICS.length;
  }

  return {
    subState,
    escalateStep,
    escalateTactic: ESCALATE_TACTICS[escalateStep],
    isFinalStage,
    stageIndex,
    totalStages,
    budgetTurns,
    turnsSpent,
    onionLocked: subState !== 'finale',
  };
}

/**
 * 抽本轮 12 维切口向量：优先避开近 3 轮与已用周期；周期满 12 个时视为重新开始（不就地改写状态）。
 * 维度亲和度由子态决定，权重 3 : 1。
 *
 * @returns {{id:string, dimId:string, dimName:string, text:string}|null}
 */
export function pickStoryCutVector({ dimensions = [], activeArc = null, subState = 'plant', rng = Math.random } = {}) {
  const dims = (Array.isArray(dimensions) ? dimensions : []).filter((d) => d && d.id && Array.isArray(d.vectors) && d.vectors.length > 0);
  if (dims.length === 0) return null;

  const recent = new Set(asStringList(activeArc?.recentVectorIds, STORY_RECENT_WINDOW));
  const cycle = asStringList(activeArc?.usedVectorCycle, STORY_VECTOR_CYCLE_SIZE);
  const cycleFull = cycle.length >= STORY_VECTOR_CYCLE_SIZE;
  const affinity = SUB_STATE_DIM_AFFINITY[subState] || [];

  const fresh = dims.filter((d) => !recent.has(d.id) && (cycleFull || !cycle.includes(d.id)));
  const notRecent = dims.filter((d) => !recent.has(d.id));
  const pool = fresh.length > 0 ? fresh : (notRecent.length > 0 ? notRecent : dims);

  const dim = pickWeighted(pool, (d) => (affinity.includes(d.id) ? 3 : 1), rng);
  if (!dim) return null;
  const vec = dim.vectors[Math.floor(rng() * dim.vectors.length)] || dim.vectors[0];
  return {
    id: String(vec?.id || `${dim.id}_000`),
    dimId: dim.id,
    dimName: String(dim.name || dim.id),
    text: String(vec?.text || '').trim(),
  };
}

/**
 * 模块微词轮换：只在 lexicon_blend / custom_guided 生效；custom_pure 绝不调用。
 * 从主模块（70%）或调味模块（30%）里抽一条本幕未用过的向量。
 *
 * @returns {{id:string, moduleId:string, text:string}|null}
 */
export function pickArcMicroWord(activeArc, runtimeData, rng = Math.random) {
  const modules = runtimeData?.storyArcVectors?.modules || [];
  const byId = new Map(modules.map((m) => [m.id, m]));
  const mainId = String(activeArc?.mainModule || '');
  const spiceId = String(activeArc?.spiceModule || activeArc?.spiceModuleId || '');
  const moduleIds = [...new Set([mainId, spiceId].filter((id) => byId.get(id)?.vectors?.length))];
  if (moduleIds.length === 0) return null;

  const used = new Set(asStringList(activeArc?.usedWordIds, STORY_USED_WORD_LIMIT));
  const pool = moduleIds.flatMap((id) => {
    const mod = byId.get(id);
    return (mod.vectors || [])
      .filter((vec) => vec && vec.id && !used.has(vec.id) && String(vec.text || '').trim())
      .map((vec) => ({ id: vec.id, moduleId: id, text: String(vec.text).trim(), weight: id === mainId ? 7 : 3 }));
  });
  if (pool.length === 0) {
    // 全部用过：允许复用最久未出现的一条，绝不让微词永久枯竭。
    const fallback = moduleIds.flatMap((id) => (byId.get(id)?.vectors || [])
      .filter((vec) => vec && vec.id && String(vec.text || '').trim())
      .map((vec) => ({ id: vec.id, moduleId: id, text: String(vec.text).trim(), weight: 1 })));
    const picked = pickWeighted(fallback, (v) => v.weight, rng);
    return picked ? { id: picked.id, moduleId: picked.moduleId, text: picked.text } : null;
  }
  const picked = pickWeighted(pool, (v) => v.weight, rng);
  return picked ? { id: picked.id, moduleId: picked.moduleId, text: picked.text } : null;
}

/** 拐点暗牌：只在目标节的落子 / 单轮快切轮揭晓一次；其余轮次绝不注入、绝不剧透。 */
export function resolveTwistForTurn(activeArc, state) {
  const twist = activeArc?.twist;
  if (!twist || twist.triggered) return null;
  if (Number(twist.targetStageIndex) !== Number(state?.stageIndex)) return null;
  if (state?.subState !== 'pivot' && state?.subState !== 'single_pivot') return null;
  return {
    id: String(twist.id || ''),
    title: String(twist.title || '拐点暗牌'),
    cue: String(twist.cue || ''),
  };
}

/**
 * 本轮机械拼装预览（零副作用）：只读 activeArc / runtimeData，绝不写回任何字段。
 * 真正的核销必须由 applyArcTurnDirective 在回合提交时执行。
 *
 * @param {object} activeArc
 * @param {object|null} runtimeData
 * @param {object} globalSettings
 * @param {{ rng?: () => number }} [options]
 */
export function previewArcTurnDirective(activeArc, runtimeData, globalSettings, { rng = Math.random } = {}) {
  const state = resolveArcTurnState(activeArc);
  const dimensions = runtimeData?.storyArcVectors?.dimensions || [];
  const cut = pickStoryCutVector({ dimensions, activeArc, subState: state.subState, rng });
  const mode = String(activeArc?.arcMode || 'lexicon_blend');
  const microWord = mode === 'custom_pure' ? null : pickArcMicroWord(activeArc, runtimeData, rng);
  const twist = resolveTwistForTurn(activeArc, state);
  const gravity = String(activeArc?.arcGravity || activeArc?.themePrompt || '').trim();
  return { ...state, gravity, cut, microWord, twist };
}

/**
 * 核销本轮拼装：只在回合真正提交（非 Swipe / 非 Stop）时调用。
 * 递增三类已用集合与暗牌触发标记，全部有界，绝不无限增长。
 */
export function applyArcTurnDirective(activeArc, directive) {
  if (!activeArc || !directive) return activeArc;

  if (directive.cut?.dimId) {
    const recent = asStringList(activeArc.recentVectorIds, STORY_RECENT_WINDOW);
    activeArc.recentVectorIds = [...recent, directive.cut.dimId].slice(-STORY_RECENT_WINDOW);
  }

  if (directive.cut?.dimId) {
    const cycle = asStringList(activeArc.usedVectorCycle, STORY_VECTOR_CYCLE_SIZE);
    if (!cycle.includes(directive.cut.dimId)) cycle.push(directive.cut.dimId);
    activeArc.usedVectorCycle = cycle.length >= STORY_VECTOR_CYCLE_SIZE ? [] : cycle;
  }

  if (directive.microWord?.id) {
    const words = asStringList(activeArc.usedWordIds, STORY_USED_WORD_LIMIT);
    if (!words.includes(directive.microWord.id)) words.push(directive.microWord.id);
    activeArc.usedWordIds = words.slice(-STORY_USED_WORD_LIMIT);
  }

  if (directive.twist && activeArc.twist && !activeArc.twist.triggered) {
    activeArc.twist.triggered = true;
  }

  return activeArc;
}
