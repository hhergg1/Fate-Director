/**
 * 四轨导演编排回归：arcYieldDaily 让路、escort 分域减法、伏笔顺延、escort 决策配额、
 * 事件骰四态、Swipe/Stop 幂等与满载 4KB 红线。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { clearDataCache, getMergedRuntimeData, loadBaseData } from '../src/dataLoader.js';
import { createLifecycleController } from '../src/lifecycle.js';
import { getChatState, getGlobalSettings } from '../src/storage.js';
import { createDefaultChatState, createDefaultGlobalSettings, capMetadataObject } from '../src/core/schema.js';
import { clearDecisionFailureCooldown } from '../src/decisionGateway.js';
import { planDailyLocal } from '../src/dailyDiversification.js';
import { buildBrainPlan, runDirectorBrain } from '../src/engines/pipeline/directorBrain.js';
import { runDecisionPipeline } from '../src/engines/pipeline/decisionPipeline.js';
import { resolveArcTurnState } from '../src/storyArcEngine.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createMockHost({ chat = [{ is_user: true, mes: '我们先从门口开始看。' }] } = {}) {
  const prompts = {};
  return {
    chat,
    chatId: 'chat-A',
    chatMetadata: {},
    extensionSettings: {},
    extensionPrompts: prompts,
    extension_prompt_types: { IN_CHAT: 1 },
    groupId: null,
    groups: [],
    characters: [{ name: 'Alice', description: '安静敏锐的同行者', personality: '克制而温柔' }],
    characterId: 0,
    setExtensionPrompt(key, val) { prompts[key] = val; },
    saveSettingsDebounced() {},
    saveMetadata() {},
  };
}

const probe = {
  turnCount: 12, isGroup: false, npcCount: null, presentNames: null, soloScene: false,
  affinityTier: null, lastUserIndex: 0, lastUserText: '雨还在下，我们谈谈吧。', lastUserHash: 'h1',
};

const brainHost = {
  chat: [
    { is_user: true, mes: '雨还在下，我们谈谈吧。' },
    { is_user: false, name: 'Alice', mes: '她把伞收好，靠在门边看你。' },
  ],
};

function makeNode(index, { turnsSpent = 0, budgetTurns = 2 } = {}) {
  return {
    index, stage: `第${index}节`, status: 'ready', turnsSpent, budgetTurns,
    suggestedTurns: `1-${budgetTurns}`, situationGoal: `第${index}节目标`,
    exitCriteria: `第${index}节判据`, eventVectors: [],
  };
}

function makeArc(overrides = {}) {
  return {
    arcId: 'arc_orch',
    revision: 1,
    arcMode: 'lexicon_blend',
    arcGravity: '雨夜车站',
    arcDomains: ['romance'],
    intensityTier: 'light',
    serialMode: false,
    twist: null,
    recentVectorIds: [],
    usedVectorCycle: [],
    usedWordIds: [],
    mainModule: 'M01',
    spiceModuleId: null,
    plannedTurns: 6,
    totalTurns: 6,
    totalTurnsSpent: 0,
    actIndex: 1,
    actTitle: '第一幕',
    isFinalAct: false,
    isFadingOut: false,
    completed: false,
    paused: false,
    bgStatus: 'idle',
    pacingMode: 'fixed_turns',
    currentNodeIndex: 0,
    nodes: [makeNode(1), makeNode(2), makeNode(3)],
    ...overrides,
  };
}

function brainSettings(overrides = {}) {
  const gs = createDefaultGlobalSettings();
  gs.enabled = true;
  gs.triggerRate = 100;
  gs.dailySelectorMode = 'decision';
  gs.dailySubModules = { cards: true, slots: true, furnace: true, contrast: true, foreshadowing: true, negativeConstraints: true };
  gs.decision = { ...gs.decision, enabled: true, providerId: 'subq', apiKey: 'test-key', model: 'subq-snap-1.3' };
  Object.assign(gs, overrides);
  return gs;
}

function brainChatState(arc = makeArc()) {
  const cs = createDefaultChatState();
  cs.blocks.life_friction = 'x1';
  cs.blocks.human_quirk = 'x1';
  cs.blocks.banter_turn = 'x1';
  cs.blocks.combat_tactic = 'x1';
  cs.lastMood = '温情';
  arc.pacingMode = 'decision_judge';
  cs.activeArc = arc;
  return cs;
}

function mockDecision(scoreFn) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url: String(url), body });
    const answers = {};
    for (const qid of Object.keys(body.questions || {})) answers[qid] = { noul: scoreFn(qid) };
    return { ok: true, status: 200, json: async () => ({ answers }) };
  };
  return { fetchImpl, calls };
}

// ---------------------------------------------------------------- 1. escort 决策配额

test('O1 escort 态决策：跳过 Zone A/C，复用 Zone B 分域诊断（8–10 题）+ Zone D，且严格 1 次 HTTP / ≤60 题', async () => {
  clearDecisionFailureCooldown();
  const base = await loadBaseData();
  const gs = brainSettings();
  const cs = brainChatState();
  const runtimeData = getMergedRuntimeData(base, gs);

  const plan = buildBrainPlan({
    host: brainHost, chatState: cs, globalSettings: gs, runtimeData, probe,
    arc: cs.activeArc, rng: () => 0.5, escort: true, escortDomains: ['*', 'world'],
  });
  assert.equal(plan.zones.daily, null, '护航态绝不跑 Zone A');
  assert.equal(plan.zones.foreshadow, null, '护航态绝不跑 Zone C');
  assert.ok(plan.zones.arc, 'Zone D 必须保留');
  const diagIds = plan.zones.diagnosis.items.map((i) => i.constraintId);
  assert.ok(diagIds.length >= 8 && diagIds.length <= 10, `Zone B 必须 8–10 题：${diagIds.length}`);
  assert.ok(diagIds.some((id) => /^sub_(29|3\d|40)$/.test(id)), `护航域必须命中世界/关系域病症：${diagIds}`);
  assert.ok(plan.questionCount <= 60);

  const { fetchImpl, calls } = mockDecision(() => 0.5);
  const res = await runDirectorBrain({
    host: brainHost, chatState: cs, globalSettings: gs, runtimeData, probe,
    fetchImpl, rng: () => 0.5, escort: true, escortDomains: ['*', 'world'],
  });
  assert.equal(calls.length, 1, '护航态仍严格只发 1 次 HTTP');
  const questions = calls[0].body.questions;
  assert.ok(Object.keys(questions).length <= 60, 'noul 题数必须 ≤ 60');
  assert.ok(Object.values(questions).every((q) => q.type === 'noul'));
  assert.equal(res.fallbackLocal, undefined);
});

// ---------------------------------------------------------------- 2. 本地护航

test('O2 planDailyLocal escort：只保留分域减法，其余 5 轨完全不产出', async () => {
  clearDataCache();
  const base = await loadBaseData();
  const gs = createDefaultGlobalSettings();
  gs.triggerRate = 100;
  gs.dailyModuleRates = { cards: 1, slots: 1, furnace: 1, contrast: 1, foreshadowing: 1, negativeConstraints: 1 };
  const cs = createDefaultChatState();
  cs.blocks.life_friction = 'x1';
  const runtimeData = getMergedRuntimeData(base, gs);

  const res = planDailyLocal({
    chatState: cs, globalSettings: gs, runtimeData, probe,
    rng: mulberry32(5), escort: true, escortDomains: ['*'],
  });
  assert.equal(res.triggered, true);
  assert.deepEqual(res.items.map((i) => i.track), ['negativeConstraints'], '护航只允许减法层');

  const off = planDailyLocal({
    chatState: cs,
    globalSettings: { ...gs, dailyModuleRates: { ...gs.dailyModuleRates, negativeConstraints: 0 } },
    runtimeData, probe, rng: mulberry32(5), escort: true, escortDomains: ['*'],
  });
  assert.equal(off.triggered, false, '减法概率为 0 时护航不产出任何东西');
});

// ---------------------------------------------------------------- 3. 生命周期：让路 / 伏笔顺延 / 挂起豁免

async function setupLifecycle({ arc = makeArc(), foreshadow = null, rates = null } = {}) {
  clearDataCache();
  const base = await loadBaseData();
  const host = createMockHost();
  const gs = getGlobalSettings(host);
  gs.triggerRate = 100;
  gs.enabled = true;
  gs.arcEnabled = true;
  gs.arcYieldDaily = true;
  if (rates) gs.dailyModuleRates = rates;
  const runtimeData = getMergedRuntimeData(base, gs);
  const chatState = getChatState(host);
  chatState.activeArc = arc;
  chatState.activeForeshadowing = foreshadow;
  const lifecycle = createLifecycleController({ host, getRuntimeData: () => Promise.resolve(runtimeData) });
  return { host, gs, runtimeData, chatState, lifecycle };
}

test('O3 让路：plant / finale 轮进入 escort 并顺延到期伏笔；escalate 轮不让路', async () => {
  const arc = makeArc({ nodes: [makeNode(1, { turnsSpent: 0 }), makeNode(2), makeNode(3)] });
  const { host, chatState, lifecycle } = await setupLifecycle({
    arc,
    foreshadow: { id: 'seed_01', turnsLeft: 0, plantedTurn: 1 },
  });

  // plant 轮：让路 → 到期伏笔顺延 1 轮，绝不在护航时消耗。
  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  assert.equal(lifecycle.getPendingTurn()?.escort, true, 'plant 轮必须让路');
  host.chat.push({ is_user: false, mes: '门外的雨声更密了。' });
  await lifecycle.commitReceivedMessage(host.chat.length - 1);
  assert.equal(chatState.activeForeshadowing.turnsLeft, 1, '到期伏笔必须顺延 1 轮而不是被吞掉');
  assert.equal(chatState.activeForeshadowing.id, 'seed_01', '伏笔身份与状态完整保留');
  assert.equal(chatState.lastTurnReport.dailyYieldedToArc, true);
  assert.equal(chatState.lastTurnReport.yieldReason, 'plant');

  // 落子轮：不让路。
  chatState.activeArc.nodes[1].turnsSpent = 1;
  chatState.activeArc.currentNodeIndex = 1;
  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  assert.equal(lifecycle.getPendingTurn()?.escort, false, '落子轮绝不让路');
  lifecycle.clearLiveCue('stopped');
});

test('O4 挂起日常卡最高优先：护航轮也让路给玩家手挑的卡', async () => {
  const arc = makeArc({ nodes: [makeNode(1, { turnsSpent: 0 }), makeNode(2), makeNode(3)] });
  const { host, gs, lifecycle } = await setupLifecycle({ arc });
  gs.triggerRate = 0;
  const cue = await lifecycle.armNextDailyCue();
  assert.ok(cue?.cardId);

  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  const pending = lifecycle.getPendingTurn();
  assert.equal(pending.escort, false, '有挂起卡时绝不让路');
  assert.equal(pending.decision.singleDecision.armedDaily, true);
  assert.equal(pending.decision.singleDecision.cardId, cue.cardId);
  lifecycle.clearLiveCue('stopped');
});

// ---------------------------------------------------------------- 4. Stop / Swipe 幂等

test('O5 Stop / Swipe 幂等：中断纹丝不动，正常提交才核销', async () => {
  const arc = makeArc({ nodes: [makeNode(1, { turnsSpent: 0 }), makeNode(2), makeNode(3)] });
  const { host, chatState, lifecycle } = await setupLifecycle({ arc });

  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  const before = JSON.stringify({
    turns: chatState.activeArc.nodes[0].turnsSpent,
    total: chatState.activeArc.totalTurnsSpent,
    recent: chatState.activeArc.recentVectorIds,
    cycle: chatState.activeArc.usedVectorCycle,
    words: chatState.activeArc.usedWordIds,
    twist: chatState.activeArc.twist,
  });
  lifecycle.clearLiveCue('stopped');
  assert.equal(JSON.stringify({
    turns: chatState.activeArc.nodes[0].turnsSpent,
    total: chatState.activeArc.totalTurnsSpent,
    recent: chatState.activeArc.recentVectorIds,
    cycle: chatState.activeArc.usedVectorCycle,
    words: chatState.activeArc.usedWordIds,
    twist: chatState.activeArc.twist,
  }), before, 'Stop 后任何故事链字段都不得变化');

  // Swipe：同一楼层重录，绝不重复递增。
  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'swipe');
  const swipePending = lifecycle.getPendingTurn();
  if (swipePending) {
    host.chat.push({ is_user: false, mes: '她轻轻摇头。' });
    await lifecycle.commitReceivedMessage(host.chat.length - 1);
  }
  assert.equal(chatState.activeArc.nodes[0].turnsSpent, 0, 'Swipe 绝不递增轮数');

  // 正常提交：核销本轮切口与微词。
  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  host.chat.push({ is_user: false, mes: '她把门推开一条缝。' });
  await lifecycle.commitReceivedMessage(host.chat.length - 1);
  assert.equal(chatState.activeArc.nodes[0].turnsSpent, 1, '正常提交必须递增');
  assert.equal(chatState.activeArc.recentVectorIds.length, 1, '切口必须核销进近 3 轮窗口');
});

// ---------------------------------------------------------------- 5. 满载 4KB

test('O6 满载态：v6.0 24 模块 + 故事链 + 双轨骰子，lastTurnReport < 4096B', async () => {
  clearDecisionFailureCooldown();
  const base = await loadBaseData();
  const gs = brainSettings();
  gs.dailyModuleRates = { cards: 1, slots: 1, furnace: 1, contrast: 1, foreshadowing: 1, negativeConstraints: 1 };
  const cs = brainChatState();
  for (const key of Object.keys(cs.blocks)) cs.blocks[key] = 'x1';
  cs.activeForeshadowing = null;
  const runtimeData = getMergedRuntimeData(base, gs);
  const { fetchImpl } = mockDecision((qid) => (qid === 'silence' ? 0.1 : 0.9));

  const res = await runDecisionPipeline({
    host: brainHost,
    chatState: cs,
    globalSettings: gs,
    runtimeData,
    probe,
    type: 'normal',
    armedEventRoll: { roll: 47, mode: 'normal', modifier: 0, intent: '局势' },
    rng: mulberry32(9),
    fetchImpl,
  });
  assert.ok(res.report, '必须有报告');
  const bytes = new TextEncoder().encode(JSON.stringify(capMetadataObject(res.report))).length;
  assert.ok(bytes < 4096, `满载报告超 4KB：${bytes}B`);
  assert.ok(res.report.arcSubState, '报告必须带极短子态摘要');
  assert.ok(res.report.eventDieTarget, '报告必须带事件骰锚定目标');
});

// ---------------------------------------------------------------- 6. 6 轮短篇让路分布

test('O7 6 轮 · 3 节短篇：4 轮让路（3 次切入 + 1 次收束），落子轮不让路，绝不饿死日常', () => {
  const arc = makeArc();
  const pattern = [];
  // 模拟 6 轮：每节 2 轮。
  for (let stage = 0; stage < 3; stage += 1) {
    for (let turn = 0; turn < 2; turn += 1) {
      arc.currentNodeIndex = stage;
      arc.nodes[stage].turnsSpent = turn;
      pattern.push(resolveArcTurnState(arc).subState);
    }
  }
  assert.deepEqual(pattern, ['plant', 'pivot', 'plant', 'pivot', 'plant', 'finale']);
  const escortTurns = pattern.filter((s) => s === 'plant' || s === 'finale' || s === 'single_pivot').length;
  assert.equal(escortTurns, 4, '6 轮里只让路 4 轮，2 个落子轮完整交给日常');
});
