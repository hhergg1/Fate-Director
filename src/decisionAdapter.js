/**
 * 决策模型统一适配器（System One，v3.3）。
 *
 * 对外只暴露一个标准入口 callDecisionModel()，内部把同一份
 * 「state + questions」转换成三种主流协议：
 *   - systemone        ：{ model, state, questions }
 *   - gemini_decisions ：{ model, input, questions } + x-goog-api-key
 *   - openai_decisions ：{ model, input, questions: [...] } + Bearer
 * 并负责端点补全、认证头、限流节流、429/5xx 指数退避重试与中文错误分类。
 *
 * 纯逻辑模块：不访问 DOM，网络通过 fetchImpl 可注入，Node 下可完整单测。
 */
import {
  DECISION_PROVIDERS,
  getDecisionProvider,
  inferProviderIdFromEndpoint,
} from './decisionProviders.js';
import { APP_DISPLAY_NAME } from './constants.js';

export const DECISION_PROTOCOLS = Object.freeze(['systemone', 'gemini_decisions', 'openai_decisions']);
export const RETRYABLE_STATUS = Object.freeze([429, 502, 503, 504]);
export const MAX_RETRIES = 2;
/** Retry-After 的硬上限：厂商可能要求等待数十分钟，绝不能据此阻塞酒馆发送。 */
export const MAX_RETRY_AFTER_MS = 5000;
/** state 最多占用渠道上下文窗口的比例（按 1 token ≈ 1 字符的最坏情况估算）。 */
const STATE_BUDGET_RATIO = 0.5;

