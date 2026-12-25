/**
 * 「总体注入」检视器的纯数据层（零写入、零网络、零随机）。
 *
 * - buildInspectorPreview：按当前 lock 手牌 / 已挂起日常 / 已挂起双轨骰 / 当前阀位
 *   调用 composeDirectorPrompt 生成下轮预览；未确定的轨道输出 [发送时动态抽选]。
 * - buildLastPromptView：把上轮真实报告解析为可渲染的分段；兼容旧报告的 rawCue。
 */
import { buildArcTurnDecision, resolveArcSubState } from '../engines/arc/arcWeave.js';
import { resolveDailyValveMode, resolveEventDieTarget } from '../engines/arc/arcOrchestration.js';
import {
  PROMPT_DISABLED_TEXT,
  SEGMENT_COLORS,
  EVENT_TARGET_SHORT,
  EVENT_TARGET_LABELS,
  anyDailyTrackEnabled,
  composeDirectorPrompt,
  filterDailyDecisionTracks,
  filterEffectiveDailyDecision,
  isDailyTrackEnabled,
  resolvePromptGates,
} from '../promptComposer.js';
import { describeArmedRoll, getDiceSettings } from '../diceEngine.js';
import { resolveDomainContext } from '../singleTurnEngine.js';
import { normalizeAudienceMode } from '../constants.js';
import { normalizeNegativeRatio } from '../dailyDiversification.js';

const VALVE_SHORT = Object.freeze({ escort: '护航1/6', blend: '混音3/6', open: '全开6/6' });

const HEADING_RULES = Object.freeze([
  { key: 'playerDice', label: '玩家行动裁决', source: '玩家行动骰', re: /^【玩家行动裁决】/ },
  { key: 'arc', label: '宏观主线节奏', source: '故事链 · 织布引擎', re: /^【宏观主线(?:节奏|底色)】/ },
  { key: 'daily', label: '本轮日常火花', source: '日常 · 七板块', re: /^【(?:本轮日常(?:火花|七轨交火|六轨交火)|日常协同催化（节流混音）)】/ },
  { key: 'eventDice', label: '事件走势判定', source: '客观事件骰', re: /^【事件走势判定】/ },
  { key: 'rules', label: '导演守则', source: '四轨合流 · 写法约束', re: /^【导演守则】/ },
]);

function asText(value, max = 400) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function isDailyLikelyAvailable(globalSettings, chatState, armedDailyCue) {
  if (globalSettings?.enabled === false) return false;
  if (chatState?.dailyEnabled === false) return false;
  if (!anyDailyTrackEnabled(globalSettings)) return false;
  if (Number(chatState?.snoozeTurns) > 0) return false;
  if (chatState?.skipNextTurn) return false;
  return true;
}

function hasSomeDailyTrack(globalSettings, keys) {
  return keys.some((key) => isDailyTrackEnabled(globalSettings, key));
}

/** 把已挂起的日常 cue（previewNextDailyCue 形状）还原为 composeDirectorPrompt 的 singleDecision。 */
export function cueToSingleDecision(cue) {
  if (!cue || typeof cue !== 'object') return null;
  const items = Array.isArray(cue.items) ? cue.items.filter((item) => item && typeof item === 'object') : [];
  const cueText = cue.cueText || cue.cue || '';
  let finalItems = items;
  if (finalItems.length === 0) {
    if (cue.subtraction) {
      finalItems = [{
        track: 'negativeConstraints',
        text: cue.subtraction.text || cueText || '',
        title: cue.subtraction.label || cue.title || '写法约束',
        subtraction: cue.subtraction,
      }];
    } else if (cue.foreshadow) {
      finalItems = [{ track: 'foreshadowing', text: cueText || cue.foreshadow.text || '', foreshadow: cue.foreshadow }];
    } else if (cue.contrast) {
      finalItems = [{ track: 'contrast', text: cueText, contrast: cue.contrast }];
    } else {
      finalItems = [{
        track: 'cards',
        text: cueText || cue.cue || '',
        title: cue.title || '',
        moduleId: cue.moduleId || '',
      }];
    }
  }
  return {
    triggered: true,
    kind: cue.mode || 'card',
    moduleId: cue.moduleId || '',
    cardId: cue.cardId || '',
    title: cue.title || '',
    moduleName: cue.moduleName || '',
    cueText,
    items: finalItems,
    subtraction: cue.subtraction || null,
    foreshadow: cue.foreshadow || null,
    contrast: cue.contrast || null,
    turnPolarity: cue.turnPolarity ?? null,
    requestedPolarity: cue.requestedPolarity ?? null,
    audienceMode: cue.audienceMode ?? null,
  };
}

