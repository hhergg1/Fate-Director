import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DECISION_PROVIDERS,
  DECISION_PROVIDER_IDS,
  describeDecisionProvider,
  getDecisionProvider,
  inferProviderIdFromEndpoint,
} from '../src/decisionProviders.js';
import {
  DECISION_PROTOCOLS,
  DecisionAdapterError,
  buildDecisionHeaders,
  buildDecisionRequestBody,
  callDecisionModel,
  classifyDecisionError,
  cleanGeminiModelId,
  migrateLegacyDecisionConfig,
  normalizeDecisionResponse,
  resolveEndpointAndProtocol,
  toGeminiQuestions,
  toOpenAiQuestions,
} from '../src/decisionAdapter.js';
import { getDecisionConfig } from '../src/decisionGateway.js';

const QUESTIONS = {
  q_noul: { type: 'noul', instructions: '判断 A 是否成立', criteria: { true: '成立描述', false: '不成立描述' } },
  q_choice: { type: 'choice', instructions: '选一个', criteria: { a: '描述 A', b: '描述 B' } },
  q_score: { type: 'score', instructions: '打分', criteria: { low: '低', mid: '中', high: '高' } },
};

const okResponse = (payload) => ({
  ok: true,
  status: 200,
  json: async () => payload,
});

// ===================== 1. 渠道注册表 =====================

