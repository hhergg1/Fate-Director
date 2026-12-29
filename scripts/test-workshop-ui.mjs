import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { getGlobalSettings, getChatState } from '../src/storage.js';
import { loadBaseData, getMergedRuntimeData } from '../src/dataLoader.js';
import { createDefaultGlobalSettings, createDefaultChatState } from '../src/core/schema.js';
import { getMergedDailyLexicon, getMergedStoryLexicon, invalidateLexiconCache, inspectItemTriggerStatus } from '../src/core/lexiconRegistry.js';
import { validatePack } from '../src/core/workshopValidator.js';
import { createWorkbenchModal, resolveWorkbenchTarget } from '../src/ui/workbenchModal.js';
import {
  createWorkshopView, prepareData, shimFromRuntime, collectBoardEntries, filterBoardEntries,
  paginateEntries, countSection, applyWorkshopAction, mergeImportedPack, buildTrialPayload,
  isArmableTrial, normalizeForeshadowMode, mergeForeshadowTrialResults, PAGE_SIZE, TRACKS, SECTIONS,
  SECTION_GUIDE, LOCAL_USER_PACK_ID, isTwoColumnSection,
  sectionMeta, parseBatchWords, renderSlotCardPreview, pickRandomWords, buildSlotTrial,
  sectionMappingInfo,
} from '../src/ui/workshopView.js';
import {
  createEditorState, applyEditorInput, applyEditorAction, buildEditorPayload, renderWorkshopEditor,
  syncEditorLive, randomizePreview, buildDraftPreview, buildDraftLint, splitWords, collectAllSlotTables,
  renderSlotTemplate, highlightSlotTokens, parseGroupsToText, furnaceWords, furnaceDuplicateInfo,
  DOMAIN_OPTIONS, PHASE_META, domainLabel, editorTitle,
  normalizeBatchText, seededRng,
} from '../src/ui/workshopEditorModal.js';
import { buildAiExpansionPrompt, extractPackJson, collectPromptReference } from '../src/ui/workshopPrompt.js';
import { DAILY_SECTION_META } from '../src/constants.js';
import { registerEscapeLayer } from '../src/ui/dom.js';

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


// ===================== 工作坊 UI 测试辅助 =====================

const BASE = await loadBaseData();

function fullLex(gs) {
  return {
    daily: getMergedDailyLexicon(BASE, gs, { activeOnly: false }),
    story: getMergedStoryLexicon(BASE.storyLexicon, gs, { activeOnly: false }),
  };
}

function activeLex(gs) {
  return {
    daily: getMergedDailyLexicon(BASE, gs, { activeOnly: true }),
    story: getMergedStoryLexicon(BASE.storyLexicon, gs, { activeOnly: true }),
  };
}

function partsOf(gs) {
  const w = gs.workshop || {};
  return {
    packs: Array.isArray(w.packs) ? w.packs : Object.values(w.packs || {}),
    local: (Array.isArray(w.packs) ? w.packs : Object.values(w.packs || {})).find((p) => p && p.packId === LOCAL_USER_PACK_ID) || null,
    overrides: w.officialOverrides || {},
    disabled: w.disabledIds || {},
  };
}

function makeViewHarness(opts = {}) {
  const { onTrial, onArmTrial, trialResult, noCallbacks = false } = opts;
  const dom = installFakeDom();
  const host = createMockHost();
  const gs = getGlobalSettings(host);
  const cs = getChatState(host);
  let runtimeData = getMergedRuntimeData(BASE, gs);
  const calls = { trial: [], armTrial: [], commit: 0, stateChanged: 0, subTab: [], weights: [], scroll: [] };
  // 测试可注入提交实现（返回 {ok:false}、抛错或 Promise），默认保持同步成功。
  const control = opts.control || (opts.commit ? { commit: opts.commit } : {});
  let rebuilds = 0;
  const rebuild = () => {
    invalidateLexiconCache();
    runtimeData = getMergedRuntimeData(BASE, gs);
    rebuilds += 1;
  };
  const viewOptions = {
    getGlobalSettings: () => gs,
    getChatState: () => cs,
    getRuntimeData: () => runtimeData,
    getWorkshopLexicon: () => fullLex(gs),
    ensureModuleWeight: (id) => {
      calls.weights.push(id);
      if (!cs.blocks || typeof cs.blocks !== 'object') cs.blocks = {};
      const cur = cs.blocks[id];
      if (cur === undefined || cur === null || cur === '' || cur === 'off') cs.blocks[id] = 'x1';
    },
    commit: () => {
      calls.commit += 1;
      const settle = (result) => {
        if (!result || result.ok !== false) {
          rebuild();
          calls.stateChanged += 1;
        }
        return result;
      };
      if (typeof control.commit === 'function') {
        const result = control.commit({ calls, gs, cs });
        if (result && typeof result.then === 'function') return result.then(settle);
        return settle(result);
      }
      return settle(undefined);
    },
    rerender: () => { hostEl.innerHTML = view.render(); },
    scrollTop: (v) => { calls.scroll.push(v); },
    setSubTab: (t) => { calls.subTab.push(t); },
  };
  if (!noCallbacks) {
    viewOptions.onTrial = onTrial || (async (payload) => {
      calls.trial.push(payload);
      return trialResult || { ok: true, mode: 'preview', prompt: '[Fate & Weave 导演总令]\n模拟试演总令', message: '试演预览已生成' };
    });
    viewOptions.onArmTrial = onArmTrial || (async (payload) => {
      calls.armTrial.push(payload);
      return trialResult || { ok: true, armed: true, prompt: '[Fate & Weave 导演总令]\n模拟挂起总令', message: '已挂起下一次试演' };
    });
  }
  const view = createWorkshopView(viewOptions);
  const hostEl = new FakeElement('div');
  hostEl.id = 'fd_ws_host';
  dom.body.appendChild(hostEl);
  const mount = () => { hostEl.innerHTML = view.render(); };
  view.bind(hostEl);
  mount();
  return { dom, host, gs, cs, view, hostEl, calls, control, mount, rebuild, getRuntime: () => runtimeData, rebuilds: () => rebuilds };
}

function q(root, selector) {
  const el = root.querySelector(selector);
  assert.ok(el, `缺少元素：${selector}`);
  return el;
}

function qa(root, selector) {
  return root.querySelectorAll(selector);
}

function clickEl(root, selector) {
  const el = typeof selector === 'string' ? q(root, selector) : selector;
  dispatchClick(el);
  return el;
}

function setInput(root, selector, value) {
  const el = typeof selector === 'string' ? q(root, selector) : selector;
  return dispatchInput(el, value);
}

function setChange(root, selector, options) {
  const el = typeof selector === 'string' ? q(root, selector) : selector;
  return dispatchChange(el, options);
}

// ===================== 1. 结构、计数与懒渲染 =====================

test('2.0 工坊结构：主顶栏 4 段（日常 / 故事链 / 扩展包与迁移 / 命运刻度），日常 7 板块、故事链 6 板块', () => {
  assert.deepEqual(TRACKS.map((t) => t.id), ['daily', 'story', 'pack', 'dice']);
  assert.equal(TRACKS[0].label, '日常工坊');
  assert.equal(TRACKS[0].icon, '☀️');
  assert.equal(TRACKS[1].label, '故事链工坊');
  assert.equal(TRACKS[1].icon, '📖');
  assert.equal(TRACKS[2].label, '扩展包 & 兼容迁移');
  assert.equal(TRACKS[2].icon, '📦');
  assert.equal(TRACKS[3].label, '命运刻度 DIY');
  assert.equal(TRACKS[3].icon, '🎲');
  assert.equal(SECTIONS.daily.length, 7);
  assert.equal(SECTIONS.story.length, 6);
  assert.deepEqual(SECTIONS.daily.map((s) => s.id), ['modules', 'slots', 'furnace', 'contrast', 'foreshadowing', 'vector', 'negative']);
  assert.deepEqual(SECTIONS.story.map((s) => s.id), ['themes', 'dimensions', 'skeletons', 'blueprints', 'twists', 'endings']);
  for (const sec of [...SECTIONS.daily, ...SECTIONS.story]) {
    assert.ok(SECTION_GUIDE[sec.id] && SECTION_GUIDE[sec.id].timing, `缺少机制速览：${sec.id}`);
  }
});

test('prepareData + countSection：官方词库生效数/总数真实', () => {
  const gs = createDefaultGlobalSettings();
  const data = prepareData(fullLex(gs), gs);
  const expect = {
    modules: [660, 660], slots: [36, 36], furnace: [8, 8], contrast: [21, 21], foreshadowing: [36, 36], negative: [46, 46], vector: [18, 18],
    themes: [37, 37], dimensions: [14, 14], skeletons: [10, 10], blueprints: [28, 28], twists: [16, 16], endings: [28, 28],
  };
  for (const [track, secs] of Object.entries(SECTIONS)) {
    for (const sec of secs) {
      const c = countSection(data, track, sec.id);
      assert.deepEqual([c.enabled, c.total], expect[sec.id], `${sec.id} 计数`);
      const entries = collectBoardEntries(data, track, sec.id, {});
      assert.equal(entries.length, c.total, `${sec.id} 板面条目数`);
      for (const e of entries) {
        assert.ok(e.key && e.kind && e.item && typeof e.title === 'string', `${sec.id} 条目字段`);
      }
    }
  }
});

test('懒渲染与分页：516 张日常卡只先渲染 24 张（不一次铺满 DOM）', () => {
  const gs = createDefaultGlobalSettings();
  const data = prepareData(fullLex(gs), gs);
  const all = collectBoardEntries(data, 'daily', 'modules', {});
  assert.equal(all.length, 660);
  const p1 = paginateEntries(all, PAGE_SIZE);
  assert.equal(p1.visible.length, 24);
  assert.equal(p1.total, 660);
  assert.equal(p1.hasMore, true);
  assert.equal(p1.remaining, 636);
  const many = paginateEntries(all, 1000);
  assert.equal(many.visible.length, 660);
  assert.equal(many.hasMore, false);
});

test('筛选：全部/只看自建/已改写/已屏蔽 + 搜索', () => {
  const gs = createDefaultGlobalSettings();
  gs.workshop = { packs: [], officialOverrides: { daily: { 'card:life_friction_01': { text: '改写后的正文' } }, storyArc: {} }, disabledIds: { daily: ['life_friction_02'], storyArc: [] } };
  const data = prepareData(fullLex(gs), gs);
  const all = collectBoardEntries(data, 'daily', 'modules', {});
  assert.equal(filterBoardEntries(all, { filter: 'all' }).length, 660);
  assert.equal(filterBoardEntries(all, { filter: 'modified' }).length, 1);
  assert.equal(filterBoardEntries(all, { filter: 'modified' })[0].key, 'dailyCard:life_friction_01');
  assert.equal(filterBoardEntries(all, { filter: 'disabled' }).length, 1);
  assert.equal(filterBoardEntries(all, { filter: 'disabled' })[0].key, 'dailyCard:life_friction_02');
  assert.equal(filterBoardEntries(all, { filter: 'custom' }).length, 0);
  const hit = filterBoardEntries(all, { filter: 'all', search: 'life_friction_01' });
  assert.ok(hit.length >= 1 && hit.some((e) => e.key === 'dailyCard:life_friction_01'));
  // 自建卡
  gs.workshop.packs = [{ id: LOCAL_USER_PACK_ID, name: '自建', enabled: true, daily: { customModules: [{ id: 'cm_test', name: '测试大类', icon: '🧪', domains: ['life'], cards: [] }], cards: [{ id: 'uc_test_1', moduleId: 'cm_test', title: '自建测试卡', text: '自建正文', level: 'L1' }], slotTables: {}, slots: [], furnaces: [], contrasts: [], foreshadowings: [], negatives: [], vectors: [] }, storyArc: {} }];
  const data2 = prepareData(fullLex(gs), gs);
  const all2 = collectBoardEntries(data2, 'daily', 'modules', {});
  const custom = filterBoardEntries(all2, { filter: 'custom' });
  assert.equal(custom.length, 1);
  assert.equal(custom[0].key, 'dailyCard:uc_test_1');
  assert.equal(custom[0].title, '自建测试卡');
});

// ===================== 2. 写动作：applyWorkshopAction 与存储形状 =====================

test('新建自定义日常大类 / 卡片：写入 local_user_pack 增量，不拷贝官方词库', () => {
  const gs = createDefaultGlobalSettings();
  let res = applyWorkshopAction(gs, { type: 'create', kind: 'dailyModule', value: { id: 'cm_late_tea', name: '深夜茶室', icon: '🍵', domains: ['life', 'emotion'], description: '夜里的茶室', safeRandom: true, allowSolo: true } });
  assert.equal(res.ok, true);
  const p1 = partsOf(gs);
  assert.equal(p1.local.daily.customModules.length, 1);
  assert.equal(p1.local.daily.customModules[0].allowSolo, true);
  assert.equal(p1.local.daily.customModules[0].id, 'cm_late_tea');
  // 官方词库没有进入 gs.workshop
  assert.equal(p1.local.daily.cards.length, 0);
  assert.ok(!JSON.stringify(gs.workshop).includes('life_friction_01'));
  res = applyWorkshopAction(gs, { type: 'create', kind: 'dailyCard', value: { id: 'uc_late_1', moduleId: 'cm_late_tea', title: '第一杯', text: '她推门进来，只点了一杯热茶。', level: 'L1', intensity: 2 } });
  assert.equal(res.ok, true);
  assert.equal(partsOf(gs).local.daily.cards.length, 1);
  // 自建大类 + 卡片进入 full 合并视图
  const lex = fullLex(gs);
  assert.ok(lex.daily.modules.some((m) => m.id === 'cm_late_tea'));
  assert.ok(lex.daily.modules.find((m) => m.id === 'cm_late_tea').cards.some((c) => c.id === 'uc_late_1'));
});

test('官方改写 / 恢复原版：只写 officialOverrides，恢复后清除', () => {
  const gs = createDefaultGlobalSettings();
  let data = prepareData(fullLex(gs), gs);
  assert.equal(collectBoardEntries(data, 'daily', 'modules', {})[0].overridden, false);
  let res = applyWorkshopAction(gs, { type: 'override', kind: 'dailyCard', id: 'life_friction_01', patch: { text: '我改写的官方正文' } });
  assert.equal(res.ok, true);
  assert.deepEqual(Object.keys(partsOf(gs).overrides.daily), ['card:life_friction_01']);
  const full = fullLex(gs);
  const ov = full.daily.modules.flatMap((m) => m.cards || []).filter((c) => c.id === 'life_friction_01');
  assert.ok(ov.length >= 1);
  data = prepareData(full, gs);
  const entry = collectBoardEntries(data, 'daily', 'modules', {}).find((e) => e.key === 'dailyCard:life_friction_01');
  assert.equal(entry.overridden, true);
  assert.ok(entry.item.text.includes('我改写的官方正文'));
  res = applyWorkshopAction(gs, { type: 'restore', kind: 'dailyCard', item: { id: 'life_friction_01' } });
  assert.equal(res.ok, true);
  assert.equal(Object.keys(partsOf(gs).overrides.daily).length, 0);
  const after = collectBoardEntries(prepareData(fullLex(gs), gs), 'daily', 'modules', {}).find((e) => e.key === 'dailyCard:life_friction_01');
  assert.equal(after.overridden, false);
  assert.ok(!after.item.text.includes('我改写的官方正文'));
});

