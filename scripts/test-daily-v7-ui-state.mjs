/**
 * v7.1 UI 状态回归测试（Wave 2 Part 5）。
 * 覆盖：正/负板块折叠本机持久化与容错、权重锁对比例尺/口味胶囊/模块权重/三态门控的边界、
 * FateWeavePack v1 极性/受众/负面三支往返与旧包兼容、总体注入检视器日常摘要格式化。
 * 运行：node --test scripts/test-daily-v7-ui-state.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { getGlobalSettings, getChatState } from '../src/storage.js';
import { loadBaseData, getMergedRuntimeData } from '../src/dataLoader.js';
import { createLifecycleController } from '../src/lifecycle.js';
import {
  createMicroPanel,
  normalizePolarityFoldState,
  readPolarityFoldState,
  writePolarityFoldState,
  POLARITY_FOLD_STORAGE_KEY,
} from '../src/ui/microPanel.js';
import { formatDailyEngineSummary } from '../src/ui/promptPreview.js';
import { createPromptInspectorModal } from '../src/ui/promptInspectorModal.js';
import { normalizeFateWeavePack } from '../src/core/workshopModel.js';
import { validatePack, buildPackExport } from '../src/core/workshopValidator.js';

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
    this.scrollTop = 0;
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
  focus() { if (fakeDocument) fakeDocument.activeElement = this; }
  blur() { if (fakeDocument && fakeDocument.activeElement === this) fakeDocument.activeElement = null; }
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

function click(target) {
  assert.ok(target, 'click: target missing');
  return dispatchEvent(target, 'click');
}

function createMockHost() {
  const host = {
    chat: [{ is_user: true, mes: '开场第一句' }],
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
      chatId: 'chat-v71-ui',
      chat: host.chat,
      chatMetadata: host.chatMetadata,
      extensionSettings: host.extensionSettings,
      groupId: host.groupId,
      characterId: host.characterId,
      name2: host.name2,
    }),
    setExtensionPrompt(key, val) { host.extensionPrompts[key] = val; },
    saveSettingsDebounced() {},
    saveMetadata() {},
    getRequestHeaders() { return { 'Content-Type': 'application/json', 'X-CSRF-Token': 'csrf-test' }; },
  };
  return host;
}

async function bootMicroPanel() {
  const dom = installFakeDom();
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
  let microPanel = null;
  const refresh = () => { microPanel?.render(); };
  microPanel = createMicroPanel({
    host,
    lifecycle,
    getProbe: () => ({ turnCount: 1 }),
    getGlobalSettings: () => getGlobalSettings(host),
    getChatState: () => getChatState(host),
    getRuntimeData: () => runtimeData,
    onStateChanged: refresh,
    onOpenWorkbench: () => {},
    onOpenArcReview: () => {},
    onOpenPromptInspector: () => {},
    onOpenHandPopover: () => {},
    onOverlayVisibilityChanged: () => {},
    onSetDisplayMode: () => {},
  });
  microPanel.open(null, 'vibe');
  await tick(0);
  const panel = () => dom.body.querySelector('.fd-l1-panel');
  return {
    dom, host, gs, cs, microPanel, runtimeData, panel,
    close() {
      try { microPanel.close(); } catch { /* noop */ }
      dom.restore();
    },
  };
}

function makeStorage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    getItem(key) { return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null; },
    setItem(key, value) { data[key] = String(value); },
    removeItem(key) { delete data[key]; },
  };
}

// ===================== 1. 折叠本机持久化 =====================

