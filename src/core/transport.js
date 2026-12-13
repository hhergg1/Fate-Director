/**
 * 统一网络传输层（v3）。
 * 收口：自定义标头解析、酒馆 CSRF、CORS /proxy/ 回退、超时与错误归一化。
 * 服务于旁路编剧（OpenAI / Gemini / ST Connection Profile）与决策模型网关。
 */
import { reportError } from './diagnostics.js';

export class TransportError extends Error {
  constructor(message, { code = 'HTTP_ERROR', status = null, detail = '' } = {}) {
    super(message);
    this.name = 'TransportError';
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

export function parseCustomHeaders(raw) {
  const result = {};
  const text = String(raw || '').trim();
  if (!text) return result;

  if (text.startsWith('{')) {
    try {
      const obj = JSON.parse(text);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        for (const [k, v] of Object.entries(obj)) {
          const key = String(k).trim();
          const val = String(v ?? '').replace(/[\r\n]+/g, ' ').trim();
          if (key && /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(key) && val !== '') {
            result[key] = val;
          }
        }
        return result;
      }
    } catch (err) {
      reportError('transport.parseCustomHeaders.json', err);
    }
  }

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue;
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0) continue;
    const key = trimmed.slice(0, colonIdx).trim();
    const val = trimmed.slice(colonIdx + 1).replace(/[\r\n]+/g, ' ').trim();
    if (key && /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(key) && val !== '') {
      result[key] = val;
    }
  }
  return result;
}

export function formatCustomHeadersAsYaml(raw) {
  const parsed = parseCustomHeaders(raw);
  const entries = Object.entries(parsed);
  if (entries.length === 0) return '';
  return entries.map(([k, v]) => `${k}: ${JSON.stringify(String(v))}`).join('\n');
}

export function applyStCsrfHeaders(headers, host) {
  const out = { ...headers };
  try {
    const stHeaders = typeof host?.getRequestHeaders === 'function' ? host.getRequestHeaders() : null;
    if (stHeaders && typeof stHeaders === 'object') {
      for (const [k, v] of Object.entries(stHeaders)) {
        if (k.toLowerCase() === 'x-csrf-token' && v) out[k] = v;
      }
    }
  } catch (err) {
    reportError('transport.applyStCsrfHeaders', err);
  }
  return out;
}

function isNetworkOrCorsFailure(err) {
  if (!err || err.name === 'AbortError') return false;
  const msg = String(err.message || err).toLowerCase();
  return err instanceof TypeError || msg.includes('failed to fetch') || msg.includes('networkerror') || msg.includes('cors');
}

function buildCorsHintError(detail) {
  return new TransportError(
    `${detail}。请任选其一解决：① 在 SillyTavern 的 config.yaml 设置 enableCorsProxy: true 并重启酒馆；② 将接口配置进酒馆 Connection Profile 后改选「酒馆已配 Connection Profile」`,
    { code: 'CORS_BLOCKED', detail },
  );
}

async function sendWithCorsProxyFallback(fetchFn, url, { headers, body, signal }, host, corsProxyMode = 'auto') {
  const proxyUrl = `/proxy/${encodeURIComponent(url)}`;
  if (corsProxyMode === 'always') {
    const proxyRes = await fetchFn(proxyUrl, { method: 'POST', headers: applyStCsrfHeaders(headers, host), body, signal });
    if (proxyRes.status === 404 || proxyRes.status === 403) {
      throw buildCorsHintError(`酒馆 /proxy/ 未开启或被拒绝 (HTTP ${proxyRes.status})`);
    }
    return { res: proxyRes, viaProxy: true };
  }

  try {
    const res = await fetchFn(url, { method: 'POST', headers, body, signal });
    return { res, viaProxy: false };
  } catch (err) {
    if (!isNetworkOrCorsFailure(err) || corsProxyMode === 'never') {
      if (isNetworkOrCorsFailure(err)) throw buildCorsHintError('直连被浏览器跨域 (CORS) 或网络策略拦截 (Failed to fetch)');
      throw err;
    }
    try {
      const proxyRes = await fetchFn(proxyUrl, { method: 'POST', headers: applyStCsrfHeaders(headers, host), body, signal });
      if (proxyRes.status === 404 || proxyRes.status === 403) {
        throw buildCorsHintError(`浏览器跨域 (CORS) 拦截直连，且酒馆 /proxy/ 未开启 (HTTP ${proxyRes.status})`);
      }
      return { res: proxyRes, viaProxy: true };
    } catch (proxyErr) {
      if (proxyErr?.code === 'CORS_BLOCKED') throw proxyErr;
      throw buildCorsHintError('浏览器跨域 (CORS) 拦截直连，且转发 /proxy/ 失败');
    }
  }
}

