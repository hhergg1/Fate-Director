/**
 * Fate & Weave — 插件局部字号缩放管理。
 *
 * 只在 Fate & Weave 全部 UI 根节点上写 `--fw-font-scale`（绝不挂到 html / body）。
 * 桌面端与移动端各自记忆 85%–140% 的倍率（0.05 步进，默认 100%），跨过 768px
 * 断点时自动切到对应端的记忆值，保证「电脑调大、手机仍舒适」。
 */

import { APP_DISPLAY_NAME } from '../constants.js';

export const FONT_SCALE_STORAGE_KEY = 'fw_ui_font_scale_v1';
export const FONT_SCALE_BREAKPOINT = 768;
export const FONT_SCALE_MIN = 0.85;
export const FONT_SCALE_MAX = 1.4;
export const FONT_SCALE_STEP = 0.05;
export const FONT_SCALE_DEFAULT = 1.0;
export const FONT_SCALE_PRESETS = Object.freeze([0.9, 1.0, 1.15, 1.3]);
export const FONT_SCALE_PRESET_META = Object.freeze([
  { value: 0.9, percent: 90, label: '紧凑', hint: '表格/小窗更密' },
  { value: 1.0, percent: 100, label: '标准', hint: '推荐默认' },
  { value: 1.15, percent: 115, label: '舒适', hint: '长文更轻松' },
  { value: 1.3, percent: 130, label: '大字', hint: '备菜或远看' },
]);

/**
 * 字号缩放的唯一白名单：只包含独立大窗口的根节点，绝不包含 html/body。
 *
 * 注意不要加入 `.fd-root` / `.fd-portal-root` 这类被内嵌小 UI 共享的通用类：
 * 楼层胶囊、正文下悬浮条、顶栏气泡、提醒/手牌浮层必须永远保持 100%
 * （style.css 里还有一层 `--fw-font-scale: 1 !important` 的硬锁兜底）。
 */
export const FONT_SCALE_ROOT_SELECTOR = [
  '.fd-drawer-root',
  '.fd-l1-panel',
  '.fd-micro-panel',
  '.fd-modal-backdrop',
  '.fd-workbench-modal',
  '.fd-arc-review-modal',
  '.fd-prompt-inspector',
  '.fd-prompt-inspector-backdrop',
  '.fd-inspector-modal',
  '.fw-win',
  '.fw-win-backdrop',
  '.fw-win-layer',
  '.fw-modal',
  '.fw-panel',
  '.fd-window-root',
  '.fd-ws-editor-overlay',
  '.fd-ws-editor-window',
  '.fd-ws-editor',
].join(', ');

/** 内嵌小 UI 根节点：字号永久锁 100%，不随任何设备倍率缩放。 */
export const FONT_SCALE_COMPACT_LOCK_SELECTOR = [
  '.fw-compact-fixed-ui',
  '.fd-mes-controls',
  '.fd-hand-bubble',
  '.fd-hand-strip',
  '.fd-hand-popover',
  '.fd-nudge-popover',
  '.fd-floating-bar',
  '.fd-floating-minibar',
  '.fd-l2-badge',
  '.fd-l2-popover',
  '.fd-toast',
  '.fd-wand-entry',
  '.fd-l0-wrap',
  '.fd-empty-entry',
].join(', ');

/** 判断某个选择器/类名是否被允许缩放（白名单之外一律视为 100%）。 */
export function isFontScalableRoot(selector) {
  const name = String(selector ?? '').trim();
  if (!name) return false;
  return FONT_SCALE_ROOT_SELECTOR.split(',').some((part) => part.trim() === name);
}

let lastAppliedScale = FONT_SCALE_DEFAULT;

/** 当前已经应用到 UI 根节点的倍率（模板渲染时读取，避免重绘回退成 100%）。 */
export function getAppliedFontScale() {
  return lastAppliedScale;
}

/** 把倍率格式化为 85%–140% 的整数百分比标签。 */
export function formatFontScalePercent(scale) {
  return `${Math.round(normalizeFontScale(scale) * 100)}%`;
}

export function getAppliedFontScalePercent() {
  return formatFontScalePercent(getAppliedFontScale());
}

