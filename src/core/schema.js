/**
 * 单一配置真相源（v3）。
 * - GLOBAL_SETTINGS_SCHEMA  → extensionSettings.fate_director
 * - CHAT_STATE_SCHEMA      → chatMetadata.fate_director
 * 每个叶子声明 { default, normalize?, sensitive? }；迁移按 version 驱动且严格幂等。
 */
import {
  DAILY_TRACKS,
  DEFAULT_DAILY_MODULE_RATES,
  DEFAULT_LOCKED_MODULE_IDS,
  DEFAULT_SAFE_RANDOM_POOL,
  L2_POSITIONS,
  MODULE_ORDER,
  THEMES,
  createDefaultBlocks,
  isAnyStoryThemeId,
  isAnyStoryVectorId,
  isAnyToneId,
  isAnyTwistId,
  isCustomDailyModuleId,
  normalizeAudienceMode,
} from '../constants.js';
import { MAX_PHASE_CURSOR, PHASE_CURSOR_IDS, normalizeMotifCooldowns } from '../scheduling.js';
import { migrateLegacyArc } from './arcMigration.js';
import {
  createDefaultWorkshop,
  migrateLegacyWorkshop,
  normalizeWorkshop,
} from './workshopModel.js';

export const SCHEMA_VERSION = 3;

// ---------- 基础归一化器 ----------
const asBool = (value, fallback) => (typeof value === 'boolean' ? value : fallback);
const asString = (value, fallback) => (typeof value === 'string' ? value : fallback);
const asNumber = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const asInt = (min, max) => (value, fallback) => {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
};
const asClampNum = (min, max) => (value, fallback) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
};
const asEnum = (values) => (value, fallback) => (values.includes(value) ? value : fallback);
const asArray = (value, fallback) => (Array.isArray(value) ? value : fallback);
const asPlainObject = (value, fallback) => (value && typeof value === 'object' && !Array.isArray(value) ? value : fallback);
const asObjectOrNull = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : null);

/**
 * 分支演化伏笔的单槽状态：只存 id / 倒计时 / 埋设轮次（约 60B），绝不存正文。
 * 旧存档的 activeSeeds 会在 migrateChatState 中一次性迁移到本字段。
 */
export function normalizeForeshadowing(value) {
  const obj = asObjectOrNull(value);
  if (!obj) return null;
  const id = typeof obj.id === 'string' ? obj.id.slice(0, 32) : '';
  if (!id) return null;
  const turnsLeft = Math.floor(Number(obj.turnsLeft));
  const plantedTurn = Math.floor(Number(obj.plantedTurn));
  return {
    id,
    turnsLeft: Number.isFinite(turnsLeft) ? Math.max(0, Math.min(30, turnsLeft)) : 0,
    plantedTurn: Number.isFinite(plantedTurn) ? Math.max(0, plantedTurn) : 0,
  };
}

function normalizeDailySubModules(value, fallback) {
  const src = asObjectOrNull(value) || {};
  const out = { ...fallback };
  for (const key of Object.keys(fallback)) {
    if (typeof src[key] === 'boolean') out[key] = src[key];
  }
  return out;
}

/**
 * 6 轨独立概率：每个值钳位 0..1，缺键回落到默认值。
 * 旧存档的 contrastRate / negativeConstraintRate 在 migrateGlobalSettings 里一次性迁入。
 */
export function normalizeDailyModuleRates(value, fallback = DEFAULT_DAILY_MODULE_RATES) {
  const src = asObjectOrNull(value) || {};
  const out = {};
  for (const track of DAILY_TRACKS) {
    // 叙事镜头的概率来自独立字段 dailyVectorChance，绝不重复存进 dailyModuleRates。
    if (track.key === 'vectors') continue;
    const raw = Number(src[track.key]);
    const base = Number(fallback?.[track.key]);
    out[track.key] = Number.isFinite(raw)
      ? Math.max(0, Math.min(1, raw))
      : (Number.isFinite(base) ? Math.max(0, Math.min(1, base)) : track.rate);
  }
  return out;
}

/** 第 7 板块「叙事镜头」最近 4 轮去重记录（只存维度 id，不存正文）。 */
function normalizeRecentDailyVectorIds(value, max = 4) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    const id = typeof item === 'string' ? item.trim().slice(0, 16) : '';
    if (!id || out.includes(id)) continue;
    out.push(id);
    if (out.length >= max) break;
  }
  return out;
}

/** 题材安全锁锁单：只保留合法模块 id，去重后按 MODULE_ORDER 顺序稳定排序。 */
export function normalizeLockedModuleIds(value, fallback = DEFAULT_LOCKED_MODULE_IDS) {
  const src = Array.isArray(value) ? value : fallback;
  const wanted = new Set(src.filter((id) => MODULE_IDS.includes(id) || isCustomDailyModuleId(id)));
  const out = MODULE_ORDER.filter((m) => wanted.has(m.id)).map((m) => m.id);
  // 自定义大类锁单按原顺序附在官方之后，防止未来卸载后脏 ID 残留。
  for (const id of src) {
    if (isCustomDailyModuleId(id) && !out.includes(id)) out.push(id);
  }
  return out;
}

function deepClone(value) {
  if (Array.isArray(value)) return value.map(deepClone);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = deepClone(v);
    return out;
  }
  return value;
}

const THEME_IDS = THEMES.map((t) => t.id);
const L2_POSITION_IDS = L2_POSITIONS.map((p) => p.id);
const MODULE_IDS = MODULE_ORDER.map((m) => m.id);
const DICE_DIFFICULTY_IDS = ['easy', 'standard', 'hard', 'brutal'];

/** 界面形态：楼层胶囊 / 悬浮窗 / 仅小魔棒。 */
export const UI_DISPLAY_MODES = ['floor', 'floating', 'wand_only'];

/**
 * 悬浮球持久化位置：边缘只允许左右，纵向比例钳位在 0.08~0.88，
 * 保证任何视口比例下球体都完整落在可视安全区。
 */
export function normalizeFloatingPos(value, fallback = { edge: 'right', yRatio: 0.35, xRatio: 0.72 }) {
  const src = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return {
    edge: src.edge === 'left' || src.edge === 'right' ? src.edge : fallback.edge,
    yRatio: Math.max(0.08, Math.min(0.88, Number.isFinite(Number(src.yRatio)) ? Number(src.yRatio) : fallback.yRatio)),
    xRatio: Math.max(0, Math.min(1, Number.isFinite(Number(src.xRatio)) ? Number(src.xRatio) : fallback.xRatio)),
  };
}

/** 防自锁不变量：仅小魔棒形态必须强制保留小魔棒入口。 */
export function enforceUiDisplayInvariants(settings) {
  if (settings && settings.uiDisplayMode === 'wand_only') settings.showWandEntry = true;
  return settings;
}

// ---------- Schema 遍历 ----------
function isLeaf(node) {
  return Boolean(node) && typeof node === 'object' && ('default' in node || 'normalize' in node || 'sensitive' in node);
}

function defaultValue(node) {
  return typeof node.default === 'function' ? node.default() : deepClone(node.default);
}

function normalizeNode(value, node) {
  if (isLeaf(node)) {
    const fallback = defaultValue(node);
    const normalized = node.normalize ? node.normalize(value, fallback) : (value === undefined || value === null ? fallback : value);
    return normalized === undefined ? fallback : normalized;
  }
  const src = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const out = {};
  for (const [key, child] of Object.entries(node)) out[key] = normalizeNode(src[key], child);
  return out;
}

function forEachLeaf(node, cb, path = []) {
  for (const [key, child] of Object.entries(node)) {
    if (isLeaf(child)) cb(child, [...path, key]);
    else forEachLeaf(child, cb, [...path, key]);
  }
}

// ---------- 共享子 Schema ----------
function normalizeBlocks(value, fallback) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fallback;
  const out = { ...fallback };
  for (const id of MODULE_IDS) {
    if (['off', 'x1', 'x2', 'x3', 'blocked'].includes(value[id])) out[id] = value[id];
  }
  for (const [id, state] of Object.entries(value)) {
    if (isCustomDailyModuleId(id) && ['off', 'x1', 'x2', 'x3', 'blocked'].includes(state)) out[id] = state;
  }
  return out;
}

const MODULE_WEIGHT_STATES = ['off', 'x1', 'x2', 'x3', 'blocked'];

