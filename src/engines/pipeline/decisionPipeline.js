/**
 * 零副作用纯规划管线：只读 chatState / chat，产出结构化决策与报告。
 * 不修改 chatState、不落盘、不改写 host.chat；所有“预订”动作由调用方在提交时执行。
 */
import { ALLOWED_GENERATION_TYPES } from '../../constants.js';
import { planSingleTurnSmart, resolveDomainContext } from '../../singleTurnEngine.js';
import { describeArmedRoll, getDiceSettings, roll1d100, rollEvent1d100, stagedRollToDecision } from '../../diceEngine.js';
import { composeCuePrompt } from '../../promptComposer.js';
import { isDecisionAvailable } from '../../decisionGateway.js';
import {
  previewArcTurnDirective,
  resolveArcTurnState,
  resolveEscortNegativeDomains,
  resolveEventDieTarget,
  shouldYieldDailyToArc,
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

/** 客观事件骰的精简摘要：与玩家骰分栏，且全部进入 4KB 核心优先字段。 */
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
  return { cueText: '', arcDecision: null, singleDecision: null, diceDecision: null };
}

/** 齐交火的额外轨数：顶栏 / 摘要显示「领衔项 +N」。 */
function dailyExtraCount(single) {
  const n = Array.isArray(single?.items) ? single.items.length : 0;
  return Math.max(0, n - 1);
}

/** 报告里的紧凑条目摘要：只留可读标签与短文案，绝不留 60 题原始明细。 */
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

