import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ModelFetchError,
  deriveModelsUrl,
  deriveModelsUrlCandidates,
  fetchModelList,
  parseModelsPayload,
} from '../src/core/modelFetcher.js';

const jsonResponse = (payload, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => payload,
});

test('MF-1 deriveModelsUrl：OpenAI 裸域 / v1 / chat-completions / 末尾斜杠', () => {
  const cases = [
    ['https://api.openai.com', 'https://api.openai.com/v1/models'],
    ['https://api.openai.com/', 'https://api.openai.com/v1/models'],
    ['https://api.openai.com/v1', 'https://api.openai.com/v1/models'],
    ['https://api.openai.com/v1/', 'https://api.openai.com/v1/models'],
    ['https://api.openai.com/v1/chat/completions', 'https://api.openai.com/v1/models'],
    ['https://api.openai.com/v1/completions', 'https://api.openai.com/v1/models'],
    ['https://api.openai.com/v1/responses', 'https://api.openai.com/v1/models'],
    ['  https://api.openai.com/v1/models/  ', 'https://api.openai.com/v1/models'],
    ['https://relay.example.com/api/v1', 'https://relay.example.com/api/v1/models'],
    ['https://relay.example.com/api/v2', 'https://relay.example.com/api/v2/models'],
    ['https://relay.example.com/custom-prefix', 'https://relay.example.com/custom-prefix/v1/models'],
    ['https://relay.example.com/v1beta', 'https://relay.example.com/v1beta/models'],
    ['', ''],
  ];
  for (const [input, expected] of cases) assert.equal(deriveModelsUrl(input), expected, input);
});

test('MF-2 deriveModelsUrl：Gemini / Anthropic / Ollama / 决策协议端点', () => {
  assert.equal(
    deriveModelsUrl('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent'),
    'https://generativelanguage.googleapis.com/v1beta/models',
  );
  assert.equal(
    deriveModelsUrl('https://example.com/v1', 'gemini_decisions'),
    'https://example.com/v1beta/models',
  );
  assert.equal(deriveModelsUrl('https://api.anthropic.com/v1/messages'), 'https://api.anthropic.com/v1/models');
  assert.equal(deriveModelsUrl('http://localhost:11434/v1/chat/completions'), 'http://localhost:11434/v1/models');
  assert.equal(deriveModelsUrl('http://127.0.0.1:11434', 'ollama'), 'http://127.0.0.1:11434/v1/models');
  assert.equal(deriveModelsUrl('https://relay.example.com/v1/systemone'), 'https://relay.example.com/v1/models');
  assert.equal(deriveModelsUrl('https://relay.example.com/api/v1/decisions'), 'https://relay.example.com/api/v1/models');
});

test('MF-3 deriveModelsUrlCandidates：裸域 404 回退与 Ollama /api/tags', () => {
  assert.deepEqual(deriveModelsUrlCandidates('https://relay.example.com'), [
    'https://relay.example.com/v1/models',
    'https://relay.example.com/models',
  ]);
  assert.deepEqual(deriveModelsUrlCandidates('http://localhost:11434'), [
    'http://localhost:11434/v1/models',
    'http://localhost:11434/api/tags',
  ]);
  assert.deepEqual(deriveModelsUrlCandidates('https://api.openai.com/v1'), ['https://api.openai.com/v1/models']);
});

test('MF-4 parseModelsPayload：OpenAI / Gemini / Ollama / items / 顶层数组 / 去重排序', () => {
  assert.deepEqual(parseModelsPayload({ data: [{ id: 'b' }, { id: 'a' }, { id: 'a' }] }), ['a', 'b']);
  assert.deepEqual(parseModelsPayload({ models: [{ name: 'models/gemini-2.5-flash' }, { model: 'llama3' }] }), ['gemini-2.5-flash', 'llama3']);
  assert.deepEqual(parseModelsPayload({ items: [{ id: 'x' }] }), ['x']);
  assert.deepEqual(parseModelsPayload(['b', 'a', '', null]), ['a', 'b']);
  assert.deepEqual(parseModelsPayload([{ model_name: 'm1' }, { id: 'm2' }]), ['m1', 'm2']);
  assert.deepEqual(parseModelsPayload(null), []);
});

test('MF-5 parseModelsPayload：内置推荐模型永远置顶去重合并', () => {
  const models = parseModelsPayload(
    { data: [{ id: 'z-普通模型' }, { id: 'subq-default' }, { id: 'a-普通模型' }] },
    ['subq-default', 'subq-recommended', 'subq-default'],
  );
  assert.deepEqual(models.slice(0, 2), ['subq-default', 'subq-recommended']);
  assert.deepEqual(models.slice(2), ['a-普通模型', 'z-普通模型']);
});

