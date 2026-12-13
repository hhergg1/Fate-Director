import test from 'node:test';
import assert from 'node:assert/strict';

import { getGlobalSettings, getChatState } from '../src/storage.js';
import { loadBaseData, getMergedRuntimeData } from '../src/dataLoader.js';
import { probeContext } from '../src/contextProbe.js';
import {
  ARC_BG_STATUS,
  applyActSpine,
  beginArcTask,
  getInFlightArcTaskCount,
  judgePacingAsync,
  mutateArc,
  rollbackArcToCursor,
  rollNextActWithAI,
  cancelActiveArc,
} from '../src/storyArcEngine.js';
import { gateDecisionPool, planSingleTurnSmart } from '../src/singleTurnEngine.js';
import { createDefaultGlobalSettings, migrateGlobalSettings, SCHEMA_VERSION } from '../src/core/schema.js';
import { escapeHtml, findLatestChatMessage } from '../src/ui/dom.js';
import { ZH_CN, t, hasKey } from '../src/core/i18n.js';
import { executeFdCommand } from '../src/st/slashCommands.js';
import { createSettingsDrawer, deriveRunMode } from '../src/st/drawerSettings.js';
import { requestLlmBypass } from '../src/core/transport.js';
import { detectExternalEndpointChanges, buildDiagnosticsReport, resolveWorkbenchTarget } from '../src/ui/workbenchModal.js';
import { createStatusBadge } from '../src/ui/statusBadge.js';
import { createMicroPanel, renderDecisionXray } from '../src/ui/microPanel.js';
import { setEphemeralState } from '../src/core/store.js';
import { createWorkbenchModal } from '../src/ui/workbenchModal.js';
import { createArcReviewModal } from '../src/ui/arcReviewModal.js';
import { createLifecycleController } from '../src/lifecycle.js';
import { getDiagnostics, clearDiagnostics } from '../src/core/diagnostics.js';
import { getLatestMessageId } from '../src/ui/messageBadge.js';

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

function makeArc(overrides = {}) {
  return {
    arcId: 'arc_p3',
    revision: 1,
    engineType: 'mechanical',
    modelName: 'test',
    arcTitle: '测试链',
    themePrompt: '',
    skeletonId: 'sk_kisho',
    skeletonName: '起承转合',
    skeletonBeats: ['起势', '承接', '转折', '高潮', '余韵'],
    primaryModuleIds: ['M01'],
    spiceModuleId: null,
    selectionReason: '',
    pacingMode: 'fixed_turns',
    contextLayers: 20,
    diagnosis: { currentScene: '房间', atmosphere: '平静', relationship: '熟稔' },
    alreadyHappened: '',
    realHooks: [],
    plannedTurns: 24,
    totalTurns: 24,
    totalTurnsSpent: 0,
    actIndex: 1,
    actHistory: [],
    actTitle: '第一幕',
    actPremise: '局势推进',
    usedEventIds: [],
    isFinalAct: false,
    currentNodeIndex: 0,
    totalStages: 3,
    nodes: [
      { index: 1, stage: '起势', status: 'ready', turnsSpent: 0, suggestedTurns: '1-1', situationGoal: '目标一', eventVectors: [{ id: 'v1', moduleId: 'M01', text: '推力一' }], boundHookText: null, exitCriteria: '里程碑一', lastJudge: null },
      { index: 2, stage: '承接', status: 'ready', turnsSpent: 0, suggestedTurns: '1-1', situationGoal: '目标二', eventVectors: [{ id: 'v2', moduleId: 'M02', text: '推力二' }], boundHookText: null, exitCriteria: '里程碑二', lastJudge: null },
      { index: 3, stage: '转折', status: 'ready', turnsSpent: 0, suggestedTurns: '1-1', situationGoal: '目标三', eventVectors: [{ id: 'v3', moduleId: 'M03', text: '推力三' }], boundHookText: null, exitCriteria: '里程碑三', lastJudge: null },
    ],
    bgStatus: 'idle',
    bgStatusText: '',
    paused: false,
    isFadingOut: false,
    completed: false,
    debug: { lastRawPreview: '', lastError: '' },
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  };
}

const tick = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs = 1500) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true;
    await tick(10);
  }
  return false;
}

function fakePool(entries, overrides = {}) {
  return {
    entries,
    skipScore: 0.3,
    noiseScore: 0.1,
    supportsSilenceGate: false,
    durationMs: 5,
    protocolUsed: 'state',
    tried: new Set(),
    ...overrides,
  };
}

function entry(id, score, title, moduleName = 'M01', kind = 'card') {
  return kind === 'seed'
    ? { id, selectable: true, score, kind: 'seed', moduleName, seed: { id, name: title, stage2: '伏笔回响' } }
    : { id, selectable: true, score, kind: 'card', moduleName, card: { id, title, text: `候选 ${title}`, level: 'L1', mood: 'calm', subtags: [] } };
}

// ===================== P2.5 并发封口 =====================

