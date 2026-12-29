/**
 * 第二阶段「定制版安卓体验优化」静态回归：
 *   P4-1 三层 z-index 变量契约与普通弹窗 < 45000 上限
 *   P4-2 全站不得残留旧硬编码高层级（2147483000 / 9990 / 裸 z-index:40 等）
 *   P4-3 JS 层级别名与 CSS 契约对齐
 *   P4-4 移动端悬浮入口：2.5s 静置淡到 0.38、触摸/拖动即时唤醒、仅 opacity/transform 过渡
 *   P4-5 粗指针/窄屏触控热区 >= 44px，且桌面紧凑尺寸不受影响
 *   P4-6 移动输入弹窗安全区 / 软键盘只夹取不落盘
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { WINDOW_LAYER_BASE } from '../src/ui/windowManager.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CSS = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
const FLOATING_JS = fs.readFileSync(path.join(ROOT, 'src/ui/floatingDock.js'), 'utf8');
const WINDOW_JS = fs.readFileSync(path.join(ROOT, 'src/ui/windowManager.js'), 'utf8');
const INSPECTOR_JS = fs.readFileSync(path.join(ROOT, 'src/ui/promptInspectorModal.js'), 'utf8');
const WORKSHOP_JS = fs.readFileSync(path.join(ROOT, 'src/ui/workshopView.js'), 'utf8');

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 取某个精确选择器（后跟 `{`）的首个规则体。 */
function ruleBody(css, selector) {
  const m = css.match(new RegExp(`${esc(selector)}\\s*\\{([^}]*)\\}`, 's'));
  assert.ok(m, `缺少 CSS 规则: ${selector}`);
  return m[1];
}

function declaration(body, prop) {
  const m = body.match(new RegExp(`(?:^|;)\\s*${esc(prop)}\\s*:\\s*([^;]+)`, 's'));
  return m ? m[1].trim() : '';
}

function zIndexOf(css, selector) {
  const value = declaration(ruleBody(css, selector), 'z-index');
  assert.ok(value, `${selector} 缺少 z-index 声明`);
  return value;
}

function cssVars(css) {
  const out = {};
  for (const m of css.matchAll(/--(tt-z-(?:fab|modal|toast)|fd-z-(?:panel|popover|modal|inline)):\s*([^;]+);/g)) {
    if (!(m[1] in out)) out[m[1]] = m[2].trim();
  }
  return out;
}

/** 解析本次三层表达式：var(--tt-z-fab|modal|toast, N) 或 calc(var(--tt-z-modal, N) + M)。 */
function layerValue(expr) {
  let m = expr.match(/^var\(--tt-z-(?:fab|modal|toast),\s*(\d+)\)$/);
  if (m) return Number(m[1]);
  m = expr.match(/^calc\(var\(--tt-z-modal,\s*(\d+)\)\s*\+\s*(\d+)\)$/);
  if (m) return Number(m[1]) + Number(m[2]);
  return NaN;
}

function allJsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...allJsFiles(p));
    else if (/\.(?:m?js)$/.test(entry.name)) out.push(p);
  }
  return out;
}

const FAB = 2500;
const MODAL = 35000;
const TOAST = 51000;
const POPUP_MAX = 45000;
const ZERO_CLASS_POPUPS = [
  '.fd-l1-panel',
  '.fd-l2-popover',
  '.fd-modal-backdrop',
  '.fd-nudge-popover',
  '.fd-hand-popover',
  '.fd-prompt-inspector-backdrop',
  '.fd-prompt-inspector',
];
const FAB_RULES = ['.fd-floating-root', '.fd-floating-orb', '.fd-floating-minibar'];

