/** 生命周期控制器（v3）：只负责编排；规划/事务/故事链分别委托 engines/pipeline 与 engines/arc。 */
import {
  getGlobalSettings,
  getChatState,
  saveChatState,
  saveGlobalSettings,
  readFloorSnapshot,
} from './storage.js';
import { probeContext, simpleHash } from './contextProbe.js';
import { stripInlineRoll } from './inlineRollParser.js';
import { registerDiceRuntimeProvider } from './diceEngine.js';
import { planSingleTurn, previewNextDailyCue, resolveDomainContext } from './singleTurnEngine.js';
import { composeCuePrompt, resolvePromptGates } from './promptComposer.js';
import { debugLog } from './core/diagnostics.js';
import {
  hydrateArcState,
  setArcPaused as setArcPausedState,
} from './storyArcEngine.js';
import { ARC_MANUAL_OVERRIDES } from './core/schema.js';
import {
  resolveArcSubState,
  STORY_RECENT_VECTOR_MAX,
  STORY_USED_WORD_MAX,
  STORY_VECTOR_CYCLE_MAX,
} from './engines/arc/arcWeave.js';
import { runDecisionPipeline } from './engines/pipeline/decisionPipeline.js';
import {
  createTurnTransactionManager,
  clearAllExtensionPrompts,
  computeChatToken,
  enforceReportHardLimit,
  hasUnsettledHostTransaction,
  reconcileHistoryAfterDelete,
  REPORT_HARD_MAX_BYTES,
} from './engines/pipeline/turnTransaction.js';
import {
  recordRecentDailyVector,
  recordRecentSlotTemplate,
  recordShuffleBagCard,
} from './dailyDiversification.js';
import { getMergedDailyLexicon, getMergedStoryLexicon } from './core/lexiconRegistry.js';
import {
  buildDailyTrialCue,
  buildStoryTrialHand,
  runWorkshopTrial as runWorkshopTrialEngine,
} from './core/trialEngine.js';

const PENDING_CLEAR_REASONS = new Set(['stopped', 'chat_changed', 'blocked_type', 'message_deleted']);

