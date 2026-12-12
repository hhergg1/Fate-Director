/**
 * 无状态决策模型自适应网关（System One）。
 * 零本地索引：只把「语境 state + 指令 instructions + 候选文本」发给判别模型，
 * 统一取回浮点分数组，供日常微导演 / 故事链双核 / 节拍裁判复用。
 */

export const DECISION_DEFAULTS = {
  enabled: false,
  protocol: 'auto',
  baseUrl: '',
  apiKey: '',
  model: '',
  batchSize: 50,
  concurrency: 2,
  minIntervalMs: 0,
  timeoutMs: 4500,
  arcTimeoutMs: 12000,
  highHeatPolicy: 'fallback_local',
  temperature: 0.85,
  smartSilence: true,
  detectedProtocol: null,
  detectedProtocolBaseUrl: '',
};

const PROTOCOL_ORDER = ['state', 'input', 'rerank'];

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
    return globalSettings.decision;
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
  cfg.enabled = cfg.enabled === true;
  return cfg;
}

export function isDecisionAvailable(globalSettings) {
  const cfg = getDecisionConfig(globalSettings);
  return Boolean(cfg.enabled && cfg.baseUrl);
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

async function postJson(url, payload, { apiKey, timeoutMs, fetchImpl }) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const fetchFn = fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fetchFn) throw new Error('当前环境不支持 fetch');
    const res = await fetchFn(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller?.signal,
    });
    if (!res || !res.ok) {
      const status = res?.status ?? '?';
      let detail = '';
      try {
        const raw = await res.text();
        detail = String(raw || '').slice(0, 180);
      } catch { /* ignore */ }
      throw new Error(`决策模型 HTTP ${status}${detail ? `：${detail}` : ''}`);
    }
    const json = await res.json();
    if (json?.error) throw new Error(`决策模型返回错误：${json.error.message || json.error}`);
    return json;
  } catch (err) {
    if (err?.name === 'AbortError') throw new Error(`决策模型超时（${timeoutMs}ms）`);
    if (err instanceof TypeError) throw new Error(`决策模型网络/CORS 失败：${err.message}`);
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function chunk(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function runWithThrottle(batches, { concurrency, minIntervalMs }, task) {
  const results = new Array(batches.length);
  let cursor = 0;
  let lastStart = 0;
  const workerCount = Math.max(1, Math.min(concurrency, batches.length));
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < batches.length) {
      const idx = cursor;
      cursor += 1;
      if (minIntervalMs > 0) {
        const wait = Math.max(0, lastStart + minIntervalMs - Date.now());
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
        lastStart = Date.now();
      }
      results[idx] = await task(batches[idx], idx);
    }
  });
  await Promise.all(workers);
  return results.flat();
}

async function requestProtocol(protocol, { texts, state, instructions, cfg, timeoutMs, fetchImpl }) {
  const url = buildDecisionEndpoint(cfg.baseUrl, protocol);
  const payload = buildPayload(protocol, { model: cfg.model, state, instructions, texts });
  const json = await postJson(url, payload, { apiKey: cfg.apiKey, timeoutMs, fetchImpl });
  const scores = extractDecisionScores(json, texts.length);
  if (!scores) throw new Error('决策模型返回体无法解析出分数数组');
  return scores;
}