test('P4-1 三层 z-index 变量：fab 2500 / modal 35000 / toast 51000，普通弹窗全部落在 [35000, 45000)', () => {
  const vars = cssVars(CSS);
  assert.equal(Number(vars['tt-z-fab']), FAB);
  assert.equal(Number(vars['tt-z-modal']), MODAL);
  assert.equal(Number(vars['tt-z-toast']), TOAST);

  // 旧 --fd-z-* 别名仅作兼容层，必须仍指向同一套普通弹窗层级（35000+ 且 < 45000）。
  for (const key of ['fd-z-panel', 'fd-z-popover', 'fd-z-modal']) {
    const n = Number(vars[key]);
    assert.ok(Number.isFinite(n), `别名 --${key} 必须是数字（既有测试会按其数字对齐）`);
    assert.ok(n >= MODAL && n < POPUP_MAX, `--${key}=${n} 必须落在 [35000, 45000)`);
  }
  assert.equal(Number(vars['fd-z-panel']), MODAL + 10, '--fd-z-panel 应与窗口 float 基值 35010 对齐');
  assert.equal(Number(vars['fd-z-inline']), 5, '宿主消息区内联层必须保持 5，避免遮挡宿主 UI');

  for (const sel of FAB_RULES) {
    assert.equal(zIndexOf(CSS, sel), 'var(--tt-z-fab, 2500)', `${sel} 必须使用 L1 悬浮入口层`);
  }

  const popupZ = {};
  for (const sel of ZERO_CLASS_POPUPS) {
    const expr = zIndexOf(CSS, sel);
    const n = layerValue(expr);
    assert.ok(Number.isFinite(n), `${sel} 的 z-index 必须用 calc(var(--tt-z-modal, 35000) + N)：${expr}`);
    assert.ok(n >= MODAL && n < POPUP_MAX, `${sel} 层级 ${n} 必须落在 [35000, 45000)`);
    popupZ[sel] = { expr, n };
  }

  // toast 独占 51000，必须高于所有普通弹窗与遮罩。
  assert.equal(zIndexOf(CSS, '.fd-toast'), 'var(--tt-z-toast, 51000)');
  const maxPopup = Math.max(...Object.values(popupZ).map((x) => x.n));
  assert.ok(TOAST > maxPopup, 'toast 必须高于全部普通弹窗');
  assert.ok(maxPopup < POPUP_MAX, '全部普通弹窗必须 < 45000');

  // 任何普通弹窗都必须能盖住任何 L1 悬浮入口（含桌面窗口栈基值）。
  const maxFab = Math.max(FAB, ...FAB_RULES.map((s) => layerValue(zIndexOf(CSS, s))));
  const minPopup = Math.min(...Object.values(popupZ).map((x) => x.n));
  assert.ok(minPopup > maxFab, `普通弹窗最低层 ${minPopup} 必须高于 L1 最高层 ${maxFab}`);
  // 桌面浮窗基值与 .fd-l1-panel 对齐（既有 v1.5.1 契约），popover / 遮罩 / 检查器均高于浮窗栈上限。
  assert.ok(minPopup >= WINDOW_LAYER_BASE.float, '最小弹窗层不得低于桌面浮窗基值');
  assert.ok(layerValue(zIndexOf(CSS, '.fd-l2-popover')) > WINDOW_LAYER_BASE.float + 4, 'popover 必须高于桌面浮窗栈上限');
});

