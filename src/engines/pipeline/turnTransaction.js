/**
 * 显式回合事务机：IDLE → PREPARED → ATTACHED → COMMITTED | ABORTED。
 * 替代散落的 pendingTurn 闭包：
 * - 只“预订”资源，提交时才扣减；中断即无损回滚。
 * - chatToken 指纹隔离跨聊天脏写。
 * - 300ms 兜底回收僵尸事务。
 */
import { PROMPT_TAG } from '../../constants.js';
import { getChatState, saveChatState, saveGlobalSettings, appendHistory, writeFloorSnapshot } from '../../storage.js';
import { createStagedRoll, getDiceSettings, rollEvent1d100, rollOnce, stageSwipeReroll } from '../../diceEngine.js';
import { resolveDomainContext } from '../../singleTurnEngine.js';
import { normalizeNegativeRatio } from '../../dailyDiversification.js';
import { recordDiagnostic } from '../../core/diagnostics.js';
import {
  advancePhaseCursor,
  applyMotifCooldowns,
  decayMotifCooldowns,
  decayPhaseCursors,
  isTerminalPhase,
} from '../../scheduling.js';
import {
  SUB_STATE_LABELS,
  commitArcTurn,
} from '../../storyArcEngine.js';

export const TURN_STATES = Object.freeze({
  IDLE: 'IDLE',
  PREPARED: 'PREPARED',
  ATTACHED: 'ATTACHED',
  COMMITTED: 'COMMITTED',
  ABORTED: 'ABORTED',
});

const TERMINAL_STATES = new Set([TURN_STATES.COMMITTED, TURN_STATES.ABORTED]);

/**
 * 清空本插件在扩展提示词槽里的残留文本。
 * 只动 PROMPT_TAG 自己的键，绝不触碰酒馆内置提示词或其他插件槽位。
 */
export function clearAllExtensionPrompts(host) {
  try {
    const promptType = host?.extension_prompt_types?.IN_CHAT ?? 1;
    host?.setExtensionPrompt?.(PROMPT_TAG, '', promptType, 0, false);
    return true;
  } catch (err) {
    recordDiagnostic({
      scope: 'turnTransaction.clearExtensionPrompts',
      level: 'warn',
      code: 'PROMPT_CLEAR_FAILED',
      message: err?.message || 'setExtensionPrompt clear failed',
      detail: null,
    });
    return false;
  }
}

/**
 * 当前聊天身份指纹：优先 ST 的 chatId，其次角色/群组 + 首条消息指纹。
 * 注意：不含 chat.length，避免生成中新增楼层导致同聊天误判。
 */
/**
 * 「实际注入原文」描述：精确记录本次追加给 LLM 的文本（600 字硬上限保护元数据），
 * 同时保留 220 字尾预览供旧 UI 使用。纯函数，便于单测。
 */
export function buildDeliveryCheck(baseText, fullText, cueText = '') {
  const base = String(baseText ?? '');
  const full = String(fullText ?? '');
  const appended = full.startsWith(base) ? full.slice(base.length) : String(cueText || '');
  const appendedTail = appended.slice(0, 600);
  return {
    attached: true,
    channel: 'user_tail',
    targetRole: 'user',
    position: '最后一条 user 消息尾部',
    appendedTail,
    charCount: appendedTail.length,
    estTokens: Math.ceil(appendedTail.length / 1.5),
    tailPreview: full.slice(-220),
  };
}