/** 适配器统一错误：code 为分类结果，status 为 HTTP 状态码（如有）。 */
export class DecisionAdapterError extends Error {
  constructor(message, { code = 'DECISION_ERROR', status = null, retryAfterMs = null, detail = '', cause = null } = {}) {
    super(message);
    this.name = 'DecisionAdapterError';
    this.code = code;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
    this.detail = detail;
    if (cause) this.cause = cause;
  }
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function clampInt(value, min, max, fallback) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function clamp01(value, fallback = 0) {
  let n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  if (n > 1 && n <= 100) n /= 100;
  return Math.max(0, Math.min(1, n));
}

/** 状态可以是字符串，也可以是结构化对象：对象统一序列化为 JSON 文本。 */
export function stringifyState(state) {
  if (typeof state === 'string') return state;
  if (state === null || state === undefined) return '';
  try {
    return JSON.stringify(state);
  } catch {
    return String(state);
  }
}

/**
 * 按渠道上下文窗口对 state 做防御性截断：只在超出保守预算时裁剪，
 * 保留末尾最新对话片段（头部标注被截断），未超预算时原样返回（保持对象类型）。
 *
 * @param {string|object} state
 * @param {{ contextWindow?: number }} provider
 * @returns {string|object}
 */
export function truncateStateForProvider(state, provider) {
  const contextWindow = Math.max(1000, Number(provider?.contextWindow) || 128000);
  const maxChars = Math.max(1000, Math.floor(contextWindow * STATE_BUDGET_RATIO));
  const text = stringifyState(state);
  if (text.length <= maxChars) return state;
  const marker = '…（前文已按渠道上下文窗口截断，保留最近对话）\n';
  return marker + text.slice(-(maxChars - marker.length));
}

/** 剥离用户误填的 google/ 或 models/ 前缀，Gemini 只接受裸模型名。 */
export function cleanGeminiModelId(model) {
  return String(model || '').trim().replace(/^(?:google\/|models\/)+/i, '');
}

/** 已经是完整资源路径的端点不再补全，避免重复拼接 /v1/systemone 或 /v1/decisions。 */
const TERMINAL_PATH = /\/(systemone|decisions|rerank|score|completions|chat\/completions)$/i;

function ensureEndpointPath(url, protocol) {
  const out = String(url || '').trim().replace(/\/+$/, '');
  if (!out) return '';
  if (TERMINAL_PATH.test(out)) return out;
  if (protocol === 'gemini_decisions') {
    if (/\/v1(beta)?$/i.test(out)) return `${out}/decisions`;
    return `${out}/v1beta/decisions`;
  }
  if (protocol === 'openai_decisions') {
    if (/\/v1(beta)?$/i.test(out)) return `${out}/decisions`;
    return `${out}/v1/decisions`;
  }
  if (/\/v1$/i.test(out)) return `${out}/systemone`;
  return `${out}/v1/systemone`;
}

/**
 * 解析最终端点与协议。
 *
 * 规则：显式协议优先；custom/auto 时按 URL 特征推断（Gemini → gemini_decisions，
 * OpenAI → openai_decisions，其余 systemone）；Base URL 会按协议智能补全路径。
 *
 * @param {object} providerConfig { providerId, endpoint?, protocol?, customProtocol? }
 * @param {{ protocol?: string }} [options]
 * @returns {{ endpoint: string, protocol: 'systemone'|'gemini_decisions'|'openai_decisions', providerId: string }}
 */
export function resolveEndpointAndProtocol(providerConfig = {}, options = {}) {
  const provider = getDecisionProvider(providerConfig?.providerId);
  const endpointRaw = String(providerConfig?.endpoint ?? '').trim() || provider.endpoint || '';
  const configured = String(options.protocol || providerConfig?.protocol || provider.protocol || 'auto');

  let protocol;
  if (DECISION_PROTOCOLS.includes(configured)) {
    protocol = configured;
  } else if (configured === 'auto') {
    if (/generativelanguage\.googleapis\.com/i.test(endpointRaw)) protocol = 'gemini_decisions';
    else if (/api\.openai\.com/i.test(endpointRaw)) protocol = 'openai_decisions';
    else protocol = 'systemone';
  } else {
    protocol = 'systemone';
  }

  return { endpoint: ensureEndpointPath(endpointRaw, protocol), protocol, providerId: provider.id };
}

/**
 * 按渠道认证方式生成请求头：
 * - gemini 协议 / x-goog-api-key：只发 x-goog-api-key，严禁 Authorization；
 * - bearer：有 Key 才发 Authorization；
 * - none（如本地 Ollama）：不发任何认证头。
 */
export function buildDecisionHeaders(providerConfig = {}, protocol = 'systemone') {
  const provider = getDecisionProvider(providerConfig?.providerId);
  const authType = providerConfig?.authType || provider.authType;
  const key = String(providerConfig?.apiKey || '').trim();
  const headers = { 'Content-Type': 'application/json' };

  if (protocol === 'gemini_decisions' || authType === 'x-goog-api-key') {
    if (key) headers['x-goog-api-key'] = key;
  } else if (authType === 'bearer' && key) {
    headers.Authorization = `Bearer ${key}`;
  }
  if (provider.id === 'openrouter') headers['X-Title'] = APP_DISPLAY_NAME;
  return headers;
}

/**
 * 规范化端点 origin（scheme://host[:port]）：host 小写、默认端口归一（https:443 / http:80）。
 * 任何无法解析为 http/https URL 的值返回 ''，绝不把密钥绑定到空 origin。
 *
 * @param {string} endpoint
 * @returns {string}
 */
export function normalizeDecisionOrigin(endpoint) {
  const raw = String(endpoint ?? '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    if (!url.hostname) return '';
    return url.origin.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * 密钥绑定 ID：`<providerId>@<normalizedOrigin>`。
 * providerId 允许包含 `-`，origin 里不会出现 `@`，因此用首个 `@` 拆分是安全的。
 *
 * @param {string} providerId
 * @param {string} endpoint 端点 URL 或已规范化的 origin
 * @returns {string} 无效输入返回 ''
 */
export function makeDecisionKeyId(providerId, endpoint) {
  const pid = getDecisionProvider(providerId).id;
  const origin = normalizeDecisionOrigin(endpoint);
  if (!pid || !origin) return '';
  return `${pid}@${origin}`;
}

/**
 * 解析密钥绑定 ID。非绑定格式（例如旧版 plain `subq`）返回 null。
 *
 * @param {string} entryKey
 * @returns {{providerId:string, origin:string}|null}
 */
export function parseDecisionKeyBinding(entryKey) {
  const raw = String(entryKey ?? '');
  const at = raw.indexOf('@');
  if (at <= 0 || at === raw.length - 1) return null;
  const providerId = raw.slice(0, at).trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(providerId)) return null;
  if (!DECISION_PROVIDERS[providerId]) return null;
  const origin = normalizeDecisionOrigin(raw.slice(at + 1));
  if (!origin) return null;
  return { providerId, origin };
}

/** 当前渠道的生效端点（不依赖 decisionGateway，避免循环依赖）。 */
function effectiveEndpointForProvider(cfg, providerId) {
  const provider = getDecisionProvider(providerId);
  const override = String(cfg?.customEndpointsByProvider?.[provider.id] ?? '').trim();
  if (override) return override;
  if (provider.id === 'custom') return String(cfg?.baseUrl ?? '').trim();
  return String(provider.endpoint ?? '').trim();
}

function normalizeQuestionType(question) {
  return ['noul', 'choice', 'score'].includes(question?.type) ? question.type : 'noul';
}

/**
 * Gemini 的 questions 清洗：score.criteria 必须是 string[]，对象要转成有序数组，
 * 否则 Google 会直接 400。
 */
export function toGeminiQuestions(questions = {}) {
  const out = {};
  for (const [qId, question] of Object.entries(questions || {})) {
    const type = normalizeQuestionType(question);
    const entry = { type, instructions: String(question?.instructions || '') };
    if (type === 'score') {
      const criteria = question?.criteria;
      entry.criteria = Array.isArray(criteria)
        ? criteria.map((desc) => String(desc))
        : criteria && typeof criteria === 'object'
          ? Object.values(criteria).map((desc) => String(desc))
          : criteria === null || criteria === undefined
            ? []
            : [String(criteria)];
    } else if (question?.criteria !== undefined) {
      entry.criteria = question.criteria;
    }
    out[qId] = entry;
  }
  return out;
}

/**
 * OpenAI Decisions 的 questions 转换：对象 map → 数组。
 * - noul   → predicate（criteria.true / criteria.false 自然拼入 instructions）
 * - choice → choice（criteria 转 choices[{value,description}]）
 * - score  → score（criteria 转 levels[{label,description}]）
 */
export function toOpenAiQuestions(questions = {}) {
  const out = [];
  for (const [qId, question] of Object.entries(questions || {})) {
    const type = normalizeQuestionType(question);
    if (type === 'choice') {
      const criteria = question?.criteria && typeof question.criteria === 'object' && !Array.isArray(question.criteria)
        ? question.criteria
        : {};
      out.push({
        type: 'choice',
        name: qId,
        instructions: String(question?.instructions || '请从给定选项中选择最合适的一项。'),
        choices: Object.entries(criteria).map(([value, description]) => ({ value, description: String(description ?? '') })),
      });
      continue;
    }
    if (type === 'score') {
      const criteria = question?.criteria;
      const levels = Array.isArray(criteria)
        ? criteria
        : criteria && typeof criteria === 'object'
          ? Object.values(criteria)
          : criteria === null || criteria === undefined
            ? []
            : [criteria];
      out.push({
        type: 'score',
        name: qId,
        instructions: String(question?.instructions || '请给出 0 到 1 之间的连续评分。'),
        levels: levels.map((description, idx) => ({ label: String(idx), description: String(description) })),
      });
      continue;
    }
    let instructions = String(question?.instructions || '请判断该命题是否成立，并给出 0~1 的置信概率。');
    const criteria = question?.criteria;
    if (criteria && typeof criteria === 'object' && !Array.isArray(criteria)) {
      if (criteria.true) instructions += `\n成立时：${criteria.true}`;
      if (criteria.false) instructions += `\n不成立时：${criteria.false}`;
    }
    out.push({ type: 'predicate', name: qId, instructions });
  }
  return out;
}

/** 按协议构建请求体。 */
export function buildDecisionRequestBody(protocol, { model, state, questions } = {}) {
  if (protocol === 'gemini_decisions') {
    return { model: cleanGeminiModelId(model), input: stringifyState(state), questions: toGeminiQuestions(questions) };
  }
  if (protocol === 'openai_decisions') {
    return { model: String(model || ''), input: stringifyState(state), questions: toOpenAiQuestions(questions) };
  }
  return { model: String(model || ''), state, questions: questions || {} };
}

function normalizeUsage(usage, { preferTotalInput = false } = {}) {
  const u = usage && typeof usage === 'object' ? usage : {};
  const input = preferTotalInput
    ? (u.total_input_tokens ?? u.input_tokens ?? u.prompt_tokens ?? 0)
    : (u.input_tokens ?? u.prompt_tokens ?? u.total_input_tokens ?? 0);
  const output = preferTotalInput
    ? (u.total_output_tokens ?? u.output_tokens ?? u.completion_tokens ?? 0)
    : (u.output_tokens ?? u.completion_tokens ?? u.total_output_tokens ?? 0);
  return { inputTokens: Math.max(0, Number(input) || 0), outputTokens: Math.max(0, Number(output) || 0) };
}

function normalizeAnswer(raw, questionType) {
  let r;
  if (raw && typeof raw === 'object') r = raw;
  else if (typeof raw === 'number') r = { noul: raw, score: raw };
  else if (typeof raw === 'string') r = { choice: raw };
  else r = {};

  const type = ['noul', 'choice', 'score'].includes(r.type) ? r.type : questionType;
  if (r.refused === true || r.type === 'refusal') {
    return { type, refused: true, noul: 0, choice: null, score: null, confidence: 0 };
  }

  const answer = { type };
  if (type === 'noul') {
    answer.noul = clamp01(r.noul ?? r.probability ?? r.predicate ?? r.score ?? 0);
  } else if (type === 'choice') {
    answer.choice = r.choice ?? r.value ?? null;
  } else {
    const n = Number(r.score ?? r.value);
    answer.score = Number.isFinite(n) ? n : null;
  }
  if (r.probabilities && typeof r.probabilities === 'object' && !Array.isArray(r.probabilities)) {
    const probs = {};
    for (const [key, value] of Object.entries(r.probabilities)) {
      const n = Number(value);
      if (Number.isFinite(n)) probs[key] = n;
    }
    answer.probabilities = probs;
  }
  const confidence = Number(r.confidence);
  if (Number.isFinite(confidence)) answer.confidence = confidence;
  return answer;
}

/** 兼容 answers 为对象映射或数组（数组按 name/id 还原），并保证每个问题都有答案。 */
function normalizeAnswers(rawAnswers, questions) {
  const list = Array.isArray(rawAnswers) ? rawAnswers : null;
  const map = rawAnswers && typeof rawAnswers === 'object' && !Array.isArray(rawAnswers) ? rawAnswers : {};
  const out = {};
  for (const [qId, question] of Object.entries(questions || {})) {
    const type = normalizeQuestionType(question);
    let raw = map[qId];
    if (raw === undefined && list) {
      raw = list.find((item) => item && (item.name === qId || item.id === qId));
    }
    out[qId] = normalizeAnswer(raw, type);
  }
  return out;
}

/** 把任意协议的返回体归一化为统一结构（不含 latencyMs）。 */
export function normalizeDecisionResponse(protocol, payload, { model = '', questions = {} } = {}) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const answers = normalizeAnswers(p.answers ?? p.results ?? p.data, questions);
  const usage = normalizeUsage(p.usage, { preferTotalInput: protocol === 'gemini_decisions' });
  const returnedModel = String(p.model || p.model_name || model || '');
  return { model: returnedModel, answers, usage };
}

/**
 * 错误分类：输出清晰中文提示。
 * @param {{ status?: number|null, message?: string }|Error} err
 * @returns {{ code: string, status: number|null, message: string }}
 */
export function classifyDecisionError(err) {
  const status = Number(err?.status) || null;
  const raw = String(err?.message || err || '');
  if (err?.name === 'AbortError' || err?.code === 'ABORTED') {
    return { code: 'ABORTED', status, message: '请求已取消。' };
  }
  if (status === 401 || status === 403) {
    return { code: 'AUTH', status, message: 'API Key 无效或无权限（401/403）：请检查 Key 是否正确、是否属于当前渠道。' };
  }
  if (status === 404) {
    return { code: 'NOT_FOUND', status, message: '端点路径或模型 ID 不存在（404）：请核对 Base URL 与模型名。' };
  }
  if (status === 429) {
    return { code: 'RATE_LIMIT', status, message: '触发厂商限流（RPM/TPM，429）：建议切换渠道或稍后重试。' };
  }
  if (status !== null && status >= 500) {
    return { code: 'SERVER', status, message: `渠道服务端错误（${status}）：可稍后重试或切换渠道。` };
  }
  if (err instanceof TypeError || /failed to fetch|networkerror|load failed|network request failed/i.test(raw)) {
    return {
      code: 'NETWORK',
      status,
      message: '网络不可达或浏览器 CORS 拦截：可填写反代/中转 URL，或改用 OpenRouter / 本地 Ollama。',
    };
  }
  return { code: 'UNKNOWN', status, message: raw || '决策模型调用失败。' };
}

function toAdapterError(err) {
  if (err instanceof DecisionAdapterError) return err;
  const cls = classifyDecisionError(err);
  return new DecisionAdapterError(cls.message, { code: cls.code, status: cls.status, detail: String(err?.message || '') });
}

function parseRetryAfterMs(headers) {
  const raw = headers?.get?.('retry-after') ?? headers?.['retry-after'] ?? headers?.['Retry-After'];
  if (raw === undefined || raw === null || raw === '') return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return Math.max(0, Math.min(seconds * 1000, MAX_RETRY_AFTER_MS));
  const date = Date.parse(String(raw));
  if (Number.isFinite(date)) return Math.max(0, Math.min(date - Date.now(), MAX_RETRY_AFTER_MS));
  return null;
}

async function readErrorDetail(res) {
  try {
    if (typeof res?.text === 'function') return String(await res.text()).slice(0, 300);
    if (typeof res?.json === 'function') return JSON.stringify(await res.json()).slice(0, 300);
  } catch {
    // 错误体读取失败不应掩盖原始 HTTP 错误。
  }
  return '';
}

async function readResponseJson(res) {
  if (typeof res?.json === 'function') {
    try {
      return await res.json();
    } catch {
      // 落到 text 再解析。
    }
  }
  if (typeof res?.text === 'function') {
    const text = await res.text();
    if (!text) return {};
    try {
      return JSON.parse(text);
    } catch {
      throw new DecisionAdapterError('渠道返回的不是合法 JSON。', { code: 'PARSE' });
    }
  }
  return res?.body && typeof res.body === 'object' ? res.body : {};
}

async function requestJsonOnce({ endpoint, headers, body, timeoutMs, signal, fetchImpl, deadline = null }) {
  const fetchFn = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!fetchFn) throw new DecisionAdapterError('当前环境不支持 fetch。', { code: 'NO_API' });

