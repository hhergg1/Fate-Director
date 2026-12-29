/**
 * 通用 DOM 小工具：HTML 转义、按钮异步锁、Esc 关闭与焦点还原。
 *
 * 本模块不在顶层访问 window/document，浏览器与 Node（测试注入最小 document 桩）均可安全导入。
 */
import { recordDiagnostic } from '../core/diagnostics.js';

/** 取当前文档对象；无 document 环境（如 Node 测试）返回 null。 */
function getDoc() {
  return globalThis.document || null;
}

/**
 * 解析 `.mes[mesid]` 的真实楼层号：空串 / 非数字 / 负数一律视为无效。
 * 注意绝不能直接 Number(raw)：Number('') === 0 会让酒馆隐藏模板
 * `#message_template > .mes[mesid=""]` 冒充第 0 楼。
 *
 * @param {Element} el
 * @returns {number} 合法楼层号，无效返回 -1
 */
function parseMesId(el) {
  const raw = el?.getAttribute?.('mesid');
  if (raw === null || raw === undefined) return -1;
  const trimmed = String(raw).trim();
  if (trimmed === '' || !/^\d+$/.test(trimmed)) return -1;
  const id = Number(trimmed);
  return Number.isInteger(id) && id >= 0 ? id : -1;
}

/** 取聊天容器 #chat（文档缺失时返回 null）。 */
function getChatContainer() {
  const doc = getDoc();
  if (!doc) return null;
  return typeof doc.getElementById === 'function'
    ? doc.getElementById('chat')
    : doc.querySelector?.('#chat') || null;
}

/**
 * 定位聊天区最新消息：只认 #chat 内、mesid 为非空数字的 .mes。
 *
 * 零缓存、零状态：在 #chat 存在时从最后一个子节点沿 previousElementSibling
 * 倒序查找，命中即返回（正常聊天倒数第一个节点就是最新消息，天然 O(1)，
 * 永不陈旧、永不锁死在 #message_template）。
 *
 * 仅在无 #chat 的宿主（单元测试）回退全文档扫描，并显式排除隐藏模板及其后代。
 *
 * @returns {{ el: Element, id: number } | null}
 */
export function findLatestChatMessage() {
  if (!getDoc()) return null;
  const chatEl = getChatContainer();
  if (chatEl) {
    for (let node = chatEl.lastElementChild; node; node = node.previousElementSibling) {
      if (!node.classList?.contains('mes')) continue;
      const id = parseMesId(node);
      if (id >= 0) return { el: node, id };
    }
    return null;
  }

  let bestEl = null;
  let bestId = -1;
  for (const el of getDoc().querySelectorAll('.mes[mesid]')) {
    if (el.closest?.('#message_template')) continue;
    const id = parseMesId(el);
    if (id < 0 || id <= bestId) continue;
    bestId = id;
    bestEl = el;
  }
  return bestEl ? { el: bestEl, id: bestId } : null;
}

/**
 * 楼层是否处于可见状态：只做零副作用的轻量判断，绝不触发重排。
 * 兼容酒馆常用的 hidden 属性、行内 display:none 与 displayNone 类。
 *
 * @param {Element} el
 * @returns {boolean}
 */
export function isVisibleChatMessage(el) {
  if (!el) return false;
  if (el.hidden === true) return false;
  if (el.classList?.contains?.('displayNone')) return false;
  const style = String(el.getAttribute?.('style') || '');
  if (/(?:^|;)\s*display\s*:\s*none\b/i.test(style)) return false;
  return true;
}

/**
 * 定位最新一条「可见 AI 楼层」：严格排除 is_user="true" 与 is_system="true"。
 *
 * 这是楼层胶囊唯一合法的挂载目标。用户刚发送消息或中途停止生成时，
 * #chat 末尾可能是 User / 系统楼层，此时必须停留在上一条 AI 楼层，
 * 绝不允许把交互条迁移到 User 消息上。
 *
 * @returns {{ el: Element, id: number } | null}
 */
export function findLatestAiMessageEl() {
  if (!getDoc()) return null;
  const chatEl = getChatContainer();
  if (!chatEl) return null;
  for (let node = chatEl.lastElementChild; node; node = node.previousElementSibling) {
    if (!node.classList?.contains('mes')) continue;
    const id = parseMesId(node);
    if (id < 0) continue;
    if (node.getAttribute?.('is_user') !== 'false') continue;
    if (node.getAttribute?.('is_system') === 'true') continue;
    if (!isVisibleChatMessage(node)) continue;
    return { el: node, id };
  }
  return null;
}

