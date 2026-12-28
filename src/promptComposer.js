/**
 * 统一四轨导演总令（v2.0 五段式）。
 *
 * ① 【玩家行动裁决】 ② 【宏观主线节奏 / 宏观主线底色】 ③ 日常段
 * ④ 【事件走势判定】 ⑤ 【导演守则】
 *
 * 所有生效内容由同一个 composer 生成，供实际注入与「总体注入」检视器共用；
 * 预览模式可对尚未摇出的轨道输出 `[发送时动态抽选]` 占位。
 */
import {
  FORBIDDEN_CONTROL_TAGS,
  DAILY_TRACK_KEYS,
  isAudienceAllowed,
  isPolarityAllowed,
} from './constants.js';
import { buildDailyBundle } from './dailyDiversification.js';
import { stripImpersonationGuard } from './impersonation.js';

export function sanitizeCueText(raw) {
  let out = String(raw || '');
  out = out.replace(/<<<\|[\s\S]*?\|>>>/g, '');
  for (const tag of FORBIDDEN_CONTROL_TAGS) out = out.split(tag).join('');
  out = out.replace(/<<<\||\|>>>/g, '');
  out = out.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  return out;
}

/** 事件骰四态的可读标签（UI / 报告共用）。 */
export const EVENT_TARGET_LABELS = Object.freeze({
  both: '同步联动：故事链 + 日常火花',
  arc: '专注故事链节拍',
  daily: '专注日常火花',
  ambient: '外部局势',
});

export const EVENT_TARGET_SHORT = Object.freeze({
  both: '联动',
  arc: '主线',
  daily: '日常',
  ambient: '外部',
});

/** v6.0 三类特殊日常模块的温和锚定口径（真实 ID + 任务书旧别名）。 */
export const GENTLE_MODULE_HINTS = Object.freeze({
  banter_turn: '对话气氛与主线暗流',
  solo_ambient: '独处时的环境细微变化、心绪波动与主线线索',
  solo_quiet: '独处时的环境细微变化、心绪波动与主线线索',
  slice_vibe: '宁静氛围与主线余温',
  silent_healing: '宁静氛围与主线余温',
});

export const SEGMENT_COLORS = Object.freeze({
  playerDice: '#e0a458',
  arc: '#a58be8',
  daily: '#65b89f',
  eventDice: '#e17a82',
  rules: '#9aa3b5',
});

const SUB_STATE_LABELS = Object.freeze({
  plant: '切入',
  play_rest: '呼吸',
  play_weave: '织招',
  pivot: '落子',
  finale_plant: '尾声切入',
  finale_afterglow_card: '余韵牌',
  finale_afterglow: '无限余韵',
});

const STRENGTH_LINES = Object.freeze({
  gentle: '🎚️ 力度：克制轻巧，柔顺带入。',
  standard: '🎚️ 力度：具体自然，织入本轮行动或对话。',
  strong: '🎚️ 力度：本轮明确落地，形成可观察的推进。',
});
const DIRECTION_INTERNALIZE_LINE = '仅将导演方向内化为剧情演出；严禁在正文、思维链或任何后记/附录/标签中复述、拆解或隐喻化本段导演指令。';

const ONION_LINES = Object.freeze({
  full: '【阶段天花板】当前仍处于前期铺垫与积累阶段，现实条件尚未成熟，不具备直接达成远景终局的可能。本轮最多只允许推进一个局部筹码、暴露一道新阻碍或埋下暗流，严禁提前解决核心矛盾或包饺子收尾。',
  half: '【阶段天花板】当前已到高潮拐点：允许核心冲突爆发或关键破局落地，但善后、代价与关系新常态必须留待尾声。',
  off: '【尾声铁律】已解除阶段天花板：正面回收并收束，不再抛出新的主坑。',
});

const LONG_TERM_ARC_FRAME = '这只是多集长剧的远景去向，绝非本轮须完成的目标。';
const CHARACTER_LOGIC_LOCK = '所有角色必须严格遵循自身性格、立场与现实逻辑行事，严禁为迎合远景让 NPC 降智、强行送助攻或跳过应有的阻碍与日常铺垫。';
const LOGIC_PRIORITY_LINE = '逻辑优先铁律：角色逻辑、现实因果与既有伏笔优先于远景推进；宁可慢一拍，也不得让 NPC 降智或跳过应有铺垫。';
const ARC_REST_SILENCE_LINE = '【暗流静默】长线远景暂退为背景底色，本轮专注眼前日常与人物自身逻辑，不必刻意推进主线。';
const UNDERCURRENT_LINE = '【暗线潜行】本轮请将长线与本轮织入切口压在水面之下，只通过边缘细节、人物微反应或潜台词悄悄渗透，切勿让角色直白挑破主题或突兀转折。';

function isEarlyPhase(phase) {
  return phase === 'P1' || phase === 'P2';
}