const AUDIENCE_SHORT = Object.freeze({ solo: '独处', duo: '双人', group: '群像' });

/**
 * 「总体注入」检视器顶部的日常引擎摘要（纯格式化，零副作用）。
 * 极性来源可为上轮报告或预览的已锁定决策；未知时显示占位文案。
 */
export function formatDailyEngineSummary({
  polarity = null,
  requestedPolarity = null,
  negativeRatio = 20,
  audienceMode = 'duo',
  placeholder = '发送时抽取',
} = {}) {
  const ratio = normalizeNegativeRatio(negativeRatio);
  const audience = normalizeAudienceMode(audienceMode, 'duo');
  const effective = polarity === 'positive' || polarity === 'negative' ? polarity : null;
  const requestedRaw = requestedPolarity === 'positive' || requestedPolarity === 'negative'
    ? requestedPolarity
    : effective;
  const fallback = Boolean(effective && requestedRaw && requestedRaw !== effective);
  const label = (value) => (value === 'positive' ? '☀️ 正面' : '⚡ 负面');
  const bare = (value) => (value === 'positive' ? '正面' : '负面');
  const polarityText = effective
    ? `本轮命中极性：${label(effective)}${fallback ? `（原抽${bare(requestedRaw)}，因合法候选为空自动回退${bare(effective)}）` : ''}`
    : `本轮命中极性：${placeholder}`;
  return {
    polarity: effective,
    requestedPolarity: requestedRaw,
    fallback,
    negativeRatio: ratio,
    audienceMode: audience,
    polarityText,
    ratioText: `当前极性配比：正 ${100 - ratio}% / 负 ${ratio}%`,
    audienceText: `场景门控：${AUDIENCE_SHORT[audience] || '双人'}`,
  };
}

function armedDiceDecision(info) {
  if (!info || info.stealth === true || info.roll == null) return null;
  return {
    roll: info.roll,
    difficultyLabel: info.difficultyLabel || '',
    tierLabel: info.tierLabel || '',
    tierShort: info.tierShort || '',
    tierCue: info.directive || '',
    directive: info.directive || '',
    intent: info.intent || '',
    anomaly: null,
    stealth: false,
  };
}

function firstText(value) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    for (const key of ['text', 'position', 'label', 'mode', 'slot']) {
      if (typeof value[key] === 'string' && value[key]) return value[key];
    }
  }
  return '';
}

/**
 * 零副作用下轮预览。
 *
 * @param {object} input
 * @param {object} input.chatState
 * @param {object} input.globalSettings
 * @param {object} [input.runtimeData]
 * @param {object|null} [input.armedDailyCue]
 * @param {object|null} [input.armedRoll]
 * @param {object|null} [input.armedEventRoll]
 */
