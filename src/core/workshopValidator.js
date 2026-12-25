/**
 * 创意工坊共享校验器与温柔写卡体检（v1.4.0）。
 *
 * 纯函数、无 IO、无缓存、可在 Node 与浏览器端复用：
 * - validatePack(packJson, mergedLexiconOrCtx, options)：FateWeavePack v1 导入预检 / 单条保存预检；
 *   返回 { ok, errors, warnings, stats, packId, packName, version, upgrade, pack }。
 * - lintCardDraft(kind, draft, mergedLexiconOrCtx)：非阻塞温柔体检，返回 [{ level, message }]，永不 throw。
 * - buildPackExport(packJson, mergedLexiconOrCtx, options)：生成可下载/分享的规范 JSON 与文件名。
 *
 * 第二参兼容形态（稳健降级，不 throw）：
 *   { daily, storyArc }（UI 常用） / { daily, story } / getMergedDailyLexicon() 结果 /
 *   getMergedStoryLexicon() 结果 / 合并扁平对象 / { lexicon, dailyLexicon, storyLexicon, globalSettings } /
 *   原始 baseData { singleTurnPool, furnaceAndSlots, storyLexicon } / 上述任意组合或数组。
 *
 * 说明：校验器只“读”合并词库；不修改传入对象。pack 归一化复用 workshopModel.normalizeFateWeavePack，
 * 并在归一化前做少量无损别名对齐（text→template/sentence、requiredThemes→themes、
 * 自定义大类/题材/骨架自动前缀、蓝图引用别名、twist 的 type/twoStage 标记等）。
 */
import { FATE_WEAVE_PACK_SCHEMA, LOCAL_USER_PACK_ID } from '../constants.js';
import { normalizeFateWeavePack } from './workshopModel.js';

// ---------------------------------------------------------------------------
// 常量
// ---------------------------------------------------------------------------

const PACK_TOP_KEYS = ['schema', 'packId', 'name', 'version', 'author', 'description', 'enabled', 'isBuiltinLocal', 'updatedAt', 'daily', 'storyArc'];
const DAILY_PACK_KEYS = ['customModules', 'cards', 'slotTables', 'slots', 'furnaces', 'contrasts', 'foreshadowings', 'negatives', 'vectors'];
const STORY_PACK_KEYS = ['customThemes', 'themeCards', 'vectors', 'skeletons', 'blueprints', 'twists', 'endingTones', 'gravityRefs'];
const PHASES = ['P1', 'P2', 'P3', 'P4'];
const INTENSITIES = ['light', 'tension', 'intense'];
const ONION_LOCK_MODES = ['full', 'half', 'off'];
const TWIST_LIFECYCLES = ['mid_ambush', 'two_stage', 'finale_encore'];
const PACK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const MAX_PACK_BYTES = 256 * 1024;
const STORY_VECTOR_DIM_RE = /^V(?:0[1-9]|[1-9]\d)$/;
const STORY_VECTOR_ID_RE = /^V\d{2}_\d{3}$/;
const SLOT_REF_RE = /\{\{\s*slot\s*:\s*([^}]*)\}\}/g;
const SLOT_REF_FIX_RE = /\{\{\s*slot\s*:\s*([^}]*?)\s*\}\}/g;

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const hasOwn = (obj, key) => isObj(obj) && Object.prototype.hasOwnProperty.call(obj, key);
const asLen = (v) => (Array.isArray(v) ? v.length : 0);
const mapLen = (v) => (isObj(v) ? Object.keys(v).length : 0);
const asStr = (v, max = 240) => (typeof v === 'string' ? v.slice(0, max) : '');
const nonEmptyStr = (v) => (typeof v === 'string' && v.trim().length > 0 ? v.trim() : '');
const firstNonEmptyStr = (...values) => {
  for (const v of values) {
    const s = nonEmptyStr(v);
    if (s) return s;
  }
  return '';
};
const sanitizeId = (value, max = 34) => String(value ?? '').replace(/[^A-Za-z0-9_]/g, '_').slice(0, max);

function joinPath(base, key) {
  const k = String(key);
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k)) return base ? `${base}.${k}` : k;
  return `${base}[${JSON.stringify(k)}]`;
}

function pushError(list, path, code, message) {
  list.push({ level: 'error', path, code, message });
}

function pushWarning(list, path, code, message) {
  list.push({ level: 'warn', path, code, message });
}

/** 与运行时 / 归一化一致的 ID 口径（避免“校验通过但归一化后被改写/丢弃”的错位）。 */
function normalizeModuleId(rawId) {
  let id = asStr(rawId, 40).trim();
  if (!id) return '';
  if (!id.startsWith('cm_')) id = `cm_${sanitizeId(id, 34)}`;
  return id;
}

function normalizeThemeId(rawId) {
  let id = asStr(rawId, 40).trim();
  if (!id) return '';
  if (!id.startsWith('XM_')) id = `XM_${sanitizeId(id, 34)}`;
  return id;
}

function normalizeSkeletonId(rawId, index = 0) {
  let id = asStr(rawId, 40).trim() || `sk_custom_${index + 1}`;
  if (!/^sk_[A-Za-z0-9_]{1,37}$/.test(id) && !/^sk-[A-Za-z0-9_]+$/.test(id)) {
    id = `sk_${sanitizeId(id, 34)}`;
  }
  return id;
}

function normalizeBlueprintId(rawId, index = 0) {
  let id = asStr(rawId, 40).trim() || `bp_custom_${String(index + 1).padStart(2, '0')}`;
  if (!/^bp_[A-Za-z0-9_]+$/.test(id) && !/^bp\d+$/.test(id)) id = `bp_${sanitizeId(id, 32)}`;
  return id;
}

function normalizeTwistId(rawId, index = 0) {
  let id = asStr(rawId, 40).trim() || `tw_custom_${index + 1}`;
  if (!/^tw_[A-Za-z0-9_]{1,37}$/.test(id) && !/^tw_(?:[0-9]|1[0-6])$/.test(id)) {
    id = `tw_${sanitizeId(id, 34)}`;
  }
  return id;
}

function normalizeToneId(rawId, index = 0) {
  let id = asStr(rawId, 40).trim() || `tone_custom_${index + 1}`;
  if (!['return_normal', 'open_hook', 'with_cost', 'aftershock'].includes(id) && !/^tone_[A-Za-z0-9_]{1,37}$/.test(id)) {
    id = `tone_${sanitizeId(id, 34)}`;
  }
  return id;
}

function utf8ByteLength(input) {
  const str = String(input ?? '');
  if (typeof TextEncoder !== 'undefined') {
    try {
      return new TextEncoder().encode(str).length;
    } catch {
      /* fall through */
    }
  }
  if (typeof Buffer !== 'undefined') {
    try {
      return Buffer.byteLength(str, 'utf8');
    } catch {
      /* fall through */
    }
  }
  let bytes = 0;
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

function cloneJson(value) {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return value;
  }
}

function itemMeta(item) {
  const packId = nonEmptyStr(item?._packId) || nonEmptyStr(item?.packId);
  const source = item?._source === 'official' ? 'official' : packId ? 'custom' : item?._source === 'override' ? 'override' : 'official';
  return { packId, source };
}

function extractTableLines(value) {
  if (Array.isArray(value)) return value;
  if (isObj(value)) {
    for (const key of ['lines', 'values', 'items', 'words', 'entries']) {
      if (Array.isArray(value[key])) return value[key];
    }
  }
  return null;
}

function hasUsableLines(lines) {
  return Array.isArray(lines) && lines.some((w) => nonEmptyStr(w));
}

// ---------------------------------------------------------------------------
// 统计
// ---------------------------------------------------------------------------

function emptyDailyStats() {
  return { customModules: 0, cards: 0, slotTables: 0, slots: 0, furnaces: 0, contrasts: 0, foreshadowings: 0, negatives: 0, vectors: 0 };
}

function emptyStoryStats() {
  return { customThemes: 0, themeCards: 0, vectors: 0, skeletons: 0, blueprints: 0, twists: 0, endingTones: 0, gravityRefs: 0 };
}

function emptyStats() {
  return { totalItems: 0, bytes: 0, kb: 0, daily: emptyDailyStats(), storyArc: emptyStoryStats() };
}

function buildStats(raw, byteSource) {
  const d = isObj(raw?.daily) ? raw.daily : {};
  const s = isObj(raw?.storyArc) ? raw.storyArc : {};
  const daily = {
    customModules: asLen(d.customModules),
    cards: asLen(d.cards),
    slotTables: mapLen(d.slotTables),
    slots: asLen(d.slots),
    furnaces: Array.isArray(d.furnaces) ? d.furnaces.length : mapLen(d.furnaces),
    contrasts: asLen(d.contrasts),
    foreshadowings: asLen(d.foreshadowings),
    negatives: asLen(d.negatives),
    vectors: asLen(d.vectors),
  };
  const storyArc = {
    customThemes: asLen(s.customThemes),
    themeCards: asLen(s.themeCards),
    vectors: asLen(s.vectors),
    skeletons: asLen(s.skeletons),
    blueprints: asLen(s.blueprints),
    twists: asLen(s.twists),
    endingTones: asLen(s.endingTones),
    gravityRefs: asLen(s.gravityRefs),
  };
  const totalItems = Object.values(daily).reduce((a, b) => a + b, 0) + Object.values(storyArc).reduce((a, b) => a + b, 0);
  const bytes = utf8ByteLength(byteSource);
  return { totalItems, bytes, kb: Math.round((bytes / 1024) * 10) / 10, daily, storyArc };
}

// ---------------------------------------------------------------------------
// 合并词库解析（稳健兼容多种形态）
// ---------------------------------------------------------------------------

function looksLikeDailySource(v) {
  return isObj(v) && (
    Array.isArray(v.modules) || Array.isArray(v.slotTemplates) || isObj(v.slotBanks) || isObj(v.slotTables)
    || isObj(v.furnace) || isObj(v.furnaces) || Array.isArray(v.slots) || Array.isArray(v.contrasts)
    || Array.isArray(v.foreshadowings) || Array.isArray(v.negatives) || Array.isArray(v.delayedSeeds)
    || Array.isArray(v.contrastFormulas) || Array.isArray(v.negativeConstraints) || Array.isArray(v.gravityDimensions)
    || Array.isArray(v.customModules) || isObj(v.singleTurnPool)
  );
}

function looksLikeStorySource(v) {
  return isObj(v) && (
    Array.isArray(v.skeletons) || Array.isArray(v.blueprints) || Array.isArray(v.twists)
    || Array.isArray(v.endingTones) || Array.isArray(v.gravityReferences) || Array.isArray(v.gravityRefs)
    || Array.isArray(v.families) || Array.isArray(v.dimensions) || Array.isArray(v.customThemes)
    || (Array.isArray(v.modules) && v.modules.some((m) => isObj(m) && isObj(m.phases)))
  );
}

/**
 * 从 mergedLexiconOrCtx 里解析出「日常合并词库」与「故事链合并词库」。
 * 缺失时返回空对象，不 throw。
 */
function resolveLexicon(mergedLexicon, options = {}) {
  const roots = [];
  if (Array.isArray(mergedLexicon)) {
    for (const r of mergedLexicon) if (isObj(r)) roots.push(r);
  } else if (isObj(mergedLexicon)) roots.push(mergedLexicon);
  const opts = isObj(options) ? options : {};
  if (isObj(opts.baseMerged)) roots.push(opts.baseMerged);
  if (isObj(opts.lexicon)) roots.push({ lexicon: opts.lexicon });
  if (isObj(opts.dailyLexicon)) roots.push({ dailyLexicon: opts.dailyLexicon });
  if (isObj(opts.storyLexicon)) roots.push({ storyLexicon: opts.storyLexicon });
  if (isObj(opts.dailyMerged)) roots.push({ dailyMerged: opts.dailyMerged });
  if (isObj(opts.storyMerged)) roots.push({ storyMerged: opts.storyMerged });

  let daily = null;
  let story = null;
  const pickDaily = (src) => { if (!daily && looksLikeDailySource(src)) daily = src; };
  const pickStory = (src) => { if (!story && looksLikeStorySource(src)) story = src; };

  const scanHolder = (holder, depth = 0) => {
    if (!isObj(holder) || depth > 3) return;
    for (const k of ['daily', 'dailyLexicon', 'dailyMerged', 'baseDaily']) if (isObj(holder[k])) pickDaily(holder[k]);
    for (const k of ['storyArc', 'story', 'storyLexicon', 'storyMerged', 'baseStory']) if (isObj(holder[k])) pickStory(holder[k]);
    if (isObj(holder.lexicon)) {
      const lx = holder.lexicon;
      if (isObj(lx.daily) || isObj(lx.storyArc) || isObj(lx.story) || isObj(lx.dailyLexicon) || isObj(lx.storyLexicon) || isObj(lx.lexicon)) {
        scanHolder(lx, depth + 1);
      } else {
        pickDaily(lx);
        pickStory(lx);
      }
    }
  };

  for (const root of roots) {
    scanHolder(root);
    // 原始 baseData：{ singleTurnPool, furnaceAndSlots, storyLexicon }
    if (isObj(root.furnaceAndSlots) || isObj(root.singleTurnPool)) {
      const mergedDaily = {
        ...(isObj(root.furnaceAndSlots) ? root.furnaceAndSlots : {}),
        ...(isObj(root.singleTurnPool) ? root.singleTurnPool : {}),
      };
      pickDaily(mergedDaily);
    }
    if (isObj(root.storyLexicon)) pickStory(root.storyLexicon);
    // 扁平合并对象 / 单合并结果
    pickDaily(root);
    pickStory(root);
  }
  return { daily: isObj(daily) ? daily : {}, story: isObj(story) ? story : {} };
}

function collectInstalledPackIds(mergedLexicon, options = {}) {
  const set = new Set();
  const opts = isObj(options) ? options : {};
  const addInstalled = (value, depth = 0) => {
    if (value == null || depth > 4) return;
    if (typeof value === 'string') {
      const v = value.trim();
      if (v) set.add(v);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) addInstalled(item, depth + 1);
      return;
    }
    if (!isObj(value)) return;
    if (typeof value.packId === 'string' && value.packId.trim()) {
      set.add(value.packId.trim());
      return;
    }
    if (typeof value.id === 'string' && value.schema === FATE_WEAVE_PACK_SCHEMA) {
      set.add(value.id.trim());
      return;
    }
    for (const key of ['packs', 'installedPacks', 'enabledPacks', 'workshopPacks', 'installedPackIds', 'packIds', 'enabledPackIds', 'existingPackIds']) {
      if (value[key] !== undefined) addInstalled(value[key], depth + 1);
    }
    if (isObj(value.workshop)) addInstalled(value.workshop.packs, depth + 1);
    if (isObj(value._meta)) addInstalled(value._meta.installedPackIds, depth + 1);
    // packs 以对象映射（packId -> pack）出现时
    const entries = Object.entries(value);
    if (entries.length > 0 && entries.every(([, v]) => isObj(v))) {
      for (const [k, v] of entries) {
        if (['daily', 'story', 'storyArc', 'lexicon', 'globalSettings', '_meta', 'workshop'].includes(k)) continue;
        if (typeof v.packId === 'string') addInstalled(v, depth + 1);
        else if (v.schema === FATE_WEAVE_PACK_SCHEMA || ('daily' in v && ('storyArc' in v || 'story' in v))) set.add(k);
      }
    }
  };

  const scan = (holder) => {
    if (!isObj(holder)) return;
    addInstalled(holder);
    addInstalled(holder.installedPackIds);
    addInstalled(holder.existingPackIds);
    addInstalled(holder.packIds);
    addInstalled(holder.enabledPackIds);
    if (isObj(holder.workshop)) addInstalled(holder.workshop.packs);
    if (isObj(holder.globalSettings)) {
      addInstalled(holder.globalSettings);
      if (isObj(holder.globalSettings.workshop)) addInstalled(holder.globalSettings.workshop.packs);
    }
    if (isObj(holder.lexicon)) scan(holder.lexicon);
    if (isObj(holder._meta)) addInstalled(holder._meta.installedPackIds);
    if (isObj(holder.daily)) {
      addInstalled(holder.daily.installedPackIds);
      if (isObj(holder.daily._meta)) addInstalled(holder.daily._meta.installedPackIds);
    }
    if (isObj(holder.storyArc)) {
      addInstalled(holder.storyArc.installedPackIds);
      if (isObj(holder.storyArc._meta)) addInstalled(holder.storyArc._meta.installedPackIds);
    }
    if (isObj(holder.story)) {
      addInstalled(holder.story.installedPackIds);
      if (isObj(holder.story._meta)) addInstalled(holder.story._meta.installedPackIds);
    }
  };

  if (Array.isArray(mergedLexicon)) mergedLexicon.forEach(scan);
  else scan(mergedLexicon);
  scan(opts);
  for (const k of ['installedPackIds', 'existingPackIds', 'packIds', 'enabledPackIds']) addInstalled(opts[k]);
  return set;
}

// ---------------------------------------------------------------------------
// 合并词库索引（ID 冲突 / 引用存在性 / 已装包集合）
// ---------------------------------------------------------------------------

