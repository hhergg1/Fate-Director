/**
 * 无状态决策模型自适应网关（System One）。
 * 零本地索引：只把「语境 state + 指令 instructions + 候选文本」发给判别模型，
 * 统一取回浮点分数组，供日常微导演 / 故事链双核 / 节拍裁判复用。
 */
import { postJsonWithProxy } from './core/transport.js';
import { recordDiagnostic } from './core/diagnostics.js';
import {
  callDecisionModel,
  makeDecisionKeyId,
  migrateLegacyDecisionConfig,
  normalizeDecisionOrigin,
} from './decisionAdapter.js';
import { DECISION_PROVIDERS, DECISION_PROVIDER_IDS, getDecisionProvider } from './decisionProviders.js';

export { migrateLegacyDecisionConfig };

export const DECISION_DEFAULTS = {
  enabled: false,
  protocol: 'auto',
  baseUrl: '',
  apiKey: '',
  model: '',
  providerId: 'subq',
  customProtocol: 'auto',
  batchSize: 50,
  concurrency: 2,
  minIntervalMs: 0,
  timeoutMs: 4500,
  arcTimeoutMs: 12000,
  highHeatPolicy: 'fallback_local',
  temperature: 0.85,
  smartSilence: true,
  silenceBias: 0,
  detectedProtocol: null,
  detectedProtocolBaseUrl: '',
};

const PROTOCOL_ORDER = ['state', 'input', 'rerank'];

/** 内置三协议渠道：统一走 decisionAdapter.callDecisionModel。 */
const ADAPTER_PROVIDER_IDS = new Set(DECISION_PROVIDER_IDS.filter((id) => id !== 'custom'));
/** 失败后的短期冷却：避免端点不可达时每轮都付出协议协商的超时代价。 */
const FAILURE_COOLDOWN_MS = 60_000;
const failureCooldowns = new Map();

const cooldownKey = (providerId, endpoint) => `${providerId}::${String(endpoint || '')}`;

/** 清空失败冷却：传 providerId 清该渠道，传 endpoint 精确定位，不传则全清。 */
export function clearDecisionFailureCooldown(providerId = null, endpoint = null) {
  if (!providerId) {
    failureCooldowns.clear();
    return;
  }
  if (endpoint === null || endpoint === undefined) {
    for (const key of [...failureCooldowns.keys()]) {
      if (key.startsWith(`${providerId}::`)) failureCooldowns.delete(key);
    }
    return;
  }
  failureCooldowns.delete(cooldownKey(providerId, endpoint));
}

export function isDecisionFailureCooldownActive(providerId, endpoint, now = Date.now()) {
  const key = cooldownKey(providerId, endpoint);
  const until = failureCooldowns.get(key);
  if (!until) return false;
  if (until <= now) {
    failureCooldowns.delete(key);
    return false;
  }
  return true;
}

function markDecisionFailure(providerId, endpoint) {
  failureCooldowns.set(cooldownKey(providerId, endpoint), Date.now() + FAILURE_COOLDOWN_MS);
}

/**
 * 当前渠道的 Key：只认 `providerId@normalizedOrigin` 绑定，且必须对应当前生效端点。
 * - 同一 provider 换了端点（自定义覆写 / baseUrl / 渠道切换）→ 旧绑定不匹配 → 返回 ''；
 * - 绝不回退旧统一 `cfg.apiKey`，也不回退旧 plain 渠道键（迁移阶段已把旧值固化到
 *   当前端点 origin 的绑定里）。
 */
export function resolveProviderKey(cfg, providerId = cfg?.providerId) {
  const provider = getDecisionProvider(providerId);
  const pid = provider.id;
  const map = cfg?.apiKeysByProvider;
  if (!map || typeof map !== 'object' || Array.isArray(map)) return '';
  const endpoint = resolveDecisionEndpoint({ ...(cfg || {}), providerId: pid });
  const origin = normalizeDecisionOrigin(endpoint);
  if (!origin) return '';
  const bindingId = makeDecisionKeyId(pid, origin);
  if (!bindingId) return '';
  const bound = map[bindingId];
  return typeof bound === 'string' ? bound.trim() : '';
}

/** 当前渠道实际生效的端点（自定义覆写 > 注册表默认；custom 渠道回退旧 baseUrl）。 */
export function resolveDecisionEndpoint(cfg) {
  const provider = getDecisionProvider(cfg?.providerId);
  const override = String(cfg?.customEndpointsByProvider?.[provider.id] || '').trim();
  if (override) return override.replace(/\/+$/, '');
  if (provider.id === 'custom') return String(cfg?.baseUrl || '').trim().replace(/\/+$/, '');
  return String(provider.endpoint || '').trim().replace(/\/+$/, '');
}