export function buildInspectorPreview({
  chatState = {},
  globalSettings = {},
  runtimeData = null,
  armedDailyCue = null,
  stagedCue = null,
  armedRoll = null,
  armedEventRoll = null,
} = {}) {
  const lex = runtimeData?.storyLexicon || null;
  const arc = chatState?.activeArc || null;
  const gates = resolvePromptGates({ globalSettings, chatState });
  const masterEnabled = gates.masterEnabled;
  const arcActive = Boolean(gates.arcEnabled && arc && arc.paused !== true);
  const dailyAvailable = gates.dailyEnabled && isDailyLikelyAvailable(globalSettings, chatState, armedDailyCue);
  const armedCueAllowed = Boolean(dailyAvailable
    && armedDailyCue
    && filterDailyDecisionTracks(cueToSingleDecision(armedDailyCue), globalSettings));
  const effectiveArmedDailyCue = armedCueAllowed ? armedDailyCue : null;
  const stagedInput = stagedCue || chatState?.stagedCue || null;
  const valveMode = dailyAvailable
    ? resolveDailyValveMode(arcActive ? arc : null, globalSettings, { armedDailyCue: effectiveArmedDailyCue })
    : 'open';
  const subState = arcActive ? resolveArcSubState(arc) : null;
  const isPureSolo = resolveDomainContext(globalSettings || {}, chatState || {}, runtimeData).isPureSolo === true;
  const arcDecision = arcActive ? buildArcTurnDecision(arc, lex, { valveMode, isPureSolo }) : null;

  const diceSettings = getDiceSettings(globalSettings || {});
  const playerEnabled = gates.playerDiceEnabled && diceSettings.playerDiceEnabled !== false;
  const eventEnabled = gates.eventDiceEnabled && diceSettings.eventDiceEnabled === true;
  // 先按当前全局设置解析已挂起骰；明骰才展示点数，暗骰一律保持动态占位。
  const playerInfo = describeArmedRoll(armedRoll || chatState?.stagedRoll || null, chatState, runtimeData, globalSettings) || null;
  const eventInfo = describeArmedRoll(armedEventRoll || null, chatState, runtimeData, globalSettings) || null;
  const playerDecision = playerEnabled ? armedDiceDecision(playerInfo) : null;
  const eventDecision = eventEnabled ? armedDiceDecision(eventInfo) : null;

  const dailyInEscort = valveMode === 'escort';
  const dailyKeysAllowed = valveMode === 'escort'
    ? ['negativeConstraints']
    : valveMode === 'blend'
      ? ['contrast', 'foreshadowing', 'negativeConstraints']
      : ['cards', 'slots', 'furnace', 'contrast', 'foreshadowing', 'negativeConstraints'];
  const dailyTracksAvailable = dailyAvailable && hasSomeDailyTrack(globalSettings, dailyKeysAllowed);
  const stagedSingle = dailyAvailable && stagedInput
    ? filterDailyDecisionTracks(stagedInput.singleDecision || null, globalSettings)
    : null;
  const singleDecision = filterEffectiveDailyDecision(armedCueAllowed
    ? cueToSingleDecision(effectiveArmedDailyCue)
    : stagedSingle, gates, globalSettings);

  const placeholders = {
    playerDice: Boolean(playerEnabled && !playerDecision),
    eventDice: Boolean(eventEnabled && !eventDecision),
    daily: Boolean(!singleDecision && dailyTracksAvailable && !dailyInEscort),
    dailyRules: Boolean(!singleDecision && dailyTracksAvailable),
    eventTarget: false,
  };

  const estimateDailyCore = (() => {
    if (singleDecision) {
      if (singleDecision.triggered !== true) return false;
      const items = Array.isArray(singleDecision.items) ? singleDecision.items : [];
      if (items.length > 0) return items.some((item) => item && item.track !== 'negativeConstraints');
      return singleDecision.kind !== 'subtraction'
        && singleDecision.moduleId !== 'negativeConstraints'
        && !singleDecision.subtraction;
    }
    return false;
  })();

  // 事件骰四态：日常未挂起时，both/daily/arc 取决于发送时的实际产出，预览标注动态。
  let eventDieTarget = null;
  if (eventEnabled) {
    eventDieTarget = resolveEventDieTarget({
      hasArcOutput: Boolean(arcDecision),
      hasDailyCore: estimateDailyCore || Boolean(dailyTracksAvailable && !dailyInEscort),
      escort: valveMode === 'escort',
      valveMode,
      subState,
      armedDailyCue: effectiveArmedDailyCue,
    });
    // 只要本轮日常仍需发送时摇骰，事件骰锚点就随日常是否出货而变（含已挂起事件骰）。
    if (!singleDecision && dailyAvailable && dailyTracksAvailable && !dailyInEscort) {
      placeholders.eventTarget = true;
      eventDieTarget = null;
    }
  }

  const composed = composeDirectorPrompt({
    arcDecision,
    singleDecision,
    diceDecision: playerDecision,
    eventDiceDecision: eventDecision,
    eventDieTarget,
    valveMode,
    directiveStrength: globalSettings?.directiveStrength || 'standard',
    allowPlayerImpersonation: globalSettings?.allowPlayerImpersonation === true,
    placeholders,
    preview: true,
    globalSettings,
    chatState,
  });

  return {
    ...composed,
    preview: true,
    valveMode,
    valveShort: VALVE_SHORT[valveMode] || valveMode,
    eventDieTarget: composed.meta?.eventDieTarget || null,
    eventDieTargetShort: EVENT_TARGET_SHORT[composed.meta?.eventDieTarget] || '',
    eventDieTargetLabel: EVENT_TARGET_LABELS[composed.meta?.eventDieTarget] || '',
    arcSubState: subState,
    hasArc: Boolean(arcDecision),
    hasDailyCue: Boolean(singleDecision),
    placeholders,
    gates,
    disabled: gates.disabled,
    disabledReason: gates.disabled ? PROMPT_DISABLED_TEXT : '',
    chars: composed.fullText.length,
    estTokens: Math.ceil(composed.fullText.length / 1.5),
    dailyStatus: {
      polarity: singleDecision?.turnPolarity ?? singleDecision?.decisionMeta?.polarity ?? null,
      requestedPolarity: singleDecision?.requestedPolarity ?? singleDecision?.decisionMeta?.requestedPolarity ?? null,
      negativeRatio: normalizeNegativeRatio(globalSettings?.dailyNegativeRatio),
      audienceMode: normalizeAudienceMode(singleDecision?.audienceMode ?? chatState?.dailyAudienceMode, 'duo'),
      hasCue: Boolean(singleDecision),
    },
  };
}