test('屏蔽 / 恢复：写入 disabledIds.daily 且 full 视图保留 _disabled；不激活即从 active 视图消失', () => {
  const gs = createDefaultGlobalSettings();
  let res = applyWorkshopAction(gs, { type: 'disable', kind: 'dailyCard', item: { id: 'life_friction_02' } });
  assert.equal(res.ok, true);
  assert.deepEqual(partsOf(gs).disabled.daily, ['life_friction_02']);
  const full = fullLex(gs);
  const hit = full.daily.modules.flatMap((m) => m.cards || []).find((c) => c.id === 'life_friction_02');
  assert.ok(hit && hit._disabled === true);
  const active = activeLex(gs);
  assert.ok(!active.daily.modules.flatMap((m) => m.cards || []).some((c) => c.id === 'life_friction_02'), '已屏蔽卡不应出现在 active 合并视图');
  const data = prepareData(full, gs);
  const entry = collectBoardEntries(data, 'daily', 'modules', {}).find((e) => e.key === 'dailyCard:life_friction_02');
  assert.equal(entry.item._disabled, true);
  res = applyWorkshopAction(gs, { type: 'enable', kind: 'dailyCard', item: { id: 'life_friction_02' } });
  assert.equal(res.ok, true);
  assert.equal(partsOf(gs).disabled.daily.length, 0);
  assert.ok(activeLex(gs).daily.modules.flatMap((m) => m.cards || []).some((c) => c.id === 'life_friction_02'));
});

test('复制到自建 / 删除自建：copy 保留 allowSolo，delete 只删自建不碰官方', () => {
  const gs = createDefaultGlobalSettings();
  let res = applyWorkshopAction(gs, { type: 'copy', kind: 'dailyModule', item: { id: 'life_friction', name: '生活摩擦', icon: '🧺', domains: ['life', 'emotion'], description: '说明', safeRandom: true, allowSolo: true }, existingIds: ['life_friction'] });
  assert.equal(res.ok, true);
  const copy = partsOf(gs).local.daily.customModules[0];
  assert.equal(copy.allowSolo, true);
  assert.ok(copy.name.includes('副本'));
  // 复制官方卡到自建
  const officialCard = fullLex(gs).daily.modules.flatMap((m) => m.cards || []).find((c) => c.id === 'life_friction_01');
  res = applyWorkshopAction(gs, { type: 'copy', kind: 'dailyCard', item: officialCard, context: { moduleId: 'cm_life_friction' }, existingIds: ['life_friction_01'] });
  assert.equal(res.ok, true);
  const cardCopies = partsOf(gs).local.daily.cards;
  assert.equal(cardCopies.length, 1);
  // 官方卡自带 moduleId，副本留在原大类（registry 会把自建卡挂回同 moduleId 大类）
  assert.equal(cardCopies[0].moduleId, 'life_friction');
  // 删除自建卡
  res = applyWorkshopAction(gs, { type: 'delete', kind: 'dailyCard', item: cardCopies[0] });
  assert.equal(res.ok, true);
  assert.equal(partsOf(gs).local.daily.cards.length, 0);
  // 删除自建大类
  res = applyWorkshopAction(gs, { type: 'delete', kind: 'dailyModule', item: { id: copy.id, _packId: LOCAL_USER_PACK_ID } });
  assert.equal(res.ok, true);
  assert.equal(partsOf(gs).local.daily.customModules.length, 0);
  // 删除不存在的官方 id 不会误删 official
  assert.ok(fullLex(gs).daily.modules.some((m) => m.id === 'life_friction'));
});

test('自建大类导出 / 二次确认删除：级联清理该大类下的自建卡', () => {
  const h = makeViewHarness();
  applyWorkshopAction(h.gs, { type: 'create', kind: 'dailyModule', value: { id: 'cm_del_me', name: '待删大类', icon: '🗑️', domains: ['life'], description: '测试', safeRandom: true, allowSolo: false } });
  applyWorkshopAction(h.gs, { type: 'create', kind: 'dailyCard', value: { id: 'uc_del_1', moduleId: 'cm_del_me', title: '待删卡', text: '这条会随大类一起删除。', level: 'L1', intensity: 1 } });
  h.rebuild();
  h.mount();
  expandAllNavGroups(h);
  // 行级动作是 div[role=button]，键盘 Enter 也必须能激活。
  dispatchKeydown(q(h.hostEl, '.fd-ws-nav [data-fd-ws-act="nav-module"][data-fd-ws-fv="cm_del_me"]'), 'Enter');
  assert.ok(q(h.hostEl, '.fd-ws-nav [data-fd-ws-act="nav-module"][data-fd-ws-fv="cm_del_me"]').className.includes('fd-on'), '键盘 Enter 应选中该行');
  assert.ok(q(h.hostEl, '[data-fd-ws-act="module-export"]'), '自建大类应有导出按钮');
  const first = q(h.hostEl, '[data-fd-ws-act="module-delete"]');
  assert.ok(first.textContent.includes('删除大类'));
  dispatchClick(first);
  const second = q(h.hostEl, '[data-fd-ws-act="module-delete"]');
  assert.ok(second.textContent.includes('确认删除'), '第二次应显示确认态');
  dispatchClick(second);
  assert.equal(partsOf(h.gs).local.daily.customModules.length, 0, '大类应被删除');
  assert.equal(partsOf(h.gs).local.daily.cards.length, 0, '该大类下的卡片应级联删除');
});

test('故事链：新建自定义题材（P1-P4 phases + allowSolo）、题材卡内联改写、暗牌 two_stage、骨架/蓝图/尾声/主轴', () => {
  const gs = createDefaultGlobalSettings();
  const phases = { P1: [{ id: 'XM_ct_rain_P1_001', phase: 'P1', text: '门铃响了三次，她站在雨里。' }], P2: [], P3: [], P4: [] };
  let res = applyWorkshopAction(gs, { type: 'create', kind: 'storyTheme', value: { id: 'XM_ct_rain', name: '雨夜来客', icon: '🌧️', family: 'custom', familyName: '自定义题材', intensity: 'tension', domains: ['life', 'relationship'], allowSolo: false, description: '雨夜里的旧识重逢', phases } });
  assert.equal(res.ok, true);
  assert.equal(partsOf(gs).local.storyArc.customThemes.length, 1);
  // normalizeStoryTheme 强制 XM_ 前缀，自建题材带 family='custom'
  assert.equal(partsOf(gs).local.storyArc.customThemes[0].id, 'XM_ct_rain');
  assert.equal(partsOf(gs).local.storyArc.customThemes[0].family, 'custom');
  const theme = fullLex(gs).story.customThemes.find((t) => t.id === 'XM_ct_rain');
  assert.ok(theme);
  assert.ok(theme.phases && Array.isArray(theme.phases.P1));
  // 1) 内联题材卡（随题材料 phases 存储）—— 进入 P1 板面并标记 inline
  const data1 = prepareData(fullLex(gs), gs);
  const inlineEntry = collectBoardEntries(data1, 'story', 'themes', { navFilter: { type: 'theme', value: 'XM_ct_rain' }, phaseFilter: 'P1' })
    .find((e) => e.key === 'storyThemeCard:XM_ct_rain_P1_001');
  assert.ok(inlineEntry, '自建题材内联卡应进入 P1 板面');
  assert.equal(inlineEntry.item._inlineLocation, 'inline');
  res = applyWorkshopAction(gs, { type: 'update', kind: 'storyThemeCard', item: { id: 'XM_ct_rain_P1_001', moduleId: 'XM_ct_rain', phase: 'P1', _packId: LOCAL_USER_PACK_ID }, value: { text: '门铃响了三次，她站在雨里，手里攥着旧钥匙。', phase: 'P1', moduleId: 'XM_ct_rain' }, context: { inlineLocation: 'inline' } });
  assert.equal(res.ok, true);
  assert.equal(partsOf(gs).local.storyArc.customThemes[0].phases.P1[0].text, '门铃响了三次，她站在雨里，手里攥着旧钥匙。');
  // 2) 包级题材卡（themeCards 存储，_inlineLocation 为空）—— 同样进入 P2 板面
  res = applyWorkshopAction(gs, { type: 'create', kind: 'storyThemeCard', value: { id: 'XM_ct_rain_P2_001', moduleId: 'XM_ct_rain', phase: 'P2', text: '她递来一把湿伞，伞柄刻着旧名字。' } });
  assert.equal(res.ok, true);
  assert.equal(partsOf(gs).local.storyArc.themeCards.length, 1);
  const data2 = prepareData(fullLex(gs), gs);
  const p2Entry = collectBoardEntries(data2, 'story', 'themes', { navFilter: { type: 'theme', value: 'XM_ct_rain' }, phaseFilter: 'P2' })
    .find((e) => e.key === 'storyThemeCard:XM_ct_rain_P2_001');
  assert.ok(p2Entry, '自建题材包级卡应进入 P2 板面');
  assert.equal(p2Entry.item._inlineLocation, '');
  res = applyWorkshopAction(gs, { type: 'update', kind: 'storyThemeCard', item: { id: 'XM_ct_rain_P2_001', moduleId: 'XM_ct_rain', phase: 'P2', _packId: LOCAL_USER_PACK_ID, _inlineLocation: '' }, value: { text: '她递来一把湿伞，伞柄刻着旧名字，还有一道裂纹。', phase: 'P2', moduleId: 'XM_ct_rain' }, context: { inlineLocation: '' } });
  assert.equal(res.ok, true);
  assert.equal(partsOf(gs).local.storyArc.themeCards[0].text, '她递来一把湿伞，伞柄刻着旧名字，还有一道裂纹。');
  // 暗牌 two_stage：seedCue + revealCue
  res = applyWorkshopAction(gs, { type: 'create', kind: 'twist', value: { id: 'tw_rain', title: '雨伞归属', two_stage: true, lifecycle: 'mid_ambush', seedCue: '前兆：她多带了一把伞。', revealCue: '揭晓：伞柄刻着旧名字。', intensity: 'tension', allowSolo: false } });
  assert.equal(res.ok, true);
  const twist = fullLex(gs).story.twists.find((t) => t.id === 'tw_rain');
  assert.ok(twist);
  assert.ok(twist.seedCue && twist.revealCue, 'two_stage 暗牌保留 seedCue/revealCue');
  // 骨架
  res = applyWorkshopAction(gs, { type: 'create', kind: 'skeleton', value: { id: 'sk_test', name: '四拍测试骨架', description: '测试', beats: [{ title: '起', phase: 'P1', task: '建立', onionLockMode: 'locked', anchors: [] }, { title: '承', phase: 'P2', task: '加压', onionLockMode: 'half', anchors: [] }, { title: '转', phase: 'P3', task: '回收', onionLockMode: 'open', anchors: [] }, { title: '合', phase: 'P4', task: '落定', onionLockMode: 'open', anchors: [] }] } });
  assert.equal(res.ok, true);
  assert.equal(fullLex(gs).story.skeletons.filter((s) => s.id === 'sk_test').length, 1);
  // 尾声风味 & 主轴参考
  res = applyWorkshopAction(gs, { type: 'create', kind: 'endingTone', value: { id: 'et_test', name: '微苦回甘', tail: 'B', description: '余味', cue: '收束', text: '微苦之后有回甘' } });
  assert.equal(res.ok, true);
  res = applyWorkshopAction(gs, { type: 'create', kind: 'gravityRef', value: { id: 'gr_test', name: '旧物引力', reference: '参考', description: '主轴参考' } });
  assert.equal(res.ok, true);
  // endingTone 归一化为 tone_ 前缀；gravityRef 在合并视图键为 gravityReferences
  assert.ok(fullLex(gs).story.endingTones.some((x) => x.id === 'tone_et_test' || x.id === 'et_test'));
  assert.ok(fullLex(gs).story.gravityReferences.some((x) => x.id === 'gr_test'));
});

test('槽位 / 熔炉 / 错频 / 伏笔 / 减法 / 16维向量 的新建与覆盖', () => {
  const gs = createDefaultGlobalSettings();
  const cases = [
    ['slot', { id: 'slot_custom_1', name: '雨夜槽位', template: '她看着{{slot:日常微触发}}，沉默了一会儿。', domains: ['life'], allowSolo: false }],
    ['furnace', { id: 'furnace_custom_1', name: '雨夜熔炉', action: ['推门', '收伞', '擦头发', '倒茶'], image: ['雨声', '灯光', '雾气', '水痕'], domains: ['life'] }],
    ['contrast', { id: 'contrast_custom_1', title: '温柔 × 尖锐', container: '温柔', payload: '尖锐', cue: '关心的话说得像审问', domains: ['emotion'] }],
    ['foreshadowing', { id: 'foreshadow_custom_1', name: '旧钥匙伏笔', stage1: '轻埋前兆', stage2: '回收', branches: { warm: '温暖分支', comedic: '喜剧分支', suspense: '悬疑分支' }, domains: ['life'] }],
    ['negative', { id: 'negative_custom_1', label: '避免说教', symptomPrompt: '像在讲道理', constraintText: '禁止总结陈词', domains: ['life'] }],
    ['dailyVector', { id: 'F99', name: '自定义引力', label: '自定义引力', description: '测试向量', tags: ['测试'] }],
  ];
  for (const [kind, value] of cases) {
    const res = applyWorkshopAction(gs, { type: 'create', kind, value });
    assert.equal(res.ok, true, `${kind} 新建失败：${res.message}`);
  }
  const full = fullLex(gs);
  const data = prepareData(full, gs);
  assert.ok(collectBoardEntries(data, 'daily', 'slots', {}).some((e) => e.key === 'slot:slot_custom_1'));
  assert.ok(collectBoardEntries(data, 'daily', 'furnace', {}).some((e) => e.key === 'furnace:furnace_custom_1'));
  assert.ok(collectBoardEntries(data, 'daily', 'contrast', {}).some((e) => e.key === 'contrast:contrast_custom_1'));
  assert.ok(collectBoardEntries(data, 'daily', 'foreshadowing', {}).some((e) => e.key === 'foreshadowing:foreshadow_custom_1'));
  assert.ok(collectBoardEntries(data, 'daily', 'negative', {}).some((e) => e.key === 'negative:negative_custom_1'));
  assert.ok(collectBoardEntries(data, 'daily', 'vector', {}).some((e) => e.key === 'dailyVector:F99'));
  // 官方槽位模板覆盖 → officialOverrides.daily['slot:tpl_01']
  const res = applyWorkshopAction(gs, { type: 'override', kind: 'slot', id: 'tpl_01', patch: { template: '覆盖：{{slot:日常微触发}} 与 {{slot:温软与轻快余韵}}', name: '日常微摩擦（改写）' } });
  assert.equal(res.ok, true);
  assert.ok(partsOf(gs).overrides.daily['slot:tpl_01']);
  const ov = prepareData(fullLex(gs), gs);
  const slotEntry = collectBoardEntries(ov, 'daily', 'slots', {}).find((e) => e.key === 'slot:tpl_01');
  assert.equal(slotEntry.overridden, true);
  assert.ok(slotEntry.item.template.includes('覆盖：'));
});