function unresolvedForeshadowTexts(arcDecision) {
  const notes = Array.isArray(arcDecision?.foreshadowNotes) ? arcDecision.foreshadowNotes : [];
  return notes
    .filter((note) => note && note.resolved !== true && String(note.text || '').trim())
    .map((note) => oneLine(note.text, 20000));
}

const ONION_EVENT_ARBITRATION = '⚖️ 层级裁决：事件骰与暗牌只决定阶段盈亏与烈度，不得提前清零尚未到尾声的主线悬念；高潮可亮出局部筹码或揭开更深一层。';

const TRACK_LABELS = Object.freeze({
  cards: '主题卡',
  slots: '填空造句',
  furnace: '灵感碰撞',
  contrast: '错频反差',
  foreshadowing: '分支伏笔',
  vectors: '叙事镜头',
  negativeConstraints: '导演减法',
});

const DAILY_HEADINGS = Object.freeze({
  openSingle: '【本轮日常火花】',
  openMulti: '【本轮日常七轨交火】',
  blend: '【日常协同催化（节流混音）】',
});

const asArray = (value) => (Array.isArray(value) ? value : []);
const oneLine = (value, max = 260) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** 预览/注入共用的空态说明（双闸门关闭时展示）。 */
export const PROMPT_DISABLED_TEXT = '当前插件总开关或所有功能模块均已关闭，下一轮不会注入任何提示词';

function dailySubModulesOf(globalSettings) {
  const subs = globalSettings?.dailySubModules;
  return subs && typeof subs === 'object' ? subs : null;
}

/** 某一日常轨是否开启；缺失设置时按兼容默认全开处理。 */
export function isDailyTrackEnabled(globalSettings, trackKey) {
  if (trackKey === 'vectors') return globalSettings?.dailyVectorEnabled !== false;
  const subs = dailySubModulesOf(globalSettings);
  return !subs || subs[trackKey] !== false;
}

/** 七轨中是否至少还有一轨开启；缺失设置时按兼容默认全开处理。 */
export function anyDailyTrackEnabled(globalSettings) {
  const subs = dailySubModulesOf(globalSettings);
  if (!subs) return true;
  return DAILY_TRACK_KEYS.some((key) => (key === 'vectors'
    ? globalSettings?.dailyVectorEnabled !== false && Number(globalSettings?.dailyVectorChance ?? 50) > 0
    : subs[key] !== false));
}

function dailyItemTrack(item) {
  if (!item || typeof item !== 'object') return 'cards';
  if (item.track) return item.track;
  if (item.subtraction) return 'negativeConstraints';
  if (item.foreshadow) return 'foreshadowing';
  if (item.contrast) return 'contrast';
  return 'cards';
}

function resolveDecisionMeta(item, runtimeData) {
  if (!item || typeof item !== 'object' || !runtimeData) return null;
  const pool = runtimeData.singleTurnPool || {};
  const slots = runtimeData.furnaceAndSlots || {};
  const track = dailyItemTrack(item);
  const id = String(item.cardId || item.id || '');
  if (track === 'vectors' || item.kind === 'vector') {
    const lensId = item.lens?.id || id;
    const dim = (pool.gravityDimensions || []).find((d) => d && d.id === lensId);
    return dim ? { polarity: dim.polarity, audience: dim.audience, id: dim.id } : null;
  }
  if (track === 'contrast' || item.kind === 'contrast') {
    const f = item.contrast || (pool.contrastFormulas || []).find((x) => x && x.id === id.replace(/^contrast:/, ''));
    return f ? { polarity: f.polarity, audience: f.audience, id: f.id } : null;
  }
  if (track === 'negativeConstraints' || item.kind === 'subtraction') {
    const subId = item.subtraction?.id || id.replace(/^sub:/, '');
    const c = (pool.negativeConstraints || []).find((x) => x && x.id === subId);
    return c ? { polarity: c.polarity, audience: c.audience, id: c.id } : null;
  }
  if (track === 'foreshadowing' || item.foreshadow || item.foreshadowPlanted) {
    const seedId = item.foreshadow?.id || item.foreshadowPlanted?.id || item.cardId || item.id;
    const seed = (pool.delayedSeeds || []).find((s) => s && s.id === seedId);
    return seed ? { polarity: seed.polarity, audience: seed.audience, id: seed.id } : null;
  }
  if (track === 'slots' || item.kind === 'slot') {
    const tpl = (slots.slotTemplates || []).find((t) => t && t.id === id);
    return tpl ? { polarity: tpl.polarity, audience: tpl.audience, id: tpl.id } : null;
  }
  if (track === 'furnace' || item.kind === 'furnace') {
    const furnace = slots.furnace || {};
    const key = item.furnaceTrack || id.replace(/^furnace_/, '');
    const group = furnace[key];
    return group ? { polarity: group.polarity, audience: group.audience, id: key } : null;
  }
  const modules = pool.modules || [];
  let mod = modules.find((m) => m && m.id === item.moduleId);
  let card = mod?.cards?.find((c) => c && c.id === id);
  if (!mod) {
    mod = modules.find((m) => (m.cards || []).some((c) => c && c.id === id));
    card = mod?.cards?.find((c) => c && c.id === id);
  }
  if (!mod) return null;
  return {
    polarity: card?.polarity ?? mod.polarity,
    audience: card?.audience ?? mod.audience,
    id: card?.id || mod.id,
  };
}

