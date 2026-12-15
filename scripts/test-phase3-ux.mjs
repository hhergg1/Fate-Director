import test from 'node:test';
import assert from 'node:assert/strict';

import { getGlobalSettings, getChatState } from '../src/storage.js';
import { loadBaseData, getMergedRuntimeData } from '../src/dataLoader.js';
import { probeContext } from '../src/contextProbe.js';
import {
  ARC_BG_STATUS,
  advanceArcNode,
  beginArcTask,
  getInFlightArcTaskCount,
  judgePacingAsync,
  rollNextActWithAI,
  cancelActiveArc,
  applyActSpine,
  rollbackArcToCursor,
} from '../src/storyArcEngine.js';
import { buildJudgePrompt } from '../src/engines/arc/arcPrompts.js';
import { gateDecisionPool, planSingleTurnSmart } from '../src/singleTurnEngine.js';
import { createDefaultGlobalSettings, migrateGlobalSettings, SCHEMA_VERSION } from '../src/core/schema.js';
import { escapeHtml, findLatestChatMessage } from '../src/ui/dom.js';
import { ZH_CN, t, hasKey } from '../src/core/i18n.js';
import { executeFdCommand } from '../src/st/slashCommands.js';
import { createSettingsDrawer, deriveRunMode } from '../src/st/drawerSettings.js';
import { requestLlmBypass, TransportError } from '../src/core/transport.js';
import { detectExternalEndpointChanges, buildDiagnosticsReport, resolveWorkbenchTarget } from '../src/ui/workbenchModal.js';
import { createStatusBadge } from '../src/ui/statusBadge.js';
import { createFloatingDock } from '../src/ui/floatingDock.js';
import { createWandMenuEntry } from '../src/ui/wandMenuEntry.js';
import { computePanelGeometry, createMicroPanel, renderDecisionXray } from '../src/ui/microPanel.js';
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
    this.style = {
      setProperty(name, value) { this[String(name)] = String(value); },
      removeProperty(name) { delete this[String(name)]; },
      getPropertyValue(name) { return this[String(name)] ?? ''; },
    };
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
    // 让 microPanel 走真实浏览器同款 PointerEvent 分支（回归「首击被吞」必须覆盖它）。
    PointerEvent: function PointerEvent() {},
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

function dispatchPointer(target, type, { clientX = 0, clientY = 0, pointerId = 1, button = 0 } = {}) {
  const event = {
    type,
    target,
    currentTarget: target,
    pointerId,
    button,
    clientX,
    clientY,
    prevented: 0,
    stopped: 0,
    preventDefault() { this.prevented += 1; },
    stopPropagation() { this.stopped += 1; },
  };
  for (const fn of target.listeners?.get(type) || []) fn(event);
  return event;
}

function dispatchInput(target, value) {
  if (target) target.value = value;
  const event = { type: 'input', target, preventDefault() {}, stopPropagation() {} };
  let node = target;
  while (node) {
    for (const fn of node.listeners?.get('input') || []) fn(event);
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

function createMesElement(mesId, { isUser = false, isSystem = false, hidden = false } = {}) {
  const mes = new FakeElement('div');
  mes.className = 'mes';
  mes.setAttribute('mesid', String(mesId));
  mes.setAttribute('is_user', isUser ? 'true' : 'false');
  if (isSystem) mes.setAttribute('is_system', 'true');
  if (hidden) mes.setAttribute('style', 'display:none;');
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
  const extensionsMenu = new FakeElement('div');
  extensionsMenu.id = 'extensionsMenu';
  extensionsMenu.className = 'options-content';
  dom.body.appendChild(extensionsMenu);
  for (let i = 0; i < initialMessages; i += 1) chatEl.appendChild(createMesElement(i));
  dom.chatEl = chatEl;
  dom.template = template;
  dom.extensionsMenu = extensionsMenu;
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
    onSetDisplayMode: (mode) => setDisplayMode(mode),
    onOverlayVisibilityChanged: () => floatingDock?.syncVisibility(),
  });
  const statusBadge = createStatusBadge({
    onTogglePanel: (anchor) => microPanel.toggle(anchor),
    onOpenPanelTab: (anchor, tab) => microPanel.open(anchor, tab),
    onToggleDiceAuto: async () => { await lifecycle.toggleDiceAutoEveryTurn(); },
    onTogglePlayerDice: async () => lifecycle.togglePlayerDiceEnabled(),
    onToggleEventDice: async () => lifecycle.toggleEventDiceEnabled(),
    onRerollEventDice: async () => lifecycle.rerollTopbarEventDice(),
    onClearEventDice: () => lifecycle.clearArmedEventRoll(),
    onRerollDice: async () => { const res = await lifecycle.rerollTopbarDice(); refresh(); return res; },
    onToggleDaily: async () => { await lifecycle.toggleDailyEnabled(); refresh(); },
    onToggleArc: async () => { await lifecycle.toggleArcPaused(); refresh(); },
    onManualDailyRoll: async () => {
      const res = await lifecycle.armNextDailyCue({ excludeCardId: lifecycle.getArmedDailyCue()?.cardId || null });
      refresh();
      return res;
    },
    onCancelArmedDaily: () => { lifecycle.cancelArmedDaily(); refresh(); },
    onOpenArcPanel: (anchor) => microPanel.openLauncher(anchor),
    onClearDice: () => { lifecycle.cancelArmedRoll(); refresh(); },
    onSetArcDailyMode: (mode) => { lifecycle.setArcDailyMode(mode); },
    onSetDisplayMode: (mode) => setDisplayMode(mode),
  });

  const floatingDock = createFloatingDock({
    kernel: statusBadge.kernel,
    host,
    getGlobalSettings: () => getGlobalSettings(host),
    getChatState: () => getChatState(host),
    onSetDisplayMode: (mode) => setDisplayMode(mode),
    closePanel: () => microPanel.close(),
    isOverlayOpen: () => microPanel.isOpen() || Boolean(dom.document.querySelector('.fd-modal-backdrop')),
  });
  const wandMenuEntry = createWandMenuEntry({
    getGlobalSettings: () => getGlobalSettings(host),
    getChatState: () => getChatState(host),
    getArmedState: () => ({
      armedDailyCue: lifecycle.getArmedDailyCue(),
      armedRoll: lifecycle.getArmedRoll(),
      armedEventRoll: lifecycle.getArmedEventRoll(),
    }),
    onOpenPanel: () => microPanel.open(null, 'vibe'),
  });
  wandMenuEntry.ensureMounted();

  const refresh = () => {
    const args = {
      globalSettings: getGlobalSettings(host),
      chatState: getChatState(host),
      armedRoll: lifecycle.getArmedRoll(),
    armedEventRoll: lifecycle.getArmedEventRoll(),
    armedDailyCue: lifecycle.getArmedDailyCue(),
    liveInlineRoll: null,
      runtimeData,
      lastReport: lifecycle.getLastTurnReport(),
      inFlight: lifecycle.getInFlightTurn(),
    };
    statusBadge.update(args);
    floatingDock.update(args);
    wandMenuEntry.update();
  };

  function setDisplayMode(mode) {
    const settings = getGlobalSettings(host);
    settings.uiDisplayMode = ['floor', 'floating', 'wand_only'].includes(mode) ? mode : 'floor';
    if (settings.uiDisplayMode === 'wand_only') settings.showWandEntry = true;
    microPanel.close();
    refresh();
    floatingDock.syncDisplayMode({ closeMicroPanel: false });
    statusBadge.syncDisplayMode();
    wandMenuEntry.ensureMounted();
    return settings.uiDisplayMode;
  }
  statusBadge.ensureMounted();
  refresh();
  // 等待 microPanel / messageBadge 的「外部点击监听」延迟挂载完成，避免跨测试的异步残留。
  await tick(5);

  return { dom, host, gs, cs, lifecycle, workbench, arcReview, microPanel, statusBadge, floatingDock, wandMenuEntry, refresh, setDisplayMode };
}

