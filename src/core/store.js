/**
 * 无副作用缓存读取 + 瞬时状态隔离（v3）。
 * - 每个 extensionSettings/chatMetadata 对象只迁移一次（WeakSet 标记），之后是 O(1) 读取。
 * - ephemeralState 存放 arcCreationStatus 等不应落盘的 UI/过程状态，CHAT_CHANGED 时清零。
 */
import { EXT_KEY } from '../constants.js';
import {
  createDefaultChatState,
  createDefaultGlobalSettings,
  migrateChatState,
  migrateGlobalSettings,
} from './schema.js';

const initializedGlobalObjects = new WeakSet();
const initializedChatObjects = new WeakSet();
const listeners = new Set();
const ephemeral = new Map();

let fallbackGlobal = null;
let fallbackChat = null;

function ensureGlobalSettings(host) {
  const store = host?.extensionSettings;
  if (!store || typeof store !== 'object') {
    if (!fallbackGlobal) fallbackGlobal = migrateGlobalSettings(undefined);
    return fallbackGlobal;
  }
  const current = store[EXT_KEY];
  if (current && typeof current === 'object' && initializedGlobalObjects.has(current)) return current;
  const migrated = migrateGlobalSettings(current);
  store[EXT_KEY] = migrated;
  initializedGlobalObjects.add(migrated);
  return migrated;
}

function ensureChatState(host) {
  const meta = host?.chatMetadata;
  if (!meta || typeof meta !== 'object') {
    if (!fallbackChat) fallbackChat = migrateChatState(undefined);
    return fallbackChat;
  }
  const current = meta[EXT_KEY];
  if (current && typeof current === 'object' && initializedChatObjects.has(current)) return current;
  const migrated = migrateChatState(current);
  meta[EXT_KEY] = migrated;
  initializedChatObjects.add(migrated);
  return migrated;
}

export function getGlobalSettings(host) {
  return ensureGlobalSettings(host);
}

export function getChatState(host) {
  return ensureChatState(host);
}

/** 让下一条聊天重新走一次迁移（例如导入或外部替换了 metadata 对象）。 */
export function invalidateChatStateCache() {
  fallbackChat = null;
}

export function invalidateGlobalSettingsCache() {
  fallbackGlobal = null;
}

// ---------- 瞬时状态（不落盘） ----------
export function getEphemeralState(key, fallback = null) {
  return ephemeral.has(key) ? ephemeral.get(key) : fallback;
}

export function setEphemeralState(key, value) {
  if (value === undefined || value === null) ephemeral.delete(key);
  else ephemeral.set(key, value);
  return value ?? null;
}

export function resetEphemeralState() {
  ephemeral.clear();
}

// ---------- 轻量订阅 ----------
export function subscribe(fn) {
  if (typeof fn !== 'function') return () => {};
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function emitChange(payload = null) {
  for (const fn of [...listeners]) {
    try {
      fn(payload);
    } catch (err) {
      console.warn('[FateDirector] store listener failed:', err);
    }
  }
}

// ---------- 持久化 ----------
// P2-5：保存失败不再只 console.warn 吞掉，必须返回明确失败结果：
//   { ok: true } | { ok: false, error: string }
// 宿主保存接口若返回 Promise，则返回 Promise<结果>；同步抛错也会被捕获成 { ok:false }。
function describeSaveError(err) {
  if (err && typeof err.message === 'string' && err.message.trim()) return err.message.trim();
  return String(err ?? '未知错误');
}

function failSave(label, err) {
  console.warn(`[FateDirector] ${label} failed:`, err);
  return { ok: false, error: describeSaveError(err) };
}

function toSaveResult(value, label) {
  if (value && typeof value.then === 'function') {
    return value.then(
      (resolved) => (resolved === false ? { ok: false, error: '宿主保存接口返回失败' } : { ok: true }),
      (err) => failSave(label, err),
    );
  }
  if (value === false) return { ok: false, error: '宿主保存接口返回失败' };
  return { ok: true };
}

export function saveGlobalSettings(host) {
  try {
    if (typeof host?.saveSettingsDebounced !== 'function') {
      return { ok: false, error: '宿主未提供 saveSettingsDebounced，全局设置未保存' };
    }
    return toSaveResult(host.saveSettingsDebounced(), 'saveSettingsDebounced');
  } catch (err) {
    return failSave('saveSettingsDebounced', err);
  }
}

export function saveChatState(host) {
  try {
    const save = typeof host?.saveMetadata === 'function'
      ? host.saveMetadata
      : (typeof host?.saveMetadataDebounced === 'function' ? host.saveMetadataDebounced : null);
    if (!save) return { ok: false, error: '宿主未提供 saveMetadata，聊天状态未保存' };
    return toSaveResult(save.call(host), 'saveMetadata');
  } catch (err) {
    return failSave('saveMetadata', err);
  }
}

export { createDefaultGlobalSettings, createDefaultChatState };
