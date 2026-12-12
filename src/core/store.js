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
export function saveGlobalSettings(host) {
  try {
    host?.saveSettingsDebounced?.();
  } catch (err) {
    console.warn('[FateDirector] saveSettingsDebounced failed:', err);
  }
}

export function saveChatState(host) {
  try {
    if (typeof host?.saveMetadata === 'function') return host.saveMetadata();
    if (typeof host?.saveMetadataDebounced === 'function') return host.saveMetadataDebounced();
  } catch (err) {
    console.warn('[FateDirector] saveMetadata failed:', err);
  }
  return undefined;
}

export { createDefaultGlobalSettings, createDefaultChatState };