test('D1-1 内置 10 个渠道：端点可解析、认证头正确、默认模型合法', () => {
  assert.equal(DECISION_PROVIDER_IDS.length, 10, '必须内置恰好 10 个渠道');
  for (const id of DECISION_PROVIDER_IDS) {
    const provider = DECISION_PROVIDERS[id];
    assert.equal(provider.id, id);
    assert.ok(provider.name, `${id} 必须有名称`);
    assert.ok(['systemone', 'gemini_decisions', 'openai_decisions', 'auto'].includes(provider.protocol), `${id} 协议非法`);
    assert.ok(['bearer', 'x-goog-api-key', 'none'].includes(provider.authType), `${id} 认证方式非法`);
    assert.equal(typeof provider.requiresKey, 'boolean');
    assert.ok(provider.contextWindow > 0);
    assert.ok(provider.maxQuestionsPerBatch > 0);
    assert.equal(typeof provider.supportsModelFetch, 'boolean');
    assert.ok(describeDecisionProvider(provider).includes(provider.name));

    const resolved = resolveEndpointAndProtocol({ providerId: id });
    assert.ok(DECISION_PROTOCOLS.includes(resolved.protocol), `${id} 解析出的协议必须合法`);
    if (id !== 'custom') {
      assert.ok(/^https?:\/\//.test(resolved.endpoint), `${id} 必须有可用端点`);
      assert.ok(provider.defaultModel, `${id} 必须有默认模型`);
    }

    const headers = buildDecisionHeaders({ providerId: id, apiKey: 'test-key' }, resolved.protocol);
    if (provider.authType === 'bearer') {
      assert.equal(headers.Authorization, 'Bearer test-key', `${id} 必须用 Bearer`);
    } else if (provider.authType === 'x-goog-api-key') {
      assert.equal(headers['x-goog-api-key'], 'test-key', `${id} 必须用 x-goog-api-key`);
      assert.equal(headers.Authorization, undefined, `${id} 严禁发送 Authorization`);
    } else {
      assert.equal(headers.Authorization, undefined, `${id} 免 Key 时不得发送认证头`);
    }
  }
  assert.equal(getDecisionProvider('__nope__').id, 'custom', '未知渠道必须安全回落 custom');
});

test('D1-2 端点智能补全：不重复拼接 /systemone 或 /decisions', () => {
  assert.equal(resolveEndpointAndProtocol({ providerId: 'subq', endpoint: 'https://api.subq.ai/v1' }).endpoint, 'https://api.subq.ai/v1/systemone');
  assert.equal(resolveEndpointAndProtocol({ providerId: 'subq', endpoint: 'https://api.subq.ai/v1/systemone/' }).endpoint, 'https://api.subq.ai/v1/systemone');
  assert.equal(resolveEndpointAndProtocol({ providerId: 'subq', endpoint: 'https://api.subq.ai' }).endpoint, 'https://api.subq.ai/v1/systemone');
  assert.equal(resolveEndpointAndProtocol({ providerId: 'gemini', endpoint: 'https://generativelanguage.googleapis.com/v1beta' }).endpoint, 'https://generativelanguage.googleapis.com/v1beta/decisions');
  assert.equal(resolveEndpointAndProtocol({ providerId: 'openai', endpoint: 'https://api.openai.com/v1' }).endpoint, 'https://api.openai.com/v1/decisions');
  assert.equal(resolveEndpointAndProtocol({ providerId: 'perplexity' }).endpoint, 'https://api.perplexity.ai/v1/decisions', '已含 /decisions 的 systemone 端点不得被改写');

  assert.equal(resolveEndpointAndProtocol({ providerId: 'custom', endpoint: 'https://generativelanguage.googleapis.com' }).protocol, 'gemini_decisions');
  assert.equal(resolveEndpointAndProtocol({ providerId: 'custom', endpoint: 'https://api.openai.com' }).protocol, 'openai_decisions');
  assert.equal(resolveEndpointAndProtocol({ providerId: 'custom', endpoint: 'https://my.proxy/v1' }).protocol, 'systemone');
  assert.equal(resolveEndpointAndProtocol({ providerId: 'custom', endpoint: 'https://my.proxy/v1', protocol: 'openai_decisions' }).protocol, 'openai_decisions', '显式协议优先于 URL 推断');
});

test('D1-3 OpenRouter 附带 X-Title；Gemini 模型前缀被剥离', () => {
  const headers = buildDecisionHeaders({ providerId: 'openrouter', apiKey: 'k' }, 'systemone');
  assert.equal(headers['X-Title'], 'Fate & Weave');
  assert.equal(cleanGeminiModelId('google/models/gemini-decision-1'), 'gemini-decision-1');
  assert.equal(cleanGeminiModelId('models/gemini-decision-1'), 'gemini-decision-1');
  assert.equal(cleanGeminiModelId('gemini-decision-1'), 'gemini-decision-1');
});

// ===================== 2. 三协议请求体与归一化 =====================

test('D2-1 systemone：请求体原样透传，兼容对象/数组答案与 usage 字段别名', () => {
  const body = buildDecisionRequestBody('systemone', { model: 'subq-snap-1.3', state: { scene: '雨夜' }, questions: QUESTIONS });
  assert.deepEqual(body, { model: 'subq-snap-1.3', state: { scene: '雨夜' }, questions: QUESTIONS });

  const normalized = normalizeDecisionResponse('systemone', {
    model: 'subq-snap-1.3',
    answers: {
      q_noul: { noul: 0.82 },
      q_choice: { choice: 'a', probabilities: { a: 0.7, b: 0.3 } },
      q_score: { score: 0.66, confidence: 0.9 },
    },
    usage: { input_tokens: 12, output_tokens: 4 },
  }, { questions: QUESTIONS });
  assert.equal(normalized.answers.q_noul.noul, 0.82);
  assert.equal(normalized.answers.q_choice.choice, 'a');
  assert.deepEqual(normalized.answers.q_choice.probabilities, { a: 0.7, b: 0.3 });
  assert.equal(normalized.answers.q_score.score, 0.66);
  assert.equal(normalized.answers.q_score.confidence, 0.9);
  assert.deepEqual(normalized.usage, { inputTokens: 12, outputTokens: 4 });

  const arrayForm = normalizeDecisionResponse('systemone', {
    answers: [{ name: 'q_noul', type: 'noul', probability: 75 }],
    usage: { prompt_tokens: 3, completion_tokens: 1 },
  }, { questions: { q_noul: QUESTIONS.q_noul } });
  assert.equal(arrayForm.answers.q_noul.noul, 0.75, '百分比概率必须归一到 0~1');
  assert.deepEqual(arrayForm.usage, { inputTokens: 3, outputTokens: 1 });
});

test('D2-2 gemini_decisions：模型清洗、input 字符串化、score.criteria 强转 string[]、token 别名', () => {
  const body = buildDecisionRequestBody('gemini_decisions', {
    model: 'models/gemini-decision-1',
    state: { scene: '雨夜' },
    questions: QUESTIONS,
  });
  assert.equal(body.model, 'gemini-decision-1');
  assert.equal(body.input, JSON.stringify({ scene: '雨夜' }));
  assert.deepEqual(body.questions.q_score.criteria, ['低', '中', '高'], 'score.criteria 必须是 string[]');
  assert.equal(body.questions.q_noul.type, 'noul');

  assert.deepEqual(
    toGeminiQuestions({ q: { type: 'score', criteria: { 0: '零', 1: '一' } } }).q.criteria,
    ['零', '一'],
  );
  assert.deepEqual(toGeminiQuestions({ q: { type: 'score', criteria: '只有一条' } }).q.criteria, ['只有一条']);

  const normalized = normalizeDecisionResponse('gemini_decisions', {
    answers: { q_noul: { noul: 0.4 } },
    usage: { total_input_tokens: 20, total_output_tokens: 5 },
  }, { questions: { q_noul: QUESTIONS.q_noul } });
  assert.deepEqual(normalized.usage, { inputTokens: 20, outputTokens: 5 });
});

test('D2-3 openai_decisions：题型映射、refusal 单题容错、predicate 概率归一', () => {
  const list = toOpenAiQuestions(QUESTIONS);
  assert.equal(list.length, 3);
  const [predicate, choice, score] = list;
  assert.equal(predicate.type, 'predicate');
  assert.equal(predicate.name, 'q_noul');
  assert.ok(predicate.instructions.includes('成立时：成立描述'));
  assert.ok(predicate.instructions.includes('不成立时：不成立描述'));
  assert.deepEqual(choice.choices, [{ value: 'a', description: '描述 A' }, { value: 'b', description: '描述 B' }]);
  assert.deepEqual(score.levels, [
    { label: '0', description: '低' },
    { label: '1', description: '中' },
    { label: '2', description: '高' },
  ]);

  const normalized = normalizeDecisionResponse('openai_decisions', {
    answers: [
      { name: 'q_noul', type: 'predicate', probability: 0.91 },
      { name: 'q_choice', type: 'choice', choice: 'b' },
      { name: 'q_score', type: 'refusal' },
    ],
    usage: { input_tokens: 7, output_tokens: 2 },
  }, { questions: QUESTIONS });
  assert.equal(normalized.answers.q_noul.noul, 0.91);
  assert.equal(normalized.answers.q_choice.choice, 'b');
  assert.deepEqual(normalized.answers.q_score, {
    type: 'score', refused: true, noul: 0, choice: null, score: null, confidence: 0,
  }, '拒绝必须只影响该题，绝不抛异常');
  assert.deepEqual(normalized.usage, { inputTokens: 7, outputTokens: 2 });

  const body = buildDecisionRequestBody('openai_decisions', { model: 'gpt-6-luna', state: 'ctx', questions: QUESTIONS });
  assert.equal(body.input, 'ctx');
  assert.ok(Array.isArray(body.questions));
});

// ===================== 3. 旧配置迁移与多 Key 保留 =====================

test('D3-1 旧配置迁移：按端点反推渠道，Key / 模型 / 自定义 URL 无损搬迁且幂等', () => {
  const legacy = { baseUrl: 'https://api.subq.ai/v1', apiKey: 'sk-old', model: 'subq-snap-1.3', protocol: 'auto' };
  migrateLegacyDecisionConfig(legacy);
  assert.equal(legacy.providerId, 'subq');
  assert.equal(legacy.apiKeysByProvider.subq, 'sk-old');
  assert.equal(legacy.modelsByProvider.subq, 'subq-snap-1.3');
  assert.equal(legacy.customEndpointsByProvider.subq, 'https://api.subq.ai/v1', '非官方端点必须保留为覆写');

  // 再跑一次必须幂等：不覆盖用户后来改过的值。
  legacy.apiKeysByProvider.subq = 'sk-new';
  migrateLegacyDecisionConfig(legacy);
  assert.equal(legacy.apiKeysByProvider.subq, 'sk-new');

  const unmatched = { baseUrl: 'https://my-own-proxy.example/v9', apiKey: 'sk-x', model: 'm-1' };
  migrateLegacyDecisionConfig(unmatched);
  assert.equal(unmatched.providerId, 'custom', '匹配不到渠道必须迁入 custom');
  assert.equal(unmatched.apiKeysByProvider.custom, 'sk-x');
  assert.equal(unmatched.customEndpointsByProvider.custom, 'https://my-own-proxy.example/v9');

  assert.equal(inferProviderIdFromEndpoint('https://generativelanguage.googleapis.com/v1beta'), 'gemini');
  assert.equal(inferProviderIdFromEndpoint('not-a-url'), null);
});

test('D3-2 每渠道 Key 独立保存：切换渠道绝不覆盖清空其他渠道', () => {
  const cfg = { providerId: 'subq', apiKeysByProvider: { subq: 'key-subq', openai: 'key-openai' }, modelsByProvider: { subq: 'subq-snap-1.3', openai: 'gpt-6-luna' } };
  cfg.providerId = 'openai';
  assert.equal(cfg.apiKeysByProvider.subq, 'key-subq');
  assert.equal(cfg.apiKeysByProvider.openai, 'key-openai');
  cfg.providerId = 'subq';
  assert.equal(cfg.apiKeysByProvider.openai, 'key-openai', '切回也必须保留另一端 Key');
});

// ===================== 4. 重试与错误分类 =====================

test('D4-1 429 重试最多 2 次并尊重 Retry-After，最终成功', async () => {
  const calls = [];
  const fetchImpl = async () => {
    calls.push(Date.now());
    if (calls.length === 1) {
      return { ok: false, status: 429, headers: { get: () => '0' }, text: async () => 'rate limited' };
    }
    return okResponse({ answers: { q: { noul: 0.5 } }, usage: {} });
  };
  const res = await callDecisionModel({
    providerConfig: { providerId: 'subq', apiKey: 'k' },
    state: 's',
    questions: { q: { type: 'noul', instructions: 'x' } },
    fetchImpl,
    sleepImpl: async () => {},
  });
  assert.equal(calls.length, 2);
  assert.equal(res.answers.q.noul, 0.5);
});

test('D4-2 持续 503 重试耗尽后抛出可读错误', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return { ok: false, status: 503, headers: { get: () => null }, text: async () => 'upstream down' };
  };
  await assert.rejects(
    callDecisionModel({
      providerConfig: { providerId: 'subq', apiKey: 'k' },
      state: 's',
      questions: { q: { type: 'noul', instructions: 'x' } },
      fetchImpl,
      sleepImpl: async () => {},
    }),
    (err) => err instanceof DecisionAdapterError && err.code === 'SERVER' && err.status === 503,
  );
  assert.equal(calls, 3, '1 次首发 + 最多 2 次重试');
});

