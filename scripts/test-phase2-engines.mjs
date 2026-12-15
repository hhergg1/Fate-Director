import test from 'node:test';
import assert from 'node:assert/strict';

import { getGlobalSettings, getChatState } from '../src/storage.js';
import { loadBaseData, getMergedRuntimeData } from '../src/dataLoader.js';
import { createLifecycleController } from '../src/lifecycle.js';
import { probeContext } from '../src/contextProbe.js';
import {
  parseArcInitResponse,
  parseActSpineResponse,
  ARC_BG_STATUS,
  beginArcTask,
  commitAsyncArcResult,
  mutateArc,
  getInFlightArcTaskCount,
  createArcCursor,
  detectArcTimelineDrift,
  rollbackArcToCursor,
  judgePacingAsync,
  rollNextActWithAI,
  cancelActiveArc,
} from '../src/storyArcEngine.js';
import { getDiagnostics, clearDiagnostics } from '../src/core/diagnostics.js';
import { composeCuePrompt } from '../src/promptComposer.js';
import { resolveActSpineSystemPrompt, resolveSingleNodeSystemPrompt } from '../src/engines/arc/arcPrompts.js';
import { cleanMessageText } from '../src/storyArcContext.js';
import { MAX_CUE_CHARS, MAX_CUE_WITH_DICE_CHARS } from '../src/constants.js';
import { runDecisionPipeline } from '../src/engines/pipeline/decisionPipeline.js';
import { buildDeliveryCheck, computeChatToken, TURN_STATES } from '../src/engines/pipeline/turnTransaction.js';

function createMockHost({ chat = [{ is_user: true, mes: '开场第一句' }], chatId = 'chat-A' } = {}) {
  let currentChatId = chatId;
  const host = {
    chat,
    chatMetadata: {},
    extensionSettings: {},
    extensionPrompts: {},
    extension_prompt_types: { IN_CHAT: 1 },
    groupId: null,
    groups: [],
    characters: [{ name: 'Alice', description: 'Calm maid.', personality: 'Rational' }],
    characterId: 0,
    name1: 'User',
    name2: 'Alice',
    getContext: () => ({
      chatId: currentChatId,
      chat: host.chat,
      chatMetadata: host.chatMetadata,
      extensionSettings: host.extensionSettings,
      groupId: host.groupId,
      characterId: host.characterId,
      name2: host.name2,
    }),
    setChatId(id) { currentChatId = id; },
    setExtensionPrompt(key, val) { host.extensionPrompts[key] = val; },
    saveSettingsDebounced() {},
    saveMetadata() {},
    getRequestHeaders() { return { 'Content-Type': 'application/json', 'X-CSRF-Token': 'csrf-test' }; },
  };
  return host;
}

async function makeLifecycle({ chat, chatId, triggerRate = 0 } = {}) {
  const host = createMockHost({ chat, chatId });
  const base = await loadBaseData();
  const gs = getGlobalSettings(host);
  gs.triggerRate = triggerRate;
  const lifecycle = createLifecycleController({
    host,
    getRuntimeData: () => Promise.resolve(getMergedRuntimeData(base, gs)),
  });
  return { host, gs, lifecycle, base, cs: getChatState(host) };
}

function makeArc(overrides = {}) {
  return {
    arcId: 'arc_test',
    revision: 1,
    engineType: 'mechanical',
    modelName: 'test',
    arcTitle: '测试链',
    themePrompt: '',
    skeletonId: 'sk_kisho',
    skeletonName: '起承转合',
    skeletonBeats: ['起势', '承接', '转折', '高潮', '余韵'],
    primaryModuleIds: ['M01'],
    spiceModuleId: null,
    selectionReason: '',
    pacingMode: 'fixed_turns',
    contextLayers: 20,
    diagnosis: { currentScene: '房间', atmosphere: '平静', relationship: '熟稔' },
    alreadyHappened: '',
    realHooks: [],
    plannedTurns: 12,
    totalTurns: 12,
    totalTurnsSpent: 0,
    actIndex: 1,
    actHistory: [],
    actTitle: '第一幕',
    actPremise: '局势推进',
    usedEventIds: [],
    isFinalAct: false,
    currentNodeIndex: 0,
    totalStages: 3,
    nodes: [
      { index: 1, stage: '起势', status: 'ready', turnsSpent: 0, suggestedTurns: '1-1', situationGoal: '目标一', eventVectors: [{ id: 'v1', moduleId: 'M01', text: '推力一' }], boundHookText: null, exitCriteria: '里程碑一', lastJudge: null },
      { index: 2, stage: '承接', status: 'ready', turnsSpent: 0, suggestedTurns: '1-1', situationGoal: '目标二', eventVectors: [{ id: 'v2', moduleId: 'M02', text: '推力二' }], boundHookText: null, exitCriteria: '里程碑二', lastJudge: null },
      { index: 3, stage: '转折', status: 'ready', turnsSpent: 0, suggestedTurns: '1-1', situationGoal: '目标三', eventVectors: [{ id: 'v3', moduleId: 'M03', text: '推力三' }], boundHookText: null, exitCriteria: '里程碑三', lastJudge: null },
    ],
    bgStatus: 'idle',
    bgStatusText: '',
    paused: false,
    isFadingOut: false,
    completed: false,
    debug: { lastRawPreview: '', lastError: '' },
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  };
}

