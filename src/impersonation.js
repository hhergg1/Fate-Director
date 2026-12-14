/**
 * 「兼容抢话预设」文本适配（纯函数、零依赖）。
 *
 * 默认（allowPlayerImpersonation = false）：插件保持自身的防抢话约束。
 * 开启后：只剥离插件自己的「严禁代写玩家言行 / 不抢玩家反应权」等禁止条款，
 * 绝不反向催促 AI 抢话；零道具、零台词等导演纪律完整保留。
 */

/** 开启兼容模式后，用来替换「不抢玩家反应权」的中性表述。 */
export const NEUTRAL_DIRECTION_CLAUSE = '顺应当前叙事视角与主预设风格自然展开';

/**
 * 防抢话禁止条款匹配表。每条都要求「禁止性动词 + 玩家」，不会误伤
 * 「玩家已经明显收场」这类正常描述。
 */
const GUARD_PATTERNS = [
  /[、，,]?\s*不抢玩家反应权/g,
  /[、，,]?\s*零代写玩家/g,
  /[、，,]?\s*(?:绝对禁止|严禁|禁止|不得|不要|绝不)\s*(?:代写|代替|替写|替)[^。；，、]*?玩家[^。；，、]*/g,
  /[、，,]?\s*不代写玩家[^。；，、]*/g,
  /[、，,]?\s*不得替玩家(?:表态|发言|行动|做决定|说话)[^。；，、]*/g,
];

/** 剥离插件自带的防抢话条款，并清理残留的标点。 */
export function stripImpersonationGuard(text) {
  let out = String(text ?? '');
  for (const pattern of GUARD_PATTERNS) out = out.replace(pattern, '');
  return out
    .replace(/[、，]\s*([。；])/g, '$1')
    .replace(/（\s*[、，]/g, '（')
    .replace(/[、，]\s*）/g, '）')
    .replace(/([、，])\s*\1+/g, '$1')
    .replace(/[、，]\s*$/g, '')
    .trim();
}

/**
 * 按开关返回最终文本：关闭时原样返回（保证旧行为 100% 不变），开启时剥离禁止条款。
 * @param {string} text
 * @param {boolean} allowPlayerImpersonation
 */
export function applyImpersonationMode(text, allowPlayerImpersonation) {
  return allowPlayerImpersonation === true ? stripImpersonationGuard(text) : String(text ?? '');
}