function buildArcDecision(chatState, { runtimeData = null, globalSettings = {}, rng = Math.random } = {}) {
  const arc = chatState?.activeArc;
  if (!arc || arc.paused) return null;
  const actNodes = arc.nodes?.length || 1;
  if (arc.isFadingOut) {
    return {
      fadingOut: true,
      arcId: arc.arcId,
      arcTitle: arc.actTitle || arc.arcTitle,
      actIndex: arc.actIndex || 1,
      nodeIndex: arc.currentNodeIndex,
      actNodes,
      stage: '收束',
    };
  }
  const node = arc.nodes?.[arc.currentNodeIndex];
  if (!node) return null;
  const rhythm = resolveArcTurnState(arc);
  // 零副作用的节内拼装预览：12 维切口 / 微词 / 暗牌只读计算，核销留给回合提交。
  const directive = previewArcTurnDirective(arc, runtimeData, globalSettings, { rng });
  return {
    fadingOut: false,
    pending: arc.bgStatus === 'rolling_act' || node.status !== 'ready',
    arcId: arc.arcId,
    arcTitle: arc.actTitle || arc.arcTitle,
    skeletonName: arc.skeletonName,
    themePrompt: arc.themePrompt,
    actIndex: arc.actIndex || 1,
    nodeIndex: arc.currentNodeIndex,
    actNodes,
    stage: node.stage,
    situationGoal: node.situationGoal || '',
    eventVectors: node.eventVectors || [],
    boundHookText: node.boundHookText || null,
    exitCriteria: node.exitCriteria || '',
    lastJudge: node.lastJudge || null,
    // ---- 四轨编排透视：子态 / 主轴 / 切口 / 微词 / 暗牌 ----
    arcMode: arc.arcMode || 'lexicon_blend',
    serialMode: arc.serialMode === true,
    subState: rhythm.subState,
    stageIndex: rhythm.stageIndex,
    totalStages: rhythm.totalStages,
    budgetTurns: rhythm.budgetTurns,
    turnsSpent: rhythm.turnsSpent,
    onionLocked: rhythm.onionLocked,
    gravity: directive.gravity,
    cut: directive.cut,
    microWord: directive.microWord,
    twist: directive.twist,
    arcDirective: directive,
    isPureSolo: resolveDomainContext(globalSettings, chatState).isPureSolo === true,
  };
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

function skipResult({ status, reasonText, chatState, arcDailyMode, reservePlan, decision = emptyDecision(), turnIndex = 0, isSwipeOrRegen = false, dailyActive = false, escort = false }) {
  return {
    status,
    blocked: false,
    skipReason: reasonText,
    cueText: '',
    decision,
    report: {
      status,
      timestamp: Date.now(),
      turnIndex,
      reasonText,
      summaryTitle: '',
      charCount: 0,
      rawCue: '',
      deliveryCheck: null,
      dailyDecisionMeta: decision?.singleDecision?.decisionMeta || null,
    },
    reservePlan,
    usedForce: reservePlan.usedForce,
    isSwipeOrRegen,
    dailyActive,
    escort,
    arcDailyMode,
  };
}

/**
 * @returns {{status:string, blocked:boolean, skipReason:string, cueText:string, decision:object,
 *   report:object, reservePlan:object, usedForce:boolean, isSwipeOrRegen:boolean,
 *   dailyActive:boolean, arcDailyMode:string, stripInlineFromUserTail:boolean}}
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
  const arcDailyMode = chatState?.arcDailyMode || 'coexist_full';
  const isSwipeOrRegen = type === 'swipe' || type === 'regenerate';

  if (!ALLOWED_GENERATION_TYPES.has(type)) {
    return {
      status: 'blocked',
      blocked: true,
      skipReason: `${SKIP_REASON_TEXT.skipped_type} (${type})`,
      cueText: '',
      decision: emptyDecision(),
      report: {
        status: 'skipped_type',
        timestamp: Date.now(),
        turnIndex: probe?.turnCount || 0,
        reasonText: `${SKIP_REASON_TEXT.skipped_type} (${type})`,
        summaryTitle: '',
        charCount: 0,
        rawCue: '',
        deliveryCheck: null,
      },
      reservePlan: baseReserve(chatState),
      usedForce: false,
      isSwipeOrRegen,
      dailyActive: false,
      arcDailyMode,
      stripInlineFromUserTail,
    };
  }

  const stagedRoll = chatState?.stagedRoll || null;
  // 挂起骰只锁点数：注入时按最新激活刻度重新解析档位名 / 色标 / Cue。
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
  // 事件骰：已挂起优先锁点；否则每轮自动 / 无挂起时现掷。
  const preRolledEvent = armedEventRoll && armedEventRoll.roll != null
    ? describeArmedRoll(armedEventRoll, chatState, runtimeData, globalSettings)
    : null;
  const eventSpec = armedEventRoll || (autoDice && eventDiceEnabled ? { mode: 'normal', modifier: 0, intent: '' } : null);
  const hasDice = Boolean(armedSpec || preRolledDice || (playerDiceEnabled && autoDice) || eventSpec || preRolledEvent);

  // 三引擎独立判定：总开关/休眠仅暂停日常与故事链，1d100 永远独立。
  const masterAwake = globalSettings?.enabled !== false && !(chatState?.snoozeTurns > 0);
  const arcActive = Boolean(masterAwake && globalSettings?.arcEnabled !== false && chatState?.activeArc && !chatState.activeArc.paused);
  const arcMutesDaily = Boolean(arcActive && arcDailyMode === 'arc_only');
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
    && !groupDeduped
    && !arcMutesDaily,
  );
  // ---- 四轨编排：故事链让路判定（护航态只保留分域减法） ----
  const domainContext = resolveDomainContext(globalSettings, chatState);
  const yieldInfo = shouldYieldDailyToArc({ activeArc: chatState?.activeArc, globalSettings, armedDailyCue });
  const escort = Boolean(arcActive && dailyActive && !isSwipeOrRegen && yieldInfo.yield);
  const escortDomains = escort
    ? resolveEscortNegativeDomains(chatState?.activeArc, domainContext.activeDomains)
    : null;
  const dailyFull = arcDailyMode === 'coexist_full';
  const activeStaged = dailyActive ? (chatState?.stagedCue || null) : null;

  // 玩家已挂起的日常卡：100% 消费豁免（无视触发率、静默门控与日常开关），
  // 且绝不参与随机重抽或 AI 选卡。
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

  // Swipe / 重生成联动：纯计算，不写回任何状态。
  let swipeStagedCue = activeStaged;
  let swipePreRolledDice = preRolledDice;
  let swipeRollSpec = effectiveRollSpec;
  let swipePreRolledEvent = preRolledEvent;
  let swipeEventSpec = eventSpec;
  const swipeRerollActive = Boolean(
    globalSettings?.swipePolicy === 'reroll'
    && isSwipeOrRegen
    && !inlineSpec
    && turnHistory
    && turnHistory.userHash === probe?.lastUserHash,
  );
  if (swipeRerollActive) {
    if (dailyActive) {
      if (chatState?.stagedCue?.manualStaged === true) {
        swipeStagedCue = chatState.stagedCue;
      } else {
        const excludes = [...(turnHistory.triedCardIds || [])];
        if (chatState?.stagedCue?.cardId) excludes.push(chatState.stagedCue.cardId);
        const fresh = await planSingleTurnSmart(chatState, globalSettings, runtimeData, probe, {
          arcActive: Boolean(buildArcDecision(chatState, { runtimeData, globalSettings, rng })),
          forceTrigger: true,
          excludeCardIds: excludes,
          dailyFull,
          host,
          force: true,
          signal,
        });
        if (fresh?.triggered) {
          swipeStagedCue = { singleDecision: fresh, cardId: fresh.cardId || '', title: fresh.title || '', rawCue: '' };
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
        arcDailyMode,
        reservePlan: baseReserve(chatState),
        turnIndex: probe?.turnCount || 0,
        isSwipeOrRegen,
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
      arcDailyMode,
      reservePlan: baseReserve(chatState),
      turnIndex: probe?.turnCount || 0,
      isSwipeOrRegen,
    });
  }

  let decision = null;
  const usedForce = Boolean(forceNextTrigger);
  const forceDaily = usedForce || swipeRerollActive || Boolean(swipeStagedCue?.manualStaged);
  const reuseLock = Boolean(
    !swipeStagedCue
    && !swipeRerollActive
    && isSwipeOrRegen
    && !inlineSpec
    && !armedOneShotRoll
    && !armedDailyCue
    && (globalSettings?.swipePolicy || 'lock') === 'lock'
    && chatState?.lastTurnLock
    && chatState.lastTurnLock.userHash === probe?.lastUserHash
    && chatState.lastTurnLock.decision
    && chatState.lastTurnLock.decision.cueText
    && (!chatState.lastTurnLock.decision.arcDecision || arcActive)
    && (!chatState.lastTurnLock.decision.singleDecision || dailyActive),
  );
  if (reuseLock) {
    decision = chatState.lastTurnLock.decision;
  } else {
    const arcDecision = arcActive ? buildArcDecision(chatState, { runtimeData, globalSettings, rng }) : null;
    let singleDecision = armedDailyDecision || swipeStagedCue?.singleDecision || null;
    const coreLocked = Boolean(singleDecision);
    let arcJudge = null;
    let decisionXray = null;
    let brainMeta = null;
    let brainHandled = false;
    let localRateBlocked = false;

    // 「开启决策模型」时由四合一大脑接管本轮：A 竞标 / B 诊断 / C 伏笔 / D 场记同批完成。
    const decisionOn = globalSettings?.dailySelectorMode === 'decision' && isDecisionAvailable(globalSettings);
    if (decisionOn && (arcActive || (dailyActive && !coreLocked))) {
      let localRatePass = coreLocked || forceDaily;
      // 护航态没有重型日常可抽，但仍必须让 B 区诊断参与：直接放行，不再掷总阀。
      if (escort) localRatePass = true;
      if (!localRatePass && globalSettings?.decisionControlsTrigger === false) {
        let rate = Number(globalSettings?.triggerRate ?? 70);
        if ((chatState?.emptyStreak || 0) >= Number(globalSettings?.pityThreshold ?? 2)) rate = 95;
        localRatePass = rng() * 100 < rate;
        localRateBlocked = !localRatePass;
      } else if (!localRatePass) {
        localRatePass = true;
      }
      const brain = await runDirectorBrain({
        host,
        chatState,
        globalSettings,
        runtimeData,
        probe,
        dailyCoreLocked: coreLocked,
        dailyActive: Boolean(dailyActive && localRatePass),
        escort,
        escortDomains,
        force: forceDaily,
        rng,
        fetchImpl,
        signal,
      });
      if (!brain.fallbackLocal && !brain.skipped) {
        brainHandled = true;
        if (!coreLocked && brain.singleDecision) singleDecision = brain.singleDecision;
        arcJudge = brain.arcJudge || null;
        decisionXray = brain.xray || null;
        brainMeta = brain.meta
          ? {
            source: 'decision',
            mode: brain.meta.mode,
            durationMs: brain.meta.durationMs,
            protocolUsed: brain.meta.protocolUsed,
            questionCount: brain.meta.questionCount,
          }
          : null;
      }
    }

    // 请求已被取消时绝不回退到本地决策网络路径：旧传输层对「已 aborted 的 signal」
    // 不会再发中止事件，贸然请求会留下永远不 resolve 的挂起 fetch。
    if (!brainHandled && !coreLocked && dailyActive && !localRateBlocked && !signal?.aborted) {
      singleDecision = await planSingleTurnSmart(chatState, globalSettings, runtimeData, probe, {
        arcActive: Boolean(arcDecision),
        forceTrigger: usedForce,
        excludeCardIds: swipeStagedCue ? [] : null,
        rng,
        dailyFull,
        host,
        force: forceDaily,
        signal,
        escort,
        escortDomains,
      });
    }

    let diceDecision = swipePreRolledDice || (swipeRollSpec
      ? roll1d100(swipeRollSpec, chatState, runtimeData, globalSettings, rng)
      : null);
    if (diceDecision && !diceDecision.visibility) {
      diceDecision = { ...diceDecision, visibility: diceSettings.visibilityMode };
    }
    let eventDiceDecision = swipePreRolledEvent || (swipeEventSpec
      ? rollEvent1d100(swipeEventSpec, chatState, runtimeData, globalSettings, rng)
      : null);
    if (eventDiceDecision && !eventDiceDecision.visibility) {
      eventDiceDecision = {
        ...eventDiceDecision,
        visibility: eventDiceDecision.stealth ? 'stealth' : diceSettings.visibilityMode,
      };
    }

    // ---- 事件骰四态动态锚定：故事链 / 日常 / 双轨并发 / 外部局势 ----
    const dailyItems = Array.isArray(singleDecision?.items) ? singleDecision.items : [];
    const hasDailyCore = Boolean(singleDecision?.triggered)
      && !escort
      && (dailyItems.length === 0 || dailyItems.some((item) => item.track !== 'negativeConstraints'));
    const eventDieTarget = resolveEventDieTarget({
      hasArcOutput: Boolean(arcDecision),
      hasDailyCore,
      escort,
      subState: arcDecision?.subState || null,
      armedDailyCue,
    });

    const cueText = composeCuePrompt({
      arcDecision,
      singleDecision,
      diceDecision,
      eventDiceDecision,
      eventDieTarget,
      directiveStrength: globalSettings?.directiveStrength || 'standard',
      allowPlayerImpersonation: globalSettings?.allowPlayerImpersonation === true,
    });
    decision = {
      cueText, arcDecision, singleDecision, diceDecision, eventDiceDecision,
      arcJudge, decisionXray, brainMeta, eventDieTarget,
      // 本轮机械拼装的待核销快照：只有回合提交时会由事务机写回故事链。
      arcDirective: arcDecision?.arcDirective || null,
    };
  }

  const reservePlan = baseReserve(chatState, {
    stagedRollId: swipePreRolledDice ? (chatState?.stagedRoll?.id || null) : null,
    stagedCueId: swipeStagedCue && chatState?.stagedCue && swipeStagedCue === chatState.stagedCue
      ? (chatState.stagedCue.id || 'staged')
      : null,
    // 只有真正消费了 chatState.stagedCue 才算「用过待命卡」；
    // Swipe reroll 现场新抽的卡不是待命卡，绝不能借此让调度状态二次推进。
    usedStagedCue: Boolean(swipeStagedCue) && !armedDailyCue && swipeStagedCue === chatState?.stagedCue,
    // 内联骰优先于挂起骰：此时挂起槽绝不能被顺带核销。
    hadArmedRoll: Boolean(armedOneShotRoll) && !inlineSpec,
    armedRollId: inlineSpec ? null : (armedOneShotRoll?.armedId || null),
    hadArmedEventRoll: Boolean(armedEventRoll),
    armedEventId: armedEventRoll?.armedId || null,
    hadArmedDailyCue: Boolean(armedDailyCue),
    armedDailyId: armedDailyCue?.armedId || null,
    usedForce,
  });

  if (!decision.cueText) {
    const status = mapSingleReasonToStatus(decision.singleDecision?.reason);
    const isSilence = decision.singleDecision?.reason === 'decision_silence';
    return {
      status,
      blocked: false,
      skipReason: isSilence ? 'AI 判断本轮不宜插话：剧情紧凑，不打扰' : (SKIP_REASON_TEXT[status] || '概率空抽'),
      cueText: '',
      decision,
      report: {
        status,
        timestamp: Date.now(),
        turnIndex: probe?.turnCount || 0,
        reasonText: isSilence ? 'AI 判断本轮不宜插话：剧情紧凑，不打扰' : (SKIP_REASON_TEXT[status] || '概率空抽'),
        summaryTitle: '',
        charCount: 0,
        rawCue: '',
        deliveryCheck: null,
        dailyDecisionMeta: decision.singleDecision?.decisionMeta || decision.brainMeta || null,
        decisionXray: decision.decisionXray || null,
      },
      reservePlan,
      usedForce,
      isSwipeOrRegen,
      dailyActive,
      arcDailyMode,
      stripInlineFromUserTail,
    };
  }

  const summaryTitle = decision.arcDecision
    ? (decision.arcDecision.fadingOut
      ? `📖 ${decision.arcDecision.arcTitle || '故事链收束'}`
      : `📖 第${decision.arcDecision.actIndex || 1}幕·第${(decision.arcDecision.nodeIndex ?? 0) + 1}节·${decision.arcDecision.stage || '推进'}`)
    : decision.singleDecision?.triggered
      ? `${decision.singleDecision.moduleIcon || '🃏'} ${decision.singleDecision.title}${dailyExtraCount(decision.singleDecision) > 0 ? ` +${dailyExtraCount(decision.singleDecision)}` : ''}`
      : decision.diceDecision ? `🎲 ${decision.diceDecision.roll} · ${decision.diceDecision.tierLabel}` : '✦ 命运微导演';

  const d0Cue = injectionMode === 'd0_system' ? String(decision.cueText || '').slice(0, 600) : '';
  const deliveryCheck = injectionMode === 'd0_system'
    ? {
      attached: true,
      channel: 'd0_system',
      targetRole: 'system',
      position: 'IN_CHAT @0 · 系统提示',
      appendedTail: d0Cue,
      charCount: d0Cue.length,
      estTokens: Math.ceil(d0Cue.length / 1.5),
      tailPreview: decision.cueText.slice(-220),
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

  const diceOnly = Boolean((decision.diceDecision || decision.eventDiceDecision) && !decision.arcDecision && !decision.singleDecision?.triggered);
  // 极短归因串：维度 id + 名称（+ 微词），全部截断，绝不让报告膨胀。
  const arcCutLabel = decision.arcDecision?.cut?.dimId
    ? `${decision.arcDecision.cut.dimId}·${decision.arcDecision.cut.dimName || ''}${decision.arcDecision.microWord?.text ? `×${decision.arcDecision.microWord.text.slice(0, 8)}` : ''}`.slice(0, 32)
    : undefined;
  const arcStageLabel = decision.arcDecision
    ? `${(decision.arcDecision.nodeIndex ?? 0) + 1}/${decision.arcDecision.actNodes || '?'}`
    : undefined;
  // 字段顺序即裁剪优先级：核心摘要 / 骰面在前，大体积辅助详情在后。
  const report = {
    status: 'injected',
    timestamp: Date.now(),
    turnIndex: probe?.turnCount || 0,
    summaryTitle,
    charCount: decision.cueText.length,
    arcDailyMode,
    // ---- 四轨编排的极短归因（长文本一律不进报告） ----
    dailyYieldedToArc: escort ? true : undefined,
    yieldReason: escort ? yieldInfo.reason : undefined,
    eventDieTarget: decision.eventDieTarget || undefined,
    arcSubState: decision.arcDecision?.subState || undefined,
    arcStage: arcStageLabel,
    arcCut: arcCutLabel,
    arcTwist: decision.arcDecision?.twist ? 1 : undefined,
    // 本轮落地后的可展示细节：正交副透镜与阶段标签（只在提交后才进入 UI）。
    singleLens: decision.singleDecision?.lens || null,
    singlePhase: decision.singleDecision?.phase || null,
    // 本轮齐交火的全部日常条目（多模块时逐条可读）：低优先级字段，超长时最先被压缩。
    dailyItems: summarizeDailyItems(decision.singleDecision),
    ...diceReportFields(decision.diceDecision),
    ...eventDiceReportFields(decision.eventDiceDecision),
    reasonText: diceOnly
      ? (globalSettings?.enabled === false ? '独立掷骰（总开关暂停）' : '独立掷骰（日常/故事链未参与）')
      : (decision.diceDecision || decision.eventDiceDecision ? '独立掷骰（随消息尾部附着）' : (swipeStagedCue ? '已采用预抽待命卡' : `模式：${injectionMode}`)),
    dailyDecisionMeta: decision.singleDecision?.decisionMeta || decision.brainMeta || null,
    decisionXray: decision.decisionXray || null,
    rawCue: decision.cueText,
    deliveryCheck,
  };

  return {
    status: 'injected',
    blocked: false,
    skipReason: '',
    cueText: decision.cueText,
    decision,
    report,
    reservePlan,
    usedForce,
    isSwipeOrRegen,
    dailyActive,
    escort,
    arcDailyMode,
    stripInlineFromUserTail,
  };
}
