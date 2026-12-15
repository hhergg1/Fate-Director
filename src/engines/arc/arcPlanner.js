/**
 * 故事链编排器：选库、起幕、续幕、裁判、重编、推进与决策网关集成。
 */
import { checkItemEligibility } from '../../contextProbe.js';
import { getDecisionConfig, isDecisionAvailable, scoreCandidates } from '../../decisionGateway.js';
import {
  extractCleanedContext,
  readCharacterAnchors,
  buildSkeletonCatalog,
  buildModuleCatalog,
} from '../../storyArcContext.js';
import { parseCustomHeaders, requestLlmBypass, resolveTimeoutMs } from '../../core/transport.js';
import { reportError } from '../../core/diagnostics.js';
import { resolveDomainContext } from '../../singleTurnEngine.js';
import { resolveArcIntensityPreference } from './arcOrchestration.js';
import {
  pickRandom, sampleUnique, stripThinking, normalizeHookText,
  safeTextCap, cleanField, splitList, makeParseError,
  parseArcInitResponse, parseActSpineResponse, parseSingleNodeDraft, parsePacingJudgeResponse,
} from './arcParser.js';
import {
  FALLBACK_BEATS,
  STAGE_INIT_SYSTEM_PROMPT, STAGE_ACT_SPINE_SYSTEM_PROMPT, STAGE_SINGLE_NODE_SYSTEM_PROMPT, STAGE_JUDGE_SYSTEM_PROMPT,
  DECISION_ARC_SETUP_INSTRUCTIONS, DECISION_LEVERAGE_INSTRUCTIONS,
  buildInitPrompt, buildActSpinePrompt, buildSingleNodePrompt, buildJudgePrompt,
  resolveActSpineSystemPrompt, resolveSingleNodeSystemPrompt,
} from './arcPrompts.js';
import {
  addRealHook, applyActSpine, markBoundHookUsed,
  appendActHistory, archiveActVectors, markArcCompleted,
  computeNextActHistory, computeArchivedEventIds,
  ARC_BG_STATUS, beginArcTask, commitAsyncArcResult, mutateArc,
} from './arcStateMachine.js';

const MICRO_DIM_IDS = new Set(['V05', 'V07', 'V08', 'V09']);

const MACRO_DIM_IDS = new Set(['V01', 'V04', 'V10', 'V11']);

const DEFAULT_CONTEXT_LAYERS = 20;

// 家族 → 代表性底层维度：模块向量没有维度 id，用家族代表维度作为亲和打分的提示位。
const FAMILY_DIM_HINTS = {
  A: ['V01', 'V08', 'V12'],
  B: ['V06', 'V09'],
  C: ['V05', 'V03', 'V12'],
  D: ['V03', 'V08'],
  E: ['V01', 'V07', 'V11'],
  F: ['V04', 'V02', 'V11'],
  G: ['V02', 'V05', 'V12'],
};

/**
 * 节拍位置 → 优先维度：把实际的 3~4 节映射回 5 拍亲和表，起势不会上收束词、收尾不会还在挖坑。
 */
export function resolveBeatAffinity(affinityTable, beatIndex, beatCount) {
  if (!affinityTable) return [];
  const count = Math.max(1, Number(beatCount) || 1);
  const pos = count <= 1 ? 1 : Math.round((beatIndex / (count - 1)) * 4) + 1;
  return affinityTable[String(Math.max(1, Math.min(5, pos)))] || [];
}

export function candidateDimHint(candidate, familyByModule) {
  const moduleId = String(candidate?.moduleId || '');
  if (/^V\d{2}$/.test(moduleId)) return moduleId;
  const family = familyByModule?.get?.(moduleId);
  return FAMILY_DIM_HINTS[family]?.[0] || '';
}

/** 带权不重复抽样：权重为 0 时退化为等概率，永不返回空位。 */
export function sampleUniqueWeighted(items, count, weightFn, rng = Math.random) {
  const pool = items.map((item) => ({ item, weight: Math.max(0, Number(weightFn(item)) || 0) }));
  const picked = [];
  while (pool.length > 0 && picked.length < count) {
    const total = pool.reduce((sum, entry) => sum + entry.weight, 0);
    let idx = -1;
    if (total <= 0) {
      idx = Math.floor(rng() * pool.length);
    } else {
      let r = rng() * total;
      for (let i = 0; i < pool.length; i += 1) {
        r -= pool[i].weight;
        if (r <= 0) { idx = i; break; }
      }
      if (idx < 0) idx = pool.length - 1;
    }
    picked.push(pool.splice(idx, 1)[0].item);
  }
  return picked;
}

/** 骨架突变器：45% 概率挂载 1 条，不额外消耗轮次。 */
export function pickTwistModifier(runtimeData, rng = Math.random, probability = 0.45, options = {}) {
  const twists = filterStoryCandidates(runtimeData?.storyArcSkeletons?.twistModifiers || [], options);
  if (twists.length === 0 || rng() >= probability) return null;
  const twist = twists[Math.floor(rng() * twists.length)];
  return {
    id: twist.id,
    name: twist.name,
    beats: Array.isArray(twist.beats) ? twist.beats.slice(0, 5) : [],
    directive: String(twist.directive || '').slice(0, 200),
    intensity: twist.intensity || '',
    domains: Array.isArray(twist.domains) ? twist.domains : [],
    allowSolo: twist.allowSolo !== false,
  };
}

/**
 * 起幕模式分流（方案 B 的唯一判定）：
 * - 有主题、未选模块 → custom_pure（全幕零模块词）；
 * - 有主题、选了模块 → custom_guided；
 * - 无主题 → lexicon_blend（70/30 双模块混血）。
 */
export function resolveArcLaunchMode({ userPitch = '', customModuleIds = null } = {}) {
  const hasPitch = String(userPitch || '').trim().length > 0;
  const hasModules = Array.isArray(customModuleIds) && customModuleIds.length > 0;
  if (hasPitch) return hasModules ? 'custom_guided' : 'custom_pure';
  return 'lexicon_blend';
}

/**
 * 全幕唯一长线主轴 `arcGravity`：
 * - 玩家填了主题 → 100% 取玩家原话；
 * - 留空 → 从主模块抽 1 条核心主轴词，并把它的 id 记入已用集合。
 */
export function resolveArcGravity({ themePrompt = '', mainModule = '', runtimeData = null, usedIds = null, rng = Math.random } = {}) {
  const theme = String(themePrompt || '').trim();
  if (theme) return { gravity: theme.slice(0, 120), vectorId: null };
  const mod = (runtimeData?.storyArcVectors?.modules || []).find((m) => m.id === mainModule);
  const used = usedIds instanceof Set ? usedIds : new Set(Array.isArray(usedIds) ? usedIds : []);
  const all = (mod?.vectors || []).filter((v) => v && v.id && String(v.text || '').trim());
  const fresh = all.filter((v) => !used.has(v.id));
  const source = fresh.length > 0 ? fresh : all;
  if (source.length === 0) return { gravity: '', vectorId: null };
  const vec = source[Math.floor(rng() * source.length)];
  return { gravity: String(vec.text || '').slice(0, 120), vectorId: vec.id || null };
}

/**
 * 骨架 / 突变器 / 模块的统一过滤器：
 * - allowSoloOnly：`isPureSolo` 起幕时只留独处适配项；
 * - intensityTier：手动烈度 → 精确匹配；
 * - safePool：`custom_pure` 且自动烈度 → 只用 light|tension 通用安全池。
 */
export function filterStoryCandidates(items, { allowSoloOnly = false, intensityTier = null, safePool = false } = {}) {
  return (items || []).filter((item) => {
    if (!item) return false;
    if (allowSoloOnly && item.allowSolo === false) return false;
    if (safePool && item.intensity === 'intense') return false;
    if (intensityTier && item.intensity && item.intensity !== intensityTier) return false;
    return true;
  });
}

function attachTwistToNodes(arc, twist) {
  if (!arc || !twist) return;
  for (const node of arc.nodes || []) {
    if (!twist.beats.includes(Number(node.index) || 0)) continue;
    node.situationGoal = safeTextCap(`${node.situationGoal || ''}｜突变器·${twist.name}：${twist.directive}`);
  }
}

