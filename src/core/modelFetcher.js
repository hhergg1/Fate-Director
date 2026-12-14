/**
 * 通用模型列表拉取器（纯 Fetch 驱动，零第三方依赖）。
 *
 * 覆盖：OpenAI 兼容官方端点 / OneAPI / NewAPI 中转 / OpenRouter / Google Gemini /
 * Anthropic / 本地 Ollama。API Key 永远只走请求头，绝不拼进 URL 查询串。
 */

export const DEFAULT_MODELS_TIMEOUT_MS = 8000;

export class ModelFetchError extends Error {
  constructor(message, { code = 'MODEL_FETCH_FAILED', status = null, tone = 'err' } = {}) {
    super(message);
    this.name = 'ModelFetchError';
    this.code = code;
    this.status = status;
    this.tone = tone;
  }
}

function trimUrl(raw) {
  return String(raw ?? '').trim().replace(/\/+$/, '');
}

function isGeminiUrl(url) {
  return /generativelanguage\.googleapis\.com/i.test(String(url));
}
function isAnthropicUrl(url) {
  return /api\.anthropic\.com/i.test(String(url));
}
function isOllamaUrl(url) {
  return /(^|\/\/|:)11434(\/|$)/.test(String(url));
}
function isNetworkError(err) {
  return err instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(String(err?.message || ''));
}

/**
 * 从任意 Base URL 推导模型列表端点。
 * @param {string} rawUrl
 * @param {string} [protocolHint] 'openai' | 'gemini' | 'gemini_decisions' | 'ollama' | 'auto'
 * @returns {string} 主端点（无法推导时为空串）
 */
export function deriveModelsUrl(rawUrl, protocolHint = 'auto') {
  const input = trimUrl(rawUrl);
  if (!input) return '';
  const hint = String(protocolHint || 'auto').toLowerCase();

  if (isGeminiUrl(input) || hint === 'gemini' || hint === 'gemini_decisions') {
    return `${new URL(input).origin}/v1beta/models`;
  }
  if (isAnthropicUrl(input)) return `${new URL(input).origin}/v1/models`;
  if (isOllamaUrl(input) || hint === 'ollama') return `${new URL(input).origin}/v1/models`;

  let base = input;
  const suffixes = ['/chat/completions', '/completions', '/responses', '/messages', '/systemone', '/decisions', '/models'];
  const lower = base.toLowerCase();
  for (const suffix of suffixes) {
    if (lower.endsWith(suffix)) {
      base = base.slice(0, -suffix.length);
      break;
    }
  }
  base = base.replace(/\/+$/, '');
  if (/\/(v1|v1beta|api\/v1|api\/v2)$/i.test(base)) return `${base}/models`;
  if (!/\/(v1|v1beta|api\/v1)(\/|$)/i.test(base)) return `${base}/v1/models`;
  return `${base}/models`;
}

/**
 * 端点候选（按尝试顺序）：主端点 → Ollama /api/tags → 裸域 /models 回退。
 */
export function deriveModelsUrlCandidates(rawUrl, protocolHint = 'auto') {
  const primary = deriveModelsUrl(rawUrl, protocolHint);
  if (!primary) return [];
  const input = trimUrl(rawUrl);
  const out = [primary];
  const ollama = isOllamaUrl(input) || String(protocolHint || '').toLowerCase() === 'ollama';
  if (ollama) {
    try { out.push(`${new URL(input).origin}/api/tags`); } catch { /* ignore */ }
  }
  // 只有裸域 / 自定义前缀才需要 /v1/models → /models 的 404 回退；
  // 用户已显式给出 /v1、/api/v1 等版本段时不再猜测。
  const special = ollama || isGeminiUrl(input) || isAnthropicUrl(input);
  const hasVersion = /\/(v1|v1beta|api\/v1|api\/v2)(\/|$)/i.test(input);
  if (!special && !hasVersion && primary.endsWith('/v1/models')) {
    out.push(`${primary.slice(0, -'/v1/models'.length)}/models`);
  }
  return [...new Set(out)];
}

/**
 * 多格式响应解析：OpenAI { data }、Ollama/Gemini { models }、{ items }、顶层数组。
 * 全部清洗为裸模型名（剥离 models/ 前缀）、去重；内置推荐项永远置顶。
 */