function scopeAllowsItem(item, scope, runtimeData, track) {
  if (!scope) return true;
  const meta = resolveDecisionMeta(item, runtimeData);
  const polarity = item?.polarity ?? meta?.polarity;
  const audience = item?.audience ?? meta?.audience;
  const turn = scope.turnPolarity;
  if (turn !== undefined && turn !== null) {
    if (polarity !== undefined && polarity !== null && !isPolarityAllowed(polarity, turn)) return false;
    if (!polarity && (track === 'negativeConstraints' && meta === null)) {
      // 旧单轨减法决策无法回查词库时，仍不得越过纯甜/正面轮。
      if (turn !== 'negative') return false;
    }
  }
  const mode = scope.audienceMode;
  if (mode && audience !== undefined && audience !== null && !isAudienceAllowed(audience, mode)) return false;
  if (scope.negativeRatio !== undefined && scope.negativeRatio !== null) {
    const ratio = Number(scope.negativeRatio);
    if (Number.isFinite(ratio) && ratio <= 0) {
      if (polarity === 'negative') return false;
      if (!polarity && track === 'negativeConstraints') return false;
    }
  }
  if (meta?.id === 'F07' && mode && mode !== 'group') return false;
  return true;
}

/**
 * 按六轨开关过滤收窄一条日常决策（已挂起/手抽/旧锁决策同样受限）。
 * 全部条目都被关闭时返回 null，确保上游不会把空壳当作有效日常。
 * 传入 scope（当前轮已锁定的极性/人数/负比 + runtimeData）时，还会拦下越权、
 * 错极性、纯甜局负面与 F07 群像项，避免锁定/挂起/旧决策绕过两级门控。
 */
export function filterDailyDecisionTracks(decision, globalSettings, scope = null) {
  if (!decision || typeof decision !== 'object' || decision.triggered !== true) return decision;
  const runtimeData = scope?.runtimeData || null;
  const items = Array.isArray(decision.items) ? decision.items : [];
  if (items.length > 0) {
    const filtered = items.filter((item) => {
      if (!item) return false;
      const track = dailyItemTrack(item);
      return isDailyTrackEnabled(globalSettings, track) && scopeAllowsItem(item, scope, runtimeData, track);
    });
    if (filtered.length === 0) return null;
    if (filtered.length === items.length) return decision;
    // 子集收窄后必须重建领衔字段（kind/moduleId/cardId/title/cueText 等），
    // 否则被过滤掉的首项会以旧 lead 形式泄漏到当前轮/当前极性。
    const rebuilt = buildDailyBundle(filtered);
    if (!rebuilt) return null;
    return { ...decision, ...rebuilt };
  }
  let track = 'cards';
  if (decision.kind === 'subtraction' || decision.moduleId === 'negativeConstraints' || decision.subtraction) {
    track = 'negativeConstraints';
  } else if (decision.kind === 'vector') {
    track = 'vectors';
  } else if (decision.foreshadow) {
    track = 'foreshadowing';
  } else if (decision.contrast) {
    track = 'contrast';
  }
  if (!isDailyTrackEnabled(globalSettings, track)) return null;
  return scopeAllowsItem(decision, scope, runtimeData, track) ? decision : null;
}

/**
 * 单条纯减法决策只可能来自「护航/混音」阀位遗留。故事链关闭或暂停（gates.arcEnabled=false）
 * 时不得再以 escort 减法泄漏进总令；正常日常组合包中的减法仍随六轨保留。
 */
export function isStandaloneSubtractionDecision(decision) {
  if (!decision || decision.triggered !== true) return false;
  const items = Array.isArray(decision.items) ? decision.items : [];
  if (items.length > 0) {
    return items.every((item) => item && (item.track === 'negativeConstraints' || item.subtraction));
  }
  return decision.kind === 'subtraction' || decision.moduleId === 'negativeConstraints' || Boolean(decision.subtraction);
}

/** 组合层有效日常决策：先按六轨子开关过滤，再在故事链关闭/暂停时剔除 escort 遗留纯减法。 */
export function filterEffectiveDailyDecision(decision, gates, globalSettings = null) {
  const filtered = filterDailyDecisionTracks(decision, globalSettings);
  if (!filtered) return null;
  // 用户显式挂起的试演减法属于本轮强制禁令，不受 escort 遗留纯减法的那条清理规则影响。
  if (gates && gates.arcEnabled === false && filtered.armedDaily !== true && isStandaloneSubtractionDecision(filtered)) return null;
  return filtered;
}