/**
 * 按楼层号查找真实消息节点：优先 #chat，且显式拒绝 #message_template 内节点。
 *
 * @param {number|string} msgId
 * @returns {Element | null}
 */
export function findChatMessageById(msgId) {
  if (!getDoc()) return null;
  const id = Number(msgId);
  if (!Number.isInteger(id) || id < 0) return null;
  const chatEl = getChatContainer();
  const scope = chatEl || getDoc();
  for (const el of scope.querySelectorAll(`.mes[mesid="${id}"]`)) {
    if (el.closest?.('#message_template')) continue;
    return el;
  }
  return null;
}

/**
 * 转义 HTML 文本 / 属性值，可安全用于属性注入场景。
 * 处理 null / undefined（返回空串），并按 & 优先的顺序转义。
 *
 * @param {unknown} str 待转义内容
 * @returns {string}
 */
export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 显示一条轻量 Toast：fixed 定位只用 top，绝不写 bottom / inset。
 * 同一时间只保留一条，旧节点立即移除。
 *
 * @param {unknown} text
 * @param {{ duration?: number }} [opts]
 * @returns {Element | null}
 */
export function showToastMessage(text, { duration = 2000 } = {}) {
  const doc = getDoc();
  if (!doc?.body || !text) return null;
  doc.querySelectorAll?.('.fd-toast')?.forEach?.((node) => node.remove());
  const node = doc.createElement('div');
  node.className = 'fd-toast';
  node.setAttribute('role', 'status');
  node.textContent = String(text);
  doc.body.appendChild(node);
  setTimeout(() => node.remove?.(), Math.max(400, Number(duration) || 2000));
  return node;
}

/**
 * 渲染统一样式的状态胶囊（6px 语义圆点由 CSS ::before 提供）。
 * tone 只接受 ok / warn / err / muted，未知值一律降级为 muted。
 *
 * @param {{ tone?: 'ok'|'warn'|'err'|'muted', text?: unknown }} [opts]
 * @returns {string} 规范 HTML 片段（文案已转义）
 */
export function renderStatusPill({ tone, text } = {}) {
  const safeTone = tone === 'ok' || tone === 'warn' || tone === 'err' ? tone : 'muted';
  return `<span class="fd-status-pill fd-pill-${safeTone}">${escapeHtml(text)}</span>`;
}

/**
 * 渲染作用域徽章：标明配置属于「当前聊天」还是「全局默认」。
 *
 * @param {unknown} scope 作用域文案（如 '当前聊天' / '全局默认'）
 * @returns {string} 规范 HTML 片段
 */
export function renderScopeBadge(scope) {
  const text = String(scope ?? '').trim();
  if (!text) return '';
  return `<span class="fd-scope-badge">${escapeHtml(text)}</span>`;
}

/**
 * 渲染分段控制器（替代原生 select 的按钮组）。
 *
 * 每个选项输出一枚 `<button type="button" class="fd-segmented-item">`，
 * 激活项附加 `fd-active` 与 `aria-pressed="true"`；调用方用 attrName 指定的
 * data 属性统一事件委托，例如 attrName='data-fd-strength' → `[data-fd-strength="gentle"]`。
 *
 * @param {{
 *   name?: string,
 *   value?: unknown,
 *   options?: Array<string|{ value?: unknown, id?: unknown, label?: unknown, dot?: boolean, disabled?: boolean }>,
 *   attrName?: string,
 *   size?: 'sm'|'md',
 *   block?: boolean
 * }} [opts]
 * @returns {string} 规范 HTML 片段（全部文案与属性值已转义）
 */
export function renderSegmented({ name, value, options, attrName, size, block } = {}) {
  const list = Array.isArray(options) ? options : [];
  const attr = String(attrName || 'data-fd-seg');
  const current = value === null || value === undefined ? '' : String(value);
  const items = list.map((option) => {
    const opt = option !== null && typeof option === 'object' ? option : { value: option, label: option };
    const rawValue = opt.value ?? opt.id ?? opt.label ?? '';
    const optValue = String(rawValue);
    const active = optValue === current;
    const label = opt.label ?? optValue;
    const dot = opt.dot ? '<span class="fd-segmented-dot"></span>' : '';
    const disabled = opt.disabled ? ' disabled' : '';
    return `<button type="button" class="fd-segmented-item${active ? ' fd-active' : ''}" ${attr}="${escapeHtml(optValue)}" aria-pressed="${active ? 'true' : 'false'}"${disabled}>${escapeHtml(label)}${dot}</button>`;
  }).join('');
  const classes = ['fd-segmented'];
  if (size === 'sm') classes.push('fd-segmented-sm');
  if (block) classes.push('fd-segmented-block');
  return `<div class="${classes.join(' ')}" data-fd-segmented="${escapeHtml(name ?? '')}" role="group">${items}</div>`;
}