test('P4-2 全站审计：CSS / JS 不得残留 2147483000、9990 旧层或裸 z-index:40 弹窗', () => {
  assert.ok(!CSS.includes('2147483000'), 'style.css 不得残留旧 toast 硬编码 2147483000');
  assert.ok(!/--fd-z-(?:panel|popover|modal):\s*(?:9990|9995|9998)\b/.test(CSS), '不得残留 9990/9995/9998 旧层级');

  // 其余数字 z-index 只允许是组件内部局部堆叠（刻度、滑轨、角标、绝对定位覆盖层），必须 < 100。
  const localZ = [...CSS.matchAll(/z-index:\s*(\d+)\s*;/g)].map((m) => Number(m[1]));
  assert.ok(localZ.length > 0);
  assert.ok(localZ.every((n) => n < 100), `存在疑似顶层硬编码 z-index: ${localZ.filter((n) => n >= 100).join(', ')}`);

  // 旧 9990/10000/10020 窗口层不得残留。
  assert.ok(!/float:\s*9990|workbench:\s*10000|editor:\s*10020/.test(WINDOW_JS), 'windowManager 不得残留旧桌面层');
  assert.ok(!/var\(--fd-z-modal\)\s*\+\s*1/.test(INSPECTOR_JS), 'promptInspector 不得再依赖旧 --fd-z-modal 别名');
  assert.ok(!WORKSHOP_JS.includes('z-index:40;'), 'workshop 词库预览不得残留 z-index:40');
  assert.ok(WORKSHOP_JS.includes('z-index:calc(var(--tt-z-modal, 35000) + 20);'), 'workshop 词库预览应使用 L2 表达式');

  // 扫描 src 与入口 index.js：JS 模板里出现的数字 z-index 只能是局部小层。
  const files = [...allJsFiles(path.join(ROOT, 'src')), path.join(ROOT, 'index.js')];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/z-index:\s*(\d+)\s*;/g)) {
      assert.ok(Number(m[1]) < 100, `${path.relative(ROOT, file)} 残留硬编码 z-index:${m[1]}`);
    }
    assert.ok(!text.includes('2147483000'), `${path.relative(ROOT, file)} 残留旧 toast 硬编码`);
  }
});

test('P4-3 JS 层级与 CSS 契约对齐：窗口栈、检查器面板', () => {
  assert.deepEqual(
    { float: WINDOW_LAYER_BASE.float, workbench: WINDOW_LAYER_BASE.workbench, editor: WINDOW_LAYER_BASE.editor },
    { float: 35010, workbench: 35040, editor: 35060 },
  );
  assert.equal(WINDOW_LAYER_BASE.float, MODAL + 10);
  assert.ok(WINDOW_LAYER_BASE.float + 4 < MODAL + 20, '桌面浮窗实际栈上限必须低于 popover');
  assert.ok(WINDOW_LAYER_BASE.workbench < WINDOW_LAYER_BASE.editor, '编辑器必须始终高于工作台');
  assert.ok(WINDOW_LAYER_BASE.editor + 19 < POPUP_MAX, '编辑器栈上限必须 < 45000');
  assert.ok(TOAST > WINDOW_LAYER_BASE.editor + 19, 'toast 必须高于所有桌面浮窗');

  const inspectorZ = INSPECTOR_JS.match(/panelEl\.style\.zIndex\s*=\s*'([^']+)'/)?.[1];
  assert.equal(inspectorZ, 'calc(var(--tt-z-modal, 35000) + 31)');
  assert.ok(layerValue(inspectorZ) > layerValue(zIndexOf(CSS, '.fd-prompt-inspector-backdrop')), '检查器面板需高于自己的遮罩');
});