export function createLifecycleController({
  host,
  getRuntimeData,
  getBaseData = null,
  onStateUpdated = null,
  onLivePulse = null,
  onSwipeDeletedPersist = null,
}) {
  let lastTurnReportMemory = null;
  let turnHistory = null;
  // 日常快捷预览/重抽的 10 步内存回溯栈（不落盘；切聊/重置瞬时态时清空）。
  const DAILY_PREVIEW_HISTORY_LIMIT = 10;
  let dailyPreviewHistory = [];
  // Wave B：跨池借抽作用域（'selected' | 'all'），仅会话态，绝不改写 chatState.blocks / moduleWeights。
  let dailyBorrowScope = 'selected';

  function getDailyBorrowScope() {
    return dailyBorrowScope === 'all' ? 'all' : 'selected';
  }

  function setDailyBorrowScope(scope) {
    dailyBorrowScope = scope === 'all' ? 'all' : 'selected';
    return dailyBorrowScope;
  }

  function recordCueIntoShuffleBags(chatState, cue) {
    if (!chatState || !cue) return;
    const items = Array.isArray(cue.items) && cue.items.length > 0 ? cue.items : [cue];
    for (const item of items) {
      if (!item) continue;
      if ((item.track === 'cards' || item.kind === 'card') && item.moduleId && (item.cardId || item.id)) {
        recordShuffleBagCard(chatState, item.moduleId, item.cardId || item.id);
      } else if (item.track === 'slots' || item.kind === 'slot') {
        if (item.cardId || item.id) recordRecentSlotTemplate(chatState, item.cardId || item.id);
      } else if (item.track === 'vectors' || item.kind === 'vector') {
        if (item.cardId || item.id) recordRecentDailyVector(chatState, item.cardId || item.id);
      }
      if (item.lens?.id) recordRecentDailyVector(chatState, item.lens.id);
    }
  }
  function snapshotCueForHistory(cue) {
    if (!cue || typeof cue !== 'object') return null;
    try {
      return JSON.parse(JSON.stringify(cue));
    } catch {
      return { ...cue };
    }
  }
  function pushDailyPreviewHistory(cue) {
    const snapshot = snapshotCueForHistory(cue);
    if (!snapshot) return;
    dailyPreviewHistory.push(snapshot);
    if (dailyPreviewHistory.length > DAILY_PREVIEW_HISTORY_LIMIT) {
      dailyPreviewHistory.splice(0, dailyPreviewHistory.length - DAILY_PREVIEW_HISTORY_LIMIT);
    }
  }
  function getDailyPreviewHistory() {
    return dailyPreviewHistory.map((item) => snapshotCueForHistory(item)).filter(Boolean);
  }
  function clearDailyPreviewHistory() {
    dailyPreviewHistory = [];
  }
  function undoDailyPreview() {
    const previous = dailyPreviewHistory.pop();
    if (!previous) return null;
    return turn.setArmedDailyCue(previous);
  }
  // 拦截器代次守卫：新请求 / 切聊天 / 停止生成都会让在途旧请求失效。
  let interceptSeq = 0;
  let activeInterceptController = null;

  registerDiceRuntimeProvider(getRuntimeData);

  const turn = createTurnTransactionManager({
    host,
    getRuntimeData,
    getGlobalSettings: () => getGlobalSettings(host),
    onStateUpdated,
    onLivePulse,
    stripInlineRoll,
  });

  // ---------- 骰子/待命状态（委托回合事务机） ----------
  const getStagedRoll = () => turn.getStagedRoll();
  const getArmedRoll = () => turn.getEffectiveArmedRoll();
  const setArmedRoll = (spec) => turn.setArmedRoll(spec);
  const clearStagedRoll = () => turn.clearStagedRoll();
  const stageDiceRoll = (spec) => turn.stageDiceRoll(spec);
  const rerollStagedRoll = (spec) => turn.stageDiceRoll(spec);
  const setDiceVisibility = (mode) => turn.setDiceVisibility(mode);
  const rerollLastDiceForSwipe = () => turn.rerollLastDiceForSwipe();
  const getDiceState = () => turn.getDiceState();
  const toggleArmedRoll = () => turn.toggleArmedRoll();
  const getArmedDailyCue = () => turn.getArmedDailyCue();
  const clearArmedDailyCue = () => turn.clearArmedDailyCue();
  const cancelArmedDaily = () => {
    const current = turn.getArmedDailyCue();
    if (current) pushDailyPreviewHistory(current);
    turn.cancelArmedDaily();
    return current || null;
  };
  const cancelArmedRoll = () => turn.cancelArmedRoll();
  const getArmedEventRoll = () => turn.getArmedEventRoll();
  const clearArmedEventRoll = () => turn.clearArmedEventRoll();
  const stageEventRoll = (spec) => turn.stageEventRoll(spec);
  const rerollTopbarEventDice = () => turn.rerollTopbarEventDice();
  const toggleArmedEventRoll = () => turn.toggleArmedEventRoll();

  /** 顶栏 [x] 直接启停双轨（与自动每轮开关相互独立）。 */
  function setPlayerDiceEnabled(value) {
    const gs = getGlobalSettings(host);
    gs.dice = gs.dice || {};
    gs.dice.playerDiceEnabled = value === true;
    clearPromptsForDisabled('disabled');
    saveGlobalSettings(host);
    onStateUpdated?.();
    return gs.dice.playerDiceEnabled;
  }

  function togglePlayerDiceEnabled() {
    const gs = getGlobalSettings(host);
    return setPlayerDiceEnabled(!(gs.dice?.playerDiceEnabled !== false));
  }

  function setEventDiceEnabled(value) {
    const gs = getGlobalSettings(host);
    gs.dice = gs.dice || {};
    gs.dice.eventDiceEnabled = value === true;
    clearPromptsForDisabled('disabled');
    saveGlobalSettings(host);
    onStateUpdated?.();
    return gs.dice.eventDiceEnabled;
  }

  function toggleEventDiceEnabled() {
    const gs = getGlobalSettings(host);
    return setEventDiceEnabled(!(gs.dice?.eventDiceEnabled === true));
  }

  /**
   * 手抽 / 重抽下一轮日常卡：纯预览（零副作用）后写入内存挂起槽。
   * 传入 excludeCardId 保证连续点击每次必换新卡。
   */
  async function armNextDailyCue({ excludeCardId = null, crossPoolBorrow = undefined, onlyModuleId = '' } = {}) {
    const runtimeData = await getRuntimeData();
    const chatState = getChatState(host);
    const globalSettings = getGlobalSettings(host);
    const previousCue = turn.getArmedDailyCue();
    // 刷走旧卡时先写入洗牌袋，保证小池子/NSFW 一轮未走完绝不重复吐同一张。
    if (previousCue) recordCueIntoShuffleBags(chatState, previousCue);
    // 单一事实来源：手抽一旦成功，旧的持久化待命卡立即让位，避免两颗「下轮卡」胶囊并存。
    const hadStagedCue = Boolean(chatState.stagedCue);
    if (hadStagedCue) chatState.stagedCue = null;
    const useCrossPool = crossPoolBorrow !== undefined
      ? crossPoolBorrow === true
      : (dailyBorrowScope === 'all');
    const cue = previewNextDailyCue(chatState, globalSettings, runtimeData, {
      excludeCardId,
      excludeContrastId: turn.getArmedDailyCue()?.contrast?.id || null,
      probe: probeContext(host),
      arcActive: Boolean(chatState.activeArc && !chatState.activeArc.paused),
      crossPoolBorrow: useCrossPool,
      onlyModuleId: String(onlyModuleId || ''),
    });
    if (!cue) {
      if (hadStagedCue) saveChatState(host);
      return null;
    }
    recordCueIntoShuffleBags(chatState, cue);
    cue.borrowScope = onlyModuleId ? `module:${onlyModuleId}` : (useCrossPool ? 'all' : 'selected');
    if (previousCue) pushDailyPreviewHistory(previousCue);
    if (hadStagedCue) saveChatState(host);
    return turn.setArmedDailyCue(cue);
  }

  function rerollArmedDailyCue(opts = {}) {
    const current = turn.getArmedDailyCue();
    return armNextDailyCue({
      excludeCardId: current?.cardId || null,
      crossPoolBorrow: opts.crossPoolBorrow,
      onlyModuleId: opts.onlyModuleId || '',
    });
  }

  function armDailyFromModule(moduleId) {
    const current = turn.getArmedDailyCue();
    return armNextDailyCue({
      excludeCardId: current?.cardId || null,
      crossPoolBorrow: true,
      onlyModuleId: String(moduleId || ''),
    });
  }
  const toggleDiceAutoEveryTurn = async () => {
    const result = await turn.toggleDiceAutoEveryTurn();
    clearPromptsForDisabled('disabled');
    return result;
  };
  const rerollTopbarDice = () => turn.rerollTopbarDice();

  // ---------- 设置开关 ----------
  function setDailySelectorMode(mode) {
    const gs = getGlobalSettings(host);
    gs.dailySelectorMode = mode === 'decision' ? 'decision' : 'random';
    saveGlobalSettings(host); onStateUpdated?.(); return gs.dailySelectorMode;
  }

  function setRerollOnSwipe(value) {
    const gs = getGlobalSettings(host);
    gs.swipePolicy = value === true ? 'reroll' : 'lock';
    saveGlobalSettings(host); onStateUpdated?.(); return gs.swipePolicy === 'reroll';
  }

  const isDailyEnabled = () => getChatState(host).dailyEnabled !== false;

  function wakeMasterIfNeeded() {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    let changed = false;
    if (globalSettings.enabled === false) { globalSettings.enabled = true; changed = true; }
    if (chatState.snoozeTurns > 0) { chatState.snoozeTurns = 0; changed = true; }
    if (chatState.skipNextTurn) { chatState.skipNextTurn = false; changed = true; }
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
    clearPromptsForDisabled('disabled');
    saveChatState(host);
    onStateUpdated?.();
    return { enabled: next, stagedCue: chatState.stagedCue || null };
  }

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

  function setArcPaused(paused) {
    const cs = getChatState(host);
    const arc = cs.activeArc;
    if (!arc) return null;
    const next = Boolean(paused);
    setArcPausedState(arc, next);
    if (!next) { wakeMasterIfNeeded(); cs.skipNextTurn = false; }
    clearPromptsForDisabled('disabled');
    saveChatState(host); onStateUpdated?.(); return { paused: next, arc };
  }

  function toggleArcPaused() {
    const arc = getChatState(host).activeArc;
    if (!arc) return null;
    return setArcPaused(!arc.paused);
  }

  /** 创意工坊试演：只读当前作品与设置，合成一条真实提示词，不动任何持久状态。 */
  async function runWorkshopTrial(payload = {}) {
    const gs = getGlobalSettings(host);
    const cs = getChatState(host);
    const base = typeof getBaseData === 'function' ? getBaseData() : null;
    const runtime = await getRuntimeData();
    let mergedDaily = null;
    let mergedStory = null;
    try {
      if (base) {
        mergedDaily = getMergedDailyLexicon(base, gs);
        mergedStory = getMergedStoryLexicon(base.storyLexicon || base, gs);
      }
    } catch (err) {
      debugLog('workshop.trial.lexicon', err?.message || String(err));
    }
    return runWorkshopTrialEngine({
      ...(payload && typeof payload === 'object' ? payload : {}),
      globalSettings: gs,
      chatState: cs,
      runtimeData: {
        ...(runtime || {}),
        __workshopMergedDaily: mergedDaily,
        __workshopMergedStory: mergedStory,
      },
    });
  }

  /**
   * 创意工坊「挂起试演」：把选中的日常条目或故事链手牌挂到下一轮真实发送。
   * 在途回合会立即失效（prepare 已定格），所以直接明确拒绝，等本轮完成后再挂。
   */
  async function armWorkshopTrial(payload = {}) {
    const inFlight = () => {
      const pending = turn.getPendingTurn();
      return Boolean(pending && (pending.state === 'PREPARED' || pending.state === 'ATTACHED'));
    };
    if (inFlight()) {
      return {
        ok: false,
        reason: 'in_flight',
        message: '当前回合正在演算中，挂起试演会立即失效；请等本轮完成后再挂起。',
      };
    }
    const gs = getGlobalSettings(host);
    const cs = getChatState(host);
    const base = typeof getBaseData === 'function' ? getBaseData() : null;
    const runtime = await getRuntimeData();
    if (inFlight()) {
      return {
        ok: false,
        reason: 'in_flight',
        message: '当前回合正在演算中，挂起试演会立即失效；请等本轮完成后再挂起。',
      };
    }
    let mergedDaily = null;
    let mergedStory = null;
    try {
      if (base) {
        mergedDaily = getMergedDailyLexicon(base, gs);
        mergedStory = getMergedStoryLexicon(base.storyLexicon || base, gs);
      }
    } catch (err) {
      debugLog('workshop.arm.lexicon', err?.message || String(err));
    }
    const runtimePacket = {
      ...(runtime || {}),
      __workshopMergedDaily: mergedDaily,
      __workshopMergedStory: mergedStory,
    };
    const scope = payload?.scope === 'storyArc' || payload?.scope === 'story' || payload?.area === 'story'
      ? 'storyArc'
      : 'daily';
    if (scope === 'storyArc') {
      const result = buildStoryTrialHand({
        kind: payload.kind || payload.assetKind || payload.type,
        item: payload.item,
        globalSettings: gs,
        chatState: cs,
        runtimeData: runtimePacket,
      });
      if (!result.ok) return result;
      if (!cs.activeArc) {
        return { ok: false, message: '当前聊天还没有进行中的故事链，无法挂起手牌试演。', canEnable: { key: 'activeArc' } };
      }
      if (result.manualRestOverride) cs.activeArc.manualRestOverride = result.manualRestOverride;
      cs.activeArc.pendingHand = result.hand;
      saveChatState(host);
      onStateUpdated?.();
      return {
        ok: true,
        scope: 'storyArc',
        kind: result.kind,
        itemName: result.itemName,
        message: result.message,
      };
    }
    const result = buildDailyTrialCue({
      track: payload.track || payload.kind,
      item: payload.item,
      foreshadowMode: payload.foreshadowMode || payload.trialMode,
      globalSettings: gs,
      chatState: cs,
      runtimeData: runtimePacket,
    });
    if (!result.ok) return result;
    turn.setArmedDailyCue(result.cue);
    saveChatState(host);
    return {
      ok: true,
      scope: 'daily',
      track: result.track,
      itemName: result.itemName,
      message: result.message,
    };
  }

  // ---------- 强制触发/报告 ----------
  const getForceNextTrigger = () => turn.getForceNextTrigger();
  const setForceNextTrigger = (value) => turn.setForceNextTrigger(value);
  const toggleForceNextTrigger = () => turn.toggleForceNextTrigger();

  function getLastTurnReport() {
    return lastTurnReportMemory || getChatState(host)?.lastTurnReport || {
      status: 'never', timestamp: 0, turnIndex: 0,
      reasonText: '尚未开局 · 发送消息后随机判定', summaryTitle: '', charCount: 0, estTokens: 0,
      composedPrompt: '', segmentsMeta: [], valveMode: 'open', eventDieTarget: null,
      storyHandSummary: '', dailySummary: '', decisionXray: null, injectSlot: null, deliveryCheck: null,
    };
  }

  /**
   * 在途回合（已 prepare、尚未 commit）。
   * 只暴露非剧透状态：绝不带牌面、点数或提示词，UI 只能显示「演算中」。
   */
  function getInFlightTurn() {
    const pending = turn.getPendingTurn();
    if (!pending || (pending.state !== 'PREPARED' && pending.state !== 'ATTACHED')) return null;
    // 玩家自己挂起的点数不属于剧透：允许在演算中继续可见，其余内容一律不暴露。
    const armed = getArmedRoll();
    const diceRoll = pending.decision?.diceDecision?.roll ?? null;
    const armedUsedRoll = armed && diceRoll != null && Number(armed.roll) === Number(diceRoll)
      ? Number(armed.roll)
      : null;
    return { inFlight: true, state: pending.state, startedAt: pending.createdAt || 0, armedUsedRoll };
  }

  function recordTurnReport(chatState, report) {
    // P1-3：无论来源如何，进入内存与 chat state 的报告都先过 4096 UTF-8 字节硬上限。
    const bounded = report ? enforceReportHardLimit(report, REPORT_HARD_MAX_BYTES) : report;
    lastTurnReportMemory = bounded;
    if (chatState && typeof chatState === 'object') chatState.lastTurnReport = bounded;
    return bounded;
  }

  function clearLiveCue(reason = '') {
    clearAllExtensionPrompts(host);
    if (PENDING_CLEAR_REASONS.has(reason)) {
      invalidateIntercept();
      turn.abort(reason);
    }
    if (reason === 'chat_changed') {
      resetTurnMemory();
      resetTransient();
    }
  }

  /** 开关关闭/拦截器启动时的 Clear-First：清槽、吊销在途拦截并中止未提交事务。 */
  function clearPromptsForDisabled(reason = 'disabled') {
    clearAllExtensionPrompts(host);
    invalidateIntercept();
    turn.abort(reason);
  }

  /** 清空跨回合内存记忆：上一轮报告与同轮去重历史不得串到新聊天。 */
  function resetTurnMemory() {
    lastTurnReportMemory = null;
    turnHistory = null;
  }

  /** 清空一次性武装状态（暗骰 / 强制触发）。 */
  function resetTransient() {
    turn.resetTransient();
    clearDailyPreviewHistory();
  }

  // 酒馆当前传入的 abort 是「请求中止生成」的函数，无法被监听；若未来版本改传
  // AbortSignal 则自动联动。停止生成 / 切聊天的取消由 GENERATION_STOPPED / CHAT_CHANGED 兜底。
  function toAbortSignal(value) {
    return value && typeof value.addEventListener === 'function' && typeof value.aborted === 'boolean'
      ? value
      : null;
  }

  /**
   * 开始一次拦截：递增代次、取消上一轮在途请求，并把酒馆的 abort 信号与本次
   * AbortController 联动。返回的 isStale() 用于 await 之后丢弃过期结果。
   */
  function beginIntercept(externalAbort) {
    interceptSeq += 1;
    activeInterceptController?.abort();
    if (typeof AbortController === 'undefined') {
      const seq = interceptSeq;
      return { signal: null, isStale: () => seq !== interceptSeq, release: () => {} };
    }
    const controller = new AbortController();
    activeInterceptController = controller;
    const externalSignal = toAbortSignal(externalAbort);
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort();
      else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const seq = interceptSeq;
    return {
      signal: controller.signal,
      isStale: () => seq !== interceptSeq || controller.signal.aborted,
      release: () => {
        externalSignal?.removeEventListener?.('abort', onExternalAbort);
        if (activeInterceptController === controller) activeInterceptController = null;
      },
    };
  }

  function invalidateIntercept() {
    interceptSeq += 1;
    activeInterceptController?.abort();
    activeInterceptController = null;
  }

  function rememberTurn(userHash, decision) {
    if (!userHash) return;
    if (!turnHistory || turnHistory.userHash !== userHash) {
      turnHistory = { userHash, triedCardIds: new Set(), originalRollMeta: null };
    }
    if (!turnHistory.originalRollMeta) {
      const dice = decision?.diceDecision;
      const eventDice = decision?.eventDiceDecision;
      turnHistory.originalRollMeta = dice
        ? {
          hadRoll: true, mode: dice.mode || 'normal', modifier: Number(dice.modifier || 0), intent: dice.intent || '', scaleId: dice.dialId || null,
          hadEvent: Boolean(eventDice),
          eventRollMeta: eventDice ? { mode: eventDice.mode || 'normal', modifier: Number(eventDice.modifier || 0), intent: eventDice.intent || '' } : null,
        }
        : {
          hadRoll: false, mode: 'normal', modifier: 0, intent: '', scaleId: null,
          hadEvent: Boolean(eventDice),
          eventRollMeta: eventDice ? { mode: eventDice.mode || 'normal', modifier: Number(eventDice.modifier || 0), intent: eventDice.intent || '' } : null,
        };
    }
    const single = decision?.singleDecision;
    const cardIds = [
      single?.cardId,
      ...(Array.isArray(single?.items) ? single.items.map((item) => item?.cardId) : []),
    ].filter(Boolean);
    for (const cardId of cardIds) turnHistory.triedCardIds.add(cardId);
  }

  async function stageNextCue(excludeIds = [], options = {}) {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    const runtimeData = await getRuntimeData();
    const probe = probeContext(host);
    const excludes = new Set(excludeIds);
    if (chatState.stagedCue?.cardId) excludes.add(chatState.stagedCue.cardId);
    // 手动预抽是玩家主动点名的一张日常卡：永远按全开池本地抽，不偷跑决策模型。
    const singleDecision = planSingleTurn(chatState, globalSettings, runtimeData, probe, {
      valveMode: 'open',
      forceTrigger: true,
      excludeCardIds: [...excludes],
    });
    if (!singleDecision?.triggered) return null;
    const staged = {
      id: `staged_${Date.now().toString(36)}`,
      mode: singleDecision.kind || 'card',
      deck: singleDecision.moduleId || '',
      title: singleDecision.title || '预抽灵感',
      focus: singleDecision.focus || '',
      cardId: singleDecision.cardId || '',
      rawCue: composeCuePrompt({
        singleDecision,
        directiveStrength: globalSettings?.directiveStrength || 'standard',
        allowPlayerImpersonation: globalSettings?.allowPlayerImpersonation === true,
      }),
      singleDecision,
      createdAt: Date.now(),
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
    if (chatState.skipNextTurn) {
      // 与主动挂起严格互斥：跳过下轮时清空待命卡、待命骰与已挂起的日常卡。
      chatState.stagedCue = null;
      turn.clearArmedDailyCue();
      turn.clearArmedEventRoll();
      clearStagedRoll();
    }
    saveChatState(host);
    onStateUpdated?.();
    return chatState.skipNextTurn;
  }

  async function rerollForSwipe() {
    const chatState = getChatState(host);
    const prevCardId = chatState.lastTurnLock?.decision?.singleDecision?.cardId
      || chatState.history?.[chatState.history.length - 1]?.cardId || '';
    chatState.lastTurnLock = null;
    return stageNextCue(prevCardId ? [prevCardId] : [], { force: true });
  }

  /**
   * 幂等补全故事链派生字段 / 预抽手牌（读档、切聊、旧档迁移后调用）。
   * 不覆盖已有有效手牌；词库未加载时保持原样，绝不误删。
   */
  function hydrateArcForTurn(chatState, runtimeData, globalSettings) {
    if (!chatState?.activeArc || !runtimeData?.storyLexicon) return false;
    const before = JSON.stringify(chatState.activeArc);
    hydrateArcState(chatState, runtimeData.storyLexicon, {
      dailyIsPureSolo: resolveDomainContext(globalSettings, chatState, runtimeData).isPureSolo === true,
    });
    return JSON.stringify(chatState.activeArc) !== before;
  }

  async function hydrateArc() {
    const runtimeData = await getRuntimeData();
    const chatState = getChatState(host);
    const changed = hydrateArcForTurn(chatState, runtimeData, getGlobalSettings(host));
    if (changed) {
      saveChatState(host);
      onStateUpdated?.();
    }
    return changed;
  }

  // ---------- 决策管线 / 事务机 ----------
  async function handleGenerateInterceptor(chat, _contextSize, abort, type) {
    // 同一聊天存在未落定事务时绝不打断它：保留已注入的提示与瞬态，直接拒绝重叠请求。
    // 仅当遗留事务明确属于另一个聊天（跨聊且未收到 CHAT_CHANGED）时才安全终止并清理。
    const pendingAtStart = turn.getPendingTurn();
    // 跨管理器兜底：别的管理器在本 host 上落定了活跃事务时同样不得清槽或抢占。
    const foreignActive = !pendingAtStart && hasUnsettledHostTransaction(host);
    let holdClear = false;
    if (pendingAtStart) {
      const pendingToken = pendingAtStart.requestContext?.chatToken || pendingAtStart.chatToken;
      const liveToken = computeChatToken(host);
      // 惰性跳过事务不携带任何注入/决策：允许后续重生成按既有行为清槽并重新落定。
      if (pendingAtStart.inert && pendingToken === liveToken) {
        // fall through：走正常 blocked/inert 分支
      } else if (!pendingToken || !liveToken || pendingToken === liveToken) {
        // 活跃事务：暂不清槽，先让管线判定是否为 blocked 类型（blocked_type 必须清空残留）；
        // 只有正常生成类型才会在管线后被重叠门禁拒绝。
        // 上一代生成已明确结束（endedAt）后的新发送属于顺序回合：允许清槽并 supersede 旧事务。
        holdClear = !pendingAtStart.endedAt;
      } else {
        turn.abort('chat_token_mismatch');
      }
    }
    if (foreignActive) holdClear = true;
    if (!holdClear) clearAllExtensionPrompts(host);
    const guard = beginIntercept(abort);
    try {
      const chatState = getChatState(host);
      const globalSettings = getGlobalSettings(host);
      const probe = probeContext(host, chat);
      const gates = resolvePromptGates({ globalSettings, chatState });
      const modulesOn = gates.anyModuleEnabled;
      let inlineSpec = null;
      let runtimeData = null;
      if (modulesOn) {
        const inlineStripped = probe.lastUserIndex >= 0 && Array.isArray(chat) && chat[probe.lastUserIndex]
          ? stripInlineRoll(chat[probe.lastUserIndex].mes || '')
          : { rollSpec: null };
        inlineSpec = inlineStripped.rollSpec || null;
        runtimeData = await getRuntimeData();
        // 旧档迁移 / 切聊后：先补齐派生域与预抽手牌，再进入只读 prepare 管线。
        if (hydrateArcForTurn(chatState, runtimeData, globalSettings)) saveChatState(host);
      }

      const result = await runDecisionPipeline({
        host,
        chatState,
        globalSettings,
        runtimeData,
        probe,
        type,
        inlineSpec,
        armedOneShotRoll: turn.getArmedRoll(),
        armedEventRoll: turn.getArmedEventRoll(),
        armedDailyCue: turn.getArmedDailyCue(),
        forceNextTrigger: turn.getForceNextTrigger(),
        turnHistory,
        signal: guard.signal,
      });

      // 过期请求（新发送 / 切聊天 / 停止生成）绝不 prepare，也绝不注入。
      if (guard.isStale()) return;

      if (result.blocked) {
        if (!foreignActive) clearLiveCue('blocked_type');
        // 非正常生成类型不产生可展示的回合结果，也不覆盖上一已落地楼层。
        debugLog('interceptor', `blocked | type=${type} | status=${result.report.status}`);
        onStateUpdated?.();
        return;
      }

      // 并发场景下，另一条请求可能已在本请求跑管线期间落定事务。
      // 此时 prepare 会拒绝；必须保留先到事务的提示与瞬态，且不把被拒决策写入 triedCardIds。
      const injectionMode = globalSettings.injectionMode || 'user_tail';
      const pendingNow = turn.getPendingTurn();
      const pendingNowToken = pendingNow?.requestContext?.chatToken || pendingNow?.chatToken;
      const sameChatPending = Boolean(pendingNow)
        && pendingNowToken === computeChatToken(host)
        && !pendingNow.endedAt
        && !(pendingNow.inert === true && result.inert === true);
      let prepared = null;
      if (!sameChatPending) {
        if (injectionMode !== 'd0_system') clearLiveCue('user_tail_mode');
        prepared = turn.prepare(result, {
          userHash: probe.lastUserHash,
          isGroup: probe.isGroup,
          injectionMode,
          turnHistory,
        });
      }
      if (!prepared) {
        debugLog('interceptor', `prepare_rejected | type=${type || 'normal'} | pending=${pendingNow?.turnId || pendingAtStart?.turnId || ''}`);
        onStateUpdated?.();
        return;
      }
      if (!result.inert) rememberTurn(probe.lastUserHash, result.decision);
      if (result.cueText) debugLog('interceptor', `fired | type=${type || 'normal'} | valve=${result.valveMode} | status=${result.status} | chars=${result.cueText.length}`);
      onStateUpdated?.();
    } finally {
      guard.release();
    }
  }

  function handleChatCompletionPromptReady(eventData, options = {}) {
    const pending = turn.getPendingTurn();
    if (pending && !pending.inert && pending.cueText) {
      const gates = resolvePromptGates({
        globalSettings: getGlobalSettings(host),
        chatState: getChatState(host),
      });
      const decision = pending.decision || {};
      const keys = new Set((pending.report?.segmentsMeta || []).map((meta) => meta?.key).filter(Boolean));
      const usesArc = keys.has('arc') || Boolean(decision.arcDecision);
      const usesDaily = keys.has('daily') || Boolean(decision.singleDecision?.triggered);
      const usesPlayerDice = keys.has('playerDice') || Boolean(decision.diceDecision);
      const usesEventDice = keys.has('eventDice') || Boolean(decision.eventDiceDecision);
      const gateMismatch = gates.disabled
        || (usesArc && !gates.arcEnabled)
        || (usesDaily && !gates.dailyEnabled)
        || (usesPlayerDice && !gates.playerDiceEnabled)
        || (usesEventDice && !gates.eventDiceEnabled);
      if (gateMismatch) {
        clearAllExtensionPrompts(host);
        turn.abort('disabled');
        onStateUpdated?.();
        return { attached: false, reason: 'disabled' };
      }
    }
    const res = turn.attachToPromptReady(eventData, options);
    if (res.attached) onStateUpdated?.();
    return res;
  }

  async function commitReceivedMessage(msgIndex, msgObj = null, commitOptions = {}) {
    const res = await turn.commit(msgIndex, msgObj, commitOptions);
    if (res?.committed) {
      // 只有真正落地的回合才允许更新「本轮结果」主数据源。
      if (res.report) recordTurnReport(getChatState(host), res.report);
      onStateUpdated?.();
    }
    return res;
  }

  function sweepPendingTurnAfterGenerationEnd() {
    turn.markGenerationEnded();
  }

  async function dryRunPreview(count = 3) {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    const runtimeData = await getRuntimeData();
    const probe = probeContext(host);
    const results = [];
    for (let i = 0; i < count; i++) {
      const result = await runDecisionPipeline({
        host, chatState, globalSettings, runtimeData, probe, type: 'normal',
        armedOneShotRoll: null, forceNextTrigger: false, turnHistory: null,
      });
      results.push({ round: i + 1, ...result.decision });
    }
    return results;
  }

  // ---------- 删楼 / 回溯（v2.0 仅保留单层快照回滚，旧 cursor drift 已移除） ----------
  function checkArcTimelineDrift() {
    return { drifted: false };
  }

  function rollbackArcToLatestFloor() {
    return { ok: false, reason: 'unsupported' };
  }

  function dismissArcDrift() {
    return true;
  }

  /** 从楼层历史快照重建一条可展示的「本轮结果」（用于删楼后回退）。 */
  function reportFromHistoryEntry(entry) {
    return enforceReportHardLimit({
      status: entry.status || 'injected',
      timestamp: entry.ts || 0,
      turnIndex: 0,
      floorIndex: Number(entry.msgIndex),
      reasonText: entry.title || '',
      summaryTitle: entry.title || '',
      charCount: entry.charCount || 0,
      estTokens: Math.ceil(String(entry.rawCue || '').length / 1.5),
      composedPrompt: entry.rawCue || '',
      segmentsMeta: [],
      valveMode: entry.valveMode || 'open',
      eventDieTarget: entry.eventDieTarget || null,
      storyHandSummary: entry.storyHandSummary || '',
      dailySummary: entry.dailySummary || '',
      decisionXray: null,
      injectSlot: null,
      deliveryCheck: entry.deliveryCheck || null,
      diceRoll: entry.roll ?? null,
      diceTier: entry.tier || '',
      diceTierShort: entry.tierShort || '',
      diceVisibility: entry.diceVisibility || '',
      diceAnomaly: entry.anomaly || '',
      restoredFromHistory: true,
    }, REPORT_HARD_MAX_BYTES);
  }

  /**
   * 按 userHash 找回仍在场的 user 消息索引（用于删楼后重绑锁/去重记忆）。
   * userHash 绑定了旧楼层索引；删除消息后索引整体前移，因此按 0..maxShift 的旧索引偏移逐一匹配，
   * 只要该 user 的正文仍在原位置前移若干楼层，就能把 lastTurnLock / turnHistory 迁到新索引。
   */
  function findChatUserIndexByHash(chat, userHash, maxShift = 0) {
    if (!userHash || !Array.isArray(chat)) return -1;
    const shiftLimit = Math.max(0, Math.min(200, Math.floor(Number(maxShift) || 0)));
    for (let shift = 0; shift <= shiftLimit; shift++) {
      for (let i = chat.length - 1; i >= 0; i--) {
        const m = chat[i];
        if (!m || m.is_system || !m.is_user) continue;
        if (simpleHash(`${i + shift}:${String(m.mes || '')}`) === userHash) return i;
      }
    }
    return -1;
  }

  /** 删楼/换分支后按当前 user 消息重绑锁与去重记忆；返回是否发生实际变化。 */
  function rebindTurnMemoryAfterFloorChange(chatState, chat, maxShift) {
    let changed = false;
    const probe = probeContext(host);
    const currentHash = probe.lastUserHash || '';
    const currentUserIndex = probe.lastUserIndex;
    if (chatState.lastTurnLock) {
      const lockHash = chatState.lastTurnLock.userHash || '';
      if (currentHash && lockHash !== currentHash) {
        const lockUserIndex = findChatUserIndexByHash(chat, lockHash, maxShift);
        if (lockUserIndex >= 0 && lockUserIndex === currentUserIndex) {
          chatState.lastTurnLock = { ...chatState.lastTurnLock, userHash: currentHash };
        } else {
          chatState.lastTurnLock = null;
        }
        changed = true;
      }
    }
    if (turnHistory) {
      const historyHash = turnHistory.userHash || '';
      if (currentHash && historyHash !== currentHash) {
        const historyUserIndex = findChatUserIndexByHash(chat, historyHash, maxShift);
        if (historyUserIndex >= 0 && historyUserIndex === currentUserIndex) {
          turnHistory = { ...turnHistory, userHash: currentHash };
        } else {
          turnHistory = null;
        }
        changed = true;
      }
    }
    return changed;
  }

  /**
   * 用当前已提交历史同步 lastTurnReport 与内存报告；返回是否发生实际变化。
   * 仅写入不超过硬预算的恢复报告。
   */
  function syncLastTurnReportFromHistory(chatState, entries, { clearWhenEmpty = false } = {}) {
    const beforeMemory = lastTurnReportMemory;
    const beforeState = chatState.lastTurnReport;
    if (entries.length > 0) {
      const latest = entries[entries.length - 1];
      const report = enforceReportHardLimit(reportFromHistoryEntry(latest), REPORT_HARD_MAX_BYTES);
      lastTurnReportMemory = report;
      chatState.lastTurnReport = report;
      return JSON.stringify(report) !== JSON.stringify(beforeState)
        || JSON.stringify(report) !== JSON.stringify(beforeMemory);
    }
    if (!clearWhenEmpty) return false;
    const changed = beforeMemory != null || beforeState != null;
    lastTurnReportMemory = null;
    chatState.lastTurnReport = null;
    return changed;
  }

  /**
   * 用当前 activeArc 的提交后状态构造安全的「前态」楼层快照。
   * 紧凑楼层快照不含旧手牌/完整回滚字段，因此不能恢复被删分支的原快照；
   * 这里丢弃旧 rolledHand 与旧前态，避免后续回滚到已不存在的分支。
   */
  function buildSafeArcFloorSnapshot(activeArc, mesId) {
    const numericMesId = Number(mesId);
    if (!activeArc || typeof activeArc !== 'object' || !Number.isFinite(numericMesId)) return null;
    const beats = Array.isArray(activeArc.beats) ? activeArc.beats : [];
    const stageMax = Math.max(0, (beats.length || 1) - 1);
    const stage = Math.min(stageMax, Math.max(0, Math.floor(Number(activeArc.stageIndex) || 0)));
    const beat = beats[stage] || {};
    const asArray = (value) => (Array.isArray(value) ? value : []);
    const manualOverride = ARC_MANUAL_OVERRIDES.includes(activeArc.manualRestOverride)
      ? activeArc.manualRestOverride
      : null;
    return {
      mesId: Math.max(0, Math.floor(numericMesId)),
      preStageIndex: stage,
      preTurnsInBeat: Math.max(0, Math.floor(Number(activeArc.turnsInBeat) || 0)),
      preNextRemindTurn: activeArc.nextRemindTurn == null
        ? null
        : Math.max(0, Math.floor(Number(activeArc.nextRemindTurn) || 0)),
      preSubState: resolveArcSubState(activeArc),
      prePivotArmed: activeArc.pivotArmed === true,
      preManualRestOverride: manualOverride,
      preTwistSeeded: activeArc.twist?.seeded === true,
      preTwistTriggered: activeArc.twist?.triggered === true,
      preStarvation: { ...(activeArc.starvation && typeof activeArc.starvation === 'object' ? activeArc.starvation : {}) },
      preRecentVectorIds: [...asArray(activeArc.recentVectorIds)].slice(0, STORY_RECENT_VECTOR_MAX),
      preBeatFocusNote: String(beat.beatFocusNote || '').slice(0, 120),
      preTotalTurnsSpent: Math.max(0, Math.floor(Number(activeArc.totalTurnsSpent) || 0)),
      preUsedWordIds: [...asArray(activeArc.usedWordIds)].slice(-STORY_USED_WORD_MAX),
      preUsedVectorCycle: [...asArray(activeArc.usedVectorCycle)].slice(0, STORY_VECTOR_CYCLE_MAX),
      rolledHand: null,
    };
  }

  /**
   * 当 lastFloorSnapshot.mesId 指向被删除 swipe 的楼层且分支可能变化时：
   * 新当前楼层仍有紧凑楼层快照 -> 重建安全前态快照；否则清空，避免沿用已删分支状态。
   */
  function reconcileArcFloorSnapshotAfterSwipe(chatState, swipeIndex, currentMessage, branchAffected) {
    if (!branchAffected) return false;
    const activeArc = chatState.activeArc;
    const snapshot = activeArc?.lastFloorSnapshot;
    if (!activeArc || !snapshot || typeof snapshot !== 'object') return false;
    const mesId = Number(snapshot.mesId);
    if (!Number.isFinite(mesId) || Math.floor(mesId) !== swipeIndex) return false;
    const currentFloorSnapshot = readFloorSnapshot(currentMessage);
    const hasCurrentFloorSnapshot = Boolean(
      currentFloorSnapshot && typeof currentFloorSnapshot === 'object'
      && Object.keys(currentFloorSnapshot).length > 0,
    );
    const nextSnapshot = hasCurrentFloorSnapshot ? buildSafeArcFloorSnapshot(activeArc, swipeIndex) : null;
    if (JSON.stringify(nextSnapshot) === JSON.stringify(snapshot)) return false;
    activeArc.lastFloorSnapshot = nextSnapshot;
    return true;
  }

  /**
   * 删除楼层后：
   * 1) 历史条目按消息指纹 / 楼层快照重定位，后续楼层 msgIndex 准确平移（旧无指纹历史用快照兜底）；
   * 2) lastTurnLock / turnHistory 的 userHash 跟随仍在场的最后 user 重绑，目标 user 已删除则失效；
   * 3) 从重定位后的最新已提交快照重建 lastTurnReport，并同步落盘。
   */
  function reconcileAfterMessageDeleted() {
    const chatState = getChatState(host);
    const chat = Array.isArray(host?.chat) ? host.chat : [];
    const history = Array.isArray(chatState.history) ? chatState.history : [];
    const hadHistory = history.length > 0;
    const { entries, matches, changed } = reconcileHistoryAfterDelete(history, chat, { maxItems: 30 });
    chatState.history = entries;

    // 删楼数量上界：旧最大楼层索引相对当前楼层数的溢出 + 已重定位条目的索引前移量。
    const oldMaxIndex = history.reduce((max, entry) => {
      const n = Number(entry?.msgIndex);
      return Number.isFinite(n) ? Math.max(max, Math.floor(n)) : max;
    }, -1);
    const shiftFromMatches = (Array.isArray(matches) ? matches : [])
      .reduce((max, m) => Math.max(max, (Number(m.oldIndex) || 0) - (Number(m.newIndex) || 0)), 0);
    const maxShift = Math.max(0, oldMaxIndex - (chat.length - 1), shiftFromMatches);
    rebindTurnMemoryAfterFloorChange(chatState, chat, maxShift);

    if (entries.length > 0) {
      const latest = entries[entries.length - 1];
      const report = enforceReportHardLimit(reportFromHistoryEntry(latest), REPORT_HARD_MAX_BYTES);
      lastTurnReportMemory = report;
      chatState.lastTurnReport = report;
    } else if (hadHistory || chat.length === 0) {
      lastTurnReportMemory = null;
      chatState.lastTurnReport = null;
    }
    if (changed || entries.length > 0) {
      // 删楼后立即持久化重映射结果，避免再次打开聊天时仍指向旧楼层。
      saveChatState(host);
    }
    return getLastTurnReport();
  }

  /**
   * 原生 MESSAGE_SWIPE_DELETED 后校准 Fate 状态：
   * - history 仍由 reconcileHistoryAfterDelete 统一重定位/校准，可按被删分支重建当前分支指纹与快照；
   * - lastFloorSnapshot 仅在 mesId 命中且当前分支可能变化时重建安全前态或清空；
   * - lastTurnReport 仅在报告属于受影响楼层时按最新历史重建/清理；
   * - 只有实际发生变化才调用 saveChatState(host)（单次），重复调用幂等。
   */
  function reconcileAfterSwipeDeleted(payload) {
    const chatState = getChatState(host);
    const chat = Array.isArray(host?.chat) ? host.chat : [];
    const messageId = Number(payload?.messageId);
    if (!Number.isInteger(messageId) || messageId < 0 || messageId >= chat.length) {
      return getLastTurnReport();
    }
    const history = Array.isArray(chatState.history) ? chatState.history : [];
    const oldLatestFloor = history.reduce((max, entry) => {
      const n = Number(entry?.msgIndex);
      return Number.isFinite(n) ? Math.max(max, Math.floor(n)) : max;
    }, -1);
    const { entries, changed, swipe } = reconcileHistoryAfterDelete(history, chat, {
      maxItems: 30,
      swipeDelete: payload,
    });
    chatState.history = entries;

    // Swipe 删除不移动楼层；若受影响的是当前 user 消息且正文切换，则锁/去重记忆失配即清理。
    let nonHistoryChanged = rebindTurnMemoryAfterFloorChange(chatState, chat, 0);

    const report = chatState.lastTurnReport;
    let reportAffected = false;
    if (report && typeof report === 'object') {
      const reportFloor = Number(report.floorIndex);
      reportAffected = Number.isFinite(reportFloor)
        ? Math.floor(reportFloor) === messageId
        : oldLatestFloor === messageId;
    }
    const branchAffected = !swipe?.hadEntries || swipe?.branchChanged === true;
    if (reportAffected && branchAffected) {
      nonHistoryChanged = syncLastTurnReportFromHistory(chatState, entries, { clearWhenEmpty: true })
        || nonHistoryChanged;
    }

    nonHistoryChanged = reconcileArcFloorSnapshotAfterSwipe(
      chatState, messageId, chat[messageId], branchAffected,
    ) || nonHistoryChanged;

    if (changed || nonHistoryChanged) {
      // P1-7：入口可注入单飞防抖落盘器，把批量删除风暴的 saveMetadata 合并；
      // 独立控制器/旧调用不传时仍保持同步立即保存，兼容既有单测与语义。
      if (typeof onSwipeDeletedPersist === 'function') {
        onSwipeDeletedPersist(host);
      } else {
        saveChatState(host);
      }
    }
    return getLastTurnReport();
  }

  return {
    handleGenerateInterceptor, handleChatCompletionPromptReady, commitReceivedMessage,
    clearLiveCue, sweepPendingTurnAfterGenerationEnd, dryRunPreview,
    runWorkshopTrial, armWorkshopTrial,
    getArmedRoll, setArmedRoll, toggleArmedRoll,
    getArmedEventRoll, clearArmedEventRoll, stageEventRoll, rerollTopbarEventDice, toggleArmedEventRoll,
    setPlayerDiceEnabled, togglePlayerDiceEnabled, setEventDiceEnabled, toggleEventDiceEnabled,
    getArmedDailyCue, clearArmedDailyCue, cancelArmedDaily, cancelArmedRoll, armNextDailyCue, rerollArmedDailyCue,
    getDailyBorrowScope, setDailyBorrowScope, armDailyFromModule,
    undoDailyPreview, getDailyPreviewHistory, clearDailyPreviewHistory,
    getStagedRoll, clearStagedRoll, stageDiceRoll, rerollStagedRoll,
    setDiceVisibility, rerollLastDiceForSwipe, getDiceState,
    toggleDiceAutoEveryTurn, rerollTopbarDice,
    isDailyEnabled, toggleDailyEnabled, rerollDailyCue,
    setDailySelectorMode, setRerollOnSwipe,
    toggleArcPaused, setArcPaused, hydrateArc,
    getForceNextTrigger, setForceNextTrigger, toggleForceNextTrigger,
    getLastTurnReport, stageNextCue, discardStagedCue, toggleSkipNextTurn, rerollForSwipe,
    checkArcTimelineDrift, rollbackArcToLatestFloor, dismissArcDrift,
    reconcileAfterMessageDeleted, reconcileAfterSwipeDeleted, getInFlightTurn,
    resetTurnMemory, resetTransient,
    getTransactionState: () => turn.getTransactionState(),
    clearAllExtensionPrompts: () => clearPromptsForDisabled('disabled'),
    getChatToken: () => turn.computeChatToken(),
    getTurnHistory: () => (turnHistory
      ? { userHash: turnHistory.userHash, triedCardIds: [...turnHistory.triedCardIds], originalRollMeta: turnHistory.originalRollMeta }
      : null),
    getPendingTurn: () => turn.getPendingTurn(),
  };
}