/** 桌面窗口标题栏共用的紧凑缩放控制（移动端 CSS 隐藏，绝不占据手机标题栏）。 */
export function fontScaleQuickHtml() {
  return `<div class="fw-scale-quick" role="group" aria-label="界面字号缩放" data-no-drag>
    <button type="button" class="fw-scale-btn" data-fw-scale-action="dec" data-no-drag title="缩小界面字号" aria-label="缩小界面字号">A-</button>
    <button type="button" class="fw-scale-btn fw-scale-value" data-fw-scale-action="reset" data-no-drag title="恢复默认 100% 字号" aria-label="恢复默认 100% 字号">${getAppliedFontScalePercent()}</button>
    <button type="button" class="fw-scale-btn" data-fw-scale-action="inc" data-no-drag title="放大界面字号" aria-label="放大界面字号">A+</button>
  </div>`;
}

/** 同步所有已渲染的缩放标签与极限禁用态（不触发任何 UI 重绘）。 */
export function syncFontScaleUi(doc = globalThis.document) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return;
  const scale = getAppliedFontScale();
  const label = formatFontScalePercent(scale);
  try {
    for (const el of doc.querySelectorAll('[data-fw-scale-action]')) {
      const action = el.getAttribute?.('data-fw-scale-action');
      // 顶栏中间的百分比键显示当前值；设置卡里的「恢复默认 100%」保留功能文案。
      if (action === 'reset' && (el.classList?.contains?.('fw-scale-value') || el.closest?.('.fw-scale-quick'))) {
        el.textContent = label;
      }
      if (action === 'preset') {
        const preset = Number(el.getAttribute?.('data-fw-scale-preset'));
        const active = Math.abs(normalizeFontScale(preset) - scale) < 0.001;
        el.classList?.toggle?.('fd-btn-primary', active);
        el.setAttribute?.('aria-pressed', active ? 'true' : 'false');
      }
      const disabled = (action === 'dec' && scale <= FONT_SCALE_MIN) || (action === 'inc' && scale >= FONT_SCALE_MAX);
      if ('disabled' in el) el.disabled = disabled;
      el.setAttribute?.('aria-disabled', disabled ? 'true' : 'false');
    }
    const section = doc.querySelector?.('#fd_font_scale_section');
    if (section) {
      const range = section.querySelector?.('#fd_font_scale_range');
      if (range) range.value = String(Math.round(scale * 100));
      const value = section.querySelector?.('#fd_font_scale_value');
      if (value) value.textContent = label;
    }
  } catch { /* 假 DOM 环境忽略 */ }
}

/** 处理标题栏/设置卡里的缩放按钮点击；返回 true 表示命中并已处理。 */
export function handleFontScaleQuickClick(event, controller) {
  const target = event?.target;
  const el = target?.closest?.('[data-fw-scale-action]');
  if (!el || !controller) return false;
  const action = el.getAttribute?.('data-fw-scale-action');
  if (action === 'dec') controller.adjustScale(-FONT_SCALE_STEP);
  else if (action === 'inc') controller.adjustScale(FONT_SCALE_STEP);
  else if (action === 'reset') controller.resetScale();
  else if (action === 'preset') controller.setScale(Number(el.getAttribute?.('data-fw-scale-preset')));
  return true;
}

/** 缩放设置卡的 HTML（工作台专用，不与标题栏快捷控件重复）。 */
export function fontScaleSettingsCardHtml() {
  const scale = getAppliedFontScale();
  const percent = formatFontScalePercent(scale);
  return `<section class="fd-section-card" id="fd_font_scale_section">
    <div class="fd-section-title">🔤 显示字号（仅作用于本设备）</div>
    <div class="fd-setting-desc" style="margin-bottom:4px;">只缩放 ${APP_DISPLAY_NAME} 自身界面，不影响酒馆全局字号；电脑与手机端独立记忆，跨过 768px 自动切到对应端的倍率。</div>
    <div class="fw-scale-settings-row">
      <button type="button" class="fd-btn fd-mini-chip" data-fw-scale-action="dec" title="缩小界面字号">A-</button>
      <input type="range" id="fd_font_scale_range" class="fw-scale-range" min="${Math.round(FONT_SCALE_MIN * 100)}" max="${Math.round(FONT_SCALE_MAX * 100)}" step="${Math.round(FONT_SCALE_STEP * 100)}" value="${Math.round(scale * 100)}" aria-label="界面字号缩放百分比">
      <button type="button" class="fd-btn fd-mini-chip" data-fw-scale-action="inc" title="放大界面字号">A+</button>
      <strong id="fd_font_scale_value" class="fw-scale-value">${percent}</strong>
      <button type="button" class="fd-btn fd-mini-chip" data-fw-scale-action="reset" title="恢复默认 100%">恢复默认 100%</button>
    </div>
    <div class="fw-scale-presets" role="group" aria-label="字号四档预设">
      ${FONT_SCALE_PRESET_META.map((preset) => `<button type="button" class="fd-btn fd-mini-chip fw-scale-preset-btn${Math.abs(normalizeFontScale(preset.value) - scale) < 0.001 ? ' fd-btn-primary' : ''}" data-fw-scale-action="preset" data-fw-scale-preset="${preset.value}" title="${escapeAttr(preset.hint)}" aria-pressed="${Math.abs(normalizeFontScale(preset.value) - scale) < 0.001 ? 'true' : 'false'}">${preset.percent}% ${escapeAttr(preset.label)}</button>`).join('')}
    </div>
    <div class="fd-muted-note fw-scale-note">范围 85%–140%（5% 步进）· 桌面端与手机端分别记忆，互不影响。</div>
  </section>`;
}