test('槽位模板：未注册的孤儿槽位阻止入库，合法槽位可正常保存', () => {
  const gs = createDefaultGlobalSettings();
  const lex = fullLex(gs);
  const ectx = { lex, gs, chatState: createDefaultChatState() };
  const tableNames = collectAllSlotTables(lex, gs)
    .filter((t) => !t._ghost && t.words.length)
    .map((t) => t.name);
  assert.ok(tableNames.length > 0, '应存在可引用的词表');

  const badEd = createEditorState({ kind: 'slot', mode: 'create' }, ectx);
  badEd.draft.name = '拼错词表测试';
  badEd.draft.template = '她看向{{slot:一定不存在的词表_xyz}}，没有说话。';
  const badPayload = buildEditorPayload(badEd, ectx);
  assert.equal(badPayload.ok, false, '包含孤儿槽位的模板不得保存');
  assert.ok(badPayload.errors.some((e) => e.includes('未找到词表')), '错误信息应指出未找到的词表');

  const goodEd = createEditorState({
    kind: 'slot',
    mode: 'create',
    draft: { name: '合法词表测试', template: `她看向{{slot:${tableNames[0]}}}，没有说话。` },
  }, ectx);
  const goodPayload = buildEditorPayload(goodEd, ectx);
  assert.equal(goodPayload.ok, true, '全部槽位可解析时模板应可保存');
  assert.ok(goodPayload.value && goodPayload.value.template.includes(`{{slot:${tableNames[0]}}}`));
});

test('熔炉幽灵卡：屏蔽后 full 视图不返回该组时，视图用 disabledIds 补「已屏蔽」幽灵卡并可恢复', () => {
  const gs = createDefaultGlobalSettings();
  // 真实屏蔽一个熔炉组
  let res = applyWorkshopAction(gs, { type: 'disable', kind: 'furnace', item: { id: 'social' } });
  assert.equal(res.ok, true);
  const full = fullLex(gs);
  const data = prepareData(full, gs);
  const entries = collectBoardEntries(data, 'daily', 'furnace', {});
  const blocked = entries.find((e) => e.key === 'furnace:social');
  assert.ok(blocked, '被屏蔽熔炉组应保留在画布中');
  assert.equal(blocked.item._disabled, true, 'registry 完整视图应标记 _disabled');
  // 完整视图缺失该组时（如仅拿到 active-only 视图）由 prepareData 补幽灵卡
  const ghostData = prepareData({ daily: { ...full.daily, furnace: {} }, story: full.story }, gs);
  const ghost = collectBoardEntries(ghostData, 'daily', 'furnace', {}).find((e) => e.key === 'furnace:social');
  assert.ok(ghost, '被屏蔽熔炉组在完整视图缺失时应以幽灵卡形式出现在画布');
  assert.equal(ghost.item._ghost, true);
  // 恢复
  res = applyWorkshopAction(gs, { type: 'enable', kind: 'furnace', item: { id: 'social' } });
  assert.equal(res.ok, true);
  const after = collectBoardEntries(prepareData(fullLex(gs), gs), 'daily', 'furnace', {});
  assert.ok(after.some((e) => e.key === 'furnace:social' && !e.item._ghost && e.item._disabled !== true), '恢复后不再是屏蔽/幽灵卡');
});

test('槽位词表：新建自建表 / 覆盖官方表 / 恢复原版 / 屏蔽幽灵表', () => {
  const gs = createDefaultGlobalSettings();
  let res = applyWorkshopAction(gs, { type: 'saveSlotTable', name: '雨夜词表', words: ['雨声', '伞骨', '湿发', '路灯'], source: 'new' });
  assert.equal(res.ok, true);
  assert.deepEqual(partsOf(gs).local.daily.slotTables['雨夜词表'], ['雨声', '伞骨', '湿发', '路灯']);
  let tables = collectAllSlotTables(fullLex(gs), gs);
  assert.ok(tables.some((t) => t.name === '雨夜词表' && t.source !== 'official'));
  assert.equal(tables.filter((t) => t.source === 'official').length, 28);
  // 官方表覆盖
  res = applyWorkshopAction(gs, { type: 'saveSlotTable', name: '日常微触发', words: ['新触发一', '新触发二', '新触发三', '新触发四'], source: 'official' });
  assert.equal(res.ok, true);
  assert.deepEqual(partsOf(gs).overrides.daily['slotTable:日常微触发'], ['新触发一', '新触发二', '新触发三', '新触发四']);
  tables = collectAllSlotTables(fullLex(gs), gs);
  const hit = tables.find((t) => t.name === '日常微触发');
  assert.deepEqual(hit.words, ['新触发一', '新触发二', '新触发三', '新触发四']);
  // 恢复官方表
  res = applyWorkshopAction(gs, { type: 'restore', kind: 'slotTable', item: { name: '日常微触发' } });
  assert.equal(res.ok, true);
  assert.ok(!('slotTable:日常微触发' in partsOf(gs).overrides.daily));
  // 屏蔽官方表 → 幽灵
  res = applyWorkshopAction(gs, { type: 'disable', kind: 'slotTable', item: { name: '日常微触发' } });
  assert.equal(res.ok, true);
  assert.ok(partsOf(gs).disabled.daily.includes('slotTable:日常微触发'));
  const ghost = collectBoardEntries(prepareData(fullLex(gs), gs), 'daily', 'slots', {}).find((e) => e.kind === 'slotTable');
  assert.ok(ghost, '被屏蔽词表应显示为幽灵卡');
  assert.equal(ghost.item._ghost, true);
  res = applyWorkshopAction(gs, { type: 'enable', kind: 'slotTable', item: { name: '日常微触发' } });
  assert.equal(res.ok, true);
  assert.ok(!partsOf(gs).disabled.daily.includes('slotTable:日常微触发'));
});

test('扩展包写动作：导入合并（同 packId 保留用户权重与屏蔽）、启用/停用、卸载', () => {
  const gs = createDefaultGlobalSettings();
  const pack = {
    schema: 'fate_weave_pack_v1', packId: 'pack_rain', name: '雨夜扩展包', version: '1.0.0', author: '测试',
    daily: { cards: [{ id: 'uc_rain_1', moduleId: 'life_friction', title: '雨夜卡片', text: '雨下了一整夜。', level: 'L1' }] },
    storyArc: { twists: [{ id: 'tw_rain_pack', title: '雨夜暗牌', lifecycle: 'mid_ambush', seedCue: '前兆', revealCue: '揭晓', intensity: 'tension' }] },
  };
  // 预置用户权重 + 屏蔽
  if (!gs.workshop) gs.workshop = {};
  gs.workshop.disabledIds = { daily: ['uc_rain_1'], storyArc: [] };
  if (!gs.workshop.chatWeights) gs.workshop.chatWeights = {};
  let res = applyWorkshopAction(gs, { type: 'pack-import', pack, merge: true });
  assert.equal(res.ok, true, res.message);
  const p = partsOf(gs).packs.find((x) => x.packId === 'pack_rain');
  assert.ok(p, '导入包应进入 gs.workshop.packs');
  assert.ok(p.daily.cards.some((c) => c.id === 'uc_rain_1'));
  assert.ok(partsOf(gs).disabled.daily.includes('uc_rain_1'), '导入后保留用户屏蔽');
  // 同 packId 再次导入（更新）：覆盖/合并后用户屏蔽仍保留
  const pack2 = { ...pack, version: '1.1.0', daily: { cards: [{ id: 'uc_rain_1', moduleId: 'life_friction', title: '雨夜卡片（新版）', text: '雨下了一整夜，她没有回头。', level: 'L2' }, { id: 'uc_rain_2', moduleId: 'life_friction', title: '第二张', text: '伞尖滴水。', level: 'L1' }] } };
  res = applyWorkshopAction(gs, { type: 'pack-import', pack: pack2, merge: true });
  assert.equal(res.ok, true);
  const p2 = partsOf(gs).packs.find((x) => x.packId === 'pack_rain');
  assert.equal(p2.daily.cards.length, 2);
  assert.ok(partsOf(gs).disabled.daily.includes('uc_rain_1'), '升级后仍保留用户屏蔽');
  // 停用 → 热装载不生效
  res = applyWorkshopAction(gs, { type: 'pack-toggle', packId: 'pack_rain', enabled: false });
  assert.equal(res.ok, true);
  const disabledLex = activeLex(gs);
  assert.ok(!disabledLex.daily.modules.flatMap((m) => m.cards || []).some((c) => c.id === 'uc_rain_2'), '停用包不进 active 视图');
  res = applyWorkshopAction(gs, { type: 'pack-toggle', packId: 'pack_rain', enabled: true });
  assert.equal(res.ok, true);
  assert.ok(activeLex(gs).daily.modules.flatMap((m) => m.cards || []).some((c) => c.id === 'uc_rain_2'));
  // 基础卸载（activeArc 引用二次确认在视图层测试）
  res = applyWorkshopAction(gs, { type: 'pack-uninstall', packId: 'pack_rain' });
  assert.equal(res.ok, true);
  assert.ok(!partsOf(gs).packs.some((x) => x.packId === 'pack_rain'));
});

test('扩展包卸载（视图层）：activeArc 引用该包题材时需二次确认，再点才移除', async () => {
  const h = makeViewHarness();
  const gs = h.gs;
  const cs = h.cs;
  gs.workshop = gs.workshop || {};
  gs.workshop.packs = [{
    packId: 'pack_rain', name: '雨夜扩展包', version: '1.0.0', author: '测试', enabled: true,
    daily: { cards: [{ id: 'uc_rain_1', moduleId: 'life_friction', title: '雨夜卡片', text: '雨下了一整夜。', level: 'L1' }] },
    storyArc: { twists: [], customThemes: [{ id: 'ct_rain_pack', name: '雨夜来客', icon: '🌧️', family: 'custom', familyName: '自定义题材', intensity: 'light', domains: ['life'], phases: { P1: [], P2: [], P3: [], P4: [] } }] },
  }];
  gs.workshop.officialOverrides = { daily: {}, storyArc: {} };
  gs.workshop.disabledIds = { daily: [], storyArc: [] };
  gs.activeArc = { active: true, themeId: 'ct_rain_pack', paused: false };
  cs.activeArc = { active: true, selectedThemes: ['ct_rain_pack'], skeletonId: null, twist: null, endingTone: null };
  h.mount();
  clickEl(h.hostEl, '[data-fd-ws-act="track"][data-fd-ws-fv="pack"]');
  const btn = () => h.hostEl.querySelector('[data-fd-ws-act="pack-uninstall"][data-fd-ws-fv="pack_rain"]');
  assert.ok(btn(), '扩展包列表应显示卸载按钮');
  clickEl(h.hostEl, btn());
  await Promise.resolve();
  assert.ok(partsOf(gs).packs.some((x) => x.packId === 'pack_rain'), '首次点击不应直接卸载');
  assert.ok(/确认卸载/.test(btn().textContent || ''), '按钮应变成确认卸载');
  assert.ok(h.hostEl.querySelector('.fd-ws-notice-strong'), '应展示引用提示');
  clickEl(h.hostEl, btn());
  await Promise.resolve();
  assert.ok(!partsOf(gs).packs.some((x) => x.packId === 'pack_rain'), '再次点击后应卸载');
  assert.equal(h.calls.commit, 1, '卸载后应提交保存');
  assert.ok(h.calls.stateChanged >= 1, '应触发 onStateChanged/重建');
});

// ===================== E2E 回归：粘贴导入 / AI 主题方向 / 题材编辑器实时预览 =====================

test('扩展包粘贴框：input 写回 state，预检通过后确认导入并热装载（E2E 回归）', async () => {
  const h = makeViewHarness();
  h.mount();
  clickEl(h.hostEl, '[data-fd-ws-act="track"][data-fd-ws-fv="pack"]');
  const rawEl = q(h.hostEl, '#fd_ws_import_raw');
  assert.ok(rawEl, '应渲染粘贴 JSON 文本框');
  const pack = {
    schema: 'fate_weave_pack_v1', packId: 'pack_paste_e2e', name: '粘贴导入包', version: '1.0.0', author: '测试',
    daily: { cards: [{ id: 'uc_paste_1', moduleId: 'life_friction', title: '雨夜粘贴卡', text: '雨停之后，她把伞留在了门口，谁也没有先开口。', level: 'L1' }] },
    storyArc: { twists: [{ id: 'tw_paste_1', name: '粘贴暗牌', lifecycle: 'mid_ambush', intensity: 'tension', allowSolo: false, seedCue: '花盆底下压着一张去往海边的旧车票。', revealCue: '车票背面写着她的名字与一个早已拆掉的站台。' }] },
  };
  // 模拟 E2E：仅派发 input 事件（不触发 change），然后点预检
  setInput(h.hostEl, '#fd_ws_import_raw', JSON.stringify(pack));
  clickEl(h.hostEl, '[data-fd-ws-act="import-check"]');
  await Promise.resolve();
  const panel = q(h.hostEl, '#fd_ws_import_panel');
  assert.ok(/粘贴导入包/.test(panel.innerHTML), '预检清单应展示包信息');
  assert.ok(/pack_paste_e2e/.test(panel.innerHTML), '预检清单应展示 packId');
  const confirm = q(h.hostEl, '[data-fd-ws-act="import-confirm"]');
  assert.equal(confirm.getAttribute('disabled'), null, '预检通过后确认按钮应可用');
  clickEl(h.hostEl, confirm);
  await Promise.resolve();
  const saved = partsOf(h.gs).packs.find((p) => p.packId === 'pack_paste_e2e');
  assert.ok(saved, '确认后应保存到 gs.workshop.packs');
  assert.equal(saved.enabled, true);
  assert.ok(h.calls.commit >= 1, '导入后应提交保存');
  assert.ok(h.calls.stateChanged >= 1, '导入后应触发 onStateChanged/重建');
  assert.ok(activeLex(h.gs).daily.modules.flatMap((m) => m.cards || []).some((c) => c.id === 'uc_paste_1'), '热装载后新卡应进入 active 视图');
  assert.ok(activeLex(h.gs).story.twists.some((t) => t.id === 'tw_paste_1'), '热装载后新暗牌应进入 active 视图');
});

