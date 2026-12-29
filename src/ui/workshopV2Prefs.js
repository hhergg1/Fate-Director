/**
 * Fate & Weave — 工坊 2.0 本地 UI 偏好存取。
 *
 * 仅通过 localStorage 持久化视图模式、侧栏展开、可见范围与分组折叠状态；
 * 所有读写均做异常兜底，损坏或非法数据一律回退到默认偏好。
 */

/** 工坊 2.0 UI 偏好的 localStorage 键名。 */
export const WORKSHOP_UI_PREFS_KEY = 'fw_ws_ui_prefs_v2';

/** 默认 UI 偏好（只读；groups 同样冻结为空映射）。 */
export const DEFAULT_WORKSHOP_UI_PREFS = Object.freeze({
  view: 'list',
  railExpanded: false,
  scope: 'category',
  groups: Object.freeze({}),
});

/** 判断是否为可读取字段的普通对象（排除 null 与数组）。 */
function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** 生成一份全新的默认偏好，避免调用方改到共享的默认对象。 */
function createDefaultPrefs() {
  return {
    view: DEFAULT_WORKSHOP_UI_PREFS.view,
    railExpanded: DEFAULT_WORKSHOP_UI_PREFS.railExpanded,
    scope: DEFAULT_WORKSHOP_UI_PREFS.scope,
    groups: {},
  };
}

/**
 * 拷贝分组折叠状态：只保留字符串键 + 布尔值，丢弃其余条目。
 * 使用 defineProperty 写入，避免 `__proto__` 之类的键污染原型。
 * @param {unknown} raw 原始 groups 值
 * @returns {Record<string, boolean>} 新的分组状态映射
 */
function normalizeGroups(raw) {
  const groups = {};
  if (!isRecord(raw)) return groups;
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== 'boolean') continue;
    Object.defineProperty(groups, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return groups;
}

/**
 * 规范化任意输入为合法的 UI 偏好对象（字段级回退，未知字段丢弃）。
 * @param {unknown} raw 可能是损坏 JSON、非对象或字段类型错误的值
 * @returns {{ view: 'list'|'grid', railExpanded: boolean, scope: 'category'|'all', groups: Record<string, boolean> }}
 *   全新的规范化偏好对象
 */
export function normalizeWorkshopPrefs(raw) {
  try {
    if (!isRecord(raw)) return createDefaultPrefs();
    return {
      view: raw.view === 'grid' ? 'grid' : 'list',
      railExpanded: raw.railExpanded === true,
      scope: raw.scope === 'all' ? 'all' : 'category',
      groups: normalizeGroups(raw.groups),
    };
  } catch {
    return createDefaultPrefs();
  }
}

/**
 * 解析存储对象：未显式传入时取 globalThis.localStorage，访问被禁则返回 null。
 * @param {Storage|null|undefined} storage 显式传入的存储；undefined 表示使用默认 localStorage
 * @returns {Storage|null}
 */
function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}

/**
 * 读取 UI 偏好；任何异常、缺失或损坏的数据都回退默认值，绝不 throw。
 * @param {Storage|null} [storage] 可选存储，默认 globalThis.localStorage
 * @returns {{ view: 'list'|'grid', railExpanded: boolean, scope: 'category'|'all', groups: Record<string, boolean> }}
 */
export function loadWorkshopPrefs(storage) {
  try {
    const store = resolveStorage(storage);
    if (!store || typeof store.getItem !== 'function') return createDefaultPrefs();
    const text = store.getItem(WORKSHOP_UI_PREFS_KEY);
    if (typeof text !== 'string' || text === '') return createDefaultPrefs();
    return normalizeWorkshopPrefs(JSON.parse(text));
  } catch {
    return createDefaultPrefs();
  }
}

/**
 * 规范化后写入 UI 偏好；异常或无可用存储时返回 false。
 * @param {unknown} prefs 待保存的偏好（写入前会先 normalize）
 * @param {Storage|null} [storage] 可选存储，默认 globalThis.localStorage
 * @returns {boolean} 是否写入成功
 */
export function saveWorkshopPrefs(prefs, storage) {
  try {
    const store = resolveStorage(storage);
    if (!store || typeof store.setItem !== 'function') return false;
    const normalized = normalizeWorkshopPrefs(prefs);
    store.setItem(WORKSHOP_UI_PREFS_KEY, JSON.stringify(normalized));
    return true;
  } catch {
    return false;
  }
}

/**
 * 局部更新 UI 偏好：读取当前值 → 合并 patch（groups 按键合并而非整体覆盖）→ 保存。
 * patch 中缺失或非法的字段不会覆盖当前有效值；保存失败也不抛出，仍返回合并后的规范化结果。
 * @param {unknown} patch 需要更新的字段子集
 * @param {Storage|null} [storage] 可选存储，默认 globalThis.localStorage
 * @returns {{ view: 'list'|'grid', railExpanded: boolean, scope: 'category'|'all', groups: Record<string, boolean> }}
 */
export function updateWorkshopPrefs(patch, storage) {
  try {
    const current = loadWorkshopPrefs(storage);
    if (!isRecord(patch)) return current;
    const next = {
      view: patch.view === 'grid' ? 'grid' : (patch.view === 'list' ? 'list' : current.view),
      railExpanded: typeof patch.railExpanded === 'boolean' ? patch.railExpanded : current.railExpanded,
      scope: patch.scope === 'all' ? 'all' : (patch.scope === 'category' ? 'category' : current.scope),
      groups: { ...current.groups },
    };
    if (isRecord(patch.groups)) {
      for (const [key, value] of Object.entries(patch.groups)) {
        if (typeof value !== 'boolean') continue;
        Object.defineProperty(next.groups, key, {
          value,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    }
    saveWorkshopPrefs(next, storage);
    return normalizeWorkshopPrefs(next);
  } catch {
    return loadWorkshopPrefs(storage);
  }
}
