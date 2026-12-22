/**
 * v2.0 生命周期 / 事务层回归：
 * - prepare 只读、commit 原子落盘
 * - 普通提交推进故事链并消费手牌、写入紧凑 lastTurnLock
 * - Swipe 只回滚本层快照；停止零写入；目标不符不提交故事链
 * - 护航顺延伏笔、开放态正常递减/回收
 * - swipePolicy=lock 复用日常/骰子决策，但故事链仍按自身规则联动
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  clearDataCache,
  getMergedRuntimeData,
  loadBaseData,
} from '../src/dataLoader.js';
import { getChatState, getGlobalSettings } from '../src/storage.js';
import { createLifecycleController } from '../src/lifecycle.js';
import { startArc } from '../src/storyArcEngine.js';
import { hydrateArcState, resolveArcSubState } from '../src/engines/arc/arcWeave.js';
import { compactLockDecision } from '../src/engines/pipeline/turnTransaction.js';

clearDataCache();
const base = await loadBaseData();

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ARC_SETUP = {
  arcGravity: '旧案与当下关系互相映照',
  selectedThemes: [
    { id: 'M11', primary: true },
    { id: 'M05', primary: false },
    { id: 'M24', primary: false },
  ],
  skeletonId: 'sk_onion_5',
  twistEnabled: false,
  endingTone: 'open_hook',
  paceMode: 'natural',
};

const ACTIVE_BLOCKS = {
  life_friction: 'x1', human_quirk: 'x1', romance_sweet: 'x2', world_alive: 'x1',
  mystery_hook: 'x1', slice_vibe: 'x1', coop_craft: 'x1', friction_repair: 'x1',
};

const CARDS_ONLY_RATES = { cards: 1, slots: 0, furnace: 0, contrast: 0, foreshadowing: 0, negativeConstraints: 0 };
const CARDS_ONLY_SUBS = { cards: true, slots: false, furnace: false, contrast: false, foreshadowing: false, negativeConstraints: false };
const ALL_RATES = { cards: 1, slots: 1, furnace: 1, contrast: 1, foreshadowing: 1, negativeConstraints: 1 };
const ALL_SUBS = { cards: true, slots: true, furnace: true, contrast: true, foreshadowing: true, negativeConstraints: true };

function createHost() {
  const prompts = {};
  return {
    chat: [{ is_user: true, mes: '门没锁，我进来了。' }],
    chatId: 'pipeline-chat',
    chatMetadata: {},
    extensionSettings: {},
    extensionPrompts: prompts,
    extension_prompt_types: { IN_CHAT: 1 },
    groupId: null,
    groups: [],
    characters: [{ name: '沈砚', description: '克制而敏锐的旧识', personality: '冷静' }],
    characterId: 0,
    name1: '玩家',
    name2: '沈砚',
    setExtensionPrompt(key, val) { prompts[key] = val; },
    saveSettingsDebounced() {},
    saveMetadata() {},
    getRequestHeaders() { return { 'Content-Type': 'application/json', 'X-CSRF-Token': 'csrf' }; },
  };
}

async function setupEnv({
  arcStage = null,
  arcTurns = 0,
  dailyEnabled = true,
  dailyRates = ALL_RATES,
  dailySubs = ALL_SUBS,
  seedTurns = null,
  seedId = 'seed_02',
  seed = 700,
} = {}) {
  const host = createHost();
  const gs = getGlobalSettings(host);
  gs.enabled = true;
  gs.arcEnabled = arcStage !== null;
  gs.dailyEnabled = dailyEnabled;
  gs.triggerRate = 100;
  gs.dailySelectorMode = 'random';
  gs.arcDailyValveMode = 'smart';
  gs.arcRerollOnSwipe = true;
  gs.swipePolicy = 'lock';
  gs.dailySubModules = { ...dailySubs };
  gs.dailyModuleRates = { ...dailyRates };
  gs.dice = { ...gs.dice, playerDiceEnabled: false, eventDiceEnabled: false };
  gs.decision = { ...gs.decision, enabled: false };
  const cs = getChatState(host);
  cs.dailyEnabled = dailyEnabled;
  cs.diceAutoEveryTurn = false;
  cs.skipNextTurn = false;
  cs.snoozeTurns = 0;
  cs.blocks = { ...ACTIVE_BLOCKS };
  cs.activeForeshadowing = seedTurns == null
    ? null
    : { id: seedId, turnsLeft: seedTurns, plantedTurn: 0 };
  if (arcStage !== null) {
    const rd = getMergedRuntimeData(base, gs);
    const arc = startArc({
      chatState: cs,
      globalSettings: gs,
      setup: ARC_SETUP,
      lexicon: rd.storyLexicon,
      rng: mulberry32(seed),
    });
    arc.stageIndex = arcStage;
    arc.turnsInBeat = arcTurns;
    arc.pendingHand = null;
    arc.lastFloorSnapshot = null;
    hydrateArcState(cs, rd.storyLexicon, { dailyIsPureSolo: false, rng: mulberry32(seed + 1) });
  }
  const lifecycle = createLifecycleController({
    host,
    getRuntimeData: async () => getMergedRuntimeData(base, getGlobalSettings(host)),
  });
  return { host, gs, cs, lifecycle };
}

async function prepareNormal(host, lifecycle) {
  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  return lifecycle.getPendingTurn();
}

async function prepareSwipe(host, lifecycle) {
  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'swipe');
  return lifecycle.getPendingTurn();
}

async function commitAi(host, lifecycle, index, mes = '我把热汤放到桌上，没急着解释。') {
  if (host.chat.length <= index) host.chat.push({ is_user: false, name: '沈砚', mes });
  return lifecycle.commitReceivedMessage(index);
}

test('T1 普通回合：prepare 只读、commit 原子推进故事链并写紧凑锁；报告可展示且零网络', async () => {
  const { host, gs, cs, lifecycle } = await setupEnv({
    arcStage: 0,
    arcTurns: 1,
    dailyRates: CARDS_ONLY_RATES,
    dailySubs: CARDS_ONLY_SUBS,
  });
  assert.equal(resolveArcSubState(cs.activeArc), 'play_rest');
  const beforeArc = JSON.stringify(cs.activeArc);
  const beforeCursors = JSON.stringify(cs.phaseCursors);
  const beforeMotifs = JSON.stringify(cs.motifCooldowns);
  assert.equal(lifecycle.getLastTurnReport().status, 'never');

  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => { fetchCalls += 1; throw new Error('不应发网络请求'); };
  try {
    const pending = await prepareNormal(host, lifecycle);
    assert.ok(pending, '必须生成在途事务');
    assert.equal(pending.state, 'PREPARED');
    assert.equal(JSON.stringify(cs.activeArc), beforeArc, 'prepare 阶段绝不修改 activeArc');
    assert.equal(JSON.stringify(cs.phaseCursors), beforeCursors, 'prepare 阶段绝不推进游标');
    assert.equal(JSON.stringify(cs.motifCooldowns), beforeMotifs, 'prepare 阶段绝不推进母题冷却');
    assert.equal(lifecycle.getLastTurnReport().status, 'never', '未 commit 不得揭晓本轮结果');
    assert.equal(pending.decision.arcCommitEnabled, true);
    assert.equal(pending.decision.arcDecision.subState, 'play_rest');
    assert.ok(pending.decision.arcDecision.ballast.includes('主线仍向'));
    assert.equal(pending.decision.singleDecision?.triggered, true);
    assert.equal(pending.report.status, 'injected');
    assert.equal(pending.report.composedPrompt, pending.cueText);
    assert.equal(Object.hasOwn(pending.report, 'rawCue'), false);
    assert.ok(pending.report.segmentsMeta.some((meta) => meta.key === 'arc'));
    assert.ok(pending.report.segmentsMeta.some((meta) => meta.key === 'daily'));
    assert.equal(pending.report.segmentsMeta.some((meta) => meta.key === 'rules'), true);
    const inFlight = lifecycle.getInFlightTurn();
    assert.ok(inFlight?.inFlight);
    assert.equal(inFlight.armedUsedRoll, null);
    assert.equal(fetchCalls, 0, '本地模式不得发起任何网络请求');

    host.chat.push({ is_user: false, name: '沈砚', mes: '我把热汤放到桌上，没急着解释。' });
    const committed = await lifecycle.commitReceivedMessage(1);
    assert.equal(committed.committed, true);

    assert.equal(cs.activeArc.turnsInBeat, 2, 'play_rest 提交后推进到织招轮');
    assert.equal(cs.activeArc.lastFloorSnapshot.mesId, 1);
    assert.equal(cs.activeArc.lastFloorSnapshot.rolledHand, null, '无牌态快照手牌为空');
    assert.equal(resolveArcSubState(cs.activeArc), 'play_weave');
    assert.ok(cs.activeArc.pendingHand, '织招轮必须已补抽下一手牌');
    assert.equal(lifecycle.getInFlightTurn(), null);
    assert.equal(lifecycle.getPendingTurn(), null);
    assert.equal(fetchCalls, 0);

    const report = lifecycle.getLastTurnReport();
    assert.equal(report.status, 'injected');
    assert.ok(report.composedPrompt.length > 0);
    assert.ok(report.charCount > 0);
    assert.ok(report.segmentsMeta.length >= 2);
    assert.equal(report.valveMode, 'open');
    assert.equal(report.eventDieTarget, 'both');
    assert.equal(report.decisionXray, null, '本地模式没有 X-Ray');
    assert.equal(cs.lastTurnReport, report);

    const lock = cs.lastTurnLock;
    assert.ok(lock?.decision);
    assert.ok(lock.decision.arcDecision);
    assert.equal(lock.decision.arcDecision.subState, 'play_rest');
    assert.equal(Object.hasOwn(lock.decision, 'arcSwipePlan'), false, '锁内绝不保存 swipe 计划');
    assert.equal(Object.hasOwn(lock.decision, 'arcRolledHand'), false, '锁内绝不保存整手牌');
    const lockBytes = new TextEncoder().encode(JSON.stringify(lock)).length;
    assert.ok(lockBytes < 4096, `lastTurnLock 不得超 4KB（实际 ${lockBytes}B）`);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('T2 Swipe 生命周期：prepare 不改源、Stop 零污染、同楼连续重投只前进一格、目标不符不提交故事链', async () => {
  const { host, gs, cs, lifecycle } = await setupEnv({
    arcStage: 0,
    arcTurns: 0,
    dailyEnabled: false,
  });
  gs.arcEnabled = true;
  cs.dailyEnabled = false;
  const first = await prepareNormal(host, lifecycle);
  assert.ok(first);
  await commitAi(host, lifecycle, 1, '第一版回复');
  assert.equal(cs.activeArc.turnsInBeat, 1);
  assert.equal(cs.activeArc.totalTurnsSpent, 1);
  assert.equal(cs.activeArc.lastFloorSnapshot.mesId, 1);
  assert.equal(cs.activeArc.lastFloorSnapshot.rolledHand.primaryCard.id.length > 0, true);
  const persisted = JSON.stringify(cs.activeArc);
  const firstReport = JSON.stringify(lifecycle.getLastTurnReport());

  // prepare swipe：读取旧快照回滚，但不改活状态。
  const swipePending = await prepareSwipe(host, lifecycle);
  assert.ok(swipePending);
  assert.equal(swipePending.isSwipeOrRegen, true);
  assert.equal(swipePending.decision.arcSwipePlan.matched, true);
  assert.equal(swipePending.decision.arcCommitEnabled, true);
  assert.equal(swipePending.decision.arcDecision.subState, 'plant');
  assert.equal(JSON.stringify(cs.activeArc), persisted, 'swipe prepare 不得改写 activeArc');
  assert.equal(JSON.stringify(lifecycle.getLastTurnReport()), firstReport, 'prepare 不覆盖旧结果');
  assert.equal(cs.activeArc.lastFloorSnapshot.mesId, 1);

  // 中断/停止：不改 arc 也不改上一结果。
  lifecycle.clearLiveCue('stopped');
  assert.equal(lifecycle.getPendingTurn(), null);
  assert.equal(lifecycle.getInFlightTurn(), null);
  assert.equal(JSON.stringify(cs.activeArc), persisted);
  assert.equal(JSON.stringify(lifecycle.getLastTurnReport()), firstReport);

  // 同楼连续 swipe 两次：每次都只回到同一前态再前进一格，绝不累加。
  for (let i = 0; i < 2; i += 1) {
    const pending = await prepareSwipe(host, lifecycle);
    assert.equal(pending.decision.arcSwipePlan.matched, true);
    const chosenId = pending.decision.arcRolledHand?.primaryCard?.id;
    assert.ok(chosenId);
    const res = await lifecycle.commitReceivedMessage(1);
    assert.equal(res.committed, true);
    assert.equal(cs.activeArc.turnsInBeat, 1, `第 ${i + 1} 次 swipe 后仍只推进一格`);
    assert.equal(cs.activeArc.totalTurnsSpent, 1);
    assert.equal(cs.activeArc.lastFloorSnapshot.mesId, 1);
    assert.equal(cs.activeArc.lastFloorSnapshot.rolledHand.primaryCard.id, chosenId);
    assert.equal(cs.activeArc.pendingHand, null);
  }

  // arcRerollOnSwipe=false：复用快照原牌，不重抽。
  gs.arcRerollOnSwipe = false;
  const locked = await prepareSwipe(host, lifecycle);
  assert.equal(locked.decision.arcSwipePlan.matched, true);
  assert.equal(locked.decision.arcSwipePlan.rerolled, false);
  assert.equal(locked.decision.arcRolledHand.primaryCard.id, cs.activeArc.lastFloorSnapshot.rolledHand.primaryCard.id);
  lifecycle.clearLiveCue('stopped');
  gs.arcRerollOnSwipe = true;

  // 提交楼层与快照 mesId 不一致：事务必须跳过故事链提交（不推进）。
  const pendingMismatch = await prepareSwipe(host, lifecycle);
  assert.equal(pendingMismatch.decision.arcSwipePlan.matched, true);
  const beforeMismatch = JSON.stringify(cs.activeArc);
  host.chat.push({ is_user: false, name: '沈砚', mes: '晚到的另一条回复' });
  const res = await lifecycle.commitReceivedMessage(2);
  assert.equal(res.committed, true);
  assert.equal(JSON.stringify(cs.activeArc), beforeMismatch, '目标楼层不匹配时绝不推进故事链');
  assert.equal(cs.activeArc.turnsInBeat, 1);
  assert.equal(cs.activeArc.lastFloorSnapshot.mesId, 1);
  // 之后真实 swipe 最近楼层 2，快照仍是 1，同样不匹配。
  const late = await prepareSwipe(host, lifecycle);
  assert.equal(late.decision.arcSwipePlan, null, '未命中快照时不得产出 swipe 计划');
  assert.equal(late.decision.arcCommitEnabled, false);
  lifecycle.clearLiveCue('stopped');
  assert.equal(cs.activeArc.turnsInBeat, 1);
});

test('T3 护航与开放：1/6 态顺延到期伏笔，开放态到期即回收；正计时按阀位暂停/递减', async () => {
  // 护航（plant）到期 0：本轮绝不消耗，提交后顺延为 1。
  {
    const { host, cs, lifecycle } = await setupEnv({
      arcStage: 0, arcTurns: 0, dailyEnabled: true, seedTurns: 0, dailyRates: ALL_RATES, dailySubs: ALL_SUBS,
    });
    const pending = await prepareNormal(host, lifecycle);
    assert.equal(pending.decision.arcDecision.subState, 'plant');
    assert.equal(pending.decision.eventDieTarget, 'arc');
    assert.ok((pending.decision.singleDecision?.items || []).every((item) => item.track === 'negativeConstraints'));
    assert.equal(cs.activeForeshadowing.turnsLeft, 0, 'prepare 不写伏笔状态');
    await commitAi(host, lifecycle, 1);
    assert.equal(cs.activeForeshadowing?.id, 'seed_02');
    assert.equal(cs.activeForeshadowing.turnsLeft, 1, '护航到期伏笔顺延 1 轮而不是被吃掉');
  }

  // 护航（plant）正计时 2：暂停倒计时，原地保持 2。
  {
    const { host, cs, lifecycle } = await setupEnv({
      arcStage: 0, arcTurns: 0, dailyEnabled: true, seedTurns: 2, dailyRates: ALL_RATES, dailySubs: ALL_SUBS,
    });
    await prepareNormal(host, lifecycle);
    await commitAi(host, lifecycle, 1);
    assert.equal(cs.activeForeshadowing?.turnsLeft, 2, '护航期间伏笔计时暂停');
  }

  // 开放（无 arc）：到期伏笔优先回收，提交后清除；事件骰锚定日常。
  {
    const { host, cs, lifecycle } = await setupEnv({
      arcStage: null, dailyEnabled: true, seedTurns: 0, dailyRates: ALL_RATES, dailySubs: ALL_SUBS,
    });
    const pending = await prepareNormal(host, lifecycle);
    assert.equal(pending.decision.eventDieTarget, 'daily');
    assert.ok((pending.decision.singleDecision?.items || []).some((item) => item.track === 'foreshadowing'));
    await commitAi(host, lifecycle, 1);
    assert.equal(cs.activeForeshadowing, null, '开放态到期伏笔必须回收清除');
  }

  // 开放正计时 2：正常递减到 1。
  {
    const { host, cs, lifecycle } = await setupEnv({
      arcStage: null, dailyEnabled: true, seedTurns: 2, dailyRates: ALL_RATES, dailySubs: ALL_SUBS,
    });
    await prepareNormal(host, lifecycle);
    await commitAi(host, lifecycle, 1);
    assert.equal(cs.activeForeshadowing?.turnsLeft, 1);
  }
});

test('T4 swipePolicy=lock 与故事链联动：日常锁定复用原卡、故事链仍回滚重投且不二次推进日常', async () => {
  const { host, gs, cs, lifecycle } = await setupEnv({
    arcStage: 0,
    arcTurns: 1,
    dailyEnabled: true,
    dailyRates: CARDS_ONLY_RATES,
    dailySubs: CARDS_ONLY_SUBS,
  });
  gs.swipePolicy = 'lock';
  assert.equal(resolveArcSubState(cs.activeArc), 'play_rest');
  const first = await prepareNormal(host, lifecycle);
  assert.equal(first.decision.singleDecision?.triggered, true);
  const firstCard = first.decision.singleDecision.cardId;
  assert.ok(firstCard);
  await commitAi(host, lifecycle, 1);
  assert.equal(cs.activeArc.turnsInBeat, 2);
  const cursorsAfterFirst = JSON.stringify(cs.phaseCursors);
  const motifsAfterFirst = JSON.stringify(cs.motifCooldowns);
  const lock = cs.lastTurnLock;
  assert.equal(lock?.decision?.singleDecision?.cardId, firstCard);
  assert.equal(lock.decision.arcDecision?.subState, 'play_rest');

  const swipe = await prepareSwipe(host, lifecycle);
  assert.equal(swipe.decision.arcSwipePlan.matched, true);
  assert.equal(swipe.decision.singleDecision?.cardId, firstCard, '日常/骰子按 lock 复用原卡');
  assert.equal(swipe.decision.arcCommitEnabled, true);
  assert.equal(swipe.decision.arcDecision.subState, 'play_rest');
  assert.equal(swipe.decision.singleDecision, lock.decision.singleDecision, '拍摄锁定同一决策引用');
  assert.equal(cs.activeArc.turnsInBeat, 2, 'swipe prepare 不改故事链状态');

  await lifecycle.commitReceivedMessage(1);
  assert.equal(cs.activeArc.turnsInBeat, 2, '故事链回滚后只前进到此前的同一楼层状态');
  assert.equal(cs.activeArc.totalTurnsSpent, 1);
  assert.equal(cs.activeArc.lastFloorSnapshot.mesId, 1);
  assert.equal(JSON.stringify(cs.phaseCursors), cursorsAfterFirst, 'Swipe 重录绝不二次推进调度游标');
  assert.equal(JSON.stringify(cs.motifCooldowns), motifsAfterFirst, 'Swipe 重录绝不二次扣母题冷却');
});

test('T5 超长日常组合包落锁前自动去重，仍保留 Swipe 复投字段且不超 4KB', () => {
  const longText = '把情绪压进一句轻描淡写的反问里，别急着解释动机。'.repeat(12);
  const baseItem = {
    triggered: true,
    kind: 'card',
    moduleId: 'life_friction',
    moduleName: '生活摩擦',
    moduleIcon: '🔥',
    moduleShort: '生活摩擦',
    cardId: 'card-1',
    title: '试探',
    level: 'L1',
    mood: '克制',
    focus: '眼神',
    motifs: ['试探'],
    phase: 'P1',
    cueText: longText,
    text: longText,
    lens: { id: 'lens-1', name: '副透镜', guide: longText },
    shuffleUpdate: { moduleId: 'life_friction', cardId: 'card-1', reset: false },
    track: 'cards',
    id: 'card-1',
    trackName: '主题卡',
    trackIcon: '🃏',
    shortLabel: '生活摩擦',
  };
  const decision = {
    cueText: `【总令】${longText}${longText}${longText}${longText}${longText}`,
    arcDecision: null,
    diceDecision: null,
    eventDiceDecision: null,
    eventDieTarget: null,
    valveMode: 'open',
    singleDecision: {
      triggered: true,
      items: [
        baseItem,
        { ...baseItem, track: 'vectors', kind: 'vector', cardId: 'vec-1', id: 'vec-1', title: '镜头' },
      ],
      kind: 'card',
      moduleId: 'life_friction',
      moduleName: '生活摩擦',
      moduleIcon: '🔥',
      cardId: 'card-1',
      title: '试探',
      level: 'L1',
      mood: '克制',
      focus: '眼神',
      motifs: ['试探'],
      phase: 'P1',
      lens: { id: 'lens-1', name: '副透镜', guide: longText },
      shuffleUpdate: { moduleId: 'life_friction', cardId: 'card-1', reset: false },
      cueText: longText,
    },
  };
  assert.ok(Buffer.byteLength(JSON.stringify(decision), 'utf8') > 8192, '构造的原始决策必须明显超出预算');
  const lock = compactLockDecision(decision);
  const bytes = Buffer.byteLength(JSON.stringify({ userHash: 'h', decision: lock }), 'utf8');
  assert.ok(bytes < 4096, `压缩后的 lock 必须低于 4KB（实际 ${bytes}B）`);
  assert.equal(lock.singleDecision.cardId, 'card-1');
  assert.equal(lock.singleDecision.cueText.slice(0, 6), longText.slice(0, 6), '顶层日常摘要保留');
  assert.equal(lock.singleDecision.items.length, 2);
  assert.equal(lock.singleDecision.items[0].text, longText, '条目正文供提示词复投，必须完整保留');
  assert.equal(lock.singleDecision.items[1].track, 'vectors');
  assert.equal(lock.singleDecision.items[0].cueText, undefined, '条目副本字段应剥离');
  assert.equal(lock.singleDecision.items[0].lens, undefined, '条目副本 lens 应剥离');
  assert.equal(lock.singleDecision.shuffleUpdate, undefined, '落锁不保留 shuffleUpdate');
});