/** 旧 `moduleWeights` 兼容归一化：清理已删除模块，补齐新模块默认值且不覆盖用户旧权重。 */
export function normalizeModuleWeights(value, fallback = createDefaultBlocks()) {
  const out = { ...fallback };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [id, raw] of Object.entries(value)) {
    let state = raw;
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      const n = Math.max(0, Math.min(3, Math.trunc(raw)));
      state = n === 0 ? 'off' : `x${n}`;
    }
    if (!MODULE_WEIGHT_STATES.includes(state)) continue;
    if (MODULE_IDS.includes(id) || isCustomDailyModuleId(id)) out[id] = state;
  }
  return out;
}

const blocksLeaf = () => ({ default: createDefaultBlocks, normalize: normalizeBlocks });

// v5.1 调度状态：全部有界、可序列化，脏数据静默降级，永不抛异常。
export function createDefaultPhaseCursors() {
  return Object.fromEntries(PHASE_CURSOR_IDS.map((id) => [id, 0]));
}

function normalizePhaseCursors(value, fallback) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fallback;
  const out = { ...fallback };
  for (const id of PHASE_CURSOR_IDS) {
    const n = Math.floor(Number(value[id]));
    out[id] = Number.isFinite(n) ? Math.max(0, Math.min(MAX_PHASE_CURSOR, n)) : fallback[id];
  }
  return out;
}

const MOOD_TAGS = ['轻松', '搞怪', '温情', '走心', '暧昧', '擦边', '色色', '悬疑', '严肃'];

function normalizeShuffleBags(value, fallback) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fallback;
  const out = {};
  for (const [moduleId, bag] of Object.entries(value)) {
    if ((!MODULE_IDS.includes(moduleId) && !isCustomDailyModuleId(moduleId)) || !Array.isArray(bag)) continue;
    out[moduleId] = bag.filter((id) => typeof id === 'string');
  }
  return out;
}

// ---------- 聊天元数据兜底裁剪 ----------
/**
 * `lastTurnReport` / `lastTurnLock` / `stagedCue` / `arc.debug` 是运行时快照，不是长期存档。
 * 异常超长（默认 >4KB）时裁掉冗余明细但保留核心结构，避免整份 chat_metadata 无限膨胀。
 * 正常体量的档原样返回（保持对象引用），绝大多数情况零拷贝。
 */
export const MAX_METADATA_FIELD_BYTES = 4096;
const META_STRING_MAX = 400;
const META_ARRAY_MAX = 8;
const META_KEYS_MAX = 32;
const META_DEPTH_MAX = 4;
const META_MARKER = '…[已裁剪]';
const textEncoder = typeof TextEncoder === 'function' ? new TextEncoder() : null;

// 元数据裁剪优先级：核心展示字段永远先保留；纯辅助 / 大体积字段最先被压缩。
const CORE_PRIORITY_META_KEYS = new Set([
  'status', 'timestamp', 'turnIndex', 'summaryTitle', 'charCount',
  'diceRoll', 'diceTier', 'diceTierShort', 'diceTierColor', 'diceVisibility', 'diceDirective', 'diceAnomaly',
  'eventDiceRoll', 'eventDiceTier', 'eventDiceTierShort', 'eventDiceTierColor', 'eventDiceVisibility', 'eventDiceDirective', 'eventDiceAnomaly',
  'roll', 'tierLabel', 'tierShort', 'mode', 'arcDailyMode', 'cardId', 'title', 'moduleName',
  'singlePhase', 'singleLens', 'arcStep', 'arcCursor',
  'arcSubState', 'arcStage', 'arcCut', 'eventDieTarget',
  'decisionXray', 'composedPrompt', 'segmentsMeta', 'valveMode', 'storyHandSummary', 'dailySummary',
  'injectSlot', 'estTokens', 'charCount',
]);
const LOW_PRIORITY_META_KEYS = new Set([
  'appendedTail', 'rawCue', 'tailPreview', 'debug', 'candidates', 'topCandidates',
  'lastRawPreview', 'lastError', 'eventVectors', 'vectors', 'actHistory',
  'alreadyHappened', 'diagnosis', 'selectionReason',
]);

function metadataPriority(key) {
  if (CORE_PRIORITY_META_KEYS.has(key)) return 0;
  if (LOW_PRIORITY_META_KEYS.has(key)) return 2;
  return 1;
}

/** 稳定排序：核心字段 → 普通字段 → 低优先级大字段（各自保持原有相对顺序）。 */
function prioritizedEntries(value) {
  return Object.entries(value)
    .map((entry, idx) => ({ entry, idx, rank: metadataPriority(entry[0]) }))
    .sort((a, b) => a.rank - b.rank || a.idx - b.idx)
    .map((x) => x.entry);
}

/** 低优先级字段的温和压缩：保留可读摘要而不是直接消失。 */
function compactLowPriority(value) {
  if (typeof value === 'string') return value.length > 120 ? `${value.slice(0, 120)}${META_MARKER}` : value;
  if (Array.isArray(value)) return value.slice(0, 2).map((item) => shrinkMetadataValue(item, 1));
  if (value && typeof value === 'object') return shrinkMetadataValue(value, 1);
  return value;
}

function metadataByteLength(value) {
  try {
    const json = JSON.stringify(value);
    if (json === undefined) return 0;
    // 无 TextEncoder 时用 3 字节/UTF-16 单元作保守上界。
    return textEncoder ? textEncoder.encode(json).length : json.length * 3;
  } catch {
    return Infinity;
  }
}

function shrinkMetadataValue(value, depth = 0) {
  if (typeof value === 'string') {
    return value.length > META_STRING_MAX ? `${value.slice(0, META_STRING_MAX)}${META_MARKER}` : value;
  }
  if (value === null || typeof value !== 'object') return value;
  if (depth >= META_DEPTH_MAX) return META_MARKER;
  if (Array.isArray(value)) {
    const head = value.slice(0, META_ARRAY_MAX).map((item) => shrinkMetadataValue(item, depth + 1));
    if (value.length > META_ARRAY_MAX) head.push(`${META_MARKER}+${value.length - META_ARRAY_MAX}`);
    return head;
  }
  const entries = prioritizedEntries(value);
  const out = {};
  for (const [key, item] of entries.slice(0, META_KEYS_MAX)) out[key] = shrinkMetadataValue(item, depth + 1);
  if (entries.length > META_KEYS_MAX) out.__trimmedKeys = entries.length - META_KEYS_MAX;
  return out;
}

function fallbackToCoreMetadata(value, maxBytes) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const out = {};
  let remaining = Math.max(0, maxBytes - 24); // 预留裁剪标记的空间
  let trimmed = 0;
  // 核心字段优先入座：即使预算只够一部分，骰面 / 卡片摘要也绝不先被丢弃。
  for (const [key, item] of prioritizedEntries(value)) {
    const size = metadataByteLength(item) + key.length + 4;
    if (size > remaining) {
      trimmed += 1;
      continue;
    }
    out[key] = item;
    remaining -= size;
  }
  if (trimmed > 0) out.__trimmedKeys = trimmed;
  return out;
}

export function capMetadataObject(value, maxBytes = MAX_METADATA_FIELD_BYTES) {
  const obj = asObjectOrNull(value);
  if (!obj) return null;
  if (metadataByteLength(obj) <= maxBytes) return obj;
  // 第一步：只压缩低优先级大字段（appendedTail / rawCue / debug / candidates 明细…），
  // 核心骰面与卡片摘要保持原样，避免「先截长字符串」误伤。
  const compacted = {};
  for (const [key, item] of Object.entries(obj)) {
    compacted[key] = LOW_PRIORITY_META_KEYS.has(key) ? compactLowPriority(item) : item;
  }
  if (metadataByteLength(compacted) <= maxBytes) return compacted;
  // 第二步：常规逐级裁剪（内部按优先级排序键）。
  const shrunk = shrinkMetadataValue(compacted);
  if (metadataByteLength(shrunk) <= maxBytes) return shrunk;
  // 第三步：按预算保留核心字段。
  return fallbackToCoreMetadata(shrunk, maxBytes);
}

// ---------- activeArc 规范化（v2.0 织布结构） ----------
const normalizedArcObjects = new WeakSet();

