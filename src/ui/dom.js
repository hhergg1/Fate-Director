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