test('扩展包粘贴框：非法 JSON 阻断并给出错误（不保存）', async () => {
  const h = makeViewHarness();
  h.mount();
  clickEl(h.hostEl, '[data-fd-ws-act="track"][data-fd-ws-fv="pack"]');
  setInput(h.hostEl, '#fd_ws_import_raw', '{"schema":"wrong_schema","packId":"bad","daily":{"cards":[{"id":"x"}]}}');
  clickEl(h.hostEl, '[data-fd-ws-act="import-check"]');
  await Promise.resolve();
  const panel = q(h.hostEl, '#fd_ws_import_panel');
  assert.ok(/预检未通过|阻断/.test(panel.innerHTML), '应展示阻断错误');
  const confirm = q(h.hostEl, '[data-fd-ws-act="import-confirm"]');
  assert.ok(confirm.getAttribute('disabled') !== null, '阻断错误时确认按钮必须禁用');
  assert.ok(!partsOf(h.gs).packs.some((p) => p.packId === 'bad'), '不得保存阻断包');
});

test('AI 提示词：主题方向输入写回 state，生成结果包含方向与规范（E2E 回归）', async () => {
  const h = makeViewHarness();
  h.mount();
  clickEl(h.hostEl, '[data-fd-ws-act="track"][data-fd-ws-fv="pack"]');
  const dir = '雨夜旧书店里的旧信与重逢';
  // 模拟 E2E：在 #fd_ws_ai_direction 输入后直接点生成
  setInput(h.hostEl, '#fd_ws_ai_direction', dir);
  clickEl(h.hostEl, '[data-fd-ws-act="ai-generate"]');
  await Promise.resolve();
  const out = h.hostEl.querySelector('#fd_ws_ai_output');
  assert.ok(out, '应渲染提示词输出框');
  const text = out.innerHTML || out.value || '';
  assert.ok(text.includes(dir), '生成的提示词应包含主题方向输入');
  assert.ok(/FateWeavePack v1/.test(text), '应包含 FateWeavePack v1 规范');
  assert.ok(/0\s*字数/.test(text), '应包含 0 字数限制规范');
  assert.ok(/P1/.test(text) && /P4/.test(text), '应包含 P1–P4 分布规范');
  assert.ok(/生活/.test(text) || /life_friction/.test(text), '应包含当前合并库真实域/模块参考');
  // 输入框在重绘后仍保留方向
  const dirInput = q(h.hostEl, '#fd_ws_ai_direction');
  assert.equal(dirInput.getAttribute('value'), dir, '重绘后方向输入值不丢');
  // 再点一次生成不应二次把方向拼坏
  clickEl(h.hostEl, '[data-fd-ws-act="ai-generate"]');
  await Promise.resolve();
  assert.ok((q(h.hostEl, '#fd_ws_ai_output').innerHTML || '').includes(dir));
});

test('题材编辑器：编辑自建题材时改 phases.P1 / name，右栏实时预览立即更新（E2E 回归）', async () => {
  const h = makeViewHarness();
  // 先在本地包中建一个自建题材（带 P1 卡）
  applyWorkshopAction(h.gs, {
    type: 'create', kind: 'storyTheme',
    value: {
      id: 'XM_ct_rain', name: '雨夜来客', icon: '🌧️', family: 'custom', familyName: '自定义题材', intensity: 'tension',
      domains: ['life', 'relationship'], allowSolo: false, description: '雨夜里的旧识重逢',
      phases: { P1: [{ id: 'XM_ct_rain_P1_001', phase: 'P1', text: '门铃响了三次，她站在雨里。' }], P2: [], P3: [], P4: [] },
    },
  });
  h.rebuild();
  h.mount();
  clickEl(h.hostEl, '[data-fd-ws-act="track"][data-fd-ws-fv="story"]');
  // 题材板默认分页（37 官方 + 自建 > 24），从左侧「我的自定义」点进自建题材（与 E2E 导航一致）
  clickEl(h.hostEl, '[data-fd-ws-act="nav-theme"][data-fd-ws-fv="XM_ct_rain"]');
  const card = q(h.hostEl, '[data-fd-ws-card="storyTheme:XM_ct_rain"]');
  assert.ok(card, '自建题材应出现在题材板面');
  dispatchClick(card.querySelector('[data-fd-ws-act="edit"]'));
  await Promise.resolve();
  const form = q(h.hostEl, '#fd_ws_editor_form');
  assert.ok(form, '应打开题材编辑器');
  const preview = q(h.hostEl, '#fd_ws_editor_preview_body');
  const before = preview.innerHTML;
  assert.ok(before.includes('门铃响了三次'), '编辑态初始预览应展示现有 P1 题材卡');
  // 模拟 E2E：在 #fd_ws_f_phases_P1 输入新文本并派发 input（立即读取预览，不等防抖）
  const next = '新输入：她把湿透的信封推过柜台，信封上写着旧名字。';
  setInput(h.hostEl, '#fd_ws_f_phases_P1', next);
  const previewNow = q(h.hostEl, '#fd_ws_editor_preview_body').innerHTML;
  assert.ok(previewNow.includes('新输入'), '输入后预览应立即包含新文本（不得等防抖）');
  assert.ok(previewNow.includes('她把湿透的信封推过柜台'), '预览应展示新输入的完整内容');
  assert.notEqual(previewNow, before, '预览内容应发生变化');
  // 改名称 / 说明同样实时进预览
  setInput(h.hostEl, '#fd_ws_f_name', '雨夜旧书店');
  setInput(h.hostEl, '#fd_ws_f_description', '旧识带着一封没寄出的信重逢');
  const preview2 = q(h.hostEl, '#fd_ws_editor_preview_body').innerHTML;
  assert.ok(preview2.includes('雨夜旧书店'), '名称输入应实时进入预览');
  assert.ok(preview2.includes('旧识带着一封没寄出的信重逢'), '说明输入应实时进入预览');
});

test('题材编辑器：官方题材改写表单也渲染 P1–P4 相位文本框，输入即时进入预览并产出 themeCard 覆盖', () => {
  const gs = createDefaultGlobalSettings();
  const lex = fullLex(gs);
  const official = lex.story.modules.find((t) => t.id === 'M01');
  assert.ok(official, '应存在官方题材 M01');
  const ectx = { lex, gs, chatState: createDefaultChatState() };
  const ed = createEditorState({ kind: 'storyTheme', mode: 'edit', item: official }, ectx);
  const html = renderWorkshopEditor(ed, ectx);
  assert.ok(/id="fd_ws_f_phases_P1"/.test(html), '官方题材编辑应渲染 P1 相位文本框（E2E 会在 #fd_ws_f_phases_P1 输入）');
  const firstCard = official.phases?.P1?.[0];
  assert.ok(firstCard, '官方题材 M01 应有 P1 卡');
  assert.ok(html.includes(firstCard.text.slice(0, 8)), '相位框应预填现有 P1 卡正文');
  // 改 P1 文本 → 预览立即变化；payload 产出 themeCard 覆盖
  applyEditorInput(ed, { dataset: { fdF: 'phases.P1' }, value: `改写后的卡：${firstCard.text}` }, ectx);
  const pv = buildDraftPreview(ed, ectx);
  assert.ok(pv.fullText.includes('改写后的卡'), '官方题材草稿输入应即时进入预览');
  const payload = buildEditorPayload(ed, ectx);
  assert.ok(payload.ok, '官方题材草稿应可保存');
  assert.ok(Array.isArray(payload.value.__themeCardOverrides) && payload.value.__themeCardOverrides.some((c) => c.id === firstCard.id), '应变更为 themeCard:ID 覆盖项');
  assert.equal(payload.value.__themeCardOverrides[0].text, `改写后的卡：${firstCard.text}`, '覆盖文本应为输入的新文本');
  // 旧预览回退不再需要：无草稿输入时也展示现有官方 P1 卡
  const ed2 = createEditorState({ kind: 'storyTheme', mode: 'edit', item: official }, ectx);
  const pv2 = buildDraftPreview(ed2, ectx);
  assert.ok(pv2.fullText.includes(String(firstCard.text).slice(0, 10)), '未改动时预览应展示现有官方 P1 题材卡');
});

// ===== v1.4.0 补充：E2E 官方题材编辑闭环 / 试演回调 / 移动端钻取 / 红线 =====

test('E2E：故事链→题材→编辑官方题材→改 #fd_ws_f_phases_P1→保存写 themeCard 覆盖→相位 Tab 可见已改写→恢复原版', async () => {
  const h = makeViewHarness();
  h.mount();
  clickEl(h.hostEl, '[data-fd-ws-act="track"][data-fd-ws-fv="story"]');
  const card = q(h.hostEl, '[data-fd-ws-card="storyTheme:M01"]');
  dispatchClick(card.querySelector('[data-fd-ws-act="edit"]'));
  await Promise.resolve();
  const official = fullLex(h.gs).story.modules.find((t) => t.id === 'M01');
  const first = official.phases.P1[0];
  const ta = q(h.hostEl, '#fd_ws_f_phases_P1');
  assert.ok(ta, '官方题材编辑器应有 P1 相位文本框');
  const previewBefore = q(h.hostEl, '#fd_ws_editor_preview_body').innerHTML;
  const newText = `E2E 新文本：${String(first.text).slice(0, 12)}`;
  setInput(h.hostEl, '#fd_ws_f_phases_P1', newText);
  const previewAfter = q(h.hostEl, '#fd_ws_editor_preview_body').innerHTML;
  assert.ok(previewAfter.includes('E2E 新文本'), '输入后预览应立即出现新文本');
  assert.notEqual(previewAfter, previewBefore, '预览应发生变化');
  clickEl(h.hostEl, '[data-fd-ws-act="editor-save"]');
  await Promise.resolve();
  assert.ok(h.hostEl.querySelector('#fd_ws_editor_form'), '普通保存后编辑抽屉应保持打开，便于连续修改');
  assert.ok(h.hostEl.querySelector('.fw-ws-drawer'), '普通保存后右侧编辑抽屉应仍在');
  assert.ok(h.hostEl.querySelector('.fw-ws-drawer').innerHTML.includes('已改写'), '保存官方覆盖后抽屉应标记已改写');
  const map = h.gs.workshop.officialOverrides.storyArc;
  assert.ok(map[`themeCard:${first.id}`], '应写入 themeCard:ID 覆盖');
  assert.equal(map[`themeCard:${first.id}`].text, newText, '覆盖文本应为新输入');
  assert.ok(h.calls.commit >= 1 && h.rebuilds() >= 1, '保存后应 commit + 重建 runtime');
  clickEl(h.hostEl, '[data-fd-ws-act="editor-cancel"]');
  // 相位 Tab 查看 P1 题材卡：应显示已改写 + 恢复按钮
  clickEl(h.hostEl, '[data-fd-ws-act="phase"][data-fd-ws-fv="P1"]');
  const tcard = q(h.hostEl, `[data-fd-ws-card="storyThemeCard:${first.id}"]`);
  assert.ok(tcard.innerHTML.includes('已改写'), '已覆盖的题材卡应显示已改写来源徽章');
  assert.ok(tcard.innerHTML.includes('E2E 新文本'), '卡片正文应为覆盖后的新文本');
  const restoreBtn = tcard.querySelector('[data-fd-ws-act="restore"]');
  assert.ok(restoreBtn, '已改写官方题材卡应有恢复原版按钮');
  dispatchClick(restoreBtn);
  await Promise.resolve();
  assert.equal(h.gs.workshop.officialOverrides.storyArc[`themeCard:${first.id}`], undefined, '恢复原版应清除 themeCard 覆盖');
  const tcard2 = q(h.hostEl, `[data-fd-ws-card="storyThemeCard:${first.id}"]`);
  assert.ok(!tcard2.innerHTML.includes('E2E 新文本'), '恢复后卡片应回到官方原文本');
  assert.ok(!tcard2.innerHTML.includes('已改写'), '恢复后不应再标记已改写');
});

test('题材编辑器：官方题材新增行保存为自建题材卡（moduleId=官方题材），不覆盖整题', async () => {
  const h = makeViewHarness();
  h.mount();
  clickEl(h.hostEl, '[data-fd-ws-act="track"][data-fd-ws-fv="story"]');
  const card = q(h.hostEl, '[data-fd-ws-card="storyTheme:M01"]');
  dispatchClick(card.querySelector('[data-fd-ws-act="edit"]'));
  await Promise.resolve();
  const official = fullLex(h.gs).story.modules.find((t) => t.id === 'M01');
  const first = official.phases.P1[0];
  const oldText = q(h.hostEl, '#fd_ws_f_phases_P1').value || q(h.hostEl, '#fd_ws_f_phases_P1').textContent || '';
  assert.ok(oldText.includes(String(first.text).slice(0, 8)), '相位框应预填现有 P1 文本');
  setInput(h.hostEl, '#fd_ws_f_phases_P1', `${oldText}\n新增的雨夜卡：她把伞留在门口，说不用还。`);
  clickEl(h.hostEl, '[data-fd-ws-act="editor-save"]');
  await Promise.resolve();
  const pack = h.gs.workshop.packs.local_user_pack || h.gs.workshop.packs.find?.((p) => p.packId === 'local_user_pack');
  const local = Array.isArray(h.gs.workshop.packs) ? h.gs.workshop.packs.find((p) => p.packId === 'local_user_pack') : pack;
  assert.ok(local, '应存在 local_user_pack');
  const added = (local.storyArc.themeCards || []).filter((c) => c.moduleId === 'M01');
  assert.equal(added.length, 1, '新增行应保存为 1 张自建题材卡');
  assert.ok(added[0].text.includes('新增的雨夜卡'), '新增卡正文应正确');
  assert.equal(local.storyArc.customThemes.length, 0, '不应把官方题材整体复制为自建题材');
  // 覆盖只包含改动的第一行
  assert.equal(h.gs.workshop.officialOverrides.storyArc[`themeCard:${first.id}`], undefined, '首行文本未变，不应写覆盖');
});