test('v71-UI-1 正/负板块折叠态：默认全展开、只写 localStorage、损坏 JSON 容错', () => {
  const store = makeStorage();
  assert.deepEqual(normalizePolarityFoldState(null), { positive: true, negative: true });
  assert.deepEqual(normalizePolarityFoldState({ positive: false }), { positive: false, negative: true });
  assert.deepEqual(readPolarityFoldState(store), { positive: true, negative: true });

  assert.equal(writePolarityFoldState({ positive: true, negative: false }, store), true);
  assert.equal(store.data[POLARITY_FOLD_STORAGE_KEY], '{"positive":true,"negative":false}');
  assert.deepEqual(readPolarityFoldState(store), { positive: true, negative: false });

  const corrupt = makeStorage({ [POLARITY_FOLD_STORAGE_KEY]: '{not-json' });
  assert.deepEqual(readPolarityFoldState(corrupt), { positive: true, negative: true });
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.deepEqual(readPolarityFoldState(broken), { positive: true, negative: true });
  assert.equal(writePolarityFoldState({ positive: false, negative: false }, broken), false);
  assert.equal(writePolarityFoldState({ positive: false, negative: false }, null), false);
});

test('v71-UI-2 微面板折叠交互：点击只写本机、重开保持，不写入 globalSettings', async () => {
  const store = makeStorage();
  const previousLocalStorage = globalThis.localStorage;
  globalThis.localStorage = store;
  const ui = await bootMicroPanel();
  try {
    let panel = ui.panel();
    const sections = panel.querySelectorAll('[data-fd-polarity-section]');
    assert.equal(sections.length, 2, '应有正/负两个大板块');
    for (const section of sections) assert.equal(section.classList.contains('fd-polarity-collapsed'), false, '默认全部展开');
    assert.equal(store.data[POLARITY_FOLD_STORAGE_KEY], undefined, '初始不应写入本机存储');

    const negSection = panel.querySelector('[data-fd-polarity-section="negative"]');
    const negToggle = panel.querySelector('[data-fd-polarity-toggle="negative"]');
    click(negToggle);
    assert.equal(negSection.classList.contains('fd-polarity-collapsed'), true, '点击后立即折叠');
    assert.equal(negToggle.getAttribute('aria-expanded'), 'false');
    assert.deepEqual(JSON.parse(store.data[POLARITY_FOLD_STORAGE_KEY]), { positive: true, negative: false });
    assert.equal(Object.prototype.hasOwnProperty.call(ui.gs, POLARITY_FOLD_STORAGE_KEY), false, '不得污染全局设置');

    ui.microPanel.close();
    ui.microPanel.open(null, 'vibe');
    await tick(0);
    panel = ui.panel();
    const reopened = panel.querySelector('[data-fd-polarity-section="negative"]');
    assert.equal(reopened.classList.contains('fd-polarity-collapsed'), true, '重开后折叠态保持');
    assert.equal(panel.querySelector('[data-fd-polarity-section="positive"]').classList.contains('fd-polarity-collapsed'), false);

    // 再次点击展开并写回。
    click(panel.querySelector('[data-fd-polarity-toggle="negative"]'));
    assert.equal(reopened.classList.contains('fd-polarity-collapsed'), false);
    assert.deepEqual(JSON.parse(store.data[POLARITY_FOLD_STORAGE_KEY]), { positive: true, negative: true });
  } finally {
    ui.close();
    if (previousLocalStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previousLocalStorage;
  }
});

test('v71-UI-3 折叠态损坏/存储不可用时打开微面板不崩溃并回退默认展开', async () => {
  const previousLocalStorage = globalThis.localStorage;
  globalThis.localStorage = {
    getItem() { return '{broken'; },
    setItem() { throw new Error('quota'); },
  };
  const ui = await bootMicroPanel();
  try {
    const panel = ui.panel();
    assert.ok(panel, '微面板应正常打开');
    const sections = panel.querySelectorAll('[data-fd-polarity-section]');
    assert.equal(sections.length, 2);
    for (const section of sections) assert.equal(section.classList.contains('fd-polarity-collapsed'), false);
    // 写入失败也不得影响交互。
    assert.doesNotThrow(() => click(panel.querySelector('[data-fd-polarity-toggle="positive"]')));
  } finally {
    ui.close();
    if (previousLocalStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previousLocalStorage;
  }
});

// ===================== 2. 权重锁边界 =====================

test('v71-UI-4 权重锁：拦截比例尺/口味胶囊/模块权重，但放行场景门控三态', async () => {
  const ui = await bootMicroPanel();
  try {
    let panel = ui.panel();
    assert.ok(panel.querySelector('#fd_negative_ratio'), '应存在负面比例尺');
    assert.equal(ui.gs.dailyWeightsLocked, false);

    // 先确认未锁时三态切换可用（作为后续锁态对照）。
    const beforeMode = ui.cs.dailyAudienceMode;
    click(panel.querySelector('[data-fd-audience="solo"]'));
    assert.equal(ui.cs.dailyAudienceMode, 'solo', '未锁时点击三态应写入 chatState');
    assert.notEqual(ui.cs.dailyAudienceMode, beforeMode);

    // 锁定。
    const lockBtn = panel.querySelector('#fd_daily_weights_lock');
    click(lockBtn);
    assert.equal(ui.gs.dailyWeightsLocked, true);
    assert.equal(ui.host.extensionSettings.fate_director.dailyWeightsLocked, true, '锁态应持久化到扩展设置');
    assert.equal(lockBtn.textContent, '🛡️ 权重已锁');
    assert.equal(lockBtn.getAttribute('aria-pressed'), 'true');

    // 口味胶囊被拦截。
    const ratioBefore = ui.gs.dailyNegativeRatio;
    click(panel.querySelector('[data-fd-ratio-preset="0"]'));
    assert.equal(ui.gs.dailyNegativeRatio, ratioBefore, '锁定时口味胶囊不得修改负面比例');
    assert.match(ui.dom.body.querySelector('.fd-toast')?.textContent || '', /权重已锁定/);
    assert.equal(lockBtn.classList.contains('fd-lock-flash'), true, '拦截时锁按钮应闪烁');

    // 模块权重被拦截且不重建 DOM、不丢滚动。
    const chip = panel.querySelector('[data-fd-mod="life_friction"]');
    const frozenBlocks = JSON.stringify(ui.cs.blocks);
    panel.querySelector('.fd-l1-body').scrollTop = 160;
    click(chip);
    assert.equal(JSON.stringify(ui.cs.blocks), frozenBlocks, '锁定时模块权重不得变化');
    assert.equal(ui.panel(), panel, '被拦截时不得重建微面板');
    assert.equal(panel.querySelector('.fd-l1-body').scrollTop, 160, '被拦截时滚动位置必须保持');

    // 比例尺 input/change 均被拦截并回弹显示。
    const slider = panel.querySelector('#fd_negative_ratio');
    slider.value = '80';
    dispatchEvent(slider, 'input');
    assert.equal(ui.gs.dailyNegativeRatio, ratioBefore, '锁定时拖动比例尺不得改设置');
    assert.equal(slider.value, String(ratioBefore), '锁定时比例尺应回弹到原值');
    slider.value = '60';
    dispatchEvent(slider, 'change');
    assert.equal(ui.gs.dailyNegativeRatio, ratioBefore, '锁定时比例尺 change 不得改设置');
    assert.equal(slider.value, String(ratioBefore));

    // 三态门控在锁态仍放行。
    click(panel.querySelector('[data-fd-audience="group"]'));
    assert.equal(ui.cs.dailyAudienceMode, 'group', '锁定时三态门控必须仍可切换');
    assert.equal(ui.panel(), panel, '切三态不得重建微面板');
    const groupBtn = panel.querySelector('[data-fd-audience="group"]');
    assert.equal(groupBtn.classList.contains('fd-active'), true);
    assert.equal(groupBtn.getAttribute('aria-pressed'), 'true');

    // 解锁后恢复可改。
    click(lockBtn);
    assert.equal(ui.gs.dailyWeightsLocked, false);
    assert.equal(ui.host.extensionSettings.fate_director.dailyWeightsLocked, false);
    const unlocked = panel.querySelector('[data-fd-ratio-preset="40"]');
    click(unlocked);
    assert.equal(ui.gs.dailyNegativeRatio, 40, '解锁后口味胶囊应立即生效');
    assert.equal(ui.host.extensionSettings.fate_director.dailyNegativeRatio, 40, '比例应持久化');
    assert.equal(panel.querySelector('[data-fd-ratio-preset="40"]').classList.contains('fd-active'), true);
  } finally {
    ui.close();
  }
});

// ===================== 3. FateWeavePack v1 往返与旧包兼容 =====================

function makeModernPack() {
  return {
    schema: 'fate_weave_pack_v1',
    packId: 'ui_state_pack',
    name: 'UI 状态测试包',
    version: '1.0.0',
    author: 'tester',
    description: 'v7.1 极性/受众/负面三支往返测试',
    enabled: true,
    daily: {
      customModules: [{
        id: 'cm_rain_shop', name: '雨夜杂货铺', icon: '🌧️', color: '#4a6fa5',
        domains: ['life', 'social'], description: '雨夜杂货铺的日常',
        polarity: 'negative', audience: 'need_group',
      }],
      cards: [{
        id: 'cm_rain_shop_01', moduleId: 'cm_rain_shop', title: '屋檐滴水',
        text: '雨珠顺着屋檐连成一线，打在门槛外的铁皮桶里，屋里的人都没有先开口。',
        level: 'L2', intensity: 2, mood: 'quiet', subtags: ['雨夜'], motifs: ['雨'], contextReq: [],
        polarity: 'positive', audience: 'solo_ok',
      }],
      foreshadowings: [{
        id: 'seed_rain_01', name: '雨里的账本', minDelay: 2, maxDelay: 4,
        stage1: '柜台底下压着一本被雨水泡皱的账本，页角还粘着旧车票。',
        stage2: '账本翻到最后一页，墨迹里夹着一个人名，和门外雨声同时安静下来。',
        branches: { ferment: '账本在暗处慢慢受潮', stalemate: '账本被人悄悄换走', erupt: '账本被当众翻开' },
        domains: ['life'], polarity: 'negative', audience: 'need_duo',
      }],
    },
  };
}

function makeLegacyPack() {
  return {
    schema: 'fate_weave_pack_v1',
    packId: 'ui_legacy_pack',
    name: '旧包',
    version: '1.0.0',
    author: 'tester',
    description: '无 polarity/audience 与负向三支的旧包',
    enabled: true,
    daily: {
      customModules: [{
        id: 'cm_old', name: '旧模块', icon: '📦', color: '#777777',
        domains: ['life'], description: '旧数据',
      }],
      cards: [{
        id: 'cm_old_01', moduleId: 'cm_old', title: '旧卡',
        text: '旧卡上只有最朴素的日常描写，没有新字段。',
        level: 'L1', intensity: 1, mood: 'quiet', subtags: ['旧'], motifs: ['旧'], contextReq: [],
      }],
      foreshadowings: [{
        id: 'seed_old_01', name: '旧伏笔', minDelay: 2, maxDelay: 5,
        stage1: '旧伏笔的第一段线索。', stage2: '旧伏笔的第二段线索。',
        branches: { warm: '旧温暖回收', comedic: '旧喜剧回收', suspense: '旧悬疑回收' },
        domains: ['life'],
      }],
    },
  };
}

test('v71-UI-5 FateWeavePack v1 往返保真 polarity/audience/负面三支', () => {
  const pack = makeModernPack();
  const normalized = normalizeFateWeavePack(pack);
  assert.equal(normalized.daily.customModules[0].polarity, 'negative');
  assert.equal(normalized.daily.customModules[0].audience, 'need_group');
  assert.equal(normalized.daily.cards[0].polarity, 'positive');
  assert.equal(normalized.daily.cards[0].audience, 'solo_ok');
  assert.equal(normalized.daily.foreshadowings[0].polarity, 'negative');
  assert.equal(normalized.daily.foreshadowings[0].audience, 'need_duo');
  assert.deepEqual(normalized.daily.foreshadowings[0].branches, {
    ferment: '账本在暗处慢慢受潮', stalemate: '账本被人悄悄换走', erupt: '账本被当众翻开',
  });

  const valid = validatePack(pack, {});
  assert.equal(valid.ok, true, `新字段包应通过校验：${JSON.stringify(valid.errors)}`);
  const exported = buildPackExport(pack, {});
  assert.equal(exported.ok, true, `新字段包应可导出：${JSON.stringify(exported.errors)}`);
  const reparsed = JSON.parse(exported.json);
  const back = normalizeFateWeavePack(reparsed);
  assert.equal(back.daily.customModules[0].polarity, 'negative');
  assert.equal(back.daily.customModules[0].audience, 'need_group');
  assert.equal(back.daily.cards[0].polarity, 'positive');
  assert.equal(back.daily.cards[0].audience, 'solo_ok');
  assert.equal(back.daily.foreshadowings[0].polarity, 'negative');
  assert.equal(back.daily.foreshadowings[0].audience, 'need_duo');
  assert.deepEqual(back.daily.foreshadowings[0].branches, {
    ferment: '账本在暗处慢慢受潮', stalemate: '账本被人悄悄换走', erupt: '账本被当众翻开',
  });
  assert.equal(validatePack(reparsed, {}).ok, true, '导出后再次校验应通过');
});

test('v71-UI-6 旧包缺 polarity/audience/负面三支时按默认值兼容合并', () => {
  const pack = makeLegacyPack();
  const normalized = normalizeFateWeavePack(pack);
  assert.equal(normalized.daily.customModules[0].polarity, 'positive', '旧自建模块默认正面');
  assert.equal(normalized.daily.customModules[0].audience, 'need_duo', '旧自建模块默认双人');
  assert.equal(normalized.daily.cards[0].polarity, '*', '旧自建卡默认通用 *');
  assert.equal(normalized.daily.cards[0].audience, 'need_duo', '旧自建卡默认双人');
  assert.equal(normalized.daily.foreshadowings[0].polarity, '*');
  assert.equal(normalized.daily.foreshadowings[0].audience, 'need_duo');
  assert.equal(normalized.daily.foreshadowings[0].branches.warm, '旧温暖回收');
  assert.equal(normalized.daily.foreshadowings[0].branches.ferment, '', '旧包缺负向三支时补空串');
  assert.equal(normalized.daily.foreshadowings[0].branches.stalemate, '');
  assert.equal(normalized.daily.foreshadowings[0].branches.erupt, '');

  const valid = validatePack(pack, {});
  assert.equal(valid.ok, true, `旧包应兼容通过校验：${JSON.stringify(valid.errors)}`);
  const exported = buildPackExport(pack, {});
  assert.equal(exported.ok, true, `旧包应可导出：${JSON.stringify(exported.errors)}`);
  const reparsed = JSON.parse(exported.json);
  assert.equal(normalizeFateWeavePack(reparsed).daily.foreshadowings[0].branches.warm, '旧温暖回收');
});

// ===================== 4. 检视器日常摘要 =====================

test('v71-UI-7 检视器摘要格式化：正面/负面、配比、三态门控与空池降级提示', () => {
  const positive = formatDailyEngineSummary({
    polarity: 'positive', requestedPolarity: 'positive', negativeRatio: 20, audienceMode: 'solo',
  });
  assert.match(positive.polarityText, /本轮命中极性：☀️ 正面/);
  assert.equal(positive.polarityText.includes('回退'), false);
  assert.equal(positive.ratioText, '当前极性配比：正 80% / 负 20%');
  assert.equal(positive.audienceText, '场景门控：独处');
  assert.equal(positive.fallback, false);

  const negative = formatDailyEngineSummary({
    polarity: 'negative', requestedPolarity: 'negative', negativeRatio: 70, audienceMode: 'duo',
  });
  assert.match(negative.polarityText, /本轮命中极性：⚡ 负面/);
  assert.equal(negative.ratioText, '当前极性配比：正 30% / 负 70%');
  assert.equal(negative.audienceText, '场景门控：双人');

  const fallback = formatDailyEngineSummary({
    polarity: 'positive', requestedPolarity: 'negative', negativeRatio: 100, audienceMode: 'group',
  });
  assert.match(fallback.polarityText, /本轮命中极性：☀️ 正面/);
  assert.match(fallback.polarityText, /原抽负面，因合法候选为空自动回退正面/);
  assert.equal(fallback.fallback, true);
  assert.equal(fallback.ratioText, '当前极性配比：正 0% / 负 100%');
  assert.equal(fallback.audienceText, '场景门控：群像');

  const unknown = formatDailyEngineSummary({ polarity: null, requestedPolarity: null, negativeRatio: 0, audienceMode: 'duo' });
  assert.equal(unknown.polarityText, '本轮命中极性：发送时抽取');
  assert.equal(unknown.ratioText, '当前极性配比：正 100% / 负 0%');
  assert.equal(unknown.audienceText, '场景门控：双人');
  assert.equal(unknown.fallback, false);
});

test('v71-UI-8 检视器无上轮报告时默认打开下轮预览并展示极性/配比/门控摘要', async () => {
  const dom = installFakeDom();
  const host = createMockHost();
  const gs = getGlobalSettings(host);
  gs.dailyNegativeRatio = 55;
  const cs = getChatState(host);
  cs.dailyAudienceMode = 'solo';
  const base = await loadBaseData();
  const runtimeData = getMergedRuntimeData(base, gs);
  const inspector = createPromptInspectorModal({
    host,
    getGlobalSettings: () => getGlobalSettings(host),
    getChatState: () => getChatState(host),
    getRuntimeData: () => runtimeData,
    // lifecycle 在无上轮报告时返回的占位对象。
    getLastReport: () => ({
      status: 'never', timestamp: 0, turnIndex: 0,
      reasonText: '尚未开局 · 发送消息后随机判定', summaryTitle: '', charCount: 0, estTokens: 0,
      composedPrompt: '', segmentsMeta: [], valveMode: 'open', eventDieTarget: null,
      storyHandSummary: '', dailySummary: '', decisionXray: null, injectSlot: null, deliveryCheck: null,
    }),
    getArmedDailyCue: () => null,
    getArmedRoll: () => null,
    getArmedEventRoll: () => null,
  });
  try {
    inspector.open();
    assert.equal(inspector.getActiveTab(), 'preview', '无上轮报告时必须默认预览');
    const panel = dom.body.querySelector('.fd-prompt-inspector');
    assert.ok(panel);
    assert.equal(panel.querySelector('[data-fd-inspector-daily]')?.getAttribute('data-fd-inspector-daily'), 'preview');
    const items = panel.querySelectorAll('.fd-inspector-daily-item').map((x) => x.textContent);
    assert.ok(items.some((t) => /本轮命中极性：\s*(☀️ 正面|⚡ 负面|发送时抽取)/.test(t)), `应展示本轮极性：${items.join(' | ')}`);
    assert.ok(items.some((t) => /当前极性配比：正 45% \/ 负 55%/.test(t)), `应展示配比：${items.join(' | ')}`);
    assert.ok(items.some((t) => /场景门控：\s*独处/.test(t)), `应展示门控：${items.join(' | ')}`);
    assert.ok(panel.querySelector('[data-fd-inspector-tab="preview"]')?.classList.contains('fd-active'));
  } finally {
    inspector.destroy();
    dom.restore();
  }
});
