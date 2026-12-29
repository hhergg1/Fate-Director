import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { getGlobalSettings, getChatState } from '../src/storage.js';
import { loadBaseData, getMergedRuntimeData } from '../src/dataLoader.js';
import { createDefaultGlobalSettings, createDefaultChatState } from '../src/core/schema.js';
import { createLifecycleController } from '../src/lifecycle.js';
import { createMicroPanel, computePanelGeometry } from '../src/ui/microPanel.js';
import { createArcReviewModal } from '../src/ui/arcReviewModal.js';
import { createHandPopover } from '../src/ui/handPopover.js';
import { createNudgePopover } from '../src/ui/nudgePopover.js';
import { createPromptInspectorModal, computeInspectorGeometry } from '../src/ui/promptInspectorModal.js';
import { buildInspectorPreview, buildLastPromptView, splitPromptByHeadings, cueToSingleDecision } from '../src/ui/promptPreview.js';
import { createWorkbenchModal, resolveWorkbenchTarget, detectExternalEndpointChanges } from '../src/ui/workbenchModal.js';
import { createStatusBadge } from '../src/ui/statusBadge.js';
import { executeFdCommand } from '../src/st/slashCommands.js';
import { createSettingsDrawer, deriveRunMode } from '../src/st/drawerSettings.js';
import { composeDirectorPrompt } from '../src/promptComposer.js';
import { buildArcTurnDecision, concludeArc, ensurePendingHand, startArc, validateArcSetup } from '../src/storyArcEngine.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

// ===================== 极简可查询假 DOM（与浏览器一致的节点树 + 冒泡） =====================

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

let fakeDocument = null;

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
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.selected = false;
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
  focus() {
    if (fakeDocument) fakeDocument.activeElement = this;
  }
  blur() {
    if (fakeDocument && fakeDocument.activeElement === this) fakeDocument.activeElement = null;
  }
  select() {}
  setSelectionRange() {}
  scrollIntoView() {}
  scrollTo() {}

  set textContent(value) { this.children = []; this._text = String(value ?? ''); }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }

  set innerHTML(value) {
    this.children = [];
    this._text = '';
    parseHtmlInto(globalThis.document, this, String(value ?? ''));
  }
  get innerHTML() { return this._text + this.children.map((c) => c.outerHTML).join(''); }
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
  doc.activeElement = null;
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

function buildEvent(target, type, extra = {}) {
  const path = [];
  let node = target;
  while (node) { path.push(node); node = node.parentNode; }
  return {
    type,
    target,
    currentTarget: target,
    composedPath: () => path,
    preventDefault() {},
    stopPropagation() { this._stopped = true; },
    ...extra,
  };
}

function dispatchEvent(target, type, extra = {}) {
  const event = buildEvent(target, type, extra);
  let node = target;
  while (node) {
    for (const fn of node.listeners?.get(type) || []) fn(event);
    if (!event._stopped && typeof node.onclick === 'function') node.onclick(event);
    if (event._stopped) break;
    node = node.parentNode;
  }
  return event;
}

function dispatchClick(target) {
  assert.ok(target, 'dispatchClick: target missing');
  return dispatchEvent(target, 'click');
}

function dispatchInput(target, value) {
  assert.ok(target, 'dispatchInput: target missing');
  target.value = value;
  return dispatchEvent(target, 'input');
}

function dispatchChange(target, { value, checked } = {}) {
  assert.ok(target, 'dispatchChange: target missing');
  if (value !== undefined) target.value = value;
  if (checked !== undefined) target.checked = checked;
  return dispatchEvent(target, 'change');
}

function dispatchKeydown(target, key) {
  assert.ok(target, 'dispatchKeydown: target missing');
  return dispatchEvent(target, 'keydown', {
    key,
    keyCode: key === 'Escape' ? 27 : key === 'Enter' ? 13 : 0,
  });
}

function click(root, selector) {
  const el = selector === undefined
    ? root
    : (typeof selector === 'string' ? root.querySelector(selector) : selector);
  assert.ok(el, `缺少可点击元素：${selector ?? root}`);
  dispatchClick(el);
  return el;
}

function change(root, selector, options) {
  const el = typeof selector === 'string' ? root.querySelector(selector) : selector;
  assert.ok(el, `缺少可变更元素：${selector}`);
  dispatchChange(el, options);
  return el;
}

function setValue(root, selector, value) {
  const el = typeof selector === 'string' ? root.querySelector(selector) : selector;
  assert.ok(el, `缺少输入元素：${selector}`);
  return dispatchInput(el, value);
}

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

