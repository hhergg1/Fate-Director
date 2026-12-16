/**
 * 发布前加固回归：决策适配器接通运行时、Key 门控、预算/重试、
 * 生命周期瞬态清理与拦截器竞态、损坏 activeArc、刻度空洞。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { getGlobalSettings, getChatState } from '../src/storage.js';
import { loadBaseData, getMergedRuntimeData } from '../src/dataLoader.js';
import { createLifecycleController } from '../src/lifecycle.js';
import { probeContext } from '../src/contextProbe.js';
import {
  clearDecisionFailureCooldown,
  isDecisionAvailable,
  scoreCandidates,
  shouldUseDecisionAdapter,
} from '../src/decisionGateway.js';
import { callDecisionModel, truncateStateForProvider } from '../src/decisionAdapter.js';
import { normalizeActiveArc } from '../src/core/schema.js';
import { invalidateChatStateCache } from '../src/core/store.js';
import { EXT_KEY } from '../src/constants.js';
import { rollWithScale } from '../src/diceEngine.js';
import { planSingleTurnSmart } from '../src/singleTurnEngine.js';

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

async function makeLifecycle() {
  const host = createMockHost();
  const base = await loadBaseData();
  const gs = getGlobalSettings(host);
  const lifecycle = createLifecycleController({
    host,
    getRuntimeData: () => Promise.resolve(getMergedRuntimeData(base, gs)),
  });
  return { host, gs, base, lifecycle, cs: getChatState(host) };
}

const waitFor = async (predicate, timeoutMs = 1500) => {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return false;
};

const okJson = (payload, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  async json() { return payload; },
  async text() { return ''; },
});

// ===================== 1. 三协议适配器接通运行时 =====================

test('H1-1 systemone 渠道：state + noul 题走 /v1/systemone，绝不请求 /score', async () => {
  clearDecisionFailureCooldown();
  const host = createMockHost();
  const gs = getGlobalSettings(host);
  gs.decision = {
    ...gs.decision,
    enabled: true,
    providerId: 'subq',
    apiKeysByProvider: { subq: 'key-subq' },
    modelsByProvider: { subq: 'subq-snap-1.3' },
    baseUrl: 'https://api.subq.ai/v1/systemone',
  };
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
    return okJson({
      answers: { cand_0: { noul: 0.8 }, cand_1: { noul: 0.2 }, cand_2: { noul: 0.5 } },
      usage: { input_tokens: 10, output_tokens: 3 },
    });
  };

  const res = await scoreCandidates({
    items: [{ text: 'a' }, { text: 'b' }, { text: 'c' }],
    state: '雨夜的便利店，旧友重逢',
    instructions: '筛选适合织入的微事件',
    globalSettings: gs,
    fetchImpl,
    host,
  });

  assert.deepEqual(res.scores, [0.8, 0.2, 0.5], '必须保持原始顺序');
  assert.equal(res.protocolUsed, 'systemone');
  assert.equal(res.supportsSilenceGate, true);
  assert.equal(calls.length, 1, '单批渠道只发一次请求');
  assert.ok(calls[0].url.endsWith('/v1/systemone'), calls[0].url);
  assert.equal(calls[0].url.includes('/score'), false, '严禁再拼 /score');
  assert.equal(calls[0].body.state, '雨夜的便利店，旧友重逢');
  assert.equal(calls[0].body.questions.cand_0.type, 'noul');
  assert.match(calls[0].body.questions.cand_0.instructions, /闲聊|无关/, '必须写明闲聊/无关的负例边界');
  assert.equal(calls[0].headers.Authorization, 'Bearer key-subq');
});

test('H1-2 gemini 渠道：x-goog-api-key + input 字符串，且绝不发 Authorization', async () => {
  clearDecisionFailureCooldown();
  const host = createMockHost();
  const gs = getGlobalSettings(host);
  gs.decision = {
    ...gs.decision,
    enabled: true,
    providerId: 'gemini',
    apiKeysByProvider: { gemini: 'g-key' },
    modelsByProvider: { gemini: 'gemini-decision-1' },
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/decisions',
  };
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
    return okJson({ answers: { cand_0: { noul: 0.6 }, cand_1: { noul: 0.1 } }, usage: {} });
  };

  const res = await scoreCandidates({
    items: [{ text: 'a' }, { text: 'b' }],
    state: '场景上下文',
    instructions: '筛选',
    globalSettings: gs,
    fetchImpl,
    host,
  });

  assert.deepEqual(res.scores, [0.6, 0.1]);
  assert.equal(res.protocolUsed, 'gemini_decisions');
  assert.ok(calls[0].url.endsWith('/v1beta/decisions'));
  assert.equal(calls[0].headers['x-goog-api-key'], 'g-key');
  assert.equal(calls[0].headers.Authorization, undefined, 'Gemini 严禁 Bearer');
  assert.equal(calls[0].body.input, '场景上下文');
  assert.equal(typeof calls[0].body.questions.cand_0, 'object');
});

test('H1-3 openai 渠道：predicate 数组 + 单题 refusal 降为 0 且不影响其他候选', async () => {
  clearDecisionFailureCooldown();
  const host = createMockHost();
  const gs = getGlobalSettings(host);
  gs.decision = {
    ...gs.decision,
    enabled: true,
    providerId: 'openai',
    apiKeysByProvider: { openai: 'o-key' },
    modelsByProvider: { openai: 'gpt-6-luna' },
    baseUrl: 'https://api.openai.com/v1/decisions',
  };
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    return okJson({
      answers: [
        { name: 'cand_0', type: 'predicate', probability: 0.9 },
        { name: 'cand_1', type: 'refusal' },
        { name: 'cand_2', type: 'predicate', probability: 0.4 },
      ],
      usage: {},
    });
  };

  const res = await scoreCandidates({
    items: [{ text: 'a' }, { text: 'b' }, { text: 'c' }],
    state: 'ctx',
    instructions: '筛选',
    globalSettings: gs,
    fetchImpl,
    host,
  });

  assert.deepEqual(res.scores, [0.9, 0, 0.4], 'refusal 只影响该题');
  assert.equal(res.protocolUsed, 'openai_decisions');
  assert.ok(Array.isArray(calls[0].body.questions));
  assert.equal(calls[0].body.questions[0].type, 'predicate');
  assert.equal(calls[0].body.questions[0].name, 'cand_0');
});

test('H1-4 严格按渠道单批上限分批，并按原始顺序拼接', async () => {
  clearDecisionFailureCooldown();
  const host = createMockHost();
  const gs = getGlobalSettings(host);
  gs.decision = {
    ...gs.decision,
    enabled: true,
    providerId: 'nace',
    apiKeysByProvider: { nace: 'n-key' },
    modelsByProvider: { nace: 'drex-max-v1.2' },
    minIntervalMs: 0,
  };
  const items = Array.from({ length: 61 }, (_, i) => ({ text: `候选${i}` }));
  const batchSizes = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    const ids = Object.keys(body.questions);
    batchSizes.push(ids.length);
    const answers = {};
    for (const id of ids) {
      const idx = Number(id.replace('cand_', ''));
      answers[id] = { noul: idx / 100 };
    }
    return okJson({ answers, usage: {} });
  };

  const res = await scoreCandidates({
    items,
    state: 'ctx',
    instructions: '筛选',
    globalSettings: gs,
    fetchImpl,
    host,
  });

  assert.equal(items.length, 61);
  assert.equal(batchSizes.length, 2, '61 题必须拆成 2 批（60 + 1）');
  assert.deepEqual(batchSizes, [60, 1]);
  assert.equal(res.scores.length, 61);
  res.scores.forEach((score, i) => assert.equal(score, i / 100, `第 ${i} 项顺序错位`));
});

test('H1-5 路由判定：内置渠道走适配器，旧式 /score 自定义网关保留旧链路', () => {
  assert.equal(shouldUseDecisionAdapter({ providerId: 'subq' }), true);
  assert.equal(shouldUseDecisionAdapter({ providerId: 'gemini' }), true);
  assert.equal(shouldUseDecisionAdapter({ providerId: 'ollama' }), true);
  assert.equal(shouldUseDecisionAdapter({ providerId: 'custom', baseUrl: 'https://my.proxy/v1' }), true);
  assert.equal(shouldUseDecisionAdapter({ providerId: 'custom', baseUrl: 'https://my.proxy/v1/score' }), false);
  assert.equal(shouldUseDecisionAdapter({ providerId: 'custom', baseUrl: 'https://my.proxy/v1/rerank' }), false);
});

// ===================== 2. Key 门控与预算 =====================

test('H4-1 缺 Key 时 isDecisionAvailable=false 且零网络请求；免 Key 渠道不被误伤', async () => {
  clearDecisionFailureCooldown();
  const host = createMockHost();
  const gs = getGlobalSettings(host);
  gs.dailySelectorMode = 'decision';
  gs.decision = {
    ...gs.decision,
    enabled: true,
    providerId: 'subq',
    apiKey: '',
    apiKeysByProvider: {},
    baseUrl: 'https://api.subq.ai/v1/systemone',
  };
  assert.equal(isDecisionAvailable(gs), false, '缺 Key 必须判为不可用');

  const base = await loadBaseData();
  const runtimeData = getMergedRuntimeData(base, gs);
  let fetchCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    return okJson({});
  };
  try {
    const res = await planSingleTurnSmart(getChatState(host), gs, runtimeData, probeContext(host), { host });
    assert.equal(fetchCalls, 0, '缺 Key 时绝不允许发出任何请求');
    assert.notEqual(res?.decisionMeta?.source, 'decision');
  } finally {
    globalThis.fetch = originalFetch;
  }

  gs.decision = { ...gs.decision, providerId: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1/systemone' };
  assert.equal(isDecisionAvailable(gs), true, '本地 Ollama 免 Key，不得被 Key 校验误伤');
});

test('H4-2 Retry-After 硬上限 5s，且不突破总预算', async () => {
  const delays = [];
  const always429 = async () => ({
    ok: false,
    status: 429,
    headers: { get: () => '3600' },
    text: async () => 'rate limited',
  });

  await assert.rejects(
    callDecisionModel({
      providerConfig: { providerId: 'subq', apiKey: 'k' },
      state: 's',
      questions: { q: { type: 'noul', instructions: 'x' } },
      fetchImpl: always429,
      timeoutMs: 60000,
      sleepImpl: async (ms) => { delays.push(ms); },
    }),
    (err) => err.code === 'RATE_LIMIT',
  );
  assert.deepEqual(delays, [5000, 5000], '3600s 的 Retry-After 必须被压到 5s');

  let calls = 0;
  const started = Date.now();
  await assert.rejects(
    callDecisionModel({
      providerConfig: { providerId: 'subq', apiKey: 'k' },
      state: 's',
      questions: { q: { type: 'noul', instructions: 'x' } },
      fetchImpl: async () => { calls += 1; return always429(); },
      timeoutMs: 300,
    }),
    (err) => err.code === 'RATE_LIMIT' || err.code === 'TIMEOUT',
  );
  assert.equal(calls, 1, '总预算耗尽后不得再发请求');
  // 300ms 预算的关键反证是「绝不等满 Retry-After 的 5s」；留足调度抖动余量，避免 CI 高负载下假失败。
  assert.ok(Date.now() - started < 4000, '总预算必须约 300ms，而不是 Retry-After 的 5s');
});

test('H7-1 state 超出渠道窗口预算时截断，并保留末尾最新对话', () => {
  const longState = `${'A'.repeat(5000)}LATEST`;
  const out = truncateStateForProvider(longState, { contextWindow: 2000 });
  assert.equal(typeof out, 'string');
  assert.ok(out.length <= 1000, `截断后长度 ${out.length} 必须 ≤ 1000`);
  assert.ok(out.endsWith('LATEST'), '必须保留末尾最新内容');
  assert.equal(truncateStateForProvider('short', { contextWindow: 2000 }), 'short', '未超预算时原样返回');
});

// ===================== 3. 生命周期与竞态 =====================

test('H3-1 切聊天清空内存瞬态：armedRoll / forceNext / lastReport / turnHistory', async () => {
  const { host, lifecycle } = await makeLifecycle();
  lifecycle.setArmedRoll({ mode: 'adv', modifier: 2, intent: '试探' });
  lifecycle.setForceNextTrigger(true);
  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');

  assert.ok(lifecycle.getArmedRoll());
  assert.equal(lifecycle.getForceNextTrigger(), true);
  assert.ok(lifecycle.getInFlightTurn()?.inFlight, '在途回合应存在');

  // 与 index.js 的 CHAT_CHANGED 顺序一致：新聊天 + 清理。
  host.chatMetadata = {};
  lifecycle.clearLiveCue('chat_changed');
  lifecycle.resetTransient();
  lifecycle.resetTurnMemory();

  assert.equal(lifecycle.getArmedRoll(), null, '暗骰/一次性骰不得串台');
  assert.equal(lifecycle.getForceNextTrigger(), false, '强制触发不得串台');
  assert.equal(lifecycle.getInFlightTurn(), null, '在途回合不得串台');
  assert.equal(lifecycle.getLastTurnReport().status, 'never', '上一轮报告不得串台');
  assert.equal(lifecycle.getTurnHistory(), null, '同轮去重历史不得串台');
});

test('H3-3 切聊天后读取目标存档已提交的 lastTurnReport，而不是缓存残影', async () => {
  const { host, lifecycle } = await makeLifecycle();
  host.chatMetadata = {
    [EXT_KEY]: { version: 3, lastTurnReport: { status: 'injected', summaryTitle: '聊天A结果', timestamp: 1 } },
  };
  invalidateChatStateCache();
  assert.equal(lifecycle.getLastTurnReport().summaryTitle, '聊天A结果');

  // 与 index.js 的 CHAT_CHANGED 顺序一致：清内存 + 失效缓存后再读新存档。
  host.chatMetadata = {
    [EXT_KEY]: { version: 3, lastTurnReport: { status: 'injected', summaryTitle: '聊天B结果', timestamp: 2 } },
  };
  lifecycle.clearLiveCue('chat_changed');
  invalidateChatStateCache();
  assert.equal(lifecycle.getLastTurnReport().summaryTitle, '聊天B结果', '必须加载目标聊天自己的已提交结果');
});

test('H3-4 自动骰开启时，commit 后也不得预抽下一轮骰点 / 卡片', async () => {
  const { host, gs, lifecycle, cs } = await makeLifecycle();
  gs.triggerRate = 100;
  cs.diceAutoEveryTurn = true;
  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  host.chat.push({ is_user: false, mes: '回复' });
  const res = await lifecycle.commitReceivedMessage(host.chat.length - 1);
  assert.equal(res.committed, true);
  assert.equal(cs.stagedRoll, null, 'commit 后不得提前预掷下一轮');
  assert.equal(cs.stagedCue, null, 'commit 后不得提前预抽下一轮卡');
  assert.notEqual(lifecycle.getLastTurnReport().status, 'never', '本轮结果必须在 commit 后可见');
});

test('H3-2 在途拦截器被新请求 / 停止生成取消后，旧结果不得 prepare', async () => {
  const { host, gs, base, lifecycle } = await makeLifecycle();
  clearDecisionFailureCooldown();
  gs.triggerRate = 100;
  gs.dailySelectorMode = 'decision';
  gs.decision = {
    ...gs.decision,
    enabled: true,
    providerId: 'custom',
    baseUrl: 'https://decision.test/v1/score',
    protocol: 'state',
    model: 'm',
    apiKey: 'k',
  };

  const signals = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (url, init) => new Promise((resolve, reject) => {
    signals.push(init?.signal || null);
    init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  });
  try {
    const first = lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
    assert.equal(await waitFor(() => signals.length >= 1), true, '第一个请求应已发出');
    assert.ok(signals.every(Boolean), '请求必须携带可取消的 signal');
    const firstSignals = signals.slice();

    const second = lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
    assert.equal(await waitFor(() => signals.length > firstSignals.length), true, '第二个请求应已发出');
    assert.equal(firstSignals.every((s) => s.aborted), true, '新请求必须取消上一轮在途请求');

    lifecycle.clearLiveCue('stopped');
    assert.equal(signals.slice(firstSignals.length).every((s) => s.aborted), true, '停止生成必须取消在途请求');

    await Promise.all([first, second]);
    assert.equal(lifecycle.getTransactionState().state, 'IDLE', '过期结果绝不允许 prepare');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ===================== 4. 状态迁移健壮性 =====================

test('H5-1 损坏旧版 activeArc.nodes 不抛异常、过滤非法节点并迁入 v2 beats', () => {
  const arc = { revision: 2, nodes: [{ eventVectors: [{ text: 'v' }], stage: '起' }, null, 'oops'] };
  const normalized = normalizeActiveArc(arc);
  assert.ok(normalized);
  assert.equal(normalized.arcVersion, 2);
  assert.equal(Object.hasOwn(normalized, 'nodes'), false, 'v7 nodes 不再保留');
  assert.equal(normalized.beats.length, 1, 'null / 字符串节点必须被过滤');
  assert.equal(normalized.stageIndex, 0);
  assert.equal(normalizeActiveArc(normalized), normalized, '已规范化对象必须命中缓存');

  const corrupted = { nodes: [null, 'oops'] };
  assert.equal(normalizeActiveArc(corrupted), null, '旧档完全没有合法节点时安全返回 null');
  assert.equal(normalizeActiveArc({ beats: [null, 'oops'], selectedThemes: [{ id: 'M01', primary: true }] }), null, 'v2 完全无有效节拍时安全返回 null');
  const partial = normalizeActiveArc({ beats: [{ beatIndex: 0, title: '起', phase: 'P1' }, null, 'oops'], selectedThemes: [{ id: 'M01', primary: true }] });
  assert.equal(partial.beats.length, 1);
  assert.equal(normalizeActiveArc(partial), partial);
});

test('H6-1 自定义刻度区间空洞时取最近档位，而非硬编码某一档', () => {
  const scale = {
    id: 'gap',
    name: '空洞刻度',
    tiers: [
      { min: 1, max: 10, label: '低', cue: '低' },
      { min: 50, max: 100, label: '高', cue: '高' },
    ],
  };
  const result = rollWithScale(scale, { mode: 'normal', modifier: 0 }, {}, () => 0.35);
  assert.equal(result.roll, 36);
  assert.equal(result.tierLabel, '高', '36 距 50 更近，必须取「高」而不是固定 tiers[2]');
});