test('P4-4 移动端悬浮入口：静置 2.5s 淡至 0.38、触摸/拖动即唤醒、仅 opacity/transform 过渡', () => {
  assert.equal(declaration(ruleBody(CSS, '.fd-floating-root.fd-floating-idle'), 'opacity'), '0.38');
  assert.equal(declaration(ruleBody(CSS, '.fd-floating-orb.fd-orb-idle'), 'opacity'), '0.38');
  assert.match(FLOATING_JS, /function scheduleIdleFade\([\s\S]*?\},\s*2500\);/);
  assert.ok(FLOATING_JS.includes("rootEl?.classList.remove('fd-floating-idle')"));
  assert.ok(FLOATING_JS.includes("orbEl?.classList.remove('fd-orb-idle')"));
  // 根容器任意触摸 / 指针按下都唤醒（含展开条内的按钮）。
  assert.match(FLOATING_JS, /rootEl\.addEventListener\('pointerdown',\s*wake/);
  assert.match(FLOATING_JS, /rootEl\.addEventListener\('touchstart',\s*wake/);
  // 拖拽结束/取消后重新开始静置计时。
  assert.match(FLOATING_JS, /function finishDrag\(\)[\s\S]*?scheduleIdleFade\(\);/);
  assert.match(FLOATING_JS, /function onPointerCancel\(\)[\s\S]*?scheduleIdleFade\(\);/);

  // 根容器 / 小球 / 吸附动画只平滑 opacity 或 transform，不过渡 left/top。
  for (const sel of ['.fd-floating-root', '.fd-floating-orb', '.fd-floating-minibar']) {
    const transition = declaration(ruleBody(CSS, sel), 'transition');
    assert.ok(transition === '' || /^(?:opacity|transform)\b/.test(transition), `${sel} transition 只能作用于 opacity/transform：${transition}`);
    assert.ok(!/\b(?:left|top|right|bottom)\b/.test(transition), `${sel} 不得过渡 left/top`);
  }
  assert.equal(declaration(ruleBody(CSS, '.fd-floating-root.fd-floating-snap'), 'transition'), 'transform 180ms ease, opacity 240ms ease');
  assert.ok(FLOATING_JS.includes('rootEl.animate('), '吸附回弹应使用一次性 WAAPI transform 动画');
  assert.ok(!/transition:\s*left/.test(CSS), 'style.css 不得存在 left 过渡');

  // 性能红线：悬浮入口不得引入全局 MutationObserver / 短周期 setInterval / backdrop-filter / 无限动画。
  assert.ok(!/MutationObserver/.test(FLOATING_JS));
  assert.ok(!/setInterval\s*\(/.test(FLOATING_JS));
  assert.ok(!/backdrop-filter/.test(ruleBody(CSS, '.fd-floating-root') + ruleBody(CSS, '.fd-floating-orb') + ruleBody(CSS, '.fd-floating-minibar')));
  assert.ok(!/infinite/.test(ruleBody(CSS, '.fd-floating-minibar') + ruleBody(CSS, '.fd-floating-orb')));
});

test('P4-5 触控热区：粗指针/窄屏下 icon / chip / stepper >= 44px，桌面紧凑布局不变', () => {
  const marker = '@media (max-width: 680px), (pointer: coarse)';
  const start = CSS.lastIndexOf(marker);
  assert.ok(start > CSS.indexOf('.fd-stepper-btn {'), '粗指针媒体查询必须位于基础紧凑规则之后以正确覆盖');
  // 只截取该媒体查询自身的平衡大括号块；后续可能还有其它 @media 规则。
  const open = CSS.indexOf('{', start);
  let depth = 0;
  let end = -1;
  for (let i = open; i < CSS.length; i += 1) {
    if (CSS[i] === '{') depth += 1;
    else if (CSS[i] === '}') {
      depth -= 1;
      if (depth === 0) { end = i; break; }
    }
  }
  assert.ok(open > start && end > open, '粗指针媒体查询应有完整的规则块');
  const coarseBlock = CSS.slice(open, end + 1);

  const iconBase = ruleBody(CSS, '.fd-icon-btn');
  const chipBase = ruleBody(CSS, '.fd-preset-chip');
  const stepperBase = ruleBody(CSS, '.fd-stepper-btn');
  assert.equal(declaration(iconBase, 'min-width'), '24px', '桌面 .fd-icon-btn 紧凑宽度应保持 24px');
  assert.equal(declaration(iconBase, 'min-height'), '24px', '桌面 .fd-icon-btn 紧凑高度应保持 24px');
  assert.equal(declaration(chipBase, 'min-height'), '25px', '桌面 .fd-preset-chip 高度应保持 25px');
  assert.equal(declaration(stepperBase, 'width'), '24px', '桌面 .fd-stepper-btn 宽度应保持 24px');

  const rules = [...coarseBlock.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1], body: m[2] }));
  const findRule = (cls) => rules.find((r) => r.selector.includes(cls) && r.body.includes('min-height'));
  const iconRule = findRule('.fd-icon-btn');
  assert.ok(iconRule, '粗指针媒体查询缺少 .fd-icon-btn 热区规则');
  assert.equal(declaration(iconRule.body, 'min-height'), '44px');
  assert.equal(declaration(iconRule.body, 'min-width'), '44px');

  const chipRule = findRule('.fd-preset-chip');
  assert.ok(chipRule, '粗指针媒体查询缺少 .fd-preset-chip 热区规则');
  assert.equal(declaration(chipRule.body, 'min-height'), '44px');

  const stepperRule = findRule('.fd-stepper-btn');
  assert.ok(stepperRule, '粗指针媒体查询缺少 .fd-stepper-btn 热区规则');
  assert.equal(declaration(stepperRule.body, 'min-width'), '44px');
  assert.equal(declaration(stepperRule.body, 'min-height'), '44px');

  // 手牌头部 30px 小按钮在触摸态回升到 44px。
  const handHead = rules.find((r) => r.selector.includes('.fd-hand-head-actions .fd-icon-btn'));
  assert.ok(handHead);
  assert.equal(declaration(handHead.body, 'width'), '44px');
  assert.equal(declaration(handHead.body, 'height'), '44px');

  // 新增样式不得引入 backdrop-filter / 无限动画 / 新定位层。
  assert.ok(!/backdrop-filter|infinite|position:\s*fixed|bottom:\s*0|inset:\s*0/.test(coarseBlock));
});