export const ARC_SUB_STATES = Object.freeze([
  'plant', 'play_rest', 'play_weave', 'pivot',
  'finale_plant', 'finale_afterglow_card', 'finale_afterglow',
]);
export const ARC_CARD_SUB_STATES = Object.freeze([
  'plant', 'play_weave', 'pivot', 'finale_plant', 'finale_afterglow_card',
]);
export const ARC_ENDINGS = Object.freeze(['return_normal', 'open_hook', 'with_cost', 'aftershock']);
export const ARC_PACES = Object.freeze(['natural', 'compact']);
export const ARC_REMIND_INTERVAL_DEFAULT = 3;
/** 手动暗线与伏笔备忘：最多 3 条，Wave B 取消 30 字硬上限（仅软提示，报告摘要仍受 4096B 约束）。 */
export const MAX_FORESHADOW_NOTES = 3;
export const MAX_FORESHADOW_NOTE_CHARS = Infinity;
export const FORESHADOW_NOTE_SOFT_HINT_CHARS = 80;
const FORESHADOW_NOTE_SAFETY_CAP = 20000;
export const FLOOR_CAPSULE_POSITIONS = Object.freeze(['name_row', 'below_text']);
export const FLOATING_BAR_MODES = Object.freeze(['floating', 'docked_input']);

export function normalizeForeshadowNotes(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const usedIds = new Set();
  for (let i = 0; i < value.length && out.length < MAX_FORESHADOW_NOTES; i += 1) {
    const raw = asObjectOrNull(value[i]);
    if (!raw) continue;
    const text = normalizeString(raw.text, FORESHADOW_NOTE_SAFETY_CAP).replace(/\r\n?/g, '\n').trim();
    if (!text) continue;
    let id = normalizeString(raw.id, 32).trim() || `fs_${i + 1}`;
    if (usedIds.has(id)) {
      let suffix = 2;
      while (usedIds.has(`${id}_${suffix}`) && suffix < 100) suffix += 1;
      id = `${id}_${suffix}`.slice(0, 32);
    }
    usedIds.add(id);
    out.push({ id, text, resolved: raw.resolved === true });
  }
  return out;
}

/** 追加一条手动暗线备忘：不设字数硬上限，空文本忽略。 */
export function appendForeshadowNote(value, text, options = {}) {
  const notes = normalizeForeshadowNotes(value);
  if (notes.length >= MAX_FORESHADOW_NOTES) return notes;
  const noteText = normalizeString(text, FORESHADOW_NOTE_SAFETY_CAP).replace(/\r\n?/g, '\n').trim();
  if (!noteText) return notes;
  const used = new Set(notes.map((note) => note.id));
  let id = normalizeString(options.id, 32).trim() || `fs_${notes.length + 1}`;
  let suffix = 2;
  while (used.has(id) && suffix < 100) {
    id = `${String(options.id || `fs_${notes.length + 1}`).slice(0, 28)}_${suffix}`;
    suffix += 1;
  }
  return normalizeForeshadowNotes([...notes, { id, text: noteText, resolved: options.resolved === true }]);
}

/** Wave B：原位更新一条暗线备忘正文（空文本忽略，不改变回收状态与顺序）。 */
export function updateForeshadowNote(value, id, nextText) {
  const cleaned = normalizeString(nextText, FORESHADOW_NOTE_SAFETY_CAP).replace(/\r\n?/g, '\n').trim();
  if (!cleaned) return normalizeForeshadowNotes(value);
  return normalizeForeshadowNotes(value).map((note) => (
    note.id === id ? { ...note, text: cleaned } : note
  ));
}

/** 勾选 / 取消一条暗线备忘的「已回收」状态。 */
export function setForeshadowNoteResolved(value, id, resolved) {
  return normalizeForeshadowNotes(value).map((note) => (
    note.id === id ? { ...note, resolved: resolved === true } : note
  ));
}

export function removeForeshadowNote(value, id) {
  return normalizeForeshadowNotes(value).filter((note) => note.id !== id);
}

/** 悬浮条位置：归一化视口比例（0–1）；缺失或损坏回退 null（交给默认停靠位）。 */
export function normalizeFloatingBarPos(value) {
  const obj = asObjectOrNull(value);
  if (!obj) return null;
  const xRatio = Number(obj.xRatio);
  const yRatio = Number(obj.yRatio);
  if (!Number.isFinite(xRatio) || !Number.isFinite(yRatio)) return null;
  return {
    xRatio: Math.max(0, Math.min(1, xRatio)),
    yRatio: Math.max(0, Math.min(1, yRatio)),
  };
}

/**
 * 推进提醒间隔：合法值仅为 0（关闭）或 1–20（整数，超过 20 夹到 20，负数/非数字回退）。
 * 缺失字段（老存档 / 新建对象）回退到 fallback（全局默认 3，开局默认继承设置）。
 */
export function normalizeArcRemindInterval(value, fallback = ARC_REMIND_INTERVAL_DEFAULT) {
  if (value === '' || value === null || value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  const int = Math.trunc(n);
  return int > 20 ? 20 : int;
}
export const ARC_ONION_MODES = Object.freeze(['full', 'half', 'off']);
export const ARC_MANUAL_OVERRIDES = Object.freeze(['force_rest', 'force_weave']);
export const STORY_DOMAIN_IDS = Object.freeze(['life', 'romance', 'social', 'world']);
export const STORY_VECTOR_IDS = Object.freeze(Array.from({ length: 14 }, (_, i) => `V${String(i + 1).padStart(2, '0')}`));
export const STORY_DOMAIN_TAG_RE = /^[a-z][a-z0-9_-]{0,31}$/;

const ARC_VECTOR_CYCLE_MAX = 14;
const ARC_RECENT_VECTOR_MAX = 3;
const ARC_USED_WORD_MAX = 24;
const STORY_VECTOR_ID_RE = /^V(0[1-9]|1[0-4])$/;
const STORY_MODULE_ID_RE = /^M(0[1-9]|[12]\d|3[0-7])$/;
const STORY_CARD_ID_RE = /^M(0[1-9]|[12]\d|3[0-7])_P[1-4]_\d{3}$/;
const STORY_TWIST_ID_RE = /^tw_([0-9]|1[0-6])$/;
const STORY_LIFECYCLES = ['mid_ambush', 'two_stage', 'finale_encore'];
const STORY_INTENSITIES = ['light', 'tension', 'intense'];

const normalizeString = (value, max = 120) => (typeof value === 'string' ? value.slice(0, max) : '');
const normalizeInt = (value, min, max, fallback = 0) => {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};
const normalizeNextRemindTurn = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(99999, Math.trunc(n)));
};

function normalizeSelectedThemes(value) {
  const out = [];
  if (!Array.isArray(value)) return out;
  for (const item of value) {
    const raw = item && typeof item === 'object' ? item : { id: item, primary: false };
    const id = typeof raw.id === 'string' ? raw.id.slice(0, 40) : '';
    if (!isAnyStoryThemeId(id) || out.some((t) => t.id === id)) continue;
    out.push({ id, primary: raw.primary === true });
  }
  if (out.length === 0) return out;
  let primaryCount = 0;
  for (const theme of out) {
    if (theme.primary) {
      primaryCount += 1;
      if (primaryCount > 2) theme.primary = false;
    }
  }
  if (primaryCount === 0) out[0].primary = true;
  return out;
}

function normalizeStoryVectorIds(value, max) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string' || !isAnyStoryVectorId(item) || out.includes(item)) continue;
    out.push(item);
    if (out.length >= max) break;
  }
  return out;
}

function normalizeStoryWordIds(value, max = ARC_USED_WORD_MAX) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string' || !item) continue;
    const id = item.slice(0, 48);
    if (out.includes(id)) continue;
    out.push(id);
    if (out.length >= max) break;
  }
  return out;
}

function normalizeBeats(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (let idx = 0; idx < value.length && out.length < 8; idx += 1) {
    const raw = asObjectOrNull(value[idx]);
    if (!raw) continue;
    const phase = ['P1', 'P2', 'P3', 'P4'].includes(raw.phase) ? raw.phase : 'P1';
    const affinity = Array.isArray(raw.vectorAffinity)
      ? [...new Set(raw.vectorAffinity.filter((id) => isAnyStoryVectorId(String(id))))].slice(0, 6)
      : [];
    out.push({
      beatIndex: out.length,
      title: normalizeString(raw.title, 40) || '节拍',
      phase,
      structuralTask: normalizeString(raw.structuralTask, 160),
      vectorAffinity: affinity,
      onionLockMode: ARC_ONION_MODES.includes(raw.onionLockMode) ? raw.onionLockMode : 'full',
      isTwistAnchor: raw.isTwistAnchor === true,
      beatFocusNote: normalizeString(raw.beatFocusNote, 120),
    });
  }
  return out;
}