export function parseModelsPayload(json, preferredModels = []) {
  const raw = [];
  if (Array.isArray(json)) raw.push(...json);
  else if (Array.isArray(json?.data)) raw.push(...json.data);
  else if (Array.isArray(json?.models)) raw.push(...json.models);
  else if (Array.isArray(json?.items)) raw.push(...json.items);
  else if (Array.isArray(json?.data?.models)) raw.push(...json.data.models);

  const cleaned = [];
  for (const item of raw) {
    const rawId = typeof item === 'string'
      ? item
      : item?.id ?? item?.name ?? item?.model ?? item?.model_name ?? '';
    const id = String(rawId ?? '').trim().replace(/^models\//, '').trim();
    if (id) cleaned.push(id);
  }

  const preferred = [...new Set((Array.isArray(preferredModels) ? preferredModels : [])
    .map((id) => String(id ?? '').trim())
    .filter(Boolean))];
  const preferredSet = new Set(preferred);
  const rest = [...new Set(cleaned)]
    .filter((id) => !preferredSet.has(id))
    .sort((a, b) => a.localeCompare(b, 'en'));
  return [...preferred, ...rest];
}

function buildModelHeaders({ url, apiKey, protocolHint }) {
  const key = String(apiKey ?? '').trim();
  const hint = String(protocolHint || 'auto').toLowerCase();
  const headers = { Accept: 'application/json' };
  if (isGeminiUrl(url) || hint === 'gemini_decisions') {
    if (key) headers['x-goog-api-key'] = key;
    return headers;
  }
  if (isAnthropicUrl(url)) {
    if (key) headers['x-api-key'] = key;
    headers['anthropic-version'] = '2023-06-01';
    return headers;
  }
  if (key) headers.Authorization = `Bearer ${key}`;
  return headers;
}

async function requestWithProxy(fetchFn, url, init, { host = null, corsProxyMode = 'auto' } = {}) {
  try {
    return await fetchFn(url, init);
  } catch (err) {
    if (!isNetworkError(err) || corsProxyMode === 'never') throw err;
    const csrf = host?.getRequestHeaders?.() || {};
    return fetchFn(`/proxy/${encodeURIComponent(url)}`, { ...init, headers: { ...init.headers, ...csrf } });
  }
}

function classifyHttpError(status, kind) {
  if (status === 401 || status === 403) {
    return new ModelFetchError('API Key 无效或无权访问模型列表。', { code: 'AUTH', status });
  }
  if (status === 404 || status === 405) {
    return new ModelFetchError(
      kind === 'decision'
        ? '该接口不支持在线拉取模型列表；已保留内置推荐模型，也可直接手填。'
        : '该接口不支持在线拉取模型列表，请直接手填模型名。',
      { code: 'UNSUPPORTED', status, tone: 'muted' },
    );
  }
  if (status === 429) {
    return new ModelFetchError('请求过于频繁，请稍后重试。', { code: 'RATE_LIMIT', status });
  }
  if (status >= 500) {
    return new ModelFetchError(`模型列表接口异常（HTTP ${status}），可稍后重试或手填。`, { code: 'SERVER', status });
  }
  return new ModelFetchError(`拉取模型列表失败（HTTP ${status || '?'}）。`, { code: 'HTTP', status });
}

/**
 * 拉取模型列表。
 * @returns {Promise<{models:string[], url:string, usedFallback:boolean}>}
 */
export async function fetchModelList({
  rawUrl,
  protocolHint = 'auto',
  apiKey = '',
  providerId = '',
  kind = 'writer',
  preferredModels = [],
  signal = null,
  timeoutMs = DEFAULT_MODELS_TIMEOUT_MS,
  fetchImpl = null,
  host = null,
  corsProxyMode = 'auto',
} = {}) {
  const candidates = deriveModelsUrlCandidates(rawUrl, protocolHint);
  if (!candidates.length) throw new ModelFetchError('请先填写有效的 Base URL / Endpoint。', { code: 'NO_URL' });
  const fetchFn = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!fetchFn) throw new ModelFetchError('当前环境不支持 fetch。', { code: 'NO_API' });

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timedOut = false;
  const timer = controller
    ? setTimeout(() => { timedOut = true; controller.abort(); }, Math.max(1, Number(timeoutMs) || DEFAULT_MODELS_TIMEOUT_MS))
    : null;
  const onExternalAbort = () => controller?.abort();
  if (signal && controller) {
    if (signal.aborted) onExternalAbort();
    else signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const effectiveSignal = controller?.signal || signal || undefined;

  let lastError = null;
  try {
    for (const url of candidates) {
      const headers = buildModelHeaders({ url, apiKey, protocolHint });
      let res;
      try {
        res = await requestWithProxy(fetchFn, url, { method: 'GET', headers, signal: effectiveSignal }, { host, corsProxyMode });
      } catch (err) {
        if (err?.name === 'AbortError' || effectiveSignal?.aborted) throw err;
        if (isNetworkError(err)) throw err;
        lastError = err;
        continue;
      }
      if (!res || res.ok === false) {
        const status = Number(res?.status) || 0;
        if (status === 404 || status === 405) {
          lastError = classifyHttpError(status, kind);
          continue;
        }
        throw classifyHttpError(status, kind);
      }
      let payload = {};
      try {
        payload = typeof res.json === 'function' ? await res.json() : {};
      } catch (err) {
        lastError = new ModelFetchError(`模型列表响应不是合法 JSON：${err?.message || err}`, { code: 'PARSE' });
        continue;
      }
      const models = parseModelsPayload(payload, preferredModels);
      if (models.length) return { models, url, usedFallback: url !== candidates[0] };
      lastError = new ModelFetchError('接口返回了空模型列表，请检查地址或手填模型名。', { code: 'EMPTY', tone: 'muted' });
    }
    throw lastError || new ModelFetchError('未能获取模型列表。', { code: 'EMPTY', tone: 'muted' });
  } catch (err) {
    if (err instanceof ModelFetchError) throw err;
    if (timedOut || err?.name === 'AbortError') {
      if (!timedOut && signal?.aborted) throw new ModelFetchError('已取消拉取。', { code: 'ABORTED', tone: 'muted' });
      throw new ModelFetchError('拉取模型超时（8 秒），请检查地址或手填模型名。', { code: 'TIMEOUT' });
    }
    if (isNetworkError(err)) {
      throw new ModelFetchError('网络不可达或浏览器 CORS 跨域拦截：建议手填模型名，或使用支持跨域的中转 / 反代。', { code: 'NETWORK' });
    }
    throw new ModelFetchError(String(err?.message || err), { code: 'UNKNOWN' });
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener?.('abort', onExternalAbort);
  }
}