/**
 * 路由判定：内置渠道一律走三协议适配器；custom 仅在明确指向旧式
 * /score 或 /rerank 网关时才保留旧协议探测逻辑。
 */
export function shouldUseDecisionAdapter(cfg) {
  const provider = getDecisionProvider(cfg?.providerId);
  if (ADAPTER_PROVIDER_IDS.has(provider.id)) return true;
  return !/\/(score|rerank)$/i.test(resolveDecisionEndpoint(cfg));
}

function computeReadiness(cfg) {
  if (!cfg.enabled) return { ready: false, reason: 'disabled', cfg, provider: getDecisionProvider(cfg.providerId), endpoint: '' };
  const provider = getDecisionProvider(cfg.providerId);
  const endpoint = resolveDecisionEndpoint(cfg);
  if (!endpoint) return { ready: false, reason: 'no_endpoint', cfg, provider, endpoint };
  if (provider.requiresKey && !resolveProviderKey(cfg, provider.id)) {
    return { ready: false, reason: 'no_key', cfg, provider, endpoint };
  }
  if (isDecisionFailureCooldownActive(provider.id, endpoint)) {
    return { ready: false, reason: 'cooldown', cfg, provider, endpoint };
  }
  return { ready: true, reason: 'ready', cfg, provider, endpoint };
}

/** 决策通道就绪度（UI 与运行时共用同一判定，杜绝「显示已就绪但实际不可用」）。 */
export function getDecisionReadiness(globalSettings) {
  return computeReadiness(getDecisionConfig(globalSettings));
}

function clampInt(value, min, max, fallback) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function clampNum(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function getDecisionConfig(globalSettings) {
  if (!globalSettings || typeof globalSettings !== 'object') return { ...DECISION_DEFAULTS };
  if (!globalSettings.decision || typeof globalSettings.decision !== 'object' || Array.isArray(globalSettings.decision)) {
    globalSettings.decision = { ...DECISION_DEFAULTS };
  }
  const cfg = globalSettings.decision;
  for (const [key, def] of Object.entries(DECISION_DEFAULTS)) {
    if (cfg[key] === undefined) cfg[key] = def;
  }
  if (!['auto', ...PROTOCOL_ORDER].includes(cfg.protocol)) cfg.protocol = 'auto';
  if (cfg.detectedProtocol && !PROTOCOL_ORDER.includes(cfg.detectedProtocol)) cfg.detectedProtocol = null;
  cfg.baseUrl = String(cfg.baseUrl || '').trim().replace(/\/+$/, '');
  // detectedProtocol 与 baseUrl 强绑定：换了端点必须重新协商，避免把旧协议打到新服务上。
  if (cfg.detectedProtocol && cfg.detectedProtocolBaseUrl !== cfg.baseUrl) {
    cfg.detectedProtocol = null;
    cfg.detectedProtocolBaseUrl = '';
  }
  cfg.apiKey = String(cfg.apiKey || '');
  cfg.model = String(cfg.model || '').trim();
  cfg.batchSize = clampInt(cfg.batchSize, 4, 200, 50);
  cfg.concurrency = clampInt(cfg.concurrency, 1, 6, 2);
  cfg.minIntervalMs = clampInt(cfg.minIntervalMs, 0, 10000, 0);
  cfg.timeoutMs = clampInt(cfg.timeoutMs, 500, 60000, 4500);
  cfg.arcTimeoutMs = clampInt(cfg.arcTimeoutMs, 1000, 120000, 12000);
  cfg.temperature = clampNum(cfg.temperature, 0.1, 3, 0.85);
  cfg.highHeatPolicy = cfg.highHeatPolicy === 'always_api' ? 'always_api' : 'fallback_local';
  cfg.smartSilence = cfg.smartSilence !== false;
  cfg.silenceBias = clampNum(cfg.silenceBias, -0.3, 0.3, 0);
  cfg.enabled = cfg.enabled === true;

  // v3.3 渠道化：旧 baseUrl / apiKey / model 无损迁入 providerId + 每渠道映射表。
  cfg.providerId = String(cfg.providerId || '');
  if (!['auto', 'systemone', 'gemini_decisions', 'openai_decisions'].includes(cfg.customProtocol)) {
    cfg.customProtocol = 'auto';
  }
  migrateLegacyDecisionConfig(cfg);
  if (!DECISION_PROVIDERS[cfg.providerId]) cfg.providerId = 'subq';
  return cfg;
}

export function isDecisionAvailable(globalSettings) {
  return getDecisionReadiness(globalSettings).ready;
}

export function buildDecisionEndpoint(baseUrl, protocol) {
  const url = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!url) return '';
  if (protocol === 'rerank') {
    if (/\/rerank$/i.test(url)) return url;
    return `${url}/rerank`;
  }
  if (/\/(score|decide|decision)$/i.test(url)) return url;
  return `${url}/score`;
}