/** 70/30 混血：主模块决定基调，从兼容矩阵里挑一个调味模块，互斥家族绝不硬凑。 */
export function pickHybridSpice(mainModule, targetModules, runtimeData, rng = Math.random) {
  if (!mainModule) return null;
  const rule = (runtimeData?.storyArcVectors?.hybridCompatibility || {})[mainModule.family];
  if (!rule) return null;
  const candidates = (targetModules || []).filter((m) => m && m.id !== mainModule.id && !(rule.exclude || []).includes(m.id));
  if (candidates.length === 0) return null;
  const preferred = candidates.filter((m) => (rule.spice || []).includes(m.id));
  const pool = preferred.length > 0 ? preferred : candidates;
  return pool[Math.floor(rng() * pool.length)];
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

/**
 * 通用前置清洗：剥离 <think>/<thought>（含未闭合思考块）。
 * 若存在未闭合思考块，但后面紧跟目标标签，则直接从目标标签开始截取。
 */

export function listAvailableProfiles(host) {
  try {
    const cm = host?.extensionSettings?.connectionManager;
    if (cm && Array.isArray(cm.profiles)) {
      return cm.profiles
        .filter((p) => p && p.id)
        .map((p) => ({ id: p.id, name: p.name || p.model || p.id, model: p.model || '' }));
    }
    if (cm && cm.profiles && typeof cm.profiles === 'object') {
      return Object.values(cm.profiles)
        .filter((p) => p && p.id)
        .map((p) => ({ id: p.id, name: p.name || p.model || p.id, model: p.model || '' }));
    }
  } catch (err) {
    reportError('storyArcEngine.listAvailableProfiles', err);
  }
  return [];
}

export function resolveArcModules(chatState, runtimeData, globalSettings, probe, customModuleIds = null, options = {}) {
  const map14to28 = runtimeData?.diceAndPresets?.map14to28 || {};
  const allMods = runtimeData?.storyArcVectors?.modules || [];
  const modById = new Map(allMods.map((m) => [m.id, m]));
  // 烈度只约束骨架与突变器：模块是风味来源，绝不因烈度偏好被大范围砍掉。
  const moduleOptions = { allowSoloOnly: options.allowSoloOnly === true };

  const candidateIds = [];
  if (Array.isArray(customModuleIds) && customModuleIds.length > 0) {
    candidateIds.push(...customModuleIds);
  } else {
    const blocks = chatState?.blocks || {};
    const active14 = Object.entries(blocks)
      .filter(([, st]) => st === 'x1' || st === 'x2' || st === 'x3')
      .map(([id]) => id);
    const source14 = active14.length > 0 ? active14 : ['life_friction', 'human_quirk', 'slice_vibe'];
    for (const id14 of source14) {
      for (const m28 of map14to28[id14] || []) {
        if (!candidateIds.includes(m28)) candidateIds.push(m28);
      }
    }
  }

  const eligible = filterStoryCandidates(
    candidateIds
      .map((id) => modById.get(id))
      .filter((m) => m && checkItemEligibility(m, probe, globalSettings)),
    moduleOptions,
  );

  if (eligible.length > 0) return eligible;
  return filterStoryCandidates(
    ['M01', 'M02', 'M03']
      .map((id) => modById.get(id))
      .filter((m) => m && checkItemEligibility(m, probe, globalSettings)),
    moduleOptions,
  );
}

function selectSkeleton(targetModules, runtimeData, globalSettings, probe, customSkeletonId = null, rng = Math.random, options = {}) {
  const skeletons = runtimeData?.storyArcSkeletons?.skeletons || [];
  if (customSkeletonId) {
    const exact = skeletons.find((s) => s.id === customSkeletonId);
    if (exact && checkItemEligibility(exact, probe, globalSettings)) return exact;
  }

  const modIds = new Set((targetModules || []).map((m) => m.id));
  const eligible = filterStoryCandidates(
    skeletons.filter((s) => checkItemEligibility(s, probe, globalSettings)),
    options,
  );
  if (eligible.length === 0) {
    const relaxed = filterStoryCandidates(skeletons, { allowSoloOnly: options.allowSoloOnly });
    return relaxed[0] || skeletons[0] || null;
  }
  // 纯净主题模式没有任何模块偏好：在合法池里均匀抽，绝不偏袒固定的 4 套骨架。
  if (modIds.size === 0) return pickRandom(eligible, rng);

  const preferred = eligible.filter((sk) => {
    if (modIds.has('M17') || modIds.has('M18')) return sk.id === 'sk_nsfw_wave';
    if (modIds.has('M15') || modIds.has('M16')) return sk.id === 'sk_edge_tension';
    if (modIds.has('M10') || modIds.has('M11') || modIds.has('M12')) {
      return ['sk_romance_slow', 'sk_classic_date', 'sk_misunderstanding_sweet'].includes(sk.id);
    }
    if (modIds.has('M06') || modIds.has('M07')) return ['sk_farce', 'sk_kisho'].includes(sk.id);
    if (modIds.has('M24') || modIds.has('M25')) return ['sk_mystery_onion', 'sk_boiling', 'sk_rashomon'].includes(sk.id);
    if (modIds.has('M19') || modIds.has('M20')) return ['sk_hero_journey', 'sk_combat_mind', 'sk_tournament'].includes(sk.id);
    if (modIds.has('M27')) return sk.id === 'sk_heist';
    return ['sk_kisho', 'sk_mirror', 'sk_bottle', 'sk_chekhov'].includes(sk.id);
  });

  return pickRandom(preferred.length > 0 ? preferred : eligible, rng);
}

function hasWriterApi(globalSettings, host) {
  const api = globalSettings?.writerApi || {};
  if (api.mode === 'mechanical') return false;
  if (api.mode === 'st_profile') return Boolean(api.profileId);
  return Boolean((api.profileId && host?.ConnectionManagerRequestService) || (api.endpoint && api.model));
}

/** UI 用的只读探针：审稿室据此决定按钮显示「AI 生成」还是「词库生成」。 */
export function isWriterConfigured(globalSettings, host) {
  return hasWriterApi(globalSettings, host);
}

function formatWriterError(err, timeoutMs) {
  if (!err) return '编剧调用失败';
  if (err.code === 'NO_API') return '未配置独立编剧API';
  if (err.code === 'MECHANICAL_ONLY') return '已设定纯机械组装';
  if (err.name === 'AbortError' || String(err.message).includes('timeout')) {
    return timeoutMs > 0 ? `请求超时(${Math.round(timeoutMs / 1000)}s)` : '请求超时';
  }
  if (String(err.message).startsWith('HTTP_')) return `HTTP ${String(err.message).replace('HTTP_', '')}`;
  return String(err.message || '网络请求失败').slice(0, 60);
}

async function callArchitectModel({ systemPrompt, userPrompt }, globalSettings, host, fetchImpl, signal = null) {
  const res = await requestLlmBypass({ systemPrompt, userPrompt, globalSettings, host, fetchImpl, signal });
  return {
    content: stripThinking(res.content || ''),
    rawContent: String(res.content || ''),
    modelName: res.modelName,
    viaProxy: Boolean(res.viaProxy),
  };
}

export async function testWriterConnection(globalSettings, host, fetchImpl = null) {
  const start = Date.now();
  const res = await requestLlmBypass({
    systemPrompt: '你是连通性测试助手，无论收到什么，都只回复两个字母：OK',
    userPrompt: '请只回复 OK',
    ignoreMaxTokenLimit: true,
    globalSettings,
    host,
    fetchImpl,
  });
  const hdrCount = Object.keys(parseCustomHeaders(globalSettings?.writerApi?.customHeaders)).length;
  return {
    ok: true,
    durationMs: Date.now() - start,
    modelName: res.modelName,
    viaProxy: Boolean(res.viaProxy),
    headerCount: hdrCount,
  };
}

function buildHooksFromTexts(texts, startSeq = 1) {
  return (texts || []).slice(0, 3).map((text, idx) => ({
    id: `H${startSeq + idx}`,
    text: String(text).slice(0, 35),
    used: false,
    enabled: true,
  }));
}

function computeActNodeCount(plannedTurns, totalTurnsSpent = 0) {
  const planned = Number(plannedTurns) || 0;
  if (planned > 0 && planned <= 6) return 3;
  if (planned > 0 && planned - totalTurnsSpent <= 4) return 3;
  return 4;
}

function pickStageNames(beats, count) {
  const source = Array.isArray(beats) && beats.length > 0 ? beats : FALLBACK_BEATS;
  if (count === source.length) return [...source];
  return Array.from({ length: count }, (_, idx) => {
    const rawIdx = Math.round((idx / Math.max(1, count - 1)) * (source.length - 1));
    return source[Math.min(source.length - 1, Math.max(0, rawIdx))];
  });
}

// 5 拍骨架锚点区间：把任意 N 节的归一化进度 p 映射回经典起承转合。
const BEAT_BANDS = [
  { key: 'setup', label: '起势', min: 0, max: 0.2, dims: ['V01', 'V04', 'V09', 'V10'], exit: '出现打破平衡的第一处可观测变化' },
  { key: 'develop', label: '展开', min: 0.2, max: 0.4, dims: ['V03', 'V06', 'V08', 'V09'], exit: '张力或信息差被明确铺开，可为下一拍蓄力' },
  { key: 'turn', label: '变数', min: 0.4, max: 0.65, dims: ['V02', 'V04', 'V07', 'V11'], exit: '出现不可忽略的拐点或外部变量' },
  { key: 'climax', label: '高潮', min: 0.65, max: 0.85, dims: ['V05', 'V07', 'V11', 'V02'], exit: '核心冲突正面碰撞并给出明确结果' },
  { key: 'afterglow', label: '余韵', min: 0.85, max: 1.01, dims: ['V12', 'V08', 'V03'], exit: '情绪落地并留下可回收的余味' },
];

export function beatBandOf(progress) {
  const p = Math.max(0, Math.min(1, Number(progress) || 0));
  for (let i = 0; i < BEAT_BANDS.length; i += 1) {
    const band = BEAT_BANDS[i];
    if (p >= band.min && (p < band.max || i === BEAT_BANDS.length - 1)) return band;
  }
  return BEAT_BANDS[BEAT_BANDS.length - 1];
}

/** 节数上限：手动配置 1~20 硬钳位，自动模式沿用轮数自适应（与旧逻辑 100% 一致）。 */
export function resolveActNodeCount(plannedTurns, totalTurnsSpent = 0, arcBeatCount = 'auto') {
  const manual = Math.floor(Number(arcBeatCount));
  const isAuto = arcBeatCount === 'auto' || arcBeatCount === '' || arcBeatCount === null
    || arcBeatCount === undefined || !Number.isFinite(manual) || manual < 1;
  if (isAuto) return computeActNodeCount(plannedTurns, totalTurnsSpent);
  return Math.max(1, Math.min(20, manual));
}

function truncateChars(text, max) {
  const chars = Array.from(String(text || '').trim());
  return chars.length <= max ? chars.join('') : `${chars.slice(0, max).join('')}…`;
}

function beatTextFor(band, beats, indexInBand) {
  const list = Array.isArray(beats) && beats.length ? beats : FALLBACK_BEATS;
  const bandIdx = Math.max(0, BEAT_BANDS.indexOf(band));
  const base = list[Math.min(list.length - 1, Math.round((bandIdx / (BEAT_BANDS.length - 1)) * (list.length - 1)))] || '自然推进';
  return indexInBand > 0 ? `${truncateChars(base, 8)}·细化${indexInBand}` : truncateChars(base, 12);
}

/**
 * 节拍布局：调味节只落在中段（0.2 ≤ p ≤ 0.8），突变器挂在最接近 p = 0.6 的拐点。
 * 纯布局函数，方便单测直接验证 70/30 与突变器落点。
 */
export function planBeatLayout(beatCount, { hasSpice = false, hasTwist = false, rng = Math.random } = {}) {
  const total = Math.max(1, Math.min(20, Math.floor(Number(beatCount)) || 1));
  const positionOf = (i) => (total === 1 ? 0.5 : i / (total - 1));
  const spiceSlots = [];
  if (hasSpice && total >= 3) {
    const wanted = Math.max(1, Math.round(total * 0.3));
    const middle = [];
    for (let i = 0; i < total; i += 1) {
      const p = positionOf(i);
      if (p >= 0.2 - 1e-9 && p <= 0.8 + 1e-9) middle.push(i);
    }
    while (spiceSlots.length < wanted && middle.length > 0) {
      spiceSlots.push(middle.splice(Math.floor(rng() * middle.length), 1)[0]);
    }
    spiceSlots.sort((a, b) => a - b);
  }
  let twistIndex = -1;
  if (hasTwist) {
    let best = Infinity;
    for (let i = 0; i < total; i += 1) {
      const dist = Math.abs(positionOf(i) - 0.6);
      if (dist < best) { best = dist; twistIndex = i; }
    }
  }
  return { total, positions: Array.from({ length: total }, (_, i) => positionOf(i)), spiceSlots, twistIndex };
}

/**
 * 拐点暗牌的目标节（0 基）：锚在中后段 p≈0.6 的落点，并保证既有前戏也有余波。
 * 节数 < 2 时没有可藏的暗牌，返回 null。
 */
export function resolveTwistStageIndex(totalStages) {
  const total = Math.max(0, Math.floor(Number(totalStages) || 0));
  if (total < 2) return null;
  return Math.min(total - 2, Math.max(1, Math.round((total - 1) * 0.6)));
}

/**
 * 一幕演完后是否该自动续下一幕（防死锁判定，纯函数）。
 *
 * 必须整幕全部演完、未暂停 / 未完成 / 未淡出、不在续编中、休整倒计时归零，
 * 且满足「∞ 季播连载」或「非终幕」。休整倒计时由每轮提交递减，归零的这一轮自动续幕。
 */
export function shouldAutoRollNextAct({ arc, cooldownRemaining = 0 } = {}) {
  if (!arc) return false;
  if (arc.paused || arc.completed || arc.isFadingOut) return false;
  if (arc.bgStatus && arc.bgStatus !== 'idle') return false;
  if (Math.max(0, Number(cooldownRemaining) || 0) > 0) return false;
  const nodes = Array.isArray(arc.nodes) ? arc.nodes : [];
  if (nodes.length === 0 || !nodes.every((n) => n?.status === 'done')) return false;
  if (arc.serialMode) return true;
  return !arc.isFinalAct;
}

/**
 * 归一化曲线伸缩：对任意 N ≥ 1 生成 N 节方向底稿。
 * - p = N === 1 ? 0.5 : i / (N - 1)，映射到 5 拍锚点区间；
 * - 幕内 usedSet 严格去重，N > 5 时同区间节拍自动换用不同向量；
 * - 70/30 混血：N ≥ 3 且有兼容调味模块时，30% 的节落在 0.2 ≤ p ≤ 0.8 的中段；
 * - 突变器：挂到最接近 p = 0.6 的那一节。
 * 纯函数：不读写任何外部状态，rng 可注入。
 */
export function buildScaledArcSkeleton(skeleton, beatCount, {
  vectors = [],
  mainModule = '',
  spiceModule = '',
  twistModifier = null,
  affinityTable = null,
  familyByModule = null,
  moduleNames = {},
  isFinalAct = false,
  rng = Math.random,
} = {}) {
  const layout = planBeatLayout(beatCount, {
    hasSpice: Boolean(spiceModule) && spiceModule !== mainModule,
    hasTwist: Boolean(twistModifier),
    rng,
  });
  const total = layout.total;
  const beats = Array.isArray(skeleton?.beats) && skeleton.beats.length ? skeleton.beats : FALLBACK_BEATS;
  const used = new Set();
  const bandSeen = new Map();
  const spiceSlots = new Set(layout.spiceSlots);
  const twistIndex = layout.twistIndex;
  const positionOf = (i) => layout.positions[i];

  const nodes = [];
  for (let i = 0; i < total; i += 1) {
    const p = positionOf(i);
    const band = beatBandOf(p);
    const seen = bandSeen.get(band.key) || 0;
    bandSeen.set(band.key, seen + 1);
    const stage = beatTextFor(band, beats, seen);
    const isSpice = spiceSlots.has(i);
    const moduleId = isSpice ? spiceModule : mainModule;

    const unused = (vectors || []).filter((v) => v && v.id && !used.has(v.id));
    const pool = unused.length > 0 ? unused : (vectors || []);
    const affinity = resolveBeatAffinity(affinityTable, i, total);
    const picked = sampleUniqueWeighted(
      pool,
      2,
      (v) => {
        const hint = candidateDimHint(v, familyByModule);
        return band.dims.includes(hint) || affinity.includes(hint) ? 2.5 : 1;
      },
      rng,
    );
    for (const vec of picked) used.add(vec.id);

    const moduleLabel = moduleNames[moduleId] || moduleId || '当前剧情';
    const vTexts = picked.map((v) => truncateChars(v.text, 14));
    const goalCore = vTexts.length
      ? `${band.label}·${truncateChars(stage, 10)}：以「${vTexts[0]}」铺开，让${moduleLabel}顺势接住${vTexts[1] ? `「${vTexts[1]}」` : '后续变化'}`
      : `${band.label}·${truncateChars(stage, 10)}：让${moduleLabel}在自然互动中露出第一处可被观察到的方向偏移`;
    const twist = i === twistIndex ? twistModifier : null;
    const goal = safeTextCap(twist ? `${goalCore}｜突变：${twist.directive}` : goalCore, 70);

    nodes.push({
      index: i + 1,
      stage,
      status: 'ready',
      turnsSpent: 0,
      suggestedTurns: '1-2',
      situationGoal: goal,
      eventVectors: picked.map((v) => ({ id: v.id, moduleId: v.moduleId, text: v.text })),
      boundHookText: null,
      exitCriteria: safeTextCap(i === total - 1
        ? (isFinalAct ? '本幕核心局势完成收束，出现自然收尾信号' : `${band.exit}，并留下下一幕钩子`)
        : band.exit, 60),
      lastJudge: null,
    });
  }
  return nodes;
}

/** 算法底稿的统一入口：机械脊梁、AI 底稿与宽容补齐三处共用同一份参数装配。 */
function draftActNodes({ arc, eventCandidates, skeleton, actNodeCount, isFinalAct, runtimeData = null, rng = Math.random }) {
  const arcModules = runtimeData?.storyArcVectors?.modules || [];
  return buildScaledArcSkeleton(skeleton, actNodeCount, {
    vectors: eventCandidates,
    mainModule: arc?.mainModule || '',
    spiceModule: arc?.spiceModule || arc?.spiceModuleId || '',
    twistModifier: arc?.twistModifier || null,
    affinityTable: runtimeData?.storyArcVectors?.beatRoleAffinity || null,
    familyByModule: new Map(arcModules.map((m) => [m.id, m.family])),
    moduleNames: Object.fromEntries(arcModules.map((m) => [m.id, m.name])),
    isFinalAct,
    rng,
  });
}

/**
 * 宽容补齐：AI 少返回则用同位置算法底稿补齐，多返回则安全截断，
 * 保证绝不因节数偏差整幕失败。
 */
export function reconcileSpineDraft(spine, draft, beatCount) {
  const limit = Math.max(1, Math.min(20, Math.floor(Number(beatCount)) || 1));
  const parsed = Array.isArray(spine?.nodes) ? spine.nodes : [];
  const nodes = [];
  for (let i = 0; i < limit; i += 1) {
    if (parsed[i]) nodes.push({ ...parsed[i], index: i + 1 });
    else if (draft?.[i]) nodes.push({ ...draft[i], index: i + 1, paddedFromDraft: true });
  }
  return { ...(spine || {}), nodes };
}

function buildMechanicalActSpine({ arc, eventCandidates, skeleton, actNodeCount, isFinalAct, runtimeData = null, rng = Math.random }) {
  const nodes = draftActNodes({ arc, eventCandidates, skeleton, actNodeCount, isFinalAct, runtimeData, rng });
  return {
    actTitle: (arc?.themePrompt ? `${arc.themePrompt.slice(0, 8)}·${skeleton?.title || '局势'}` : skeleton?.title || '新的一幕').slice(0, 14),
    actPremise: safeTextCap(isFinalAct ? '本幕收束核心主题并走向结局' : '局势持续升级并向下一幕滚动'),
    nodes,
  };
}

function buildArcTitle(themePrompt, skeleton) {
  const theme = String(themePrompt || '').trim();
  const skTitle = skeleton?.title || '故事链';
  return theme ? `${theme.slice(0, 8)}·${skTitle}` : skTitle;
}

const ARC_ASYNC_MUTABLE_FIELDS = [
  'engineType', 'modelName', 'arcTitle', 'skeletonId', 'skeletonName', 'skeletonBeats',
  'primaryModuleIds', 'spiceModuleId', 'selectionReason', 'diagnosis', 'alreadyHappened',
  'actIndex', 'actHistory', 'lastActSummary', 'actTitle', 'actPremise', 'usedEventIds',
  'isFinalAct', 'currentNodeIndex', 'totalStages', 'totalTurnsSpent', 'nodes',
  'bgStatus', 'bgStatusText', 'paused', 'isFadingOut', 'completed', 'decisionFast',
  'debug', 'fallbackReason',
];

function snapshotArcFields(arc, fields) {
  const snapshot = {};
  for (const key of fields) {
    snapshot[key] = arc[key] === undefined ? undefined : JSON.parse(JSON.stringify(arc[key]));
  }
  return snapshot;
}

function restoreArcFields(arc, snapshot) {
  for (const [key, value] of Object.entries(snapshot)) {
    if (value === undefined) delete arc[key];
    else arc[key] = value;
  }
}

function resolveRuntimeData(ctx) {
  if (ctx?.runtimeData) return Promise.resolve(ctx.runtimeData);
  if (typeof ctx?.getRuntimeData === 'function') return Promise.resolve(ctx.getRuntimeData());
  return Promise.resolve(null);
}

function resolveProbe(ctx) {
  if (ctx?.probe) return ctx.probe;
  return { turnCount: 0, isGroup: false, npcCount: null, affinityTier: null, lastUserIndex: -1, lastUserText: '', lastUserHash: '' };
}

function collectActVectorIds(arc, extraExcludeIds = null) {
  const used = new Set(arc.usedEventIds || []);
  for (const id of extraExcludeIds || []) {
    if (id) used.add(id);
  }
  for (const node of arc.nodes || []) {
    for (const vec of node.eventVectors || []) {
      if (vec?.id) used.add(vec.id);
    }
  }
  return used;
}

function shuffleInPlace(arr, rng = Math.random) {
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * 事件杠杆候选池：严格隔离微表情维度，强制 14 条 M 模块 + 最多 6 条宏观底层轴。
 * 返回 20 条 E1~E20 真实词条（不足时安全降级，但仍不会抽微观维度）。
 */
function buildEventCandidates({ arc, runtimeData, probe, globalSettings, rng, extraExcludeIds = null, moduleCount = 14, macroCount = 6, pure = false }) {
  const allModules = runtimeData?.storyArcVectors?.modules || [];
  const allDimensions = runtimeData?.storyArcVectors?.dimensions || [];
  const modMap = new Map(allModules.map((m) => [m.id, m]));
  const usedIds = collectActVectorIds(arc, extraExcludeIds);
  // 纯净主题模式：模块配额恒为 0，只用 12 维向量，绝不抽任何主题模块词。
  const moduleLimit = pure ? 0 : Math.max(1, Number(moduleCount) || 14);
  const macroLimit = Math.max(1, Number(macroCount) || 6);
  const targetCount = Math.max(2, moduleLimit + macroLimit);

  const modulePool = [];
  const macroPool = [];
  const moduleIds = [...(arc.primaryModuleIds || [])];
  if (arc.spiceModuleId && !moduleIds.includes(arc.spiceModuleId)) moduleIds.push(arc.spiceModuleId);

  for (const id of moduleIds) {
    const mod = modMap.get(id);
    if (!mod || !Array.isArray(mod.vectors)) continue;
    for (const vec of mod.vectors) {
      if (!vec?.id || usedIds.has(vec.id)) continue;
      if (!checkItemEligibility(vec, probe, globalSettings)) continue;
      modulePool.push({ id: vec.id, moduleId: mod.id, text: vec.text });
    }
  }

  for (const dim of allDimensions) {
    if (!dim || !Array.isArray(dim.vectors)) continue;
    if (MICRO_DIM_IDS.has(dim.id)) continue;
    if (!pure && !MACRO_DIM_IDS.has(dim.id)) continue;
    for (const vec of dim.vectors) {
      if (!vec?.id || usedIds.has(vec.id)) continue;
      if (!checkItemEligibility(vec, probe, globalSettings)) continue;
      macroPool.push({ id: vec.id, moduleId: dim.id, text: vec.text });
    }
  }

  // 70/30 混血配额：主模块约 70%、调味模块约 30%，其余模块只在有空位时补位。
  let modulePicked;
  const mainId = arc.mainModule;
  const spiceId = arc.spiceModule || arc.spiceModuleId;
  if (mainId && spiceId && mainId !== spiceId && moduleIds.includes(mainId) && moduleIds.includes(spiceId)) {
    const byModule = new Map();
    for (const vec of modulePool) {
      if (!byModule.has(vec.moduleId)) byModule.set(vec.moduleId, []);
      byModule.get(vec.moduleId).push(vec);
    }
    const spiceQuota = Math.max(1, Math.round(moduleLimit * 0.3));
    const mainQuota = Math.max(1, moduleLimit - spiceQuota);
    const mainPicked = sampleUnique(byModule.get(mainId) || [], mainQuota, rng);
    const spicePicked = sampleUnique(byModule.get(spiceId) || [], spiceQuota, rng);
    const taken = new Set([...mainPicked, ...spicePicked].map((v) => v.id));
    const restPool = modulePool.filter((v) => !taken.has(v.id));
    const restNeeded = Math.max(0, moduleLimit - mainPicked.length - spicePicked.length);
    modulePicked = [...mainPicked, ...spicePicked, ...sampleUnique(restPool, restNeeded, rng)];
  } else {
    modulePicked = sampleUnique(modulePool, moduleLimit, rng);
  }
  const macroPicked = sampleUnique(macroPool, macroLimit, rng);
  const combined = [...modulePicked, ...macroPicked];
  const seen = new Set(combined.map((v) => v.id));

  // 候选不足时只在允许的两类池内补齐，绝不回退到微观维度。
  for (const pool of [modulePool, macroPool]) {
    for (const vec of pool) {
      if (combined.length >= targetCount) break;
      if (seen.has(vec.id)) continue;
      seen.add(vec.id);
      combined.push(vec);
    }
  }

  return shuffleInPlace(combined, rng).map((v) => ({ id: v.id, moduleId: v.moduleId, text: v.text }));
}

/**
 * 单节向量算法底稿：按插入位置的归一化进度 p 选拍位，幕内严格防重复。
 * 即使 AI 完全不可用，也必定产出可读、可判定、非空壳的完整节点。
 */
function buildSingleNodeAlgorithmic({
  arc, index, totalNodes, band, candidates, runtimeData = null, rng = Math.random,
}) {
  const modules = runtimeData?.storyArcVectors?.modules || [];
  const moduleNames = Object.fromEntries(modules.map((m) => [m.id, m.name]));
  const familyByModule = new Map(modules.map((m) => [m.id, m.family]));
  const affinityTable = runtimeData?.storyArcVectors?.beatRoleAffinity || null;
  const affinity = resolveBeatAffinity(affinityTable, index, totalNodes);

  const used = new Set((arc.nodes || []).flatMap((n) => (n.eventVectors || []).map((v) => v.id)));
  const pool = (candidates || []).filter((v) => v && !used.has(v.id));
  const source = pool.length > 0 ? pool : (candidates || []);
  const picked = sampleUniqueWeighted(
    source,
    Math.min(2, source.length),
    (v) => {
      const hint = candidateDimHint(v, familyByModule);
      return band.dims.includes(hint) || affinity.includes(hint) ? 2.5 : 1;
    },
    rng,
  );
  for (const vec of picked) used.add(vec.id);

  const seenInBand = (arc.nodes || []).filter((_, i) => {
    const pos = i < index ? i : i + 1;
    return beatBandOf(totalNodes > 1 ? pos / (totalNodes - 1) : 0.5).key === band.key;
  }).length;
  const stage = beatTextFor(band, arc.skeletonBeats || FALLBACK_BEATS, seenInBand);

  const moduleId = (index % 5 === 2 && (arc.spiceModule || arc.spiceModuleId))
    ? (arc.spiceModule || arc.spiceModuleId)
    : (arc.mainModule || arc.primaryModuleIds?.[0] || '');
  const moduleLabel = moduleNames[moduleId] || moduleId || '当前剧情';
  const vTexts = picked.map((v) => truncateChars(v.text, 14));
  const goalCore = vTexts.length
    ? `${band.label}·${stage}：先把「${vTexts[0]}」摆上台面，再让${moduleLabel}接住${vTexts[1] ? `「${vTexts[1]}」` : '后续变化'}，形成可观测的局势位移`
    : `${band.label}·${stage}：让${moduleLabel}在自然互动中露出第一处可被观察到的方向偏移`;
  const isLast = index >= totalNodes - 1;

  return {
    id: `node_${Date.now().toString(36)}_${index + 1}_${Math.floor(rng() * 1e6).toString(36)}`,
    index: index + 1,
    stage,
    title: stage,
    status: 'ready',
    turnsSpent: 0,
    suggestedTurns: '1-2',
    budgetTurns: 2,
    situationGoal: safeTextCap(goalCore, 70),
    goal: safeTextCap(goalCore, 70),
    eventVectors: picked.map((v) => ({ id: v.id, moduleId: v.moduleId, text: v.text })),
    boundHookText: null,
    exitCriteria: safeTextCap(isLast
      ? (arc.isFinalAct ? '本幕核心局势完成收束，出现自然收尾信号' : `${band.exit}，并留下下一幕钩子`)
      : band.exit, 60),
    lastJudge: null,
    source: 'algorithm',
  };
}

/**
 * 审稿室「添加 / 补全 / 重写」单节的唯一入口：
 * - 有可用 AI 编剧：结合本幕主题、前后节、近期上下文与用户提示生成，再与算法底稿合并校验；
 * - 无 AI / 超时 / 解析失败：无感降级为归一化进度 + 幕内防重复集合的向量算法节点，绝不留空壳。
 */
export async function draftSingleArcNode({
  activeArc,
  insertIndex = null,
  userHint = '',
  recentContext = '',
  gs = null,
  globalSettings = null,
  runtimeData = null,
  host = null,
  probe = null,
  fetchImpl = null,
  rng = Math.random,
  signal = null,
  useAI = true,
} = {}) {
  const arc = activeArc;
  if (!arc || typeof arc !== 'object') return null;
  const settings = gs || globalSettings || {};
  const nodes = Array.isArray(arc.nodes) ? arc.nodes : [];
  const index = Math.max(0, Math.min(nodes.length, Number.isInteger(insertIndex) ? insertIndex : nodes.length));
  const totalNodes = nodes.length + 1;
  const p = totalNodes > 1 ? index / (totalNodes - 1) : 0.5;
  const band = beatBandOf(p);
  const rtd = runtimeData || await resolveRuntimeData({ runtimeData, getRuntimeData: () => null });
  const pure = arc?.arcMode === 'custom_pure';
  const candidates = buildEventCandidates({
    arc,
    runtimeData: rtd,
    probe: resolveProbe({ probe }),
    globalSettings: settings,
    rng,
    moduleCount: pure ? 0 : 14,
    macroCount: pure ? Math.max(6, totalNodes * 2) : 4,
    pure,
  });

  // 算法底稿永远先算：既是降级结果，也是 AI 结果的校验参照。
  const algorithmNode = buildSingleNodeAlgorithmic({ arc, index, totalNodes, band, candidates, runtimeData: rtd, rng });
  if (!useAI || !hasWriterApi(settings, host)) return algorithmNode;

  try {
    const cleanedContextText = String(recentContext || '').trim()
      || extractCleanedContext(host?.chat, 4, 1600).text;
    const userPrompt = buildSingleNodePrompt({
      arc,
      insertIndex: index,
      totalNodes,
      prevNode: nodes[index - 1] || null,
      nextNode: nodes[index] || null,
      cleanedContextText,
      userHint: String(userHint || '').trim(),
      eventCandidates: candidates,
      bandLabel: band.label,
    });
    const res = await callArchitectModel(
      { systemPrompt: resolveSingleNodeSystemPrompt(settings.allowPlayerImpersonation === true), userPrompt },
      settings,
      host,
      fetchImpl,
      signal,
    );
    if (signal?.aborted) return algorithmNode;
    const parsed = parseSingleNodeDraft(res.content, candidates, algorithmNode);
    return {
      ...algorithmNode,
      ...parsed,
      title: parsed.stage,
      goal: parsed.situationGoal,
      source: 'ai',
      modelName: res.modelName || '',
      fallbackReason: '',
    };
  } catch (err) {
    return {
      ...algorithmNode,
      fallbackReason: formatWriterError(err, resolveTimeoutMs(settings)),
    };
  }
}

/**
 * 审稿室保存时的结构校准：过滤空壳节、补齐完整字段、按剩余轮数重分配预算。
 * 只处理当前节及之后的待演区，指针与已演历史绝不错乱。
 */
export function normalizeArcNodes(arc, { totalTurns = null } = {}) {
  if (!arc || !Array.isArray(arc.nodes)) return { removed: 0, reallocated: 0, pending: 0, remaining: 0 };
  const currentIdx = Math.max(0, Math.min(Number(arc.currentNodeIndex) || 0, Math.max(0, arc.nodes.length - 1)));
  let removed = 0;
  let removedBeforeCurrent = 0;
  const kept = [];
  arc.nodes.forEach((node, idx) => {
    if (!node || typeof node !== 'object') {
      removed += 1;
      if (idx < currentIdx) removedBeforeCurrent += 1;
      return;
    }
    const isCurrent = idx === currentIdx;
    const hasGoal = String(node.situationGoal || node.goal || '').trim().length > 0;
    const hasVectors = Array.isArray(node.eventVectors) && node.eventVectors.length > 0;
    // 当前节与已演节永远保留；其余空壳节一律清掉。
    if (!isCurrent && node.status !== 'done' && !hasGoal && !hasVectors) {
      removed += 1;
      if (idx < currentIdx) removedBeforeCurrent += 1;
      return;
    }
    kept.push(node);
  });
  if (kept.length === 0) return { removed, reallocated: 0, pending: 0, remaining: 0 };
  arc.nodes = kept;
  arc.currentNodeIndex = Math.min(Math.max(0, currentIdx - removedBeforeCurrent), kept.length - 1);

  const planned = totalTurns != null
    ? Math.max(0, Math.floor(Number(totalTurns) || 0))
    : Math.max(0, Number(arc.plannedTurns) || 0);
  if (totalTurns != null) { arc.plannedTurns = planned; }
  arc.totalTurns = planned;
  const remaining = planned > 0 ? Math.max(0, planned - (Number(arc.totalTurnsSpent) || 0)) : 0;

  const pendingIdx = [];
  arc.nodes.forEach((node, idx) => {
    node.index = idx + 1;
    node.id = node.id || `node_${idx + 1}_${String(arc.arcId || 'arc').slice(-6)}`;
    node.stage = String(node.stage || node.title || `第${idx + 1}节`).slice(0, 24);
    node.title = node.stage;
    node.situationGoal = String(node.situationGoal || node.goal || '').trim();
    node.goal = node.situationGoal;
    node.eventVectors = Array.isArray(node.eventVectors) ? node.eventVectors : [];
    node.exitCriteria = node.exitCriteria || '出现可观测的局势推进信号，可进入下一节';
    node.lastJudge = node.lastJudge || null;
    node.turnsSpent = Math.max(0, Number(node.turnsSpent) || 0);
    node.status = node.status === 'done' ? 'done' : 'ready';
    node.suggestedTurns = node.suggestedTurns || '1-2';
    if (node.status !== 'done') pendingIdx.push(idx);
  });

  // 预算重分配：每节保底 1 轮，剩余轮数按原权重分配，绝不把待演节饿死。
  let reallocated = 0;
  if (pendingIdx.length > 0 && planned > 0) {
    const extras = Math.max(0, remaining - pendingIdx.length);
    const weights = pendingIdx.map((idx) => {
      const nums = String(arc.nodes[idx].suggestedTurns || '').match(/\d+/g);
      const w = nums && nums.length ? Number(nums[nums.length - 1]) : 2;
      return Math.max(1, Number(w) || 2);
    });
    const weightSum = weights.reduce((a, b) => a + b, 0) || 1;
    let allocatedExtra = 0;
    pendingIdx.forEach((idx, i) => {
      const share = i === pendingIdx.length - 1
        ? extras - allocatedExtra
        : Math.floor((extras * weights[i]) / weightSum);
      const extra = Math.max(0, share);
      allocatedExtra += extra;
      const node = arc.nodes[idx];
      const budget = 1 + extra;
      node.budgetTurns = budget;
      node.suggestedTurns = `1-${Math.min(9, budget)}`;
      reallocated += 1;
    });
  } else {
    for (const idx of pendingIdx) {
      arc.nodes[idx].budgetTurns = Math.max(1, Number(arc.nodes[idx].budgetTurns) || 2);
    }
  }
  arc.totalStages = arc.nodes.length;
  arc.updatedAt = Date.now();
  return { removed, reallocated, pending: pendingIdx.length, remaining };
}

export async function initArcWithAI({
  chatState, globalSettings, runtimeData, probe, host, themePrompt, contextLayers,
  preferredModuleIds, customSkeletonId, spiceMix, fetchImpl, rng, signal = null,
  actIndex = 1, actHistory = [], avoidSkeletonId = '',
}) {
  const skeletonCatalog = buildSkeletonCatalog(runtimeData, probe, globalSettings);
  const moduleCatalog = buildModuleCatalog(runtimeData, probe, globalSettings);
  const { text: cleanedContextText, turnsRead } = extractCleanedContext(host?.chat, contextLayers);
  const charAnchors = readCharacterAnchors(host);
  const userPrompt = buildInitPrompt({
    cleanedContextText, themePrompt, skeletonCatalog, moduleCatalog,
    preferredModuleIds, spiceMix, charAnchors, actIndex, actHistory, avoidSkeletonId,
  });

  const res = await callArchitectModel(
    { systemPrompt: STAGE_INIT_SYSTEM_PROMPT, userPrompt },
    globalSettings,
    host,
    fetchImpl,
    signal,
  );
  const parsed = parseArcInitResponse(res.content, {
    skeletonCatalog,
    moduleCatalog,
    spiceMix,
    defaultSkeletonId: selectSkeleton(
      resolveArcModules(chatState, runtimeData, globalSettings, probe, preferredModuleIds),
      runtimeData,
      globalSettings,
      probe,
      customSkeletonId,
      rng,
    )?.id || skeletonCatalog[0]?.id || '',
  });

  // 第 2+ 幕强制换骨架，避免同一套拍位重复滚。
  if (avoidSkeletonId && parsed.skeletonId === avoidSkeletonId && skeletonCatalog.length > 1) {
    const alternative = skeletonCatalog.find((sk) => sk.id !== avoidSkeletonId);
    if (alternative) parsed.skeletonId = alternative.id;
  }

  return {
    engineType: 'ai',
    modelName: res.modelName,
    diagnosis: parsed.diagnosis,
    alreadyHappened: parsed.alreadyHappened || '',
    hookTexts: parsed.hookTexts,
    skeletonId: parsed.skeletonId,
    primaryModuleIds: parsed.primaryModuleIds,
    spiceModuleId: parsed.spiceModuleId,
    selectionReason: parsed.selectionReason,
    turnsRead,
    rawPreview: res.content.slice(0, 4000),
    debugError: '',
  };
}

function initArcMechanically({ chatState, globalSettings, runtimeData, probe, customModuleIds, customSkeletonId, themePrompt, contextLayers, rng, error, pureTheme = false, skeletonOptions = {} }) {
  // 纯净主题模式：不抽任何主题模块，骨架只在烈度 / 独处安全的通用池里选。
  const targetModules = pureTheme ? [] : resolveArcModules(chatState, runtimeData, globalSettings, probe, customModuleIds, skeletonOptions);
  const skeleton = selectSkeleton(targetModules, runtimeData, globalSettings, probe, customSkeletonId, rng, skeletonOptions);
  const primaryIds = targetModules.slice(0, 3).map((m) => m.id);
  const mainModule = targetModules[0] || null;
  // 70/30 混血：主模块定基调，调味模块只在兼容矩阵允许的家族里挑。
  const spiceModule = pureTheme ? null : pickHybridSpice(mainModule, targetModules, runtimeData, rng);
  return {
    engineType: 'mechanical',
    modelName: '本地机械组装',
    diagnosis: {
      currentScene: '承接当前剧情',
      atmosphere: '自然延续',
      relationship: '如常互动',
    },
    hookTexts: [],
    alreadyHappened: '',
    skeletonId: skeleton?.id || customSkeletonId || '',
    primaryModuleIds: pureTheme ? [] : (primaryIds.length ? primaryIds : ['M01', 'M02']),
    mainModule: pureTheme ? '' : (mainModule?.id || primaryIds[0] || ''),
    spiceModuleId: pureTheme ? null : (spiceModule?.id || (primaryIds.length >= 3 ? primaryIds[2] : null)),
    selectionReason: '未配置旁路 AI，使用本地机械选库',
    turnsRead: contextLayers,
    rawPreview: '',
    debugError: error ? formatWriterError(error, resolveTimeoutMs(globalSettings)) : '',
    skeleton,
  };
}

/**
 * 步骤 2：一幕 3~4 节宏观局势脊梁生成（零道具、零台词、强事件位移）。
 */
export async function buildActSpineWithAI(arc, ctx = {}) {
  if (!arc) return null;
  const runtimeData = await resolveRuntimeData(ctx);
  const globalSettings = ctx.globalSettings || {};
  const probe = resolveProbe(ctx);
  const rng = ctx.rng || Math.random;
  const isFinalAct = ctx.isFinalActOverride === undefined ? Boolean(arc.isFinalAct) : Boolean(ctx.isFinalActOverride);
  const actIndex = Number(ctx.actIndexOverride) > 0 ? Number(ctx.actIndexOverride) : (arc.actIndex || 1);
  const actNodeCount = resolveActNodeCount(arc.plannedTurns, arc.totalTurnsSpent, ctx.beatCountOverride ?? arc.beatCount ?? globalSettings?.arcBeatCount);
  const pureTheme = arc.arcMode === 'custom_pure';
  const eventCandidates = Array.isArray(ctx.eventCandidatesOverride) && ctx.eventCandidatesOverride.length > 0
    ? ctx.eventCandidatesOverride
    : buildEventCandidates({
      arc, runtimeData, probe, globalSettings, rng, extraExcludeIds: ctx.excludeIds || null,
      moduleCount: pureTheme ? 0 : Math.max(14, actNodeCount * 2),
      macroCount: pureTheme ? Math.max(6, actNodeCount * 2) : 6,
      pure: pureTheme,
    });

  if (ctx.signal?.aborted) return arc;
  if (arc.engineType !== 'ai' || !hasWriterApi(globalSettings, ctx.host)) {
    const spine = buildMechanicalActSpine({
      arc,
      eventCandidates,
      skeleton: { title: arc.skeletonName || arc.skeletonId, beats: arc.skeletonBeats || FALLBACK_BEATS },
      actNodeCount,
      isFinalAct,
      runtimeData,
      rng,
    });
    applyActSpine(arc, spine, isFinalAct);
    arc.bgStatus = 'idle';
    return arc;
  }

  try {
    const { text: cleanedContextText } = extractCleanedContext(ctx.host?.chat, 6, 2400);
    // 算法打底：先把 N 节防重复方向底稿算好，AI 只做润色，不负责保证节数。
    const draftNodes = draftActNodes({
      arc,
      eventCandidates,
      skeleton: { title: arc.skeletonName || arc.skeletonId, beats: arc.skeletonBeats || FALLBACK_BEATS },
      actNodeCount,
      isFinalAct,
      runtimeData,
      rng,
    });
    const userPrompt = buildActSpinePrompt({
      arc,
      eventCandidates,
      cleanedContextText,
      alreadyHappened: ctx.alreadyHappened || arc.alreadyHappened || '',
      actIndex,
      actNodeCount,
      isFinalAct,
      wantHooks: Boolean(ctx.wantHooks),
      draftNodes,
    });
    const res = await callArchitectModel(
      { systemPrompt: resolveActSpineSystemPrompt(globalSettings?.allowPlayerImpersonation === true), userPrompt },
      globalSettings,
      ctx.host,
      ctx.fetchImpl || null,
      ctx.signal || null,
    );
    if (ctx.signal?.aborted) return arc;
    if (ctx.chatState?.activeArc && ctx.chatState.activeArc !== arc) return arc;
    const spine = parseActSpineResponse(res.content, eventCandidates, arc);
    // 宽容补齐：少则用同位置底稿补，多则安全截断，绝不因节数偏差整幕失败。
    applyActSpine(arc, reconcileSpineDraft(spine, draftNodes, actNodeCount), isFinalAct);
    arc.debug = { ...(arc.debug || {}), lastRawPreview: res.content.slice(0, 4000), lastError: '' };
    arc.modelName = res.modelName || arc.modelName;
  } catch (err) {
    const spine = buildMechanicalActSpine({
      arc,
      eventCandidates,
      skeleton: { title: arc.skeletonName || arc.skeletonId, beats: arc.skeletonBeats || FALLBACK_BEATS },
      actNodeCount,
      isFinalAct,
      runtimeData,
      rng,
    });
    applyActSpine(arc, spine, isFinalAct);
    const reason = formatWriterError(err, resolveTimeoutMs(globalSettings));
    arc.debug = { ...(arc.debug || {}), lastError: reason };
    // 降级原因必须对用户可见（审稿室 / 微面板都会读它），但绝不覆盖已有的更早原因。
    arc.fallbackReason = arc.fallbackReason || reason;
  }
  arc.bgStatus = 'idle';
  return arc;
}

function nextStageName(arc) {
  const next = arc.nodes?.[(arc.currentNodeIndex || 0) + 1];
  if (next) return next.stage;
  return arc.isFinalAct ? '全链收束' : '下一幕新局势';
}

function suggestedMaxTurns(node) {
  const nums = String(node?.suggestedTurns || '1-2').match(/\d+/g);
  return nums && nums.length ? Number(nums[nums.length - 1]) : 2;
}

/**
 * System One 节拍裁判：三句判别句并行打分 + 非对称滞回（防早切误杀）。
 */
async function runDecisionJudge(arc, ctx, node, expectedTurn, globalSettings, task) {
  const nextStage = nextStageName(arc);
  const statements = [
    { id: 'STAY', text: `继续留在第 ${node.index} 节「${node.stage}」：推进里程碑「${node.exitCriteria || '出现可观测推进'}」尚未达成，当前局势还没演透，应保持本节继续推进。` },
    { id: 'ADVANCE', text: `进入下一节「${nextStage}」：最新剧情已经自然达成里程碑「${node.exitCriteria || '出现可观测推进'}」，或出现顺滑转向下一节的契机，应立刻切节。` },
    { id: 'WRAP', text: '自然结束故事链：玩家已经明显收场、睡去或彻底转向无关话题，本节与后续局势都不再需要注入。' },
  ];
  const unusedHooks = (arc.realHooks || []).filter((h) => h.enabled !== false && !h.used).slice(0, 3);
  const hookItems = unusedHooks.map((h) => ({ text: `可顺手回收的真实线头：${h.text}` }));

  const { text: cleanedContextText } = extractCleanedContext(ctx.host?.chat, 2, 1400);
  const state = [
    `【当前幕/节】: 第 ${arc.actIndex || 1} 幕 · 第 ${node.index}/${arc.nodes?.length || 1} 节 · ${node.stage}`,
    `【本节已演轮数】: ${expectedTurn}（未设硬上限）`,
    `【本节局势目标】: ${node.situationGoal || '推进当前局势'}`,
    `【过节判据 exitCriteria】: ${node.exitCriteria || '出现可观测的局势推进信号'}`,
    `【事件推力向量】: ${(node.eventVectors || []).map((v) => v.text).join(' ＋ ') || '无'}`,
    `【下一节拍位】: ${nextStage || '自然收束'}`,
    `【最近 2 轮真实对话】:\n${cleanedContextText || '（暂无）'}`,
  ].join('\n\n');

  const cfg = getDecisionConfig(globalSettings);
  const res = await scoreCandidates({
    items: [...statements, ...hookItems],
    state,
    instructions: '判断故事链节拍下一步动作（STAY / ADVANCE / WRAP 三选一）；并额外评估真实伏笔是否值得顺手回收。只按语义契合度打分。',
    globalSettings,
    host: ctx.host,
    timeoutMs: cfg.arcTimeoutMs,
    signal: task?.signal || null,
  });

  const stay = res.scores[0] || 0;
  const advance = res.scores[1] || 0;
  const wrap = res.scores[2] || 0;
  const range = (Math.max(stay, advance, wrap) - Math.min(stay, advance, wrap)) || 1;

  const hookScores = res.scores.slice(3);
  const bestHookScore = Math.max(stay, advance, wrap);
  let hookPick = -1;
  hookScores.forEach((score, idx) => {
    if (hookPick === -1 && score > bestHookScore && unusedHooks[idx] && !node.boundHookText) hookPick = idx;
  });

  const commit = commitAsyncArcResult(ctx.chatState, arc, task?.expectedRev ?? arc.revision, () => {
    const target = arc.nodes?.[arc.currentNodeIndex];
    if (!target || (target.turnsSpent || 0) !== expectedTurn) return 'STALE';
    let outcome = 'STAY';
    mutateArc(arc, (a) => {
      const n = a.nodes?.[a.currentNodeIndex];
      n.lastJudge = {
        decision: 'STAY',
        reason: `决策 S${stay.toFixed(2)}/A${advance.toFixed(2)}/W${wrap.toFixed(2)}`,
        turn: expectedTurn,
      };
      if (hookPick >= 0 && unusedHooks[hookPick] && !n.boundHookText) n.boundHookText = unusedHooks[hookPick].text;
      if (expectedTurn > 0 && wrap > stay + 0.35 * range && wrap > advance + 0.35 * range) {
        n.lastJudge.decision = 'WRAP';
        a.isFadingOut = true;
        outcome = 'WRAP';
      } else if (advance > stay + 0.15 * range) {
        n.lastJudge.decision = 'ADVANCE';
        outcome = 'ADVANCE';
      }
    });
    return outcome;
  }, task?.signal || null);

  if (commit.ok && commit.result === 'ADVANCE') await advanceArcNode(arc, ctx);
}

/**
 * 调用 3：基于 exitCriteria 的精准节拍裁判 + 增量伏笔捕捉。
 * nodeMaxTurns = 0 时不设单节硬上限，裁判 STAY 可一直留。
 */
export async function judgePacingAsync(arc, ctx = {}) {
  if (!arc || !['ai_judge', 'decision_judge'].includes(arc.pacingMode) || arc.isFadingOut) return arc;
  if (arc.paused) return arc;
  if (arc.bgStatus && arc.bgStatus !== 'idle') return arc;
  const node = arc.nodes?.[arc.currentNodeIndex];
  if (!node || node.status !== 'ready') return arc;

  const globalSettings = ctx.globalSettings || {};
  const expectedTurn = node.turnsSpent || 0;
  const nodeMaxTurns = Math.max(0, Number(globalSettings?.arcNodeMaxTurns) || 0);

  // 仅当用户在设置中显式填写了单节上限时才强切。
  if (nodeMaxTurns > 0 && expectedTurn >= nodeMaxTurns) {
    await advanceArcNode(arc, ctx);
    return arc;
  }

  const task = beginArcTask(arc, ARC_BG_STATUS.JUDGING, 'pacing_judge');
  arc.bgStatus = task.status;
  try {
    // System One 节拍裁判：三句自然语言判别打分 + 非对称滞回防抖。
    if (arc.pacingMode === 'decision_judge' && isDecisionAvailable(globalSettings)) {
      await runDecisionJudge(arc, ctx, node, expectedTurn, globalSettings, task);
      return arc;
    }

    if (!hasWriterApi(globalSettings, ctx.host)) {
      if (expectedTurn >= suggestedMaxTurns(node)) await advanceArcNode(arc, ctx);
      return arc;
    }

    const { text: cleanedContextText } = extractCleanedContext(ctx.host?.chat, 2, 1400);
    const userPrompt = buildJudgePrompt({ arc, node, nextStage: nextStageName(arc), cleanedContextText });
    const res = await callArchitectModel(
      { systemPrompt: STAGE_JUDGE_SYSTEM_PROMPT, userPrompt },
      globalSettings,
      ctx.host,
      ctx.fetchImpl || null,
      task.signal,
    );

    const fallback = expectedTurn >= suggestedMaxTurns(node) ? 'ADVANCE' : 'STAY';
    const judge = parsePacingJudgeResponse(res.content, fallback);
    const commit = commitAsyncArcResult(ctx.chatState, arc, task.expectedRev, () => {
      const target = arc.nodes?.[arc.currentNodeIndex];
      if (!target || (target.turnsSpent || 0) !== expectedTurn) return 'STALE';
      mutateArc(arc, (a) => {
        const n = a.nodes?.[a.currentNodeIndex];
        n.lastJudge = { decision: judge.decision, reason: judge.reason, turn: expectedTurn };
        if (judge.newHook) addRealHook(a, judge.newHook);
        a.debug = { ...(a.debug || {}), lastRawPreview: res.content.slice(0, 4000), lastError: '' };
        if (judge.decision === 'WRAP') a.isFadingOut = true;
      });
      return judge.decision;
    }, task.signal);

    if (commit.ok && commit.result === 'ADVANCE') await advanceArcNode(arc, ctx);
  } catch (err) {
    if (!task.signal.aborted) {
      arc.debug = { ...(arc.debug || {}), lastError: formatWriterError(err, resolveTimeoutMs(globalSettings)) };
    }
  } finally {
    task.finish();
  }
  return arc;
}

function computeIsFinalAct(arc) {
  const planned = Math.max(0, Number(arc?.plannedTurns) || 0);
  if (planned === 0) return false;
  return planned - (Number(arc.totalTurnsSpent) || 0) <= 8;
}

/**
 * 幕间滚动续编：归档前情 → 调用步骤 1 重新选库 → 调用步骤 2 生成新一幕 3~4 节脊梁。
 * 失败时静默降级为机械抽词，绝不阻塞聊天。
 */
export async function rollNextActWithAI(arc, ctx = {}) {
  if (!arc) return null;
  if (arc.bgStatus === 'rolling_act') return arc;
  const task = beginArcTask(arc, ARC_BG_STATUS.ROLLING_ACT, 'roll_next_act');
  // 原子提交：下一幕的四个字段先在局部草稿中计算，绝不提前就地改写 arc。
  const nextActIndex = (Number(arc.actIndex) || 1) + 1;
  const nextHistory = computeNextActHistory(arc);
  const nextActHistory = nextHistory.actHistory;
  const nextLastActSummary = nextHistory.lastActSummary;
  const nextUsedEventIds = computeArchivedEventIds(arc);
  const nextIsFinalAct = computeIsFinalAct(arc);
  // 只读草稿视图：仅用于 Prompt 与机械降级读取，任何写入都不会回落到真实 arc。
  const promptArc = {
    ...arc,
    actIndex: nextActIndex,
    actHistory: nextActHistory,
    lastActSummary: nextLastActSummary,
    usedEventIds: nextUsedEventIds,
    isFinalAct: nextIsFinalAct,
  };
  const arcSnapshot = snapshotArcFields(arc, ARC_ASYNC_MUTABLE_FIELDS.filter((f) => f !== 'bgStatus' && f !== 'bgStatusText'));
  arc.bgStatus = task.status;
  arc.bgStatusText = `正在续编第${nextActIndex}幕...`;
  arc.updatedAt = Date.now();

  const runtimeData = await resolveRuntimeData(ctx);
  const globalSettings = ctx.globalSettings || {};
  const probe = resolveProbe(ctx);
  const rng = ctx.rng || Math.random;
  const alreadyHappened = nextLastActSummary || arc.lastActSummary || '';
  const hasApi = arc.engineType === 'ai' && hasWriterApi(globalSettings, ctx.host);
  const actEngineMode = resolveArcEngineMode(globalSettings, ctx.host);
  // 纯净主题模式：下一幕同样绝不选库、绝不掺入模块词（方案 B 跨幕连续）。
  const isPureTheme = arc.arcMode === 'custom_pure';
  const domainContext = resolveDomainContext(globalSettings, ctx.chatState);
  const skeletonOptions = {
    allowSoloOnly: arc.arcMode === 'lexicon_blend' && domainContext.isPureSolo === true,
    intensityTier: arc.intensityTier || null,
    safePool: isPureTheme && (arc.arcDomains || []).length === 0,
  };
  const useDecision = isDecisionAvailable(globalSettings)
    && (actEngineMode === 'dual_core' || actEngineMode === 'decision_fast')
    && !isPureTheme;

  let decisionSetup = null;
  if (useDecision) {
    try {
      decisionSetup = await selectArcSetupWithDecision({
        chatState: ctx.chatState,
        globalSettings,
        runtimeData,
        probe,
        host: ctx.host,
        themePrompt: arc.themePrompt || '',
        actIndex: nextActIndex,
        actHistory: nextActHistory,
        avoidSkeletonId: arc.skeletonId || '',
        spiceMix: globalSettings.arcSpiceMix || 'light',
        signal: task.signal,
      });
    } catch (err) {
      reportError('storyArcEngine.rollNextAct.decisionSetup', err);
      decisionSetup = null;
    }
  }

  let init = null;
  try {
    if (hasApi && !decisionSetup && !isPureTheme) {
      init = await initArcWithAI({
        chatState: ctx.chatState,
        globalSettings,
        runtimeData,
        probe,
        host: ctx.host,
        themePrompt: arc.themePrompt || '',
        contextLayers: arc.contextLayers || DEFAULT_CONTEXT_LAYERS,
        preferredModuleIds: null,
        customSkeletonId: null,
        signal: task.signal,
        spiceMix: globalSettings.arcSpiceMix || 'light',
        fetchImpl: ctx.fetchImpl || null,
        rng,
        actIndex: nextActIndex,
        actHistory: nextActHistory,
        avoidSkeletonId: arc.skeletonId || '',
      });
    }
  } catch (err) {
    arc.debug = { ...(arc.debug || {}), lastError: formatWriterError(err, resolveTimeoutMs(globalSettings)) };
  }
  if (!init) {
    init = initArcMechanically({
      chatState: ctx.chatState,
      globalSettings,
      runtimeData,
      probe,
      customModuleIds: arc.arcMode === 'custom_guided' ? (arc.primaryModuleIds || null) : null,
      customSkeletonId: null,
      themePrompt: arc.themePrompt || '',
      contextLayers: arc.contextLayers || DEFAULT_CONTEXT_LAYERS,
      rng,
      error: null,
      pureTheme: isPureTheme,
      skeletonOptions,
    });
  }
  if (decisionSetup) {
    init.skeletonId = decisionSetup.skeletonId || init.skeletonId;
    init.primaryModuleIds = decisionSetup.primaryModuleIds || init.primaryModuleIds;
    init.spiceModuleId = decisionSetup.spiceModuleId || null;
    init.selectionReason = decisionSetup.selectionReason || init.selectionReason;
    if (actEngineMode === 'dual_core') init.engineType = 'ai';
  }

  const allSkeletons = runtimeData?.storyArcSkeletons?.skeletons || [];
  const skeleton = init.skeleton
    || allSkeletons.find((s) => s.id === init.skeletonId)
    || allSkeletons[0]
    || { id: '', title: '故事链', beats: FALLBACK_BEATS };

  arc.engineType = init.engineType === 'ai' ? 'ai' : arc.engineType;
  arc.skeletonId = skeleton.id || init.skeletonId || arc.skeletonId;
  arc.skeletonName = skeleton.title || arc.skeletonName;
  arc.skeletonBeats = skeleton.beats || FALLBACK_BEATS;
  arc.primaryModuleIds = init.primaryModuleIds || arc.primaryModuleIds;
  arc.spiceModuleId = init.spiceModuleId || null;
  arc.selectionReason = init.selectionReason || arc.selectionReason;
  arc.diagnosis = init.diagnosis || arc.diagnosis;
  arc.alreadyHappened = init.alreadyHappened || alreadyHappened;
  for (const text of init.hookTexts || []) addRealHook(arc, text);

  try {
    let decisionCandidates = null;
    const nextActNodeCount = resolveActNodeCount(arc.plannedTurns, arc.totalTurnsSpent, arc.beatCount ?? globalSettings?.arcBeatCount);
    if (decisionSetup) {
      try {
        decisionCandidates = await filterEventLeverageWithDecision({ arc: promptArc, runtimeData, probe, globalSettings, host: ctx.host, rng, signal: task.signal });
      } catch (err) {
        reportError('storyArcEngine.rollNextAct.eventLeverage', err);
        decisionCandidates = null;
      }
    }
    if (actEngineMode === 'decision_fast' && decisionSetup) {
      const skeletonForSpine = { title: arc.skeletonName || arc.skeletonId, beats: arc.skeletonBeats || FALLBACK_BEATS };
      const spine = buildMechanicalActSpine({
        arc: promptArc,
        eventCandidates: decisionCandidates || buildEventCandidates({
          arc: promptArc,
          runtimeData,
          probe,
          globalSettings,
          rng,
          moduleCount: promptArc.arcMode === 'custom_pure' ? 0 : Math.max(14, nextActNodeCount * 2),
          macroCount: promptArc.arcMode === 'custom_pure' ? Math.max(6, nextActNodeCount * 2) : 6,
          pure: promptArc.arcMode === 'custom_pure',
        }),
        skeleton: skeletonForSpine,
        actNodeCount: nextActNodeCount,
        isFinalAct: nextIsFinalAct,
        runtimeData,
        rng,
      });
      applyActSpine(arc, spine, nextIsFinalAct);
      arc.decisionFast = true;
    } else {
      await buildActSpineWithAI(arc, {
        ...ctx,
        runtimeData,
        globalSettings,
        probe,
        rng,
        alreadyHappened: arc.alreadyHappened,
        excludeIds: nextUsedEventIds,
        actIndexOverride: nextActIndex,
        isFinalActOverride: nextIsFinalAct,
        eventCandidatesOverride: decisionCandidates,
        wantHooks: actEngineMode === 'dual_core',
        signal: task.signal,
      });
    }
  } finally {
    const commit = commitAsyncArcResult(ctx.chatState, arc, task.expectedRev, () => mutateArc(arc, (a) => {
      a.actIndex = nextActIndex;
      a.actHistory = nextActHistory;
      a.lastActSummary = nextLastActSummary;
      a.usedEventIds = nextUsedEventIds;
      a.isFinalAct = nextIsFinalAct;
      // 纯净主题模式永远不靠骨架/模块补域，保证 escort 只抽通用减法。
      if (a.arcMode !== 'custom_pure') {
        a.arcDomains = [...new Set([...(a.arcDomains || []), ...(skeleton.domains || [])])].slice(0, 4);
      }
      // 新一幕重挂拐点暗牌：同一突变器，目标节按新幕节数重算，触发标记归零。
      if (globalSettings?.arcTwistEnabled !== false && a.twistModifier) {
        const target = resolveTwistStageIndex(a.nodes?.length || 0);
        a.twist = target === null ? null : {
          id: a.twistModifier.id,
          title: a.twistModifier.name,
          cue: a.twistModifier.directive,
          targetStageIndex: target,
          triggered: false,
        };
      } else {
        a.twist = null;
      }
    }), task.signal);
    if (!commit.ok && Math.max(1, Number(arc.revision) || 1) === task.expectedRev) restoreArcFields(arc, arcSnapshot);
    if (task.finish()) arc.updatedAt = Date.now();
  }
  return arc;
}

/**
 * 推进到下一节；本幕最后一节完成时自动滚入下一幕（终幕则圆满归档）。
 */
export async function advanceArcNode(arc, ctx = {}) {
  if (!arc) return null;
  if (arc.bgStatus === 'rolling_act') return arc;
  let advanced = false;
  mutateArc(arc, (a) => {
    const node = a.nodes?.[a.currentNodeIndex];
    if (node && node.status !== 'done') {
      node.status = 'done';
      markBoundHookUsed(a, node);
    }
    if ((a.currentNodeIndex || 0) + 1 < (a.nodes?.length || 0)) {
      a.currentNodeIndex = (a.currentNodeIndex || 0) + 1;
      advanced = true;
    }
  });
  if (advanced) {
    arc.bgStatus = ARC_BG_STATUS.IDLE;
    return arc;
  }

  const planned = Math.max(0, Number(arc.plannedTurns) || 0);
  // ∞ 季播连载：一幕演完永不解链，解锁收束后休整、再自动开下一幕（防死锁）。
  if (arc.serialMode) {
    arc.isFadingOut = false;
    arc.completed = false;
  } else if (arc.isFadingOut || arc.isFinalAct || (planned > 0 && (arc.totalTurnsSpent || 0) >= planned)) {
    markArcCompleted(arc);
    return arc;
  }

  // 幕间休整：一幕自然收束后留出呼吸轮数，归零前不自动起新幕（手动换幕可跳过）。
  const intermission = Math.max(0, Number(ctx.globalSettings?.arcIntermissionTurns) || 0);
  const cooldown = Math.max(0, Number(ctx.chatState?.arcCooldownRemaining) || 0);
  if (!ctx.forceNewAct && intermission > 0) {
    if (cooldown > 0) {
      arc.bgStatus = 'idle';
      arc.bgStatusText = `幕间休整中（还剩 ${cooldown} 轮）`;
      return arc;
    }
    if (ctx.chatState) {
      ctx.chatState.arcCooldownRemaining = intermission;
      arc.bgStatus = 'idle';
      arc.bgStatusText = `幕间休整中（还剩 ${intermission} 轮）`;
      return arc;
    }
  }

  await rollNextActWithAI(arc, ctx);
  arc.bgStatus = 'idle';
  arc.bgStatusText = '';
  return arc;
}

/**
 * 手动“提前滚入下一幕”：跳过本幕剩余节点，直接归档并滚动。
 */
export async function forceNextAct(arc, ctx = {}) {
  if (!arc) return null;
  // 手动换幕直接跳过幕间休整。
  if (ctx.chatState) ctx.chatState.arcCooldownRemaining = 0;
  for (let i = arc.currentNodeIndex || 0; i < (arc.nodes?.length || 0); i += 1) {
    const node = arc.nodes[i];
    if (!node) continue;
    node.status = 'done';
    markBoundHookUsed(arc, node);
  }
  if (arc.isFinalAct || arc.isFadingOut) {
    markArcCompleted(arc);
    return arc;
  }
  await rollNextActWithAI(arc, ctx);
  arc.bgStatus = 'idle';
  return arc;
}

export async function manualAdvanceArc(chatState, ctx = {}) {
  if (!chatState?.activeArc) return null;
  return advanceArcNode(chatState.activeArc, { ...ctx, chatState });
}

/**
 * 重构本幕：保留 actIndex / 累计轮数，重新采样事件杠杆并生成新的 3~4 节脊梁。
 */
export async function reweaveCurrentAct(arc, ctx = {}) {
  if (!arc) return null;
  // 手动换幕直接跳过幕间休整。
  if (ctx.chatState) ctx.chatState.arcCooldownRemaining = 0;
  const task = beginArcTask(arc, ARC_BG_STATUS.ROLLING_ACT, 'reweave_act');
  const arcSnapshot = snapshotArcFields(arc, ARC_ASYNC_MUTABLE_FIELDS);
  const currentIds = [];
  for (const node of arc.nodes || []) {
    for (const vec of node.eventVectors || []) {
      if (vec?.id) currentIds.push(vec.id);
    }
  }
  arc.usedEventIds = Array.from(new Set([...(arc.usedEventIds || []), ...currentIds])).slice(-400);
  arc.bgStatus = task.status;
  arc.bgStatusText = '正在重构本幕...';
  try {
    await buildActSpineWithAI(arc, {
      ...ctx,
      alreadyHappened: ctx.alreadyHappened || arc.alreadyHappened || '',
      excludeIds: [...(arc.usedEventIds || []), ...currentIds],
      signal: task.signal,
    });
  } finally {
    const commit = commitAsyncArcResult(ctx.chatState, arc, task.expectedRev, () => mutateArc(arc, () => {}), task.signal);
    if (!commit.ok && Math.max(1, Number(arc.revision) || 1) === task.expectedRev) restoreArcFields(arc, arcSnapshot);
    if (task.finish()) arc.updatedAt = Date.now();
  }
  return arc;
}

export async function reweaveRemainingArc(chatState, ctx = {}) {
  return reweaveCurrentAct(chatState?.activeArc, { ...ctx, chatState });
}

export function advanceNodeNow(chatState) {
  const arc = chatState?.activeArc;
  if (!arc) return { advanced: false, ended: false };
  const node = arc.nodes?.[arc.currentNodeIndex];
  if (node) node.status = 'done';
  if ((arc.currentNodeIndex || 0) + 1 < (arc.nodes?.length || 0)) {
    arc.currentNodeIndex = (arc.currentNodeIndex || 0) + 1;
    return { advanced: true, ended: false };
  }
  markArcCompleted(arc);
  return { advanced: false, ended: true };
}

export function resolveArcEngineMode(globalSettings, host) {
  const requested = globalSettings?.arcEngineMode || 'dual_core';
  const hasDecision = isDecisionAvailable(globalSettings);
  const hasLlm = hasWriterApi(globalSettings, host);
  if (requested === 'mechanical') return 'mechanical';
  if (requested === 'decision_fast') return hasDecision ? 'decision_fast' : (hasLlm ? 'llm_only' : 'mechanical');
  if (requested === 'llm_only') return hasLlm ? 'llm_only' : (hasDecision ? 'decision_fast' : 'mechanical');
  if (hasDecision && hasLlm) return 'dual_core';
  if (hasDecision) return 'decision_fast';
  if (hasLlm) return 'llm_only';
  return 'mechanical';
}

async function selectArcSetupWithDecision({
  chatState, globalSettings, runtimeData, probe, host,
  themePrompt, actIndex = 1, actHistory = [], avoidSkeletonId = '', spiceMix = 'light',
}) {
  const skeletonCatalog = buildSkeletonCatalog(runtimeData, probe, globalSettings);
  const moduleCatalog = buildModuleCatalog(runtimeData, probe, globalSettings);
  if (skeletonCatalog.length === 0 && moduleCatalog.length === 0) return null;

  const contextLayers = globalSettings?.arcContextTurns ?? DEFAULT_CONTEXT_LAYERS;
  const { text: cleanedContextText } = extractCleanedContext(host?.chat, contextLayers);
  const themeLine = `【用户核心主题（最高优先级）】: ${themePrompt || '延续当前剧情氛围，自由立意'}`;
  const state = [
    themeLine,
    `【当前幕数】: 第 ${actIndex} 幕`,
    (actHistory || []).length ? `【前情幕纲（最近 6 幕）】:\n${actHistory.map((x) => `- ${x}`).join('\n')}` : '',
    avoidSkeletonId ? `【上一幕已用骨架】: ${avoidSkeletonId}（本幕必须评 0 分）` : '',
    `【最近真实剧情上下文】:\n${cleanedContextText || '（新开局，暂无历史对话）'}`,
    `【角色锚点】:\n${readCharacterAnchors(host).map((c) => `- ${c.name}: ${c.summary || '参考最近对话'}`).join('\n') || '（从最近对话识别）'}`,
    themeLine,
  ].filter(Boolean).join('\n\n');

  const skeletonItems = skeletonCatalog.map((sk) => ({
    text: `骨架 ${sk.id}｜${sk.title}：${(sk.beats || []).join(' → ')}`,
    kind: 'skeleton',
    id: sk.id,
  }));
  const moduleItems = moduleCatalog.map((m) => ({
    text: `模块 ${m.id}｜${m.name}（${m.familyName || m.family || ''}）`,
    kind: 'module',
    id: m.id,
    family: m.family || '',
  }));
  const noiseText = '与用户主题、当前场景和在场人物完全无关的生硬拼贴，纯粹凑数。';
  const items = [...skeletonItems, ...moduleItems, { text: noiseText, kind: 'noise', id: '__noise__' }];

  const cfg = getDecisionConfig(globalSettings);
  const res = await scoreCandidates({
    items,
    state,
    instructions: DECISION_ARC_SETUP_INSTRUCTIONS,
    globalSettings,
    host,
    timeoutMs: cfg.arcTimeoutMs,
  });

  const scored = items.map((item, idx) => ({ ...item, score: Number(res.scores[idx]) || 0 }));
  const noiseScore = scored.find((x) => x.kind === 'noise')?.score ?? 0;
  const skeletonScored = scored.filter((x) => x.kind === 'skeleton').sort((a, b) => b.score - a.score);
  const moduleScored = scored.filter((x) => x.kind === 'module').sort((a, b) => b.score - a.score);
  const skeletonPick = skeletonScored[0];
  if (!skeletonPick) return null;

  const primary = moduleScored.filter((m) => m.score > noiseScore).slice(0, 3);
  const primaryIds = (primary.length > 0 ? primary : moduleScored.slice(0, 3)).map((m) => m.id);

  let spiceModuleId = null;
  if (spiceMix !== 'off') {
    const families = new Set(primary.map((m) => m.family).filter(Boolean));
    const spicePick = moduleScored.find((m) => !primaryIds.includes(m.id) && m.score > noiseScore && (!m.family || !families.has(m.family)));
    spiceModuleId = spicePick?.id || null;
  }

  return {
    skeletonId: skeletonPick.id,
    primaryModuleIds: primaryIds,
    spiceModuleId,
    selectionReason: `🧠 决策精选：骨架 ${skeletonPick.id}(${skeletonPick.score.toFixed(2)})｜模块 ${primaryIds.join(',')}${spiceModuleId ? `｜调剂 ${spiceModuleId}` : ''}`,
    durationMs: res.durationMs,
    protocolUsed: res.protocolUsed,
    scores: scored.map((x) => ({ id: x.id, kind: x.kind, score: x.score })),
  };
}

async function filterEventLeverageWithDecision({ arc, runtimeData, probe, globalSettings, host, rng }) {
  const used = collectActVectorIds(arc);
  const moduleIds = [...(arc.primaryModuleIds || []), arc.spiceModuleId].filter(Boolean);
  const modById = new Map((runtimeData?.storyArcVectors?.modules || []).map((m) => [m.id, m]));

  const modulePool = [];
  for (const id of moduleIds) {
    const mod = modById.get(id);
    for (const vec of mod?.vectors || []) {
      if (!vec?.id || used.has(vec.id)) continue;
      if (!checkItemEligibility(vec, probe, globalSettings)) continue;
      modulePool.push({ id: vec.id, moduleId: mod.id, text: vec.text });
    }
  }
  const macroPool = [];
  for (const dim of runtimeData?.storyArcVectors?.dimensions || []) {
    if (!MACRO_DIM_IDS.has(dim.id)) continue;
    for (const vec of dim.vectors || []) {
      if (!vec?.id || used.has(vec.id)) continue;
      if (!checkItemEligibility(vec, probe, globalSettings)) continue;
      macroPool.push({ id: vec.id, moduleId: dim.id, text: vec.text });
    }
  }

  const sampled = [
    ...sampleUnique(modulePool, 120, rng),
    ...sampleUnique(macroPool, 40, rng),
  ];
  if (sampled.length === 0) return null;

  const { text: cleanedContextText } = extractCleanedContext(host?.chat, 6, 1600);
  const state = [
    `【核心主题】: ${arc.themePrompt || '延续当前剧情'}`,
    `【场记诊断】: 场景 ${arc.diagnosis?.currentScene || '承接当前'}｜氛围 ${arc.diagnosis?.atmosphere || '自然'}｜关系 ${arc.diagnosis?.relationship || '如常'}`,
    `【本幕大纲】: ${arc.actPremise || arc.actTitle || '推动局势位移'}`,
    `【已发生、禁止重演】: ${arc.alreadyHappened || '承接最新剧情'}`,
    `【最近真实对话】:\n${cleanedContextText || '（暂无）'}`,
  ].join('\n\n');

  const cfg = getDecisionConfig(globalSettings);
  const res = await scoreCandidates({
    items: sampled.map((v) => ({ text: v.text })),
    state,
    instructions: DECISION_LEVERAGE_INSTRUCTIONS,
    globalSettings,
    host,
    timeoutMs: cfg.arcTimeoutMs,
  });

  return sampled
    .map((v, idx) => ({ ...v, score: Number(res.scores[idx]) || 0 }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 20);
}

export async function createStoryArc({
  chatState, globalSettings, runtimeData, probe: probeInput, host,
  totalTurns = 5, userPitch = '', customModuleIds = null, customSkeletonId = null,
  contextTurns = null, spiceMix = null, pacingMode = null, beatCount = null,
  onProgress = null, fetchImpl = null, rng = Math.random,
  intensityPreference = null, twistEnabled = null, serialMode = null,
}) {
  const probe = probeInput || {
    turnCount: 0, isGroup: false, npcCount: null, affinityTier: null,
    lastUserIndex: -1, lastUserText: '', lastUserHash: '',
  };
  const startTime = Date.now();
  const themePrompt = String(userPitch || '').trim();
  const contextLayers = contextTurns ?? globalSettings?.arcContextTurns ?? DEFAULT_CONTEXT_LAYERS;
  const effectiveSpiceMix = spiceMix ?? globalSettings?.arcSpiceMix ?? 'light';
  const plannedTurns = Math.max(0, Math.floor(Number(totalTurns) || 0));
  const effectiveBeatCount = beatCount ?? globalSettings?.arcBeatCount ?? 'auto';
  const actNodeCount = resolveActNodeCount(plannedTurns, 0, effectiveBeatCount);
  const hasApi = hasWriterApi(globalSettings, host);
  const arcEngineMode = resolveArcEngineMode(globalSettings, host);
  // ---- 三态起幕（方案 B）：纯净主题模式全幕零模块词，绝不进入任何选库分支。 ----
  const launchMode = resolveArcLaunchMode({ userPitch: themePrompt, customModuleIds });
  const isPureTheme = launchMode === 'custom_pure';
  const domainContext = { ...resolveDomainContext(globalSettings, chatState), dailyEnabled: chatState?.dailyEnabled !== false };
  const manualIntensity = intensityPreference ?? globalSettings?.arcIntensityPreference ?? 'auto';
  const intensityDecision = resolveArcIntensityPreference(manualIntensity, globalSettings, domainContext);
  const allowSoloOnly = launchMode === 'lexicon_blend' && domainContext.isPureSolo === true;
  const skeletonOptions = {
    allowSoloOnly,
    intensityTier: intensityDecision.intensity === 'auto' ? null : intensityDecision.intensity,
    safePool: isPureTheme && intensityDecision.intensity === 'auto',
  };
  const twistOn = twistEnabled === null || twistEnabled === undefined
    ? globalSettings?.arcTwistEnabled !== false
    : twistEnabled === true;
  const useDecision = (arcEngineMode === 'dual_core' || arcEngineMode === 'decision_fast') && !isPureTheme;

  let decisionSetup = null;
  if (useDecision) {
    onProgress?.({ stage: 1, label: '🧠 1/3 决策模型精选骨架与主模块' });
    try {
      decisionSetup = await selectArcSetupWithDecision({
        chatState,
        globalSettings,
        runtimeData,
        probe,
        host,
        themePrompt,
        actIndex: 1,
        actHistory: [],
        avoidSkeletonId: '',
        spiceMix: effectiveSpiceMix,
      });
    } catch (err) {
      reportError('storyArcEngine.createStoryArc.decisionSetup', err);
      decisionSetup = null;
    }
  }

  let init = null;
  if (decisionSetup) {
    init = initArcMechanically({
      chatState, globalSettings, runtimeData, probe,
      customModuleIds, customSkeletonId, themePrompt, contextLayers, rng,
      error: null,
      skeletonOptions,
    });
    init.skeletonId = decisionSetup.skeletonId || init.skeletonId;
    init.primaryModuleIds = decisionSetup.primaryModuleIds || init.primaryModuleIds;
    init.spiceModuleId = decisionSetup.spiceModuleId || null;
    init.selectionReason = decisionSetup.selectionReason || init.selectionReason;
    init.engineType = arcEngineMode === 'dual_core' ? 'ai' : 'mechanical';
    init.modelName = arcEngineMode === 'dual_core' ? '双核旗舰（决策+LLM）' : '🧠 纯决策极速链';
  } else if (hasApi && !isPureTheme) {
    onProgress?.({ stage: 1, label: '1/3 场记诊断与真实伏笔雷达' });
    try {
      init = await initArcWithAI({
        chatState,
        globalSettings,
        runtimeData,
        probe,
        host,
        themePrompt,
        contextLayers,
        preferredModuleIds: customModuleIds,
        customSkeletonId,
        spiceMix: effectiveSpiceMix,
        fetchImpl,
        rng,
        actIndex: 1,
        actHistory: [],
        avoidSkeletonId: '',
      });
    } catch (err) {
      init = initArcMechanically({
        chatState, globalSettings, runtimeData, probe,
        customModuleIds, customSkeletonId, themePrompt, contextLayers, rng, error: err,
        pureTheme: isPureTheme,
        skeletonOptions,
      });
    }
  } else {
    init = initArcMechanically({
      chatState, globalSettings, runtimeData, probe,
      customModuleIds, customSkeletonId, themePrompt, contextLayers, rng,
      // 纯净主题模式不选库，但编剧通道仍可能用于脊梁润色：只有真的没有通道时才记为降级原因。
      error: hasApi
        ? null
        : (globalSettings?.writerApi?.mode === 'mechanical' ? { code: 'MECHANICAL_ONLY', message: 'mechanical_only' } : { code: 'NO_API', message: 'no_api' }),
      pureTheme: isPureTheme,
      skeletonOptions,
    });
  }
  // 纯净主题模式只是不选模块：有编剧通道时，本节脊梁仍由 AI 润色（无损复用新的机械底盘）。
  if (isPureTheme && hasApi) {
    init.engineType = 'ai';
    init.modelName = 'AI 总编剧（纯净主题）';
  }

  const allSkeletons = runtimeData?.storyArcSkeletons?.skeletons || [];
  const skeleton = init.skeleton
    || allSkeletons.find((s) => s.id === init.skeletonId)
    || allSkeletons[0]
    || { id: '', title: '故事链', beats: FALLBACK_BEATS };
  // 本幕语义域 = 骨架域 ∪ 选中模块域；纯净主题 + 自动烈度时留空，只走通用护航。
  const arcModuleDomains = [...new Set((init.primaryModuleIds || [])
    .flatMap((id) => (runtimeData?.storyArcVectors?.modules || []).find((m) => m.id === id)?.domains || []))];
  const skeletonDomains = Array.isArray(skeleton.domains) ? skeleton.domains : [];
  const resolvedArcDomains = (isPureTheme && intensityDecision.intensity === 'auto')
    ? []
    : [...new Set([...skeletonDomains, ...arcModuleDomains])].slice(0, 4);

  const arc = {
    arcId: `arc_${Date.now().toString(36)}`,
    engineType: init.engineType,
    modelName: init.modelName || (init.engineType === 'ai' ? 'AI总编剧' : '本地机械组装'),
    arcTitle: buildArcTitle(themePrompt, skeleton),
    themePrompt,
    skeletonId: skeleton.id || init.skeletonId || '',
    skeletonName: skeleton.title || '',
    skeletonBeats: skeleton.beats || FALLBACK_BEATS,
    primaryModuleIds: init.primaryModuleIds || [],
    mainModule: init.mainModule || (init.primaryModuleIds || [])[0] || '',
    spiceModuleId: init.spiceModuleId || null,
    spiceModule: init.spiceModuleId || null,
    selectionReason: init.selectionReason || '',
    pacingMode: pacingMode || (init.engineType === 'ai' ? 'ai_judge' : 'fixed_turns'),
    contextLayers,
    diagnosis: init.diagnosis,
    alreadyHappened: init.alreadyHappened || '',
    realHooks: buildHooksFromTexts(init.hookTexts),
    plannedTurns,
    totalTurns: plannedTurns,
    // 节点数是本链的稳定配置：续幕 / 重构 / 审稿室都读同一份，绝不中途漂移。
    beatCount: effectiveBeatCount,
    totalTurnsSpent: 0,
    actIndex: 1,
    actHistory: [],
    actTitle: '',
    actPremise: '',
    usedEventIds: [],
    // ---- v7：三态起幕 / 主轴 / 烈度 / 暗牌 / 12 维周期 / 微词轮换 ----
    arcMode: launchMode,
    arcGravity: '',
    intensityTier: skeleton.intensity || (intensityDecision.intensity === 'auto' ? 'tension' : intensityDecision.intensity),
    arcDomains: resolvedArcDomains,
    serialMode: serialMode === true || ((serialMode === null || serialMode === undefined) && plannedTurns === 0),
    twist: null,
    recentVectorIds: [],
    usedVectorCycle: [],
    usedWordIds: [],
    isFinalAct: plannedTurns > 0 && plannedTurns <= 8,
    currentNodeIndex: 0,
    totalStages: 0,
    nodes: [],
    bgStatus: 'idle',
    bgStatusText: '',
    paused: false,
    engineMode: arcEngineMode,
    decisionFast: arcEngineMode === 'decision_fast',
    decisionMeta: decisionSetup
      ? {
        durationMs: decisionSetup.durationMs,
        protocolUsed: decisionSetup.protocolUsed,
        reason: decisionSetup.selectionReason,
      }
      : null,
    isFadingOut: false,
    completed: false,
    debug: {
      lastRawPreview: init.rawPreview || '',
      lastError: init.debugError || '',
    },
    fallbackReason: init.debugError || '',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  // 长线主轴：主题原话优先，留空则从主模块抽 1 条并记入已用。
  const gravity = resolveArcGravity({
    themePrompt,
    mainModule: arc.mainModule,
    runtimeData,
    usedIds: new Set(arc.usedEventIds || []),
    rng,
  });
  arc.arcGravity = gravity.gravity;
  if (gravity.vectorId) arc.usedWordIds = [gravity.vectorId];

  // 骨架突变器：起幕定骨后按概率挂载 1 条，只改写受影响节拍的局势目标，不增加轮次。
  arc.twistModifier = pickTwistModifier(runtimeData, rng, 0.45, skeletonOptions);

  const ctx = { chatState, globalSettings, runtimeData, probe, host, fetchImpl, rng };

  let decisionCandidates = null;
  if (useDecision && decisionSetup) {
    try {
      onProgress?.({ stage: 2, label: '🧠 2/3 决策模型精准筛事件杠杆' });
      decisionCandidates = await filterEventLeverageWithDecision({ arc, runtimeData, probe, globalSettings, host, rng });
    } catch (err) {
      reportError('storyArcEngine.createStoryArc.eventLeverage', err);
      decisionCandidates = null;
    }
  }

  if (arcEngineMode === 'decision_fast') {
    onProgress?.({ stage: 3, label: '🧠 3/3 纯决策极速编排（零 LLM 等待）' });
    const spine = buildMechanicalActSpine({
      arc,
      eventCandidates: decisionCandidates || buildEventCandidates({
        arc,
        runtimeData,
        probe,
        globalSettings,
        rng,
        moduleCount: arc.arcMode === 'custom_pure' ? 0 : Math.max(14, actNodeCount * 2),
        macroCount: arc.arcMode === 'custom_pure' ? Math.max(6, actNodeCount * 2) : 6,
        pure: arc.arcMode === 'custom_pure',
      }),
      skeleton,
      actNodeCount,
      isFinalAct: arc.isFinalAct,
      runtimeData,
      rng,
    });
    applyActSpine(arc, spine, arc.isFinalAct);
  } else {
    if (arc.engineType === 'ai') {
      onProgress?.({ stage: 2, label: '2/3 规划第 1 幕宏观局势脊梁' });
    }
    await buildActSpineWithAI(arc, {
      ...ctx,
      alreadyHappened: arc.alreadyHappened,
      excludeIds: null,
      eventCandidatesOverride: decisionCandidates,
      wantHooks: arcEngineMode === 'dual_core',
    });
  }

  if (!arc.nodes.some((node) => node.status === 'ready')) {
    onProgress?.({ stage: 3, label: '3/3 机械兜底生成局势脊梁' });
    const candidates = decisionCandidates || buildEventCandidates({
      arc,
      runtimeData,
      probe,
      globalSettings,
      rng,
      moduleCount: arc.arcMode === 'custom_pure' ? 0 : Math.max(14, actNodeCount * 2),
      macroCount: arc.arcMode === 'custom_pure' ? Math.max(6, actNodeCount * 2) : 6,
      pure: arc.arcMode === 'custom_pure',
    });
    const spine = buildMechanicalActSpine({
      arc,
      eventCandidates: candidates,
      skeleton,
      actNodeCount,
      isFinalAct: arc.isFinalAct,
      runtimeData,
      rng,
    });
    applyActSpine(arc, spine, arc.isFinalAct);
  }

  // 拐点暗牌：开启时只在目标节的落子轮揭晓一次，绝不预先烘进节点目标（防剧透）；
  // 关闭时沿用旧行为，把突变器直接挂到对应拍位的局势目标上。
  if (twistOn && arc.twistModifier) {
    const target = resolveTwistStageIndex(arc.nodes.length);
    if (target !== null) {
      arc.twist = {
        id: arc.twistModifier.id,
        title: arc.twistModifier.name,
        cue: arc.twistModifier.directive,
        targetStageIndex: target,
        triggered: false,
      };
    }
  }
  if (!arc.twist) attachTwistToNodes(arc, arc.twistModifier);
  arc.updatedAt = Date.now();
  arc.durationMs = Date.now() - startTime;
  return arc;
}

export async function regenerateArcWithFreshVectors(arc, ctx = {}) {
  if (!arc) return null;
  return createStoryArc({
    ...ctx,
    totalTurns: Number(arc.plannedTurns) || 0,
    userPitch: arc.themePrompt || '',
    customModuleIds: arc.arcMode === 'custom_guided' && (arc.primaryModuleIds || []).length ? arc.primaryModuleIds : null,
    customSkeletonId: null,
    contextTurns: arc.contextLayers || null,
    pacingMode: arc.pacingMode || null,
    beatCount: arc.beatCount ?? null,
    intensityPreference: arc.intensityTier || null,
    serialMode: arc.serialMode === true,
  });
}

/**
 * 兼容旧调用：把“扩幕”解释为直接滚入下一幕。
 */
export async function expandNextAct(arc, ctx = {}) {
  return rollNextActWithAI(arc, ctx);
}