function normalizeArcTwistV2(value, beatsLength) {
  const obj = asObjectOrNull(value);
  if (!obj) return null;
  const id = normalizeString(obj.id, 40);
  const lifecycle = STORY_LIFECYCLES.includes(obj.lifecycle) ? obj.lifecycle : 'mid_ambush';
  if (!id && !lifecycle) return null;
  const last = Math.max(0, beatsLength - 1);
  let target = normalizeInt(obj.targetStageIndex, 0, last, Math.max(0, last - 1));
  if (lifecycle === 'finale_encore') target = last;
  if (lifecycle === 'two_stage') {
    if (last < 1) return null;
    target = Math.max(1, Math.min(last, target));
  }
  const seedStageIndex = lifecycle === 'two_stage' ? Math.max(0, target - 1) : 0;
  return {
    id: id.slice(0, 40),
    title: normalizeString(obj.title, 40),
    lifecycle,
    targetStageIndex: target,
    seedStageIndex,
    seedCue: normalizeString(obj.seedCue, 220),
    revealCue: normalizeString(obj.revealCue, 220),
    seeded: obj.seeded === true,
    triggered: obj.triggered === true,
  };
}

function normalizeTwistDegradation(value) {
  const obj = asObjectOrNull(value);
  if (!obj) return null;
  const code = normalizeString(obj.code, 64);
  if (!code) return null;
  const lifecycle = STORY_LIFECYCLES.includes(obj.lifecycle) ? obj.lifecycle : null;
  return {
    code,
    status: normalizeString(obj.status, 24) || 'degraded',
    reason: normalizeString(obj.reason, 120) || code,
    message: normalizeString(obj.message, 240),
    allowSoloOnly: obj.allowSoloOnly === true,
    lifecycle,
  };
}

function normalizeCard(value, kind = 'module') {
  const obj = asObjectOrNull(value);
  if (!obj) return null;
  const id = normalizeString(obj.id, 64);
  if (!id) return null;
  if (kind === 'module') {
    const moduleId = normalizeString(obj.moduleId, 40)
      || (id.match(/^(M\d{2}|XM_[A-Za-z0-9_]+?)_P[1-4]_\d{3}$/) || [])[1]
      || '';
    const manual = obj.manual === true || moduleId === 'custom_manual' || /^manual_move_/.test(id);
    // 手写招式不截断（不设 220 字上限），确保自定义文案完整往返。
    const text = normalizeString(obj.text, manual ? 4000 : 220);
    const out = { id, moduleId, text };
    if (manual) {
      out.manual = true;
      out.moduleName = normalizeString(obj.moduleName, 60) || '自定义招式';
      out.phase = normalizeString(obj.phase, 8) || 'P2';
    } else {
      if (typeof obj.moduleName === 'string' && obj.moduleName) out.moduleName = normalizeString(obj.moduleName, 60);
      if (typeof obj.phase === 'string' && obj.phase) out.phase = normalizeString(obj.phase, 8);
    }
    return out;
  }
  const dimId = normalizeString(obj.dimId, 4) || (id.match(/^(V\d{2})/) || [])[1] || '';
  const vector = { id, dimId, text: normalizeString(obj.text, 400) };
  if (typeof obj.dimName === 'string' && obj.dimName) vector.dimName = normalizeString(obj.dimName, 40);
  return vector;
}

function normalizeTwistAction(value) {
  const obj = asObjectOrNull(value);
  if (!obj) return null;
  const mode = obj.mode === 'seed' ? 'seed' : obj.mode === 'reveal' ? 'reveal' : '';
  if (!mode) return null;
  return {
    mode,
    id: normalizeString(obj.id, 40),
    title: normalizeString(obj.title, 60),
    text: normalizeString(obj.text, 240),
  };
}

function normalizePendingHand(value) {
  const obj = asObjectOrNull(value);
  if (!obj) return null;
  if (!ARC_CARD_SUB_STATES.includes(obj.subState)) return null;
  const primaryCard = normalizeCard(obj.primaryCard, 'module');
  if (!primaryCard) return null;
  const secondaryCard = normalizeCard(obj.secondaryCard, 'module');
  const vectorCard = normalizeCard(obj.vectorCard, 'vector');
  return {
    handId: normalizeString(obj.handId, 64) || `hand_${primaryCard.id}_${obj.subState}`,
    subState: obj.subState,
    primaryCard,
    secondaryCard: secondaryCard || null,
    vectorCard: vectorCard || null,
    twistAction: normalizeTwistAction(obj.twistAction),
    locked: obj.locked === true,
    manualOverride: obj.manualOverride === true,
  };
}

function normalizeCompactHand(value) {
  const obj = asObjectOrNull(value);
  if (!obj) return null;
  if (!ARC_CARD_SUB_STATES.includes(obj.subState)) return null;
  const primary = asObjectOrNull(obj.primaryCard) || asObjectOrNull(obj.primary);
  if (!primary) return null;
  const primaryId = normalizeString(primary.id, 64);
  const isStoryCardId = (id) => STORY_CARD_ID_RE.test(id) || /^XM_[A-Za-z0-9_]{1,29}_P[1-4]_\d{3}$/.test(id);
  const isManualCard = (card, id) => card?.manual === true
    || normalizeString(card?.moduleId, 40) === 'custom_manual'
    || /^manual_move_/.test(id);
  if (!isStoryCardId(primaryId) && !isManualCard(primary, primaryId)) return null;
  const compactCard = (card) => {
    const c = asObjectOrNull(card);
    if (!c) return null;
    const id = normalizeString(c.id, 64);
    if (isManualCard(c, id)) {
      if (!id) return null;
      const text = normalizeString(c.text, 4000);
      if (!text) return null;
      return {
        id,
        moduleId: normalizeString(c.moduleId, 40) || 'custom_manual',
        moduleName: normalizeString(c.moduleName, 60) || '自定义招式',
        phase: normalizeString(c.phase, 8) || 'P2',
        text,
        manual: true,
      };
    }
    if (!isStoryCardId(id)) return null;
    const out = { id, moduleId: normalizeString(c.moduleId, 40) || (id.match(/^(M\d{2}|XM_[A-Za-z0-9_]+?)_P[1-4]_\d{3}$/) || [])[1] || id.slice(0, 3) };
    if (typeof c.moduleName === 'string' && c.moduleName) out.moduleName = normalizeString(c.moduleName, 60);
    if (typeof c.phase === 'string' && c.phase) out.phase = normalizeString(c.phase, 8);
    if (typeof c.text === 'string' && c.text) out.text = normalizeString(c.text, 220);
    return out;
  };
  const secondary = compactCard(obj.secondaryCard || obj.secondary);
  const vectorRaw = asObjectOrNull(obj.vectorCard || obj.vector);
  const vectorId = vectorRaw ? normalizeString(vectorRaw.id, 64) : '';
  let vectorCard = null;
  if (isAnyStoryVectorId(vectorId.slice(0, 3)) && /^V\d{2}_\d{3}$/.test(vectorId)) {
    vectorCard = { id: vectorId };
    if (vectorRaw && typeof vectorRaw.dimId === 'string' && vectorRaw.dimId) vectorCard.dimId = normalizeString(vectorRaw.dimId, 4);
    if (vectorRaw && typeof vectorRaw.dimName === 'string' && vectorRaw.dimName) vectorCard.dimName = normalizeString(vectorRaw.dimName, 40);
    if (vectorRaw && typeof vectorRaw.text === 'string' && vectorRaw.text) vectorCard.text = normalizeString(vectorRaw.text, 400);
  }
  return {
    handId: normalizeString(obj.handId, 64),
    subState: obj.subState,
    primaryCard: compactCard(primary),
    secondaryCard: secondary,
    vectorCard,
    twistAction: normalizeTwistAction(obj.twistAction),
    locked: obj.locked === true,
    manualOverride: obj.manualOverride === true,
  };
}