test('MF-6 fetchModelList：OpenAI 兼容成功，Key 只进 Authorization 头绝不进 URL', async () => {
  const calls = [];
  const result = await fetchModelList({
    rawUrl: 'https://api.openai.com/v1',
    apiKey: 'sk-unit-test-secret',
    fetchImpl: async (url, init) => {
      calls.push({ url, headers: init.headers });
      return jsonResponse({ data: [{ id: 'gpt-4o-mini' }, { id: 'gpt-4o' }] });
    },
  });
  assert.deepEqual(result.models, ['gpt-4o', 'gpt-4o-mini']);
  assert.equal(result.url, 'https://api.openai.com/v1/models');
  assert.equal(calls[0].url.includes('sk-unit-test-secret'), false, 'Key 绝不能出现在 URL');
  assert.equal(calls[0].headers.Authorization, 'Bearer sk-unit-test-secret');
});

test('MF-7 fetchModelList：Gemini 用 x-goog-api-key，Anthropic 用 x-api-key + version', async () => {
  const geminiCalls = [];
  await fetchModelList({
    rawUrl: 'https://generativelanguage.googleapis.com/v1beta',
    apiKey: 'g-key',
    fetchImpl: async (url, init) => {
      geminiCalls.push({ url, headers: init.headers });
      return jsonResponse({ models: [{ name: 'models/gemini-2.5-flash' }] });
    },
  });
  assert.equal(geminiCalls[0].url, 'https://generativelanguage.googleapis.com/v1beta/models');
  assert.equal(geminiCalls[0].url.includes('g-key'), false, 'Gemini Key 绝不能走 ?key=');
  assert.equal(geminiCalls[0].headers['x-goog-api-key'], 'g-key');
  assert.equal(geminiCalls[0].headers.Authorization, undefined);

  const anthropicCalls = [];
  await fetchModelList({
    rawUrl: 'https://api.anthropic.com/v1/messages',
    apiKey: 'a-key',
    fetchImpl: async (url, init) => {
      anthropicCalls.push({ url, headers: init.headers });
      return jsonResponse({ data: [{ id: 'claude-sonnet' }] });
    },
  });
  assert.equal(anthropicCalls[0].url, 'https://api.anthropic.com/v1/models');
  assert.equal(anthropicCalls[0].headers['x-api-key'], 'a-key');
  assert.equal(anthropicCalls[0].headers['anthropic-version'], '2023-06-01');
});

test('MF-8 fetchModelList：Ollama /v1/models 失败时自动回退 /api/tags', async () => {
  const urls = [];
  const result = await fetchModelList({
    rawUrl: 'http://localhost:11434',
    providerId: 'ollama',
    fetchImpl: async (url) => {
      urls.push(url);
      if (url.endsWith('/v1/models')) return jsonResponse({}, 404);
      return jsonResponse({ models: [{ name: 'llama3.1' }, { name: 'qwen2.5' }] });
    },
  });
  assert.deepEqual(urls, ['http://localhost:11434/v1/models', 'http://localhost:11434/api/tags']);
  assert.deepEqual(result.models, ['llama3.1', 'qwen2.5']);
  assert.equal(result.usedFallback, true);
});

test('MF-9 fetchModelList：401 / 404 / CORS / 超时 / 外部取消 全部友好分类', async () => {
  await assert.rejects(
    fetchModelList({ rawUrl: 'https://x.test/v1', apiKey: 'bad', fetchImpl: async () => jsonResponse({}, 401) }),
    (err) => err instanceof ModelFetchError && err.code === 'AUTH' && /API Key 无效/.test(err.message),
  );

  await assert.rejects(
    fetchModelList({ rawUrl: 'https://x.test/v1', kind: 'decision', fetchImpl: async () => jsonResponse({}, 404) }),
    (err) => err.code === 'UNSUPPORTED' && err.tone === 'muted' && /内置推荐模型/.test(err.message),
  );

  await assert.rejects(
    fetchModelList({ rawUrl: 'https://x.test/v1', fetchImpl: async () => { throw new TypeError('Failed to fetch'); } }),
    (err) => err.code === 'NETWORK' && /CORS/.test(err.message),
  );

  await assert.rejects(
    fetchModelList({
      rawUrl: 'https://x.test/v1',
      timeoutMs: 20,
      fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      }),
    }),
    (err) => err.code === 'TIMEOUT' && /超时/.test(err.message),
  );

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    fetchModelList({
      rawUrl: 'https://x.test/v1',
      signal: controller.signal,
      fetchImpl: async (_url, init) => {
        if (init.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        return jsonResponse({ data: [] });
      },
    }),
    (err) => err.code === 'ABORTED',
  );
});

test('MF-10 fetchModelList：决策渠道内置推荐置顶 + 空列表优雅提示', async () => {
  const result = await fetchModelList({
    rawUrl: 'https://openrouter.ai/api/v1',
    kind: 'decision',
    preferredModels: ['subq-default'],
    fetchImpl: async () => jsonResponse({ data: [{ id: 'zeta' }, { id: 'alpha' }] }),
  });
  assert.deepEqual(result.models, ['subq-default', 'alpha', 'zeta']);

  await assert.rejects(
    fetchModelList({ rawUrl: 'https://x.test/v1', fetchImpl: async () => jsonResponse({ data: [] }) }),
    (err) => err.code === 'EMPTY' && err.tone === 'muted',
  );
});
