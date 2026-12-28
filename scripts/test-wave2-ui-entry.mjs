import test from 'node:test';
import assert from 'node:assert/strict';

import { getGlobalSettings, getChatState } from '../src/storage.js';
import { loadBaseData, getMergedRuntimeData } from '../src/dataLoader.js';
import { createLifecycleController } from '../src/lifecycle.js';
import { createMicroPanel } from '../src/ui/microPanel.js';
import { createStatusBadge } from '../src/ui/statusBadge.js';

const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

// ===================== 极简可查询假 DOM（节点树 + 冒泡 + 选择器） =====================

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
    // 与浏览器一致：重绘会摘掉旧子节点（parentNode 置空），避免假 DOM 里残留已脱链引用。
    for (const child of this.children) child.parentNode = null;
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
  // 与既有测试假 DOM 一致：仅支持空格分隔的后代链，不支持逗号选择器。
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

function installFakeDom({ innerWidth = 1200, innerHeight = 800 } = {}) {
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
    innerWidth,
    innerHeight,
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

// ===================== P3-1 空聊天入口防重与自愈 =====================

function setupEmptyDom() {
  const dom = installFakeDom();
  const template = new FakeElement('div');
  template.id = 'message_template';
  template.innerHTML = '<div class="mes" mesid=""><div class="mes_block"><div class="ch_name"><div class="mes_buttons"></div></div></div></div>';
  dom.body.appendChild(template);
  const chatEl = new FakeElement('div');
  chatEl.id = 'chat';
  dom.body.appendChild(chatEl);
  const anchor = new FakeElement('div');
  anchor.id = 'nonQRFormItems';
  dom.body.appendChild(anchor);
  return { dom, chatEl, anchor };
}

function makeBadge() {
  const calls = [];
  const badge = createStatusBadge({
    onTogglePanel: (anchor) => calls.push(anchor),
    onSetDisplayMode: () => {},
  });
  return { badge, calls };
}

function makeThirdPartyButton(text = '🎨 上手') {
  const btn = new FakeElement('button');
  btn.type = 'button';
  btn.className = 'third-party-paint';
  btn.setAttribute('data-third-party', '1');
  btn.textContent = text;
  return btn;
}

test('P3-1 空聊天入口：稳定 ID、重复 ensureMounted 不叠节点、不重复绑定、第三方保留', () => {
  const env = setupEmptyDom();
  const { badge, calls } = makeBadge();
  try {
    const thirdParty = makeThirdPartyButton();
    env.anchor.appendChild(thirdParty);

    badge.ensureMounted();
    badge.ensureMounted();
    badge.ensureMounted();

    const entries = env.anchor.querySelectorAll('.fd-empty-entry');
    assert.equal(entries.length, 1, '重复 ensureMounted 后只能有 1 个本插件空入口');
    const entry = entries[0];
    assert.equal(entry.id, 'fd-empty-entry', '稳定 ID 必须为 fd-empty-entry');
    assert.equal(entry.getAttribute('data-fd-empty-entry'), '1');
    assert.equal(entry.textContent, '🎨 上手');
    assert.equal(entry.parentNode, env.anchor);
    assert.equal(env.anchor.children[0], entry, '入口应 prepend 到 #nonQRFormItems 顶部');
    assert.equal(env.anchor.querySelectorAll('#fd-empty-entry').length, 1);
    assert.ok(env.anchor.children.includes(thirdParty), '第三方 🎨 按钮必须保留');
    assert.equal(thirdParty.textContent, '🎨 上手');
    assert.equal(badge.getAnchorElement(), entry);

    click(entry);
    assert.equal(calls.length, 1, '点击一次只应触发一次回调（不重复绑定）');
    assert.equal(calls[0], entry, '回调锚点应为唯一入口节点');
    assert.equal(env.anchor.querySelectorAll('.fd-empty-entry').length, 1);
  } finally {
    badge.destroy();
    env.dom.restore();
  }
});

test('P3-1 容器重绘/引用失效自愈：只清理插件标记节点，重建唯一入口并重新绑定一次', () => {
  const env = setupEmptyDom();
  const { badge, calls } = makeBadge();
  try {
    badge.ensureMounted();
    const first = env.anchor.querySelector('#fd-empty-entry');
    assert.ok(first);

    // 模拟 #nonQRFormItems 被重绘：旧入口脱链，第三方 🎨 按钮仍在。
    const thirdParty = makeThirdPartyButton();
    env.anchor.innerHTML = '';
    env.anchor.appendChild(thirdParty);
    // 模拟热重载/旧版本遗留：容器里预置两个带本插件标记但没有事件的重复节点。
    const legacy1 = new FakeElement('button');
    legacy1.className = 'fd-empty-entry';
    legacy1.textContent = '🎨 上手';
    const legacy2 = new FakeElement('button');
    legacy2.id = 'fd-empty-entry';
    legacy2.className = 'fd-empty-entry fd-empty-entry-dup';
    legacy2.setAttribute('data-fd-empty-entry', '1');
    legacy2.textContent = '🎨 上手';
    env.anchor.appendChild(legacy1);
    env.anchor.appendChild(legacy2);

    badge.ensureMounted();

    const entries = env.anchor.querySelectorAll('.fd-empty-entry');
    assert.equal(entries.length, 1, '重绘后应自愈为唯一入口');
    const healed = entries[0];
    assert.equal(healed.id, 'fd-empty-entry');
    assert.notEqual(healed, first, '失效引用不得复用');
    assert.notEqual(healed, legacy1, '无事件的遗留重复节点应被清理');
    assert.notEqual(healed, legacy2, '带重复 id 的旧节点应被清理');
    assert.equal(first.isConnected, false);
    assert.ok(env.anchor.children.includes(thirdParty), '重绘后第三方 🎨 按钮仍保留');
    assert.equal(env.anchor.querySelectorAll('.third-party-paint').length, 1);
    assert.equal(env.dom.body.querySelectorAll('.fd-empty-entry').length, 1, '整页只能残留 1 个本插件空入口');

    dispatchClick(healed);
    assert.equal(calls.length, 1, '自愈后的节点应绑定点击');
    assert.equal(calls[0], healed);
    dispatchClick(healed);
    assert.equal(calls.length, 2, '每次点击只增加一次调用（监听未重复叠加）');

    // 再次 ensureMounted 复用同一节点，不重建不重绑。
    badge.ensureMounted();
    assert.equal(env.anchor.querySelectorAll('.fd-empty-entry').length, 1);
    assert.equal(env.anchor.querySelector('.fd-empty-entry'), healed);
    dispatchClick(healed);
    assert.equal(calls.length, 3);
  } finally {
    badge.destroy();
    env.dom.restore();
  }
});

test('P3-1 #nonQRFormItems 容器被替换时自愈挂回新容器，旧容器节点不残留', () => {
  const env = setupEmptyDom();
  const { badge, calls } = makeBadge();
  try {
    badge.ensureMounted();
    const oldAnchor = env.anchor;
    const oldEntry = oldAnchor.querySelector('#fd-empty-entry');

    const newAnchor = new FakeElement('div');
    newAnchor.id = 'nonQRFormItems';
    env.dom.body.insertBefore(newAnchor, oldAnchor);
    const thirdParty = makeThirdPartyButton('🎨 其他插件');
    newAnchor.appendChild(thirdParty);
    oldAnchor.remove();

    badge.ensureMounted();

    assert.equal(oldAnchor.children.length, 0, '旧容器应随移除丢弃');
    assert.equal(env.dom.body.querySelectorAll('#nonQRFormItems').length, 1);
    const entries = newAnchor.querySelectorAll('.fd-empty-entry');
    assert.equal(entries.length, 1);
    const healed = entries[0];
    assert.equal(healed.id, 'fd-empty-entry');
    assert.notEqual(healed, oldEntry);
    assert.equal(newAnchor.children[0], healed);
    assert.ok(newAnchor.children.includes(thirdParty), '新容器里的第三方 🎨 按钮必须保留');
    assert.equal(env.dom.body.querySelectorAll('.fd-empty-entry').length, 1);

    dispatchClick(healed);
    assert.equal(calls.length, 1);
    assert.equal(calls[0], healed);
  } finally {
    badge.destroy();
    env.dom.restore();
  }
});

test('P3-1 形态/消息变化：悬浮形态不显示空入口，楼层出现后移除，回到空存档自愈挂回', () => {
  const env = setupEmptyDom();
  const { badge, calls } = makeBadge();
  try {
    const floorArgs = { globalSettings: { uiDisplayMode: 'floor', showInputTopbar: true }, chatState: {} };
    badge.update(floorArgs);
    assert.equal(env.anchor.querySelectorAll('.fd-empty-entry').length, 1);
    const firstEntry = env.anchor.querySelector('.fd-empty-entry');

    // 悬浮窗 / 仅小魔棒形态不保留空入口。
    badge.update({ globalSettings: { uiDisplayMode: 'floating', showInputTopbar: true }, chatState: {} });
    assert.equal(env.anchor.querySelectorAll('.fd-empty-entry').length, 0);
    assert.equal(badge.getAnchorElement(), null);

    // 回到楼层形态：重新挂回并重建事件。
    badge.update(floorArgs);
    assert.equal(env.anchor.querySelectorAll('.fd-empty-entry').length, 1);
    const secondEntry = env.anchor.querySelector('.fd-empty-entry');
    assert.ok(secondEntry);
    assert.notEqual(secondEntry, firstEntry);

    // 出现一条真实消息：空入口移除。
    const userMes = new FakeElement('div');
    userMes.className = 'mes';
    userMes.setAttribute('mesid', '0');
    userMes.setAttribute('is_user', 'true');
    env.chatEl.appendChild(userMes);
    badge.update(floorArgs);
    assert.equal(env.anchor.querySelectorAll('.fd-empty-entry').length, 0);

    // 回到空存档：自愈挂回唯一入口，点击只触发一次。
    userMes.remove();
    badge.update(floorArgs);
    const entries = env.anchor.querySelectorAll('.fd-empty-entry');
    assert.equal(entries.length, 1);
    dispatchClick(entries[0]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0], entries[0]);
  } finally {
    badge.destroy();
    env.dom.restore();
  }
});