function normalizeFloorSnapshot(value) {
  const obj = asObjectOrNull(value);
  if (!obj) return null;
  const mesId = Number(obj.mesId);
  if (!Number.isFinite(mesId)) return null;
  const starvation = {};
  const sourceStarvation = asObjectOrNull(obj.preStarvation) || {};
  for (const [id, count] of Object.entries(sourceStarvation)) {
    if (isAnyStoryThemeId(id)) starvation[id] = normalizeInt(count, 0, 999, 0);
  }
  return {
    mesId: Math.max(0, Math.floor(mesId)),
    preStageIndex: normalizeInt(obj.preStageIndex, 0, 7, 0),
    preTurnsInBeat: normalizeInt(obj.preTurnsInBeat, 0, 99999, 0),
    preNextRemindTurn: normalizeNextRemindTurn(obj.preNextRemindTurn),
    preSubState: ARC_SUB_STATES.includes(obj.preSubState) ? obj.preSubState : 'plant',
    prePivotArmed: obj.prePivotArmed === true,
    preManualRestOverride: ARC_MANUAL_OVERRIDES.includes(obj.preManualRestOverride) ? obj.preManualRestOverride : null,
    preTwistSeeded: obj.preTwistSeeded === true,
    preTwistTriggered: obj.preTwistTriggered === true,
    preStarvation: starvation,
    preRecentVectorIds: normalizeStoryVectorIds(obj.preRecentVectorIds, ARC_RECENT_VECTOR_MAX),
    preBeatFocusNote: normalizeString(obj.preBeatFocusNote, 120),
    // 提交后焦点文本（仅新快照写入）；回滚时用它判断玩家是否在提交后编辑过焦点。
    ...(typeof obj.postBeatFocusNote === 'string' ? { postBeatFocusNote: normalizeString(obj.postBeatFocusNote, 120) } : {}),
    preTotalTurnsSpent: normalizeInt(obj.preTotalTurnsSpent, 0, 999999, 0),
    preUsedWordIds: normalizeStoryWordIds(obj.preUsedWordIds, ARC_USED_WORD_MAX),
    preUsedVectorCycle: normalizeStoryVectorIds(obj.preUsedVectorCycle, ARC_VECTOR_CYCLE_MAX),
    rolledHand: normalizeCompactHand(obj.rolledHand),
  };
}

function normalizeStarvation(value, themes) {
  const obj = asObjectOrNull(value) || {};
  const valid = new Set((themes || []).map((t) => t.id));
  const out = {};
  for (const [id, count] of Object.entries(obj)) {
    if (!isAnyStoryThemeId(id)) continue;
    if (valid.size > 0 && !valid.has(id)) continue;
    out[id] = normalizeInt(count, 0, 9999, 0);
  }
  for (const theme of themes || []) if (!(theme.id in out)) out[theme.id] = 0;
  return out;
}

function normalizeLastArcSetup(value) {
  const obj = asObjectOrNull(value);
  if (!obj) return null;
  const themes = normalizeSelectedThemes(obj.themes || obj.selectedThemes);
  const skeletonId = normalizeString(obj.skeletonId, 40);
  if (themes.length === 0 || !/^sk[_-][A-Za-z0-9_]+$/.test(skeletonId)) return null;
  return {
    themes,
    skeletonId,
    twistEnabled: obj.twistEnabled !== false,
    endingTone: isAnyToneId(obj.endingTone) ? obj.endingTone : 'return_normal',
    paceMode: ARC_PACES.includes(obj.paceMode) ? obj.paceMode : 'natural',
    remindInterval: normalizeArcRemindInterval(obj.remindInterval, ARC_REMIND_INTERVAL_DEFAULT),
    undercurrentMode: obj.undercurrentMode === true,
  };
}

/**
 * activeArc 规范化：v2.0 新结构直接清洗，旧版 nodes 结构先经纯映射迁移。
 * 返回值始终是纯机械结构，绝不把旧 AI 字段 / 旧节点结构写回存档。
 *
 * @param {object} raw
 * @returns {object|null}
 */
export function normalizeActiveArc(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (normalizedArcObjects.has(raw)) return raw;

  let arc = raw;
  if (!Array.isArray(arc.beats) || !Array.isArray(arc.selectedThemes)) {
    const migrated = migrateLegacyArc(raw);
    if (!migrated) return null;
    arc = migrated;
  }

  const beats = normalizeBeats(arc.beats);
  if (beats.length === 0) return null;
  let themes = normalizeSelectedThemes(arc.selectedThemes);
  if (themes.length === 0) {
    // 仅用于保住损坏存档的进度：起幕入口本身仍会严格拒绝空题材。
    themes = [{ id: 'M01', primary: true }];
  }
  const stageIndex = normalizeInt(arc.stageIndex, 0, beats.length - 1, 0);
  const skew = asObjectOrNull(arc.twist);
  let twist = normalizeArcTwistV2(arc.twist, beats.length);
  if (skew && twist && arc.twist?.lifecycle && !STORY_LIFECYCLES.includes(arc.twist.lifecycle)) {
    twist = null;
  }

  const arcDomains = Array.isArray(arc.arcDomains)
    ? [...new Set(arc.arcDomains.filter((d) => typeof d === 'string' && STORY_DOMAIN_TAG_RE.test(d)))].slice(0, 16)
    : [];
  const intensityTier = STORY_INTENSITIES.includes(arc.intensityTier) ? arc.intensityTier : 'tension';
  const pendingHand = normalizePendingHand(arc.pendingHand);
  const turnsInBeat = normalizeInt(arc.turnsInBeat, 0, 99999, 0);
  const remindInterval = normalizeArcRemindInterval(arc.remindInterval, ARC_REMIND_INTERVAL_DEFAULT);
  let nextRemindTurn = normalizeNextRemindTurn(arc.nextRemindTurn);
  // 旧进行中存档没有提醒字段：从当前节已演轮数起算，绝不迁移瞬间误弹。
  if (remindInterval <= 0) nextRemindTurn = null;
  else if (nextRemindTurn === null) nextRemindTurn = turnsInBeat + remindInterval;
  const out = {
    arcVersion: 2,
    actNumber: normalizeInt(arc.actNumber, 1, 99, 1),
    paused: arc.paused === true,
    arcGravity: normalizeString(arc.arcGravity, 160),
    selectedThemes: themes,
    skeletonId: /^sk[_-][A-Za-z0-9_]+$/.test(String(arc.skeletonId || ''))
      ? String(arc.skeletonId).slice(0, 40)
      : 'sk_classic_4',
    beats,
    stageIndex,
    turnsInBeat,
    totalTurnsSpent: normalizeInt(arc.totalTurnsSpent, 0, 999999, 0),
    paceMode: ARC_PACES.includes(arc.paceMode) ? arc.paceMode : 'natural',
    remindInterval,
    nextRemindTurn,
    pivotArmed: arc.pivotArmed === true,
    undercurrentMode: arc.undercurrentMode === true,
    foreshadowNotes: normalizeForeshadowNotes(arc.foreshadowNotes),
    manualRestOverride: ARC_MANUAL_OVERRIDES.includes(arc.manualRestOverride) ? arc.manualRestOverride : null,
    endingTone: isAnyToneId(arc.endingTone) ? arc.endingTone : 'return_normal',
    arcDomains,
    intensityTier,
    starvation: normalizeStarvation(arc.starvation, themes),
    twist,
    twistDegradation: normalizeTwistDegradation(arc.twistDegradation),
    recentVectorIds: normalizeStoryVectorIds(arc.recentVectorIds, ARC_RECENT_VECTOR_MAX),
    usedVectorCycle: normalizeStoryVectorIds(arc.usedVectorCycle, ARC_VECTOR_CYCLE_MAX),
    usedWordIds: normalizeStoryWordIds(arc.usedWordIds, ARC_USED_WORD_MAX),
    pendingHand: ARC_CARD_SUB_STATES.includes(arc.pendingHand?.subState) ? pendingHand : null,
    lastFloorSnapshot: normalizeFloorSnapshot(arc.lastFloorSnapshot),
  };
  normalizedArcObjects.add(out);
  return out;
}

function normalizeLastConcludedArc(value) {
  const obj = asObjectOrNull(value);
  if (!obj) return null;
  const arcRaw = asObjectOrNull(obj.arc);
  if (!arcRaw) return null;
  const arc = normalizeActiveArc(arcRaw);
  if (!arc) return null;
  arc.pendingHand = null;
  arc.lastFloorSnapshot = null;
  return {
    arc,
    summary: normalizeString(obj.summary, 360),
    actNumber: normalizeInt(obj.actNumber ?? arc.actNumber, 1, 99, 1),
    concludedAt: normalizeInt(obj.concludedAt, 0, 9999999999999, 0),
  };
}

