/**
 * 故事链 v2.0 状态机与回合提交层。
 *
 * - 仅此处修改 activeArc 的节拍指针 / 手牌核销 / 单层快照；
 * - prepare 阶段只读，Swipe 回滚计划是纯函数，真正落盘在 commit；
 * - 无后台任务、无 AI、无并发 revision 锁、无自动续幕。
 */
import {
  ARC_CARD_SUB_STATES,
  ARC_ENDINGS,
  ARC_MANUAL_OVERRIDES,
  ARC_REMIND_INTERVAL_DEFAULT,
  normalizeArcRemindInterval,
  STORY_DOMAIN_IDS,
} from '../../core/schema.js';
import {
  ensurePendingHand,
  hydrateHandFromSnapshot,
  hydrateArcState,
  isCardSubState,
  nextRemindTurnForNewBeat,
  rerollPendingHand,
  resolveArcSubState,
  STORY_RECENT_VECTOR_MAX,
  STORY_USED_WORD_MAX,
  STORY_VECTOR_CYCLE_MAX,
  SUB_STATE_LABELS,
} from './arcWeave.js';
import { isAnyToneId } from '../../constants.js';

const asArray = (value) => (Array.isArray(value) ? value : []);
const asText = (value, max = 220) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const clampInt = (value, min, max, fallback = 0) => {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};