  // 总预算优先：单次请求的超时必须夹在剩余预算内，避免多次请求各自计时累加。
  const remainingBudget = deadline ? deadline - Date.now() : Infinity;
  if (remainingBudget <= 0) {
    throw new DecisionAdapterError('决策模型请求超出总预算。', { code: 'TIMEOUT' });
  }
  const effectiveTimeout = Number.isFinite(remainingBudget) ? Math.min(timeoutMs, remainingBudget) : timeoutMs;

  const controller = new AbortController();
  let externallyAborted = false;
  let timedOut = false;
  const onExternalAbort = () => { externallyAborted = true; controller.abort(); };
  if (signal) {
    if (signal.aborted) onExternalAbort();
    else signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = effectiveTimeout > 0
    ? setTimeout(() => { timedOut = true; controller.abort(); }, effectiveTimeout)
    : null;

  const abortOutcome = () => {
    if (externallyAborted || (!timedOut && signal?.aborted)) {
      return new DecisionAdapterError('请求已取消。', { code: 'ABORTED' });
    }
    return new DecisionAdapterError(`请求超时（${Math.round(effectiveTimeout / 1000)}s）。`, { code: 'TIMEOUT' });
  };

  try {
    if (controller.signal.aborted) throw abortOutcome();
    let res;
    try {
      res = await fetchFn(endpoint, { method: 'POST', headers, body, signal: controller.signal });
    } catch (err) {
      if (err?.name === 'AbortError') throw abortOutcome();
      throw err;
    }

    const ok = res?.ok !== false && (res?.status === undefined || (res.status >= 200 && res.status < 300));
    if (!ok) {
      const status = Number(res?.status) || 500;
      const detail = await readErrorDetail(res);
      const cls = classifyDecisionError({ status, message: detail });
      throw new DecisionAdapterError(cls.message, {
        code: cls.code,
        status,
        retryAfterMs: parseRetryAfterMs(res?.headers),
        detail,
      });
    }
    return await readResponseJson(res);
  } finally {
    if (timer) clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  }
}

async function requestWithRetry(options) {
  const { retryBaseDelayMs = 400, sleep = defaultSleep, deadline = null, signal = null } = options;
  let attempt = 0;
  for (;;) {
    if (signal?.aborted) throw new DecisionAdapterError('请求已取消。', { code: 'ABORTED' });
    if (deadline && Date.now() >= deadline) {
      throw new DecisionAdapterError('决策模型请求超出总预算。', { code: 'TIMEOUT' });
    }
    try {
      return await requestJsonOnce(options);
    } catch (err) {
      const adapterErr = toAdapterError(err);
      const retryable = RETRYABLE_STATUS.includes(Number(adapterErr.status));
      if (!retryable || attempt >= MAX_RETRIES) throw adapterErr;
      const rawDelay = Number.isFinite(adapterErr.retryAfterMs)
        ? adapterErr.retryAfterMs
        : retryBaseDelayMs * (2 ** attempt);
      const remaining = deadline ? Math.max(0, deadline - Date.now()) : Infinity;
      if (deadline && remaining <= 0) throw adapterErr;
      const delay = Math.min(rawDelay, remaining);
      attempt += 1;
      if (delay > 0) await sleep(delay);
      if (signal?.aborted) throw new DecisionAdapterError('请求已取消。', { code: 'ABORTED' });
    }
  }
}

// 渠道级串行节流：同一渠道的请求排队，保证两次请求起点间隔 >= minIntervalMs。
const lastStartedAt = new Map();
const throttleQueue = new Map();

function withThrottle(key, minIntervalMs, task, { deadline = null, signal = null } = {}) {
  if (!minIntervalMs || minIntervalMs <= 0) return task();
  const previous = throttleQueue.get(key) || Promise.resolve();
  const run = previous.then(async () => {
    if (signal?.aborted) throw new DecisionAdapterError('请求已取消。', { code: 'ABORTED' });
    let wait = Math.max(0, (lastStartedAt.get(key) || 0) + minIntervalMs - Date.now());
    // 节流等待同样受总预算约束：宁可立即超时，也不空等超出预算。
    if (deadline) wait = Math.min(wait, Math.max(0, deadline - Date.now()));
    if (wait > 0) await defaultSleep(wait);
    if (signal?.aborted) throw new DecisionAdapterError('请求已取消。', { code: 'ABORTED' });
    if (deadline && Date.now() >= deadline) {
      throw new DecisionAdapterError('决策模型请求超出总预算。', { code: 'TIMEOUT' });
    }
    lastStartedAt.set(key, Date.now());
    return task();
  });
  // 队列只关心顺序，不能让一次失败卡死后续请求。
  throttleQueue.set(key, run.then(() => undefined, () => undefined));
  return run;
}

// custom + auto 模式下探测到的真实协议缓存（按最终端点）。
const autoProtocolCache = new Map();

/**
 * 标准决策调用入口（业务层唯一需要认识的接口）。
 *
 * @param {object} opts
 * @param {object} opts.providerConfig { providerId, apiKey, model, endpoint?, protocol?, minIntervalMs?, timeoutMs? }
 * @param {string|object} opts.state 语境（字符串或结构化对象）
 * @param {Record<string, { type: 'noul'|'choice'|'score', instructions: string, criteria?: any }>} opts.questions
 * @param {AbortSignal} [opts.signal]
 * @param {number} [opts.timeoutMs]
 * @param {Function} [opts.fetchImpl] 测试注入的 fetch
 * @returns {Promise<{ model: string, protocol: string, answers: object, usage: { inputTokens: number, outputTokens: number }, latencyMs: number }>}
 */
export async function callDecisionModel({
  providerConfig = {},
  state = '',
  questions = {},
  signal = null,
  timeoutMs = null,
  fetchImpl = null,
  retryBaseDelayMs = 400,
  sleepImpl = null,
} = {}) {
  const startedAt = Date.now();
  const provider = getDecisionProvider(providerConfig?.providerId);
  const merged = { ...provider, ...(providerConfig || {}), id: provider.id, providerId: provider.id };

  // custom 渠道才使用用户选择的自定义协议；内置渠道始终遵循注册表协议。
  const requestedProtocol = provider.id === 'custom'
    ? String(merged.customProtocol || merged.protocol || 'auto')
    : String(provider.protocol || 'auto');
  let { endpoint, protocol } = resolveEndpointAndProtocol(merged, { protocol: requestedProtocol });

  if (!endpoint) {
    throw new DecisionAdapterError('未配置决策模型端点：请选择渠道或填写自定义端点。', { code: 'NO_ENDPOINT' });
  }
  const apiKey = String(merged.apiKey || '');
  if (provider.requiresKey && !apiKey) {
    throw new DecisionAdapterError(`渠道「${provider.name}」需要 API Key。`, { code: 'NO_KEY' });
  }
  const model = String(merged.model || provider.defaultModel || '').trim();
  if (!model) {
    throw new DecisionAdapterError('未配置决策模型名。', { code: 'NO_MODEL' });
  }

  const minIntervalMs = clampInt(merged.minIntervalMs ?? provider.defaultMinIntervalMs, 0, 10000, 0);
  const effectiveTimeout = clampInt(timeoutMs ?? merged.timeoutMs ?? 4500, 300, 120000, 4500);
  const deadline = Date.now() + effectiveTimeout;
  const sleep = typeof sleepImpl === 'function' ? sleepImpl : defaultSleep;
  const autoProtocol = requestedProtocol === 'auto' && provider.id === 'custom';
  if (autoProtocol && autoProtocolCache.has(endpoint)) protocol = autoProtocolCache.get(endpoint);
  const safeState = truncateStateForProvider(state, provider);

  const runOnce = async (activeProtocol) => {
    const payload = await requestWithRetry({
      endpoint,
      headers: buildDecisionHeaders(merged, activeProtocol),
      body: JSON.stringify(buildDecisionRequestBody(activeProtocol, { model, state: safeState, questions })),
      timeoutMs: effectiveTimeout,
      deadline,
      signal,
      fetchImpl,
      retryBaseDelayMs,
      sleep,
    });
    return { ...normalizeDecisionResponse(activeProtocol, payload, { model, questions }), protocol: activeProtocol };
  };

  const result = await withThrottle(provider.id, minIntervalMs, async () => {
    try {
      return await runOnce(protocol);
    } catch (err) {
      // 自定义端点实际只认 OpenAI Decisions 的 input 载荷：400/422 提示缺少 input 时
      // 缓存探测结果并换协议重试一次，后续调用直接命中缓存。
      const mentionsInput = /input/i.test(`${err?.detail || ''} ${err?.message || ''}`);
      if (autoProtocol && protocol === 'systemone' && (err?.status === 400 || err?.status === 422) && mentionsInput) {
        autoProtocolCache.set(endpoint, 'openai_decisions');
        return await runOnce('openai_decisions');
      }
      throw err;
    }
  }, { deadline, signal });

  return {
    model: result.model || cleanGeminiModelId(model),
    protocol: result.protocol,
    answers: result.answers,
    usage: result.usage,
    latencyMs: Date.now() - startedAt,
  };
}

/**
 * 拉取支持在线模型列表的渠道（如 OpenRouter）的可用模型。
 * @returns {Promise<string[]>}
 */
export async function fetchDecisionProviderModels(providerConfig = {}, { fetchImpl = null, signal = null, timeoutMs = 8000 } = {}) {
  const provider = getDecisionProvider(providerConfig.providerId);
  const url = provider.modelsEndpoint;
  if (!url) return [];
  const fetchFn = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!fetchFn) throw new DecisionAdapterError('当前环境不支持 fetch。', { code: 'NO_API' });

