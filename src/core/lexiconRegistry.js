/**
 * 统一词库叠加注册表（v1.4.0）。
 *
 * 官方词库只读：每次合并都产出新对象，绝不修改 baseData 或 globalSettings.workshop 的原始内容。
 * Overlay 顺序：官方 → officialOverrides → 已安装扩展包（enabled=false 仍可查看但标记 _disabled）
 * → 旧版 customCards（兼容 v1.3.2 的自定义卡接口）。
 */
import {
  FATE_WEAVE_PACK_SCHEMA,
  LOCAL_USER_PACK_ID,
  MODULE_ORDER,
  normalizeItemAudience,
  normalizePolarity,
} from '../constants.js';
import {
  normalizeDailyCard,
  normalizeDailyModule,
  normalizeFateWeavePack,
} from './workshopModel.js';

const META_KEYS = ['_source', '_packId', '_disabled'];
const OFFICIAL_THEME_FAMILIES = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
let registryVersion = 1;
let dailyCache = new WeakMap();
let storyCache = new WeakMap();

/** 返回当前词库注册表版本号（每次工坊变更递增，用于 O(1) 缓存校验）。 */
export function getLexiconRegistryVersion() {
  return registryVersion;
}

/** 每次工坊增删改、改写、恢复原版、开关/导入/卸载包后调用，下一次读取立即重建合并视图。 */
export function invalidateLexiconCache() {
  registryVersion += 1;
  dailyCache = new WeakMap();
  storyCache = new WeakMap();
}

function stripMeta(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const out = { ...value };
  for (const key of META_KEYS) delete out[key];
  return out;
}

function withMeta(value, source, packId, disabled = false) {
  const out = { ...stripMeta(value), _source: source, _disabled: disabled === true };
  if (packId) out._packId = packId;
  return out;
}

function toMapBy(list, key = 'id') {
  const map = new Map();
  for (const item of Array.isArray(list) ? list : []) {
    if (item && typeof item === 'object' && item[key]) map.set(String(item[key]), item);
  }
  return map;
}

function uniqueStrings(list) {
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    if (typeof item !== 'string' || !item) continue;
    if (!out.includes(item)) out.push(item);
  }
  return out;
}

