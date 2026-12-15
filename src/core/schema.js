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
} from '../constants.js';
import { MAX_PHASE_CURSOR, PHASE_CURSOR_IDS, normalizeMotifCooldowns } from '../scheduling.js';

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
    const raw = Number(src[track.key]);
    const base = Number(fallback?.[track.key]);
    out[track.key] = Number.isFinite(raw)
      ? Math.max(0, Math.min(1, raw))
      : (Number.isFinite(base) ? Math.max(0, Math.min(1, base)) : track.rate);
  }
  return out;
}

/** 题材安全锁锁单：只保留合法模块 id，去重后按 MODULE_ORDER 顺序稳定排序。 */
export function normalizeLockedModuleIds(value, fallback = DEFAULT_LOCKED_MODULE_IDS) {
  const src = Array.isArray(value) ? value : fallback;
  const wanted = new Set(src.filter((id) => MODULE_IDS.includes(id)));
  return MODULE_ORDER.filter((m) => wanted.has(m.id)).map((m) => m.id);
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
    if (!MODULE_IDS.includes(moduleId) || !Array.isArray(bag)) continue;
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
  'decisionXray',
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

// ---------- activeArc 规范化（自 storage.js 迁移） ----------
const normalizedArcObjects = new WeakSet();

/** 故事链起幕模式：三态起幕 + AI 全权选库（仅旧档迁移会用）。 */
export const ARC_MODES = Object.freeze(['lexicon_blend', 'custom_pure', 'custom_guided', 'ai_writer']);

/** 故事链 12 维周期 / 近 3 轮屏蔽 / 微词保留上限（与 arcRhythm.js 的常量一一对应）。 */
const ARC_VECTOR_CYCLE_MAX = 12;
const ARC_RECENT_VECTOR_MAX = 3;
const ARC_USED_WORD_MAX = 24;
const STORY_VECTOR_ID_RE = /^V\d{2}$/;
const STORY_DOMAIN_IDS = ['life', 'romance', 'social', 'world'];

/** 拐点暗牌：结构不完整时整张丢弃，绝不把半张脏牌写进存档。 */
function normalizeArcTwist(value) {
  const obj = asObjectOrNull(value);
  if (!obj) return null;
  const id = typeof obj.id === 'string' ? obj.id.slice(0, 40) : '';
  if (!id) return null;
  const target = Math.floor(Number(obj.targetStageIndex));
  return {
    id,
    title: String(obj.title || '').slice(0, 40),
    cue: String(obj.cue || '').slice(0, 120),
    targetStageIndex: Number.isFinite(target) ? Math.max(0, Math.min(19, target)) : 0,
    triggered: obj.triggered === true,
  };
}

/** 12 维 id 列表：只留 V01~V12、去重、保序、有界。 */
function normalizeStoryVectorIds(value, max) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string' || !STORY_VECTOR_ID_RE.test(item) || out.includes(item)) continue;
    out.push(item);
    if (out.length >= max) break;
  }
  return out;
}

