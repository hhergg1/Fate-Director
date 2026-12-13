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

/** 已被某个 Esc 绑定处理过的事件，避免多次绑定时重复关闭。 */
const handledEscapeEvents = new WeakSet();

/**
 * 绑定「Esc 关闭」：仅在 isOpenFn() 为真时拦截 Escape，关闭并还原打开前的焦点。
 * 监听挂载在 document 的捕获阶段；模态关闭期间会顺手记录最近聚焦元素。
 * 返回幂等的解绑函数，可重复调用。
 *
 * @param {() => boolean} isOpenFn 当前是否处于打开状态
 * @param {() => void} closeFn 关闭动作
 * @returns {() => void} 解绑函数
 */
export function bindEscapeToClose(isOpenFn, closeFn) {
  const doc = getDoc();
  if (
    !doc ||
    typeof doc.addEventListener !== 'function' ||
    typeof isOpenFn !== 'function' ||
    typeof closeFn !== 'function'
  ) {
    return () => {};
  }

  let previousFocus = null;
  let disposed = false;

  const isOpen = () => {
    try {
      return Boolean(isOpenFn());
    } catch (err) {
      recordDiagnostic({ scope: 'dom.bindEscapeToClose.isOpen', level: 'debug', code: 'IS_OPEN_THREW', message: err?.message || 'isOpen 判定失败' });
      return false;
    }
  };

  // 模态关闭期间的聚焦都记作「打开前的焦点」。
  const onFocusIn = (ev) => {
    if (disposed || isOpen()) return;
    previousFocus = ev?.target || previousFocus;
  };

  const onKeyDown = (ev) => {
    if (disposed || !ev) return;
    const isEscape = ev.key === 'Escape' || ev.keyCode === 27;

    if (!isOpen()) {
      // 机会式记录：关闭状态下按任意键时，把当前焦点留作下次还原目标。
      if (isEscape && doc.activeElement) previousFocus = doc.activeElement;
      return;
    }
    if (!isEscape || handledEscapeEvents.has(ev)) return;

    handledEscapeEvents.add(ev);
    if (typeof ev.preventDefault === 'function') ev.preventDefault();
    if (typeof ev.stopPropagation === 'function') ev.stopPropagation();

    const focusTarget = previousFocus;
    previousFocus = null;
    try {
      closeFn();
    } finally {
      if (focusTarget && focusTarget.isConnected && typeof focusTarget.focus === 'function') {
        try {
          focusTarget.focus();
        } catch (err) {
          // 焦点还原失败不影响关闭流程，但必须留痕而不是静默吞掉。
          recordDiagnostic({ scope: 'dom.bindEscapeToClose.focusRestore', level: 'debug', code: 'FOCUS_RESTORE_FAILED', message: err?.message || '焦点还原失败' });
        }
      }
    }
  };

  doc.addEventListener('keydown', onKeyDown, true);
  doc.addEventListener('focusin', onFocusIn, true);

  return function unsubscribe() {
    if (disposed) return;
    disposed = true;
    previousFocus = null;
    doc.removeEventListener?.('keydown', onKeyDown, true);
    doc.removeEventListener?.('focusin', onFocusIn, true);
  };
}