function escapeAttr(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

/** 钳制到 [0.85, 1.40] 并以 0.05 对齐；非法输入回退 1.0。 */
export function normalizeFontScale(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return FONT_SCALE_DEFAULT;
  }
  const n = Number(value);
  if (!Number.isFinite(n)) return FONT_SCALE_DEFAULT;
  const clamped = Math.min(FONT_SCALE_MAX, Math.max(FONT_SCALE_MIN, n));
  return Number((Math.round(clamped / FONT_SCALE_STEP) * FONT_SCALE_STEP).toFixed(2));
}

/** 视口宽度 <=768 归到 mobile，桌面归到 desktop。 */
export function getDeviceProfileKey(viewportWidth) {
  const n = Number(viewportWidth);
  if (!Number.isFinite(n)) return 'desktop';
  return n <= FONT_SCALE_BREAKPOINT ? 'mobile' : 'desktop';
}

/** 兼容旧命名（本模块内部使用）。 */
export function resolveDeviceProfile(viewportWidth) {
  return getDeviceProfileKey(viewportWidth);
}

function profileKeyOf(profile) {
  return profile === 'mobile' ? 'mobile' : 'desktop';
}

function defaultStorage(win) {
  try {
    return win?.localStorage || globalThis.localStorage || null;
  } catch {
    return null;
  }
}