function buildPayload(protocol, { model, state, instructions, texts }) {
  if (protocol === 'state') {
    return { model, state, instructions, candidates: texts };
  }
  if (protocol === 'input') {
    return { model, instructions, input: texts.map((candidate) => ({ state, candidate })) };
  }
  return { model, query: `${instructions}\n\n${state}`, documents: texts };
}

function normalizeScore(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * 统一提取分数组：兼容 scores / probabilities / results[] / data[]，并按 index 还原顺序。
 */
export function extractDecisionScores(payload, expectedCount = 0) {
  if (!payload || typeof payload !== 'object') return null;
  for (const key of ['scores', 'probabilities', 'logits']) {
    if (Array.isArray(payload[key])) {
      const arr = payload[key].map(normalizeScore);
      if (arr.length && arr.every((v) => v !== null)) return arr;
    }
  }
  const list = Array.isArray(payload.results)
    ? payload.results
    : Array.isArray(payload.data)
      ? payload.data
      : Array.isArray(payload.candidates)
        ? payload.candidates
        : null;
  if (!list) return null;

  const out = new Array(expectedCount || list.length).fill(null);
  let seq = 0;
  for (const item of list) {
    const score = normalizeScore(
      item?.relevance_score ?? item?.score ?? item?.probability ?? item?.logit ?? item?.value,
    );
    const rawIdx = Number(item?.index ?? item?.document_index ?? item?.id);
    const idx = Number.isInteger(rawIdx) && rawIdx >= 0 && rawIdx < out.length ? rawIdx : seq;
    if (score !== null && idx < out.length && out[idx] === null) out[idx] = score;
    seq += 1;
  }
  if (out.every((v) => v === null)) return null;
  return out.map((v) => (v === null ? 0 : v));
}

function chunk(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function runWithThrottle(batches, { concurrency, minIntervalMs }, task, budget = null) {
  const results = new Array(batches.length);
  let cursor = 0;
  let lastStart = 0;
  const workerCount = Math.max(1, Math.min(concurrency, batches.length));
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < batches.length) {
      if (budget && budget.remaining() <= 0) throw budgetTimeoutError();
      const idx = cursor;
      cursor += 1;
      if (minIntervalMs > 0) {
        let wait = Math.max(0, lastStart + minIntervalMs - Date.now());
        if (budget) wait = Math.min(wait, budget.remaining());
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
        if (budget && budget.remaining() <= 0) throw budgetTimeoutError();
        lastStart = Date.now();
      }
      results[idx] = await task(batches[idx], idx);
    }
  });
  await Promise.all(workers);
  return results.flat();
}

async function requestProtocol(protocol, { texts, state, instructions, cfg, timeoutMs, fetchImpl, host = null, signal = null }) {
  const url = buildDecisionEndpoint(cfg.baseUrl, protocol);
  const payload = buildPayload(protocol, { model: cfg.model, state, instructions, texts });
  const { json } = await postJsonWithProxy({
    url,
    headers: {
      'Content-Type': 'application/json',
      ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
    },
    body: JSON.stringify(payload),
    timeoutMs,
    host,
    corsProxyMode: 'auto',
    fetchImpl,
    signal,
  });
  const scores = extractDecisionScores(json, texts.length);
  if (!scores) throw new Error('决策模型返回体无法解析出分数数组');
  return scores;
}

/** 当前渠道的适配器请求配置：旧路径与四合一大脑共用同一套解析。 */
function buildProviderRequestConfig(cfg, provider, timeoutMs) {
  return {
    providerId: provider.id,
    apiKey: resolveProviderKey(cfg, provider.id),
    model: String(cfg?.modelsByProvider?.[provider.id] || cfg?.model || provider.defaultModel || ''),
    endpoint: String(
      cfg?.customEndpointsByProvider?.[provider.id]
      || (provider.id === 'custom' ? cfg?.baseUrl : '')
      || '',
    ),
    customProtocol: cfg?.customProtocol || 'auto',
    minIntervalMs: Number(cfg?.minIntervalMs) || 0,
    timeoutMs,
  };
}