test('P4-6 移动输入弹窗：100dvh / safe-area 安全区，软键盘只夹取不写回存储', () => {
  // 既有 100dvh 与键盘避让规则保留。
  assert.match(CSS, /max-height:\s*calc\(100dvh - 16px\)/);
  assert.match(CSS, /\.fw-kb-open\s*\{[\s\S]*?--fw-vv-height,\s*100dvh/);
  // 新增底部 safe-area 内边距（只写 padding，不改固定定位）。
  assert.match(CSS, /padding-bottom:\s*max\(8px,\s*env\(safe-area-inset-bottom,\s*0px\)\)/);

  // 手牌输入框与滚动容器保持可滚动、不横向溢出。
  const focusInput = ruleBody(CSS, '.fd-hand-focus-input');
  assert.equal(declaration(focusInput, 'width'), '100%');
  assert.equal(declaration(focusInput, 'min-height'), '52px');
  assert.match(ruleBody(CSS, '.fd-hand-body'), /overflow-y:\s*auto/);
  assert.match(CSS, /@media \(max-width: 680px\), \(pointer: coarse\)[\s\S]*\.fd-hand-popover/);

  // 拖拽夹取使用 visualViewport 安全区。
  assert.match(FLOATING_JS, /window\.visualViewport/);
  assert.match(FLOATING_JS, /Number\(vv\?\.height\)\s*\|\|\s*window\.innerHeight/);
  // 软键盘压矮视口时，松手只按存储位置夹取显示，不写回 gs.floatingPos。
  const keyboardGuard = FLOATING_JS.match(/function isSoftwareKeyboardOpen\(\)[\s\S]*?\n\}/)?.[0];
  assert.ok(keyboardGuard, '缺少 isSoftwareKeyboardOpen 判定');
  assert.ok(keyboardGuard.includes('isEditableFocused()'), 'resize 模式下需用焦点态识别软键盘');
  assert.match(keyboardGuard, /layoutHeight - visualHeight > 120/);
  assert.match(FLOATING_JS, /function isEditableFocused\(\)[\s\S]*?isContentEditable/);
  assert.match(FLOATING_JS, /else if \(isSoftwareKeyboardOpen\(\)\)\s*\{[\s\S]*?positionRoot\(\{ snap: true \}\);\s*\}\s*else\s*\{/);
  const keyboardBranch = FLOATING_JS.match(/else if \(isSoftwareKeyboardOpen\(\)\)\s*\{([\s\S]*?)\}\s*else\s*\{/)?.[1] || '';
  assert.ok(!keyboardBranch.includes('gs.floatingPos'), '软键盘分支不得写入 gs.floatingPos');
  assert.ok(!keyboardBranch.includes('saveGlobalSettings'), '软键盘分支不得落盘');
  // 正常（无键盘）分支仍然持久化最近左右边缘。
  assert.match(FLOATING_JS, /const pos = resolveFloatingPosFromPoint\(\{[\s\S]*?gs\.floatingPos = normalizeFloatingPos/);
  assert.match(FLOATING_JS, /saveGlobalSettings\(host\)/);
});