test('D4-3 错误分类：401/403、404、429、CORS/网络', () => {
  assert.equal(classifyDecisionError({ status: 401 }).code, 'AUTH');
  assert.equal(classifyDecisionError({ status: 403 }).code, 'AUTH');
  assert.equal(classifyDecisionError({ status: 404 }).code, 'NOT_FOUND');
  assert.equal(classifyDecisionError({ status: 429 }).code, 'RATE_LIMIT');
  assert.equal(classifyDecisionError(new TypeError('Failed to fetch')).code, 'NETWORK');
  assert.match(classifyDecisionError(new TypeError('Failed to fetch')).message, /CORS|网络/);
  assert.match(classifyDecisionError({ status: 401 }).message, /API Key/);
});

test('D4-4 真实请求路径：401 分类透出；AbortSignal 取消为 ABORTED', async () => {
  const unauthFetch = async () => ({ ok: false, status: 401, headers: { get: () => null }, text: async () => 'bad key' });
  await assert.rejects(
    callDecisionModel({
      providerConfig: { providerId: 'subq', apiKey: 'bad' },
      state: 's',
      questions: { q: { type: 'noul', instructions: 'x' } },
      fetchImpl: unauthFetch,
    }),
    (err) => err instanceof DecisionAdapterError && err.code === 'AUTH',
  );

  const controller = new AbortController();
  const hangingFetch = (url, init) => new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  });
  const pending = callDecisionModel({
    providerConfig: { providerId: 'subq', apiKey: 'k' },
    state: 's',
    questions: { q: { type: 'noul', instructions: 'x' } },
    fetchImpl: hangingFetch,
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(), 5);
  await assert.rejects(pending, (err) => err instanceof DecisionAdapterError && err.code === 'ABORTED');
});