// ---------- 全局设置 Schema ----------
export const GLOBAL_SETTINGS_SCHEMA = {
  version: { default: SCHEMA_VERSION, normalize: () => SCHEMA_VERSION },
  enabled: { default: true, normalize: asBool },
  injectionMode: { default: 'user_tail', normalize: asEnum(['user_tail', 'd0_system']) },
  directiveStrength: { default: 'standard', normalize: asEnum(['gentle', 'standard', 'strong']) },
  theme: { default: 'native', normalize: asEnum(THEME_IDS) },
  l2Position: { default: 'header', normalize: asEnum(L2_POSITION_IDS) },
  // 题材安全锁：总开关 + 可自定义锁单。锁只影响运行时有效权重，绝不改写 blocks。
  moduleLockEnabled: { default: true, normalize: asBool },
  lockedModuleIds: { default: [...DEFAULT_LOCKED_MODULE_IDS], normalize: (value, fallback) => normalizeLockedModuleIds(value, fallback) },
  swipePolicy: { default: 'lock', normalize: asEnum(['lock', 'reroll', 'free']) },
  groupFirstOnly: { default: true, normalize: asBool },
  // 兼容抢话 / 小说模式 / 自动推进预设：默认关闭，旧存档行为 100% 不变。
  allowPlayerImpersonation: { default: false, normalize: asBool },
  triggerRate: { default: 70, normalize: asInt(0, 100) },
  cooldownOnHighLevel: { default: true, normalize: asBool },
  pityThreshold: { default: 2, normalize: asInt(1, 10) },
  ammoWeights: {
    default: { card: 65, slot: 20, furnace: 15 },
    normalize: (value, fallback) => ({
      card: asInt(0, 100)(value?.card, fallback.card),
      slot: asInt(0, 100)(value?.slot, fallback.slot),
      furnace: asInt(0, 100)(value?.furnace, fallback.furnace),
    }),
  },
  safeRandomPool: {
    default: [...DEFAULT_SAFE_RANDOM_POOL],
    normalize: (value, fallback) => (Array.isArray(value)
      ? [...new Set(value.filter((id) => MODULE_IDS.includes(id) || isCustomDailyModuleId(id)))]
      : fallback),
  },
  arcEnabled: { default: true, normalize: asBool },
  arcSingleTurnFreq: { default: 35, normalize: asInt(0, 100) },
  arcContextTurns: { default: 20, normalize: asInt(0, 80) },
  arcSpiceMix: { default: 'light', normalize: asEnum(['off', 'light', 'bold']) },
  // v7：新节切入 / 尾声收束时日常自动让路（护航态保留分域减法），旧档默认开启。
  arcYieldDaily: { default: true, normalize: asBool },
  // v2.0：三档分流阀（smart = 护航/混音/全开随子态；unrestricted = 永远 6/6）。
  arcDailyValveMode: { default: 'smart', normalize: asEnum(['smart', 'unrestricted']) },
  // v2.0：故事链手牌是否跟随本层 Swipe/Regenerate 重抽。
  arcRerollOnSwipe: { default: true, normalize: asBool },
  // v2.0：新开一幕默认节奏。
  arcDefaultPace: { default: 'natural', normalize: asEnum(['natural', 'compact']) },
  // v2.0：默认每 X 轮提醒推进（0 = 关闭；1–20）。
  arcDefaultRemindInterval: {
    default: ARC_REMIND_INTERVAL_DEFAULT,
    normalize: (value, fallback) => normalizeArcRemindInterval(value, fallback),
  },
  // v7.1：负面轮占比（0–100，默认 20）；纯甜 = 0，纯负 = 100。
  dailyNegativeRatio: { default: 20, normalize: asInt(0, 100) },
  // v7.1：仅用于承接旧 `moduleWeights` 存档；实际运行时权重仍以 chatState.blocks 为准。
  moduleWeights: { default: createDefaultBlocks, normalize: normalizeModuleWeights },
  // v2.0：上次开拍表单（不含主轴文本，避免自动带入主轴）。
  lastArcSetup: { default: null, normalize: normalizeLastArcSetup },
  // v7：起幕烈度偏好（auto = 跟随日常模块软协同）与拐点暗牌开关。
  arcIntensityPreference: { default: 'auto', normalize: asEnum(['auto', 'light', 'tension', 'intense']) },
  arcTwistEnabled: { default: true, normalize: asBool },
  arcFogOfWar: { default: true, normalize: asBool },
  arcNodeMaxTurns: { default: 0, normalize: asInt(0, 30) },
  // v5.1：自由可配节数（auto = 沿用轮数自适应；手动 1~20 节）与幕间休整。
  arcBeatCount: {
    default: 'auto',
    normalize: (value, fallback) => {
      if (value === 'auto' || value === '' || value === null || value === undefined) return 'auto';
      const n = Math.floor(Number(value));
      return Number.isFinite(n) ? Math.max(1, Math.min(20, n)) : fallback;
    },
  },
  arcIntermissionTurns: { default: 2, normalize: asInt(0, 10) },
  arcFogCapsule: { default: false, normalize: asBool },
  diceDoubleAnomaly: { default: true, normalize: asBool },
  hotkeysEnabled: { default: true, normalize: asBool },
  firstHintDismissed: { default: false, normalize: asBool },
  architect: {
    maxTokens: { default: 0, normalize: asInt(0, 65536) },
  },
  writerApi: {
    mode: { default: 'auto', normalize: asEnum(['auto', 'openai', 'gemini', 'st_profile', 'mechanical']) },
    endpoint: { default: '', normalize: asString },
    apiKey: { default: '', normalize: asString, sensitive: true },
    model: { default: '', normalize: asString },
    profileId: { default: '', normalize: asString },
    customHeaders: { default: '', normalize: asString, sensitive: true },
    corsProxy: { default: 'auto', normalize: asEnum(['auto', 'always', 'never']) },
    timeoutMs: { default: 90000, normalize: asInt(0, 600000) },
  },
  blockedCardsGlobal: { default: [], normalize: (value, fallback) => asArray(value, fallback).filter((id) => typeof id === 'string') },
  customCards: { default: [], normalize: asArray },
  customDiceScales: { default: {}, normalize: asPlainObject },
  // v1.4.0 创意工坊 Overlay：默认本地包 + 官方改写 + 屏蔽 ID，官方词库本身永远只读。
  workshop: {
    default: createDefaultWorkshop,
    normalize: (value, fallback) => normalizeWorkshop(value, { fallbackWorkshop: fallback }),
  },
  dice: {
    visibilityMode: { default: 'visible', normalize: asEnum(['visible', 'stealth']) },
    followFlavor: { default: true, normalize: asBool },
    defaultScaleId: { default: '', normalize: asString },
    // 命运骰 2.0：玩家行动骰 / 客观事件骰双轨，各自独立的启停与 4 级难度。
    playerDiceEnabled: { default: true, normalize: asBool },
    playerDiceDifficulty: { default: 'standard', normalize: asEnum(DICE_DIFFICULTY_IDS) },
    playerDiceFlavor: { default: 'none', normalize: asString },
    eventDiceEnabled: { default: false, normalize: asBool },
    eventDiceDifficulty: { default: 'standard', normalize: asEnum(DICE_DIFFICULTY_IDS) },
  },
  showInputTopbar: { default: true, normalize: asBool },
  // 界面形态：默认继续使用楼层胶囊，老用户升级后行为不变。
  uiDisplayMode: { default: 'floor', normalize: asEnum(UI_DISPLAY_MODES) },
  showWandEntry: { default: true, normalize: asBool },
  floatingPos: {
    edge: { default: 'right', normalize: asEnum(['left', 'right']) },
    yRatio: { default: 0.35, normalize: asClampNum(0.08, 0.88) },
    xRatio: { default: 0.72, normalize: asClampNum(0, 1) },
  },
  // v1.3.2：楼层胶囊挂载位、悬浮条停靠方式与自由位置记忆（均为显示层偏好）。
  floorCapsulePosition: { default: 'name_row', normalize: asEnum(FLOOR_CAPSULE_POSITIONS) },
  floatingBarMode: { default: 'floating', normalize: asEnum(FLOATING_BAR_MODES) },
  floatingBarPos: { default: null, normalize: (value) => normalizeFloatingBarPos(value) },
  mobileFloatTipDismissed: { default: false, normalize: asBool },
  // v5.1 一次性迁移标记：老配置的安全随机池补入新模块后置 true，之后用户的手动移除不再被覆盖。
  safeRandomPoolV51: { default: false, normalize: asBool },
  // 已废弃：仅为旧配置向后兼容保留，顶栏不再有胶囊/完整两种模式（统一为三引擎直控顶栏）。
  topbarStyle: { default: 'full', normalize: asEnum(['capsule', 'full']) },
  dailySelectorMode: { default: 'random', normalize: asEnum(['random', 'decision']) },
  // v5.2 日常多元化：6 个独立子模块 + 本地概率 + 决策模型时机接管。
  dailySubModules: {
    default: {
      cards: true,
      slots: true,
      furnace: true,
      contrast: true,
      foreshadowing: true,
      negativeConstraints: true,
    },
    normalize: normalizeDailySubModules,
  },
  // v1.5：第 7 板块「叙事镜头（18 维向量）」独立开关与概率；词库与冷却与故事链 14 维完全隔离。
  dailyVectorEnabled: { default: true, normalize: asBool },
  dailyVectorChance: { default: 50, normalize: asInt(0, 100) },
  // v1.6：日常微面板权重锁；仅防误触，绝不改写 blocks，随全局设置持久化。
  dailyWeightsLocked: { default: false, normalize: asBool },
  // v1.1.0：6 轨独立概率（并行齐交火的唯一概率源）。
  dailyModuleRates: {
    default: { ...DEFAULT_DAILY_MODULE_RATES },
    normalize: normalizeDailyModuleRates,
  },
  // 已废弃：仅为旧配置向后兼容保留，迁移时一次性并入 dailyModuleRates。
  contrastRate: { default: 0.12, normalize: asClampNum(0, 0.5) },
  negativeConstraintRate: { default: 0.30, normalize: asClampNum(0, 1) },
  decisionControlsTrigger: { default: true, normalize: asBool },
  arcEngineMode: { default: 'dual_core', normalize: asEnum(['dual_core', 'decision_fast', 'llm_only', 'mechanical']) },
  decision: {
    enabled: { default: false, normalize: asBool },
    protocol: { default: 'auto', normalize: asEnum(['auto', 'state', 'input', 'rerank']) },
    baseUrl: { default: '', normalize: asString },
    apiKey: { default: '', normalize: asString, sensitive: true },
    model: { default: '', normalize: asString },
    // v3.3 渠道化配置：providerId + 每渠道独立的 Key / 模型 / 端点覆写。
    providerId: { default: 'subq', normalize: asString },
    apiKeysByProvider: { default: {}, normalize: asPlainObject },
    modelsByProvider: { default: {}, normalize: asPlainObject },
    customEndpointsByProvider: { default: {}, normalize: asPlainObject },
    customProtocol: { default: 'auto', normalize: asEnum(['auto', 'systemone', 'gemini_decisions', 'openai_decisions']) },
    batchSize: { default: 50, normalize: asInt(4, 200) },
    concurrency: { default: 2, normalize: asInt(1, 6) },
    minIntervalMs: { default: 0, normalize: asInt(0, 10000) },
    timeoutMs: { default: 4500, normalize: asInt(500, 60000) },
    arcTimeoutMs: { default: 12000, normalize: asInt(1000, 120000) },
    highHeatPolicy: { default: 'fallback_local', normalize: asEnum(['fallback_local', 'always_api']) },
    temperature: { default: 0.85, normalize: asClampNum(0.1, 3) },
    smartSilence: { default: true, normalize: asBool },
    silenceBias: { default: 0, normalize: asClampNum(-0.3, 0.3) },
    detectedProtocol: { default: null, normalize: (value) => (['state', 'input', 'rerank'].includes(value) ? value : null) },
    detectedProtocolBaseUrl: { default: '', normalize: asString },
  },
};