const tick = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs = 1500) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true;
    await tick(10);
  }
  return false;
}

// ===================== 1. 故事链拆解与解析 =====================

test('P2-1 arcParser：未闭合 think、宽松 JSON、保留 arc_title、结构化错误', () => {
  const initRaw = `<think>内部思考没闭合
<arc_init>
<scene>客厅</scene><atmosphere>轻松</atmosphere><relationship>熟稔</relationship>
<already_happened>刚进门</already_happened><hooks>线头A | 线头B</hooks>
<skeleton_id>sk_kisho</skeleton_id><primary_modules>M01 | M02</primary_modules>
<spice_module>M06</spice_module><reason>贴合</reason>
</arc_init>`;
  const init = parseArcInitResponse(initRaw, {
    skeletonCatalog: [{ id: 'sk_kisho', title: '起承转合', beats: [] }],
    moduleCatalog: [{ id: 'M01', name: 'A' }, { id: 'M02', name: 'B' }, { id: 'M06', name: 'C' }],
    spiceMix: 'light',
  });
  assert.equal(init.diagnosis.currentScene, '客厅');
  assert.deepEqual(init.hookTexts, ['线头A', '线头B']);
  assert.equal(init.skeletonId, 'sk_kisho');

  const jsonInit = parseArcInitResponse('```json\n{"contextDiagnosis":{"currentScene":"雨夜","atmosphere":"紧张","relationshipState":"对峙","unresolvedHooks":["旧信"]},"selection":{"skeletonId":"sk_kisho","primaryModuleIds":["M01","M02"],"selectionReason":"氛围"}}\n```', {
    skeletonCatalog: [{ id: 'sk_kisho', title: '起承转合', beats: [] }],
    moduleCatalog: [{ id: 'M01', name: 'A' }, { id: 'M02', name: 'B' }],
    spiceMix: 'off',
  });
  assert.equal(jsonInit.diagnosis.currentScene, '雨夜');
  assert.deepEqual(jsonInit.hookTexts, ['旧信']);

  const spineRaw = `<act_spine><arc_title>暖冬夜</arc_title><act_premise>局势</act_premise>
<node><stage>起势</stage><goal>这是一个足够长的局势目标句子，用于验证解析。</goal><exit>里程碑一</exit></node>
<node><stage>承接</stage><goal>这是第二个足够长的局势目标句子，用于验证。</goal><exit>里程碑二</exit></node>
</act_spine>`;
  const spine = parseActSpineResponse(spineRaw, [{ id: 'v1', moduleId: 'M01', text: 't1' }, { id: 'v2', moduleId: 'M02', text: 't2' }], { realHooks: [] });
  assert.equal(spine.aiArcTitle, '暖冬夜');
  assert.equal(spine.actTitle, '暖冬夜');
  assert.equal(spine.nodes.length, 2);

  assert.throws(() => parseArcInitResponse('   ', {}), (err) => err.code === 'TAG_EMPTY' && typeof err.rawPreview === 'string');
  assert.throws(
    () => parseActSpineResponse('<act_spine>这里有足够长度但没有合法节点</act_spine>', [], { realHooks: [] }),
    (err) => err.code === 'TAG_PARSE' && typeof err.rawPreview === 'string',
  );
});

// ===================== 2. Revision 并发锁 =====================