function deepClone(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

/** 唯一合法的 activeArc 变更入口（保留给 UI 的原地编辑）。 */
export function mutateArc(arc, mutator) {
  if (!arc || typeof arc !== 'object' || typeof mutator !== 'function') return arc;
  mutator(arc);
  return arc;
}

export function setArcPaused(activeArc, paused) {
  if (!activeArc || typeof activeArc !== 'object') return false;
  activeArc.paused = paused === true;
  return activeArc.paused;
}

export function toggleArcPaused(activeArc) {
  return setArcPaused(activeArc, activeArc?.paused !== true);
}

export function cancelActiveArc(chatState) {
  if (!chatState || typeof chatState !== 'object') return false;
  const had = Boolean(chatState.activeArc);
  chatState.activeArc = null;
  return had;
}

function compactCard(card) {
  if (!card) return null;
  return {
    id: card.id,
    ...(card.moduleId ? { moduleId: card.moduleId } : {}),
    ...(card.moduleName ? { moduleName: card.moduleName } : {}),
    ...(card.phase ? { phase: card.phase } : {}),
    ...(card.text ? { text: card.text } : {}),
    ...(card.manual === true ? { manual: true } : {}),
  };
}

function compactHandForSnapshot(hand) {
  if (!hand || typeof hand !== 'object') return null;
  return {
    handId: hand.handId || '',
    subState: hand.subState,
    primaryCard: compactCard(hand.primaryCard),
    secondaryCard: compactCard(hand.secondaryCard),
    vectorCard: hand.vectorCard ? {
      id: hand.vectorCard.id,
      ...(hand.vectorCard.dimId ? { dimId: hand.vectorCard.dimId } : {}),
      ...(hand.vectorCard.dimName ? { dimName: hand.vectorCard.dimName } : {}),
      ...(hand.vectorCard.text ? { text: hand.vectorCard.text } : {}),
    } : null,
    twistAction: hand.twistAction ? { ...hand.twistAction } : null,
    locked: hand.locked === true,
    manualOverride: hand.manualOverride === true,
  };
}

function buildSnapshot(activeArc, mesId, hand) {
  const stage = clampInt(activeArc.stageIndex, 0, Math.max(0, (activeArc.beats?.length || 1) - 1), 0);
  const beat = activeArc.beats?.[stage] || {};
  const numericMesId = Number(mesId);
  return {
    mesId: Number.isFinite(numericMesId) ? Math.max(0, Math.floor(numericMesId)) : null,
    preStageIndex: stage,
    preTurnsInBeat: Math.max(0, Math.floor(Number(activeArc.turnsInBeat) || 0)),
    preNextRemindTurn: activeArc.nextRemindTurn == null
      ? null
      : Math.max(0, Math.floor(Number(activeArc.nextRemindTurn) || 0)),
    preSubState: resolveArcSubState(activeArc),
    prePivotArmed: activeArc.pivotArmed === true,
    preManualRestOverride: ARC_MANUAL_OVERRIDES.includes(activeArc.manualRestOverride)
      ? activeArc.manualRestOverride
      : null,
    preTwistSeeded: activeArc.twist?.seeded === true,
    preTwistTriggered: activeArc.twist?.triggered === true,
    preStarvation: { ...(activeArc.starvation || {}) },
    preRecentVectorIds: [...asArray(activeArc.recentVectorIds)].slice(0, STORY_RECENT_VECTOR_MAX),
    preBeatFocusNote: asText(beat.beatFocusNote, 120),
    preTotalTurnsSpent: Math.max(0, Math.floor(Number(activeArc.totalTurnsSpent) || 0)),
    preUsedWordIds: [...asArray(activeArc.usedWordIds)].slice(-STORY_USED_WORD_MAX),
    preUsedVectorCycle: [...asArray(activeArc.usedVectorCycle)].slice(0, STORY_VECTOR_CYCLE_MAX),
    rolledHand: compactHandForSnapshot(hand),
  };
}

function addRecent(list, id, max) {
  const next = (Array.isArray(list) ? list : []).filter((item) => item !== id);
  next.push(id);
  while (next.length > max) next.shift();
  return next;
}

function addUsedWord(activeArc, id) {
  if (!id) return;
  const next = asArray(activeArc.usedWordIds).filter((item) => item !== id);
  next.push(id);
  while (next.length > STORY_USED_WORD_MAX) next.shift();
  activeArc.usedWordIds = next;
}

function addVectorUse(activeArc, dimId) {
  if (!dimId) return;
  activeArc.recentVectorIds = addRecent(activeArc.recentVectorIds, dimId, STORY_RECENT_VECTOR_MAX);
  let cycle = addRecent(activeArc.usedVectorCycle, dimId, STORY_VECTOR_CYCLE_MAX);
  if (cycle.length >= STORY_VECTOR_CYCLE_MAX) cycle = [];
  activeArc.usedVectorCycle = cycle;
}

function consumeHand(activeArc, hand) {
  if (!hand) return;
  const cards = [hand.primaryCard, hand.secondaryCard].filter(Boolean);
  const usedModules = new Set();
  for (const card of cards) {
    addUsedWord(activeArc, card.id);
    if (card.moduleId) usedModules.add(card.moduleId);
  }
  if (hand.vectorCard) {
    addUsedWord(activeArc, hand.vectorCard.id);
    const dimId = hand.vectorCard.dimId || String(hand.vectorCard.id || '').slice(0, 3);
    addVectorUse(activeArc, dimId);
  }
  const starve = {};
  for (const theme of asArray(activeArc.selectedThemes)) {
    if (!theme?.id) continue;
    starve[theme.id] = usedModules.has(theme.id)
      ? 0
      : Math.max(0, Math.floor(Number(activeArc.starvation?.[theme.id]) || 0)) + 1;
  }
  activeArc.starvation = starve;
  if (hand.twistAction && activeArc.twist) {
    if (hand.twistAction.mode === 'seed') activeArc.twist.seeded = true;
    if (hand.twistAction.mode === 'reveal') activeArc.twist.triggered = true;
  }
}

function applyAdvance(activeArc, preState) {
  const last = Math.max(0, (activeArc.beats?.length || 1) - 1);
  if (preState === 'pivot' && activeArc.stageIndex < last) {
    activeArc.stageIndex += 1;
    activeArc.turnsInBeat = 0;
    activeArc.nextRemindTurn = nextRemindTurnForNewBeat(activeArc);
    activeArc.pivotArmed = false;
  } else {
    activeArc.turnsInBeat = Math.max(0, Math.floor(Number(activeArc.turnsInBeat) || 0)) + 1;
  }
  activeArc.totalTurnsSpent = Math.max(0, Math.floor(Number(activeArc.totalTurnsSpent) || 0)) + 1;
  activeArc.manualRestOverride = null;
  activeArc.pendingHand = null;
}

function restoreStarvation(preStarvation, themes) {
  const out = {};
  for (const theme of asArray(themes)) {
    if (!theme?.id) continue;
    out[theme.id] = Math.max(0, Math.floor(Number(preStarvation?.[theme.id]) || 0));
  }
  return out;
}

function rollbackActiveArc(activeArc, snapshot) {
  const working = deepClone(activeArc);
  const lastStage = Math.max(0, (working.beats?.length || 1) - 1);
  const currentStage = clampInt(activeArc.stageIndex, 0, lastStage, 0);
  const preStage = clampInt(snapshot.preStageIndex, 0, lastStage, 0);
  working.stageIndex = preStage;
  working.turnsInBeat = Math.max(0, Math.floor(Number(snapshot.preTurnsInBeat) || 0));
  // 玩家刚在本楼点过「⏳ X 轮后再说」时，同一节回滚保留更大的 nextRemindTurn；
  // 跨节回滚（例如从下一节回滚回落子节）则恢复提交前快照。
  const preNextRaw = snapshot.preNextRemindTurn;
  const preNext = preNextRaw === null || preNextRaw === undefined || preNextRaw === ''
    ? null
    : Number(preNextRaw);
  const currentNextRaw = activeArc.nextRemindTurn;
  const currentNext = currentNextRaw === null || currentNextRaw === undefined || currentNextRaw === ''
    ? null
    : Number(currentNextRaw);
  let restoredNext = Number.isFinite(preNext) ? Math.max(0, Math.floor(preNext)) : null;
  if (
    currentStage === preStage
    && Number.isFinite(currentNext)
    && (restoredNext === null || Math.floor(currentNext) > restoredNext)
  ) {
    restoredNext = Math.max(0, Math.floor(currentNext));
  }
  working.nextRemindTurn = restoredNext;
  working.pivotArmed = snapshot.prePivotArmed === true;
  working.manualRestOverride = ARC_MANUAL_OVERRIDES.includes(snapshot.preManualRestOverride)
    ? snapshot.preManualRestOverride
    : null;
  // 提交时若改写了节拍焦点，回滚需要恢复提交前文本；但玩家在提交后手动编辑过的
  // 焦点属于新意图，不能被旧快照覆盖（与 foreshadowNotes 的保留语义一致）。
  const preBeat = Array.isArray(working.beats) ? working.beats[preStage] : null;
  if (preBeat && snapshot.postBeatFocusNote !== undefined
    && asText(preBeat.beatFocusNote, 120) === asText(snapshot.postBeatFocusNote, 120)) {
    preBeat.beatFocusNote = typeof snapshot.preBeatFocusNote === 'string' ? snapshot.preBeatFocusNote : '';
  }
  working.totalTurnsSpent = Math.max(0, Math.floor(Number(snapshot.preTotalTurnsSpent) || 0));
  working.recentVectorIds = [...asArray(snapshot.preRecentVectorIds)].slice(0, STORY_RECENT_VECTOR_MAX);
  working.usedVectorCycle = [...asArray(snapshot.preUsedVectorCycle)].slice(0, STORY_VECTOR_CYCLE_MAX);
  working.usedWordIds = [...asArray(snapshot.preUsedWordIds)].slice(-STORY_USED_WORD_MAX);
  working.starvation = restoreStarvation(snapshot.preStarvation, working.selectedThemes);
  if (working.twist) {
    working.twist.seeded = snapshot.preTwistSeeded === true;
    working.twist.triggered = snapshot.preTwistTriggered === true;
  }
  working.lastFloorSnapshot = null;
  working.pendingHand = null;
  return working;
}

/**
 * Swipe / Regenerate 的纯计划：不写 activeArc，不保存任何状态。
 * 只有目标 AI 楼层等于 lastFloorSnapshot.mesId 才命中。
 *
 * @returns {{matched:boolean, workingArc?:object, hand?:object|null, originalHand?:object|null, rerolled?:boolean}}
 */
export function planArcSwipe(activeArc, {
  targetMesId = null,
  lexicon = null,
  arcRerollOnSwipe = true,
  dailyIsPureSolo = false,
  rng = Math.random,
} = {}) {
  const snapshot = activeArc?.lastFloorSnapshot;
  if (!activeArc || !snapshot) return { matched: false };
  const target = Number(targetMesId);
  if (!Number.isFinite(target) || Math.floor(target) !== Number(snapshot.mesId)) return { matched: false };

  const working = rollbackActiveArc(activeArc, snapshot);
  const originalHand = snapshot.rolledHand
    ? hydrateHandFromSnapshot(snapshot.rolledHand, lexicon)
    : null;
  const state = resolveArcSubState(working);
  let hand = null;
  let rerolled = false;

  if (originalHand && isCardSubState(state)) {
    const manualHand = originalHand.manualOverride === true
      || originalHand.primaryCard?.manual === true
      || originalHand.primaryCard?.moduleId === 'custom_manual'
      || /^manual_move_/.test(originalHand.primaryCard?.id || '');
    if (arcRerollOnSwipe === false || originalHand.locked === true || manualHand) {
      hand = originalHand;
    } else {
      working.pendingHand = originalHand;
      const next = rerollPendingHand(working, lexicon, { dailyIsPureSolo, rng });
      if (next) {
        hand = next;
        rerolled = true;
      } else {
        hand = originalHand;
        working.pendingHand = originalHand;
      }
    }
  } else if (originalHand && !isCardSubState(state)) {
    hand = null;
  } else {
    hand = null;
  }
  working.pendingHand = hand;
  working.lastFloorSnapshot = null;
  return {
    matched: true,
    targetMesId: Math.floor(target),
    workingArc: working,
    hand,
    originalHand,
    rerolled,
    preSubState: state,
  };
}

function copyArcFields(target, source) {
  const keep = new Set(Object.keys(source));
  for (const key of Object.keys(target)) {
    if (!keep.has(key) && key !== 'lastFloorSnapshot') {
      // activeArc 的旧字段已经不合法；只在 swipe working 中全量覆盖白名单字段。
    }
  }
  for (const key of [
    'arcVersion', 'actNumber', 'paused', 'arcGravity', 'selectedThemes', 'skeletonId', 'beats',
    'stageIndex', 'turnsInBeat', 'totalTurnsSpent', 'paceMode', 'remindInterval', 'nextRemindTurn',
    'undercurrentMode', 'foreshadowNotes',
    'pivotArmed', 'manualRestOverride',
    'endingTone', 'arcDomains', 'intensityTier', 'starvation', 'twist', 'twistDegradation', 'recentVectorIds',
    'usedVectorCycle', 'usedWordIds', 'pendingHand', 'lastFloorSnapshot',
  ]) {
    if (key in source) target[key] = deepClone(source[key]);
  }
  return target;
}

/**
 * 提交一轮故事链回合（普通提交，以及由 swipePlan 驱动的本层重投）。
 * - 先记录提交前快照；
 * - 再核销手牌 / 推进指针 / 清零覆盖 / 预抽下一轮；
 * - 最后更新 lastFloorSnapshot 为本次实际消费的手牌。
 */
export function commitArcTurn(activeArc, {
  mesId = null,
  hand = null,
  rolledHand = null,
  swipePlan = null,
  lexicon = null,
  dailyIsPureSolo = false,
  rng = Math.random,
} = {}) {
  if (!activeArc || typeof activeArc !== 'object') return null;
  if (swipePlan?.matched) {
    if (!swipePlan.workingArc) return null;
    copyArcFields(activeArc, swipePlan.workingArc);
  }
  const handUsed = swipePlan?.matched
    ? (swipePlan.hand || null)
    : (rolledHand || hand || activeArc.pendingHand || null);
  if (!swipePlan?.matched) {
    activeArc.pendingHand = handUsed;
  }
  const snapshot = buildSnapshot(activeArc, mesId, handUsed);
  const preState = snapshot.preSubState;
  consumeHand(activeArc, handUsed);
  applyAdvance(activeArc, preState);
  snapshot.postBeatFocusNote = asText(activeArc.beats?.[snapshot.preStageIndex]?.beatFocusNote, 120);
  ensurePendingHand(activeArc, lexicon, {
    force: true,
    excludeOld: false,
    dailyIsPureSolo,
    rng,
  });
  activeArc.lastFloorSnapshot = snapshot;
  return {
    mesId: snapshot.mesId,
    preState,
    postState: resolveArcSubState(activeArc),
    snapshot,
    hand: activeArc.pendingHand,
    swipeRerolled: Boolean(swipePlan?.rerolled),
  };
}

function skeletonLabel(activeArc, lexicon) {
  const skeleton = (lexicon?.skeletons || []).find((item) => item.id === activeArc.skeletonId);
  return skeleton?.name || skeleton?.title || activeArc.skeletonId || '骨架';
}

export function buildConcludedSummary(activeArc, lexicon = null) {
  if (!activeArc) return '';
  const subState = resolveArcSubState(activeArc);
  const themeNames = (activeArc.selectedThemes || [])
    .map((theme) => (lexicon?.modules || []).find((m) => m.id === theme.id)?.name || theme.id)
    .join(' + ');
  const twist = activeArc.twist
    ? (activeArc.twist.triggered ? '暗牌已翻' : '暗牌未翻')
    : '无暗牌';
  const ending = isAnyToneId(activeArc.endingTone) ? activeArc.endingTone : 'return_normal';
  return [
    `第${Math.max(1, Number(activeArc.actNumber) || 1)}幕`,
    skeletonLabel(activeArc, lexicon),
    `${activeArc.beats?.length || 0}节·${Math.max(0, Number(activeArc.totalTurnsSpent) || 0)}轮`,
    `主线「${asText(activeArc.arcGravity, 24)}」`,
    themeNames ? `题材 ${themeNames}` : '',
    `收束 ${SUB_STATE_LABELS[subState] || subState}`,
    `${twist}·尾声 ${ending}`,
  ].filter(Boolean).join(' · ').slice(0, 360);
}

/**
 * 正式落幕：把本幕移入 chatState.lastConcludedArc（可补演 / 可带前情开下一幕）。
 * 不含 pendingHand / lastFloorSnapshot，快照体积可控。
 */
export function concludeArc(chatState, lexicon = null) {
  if (!chatState?.activeArc) return null;
  const arc = chatState.activeArc;
  const summary = buildConcludedSummary(arc, lexicon);
  const archived = deepClone(arc);
  archived.pendingHand = null;
  archived.lastFloorSnapshot = null;
  chatState.lastConcludedArc = {
    arc: archived,
    summary,
    actNumber: Math.max(1, Number(arc.actNumber) || 1),
    concludedAt: Date.now(),
  };
  chatState.activeArc = null;
  return chatState.lastConcludedArc;
}

/**
 * 「补演 1 轮尾声」：原地恢复进 finale_afterglow + 强制摸一张余韵牌。
 */
export function undoConcludeArc(chatState, lexicon = null, options = {}) {
  if (!chatState || chatState.activeArc) return null;
  const concluded = chatState.lastConcludedArc;
  if (!concluded?.arc) return null;
  const restored = deepClone(concluded.arc);
  const last = Math.max(0, (restored.beats?.length || 1) - 1);
  restored.arcVersion = 2;
  restored.stageIndex = last;
  restored.turnsInBeat = Math.max(1, Math.floor(Number(restored.turnsInBeat) || 1));
  restored.remindInterval = normalizeArcRemindInterval(restored.remindInterval, ARC_REMIND_INTERVAL_DEFAULT);
  // 补演这一轮完成后再温柔提醒一次是否正式落幕。
  restored.nextRemindTurn = restored.remindInterval > 0 ? restored.turnsInBeat + 1 : null;
  restored.pivotArmed = false;
  restored.manualRestOverride = 'force_weave';
  restored.paused = false;
  restored.pendingHand = null;
  restored.lastFloorSnapshot = null;
  chatState.lastConcludedArc = null;
  chatState.activeArc = restored;
  if (lexicon) {
    ensurePendingHand(restored, lexicon, {
      force: true,
      dailyIsPureSolo: options.dailyIsPureSolo === true,
      rng: options.rng,
    });
  }
  return restored;
}

export function dismissConcludedArc(chatState) {
  if (!chatState || typeof chatState !== 'object') return false;
  const had = Boolean(chatState.lastConcludedArc);
  chatState.lastConcludedArc = null;
  return had;
}

export function nextActNumber(chatState) {
  const prior = Number(chatState?.lastConcludedArc?.actNumber);
  return Number.isFinite(prior) ? Math.max(1, Math.floor(prior)) + 1 : 1;
}

export function removeArcTwist(activeArc, lexicon = null, options = {}) {
  if (!activeArc) return false;
  activeArc.twist = null;
  if (activeArc.pendingHand) {
    activeArc.pendingHand.twistAction = null;
    if (lexicon && isCardSubState(activeArc.pendingHand.subState)) {
      // 卡面本身保留；只是移除暗牌覆写。
    }
  }
  return true;
}

export function refreshArcDerived(chatState, lexicon, options = {}) {
  return hydrateArcState(chatState, lexicon, options);
}

export {
  hydrateArcState,
  resolveArcSubState,
  isCardSubState,
  ensurePendingHand,
  rerollPendingHand,
  hydrateHandFromSnapshot,
  ARC_CARD_SUB_STATES,
  STORY_DOMAIN_IDS,
};