test('试演：可挂起项走 onArmTrial，不可挂起资产走 onTrial 预览；回调缺失时回退只读 runWorkshopTrial', async () => {
  const h = makeViewHarness();
  const lex = fullLex(h.gs);
  const dailyCard = lex.daily.modules[0].cards[0];
  await h.view.runTrial('dailyCard', dailyCard);
  assert.equal(h.calls.armTrial.length, 1, '日常卡试演应走 onArmTrial');
  assert.equal(h.calls.trial.length, 0, '日常卡试演不应走只读 onTrial');
  assert.equal(h.calls.armTrial[0].scope, 'daily');
  assert.equal(h.calls.armTrial[0].track, 'cards');
  assert.equal(h.view.getState().trial.mode, 'arm');
  // 题材卡（可挂起）
  const tc = { id: 'M01_P1_001', moduleId: 'M01', phase: 'P1', text: '雨夜卡' };
  await h.view.runTrial('storyThemeCard', tc, { themeId: 'M01' });
  assert.equal(h.calls.armTrial.length, 2, '题材卡试演应走 onArmTrial');
  assert.equal(h.calls.armTrial[1].scope, 'storyArc');
  assert.equal(h.calls.armTrial[1].kind, 'themeCard');
  // 不可挂起资产（骨架）走只读预览 onTrial
  const sk = lex.story.skeletons[0];
  await h.view.runTrial('skeleton', sk);
  assert.equal(h.calls.trial.length, 1, '骨架试演应走 onTrial 只读预览');
  assert.equal(h.calls.trial[0].kind, 'skeleton');
  assert.equal(h.view.getState().trial.mode, 'preview');
  assert.ok(h.hostEl.innerHTML.includes('fd-ws-trial'), '试演结果面板应渲染');
  // 回调缺失：回退 runWorkshopTrial 只读，不抛错、面板可显示
  const h2 = makeViewHarness({ noCallbacks: true });
  await h2.view.runTrial('skeleton', sk);
  const t2 = h2.view.getState().trial;
  assert.ok(t2 && t2.loading === false, '兜底试演应完成');
  assert.ok(t2.mode === 'preview', '兜底试演应为只读预览');
  assert.ok(h2.hostEl.innerHTML.includes('fd-ws-trial'), '兜底试演也应渲染结果面板');
  // 伏笔：回调缺失时兜底只读预览，不挂起
  const fsItem = lex.daily.foreshadowings[0];
  await h2.view.runTrial('foreshadowing', fsItem, { foreshadowMode: 'plant' });
  const t3 = h2.view.getState().trial;
  assert.ok(t3 && t3.loading === false, '伏笔兜底试演应完成');
  assert.equal(t3.foreshadowMode, 'plant');
  assert.equal(t3.mode, 'preview', '回调缺失时伏笔只做只读预览');
});

test('窄屏大类抽屉：触发条展开目录、选定后关闭并聚焦右侧列表，关闭按钮复位', async () => {
  const h = makeViewHarness();
  h.mount();
  let s = h.view.getState();
  assert.equal(s.catDrawerOpen, false, '初始抽屉应关闭');
  const trigger = q(h.hostEl, '[data-fd-ws-act="cat-drawer-toggle"]');
  assert.ok(trigger.textContent.includes('📂 当前：'), '触发条应显示当前目录入口');
  assert.ok(trigger.textContent.includes('全部'), '未选大类时触发条显示全部卡片');
  assert.equal(h.hostEl.querySelector('.fd-ws-cat-drawer'), null, '初始不渲染抽屉浮层');
  dispatchClick(trigger);
  s = h.view.getState();
  assert.equal(s.catDrawerOpen, true, '点击触发条应打开抽屉');
  const drawer = q(h.hostEl, '.fd-ws-cat-drawer');
  assert.ok(drawer.getAttribute('role') === 'dialog' && drawer.getAttribute('aria-modal') === 'true', '抽屉应为模态对话框语义');
  const search = q(drawer, '[data-fd-ws-navsearch]');
  assert.ok(search && search.getAttribute('aria-label') === '筛选大类', '抽屉目录搜索应接入安全的目录筛选输入');
  const row = q(drawer, '[data-fd-ws-act="nav-module"][data-fd-ws-fv="life_friction"]');
  assert.ok(row, '抽屉内应列出大类');
  dispatchClick(row);
  s = h.view.getState();
  assert.equal(s.catDrawerOpen, false, '选定大类后抽屉应自动关闭');
  assert.equal(s.navFilter?.value, 'life_friction', '应切到选定大类');
  assert.equal(h.hostEl.querySelector('.fd-ws-cat-drawer'), null, '关闭后不保留抽屉浮层');
  await tick();
  assert.equal(globalThis.document.activeElement?.id, 'fd_ws_canvas', '选定后应把焦点交还右侧列表');
  dispatchClick(q(h.hostEl, '[data-fd-ws-act="cat-drawer-toggle"]'));
  assert.ok(q(h.hostEl, '.fd-ws-cat-drawer'), '再次点击应打开抽屉');
  dispatchClick(q(h.hostEl, '.fd-ws-cat-drawer [data-fd-ws-act="cat-drawer-close"]'));
  assert.equal(h.view.getState().catDrawerOpen, false, '关闭按钮应关闭抽屉');
});

// ===== v1.5 创意工坊 IA 重构：双栏/全宽、目录完整、权重快调、新建预填、导航去重、按钮唯一、卡片降噪、机制速览折叠 =====

function expandAllNavGroups(h) {
  for (let i = 0; i < 32; i += 1) {
    const btn = h.hostEl.querySelector('.fd-ws-nav-caret[aria-expanded="false"]');
    if (!btn) return;
    dispatchClick(btn);
  }
}

test('isTwoColumnSection：日常主题与故事链 6 板块双栏，填空造句等日常板块全宽（pack 轨不走此函数）', () => {
  const two = [
    ['daily', 'modules'],
    ['story', 'themes'], ['story', 'dimensions'], ['story', 'skeletons'],
    ['story', 'blueprints'], ['story', 'twists'], ['story', 'endings'],
  ];
  for (const [t, s] of two) assert.equal(isTwoColumnSection(t, s), true, `${t}/${s} 应为双栏`);
  const all = [...SECTIONS.daily.map((s) => ['daily', s.id]), ...SECTIONS.story.map((s) => ['story', s.id])];
  assert.equal(all.length, 13);
  for (const [t, s] of all) {
    if (two.some(([a, b]) => a === t && b === s)) continue;
    assert.equal(isTwoColumnSection(t, s), false, `${t}/${s} 应为全宽`);
  }
  assert.equal(isTwoColumnSection('pack', ''), false, '扩展包轨不适用双栏');
});

test('目录完整性：24 个官方日常大类 / 37 个故事题材 / V01–V14 全部可导航', () => {
  const h = makeViewHarness();
  h.mount();
  expandAllNavGroups(h);
  const moduleRows = qa(h.hostEl, '[data-fd-ws-act="nav-module"]');
  assert.equal(moduleRows.length, 31, '左栏应列出全部 31 个官方日常大类');
  const moduleIds = moduleRows.map((el) => el.getAttribute('data-fd-ws-fv'));
  for (const id of ['life_friction', 'nsfw_play', 'crisis_eerie']) assert.ok(moduleIds.includes(id), `缺少大类 ${id}`);
  const groups = qa(h.hostEl, '.fd-ws-nav-group .fd-ws-nav-group-label').map((el) => el.textContent);
  for (const title of ['☀️ 正面板块', '⚡ 负面板块']) assert.ok(groups.some((g) => g.includes(title)), `缺少极性分组 ${title}`);
  const rows = qa(h.hostEl, '[data-fd-ws-act="nav-module"]');
  for (const row of rows) {
    const name = q(row, '.fd-ws-nav-name');
    assert.ok(name && !name.textContent.includes('☀️ 正面') && !name.textContent.includes('⚡ 负面'), '极性已由分组表达，行内不再重复极性徽标');
    assert.ok(q(row, '.fd-ws-nav-sub'), '每条大类应有第二行数量/门控副行');
  }
  // 槽位词表
  clickEl(h.hostEl, '[data-fd-ws-act="section"][data-fd-ws-fv="slots"]');
  clickEl(h.hostEl, '[data-fd-ws-act="slot-tab"][data-fd-ws-fv="tables"]');
  assert.equal(qa(h.hostEl, '[data-fd-ws-act="slot-lib-select"]').length, 28, '词库页左栏应列出 28 张官方词表');
  // 故事链题材
  clickEl(h.hostEl, '[data-fd-ws-act="track"][data-fd-ws-fv="story"]');
  expandAllNavGroups(h);
  assert.equal(qa(h.hostEl, '[data-fd-ws-act="nav-theme"]').length, 37, '左栏应列出 37 个故事题材');
  // 14 维镜头
  clickEl(h.hostEl, '[data-fd-ws-act="section"][data-fd-ws-fv="dimensions"]');
  const dimRows = qa(h.hostEl, '[data-fd-ws-act="nav-item"][data-fd-ws-fv="storyDimension"]');
  assert.equal(dimRows.length, 14, '左栏应列出 V01–V14');
  assert.deepEqual(dimRows.map((el) => el.getAttribute('data-fd-ws-arg')), Array.from({ length: 14 }, (_, i) => `V${String(i + 1).padStart(2, '0')}`));
});

test('左栏权重胶囊：点击写 chatState.blocks，状态灯与 inspectItemTriggerStatus 实时变化', () => {
  const h = makeViewHarness();
  h.mount();
  const id = 'life_friction';
  assert.equal(h.cs.blocks[id], 'x1', '默认预设里 life_friction 为低权');
  const cap = () => q(h.hostEl, `[data-fd-ws-act="weight-cycle"][data-fd-ws-fv="${id}"]`);
  assert.equal(cap().textContent, '低');
  dispatchClick(cap());
  assert.equal(h.cs.blocks[id], 'x2', '第一次点击应升到中权');
  assert.equal(cap().textContent, '中');
  assert.equal(h.calls.commit, 1, '权重变化应写回工作台');
  assert.equal(h.calls.stateChanged, 1, '权重变化应触发 onStateChanged（刷新微面板与状态灯）');
  dispatchClick(cap());
  assert.equal(h.cs.blocks[id], 'x3');
  dispatchClick(cap());
  assert.equal(h.cs.blocks[id], 'off', '第 4 态回到关闭');
  assert.equal(cap().textContent, '关');
  const lex = fullLex(h.gs);
  const card = lex.daily.modules.find((m) => m.id === id).cards[0];
  assert.equal(inspectItemTriggerStatus('dailyCard', card, h.gs, h.cs).active, false, '权重归零后条目应变为未激活');
  const lamp = qa(h.hostEl, '[data-fd-ws-card]').find((el) => el.innerHTML.includes('⚪ 未激活'));
  assert.ok(lamp, '画布上的状态灯应同步显示未激活');
});

test('新建上下文预填：大类卡 / 题材招式卡 / 镜头词条', () => {
  const h = makeViewHarness();
  h.mount();
  clickEl(h.hostEl, '[data-fd-ws-act="nav-module"][data-fd-ws-fv="life_friction"]');
  clickEl(h.hostEl, '[data-fd-ws-act="new-dailyCard"]');
  assert.equal(h.view.getState().editor.context.moduleId, 'life_friction', '大类卡编辑器应预填所属大类');
  clickEl(h.hostEl, '[data-fd-ws-act="editor-cancel"]');
  clickEl(h.hostEl, '[data-fd-ws-act="track"][data-fd-ws-fv="story"]');
  clickEl(h.hostEl, '[data-fd-ws-act="nav-theme"][data-fd-ws-fv="M01"]');
  clickEl(h.hostEl, '[data-fd-ws-act="phase"][data-fd-ws-fv="P2"]');
  clickEl(h.hostEl, '[data-fd-ws-act="new-theme-card"]');
  const ed = h.view.getState().editor;
  assert.equal(ed.context.themeId, 'M01', '题材卡编辑器应预填题材');
  assert.equal(ed.context.phase, 'P2', '题材卡编辑器应预填相位');
  clickEl(h.hostEl, '[data-fd-ws-act="editor-cancel"]');
  clickEl(h.hostEl, '[data-fd-ws-act="section"][data-fd-ws-fv="dimensions"]');
  clickEl(h.hostEl, '[data-fd-ws-act="new-vector"]');
  assert.equal(h.view.getState().editor.context.dimensionId, 'V01', '镜头词编辑器应预选当前维度');
});

test('导航去重：左栏不再列板块；全宽板块不渲染 nav 且画布不被 mobileOpen 隐藏', () => {
  const h = makeViewHarness();
  h.mount();
  assert.ok(h.hostEl.querySelector('nav.fd-ws-nav'), '双栏板块应渲染左栏目录');
  assert.equal(qa(h.hostEl, 'nav.fd-ws-nav [data-fd-ws-act="section"]').length, 0, '左栏不得再列板块入口');
  clickEl(h.hostEl, '[data-fd-ws-act="section"][data-fd-ws-fv="furnace"]');
  assert.equal(h.hostEl.querySelector('nav.fd-ws-nav'), null, '全宽板块不渲染左栏');
  const main = q(h.hostEl, 'main.fd-ws-main');
  assert.ok(!main.className.includes('fd-ws-mobile-hidden'), '全宽板块画布不得被 mobileOpen 隐藏');
  assert.ok(q(h.hostEl, '.fd-ws-layout').className.includes('fd-ws-layout-full'), '全宽板块应有全宽布局类');
});

test('2.0 新建入口归位：顶栏每屏仅一个「+ 新建」主按钮；桌面左栏与窄屏抽屉各保留一个大类新建入口', () => {
  const h = makeViewHarness();
  h.mount();
  const topBtn = () => qa(h.hostEl, '.fd-ws-topbar-new [data-fd-ws-act]');
  assert.equal(topBtn().length, 1, '主顶栏右侧只应有一个主操作按钮');
  assert.ok(topBtn()[0].textContent.includes('+ 新建'));
  assert.equal(qa(h.hostEl, '.fd-ws-side [data-fd-ws-act="new-custom-module"]').length, 1, '桌面左栏应有且仅有一个新建主题大类入口');
  assert.equal(qa(h.hostEl, '.fd-ws-cat-drawer-new').length, 1, '窄屏抽屉触发区应有且仅有一个新建大类入口');
  clickEl(h.hostEl, '[data-fd-ws-act="track"][data-fd-ws-fv="story"]');
  assert.equal(topBtn().length, 1, '故事链主顶栏也只应有一个主操作按钮');
  assert.equal(qa(h.hostEl, '.fd-ws-side [data-fd-ws-act="new-theme"]').length, 1, '桌面左栏应有且仅有一个新建题材大类入口');
  assert.equal(qa(h.hostEl, '.fd-ws-cat-drawer-new').length, 1, '故事链窄屏抽屉也只保留一个新建入口');
});

test('卡片降噪：不显示内部英文 ID、官方徽章与尾声调 ID', () => {
  const h = makeViewHarness();
  h.mount();
  const card = qa(h.hostEl, '[data-fd-ws-card]').find((el) => (el.getAttribute('data-fd-ws-card') || '').startsWith('dailyCard:'));
  assert.ok(!/所属大类：/.test(card.innerHTML), '日常卡不应显示所属大类 ID 行');
  assert.equal(qa(h.hostEl, '.fd-ws-badge-official').length, 0, '官方原生卡不显示「官方」徽章');
  clickEl(h.hostEl, '[data-fd-ws-act="section"][data-fd-ws-fv="vector"]');
  assert.ok(!/ID F\d{2}/.test(h.hostEl.innerHTML), '16 维卡不应显示内部 ID');
  clickEl(h.hostEl, '[data-fd-ws-act="track"][data-fd-ws-fv="story"]');
  clickEl(h.hostEl, '[data-fd-ws-act="section"][data-fd-ws-fv="endings"]');
  assert.ok(!/尾声调 ID/.test(h.hostEl.innerHTML), '尾声卡不应显示尾声调 ID');
  assert.ok(!/\(sk_[a-z0-9_]+\)/.test(h.hostEl.innerHTML), '蓝图卡不应在括号里显示骨架 ID');
});