test('P3-1 并发封口：低优先级 judging 被 rerolling_node 接管后，旧任务 finish() 不得误清 bgStatus', async () => {
  const host = createMockHost();
  const gs = getGlobalSettings(host);
  gs.decision = { ...gs.decision, enabled: true, baseUrl: 'https://decision.test/v1', protocol: 'state', model: 'm' };
  const arc = makeArc({ pacingMode: 'decision_judge' });
  const chatState = { activeArc: arc };

  let releaseFetch;
  const gate = new Promise((resolve) => { releaseFetch = resolve; });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    await gate;
    return { ok: true, status: 200, async json() { return { scores: [0.1, 0.95, 0.1] }; }, async text() { return ''; } };
  };
  try {
    const pending = judgePacingAsync(arc, { chatState, globalSettings: gs, host, runtimeData: null });
    assert.equal(await waitFor(() => getInFlightArcTaskCount() > 0), true, '低优先级任务应在飞');
    assert.equal(arc.bgStatus, ARC_BG_STATUS.JUDGING);

    const high = beginArcTask(arc, ARC_BG_STATUS.REROLLING_NODE, 'reroll_node');
    arc.bgStatus = high.status;
    assert.equal(high.signal.aborted, false);

    releaseFetch();
    await pending;

    assert.equal(arc.bgStatus, ARC_BG_STATUS.REROLLING_NODE, '旧任务 finish() 不得把新任务状态清为 idle');
    assert.equal(high.finish(), true, '归属者 finish() 必须成功');
    assert.equal(arc.bgStatus, ARC_BG_STATUS.IDLE);
    assert.equal(getInFlightArcTaskCount(), 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('P3-2 并发封口：续幕飞行期间 actIndex / actHistory / usedEventIds / isFinalAct 零脏变更', async () => {
  const host = createMockHost();
  const base = await loadBaseData();
  const gs = getGlobalSettings(host);
  gs.writerApi = { ...gs.writerApi, mode: 'openai', endpoint: 'https://api.test/v1', model: 'm', apiKey: 'k', timeoutMs: 60000 };
  const arc = makeArc({ engineType: 'ai', actIndex: 3, actHistory: ['第1幕摘要', '第2幕摘要'], usedEventIds: ['v0', 'v1'], isFinalAct: false });
  const chatState = { activeArc: arc };
  const runtimeData = getMergedRuntimeData(base, gs);
  const before = {
    actIndex: arc.actIndex,
    actHistory: [...arc.actHistory],
    usedEventIds: [...arc.usedEventIds],
    isFinalAct: arc.isFinalAct,
  };
  const readNow = () => ({
    actIndex: arc.actIndex,
    actHistory: [...arc.actHistory],
    usedEventIds: [...arc.usedEventIds],
    isFinalAct: arc.isFinalAct,
  });

  let capturedSignal = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (url, init) => new Promise((resolve, reject) => {
    capturedSignal = init.signal;
    init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  });
  try {
    const pending = rollNextActWithAI(arc, {
      chatState,
      globalSettings: gs,
      runtimeData,
      host,
      probe: probeContext(host),
    });
    assert.equal(await waitFor(() => capturedSignal !== null), true, '请求应已发出');
    assert.deepEqual(readNow(), before, '飞行期间不得提前就地改写四个字段');

    cancelActiveArc(chatState);
    await pending;

    assert.deepEqual(readNow(), before, '取消后四个字段必须保持原值（无脏写、无回滚痕迹）');
    assert.equal(chatState.activeArc, null);
    assert.equal(arc.bgStatus, ARC_BG_STATUS.IDLE, '取消后状态必须归位');
    assert.equal(getInFlightArcTaskCount(), 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ===================== UI 底座与 ST 生态 =====================

test('P3-3 dom.escapeHtml：完整转义 & < > " 与单引号', () => {
  assert.equal(
    escapeHtml(`<a href="x" title='y'>&</a>`),
    '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;',
  );
  assert.equal(escapeHtml(`"'&<>`), '&quot;&#39;&amp;&lt;&gt;');
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(undefined), '');
  assert.equal(escapeHtml(0), '0');
  assert.equal(escapeHtml(false), 'false');
});

test('P3-4 i18n.t：键值查找、参数插值、缺键安全回退', () => {
  const known = Object.keys(ZH_CN)[0];
  assert.equal(t(known), ZH_CN[known]);
  assert.equal(hasKey(known), true);
  assert.equal(hasKey('__nope__'), false);
  assert.equal(t('__nope__'), '__nope__', '缺键回退为键名');
  assert.equal(t('__nope__', { fallback: '回退文案' }), '回退文案');

  ZH_CN.__p3_test__ = '第 {index} 幕 · {title}';
  try {
    assert.equal(t('__p3_test__', { index: 3, title: '雨夜' }), '第 3 幕 · 雨夜');
    assert.equal(t('__p3_test__', { index: 0 }), '第 0 幕 · {title}', '缺失参数保留占位符而不是抛错');
  } finally {
    delete ZH_CN.__p3_test__;
  }
});

test('P3-5 slashCommands.executeFdCommand：roll / draw / arc / snooze / status 与无效子命令', async () => {
  const chatState = {
    snoozeTurns: 0,
    stagedRoll: null,
    stagedCue: null,
    dailyEnabled: true,
    blindMode: false,
    activeArc: {
      arcId: 'arc_cmd',
      actIndex: 2,
      currentNodeIndex: 1,
      paused: false,
      nodes: [
        { index: 1, stage: '起势', status: 'done' },
        { index: 2, stage: '承接', status: 'ready' },
        { index: 3, stage: '转折', status: 'ready' },
      ],
    },
  };
  const globalSettings = { enabled: true, topbarStyle: 'capsule', dice: { visibilityMode: 'visible' }, decision: {} };
  const calls = [];
  let saves = 0;
  const deps = {
    getGlobalSettings: () => globalSettings,
    getChatState: () => chatState,
    saveChatState: () => { saves += 1; },
    stageDice: async (spec) => {
      calls.push(['stageDice', spec]);
      return { roll: 42, tierShort: '大吉', ...spec };
    },
    drawDaily: async () => ({ title: '雨夜访客' }),
    arcNext: async () => {
      calls.push(['arcNext']);
      chatState.activeArc.currentNodeIndex = 2;
      return chatState.activeArc;
    },
    arcPause: () => { calls.push(['arcPause']); chatState.activeArc.paused = true; return true; },
    arcResume: () => { calls.push(['arcResume']); chatState.activeArc.paused = false; return true; },
    openArcReview: () => calls.push(['review']),
    diceVisibility: () => 'visible',
  };

  const roll = await executeFdCommand('roll adv +10 雨夜敲门', deps);
  assert.equal(roll.ok, true);
  assert.deepEqual(calls[0], ['stageDice', { mode: 'adv', modifier: 10, intent: '雨夜敲门' }]);
  assert.match(roll.text, /42\/100/);
  assert.equal(chatState.stagedRoll.roll, 42);
  assert.ok(saves > 0);

  const stealth = await executeFdCommand('roll', { ...deps, diceVisibility: () => 'stealth' });
  assert.equal(stealth.ok, true);
  assert.equal(/42/.test(stealth.text), false, '暗骰模式必须隐藏具体点数');

  const draw = await executeFdCommand('draw', deps);
  assert.equal(draw.ok, true);
  assert.match(draw.text, /雨夜访客/);
  assert.equal(chatState.stagedCue.title, '雨夜访客');

  const pause = await executeFdCommand('arc pause', deps);
  assert.equal(pause.ok, true);
  assert.equal(chatState.activeArc.paused, true);
  assert.ok(calls.some((c) => c[0] === 'arcPause'));

  const resume = await executeFdCommand('arc resume', deps);
  assert.equal(resume.ok, true);
  assert.equal(chatState.activeArc.paused, false);

  const next = await executeFdCommand('arc next', deps);
  assert.equal(next.ok, true);
  assert.ok(calls.some((c) => c[0] === 'arcNext'));

  const review = await executeFdCommand('arc review', deps);
  assert.equal(review.ok, true);
  assert.ok(calls.some((c) => c[0] === 'review'));

  const snooze = await executeFdCommand('snooze 5', deps);
  assert.equal(snooze.ok, true);
  assert.equal(chatState.snoozeTurns, 5);
  const wake = await executeFdCommand('snooze 0', deps);
  assert.equal(wake.ok, true);
  assert.equal(chatState.snoozeTurns, 0);
  const badSnooze = await executeFdCommand('snooze abc', deps);
  assert.equal(badSnooze.ok, false);

  const status = await executeFdCommand('status', deps);
  assert.equal(status.ok, true);
  assert.match(status.text, /总开关/);
  assert.match(status.text, /故事链/);

  const invalid = await executeFdCommand('bogus', deps);
  assert.equal(invalid.ok, false);
  assert.match(invalid.text, /无效的子命令/);

  const help = await executeFdCommand('', deps);
  assert.equal(help.ok, true);
  assert.match(help.text, /\/fd roll/);
});

test('P3-6 导入安全校验：外部 endpoint / baseUrl 变更识别并触发二次确认标记', () => {
  const current = {
    writerApi: { endpoint: 'https://old.example/v1' },
    decision: { baseUrl: 'https://decision.old/v1' },
  };

  const changed = detectExternalEndpointChanges(
    { writerApi: { endpoint: ' https://new.example/v1 ' }, decision: { baseUrl: 'https://decision.old/v1' } },
    current,
  );
  assert.equal(changed.length, 1, '只有真正变化的端点才进入二次确认');
  assert.equal(changed[0].field, 'writerApi.endpoint');
  assert.equal(changed[0].oldValue, 'https://old.example/v1');
  assert.equal(changed[0].newValue, 'https://new.example/v1');

  const both = detectExternalEndpointChanges(
    { writerApi: { endpoint: 'https://new.example/v1' }, decision: { baseUrl: 'https://decision.new/v1' } },
    current,
  );
  assert.equal(both.length, 2);
  assert.deepEqual(both.map((x) => x.field).sort(), ['decision.baseUrl', 'writerApi.endpoint']);

  assert.deepEqual(detectExternalEndpointChanges({ writerApi: { endpoint: ' https://old.example/v1 ' } }, current), [], '仅空白差异不算变更');
  assert.deepEqual(detectExternalEndpointChanges({}, current), []);
  assert.equal(detectExternalEndpointChanges({ writerApi: { endpoint: '' } }, current).length, 1, '清空端点同样是外部接口变更');

  const report = buildDiagnosticsReport(
    [{ level: 'error', code: 'HTTP_ERROR', message: '401 at https://api.example/v1/score?key=sk-secret', detail: { apiKey: 'sk-secret' } }],
    { version: '3.0.0' },
  );
  assert.equal(report.includes('sk-secret'), false, '排障报告必须脱敏 API Key');
  assert.equal(report.includes('api.example/v1/score'), true);
  assert.equal(report.includes('3.0.0'), true);
});

// ===================== 真实 UI 组件端到端集成（不 mock 组件回调） =====================

class FakeClassList {
  constructor() { this.set = new Set(); }
  add(...names) { for (const n of names) if (n) this.set.add(n); }
  remove(...names) { for (const n of names) this.set.delete(n); }
  contains(name) { return this.set.has(name); }
  toggle(name, force) {
    const on = force === undefined ? !this.set.has(name) : Boolean(force);
    if (on) this.set.add(name); else this.set.delete(name);
    return on;
  }
}

function decodeEntities(text) {
  return String(text ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&amp;/g, '&');
}

const VOID_TAGS = new Set(['input', 'br', 'img', 'hr', 'meta', 'link', 'source', 'area', 'base', 'col', 'embed', 'param', 'track', 'wbr']);

/** 极简 HTML 解析器：把 innerHTML 模板真正建成可查询的元素树。 */
function parseHtmlInto(doc, root, html) {
  const source = String(html ?? '');
  const stack = [root];
  const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>|([^<]+)/g;
  let m;
  while ((m = tokenRe.exec(source))) {
    if (m[0].startsWith('<!--')) continue;
    if (m[1]) {
      const tag = m[1].toLowerCase();
      for (let i = stack.length - 1; i > 0; i -= 1) {
        if (stack[i].tagName.toLowerCase() === tag) { stack.length = i; break; }
      }
      continue;
    }
    if (m[2]) {
      const el = doc.createElement(m[2]);
      const attrRe = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
      let a;
      while ((a = attrRe.exec(m[3] || ''))) {
        const name = a[1];
        const value = decodeEntities(a[2] ?? a[3] ?? a[4] ?? '');
        if (name === 'class') el.className = value;
        else el.setAttribute(name, value);
      }
      stack[stack.length - 1].appendChild(el);
      if (!m[4] && !VOID_TAGS.has(el.tagName.toLowerCase())) stack.push(el);
      continue;
    }
    if (m[5] !== undefined) stack[stack.length - 1].appendText(decodeEntities(m[5]));
  }
  return root;
}

class FakeElement {
  constructor(tagName) {
    this.tagName = String(tagName || 'div').toUpperCase();
    this.parentNode = null;
    this.children = [];
    this.classList = new FakeClassList();
    this.style = {};
    this.dataset = {};
    this.attrs = new Map();
    this.listeners = new Map();
    this._text = '';
    this._html = '';
    this.clientHeight = 800;
    this.clientWidth = 1200;
  }

  set className(value) { this.classList.set = new Set(String(value || '').split(/\s+/).filter(Boolean)); }
  get className() { return [...this.classList.set].join(' '); }

  set id(value) { this.setAttribute('id', value); }
  get id() { return this.getAttribute('id') || ''; }

  get parentElement() { return this.parentNode; }

  get firstElementChild() { return this.children[0] || null; }
  get lastElementChild() { return this.children[this.children.length - 1] || null; }

  get nextElementSibling() {
    if (!this.parentNode) return null;
    const siblings = this.parentNode.children;
    const index = siblings.indexOf(this);
    return index >= 0 ? siblings[index + 1] || null : null;
  }

  get previousElementSibling() {
    if (!this.parentNode) return null;
    const siblings = this.parentNode.children;
    const index = siblings.indexOf(this);
    return index > 0 ? siblings[index - 1] || null : null;
  }

  get offsetWidth() { return 0; }
  get offsetHeight() { return 0; }

  setAttribute(name, value) { this.attrs.set(String(name), String(value)); }
  getAttribute(name) { return this.attrs.has(String(name)) ? this.attrs.get(String(name)) : null; }
  removeAttribute(name) { this.attrs.delete(String(name)); }

  appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
  append(...nodes) { for (const node of nodes) this.appendChild(node); }
  appendText(text) { this._text += String(text); }
  insertBefore(child, ref) {
    child.parentNode = this;
    const index = this.children.indexOf(ref);
    if (index < 0) this.children.push(child); else this.children.splice(index, 0, child);
    return child;
  }
  prepend(child) { return this.insertBefore(child, this.children[0] || null); }
  remove() {
    if (!this.parentNode) return;
    const index = this.parentNode.children.indexOf(this);
    if (index >= 0) this.parentNode.children.splice(index, 1);
    this.parentNode = null;
  }

  contains(node) {
    if (node === this) return true;
    return this.children.some((child) => child.contains(node));
  }

  get isConnected() {
    let node = this;
    while (node.parentNode) node = node.parentNode;
    return node === fakeDocument;
  }

  set textContent(value) { this.children = []; this._text = String(value ?? ''); }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }

  set innerHTML(value) {
    this.children = [];
    this._text = '';
    parseHtmlInto(globalThis.document, this, String(value ?? ''));
  }
  get innerHTML() {
    return this._text + this.children.map((c) => c.outerHTML).join('');
  }
  get outerHTML() {
    const tag = this.tagName.toLowerCase();
    const attrs = [...this.attrs.entries()].map(([k, v]) => (v === '' ? ` ${k}` : ` ${k}="${v}"`)).join('');
    const cls = this.className ? ` class="${this.className}"` : '';
    return `<${tag}${cls}${attrs}>${this.innerHTML}</${tag}>`;
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const list = this.listeners.get(type) || [];
    const index = list.indexOf(fn);
    if (index >= 0) list.splice(index, 1);
  }

  matches(token) { return matchesToken(this, token); }
  closest(selector) {
    let node = this;
    while (node) {
      if (node.matches?.(selector)) return node;
      node = node.parentNode;
    }
    return null;
  }

  querySelectorAll(selector) { return queryAll(this, selector); }
  querySelector(selector) { return queryAll(this, selector)[0] || null; }

  getBoundingClientRect() { return { top: 10, left: 10, bottom: 30, right: 60, width: 50, height: 20 }; }
}

function matchesToken(el, token) {
  const sel = String(token || '').trim();
  if (!sel || !el?.tagName) return false;
  const tag = sel.match(/^([a-zA-Z][\w-]*)/);
  if (tag && el.tagName.toLowerCase() !== tag[1].toLowerCase()) return false;
  const idMatch = sel.match(/#([\w-]+)/);
  if (idMatch && el.getAttribute('id') !== idMatch[1]) return false;
  for (const cls of sel.match(/\.[\w-]+/g) || []) {
    if (!el.classList.contains(cls.slice(1))) return false;
  }
  for (const attr of sel.match(/\[[^\]]+\]/g) || []) {
    const inner = attr.slice(1, -1);
    const eq = inner.indexOf('=');
    if (eq < 0) {
      if (el.getAttribute(inner) === null) return false;
    } else {
      const name = inner.slice(0, eq).trim();
      const value = inner.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
      if (String(el.getAttribute(name)) !== value) return false;
    }
  }
  return true;
}

function queryAll(root, selector) {
  const parts = String(selector || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return [];
  const out = [];
  const matchesChain = (el) => {
    if (!matchesToken(el, parts[parts.length - 1])) return false;
    let node = el.parentNode;
    for (let i = parts.length - 2; i >= 0; i -= 1) {
      while (node && !matchesToken(node, parts[i])) node = node.parentNode;
      if (!node) return false;
      node = node.parentNode;
    }
    return true;
  };
  const walk = (node) => {
    for (const child of node.children) {
      if (matchesChain(child)) out.push(child);
      walk(child);
    }
  };
  walk(root);
  return out;
}

let fakeDocument = null;

function installFakeDom() {
  const documentElement = new FakeElement('html');
  documentElement.setAttribute('data-fd-theme', 'native');
  const body = new FakeElement('body');
  const head = new FakeElement('head');
  const doc = new FakeElement('#document');
  doc.listeners = new Map();
  doc.appendChild(documentElement);
  documentElement.appendChild(head);
  documentElement.appendChild(body);
  doc.documentElement = documentElement;
  doc.body = body;
  doc.head = head;
  doc.createElement = (tag) => new FakeElement(tag);
  doc.addEventListener = FakeElement.prototype.addEventListener.bind(doc);
  doc.removeEventListener = FakeElement.prototype.removeEventListener.bind(doc);
  doc.querySelectorAll = (selector) => queryAll(doc, selector);
  doc.querySelector = (selector) => queryAll(doc, selector)[0] || null;
  doc.getElementById = (id) => queryAll(doc, `#${id}`)[0] || null;
  fakeDocument = doc;

  const previousDocument = globalThis.document;
  const previousWindow = globalThis.window;
  globalThis.document = doc;
  globalThis.window = {
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {},
    getSelection: () => null,
  };

  return {
    document: doc,
    body,
    restore() {
      globalThis.document = previousDocument;
      globalThis.window = previousWindow;
      fakeDocument = null;
    },
  };
}

function buildClickEvent(target) {
  const path = [];
  let node = target;
  while (node) { path.push(node); node = node.parentNode; }
  return {
    type: 'click',
    target,
    currentTarget: target,
    prevented: 0,
    stopped: 0,
    _stopped: false,
    composedPath: () => path,
    preventDefault() { this.prevented += 1; },
    stopPropagation() { this.stopped += 1; this._stopped = true; },
  };
}

function dispatchClick(target) {
  const event = buildClickEvent(target);
  let node = target;
  while (node) {
    for (const fn of node.listeners?.get('click') || []) fn(event);
    if (event._stopped) break;
    node = node.parentNode;
  }
  return event;
}

function dispatchKeydown(key = 'Escape') {
  const event = {
    type: 'keydown',
    key,
    keyCode: key === 'Escape' ? 27 : 0,
    target: null,
    prevented: 0,
    stopped: 0,
    preventDefault() { this.prevented += 1; },
    stopPropagation() { this.stopped += 1; },
  };
  for (const fn of fakeDocument.listeners.get('keydown') || []) fn(event);
  return event;
}

function createMesElement(mesId) {
  const mes = new FakeElement('div');
  mes.className = 'mes';
  mes.setAttribute('mesid', String(mesId));
  const block = new FakeElement('div');
  block.className = 'mes_block';
  const chName = new FakeElement('div');
  chName.className = 'ch_name';
  const buttons = new FakeElement('div');
  buttons.className = 'mes_buttons';
  chName.appendChild(buttons);
  block.appendChild(chName);
  mes.appendChild(block);
  return mes;
}

function problemDiagnostics() {
  return getDiagnostics().filter((entry) => entry.level !== 'debug');
}

async function bootUiHarness({ withArc = false, initialMessages = 1 } = {}) {
  const dom = installFakeDom();
  // 与真实酒馆一致：#message_template 在前且含 mesid="" 的隐藏 .mes，#chat 在后。
  const template = new FakeElement('div');
  template.id = 'message_template';
  template.innerHTML = '<div class="mes" mesid=""><div class="mes_block"><div class="ch_name"><div class="mes_buttons"></div></div></div></div>';
  dom.body.appendChild(template);
  const chatEl = new FakeElement('div');
  chatEl.id = 'chat';
  dom.body.appendChild(chatEl);
  for (let i = 0; i < initialMessages; i += 1) chatEl.appendChild(createMesElement(i));
  dom.chatEl = chatEl;
  dom.template = template;
  const host = createMockHost({ chat: [{ is_user: false, mes: '第一句' }, { is_user: true, mes: '用户发言' }] });
  const gs = getGlobalSettings(host);
  const cs = getChatState(host);
  if (withArc) cs.activeArc = makeArc();
  const base = await loadBaseData();
  const runtimeData = getMergedRuntimeData(base, gs);
  const lifecycle = createLifecycleController({
    host,
    getRuntimeData: async () => runtimeData,
    onStateUpdated: () => {},
  });

  const workbench = createWorkbenchModal({
    host,
    lifecycle,
    getGlobalSettings: () => getGlobalSettings(host),
    getChatState: () => getChatState(host),
    getRuntimeData: () => runtimeData,
    rebuildRuntimeData: async () => {},
    onStateChanged: () => {},
  });
  const arcReview = createArcReviewModal({
    host,
    getGlobalSettings: () => getGlobalSettings(host),
    getChatState: () => getChatState(host),
    getRuntimeData: () => runtimeData,
    getProbe: () => probeContext(host),
    onOpenWriterConfig: () => workbench.open('arc'),
    onStateChanged: () => {},
  });
  const microPanel = createMicroPanel({
    host,
    lifecycle,
    getProbe: () => probeContext(host),
    getGlobalSettings: () => getGlobalSettings(host),
    getChatState: () => getChatState(host),
    getRuntimeData: () => runtimeData,
    onStateChanged: () => {},
    onOpenWorkbench: (tab) => workbench.open(tab || 'overview'),
    onOpenArcReview: () => arcReview.open(),
  });
  const statusBadge = createStatusBadge({
    onTogglePanel: (anchor) => microPanel.toggle(anchor),
    onToggleDiceAuto: async () => { await lifecycle.toggleDiceAutoEveryTurn(); },
    onRerollDice: async () => { await lifecycle.rerollTopbarDice(); },
    onToggleDaily: async () => { await lifecycle.toggleDailyEnabled(); },
    onRerollDaily: async () => { await lifecycle.rerollDailyCue(); },
    onToggleArc: async () => { await lifecycle.toggleArcPaused(); },
    onRerollArc: async () => { await lifecycle.rerollCurrentArcNode(); },
    onOpenArcReview: () => arcReview.open(),
    onOpenArcPanel: (anchor) => microPanel.openLauncher(anchor),
    onSetDiceVisibility: async (mode) => { await lifecycle.setDiceVisibility(mode); },
    onStageDice: async (spec) => { await lifecycle.stageDiceRoll(spec); },
    onToggleSkip: () => { lifecycle.toggleSkipNextTurn(); },
    onSetArcDailyMode: (mode) => { lifecycle.setArcDailyMode(mode); },
    onOpenWorkbench: (tab) => workbench.open(tab || 'overview'),
  });

  const refresh = () => statusBadge.update({
    globalSettings: getGlobalSettings(host),
    chatState: getChatState(host),
    armedRoll: lifecycle.getArmedRoll(),
    liveInlineRoll: null,
    runtimeData,
    lastReport: lifecycle.getLastTurnReport(),
  });
  statusBadge.ensureMounted();
  refresh();
  // 等待 microPanel / messageBadge 的「外部点击监听」延迟挂载完成，避免跨测试的异步残留。
  await tick(5);

  return { dom, host, gs, cs, lifecycle, workbench, arcReview, microPanel, statusBadge, refresh };
}

test('E2E-1 顶栏挂载：恢复骰子 / 日常 / 故事链三引擎按钮组与 🎨 入口', async () => {
  const ui = await bootUiHarness();
  try {
    const controls = ui.dom.document.querySelectorAll('.fd-mes-controls')[0];
    assert.ok(controls, '顶栏应挂载到最新消息 .ch_name');
    const groups = controls.querySelectorAll('.fd-mes-group');
    assert.equal(groups.length, 3, '应恢复三引擎按钮组');
    for (const group of groups) {
      assert.ok(group.querySelectorAll('.fd-mes-seg').length >= 3, '每组应含开关 / 查看 / 重roll');
    }
    const palette = controls.children.find((c) => c.classList.contains('fd-mes-palette'));
    assert.ok(palette, '🎨 微面板入口必须存在');
    assert.ok(controls.textContent.trim().length > 0, '按钮组应有可见文本');
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

test('E2E-2 🎨 真实打开 / 关闭微面板，外部空白点击生效且零错误', async () => {
  const ui = await bootUiHarness();
  try {
    const controls = ui.dom.document.querySelectorAll('.fd-mes-controls')[0];
    const palette = controls.children.find((c) => c.classList.contains('fd-mes-palette'));
    clearDiagnostics();
    dispatchClick(palette);
    const panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
    assert.ok(panel, '微面板必须真实挂载到 body');
    assert.equal(panel.style.display, 'flex');
    // 回归锁：面板只允许用 top 定位，绝不写 bottom（ST 的 html 高度可能为 0）。
    assert.equal(panel.style.bottom, 'auto', '微面板不得依赖 bottom 定位');
    assert.match(panel.style.top, /^\d+px$/, '微面板必须写明确的 top 坐标');
    assert.ok(panel.innerHTML.length > 200, '微面板 innerHTML 必须非空');
    assert.equal(problemDiagnostics().length, 0, '打开微面板不得产生错误/警告诊断');

    dispatchClick(palette);
    assert.equal(panel.style.display, 'none', '再点 🎨 应关闭面板');

    dispatchClick(palette);
    assert.equal(panel.style.display, 'flex');
    dispatchClick(ui.dom.document.body);
    assert.equal(panel.style.display, 'flex', '同帧外部点击不得立刻关掉刚打开的面板');
    await tick(5);
    dispatchClick(ui.dom.document.body);
    assert.equal(panel.style.display, 'none', '延迟挂载后，空白区点击应关闭面板');
    assert.equal(problemDiagnostics().length, 0);
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

test('E2E-3 顶栏骰子 / 日常查看段真实弹出 Popover，内容非空且不被同帧关闭', async () => {
  const ui = await bootUiHarness();
  try {
    const controls = ui.dom.document.querySelectorAll('.fd-mes-controls')[0];
    const groups = controls.querySelectorAll('.fd-mes-group');
    const diceView = groups[0].querySelectorAll('.fd-mes-seg')[1];
    const dailyView = groups[1].querySelectorAll('.fd-mes-seg')[1];

    clearDiagnostics();
    dispatchClick(diceView);
    let pop = ui.dom.document.body.children.find((c) => c.classList.contains('fd-l2-popover'));
    assert.ok(pop, '骰子 Popover 必须真实挂载');
    assert.equal(pop.style.display, 'flex');
    // 回归锁：Popover 只允许用 top/left 定位。
    assert.equal(pop.style.bottom, 'auto');
    assert.equal(pop.style.right, 'auto');
    assert.match(pop.style.top, /^\d+px$/);
    assert.ok(pop.innerHTML.length > 50, '骰子 Popover 内容必须非空');
    dispatchClick(ui.dom.document.body);
    assert.equal(pop.style.display, 'flex', '同帧外部点击不得关闭刚打开的 Popover');

    await tick(5);
    dispatchClick(diceView);
    assert.equal(pop.style.display, 'flex', '点击触发锚点不得关闭 Popover');
    dispatchClick(ui.dom.document.body);
    assert.equal(pop.style.display, 'none', '空白区点击应关闭 Popover');

    dispatchClick(dailyView);
    pop = ui.dom.document.body.children.find((c) => c.classList.contains('fd-l2-popover'));
    assert.equal(pop.style.display, 'flex');
    assert.ok(pop.innerHTML.includes('日常') || pop.innerHTML.includes('待命'));
    assert.equal(problemDiagnostics().length, 0);
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

test('E2E-4 微面板 ⚙️ 真实打开工作台，并依次切换全部 4 大场景中心不抛错', async () => {
  const ui = await bootUiHarness();
  try {
    const controls = ui.dom.document.querySelectorAll('.fd-mes-controls')[0];
    const palette = controls.children.find((c) => c.classList.contains('fd-mes-palette'));
    dispatchClick(palette);
    const panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
    const wbBtn = panel.querySelector('#fd_btn_workbench');
    assert.ok(wbBtn, '微面板内必须有工作台按钮');

    clearDiagnostics();
    dispatchClick(wbBtn);
    const backdrop = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    assert.ok(backdrop, '工作台模态必须真实挂载');
    assert.ok(backdrop.querySelector('.fd-modal'));
    assert.ok(backdrop.querySelector('.fd-modal-pane').innerHTML.length > 100);

    const tabs = [...backdrop.querySelectorAll('[data-fd-tab]')];
    assert.equal(tabs.length, 4, '工作台应有 4 大场景中心');
    assert.deepEqual(tabs.map((x) => x.getAttribute('data-fd-tab')), ['rules', 'models', 'studio', 'debug']);
    for (const tab of tabs) {
      const tabId = tab.getAttribute('data-fd-tab');
      dispatchClick(tab);
      const pane = backdrop.querySelector('.fd-modal-pane');
      assert.ok(pane, `中心 ${tabId} 渲染后必须仍有内容容器`);
      assert.ok(pane.innerHTML.length > 0, `中心 ${tabId} 内容不得为空`);
    }
    assert.equal(problemDiagnostics().length, 0, `切换全部中心不得产生错误诊断：${JSON.stringify(problemDiagnostics())}`);
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

test('E2E-5 故事链审稿室：微面板 👁️ 真实打开，activeArc 渲染，Escape 正确关闭', async () => {
  const ui = await bootUiHarness({ withArc: true });
  try {
    clearDiagnostics();
    // 真实链路：🎨 打开微面板 → 点「审稿」→ 审稿室挂载。
    const controls = ui.dom.document.querySelectorAll('.fd-mes-controls')[0];
    const palette = controls.children.find((c) => c.classList.contains('fd-mes-palette'));
    dispatchClick(palette);
    const panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
    assert.ok(panel, '微面板必须真实挂载');
    // v3.2 起 L1 改为三标签导演台，故事链动作收纳在「故事链」Tab。
    const arcTab = panel.querySelector('[data-fd-tab="arc"]');
    assert.ok(arcTab, '微面板必须有故事链 Tab');
    dispatchClick(arcTab);
    const reviewBtn = panel.querySelector('#fd_arc_review');
    assert.ok(reviewBtn, '故事链激活时微面板必须有审稿入口');
    dispatchClick(reviewBtn);

    const backdrop = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    assert.ok(backdrop, '审稿室模态必须真实挂载');
    assert.ok(backdrop.innerHTML.includes('审稿') || backdrop.innerHTML.includes('导演'), '审稿室应有真实内容');
    dispatchKeydown('Escape');
    assert.equal(ui.dom.document.querySelectorAll('.fd-modal-backdrop').length, 0, 'Escape 必须关闭审稿室');
    assert.equal(problemDiagnostics().length, 0);
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

test('E2E-6 顶栏三引擎直控：开关 / 重roll / 起链入口全部真实响应且零错误', async () => {
  const ui = await bootUiHarness();
  try {
    clearDiagnostics();
    const controls = ui.dom.document.querySelectorAll('.fd-mes-controls')[0];
    const groups = controls.querySelectorAll('.fd-mes-group');
    assert.equal(groups.length, 3);
    const diceSegs = groups[0].querySelectorAll('.fd-mes-seg');
    const dailySegs = groups[1].querySelectorAll('.fd-mes-seg');
    const arcSegs = groups[2].querySelectorAll('.fd-mes-seg');

    dispatchClick(diceSegs[0]);
    await tick(10);
    assert.equal(ui.cs.diceAutoEveryTurn, true, '🎲 开关必须真实切换');

    dispatchClick(diceSegs[2]);
    await tick(10);

    dispatchClick(dailySegs[0]);
    await tick(10);
    assert.equal(ui.cs.dailyEnabled, false, '🃏 开关必须真实切换');
    dispatchClick(dailySegs[0]);
    await tick(10);
    assert.equal(ui.cs.dailyEnabled, true);

    dispatchClick(arcSegs[1]);
    await tick(5);
    const panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
    assert.ok(panel, '无故事链时点 📖 应打开起链区');
    assert.equal(panel.style.display, 'flex');

    assert.equal(problemDiagnostics().length, 0, `顶栏直控不得产生错误诊断：${JSON.stringify(problemDiagnostics())}`);
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});



test('E2E-7 #message_template 污染防护：不注入控制条、不锁死缓存、只挂最新真实楼层', async () => {
  const ui = await bootUiHarness({ initialMessages: 0 });
  try {
    // 1) 空聊天：模板里的 .mes[mesid=""] 绝不能被当成第 0 楼。
    assert.equal(findLatestChatMessage(), null, '空 #chat 时不得返回模板里的伪楼层');
    assert.equal(ui.dom.template.querySelectorAll('.fd-mes-controls').length, 0, '空聊天时绝不能把控制条挂进 #message_template');
    assert.equal(ui.dom.document.querySelectorAll('.fd-mes-controls').length, 0);

    // 2) 追加 2 条真实消息：全文档只允许一条控制条，且挂在 mesid=1。
    ui.dom.chatEl.appendChild(createMesElement(0));
    ui.dom.chatEl.appendChild(createMesElement(1));
    ui.statusBadge.ensureMounted();
    ui.refresh();

    const controls = ui.dom.document.querySelectorAll('.fd-mes-controls');
    assert.equal(controls.length, 1, '全文档只允许存在一条 .fd-mes-controls');
    assert.equal(findLatestChatMessage()?.id, 1);
    assert.equal(getLatestMessageId(), 1, 'getLatestMessageId 必须返回真实最新楼层');
    assert.equal(controls[0].closest('.mes')?.getAttribute('mesid'), '1', '控制条必须挂在最新真实楼层');
    assert.equal(ui.dom.template.querySelectorAll('.fd-mes-controls').length, 0, '模板内必须始终为空');

    // 3) 点击最新楼层的 🎨：微面板真实弹出，且最新楼层判定不受影响。
    dispatchClick(controls[0].querySelector('.fd-mes-palette'));
    const panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
    assert.ok(panel, '微面板必须真实挂载');
    assert.equal(panel.style.display, 'flex');
    assert.equal(getLatestMessageId(), 1);
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});



// ===================== Decision X-Ray 与 Schema =====================

test('P3-7 Decision X-Ray：silenceBias 负值降门槛/正值升门槛，topCandidates 为降序 Top3', async () => {
  const pool = fakePool([
    entry('a', 0.9, '甲'),
    entry('b', 0.7, '乙', 'M02'),
    entry('c', 0.5, '丙', 'M03', 'seed'),
    entry('d', 0.2, '丁', 'M04'),
  ]);
  const baseGate = gateDecisionPool(pool, { smartSilence: false, force: false, silenceBias: 0 });
  const eager = gateDecisionPool(pool, { smartSilence: false, force: false, silenceBias: -0.15 });
  const reserved = gateDecisionPool(pool, { smartSilence: false, force: false, silenceBias: 0.15 });
  assert.ok(eager.threshold < baseGate.threshold, '负值（更积极）必须降低静默门槛');
  assert.ok(reserved.threshold > baseGate.threshold, '正值（更克制）必须提高静默门槛');
  assert.equal(baseGate.topCandidates.length, 3);
  assert.deepEqual(baseGate.topCandidates.map((c) => c.id), ['a', 'b', 'c']);
  assert.ok(baseGate.topCandidates[0].score >= baseGate.topCandidates[1].score);
  assert.ok(baseGate.topCandidates[1].score >= baseGate.topCandidates[2].score);
  assert.equal(baseGate.topCandidates[2].title, '伏笔·丙');

  const flat = fakePool([entry('x', 0.4, 'X'), entry('y', 0.4, 'Y')]);
  const flatBase = gateDecisionPool(flat, { smartSilence: false, force: false, silenceBias: 0 });
  const flatEager = gateDecisionPool(flat, { smartSilence: false, force: false, silenceBias: -0.2 });
  assert.equal(flatBase.sigma, 0);
  assert.ok(Math.abs((flatBase.threshold - flatEager.threshold) - 0.2) < 1e-9, 'sigma 为 0 时偏移仍需按单位方差平滑生效');

  const host = createMockHost();
  const gs = getGlobalSettings(host);
  gs.dailySelectorMode = 'decision';
  gs.decision = { ...gs.decision, enabled: true, baseUrl: 'https://decision.test/v1', silenceBias: -0.15 };
  const base = await loadBaseData();
  const runtimeData = getMergedRuntimeData(base, gs);
  const res = await planSingleTurnSmart(getChatState(host), gs, runtimeData, probeContext(host), { poolOverride: pool, rng: () => 0.1 });
  assert.equal(res.decisionMeta?.source, 'decision');
  assert.equal(res.decisionMeta.topCandidates.length, 3);
  assert.deepEqual(res.decisionMeta.topCandidates.map((c) => c.id), ['a', 'b', 'c']);
  assert.equal(res.decisionMeta.silenceBias, -0.15);
  assert.equal(typeof res.decisionMeta.threshold, 'number');
});

test('P3-8 Schema：decision.silenceBias 与 topbarStyle 的默认值、钳制与 v2→v3 幂等迁移', () => {
  const def = createDefaultGlobalSettings();
  assert.equal(def.decision.silenceBias, 0);
  assert.equal(def.topbarStyle, 'full', '顶栏已统一为三引擎直控，胶囊模式废弃');

  const v2 = {
    version: 2,
    decision: { enabled: true, baseUrl: 'https://decision.test/v1', silenceBias: -9 },
    topbarStyle: 'nonsense',
  };
  const migrated = migrateGlobalSettings(v2);
  assert.equal(migrated.version, SCHEMA_VERSION);
  assert.equal(migrated.decision.silenceBias, -0.3, '越界负值必须钳制到 -0.30');
  assert.equal(migrated.topbarStyle, 'full', '非法枚举必须回退默认值');
  assert.equal(
    migrateGlobalSettings({ version: 2, topbarStyle: 'capsule' }).topbarStyle,
    'capsule',
    '旧配置里的 capsule 字段必须保留且不报错（只是不再生效）',
  );

  const positive = migrateGlobalSettings({ version: 2, decision: { silenceBias: 0.9 } });
  assert.equal(positive.decision.silenceBias, 0.3, '越界正值必须钳制到 +0.30');

  const again = migrateGlobalSettings(migrated);
  assert.deepEqual(again, migrated, '迁移必须幂等');
  const third = migrateGlobalSettings(again);
  assert.deepEqual(third, again, '迁移必须幂等（第三次）');
});

// ===================== Phase 4A：L1 三标签导演台 =====================

/** 打开 L1 微面板并返回面板节点。 */
function openMicroPanel(ui) {
  const controls = ui.dom.document.querySelectorAll('.fd-mes-controls')[0];
  const palette = controls.children.find((c) => c.classList.contains('fd-mes-palette'));
  dispatchClick(palette);
  return ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
}

test('P4-1 L1 三段骨架：下轮预告条 + 3 标签 + 上轮实况条，默认停在氛围 Tab', async () => {
  const ui = await bootUiHarness();
  try {
    clearDiagnostics();
    const panel = openMicroPanel(ui);
    assert.ok(panel, '微面板必须真实挂载');
    assert.ok(panel.querySelector('.fd-l1-top'), '必须有顶部固定区');
    assert.ok(panel.querySelector('.fd-next-preview'), '必须有下轮预告条');
    const tabs = [...panel.querySelectorAll('[data-fd-tab]')];
    assert.equal(tabs.length, 3, '必须恰好 3 个标签');
    assert.deepEqual(tabs.map((x) => x.getAttribute('data-fd-tab')), ['vibe', 'arc', 'dice']);
    assert.ok(tabs[0].classList.contains('fd-active'), '默认应停在氛围 Tab');
    assert.ok(panel.querySelector('[data-fd-pane="vibe"]'), '氛围面板必须渲染');
    assert.ok(panel.querySelector('.fd-l1-body'), '必须有中部独立滚动区');
    assert.ok(panel.querySelector('.fd-l1-bottom'), '必须有底部固定区');
    assert.ok(panel.querySelector('#fd_toggle_report_detail'), '必须有上轮实况条');
    assert.equal(problemDiagnostics().length, 0, `不得有错误诊断：${JSON.stringify(problemDiagnostics())}`);
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

test('P4-2 预告芯片精准切 Tab，且三段骨架外框不随 Tab 重建', async () => {
  const ui = await bootUiHarness();
  try {
    clearDiagnostics();
    const panel = openMicroPanel(ui);

    dispatchClick(panel.querySelector('[data-fd-goto="dice"]'));
    assert.ok(panel.querySelector('[data-fd-tab="dice"]').classList.contains('fd-active'), '点预告芯片必须切到命运骰');
    assert.ok(panel.querySelector('[data-fd-pane="dice"]'), '命运骰面板必须渲染');
    assert.ok(panel.querySelector('[data-fd-dice-hero]'), '必须有大号待命点数卡');

    dispatchClick(panel.querySelector('[data-fd-goto="arc"]'));
    assert.ok(panel.querySelector('[data-fd-tab="arc"]').classList.contains('fd-active'), '点预告芯片必须切到故事链');
    assert.ok(panel.querySelector('[data-fd-pane="arc"]'), '故事链面板必须渲染');
    assert.ok(panel.querySelector('#fd_arc_pitch'), '未开链时必须渲染开拍卡片');

    // 切 Tab 后三段骨架结构必须完整保留（固定骨架，不随 Tab 增删）。
    assert.equal(panel.querySelectorAll('.fd-l1-top').length, 1);
    assert.equal(panel.querySelectorAll('.fd-l1-tabs').length, 1);
    assert.equal(panel.querySelectorAll('.fd-l1-body').length, 1);
    assert.equal(panel.querySelectorAll('.fd-l1-bottom').length, 1);
    assert.equal(problemDiagnostics().length, 0);
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

test('P4-3 决策模型未配置时智选快控与 X-Ray 不渲染，配置后立即可见', async () => {
  const ui = await bootUiHarness();
  try {
    clearDiagnostics();
    const panel = openMicroPanel(ui);
    assert.equal(panel.querySelectorAll('[data-fd-selector]').length, 0, '未配置决策模型不得占位');
    dispatchClick(panel.querySelector('#fd_toggle_report_detail'));
    assert.equal(panel.querySelectorAll('[data-fd-silence-bias]').length, 0, '未配置时不得渲染积极度');

    ui.gs.decision.enabled = true;
    ui.gs.decision.baseUrl = 'https://decision.test/v1';
    ui.microPanel.render();
    assert.ok(panel.querySelectorAll('[data-fd-selector]').length >= 1, '配置后必须出现智选快控');
    assert.ok(panel.querySelectorAll('[data-fd-silence-bias]').length >= 1, '配置后必须出现积极度');

    // X-Ray 只在上一轮真的走了决策模型时出现；纯函数可直接验证。
    assert.equal(panel.querySelector('.fd-xray'), null, '没有决策元数据时不得渲染 X-Ray');
    assert.equal(renderDecisionXray(null), '');
    assert.equal(renderDecisionXray({ source: 'local' }), '');
    const xray = renderDecisionXray({
      source: 'decision',
      topCandidates: [{ id: 'a', title: '甲', score: 0.9 }, { id: 'b', title: '乙', score: 0.4 }],
      threshold: 0.3,
      noiseScore: 0.1,
      silenceBias: 0,
    });
    assert.ok(xray.includes('fd-xray'), '有元数据时必须渲染透视条');
    assert.ok(xray.includes('甲') && xray.includes('乙'), '候选必须展示');
    assert.ok(xray.includes('静默哨兵线'));
    assert.equal(problemDiagnostics().length, 0);
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

test('P4-4 头部 1 键总开关点击立即联动总开关与日常开关', async () => {
  const ui = await bootUiHarness();
  try {
    const panel = openMicroPanel(ui);
    assert.equal(ui.gs.enabled, true);
    assert.equal(ui.cs.dailyEnabled, true);
    dispatchClick(panel.querySelector('#fd_main_switch'));
    assert.equal(ui.gs.enabled, false, '总开关必须立即关闭');
    assert.equal(ui.cs.dailyEnabled, false, '日常必须同步收起');
    assert.equal(panel.querySelector('#fd_main_switch').getAttribute('aria-checked'), 'false');
    dispatchClick(panel.querySelector('#fd_main_switch'));
    assert.equal(ui.gs.enabled, true);
    assert.equal(ui.cs.dailyEnabled, true);
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

test('P4-5 arcDrift 回溯提示在任意 Tab 均置顶可见，忽略后消失', async () => {
  const ui = await bootUiHarness();
  try {
    setEphemeralState('arcDrift', { drifted: true, targetCursor: { actIndex: 2, nodeIndex: 1 } });
    const panel = openMicroPanel(ui);
    for (const tabId of ['vibe', 'arc', 'dice']) {
      dispatchClick(panel.querySelector(`[data-fd-tab="${tabId}"]`));
      const notice = panel.querySelector('[data-fd-notice="drift"]');
      assert.ok(notice, `Tab ${tabId} 必须显示回溯提示`);
      assert.ok(notice.querySelector('#fd_arc_drift_rollback'), '必须有一键回退');
      assert.ok(notice.querySelector('#fd_arc_drift_dismiss'), '必须有忽略');
    }
    dispatchClick(panel.querySelector('#fd_arc_drift_dismiss'));
    assert.equal(panel.querySelector('[data-fd-notice="drift"]'), null, '忽略后提示必须消失');
  } finally {
    setEphemeralState('arcDrift', null);
    await tick(5);
    ui.dom.restore();
  }
});

/** 直接触发假 DOM 元素上已注册的监听器。 */
function fireEvent(el, type, event = {}) {
  for (const fn of el.listeners?.get(type) || []) {
    fn({ type, target: el, preventDefault() {}, stopPropagation() {}, ...event });
  }
}

test('P4-6 审稿室分镜时间轴：节点状态 / 目标与里程碑编辑 / 伏笔增删 / 节拍分段 / Esc', async () => {
  const ui = await bootUiHarness({ withArc: true });
  try {
    clearDiagnostics();
    ui.arcReview.open();
    const backdrop = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    assert.ok(backdrop, '审稿室必须真实挂载');
    assert.ok(backdrop.querySelector('.fd-timeline'), '必须渲染分镜时间轴');
    assert.equal(backdrop.querySelectorAll('.fd-timeline-node').length, 3, '三个节点都要在场');
    assert.ok(backdrop.querySelector('.fd-node-current'), '当前节必须高亮');
    assert.ok(backdrop.querySelector('.fd-node-upcoming'), '后续节点必须存在');
    assert.ok(backdrop.querySelector('.fd-node-fog'), '迷雾开启时后续节点必须磨砂隐藏');

    // 当前节可编辑局势目标与推进会里程碑，逐键落盘。
    const goal = backdrop.querySelector('[data-fd-edit-goal="0"]');
    assert.ok(goal, '当前节必须有目标编辑框');
    goal.value = '新的局势目标';
    fireEvent(goal, 'input');
    assert.equal(ui.cs.activeArc.nodes[0].situationGoal, '新的局势目标', '目标必须实时落盘');
    const exit = backdrop.querySelector('[data-fd-edit-exit="0"]');
    assert.ok(exit, '当前节必须有里程碑编辑框');
    exit.value = '新的里程碑';
    fireEvent(exit, 'input');
    assert.equal(ui.cs.activeArc.nodes[0].exitCriteria, '新的里程碑', '里程碑必须实时落盘');

    // 揭开迷雾后，后续节点同样可读可编辑。
    dispatchClick(backdrop.querySelector('[data-fd-reveal-node="1"]'));
    assert.ok(backdrop.querySelector('[data-fd-edit-goal="1"]'), '揭开后必须可编辑');

    // 伏笔池：输入 → 新增 → 删除。
    const input = backdrop.querySelector('#fd_add_hook_input');
    input.value = '雨夜的车票';
    fireEvent(input, 'input');
    dispatchClick(backdrop.querySelector('#fd_add_hook_btn'));
    await tick(5);
    assert.equal(ui.cs.activeArc.realHooks.length, 1, '新增伏笔必须落盘');
    const tag = backdrop.querySelector('.fd-hook-tag');
    assert.ok(tag, '伏笔 Tag 必须渲染');
    dispatchClick(tag.querySelector('[data-fd-del-hook]'));
    await tick(5);
    assert.equal(ui.cs.activeArc.realHooks.length, 0, '删除伏笔必须落盘');

    // 节拍模式：决策模型未启用时禁用决策裁判，其余可切换。
    const decisionBtn = backdrop.querySelector('[data-fd-pacing="decision_judge"]');
    assert.ok(decisionBtn, '必须渲染决策裁判选项');
    assert.notEqual(decisionBtn.getAttribute('disabled'), null, '决策模型未启用时必须禁用');
    dispatchClick(backdrop.querySelector('[data-fd-pacing="manual"]'));
    assert.equal(ui.cs.activeArc.pacingMode, 'manual', '节拍模式必须落盘');

    // 全揭迷雾后所有节点都可编辑。
    dispatchClick(backdrop.querySelector('#fd_review_reveal_all'));
    assert.ok(backdrop.querySelectorAll('[data-fd-edit-goal]').length >= 3, '全揭迷雾后所有节点可编辑');

    dispatchKeydown('Escape');
    assert.equal(ui.dom.document.querySelectorAll('.fd-modal-backdrop').length, 0, 'Esc 必须关闭审稿室');
    assert.equal(problemDiagnostics().length, 0, `审稿室操作不得产生错误诊断：${JSON.stringify(problemDiagnostics())}`);
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

// ===================== Phase 4B：4 大场景中心工作台 =====================

test('P4-7 旧页签 id 100% 兼容路由，未知 id 安全回落', () => {
  const expected = {
    overview: 'rules',
    appearance: 'rules',
    rules: 'rules',
    arc: 'models',
    decision: 'models',
    models: 'models',
    cards: 'studio',
    dice: 'studio',
    studio: 'studio',
    data: 'debug',
    diagnostics: 'debug',
    debug: 'debug',
  };
  for (const [input, hub] of Object.entries(expected)) {
    assert.equal(resolveWorkbenchTarget(input).tab, hub, `${input} 必须路由到 ${hub}`);
  }
  assert.equal(resolveWorkbenchTarget('arc').focusCard, 'writer');
  assert.equal(resolveWorkbenchTarget('decision').focusCard, 'decision');
  assert.equal(resolveWorkbenchTarget('cards').subTab, 'cards');
  assert.equal(resolveWorkbenchTarget('dice').subTab, 'dice');
  // 未知 / 原型键 / 空值一律回落 rules，绝不产生死链。
  for (const bad of ['nonsense', '__proto__', 'constructor', '', null, undefined, 42]) {
    assert.equal(resolveWorkbenchTarget(bad).tab, 'rules');
  }
});

test('P4-8 工作台 4 中心与 studio 双子页真实切换，旧入口精准落点', async () => {
  const ui = await bootUiHarness();
  try {
    clearDiagnostics();
    ui.workbench.open('rules');
    const backdrop = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    assert.ok(backdrop, '工作台必须真实挂载');
    assert.ok(backdrop.querySelector('[data-fd-tab="rules"]').classList.contains('fd-active'));

    // 4 个中心逐个真实点击切换。
    for (const hub of ['models', 'studio', 'debug', 'rules']) {
      dispatchClick(backdrop.querySelector(`[data-fd-tab="${hub}"]`));
      assert.ok(backdrop.querySelector(`[data-fd-tab="${hub}"]`).classList.contains('fd-active'), `${hub} 必须激活`);
      assert.ok(backdrop.querySelector('.fd-modal-pane').innerHTML.length > 100, `${hub} 内容不得为空`);
    }

    // studio 双子页。
    dispatchClick(backdrop.querySelector('[data-fd-tab="studio"]'));
    dispatchClick(backdrop.querySelector('[data-fd-subtab="dice"]'));
    assert.ok(backdrop.querySelector('[data-fd-scale-viz]'), '命运刻度子页必须渲染可视化条');
    dispatchClick(backdrop.querySelector('[data-fd-subtab="cards"]'));
    assert.ok(backdrop.querySelector('#fd_card_search'), '日常卡池子页必须渲染搜索框');

    // 旧入口 open() 路由。
    ui.workbench.open('arc');
    assert.ok(backdrop.querySelector('[data-fd-tab="models"]').classList.contains('fd-active'));
    assert.ok(backdrop.querySelector('#fd_writer_card'), 'arc 必须落到编剧卡片');
    ui.workbench.open('decision');
    assert.ok(backdrop.querySelector('[data-fd-tab="models"]').classList.contains('fd-active'));
    assert.ok(backdrop.querySelector('#fd_decision_card'), 'decision 必须落到决策卡片');
    ui.workbench.open('cards');
    assert.ok(backdrop.querySelector('[data-fd-tab="studio"]').classList.contains('fd-active'));
    assert.ok(backdrop.querySelector('[data-fd-subtab="cards"]').classList.contains('fd-active'));
    ui.workbench.open('data');
    assert.ok(backdrop.querySelector('[data-fd-tab="debug"]').classList.contains('fd-active'));
    assert.ok(backdrop.querySelector('#fd_import_area'), 'data 必须落到导入导出卡');

    // 启用决策通道后，卡片从「未启用」折叠态切换为完整配置。
    ui.workbench.open('decision');
    const enableBtn = backdrop.querySelector('#fd_enable_decision');
    assert.ok(enableBtn, '未启用时必须给出启用按钮');
    dispatchClick(enableBtn);
    assert.equal(ui.gs.decision.enabled, true, '启用按钮必须立即生效');
    assert.ok(backdrop.querySelector('#fd_decision_enabled'), '启用后必须展示完整配置');

    assert.equal(problemDiagnostics().length, 0, `工作台操作不得产生错误诊断：${JSON.stringify(problemDiagnostics())}`);
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

test('P4-9 命运刻度可视化：档位占比渲染，断层与重叠均有警告', async () => {
  const ui = await bootUiHarness();
  try {
    clearDiagnostics();
    ui.workbench.open('dice');
    const backdrop = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    assert.ok(backdrop.querySelector('[data-fd-subtab="dice"]').classList.contains('fd-active'), 'dice 旧入口必须直达刻度子页');

    let viz = backdrop.querySelector('[data-fd-scale-viz]');
    assert.ok(viz, '必须渲染可视化条');
    assert.ok(viz.querySelectorAll('.fd-scale-seg').length >= 2, '每一档都必须有占比段');
    assert.ok(viz.querySelectorAll('.fd-scale-legend-item').length >= 2, '每一档都必须有图例');
    assert.ok(viz.querySelectorAll('.fd-scale-tick').length >= 5, '必须有 1/25/50/75/100 刻度');

    // 制造断层：默认首档 1~5、次档 6~25，把首档上限压到 3 即可留出 4~5 空白。
    const firstMax = backdrop.querySelector('[data-fd-tier-max="0"]');
    firstMax.value = '3';
    fireEvent(firstMax, 'change');
    viz = backdrop.querySelector('[data-fd-scale-viz]');
    assert.ok(viz.querySelector('.fd-scale-gap'), '断层必须用红色斜纹段标出');
    assert.ok(viz.querySelector('.fd-scale-warn').textContent.includes('未覆盖'), '断层必须有文字警告');

    // 制造重叠：把第 2 档下限压到第 1 档区间内。
    const secondMin = backdrop.querySelector('[data-fd-tier-min="1"]');
    secondMin.value = '2';
    fireEvent(secondMin, 'change');
    viz = backdrop.querySelector('[data-fd-scale-viz]');
    assert.ok(viz.querySelector('.fd-scale-overlap'), '重叠档位必须高亮');
    assert.ok(viz.innerHTML.includes('存在区间重叠'), '重叠必须有文字警告');
    assert.equal(problemDiagnostics().length, 0);
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

// ===================== v3.2.1 封板回归 =====================

test('P5-1 扩展抽屉双向同步：toggleMaster / applyMode 通知宿主，deriveRunMode 三模式准确', async () => {
  const dom = installFakeDom();
  try {
    const container = dom.document.createElement('div');
    container.id = 'extensions_settings2';
    dom.body.appendChild(container);
    const host = createMockHost();
    let changes = 0;
    const drawer = createSettingsDrawer({
      host,
      getGlobalSettings: () => getGlobalSettings(host),
      getChatState: () => getChatState(host),
      saveGlobalSettings: () => {},
      saveChatState: () => {},
      onStateChanged: () => { changes += 1; },
    });
    assert.equal(drawer.mount(), true, '抽屉必须挂到 #extensions_settings2');
    const root = container.querySelector('.fd-drawer-root');
    assert.ok(root, '抽屉根节点必须存在');

    dispatchClick(root.querySelector('[data-fd-role="master-toggle"]'));
    assert.equal(changes, 1, '总开关切换必须通知宿主');
    assert.equal(getGlobalSettings(host).enabled, false, '总开关必须真实落盘');

    dispatchClick(root.querySelector('[data-fd-mode="dual"]'));
    assert.equal(changes, 2, '模式切换必须通知宿主');
    const gs = getGlobalSettings(host);
    assert.equal(gs.arcEngineMode, 'dual_core');
    assert.equal(gs.dailySelectorMode, 'decision');
    assert.equal(gs.decision.enabled, true);

    // refresh() 只重绘自身，绝不反向触发 onStateChanged（否则 index.refreshUI 会递归）。
    drawer.refresh();
    assert.equal(changes, 2, 'refresh 不得触发 onStateChanged');

    assert.equal(deriveRunMode({ decision: { enabled: true }, arcEngineMode: 'dual_core' }), 'dual');
    assert.equal(deriveRunMode({ decision: { enabled: true }, arcEngineMode: 'decision_fast' }), 'dual');
    assert.equal(deriveRunMode({ arcEngineMode: 'llm_only' }), 'writer');
    assert.equal(deriveRunMode({ arcEngineMode: 'dual_core', decision: { enabled: false } }), 'writer', '外部编剧已启用但未开决策 → 编剧');
    assert.equal(deriveRunMode({ arcEngineMode: 'mechanical' }), 'local');
    assert.equal(deriveRunMode({ arcEngineMode: 'mechanical', decision: { enabled: true } }), 'local');
    assert.equal(deriveRunMode({ arcEngineMode: 'llm_only', decision: { enabled: true } }), 'writer', '故事链走纯 LLM 时仍显示编剧模式');
    assert.equal(deriveRunMode({ arcEngineMode: 'decision_fast', decision: { enabled: true } }), 'dual', '决策极速链 + 决策模型 → 双核');
  } finally {
    dom.restore();
  }
});

test('P5-2 暗骰 /fd roll：返回成功占位且绝不泄露点数，也不覆写 stagedRoll', async () => {
  const host = createMockHost();
  const gs = getGlobalSettings(host);
  gs.dice.visibilityMode = 'stealth';
  const cs = getChatState(host);
  cs.stagedRoll = null;
  const lifecycle = createLifecycleController({ host, getRuntimeData: async () => null, onStateUpdated: () => {} });
  const deps = {
    getGlobalSettings: () => gs,
    getChatState: () => cs,
    saveChatState: () => {},
    stageDice: (spec) => lifecycle.stageDiceRoll(spec),
    diceVisibility: () => 'stealth',
  };

  const res = await executeFdCommand('roll adv +7 雨夜', deps);
  assert.equal(res.ok, true, '暗骰已武装必须视为成功');
  assert.match(res.text, /暗骰/);
  assert.equal(/\d+\/100/.test(res.text), false, '暗骰文案绝不能泄露点数');
  assert.equal(cs.stagedRoll, null, '暗骰绝不能写入 chatState.stagedRoll');

  const armed = lifecycle.getArmedRoll();
  assert.ok(armed, '暗骰必须保存在内存级 armedOneShotRoll');
  assert.equal(armed.visibility, 'stealth');
  assert.equal(armed.mode, 'adv');
  assert.equal(armed.modifier, 7);
  assert.equal(armed.intent, '雨夜');
  assert.equal(armed.roll, undefined, '武装对象不得携带点数');
});

test('P5-3 /fd snooze 与 arc pause：落盘后通知宿主，且 arc.revision 递增', async () => {
  const arc = makeArc({ revision: 1 });
  const chatState = { snoozeTurns: 0, activeArc: arc };
  let changes = 0;
  const deps = {
    getGlobalSettings: () => ({ enabled: true }),
    getChatState: () => chatState,
    saveChatState: () => {},
    onStateChanged: () => { changes += 1; },
    mutateArc,
  };

  const snooze = await executeFdCommand('snooze 3', deps);
  assert.equal(snooze.ok, true);
  assert.equal(chatState.snoozeTurns, 3);
  assert.equal(changes, 1, 'snooze 落盘后必须通知宿主');

  const before = arc.revision;
  const pause = await executeFdCommand('arc pause', deps);
  assert.equal(pause.ok, true);
  assert.equal(arc.paused, true);
  assert.equal(arc.revision, before + 1, '回退分支必须走 mutateArc 递增 revision');
  assert.equal(changes, 2, 'arc pause 变更后必须通知宿主');
});

test('P5-4 跨幕回退 needsReweave：L1/审稿室提示可见，applyActSpine 后自动清零', async () => {
  const ui = await bootUiHarness({ withArc: true });
  try {
    clearDiagnostics();
    ui.cs.activeArc.actIndex = 2;
    const rollback = rollbackArcToCursor(ui.cs, {
      arcId: ui.cs.activeArc.arcId,
      actIndex: 1,
      nodeIndex: 0,
      turnsSpent: 0,
      totalTurnsSpent: 0,
      isFadingOut: false,
    });
    assert.equal(rollback.crossAct, true);
    assert.equal(ui.cs.activeArc.needsReweave, true, '跨幕回退必须标记待重构');

    ui.arcReview.open();
    const reviewBackdrop = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    assert.ok(reviewBackdrop.querySelector('[data-fd-needs-reweave]'), '审稿室必须显示重构提示');
    assert.ok(reviewBackdrop.querySelector('#fd_review_reweave_hint'), '审稿室必须提供一键重构');
    assert.match(reviewBackdrop.textContent, /已跨幕回退/);

    const panel = openMicroPanel(ui);
    dispatchClick(panel.querySelector('[data-fd-tab="arc"]'));
    assert.ok(panel.querySelector('[data-fd-needs-reweave]'), 'L1 故事链卡片必须显示重构提示');
    assert.ok(panel.querySelector('#fd_arc_reweave_hint'), 'L1 必须提供一键重构');

    applyActSpine(ui.cs.activeArc, { actTitle: '新一幕', nodes: [{ stage: '起势' }], hookTexts: [] }, false);
    assert.equal(ui.cs.activeArc.needsReweave, false, '新脊梁落地后提示必须自动清零');
    ui.microPanel.render();
    assert.equal(panel.querySelector('[data-fd-needs-reweave]'), null, '清零后 L1 不得再渲染提示');
    assert.equal(problemDiagnostics().length, 0);
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

test('P5-5 requestLlmBypass(st_profile)：外部 AbortSignal 取消抛出 ABORTED', async () => {
  const makeHost = () => ({
    ConnectionManagerRequestService: {
      sendRequest: (profileId, messages, maxTokens, opts) => new Promise((resolve, reject) => {
        const signal = opts?.signal;
        const fail = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        if (signal?.aborted) return fail();
        signal?.addEventListener('abort', fail, { once: true });
      }),
    },
  });
  const globalSettings = { writerApi: { mode: 'st_profile', profileId: 'p1', timeoutMs: 0 } };

  const controller = new AbortController();
  const pending = requestLlmBypass({ systemPrompt: 's', userPrompt: 'u', globalSettings, host: makeHost(), signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, (err) => {
    assert.equal(err.name, 'TransportError');
    assert.equal(err.code, 'ABORTED', '外部取消必须归一化为 ABORTED，而不是 TIMEOUT');
    return true;
  });

  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    requestLlmBypass({ systemPrompt: 's', userPrompt: 'u', globalSettings, host: makeHost(), signal: preAborted.signal }),
    (err) => err.code === 'ABORTED',
  );
});

test('P5-6 顶栏起链进度：arcCreationStatus 走 ephemeral store 时显示「构思中…」', async () => {
  const ui = await bootUiHarness();
  try {
    setEphemeralState('arcCreationStatus', { active: true, phaseText: '构思中' });
    ui.refresh();
    const controls = ui.dom.document.querySelectorAll('.fd-mes-controls')[0];
    assert.match(controls.textContent, /构思中/, '顶栏必须从 ephemeral store 读取起链进度');
  } finally {
    setEphemeralState('arcCreationStatus', null);
    await tick(5);
    ui.dom.restore();
  }
});

test('P5-7 工作台焦点卡精准高亮：decision 只标记决策卡，arc 只标记编剧卡', async () => {
  const ui = await bootUiHarness();
  try {
    ui.workbench.open('decision');
    const backdrop = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    assert.ok(backdrop.querySelector('#fd_decision_card'));
    assert.ok(backdrop.querySelector('#fd_writer_card'));
    assert.equal(backdrop.querySelector('#fd_decision_card').getAttribute('data-fd-focused'), 'decision');
    assert.equal(backdrop.querySelector('#fd_writer_card').getAttribute('data-fd-focused'), null, '编剧卡不得被误高亮');

    ui.workbench.open('arc');
    assert.equal(backdrop.querySelector('#fd_writer_card').getAttribute('data-fd-focused'), 'writer');
    assert.equal(backdrop.querySelector('#fd_decision_card').getAttribute('data-fd-focused'), null, '决策卡不得被误高亮');
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

test('P5-8 重渲染保留滚动位置：同 Tab 保留，切 Tab / 切中心归零', async () => {
  const ui = await bootUiHarness({ withArc: true });
  try {
    const panel = openMicroPanel(ui);
    dispatchClick(panel.querySelector('[data-fd-tab="arc"]'));
    panel.querySelector('.fd-l1-body').scrollTop = 120;
    ui.microPanel.render();
    assert.equal(panel.querySelector('.fd-l1-body').scrollTop, 120, '同一 Tab 重渲染必须保留滚动位置');
    dispatchClick(panel.querySelector('[data-fd-tab="dice"]'));
    assert.equal(panel.querySelector('.fd-l1-body').scrollTop, 0, '切换 Tab 必须归零');

    ui.workbench.open('rules');
    const backdrop = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    backdrop.querySelector('.fd-modal-pane').scrollTop = 88;
    ui.workbench.render();
    assert.equal(backdrop.querySelector('.fd-modal-pane').scrollTop, 88, '同一中心 + 子页重渲染必须保留滚动位置');
    dispatchClick(backdrop.querySelector('[data-fd-tab="models"]'));
    assert.equal(backdrop.querySelector('.fd-modal-pane').scrollTop, 0, '切换中心必须归零');
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

test('P5-9 L1 故事链收束态：isFadingOut / completed 显示「收束中」而非「运行中」', async () => {
  const ui = await bootUiHarness({ withArc: true });
  try {
    const panel = openMicroPanel(ui);
    dispatchClick(panel.querySelector('[data-fd-tab="arc"]'));
    assert.match(panel.querySelector('.fd-arc-card-head').textContent, /运行中/);
    ui.cs.activeArc.isFadingOut = true;
    ui.microPanel.render();
    assert.match(panel.querySelector('.fd-arc-card-head').textContent, /收束中/);
    assert.equal(panel.querySelector('.fd-arc-card-head').textContent.includes('运行中'), false);
    ui.cs.activeArc.isFadingOut = false;
    ui.cs.activeArc.completed = true;
    ui.microPanel.render();
    assert.match(panel.querySelector('.fd-arc-card-head').textContent, /收束中/);
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});