function buildLexiconIndex(lex) {
  const daily = isObj(lex?.daily) ? lex.daily : {};
  const story = isObj(lex?.story) ? lex.story : {};
  const idx = {
    slotTables: new Map(),
    dailyModules: new Map(),
    dailyCards: new Map(),
    dailySlots: new Map(),
    furnaces: new Map(),
    contrasts: new Map(),
    foreshadowings: new Map(),
    negatives: new Map(),
    dailyVectors: new Map(),
    themes: new Map(),
    themeCards: new Map(),
    storyVectors: new Map(),
    dimensionIds: new Set(),
    skeletons: new Map(),
    blueprints: new Map(),
    twists: new Map(),
    endingTones: new Map(),
    gravityRefs: new Map(),
    packIds: new Set(),
    flags: { dailyModulesListed: false, dailyCardsListed: false, storyModulesListed: false, storyListed: false },
  };

  const recordPack = (raw) => {
    if (!isObj(raw)) return;
    const m = itemMeta(raw);
    if (m.packId) idx.packIds.add(m.packId);
  };

  const put = (map, raw, extra = {}) => {
    if (!isObj(raw)) return;
    let id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!id) return;
    const meta = itemMeta(raw);
    if (meta.packId) idx.packIds.add(meta.packId);
    if (map.has(id)) return;
    map.set(id, { id, packId: meta.packId, source: meta.source, raw, ...extra });
  };

  // ---- 槽位表 ----
  for (const src of [daily.slotBanks, daily.slotTables, daily.furnaceAndSlots?.slotBanks, daily.furnaceAndSlots?.slotTables]) {
    if (!isObj(src)) continue;
    for (const [name, value] of Object.entries(src)) {
      const lines = extractTableLines(value);
      if (!lines || idx.slotTables.has(name)) continue;
      idx.slotTables.set(name, { id: name, lines, packId: '', source: 'merged', raw: value });
    }
  }

  // ---- 日常自定义大类 / 卡片 ----
  const moduleSources = [];
  if (Array.isArray(daily.modules)) {
    idx.flags.dailyModulesListed = true;
    moduleSources.push(...daily.modules);
  }
  if (Array.isArray(daily.customModules)) moduleSources.push(...daily.customModules);
  for (const mod of moduleSources) {
    put(idx.dailyModules, mod);
    if (isObj(mod) && Array.isArray(mod.cards)) {
      for (const card of mod.cards) {
        put(idx.dailyCards, card, { moduleId: nonEmptyStr(card?.moduleId) || nonEmptyStr(mod.id) });
      }
    }
  }
  if (Array.isArray(daily.cards)) {
    idx.flags.dailyCardsListed = true;
    for (const card of daily.cards) put(idx.dailyCards, card);
  }

  // ---- 日常槽位 / 熔炉 / 反差 / 伏笔 / 减法 / 日常向量 ----
  for (const key of ['slots', 'slotTemplates']) {
    if (!Array.isArray(daily[key])) continue;
    for (const s of daily[key]) put(idx.dailySlots, s);
  }
  const addFurnace = (raw, fallbackId) => {
    if (!isObj(raw)) return;
    const id = nonEmptyStr(raw.id) || fallbackId;
    if (!id || idx.furnaces.has(id)) return;
    const meta = itemMeta(raw);
    if (meta.packId) idx.packIds.add(meta.packId);
    idx.furnaces.set(id, { id, packId: meta.packId, source: meta.source, raw });
  };
  if (isObj(daily.furnace)) for (const [k, v] of Object.entries(daily.furnace)) addFurnace(v, k);
  if (isObj(daily.furnaces)) for (const [k, v] of Object.entries(daily.furnaces)) addFurnace(v, k);
  if (Array.isArray(daily.furnaces)) daily.furnaces.forEach((v, i) => addFurnace(v, `furnace_custom_${i + 1}`));

  for (const key of ['contrasts', 'contrastFormulas']) if (Array.isArray(daily[key])) for (const x of daily[key]) put(idx.contrasts, x);
  for (const key of ['foreshadowings', 'delayedSeeds']) if (Array.isArray(daily[key])) for (const x of daily[key]) put(idx.foreshadowings, x);
  for (const key of ['negatives', 'negativeConstraints']) if (Array.isArray(daily[key])) for (const x of daily[key]) put(idx.negatives, x);
  for (const key of ['vectors', 'gravityDimensions']) if (Array.isArray(daily[key])) for (const x of daily[key]) put(idx.dailyVectors, x);

  // ---- 故事链题材 / 题材卡 ----
  const themeSources = [];
  if (Array.isArray(story.modules)) {
    idx.flags.storyModulesListed = true;
    themeSources.push(...story.modules);
  }
  if (Array.isArray(story.themes)) themeSources.push(...story.themes);
  if (Array.isArray(story.families)) themeSources.push(...story.families.filter(isObj));
  if (Array.isArray(story.customThemes)) themeSources.push(...story.customThemes);
  for (const theme of themeSources) {
    put(idx.themes, theme);
    if (!isObj(theme)) continue;
    const tid = nonEmptyStr(theme.id);
    const cards = [];
    if (isObj(theme.phases)) {
      for (const ph of PHASES) if (Array.isArray(theme.phases[ph])) cards.push(...theme.phases[ph]);
    }
    if (Array.isArray(theme.cards)) cards.push(...theme.cards);
    for (const card of cards) {
      if (!isObj(card)) continue;
      put(idx.themeCards, card, { moduleId: nonEmptyStr(card.moduleId) || nonEmptyStr(card.themeId) || tid });
    }
  }
  if (Array.isArray(story.themeCards)) {
    idx.flags.storyListed = true;
    for (const card of story.themeCards) put(idx.themeCards, card);
  }

  // ---- 故事链镜头维度 / 词条 ----
  const dimSources = [];
  if (Array.isArray(story.dimensions)) {
    idx.flags.storyListed = true;
    dimSources.push(...story.dimensions);
  }
  if (Array.isArray(story.vectors)) {
    idx.flags.storyListed = true;
    dimSources.push(...story.vectors);
  }
  for (const item of dimSources) {
    if (!isObj(item)) continue;
    if (Array.isArray(item.vectors)) {
      const dimId = nonEmptyStr(item.id);
      if (dimId) {
        idx.dimensionIds.add(dimId);
        put(idx.storyVectors, item, { isDimension: true });
      }
      for (const v of item.vectors) {
        if (!isObj(v)) continue;
        const did = nonEmptyStr(v.dimensionId) || dimId;
        if (did) idx.dimensionIds.add(did);
        put(idx.storyVectors, v, { dimensionId: did });
      }
    } else {
      const leafDim = nonEmptyStr(item.dimensionId) || nonEmptyStr(item.dimId);
      if (leafDim) idx.dimensionIds.add(leafDim);
      if (leafDim && !nonEmptyStr(item.id)) continue;
      put(idx.storyVectors, item, { dimensionId: leafDim });
    }
  }

  // ---- 故事链骨架 / 蓝图 / 暗牌 / 尾声 / 重力参考 ----
  const assetDefs = [
    ['skeletons', idx.skeletons],
    ['blueprints', idx.blueprints],
    ['twists', idx.twists],
    ['endingTones', idx.endingTones],
    ['gravityReferences', idx.gravityRefs],
    ['gravityRefs', idx.gravityRefs],
  ];
  for (const [key, map] of assetDefs) {
    if (!Array.isArray(story[key])) continue;
    if (key !== 'gravityRefs') idx.flags.storyListed = true;
    for (const item of story[key]) put(map, item);
  }

  return idx;
}

// ---------------------------------------------------------------------------
// 槽位表校验 + 可用表集合
// ---------------------------------------------------------------------------

function validateSlotTables(rawDaily, idx, errors, warnings) {
  const available = new Map();
  for (const [name, info] of idx.slotTables) {
    available.set(name, { lines: info.lines, own: false, merged: true, mergedLines: info.lines });
  }
  const rawTables = rawDaily.slotTables;
  if (rawTables !== undefined && rawTables !== null) {
    if (!isObj(rawTables)) {
      pushError(errors, 'daily.slotTables', 'slot_tables_type', 'daily.slotTables 必须是对象（表名 → 非空字符串数组）');
    } else {
      for (const [rawName, value] of Object.entries(rawTables)) {
        const basePath = joinPath('daily.slotTables', rawName);
        const name = rawName.trim();
        const mergedInfo = idx.slotTables.get(name);
        const mergedLines = mergedInfo ? mergedInfo.lines : [];
        let ownLines = [];
        let validLines = false;

        if (!name) {
          pushError(errors, basePath, 'slot_table_name', '槽位表名不能为空或纯空格');
        } else {
          if (name !== rawName) {
            pushWarning(warnings, basePath, 'slot_table_name_whitespace', `槽位表名「${rawName}」首尾含空格：运行时按精确表名匹配，建议改为「${name}」`);
          }
          if (name.length > 40) {
            pushWarning(warnings, basePath, 'slot_table_name_long', `槽位表名「${name}」超过 40 字：归一化会截断表名，可能导致 {{slot:表名}} 引用匹配失败`);
          }
          if (name.includes('}') || name.includes('{{')) {
            pushError(errors, basePath, 'slot_table_name_invalid', `槽位表名「${name}」包含花括号，会破坏 {{slot:表名}} 占位语法`);
          }
        }

        if (!Array.isArray(value)) {
          pushError(errors, basePath, 'slot_table_type', `槽位表「${rawName}」的词条必须是字符串数组`);
        } else {
          const seen = new Map();
          value.forEach((word, wi) => {
            const wp = `${basePath}[${wi}]`;
            if (typeof word !== 'string') {
              pushError(errors, wp, 'slot_table_item_type', `槽位表「${rawName}」第 ${wi + 1} 项不是字符串（非字符串词条会被归一化丢弃）`);
              return;
            }
            if (!word.trim()) {
              pushWarning(warnings, wp, 'slot_table_item_empty', `槽位表「${rawName}」第 ${wi + 1} 项为空字符串，将被忽略`);
              return;
            }
            ownLines.push(word);
            if (seen.has(word)) {
              pushWarning(warnings, wp, 'slot_table_item_duplicate', `槽位表「${rawName}」词条「${word}」重复（第 ${seen.get(word) + 1} 项与第 ${wi + 1} 项），归一化会去重`);
            } else {
              seen.set(word, wi);
            }
            if (word.length > 48) {
              pushWarning(warnings, wp, 'slot_table_item_long', `槽位表「${rawName}」词条「${word.slice(0, 16)}…」超过 48 字，归一化会截断`);
            }
          });
          validLines = true;
        }

        const effectiveLines = ownLines.length > 0 ? ownLines : mergedLines;
        const effectivePath = name ? joinPath('daily.slotTables', name) : basePath;
        if (mergedInfo) {
          pushWarning(warnings, basePath, 'slot_table_merge', `槽位表「${name}」与已启用表同名：词条将追加合并（本包词条并入已启用表）${ownLines.length ? '' : '；本包未提供有效词条，将沿用已启用表'}`);
        }
        if (!hasUsableLines(effectiveLines)) {
          if (!mergedInfo || validLines || ownLines.length === 0) {
            pushError(errors, effectivePath, 'slot_table_empty', `槽位表「${name || rawName}」为空：至少需要 1 条非空词条（运行时引用空表会被判定为断链）`);
          }
        }
        available.set(name, { lines: effectiveLines, own: true, merged: Boolean(mergedInfo), mergedLines });
      }
    }
  }
  return available;
}

// ---------------------------------------------------------------------------
// 槽位引用扫描
// ---------------------------------------------------------------------------

function scanSlotText(text, path, ctx, localSeen) {
  if (typeof text !== 'string' || !text.includes('slot')) return;
  SLOT_REF_RE.lastIndex = 0;
  let match;
  while ((match = SLOT_REF_RE.exec(text))) {
    const rawName = match[1];
    const name = rawName.trim();
    const dedupeKey = name || '\u0000empty';
    if (localSeen && localSeen.has(dedupeKey)) continue;
    if (localSeen) localSeen.add(dedupeKey);
    if (!name) {
      pushError(ctx.errors, path, 'slot_ref_empty', `槽位占位符为空（{{slot:}}）：无法定位槽位表，请填写表名（位置：${path}）`);
      continue;
    }
    if (name !== rawName) {
      pushWarning(ctx.warnings, path, 'slot_ref_spacing', `槽位占位符「{{slot:${rawName}}}」表名两侧含空白：引擎仅精确匹配 {{slot:${name}}}，建议去掉多余空格（位置：${path}）`);
    }
    const table = ctx.availableSlotTables.get(name);
    if (!table || !hasUsableLines(table.lines)) {
      pushError(ctx.errors, path, 'slot_ref_missing', `槽位引用「{{slot:${name}}}」断链：槽位表「${name}」缺失或为空（位置：${path}；可用表 = 官方 20 表 + 本包 slotTables + 已启用其他包表）。请在 daily.slotTables 中补充表「${name}」的非空词条，或改用可用表名`);
    }
  }
}

function scanSlotFields(obj, basePath, fields, ctx) {
  if (!isObj(obj)) return;
  const localSeen = new Set();
  for (const field of fields) {
    const value = obj[field];
    if (typeof value === 'string') {
      scanSlotText(value, `${basePath}.${field}`, ctx, localSeen);
    } else if (Array.isArray(value)) {
      value.forEach((item, i) => {
        if (typeof item === 'string') scanSlotText(item, `${basePath}.${field}[${i}]`, ctx, localSeen);
      });
    }
  }
}

// ---------------------------------------------------------------------------
// 熔炉检查（校验器与 lint 共用）
// ---------------------------------------------------------------------------

let _groupNormalizeMode = null;

/**
 * 探测 normalizeFurnaceEntry / normalizeStringGroups 当前是否保留重复分组标签的 1:1 对齐。
 * 背景：扁平标签常写作 ['G1','G1','G2','G2',...]（与词一一对应）；若归一化用 asStrArr 处理，
 * 重复标签会被折叠成 ['G1','G2',...]，运行时 groupAt 对未覆盖的索引回退 G1–G4 轮转。
 * 校验器按归一化后的真实行为推导有效分组，保证「校验通过 = 导出的包再次校验仍通过且运行时一致」。
 */
function groupNormalizeMode() {
  if (_groupNormalizeMode) return _groupNormalizeMode;
  const mode = { flatPreserve: false, nestedPreserve: false };
  try {
    const probe = normalizeFateWeavePack({
      schema: FATE_WEAVE_PACK_SCHEMA,
      packId: 'probe_group_mode',
      name: 'probe',
      daily: {
        furnaces: [
          { id: 'probe_flat', name: 'flat', action: ['a', 'b', 'c', 'd'], image: ['x', 'y', 'z', 'w'], actionGroups: ['G1', 'G1', 'G2', 'G2'], imageGroups: ['G1', 'G2', 'G3', 'G4'] },
          { id: 'probe_nested', name: 'nested', action: ['a', 'b', 'c'], image: ['x', 'y', 'z'], actionGroups: [['a', 'b'], ['c']], imageGroups: [['x'], ['y'], ['z']] },
        ],
      },
    });
    const flat = probe?.daily?.furnaces?.[0]?.actionGroups;
    const nested = probe?.daily?.furnaces?.[1]?.actionGroups;
    mode.flatPreserve = Array.isArray(flat) && flat.length === 4 && flat[1] === 'G1';
    mode.nestedPreserve = Array.isArray(nested) && nested.length === 3 && nested[1] === 'G1';
  } catch {
    // 探测失败时按已知的 asStrArr 去重行为处理
  }
  _groupNormalizeMode = mode;
  return mode;
}

/** 归一化后实际生效的分组标签：preserve 时逐项保留，否则按首次出现去重（模拟 asStrArr）。 */
function normalizedGroupLabels(rawLabels, preserve) {
  const out = [];
  for (const raw of rawLabels) {
    if (typeof raw !== 'string') continue;
    const s = raw.trim().slice(0, 24);
    if (!s) continue;
    if (preserve || !out.includes(s)) out.push(s);
    if (out.length >= 64) break;
  }
  return out;
}

/**
 * 检查一个熔炉条目的左右词表 / 子组 / 同组撞词。
 * 兼容三种分组声明：扁平标签数组（官方形状，与词一一对应）、嵌套数组（编辑器形状）、缺省（G1–G4 轮转）。
 * 有效分组按「归一化 + 运行时 groupAt」的真实语义推导，撞词判定与运行时一致。
 * 返回 { errors: [{path, code, message}], warnings: [...], action, image, actionGroups, imageGroups }。
 */
