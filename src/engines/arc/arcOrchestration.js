/**
 * 故事链 × 日常 × 命运骰的四轨编排纯函数层。
 *
 * 只回答三个问题，全部零 IO、零副作用、可注入上下文：
 *   ① 自动烈度该不该向日常模块软对齐？（resolveArcIntensityPreference）
 *   ② 这一轮日常要不要给故事链让路、让路时减法候选域是什么？
 *      （shouldYieldDailyToArc / resolveEscortNegativeDomains）
 *   ③ 本轮事件骰该锚定谁？（resolveEventDieTarget）
 */
import { MODULE_ORDER } from '../../constants.js';
import { resolveArcTurnState } from './arcRhythm.js';

/** 故事链三档烈度（与词库元数据、UI 分段控制器同一套枚举）。 */
export const ARC_INTENSITIES = Object.freeze(['light', 'tension', 'intense']);

/**
 * v6.0 三类「温和锚定」日常模块：事件骰并发时必须收敛口径，绝不强塞物理事故或凭空召人。
 * 任务书用的是旧名（solo_quiet / silent_healing），词库里真实 id 是 solo_ambient / slice_vibe，
 * 两套名字都认，避免词库改名即失效。
 */
export const SPECIAL_DAILY_MODULE_IDS = Object.freeze([
  'banter_turn',
  'solo_ambient', 'solo_quiet',
  'slice_vibe', 'silent_healing',
]);

export function isGentleDailyModule(moduleId) {
  return SPECIAL_DAILY_MODULE_IDS.includes(String(moduleId || ''));
}

/** 最轻的一档：生活质感 / 空气感 / 纯对话 / 独处留白等「日常类」模块。 */
const LIGHT_DAILY_MODULE_IDS = new Set([
  'life_friction', 'human_quirk', 'slice_vibe', 'comedy_chaos', 'banter_turn',
  'coop_craft', 'journey_wander', 'world_alive', 'solo_ambient',
]);

/** 最烈的一档：强冲突、危机、亲密擦边。 */
const INTENSE_DAILY_MODULE_IDS = new Set(['combat_tactic', 'crisis_eerie', 'edge_tease', 'nsfw_play']);

/** 单个日常模块的烈度倾向：擦边/色色与危机类最烈，日常类最轻，其余居中。 */
export function intensityOfDailyModule(mod) {
  if (!mod) return 'tension';
  if (mod.tier === 'edge_tease' || mod.tier === 'nsfw_play') return 'intense';
  if (INTENSE_DAILY_MODULE_IDS.has(mod.id)) return 'intense';
  if (LIGHT_DAILY_MODULE_IDS.has(mod.id)) return 'light';
  return 'tension';
}

/**
 * 自动烈度软协同：
 * - 手选了具体烈度 → 100% 服从；
 * - auto：日常总开关关闭 / 无启用模块 / 模块横跨多个烈度 → 保持完全独立（'auto'）；
 * - auto 且启用的模块只落在单一烈度分组 → 顺手对齐该烈度。
 *
 * @param {'auto'|'light'|'tension'|'intense'} manualIntensity
 * @param {object} globalSettings
 * @param {{activeModules?: string[]}|null} domainContext resolveDomainContext 的结果
 * @returns {{intensity:'auto'|'light'|'tension'|'intense', aligned:boolean, reason:string}}
 */
export function resolveArcIntensityPreference(manualIntensity, globalSettings, domainContext = null) {
  if (ARC_INTENSITIES.includes(manualIntensity)) {
    return { intensity: manualIntensity, aligned: false, reason: 'manual' };
  }
  if (globalSettings?.enabled === false) return { intensity: 'auto', aligned: false, reason: 'master_off' };
  // dailyEnabled 是聊天级开关：调用方把它并入 domainContext 一起传进来。
  if (domainContext?.dailyEnabled === false) return { intensity: 'auto', aligned: false, reason: 'daily_off' };
  const active = Array.isArray(domainContext?.activeModules) ? domainContext.activeModules : [];
  if (active.length === 0) return { intensity: 'auto', aligned: false, reason: 'no_modules' };

  const byId = new Map(MODULE_ORDER.map((mod) => [mod.id, mod]));
  const tiers = new Set(active.map((id) => intensityOfDailyModule(byId.get(id))));
  if (tiers.size !== 1) return { intensity: 'auto', aligned: false, reason: 'mixed' };
  return { intensity: [...tiers][0], aligned: true, reason: 'aligned' };
}

/**
 * 本轮日常是否要为故事链让路（轻量护航）。
 * 只在「新节切入 / 单轮快切 / 尾声收束」让路，避免 6 轮短篇把日常活活饿死；
 * 玩家手动挂起的日常卡拥有最高优先豁免，永不让路。
 *
 * @returns {{yield:boolean, reason:string, subState:string|null}}
 */
export function shouldYieldDailyToArc({ activeArc = null, globalSettings = {}, armedDailyCue = null } = {}) {
  if (!activeArc || activeArc.paused || activeArc.isFadingOut) {
    return { yield: false, reason: 'no_arc', subState: null };
  }
  if (globalSettings?.arcYieldDaily !== true) return { yield: false, reason: 'disabled', subState: null };
  if (armedDailyCue) return { yield: false, reason: 'armed_daily_cue', subState: null };
  const state = resolveArcTurnState(activeArc);
  if (state.subState === 'plant' || state.subState === 'single_pivot' || state.subState === 'finale') {
    return { yield: true, reason: state.subState, subState: state.subState };
  }
  return { yield: false, reason: 'mid_beat', subState: state.subState };
}

/**
 * 护航态减法候选域：
 * - custom_pure 且未手动指定烈度（arcDomains 为空）→ 只用通用域 ['*']，防外来题材减法污染纯净主题；
 * - 其余情况 → 故事链域 ∪ 日常域 ∪ ['*']，让悬疑/战斗/惊悚链也能命中防剧透、防解说禁令。
 */
export function resolveEscortNegativeDomains(activeArc, dailyDomains = []) {
  const arcDomains = Array.isArray(activeArc?.arcDomains) ? activeArc.arcDomains.filter((d) => typeof d === 'string') : [];
  if (activeArc?.arcMode === 'custom_pure' && arcDomains.length === 0) return ['*'];
  return [...new Set(['*', ...arcDomains, ...(Array.isArray(dailyDomains) ? dailyDomains : [])])];
}

/**
 * 事件骰四态动态锚定。
 *
 * @param {{hasArcOutput?:boolean, hasDailyCore?:boolean, escort?:boolean,
 *   subState?:string|null, armedDailyCue?:object|null}} input
 * @returns {'both'|'arc'|'daily'|'ambient'}
 */
export function resolveEventDieTarget({
  hasArcOutput = false,
  hasDailyCore = false,
  escort = false,
  subState = null,
  armedDailyCue = null,
} = {}) {
  if (!hasArcOutput && !hasDailyCore) return 'ambient';
  if (!hasArcOutput) return 'daily';
  if (!hasDailyCore || escort) return 'arc';
  const midBeat = subState === 'escalate' || subState === 'pivot';
  if (midBeat || armedDailyCue) return 'both';
  return 'arc';
}
