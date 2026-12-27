/**
 * Fate & Weave — Wave A 通用 UI 体验与性能工具。
 *
 * 零顶层 DOM 访问，浏览器与 Node 最小桩环境均可安全导入。
 * 收敛：
 *  - bindMobileKeyboardGuard：visualViewport 软键盘避让严格状态机
 *  - bindSafeTextInput / attachSafeTextDelegation：中文 IME 组合态守卫 + 防酒馆抢键
 *  - preserveScrollPositions：递归记录并同步恢复全部可滚容器滚动位置
 *  - enhanceRangeWithDefaultTick / computeRangeTickPercent / snapRangeValueToDefault：全站滑块默认卡点
 *  - debounce / htmlToFragment：高频防抖与 DocumentFragment 批量挂载
 *  - getActiveGuardCounts：活跃监听/观察器可测计数（确保 100% 释放）
 */

export const MOBILE_BREAKPOINT = 768;
export const KB_OPEN_RATIO = 0.85;
export const KB_CLOSE_RATIO = 0.88;
export const KB_BLUR_DELAY_MS = 120;

const ACTIVE_GUARDS = {
  keyboardGuards: 0,
  safeTextInputs: 0,
  safeTextDelegations: 0,
  rangeTicks: 0,
};

/** 仅用于测试与诊断：返回当前尚未释放的控制器数量。 */
export function getActiveGuardCounts() {
  return { ...ACTIVE_GUARDS };
}

/** 测试或异常恢复用：一般不需要手工调用。 */
export function resetActiveGuardCounts() {
  ACTIVE_GUARDS.keyboardGuards = 0;
  ACTIVE_GUARDS.safeTextInputs = 0;
  ACTIVE_GUARDS.safeTextDelegations = 0;
  ACTIVE_GUARDS.rangeTicks = 0;
}

/** 标准防抖函数，带 cancel / flush。 */
export function debounce(fn, wait = 180) {
  let timer = null;
  let lastArgs = null;
  let lastThis = null;
  const delay = Math.max(0, Number(wait) || 0);

  function cancel() {
    if (timer !== null) {
      try { clearTimeout(timer); } catch { /* noop */ }
      timer = null;
    }
    lastArgs = null;
    lastThis = null;
  }

  function flush() {
    if (timer === null) return;
    const args = lastArgs;
    const ctx = lastThis;
    cancel();
    fn.apply(ctx, args || []);
  }

  function debounced(...args) {
    lastArgs = args;
    lastThis = this;
    if (timer !== null) {
      try { clearTimeout(timer); } catch { /* noop */ }
    }
    timer = setTimeout(() => {
      const a = lastArgs;
      const c = lastThis;
      timer = null;
      lastArgs = null;
      lastThis = null;
      fn.apply(c, a || []);
    }, delay);
    timer?.unref?.();
  }

  debounced.cancel = cancel;
  debounced.flush = flush;
  return debounced;
}

/** 通过 <template> 把 HTML 字符串转成 DocumentFragment（降级返回 null）。 */
export function htmlToFragment(doc, html) {
  if (!doc || typeof doc.createElement !== 'function') return null;
  const tpl = doc.createElement('template');
  if (!tpl || !('content' in tpl)) return null;
  tpl.innerHTML = String(html ?? '');
  return tpl.content;
}

