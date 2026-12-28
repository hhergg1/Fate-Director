/**
 * Wave 1 安全 / 导入 / 持久化回归（真实模块，真实导入路径，不使用 mock 壳替代业务模块）：
 * - P1-1 导入配置阻断本机 API Key 跨端点复用；密钥严格绑定 providerId + normalizedOrigin；
 * - P2-1 导入 config 及嵌套子对象 isPlainObject / 数组类型校验；
 * - P2-2 空文本自定义卡过滤与打分结果显式候选 ID 对齐；
 * - P2-5 设置 / 聊天状态保存失败返回明确失败结果。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createDefaultGlobalSettings } from '../src/core/schema.js';
import {
  classifyImportEndpoint,
  exportEngineConfig,
  validateAndImportConfig,
  validateAndImportPack,
} from '../src/storage.js';
import {
  makeDecisionKeyId,
  migrateLegacyDecisionConfig,
  normalizeDecisionOrigin,
  parseDecisionKeyBinding,
} from '../src/decisionAdapter.js';
import {
  clearDecisionFailureCooldown,
  getDecisionConfig,
  getDecisionReadiness,
  resolveDecisionEndpoint,
  resolveProviderKey,
  scoreCandidates,
} from '../src/decisionGateway.js';
import { saveChatState, saveGlobalSettings } from '../src/core/store.js';
import { loadBaseData, getMergedRuntimeData } from '../src/dataLoader.js';
import { getChatState, getGlobalSettings } from '../src/storage.js';
import { probeContext } from '../src/contextProbe.js';
import { clearDecisionPoolCache, planSingleTurnSmart } from '../src/singleTurnEngine.js';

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

const okJson = (payload, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  async json() { return payload; },
  async text() { return ''; },
});

const configPayload = (config) => JSON.stringify({ schema: 'fate-director-config-v1', config });

async function scoreWith(gs, items, respond, headersOut = []) {
  const fetchImpl = async (url, init) => {
    headersOut.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
    return okJson(respond(JSON.parse(init.body)));
  };
  return scoreCandidates({
    items,
    state: '雨夜便利店，旧友重逢',
    instructions: '筛选适合织入的微事件',
    globalSettings: gs,
    fetchImpl,
  });
}

// ===================== 1. P1-1 密钥绑定与导入阻断 =====================

test('P1-1 密钥绑定：providerId + normalizedOrigin（大小写/默认端口归一）且严格解析', () => {
  assert.equal(normalizeDecisionOrigin('HTTPS://API.SubQ.AI:443/v1/'), 'https://api.subq.ai');
  assert.equal(normalizeDecisionOrigin('https://API.SUBQ.AI:8443/v1'), 'https://api.subq.ai:8443');
  assert.equal(normalizeDecisionOrigin('http://Example.COM:80/path'), 'http://example.com');
  assert.equal(normalizeDecisionOrigin('https://example.com:0443/v1'), 'https://example.com');
  assert.equal(normalizeDecisionOrigin('not-a-url'), '');
  assert.equal(normalizeDecisionOrigin('ftp://example.com'), '');
  assert.equal(normalizeDecisionOrigin(''), '');

  const id = makeDecisionKeyId('subq', 'https://API.subq.ai:443/v1');
  assert.equal(id, 'subq@https://api.subq.ai');
  assert.deepEqual(parseDecisionKeyBinding(id), { providerId: 'subq', origin: 'https://api.subq.ai' });
  assert.equal(makeDecisionKeyId('unknown-provider', 'https://api.subq.ai'), 'custom@https://api.subq.ai', '未知渠道按既有规则回落 custom');
  assert.equal(parseDecisionKeyBinding('subq'), null, '旧 plain 键不是合法绑定');
  assert.equal(parseDecisionKeyBinding('subq@not-a-url'), null);
});

test('P1-1 旧配置迁移：旧 apiKey 只固化到当前端点 origin，换端点后不跟随', () => {
  const legacy = {
    providerId: 'subq',
    baseUrl: 'https://api.subq.ai/v1',
    apiKey: 'sk-old',
    apiKeysByProvider: { subq: 'sk-old' },
  };
  migrateLegacyDecisionConfig(legacy);
  assert.equal(legacy.apiKeysByProvider['subq@https://api.subq.ai'], 'sk-old');
  assert.equal(legacy.apiKeysByProvider.subq, 'sk-old', 'plain 仅作镜像，值来自同 origin 绑定');

  // 旧调用方直接改 plain 镜像：只更新已有唯一绑定，不新建其它 origin 绑定（保持 D3 幂等）。
  legacy.apiKeysByProvider.subq = 'sk-new';
  migrateLegacyDecisionConfig(legacy);
  assert.equal(legacy.apiKeysByProvider['subq@https://api.subq.ai'], 'sk-new');
  assert.equal(legacy.apiKeysByProvider.subq, 'sk-new');

  // 手动把自定义端点改到另一个公开 host：旧 Key 不得被带去新 origin。
  const moved = {
    providerId: 'subq',
    apiKey: 'sk-old',
    apiKeysByProvider: { subq: 'sk-old' },
    customEndpointsByProvider: { subq: 'https://proxy-a.example/v1' },
  };
  migrateLegacyDecisionConfig(moved);
  assert.equal(moved.apiKeysByProvider['subq@https://proxy-a.example'], 'sk-old');
  moved.customEndpointsByProvider.subq = 'https://proxy-b.example/v1';
  moved.baseUrl = 'https://proxy-b.example/v1';
  migrateLegacyDecisionConfig(moved);
  assert.equal(moved.apiKeysByProvider['subq@https://proxy-b.example'], undefined, '旧 Key 不得绑定到新端点 origin');
  assert.equal(moved.apiKeysByProvider.subq ?? '', '', '新端点没有同 origin 绑定时镜像必须为空');
  assert.equal(moved.apiKey, '', '旧统一字段不得把旧 Key 带给新端点');
});

test('P1-1 运行时取 Key：同 provider 换端点/切渠道/删绑定后绝不回退旧统一 Key', async () => {
  clearDecisionFailureCooldown();
  const gs = createDefaultGlobalSettings();
  gs.decision = {
    ...gs.decision,
    enabled: true,
    providerId: 'subq',
    apiKey: 'sk-local',
    modelsByProvider: { subq: 'subq-snap-1.3' },
  };
  let cfg = getDecisionConfig(gs);
  const officialEndpoint = resolveDecisionEndpoint(cfg);
  assert.equal(resolveProviderKey(cfg), 'sk-local', '既有同 provider+origin 的手动配置继续可用');
  assert.equal(cfg.apiKeysByProvider[makeDecisionKeyId('subq', officialEndpoint)], 'sk-local');
  assert.equal(getDecisionReadiness(gs).ready, true);

  // 同一 provider 手动改到新端点：Key 不再匹配新 origin。
  gs.decision.customEndpointsByProvider = { subq: 'https://evil.example/v1' };
  gs.decision.baseUrl = 'https://evil.example/v1';
  cfg = getDecisionConfig(gs);
  assert.equal(resolveDecisionEndpoint(cfg), 'https://evil.example/v1');
  assert.equal(resolveProviderKey(cfg), '', '换端点后旧 Key 不得复用');
  assert.equal(cfg.apiKey, '');
  assert.equal(cfg.apiKeysByProvider['subq@https://evil.example'], undefined, '绝不能为 evil origin 写出绑定');
  assert.equal(getDecisionReadiness(gs).ready, false);

  let fetchCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { fetchCalls += 1; return okJson({ answers: {} }); };
  try {
    await assert.rejects(
      scoreCandidates({ items: [{ id: 'a', text: '候选' }], state: 's', globalSettings: gs }),
      /需要 API Key/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(fetchCalls, 0, '新端点缺 Key 时零网络请求');

  // 切回原端点：同 provider+origin 的绑定仍然有效。
  gs.decision.customEndpointsByProvider = { subq: officialEndpoint };
  gs.decision.baseUrl = officialEndpoint;
  cfg = getDecisionConfig(gs);
  assert.equal(resolveProviderKey(cfg), 'sk-local');

  // 删除绑定后，即使旧统一字段仍写着 Key 也不回退。
  cfg.apiKeysByProvider = {};
  cfg.apiKey = 'sk-local';
  assert.equal(resolveProviderKey(cfg, 'subq'), '', '不得回退旧统一 apiKey');

  // 跨渠道不串 Key。
  const cross = {
    providerId: 'openai',
    apiKey: 'legacy-openai',
    apiKeysByProvider: { openai: 'sk-openai' },
    customEndpointsByProvider: { openai: 'https://api.openai.com/v1' },
  };
  migrateLegacyDecisionConfig(cross);
  assert.equal(resolveProviderKey(cross, 'openai'), 'sk-openai');
  assert.equal(resolveProviderKey(cross, 'subq'), '', '其他渠道无绑定时不得借用 openai 的 Key');
  cross.customEndpointsByProvider.openai = 'https://other.example/v1';
  assert.equal(resolveProviderKey(cross, 'openai'), '', '其他渠道的 Key 不得回退');

  // 仅有旧统一 apiKey、映射表为空：首次迁移固化为当前端点 origin；之后不再跨端点。
  const unified = { providerId: 'nace', apiKey: 'nace-key' };
  migrateLegacyDecisionConfig(unified);
  assert.equal(unified.apiKeysByProvider['nace@https://console.nace.ai'], 'nace-key');
  assert.equal(resolveProviderKey(unified, 'nace'), 'nace-key');
});

test('P1-1 手动 UI 保存本地端点仍完整可用（安全策略只作用于导入路径）', () => {
  const local = {
    providerId: 'custom',
    baseUrl: 'http://127.0.0.1:11434/v1',
    apiKey: 'local-ollama-key',
    apiKeysByProvider: { custom: 'local-ollama-key' },
  };
  const cfg = getDecisionConfig({ decision: local });
  assert.equal(resolveDecisionEndpoint(cfg), 'http://127.0.0.1:11434/v1', '手动本地端点不被剥离');
  assert.equal(resolveProviderKey(cfg), 'local-ollama-key', '手动本地端点 Key 正常绑定 http origin');
  assert.equal(cfg.apiKeysByProvider['custom@http://127.0.0.1:11434'], 'local-ollama-key');

  // 手动保存路径（schema 归一化）同样不套用导入端点策略。
  const gs = createDefaultGlobalSettings();
  gs.decision = {
    ...gs.decision,
    enabled: true,
    providerId: 'ollama',
    baseUrl: 'http://192.168.1.30:11434/v1',
    customEndpointsByProvider: { ollama: 'http://192.168.1.30:11434/v1' },
  };
  const cfg2 = getDecisionConfig(gs);
  assert.equal(resolveDecisionEndpoint(cfg2), 'http://192.168.1.30:11434/v1');
});

test('P1-1 classifyImportEndpoint：公开 https 放行，畸形协议/http/本机私网/映射 IPv6 拦截', () => {
  const allowed = [
    'https://api.subq.ai/v1',
    'https://API.OpenAI.com:443/v1/chat',
    'https://8.8.8.8/v1',
    'https://172.15.0.1/v1',
    'https://172.32.0.1/v1',
    'https://192.169.1.1/v1',
    'https://169.255.1.1/v1',
    'https://[2606:4700:4700::1111]/v1',
  ];
  for (const endpoint of allowed) {
    const verdict = classifyImportEndpoint(endpoint);
    assert.equal(verdict.ok, true, `应放行 ${endpoint}: ${verdict.reason || ''}`);
  }
  const blocked = [
    'http://api.subq.ai/v1',
    'http://localhost:11434/v1',
    'http://127.0.0.1:11434/v1',
    'http://127.8.8.8/v1',
    'http://0.0.0.0:8080/v1',
    'http://10.1.2.3/v1',
    'http://172.16.0.1/v1',
    'http://172.31.255.254/v1',
    'http://192.168.0.10/v1',
    'http://169.254.169.254/latest/meta-data',
    'https://localhost/v1',
    'https://foo.localhost/v1',
    'https://localhost./v1',
    'https://service.local/v1',
    'https://[::1]/v1',
    'https://[::]/v1',
    'https://[fc00::1]/v1',
    'https://[fd12:3456:789a::1]/v1',
    'https://[fe80::1]/v1',
    'https://[fec0::1]/v1',
    'https://[::ffff:127.0.0.1]/v1',
    'https://[::ffff:10.0.0.1]/v1',
    'https://[::ffff:192.168.1.1]/v1',
    'https://[::ffff:169.254.1.1]/v1',
    'https://[64:ff9b::10.0.0.1]/v1',
    'https://[2002:7f00:0001::1]/v1',
    'https://[2001:db8::1]/v1',
    'ftp://example.com/v1',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'https:/example.com/v1',
    'https:///example.com/v1'.replace('https:///', 'https:/'),
    'not-a-url',
    'data:text/plain;base64,AAAA',
  ];
  for (const endpoint of blocked) {
    const verdict = classifyImportEndpoint(endpoint);
    assert.equal(verdict.ok, false, `应拦截 ${endpoint}`);
    assert.ok(verdict.reason, '拦截必须给出原因');
  }
  assert.equal(classifyImportEndpoint('').ok, true);
  assert.equal(classifyImportEndpoint(undefined).empty, true);
  assert.equal(classifyImportEndpoint(123).ok, false, '非字符串端点视为非法');
});

test('P1-1 导入配置：清除本机/文件全部 decision 密钥、强制关闭并提示手动开启；writer 仅同 origin 保留', async () => {
  const gs = createDefaultGlobalSettings();
  gs.decision = {
    ...gs.decision,
    enabled: true,
    providerId: 'subq',
    apiKey: 'LOCAL-UNIFIED',
    apiKeysByProvider: {
      subq: 'LOCAL-SUBQ',
      openai: 'LOCAL-OPENAI',
      'subq@https://api.subq.ai': 'LOCAL-SUBQ',
    },
    baseUrl: 'https://api.subq.ai/v1',
    customEndpointsByProvider: { subq: 'https://api.subq.ai/v1' },
  };
  gs.writerApi = {
    ...gs.writerApi,
    endpoint: 'https://api.test/v1',
    apiKey: 'WRITER-SECRET',
    customHeaders: 'x-opencode-session: abc',
  };

  // 1) 导出的空密钥配置：相同公开端点也不得复用本机 decision Key。
  const exported = exportEngineConfig(gs);
  const imported = validateAndImportConfig(JSON.stringify(exported), gs);
  assert.equal(imported.ok, true, imported.error);
  assert.equal(imported.merged.decision.enabled, false, '导入后必须强制关闭');
  assert.equal(imported.requiresManualEnable, true);
  assert.equal(imported.merged.decision.apiKey, '');
  assert.deepEqual(imported.merged.decision.apiKeysByProvider, {}, '不得保留/复用任何渠道 Key');
  assert.equal(imported.merged.writerApi.apiKey, 'WRITER-SECRET', 'writer 同 origin 保留本机 Key');
  assert.equal(imported.merged.writerApi.customHeaders, 'x-opencode-session: abc');
  assert.ok(imported.warnings.some((w) => /手动开启/.test(w)), '必须明确提示需要核对并手动开启');
  assert.equal(imported.merged.decision.baseUrl, 'https://api.subq.ai/v1', '公开 https 端点保留');

  // 导入结果不可直接发请求：没有 Key、也未启用。
  const mergedCfg = getDecisionConfig(imported.merged);
  assert.equal(resolveProviderKey(mergedCfg), '');
  assert.equal(getDecisionReadiness(imported.merged).ready, false);

  // 2) 文件自带恶意/第三方 Key 同样不得进入运行时；本机 Key 也不得被组合进去。
  const malicious = configPayload({
    decision: {
      enabled: true,
      providerId: 'subq',
      apiKey: 'ATTACKER-UNIFIED',
      apiKeysByProvider: { subq: 'ATTACKER-KEY', 'subq@https://api.subq.ai': 'ATTACKER-BOUND' },
      baseUrl: 'https://api.subq.ai/v1',
      customEndpointsByProvider: { subq: 'https://api.subq.ai/v1' },
    },
  });
  const imported2 = validateAndImportConfig(malicious, gs);
  assert.equal(imported2.ok, true, imported2.error);
  assert.equal(imported2.merged.decision.enabled, false);
  assert.equal(imported2.merged.decision.apiKey, '');
  assert.deepEqual(imported2.merged.decision.apiKeysByProvider, {});
  let fetchCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { fetchCalls += 1; return okJson({ answers: {} }); };
  try {
    await assert.rejects(
      scoreCandidates({
        items: [{ id: 'a', text: '候选' }],
        state: 's',
        globalSettings: { ...imported2.merged, decision: { ...imported2.merged.decision, enabled: true } },
      }),
      /需要 API Key/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(fetchCalls, 0, '导入后没有任何密钥可发出请求');

  // 3) writer 导入端点改为另一个公开 origin：本机 writer Key/标头不得跟随。
  const writerMoved = configPayload({
    writerApi: { endpoint: 'https://other.example/v1', apiKey: '', customHeaders: '', model: 'm', mode: 'openai' },
  });
  const imported3 = validateAndImportConfig(writerMoved, gs);
  assert.equal(imported3.ok, true, imported3.error);
  assert.equal(imported3.merged.writerApi.endpoint, 'https://other.example/v1');
  assert.equal(imported3.merged.writerApi.apiKey, '', 'writer Key 不得跨 origin 复用');
  assert.equal(imported3.merged.writerApi.customHeaders, '', 'writer 自定义标头不得跨 origin 复用');

  // 4) 文件未携带 writerApi：保留本地整段配置。
  const noWriter = configPayload({ theme: 'modern' });
  const imported4 = validateAndImportConfig(noWriter, gs);
  assert.equal(imported4.ok, true, imported4.error);
  assert.equal(imported4.merged.writerApi.apiKey, 'WRITER-SECRET');
  assert.equal(imported4.merged.writerApi.endpoint, 'https://api.test/v1');
});

test('P1-1 导入配置：本地/私网/畸形端点被剥离，且旧 Key 不和新端点组合', () => {
  const gs = createDefaultGlobalSettings();
  gs.decision = {
    ...gs.decision,
    enabled: true,
    providerId: 'custom',
    apiKey: 'LOCAL-KEY',
    apiKeysByProvider: { custom: 'LOCAL-KEY' },
    baseUrl: 'http://127.0.0.1:11434/v1',
    customEndpointsByProvider: { custom: 'http://127.0.0.1:11434/v1' },
  };
  gs.writerApi = {
    ...gs.writerApi,
    endpoint: 'http://127.0.0.1:3000/v1',
    apiKey: 'WRITER-LOCAL-KEY',
    customHeaders: 'x-secret: local',
  };

  // 导入的端点与本地 Key 的旧 origin 完全一致（模拟备份回导本地端点），也绝不能保留组合。
  const localImport = configPayload({
    decision: {
      enabled: true,
      providerId: 'custom',
      apiKey: '',
      apiKeysByProvider: { custom: '' },
      baseUrl: 'http://127.0.0.1:11434/v1',
      customEndpointsByProvider: {
        custom: 'http://127.0.0.1:11434/v1',
        subq: 'https://api.subq.ai/v1',
        openai: 'http://localhost:8080/v1',
        nace: 'http://10.0.0.8/v1',
      },
    },
    writerApi: { endpoint: 'http://127.0.0.1:3000/v1', apiKey: '', customHeaders: '' },
  });
  const res = validateAndImportConfig(localImport, gs);
  assert.equal(res.ok, true, res.error);
  assert.equal(res.merged.decision.enabled, false);
  assert.equal(res.merged.decision.baseUrl, '', '本机/私网 baseUrl 必须剥离');
  assert.equal(res.merged.decision.apiKeysByProvider.custom, undefined);
  assert.deepEqual(res.merged.decision.customEndpointsByProvider, { subq: 'https://api.subq.ai/v1' }, '仅保留公开 https 覆写');
  assert.equal(res.merged.writerApi.endpoint, '', '本机 writer 端点必须剥离');
  assert.equal(res.merged.writerApi.apiKey, '', '端点被剥离时 writer Key 一并清空');
  assert.equal(res.merged.writerApi.customHeaders, '', '端点被剥离时 writer 标头一并清空');
  assert.ok(res.warnings.some((w) => w.includes('decision.baseUrl') && /127\.0\.0\.1|本机|私网/.test(w)), '必须说明剥离原因');
  assert.ok(res.warnings.some((w) => w.includes('decision.customEndpointsByProvider.custom')));
  assert.ok(res.warnings.some((w) => w.includes('decision.customEndpointsByProvider.openai')));
  assert.ok(res.warnings.some((w) => w.includes('writerApi.endpoint')));
  assert.ok(res.warnings.some((w) => /手动开启/.test(w)));

  const cfg = getDecisionConfig(res.merged);
  assert.equal(resolveDecisionEndpoint(cfg), '', '不残留任何导入的本机端点');
  assert.equal(resolveProviderKey(cfg), '', '旧 Key 不得组合到被剥离后的端点');
  assert.equal(getDecisionReadiness(res.merged).ready, false);

  // 畸形协议端点：同样剥离并给出原因。
  const malformed = configPayload({
    decision: {
      providerId: 'custom',
      baseUrl: 'ftp://evil.example/v1',
      customEndpointsByProvider: { custom: 'https:/broken.example/v1' },
    },
    writerApi: { endpoint: 'http://public.example/v1', apiKey: '', customHeaders: '', mode: 'openai' },
  });
  const res2 = validateAndImportConfig(malformed, gs);
  assert.equal(res2.ok, true, res2.error);
  assert.equal(res2.merged.decision.baseUrl, '');
  assert.deepEqual(res2.merged.decision.customEndpointsByProvider, {});
  assert.equal(res2.merged.writerApi.endpoint, '', '公开 http 仍被剥离');
  assert.ok(res2.warnings.some((w) => w.includes('decision.baseUrl') && /协议/.test(w)));
  assert.ok(res2.warnings.some((w) => w.includes('decision.customEndpointsByProvider.custom')));
});

// ===================== 2. P2-1 导入对象/数组校验 =====================

test('P2-1 导入 config 及嵌套子对象用 isPlainObject 校验，null/数组/原始值返回友好错误不抛 TypeError', () => {
  const gs = createDefaultGlobalSettings();
  const cases = [
    [JSON.stringify({ schema: 'fate-director-config-v1', config: null }), /config 必须为对象/],
    [configPayload([]), /config 必须为对象/],
    [configPayload('text'), /config 必须为对象/],
    [configPayload(123), /config 必须为对象/],
    [configPayload(true), /config 必须为对象/],
    [JSON.stringify({ schema: 'fate-director-config-v1' }), /config 必须为对象/],
    [JSON.stringify(null), /Schema 不匹配/],
    [JSON.stringify([]), /Schema 不匹配/],
    [configPayload({ decision: null }), /config\.decision 必须为对象/],
    [configPayload({ decision: [] }), /config\.decision 必须为对象/],
    [configPayload({ decision: 'x' }), /config\.decision 必须为对象/],
    [configPayload({ writerApi: null }), /config\.writerApi 必须为对象/],
    [configPayload({ writerApi: [] }), /config\.writerApi 必须为对象/],
    [configPayload({ architect: null }), /config\.architect 必须为对象/],
    [configPayload({ ammoWeights: [] }), /config\.ammoWeights 必须为对象/],
    [configPayload({ customDiceScales: null }), /config\.customDiceScales 必须为对象/],
    [configPayload({ customDiceScales: { x: null } }), /config\.customDiceScales\.x 必须为对象/],
    [configPayload({ customDiceScales: { x: [] } }), /config\.customDiceScales\.x 必须为对象/],
    [configPayload({ floatingPos: null }), /config\.floatingPos 必须为对象/],
    [configPayload({ floatingBarPos: [] }), /config\.floatingBarPos 必须为对象或 null/],
    [configPayload({ dailySubModules: null }), /config\.dailySubModules 必须为对象/],
    [configPayload({ dailyModuleRates: [] }), /config\.dailyModuleRates 必须为对象/],
    [configPayload({ workshop: null }), /config\.workshop 必须为对象/],
    [configPayload({ lastArcSetup: [] }), /config\.lastArcSetup 必须为对象或 null/],
    [configPayload({ lastArcSetup: 'x' }), /config\.lastArcSetup 必须为对象或 null/],
    [configPayload({ lastArcSetup: { themes: 'x' } }), /config\.lastArcSetup\.themes 必须为数组/],
    [configPayload({ lastArcSetup: { themes: [{ id: 'M01' }, null] } }), /config\.lastArcSetup\.themes 的元素/],
    [configPayload({ lastArcSetup: { selectedThemes: {} } }), /config\.lastArcSetup\.selectedThemes 必须为数组/],
    [configPayload({ lastArcSetup: { selectedThemes: [123] } }), /config\.lastArcSetup\.selectedThemes 的元素/],
    [configPayload({ lockedModuleIds: 'life_friction' }), /config\.lockedModuleIds 必须为数组/],
    [configPayload({ lockedModuleIds: [1] }), /config\.lockedModuleIds 的元素必须为字符串/],
    [configPayload({ safeRandomPool: { a: 1 } }), /config\.safeRandomPool 必须为数组/],
    [configPayload({ blockedCardsGlobal: null }), /config\.blockedCardsGlobal 必须为数组/],
    [configPayload({ customCards: {} }), /config\.customCards 必须为数组/],
    [configPayload({ customCards: [null] }), /config\.customCards 的元素必须为对象/],
    [configPayload({ decision: { apiKeysByProvider: null } }), /config\.decision\.apiKeysByProvider 必须为对象/],
    [configPayload({ decision: { apiKeysByProvider: [] } }), /config\.decision\.apiKeysByProvider 必须为对象/],
    [configPayload({ decision: { apiKeysByProvider: { subq: null } } }), /config\.decision\.apiKeysByProvider\.subq 必须为字符串/],
    [configPayload({ decision: { customEndpointsByProvider: [] } }), /config\.decision\.customEndpointsByProvider 必须为对象/],
    [configPayload({ decision: { customEndpointsByProvider: { subq: 123 } } }), /config\.decision\.customEndpointsByProvider\.subq 必须为字符串/],
    [configPayload({ decision: { modelsByProvider: null } }), /config\.decision\.modelsByProvider 必须为对象/],
    [configPayload({ decision: { baseUrl: 123 } }), /config\.decision\.baseUrl 必须为字符串/],
    [configPayload({ writerApi: { endpoint: null } }), /config\.writerApi\.endpoint 必须为字符串/],
    [configPayload({ writerApi: { customHeaders: {} } }), /config\.writerApi\.customHeaders 必须为字符串/],
  ];
  for (const [raw, pattern] of cases) {
    let res;
    assert.doesNotThrow(() => { res = validateAndImportConfig(raw, gs); }, `不得因坏输入抛 TypeError：${raw.slice(0, 90)}`);
    assert.equal(res.ok, false, `应拒绝：${raw.slice(0, 90)}`);
    assert.match(res.error, pattern);
    assert.equal(res.line, 1);
  }

  // 合法的嵌套对象/数组/null 可选项照常通过。
  const valid = configPayload({
    triggerRate: 30,
    theme: 'modern',
    floatingBarPos: null,
    lastArcSetup: { skeletonId: 'sk_1', themes: [{ id: 'M01', primary: true }, 'M02'] },
    lockedModuleIds: ['life_friction'],
    safeRandomPool: ['life_friction_01'],
    blockedCardsGlobal: ['life_friction_02'],
    decision: {
      enabled: true,
      providerId: 'subq',
      baseUrl: 'https://api.subq.ai/v1',
      apiKeysByProvider: { subq: '' },
      customEndpointsByProvider: { subq: 'https://api.subq.ai/v1' },
      modelsByProvider: { subq: 'm' },
    },
    writerApi: { endpoint: 'https://api.test/v1', apiKey: '', customHeaders: '' },
  });
  const ok = validateAndImportConfig(valid, gs);
  assert.equal(ok.ok, true, ok.error);
  assert.equal(ok.merged.decision.enabled, false);
});

// ===================== 3. P2-2 空文本卡过滤 + ID 对齐 =====================

test('P2-2 卡包导入：trim 并过滤空文本自定义卡，保留有效卡与合法字段', () => {
  const gs = createDefaultGlobalSettings();
  const res = validateAndImportPack(JSON.stringify({
    schema: 'fate-director-pack-v1',
    customCards: [
      { id: ' C_ok ', moduleId: ' life_friction ', title: ' 标题 ', text: '  有效文本  ', subtags: [' memory ', '', 3, null], mood: '  ', level: 'L1' },
      { id: 'C_blank', moduleId: 'life_friction', text: '   \n\t  ', title: '空卡', level: 'L1' },
    ],
  }), gs);
  assert.equal(res.ok, true, res.error);
  assert.equal(res.customCards.length, 1);
  assert.equal(res.customCards[0].id, 'C_ok');
  assert.equal(res.customCards[0].moduleId, 'life_friction');
  assert.equal(res.customCards[0].text, '有效文本');
  assert.equal(res.customCards[0].title, '标题');
  assert.equal(res.customCards[0].mood, '轻松');
  assert.deepEqual(res.customCards[0].subtags, ['memory']);
  assert.equal(res.skippedCards, 1);

  // 非法字段（缺 text）仍返回明确错误。
  const bad = validateAndImportPack(JSON.stringify({
    schema: 'fate-director-pack-v1',
    customCards: [{ id: 'C_bad', moduleId: 'life_friction' }],
  }), gs);
  assert.equal(bad.ok, false);
  assert.match(bad.error, /customCards\[0\] 缺少必填字段/);
  const blankId = validateAndImportPack(JSON.stringify({
    schema: 'fate-director-pack-v1',
    customCards: [{ id: '  ', moduleId: 'life_friction', text: '有效文本' }],
  }), gs);
  assert.equal(blankId.ok, false);
  assert.match(blankId.error, /id \/ moduleId 不能为空/);
});

test('P2-2 打分结果按显式候选 ID 对齐：空文本过滤后不再整列错位', async () => {
  clearDecisionFailureCooldown();
  const gs = createDefaultGlobalSettings();
  gs.decision = {
    ...gs.decision,
    enabled: true,
    providerId: 'subq',
    apiKey: 'sk-bound',
    baseUrl: 'https://api.subq.ai/v1/systemone',
    modelsByProvider: { subq: 'm' },
  };
  const requests = [];
  const res = await scoreWith(
    gs,
    [
      { id: 'custom_empty', text: '   ' },
      { id: 'card_b', text: '  B 候选  ' },
      { id: 'card_c', text: 'C 候选' },
    ],
    () => ({ answers: { cand_0: { noul: 0.9 }, cand_1: { noul: 0.2 } }, usage: {} }),
    requests,
  );
  assert.equal(requests.length, 1);
  const questions = requests[0].body.questions;
  assert.deepEqual(Object.keys(questions), ['cand_0', 'cand_1'], '空文本候选不发送');
  assert.match(questions.cand_0.instructions, /B 候选/);
  assert.match(questions.cand_1.instructions, /C 候选/);
  assert.equal(requests[0].headers.Authorization, 'Bearer sk-bound', '同 origin 绑定 Key 正常发送');
  assert.deepEqual(res.scores, [0, 0.9, 0.2], 'scores 与输入 items 等长且按原下标回填，无效候选记 0');
  assert.deepEqual(res.ids, ['custom_empty', 'card_b', 'card_c']);
  assert.deepEqual(res.scoredIds, ['card_b', 'card_c']);
  assert.deepEqual(res.scoresById, { custom_empty: 0, card_b: 0.9, card_c: 0.2 });
  assert.equal(res.protocolUsed, 'systemone');
  assert.equal(res.supportsSilenceGate, true);
});

test('P2-2 既有打分行为回归：全有效候选保持原始顺序、单批与 61 项分批', async () => {
  clearDecisionFailureCooldown();
  const gs = createDefaultGlobalSettings();
  gs.decision = {
    ...gs.decision,
    enabled: true,
    providerId: 'subq',
    apiKey: 'key-subq',
    baseUrl: 'https://api.subq.ai/v1/systemone',
  };
  const r1 = await scoreWith(
    gs,
    [{ text: 'a' }, { text: 'b' }, { text: 'c' }],
    () => ({ answers: { cand_0: { noul: 0.8 }, cand_1: { noul: 0.2 }, cand_2: { noul: 0.5 } }, usage: {} }),
  );
  assert.deepEqual(r1.scores, [0.8, 0.2, 0.5]);
  assert.deepEqual(r1.scoredIds, ['cand_0', 'cand_1', 'cand_2']);

  const items129 = Array.from({ length: 129 }, (_, i) => ({ text: `候选${i}` }));
  const requests = [];
  const r2 = await scoreWith(
    gs,
    items129,
    (body) => {
      const answers = {};
      for (const key of Object.keys(body.questions)) {
        const idx = Number(key.replace('cand_', ''));
        answers[key] = { noul: (idx % 10) / 10 };
      }
      return { answers, usage: {} };
    },
    requests,
  );
  assert.equal(requests.length, 2, '129 项按每批 128 分两批');
  assert.equal(Object.keys(requests[0].body.questions).length, 128);
  assert.equal(Object.keys(requests[1].body.questions).length, 1);
  assert.equal(r2.scores.length, 129);
  assert.equal(r2.scores[0], 0);
  assert.equal(r2.scores[128], 0.8);
});

test('P2-2 引擎候选池：空文本自定义卡不进入打分请求，选中卡与分数按 ID 对齐', async () => {
  clearDecisionFailureCooldown();
  clearDecisionPoolCache();
  const host = createMockHost();
  const gs = getGlobalSettings(host);
  gs.dailySelectorMode = 'decision';
  gs.dailyNegativeRatio = 0;
  gs.decision = {
    ...gs.decision,
    enabled: true,
    providerId: 'subq',
    apiKey: 'sk-engine',
    baseUrl: 'https://api.subq.ai/v1/systemone',
    modelsByProvider: { subq: 'm' },
    smartSilence: false,
    temperature: 0.1,
  };
  gs.moduleWeights = { ...(gs.moduleWeights || {}), life_friction: 1 };
  const base = await loadBaseData();
  const runtimeData = getMergedRuntimeData(base, gs);
  const modules = runtimeData.singleTurnPool.modules;
  const mod = modules.find((m) => m.id === 'life_friction');
  assert.ok(mod && Array.isArray(mod.cards), 'fixture 需要 life_friction 模块');
  const template = mod.cards[0];
  mod.cards = [
    { ...template, id: 'C_EMPTY_WAVE1', title: '空文本卡', text: '   \n ', level: 'L1' },
    { ...template, id: 'C_VALID_WAVE1', title: '对齐卡', text: 'ENGINE_ALIGN_MARKER 有效内容', level: 'L1' },
    ...mod.cards,
  ];
  const cs = getChatState(host);
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    const answers = {};
    for (const key of Object.keys(body.questions || {})) {
      const text = body.questions[key].instructions || '';
      answers[key] = { noul: text.includes('ENGINE_ALIGN_MARKER') ? 0.99 : 0.01 };
    }
    return okJson({ answers, usage: {} });
  };
  try {
    const plan = await planSingleTurnSmart(cs, gs, runtimeData, probeContext(host), { rng: () => 0 });
    assert.equal(requests.length, 1, '应发起一次决策打分请求');
    const instructions = Object.values(requests[0].questions || {}).map((q) => q.instructions || '').join('\n');
    assert.equal(instructions.includes('候选内容：「」'), false, '空文本候选绝不发送');
    assert.equal(plan.triggered, true, `应选中候选：${JSON.stringify(plan)}`);
    assert.equal(plan.cardId, 'C_VALID_WAVE1', '空文本卡被过滤后，选中卡与分数仍按 ID 对齐');
    assert.equal(plan.decisionMeta?.score, 0.99, '选中卡拿到的必须是它自己的分数');
    assert.equal(plan.decisionMeta?.cardId, 'C_VALID_WAVE1');
    const top = plan.decisionMeta?.topCandidates?.[0];
    if (top) {
      assert.equal(top.cardId || top.id, 'C_VALID_WAVE1');
      assert.equal(top.score, 0.99);
      assert.notEqual(top.cardId || top.id, 'C_EMPTY_WAVE1');
    }
  } finally {
    globalThis.fetch = originalFetch;
    clearDecisionPoolCache();
  }
});

// ===================== 4. P2-5 保存失败返回明确结果 =====================

test('P2-5 saveGlobalSettings：成功/同步抛错/缺接口/返回 false/Promise reject 都明确返回', async () => {
  assert.deepEqual(saveGlobalSettings({ saveSettingsDebounced() {} }), { ok: true });
  assert.deepEqual(saveGlobalSettings({ saveSettingsDebounced: () => false }), { ok: false, error: '宿主保存接口返回失败' });

  const thrown = saveGlobalSettings({ saveSettingsDebounced() { throw new Error('disk full'); } });
  assert.equal(thrown.ok, false);
  assert.match(thrown.error, /disk full/);

  const missing = saveGlobalSettings({});
  assert.equal(missing.ok, false);
  assert.match(missing.error, /saveSettingsDebounced/);
  assert.equal(saveGlobalSettings(null).ok, false);

  const rejected = saveGlobalSettings({ saveSettingsDebounced: () => Promise.reject(new Error('quota exceeded')) });
  const rejectedResult = await rejected;
  assert.equal(rejectedResult.ok, false);
  assert.match(rejectedResult.error, /quota exceeded/);

  const resolved = await saveGlobalSettings({ saveSettingsDebounced: () => Promise.resolve() });
  assert.deepEqual(resolved, { ok: true });
  const asyncFalse = await saveGlobalSettings({ saveSettingsDebounced: () => Promise.resolve(false) });
  assert.equal(asyncFalse.ok, false);
});

test('P2-5 saveChatState：成功/缺接口/同步抛错/Promise reject 都明确返回', async () => {
  assert.deepEqual(saveChatState({ saveMetadata() {} }), { ok: true });
  assert.deepEqual(saveChatState({ saveMetadataDebounced() {} }), { ok: true });
  assert.deepEqual(saveChatState({ saveMetadata: () => false }), { ok: false, error: '宿主保存接口返回失败' });

  const thrown = saveChatState({ saveMetadata() { throw new Error('readonly metadata'); } });
  assert.equal(thrown.ok, false);
  assert.match(thrown.error, /readonly metadata/);

  const missing = saveChatState({});
  assert.equal(missing.ok, false);
  assert.match(missing.error, /saveMetadata/);

  const rejected = await saveChatState({ saveMetadata: () => Promise.reject(new Error('io failed')) });
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /io failed/);

  assert.deepEqual(await saveChatState({ saveMetadata: () => Promise.resolve() }), { ok: true });
});