async function negotiateProtocol({ texts, state, instructions, cfg, timeoutMs, fetchImpl }) {
  const byUrl = /\/rerank/i.test(cfg.baseUrl) ? 'rerank' : null;
  if (byUrl) return { protocol: byUrl };
  if (cfg.detectedProtocol) return { protocol: cfg.detectedProtocol };
  let lastErr = null;
  const sample = texts.slice(0, 2);
  for (const protocol of PROTOCOL_ORDER) {
    try {
      const scores = await requestProtocol(protocol, { texts: sample, state, instructions, cfg, timeoutMs, fetchImpl });
      cfg.detectedProtocol = protocol;
      cfg.detectedProtocolBaseUrl = cfg.baseUrl;
      return { protocol, sampleScores: scores, sampleCount: sample.length };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('决策模型协议协商失败');
}

/**
 * 主入口：给一组候选文本打分。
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
}) {
  const startedAt = Date.now();
  const texts = (items || [])
    .map((item) => (typeof item === 'string' ? item : item?.text))
    .map((text) => String(text ?? '').trim())
    .filter(Boolean);
  if (texts.length === 0) return { scores: [], durationMs: 0, protocolUsed: 'none', supportsSilenceGate: true };

  const cfg = getDecisionConfig(globalSettings);
  if (!cfg.baseUrl) throw new Error('决策模型未配置 Base URL');
  const effectiveTimeout = clampInt(timeoutMs ?? cfg.timeoutMs, 300, 120000, cfg.timeoutMs);

  let protocol = cfg.protocol;
  let probeScores = null;
  if (cfg.protocol === 'auto') {
    const negotiated = await negotiateProtocol({ texts, state, instructions, cfg, timeoutMs: effectiveTimeout, fetchImpl });
    protocol = negotiated.protocol;
    probeScores = negotiated.sampleScores;
    // 协议探测成功后持久化，避免刷新后重复探测（回调优先，其次 ST 设置保存）。
    if (typeof onProtocolDetected === 'function') onProtocolDetected(protocol, cfg.baseUrl);
    else if (host?.saveSettingsDebounced) host.saveSettingsDebounced();
    // 候选本来就 ≤2 时，探测请求已经拿到了全部分数，不再重复发一次全量包。
    if (texts.length <= 2 && Array.isArray(probeScores)) {
      return {
        scores: probeScores.slice(0, texts.length),
        durationMs: Date.now() - startedAt,
        protocolUsed: protocol,
        supportsSilenceGate: protocol !== 'rerank',
      };
    }
  }

  const batches = chunk(texts, cfg.batchSize);
  const scores = await runWithThrottle(batches, cfg, (batch) => requestProtocol(protocol, {
    texts: batch,
    state,
    instructions,
    cfg,
    timeoutMs: effectiveTimeout,
    fetchImpl,
  }));

  return {
    scores,
    durationMs: Date.now() - startedAt,
    protocolUsed: protocol,
    supportsSilenceGate: protocol !== 'rerank',
  };
}

const TEST_STATE = '深夜的便利店门口，刚下过雨，地面反光。玩家与一位嘴硬但心软的旧友偶遇，气氛微妙，对方手里拎着两罐热咖啡。';
const TEST_INSTRUCTIONS = '评估每条候选是否适合自然织入下一轮剧情。凡与当前场景氛围、在场人物冲突，或仅字面沾边而无实质互动价值的，评 0 分。';
const TEST_POSITIVE = '旧友把其中一罐咖啡塞过来，嘴上嫌弃却先替玩家拉开拉环。';
const TEST_NEGATIVE = '便利店店员突然开始背诵圆周率，并邀请两人一起参加数学竞赛。';

/**
 * 真·双候选连通测试：正例 vs 负例，正例分严格高于负例才亮绿灯。
 */
export async function testDecisionGateway(draftConfig = {}, fetchImpl = null) {
  const globalSettings = { decision: { ...DECISION_DEFAULTS, ...draftConfig, enabled: true } };
  const startedAt = Date.now();
  try {
    const res = await scoreCandidates({
      items: [{ text: TEST_POSITIVE }, { text: TEST_NEGATIVE }],
      state: TEST_STATE,
      instructions: `${TEST_INSTRUCTIONS} 其中一条明显违和、一条高度契合，请拉开差距。`,
      globalSettings,
      timeoutMs: draftConfig.timeoutMs || DECISION_DEFAULTS.timeoutMs,
      fetchImpl,
    });
    const positiveScore = res.scores[0];
    const negativeScore = res.scores[1];
    const passed = Number.isFinite(positiveScore) && Number.isFinite(negativeScore) && positiveScore > negativeScore;
    return {
      ok: passed,
      passed,
      protocolUsed: res.protocolUsed,
      durationMs: res.durationMs || (Date.now() - startedAt),
      positiveScore,
      negativeScore,
      supportsSilenceGate: res.supportsSilenceGate,
      message: passed
        ? `✅ 连通成功：正例 ${positiveScore.toFixed(3)} > 负例 ${negativeScore.toFixed(3)} · 协议 ${res.protocolUsed} · ${res.durationMs}ms`
        : `⚠️ 已连通但判别倒挂：正例 ${positiveScore?.toFixed?.(3) ?? positiveScore} ≤ 负例 ${negativeScore?.toFixed?.(3) ?? negativeScore}（建议换模型或改协议）`,
    };
  } catch (err) {
    return {
      ok: false,
      passed: false,
      protocolUsed: draftConfig.protocol || 'auto',
      durationMs: Date.now() - startedAt,
      positiveScore: null,
      negativeScore: null,
      supportsSilenceGate: true,
      message: `❌ 连通失败：${err?.message || err}`,
    };
  }
}
