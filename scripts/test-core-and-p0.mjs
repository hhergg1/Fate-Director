import test from 'node:test';
import assert from 'node:assert/strict';

import { getGlobalSettings, getChatState, exportEngineConfig, validateAndImportConfig } from '../src/storage.js';
import { loadBaseData, getMergedRuntimeData } from '../src/dataLoader.js';
import { createLifecycleController } from '../src/lifecycle.js';
import { probeContext } from '../src/contextProbe.js';
import { cleanMessageText } from '../src/storyArcContext.js';
import { scoreCandidates, getDecisionConfig } from '../src/decisionGateway.js';
import { testWriterConnection } from '../src/storyArcEngine.js';
import { composeCuePrompt } from '../src/promptComposer.js';
import { MAX_CUE_WITH_DICE_CHARS } from '../src/constants.js';
import { migrateGlobalSettings, migrateChatState, SCHEMA_VERSION } from '../src/core/schema.js';
import {
  getGlobalSettings as getStoreGlobal,
  getChatState as getStoreChat,
  getEphemeralState,
  setEphemeralState,
  resetEphemeralState,
} from '../src/core/store.js';
import { postJsonWithProxy, TransportError } from '../src/core/transport.js';
import { recordDiagnostic, getDiagnostics, clearDiagnostics, MAX_DIAGNOSTICS } from '../src/core/diagnostics.js';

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
  // 显式 /score 端点 = 旧版打分网关：保留协议探测/候选数组载荷的旧链路语义。
  gs.decision = { ...gs.decision, enabled: true, baseUrl: 'https://decision.test/v1/score', protocol: 'state', model: 'm' };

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
  gs.decision = { ...gs.decision, enabled: true, baseUrl: 'https://d1.test/v1/score', protocol: 'auto', model: 'm' };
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

    gs.decision.baseUrl = 'https://d2.test/v1/score';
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

test('CORE-9 v2→v3 设置迁移：swipePolicy / customDials / 死字段 / 幂等', () => {
  const combos = [
    [{ swipeLock: true, rerollOnSwipe: false }, 'lock'],
    [{ swipeLock: false, rerollOnSwipe: false }, 'free'],
    [{ swipeLock: true, rerollOnSwipe: true }, 'reroll'],
    [{ swipeLock: false, rerollOnSwipe: true }, 'reroll'],
  ];
  for (const [legacy, expected] of combos) {
    const migrated = migrateGlobalSettings({ version: 2, ...legacy });
    assert.equal(migrated.swipePolicy, expected, JSON.stringify(legacy));
  }

  const raw = {
    version: 2,
    swipeLock: true,
    rerollOnSwipe: false,
    arcFlavor: 'subversive',
    arcOpenReviewAfterCreate: true,
    favoritePresets: [{ id: 'x' }],
    customDials: {
      custom_a: { id: 'custom_a', name: '来自旧 customDials', tiers: [{ min: 1, max: 100, label: 'a' }] },
      custom_c: { id: 'custom_c', name: 'C', tiers: [{ min: 1, max: 100, label: 'c' }] },
    },
    customDiceScales: { custom_a: { id: 'custom_a', name: '已存在，优先保留' } },
    writerApi: { apiKey: 'k', timeoutMs: 30000, timeoutMigratedV2: true },
    architect: { maxTokens: 1800, maxTokensMigrated: true },
  };
  const migrated = migrateGlobalSettings(raw);
  assert.equal(migrated.version, SCHEMA_VERSION);
  assert.equal(migrated.swipePolicy, 'lock');
  assert.equal(migrated.customDiceScales.custom_a.name, '已存在，优先保留');
  assert.equal(migrated.customDiceScales.custom_c.name, 'C');
  assert.equal(migrated.customDials, undefined);
  assert.equal(migrated.arcFlavor, undefined);
  assert.equal(migrated.arcOpenReviewAfterCreate, undefined);
  assert.equal(migrated.favoritePresets, undefined);
  assert.equal(migrated.writerApi.timeoutMigratedV2, undefined);
  assert.equal(migrated.architect.maxTokensMigrated, undefined);
  assert.equal(migrated.arcNodeMaxTurns, 0);
  assert.equal(migrated.writerApi.timeoutMs, 90000);

  assert.deepEqual(migrateGlobalSettings(migrated), migrated, '全局迁移必须严格幂等');

  const chatRaw = {
    version: 2,
    arcCreationStatus: { active: true },
    blocks: { life_friction: 'x2' },
    activeArc: {
      arcId: 'a1',
      plannedTurns: 10,
      actIndex: 2,
      realHooks: [],
      usedEventIds: [],
      nodes: [{ stage: '起势', status: 'ready', eventVectors: [{ id: 'v1' }], situationGoal: 'g', exitCriteria: 'e' }],
    },
  };
  const chatMigrated = migrateChatState(chatRaw);
  assert.equal(chatMigrated.version, SCHEMA_VERSION);
  assert.equal(chatMigrated.arcCreationStatus, undefined);
  assert.equal(chatMigrated.blocks.life_friction, 'x2');
  assert.equal(chatMigrated.blocks.world_alive, 'x1', '缺失积木补默认');
  assert.equal(chatMigrated.activeArc.totalTurns, 10);
  assert.equal(chatMigrated.activeArc.nodes[0].index, 1);
  const chatClone = JSON.parse(JSON.stringify(chatMigrated));
  assert.deepEqual(migrateChatState(chatClone), chatMigrated, '聊天迁移必须幂等');
});