function inspectFurnace(raw, basePath = 'furnace') {
  const errors = [];
  const warnings = [];
  const err = (path, code, message) => errors.push({ path, code, message });
  const warn = (path, code, message) => warnings.push({ path, code, message });
  const out = { errors, warnings, action: [], image: [], actionGroups: [], imageGroups: [] };
  if (!isObj(raw)) {
    err(basePath, 'furnace_type', '熔炉条目必须是对象（包含 action / image 词表）');
    return out;
  }

  const analyzeSide = (side, label) => {
    const words = raw[side];
    const groupsRaw = raw[`${side}Groups`];
    const sidePath = `${basePath}.${side}`;
    const groupsPath = `${basePath}.${side}Groups`;
    const validWords = [];
    if (!Array.isArray(words)) {
      err(sidePath, 'furnace_side_type', `熔炉${label}（${side}）必须是字符串数组`);
    } else if (words.length === 0) {
      err(sidePath, 'furnace_side_empty', `熔炉${label}（${side}）词表为空：左右子组均不能为空，否则无法生成配对组合`);
    } else {
      words.forEach((w, i) => {
        if (typeof w !== 'string' || !w.trim()) {
          err(`${sidePath}[${i}]`, 'furnace_word_invalid', `熔炉${label}第 ${i + 1} 个词不是非空字符串（会被归一化丢弃）`);
          validWords.push('');
          return;
        }
        validWords.push(w);
      });
    }

    // 推导与「有效词」对齐的分组标签（按归一化 + 运行时 groupAt 的真实语义）
    const count = validWords.length;
    const groupMode = groupNormalizeMode();
    let groups = null;
    if (Array.isArray(groupsRaw) && groupsRaw.length > 0 && groupsRaw.every((g) => typeof g === 'string')) {
      // 扁平标签数组：官方形状，与词一一对应
      const labels = groupsRaw.map((g) => g.trim());
      if (labels.length > count) {
        warn(groupsPath, 'furnace_group_misaligned', `熔炉${label}的分组标签有 ${labels.length} 个，多于词表 ${count} 个；多余标签将被忽略`);
      }
      for (let i = 0; i < Math.min(labels.length, count); i += 1) {
        if (!labels[i]) {
          err(`${groupsPath}[${i}]`, 'furnace_group_empty', `熔炉${label}第 ${i + 1} 个词的分组标签为空：请补齐 ${side}Groups，或整体省略分组按 G1–G4 轮转`);
        }
      }
      const norm = normalizedGroupLabels(labels, groupMode.flatPreserve);
      if (norm.length < count) {
        warn(groupsPath, 'furnace_group_misaligned', `熔炉${label}的有效分组标签为 ${norm.length} 个 / ${count} 个词（${groupMode.flatPreserve ? '标签不足' : '重复标签被归一化折叠'}）：未覆盖的词运行时按 G1–G4 轮转分组`);
      }
      groups = validWords.map((_, i) => norm[i] || `G${(i % 4) + 1}`);
    } else if (Array.isArray(groupsRaw) && groupsRaw.length > 0) {
      // 嵌套数组：展开为 G1、G2…；也容忍「扁平字符串 + 嵌套」混写时逐项判定
      const expanded = [];
      for (let gi = 0; gi < groupsRaw.length; gi += 1) {
        const entry = groupsRaw[gi];
        if (Array.isArray(entry)) {
          const inner = [];
          entry.forEach((w, wi) => {
            if (typeof w !== 'string' || !w.trim()) {
              err(`${groupsPath}[${gi}][${wi}]`, 'furnace_group_item_invalid', `熔炉${label}第 ${gi + 1} 个子组第 ${wi + 1} 项不是非空字符串（会被归一化丢弃）`);
              return;
            }
            inner.push(w);
          });
          if (inner.length === 0) {
            err(`${groupsPath}[${gi}]`, 'furnace_group_empty', `熔炉${label}第 ${gi + 1} 个子组为空：左右子组均不能为空`);
          }
          for (let k = 0; k < inner.length; k += 1) expanded.push(`G${gi + 1}`);
        } else if (typeof entry === 'string') {
          if (!entry.trim()) err(`${groupsPath}[${gi}]`, 'furnace_group_empty', `熔炉${label}第 ${gi + 1} 个分组标签为空`);
          else expanded.push(entry.trim());
        } else {
          err(`${groupsPath}[${gi}]`, 'furnace_group_type', `熔炉${label}的分组项必须是字符串标签或字符串数组`);
        }
      }
      if (expanded.length !== count && count > 0) {
        warn(groupsPath, 'furnace_group_misaligned', `熔炉${label}的嵌套分组展开后有 ${expanded.length} 个词，与词表 ${count} 个不一致：未覆盖的词运行时按 G1–G4 轮转分组`);
      }
      const norm = normalizedGroupLabels(expanded, groupMode.nestedPreserve);
      groups = validWords.map((_, i) => norm[i] || `G${(i % 4) + 1}`);
    } else if (groupsRaw !== undefined && groupsRaw !== null) {
      warn(groupsPath, 'furnace_group_type', `熔炉${label}的分组字段应为字符串标签数组或嵌套字符串数组；当前值将被忽略，按 G1–G4 轮转`);
      groups = validWords.map((_, i) => `G${(i % 4) + 1}`);
    } else {
      // 省略分组：官方缺省按 G1–G4 轮转
      groups = validWords.map((_, i) => `G${(i % 4) + 1}`);
    }

    return { words: validWords, groups };
  };

  const left = analyzeSide('action', '左侧');
  const right = analyzeSide('image', '右侧');
  out.action = left.words;
  out.image = right.words;
  out.actionGroups = left.groups || [];
  out.imageGroups = right.groups || [];

  // 同组左右撞词：同一归一化词出现在左侧与右侧、且属于同一分组 → 阻断 error
  if (left.words.length > 0 && right.words.length > 0) {
    const rightIndex = new Map();
    right.words.forEach((w, i) => {
      const n = w.trim().toLowerCase();
      if (n && !rightIndex.has(n)) rightIndex.set(n, i);
    });
    const reported = new Set();
    left.words.forEach((w, i) => {
      const n = w.trim().toLowerCase();
      if (!n) return;
      const j = rightIndex.get(n);
      if (j === undefined) return;
      const gl = left.groups[i];
      const gr = right.groups[j];
      if (gl !== gr) return; // 不同组是设计允许的“错位碰撞”
      const key = `${n}|${gl}`;
      if (reported.has(key)) return;
      reported.add(key);
      err(`${basePath}.image[${j}]`, 'furnace_word_collision', `熔炉左右同组撞词：「${w.trim()}」同时出现在左侧 action[${i}] 与右侧 image[${j}]（同属组 ${gl}）；同一拍会生成自相矛盾的组合，请改词或把左右词分到不同组`);
    });
  }

  return out;
}

// ---------------------------------------------------------------------------
// 别名解析与预处理
// ---------------------------------------------------------------------------

function resolveModuleRef(rawRef, identity, idx) {
  const raw = typeof rawRef === 'string' ? rawRef.slice(0, 40) : '';
  const t = raw.trim();
  if (!t) return { found: false, effective: '', raw: '', prefixed: '' };
  const prefixed = `cm_${sanitizeId(t, 34)}`;
  const candidates = [
    identity.moduleAlias.get(raw),
    identity.moduleAlias.get(t),
    identity.packModuleIds.has(raw) ? raw : '',
    identity.packModuleIds.has(t) ? t : '',
    idx.dailyModules.has(raw) ? raw : '',
    idx.dailyModules.has(t) ? t : '',
    idx.dailyModules.has(prefixed) ? prefixed : '',
  ];
  for (const c of candidates) {
    if (c) return { found: true, effective: c, raw: t, prefixed };
  }
  return { found: false, effective: '', raw: t, prefixed };
}

function resolveThemeRef(rawRef, identity, themeSet) {
  const raw = typeof rawRef === 'string' ? rawRef.slice(0, 40) : '';
  const t = raw.trim();
  if (!t) return { found: false, effective: '', raw: '', prefixed: '' };
  const prefixed = `XM_${sanitizeId(t, 34)}`;
  const candidates = [
    identity.themeAlias.get(raw),
    identity.themeAlias.get(t),
    themeSet.has(raw) ? raw : '',
    themeSet.has(t) ? t : '',
    themeSet.has(prefixed) ? prefixed : '',
  ];
  for (const c of candidates) {
    if (c) return { found: true, effective: c, raw: t, prefixed };
  }
  return { found: false, effective: '', raw: t, prefixed };
}

function resolveSkeletonRef(rawRef, identity, skeletonSet) {
  const raw = typeof rawRef === 'string' ? rawRef.slice(0, 40) : '';
  const t = raw.trim();
  if (!t) return { found: false, effective: '', raw: '', prefixed: '' };
  const prefixed = `sk_${sanitizeId(t, 34)}`;
  const candidates = [
    identity.skeletonAlias.get(raw),
    identity.skeletonAlias.get(t),
    skeletonSet.has(raw) ? raw : '',
    skeletonSet.has(t) ? t : '',
    skeletonSet.has(prefixed) ? prefixed : '',
  ];
  for (const c of candidates) {
    if (c) return { found: true, effective: c, raw: t, prefixed };
  }
  return { found: false, effective: '', raw: t, prefixed };
}

function buildDailyIdentity(rawDaily, idx) {
  const id = {
    moduleAlias: new Map(),
    packModuleIds: new Set(),
    cardModuleRewrite: new Map(),
    customModules: [],
    cache: new Map(),
  };
  if (Array.isArray(rawDaily.customModules)) {
    rawDaily.customModules.forEach((m, i) => {
      if (!isObj(m)) return;
      const rawId = asStr(m.id, 40);
      const eff = normalizeModuleId(rawId);
      if (!eff) return;
      id.packModuleIds.add(eff);
      if (rawId) id.moduleAlias.set(rawId, eff);
      if (rawId.trim() && rawId.trim() !== rawId) id.moduleAlias.set(rawId.trim(), eff);
      id.customModules.push({ index: i, rawId: rawId.trim(), eff });
    });
  }
  if (Array.isArray(rawDaily.cards)) {
    rawDaily.cards.forEach((card, i) => {
      if (!isObj(card)) return;
      const rawRef = typeof card.moduleId === 'string' ? card.moduleId.slice(0, 40) : '';
      const res = resolveModuleRef(rawRef, id, idx);
      if (res.found && rawRef !== res.effective) id.cardModuleRewrite.set(i, res.effective);
      id.cache.set(i, res);
    });
  }
  return id;
}

function rawIsTwoStage(twist) {
  return isObj(twist) && (
    twist.lifecycle === 'two_stage' || twist.type === 'two_stage' || twist.twoStage === true
    || twist.two_stage === true || twist.tier === 'two_stage' || twist.mode === 'two_stage'
  );
}

function buildStoryIdentity(rawStory, idx) {
  const id = {
    themeAlias: new Map(),
    packThemeIds: new Set(),
    themeAndSet: new Set(),
    skeletonAlias: new Map(),
    packSkeletonIds: new Set(),
    skeletonSet: new Set(),
    packDimIds: new Set(),
    themeList: [],
    skeletonList: [],
    blueprintList: [],
    twistList: [],
    themeCardList: [],
    twistRewrite: new Map(),
    themeCardRewrite: new Map(),
    blueprintRewrite: new Map(),
  };

  // 自定义题材有效 ID
  if (Array.isArray(rawStory.customThemes)) {
    rawStory.customThemes.forEach((theme, i) => {
      if (!isObj(theme)) return;
      const rawId = asStr(theme.id, 40);
      const eff = normalizeThemeId(rawId);
      if (!eff) return;
      id.packThemeIds.add(eff);
      if (rawId) id.themeAlias.set(rawId, eff);
      if (rawId.trim() && rawId.trim() !== rawId) id.themeAlias.set(rawId.trim(), eff);
      id.themeList.push({ index: i, rawId: rawId.trim(), eff });
    });
  }
  id.themeSet = new Set([...idx.themes.keys(), ...id.packThemeIds]);

  if (Array.isArray(rawStory.themeCards)) {
    rawStory.themeCards.forEach((card, i) => {
      if (!isObj(card)) return;
      const rawRef = card.moduleId ?? card.themeId;
      const res = resolveThemeRef(rawRef, id, id.themeSet);
      if (res.found && card.moduleId !== res.effective) id.themeCardRewrite.set(i, res.effective);
      id.themeCardList.push({ index: i, rawRef, resolved: res });
    });
  }

  // 自定义骨架有效 ID
  if (Array.isArray(rawStory.skeletons)) {
    rawStory.skeletons.forEach((sk, i) => {
      if (!isObj(sk)) return;
      const rawId = asStr(sk.id, 40);
      const eff = normalizeSkeletonId(rawId, i);
      id.packSkeletonIds.add(eff);
      if (rawId) id.skeletonAlias.set(rawId, eff);
      if (rawId.trim() && rawId.trim() !== rawId) id.skeletonAlias.set(rawId.trim(), eff);
      if (!rawId.trim()) id.skeletonAlias.set(eff, eff);
      id.skeletonList.push({ index: i, rawId: rawId.trim(), eff });
    });
  }
  id.skeletonSet = new Set([...idx.skeletons.keys(), ...id.packSkeletonIds]);

  // 蓝图：解析骨架与题材引用
  if (Array.isArray(rawStory.blueprints)) {
    rawStory.blueprints.forEach((bp, i) => {
      if (!isObj(bp)) return;
      const rawSkel = asStr(bp.skeletonId, 40);
      const sres = resolveSkeletonRef(rawSkel, id, id.skeletonSet);
      const field = ['themes', 'requiredThemes', 'themeIds', 'themeRefs'].find((k) => hasOwn(bp, k)) || '';
      let themesOut = null;
      if (field) {
        const arr = bp[field];
        if (Array.isArray(arr)) {
          themesOut = arr.map((entry) => {
            if (typeof entry === 'string') {
              const r = resolveThemeRef(entry, id, id.themeSet);
              return r.found ? r.effective : entry;
            }
            if (isObj(entry)) {
              const r = resolveThemeRef(entry.id ?? entry.themeId, id, id.themeSet);
              return r.found ? { ...entry, id: r.effective } : entry;
            }
            return entry;
          });
        }
      }
      id.blueprintRewrite.set(i, { rawSkel, skeletonResolved: sres, themesField: field, themesOut });
      id.blueprintList.push({ index: i, rawSkel, sres });
    });
  }

  // 暗牌：type/twoStage 标记补齐 lifecycle
  if (Array.isArray(rawStory.twists)) {
    rawStory.twists.forEach((twist, i) => {
      if (!isObj(twist)) return;
      if (!nonEmptyStr(twist.lifecycle) && rawIsTwoStage(twist)) id.twistRewrite.set(i, 'two_stage');
      id.twistList.push({ index: i, raw: twist });
    });
  }

  // 本包新增的镜头维度（维度形式；供叶子词条 dimensionId 校验）
  if (Array.isArray(rawStory.vectors)) {
    rawStory.vectors.forEach((item) => {
      if (!isObj(item)) return;
      const dimRaw = typeof item.dimensionId === 'string' ? item.dimensionId : typeof item.dimId === 'string' ? item.dimId : '';
      if (!dimRaw && item.text === undefined) {
        const v = asStr(item.id, 16).trim();
        if (STORY_VECTOR_DIM_RE.test(v)) id.packDimIds.add(v);
      }
    });
  }

  return id;
}

function mapStringsDeep(value, fn, depth = 0, seen = new WeakSet()) {
  if (typeof value === 'string') return fn(value);
  if (!value || typeof value !== 'object' || depth > 12) return value;
  if (seen.has(value)) return value;
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) value[i] = mapStringsDeep(value[i], fn, depth + 1, seen);
    return value;
  }
  for (const key of Object.keys(value)) value[key] = mapStringsDeep(value[key], fn, depth + 1, seen);
  return value;
}

/**
 * 在调用 normalizeFateWeavePack 之前，把别名/语法小问题无损对齐成归一化器认识的标准形状。
 * 只对传入对象做深拷贝，不改调用方数据。
 */
function prepareForNormalize(raw, dailyIdentity, storyIdentity, availableTables) {
  const out = cloneJson(raw);
  if (!isObj(out)) return out;

  // 1) 槽位：text 别名兜底 + 空串模板回填
  if (isObj(out.daily) && Array.isArray(out.daily.slots)) {
    out.daily.slots.forEach((slot) => {
      if (!isObj(slot)) return;
      const body = firstNonEmptyStr(slot.template, slot.sentence, slot.text);
      if (!body) return;
      if (!nonEmptyStr(slot.template)) slot.template = body;
      if (!nonEmptyStr(slot.sentence)) slot.sentence = body;
      if (!nonEmptyStr(slot.text)) slot.text = body;
    });
  }

  // 2) 日常卡 moduleId 别名（自定义大类自动 cm_ 前缀）
  if (isObj(out.daily) && Array.isArray(out.daily.cards)) {
    out.daily.cards.forEach((card, i) => {
      if (!isObj(card)) return;
      if (dailyIdentity.cardModuleRewrite.has(i)) card.moduleId = dailyIdentity.cardModuleRewrite.get(i);
    });
  }

  if (isObj(out.storyArc)) {
    // 3) 题材卡目标题材别名（含自定义题材自动 XM_ 前缀）
    if (Array.isArray(out.storyArc.themeCards)) {
      out.storyArc.themeCards.forEach((card, i) => {
        if (!isObj(card)) return;
        if (storyIdentity.themeCardRewrite.has(i)) card.moduleId = storyIdentity.themeCardRewrite.get(i);
      });
    }
    // 4) 蓝图：骨架 / 题材引用别名；requiredThemes 等别名字段归一到 themes
    if (Array.isArray(out.storyArc.blueprints)) {
      out.storyArc.blueprints.forEach((bp, i) => {
        if (!isObj(bp)) return;
        const rw = storyIdentity.blueprintRewrite.get(i);
        if (!rw) return;
        if (rw.skeletonResolved?.found && bp.skeletonId !== rw.skeletonResolved.effective) bp.skeletonId = rw.skeletonResolved.effective;
        if (rw.themesField && rw.themesOut) bp.themes = rw.themesOut;
      });
    }
    // 5) 暗牌：type / twoStage 标记补齐 lifecycle
    if (Array.isArray(out.storyArc.twists)) {
      out.storyArc.twists.forEach((twist, i) => {
        if (!isObj(twist)) return;
        if (storyIdentity.twistRewrite.has(i)) twist.lifecycle = storyIdentity.twistRewrite.get(i);
      });
    }
  }

  // 6) 槽位占位符空白修正（仅当去空白后的表名确实可用时）
  return mapStringsDeep(out, (text) => {
    if (!text.includes('slot')) return text;
    return text.replace(SLOT_REF_FIX_RE, (whole, rawName) => {
      const name = rawName.trim();
      if (!name) return whole;
      const table = availableTables.get(name);
      return table && hasUsableLines(table.lines) ? `{{slot:${name}}}` : whole;
    });
  });
}

// ---------------------------------------------------------------------------
// 冲突告警分类
// ---------------------------------------------------------------------------