/**
 * 渲染设定行：左侧主标题 + 一句浅色副说明（+ 可选作用域徽章），右侧控件。
 * controlHtml 是调用方用受信任模板拼好的片段，本函数只负责版式，不再转义。
 *
 * @param {{ title?: unknown, desc?: unknown, controlHtml?: string, scope?: unknown }} [opts]
 * @returns {string} 规范 HTML 片段
 */
export function renderSettingRow({ title, desc, controlHtml, scope } = {}) {
  const descHtml = desc === null || desc === undefined || String(desc).trim() === ''
    ? ''
    : `<div class="fd-setting-desc">${escapeHtml(desc)}</div>`;
  return `<div class="fd-setting-row"><div class="fd-setting-main"><div class="fd-setting-title">${escapeHtml(title)}${renderScopeBadge(scope)}</div>${descHtml}</div><div class="fd-setting-control">${controlHtml ?? ''}</div></div>`;
}

/**
 * 按钮防连点锁：同一按钮在异步任务完成前拒绝第二次调用。
 * 已持锁时返回 undefined；否则禁用按钮、可选替换文案，任务结束后还原。
 * 任务抛错时按原样向上传递（不吞错、不包装）。
 *
 * @param {HTMLElement|null} btnEl 按钮元素，可为空
 * @param {() => unknown | Promise<unknown>} asyncFn 真正要执行的异步任务
 * @param {string} [loadingText] 执行期间显示的文案
 * @returns {Promise<unknown>}
 */
export async function withButtonLock(btnEl, asyncFn, loadingText) {
  if (!btnEl) return asyncFn();

  const dataset = btnEl.dataset || (btnEl.dataset = {});
  if (dataset.fdBusy === '1') return undefined;

  const prevDisabled = btnEl.disabled;
  const prevText = btnEl.textContent;

  btnEl.disabled = true;
  dataset.fdBusy = '1';
  if (loadingText !== undefined && loadingText !== null) {
    btnEl.textContent = String(loadingText);
  }

  try {
    return await asyncFn();
  } finally {
    // 元素已从文档移除时不再回写，避免操作已销毁的节点。
    if (btnEl.isConnected) {
      btnEl.disabled = prevDisabled;
      btnEl.textContent = prevText;
    }
    delete dataset.fdBusy;
  }
}

/**
 * 全局弹层 Escape 栈。所有悬浮层/模态共用 document 捕获阶段的**唯一**监听：
 * 只通知栈顶并消费该事件，避免先注册的底层弹层抢先关闭。
 */
const escapeLayers = [];
let escapeListenerBound = false;
let escapeListenerDoc = null;
const handledEscapeEvents = new WeakSet();

function onGlobalEscapeKeyDown(ev) {
  if (!ev) return;
  if (ev.isComposing || ev.keyCode === 229) return;
  const isEscape = ev.key === 'Escape' || ev.keyCode === 27;
  if (!isEscape || handledEscapeEvents.has(ev)) return;
  const top = escapeLayers[escapeLayers.length - 1];
  if (!top) return;
  handledEscapeEvents.add(ev);
  // 先出栈再关闭：若关闭回调重入或抛错，下一次 Escape 也不会永久卡死在这一层。
  escapeLayers.pop();
  if (typeof ev.preventDefault === 'function') ev.preventDefault();
  if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
  if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
  try {
    top.onClose?.();
  } catch (err) {
    recordDiagnostic({
      scope: 'dom.escapeStack.close',
      level: 'error',
      code: 'ESCAPE_LAYER_CLOSE_FAILED',
      message: err?.message || 'Escape 关闭弹层失败',
    });
  }
  syncEscapeGlobalListener();
}

function syncEscapeGlobalListener() {
  const doc = getDoc();
  if (!doc || typeof doc.addEventListener !== 'function') return;
  const shouldBind = escapeLayers.length > 0;
  // 文档上下文发生变化（例如窗口重建或测试中的新 document）时，把唯一的捕获监听迁到新文档，
  // 避免旧的 escapeListenerBound 把 Escape 永久留在已卸载的 document 上。
  if (escapeListenerBound && escapeListenerDoc !== doc) {
    try { escapeListenerDoc?.removeEventListener?.('keydown', onGlobalEscapeKeyDown, true); } catch { /* noop */ }
    escapeListenerBound = false;
    escapeListenerDoc = null;
  }
  if (shouldBind && !escapeListenerBound) {
    doc.addEventListener('keydown', onGlobalEscapeKeyDown, true);
    escapeListenerBound = true;
    escapeListenerDoc = doc;
  } else if (!shouldBind && escapeListenerBound) {
    (escapeListenerDoc || doc).removeEventListener?.('keydown', onGlobalEscapeKeyDown, true);
    escapeListenerBound = false;
    escapeListenerDoc = null;
  }
}