test('机制说明：平时 0 占位，点击 ⓘ 机制 弹出归属/注入/触发说明，关闭后恢复', () => {
  const h = makeViewHarness();
  h.mount();
  assert.equal(h.view.getState().infoOpen, false, '默认不打开机制说明');
  assert.equal(h.hostEl.querySelector('.fd-ws-info-pop'), null, '平时不渲染机制弹层（0 占位）');
  assert.equal(h.hostEl.querySelector('.fd-ws-quick-summary'), null, '不再有常驻说明横幅');
  const open = q(h.hostEl, '[data-fd-ws-act="info-open"]');
  assert.ok(open.textContent.includes('机制'), '板块条右侧应有极轻的机制按钮');
  assert.equal(open.getAttribute('aria-expanded'), 'false');
  dispatchClick(open);
  assert.equal(h.view.getState().infoOpen, true, '点击后应打开机制说明');
  const pop = q(h.hostEl, '.fd-ws-info-pop');
  assert.ok(pop.getAttribute('role') === 'dialog' && pop.getAttribute('aria-modal') === 'true', '机制说明应是模态对话框');
  const text = q(pop, '.fd-ws-info-body').textContent;
  assert.ok(text.includes('归属：') && text.includes('注入位置：'), '说明应包含归属与注入位置');
  assert.ok(text.includes(SECTION_GUIDE.modules.timing), '说明应包含当前板块触发机制');
  assert.equal(q(h.hostEl, '[data-fd-ws-act="info-open"]').getAttribute('aria-expanded'), 'true');
  dispatchClick(q(pop, '[data-fd-ws-act="info-close"]'));
  assert.equal(h.view.getState().infoOpen, false, '关闭按钮应收起说明');
  assert.equal(h.hostEl.querySelector('.fd-ws-info-pop'), null, '收起后不保留说明节点');
});

test('红线：新工坊源码无 AI 编剧/节点/重构本幕/强制推进/+1 轮等禁用文案；不拷贝官方词库', () => {
  const files = ['src/ui/workshopView.js', 'src/ui/workshopEditorModal.js', 'src/ui/workshopPrompt.js', 'src/ui/workbenchModal.js', 'src/ui/microPanel.js'];
  const forbidden = /AI 编剧|AI编剧|🤖 AI|重构本幕|createStoryArc|advanceArcNode|reweaveCurrentAct|arcPrompts|fd_arc_extend|\+1 轮|\+1轮/;
  for (const f of files) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.equal(forbidden.test(src), false, `${f} 不得包含禁用文案/ID`);
  }
  // 工坊 CSS：禁止 position:fixed 与 bottom:0/inset:0 组合；含响应式与动效克制
  const css = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
  const wsMarker = css.indexOf('v1.4.0 创意工坊（fd-ws-*）');
  assert.ok(wsMarker > 0, 'style.css 应包含 v1.4.0 创意工坊样式段');
  const wsStart = css.lastIndexOf('/*', wsMarker);
  const wsCss = css.slice(Math.max(0, wsStart)).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(/bottom\s*:\s*0/.test(wsCss), false, '创意工坊样式不得写 bottom:0');
  assert.equal(/inset\s*:\s*0/.test(wsCss), false, '创意工坊样式不得写 inset:0');
  // 2.0 机制说明与窄屏大类抽屉相对工坊内容区绝对定位，确保窄工作台内不溢出；
  // 任何保留下来的 fixed 浮层也不得搭配 bottom:0 / inset:0。
  const wsFixedRules = [...wsCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => /position\s*:\s*fixed/.test(m[2]));
  for (const rule of wsFixedRules) {
    assert.match(rule[1], /\.fd-ws-(?:info-backdrop|info-pop|cat-drawer-backdrop|cat-drawer|cat-drawer-wrap)/, '仅机制说明与手机大类抽屉允许 fixed');
    assert.equal(/bottom\s*:\s*0/.test(rule[2]), false, 'fixed 浮层不得使用 bottom:0');
    assert.equal(/inset\s*:\s*0/.test(rule[2]), false, 'fixed 浮层不得使用 inset:0');
  }
  assert.ok(/\.fd-ws\s*\{[^}]*position\s*:\s*relative/.test(wsCss), '工坊内容区应为抽屉与机制说明提供受控定位上下文');
  assert.ok(/\.fd-ws\s+\.fd-ws-cat-drawer\s*\{[^}]*position\s*:\s*absolute/.test(wsCss), '手机大类抽屉应相对工坊内容区受控定位');
  assert.ok(/\.fd-ws\s+\.fd-ws-info-pop\s*\{[^}]*position\s*:\s*absolute/.test(wsCss), '机制说明应相对工坊内容区受控定位');
  assert.ok(/@media\s*\(min-width:\s*769px\)/.test(wsCss), '应有桌面 clamp 宽度媒体查询');
  assert.ok(/@media\s*\(max-width:\s*768px\)/.test(wsCss), '应有手机 <=768px 二级钻取媒体查询');
  assert.ok(/clamp\(/.test(wsCss), '桌面宽度应使用 clamp');
  assert.ok(/touch-action:\s*pan-y/.test(css), '保持 touch-action: pan-y');
  assert.ok(/prefers-reduced-motion/.test(css), '保持 prefers-reduced-motion');
});

// ===== v1.5 交付 A–D：7 板块统一 / 映射条 / 填空造句 / 跨大类搜索 =====

test('DAILY_SECTION_META：7 条覆盖、名称唯一、与 SECTIONS 一一对应', () => {
  assert.equal(DAILY_SECTION_META.length, 7, '日常应有 7 个板块元数据');
  const names = DAILY_SECTION_META.map((m) => m.name);
  assert.deepEqual(names, ['主题卡', '填空造句', '灵感碰撞', '错频反差', '分支伏笔', '叙事镜头', '导演减法']);
  assert.equal(new Set(names).size, 7, '板块名称必须唯一');
  assert.equal(new Set(DAILY_SECTION_META.map((m) => m.trackKey)).size, 7);
  assert.equal(new Set(DAILY_SECTION_META.map((m) => m.switchKey)).size, 7);
  assert.deepEqual(DAILY_SECTION_META.map((m) => m.group), ['主火花', '主火花', '主火花', '加料催化', '加料催化', '运镜与护栏', '运镜与护栏']);
  for (const meta of DAILY_SECTION_META) {
    assert.ok(meta.injection.startsWith('【') && meta.injection.endsWith('】'), `${meta.name} 的注入段应带【】`);
    const hit = SECTIONS.daily.find((s) => sectionMeta('daily', s.id) === meta);
    assert.ok(hit, `DAILY_SECTION_META 的 ${meta.sectionId} 应在 SECTIONS.daily 有对应板块`);
    assert.equal(sectionMeta('daily', hit.id).name, meta.name);
  }
  assert.equal(sectionMeta('story', 'themes'), null, '故事链不套用日常元数据');
});

test('日常 7 板块统一命名：L2 胶囊与机制说明不再出现旧名', () => {
  const h = makeViewHarness();
  h.mount();
  const oldNames = ['16维向量', '方向槽位', '节奏槽位', '跨轮伏笔', '防套路禁令'];
  for (const sec of SECTIONS.daily) {
    clickEl(h.hostEl, `[data-fd-ws-act="section"][data-fd-ws-fv="${sec.id}"]`);
    const l2 = q(h.hostEl, '.fd-ws-capsules-daily').innerHTML;
    assert.ok(l2.includes(sec.label), `L2 应显示统一名称「${sec.label}」`);
    dispatchClick(q(h.hostEl, '[data-fd-ws-act="info-open"]'));
    const infoText = q(h.hostEl, '.fd-ws-info-body').textContent;
    for (const old of oldNames) {
      assert.ok(!l2.includes(old), `L2 不应再出现旧名「${old}」`);
      assert.ok(!infoText.includes(old), `机制说明不应再出现旧名「${old}」`);
    }
    dispatchClick(q(h.hostEl, '[data-fd-ws-act="info-close"]'));
  }
});

test('板块机制说明：归属 / 状态 / 注入段齐全，叙事镜头读独立开关与概率', () => {
  const h = makeViewHarness();
  h.mount();
  for (const sec of SECTIONS.daily) {
    clickEl(h.hostEl, `[data-fd-ws-act="section"][data-fd-ws-fv="${sec.id}"]`);
    const bar = q(h.hostEl, '.fd-ws-capsulebar');
    assert.equal(qa(bar, 'input[data-fd-ws-act="board-track-toggle"]').length, 1, `${sec.id} 板块条应有总开关`);
    assert.ok(q(bar, '[data-fd-ws-act="info-open"]').textContent.includes('机制'), `${sec.id} 应有机制说明入口`);
    dispatchClick(q(bar, '[data-fd-ws-act="info-open"]'));
    const pop = q(h.hostEl, '.fd-ws-info-pop');
    const text = pop.textContent;
    assert.ok(text.includes('归属：'), `${sec.id} 说明应有归属`);
    assert.ok(text.includes('注入位置：'), `${sec.id} 说明应有注入位置`);
    assert.ok(/已启用（(?:\d+%|常驻)）|已关闭/.test(text), `${sec.id} 说明应有启用状态与占比`);
    dispatchClick(q(pop, '[data-fd-ws-act="info-close"]'));
  }
  clickEl(h.hostEl, '[data-fd-ws-act="section"][data-fd-ws-fv="vector"]');
  assert.ok(q(h.hostEl, '.fd-ws-capsules-daily').textContent.includes('叙事镜头'), '第 7 板块应叫叙事镜头');
  const info = sectionMappingInfo('daily', 'vector', h.gs);
  assert.equal(info.isVector, true);
  assert.equal(info.enabled, h.gs.dailyVectorEnabled !== false, '叙事镜头开关应读 dailyVectorEnabled');
  const expectedRate = Number.isFinite(Number(h.gs.dailyVectorChance)) ? Math.max(0, Math.min(100, Number(h.gs.dailyVectorChance))) : 50;
  assert.equal(info.rate, expectedRate, '叙事镜头概率应读 dailyVectorChance');
  dispatchClick(q(h.hostEl, '[data-fd-ws-act="info-open"]'));
  const vectorPop = q(h.hostEl, '.fd-ws-info-pop');
  if (info.enabled) assert.ok(vectorPop.textContent.includes(`已启用（${info.rate}%）`), '说明应显示叙事镜头概率');
  else assert.ok(vectorPop.textContent.includes('已关闭'), '说明应显示叙事镜头关闭');
  assert.ok(vectorPop.textContent.includes(SECTION_GUIDE.vector.timing), '说明应展示当前板块触发机制');
});

test('板块条行内开关：写回 gs 并重绘，不触发行导航，机制说明同步状态', () => {
  const h = makeViewHarness();
  h.mount();
  const sectionBefore = h.view.getState().section;
  const box = () => q(h.hostEl, '[data-fd-ws-act="board-track-toggle"][data-fd-ws-track="cards"]');
  const wasEnabled = h.gs.dailySubModules?.cards !== false;
  dispatchClick(box());
  assert.equal(h.gs.dailySubModules.cards, !wasEnabled, '开关应写回 dailySubModules');
  assert.equal(h.calls.commit, 1, '开关应提交一次');
  assert.equal(h.view.getState().section, sectionBefore, '开关不得触发板块导航');
  dispatchClick(q(h.hostEl, '[data-fd-ws-act="info-open"]'));
  assert.ok(q(h.hostEl, '.fd-ws-info-pop').textContent.includes(wasEnabled ? '已关闭' : '已启用'), '重绘后机制说明状态应同步');
  dispatchClick(q(h.hostEl, '[data-fd-ws-act="info-close"]'));
  dispatchClick(box());
  assert.equal(h.gs.dailySubModules.cards, wasEnabled);
  clickEl(h.hostEl, '[data-fd-ws-act="section"][data-fd-ws-fv="vector"]');
  const vBefore = h.gs.dailyVectorEnabled !== false;
  dispatchClick(q(h.hostEl, '[data-fd-ws-act="board-track-toggle"][data-fd-ws-track="vectors"]'));
  assert.equal(h.gs.dailyVectorEnabled, !vBefore, '叙事镜头开关应写 dailyVectorEnabled');
});

test('填空造句双页签：模板页无常驻词表栏，词库页承载词表管理', () => {
  const h = makeViewHarness();
  h.mount();
  clickEl(h.hostEl, '[data-fd-ws-act="section"][data-fd-ws-fv="slots"]');
  const tabs = qa(h.hostEl, '[data-fd-ws-act="slot-tab"]');
  assert.equal(tabs.length, 2, '应有造句模板 / 填空词库两个页签');
  assert.ok(tabs[0].textContent.includes('造句模板'));
  assert.ok(tabs[1].textContent.includes('填空词库'));
  assert.equal(h.hostEl.querySelector('#fd_ws_slot_word_input'), null, '模板页不应常驻词表管理');
  assert.equal(h.hostEl.querySelector('.fd-ws-table-mgr'), null, '模板页不应出现隔离词表管理块');
  // 2.0 默认列表把正文渲染为单行预览；完整正文（含可点击词块芯片）在精简网格视图查看。
  dispatchClick(q(h.hostEl, '[data-fd-ws-act="view-mode"][data-fd-ws-fv="grid"]'));
  const card = qa(h.hostEl, '[data-fd-ws-card]').find((el) => (el.getAttribute('data-fd-ws-card') || '').startsWith('slot:'));
  assert.ok(card, '模板页应有造句模板卡');
  assert.ok(!card.innerHTML.includes('{{slot:'), '模板卡不应显示原始 {{slot:}} token');
  assert.ok(qa(card, '[data-fd-ws-act="slot-preview"]').length >= 1, '模板卡应把词块渲染为可点击芯片');
  dispatchClick(qa(h.hostEl, '[data-fd-ws-act="slot-tab"]')[1]);
  assert.equal(qa(h.hostEl, '[data-fd-ws-act="slot-lib-select"]').length, 28, '词库页左栏应列出 28 张官方词表');
  dispatchClick(qa(h.hostEl, '[data-fd-ws-act="slot-lib-select"]')[0]);
  assert.ok(h.hostEl.querySelector('[data-fd-ws-slot-batch]'), '词库详情应有多行批量录入框');
});

test('填空造句纯函数：批量词解析 / 模板预览 / 试拼 / 随机取样', () => {
  assert.deepEqual(parseBatchWords(' 走 \n\n停\n走\n'), ['走', '停']);
  assert.deepEqual(parseBatchWords(''), []);
  assert.equal(normalizeBatchText(' a \n\nb\na\n'), 'a\nb\n');
  const map = new Map([['动作', ['走', '停']]]);
  const pv = renderSlotCardPreview('先{{slot:动作}}，再{{slot:缺表}}', map);
  assert.ok(!pv.html.includes('{{slot:'), '预览不应含原始 token');
  assert.deepEqual(pv.tokens, ['动作', '缺表']);
  assert.ok(pv.html.includes('[动作]'));
  const trial = buildSlotTrial('先{{slot:动作}}', map, () => 0);
  assert.equal(trial.text, '先走');
  assert.ok(!trial.text.includes('{{slot:'));
  assert.equal(trial.ok, true);
  assert.deepEqual(trial.fills, [{ table: '动作', word: '走', ok: true }]);
  const missing = buildSlotTrial('{{slot:缺表}}', map, () => 0);
  assert.equal(missing.ok, false);
  assert.ok(missing.text.includes('缺词表'));
  assert.deepEqual(pickRandomWords(['a', 'b', 'c'], 2, () => 0), ['a', 'b']);
  assert.equal(seededRng(7)(), seededRng(7)(), '同一随机种子应得到同一序列');
  assert.notEqual(seededRng(7)(), seededRng(8)());
});

