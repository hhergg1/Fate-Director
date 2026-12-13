/**
 * 内置决策模型渠道注册表（System One）。
 *
 * 每个渠道描述「端点 / 协议 / 认证方式 / 默认模型 / 容量与限流特征」，
 * 供设置 UI 下拉选择、适配器解析端点与请求头、以及旧配置迁移反推渠道使用。
 *
 * 纯数据 + 纯函数，无 DOM / 无网络，Node 与浏览器均可安全导入。
 */

/**
 * @typedef {object} DecisionProvider
 * @property {string} id
 * @property {string} name
 * @property {'systemone'|'gemini_decisions'|'openai_decisions'|'auto'} protocol
 * @property {string} endpoint
 * @property {'bearer'|'x-goog-api-key'|'none'} authType
 * @property {boolean} requiresKey
 * @property {string} defaultModel
 * @property {string[]} models
 * @property {string} [modelsEndpoint] 支持在线拉取模型列表的渠道
 * @property {number} contextWindow
 * @property {number} maxQuestionsPerBatch
 * @property {number} defaultMinIntervalMs
 * @property {boolean} supportsModelFetch
 * @property {string} note
 */

/** @type {Record<string, DecisionProvider>} */
export const DECISION_PROVIDERS = {
  subq: {
    id: 'subq',
    name: 'SubQ（Subquadratic）',
    protocol: 'systemone',
    endpoint: 'https://api.subq.ai/v1/systemone',
    authType: 'bearer',
    requiresKey: true,
    defaultModel: 'subq-snap-1.3',
    models: ['subq-snap-1.3', 'subq-snap-latest'],
    contextWindow: 384000,
    maxQuestionsPerBatch: 128,
    defaultMinIntervalMs: 0,
    supportsModelFetch: false,
    note: '384K 超长上下文 · 通用决策首选',
  },
  liquid: {
    id: 'liquid',
    name: 'Liquid AI',
    protocol: 'systemone',
    endpoint: 'https://api.liquid.ai/decisions/v1/systemone',
    authType: 'bearer',
    requiresKey: true,
    defaultModel: 'd1.3-ultra',
    models: ['d1.3-ultra', 'd1.3', 'd1.2-ultra', 'd1.2'],
    contextWindow: 64000,
    maxQuestionsPerBatch: 100,
    defaultMinIntervalMs: 0,
    supportsModelFetch: false,
    note: '64K 上下文 · 精排判别强',
  },
  nace: {
    id: 'nace',
    name: 'Nace AI · Drex',
    protocol: 'systemone',
    endpoint: 'https://console.nace.ai/v1/systemone',
    authType: 'bearer',
    requiresKey: true,
    defaultModel: 'drex-max-v1.2',
    models: ['drex-max-v1.2', 'drex-latest'],
    contextWindow: 262144,
    maxQuestionsPerBatch: 60,
    defaultMinIntervalMs: 650,
    supportsModelFetch: false,
    note: '262K 上下文 · 需遵守 650ms 节流',
  },
  gemini: {
    id: 'gemini',
    name: 'Google Gemini Decisions',
    protocol: 'gemini_decisions',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/decisions',
    authType: 'x-goog-api-key',
    requiresKey: true,
    defaultModel: 'gemini-decision-1',
    models: ['gemini-decision-1'],
    contextWindow: 262144,
    maxQuestionsPerBatch: 100,
    defaultMinIntervalMs: 400,
    supportsModelFetch: false,
    note: '262K 上下文 · 有免费额度',
  },
  typesafe: {
    id: 'typesafe',
    name: 'TypeSafe · Jev',
    protocol: 'systemone',
    endpoint: 'https://api.typesafe.ai/v1/systemone',
    authType: 'bearer',
    requiresKey: true,
    defaultModel: 'jev-1.14',
    models: ['jev-1.14', 'jev-latest', 'jev-1.13.0'],
    contextWindow: 128000,
    maxQuestionsPerBatch: 64,
    defaultMinIntervalMs: 0,
    supportsModelFetch: false,
    note: '128K 上下文 · 结构化判别稳',
  },
  openai: {
    id: 'openai',
    name: 'OpenAI Decisions',
    protocol: 'openai_decisions',
    endpoint: 'https://api.openai.com/v1/decisions',
    authType: 'bearer',
    requiresKey: true,
    defaultModel: 'gpt-6-luna',
    models: ['gpt-6-luna'],
    contextWindow: 66000,
    maxQuestionsPerBatch: 100,
    defaultMinIntervalMs: 0,
    supportsModelFetch: false,
    note: '66K 上下文 · 官方 Decisions 协议',
  },
  perplexity: {
    id: 'perplexity',
    name: 'Perplexity · Decider',
    protocol: 'systemone',
    endpoint: 'https://api.perplexity.ai/v1/decisions',
    authType: 'bearer',
    requiresKey: true,
    defaultModel: 'pplx-decider-v1.2',
    models: ['pplx-decider-v1.2', 'pplx-decider-latest', 'pplx-decider-flash-v1.2'],
    contextWindow: 128000,
    maxQuestionsPerBatch: 64,
    defaultMinIntervalMs: 0,
    supportsModelFetch: false,
    note: '128K 上下文 · 判别专用模型',
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter 聚合',
    protocol: 'systemone',
    endpoint: 'https://openrouter.ai/api/alpha/decisions',
    authType: 'bearer',
    requiresKey: true,
    defaultModel: 'liquid/d1.3-ultra',
    models: ['liquid/d1.3-ultra', 'nace-ai/drex-max-v1.2', 'typesafe/jev-1.14', 'openai/gpt-6-luna'],
    modelsEndpoint: 'https://openrouter.ai/api/v1/models?output_modalities=decisions',
    contextWindow: 128000,
    maxQuestionsPerBatch: 64,
    defaultMinIntervalMs: 0,
    supportsModelFetch: true,
    note: '聚合多厂商 · 一个 Key 通用',
  },
  ollama: {
    id: 'ollama',
    name: '本地 Ollama · 免 Key',
    protocol: 'systemone',
    endpoint: 'http://127.0.0.1:11434/v1/systemone',
    authType: 'none',
    requiresKey: false,
    defaultModel: 'pplx-decider-flash',
    models: ['pplx-decider-flash', 'pplx-decider'],
    contextWindow: 64000,
    maxQuestionsPerBatch: 32,
    defaultMinIntervalMs: 0,
    supportsModelFetch: false,
    note: '本地推理 · 免 Key · 隐私优先',
  },
  custom: {
    id: 'custom',
    name: '自定义 / 反代 / LiteLLM',
    protocol: 'auto',
    endpoint: '',
    authType: 'bearer',
    requiresKey: false,
    defaultModel: '',
    models: [],
    contextWindow: 128000,
    maxQuestionsPerBatch: 64,
    defaultMinIntervalMs: 0,
    supportsModelFetch: false,
    note: '任意兼容端点 · 可填反代 URL',
  },
};