function asObj(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function packsOf(gs) {
  const ws = asObj(gs?.workshop);
  if (!Array.isArray(ws.packs)) return [];
  return ws.packs.map((p, i) => normalizeFateWeavePack(p, i)).filter(Boolean);
}

function disabledOf(gs, scope) {
  const ws = asObj(gs?.workshop);
  const set = new Set(uniqueStrings(ws.disabledIds?.[scope]));
  if (scope === 'daily') for (const id of uniqueStrings(gs?.blockedCardsGlobal)) set.add(id);
  return set;
}

function overrideMapOf(gs, scope) {
  const ws = asObj(gs?.workshop);
  return asObj(ws.officialOverrides?.[scope]);
}

function lookupOverride(map, buckets, id) {
  for (const bucket of buckets) {
    const key = `${bucket}:${id}`;
    if (map[key] && typeof map[key] === 'object' && !Array.isArray(map[key])) return map[key];
  }
  const bare = map[id];
  return bare && typeof bare === 'object' && !Array.isArray(bare) ? bare : null;
}

function applyOverride(value, override, buckets, map, id) {
  const hit = override || lookupOverride(map, buckets, id);
  if (!hit) return value;
  return withMeta({ ...stripMeta(value), ...stripMeta(hit), id: value.id ?? id }, 'override', value?._packId || '', false);
}

function hashMix(h, str) {
  let out = h >>> 0;
  const s = String(str ?? '');
  for (let i = 0; i < s.length; i += 1) {
    out = Math.imul(out ^ s.charCodeAt(i), 16777619) >>> 0;
  }
  return out;
}

function hashValue(h, v) {
  if (v === null || v === undefined) return hashMix(h, '_');
  const t = typeof v;
  if (t !== 'object') return hashMix(h, `${t[0]}:${v}`);
  if (Array.isArray(v)) {
    let out = hashMix(h, `[${v.length}`);
    for (let i = 0; i < v.length; i += 1) out = hashValue(out, v[i]);
    return out;
  }
  let out = hashMix(h, '{');
  for (const key of Object.keys(v)) {
    out = hashMix(out, key);
    out = hashValue(out, v[key]);
  }
  return out;
}

/**
 * 轻量版本号 + 哈希缓存键：避免每次读取对整份 workshop 做 JSON.stringify 分配大字符串，
 * 同时兼容历史测试原地修改 gs 后未显式调用 invalidateLexiconCache() 的情况。
 */
function cacheKey(gs) {
  const ws = gs?.workshop || null;
  let h = hashMix(2166136261, registryVersion);
  h = hashValue(h, ws);
  h = hashValue(h, Array.isArray(gs?.customCards) ? gs.customCards : []);
  h = hashValue(h, Array.isArray(gs?.blockedCardsGlobal) ? gs.blockedCardsGlobal : []);
  return `${registryVersion}:${h.toString(36)}`;
}

function dailyKey(gs) {
  return cacheKey(gs);
}

function filterActive(list, activeOnly) {
  if (!activeOnly) return list;
  return list.filter((item) => item && item._disabled !== true);
}

function publicMeta(result) {
  const out = {};
  for (const [key, value] of Object.entries(result)) {
    if (key === '_meta') continue;
    out[key] = value;
  }
  return out;
}

// ---------- 日常合并 ----------

function buildDailyMerged(baseDaily, gs, activeOnly) {
  const poolBase = baseDaily?.singleTurnPool || baseDaily || {};
  const slotBase = baseDaily?.furnaceAndSlots || baseDaily || {};
  const packs = packsOf(gs);
  const overrides = overrideMapOf(gs, 'daily');
  const disabled = disabledOf(gs, 'daily');
  const catalog = [];
  for (const p of packs) {
    const packDisabled = p.enabled === false;
    for (const mod of p.daily.customModules) {
      const existingIdx = catalog.findIndex((x) => x.id === mod.id);
      if (existingIdx >= 0) {
        if (packDisabled) continue;
        catalog[existingIdx] = { ...mod, _packId: p.packId, _disabled: disabled.has(mod.id) };
      } else {
        catalog.push({ ...mod, _packId: p.packId, _disabled: packDisabled || disabled.has(mod.id) });
      }
    }
  }
  const baseModules = Array.isArray(poolBase.modules) ? poolBase.modules : [];
  const moduleMap = new Map();
  for (const raw of baseModules) {
    const mod = {
      ...raw,
      polarity: normalizePolarity(raw?.polarity, 'positive'),
      audience: normalizeItemAudience(raw?.audience, 'need_duo'),
    };
    const cards = (Array.isArray(mod.cards) ? mod.cards : []).map((card, i) => {
      const id = String(card?.id || `${mod.id}_${i + 1}`);
      const disabledCard = disabled.has(id);
      // 官方卡片保持原始形状（只在最外层附加来源元数据），避免改动已发布的提示词/测试夹具字段。
      return withMeta({
        ...card,
        id,
        moduleId: card?.moduleId || mod.id,
        polarity: normalizePolarity(card?.polarity, mod.polarity),
        audience: normalizeItemAudience(card?.audience, mod.audience),
      }, 'official', '', disabledCard);
    });
    const modDisabled = disabled.has(mod.id);
    let modOut = {
      ...stripMeta(mod),
      id: mod.id,
      moduleId: mod.id,
      category: mod.category || 'official',
      cards,
    };
    const over = lookupOverride(overrides, ['module', 'modules'], mod.id);
    if (over) {
      modOut = withMeta({ ...modOut, ...stripMeta(over), id: mod.id, cards }, 'override', '', modDisabled);
    } else {
      modOut = withMeta(modOut, 'official', '', modDisabled);
    }
    for (const c of modOut.cards) {
      c.moduleId = mod.id;
      const co = lookupOverride(overrides, ['card', 'cards'], c.id);
      if (co) {
        const merged = withMeta({ ...stripMeta(c), ...stripMeta(co), id: c.id, moduleId: mod.id }, 'override', '', c._disabled);
        modOut.cards[modOut.cards.indexOf(c)] = merged;
      }
    }
    moduleMap.set(mod.id, modOut);
  }
  // 自定义大类（来自所有包；未启用包的条目仍保留在完整视图，但标记 _disabled）。
  // 与内置/官方大类同 ID 时保留内置模块；自定义包之间按启用顺序后者覆盖前者，禁用包不遮挡。
  for (const p of packs) {
    const packDisabled = p.enabled === false;
    for (const mod of p.daily.customModules) {
      const existing = moduleMap.get(mod.id);
      if (existing) {
        if (existing._source === 'official' || existing._source === 'override') continue;
        if (packDisabled) continue;
      }
      const next = withMeta({
        ...mod,
        polarity: normalizePolarity(mod.polarity, 'positive'),
        audience: normalizeItemAudience(mod.audience, 'need_duo'),
        moduleId: mod.id,
        cards: existing?.cards || [],
        category: existing?.category || 'custom',
        _packId: p.packId,
      }, 'custom', p.packId, packDisabled || disabled.has(mod.id));
      moduleMap.set(mod.id, next);
    }
  }

  const addCard = (rawCard, source, packId, packEnabled) => {
    if (!rawCard?.id || !rawCard?.moduleId) return;
    const target = moduleMap.get(rawCard.moduleId);
    if (!target) return;
    const sourceCard = source === 'custom'
      ? {
        ...rawCard,
        polarity: normalizePolarity(rawCard.polarity, '*'),
        // 自建卡缺省 audience 跟随所属模块；模块未标注时按 need_duo 兜底。
        audience: normalizeItemAudience(rawCard.audience || target.audience, 'need_duo'),
      }
      : rawCard;
    const idx = target.cards.findIndex((c) => c.id === rawCard.id);
    // 禁用包不覆盖、不删除任何已生效条目（官方 / 官方覆盖 / 更早启用的自定义包）；
    // 只在完整视图中保留同 ID 未被占用的条目供工坊管理查看。
    if (packEnabled === false && idx >= 0) return;
    const disabledCard = packEnabled === false || disabled.has(rawCard.id)
      || (source === 'custom' && target._disabled === true)
      || (idx >= 0 && target.cards[idx]._disabled === true && source === 'custom' && packEnabled !== true);
    const marked = withMeta({
      ...stripMeta(sourceCard),
      id: sourceCard.id,
      moduleId: sourceCard.moduleId,
      index: sourceCard.index ?? (idx >= 0 ? target.cards[idx].index : target.cards.length),
    }, source, packId, disabledCard);
    if (idx >= 0) target.cards[idx] = marked;
    else target.cards.push(marked);
  };

  for (const p of packs) {
    for (const card of p.daily.cards) addCard(card, 'custom', p.packId, p.enabled === false ? false : true);
  }

  // v1.3.2 兼容：旧 customCards 仍在运行时叠加；与包内/官方同 ID 时以旧字段为准（旧工作台编辑会写这里）。
  const legacyCards = Array.isArray(gs?.customCards) ? gs.customCards : [];
  legacyCards.forEach((raw, i) => {
    const card = normalizeDailyCard({ ...raw, moduleId: raw?.moduleId || '' }, i);
    if (!card) return;
    const target = moduleMap.get(card.moduleId);
    if (!target) return;
    const idx = target.cards.findIndex((c) => c.id === card.id);
    const disabledCard = disabled.has(card.id) || (idx >= 0 && target.cards[idx]._disabled === true && target._disabled);
    const marked = withMeta(card, 'custom', LOCAL_USER_PACK_ID, disabledCard);
    if (idx >= 0) target.cards[idx] = marked;
    else target.cards.push(marked);
  });

  const finalModules = [...moduleMap.values()].map((mod) => {
    const modDisabled = disabled.has(mod.id) || mod._disabled === true;
    const cards = mod.cards.map((c) => ({ ...c, _disabled: modDisabled || c._disabled === true || disabled.has(c.id) }));
    return { ...mod, _disabled: modDisabled, cards };
  });

  const mergeList = (baseList, packLists, buckets, mapper) => {
    const map = new Map();
    // 优先级：官方内置 < 已启用的官方覆盖 < 按顺序生效的已启用自定义包。
    // 官方覆盖先落到官方条目上，随后启用包可覆盖它；禁用包不参与任何生效覆盖。
    for (let i = 0; i < (Array.isArray(baseList) ? baseList.length : 0); i += 1) {
      const raw = baseList[i];
      if (!raw || typeof raw !== 'object') continue;
      const id = String(raw.id || `${buckets[0]}_${i + 1}`);
      const baseItem = withMeta({ ...raw, id }, 'official', '', disabled.has(id));
      const over = lookupOverride(overrides, buckets, id);
      map.set(id, over
        ? withMeta({ ...stripMeta(baseItem), ...stripMeta(over), id }, 'override', '', baseItem._disabled === true)
        : baseItem);
    }
    for (const [list, pack] of packLists) {
      const packDisabled = pack.enabled === false;
      for (const raw of Array.isArray(list) ? list : []) {
        if (!raw || typeof raw !== 'object') continue;
        const id = String(raw.id || '');
        if (!id) continue;
        const mapped = mapper ? mapper(raw) : raw;
        if (!mapped) continue;
        // 禁用包不遮挡、不删除官方 / 官方覆盖 / 更早启用的自定义包；仅在完整视图保留未占用条目。
        if (packDisabled && map.has(id)) continue;
        map.set(id, withMeta({ ...mapped, id }, 'custom', pack.packId, packDisabled || disabled.has(id)));
      }
    }
    return [...map.values()];
  };

  // v7.1：旧自建包 / 旧版向量缺少极性与人数标签时在合并边界补安全默认值，
  // 只补不覆盖，保证 `FateWeavePack v1` 仍可参与两级抽选。
  const mergeVectors = (raw) => ({
    ...raw,
    polarity: normalizePolarity(raw.polarity, '*'),
    audience: normalizeItemAudience(raw.audience, 'need_duo'),
  });
  const mergeSeeds = (raw) => {
    const polarity = normalizePolarity(raw.polarity, '*');
    const out = {
      ...raw,
      polarity,
      audience: normalizeItemAudience(raw.audience, 'need_duo'),
    };
    // v7.1：负面伏笔三轨（ferment / stalemate / erupt）缺失时补空串，旧包仍可导入与编辑。
    const base = raw.branches && typeof raw.branches === 'object' && !Array.isArray(raw.branches) ? raw.branches : {};
    const branches = { ...base };
    for (const key of ['ferment', 'stalemate', 'erupt']) {
      if (typeof branches[key] !== 'string') branches[key] = '';
    }
    out.branches = branches;
    return out;
  };
  const mergeContrast = (raw) => ({
    ...raw,
    polarity: normalizePolarity(raw.polarity, '*'),
    audience: normalizeItemAudience(raw.audience, 'need_duo'),
  });
  const mergeConstraints = (raw) => ({
    ...raw,
    polarity: normalizePolarity(raw.polarity, '*'),
    audience: normalizeItemAudience(raw.audience, 'need_duo'),
  });
  const mergeSlots = (raw) => ({
    ...raw,
    polarity: normalizePolarity(raw.polarity, '*'),
    audience: normalizeItemAudience(raw.audience, 'need_duo'),
  });
  const gravityDimensions = mergeList(poolBase.gravityDimensions, packs.map((p) => [p.daily.vectors, p]), ['vector', 'vectors', 'dimension', 'gravityDimension'], mergeVectors);
  const delayedSeeds = mergeList(poolBase.delayedSeeds, packs.map((p) => [p.daily.foreshadowings, p]), ['foreshadowing', 'foreshadowings', 'delayedSeed'], mergeSeeds);
  const contrastFormulas = mergeList(poolBase.contrastFormulas, packs.map((p) => [p.daily.contrasts, p]), ['contrast', 'contrasts'], mergeContrast);
  const negativeConstraints = mergeList(poolBase.negativeConstraints, packs.map((p) => [p.daily.negatives, p]), ['negative', 'negatives', 'negativeConstraint'], mergeConstraints);
  const slotTemplates = mergeList(slotBase.slotTemplates, packs.map((p) => [p.daily.slots, p]), ['slot', 'slots', 'slotTemplate'], mergeSlots);

  // 伏笔对象里的 content 字段可能沿用旧名；原样保留，不强行重命名。
  const slotBanks = {};
  const disabledSlotBanks = new Set();
  const disabledBankPlaceholders = new Set();
  const baseBanks = asObj(slotBase.slotBanks);
  for (const [name, lines] of Object.entries(baseBanks)) {
    const key = String(name);
    const bankDisabled = disabled.has(key) || disabled.has(`slotTable:${key}`);
    if (bankDisabled) {
      if (!activeOnly) {
        disabledSlotBanks.add(key);
        slotBanks[key] = uniqueStrings(lines);
      }
      continue;
    }
    const overrideVal = overrides[`slotTable:${key}`] ?? overrides[`slotBank:${key}`] ?? overrides[`slotTables:${key}`];
    if (Array.isArray(overrideVal)) slotBanks[key] = uniqueStrings(overrideVal);
    else slotBanks[key] = uniqueStrings(lines);
  }
  for (const p of packs) {
    for (const [name, lines] of Object.entries(p.daily.slotTables)) {
      const key = String(name);
      const bankDisabled = p.enabled === false || disabled.has(key) || disabled.has(`slotTable:${key}`);
      if (bankDisabled) {
        if (!activeOnly) {
          disabledSlotBanks.add(key);
          if (!slotBanks[key]) {
            slotBanks[key] = uniqueStrings(lines);
            disabledBankPlaceholders.add(key);
          }
        }
        continue;
      }
      // 较早的禁用包只留下完整视图占位；启用包接管同一词表时移除禁用占位再追加，避免禁用词混入生效视图。
      if (disabledBankPlaceholders.has(key)) {
        delete slotBanks[key];
        disabledBankPlaceholders.delete(key);
      }
      const incoming = uniqueStrings(lines);
      const merged = uniqueStrings([...(slotBanks[key] || []), ...incoming]);
      slotBanks[key] = merged;
    }
  }

  const furnace = {};
  const baseFurnace = asObj(slotBase.furnace);
  for (const [key, group] of Object.entries(baseFurnace)) {
    if (!group || typeof group !== 'object') continue;
    const id = String(group.id || key);
    if (disabled.has(id)) {
      if (!activeOnly) furnace[key] = withMeta({ ...group, id }, 'official', '', true);
      continue;
    }
    const out = withMeta({ ...group, id }, 'official', '', false);
    const over = lookupOverride(overrides, ['furnace', 'furnaces'], id);
    furnace[key] = over ? withMeta({ ...stripMeta(group), ...stripMeta(over), id }, 'override', '', false) : out;
  }
  for (const p of packs) {
    for (const group of p.daily.furnaces) {
      if (!group?.id) continue;
      if (disabled.has(group.id)) continue;
      const out = withMeta({ ...group, id: group.id }, 'custom', p.packId, p.enabled === false);
      // 官方 7 个熔炉轨道键（general/intimate/...）永远优先；导入包若误用同 ID，
      // 改存到独立键，避免覆盖官方熔炉池，同时仍能被自定义池选择。
      const officialTrackKeys = new Set([
        ...Object.keys(baseFurnace),
        ...Object.values(baseFurnace).map((g) => String(g?.id || '')),
      ].filter(Boolean));
      const furnaceKey = officialTrackKeys.has(group.id)
        ? `${group.id}__custom_${p.packId || 'pack'}`
        : group.id;
      if (p.enabled === false) {
        if (!activeOnly && !furnace[furnaceKey]) furnace[furnaceKey] = out;
        continue;
      }
      furnace[furnaceKey] = out;
    }
  }

  const activeModules = filterActive(finalModules, activeOnly).map((mod) => ({
    ...mod,
    cards: filterActive(mod.cards, activeOnly),
  }));
  const activeSlotBanks = {};
  for (const [name, lines] of Object.entries(slotBanks)) activeSlotBanks[name] = lines;
  const activeFurnace = {};
  for (const [key, group] of Object.entries(furnace)) {
    if (activeOnly && group._disabled === true) continue;
    activeFurnace[key] = group;
  }
  const result = {
    modules: activeModules,
    gravityDimensions: filterActive(gravityDimensions, activeOnly),
    delayedSeeds: filterActive(delayedSeeds, activeOnly),
    contrastFormulas: filterActive(contrastFormulas, activeOnly),
    negativeConstraints: filterActive(negativeConstraints, activeOnly),
    slotTemplates: filterActive(slotTemplates, activeOnly),
    slotBanks: activeSlotBanks,
    furnace: activeFurnace,
    // 别名（供工坊/校验器读取）
    customModules: catalog.filter((m) => !activeOnly || m._disabled !== true),
    vectors: filterActive(gravityDimensions, activeOnly),
    slots: filterActive(slotTemplates, activeOnly),
    slotTables: activeSlotBanks,
    contrasts: filterActive(contrastFormulas, activeOnly),
    foreshadowings: filterActive(delayedSeeds, activeOnly),
    negatives: filterActive(negativeConstraints, activeOnly),
    _meta: {
      activeOnly,
      modulo: finalModules.length,
      customModuleCount: catalog.length,
      installedPackIds: packs.map((p) => p.packId).filter(Boolean),
      disabledSlotBanks: [...disabledSlotBanks],
    },
  };
  return result;
}

/**
 * 合并日常词库。baseDaily 可传完整 baseData（含 singleTurnPool/furnaceAndSlots）或扁平日常对象。
 * 默认返回完整视图（含屏蔽项，_disabled 标记），运行引擎请传 activeOnly:true。
 */
export function getMergedDailyLexicon(baseDaily, globalSettings, options = {}) {
  const activeOnly = options.activeOnly === true;
  const key = `${activeOnly ? 'a' : 'f'}|${dailyKey(globalSettings)}`;
  let byKey = dailyCache.get(baseDaily);
  if (!byKey) {
    byKey = new Map();
    dailyCache.set(baseDaily, byKey);
  }
  if (byKey.has(key)) return byKey.get(key);
  const merged = buildDailyMerged(baseDaily, globalSettings, activeOnly);
  if (merged && typeof merged === 'object' && merged._meta) {
    merged._meta.registryVersion = registryVersion;
  }
  byKey.set(key, merged);
  return merged;
}

export function getActiveDailyLexicon(baseDaily, globalSettings) {
  return getMergedDailyLexicon(baseDaily, globalSettings, { activeOnly: true });
}

// ---------- 故事链合并 ----------

function buildStoryMerged(baseStory, gs, activeOnly) {
  const base = baseStory?.storyLexicon || baseStory || {};
  const packs = packsOf(gs);
  const overrides = overrideMapOf(gs, 'storyArc');
  const disabled = disabledOf(gs, 'storyArc');
  const baseById = (list) => new Map((Array.isArray(list) ? list : []).map((x) => [String(x?.id || ''), x]).filter(([id]) => id));

  const themeMap = new Map();
  for (const raw of Array.isArray(base.modules) ? base.modules : []) {
    if (!raw?.id) continue;
    const modOut = withMeta({ ...stripMeta(raw) }, 'official', '', disabled.has(raw.id));
    const phases = {};
    const srcPhases = asObj(raw.phases);
    for (const p of ['P1', 'P2', 'P3', 'P4']) {
      const rawPhase = srcPhases[p];
      const list = Array.isArray(rawPhase) ? rawPhase
        : (Array.isArray(srcPhases[p]?.cards) ? srcPhases[p].cards : []);
      phases[p] = list.map((card, i) => {
        const id = String(card?.id || `${raw.id}_${p}_${String(i + 1).padStart(3, '0')}`);
        const marked = withMeta({ ...stripMeta(card), id, moduleId: raw.id, phase: p }, 'official', '', disabled.has(id));
        const over = lookupOverride(overrides, ['themeCard', 'card', 'cards'], id);
        return over ? withMeta({ ...stripMeta(marked), ...stripMeta(over), id, moduleId: raw.id, phase: p }, 'override', '', marked._disabled) : marked;
      });
    }
    modOut.phases = phases;
    modOut.count = Object.values(phases).reduce((n, list) => n + list.length, 0);
    const over = lookupOverride(overrides, ['theme', 'themes', 'module', 'modules'], raw.id);
    themeMap.set(raw.id, over ? withMeta({ ...stripMeta(modOut), ...stripMeta(over), id: raw.id, phases }, 'override', '', modOut._disabled) : modOut);
  }

  // 自定义题材（含内联 phases）
  for (const p of packs) {
    const packDisabled = p.enabled === false;
    for (const theme of p.storyArc.customThemes) {
      // 禁用包不得覆盖官方 / 官方覆盖 / 更早启用的自定义题材；未占用时留在完整视图供管理查看。
      if (packDisabled && themeMap.has(theme.id)) continue;
      const modOut = withMeta({
        ...theme,
        id: theme.id,
        family: 'custom',
        familyName: theme.familyName || '自定义题材',
      }, 'custom', p.packId, packDisabled || disabled.has(theme.id));
      const phases = {};
      for (const ph of ['P1', 'P2', 'P3', 'P4']) {
        phases[ph] = (theme.phases?.[ph] || []).map((card) => (
          withMeta({ ...card, id: card.id, moduleId: theme.id, phase: ph }, 'custom', p.packId, modOut._disabled || disabled.has(card.id))
        ));
      }
      modOut.phases = phases;
      modOut.count = Object.values(phases).reduce((n, l) => n + l.length, 0);
      themeMap.set(theme.id, modOut);
    }
  }

  // themeCards：给官方或自定义题材追加/覆盖单卡。
  for (const p of packs) {
    const packDisabled = p.enabled === false;
    for (const card of p.storyArc.themeCards) {
      const target = themeMap.get(card.moduleId);
      if (!target) continue;
      const phase = ['P1', 'P2', 'P3', 'P4'].includes(card.phase) ? card.phase : 'P1';
      const found = [];
      for (const ph of ['P1', 'P2', 'P3', 'P4']) {
        const idx = target.phases[ph].findIndex((c) => c.id === card.id);
        if (idx >= 0) found.push([ph, idx]);
      }
      // 禁用包不得删除、移动、遮挡官方 / 官方覆盖 / 更早启用的题材卡；
      // 仅当同 ID 不存在时把它作为禁用项保留在完整视图中。
      if (packDisabled && found.length > 0) continue;
      const marked = withMeta({ ...card, moduleId: target.id, phase }, 'custom', p.packId, packDisabled || target._disabled || disabled.has(card.id));
      if (found.length > 0) {
        const [oldPh, idx] = found[0];
        target.phases[oldPh].splice(idx, 1);
      }
      target.phases[phase].push(marked);
      target.count = Object.values(target.phases).reduce((n, l) => n + l.length, 0);
    }
  }

  const dimensionMap = new Map();
  for (const raw of Array.isArray(base.dimensions) ? base.dimensions : []) {
    if (!raw?.id) continue;
    const dim = withMeta({ ...stripMeta(raw), id: raw.id }, 'official', '', disabled.has(raw.id));
    dim.vectors = (Array.isArray(raw.vectors) ? raw.vectors : []).map((v) => {
      const id = String(v?.id || '');
      const marked = withMeta({ ...stripMeta(v), id, dimId: raw.id }, 'official', '', disabled.has(id));
      const over = lookupOverride(overrides, ['vector', 'vectors', 'vectorItem', 'dimensionItem'], id);
      return over ? withMeta({ ...stripMeta(marked), ...stripMeta(over), id }, 'override', '', marked._disabled) : marked;
    });
    const over = lookupOverride(overrides, ['dimension', 'dimensions', 'vector', 'vectors'], raw.id);
    if (over) {
      Object.assign(dim, withMeta({ ...stripMeta(dim), ...stripMeta(over), id: raw.id, vectors: dim.vectors }, 'override', '', dim._disabled));
    }
    dimensionMap.set(raw.id, dim);
  }
  for (const p of packs) {
    const packDisabled = p.enabled === false;
    for (const raw of p.storyArc.vectors) {
      if (raw.dimensionId) {
        const dim = dimensionMap.get(raw.dimensionId);
        if (!dim) continue;
        const id = raw.id;
        if (!id) continue;
        const idx = dim.vectors.findIndex((v) => v.id === id);
        // 禁用包不得覆盖官方 / 官方覆盖 / 更早启用包的向量；未占用时留在完整视图供管理查看。
        if (packDisabled && idx >= 0) continue;
        const marked = withMeta({ id, text: raw.text, dimId: dim.id }, 'custom', p.packId, packDisabled || dim._disabled || disabled.has(id));
        if (idx >= 0) dim.vectors[idx] = marked;
        else dim.vectors.push(marked);
        continue;
      }
      const id = raw.id;
      if (!id) continue;
      const existing = dimensionMap.get(id);
      const incoming = (raw.vectors || []).map((v) => withMeta({
        id: v.id,
        text: v.text,
        dimId: id,
      }, 'custom', p.packId, packDisabled || disabled.has(id) || disabled.has(v.id)));
      if (existing && existing._disabled === true && !packDisabled && !disabled.has(id)) {
        // 较早禁用包留下的维度占位不应遮挡后续启用包的同 ID 维度。
        dimensionMap.set(id, withMeta({ ...raw, vectors: incoming }, 'custom', p.packId, false));
      } else if (existing) {
        for (const v of incoming) {
          const idx = existing.vectors.findIndex((x) => x.id === v.id);
          // 禁用包不得替换已有维度中的向量；未占用时以禁用项保留在完整视图。
          if (packDisabled && idx >= 0) continue;
          if (idx >= 0) existing.vectors[idx] = v;
          else existing.vectors.push(v);
        }
      } else {
        dimensionMap.set(id, withMeta({
          ...raw,
          vectors: incoming,
        }, 'custom', p.packId, packDisabled || disabled.has(id)));
      }
    }
  }

  const mergeAssets = (baseList, packKey, buckets, extra = () => ({})) => {
    const map = new Map();
    for (const raw of Array.isArray(baseList) ? baseList : []) {
      if (!raw?.id) continue;
      const item = withMeta({ ...stripMeta(raw), id: raw.id, ...extra(raw) }, 'official', '', disabled.has(raw.id));
      const over = lookupOverride(overrides, buckets, raw.id);
      map.set(raw.id, over ? withMeta({ ...stripMeta(item), ...stripMeta(over), id: raw.id }, 'override', '', item._disabled) : item);
    }
    for (const p of packs) {
      const packDisabled = p.enabled === false;
      for (const raw of p.storyArc[packKey] || []) {
        if (!raw?.id) continue;
        // 禁用包不得遮挡官方 / 官方覆盖 / 更早启用的自定义包；未占用时保留在完整视图供管理查看。
        if (packDisabled && map.has(raw.id)) continue;
        const item = withMeta({ ...stripMeta(raw), id: raw.id, ...extra(raw) }, 'custom', p.packId, packDisabled || disabled.has(raw.id));
        map.set(raw.id, item);
      }
    }
    return [...map.values()];
  };

  const skeletons = mergeAssets(base.skeletons, 'skeletons', ['skeleton', 'skeletons'], (raw) => ({
    beats: (raw.beats || []).map((b, i) => ({ ...b, beatIndex: i })),
  }));
  const blueprints = mergeAssets(base.blueprints, 'blueprints', ['blueprint', 'blueprints']);
  const twists = mergeAssets(base.twists, 'twists', ['twist', 'twists']);
  const endingTones = mergeAssets(base.endingTones, 'endingTones', ['endingTone', 'endingTones', 'tone', 'tones']);
  const gravityReferences = mergeAssets(base.gravityReferences, 'gravityRefs', ['gravityRef', 'gravityRefs', 'gravityReference']);
  const customSubplots = mergeAssets([], 'customSubplots', ['subplot', 'subplots', 'customSubplot', 'customSubplots']);

  const themes = [...themeMap.values()].map((theme) => {
    if (!activeOnly) return theme;
    return { ...theme, phases: Object.fromEntries(Object.entries(theme.phases).map(([ph, list]) => [ph, filterActive(list, activeOnly)])) };
  });
  const activeThemes = filterActive(themes, activeOnly).map((theme) => ({
    ...theme,
    phases: Object.fromEntries(Object.entries(theme.phases).map(([ph, list]) => [ph, filterActive(list, activeOnly)])),
  }));
  const dimensions = filterActive([...dimensionMap.values()], activeOnly).map((dim) => ({
    ...dim,
    vectors: filterActive(dim.vectors, activeOnly),
    count: filterActive(dim.vectors, activeOnly).length,
  }));
  const families = [...(Array.isArray(base.families) ? base.families : [])];
  if (!families.some((f) => f.id === 'custom')) families.push({ id: 'custom', name: '自定义题材' });

  return {
    version: base.version || '2.0',
    families,
    modules: activeThemes,
    dimensions,
    skeletons: filterActive(skeletons, activeOnly),
    blueprints: filterActive(blueprints, activeOnly),
    twists: filterActive(twists, activeOnly),
    endingTones: filterActive(endingTones, activeOnly),
    gravityReferences: filterActive(gravityReferences, activeOnly),
    customSubplots: filterActive(customSubplots, activeOnly),
    customThemes: activeThemes.filter((m) => m._source === 'custom'),
    _meta: {
      activeOnly,
      themeCount: activeThemes.length,
      customThemeCount: activeThemes.filter((m) => m._source === 'custom').length,
    },
  };
}

export function getMergedStoryLexicon(baseStory, globalSettings, options = {}) {
  const activeOnly = options.activeOnly === true;
  const key = `${activeOnly ? 'a' : 'f'}|${dailyKey(globalSettings)}`;
  let byKey = storyCache.get(baseStory);
  if (!byKey) {
    byKey = new Map();
    storyCache.set(baseStory, byKey);
  }
  if (byKey.has(key)) return byKey.get(key);
  const merged = buildStoryMerged(baseStory, globalSettings, activeOnly);
  if (merged && typeof merged === 'object' && merged._meta) {
    merged._meta.registryVersion = registryVersion;
  }
  byKey.set(key, merged);
  return merged;
}

export function getActiveStoryLexicon(baseStory, globalSettings) {
  return getMergedStoryLexicon(baseStory, globalSettings, { activeOnly: true });
}

// ---------- 单卡触发状态灯 ----------

const DAILY_TRACK_KEYS = ['cards', 'slots', 'furnace', 'contrast', 'foreshadowing', 'negativeConstraints'];
const STORY_PHASE_DRAW = Object.freeze({
  P1: ['P1', 'P2'],
  P2: ['P2', 'P1', 'P3'],
  P3: ['P3', 'P2'],
  P4: ['P4'],
});

function moduleWeightOf(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.max(0, value) : 0;
  if (value === 'x3') return 3;
  if (value === 'x2') return 2;
  if (value === 'x1') return 1;
  return 0;
}

function activeDomainSet(gs, chatState) {
  const packs = packsOf(gs);
  const customModules = [];
  for (const p of packs) {
    if (p.enabled === false) continue;
    for (const mod of p.daily.customModules) customModules.push(mod);
  }
  const blocks = asObj(chatState?.blocks);
  const locked = gs?.moduleLockEnabled === false ? new Set() : new Set(uniqueStrings(gs?.lockedModuleIds));
  // v7.1：31 个官方日常大类直接由常量表派生，避免硬编码 24 模块残留。
  const official = Object.fromEntries(MODULE_ORDER.map((mod) => [mod.id, [mod.domain]]));
  const catalog = new Map(Object.entries(official).map(([id, domains]) => [id, domains]));
  for (const mod of customModules) {
    const domains = Array.isArray(mod.domains) && mod.domains.length > 0 ? mod.domains : (mod.domain ? [mod.domain] : []);
    catalog.set(mod.id, domains);
  }
  const activeModules = [];
  const activeDomains = new Set();
  for (const [id, domains] of catalog) {
    if (locked.has(id)) continue;
    if (blocks[id] === 'blocked') continue;
    if (moduleWeightOf(blocks[id]) <= 0) continue;
    activeModules.push(id);
    for (const d of domains) activeDomains.add(d);
  }
  const customModuleMap = new Map(customModules.map((m) => [m.id, m]));
  const isPureSolo = activeModules.includes('solo_ambient')
    && activeModules.every((id) => id === 'solo_ambient' || customModuleMap.get(id)?.allowSolo === true);
  return { activeModules, activeDomains, isPureSolo, customModules: customModuleMap };
}

function domainMatches(domains, ctx, strict = false) {
  const list = Array.isArray(domains) ? domains : [];
  if (list.length === 0) return true;
  const hasWildcard = list.includes('*');
  if (hasWildcard) return !(strict && ctx.isPureSolo);
  return list.some((d) => ctx.activeDomains.has(d));
}

function dailyTrackOn(gs, trackKey) {
  if (trackKey === 'vectors') return gs?.dailyVectorEnabled !== false;
  const sub = asObj(gs?.dailySubModules);
  return sub[trackKey] !== false;
}

function normalizeInspectKind(kind) {
  const k = String(kind || '').toLowerCase();
  const map = {
    dailycard: 'dailyCard', card: 'dailyCard', dailymodule: 'dailyModule', module: 'dailyModule',
    slot: 'slot', slottemplate: 'slot', slottable: 'slotTable', slotbank: 'slotTable',
    furnace: 'furnace', contrast: 'contrast', foreshadowing: 'foreshadowing', foreshadow: 'foreshadowing',
    negative: 'negative', negatives: 'negative', negativeconstraints: 'negative',
    dailyvector: 'dailyVector', vector: 'dailyVector',
    storytheme: 'storyTheme', theme: 'storyTheme', storycard: 'storyCard', storyvector: 'storyVector',
    skeleton: 'skeleton', blueprint: 'blueprint', twist: 'twist', endingtone: 'endingTone', gravityref: 'gravityRef',
  };
  return map[k] || kind;
}

/**
 * 单卡触发状态灯：返回 { active, reason }。活跃时 reason 为空串。
 * 只读 globalSettings/chatState 与当前合并包，不读写任何运行状态。
 */
export function inspectItemTriggerStatus(kind, item, gs = {}, chatState = {}) {
  const normalizedKind = normalizeInspectKind(kind);
  const right = (msg) => ({ active: false, reason: msg });
  const yes = () => ({ active: true, reason: '' });
  if (!item || typeof item !== 'object') return right('条目不存在');
  if (gs?.enabled === false) return right('总开关已关闭');
  if (item._disabled === true) return right('已屏蔽或所属扩展包已停用');
  const disabled = disabledOf(gs, ['storyTheme', 'storyCard', 'storyVector', 'skeleton', 'blueprint', 'twist', 'endingTone', 'gravityRef'].includes(normalizedKind) ? 'storyArc' : 'daily');
  if (item.id && disabled.has(item.id)) return right('已在屏蔽列表中');

  const dailyKinds = ['dailyCard', 'dailyModule', 'slot', 'slotTable', 'furnace', 'contrast', 'foreshadowing', 'negative', 'dailyVector'];
  if (dailyKinds.includes(normalizedKind)) {
    if (chatState?.dailyEnabled === false) return right('本聊天的日常模块已关闭');
    const ctx = activeDomainSet(gs, chatState);
    const trackKeyByKind = {
      dailyCard: 'cards', dailyModule: 'cards', slot: 'slots', furnace: 'furnace', contrast: 'contrast',
      foreshadowing: 'foreshadowing', negative: 'negativeConstraints', dailyVector: 'vectors',
    };
    const trackKey = trackKeyByKind[normalizedKind];
    if (trackKey && !dailyTrackOn(gs, trackKey)) return right('对应日常分轨已关闭');
    if (normalizedKind === 'dailyCard' || normalizedKind === 'dailyModule') {
      const moduleId = normalizedKind === 'dailyModule' ? item.id : item.moduleId;
      if (!moduleId) return right('卡片缺少所属大类');
      if (ctx.activeModules.includes(moduleId)) return yes();
      const custom = ctx.customModules.get(moduleId);
      if (custom && custom._disabled) return right('所属自定义大类所属包已停用');
      if (ctx.activeModules.length === 0) return right('没有开启中的日常大类');
      return right('所属大类当前权重为关闭或已锁定');
    }
    if (normalizedKind === 'slot') {
      if (!domainMatches(item.domains, ctx, false)) return right('绑定的题材域当前未开启');
      if (ctx.isPureSolo && item.allowSolo !== true) return right('当前为纯单人独处态，该槽位未开放独处');
      return yes();
    }
    if (normalizedKind === 'furnace') {
      if (!domainMatches(item.domains, ctx, false)) return right('绑定的题材域当前未开启');
      return yes();
    }
    if (normalizedKind === 'contrast') {
      if (!domainMatches(item.domains, ctx, true)) return right('错频配方绑定的题材域当前未开启');
      return yes();
    }
    if (normalizedKind === 'foreshadowing' || normalizedKind === 'negative') {
      if (!domainMatches(item.domains, ctx, false)) return right('绑定的题材域当前未开启');
      return yes();
    }
    if (normalizedKind === 'dailyVector') {
      const chance = Number(gs?.dailyVectorChance);
      if (!Number.isFinite(chance) || chance <= 0) return right('叙事镜头概率为 0');
      if (ctx.isPureSolo && item.allowSolo === false) return right('当前为纯单人独处态，该镜头未开放独处');
      return yes();
    }
    if (normalizedKind === 'slotTable') {
      return yes();
    }
  }

  const arc = chatState?.activeArc || null;
  const storyKinds = ['storyTheme', 'storyCard', 'storyVector', 'skeleton', 'blueprint', 'twist', 'endingTone', 'gravityRef'];
  if (storyKinds.includes(normalizedKind)) {
    if (gs?.arcEnabled === false) return right('故事链模块已关闭');
    if (normalizedKind === 'blueprint') return right('蓝图仅在故事链开局预填时使用');
    if (!arc) return right('尚未开启故事链');
    if (arc.paused === true) return right('故事链已暂停');
  }
  if (normalizedKind === 'storyTheme') {
    const id = item.id;
    if ((arc.selectedThemes || []).some((t) => t.id === id)) return yes();
    return right('当前故事链未选择该题材');
  }
  if (normalizedKind === 'storyCard') {
    const themeId = item.moduleId || item._themeId;
    if (!(arc.selectedThemes || []).some((t) => t.id === themeId)) return right('所属题材未在当前故事链中');
    const beats = Array.isArray(arc.beats) ? arc.beats : [];
    const stage = Math.max(0, Math.min(beats.length - 1, Number(arc.stageIndex) || 0));
    const currentPhase = beats[stage]?.phase || 'P1';
    const allowed = STORY_PHASE_DRAW[currentPhase] || ['P1'];
    const cardPhase = item.phase || 'P1';
    if (!allowed.includes(cardPhase)) return right(`当前节拍阶段 ${currentPhase} 不抽 ${cardPhase} 牌`);
    return yes();
  }
  if (normalizedKind === 'storyVector') {
    return yes();
  }
  if (normalizedKind === 'skeleton') {
    if (arc.skeletonId === item.id) return yes();
    return right('当前故事链未使用该骨架');
  }
  if (normalizedKind === 'twist') {
    if (arc.twist?.id === item.id) return yes();
    return right('当前故事链未带这张暗牌');
  }
  if (normalizedKind === 'endingTone') {
    if (arc.endingTone === item.id) return yes();
    return right('当前故事链未选择该尾声');
  }
  if (normalizedKind === 'gravityRef') {
    return yes();
  }
  return right('未知条目类型');
}

export {
  DAILY_TRACK_KEYS,
  FATE_WEAVE_PACK_SCHEMA,
};
