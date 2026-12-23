/**
 * v1.4.3 — 按设备独立字号缩放 / 桌面窗口几何钳制与运行时交互确定性单测。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  FONT_SCALE_STORAGE_KEY,
  FONT_SCALE_MIN,
  FONT_SCALE_MAX,
  FONT_SCALE_STEP,
  FONT_SCALE_PRESETS,
  FONT_SCALE_ROOT_SELECTOR,
  FONT_SCALE_COMPACT_LOCK_SELECTOR,
  isFontScalableRoot,
  normalizeFontScale,
  getDeviceProfileKey,
  loadFontScale,
  saveFontScale,
  applyFontScaleToRoots,
  formatFontScalePercent,
  getAppliedFontScale,
  fontScaleQuickHtml,
  fontScaleSettingsCardHtml,
  syncFontScaleUi,
  handleFontScaleQuickClick,
  createFontScaleController,
} from '../src/ui/uiScaleManager.js';
import {
  WINDOW_GEOMETRY_STORAGE_KEY,
  WINDOW_LAYER_BASE,
  clampWindowGeometry,
  computeCenteredGeometry,
  computeMaximizedGeometry,
  resolveContainerCompactState,
  loadWindowGeometry,
  saveWindowGeometry,
  clearWindowGeometry,
  attachDesktopWindow,
} from '../src/ui/windowManager.js';

class MemoryStorage {
  constructor(entries = {}) {
    this.map = new Map(Object.entries(entries));
  }
  getItem(key) {
    return this.map.has(key) ? this.map.get(key) : null;
  }
  setItem(key, value) {
    this.map.set(key, String(value));
  }
  removeItem(key) {
    this.map.delete(key);
  }
}

function makeStyle(initial = {}) {
  const values = { ...initial };
  return new Proxy(values, {
    get(target, key) {
      if (key === 'setProperty') return (name, value) => { target[name] = String(value); };
      if (key === 'getPropertyValue') return (name) => target[name] || '';
      if (key === 'removeProperty') return (name) => { delete target[name]; };
      return target[key];
    },
    set(target, key, value) {
      target[key] = value;
      return true;
    },
  });
}

class FakeEl {
  constructor(tag, doc = null) {
    this.tagName = String(tag || 'div').toUpperCase();
    this.ownerDocument = doc;
    this.parentNode = null;
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.style = makeStyle();
    this.classList = {
      _set: new Set(),
      add: (...names) => { for (const n of names) this.classList._set.add(n); },
      remove: (...names) => { for (const n of names) this.classList._set.delete(n); },
      toggle: (name, force) => {
        const next = force === undefined ? !this.classList._set.has(name) : Boolean(force);
        if (next) this.classList._set.add(name); else this.classList._set.delete(name);
        return next;
      },
      contains: (name) => this.classList._set.has(name),
    };
    this._className = '';
  }
  get className() { return this._className; }
  set className(value) {
    this._className = String(value || '');
    this.classList._set = new Set(this._className.split(/\s+/).filter(Boolean));
  }
  get firstElementChild() { return this.children[0] || null; }
  get lastElementChild() { return this.children[this.children.length - 1] || null; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  removeAttribute(name) { this.attributes.delete(name); }
  appendChild(child) {
    if (child.parentNode) child.parentNode.children = child.parentNode.children.filter((c) => c !== child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  insertBefore(child, ref) {
    if (child.parentNode) child.parentNode.children = child.parentNode.children.filter((c) => c !== child);
    child.parentNode = this;
    const idx = this.children.indexOf(ref);
    if (idx < 0) this.children.push(child); else this.children.splice(idx, 0, child);
    return child;
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
    this.parentNode = null;
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const list = this.listeners.get(type) || [];
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(type, init = {}) {
    const event = {
      type,
      target: this,
      currentTarget: this,
      button: 0,
      preventDefault() {},
      stopPropagation() {},
      stopImmediatePropagation() {},
      ...init,
    };
    if (!event.target) event.target = this;
    if (!event.currentTarget) event.currentTarget = this;
    for (const fn of [...(this.listeners.get(type) || [])]) fn(event);
    return event;
  }
  setPointerCapture() {}
  releasePointerCapture() {}
  contains(node) {
    if (node === this) return true;
    return this.children.some((child) => child.contains(node));
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
  querySelectorAll(selector) {
    const wantClass = /^\.([\w-]+)$/.exec(selector)?.[1];
    return this.children.filter((child) => {
      if (wantClass) return child.classList.contains(wantClass);
      return child.tagName.toLowerCase() === selector.toLowerCase();
    });
  }
  closest(selector) {
    const parts = String(selector).split(',').map((p) => p.trim());
    let node = this;
    while (node) {
      for (const part of parts) {
        if (part.startsWith('.') && node.classList?.contains(part.slice(1))) return node;
        if (part === '[data-no-drag]' && node.getAttribute('data-no-drag') !== null) return node;
        if (part === '[contenteditable="true"]' && node.getAttribute('contenteditable') === 'true') return node;
        if (/^(button|input|select|textarea|a|label)$/i.test(part) && node.tagName?.toLowerCase() === part) return node;
      }
      node = node.parentNode;
    }
    return null;
  }
  getBoundingClientRect() {
    return {
      left: Number.parseFloat(this.style.left) || 0,
      top: Number.parseFloat(this.style.top) || 0,
      width: Number.parseFloat(this.style.width) || 0,
      height: Number.parseFloat(this.style.height) || 0,
      right: (Number.parseFloat(this.style.left) || 0) + (Number.parseFloat(this.style.width) || 0),
      bottom: (Number.parseFloat(this.style.top) || 0) + (Number.parseFloat(this.style.height) || 0),
    };
  }
}

function createFakeWindow(width = 1280, height = 800, storage = new MemoryStorage()) {
  const listeners = new Map();
  const observers = [];
  class FakeResizeObserver {
    constructor(callback) { this.callback = callback; this.observed = []; this.disconnected = false; observers.push(this); }
    observe(el) { this.observed.push(el); }
    disconnect() { this.disconnected = true; }
  }
  const win = {
    innerWidth: width,
    innerHeight: height,
    localStorage: storage,
    ResizeObserver: FakeResizeObserver,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type) || [];
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatch(type, init = {}) {
      const event = { type, preventDefault() {}, stopPropagation() {}, ...init };
      for (const fn of [...(listeners.get(type) || [])]) fn(event);
      return event;
    },
    listenerCount(type) { return (listeners.get(type) || []).length; },
    observers,
  };
  const doc = {
    defaultView: win,
    createElement(tag) { return new FakeEl(tag, doc); },
  };
  return { win, doc };
}

function createWindowFixture({ width = 1280, height = 800, storage = new MemoryStorage(), winId = 'test_win', layer = 'float', nonBlocking = true } = {}) {
  const { win, doc } = createFakeWindow(width, height, storage);
  const winEl = new FakeEl('div', doc);
  winEl.className = 'fd-modal';
  const header = new FakeEl('div', doc);
  header.className = 'fd-modal-head';
  const title = new FakeEl('strong', doc);
  title.textContent = '标题';
  const closeBtn = new FakeEl('button', doc);
  closeBtn.className = 'fd-modal-close';
  header.appendChild(title);
  header.appendChild(closeBtn);
  winEl.appendChild(header);
  const backbone = new FakeEl('div', doc);
  backbone.className = 'fd-modal-body';
  winEl.appendChild(backbone);
  return { win, doc, winEl, header, closeBtn, storage, winId, layer, nonBlocking };
}

function attachFixture(fx, extra = {}) {
  return attachDesktopWindow({
    winId: fx.winId,
    winEl: fx.winEl,
    headerEl: fx.header,
    defaultSize: { width: 700, height: 500 },
    minSize: { minWidth: 480, minHeight: 420 },
    compactThreshold: 760,
    resizable: true,
    nonBlocking: fx.nonBlocking,
    layer: fx.layer,
    win: fx.win,
    doc: fx.doc,
    storage: fx.storage,
    ...extra,
  });
}

// ===================== 字号缩放 =====================

test('V143-1 normalizeFontScale 钳制 0.85–1.40、对齐 0.05、非法值回退 1.0', () => {
  assert.equal(FONT_SCALE_MIN, 0.85);
  assert.equal(FONT_SCALE_MAX, 1.4);
  assert.equal(FONT_SCALE_STEP, 0.05);
  assert.deepEqual(FONT_SCALE_PRESETS, [0.9, 1.0, 1.15, 1.3]);
  assert.equal(normalizeFontScale(0.5), 0.85);
  assert.equal(normalizeFontScale(0.85), 0.85);
  assert.equal(normalizeFontScale(2), 1.4);
  assert.equal(normalizeFontScale(1.13), 1.15);
  assert.equal(normalizeFontScale(1.03), 1.05);
  assert.equal(normalizeFontScale(Number.NaN), 1.0);
  assert.equal(normalizeFontScale('abc'), 1.0);
  assert.equal(normalizeFontScale(null), 1.0);
  assert.equal(normalizeFontScale(undefined), 1.0);
  assert.equal(formatFontScalePercent(1.15), '115%');
  assert.equal(getDeviceProfileKey(768), 'mobile');
  assert.equal(getDeviceProfileKey(769), 'desktop');
});

test('V143-2 字号按设备隔离落盘，损坏 JSON / 写入异常安全兜底', () => {
  const storage = new MemoryStorage();
  assert.equal(loadFontScale('desktop', storage), 1.0);
  assert.equal(saveFontScale('desktop', 1.30, storage), 1.3);
  assert.equal(loadFontScale('desktop', storage), 1.3);
  assert.equal(loadFontScale('mobile', storage), 1.0);
  saveFontScale('mobile', 0.9, storage);
  const parsed = JSON.parse(storage.getItem(FONT_SCALE_STORAGE_KEY));
  assert.deepEqual(parsed, { desktop: 1.3, mobile: 0.9 });
  // 损坏 JSON 安全回退，不抛错。
  storage.setItem(FONT_SCALE_STORAGE_KEY, '{broken');
  assert.equal(loadFontScale('desktop', storage), 1.0);
  // 写入抛错不阻止当次调整。
  const broken = {
    getItem() { return null; },
    setItem() { throw new Error('quota'); },
  };
  assert.equal(saveFontScale('desktop', 1.15, broken), 1.15);
  assert.equal(loadFontScale('desktop', broken), 1.0);
});

test('V143-3 applyFontScaleToRoots 仅写插件根节点与运行时样式，绝不触碰 html/body', () => {
  const touchedRoots = [];
  const roots = ['.fw-win', '.fd-modal-backdrop', '.fw-panel'].map((name) => ({
    name,
    style: makeStyle(),
  }));
  const created = [];
  const fakeHead = { appendChild: (el) => created.push(el) };
  const doc = {
    head: fakeHead,
    querySelectorAll(selector) {
      if (selector === FONT_SCALE_ROOT_SELECTOR) return roots;
      return [];
    },
    querySelector() { return null; },
    getElementById() { return null; },
    createElement(tag) {
      const el = { tagName: String(tag).toUpperCase(), id: '', textContent: '' };
      return el;
    },
  };
  const applied = applyFontScaleToRoots(1.25, doc);
  assert.equal(applied, 1.25);
  assert.equal(getAppliedFontScale(), 1.25);
  for (const root of roots) {
    touchedRoots.push(root.name);
    assert.equal(root.style.getPropertyValue('--fw-font-scale'), '1.25');
  }
  assert.deepEqual(touchedRoots, ['.fw-win', '.fd-modal-backdrop', '.fw-panel']);
  assert.equal(created.length, 1);
  assert.equal(created[0].id, 'fw-font-scale-runtime');
  assert.match(created[0].textContent, /--fw-fs-xs:\s*calc\(11\.5px \* var\(--fw-font-scale, 1\)\)/);
  assert.match(created[0].textContent, /--fw-fs-xl:\s*calc\(18px \* var\(--fw-font-scale, 1\)\)/);
  assert.doesNotMatch(FONT_SCALE_ROOT_SELECTOR, /(^|,\s*)(html|body|:root)(\s*,|$)/);
  assert.doesNotMatch(created[0].textContent, /\bhtml\b|\bbody\b/);
});

test('V143-13 字号白名单只含独立大窗口：共享通用类与内嵌小 UI 全部排除并硬锁 100%', () => {
  const whitelist = FONT_SCALE_ROOT_SELECTOR.split(',').map((s) => s.trim());
  const locked = FONT_SCALE_COMPACT_LOCK_SELECTOR.split(',').map((s) => s.trim());
  // 大窗口保留。
  for (const big of ['.fd-l1-panel', '.fd-workbench-modal', '.fd-arc-review-modal', '.fd-prompt-inspector', '.fd-ws-editor', '.fw-win']) {
    assert.ok(whitelist.includes(big), `${big} 应可缩放`);
    assert.equal(isFontScalableRoot(big), true);
  }
  // 共享通用类绝不能再进白名单，否则会被内嵌小 UI 继承。
  for (const shared of ['.fd-root', '.fd-portal-root', '.fw-root']) {
    assert.equal(whitelist.includes(shared), false, `${shared} 不应在字号白名单`);
    assert.equal(isFontScalableRoot(shared), false);
  }
  // 内嵌小 UI 既被排除又被 !important 硬锁。
  for (const compact of ['.fd-mes-controls', '.fd-floating-bar', '.fd-hand-bubble', '.fd-nudge-popover', '.fd-hand-popover', '.fd-l2-badge', '.fd-toast']) {
    assert.equal(whitelist.includes(compact), false, `${compact} 不应可缩放`);
    assert.ok(locked.includes(compact), `${compact} 应有 100% 硬锁`);
    assert.equal(isFontScalableRoot(compact), false);
  }
});

test('V143-4 字体控制器跨 768px 断点自动切换两端独立记忆并可恢复', () => {
  const storage = new MemoryStorage();
  saveFontScale('desktop', 1.3, storage);
  saveFontScale('mobile', 1.1, storage);
  const { win } = createFakeWindow(1280, 800, storage);
  const roots = [{ style: makeStyle() }];
  const doc = {
    head: { appendChild() {} },
    createElement() { return { id: '', textContent: '' }; },
    getElementById() { return null; },
    querySelectorAll(selector) {
      if (selector === FONT_SCALE_ROOT_SELECTOR) return roots;
      return [];
    },
    querySelector() { return null; },
  };
  const events = [];
  const controller = createFontScaleController({
    win,
    doc,
    storage,
    onScaleChanged: (payload) => events.push(payload),
  });
  assert.equal(controller.getProfile(), 'desktop');
  assert.equal(controller.getScale(), 1.3);
  assert.equal(roots[0].style.getPropertyValue('--fw-font-scale'), '1.3');
  assert.deepEqual(controller.getBounds(), { min: 0.85, max: 1.4 });
  controller.adjustScale(0.05);
  assert.equal(controller.getScale(), 1.35);
  assert.equal(loadFontScale('desktop', storage), 1.35);
  // 跨到移动端：加载手机端自己的 1.10，不影响桌面 1.35。
  win.innerWidth = 375;
  win.dispatch('resize');
  assert.equal(controller.getProfile(), 'mobile');
  assert.equal(controller.getScale(), 1.1);
  controller.setScale(0.9);
  assert.equal(loadFontScale('mobile', storage), 0.9);
  assert.equal(loadFontScale('desktop', storage), 1.35);
  // 跨回桌面：恢复桌面端 1.35。
  win.innerWidth = 1280;
  win.dispatch('resize');
  assert.equal(controller.getProfile(), 'desktop');
  assert.equal(controller.getScale(), 1.35);
  assert.ok(events.some((e) => e.profile === 'mobile'));
  assert.equal(win.listenerCount('resize') > 0, true);
  controller.destroy();
  assert.equal(win.listenerCount('resize'), 0);
});

test('V143-5 字号快捷 HTML / 设置卡 / 调用函数与极值禁用态', () => {
  applyFontScaleToRoots(1.4, null);
  const quick = fontScaleQuickHtml();
  assert.match(quick, /data-fw-scale-action="dec"/);
  assert.match(quick, /data-fw-scale-action="reset"/);
  assert.match(quick, /data-fw-scale-action="inc"/);
  assert.match(quick, /140%/);
  const card = fontScaleSettingsCardHtml();
  assert.match(card, /id="fd_font_scale_section"/);
  assert.match(card, /id="fd_font_scale_range"[^>]*min="85"[^>]*max="140"[^>]*step="5"/);
  assert.match(card, /90% 紧凑/);
  assert.match(card, /100% 标准/);
  assert.match(card, /115% 舒适/);
  assert.match(card, /130% 大字/);
  assert.match(card, /电脑与手机端独立记忆/);

  const actions = [];
  const controller = {
    adjustScale: (d) => actions.push(['adjust', d]),
    resetScale: () => actions.push(['reset']),
    setScale: (v) => actions.push(['set', v]),
  };
  const makeTarget = (action, preset = '') => ({
    getAttribute: (name) => (name === 'data-fw-scale-action' ? action : name === 'data-fw-scale-preset' ? preset : null),
  });
  const fire = (action, preset) => handleFontScaleQuickClick({ target: { closest: () => makeTarget(action, preset) } }, controller);
  assert.equal(fire('dec'), true);
  assert.equal(fire('inc'), true);
  assert.equal(fire('reset'), true);
  assert.equal(fire('preset', '1.15'), true);
  assert.deepEqual(actions, [['adjust', -0.05], ['adjust', 0.05], ['reset'], ['set', 1.15]]);

  const fakeBtn = (action, extra = {}) => ({
    disabled: false,
    attrs: { 'data-fw-scale-action': action },
    classList: { toggle() {} },
    getAttribute(name) { return this.attrs[name] ?? null; },
    setAttribute(name, value) { this.attrs[name] = value; },
    ...extra,
  });
  const quickReset = fakeBtn('reset', { textContent: '140%', closest: () => ({}) });
  const settingsReset = fakeBtn('reset', { textContent: '恢复默认 100%', closest: () => null });
  const inc = fakeBtn('inc');
  const dec = fakeBtn('dec');
  const doc = { querySelectorAll: () => [quickReset, settingsReset, inc, dec], querySelector: () => null };
  applyFontScaleToRoots(1.4, { querySelectorAll: () => [], head: null });
  syncFontScaleUi(doc);
  assert.equal(inc.disabled, true);
  assert.equal(dec.disabled, false);
  assert.equal(quickReset.textContent, '140%');
  assert.equal(settingsReset.textContent, '恢复默认 100%');
  applyFontScaleToRoots(1.0, { querySelectorAll: () => [], head: null });
});

// ===================== 窗口几何与存储 =====================

test('V143-6 窗口几何钳制：大窗拖出四边 / 跨屏后标题栏仍可抓取且不超视口', () => {
  const bounds = { minWidth: 480, minHeight: 420 };
  const out = clampWindowGeometry({ left: 5000, top: -400, width: 3000, height: 2500 }, { width: 1280, height: 720 }, bounds);
  assert.ok(out.width <= 1280 - 16);
  assert.ok(out.height <= 720 - 16);
  assert.ok(out.top >= 8);
  assert.ok(out.top <= Math.max(8, 720 - 48));
  assert.ok(out.left <= 1280 - 160);
  assert.ok(out.left >= 160 - out.width);
  const leftOut = clampWindowGeometry({ left: -5000, top: 900, width: 900, height: 600 }, { width: 1280, height: 720 }, bounds);
  assert.equal(leftOut.left, 160 - leftOut.width);
  assert.equal(leftOut.top, 720 - 48);
  // 从 2560×1440 保存的大窗恢复到 1280×720。
  const saved = { left: 1600, top: 760, width: 1800, height: 1100 };
  const restored = clampWindowGeometry(saved, { width: 1280, height: 720 }, bounds);
  assert.ok(restored.width <= 1264 && restored.height <= 704);
  assert.ok(restored.left >= 160 - restored.width && restored.left <= 1120);
  assert.ok(restored.top >= 8 && restored.top <= 672);
  // 极小视口也不产生负值或倒挂。
  const tiny = clampWindowGeometry({ left: 100, top: 100, width: 600, height: 500 }, { width: 300, height: 200 }, bounds);
  assert.deepEqual({ w: tiny.width, h: tiny.height }, { w: 284, h: 184 });
  assert.ok(tiny.left >= 0 && tiny.top >= 8);
});

test('V143-7 居中/最大化几何合法无负坐标，紧凑断点 759/760 严格', () => {
  const bounds = { minWidth: 480, minHeight: 420 };
  for (const vp of [{ width: 1920, height: 1080 }, { width: 1280, height: 800 }, { width: 375, height: 667 }, { width: 320, height: 240 }]) {
    for (const geo of [
      computeCenteredGeometry({ width: 1120, height: 720 }, vp, bounds),
      computeMaximizedGeometry(vp, bounds),
    ]) {
      assert.ok(geo.left >= 0 && geo.top >= 0, `负坐标 ${JSON.stringify(geo)}`);
      assert.ok(geo.width <= Math.max(1, vp.width - 16));
      assert.ok(geo.height <= Math.max(1, vp.height - 16));
      assert.ok(geo.left + geo.width > 0 && geo.top + geo.height > 0);
    }
  }
  const max = computeMaximizedGeometry({ width: 1920, height: 1080 }, bounds);
  assert.equal(max.width, Math.round(1920 * 0.94));
  assert.equal(max.height, Math.round(1080 * 0.90));
  assert.equal(resolveContainerCompactState(759), true);
  assert.equal(resolveContainerCompactState(760), false);
  assert.equal(resolveContainerCompactState(759, 740), false);
  assert.equal(resolveContainerCompactState(739, 740), true);
});

test('V143-8 窗口几何按 winId 记忆、损坏数据/写失败安全，清除后互不影响', () => {
  const storage = new MemoryStorage();
  const rect = { left: 100, top: 80, width: 900, height: 600 };
  assert.deepEqual(saveWindowGeometry('workbench', rect, storage), rect);
  assert.deepEqual(loadWindowGeometry('workbench', storage), rect);
  assert.equal(loadWindowGeometry('arc_review', storage), null);
  saveWindowGeometry('arc_review', { left: 20, top: 30, width: 500, height: 400 }, storage);
  assert.deepEqual(loadWindowGeometry('workbench', storage), rect);
  const raw = JSON.parse(storage.getItem(WINDOW_GEOMETRY_STORAGE_KEY));
  assert.deepEqual(Object.keys(raw).sort(), ['arc_review', 'workbench']);
  storage.setItem(WINDOW_GEOMETRY_STORAGE_KEY, '{bad json');
  assert.equal(loadWindowGeometry('workbench', storage), null);
  // 非法尺寸不保存。
  assert.equal(saveWindowGeometry('x', { left: 0, top: 0, width: -1, height: 100 }, storage), null);
  const bad = { getItem: () => '{bad', setItem() { throw new Error('quota'); } };
  assert.ok(saveWindowGeometry('w', rect, bad));
  assert.equal(clearWindowGeometry('w', storage), false);
  storage.setItem(WINDOW_GEOMETRY_STORAGE_KEY, JSON.stringify({ w: rect, other: rect }));
  assert.equal(clearWindowGeometry('w', storage), true);
  const remaining = JSON.parse(storage.getItem(WINDOW_GEOMETRY_STORAGE_KEY));
  assert.equal(remaining.w, undefined);
  assert.ok(remaining.other);
});

// ===================== attachDesktopWindow 运行时 =====================

test('V143-9 桌面窗口：初始居中、标题栏拖动 +120/+60 落盘、关闭清理监听', () => {
  const storage = new MemoryStorage();
  const fx = createWindowFixture({ storage, winId: 'workbench', layer: 'workbench', nonBlocking: false });
  const controller = attachFixture(fx);
  assert.equal(controller.isActive(), true);
  assert.equal(fx.winEl.classList.contains('fw-win-attached'), true);
  assert.equal(fx.winEl.style.position, 'fixed');
  assert.equal(fx.winEl.style.left, '290px');
  assert.equal(fx.winEl.style.top, '150px');
  assert.equal(fx.winEl.style.width, '700px');
  assert.equal(fx.winEl.style.height, '500px');
  // 标题栏内注入 ↺，且在关闭按钮之前。
  const resetBtn = fx.header.children.find((c) => c.classList.contains('fw-win-reset'));
  assert.ok(resetBtn);
  assert.equal(fx.header.children[fx.header.children.length - 1], fx.closeBtn);
  // 右键/点交互按钮不启动拖动。
  fx.header.dispatchEvent('pointerdown', { target: fx.closeBtn, currentTarget: fx.header, clientX: 10, clientY: 10 });
  assert.equal(fx.win.listenerCount('pointermove'), 0);
  // 主键拖标题栏空白处 +120/+60。
  fx.header.dispatchEvent('pointerdown', { target: fx.header, currentTarget: fx.header, clientX: 100, clientY: 50, pointerId: 7 });
  assert.equal(fx.winEl.classList.contains('fw-win-dragging'), true);
  fx.win.dispatch('pointermove', { clientX: 220, clientY: 110 });
  assert.equal(fx.winEl.style.left, '410px');
  assert.equal(fx.winEl.style.top, '210px');
  fx.win.dispatch('pointerup', { clientX: 220, clientY: 110 });
  assert.equal(fx.winEl.classList.contains('fw-win-dragging'), false);
  assert.deepEqual(loadWindowGeometry('workbench', storage), { left: 410, top: 210, width: 700, height: 500 });
  // 拖动越界会被钳回。
  fx.header.dispatchEvent('pointerdown', { target: fx.header, currentTarget: fx.header, clientX: 100, clientY: 50 });
  fx.win.dispatch('pointermove', { clientX: 5000, clientY: -5000 });
  fx.win.dispatch('pointerup', {});
  const g = controller.getGeometry();
  assert.ok(g.left <= 1120 && g.top >= 8);
  // 重新打开读取记忆。
  controller.destroy();
  assert.equal(fx.winEl.classList.contains('fw-win-attached'), false);
  assert.equal(fx.winEl.style.position, undefined);
  assert.equal(fx.win.listenerCount('resize'), 0);
  assert.equal(fx.win.listenerCount('pointermove'), 0);
  const fx2 = createWindowFixture({ storage, winId: 'workbench' });
  const controller2 = attachFixture(fx2);
  assert.deepEqual(controller2.getGeometry(), g);
  controller2.destroy();
});

test('V143-10 窗口：三向手柄缩放触发紧凑 .fw-win-compact、双击最大/还原、↺ 复位清记忆', () => {
  const storage = new MemoryStorage();
  const fx = createWindowFixture({ storage, winId: 'ws_test', layer: 'float', nonBlocking: true });
  const controller = attachFixture(fx);
  const handles = fx.winEl.children.filter((c) => c.classList.contains('fw-win-resize-handle'));
  assert.equal(handles.length, 3);
  const se = handles.find((h) => h.getAttribute('data-fw-resize') === 'se');
  assert.ok(se);
  // 右下角向左拖使宽 700→620（<760 紧凑）。
  se.dispatchEvent('pointerdown', { target: se, currentTarget: se, button: 0, clientX: 500, clientY: 500 });
  fx.win.dispatch('pointermove', { clientX: 420, clientY: 470 });
  fx.win.dispatch('pointerup', {});
  assert.equal(controller.getGeometry().width, 620);
  assert.equal(controller.getGeometry().height, 470);
  assert.equal(controller.isCompact(), true);
  assert.equal(fx.winEl.classList.contains('fw-win-compact'), true);
  // 缩放到过小则钳到最小尺寸。
  se.dispatchEvent('pointerdown', { target: se, currentTarget: se, button: 0, clientX: 500, clientY: 500 });
  fx.win.dispatch('pointermove', { clientX: -5000, clientY: -5000 });
  fx.win.dispatch('pointerup', {});
  assert.equal(controller.getGeometry().width, 480);
  assert.equal(controller.getGeometry().height, 420);
  // 双击标题栏最大化，再双击还原。
  fx.header.dispatchEvent('dblclick', { target: fx.header, currentTarget: fx.header });
  const max = computeMaximizedGeometry({ width: 1280, height: 800 }, { minWidth: 480, minHeight: 420 });
  assert.deepEqual(controller.getGeometry(), max);
  assert.equal(fx.winEl.classList.contains('fw-win-maximized'), true);
  fx.header.dispatchEvent('dblclick', { target: fx.header, currentTarget: fx.header });
  assert.equal(controller.getGeometry().width, 480);
  assert.equal(fx.winEl.classList.contains('fw-win-maximized'), false);
  // ↺ 复位回默认居中并清除记忆。
  const resetBtn = fx.header.children.find((c) => c.classList.contains('fw-win-reset'));
  resetBtn.dispatchEvent('click', { target: resetBtn, currentTarget: resetBtn });
  assert.deepEqual(controller.getGeometry(), { left: 290, top: 150, width: 700, height: 500 });
  assert.equal(loadWindowGeometry('ws_test', storage), null);
  // ResizeObserver 以 contentRect.width 驱动紧凑态（759 true / 760 false）。
  const ro = fx.win.observers[0];
  assert.ok(ro && ro.observed.includes(fx.winEl));
  ro.callback([{ contentRect: { width: 759 } }]);
  assert.equal(fx.winEl.classList.contains('fw-win-compact'), true);
  ro.callback([{ contentRect: { width: 760 } }]);
  assert.equal(fx.winEl.classList.contains('fw-win-compact'), false);
  controller.destroy();
  assert.equal(ro.disconnected, true);
});

test('V143-11 窗口：960 以下窄屏不激活，跨回桌面自动重挂；多层 z-index 与点击置顶', () => {
  const storage = new MemoryStorage();
  const mobile = createWindowFixture({ width: 375, height: 667, storage, winId: 'mobile_win' });
  const cMobile = attachFixture(mobile);
  assert.equal(cMobile.isActive(), false);
  assert.equal(mobile.winEl.style.position, undefined);
  assert.equal(mobile.winEl.classList.contains('fw-win-attached'), false);
  // 跨回桌面激活并居中。
  mobile.win.innerWidth = 1280;
  mobile.win.innerHeight = 800;
  cMobile.refresh();
  assert.equal(cMobile.isActive(), true);
  assert.equal(mobile.winEl.style.position, 'fixed');
  assert.equal(mobile.winEl.style.left, '290px');
  // 缩到窄屏清理内联样式与桌面类，回到标准移动端。
  mobile.win.innerWidth = 768;
  cMobile.refresh();
  assert.equal(cMobile.isActive(), false);
  assert.equal(mobile.winEl.classList.contains('fw-win-attached'), false);
  assert.equal(mobile.winEl.style.position, undefined);
  assert.equal(mobile.winEl.children.some((c) => c.classList.contains('fw-win-resize-handle')), false);
  cMobile.destroy();

  // 非阻塞浮窗点击置顶、层级基准正确。
  const a = createWindowFixture({ storage, winId: 'float_a', layer: 'float', nonBlocking: true });
  const b = createWindowFixture({ storage, winId: 'float_b', layer: 'float', nonBlocking: true });
  const workbench = createWindowFixture({ storage, winId: 'wb_layer', layer: 'workbench', nonBlocking: false });
  const editor = createWindowFixture({ storage, winId: 'ws_editor_layer', layer: 'editor', nonBlocking: false });
  const ca = attachFixture(a);
  const cb = attachFixture(b);
  const cw = attachFixture(workbench);
  const ce = attachFixture(editor);
  const za = Number(a.winEl.style.zIndex);
  const zb = Number(b.winEl.style.zIndex);
  const zw = Number(workbench.winEl.style.zIndex);
  const ze = Number(editor.winEl.style.zIndex);
  assert.ok(za >= WINDOW_LAYER_BASE.float && zb >= WINDOW_LAYER_BASE.float);
  assert.ok(zw >= WINDOW_LAYER_BASE.workbench);
  assert.ok(ze >= WINDOW_LAYER_BASE.editor);
  assert.ok(zw > Math.max(za, zb));
  assert.ok(ze > zw);
  // 点击 a 后 a 升到 b 之上。
  a.winEl.dispatchEvent('pointerdown', { target: a.winEl, currentTarget: a.winEl });
  const za2 = Number(a.winEl.style.zIndex);
  assert.ok(za2 > zb);
  // 点击非浮窗不改变层级。
  const zwBefore = Number(workbench.winEl.style.zIndex);
  workbench.winEl.dispatchEvent('pointerdown', { target: workbench.winEl, currentTarget: workbench.winEl });
  assert.equal(Number(workbench.winEl.style.zIndex), zwBefore);
  for (const c of [ca, cb, cw, ce]) c.destroy();
});

test('V143-12 窗口：反复重挂超过 19 次后，浮窗仍低于工作台且点击可继续置顶', () => {
  const storage = new MemoryStorage();
  const a = createWindowFixture({ storage, winId: 'float_cycle_a', layer: 'float', nonBlocking: true });
  const b = createWindowFixture({ storage, winId: 'float_cycle_b', layer: 'float', nonBlocking: true });
  const maxFloatZ = WINDOW_LAYER_BASE.float + 19;
  let ca = attachFixture(a);
  const cb = attachFixture(b);
  for (let i = 0; i < 28; i += 1) {
    ca.destroy();
    ca = attachFixture(a);
    const za = Number(a.winEl.style.zIndex);
    const zb = Number(b.winEl.style.zIndex);
    assert.ok(za >= WINDOW_LAYER_BASE.float && za <= maxFloatZ);
    assert.ok(zb >= WINDOW_LAYER_BASE.float && zb <= maxFloatZ);
    assert.ok(za < WINDOW_LAYER_BASE.workbench);
    assert.ok(za > zb);
  }
  // 反复重挂后另一点击仍可置顶（不会因层内 z 顶到上限而失效）。
  b.winEl.dispatchEvent('pointerdown', { target: b.winEl, currentTarget: b.winEl });
  let za = Number(a.winEl.style.zIndex);
  let zb = Number(b.winEl.style.zIndex);
  assert.ok(zb > za && zb < WINDOW_LAYER_BASE.workbench && zb <= maxFloatZ);
  a.winEl.dispatchEvent('pointerdown', { target: a.winEl, currentTarget: a.winEl });
  za = Number(a.winEl.style.zIndex);
  zb = Number(b.winEl.style.zIndex);
  assert.ok(za > zb && za < WINDOW_LAYER_BASE.workbench && za <= maxFloatZ);
  ca.destroy();
  cb.destroy();
});

test('V143-14 窗口：底边/右下角缩放同时改变高宽并落盘，重开记忆准确', () => {
  const storage = new MemoryStorage();
  const fx = createWindowFixture({ storage, winId: 'resize_win', layer: 'float', nonBlocking: true });
  const controller = attachFixture(fx);
  const handles = () => fx.winEl.children.filter((c) => c.classList.contains('fw-win-resize-handle'));
  const s = handles().find((h) => h.getAttribute('data-fw-resize') === 's');
  const se = handles().find((h) => h.getAttribute('data-fw-resize') === 'se');
  assert.ok(s && se);

  // 只拖底边：高度 +100，宽度不变。
  s.dispatchEvent('pointerdown', { target: s, currentTarget: s, button: 0, clientX: 500, clientY: 500 });
  fx.win.dispatch('pointermove', { clientX: 500, clientY: 600 });
  fx.win.dispatch('pointerup', { clientX: 500, clientY: 600 });
  assert.equal(controller.getGeometry().height, 600);
  assert.equal(controller.getGeometry().width, 700);
  assert.deepEqual(loadWindowGeometry('resize_win', storage), { left: 290, top: 150, width: 700, height: 600 });

  // 右下角对角线：宽 +100、高 +40。
  se.dispatchEvent('pointerdown', { target: se, currentTarget: se, button: 0, clientX: 900, clientY: 700 });
  fx.win.dispatch('pointermove', { clientX: 1000, clientY: 740 });
  fx.win.dispatch('pointerup', { clientX: 1000, clientY: 740 });
  assert.equal(controller.getGeometry().width, 800);
  assert.equal(controller.getGeometry().height, 640);
  const saved = controller.getGeometry();
  controller.destroy();

  // 重开：从 localStorage 精确恢复，不再回到默认尺寸。
  const fx2 = createWindowFixture({ storage, winId: 'resize_win', layer: 'float', nonBlocking: true });
  const controller2 = attachFixture(fx2);
  assert.deepEqual(controller2.getGeometry(), saved);
  controller2.destroy();
});

test('V143-15 窗口：宿主重写 innerHTML 后 refresh 重挂手柄但保留当前几何', () => {
  const storage = new MemoryStorage();
  const fx = createWindowFixture({ storage, winId: 'refresh_win' });
  const controller = attachFixture(fx);
  const before = controller.getGeometry();
  // 模拟 microPanel 的 el.innerHTML = ...：旧子节点被整体替换。
  fx.winEl.children = [];
  const header = new FakeEl('div', fx.doc);
  header.className = 'fd-modal-head';
  const body = new FakeEl('div', fx.doc);
  body.className = 'fd-modal-body';
  fx.winEl.appendChild(header);
  fx.winEl.appendChild(body);
  controller.refresh();
  assert.deepEqual(controller.getGeometry(), before);
  assert.equal(fx.winEl.children.filter((c) => c.classList.contains('fw-win-resize-handle')).length, 3);
  assert.ok(header.children.some((c) => c.classList.contains('fw-win-reset')));
  controller.destroy();
});

test('V143-16 style.css：桌面高度契约、正文取消封顶、手柄尺寸与内嵌小 UI 100% 硬锁', () => {
  const css = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
  assert.match(css, /\.fw-win\.fw-win-attached\s*\{[^}]*display:\s*flex\s*!important/s);
  assert.match(css, /\.fw-win\.fw-win-attached\s*\{[^}]*flex-direction:\s*column/s);
  assert.match(css, /\.fw-win\.fw-win-attached\s*\{[^}]*min-height:\s*0/s);
  assert.match(css, /\.fw-win-attached \.fd-l1-body\s*\{[^}]*min-height:\s*0;[^}]*max-height:\s*none;/s);
  assert.match(css, /\.fw-win-resize-handle\s*\{[^}]*z-index:\s*20/s);
  assert.match(css, /\.fw-win-resize-s\s*\{[^}]*height:\s*7px/s);
  assert.match(css, /\.fw-win-resize-se\s*\{[^}]*width:\s*18px;\s*height:\s*18px/s);
  // 小 UI 硬锁：选择器组里出现小 UI 后，必须在同一规则里写 !important。
  assert.match(css, /\.fd-mes-controls,[\s\S]*?\.fd-nudge-popover,[\s\S]*?\{[^}]*--fw-font-scale:\s*1\s*!important/s);
  assert.doesNotMatch(css, /\.fw-scale-btn\s*\{[^}]*font-size:\s*calc\(10\.5px \* var\(--fw-font-scale, 1\)\)/s);
});