// ---------- 聊天级 Schema ----------
export const CHAT_STATE_SCHEMA = {
  version: { default: SCHEMA_VERSION, normalize: () => SCHEMA_VERSION },
  blocks: blocksLeaf(),
  activePresetId: { default: 'daily', normalize: asString },
  snoozeTurns: { default: 0, normalize: asInt(0, 999) },
  blindMode: { default: false, normalize: asBool },
  dialOverride: { default: 'auto', normalize: asString },
  shuffleBags: { default: {}, normalize: normalizeShuffleBags },
  cooldownTurns: { default: 0, normalize: asInt(0, 99) },
  emptyStreak: { default: 0, normalize: asInt(0, 999) },
  // v5.2：分支演化伏笔单槽（并发上限 1）；旧 activeSeeds 在迁移中一次性转入。
  activeForeshadowing: { default: null, normalize: (value) => normalizeForeshadowing(value) },
  activeArc: { default: null, normalize: (value) => normalizeActiveArc(value) },
  likedCards: { default: {}, normalize: asPlainObject },
  blockedCardsChat: { default: [], normalize: (value, fallback) => asArray(value, fallback).filter((id) => typeof id === 'string') },
  history: { default: [], normalize: (value, fallback) => asArray(value, fallback).filter((e) => e && typeof e === 'object').slice(-30) },
  stagedCue: { default: null, normalize: (value) => capMetadataObject(value) },
  skipNextTurn: { default: false, normalize: asBool },
  lastTurnReport: { default: null, normalize: (value) => capMetadataObject(value) },
  // v2.0：最近一次落幕的可恢复快照（供「补演 1 轮尾声 / 带着前情开下一幕」）。
  lastConcludedArc: { default: null, normalize: normalizeLastConcludedArc },
  lastTurnLock: { default: null, normalize: (value) => capMetadataObject(value) },
  lastGroupUserHash: { default: '', normalize: asString },
  stagedRoll: { default: null, normalize: asObjectOrNull },
  diceAutoEveryTurn: { default: false, normalize: asBool },
  dailyEnabled: { default: true, normalize: asBool },
  // v7.1：按聊天独立记忆的在场人数档位（solo / duo / group）；旧 soloMode 迁移为唯一真源。
  dailyAudienceMode: {
    default: 'duo',
    normalize: (value, fallback) => normalizeAudienceMode(value, fallback),
  },
  // 第 7 板块「叙事镜头」最近 4 轮维度 id（Swipe 不推进，commit 后截断）。
  recentDailyVectorIds: { default: [], normalize: (value) => normalizeRecentDailyVectorIds(value) },
  arcDailyMode: { default: 'coexist_full', normalize: asEnum(['coexist_full', 'coexist_l1', 'arc_only']) },
  // ---- v5.1 调度状态（全部有界、可序列化，旧档缺字段即取默认值） ----
  phaseCursors: { default: createDefaultPhaseCursors, normalize: normalizePhaseCursors },
  motifCooldowns: {
    default: {},
    normalize: (value, fallback) => (value && typeof value === 'object' && !Array.isArray(value) ? normalizeMotifCooldowns(value) : fallback),
  },
  lastMood: { default: null, normalize: (value) => (MOOD_TAGS.includes(value) ? value : null) },
  consecutiveFlatTurns: { default: 0, normalize: asInt(0, 99) },
  postHighCooldown: { default: 0, normalize: asInt(0, 3) },
  // 幕间休整剩余轮数：一幕收束后写入，每提交一轮递减，归零前不自动起新幕。
  arcCooldownRemaining: { default: 0, normalize: asInt(0, 30) },
};

// ---------- 工厂 ----------
export function createDefaultGlobalSettings() {
  return normalizeNode(undefined, GLOBAL_SETTINGS_SCHEMA);
}

export function createDefaultChatState() {
  return normalizeNode(undefined, CHAT_STATE_SCHEMA);
}

// ---------- v2 → v3 迁移 ----------
function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : {};
}

/**
 * 全局设置迁移：
 * - swipeLock + rerollOnSwipe → swipePolicy（三态）
 * - customDials → customDiceScales（不覆盖同名项）
 * - 旧版 timeout / maxTokens 的一次性语义迁移（等价于 v2 的 Migrated 标记）
 * - 死字段与瞬时字段由 Schema 白名单自然剔除
 */