/**
 * 将一个弹层压入全局 LIFO Escape 栈（同 id 已存在时移到栈顶）。
 * 返回幂等出栈函数；关闭弹层时调用即可。
 *
 * @param {string} id 弹层唯一标识
 * @param {() => void} onClose 仅当该层位于栈顶时由 Escape 触发
 * @returns {() => void}
 */
export function registerEscapeLayer(id, onClose) {
  if (typeof id !== 'string' || !id || typeof onClose !== 'function') return () => {};
  const existing = escapeLayers.findIndex((layer) => layer.id === id);
  if (existing >= 0) escapeLayers.splice(existing, 1);
  let active = true;
  const entry = {
    id,
    onClose: () => {
      if (!active) return;
      onClose();
    },
  };
  escapeLayers.push(entry);
  syncEscapeGlobalListener();
  return function unregisterEscapeLayer() {
    if (!active) return;
    active = false;
    const idx = escapeLayers.indexOf(entry);
    if (idx >= 0) escapeLayers.splice(idx, 1);
    syncEscapeGlobalListener();
  };
}

/** 将已打开的弹层重新移到栈顶（嵌套选择器再次打开时使用）。 */
export function moveEscapeLayerToTop(id) {
  const idx = escapeLayers.findIndex((layer) => layer.id === id);
  if (idx < 0 || idx === escapeLayers.length - 1) return false;
  const [entry] = escapeLayers.splice(idx, 1);
  escapeLayers.push(entry);
  return true;
}

/** 当前是否存在任何已压栈的插件弹层（供全局快捷键门控使用）。 */
export function isAnyEscapeLayerOpen() {
  return escapeLayers.length > 0;
}

/** 仅供测试读取当前栈顶 id。 */
export function getTopEscapeLayerId() {
  return escapeLayers.length ? escapeLayers[escapeLayers.length - 1].id : null;
}

/**
 * 兼容旧调用：绑定「Esc 关闭」。底层实际复用全局 LIFO 栈，不再新增 document
 * 监听；返回幂等的解绑函数。新代码请直接使用 registerEscapeLayer。
 *
 * @param {() => boolean} isOpenFn 当前是否处于打开状态
 * @param {() => void} closeFn 关闭动作
 * @returns {() => void} 解绑函数
 */
