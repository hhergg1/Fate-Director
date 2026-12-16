/**
 * 零副作用纯规划管线（v2.0）：只读 chatState / chat，产出四轨决策与报告。
 * 不修改 chatState、不落盘、不改写 host.chat；所有“预订 / 核销”动作由提交阶段执行。
 */
import { ALLOWED_GENERATION_TYPES } from '../../constants.js';
import {
  planSingleTurn,
  resolveDomainContext,
} from '../../singleTurnEngine.js';
import {
  describeArmedRoll,
  getDiceSettings,
  roll1d100,
  rollEvent1d100,
  stagedRollToDecision,
} from '../../diceEngine.js';
import { composeDirectorPrompt } from '../../promptComposer.js';
import { isDecisionAvailable } from '../../decisionGateway.js';
import { enforceReportByteBudget } from '../../core/reportBudget.js';
import {
  SUB_STATE_LABELS,
  buildArcTurnDecision,
  planArcSwipe,
  resolveDailyValveMode,
  resolveEscortNegativeDomains,
  resolveEventDieTarget,
} from '../../storyArcEngine.js';
import { runDirectorBrain } from './directorBrain.js';

export const SKIP_REASON_TEXT = {
  skipped_prob: '概率空抽',
  skipped_cooldown: '冷静期休息',
  skipped_snooze: '休眠中',
  skipped_disabled: '总开关已暂停',
  skipped_type: '非正常发送类型',
  skipped_group_dedup: '群聊首条已触发',
  skipped_empty: '当前池无可用卡',
  skipped_manual: '已手动取消本轮注入',
  skipped_off: '日常与故事链均已暂停',
};

export function mapSingleReasonToStatus(reason) {
  if (reason === 'snoozed') return 'skipped_snooze';
  if (reason === 'cooldown') return 'skipped_cooldown';
  if (reason === 'empty_pool' || reason === 'empty_cards') return 'skipped_empty';
  return 'skipped_prob';
}

export function diceReportFields(dice) {
  if (!dice) return {};
  return {
    diceRoll: dice.roll,
    diceTier: dice.tierLabel || '',
    diceTierShort: dice.tierShort || '',
    diceTierColor: dice.tierColor || '',
    diceVisibility: dice.visibility === 'stealth' ? 'stealth' : 'visible',
    diceDirective: dice.directive || dice.tierCue || '',
    diceAnomaly: dice.anomalyText || dice.anomaly || '',
  };
}

export function eventDiceReportFields(dice) {
  if (!dice) return {};
  return {
    eventDiceRoll: dice.roll,
    eventDiceTier: dice.tierLabel || '',
    eventDiceTierShort: dice.tierShort || '',
    eventDiceTierColor: dice.tierColor || '',
    eventDiceVisibility: dice.visibility === 'stealth' ? 'stealth' : 'visible',
    eventDiceDirective: dice.directive || dice.tierCue || '',
    eventDiceAnomaly: dice.anomalyText || dice.anomaly || '',
  };
}

function emptyDecision() {
  return {
    cueText: '',
    arcDecision: null,
    singleDecision: null,
    diceDecision: null,
    eventDiceDecision: null,
    arcRolledHand: null,
    arcSwipePlan: null,
    arcCommitEnabled: false,
  };
}

function dailyExtraCount(single) {
  const n = Array.isArray(single?.items) ? single.items.length : 0;
  return Math.max(0, n - 1);
}

function summarizeDailyItems(single) {
  const items = Array.isArray(single?.items) ? single.items : [];
  if (items.length === 0) return undefined;
  return items.map((item) => ({
    track: item.track || '',
    icon: item.moduleIcon || '🃏',
    name: item.trackName || item.moduleName || '',
    short: item.shortLabel || '',
    title: item.title || '',
    text: String(item.text || '').slice(0, 160),
  }));
}

function dailyHasCore(single) {
  if (!single || single.triggered !== true) return false;
  const items = Array.isArray(single.items) ? single.items : [];
  if (items.length === 0) return single.kind !== 'subtraction' && single.moduleId !== 'negativeConstraints';
  return items.some((item) => item && item.track !== 'negativeConstraints');
}