function classifyExisting(existing, packId) {
  if (!existing) return null;
  const existingPack = existing.packId || '';
  if (existingPack && existingPack === packId) return { code: 'id_conflict_upgrade', type: 'upgrade' };
  if (existing.source === 'official' || existing.source === 'override' || !existingPack) return { code: 'id_conflict_official', type: 'official' };
  return { code: 'id_conflict_pack', type: 'pack' };
}

function conflictEffect(sectionKind, type, existing) {
  const packLabel = existing?.packId ? `扩展包「${existing.packId}」` : '已启用扩展包';
  if (type === 'upgrade') return '按同 packId 无损升级处理，将覆盖更新旧条目';
  switch (sectionKind) {
    case 'customModule':
      if (type === 'official') return '与内置/官方日常大类同 ID：注册表会保留内置模块并忽略本包该条（不会覆盖官方模块）；如需扩展请换新 ID';
      return `将覆盖${packLabel}的同 ID 大类`;
    case 'storyAsset':
      if (type === 'official') return '与官方同 ID 资产冲突：注册表会跳过本包该条，不会覆盖官方资产，请换新 ID';
      return `将覆盖${packLabel}的同 ID 资产`;
    case 'storyTheme':
      if (type === 'official') return '将覆盖内置同 ID 题材及其相位卡';
      return `将覆盖${packLabel}的同 ID 题材`;
    case 'table':
      return '词条将追加合并';
    default:
      if (type === 'official') return '将覆盖内置/官方同 ID 条目';
      return `将覆盖${packLabel}的同 ID 条目`;
  }
}

// ---------------------------------------------------------------------------
// 日常板块校验
// ---------------------------------------------------------------------------

function validateDaily(rawDaily, ctx) {
  const { errors, warnings, idx, identity } = ctx;
  const mergedCatalogKnown = ctx.mergedDailyCatalog;
  if (!isObj(rawDaily)) return;

  for (const key of Object.keys(rawDaily)) {
    if (!DAILY_PACK_KEYS.includes(key)) {
      pushWarning(warnings, joinPath('daily', key), 'unknown_field', `未知日常字段「daily.${key}」将被忽略（可能是拼写错误；支持字段：${DAILY_PACK_KEYS.join(' / ')}）`);
    }
  }

  for (const key of ['customModules', 'cards', 'slots', 'contrasts', 'foreshadowings', 'negatives', 'vectors']) {
    if (rawDaily[key] !== undefined && rawDaily[key] !== null && !Array.isArray(rawDaily[key])) {
      pushError(errors, `daily.${key}`, 'field_type', `daily.${key} 必须是数组`);
    }
  }
  if (rawDaily.furnaces !== undefined && rawDaily.furnaces !== null && !Array.isArray(rawDaily.furnaces) && !isObj(rawDaily.furnaces)) {
    pushError(errors, 'daily.furnaces', 'field_type', 'daily.furnaces 必须是数组或对象映射（id → 熔炉）');
  }
  if (rawDaily.slotTables !== undefined && rawDaily.slotTables !== null && !isObj(rawDaily.slotTables)) {
    // validateSlotTables 已报错；此处不重复
  }

  // ---- 自定义大类 ----
  const packCustomModuleIds = identity.packModuleIds;
  if (Array.isArray(rawDaily.customModules)) {
    const seen = new Map();
    rawDaily.customModules.forEach((mod, i) => {
      const p = `daily.customModules[${i}]`;
      if (!isObj(mod)) {
        pushError(errors, p, 'module_type', '自定义大类必须是对象（至少含 id / name）');
        return;
      }
      const rawId = asStr(mod.id, 40);
      const effId = normalizeModuleId(rawId);
      if (!effId) {
        pushError(errors, `${p}.id`, 'module_id_missing', '自定义大类缺少非空 id（缺少 id 的自定义大类会被归一化丢弃）');
      }
      if (!nonEmptyStr(mod.name)) {
        pushWarning(warnings, `${p}.name`, 'module_name_missing', '自定义大类缺少 name：归一化会回退为「自定义大类 N」');
      }
      if (mod.icon !== undefined && typeof mod.icon !== 'string') pushWarning(warnings, `${p}.icon`, 'field_type', 'icon 应为字符串');
      if (mod.color !== undefined && typeof mod.color !== 'string') pushWarning(warnings, `${p}.color`, 'field_type', 'color 应为字符串');
      if (mod.domains !== undefined && !Array.isArray(mod.domains)) pushWarning(warnings, `${p}.domains`, 'field_type', 'domains 应为字符串数组；非数组将被归一化忽略');
      if (mod.description !== undefined && typeof mod.description !== 'string') pushWarning(warnings, `${p}.description`, 'field_type', 'description 应为字符串');
      if (mod.allowSolo !== undefined && typeof mod.allowSolo !== 'boolean') pushWarning(warnings, `${p}.allowSolo`, 'field_type', 'allowSolo 应为布尔值');
      scanSlotFields(mod, p, ['name', 'description'], ctx);

      if (effId) {
        if (seen.has(effId)) {
          pushWarning(warnings, `${p}.id`, 'id_duplicate', `本包内自定义大类 ID「${effId}」重复（第 ${seen.get(effId) + 1} 项与第 ${i + 1} 项）：后者会被归一化去重丢弃`);
        } else {
          seen.set(effId, i);
        }
        const existing = idx.dailyModules.get(effId);
        const cls = classifyExisting(existing, ctx.packId);
        if (cls) {
          pushWarning(warnings, `${p}.id`, cls.code, `自定义大类 ID「${effId}」重复：${conflictEffect('customModule', cls.type, existing)}`);
        } else if (rawId.trim() && rawId.trim() !== effId && idx.dailyModules.has(rawId.trim())) {
          const rawExisting = idx.dailyModules.get(rawId.trim());
          pushWarning(warnings, `${p}.id`, 'id_conflict_official', `自定义大类 id「${rawId.trim()}」与已启用/内置大类同 ID，但自定义大类会自动补前缀为「${effId}」，不会覆盖原有大类（不会冲突）`);
        }
      }
    });
  }

  // ---- 日常卡 ----
  if (Array.isArray(rawDaily.cards)) {
    const seen = new Map();
    rawDaily.cards.forEach((card, i) => {
      const p = `daily.cards[${i}]`;
      if (!isObj(card)) {
        pushError(errors, p, 'card_type', '日常卡必须是对象（至少含 id / moduleId / text）');
        return;
      }
      const rawId = asStr(card.id, 64);
      const effId = rawId.trim();
      if (!effId) {
        pushError(errors, `${p}.id`, 'card_id_missing', '日常卡缺少非空 id（缺少 id 的卡片会被归一化丢弃）');
      }
      const body = firstNonEmptyStr(card.text, card.cue);
      if (!body) {
        pushError(errors, `${p}.text`, 'card_text_missing', '日常卡缺少正文：请填写非空 text（或 cue）；缺少正文的卡片无法生成有效内容');
      }
      scanSlotFields(card, p, ['title', 'text', 'cue'], ctx);

      const rawModule = typeof card.moduleId === 'string' ? card.moduleId.slice(0, 40) : '';
      const res = identity.cache.get(i) || resolveModuleRef(rawModule, identity, idx);
      if (!nonEmptyStr(rawModule)) {
        pushError(errors, `${p}.moduleId`, 'card_module_missing', '日常卡缺少 moduleId（所属大类）：没有 moduleId 的卡片无法挂载到任何大类，保存时会被丢弃');
      } else if (!res.found) {
        const looksCustom = nonEmptyStr(rawModule).startsWith('cm_');
        if (mergedCatalogKnown || looksCustom) {
          pushError(errors, `${p}.moduleId`, 'card_module_unknown', `日常卡所属大类「${rawModule}」不存在：须为本包 daily.customModules 中定义的自定义大类（自动 cm_ 前缀，如 cm_tea_house）或合并库中已有的日常大类（如 M01…）`);
        }
      } else if (res.rewritten || rawModule !== res.effective) {
        const rawTrim = rawModule.trim();
        if (rawTrim && rawTrim !== res.effective) {
          pushWarning(warnings, `${p}.moduleId`, 'id_alias_rewritten', `日常卡 moduleId「${rawModule}」已对齐为实际大类 ID「${res.effective}」（自定义大类会自动补 cm_ 前缀；校验器保存时会改写引用）`);
        }
      }

      if (card.level !== undefined && typeof card.level !== 'string' && typeof card.level !== 'number') pushWarning(warnings, `${p}.level`, 'field_type', 'level 应为字符串（L1/L2/L3）或数字');
      if (card.intensity !== undefined && !Number.isFinite(Number(card.intensity))) pushWarning(warnings, `${p}.intensity`, 'field_type', 'intensity 应为 1–3 的数字');
      if (card.title !== undefined && typeof card.title !== 'string') pushWarning(warnings, `${p}.title`, 'field_type', 'title 应为字符串');
      if (card.domains !== undefined && !Array.isArray(card.domains)) pushWarning(warnings, `${p}.domains`, 'field_type', 'domains 应为字符串数组');

      if (effId) {
        if (seen.has(effId)) {
          pushWarning(warnings, `${p}.id`, 'id_duplicate', `本包内日常卡 ID「${effId}」重复（第 ${seen.get(effId) + 1} 项与第 ${i + 1} 项）：后者会覆盖前者`);
        } else {
          seen.set(effId, i);
        }
        const existing = idx.dailyCards.get(effId);
        const cls = classifyExisting(existing, ctx.packId);
        if (cls) pushWarning(warnings, `${p}.id`, cls.code, `日常卡 ID「${effId}」重复：${conflictEffect('daily', cls.type, existing)}`);
      }
    });
  }

  // ---- 槽位模板 ----
  if (Array.isArray(rawDaily.slots)) {
    const seen = new Map();
    rawDaily.slots.forEach((slot, i) => {
      const p = `daily.slots[${i}]`;
      if (!isObj(slot)) {
        pushError(errors, p, 'slot_type', '槽位模板必须是对象（至少含 id / template 或 sentence）');
        return;
      }
      const rawId = asStr(slot.id, 40);
      const effId = rawId.trim() || `tpl_custom_${i + 1}`;
      const body = firstNonEmptyStr(slot.text, slot.template, slot.sentence);
      scanSlotFields(slot, p, ['text', 'template', 'sentence', 'description', 'name'], ctx);
      if (!body) {
        pushError(errors, `${p}.template`, 'slot_text_missing', '槽位模板缺少正文：请填写非空 template / sentence / text（含 {{slot:表名}} 占位）；空模板无法渲染');
      }
      if (slot.name !== undefined && typeof slot.name !== 'string') pushWarning(warnings, `${p}.name`, 'field_type', 'name 应为字符串');
      if (slot.domains !== undefined && !Array.isArray(slot.domains)) pushWarning(warnings, `${p}.domains`, 'field_type', 'domains 应为字符串数组');
      if (slot.allowSolo !== undefined && typeof slot.allowSolo !== 'boolean') pushWarning(warnings, `${p}.allowSolo`, 'field_type', 'allowSolo 应为布尔值');

      if (seen.has(effId)) {
        pushWarning(warnings, `${p}.id`, 'id_duplicate', `本包内槽位模板 ID「${effId}」重复（第 ${seen.get(effId) + 1} 项与第 ${i + 1} 项）：后者会覆盖前者`);
      } else {
        seen.set(effId, i);
      }
      const existing = idx.dailySlots.get(effId);
      const cls = classifyExisting(existing, ctx.packId);
      if (cls) pushWarning(warnings, `${p}.id`, cls.code, `槽位模板 ID「${effId}」重复：${conflictEffect('daily', cls.type, existing)}`);
    });
  }

  // ---- 熔炉 ----
  if (Array.isArray(rawDaily.furnaces) || isObj(rawDaily.furnaces)) {
    const entries = [];
    if (Array.isArray(rawDaily.furnaces)) {
      rawDaily.furnaces.forEach((raw, i) => entries.push({ raw, path: `daily.furnaces[${i}]`, fallbackId: `furnace_custom_${i + 1}` }));
    } else {
      for (const [key, raw] of Object.entries(rawDaily.furnaces)) entries.push({ raw, path: joinPath('daily.furnaces', key), fallbackId: key });
    }
    const seen = new Map();
    entries.forEach(({ raw, path: p, fallbackId }, i) => {
      if (!isObj(raw)) {
        pushError(errors, p, 'furnace_type', '熔炉条目必须是对象（含 action / image 词表）');
        return;
      }
      const rawId = asStr(raw.id, 40);
      const effId = Array.isArray(rawDaily.furnaces) ? rawId.trim() || fallbackId : fallbackId;
      if (!nonEmptyStr(raw.name)) pushWarning(warnings, `${p}.name`, 'furnace_name_missing', '熔炉缺少 name（工坊内会显示为回退名称）');
      if (raw.domains !== undefined && !Array.isArray(raw.domains)) pushWarning(warnings, `${p}.domains`, 'field_type', 'domains 应为字符串数组');

      const result = inspectFurnace(raw, p);
      for (const e of result.errors) pushError(errors, e.path, e.code, e.message);
      for (const w of result.warnings) pushWarning(warnings, w.path, w.code, w.message);

      // 熔炉词里也可能出现槽位引用（按文本扫描）
      const localSeen = new Set();
      for (const fieldName of ['action', 'image']) {
        if (Array.isArray(raw[fieldName])) {
          raw[fieldName].forEach((word, wi) => {
            if (typeof word === 'string') scanSlotText(word, `${p}.${fieldName}[${wi}]`, ctx, localSeen);
          });
        }
      }
      if (typeof raw.name === 'string') scanSlotText(raw.name, `${p}.name`, ctx, localSeen);

      if (seen.has(effId)) {
        pushWarning(warnings, `${p}.id`, 'id_duplicate', `本包内熔炉 ID「${effId}」重复（第 ${seen.get(effId) + 1} 项与第 ${i + 1} 项）：后者会覆盖前者`);
      } else {
        seen.set(effId, i);
      }
      const existing = idx.furnaces.get(effId);
      const cls = classifyExisting(existing, ctx.packId);
      if (cls) pushWarning(warnings, `${p}.id`, cls.code, `熔炉 ID「${effId}」重复：${conflictEffect('daily', cls.type, existing)}`);
    });
  }

  // ---- 反差 ----
  if (Array.isArray(rawDaily.contrasts)) {
    const seen = new Map();
    rawDaily.contrasts.forEach((item, i) => {
      const p = `daily.contrasts[${i}]`;
      if (!isObj(item)) {
        pushError(errors, p, 'contrast_type', '反差条目必须是对象（含 cue / container / payload）');
        return;
      }
      const rawId = asStr(item.id, 40);
      const effId = rawId.trim() || `dis_custom_${i + 1}`;
      scanSlotFields(item, p, ['title', 'container', 'payload', 'cue'], ctx);
      const hasContent = firstNonEmptyStr(item.cue, item.container, item.payload, item.title);
      if (!hasContent) {
        pushError(errors, p, 'contrast_content_missing', '反差条目缺少内容：至少填写 cue，或 container + payload');
      } else {
        if (!nonEmptyStr(item.cue)) pushWarning(warnings, `${p}.cue`, 'contrast_field_missing', '反差条目缺少 cue（给主 LLM 的写法指导）；建议补充');
        if (!nonEmptyStr(item.container) || !nonEmptyStr(item.payload)) {
          pushWarning(warnings, `${p}.payload`, 'contrast_field_missing', '反差条目缺少 container 或 payload：引擎将无法渲染「外壳 × 内核」结构');
        }
      }
      if (item.requiredThemes !== undefined) pushWarning(warnings, `${p}.requiredThemes`, 'unknown_field', '反差条目不支持 requiredThemes（该字段仅用于蓝图）；将被忽略');
      if (seen.has(effId)) pushWarning(warnings, `${p}.id`, 'id_duplicate', `本包内反差 ID「${effId}」重复：后者会覆盖前者`);
      else seen.set(effId, i);
      const cls = classifyExisting(idx.contrasts.get(effId), ctx.packId);
      if (cls) pushWarning(warnings, `${p}.id`, cls.code, `反差 ID「${effId}」重复：${conflictEffect('daily', cls.type, idx.contrasts.get(effId))}`);
    });
  }

  // ---- 伏笔 ----
  if (Array.isArray(rawDaily.foreshadowings)) {
    const seen = new Map();
    rawDaily.foreshadowings.forEach((item, i) => {
      const p = `daily.foreshadowings[${i}]`;
      if (!isObj(item)) {
        pushError(errors, p, 'foreshadowing_type', '伏笔条目必须是对象（含 stage1 / stage2 / branches）');
        return;
      }
      const rawId = asStr(item.id, 40);
      const effId = rawId.trim() || `seed_custom_${i + 1}`;
      scanSlotFields(item, p, ['name', 'stage1', 'stage2'], ctx);
      if (isObj(item.branches)) scanSlotFields(item.branches, `${p}.branches`, ['warm', 'comedic', 'suspense', 'ferment', 'stalemate', 'erupt'], ctx);
      if (!nonEmptyStr(item.stage1)) pushWarning(warnings, `${p}.stage1`, 'foreshadowing_stage_missing', '伏笔缺少 stage1（埋设阶段文本）：运行时无法正常埋下伏笔');
      if (!nonEmptyStr(item.stage2)) pushWarning(warnings, `${p}.stage2`, 'foreshadowing_stage_missing', '伏笔缺少 stage2（回收阶段文本）：运行时无法正常回收伏笔');
      if (item.branches !== undefined && !isObj(item.branches)) {
        pushWarning(warnings, `${p}.branches`, 'foreshadowing_branches_type', 'branches 应为 { warm, comedic, suspense, ferment, stalemate, erupt } 对象');
      } else if (isObj(item.branches)) {
        for (const b of ['warm', 'comedic', 'suspense', 'ferment', 'stalemate', 'erupt']) {
          if (item.branches[b] !== undefined && typeof item.branches[b] !== 'string') {
            pushWarning(warnings, `${p}.branches.${b}`, 'field_type', `branches.${b} 应为字符串`);
          }
        }
      }
      if (item.minDelay !== undefined && !Number.isFinite(Number(item.minDelay))) pushWarning(warnings, `${p}.minDelay`, 'field_type', 'minDelay 应为数字');
      if (item.maxDelay !== undefined && !Number.isFinite(Number(item.maxDelay))) pushWarning(warnings, `${p}.maxDelay`, 'field_type', 'maxDelay 应为数字');
      if (seen.has(effId)) pushWarning(warnings, `${p}.id`, 'id_duplicate', `本包内伏笔 ID「${effId}」重复：后者会覆盖前者`);
      else seen.set(effId, i);
      const cls = classifyExisting(idx.foreshadowings.get(effId), ctx.packId);
      if (cls) pushWarning(warnings, `${p}.id`, cls.code, `伏笔 ID「${effId}」重复：${conflictEffect('daily', cls.type, idx.foreshadowings.get(effId))}`);
    });
  }

  // ---- 减法层（negativeConstraints） ----
  if (Array.isArray(rawDaily.negatives)) {
    const seen = new Map();
    rawDaily.negatives.forEach((item, i) => {
      const p = `daily.negatives[${i}]`;
      if (!isObj(item)) {
        pushError(errors, p, 'negative_type', '减法条必须是对象（含 label / constraintText）');
        return;
      }
      const rawId = asStr(item.id, 40);
      const effId = rawId.trim() || `sub_custom_${i + 1}`;
      scanSlotFields(item, p, ['label', 'symptomPrompt', 'constraintText'], ctx);
      if (!nonEmptyStr(item.constraintText)) {
        pushError(errors, `${p}.constraintText`, 'negative_constraint_missing', '减法条缺少非空 constraintText：引擎只接受字符串 constraintText，缺失时该条会被跳过（可另用 label / symptomPrompt 辅助展示）');
      }
      if (!nonEmptyStr(item.label)) pushWarning(warnings, `${p}.label`, 'negative_field_missing', '减法条缺少 label：工坊/提示词展示会回退为空标题');
      if (!nonEmptyStr(item.symptomPrompt)) pushWarning(warnings, `${p}.symptomPrompt`, 'negative_field_missing', '减法条缺少 symptomPrompt：建议补充症状描述，便于 AI 判断何时触发');
      if (item.excludeModules !== undefined && !Array.isArray(item.excludeModules)) pushWarning(warnings, `${p}.excludeModules`, 'field_type', 'excludeModules 应为字符串数组');
      if (seen.has(effId)) pushWarning(warnings, `${p}.id`, 'id_duplicate', `本包内减法条 ID「${effId}」重复：后者会覆盖前者`);
      else seen.set(effId, i);
      const cls = classifyExisting(idx.negatives.get(effId), ctx.packId);
      if (cls) pushWarning(warnings, `${p}.id`, cls.code, `减法条 ID「${effId}」重复：${conflictEffect('daily', cls.type, idx.negatives.get(effId))}`);
    });
  }

  // ---- 日常向量（重力维度） ----
  if (Array.isArray(rawDaily.vectors)) {
    const seen = new Map();
    rawDaily.vectors.forEach((item, i) => {
      const p = `daily.vectors[${i}]`;
      if (!isObj(item)) {
        pushError(errors, p, 'daily_vector_type', '日常向量条目必须是对象（含 id: F19 / name / guide）');
        return;
      }
      const rawId = asStr(item.id, 16);
      const effId = rawId.trim();
      scanSlotFields(item, p, ['name', 'guide'], ctx);
      if (!/^F\d{2}$/.test(effId)) {
        pushError(errors, `${p}.id`, 'daily_vector_id_invalid', `日常向量 id 非法：「${effId || '缺失'}」；必须为 F01–F99 形式（如 F19），否则归一化会丢弃该条`);
      }
      if (!nonEmptyStr(item.name)) pushWarning(warnings, `${p}.name`, 'daily_vector_field_missing', '日常向量缺少 name：归一化会回退为默认名');
      if (!nonEmptyStr(item.guide)) pushWarning(warnings, `${p}.guide`, 'daily_vector_field_missing', '日常向量缺少 guide（给主 LLM 的引导语）');
      if (item.weight !== undefined && (!Number.isFinite(Number(item.weight)) || Number(item.weight) < 0)) pushWarning(warnings, `${p}.weight`, 'field_type', 'weight 应为非负数字（0–10）');
      if (effId) {
        if (seen.has(effId)) pushWarning(warnings, `${p}.id`, 'id_duplicate', `本包内日常向量 ID「${effId}」重复：后者会覆盖前者`);
        else seen.set(effId, i);
        const cls = classifyExisting(idx.dailyVectors.get(effId), ctx.packId);
        if (cls) pushWarning(warnings, `${p}.id`, cls.code, `日常向量 ID「${effId}」重复：${conflictEffect('daily', cls.type, idx.dailyVectors.get(effId))}`);
      }
    });
  }
}