// ===================== P2-16 手机首开微面板引导 =====================

function createMockHost({ chat = [], chatId = 'chat-empty' } = {}) {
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

async function bootPanelHarness({ innerWidth = 1200, innerHeight = 800 } = {}) {
  const dom = installFakeDom({ innerWidth, innerHeight });
  const template = new FakeElement('div');
  template.id = 'message_template';
  template.innerHTML = '<div class="mes" mesid=""><div class="mes_block"><div class="ch_name"><div class="mes_buttons"></div></div></div></div>';
  dom.body.appendChild(template);
  const chatEl = new FakeElement('div');
  chatEl.id = 'chat';
  dom.body.appendChild(chatEl);

  const host = createMockHost({ chat: [] });
  const gs = getGlobalSettings(host);
  gs.firstHintDismissed = false;
  gs.uiDisplayMode = 'floor';
  gs.showInputTopbar = true;
  gs.mobileFloatTipDismissed = false;
  const base = await loadBaseData();
  const runtimeData = getMergedRuntimeData(base, gs);
  const lifecycle = createLifecycleController({
    host,
    getRuntimeData: async () => runtimeData,
    onStateUpdated: () => {},
  });

  let microPanel = null;
  const refresh = () => microPanel?.render();
  microPanel = createMicroPanel({
    host,
    lifecycle,
    getProbe: () => ({ turnCount: 0 }),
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

  return {
    dom, host, microPanel,
    panel: () => dom.body.querySelector('.fd-l1-panel'),
    cleanup() {
      try { microPanel.close(); } catch { /* noop */ }
      dom.restore();
    },
  };
}

test('P2-16 手机 375px 首开：头部无悬浮提示/桌面引导，主体顶部仅 1 条精简可收起可关闭引导', async () => {
  const ui = await bootPanelHarness({ innerWidth: 375, innerHeight: 667 });
  try {
    ui.microPanel.open(null, 'arc');
    await tick(0);
    const panel = ui.panel();
    assert.ok(panel, '微面板应已挂载');
    const top = panel.querySelector('.fd-l1-top');
    const body = panel.querySelector('.fd-l1-body');
    assert.ok(top && body);

    // 头部彻底移除悬浮窗提示与桌面完整版 3 步卡。
    assert.equal(top.querySelector('#fd_mobile_float_tip'), null, '手机 <=768px 不展示悬浮窗提示');
    assert.equal(top.querySelector('.fd-mobile-float-tip'), null);
    assert.equal(top.querySelector('#fd_onboard_ok'), null, '头部不得再塞入新手引导');
    assert.equal(top.querySelector('.fd-onboard-card'), null);

    // 主体顶部：唯一精简引导卡。
    const cards = panel.querySelectorAll('.fd-mobile-onboard');
    assert.equal(cards.length, 1, '手机首开仅保留 1 条精简引导卡');
    const card = cards[0];
    assert.equal(body.children[0], card, '引导卡必须位于可滚动主体 .fd-l1-body 顶部（首个子节点）');
    assert.ok(card.classList.contains('fd-notice'));
    assert.ok(card.classList.contains('fd-notice-muted'));
    assert.ok(card.classList.contains('fd-onboard-card'));
    assert.ok(card.classList.contains('fd-mobile-onboard'));
    assert.equal(card.getAttribute('data-fd-onboard-variant'), 'mobile');

    assert.equal(panel.querySelectorAll('.fd-onboard-card').length, 1, '整块面板只能有 1 条引导卡');
    assert.equal(panel.querySelectorAll('#fd_onboard_ok').length, 1, '关闭按钮 id 唯一，桌面/手机不并存');
    const okBtn = card.querySelector('#fd_onboard_ok');
    assert.ok(okBtn, '精简卡保留 #fd_onboard_ok 关闭按钮');

    // 3 步详情在原生 <details> 中默认收起，首屏只占标题行 + 摘要行。
    const details = card.querySelector('details.fd-mobile-onboard-detail');
    assert.ok(details, '引导详情使用 <details> 可展开收起');
    assert.equal(details.getAttribute('open'), null, '详情默认收起');
    const summary = details.querySelector('summary.fd-mobile-onboard-summary');
    assert.ok(summary, '摘要行 class 为 fd-mobile-onboard-summary');
    assert.ok(summary.textContent.trim().length > 0);
    assert.equal(details.querySelectorAll('li').length, 3, '展开后仍保留 3 步上手内容');
    assert.ok(card.querySelector('.fd-mobile-onboard-head'));

    // 768px 边界：仍走手机精简分支；769px 切回桌面完整提示。
    globalThis.window.innerWidth = 768;
    ui.microPanel.render();
    let next = ui.panel();
    assert.ok(next.querySelector('.fd-l1-body .fd-mobile-onboard'), '768px 仍为手机精简引导');
    assert.equal(next.querySelector('.fd-l1-top #fd_onboard_ok'), null);

    globalThis.window.innerWidth = 769;
    ui.microPanel.render();
    next = ui.panel();
    assert.ok(next.querySelector('.fd-l1-top .fd-onboard-card #fd_onboard_ok'), '769px 恢复桌面头部完整引导卡');
    assert.equal(next.querySelector('.fd-mobile-onboard'), null, '桌面不渲染手机精简卡');

    // 再切回 768px，验证点击关闭写入 firstHintDismissed 且渲染后引导消失。
    globalThis.window.innerWidth = 768;
    ui.microPanel.render();
    next = ui.panel();
    assert.ok(next.querySelector('.fd-l1-body .fd-mobile-onboard'));
    click(next, '#fd_onboard_ok');
    await tick(0);
    assert.equal(getGlobalSettings(ui.host).firstHintDismissed, true, '关闭精简引导必须写入 firstHintDismissed');
    const after = ui.panel();
    assert.equal(after.querySelector('.fd-mobile-onboard'), null, '关闭后引导应从主体移除');
    assert.equal(after.querySelector('#fd_onboard_ok'), null);
    assert.equal(after.querySelector('#fd_mobile_float_tip'), null, '手机仍不展示悬浮窗提示');
    assert.equal(after.querySelectorAll('.fd-onboard-card').length, 0);
    // 主体其他 Tab 内容仍在，DOM 未因拼接破坏。
    assert.ok(after.querySelector('.fd-l1-body').children.length >= 1);
  } finally {
    ui.cleanup();
  }
});

test('P2-16 手机已关闭引导后不再出现；桌面 1200px 保留原头部 3 步卡且无手机卡', async () => {
  const ui = await bootPanelHarness({ innerWidth: 1200, innerHeight: 800 });
  try {
    ui.microPanel.open(null, 'arc');
    await tick(0);
    let panel = ui.panel();
    let top = panel.querySelector('.fd-l1-top');
    let body = panel.querySelector('.fd-l1-body');

    assert.ok(top.querySelector('#fd_onboard_ok'), '桌面首开仍显示原悬浮窗提示/3 步卡中的关闭按钮');
    assert.ok(top.querySelector('.fd-notice.fd-notice-muted.fd-onboard-card'), '桌面完整引导卡仍在固定头部');
    assert.equal(top.querySelectorAll('.fd-onboard-card').length, 1);
    assert.equal(panel.querySelectorAll('#fd_onboard_ok').length, 1);
    assert.equal(panel.querySelectorAll('.fd-mobile-onboard').length, 0, '桌面不出现手机精简卡');
    assert.equal(body.querySelector('.fd-mobile-onboard'), null);
    assert.equal(panel.querySelector('#fd_mobile_float_tip'), null, '桌面 >768px 原本就不显示手机悬浮窗提示');
    assert.equal(top.querySelector('.fd-onboard-steps').querySelectorAll('li').length, 3, '桌面完整 3 步不变');
    assert.ok(top.querySelector('.fd-onboard-foot'), '桌面底部说明保留');

    // 新 Escape 栈：打开后按 Escape 应关闭微面板。
    dispatchKeydown(ui.dom.document, 'Escape');
    assert.equal(ui.microPanel.isOpen(), false, 'Escape 应通过全局弹层栈关闭微面板');
    assert.equal(ui.panel().style.display, 'none');

    // 重新打开后点击桌面 #fd_onboard_ok 仍写入 firstHintDismissed。
    ui.microPanel.open(null, 'arc');
    await tick(0);
    panel = ui.panel();
    assert.ok(panel.querySelector('.fd-l1-top #fd_onboard_ok'));
    click(panel, '#fd_onboard_ok');
    await tick(0);
    assert.equal(getGlobalSettings(ui.host).firstHintDismissed, true);
    panel = ui.panel();
    assert.equal(panel.querySelector('.fd-onboard-card'), null);
    assert.equal(panel.querySelector('#fd_onboard_ok'), null);
    assert.equal(panel.querySelector('.fd-l1-top .fd-onboard-card'), null);
  } finally {
    ui.cleanup();
  }
});

test('P2-16 手机首开已标记 firstHintDismissed=true 时不显示任何引导或悬浮提示', async () => {
  const ui = await bootPanelHarness({ innerWidth: 375, innerHeight: 667 });
  try {
    getGlobalSettings(ui.host).firstHintDismissed = true;
    ui.microPanel.open(null, 'arc');
    await tick(0);
    const panel = ui.panel();
    assert.equal(panel.querySelector('.fd-mobile-onboard'), null);
    assert.equal(panel.querySelector('.fd-onboard-card'), null);
    assert.equal(panel.querySelector('#fd_onboard_ok'), null);
    assert.equal(panel.querySelector('#fd_mobile_float_tip'), null);
    assert.equal(panel.querySelector('.fd-l1-top').querySelector('.fd-notice'), null, '头部不再出现通知卡');
  } finally {
    ui.cleanup();
  }
});