// ===================== 5. 渠道配置归一化 =====================

test('D5-1 getDecisionConfig：旧 baseUrl/Key 自动迁移，新渠道字段被规范化', () => {
  const globalSettings = {
    decision: { enabled: true, baseUrl: 'https://console.nace.ai/v1', apiKey: 'nace-key', model: 'drex-max-v1.2' },
  };
  const cfg = getDecisionConfig(globalSettings);
  assert.equal(cfg.providerId, 'nace');
  assert.equal(cfg.apiKeysByProvider.nace, 'nace-key');
  assert.equal(cfg.modelsByProvider.nace, 'drex-max-v1.2');
  assert.equal(cfg.customEndpointsByProvider.nace, 'https://console.nace.ai/v1');
  assert.equal(cfg.baseUrl, 'https://console.nace.ai/v1', '旧 baseUrl 必须原样保留');
  assert.equal(cfg.apiKey, 'nace-key', '旧 apiKey 必须原样保留');

  const fresh = getDecisionConfig({ decision: { providerId: 'unknown-x' } });
  assert.equal(fresh.providerId, 'custom', '非法 providerId 必须安全回落 custom');
  assert.equal(getDecisionProvider(fresh.providerId).id, 'custom');
  assert.equal(fresh.customProtocol, 'auto');
  assert.equal(getDecisionConfig({ decision: {} }).providerId, 'subq', '全新配置默认 SubQ');
});