// ---------------------------------------------------------------------------
// 故事链板块校验
// ---------------------------------------------------------------------------

function validateStoryArc(rawStory, ctx) {
  const { errors, warnings, idx, identity } = ctx;
  if (!isObj(rawStory)) return;

  for (const key of Object.keys(rawStory)) {
    if (!STORY_PACK_KEYS.includes(key)) {
      pushWarning(warnings, joinPath('storyArc', key), 'unknown_field', `未知故事链字段「storyArc.${key}」将被忽略（可能是拼写错误；支持字段：${STORY_PACK_KEYS.join(' / ')}）`);
    }
  }
  for (const key of STORY_PACK_KEYS) {
    if (rawStory[key] !== undefined && rawStory[key] !== null && !Array.isArray(rawStory[key])) {
      pushError(errors, `storyArc.${key}`, 'field_type', `storyArc.${key} 必须是数组`);
    }
  }

  // ---- 自定义题材 ----
  if (Array.isArray(rawStory.customThemes)) {
    const seenThemes = new Map();
    const seenInlineCards = new Map();
    rawStory.customThemes.forEach((theme, i) => {
      const p = `storyArc.customThemes[${i}]`;
      if (!isObj(theme)) {
        pushError(errors, p, 'theme_type', '自定义题材必须是对象（至少含 id / name / phases）');
        return;
      }
      const rawId = asStr(theme.id, 40);
      const effId = normalizeThemeId(rawId);
      if (!effId) {
        pushError(errors, `${p}.id`, 'theme_id_missing', '自定义题材缺少非空 id（缺少 id 的题材会被归一化丢弃）；建议使用 XM_ 前缀，如 XM_tea_arc');
      }
      if (!nonEmptyStr(theme.name)) pushWarning(warnings, `${p}.name`, 'theme_name_missing', '自定义题材缺少 name：归一化会回退为「自定义题材 N」');
      if (theme.intensity !== undefined && theme.intensity !== null && !INTENSITIES.includes(theme.intensity)) {
        pushError(errors, `${p}.intensity`, 'intensity_invalid', `题材 intensity 非法：「${String(theme.intensity)}」；必须为 light | tension | intense`);
      }
      if (theme.description !== undefined && typeof theme.description !== 'string') pushWarning(warnings, `${p}.description`, 'field_type', 'description 应为字符串');
      if (theme.domains !== undefined && !Array.isArray(theme.domains)) pushWarning(warnings, `${p}.domains`, 'field_type', 'domains 应为字符串数组');

      if (theme.phases !== undefined && theme.phases !== null && !isObj(theme.phases)) {
        pushError(errors, `${p}.phases`, 'theme_phases_type', '题材 phases 必须是对象：{ P1: [...], P2: [...], P3: [...], P4: [...] }');
      } else if (isObj(theme.phases)) {
        const phaseKeys = Object.keys(theme.phases);
        if (phaseKeys.length === 0) pushWarning(warnings, `${p}.phases`, 'theme_phases_empty', '题材 phases 为空：该题材没有任何相位卡');
        for (const ph of phaseKeys) {
          const pp = `${p}.phases.${ph}`;
          if (!PHASES.includes(ph)) {
            pushError(errors, pp, 'phase_invalid', `题材相位键「${ph}」非法：必须为 P1 | P2 | P3 | P4（其它键会被归一化忽略，整组卡丢失）`);
            continue;
          }
          const list = theme.phases[ph];
          if (!Array.isArray(list)) {
            pushError(errors, pp, 'phase_cards_type', `题材 phases.${ph} 必须是卡片数组`);
            continue;
          }
          list.forEach((card, ci) => {
            const cp = `${pp}[${ci}]`;
            if (!isObj(card)) {
              pushError(errors, cp, 'theme_card_type', '内联相位卡必须是对象（含 id / phase / text）');
              return;
            }
            // 内联相位卡：phase 缺省由所在相位桶决定；若提供则必须合法且与桶一致
            if (card.phase !== undefined && card.phase !== null) {
              if (!PHASES.includes(card.phase)) {
                pushError(errors, `${cp}.phase`, 'phase_invalid', `内联相位卡 phase 非法：「${String(card.phase)}」；必须为 P1 | P2 | P3 | P4`);
              } else if (card.phase !== ph) {
                pushWarning(warnings, `${cp}.phase`, 'phase_mismatch', `内联相位卡位于 phases.${ph} 桶，但 phase 写的是 ${card.phase}：归一化会以所在桶 ${ph} 为准`);
              }
            }
            const cardRawId = asStr(card.id, 64);
            let cardEffId = cardRawId.trim();
            if (!cardEffId) {
              cardEffId = effId ? `${effId}_P${ph.slice(1)}_${String(ci + 1).padStart(3, '0')}` : '';
              pushWarning(warnings, `${cp}.id`, 'theme_card_id_missing', `内联相位卡缺少 id：归一化会丢弃该卡（或保存时请补全 id）`);
            } else if (!effId || !cardEffId.startsWith(`${effId}_P`)) {
              const generated = effId ? `${effId}_P${ph.slice(1)}_${String(ci + 1).padStart(3, '0')}` : '';
              if (cardEffId !== generated && cardEffId) {
                // 归一化会保留不以「题材ID_P」开头的卡 id，因此这里以原 id 为准
              }
            }
            if (!nonEmptyStr(card.text)) {
              pushWarning(warnings, `${cp}.text`, 'theme_card_text_missing', '内联相位卡缺少 text：空卡会进入提示词，建议补全');
            }
            if (card.intensity !== undefined && card.intensity !== null && !INTENSITIES.includes(card.intensity)) {
              pushWarning(warnings, `${cp}.intensity`, 'intensity_invalid', `内联相位卡 intensity 非法：「${String(card.intensity)}」；必须为 light | tension | intense（该字段通常省略）`);
            }
            if (cardEffId) {
              if (seenInlineCards.has(cardEffId)) {
                pushWarning(warnings, `${cp}.id`, 'id_duplicate', `本包内题材卡 ID「${cardEffId}」重复：后者会被去重丢弃（首次出现在第 ${seenInlineCards.get(cardEffId) + 1} 项）`);
              } else {
                seenInlineCards.set(cardEffId, ci);
              }
              const existing = idx.themeCards.get(cardEffId);
              const cls = classifyExisting(existing, ctx.packId);
              if (cls) pushWarning(warnings, `${cp}.id`, cls.code, `题材卡 ID「${cardEffId}」重复：${conflictEffect('storyTheme', cls.type, existing)}`);
            }
          });
        }
      } else if (theme.phases === undefined || theme.phases === null) {
        pushWarning(warnings, `${p}.phases`, 'theme_phases_missing', '题材未提供 phases：该题材将没有任何相位卡');
      }

      if (effId) {
        if (seenThemes.has(effId)) {
          pushWarning(warnings, `${p}.id`, 'id_duplicate', `本包内自定义题材 ID「${effId}」重复：后者会覆盖前者`);
        } else {
          seenThemes.set(effId, i);
        }
        const existing = idx.themes.get(effId);
        const cls = classifyExisting(existing, ctx.packId);
        if (cls) {
          pushWarning(warnings, `${p}.id`, cls.code, `自定义题材 ID「${effId}」重复：${conflictEffect('storyTheme', cls.type, existing)}`);
        } else if (rawId.trim() && rawId.trim() !== effId && idx.themes.has(rawId.trim())) {
          pushWarning(warnings, `${p}.id`, 'id_conflict_official', `自定义题材 id「${rawId.trim()}」与已启用/内置题材同 ID，但自定义题材会自动补前缀为「${effId}」，不会覆盖原有题材（不会冲突）`);
        }
      }
    });
  }

  // ---- 题材卡（顶层 themeCards） ----
  if (Array.isArray(rawStory.themeCards)) {
    const seen = new Map();
    rawStory.themeCards.forEach((card, i) => {
      const p = `storyArc.themeCards[${i}]`;
      if (!isObj(card)) {
        pushError(errors, p, 'theme_card_type', '题材卡必须是对象（含 id / moduleId / phase / text）');
        return;
      }
      const rawId = asStr(card.id, 64);
      const effId = rawId.trim();
      if (!effId) pushError(errors, `${p}.id`, 'theme_card_id_missing', '题材卡缺少非空 id（缺少 id 的题卡会被归一化丢弃）');
      if (!nonEmptyStr(card.text)) pushError(errors, `${p}.text`, 'theme_card_text_missing', '题材卡缺少非空 text（缺少正文的题卡会被归一化丢弃）');

      const rawRef = card.moduleId ?? card.themeId;
      if (!nonEmptyStr(rawRef)) {
        pushError(errors, `${p}.moduleId`, 'theme_card_theme_missing', '题材卡缺少 moduleId（目标题材）：必须指向已有官方题材（如 M01）或本包/已启用包的自定义题材（XM_…）');
      } else {
        const rec = identity.themeCardList[i];
        const res = rec?.resolved || resolveThemeRef(rawRef, identity, identity.themeSet);
        if (!res.found) {
          const looksCustom = nonEmptyStr(rawRef).startsWith('XM_');
          if (ctx.mergedStoryCatalog || identity.packThemeIds.size > 0 || looksCustom) {
            pushError(errors, `${p}.moduleId`, 'theme_card_theme_unknown', `题材卡目标题材「${rawRef}」不存在：须为合并库已有题材（M01…）或本包 customThemes 中定义的题材（自动 XM_ 前缀，如 XM_tea_arc）`);
          }
        } else if (rawRef !== res.effective) {
          pushWarning(warnings, `${p}.moduleId`, 'id_alias_rewritten', `题材卡目标「${rawRef}」已对齐为实际题材 ID「${res.effective}」（自定义题材会自动补 XM_ 前缀；校验器保存时会改写引用）`);
        }
      }

      if (!hasOwn(card, 'phase') || card.phase === undefined || card.phase === null || card.phase === '') {
        pushError(errors, `${p}.phase`, 'phase_missing', '题材卡缺少 phase：必须显式指定 P1 | P2 | P3 | P4（工坊按相位归类，缺省不会自动补全）');
      } else if (!PHASES.includes(card.phase)) {
        pushError(errors, `${p}.phase`, 'phase_invalid', `题材卡 phase 非法：「${String(card.phase)}」；必须为 P1 | P2 | P3 | P4`);
      }
      if (card.intensity !== undefined && card.intensity !== null && !INTENSITIES.includes(card.intensity)) {
        pushError(errors, `${p}.intensity`, 'intensity_invalid', `题材卡 intensity 非法：「${String(card.intensity)}」；必须为 light | tension | intense`);
      }

      if (effId) {
        if (seen.has(effId)) pushWarning(warnings, `${p}.id`, 'id_duplicate', `本包内题材卡 ID「${effId}」重复：后者会覆盖前者`);
        else seen.set(effId, i);
        const cls = classifyExisting(idx.themeCards.get(effId), ctx.packId);
        if (cls) pushWarning(warnings, `${p}.id`, cls.code, `题材卡 ID「${effId}」重复：${conflictEffect('storyTheme', cls.type, idx.themeCards.get(effId))}`);
      }
    });
  }

  // ---- 故事链镜头词条 ----
  if (Array.isArray(rawStory.vectors)) {
    const knownDims = new Set([...idx.dimensionIds, ...identity.packDimIds]);
    const seen = new Map();
    rawStory.vectors.forEach((item, i) => {
      const p = `storyArc.vectors[${i}]`;
      if (!isObj(item)) {
        pushError(errors, p, 'story_vector_type', '镜头词条必须是对象：{ dimensionId: "V06", index: 101, text } 或维度形式 { id: "V17", name, vectors: [...] }');
        return;
      }
      const dimRaw = typeof item.dimensionId === 'string' ? item.dimensionId : typeof item.dimId === 'string' ? item.dimId : '';
      const isLeaf = Boolean(dimRaw) || item.text !== undefined;
      if (isLeaf) {
        const did = dimRaw.trim();
        if (!STORY_VECTOR_DIM_RE.test(did)) {
          pushError(errors, `${p}.dimensionId`, 'story_vector_dimension_invalid', `单条镜头词条的 dimensionId 非法：「${did || '缺失'}」；必须为 V01–V99（如 V06）。若要新增维度，请用 { id: "V17", name: "…", vectors: [...] }`);
        } else if (knownDims.size > 0 && !knownDims.has(did)) {
          pushError(errors, `${p}.dimensionId`, 'story_vector_dimension_unknown', `单条镜头词条引用了不存在的维度「${did}」：单条词条只能挂到合并库已有维度或本包维度形式的 { id } 上；新增维度请用 { id: "${did}", name: "…", vectors: [...] }`);
        }
        if (!nonEmptyStr(item.text)) {
          pushError(errors, `${p}.text`, 'story_vector_text_missing', '单条镜头词条缺少非空 text');
        }
        if (item.index !== undefined && (!Number.isFinite(Number(item.index)) || Number(item.index) < 1 || Number(item.index) > 9999)) {
          pushWarning(warnings, `${p}.index`, 'field_type', 'index 应为 1–9999 的整数（缺省为 1）');
        }
        const rawId = asStr(item.id, 16);
        let effId = rawId.trim();
        if (effId && !STORY_VECTOR_ID_RE.test(effId)) {
          pushWarning(warnings, `${p}.id`, 'story_vector_id_shape', `词条 id「${effId}」不符合 V06_101 形状：归一化会按 dimensionId + index 自动生成 ID`);
          effId = '';
        }
        if (!effId && STORY_VECTOR_DIM_RE.test(did)) {
          effId = `${did}_${String(Math.trunc(Number(item.index) || 1)).padStart(3, '0')}`;
        }
        if (effId) {
          if (seen.has(effId)) pushWarning(warnings, `${p}.id`, 'id_duplicate', `本包内镜头词条 ID「${effId}」重复：后者会覆盖前者`);
          else seen.set(effId, i);
          const existing = idx.storyVectors.get(effId);
          const cls = classifyExisting(existing, ctx.packId);
          if (cls) pushWarning(warnings, `${p}.id`, cls.code, `镜头词条 ID「${effId}」重复：${conflictEffect('storyAsset', cls.type, existing)}`);
        }
      } else {
        // 维度形式
        const rawId = asStr(item.id, 16);
        const effId = rawId.trim();
        if (!STORY_VECTOR_DIM_RE.test(effId)) {
          pushError(errors, `${p}.id`, 'story_vector_id_invalid', `镜头维度 id 非法：「${effId || '缺失'}」；必须为 V01–V99（如 V17）。若只是单条词条，请用 { dimensionId: "V06", index, text } 形式`);
        }
        if (item.vectors !== undefined && !Array.isArray(item.vectors)) {
          pushError(errors, `${p}.vectors`, 'story_vector_vectors_type', '维度形式词条的 vectors 必须是 { id?, text } 数组');
        } else if (Array.isArray(item.vectors)) {
          if (item.vectors.length === 0) pushWarning(warnings, `${p}.vectors`, 'story_vector_vectors_empty', '维度形式的 vectors 为空：该维度不会产生任何镜头词条');
          item.vectors.forEach((v, vi) => {
            const vp = `${p}.vectors[${vi}]`;
            if (!isObj(v)) {
              pushError(errors, vp, 'story_vector_type', '维度内镜头词条必须是对象（含 text）');
              return;
            }
            if (!nonEmptyStr(v.text)) pushError(errors, `${vp}.text`, 'story_vector_text_missing', '镜头词条缺少非空 text（缺少 text 的词条会被归一化丢弃）');
          });
        }
        if (effId) {
          const existing = idx.storyVectors.get(effId);
          const cls = classifyExisting(existing, ctx.packId);
          if (cls) pushWarning(warnings, `${p}.id`, cls.code, `镜头维度 ID「${effId}」重复：${conflictEffect('storyAsset', cls.type, existing)}`);
        }
      }
    });
  }

  // ---- 骨架 ----
  if (Array.isArray(rawStory.skeletons)) {
    const seen = new Map();
    rawStory.skeletons.forEach((sk, i) => {
      const p = `storyArc.skeletons[${i}]`;
      if (!isObj(sk)) {
        pushError(errors, p, 'skeleton_type', '骨架必须是对象（至少含 id / name / beats）');
        return;
      }
      const rawId = asStr(sk.id, 40);
      const effId = normalizeSkeletonId(rawId, i);
      if (!rawId.trim()) pushWarning(warnings, `${p}.id`, 'skeleton_id_missing', `骨架缺少 id：归一化会自动生成「${effId}」；蓝图引用时请使用该 ID`);
      if (!nonEmptyStr(sk.name)) pushWarning(warnings, `${p}.name`, 'skeleton_name_missing', '骨架缺少 name：归一化会回退为「自定义骨架 N」');
      if (!nonEmptyStr(sk.title)) pushWarning(warnings, `${p}.title`, 'skeleton_title_missing', '骨架缺少 title：归一化会回退为「自定义结构骨架」');

      const beats = sk.beats;
      if (!Array.isArray(beats)) {
        pushError(errors, `${p}.beats`, 'skeleton_beats_required', '骨架缺少 beats 数组：至少需要 2 节（每节含 phase / title / structuralTask / onionLockMode）');
      } else {
        if (beats.length < 2) {
          pushError(errors, `${p}.beats`, 'skeleton_beats_min', `骨架「${effId}」只有 ${beats.length} 节：至少需要 2 节才能构成故事链节拍`);
        }
        if (beats.length > 8) {
          pushWarning(warnings, `${p}.beats`, 'skeleton_beats_truncated', `骨架「${effId}」有 ${beats.length} 节：归一化只保留前 8 节，超出部分会被丢弃`);
        }
        beats.forEach((beat, bi) => {
          const bp = `${p}.beats[${bi}]`;
          if (!isObj(beat)) {
            pushError(errors, bp, 'beat_type', '节拍必须是对象（含 phase / title / structuralTask / onionLockMode）');
            return;
          }
          if (beat.phase === undefined || beat.phase === null || beat.phase === '') {
            pushError(errors, `${bp}.phase`, 'phase_missing', `第 ${bi + 1} 节缺少 phase：必须为 P1 | P2 | P3 | P4`);
          } else if (!PHASES.includes(beat.phase)) {
            pushError(errors, `${bp}.phase`, 'phase_invalid', `第 ${bi + 1} 节 phase 非法：「${String(beat.phase)}」；必须为 P1 | P2 | P3 | P4`);
          }
          if (beat.onionLockMode === undefined || beat.onionLockMode === null || beat.onionLockMode === '') {
            pushError(errors, `${bp}.onionLockMode`, 'onion_lock_missing', `第 ${bi + 1} 节缺少 onionLockMode：必须为 full | half | off（缺省不会自动补全，请显式填写）`);
          } else if (!ONION_LOCK_MODES.includes(beat.onionLockMode)) {
            pushError(errors, `${bp}.onionLockMode`, 'onion_lock_invalid', `第 ${bi + 1} 节 onionLockMode 非法：「${String(beat.onionLockMode)}」；必须为 full | half | off`);
          }
          if (!nonEmptyStr(beat.title)) {
            pushError(errors, `${bp}.title`, 'beat_title_missing', `第 ${bi + 1} 节缺少非空 title（节拍短名）`);
          }
          if (!nonEmptyStr(beat.structuralTask)) {
            pushError(errors, `${bp}.structuralTask`, 'beat_task_missing', `第 ${bi + 1} 节缺少非空 structuralTask（给主 LLM 的结构任务）`);
          }
          if (beat.vectorAffinity !== undefined && !Array.isArray(beat.vectorAffinity)) {
            pushWarning(warnings, `${bp}.vectorAffinity`, 'field_type', 'vectorAffinity 应为字符串数组（V01–V99）');
          }
          if (beat.isTwistAnchor !== undefined && typeof beat.isTwistAnchor !== 'boolean') {
            pushWarning(warnings, `${bp}.isTwistAnchor`, 'field_type', 'isTwistAnchor 应为布尔值');
          }
          if (beat.beatIndex !== undefined && (!Number.isFinite(Number(beat.beatIndex)))) {
            pushWarning(warnings, `${bp}.beatIndex`, 'field_type', 'beatIndex 应为数字（归一化会按数组顺序重排）');
          }
        });
      }

      if (seen.has(effId)) {
        pushWarning(warnings, `${p}.id`, 'id_duplicate', `本包内骨架 ID「${effId}」重复：后者会覆盖前者`);
      } else {
        seen.set(effId, i);
      }
      const existing = idx.skeletons.get(effId);
      const cls = classifyExisting(existing, ctx.packId);
      if (cls) {
        pushWarning(warnings, `${p}.id`, cls.code, `骨架 ID「${effId}」重复：${conflictEffect('storyAsset', cls.type, existing)}`);
      } else if (rawId.trim() && rawId.trim() !== effId && idx.skeletons.has(rawId.trim())) {
        pushWarning(warnings, `${p}.id`, 'id_conflict_official', `骨架 id「${rawId.trim()}」与已启用/内置骨架同 ID，但归一化会自动补 sk_ 前缀为「${effId}」，不会冲突；蓝图引用请写「${effId}」`);
      }
    });
  }

  // ---- 蓝图 ----
  if (Array.isArray(rawStory.blueprints)) {
    const seen = new Map();
    rawStory.blueprints.forEach((bp, i) => {
      const p = `storyArc.blueprints[${i}]`;
      if (!isObj(bp)) {
        pushError(errors, p, 'blueprint_type', '蓝图必须是对象（含 id / name / skeletonId / themes）');
        return;
      }
      const rawId = asStr(bp.id, 40);
      const effId = normalizeBlueprintId(rawId, i);
      if (!rawId.trim()) pushWarning(warnings, `${p}.id`, 'blueprint_id_missing', `蓝图缺少 id：归一化会自动生成「${effId}」`);
      if (!nonEmptyStr(bp.name)) pushWarning(warnings, `${p}.name`, 'blueprint_name_missing', '蓝图缺少 name：归一化会回退为「自定义蓝图 N」');

      const rec = identity.blueprintList[i];
      const rawSkel = asStr(bp.skeletonId, 40);
      const sres = rec?.sres || resolveSkeletonRef(rawSkel, identity, identity.skeletonSet);
      if (!nonEmptyStr(rawSkel)) {
        pushError(errors, `${p}.skeletonId`, 'blueprint_skeleton_missing', '蓝图缺少 skeletonId：必须引用合并库已有骨架（如 sk_classic_4）或本包 customThemes 同级定义的 skeletons（自动 sk_ 前缀）');
      } else if (!sres.found) {
        pushError(errors, `${p}.skeletonId`, 'blueprint_skeleton_unknown', `蓝图引用的骨架「${rawSkel}」不存在：须为合并库已有骨架（如 sk_classic_4 / sk_…）或本包 skeletons 中定义的骨架；当前可用骨架 ${identity.skeletonSet.size} 个`);
      } else if (rawSkel !== sres.effective) {
        pushWarning(warnings, `${p}.skeletonId`, 'id_alias_rewritten', `蓝图 skeletonId「${rawSkel}」已对齐为实际骨架 ID「${sres.effective}」（自定义骨架会自动补 sk_ 前缀；校验器保存时会改写引用）`);
      }

      const field = ['themes', 'requiredThemes', 'themeIds', 'themeRefs'].find((k) => hasOwn(bp, k)) || '';
      const themesRaw = field ? bp[field] : undefined;
      if (!field || themesRaw === undefined || themesRaw === null) {
        pushWarning(warnings, `${p}.themes`, 'blueprint_themes_missing', '蓝图未提供 themes：将不限定题材；建议至少引用 1 个合并库已有题材或本包自定义题材（如 ["M01", "XM_tea_arc"]）');
      } else if (!Array.isArray(themesRaw)) {
        pushError(errors, `${p}.${field}`, 'blueprint_themes_type', `蓝图 ${field} 必须是数组：字符串数组（["M01"]）或 { id, primary } 数组`);
      } else {
        if (themesRaw.length === 0) {
          pushWarning(warnings, `${p}.${field}`, 'blueprint_themes_empty', '蓝图 themes 为空：将不限定题材；建议至少引用 1 个题材');
        }
        themesRaw.forEach((entry, ti) => {
          const tp = `${p}.${field}[${ti}]`;
          if (typeof entry === 'string') {
            const r = resolveThemeRef(entry, identity, identity.themeSet);
            if (!r.found) {
              pushError(errors, tp, 'blueprint_theme_unknown', `蓝图引用的题材「${entry}」不存在：须为合并库已有题材（M01…）或本包 customThemes 中定义的题材（自动 XM_ 前缀，如 XM_tea_arc）；当前可用题材 ${identity.themeSet.size} 个`);
            } else if (entry !== r.effective) {
              pushWarning(warnings, tp, 'id_alias_rewritten', `蓝图题材「${entry}」已对齐为实际题材 ID「${r.effective}」（自定义题材会自动补 XM_ 前缀；校验器保存时会改写引用）`);
            }
          } else if (isObj(entry)) {
            const ref = entry.id ?? entry.themeId;
            if (!nonEmptyStr(ref)) {
              pushError(errors, `${tp}.id`, 'blueprint_theme_id_missing', '蓝图题材项缺少 id（应为 { id: "M01", primary: true } 或直接写字符串）');
              return;
            }
            const r = resolveThemeRef(ref, identity, identity.themeSet);
            if (!r.found) {
              pushError(errors, `${tp}.id`, 'blueprint_theme_unknown', `蓝图引用的题材「${ref}」不存在：须为合并库已有题材（M01…）或本包 customThemes 中定义的题材（自动 XM_ 前缀，如 XM_tea_arc）；当前可用题材 ${identity.themeSet.size} 个`);
            } else if (ref !== r.effective) {
              pushWarning(warnings, `${tp}.id`, 'id_alias_rewritten', `蓝图题材「${ref}」已对齐为实际题材 ID「${r.effective}」（自定义题材会自动补 XM_ 前缀；校验器保存时会改写引用）`);
            }
          } else {
            pushError(errors, tp, 'blueprint_theme_type', '蓝图题材项必须是字符串（题材 ID）或 { id, primary } 对象');
          }
        });
      }

      if (bp.recommendedTwistLifecycle !== undefined && bp.recommendedTwistLifecycle !== null) {
        if (!TWIST_LIFECYCLES.includes(bp.recommendedTwistLifecycle)) {
          pushError(errors, `${p}.recommendedTwistLifecycle`, 'blueprint_lifecycle_invalid', `蓝图 recommendedTwistLifecycle 非法：「${String(bp.recommendedTwistLifecycle)}」；必须为 mid_ambush | two_stage | finale_encore`);
        }
      }
      if (bp.defaultEndingTone !== undefined && bp.defaultEndingTone !== null && typeof bp.defaultEndingTone !== 'string') {
        pushWarning(warnings, `${p}.defaultEndingTone`, 'field_type', 'defaultEndingTone 应为字符串（尾声 ID）');
      }

      if (seen.has(effId)) {
        pushWarning(warnings, `${p}.id`, 'id_duplicate', `本包内蓝图 ID「${effId}」重复：后者会覆盖前者`);
      } else {
        seen.set(effId, i);
      }
      const existing = idx.blueprints.get(effId);
      const cls = classifyExisting(existing, ctx.packId);
      if (cls) pushWarning(warnings, `${p}.id`, cls.code, `蓝图 ID「${effId}」重复：${conflictEffect('storyAsset', cls.type, existing)}`);
    });
  }

  // ---- 暗牌 ----
  if (Array.isArray(rawStory.twists)) {
    const seen = new Map();
    rawStory.twists.forEach((tw, i) => {
      const p = `storyArc.twists[${i}]`;
      if (!isObj(tw)) {
        pushError(errors, p, 'twist_type', '暗牌必须是对象（含 name / lifecycle / seedCue / revealCue）');
        return;
      }
      const rawId = asStr(tw.id, 40);
      const effId = normalizeTwistId(rawId, i);
      if (!nonEmptyStr(tw.name)) pushWarning(warnings, `${p}.name`, 'twist_name_missing', '暗牌缺少 name：归一化会回退为「自定义暗牌 N」');
      const lifecycleRaw = tw.lifecycle;
      if (lifecycleRaw !== undefined && lifecycleRaw !== null && !TWIST_LIFECYCLES.includes(lifecycleRaw)) {
        pushError(errors, `${p}.lifecycle`, 'twist_lifecycle_invalid', `暗牌 lifecycle 非法：「${String(lifecycleRaw)}」；必须为 mid_ambush | two_stage | finale_encore`);
      }
      const flagsTwoStage = rawIsTwoStage(tw);
      const effectiveTwoStage = flagsTwoStage || lifecycleRaw === 'two_stage';
      if (flagsTwoStage && nonEmptyStr(lifecycleRaw) && lifecycleRaw !== 'two_stage' && TWIST_LIFECYCLES.includes(lifecycleRaw)) {
        pushWarning(warnings, `${p}.lifecycle`, 'twist_lifecycle_mismatch', `暗牌带有 two_stage 标记（type/twoStage），但 lifecycle 为「${lifecycleRaw}」：归一化以 lifecycle 为准，将不会按 two_stage 处理；请统一为 lifecycle: "two_stage"`);
      }
      if (tw.intensity !== undefined && tw.intensity !== null && !INTENSITIES.includes(tw.intensity)) {
        pushError(errors, `${p}.intensity`, 'intensity_invalid', `暗牌 intensity 非法：「${String(tw.intensity)}」；必须为 light | tension | intense`);
      }
      if (effectiveTwoStage) {
        if (!nonEmptyStr(tw.seedCue)) {
          pushError(errors, `${p}.seedCue`, 'twist_seed_cue_missing', `two_stage 暗牌缺少非空 seedCue（第一段埋设线索）；two_stage 必须同时提供 seedCue 与 revealCue`);
        }
        if (!nonEmptyStr(tw.revealCue)) {
          pushError(errors, `${p}.revealCue`, 'twist_reveal_cue_missing', `two_stage 暗牌缺少非空 revealCue（第二段揭露反转）；two_stage 必须同时提供 seedCue 与 revealCue`);
        }
      } else {
        if (tw.seedCue !== undefined && tw.seedCue !== null && typeof tw.seedCue !== 'string') pushWarning(warnings, `${p}.seedCue`, 'field_type', 'seedCue 应为字符串');
        if (tw.revealCue !== undefined && tw.revealCue !== null && typeof tw.revealCue !== 'string') pushWarning(warnings, `${p}.revealCue`, 'field_type', 'revealCue 应为字符串');
      }
      if (tw.allowSolo !== undefined && typeof tw.allowSolo !== 'boolean') pushWarning(warnings, `${p}.allowSolo`, 'field_type', 'allowSolo 应为布尔值');

      if (seen.has(effId)) {
        pushWarning(warnings, `${p}.id`, 'id_duplicate', `本包内暗牌 ID「${effId}」重复：后者会覆盖前者`);
      } else {
        seen.set(effId, i);
      }
      const existing = idx.twists.get(effId);
      const cls = classifyExisting(existing, ctx.packId);
      if (cls) pushWarning(warnings, `${p}.id`, cls.code, `暗牌 ID「${effId}」重复：${conflictEffect('storyAsset', cls.type, existing)}`);
    });
  }

  // ---- 尾声基调 ----
  if (Array.isArray(rawStory.endingTones)) {
    const seen = new Map();
    rawStory.endingTones.forEach((tone, i) => {
      const p = `storyArc.endingTones[${i}]`;
      if (!isObj(tone)) {
        pushError(errors, p, 'ending_tone_type', '尾声基调必须是对象（含 name / icon / cue）');
        return;
      }
      const rawId = asStr(tone.id, 40);
      const effId = normalizeToneId(rawId, i);
      if (!nonEmptyStr(tone.name)) pushWarning(warnings, `${p}.name`, 'ending_tone_name_missing', '尾声基调缺少 name：归一化会回退为「自定义尾声 N」');
      if (!nonEmptyStr(tone.cue)) pushWarning(warnings, `${p}.cue`, 'ending_tone_cue_missing', '尾声基调缺少 cue（收束写法指导）：建议补充');
      if (tone.icon !== undefined && typeof tone.icon !== 'string') pushWarning(warnings, `${p}.icon`, 'field_type', 'icon 应为字符串');

      if (seen.has(effId)) pushWarning(warnings, `${p}.id`, 'id_duplicate', `本包内尾声基调 ID「${effId}」重复：后者会覆盖前者`);
      else seen.set(effId, i);
      const existing = idx.endingTones.get(effId);
      const cls = classifyExisting(existing, ctx.packId);
      if (cls) pushWarning(warnings, `${p}.id`, cls.code, `尾声基调 ID「${effId}」重复：${conflictEffect('storyAsset', cls.type, existing)}`);
    });
  }

  // ---- 重力参考 ----
  if (Array.isArray(rawStory.gravityRefs)) {
    const seen = new Map();
    rawStory.gravityRefs.forEach((ref, i) => {
      const p = `storyArc.gravityRefs[${i}]`;
      if (!isObj(ref)) {
        pushError(errors, p, 'gravity_ref_type', '重力参考必须是对象（含 group / groupName / text）');
        return;
      }
      const rawId = asStr(ref.id, 40);
      const effId = rawId.trim() || `g_custom_${i + 1}`;
      if (!nonEmptyStr(ref.text)) pushWarning(warnings, `${p}.text`, 'gravity_ref_text_missing', '重力参考缺少 text：该参考不会产生实际效果');
      if (!nonEmptyStr(ref.group)) pushWarning(warnings, `${p}.group`, 'gravity_ref_group_missing', '重力参考缺少 group：归一化会归入 custom 组');
      if (!nonEmptyStr(ref.groupName)) pushWarning(warnings, `${p}.groupName`, 'gravity_ref_group_name_missing', '重力参考缺少 groupName：将回退为「自定义参考」');

      if (seen.has(effId)) pushWarning(warnings, `${p}.id`, 'id_duplicate', `本包内重力参考 ID「${effId}」重复：后者会覆盖前者`);
      else seen.set(effId, i);
      const existing = idx.gravityRefs.get(effId);
      const cls = classifyExisting(existing, ctx.packId);
      if (cls) pushWarning(warnings, `${p}.id`, cls.code, `重力参考 ID「${effId}」重复：${conflictEffect('storyAsset', cls.type, existing)}`);
    });
  }
}