/** 渠道 id 列表（保持注册表声明顺序）。 */
export const DECISION_PROVIDER_IDS = Object.keys(DECISION_PROVIDERS);

/** 新配置的默认渠道。 */
export const DEFAULT_DECISION_PROVIDER_ID = 'subq';

/**
 * 按 id 取渠道；未知 id 一律安全回落到 custom，绝不产生死链。
 * @param {string} id
 * @returns {DecisionProvider}
 */
export function getDecisionProvider(id) {
  return DECISION_PROVIDERS[id] || DECISION_PROVIDERS.custom;
}

/**
 * 渠道列表（数组形式，供 UI 下拉遍历）。
 * @returns {DecisionProvider[]}
 */
export function listDecisionProviders() {
  return DECISION_PROVIDER_IDS.map((id) => DECISION_PROVIDERS[id]);
}

/**
 * 从旧配置的 endpoint / baseUrl 反推最匹配的渠道：只比较主机名，忽略路径与末尾斜杠。
 * 匹配不到返回 null（调用方应迁入 custom）。
 *
 * @param {string} endpoint
 * @returns {string|null}
 */
export function inferProviderIdFromEndpoint(endpoint) {
  const raw = String(endpoint || '').trim();
  if (!raw) return null;
  let host = '';
  try {
    host = new URL(raw).hostname.toLowerCase();
  } catch {
    const m = raw.match(/^[a-z]+:\/\/([^/?#]+)/i);
    host = m ? m[1].toLowerCase() : '';
  }
  if (!host) return null;
  for (const id of DECISION_PROVIDER_IDS) {
    const ep = DECISION_PROVIDERS[id].endpoint;
    if (!ep) continue;
    try {
      if (new URL(ep).hostname.toLowerCase() === host) return id;
    } catch {
      // 注册表端点异常时跳过该渠道，绝不让迁移整体失败。
    }
  }
  return null;
}

/**
 * 渠道展示用短标签：名称 + 上下文规模（+ 免 Key 标记）。
 * @param {DecisionProvider} provider
 * @returns {string}
 */
export function describeDecisionProvider(provider) {
  const p = provider || DECISION_PROVIDERS.custom;
  const ctx = p.contextWindow >= 1000 ? `${Math.round(p.contextWindow / 1000)}K` : '';
  const tags = [ctx, p.requiresKey ? '' : '免 Key'].filter(Boolean).join('·');
  return tags ? `${p.name} · ${tags}` : p.name;
}