function createMesElement(mesId, { isUser = false } = {}) {
  const mes = new FakeElement('div');
  mes.className = 'mes';
  mes.setAttribute('mesid', String(mesId));
  mes.setAttribute('is_user', isUser ? 'true' : 'false');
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

// ===================== UI Harness =====================

async function bootUiHarness({ withArc = false, setup = null, extraThemes = false } = {}) {
  const dom = installFakeDom();
  const template = new FakeElement('div');
  template.id = 'message_template';
  template.innerHTML = '<div class="mes" mesid=""><div class="mes_block"><div class="ch_name"><div class="mes_buttons"></div></div></div></div>';
  dom.body.appendChild(template);
  const chatEl = new FakeElement('div');
  chatEl.id = 'chat';
  dom.body.appendChild(chatEl);
  chatEl.appendChild(createMesElement(0));
  const host = createMockHost();
  const gs = getGlobalSettings(host);
  const cs = getChatState(host);
  const base = await loadBaseData();
  const runtimeData = getMergedRuntimeData(base, gs);
  const lifecycle = createLifecycleController({
    host,
    getRuntimeData: async () => runtimeData,
    onStateUpdated: () => {},
  });

  let statusBadge = null;
  let arcReview = null;
  let handPopover = null;
  let nudgePopover = null;
  let promptInspector = null;
  let microPanel = null;
  let workbench = null;

  const refresh = (options = {}) => {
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
    statusBadge?.update(args);
    if (!options?.skipMicroPanel) microPanel?.render();
    arcReview?.render();
    handPopover?.refresh();
    nudgePopover?.refresh();
    promptInspector?.render();
  };

  workbench = createWorkbenchModal({
    host,
    lifecycle,
    getGlobalSettings: () => getGlobalSettings(host),
    getChatState: () => getChatState(host),
    getRuntimeData: () => runtimeData,
    rebuildRuntimeData: () => {},
    onStateChanged: refresh,
    onOverlayVisibilityChanged: () => {},
    onSetDisplayMode: () => {},
  });
  promptInspector = createPromptInspectorModal({
    host,
    getGlobalSettings: () => getGlobalSettings(host),
    getChatState: () => getChatState(host),
    getRuntimeData: () => runtimeData,
    getLastReport: () => lifecycle.getLastTurnReport(),
    getArmedDailyCue: () => lifecycle.getArmedDailyCue(),
    getArmedRoll: () => lifecycle.getArmedRoll(),
    getArmedEventRoll: () => lifecycle.getArmedEventRoll(),
    onOverlayVisibilityChanged: () => {},
  });
  handPopover = createHandPopover({
    host,
    getGlobalSettings: () => getGlobalSettings(host),
    getChatState: () => getChatState(host),
    getRuntimeData: () => runtimeData,
    getInFlight: () => lifecycle.getInFlightTurn(),
    onStateChanged: refresh,
    onOverlayVisibilityChanged: () => {},
  });
  arcReview = createArcReviewModal({
    host,
    getGlobalSettings: () => getGlobalSettings(host),
    getChatState: () => getChatState(host),
    getRuntimeData: () => runtimeData,
    getInFlight: () => lifecycle.getInFlightTurn(),
    onStateChanged: refresh,
    onOverlayVisibilityChanged: () => {},
  });
  microPanel = createMicroPanel({
    host,
    lifecycle,
    getProbe: () => ({ turnCount: 1 }),
    getGlobalSettings: () => getGlobalSettings(host),
    getChatState: () => getChatState(host),
    getRuntimeData: () => runtimeData,
    onStateChanged: refresh,
    onOpenWorkbench: (tab) => workbench.open(tab || 'rules'),
    onOpenArcReview: () => arcReview.open(),
    onOpenPromptInspector: () => promptInspector.open(),
    onOpenHandPopover: (anchor) => {
      nudgePopover?.close();
      handPopover.open(anchor);
    },
    onOverlayVisibilityChanged: () => {},
    onSetDisplayMode: () => {},
  });
  statusBadge = createStatusBadge({
    onTogglePanel: (anchor) => microPanel.toggle(anchor),
    onOpenPanelTab: (anchor, tab) => microPanel.open(anchor, tab),
    onToggleDiceAuto: async () => { await lifecycle.toggleDiceAutoEveryTurn(); refresh(); },
    onTogglePlayerDice: async () => { const enabled = lifecycle.togglePlayerDiceEnabled(); refresh(); return enabled; },
    onToggleEventDice: async () => { const enabled = lifecycle.toggleEventDiceEnabled(); refresh(); return enabled; },
    onRerollEventDice: async () => { const staged = await lifecycle.rerollTopbarEventDice(); refresh(); return staged; },
    onClearEventDice: () => { lifecycle.clearArmedEventRoll(); refresh(); },
    onRerollDice: async () => { const staged = await lifecycle.rerollTopbarDice(); refresh(); return staged; },
    onToggleDaily: async () => { await lifecycle.toggleDailyEnabled(); refresh(); },
    onToggleArc: async () => {
      const arc = getChatState(host).activeArc;
      if (arc) arc.paused = !arc.paused;
      refresh();
    },
    onManualDailyRoll: async () => { const cue = await lifecycle.armNextDailyCue({}); refresh(); return cue; },
    onCancelArmedDaily: () => { lifecycle.cancelArmedDaily(); refresh(); },
    onOpenArcPanel: (anchor) => microPanel.openLauncher(anchor),
    onClearDice: () => { lifecycle.cancelArmedRoll(); refresh(); },
    onToggleHandPopover: (anchor) => {
      nudgePopover?.close();
      handPopover.toggle(anchor);
    },
    onArcNudgeRequested: (anchor) => nudgePopover?.openFromCapsule(anchor),
    onSetDisplayMode: () => {},
  });
  nudgePopover = createNudgePopover({
    host,
    getGlobalSettings: () => getGlobalSettings(host),
    getChatState: () => getChatState(host),
    getRuntimeData: () => runtimeData,
    getInFlight: () => lifecycle.getInFlightTurn(),
    getAnchor: () => statusBadge.getArcCapsuleElement(),
    onBeforeOpen: () => handPopover.close(),
    onOpenPanel: (anchor) => microPanel.open(anchor || null, 'arc'),
    onStateChanged: refresh,
  });
  statusBadge.ensureMounted();
  refresh();
  await tick(5);

  const startArcForUi = (overrides = {}) => {
    const currentGs = getGlobalSettings(host);
    const currentCs = getChatState(host);
    const baseSetup = {
      arcGravity: '雨夜旧信里藏着未说完的告别',
      selectedThemes: [
        { id: 'M01', primary: true },
        { id: 'M24', primary: false },
        { id: 'M32', primary: false },
      ],
      skeletonId: 'sk_classic_4',
      twistEnabled: true,
      preferredTwistLifecycle: 'mid_ambush',
      endingTone: 'return_normal',
      paceMode: 'natural',
      ...(extraThemes ? { selectedThemes: [{ id: 'M01', primary: true }, { id: 'M24', primary: false }, { id: 'M32', primary: false }, { id: 'M05', primary: false }] } : {}),
      ...setup,
      ...overrides,
    };
    const arc = startArc({
      chatState: currentCs,
      globalSettings: currentGs,
      setup: baseSetup,
      lexicon: runtimeData.storyLexicon,
      rng: () => 0,
    });
    refresh();
    return arc;
  };

  if (withArc || setup) startArcForUi();

  const cleanup = () => {
    try { microPanel.close(); } catch { /* noop */ }
    try { arcReview.close(); } catch { /* noop */ }
    try { handPopover.close(); } catch { /* noop */ }
    try { nudgePopover.close(); } catch { /* noop */ }
    try { promptInspector.close(); } catch { /* noop */ }
    try { workbench.close(); } catch { /* noop */ }
    try { statusBadge.destroy?.(); } catch { /* noop */ }
    dom.restore();
  };

  return {
    dom, host, gs, cs, lifecycle, runtimeData, microPanel, arcReview, handPopover, nudgePopover, promptInspector, workbench,
    statusBadge, refresh, startArcForUi, cleanup,
  };
}

function panelRoot(ui) {
  return ui.dom.body.querySelector('.fd-l1-panel');
}

async function openArcTab(ui) {
  ui.microPanel.open(null, 'arc');
  await tick(0);
  return panelRoot(ui);
}

// ===================== 纯函数与静态门禁 =====================

test('UI-V2-1 面板/检视器几何 + 五段式切分 + 预览零副作用', async () => {
  const geo = computePanelGeometry({ viewportHeight: 667, targetTop: 40 });
  assert.ok(geo.top >= 8);
  assert.ok(geo.top + geo.maxHeight <= 667, '微面板几何不得越出视口');
  const inspector = computeInspectorGeometry({ vw: 375, vh: 667 });
  assert.equal(inspector.left, 8);
  assert.ok(inspector.top + inspector.maxHeight <= 667);
  assert.ok(inspector.width <= 367);

  const base = await loadBaseData();
  const lexicon = base.storyLexicon;
  const gs = { ...createDefaultGlobalSettings(), arcDailyValveMode: 'smart' };
  const cs = createDefaultChatState();
  cs.skeletonId = 'sk_classic_4';
  const setup = {
    arcGravity: '雨夜旧信里藏着未说完的告别',
    selectedThemes: [{ id: 'M01', primary: true }, { id: 'M24', primary: false }],
    skeletonId: 'sk_classic_4',
    twistEnabled: false,
    endingTone: 'return_normal',
    paceMode: 'natural',
  };
  const arc = startArc({ chatState: cs, globalSettings: gs, setup, lexicon, rng: () => 0 });
  ensurePendingHand(arc, lexicon, { force: true });
  assert.ok(arc.pendingHand?.primaryCard?.id, '切换态应预抽切入点牌');
  const snapshot = JSON.stringify(arc);

  const preview = buildInspectorPreview({
    chatState: cs,
    globalSettings: { ...gs, dice: { ...gs.dice, eventDiceEnabled: true, playerDiceEnabled: true } },
    runtimeData: { storyLexicon: lexicon },
    armedDailyCue: null,
    armedRoll: null,
    armedEventRoll: null,
  });
  assert.equal(preview.meta.valveMode, 'escort');
  assert.equal(preview.meta.tracks.arc, true);
  assert.equal(preview.meta.tracks.playerDice, true);
  assert.equal(preview.meta.tracks.eventDice, true);
  assert.ok(preview.fullText.includes('【玩家行动裁决】[发送时动态抽选]'), '未摇的行动骰必须是动态占位');
  assert.ok(preview.fullText.includes('【宏观主线节奏】'));
  assert.ok(preview.fullText.includes(arc.pendingHand.primaryCard.text), '预览应读取已锁手牌');
  assert.ok(preview.fullText.includes('[发送时动态抽选]'), '未摇轨道必须有动态占位');
  assert.equal(JSON.stringify(arc), snapshot, '预览零副作用：不得改动 activeArc');

  const composer = composeDirectorPrompt({
    arcDecision: buildArcTurnDecision(arc, lexicon),
    singleDecision: cueToSingleDecision({ mode: 'card', moduleId: 'M01', cardId: 'c1', title: '轻日常', cue: '一句日常', items: [{ track: 'cards', cueText: '一句日常', title: '轻日常' }] }),
    diceDecision: { roll: 55, tierLabel: '平稳', difficultyLabel: '标准', tierCue: '落子有声' },
    eventDiceDecision: { roll: 33, tierLabel: '有惊无险', difficultyLabel: '标准', tierCue: '外界起风' },
    eventDieTarget: 'both',
    valveMode: 'open',
  });
  const view = buildLastPromptView({
    status: 'injected',
    composedPrompt: composer.fullText,
    segmentsMeta: composer.meta.segmentsMeta,
    valveMode: 'open',
    eventDieTarget: 'both',
    storyHandSummary: composer.meta.storyHandSummary,
    dailySummary: composer.meta.dailySummary,
    injectSlot: { channel: 'user_tail', position: 'tail' },
    decisionXray: { mode: 'local' },
  });
  assert.ok(view.available);
  assert.equal(view.segments.length, composer.segments.length);
  for (const segment of view.segments) {
    assert.ok(segment.text.length > 0);
    assert.ok(segment.end > segment.start);
  }
  assert.equal(view.tracks.playerDice, true);
  assert.equal(view.tracks.eventDice, true);
  assert.equal(view.valveMode, 'open');

  const legacy = buildLastPromptView({ status: 'injected', rawCue: '【宏观主线节奏】旧档\n【导演守则】旧守则' });
  assert.ok(legacy.segments.length >= 2, '旧报告无 segmentsMeta 时按五段标题回退切分');
  const headings = splitPromptByHeadings('【玩家行动裁决】a\n【导演守则】b');
  assert.equal(headings.length, 2);
});

test('UI-V2-2 布局硬红线静态门禁：无 fixed 底栏、手牌气泡 ≤20px、滚动容器 pan-y', () => {
  const css = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
  const blockOf = (selector) => {
    const start = css.indexOf(selector);
    assert.ok(start >= 0, `CSS 缺少 ${selector}`);
    const open = css.indexOf('{', start);
    const close = css.indexOf('}', open);
    return css.slice(open + 1, close);
  };
  const popover = blockOf('.fd-hand-popover {');
  assert.match(popover, /position:\s*fixed/);
  assert.equal(/\bbottom\s*:/.test(popover), false, '.fd-hand-popover 不得写 bottom');
  assert.equal(/\binset\s*:/.test(popover), false, '.fd-hand-popover 不得写 inset');
  const inspector = blockOf('.fd-prompt-inspector {');
  assert.match(inspector, /position:\s*fixed/);
  assert.equal(/\bbottom\s*:/.test(inspector), false, '.fd-prompt-inspector 不得写 bottom');
  assert.equal(/\binset\s*:/.test(inspector), false, '.fd-prompt-inspector 不得写 inset');
  const emptyPill = blockOf('.fd-mes-arc .fd-hand-bubble.fd-hand-bubble-empty {');
  assert.match(emptyPill, /width:\s*auto/);
  assert.match(emptyPill, /max-width:\s*none/);
  assert.match(emptyPill, /flex:\s*0 0 auto/);
  assert.match(emptyPill, /white-space:\s*nowrap/);
  assert.match(emptyPill, /overflow:\s*visible/);
  assert.match(blockOf('.fd-hand-body {'), /touch-action:\s*pan-y/);
  assert.match(blockOf('.fd-inspector-body {'), /touch-action:\s*pan-y/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);

  const newUiFiles = [
    'src/ui/microPanel.js', 'src/ui/arcReviewModal.js', 'src/ui/handPopover.js',
    'src/ui/promptInspectorModal.js', 'src/ui/promptPreview.js', 'src/ui/statusBadge.js',
    'src/ui/capsuleKernel.js', 'src/st/slashCommands.js', 'src/st/drawerSettings.js',
  ];
  const forbidden = /AI 编剧|AI编剧|🤖 AI|重构本幕|createStoryArc|advanceArcNode|reweaveCurrentAct|arcPrompts|fd_arc_extend|\+1 轮|\+1轮/;
  for (const relative of newUiFiles) {
    const source = fs.readFileSync(path.join(ROOT, relative), 'utf8');
    const hit = source.match(forbidden);
    assert.equal(hit, null, `${relative} 残留旧故事链 AI/旧 UI 标记：${hit?.[0]}`);
  }
  const html = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8');
  assert.equal(/abortArcTasks|advanceArcNode|checkArcTimelineDrift/.test(html), false, 'index.js 不得再调用旧 AI 生命周期入口');
});

// ===================== 起幕表单 / 静态闸门 =====================

test('UI-V2-3 起幕表单：缺失闸门、主轴参考点选、题材多选、蓝图预填与骨架切换', async () => {
  const ui = await bootUiHarness();
  try {
    const panel = await openArcTab(ui);
    assert.ok(panel.querySelector('#fd_arc_gravity'), '核心主题输入框必须存在');
    assert.ok(panel.querySelector('#fd_arc_start'), '开始执导按钮必须存在');
    assert.equal(panel.querySelector('#fd_arc_start').getAttribute('aria-disabled'), 'true', '缺主题/题材/骨架时按钮必须标记 aria-disabled 且可点提示');
    assert.ok(panel.querySelector('#fd_arc_start').classList.contains('is-incomplete'), '缺项时按钮必须带 .is-incomplete');
    assert.match(panel.querySelector('#fd_arc_missing_hint').textContent, /核心主题/);
    assert.equal(panel.querySelector('.fd-mode-badge'), null, '不得保留 AI 模式切换徽章');
    assert.equal(/AI 编剧|AI编剧/.test(panel.textContent), false);

    // 主轴灵感参考池：只填表，不自动注入，不自动起链
    click(panel, '#fd_arc_gravity_refs_toggle');
    const refs = panel.querySelectorAll('[data-fd-gravity-ref]');
    assert.equal(refs.length, 3, '每次展示 3 条参考');
    const refText = refs[0].querySelector('.fd-arc-ref-group')?.nextElementSibling?.textContent
      || refs[0].textContent.replace(refs[0].querySelector('.fd-arc-ref-group')?.textContent || '', '').trim();
    click(panel, refs[0]);
    assert.ok(panel.querySelector('#fd_arc_gravity').getAttribute('value').length > 0, '点选参考必须填入主题框');
    assert.ok(panel.querySelector('#fd_arc_gravity').getAttribute('value').includes(refText.slice(0, 8)));
    assert.equal(ui.cs.activeArc, null, '点选参考不得自动起链');

    // 题材多选：搜索 + 选择 1-5 个
    click(panel, '#fd_arc_theme_picker_open');
    assert.ok(panel.querySelector('#fd_arc_theme_picker'), '题材选择弹层必须打开');
    setValue(panel, '#fd_arc_theme_search', 'M01');
    await new Promise((resolve) => setTimeout(resolve, 240));
    assert.equal(panel.querySelectorAll('[data-fd-pick-theme]').length, 1, '搜索应防抖后准确过滤题材');
    click(panel, '[data-fd-pick-theme="M01"]');
    // 清空搜索后连续选 2 个
    setValue(panel, '#fd_arc_theme_search', '');
    await new Promise((resolve) => setTimeout(resolve, 240));
    const pickable = panel.querySelectorAll('[data-fd-pick-theme]');
    const second = pickable.find((el) => el.getAttribute('data-fd-pick-theme') !== 'M01');
    click(panel, second);
    const afterTwo = panel.querySelectorAll('.fd-arc-theme-chip');
    assert.equal(afterTwo.length, 2);
    assert.ok(afterTwo[0].querySelector('[data-fd-arc-theme-star="M01"]'), '第 1 个题材芯片应为 M01（不裸露 ID 文案）');
    assert.ok(afterTwo[0].classList.contains('fd-primary'), '第 1 个题材自动带 ★ 主核');
    // 切主核
    const secondId = second.getAttribute('data-fd-pick-theme');
    click(panel, `[data-fd-arc-theme-star="${secondId}"]`);
    assert.equal(panel.querySelectorAll('.fd-arc-theme-chip.fd-primary').length, 2, '应能切成 2 个主核');
    click(panel, '[data-fd-arc-picker-close="theme"]');
    assert.equal(panel.querySelector('#fd_arc_theme_picker'), null);

    // 蓝图预填
    assert.ok(panel.querySelector('#fd_arc_blueprints_open').textContent.includes('28'));
    click(panel, '#fd_arc_blueprints_open');
    assert.ok(panel.querySelector('#fd_arc_blueprint_picker'));
    click(panel, '[data-fd-blueprint="bp_01"]');
    assert.ok(panel.querySelector('[data-fd-arc-theme-star="M11"]'), '蓝图必须预填主题题材');
    assert.match(panel.querySelector('.fd-arc-skeleton-selected').textContent, /慢火渐进潮汐|slow_tide/);
    assert.equal(panel.querySelector('#fd_arc_blueprint_picker'), null, '点击蓝图预填后蓝图覆盖层应关闭');

    // 骨架选择与自由积木 2-8 节（独立覆盖层：点选后由「完成」收起，避免底层塌缩跳动）
    click(panel, '#fd_arc_skeleton_picker_open');
    assert.ok(panel.querySelectorAll('[data-fd-pick-skeleton]').length === 10, '必须展示 10 套结构骨架');
    click(panel, '[data-fd-pick-skeleton="sk_sandbox"]');
    assert.ok(panel.querySelector('#fd_arc_skeleton_picker'), '点选骨架后覆盖层保持打开等待确认');
    click(panel, '[data-fd-arc-picker-close="skeleton"]');
    assert.equal(panel.querySelector('#fd_arc_skeleton_picker'), null, '点完成关闭骨架覆盖层');
    assert.equal(panel.querySelectorAll('[data-fd-sandbox-phase]').length, 4, '自由积木默认 4 节');
    click(panel, '#fd_sandbox_add');
    assert.equal(panel.querySelectorAll('[data-fd-sandbox-phase]').length, 5);
    click(panel, '[data-fd-sandbox-remove="4"]');
    assert.equal(panel.querySelectorAll('[data-fd-sandbox-phase]').length, 4);
    // 固定骨架
    click(panel, '#fd_arc_skeleton_picker_open');
    click(panel, '[data-fd-pick-skeleton="sk_classic_4"]');
    click(panel, '[data-fd-arc-picker-close="skeleton"]');
    assert.ok(panel.querySelector('.fd-arc-skeleton-selected').textContent.includes('经典起承转合'));
    assert.equal(panel.querySelector('#fd_arc_sandbox_editor'), null);

    // 填写完整后开始
    assert.equal(panel.querySelector('#fd_arc_start').getAttribute('aria-disabled'), 'false', '条件齐备后按钮必须就绪');
    click(panel, '#fd_arc_start');
    assert.ok(ui.cs.activeArc, '开始执导后必须起幕');
    assert.equal(ui.cs.activeArc.skeletonId, 'sk_classic_4');
    assert.equal(ui.cs.activeArc.beats.length, 4);
    assert.equal(ui.cs.activeArc.selectedThemes.length, 3);
    assert.ok(ui.cs.activeArc.pendingHand, '起幕应预抽切入点牌');
    assert.ok(ui.gs.lastArcSetup, '应记住 lastArcSetup');
    assert.ok(panel.querySelector('#fd_arc_pivot_toggle'), '运行态出现双换挡主键');
    assert.equal(panel.querySelector('#fd_arc_extend'), null, '+1 轮必须移除');
    assert.equal(/AI 编剧|AI编剧/.test(panel.textContent), false);
  } finally {
    ui.cleanup();
  }
});

test('UI-V2-4 起幕校验纯函数：缺主题 / 缺题材 / 缺骨架均拒绝', async () => {
  const base = await loadBaseData();
  const lexicon = base.storyLexicon;
  const gs = { ...createDefaultGlobalSettings() };
  const check = (setup) => validateArcSetup({ setup, lexicon, globalSettings: gs });
  assert.equal(check({ selectedThemes: [{ id: 'M01', primary: true }], skeletonId: 'sk_classic_4' }).ok, false);
  assert.match(check({ selectedThemes: [{ id: 'M01', primary: true }], skeletonId: 'sk_classic_4' }).message, /主线/);
  assert.equal(check({ arcGravity: '雨夜', skeletonId: 'sk_classic_4' }).ok, false);
  assert.match(check({ arcGravity: '雨夜', skeletonId: 'sk_classic_4' }).message, /题材/);
  assert.equal(check({ arcGravity: '雨夜', selectedThemes: [{ id: 'M01', primary: true }] }).ok, false);
  assert.match(check({ arcGravity: '雨夜', selectedThemes: [{ id: 'M01', primary: true }] }).message, /骨架/);
  assert.equal(check({ arcGravity: '雨夜', selectedThemes: [{ id: 'M01', primary: true }], skeletonId: 'sk_classic_4' }).ok, true);
  assert.equal(check({ arcGravity: '雨夜', selectedThemes: [{ id: 'M01', primary: true }, { id: 'M02', primary: true }, { id: 'M03', primary: true }], skeletonId: 'sk_classic_4' }).ok, false, '主核最多 2 个');
});

// ===================== 运行态 / 手牌悬浮层 =====================

test('UI-V2-5 运行态与手牌浮层：顶栏小气泡、锁牌、换一招、加戏、收起本轮、挂起落子与跳节', async () => {
  const ui = await bootUiHarness({ withArc: true });
  try {
    ui.gs.arcFogOfWar = false;
    ui.refresh();
    const panel = await openArcTab(ui);
    assert.equal(panel.querySelectorAll('.fd-arc-beat-seg').length, 4);
    assert.match(panel.querySelector('.fd-arc-headline-title').textContent, /第1幕/);
    assert.match(panel.querySelector('.fd-arc-valve').textContent, /护航 1\/7/);
    assert.ok(panel.querySelector('.fd-hand-strip'), '有牌时应显示手牌条');
    assert.ok(panel.querySelector('#fd_arc_pivot_toggle'), '非末节显示下轮收口');
    assert.ok(panel.querySelector('#fd_arc_skip_next'), '非末节显示直接进下节');
    assert.ok(panel.querySelector('#fd_arc_early_finale'), '非末节显示提前收尾');
    assert.equal(panel.querySelector('#fd_arc_conclude'), null);

    const bubble = ui.dom.body.querySelector('.fd-hand-bubble');
    assert.ok(bubble, '顶栏应挂载手牌小气泡');
    assert.notEqual(bubble.style.display, 'none', '有手牌且未暂停时小气泡必须可见');
    const beforeCard = ui.cs.activeArc.pendingHand.primaryCard.id;
    click(bubble, bubble);
    const popover = ui.dom.body.querySelector('.fd-hand-popover');
    assert.ok(popover, '点击小气泡应打开手牌浮层');
    assert.match(popover.textContent, /题材招式/);
    assert.ok(popover.textContent.includes(ui.cs.activeArc.pendingHand.primaryCard.text), '浮层应显示同源主卡');
    const top = Number.parseFloat(popover.style.top);
    const left = Number.parseFloat(popover.style.left);
    assert.ok(Number.isFinite(top) && Number.isFinite(left), '固定浮层必须动态给出 top/left');
    assert.ok(top >= 8 && left >= 8);

    // 锁牌
    click(popover, '[data-fd-hand-action="lock"]');
    assert.equal(ui.cs.activeArc.pendingHand.locked, true, '锁牌必须落盘');
    assert.ok(popover.querySelector('[data-fd-hand-action="lock"]').textContent.includes('锁牌'));

    // 换一招（必换新牌，并解开锁）
    click(popover, '[data-fd-hand-action="reroll"]');
    assert.notEqual(ui.cs.activeArc.pendingHand.primaryCard.id, beforeCard, '换一招必须换成新牌');
    assert.equal(ui.cs.activeArc.pendingHand.locked, false, '换新牌后锁牌复位');

    // 加戏：回车写入当前节 beatFocusNote
    click(popover, '[data-fd-hand-action="focus"]');
    const focusInput = popover.querySelector('#fd_hand_focus_input');
    assert.ok(focusInput, '加戏应在浮层内展开输入');
    setValue(popover, '#fd_hand_focus_input', '把旧信摊开在灯下');
    dispatchKeydown(focusInput, 'Enter');
    assert.equal(ui.cs.activeArc.beats[0].beatFocusNote, '把旧信摊开在灯下');
    assert.match(panel.querySelector('.fd-arc-focus-note').textContent, /旧信摊开/);

    // 呼吸/织招：turnsInBeat=2 → play_weave，浮层出现「收起本轮」
    ui.cs.activeArc.turnsInBeat = 2;
    ui.cs.activeArc.manualRestOverride = null;
    ui.refresh();
    const reopened = ui.dom.body.querySelector('.fd-hand-popover');
    if (!reopened || reopened.style.display === 'none') {
      click(ui.dom.body.querySelector('.fd-hand-strip'), ui.dom.body.querySelector('.fd-hand-strip'));
    }
    const weavePopover = ui.dom.body.querySelector('.fd-hand-popover');
    assert.ok(weavePopover.querySelector('[data-fd-hand-action="rest"]'), '仅织招显示收起本轮');
    click(weavePopover, '[data-fd-hand-action="rest"]');
    assert.equal(ui.cs.activeArc.manualRestOverride, 'force_rest');
    assert.equal(ui.cs.activeArc.pendingHand, null, '收起本轮后应隐藏手牌');
    assert.match(panel.querySelector('.fd-hand-strip').textContent, /本轮呼吸（日常6轨全开）/);
    const bubbleAfterRest = ui.dom.body.querySelector('.fd-hand-bubble');
    assert.equal(bubbleAfterRest.style.display, '', 'Wave B：无牌时顶栏织招入口必须常驻显示');
    assert.match(bubbleAfterRest.textContent, /摸一招/, '无牌时应提示「摸一招」');
    // + 摸一招
    click(panel, '#fd_arc_draw_one');
    assert.ok(ui.cs.activeArc.pendingHand, '+摸一招应立即补牌');
    assert.equal(ui.cs.activeArc.manualRestOverride, 'force_weave');

    // 挂起落子：切到 pivot 双牌；取消恢复
    ui.cs.activeArc.manualRestOverride = null;
    ui.cs.activeArc.turnsInBeat = 1;
    ui.cs.activeArc.pivotArmed = false;
    ui.refresh();
    const pivotBtn = panel.querySelector('#fd_arc_pivot_toggle');
    click(pivotBtn);
    assert.equal(ui.cs.activeArc.pivotArmed, true);
    assert.equal(ui.cs.activeArc.pendingHand.subState, 'pivot');
    assert.ok(ui.cs.activeArc.pendingHand.secondaryCard, '落子必须尝试双材编织');
    click(panel, '#fd_arc_pivot_toggle');
    assert.equal(ui.cs.activeArc.pivotArmed, false);
    assert.notEqual(ui.cs.activeArc.pendingHand?.subState, 'pivot');

    // 直接进下节
    const stageBefore = ui.cs.activeArc.stageIndex;
    click(panel, '#fd_arc_skip_next');
    assert.equal(ui.cs.activeArc.stageIndex, stageBefore + 1);
    assert.equal(ui.cs.activeArc.turnsInBeat, 0);
    assert.equal(ui.cs.activeArc.pendingHand.subState, 'plant');

    // 暂停后小气泡隐藏
    click(panel, '#fd_arc_pause');
    assert.equal(ui.cs.activeArc.paused, true);
    assert.equal(ui.dom.body.querySelector('.fd-hand-bubble').style.display, 'none', '暂停时手牌小气泡必须隐藏');
  } finally {
    ui.cleanup();
  }
});

test('UI-V2-6 迷雾与暗牌：默认毛玻璃遮罩、偷看、暗牌遮罩与窥视', async () => {
  const ui = await bootUiHarness({ withArc: true });
  try {
    ui.gs.arcFogOfWar = true;
    const arc = ui.cs.activeArc;
    arc.twist = {
      id: 'tw_01', title: '突发第三方搅局', lifecycle: 'mid_ambush',
      targetStageIndex: 1, seedStageIndex: 0, seedCue: '', revealCue: '第三方变量突然搅局',
      seeded: false, triggered: false,
    };
    arc.stageIndex = 1;
    arc.turnsInBeat = 1;
    arc.pivotArmed = false;
    arc.manualRestOverride = null;
    arc.pendingHand = null;
    ensurePendingHand(arc, ui.runtimeData.storyLexicon, { force: true });
    assert.equal(arc.pendingHand.subState, 'play_weave', '暗牌目标节第 2 轮必须自动升格织招');
    assert.equal(arc.pendingHand.twistAction?.mode, 'reveal');
    ui.refresh();
    await openArcTab(ui);
    assert.match(panelRoot(ui).querySelector('.fd-arc-valve').textContent, /混音 3\/7/);
    click(ui.dom.body.querySelector('.fd-hand-bubble'), ui.dom.body.querySelector('.fd-hand-bubble'));
    let popover = ui.dom.body.querySelector('.fd-hand-popover');
    assert.ok(popover.querySelector('.fd-hand-fog'), '迷雾开启时必须整体遮罩');
    assert.ok(popover.textContent.includes('本轮暗牌将翻开（点此窥视）'), '翻盘暗牌默认遮罩');
    click(popover, '[data-fd-hand-action="peek-fog"]');
    popover = ui.dom.body.querySelector('.fd-hand-popover');
    assert.equal(popover.querySelector('.fd-hand-fog'), null, '偷看后迷雾遮罩收起');
    assert.ok(popover.textContent.includes('本轮暗牌将翻开（点此窥视）'));
    click(popover, '[data-fd-hand-action="twist-peek"]');
    popover = ui.dom.body.querySelector('.fd-hand-popover');
    assert.ok(popover.textContent.includes('第三方变量突然搅局'), '窥视后应显示暗牌翻盘文本');
    assert.ok(popover.querySelector('[data-fd-hand-action="twist-hide"]'));
    click(popover, '[data-fd-hand-action="twist-hide"]');
    popover = ui.dom.body.querySelector('.fd-hand-popover');
    assert.ok(popover.textContent.includes('本轮暗牌将翻开（点此窥视）'));
  } finally {
    ui.cleanup();
  }
});

// ===================== 结案软着陆 =====================

test('UI-V2-7 末节：摸余韵牌→正式落幕→补演 1 轮→带前情开下一幕', async () => {
  const ui = await bootUiHarness({ withArc: true });
  try {
    const arc = ui.cs.activeArc;
    arc.stageIndex = arc.beats.length - 1;
    arc.turnsInBeat = 1;
    arc.manualRestOverride = null;
    arc.pivotArmed = false;
    arc.pendingHand = null;
    ui.refresh();
    const panel = await openArcTab(ui);
    assert.ok(panel.querySelector('#fd_arc_conclude'), '末节显示正式落幕');
    assert.ok(panel.querySelector('#fd_arc_finale_card'), '末节显示摸一张余韵牌');
    assert.equal(panel.querySelector('#fd_arc_pivot_toggle'), null);
    assert.match(panel.querySelector('.fd-hand-strip').textContent, /无限余韵/);

    click(panel, '#fd_arc_finale_card');
    assert.equal(ui.cs.activeArc.pendingHand?.subState, 'finale_afterglow_card');
    assert.match(panel.querySelector('.fd-hand-strip').textContent, /余韵牌/);

    click(panel, '#fd_arc_conclude');
    assert.equal(ui.cs.activeArc, null, '正式落幕应清空 activeArc');
    assert.ok(ui.cs.lastConcludedArc, '应生成结案快照');
    assert.ok(panel.querySelector('#fd_concluded_undo'), '应展示补演 1 轮尾声');
    assert.ok(panel.querySelector('#fd_concluded_dismiss'), '应展示结束归常');
    assert.ok(panel.querySelector('#fd_concluded_next'), '应展示带着前情开下一幕');

    click(panel, '#fd_concluded_undo');
    assert.ok(ui.cs.activeArc, '补演应原地恢复 activeArc');
    assert.equal(ui.cs.activeArc.pendingHand?.subState, 'finale_afterglow_card', '补演应强制摸一张余韵牌');

    // 再次落幕，走「带着前情开下一幕」
    click(panel, '#fd_arc_conclude');
    const oldGravity = ui.cs.lastConcludedArc.arc.arcGravity;
    click(panel, '#fd_concluded_next');
    assert.equal(ui.cs.lastConcludedArc != null, true, '带前情起新幕前应保留上一幕以计算 actNumber');
    assert.equal(panel.querySelector('#fd_arc_gravity').getAttribute('value'), oldGravity, '新幕表单应带前情主轴');
    assert.ok(panel.querySelectorAll('.fd-arc-theme-chip').length >= 1);
    assert.match(panel.querySelector('.fd-arc-skeleton-selected').textContent, /经典起承转合/);
    assert.equal(panel.querySelector('#fd_arc_start').getAttribute('disabled'), null);
    click(panel, '#fd_arc_start');
    assert.ok(ui.cs.activeArc);
    assert.equal(ui.cs.activeArc.actNumber, 2, '下一幕编号自动 +1');
    assert.equal(ui.cs.lastConcludedArc, null);
    assert.equal(ui.cs.activeArc.stageIndex, 0);
  } finally {
    ui.cleanup();
  }
});

// ===================== 剧本大纲 =====================

test('UI-V2-8 剧本大纲：主线/题材/临时焦点即时落盘 + 暗牌窥视/移除 + 无 AI 按钮', async () => {
  const ui = await bootUiHarness({ withArc: true });
  try {
    const panel = await openArcTab(ui);
    click(panel, '#fd_arc_review');
    const getModal = () => ui.dom.body.querySelector('.fd-arc-review-modal');
    let modal = getModal();
    assert.ok(modal, '应从运行态打开剧本大纲');
    assert.equal(modal.querySelectorAll('[data-fd-ai-node]').length, 0, '不得有单节 AI 生成按钮');
    assert.equal(modal.querySelector('#fd_review_reweave_act'), null);
    assert.equal(modal.querySelector('#fd_review_force_next'), null);

    // 主线
    const gravityInput = modal.querySelector('#fd_review_gravity');
    dispatchChange(gravityInput, { value: '主线已改：雨停之前把信交出去' });
    assert.equal(ui.cs.activeArc.arcGravity, '主线已改：雨停之前把信交出去');
    modal = getModal();

    // 添加题材
    const beforeThemes = ui.cs.activeArc.selectedThemes.length;
    const addSelect = modal.querySelector('#fd_review_add_theme');
    addSelect.value = 'M05';
    click(modal, '#fd_review_add_theme_btn');
    assert.equal(ui.cs.activeArc.selectedThemes.length, beforeThemes + 1);
    assert.ok(ui.cs.activeArc.selectedThemes.some((theme) => theme.id === 'M05'));
    assert.ok(Array.isArray(ui.cs.activeArc.arcDomains));
    modal = getModal();

    // 切主核
    const flavor = ui.cs.activeArc.selectedThemes.find((theme) => !theme.primary);
    click(modal, `[data-fd-review-theme-star="${flavor.id}"]`);
    assert.equal(ui.cs.activeArc.selectedThemes.filter((theme) => theme.primary).length, 2, '主核最多 2 个');
    modal = getModal();
    // 再点一个 ☆ 不应变 3 个
    const another = ui.cs.activeArc.selectedThemes.find((theme) => !theme.primary);
    click(modal, `[data-fd-review-theme-star="${another.id}"]`);
    assert.equal(ui.cs.activeArc.selectedThemes.filter((theme) => theme.primary).length, 2);
    modal = getModal();

    // 节拍临时焦点
    const focusInput = modal.querySelector('[data-fd-review-beat-focus="1"]');
    dispatchChange(focusInput, { value: '这一节先把误会摊到桌面上' });
    assert.equal(ui.cs.activeArc.beats[1].beatFocusNote, '这一节先把误会摊到桌面上');
    modal = getModal();

    // 暗牌：默认遮罩 → 窥视 → 移除
    const twistCard = modal.querySelector('.fd-review-twist');
    assert.ok(twistCard, '起幕带暗牌时应展示暗牌卡片');
    assert.ok(twistCard.textContent.length > 0);
    assert.ok(modal.querySelector('[data-fd-review-twist-peek]'), '默认应有窥视按钮');
    assert.equal(/无法|undefined|null/.test(twistCard.textContent), false);
    click(modal, '[data-fd-review-twist-peek]');
    modal = getModal();
    assert.ok(modal.querySelector('.fd-review-twist-reveal'), '窥视后应展示暗牌文本');
    click(modal, '[data-fd-review-twist-remove]');
    assert.equal(ui.cs.activeArc.twist, null, '移除暗牌必须即时落盘');
    assert.equal(ui.cs.activeArc.pendingHand?.twistAction || null, null, '移除暗牌后手牌不得残留暗牌覆写');

    modal = getModal();
    click(modal, '#fd_review_done');
    assert.equal(ui.dom.body.querySelector('.fd-arc-review-modal'), null, '完成应关闭弹窗');
  } finally {
    ui.cleanup();
  }
});

// ===================== 总体注入检视器 =====================

test('UI-V2-9 总体注入检视器：双 Tab、五段分段、四轨徽章、X-Ray、预览占位与零副作用', async () => {
  const ui = await bootUiHarness({ withArc: true });
  try {
    const arc = ui.cs.activeArc;
    const lexicon = ui.runtimeData.storyLexicon;
    const composed = composeDirectorPrompt({
      arcDecision: buildArcTurnDecision(arc, lexicon),
      singleDecision: {
        triggered: true, kind: 'card', moduleId: 'M01', cardId: 'c1', title: '轻日常',
        cueText: '一句轻日常让空气松一点',
        items: [{ track: 'cards', cueText: '一句轻日常让空气松一点', title: '轻日常', moduleId: 'M01' }],
      },
      diceDecision: { roll: 55, tierLabel: '平稳', difficultyLabel: '标准', tierCue: '落子有声' },
      eventDiceDecision: { roll: 33, tierLabel: '有惊无险', difficultyLabel: '标准', tierCue: '外界起风' },
      eventDieTarget: 'both',
      valveMode: 'open',
      allowPlayerImpersonation: false,
    });
    ui.cs.lastTurnReport = {
      status: 'injected',
      composedPrompt: composed.fullText,
      segmentsMeta: composed.meta.segmentsMeta,
      valveMode: 'open',
      eventDieTarget: 'both',
      storyHandSummary: composed.meta.storyHandSummary,
      dailySummary: composed.meta.dailySummary,
      injectSlot: { channel: 'user_tail', position: 'tail' },
      charCount: composed.fullText.length,
      estTokens: Math.ceil(composed.fullText.length / 1.5),
      decisionXray: { mode: 'local' },
      summaryTitle: '四轨导演总令',
    };
    ui.refresh();
    const panel = await openArcTab(ui);
    click(panel, '#fd_open_prompt_inspector');
    const inspector = ui.dom.body.querySelector('.fd-prompt-inspector');
    assert.ok(inspector, '应打开独立总体注入检视器');
    assert.match(inspector.textContent, /总体注入词（四轨导演总令）/);
    assert.equal(inspector.querySelectorAll('.fd-inspector-tab').length, 2, '必须是上轮实际发送 / 下轮实时预览双页签');
    assert.equal(inspector.querySelectorAll('.fd-inspector-seg').length, composed.segments.length, '上轮应按五段渲染色条');
    assert.ok(inspector.querySelector('.fd-inspector-xray'), '上轮有 decisionXray 时应展示可折叠归因');
    assert.ok(inspector.querySelector('[data-fd-inspector-action="copy"]'));
    assert.ok(inspector.style.top && inspector.style.left && inspector.style.maxHeight, '检视器必须动态写 top/left/max-height');
    assert.ok(inspector.querySelectorAll('.fd-inspector-track.fd-on').length >= 2, '四轨参与徽章应点亮');

    const csSnapshot = JSON.stringify(ui.cs);
    const reportSnapshot = JSON.stringify(ui.cs.lastTurnReport);
    click(inspector, '[data-fd-inspector-tab="preview"]');
    const previewText = inspector.textContent;
    assert.ok(/宏观主线节奏|宏观主线底色/.test(previewText), '预览应包含下轮真实会发送的主线结构');
    assert.ok(previewText.includes('[发送时动态抽选]'), '未摇轨道必须标注动态占位');
    assert.ok(previewText.includes(ui.cs.activeArc.pendingHand.primaryCard.text), '预览应包含当前锁定手牌');
    assert.equal(JSON.stringify(ui.cs), csSnapshot, '打开/切换预览不得改动 chatState');
    assert.equal(JSON.stringify(ui.cs.lastTurnReport), reportSnapshot, '预览不得改动 lastTurnReport');
    assert.ok(inspector.querySelector('.fd-inspector-preview-note'));

    // 底部全局视角入口：跨 Tab 总览条
    click(panel, '#fd_panel_close');
    assert.equal(ui.microPanel.isOpen(), false);
    // 重新打开到日常 Tab，底部总览条仍应存在
    ui.microPanel.open(null, 'vibe');
    await tick(0);
    assert.ok(panelRoot(ui).querySelector('#fd_global_summary_bar'), '跨 Tab 底部总览条必须常驻');
    assert.match(panelRoot(ui).querySelector('#fd_global_summary_bar').textContent, /上轮总令/);
  } finally {
    ui.cleanup();
  }
});

// ===================== 工作台 / 抽屉 / 斜杠 =====================

test('UI-V2-10 工作台：故事链偏好、两档运行模式、模型通道 API 配置完整保留', async () => {
  const ui = await bootUiHarness();
  try {
    const beforeArcEngine = ui.gs.arcEngineMode;
    ui.workbench.open('rules');
    let backdrop = ui.dom.body.querySelector('.fd-modal-backdrop');
    assert.ok(backdrop, '工作台应打开');
    assert.ok(backdrop.querySelector('#fd_arc_prefs_section'), '应有故事链偏好区');
    assert.ok(backdrop.querySelector('[data-fd-arc-valve]'), '应有三档分流阀');
    assert.ok(backdrop.querySelector('[data-fd-arc-default-pace]'), '应有默认节奏');
    assert.ok(backdrop.querySelector('#fd_arc_reroll_on_swipe'), '应有跟随本层重roll');
    assert.ok(backdrop.querySelector('#fd_arc_fog_of_war'), '应有顶栏迷雾');
    assert.equal(backdrop.querySelector('#fd_arc_yield_daily'), null, '旧让路开关应移除');
    assert.equal(backdrop.querySelector('#fd_arc_ctx_turns'), null, '旧 AI 上下文层数应移除');
    assert.equal(backdrop.querySelector('#fd_arc_intermission'), null, '旧幕间休整应移除');
    assert.equal(backdrop.querySelector('#fd_arc_fog_capsule'), null, '旧顶栏迷雾字段应移除');

    click(backdrop, '[data-fd-arc-valve="unrestricted"]');
    assert.equal(ui.gs.arcDailyValveMode, 'unrestricted');
    click(backdrop, '[data-fd-arc-default-pace="compact"]');
    assert.equal(ui.gs.arcDefaultPace, 'compact');
    change(backdrop, '#fd_arc_reroll_on_swipe', { checked: false });
    assert.equal(ui.gs.arcRerollOnSwipe, false);
    change(backdrop, '#fd_arc_fog_of_war', { checked: false });
    assert.equal(ui.gs.arcFogOfWar, false);

    const tiers = backdrop.querySelectorAll('[data-fd-run-tier]');
    assert.equal(tiers.length, 2, '只保留纯本地 / 决策智选两档，无 AI 故事链档');
    assert.equal(/AI 编剧|AI编剧/.test(backdrop.textContent), false, '工作台不得保留 AI 编剧故事链文案');
    const decisionTier = tiers.find((el) => el.getAttribute('data-fd-run-tier') === 'decision');
    assert.ok(decisionTier);
    click(decisionTier);
    assert.equal(ui.gs.decision.enabled, true);
    assert.equal(ui.gs.dailySelectorMode, 'decision');
    assert.equal(ui.gs.arcEngineMode, beforeArcEngine, '运行模式切换不得改动故事链 AI 引擎');

    // 模型通道：编剧 API + 决策 API 的字段与测试按钮必须保留
    ui.workbench.open('models');
    backdrop = ui.dom.body.querySelector('.fd-modal-backdrop');
    assert.ok(backdrop.querySelector('#fd_writer_card'), '编剧模型通道卡片必须保留');
    assert.ok(backdrop.querySelector('#fd_api_url'), 'API URL 字段必须保留');
    assert.ok(backdrop.querySelector('#fd_api_key'), 'API Key 字段必须保留');
    assert.ok(backdrop.querySelector('#fd_api_model'), 'Model 字段必须保留');
    assert.ok(backdrop.querySelector('#fd_test_writer_api'), '连通性测试按钮必须保留');
    assert.ok(backdrop.querySelector('#fd_decision_card'), '决策模型卡片必须保留');
    assert.ok(backdrop.querySelector('#fd_decision_model_fetch'), '决策模型拉取按钮必须保留');
    setValue(backdrop, '#fd_api_url', 'https://writer.example/v1');
    setValue(backdrop, '#fd_api_key', 'sk-test-ui-key');
    setValue(backdrop, '#fd_api_model', 'test-model');
    assert.equal(ui.gs.writerApi.endpoint, 'https://writer.example/v1');
    assert.equal(ui.gs.writerApi.apiKey, 'sk-test-ui-key');
    assert.equal(ui.gs.writerApi.model, 'test-model');
    assert.equal(/AI 编剧|AI编剧/.test(backdrop.querySelector('#fd_writer_card').textContent), false, '编剧接口仅保留配置，不再声称 AI 故事链');

    // 兼容工具函数仍可用
    assert.deepEqual(resolveWorkbenchTarget('arc'), { tab: 'rules' });
    assert.equal(resolveWorkbenchTarget('unknown').tab, 'rules');
    const changes = detectExternalEndpointChanges(
      { writerApi: { endpoint: 'https://new.example/v1' } },
      { writerApi: { endpoint: 'https://old.example/v1' } },
    );
    assert.equal(changes.length, 1);
    assert.equal(changes[0].field, 'writerApi.endpoint');
  } finally {
    ui.cleanup();
  }
});

test('UI-V2-11 抽屉/斜杠/运行模式与全局设置零回退', () => {
  assert.equal(deriveRunMode({ decision: { enabled: false }, arcEngineMode: 'llm_only' }), 'local', '故事链 AI 引擎字段不再影响运行模式');
  assert.equal(deriveRunMode({ decision: { enabled: true } }), 'decision');
  const gs = createDefaultGlobalSettings();
  assert.ok(gs.writerApi && typeof gs.writerApi === 'object');
  for (const key of ['mode', 'endpoint', 'apiKey', 'model', 'profileId', 'customHeaders', 'corsProxy', 'timeoutMs']) {
    assert.ok(key in gs.writerApi, `globalSettings.writerApi.${key} 必须保留`);
  }
  assert.ok(gs.decision && 'apiKey' in gs.decision && 'apiKeysByProvider' in gs.decision && 'modelsByProvider' in gs.decision);
  assert.equal(gs.arcDailyValveMode, 'smart');
  assert.equal(gs.arcRerollOnSwipe, true);
  assert.equal(gs.arcDefaultPace, 'natural');

  const arc = {
    arcVersion: 2, actNumber: 1, paused: false, arcGravity: '雨夜旧信', selectedThemes: [{ id: 'M01', primary: true }],
    skeletonId: 'sk_classic_4',
    beats: [{ beatIndex: 0, title: '起势入局', phase: 'P1' }, { beatIndex: 1, title: '顺势展开', phase: 'P2' }],
    stageIndex: 0, turnsInBeat: 0, totalTurnsSpent: 0, paceMode: 'natural', pivotArmed: false,
    manualRestOverride: null, endingTone: 'return_normal', arcDomains: ['life'], intensityTier: 'light',
    starvation: { M01: 0 }, twist: null, recentVectorIds: [], usedVectorCycle: [], usedWordIds: [],
    pendingHand: null, lastFloorSnapshot: null,
  };
  const cs = { activeArc: arc, snoozeTurns: 0 };
  return (async () => {
    const paused = await executeFdCommand('arc pause', {
      getGlobalSettings: () => gs,
      getChatState: () => cs,
      saveChatState: () => {},
      onStateChanged: () => {},
    });
    assert.equal(paused.ok, true);
    assert.equal(arc.paused, true);
    assert.match(paused.text, /第 1 幕/);
    assert.match(paused.text, /1\/2 节/);
    assert.match(paused.text, /暂停中/);

    const next = await executeFdCommand('arc next', {
      getGlobalSettings: () => gs,
      getChatState: () => cs,
      saveChatState: () => {},
      arcNext: async () => arc,
    });
    assert.equal(next.ok, true);
    const status = await executeFdCommand('status', {
      getGlobalSettings: () => gs,
      getChatState: () => cs,
    });
    assert.equal(status.ok, true);
    assert.match(status.text, /故事链/);
    assert.equal(/AI 编剧|AI编剧/.test(status.text), false);
  })();
});

test('UI-V2-12 顶栏与移动端结构：手牌小气泡挂载、无 fixed 底栏、375 几何收敛', async () => {
  const ui = await bootUiHarness({ withArc: true });
  try {
    const controls = ui.dom.body.querySelector('.fd-mes-controls');
    assert.ok(controls, '顶栏应挂载到最新 AI 楼层');
    assert.equal(controls.querySelectorAll('.fd-mes-group').length, 3, '仍保留三引擎胶囊');
    const arcGroup = controls.querySelector('.fd-mes-arc');
    assert.ok(arcGroup, '故事链胶囊组存在');
    assert.ok(arcGroup.querySelector('.fd-hand-bubble'), '手牌小气泡必须挂在故事链胶囊组内，避免分离');
    const bubble = arcGroup.querySelector('.fd-hand-bubble');
    assert.notEqual(bubble.style.display, 'none');
    assert.equal(bubble.getAttribute('aria-label').includes('故事链'), true);

    // 375 窄屏：所有面板几何必须收敛在可视视口内
    globalThis.window.innerWidth = 375;
    globalThis.window.innerHeight = 667;
    const panelGeo = computePanelGeometry({ viewportHeight: 667, targetTop: 20 });
    assert.ok(panelGeo.top >= 8 && panelGeo.top + panelGeo.maxHeight <= 667);
    const inspectorGeo = computeInspectorGeometry({ vw: 375, vh: 667 });
    assert.equal(inspectorGeo.left, 8);
    assert.ok(inspectorGeo.maxHeight <= 667 - inspectorGeo.top - 8 + 1);

    // 关闭手牌与暂停时气泡隐藏
    ui.cs.activeArc.paused = true;
    ui.refresh();
    assert.equal(ui.dom.body.querySelector('.fd-hand-bubble').style.display, 'none');
  } finally {
    ui.cleanup();
  }
});

test('UI-V2-13 出牌节奏：点击切换并贯穿题材/骨架/蓝图往返；提醒草稿、沿用上次与工作台默认', async () => {
  const ui = await bootUiHarness();
  try {
    let panel = await openArcTab(ui);
    assert.match(panel.textContent, /隔轮出牌（日常更活跃）/);
    assert.match(panel.textContent, /每轮出牌（剧情更紧凑）/);
    assert.equal(panel.textContent.includes('自然呼吸'), false, '开局表单不得再出现旧黑话「自然呼吸」');
    assert.equal(panel.textContent.includes('紧凑推演'), false, '开局表单不得再出现旧黑话「紧凑推演」');
    assert.equal(panel.querySelector('[data-fd-arc-pace="natural"]').getAttribute('aria-pressed'), 'true');
    assert.equal(panel.querySelector('[data-fd-arc-pace="natural"]').classList.contains('fd-btn-primary'), true);

    const beforeSnapshot = JSON.stringify(ui.cs);
    click(panel, '[data-fd-arc-pace="compact"]');
    panel = panelRoot(ui);
    assert.equal(JSON.stringify(ui.cs), beforeSnapshot, '切节奏草稿不得改动存档');
    assert.equal(panel.querySelector('[data-fd-arc-pace="compact"]').getAttribute('aria-pressed'), 'true');
    assert.equal(panel.querySelector('[data-fd-arc-pace="compact"]').classList.contains('fd-btn-primary'), true);
    assert.equal(panel.querySelector('[data-fd-arc-pace="natural"]').getAttribute('aria-pressed'), 'false');
    assert.match(panel.querySelector('#fd_arc_pace_hint').textContent, /每轮都出故事牌密集推进/);

    // 题材、骨架、蓝图来回操作后，节奏草稿绝不能被重置覆盖。
    click(panel, '#fd_arc_theme_picker_open');
    setValue(panel, '#fd_arc_theme_search', 'M01');
    click(panel, '[data-fd-pick-theme="M01"]');
    click(panel, '[data-fd-arc-picker-close="theme"]');
    panel = panelRoot(ui);
    assert.equal(panel.querySelector('#fd_arc_pace_compact').getAttribute('aria-pressed'), 'true', '题材选择后节奏草稿必须保留');
    click(panel, '#fd_arc_skeleton_picker_open');
    click(panel, '[data-fd-pick-skeleton="sk_classic_4"]');
    panel = panelRoot(ui);
    assert.equal(panel.querySelector('#fd_arc_pace_compact').getAttribute('aria-pressed'), 'true', '骨架选择后节奏草稿必须保留');
    click(panel, '#fd_arc_blueprints_open');
    click(panel, '[data-fd-blueprint="bp_01"]');
    click(panel, '#fd_arc_apply_blueprint');
    panel = panelRoot(ui);
    assert.equal(panel.querySelector('#fd_arc_pace_compact').getAttribute('aria-pressed'), 'true', '蓝图预填后节奏草稿必须保留');

    // 推进提醒默认继承全局 3 轮；快捷胶囊与数字输入同步草稿。
    assert.equal(panel.querySelector('[data-fd-arc-remind="3"]').getAttribute('aria-pressed'), 'true');
    click(panel, '[data-fd-arc-remind="2"]');
    panel = panelRoot(ui);
    assert.equal(panel.querySelector('[data-fd-arc-remind="2"]').classList.contains('fd-btn-primary'), true);
    assert.equal(panel.querySelector('[data-fd-arc-remind="2"]').getAttribute('aria-pressed'), 'true');
    const reminderInput = panel.querySelector('#fd_arc_remind_interval');
    assert.equal(reminderInput.getAttribute('value'), '2');
    dispatchInput(reminderInput, '5');
    assert.equal(panel.querySelector('[data-fd-arc-remind="5"]').classList.contains('fd-btn-primary'), true, '输入数字必须同步高亮快捷胶囊');
    assert.equal(panel.querySelector('[data-fd-arc-remind="2"]').classList.contains('fd-btn-primary'), false);
    assert.equal(panel.querySelector('[data-fd-arc-remind="5"]').getAttribute('aria-pressed'), 'true');
    assert.match(panel.querySelector('#fd_arc_remind_hint').textContent, /每 5 轮提醒/);

    setValue(panel, '#fd_arc_gravity', '雨夜旧信里藏着未说完的告别');
    click(panel, '#fd_arc_start');
    assert.ok(ui.cs.activeArc, '条件齐备后应正常起幕');
    assert.equal(ui.cs.activeArc.paceMode, 'compact', '启动后必须落盘为 compact');
    assert.equal(ui.cs.activeArc.remindInterval, 5);
    assert.equal(ui.cs.activeArc.nextRemindTurn, 5);
    assert.equal(ui.gs.lastArcSetup.paceMode, 'compact');
    assert.equal(ui.gs.lastArcSetup.remindInterval, 5);

    // 「带着前情开下一幕」：沿用上一幕的节奏与提醒。
    concludeArc(ui.cs, ui.runtimeData.storyLexicon);
    ui.refresh();
    panel = panelRoot(ui);
    assert.ok(panel.querySelector('#fd_concluded_next'), '结案后应提供带前情开下一幕');
    click(panel, '#fd_concluded_next');
    panel = panelRoot(ui);
    assert.equal(panel.querySelector('#fd_arc_pace_compact').getAttribute('aria-pressed'), 'true', '下一幕沿用紧凑节奏');
    assert.equal(panel.querySelector('#fd_arc_remind_interval').getAttribute('value'), '5', '下一幕沿用提醒间隔');

    // 工作台默认提醒写入全局设置。
    ui.workbench.open('rules');
    const backdrop = ui.dom.body.querySelector('.fd-modal-backdrop');
    assert.ok(backdrop.querySelector('#fd_arc_default_remind'), '工作台应有默认推进提醒数值设置');
    assert.match(backdrop.textContent, /本层 Swipe \/ 重roll 不计数/);
    assert.equal(backdrop.querySelector('#fd_arc_default_remind').getAttribute('value'), '3');
    change(backdrop, '#fd_arc_default_remind', { value: '4' });
    assert.equal(ui.gs.arcDefaultRemindInterval, 4);
  } finally {
    ui.cleanup();
  }
});

test('UI-V2-14 推进提醒：微点零占位、气泡动态几何、忽略后下轮再弹、snooze 开关与手牌互斥', async () => {
  const ui = await bootUiHarness({ withArc: true });
  try {
    const arc = ui.cs.activeArc;
    assert.ok(arc);
    arc.turnsInBeat = 3;
    arc.nextRemindTurn = 3;
    ui.refresh();

    const controls = ui.dom.body.querySelector('.fd-mes-controls');
    const dot = controls.querySelector('.fd-nudge-dot');
    assert.ok(dot, '到点必须渲染顶栏提醒微点');
    assert.ok(dot.closest ? dot.closest('.fd-mes-arc-wrap') : true, '微点必须位于故事链胶囊定位包裹层');
    assert.equal(controls.querySelectorAll('.fd-mes-group').length, 3, '微点不得新增胶囊组');
    assert.equal(controls.querySelector('.fd-nudge-dot').tagName, 'SPAN', '微点不能是按钮');
    assert.equal(dot.style.display, 'block');
    assert.equal(dot.getAttribute('aria-hidden'), 'true');
    const arcGroup = controls.querySelector('.fd-mes-arc');
    assert.ok(arcGroup.querySelector('.fd-hand-bubble'), '手牌气泡仍留在故事链胶囊组内');
    assert.equal(ui.dom.body.querySelector('.fd-nudge-popover'), null, '未触发前不凭空生成浮层');

    // 真实 Commit 后自动重开：已聊 3 轮且到点。
    assert.equal(ui.nudgePopover.notifyTurnCommitted(), true);
    const pop = ui.dom.body.querySelector('.fd-nudge-popover');
    assert.ok(pop, '到点后应自动出现推进提醒浮层');
    assert.match(pop.textContent, /已聊 3 轮/);
    assert.match(pop.textContent, /推进到下一节吗/);
    assert.ok(pop.querySelector('[data-fd-nudge-action="pivot"]'));
    assert.ok(pop.querySelector('[data-fd-nudge-action="skip"]'));
    assert.ok(pop.querySelector('[data-fd-nudge-action="snooze"]'));
    assert.ok(pop.querySelector('[data-fd-nudge-action="panel"]'));
    assert.ok(pop.style.top && pop.style.left && pop.style.maxHeight && pop.style.width, '必须动态写 top/left/maxHeight/width');
    assert.equal(pop.style.bottom, undefined, '绝不能用 bottom 定位');
    assert.equal(pop.style.inset, undefined, '绝不能用 inset 定位');
    assert.equal(pop.style.right, undefined, '绝不能用 right 定位');

    // 点击外部只收起；不改轮数，微点仍在。
    dispatchClick(ui.dom.body);
    assert.equal(ui.nudgePopover.isOpen(), false);
    assert.equal(pop.style.display, 'none');
    assert.equal(dot.style.display, 'block', '关闭气泡后微点仍应保持，允许点胶囊重开');

    // 点胶囊重开（真实浏览器捕获阶段优先；这里直接调用同一入口）。
    assert.equal(ui.nudgePopover.openFromCapsule(arcGroup), true);
    assert.equal(ui.nudgePopover.isOpen(), true);
    assert.match(pop.textContent, /已聊 3 轮/);

    // 手牌与提醒严格互斥：手牌打开时提醒关；提醒开时手牌关。
    click(controls, '.fd-hand-bubble');
    assert.equal(ui.handPopover.isOpen(), true);
    assert.equal(ui.nudgePopover.isOpen(), false, '打开手牌浮层必须收起推进提醒');
    assert.equal(ui.nudgePopover.openFromCapsule(arcGroup), true);
    assert.equal(ui.handPopover.isOpen(), false, '打开推进提醒必须收起手牌浮层');

    // 生成开始：只为流式输出让路，收起浮层但绝不改轮数/阈值；微点保留。
    const beforeInterrupt = { turns: arc.turnsInBeat, next: arc.nextRemindTurn };
    ui.nudgePopover.notifyGenerationStarted();
    assert.equal(ui.nudgePopover.isOpen(), false, 'GENERATION_STARTED 必须收起浮层');
    assert.deepEqual({ turns: arc.turnsInBeat, next: arc.nextRemindTurn }, beforeInterrupt, '生成开始/中断绝不递增轮数或改提醒阈值');
    assert.equal(dot.style.display, 'block', '生成期间微点仍保留到点状态');
    assert.equal(ui.nudgePopover.notifyTurnCommitted(), true, '下一轮真实提交到点后应再次自动弹出');
    assert.match(pop.textContent, /已聊 3 轮/);

    // snooze：本层延后到 +3，微点隐藏；第 4/5 轮不再提醒，第 6 轮再次自动弹出。
    click(pop, '[data-fd-nudge-action="snooze"]');
    assert.equal(arc.nextRemindTurn, 6);
    assert.equal(ui.nudgePopover.isOpen(), false);
    ui.refresh();
    assert.equal(dot.style.display, 'none', '延后后微点隐藏');
    for (const turns of [4, 5]) {
      arc.turnsInBeat = turns;
      ui.refresh();
      assert.equal(ui.nudgePopover.notifyTurnCommitted(), false);
    }
    arc.turnsInBeat = 6;
    assert.equal(ui.nudgePopover.notifyTurnCommitted(), true);
    assert.match(ui.dom.body.querySelector('.fd-nudge-popover').textContent, /已聊 6 轮/);
  } finally {
    ui.cleanup();
  }
});

test('UI-V2-15 提醒动作与手牌快捷换节：下轮收口/取消、直接进下节、末节正式落幕；大纲运行中切换', async () => {
  const ui = await bootUiHarness({ withArc: true });
  try {
    const arc = ui.cs.activeArc;
    const lexicon = ui.runtimeData.storyLexicon;

    // 大纲弹窗顶部：运行中切节奏、改提醒，立即落盘并重算手牌。
    ui.arcReview.open();
    let modal = ui.dom.body.querySelector('.fd-arc-review-modal');
    assert.ok(modal.querySelector('#fd_review_pacing_card'), '大纲顶部应有出牌节奏与推进提醒区');
    assert.equal(modal.querySelector('[data-fd-review-pace="natural"]').getAttribute('aria-pressed'), 'true');
    click(modal, '[data-fd-review-pace="compact"]');
    modal = ui.dom.body.querySelector('.fd-arc-review-modal');
    assert.equal(arc.paceMode, 'compact');
    assert.equal(modal.querySelector('[data-fd-review-pace="compact"]').getAttribute('aria-pressed'), 'true');
    assert.match(modal.querySelector('#fd_review_pace_hint').textContent, /每轮都出故事牌密集推进/);
    assert.match(modal.textContent, /当前节奏：⚡ 每轮出牌（剧情更紧凑）/);
    assert.ok(arc.pendingHand, '切换节奏后手牌仍应就绪');
    click(modal, '[data-fd-review-remind="2"]');
    modal = ui.dom.body.querySelector('.fd-arc-review-modal');
    assert.equal(arc.remindInterval, 2);
    assert.equal(arc.nextRemindTurn, 2);
    assert.equal(modal.querySelector('[data-fd-review-remind="2"]').classList.contains('fd-btn-primary'), true);
    const reviewInput = modal.querySelector('#fd_review_remind_interval');
    dispatchInput(reviewInput, '4');
    assert.equal(modal.querySelector('[data-fd-review-remind="4"]').classList.contains('fd-btn-primary'), true, '大纲输入提醒数字必须同步快捷胶囊');
    dispatchChange(reviewInput, { value: '4' });
    modal = ui.dom.body.querySelector('.fd-arc-review-modal');
    assert.equal(arc.remindInterval, 4);
    assert.equal(arc.nextRemindTurn, 4);
    ui.arcReview.close();

    // 手牌浮层底部快捷换节。
    const bubble = ui.dom.body.querySelector('.fd-hand-bubble');
    assert.ok(bubble);
    click(bubble);
    let hand = ui.dom.body.querySelector('.fd-hand-popover');
    assert.ok(hand);
    assert.ok(hand.querySelector('[data-fd-hand-action="reroll"]'), '原有手牌动作必须保留');
    let quick = hand.querySelector('.fd-hand-quick');
    assert.ok(quick, '手牌浮层底部应有快捷换节条');
    assert.match(quick.textContent, /阶段控制：/);
    assert.ok(quick.querySelector('[data-fd-hand-action="pivot"]'));
    assert.ok(quick.querySelector('[data-fd-hand-action="skip-next"]'));
    assert.equal(quick.textContent.includes('取消收口'), false);

    click(quick, '[data-fd-hand-action="pivot"]');
    hand = ui.dom.body.querySelector('.fd-hand-popover');
    assert.equal(arc.pivotArmed, true, '手牌快捷条「下轮收口」必须挂起 pivot');
    assert.ok(hand);
    assert.match(hand.querySelector('.fd-hand-quick').textContent, /取消收口/);
    click(hand.querySelector('[data-fd-hand-action="pivot"]'));
    hand = ui.dom.body.querySelector('.fd-hand-popover');
    assert.equal(arc.pivotArmed, false, '再次点击应取消收口挂起');
    click(hand.querySelector('[data-fd-hand-action="skip-next"]'));
    assert.equal(arc.stageIndex, 1, '直接进下节必须前进一节');
    assert.equal(arc.turnsInBeat, 0);
    assert.equal(arc.nextRemindTurn, 4, '跳节后按当前提醒间隔重新起算');
    assert.equal(arc.lastFloorSnapshot, null, '跳节后旧快照清空');

    // 便签：模拟末节手牌，检查「尾声控制：正式落幕」。
    arc.stageIndex = arc.beats.length - 1;
    arc.turnsInBeat = 2;
    arc.manualRestOverride = 'force_weave';
    arc.pivotArmed = false;
    arc.nextRemindTurn = 4;
    ensurePendingHand(arc, lexicon, { force: true });
    ui.refresh();
    if (!ui.handPopover.isOpen()) {
      click(ui.dom.body.querySelector('.fd-hand-bubble'));
    }
    hand = ui.dom.body.querySelector('.fd-hand-popover');
    assert.ok(hand, '末节应可打开手牌浮层');
    quick = hand.querySelector('.fd-hand-quick');
    assert.match(quick.textContent, /尾声控制：/);
    assert.ok(quick.querySelector('[data-fd-hand-action="conclude"]'));
    assert.equal(quick.querySelector('[data-fd-hand-action="pivot"]'), null);
    click(quick, '[data-fd-hand-action="conclude"]');
    assert.equal(ui.cs.activeArc, null);
    assert.ok(ui.cs.lastConcludedArc, '末节正式落幕应归档 lastConcludedArc');
    assert.equal(ui.handPopover.isOpen(), false);
  } finally {
    ui.cleanup();
  }
});

test('UI-V2-16 推进提醒浮层的三种明确动作：下轮收口、直接进下节、正式落幕', async () => {
  const ui = await bootUiHarness({ withArc: true });
  try {
    const arc = ui.cs.activeArc;
    arc.turnsInBeat = 3;
    arc.nextRemindTurn = 3;
    ui.refresh();
    assert.equal(ui.nudgePopover.notifyTurnCommitted(), true);
    let pop = ui.dom.body.querySelector('.fd-nudge-popover');
    click(pop, '[data-fd-nudge-action="pivot"]');
    assert.equal(arc.pivotArmed, true, '下轮收口必须挂起 pivot');
    assert.equal(ui.nudgePopover.isOpen(), false, '动作后关闭气泡');
    ui.refresh();
    assert.equal(ui.dom.body.querySelector('.fd-nudge-dot').style.display, 'none', '挂起后微点立即隐藏');

    // 直接进下节：从下一节 0 轮重新起算。
    arc.pivotArmed = false;
    arc.turnsInBeat = 3;
    arc.nextRemindTurn = 3;
    ui.refresh();
    assert.equal(ui.nudgePopover.notifyTurnCommitted(), true);
    pop = ui.dom.body.querySelector('.fd-nudge-popover');
    click(pop, '[data-fd-nudge-action="skip"]');
    assert.equal(arc.stageIndex, 1);
    assert.equal(arc.turnsInBeat, 0);
    assert.equal(arc.nextRemindTurn, 3);
    assert.equal(arc.lastFloorSnapshot, null);
    assert.equal(ui.nudgePopover.isOpen(), false);
    ui.refresh();
    assert.equal(ui.dom.body.querySelector('.fd-nudge-dot').style.display, 'none');

    // 末节：文案切换为正式落幕。
    const last = arc.beats.length - 1;
    arc.stageIndex = last;
    arc.pivotArmed = false;
    arc.turnsInBeat = 3;
    arc.nextRemindTurn = 3;
    ui.refresh();
    assert.equal(ui.nudgePopover.notifyTurnCommitted(), true);
    pop = ui.dom.body.querySelector('.fd-nudge-popover');
    assert.match(pop.textContent, /尾声/);
    assert.match(pop.textContent, /要正式落幕吗/);
    assert.ok(pop.querySelector('[data-fd-nudge-action="conclude"]'));
    assert.equal(pop.querySelector('[data-fd-nudge-action="skip"]'), null);
    click(pop, '[data-fd-nudge-action="conclude"]');
    assert.equal(ui.cs.activeArc, null);
    assert.ok(ui.cs.lastConcludedArc);
    assert.equal(ui.nudgePopover.isOpen(), false);
    ui.refresh();
    const dotAfterConclude = ui.dom.body.querySelector('.fd-nudge-dot');
    assert.ok(dotAfterConclude === null || dotAfterConclude.style.display === 'none', '落幕后提醒微点必须隐藏');
  } finally {
    ui.cleanup();
  }
});

test('UI-V2-17 日常权重锁：局部更新不重建列表且保持滚动，锁定拦截全部入口并持久化', async () => {
  const ui = await bootUiHarness();
  try {
    assert.equal(ui.gs.dailyWeightsLocked, false, '权重锁默认关闭');
    ui.microPanel.open(null, 'vibe');
    await tick(0);
    let panel = panelRoot(ui);
    let body = panel.querySelector('.fd-l1-body');
    const chip = panel.querySelector('[data-fd-mod="life_friction"]');
    const otherChip = panel.querySelector('[data-fd-mod="human_quirk"]');
    const listEl = chip.parentNode;
    const pane = panel.querySelector('[data-fd-pane="vibe"]');
    assert.ok(body && chip && otherChip && pane, '日常 Tab 必须存在题材权重池');
    body.scrollTop = 180;

    const beforeState = chip.getAttribute('data-fd-state');
    const expectedNext = { off: 'x1', x1: 'x2', x2: 'x3', x3: 'off' }[beforeState];
    const beforeBlocks = JSON.stringify(ui.cs.blocks);
    click(chip);
    assert.equal(panelRoot(ui), panel, '权重变化不得重建微面板');
    assert.equal(panelRoot(ui).querySelector('.fd-l1-body'), body, '滚动容器节点必须保持原对象');
    assert.equal(chip.parentNode, listEl, '题材标签列表不得被清空重绘');
    assert.equal(panel.querySelector('[data-fd-mod="human_quirk"]'), otherChip, '同列表其它节点必须保持原对象');
    assert.equal(body.scrollTop, 180, '局部更新后滚动位置必须保留');
    assert.equal(chip.getAttribute('data-fd-state'), expectedNext, '点击权重格仍须循环 关→x1→x2→x3');
    assert.notEqual(JSON.stringify(ui.cs.blocks), beforeBlocks);

    // 锁定：状态持久化、按钮双态、说明显示，且任何入口都不再改权重。
    const lockBtn = panel.querySelector('#fd_daily_weights_lock');
    click(lockBtn);
    assert.equal(ui.gs.dailyWeightsLocked, true);
    assert.equal(ui.host.extensionSettings.fate_director.dailyWeightsLocked, true, '权重锁必须持久化到扩展设置');
    assert.equal(lockBtn.textContent, '🛡️ 权重已锁');
    assert.equal(lockBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(lockBtn.classList.contains('fd-locked'), true);
    assert.equal(pane.classList.contains('fd-weights-locked'), true);
    assert.equal(panel.querySelector('#fd_weight_lock_note').hidden, false);
    assert.equal(panelRoot(ui).querySelector('.fd-l1-body'), body, '锁定按钮只切状态不重建列表');

    const frozen = JSON.stringify(ui.cs.blocks);
    body.scrollTop = 240;
    click(otherChip);
    assert.equal(JSON.stringify(ui.cs.blocks), frozen, '锁定时单格点击不得改权重');
    assert.match(ui.dom.body.querySelector('.fd-toast').textContent, /权重已锁定/);
    assert.equal(lockBtn.classList.contains('fd-lock-flash'), true, '拦截时锁按钮必须闪烁');
    assert.equal(panelRoot(ui).querySelector('.fd-l1-body'), body);
    assert.equal(body.scrollTop, 240, '被拦截时也不得重建列表或跳滚动');

    for (const selector of ['[data-fd-group-fill]', '[data-fd-group-clear]', '[data-fd-pool-fill]', '[data-fd-pool-clear]']) {
      const btn = panel.querySelector(selector);
      assert.ok(btn, `缺少权重快捷入口：${selector}`);
      click(btn);
      assert.equal(JSON.stringify(ui.cs.blocks), frozen, `锁定时 ${selector} 不得改权重`);
      assert.equal(panelRoot(ui).querySelector('.fd-l1-body'), body);
    }
    for (const preset of panel.querySelectorAll('[data-fd-preset]')) {
      click(preset);
      assert.equal(JSON.stringify(ui.cs.blocks), frozen, '锁定时预设不得改权重');
    }

    // 锁态跨重渲染保持：关闭再打开微面板，按钮/说明仍为锁定态。
    ui.microPanel.close();
    ui.microPanel.open(null, 'vibe');
    await tick(0);
    panel = panelRoot(ui);
    body = panel.querySelector('.fd-l1-body');
    const reopenedLock = panel.querySelector('#fd_daily_weights_lock');
    assert.equal(reopenedLock.textContent, '🛡️ 权重已锁');
    assert.equal(reopenedLock.getAttribute('aria-pressed'), 'true');
    assert.equal(panel.querySelector('#fd_weight_lock_note').getAttribute('hidden'), null);

    // 长按屏蔽同样被拦截（触屏指针类型才启动 400ms 长按）。
    const pressChip = panel.querySelector('[data-fd-mod="romance_sweet"]');
    dispatchEvent(pressChip, 'pointerdown', { pointerType: 'touch', clientX: 10, clientY: 10 });
    await tick(430);
    assert.equal(JSON.stringify(ui.cs.blocks), frozen, '锁定时长按不得屏蔽题材');
    dispatchEvent(pressChip, 'pointerup', { pointerType: 'touch', clientX: 10, clientY: 10 });
    assert.match(ui.dom.body.querySelector('.fd-toast').textContent, /权重已锁定/);
    await tick(620); // 等过长按后的 click 抑制窗口

    click(reopenedLock);
    assert.equal(ui.gs.dailyWeightsLocked, false);
    assert.equal(ui.host.extensionSettings.fate_director.dailyWeightsLocked, false, '解锁必须写回持久化');
    assert.equal(reopenedLock.textContent, '🛡️ 权重未锁');
    assert.equal(reopenedLock.getAttribute('aria-pressed'), 'false');
    assert.equal(panel.querySelector('#fd_weight_lock_note').hidden, true);
    const unlockedChip = panel.querySelector('[data-fd-mod="ensemble_banter"]');
    const unlockedBefore = unlockedChip.getAttribute('data-fd-state');
    click(unlockedChip);
    assert.notEqual(unlockedChip.getAttribute('data-fd-state'), unlockedBefore, '解锁后点击权重格应立即生效');
    assert.equal(panelRoot(ui).querySelector('.fd-l1-body'), body, '解锁后的改动仍走局部更新');
  } finally {
    ui.cleanup();
  }
});

test('UI-V2-18 日常预览控制行：重抽/上一条/取消撤回与 10 步历史封顶', async () => {
  const ui = await bootUiHarness();
  try {
    const first = await ui.lifecycle.armNextDailyCue({});
    assert.ok(first?.cardId, '应能挂起一张日常预览');
    ui.refresh();
    ui.microPanel.open(null, 'vibe');
    await tick(0);
    let panel = panelRoot(ui);
    let card = panel.querySelector('.fd-armed-preview-daily');
    assert.ok(card, '挂起预览应显示置顶预览卡');
    const controls = card.querySelector('.fd-armed-preview-controls');
    const kids = [...controls.children];
    assert.equal(kids.length, 4, '控制行固定为四件：重抽/上一条/弹性留白/取消');
    assert.equal(kids[0].id, 'fd_preview_daily_reroll');
    assert.equal(kids[0].textContent, '🔄 重抽');
    assert.equal(kids[1].id, 'fd_preview_daily_undo');
    assert.equal(kids[1].textContent, '↩️ 上一条');
    assert.notEqual(kids[1].getAttribute('disabled'), null, '无历史时上一条禁用');
    assert.equal(kids[2].className, 'fd-armed-preview-spacer', '中间留白弹性撑开，取消固定最右');
    assert.equal(kids[3].id, 'fd_preview_daily_cancel');
    assert.equal(kids[3].textContent, '✕');
    assert.ok(card.querySelector('.fd-armed-preview-body'), '正文位于独立 .fd-armed-preview-body 中');
    const cssText = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
    assert.match(cssText, /\.fd-armed-preview-body\s*\{[^}]*max-height\s*:\s*156px[^}]*overflow-y\s*:\s*auto/s, '预览正文可独立滚动，不撑开固定控制行');
    assert.match(cssText, /\.fd-armed-preview-spacer\s*\{[^}]*flex\s*:\s*1/s, '控制行中间必须有弹性留白');

    const ids = [first.cardId];
    const history = [];
    // 连续 11 次重抽：历史应封顶 10 步，最旧一条（first）被挤出。
    for (let i = 0; i < 11; i += 1) {
      panel = panelRoot(ui);
      click(panel, '#fd_preview_daily_reroll');
      await tick(1);
      const cue = ui.lifecycle.getArmedDailyCue();
      assert.ok(cue?.cardId, `第 ${i + 1} 次重抽后应有新预览`);
      assert.notEqual(cue.cardId, ids[ids.length - 1], '重抽不能原地返回同一张');
      ids.push(cue.cardId);
      history.push(ui.lifecycle.getDailyPreviewHistory().length);
      if (i === 0) {
        panel = panelRoot(ui);
        card = panel.querySelector('.fd-armed-preview-daily');
        assert.ok(card.querySelector('.fd-armed-preview-body'), '重抽后仍保留独立正文区');
        assert.equal(panel.querySelector('#fd_preview_daily_undo').getAttribute('disabled'), null, '有历史后上一条启用');
      }
    }
    assert.equal(Math.max(...history), 10, '历史栈最多保留 10 步');
    assert.equal(ui.lifecycle.getDailyPreviewHistory().length, 10);
    assert.equal(ui.lifecycle.getDailyPreviewHistory()[0].cardId, ids[1], '第 11 次重抽应挤出最旧的初始预览');

    // 连续撤销 10 次：回到第 1 次重抽后的状态，而不是初始状态（封顶语义）。
    for (let i = 0; i < 10; i += 1) {
      panel = panelRoot(ui);
      const undoBtn = panel.querySelector('#fd_preview_daily_undo');
      assert.ok(undoBtn && undoBtn.getAttribute('disabled') === null, `第 ${i + 1} 次撤回前上一条应可点`);
      click(undoBtn);
      await tick(1);
    }
    assert.equal(ui.lifecycle.getArmedDailyCue().cardId, ids[1], '10 步撤销后应停在第 1 次重抽结果');
    assert.equal(ui.lifecycle.getDailyPreviewHistory().length, 0);
    assert.notEqual(panelRoot(ui).querySelector('#fd_preview_daily_undo').getAttribute('disabled'), null, '历史清空后上一条再次禁用');

    // 取消 → 6 秒撤回提示；点撤回可恢复刚才取消的预览。
    const cancelledId = ui.lifecycle.getArmedDailyCue().cardId;
    click(panelRoot(ui), '#fd_preview_daily_cancel');
    await tick(0);
    assert.equal(ui.lifecycle.getArmedDailyCue(), null, '取消应清空挂起预览');
    panel = panelRoot(ui);
    assert.equal(panel.querySelector('.fd-armed-preview-daily'), null);
    const prompt = panel.querySelector('#fd_daily_undo_prompt');
    assert.ok(prompt, '取消后应显示撤回提示');
    assert.match(prompt.textContent, /已取消预览/);
    assert.equal(prompt.querySelector('#fd_preview_daily_undo_inline').textContent, '↩️ 撤回');
    assert.equal(ui.lifecycle.getDailyPreviewHistory()[0].cardId, cancelledId);
    click(prompt, '#fd_preview_daily_undo_inline');
    await tick(0);
    assert.equal(ui.lifecycle.getArmedDailyCue().cardId, cancelledId, '撤回必须恢复刚取消的挂起预览');
    panel = panelRoot(ui);
    assert.equal(panel.querySelector('#fd_daily_undo_prompt'), null, '撤回后提示必须消失');
    assert.ok(panel.querySelector('.fd-armed-preview-daily'));
    assert.equal(ui.lifecycle.getDailyPreviewHistory().length, 0, '撤回会弹出对应历史');
  } finally {
    ui.cleanup();
  }
});

test('UI-V2-19 手牌拆招换镜、10 步历史、焦点摘要与隐藏撤回', async () => {
  const ui = await bootUiHarness({ withArc: true });
  const originalRandom = Math.random;
  try {
    ui.gs.arcFogOfWar = false;
    ui.refresh();
    click(ui.dom.body.querySelector('.fd-hand-bubble'));
    let hand = ui.dom.body.querySelector('.fd-hand-popover');
    assert.ok(hand && hand.style.display !== 'none', '手牌浮层必须可打开');

    // 顶部固定动作行：换招 / 换镜 / 自选 / 全换 / 上一条。
    const toolButtons = [...hand.querySelector('.fd-hand-tools').children];
    assert.deepEqual(
      toolButtons.map((b) => b.getAttribute('data-fd-hand-action')),
      ['reroll-move', 'reroll-lens', 'manual-toggle', 'reroll', 'hand-undo'],
      '顶部动作行顺序应为 换招/换镜/自选/全换/上一条',
    );
    assert.equal(toolButtons[0].textContent, '🔄 换招');
    assert.equal(toolButtons[1].textContent, '🎯 换镜');
    assert.equal(toolButtons[2].textContent, '📋 自选');
    assert.equal(toolButtons[3].textContent, '🎲 全换');
    assert.equal(toolButtons[4].textContent, '↩️ 上一条');
    assert.notEqual(toolButtons[4].getAttribute('disabled'), null, '无历史时上一条禁用');

    const arc = ui.cs.activeArc;
    const initial = JSON.parse(JSON.stringify(arc.pendingHand));
    assert.ok(initial.vectorCard, '初始手牌应带 14 维镜头');
    click(hand, '[data-fd-hand-action="lock"]');
    assert.equal(arc.pendingHand.locked, true, '锁牌必须落盘');

    Math.random = () => 0.37; // 固定随机源，保证多次重抽结果可复现。
    // 只换招：主卡必换，镜头/暗牌/锁牌态分别保留。
    click(hand, '[data-fd-hand-action="reroll-move"]');
    let afterMove = JSON.parse(JSON.stringify(arc.pendingHand));
    assert.notEqual(afterMove.primaryCard.id, initial.primaryCard.id, '换招必须换掉当前主卡');
    assert.deepEqual(afterMove.vectorCard, initial.vectorCard, '换招必须保留镜头');
    assert.equal(afterMove.locked, true, '换招必须保留锁牌态');

    // 只换镜：招式（主/副卡）原样保留，镜头必换，锁牌态保留。
    click(hand, '[data-fd-hand-action="reroll-lens"]');
    const afterLens = JSON.parse(JSON.stringify(arc.pendingHand));
    assert.equal(afterLens.primaryCard.id, afterMove.primaryCard.id, '换镜必须保留主卡');
    assert.deepEqual(afterLens.secondaryCard, afterMove.secondaryCard, '换镜必须保留副卡');
    assert.notEqual(afterLens.vectorCard?.id, initial.vectorCard.id, '换镜必须换掉当前镜头');
    assert.equal(afterLens.locked, true, '换镜必须保留锁牌态');

    // 两次撤回先回到换镜前，再回到换招前（初始主卡+镜头）。
    click(hand, '[data-fd-hand-action="hand-undo"]');
    assert.deepEqual(arc.pendingHand, afterMove, '第一次上一条应回到换招后的手牌');
    click(hand, '[data-fd-hand-action="hand-undo"]');
    assert.equal(arc.pendingHand.primaryCard.id, initial.primaryCard.id, '第二次上一条应恢复初始主卡');
    assert.equal(arc.pendingHand.vectorCard.id, initial.vectorCard.id, '第二次上一条应恢复初始镜头');
    assert.equal(arc.pendingHand.locked, true, '撤回也必须恢复锁牌态');
    assert.notEqual(hand.querySelector('[data-fd-hand-action="hand-undo"]').getAttribute('disabled'), null, '撤销到底后上一条禁用');

    // 连续 11 次换招：历史只保留最近 10 步（最初状态被挤出）。
    ui.handPopover.clearHistory();
    const states = [JSON.parse(JSON.stringify(arc.pendingHand))];
    for (let i = 0; i < 11; i += 1) {
      click(hand, '[data-fd-hand-action="reroll-move"]');
      states.push(JSON.parse(JSON.stringify(arc.pendingHand)));
      assert.notEqual(states[states.length - 1].primaryCard.id, states[states.length - 2].primaryCard.id, `第 ${i + 1} 次换招必须换主卡`);
    }
    for (let i = 0; i < 10; i += 1) {
      const undo = hand.querySelector('[data-fd-hand-action="hand-undo"]');
      assert.equal(undo.getAttribute('disabled'), null, `第 ${i + 1} 次撤回前上一条应可点`);
      click(hand, undo);
    }
    assert.deepEqual(arc.pendingHand, states[1], '10 步撤回后应停在第 1 次换招之后的状态（最旧一步被挤出）');
    assert.notEqual(hand.querySelector('[data-fd-hand-action="hand-undo"]').getAttribute('disabled'), null, '10 步用尽后上一条禁用');

    // 加戏编辑区：招式+镜头摘要置顶、textarea 输入、保存加戏、可撤回。
    click(hand, '[data-fd-hand-action="focus"]');
    hand = ui.dom.body.querySelector('.fd-hand-popover');
    const editor = hand.querySelector('.fd-hand-focus-editor');
    assert.ok(editor, '加戏应展开编辑区');
    assert.equal(hand.querySelector('.fd-hand-body').children[0], editor, '加戏编辑区应位于手牌正文最上方');
    const summary = editor.querySelector('.fd-hand-focus-summary');
    assert.ok(summary, '编辑区顶部应有当前手牌摘要');
    const summaryLines = [...summary.querySelectorAll('.fd-hand-focus-summary-line')];
    assert.equal(summaryLines.length, 2, '摘要应包含招式与镜头两行');
    assert.match(summaryLines[0].textContent, /🎴 招式/);
    assert.ok(summaryLines[0].textContent.includes(arc.pendingHand.primaryCard.text), '摘要应显示当前主卡文案');
    assert.ok(summaryLines[1].textContent.includes(arc.pendingHand.vectorCard.text), '摘要应显示当前镜头文案');
    const focusInput = hand.querySelector('#fd_hand_focus_input');
    assert.equal(focusInput.tagName, 'TEXTAREA', '加戏输入应为多行 textarea');
    assert.equal((focusInput.getAttribute('placeholder') || '').includes('≤120 字'), true);
    assert.equal(hand.querySelector('[data-fd-hand-action="focus-save"]').textContent, '保存加戏');
    assert.equal(globalThis.document.activeElement, focusInput, '展开加戏后应聚焦输入框');
    setValue(hand, '#fd_hand_focus_input', '让旧信在灯下摊开');
    click(hand, '[data-fd-hand-action="focus-save"]');
    assert.equal(arc.beats[arc.stageIndex].beatFocusNote, '让旧信在灯下摊开', '保存加戏必须写入当前节焦点');
    assert.equal(hand.querySelector('.fd-hand-focus-editor'), null, '保存后编辑区应收起');
    click(hand, '[data-fd-hand-action="hand-undo"]');
    assert.equal(arc.beats[arc.stageIndex].beatFocusNote, '', '撤回必须恢复改加戏前的节焦点');

    // 织招轮「隐藏本轮」：浮层保留撤回入口，可撤回恢复与隐藏前相同的完整手牌。
    arc.turnsInBeat = 2;
    arc.manualRestOverride = null;
    ui.refresh();
    hand = ui.dom.body.querySelector('.fd-hand-popover');
    assert.ok(hand.querySelector('[data-fd-hand-action="rest"]'), '织招轮应显示隐藏本轮');
    const beforeRest = JSON.parse(JSON.stringify(arc.pendingHand));
    click(hand, '[data-fd-hand-action="rest"]');
    assert.equal(arc.pendingHand, null, '隐藏本轮必须清空挂起手牌');
    assert.equal(arc.manualRestOverride, 'force_rest');
    assert.equal(ui.handPopover.isOpen(), true, '隐藏后浮层仍保留，提供一键撤回');
    hand = ui.dom.body.querySelector('.fd-hand-popover');
    assert.ok(hand.querySelector('.fd-hand-hidden-body'));
    const hiddenUndo = hand.querySelector('.fd-hand-hidden-body [data-fd-hand-action="hand-undo"]');
    assert.equal(hiddenUndo.textContent, '↩️ 撤回隐藏');
    assert.equal(hiddenUndo.getAttribute('disabled'), null);
    click(hand, hiddenUndo);
    assert.ok(arc.pendingHand, '撤回隐藏必须恢复手牌');
    assert.deepEqual(arc.pendingHand, beforeRest, '撤回隐藏应恢复隐藏前的完整手牌');
    assert.equal(arc.manualRestOverride, null);
    assert.equal(ui.handPopover.isOpen(), true);
    assert.ok(hand.querySelector('.fd-hand-tools'));
  } finally {
    Math.random = originalRandom;
    ui.cleanup();
  }
});

test('UI-V2-20 移动端键盘视口、触控尺寸与主题按钮对比度样式', async () => {
  const ui = await bootUiHarness({ withArc: true });
  try {
    ui.gs.arcFogOfWar = false;
    const win = globalThis.window;
    const vvListeners = { resize: [], scroll: [] };
    const vv = {
      width: 375,
      height: 667,
      offsetTop: 0,
      addEventListener(type, fn) { (vvListeners[type] ||= []).push(fn); },
      removeEventListener(type, fn) {
        const list = vvListeners[type] || [];
        const index = list.indexOf(fn);
        if (index >= 0) list.splice(index, 1);
      },
    };
    win.visualViewport = vv;
    win.innerWidth = 375;
    win.innerHeight = 667;
    ui.refresh();
    click(ui.dom.body.querySelector('.fd-hand-bubble'));
    let hand = ui.dom.body.querySelector('.fd-hand-popover');
    // Wave A：未聚焦输入框且软键盘未弹出时，不得写入 --fw-vv-* 或挂键盘态类（防止误锁半屏）。
    assert.equal(hand.style.getPropertyValue('--fw-vv-height'), '', '未弹键盘时不得预设 --fw-vv-height');
    assert.equal(hand.style.getPropertyValue('--fw-vv-top'), '', '未弹键盘时不得预设 --fw-vv-top');
    assert.equal(hand.classList.contains('fw-kb-open'), false, '未弹键盘时不得进入键盘贴顶态');
    assert.equal(hand.classList.contains('fd-hand-keyboard-open'), false, '未编辑加戏时不进入键盘贴顶态');
    assert.ok(vvListeners.resize.length >= 1, '打开浮层应绑定 visualViewport resize');
    assert.ok(vvListeners.scroll.length >= 1, '打开浮层应绑定 visualViewport scroll');

    // 聚焦加戏输入：模拟真实焦点落在输入框内且键盘未弹时仍保持满屏安全态。
    click(hand, '[data-fd-hand-action="focus"]');
    hand = ui.dom.body.querySelector('.fd-hand-popover');
    const focusInput = hand.querySelector('#fd_hand_focus_input');
    assert.ok(focusInput, '加戏输入框必须存在');
    ui.dom.activeElement = focusInput;
    assert.equal(hand.classList.contains('fw-kb-open'), false, '键盘未弹出（高度=667）时不激活 fw-kb-open');
    assert.equal(hand.querySelector('.fd-hand-body').children[0].classList.contains('fd-hand-focus-editor'), true);
    assert.ok(hand.querySelector('[data-fd-hand-action="focus-save"]'), '保存加戏按钮必须留在可见编辑区内');
    assert.equal(hand.style.bottom, undefined, '浮层严禁使用 bottom 定位');
    assert.equal(hand.style.inset, undefined, '浮层严禁使用 inset 定位');
    assert.equal(hand.style.right, undefined, '浮层严禁右贴定位');

    // 模拟软键盘把可视高度压到 330px、offsetTop=40px：严格满足“移动端 + 焦点在输入框 + vv < 0.85*innerH”。
    vv.height = 330;
    vv.offsetTop = 40;
    for (const fn of [...vvListeners.resize]) fn({ type: 'resize' });
    assert.equal(hand.classList.contains('fw-kb-open'), true, '聚焦且软键盘弹出时应激活 fw-kb-open');
    assert.equal(hand.style.getPropertyValue('--fw-vv-height'), '330px', '键盘弹出后应实时更新可见高度变量');
    assert.equal(hand.style.getPropertyValue('--fw-vv-top'), '40px', '键盘弹出后应实时更新偏移变量');
    assert.ok(Number.isFinite(Number.parseFloat(hand.style.top)) && Number.parseFloat(hand.style.top) >= 8, '应始终给出动态 top');
    assert.ok(Number.isFinite(Number.parseFloat(hand.style.maxHeight)) && Number.parseFloat(hand.style.maxHeight) <= 330, 'max-height 必须约束在可见视口内');
    for (const fn of [...vvListeners.scroll]) fn({ type: 'scroll' });
    assert.equal(hand.querySelector('#fd_hand_focus_input') !== null, true, '视口变化后仍保留加戏输入');

    // 软键盘收起回弹至 667px：立即清除 fw-kb-open 与 --fw-vv-*。
    vv.height = 667;
    vv.offsetTop = 0;
    for (const fn of [...vvListeners.resize]) fn({ type: 'resize' });
    assert.equal(hand.classList.contains('fw-kb-open'), false, '键盘收起后应立即移除 fw-kb-open');
    assert.equal(hand.style.getPropertyValue('--fw-vv-height'), '', '键盘收起后应立即清除 --fw-vv-height');
    assert.equal(hand.style.getPropertyValue('--fw-vv-top'), '', '键盘收起后应立即清除 --fw-vv-top');

    // 关闭浮层必须解绑 visualViewport 监听（避免会话结束/切聊后残留）。
    ui.handPopover.close();
    assert.equal(vvListeners.resize.length, 0, '关闭浮层应解绑 visualViewport resize');
    assert.equal(vvListeners.scroll.length, 0, '关闭浮层应解绑 visualViewport scroll');

    const css = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
    const baseBlock = css.match(/\.fd-hand-popover\s*\{([^}]*)\}/s);
    assert.ok(baseBlock, '缺少 .fd-hand-popover 基础样式');
    assert.match(baseBlock[1], /position:\s*fixed/);
    assert.match(baseBlock[1], /touch-action:\s*pan-y/);
    assert.doesNotMatch(baseBlock[1], /(^|[;{\s])(bottom|inset)\s*:/, '手牌浮层基础样式不得出现 bottom/inset');
    const keyboardBlock = css.match(/\.fd-hand-popover\.fd-hand-keyboard-open\s*\{([^}]*)\}/s);
    assert.ok(keyboardBlock, '缺少键盘贴顶态样式');
    assert.match(keyboardBlock[1], /top:\s*calc\(var\(--fw-vv-top,\s*0px\)\s*\+\s*8px\)\s*!important/, '键盘态 top 必须绑定 --fw-vv-top');
    assert.match(keyboardBlock[1], /max-height:\s*calc\(var\(--fw-vv-height,\s*100dvh\)\s*-\s*16px\)\s*!important/, '键盘态 max-height 必须绑定 --fw-vv-height');
    assert.doesNotMatch(keyboardBlock[1], /(^|[;{\s])(bottom|inset)\s*:/, '键盘态不得使用 bottom/inset');

    // 移动端触控与圆形主题按钮样式。
    // 工坊 2.0 会在文件末尾追加自己的 768px 媒体块；必须选取真正包含手牌工具规则的那一块，
    // 不能盲取最后一个同名断点。
    const mobileBlocks = [...css.matchAll(/@media\s*\(max-width:\s*768px\)\s*\{/g)].map((m) => {
      let depth = 1, i = m.index + m[0].length;
      for (; i < css.length && depth > 0; i++) {
        if (css[i] === '{') depth++;
        else if (css[i] === '}') depth--;
      }
      return css.slice(m.index, i);
    });
    const mobileBlock = mobileBlocks.find((block) => block.includes('.fd-hand-tools .fd-btn'));
    assert.ok(mobileBlock, '缺少手牌工具移动端媒体块');
    assert.match(mobileBlock, /\.fd-hand-tools \.fd-btn[\s\S]*?min-height:\s*30px/, '移动端手牌工具按钮至少 30px');
    assert.match(mobileBlock, /\.fd-hand-quick \.fd-btn[\s\S]*?min-height:\s*30px/, '移动端快捷换节按钮至少 30px');
    assert.match(mobileBlock, /\.fd-review-star[\s\S]*?width:\s*30px;\s*height:\s*30px/, '移动端主题星标至少 30px');
    const chipBlock = css.match(/\.fd-review-theme-chip\s*\{([^}]*)\}/s);
    assert.ok(chipBlock, '缺少故事链主题胶囊样式');
    assert.match(chipBlock[1], /background-color:\s*var\(--fd-bg-base,\s*#181a20\)/);
    assert.match(chipBlock[1], /color:\s*var\(--fd-text\)/);
    const circleBlock = css.match(/\.fd-review-star,\s*\.fd-review-theme-remove,\s*\.fd-arc-theme-star,\s*\.fd-arc-theme-remove\s*\{([^}]*)\}/s);
    assert.ok(circleBlock, '缺少主题 ★/✦/× 圆钮样式');
    assert.match(circleBlock[1], /background-color:\s*var\(--fd-bg-base,\s*#181a20\)/);
    assert.match(circleBlock[1], /color:\s*var\(--fd-text\)/);
    assert.match(circleBlock[1], /border-radius:\s*50%/);
    assert.match(circleBlock[1], /width:\s*28px;\s*height:\s*28px/);
    assert.match(css, /\.fd-review-star\.fd-on,\s*\.fd-arc-theme-chip\.fd-primary \.fd-arc-theme-star\s*\{[^}]*color:\s*var\(--fd-text\)/s);
    const checkedBlock = css.match(/\.fd-review-check input\[type="checkbox"\]:checked,\s*\.fd-review-memo-check input\[type="checkbox"\]:checked\s*\{([^}]*)\}/s);
    assert.ok(checkedBlock, '缺少复选框选中态样式');
    assert.match(checkedBlock[1], /background-color:\s*var\(--fd-text\)/);
    assert.match(checkedBlock[1], /border-color:\s*var\(--fd-text\)/);
    assert.match(css, /\.fd-review-check input\[type="checkbox"\]::after,[\s\S]*?color:\s*var\(--fd-bg-base,\s*#181a20\)/);

    // 主题回退与显式主题前景/背景组合的对比度必须 ≥ 4.5:1。
    const luminance = (hex) => {
      const channels = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
        .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
    };
    const contrast = (fg, bg) => {
      const a = luminance(fg);
      const b = luminance(bg);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    };
    const themePairs = [
      ['#e5e7eb', '#181a20', 'native 回退'],
      ['#f3f4f6', '#14161b', 'modern'],
      ['#eceff4', '#22242c', 'j-modern'],
      ['#f2ece0', '#1a1d24', 'washi'],
      ['#fecaca', '#3c2426', 'native 删除悬停'],
      ['#fecaca', '#392126', 'modern 删除悬停'],
      ['#fecaca', '#553234', 'j-modern 删除悬停'],
      ['#fecaca', '#3d1b1a', 'washi 删除悬停'],
    ];
    for (const [fg, bg, name] of themePairs) {
      assert.ok(contrast(fg, bg) >= 4.5, `${name} 对比度不足 4.5:1（${fg} on ${bg} = ${contrast(fg, bg).toFixed(2)}）`);
    }
  } finally {
    ui.cleanup();
  }
});
