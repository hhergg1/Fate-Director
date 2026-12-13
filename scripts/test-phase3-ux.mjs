import test from 'node:test';
import assert from 'node:assert/strict';

import { getGlobalSettings, getChatState } from '../src/storage.js';
import { loadBaseData, getMergedRuntimeData } from '../src/dataLoader.js';
import { probeContext } from '../src/contextProbe.js';
import {
  ARC_BG_STATUS,
  beginArcTask,
  getInFlightArcTaskCount,
  judgePacingAsync,
  rollNextActWithAI,
  cancelActiveArc,
} from '../src/storyArcEngine.js';
import { gateDecisionPool, planSingleTurnSmart } from '../src/singleTurnEngine.js';
import { createDefaultGlobalSettings, migrateGlobalSettings, SCHEMA_VERSION } from '../src/core/schema.js';
import { escapeHtml } from '../src/ui/dom.js';
import { ZH_CN, t, hasKey } from '../src/core/i18n.js';
import { executeFdCommand } from '../src/st/slashCommands.js';
import { detectExternalEndpointChanges, buildDiagnosticsReport } from '../src/ui/workbenchModal.js';
import { createStatusBadge } from '../src/ui/statusBadge.js';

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

// ===================== 顶栏胶囊 / 完整模式 DOM 行为 =====================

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
    this.clientHeight = 800;
    this.clientWidth = 1200;
  }

  set className(value) { this.classList.set = new Set(String(value || '').split(/\s+/).filter(Boolean)); }
  get className() { return [...this.classList.set].join(' '); }

  set id(value) { this.setAttribute('id', value); }
  get id() { return this.getAttribute('id') || ''; }

  get parentElement() { return this.parentNode; }

  get nextElementSibling() {
    if (!this.parentNode) return null;
    const siblings = this.parentNode.children;
    const index = siblings.indexOf(this);
    return index >= 0 ? siblings[index + 1] || null : null;
  }

  setAttribute(name, value) { this.attrs.set(String(name), String(value)); }
  getAttribute(name) { return this.attrs.has(String(name)) ? this.attrs.get(String(name)) : null; }
  removeAttribute(name) { this.attrs.delete(String(name)); }

  appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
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

  set innerHTML(value) { this._html = String(value ?? ''); this.children = []; this._text = ''; }
  get innerHTML() { return this._html || ''; }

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
  if (!sel) return false;
  const tag = sel.match(/^([a-zA-Z][\w-]*)/);
  if (tag && el.tagName.toLowerCase() !== tag[1].toLowerCase()) return false;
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
  doc.listeners = new Map();
  fakeDocument = doc;

  const previousDocument = globalThis.document;
  const previousWindow = globalThis.window;
  globalThis.document = doc;
  globalThis.window = { innerHeight: 800, innerWidth: 1200 };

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

function dispatchClick(target) {
  const event = {
    type: 'click',
    target,
    currentTarget: target,
    prevented: 0,
    stopped: 0,
    _stopped: false,
    preventDefault() { this.prevented += 1; },
    stopPropagation() { this.stopped += 1; this._stopped = true; },
  };
  let node = target;
  while (node) {
    for (const fn of node.listeners?.get('click') || []) fn(event);
    if (event._stopped) break;
    node = node.parentNode;
  }
  return event;
}

function makeTopbarArgs(overrides = {}) {
  return {
    globalSettings: {
      theme: 'native',
      topbarStyle: 'capsule',
      enabled: true,
      dice: { visibilityMode: 'visible' },
      decision: {},
      ...(overrides.globalSettings || {}),
    },
    chatState: {
      blocks: {},
      snoozeTurns: 0,
      dailyEnabled: true,
      stagedRoll: { roll: 72, tierShort: '大吉', tierLabel: '大吉', mode: 'normal', visibility: 'visible' },
      ...(overrides.chatState || {}),
    },
    runtimeData: {},
    lastReport: null,
    armedRoll: null,
    liveInlineRoll: null,
    ...overrides,
  };
}

function createTopbarBadge() {
  const toggles = [];
  const badge = createStatusBadge({
    onTogglePanel: (anchor) => toggles.push(anchor),
    onToggleDiceAuto: () => {},
    onRerollDice: () => {},
    onToggleDaily: () => {},
    onRerollDaily: () => {},
    onToggleArc: () => {},
    onRerollArc: () => {},
    onOpenArcReview: () => {},
    onOpenArcPanel: () => {},
    onSetDiceVisibility: () => {},
    onStageDice: () => {},
    onToggleSkip: () => {},
    onOpenWorkbench: () => {},
    onSetArcDailyMode: () => {},
  });
  return { badge, toggles };
}