function findLastAiIndex(host) {
  const chat = Array.isArray(host?.chat) ? host.chat : [];
  for (let i = chat.length - 1; i >= 0; i -= 1) {
    const m = chat[i];
    if (m && !m.is_user && !m.is_system) return i;
  }
  return null;
}

function baseReserve(chatState, overrides = {}) {
  return {
    stagedRollId: null,
    stagedCueId: null,
    hadArmedRoll: false,
    armedRollId: null,
    hadArmedEventRoll: false,
    armedEventId: null,
    hadArmedDailyCue: false,
    armedDailyId: null,
    usedForce: false,
    usedSkipNextTurn: Boolean(chatState?.skipNextTurn),
    usedStagedCue: false,
    ...overrides,
  };
}

function buildInjectSlot(injectionMode) {
  return injectionMode === 'd0_system'
    ? { channel: 'd0_system', targetRole: 'system', position: 'IN_CHAT @0 · 系统提示' }
    : { channel: 'user_tail', targetRole: 'user', position: '最后一条 user 消息尾部' };
}

function skipResult({
  status,
  reasonText,
  chatState,
  valveMode = 'open',
  reservePlan,
  decision = emptyDecision(),
  turnIndex = 0,
  isSwipeOrRegen = false,
  dailyActive = false,
  escort = false,
  stripInlineFromUserTail = false,
  injectSlot = null,
  dailyItems = undefined,
  decisionXray = null,
  dailyDecisionMeta = null,
}) {
  const report = enforceReportByteBudget({
    status,
    timestamp: Date.now(),
    turnIndex,
    reasonText,
    summaryTitle: '',
    charCount: 0,
    estTokens: 0,
    composedPrompt: '',
    segmentsMeta: [],
    valveMode,
    eventDieTarget: null,
    storyHandSummary: '',
    dailySummary: '',
    decisionXray: decisionXray || null,
    injectSlot: injectSlot || null,
    deliveryCheck: null,
    dailyDecisionMeta: dailyDecisionMeta || decision?.singleDecision?.decisionMeta || null,
    ...(dailyItems ? { dailyItems: summarizeDailyItems({ items: dailyItems }) } : {}),
  }, 3900);
  return {
    status,
    blocked: false,
    skipReason: reasonText,
    cueText: '',
    decision,
    report,
    reservePlan,
    usedForce: reservePlan.usedForce,
    isSwipeOrRegen,
    dailyActive,
    escort,
    valveMode,
    stripInlineFromUserTail,
  };
}

/**
 * @returns {{status:string, blocked:boolean, skipReason:string, cueText:string, decision:object,
 *   report:object, reservePlan:object, usedForce:boolean, isSwipeOrRegen:boolean,
 *   dailyActive:boolean, valveMode:'escort'|'blend'|'open', stripInlineFromUserTail:boolean}}
 */