function normalizeSegmentOffsets(text, rawSegments) {
  const out = [];
  for (const item of Array.isArray(rawSegments) ? rawSegments : []) {
    if (!item || typeof item !== 'object') continue;
    let start = Number(item.start);
    let end = Number(item.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || start >= text.length) continue;
    start = Math.floor(start);
    end = Math.min(text.length, Math.floor(end));
    const segmentText = text.slice(start, end);
    if (!segmentText.trim()) continue;
    out.push({
      key: item.key || 'segment',
      label: item.label || item.key || '片段',
      source: item.source || '',
      text: segmentText,
      start,
      end,
      placeholder: item.placeholder === true,
      color: SEGMENT_COLORS[item.key] || SEGMENT_COLORS.rules,
    });
  }
  return out;
}

/** 报告无 segmentsMeta（例如旧档）时，按五段标题在全文里重新切段。 */
export function splitPromptByHeadings(text) {
  const source = String(text || '');
  if (!source.trim()) return [];
  const hits = [];
  let cursor = 0;
  for (const line of source.split('\n')) {
    for (const rule of HEADING_RULES) {
      if (rule.re.test(line)) {
        hits.push({ rule, start: cursor });
        break;
      }
    }
    cursor += line.length + 1;
  }
  if (hits.length === 0) return [];
  return hits.map((hit, index) => {
    const end = index + 1 < hits.length ? hits[index + 1].start : source.length;
    const segmentText = source.slice(hit.start, end).replace(/\n$/, '');
    return {
      key: hit.rule.key,
      label: hit.rule.label,
      source: hit.rule.source,
      text: segmentText,
      start: hit.start,
      end,
      placeholder: false,
      color: SEGMENT_COLORS[hit.rule.key] || SEGMENT_COLORS.rules,
    };
  });
}