/**
 * 统一的四轨功能闸门。只读取设置与聊天状态，不写任何东西。
 * globalSettings 为空（旧调用/纯 composer 单测）时按全部开启处理，保持向后兼容。
 */
export function resolvePromptGates({ globalSettings = null, chatState = null } = {}) {
  const hasSettings = Boolean(globalSettings && typeof globalSettings === 'object');
  const gs = hasSettings ? globalSettings : {};
  const cs = chatState && typeof chatState === 'object' ? chatState : {};
  const masterEnabled = hasSettings ? gs.enabled !== false : true;
  const arcEnabled = masterEnabled && (hasSettings ? gs.arcEnabled !== false : true)
    && (hasSettings ? Boolean(cs.activeArc) : true)
    && cs.activeArc?.paused !== true;
  const dailyEnabled = masterEnabled && (hasSettings
    ? (cs.dailyEnabled !== false && anyDailyTrackEnabled(gs))
    : true);
  const playerDiceEnabled = masterEnabled && (hasSettings ? gs.dice?.playerDiceEnabled !== false : true);
  const eventDiceEnabled = masterEnabled && (hasSettings ? gs.dice?.eventDiceEnabled === true : true);
  const anyModuleEnabled = arcEnabled || dailyEnabled || playerDiceEnabled || eventDiceEnabled;
  return {
    masterEnabled,
    arcEnabled,
    dailyEnabled,
    playerDiceEnabled,
    eventDiceEnabled,
    anyModuleEnabled,
    disabled: !masterEnabled || !anyModuleEnabled,
  };
}

/** 事件骰四态锚定在子模块关闭后降级，避免指向已关闭的轨道。 */
function gateEventTarget(target, gates) {
  if (!gates.eventDiceEnabled) return null;
  if (target === 'both') {
    if (gates.arcEnabled && gates.dailyEnabled) return 'both';
    return gates.arcEnabled ? 'arc' : (gates.dailyEnabled ? 'daily' : 'ambient');
  }
  if (target === 'arc' && !gates.arcEnabled) {
    return gates.dailyEnabled ? 'daily' : 'ambient';
  }
  if (target === 'daily' && !gates.dailyEnabled) {
    return gates.arcEnabled ? 'arc' : 'ambient';
  }
  return target || 'ambient';
}

function collectDailyItems(singleDecision, globalSettings = null) {
  if (!singleDecision || singleDecision.triggered !== true) return [];
  const list = Array.isArray(singleDecision.items) && singleDecision.items.length > 0
    ? singleDecision.items
    : (() => {
      if (singleDecision.kind === 'subtraction' || singleDecision.moduleId === 'negativeConstraints' || singleDecision.subtraction) {
        return [{
          track: 'negativeConstraints',
          text: singleDecision.subtraction?.text || singleDecision.cueText || '',
          title: singleDecision.subtraction?.label || singleDecision.title || '写法约束',
          subtraction: singleDecision.subtraction || null,
        }];
      }
      if (singleDecision.foreshadow) {
        return [{ track: 'foreshadowing', text: singleDecision.cueText || '', foreshadow: singleDecision.foreshadow }];
      }
      if (singleDecision.kind === 'vector') {
        return [{
          track: 'vectors',
          text: singleDecision.cueText || '',
          title: singleDecision.title || '',
          lens: singleDecision.lens || null,
        }];
      }
      if (singleDecision.contrast) {
        return [{ track: 'contrast', text: singleDecision.cueText || '', contrast: singleDecision.contrast }];
      }
      return [{ track: 'cards', text: singleDecision.cueText || '', title: singleDecision.title || '', moduleId: singleDecision.moduleId || '', items: [] }];
    })();
  return list
    .filter((item) => item && String(item.cueText || item.text || '').trim())
    .filter((item) => !globalSettings || isDailyTrackEnabled(globalSettings, dailyItemTrack(item)))
    .map((item) => ({
      ...item,
      track: TRACK_LABELS[item.track] ? item.track : 'cards',
      text: oneLine(item.cueText || item.text, 300),
    }))
    .sort((a, b) => DAILY_RENDER_ORDER.indexOf(a.track) - DAILY_RENDER_ORDER.indexOf(b.track));
}

/** 日常段固定阅读顺序（七板块：主题卡→填空→反差→碰撞→伏笔→镜头；减法进导演守则）。 */
const DAILY_RENDER_ORDER = Object.freeze(['cards', 'slots', 'contrast', 'furnace', 'foreshadowing', 'vectors', 'negativeConstraints']);

function dailyItemLine(item) {
  const text = item.text || '';
  if (!text) return '';
  if (item.track === 'vectors') return `- ${text}`;
  if (item.track === 'contrast') {
    const shell = item.contrast?.container ? `外壳「${oneLine(item.contrast.container, 40)}」× 内核「${oneLine(item.contrast.payload, 40)}」；` : '';
    return `- 错频反差：${shell}${text}`;
  }
  if (item.track === 'furnace') return `- 灵感碰撞（仅神态/措辞）：${text}`;
  if (item.track === 'slots') return `- 填空造句：${text}`;
  if (item.track === 'foreshadowing') return `- 分支伏笔：${text}`;
  const title = item.title ? `${oneLine(item.title, 24)}：` : '';
  return `- 主题卡：${title}${text}`;
}