async function negotiateProtocol({ texts, state, instructions, cfg, timeoutMs, fetchImpl, host = null, signal = null, budget = null }) {
  const byUrl = /\/rerank/i.test(cfg.baseUrl) ? 'rerank' : null;
  if (byUrl) return { protocol: byUrl };
  if (cfg.detectedProtocol) return { protocol: cfg.detectedProtocol };
  let lastErr = null;
  const sample = texts.slice(0, 2);
  for (const protocol of PROTOCOL_ORDER) {
    if (budget && budget.remaining() <= 0) throw budgetTimeoutError();
    try {
      const attemptTimeout = budget ? Math.max(300, Math.min(timeoutMs, budget.remaining())) : timeoutMs;
      const scores = await requestProtocol(protocol, { texts: sample, state, instructions, cfg, timeoutMs: attemptTimeout, fetchImpl, host, signal });
      cfg.detectedProtocol = protocol;
      cfg.detectedProtocolBaseUrl = cfg.baseUrl;
      return { protocol, sampleScores: scores, sampleCount: sample.length };
    } catch (err) {
      // 协议探测本身是控制流：记 debug 诊断而不是告警轰炸。
      recordDiagnostic({
        scope: 'decisionGateway.negotiateProtocol',
        level: 'debug',
        code: 'PROTOCOL_PROBE',
        message: err?.message || 'probe failed',
        detail: { protocol },
      });
      lastErr = err;
    }
  }
  throw lastErr || new Error('决策模型协议协商失败');
}

/** 整次打分共享的总预算：到点统一 abort，避免多批请求各自计时累加。 */
function createRequestBudget({ timeoutMs, signal }) {
  const budgetMs = Math.max(1, Number(timeoutMs) || 1);
  const controller = new AbortController();
  const deadline = Date.now() + budgetMs;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, budgetMs);
  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  return {
    signal: controller.signal,
    deadline,
    remaining: () => Math.max(0, deadline - Date.now()),
    timedOut: () => timedOut,
    dispose: () => {
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', onExternalAbort);
    },
  };
}

function budgetTimeoutError() {
  const err = new Error('决策模型请求超出总预算（timeoutMs）。');
  err.code = 'TIMEOUT';
  return err;
}

/**
 * 三协议适配器打分：把每个候选（含调用方的静默/噪音哨兵）转成一道共享 state 的
 * noul 题，按渠道单批上限分批调用 callDecisionModel，再按原始顺序还原 0~1 分数。
 *
 * @param {object} opts
 * @param {string[]} opts.texts 已清洗的候选文本（顺序即最终 scores 顺序）
 * @param {string[]} [opts.ids] 与 texts 一一对应的调用方候选 ID（缺省用序号字符串）
 * @returns {Promise<{scores:number[], durationMs:number, protocolUsed:string, supportsSilenceGate:boolean}>}
 */
export async function scoreCandidatesViaAdapter({
  texts = [],
  ids = [],
  state = '',
  instructions = '',
  cfg,
  provider,
  timeoutMs,
  signal = null,
  fetchImpl = null,
  budget = null,
}) {
  const startedAt = Date.now();
  const candidateIds = texts.map((_, i) => {
    const raw = Array.isArray(ids) ? ids[i] : undefined;
    return raw === undefined || raw === null || String(raw).trim() === '' ? String(i) : String(raw);
  });
  const providerConfig = buildProviderRequestConfig(cfg, provider, timeoutMs);
  const batchSize = Math.max(1, Number(provider.maxQuestionsPerBatch) || 50);
  const scores = new Array(texts.length).fill(0);
  let protocolUsed = provider.protocol === 'auto' ? 'auto' : provider.protocol;
  const instructionText = String(instructions || '评估该候选是否适合自然织入下一轮剧情。');

  for (let start = 0; start < texts.length; start += batchSize) {
    if (signal?.aborted) {
      throw budget?.timedOut?.() ? budgetTimeoutError() : Object.assign(new Error('请求已取消。'), { code: 'ABORTED' });
    }
    const questions = {};
    const indices = [];
    for (let i = start; i < Math.min(start + batchSize, texts.length); i += 1) {
      indices.push(i);
      questions[`cand_${i}`] = {
        type: 'noul',
        instructions: `${instructionText}\n候选内容：「${texts[i]}」\n若本轮对话仅是纯闲聊/寒暄，或该候选与当前场景、在场人物、当前话题无关，应判为否（给出低概率）。`,
        criteria: {
          true: '与当前剧情高度相关，可自然织入下一步互动',
          false: '无关、重复、突兀，或会打断当前剧情节奏',
        },
      };
    }
    const res = await callDecisionModel({
      providerConfig,
      state,
      questions,
      signal,
      timeoutMs: budget ? Math.max(300, Math.min(timeoutMs, budget.remaining())) : timeoutMs,
      fetchImpl,
    });
    protocolUsed = res.protocol;
    for (const i of indices) {
      const answer = res.answers?.[`cand_${i}`];
      const value = answer?.refused === true ? 0 : Number(answer?.noul);
      scores[i] = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
    }
  }

  const scoresById = {};
  candidateIds.forEach((id, i) => { scoresById[id] = scores[i]; });
  return {
    scores,
    ids: candidateIds,
    scoresById,
    durationMs: Date.now() - startedAt,
    protocolUsed,
    supportsSilenceGate: true,
  };
}