export async function runDecisionPipeline({
  host,
  chatState,
  globalSettings,
  runtimeData,
  probe,
  type,
  inlineSpec = null,
  armedOneShotRoll = null,
  armedEventRoll = null,
  armedDailyCue = null,
  forceNextTrigger = false,
  turnHistory = null,
  rng = Math.random,
  signal = null,
  fetchImpl = null,
}) {
  const injectionMode = globalSettings?.injectionMode || 'user_tail';
  const stripInlineFromUserTail = Boolean(inlineSpec);
  const injectSlot = buildInjectSlot(injectionMode);
  const isSwipeOrRegen = type === 'swipe' || type === 'regenerate';

  if (!ALLOWED_GENERATION_TYPES.has(type)) {
    const blocked = skipResult({
      status: 'skipped_type',
      reasonText: `${SKIP_REASON_TEXT.skipped_type} (${type})`,
      chatState,
      valveMode: 'open',
      reservePlan: baseReserve(chatState),
      turnIndex: probe?.turnCount || 0,
      isSwipeOrRegen,
      dailyActive: false,
      stripInlineFromUserTail,
      injectSlot,
    });
    return { ...blocked, blocked: true };
  }

  const lexicon = runtimeData?.storyLexicon || null;
  const stagedRoll = chatState?.stagedRoll || null;
  const stagedDecision = stagedRoll && stagedRoll.roll != null
    ? stagedRollToDecision(stagedRoll, { chatState, runtimeData, globalSettings })
    : null;
  const diceSettings = getDiceSettings(globalSettings);
  const playerDiceEnabled = diceSettings.playerDiceEnabled !== false;
  const eventDiceEnabled = diceSettings.eventDiceEnabled === true;
  const autoDice = chatState?.diceAutoEveryTurn === true;
  const autoSpec = autoDice && playerDiceEnabled ? { mode: 'normal', modifier: 0, intent: '' } : null;
  const armedSpec = inlineSpec || armedOneShotRoll || null;
  const effectiveRollSpec = armedSpec || (stagedDecision
    ? { mode: stagedDecision.mode, modifier: stagedDecision.modifier, intent: stagedDecision.intent, scaleId: stagedDecision.dialId }
    : autoSpec);
  const preRolledDice = !inlineSpec && stagedDecision ? stagedDecision : null;
  const preRolledEvent = armedEventRoll && armedEventRoll.roll != null
    ? describeArmedRoll(armedEventRoll, chatState, runtimeData, globalSettings)
    : null;
  const eventSpec = armedEventRoll || (autoDice && eventDiceEnabled ? { mode: 'normal', modifier: 0, intent: '' } : null);
  const hasDice = Boolean(armedSpec || preRolledDice || (playerDiceEnabled && autoDice) || eventSpec || preRolledEvent);

  // 三引擎独立判定：总开关/休眠仅暂停日常与故事链，1d100 永远独立。
  const masterAwake = globalSettings?.enabled !== false && !(chatState?.snoozeTurns > 0);
  const domainContext = resolveDomainContext(globalSettings, chatState);
  const dailyIsPureSolo = domainContext.isPureSolo === true;

  // ---- 故事链：普通发送只读当前 pendingHand；Swipe 使用纯回滚计划（不改 state） ----
  let arcForTurn = null;
  let arcSwipePlan = null;
  let arcCommitEnabled = false;
  if (masterAwake && globalSettings?.arcEnabled !== false && chatState?.activeArc && !chatState.activeArc.paused) {
    if (isSwipeOrRegen) {
      const targetAiIndex = findLastAiIndex(host);
      const plan = planArcSwipe(chatState.activeArc, {
        targetMesId: targetAiIndex,
        lexicon,
        arcRerollOnSwipe: globalSettings?.arcRerollOnSwipe !== false,
        dailyIsPureSolo,
        rng,
      });
      if (plan.matched) {
        arcForTurn = plan.workingArc;
        arcSwipePlan = plan;
        arcCommitEnabled = true;
      }
    } else {
      arcForTurn = chatState.activeArc;
      arcCommitEnabled = true;
    }
  }
  const arcActive = Boolean(arcForTurn && arcForTurn.paused !== true);
  const valveMode = arcActive
    ? resolveDailyValveMode(arcForTurn, globalSettings, { armedDailyCue })
    : 'open';
  const escort = arcActive && valveMode === 'escort';
  const escortDomains = escort ? resolveEscortNegativeDomains(arcForTurn, domainContext.activeDomains) : null;
  const arcDecision = arcActive
    ? buildArcTurnDecision(arcForTurn, lexicon, { valveMode, isPureSolo: dailyIsPureSolo })
    : null;
  const arcRolledHand = arcSwipePlan ? arcSwipePlan.hand : (arcActive ? arcForTurn.pendingHand || null : null);
  if (!arcActive || !arcDecision) arcCommitEnabled = false;

  const groupDeduped = Boolean(
    probe?.isGroup
    && globalSettings?.groupFirstOnly
    && !isSwipeOrRegen
    && !effectiveRollSpec
    && !chatState?.stagedCue
    && !armedDailyCue
    && probe?.lastUserHash
    && chatState?.lastGroupUserHash === probe.lastUserHash,
  );
  const dailyActive = Boolean(
    masterAwake
    && chatState?.dailyEnabled !== false
    && !chatState?.skipNextTurn
    && !groupDeduped,
  );
  const activeStaged = dailyActive ? (chatState?.stagedCue || null) : null;
  const armedDailyDecision = armedDailyCue
    ? {
      triggered: true,
      kind: armedDailyCue.mode || 'card',
      items: Array.isArray(armedDailyCue.items) ? armedDailyCue.items : [],
      moduleId: armedDailyCue.moduleId || '',
      moduleName: armedDailyCue.moduleName || '',
      moduleIcon: armedDailyCue.moduleIcon || '🃏',
      cardId: armedDailyCue.cardId || '',
      title: armedDailyCue.title || '',
      level: armedDailyCue.intensity || 'L1',
      mood: armedDailyCue.mood || '',
      focus: armedDailyCue.focus || '',
      cueText: armedDailyCue.cue || '',
      motifs: Array.isArray(armedDailyCue.motifs) ? armedDailyCue.motifs : [],
      phase: armedDailyCue.phase || null,
      lens: armedDailyCue.lens || null,
      contrast: armedDailyCue.contrast || null,
      subtraction: armedDailyCue.subtraction || null,
      foreshadow: armedDailyCue.foreshadow || null,
      shuffleUpdate: armedDailyCue.moduleId && armedDailyCue.moduleId !== 'contrast'
        ? { moduleId: armedDailyCue.moduleId, cardId: armedDailyCue.cardId || '', reset: false }
        : null,
      armedDaily: true,
    }
    : null;

  const decisionOn = globalSettings?.dailySelectorMode === 'decision' && isDecisionAvailable(globalSettings);

  // Swipe / 重生成联动：纯计算，不写回任何状态。
  let swipeStagedCue = activeStaged;
  let swipePreRolledDice = preRolledDice;
  let swipeRollSpec = effectiveRollSpec;
  let swipePreRolledEvent = preRolledEvent;
  let swipeEventSpec = eventSpec;
  let swipeDailyPreResolved = false;
  const swipeRerollActive = Boolean(
    globalSettings?.swipePolicy === 'reroll'
    && isSwipeOrRegen
    && !inlineSpec
    && turnHistory
    && turnHistory.userHash === probe?.lastUserHash,
  );
  const swipeRerollExcludes = swipeRerollActive
    ? [
      ...(turnHistory?.triedCardIds || []),
      ...(chatState?.stagedCue?.cardId ? [chatState.stagedCue.cardId] : []),
    ]
    : null;
  if (swipeRerollActive) {
    if (dailyActive) {
      if (chatState?.stagedCue?.manualStaged === true) {
        swipeStagedCue = chatState.stagedCue;
      } else {
        swipeStagedCue = null;
        if (!decisionOn) {
          const fresh = planSingleTurn(chatState, globalSettings, runtimeData, probe, {
            valveMode,
            escortDomains,
            forceTrigger: true,
            excludeCardIds: swipeRerollExcludes,
            rng,
            domainContext,
          });
          if (fresh?.triggered) {
            swipeStagedCue = { singleDecision: fresh, cardId: fresh.cardId || '', title: fresh.title || '', rawCue: '' };
          }
          swipeDailyPreResolved = true;
        }
      }
    }
    const wantDice = autoDice || turnHistory.originalRollMeta?.hadRoll === true;
    if (wantDice) {
      if (chatState?.stagedRoll?.manualStaged === true) {
        swipePreRolledDice = stagedRollToDecision(chatState.stagedRoll, { chatState, runtimeData, globalSettings });
      } else {
        const meta = turnHistory.originalRollMeta || {};
        const spec = {
          mode: meta.mode || 'normal',
          modifier: Number(meta.modifier || 0),
          intent: meta.intent || '',
          scaleId: meta.scaleId || null,
        };
        swipePreRolledDice = roll1d100(spec, chatState, runtimeData, globalSettings, rng);
      }
      swipeRollSpec = null;
    }
    const wantEvent = eventDiceEnabled || turnHistory.originalRollMeta?.hadEvent === true;
    if (wantEvent) {
      if (armedEventRoll?.manualStaged === true) {
        swipePreRolledEvent = describeArmedRoll(armedEventRoll, chatState, runtimeData, globalSettings);
      } else {
        const meta = turnHistory.originalRollMeta?.eventRollMeta || {};
        swipePreRolledEvent = rollEvent1d100(meta, chatState, runtimeData, globalSettings, rng);
      }
      swipeEventSpec = null;
    }
  }
  const hasSwipeDice = Boolean(swipeRollSpec || swipePreRolledDice);
  const hasSwipeEvent = Boolean(swipeEventSpec || swipePreRolledEvent);

  if (!hasDice && !hasSwipeDice && !hasSwipeEvent && !arcActive && !dailyActive) {
    if (groupDeduped) {
      return skipResult({
        status: 'skipped_prob',
        reasonText: SKIP_REASON_TEXT.skipped_group_dedup,
        chatState,
        valveMode,
        reservePlan: baseReserve(chatState),
        turnIndex: probe?.turnCount || 0,
        isSwipeOrRegen,
        dailyActive,
        escort,
        stripInlineFromUserTail,
        injectSlot,
      });
    }
    const status = globalSettings?.enabled === false
      ? 'skipped_disabled'
      : chatState?.snoozeTurns > 0
        ? 'skipped_snooze'
        : chatState?.skipNextTurn
          ? 'skipped_manual'
          : 'skipped_off';
    return skipResult({
      status,
      reasonText: SKIP_REASON_TEXT[status] || '本轮机位为空',
      chatState,
      valveMode,
      reservePlan: baseReserve(chatState),
      turnIndex: probe?.turnCount || 0,
      isSwipeOrRegen,
      dailyActive,
      escort,
      stripInlineFromUserTail,
      injectSlot,
    });
  }

  // Swipe + swipePolicy=lock：日常 / 骰子沿用上一楼决策，但故事链仍按自身回滚计划重算。
  const lastLock = chatState?.lastTurnLock || null;
  const lockedLast = (
    (globalSettings?.swipePolicy || 'lock') === 'lock'
    && isSwipeOrRegen
    && !inlineSpec
    && !armedOneShotRoll
    && !armedDailyCue
    && !swipeRerollActive
    && !swipeStagedCue
    && lastLock
    && lastLock.userHash === probe?.lastUserHash
    && lastLock.decision
    && lastLock.decision.cueText
    && (!lastLock.decision.arcDecision || arcActive)
    && (!lastLock.decision.singleDecision || dailyActive)
  ) ? lastLock.decision : null;

  const usedForce = Boolean(forceNextTrigger);
  const forceDaily = usedForce || swipeRerollActive || Boolean(swipeStagedCue?.manualStaged);
  let singleDecision = armedDailyDecision || swipeStagedCue?.singleDecision || (lockedLast ? (lockedLast.singleDecision || null) : null);
  const coreLocked = Boolean(singleDecision);
  let decisionXray = null;
  let brainMeta = null;
  let localRateBlocked = false;
  let brainAttempted = false;

  if (!lockedLast && !swipeDailyPreResolved && dailyActive && !coreLocked) {
    let localNeeded = true;
    if (decisionOn) {
      let callBrain = true;
      if (!forceDaily && !escort && globalSettings?.decisionControlsTrigger === false) {
        let rate = Number(globalSettings?.triggerRate ?? 70);
        if ((chatState?.emptyStreak || 0) >= Number(globalSettings?.pityThreshold ?? 2)) rate = 95;
        callBrain = rng() * 100 < rate;
        localRateBlocked = !callBrain;
      }
      if (callBrain) {
        brainAttempted = true;
        const brain = await runDirectorBrain({
          host,
          chatState,
          globalSettings,
          runtimeData,
          probe,
          dailyCoreLocked: false,
          dailyActive: true,
          escort,
          valveMode,
          escortDomains,
          armedDailyCue,
          arcOverride: arcForTurn,
          excludeCardIds: swipeRerollExcludes,
          force: forceDaily,
          rng,
          fetchImpl,
          signal,
        });
        if (!brain.fallbackLocal && !brain.skipped) {
          singleDecision = brain.singleDecision || null;
          decisionXray = brain.xray || null;
          brainMeta = brain.meta ? {
            source: 'decision',
            mode: brain.meta.mode,
            durationMs: brain.meta.durationMs,
            protocolUsed: brain.meta.protocolUsed,
            questionCount: brain.meta.questionCount,
          } : null;
          localNeeded = false;
        }
      } else {
        localNeeded = false;
      }
    }
    if (localNeeded && !localRateBlocked && !signal?.aborted) {
      // 决策关闭 / 决策失败 / 无题：一次降级为本地调度；绝不再发起第二次 HTTP。
      singleDecision = planSingleTurn(chatState, globalSettings, runtimeData, probe, {
        valveMode,
        escortDomains,
        forceTrigger: forceDaily,
        excludeCardIds: swipeRerollActive ? swipeRerollExcludes : null,
        rng,
        domainContext,
      });
    }
  }

  let diceDecision = lockedLast
    ? (lockedLast.diceDecision || null)
    : (swipePreRolledDice || (swipeRollSpec
      ? roll1d100(swipeRollSpec, chatState, runtimeData, globalSettings, rng)
      : null));
  if (diceDecision && !diceDecision.visibility) {
    diceDecision = { ...diceDecision, visibility: diceSettings.visibilityMode };
  }
  let eventDiceDecision = lockedLast
    ? (lockedLast.eventDiceDecision || null)
    : (swipePreRolledEvent || (swipeEventSpec
      ? rollEvent1d100(swipeEventSpec, chatState, runtimeData, globalSettings, rng)
      : null));
  if (eventDiceDecision && !eventDiceDecision.visibility) {
    eventDiceDecision = {
      ...eventDiceDecision,
      visibility: eventDiceDecision.stealth ? 'stealth' : diceSettings.visibilityMode,
    };
  }

  // ---- 事件骰四态动态锚定：故事链 / 日常 / 双轨并发 / 外部局势 ----
  const hasDailyCore = dailyHasCore(singleDecision);
  const eventDieTarget = resolveEventDieTarget({
    hasArcOutput: Boolean(arcDecision),
    hasDailyCore,
    escort,
    valveMode,
    subState: arcDecision?.subState || null,
    armedDailyCue,
  });

  const composed = composeDirectorPrompt({
    arcDecision,
    singleDecision,
    diceDecision,
    eventDiceDecision,
    eventDieTarget,
    valveMode,
    directiveStrength: globalSettings?.directiveStrength || 'standard',
    allowPlayerImpersonation: globalSettings?.allowPlayerImpersonation === true,
  });
  const cueText = composed.fullText;
  const promptMeta = composed.meta;

  const reservePlan = baseReserve(chatState, {
    stagedRollId: swipePreRolledDice ? (chatState?.stagedRoll?.id || null) : null,
    stagedCueId: swipeStagedCue && chatState?.stagedCue && swipeStagedCue === chatState.stagedCue
      ? (chatState.stagedCue.id || 'staged')
      : null,
    usedStagedCue: Boolean(swipeStagedCue) && !armedDailyCue && swipeStagedCue === chatState?.stagedCue,
    hadArmedRoll: Boolean(armedOneShotRoll) && !inlineSpec,
    armedRollId: inlineSpec ? null : (armedOneShotRoll?.armedId || null),
    hadArmedEventRoll: Boolean(armedEventRoll),
    armedEventId: armedEventRoll?.armedId || null,
    hadArmedDailyCue: Boolean(armedDailyCue),
    armedDailyId: armedDailyCue?.armedId || null,
    usedForce,
  });

  if (!cueText) {
    const status = mapSingleReasonToStatus(singleDecision?.reason);
    const isSilence = singleDecision?.reason === 'decision_silence';
    return skipResult({
      status,
      reasonText: isSilence ? 'AI 判断本轮不宜插话：剧情紧凑，不打扰' : (SKIP_REASON_TEXT[status] || '概率空抽'),
      chatState,
      valveMode,
      reservePlan,
      decision: {
        ...emptyDecision(),
        arcDecision,
        singleDecision,
        diceDecision,
        eventDiceDecision,
        decisionXray,
        brainMeta,
        eventDieTarget,
        valveMode,
      },
      turnIndex: probe?.turnCount || 0,
      isSwipeOrRegen,
      dailyActive,
      escort,
      stripInlineFromUserTail,
      injectSlot,
      decisionXray,
      dailyDecisionMeta: singleDecision?.decisionMeta || brainMeta,
    });
  }

  const decision = {
    cueText,
    arcDecision,
    singleDecision,
    diceDecision,
    eventDiceDecision,
    decisionXray,
    brainMeta,
    eventDieTarget,
    valveMode,
    segments: composed.segments,
    promptMeta,
    arcRolledHand,
    arcSwipePlan,
    arcCommitEnabled: Boolean(arcCommitEnabled && arcDecision),
    brainAttempted,
    // 供事务机 / 旧 UI 读取的兼容投影
    eventDieTargetLabel: eventDieTarget,
  };

  const summaryTitle = arcDecision
    ? `📖 第${arcDecision.actNumber}幕·${arcDecision.beatIndex + 1}/${arcDecision.beatCount}节·${SUB_STATE_LABELS[arcDecision.subState] || arcDecision.subState}`
    : singleDecision?.triggered
      ? `${singleDecision.moduleIcon || '🃏'} ${singleDecision.title || ''}${dailyExtraCount(singleDecision) > 0 ? ` +${dailyExtraCount(singleDecision)}` : ''}`
      : diceDecision ? `🎲 ${diceDecision.roll} · ${diceDecision.tierLabel}` : '✦ 命运微导演';

  const d0Cue = injectionMode === 'd0_system' ? String(cueText || '').slice(0, 600) : '';
  const deliveryCheck = injectionMode === 'd0_system'
    ? {
      attached: true,
      channel: 'd0_system',
      targetRole: 'system',
      position: 'IN_CHAT @0 · 系统提示',
      appendedTail: d0Cue,
      charCount: d0Cue.length,
      estTokens: Math.ceil(d0Cue.length / 1.5),
      tailPreview: cueText.slice(-220),
    }
    : {
      attached: false,
      channel: 'user_tail',
      targetRole: 'user',
      position: '最后一条 user 消息尾部',
      appendedTail: '',
      charCount: 0,
      estTokens: 0,
      tailPreview: '',
    };

  const diceOnly = Boolean((diceDecision || eventDiceDecision) && !arcDecision && !singleDecision?.triggered);
  const arcCutLabel = arcDecision?.vectorCard?.dimId
    ? `${arcDecision.vectorCard.dimId}·${arcDecision.vectorCard.dimName || ''}${arcDecision.vectorCard.text ? `×${arcDecision.vectorCard.text.slice(0, 8)}` : ''}`.slice(0, 32)
    : undefined;
  const arcStageLabel = arcDecision ? `${arcDecision.beatIndex + 1}/${arcDecision.beatCount}` : undefined;
  const estTokens = Math.ceil(cueText.length / 1.5);

  const report = enforceReportByteBudget({
    status: 'injected',
    timestamp: Date.now(),
    turnIndex: probe?.turnCount || 0,
    summaryTitle,
    charCount: cueText.length,
    estTokens,
    // ---- v2.0 统一总令与段偏移（「总体注入」唯一数据源） ----
    composedPrompt: cueText,
    segmentsMeta: promptMeta.segmentsMeta,
    valveMode,
    eventDieTarget,
    storyHandSummary: promptMeta.storyHandSummary,
    dailySummary: promptMeta.dailySummary,
    injectSlot,
    // ---- 四轨编排短归因（向后兼容旧 UI） ----
    dailyYieldedToArc: valveMode === 'escort' ? true : undefined,
    yieldReason: valveMode === 'escort' ? 'escort' : undefined,
    arcSubState: arcDecision?.subState || undefined,
    arcStage: arcStageLabel,
    arcCut: arcCutLabel,
    arcTwist: arcDecision?.twistAction ? 1 : undefined,
    singleLens: singleDecision?.lens || null,
    singlePhase: singleDecision?.phase || null,
    dailyItems: summarizeDailyItems(singleDecision),
    ...diceReportFields(diceDecision),
    ...eventDiceReportFields(eventDiceDecision),
    reasonText: diceOnly
      ? (globalSettings?.enabled === false ? '独立掷骰（总开关暂停）' : '独立掷骰（日常/故事链未参与）')
      : (diceDecision || eventDiceDecision ? '独立掷骰（随消息尾部附着）' : (swipeStagedCue ? '已采用预抽待命卡' : `模式：${injectionMode}`)),
    dailyDecisionMeta: singleDecision?.decisionMeta || brainMeta || null,
    decisionXray,
    deliveryCheck,
  }, 3900);

  return {
    status: 'injected',
    blocked: false,
    skipReason: '',
    cueText,
    decision,
    report,
    reservePlan,
    usedForce,
    isSwipeOrRegen,
    dailyActive,
    escort,
    valveMode,
    stripInlineFromUserTail,
  };
}