/** 已用微词 id 列表：短字符串、去重、只保留最近 N 条。 */
function normalizeStoryWordIds(value, max) {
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

export function normalizeActiveArc(arc) {
  if (!arc || typeof arc !== 'object' || Array.isArray(arc)) return null;
  if (normalizedArcObjects.has(arc)) return arc;

  arc.revision = Math.max(1, Number(arc.revision) || 1);
  // 旧版纯向量微表情故事链（pickedVectors）与宏观局势模型不兼容，安全丢弃旧链。
  const firstNode = Array.isArray(arc.nodes) ? arc.nodes[0] : null;
  if (!firstNode || !Array.isArray(firstNode.eventVectors)) return null;

  arc.realHooks = Array.isArray(arc.realHooks) ? arc.realHooks : [];
  arc.plannedTurns = Math.max(0, Number(arc.plannedTurns ?? arc.totalTurns) || 0);
  arc.totalTurns = arc.plannedTurns;
  // 节点数配置：旧档没有该字段时保持 'auto'，行为与旧逻辑 100% 等价。
  const beatNum = Math.floor(Number(arc.beatCount));
  arc.beatCount = arc.beatCount === 'auto' || arc.beatCount == null || !Number.isFinite(beatNum) || beatNum < 1
    ? 'auto'
    : Math.min(20, beatNum);
  arc.totalTurnsSpent = Math.max(0, Number(arc.totalTurnsSpent) || 0);
  arc.actIndex = Math.max(1, Number(arc.actIndex) || 1);
  arc.actHistory = Array.isArray(arc.actHistory) ? arc.actHistory.filter((x) => typeof x === 'string').slice(-6) : [];
  arc.usedEventIds = Array.isArray(arc.usedEventIds) ? arc.usedEventIds : [];
  arc.actTitle = String(arc.actTitle || '');
  arc.actPremise = String(arc.actPremise || '');
  arc.alreadyHappened = String(arc.alreadyHappened || '');
  // 外部工具或旧版本可能写坏 nodes（null / 字符串 / 缺失）：先过滤再读取，
  // 绝不让一条坏数据把整个聊天状态迁移打崩。
  arc.nodes = arc.nodes.filter((node) => node && typeof node === 'object').map((node, idx) => ({
    ...node,
    index: idx + 1,
    status: node.status === 'done' ? 'done' : 'ready',
    turnsSpent: Math.max(0, Number(node.turnsSpent) || 0),
    suggestedTurns: String(node.suggestedTurns || '1-2'),
    eventVectors: Array.isArray(node.eventVectors) ? node.eventVectors : [],
    situationGoal: String(node.situationGoal || ''),
    exitCriteria: String(node.exitCriteria || ''),
    lastJudge: node.lastJudge || null,
  }));
  arc.totalStages = arc.nodes.length;
  arc.isFinalAct = Boolean(arc.isFinalAct) || (arc.plannedTurns > 0 && arc.plannedTurns - arc.totalTurnsSpent <= 8);
  arc.pacingMode = ['ai_judge', 'fixed_turns', 'manual', 'decision_judge'].includes(arc.pacingMode) ? arc.pacingMode : 'fixed_turns';
  arc.bgStatus = 'idle';
  arc.bgStatusText = '';
  arc.paused = arc.paused === true;
  arc.isFadingOut = Boolean(arc.isFadingOut);
  // v5.1：主/调味模块与骨架突变器（旧档缺失时保持空值，绝不改写既有蓝图）。
  arc.mainModule = typeof arc.mainModule === 'string' ? arc.mainModule : '';
  arc.spiceModule = typeof arc.spiceModule === 'string' ? arc.spiceModule : '';
  const twist = arc.twistModifier;
  arc.twistModifier = twist && typeof twist === 'object' && typeof twist.id === 'string'
    ? {
      id: twist.id.slice(0, 40),
      name: String(twist.name || '').slice(0, 40),
      beats: Array.isArray(twist.beats) ? twist.beats.map(Number).filter((b) => Number.isFinite(b) && b >= 1 && b <= 5).slice(0, 5) : [],
      directive: String(twist.directive || '').slice(0, 200),
    }
    : null;
  // v7：三态起幕 / 主轴 / 烈度 / 暗牌 / 12 维周期 / 微词轮换（旧档缺省即默认，绝不回溯注入暗牌）。
  const moduleIds = Array.isArray(arc.primaryModuleIds) ? arc.primaryModuleIds : [];
  arc.arcMode = ARC_MODES.includes(arc.arcMode)
    ? arc.arcMode
    : (String(arc.themePrompt || '').trim() && moduleIds.length
      ? 'custom_guided'
      : (moduleIds.length ? 'lexicon_blend' : 'ai_writer'));
  arc.arcGravity = String(arc.arcGravity || arc.themePrompt || '').slice(0, 120);
  arc.intensityTier = ['light', 'tension', 'intense'].includes(arc.intensityTier) ? arc.intensityTier : 'tension';
  arc.arcDomains = Array.isArray(arc.arcDomains)
    ? [...new Set(arc.arcDomains.filter((d) => STORY_DOMAIN_IDS.includes(d)))].slice(0, STORY_DOMAIN_IDS.length)
    : [];
  arc.serialMode = arc.serialMode === true;
  arc.twist = normalizeArcTwist(arc.twist);
  arc.recentVectorIds = normalizeStoryVectorIds(arc.recentVectorIds, ARC_RECENT_VECTOR_MAX);
  arc.usedVectorCycle = normalizeStoryVectorIds(arc.usedVectorCycle, ARC_VECTOR_CYCLE_MAX);
  arc.usedWordIds = normalizeStoryWordIds(arc.usedWordIds, ARC_USED_WORD_MAX);
  arc.debug = capMetadataObject(
    arc.debug && typeof arc.debug === 'object' ? arc.debug : { lastRawPreview: '', lastError: '' },
  );
  // 只有完整规范化成功后才登记，避免中途异常把半成品误标为「已处理」。
  normalizedArcObjects.add(arc);
  return arc;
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
      ? [...new Set(value.filter((id) => MODULE_IDS.includes(id)))]
      : fallback),
  },
  arcEnabled: { default: true, normalize: asBool },
  arcSingleTurnFreq: { default: 35, normalize: asInt(0, 100) },
  arcContextTurns: { default: 20, normalize: asInt(0, 80) },
  arcSpiceMix: { default: 'light', normalize: asEnum(['off', 'light', 'bold']) },
  // v7：新节切入 / 尾声收束时日常自动让路（护航态保留分域减法），旧档默认开启。
  arcYieldDaily: { default: true, normalize: asBool },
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
  lastTurnLock: { default: null, normalize: (value) => capMetadataObject(value) },
  lastGroupUserHash: { default: '', normalize: asString },
  stagedRoll: { default: null, normalize: asObjectOrNull },
  diceAutoEveryTurn: { default: false, normalize: asBool },
  dailyEnabled: { default: true, normalize: asBool },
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

  delete pre.swipeLock;
  delete pre.rerollOnSwipe;
  delete pre.customDials;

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