function collectGentleModuleId(singleDecision, dailyItems) {
  const ids = [
    singleDecision?.moduleId,
    ...dailyItems.map((item) => item.moduleId),
    ...([]),
  ];
  if (Array.isArray(singleDecision?.items)) {
    for (const item of singleDecision.items) ids.push(item?.moduleId);
  }
  return ids.find((id) => id && GENTLE_MODULE_HINTS[id]) || '';
}

function summarizeDaily(singleDecision, dailyItems, valveMode) {
  const parts = [];
  const seen = new Set();
  const push = (text) => {
    const t = oneLine(text, 18);
    if (!t || parts.length >= 7) return;
    parts.push(t);
    seen.add(t);
  };
  for (const item of dailyItems) {
    const title = item.title || TRACK_LABELS[item.track] || item.track;
    push(`${item.shortLabel || title}`);
  }
  if (parts.length === 0 && singleDecision?.triggered) push(TRACK_LABELS[singleDecision.kind] || singleDecision.title || '日常');
  if (parts.length === 0) return valveMode === 'escort' ? '仅减法护航' : '';
  return parts.join('+').slice(0, 96);
}

function summarizeArcHand(arc) {
  if (!arc) return '';
  const parts = [];
  if (arc.primaryCard?.text) parts.push(`主:${oneLine(arc.primaryCard.text, 12)}`);
  if (arc.secondaryCard?.text) parts.push(`副:${oneLine(arc.secondaryCard.text, 12)}`);
  if (arc.vectorCard?.dimId) parts.push(arc.vectorCard.dimId);
  if (arc.twistAction) parts.push(arc.twistAction.mode === 'seed' ? '埋线' : '翻牌');
  return parts.join('｜').slice(0, 84);
}

function playerDiceLine(dice) {
  if (!dice) return '';
  const intent = dice.intent ? ` 意图「${oneLine(dice.intent, 20)}」` : '';
  const anomaly = dice.anomaly ? `，附带命运偏折(${oneLine(dice.anomaly, 30)})` : '';
  const difficulty = dice.difficultyLabel ? `${oneLine(dice.difficultyLabel, 12)}·` : '';
  return `【玩家行动裁决】点数 ${dice.roll ?? '?'}/100（${difficulty}${oneLine(dice.tierLabel || '判定', 8)}）${intent}${oneLine(dice.tierCue || '', 160)}${anomaly}`.trim();
}

function eventDiceLine(dice) {
  if (!dice) return '';
  const anomaly = dice.anomaly ? `，附带命运偏折(${oneLine(dice.anomaly, 30)})` : '';
  const difficulty = dice.difficultyLabel ? `${oneLine(dice.difficultyLabel, 12)}·` : '';
  return `【事件走势判定】点数 ${dice.roll ?? '?'}/100（${difficulty}${oneLine(dice.tierLabel || '判定', 8)}）${oneLine(dice.tierCue || '', 160)}${anomaly}`.trim();
}

function eventAnchorLine({ eventDieTarget, gentleModuleId, isPureSolo, placeholders }) {
  if (placeholders?.eventTarget) return '锚定：[发送时动态抽选]。';
  const target = eventDieTarget || 'ambient';
  if (target === 'both') {
    if (gentleModuleId && GENTLE_MODULE_HINTS[gentleModuleId]) {
      return `温和联动：本轮事件只作用于${GENTLE_MODULE_HINTS[gentleModuleId]}，绝不强塞突兀事故或凭空召来他人。`;
    }
    return '同步联动：让日常火花与长线远景自然呼应；若触发暗牌，以暗牌为主轴、日常为催化。';
  }
  if (target === 'arc') {
    return `锚定故事链：事件直接决定当前节拍的顺逆与局势烈度${isPureSolo ? '（单人视角，用环境与心绪承载）' : ''}。`;
  }
  if (target === 'daily') return '锚定日常：事件只作用于本轮日常火花的顺逆与情绪走向。';
  return '锚定环境：事件作用于当前环境与外部局势的自然变化。';
}

