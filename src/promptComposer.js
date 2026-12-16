/**
 * 统一四轨导演总令（v2.0 五段式）。
 *
 * ① 【玩家行动裁决】 ② 【宏观主线节奏 / 宏观主线底色】 ③ 日常段
 * ④ 【事件走势判定】 ⑤ 【导演守则】
 *
 * 所有生效内容由同一个 composer 生成，供实际注入与「总体注入」检视器共用；
 * 预览模式可对尚未摇出的轨道输出 `[发送时动态抽选]` 占位。
 */
import { FORBIDDEN_CONTROL_TAGS } from './constants.js';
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

const ONION_LINES = Object.freeze({
  full: '🧅 剥洋葱锁：悬念保活，核心悬念禁提前清零，只顺势露出更深一层。',
  half: '🧅 剥洋葱锁（半开）：允许在高潮处揭破核心，但善后与情绪余波留给尾声。',
  off: '🔓 尾声铁律：正面回收并收束，不再抛出新的主坑。',
});

const ONION_EVENT_ARBITRATION = '⚖️ 层级裁决：事件骰与暗牌只决定阶段盈亏与烈度，不得提前清零尚未到尾声的主线悬念；高潮可亮出局部筹码或揭开更深一层。';

const TRACK_LABELS = Object.freeze({
  cards: '主事件',
  slots: '节奏槽',
  furnace: '灵感佐料',
  contrast: '错频反差',
  foreshadowing: '跨轮伏笔',
  negativeConstraints: '写法硬约束',
});

const DAILY_HEADINGS = Object.freeze({
  openSingle: '【本轮日常火花】',
  openMulti: '【本轮日常六轨交火】',
  blend: '【日常协同催化（节流混音）】',
});

const asArray = (value) => (Array.isArray(value) ? value : []);
const oneLine = (value, max = 260) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function collectDailyItems(singleDecision) {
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
      if (singleDecision.contrast) {
        return [{ track: 'contrast', text: singleDecision.cueText || '', contrast: singleDecision.contrast }];
      }
      return [{ track: 'cards', text: singleDecision.cueText || '', title: singleDecision.title || '', moduleId: singleDecision.moduleId || '', items: [] }];
    })();
  return list
    .filter((item) => item && String(item.cueText || item.text || '').trim())
    .map((item) => ({
      ...item,
      track: TRACK_LABELS[item.track] ? item.track : 'cards',
      text: oneLine(item.cueText || item.text, 300),
    }))
    .sort((a, b) => DAILY_RENDER_ORDER.indexOf(a.track) - DAILY_RENDER_ORDER.indexOf(b.track));
}

/** 日常段固定阅读顺序（沿用 v6.0 通告单：事件→节奏→反差→佐料→伏笔；禁令进导演守则）。 */
const DAILY_RENDER_ORDER = Object.freeze(['cards', 'slots', 'contrast', 'furnace', 'foreshadowing', 'negativeConstraints']);

function dailyItemLine(item) {
  const text = item.text || '';
  if (!text) return '';
  if (item.track === 'contrast') {
    const shell = item.contrast?.container ? `外壳「${oneLine(item.contrast.container, 40)}」× 内核「${oneLine(item.contrast.payload, 40)}」；` : '';
    return `- 错频反差：${shell}${text}`;
  }
  if (item.track === 'furnace') return `- 灵感佐料（仅神态/措辞）：${text}`;
  if (item.track === 'slots') return `- 节奏槽：${text}`;
  if (item.track === 'foreshadowing') return `- 伏笔暗线：${text}`;
  const title = item.title ? `${oneLine(item.title, 24)}：` : '';
  return `- 主事件：${title}${text}`;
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
    if (!t || parts.length >= 6) return;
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
    return '同步联动：让日常火花成为推进主线的契机；若触发暗牌，以暗牌为主轴、日常为催化。';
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
  if (arcDecision.subState === 'play_rest' || arcDecision.subState === 'finale_afterglow') {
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
    `🧲 唯一主线：${oneLine(arcDecision.arcGravity, 120)}`,
  ];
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
  if (arcDecision.beatFocusNote) lines.push(`✏️ 临时焦点：${oneLine(arcDecision.beatFocusNote, 100)}`);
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
      source: '日常 v6.0',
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
    : (positive.length >= 2 ? '本轮日常六轨交火' : '本轮日常火花');
  const lines = [heading, ...positive.map(dailyItemLine).filter(Boolean)];
  return {
    key: 'daily',
    label,
    source: '日常 v6.0',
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
    lines.push('🧲 柔性引力：主线是绝对底色；若玩家转向别处，顺其方向软转，不硬拉。');
    if (arcDecision.subState === 'play_rest' || arcDecision.subState === 'finale_afterglow') {
      lines.push('🌊 同频收束：仅以余温延续，不另起新局。');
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
} = {}) {
  const allow = allowPlayerImpersonation === true;
  const effectiveValve = ['escort', 'blend', 'open'].includes(valveMode) ? valveMode : 'open';
  const dailyItems = collectDailyItems(singleDecision);
  const gentleModuleId = collectGentleModuleId(singleDecision, dailyItems);
  const raw = [];
  const hasPlayerDice = Boolean(diceDecision) || placeholders?.playerDice === true;
  const hasEventDice = Boolean(eventDiceDecision) || placeholders?.eventDice === true;

  if (hasPlayerDice) {
    raw.push({
      key: 'playerDice',
      label: '玩家行动裁决',
      source: '玩家行动骰',
      text: diceDecision ? playerDiceLine(diceDecision) : '【玩家行动裁决】[发送时动态抽选]',
      ...(diceDecision ? {} : { placeholder: true }),
    });
  }
  const arcSegment = buildArcSegment(arcDecision);
  if (arcSegment) raw.push(arcSegment);

  const dailySegment = buildDailySegment({ singleDecision, dailyItems, valveMode: effectiveValve, placeholders });
  if (dailySegment) raw.push(dailySegment);

  if (hasEventDice) {
    const eventMeta = eventAnchorLine({
      eventDieTarget,
      gentleModuleId,
      isPureSolo: arcDecision?.isPureSolo === true,
      placeholders,
    });
    raw.push({
      key: 'eventDice',
      label: '事件走势判定',
      source: '客观事件骰',
      text: [`${eventDiceDecision ? eventDiceLine(eventDiceDecision) : '【事件走势判定】[发送时动态抽选]'}`, eventMeta].join('\n'),
      ...(eventDiceDecision ? {} : { placeholder: true }),
    });
  }

  const anyContent = raw.length > 0;
  if (anyContent) {
    raw.push(buildRulesSegment({
      arcDecision,
      eventPresent: hasEventDice,
      dailyItems,
      valveMode: effectiveValve,
      directiveStrength,
      allowPlayerImpersonation: allow,
      placeholders,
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
      eventDieTarget: placeholders?.eventTarget ? null : (eventDieTarget || (hasEventDice ? 'ambient' : null)),
      tracks: {
        playerDice: hasPlayerDice,
        arc: Boolean(arcSegment),
        daily: Boolean(dailySegment),
        eventDice: hasEventDice,
      },
      dailyTracks: [...new Set(dailyItems.map((item) => item.track))],
      placeholders: placeholders ? { ...placeholders } : null,
      preview: preview === true,
      directiveStrength,
      allowPlayerImpersonation: allow,
      storyHandSummary: summarizeArcHand(arcDecision),
      dailySummary: summarizeDaily(singleDecision, dailyItems, effectiveValve),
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
  }).fullText;
}