export function migrateGlobalSettings(raw) {
  const src = asRecord(raw);
  const version = Number(src.version) || 2;
  const pre = { ...src };

  if (version < 3) {
    if (pre.swipePolicy === undefined) {
      pre.swipePolicy = pre.rerollOnSwipe === true ? 'reroll' : (pre.swipeLock === false ? 'free' : 'lock');
    }

    const mergedScales = { ...asRecord(pre.customDiceScales) };
    for (const [id, scale] of Object.entries(asRecord(pre.customDials))) {
      if (!mergedScales[id] && scale && typeof scale === 'object') mergedScales[id] = scale;
    }
    pre.customDiceScales = mergedScales;

    const api = asRecord(pre.writerApi);
    const timeout = Number(api.timeoutMs);
    if (api.timeoutMs !== 0 && (!Number.isFinite(timeout) || timeout <= 45000)) {
      pre.writerApi = { ...api, timeoutMs: 90000 };
    }

    const maxTokens = Number(pre.architect?.maxTokens);
    if (!Number.isFinite(maxTokens) || [1600, 1800, 4096].includes(maxTokens)) {
      pre.architect = { ...asRecord(pre.architect), maxTokens: 0 };
    }
  }

  // v2.0：旧 arcYieldDaily 迁移为三档分流阀；旧字段保留但不再驱动运行时。
  if (pre.arcDailyValveMode === undefined || pre.arcDailyValveMode === null) {
    pre.arcDailyValveMode = pre.arcYieldDaily === false ? 'unrestricted' : 'smart';
  }

  delete pre.swipeLock;
  delete pre.rerollOnSwipe;
  delete pre.customDials;
  // v7.1：旧 `soloMode` 不再保留（听众档位按聊天存于 chatState.dailyAudienceMode）。
  delete pre.soloMode;

  // v5.1：安全随机池一次性补入新模块默认值（幂等，迁移后由标记封口）。
  if (pre.safeRandomPoolV51 !== true && Array.isArray(pre.safeRandomPool)) {
    const pool = [...pre.safeRandomPool];
    for (const id of DEFAULT_SAFE_RANDOM_POOL) if (!pool.includes(id)) pool.push(id);
    pre.safeRandomPool = pool;
  }
  pre.safeRandomPoolV51 = true;

  // v1.1.0：旧的两条独立概率（错频 / 减法）无损并入 6 轨概率表；已有新表时绝不覆盖。
  if (pre.dailyModuleRates === undefined || pre.dailyModuleRates === null) {
    const seeded = {};
    const legacyContrast = Number(pre.contrastRate);
    const legacyConstraint = Number(pre.negativeConstraintRate);
    if (Number.isFinite(legacyContrast)) seeded.contrast = legacyContrast;
    if (Number.isFinite(legacyConstraint)) seeded.negativeConstraints = legacyConstraint;
    if (Object.keys(seeded).length > 0) pre.dailyModuleRates = seeded;
  }

  // 题材安全锁：旧 r18Lock / safeLock 迁入总开关；旧锁单/擦边开关迁入锁单。
  if (pre.moduleLockEnabled === undefined) {
    const legacyLock = pre.r18Lock ?? pre.safeLock;
    pre.moduleLockEnabled = typeof legacyLock === 'boolean' ? legacyLock : true;
  }
  if (pre.lockedModuleIds === undefined) {
    pre.lockedModuleIds = [...DEFAULT_LOCKED_MODULE_IDS];
  }
  delete pre.r18Lock;
  delete pre.safeLock;
  delete pre.lockEdgeTease;

  // 上一版的「4 选 1 权重」dailyTrackWeights：无损映射回 6 项独立概率（核心 4 项），随后由白名单剔除。
  const legacyWeights = asRecord(pre.dailyTrackWeights);
  if (Object.keys(legacyWeights).length > 0) {
    const merged = { ...asRecord(pre.dailyModuleRates) };
    for (const key of ['cards', 'slots', 'furnace', 'contrast']) {
      const raw = Number(legacyWeights[key]);
      if (Number.isFinite(raw)) merged[key] = Math.max(0, Math.min(1, raw / 100));
    }
    pre.dailyModuleRates = merged;
  }
  delete pre.dailyTrackWeights;
  delete pre.highHeatAutoRevert;
  delete pre.highHeatRevertTurns;

  // 命运骰 2.0：旧 diceEnabled / activeDialId 无损迁入玩家行动骰配置。
  const legacyDice = asRecord(pre.dice);
  const legacyEnabled = pre.diceEnabled ?? legacyDice.enabled;
  const legacyDial = pre.activeDialId ?? legacyDice.activeDialId;
  if (legacyDice.playerDiceEnabled === undefined && typeof legacyEnabled === 'boolean') {
    legacyDice.playerDiceEnabled = legacyEnabled;
  }
  if (legacyDice.playerDiceFlavor === undefined && legacyDial) {
    legacyDice.playerDiceFlavor = String(legacyDial) === 'daily' ? 'none' : String(legacyDial);
  }
  delete legacyDice.enabled;
  delete legacyDice.activeDialId;
  pre.dice = legacyDice;
  delete pre.diceEnabled;
  delete pre.activeDialId;

  // v1.4.0：旧 customCards / blockedCardsGlobal 无损迁入默认本地包与 disabledIds。
  pre.workshop = migrateLegacyWorkshop(pre.workshop, {
    customCards: pre.customCards,
    blockedCardsGlobal: pre.blockedCardsGlobal,
  });

  const result = normalizeNode(pre, GLOBAL_SETTINGS_SCHEMA);
  result.version = SCHEMA_VERSION;
  return enforceUiDisplayInvariants(result);
}

/**
 * 聊天级迁移：规范化 activeArc，剔除不应落盘的 arcCreationStatus 等瞬时字段。
 */
export function migrateChatState(raw) {
  const src = asRecord(raw);
  const pre = { ...src };
  delete pre.arcCreationStatus;
  // v7.1：旧 `soloMode: true` 平滑迁为三档门控唯一真源；避免两套状态打架。
  if (pre.dailyAudienceMode === undefined && pre.soloMode !== undefined) {
    pre.dailyAudienceMode = pre.soloMode === true ? 'solo' : 'duo';
  }
  delete pre.soloMode;
  // v2.0：旧聊天「只要故事链」映射为关闭该聊天的日常（仍可在 UI 重新打开）。
  if (pre.arcDailyMode === 'arc_only' && pre.dailyEnabled !== false) pre.dailyEnabled = false;
  // v5.2：旧的 2 槽 activeSeeds → 单槽 activeForeshadowing（只保留最近到期的一条）。
  if (pre.activeForeshadowing == null && Array.isArray(pre.activeSeeds) && pre.activeSeeds.length > 0) {
    const seeds = pre.activeSeeds
      .filter((s) => s && typeof s === 'object' && typeof s.id === 'string')
      .sort((a, b) => (Number(a.turnsLeft) || 0) - (Number(b.turnsLeft) || 0));
    if (seeds[0]) {
      pre.activeForeshadowing = {
        id: seeds[0].id,
        turnsLeft: Math.max(0, Number(seeds[0].turnsLeft) || 0),
        plantedTurn: 0,
      };
    }
  }
  delete pre.activeSeeds;
  const result = normalizeNode(pre, CHAT_STATE_SCHEMA);
  result.version = SCHEMA_VERSION;
  return result;
}

// ---------- 导出脱敏 ----------
export function sanitizeGlobalSettingsForExport(settings) {
  const clone = deepClone(normalizeNode(settings, GLOBAL_SETTINGS_SCHEMA));
  forEachLeaf(GLOBAL_SETTINGS_SCHEMA, (leaf, path) => {
    if (!leaf.sensitive) return;
    let cursor = clone;
    for (let i = 0; i < path.length - 1; i += 1) cursor = cursor?.[path[i]];
    if (cursor) cursor[path[path.length - 1]] = '';
  });
  // 每渠道 Key 是嵌套映射，无法用叶子级 sensitive 标记：导出时逐个清空值（保留渠道键名）。
  const keysByProvider = clone?.decision?.apiKeysByProvider;
  if (keysByProvider && typeof keysByProvider === 'object') {
    for (const providerId of Object.keys(keysByProvider)) keysByProvider[providerId] = '';
  }
  return clone;
}