// ---------------------------------------------------------------------------
// validatePack
// ---------------------------------------------------------------------------

/**
 * 校验 FateWeavePack v1，供导入预检与单条保存复用。
 *
 * @param {object|string} packJson 包对象或 JSON 字符串
 * @param {object|Array} [mergedLexicon] { daily, storyArc } / 合并结果 / { lexicon, dailyLexicon, storyLexicon, globalSettings }
 * @param {object} [options] { baseMerged?, installedPackIds?, isUpgrade?, currentPackId?, lexicon?, globalSettings? }
 * @returns {{ok:boolean, errors:Array, warnings:Array, stats:object, packId:string, packName:string, version:string, upgrade:boolean, pack:object|null}}
 */
export function validatePack(packJson, mergedLexicon = {}, options = {}) {
  const errors = [];
  const warnings = [];
  const opts = isObj(options) ? options : {};
  const result = {
    ok: false,
    errors,
    warnings,
    stats: emptyStats(),
    packId: '',
    packName: '',
    version: '',
    upgrade: false,
    pack: null,
  };

  try {
    let raw = packJson;
    let byteSource = '';
    let parseFailed = false;
    if (typeof raw === 'string') {
      byteSource = raw;
      const trimmed = raw.trim();
      if (!trimmed) {
        pushError(errors, '$', 'json_empty', '包内容为空：请粘贴 FateWeavePack v1 JSON 或选择文件');
        result.ok = false;
        return result;
      }
      try {
        raw = JSON.parse(trimmed);
      } catch (err) {
        parseFailed = true;
        pushError(errors, '$', 'json_invalid', `JSON 解析失败：${err?.message || '格式错误'}。请检查引号、逗号与括号是否配对`);
      }
    }
    if (parseFailed) {
      result.ok = false;
      return result;
    }
    try {
      if (!isObj(raw)) {
        pushError(errors, '$', 'pack_type', '包内容必须是一个 JSON 对象（FateWeavePack v1），不能是数组/字符串/数字/null');
        result.ok = false;
        return result;
      }
      // 兼容 { pack: {...} } 包装（导出文件 / 复制粘贴常见形态）
      if (isObj(raw.pack) && raw.schema === undefined && raw.packId === undefined) raw = raw.pack;
      if (!byteSource) {
        try {
          byteSource = JSON.stringify(raw) ?? '';
        } catch {
          byteSource = '';
        }
      }
      result.stats = buildStats(raw, byteSource);

      // ---- 顶层字段 ----
      for (const key of Object.keys(raw)) {
        if (!PACK_TOP_KEYS.includes(key)) {
          pushWarning(warnings, key, 'unknown_field', `未知顶层字段「${key}」将被忽略（可能是拼写错误；支持字段：${PACK_TOP_KEYS.join(' / ')}）`);
        }
      }
      if (raw.schema !== FATE_WEAVE_PACK_SCHEMA) {
        const got = raw.schema === undefined || raw.schema === null ? '缺失' : `「${String(raw.schema)}」`;
        pushError(errors, 'schema', 'schema_invalid', `schema 非法：${got}；必须严格等于 "${FATE_WEAVE_PACK_SCHEMA}"`);
      }

      const rawPackId = typeof raw.packId === 'string' ? raw.packId : '';
      const packId = rawPackId.trim();
      if (!packId) {
        pushError(errors, 'packId', 'pack_id_required', 'packId 不能为空：请填写稳定的英文/数字包标识（如 my_theme_pack），同 packId 可用于无损升级');
      } else {
        result.packId = packId;
        if (!PACK_ID_RE.test(packId)) {
          pushError(errors, 'packId', 'pack_id_invalid', `packId「${packId}」不安全或过长：仅允许字母、数字、下划线、点、连字符，以字母/数字开头，最长 64 字符（避免路径/文件名/键名问题）`);
        }
        if (packId === LOCAL_USER_PACK_ID) {
          pushWarning(warnings, 'packId', 'reserved_pack_id', `packId 为内置本地包保留值「${LOCAL_USER_PACK_ID}」：仅用于更新「我的本地创作」，不会覆盖官方词库；导出分享请改用独立 packId`);
        }
      }

      const rawName = typeof raw.name === 'string' ? raw.name : '';
      if (!rawName.trim()) {
        pushError(errors, 'name', 'name_required', 'name 不能为空：请填写包的展示名称（如「我的主题扩充包」）');
      } else {
        result.packName = rawName.trim();
        if (rawName.trim().length > 60) pushWarning(warnings, 'name', 'name_too_long', 'name 超过 60 字：归一化会截断，建议精简');
      }

      if (raw.version !== undefined && raw.version !== null) {
        if (typeof raw.version !== 'string' || !raw.version.trim()) {
          pushWarning(warnings, 'version', 'version_invalid', 'version 应为非空字符串（如 "1.0.0"）；归一化将回退为 "1.0.0"');
        } else {
          result.version = raw.version.trim();
        }
      }
      for (const key of ['author', 'description', 'updatedAt']) {
        if (raw[key] !== undefined && raw[key] !== null && typeof raw[key] !== 'string') {
          pushWarning(warnings, key, 'field_type', `${key} 应为字符串`);
        }
      }
      if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') pushWarning(warnings, 'enabled', 'field_type', 'enabled 应为布尔值（缺省 true）');
      if (raw.isBuiltinLocal !== undefined && typeof raw.isBuiltinLocal !== 'boolean') pushWarning(warnings, 'isBuiltinLocal', 'field_type', 'isBuiltinLocal 应为布尔值');

      // ---- 板块容器 ----
      const rawDaily = raw.daily;
      const rawStory = raw.storyArc;
      if (rawDaily !== undefined && rawDaily !== null && !isObj(rawDaily)) {
        pushError(errors, 'daily', 'daily_type', 'daily 必须是对象（可省略；支持字段：' + DAILY_PACK_KEYS.join(' / ') + '）');
      }
      if (rawStory !== undefined && rawStory !== null && !isObj(rawStory)) {
        pushError(errors, 'storyArc', 'storyArc_type', 'storyArc 必须是对象（可省略；支持字段：' + STORY_PACK_KEYS.join(' / ') + '）');
      }
      const dailyObj = isObj(rawDaily) ? rawDaily : {};
      const storyObj = isObj(rawStory) ? rawStory : {};

      // ---- 合并词库索引 ----
      const lex = resolveLexicon(mergedLexicon, opts);
      const idx = buildLexiconIndex(lex);
      const installedPacks = collectInstalledPackIds(mergedLexicon, opts);
      const mergedDailyCatalog = idx.flags.dailyModulesListed || idx.dailyModules.size > 0 || isObj(lex.daily?._meta);
      const mergedStoryCatalog = idx.flags.storyModulesListed || idx.themes.size > 0 || isObj(lex.story?._meta);

      // ---- 槽位表 / 身份别名 ----
      const availableSlotTables = validateSlotTables(dailyObj, idx, errors, warnings);
      const dailyIdentity = buildDailyIdentity(dailyObj, idx);
      const storyIdentity = buildStoryIdentity(storyObj, idx);
      const ctx = {
        errors,
        warnings,
        idx,
        packId,
        mergedDailyCatalog,
        mergedStoryCatalog,
        availableSlotTables,
      };

      // ---- 板块校验 ----
      validateDaily(dailyObj, { ...ctx, identity: dailyIdentity });
      validateStoryArc(storyObj, { ...ctx, identity: storyIdentity });

      // ---- 升级检测 ----
      const upgradeRequested = opts.isUpgrade === true || opts.upgrade === true
        || (nonEmptyStr(opts.currentPackId) && nonEmptyStr(opts.currentPackId) === packId);
      const upgrade = Boolean(
        (packId && installedPacks.has(packId))
        || upgradeRequested
        || (packId && idx.packIds.has(packId))
      );
      result.upgrade = upgrade;
      if (upgrade && packId) {
        pushWarning(warnings, 'packId', 'upgrade_mode', `检测到同 packId「${packId}」已安装：按无损升级处理，将覆盖更新旧条目（同 ID 冲突仅作提示、不阻断）`);
      }

      // ---- 包体体积 ----
      if (result.stats.bytes > MAX_PACK_BYTES) {
        pushWarning(warnings, '$', 'pack_too_large', `包体约 ${result.stats.kb} KB（${result.stats.bytes} 字节），超过 256KB 软上限：可能拖慢导入/合并与提示词注入，建议拆分或精简（该提醒不阻断导入）`);
      }
      if (result.stats.totalItems === 0 && errors.length === 0) {
        pushWarning(warnings, '$', 'pack_empty', '包内没有任何条目（daily / storyArc 均为空）：导入后不会产生任何扩充效果');
      }

      // ---- 归一化输出 ----
      if (errors.length === 0) {
        try {
          const prepared = prepareForNormalize(raw, dailyIdentity, storyIdentity, availableSlotTables);
          const normalized = normalizeFateWeavePack(prepared, 0);
          if (normalized) {
            result.pack = normalized;
            result.packId = normalized.packId || result.packId;
            result.packName = normalized.name || result.packName;
            result.version = normalized.version || result.version;
          } else {
            pushError(errors, '$', 'normalize_failed', '包内容无法归一化为 FateWeavePack（请检查结构）');
          }
        } catch (err) {
          pushError(errors, '$', 'normalize_failed', `包内容归一化失败：${err?.message || '未知错误'}`);
        }
      }

      result.ok = errors.length === 0;
      return result;
    } finally {
      // 保证任何路径下 result 与数组引用一致
      result.errors = errors;
      result.warnings = warnings;
      result.ok = errors.length === 0;
      if (!result.ok) result.pack = null;
    }
  } catch (err) {
    pushError(errors, '$', 'internal_error', `校验过程出现异常：${err?.message || '未知错误'}`);
    result.errors = errors;
    result.warnings = warnings;
    result.ok = false;
    result.pack = null;
    return result;
  }
}

