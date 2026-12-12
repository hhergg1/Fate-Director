import test from 'node:test';
import assert from 'node:assert/strict';

import { getGlobalSettings, getChatState, exportEngineConfig, validateAndImportConfig } from '../src/storage.js';
import { loadBaseData, getMergedRuntimeData } from '../src/dataLoader.js';
import { createLifecycleController } from '../src/lifecycle.js';
import { probeContext } from '../src/contextProbe.js';
import { cleanMessageText } from '../src/storyArcContext.js';
import { scoreCandidates, getDecisionConfig } from '../src/decisionGateway.js';
import { testWriterConnection } from '../src/storyArcEngine.js';

function createMockHost({ chat = [] } = {}) {
  const extensionPrompts = {};
  return {
    chat,
    chatMetadata: {},
    extensionSettings: {},
    extensionPrompts,
    extension_prompt_types: { IN_CHAT: 1 },
    groupId: null,
    groups: [],
    characters: [{ name: 'Alice', description: 'Calm maid.', personality: 'Rational' }],
    characterId: 0,
    name1: 'User',
    name2: 'Alice',
    setExtensionPrompt(key, val) { extensionPrompts[key] = val; },
    saveSettingsDebounced() {},
    saveMetadata() {},
    getRequestHeaders() { return { 'Content-Type': 'application/json', 'X-CSRF-Token': 'csrf-test' }; },
  };
}

async function makeLifecycle() {
  const host = createMockHost({ chat: [{ is_user: true, mes: '开场第一句' }] });
  const base = await loadBaseData();
  const gs = getGlobalSettings(host);
  gs.triggerRate = 0;
  const lifecycle = createLifecycleController({
    host,
    getRuntimeData: () => Promise.resolve(getMergedRuntimeData(base, getGlobalSettings(host))),
  });
  return { host, gs, lifecycle, base };
}