/**
 * 统一 POST JSON：自动在直连失败时回退到酒馆 /proxy/ 并附带 CSRF 头。
 * @returns {Promise<{json:any, viaProxy:boolean}>}
 */
export async function postJsonWithProxy({
  url,
  headers = {},
  body,
  timeoutMs = 0,
  signal = null,
  host = null,
  corsProxyMode = 'auto',
  fetchImpl = null,
}) {
  const fetchFn = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!fetchFn) throw new TransportError('当前环境不支持 fetch', { code: 'NO_API' });

  // 外部 signal（如故事链任务取消）与内部超时必须同时生效，等价于 AbortSignal.any。
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let externallyAborted = false;
  let timedOut = false;
  const onExternalAbort = () => {
    externallyAborted = true;
    controller?.abort();
  };
  if (signal && controller) {
    if (signal.aborted) onExternalAbort();
    else signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = controller && timeoutMs > 0
    ? setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs)
    : null;
  const effectiveSignal = controller?.signal || signal || undefined;

  try {
    const { res, viaProxy } = await sendWithCorsProxyFallback(
      fetchFn,
      url,
      { headers, body, signal: effectiveSignal },
      host,
      corsProxyMode,
    );
    if (!res || !res.ok) {
      const status = res?.status ?? null;
      let detail = '';
      if (typeof res?.text === 'function') {
        try {
          detail = String(await res.text()).slice(0, 180);
        } catch (err) {
          reportError('transport.postJsonWithProxy.readErrorBody', err, { status });
        }
      }
      throw new TransportError(`HTTP ${status ?? '?'}${detail ? `：${detail}` : ''}`, { code: 'HTTP_ERROR', status, detail });
    }
    let json;
    try {
      json = await res.json();
    } catch (err) {
      throw new TransportError(`响应不是合法 JSON：${err?.message || err}`, { code: 'PARSE_ERROR', detail: String(err?.message || err) });
    }
    if (json?.error) {
      throw new TransportError(`接口返回错误：${json.error.message || json.error}`, {
        code: 'HTTP_ERROR',
        detail: JSON.stringify(json.error).slice(0, 180),
      });
    }
    return { json, viaProxy };
  } catch (err) {
    if (err instanceof TransportError) throw err;
    if (err?.name === 'AbortError') {
      const abortedByCaller = externallyAborted || (!timedOut && Boolean(signal?.aborted));
      throw new TransportError(
        abortedByCaller ? '请求已取消' : `请求超时（${timeoutMs}ms）`,
        { code: abortedByCaller ? 'ABORTED' : 'TIMEOUT', detail: err?.message || '' },
      );
    }
    if (isNetworkOrCorsFailure(err)) throw buildCorsHintError('网络请求失败 (Failed to fetch)');
    throw new TransportError(String(err?.message || err), { code: 'HTTP_ERROR', detail: String(err?.stack || '').slice(0, 300) });
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && controller) signal.removeEventListener('abort', onExternalAbort);
  }
}

export function resolveTimeoutMs(globalSettings) {
  const value = globalSettings?.writerApi?.timeoutMs;
  if (value === undefined || value === null || value === '') return 90000;
  const raw = Number(value);
  if (!Number.isFinite(raw)) return 90000;
  if (raw <= 0) return 0;
  return Math.max(2000, Math.min(600000, raw));
}

function resolveMaxTokens(globalSettings, override = null) {
  const explicit = Number(override);
  if (Number.isFinite(explicit) && explicit > 0) return Math.floor(explicit);
  const configured = Number(globalSettings?.architect?.maxTokens);
  return Number.isFinite(configured) && configured > 0 ? Math.floor(configured) : 0;
}

function resolveProfileName(host, profileId) {
  try {
    const cm = host?.extensionSettings?.connectionManager;
    const profiles = Array.isArray(cm?.profiles)
      ? cm.profiles
      : (cm?.profiles && typeof cm.profiles === 'object' ? Object.values(cm.profiles) : []);
    const found = profiles.find((p) => p && p.id === profileId);
    return found ? (found.name || found.model || profileId) : `Profile:${profileId}`;
  } catch (err) {
    reportError('transport.resolveProfileName', err, { profileId });
    return `Profile:${profileId}`;
  }
}

/**
 * 旁路 LLM 请求：st_profile / openai / gemini / mechanical。
 * 绝不触碰 SillyTavern 主通道（generateQuietPrompt / generateRaw）。
 */