test('E2E-1 顶栏挂载：三引擎胶囊各自就近承载重抽 / 取消，无孤立全局按钮', async () => {
  const ui = await bootUiHarness();
  try {
    const controls = ui.dom.document.querySelectorAll('.fd-mes-controls')[0];
    assert.ok(controls, '顶栏应挂载到最新消息 .ch_name');
    const groups = controls.querySelectorAll('.fd-mes-group');
    assert.equal(groups.length, 3, '只保留骰子 / 日常 / 故事链三个胶囊');
    assert.equal(controls.querySelector('.fd-mes-manual'), null, '绝不允许残留孤立的全局手抽组');
    const [dice, daily, arc] = groups;
    for (const group of groups) {
      assert.ok(group.querySelectorAll('.fd-mes-seg').length >= 2, '每组应含开关 / 查看');
    }
    assert.ok(dice.querySelector('.fd-mes-roll'), '骰子胶囊必须内置重抽按钮');
    assert.ok(daily.querySelector('.fd-mes-roll'), '日常胶囊必须内置重抽按钮');
    assert.equal(arc.querySelector('.fd-mes-roll'), null, '故事链胶囊绝不放置重抽按钮');
    assert.equal(controls.querySelectorAll('.fd-mes-roll').length, 2, '全顶栏只允许两个就近重抽按钮');
    assert.equal(controls.querySelectorAll('.fd-mes-cancel').length, 2, '两个引擎胶囊各自拥有取消位');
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

test('E2E-3 顶栏胶囊文字段只负责打开 / 切换对应微面板 Tab，且零弹层残留', async () => {
  const ui = await bootUiHarness();
  try {
    const controls = ui.dom.document.querySelectorAll('.fd-mes-controls')[0];
    const groups = controls.querySelectorAll('.fd-mes-group');
    const diceView = groups[0].querySelectorAll('.fd-mes-seg')[1];
    const dailyView = groups[1].querySelectorAll('.fd-mes-seg')[1];

    clearDiagnostics();
    dispatchClick(diceView);
    const panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
    assert.ok(panel, '点骰子胶囊文字必须打开微面板');
    assert.equal(panel.style.display, 'flex');
    assert.equal(ui.microPanel.getActiveTab(), 'dice', '点骰子文字必须切到命运骰 Tab');
    assert.equal(ui.dom.document.body.children.some((c) => c.classList.contains('fd-l2-popover')), false, '不再弹 Popover');

    dispatchClick(dailyView);
    assert.equal(ui.microPanel.getActiveTab(), 'vibe', '点日常文字必须切到氛围 Tab');
    assert.equal(problemDiagnostics().length, 0, '胶囊文字跳转不得产生错误诊断：' + JSON.stringify(problemDiagnostics()));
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

test('E2E-5 剧本大纲：微面板 📜 真实打开，activeArc 渲染，Escape 正确关闭', async () => {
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
    assert.ok(backdrop.innerHTML.includes('剧本大纲') || backdrop.innerHTML.includes('导演'), '剧本大纲应有真实内容');
    dispatchKeydown('Escape');
    assert.equal(ui.dom.document.querySelectorAll('.fd-modal-backdrop').length, 0, 'Escape 必须关闭剧本大纲');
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
    assert.equal(ui.gs.dice.playerDiceEnabled, false, '🎲 开关必须真实切换玩家行动骰');
    dispatchClick(diceSegs[0]);
    await tick(10);
    assert.equal(ui.gs.dice.playerDiceEnabled, true);
    const eventSwitch = groups[0].querySelector('.fd-mes-event-switch');
    assert.ok(eventSwitch, '骰子胶囊必须有事件骰独立开关');
    dispatchClick(eventSwitch);
    await tick(10);
    assert.equal(ui.gs.dice.eventDiceEnabled, true, '🌍 开关必须真实切换客观事件骰');
    dispatchClick(eventSwitch);
    await tick(10);
    assert.equal(ui.gs.dice.eventDiceEnabled, false);

    // 日常胶囊内置重抽：只挂起日常卡，绝不改故事链；挂起后取消位才出现。
    assert.equal(dailySegs[3].style.display, 'none', '未挂起时取消按钮必须隐藏');
    dispatchClick(groups[1].querySelector('.fd-mes-roll'));
    await tick(20);
    assert.ok(ui.lifecycle.getArmedDailyCue()?.cardId, '日常胶囊重抽必须挂起一张日常卡');
    assert.equal(ui.cs.activeArc, null, '日常重抽不得改动故事链');
    assert.notEqual(dailySegs[3].style.display, 'none', '挂起后必须出现取消按钮');
    dispatchClick(dailySegs[3]);
    await tick(10);
    assert.equal(ui.lifecycle.getArmedDailyCue(), null, '日常胶囊 ✕ 必须真正取消挂起');

    // 骰子胶囊内置重抽：必换新点数，✕ 立即清空。
    const diceRollBtn = groups[0].querySelector('.fd-mes-roll');
    const diceCancelBtn = groups[0].querySelector('.fd-mes-cancel');
    dispatchClick(diceRollBtn);
    await tick(20);
    const firstRoll = ui.lifecycle.getArmedRoll()?.roll;
    assert.ok(firstRoll != null, '骰子胶囊重抽必须挂起骰点');
    dispatchClick(diceRollBtn);
    await tick(20);
    assert.notEqual(ui.lifecycle.getArmedRoll()?.roll, firstRoll, '连续重抽必须换新点数');
    dispatchClick(diceCancelBtn);
    await tick(10);
    assert.equal(ui.lifecycle.getArmedRoll(), null, '骰子胶囊 ✕ 必须真正取消挂起');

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



test('E2E-8 日常 & 骰子对称闭环：随时 Roll / 随时见全文 / 随时取消，状态栏不重复', async () => {
  const ui = await bootUiHarness();
  try {
    clearDiagnostics();
    const controls = ui.dom.document.querySelectorAll('.fd-mes-controls')[0];
    const groups = controls.querySelectorAll('.fd-mes-group');
    const dailySegs = groups[1].querySelectorAll('.fd-mes-seg');
    const diceSegs = groups[0].querySelectorAll('.fd-mes-seg');
    const diceRollBtn = groups[0].querySelector('.fd-mes-roll');
    const diceCancelBtn = groups[0].querySelector('.fd-mes-cancel');

    ui.microPanel.open(controls, 'arc');
    let panel = () => ui.dom.document.querySelectorAll('.fd-l1-panel')[0];

    // ---- 日常：Roll → 顶栏可见 → 跨 Tab 完整正文 → 取消 ----
    dispatchClick(dailySegs[2]);
    await tick(25);
    const daily = ui.lifecycle.getArmedDailyCue();
    assert.ok(daily?.cardId, '顶栏日常 🔄 必须挂起具体卡');
    assert.ok(daily.cue.length > 0, '挂起卡必须带完整 Cue');
    assert.match(dailySegs[1].textContent, /下轮·/, '顶栏必须显示下轮卡名');
    assert.notEqual(dailySegs[3].style.display, 'none', '挂起后必须出现 ✕');

    // 模拟旧持久化待命卡同时存在：状态栏只允许保留一颗「下轮已挂起」。
    ui.cs.stagedCue = { id: 'legacy_staged', title: '旧待命卡', cardId: 'legacy' };
    ui.refresh();
    ui.microPanel.render();
    const previewText = () => panel().querySelector('.fd-next-preview')?.textContent || '';
    assert.ok(previewText().includes('下轮已挂起'), '状态栏必须显示已挂起日常');
    assert.equal(previewText().includes('待命：下轮卡'), false, '已挂起具体卡时绝不能再并列「待命：下轮卡」');
    assert.equal(previewText().includes('待命：下轮必触发'), false, '不得出现多余 force 胶囊');

    const zone = () => panel().querySelector('#fd_armed_zone');
    assert.ok(zone(), '跨 Tab 置顶挂起区必须出现');
    assert.ok(zone().textContent.includes(daily.cue), '必须完整展示日常 Cue 正文');
    assert.equal(ui.microPanel.getActiveTab(), 'arc', '哪怕停留在故事链 Tab 也必须可见');

    dispatchClick(panel().querySelector('#fd_preview_daily_cancel'));
    await tick(10);
    assert.equal(ui.lifecycle.getArmedDailyCue(), null, '预览卡 ✕ 必须清空挂起日常');
    assert.equal(ui.lifecycle.getForceNextTrigger(), false, '取消必须同时撤掉 forceNextTrigger');
    assert.equal(zone(), null, '取消后挂起区必须同帧消失');

    ui.refresh();
    assert.equal(dailySegs[3].style.display, 'none', '取消后顶栏 ✕ 必须隐藏');

    // ---- 骰子：Roll → 顶栏可见 → 跨 Tab 完整 Cue → 取消 ----
    dispatchClick(diceRollBtn);
    await tick(25);
    const roll = ui.lifecycle.getArmedRoll();
    assert.ok(roll?.roll != null, '顶栏骰子 🔄 必须挂起点数');
    ui.microPanel.render();
    assert.ok(zone()?.textContent.includes('下轮玩家行动骰'), '必须展示骰点挂起卡');
    assert.notEqual(diceCancelBtn.style.display, 'none');
    dispatchClick(panel().querySelector('#fd_preview_dice_cancel'));
    await tick(10);
    assert.equal(ui.lifecycle.getArmedRoll(), null, '预览卡 ✕ 必须清空挂起骰点');
    assert.equal(zone(), null);

    // ---- 双挂起共存：互不覆盖，各自独立取消 ----
    dispatchClick(dailySegs[2]);
    await tick(25);
    dispatchClick(diceRollBtn);
    await tick(25);
    ui.microPanel.render();
    assert.ok(ui.lifecycle.getArmedDailyCue()?.cardId && ui.lifecycle.getArmedRoll()?.roll != null, '必须允许双挂起');
    assert.equal(zone().querySelectorAll('.fd-armed-preview').length, 2, '两张挂起卡必须并列展示');
    dispatchClick(panel().querySelector('#fd_preview_daily_cancel'));
    await tick(10);
    assert.equal(ui.lifecycle.getArmedDailyCue(), null);
    assert.ok(ui.lifecycle.getArmedRoll()?.roll != null, '取消日常绝不得误伤骰点');
    dispatchClick(panel().querySelector('#fd_preview_dice_cancel'));
    await tick(10);

    assert.equal(problemDiagnostics().length, 0, `对称闭环不得产生错误诊断：${JSON.stringify(problemDiagnostics())}`);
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

test('P4-1 L1 三段骨架：当前状态条 + 3 标签 + 本轮结果条，默认停在氛围 Tab', async () => {
  const ui = await bootUiHarness();
  try {
    clearDiagnostics();
    const panel = openMicroPanel(ui);
    assert.ok(panel, '微面板必须真实挂载');
    assert.ok(panel.querySelector('.fd-l1-top'), '必须有顶部固定区');
    assert.equal(panel.querySelector('.fd-next-preview'), null, '无瞬态标签时当前状态条必须整行隐藏');
    ui.cs.skipNextTurn = true;
    ui.microPanel.render();
    assert.ok(panel.querySelector('.fd-next-preview'), '有瞬态标签时当前状态条必须出现');
    ui.cs.skipNextTurn = false;
    ui.microPanel.render();
    const tabs = [...panel.querySelectorAll('[data-fd-tab]')];
    assert.equal(tabs.length, 3, '必须恰好 3 个标签');
    assert.deepEqual(tabs.map((x) => x.getAttribute('data-fd-tab')), ['vibe', 'arc', 'dice']);
    assert.ok(tabs[0].classList.contains('fd-active'), '默认应停在氛围 Tab');
    assert.ok(panel.querySelector('[data-fd-pane="vibe"]'), '氛围面板必须渲染');
    assert.ok(panel.querySelector('.fd-l1-body'), '必须有中部独立滚动区');
    assert.ok(panel.querySelector('.fd-l1-bottom'), '必须有底部固定区');
    assert.ok(panel.querySelector('#fd_toggle_report_detail'), '必须有本轮结果条');
    assert.equal(problemDiagnostics().length, 0, `不得有错误诊断：${JSON.stringify(problemDiagnostics())}`);
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

test('P4-2 状态芯片精准切 Tab，且三段骨架外框不随 Tab 重建', async () => {
  const ui = await bootUiHarness();
  try {
    clearDiagnostics();
    const panel = openMicroPanel(ui);

    // 常态复读已移除：默认不渲染「日常开 / 骰子自动 / 第 N 幕 x/y 节」静态芯片。
    assert.equal(panel.querySelectorAll('[data-fd-goto="vibe"]').length, 0, '日常开启是常态，不占胶囊位');
    assert.equal(panel.querySelectorAll('[data-fd-goto="dice"]').length, 0, '不得再复读骰子常态');
    assert.equal(panel.querySelectorAll('[data-fd-goto="arc"]').length, 0, '不得再复读故事链进度');

    // 真正需要留意的瞬态干预仍保留可点击芯片：总开关关闭时一键回到氛围页。
    ui.gs.enabled = false;
    ui.microPanel.render();
    assert.ok(panel.querySelector('[data-fd-goto="vibe"]'), '总开关关闭时必须出现提示芯片');
    dispatchClick(panel.querySelector('[data-fd-tab="arc"]'));
    dispatchClick(panel.querySelector('[data-fd-goto="vibe"]'));
    assert.ok(panel.querySelector('[data-fd-tab="vibe"]').classList.contains('fd-active'), '点提示芯片必须切回氛围');
    ui.gs.enabled = true;
    ui.microPanel.render();

    // 三 Tab 仍可直接切换。
    dispatchClick(panel.querySelector('[data-fd-tab="dice"]'));
    assert.ok(panel.querySelector('[data-fd-tab="dice"]').classList.contains('fd-active'), '必须能切到命运骰');
    assert.ok(panel.querySelector('[data-fd-dice-hero]'), '必须有大号待命点数卡');
    dispatchClick(panel.querySelector('[data-fd-tab="arc"]'));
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
    assert.ok(xray.includes('静默参考线'));

    // XSS 回归：候选标题 / id / 模块名都来自自定义卡包或模型输出，必须全部转义。
    const evil = renderDecisionXray({
      source: 'decision',
      topCandidates: [{
        id: '<img src=x onerror=alert(1)>',
        title: '<img src=x onerror=alert(1)>',
        moduleName: '<script>alert(2)</script>',
        score: 0.9,
      }],
      threshold: 0.1,
      noiseScore: 0,
    });
    assert.equal(evil.includes('<img'), false, '绝不能把候选标题当 HTML 注入');
    assert.equal(evil.includes('<script'), false, '绝不能把模块名当 HTML 注入');
    assert.ok(evil.includes('&lt;img'), '必须保留转义后的可读文本');
    assert.ok(evil.includes('&lt;script&gt;'), '模块名也必须转义');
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

    // 自由节数：+ 添加一节 / × 删除未演节，边界与总节数同步。
    dispatchClick(backdrop.querySelector('#fd_add_beat'));
    await tick(10);
    assert.equal(ui.cs.activeArc.nodes.length, 4, '添加一节必须落盘');
    assert.equal(ui.cs.activeArc.totalStages, 4, '总节数必须同步更新');
    const delBtn = backdrop.querySelector('[data-fd-delete-node="3"]');
    assert.ok(delBtn, '未演节必须提供删除按钮');
    dispatchClick(delBtn);
    await tick(10);
    assert.equal(ui.cs.activeArc.nodes.length, 3, '删除一节必须落盘');
    assert.equal(ui.cs.activeArc.nodes[2].index, 3, '删除后索引必须重排');

    // 有未保存修改时 Esc 先拦截确认；确认放弃后才真正关闭。
    dispatchKeydown('Escape');
    assert.equal(ui.dom.document.querySelectorAll('.fd-modal-backdrop').length, 1, '有脏修改时 Esc 不得直接关闭');
    assert.ok(backdrop.querySelector('#fd_discard_confirm'), '必须展开防误丢确认');
    dispatchClick(backdrop.querySelector('#fd_discard_yes'));
    assert.equal(ui.dom.document.querySelectorAll('.fd-modal-backdrop').length, 0, '放弃修改后必须关闭审稿室');
    assert.equal(problemDiagnostics().length, 0, `审稿室操作不得产生错误诊断：${JSON.stringify(problemDiagnostics())}`);
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

test('P4-10 起链卡片：单行 4 档节奏实时联动摘要，所选节数严格生效且 🎬 只出现一次', async () => {
  const ui = await bootUiHarness();
  try {
    clearDiagnostics();
    const anchor = ui.statusBadge.getAnchorElement();
    for (const { tier, beats } of [
      { tier: 'short', beats: 3 },
      { tier: 'medium', beats: 4 },
      { tier: 'long', beats: 6 },
      { tier: 'custom', beats: 10 },
    ]) {
      if (ui.cs.activeArc) cancelActiveArc(ui.cs);
      ui.cs.activeArc = null;
      ui.arcReview.close();
      ui.microPanel.open(anchor, 'arc');
      let panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
      const startBtn = panel.querySelector('#fd_arc_start');
      assert.ok(startBtn, '起链按钮必须存在');
      assert.equal((startBtn.textContent.match(/🎬/g) || []).length, 1, '开始执导只允许一个 🎬');

      dispatchClick(panel.querySelector(`[data-fd-launch-pacing="${tier}"]`));
      panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
      if (tier === 'custom') {
        dispatchInput(panel.querySelector('#fd_arc_custom_beat'), '10');
        panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
      }
      const summary = panel.querySelector('#fd_arc_pacing_summary')?.textContent || '';
      assert.ok(summary.includes(`共 ${beats} 节`), `摘要必须实时显示 ${beats} 节：${summary}`);

      dispatchClick(panel.querySelector('#fd_arc_start'));
      assert.equal(await waitFor(() => Boolean(ui.cs.activeArc), 4000), true, `起链 ${beats} 节必须完成`);
      assert.equal(ui.cs.activeArc.nodes.length, beats, `所选 ${beats} 节必须严格生效`);
    }
    assert.equal(problemDiagnostics().length, 0, `起链不得产生错误诊断：${JSON.stringify(problemDiagnostics())}`);
  } finally {
    if (ui.cs.activeArc) cancelActiveArc(ui.cs);
    await tick(5);
    ui.dom.restore();
  }
});

test('P4-11 审稿室：添加节点 → 生成非空节点 → 保存校准 → 决策裁判窗口正确读到新节点', async () => {
  const ui = await bootUiHarness({ withArc: true });
  try {
    clearDiagnostics();
    ui.arcReview.open();
    const find = (sel) => ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0]?.querySelector(sel);
    const before = ui.cs.activeArc.nodes.length;

    dispatchClick(find('#fd_add_beat'));
    assert.equal(await waitFor(() => ui.cs.activeArc.nodes.length === before + 1, 2000), true, '添加节点必须真实落盘');
    assert.ok(find('#fd_node_hint_generate'), '新增节点后必须立即提供生成入口');

    dispatchInput(find('#fd_node_hint_input'), '让雨夜车票成为关键道具');
    dispatchClick(find('#fd_node_hint_generate'));
    assert.equal(await waitFor(() => !find('#fd_node_hint_generate') && ui.cs.activeArc.nodes[before]?.situationGoal, 3000), true, '生成必须完成');

    const newNode = ui.cs.activeArc.nodes[before];
    assert.ok(newNode.stage && newNode.title, '新节点必须有阶段名与标题');
    assert.ok(newNode.situationGoal && newNode.goal, '新节点必须有完整目标');
    assert.ok(newNode.eventVectors.length > 0, '新节点必须有事件向量');
    assert.ok(newNode.id && newNode.budgetTurns >= 1 && newNode.turnsSpent === 0, '字段必须完整');

    dispatchClick(find('#fd_review_normalize'));
    await tick(20);
    assert.equal(ui.cs.activeArc.totalTurns, ui.cs.activeArc.plannedTurns, '校准必须同步 totalTurns');
    assert.equal(ui.cs.activeArc.totalStages, ui.cs.activeArc.nodes.length);

    // 模拟推进到审稿室新增的节点，并让裁判读到它。
    ui.cs.activeArc.currentNodeIndex = before - 1;
    ui.cs.activeArc.nodes[before - 1].status = 'ready';
    await advanceArcNode(ui.cs.activeArc, {
      chatState: ui.cs,
      globalSettings: ui.gs,
      runtimeData: getMergedRuntimeData(await loadBaseData(), ui.gs),
      host: ui.host,
      probe: probeContext(ui.host),
    });
    assert.equal(ui.cs.activeArc.currentNodeIndex, before, '推进必须落在新节点');
    const judgePrompt = buildJudgePrompt({
      arc: ui.cs.activeArc,
      node: ui.cs.activeArc.nodes[before],
      nextStage: '余韵',
      cleanedContextText: '最近两轮正文',
    });
    assert.ok(judgePrompt.includes(newNode.situationGoal), '裁判 O(1) 窗口必须读到新节点目标');
    assert.equal(problemDiagnostics().length, 0, `审稿室增补不得产生错误诊断：${JSON.stringify(problemDiagnostics())}`);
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
    const expectedCards = (await loadBaseData()).singleTurnPool.modules.reduce((sum, m) => sum + m.cards.length, 0);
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

    // 创意工坊：全量渲染（无显示上限）、行式卡片、操作按钮与点击展开。
    const allRows = backdrop.querySelectorAll('[data-fd-card-row]');
    assert.equal(allRows.length, expectedCards, `默认 ${expectedCards} 条必须全部渲染，实际 ${allRows.length}`);
    assert.ok(backdrop.querySelector('.fd-card-list-card').textContent.includes(`共 ${expectedCards} 条`), '计数必须直白显示总数');
    assert.ok(allRows[0].querySelector('[data-fd-card-block]'), '每行必须有启用 / 屏蔽开关');
    assert.ok(allRows[0].querySelector('[data-fd-card-clone]'), '内置卡必须有「复制并改写」');
    dispatchClick(allRows[0].querySelector('[data-fd-card-toggle]'));
    assert.ok(backdrop.querySelector('.fd-card-open'), '点击卡片必须展开全文');
    assert.ok(backdrop.querySelector('.fd-card-id'), '展开后必须显示内部 ID');

    ui.gs.customCards.push({ id: 'CUSTOM_TEST', moduleId: 'life_friction', title: '测试自定义卡', text: '自定义文本', level: 'L1', isCustom: true });
    ui.workbench.open('cards');
    const customRow = backdrop.querySelector('[data-fd-card-row="CUSTOM_TEST"]');
    assert.ok(customRow?.querySelector('[data-fd-card-edit]'), '自定义卡必须有编辑按钮');
    assert.ok(customRow?.querySelector('[data-fd-card-delete]'), '自定义卡必须有删除按钮');
    dispatchClick(customRow.querySelector('[data-fd-card-delete]'));
    assert.ok(backdrop.querySelector('[data-fd-card-delete-confirm]'), '删除必须二次确认');
    dispatchClick(backdrop.querySelector('[data-fd-card-delete-cancel]'));
    ui.gs.customCards = ui.gs.customCards.filter((c) => c.id !== 'CUSTOM_TEST');

    dispatchInput(backdrop.querySelector('#fd_card_search'), '绝不可能匹配的搜索词xyz');
    assert.equal(backdrop.querySelectorAll('[data-fd-card-row]').length, 0, '搜索必须真实过滤');
    assert.ok(backdrop.querySelector('.fd-card-list-card').textContent.includes(`匹配 0 / ${expectedCards} 条`), '有筛选时必须显示「匹配 X / 总数」');
    dispatchInput(backdrop.querySelector('#fd_card_search'), '');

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

    // 制造断层：默认首档 1~3、次档 4~10，把首档上限压到 2 即可留出 3 的空白。
    const firstMax = backdrop.querySelector('[data-fd-tier-max="0"]');
    firstMax.value = '2';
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

// ===================== v3.3.0 封板回归 =====================

test('P5-1 设置抽屉：只保留总开关 / 工作台入口 / 状态概览，持久化后必须通知 onStateChanged，refresh 不得递归', () => {
  const dom = installFakeDom();
  const container = new FakeElement('div');
  container.id = 'extensions_settings2';
  dom.body.appendChild(container);

  const gs = { enabled: true, theme: 'native', decision: { enabled: false }, arcEngineMode: 'mechanical', dailySelectorMode: 'random' };
  let notified = 0;
  let saves = 0;
  let openedWorkbench = 0;
  const drawer = createSettingsDrawer({
    host: {},
    getGlobalSettings: () => gs,
    getChatState: () => ({ snoozeTurns: 0, activeArc: null }),
    saveGlobalSettings: () => { saves += 1; },
    saveChatState: () => {},
    onOpenWorkbench: () => { openedWorkbench += 1; },
    onStateChanged: () => { notified += 1; },
  });
  try {
    assert.equal(drawer.mount(), true, '抽屉必须挂载成功');
    const root = () => container.querySelectorAll('.fd-drawer-root')[0];

    dispatchClick(root().querySelector('[data-fd-role="master-toggle"]'));
    assert.equal(gs.enabled, false, '总开关必须翻转');
    assert.equal(notified, 1, 'toggleMaster 必须通知主界面');
    assert.equal(saves, 1);

    // 抽屉只保留「进入工作台」大按钮与一行状态概览，不再重复堆砌细碎设置。
    assert.equal(root().querySelectorAll('[data-fd-mode]').length, 0, '不得再渲染模式卡片');
    const mainBtn = root().querySelector('[data-fd-action="workbench"]');
    assert.ok(mainBtn, '必须有进入工作台的大按钮');
    dispatchClick(mainBtn);
    assert.equal(openedWorkbench, 1, '点击大按钮必须打开工作台');
    const stateLine = root().querySelector('.fd-drawer-state-line');
    assert.ok(stateLine?.textContent?.includes('·'), '必须有一句话状态概览');

    drawer.refresh();
    assert.equal(notified, 1, 'refresh 自身绝不能回调 onStateChanged（防递归）');
  } finally {
    drawer.destroy();
    dom.restore();
  }
});

test('P5-1b deriveRunMode：决策 + 双核 → dual，纯编剧/非机械未开决策 → writer，其余 → local', () => {
  assert.equal(deriveRunMode({ decision: { enabled: true }, arcEngineMode: 'dual_core' }), 'dual');
  assert.equal(deriveRunMode({ decision: { enabled: true }, arcEngineMode: 'decision_fast' }), 'dual');
  assert.equal(deriveRunMode({ decision: { enabled: true } }), 'dual', '缺省引擎按 schema 默认双核解释');
  assert.equal(deriveRunMode({ decision: { enabled: false }, arcEngineMode: 'llm_only' }), 'writer');
  assert.equal(deriveRunMode({ decision: { enabled: false }, arcEngineMode: 'dual_core' }), 'writer');
  assert.equal(deriveRunMode({ decision: { enabled: false }, arcEngineMode: 'mechanical' }), 'local');
  assert.equal(deriveRunMode({}), 'writer', '缺省引擎（schema 默认双核）且未开决策应视为外部编剧');
});

test('P5-2 暗骰 /fd roll：返回 ok:true、不泄露点数、绝不写入 stagedRoll', async () => {
  const ui = await bootUiHarness();
  try {
    ui.gs.dice.visibilityMode = 'stealth';
    const staged = await ui.lifecycle.stageDiceRoll({ mode: 'adv', modifier: 3, intent: '试探' });
    assert.equal(staged.visibility, 'stealth', '暗骰必须返回规范占位对象');
    assert.equal(staged.roll, null, '暗骰占位对象绝不含点数');
    assert.equal(staged.mode, 'adv');
    assert.equal(staged.modifier, 3);
    assert.equal(staged.intent, '试探');
    assert.equal(ui.lifecycle.getStagedRoll(), null, '暗骰绝不能写入 chatState.stagedRoll');
    assert.equal(ui.lifecycle.getArmedRoll()?.visibility, 'stealth', '暗骰只存于一次性武装骰');

    let saves = 0;
    const res = await executeFdCommand('roll adv +3 试探', {
      getGlobalSettings: () => ui.gs,
      getChatState: () => ui.cs,
      saveChatState: () => { saves += 1; },
      stageDice: (spec) => ui.lifecycle.stageDiceRoll(spec),
      diceVisibility: () => 'stealth',
    });
    assert.equal(res.ok, true, '暗骰 /fd roll 不得误报失败');
    assert.ok(res.text.includes('暗骰'), '文案必须说明是无感暗骰');
    assert.ok(!/\d+\s*\/\s*100/.test(res.text), '文案绝不能泄露点数');
    assert.equal(ui.cs.stagedRoll, null, '斜杠命令也不得把占位对象写进 stagedRoll');
    assert.equal(saves, 0, '暗骰路径不应触发额外的聊天状态落盘');
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

test('P5-3 /fd snooze 与 /fd arc pause：触发 onStateChanged，故事链 revision 递增', async () => {
  const ui = await bootUiHarness({ withArc: true });
  try {
    const arc = ui.cs.activeArc;
    const revBefore = Math.max(1, Number(arc.revision) || 1);
    let notified = 0;
    const deps = {
      getGlobalSettings: () => ui.gs,
      getChatState: () => ui.cs,
      saveChatState: () => {},
      onStateChanged: () => { notified += 1; },
    };

    const snooze = await executeFdCommand('snooze 2', deps);
    assert.equal(snooze.ok, true);
    assert.equal(ui.cs.snoozeTurns, 2);
    assert.equal(notified, 1, 'snooze 落盘后必须通知 UI');

    notified = 0;
    const pause = await executeFdCommand('arc pause', deps);
    assert.equal(pause.ok, true);
    assert.equal(arc.paused, true);
    assert.equal(notified, 1, 'arc pause 必须通知 UI');
    assert.equal(arc.revision, revBefore + 1, '暂停必须经 mutateArc 递增 revision');

    let handled = 0;
    notified = 0;
    await executeFdCommand('arc resume', { ...deps, arcResume: () => { handled += 1; } });
    assert.equal(handled, 1, '注入 arcResume 时必须优先调用控制器');
    assert.equal(notified, 1);
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

test('P5-4 跨幕回退 needsReweave：L1 / 审稿室提示，applyActSpine 后自动清零', async () => {
  const ui = await bootUiHarness({ withArc: true });
  try {
    const arc = ui.cs.activeArc;
    arc.actIndex = 2;
    const res = rollbackArcToCursor(ui.cs, { arcId: arc.arcId, actIndex: 1, nodeIndex: 0, totalTurnsSpent: 3 });
    assert.equal(res.ok, true);
    assert.equal(res.crossAct, true);
    assert.equal(arc.actIndex, 1);
    assert.equal(arc.needsReweave, true, '跨幕回退必须标记 needsReweave');

    const panel = openMicroPanel(ui);
    dispatchClick(panel.querySelector('[data-fd-tab="arc"]'));
    const l1Notice = panel.querySelector('#fd_arc_needs_reweave');
    assert.ok(l1Notice, 'L1 故事链卡片必须显示重构提示');
    assert.ok(l1Notice.closest('.fd-notice').textContent.includes('已跨幕回退'));

    ui.arcReview.open();
    const backdrop = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    assert.ok(backdrop.querySelector('#fd_review_needs_reweave'), '审稿室顶部必须显示重构提示');

    applyActSpine(arc, { actTitle: '新的一幕', nodes: [{ stage: '起势', situationGoal: '新目标' }] }, false);
    assert.equal(arc.needsReweave, false, 'applyActSpine 必须自动清零 needsReweave');
    ui.arcReview.render();
    assert.equal(backdrop.querySelector('#fd_review_needs_reweave'), null, '提示必须自动消失');
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

test('P5-5 transport：st_profile 分支响应外部 AbortSignal 并抛 ABORTED 而非 TIMEOUT', async () => {
  const host = {
    extensionSettings: { connectionManager: { profiles: [{ id: 'p1', name: '测试档案' }] } },
    ConnectionManagerRequestService: { sendRequest: () => new Promise(() => {}) },
  };
  const globalSettings = { writerApi: { mode: 'st_profile', profileId: 'p1', timeoutMs: 0 }, architect: {} };

  const controller = new AbortController();
  const pending = requestLlmBypass({ systemPrompt: 's', userPrompt: 'u', globalSettings, host, signal: controller.signal });
  await tick(5);
  controller.abort();
  await assert.rejects(pending, (err) => err instanceof TransportError && err.code === 'ABORTED');

  const already = new AbortController();
  already.abort();
  await assert.rejects(
    requestLlmBypass({ systemPrompt: 's', userPrompt: 'u', globalSettings, host, signal: already.signal }),
    (err) => err instanceof TransportError && err.code === 'ABORTED',
  );
});

test('P5-6 顶栏起链进度：从瞬时 store 读取 arcCreationStatus 并显示构思中', async () => {
  const ui = await bootUiHarness();
  try {
    const arcView = () => ui.dom.document.querySelectorAll('.fd-mes-controls')[0]
      .querySelectorAll('.fd-mes-group')[2].querySelectorAll('.fd-mes-seg')[1];
    setEphemeralState('arcCreationStatus', { active: true, phaseText: '构思中' });
    ui.refresh();
    assert.ok(arcView().textContent.includes('构思中'), '起链期间顶栏必须展示构思中');
    setEphemeralState('arcCreationStatus', null);
    ui.refresh();
    assert.ok(!arcView().textContent.includes('构思中'), '起链结束后必须恢复常规文案');
  } finally {
    setEphemeralState('arcCreationStatus', null);
    await tick(5);
    ui.dom.restore();
  }
});

test('P5-7 工作台焦点高亮：open(decision) 只高亮决策卡，open(arc) 只高亮编剧卡', async () => {
  const ui = await bootUiHarness();
  try {
    ui.workbench.open('decision');
    let backdrop = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    let decisionCard = backdrop.querySelector('#fd_decision_card');
    let writerCard = backdrop.querySelector('#fd_writer_card');
    assert.equal(decisionCard.getAttribute('data-fd-focused'), 'decision');
    assert.ok(decisionCard.classList.contains('fd-card-focused'));
    assert.equal(writerCard.getAttribute('data-fd-focused'), null, '编剧卡不得被误高亮');
    assert.ok(!writerCard.classList.contains('fd-card-focused'));

    ui.workbench.open('arc');
    backdrop = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    writerCard = backdrop.querySelector('#fd_writer_card');
    decisionCard = backdrop.querySelector('#fd_decision_card');
    assert.equal(writerCard.getAttribute('data-fd-focused'), 'writer');
    assert.equal(decisionCard.getAttribute('data-fd-focused'), null, '决策卡不得被误高亮');
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

test('P5-8 滚动位置保留：同 Tab / 同中心重渲染保留，切页归零', async () => {
  const ui = await bootUiHarness({ withArc: true });
  try {
    const panel = openMicroPanel(ui);
    panel.querySelector('.fd-l1-body').scrollTop = 120;
    ui.microPanel.render();
    assert.equal(panel.querySelector('.fd-l1-body').scrollTop, 120, '同 Tab 重渲染必须保留滚动位置');
    dispatchClick(panel.querySelector('[data-fd-tab="dice"]'));
    assert.equal(panel.querySelector('.fd-l1-body').scrollTop, 0, '切 Tab 必须归零');

    ui.workbench.open('rules');
    let backdrop = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    backdrop.querySelector('.fd-modal-pane').scrollTop = 88;
    ui.workbench.render();
    backdrop = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    assert.equal(backdrop.querySelector('.fd-modal-pane').scrollTop, 88, '同中心重渲染必须保留滚动位置');
    dispatchClick(backdrop.querySelector('[data-fd-tab="models"]'));
    assert.equal(backdrop.querySelector('.fd-modal-pane').scrollTop, 0, '切中心必须归零');
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

test('P5-9 决策渠道 UI：选渠道→填 Key→测速，各渠道 Key 独立保留', async () => {
  const ui = await bootUiHarness();
  const originalFetch = globalThis.fetch;
  try {
    ui.workbench.open('decision');
    const backdrop = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    dispatchClick(backdrop.querySelector('#fd_enable_decision'));
    assert.ok(backdrop.querySelector('#fd_decision_enabled'), '启用后必须展示完整配置');

    // 渠道下拉：默认 SubQ，切到 OpenAI 后端点 / 模型 / 节流同步。
    const providerSelect = backdrop.querySelector('#fd_decision_provider');
    assert.ok(providerSelect, '必须有渠道下拉框');
    assert.ok(providerSelect.innerHTML.includes('SubQ'), '下拉必须列出内置渠道');
    providerSelect.value = 'openai';
    fireEvent(providerSelect, 'change');
    assert.equal(ui.gs.decision.providerId, 'openai');
    assert.equal(ui.gs.decision.baseUrl, 'https://api.openai.com/v1/decisions');
    assert.equal(ui.gs.decision.model, 'gpt-6-luna');

    // 填写 OpenAI Key。
    const openaiKey = backdrop.querySelector('#fd_decision_key');
    openaiKey.value = 'sk-openai';
    fireEvent(openaiKey, 'input');
    assert.equal(ui.gs.decision.apiKeysByProvider.openai, 'sk-openai');

    // 切回 SubQ 再填 Key：另一渠道的 Key 必须原样保留。
    const providerSelect2 = backdrop.querySelector('#fd_decision_provider');
    providerSelect2.value = 'subq';
    fireEvent(providerSelect2, 'change');
    const subqKey = backdrop.querySelector('#fd_decision_key');
    subqKey.value = 'sk-subq';
    fireEvent(subqKey, 'input');
    assert.equal(ui.gs.decision.apiKeysByProvider.openai, 'sk-openai', '切换渠道绝不能清空其他渠道 Key');
    assert.equal(ui.gs.decision.apiKeysByProvider.subq, 'sk-subq');

    // 小眼睛切换明文/掩码。
    dispatchClick(backdrop.querySelector('#fd_decision_key_toggle'));
    assert.equal(backdrop.querySelector('#fd_decision_key').getAttribute('type'), 'text');

    // 测试连接：用 mock fetch 跑通 1 题 noul 探针，内联展示协议 / 延迟 / 实际模型。
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ model: 'subq-mock', answers: { probe: { noul: 0.9 } }, usage: { input_tokens: 3, output_tokens: 1 } }),
    });
    dispatchClick(backdrop.querySelector('#fd_decision_test'));
    await tick(30);
    assert.ok(backdrop.innerHTML.includes('连接成功'), '测试连接成功必须内联展示');
    assert.ok(backdrop.innerHTML.includes('subq-mock'), '必须展示实际返回模型');
    assert.equal(problemDiagnostics().length, 0, `渠道 UI 操作不得产生错误诊断：${JSON.stringify(problemDiagnostics())}`);
  } finally {
    globalThis.fetch = originalFetch;
    await tick(5);
    ui.dom.restore();
  }
});

// ===================== v3.3.0 本轮展示 / 防剧透回归 =====================

async function runTurn(ui, { userText = '', aiText = '回复' } = {}) {
  if (userText) ui.host.chat.push({ is_user: true, mes: userText });
  await ui.lifecycle.handleGenerateInterceptor(ui.host.chat, 0, () => {}, 'normal');
  ui.host.chat.push({ is_user: false, mes: aiText });
  return ui.lifecycle.commitReceivedMessage(ui.host.chat.length - 1);
}

function topbarDiceText(ui) {
  const controls = ui.dom.document.querySelector('.fd-mes-controls');
  return controls?.querySelector('.fd-mes-dice .fd-mes-view')?.textContent || '';
}

test('P6-1 本轮展示：commit 后顶栏与微面板展示本轮已提交结果，无下一轮剧透文案', async () => {
  const ui = await bootUiHarness();
  try {
    clearDiagnostics();
    ui.gs.triggerRate = 100;
    ui.cs.diceAutoEveryTurn = true;
    await runTurn(ui, { aiText: '第一轮回复' });
    ui.refresh();
    ui.microPanel.render();

    const report = ui.lifecycle.getLastTurnReport();
    assert.equal(report.status, 'injected');
    const panel = openMicroPanel(ui);
    const text = panel.textContent;
    assert.ok(text.includes('本轮生效'), '微面板必须明确写「本轮生效」');
    assert.ok(!text.includes('下轮预告') && !text.includes('下一轮将注入'), '不得出现下一轮剧透文案');
    const dailyView = ui.dom.document.querySelector('.fd-mes-daily .fd-mes-view');
    assert.ok(dailyView.textContent.includes('本轮') || dailyView.textContent.includes('🃏'), '顶栏必须展示本轮日常结果');
    if (report.diceRoll != null) assert.ok(topbarDiceText(ui).includes(String(report.diceRoll)), '顶栏骰子只展示本轮已提交结果');
    else assert.ok(topbarDiceText(ui).includes('🎲'), '无骰点时只展示轨道图标');
    assert.equal(problemDiagnostics().length, 0, `不得有错误诊断：${JSON.stringify(problemDiagnostics())}`);
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

test('P6-2 生成中防剧透：仅 prepare 不渲染待提交牌面、Cue 正文或新骰点', async () => {
  const ui = await bootUiHarness();
  try {
    clearDiagnostics();
    ui.gs.triggerRate = 100;
    ui.cs.diceAutoEveryTurn = true;
    ui.cs.stagedCue = {
      id: 'staged_secret', cardId: 'secret_card', title: '秘密待命卡', rawCue: '秘密待命提示正文',
    };
    const cueBefore = ui.cs.stagedCue;
    await ui.lifecycle.handleGenerateInterceptor(ui.host.chat, 0, () => {}, 'normal');
    const pending = ui.lifecycle.getPendingTurn();
    assert.ok(pending, '拦截器必须留下在途事务');
    assert.ok(ui.lifecycle.getInFlightTurn()?.inFlight, '在途状态必须存在');
    ui.refresh();
    ui.microPanel.render();

    const panel = openMicroPanel(ui);
    dispatchClick(panel.querySelector('[data-fd-goto="dice"]'));
    const rendered = `${panel.textContent} ${ui.dom.document.querySelector('.fd-mes-controls')?.textContent || ''}`;
    assert.ok(!rendered.includes('秘密待命卡'), '不得提前展示待命卡标题');
    assert.ok(!rendered.includes('秘密待命提示正文'), '不得提前展示待命卡 Cue 正文');
    if (pending.decision?.cueText) assert.ok(!rendered.includes(pending.decision.cueText), '不得提前展示本轮 Cue 正文');
    if (pending.report?.summaryTitle) assert.ok(!rendered.includes(pending.report.summaryTitle), '不得提前展示本轮摘要标题');
    const newRoll = pending.decision?.diceDecision?.roll;
    if (newRoll != null) {
      assert.ok(!topbarDiceText(ui).includes(String(newRoll)), '顶栏不得提前露出新骰点');
      const heroNum = panel.querySelector('.fd-dice-hero-num');
      assert.ok(!heroNum || !heroNum.textContent.includes(String(newRoll)), '骰子面板不得提前露出新骰点');
    }
    assert.ok(panel.textContent.includes('演算中'), '在途期间只显示非剧透的演算中状态');
    assert.equal(ui.cs.stagedCue, cueBefore, '生成期间不得改写 / 预抽待命卡');
    assert.equal(problemDiagnostics().length, 0);
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

test('P6-3 取消生成零污染：prepare 后 stopped，UI 仍保留上一已落地回合', async () => {
  const ui = await bootUiHarness();
  try {
    clearDiagnostics();
    ui.gs.triggerRate = 100;
    ui.cs.diceAutoEveryTurn = true;
    await runTurn(ui, { aiText: '第一轮回复' });
    const first = ui.lifecycle.getLastTurnReport();

    ui.host.chat.push({ is_user: true, mes: '第二轮发言' });
    await ui.lifecycle.handleGenerateInterceptor(ui.host.chat, 0, () => {}, 'normal');
    assert.ok(ui.lifecycle.getInFlightTurn()?.inFlight);
    // 与 GENERATION_STOPPED 事件处理保持一致。
    ui.lifecycle.clearLiveCue('stopped');
    ui.refresh();
    ui.microPanel.render();

    assert.equal(ui.lifecycle.getInFlightTurn(), null, '停止后不得残留在途状态');
    const after = ui.lifecycle.getLastTurnReport();
    assert.equal(after.timestamp, first.timestamp, '必须保留上一已落地回合');
    assert.equal(after.rawCue, first.rawCue);
    const panel = openMicroPanel(ui);
    assert.ok(panel.textContent.includes('本轮生效') || panel.textContent.includes('本轮未插话'));
    assert.equal(problemDiagnostics().length, 0);
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

test('P6-4 主动干预可见：挂起骰点即见即得、可重掷可取消，且不挤掉本轮结果', async () => {
  const ui = await bootUiHarness();
  try {
    clearDiagnostics();
    ui.gs.triggerRate = 100;
    ui.cs.diceAutoEveryTurn = true;
    await runTurn(ui, { aiText: '第一轮回复' });
    const first = ui.lifecycle.getLastTurnReport();

    ui.lifecycle.setForceNextTrigger(true);
    await ui.lifecycle.stageDiceRoll({ mode: 'normal', modifier: 0, intent: '' });
    const pendingRoll = ui.cs.stagedRoll?.roll;
    assert.ok(pendingRoll != null, '挂起骰点应写入 stagedRoll');
    assert.equal(ui.cs.skipNextTurn, false, '手掷必须与「跳过下轮」互斥');
    assert.equal(ui.cs.stagedCue, null);
    ui.refresh();
    ui.microPanel.render();

    const panel = openMicroPanel(ui);
    const chips = panel.querySelectorAll('[data-fd-cancel]');
    assert.equal(chips.length, 2, '应同时渲染「下轮必触发」与「下轮已挂起」两个待命标签');
    assert.ok(panel.textContent.includes('下轮必触发'));
    assert.ok(panel.textContent.includes(String(pendingRoll)), '主动挂起的点数必须立即可见');
    assert.equal(ui.lifecycle.getLastTurnReport().timestamp, first.timestamp, '待命干预不得替换本轮结果');

    // 骰子 Tab：专属「下轮已挂起」卡片 + 点数额/cue/重掷/取消。
    dispatchClick(panel.querySelector('[data-fd-tab="dice"]'));
    const armedCard = panel.querySelector('.fd-armed-card');
    assert.ok(armedCard, '必须渲染「下轮已挂起」专属卡片（虚线）');
    assert.ok(armedCard.textContent.includes(String(pendingRoll)));
    assert.ok(panel.querySelector('#fd_armed_reroll'), '卡片内必须有重掷按钮');
    assert.ok(panel.querySelector('#fd_armed_cancel'), '卡片内必须有取消按钮');

    // 重掷：只换点数，不污染本轮结果 / 阶段游标 / 母题冷却 / 历史。
    const before = {
      report: JSON.stringify(ui.lifecycle.getLastTurnReport()),
      cursors: JSON.stringify(ui.cs.phaseCursors),
      motifs: JSON.stringify(ui.cs.motifCooldowns),
      history: JSON.stringify(ui.cs.history || []),
      id: ui.cs.stagedRoll?.id,
    };
    dispatchClick(panel.querySelector('#fd_armed_reroll'));
    await tick(30);
    assert.ok(ui.cs.stagedRoll?.roll != null, '重掷后必须仍有有效点数');
    assert.notEqual(ui.cs.stagedRoll?.id, before.id, '重掷必须生成新的挂起对象');
    assert.equal(JSON.stringify(ui.lifecycle.getLastTurnReport()), before.report, '重掷不得污染本轮结果');
    assert.equal(JSON.stringify(ui.cs.phaseCursors), before.cursors, '重掷不得推进阶段游标');
    assert.equal(JSON.stringify(ui.cs.motifCooldowns), before.motifs, '重掷不得写入母题冷却');
    assert.equal(JSON.stringify(ui.cs.history || []), before.history, '重掷不得写入历史');

    dispatchClick(panel.querySelector('#fd_armed_cancel'));
    await tick(30);
    assert.equal(ui.cs.stagedRoll, null);
    assert.equal(ui.lifecycle.getArmedRoll(), null);

    dispatchClick(panel.querySelectorAll('[data-fd-cancel]').find((c) => c.getAttribute('data-fd-cancel') === 'force'));
    assert.equal(ui.lifecycle.getForceNextTrigger(), false, '点 × 必须取消待命');
    assert.equal(panel.querySelectorAll('[data-fd-cancel="force"]').length, 0);
    assert.equal(ui.cs.stagedCue, null, '渲染与取消都不得提前抽卡');
    assert.equal(problemDiagnostics().length, 0);
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

test('P6-5 删楼回退：最新楼层删除后回退上一有效快照，删空回到尚未开局', async () => {
  const ui = await bootUiHarness();
  try {
    clearDiagnostics();
    ui.gs.triggerRate = 100;
    ui.cs.diceAutoEveryTurn = true;
    await runTurn(ui, { aiText: '第一轮回复' });
    await runTurn(ui, { userText: '第二轮发言', aiText: '第二轮回复' });

    const history = ui.cs.history;
    assert.ok(history.length >= 2, '两轮应写入两条楼层快照');
    const prev = history[history.length - 2];
    const latest = history[history.length - 1];

    ui.host.chat.pop(); // 删除最新 AI 楼层
    ui.lifecycle.reconcileAfterMessageDeleted();
    const restored = ui.lifecycle.getLastTurnReport();
    assert.equal(restored.restoredFromHistory, true, '必须从楼层快照回退');
    assert.equal(restored.floorIndex, prev.msgIndex, '必须回退到上一有效楼层的快照');
    assert.notEqual(restored.floorIndex, latest.msgIndex);

    ui.host.chat.length = 0;
    ui.lifecycle.reconcileAfterMessageDeleted();
    assert.equal(ui.lifecycle.getLastTurnReport().status, 'never', '删空必须回到尚未开局');
    assert.equal(problemDiagnostics().length, 0);
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

// ===================== 封版收口：顶栏可读性 / 引导 / 草稿 / 中止 =====================

test('P4-12 顶栏休眠与跳过状态：文本、圆点态与 title 清晰可读', async () => {
  const ui = await bootUiHarness();
  try {
    ui.cs.snoozeTurns = 2;
    ui.refresh();
    let daily = ui.dom.document.querySelectorAll('.fd-mes-daily')[0];
    assert.match(daily.querySelector('.fd-mes-view').textContent, /休眠 2/, '休眠必须显示剩余轮数');
    assert.ok(daily.querySelector('.fd-mes-dot').classList.contains('fd-mes-dot-sleep'), '休眠圆点必须有专属态');
    assert.match(daily.querySelector('.fd-mes-switch').title, /还剩 2 轮/, 'title 必须说明点击会唤醒');

    ui.cs.snoozeTurns = 0;
    ui.cs.skipNextTurn = true;
    ui.refresh();
    daily = ui.dom.document.querySelectorAll('.fd-mes-daily')[0];
    assert.match(daily.querySelector('.fd-mes-view').textContent, /跳过下轮/);
    assert.ok(daily.querySelector('.fd-mes-dot').classList.contains('fd-mes-dot-skip'), '跳过圆点必须有专属态');
    assert.match(daily.querySelector('.fd-mes-switch').title, /取消/, 'title 必须说明可取消');
  } finally {
    ui.dom.restore();
  }
});

test('P4-13 首启空态：三步引导卡只在 !firstHintDismissed 时出现，点「知道了」持久收起', async () => {
  const ui = await bootUiHarness();
  try {
    ui.gs.firstHintDismissed = false;
    ui.microPanel.open(ui.statusBadge.getAnchorElement(), 'vibe');
    let panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
    const card = panel.querySelector('.fd-onboard-card');
    assert.ok(card, '首启必须展示引导卡');
    assert.match(card.textContent, /3 步上手/);
    assert.match(card.textContent, /直接发消息/);
    assert.match(card.textContent, /想提前定调/);
    assert.match(card.textContent, /跑长线剧本/);

    dispatchClick(panel.querySelector('#fd_onboard_ok'));
    assert.equal(ui.gs.firstHintDismissed, true, '点「知道了」必须写入持久标志');
    panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
    assert.equal(panel.querySelector('.fd-onboard-card'), null, '关闭后必须立即隐藏');

    ui.microPanel.close();
    ui.microPanel.open(ui.statusBadge.getAnchorElement(), 'vibe');
    panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
    assert.equal(panel.querySelector('.fd-onboard-card'), null, '重开也不得再出现');
  } finally {
    ui.dom.restore();
  }
});

test('P4-14 起链草稿：关闭重开自动恢复，点「清空」后复位', async () => {
  const ui = await bootUiHarness();
  try {
    const anchor = ui.statusBadge.getAnchorElement();
    ui.microPanel.open(anchor, 'arc');
    let panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
    dispatchInput(panel.querySelector('#fd_arc_pitch'), '雨夜追凶草稿');
    dispatchClick(panel.querySelector('[data-fd-launch-pacing="custom"]'));
    panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
    dispatchInput(panel.querySelector('#fd_arc_custom_beat'), '7');

    ui.microPanel.close();
    ui.microPanel.open(anchor, 'arc');
    panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
    assert.equal(panel.querySelector('#fd_arc_pitch').getAttribute('value'), '雨夜追凶草稿', 'pitch 草稿必须恢复');
    assert.equal(panel.querySelector('#fd_arc_custom_beat').getAttribute('value'), '7', '节点数草稿必须恢复');

    dispatchClick(panel.querySelector('#fd_arc_clear_draft'));
    panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
    assert.equal(panel.querySelector('#fd_arc_pitch').getAttribute('value'), '', '清空后 pitch 复位');
    assert.equal(panel.querySelector('#fd_arc_custom_beat'), null, '清空后回到自动节点数');
  } finally {
    ui.dom.restore();
  }
});

test('P4-15 审稿室：关窗立即中止在飞 AI 生成，迟到结果绝不写脏节点', async () => {
  const ui = await bootUiHarness({ withArc: true });
  try {
    ui.gs.writerApi = {
      ...ui.gs.writerApi,
      mode: 'openai',
      endpoint: 'https://api.test/v1',
      model: 'm',
      apiKey: 'k',
      timeoutMs: 60000,
    };
    ui.cs.activeArc.nodes.forEach((node, i) => { node.id = `node_${i}`; });
    ui.arcReview.open();
    const find = (sel) => ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0]?.querySelector(sel);
    const before = JSON.stringify(ui.cs.activeArc.nodes[0]);

    dispatchClick(find('[data-fd-ai-node="0"]'));
    let captured = null;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (_url, init) => new Promise((_resolve, reject) => {
      captured = init?.signal || null;
      init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    });
    try {
      dispatchClick(find('#fd_node_hint_generate'));
      assert.equal(await waitFor(() => captured !== null), true, 'AI 请求必须真实发出');
      dispatchClick(find('#fd_review_close'));
      assert.equal(captured.aborted, true, '关闭审稿室必须 abort 在飞请求');
      await tick(40);
      assert.equal(JSON.stringify(ui.cs.activeArc.nodes[0]), before, '中止后绝不写脏节点');
    } finally {
      globalThis.fetch = originalFetch;
    }
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

test('P4-16 审稿室脏态关闭：先内联确认，可继续编辑或放弃修改', async () => {
  const ui = await bootUiHarness({ withArc: true });
  try {
    ui.arcReview.open();
    const find = (sel) => ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0]?.querySelector(sel);
    dispatchInput(find('[data-fd-edit-goal="0"]'), '脏目标');
    dispatchClick(find('#fd_review_close'));
    assert.ok(find('#fd_discard_confirm'), '有未保存修改时必须先确认');
    dispatchClick(find('#fd_discard_no'));
    assert.equal(find('#fd_discard_confirm'), null, '继续编辑必须收起确认');
    assert.ok(find('#fd_review_close'), '弹窗必须仍在');

    dispatchClick(find('#fd_review_close'));
    dispatchClick(find('#fd_discard_yes'));
    assert.equal(ui.dom.document.querySelectorAll('.fd-modal-backdrop').length, 0, '放弃修改后关闭');
  } finally {
    ui.dom.restore();
  }
});

test('P4-17 注入原文透视：appendedTail 在微面板中可渲染且严格转义', async () => {
  const ui = await bootUiHarness();
  try {
    ui.cs.lastTurnReport = {
      status: 'injected',
      timestamp: 1,
      turnIndex: 0,
      summaryTitle: '测试卡',
      charCount: 20,
      arcDailyMode: 'coexist_full',
      rawCue: '原始 Cue',
      deliveryCheck: {
        attached: true,
        channel: 'user_tail',
        position: '最后一条 user 消息尾部',
        appendedTail: '<img src=x onerror="window.__xss = 1">危险尾巴',
        charCount: 20,
        estTokens: 14,
        tailPreview: '预览',
      },
    };
    ui.microPanel.open(ui.statusBadge.getAnchorElement(), 'vibe');
    const panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
    dispatchClick(panel.querySelector('#fd_toggle_report_detail'));
    const details = panel.querySelector('.fd-inject-inspect');
    assert.ok(details, '注入原文抽屉必须渲染');
    assert.equal(details.querySelector('img'), null, '注入文本绝不能被解析成 HTML 元素');
    assert.ok(details.querySelector('.fd-report-raw').textContent.includes('<img src=x'), '必须原样以纯文本展示');
    assert.equal(globalThis.window.__xss, undefined, '不得执行任何注入脚本');
  } finally {
    ui.microPanel.close();
    await tick(20);
    ui.dom.restore();
  }
});

// ===================== 模型通道：拉取模型 UI =====================

test('P4-18 工作台：兼容抢话开关在导演规则第一屏，模型通道双通道均有「拉取模型」', async () => {
  const ui = await bootUiHarness();
  try {
    ui.workbench.open('rules');
    let backdrop = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    const toggle = backdrop.querySelector('#fd_allow_impersonation');
    assert.ok(toggle, '导演规则第一屏必须有兼容抢话开关');
    assert.equal(toggle.getAttribute('checked'), null, '默认关闭');
    toggle.checked = true;
    fireEvent(toggle, 'change');
    assert.equal(ui.gs.allowPlayerImpersonation, true, '切换即保存生效');

    ui.workbench.open('models');
    backdrop = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    assert.ok(backdrop.querySelector('#fd_writer_model_fetch'), '编剧通道必须有拉取按钮');
    assert.ok(backdrop.querySelector('#fd_decision_model_fetch'), '决策通道必须有拉取按钮');
  } finally {
    ui.dom.restore();
  }
});

test('P4-19 工作台：拉取 → 关键词过滤 → 点击回填，不覆写旧值且在飞请求关窗即 abort', async () => {
  const ui = await bootUiHarness();
  const originalFetch = globalThis.fetch;
  let hangingSignal = null;
  let hangMode = false;
  try {
    ui.gs.writerApi = { ...ui.gs.writerApi, mode: 'openai', endpoint: 'https://api.test/v1', model: 'existing-model', apiKey: 'k' };
    ui.gs.decision = { ...ui.gs.decision, providerId: 'subq' };
    ui.gs.decision.customEndpointsByProvider = { ...(ui.gs.decision.customEndpointsByProvider || {}), subq: 'https://decision.test/v1' };

    globalThis.fetch = (url, init) => {
      if (hangMode) {
        return new Promise((_resolve, reject) => {
          hangingSignal = init?.signal || null;
          init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        });
      }
      if (String(url).startsWith('/proxy/')) throw new TypeError('Failed to fetch');
      const payload = String(url).includes('decision.test')
        ? { data: [{ id: 'judge-small' }, { id: 'subq-default' }] }
        : { data: [{ id: '<img src=x onerror="window.__xss=1">' }, { id: 'model-b' }] };
      return Promise.resolve({ ok: true, status: 200, json: async () => payload });
    };

    ui.workbench.open('models');
    let backdrop = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    dispatchClick(backdrop.querySelector('#fd_writer_model_fetch'));
    assert.equal(await waitFor(() => backdrop.querySelector('[data-fd-model-picker="writer"]'), 2000), true, '编剧模型列表必须展开');

    assert.equal(backdrop.querySelector('#fd_api_model').getAttribute('value'), 'existing-model', '拉取不得覆写已有模型名');
    const status = backdrop.querySelector('.fd-model-status')?.textContent || '';
    assert.match(status, /已拉取 2 个模型/);
    const list = backdrop.querySelector('[data-fd-model-picker="writer"] .fd-model-list');
    assert.equal(list.querySelector('img'), null, '模型名必须是纯文本，绝不能解析成 HTML');
    assert.ok(list.textContent.includes('<img src=x'), '模型名必须以原文展示');

    const search = backdrop.querySelector('#fd_writer_model_search');
    search.value = 'model-b';
    fireEvent(search, 'input');
    await tick(10);
    const items = backdrop.querySelectorAll('[data-fd-model-pick="writer"]');
    assert.equal(items.length, 1, '关键词过滤必须实时生效');
    dispatchClick(items[0]);
    assert.equal(ui.gs.writerApi.model, 'model-b', '点击必须回填并保存');
    assert.equal(backdrop.querySelector('[data-fd-model-picker="writer"]'), null, '选择后必须自动收起');
    dispatchClick(backdrop.querySelector('#fd_writer_model_reopen'));
    assert.ok(backdrop.querySelector('[data-fd-model-picker="writer"]'), '本次会话内必须可零请求重新展开');

    // 决策通道：内置推荐模型置顶
    backdrop = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    dispatchClick(backdrop.querySelector('#fd_decision_model_fetch'));
    assert.equal(await waitFor(() => backdrop.querySelector('[data-fd-model-picker="decision"]'), 2000), true, '决策模型列表必须展开');
    const firstDecisionItem = backdrop.querySelector('[data-fd-model-pick="decision"]');
    assert.equal(firstDecisionItem?.querySelector('.fd-model-tag')?.textContent, '推荐', '内置推荐模型必须置顶并带推荐标');

    // 修改端点：清空临时列表，但绝不清空已保存模型名
    const savedDecisionModel = ui.gs.decision.model;
    const endpointInput = backdrop.querySelector('#fd_decision_endpoint');
    endpointInput.value = 'https://decision2.test/v1';
    fireEvent(endpointInput, 'input');
    assert.equal(backdrop.querySelector('[data-fd-model-picker="decision"]'), null, '改端点必须清空旧列表');
    assert.equal(ui.gs.decision.model, savedDecisionModel, '已保存模型名不得被清空');

    // 关窗 abort 在飞请求
    hangMode = true;
    backdrop = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    dispatchClick(backdrop.querySelector('#fd_writer_model_fetch'));
    assert.equal(await waitFor(() => hangingSignal !== null, 2000), true, '请求必须发出');
    ui.workbench.close();
    assert.equal(hangingSignal.aborted, true, '关窗必须 abort 在飞请求');
  } finally {
    globalThis.fetch = originalFetch;
    ui.dom.restore();
  }
});

// ===================== 移动端滚动回归 =====================

test('P4-20 computePanelGeometry：375×667 / 375×812 下底边永不越界', () => {
  for (const vh of [667, 812]) {
    for (const targetTop of [0, 8, 100, 300, 500, 900]) {
      const geo = computePanelGeometry({ viewportHeight: vh, targetTop });
      assert.ok(geo.top >= 8, `top=${geo.top} 必须 >= 8`);
      assert.ok(geo.top + geo.maxHeight <= vh - 8, `${vh}/${targetTop}: ${geo.top}+${geo.maxHeight} > ${vh - 8}`);
      assert.ok(geo.maxHeight >= 220, `maxHeight=${geo.maxHeight} 不得小于 220`);
      assert.ok(geo.top <= Math.max(8, vh - 320), `top=${geo.top} 必须钳位`);
    }
  }
});

test('P4-21 模块格子长按：竖向滑动不劫持手势，静置长按仍触发屏蔽', async () => {
  const ui = await bootUiHarness();
  try {
    ui.microPanel.open(ui.statusBadge.getAnchorElement(), 'vibe');
    let panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
    let cell = panel.querySelector('[data-fd-mod]');
    assert.ok(cell, '必须渲染模块格子');
    const modId = cell.getAttribute('data-fd-mod');
    const prevented = { pointerdown: 0, pointermove: 0 };
    // 统一走真实浏览器同款 PointerEvent 路径（触屏类指针）。
    const fireTouch = (target, type, x, y) => {
      const event = {
        type,
        pointerType: 'touch',
        clientX: x,
        clientY: y,
        preventDefault() { prevented[type] = (prevented[type] || 0) + 1; },
      };
      for (const fn of target.listeners.get(type) || []) fn(event);
    };

    const initialState = ui.cs.blocks[modId] || 'off';
    fireTouch(cell, 'pointerdown', 100, 100);
    fireTouch(cell, 'pointermove', 100, 120); // 竖向位移 20px
    await tick(450);
    assert.equal(ui.cs.blocks[modId] || 'off', initialState, '滑动后绝不能触发长按屏蔽');
    assert.equal(prevented.pointerdown, 0, 'pointerdown 绝不能 preventDefault');
    assert.equal(prevented.pointermove, 0, 'pointermove 绝不能 preventDefault');

    // 滑动意图下的 contextmenu：只阻止系统菜单，不切换屏蔽。
    let ctxPrevented = 0;
    for (const fn of cell.listeners.get('contextmenu') || []) fn({ preventDefault() { ctxPrevented += 1; }, stopPropagation() {} });
    assert.equal(ctxPrevented, 1, '必须阻止系统长按菜单');
    assert.equal(ui.cs.blocks[modId] || 'off', initialState, '滑动后的 contextmenu 不得切换屏蔽');

    // 原地静置超过阈值：长按必须生效。
    panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
    cell = panel.querySelector('[data-fd-mod]');
    fireTouch(cell, 'pointerdown', 200, 200);
    await tick(450);
    assert.equal(ui.cs.blocks[modId], 'blocked', '静置长按必须触发屏蔽');
  } finally {
    ui.dom.restore();
  }
});

// ===================== v1.1.0：故事链瘦身 / 日常多元化 / 剧本大纲 =====================

test('P4-22 未开链态：单行 4 档节奏，仅「自定义」展开轮数与节数', async () => {
  const ui = await bootUiHarness();
  try {
    ui.microPanel.open(ui.statusBadge.getAnchorElement(), 'arc');
    let panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
    const tiers = [...panel.querySelectorAll('[data-fd-launch-pacing]')];
    assert.deepEqual(tiers.map((b) => b.getAttribute('data-fd-launch-pacing')), ['short', 'medium', 'long', 'custom']);
    assert.equal(panel.querySelector('#fd_arc_custom_turns'), null, '默认档不得展开自定义输入');
    assert.equal(panel.querySelector('#fd_arc_custom_beat'), null, '默认档不得展开自定义输入');
    assert.ok(panel.querySelector('#fd_arc_pacing_summary').textContent.includes('节'), '摘要必须实时渲染');

    dispatchClick(tiers[3]);
    panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
    assert.ok(panel.querySelector('#fd_arc_custom_turns'), '自定义必须展开总轮数');
    assert.ok(panel.querySelector('#fd_arc_custom_beat'), '自定义必须展开节数');
    assert.ok(panel.querySelector('#fd_arc_custom_inf'), '必须提供 ∞ 连载');
    assert.ok(panel.querySelector('#fd_arc_start').textContent.includes('🎬'), '主按钮必须有且仅有一个图标');
    assert.equal((panel.querySelector('#fd_arc_start').textContent.match(/🎬/g) || []).length, 1);
    assert.ok(panel.querySelector('.fd-expert-link'), '高级选项必须降级为轻文字链');
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

test('P4-23 运行态：分段节拍条 + 3 主键（含 +1 轮）+ 子态/锁态胶囊 + 次级确认行，无大状态药丸与 2×2 大按钮', async () => {
  const ui = await bootUiHarness({ withArc: true });
  try {
    ui.microPanel.open(ui.statusBadge.getAnchorElement(), 'arc');
    const panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
    const card = panel.querySelector('.fd-arc-card');
    assert.ok(card, '运行态卡片必须渲染');
    assert.equal(card.querySelectorAll('.fd-arc-beat').length, ui.cs.activeArc.nodes.length, '每节一段进度块');
    assert.equal(card.querySelector('.fd-arc-beat[data-state="current"]')?.getAttribute('data-state'), 'current');
    assert.ok(card.querySelector('#fd_arc_next'), '主键 1：下一节');
    assert.ok(card.querySelector('#fd_arc_review'), '主键 2：剧本大纲');
    assert.ok(card.querySelector('#fd_arc_extend'), '主键 3：+1 轮延拍');
    assert.equal(card.querySelectorAll('.fd-arc-main-actions .fd-action-btn').length, 3, '主行只允许 3 个键');
    assert.ok(card.querySelector('.fd-arc-substate'), '必须显示子态胶囊');
    assert.ok(card.querySelector('.fd-arc-lock'), '必须显示锁态胶囊');
    assert.ok(card.querySelector('.fd-arc-headline-meta')?.textContent.includes('节 · 本节'), '顶栏必须显示「X/Y 节 · 本节 N/M 轮」');
    assert.equal(card.querySelectorAll('.fd-action-grid').length, 0, '旧 2×2 大按钮必须移除');
    assert.equal(card.querySelectorAll('.fd-status-pill').length, 0, '不得再有大状态药丸');
    assert.ok(card.querySelector('.fd-arc-headline'), '标题必须单行化');
    assert.ok(card.querySelector('.fd-arc-secondary-actions'), '低频操作必须收进次级文字行');

    // +1 轮：点击后立刻刷新轮数与子态（pivot 会实时退回 escalate）。
    const metaBefore = card.querySelector('.fd-arc-headline-meta')?.textContent || '';
    dispatchClick(panel.querySelector('#fd_arc_extend'));
    const metaAfter = panel.querySelector('.fd-arc-card .fd-arc-headline-meta')?.textContent || '';
    assert.notEqual(metaAfter, metaBefore, '+1 轮必须实时刷新本节轮数');

    dispatchClick(card.querySelector('#fd_arc_cancel_btn'));
    assert.ok(panel.querySelector('#fd_arc_cancel_yes'), '结束必须行内确认');
    dispatchClick(panel.querySelector('#fd_arc_cancel_no'));
    ui.cs.activeArc.totalTurnsSpent = 5;
    dispatchClick(panel.querySelector('#fd_arc_reweave'));
    assert.ok(panel.querySelector('#fd_arc_reweave_yes'), '换新幕必须行内确认');
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

test('P4-24 工作台：6 张自包含玩法卡 + step=1 + 拖动零重绘零落盘，总阀只在微面板', async () => {
  const ui = await bootUiHarness();
  try {
    let saves = 0;
    ui.host.saveSettingsDebounced = () => { saves += 1; };
    ui.workbench.open('rules');
    const backdrop = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    for (const key of ['cards', 'slots', 'furnace', 'contrast', 'foreshadowing', 'negativeConstraints']) {
      assert.ok(backdrop.querySelector(`#fd_daily_sub_${key}`), `缺开关 ${key}`);
      const range = backdrop.querySelector(`[data-fd-funnel-range="${key}"]`);
      assert.ok(range, `缺内嵌滑块 ${key}`);
      assert.equal(range.getAttribute('step'), '1', `${key} 滑块必须是 step=1`);
      assert.ok(backdrop.querySelector(`[data-fd-funnel-num="${key}"]`), `缺数字框 ${key}`);
    }
    assert.equal(backdrop.querySelectorAll('[data-fd-rate-delta]').length, 0, '不得再残留 -5%/+5% 按钮');
    assert.equal(backdrop.querySelector('[data-fd-notice="heat"]'), null, '不得再残留高热横幅');
    assert.equal(backdrop.querySelector('#fd_wb_trig'), null, '总阀滑块必须从工作台移出（单一入口在微面板）');
    assert.equal(backdrop.querySelectorAll('[data-fd-share]').length, 0, '不得再有「实际 XX%」徽章');
    assert.equal(backdrop.querySelectorAll('[data-fd-share-seg]').length, 0, '不得再有四色比例条');
    assert.ok(!backdrop.innerHTML.includes('三层漏斗'), '不得再出现三层漏斗文案');

    // 滑块：input 只同步同行数字框（零重建零落盘），change 才提交。
    const range = backdrop.querySelector('[data-fd-funnel-range="slots"]');
    const num = backdrop.querySelector('[data-fd-funnel-num="slots"]');
    saves = 0;
    range.value = '50';
    fireEvent(range, 'input');
    assert.equal(num.value, '50');
    assert.equal(backdrop.querySelector('[data-fd-funnel-range="slots"]'), range, 'input 期间绝不允许重建 DOM');
    assert.equal(saves, 0, 'input 期间绝不落盘');
    assert.equal(ui.gs.dailyModuleRates.slots, 0.3, 'input 期间绝不写设置');
    fireEvent(range, 'change');
    assert.equal(ui.gs.dailyModuleRates.slots, 0.5);
    assert.equal(saves, 1);

    // 数字框：直接编辑、失焦提交、越界钳位。
    num.value = '17';
    fireEvent(num, 'change');
    assert.equal(ui.gs.dailyModuleRates.slots, 0.17, '输入 17 必须精确保存 17');
    assert.equal(range.value, '17');
    num.value = '999';
    fireEvent(num, 'change');
    assert.equal(ui.gs.dailyModuleRates.slots, 1, '越界必须钳位到 100');

    // Toggle：只启停，绝不清空概率；点卡片空白绝不误触。
    const box = backdrop.querySelector('#fd_daily_sub_slots');
    box.checked = false;
    fireEvent(box, 'change');
    assert.equal(ui.gs.dailySubModules.slots, false);
    assert.equal(ui.gs.dailyModuleRates.slots, 1, '关闭绝不清空已设概率');
    assert.equal(range.disabled, true, '关闭后滑块必须禁用');
    assert.equal(num.disabled, true, '关闭后数字框必须禁用');
    dispatchClick(backdrop.querySelector('[data-fd-funnel="cards"]'));
    assert.equal(ui.gs.dailySubModules.cards, true, '点卡片空白绝不关闭模块');
  } finally {
    ui.dom.restore();
  }
});

test('P4-24b 工作台：兼容抢话预设开关读写 allowPlayerImpersonation', async () => {
  const ui = await bootUiHarness();
  try {
    ui.workbench.open('rules');
    const backdrop = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    const box = backdrop.querySelector('#fd_allow_impersonation');
    assert.ok(box, '导演规则第一屏必须保留「兼容抢话预设」开关');
    assert.ok(!box.checked, '默认关闭，旧存档行为不变');
    box.checked = true;
    fireEvent(box, 'change');
    assert.equal(ui.gs.allowPlayerImpersonation, true, '勾选必须写入 allowPlayerImpersonation');
    box.checked = false;
    fireEvent(box, 'change');
    assert.equal(ui.gs.allowPlayerImpersonation, false, '取消勾选必须写回 false');
  } finally {
    ui.dom.restore();
  }
});

test('P4-24c 题材安全锁：矩阵点击不改权重、锁单可自定义、恢复默认 R18', async () => {
  const ui = await bootUiHarness();
  try {
    const panel = openMicroPanel(ui);
    const edge = () => panel.querySelector('[data-fd-mod="edge_tease"]');
    assert.ok(edge().classList.contains('fd-theme-locked'), '默认锁单含擦边：必须灰显');
    assert.ok(edge().querySelector('.fd-theme-lock'), '被锁格子必须挂小锁角标');
    const before = ui.cs.blocks.edge_tease;
    dispatchClick(edge());
    assert.equal(ui.cs.blocks.edge_tease, before, '被锁格子点击绝不改原权重');

    dispatchClick(panel.querySelector('[data-fd-lock-toggle]'));
    assert.equal(ui.gs.moduleLockEnabled, false, '点击锁胶囊必须切换总开关');
    dispatchClick(edge());
    assert.notEqual(ui.cs.blocks.edge_tease, before, '解锁后点击才生效');

    ui.workbench.open('lock');
    const backdrop = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    assert.ok(backdrop.querySelector('#fd_module_lock_section'), '⚙ 必须直达锁配置区');
    const chip = backdrop.querySelector('[data-fd-lock-mod="crisis_eerie"]');
    assert.ok(chip, '24 题材锁单芯片必须齐全');
    assert.equal(chip.getAttribute('checked'), null, '默认不锁惊悚');
    chip.checked = true;
    fireEvent(chip, 'change');
    assert.ok(ui.gs.lockedModuleIds.includes('crisis_eerie'), '勾选必须写入锁单');
    assert.match(backdrop.querySelector('#fd_lock_count').textContent, /已锁 3 \/ 24/);

    dispatchClick(backdrop.querySelector('#fd_lock_restore_default'));
    assert.deepEqual(ui.gs.lockedModuleIds, ['edge_tease', 'nsfw_play'], '恢复默认 R18 必须复位锁单');
    assert.equal(ui.gs.moduleLockEnabled, true, '恢复默认同时重新开启锁');
  } finally {
    ui.microPanel.close();
    ui.workbench.close();
    await tick(5);
    ui.dom.restore();
  }
});

test('P4-25 工作台：故事链区无重复节数项，保留幕间与迷雾；决策模型提供时机接管开关', async () => {
  const ui = await bootUiHarness();
  try {
    ui.workbench.open('rules');
    const backdrop = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    assert.equal(backdrop.querySelector('#fd_arc_beat_count'), null, '节数只在起链卡自定义里选');
    assert.equal(backdrop.querySelector('[data-fd-beat-quick]'), null);
    assert.ok(backdrop.querySelector('#fd_arc_intermission'), '必须保留幕间休整');
    assert.ok(backdrop.querySelector('#fd_arc_fog_capsule'), '必须保留顶栏迷雾');

    ui.workbench.open('decision');
    const enable = backdrop.querySelector('#fd_enable_decision');
    if (enable) dispatchClick(enable);
    assert.ok(backdrop.querySelector('#fd_decision_controls_trigger'), '必须有「由决策模型判断插话时机」');
    assert.notEqual(backdrop.querySelector('#fd_decision_controls_trigger').getAttribute('checked'), null, '默认开启');
    const box = backdrop.querySelector('#fd_decision_controls_trigger');
    box.checked = false;
    fireEvent(box, 'change');
    assert.equal(ui.gs.decisionControlsTrigger, false, '关闭必须落盘');
  } finally {
    ui.dom.restore();
  }
});

test('P4-26 剧本大纲：标题更名、时间轴待演节点击展开、添加一节入口', async () => {
  const ui = await bootUiHarness({ withArc: true });
  try {
    ui.arcReview.open();
    let backdrop = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    assert.ok(backdrop.innerHTML.includes('剧本大纲'), '标题必须更名为剧本大纲');
    assert.ok(!backdrop.innerHTML.includes('审稿室'), '不得残留审稿室字样');
    assert.ok(backdrop.querySelector('#fd_add_beat').textContent.includes('添加一节'));
    assert.ok(backdrop.querySelector('#fd_review_normalize'), '保存校准必须保留');

    dispatchClick(backdrop.querySelector('[data-fd-reveal-node="1"]'));
    backdrop = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    assert.ok(backdrop.querySelector('[data-fd-edit-goal="1"]'), '揭开后必须自动展开可编辑');
    assert.ok(backdrop.querySelector('[data-fd-ai-node="1"]'), '待演节必须有单节生成图标');
    assert.ok(backdrop.querySelector('[data-fd-delete-node="1"]'), '待演节必须有删除图标');
  } finally {
    ui.dom.restore();
  }
});

test('P4-27 创意工坊：516 卡全量可浏览，可按第 18 模块筛选', async () => {
  const ui = await bootUiHarness();
  try {
    ui.workbench.open('cards');
    const backdrop = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    assert.equal(backdrop.querySelectorAll('[data-fd-card-row]').length, 516, '24 模块 516 卡必须全量渲染');
    // 4 大分组筛选：只按域过滤，切回「全部分组」后不影响后续模块筛选。
    const domainFilter = backdrop.querySelector('#fd_card_domain_filter');
    assert.ok(domainFilter, '必须有 4 大分组筛选');
    const worldCards = (await loadBaseData()).singleTurnPool.modules
      .filter((m) => (m.domains || []).includes('world'))
      .reduce((sum, m) => sum + m.cards.length, 0);
    domainFilter.value = 'world';
    fireEvent(domainFilter, 'change');
    assert.equal(backdrop.querySelectorAll('[data-fd-card-row]').length, worldCards, '世界与危机分组必须只剩本域卡片');
    const resetFilter = backdrop.querySelector('#fd_card_domain_filter');
    resetFilter.value = 'ALL';
    fireEvent(resetFilter, 'change');
    assert.equal(backdrop.querySelectorAll('[data-fd-card-row]').length, 516, '切回全部分组必须恢复 516 卡');
    const filter = backdrop.querySelector('#fd_card_filter');
    const options = [...filter.querySelectorAll('option')].map((o) => o.getAttribute('value'));
    assert.ok(options.includes('banter_turn'), '模块筛选必须包含纯对话拐点');
    filter.value = 'banter_turn';
    fireEvent(filter, 'change');
    assert.equal(backdrop.querySelectorAll('[data-fd-card-row]').length, 24, '筛选后只剩 24 张纯对话卡');
  } finally {
    ui.dom.restore();
  }
});

// ===================== v1.1.0 增量：日常 5+1 引擎 / 题材池 / 命运骰双轨 =====================

test('P4-28 日常 Tab：总阀滑块在 6 卡正上方，6 卡自包含且无共享调参栏', async () => {
  const ui = await bootUiHarness();
  try {
    const panel = openMicroPanel(ui);
    assert.equal(panel.querySelector('.fd-next-preview'), null, '无瞬态标签时状态栏必须整行隐藏');
    const cards = [...panel.querySelectorAll('[data-fd-subengine]')];
    assert.equal(cards.length, 6, '必须是 6 个模块同一套卡片');
    assert.equal(panel.querySelector('#fd_rate_focus'), null, '共享底部调参栏必须彻底移除');
    assert.equal(panel.querySelectorAll('[data-fd-rate-delta]').length, 0, '不得残留 -5%/+5%');
    assert.equal(panel.querySelectorAll('[data-fd-rate-step]').length, 0, '不得残留点击自增的概率胶囊');
    assert.equal(panel.querySelectorAll('[data-fd-engine-share]').length, 0, '不得再有「实际 XX%」徽章');
    assert.ok(!panel.innerHTML.includes('三层漏斗'), '不得再出现三层漏斗文案');
    // 总阀必须在 6 张玩法卡正上方（DOM 先后顺序）。
    const html = panel.innerHTML;
    assert.ok(html.indexOf('id="fd_trigger_rate"') >= 0, '必须渲染总阀滑块');
    assert.ok(html.indexOf('id="fd_trigger_rate"') < html.indexOf('data-fd-subengine="cards"'), '总阀必须位于 6 卡正上方');
    assert.ok(panel.querySelector('#fd_trigger_rate').getAttribute('step') === '1', '总阀必须 step=1');
    assert.ok(panel.querySelector('#fd_trigger_rate_num'), '总阀必须有可输入数字框');
    const text = panel.textContent;
    for (const sub of ['按题材抽一条写好的小事', '现拼「起因→转折→余韵」骨架', '丢两个反差词让 AI 自由发挥', '突然制造画风反差打破平淡', '埋个细节，隔 3~6 轮再接回', '给 AI 立规矩，治说教与圆场']) {
      assert.ok(text.includes(sub), `缺少常驻副标：${sub}`);
    }
    for (const key of ['cards', 'slots', 'furnace', 'contrast', 'foreshadowing', 'negativeConstraints']) {
      assert.ok(panel.querySelector(`[data-fd-engine-toggle="${key}"]`), `缺独立 Toggle ${key}`);
      const range = panel.querySelector(`[data-fd-engine-range="${key}"]`);
      assert.ok(range, `缺内嵌滑块 ${key}`);
      assert.equal(range.getAttribute('step'), '1', `${key} 必须 step=1`);
      assert.ok(panel.querySelector(`[data-fd-engine-num="${key}"]`), `缺数字框 ${key}`);
    }

    // 点卡片空白：绝不切换开关。
    dispatchClick(panel.querySelector('[data-fd-subengine="contrast"]'));
    assert.equal(ui.gs.dailySubModules.contrast, true, '点卡片空白绝不误触关闭');

    // Toggle 才是唯一启停入口；关闭后禁用本行输入但保留权重。
    const box = panel.querySelector('[data-fd-engine-toggle="contrast"]');
    box.checked = false;
    fireEvent(box, 'change');
    assert.equal(ui.gs.dailySubModules.contrast, false);
    const range = panel.querySelector('[data-fd-engine-range="contrast"]');
    assert.equal(range.disabled, true);
    box.checked = true;
    fireEvent(box, 'change');
    assert.equal(range.disabled, false);

    // 总阀：input 只同步数字框，不落盘；change 才提交。
    let saves = 0;
    ui.host.saveSettingsDebounced = () => { saves += 1; };
    const trig = panel.querySelector('#fd_trigger_rate');
    const trigNum = panel.querySelector('#fd_trigger_rate_num');
    trig.value = '42';
    fireEvent(trig, 'input');
    assert.equal(trigNum.value, '42');
    assert.equal(saves, 0, '总阀 input 期间绝不落盘');
    assert.equal(ui.gs.triggerRate, 70, '总阀 input 期间绝不写设置');
    fireEvent(trig, 'change');
    assert.equal(ui.gs.triggerRate, 42);
    assert.equal(saves, 1);

    // 玩法滑块 input 只更新同行数字框，不落盘；change 才提交。
    const num = panel.querySelector('[data-fd-engine-num="contrast"]');
    saves = 0;
    range.value = '42';
    fireEvent(range, 'input');
    assert.equal(num.value, '42');
    assert.equal(saves, 0, 'input 期间绝不落盘');
    assert.equal(ui.gs.dailyModuleRates.contrast, 0.15, 'input 期间绝不写设置');
    fireEvent(range, 'change');
    assert.equal(ui.gs.dailyModuleRates.contrast, 0.42);
    assert.equal(saves, 1);

    for (const key of ['cards', 'slots', 'furnace', 'contrast', 'foreshadowing', 'negativeConstraints']) {
      const b = panel.querySelector(`[data-fd-engine-toggle="${key}"]`);
      if (b.getAttribute('checked') !== null) {
        b.checked = false;
        fireEvent(b, 'change');
      }
    }
    assert.ok(panel.querySelector('#fd_daily_restore_recommended'), '6 模块全关必须给一键恢复');
    dispatchClick(panel.querySelector('#fd_daily_restore_recommended'));
    assert.ok(Object.values(ui.gs.dailySubModules).every(Boolean), '恢复默认必须全开');
  } finally {
    ui.microPanel.close();
    await tick(5);
    ui.dom.restore();
  }
});

test('P4-29 题材权重池：4×6 分组矩阵 24 标签、三态可读、×2/×3 徽章、无神秘小圆点', async () => {
  const ui = await bootUiHarness();
  try {
    const panel = openMicroPanel(ui);
    const pool = panel.querySelector('#fd_theme_pool');
    assert.ok(pool, '必须有题材权重池');
    assert.equal(pool.querySelectorAll('[data-fd-group]').length, 4, '必须 4 个语义分组');
    for (const group of [...pool.querySelectorAll('[data-fd-group]')]) {
      assert.equal(group.querySelectorAll('[data-fd-mod]').length, 6, `${group.getAttribute('data-fd-group')} 必须固定 6 格`);
    }
    assert.equal(pool.querySelectorAll('[data-fd-mod]').length, 24, '必须 24 个题材标签');
    assert.equal(pool.querySelectorAll('.fd-random-dot').length, 0, '必须移除神秘小圆点');

    const chip = () => panel.querySelector('[data-fd-mod="life_friction"]');
    assert.equal(chip().getAttribute('data-fd-state'), 'x1');
    dispatchClick(chip());
    assert.equal(chip().getAttribute('data-fd-state'), 'x2');
    assert.equal(chip().querySelector('[data-fd-x2]').textContent, '×2');
    dispatchClick(chip().querySelector('[data-fd-x2]'));
    assert.equal(chip().getAttribute('data-fd-state'), 'x3');
    assert.equal(chip().querySelector('[data-fd-x2]').textContent, '×3');
  } finally {
    ui.microPanel.close();
    await tick(5);
    ui.dom.restore();
  }
});

test('P4-29d 分组一键微操：全开 / 全关只动本组 6 个模块，其余 18 格纹丝不动', async () => {
  const ui = await bootUiHarness();
  try {
    const panel = openMicroPanel(ui);
    const groupEl = (domain) => panel.querySelector(`[data-fd-group="${domain}"]`);
    const groupIds = new Set([...groupEl('world').querySelectorAll('[data-fd-mod]')].map((c) => c.getAttribute('data-fd-mod')));
    const groupState = () => [...groupEl('world').querySelectorAll('[data-fd-mod]')]
      .map((c) => [c.getAttribute('data-fd-mod'), c.getAttribute('data-fd-state')]);
    const others = () => [...panel.querySelectorAll('[data-fd-mod]')]
      .filter((c) => !groupIds.has(c.getAttribute('data-fd-mod')))
      .map((c) => `${c.getAttribute('data-fd-mod')}:${c.getAttribute('data-fd-state')}`);

    dispatchClick(panel.querySelector('[data-fd-group-clear="world"]'));
    assert.ok(groupState().every(([, state]) => state === 'off'), '全关必须清空本组');

    const beforeOthers = others();
    dispatchClick(panel.querySelector('[data-fd-group-fill="world"]'));
    const filled = groupState();
    assert.equal(filled.length, 6);
    for (const [id, state] of filled) {
      const adult = ['edge_tease', 'nsfw_play'].includes(id);
      assert.equal(state, adult ? 'off' : 'x1', `${id} 应 ${adult ? '保持关闭' : '×1'}`);
    }
    assert.deepEqual(others(), beforeOthers, '其余 18 格绝不能被波及');
  } finally {
    ui.microPanel.close();
    await tick(5);
    ui.dom.restore();
  }
});

test('P4-29b 单击必生效：未按住时的 pointermove 绝不吞掉下一次点击（首击失灵回归）', async () => {
  const ui = await bootUiHarness();
  try {
    const panel = openMicroPanel(ui);
    const chip = () => panel.querySelector('[data-fd-mod="life_friction"]');
    assert.equal(chip().getAttribute('data-fd-state'), 'x1');

    // 鼠标扫过标签（没有按住）：旧实现会在这里把 moved 置脏，下一次 click 被守卫吞掉。
    dispatchPointer(chip(), 'pointermove', { clientX: 400, clientY: 400 });
    dispatchClick(chip());
    assert.equal(chip().getAttribute('data-fd-state'), 'x2', '第一次点击就必须完成 0→1 之外的递进');

    // 完整的按下-移动-抬起序列：短距离轻移也不得吞点击。
    dispatchPointer(chip(), 'pointerdown', { clientX: 10, clientY: 10 });
    dispatchPointer(chip(), 'pointermove', { clientX: 12, clientY: 11 });
    dispatchPointer(chip(), 'pointerup', { clientX: 12, clientY: 11 });
    dispatchClick(chip());
    assert.equal(chip().getAttribute('data-fd-state'), 'x3');

    // 真正的滑动（>8px）仍然必须让位给滚动，不触发点击。
    const before = chip().getAttribute('data-fd-state');
    dispatchPointer(chip(), 'pointerdown', { clientX: 10, clientY: 10 });
    dispatchPointer(chip(), 'pointermove', { clientX: 10, clientY: 80 });
    dispatchPointer(chip(), 'pointerup', { clientX: 10, clientY: 80 });
    dispatchClick(chip());
    assert.equal(chip().getAttribute('data-fd-state'), before, '滑动后的那次 click 必须被吞掉');
  } finally {
    ui.microPanel.close();
    await tick(5);
    ui.dom.restore();
  }
});

test('P4-29c 全随机 = 透明批量赋值：题材锁开时锁单内原权重不动，锁关后 24 项全 ×1', async () => {
  const ui = await bootUiHarness();
  try {
    const panel = openMicroPanel(ui);
    const states = () => [...panel.querySelectorAll('[data-fd-mod]')].map((c) => [c.getAttribute('data-fd-mod'), c.getAttribute('data-fd-state')]);
    assert.equal(ui.gs.moduleLockEnabled, true);
    const before = Object.fromEntries(states());

    dispatchClick(panel.querySelector('[data-fd-preset="random_all"]'));
    const locked = Object.fromEntries(states());
    for (const [id, state] of Object.entries(locked)) {
      assert.equal(
        state,
        ['edge_tease', 'nsfw_play'].includes(id) ? before[id] : 'x1',
        `题材锁开时 ${id} 必须保持原权重或置 ×1`,
      );
    }
    assert.match(panel.querySelector('.fd-theme-pool-title').textContent, /生效 22\/24/, '摘要必须反映真实生效数');

    dispatchClick(panel.querySelector('[data-fd-lock-toggle]'));
    assert.equal(ui.gs.moduleLockEnabled, false);
    dispatchClick(panel.querySelector('[data-fd-preset="random_all"]'));
    for (const [id, state] of Object.entries(Object.fromEntries(states()))) {
      assert.equal(state, 'x1', `题材锁关时 ${id} 必须 ×1`);
    }
    assert.match(panel.querySelector('.fd-theme-pool-title').textContent, /生效 24\/24/);
  } finally {
    ui.microPanel.close();
    await tick(5);
    ui.dom.restore();
  }
});

test('P4-30 命运骰 Tab：双卡片、4 难度等宽、风味可换行、事件骰零风味', async () => {
  const ui = await bootUiHarness();
  try {
    ui.microPanel.open(ui.statusBadge.getAnchorElement(), 'dice');
    let panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
    const playerCard = () => panel.querySelector('[data-fd-dice-card="player"]');
    const eventCard = () => panel.querySelector('[data-fd-dice-card="event"]');
    assert.ok(playerCard() && eventCard(), '必须双卡片');
    assert.equal(playerCard().querySelectorAll('[data-fd-dice-difficulty]').length, 4, '玩家骰 4 级难度');
    assert.ok(playerCard().querySelectorAll('[data-fd-flavor]').length >= 5, '玩家骰必须有风味胶囊');
    assert.ok(playerCard().querySelector('#fd_dice_diy'), '必须有 DIY 入口');
    assert.equal(eventCard().querySelectorAll('[data-fd-flavor]').length, 0, '事件骰恒定通用，绝不显示风味');

    dispatchClick(eventCard().querySelector('#fd_event_dice_enable'));
    await tick(10);
    panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
    assert.equal(ui.gs.dice.eventDiceEnabled, true);
    assert.equal(eventCard().querySelectorAll('[data-fd-event-difficulty]').length, 4, '事件骰独立 4 级难度');

    dispatchClick(playerCard().querySelector('[data-fd-dice-difficulty="brutal"]'));
    await tick(10);
    panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
    assert.equal(ui.gs.dice.playerDiceDifficulty, 'brutal');
    assert.equal(ui.gs.dice.eventDiceDifficulty, 'standard', '玩家难度绝不联动事件难度');
  } finally {
    ui.microPanel.close();
    await tick(5);
    ui.dom.restore();
  }
});

test('P4-31 一键定调只联动玩家骰风味，绝不覆盖已选难度', async () => {
  const ui = await bootUiHarness();
  try {
    ui.gs.dice.playerDiceDifficulty = 'brutal';
    ui.gs.dice.eventDiceDifficulty = 'easy';
    const panel = openMicroPanel(ui);
    dispatchClick(panel.querySelector('[data-fd-preset="romance"]'));
    assert.equal(ui.gs.dice.playerDiceFlavor, 'romance_sweet', '暧昧预设必须联动恋爱风味');
    assert.equal(ui.gs.dice.playerDiceDifficulty, 'brutal', '绝不覆盖玩家难度');
    assert.equal(ui.gs.dice.eventDiceDifficulty, 'easy', '绝不覆盖事件难度');
  } finally {
    ui.microPanel.close();
    await tick(5);
    ui.dom.restore();
  }
});

test('P4-32 顶栏骰子双轨：玩家 / 事件各自独立启停，关闭轨自动收窄', async () => {
  const ui = await bootUiHarness();
  try {
    const controls = ui.dom.document.querySelectorAll('.fd-mes-controls')[0];
    const diceGroup = controls.querySelector('.fd-mes-dice');
    const switches = diceGroup.querySelectorAll('.fd-mes-switch');
    assert.equal(switches.length, 2, '必须是玩家 + 事件两段开关');

    dispatchClick(switches[0]);
    await tick(10);
    assert.equal(ui.gs.dice.playerDiceEnabled, false, '玩家轨独立关闭');
    assert.equal(ui.gs.dice.eventDiceEnabled, false, '不得误伤事件轨');
    ui.refresh();
    const views = diceGroup.querySelectorAll('.fd-mes-view');
    assert.ok(views[0].classList.contains('fd-mes-track-off'), '关闭轨必须收窄');

    dispatchClick(switches[1]);
    await tick(10);
    assert.equal(ui.gs.dice.eventDiceEnabled, true, '事件轨独立开启');
    ui.refresh();
    assert.ok(diceGroup.querySelectorAll('.fd-mes-view')[1].textContent.includes('🌍'));
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});

// ===================== v1.2.0：AI 楼层限定 / 悬浮窗 / 小魔棒入口 =====================

test('E2E-9 楼层胶囊只挂最新可见 AI 楼层：User / 系统 / 隐藏楼层 0 残留', async () => {
  const ui = await bootUiHarness();
  try {
    ui.dom.chatEl.appendChild(createMesElement(1, { isUser: true }));
    ui.dom.chatEl.appendChild(createMesElement(2, { isSystem: true }));
    ui.dom.chatEl.appendChild(createMesElement(3, { hidden: true }));
    ui.refresh();

    assert.equal(ui.dom.document.querySelectorAll('.fd-mes-controls').length, 1, '只允许一条楼层控制条');
    const aiFloor = ui.dom.chatEl.querySelectorAll('.mes')[0];
    assert.equal(aiFloor.querySelectorAll('.fd-mes-controls').length, 1, '必须挂在最新可见 AI 楼层');
    for (const id of [1, 2, 3]) {
      const floor = ui.dom.chatEl.querySelectorAll('.mes').find((m) => m.getAttribute('mesid') === String(id));
      assert.equal(floor.querySelectorAll('.fd-mes-controls').length, 0, `楼层 ${id} 不得残留控制条`);
    }

    // 只剩 User 楼层：绝不下沉挂载，由小魔棒 / 悬浮窗承接。
    for (const mes of ui.dom.chatEl.querySelectorAll('.mes')) mes.remove();
    ui.dom.chatEl.appendChild(createMesElement(4, { isUser: true }));
    ui.refresh();
    assert.equal(ui.dom.document.querySelectorAll('.fd-mes-controls').length, 0, '0 条 AI 楼层时必须完全不挂');
  } finally {
    ui.dom.restore();
  }
});

test('FLOAT-1 syncDisplayMode 原子切换：大面板永远是临时弹层，floor / wand_only 强制销毁悬浮根', async () => {
  const ui = await bootUiHarness();
  try {
    const floatEntry = ui.dom.document.querySelector('#chat .fd-mes-controls .fd-mes-float-entry');
    assert.ok(floatEntry, '顶栏最左侧必须提供悬浮窗入口');
    assert.equal(floatEntry.parentElement.children[0], floatEntry, '悬浮窗入口必须位于顶栏最左侧');
    dispatchClick(floatEntry);
    assert.equal(ui.gs.uiDisplayMode, 'floating', '点最左入口必须切到悬浮窗');
    let root = ui.dom.document.querySelector('#fd-floating-root');
    const mini = ui.dom.document.querySelector('#fd-floating-minibar');
    assert.ok(root && mini, 'floating 形态必须渲染常驻悬浮层');
    assert.equal(ui.microPanel.isOpen(), false, '切到 floating 绝不自动展开 L1 大面板');
    assert.equal(ui.dom.document.querySelectorAll('#fd-floating-root .fd-l1-tabs').length, 0, '常驻层绝不含 Tab');
    assert.equal(ui.dom.document.querySelectorAll('.fd-mes-controls').length, 0, 'floating 形态 #chat 内不得保留楼层胶囊');

    // 点胶囊文字才临时弹出 L1；打开时悬浮层让位，✕ 关闭后立即恢复。
    dispatchClick(mini.querySelector('.fd-mes-daily .fd-mes-view'));
    assert.equal(ui.microPanel.isOpen(), true, '胶囊文字必须打开对应 Tab');
    assert.equal(root.style.display, 'none', 'L1 打开时悬浮层必须让位');
    dispatchClick(ui.dom.document.querySelector('.fd-micro-panel #fd_panel_close'));
    assert.equal(ui.microPanel.isOpen(), false, '标题栏 ✕ 必须关闭 L1');
    assert.notEqual(root.style.display, 'none', 'L1 关闭后悬浮层必须恢复');

    // 切回 floor：悬浮根彻底 remove，L1 关闭，楼层胶囊恢复。
    dispatchClick(mini.querySelector('#fd-floating-pin-desktop'));
    assert.equal(ui.gs.uiDisplayMode, 'floor');
    assert.equal(ui.dom.document.querySelector('#fd-floating-root'), null, 'floor 后悬浮根必须彻底销毁');
    assert.equal(ui.microPanel.isOpen(), false);
    assert.equal(ui.dom.document.querySelectorAll('.fd-mes-controls').length, 1);

    // wand_only：悬浮根与楼层胶囊同时为 0，入口强制保留。
    ui.setDisplayMode('wand_only');
    ui.gs.showWandEntry = false;
    ui.wandMenuEntry.ensureMounted();
    assert.equal(ui.dom.document.querySelector('#fd-floating-root'), null);
    assert.equal(ui.dom.document.querySelectorAll('.fd-mes-controls').length, 0);
    assert.equal(ui.dom.extensionsMenu.querySelectorAll('#fd-wand-entry').length, 1, 'wand_only 必须强制保留小魔棒入口');
  } finally {
    ui.floatingDock.destroy();
    ui.microPanel.close();
    await tick(5);
    ui.dom.restore();
  }
});

test('FLOAT-2 电脑迷你条连点：手抽 / 取消原地生效，绝不弹出 L1', async () => {
  const ui = await bootUiHarness();
  try {
    ui.setDisplayMode('floating');
    const mini = ui.dom.document.querySelector('#fd-floating-minibar');
    const diceGroup = mini.querySelector('.fd-mes-dice');
    dispatchClick(diceGroup.querySelector('.fd-mes-roll'));
    await tick(20);
    assert.ok(ui.lifecycle.getArmedRoll(), '悬浮条手抽必须真实写入挂起槽');
    assert.equal(ui.microPanel.isOpen(), false, '手抽绝不弹出 L1');
    assert.notEqual(diceGroup.querySelector('.fd-mes-cancel').style.display, 'none', '挂起后取消键必须出现');

    dispatchClick(diceGroup.querySelector('.fd-mes-cancel'));
    await tick(20);
    assert.equal(ui.lifecycle.getArmedRoll(), null, '悬浮条取消必须清空挂起槽');

    const dailyGroup = mini.querySelector('.fd-mes-daily');
    dispatchClick(dailyGroup.querySelector('.fd-mes-roll'));
    await tick(80);
    assert.ok(ui.lifecycle.getArmedDailyCue(), '日常手抽必须生效');
    assert.equal(ui.microPanel.isOpen(), false, '日常手抽绝不弹出 L1');
    dispatchClick(dailyGroup.querySelector('.fd-mes-cancel'));
    await tick(20);
    assert.equal(ui.lifecycle.getArmedDailyCue(), null);
  } finally {
    ui.floatingDock.destroy();
    ui.microPanel.close();
    await tick(5);
    ui.dom.restore();
  }
});

test('FLOAT-1b 微面板 🫧/📌 一键互切：切换形态立即关闭 L1 并原子清理悬浮层', async () => {
  const ui = await bootUiHarness();
  try {
    ui.setDisplayMode('floating');
    dispatchClick(ui.dom.document.querySelector('#fd-floating-minibar .fd-mes-daily .fd-mes-view'));
    let panel = ui.dom.document.querySelectorAll('.fd-micro-panel')[0];
    assert.equal(panel.querySelector('#fd_btn_display_mode').textContent, '📌', 'floating 时显示 📌');
    dispatchClick(panel.querySelector('#fd_btn_display_mode'));
    assert.equal(ui.gs.uiDisplayMode, 'floor');
    assert.equal(ui.microPanel.isOpen(), false, '切换形态必须立即关闭 L1');
    assert.equal(ui.dom.document.querySelector('#fd-floating-root'), null, '切回 floor 必须销毁悬浮根');
    assert.equal(ui.dom.document.querySelectorAll('.fd-mes-controls').length, 1, '楼层胶囊必须恢复');

    dispatchClick(ui.dom.document.querySelector('#chat .fd-mes-daily .fd-mes-view'));
    panel = ui.dom.document.querySelectorAll('.fd-micro-panel')[0];
    assert.equal(panel.querySelector('#fd_btn_display_mode').textContent, '🫧', 'floor 时显示 🫧');
    dispatchClick(panel.querySelector('#fd_btn_display_mode'));
    assert.equal(ui.gs.uiDisplayMode, 'floating');
    assert.equal(ui.microPanel.isOpen(), false, '切到 floating 也必须关闭 L1');
    assert.ok(ui.dom.document.querySelector('#fd-floating-root'));
    assert.equal(ui.dom.document.querySelectorAll('.fd-mes-controls').length, 0);
  } finally {
    ui.floatingDock.destroy();
    ui.microPanel.close();
    await tick(5);
    ui.dom.restore();
  }
});

test('FLOAT-3 电脑迷你条真实拖拽：handle pointerdown → move(+180,+120) → up 持久化 xRatio/yRatio', async () => {
  const ui = await bootUiHarness();
  try {
    ui.setDisplayMode('floating');
    const root = ui.dom.document.querySelector('#fd-floating-root');
    const handle = ui.dom.document.querySelector('#fd-floating-drag-handle');
    const beforeLeft = Number.parseInt(root.style.left, 10);
    const beforeTop = Number.parseInt(root.style.top, 10);

    dispatchPointer(handle, 'pointerdown', { clientX: 500, clientY: 300 });
    dispatchPointer(root, 'pointermove', { clientX: 680, clientY: 420 });
    dispatchPointer(root, 'pointerup', { clientX: 680, clientY: 420 });

    const afterLeft = Number.parseInt(root.style.left, 10);
    const afterTop = Number.parseInt(root.style.top, 10);
    assert.equal(afterLeft - beforeLeft, 180, '横向必须真实跟手移动 180px');
    assert.equal(afterTop - beforeTop, 120, '纵向必须真实跟手移动 120px');
    assert.ok(ui.gs.floatingPos.xRatio > 0.9, '桌面端必须持久化 xRatio');
    assert.ok(ui.gs.floatingPos.yRatio > 0.4 && ui.gs.floatingPos.yRatio < 0.6, '桌面端必须持久化 yRatio');
    assert.equal(ui.microPanel.isOpen(), false, '拖拽绝不能误弹 L1');
  } finally {
    ui.floatingDock.destroy();
    ui.microPanel.close();
    await tick(5);
    ui.dom.restore();
  }
});

test('FLOAT-4 手机浮球：40px 贴边、跨中线拖拽磁吸、轻控态无 Tab、✕ 关闭回球', async () => {
  const ui = await bootUiHarness();
  try {
    globalThis.window.innerWidth = 375;
    globalThis.window.innerHeight = 667;
    ui.setDisplayMode('floating');
    const root = ui.dom.document.querySelector('#fd-floating-root');
    const orb = ui.dom.document.querySelector('#fd-floating-orb');
    assert.notEqual(orb.style.display, 'none', '手机端默认必须是贴边球');
    assert.equal(ui.dom.document.querySelector('#fd-floating-minibar').style.display, 'none');

    dispatchPointer(orb, 'pointerdown', { clientX: 330, clientY: 220 });
    dispatchPointer(root, 'pointermove', { clientX: 30, clientY: 300 });
    dispatchPointer(root, 'pointerup', { clientX: 30, clientY: 300 });
    assert.equal(ui.gs.floatingPos.edge, 'left', '跨中线后必须磁吸另一侧');
    assert.equal(root.style.left, '8px', '左磁吸必须落在 8px 安全边距');

    // 拖拽后的合成 click 被抑制。
    dispatchClick(orb);
    assert.equal(ui.floatingDock.isExpanded(), false);

    await tick(360);
    dispatchClick(orb);
    assert.equal(ui.floatingDock.isExpanded(), true, '单点浮球必须展开轻控条');
    const mini = ui.dom.document.querySelector('#fd-floating-minibar');
    assert.notEqual(mini.style.display, 'none');
    assert.equal(mini.querySelectorAll('.fd-l1-tabs').length, 0, '轻控条绝不含 Tab');

    dispatchClick(mini.querySelector('.fd-mes-daily .fd-mes-view'));
    assert.equal(ui.microPanel.isOpen(), true, '点胶囊文字必须打开 L1 Tab 面板');
    assert.equal(root.style.display, 'none', 'L1 打开时浮球与轻控条都必须暂时隐藏');
    dispatchClick(ui.dom.document.querySelector('.fd-micro-panel #fd_panel_close'));
    assert.equal(ui.microPanel.isOpen(), false);
    assert.equal(ui.floatingDock.isExpanded(), false, '手机端关闭 L1 后必须回到贴边小球');
    assert.notEqual(orb.style.display, 'none');
  } finally {
    ui.floatingDock.destroy();
    ui.microPanel.close();
    await tick(5);
    ui.dom.restore();
  }
});

test('WAND-1 小魔棒入口：状态实时同步，点击关闭菜单并打开 L1', async () => {
  const ui = await bootUiHarness();
  try {
    ui.gs.uiDisplayMode = 'wand_only';
    ui.gs.showWandEntry = true;
    ui.refresh();
    const entry = ui.dom.extensionsMenu.querySelector('#fd-wand-entry');
    assert.ok(entry);
    assert.match(entry.textContent, /Fate & Weave/, '小魔棒入口必须使用新品牌名');
    assert.match(entry.textContent, /运行中/);

    await ui.lifecycle.stageDiceRoll({});
    ui.refresh();
    assert.match(entry.textContent, /已挂起/, '有挂起项时状态标必须实时变为已挂起');

    dispatchClick(entry);
    assert.equal(ui.dom.extensionsMenu.style.display, 'none', '点击后必须关闭扩展菜单');
    assert.equal(ui.microPanel.isOpen(), true, '点击后必须打开 L1 微面板');
  } finally {
    ui.floatingDock.destroy();
    ui.microPanel.close();
    await tick(5);
    ui.dom.restore();
  }
});

test('PANEL-1 无锚点定位：水平居中、顶部安全区且 maxHeight 收敛到底边内', async () => {
  const ui = await bootUiHarness();
  try {
    globalThis.window.innerWidth = 375;
    globalThis.window.innerHeight = 667;
    ui.microPanel.open(null, 'vibe');
    const panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
    assert.equal(panel.style.top, '8px', '无锚点必须贴顶部安全区');
    assert.equal(panel.style.bottom, 'auto', '绝不写 bottom');
    assert.equal(panel.style.maxHeight, '647px', 'maxHeight 必须收敛到视口内');
    assert.ok(Number.parseInt(panel.style.left, 10) > 0, '必须写入水平居中 left');
  } finally {
    ui.microPanel.close();
    await tick(5);
    ui.dom.restore();
  }
});

test('TIP-1 手机轻提示：<=640px + floor 才出现，一键切换后永久隐藏', async () => {
  const ui = await bootUiHarness();
  try {
    globalThis.window.innerWidth = 375;
    ui.gs.uiDisplayMode = 'floor';
    ui.gs.mobileFloatTipDismissed = false;
    ui.microPanel.open(ui.statusBadge.getAnchorElement(), 'vibe');
    let panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
    let tip = panel.querySelector('#fd_mobile_float_tip');
    assert.ok(tip, '手机窄屏 + floor 必须出现一次性提示');
    assert.match(tip.textContent, /悬浮窗/);

    dispatchClick(tip.querySelector('#fd_mobile_float_tip_switch'));
    assert.equal(ui.gs.uiDisplayMode, 'floating');
    assert.equal(ui.gs.mobileFloatTipDismissed, true, '一键切换必须持久关闭提示');
    panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
    assert.equal(panel.querySelector('#fd_mobile_float_tip'), null, '切换后立即消失');

    ui.microPanel.close();
    ui.gs.uiDisplayMode = 'floor';
    ui.gs.mobileFloatTipDismissed = false;
    globalThis.window.innerWidth = 1280;
    ui.microPanel.open(ui.statusBadge.getAnchorElement(), 'vibe');
    panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
    assert.equal(panel.querySelector('#fd_mobile_float_tip'), null, '桌面端绝不渲染手机提示');
  } finally {
    ui.microPanel.close();
    await tick(5);
    ui.dom.restore();
  }
});

test('WB-UI-1 工作台「界面与入口」：三形态选择器 + 小魔棒开关，wand_only 自动锁定', async () => {
  const ui = await bootUiHarness();
  try {
    ui.workbench.open('rules');
    const backdrop = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    const section = backdrop.querySelector('#fd_ui_entry_section');
    assert.ok(section, '导演规则第一屏必须有「界面与入口」');
    assert.equal(section.querySelectorAll('[data-fd-display-mode]').length, 3, '必须提供 floor / floating / wand_only 三态');

    dispatchClick(section.querySelector('[data-fd-display-mode="floating"]'));
    assert.equal(ui.gs.uiDisplayMode, 'floating');
    assert.equal(ui.gs.showWandEntry, true, '悬浮窗形态不强制关闭小魔棒');

    const next = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    dispatchClick(next.querySelector('[data-fd-display-mode="wand_only"]'));
    assert.equal(ui.gs.uiDisplayMode, 'wand_only');
    assert.equal(ui.gs.showWandEntry, true, 'wand_only 必须自动勾选入口');
    const checkbox = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0].querySelector('#fd_show_wand_entry');
    assert.notEqual(checkbox.getAttribute('checked'), null, '入口开关必须显示为已勾选');
    assert.notEqual(checkbox.getAttribute('disabled'), null, '仅小魔棒形态必须锁定入口开关');
  } finally {
    ui.workbench.close();
    await tick(5);
    ui.dom.restore();
  }
});

test('BRAND-1 对外标题统一 Fate & Weave：微面板、工作台与剧本大纲同步', async () => {
  const ui = await bootUiHarness({ withArc: true });
  try {
    ui.microPanel.open(ui.statusBadge.getAnchorElement(), 'vibe');
    let panel = ui.dom.document.querySelectorAll('.fd-l1-panel')[0];
    assert.match(panel.querySelector('.fd-l1-status-label').textContent, /🎭 Fate & Weave/, '微面板左上角必须使用新品牌');
    ui.microPanel.close();

    ui.workbench.open('rules');
    const backdrop = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    assert.match(backdrop.querySelector('.fd-modal-title').textContent, /Fate & Weave 工作台/);
    ui.workbench.close();

    ui.arcReview.open();
    const review = ui.dom.document.querySelectorAll('.fd-modal-backdrop')[0];
    assert.match(review.querySelector('.fd-modal-title')?.textContent || review.textContent, /Fate & Weave 剧本大纲/);
    ui.arcReview.close();
  } finally {
    await tick(5);
    ui.dom.restore();
  }
});