  const headers = buildDecisionHeaders({ ...provider, ...providerConfig }, provider.protocol === 'auto' ? 'systemone' : provider.protocol);
  delete headers['Content-Type'];

  // 模型列表是可选功能：必须有独立超时，绝不因为一个不响应的端点永久锁死按钮。
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, Math.max(1, Number(timeoutMs) || 8000));
  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) onExternalAbort();
    else signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const res = await fetchFn(url, { method: 'GET', headers, signal: controller.signal });
    if (!res || res.ok === false) {
      const status = Number(res?.status) || 500;
      const cls = classifyDecisionError({ status });
      throw new DecisionAdapterError(cls.message, { code: cls.code, status });
    }
    // json 读取同样受超时信号保护，避免响应头已到、响应体悬挂。
    const payload = typeof res.json === 'function' ? await res.json() : {};
    const list = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.models) ? payload.models : [];
    return list
      .map((item) => String(item?.id || item?.name || item || ''))
      .map((id) => id.replace(/^models\//, ''))
      .filter(Boolean);
  } catch (err) {
    if (err instanceof DecisionAdapterError) throw err;
    if (timedOut || err?.name === 'AbortError') {
      throw new DecisionAdapterError(timedOut ? '模型列表请求超时（8s）。' : '模型列表请求已取消。', {
        code: timedOut ? 'TIMEOUT' : 'ABORTED',
      });
    }
    const cls = classifyDecisionError(err);
    throw new DecisionAdapterError(cls.message, { code: cls.code });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', onExternalAbort);
  }
}