function readMap(storage) {
  try {
    const raw = storage?.getItem?.(FONT_SCALE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** 读取某端记住的倍率；缺省 / 损坏 / 越界均回退 1.0。 */
export function loadFontScale(profile, storage = defaultStorage(globalThis.window)) {
  const key = profileKeyOf(profile);
  const map = readMap(storage);
  if (map[key] === undefined || map[key] === null || map[key] === '') return FONT_SCALE_DEFAULT;
  return normalizeFontScale(map[key]);
}

/** 保存某端倍率并返回规范化后的值；写失败不抛错（仍返回当次有效值）。 */
export function saveFontScale(profile, scale, storage = defaultStorage(globalThis.window)) {
  const key = profileKeyOf(profile);
  const normalized = normalizeFontScale(scale);
  const map = readMap(storage);
  map[key] = normalized;
  try {
    storage?.setItem?.(FONT_SCALE_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // 隐私模式 / 配额满：保持当前会话可用，不阻止调整。
  }
  return normalized;
}

function buildRuntimeStyleText(scale) {
  return `${FONT_SCALE_ROOT_SELECTOR} {
  --fw-font-scale: ${scale};
  --fw-fs-xs: calc(11.5px * var(--fw-font-scale, 1));
  --fw-fs-sm: calc(12.5px * var(--fw-font-scale, 1));
  --fw-fs-md: calc(14px * var(--fw-font-scale, 1));
  --fw-fs-lg: calc(16px * var(--fw-font-scale, 1));
  --fw-fs-xl: calc(18px * var(--fw-font-scale, 1));
}`;
}

/**
 * 给全部 UI 根节点写 `--fw-font-scale`，并挂一份只命中插件根节点的全局样式，
 * 保证后挂载的弹窗 / 浮窗也自动继承；绝不改 html / body。
 */
export function applyFontScaleToRoots(scale, doc = globalThis.document) {
  const normalized = normalizeFontScale(scale);
  lastAppliedScale = normalized;
  if (!doc || typeof doc.querySelectorAll !== 'function') return normalized;
  let roots = [];
  try {
    roots = doc.querySelectorAll(FONT_SCALE_ROOT_SELECTOR);
  } catch {
    roots = [];
  }
  for (const el of roots) {
    if (!el?.style) continue;
    try {
      el.style.setProperty('--fw-font-scale', String(normalized));
    } catch {
      // 忽略个别假 DOM 节点。
    }
  }
  const head = doc.head || doc.documentElement || null;
  if (head && typeof doc.createElement === 'function') {
    try {
      let styleEl = doc.getElementById?.('fw-font-scale-runtime') || null;
      if (!styleEl) {
        styleEl = doc.createElement('style');
        styleEl.id = 'fw-font-scale-runtime';
        head.appendChild(styleEl);
      }
      if ('textContent' in styleEl) styleEl.textContent = buildRuntimeStyleText(normalized);
    } catch {
      // 假 DOM 或不支持 head 的环境仅依赖内联变量。
    }
  }
  syncFontScaleUi(doc);
  return normalized;
}

/**
 * 运行时控制器：读取当前端记忆、监听 768 断点切换、提供 set/adjust/reset。
 */
export function createFontScaleController({
  win = globalThis.window,
  doc = globalThis.document,
  storage = null,
  onScaleChanged = null,
} = {}) {
  const store = storage || defaultStorage(win);
  const readWidth = () => {
    const w = Number(win?.innerWidth) || Number(doc?.documentElement?.clientWidth) || 1024;
    return w;
  };
  let profile = getDeviceProfileKey(readWidth());
  let scale = loadFontScale(profile, store);

  function notify(reason) {
    if (typeof onScaleChanged === 'function') {
      try { onScaleChanged({ profile, scale, reason }); } catch { /* 回调失败不影响字号 */ }
    }
  }

  function apply() {
    scale = applyFontScaleToRoots(scale, doc);
    return scale;
  }

  function syncProfile(reason = 'viewport') {
    const next = getDeviceProfileKey(readWidth());
    if (next === profile) return false;
    profile = next;
    scale = loadFontScale(profile, store);
    apply();
    notify(reason);
    return true;
  }

  function setScale(value, { persist = true } = {}) {
    const normalized = normalizeFontScale(value);
    scale = persist ? saveFontScale(profile, normalized, store) : normalized;
    apply();
    notify('set');
    return scale;
  }

  function adjustScale(delta) {
    const n = Number(delta);
    if (!Number.isFinite(n)) return scale;
    return setScale(scale + n);
  }

  function resetScale() {
    return setScale(FONT_SCALE_DEFAULT);
  }

  const onResize = () => {
    syncProfile('viewport');
  };
  let mql = null;
  const onMediaChange = () => {
    syncProfile('breakpoint');
  };
  if (typeof win?.addEventListener === 'function') win.addEventListener('resize', onResize);
  try {
    if (typeof win?.matchMedia === 'function') {
      mql = win.matchMedia(`(max-width: ${FONT_SCALE_BREAKPOINT}px)`);
      if (typeof mql?.addEventListener === 'function') mql.addEventListener('change', onMediaChange);
    }
  } catch {
    mql = null;
  }
  apply();

  function refresh() {
    syncProfile('viewport');
    apply();
    notify('refresh');
    return scale;
  }

  function destroy() {
    try { win?.removeEventListener?.('resize', onResize); } catch { /* noop */ }
    try { mql?.removeEventListener?.('change', onMediaChange); } catch { /* noop */ }
  }

  return {
    getProfile: () => profile,
    getProfileKey: () => profile,
    getScale: () => scale,
    getBounds: () => ({ min: FONT_SCALE_MIN, max: FONT_SCALE_MAX }),
    setScale,
    adjustScale,
    resetScale,
    refresh,
    syncProfile,
    destroy,
  };
}

export default {
  FONT_SCALE_STORAGE_KEY,
  FONT_SCALE_BREAKPOINT,
  FONT_SCALE_MIN,
  FONT_SCALE_MAX,
  FONT_SCALE_STEP,
  FONT_SCALE_DEFAULT,
  FONT_SCALE_PRESETS,
  FONT_SCALE_PRESET_META,
  FONT_SCALE_ROOT_SELECTOR,
  normalizeFontScale,
  getDeviceProfileKey,
  formatFontScalePercent,
  getAppliedFontScale,
  getAppliedFontScalePercent,
  fontScaleQuickHtml,
  fontScaleSettingsCardHtml,
  handleFontScaleQuickClick,
  syncFontScaleUi,
  loadFontScale,
  saveFontScale,
  applyFontScaleToRoots,
  createFontScaleController,
};