function inferTracksFromSegments(segments) {
  const keys = new Set((segments || []).map((segment) => segment.key));
  return {
    playerDice: keys.has('playerDice'),
    arc: keys.has('arc'),
    daily: keys.has('daily'),
    eventDice: keys.has('eventDice'),
  };
}

/**
 * 上轮真实报告 → 检视器视图。兼容新报告（composedPrompt / segmentsMeta）
 * 与旧报告（deliveryCheck.appendedTail / rawCue）。
 */
export function buildLastPromptView(report) {
  if (!report || typeof report !== 'object') {
    return {
      available: false, text: '', segments: [], tracks: null, chars: 0, estTokens: 0,
      valveMode: null, valveShort: '', eventDieTarget: null, injectSlot: '', decisionXray: null,
      polarity: null, requestedPolarity: null, audienceMode: null,
      status: 'never', reasonText: '', empty: false, disabled: false,
    };
  }
  const text = String(
    report.composedPrompt
    || report.deliveryCheck?.appendedTail
    || report.rawCue
    || '',
  );
  const segments = normalizeSegmentOffsets(text, report.segmentsMeta)
    .concat([]);
  const effectiveSegments = segments.length > 0 ? segments : splitPromptByHeadings(text);
  // 报告落盘超预算时 composedPrompt 会被截断且 segmentsMeta 被清空：
  // 此时若事件骰段恰好落在截断尾巴之外，仅靠剩余标题会误判该轨未运行。
  // 因此标题推断之外再以报告中仍然保留的骰面/摘要字段做并集兜底。
  const inferred = effectiveSegments.length > 0
    ? inferTracksFromSegments(effectiveSegments)
    : { playerDice: false, arc: false, daily: false, eventDice: false };
  const tracks = report.tracks && typeof report.tracks === 'object'
    ? {
      playerDice: report.tracks.playerDice === true,
      arc: report.tracks.arc === true,
      daily: report.tracks.daily === true,
      eventDice: report.tracks.eventDice === true,
    }
    : {
      playerDice: inferred.playerDice || report.diceRoll != null,
      arc: inferred.arc || Boolean(report.arcSubState || report.arcStage || report.storyHandSummary),
      daily: inferred.daily || Boolean(report.dailySummary || report.summaryTitle || report.dailyItems?.length),
      eventDice: inferred.eventDice || report.eventDiceRoll != null,
    };
  const valve = ['escort', 'blend', 'open'].includes(report.valveMode) ? report.valveMode : null;
  const target = ['both', 'arc', 'daily', 'ambient'].includes(report.eventDieTarget) ? report.eventDieTarget : null;
  return {
    available: true,
    empty: !text,
    disabled: !text && report.status === 'injected',
    text,
    segments: effectiveSegments,
    tracks,
    chars: Number(report.charCount) || text.length,
    estTokens: Number(report.estTokens) || Math.ceil(text.length / 1.5),
    valveMode: valve,
    valveShort: valve ? (VALVE_SHORT[valve] || valve) : '',
    eventDieTarget: target,
    eventDieTargetShort: target ? (EVENT_TARGET_SHORT[target] || '') : '',
    injectSlot: firstText(report.injectSlot || report.deliveryCheck?.position || report.injectionMode || ''),
    decisionXray: report.decisionXray || report.dailyDecisionMeta || null,
    polarity: report.polarity || report.dailyDecisionMeta?.polarity || null,
    requestedPolarity: report.requestedPolarity || report.dailyDecisionMeta?.requestedPolarity || null,
    audienceMode: report.audienceMode || report.dailyDecisionMeta?.audienceMode || null,
    status: report.status || (text ? 'injected' : 'skipped'),
    reasonText: asText(report.reasonText || report.skipReason || '', 200),
    summaryTitle: asText(report.summaryTitle || report.dailySummary || report.storyHandSummary || '', 80),
  };
}

export { VALVE_SHORT };
