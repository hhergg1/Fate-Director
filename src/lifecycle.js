import {
  ALLOWED_GENERATION_TYPES,
  PROMPT_TAG,
  createDefaultBlocks,
} from './constants.js';
import { getGlobalSettings, getChatState, saveChatState, saveGlobalSettings, appendHistory, writeFloorSnapshot } from './storage.js';
import { probeContext } from './contextProbe.js';
import { stripInlineRoll } from './inlineRollParser.js';
import { roll1d100, rollOnce, createStagedRoll, stagedRollToDecision, getDiceSettings, stageSwipeReroll, registerDiceRuntimeProvider, rerollDiceWithMeta } from './diceEngine.js';
import { planSingleTurn, planSingleTurnSmart } from './singleTurnEngine.js';
import { composeCuePrompt } from './promptComposer.js';
import { reportError } from './core/diagnostics.js';
import {
  advanceArcNode,
  judgePacingAsync,
  rerollCurrentArcNode as rerollArcNodeWithAI,
} from './storyArcEngine.js';

const SKIP_REASON_TEXT = {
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

function mapSingleReasonToStatus(reason) {
  if (reason === 'snoozed') return 'skipped_snooze';
  if (reason === 'cooldown') return 'skipped_cooldown';
  if (reason === 'empty_pool' || reason === 'empty_cards') return 'skipped_empty';
  return 'skipped_prob';
}

function diceReportFields(dice) {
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

function diceSnapshotDetail(dice) {
  if (!dice) return null;
  return {
    roll: dice.roll,
    tierLabel: dice.tierLabel || '',
    tierShort: dice.tierShort || '',
    tierColor: dice.tierColor || '',
    visibility: dice.visibility === 'stealth' ? 'stealth' : 'visible',
    directive: dice.directive || dice.tierCue || '',
    anomalyText: dice.anomalyText || dice.anomaly || '',
  };
}

function extractTextFromMessageContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join('\n');
  }
  return '';
}

/**
 * 仅在出站副本上剥离行内骰标签，绝不回写 SillyTavern 的 chat[i].mes。
 */
function stripInlineFromContent(content) {
  if (typeof content === 'string') return stripInlineRoll(content).cleanText;
  if (Array.isArray(content)) {
    return content.map((part) => (
      part && part.type === 'text' && typeof part.text === 'string'
        ? { ...part, text: stripInlineRoll(part.text).cleanText }
        : part
    ));
  }
  return content;
}

function appendTailToMessageContent(content, addition) {
  if (typeof content === 'string') {
    const trimmed = content.replace(/\s+$/, '');
    return trimmed ? `${trimmed}\n\n${addition}` : addition;
  }
  if (Array.isArray(content)) {
    const cloned = content.map((part) => (part && typeof part === 'object' ? { ...part } : part));
    for (let i = cloned.length - 1; i >= 0; i--) {
      if (cloned[i] && cloned[i].type === 'text' && typeof cloned[i].text === 'string') {
        const trimmed = cloned[i].text.replace(/\s+$/, '');
        cloned[i].text = trimmed ? `${trimmed}\n\n${addition}` : addition;
        return cloned;
      }
    }
    cloned.push({ type: 'text', text: `\n\n${addition}` });
    return cloned;
  }
  return addition;
}

