/**
 * Wave 2 · 创意工坊批量事务的纯模型工具（无 DOM / 存储副作用）。
 * 选中集合始终以 entry.key 为准；本模块只负责生成可导入的 FateWeavePack v1。
 */
export const DAILY_BATCH_POLARITY_KINDS = Object.freeze(['dailyModule', 'dailyCard', 'slot', 'furnace', 'contrast', 'foreshadowing', 'negative', 'dailyVector']);
export const DAILY_BATCH_AUDIENCE_KINDS = Object.freeze(['dailyModule', 'dailyCard', 'slot', 'furnace', 'contrast', 'foreshadowing', 'negative', 'dailyVector']);
const LOCAL_USER_PACK_ID = 'local_user_pack';
const BATCH_POLARITIES = new Set(['positive', 'negative', '*']);
const BATCH_AUDIENCES = new Set(['solo_ok', 'need_duo', 'need_group']);

const DAILY_KEY = Object.freeze({
  dailyModule: 'customModules', dailyCard: 'cards', slot: 'slots', furnace: 'furnaces',
  contrast: 'contrasts', foreshadowing: 'foreshadowings', negative: 'negatives', dailyVector: 'vectors',
});
const STORY_KEY = Object.freeze({
  storyTheme: 'customThemes', storyThemeCard: 'themeCards', storyVector: 'vectors', storyDimension: 'vectors',
  skeleton: 'skeletons', blueprint: 'blueprints', twist: 'twists', endingTone: 'endingTones', gravityRef: 'gravityRefs',
});

export function kindSupportsPolarity(kind) { return DAILY_BATCH_POLARITY_KINDS.includes(kind); }
export function kindSupportsAudience(kind) { return DAILY_BATCH_AUDIENCE_KINDS.includes(kind); }

/** 只有本地创作包里的非幽灵条目允许批量删除；导入包与官方条目永不解包删除。 */
export function isPureCustomEntry(entry) {
  const item = entry && entry.item;
  return Boolean(item && item._ghost !== true && item._packId === LOCAL_USER_PACK_ID);
}

/**
 * 批量切换某个字段的纯动作生成器：
 * - 本地自建：update；
 * - 官方/官方覆盖：override（字段设为 undefined 表示跟随默认/继承）；
 * - 导入的其他扩展包/幽灵：跳过，避免越权改写别的包；历史兼容的本地自建/官方覆盖仍可写。
 */
export function buildBatchFieldAction(entry, field, value) {
  const kind = String(entry?.kind || '');
  const item = entry?.item;
  if (!item || !kind) return { ok: false, reason: 'invalid' };
  if (field === 'polarity' ? !kindSupportsPolarity(kind) : field === 'audience' ? !kindSupportsAudience(kind) : true) {
    return { ok: false, reason: 'unsupported' };
  }
  const clear = value === undefined || value === 'default' || value === '';
  const normalized = clear ? undefined : String(value);
  if (!clear && field === 'polarity' && !BATCH_POLARITIES.has(normalized)) return { ok: false, reason: 'invalid' };
  if (!clear && field === 'audience' && !BATCH_AUDIENCES.has(normalized)) return { ok: false, reason: 'invalid' };
  const patch = { [field]: normalized };
  const packId = String(item._packId || '');
  const source = String(item._source || '');
  const localCustom = isPureCustomEntry(entry) || (!packId && source === 'custom' && item._ghost !== true);
  if (localCustom) {
    return { ok: true, action: { type: 'update', kind, item, value: patch } };
  }
  if (!item._ghost && !packId && (source === 'official' || source === 'override' || source === 'disabled')) {
    if (!item.id) return { ok: false, reason: 'invalid' };
    return { ok: true, action: { type: 'override', kind, id: item.id, patch } };
  }
  return { ok: false, reason: 'protected' };
}

export function buildBatchToggleAction(entry, enable) {
  const kind = String(entry?.kind || '');
  const item = entry?.item;
  if (!kind || !item || item._ghost === true) return { ok: false, reason: 'protected' };
  return { ok: true, action: { type: enable ? 'enable' : 'disable', kind, item } };
}

export function buildBatchDeleteAction(entry) {
  const kind = String(entry?.kind || '');
  if (!kind || !isPureCustomEntry(entry)) return { ok: false, reason: 'protected' };
  return { ok: true, action: { type: 'delete', kind, item: entry.item } };
}

/** 为一次批量写入生成动作计划；每个选中项最多一个动作，失败项单独统计。 */
export function buildBatchWritePlan(entries, request = {}) {
  const list = Array.isArray(entries) ? entries : [];
  const type = String(request.type || '');
  const actions = [];
  const skipped = [];
  for (const entry of list) {
    if (!entry || !entry.key) continue;
    let built;
    if (type === 'enable' || type === 'disable') built = buildBatchToggleAction(entry, type === 'enable');
    else if (type === 'delete') built = buildBatchDeleteAction(entry);
    else if (type === 'polarity' || type === 'audience') built = buildBatchFieldAction(entry, type, request.value);
    else built = { ok: false, reason: 'invalid' };
    if (built.ok) actions.push({ entry, action: built.action });
    else skipped.push({ key: entry.key, reason: built.reason || 'invalid' });
  }
  return { actions, skipped };
}