export function computeChatToken(host) {
  const ctx = host?.getContext?.() || {};
  const chatId = ctx.chatId;
  if (chatId !== undefined && chatId !== null && chatId !== '') {
    return `chat:${Array.isArray(chatId) ? chatId.join('/') : chatId}`;
  }
  const chat = Array.isArray(host?.chat) ? host.chat : [];
  const first = chat[0];
  const fingerprint = `${first?.name || ''}:${String(first?.mes || '').slice(0, 24)}`;
  return `${ctx.groupId || ''}:${ctx.characterId ?? ''}:${ctx.name2 || ''}:${fingerprint}`;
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

function stripInlineFromContent(content, stripInlineRoll) {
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

const LOCK_DECISION_MAX_BYTES = 3900;
const LOCK_TEXT_ENCODER = typeof TextEncoder === 'function' ? new TextEncoder() : null;
const LOCK_ITEM_DROP_KEYS = new Set(['cueText', 'id', 'lens', 'shuffleUpdate', 'moduleShort', 'trackIcon']);

function lockJsonBytes(value) {
  try {
    const json = JSON.stringify(value);
    if (!json) return 0;
    return LOCK_TEXT_ENCODER ? LOCK_TEXT_ENCODER.encode(json).length : json.length * 3;
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

function clipLockText(value, maxChars) {
  const text = typeof value === 'string' ? value : '';
  if (text.length <= maxChars) return text;
  return [...text].slice(0, maxChars).join('');
}

/**
 * 日常组合包每个条目都带一份 item.cueText / item.text / item.lens 副本；
 * swipe 复投只要 items[].text 和 prompt 用到的迷你字段，
 * 超长 lock 时去掉副本，避免 lastTurnLock 突破扩展元数据 4KB 上限。
 */
function compactSingleDecisionForLock(singleDecision) {
  if (!singleDecision || typeof singleDecision !== 'object') return singleDecision;
  const out = {};
  for (const [key, value] of Object.entries(singleDecision)) {
    if (key === 'items' || key === 'shuffleUpdate') continue;
    out[key] = value;
  }
  if (Array.isArray(singleDecision.items)) {
    out.items = singleDecision.items.map((item) => {
      if (!item || typeof item !== 'object') return item;
      const compact = {};
      for (const [key, value] of Object.entries(item)) {
        if (LOCK_ITEM_DROP_KEYS.has(key)) continue;
        compact[key] = value;
      }
      if (compact.text === undefined && item.cueText !== undefined) compact.text = item.cueText;
      return compact;
    });
  }
  return out;
}

function fitLockDecisionToBudget(lock) {
  if (!lock || lockJsonBytes(lock) <= LOCK_DECISION_MAX_BYTES) return lock;
  let next = { ...lock, singleDecision: compactSingleDecisionForLock(lock.singleDecision) };
  if (lockJsonBytes(next) <= LOCK_DECISION_MAX_BYTES) return next;
  // 外层 cueText 只用于标记“有锁定注入原文”；极端组合包下先截短它，优先保住日常条目语义。
  next = { ...next, cueText: clipLockText(next.cueText, 600) };
  if (lockJsonBytes(next) <= LOCK_DECISION_MAX_BYTES) return next;
  if (next.singleDecision && Array.isArray(next.singleDecision.items)) {
    next = {
      ...next,
      singleDecision: { ...next.singleDecision, cueText: clipLockText(next.singleDecision.cueText, 300) },
    };
    if (lockJsonBytes(next) <= LOCK_DECISION_MAX_BYTES) return next;
  }
  // 极端体量时先继续压缩两份重复总令（外层只做标记，single 顶层仅作历史回退），
  // 仍放不下才逐级缩短条目的提示词正文，保证 4KB 元数据上限。
  next = { ...next, cueText: clipLockText(next.cueText, 30) };
  if (next.singleDecision && Array.isArray(next.singleDecision.items)) {
    next = {
      ...next,
      singleDecision: { ...next.singleDecision, cueText: clipLockText(next.singleDecision.cueText, 30) },
    };
    if (lockJsonBytes(next) <= LOCK_DECISION_MAX_BYTES) return next;
    for (const limit of [220, 140, 80, 40]) {
      next = {
        ...next,
        singleDecision: {
          ...next.singleDecision,
          items: next.singleDecision.items.map((item) => (
            item && typeof item === 'object' && typeof item.text === 'string'
              ? { ...item, text: clipLockText(item.text, limit) }
              : item
          )),
        },
      };
      if (lockJsonBytes(next) <= LOCK_DECISION_MAX_BYTES) return next;
    }
  }
  return next;
}

/**
 * 写入 lastTurnLock 的紧凑决策：只保留 swipe 复投需要的日常/骰子结果。
 * 绝不携带 story arc 的 swipe 回滚计划或整手牌（那是运行时瞬态）。
 */
export function compactLockDecision(decision) {
  if (!decision || typeof decision !== 'object') return null;
  const lock = {
    cueText: decision.cueText || '',
    arcDecision: decision.arcDecision
      ? {
        kind: 'arc',
        actNumber: decision.arcDecision.actNumber,
        beatIndex: decision.arcDecision.beatIndex,
        beatCount: decision.arcDecision.beatCount,
        subState: decision.arcDecision.subState,
      }
      : null,
    singleDecision: decision.singleDecision || null,
    diceDecision: decision.diceDecision || null,
    eventDiceDecision: decision.eventDiceDecision || null,
    eventDieTarget: decision.eventDieTarget || null,
    valveMode: decision.valveMode || 'open',
  };
  return fitLockDecisionToBudget(lock);
}

export function createTurnTransactionManager({
  host,
  getRuntimeData,
  getGlobalSettings = () => ({}),
  onStateUpdated = null,
  onLivePulse = null,
  stripInlineRoll = (text) => ({ cleanText: text }),
}) {
  let current = null;
  let sequence = 0;
  let armedOneShotRoll = null;
  // 客观事件骰：与玩家一次性骰完全平级的内存挂起槽（各自独立挂起 / 核销 / 保活）。
  let armedEventRoll = null;
  // 已挂起的具体日常卡：与 armedOneShotRoll 平级的内存槽，只在落地提交时核销。
  let armedDailyCue = null;
  let armedIdentitySeq = 0;
  let forceNextTrigger = false;
  let endedCleanupTimer = null;

  /**
   * 每次挂起都打一个稳定身份戳：在途回合只核销「它当时真正用掉的那一份」。
   * 没有身份戳时，玩家在演算中重抽的新卡会被旧回合的提交一并清掉（静默吞卡）。
   */
  function nextArmedId(prefix) {
    armedIdentitySeq += 1;
    return `${prefix}_${Date.now().toString(36)}_${armedIdentitySeq}`;
  }

  /** 聊天 id 用于给持久化的挂起骰定归属；取不到时返回空串（保持旧行为）。 */
  function readChatId(host) {
    try {
      return String(host?.chatId || host?.getContext?.()?.chatId || '');
    } catch {
      return '';
    }
  }

  function cancelEndedCleanup() {
    if (endedCleanupTimer) {
      clearTimeout(endedCleanupTimer);
      endedCleanupTimer = null;
    }
  }

  function injectD0(cueText) {
    try {
      const promptType = host?.extension_prompt_types?.IN_CHAT ?? 1;
      host?.setExtensionPrompt?.(PROMPT_TAG, cueText || '', promptType, 0, false);
    } catch (err) {
      recordDiagnostic({
        scope: 'turnTransaction.injectD0',
        level: 'warn',
        code: 'D0_INJECT_FAILED',
        message: err?.message || 'setExtensionPrompt failed',
        detail: null,
      });
    }
  }

  // ---------- 骰子/强制触发的回合级预订状态 ----------
  function getArmedRoll() {
    return armedOneShotRoll;
  }

  function setArmedRoll(spec) {
    armedOneShotRoll = spec
      ? { ...spec, armedId: spec.armedId || nextArmedId('roll') }
      : null;
    if (spec) {
      const chatState = getChatState(host);
      // 挂起手掷与「跳过下轮」严格互斥，避免两个意图互相打架。
      if (chatState.skipNextTurn) chatState.skipNextTurn = false;
      if (chatState.stagedRoll) {
        chatState.stagedRoll = null;
        saveChatState(host);
      }
    }
    onStateUpdated?.();
    return armedOneShotRoll;
  }

  function clearArmedRoll() {
    armedOneShotRoll = null;
  }

  // ---------- 客观事件骰挂起槽（与玩家骰平级） ----------
  function getArmedEventRoll() {
    return armedEventRoll;
  }

  function setArmedEventRoll(spec) {
    armedEventRoll = spec
      ? { ...spec, armedId: spec.armedId || nextArmedId('event') }
      : null;
    if (armedEventRoll) {
      const chatState = getChatState(host);
      if (chatState.skipNextTurn) chatState.skipNextTurn = false;
    }
    onStateUpdated?.();
    return armedEventRoll;
  }

  function clearArmedEventRoll() {
    armedEventRoll = null;
    onStateUpdated?.();
  }

  // ---------- 日常卡挂起槽（生命周期与一次性骰点严格一致） ----------
  function getArmedDailyCue() {
    return armedDailyCue;
  }

  function setArmedDailyCue(payload) {
    armedDailyCue = payload && typeof payload === 'object'
      ? { ...payload, armedId: payload.armedId || nextArmedId('daily'), rolledAt: Number(payload.rolledAt) || Date.now() }
      : null;
    if (armedDailyCue) {
      const chatState = getChatState(host);
      // 与「跳过下轮 / 临时静音」严格互斥。
      if (chatState.skipNextTurn) chatState.skipNextTurn = false;
    }
    onStateUpdated?.();
    return armedDailyCue;
  }

  function clearArmedDailyCue() {
    armedDailyCue = null;
    onStateUpdated?.();
  }

  /**
   * 统一取消入口：清空挂起日常卡，并撤掉由它带出的「下轮必触发」，
   * 避免取消后状态栏又冒出一颗新的待命胶囊（看起来像没取消成功）。
   */
  function cancelArmedDaily() {
    armedDailyCue = null;
    forceNextTrigger = false;
    onStateUpdated?.();
  }

  /** 统一取消入口：清空内存挂起骰与持久化待命骰，并解除本轮去重锁。 */
  function cancelArmedRoll() {
    clearStagedRoll();
  }

  /** 切换聊天时清空所有进程内一次性状态，避免暗骰/强制触发串台到新聊天。 */
  function resetTransient() {
    armedOneShotRoll = null;
    armedEventRoll = null;
    armedDailyCue = null;
    forceNextTrigger = false;
    // 持久化的挂起骰归属某个聊天：切聊时只有确认是别的聊天留下的才清理，绝不误删本聊天的合法挂起。
    const chatState = getChatState(host);
    const chatId = readChatId(host);
    if (chatState?.stagedRoll?.chatId && chatId && chatState.stagedRoll.chatId !== chatId) {
      chatState.stagedRoll = null;
      saveChatState(host);
    }
  }

  function getForceNextTrigger() {
    return forceNextTrigger;
  }

  function setForceNextTrigger(value) {
    forceNextTrigger = Boolean(value);
    onStateUpdated?.();
    return forceNextTrigger;
  }

  function toggleForceNextTrigger() {
    return setForceNextTrigger(!forceNextTrigger);
  }

  // ---------- 事务状态动作 ----------
  function prepare(pipelineResult, context = {}) {
    clearAllExtensionPrompts(host);
    if (current && !TERMINAL_STATES.has(current.state)) abort('superseded');

    const tx = {
      turnId: `turn_${Date.now().toString(36)}_${++sequence}`,
      state: TURN_STATES.PREPARED,
      chatToken: computeChatToken(host),
      userHash: context.userHash || '',
      isGroup: Boolean(context.isGroup),
      isSwipeOrRegen: Boolean(pipelineResult.isSwipeOrRegen),
      injectionMode: context.injectionMode || 'user_tail',
      cueText: pipelineResult.cueText || '',
      stripInlineFromUserTail: Boolean(pipelineResult.stripInlineFromUserTail),
      decision: pipelineResult.decision,
      report: pipelineResult.report,
      dailyActive: pipelineResult.dailyActive,
      // 日常护航态：本轮重型日常让路给故事链，只保留分域减法。
      escort: pipelineResult.escort === true,
      valveMode: pipelineResult.valveMode || pipelineResult.decision?.valveMode || 'open',
      turnHistory: context.turnHistory || null,
      reserved: { ...(pipelineResult.reservePlan || {}) },
      inert: pipelineResult.inert === true,
      endedCleanupTimer: null,
      createdAt: Date.now(),
    };
    Object.defineProperties(tx, {
      attached: { get: () => tx.state === TURN_STATES.ATTACHED, enumerable: false },
      consumedStagedRollId: { get: () => tx.reserved.stagedRollId || null, enumerable: false },
    });
    current = tx;

    if (tx.injectionMode === 'd0_system' && tx.cueText) {
      injectD0(tx.cueText);
      tx.state = TURN_STATES.ATTACHED;
    }
    onLivePulse?.();
    onStateUpdated?.();
    return tx;
  }

  function attachToPromptReady(eventData) {
    const tx = current;
    if (!eventData || eventData.dryRun === true || !tx) return { attached: false, reason: 'no_transaction' };
    if (tx.state !== TURN_STATES.PREPARED) return { attached: false, reason: 'not_prepared' };
    if (tx.injectionMode !== 'user_tail') return { attached: false, reason: 'not_user_tail' };
    if (!tx.cueText) return { attached: false, reason: 'empty_cue' };
    if (computeChatToken(host) !== tx.chatToken) {
      abort('chat_token_mismatch');
      return { attached: false, reason: 'chat_token_mismatch' };
    }

    const chat = eventData.chat;
    if (!Array.isArray(chat) || chat.length === 0) return { attached: false, reason: 'empty_prompt_chat' };

    let targetIdx = -1;
    let fallbackUserIdx = -1;
    for (let i = chat.length - 1; i >= 0; i--) {
      const m = chat[i];
      if (m && m.role === 'user') {
        if (fallbackUserIdx === -1) fallbackUserIdx = i;
        if (extractTextFromMessageContent(m.content).trim().length > 0) {
          targetIdx = i;
          break;
        }
      }
    }
    if (targetIdx === -1) targetIdx = fallbackUserIdx;
    if (targetIdx === -1) return { attached: false, reason: 'no_user_message' };

    const origMsg = chat[targetIdx];
    const baseContent = tx.stripInlineFromUserTail
      ? stripInlineFromContent(origMsg.content, stripInlineRoll)
      : origMsg.content;
    const nextContent = appendTailToMessageContent(baseContent, tx.cueText);
    chat[targetIdx] = { ...origMsg, content: nextContent };
    tx.state = TURN_STATES.ATTACHED;

    const baseText = extractTextFromMessageContent(baseContent);
    const fullText = extractTextFromMessageContent(nextContent);
    tx.report.deliveryCheck = buildDeliveryCheck(baseText, fullText, tx.cueText);
    // 只更新在途事务的 report；主视图必须等 commit 落地后才允许看到本轮结果。
    onStateUpdated?.();
    return { attached: true, targetIdx };
  }

  function abort(reason = 'aborted') {
    cancelEndedCleanup();
    injectD0('');
    const tx = current;
    if (!tx) return { aborted: false, reason };
    tx.state = TURN_STATES.ABORTED;
    current = null;
    return { aborted: true, reason, turnId: tx.turnId };
  }

  function markGenerationEnded() {
    const tx = current;
    if (!tx || TERMINAL_STATES.has(tx.state)) return;
    cancelEndedCleanup();
    endedCleanupTimer = setTimeout(() => {
      endedCleanupTimer = null;
      if (current !== tx) return;
      recordDiagnostic({
        scope: 'turnTransaction',
        level: 'warn',
        code: 'ZOMBIE_TURN',
        message: 'Generation ended without commit; residual transaction aborted.',
        detail: { turnId: tx.turnId, state: tx.state, chatToken: tx.chatToken },
      });
      abort('generation_ended_without_commit');
      onStateUpdated?.();
    }, 300);
  }

  function getTransactionState() {
    return {
      state: current?.state || TURN_STATES.IDLE,
      turnId: current?.turnId || null,
      chatToken: current?.chatToken || computeChatToken(host),
      attached: current?.state === TURN_STATES.ATTACHED,
    };
  }

  function getPendingTurn() {
    return current;
  }

  /**
   * v5.1 调度状态推进（只在 commit 成功路径调用，prepare / 取消绝不污染）：
   * - 阶段游标：未触发轨自然衰减，命中轨按阶段推进，终局归零；
   * - 母题冷却：先衰减再给本轮命中的母题挂满冷却；
   * - 氛围与张力：记录上一落地回合的氛围，L3 / 终局后进入降温，连续平淡累积熵增压力。
   */
  function updateSchedulingState(chatState, st, { dailyActive = true } = {}) {
    // 日常引擎未参与本轮（纯故事链 / Swipe 重录）时整段不动，避免同一楼层被重复计数。
    if (!dailyActive) return;
    const triggered = Boolean(st?.triggered);
    const moduleId = triggered ? st.moduleId : null;
    const phase = triggered ? st.phase || null : null;
    const level = triggered ? st.level : null;
    const motifs = triggered && Array.isArray(st.motifs) ? st.motifs : [];

    chatState.phaseCursors = advancePhaseCursor(
      decayPhaseCursors(chatState.phaseCursors, moduleId),
      { moduleId, phase },
    );
    chatState.motifCooldowns = applyMotifCooldowns(decayMotifCooldowns(chatState.motifCooldowns), motifs);

    if (triggered && st.mood) chatState.lastMood = st.mood;
    if (triggered && (level === 'L2' || level === 'L3')) chatState.consecutiveFlatTurns = 0;
    else chatState.consecutiveFlatTurns = Math.min(99, (Number(chatState.consecutiveFlatTurns) || 0) + 1);

    const prevCooldown = Number(chatState.postHighCooldown) || 0;
    chatState.postHighCooldown = level === 'L3' || isTerminalPhase(moduleId, phase)
      ? Math.max(prevCooldown, 2)
      : Math.max(0, prevCooldown - 1);
  }

  function applyShuffleUpdate(chatState, update) {
    if (!update || typeof update !== 'object' || !update.moduleId) return;
    if (!chatState.shuffleBags || typeof chatState.shuffleBags !== 'object') chatState.shuffleBags = {};
    if (update.reset) chatState.shuffleBags[update.moduleId] = [];
    if (!Array.isArray(chatState.shuffleBags[update.moduleId])) chatState.shuffleBags[update.moduleId] = [];
    if (update.cardId && !chatState.shuffleBags[update.moduleId].includes(update.cardId)) {
      chatState.shuffleBags[update.moduleId].push(update.cardId);
    }
  }

  function applyForeshadowEffects(chatState, item) {
    if (!item || typeof item !== 'object') return;
    if (item.foreshadowConsumedId && chatState.activeForeshadowing?.id === item.foreshadowConsumedId) {
      chatState.activeForeshadowing = null;
    }
    if (item.foreshadowPlanted) {
      chatState.activeForeshadowing = {
        id: item.foreshadowPlanted.id,
        turnsLeft: Math.max(0, Number(item.foreshadowPlanted.turnsLeft) || 0),
        plantedTurn: Math.max(0, Number(item.foreshadowPlanted.plantedTurn) || 0),
      };
    }
  }

  /**
   * 纯甜模式（dailyNegativeRatio=0）：静默失效所有在途负面伏笔。
   * 旧档 activeForeshadowing 不保存极性，按运行库里的种子定义判定；查不到时不误删。
   */
  async function purgePureSweetNegativeForeshadow(chatState, globalSettings) {
    if (!chatState?.activeForeshadowing) return;
    if (normalizeNegativeRatio(globalSettings?.dailyNegativeRatio) > 0) return;
    try {
      const runtimeData = await getRuntimeData();
      const seed = (runtimeData?.singleTurnPool?.delayedSeeds || [])
        .find((entry) => entry?.id === chatState.activeForeshadowing?.id);
      if (seed?.polarity === 'negative') chatState.activeForeshadowing = null;
    } catch (err) {
      recordDiagnostic({
        scope: 'turnTransaction.pureSweetForeshadow',
        level: 'warn',
        code: 'PURE_SWEET_FORESHADOW_LOOKUP_FAILED',
        message: err?.message || 'failed to inspect delayed seed polarity',
        detail: null,
      });
    }
  }

  // ---------- 提交 ----------
  async function commit(msgIndex, msgObj = null) {
    const chat = host?.chat || [];
    let resolvedIndex = typeof msgIndex === 'number' && Number.isFinite(msgIndex)
      ? msgIndex
      : Number.isFinite(Number(msgIndex)) ? Number(msgIndex) : -1;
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
    const tx = current;
    if (!tx || TERMINAL_STATES.has(tx.state)) return { committed: false, msgIndex: resolvedIndex };

    cancelEndedCleanup();

    const currentToken = computeChatToken(host);
    if (currentToken !== tx.chatToken) {
      recordDiagnostic({
        scope: 'turnTransaction.commit',
        level: 'warn',
        code: 'CHAT_TOKEN_MISMATCH',
        message: 'Late commit from another chat was rejected.',
        detail: { turnId: tx.turnId, expected: tx.chatToken, actual: currentToken, msgIndex: resolvedIndex },
      });
      abort('chat_token_mismatch');
      return { committed: false, reason: 'chat_token_mismatch', msgIndex: resolvedIndex };
    }

    tx.state = TURN_STATES.COMMITTED;
    current = null;

    const globalSettings = getGlobalSettings();
    const chatState = getChatState(host);
    const { decision, report } = tx;

    // 双闸门短路轮：只记录「本轮空注入」报告，不更新锁定、不消费任何挂起与调度状态。
    if (tx.inert) {
      if (report) chatState.lastTurnReport = report;
      saveChatState(host);
      onStateUpdated?.();
      return { committed: true, msgIndex: resolvedIndex, report, decision, inert: true };
    }

    if (report) chatState.lastTurnReport = report;
    if (tx.isGroup && tx.userHash) chatState.lastGroupUserHash = tx.userHash;
    if (tx.userHash) chatState.lastTurnLock = { userHash: tx.userHash, decision: compactLockDecision(decision) };
    if (tx.turnHistory && tx.turnHistory.userHash === tx.userHash) {
      const cardId = decision?.singleDecision?.cardId;
      if (cardId) tx.turnHistory.triedCardIds.add(cardId);
    }

    // 统一消费预订资源（只有真正用到的才扣减；按身份核销，绝不吞掉演算中重抽的新挂起）。
    if (tx.reserved.hadArmedRoll
      && (!armedOneShotRoll || !tx.reserved.armedRollId || armedOneShotRoll.armedId === tx.reserved.armedRollId)) {
      armedOneShotRoll = null;
    }
    if (tx.reserved.hadArmedEventRoll
      && (!armedEventRoll || !tx.reserved.armedEventId || armedEventRoll.armedId === tx.reserved.armedEventId)) {
      armedEventRoll = null;
    }
    if (tx.reserved.hadArmedDailyCue
      && (!armedDailyCue || !tx.reserved.armedDailyId || armedDailyCue.armedId === tx.reserved.armedDailyId)) {
      armedDailyCue = null;
    }
    if (tx.reserved.stagedRollId && chatState.stagedRoll?.id === tx.reserved.stagedRollId) {
      chatState.stagedRoll = null;
    }
    if (tx.reserved.stagedCueId && chatState.stagedCue?.id === tx.reserved.stagedCueId) {
      chatState.stagedCue = null;
    } else if (tx.reserved.usedStagedCue) {
      chatState.stagedCue = null;
    }
    if (tx.reserved.usedForce) forceNextTrigger = false;
    if (tx.reserved.usedSkipNextTurn) chatState.skipNextTurn = false;

    if (chatState.snoozeTurns > 0) chatState.snoozeTurns = Math.max(0, chatState.snoozeTurns - 1);

    await purgePureSweetNegativeForeshadow(chatState, globalSettings);

    // 分支演化伏笔：只在真正落地且非 Swipe/Regen / 非护航时递减（同一楼层重录绝不重复扣减）。
    // 护航 1/6 期间伏笔轨被暂停：已有倒计时原地停留；已到期（<=0）顺延 1 轮，状态/域绝不丢失。
    if (
      !tx.isSwipeOrRegen
      && tx.dailyActive !== false
      && globalSettings.dailySubModules?.foreshadowing !== false
      && chatState.activeForeshadowing
    ) {
      const currentTurnsLeft = Number(chatState.activeForeshadowing.turnsLeft) || 0;
      const nextTurnsLeft = tx.valveMode === 'escort'
        ? (currentTurnsLeft <= 0 ? 1 : currentTurnsLeft)
        : Math.max(0, currentTurnsLeft - 1);
      chatState.activeForeshadowing = {
        ...chatState.activeForeshadowing,
        turnsLeft: nextTurnsLeft,
      };
    }

    const st = decision?.singleDecision;
    if (tx.dailyActive !== false && (!tx.isSwipeOrRegen || tx.reserved.usedStagedCue)) {
      if (st?.triggered) {
        chatState.emptyStreak = 0;
        // 多轨组合包：逐条落地洗牌袋与伏笔消费 / 埋设，不以领衔项吞掉其它轨。
        const items = Array.isArray(st.items) && st.items.length > 0 ? st.items : [st];
        for (const item of items) {
          applyShuffleUpdate(chatState, item?.shuffleUpdate);
          applyForeshadowEffects(chatState, item);
        }
        // 兼容旧单轨对象：顶层字段也结算一次（幂等）。
        applyShuffleUpdate(chatState, st.shuffleUpdate);
        applyForeshadowEffects(chatState, st);
        // 纯甜清理必须晚于本轮 applyForeshadowEffects：ratio=0 时既清在途负面，
        // 也清掉本轮无条件埋下的任何旧/越锁负面伏笔，确保纯甜局不存活负面种子。
        await purgePureSweetNegativeForeshadow(chatState, globalSettings);
        // 第 7 板块「叙事镜头」：只记真正落地的维度，最近 4 轮去重，Swipe 不推进。
        const vectorIds = items
          .filter((item) => item?.track === 'vectors' && item.id)
          .map((item) => item.id);
        if (st.kind === 'vector' && st.cardId) vectorIds.push(st.cardId);
        if (vectorIds.length > 0) {
          const merged = [...vectorIds, ...(Array.isArray(chatState.recentDailyVectorIds) ? chatState.recentDailyVectorIds : [])];
          chatState.recentDailyVectorIds = [...new Set(merged)].slice(0, 4);
        }
        if (globalSettings.cooldownOnHighLevel && (st.level === 'L2' || st.level === 'L3')) chatState.cooldownTurns = 1;
      } else {
        if (chatState.cooldownTurns > 0) chatState.cooldownTurns = Math.max(0, chatState.cooldownTurns - 1);
        else if (!tx.reserved.usedSkipNextTurn) chatState.emptyStreak = (chatState.emptyStreak || 0) + 1;
      }
    }

    // ---- v5.1 调度状态：只有真正落地才推进，prepare / 取消绝不污染游标 ----
    // Swipe / Regenerate 是同一楼层的重录：无论 swipePolicy 是 lock / reroll / free，
    // 都绝不二次推进 phaseCursors、不重复扣 motifCooldowns、不累加 consecutiveFlatTurns。
    updateSchedulingState(chatState, st, {
      dailyActive: tx.dailyActive !== false && !tx.isSwipeOrRegen,
    });

    const arcInfo = decision?.arcDecision || null;
    const arcSnapshotStep = arcInfo
      ? `第${arcInfo.actNumber}幕·第${arcInfo.beatIndex + 1}/${arcInfo.beatCount}节·${SUB_STATE_LABELS[arcInfo.subState] || arcInfo.subState}`
      : '';
    // ---- 故事链：本地确定性提交（普通发送 / 命中本层的 Swipe 计划） ----
    // 无后台 / 无 AI；prepare 已给出只读回滚计划，这里才原子落盘。
    if (decision?.arcCommitEnabled && chatState.activeArc && !chatState.activeArc.paused) {
      const useSwipe = Boolean(decision.arcSwipePlan?.matched);
      const snapshotMes = Number(chatState.activeArc.lastFloorSnapshot?.mesId);
      const targetMatches = !useSwipe || (Number.isFinite(snapshotMes) && snapshotMes === resolvedIndex);
      if (targetMatches) {
        try {
          const runtimeData = await getRuntimeData();
          const domainContext = resolveDomainContext(globalSettings, chatState, runtimeData);
          commitArcTurn(chatState.activeArc, {
            mesId: resolvedIndex,
            rolledHand: decision.arcRolledHand || null,
            swipePlan: useSwipe ? decision.arcSwipePlan : null,
            lexicon: runtimeData?.storyLexicon || null,
            dailyIsPureSolo: domainContext.isPureSolo === true,
          });
        } catch (err) {
          recordDiagnostic({
            scope: 'turnTransaction.commitArcTurn',
            level: 'warn',
            code: 'ARC_COMMIT_FAILED',
            message: err?.message || 'arc commit failed',
            detail: { msgIndex: resolvedIndex, swipe: useSwipe },
          });
        }
      }
    }

    if (decision?.cueText) {
      const snapshotPayload = {
        mode: decision.arcDecision ? 'arc' : st?.triggered ? st.kind : 'dice',
        cardId: st?.cardId || '',
        deck: st?.moduleId || '',
        title: arcInfo
          ? `第${arcInfo.actNumber}幕·第${arcInfo.beatIndex + 1}/${arcInfo.beatCount}节·${SUB_STATE_LABELS[arcInfo.subState] || arcInfo.subState}`
          : st?.title
            || (decision.diceDecision ? `命运 ${decision.diceDecision.roll}` : '')
            || (decision.eventDiceDecision ? `局势 ${decision.eventDiceDecision.roll}` : ''),
        focus: st?.focus || '',
        roll: decision.diceDecision?.roll ?? null,
        tier: decision.diceDecision?.tierLabel || '',
        tierShort: decision.diceDecision?.tierShort || '',
        diceVisibility: decision.diceDecision?.visibility || '',
        anomaly: decision.diceDecision?.anomalyText || decision.diceDecision?.anomaly || '',
        dice: diceSnapshotDetail(decision.diceDecision),
        eventRoll: decision.eventDiceDecision?.roll ?? null,
        eventTier: decision.eventDiceDecision?.tierLabel || '',
        eventTierShort: decision.eventDiceDecision?.tierShort || '',
        eventDiceVisibility: decision.eventDiceDecision?.visibility || '',
        eventAnomaly: decision.eventDiceDecision?.anomalyText || decision.eventDiceDecision?.anomaly || '',
        eventDice: diceSnapshotDetail(decision.eventDiceDecision),
        // 多模块齐交火的身份戳：只存轨名，不占 200 字节摘要预算。
        dailyTracks: Array.isArray(st?.items) ? st.items.map((item) => item.track) : [],
        arcStep: arcSnapshotStep,
        brief: arcInfo
          ? (arcInfo.beatFocusNote || arcInfo.structuralTask || arcInfo.arcGravity || '主线推进').slice(0, 80)
          : st?.cueText || decision.diceDecision?.tierCue || decision.eventDiceDecision?.tierCue || '',
      };
      const compact = writeFloorSnapshot(msg, snapshotPayload);
      appendHistory(chatState, {
        ts: Date.now(),
        msgIndex: resolvedIndex,
        status: 'injected',
        charCount: report?.charCount || decision.cueText.length,
        rawCue: decision.cueText,
        deliveryCheck: report?.deliveryCheck || null,
        ...compact,
        // 错频/伏笔的轻量身份戳：供下一轮防连抽冷却，不占楼层快照预算。
        ...(st?.contrast?.id ? { contrastId: st.contrast.id } : {}),
        ...(st?.foreshadow?.id ? { seedId: st.foreshadow.id } : {}),
      });
    } else {
      appendHistory(chatState, {
        ts: Date.now(),
        msgIndex: resolvedIndex,
        status: report?.status || 'skipped_prob',
        title: report?.reasonText || '未触发',
        charCount: 0,
        rawCue: '',
      });
    }

    // 不在回合结束时预抽下一轮：下一轮的随机/决策只在拦截器真正进入时发生。
    saveChatState(host);
    onStateUpdated?.();
    return { committed: true, msgIndex: resolvedIndex, report, decision };
  }

  const getStagedRoll = () => getChatState(host)?.stagedRoll || null;
  const getEffectiveArmedRoll = () => getStagedRoll() || armedOneShotRoll;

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
    // 主动手掷优先于「跳过下轮」，两者绝不允许同时挂起。
    if (chatState.skipNextTurn) chatState.skipNextTurn = false;
    const base = chatState.stagedRoll || armedOneShotRoll || {};
    const merged = {
      mode: spec.mode || base.mode || 'normal',
      modifier: Number(spec.modifier ?? base.modifier ?? 0) || 0,
      intent: String(spec.intent ?? base.intent ?? '').trim(),
      scaleId: spec.scaleId || base.scaleId || null,
    };

    if (settings.visibilityMode === 'stealth') {
      // 暗骰只武装一次性内存骰（armedOneShotRoll），绝不写入 chatState.stagedRoll，
      // 也绝不把点数暴露到任何 UI；返回规范占位对象让调用方知道「已成功武装」。
      chatState.stagedRoll = null;
      setArmedRoll({ ...merged, visibility: 'stealth', manualStaged: spec.manualStaged === true });
      chatState.lastTurnLock = null;
      saveChatState(host);
      onStateUpdated?.();
      return {
        visibility: 'stealth',
        mode: merged.mode,
        modifier: merged.modifier,
        intent: merged.intent,
        scaleId: merged.scaleId,
        roll: null,
      };
    }

    const runtimeData = await getRuntimeData();
    let result = rollOnce(merged, chatState, runtimeData, globalSettings);
    // 手掷 / 重掷必须换新点数：连续点同一颗按钮时绝不允许原地复读上一次结果。
    const excludeRoll = Number.isFinite(Number(spec.excludeRoll)) ? Number(spec.excludeRoll) : null;
    if (excludeRoll != null) {
      for (let attempt = 0; attempt < 40 && Number(result?.roll) === excludeRoll; attempt += 1) {
        result = rollOnce(merged, chatState, runtimeData, globalSettings);
      }
    }
    const staged = createStagedRoll(result, {
      visibility: 'visible',
      manualStaged: spec.manualStaged === true,
      chatId: readChatId(host),
    });
    chatState.stagedRoll = staged;
    chatState.lastTurnLock = null;
    armedOneShotRoll = null;
    saveChatState(host);
    onStateUpdated?.();
    return staged;
  }

  const rerollStagedRoll = (spec = {}) => stageDiceRoll(spec);

  async function setDiceVisibility(mode) {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    globalSettings.dice = globalSettings.dice || {};
    globalSettings.dice.visibilityMode = mode === 'stealth' ? 'stealth' : 'visible';
    saveGlobalSettings(host);
    if (globalSettings.dice.visibilityMode === 'stealth') {
      if (chatState.stagedRoll) {
        setArmedRoll({
          mode: chatState.stagedRoll.mode,
          modifier: chatState.stagedRoll.modifier,
          intent: chatState.stagedRoll.intent,
          scaleId: chatState.stagedRoll.scaleId,
          visibility: 'stealth',
        });
        chatState.stagedRoll = null;
        saveChatState(host);
      }
      onStateUpdated?.();
      return null;
    }
    // 切换明暗只改展示偏好：绝不在 UI 操作时提前掷出下一轮点数。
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
      effective: getEffectiveArmedRoll(),
      eventArmed: armedEventRoll,
      eventEffective: armedEventRoll,
    };
  }

  async function toggleArmedRoll() {
    if (getEffectiveArmedRoll()) {
      clearStagedRoll();
      return null;
    }
    return stageDiceRoll({ mode: 'normal', modifier: 0, intent: '' });
  }

  async function toggleDiceAutoEveryTurn() {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    const next = !(chatState.diceAutoEveryTurn === true);
    chatState.diceAutoEveryTurn = next;
    clearAllExtensionPrompts(host);
    if (!next) {
      chatState.stagedRoll = null;
      armedOneShotRoll = null;
      armedEventRoll = null;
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
    // 开启自动掷骰只改变「发送时掷点」的策略，不在开关当下预抽下一轮。
    chatState.lastTurnLock = null;
    saveChatState(host);
    onStateUpdated?.();
    return { enabled: true, staged: chatState.stagedRoll || null, visibility };
  }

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
      excludeRoll: base.roll ?? null,
    });
    chatState.lastTurnLock = null;
    saveChatState(host);
    onStateUpdated?.();
    return staged || getEffectiveArmedRoll();
  }

  /** 手掷客观事件骰：与玩家骰完全平级，独立挂起 / 重掷 / 取消。 */
  async function stageEventRoll(spec = {}) {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    const settings = getDiceSettings(globalSettings);
    const base = armedEventRoll || {};
    const merged = {
      mode: spec.mode || base.mode || 'normal',
      modifier: Number(spec.modifier ?? base.modifier ?? 0) || 0,
      intent: String(spec.intent ?? base.intent ?? '').trim(),
    };
    if (settings.visibilityMode === 'stealth') {
      setArmedEventRoll({ ...merged, track: 'event', visibility: 'stealth', manualStaged: spec.manualStaged === true });
      return { ...merged, track: 'event', visibility: 'stealth', roll: null };
    }
    const runtimeData = await getRuntimeData();
    let result = rollEvent1d100(merged, chatState, runtimeData, globalSettings);
    const excludeRoll = Number.isFinite(Number(spec.excludeRoll)) ? Number(spec.excludeRoll) : null;
    if (excludeRoll != null) {
      for (let attempt = 0; attempt < 40 && Number(result?.roll) === excludeRoll; attempt += 1) {
        result = rollEvent1d100(merged, chatState, runtimeData, globalSettings);
      }
    }
    const staged = createStagedRoll(result, {
      visibility: 'visible',
      manualStaged: spec.manualStaged === true,
      chatId: readChatId(host),
    });
    return setArmedEventRoll(staged);
  }

  async function rerollTopbarEventDice() {
    const base = armedEventRoll || {};
    return stageEventRoll({
      mode: base.mode || 'normal',
      modifier: Number(base.modifier || 0),
      intent: base.intent || '',
      manualStaged: true,
      excludeRoll: base.roll ?? null,
    });
  }

  async function toggleArmedEventRoll() {
    if (armedEventRoll) {
      clearArmedEventRoll();
      return null;
    }
    return stageEventRoll({ mode: 'normal', modifier: 0, intent: '' });
  }


  return {
    prepare,
    attachToPromptReady,
    commit,
    abort,
    markGenerationEnded,
    getPendingTurn,
    getTransactionState,
    getArmedRoll,
    setArmedRoll,
    clearArmedRoll,
    getArmedEventRoll,
    setArmedEventRoll,
    clearArmedEventRoll,
    getArmedDailyCue,
    setArmedDailyCue,
    clearArmedDailyCue,
    cancelArmedDaily,
    cancelArmedRoll,
    resetTransient,
    getForceNextTrigger,
    setForceNextTrigger,
    toggleForceNextTrigger,
    computeChatToken: () => computeChatToken(host),
    getStagedRoll,
    getEffectiveArmedRoll,
    clearStagedRoll,
    stageDiceRoll,
    setDiceVisibility,
    rerollLastDiceForSwipe,
    getDiceState,
    toggleArmedRoll,
    toggleDiceAutoEveryTurn,
    rerollTopbarDice,
    stageEventRoll,
    rerollTopbarEventDice,
    toggleArmedEventRoll,
    clearAllExtensionPrompts: () => clearAllExtensionPrompts(host),
  };
}