/**
 * 单次问题集调用：四合一大脑专用入口，**绝不分批**。
 * 一次逻辑调用 = 一次 HTTP 请求（底层仅在 429/5xx 时按既有策略重试）。
 *
 * @param {{ state?: string|object, questions?: object, globalSettings: object, timeoutMs?: number|null,
 *   fetchImpl?: Function|null, signal?: AbortSignal|null }} opts
 * @returns {Promise<{ answers: object, protocol: string, usage: object, latencyMs: number, model: string }>}
 */
export async function askDecisionQuestions({
  state = '',
  questions = {},
  globalSettings,
  timeoutMs = null,
  fetchImpl = null,
  signal = null,
} = {}) {
  const cfg = getDecisionConfig(globalSettings);
  const provider = getDecisionProvider(cfg.providerId);
  const endpoint = resolveDecisionEndpoint(cfg);
  if (!endpoint) throw new Error('决策模型未配置 Base URL');
  if (provider.requiresKey && !resolveProviderKey(cfg, provider.id)) {
    throw new Error(`渠道「${provider.name}」需要 API Key`);
  }
  if (isDecisionFailureCooldownActive(provider.id, endpoint)) {
    throw new Error('决策模型近期连续失败，已进入 60 秒冷却');
  }
  const effectiveTimeout = clampInt(timeoutMs ?? cfg.timeoutMs, 300, 120000, cfg.timeoutMs);
  try {
    const res = await callDecisionModel({
      providerConfig: buildProviderRequestConfig(cfg, provider, effectiveTimeout),
      state,
      questions,
      signal,
      timeoutMs: effectiveTimeout,
      fetchImpl,
    });
    clearDecisionFailureCooldown(provider.id, endpoint);
    return res;
  } catch (err) {
    // 用户主动取消不计入失败冷却；超时/网络/鉴权失败才冷却。
    if (!signal?.aborted) markDecisionFailure(provider.id, endpoint);
    throw err;
  }
}

/**
 * 主入口：给一组候选文本打分。
 * 内置三协议渠道走 scoreCandidatesViaAdapter；仅旧式 /score 自定义网关保留协议探测。
 *
 * @returns {{ scores:number[], durationMs:number, protocolUsed:string, supportsSilenceGate:boolean }}
 */
