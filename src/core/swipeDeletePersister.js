/**
 * P1-7：MESSAGE_SWIPE_DELETED 批量风暴下的单飞 + 脏标记防抖落盘器。
 *
 * - 同一时刻最多一个 perform 在飞行；期间到的任意多事件只点亮一个 dirty 标记；
 * - 空闲时的连续事件由 debounceMs 合并为一次 saveMetadata，20 层批删不再触发 20 次写盘；
 * - chatId 随请求快照，切聊后尚未开始的旧聊天落盘会被丢弃，绝不把旧元数据写到新聊天；
 * - 只在实际收到删除事件后才创建短定时器，不是常驻轮询。
 */

function normalizeChatId(value) {
  return value === undefined || value === null ? null : String(value);
}

export function createSwipeDeletePersister({
  persist,
  resolveChatId = () => null,
  debounceMs = 32,
  onError = null,
} = {}) {
  if (typeof persist !== 'function') {
    throw new TypeError('createSwipeDeletePersister 需要 persist(chatId, context) 函数');
  }
  const delay = Number.isFinite(Number(debounceMs)) ? Math.max(0, Number(debounceMs)) : 32;

  let timer = null;
  let inFlight = null;
  let hasPending = false;
  let pendingChatId = null;
  let disposed = false;
  let lastResult = null;
  let saveCount = 0;
  let coalescedCount = 0;

  function clearTimer() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function schedule() {
    if (disposed || timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      void drain();
    }, delay);
  }

  async function drain() {
    if (disposed) return lastResult;
    if (inFlight) {
      // 等待正在进行的保存结束；finally 会为期间累积的 dirty 请求再排一次。
      try { await inFlight; } catch { /* 错误已在首次执行内统一处理 */ }
      if (hasPending) schedule();
      return lastResult;
    }
    if (!hasPending) return lastResult;

    const chatId = pendingChatId;
    hasPending = false;
    pendingChatId = null;
    const currentChatId = normalizeChatId(resolveChatId());
    if (chatId !== null && currentChatId !== null && currentChatId !== chatId) {
      // 切聊后旧队列失效，不把旧聊天的状态保存到新聊天。
      return lastResult;
    }

    const context = { chatId, reason: 'swipe_deleted_batch' };
    const run = Promise.resolve()
      .then(() => persist(chatId, context))
      .then(
        (value) => {
          lastResult = value;
          return value;
        },
        (err) => {
          lastResult = { ok: false, error: String(err?.message || err) };
          if (typeof onError === 'function') {
            try { onError(err, context); } catch { /* 回调异常不影响队列收敛 */ }
          }
          return lastResult;
        },
      )
      .finally(() => {
        if (inFlight === run) inFlight = null;
        if (hasPending) schedule();
      });
    saveCount += 1;
    inFlight = run;
    return run;
  }

  function request(chatId) {
    if (disposed) return;
    if (hasPending || inFlight) coalescedCount += 1;
    pendingChatId = normalizeChatId(chatId);
    hasPending = true;
    schedule();
  }

  function cancelPending() {
    clearTimer();
    hasPending = false;
    pendingChatId = null;
  }

  function flush() {
    clearTimer();
    return drain();
  }

  function dispose() {
    disposed = true;
    clearTimer();
    hasPending = false;
    pendingChatId = null;
  }

  return {
    request,
    cancelPending,
    flush,
    dispose,
    getStats: () => ({
      savesStarted: saveCount,
      coalescedEvents: coalescedCount,
      pending: hasPending,
      inFlight: Boolean(inFlight),
      disposed,
    }),
  };
}