// ---------------------------------------------------------------------------
// lintCardDraft：非阻塞温柔写卡体检
// ---------------------------------------------------------------------------

function normalizeLintKind(kind) {
  const raw = String(kind ?? '');
  const k = raw.toLowerCase().replace(/[^a-z0-9]/g, '');
  const exact = {
    dailycard: 'dailyCard', card: 'dailyCard', dailycards: 'dailyCard', daily: 'dailyCard',
    slot: 'slot', slottemplate: 'slot', slots: 'slot', slotsentence: 'slot',
    slottable: 'slotTable', slotbank: 'slotTable', slottables: 'slotTable', table: 'slotTable',
    furnace: 'furnace', furnaces: 'furnace', furnacegroup: 'furnace',
    contrast: 'contrast', contrasts: 'contrast', contrastformula: 'contrast', contrastformulas: 'contrast',
    foreshadowing: 'foreshadowing', foreshadowings: 'foreshadowing', foreshadow: 'foreshadowing',
    delayedseed: 'foreshadowing', delayedseeds: 'foreshadowing', seed: 'foreshadowing',
    negative: 'negative', negatives: 'negative', negativeconstraint: 'negative', negativeconstraints: 'negative',
    subtraction: 'negative', subtractions: 'negative', constraint: 'negative', constraints: 'negative', subtract: 'negative',
    storycard: 'storyCard', storycards: 'storyCard', themecard: 'storyCard', themecards: 'storyCard',
    storytheme: 'storyTheme', storythemes: 'storyTheme', theme: 'storyTheme', themes: 'storyTheme', customtheme: 'storyTheme', customthemes: 'storyTheme',
    dailyvector: 'dailyVector', dailyvectors: 'dailyVector', vector: 'dailyVector', vectors: 'dailyVector', gravitydimension: 'dailyVector',
    storyvector: 'storyVector', storyvectors: 'storyVector',
    skeleton: 'skeleton', skeletons: 'skeleton', storyskeleton: 'skeleton',
    blueprint: 'blueprint', blueprints: 'blueprint', storyblueprint: 'blueprint',
    twist: 'twist', twists: 'twist', storytwist: 'twist',
    endingtone: 'endingTone', endingtones: 'endingTone', tone: 'endingTone', tones: 'endingTone',
    gravityref: 'gravityRef', gravityrefs: 'gravityRef', gravityreference: 'gravityRef', gravityreferences: 'gravityRef',
  };
  if (exact[k]) return exact[k];
  if (/negative|subtraction|constraint/.test(k)) return 'negative';
  if (/slottable|slotbank/.test(k)) return 'slotTable';
  if (/storycard|themecard/.test(k)) return 'storyCard';
  if (/storytheme|customtheme/.test(k)) return 'storyTheme';
  if (/foreshadow|delayedseed/.test(k)) return 'foreshadowing';
  if (/furnace/.test(k)) return 'furnace';
  if (/contrast/.test(k)) return 'contrast';
  if (/twist/.test(k)) return 'twist';
  if (/skeleton/.test(k)) return 'skeleton';
  if (/blueprint/.test(k)) return 'blueprint';
  if (/endingtone|tone/.test(k)) return 'endingTone';
  if (/gravity/.test(k)) return 'gravityRef';
  if (/slottable|slottemplate|slotbank|^slot/.test(k)) return 'slot';
  if (/storyvector/.test(k)) return 'storyVector';
  if (/vector/.test(k)) return 'dailyVector';
  return k || 'unknown';
}