export function createLifecycleController({ host, getRuntimeData, onStateUpdated = null, onLivePulse = null }) {
  let pendingTurn = null;
  let armedOneShotRoll = null;
  let forceNextTrigger = false;
  let lastTurnReportMemory = null;
  // 仅保留最近 1 条用户消息的重roll记录：已试卡 ID + 原始骰点参数。
  let turnHistory = null;

  registerDiceRuntimeProvider(getRuntimeData);

  function getStagedRoll() {
    const chatState = getChatState(host);
    return chatState?.stagedRoll || null;
  }

  function getArmedRoll() {
    return getStagedRoll() || armedOneShotRoll;
  }

  function setArmedRoll(spec) {
    armedOneShotRoll = spec || null;
    if (spec) {
      const chatState = getChatState(host);
      if (chatState.stagedRoll) {
        chatState.stagedRoll = null;
        saveChatState(host);
      }
    }
    onStateUpdated?.();
  }

  function clearStagedRoll() {
    const chatState = getChatState(host);
    chatState.stagedRoll = null;
    chatState.lastTurnLock = null;
    armedOneShotRoll = null;
    saveChatState(host);
    onStateUpdated?.();
  }

  async function stageDiceRoll(spec = {}) {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    const settings = getDiceSettings(globalSettings);
    const base = chatState.stagedRoll || armedOneShotRoll || {};
    const merged = {
      mode: spec.mode || base.mode || 'normal',
      modifier: Number(spec.modifier ?? base.modifier ?? 0) || 0,
      intent: String(spec.intent ?? base.intent ?? '').trim(),
      scaleId: spec.scaleId || base.scaleId || null,
    };

    if (settings.visibilityMode === 'stealth') {
      chatState.stagedRoll = null;
      armedOneShotRoll = { ...merged, visibility: 'stealth', manualStaged: spec.manualStaged === true };
      chatState.lastTurnLock = null;
      saveChatState(host);
      onStateUpdated?.();
      return null;
    }

    const runtimeData = await getRuntimeData();
    const result = rollOnce(merged, chatState, runtimeData, globalSettings);
    const staged = createStagedRoll(result, { visibility: 'visible', manualStaged: spec.manualStaged === true });
    chatState.stagedRoll = staged;
    chatState.lastTurnLock = null;
    armedOneShotRoll = null;
    saveChatState(host);
    onStateUpdated?.();
    return staged;
  }

  async function rerollStagedRoll(spec = {}) {
    return stageDiceRoll(spec);
  }

  async function setDiceVisibility(mode) {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    globalSettings.dice = globalSettings.dice || {};
    globalSettings.dice.visibilityMode = mode === 'stealth' ? 'stealth' : 'visible';
    saveGlobalSettings(host);
    if (globalSettings.dice.visibilityMode === 'stealth') {
      if (chatState.stagedRoll) {
        armedOneShotRoll = {
          mode: chatState.stagedRoll.mode,
          modifier: chatState.stagedRoll.modifier,
          intent: chatState.stagedRoll.intent,
          scaleId: chatState.stagedRoll.scaleId,
          visibility: 'stealth',
        };
        chatState.stagedRoll = null;
        saveChatState(host);
      }
      onStateUpdated?.();
      return null;
    }
    if (!chatState.stagedRoll && armedOneShotRoll) {
      return stageDiceRoll(armedOneShotRoll);
    }
    if (globalSettings.dice.visibilityMode === 'visible' && chatState.diceAutoEveryTurn === true && !chatState.stagedRoll) {
      return stageDiceRoll({ mode: 'normal', modifier: 0, intent: '' });
    }
    onStateUpdated?.();
    return chatState.stagedRoll || null;
  }

  async function rerollLastDiceForSwipe() {
    const chatState = getChatState(host);
    const globalSettings = getGlobalSettings(host);
    const staged = await stageSwipeReroll({ chatState, globalSettings });
    if (staged) {
      saveChatState(host);
      onStateUpdated?.();
    }
    return staged;
  }

  function getDiceState() {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    return {
      visibility: getDiceSettings(globalSettings).visibilityMode,
      autoEveryTurn: chatState.diceAutoEveryTurn === true,
      staged: getStagedRoll(),
      armed: armedOneShotRoll,
      effective: getArmedRoll(),
    };
  }

  async function toggleArmedRoll() {
    if (getArmedRoll()) {
      clearStagedRoll();
      return null;
    }
    return stageDiceRoll({ mode: 'normal', modifier: 0, intent: '' });
  }

  /**
   * 顶栏「每轮自动 Roll 点」独立开关：与总开关/休眠/日常/故事链完全解耦。
   * 明骰开启瞬间立即预掷一颗；无感模式保持 stagedRoll=null，发送瞬间再暗掷。
   */
  async function toggleDiceAutoEveryTurn() {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    const next = !(chatState.diceAutoEveryTurn === true);
    chatState.diceAutoEveryTurn = next;
    if (!next) {
      chatState.stagedRoll = null;
      armedOneShotRoll = null;
      saveChatState(host);
      onStateUpdated?.();
      return { enabled: false, staged: null };
    }
    const visibility = getDiceSettings(globalSettings).visibilityMode;
    if (visibility === 'stealth') {
      chatState.stagedRoll = null;
      saveChatState(host);
      onStateUpdated?.();
      return { enabled: true, staged: null, visibility };
    }
    let staged = chatState.stagedRoll || null;
    if (!staged) {
      const runtimeData = await getRuntimeData();
      const result = rollOnce({ mode: 'normal', modifier: 0, intent: '' }, chatState, runtimeData, globalSettings);
      staged = createStagedRoll(result, { visibility: 'visible' });
      chatState.stagedRoll = staged;
    }
    chatState.lastTurnLock = null;
    saveChatState(host);
    onStateUpdated?.();
    return { enabled: true, staged, visibility };
  }

  /**
   * 顶栏「即时重roll」：立即重掷新点数；原本关闭时作为下轮单次挂骰生效。
   */
  async function rerollTopbarDice() {
    const chatState = getChatState(host);
    const state = getDiceState();
    const base = state.effective || {};
    const staged = await stageDiceRoll({
      mode: base.mode || 'normal',
      modifier: Number(base.modifier || 0),
      intent: base.intent || '',
      scaleId: base.scaleId || null,
      manualStaged: true,
    });
    chatState.lastTurnLock = null;
    saveChatState(host);
    onStateUpdated?.();
    return staged || getArmedRoll();
  }

  function setArcDailyMode(mode) {
    const chatState = getChatState(host);
    chatState.arcDailyMode = ['coexist_full', 'coexist_l1', 'arc_only'].includes(mode) ? mode : 'coexist_full';
    saveChatState(host);
    onStateUpdated?.();
    return chatState.arcDailyMode;
  }

  function setDailySelectorMode(mode) {
    const globalSettings = getGlobalSettings(host);
    globalSettings.dailySelectorMode = mode === 'decision' ? 'decision' : 'random';
    saveGlobalSettings(host);
    onStateUpdated?.();
    return globalSettings.dailySelectorMode;
  }

  function setRerollOnSwipe(value) {
    const globalSettings = getGlobalSettings(host);
    globalSettings.swipePolicy = value === true ? 'reroll' : 'lock';
    saveGlobalSettings(host);
    onStateUpdated?.();
    return globalSettings.swipePolicy === 'reroll';
  }

  function setArcEngineMode(mode) {
    const globalSettings = getGlobalSettings(host);
    globalSettings.arcEngineMode = ['dual_core', 'decision_fast', 'llm_only', 'mechanical'].includes(mode) ? mode : 'dual_core';
    saveGlobalSettings(host);
    onStateUpdated?.();
    return globalSettings.arcEngineMode;
  }

  function isDailyEnabled() {
    return getChatState(host).dailyEnabled !== false;
  }

  function wakeMasterIfNeeded() {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    let changed = false;
    if (globalSettings.enabled === false) {
      globalSettings.enabled = true;
      changed = true;
    }
    if (chatState.snoozeTurns > 0) {
      chatState.snoozeTurns = 0;
      changed = true;
    }
    if (chatState.skipNextTurn) {
      chatState.skipNextTurn = false;
      changed = true;
    }
    if (changed) saveGlobalSettings(host);
    return changed;
  }

  async function toggleDailyEnabled() {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    const blockedByMaster = globalSettings.enabled === false || chatState.snoozeTurns > 0;
    const currentlyActive = chatState.dailyEnabled !== false && !blockedByMaster && !chatState.skipNextTurn;
    const next = !currentlyActive;
    chatState.dailyEnabled = next;
    if (next) {
      wakeMasterIfNeeded();
      chatState.skipNextTurn = false;
    }
    saveChatState(host);
    onStateUpdated?.();
    return { enabled: next, stagedCue: chatState.stagedCue || null };
  }

  /**
   * 顶栏日常「即时重roll」：按当前积木权重重抽一张不同方向卡，自动解除 Swipe 锁。
   */
  async function rerollDailyCue() {
    const chatState = getChatState(host);
    if (chatState.dailyEnabled === false) chatState.dailyEnabled = true;
    wakeMasterIfNeeded();
    chatState.lastTurnLock = null;
    const prevId = chatState.stagedCue?.cardId || '';
    const staged = await stageNextCue(prevId ? [prevId] : [], { force: true });
    chatState.lastTurnLock = null;
    saveChatState(host);
    onStateUpdated?.();
    return staged;
  }

  function toggleArcPaused() {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    const arc = chatState.activeArc;
    if (!arc) return null;
    const blockedByMaster = globalSettings.enabled === false || chatState.snoozeTurns > 0;
    const next = !arc.paused && !blockedByMaster;
    arc.paused = next;
    if (!next) {
      wakeMasterIfNeeded();
      chatState.skipNextTurn = false;
    }
    saveChatState(host);
    onStateUpdated?.();
    return { paused: next, arc };
  }

  async function rerollCurrentArcNode() {
    const chatState = getChatState(host);
    const arc = chatState.activeArc;
    if (!arc || !arc.nodes?.length) return null;
    arc.bgStatus = 'rerolling_node';
    arc.bgStatusText = '正在即时重roll当前节...';
    saveChatState(host);
    onStateUpdated?.();
    try {
      await rerollArcNodeWithAI(arc, {
        chatState,
        globalSettings: getGlobalSettings(host),
        runtimeData: await getRuntimeData(),
        probe: probeContext(host),
        host,
      });
      chatState.lastTurnLock = null;
    } finally {
      arc.bgStatus = 'idle';
      arc.bgStatusText = '';
      saveChatState(host);
      onStateUpdated?.();
    }
    return arc;
  }

  function getForceNextTrigger() { return forceNextTrigger; }
  function setForceNextTrigger(val) { forceNextTrigger = Boolean(val); onStateUpdated?.(); }
  function toggleForceNextTrigger() { forceNextTrigger = !forceNextTrigger; onStateUpdated?.(); return forceNextTrigger; }

  function getLastTurnReport() {
    const chatReport = getChatState(host)?.lastTurnReport;
    return lastTurnReportMemory || chatReport || {
      status: 'never', timestamp: 0, turnIndex: 0,
      reasonText: '尚未拦截到发送', summaryTitle: '', charCount: 0, rawCue: '', deliveryCheck: null,
    };
  }

  function recordTurnReport(chatState, report) {
    lastTurnReportMemory = report;
    if (chatState && typeof chatState === 'object') chatState.lastTurnReport = report;
  }

  const PENDING_CLEAR_REASONS = new Set(['stopped', 'chat_changed', 'blocked_type', 'message_deleted']);
  let pendingSweepTimer = null;

  function cancelPendingSweep() {
    if (pendingSweepTimer) {
      clearTimeout(pendingSweepTimer);
      pendingSweepTimer = null;
    }
  }

  /**
   * GENERATION_ENDED 之后兜底：正常路径下 MESSAGE_RECEIVED 会同步消费 pendingTurn；
   * 若 300ms 后仍未消费（主生成异常结束/被其他扩展吞掉），清理残留并记录诊断，
   * 防止旧 cue 泄漏进下一次（可能是 quiet 摘要）请求。
   */
  function sweepPendingTurnAfterGenerationEnd() {
    cancelPendingSweep();
    const captured = pendingTurn;
    if (!captured) return;
    pendingSweepTimer = setTimeout(() => {
      pendingSweepTimer = null;
      if (pendingTurn !== captured) return;
      pendingTurn = null;
      console.warn('[FateDirector] Generation ended without MESSAGE_RECEIVED; residual pendingTurn cleared.', {
        userHash: captured.userHash,
        isSwipeOrRegen: captured.isSwipeOrRegen,
        attached: captured.attached === true,
      });
      onStateUpdated?.();
    }, 300);
  }

  function clearLiveCue(reason = '') {
    try {
      const promptType = host?.extension_prompt_types?.IN_CHAT ?? 1;
      host?.setExtensionPrompt?.(PROMPT_TAG, '', promptType, 0, false);
    } catch (err) {
      reportError('lifecycle.clearLiveCue', err, { reason });
    }
    if (PENDING_CLEAR_REASONS.has(reason)) {
      cancelPendingSweep();
      pendingTurn = null;
    }
    if (reason === 'chat_changed') turnHistory = null;
  }

  function injectLiveCue(cueText) {
    const promptType = host?.extension_prompt_types?.IN_CHAT ?? 1;
    host?.setExtensionPrompt?.(PROMPT_TAG, cueText || '', promptType, 0, false);
  }

  function rememberTurn(userHash, decision) {
    if (!userHash) return;
    if (!turnHistory || turnHistory.userHash !== userHash) {
      turnHistory = { userHash, triedCardIds: new Set(), originalRollMeta: null };
    }
    if (!turnHistory.originalRollMeta) {
      const dice = decision?.diceDecision;
      turnHistory.originalRollMeta = dice
        ? {
          hadRoll: true,
          mode: dice.mode || 'normal',
          modifier: Number(dice.modifier || 0),
          intent: dice.intent || '',
          scaleId: dice.dialId || null,
        }
        : { hadRoll: false, mode: 'normal', modifier: 0, intent: '', scaleId: null };
    }
    const cardId = decision?.singleDecision?.cardId;
    if (cardId) turnHistory.triedCardIds.add(cardId);
  }

  async function buildDecision({ chatState, globalSettings, runtimeData, probe, rollSpec, preRolledDice = null, forceTrigger = false, stagedCue = null, excludeCardIds = null, rng, arcActive = null, dailyActive = true, dailyFull = false, forceDaily = false }) {
    const arcEnabledForTurn = arcActive === null
      ? (globalSettings.arcEnabled !== false && !(chatState.snoozeTurns > 0) && globalSettings.enabled !== false)
      : Boolean(arcActive);
    const arc = arcEnabledForTurn ? chatState.activeArc : null;
    let arcDecision = null;
    if (arc && !arc.paused) {
      const actNodes = arc.nodes?.length || 1;
      if (arc.isFadingOut) {
        arcDecision = {
          fadingOut: true, arcId: arc.arcId, arcTitle: arc.actTitle || arc.arcTitle,
          actIndex: arc.actIndex || 1, nodeIndex: arc.currentNodeIndex, actNodes, stage: '收束',
        };
      } else {
        const node = arc.nodes?.[arc.currentNodeIndex];
        if (node) {
          arcDecision = {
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
          };
        }
      }
    }

    const dailyOn = Boolean(dailyActive);
    const singleDecision = dailyOn
      ? (stagedCue && stagedCue.singleDecision
        ? stagedCue.singleDecision
        : await planSingleTurnSmart(chatState, globalSettings, runtimeData, probe, {
          arcActive: Boolean(arcDecision),
          forceTrigger,
          excludeCardIds,
          rng,
          dailyFull,
          host,
          force: forceDaily,
        }))
      : null;

    let diceDecision = preRolledDice || (rollSpec ? roll1d100(rollSpec, chatState, runtimeData, globalSettings, rng) : null);
    if (diceDecision && !diceDecision.visibility) {
      diceDecision = { ...diceDecision, visibility: getDiceSettings(globalSettings).visibilityMode };
    }
    const cueText = composeCuePrompt({
      arcDecision, singleDecision, diceDecision,
      directiveStrength: globalSettings?.directiveStrength || 'standard',
    });

    return { cueText, arcDecision, singleDecision, diceDecision };
  }

  async function stageNextCue(excludeIds = [], options = {}) {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    const runtimeData = await getRuntimeData();
    const probe = probeContext(host);

    const excludes = new Set(excludeIds);
    if (chatState.stagedCue?.cardId) excludes.add(chatState.stagedCue.cardId);

    const arcActive = Boolean(
      globalSettings.enabled !== false
      && !(chatState.snoozeTurns > 0)
      && globalSettings.arcEnabled !== false
      && chatState.activeArc
      && !chatState.activeArc.paused
    );
    const singleDecision = await planSingleTurnSmart(chatState, globalSettings, runtimeData, probe, {
      arcActive,
      forceTrigger: true,
      excludeCardIds: [...excludes],
      dailyFull: (chatState.arcDailyMode || 'coexist_full') === 'coexist_full',
      host,
      force: options.force === true,
    });
    if (!singleDecision?.triggered) return null;

    const rawCue = composeCuePrompt({ singleDecision, directiveStrength: globalSettings?.directiveStrength || 'standard' });
    const staged = {
      id: `staged_${Date.now().toString(36)}`, mode: singleDecision.kind || 'card',
      deck: singleDecision.moduleId || '', title: singleDecision.title || '预抽灵感',
      focus: singleDecision.focus || '', cardId: singleDecision.cardId || '',
      rawCue, singleDecision, createdAt: Date.now(),
      manualStaged: options.manual !== false,
      decisionMeta: singleDecision.decisionMeta || null,
    };

    chatState.stagedCue = staged;
    if (options.manual !== false) chatState.skipNextTurn = false;
    saveChatState(host);
    onStateUpdated?.();
    return staged;
  }

  function discardStagedCue() {
    const chatState = getChatState(host);
    chatState.stagedCue = null;
    saveChatState(host);
    onStateUpdated?.();
  }

  function toggleSkipNextTurn() {
    const chatState = getChatState(host);
    chatState.skipNextTurn = !chatState.skipNextTurn;
    if (chatState.skipNextTurn) chatState.stagedCue = null;
    saveChatState(host);
    onStateUpdated?.();
    return chatState.skipNextTurn;
  }

  async function rerollForSwipe() {
    const chatState = getChatState(host);
    const prevCardId = chatState.lastTurnLock?.decision?.singleDecision?.cardId || chatState.history?.[chatState.history.length - 1]?.cardId || '';
    chatState.lastTurnLock = null;
    return stageNextCue(prevCardId ? [prevCardId] : [], { force: true });
  }

  async function dryRunPreview(count = 3) {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    const runtimeData = await getRuntimeData();
    const probe = probeContext(host);
    const results = [];
    for (let i = 0; i < count; i++) {
      results.push({ round: i + 1, ...(await buildDecision({ chatState, globalSettings, runtimeData, probe, rollSpec: null })) });
    }
    return results;
  }

  function handleChatCompletionPromptReady(eventData) {
    if (!eventData || eventData.dryRun === true) return;
    if (!pendingTurn || !pendingTurn.cueText) return;
    if (pendingTurn.attached) return;

    const globalSettings = getGlobalSettings(host);
    if ((globalSettings.injectionMode || 'user_tail') !== 'user_tail') return;
    if (!Array.isArray(eventData.chat) || eventData.chat.length === 0) return;

    let targetIdx = -1;
    let fallbackUserIdx = -1;
    for (let i = eventData.chat.length - 1; i >= 0; i--) {
      const m = eventData.chat[i];
      if (m && m.role === 'user') {
        if (fallbackUserIdx === -1) fallbackUserIdx = i;
        if (extractTextFromMessageContent(m.content).trim().length > 0) {
          targetIdx = i;
          break;
        }
      }
    }
    if (targetIdx === -1) targetIdx = fallbackUserIdx;
    if (targetIdx === -1) return;

    const origMsg = eventData.chat[targetIdx];
    const baseContent = pendingTurn.stripInlineFromUserTail
      ? stripInlineFromContent(origMsg.content)
      : origMsg.content;
    const nextContent = appendTailToMessageContent(baseContent, pendingTurn.cueText);
    eventData.chat[targetIdx] = { ...origMsg, content: nextContent };
    pendingTurn.attached = true;

    const fullText = extractTextFromMessageContent(nextContent);
    const deliveryCheck = { attached: true, channel: 'user_tail', targetRole: 'user', tailPreview: fullText.slice(-220) };
    const chatState = getChatState(host);
    if (pendingTurn.report) {
      pendingTurn.report.deliveryCheck = deliveryCheck;
      recordTurnReport(chatState, pendingTurn.report);
    }
    console.log(`[FateDirector] Attached cue to outgoing user_tail | msgIdx=${targetIdx} | chars=${pendingTurn.cueText.length}`);
    onStateUpdated?.();
  }

  async function handleGenerateInterceptor(chat, _contextSize, _abort, type) {
    const chatState = getChatState(host);
    const probe = probeContext(host, chat);

    if (!ALLOWED_GENERATION_TYPES.has(type)) {
      clearLiveCue('blocked_type');
      const report = { status: 'skipped_type', timestamp: Date.now(), turnIndex: probe.turnCount, reasonText: `${SKIP_REASON_TEXT.skipped_type} (${type})`, summaryTitle: '', charCount: 0, rawCue: '', deliveryCheck: null };
      recordTurnReport(chatState, report);
      console.log(`[FateDirector] Interceptor fired | type=${type} | status=${report.status} | chars=0`);
      onStateUpdated?.();
      return;
    }

    const globalSettings = getGlobalSettings(host);
    const injectionMode = globalSettings.injectionMode || 'user_tail';

    let inlineSpec = null;
    let stripInlineFromUserTail = false;
    if (probe.lastUserIndex >= 0 && Array.isArray(chat) && chat[probe.lastUserIndex]) {
      const stripped = stripInlineRoll(chat[probe.lastUserIndex].mes || '');
      if (stripped.rollSpec) {
        inlineSpec = stripped.rollSpec;
        stripInlineFromUserTail = true;
      }
    }

    const stagedRoll = chatState.stagedRoll || null;
    const stagedDecision = stagedRoll && stagedRoll.roll != null ? stagedRollToDecision(stagedRoll) : null;
    const autoDice = chatState.diceAutoEveryTurn === true;
    const autoSpec = autoDice ? { mode: 'normal', modifier: 0, intent: '' } : null;
    const armedSpec = inlineSpec || armedOneShotRoll || null;
    const effectiveRollSpec = armedSpec || (stagedDecision ? {
      mode: stagedDecision.mode,
      modifier: stagedDecision.modifier,
      intent: stagedDecision.intent,
      scaleId: stagedDecision.dialId,
    } : autoSpec);
    const preRolledDice = !inlineSpec && stagedDecision ? stagedDecision : null;
    const hasDice = Boolean(effectiveRollSpec || preRolledDice || autoDice);
    const isSwipeOrRegen = type === 'swipe' || type === 'regenerate';

    // 三引擎独立判定：总开关/休眠仅暂停日常与故事链，1d100 永远独立。
    const masterAwake = globalSettings.enabled !== false && !(chatState.snoozeTurns > 0);
    const arcActive = Boolean(
      masterAwake
      && globalSettings.arcEnabled !== false
      && chatState.activeArc
      && !chatState.activeArc.paused
    );
    const arcDailyMode = chatState.arcDailyMode || 'coexist_full';
    const arcMutesDaily = Boolean(arcActive && arcDailyMode === 'arc_only');
    const groupDeduped = Boolean(
      probe.isGroup
      && globalSettings.groupFirstOnly
      && !isSwipeOrRegen
      && !effectiveRollSpec
      && !chatState.stagedCue
      && probe.lastUserHash
      && chatState.lastGroupUserHash === probe.lastUserHash
    );
    const dailyActive = Boolean(
      masterAwake
      && chatState.dailyEnabled !== false
      && !chatState.skipNextTurn
      && !groupDeduped
      && !arcMutesDaily
    );
    const dailyFull = arcDailyMode === 'coexist_full';
    const activeStaged = dailyActive ? (chatState.stagedCue || null) : null;

    // 重roll本层联动重抽：Swipe/重生成时优先消费手动待命，否则自动重抽。
    let swipeStagedCue = activeStaged;
    let swipePreRolledDice = preRolledDice;
    let swipeRollSpec = effectiveRollSpec;
    const rerollOnSwipe = globalSettings.swipePolicy === 'reroll';
    const swipeRerollActive = Boolean(
      rerollOnSwipe
      && isSwipeOrRegen
      && !inlineSpec
      && turnHistory
      && turnHistory.userHash === probe.lastUserHash
    );
    if (swipeRerollActive) {
      if (dailyActive) {
        if (chatState.stagedCue?.manualStaged === true) {
          swipeStagedCue = chatState.stagedCue;
        } else {
          const fresh = await stageNextCue([...turnHistory.triedCardIds], { manual: false });
          if (fresh) swipeStagedCue = fresh;
        }
      }
      const wantDice = autoDice || turnHistory.originalRollMeta?.hadRoll === true;
      if (wantDice) {
        if (chatState.stagedRoll?.manualStaged === true) {
          swipePreRolledDice = stagedRollToDecision(chatState.stagedRoll);
          swipeRollSpec = null;
        } else {
          const runtimeData = await getRuntimeData();
          swipePreRolledDice = rerollDiceWithMeta(turnHistory.originalRollMeta, chatState, runtimeData, globalSettings);
          swipeRollSpec = null;
        }
      }
      chatState.lastTurnLock = null;
    }
    const hasSwipeDice = Boolean(swipeRollSpec || swipePreRolledDice);

    if (!hasDice && !hasSwipeDice && !arcActive && !dailyActive) {
      if (groupDeduped) {
        clearLiveCue('group_dedup');
        recordTurnReport(chatState, { status: 'skipped_prob', timestamp: Date.now(), turnIndex: probe.turnCount, reasonText: SKIP_REASON_TEXT.skipped_group_dedup, summaryTitle: '', charCount: 0, rawCue: '', deliveryCheck: null });
        onStateUpdated?.();
        return;
      }
      clearLiveCue('no_engine');
      const status = globalSettings.enabled === false
        ? 'skipped_disabled'
        : chatState.snoozeTurns > 0
          ? 'skipped_snooze'
          : chatState.skipNextTurn
            ? 'skipped_manual'
            : 'skipped_off';
      const report = { status, timestamp: Date.now(), turnIndex: probe.turnCount, reasonText: SKIP_REASON_TEXT[status] || '本轮机位为空', summaryTitle: '', charCount: 0, rawCue: '', deliveryCheck: null };
      recordTurnReport(chatState, report);
      pendingTurn = {
        userHash: probe.lastUserHash, isGroup: probe.isGroup, isSwipeOrRegen,
        usedArmedRoll: false, usedStagedRoll: false, usedSkipNextTurn: Boolean(chatState.skipNextTurn), usedStagedCue: false,
        dailyActive, cueText: '', injectionMode, attached: false,
        stripInlineFromUserTail, consumedStagedRollId: null,
        decision: { cueText: '', arcDecision: null, singleDecision: null, diceDecision: null },
        report,
      };
      onStateUpdated?.();
      return;
    }

    let decision = null;
    const usedForce = forceNextTrigger;
    const reuseLock = !swipeStagedCue
      && !swipeRerollActive
      && isSwipeOrRegen
      && !inlineSpec
      && !armedOneShotRoll
      && (globalSettings.swipePolicy || 'lock') === 'lock'
      && chatState.lastTurnLock
      && chatState.lastTurnLock.userHash === probe.lastUserHash
      && chatState.lastTurnLock.decision
      && chatState.lastTurnLock.decision.cueText
      && (!chatState.lastTurnLock.decision.arcDecision || arcActive)
      && (!chatState.lastTurnLock.decision.singleDecision || dailyActive);
    if (reuseLock) {
      decision = chatState.lastTurnLock.decision;
    } else {
      const runtimeData = await getRuntimeData();
      decision = await buildDecision({
        chatState, globalSettings, runtimeData, probe,
        rollSpec: swipeRollSpec,
        preRolledDice: swipePreRolledDice,
        forceTrigger: usedForce,
        stagedCue: swipeStagedCue,
        arcActive,
        dailyActive,
        dailyFull,
        forceDaily: swipeRerollActive || Boolean(swipeStagedCue && swipeStagedCue.manualStaged),
      });
    }
    rememberTurn(probe.lastUserHash, decision);

    if (!decision.cueText) {
      clearLiveCue('empty_cue');
      const status = mapSingleReasonToStatus(decision.singleDecision?.reason);
      const isSilence = decision.singleDecision?.reason === 'decision_silence';
      const report = { status, timestamp: Date.now(), turnIndex: probe.turnCount, reasonText: isSilence ? '决策智能静默：剧情紧凑，本轮不插嘴' : (SKIP_REASON_TEXT[status] || '概率空抽'), summaryTitle: '', charCount: 0, rawCue: '', deliveryCheck: null, dailyDecisionMeta: decision.singleDecision?.decisionMeta || null };
      recordTurnReport(chatState, report);
      pendingTurn = { userHash: probe.lastUserHash, isGroup: probe.isGroup, isSwipeOrRegen, usedArmedRoll: Boolean(armedSpec), usedStagedRoll: Boolean(!reuseLock && swipePreRolledDice), usedForce, usedSkipNextTurn: Boolean(chatState.skipNextTurn), usedStagedCue: Boolean(swipeStagedCue), dailyActive, cueText: '', injectionMode, decision, report, attached: false, stripInlineFromUserTail, consumedStagedRollId: null };
      onStateUpdated?.();
      return;
    }

    if (injectionMode === 'd0_system') injectLiveCue(decision.cueText);
    else clearLiveCue('user_tail_mode');

    const summaryTitle = decision.arcDecision
      ? (decision.arcDecision.fadingOut
        ? `📖 ${decision.arcDecision.arcTitle || '故事链收束'}`
        : `📖 第${decision.arcDecision.actIndex || 1}幕·第${(decision.arcDecision.nodeIndex ?? 0) + 1}节·${decision.arcDecision.stage || '推进'}`)
      : decision.singleDecision?.triggered
        ? `${decision.singleDecision.moduleIcon || '🃏'} ${decision.singleDecision.title}`
        : decision.diceDecision ? `🎲 ${decision.diceDecision.roll} · ${decision.diceDecision.tierLabel}` : '✦ 命运微导演';

    const deliveryCheck = injectionMode === 'd0_system'
      ? { attached: true, channel: 'd0_system', targetRole: 'system', tailPreview: decision.cueText.slice(-220) }
      : { attached: false, channel: 'user_tail', targetRole: 'user', tailPreview: '' };

    const diceOnly = Boolean(decision.diceDecision && !decision.arcDecision && !decision.singleDecision?.triggered);
    const report = {
      status: 'injected',
      timestamp: Date.now(),
      turnIndex: probe.turnCount,
      reasonText: diceOnly
        ? (globalSettings.enabled === false ? '独立掷骰（总开关暂停）' : '独立掷骰（日常/故事链未参与）')
        : (decision.diceDecision ? '独立掷骰（随消息尾部附着）' : (swipeStagedCue ? '已采用预抽待命卡' : `模式：${injectionMode}`)),
      summaryTitle,
      charCount: decision.cueText.length,
      rawCue: decision.cueText,
      deliveryCheck,
      arcDailyMode,
      dailyDecisionMeta: decision.singleDecision?.decisionMeta || null,
      ...diceReportFields(decision.diceDecision),
    };
    recordTurnReport(chatState, report);
    console.log(`[FateDirector] Interceptor fired | type=${type || 'normal'} | mode=${injectionMode} | status=injected | chars=${decision.cueText.length}`);

    pendingTurn = { userHash: probe.lastUserHash, isGroup: probe.isGroup, isSwipeOrRegen, usedArmedRoll: Boolean(armedSpec), usedStagedRoll: Boolean(!reuseLock && swipePreRolledDice), usedForce, usedSkipNextTurn: Boolean(chatState.skipNextTurn), usedStagedCue: Boolean(swipeStagedCue), dailyActive, cueText: decision.cueText, injectionMode, decision, report, attached: false, stripInlineFromUserTail, consumedStagedRollId: swipePreRolledDice ? chatState.stagedRoll?.id || null : null };
    onLivePulse?.();
    onStateUpdated?.();
  }

  async function commitReceivedMessage(msgIndex, msgObj = null) {
    const chat = host?.chat || [];
    let resolvedIndex = typeof msgIndex === 'number' && Number.isFinite(msgIndex) ? msgIndex : Number.isFinite(Number(msgIndex)) ? Number(msgIndex) : -1;
    let msg = msgObj || (resolvedIndex >= 0 ? chat[resolvedIndex] : null);
    if (!msg && Array.isArray(chat) && chat.length > 0) {
      for (let i = chat.length - 1; i >= 0; i--) {
        if (chat[i] && !chat[i].is_user && !chat[i].is_system) {
          resolvedIndex = i;
          msg = chat[i];
          break;
        }
      }
    }
    if (!msg || msg.is_user || msg.is_system) return { committed: false, msgIndex: resolvedIndex };
    if (!pendingTurn) return { committed: false, msgIndex: resolvedIndex };

    const pending = pendingTurn;
    pendingTurn = null;
    cancelPendingSweep();

    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    const { decision, report } = pending;

    if (report) recordTurnReport(chatState, report);
    if (pending.isGroup && pending.userHash) chatState.lastGroupUserHash = pending.userHash;
    if (pending.userHash) chatState.lastTurnLock = { userHash: pending.userHash, decision };
    if (turnHistory && turnHistory.userHash === pending.userHash) {
      const cardId = decision.singleDecision?.cardId;
      if (cardId) turnHistory.triedCardIds.add(cardId);
    }

    if (pending.usedArmedRoll) armedOneShotRoll = null;
    if (pending.consumedStagedRollId && chatState.stagedRoll?.id === pending.consumedStagedRollId) {
      chatState.stagedRoll = null;
    }
    if (pending.usedForce || forceNextTrigger) forceNextTrigger = false;
    if (pending.usedSkipNextTurn || chatState.skipNextTurn) chatState.skipNextTurn = false;
    if (pending.usedStagedCue) chatState.stagedCue = null;

    if (chatState.snoozeTurns > 0) chatState.snoozeTurns = Math.max(0, chatState.snoozeTurns - 1);

    const isHighHeat =
      (chatState.blocks?.edge_tease && chatState.blocks.edge_tease !== 'off' && chatState.blocks.edge_tease !== 'blocked') ||
      (chatState.blocks?.nsfw_play && chatState.blocks.nsfw_play !== 'off' && chatState.blocks.nsfw_play !== 'blocked');
    if (isHighHeat && globalSettings.highHeatAutoRevert && chatState.highHeatTurnsLeft > 0) {
      chatState.highHeatTurnsLeft -= 1;
      if (chatState.highHeatTurnsLeft <= 0) {
        chatState.blocks = chatState.previousCalmBlocks ? { ...chatState.previousCalmBlocks } : createDefaultBlocks();
        chatState.activePresetId = chatState.previousCalmPresetId || 'daily';
      }
    }

    if (Array.isArray(chatState.activeSeeds) && chatState.activeSeeds.length > 0) {
      chatState.activeSeeds = chatState.activeSeeds.map((s) => ({ ...s, turnsLeft: s.turnsLeft - 1 }));
    }

    const st = decision.singleDecision;
    if (pending.dailyActive !== false && (!pending.isSwipeOrRegen || pending.usedStagedCue)) {
      if (st?.triggered) {
        chatState.emptyStreak = 0;
        if (st.shuffleUpdate) {
          const { moduleId, cardId, reset } = st.shuffleUpdate;
          if (!chatState.shuffleBags || typeof chatState.shuffleBags !== 'object') chatState.shuffleBags = {};
          if (reset) chatState.shuffleBags[moduleId] = [];
          if (!Array.isArray(chatState.shuffleBags[moduleId])) chatState.shuffleBags[moduleId] = [];
          if (!chatState.shuffleBags[moduleId].includes(cardId)) chatState.shuffleBags[moduleId].push(cardId);
        }
        if (st.consumedSeedId) chatState.activeSeeds = (chatState.activeSeeds || []).filter((s) => s.id !== st.consumedSeedId);
        if (st.plantedSeed) chatState.activeSeeds = [...(chatState.activeSeeds || []), st.plantedSeed];
        if (globalSettings.cooldownOnHighLevel && (st.level === 'L2' || st.level === 'L3')) chatState.cooldownTurns = 1;
      } else {
        if (chatState.cooldownTurns > 0) chatState.cooldownTurns = Math.max(0, chatState.cooldownTurns - 1);
        else if (!pending.usedSkipNextTurn) chatState.emptyStreak = (chatState.emptyStreak || 0) + 1;
      }
    }

    const arc = chatState.activeArc;
    let arcSnapshotStep = '';
    if (arc && !arc.paused && decision.arcDecision && !pending.isSwipeOrRegen) {
      const actNodes = arc.nodes?.length || 1;
      if (arc.isFadingOut) {
        arcSnapshotStep = `第${arc.actIndex || 1}幕 ${arc.currentNodeIndex + 1}/${actNodes}·收束`;
        chatState.activeArc = null;
      } else {
        const node = arc.nodes?.[arc.currentNodeIndex];
        arcSnapshotStep = `第${arc.actIndex || 1}幕 ${arc.currentNodeIndex + 1}/${actNodes}`;
        if (node && node.status === 'ready' && arc.bgStatus !== 'rolling_act') {
          node.turnsSpent = (node.turnsSpent || 0) + 1;
          arc.totalTurnsSpent = (arc.totalTurnsSpent || 0) + 1;
          const planned = Math.max(0, Number(arc.plannedTurns) || 0);
          arc.isFinalAct = planned > 0 && planned - arc.totalTurnsSpent <= 8;

          const arcCtx = {
            chatState,
            globalSettings,
            host,
            probe: probeContext(host),
            getRuntimeData,
          };
          const runArcTask = (task) => {
            Promise.resolve(task)
              .then(() => {
                saveChatState(host);
                onStateUpdated?.();
              })
              .catch(() => {});
          };
          const suggestedNums = String(node.suggestedTurns || '1-2').match(/\d+/g);
          const suggestedMax = suggestedNums && suggestedNums.length ? Number(suggestedNums[suggestedNums.length - 1]) : 2;
          const pacingMode = arc.pacingMode || (globalSettings.arcManualAdvance ? 'manual' : 'fixed_turns');
          if (pacingMode === 'fixed_turns') {
            if (node.turnsSpent >= suggestedMax) {
              runArcTask(advanceArcNode(arc, arcCtx));
            }
          } else if (pacingMode === 'ai_judge' || pacingMode === 'decision_judge') {
            if (!arc.bgStatus || arc.bgStatus === 'idle') {
              runArcTask(judgePacingAsync(arc, arcCtx));
            }
          }
        }
      }
    }

    if (decision.cueText) {
      const snapshotPayload = {
        mode: decision.arcDecision ? 'arc' : st?.triggered ? st.kind : 'dice',
        cardId: st?.cardId || '', deck: st?.moduleId || '',
        title: decision.arcDecision
          ? (decision.arcDecision.fadingOut
            ? decision.arcDecision.arcTitle || '故事链收束'
            : `第${decision.arcDecision.actIndex || 1}幕·第${(decision.arcDecision.nodeIndex ?? 0) + 1}节·${decision.arcDecision.stage || '推进'}`)
          : st?.title || (decision.diceDecision ? `命运 ${decision.diceDecision.roll}` : ''),
        focus: st?.focus || '', roll: decision.diceDecision?.roll ?? null,
        tier: decision.diceDecision?.tierLabel || '',
        tierShort: decision.diceDecision?.tierShort || '',
        diceVisibility: decision.diceDecision?.visibility || '',
        anomaly: decision.diceDecision?.anomalyText || decision.diceDecision?.anomaly || '',
        dice: diceSnapshotDetail(decision.diceDecision),
        arcStep: arcSnapshotStep,
        brief: decision.arcDecision
          ? (decision.arcDecision.situationGoal
            || (decision.arcDecision.eventVectors || []).map((v) => v.text).join(' ＋ ')
            || '故事链局势推进')
          : st?.cueText || decision.diceDecision?.tierCue || '',
      };

      const compact = writeFloorSnapshot(msg, snapshotPayload);
      appendHistory(chatState, {
        ts: Date.now(), msgIndex: resolvedIndex, status: 'injected',
        charCount: report?.charCount || decision.cueText.length, rawCue: decision.cueText,
        deliveryCheck: report?.deliveryCheck || null, ...compact,
      });
      console.log(`[FateDirector] Committed to msg #${resolvedIndex} | title=${snapshotPayload.title || '命运判定'}`);
    } else {
      appendHistory(chatState, {
        ts: Date.now(), msgIndex: resolvedIndex, status: report?.status || 'skipped_prob',
        title: report?.reasonText || '未触发', charCount: 0, rawCue: '',
      });
    }

    // 每轮 Commit 后的自动预掷闭环：明骰立刻为下一轮预掷；无感态保持不显示。
    if (chatState.diceAutoEveryTurn === true) {
      const diceSettings = getDiceSettings(globalSettings);
      if (diceSettings.visibilityMode === 'stealth') {
        chatState.stagedRoll = null;
      } else if (!chatState.stagedRoll) {
        try {
          const runtimeData = await getRuntimeData();
          const lastDice = decision.diceDecision;
          const spec = {
            mode: lastDice?.mode || 'normal',
            modifier: Number(lastDice?.modifier || 0),
            intent: lastDice?.intent || '',
            scaleId: lastDice?.dialId || null,
          };
          const result = rollOnce(spec, chatState, runtimeData, globalSettings);
          chatState.stagedRoll = createStagedRoll(result, { visibility: 'visible' });
        } catch (err) {
          // 预掷失败不阻塞正常 Commit，下一轮发送瞬间仍会兜底掷骰。
          reportError('lifecycle.preRollNextTurn', err);
        }
      }
    }

    saveChatState(host);
    onStateUpdated?.();
    return { committed: true, msgIndex: resolvedIndex };
  }

  return {
    handleGenerateInterceptor, handleChatCompletionPromptReady, commitReceivedMessage,
    clearLiveCue, sweepPendingTurnAfterGenerationEnd, dryRunPreview,
    getArmedRoll, setArmedRoll, toggleArmedRoll,
    getStagedRoll, clearStagedRoll, stageDiceRoll, rerollStagedRoll,
    setDiceVisibility, rerollLastDiceForSwipe, getDiceState,
    toggleDiceAutoEveryTurn, rerollTopbarDice,
    isDailyEnabled, toggleDailyEnabled, rerollDailyCue,
    setArcDailyMode, setDailySelectorMode, setRerollOnSwipe, setArcEngineMode,
    toggleArcPaused, rerollCurrentArcNode,
    getForceNextTrigger, setForceNextTrigger, toggleForceNextTrigger,
    getLastTurnReport, stageNextCue, discardStagedCue, toggleSkipNextTurn, rerollForSwipe,
    getTurnHistory: () => (turnHistory
      ? {
        userHash: turnHistory.userHash,
        triedCardIds: [...turnHistory.triedCardIds],
        originalRollMeta: turnHistory.originalRollMeta,
      }
      : null),
    getPendingTurn: () => pendingTurn,
  };
}