/** 点击/Shift 点击的选择集合更新（保持首次选中顺序，便于稳定导出）。 */
export function updateBatchSelection(selected, orderedKeys, key, options = {}) {
  const current = Array.isArray(selected) ? selected.filter((x) => typeof x === 'string') : [];
  const order = Array.isArray(orderedKeys) ? orderedKeys : [];
  if (!key) return current;
  const next = new Set(current);
  const checked = options.checked !== false;
  const anchor = options.anchorKey;
  if (options.shiftKey && anchor && order.includes(anchor) && order.includes(key)) {
    const from = order.indexOf(anchor);
    const to = order.indexOf(key);
    const lo = Math.min(from, to), hi = Math.max(from, to);
    for (let i = lo; i <= hi; i += 1) {
      if (checked) next.add(order[i]); else next.delete(order[i]);
    }
    return order.filter((k) => next.has(k));
  }
  if (checked) next.add(key); else next.delete(key);
  return order.filter((k) => next.has(k)).concat([...next].filter((k) => !order.includes(k)));
}

/** 反选当前筛选结果。 */
export function invertBatchSelection(selected, orderedKeys) {
  const current = new Set(Array.isArray(selected) ? selected : []);
  return (Array.isArray(orderedKeys) ? orderedKeys : []).filter((k) => !current.has(k));
}

/** 深层剥离 _source/_packId/_disabled 等合并视图元字段，保留业务字段。 */
export function stripInternalFields(value) {
  if (Array.isArray(value)) return value.map(stripInternalFields);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (k.startsWith('_')) continue;
    out[k] = stripInternalFields(v);
  }
  return out;
}

/**
 * 把选中的工坊条目打包为 FateWeavePack v1 结构（保存原 id/polarity/audience/三轨）。
 * @param {Array<{key:string,kind:string,item:object}>} entries
 */
export function buildSelectedPack(entries, options = {}) {
  const now = typeof options.now === 'number' ? options.now : Date.now();
  const packId = String(options.packId || `ws_selected_${now.toString(36)}`).replace(/[^\w-]/g, '_') || 'ws_selected';
  const pack = {
    schema: 'fate_weave_pack_v1', packId,
    name: String(options.name || '工坊批量导出').slice(0, 80),
    version: '1.0.0', author: 'Fate & Weave 创意工坊',
    description: '从创意工坊批量管理模式导出的选中条目', enabled: true,
    updatedAt: new Date(now).toISOString(),
    daily: { customModules: [], cards: [], slotTables: {}, slots: [], furnaces: [], contrasts: [], foreshadowings: [], negatives: [], vectors: [] },
    storyArc: { customThemes: [], themeCards: [], vectors: [], skeletons: [], blueprints: [], twists: [], endingTones: [], gravityRefs: [] },
  };
  const seen = new Set();
  const queue = (entries || []).filter((entry) => entry && entry.kind && entry.item).slice();
  const lookup = new Map();
  for (const extra of [...(options.availableEntries || []), ...queue]) {
    if (extra && extra.key) lookup.set(extra.key, extra);
  }
  const addDependency = (kind, id, fallback) => {
    if (!id) return;
    const dep = lookup.get(`${kind}:${id}`) || (fallback ? lookup.get(fallback) : null);
    if (dep && !seen.has(dep.key)) queue.push(dep);
  };
  for (let qi = 0; qi < queue.length; qi += 1) {
    const entry = queue[qi];
    if (!entry || !entry.kind || !entry.item || seen.has(entry.key)) continue;
    seen.add(entry.key);
    if (entry.kind === 'storyThemeCard' && entry.item.moduleId) addDependency('storyTheme', entry.item.moduleId);
    if (entry.kind === 'blueprint') {
      const item = entry.item;
      if (item.skeletonId) addDependency('skeleton', item.skeletonId);
      for (const t of Array.isArray(item.themes) ? item.themes : []) {
        const tid = typeof t === 'string' ? t : t?.id;
        if (tid) addDependency('storyTheme', tid);
      }
    }
    const clean = stripInternalFields(entry.item);
    if (entry.kind === 'slotTable') {
      const name = String(clean.name || entry.item.name || '').trim();
      const words = Array.isArray(clean.words) ? clean.words.slice() : [];
      if (name && words.length) pack.daily.slotTables[name] = words;
      continue;
    }
    if (DAILY_KEY[entry.kind]) pack.daily[DAILY_KEY[entry.kind]].push(clean);
    else if (STORY_KEY[entry.kind]) pack.storyArc[STORY_KEY[entry.kind]].push(clean);
  }
  return pack;
}