test('P3-9 statusBadge 胶囊模式：三段均有可见文本、不含 ⌄，点击触发回调且不被同帧外部点击关闭', async () => {
  const dom = installFakeDom();
  try {
    dom.document.body.appendChild(createMesElement(0));
    const { badge, toggles } = createTopbarBadge();
    badge.update(makeTopbarArgs());

    const controls = dom.document.querySelectorAll('.fd-mes-controls')[0];
    assert.ok(controls, '胶囊应挂载到 .ch_name');
    assert.equal(controls.classList.contains('fd-mes-controls-capsule'), true);
    const buttons = controls.children;
    assert.equal(buttons.length, 3, '胶囊应为三段式');
    for (const btn of buttons) {
      assert.ok(btn.textContent.trim().length > 0, `每段都必须有可见文本，实际：${JSON.stringify(btn.textContent)}`);
    }
    assert.equal(controls.textContent.includes('\u2304'), false, '不得再出现沉底的 ⌄ (U+2304)');

    // 右段：直达微面板，且必须阻断冒泡。
    const panelClick = dispatchClick(buttons[2]);
    assert.equal(toggles.length, 1);
    assert.equal(toggles[0], buttons[2], '必须把真实锚点传给微面板');
    assert.ok(panelClick.stopped >= 1, '右段必须调用 stopPropagation');

    // 左段：打开骰子 Popover，且同一事件周期内不会被外部点击监听器关掉。
    const diceClick = dispatchClick(buttons[0]);
    assert.ok(diceClick.stopped >= 1);
    const popover = dom.document.body.children.find((c) => c.classList.contains('fd-l2-popover'));
    assert.ok(popover, '骰子 Popover 应挂到 body');
    assert.equal(popover.style.display, 'flex');
    await tick(5); // 等待延迟挂载的外部点击监听器
    dispatchClick(buttons[0]);
    assert.equal(popover.style.display, 'flex', '触发锚点上的再次点击不得关闭弹层');

    // 中段：导演 Popover。
    const dirClick = dispatchClick(buttons[1]);
    assert.ok(dirClick.stopped >= 1);
    assert.equal(popover.style.display, 'flex');
    assert.match(popover.innerHTML, /导演|日常/);

    // 真正的空白区域点击才关闭。
    const outside = new FakeElement('div');
    dom.document.body.appendChild(outside);
    dispatchClick(outside);
    assert.equal(popover.style.display, 'none', '点击空白区域应关闭弹层');
  } finally {
    dom.restore();
  }
});

test('P3-10 statusBadge 完整模式：切回 full 后原有按钮组仍可挂载并响应点击', () => {
  const dom = installFakeDom();
  try {
    dom.document.body.appendChild(createMesElement(0));
    const { badge, toggles } = createTopbarBadge();
    badge.update(makeTopbarArgs());
    badge.update(makeTopbarArgs({ globalSettings: { topbarStyle: 'full' } }));

    const controls = dom.document.querySelectorAll('.fd-mes-controls')[0];
    assert.ok(controls);
    assert.equal(controls.classList.contains('fd-mes-controls-capsule'), false, 'full 模式不得是胶囊容器');
    assert.equal(controls.querySelectorAll('.fd-mes-group').length, 3, '三引擎按钮组必须齐全');

    const palette = controls.children.find((c) => c.classList.contains('fd-mes-palette'));
    assert.ok(palette, '应存在微面板调色板按钮');
    dispatchClick(palette);
    assert.equal(toggles.length, 1);
    assert.equal(toggles[0], palette);

    // 切回胶囊模式也必须正常重建。
    badge.update(makeTopbarArgs());
    const capsule = dom.document.querySelectorAll('.fd-mes-controls')[0];
    assert.equal(capsule.classList.contains('fd-mes-controls-capsule'), true);
    assert.equal(capsule.children.length, 3);
  } finally {
    dom.restore();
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
  assert.equal(def.topbarStyle, 'capsule');

  const v2 = {
    version: 2,
    decision: { enabled: true, baseUrl: 'https://decision.test/v1', silenceBias: -9 },
    topbarStyle: 'nonsense',
  };
  const migrated = migrateGlobalSettings(v2);
  assert.equal(migrated.version, SCHEMA_VERSION);
  assert.equal(migrated.decision.silenceBias, -0.3, '越界负值必须钳制到 -0.30');
  assert.equal(migrated.topbarStyle, 'capsule', '非法枚举必须回退默认值');

  const positive = migrateGlobalSettings({ version: 2, decision: { silenceBias: 0.9 } });
  assert.equal(positive.decision.silenceBias, 0.3, '越界正值必须钳制到 +0.30');

  const again = migrateGlobalSettings(migrated);
  assert.deepEqual(again, migrated, '迁移必须幂等');
  const third = migrateGlobalSettings(again);
  assert.deepEqual(third, again, '迁移必须幂等（第三次）');
});