/** 判断元素是否属于可输入文本控件。 */
export function isTextInputElement(el) {
  if (!el) return false;
  const tag = String(el.tagName || '').toUpperCase();
  if (tag === 'TEXTAREA') return true;
  if (tag !== 'INPUT') return false;
  const type = String(el.type || el.getAttribute?.('type') || 'text').toLowerCase();
  return !['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'file', 'color', 'hidden', 'image'].includes(type);
}

/** 清理弹窗上的软键盘内联变量与状态类。 */
export function clearMobileKeyboardState(modalEl) {
  if (!modalEl) return;
  modalEl.classList?.remove?.('fw-kb-open', 'fd-hand-keyboard-open');
  try {
    modalEl.style?.removeProperty?.('--fw-vv-top');
    modalEl.style?.removeProperty?.('--fw-vv-height');
  } catch { /* noop */ }
}

/**
 * visualViewport 软键盘避让严格状态机。
 *
 * 激活条件（三者同时满足）：
 *   1. window.innerWidth <= 768
 *   2. document.activeElement 位于 modalEl 内的 INPUT / TEXTAREA
 *   3. visualViewport.height < window.innerHeight * 0.85
 *
 * 复原条件（任一满足立即恢复）：
 *   1. blur 且 120ms 内焦点未转移至同弹窗内另一输入框
 *   2. visualViewport.height >= window.innerHeight * 0.88
 *   3. 弹窗关闭 / destroy()
 */
export function bindMobileKeyboardGuard(modalEl, options = {}) {
  const noop = { update() {}, clear() {}, destroy() {}, isKeyboardOpen: () => false };
  if (!modalEl) return noop;
  const doc = options.doc || modalEl.ownerDocument || globalThis.document || null;
  const win = options.win || doc?.defaultView || globalThis.window || null;
  if (!win || !doc) return noop;

  const breakpoint = Number(options.breakpoint) || MOBILE_BREAKPOINT;
  const onChange = typeof options.onChange === 'function' ? options.onChange : null;
  let disposed = false;
  let kbOpen = false;
  let blurTimer = null;

  const isInsideInput = (el) => {
    if (!el || !isTextInputElement(el)) return false;
    try {
      return typeof modalEl.contains === 'function' ? modalEl.contains(el) : false;
    } catch {
      return false;
    }
  };

  function clearBlurTimer() {
    if (blurTimer !== null) {
      try { clearTimeout(blurTimer); } catch { /* noop */ }
      blurTimer = null;
    }
  }

  function clear() {
    clearBlurTimer();
    const changed = kbOpen;
    kbOpen = false;
    clearMobileKeyboardState(modalEl);
    if (changed && onChange) {
      try { onChange(false); } catch { /* noop */ }
    }
  }

  function update() {
    if (disposed) return;
    const innerW = Number(win.innerWidth) || 0;
    const innerH = Number(win.innerHeight) || 0;
    const vv = win.visualViewport || null;
    const vvH = Number(vv?.height) || innerH;
    const vvTop = Math.max(0, Math.round(Number(vv?.offsetTop) || 0));
    const focused = isInsideInput(doc.activeElement);
    const isMobile = innerW > 0 && innerW <= breakpoint;

    if (!isMobile || !focused || !innerH) {
      if (kbOpen || modalEl.classList?.contains?.('fw-kb-open')) clear();
      return;
    }

    const ratio = vvH / innerH;
    if (ratio < KB_OPEN_RATIO) {
      const changed = !kbOpen;
      kbOpen = true;
      modalEl.classList?.add?.('fw-kb-open');
      try {
        modalEl.style?.setProperty?.('--fw-vv-top', `${vvTop}px`);
        modalEl.style?.setProperty?.('--fw-vv-height', `${Math.round(vvH)}px`);
      } catch { /* noop */ }
      if (changed && onChange) {
        try { onChange(true); } catch { /* noop */ }
      }
      return;
    }

    if (ratio >= KB_CLOSE_RATIO) {
      clear();
    } else if (kbOpen) {
      // 滞回区间内维持已激活状态并更新最新高度。
      try {
        modalEl.style?.setProperty?.('--fw-vv-top', `${vvTop}px`);
        modalEl.style?.setProperty?.('--fw-vv-height', `${Math.round(vvH)}px`);
      } catch { /* noop */ }
    }
  }

  const onFocusIn = (e) => {
    if (disposed) return;
    if (isInsideInput(e?.target)) {
      clearBlurTimer();
      update();
    }
  };

  const onFocusOut = () => {
    if (disposed) return;
    clearBlurTimer();
    blurTimer = setTimeout(() => {
      blurTimer = null;
      if (disposed) return;
      if (!isInsideInput(doc.activeElement)) clear();
      else update();
    }, KB_BLUR_DELAY_MS);
    blurTimer?.unref?.();
  };

  const onVvChange = () => update();
  const onWinResize = () => update();

  modalEl.addEventListener?.('focusin', onFocusIn);
  modalEl.addEventListener?.('focusout', onFocusOut);
  win.addEventListener?.('resize', onWinResize);
  win.visualViewport?.addEventListener?.('resize', onVvChange);
  win.visualViewport?.addEventListener?.('scroll', onVvChange);
  ACTIVE_GUARDS.keyboardGuards += 1;

  update();

  function destroy() {
    if (disposed) return;
    disposed = true;
    clear();
    modalEl.removeEventListener?.('focusin', onFocusIn);
    modalEl.removeEventListener?.('focusout', onFocusOut);
    win.removeEventListener?.('resize', onWinResize);
    win.visualViewport?.removeEventListener?.('resize', onVvChange);
    win.visualViewport?.removeEventListener?.('scroll', onVvChange);
    ACTIVE_GUARDS.keyboardGuards = Math.max(0, ACTIVE_GUARDS.keyboardGuards - 1);
  }

  return { update, clear, destroy, isKeyboardOpen: () => kbOpen };
}

/**
 * 统一中文 IME 安全文本输入控制器。
 *
 * 4 条铁律：
 *  1. 维护 isComposing（compositionstart -> true, compositionend -> false），组合态内 input 一律短路；
 *  2. 绝不在打字期覆写 inputEl.value；
 *  3. 支持防抖回调（onValue）与立即回调（onCommit）；
 *  4. 阻断 keydown / keyup / keypress 冒泡，防酒馆热键抢键。
 */
export function bindSafeTextInput(inputEl, options = {}) {
  const noop = { destroy() {}, isComposing: () => false };
  if (!inputEl || typeof inputEl.addEventListener !== 'function') return noop;

  const {
    onValue = null,
    onCommit = null,
    onEnter = null,
    debounceMs = 0,
    allowEscape = true,
  } = options;

  let disposed = false;
  let composing = false;
  const emitValue = debounceMs > 0 && typeof onValue === 'function'
    ? debounce(onValue, debounceMs)
    : onValue;

  const dispatchValue = (ev, immediate = false) => {
    const val = String(inputEl.value ?? '');
    if (typeof emitValue === 'function') {
      if (immediate && typeof emitValue.cancel === 'function') {
        emitValue.cancel();
        onValue?.(val, ev);
      } else {
        emitValue(val, ev);
      }
    }
  };

  const onCompositionStart = () => {
    composing = true;
  };

  const onCompositionEnd = (ev) => {
    composing = false;
    if (disposed) return;
    // 组合结束立即补派一次最终中文字符串。
    dispatchValue(ev, true);
  };

  const onInput = (ev) => {
    if (disposed) return;
    if (composing || ev?.isComposing) return;
    dispatchValue(ev, false);
  };

  const onChange = (ev) => {
    if (disposed || composing || ev?.isComposing) return;
    if (typeof onCommit === 'function') onCommit(String(inputEl.value ?? ''), ev);
  };

  const stopBubble = (ev) => {
    if (!ev) return;
    if (ev.type === 'keydown' && allowEscape && ev.key === 'Escape') return;
    ev.stopPropagation?.();
    if (ev.type === 'keydown' && ev.key === 'Enter' && typeof onEnter === 'function' && !composing && !ev.isComposing) {
      onEnter(String(inputEl.value ?? ''), ev);
    }
  };

  inputEl.addEventListener('compositionstart', onCompositionStart);
  inputEl.addEventListener('compositionend', onCompositionEnd);
  inputEl.addEventListener('input', onInput);
  inputEl.addEventListener('change', onChange);
  inputEl.addEventListener('keydown', stopBubble);
  inputEl.addEventListener('keyup', stopBubble);
  inputEl.addEventListener('keypress', stopBubble);
  ACTIVE_GUARDS.safeTextInputs += 1;

  function destroy() {
    if (disposed) return;
    disposed = true;
    emitValue?.cancel?.();
    inputEl.removeEventListener?.('compositionstart', onCompositionStart);
    inputEl.removeEventListener?.('compositionend', onCompositionEnd);
    inputEl.removeEventListener?.('input', onInput);
    inputEl.removeEventListener?.('change', onChange);
    inputEl.removeEventListener?.('keydown', stopBubble);
    inputEl.removeEventListener?.('keyup', stopBubble);
    inputEl.removeEventListener?.('keypress', stopBubble);
    ACTIVE_GUARDS.safeTextInputs = Math.max(0, ACTIVE_GUARDS.safeTextInputs - 1);
  }

  return { destroy, isComposing: () => composing };
}

/**
 * 为委托根容器挂载统一 IME 组合态追踪 + 输入框按键冒泡阻断。
 * 适合动态 innerHTML 重绘的面板（无需给每个 input 重复绑销毁）。
 */
export function attachSafeTextDelegation(rootEl, options = {}) {
  const noop = { destroy() {}, isComposing: () => false, isEventComposing: () => false };
  if (!rootEl || typeof rootEl.addEventListener !== 'function') return noop;
  const allowEscape = options.allowEscape !== false;
  let disposed = false;
  let composingTarget = null;
  let composing = false;

  const onCompositionStart = (e) => {
    if (!isTextInputElement(e?.target)) return;
    composing = true;
    composingTarget = e.target;
  };

  const onCompositionEnd = (e) => {
    const wasTarget = e?.target;
    composing = false;
    composingTarget = null;
    if (disposed || !wasTarget || !isTextInputElement(wasTarget)) return;
    if (typeof options.onCompositionEnd === 'function') {
      options.onCompositionEnd(e);
    }
  };

  const onKeyBubble = (e) => {
    const target = e?.target;
    if (!isTextInputElement(target)) return;
    if (e.type === 'keydown' && allowEscape && e.key === 'Escape') return;
    e.stopPropagation?.();
  };

  rootEl.addEventListener('compositionstart', onCompositionStart, true);
  rootEl.addEventListener('compositionend', onCompositionEnd, true);
  rootEl.addEventListener('keydown', onKeyBubble);
  rootEl.addEventListener('keyup', onKeyBubble);
  rootEl.addEventListener('keypress', onKeyBubble);
  ACTIVE_GUARDS.safeTextDelegations += 1;

  function isEventComposing(e) {
    if (e?.isComposing) return true;
    if (composing && (!composingTarget || !e?.target || e.target === composingTarget)) return true;
    return false;
  }

  function destroy() {
    if (disposed) return;
    disposed = true;
    composing = false;
    composingTarget = null;
    rootEl.removeEventListener?.('compositionstart', onCompositionStart, true);
    rootEl.removeEventListener?.('compositionend', onCompositionEnd, true);
    rootEl.removeEventListener?.('keydown', onKeyBubble);
    rootEl.removeEventListener?.('keyup', onKeyBubble);
    rootEl.removeEventListener?.('keypress', onKeyBubble);
    ACTIVE_GUARDS.safeTextDelegations = Math.max(0, ACTIVE_GUARDS.safeTextDelegations - 1);
  }

  return { destroy, isComposing: () => composing, isEventComposing };
}

/** 生成节点在 root 下的稳定标识（优先 data-scroll-key / id，其次结构路径）。 */
function scrollNodeKey(el, rootEl) {
  const custom = el.getAttribute?.('data-scroll-key');
  if (custom) return `k:${custom}`;
  if (el.id) return `id:${el.id}`;
  const parts = [];
  let cur = el;
  while (cur && cur !== rootEl) {
    const parent = cur.parentElement;
    if (!parent) break;
    const tag = String(cur.tagName || 'div').toLowerCase();
    const cls = String(cur.className || '').trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.');
    let idx = 0;
    const siblings = parent.children || [];
    for (let i = 0; i < siblings.length; i += 1) {
      if (siblings[i] === cur) { idx = i; break; }
    }
    parts.push(`${tag}${cls ? `.${cls}` : ''}:${idx}`);
    cur = parent;
  }
  return `p:${parts.reverse().join('>')}`;
}

/**
 * 通用滚动位置保活工具。
 * 在 renderFn() 执行前递归记录 rootEl 及其全部存在 scrollTop/scrollLeft > 0 的子容器，
 * renderFn() 执行后立即按稳定标识同步恢复。
 */
export function preserveScrollPositions(rootEl, renderFn) {
  if (!rootEl || typeof renderFn !== 'function') {
    return typeof renderFn === 'function' ? renderFn() : undefined;
  }
  const saved = new Map();
  const capture = (node) => {
    if (!node) return;
    const top = Number(node.scrollTop) || 0;
    const left = Number(node.scrollLeft) || 0;
    if (top > 0 || left > 0) {
      saved.set(node === rootEl ? '__root__' : scrollNodeKey(node, rootEl), { top, left });
    }
    const children = node.children || [];
    for (let i = 0; i < children.length; i += 1) capture(children[i]);
  };
  capture(rootEl);

  const result = renderFn();

  if (saved.size > 0) {
    const restore = (node) => {
      if (!node) return;
      const key = node === rootEl ? '__root__' : scrollNodeKey(node, rootEl);
      const pos = saved.get(key);
      if (pos) {
        if (pos.top > 0) node.scrollTop = pos.top;
        if (pos.left > 0) node.scrollLeft = pos.left;
      }
      const children = node.children || [];
      for (let i = 0; i < children.length; i += 1) restore(children[i]);
    };
    restore(rootEl);
  }
  return result;
}

/** 计算默认值刻度在滑块轨道上的精确百分比 [0, 100]。 */
export function computeRangeTickPercent(defaultVal, min = 0, max = 100) {
  const lo = Number(min);
  const hi = Number(max);
  const val = Number(defaultVal);
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo || !Number.isFinite(val)) return 0;
  const pct = ((val - lo) / (hi - lo)) * 100;
  return Math.max(0, Math.min(100, Number(pct.toFixed(4))));
}

