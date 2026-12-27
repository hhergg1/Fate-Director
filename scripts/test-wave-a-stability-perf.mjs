/**
 * Wave A 体验止血与性能专项确定性回归测试：
 *  1. P0-1 手机端半屏死锁根治（windowManager 内联清除 + bindMobileKeyboardGuard 状态机）
 *  2. P0-2 中文 IME 组合态保护与防酒馆抢键（bindSafeTextInput + attachSafeTextDelegation）
 *  3. P0-3 创意工坊自建镜头闭环（日常 18+N / 故事链 14+N / 默认字段补齐 / 版本号缓存失效 / 动态总数）
 *  4. P0-4 preserveScrollPositions 多层滚动保活
 *  5. 全站滑块默认刻度卡点（百分比 / 吸附 / 点击&双击归位 / 权重锁拦截）
 *  6. 性能红线（零全局 characterData 观察器 / 零 fixed bottom:0|inset:0 / O(1) 缓存引用命中 / 防抖 / 监听 100% 释放）
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  bindMobileKeyboardGuard,
  bindSafeTextInput,
  attachSafeTextDelegation,
  preserveScrollPositions,
  computeRangeTickPercent,
  snapRangeValueToDefault,
  enhanceRangeWithDefaultTick,
  debounce,
  getActiveGuardCounts,
  resetActiveGuardCounts,
} from '../src/ui/domUtils.js';
import { attachDesktopWindow } from '../src/ui/windowManager.js';
import {
  getMergedDailyLexicon,
  getMergedStoryLexicon,
  invalidateLexiconCache,
  getLexiconRegistryVersion,
} from '../src/core/lexiconRegistry.js';
import { normalizeFateWeavePack } from '../src/core/workshopModel.js';
import { createWorkshopView, applyWorkshopAction, prepareData } from '../src/ui/workshopView.js';
import { createEditorState, buildEditorPayload } from '../src/ui/workshopEditorModal.js';
import { loadBaseData } from '../src/dataLoader.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function makeStyle() {
  const map = new Map();
  return {
    getPropertyValue(k) { return map.get(k) || ''; },
    setProperty(k, v) { map.set(k, String(v)); },
    removeProperty(k) { map.delete(k); },
    get top() { return map.get('top') || ''; },
    set top(v) { map.set('top', String(v)); },
    get left() { return map.get('left') || ''; },
    set left(v) { map.set('left', String(v)); },
    get width() { return map.get('width') || ''; },
    set width(v) { map.set('width', String(v)); },
    get height() { return map.get('height') || ''; },
    set height(v) { map.set('height', String(v)); },
    get maxHeight() { return map.get('max-height') || ''; },
    set maxHeight(v) { map.set('max-height', String(v)); },
    get maxWidth() { return map.get('max-width') || ''; },
    set maxWidth(v) { map.set('max-width', String(v)); },
    get transform() { return map.get('transform') || ''; },
    set transform(v) { map.set('transform', String(v)); },
    get position() { return map.get('position') || ''; },
    set position(v) { map.set('position', String(v)); },
    get margin() { return map.get('margin') || ''; },
    set margin(v) { map.set('margin', String(v)); },
    get zIndex() { return map.get('z-index') || ''; },
    set zIndex(v) { map.set('z-index', String(v)); },
  };
}

function makeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add(...names) { names.forEach((n) => set.add(n)); },
    remove(...names) { names.forEach((n) => set.delete(n)); },
    contains(name) { return set.has(name); },
    toggle(name, force) {
      if (force === undefined) {
        if (set.has(name)) { set.delete(name); return false; }
        set.add(name); return true;
      }
      if (force) set.add(name); else set.delete(name);
      return Boolean(force);
    },
    toArray() { return [...set]; },
  };
}

function makeEmitter() {
  const map = new Map();
  return {
    addEventListener(type, fn) {
      if (!map.has(type)) map.set(type, []);
      map.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = map.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(ev) {
      const list = (map.get(ev.type) || []).slice();
      for (const fn of list) fn(ev);
      return true;
    },
    listenerCount(type) { return (map.get(type) || []).length; },
  };
}

function makeEl(tag = 'div', { id = '', className = '', type = '', attrs = {} } = {}) {
  const emitter = makeEmitter();
  const attrMap = new Map(Object.entries(attrs));
  if (type) attrMap.set('type', type);
  const el = {
    tagName: tag.toUpperCase(),
    id,
    type,
    value: '',
    disabled: false,
    scrollTop: 0,
    scrollLeft: 0,
    parentElement: null,
    children: [],
    style: makeStyle(),
    classList: makeClassList(className ? className.split(/\s+/).filter(Boolean) : []),
    get className() { return this.classList.toArray().join(' '); },
    set className(v) {
      this.classList = makeClassList(String(v || '').split(/\s+/).filter(Boolean));
    },
    getAttribute(k) { return attrMap.has(k) ? attrMap.get(k) : null; },
    setAttribute(k, v) { attrMap.set(k, String(v)); },
    removeAttribute(k) { attrMap.delete(k); },
    appendChild(child) {
      if (child.parentElement) child.parentElement.children = child.parentElement.children.filter((c) => c !== child);
      child.parentElement = this;
      this.children.push(child);
      return child;
    },
    insertBefore(node, ref) {
      if (node.parentElement) node.parentElement.children = node.parentElement.children.filter((c) => c !== node);
      node.parentElement = this;
      const idx = this.children.indexOf(ref);
      if (idx >= 0) this.children.splice(idx, 0, node);
      else this.children.push(node);
      return node;
    },
    remove() {
      if (this.parentElement) {
        this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
        this.parentElement = null;
      }
    },
    contains(target) {
      if (target === this) return true;
      return this.children.some((c) => c.contains?.(target));
    },
    querySelector(sel) {
      for (const c of this.children) {
        if (sel.startsWith('.') && c.classList?.contains(sel.slice(1))) return c;
        if (sel.startsWith('#') && c.id === sel.slice(1)) return c;
        const hit = c.querySelector?.(sel);
        if (hit) return hit;
      }
      return null;
    },
    ...emitter,
  };
  return el;
}

function makeFakeDoc(win) {
  return {
    defaultView: win,
    activeElement: null,
    createElement(tag) { return makeEl(tag); },
  };
}

test('WA-1 P0-1: windowManager 窄屏彻底清除桌面内联尺寸与 fw-desktop-win', () => {
  const winEmitter = makeEmitter();
  const win = { innerWidth: 375, innerHeight: 812, ...winEmitter };
  const doc = makeFakeDoc(win);
  const el = makeEl('div', { className: 'fd-modal fw-win fw-desktop-win' });
  el.style.setProperty('position', 'fixed');
  el.style.setProperty('left', '120px');
  el.style.setProperty('top', '80px');
  el.style.setProperty('width', '640px');
  el.style.setProperty('height', '410px');
  el.style.setProperty('max-height', '410px');
  el.style.setProperty('max-width', '640px');
  el.style.setProperty('transform', 'translate(10px, 20px)');
  el.ownerDocument = doc;

  const ctrl = attachDesktopWindow({ winId: 'test_wb', winEl: el, win, doc });
  assert.equal(ctrl.isActive(), false, '375px 下桌面窗口管理器必须保持休眠');
  for (const prop of ['position', 'left', 'top', 'width', 'height', 'max-height', 'max-width', 'transform']) {
    assert.equal(el.style.getPropertyValue(prop), '', `移动端必须清除残留内联 ${prop}`);
  }
  assert.equal(el.classList.contains('fw-desktop-win'), false, '移动端必须移除 fw-desktop-win');
  assert.equal(el.classList.contains('fw-win'), false, '移动端必须移除 fw-win');

  // 切到桌面后再切回窄屏，同样清空
  win.innerWidth = 1280;
  win.innerHeight = 800;
  ctrl.refresh();
  assert.equal(ctrl.isActive(), true, '1280px 下应激活桌面模式');
  assert.ok(el.style.getPropertyValue('width'), '桌面模式应写入 width');
  win.innerWidth = 768;
  ctrl.refresh();
  assert.equal(ctrl.isActive(), false, '768px 断点必须退出桌面模式');
  assert.equal(el.style.getPropertyValue('height'), '', '跨回 768px 必须清除 height');
  assert.equal(el.style.getPropertyValue('max-height'), '', '跨回 768px 必须清除 max-height');
  assert.equal(el.style.getPropertyValue('transform'), '', '跨回 768px 必须清除 transform');
  ctrl.destroy();
});

test('WA-2 P0-1: bindMobileKeyboardGuard 严格状态机与 100% 监听器释放', async () => {
  resetActiveGuardCounts();
  const vv = { width: 375, height: 812, offsetTop: 0, ...makeEmitter() };
  const win = { innerWidth: 375, innerHeight: 812, visualViewport: vv, ...makeEmitter() };
  const doc = makeFakeDoc(win);
  const modal = makeEl('div', { className: 'fd-modal' });
  const input = makeEl('input', { type: 'text' });
  modal.appendChild(input);

  const guard = bindMobileKeyboardGuard(modal, { win, doc });
  assert.equal(getActiveGuardCounts().keyboardGuards, 1);

  // 未聚焦且键盘未弹 → 不激活
  assert.equal(modal.classList.contains('fw-kb-open'), false);
  assert.equal(modal.style.getPropertyValue('--fw-vv-height'), '');

  // 键盘收缩但无焦点 → 不激活
  vv.height = 360;
  vv.dispatchEvent({ type: 'resize' });
  assert.equal(modal.classList.contains('fw-kb-open'), false);

  // 聚焦输入 + 键盘收缩 < 85% → 激活
  doc.activeElement = input;
  modal.dispatchEvent({ type: 'focusin', target: input });
  assert.equal(modal.classList.contains('fw-kb-open'), true);
  assert.equal(modal.style.getPropertyValue('--fw-vv-height'), '360px');

  // 视口回弹 >= 88% → 立即复原
  vv.height = 812;
  vv.dispatchEvent({ type: 'resize' });
  assert.equal(modal.classList.contains('fw-kb-open'), false);
  assert.equal(modal.style.getPropertyValue('--fw-vv-height'), '');
  assert.equal(modal.style.getPropertyValue('--fw-vv-top'), '');

  // 再次弹键盘然后失焦 → 120ms 后立即复原
  vv.height = 360;
  vv.dispatchEvent({ type: 'resize' });
  assert.equal(modal.classList.contains('fw-kb-open'), true);
  doc.activeElement = null;
  modal.dispatchEvent({ type: 'focusout' });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(modal.classList.contains('fw-kb-open'), false);
  assert.equal(modal.style.getPropertyValue('--fw-vv-height'), '');

  guard.destroy();
  assert.equal(vv.listenerCount('resize'), 0, 'destroy 必须解绑 visualViewport resize');
  assert.equal(vv.listenerCount('scroll'), 0, 'destroy 必须解绑 visualViewport scroll');
  assert.equal(win.listenerCount('resize'), 0, 'destroy 必须解绑 window resize');
  assert.equal(getActiveGuardCounts().keyboardGuards, 0, '活跃 guard 计数必须归零');
});

test('WA-3 P0-2: 中文 IME 组合态守卫 + 冒泡阻断防酒馆抢键', () => {
  resetActiveGuardCounts();
  const input = makeEl('input', { type: 'text' });
  const received = [];
  const guard = bindSafeTextInput(input, {
    onValue: (val) => received.push(val),
  });

  // 模拟安卓九宫格 / 拼音 IME 序列
  input.dispatchEvent({ type: 'compositionstart' });
  for (const raw of ['j', 'jt', 'jtww']) {
    input.value = raw;
    input.dispatchEvent({ type: 'input', isComposing: true });
  }
  assert.equal(received.length, 0, 'IME 组合态期间严禁同步状态/触发重绘');
  assert.equal(input.value, 'jtww', '组合态期间严禁改写 input.value');

  // 组合结束瞬间精确同步最终中文字符串
  input.value = '橘子';
  input.dispatchEvent({ type: 'compositionend', isComposing: false });
  assert.deepEqual(received, ['橘子'], 'compositionend 必须立即同步最终中文字符串');

  // 按键冒泡阻断（数字 1、2 不得冒泡到酒馆）
  for (const type of ['keydown', 'keyup', 'keypress']) {
    let stopped = false;
    input.dispatchEvent({ type, key: '2', stopPropagation() { stopped = true; } });
    assert.equal(stopped, true, `${type} 必须阻断冒泡防抢键`);
  }
  // Escape 默认放行
  let escStopped = false;
  input.dispatchEvent({ type: 'keydown', key: 'Escape', stopPropagation() { escStopped = true; } });
  assert.equal(escStopped, false, 'keydown Escape 默认放行');

  guard.destroy();

  // 委托版本测试
  const root = makeEl('div');
  const childInput = makeEl('input', { type: 'text' });
  root.appendChild(childInput);
  const compEnded = [];
  const del = attachSafeTextDelegation(root, { onCompositionEnd: (e) => compEnded.push(e.target.value) });
  root.dispatchEvent({ type: 'compositionstart', target: childInput });
  assert.equal(del.isEventComposing({ target: childInput, isComposing: false }), true);
  childInput.value = '喵呜';
  root.dispatchEvent({ type: 'compositionend', target: childInput });
  assert.equal(del.isEventComposing({ target: childInput, isComposing: false }), false);
  assert.deepEqual(compEnded, ['喵呜']);
  del.destroy();
  assert.equal(getActiveGuardCounts().safeTextInputs, 0);
  assert.equal(getActiveGuardCounts().safeTextDelegations, 0);
});

test('WA-4 P0-3 & 性能: 自建镜头闭环 (18+N / 14+N) + 版本号 Memoization + 动态计数', async () => {
  const base = await loadBaseData();
  const gs = { workshop: { version: 1, packs: [], officialOverrides: { daily: {}, storyArc: {} }, disabledIds: { daily: [], storyArc: [] } } };

  const baseDaily = getMergedDailyLexicon(base, gs, { activeOnly: false });
  const baseDailyAgain = getMergedDailyLexicon(base, gs, { activeOnly: false });
  assert.equal(baseDaily, baseDailyAgain, '未变更时必须命中 O(1) 缓存同一对象引用');
  assert.equal(baseDaily.gravityDimensions.length, 18, '基线日常镜头应为 18 维');

  const baseStory = getMergedStoryLexicon(base.storyLexicon, gs, { activeOnly: false });
  const baseStoryAgain = getMergedStoryLexicon(base.storyLexicon, gs, { activeOnly: false });
  assert.equal(baseStory, baseStoryAgain, '未变更时故事链词库必须命中同一引用');
  assert.equal(baseStory.dimensions.length, 14, '基线故事链镜头应为 14 维');

  // 通过编辑器 payload 创建日常镜头（自动补齐 polarity/audience/weight）
  const vBefore = getLexiconRegistryVersion();
  const dailyEd = createEditorState({ kind: 'dailyVector', mode: 'create' }, { lex: { daily: baseDaily, story: baseStory }, gs });
  dailyEd.draft.name = '雨夜侧逆光';
  dailyEd.draft.guide = '从反光水洼切换角色侧脸';
  const dailyPayload = buildEditorPayload(dailyEd, { lex: { daily: baseDaily, story: baseStory }, gs });
  assert.equal(dailyPayload.ok, true);
  assert.equal(dailyPayload.value.polarity, '*');
  assert.equal(dailyPayload.value.audience, 'need_duo');
  assert.equal(dailyPayload.value.weight, 1);

  const r1 = applyWorkshopAction(gs, { type: 'create', kind: 'dailyVector', value: dailyPayload.value });
  assert.equal(r1.ok, true);

  // 通过编辑器 payload 创建故事链镜头维度（V15）
  const storyEd = createEditorState({ kind: 'storyDimension', mode: 'create' }, { lex: { daily: baseDaily, story: baseStory }, gs });
  storyEd.draft.name = '长焦窥视';
  storyEd.draft.phaseAffinity = ['P1', 'P2'];
  const storyPayload = buildEditorPayload(storyEd, { lex: { daily: baseDaily, story: baseStory }, gs });
  assert.equal(storyPayload.ok, true);
  assert.equal(storyPayload.value.id, 'V15');

  const r2 = applyWorkshopAction(gs, { type: 'create', kind: 'storyDimension', value: storyPayload.value });
  assert.equal(r2.ok, true);

  // 也测试自定义 ID（非 F\d{2}）不被 workshopModel 与 prepareData 吞掉
  gs.workshop.packs[0].daily.vectors.push({ id: 'custom_lens_01', name: '呼吸感微抖', guide: '手持微抖贴近主角', weight: 2 });
  const normalizedPack = normalizeFateWeavePack(gs.workshop.packs[0]);
  assert.ok(normalizedPack.daily.vectors.some((v) => v.id === 'custom_lens_01'), '自定义 ID 日常镜头不得被正则吞掉');

  invalidateLexiconCache();
  assert.ok(getLexiconRegistryVersion() > vBefore, 'invalidateLexiconCache 必须递增 registryVersion');

  const mergedDaily = getMergedDailyLexicon(base, gs, { activeOnly: false });
  const mergedStory = getMergedStoryLexicon(base.storyLexicon, gs, { activeOnly: false });
  assert.notEqual(mergedDaily, baseDaily, '失效后必须返回新合并对象');
  assert.equal(mergedDaily.gravityDimensions.length, 20, '日常镜头应为 18 + 2 = 20');
  assert.equal(mergedStory.dimensions.length, 15, '故事链镜头应为 14 + 1 = 15');

  // 确认 prepareData 与 workshopView 渲染动态总数 18+2 与 14+1
  const prep = prepareData({ daily: mergedDaily, story: mergedStory }, gs);
  assert.equal(prep.dailyVectors.length, 20, 'prepareData 不得过滤自定义 ID 日常镜头');
  assert.equal(prep.dimensions.length, 15, 'prepareData 应保留全部 15 个故事链维度');

  const view = createWorkshopView({
    getGlobalSettings: () => gs,
    getChatState: () => ({ blocks: {} }),
    getRuntimeData: () => base,
    getWorkshopLexicon: () => ({ daily: mergedDaily, story: mergedStory }),
  });
  view.getState().track = 'daily';
  view.getState().section = 'vector';
  const dailyHtml = view.render(gs, { blocks: {} }, base);
  assert.match(dailyHtml, /18\+2/, '日常镜头页面必须动态展示 18+2');
  assert.match(dailyHtml, /雨夜侧逆光/, '日常镜头列表必须立即可见新建条目');
  assert.match(dailyHtml, /呼吸感微抖/, '自定义 ID 日常镜头也必须可见');

  view.getState().track = 'story';
  view.getState().section = 'dimensions';
  const storyHtml = view.render(gs, { blocks: {} }, base);
  assert.match(storyHtml, /14\+1/, '故事链镜头页面必须动态展示 14+1');
  assert.match(storyHtml, /长焦窥视/, '故事链镜头列表必须立即可见新建维度 V15');
});

test('WA-5 P0-4: preserveScrollPositions 递归保存并恢复嵌套可滚容器', () => {
  const root = makeEl('div', { className: 'fd-modal' });
  const pane = makeEl('div', { className: 'fd-modal-pane', attrs: { 'data-scroll-key': 'wb-pane' } });
  const nav = makeEl('nav', { className: 'fd-ws-nav', attrs: { 'data-scroll-key': 'ws-nav' } });
  root.appendChild(nav);
  root.appendChild(pane);
  root.scrollTop = 42;
  nav.scrollTop = 180;
  pane.scrollTop = 260;
  pane.scrollLeft = 12;

  preserveScrollPositions(root, () => {
    // 模拟全量重绘把滚动重置为 0
    root.scrollTop = 0;
    nav.scrollTop = 0;
    pane.scrollTop = 0;
    pane.scrollLeft = 0;
  });

  assert.equal(root.scrollTop, 42);
  assert.equal(nav.scrollTop, 180);
  assert.equal(pane.scrollTop, 260);
  assert.equal(pane.scrollLeft, 12);
});

test('WA-6 滑块默认卡点: 百分比 / 吸附 / 点击&双击归位 / 权重锁拦截', () => {
  resetActiveGuardCounts();
  assert.equal(computeRangeTickPercent(20, 0, 100), 20);
  assert.equal(computeRangeTickPercent(100, 85, 140), 27.2727);
  assert.deepEqual(snapRangeValueToDefault(24, 20, 5, 1), { value: 20, snapped: true });
  assert.deepEqual(snapRangeValueToDefault(35, 20, 5, 1), { value: 35, snapped: false });

  const parent = makeEl('div');
  const range = makeEl('input', { type: 'range', attrs: { min: '0', max: '100', step: '5' } });
  range.value = '65';
  range.ownerDocument = { createElement: (t) => makeEl(t) };
  parent.appendChild(range);

  let locked = false;
  let blockedHits = 0;
  let resetVal = null;
  const ctrl = enhanceRangeWithDefaultTick(range, {
    min: 0,
    max: 100,
    step: 5,
    defaultValue: 20,
    unit: '%',
    canEdit: () => !locked,
    onBlocked: () => { blockedHits += 1; },
    onReset: (val) => { resetVal = val; },
  });
  assert.equal(ctrl.tickEl.style.left, '20%');

  // 锁定态拦截点击卡点与双击滑块
  locked = true;
  ctrl.tickEl.dispatchEvent({ type: 'click' });
  range.dispatchEvent({ type: 'dblclick' });
  assert.equal(blockedHits, 2, '锁定态必须拦截卡点点击与滑块双击');
  assert.equal(range.value, '65', '锁定态绝不得改写滑块值');
  assert.equal(resetVal, null);

  // 解锁后点击卡点一键归位 20%
  locked = false;
  ctrl.tickEl.dispatchEvent({ type: 'click' });
  assert.equal(range.value, '20');
  assert.equal(resetVal, 20);

  // 双击滑块也能归位
  range.value = '80';
  resetVal = null;
  range.dispatchEvent({ type: 'dblclick' });
  assert.equal(range.value, '20');
  assert.equal(resetVal, 20);

  ctrl.destroy();
  assert.equal(getActiveGuardCounts().rangeTicks, 0);
});

test('WA-7 性能与布局红线静态审计 + debounce 合并验证', async () => {
  // 1) debounce 合并高频写入为 1 次
  let calls = 0;
  const d = debounce(() => { calls += 1; }, 40);
  for (let i = 0; i < 20; i += 1) d();
  assert.equal(calls, 0);
  await new Promise((r) => setTimeout(r, 70));
  assert.equal(calls, 1, '连续 20 次触发必须防抖合并为 1 次');

  // 2) 全仓源码不得出现监听 characterData: true 的 MutationObserver
  const srcFiles = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')) srcFiles.push(full);
    }
  };
  walk(path.join(ROOT, 'src'));
  srcFiles.push(path.join(ROOT, 'index.js'));
  for (const file of srcFiles) {
    const text = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /characterData\s*:\s*true/, `${path.relative(ROOT, file)} 严禁开启 characterData MutationObserver`);
  }

  // 3) style.css 中任何 position: fixed 声明块严禁出现 bottom: 0 或 inset: 0
  const css = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
  const blocks = css.match(/[^{}]*\{[^{}]*position\s*:\s*fixed[^{}]*\}/g) || [];
  assert.ok(blocks.length > 0);
  for (const blk of blocks) {
    assert.doesNotMatch(blk, /(^|[;{\s])bottom\s*:\s*0(?:\D|$)/, `fixed 块严禁 bottom: 0 -> ${blk.slice(0, 80)}`);
    assert.doesNotMatch(blk, /(^|[;{\s])inset\s*:\s*0(?:\D|$)/, `fixed 块严禁 inset: 0 -> ${blk.slice(0, 80)}`);
  }
});