function buildArcSegment(arcDecision) {
  if (!arcDecision || arcDecision.active === false) return null;
  const substateLabel = SUB_STATE_LABELS[arcDecision.subState] || arcDecision.subState || '推进';
  if (arcDecision.subState === 'play_rest') {
    return {
      key: 'arc',
      label: '宏观主线静默',
      source: '故事链 · 织布引擎',
      text: ARC_REST_SILENCE_LINE,
    };
  }
  if (arcDecision.subState === 'finale_afterglow') {
    const ballast = oneLine(arcDecision.ballast, 25) || '主线仍循既定方向安静延续。';
    return {
      key: 'arc',
      label: '宏观主线底色',
      source: '故事链 · 织布引擎',
      text: `【宏观主线底色】${ballast}`,
    };
  }
  const lines = [
    `【宏观主线节奏】第${arcDecision.actNumber}幕 · 第${arcDecision.beatIndex + 1}/${arcDecision.beatCount}节（${arcDecision.phase} · ${oneLine(arcDecision.beatTitle, 20)}）· ${substateLabel}`,
  ];
  if (arcDecision.beatFocusNote) {
    lines.push(`【本节阶段边界】本节只聚焦推进「${oneLine(arcDecision.beatFocusNote, 100)}」，切勿越过本节目标直接跳向终局。`);
  }
  lines.push(`【长线远景（非本轮任务）】${oneLine(arcDecision.arcGravity, 120)}——${LONG_TERM_ARC_FRAME}${CHARACTER_LOGIC_LOCK}`);
  lines.push(LOGIC_PRIORITY_LINE);
  if (arcDecision.undercurrentMode === true && isEarlyPhase(arcDecision.phase)) {
    lines.push(UNDERCURRENT_LINE);
  }
  if (arcDecision.structuralTask) lines.push(`🎬 结构任务：${oneLine(arcDecision.structuralTask, 150)}`);
  if (arcDecision.primaryCard?.text) {
    const primary = oneLine(arcDecision.primaryCard.text, 180);
    const secondary = arcDecision.secondaryCard?.text ? `｜✦质感：${oneLine(arcDecision.secondaryCard.text, 180)}` : '';
    lines.push(`🧵 本轮织牌：★主材：${primary}${secondary}`);
  }
  if (arcDecision.vectorCard?.text) {
    lines.push(`🎯 镜头切口：${oneLine(arcDecision.vectorCard.dimName || '', 20)}〔${arcDecision.vectorCard.dimId || ''}〕—「${oneLine(arcDecision.vectorCard.text, 170)}」`);
  }
  if (arcDecision.twistAction?.text) {
    const prefix = arcDecision.twistAction.mode === 'seed' ? '🪡 暗牌埋线' : '🃏 暗牌翻盘';
    lines.push(`${prefix}：${oneLine(arcDecision.twistAction.text, 220)}`);
  }
  if (arcDecision.isFinalStage && arcDecision.endingToneCue) {
    const icon = arcDecision.endingToneIcon ? `${arcDecision.endingToneIcon} ` : '';
    lines.push(`🌿 尾声风味（${icon}${oneLine(arcDecision.endingToneName || arcDecision.endingTone, 16)}）：${oneLine(arcDecision.endingToneCue, 120)}`);
  }
  return {
    key: 'arc',
    label: '宏观主线节奏',
    source: '故事链 · 织布引擎',
    text: lines.join('\n'),
  };
}

function buildDailySegment({ singleDecision, dailyItems, valveMode, placeholders }) {
  const positive = dailyItems.filter((item) => item.track !== 'negativeConstraints');
  if (placeholders?.daily) {
    const label = valveMode === 'blend' ? '日常协同催化（节流混音）' : '本轮日常火花';
    const heading = valveMode === 'blend' ? DAILY_HEADINGS.blend : DAILY_HEADINGS.openSingle;
    return {
      key: 'daily',
      label,
      source: '日常 · 七板块',
      text: `${heading}[发送时动态抽选]`,
      placeholder: true,
    };
  }
  if (positive.length === 0) return null;
  const heading = valveMode === 'blend'
    ? DAILY_HEADINGS.blend
    : (positive.length >= 2 ? DAILY_HEADINGS.openMulti : DAILY_HEADINGS.openSingle);
  const label = valveMode === 'blend'
    ? '日常协同催化（节流混音）'
    : (positive.length >= 2 ? '本轮日常七轨交火' : '本轮日常火花');
  const lines = [heading, ...positive.map(dailyItemLine).filter(Boolean)];
  return {
    key: 'daily',
    label,
    source: '日常 · 七板块',
    text: lines.join('\n'),
  };
}