/**
 * 旧配置无损迁移（幂等）：
 * - 依据旧 baseUrl 主机名反推 providerId，匹配不到则迁入 custom；
 * - 旧 apiKey / model 搬进当前渠道的映射表（不覆盖已有值）；
 * - 旧 baseUrl 若不是官方默认端点，则保存为该渠道的自定义端点覆写。
 *
 * 密钥安全（v3.3.1）：`apiKeysByProvider` 的键必须是 `providerId@normalizedOrigin`
 * 绑定 ID，值只属于该 origin；旧版 plain `providerId` 键仅在首次迁移时固化到
 * 当前生效端点的 origin，之后任何端点变化都不会把旧 Key 带去新端点。
 *
 * @param {object} decisionConfig
 * @returns {object} 同一个对象（就地迁移）
 */
export function migrateLegacyDecisionConfig(decisionConfig) {
  if (!decisionConfig || typeof decisionConfig !== 'object' || Array.isArray(decisionConfig)) return decisionConfig;
  const cfg = decisionConfig;
  const asMap = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  cfg.apiKeysByProvider = asMap(cfg.apiKeysByProvider);
  cfg.modelsByProvider = asMap(cfg.modelsByProvider);
  cfg.customEndpointsByProvider = asMap(cfg.customEndpointsByProvider);

  if (!DECISION_PROVIDERS[cfg.providerId]) {
    cfg.providerId = inferProviderIdFromEndpoint(cfg.baseUrl) || 'custom';
  } else if (
    cfg.baseUrl
    && Object.keys(cfg.apiKeysByProvider).length === 0
    && Object.keys(cfg.modelsByProvider).length === 0
    && Object.keys(cfg.customEndpointsByProvider).length === 0
  ) {
    // 尚未做过渠道化迁移（三张映射表全空）：providerId 只是 schema 默认值，
    // 此时应以旧 baseUrl 的主机名为准反推真实渠道，避免把 Nace 的 Key 记到 SubQ 名下。
    cfg.providerId = inferProviderIdFromEndpoint(cfg.baseUrl) || 'custom';
  }
  const providerId = cfg.providerId;
  const provider = getDecisionProvider(providerId);

  if (cfg.model && !cfg.modelsByProvider[providerId]) cfg.modelsByProvider[providerId] = String(cfg.model);

  const legacyEndpoint = String(cfg.baseUrl || '').trim().replace(/\/+$/, '');
  if (legacyEndpoint && !cfg.customEndpointsByProvider[providerId]) {
    const official = String(provider.endpoint || '').trim().replace(/\/+$/, '');
    if (legacyEndpoint !== official) cfg.customEndpointsByProvider[providerId] = legacyEndpoint;
  }

  if (!['systemone', 'gemini_decisions', 'openai_decisions', 'auto'].includes(cfg.customProtocol)) {
    cfg.customProtocol = 'auto';
  }

  // ---------- 密钥绑定迁移（严格 providerId + normalizedOrigin） ----------
  const rawKeyMap = cfg.apiKeysByProvider;
  /** @type {Map<string, {providerId:string, origin:string, key:string}>} */
  const bindings = new Map();
  /** 旧版 plain 键（providerId -> key）；只用于首次固化/镜像兼容，绝不跨端点复用。 */
  const plainKeys = new Map();
  for (const [entryKey, rawValue] of Object.entries(rawKeyMap)) {
    if (typeof rawValue !== 'string') continue;
    const key = rawValue.trim();
    if (!key) continue;
    const parsed = parseDecisionKeyBinding(entryKey);
    if (parsed) {
      const id = `${parsed.providerId}@${parsed.origin}`;
      if (!bindings.has(id)) bindings.set(id, { providerId: parsed.providerId, origin: parsed.origin, key });
      continue;
    }
    const plainPid = String(entryKey || '').trim();
    // 兼容 `providerId` plain 键；其他未知格式（例如旧版本意外写入的对象键）直接忽略。
    if (plainPid && DECISION_PROVIDERS[plainPid] && !plainKeys.has(plainPid)) {
      plainKeys.set(plainPid, key);
    }
  }

  const bindingsFor = (pid) => [...bindings.values()].filter((b) => b.providerId === pid);
  const effectiveOrigin = (pid) => normalizeDecisionOrigin(effectiveEndpointForProvider(cfg, pid));
  const setBinding = (pid, key) => {
    const origin = effectiveOrigin(pid);
    if (!origin || !key) return false;
    bindings.set(`${pid}@${origin}`, { providerId: pid, origin, key });
    return true;
  };

  // 1) 旧 plain 键：仅在「没有任何绑定条目」时固化到当前端点 origin（首次迁移）；
  //    或当该渠道恰好只有一条绑定时视作旧调用方/旧 UI 对同 origin 的 Key 更新（如 D3）。
  //    已有绑定且端点已变化时，plain 镜像绝不向新 origin 复制 Key。
  for (const [pid, key] of plainKeys) {
    const existing = bindingsFor(pid);
    if (existing.length === 0) {
      setBinding(pid, key);
    } else if (existing.length === 1) {
      existing[0].key = key;
    }
  }

  // 2) 旧统一 apiKey：仅当当前渠道尚无任何绑定时才可固化到当前端点 origin；
  //    若该渠道已有绑定（哪怕指向旧 origin），统一字段只是镜像，不得迁移到新端点。
  const rawUnified = typeof cfg.apiKey === 'string' ? cfg.apiKey.trim() : '';
  if (rawUnified && bindingsFor(providerId).length === 0) {
    setBinding(providerId, rawUnified);
  }

  // 3) 写回：绑定 ID 为唯一运行时来源；同时保留 plain 镜像键（值为该渠道“当前生效
  //    origin”的绑定 Key，没有则留空），供旧 UI/测试读取与工作台回显，绝不参与
  //    运行时取 Key（resolveProviderKey 只认绑定 ID）。
  const nextKeyMap = {};
  for (const [id, binding] of bindings) {
    if (binding.key) nextKeyMap[id] = binding.key;
  }
  const mirror = {};
  const mirrorPids = new Set([...plainKeys.keys(), ...bindingsFor(providerId).map(() => providerId)]);
  for (const binding of bindings.values()) mirrorPids.add(binding.providerId);
  for (const pid of mirrorPids) {
    const origin = effectiveOrigin(pid);
    const bound = origin ? nextKeyMap[`${pid}@${origin}`] : '';
    if (bound) mirror[pid] = bound;
    else if (plainKeys.has(pid) && bindingsFor(pid).length === 0) mirror[pid] = plainKeys.get(pid) || '';
  }
  cfg.apiKeysByProvider = { ...nextKeyMap, ...mirror };
  cfg.apiKey = mirror[providerId] || '';
  return cfg;
}