test('CORE-10 store 缓存只迁移一次，arcCreationStatus 仅存瞬时状态', () => {
  const host = createMockHost();
  const gs1 = getStoreGlobal(host);
  const gs2 = getStoreGlobal(host);
  assert.equal(gs1, gs2, '全局设置必须缓存同一引用');

  // 若再次迁移，version 会被改写为 3 且 swipeLock 会被剔除；缓存命中则应原样保留。
  gs1.version = 2;
  gs1.swipeLock = false;
  const gs3 = getStoreGlobal(host);
  assert.equal(gs3.version, 2, '不得重复执行迁移');
  assert.equal(gs3.swipeLock, false);
  delete gs3.swipeLock;
  gs3.version = SCHEMA_VERSION;

  const cs1 = getStoreChat(host);
  assert.equal(cs1, getStoreChat(host), '聊天状态必须缓存同一引用');

  setEphemeralState('arcCreationStatus', { active: true, phaseText: 'x' });
  assert.equal(getEphemeralState('arcCreationStatus').active, true);
  assert.equal(host.chatMetadata.fate_director.arcCreationStatus, undefined, '瞬时状态不得写入元数据');
  resetEphemeralState();
  assert.equal(getEphemeralState('arcCreationStatus'), null);
});

test('CORE-11 transport：CORS 回退附 CSRF、超时归一、决策网关可用 /proxy/', async () => {
  const host = createMockHost();
  const calls = [];
  const corsFetch = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers });
    if (String(url).startsWith('https://')) throw new TypeError('Failed to fetch');
    return { ok: true, status: 200, async json() { return { ok: 1 }; }, async text() { return ''; } };
  };
  const out = await postJsonWithProxy({
    url: 'https://api.example.com/v1/chat',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
    timeoutMs: 1000,
    host,
    fetchImpl: corsFetch,
  });
  assert.equal(out.viaProxy, true);
  assert.equal(calls[1].url, `/proxy/${encodeURIComponent('https://api.example.com/v1/chat')}`);
  assert.equal(calls[1].headers['X-CSRF-Token'], 'csrf-test');

  const hangingFetch = (url, init) => new Promise((resolve, reject) => {
    init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  });
  await assert.rejects(
    () => postJsonWithProxy({ url: 'https://api.example.com/v1/chat', headers: {}, body: '{}', timeoutMs: 30, fetchImpl: hangingFetch }),
    (err) => err instanceof TransportError && err.code === 'TIMEOUT',
  );

  const gs = getGlobalSettings(host);
  gs.decision = { ...gs.decision, enabled: true, protocol: 'auto', baseUrl: 'https://decision.example/v1/score', model: 'm' };
  const decisionCalls = [];
  const decisionFetch = async (url) => {
    decisionCalls.push(String(url));
    if (String(url).startsWith('https://')) throw new TypeError('Failed to fetch');
    return { ok: true, status: 200, async json() { return { scores: [0.7, 0.2] }; }, async text() { return ''; } };
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = decisionFetch;
  try {
    const res = await scoreCandidates({ items: [{ text: 'a' }, { text: 'b' }], state: 's', instructions: 'i', globalSettings: gs, host });
    assert.deepEqual(res.scores, [0.7, 0.2]);
    assert.equal(decisionCalls.filter((u) => u.startsWith('/proxy/')).length, 1, '决策网关必须能走 /proxy/');
    assert.equal(decisionCalls.length, 2, '一次直连失败 + 一次代理成功，且复用探测分数');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('CORE-12 diagnostics 环形缓冲严格限长 50 且可读取/清空', () => {
  clearDiagnostics();
  assert.equal(getDiagnostics().length, 0);
  for (let i = 0; i < 60; i += 1) {
    recordDiagnostic({ scope: 'test', code: `C${i}`, message: `msg-${i}` });
  }
  const all = getDiagnostics();
  assert.equal(all.length, MAX_DIAGNOSTICS);
  assert.equal(all.length, 50);
  assert.equal(all[0].code, 'C10');
  assert.equal(all[49].code, 'C59');
  const last5 = getDiagnostics(5);
  assert.equal(last5.length, 5);
  assert.equal(last5[4].code, 'C59');
  clearDiagnostics();
  assert.equal(getDiagnostics().length, 0);
});

test('CORE-13 promptComposer：directiveStrength 对故事链生效且纪律尾注只出现一次', () => {
  const arcDecision = {
    actIndex: 1,
    nodeIndex: 0,
    actNodes: 4,
    stage: '起势',
    situationGoal: '把局势推向公开对峙',
    eventVectors: [{ text: '信息差扩大' }],
    exitCriteria: '双方摊牌',
  };

  // 单故事链：强度尾巴必须可见且随档位变化。
  const arcGentle = composeCuePrompt({ arcDecision, directiveStrength: 'gentle' });
  const arcStrong = composeCuePrompt({ arcDecision, directiveStrength: 'strong' });
  assert.notEqual(arcGentle, arcStrong);
  assert.equal(arcGentle.includes('柔和融入'), true);
  assert.equal(arcStrong.includes('务必在本轮推进并兑现'), true);
  assert.ok(arcGentle.length <= 260);

  // 三引擎同发：纪律句只能收口一次，且总长不超硬上限。
  const singleDecision = { triggered: true, focus: '眼神', title: '试探', cueText: '把情绪压进一句轻描淡写的反问里。' };
  const diceDecision = { roll: 88, tierLabel: '神来之笔', tierCue: '出现戏剧性转机。', anomaly: '微光×铃响' };
  for (const strength of ['gentle', 'standard', 'strong']) {
    const cue = composeCuePrompt({ arcDecision, singleDecision, diceDecision, directiveStrength: strength });
    assert.equal((cue.match(/严禁提及/g) || []).length, 1, `纪律句只能出现一次（${strength}）`);
    assert.equal((cue.match(/代写玩家/g) || []).length, 1);
    assert.ok(cue.length <= MAX_CUE_WITH_DICE_CHARS);
  }
});

test('CORE-14 chat_metadata 快照字段超长时兜底裁剪：保留核心结构、限制体积且幂等', () => {
  const byteLen = (value) => new TextEncoder().encode(JSON.stringify(value)).length;
  const hugeText = '长'.repeat(3000);
  const hugeList = Array.from({ length: 40 }, (_, i) => ({ id: `c${i}`, text: hugeText, score: i }));
  const raw = {
    version: 3,
    stagedCue: { id: 'staged-1', title: '待命卡', cueText: hugeText, candidates: hugeList },
    lastTurnReport: { status: 'injected', timestamp: 123, rawCue: hugeText, dailyDecisionMeta: { entries: hugeList } },
    lastTurnLock: { userHash: 'h1', decision: { cueText: hugeText, singleDecision: { cardId: 'card-1', entries: hugeList } } },
    activeArc: {
      plannedTurns: 10,
      nodes: [{ eventVectors: [{ id: 'v1' }], situationGoal: 'g', exitCriteria: 'e' }],
      debug: { lastRawPreview: hugeText, lastError: 'x'.repeat(2000) },
    },
  };
  const migrated = migrateChatState(raw);
  for (const key of ['stagedCue', 'lastTurnReport', 'lastTurnLock']) {
    assert.ok(migrated[key], `${key} 不应被整体丢弃`);
    assert.ok(byteLen(migrated[key]) <= 4096, `${key} 必须裁剪到 4KB 内（实际 ${byteLen(migrated[key])}）`);
  }
  assert.equal(migrated.stagedCue.id, 'staged-1');
  assert.equal(migrated.lastTurnReport.status, 'injected');
  assert.equal(migrated.lastTurnLock.userHash, 'h1');
  assert.ok(migrated.activeArc.debug);
  assert.ok(byteLen(migrated.activeArc.debug) <= 4096, 'arc.debug 必须裁剪到 4KB 内');
  assert.ok(migrated.activeArc.debug.lastError.length > 0, 'arc.debug 核心错误信息必须保留');

  const clone = JSON.parse(JSON.stringify(migrated));
  assert.deepEqual(migrateChatState(clone), migrated, '裁剪后再次迁移必须幂等');
});

test('CORE-15 allowPlayerImpersonation：默认关闭、旧档迁移、导入导出与非法值回落', () => {
  const host = createMockHost();
  const defaults = getGlobalSettings(host);
  assert.equal(defaults.allowPlayerImpersonation, false, '默认必须关闭，旧行为 100% 不变');
  assert.equal(migrateGlobalSettings({ version: 2, triggerRate: 50 }).allowPlayerImpersonation, false, '旧档必须迁移为关闭');
  assert.equal(migrateGlobalSettings({ allowPlayerImpersonation: true }).allowPlayerImpersonation, true);
  assert.equal(migrateGlobalSettings({ allowPlayerImpersonation: 'yes' }).allowPlayerImpersonation, false, '非布尔值必须回落默认');
  assert.equal(migrateGlobalSettings({ allowPlayerImpersonation: 1 }).allowPlayerImpersonation, false);

  defaults.allowPlayerImpersonation = true;
  const exported = exportEngineConfig(defaults);
  assert.equal(exported.config.allowPlayerImpersonation, true, '非敏感设置必须随配置导出');
  const imported = validateAndImportConfig(JSON.stringify(exported), getGlobalSettings(createMockHost()));
  assert.equal(imported.ok, true);
  assert.equal(imported.merged.allowPlayerImpersonation, true, '导入后必须保留');
});