function buildRulesSegment({
  arcDecision,
  eventPresent,
  dailyItems,
  valveMode,
  directiveStrength,
  allowPlayerImpersonation,
  placeholders,
  gentleModuleId,
}) {
  const lines = ['【导演守则】'];
  const hasArc = Boolean(arcDecision);
  if (hasArc) {
    lines.push(ONION_LINES[arcDecision.onionLockMode] || ONION_LINES.full);
    if (eventPresent) lines.push(ONION_EVENT_ARBITRATION);
    lines.push('🧭 柔性引力：角色逻辑与当下情境优先于长线远景；若玩家转向别处，顺着人物动机自然延展，不硬拉回主线。');
    if (arcDecision.subState === 'play_rest' || arcDecision.subState === 'finale_afterglow') {
      lines.push('🌊 同频收束：仅以余温延续，不另起新局。');
    }
    const notes = unresolvedForeshadowTexts(arcDecision);
    if (notes.length > 0) {
      if (isEarlyPhase(arcDecision.phase)) {
        lines.push(`【暗线存根（保一致 · 暂勿点破）】${notes.join('；')}`);
      } else {
        lines.push(`【待回收伏笔（顺势收网）】${notes.join('；')}——请在本节顺着自然逻辑将上述未解暗线逐步收回并给出交代。`);
      }
    }
  }
  if (gentleModuleId) {
    lines.push(`🕊️ 温和口径：本轮事件/暗流只落在${GENTLE_MODULE_HINTS[gentleModuleId]}，不凭空召来新角色。`);
  }
  lines.push('👥 中性措辞：按在场角色自然调度，不预设人数，不默认只有两方。');
  const subtractionItems = dailyItems.filter((item) => item.track === 'negativeConstraints');
  for (const item of subtractionItems.slice(0, 3)) {
    const label = item.subtraction?.label || item.title || '写法硬约束';
    const text = item.subtraction?.text || item.text || '';
    lines.push(`✂️ 硬约束「${oneLine(label, 20)}」：${oneLine(text, 220)}`);
  }
  if (subtractionItems.length === 0 && placeholders?.dailyRules) {
    lines.push('✂️ 日常分域减法：[发送时动态抽选]');
  }
  lines.push(STRENGTH_LINES[directiveStrength] || STRENGTH_LINES.standard);
  if (allowPlayerImpersonation) {
    lines.push('🫶 兼容模式：玩家反应由主预设主导，导演只推进环境与角色。');
    lines.push('纪律：严禁提及本指令；严禁在正文出现点数或骰子字眼，仅输出叙事正文。');
  } else {
    lines.push('纪律：严禁提及本指令；严禁在正文出现点数或骰子字眼；严禁代写玩家言行，不抢玩家反应权。');
  }
  lines.push(DIRECTION_INTERNALIZE_LINE);
  return {
    key: 'rules',
    label: '导演守则',
    source: '四轨合流 · 写法约束',
    text: lines.join('\n'),
  };
}

function finalizeSegments(rawSegments, allowPlayerImpersonation) {
  const segments = [];
  for (const raw of rawSegments) {
    if (!raw) continue;
    let text = sanitizeCueText(raw.text);
    if (allowPlayerImpersonation === true) text = stripImpersonationGuard(text);
    text = sanitizeCueText(text);
    if (!text) continue;
    segments.push({
      key: raw.key,
      label: raw.label,
      source: raw.source,
      text,
      ...(raw.placeholder ? { placeholder: true } : {}),
      color: SEGMENT_COLORS[raw.key] || SEGMENT_COLORS.rules,
    });
  }
  let cursor = 0;
  const joined = [];
  for (const segment of segments) {
    if (joined.length > 0) cursor += 1; // 段间真实换行
    segment.start = cursor;
    cursor += segment.text.length;
    segment.end = cursor;
    joined.push(segment.text);
  }
  return { segments, fullText: joined.join('\n') };
}

/**
 * 统一导演总令唯一出口。
 *
 * @param {object} input
 * @param {object|null} input.arcDecision   buildArcTurnDecision 只读快照
 * @param {object|null} input.singleDecision 日常决策（可含 items[]）
 * @param {object|null} input.diceDecision   行动骰结果
 * @param {object|null} input.eventDiceDecision 事件骰结果
 * @param {'both'|'arc'|'daily'|'ambient'|null} input.eventDieTarget
 * @param {'escort'|'blend'|'open'} input.valveMode
 * @param {{playerDice?:boolean,eventDice?:boolean,daily?:boolean,dailyRules?:boolean,eventTarget?:boolean}|null} input.placeholders
 */