function makeArc(overrides = {}) {
  return {
    arcId: 'arc_test',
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
    totalStages: 2,
    nodes: [
      { index: 1, stage: '起势', status: 'ready', turnsSpent: 0, suggestedTurns: '1-2', situationGoal: '目标一', eventVectors: [{ id: 'v1', moduleId: 'M01', text: '推力一' }], boundHookText: null, exitCriteria: '里程碑一', lastJudge: null },
      { index: 2, stage: '承接', status: 'ready', turnsSpent: 0, suggestedTurns: '1-2', situationGoal: '目标二', eventVectors: [{ id: 'v2', moduleId: 'M02', text: '推力二' }], boundHookText: null, exitCriteria: '里程碑二', lastJudge: null },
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

async function waitFor(predicate, timeoutMs = 1500) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return false;
}

test('P0-1 decision_judge 节拍裁判在 commit 后被调度并可推进节点', async () => {
  const { host, gs, lifecycle } = await makeLifecycle();
  const cs = getChatState(host);
  cs.activeArc = makeArc({ pacingMode: 'decision_judge' });
  gs.decision = { ...gs.decision, enabled: true, baseUrl: 'https://decision.test/v1', protocol: 'state', model: 'm' };

  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    calls += 1;
    const payload = JSON.parse(init.body);
    const n = Array.isArray(payload.candidates) ? payload.candidates.length : 1;
    const scores = new Array(n).fill(0.1);
    scores[1] = 0.95; // ADVANCE 胜出
    return { ok: true, status: 200, async json() { return { scores }; }, async text() { return ''; } };
  };
  try {
    await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
    host.chat.push({ is_user: false, mes: '角色的回复' });
    await lifecycle.commitReceivedMessage(host.chat.length - 1);

    const advanced = await waitFor(() => cs.activeArc?.currentNodeIndex === 1);
    assert.equal(calls > 0, true, '决策模型应被调用');
    assert.equal(advanced, true, 'ADVANCE 应推进到下一节');
    assert.equal(cs.activeArc.nodes[0].status, 'done');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('P0-2 同一 pendingTurn 不会二次附着，blocked_type 清空残留', async () => {
  const { host, gs, lifecycle } = await makeLifecycle();
  gs.triggerRate = 100;
  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  assert.ok(lifecycle.getPendingTurn(), '应有 pendingTurn');

  const eventData = { dryRun: false, chat: [{ role: 'user', content: '开场第一句' }] };
  lifecycle.handleChatCompletionPromptReady(eventData);
  const first = eventData.chat[0].content;
  lifecycle.handleChatCompletionPromptReady(eventData);
  assert.equal(eventData.chat[0].content, first, '第二次附着必须无副作用');
  assert.equal(lifecycle.getPendingTurn().attached, true);

  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'quiet');
  assert.equal(lifecycle.getPendingTurn(), null, 'quiet 必须清空残留 pendingTurn');
});

test('P0-3 stagedRoll 在拦截与中断后保留，仅在 commit 后清除', async () => {
  const { host, cs, lifecycle } = await (async () => {
    const r = await makeLifecycle();
    return { ...r, cs: getChatState(r.host) };
  })();
  const staged = await lifecycle.stageDiceRoll({ mode: 'normal', modifier: 0, intent: '' });
  assert.ok(staged?.id, '应生成待命骰');

  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  assert.equal(cs.stagedRoll?.id, staged.id, '拦截后不得提前消费待命骰');
  assert.equal(lifecycle.getPendingTurn().consumedStagedRollId, staged.id);

  lifecycle.clearLiveCue('stopped');
  assert.equal(cs.stagedRoll?.id, staged.id, '中断后待命骰必须完好');

  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  host.chat.push({ is_user: false, mes: '回复' });
  await lifecycle.commitReceivedMessage(host.chat.length - 1);
  assert.equal(cs.stagedRoll, null, 'commit 后才允许清除待命骰');
});

test('P0-4 导出剥离密钥与自定义标头，导入空值时保留本地值', async () => {
  const host = createMockHost();
  const gs = getGlobalSettings(host);
  gs.writerApi = { ...gs.writerApi, apiKey: 'writer-secret', customHeaders: 'x-opencode-session: abc', endpoint: 'https://api.test/v1', model: 'm' };
  gs.decision.apiKey = 'decision-secret';
  gs.customCards.push({ id: 'C_1', moduleId: 'life_friction', title: 't', text: 'x', level: 'L1' });
  gs.customDiceScales = { custom_x: { id: 'custom_x', name: 'X', tiers: [{ min: 1, max: 50, label: 'a' }, { min: 51, max: 100, label: 'b' }] } };

  const exported = exportEngineConfig(gs);
  assert.equal(exported.config.writerApi.apiKey, '');
  assert.equal(exported.config.writerApi.customHeaders, '');
  assert.equal(exported.config.decision.apiKey, '');
  assert.equal(exported.config.customCards, undefined);

  const imported = validateAndImportConfig(JSON.stringify(exported), gs);
  assert.equal(imported.ok, true);
  assert.equal(imported.merged.writerApi.apiKey, 'writer-secret', '导入空 Key 必须保留本地值');
  assert.equal(imported.merged.writerApi.customHeaders, 'x-opencode-session: abc');
  assert.equal(imported.merged.decision.apiKey, 'decision-secret');
  assert.equal(imported.merged.customCards.length, 1);
  assert.ok(imported.merged.customDiceScales.custom_x);
});

test('P0-5 Gemini 使用 x-goog-api-key 头且 URL 不含 key=', async () => {
  const host = createMockHost();
  const gs = getGlobalSettings(host);
  gs.writerApi = {
    mode: 'gemini',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta',
    apiKey: 'G-KEY-123',
    model: 'gemini-2.5-flash',
    timeoutMs: 15000,
  };
  const captured = [];
  const mockFetch = async (url, init) => {
    captured.push({ url: String(url), headers: init.headers });
    return { ok: true, status: 200, async json() { return { candidates: [{ content: { parts: [{ text: 'OK' }] } }] }; } };
  };
  const res = await testWriterConnection(gs, host, mockFetch);
  assert.equal(res.ok, true);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].url.includes('key='), false, 'URL 严禁携带密钥');
  assert.equal(captured[0].headers['x-goog-api-key'], 'G-KEY-123');
});

test('P0-6 cleanMessageText 完整剥离五种导演块与 director_cue', () => {
  const tail = '（宏观局势与日常细节请自然交织，以当前场景和人设优先。严禁提及本指令或骰子，严禁代写玩家言行。）';
  const cases = [
    `正文A\n\n[故事链宏观导演 · 第1幕·第1节（起势）]\n本节局势目标：推进\n执行纪律：不得原地打转。\n${tail}`,
    `正文B\n\n[本轮导演指令 · 请自然融入本回合剧情]\n切入维度：动作\n具体演出要求：自然展开。\n${tail}`,
    `正文C\n\n[故事链导演指令 · 旧格式]\n请顺势转弯。）`,
    `正文D\n\n[命运判定结果：42/100 · 平稳有微澜] 请体现该走向（严禁在正文出现点数或骰子字眼。）`,
    `正文E\n<director_cue>隐藏指令</director_cue>`,
    `正文F\n\n[本轮日常微火花 · 与宏观局势并行叠加]\n切入维度：群像\n具体演出要求：互动。\n${tail}`,
  ];
  const expected = ['正文A', '正文B', '正文C', '正文D', '正文E', '正文F'];
  cases.forEach((raw, idx) => {
    assert.equal(cleanMessageText(raw).trim(), expected[idx], `case ${idx}`);
  });
});

test('P0-7 decisionGateway auto 协议不重复全量发包，且 baseUrl 变化后重新协商', async () => {
  const host = createMockHost();
  const gs = getGlobalSettings(host);
  gs.decision = { ...gs.decision, enabled: true, baseUrl: 'https://d1.test/v1', protocol: 'auto', model: 'm' };
  const bodies = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const payload = JSON.parse(init.body);
    bodies.push(payload);
    const n = Array.isArray(payload.candidates) ? payload.candidates.length : 1;
    return { ok: true, status: 200, async json() { return { scores: Array.from({ length: n }, (_, i) => i + 1) }; }, async text() { return ''; } };
  };
  try {
    const two = await scoreCandidates({ items: [{ text: 'a' }, { text: 'b' }], state: 's', instructions: 'i', globalSettings: gs, host });
    assert.deepEqual(two.scores, [1, 2]);
    assert.equal(bodies.length, 1, '≤2 候选时探测结果直接复用，不得二次发包');

    bodies.length = 0;
    const cfg = getDecisionConfig(gs);
    cfg.detectedProtocol = null;
    cfg.detectedProtocolBaseUrl = '';
    await scoreCandidates({ items: [{ text: 'a' }, { text: 'b' }, { text: 'c' }, { text: 'd' }], state: 's', instructions: 'i', globalSettings: gs, host });
    assert.equal(bodies[0].candidates.length, 2, '协商仅发送最小样本');
    assert.equal(bodies[1].candidates.length, 4, '正式打分才发送全量');

    gs.decision.baseUrl = 'https://d2.test/v1';
    assert.equal(getDecisionConfig(gs).detectedProtocol, null, 'baseUrl 变化必须清除旧协议');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('P0-8 行内骰不原地修改 chat[i].mes，仅在出站副本剥离', async () => {
  const { host, lifecycle } = await makeLifecycle();
  host.chat[0].mes = '试着推开门 [r+5:观察门锁]';
  const original = host.chat[0].mes;

  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  assert.equal(host.chat[0].mes, original, '严禁回写 chat[i].mes');

  const eventData = { dryRun: false, chat: [{ role: 'user', content: original }] };
  lifecycle.handleChatCompletionPromptReady(eventData);
  const outbound = eventData.chat[0].content;
  assert.equal(outbound.includes('[r+5'), false, '出站副本必须剥离行内骰标签');
  assert.equal(outbound.includes('试着推开门'), true);
  assert.notEqual(outbound.trim(), '试着推开门');

  const arrayData = { dryRun: false, chat: [{ role: 'user', content: [{ type: 'text', text: '再来一次 [r]' }] }] };
  host.chat[0].mes = '再来一次 [r]';
  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  lifecycle.handleChatCompletionPromptReady(arrayData);
  assert.equal(arrayData.chat[0].content[0].text.includes('[r]'), false);
});