/** 拖动经过默认值附近（距离 <= snapStep）时吸附到默认值。 */
export function snapRangeValueToDefault(value, defaultVal, step = 1, snapMultiplier = 1) {
  const v = Number(value);
  const d = Number(defaultVal);
  const s = Math.max(0.0001, Math.abs(Number(step) || 1));
  if (!Number.isFinite(v) || !Number.isFinite(d)) return { value, snapped: false };
  const threshold = s * Math.max(0, Number(snapMultiplier) || 1);
  if (Math.abs(v - d) <= threshold) return { value: d, snapped: true };
  return { value: v, snapped: false };
}

/**
 * 给任意 <input type="range"> 注入默认刻度卡点、吸附高亮与点击/双击一键归位。
 * 严格尊重 canEdit()（例如 🔒 权重已锁），被拦截时触发 onBlocked() 且绝不改值。
 */
export function enhanceRangeWithDefaultTick(rangeEl, options = {}) {
  if (!rangeEl || typeof rangeEl.addEventListener !== 'function') return { destroy() {}, sync() {} };
  const doc = rangeEl.ownerDocument || globalThis.document || null;
  if (!doc || typeof doc.createElement !== 'function') return { destroy() {}, sync() {} };

  const min = Number(options.min ?? rangeEl.getAttribute?.('min') ?? 0);
  const max = Number(options.max ?? rangeEl.getAttribute?.('max') ?? 100);
  const step = Number(options.step ?? rangeEl.getAttribute?.('step') ?? 1) || 1;
  const defaultVal = Number(options.defaultValue);
  if (!Number.isFinite(defaultVal)) return { destroy() {}, sync() {} };

  const unit = String(options.unit ?? '');
  const label = options.label || `默认值：${defaultVal}${unit}，点此或双击滑块归位`;
  const markerText = String(options.markerText ?? `▴ 默认 ${defaultVal}${unit}`);
  const canEdit = typeof options.canEdit === 'function' ? options.canEdit : () => true;
  const onBlocked = typeof options.onBlocked === 'function' ? options.onBlocked : null;
  const onReset = typeof options.onReset === 'function' ? options.onReset : null;
  const pct = computeRangeTickPercent(defaultVal, min, max);
  const edge = pct <= 12 ? 'left' : (pct >= 88 ? 'right' : 'center');

  let wrap = rangeEl.parentElement;
  let createdWrap = false;
  if (!wrap?.classList?.contains?.('fw-range-wrap')) {
    wrap = doc.createElement('span');
    wrap.className = 'fw-range-wrap';
    const parent = rangeEl.parentElement;
    if (parent && typeof parent.insertBefore === 'function') {
      parent.insertBefore(wrap, rangeEl);
      wrap.appendChild(rangeEl);
      createdWrap = true;
    }
  }
  wrap.classList?.add?.('fw-range-has-marker');

  let trackBg = wrap.querySelector?.('.fw-range-track-bg') || null;
  if (!trackBg) {
    trackBg = doc.createElement('span');
    trackBg.className = 'fw-range-track-bg';
    trackBg.setAttribute('aria-hidden', 'true');
    if (typeof wrap.insertBefore === 'function') {
      wrap.insertBefore(trackBg, rangeEl);
    } else {
      wrap.appendChild?.(trackBg);
    }
  }

  let tick = wrap.querySelector?.('.fw-range-tick') || null;
  if (!tick) {
    tick = doc.createElement('button');
    tick.type = 'button';
    tick.className = 'fw-range-tick';
    tick.setAttribute('data-fw-default-tick', String(defaultVal));
    if (typeof wrap.insertBefore === 'function') {
      wrap.insertBefore(tick, rangeEl);
    } else {
      wrap.appendChild?.(tick);
    }
  }
  tick.style.left = `${pct}%`;
  tick.setAttribute('title', label);
  tick.setAttribute('aria-hidden', 'true');
  tick.setAttribute('tabindex', '-1');

  let marker = wrap.querySelector?.('.fw-range-default-marker') || null;
  if (!marker) {
    marker = doc.createElement('button');
    marker.type = 'button';
    marker.className = 'fw-range-default-marker';
    marker.setAttribute('data-fw-default-marker', String(defaultVal));
    wrap.appendChild?.(marker);
  }
  marker.textContent = markerText;
  marker.setAttribute('data-edge', edge);
  if (edge === 'left') {
    marker.style.left = '0%';
    marker.style.right = 'auto';
  } else if (edge === 'right') {
    marker.style.left = 'auto';
    marker.style.right = '0%';
  } else {
    marker.style.left = `${pct}%`;
    marker.style.right = 'auto';
  }
  marker.setAttribute('title', label);
  marker.setAttribute('aria-label', label);

  const syncFill = (curVal) => {
    const curPct = computeRangeTickPercent(curVal, min, max);
    wrap.style?.setProperty?.('--fd-fill', `${curPct}%`);
    rangeEl.style?.setProperty?.('--fd-fill', `${curPct}%`);
  };

  const sync = (currentVal) => {
    const cur = currentVal === undefined ? Number(rangeEl.value) : Number(currentVal);
    if (Number.isFinite(cur)) syncFill(cur);
    const atDefault = Number.isFinite(cur) && Math.abs(cur - defaultVal) < 0.0001;
    tick.classList?.toggle?.('fw-range-tick-snap', atDefault);
    marker.classList?.toggle?.('fw-range-at-default', atDefault);
    wrap.classList?.toggle?.('fw-range-at-default', atDefault);
    const disabled = Boolean(rangeEl.disabled);
    tick.disabled = disabled;
    marker.disabled = disabled;
    wrap.classList?.toggle?.('fw-range-disabled', disabled);
  };

  const applyReset = (ev) => {
    ev?.preventDefault?.();
    ev?.stopPropagation?.();
    if (rangeEl.disabled) return;
    if (!canEdit()) {
      onBlocked?.(ev);
      return;
    }
    rangeEl.value = String(defaultVal);
    syncFill(defaultVal);
    sync(defaultVal);
    if (typeof onReset === 'function') {
      onReset(defaultVal, rangeEl);
    } else if (typeof rangeEl.dispatchEvent === 'function') {
      const EventCtor = globalThis.Event;
      if (typeof EventCtor === 'function') {
        rangeEl.dispatchEvent(new EventCtor('input', { bubbles: true }));
        rangeEl.dispatchEvent(new EventCtor('change', { bubbles: true }));
      }
    }
  };

  const onInputSnap = () => {
    if (rangeEl.disabled) return;
    if (!canEdit()) return;
    const { value: snappedVal, snapped } = snapRangeValueToDefault(rangeEl.value, defaultVal, step, 1);
    if (snapped && Number(rangeEl.value) !== snappedVal) {
      rangeEl.value = String(snappedVal);
    }
    sync(rangeEl.value);
  };

  const onTickClick = (ev) => applyReset(ev);
  const onRangeDblClick = (ev) => applyReset(ev);

  rangeEl.addEventListener('input', onInputSnap);
  rangeEl.addEventListener('dblclick', onRangeDblClick);
  tick.addEventListener('click', onTickClick);
  marker.addEventListener('click', onTickClick);
  ACTIVE_GUARDS.rangeTicks += 1;
  sync();

  let disposed = false;
  function destroy() {
    if (disposed) return;
    disposed = true;
    rangeEl.removeEventListener?.('input', onInputSnap);
    rangeEl.removeEventListener?.('dblclick', onRangeDblClick);
    tick.removeEventListener?.('click', onTickClick);
    marker.removeEventListener?.('click', onTickClick);
    ACTIVE_GUARDS.rangeTicks = Math.max(0, ACTIVE_GUARDS.rangeTicks - 1);
    if (createdWrap && wrap.parentElement) {
      wrap.parentElement.insertBefore(rangeEl, wrap);
      wrap.remove?.();
    } else {
      trackBg?.remove?.();
      tick?.remove?.();
      marker?.remove?.();
      wrap.classList?.remove?.('fw-range-has-marker');
    }
  }

  return { destroy, sync, tickEl: tick, markerEl: marker, trackEl: trackBg, wrapEl: wrap, percent: pct, defaultValue: defaultVal };
}