test('P2-2 arcStateMachine：慢速裁判返回后 revision 已变，结果被丢弃并记录诊断', async () => {
  const host = createMockHost();
  const gs = getGlobalSettings(host);
  gs.decision = { ...gs.decision, enabled: true, baseUrl: 'https://decision.test/v1/score', protocol: 'state', model: 'm' };
  const arc = makeArc({ pacingMode: 'decision_judge' });
  const chatState = { activeArc: arc };

  let releaseFetch;
  const gate = new Promise((resolve) => { releaseFetch = resolve; });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    await gate;
    return { ok: true, status: 200, async json() { return { scores: [0.1, 0.95, 0.1] }; }, async text() { return ''; } };
  };
  clearDiagnostics();
  try {
    const pending = judgePacingAsync(arc, { chatState, globalSettings: gs, host, runtimeData: null });
    assert.equal(await waitFor(() => getInFlightArcTaskCount() > 0), true, '应在飞任务已注册');
    mutateArc(arc, () => { arc.nodes[0].turnsSpent = 5; });
    assert.equal(arc.revision, 2);
    releaseFetch();
    await pending;

    assert.equal(arc.nodes[0].lastJudge, null, '过期结果不得写入');
    assert.equal(arc.currentNodeIndex, 0, '过期结果不得推进');
    assert.equal(getDiagnostics().some((d) => d.code === 'stale_revision_dropped'), true, '必须记录 stale_revision_dropped');
    assert.equal(getInFlightArcTaskCount(), 0, '任务必须注销');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('P2-3 arcPlanner：在飞续幕被取消时，传入 fetch 的 signal.aborted === true', async () => {
  const host = createMockHost();
  const base = await loadBaseData();
  const gs = getGlobalSettings(host);
  gs.writerApi = { ...gs.writerApi, mode: 'openai', endpoint: 'https://api.test/v1', model: 'm', apiKey: 'k', timeoutMs: 60000 };
  const arc = makeArc({ engineType: 'ai' });
  const chatState = { activeArc: arc };
  const runtimeData = getMergedRuntimeData(base, gs);

  let capturedSignal = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (url, init) => new Promise((resolve, reject) => {
    capturedSignal = init.signal;
    init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  });
  try {
    const pending = rollNextActWithAI(arc, {
      chatState,
      globalSettings: gs,
      runtimeData,
      host,
      probe: probeContext(host),
    });
    assert.equal(await waitFor(() => capturedSignal !== null), true, '请求应已发出');
    cancelActiveArc(chatState);
    await pending;
    assert.equal(capturedSignal.aborted, true, '取消后 signal 必须已中断');
    assert.equal(chatState.activeArc, null);
    assert.equal(getInFlightArcTaskCount(), 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ===================== 3. 统一导演简报 =====================

test('P2-4 promptComposer：物理→战略→战术排序、单条纪律、强度生效、预算与可清洗', () => {
  const arcDecision = {
    actIndex: 2, nodeIndex: 1, actNodes: 4, stage: '转折', themePrompt: '旧信', boundHookText: '门缝里的光',
    situationGoal: '把私下试探推到公开对峙', eventVectors: [{ text: '信息差扩大' }], exitCriteria: '双方摊牌',
  };
  const singleDecision = {
    triggered: true, focus: '眼神', title: '试探',
    cueText: '把情绪压进一句轻描淡写的反问里。'.repeat(8),
  };
  const diceDecision = { roll: 88, tierLabel: '神来之笔', tierCue: '出现戏剧性转机。', anomaly: '微光×铃响', intent: '拆锁' };

  const cue = composeCuePrompt({ arcDecision, singleDecision, diceDecision, directiveStrength: 'standard' });
  const iDice = cue.indexOf('[玩家行动判定');
  const iArc = cue.indexOf('[故事链宏观导演');
  const iDaily = cue.indexOf('[本轮日常微火花');
  assert.ok(iDice >= 0 && iArc > iDice && iDaily > iArc, '必须按物理→战略→战术排列');
  assert.equal((cue.match(/严禁提及/g) || []).length, 1, '纪律句只能有一条');
  assert.equal((cue.match(/代写玩家/g) || []).length, 1);
  assert.equal((cue.match(/严禁在正文出现点数或骰子字眼/g) || []).length, 1);
  assert.ok(cue.length <= MAX_CUE_WITH_DICE_CHARS, `长度 ${cue.length} 应 ≤ ${MAX_CUE_WITH_DICE_CHARS}`);
  assert.equal(cleanMessageText(cue).trim(), '', 'cleanMessageText 必须能 100% 洗净');

  const arcDecision2 = { actIndex: 1, nodeIndex: 0, actNodes: 3, stage: '起势', situationGoal: '推进', eventVectors: [{ text: '向量' }], exitCriteria: '里程碑' };
  const arcGentle = composeCuePrompt({ arcDecision: arcDecision2, directiveStrength: 'gentle' });
  const arcStrong = composeCuePrompt({ arcDecision: arcDecision2, directiveStrength: 'strong' });
  assert.notEqual(arcGentle, arcStrong);
  assert.equal(arcGentle.includes('柔和融入'), true);
  assert.equal(arcStrong.includes('务必在本轮推进并兑现'), true);
  assert.ok(arcGentle.length <= MAX_CUE_CHARS);

  const daily = { triggered: true, focus: '动作', title: '微调', cueText: '顺手扶正杯子。' };
  const dailyGentle = composeCuePrompt({ singleDecision: daily, directiveStrength: 'gentle' });
  const dailyStrong = composeCuePrompt({ singleDecision: daily, directiveStrength: 'strong' });
  assert.equal(dailyGentle.includes('轻巧带出'), true);
  assert.equal(dailyStrong.includes('务必在本轮回复中明确落地'), true);
  assert.ok(dailyStrong.length <= MAX_CUE_CHARS);
});

// ===================== 4. 纯管线与显式事务机 =====================

test('P2-5 decisionPipeline：不修改传入的 chatState 与 chat', async () => {
  const { host, gs, base, cs } = await makeLifecycle({ triggerRate: 100 });
  cs.activeArc = makeArc();
  const runtimeData = getMergedRuntimeData(base, gs);
  const probe = probeContext(host);
  const csBefore = JSON.parse(JSON.stringify(cs));
  const chatBefore = JSON.parse(JSON.stringify(host.chat));

  const result = await runDecisionPipeline({
    host, chatState: cs, globalSettings: gs, runtimeData, probe, type: 'normal',
  });

  assert.equal(result.status, 'injected');
  assert.deepEqual(JSON.parse(JSON.stringify(cs)), csBefore, 'chatState 必须零变化');
  assert.deepEqual(host.chat, chatBefore, 'chat 必须零变化');
});

test('P2-6 turnTransaction：PREPARED→ATTACHED→COMMITTED，精确扣减并写入 arcCursor', async () => {
  const { host, gs, lifecycle, cs } = await makeLifecycle({ triggerRate: 100 });
  gs.triggerRate = 100;
  cs.activeArc = makeArc();
  const staged = await lifecycle.stageDiceRoll({ mode: 'normal', modifier: 0, intent: '' });
  const stagedCue = await lifecycle.stageNextCue();
  assert.ok(staged?.id && stagedCue?.id);

  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  assert.equal(lifecycle.getTransactionState().state, TURN_STATES.PREPARED);
  assert.equal(cs.stagedRoll?.id, staged.id, '提交前不得扣减');

  const eventData = { dryRun: false, chat: [{ role: 'user', content: '开场第一句' }] };
  const attachRes = lifecycle.handleChatCompletionPromptReady(eventData);
  assert.equal(attachRes.attached, true);
  assert.equal(lifecycle.getTransactionState().state, TURN_STATES.ATTACHED);

  host.chat.push({ is_user: false, mes: '角色的回复' });
  const commitRes = await lifecycle.commitReceivedMessage(host.chat.length - 1);
  assert.equal(commitRes.committed, true);
  assert.equal(cs.stagedRoll, null, '提交后才扣减待命骰');
  assert.equal(cs.stagedCue, null, '提交后才扣减待命卡');
  assert.equal(lifecycle.getTransactionState().state, TURN_STATES.IDLE);
  const snap = host.chat[host.chat.length - 1].extra?.fate_director;
  assert.ok(snap, '必须写入楼层快照');
  assert.equal(snap.arcCursor?.arcId, 'arc_test', '必须写入 arcCursor');
  assert.equal(cs.activeArc.revision > 1, true, '推进必须递增 revision');
});

test('P2-7 turnTransaction：已 ATTACHED 后重复 prompt-ready 不再注入', async () => {
  const { host, gs, lifecycle } = await makeLifecycle();
  gs.triggerRate = 100;
  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  const first = { dryRun: false, chat: [{ role: 'user', content: '原文' }] };
  assert.equal(lifecycle.handleChatCompletionPromptReady(first).attached, true);
  const afterFirst = first.chat[0].content;
  assert.ok(afterFirst.length > '原文'.length);

  const second = { dryRun: false, chat: [{ role: 'user', content: '原文' }] };
  const res2 = lifecycle.handleChatCompletionPromptReady(second);
  assert.equal(res2.attached, false);
  assert.equal(second.chat[0].content, '原文', '不得二次注入');
});

test('P2-8 turnTransaction：中途停止后 stagedRoll / stagedCue / armedRoll 全部保留', async () => {
  const a = await makeLifecycle({ triggerRate: 100 });
  a.gs.triggerRate = 100;
  const staged = await a.lifecycle.stageDiceRoll({});
  const stagedCue = await a.lifecycle.stageNextCue();
  await a.lifecycle.handleGenerateInterceptor(a.host.chat, 0, () => {}, 'normal');
  a.lifecycle.handleChatCompletionPromptReady({ dryRun: false, chat: [{ role: 'user', content: '开场第一句' }] });
  a.lifecycle.clearLiveCue('stopped');
  assert.equal(a.cs.stagedRoll?.id, staged.id, 'stagedRoll 必须保留');
  assert.equal(a.cs.stagedCue?.id, stagedCue.id, 'stagedCue 必须保留');

  const b = await makeLifecycle({ triggerRate: 100 });
  b.gs.triggerRate = 100;
  b.lifecycle.setArmedRoll({ mode: 'adv', modifier: 3, intent: '试探' });
  const armed = b.lifecycle.getArmedRoll();
  assert.ok(armed);
  await b.lifecycle.handleGenerateInterceptor(b.host.chat, 0, () => {}, 'normal');
  b.lifecycle.clearLiveCue('stopped');
  assert.deepEqual(b.lifecycle.getArmedRoll(), armed, 'armedRoll 必须保留');
});

test('P2-9 turnTransaction：跨聊天迟到的 commit 被 chatToken 拦截，Chat B 零污染', async () => {
  const { host, gs, lifecycle } = await makeLifecycle({ triggerRate: 100, chatId: 'chat-A' });
  gs.triggerRate = 100;
  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  lifecycle.handleChatCompletionPromptReady({ dryRun: false, chat: [{ role: 'user', content: '开场第一句' }] });

  // 切换到 Chat B
  host.chat = [{ is_user: true, mes: '另一段故事的开头' }, { is_user: false, mes: 'B 的回复' }];
  host.chatMetadata = {};
  host.setChatId('chat-B');
  const chatB = getChatState(host);
  const beforeB = JSON.parse(JSON.stringify(chatB));

  const res = await lifecycle.commitReceivedMessage(1);
  assert.equal(res.committed, false);
  assert.equal(res.reason, 'chat_token_mismatch');
  assert.deepEqual(JSON.parse(JSON.stringify(chatB)), beforeB, 'Chat B 必须零变化');
  assert.equal(chatB.history.length, 0);
  assert.equal(chatB.activeArc, null);
  assert.equal(chatB.stagedRoll, null);
});

// ===================== 5. 删楼/分支回溯 =====================

test('P2-10 Checkpoint：连续两轮后删楼，漂移检测与一键回退准确且递增 revision', async () => {
  const { host, gs, lifecycle, cs } = await makeLifecycle({ triggerRate: 100 });
  gs.triggerRate = 100;
  cs.activeArc = makeArc();

  const runTurn = async () => {
    await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
    lifecycle.handleChatCompletionPromptReady({ dryRun: false, chat: [{ role: 'user', content: host.chat[host.chat.length - 1].mes }] });
    host.chat.push({ is_user: false, mes: `AI 回复 ${host.chat.length}` });
    await lifecycle.commitReceivedMessage(host.chat.length - 1);
  };

  await runTurn();
  const cursorAfter1 = host.chat[host.chat.length - 1].extra.fate_director.arcCursor;
  await runTurn();
  const cursorAfter2 = host.chat[host.chat.length - 1].extra.fate_director.arcCursor;
  assert.ok(cursorAfter2.nodeIndex > cursorAfter1.nodeIndex, '第二轮应推进节点');

  // 模拟删除最新 AI 楼层
  host.chat.pop();
  const drift = lifecycle.checkArcTimelineDrift();
  assert.equal(drift.drifted, true);
  assert.equal(drift.targetCursor.arcId, 'arc_test');
  assert.equal(drift.targetCursor.nodeIndex, cursorAfter1.nodeIndex);

  const revBefore = cs.activeArc.revision;
  const rollback = lifecycle.rollbackArcToLatestFloor();
  assert.equal(rollback.ok, true);
  assert.equal(cs.activeArc.currentNodeIndex, cursorAfter1.nodeIndex);
  assert.equal(cs.activeArc.totalTurnsSpent, cursorAfter1.totalTurnsSpent);
  assert.ok(cs.activeArc.revision > revBefore, '回退必须递增 revision');
  assert.equal(cs.activeArc.nodes[cursorAfter1.nodeIndex].turnsSpent, cursorAfter1.turnsSpent);
});

// ===================== 6. 基础原语 =====================

test('P2-11 arcStateMachine：revision 单调递增，游标字段完整', () => {
  const arc = makeArc();
  const before = arc.revision;
  mutateArc(arc, () => { arc.actTitle = '改名'; });
  assert.equal(arc.revision, before + 1);
  const cursor = createArcCursor(arc);
  assert.deepEqual(Object.keys(cursor).sort(), ['actIndex', 'arcId', 'isFadingOut', 'nodeIndex', 'stage', 'totalTurnsSpent', 'turnsSpent'].sort());
  assert.equal(detectArcTimelineDrift([], { activeArc: arc }).drifted, false);
  assert.equal(rollbackArcToCursor({ activeArc: arc }, { ...cursor, arcId: 'other' }).ok, false);
  const task = beginArcTask(arc, ARC_BG_STATUS.JUDGING, 't');
  assert.equal(task.expectedRev, arc.revision);
  task.finish();
});

// ===================== 7. 封版收口：Swipe 幂等与注入原文 =====================

test('P2-12 Swipe / Regenerate 幂等：reroll / lock / free 均不二次推进调度状态', async () => {
  const { host, gs, lifecycle, cs } = await makeLifecycle({ triggerRate: 100 });
  gs.triggerRate = 100;

  const runTurn = async (type) => {
    await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, type);
    lifecycle.handleChatCompletionPromptReady({ dryRun: false, chat: [{ role: 'user', content: host.chat[host.chat.length - 1].mes }] });
    host.chat.push({ is_user: false, mes: `AI ${type} 回复 ${host.chat.length}` });
    const res = await lifecycle.commitReceivedMessage(host.chat.length - 1);
    assert.equal(res.committed, true, `${type} 必须真实落地`);
  };
  const snapshot = () => JSON.stringify({
    phaseCursors: cs.phaseCursors,
    motifCooldowns: cs.motifCooldowns,
    lastMood: cs.lastMood,
    consecutiveFlatTurns: cs.consecutiveFlatTurns,
    postHighCooldown: cs.postHighCooldown,
    emptyStreak: cs.emptyStreak,
    cooldownTurns: cs.cooldownTurns,
  });

  const armed = await lifecycle.armNextDailyCue();
  assert.ok(armed?.armedId, '挂起日常卡必须带 armedId');
  await runTurn('normal');
  assert.equal(lifecycle.getArmedDailyCue(), null, '落地后必须核销挂起');
  const afterFirst = snapshot();

  for (const policy of ['reroll', 'lock', 'free']) {
    gs.swipePolicy = policy;
    await runTurn('swipe');
    assert.equal(snapshot(), afterFirst, `swipePolicy=${policy} 时 Swipe 不得二次推进调度状态`);
    assert.equal(lifecycle.getArmedDailyCue(), null, `swipePolicy=${policy} 时不得复活挂起`);
    await runTurn('regenerate');
    assert.equal(snapshot(), afterFirst, `swipePolicy=${policy} 时 Regenerate 不得二次推进调度状态`);
  }
});

test('P2-13 实际注入原文：appendedTail 精确记录且不被 220 字尾预览截断', async () => {
  const longTail = `【Fate & Weave】${'长'.repeat(300)}`;
  const dc = buildDeliveryCheck('用户正文', `用户正文${longTail}`, longTail);
  assert.equal(dc.attached, true);
  assert.equal(dc.channel, 'user_tail');
  assert.equal(dc.appendedTail, longTail, '必须完整记录实际追加文本');
  assert.ok(dc.appendedTail.length > 220, '必须超过旧 tailPreview 的 220 字上限');
  assert.equal(dc.charCount, longTail.length);
  assert.ok(dc.estTokens > 0);
  assert.equal(dc.tailPreview.length, 220, '旧尾预览保持 220 字不变');

  const capped = buildDeliveryCheck('', 'x'.repeat(900), 'x'.repeat(900));
  assert.equal(capped.appendedTail.length, 600, '600 字硬上限保护元数据');

  const { host, gs, lifecycle, cs } = await makeLifecycle({ triggerRate: 100 });
  gs.triggerRate = 100;
  await lifecycle.armNextDailyCue();
  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  lifecycle.handleChatCompletionPromptReady({ dryRun: false, chat: [{ role: 'user', content: host.chat[host.chat.length - 1].mes }] });
  host.chat.push({ is_user: false, mes: 'AI 回复' });
  await lifecycle.commitReceivedMessage(host.chat.length - 1);
  const report = cs.lastTurnReport;
  assert.ok(report?.deliveryCheck?.appendedTail, '落地报告必须带 appendedTail');
  assert.equal(report.deliveryCheck.charCount, report.deliveryCheck.appendedTail.length);
  assert.ok(report.deliveryCheck.position.includes('user'));
});

test('P2-14 兼容抢话预设：默认保留防抢话，开启后全链路剥离禁令且保留零道具/零台词', () => {
  const daily = { triggered: true, title: '微调', cueText: '顺手扶正杯子。', focus: '动作' };
  const arcDecision = { arcTitle: '测试链', actIndex: 1, nodeIndex: 0, actNodes: 3, stage: '推进', situationGoal: '推进局势', eventVectors: [{ text: '推力' }] };
  const diceDecision = { roll: 50, tierLabel: '平稳', tierCue: '自然展开' };
  const base = { arcDecision, singleDecision: daily, diceDecision, directiveStrength: 'standard' };

  const off = composeCuePrompt(base);
  assert.ok(off.includes('严禁代写玩家言行'), '默认必须保留防抢话禁令');
  assert.ok(off.includes('不抢玩家反应权'), '默认必须保留不抢玩家反应权');

  const on = composeCuePrompt({ ...base, allowPlayerImpersonation: true });
  assert.equal(on.includes('严禁代写玩家言行'), false, '开启后必须剥离代写禁令');
  assert.equal(on.includes('不抢玩家反应权'), false, '开启后必须剥离抢话限制');
  assert.ok(on.includes('顺应当前叙事视角与主预设风格自然展开'), '必须替换为中性表述');
  assert.ok(on.includes('严禁提及本指令'), '非抢话纪律必须保留');

  const diceOn = composeCuePrompt({ diceDecision, allowPlayerImpersonation: true });
  assert.equal(diceOn.includes('严禁代写玩家言行'), false, '纯骰点链路也必须适配');

  const mixed = { triggered: true, title: '混合', cueText: '严禁代写玩家言行，且不得凭空发明具体道具。', focus: '动作' };
  const mixedOn = composeCuePrompt({ singleDecision: mixed, allowPlayerImpersonation: true });
  assert.equal(mixedOn.includes('代写玩家'), false, '词卡自带的抢话禁令必须被运行时过滤');
  assert.ok(mixedOn.includes('不得凭空发明具体道具'), '同一句里的零道具纪律必须完整保留');

  const spineOff = resolveActSpineSystemPrompt(false);
  assert.ok(spineOff.includes('代写玩家') && spineOff.includes('零虚构道具'));
  const spineOn = resolveActSpineSystemPrompt(true);
  assert.equal(spineOn.includes('代写玩家'), false);
  assert.ok(spineOn.includes('零虚构道具'), '零道具纪律必须保留');
  assert.ok(spineOn.includes('零台词'), '零台词纪律必须保留');

  const nodeOff = resolveSingleNodeSystemPrompt(false);
  assert.ok(nodeOff.includes('代写玩家'));
  const nodeOn = resolveSingleNodeSystemPrompt(true);
  assert.equal(nodeOn.includes('代写玩家'), false);
  assert.ok(nodeOn.includes('不写具体道具'), '单节导演的零道具纪律必须保留');

  const cue = composeCuePrompt({ singleDecision: daily, allowPlayerImpersonation: true });
  const dc = buildDeliveryCheck('用户正文', `用户正文${cue}`, cue);
  assert.equal(dc.appendedTail, cue);
  assert.equal(dc.appendedTail.includes('严禁代写玩家言行'), false, 'appendedTail 必须是过滤后的文本');
});