export async function requestLlmBypass({
  systemPrompt,
  userPrompt,
  maxTokens = null,
  ignoreMaxTokenLimit = false,
  globalSettings,
  host = null,
  signal = null,
  fetchImpl = null,
}) {
  const api = globalSettings?.writerApi || {};
  const timeoutMs = resolveTimeoutMs(globalSettings);
  const effectiveMaxTokens = ignoreMaxTokenLimit ? 0 : resolveMaxTokens(globalSettings, maxTokens);
  const mode = api.mode || 'auto';
  const corsProxyMode = api.corsProxy || 'auto';

  if (mode === 'mechanical') {
    throw new TransportError('mechanical_only', { code: 'MECHANICAL_ONLY' });
  }

  if ((mode === 'st_profile' || (mode === 'auto' && api.profileId)) && host?.ConnectionManagerRequestService?.sendRequest) {
    // 外部 signal（故事链取消）与内部超时必须同时生效，且异常要能区分 ABORTED / TIMEOUT。
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let externallyAborted = false;
    let timedOut = false;
    let abortListener = null;
    const onExternalAbort = () => {
      externallyAborted = true;
      controller?.abort();
    };
    if (signal && controller) {
      if (signal.aborted) onExternalAbort();
      else signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const timer = controller && timeoutMs > 0
      ? setTimeout(() => {
        timedOut = true;
        controller.abort(new Error('timeout'));
      }, timeoutMs)
      : null;
    try {
      const yamlHeaders = formatCustomHeadersAsYaml(api.customHeaders);
      const customOpts = { stream: false, extractData: true, includePreset: true, signal: controller?.signal };
      const overridePayload = yamlHeaders ? { custom_include_headers: yamlHeaders } : undefined;
      const request = host.ConnectionManagerRequestService.sendRequest(
        api.profileId,
        [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        effectiveMaxTokens > 0 ? effectiveMaxTokens : undefined,
        customOpts,
        overridePayload,
      );
      let resp;
      if (controller) {
        const abortPromise = new Promise((_, reject) => {
          abortListener = () => reject(Object.assign(new Error(timedOut ? 'timeout' : 'aborted'), { name: 'AbortError' }));
          if (controller.signal.aborted) abortListener();
          else controller.signal.addEventListener('abort', abortListener, { once: true });
        });
        resp = await Promise.race([request, abortPromise]);
      } else {
        resp = await request;
      }
      const content = typeof resp === 'string' ? resp : resp?.content || resp?.choices?.[0]?.message?.content || '';
      return { content, modelName: resolveProfileName(host, api.profileId), viaProxy: false };
    } catch (err) {
      if (err?.name === 'AbortError') {
        const abortedByCaller = externallyAborted || (!timedOut && Boolean(signal?.aborted));
        throw new TransportError(
          abortedByCaller ? '请求已取消' : `请求超时（${Math.round(timeoutMs / 1000)}s）`,
          { code: abortedByCaller ? 'ABORTED' : 'TIMEOUT', detail: err?.message || '' },
        );
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onExternalAbort);
      if (abortListener && controller) controller.signal.removeEventListener('abort', abortListener);
    }
  }

  if (!api.endpoint || !api.model) {
    throw new TransportError('no_api_configured', { code: 'NO_API' });
  }

  const extraHeaders = parseCustomHeaders(api.customHeaders);
  const isGemini = mode === 'gemini' || api.endpoint.includes('generativelanguage.googleapis.com');

  if (isGemini) {
    const base = api.endpoint.replace(/\/$/, '');
    const url = base.includes(':generateContent')
      ? base
      : `${base}/models/${encodeURIComponent(api.model)}:generateContent`;
    const headers = {
      'Content-Type': 'application/json',
      ...(api.apiKey ? { 'x-goog-api-key': api.apiKey } : {}),
      ...extraHeaders,
    };
    const generationConfig = { temperature: 0.75 };
    if (effectiveMaxTokens > 0) generationConfig.maxOutputTokens = effectiveMaxTokens;
    const body = JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      generationConfig,
    });
    const { json, viaProxy } = await postJsonWithProxy({ url, headers, body, timeoutMs, signal, host, corsProxyMode, fetchImpl });
    const content = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    return { content, modelName: api.model, viaProxy };
  }

  const base = api.endpoint.replace(/\/$/, '');
  const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
  const headers = { 'Content-Type': 'application/json', ...extraHeaders };
  if (api.apiKey) headers.Authorization = `Bearer ${api.apiKey}`;
  const payload = {
    model: api.model,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    temperature: 0.75,
  };
  if (effectiveMaxTokens > 0) payload.max_tokens = effectiveMaxTokens;
  const { json, viaProxy } = await postJsonWithProxy({
    url,
    headers,
    body: JSON.stringify(payload),
    timeoutMs,
    signal,
    host,
    corsProxyMode,
    fetchImpl,
  });
  const content = json?.choices?.[0]?.message?.content || '';
  return { content, modelName: api.model, viaProxy };
}