test('跨大类搜索：大类内 0 结果时可一键跳转全部大类', async () => {
  const h = makeViewHarness();
  h.mount();
  expandAllNavGroups(h);
  clickEl(h.hostEl, '[data-fd-ws-act="nav-module"][data-fd-ws-fv="life_friction"]');
  assert.equal(h.view.getState().navFilter?.type, 'module');
  const kw = 'zq-no-such-card-zz';
  setInput(h.hostEl, '#fd_ws_search', kw);
  await new Promise((resolve) => setTimeout(resolve, 240));
  const btn = q(h.hostEl, '[data-fd-ws-act="search-all-categories"]');
  assert.ok(btn.textContent.includes('当前大类无匹配'), '应提示当前大类无匹配');
  assert.ok(btn.textContent.includes(`全部大类中搜索「${kw}」`), '应带关键词提示');
  dispatchClick(btn);
  assert.equal(h.view.getState().navFilter, null, '点击后应清除大类过滤');
  assert.equal(h.view.getState().search, kw, '点击后应保留关键词');
});

test('E2E 回归：故事题材卡的 DOM 复制按钮实际复制成功，不因 item 未定义被兜底吞成通用错误', async () => {
  const h = makeViewHarness();
  h.mount();
  clickEl(h.hostEl, '[data-fd-ws-act="track"][data-fd-ws-fv="story"]');
  const card = q(h.hostEl, '[data-fd-ws-card="storyTheme:M01"]');
  const copyBtn = card.querySelector('[data-fd-ws-act="copy"]');
  assert.ok(copyBtn, '官方题材卡应带复制按钮');

  dispatchClick(copyBtn);
  await Promise.resolve();
  await Promise.resolve();

  const local = partsOf(h.gs).local;
  const copies = local?.storyArc?.customThemes || [];
  const official = fullLex(h.gs).story.modules.find((t) => t.id === 'M01');
  assert.equal(copies.length, 1, '点击复制按钮后本地创作包应新增 1 个自建题材');
  assert.ok(String(copies[0].id).startsWith('XM_'), '复制出的自建题材应有独立的自建 ID');
  assert.equal(copies[0].family, 'custom', '复制出的自建题材应归类为自定义题材');
  assert.equal(copies[0].phases.P1.length, official.phases.P1.length, '复制出的自建题材应包含原题材的全部相位卡');
  assert.ok(String(copies[0].name).includes('副本'), '复制出的自建题材名称应带副本后缀');
  assert.ok(h.calls.commit >= 1 && h.rebuilds() >= 1, '复制后应提交并重建运行数据');
  const toastText = h.dom.body.querySelector('.fd-toast')?.textContent || '';
  assert.ok(toastText.includes('已复制'), `应出现复制成功提示，实际：${toastText}`);
  assert.ok(!toastText.includes('操作失败'), '复制按钮不应落入通用失败兜底');
});

test('批量管理 UI：移动端默认折叠、可展开/收起，选择与退出状态正确', () => {
  const h = makeViewHarness();
  h.mount();
  clickEl(h.hostEl, '[data-fd-ws-act="batch-toggle-mode"]');
  let bar = q(h.hostEl, '.fd-ws-batch-bar');
  assert.equal(bar.classList.contains('fd-open'), false, '进入批量后默认折叠');
  assert.equal(q(h.hostEl, '.fd-ws-batch-expand').getAttribute('aria-expanded'), 'false');
  assert.ok(q(h.hostEl, '.fd-ws-batch-count-short').textContent.includes('已选 0 /'), '移动端短计数');
  assert.ok(q(h.hostEl, '.fd-ws-batch-count-long').textContent.includes('当前筛选'), '桌面端完整计数');
  assert.ok(q(h.hostEl, '.fd-ws-batch-body'), '操作区始终在 DOM 中，由 CSS 控制折叠');

  clickEl(h.hostEl, '.fd-ws-batch-expand');
  bar = q(h.hostEl, '.fd-ws-batch-bar');
  assert.equal(bar.classList.contains('fd-open'), true, '展开操作后应加 fd-open');
  assert.equal(q(h.hostEl, '.fd-ws-batch-expand').getAttribute('aria-expanded'), 'true');
  assert.ok(q(h.hostEl, '.fd-ws-batch-expand').textContent.includes('收起操作'));

  const boxes = qa(h.hostEl, '.fd-ws-batch-check input');
  assert.ok(boxes.length > 4, '列表应有可勾选卡片');
  boxes[0].checked = true;
  dispatchClick(boxes[0]);
  const boxesAfter = qa(h.hostEl, '.fd-ws-batch-check input');
  boxesAfter[2].checked = true;
  dispatchEvent(boxesAfter[2], 'click', { shiftKey: true });
  assert.deepEqual(h.view.getState().selected, [boxes[0].getAttribute('data-fd-ws-fv'), boxesAfter[1].getAttribute('data-fd-ws-fv'), boxesAfter[2].getAttribute('data-fd-ws-fv')], 'Shift 连选应覆盖连续三项');
  assert.ok(q(h.hostEl, '.fd-ws-batch-count-short').textContent.includes('已选 3 /'), '连选后计数同步');

  clickEl(h.hostEl, '[data-fd-ws-act="batch-clear"]');
  assert.deepEqual(h.view.getState().selected, []);
  assert.equal(q(h.hostEl, '.fd-ws-batch-bar').classList.contains('fd-open'), true, '清空选择保留展开态');
  clickEl(h.hostEl, '[data-fd-ws-act="batch-toggle-mode"]');
  assert.equal(h.view.getState().batch, false);
  assert.equal(h.view.getState().batchExpanded, false, '退出批量时重置折叠态');
  assert.equal(h.hostEl.querySelector('.fd-ws-batch-bar'), null);

  clickEl(h.hostEl, '[data-fd-ws-act="batch-toggle-mode"]');
  assert.equal(q(h.hostEl, '.fd-ws-batch-bar').classList.contains('fd-open'), false, '再次进入仍默认折叠');
  assert.equal(h.view.getState().selected.length, 0);
});

test('批量管理 UI：零动作按原因反馈；删除官方条目不清空选择且提示本地自建限定', () => {
  const h = makeViewHarness();
  h.mount();
  clickEl(h.hostEl, '[data-fd-ws-act="track"][data-fd-ws-fv="story"]');
  clickEl(h.hostEl, '[data-fd-ws-act="section"][data-fd-ws-fv="blueprints"]');
  clickEl(h.hostEl, '[data-fd-ws-act="batch-toggle-mode"]');
  clickEl(h.hostEl, '.fd-ws-batch-expand');
  clickEl(h.hostEl, '[data-fd-ws-act="batch-select-all"]');
  const bpCount = h.view.getState().selected.length;
  assert.ok(bpCount > 0);
  clickEl(h.hostEl, '[data-fd-ws-act="batch-apply-polarity"]');
  let notice = q(h.hostEl, '.fd-ws-batch-notice').textContent;
  assert.ok(notice.includes(`未执行：所选 ${bpCount} 条均无法修改极性`), `零动作提示应说明操作类型，实际：${notice}`);
  assert.ok(notice.includes(`类型不支持修改极性 ×${bpCount}`), `应说明不支持原因与数量，实际：${notice}`);
  assert.equal(h.view.getState().selected.length, bpCount, '零动作不得清空选择');

  clickEl(h.hostEl, '[data-fd-ws-act="batch-toggle-mode"]');
  clickEl(h.hostEl, '[data-fd-ws-act="track"][data-fd-ws-fv="daily"]');
  clickEl(h.hostEl, '[data-fd-ws-act="batch-toggle-mode"]');
  clickEl(h.hostEl, '.fd-ws-batch-expand');
  const boxes = qa(h.hostEl, '.fd-ws-batch-check input');
  boxes[0].checked = true;
  dispatchClick(boxes[0]);
  const boxes2 = qa(h.hostEl, '.fd-ws-batch-check input');
  boxes2[1].checked = true;
  dispatchClick(boxes2[1]);
  assert.equal(h.view.getState().selected.length, 2);
  clickEl(h.hostEl, '[data-fd-ws-act="batch-delete-ask"]');
  assert.equal(h.view.getState().batchConfirm, 'delete', '点击删除应进入确认态');
  assert.ok(q(h.hostEl, '.fd-ws-batch-confirm'), '删除前应显示二次确认');
  clickEl(h.hostEl, '[data-fd-ws-act="batch-delete-confirm"]');
  notice = q(h.hostEl, '.fd-ws-batch-notice').textContent;
  assert.ok(notice.includes('未执行：没有可删除的本地自建条目'), notice);
  assert.ok(notice.includes('非本地自建条目（官方/导入包/幽灵已保护） ×2'), notice);
  assert.equal(h.view.getState().selected.length, 2, '受保护条目删除失败后保留选择');
  assert.equal(h.hostEl.querySelector('.fd-ws-batch-confirm'), null, '执行后关闭删除确认');
});

test('批量保存失败：保留当前会话结果与选择，可重试成功落盘', () => {
  let attempts = 0;
  const committed = [];
  const h = makeViewHarness({
    control: {
      commit: ({ gs: current }) => {
        attempts += 1;
        if (attempts === 1) return { ok: false, error: '磁盘已满' };
        committed.push(JSON.parse(JSON.stringify(partsOf(current).disabled)));
        return { ok: true };
      },
    },
  });
  h.mount();
  clickEl(h.hostEl, '[data-fd-ws-act="batch-toggle-mode"]');
  clickEl(h.hostEl, '.fd-ws-batch-expand');
  const boxes = qa(h.hostEl, '.fd-ws-batch-check input');
  boxes[0].checked = true;
  dispatchClick(boxes[0]);
  const selectedBefore = h.view.getState().selected.slice();
  assert.equal(selectedBefore.length, 1, '应已选中一张日常卡');
  const disabledBefore = JSON.stringify(partsOf(h.gs).disabled);

  clickEl(h.hostEl, '[data-fd-ws-act="batch-disable"]');
  assert.equal(attempts, 1, '第一次批量提交应已尝试');
  assert.equal(committed.length, 0, '失败的提交不应记为落盘');
  const notice = q(h.hostEl, '.fd-ws-batch-notice');
  assert.ok(notice.classList.contains('fd-ws-batch-notice-err'), '失败提示应使用错误态');
  assert.ok(notice.textContent.includes('保存失败：磁盘已满'), '失败提示应包含具体错误');
  assert.ok(notice.textContent.includes('仅当前会话生效'), '失败提示应说明内存态结果保留');
  assert.ok(notice.querySelector('[data-fd-ws-act="batch-retry"]'), '失败提示应提供重试按钮');
  assert.deepEqual(h.view.getState().selected, selectedBefore, '保存失败后应保留选择');
  assert.notEqual(JSON.stringify(partsOf(h.gs).disabled), disabledBefore, '批量屏蔽结果应已应用到当前会话');

  clickEl(h.hostEl, '[data-fd-ws-act="batch-retry"]');
  assert.equal(attempts, 2, '重试应再次提交');
  assert.equal(committed.length, 1, '重试成功后应落盘一次');
  assert.notEqual(JSON.stringify(committed[0]), disabledBefore, '重试落盘应包含已应用的屏蔽结果');
  assert.equal(h.hostEl.querySelector('[data-fd-ws-act="batch-retry"]'), null, '成功后重试入口应消失');
  assert.equal(h.view.getState().selected.length, 0, '成功后清理已处理项的选择');
});

test('编辑抽屉：保存失败保留草稿，继续编辑后重试不重复创建', async () => {
  let mode = 'fail';
  const snapshots = [];
  const h = makeViewHarness({
    control: {
      commit: ({ gs: current }) => {
        if (mode === 'fail') return { ok: false, error: '磁盘已满' };
        snapshots.push(JSON.parse(JSON.stringify(partsOf(current).local.daily.cards)));
        return { ok: true };
      },
    },
  });
  h.view.openEditor({ kind: 'dailyCard', mode: 'create', context: { moduleId: 'life_friction' } });
  await Promise.resolve();
  assert.ok(q(h.hostEl, '#fd_ws_editor_form'), '编辑抽屉应打开');
  setInput(h.hostEl, '#fd_ws_f_title', '失败草稿');
  setInput(h.hostEl, '#fd_ws_f_text', '第一次保存失败，但这份草稿必须完整保留。');
  clickEl(h.hostEl, '[data-fd-ws-act="editor-save"]');
  await Promise.resolve();

  let ed = h.view.getState().editor;
  assert.equal(ed.saveError, '磁盘已满', '同步保存失败应写入错误状态');
  assert.equal(ed.draft.text, '第一次保存失败，但这份草稿必须完整保留。', '失败后草稿正文不丢');
  assert.ok(h.hostEl.querySelector('#fd_ws_editor_form'), '失败后编辑抽屉保持打开');
  assert.ok(q(h.hostEl, '.fd-ws-save-error').textContent.includes('磁盘已满'), '界面应显示保存失败原因');
  assert.equal(h.view.isEditorDirty(), true, '未落盘的失败草稿应视为脏');
  assert.equal(partsOf(h.gs).local.daily.cards.filter((c) => c.title === '失败草稿').length, 1, '首次失败只保留一份内存草稿');
  assert.equal(h.calls.stateChanged, 0, '失败不得通知宿主已保存成功');

  // 失败后继续编辑：新正文/标题会生成新候选 id，但重试必须更新同一个内存条目。
  setInput(h.hostEl, '#fd_ws_f_title', '修改后的重试草稿');
  setInput(h.hostEl, '#fd_ws_f_text', '第二次仍然失败，但修改后的新草稿不能丢。');
  clickEl(h.hostEl, '[data-fd-ws-act="editor-save-retry"]');
  await Promise.resolve();
  ed = h.view.getState().editor;
  assert.equal(ed.saveError, '磁盘已满', '重试再次失败仍保留错误');
  assert.equal(ed.draft.text, '第二次仍然失败，但修改后的新草稿不能丢。', '再次失败后新草稿仍在');
  assert.equal(partsOf(h.gs).local.daily.cards.filter((c) => c.title === '修改后的重试草稿').length, 1, '修改后重试仍只有一条');
  assert.equal(partsOf(h.gs).local.daily.cards.filter((c) => c.title === '失败草稿').length, 0, '同一 id 的旧草稿被替换而非追加');
  assert.equal(h.calls.commit, 2, '每次点击保存才发起一次提交');

  mode = 'ok';
  clickEl(h.hostEl, '[data-fd-ws-act="editor-save-retry"]');
  await tick();
  assert.equal(h.calls.commit, 3, '成功后不再额外提交');
  assert.equal(snapshots.length, 1, '成功落盘一次');
  assert.equal(snapshots[0].length, 1, '落盘快照只有一份重试草稿');
  assert.equal(snapshots[0][0].title, '修改后的重试草稿');
  assert.equal(snapshots[0][0].text, '第二次仍然失败，但修改后的新草稿不能丢。');
  assert.equal(partsOf(h.gs).local.daily.cards.filter((c) => c.title === '修改后的重试草稿').length, 1, '最终自建词库只有一份');
  assert.equal(h.hostEl.querySelector('#fd_ws_editor_form'), null, '新建成功后抽屉关闭');
});