export function composeDirectorPrompt({
  arcDecision = null,
  singleDecision = null,
  diceDecision = null,
  eventDiceDecision = null,
  eventDieTarget = null,
  valveMode = 'open',
  directiveStrength = 'standard',
  allowPlayerImpersonation = false,
  placeholders = null,
  preview = false,
  globalSettings = null,
  chatState = null,
  allowRulesOnly = false,
} = {}) {
  const allow = allowPlayerImpersonation === true;
  const gates = resolvePromptGates({ globalSettings, chatState });
  const dailyAllowedThisTurn = gates.dailyEnabled && !chatState?.skipNextTurn;
  const effectiveArc = gates.arcEnabled ? arcDecision : null;
  const effectiveSingle = dailyAllowedThisTurn ? filterEffectiveDailyDecision(singleDecision, gates, globalSettings) : null;
  const effectiveDice = gates.playerDiceEnabled ? diceDecision : null;
  const effectiveEventDice = gates.eventDiceEnabled ? eventDiceDecision : null;
  const effectivePlaceholders = placeholders
    ? {
      ...placeholders,
      playerDice: placeholders.playerDice === true && gates.playerDiceEnabled,
      eventDice: placeholders.eventDice === true && gates.eventDiceEnabled,
      daily: placeholders.daily === true && dailyAllowedThisTurn,
      dailyRules: placeholders.dailyRules === true && dailyAllowedThisTurn,
      eventTarget: placeholders.eventTarget === true && gates.eventDiceEnabled,
    }
    : null;
  const rawValve = ['escort', 'blend', 'open'].includes(valveMode) ? valveMode : 'open';
  const effectiveValve = (!gates.arcEnabled || !effectiveArc || !dailyAllowedThisTurn) ? 'open' : rawValve;
  const dailyItems = collectDailyItems(effectiveSingle, globalSettings);
  const gentleModuleId = collectGentleModuleId(effectiveSingle, dailyItems);
  const raw = [];
  const hasPlayerDice = Boolean(effectiveDice) || effectivePlaceholders?.playerDice === true;
  const hasEventDice = Boolean(effectiveEventDice) || effectivePlaceholders?.eventDice === true;
  const effectiveEventTarget = gateEventTarget(eventDieTarget, { ...gates, dailyEnabled: dailyAllowedThisTurn });

  if (hasPlayerDice) {
    raw.push({
      key: 'playerDice',
      label: '玩家行动裁决',
      source: '玩家行动骰',
      text: effectiveDice ? playerDiceLine(effectiveDice) : '【玩家行动裁决】[发送时动态抽选]',
      ...(effectiveDice ? {} : { placeholder: true }),
    });
  }
  const arcSegment = buildArcSegment(effectiveArc);
  if (arcSegment) raw.push(arcSegment);

  const dailySegment = buildDailySegment({ singleDecision: effectiveSingle, dailyItems, valveMode: effectiveValve, placeholders: effectivePlaceholders });
  if (dailySegment) raw.push(dailySegment);

  if (hasEventDice) {
    const eventMeta = eventAnchorLine({
      eventDieTarget: effectiveEventTarget,
      gentleModuleId,
      isPureSolo: effectiveArc?.isPureSolo === true,
      placeholders: effectivePlaceholders,
    });
    raw.push({
      key: 'eventDice',
      label: '事件走势判定',
      source: '客观事件骰',
      text: [`${effectiveEventDice ? eventDiceLine(effectiveEventDice) : '【事件走势判定】[发送时动态抽选]'}`, eventMeta].join('\n'),
      ...(effectiveEventDice ? {} : { placeholder: true }),
    });
  }

  const anyContent = raw.length > 0;
  if (anyContent || (allowRulesOnly === true && dailyItems.length > 0)) {
    raw.push(buildRulesSegment({
      arcDecision: effectiveArc,
      eventPresent: hasEventDice,
      dailyItems,
      valveMode: effectiveValve,
      directiveStrength,
      allowPlayerImpersonation: allow,
      placeholders: effectivePlaceholders,
      gentleModuleId,
    }));
  }
  const { segments, fullText } = finalizeSegments(raw, allow);
  const segmentsMeta = segments.map((segment) => ({
    key: segment.key,
    label: segment.label,
    source: segment.source,
    start: segment.start,
    end: segment.end,
    ...(segment.placeholder ? { placeholder: true } : {}),
  }));
  return {
    fullText,
    segments,
    meta: {
      valveMode: effectiveValve,
      eventDieTarget: effectivePlaceholders?.eventTarget ? null : (effectiveEventTarget || (hasEventDice ? 'ambient' : null)),
      tracks: {
        playerDice: hasPlayerDice,
        arc: Boolean(arcSegment),
        daily: Boolean(dailySegment),
        eventDice: hasEventDice,
      },
      dailyTracks: [...new Set(dailyItems.map((item) => item.track))],
      placeholders: effectivePlaceholders ? { ...effectivePlaceholders } : null,
      preview: preview === true,
      directiveStrength,
      allowPlayerImpersonation: allow,
      gates,
      disabled: gates.disabled,
      storyHandSummary: summarizeArcHand(effectiveArc),
      dailySummary: summarizeDaily(effectiveSingle, dailyItems, effectiveValve),
      segmentsMeta,
    },
  };
}

/** 旧调用形态兼容 wrapper（新管线请用 composeDirectorPrompt 获取 segments）。 */
export function composeCuePrompt(input = {}) {
  return composeDirectorPrompt({
    arcDecision: input.arcDecision || null,
    singleDecision: input.singleDecision || null,
    diceDecision: input.diceDecision || null,
    eventDiceDecision: input.eventDiceDecision || null,
    eventDieTarget: input.eventDieTarget || null,
    valveMode: input.valveMode || 'open',
    directiveStrength: input.directiveStrength || 'standard',
    allowPlayerImpersonation: input.allowPlayerImpersonation === true,
    placeholders: input.placeholders || null,
    preview: input.preview === true,
    globalSettings: input.globalSettings || null,
    chatState: input.chatState || null,
  }).fullText;
}