export async function scoreCandidates({
  items = [],
  state = '',
  instructions = '',
  globalSettings,
  timeoutMs = null,
  fetchImpl = null,
  host = null,
  onProtocolDetected = null,
  signal = null,
}) {
  const startedAt = Date.now();
  const rawItems = Array.isArray(items) ? items : [];
  // 候选清洗：统一 trim，空文本/非字符串文本视为无效候选（不发送、不参与下标对位）。
  // 每个候选保留显式 ID；返回 scores 仍与输入 items 等长（无效候选记 0），
  // 同时提供 scoredIds / scoresById 供调用方按 ID 对齐，杜绝空文本被过滤后整体错位。
  const normalized = rawItems.map((item, index) => {
    const rawText = typeof item === 'string' ? item : item?.text;
    const text = typeof rawText === 'string' ? rawText.trim() : '';
    const rawId = item && typeof item === 'object' && !Array.isArray(item) ? item.id : undefined;
    const id = typeof rawId === 'string' && rawId.trim()
      ? rawId.trim()
      : (typeof rawId === 'number' && Number.isFinite(rawId) ? String(rawId) : `cand_${index}`);
    return { id, text, index };
  });
  const valid = normalized.filter((c) => c.text.length > 0);
  const texts = valid.map((c) => c.text);
  const candidateIds = valid.map((c) => c.id);
  const buildResult = (validScores, extra = {}) => {
    const scores = normalized.map(() => 0);
    valid.forEach((c, i) => {
      const value = Number(validScores?.[i]);
      scores[c.index] = Number.isFinite(value) ? value : 0;
    });
    const scoresById = {};
    normalized.forEach((c, i) => { scoresById[c.id] = scores[i]; });
    return {
      scores,
      ids: normalized.map((c) => c.id),
      scoredIds: candidateIds,
      scoresById,
      durationMs: extra.durationMs ?? (Date.now() - startedAt),
      protocolUsed: extra.protocolUsed || 'none',
      supportsSilenceGate: extra.supportsSilenceGate !== false,
    };
  };
  if (texts.length === 0) {
    return buildResult([], { durationMs: 0, protocolUsed: 'none', supportsSilenceGate: true });
  }

  const cfg = getDecisionConfig(globalSettings);
  const provider = getDecisionProvider(cfg.providerId);
  const endpoint = resolveDecisionEndpoint(cfg);
  if (!endpoint) throw new Error('决策模型未配置 Base URL');
  if (provider.requiresKey && !resolveProviderKey(cfg, provider.id)) {
    throw new Error(`渠道「${provider.name}」需要 API Key`);
  }
  if (isDecisionFailureCooldownActive(provider.id, endpoint)) {
    throw new Error('决策模型近期连续失败，已进入 60 秒冷却');
  }
  const effectiveTimeout = clampInt(timeoutMs ?? cfg.timeoutMs, 300, 120000, cfg.timeoutMs);
  const budget = createRequestBudget({ timeoutMs: effectiveTimeout, signal });

  try {
    if (shouldUseDecisionAdapter(cfg)) {
      const result = await scoreCandidatesViaAdapter({
        texts,
        ids: candidateIds,
        state,
        instructions,
        cfg,
        provider,
        timeoutMs: effectiveTimeout,
        signal: budget.signal,
        fetchImpl,
        budget,
      });
      clearDecisionFailureCooldown(provider.id, endpoint);
      return buildResult(result.scores, {
        durationMs: result.durationMs,
        protocolUsed: result.protocolUsed,
        supportsSilenceGate: result.supportsSilenceGate,
      });
    }

    let protocol = cfg.protocol;
    let probeScores = null;
    if (cfg.protocol === 'auto') {
      const negotiated = await negotiateProtocol({
        texts, state, instructions, cfg, timeoutMs: effectiveTimeout, fetchImpl, host, signal: budget.signal, budget,
      });
      protocol = negotiated.protocol;
      probeScores = negotiated.sampleScores;
      // 协议探测成功后持久化，避免刷新后重复探测（回调优先，其次 ST 设置保存）。
      if (typeof onProtocolDetected === 'function') onProtocolDetected(protocol, cfg.baseUrl);
      else if (host?.saveSettingsDebounced) host.saveSettingsDebounced();
      // 候选本来就 ≤2 时，探测请求已经拿到了全部分数，不再重复发一次全量包。
      if (texts.length <= 2 && Array.isArray(probeScores)) {
        return buildResult(probeScores.slice(0, texts.length), {
          durationMs: Date.now() - startedAt,
          protocolUsed: protocol,
          supportsSilenceGate: protocol !== 'rerank',
        });
      }
    }

    const batches = chunk(texts, cfg.batchSize);
    const scores = await runWithThrottle(batches, cfg, (batch) => requestProtocol(protocol, {
      texts: batch,
      state,
      instructions,
      cfg,
      timeoutMs: Math.max(300, Math.min(effectiveTimeout, budget.remaining())),
      fetchImpl,
      host,
      signal: budget.signal,
    }), budget);

    clearDecisionFailureCooldown(provider.id, endpoint);
    return buildResult(scores, {
      durationMs: Date.now() - startedAt,
      protocolUsed: protocol,
      supportsSilenceGate: protocol !== 'rerank',
    });
  } catch (err) {
    // 用户主动取消不计入失败冷却；超时/网络/鉴权失败才冷却，避免每轮重复付代价。
    if (!signal?.aborted) markDecisionFailure(provider.id, endpoint);
    throw err;
  } finally {
    budget.dispose();
  }
}