test('编辑抽屉：异步保存中阻止重复提交与关闭，失败后可重试，成功后关闭', async () => {
  const resolvers = [];
  const h = makeViewHarness({
    control: {
      commit: () => new Promise((resolve) => resolvers.push(resolve)),
    },
  });
  h.view.openEditor({ kind: 'dailyCard', mode: 'create', context: { moduleId: 'life_friction' } });
  await Promise.resolve();
  setInput(h.hostEl, '#fd_ws_f_title', '异步草稿');
  setInput(h.hostEl, '#fd_ws_f_text', '异步保存期间既不能重复提交，也不能被关闭丢草稿。');
  clickEl(h.hostEl, '[data-fd-ws-act="editor-save"]');
  await Promise.resolve();

  let ed = h.view.getState().editor;
  assert.equal(ed.saving, true, '等待 Promise 时应为保存中');
  assert.equal(h.calls.commit, 1, '首次保存只提交一次');
  assert.match(h.hostEl.querySelector('#fd_ws_editor_save')?.textContent || '', /保存中/);
  // 保存中再次触发保存/关闭，不得产生第二个提交或把待保存抽屉关掉。
  clickEl(h.hostEl, '[data-fd-ws-act="editor-save"]');
  clickEl(h.hostEl, '[data-fd-ws-act="editor-cancel"]');
  await Promise.resolve();
  assert.equal(h.calls.commit, 1, '保存中重复点击不重复提交');
  assert.equal(h.view.getState().editor, ed, '保存中关闭请求不生效');
  assert.equal(ed.pendingClose, undefined, '保存中关闭不应挂起待关状态');

  resolvers[0]({ ok: false, error: '网络中断' });
  await tick();
  ed = h.view.getState().editor;
  assert.ok(ed, '异步失败后抽屉留在现场');
  assert.equal(ed.saving, false);
  assert.equal(ed.saveError, '网络中断');
  assert.equal(ed.draft.text, '异步保存期间既不能重复提交，也不能被关闭丢草稿。', '异步失败后草稿不丢');

  clickEl(h.hostEl, '[data-fd-ws-act="editor-save-retry"]');
  await Promise.resolve();
  assert.equal(resolvers.length, 2, '重试发起第二次提交');
  assert.equal(h.view.getState().editor.saving, true);
  resolvers[1]({ ok: true });
  await tick();
  assert.equal(h.hostEl.querySelector('#fd_ws_editor_form'), null, '异步成功后按流程关闭新建抽屉');
  assert.equal(partsOf(h.gs).local.daily.cards.filter((c) => c.title === '异步草稿').length, 1);
  assert.equal(h.calls.stateChanged, 1, '只有成功提交通知一次宿主');
});

test('编辑抽屉：未保存关闭就地确认，Escape 先收确认条，放弃不写入', async () => {
  const h = makeViewHarness();
  h.view.openEditor({ kind: 'dailyCard', mode: 'create', context: { moduleId: 'life_friction' } });
  await Promise.resolve();
  setInput(h.hostEl, '#fd_ws_f_text', '尚未保存的草稿，不应在 Escape 或放弃时丢失/写入。');
  assert.equal(h.view.isEditorDirty(), true);
  clickEl(h.hostEl, '[data-fd-ws-act="editor-cancel"]');
  let ed = h.view.getState().editor;
  assert.ok(ed, '有未保存修改时点关闭应先确认');
  assert.equal(ed.pendingClose, true);
  assert.ok(q(h.hostEl, '[data-fd-ws-act="editor-save-continue"]'), '应显示保存并继续按钮');
  assert.ok(q(h.hostEl, '[data-fd-ws-act="editor-discard"]'), '应显示放弃修改按钮');
  assert.equal(h.view.getState().editor.draft.text, '尚未保存的草稿，不应在 Escape 或放弃时丢失/写入。');

  dispatchKeydown(h.dom.document, 'Escape');
  await tick();
  ed = h.view.getState().editor;
  assert.ok(ed, '第一次 Escape 只撤回确认条，不应关闭编辑抽屉');
  assert.equal(ed.pendingClose, false, 'Escape 应撤销待确认状态');
  assert.equal(ed.draft.text, '尚未保存的草稿，不应在 Escape 或放弃时丢失/写入。', 'Escape 后草稿仍在');

  dispatchKeydown(h.dom.document, 'Escape');
  await tick();
  assert.equal(h.view.getState().editor.pendingClose, true, '再次 Escape 重新进入未保存确认');
  clickEl(h.hostEl, '[data-fd-ws-act="editor-discard"]');
  assert.equal(h.view.getState().editor, null, '确认放弃后抽屉关闭');
  assert.equal(h.calls.commit, 0, '放弃不得触发提交');
  assert.equal(partsOf(h.gs).local.daily.cards.length, 0, '放弃不得写入自建词库');
});

test('Escape LIFO：上层弹层优先关闭，之后才轮到工坊编辑抽屉', async () => {
  const h = makeViewHarness();
  h.view.openEditor({ kind: 'dailyCard', mode: 'create', context: { moduleId: 'life_friction' } });
  await tick();
  setInput(h.hostEl, '#fd_ws_f_text', 'Escape 层级测试草稿。');
  let topClosed = 0;
  let releaseTop = null;
  releaseTop = registerEscapeLayer('test-topmost-layer', () => {
    topClosed += 1;
    releaseTop?.();
  });
  dispatchKeydown(h.dom.document, 'Escape');
  await tick();
  assert.equal(topClosed, 1, '顶层弹层应先收到 Escape');
  assert.ok(h.view.getState().editor, '顶层关闭时不得连带关闭工坊编辑抽屉');
  assert.notEqual(h.view.getState().editor.pendingClose, true, '底层编辑器不应被提前置为待确认');

  dispatchKeydown(h.dom.document, 'Escape');
  await tick();
  assert.equal(h.view.getState().editor?.pendingClose, true, '顶层出栈后，下一次 Escape 才进入编辑器未保存确认');
});

test('槽位词表：solo 安全标记来自真实词条，禁用/幽灵词表不出现在编辑器推荐芯片', async () => {
  const h = makeViewHarness();
  const suffix = String(Date.now());
  const safeName = `独处安全芯片词表${suffix}`;
  const unsafeName = `多人同行芯片词表${suffix}`;
  const disabledName = `已屏蔽安全芯片词表${suffix}`;
  for (const [name, words] of [
    [safeName, ['雨声', '伞骨', '路灯', '潮汐']],
    [unsafeName, ['同伴低语', '众人目光', '多人同行', '路人经过']],
    [disabledName, ['窗影', '茶香', '钟摆', '纸页']],
  ]) {
    assert.equal(applyWorkshopAction(h.gs, { type: 'saveSlotTable', name, words, source: 'new' }).ok, true);
  }
  let tables = collectAllSlotTables(fullLex(h.gs), h.gs);
  assert.equal(tables.find((t) => t.name === safeName)?.soloSafe, true, '全为单人词条的词表应派生 soloSafe=true');
  assert.equal(tables.find((t) => t.name === unsafeName)?.soloSafe, false, '含同伴/众人的词表不得标记 soloSafe');
  assert.equal(applyWorkshopAction(h.gs, { type: 'disable', kind: 'slotTable', item: { name: disabledName } }).ok, true);
  tables = collectAllSlotTables(fullLex(h.gs), h.gs);
  assert.equal(tables.find((t) => t.name === disabledName)?._disabled, true);
  const bank = h.gs.workshop;
  const beforeWorkshop = JSON.stringify(bank);
  h.view.openEditor({ kind: 'slot', mode: 'create' });
  await tick();
  const chips = qa(h.hostEl, '.fd-ws-chip-btn');
  const safeChip = chips.find((el) => el.getAttribute('data-fd-ws-fv') === safeName);
  assert.ok(safeChip, '启用的独处安全词表应出现在推荐芯片');
  assert.ok(safeChip.textContent.includes('👤'), '独处安全词表应显示 👤');
  const unsafeChip = chips.find((el) => el.getAttribute('data-fd-ws-fv') === unsafeName);
  assert.ok(unsafeChip, '启用但非独处安全的词表仍可作为普通芯片');
  assert.equal(unsafeChip.textContent.includes('👤'), false, '非独处安全词表不得冒用 👤');
  assert.equal(chips.find((el) => el.getAttribute('data-fd-ws-fv') === disabledName), undefined, '已屏蔽词表不得作为推荐芯片出现');
  h.view.closeEditor();
  assert.equal(JSON.stringify(h.gs.workshop), beforeWorkshop, '仅关闭编辑器不应改写已提交的词表状态');
});

test('Escape LIFO：编辑器内展开菜单优先于未保存确认，关闭后仍能继续拦截 Escape', async () => {
  const h = makeViewHarness();
  h.view.openEditor({ kind: 'dailyCard', mode: 'create', context: { moduleId: 'life_friction' } });
  await tick();
  setInput(h.hostEl, '#fd_ws_f_text', '有未保存内容时，Escape 应先收局部菜单。');
  const details = q(h.hostEl, 'details.fw-ws-drawer-more');
  details.open = true;
  details.setAttribute('open', '');
  dispatchKeydown(h.dom.document, 'Escape');
  await tick();
  assert.equal(details.open, false, '首次 Escape 应先关闭编辑器局部菜单');
  assert.ok(h.view.getState().editor, '局部菜单关闭时编辑器保持打开');
  assert.notEqual(h.view.getState().editor.pendingClose, true, '收局部菜单不应提前弹出未保存确认');
  details.removeAttribute('open');
  dispatchKeydown(h.dom.document, 'Escape');
  await tick();
  assert.equal(h.view.getState().editor?.pendingClose, true, '局部菜单关闭后，下一次 Escape 仍进入未保存确认');

  h.view.getState().editor.pendingDeleteConfirm = true;
  dispatchKeydown(h.dom.document, 'Escape');
  await tick();
  assert.equal(h.view.getState().editor.pendingDeleteConfirm, false, '删除确认优先于未保存确认被撤销');
  assert.equal(h.view.getState().editor.pendingClose, true, '撤销删除确认不应顺带撤销未保存确认');
});

test('编辑保存失败后放弃：确认关闭时回滚尚未落盘的 workshop 内存修改', async () => {
  const h = makeViewHarness({
    control: { commit: () => ({ ok: false, error: '磁盘已满' }) },
  });
  const before = JSON.stringify(partsOf(h.gs));
  h.view.openEditor({ kind: 'dailyCard', mode: 'create', context: { moduleId: 'life_friction' } });
  await tick();
  setInput(h.hostEl, '#fd_ws_f_title', '失败后放弃的回滚草稿');
  setInput(h.hostEl, '#fd_ws_f_text', '保存失败会先进入当前会话，放弃时必须撤回，不能留在内存里。');
  clickEl(h.hostEl, '[data-fd-ws-act="editor-save"]');
  await Promise.resolve();
  assert.equal(h.view.getState().editor?.saveError, '磁盘已满');
  assert.notEqual(JSON.stringify(partsOf(h.gs)), before, '失败前内存已应用该草稿');
  clickEl(h.hostEl, '[data-fd-ws-act="editor-cancel"]');
  assert.equal(h.view.getState().editor?.pendingClose, true);
  clickEl(h.hostEl, '[data-fd-ws-act="editor-discard"]');
  assert.equal(h.view.getState().editor, null);
  assert.equal(JSON.stringify(partsOf(h.gs)), before, '放弃保存后必须还原到打开抽屉前的内存快照');
  assert.equal(h.calls.stateChanged, 0, '失败保存不得通知宿主成功');
});

test('词表编辑保存失败后放弃：内存词表回滚且不残留草稿变更', async () => {
  const h = makeViewHarness({
    control: { commit: () => ({ ok: false, error: '写入失败' }) },
  });
  const before = JSON.stringify(partsOf(h.gs));
  h.view.openEditor({
    kind: 'slotTable', mode: 'create',
    draft: { tableName: '回滚验证词表', tableWords: '雨声\n伞骨\n路灯\n潮汐', tableSource: 'new' },
  });
  await tick();
  clickEl(h.hostEl, '[data-fd-ws-act="editor-save"]');
  await Promise.resolve();
  assert.equal(h.view.getState().editor?.saveError, '写入失败');
  assert.notEqual(JSON.stringify(partsOf(h.gs)), before, '失败前内存已新增词表');
  clickEl(h.hostEl, '[data-fd-ws-act="editor-cancel"]');
  assert.equal(h.view.getState().editor?.pendingClose, true);
  clickEl(h.hostEl, '[data-fd-ws-act="editor-discard"]');
  assert.equal(h.view.getState().editor, null);
  assert.equal(JSON.stringify(partsOf(h.gs)), before, '词表保存失败后放弃应回滚内存词表');
});

test('词表编辑器：未保存关闭确认后保存并关闭，数据落盘且抽屉真正退出', async () => {
  const h = makeViewHarness();
  const name = `关闭后保存词表${Date.now()}`;
  h.view.openEditor({
    kind: 'slotTable', mode: 'create',
    draft: { tableName: name, tableWords: '雨声\n伞骨\n路灯\n潮汐', tableSource: 'new' },
  });
  await tick();
  setInput(h.hostEl, '#fd_ws_f_tableWords', '雨声\n伞骨\n路灯\n潮汐\n晚风');
  clickEl(h.hostEl, '[data-fd-ws-act="editor-cancel"]');
  assert.equal(h.view.getState().editor?.pendingClose, true);
  clickEl(h.hostEl, '[data-fd-ws-act="editor-save-continue"]');
  await tick();
  assert.equal(h.view.getState().editor, null, '确认保存并关闭后编辑器应退出');
  const table = collectAllSlotTables(fullLex(h.gs), h.gs).find((t) => t.name === name);
  assert.ok(table, '关闭确认不应吞掉词表保存');
  assert.equal(table.soloSafe, true);
  assert.deepEqual(table.words, ['雨声', '伞骨', '路灯', '潮汐', '晚风'], '应保存确认前的最后草稿');
  assert.equal(h.calls.commit, 1, '词表保存应只提交一次');
  assert.equal(h.calls.stateChanged, 1, '成功提交应通知宿主状态变更');
});
