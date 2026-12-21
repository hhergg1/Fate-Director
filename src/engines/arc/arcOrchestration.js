/**
 * 四轨总控编排纯函数层：故事链 × 日常七板块 × 双轨骰子。
 *
 * 三档分流阀：
 *   escort（🛡️ 护航 1/7） 仅 negativeConstraints
 *   blend （🎛️ 混音 3/7）  contrast + foreshadowing + negativeConstraints
 *   open  （⚡ 全开 7/7）  七板块全部放行
 *
 * 所有函数零 IO、零副作用，且不改变骰子算法 / 概率配置。
 */
import { resolveArcSubState } from './arcWeave.js';

export const DAILY_VALVE_MODES = Object.freeze(['escort', 'blend', 'open']);

export const VALVE_LABELS = Object.freeze({
  escort: '🛡️ 护航 1/7',
  blend: '🎛️ 混音 3/7',
  open: '⚡ 全开 7/7',
});

export const VALVE_ALLOWED_TRACKS = Object.freeze({
  escort: Object.freeze(['negativeConstraints']),
  blend: Object.freeze(['contrast', 'foreshadowing', 'negativeConstraints']),
  open: null,
});

/** 整套日常七板块的玩法键（顺序与 DAILY_TRACKS 保持一致）。 */
export const ALL_DAILY_TRACKS = Object.freeze([
  'cards', 'slots', 'furnace', 'contrast', 'foreshadowing', 'vectors', 'negativeConstraints',
]);

/**
 * v6.0 三类「温和锚定」日常模块：事件骰 / 总令并发时绝不强塞物理事故或凭空召人。
 * 保留词库真实 id，同时兼容任务书中的旧别名。
 */
export const SPECIAL_DAILY_MODULE_IDS = Object.freeze([
  'banter_turn',
  'solo_ambient', 'solo_quiet',
  'slice_vibe', 'silent_healing',
]);

export function isGentleDailyModule(moduleId) {
  return SPECIAL_DAILY_MODULE_IDS.includes(String(moduleId || ''));
}

export function isCardValveState(activeArc) {
  const state = resolveArcSubState(activeArc);
  return state === 'plant' || state === 'pivot' || state === 'finale_plant'
    || state === 'play_weave' || state === 'finale_afterglow_card';
}

/**
 * 当前轮次的三档分流阀。
 * - 无故事链 / 暂停 / 总开关关 / `arcDailyValveMode === 'unrestricted'` → open
 * - 玩家手动挂起日常卡 → 最高优先豁免，绝不拦截（open）
 * - smart：plant / pivot / finale_plant → escort；play_weave / finale_afterglow_card → blend；
 *          play_rest / finale_afterglow → open
 *
 * @returns {'escort'|'blend'|'open'}
 */
export function resolveDailyValveMode(activeArc, globalSettings = {}, options = {}) {
  if (!activeArc || activeArc.paused === true) return 'open';
  if (globalSettings?.enabled === false) return 'open';
  if (globalSettings?.arcDailyValveMode === 'unrestricted') return 'open';
  if (options?.armedDailyCue) return 'open';
  const state = resolveArcSubState(activeArc);
  if (state === 'plant' || state === 'pivot' || state === 'finale_plant') return 'escort';
  if (state === 'play_weave' || state === 'finale_afterglow_card') return 'blend';
  return 'open';
}

export function resolveValveAllowedTracks(valveMode) {
  const list = VALVE_ALLOWED_TRACKS[valveMode] || null;
  return list ? [...list] : null;
}

export function isDailyTrackAllowed(valveMode, trackKey) {
  const list = VALVE_ALLOWED_TRACKS[valveMode] || null;
  return list === null || list.includes(trackKey);
}

/**
 * 护航态减法候选域：union(故事链域, 日常域, ['*'])。
 * 不再读取已移除的 v7 arcMode / custom_pure 特例。
 */
export function resolveEscortNegativeDomains(activeArc, dailyDomains = []) {
  const arcDomains = Array.isArray(activeArc?.arcDomains) ? activeArc.arcDomains : [];
  return [...new Set(['*', ...arcDomains, ...(Array.isArray(dailyDomains) ? dailyDomains : [])])];
}

/**
 * v7 兼容别名：只回答「是否护航」；新代码请直接使用 resolveDailyValveMode。
 */
export function shouldYieldDailyToArc({ activeArc = null, globalSettings = {}, armedDailyCue = null } = {}) {
  const valveMode = resolveDailyValveMode(activeArc, globalSettings, { armedDailyCue });
  const subState = activeArc ? resolveArcSubState(activeArc) : null;
  return {
    yield: valveMode === 'escort',
    reason: valveMode === 'escort' ? (subState || 'plant') : (armedDailyCue ? 'armed_daily_cue' : valveMode),
    subState,
    valveMode,
  };
}

/**
 * 事件骰四态动态锚定。
 *
 * - 两边都没有核心产出 → ambient
 * - 故事链活跃且日常无核心（含护航） → arc
 * - 末节无限余韵无牌 + 日常有核心 → daily（即使故事链还输出压舱石）
 * - 无故事链 + 日常核心 → daily
 * - 其余故事链 + 日常核心 → both
 *
 * @returns {'both'|'arc'|'daily'|'ambient'}
 */
export function resolveEventDieTarget({
  hasArcOutput = false,
  hasDailyCore = false,
  escort = false,
  valveMode = null,
  subState = null,
  armedDailyCue = null,
} = {}) {
  if (!hasArcOutput && !hasDailyCore) return 'ambient';
  if (!hasArcOutput) return 'daily';
  if (!hasDailyCore) return 'arc';
  if (subState === 'finale_afterglow' && !armedDailyCue) return 'daily';
  if (escort || valveMode === 'escort') return 'arc';
  return 'both';
}

/**
 * 兼容 v7 名称：给成绩单 / 测试用的四态短标签。
 */
export const EVENT_TARGET_LABELS = Object.freeze({
  both: '同步联动：故事链 + 日常火花',
  arc: '专注故事链节拍',
  daily: '专注日常火花',
  ambient: '外部局势',
});
