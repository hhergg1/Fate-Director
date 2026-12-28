/**
 * Fate & Weave — Wave B 轻量会话草稿暂存器。
 *
 * 按 `chatId + fieldKey` 隔离存储于 sessionStorage（异常或无浏览器环境自动降级内存 Map），
 * 保护暗线输入框、开局核心主题与织招加戏框在切 Tab / 关窗翻聊天记录后零丢失。
 */
import { debounce } from './domUtils.js';

const STORAGE_PREFIX = 'fw_draft_v1:';
const memoryFallback = new Map();

function getStorage() {
  try {
    if (typeof globalThis.sessionStorage !== 'undefined' && globalThis.sessionStorage) {
      return globalThis.sessionStorage;
    }
  } catch { /* 隐私模式 / 沙箱禁用 sessionStorage */ }
  return null;
}

function makeKey(chatId, fieldKey) {
  const cid = String(chatId || 'default').replace(/[:\s]+/g, '_').slice(0, 80);
  const fk = String(fieldKey || 'field').replace(/[:\s]+/g, '_').slice(0, 48);
  return `${STORAGE_PREFIX}${cid}:${fk}`;
}

export function saveDraft(chatId, fieldKey, value) {
  const key = makeKey(chatId, fieldKey);
  const str = typeof value === 'string' ? value : String(value ?? '');
  if (!str) {
    clearDraft(chatId, fieldKey);
    return;
  }
  const store = getStorage();
  if (store) {
    try {
      store.setItem(key, str);
      return;
    } catch { /* 配额满时降级内存 */ }
  }
  memoryFallback.set(key, str);
}

export function loadDraft(chatId, fieldKey) {
  const key = makeKey(chatId, fieldKey);
  const store = getStorage();
  if (store) {
    try {
      const val = store.getItem(key);
      if (typeof val === 'string') return val;
    } catch { /* noop */ }
  }
  return memoryFallback.get(key) || '';
}

export function clearDraft(chatId, fieldKey) {
  const key = makeKey(chatId, fieldKey);
  const store = getStorage();
  if (store) {
    try { store.removeItem(key); } catch { /* noop */ }
  }
  memoryFallback.delete(key);
}

export function clearChatDrafts(chatId) {
  const prefix = `${STORAGE_PREFIX}${String(chatId || 'default').replace(/[:\s]+/g, '_').slice(0, 80)}:`;
  const store = getStorage();
  if (store) {
    try {
      const toRemove = [];
      for (let i = 0; i < store.length; i += 1) {
        const k = store.key(i);
        if (k && k.startsWith(prefix)) toRemove.push(k);
      }
      for (const k of toRemove) store.removeItem(k);
    } catch { /* noop */ }
  }
  for (const k of [...memoryFallback.keys()]) {
    if (k.startsWith(prefix)) memoryFallback.delete(k);
  }
}

export function createDebouncedDraftSaver(getChatId, fieldKey, waitMs = 200) {
  // P2-13：目标聊天必须在 schedule 的瞬间冻结，不能在延迟回调里再读当前聊天。
  const save = debounce((value, cid) => {
    saveDraft(cid, fieldKey, value);
  }, waitMs);
  return {
    schedule(value) {
      const cid = typeof getChatId === 'function' ? getChatId() : getChatId;
      save(value, cid);
    },
    flush() { save.flush(); },
    cancel() { save.cancel(); },
    clear() {
      save.cancel();
      const cid = typeof getChatId === 'function' ? getChatId() : getChatId;
      clearDraft(cid, fieldKey);
    },
  };
}