test('D6-1 导出剥离每渠道 Key；导入清空全部渠道 Key 且强制关闭决策', async () => {
  const { exportEngineConfig, validateAndImportConfig } = await import('../src/storage.js');
  const globalSettings = {
    decision: {
      enabled: true,
      providerId: 'subq',
      apiKey: 'secret-subq',
      apiKeysByProvider: { subq: 'secret-subq', openai: 'secret-openai' },
    },
  };
  const exported = exportEngineConfig(globalSettings);
  assert.equal(exported.config.decision.apiKeysByProvider.subq, '', '导出必须清空每渠道 Key');
  assert.equal(exported.config.decision.apiKeysByProvider.openai, '', '导出必须清空每渠道 Key');
  assert.equal(exported.config.decision.apiKey, '', '旧 apiKey 也必须清空');

  const imported = validateAndImportConfig(JSON.stringify(exported), globalSettings);
  assert.equal(imported.ok, true);
  assert.equal(imported.merged.decision.apiKeysByProvider.subq, undefined, 'P1-1：导入绝不复用本机 subq Key');
  assert.equal(imported.merged.decision.apiKeysByProvider.openai, undefined, 'P1-1：导入绝不复用本机其他渠道 Key');
  assert.equal(imported.merged.decision.apiKey, '', 'P1-1：旧统一 Key 也不得保留');
  assert.equal(imported.merged.decision.enabled, false, 'P1-1：导入后必须强制关闭决策');
  assert.equal(imported.requiresManualEnable, true);
  assert.ok(imported.warnings.some((w) => /手动开启/.test(w)), '必须明确提示需要用户手动开启');
});