export function bindEscapeToClose(isOpenFn, closeFn) {
  if (typeof isOpenFn !== 'function' || typeof closeFn !== 'function') return () => {};
  const doc = getDoc();
  let previousFocus = doc?.activeElement || null;
  let disposed = false;
  const isOpen = () => {
    try {
      return Boolean(isOpenFn());
    } catch (err) {
      recordDiagnostic({ scope: 'dom.bindEscapeToClose.isOpen', level: 'debug', code: 'IS_OPEN_THREW', message: err?.message || 'isOpen 判定失败' });
      return false;
    }
  };
  const layerId = `legacy-escape-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  let unregister = () => {};
  if (doc && isOpen()) {
    unregister = registerEscapeLayer(layerId, () => {
      if (disposed || !isOpen()) return;
      const focusTarget = previousFocus;
      previousFocus = null;
      try {
        closeFn();
      } finally {
        restoreFocusSafely(focusTarget, 'dom.bindEscapeToClose.focusRestore');
      }
    });
  }
  return function unsubscribe() {
    if (disposed) return;
    disposed = true;
    previousFocus = null;
    unregister();
  };
}

function isElementVisible(el) {
  if (!el) return false;
  if (el.hidden === true) return false;
  if (typeof el.getAttribute === 'function' && el.getAttribute('aria-hidden') === 'true') return false;
  const cs = globalThis.getComputedStyle?.(el);
  if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
  if (typeof el.getBoundingClientRect === 'function') {
    const rect = el.getBoundingClientRect();
    // 假 DOM（无布局）返回全 0；此时仅依据 hidden/style 判断，便于单测。
    if (rect && (rect.width > 0 || rect.height > 0)) return true;
    if (el.ownerDocument?.defaultView && typeof el.offsetParent !== 'undefined') return el.offsetParent !== null;
  }
  return true;
}

function restoreFocusSafely(el, scope) {
  if (!el || !el.isConnected || typeof el.focus !== 'function') return;
  if (el.hidden === true) return;
  const cs = globalThis.getComputedStyle?.(el);
  if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return;
  try {
    el.focus({ preventScroll: true });
  } catch (err) {
    try { el.focus(); } catch (err2) {
      recordDiagnostic({ scope, level: 'debug', code: 'FOCUS_RESTORE_FAILED', message: err2?.message || '焦点还原失败' });
    }
  }
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
  '[contenteditable=""]',
].join(',');

/**
 * 创建模态焦点陷阱：补齐 dialog 语义、打开时聚焦首控件、Tab/Shift+Tab
 * 在可见可聚焦控件间闭环，关闭后把监听全部解除并把焦点还给触发元素。
 *
 * @param {Element} modalEl 弹窗容器
 * @param {{ restoreFocusEl?: Element|null, label?: string, container?: () => Element|null }} [options]
 * @returns {{ activate: () => void, deactivate: () => void, isActive: () => boolean, refresh: () => void }}
 */
export function createFocusTrap(modalEl, options = {}) {
  let active = false;
  const docRef = modalEl?.ownerDocument || getDoc();
  const getContainer = () => {
    if (typeof options.container === 'function') {
      try {
        const current = options.container();
        if (current) return current;
      } catch (err) {
        // 容器查询失败时退回初始节点。
      }
    }
    return modalEl;
  };
  let restoreFocusEl = options.restoreFocusEl || docRef?.activeElement || null;
  const getFocusable = () => {
    const container = getContainer();
    if (!container || typeof container.querySelectorAll !== 'function') return [];
    return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter((el) => {
      if (el.disabled || el.getAttribute?.('aria-disabled') === 'true') return false;
      const tabindex = el.getAttribute?.('tabindex');
      if (tabindex !== null && tabindex !== undefined && Number(tabindex) < 0) return false;
      return isElementVisible(el);
    });
  };
  const focusFirst = () => {
    const container = getContainer();
    if (!container) return;
    const focusable = getFocusable();
    const target = focusable[0] || container;
    try {
      target.focus?.({ preventScroll: true });
    } catch (err) {
      try { target.focus?.(); } catch (err2) { /* 容器不可聚焦时不阻塞打开 */ }
    }
  };
  const onKeyDown = (ev) => {
    if (!active || !ev) return;
    if (ev.key !== 'Tab' && ev.keyCode !== 9) return;
    const container = getContainer();
    if (!container) return;
    const focusable = getFocusable();
    const doc = docRef || getDoc();
    const focused = doc?.activeElement;
    if (!focusable.length) {
      ev.preventDefault?.();
      try { container.focus?.({ preventScroll: true }); } catch (err) {}
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const inside = focused && container.contains?.(focused);
    if (!inside) {
      ev.preventDefault?.();
      (ev.shiftKey ? last : first).focus?.({ preventScroll: true });
      return;
    }
    if (ev.shiftKey && (focused === first || focused === container)) {
      ev.preventDefault?.();
      last.focus?.({ preventScroll: true });
    } else if (!ev.shiftKey && focused === last) {
      ev.preventDefault?.();
      first.focus?.({ preventScroll: true });
    }
  };
  const onFocusIn = (ev) => {
    if (!active) return;
    const container = getContainer();
    const target = ev?.target;
    if (!container || !target || container === target || container.contains?.(target)) return;
    focusFirst();
  };
  return {
    activate() {
      const container = getContainer();
      if (active || !container) return;
      active = true;
      if (!restoreFocusEl) restoreFocusEl = docRef?.activeElement || null;
      container.setAttribute?.('role', container.getAttribute?.('role') || 'dialog');
      container.setAttribute?.('aria-modal', 'true');
      if (!container.getAttribute?.('aria-label') && !container.getAttribute?.('aria-labelledby')) {
        container.setAttribute?.('aria-label', options.label || 'Fate & Weave 弹窗');
      }
      if (container.getAttribute?.('tabindex') === null && !getFocusable().length) {
        container.setAttribute?.('tabindex', '-1');
      }
      (docRef || getDoc())?.addEventListener?.('keydown', onKeyDown, true);
      (docRef || getDoc())?.addEventListener?.('focusin', onFocusIn, true);
      focusFirst();
    },
    deactivate() {
      if (!active) return;
      active = false;
      (docRef || getDoc())?.removeEventListener?.('keydown', onKeyDown, true);
      (docRef || getDoc())?.removeEventListener?.('focusin', onFocusIn, true);
      restoreFocusSafely(restoreFocusEl, 'dom.createFocusTrap.focusRestore');
    },
    isActive() {
      return active;
    },
    refresh() {
      if (active) focusFirst();
    },
  };
}
