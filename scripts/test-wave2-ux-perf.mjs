/**
 * Wave 2 专项回归：IME 回车、焦点陷阱、LIFO Escape、全局监听回收/热键门控、
 * 输入法打字性能门控、统一七轨阀位文案。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  createFocusTrap,
  registerEscapeLayer,
  getTopEscapeLayerId,
  isAnyEscapeLayerOpen,
} from '../src/ui/dom.js';
import {
  handleGlobalKeydown,
  handleGlobalInput,
  attachDomListeners,
  teardownGlobalListeners,
  isEditableEventTarget,
  inlineRollFingerprint,
} from '../index.js';
import { VALVE_LABELS, DAILY_VALVE_MODES } from '../src/engines/arc/arcOrchestration.js';
import { VALVE_SHORT } from '../src/ui/promptPreview.js';

class FakeElement {
  constructor(doc, tagName = 'div') {
    this.ownerDocument = doc;
    this.tagName = tagName.toUpperCase();
    this._attrs = new Map();
    this._listeners = new Map();
    this.isConnected = true;
    this.value = '';
    this.hidden = false;
    this.disabled = false;
    this.isContentEditable = false;
    this.textContent = '';
  }

  setAttribute(name, value) {
    this._attrs.set(name, String(value));
  }

  getAttribute(name) {
    return this._attrs.has(name) ? this._attrs.get(name) : null;
  }

  addEventListener(type, fn, capture = false) {
    const key = `${type}:${capture ? 1 : 0}`;
    const list = this._listeners.get(key) || [];
    if (!list.includes(fn)) list.push(fn);
    this._listeners.set(key, list);
  }

  removeEventListener(type, fn, capture = false) {
    const key = `${type}:${capture ? 1 : 0}`;
    const list = this._listeners.get(key) || [];
    this._listeners.set(key, list.filter((item) => item !== fn));
  }

  listenerCount(type, capture = false) {
    return (this._listeners.get(`${type}:${capture ? 1 : 0}`) || []).length;
  }

  emit(type, ev, capture = false) {
    for (const fn of [...(this._listeners.get(`${type}:${capture ? 1 : 0}`) || [])]) {
      fn(ev);
    }
  }

  focus() {
    this.ownerDocument.activeElement = this;
  }

  contains(node) {
    return node === this || this._children?.includes(node);
  }

  querySelectorAll() {
    return this._focusables || [];
  }

  closest() {
    return null;
  }
}

class FakeDocument {
  constructor() {
    this._listeners = new Map();
    this.documentElement = new FakeElement(this, 'html');
    this.body = new FakeElement(this, 'body');
    this.activeElement = this.body;
  }

  addEventListener(type, fn, capture = false) {
    const key = `${type}:${capture ? 1 : 0}`;
    const list = this._listeners.get(key) || [];
    if (!list.includes(fn)) list.push(fn);
    this._listeners.set(key, list);
  }

  removeEventListener(type, fn, capture = false) {
    const key = `${type}:${capture ? 1 : 0}`;
    const list = this._listeners.get(key) || [];
    this._listeners.set(key, list.filter((item) => item !== fn));
  }

  listenerCount(type, capture = false) {
    return (this._listeners.get(`${type}:${capture ? 1 : 0}`) || []).length;
  }

  emit(type, ev, capture = false) {
    for (const fn of [...(this._listeners.get(`${type}:${capture ? 1 : 0}`) || [])]) {
      fn(ev);
    }
  }

  querySelector() {
    return null;
  }

  querySelectorAll() {
    return [];
  }
}

function makeKey(key, opts = {}) {
  return {
    key,
    keyCode: opts.keyCode ?? 0,
    isComposing: Boolean(opts.isComposing),
    shiftKey: Boolean(opts.shiftKey),
    ctrlKey: Boolean(opts.ctrlKey),
    altKey: Boolean(opts.altKey),
    target: opts.target || null,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() {},
    stopImmediatePropagation() {},
  };
}

function withGlobals(doc, win, fn) {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.document = doc;
  globalThis.window = win;
  try {
    return fn();
  } finally {
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    if (prevWin === undefined) delete globalThis.window; else globalThis.window = prevWin;
  }
}

async function withGlobalsAsync(doc, win, fn) {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.document = doc;
  globalThis.window = win;
  try {
    return await fn();
  } finally {
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    if (prevWin === undefined) delete globalThis.window; else globalThis.window = prevWin;
  }
}

function makeModal(doc) {
  const trigger = new FakeElement(doc, 'button');
  trigger.focus();
  const container = new FakeElement(doc, 'div');
  const first = new FakeElement(doc, 'button');
  const middle = new FakeElement(doc, 'input');
  const last = new FakeElement(doc, 'button');
  container._children = [first, middle, last];
  container._focusables = [first, middle, last];
  doc.activeElement = trigger;
  return { trigger, container, first, middle, last };
}

test('W2-A11Y-1 createFocusTrap 补全 dialog 语义、初焦点、Tab 闭环并归还焦点', () => {
  const doc = new FakeDocument();
  withGlobals(doc, { addEventListener() {}, removeEventListener() {} }, () => {
    const { trigger, container, first, middle, last } = makeModal(doc);
    const trap = createFocusTrap(container, { restoreFocusEl: trigger, label: '测试弹窗' });
    assert.equal(trap.isActive(), false);
    trap.activate();
    assert.equal(trap.isActive(), true);
    assert.equal(container.getAttribute('role'), 'dialog');
    assert.equal(container.getAttribute('aria-modal'), 'true');
    assert.equal(container.getAttribute('aria-label'), '测试弹窗');
    assert.equal(doc.activeElement, first, '打开时聚焦首个控件');

    const staleOutside = new FakeElement(doc, 'button');
    doc.emit('keydown', makeKey('Tab'), true);
    assert.equal(doc.activeElement, first, '中间控件 Tab 交给浏览器默认前进，不抢焦');

    doc.activeElement = last;
    doc.emit('keydown', makeKey('Tab'), true);
    assert.equal(doc.activeElement, first, '最后一个控件 Tab 回到首控件');

    doc.activeElement = first;
    doc.emit('keydown', makeKey('Tab', { shiftKey: true }), true);
    assert.equal(doc.activeElement, last, '首控件 Shift+Tab 回到末控件');

    doc.activeElement = staleOutside;
    doc.emit('keydown', makeKey('Tab'), true);
    assert.equal(doc.activeElement, first, '焦点逃出容器后 Tab 拉回首个控件');

    doc.activeElement = staleOutside;
    doc.emit('focusin', { target: staleOutside }, true);
    assert.equal(doc.activeElement, first, 'focusin 到背景时立即拉回');

    doc.activeElement = middle;
    doc.emit('keydown', makeKey('Tab', { shiftKey: true }), true);
    assert.equal(doc.activeElement, middle, '中间控件 Shift+Tab 不越界抢焦');

    trap.deactivate();
    assert.equal(trap.isActive(), false);
    assert.equal(doc.activeElement, trigger, '关闭后归还触发焦点');
    assert.equal(doc.listenerCount('keydown', true), 0);
    assert.equal(doc.listenerCount('focusin', true), 0);
  });
});

test('W2-A11Y-2 Escape 栈严格 LIFO：先关顶层 B，再关底层 A，且只使用一个监听', () => {
  const doc = new FakeDocument();
  withGlobals(doc, { addEventListener() {}, removeEventListener() {} }, () => {
    const calls = [];
    const unB = registerEscapeLayer('modal-b', () => { calls.push('B'); unB(); });
    const unA = registerEscapeLayer('modal-a', () => { calls.push('A'); unA(); });
    assert.equal(getTopEscapeLayerId(), 'modal-a');
    assert.equal(doc.listenerCount('keydown', true), 1, '多层只绑定一个 document 捕获监听');
    assert.equal(isAnyEscapeLayerOpen(), true);

    // 先把 B 压回栈顶（模拟 A 打开后又点开 B / 重复注册场景）。
    const unB2 = registerEscapeLayer('modal-b', () => { calls.push('B2'); unB2(); });
    assert.equal(getTopEscapeLayerId(), 'modal-b');
    assert.equal(doc.listenerCount('keydown', true), 1);

    const ev1 = makeKey('Escape');
    doc.emit('keydown', ev1, true);
    assert.deepEqual(calls, ['B2']);
    assert.equal(ev1.defaultPrevented, true, '顶层消费事件');
    assert.equal(getTopEscapeLayerId(), 'modal-a');

    const ev2 = makeKey('Escape');
    doc.emit('keydown', ev2, true);
    assert.deepEqual(calls, ['B2', 'A']);
    // 同 id 重复注册即移到栈顶并替换回调（不保留旧 B 层），所以此时栈已清空。
    assert.equal(getTopEscapeLayerId(), null);
    assert.equal(isAnyEscapeLayerOpen(), false);
    assert.equal(getTopEscapeLayerId(), null);
    assert.equal(doc.listenerCount('keydown', true), 0, '栈清空后监听自动回收');

    // 输入法组合态 Esc 不当作关闭。
    const calls2 = [];
    const unC = registerEscapeLayer('modal-c', () => calls2.push('C'));
    doc.emit('keydown', makeKey('Escape', { keyCode: 229, isComposing: true }), true);
    assert.deepEqual(calls2, []);
    assert.equal(getTopEscapeLayerId(), 'modal-c');
    unC();
    unA();
    unB();
  });
});

test('W2-IME 中文组合态 Enter（isComposing / keyCode 229）不截断文本，普通 Enter 仍触发备骰', () => {
  const doc = new FakeDocument();
  const win = { addEventListener() {}, removeEventListener() {} };
  const textarea = new FakeElement(doc, 'textarea');
  textarea.id = 'send_textarea';
  const originalQuery = doc.querySelector.bind(doc);
  doc.querySelector = (sel) => (sel === '#send_textarea' ? textarea : originalQuery(sel));
  withGlobals(doc, win, () => {
    textarea.value = '试着推开门 [r+5:观察门锁]';
    handleGlobalKeydown(makeKey('Enter', { isComposing: true, target: textarea }));
    assert.equal(textarea.value, '试着推开门 [r+5:观察门锁]', '组合态 Enter 不改写输入框');

    handleGlobalKeydown(makeKey('Enter', { keyCode: 229, target: textarea }));
    assert.equal(textarea.value, '试着推开门 [r+5:观察门锁]', 'keyCode 229 不改写输入框');

    handleGlobalKeydown(makeKey('Enter', { target: textarea }));
    assert.equal(textarea.value, '试着推开门', '普通 Enter 仍剥离行内骰指令并挂起备骰');
  });
});

test('W2-PERF-1 连续 20 次普通输入不触发全量刷新；仅指令指纹真正变化才刷新', async () => {
  const doc = new FakeDocument();
  const win = { addEventListener() {}, removeEventListener() {} };
  const textarea = new FakeElement(doc, 'textarea');
  textarea.id = 'send_textarea';
  await withGlobalsAsync(doc, win, async () => {
    const plain = ['设', '定'];
    for (let i = 0; i < 20; i += 1) {
      textarea.value = `普通文本 ${plain[i % plain.length]} ${i}`;
      handleGlobalInput({ target: textarea });
    }
    await new Promise((r) => setTimeout(r, 110));
    assert.equal(doc.documentElement.getAttribute('data-fd-theme'), null,
      '无指令跃迁时不会进入 refreshUI（以 applyTheme 副作用为证）');

    textarea.value = '试着推开门 [r+5:观察门锁]';
    handleGlobalInput({ target: textarea });
    await new Promise((r) => setTimeout(r, 110));
    assert.notEqual(doc.documentElement.getAttribute('data-fd-theme'), null,
      '检测到新的行内骰指令后触发刷新');

    doc.documentElement.setAttribute('data-fd-theme', 'sentinel');
    for (let i = 0; i < 20; i += 1) {
      handleGlobalInput({ target: textarea });
    }
    await new Promise((r) => setTimeout(r, 110));
    assert.equal(doc.documentElement.getAttribute('data-fd-theme'), 'sentinel',
      '同一指令在后续普通输入中不重复全量刷新');
  });
  assert.equal(inlineRollFingerprint(null), '');
  assert.equal(inlineRollFingerprint({ raw: '[r+5]', mode: 'normal', modifier: 5, intent: '观察' }),
    inlineRollFingerprint({ raw: '[r+5]', mode: 'normal', modifier: '5', intent: '观察' }));
});

test('W2-LISTENERS 全局监听具名回收：重复 attach 不叠加，teardown / beforeunload 归零', () => {
  const doc = new FakeDocument();
  const win = new FakeElement(new FakeDocument(), 'window');
  withGlobals(doc, win, () => {
    attachDomListeners();
    const counts = () => ({
      input: doc.listenerCount('input'),
      click: doc.listenerCount('click', true),
      keydown: doc.listenerCount('keydown', true),
      beforeunload: win.listenerCount('beforeunload'),
      pagehide: win.listenerCount('pagehide'),
      unload: win.listenerCount('unload'),
    });
    assert.deepEqual(counts(), { input: 1, click: 1, keydown: 1, beforeunload: 1, pagehide: 1, unload: 1 });
    attachDomListeners();
    assert.deepEqual(counts(), { input: 1, click: 1, keydown: 1, beforeunload: 1, pagehide: 1, unload: 1 },
      '重复初始化前先解绑，不得叠加监听');

    teardownGlobalListeners();
    assert.deepEqual(counts(), { input: 0, click: 0, keydown: 0, beforeunload: 0, pagehide: 0, unload: 0 });

    // 再次挂载后模拟 beforeunload：整页卸载同样彻底释放。
    attachDomListeners();
    win.emit('beforeunload', {});
    assert.deepEqual(counts(), { input: 0, click: 0, keydown: 0, beforeunload: 0, pagehide: 0, unload: 0 });

    // 热重载模拟：旧模块留下清理钩子时，新模块 attach 前会先调用它。
    let previousHooked = 0;
    globalThis.__fateDirectorTeardownGlobalListeners = () => { previousHooked += 1; };
    attachDomListeners();
    assert.equal(previousHooked, 1, 'attach 前调用上一份模块的 teardown 钩子');
    teardownGlobalListeners();
  });
});

test('W2-HOTKEYS Alt+D / Alt+R 在输入态或任意弹层打开时让行，普通页面仍生效', () => {
  const doc = new FakeDocument();
  doc.documentElement.setAttribute('data-fd-theme', 'native');
  const win = { addEventListener() {}, removeEventListener() {} };
  withGlobals(doc, win, () => {
    let editable = new FakeElement(doc, 'input');
    assert.equal(isEditableEventTarget(editable), true);
    editable = new FakeElement(doc, 'div');
    editable.isContentEditable = true;
    assert.equal(isEditableEventTarget(editable), true);
    assert.equal(isEditableEventTarget(new FakeElement(doc, 'div')), false);

    doc.activeElement = new FakeElement(doc, 'textarea');
    const evInputD = makeKey('d', { altKey: true, target: doc.activeElement });
    handleGlobalKeydown(evInputD);
    assert.equal(evInputD.defaultPrevented, false, '输入框聚焦时 Alt+D 被拦截');
    const evInputR = makeKey('r', { altKey: true, target: doc.activeElement });
    handleGlobalKeydown(evInputR);
    assert.equal(evInputR.defaultPrevented, false, '输入框聚焦时 Alt+R 被拦截');

    doc.activeElement = doc.body;
    const un = registerEscapeLayer('hotkey-overlay', () => {});
    try {
      const evOverlayD = makeKey('d', { altKey: true, target: doc.body });
      handleGlobalKeydown(evOverlayD);
      assert.equal(evOverlayD.defaultPrevented, false, '弹层打开时 Alt+D 被拦截');
      const evOverlayR = makeKey('r', { altKey: true, target: doc.body });
      handleGlobalKeydown(evOverlayR);
      assert.equal(evOverlayR.defaultPrevented, false, '弹层打开时 Alt+R 被拦截');
    } finally {
      un();
    }

    const evBodyD = makeKey('d', { altKey: true, target: doc.body });
    handleGlobalKeydown(evBodyD);
    assert.equal(evBodyD.defaultPrevented, true, '无弹层且不在输入态时 Alt+D 正常响应');
    doc.documentElement.setAttribute('data-fd-theme', 'sentinel');
    const evBodyR = makeKey('r', { altKey: true, target: doc.body });
    handleGlobalKeydown(evBodyR);
    assert.equal(evBodyR.defaultPrevented, true, '无弹层且不在输入态时 Alt+R 正常响应');
    // 正常组合态不得误触快捷键门控。
    const evNoAlt = makeKey('d', { target: doc.body });
    handleGlobalKeydown(evNoAlt);
    assert.equal(evNoAlt.defaultPrevented, false);
  });
});

test('W2-P15 阀位七轨文案统一：四端共享 VALVE_LABELS，无 1/6、3/6、6/6 残留', () => {
  assert.equal(VALVE_LABELS.escort, '🛡️ 护航 1/7');
  assert.equal(VALVE_LABELS.blend, '🎛️ 混音 3/7');
  assert.equal(VALVE_LABELS.open, '⚡ 全开 7/7');
  assert.equal(VALVE_SHORT, VALVE_LABELS, 'promptPreview 直接复用共享七轨文案源');
  for (const mode of DAILY_VALVE_MODES) {
    assert.equal(VALVE_SHORT[mode], VALVE_LABELS[mode]);
  }
  const uiFiles = [
    'src/ui/promptPreview.js',
    'src/ui/promptInspectorModal.js',
    'src/ui/microPanel.js',
    'src/ui/workbenchModal.js',
  ];
  const oldSix = /(?:护航\s*1\/6|混音\s*3\/6|全开\s*6\/6)/;
  for (const rel of uiFiles) {
    const source = fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
    assert.equal(oldSix.test(source), false, `${rel} 不应残留六轨阀位文案`);
  }
  const preview = fs.readFileSync(new URL('../src/ui/promptPreview.js', import.meta.url), 'utf8');
  assert.match(preview, /const VALVE_SHORT = VALVE_LABELS;/);
  assert.match(preview, /import \{[^}]*VALVE_LABELS[^}]*\} from '\.\.\/engines\/arc\/arcOrchestration\.js'/);
  const inspector = fs.readFileSync(new URL('../src/ui/promptInspectorModal.js', import.meta.url), 'utf8');
  assert.match(inspector, /VALVE_SHORT\[view\.valveMode\]/);
  const micro = fs.readFileSync(new URL('../src/ui/microPanel.js', import.meta.url), 'utf8');
  assert.match(micro, /escapeHtml\(VALVE_LABELS\[valve\] \|\| ''\)/);
});