const LINT_SKIP_KEYS = new Set([
  'id', 'packId', 'moduleId', 'themeId', 'skeletonId', 'dimensionId', 'dimId', 'index', 'phase', 'intensity',
  'level', 'lifecycle', 'type', 'kind', 'family', 'familyName', 'group', 'groupName', 'color', 'icon',
  'domains', 'domain', 'excludeModules', 'tags', 'subtags', 'motifs', 'contextReq', 'conflictTags',
  'vectorAffinity', 'onionLockMode', 'isTwistAnchor', 'beatIndex', 'fixedBeats', 'rhythm',
  'defaultEndingTone', 'recommendedTwistLifecycle', 'primary', 'weight', 'minDelay', 'maxDelay',
  'schema', 'version', 'enabled', 'allowSolo', 'soloOnly', 'safeRandom', 'updatedAt', 'isBuiltinLocal',
  'slotTables', 'slotBanks', 'tables', 'furnaces', 'furnace', 'actionGroups', 'imageGroups', 'action', 'image',
  'lines', 'words', 'values', 'items', 'entries', 'table', 'slotTable', 'position', 'order', 'count', 'size',
]);

const CLICHE_PHRASES = [
  '燃而不尬', '燃而不尴尬', '高水准', '名场面', '非常有张力', '让人心动', '令人心动', '很有张力', '充满张力',
  '张力拉满', '张力十足', '戏剧张力', '性张力', '极强张力', '氛围感拉满', '氛围感', '电影感', '电影质感',
  '高级感', '宿命感', '破碎感', '封神', '绝绝子', 'yyds', '燃爆', '超燃', '炸裂', '神作', '天花板',
  '高光时刻', '名台词', '金句', '神来之笔', '点睛之笔', '不落俗套', '引人入胜', '扣人心弦', '跌宕起伏',
  '画面感', '沉浸感', '化学反应', '小鹿乱撞', '心动不已', '怦然心动', '治愈', '泪目', '好哭',
  '甜度超标', '笑点密集', '反差萌', '好磕', '上头', '带感', '好甜', '超甜', '绝配', '绝美', '惊艳',
  '震撼', '回味无穷', '余韵悠长', '燃点', '爽点', '泪点', '太绝了', '绝了',
];
const CLICHE_NORMALIZED = CLICHE_PHRASES.map((p) => ({ phrase: p, norm: p.replace(/[\s\u3000\u200b-\u200d\ufeff]+/g, '').toLowerCase() }));

function normalizeForCliche(text) {
  return String(text ?? '').replace(/[\s\u3000\u200b-\u200d\ufeff]+/g, '').toLowerCase();
}

function collectCopyEntries(value, basePath = '', out = [], depth = 0, seen = new WeakSet()) {
  if (value == null || depth > 8) return out;
  if (typeof value === 'string') {
    out.push({ path: basePath, text: value });
    return out;
  }
  if (typeof value !== 'object') return out;
  if (seen.has(value)) return out;
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((item, i) => collectCopyEntries(item, basePath ? `${basePath}[${i}]` : `[${i}]`, out, depth + 1, seen));
    return out;
  }
  for (const [key, v] of Object.entries(value)) {
    if (LINT_SKIP_KEYS.has(key)) continue;
    collectCopyEntries(v, basePath ? `${basePath}.${key}` : key, out, depth + 1, seen);
  }
  return out;
}

function extractDraftSlotTables(draft, kind) {
  const out = new Map();
  const add = (name, value) => {
    const n = nonEmptyStr(name);
    if (!n) return;
    const lines = extractTableLines(value);
    if (!lines) return;
    const usable = lines.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim());
    if (usable.length > 0) out.set(n, usable);
  };
  if (!isObj(draft)) return out;
  for (const key of ['slotTables', 'slotBanks', 'tables']) {
    if (isObj(draft[key])) for (const [n, v] of Object.entries(draft[key])) add(n, v);
    if (Array.isArray(draft[key])) {
      draft[key].forEach((t) => {
        if (isObj(t)) add(t.name ?? t.id, t.lines ?? t.words ?? t.values ?? t.items ?? t.table ?? t.entries);
      });
    }
  }
  const directArrays = ['lines', 'words', 'values', 'items', 'entries', 'table', 'slotTable'];
  const hasDirect = kind === 'slotTable' || directArrays.some((k) => Array.isArray(draft[k]));
  if (hasDirect) {
    const name = nonEmptyStr(draft.name) || nonEmptyStr(draft.tableName) || nonEmptyStr(draft.id) || nonEmptyStr(draft.table);
    for (const key of directArrays) {
      if (Array.isArray(draft[key])) {
        add(name, draft[key]);
        break;
      }
    }
  }
  return out;
}

function collectLengthBodies(kind, draft) {
  const out = [];
  if (!isObj(draft)) return out;
  const push = (text, field) => {
    if (typeof text === 'string' && text.trim()) out.push({ field, text });
  };
  switch (kind) {
    case 'dailyCard':
      push(draft.text ?? draft.cue, 'text');
      break;
    case 'storyCard':
      push(draft.text, 'text');
      break;
    case 'slot':
    case 'slotTable':
    case 'furnace':
      // 槽位模板天然是完整句子（官方最长约 100 字）；槽位表/熔炉是词条集合，均不按「单卡正文」做 55 字限制
      break;
    case 'storyTheme': {
      if (isObj(draft.phases)) {
        for (const ph of PHASES) {
          if (Array.isArray(draft.phases[ph])) {
            draft.phases[ph].forEach((c, i) => {
              if (isObj(c)) push(c.text, `phases.${ph}[${i}].text`);
            });
          }
        }
      }
      if (Array.isArray(draft.cards)) draft.cards.forEach((c, i) => { if (isObj(c)) push(c.text, `cards[${i}].text`); });
      break;
    }
    case 'contrast':
      push(draft.cue, 'cue');
      break;
    case 'foreshadowing':
      push(draft.stage1, 'stage1');
      push(draft.stage2, 'stage2');
      if (isObj(draft.branches)) for (const b of ['warm', 'comedic', 'suspense', 'ferment', 'stalemate', 'erupt']) push(draft.branches[b], `branches.${b}`);
      break;
    case 'negative':
      push(draft.constraintText ?? draft.text, 'constraintText');
      push(draft.symptomPrompt, 'symptomPrompt');
      break;
    case 'twist':
      push(draft.seedCue, 'seedCue');
      push(draft.revealCue, 'revealCue');
      break;
    case 'endingTone':
      push(draft.cue, 'cue');
      break;
    case 'gravityRef':
      push(draft.text, 'text');
      break;
    case 'dailyVector':
      push(draft.guide, 'guide');
      break;
    case 'storyVector':
      push(draft.text, 'text');
      if (Array.isArray(draft.vectors)) draft.vectors.forEach((v, i) => { if (isObj(v)) push(v.text, `vectors[${i}].text`); });
      break;
    default:
      push(draft.text ?? draft.cue ?? draft.template ?? draft.sentence ?? draft.constraintText, 'text');
      break;
  }
  return out;
}

function collectSlotTablesFromLexicon(lex, idx) {
  const available = new Map();
  for (const [name, info] of idx.slotTables) available.set(name, info.lines);
  // 若传入的是原始 daily 形态（slotTables 非 slotBanks）也兜底一次
  for (const src of [lex?.daily?.slotTables, lex?.daily?.slotBanks, lex?.daily?.furnaceAndSlots?.slotBanks]) {
    if (!isObj(src)) continue;
    for (const [name, value] of Object.entries(src)) {
      if (available.has(name)) continue;
      const lines = extractTableLines(value);
      if (lines) available.set(name, lines);
    }
  }
  return available;
}

/**
 * 温柔写卡体检：永不 throw、永不阻断保存。
 *
 * @param {string} kind 板块/卡片类型（dailyCard/card/slot/slotTable/furnace/contrast/foreshadowing/negative/storyCard/storyTheme/…）
 * @param {object} draft 当前草稿
 * @param {object|Array} [mergedLexicon] 同 validatePack 第二参（{daily, storyArc} / 合并结果 / ctx）
 * @returns {Array<{level:'info'|'warn', message:string}>}
 */
export function lintCardDraft(kind, draft, mergedLexicon = {}) {
  try {
    let d = draft;
    if (typeof d === 'string') {
      try {
        d = JSON.parse(d);
      } catch {
        return [];
      }
    }
    if (!isObj(d)) return [];
    const nk = normalizeLintKind(kind);
    const lex = resolveLexicon(mergedLexicon, {});
    const idx = buildLexiconIndex(lex);
    const out = [];
    const seenMsg = new Set();
    const warn = (message) => {
      if (!message || seenMsg.has(message)) return;
      seenMsg.add(message);
      out.push({ level: 'warn', message });
    };

    // ---- 槽位可用表：合并库 + 草稿自建 ----
    const availableTables = collectSlotTablesFromLexicon(lex, idx);
    const ownTables = extractDraftSlotTables(d, nk);
    for (const [name, lines] of ownTables) availableTables.set(name, lines);

    // ---- 空话检测 ----
    const copyEntries = [];
    if (nk !== 'slotTable' && nk !== 'furnace') collectCopyEntries(d, '', copyEntries);
    else if (nk === 'slotTable') {
      // 槽位表只检查表名/说明类字段，避免把槽位词条当正文
      for (const k of ['name', 'tableName', 'description', 'title']) if (typeof d[k] === 'string') copyEntries.push({ path: k, text: d[k] });
    } else {
      for (const k of ['name', 'description', 'title']) if (typeof d[k] === 'string') copyEntries.push({ path: k, text: d[k] });
    }
    for (const entry of copyEntries) {
      const norm = normalizeForCliche(entry.text);
      if (!norm) continue;
      for (const { phrase, norm: pn } of CLICHE_NORMALIZED) {
        if (pn && norm.includes(pn)) {
          warn(`抽象影评空话「${phrase}」：建议改写成具体动作、停顿、表情或局势变化，用画面与反应代替空泛评价。`);
        }
      }
    }

    // ---- 长度体检（单卡正文 > 55 字，提醒精简至 15–45 字）----
    for (const body of collectLengthBodies(nk, d)) {
      const n = Array.from(body.text.trim()).length;
      if (n > 55) {
        warn(`正文约 ${n} 字，超过 55 字软上限：建议精简至 15–45 字，避免稀释主 LLM 注意力（可拆成多张卡或把细节交给提示词上下文）。`);
      }
    }

    // ---- 减法层专属：字数限制词 / 代写玩家禁令 ----
    const rawKindLower = String(kind ?? '').toLowerCase();
    const isSubKind = nk === 'negative' || /negative|subtraction|constraint/.test(rawKindLower);
    const draftHasConstraintKeys = ['constraintText', 'symptomPrompt', 'excludeModules'].some((k) => hasOwn(d, k));
    const copyTexts = copyEntries.map((e) => e.text);
    const banHint = copyTexts.some((t) => /禁止玩家|不许玩家|严禁玩家|玩家必须|强制玩家|代写玩家|玩家视角|禁止.*玩家/.test(t));
    const subtractionLike = isSubKind || draftHasConstraintKeys || banHint
      || copyTexts.some((t) => /(?:禁止|不许|不得|严禁|避免)[^。；;]{0,12}(?:玩家|角色|NPC)/.test(t));
    if (subtractionLike) {
      const wordLimitRe = /(?:字数|简短|不超过|少于|\d+\s*字以内|限\s*\d+\s*字)/;
      const playerBanRe = /(?:禁止玩家|不许玩家|严禁玩家|不允许玩家|不得玩家|不能让玩家|不要让玩家|玩家必须|玩家不得|玩家不能|玩家只能|玩家需|玩家要|强制玩家|迫使玩家|要求玩家|命令玩家|代写玩家|代替玩家|替玩家|玩家视角)/;
      for (const text of copyTexts) {
        const wm = text.match(wordLimitRe);
        if (wm) {
          warn(`减法层命中字数限制措辞「${wm[0]}」：减法约束不应限定字数/篇幅，且会与全局「允许玩家抢话（代写玩家）」开关冲突；建议改成具体、可判定的剧情或行为限制。`);
        }
        const bm = text.match(playerBanRe);
        if (bm) {
          warn(`减法层命中代写/限制玩家的禁令「${bm[0]}」：与全局「允许玩家抢话（代写玩家）」开关冲突（开启抢话时引擎会跳过含「玩家视角 / 代写玩家 / 禁止玩家」的减法条，或与玩家自由发挥产生矛盾）；建议改为限制角色、局势或后果，而不是命令玩家怎么做。`);
        }
      }
    }

    // ---- 槽位引用实时检查 ----
    const refEntries = [];
    for (const entry of copyEntries) refEntries.push(entry);
    if (nk === 'slotTable') {
      // 槽位表词条本身若含 {{slot:…}} 也提示
      for (const lines of ownTables.values()) lines.forEach((line) => refEntries.push({ path: 'slotTable', text: line }));
    }
    if (nk === 'furnace') {
      for (const fieldName of ['action', 'image']) {
        if (Array.isArray(d[fieldName])) d[fieldName].forEach((w, i) => { if (typeof w === 'string') refEntries.push({ path: `${fieldName}[${i}]`, text: w }); });
      }
    }
    for (const entry of refEntries) {
      const text = entry.text;
      if (typeof text !== 'string' || !text.includes('slot')) continue;
      const localSeen = new Set();
      SLOT_REF_RE.lastIndex = 0;
      let match;
      while ((match = SLOT_REF_RE.exec(text))) {
        const rawName = match[1];
        const name = rawName.trim();
        if (localSeen.has(name || '\u0000')) continue;
        localSeen.add(name || '\u0000');
        if (!name) {
          warn('槽位引用为空（{{slot:}}）：无法定位槽位表，运行时不会替换；请填写表名（如 {{slot:日常微触发}}）。');
          continue;
        }
        if (name !== rawName) {
          warn(`槽位占位符「{{slot:${rawName}}}」表名两侧有空白：引擎只精确匹配 {{slot:${name}}}，请去掉多余空格。`);
        }
        const lines = availableTables.get(name);
        if (!hasUsableLines(lines)) {
          warn(`槽位引用「{{slot:${name}}}」缺失：槽位表「${name}」在官方 20 表、本包自建表与已启用扩展包中不存在或为空；运行时会把占位符替换成表名，请先补充该表或改用已有表名。`);
        }
      }
    }

    // ---- 熔炉实时检测 ----
    if (nk === 'furnace' || (Array.isArray(d.action) && Array.isArray(d.image))) {
      const res = inspectFurnace(d, 'furnace');
      for (const e of res.errors) {
        if (e.code === 'furnace_word_collision' || e.code === 'furnace_side_empty' || e.code === 'furnace_group_empty' || e.code === 'furnace_side_type' || e.code === 'furnace_word_invalid' || e.code === 'furnace_group_item_invalid') {
          warn(`熔炉体检：${e.message}`);
        }
      }
    }

    return out;
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// buildPackExport：生成可下载的规范包 JSON
// ---------------------------------------------------------------------------

/**
 * 生成可导出/分享的规范 FateWeavePack v1 JSON。
 * 校验不通过时仍返回原始对象的格式化 JSON（便于用户修正后重试），ok=false。
 *
 * @param {object|string} packJson
 * @param {object|Array} [mergedLexicon]
 * @param {object} [options]
 * @returns {{ok:boolean, json:string, filename:string, packId:string, packName:string, version:string, bytes:number, kb:number, errors:Array, warnings:Array, pack:object|null}}
 */
export function buildPackExport(packJson, mergedLexicon = {}, options = {}) {
  const errors = [];
  const warnings = [];
  const fail = (message) => ({
    ok: false, json: '', filename: '', packId: '', packName: '', version: '', bytes: 0, kb: 0,
    errors: [{ level: 'error', path: '$', code: 'export_failed', message }], warnings, pack: null,
  });
  try {
    let raw = packJson;
    if (isObj(raw) && isObj(raw.pack) && raw.schema === undefined && raw.packId === undefined) raw = raw.pack;
    let parsedOk = true;
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (!trimmed) return fail('无法导出：包内容为空');
      try {
        raw = JSON.parse(trimmed);
      } catch (err) {
        parsedOk = false;
        return fail(`无法导出：JSON 解析失败（${err?.message || '格式错误'}）`);
      }
    }
    if (!isObj(raw)) return fail('无法导出：包内容必须是 JSON 对象');

    const validation = validatePack(raw, mergedLexicon, options);
    const packId = nonEmptyStr(validation.packId) || nonEmptyStr(raw.packId) || 'fate_pack';
    const safeId = String(packId).replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 64) || 'fate_pack';
    let exportTarget = validation.pack;
    if (!exportTarget) {
      // 校验未通过：导出原始对象的规范化副本（稍作字段排序），便于用户修改后重新导入
      try {
        exportTarget = cloneJson(raw);
      } catch {
        exportTarget = raw;
      }
    }
    let json = '';
    try {
      json = JSON.stringify(exportTarget, null, 2);
    } catch (err) {
      return fail(`无法导出：序列化失败（${err?.message || '未知错误'}）`);
    }
    const bytes = utf8ByteLength(json);
    return {
      ok: Boolean(validation.ok) && parsedOk,
      json,
      filename: `${safeId}.fateweavepack.json`,
      packId: validation.packId || packId,
      packName: validation.packName || (typeof raw.name === 'string' ? raw.name.trim() : ''),
      version: validation.version || '',
      bytes,
      kb: Math.round((bytes / 1024) * 10) / 10,
      errors: validation.errors,
      warnings: validation.warnings,
      pack: validation.pack,
    };
  } catch (err) {
    return fail(`导出过程出现异常：${err?.message || '未知错误'}`);
  }
}
