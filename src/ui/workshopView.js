/**
 * 创意工坊 v1.4.0 · 工作室主视图（3 主轨 / 二级胶囊 / 导航 / 卡片画布 / 扩展包 & AI 制卡中心）。
 *
 * 特点：
 * - 纯函数式数据准备（prepareData / collectBoardEntries / applyWorkshopAction）可脱离 DOM 单测；
 * - 渲染只产出 HTML 字符串；事件统一委托到 workbench 的 backdrop（bind 只绑一次）；
 * - 所有动态文本经 escapeHtml；不直接改引擎状态，试演/挂起通过 onTrial / onArmTrial 回调交给主程序；
 * - 不向 globalSettings 拷贝官方词库：只写 gs.workshop（packs / officialOverrides / disabledIds）增量。
 */
import { escapeHtml, showToastMessage, registerEscapeLayer, moveEscapeLayerToTop, createFocusTrap } from './dom.js';
import {
  createEditorState,
  renderWorkshopEditor,
  renderWorkshopEditorDrawer,
  applyEditorInput,
  applyEditorAction,
  syncEditorLive,
  randomizePreview,
  buildDraftPreview,
  buildDraftLint,
  buildEditorPayload,
  collectAllSlotTables,
  normalizeLexCtx,
  domainLabel,
  highlightSlotTokens,
  furnaceWords,
  furnaceDuplicateInfo,
  PHASE_META,
  EDITOR_KIND_LABELS,
} from './workshopEditorModal.js';
import { buildAiExpansionPrompt, extractPackJson, AI_PROMPT_SECTIONS, AI_PROMPT_DEFAULT_SELECTIONS } from './workshopPrompt.js';
import { createDefaultLocalPack } from '../core/workshopModel.js';
import { validatePack, buildPackExport } from '../core/workshopValidator.js';
import { inspectItemTriggerStatus, invalidateLexiconCache } from '../core/lexiconRegistry.js';
import { runWorkshopTrial } from '../core/trialEngine.js';
import { MODULE_ORDER, MODULE_DOMAIN_GROUPS, DAILY_SECTION_META, DAILY_SECTION_META_BY_TRACK, DEFAULT_DAILY_MODULE_RATES } from '../constants.js';
import { computeAnchoredPopoverGeometry } from './popoverGeometry.js';
import { attachSafeTextDelegation, debounce } from './domUtils.js';
import { loadWorkshopPrefs, updateWorkshopPrefs, saveWorkshopPrefs } from './workshopV2Prefs.js';
import {
  buildSelectedPack, buildBatchWritePlan, invertBatchSelection, updateBatchSelection,
  kindSupportsPolarity, kindSupportsAudience,
} from '../core/workshopBatch.js';

export const LOCAL_USER_PACK_ID = 'local_user_pack';
export const PAGE_SIZE = 24;

const P1_P4 = ['P1', 'P2', 'P3', 'P4'];
const OFFICIAL_FURNACE_IDS = ['general', 'intimate', 'dramatic', 'combat', 'journey', 'social', 'craft'];

// ---------- 三大主轨 & 板块元数据 ----------

export const TRACKS = Object.freeze([
  { id: 'daily', icon: '☀️', label: '日常工坊', sub: '日常总阀的 7 个板块 + 叙事镜头' },
  { id: 'story', icon: '📖', label: '故事链工坊', sub: '题材 / 镜头 / 骨架 / 蓝图 / 暗牌 / 尾声' },
  { id: 'pack', icon: '📦', label: '扩展包 & 兼容迁移', sub: 'AI 扩充提示词 · 导入预检 · 我的扩展包 · 旧卡池迁移' },
  { id: 'dice', icon: '🎲', label: '命运刻度 DIY', sub: '自定义命运刻度与随机档位' },
]);

export const SECTIONS = Object.freeze({
  daily: [
    { id: 'modules', icon: '🃏', label: '主题卡', sub: '24 官方大类 + 自建大类', kind: 'dailyCard' },
    { id: 'slots', icon: '🧩', label: '填空造句', sub: '造句模板 / 填空词库', kind: 'slot' },
    { id: 'furnace', icon: '🔥', label: '灵感碰撞', sub: '7 组 4×4 左右双栏', kind: 'furnace' },
    { id: 'contrast', icon: '⚡', label: '错频反差', sub: '外壳 × 内核', kind: 'contrast' },
    { id: 'foreshadowing', icon: '🔮', label: '分支伏笔', sub: '轻埋 → 三分支落地', kind: 'foreshadowing' },
    { id: 'vector', icon: '🎚️', label: '叙事镜头', sub: '日常镜头维度与权重', kind: 'dailyVector' },
    { id: 'negative', icon: '✂️', label: '导演减法', sub: '反套路硬约束', kind: 'negative' },
  ],
  story: [
    { id: 'themes', icon: '📖', label: '题材模块', sub: '37 官方题材 + 自建', kind: 'storyTheme' },
    { id: 'dimensions', icon: '🎥', label: '镜头维度', sub: '镜头维度 × 词条', kind: 'storyDimension' },
    { id: 'skeletons', icon: '🦴', label: '纯结构骨架', sub: '节拍积木', kind: 'skeleton' },
    { id: 'blueprints', icon: '🗺️', label: '一键蓝图', sub: '骨架 × 题材', kind: 'blueprint' },
    { id: 'twists', icon: '🎴', label: '分阶段暗牌', sub: '埋线 → 揭示', kind: 'twist' },
    { id: 'endings', icon: '🌙', label: '尾声风味 & 主轴参考', sub: '尾声调 + 引力参照', kind: 'endingTone' },
  ],
  pack: [],
});

const SECTION_MAP = (() => {
  const m = {};
  for (const t of ['daily', 'story']) for (const s of SECTIONS[t]) m[s.id] = { ...s, track: t };
  return m;
})();

const SECTION_OF_KIND = {
  dailyCard: 'modules', dailyModule: 'modules', slot: 'slots', slotTable: 'slots', furnace: 'furnace',
  contrast: 'contrast', foreshadowing: 'foreshadowing', negative: 'negative', dailyVector: 'vector',
  storyTheme: 'themes', storyThemeCard: 'themes', storyDimension: 'dimensions', storyVector: 'dimensions',
  skeleton: 'skeletons', blueprint: 'blueprints', twist: 'twists', endingTone: 'endings', gravityRef: 'endings',
};

// ---------- 二级信息架构（v1.5）：4 个板块双栏「目录 + 画布」，其余 10 个板块全宽 ----------

const TWO_COLUMN_SECTIONS = new Set([
  'daily/modules', 'story/themes', 'story/dimensions',
  'story/skeletons', 'story/blueprints', 'story/twists', 'story/endings',
]);

/**
 * 该板块是否使用「左目录 + 右画布」双栏布局。
 * 扩展包 & AI 制卡轨（pack）不走此函数；其余仅 3 个板块为双栏，剩下 11 个全宽。
 * 填空造句（daily/slots）内部自带「造句模板 / 填空词库」双页签，画布全宽。
 */
export function isTwoColumnSection(track, section) {
  if (!track || !section) return false;
  if (track === 'pack') return false;
  return TWO_COLUMN_SECTIONS.has(`${track}/${section}`);
}

/** 取某个板块的统一元数据（日常 7 板块来自 DAILY_SECTION_META；故事链返回 null）。 */
export function sectionMeta(track, sectionId) {
  if (track !== 'daily') return null;
  return DAILY_SECTION_META.find((m) => m.sectionId === sectionId) || null;
}

export const SECTION_GUIDE = Object.freeze({
  modules: { timing: '日常总阀掷中「主题卡」板块后，从当前启用大类池抽 1 张', pick: '按模块权重 / 域命中与安全随机池抽选；决策模式可择优', inject: '【本轮日常火花】主事件' },
  slots: { timing: '日常总阀掷中「填空造句」板块后抽 1 条模板', pick: '按域与独处开关过滤模板，再把 {{slot:表名}} 逐表填词', inject: '【本轮日常火花】节奏参考' },
  furnace: { timing: '日常总阀掷中「灵感碰撞」板块后抽 1 组', pick: '左栏行动词 × 右栏意象词跨组配对（G1–G4 不组内撞词）', inject: '【本轮日常火花】灵感佐料（只借神态与措辞）' },
  contrast: { timing: '日常总阀掷中「错频反差」板块后抽 1 条', pick: '按适用域与模块标签过滤，外壳 × 内核组合', inject: '【日常协同催化】气氛反差' },
  foreshadowing: { timing: '日常总阀掷中「分支伏笔」板块时埋种；到期后回收', pick: '按域抽种子，轻埋后经 minDelay–maxDelay 轮进入回收窗口，按当前氛围选分支', inject: '【本轮日常火花】伏笔暗线（轻埋 / 分支落地）' },
  negative: { timing: '日常总阀掷中「导演减法」板块后抽 1 条', pick: '按适用域与排除模块过滤', inject: '【导演守则】写法硬约束（减法）' },
  vector: { timing: '抽卡与决策评分时作为叙事镜头权重参与加权', pick: '按启用维度权重加权，决定主事件与槽位的倾向', inject: '【本轮日常火花】叙事镜头（维度导向）' },
  themes: { timing: '故事链开局按蓝图装配或手动选材；每个节拍抽该相位题材卡', pick: '官方 37 + 自建题材；节拍按相位亲和从 P1–P4 取卡', inject: '【故事链】主轴题材卡与长线底色（arcGravity）' },
  dimensions: { timing: '每个节拍抽 1 个镜头维度，并按相位亲和抽 1 条词条', pick: '按 phaseAffinity 加权；冲突标签在多人/动作密集场景避让', inject: '【故事链】镜头词条（vectorCard）' },
  skeletons: { timing: '开局或蓝图装配后，按节拍推进结构任务', pick: '由蓝图 skeletonId 或手动选择；节拍数 = 固定拍数', inject: '【故事链】节拍标题 / 强结构任务 / onionLockMode / 暗牌锚点' },
  blueprints: { timing: '故事链开局「一键蓝图」装配时使用', pick: '按题材/骨架组合推荐或手动选择；可随机抽 1 套', inject: '【故事链】骨架 + 主/辅材题材 + 推荐暗牌生命周期 + 默认尾声' },
  twists: { timing: '按 lifecycle 在节拍中段伏击 / 双阶段埋线后翻牌 / 终章返场', pick: '按当前故事链暗牌与生命周期、烈度、单人开关过滤', inject: '【故事链】twistAction（埋线 seedCue / 揭示 revealCue）' },
  endings: { timing: '终章落定（P4 最后一拍）时生效', pick: '由骨架 / 蓝图 defaultEndingTone 决定，或手动切换尾声调', inject: '【故事链】尾声调 cue + 主轴参考（引力参照）' },
});

// ---------- 板块映射条：归属 / 状态 / 注入 ----------

const STORY_SECTION_MAP_META = Object.freeze({
  themes: { group: '主轴装配', injection: '【故事链】' },
  dimensions: { group: '运镜与护栏', injection: '【故事链】' },
  skeletons: { group: '结构与节拍', injection: '【故事链】' },
  blueprints: { group: '结构与节拍', injection: '【故事链】' },
  twists: { group: '加料催化', injection: '【故事链】' },
  endings: { group: '收束与主轴', injection: '【故事链】' },
});

function clampPercent(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(100, Math.round(n)));
}

/**
 * 板块映射条的数据：日常 7 板块读 DAILY_SECTION_META + 真实开关/概率；故事链 6 板块用本地元数据。
 * 纯函数，便于单测（不依赖 DOM / CSS）。
 */
export function sectionMappingInfo(track, sectionId, gs = {}) {
  if (track === 'daily') {
    const meta = sectionMeta(track, sectionId);
    if (!meta) return null;
    const isVector = meta.switchKey === 'dailyVectorEnabled';
    const enabled = isVector
      ? gs?.dailyVectorEnabled !== false
      : gs?.dailySubModules?.[meta.switchKey] !== false;
    const rate = isVector
      ? clampPercent(gs?.dailyVectorChance, 50)
      : clampPercent(
        Number(gs?.dailyModuleRates?.[meta.switchKey] ?? DEFAULT_DAILY_MODULE_RATES[meta.switchKey] ?? 0.3) * 100,
        30,
      );
    return { trackKey: meta.trackKey, switchKey: meta.switchKey, name: meta.name, group: meta.group, injection: meta.injection, enabled, rate, isVector };
  }
  const meta = STORY_SECTION_MAP_META[sectionId];
  if (!meta) return null;
  return { trackKey: '', switchKey: '', name: SECTION_MAP[sectionId]?.label || sectionId, group: meta.group, injection: meta.injection, enabled: true, rate: null, isVector: false };
}

/**
 * 每个板块顶部的映射条：`归属：… ｜ 状态：… ｜ 注入：…`，
 * 右侧是行内极轻开关（仅日常）与「展开机制详解」。纯函数。
 */
export function buildSectionMappingBar(track, sectionId, gs = {}, opts = {}) {
  const info = sectionMappingInfo(track, sectionId, gs);
  if (!info) return '';
  const open = opts.open === true;
  const guide = SECTION_GUIDE[sectionId] || {};
  const status = info.enabled
    ? `🟢 已启用（${info.rate == null ? '常驻' : `${info.rate}%`}）`
    : '⚪ 已关闭';
  const toggle = track === 'daily'
    ? `<label class="fd-ws-map-switch" title="${info.enabled ? '点击关闭该板块' : '点击启用该板块'}"><input type="checkbox" class="fd-ws-map-check" data-fd-ws-act="board-track-toggle" data-fd-ws-track="${esc(info.trackKey)}"${info.enabled ? ' checked' : ''} aria-label="${info.enabled ? '关闭' : '启用'}${esc(info.name)}" /><span>${info.enabled ? '启用' : '关闭'}</span></label>`
    : '';
  return `<section class="fd-ws-mapbar${open ? ' fd-open' : ''}" data-fd-ws-mapbar="${esc(sectionId)}" aria-label="${esc(info.name)} 归属与机制">
    <div class="fd-ws-mapbar-line">
      <span class="fd-ws-map-item">归属：<b>${esc(info.group)}</b></span>
      <span class="fd-ws-map-sep" aria-hidden="true">｜</span>
      <span class="fd-ws-map-item fd-ws-map-status ${info.enabled ? 'fd-on' : 'fd-off'}">状态：${status}</span>
      <span class="fd-ws-map-sep" aria-hidden="true">｜</span>
      <span class="fd-ws-map-item">注入：<b>${esc(info.injection)}</b></span>
      <span class="fd-ws-mapbar-right">${toggle}<button type="button" class="fd-ws-map-toggle" data-fd-ws-act="map-toggle" data-fd-ws-fv="${esc(sectionId)}" aria-expanded="${open ? 'true' : 'false'}">${open ? '收起机制详解 ▴' : '展开机制详解 ▾'}</button></span>
    </div>
    ${open ? `<div class="fd-ws-mapbar-body">
      <p><b>⏱ 触发时机：</b>${esc(guide.timing || '—')}</p>
      <p><b>🎲 抽选方式：</b>${esc(guide.pick || '—')}</p>
      <p><b>📮 注入去向：</b>${esc(guide.inject || info.injection)}</p>
    </div>` : ''}
  </section>`;
}

const INSPECT_KIND = {
  dailyCard: 'dailyCard', slot: 'slot', slotTable: 'slotTable', furnace: 'furnace', contrast: 'contrast',
  foreshadowing: 'foreshadowing', negative: 'negative', dailyVector: 'dailyVector',
  storyTheme: 'storyTheme', storyThemeCard: 'storyCard', storyVector: 'storyVector', storyDimension: 'storyVector',
  skeleton: 'skeleton', blueprint: 'blueprint', twist: 'twist', endingTone: 'endingTone', gravityRef: 'gravityRef',
};

const DAILY_TRACK_BY_KIND = {
  dailyCard: 'cards', slot: 'slots', furnace: 'furnace', contrast: 'contrast', foreshadowing: 'foreshadowing', negative: 'negativeConstraints',
};
const STORY_TRIAL_KIND = {
  storyTheme: 'theme', storyThemeCard: 'themeCard', storyDimension: 'vector', storyVector: 'vector',
  skeleton: 'skeleton', blueprint: 'blueprint', twist: 'twist', endingTone: 'endingTone', gravityRef: 'gravityReference',
};

// 写回映射：scope / bucket / 本地包数组键 / 官方覆盖键前缀
const WRITE_MAP = {
  dailyModule: { scope: 'daily', bucket: 'module', packKey: 'customModules' },
  dailyCard: { scope: 'daily', bucket: 'card', packKey: 'cards' },
  slot: { scope: 'daily', bucket: 'slot', packKey: 'slots' },
  furnace: { scope: 'daily', bucket: 'furnace', packKey: 'furnaces' },
  contrast: { scope: 'daily', bucket: 'contrast', packKey: 'contrasts' },
  foreshadowing: { scope: 'daily', bucket: 'foreshadowing', packKey: 'foreshadowings' },
  negative: { scope: 'daily', bucket: 'negative', packKey: 'negatives' },
  dailyVector: { scope: 'daily', bucket: 'vector', packKey: 'vectors' },
  storyTheme: { scope: 'storyArc', bucket: 'theme', packKey: 'customThemes' },
  storyThemeCard: { scope: 'storyArc', bucket: 'themeCard', packKey: 'themeCards' },
  storyVector: { scope: 'storyArc', bucket: 'vector', packKey: 'vectors' },
  storyDimension: { scope: 'storyArc', bucket: 'dimension', packKey: 'vectors' },
  skeleton: { scope: 'storyArc', bucket: 'skeleton', packKey: 'skeletons' },
  blueprint: { scope: 'storyArc', bucket: 'blueprint', packKey: 'blueprints' },
  twist: { scope: 'storyArc', bucket: 'twist', packKey: 'twists' },
  endingTone: { scope: 'storyArc', bucket: 'endingTone', packKey: 'endingTones' },
  gravityRef: { scope: 'storyArc', bucket: 'gravityRef', packKey: 'gravityRefs' },
};

const DAILY_PACK_KEYS = ['customModules', 'cards', 'slots', 'furnaces', 'contrasts', 'foreshadowings', 'negatives', 'vectors'];
const STORY_PACK_KEYS = ['customThemes', 'themeCards', 'vectors', 'skeletons', 'blueprints', 'twists', 'endingTones', 'gravityRefs', 'customSubplots'];

const FILTERS = [
  { id: 'all', label: '全部' },
  { id: 'custom', label: '只看自建' },
  { id: 'modified', label: '已改写' },
  { id: 'disabled', label: '已屏蔽' },
];

// v7.1 日常词库：极性（正/负/通用）与人数门控（独处/双人/多人）展示与筛选。
const POLARITY_FILTERS = [
  { id: 'all', label: '全部' },
  { id: 'positive', label: '☀️ 正面' },
  { id: 'negative', label: '⚡ 负面' },
];

const POLARITY_BADGE_TEXT = Object.freeze({ positive: '☀️ 正面', negative: '⚡ 负面', '*': '✦ 通用' });
const AUDIENCE_BADGE_TEXT = Object.freeze({ solo_ok: '🕊 独处可', need_duo: '👥 需双人', need_group: '👨‍👩‍👧 需多人' });
const AUDIENCE_BADGE_TITLE = Object.freeze({ solo_ok: '独处可用（独处 / 双人 / 多人均可）', need_duo: '需双人及以上', need_group: '仅多人同场' });
const DAILY_BADGE_KINDS = new Set(['dailyCard', 'slot', 'furnace', 'contrast', 'foreshadowing', 'negative', 'dailyVector']);

function normalizePolarity(value, fallback = '*') {
  return value === 'positive' || value === 'negative' || value === '*' ? value : fallback;
}

function normalizeAudience(value, fallback = 'need_duo') {
  return value === 'solo_ok' || value === 'need_duo' || value === 'need_group' ? value : fallback;
}

function polarityBadge(polarity) {
  const p = normalizePolarity(polarity, '*');
  return `<span class="fd-ws-pol-badge fd-ws-pol-${p === '*' ? 'any' : p}" title="极性：${POLARITY_BADGE_TEXT[p]}">${POLARITY_BADGE_TEXT[p]}</span>`;
}

function audienceBadge(audience) {
  const a = normalizeAudience(audience, 'need_duo');
  return `<span class="fd-ws-aud-badge fd-ws-aud-${a}" title="人数门控：${AUDIENCE_BADGE_TITLE[a]}">${AUDIENCE_BADGE_TEXT[a]}</span>`;
}

function entryPolarity(entry) {
  const raw = entry?.polarity !== undefined ? entry.polarity : entry?.item?.polarity;
  return normalizePolarity(raw, '*');
}

function entryAudience(entry) {
  const raw = entry?.audience !== undefined ? entry.audience : entry?.item?.audience;
  return normalizeAudience(raw, 'need_duo');
}

function entryBadgesHtml(entry) {
  if (!DAILY_BADGE_KINDS.has(entry?.kind)) return '';
  return `${polarityBadge(entryPolarity(entry))}${audienceBadge(entryAudience(entry))}`;
}

function moduleBadgesHtml(m) {
  return `<span class="fd-ws-nav-badges">${polarityBadge(normalizePolarity(m?.polarity, 'positive'))}${audienceBadge(normalizeAudience(m?.audience, 'need_duo'))}</span>`;
}

/** 主题模块极性筛选胶囊计数：内置 18/13 固定，自建大类按极性累加（`18+1` 语义）。 */
function polarityFilterCounts(data) {
  const builtinIds = new Set(MODULE_ORDER.map((m) => m.id));
  let customAll = 0;
  let customPos = 0;
  let customNeg = 0;
  for (const m of arr(data?.modules)) {
    if (builtinIds.has(m.id)) continue;
    customAll += 1;
    const p = normalizePolarity(m.polarity, 'positive');
    if (p !== 'negative') customPos += 1;
    if (p !== 'positive') customNeg += 1;
  }
  const basePos = MODULE_ORDER.filter((m) => m.polarity === 'positive').length;
  const baseNeg = MODULE_ORDER.filter((m) => m.polarity === 'negative').length;
  const fmt = (base, extra) => (extra > 0 ? `${base}+${extra}` : String(base));
  return {
    all: fmt(MODULE_ORDER.length, customAll),
    positive: fmt(basePos, customPos),
    negative: fmt(baseNeg, customNeg),
  };
}

// ---------- 基础小工具 ----------

function arr(v) {
  return Array.isArray(v) ? v : [];
}

function esc(v) {
  return escapeHtml(v);
}

function obj(v) {
  return v && typeof v === 'object' ? v : {};
}

function getAttr(el, name) {
  if (!el) return '';
  const direct = typeof el.getAttribute === 'function' ? el.getAttribute(name) : null;
  if (direct !== null && direct !== undefined) return String(direct);
  return '';
}

function toCamel(k) {
  return String(k).replace(/-([a-z])/g, (m, c) => c.toUpperCase());
}

function closestAttr(target, attr, root) {
  let cur = target || null;
  let guard = 0;
  while (cur && guard < 80) {
    guard += 1;
    if (cur.getAttribute && cur.getAttribute(attr) !== null && cur.getAttribute(attr) !== undefined) return cur;
    if (cur === root) break;
    cur = cur.parentElement || null;
  }
  return null;
}

function slugify(text, fallback = 'custom') {
  const s = String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24);
  return s || fallback;
}

function uniqueId(base, set) {
  if (!set || !set.has(base)) return base;
  for (let n = 2; n < 999; n += 1) {
    const cand = `${base}_${n}`;
    if (!set.has(cand)) return cand;
  }
  return `${base}_${Date.now().toString(36)}`;
}

function nextNumericId(prefix, start, set, width = 2) {
  for (let n = start; n < 999; n += 1) {
    const cand = `${prefix}${String(n).padStart(width, '0')}`;
    if (!set.has(cand)) return cand;
  }
  return `${prefix}${String(start).padStart(width, '0')}`;
}

function stripMeta(source) {
  const out = {};
  for (const [k, v] of Object.entries(obj(source))) {
    if (k.startsWith('_') || k === 'inlineLocation') continue;
    out[k] = v;
  }
  return out;
}

function firstChars(text, n = 14) {
  const s = Array.from(String(text || '').trim());
  return s.length > n ? `${s.slice(0, n).join('')}…` : s.join('');
}

function byteSize(text) {
  try {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(String(text)).length;
  } catch { /* 忽略 */ }
  try {
    return unescape(encodeURIComponent(String(text))).length;
  } catch {
    return String(text).length;
  }
}

function isCustom(item) {
  return Boolean(item && (item._source === 'custom' || item._packId));
}

function packOff(packs, packId) {
  return Boolean(packId && packs && packs[packId] && packs[packId].enabled === false);
}

function markItem(raw, disSet, packs, packId) {
  const x = obj(raw);
  const pid = String(packId || x._packId || '');
  const src = x._source || (pid ? 'custom' : 'official');
  const disabled = x._disabled === true || (x.id !== undefined && disSet.has(x.id)) || packOff(packs, pid);
  return { ...x, _packId: pid, _source: src, _disabled: disabled };
}

function pp(x) {
  return x === null || x === undefined ? '' : String(x);
}

// ---------- runtimeData 兜底（没有 getWorkshopLexicon 时尽力构造只读视图） ----------

export function shimFromRuntime(runtimeData) {
  const rt = obj(runtimeData);
  const pool = obj(rt.singleTurnPool);
  const fs = obj(rt.furnaceAndSlots);
  const story = obj(rt.storyLexicon);
  const daily = {
    modules: arr(rt.modules || pool.modules),
    cards: arr(pool.cards),
    slotTemplates: arr(pool.slotTemplates || fs.slotTemplates),
    slotBanks: obj(fs.slotBanks || pool.slotBanks),
    furnace: obj(fs.furnace || pool.furnace),
    contrastFormulas: arr(pool.contrastFormulas || fs.contrastFormulas),
    foreshadowings: arr(pool.foreshadowings || fs.foreshadowings),
    negativeConstraints: arr(pool.negativeConstraints || fs.negativeConstraints),
    dailyVectors: arr(pool.dailyVectors || rt.dailyVectors || pool.gravityDimensions || rt.gravityDimensions || rt.vectors),
  };
  return { daily, story: { ...story, storyArc: undefined } };
}

// ---------- 数据准备（合并视图 + 包增量 + 屏蔽/覆盖标记） ----------

export function prepareData(rawLex, gs) {
  const { daily: d0, story: s0 } = normalizeLexCtx(rawLex);
  const w = obj(obj(gs).workshop);
  const packs = packsToMap(w.packs);
  const disD = new Set(arr(obj(w.disabledIds).daily).map(String));
  const disS = new Set(arr(obj(w.disabledIds).storyArc).map(String));
  const overrideD = new Set(Object.keys(obj(obj(w.officialOverrides).daily)).map((k) => k.includes(':') ? k.slice(k.lastIndexOf(':') + 1) : k));
  const overrideS = new Set(Object.keys(obj(obj(w.officialOverrides).storyArc)).map((k) => k.includes(':') ? k.slice(k.lastIndexOf(':') + 1) : k));
  const packIds = Object.keys(packs);
  const packEntries = (pick) => {
    const out = [];
    for (const pid of packIds) {
      const pack = packs[pid];
      if (!pack || typeof pack !== 'object') continue;
      for (const x of arr(pick(pack))) if (x && typeof x === 'object' && x.id) out.push({ item: x, packId: pid });
    }
    return out;
  };

  // ---- 日常大类 & 卡片 ----
  const modules = arr(d0.modules).map((m) => {
    const mm = markItem(m, disD, packs, m._packId);
    mm.cards = arr(m.cards).map((c) => markItem({ ...c, moduleId: c.moduleId || m.id }, disD, packs, c._packId || m._packId));
    return mm;
  });
  const modMap = new Map(modules.map((m) => [m.id, m]));
  for (const { item, packId } of packEntries((p) => p.daily && p.daily.customModules)) {
    if (modMap.has(item.id)) continue;
    const nm = { ...markItem(item, disD, packs, packId), cards: [] };
    modules.push(nm);
    modMap.set(item.id, nm);
  }
  for (const { item, packId } of packEntries((p) => p.daily && p.daily.cards)) {
    const m = modMap.get(item.moduleId);
    if (!m) continue;
    if (m.cards.some((c) => c.id === item.id)) continue;
    const card = { ...markItem(item, disD, packs, packId), moduleId: m.id };
    m.cards.push(card);
    if (m._source === 'custom' && m._packId === packId) { /* 保持 */ }
  }
  const cards = [];
  for (const m of modules) {
    for (const c of m.cards) {
      cards.push({ ...c, moduleId: m.id, _moduleId: m.id, _moduleName: m.name || m.id, _domains: arr(m.domains).length ? arr(m.domains) : (m.domain ? [m.domain] : []) });
    }
  }

  // ---- 日常各轨 ----
  const listWithPack = (mergedList, packPick, kind) => {
    const out = arr(mergedList).map((x) => markItem(x, disD, packs, x._packId));
    const seen = new Set(out.map((x) => x.id));
    for (const { item, packId } of packEntries(packPick)) {
      if (seen.has(item.id)) continue;
      out.push(markItem(item, disD, packs, packId));
      seen.add(item.id);
    }
    return out;
  };
  const slotTemplates = listWithPack(d0.slotTemplates || d0.slots, (p) => p.daily && p.daily.slots, 'slot');
  const contrastFormulas = listWithPack(d0.contrastFormulas, (p) => p.daily && p.daily.contrasts, 'contrast');
  const foreshadowings = listWithPack(d0.foreshadowings, (p) => p.daily && p.daily.foreshadowings, 'foreshadowing');
  const negativeConstraints = listWithPack(d0.negativeConstraints, (p) => p.daily && p.daily.negatives, 'negative');
  // full 合并视图（getWorkshopLexicon）把日常镜头向量放在 gravityDimensions / vectors 下；旧 runtimeData 兜底用 dailyVectors。
  // 不再用 /^F\d{2}$/ 硬过滤，避免 F100+ 或自定义 ID 自建镜头在列表与计数中消失。
  const dailyVectors = listWithPack(d0.dailyVectors || d0.gravityDimensions || d0.vectors, (p) => p.daily && p.daily.vectors, 'dailyVector');

  // ---- 熔炉 ----
  const furnaceObj = {};
  const rawFurnace = obj(d0.furnace || obj(d0.furnaceAndSlots).furnace);
  for (const [k, g] of Object.entries(rawFurnace)) {
    if (!g || typeof g !== 'object') continue;
    furnaceObj[k] = markItem({ ...g, id: g.id || k }, disD, packs, g._packId);
  }
  for (const { item, packId } of packEntries((p) => p.daily && p.daily.furnaces)) {
    if (furnaceObj[item.id]) continue;
    furnaceObj[item.id] = markItem(item, disD, packs, packId);
  }
  const knownFurnace = new Set([...OFFICIAL_FURNACE_IDS, ...Object.keys(furnaceObj)]);
  for (const id of disD) {
    if (furnaceObj[id] || !knownFurnace.has(id)) continue;
    if (/^(card|slot|slotTable|furnace|contrast|foreshadowing|negative|vector|module):/.test(id)) continue;
    furnaceObj[id] = { id, name: `已屏蔽熔炉组（${id}）`, action: [], image: [], actionGroups: [], imageGroups: [], domains: [], _source: 'official', _packId: '', _disabled: true, _ghost: true, _ghostLabel: id };
  }
  const furnaceList = Object.values(furnaceObj);

  // ---- 槽位词表 ----
  const slotTables = collectAllSlotTables({ daily: d0, story: s0 }, gs).map((t) => {
    // 完整合并视图仍保留被屏蔽词表的内容（registry 不返回 _disabled 元信息）；这里按
    // disabledIds 的 `slotTable:<名>` / 裸名 标为幽灵表，保证画布可显示「已屏蔽」并可恢复。
    const blocked = disD.has(t.name) || disD.has(`slotTable:${t.name}`);
    return blocked ? { ...t, _ghost: true, _disabled: true, _ghostLabel: t.name, _ghostWords: t.words } : t;
  });
  const slotBanks = obj(d0.slotBanks || obj(d0.furnaceAndSlots).slotBanks);

  // ---- 故事链：题材 & 题材卡 ----
  const themes = arr(s0.modules || s0.themes).map((t) => {
    const base = markItem(t, disS, packs, t._packId);
    const phases = {};
    for (const p of P1_P4) {
      phases[p] = arr(t.phases && t.phases[p]).map((c) => {
        const cm = { ...c, moduleId: t.id, phase: p, _source: c._source || (base._source === 'custom' ? 'custom' : 'official'), _packId: c._packId || base._packId || '', _disabled: c._disabled === true || base._disabled || disS.has(c.id), _themeId: t.id, _themeName: t.name || t.id, _themeDomains: arr(t.domains), _inlineLocation: inlineLocationForCard(packs, c.id) };
        return cm;
      });
    }
    return { ...base, phases, count: Object.values(phases).reduce((n, list) => n + list.length, 0) };
  });
  const themeMap = new Map(themes.map((t) => [t.id, t]));
  for (const { item, packId } of packEntries((p) => p.storyArc && p.storyArc.customThemes)) {
    if (themeMap.has(item.id)) continue;
    const base = markItem(item, disS, packs, packId);
    const phases = {};
    for (const p of P1_P4) {
      phases[p] = arr(item.phases && item.phases[p]).map((c) => ({ ...c, moduleId: item.id, phase: p, _source: 'custom', _packId: packId, _disabled: base._disabled || c._disabled === true, _themeId: item.id, _themeName: item.name || item.id, _themeDomains: arr(item.domains), _inlineLocation: 'inline' }));
    }
    const nt = { ...base, phases, count: Object.values(phases).reduce((n, list) => n + list.length, 0) };
    themes.push(nt);
    themeMap.set(nt.id, nt);
  }
  for (const { item, packId } of packEntries((p) => p.storyArc && p.storyArc.themeCards)) {
    const theme = themeMap.get(item.moduleId);
    if (!theme) continue;
    const phase = P1_P4.includes(item.phase) ? item.phase : 'P1';
    if (P1_P4.some((p) => theme.phases[p].some((c) => c.id === item.id))) continue;
    theme.phases[phase].push({ ...item, moduleId: theme.id, phase, _source: 'custom', _packId: packId, _disabled: theme._disabled || false, _themeId: theme.id, _themeName: theme.name || theme.id, _themeDomains: arr(theme.domains), _inlineLocation: '' });
    theme.count += 1;
  }

  // ---- 故事链：镜头维度 & 词条 ----
  const packVecEntries = packEntries((p) => p.storyArc && p.storyArc.vectors);
  const packVecIds = new Set(packVecEntries.map((x) => x.item.id));
  const dimensions = arr(s0.dimensions).map((d) => {
    const base = markItem(d, disS, packs, d._packId);
    const vectors = arr(d.vectors).map((v) => {
      const vv = { ...v, dimensionId: d.id, _source: v._source || (packVecIds.has(v.id) ? 'custom' : 'official'), _packId: v._packId || base._packId || '', _disabled: v._disabled === true || base._disabled || disS.has(v.id), _dimensionId: d.id };
      return vv;
    });
    return { ...base, vectors, count: vectors.length };
  });
  const dimMap = new Map(dimensions.map((d) => [d.id, d]));
  for (const { item, packId } of packVecEntries) {
    if (item.dimensionId || item.dimId) {
      const did = item.dimensionId || item.dimId;
      const dim = dimMap.get(did);
      if (!dim) continue;
      if (dim.vectors.some((v) => v.id === item.id)) continue;
      dim.vectors.push({ id: item.id, text: item.text || '', dimensionId: did, _source: 'custom', _packId: packId, _disabled: dim._disabled || false, _dimensionId: did });
      dim.count = dim.vectors.length;
      continue;
    }
    if (dimMap.has(item.id)) continue;
    const base = markItem(item, disS, packs, packId);
    const vectors = arr(item.vectors).map((v) => ({ ...v, dimensionId: item.id, _source: 'custom', _packId: packId, _disabled: base._disabled || false, _dimensionId: item.id }));
    const nd = { ...base, vectors, count: vectors.length };
    dimensions.push(nd);
    dimMap.set(nd.id, nd);
  }

  // ---- 故事链：其余资产 ----
  const storyList = (mergedList, packPick) => {
    const out = arr(mergedList).map((x) => markItem(x, disS, packs, x._packId));
    const seen = new Set(out.map((x) => x.id));
    for (const { item, packId } of packEntries(packPick)) {
      if (seen.has(item.id)) continue;
      out.push(markItem(item, disS, packs, packId));
      seen.add(item.id);
    }
    return out;
  };
  const skeletons = storyList(s0.skeletons, (p) => p.storyArc && p.storyArc.skeletons);
  const blueprints = storyList(s0.blueprints, (p) => p.storyArc && p.storyArc.blueprints);
  const twists = storyList(s0.twists, (p) => p.storyArc && p.storyArc.twists);
  const endingTones = storyList(s0.endingTones, (p) => p.storyArc && p.storyArc.endingTones);
  const gravityRefs = storyList(s0.gravityReferences, (p) => p.storyArc && p.storyArc.gravityRefs);

  return {
    modules, cards, slotTemplates, slotTables, slotBanks, furnaceObj, furnaceList,
    contrastFormulas, foreshadowings, negativeConstraints, dailyVectors,
    themes, dimensions, skeletons, blueprints, twists, endingTones, gravityRefs,
    packs, disabledD: disD, disabledS: disS, overrideD, overrideS,
    disabledDaily: arr(obj(w.disabledIds).daily), disabledStory: arr(obj(w.disabledIds).storyArc),
  };
}

// ---------- 板块计数 ----------

export function countSection(data, track, sectionId) {
  const enabledOf = (list) => ({ enabled: list.filter((x) => !x._disabled && !x._ghost).length, total: list.filter((x) => !x._ghost).length });
  switch (sectionId) {
    case 'modules': return enabledOf(data.cards);
    case 'slots': return enabledOf(data.slotTemplates);
    case 'furnace': return enabledOf(data.furnaceList);
    case 'contrast': return enabledOf(data.contrastFormulas);
    case 'foreshadowing': return enabledOf(data.foreshadowings);
    case 'negative': return enabledOf(data.negativeConstraints);
    case 'vector': return enabledOf(data.dailyVectors);
    case 'themes': return enabledOf(data.themes);
    case 'dimensions': return enabledOf(data.dimensions);
    case 'skeletons': return enabledOf(data.skeletons);
    case 'blueprints': return enabledOf(data.blueprints);
    case 'twists': return enabledOf(data.twists);
    case 'endings': {
      const list = [...data.endingTones, ...data.gravityRefs];
      return enabledOf(list);
    }
    default: return { enabled: 0, total: 0 };
  }
}

// ---------- 卡片条目收集 / 过滤 / 分页（纯函数） ----------

function themePhaseCardEntries(themes, data) {
  const out = [];
  for (const t of themes) {
    for (const p of P1_P4) {
      for (const c of arr(t.phases[p])) {
        const item = { ...c, moduleId: t.id, phase: p, _themeId: t.id, _themeName: t.name || t.id, _themeDomains: arr(t.domains), _source: c._source || (t._source === 'custom' ? 'custom' : 'official'), _packId: c._packId || t._packId || '', _disabled: c._disabled === true || t._disabled === true };
        out.push({
          key: `storyThemeCard:${c.id}`, kind: 'storyThemeCard', item,
          title: t.name || t.id, icon: t.icon || '📖',
          themeId: t.id, themeName: t.name || t.id, phase: p,
          domains: arr(t.domains),
          searchText: [t.name, t.id, c.id, c.text, p].join(' ').toLowerCase(),
        });
      }
    }
  }
  return out;
}

function entryMeta(kind, item, data) {
  const scope = WRITE_MAP[kind]?.scope || 'daily';
  const id = item?.id;
  const overridden = item?._source === 'override' || (!isCustom(item) && id && (scope === 'daily' ? data.overrideD : data.overrideS).has(id));
  return { overridden };
}

export function collectBoardEntries(data, track, sectionId, state = {}) {
  const navFilter = state.navFilter || null;
  const phaseFilter = P1_P4.includes(state.phaseFilter) ? state.phaseFilter : '';
  const entries = [];
  const push = (kind, item, extra = {}) => {
    const meta = entryMeta(kind, item, data);
    entries.push({ key: `${kind}:${item.id || item.name || ''}`, kind, item, overridden: meta.overridden, ...extra });
  };
  const matchItem = (kind, item) => {
    if (!navFilter) return true;
    if (navFilter.type === 'item') return navFilter.kind === kind && navFilter.id === item.id;
    return true;
  };

  if (track === 'daily' && sectionId === 'modules') {
    const modFilter = navFilter && navFilter.type === 'module' ? navFilter.value : '';
    for (const m of data.modules) {
      if (modFilter && m.id !== modFilter) continue;
      for (const c of m.cards) {
        push('dailyCard', c, {
          moduleId: m.id, moduleName: m.name || m.id,
          polarity: normalizePolarity(c.polarity !== undefined ? c.polarity : m.polarity, 'positive'),
          audience: normalizeAudience(c.audience !== undefined ? c.audience : m.audience, 'need_duo'),
          domains: arr(c._domains).length ? c._domains : (arr(m.domains).length ? m.domains : (m.domain ? [m.domain] : [])),
          title: c.title || firstChars(c.text, 16), icon: m.icon || '🃏',
          searchText: [c.id, c.title, c.text, c.mood, ...(arr(c.subtags)), ...(arr(c.motifs)), m.name, m.id].join(' ').toLowerCase(),
        });
      }
    }
  } else if (track === 'daily' && sectionId === 'slots') {
    const tableFilter = navFilter && navFilter.type === 'slotTable' ? navFilter.value : '';
    const tableEntries = data.slotTables || [];
    for (const t of data.slotTemplates) {
      if (tableFilter) {
        const tokens = [...String(t.template || '').matchAll(/\{\{\s*slot:([^{}]+?)\s*\}\}/g)].map((m) => m[1].trim());
        if (!tokens.includes(tableFilter)) continue;
      }
      push('slot', t, {
        domains: arr(t.domains), title: t.name || t.id, icon: '🧩',
        polarity: normalizePolarity(t.polarity, '*'),
        audience: normalizeAudience(t.audience, 'need_duo'),
        searchText: [t.id, t.name, t.template, t.sentence, ...(arr(t.domains))].join(' ').toLowerCase(),
      });
    }
    // 幽灵词表卡：仅当词表在 disabledIds 中以 slotTable:名 记录、但合并视图缺失内容时出现（兼容兜底）
    for (const tb of tableEntries) {
      if (!tb._ghost) continue;
      if (tableFilter && tb.name !== tableFilter) continue;
      const ghost = { id: tb.name, name: tb.name, words: [], _ghost: true, _disabled: true, _source: 'official', _packId: '' };
      push('slotTable', ghost, { domains: [], title: `词表「${tb.name}」`, icon: '🧩', searchText: `词表 ${tb.name} 已屏蔽 幽灵`.toLowerCase() });
    }
  } else if (track === 'daily' && sectionId === 'furnace') {
    const groupFilter = navFilter && navFilter.type === 'furnace' ? navFilter.value : '';
    for (const g of data.furnaceList) {
      if (groupFilter && g.id !== groupFilter) continue;
      push('furnace', g, {
        domains: arr(g.domains), title: g.name || g.id, icon: '🔥',
        polarity: normalizePolarity(g.polarity, '*'),
        audience: normalizeAudience(g.audience, 'need_duo'),
        searchText: [g.id, g.name, ...arr(g.action), ...arr(g.image), ...arr(g.domains)].join(' ').toLowerCase(),
      });
    }
  } else if (track === 'daily' && (sectionId === 'contrast' || sectionId === 'foreshadowing' || sectionId === 'negative' || sectionId === 'vector')) {
    const kind = sectionId === 'vector' ? 'dailyVector' : sectionId;
    const list = sectionId === 'contrast' ? data.contrastFormulas : sectionId === 'foreshadowing' ? data.foreshadowings : sectionId === 'negative' ? data.negativeConstraints : data.dailyVectors;
    for (const item of list) {
      if (!matchItem(kind, item)) continue;
      let search = '';
      let title = '';
      if (sectionId === 'contrast') { title = item.title || `${item.container || ''} × ${item.payload || ''}`; search = [item.id, item.title, item.container, item.payload, item.cue, ...(arr(item.tags)), ...(arr(item.domains))].join(' '); }
      else if (sectionId === 'foreshadowing') { title = item.name || item.id; search = [item.id, item.name, item.stage1, item.stage2, item.branches?.warm, item.branches?.comedic, item.branches?.suspense, item.branches?.ferment, item.branches?.stalemate, item.branches?.erupt, ...(arr(item.domains))].join(' '); }
      else if (sectionId === 'negative') { title = item.label || item.id; search = [item.id, item.label, item.symptomPrompt, item.constraintText, ...(arr(item.domains))].join(' '); }
      else { title = `${item.id} · ${item.name || ''}`; search = [item.id, item.name, item.guide].join(' '); }
      push(kind, item, {
        domains: arr(item.domains), title, icon: sectionId === 'contrast' ? '💥' : sectionId === 'foreshadowing' ? '🧵' : sectionId === 'negative' ? '✂️' : '🎚️',
        polarity: normalizePolarity(item.polarity, '*'),
        audience: normalizeAudience(item.audience, 'need_duo'),
        searchText: search.toLowerCase(),
      });
    }
  } else if (track === 'story' && sectionId === 'themes') {
    const themeFilter = navFilter && navFilter.type === 'theme' ? navFilter.value : '';
    const themesToUse = themeFilter ? data.themes.filter((t) => t.id === themeFilter) : data.themes;
    if (phaseFilter) {
      for (const e of themePhaseCardEntries(themesToUse, data)) {
        if (e.phase !== phaseFilter) continue;
        entries.push({ ...e, key: `storyThemeCard:${e.item.id}`, overridden: entryMeta('storyThemeCard', e.item, data).overridden });
      }
    } else if (navFilter && navFilter.type === 'item' && navFilter.kind === 'storyTheme') {
      for (const t of data.themes) {
        if (t.id !== navFilter.id) continue;
        push('storyTheme', t, {
          domains: arr(t.domains), title: t.name || t.id, icon: t.icon || '📖',
          searchText: [t.id, t.name, t.description, t.familyName, ...(arr(t.domains))].join(' ').toLowerCase(),
        });
      }
    } else {
      for (const t of themesToUse) {
        push('storyTheme', t, {
          domains: arr(t.domains), title: t.name || t.id, icon: t.icon || '📖',
          searchText: [t.id, t.name, t.description, t.familyName, ...(arr(t.domains)), ...P1_P4.flatMap((p) => arr(t.phases?.[p]).map((c) => c.text))].join(' ').toLowerCase(),
        });
      }
    }
  } else if (track === 'story' && sectionId === 'dimensions') {
    const itemFilter = navFilter && navFilter.type === 'item' && navFilter.kind === 'storyDimension' ? navFilter.id : '';
    for (const d of data.dimensions) {
      if (itemFilter && d.id !== itemFilter) continue;
      push('storyDimension', d, {
        domains: [], title: `${d.id} · ${d.name || '镜头维度'}`, icon: '🎥',
        searchText: [d.id, d.name, ...arr(d.phaseAffinity), ...arr(d.conflictTags), ...arr(d.vectors).map((v) => v.text)].join(' ').toLowerCase(),
      });
    }
  } else if (track === 'story' && sectionId === 'skeletons') {
    for (const item of data.skeletons) {
      if (!matchItem('skeleton', item)) continue;
      push('skeleton', item, {
        domains: [], title: item.name || item.id, icon: '🦴',
        searchText: [item.id, item.name, item.title, item.rhythm, ...arr(item.beats).flatMap((b) => [b.title, b.structuralTask])].join(' ').toLowerCase(),
      });
    }
  } else if (track === 'story' && sectionId === 'blueprints') {
    for (const item of data.blueprints) {
      if (!matchItem('blueprint', item)) continue;
      push('blueprint', item, {
        domains: [], title: item.name || item.id, icon: '🗺️',
        searchText: [item.id, item.name, item.skeletonId, ...arr(item.themes).map((t) => t.id)].join(' ').toLowerCase(),
      });
    }
  } else if (track === 'story' && sectionId === 'twists') {
    for (const item of data.twists) {
      if (!matchItem('twist', item)) continue;
      push('twist', item, {
        domains: [], title: item.name || item.id, icon: '🎴',
        searchText: [item.id, item.name, item.lifecycle, item.seedCue, item.revealCue].join(' ').toLowerCase(),
      });
    }
  } else if (track === 'story' && sectionId === 'endings') {
    for (const item of data.endingTones) {
      if (navFilter && navFilter.type === 'item' && !(navFilter.kind === 'endingTone' && navFilter.id === item.id)) continue;
      push('endingTone', item, { domains: [], title: item.name || item.id, icon: item.icon || '🌙', searchText: [item.id, item.name, item.cue].join(' ').toLowerCase() });
    }
    for (const item of data.gravityRefs) {
      if (navFilter && navFilter.type === 'item' && !(navFilter.kind === 'gravityRef' && navFilter.id === item.id)) continue;
      push('gravityRef', item, { domains: [], title: `${item.groupName || '主轴参考'} · ${firstChars(item.text, 10)}`, icon: '🧭', searchText: [item.id, item.group, item.groupName, item.text].join(' ').toLowerCase() });
    }
  }
  return entries;
}

export function filterBoardEntries(entries, { filter = 'all', search = '' } = {}) {
  const q = String(search || '').trim().toLowerCase();
  return arr(entries).filter((e) => {
    const item = e.item || {};
    const custom = isCustom(item);
    const disabled = item._disabled === true || item._ghost === true;
    if (filter === 'custom' && !custom) return false;
    if (filter === 'modified' && !e.overridden) return false;
    if (filter === 'disabled' && !disabled) return false;
    if (q && !String(e.searchText || '').includes(q)) return false;
    return true;
  });
}

export function paginateEntries(entries, visibleCount = PAGE_SIZE) {
  const list = arr(entries);
  const count = Math.max(PAGE_SIZE, Number(visibleCount) || PAGE_SIZE);
  return { visible: list.slice(0, count), total: list.length, hasMore: list.length > count, remaining: Math.max(0, list.length - count) };
}

/**
 * 跨全工坊纯检索：忽略当前大类/阶段筛选，搜索日常与故事链全部板块，
 * 并为每条命中标注真实来源轨、来源板块与大类名称（供 UI 徽标与确定性单测使用）。
 */
export function searchWorkshopEntries(data, query, opts = {}) {
  const q = String(query || '').trim();
  if (!q) return [];
  const filter = opts.filter || 'all';
  const out = [];
  for (const track of ['daily', 'story']) {
    for (const sec of SECTIONS[track]) {
      let entries = collectBoardEntries(data, track, sec.id, {});
      if (track === 'story' && sec.id === 'themes') {
        const cards = themePhaseCardEntries(data.themes, data).map((e) => ({ ...e, overridden: entryMeta('storyThemeCard', e.item, data).overridden }));
        entries = [...entries, ...cards];
      }
      const hits = filterBoardEntries(entries, { filter, search: q });
      const sourceLabel = `${track === 'daily' ? '日常' : '故事链'} · ${CAPSULE_LABELS[sec.id] || sec.label}`;
      for (const e of hits) {
        const moduleName = e.moduleName || e.themeName || e.item?.name || e.item?.title || '';
        out.push({
          ...e,
          _sourceTrack: track,
          _sourceSection: sec.id,
          _sourceLabel: sourceLabel,
          _sourceIcon: sec.icon || '📇',
          _sourceModuleName: moduleName,
          _sourceKey: `${track}/${sec.id}`,
        });
      }
    }
  }
  return out;
}

// ---------- 试演 payload 构造 ----------

export function isArmableTrial(kind) {
  return Boolean(DAILY_TRACK_BY_KIND[kind]) || kind === 'storyThemeCard' || kind === 'twist';
}

/** 伏笔试演模式：'plant'（埋笔：stage1 / L1 / foreshadowPlanted，默认）或 'recover'（回收：l2 分支 / L2 / foreshadow）。 */
export function normalizeForeshadowMode(mode) {
  return mode === 'recover' ? 'recover' : 'plant';
}

/**
 * 伏笔试演结果合并：只读实时预览（onTrial → runDailyTrial，返回真实总令）优先提供 prompt，
 * 挂起（onArmTrial → buildDailyTrialCue）提供 armed/message；任一失败时把 canEnable 保留给「一键开启」。
 */
export function mergeForeshadowTrialResults(previewRes, armRes) {
  const pv = previewRes && typeof previewRes === 'object' ? previewRes : null;
  const am = armRes && typeof armRes === 'object' ? armRes : null;
  if (!pv && !am) return { ok: false, message: '试演已挂起（主程序尚未接入试演回调）', canEnable: null, armFailed: false, previewOnly: true };
  if (pv && pv.ok === false && pv.canEnable) {
    return { ...pv, prompt: pv.prompt || pv.fullText || '', armFailed: false, previewOnly: true };
  }
  const pvOk = !pv || pv.ok !== false;
  const amOk = !am || am.ok !== false;
  const armFailed = Boolean(am && am.ok === false);
  let message;
  if (!pvOk && pv) message = pv.message || '试演预览未通过';
  else if (armFailed && am) message = am.message || '挂起失败';
  else if (am) message = am.message || '已挂起，等待下一轮生效';
  else message = (pv && pv.message) || '试演预览已生成';
  return {
    ok: pvOk && amOk,
    armed: am ? am.armed : undefined,
    message,
    prompt: (pv && (pv.prompt || pv.fullText)) || (am && (am.prompt || am.fullText)) || '',
    summary: (am && am.summary) || (pv && pv.summary) || '',
    error: (am && am.error) || (pv && pv.error) || '',
    canEnable: (pv && pv.canEnable) || (am && am.canEnable) || null,
    armFailed,
    previewOnly: !am,
  };
}

export function buildTrialPayload(kind, item, opts = {}) {
  if (!item || typeof item !== 'object') return null;
  if (DAILY_TRACK_BY_KIND[kind]) {
    const track = DAILY_TRACK_BY_KIND[kind];
    const payload = { scope: 'daily', track, item };
    // 伏笔：payload 里写清是「试演埋笔（stage1 / L1 / foreshadowPlanted）」还是「试演回收（分支 / L2 / foreshadow）」。
    if (track === 'foreshadowing') payload.foreshadowMode = normalizeForeshadowMode(opts.foreshadowMode);
    return payload;
  }
  if (STORY_TRIAL_KIND[kind]) {
    let trialItem = item;
    if (kind === 'storyThemeCard') trialItem = { ...item, moduleId: item.moduleId || opts.themeId || item.themeId || '', phase: P1_P4.includes(item.phase) ? item.phase : 'P1' };
    if (kind === 'storyVector') trialItem = opts.dimension ? { ...opts.dimension, vectors: [item] } : item;
    return { scope: 'storyArc', kind: STORY_TRIAL_KIND[kind], item: trialItem };
  }
  return null;
}

// ---------- workshop 写动作（纯函数：修改 gs.workshop 并返回结果） ----------

// gs.workshop.packs 的规范形状是数组（每项带 packId；见 workshopModel.normalizeWorkshop）。
// 视图内部统一用「packId -> pack」的映射读写，落盘前再写回数组，避免破坏 registry/validator 的约定。
function packsToMap(raw) {
  const map = {};
  if (Array.isArray(raw)) {
    for (const p of raw) {
      if (!p || typeof p !== 'object') continue;
      const id = String(p.packId || p.id || '');
      if (!id) continue;
      map[id] = { ...p, packId: id };
    }
  } else if (raw && typeof raw === 'object') {
    for (const [k, p] of Object.entries(raw)) {
      if (!p || typeof p !== 'object') continue;
      const id = String(p.packId || p.id || k || '');
      if (!id) continue;
      map[id] = { ...p, packId: id };
    }
  }
  return map;
}

function packsToArray(map) {
  const list = Object.values(map || {}).filter((p) => p && typeof p === 'object').map((p) => ({ ...p, packId: String(p.packId || p.id || '') })).filter((p) => p.packId);
  return list.sort((a, b) => {
    const al = a.packId === LOCAL_USER_PACK_ID ? 0 : 1;
    const bl = b.packId === LOCAL_USER_PACK_ID ? 0 : 1;
    return al - bl;
  });
}

function ensureWorkshop(gs) {
  if (!gs || typeof gs !== 'object') return null;
  if (!gs.workshop || typeof gs.workshop !== 'object') gs.workshop = {};
  const w = gs.workshop;
  if (!w.packs || typeof w.packs !== 'object') w.packs = {};
  w.packs = packsToMap(w.packs);
  if (!w.officialOverrides || typeof w.officialOverrides !== 'object') w.officialOverrides = {};
  if (!w.officialOverrides.daily || typeof w.officialOverrides.daily !== 'object') w.officialOverrides.daily = {};
  if (!w.officialOverrides.storyArc || typeof w.officialOverrides.storyArc !== 'object') w.officialOverrides.storyArc = {};
  if (!w.disabledIds || typeof w.disabledIds !== 'object') w.disabledIds = {};
  if (!Array.isArray(w.disabledIds.daily)) w.disabledIds.daily = [];
  if (!Array.isArray(w.disabledIds.storyArc)) w.disabledIds.storyArc = [];
  return w;
}

function ensureLocalPack(w) {
  if (!w.packs[LOCAL_USER_PACK_ID] || typeof w.packs[LOCAL_USER_PACK_ID] !== 'object') {
    let pack = null;
    try { pack = createDefaultLocalPack(); } catch { pack = null; }
    if (!pack || typeof pack !== 'object') {
      pack = {
        schema: 'fate_weave_pack_v1', packId: LOCAL_USER_PACK_ID, name: '我的本地创作', version: '1.0.0', isBuiltinLocal: true, enabled: true,
        daily: { customModules: [], cards: [], slotTables: {}, slots: [], furnaces: [], contrasts: [], foreshadowings: [], negatives: [], vectors: [] },
        storyArc: { customThemes: [], themeCards: [], vectors: [], skeletons: [], blueprints: [], twists: [], endingTones: [], gravityRefs: [] },
      };
    }
    w.packs[LOCAL_USER_PACK_ID] = pack;
  }
  ensurePackShape(w.packs[LOCAL_USER_PACK_ID]);
  return w.packs[LOCAL_USER_PACK_ID];
}

function ensurePackShape(pack) {
  if (!pack || typeof pack !== 'object') return pack;
  if (!pack.daily || typeof pack.daily !== 'object') pack.daily = {};
  if (!pack.storyArc || typeof pack.storyArc !== 'object') pack.storyArc = {};
  for (const k of DAILY_PACK_KEYS) {
    if (k === 'slotTables') { if (!pack.daily[k] || typeof pack.daily[k] !== 'object') pack.daily[k] = {}; }
    else if (!Array.isArray(pack.daily[k])) pack.daily[k] = [];
  }
  for (const k of STORY_PACK_KEYS) if (!Array.isArray(pack.storyArc[k])) pack.storyArc[k] = [];
  return pack;
}

function keyOf(kind, id) {
  if (kind === 'slotTable') return `slotTable:${id}`;
  const wm = WRITE_MAP[kind];
  return wm ? `${wm.bucket}:${id}` : `${kind}:${id}`;
}

function overrideKeyVariants(kind, id) {
  const wm = WRITE_MAP[kind];
  if (!wm) return [];
  const buckets = new Set([wm.bucket]);
  if (kind === 'dailyCard') buckets.add('cards');
  if (kind === 'slot') { buckets.add('slots'); buckets.add('slotTemplate'); }
  if (kind === 'furnace') buckets.add('furnaces');
  if (kind === 'contrast') buckets.add('contrasts');
  if (kind === 'foreshadowing') buckets.add('foreshadowings');
  if (kind === 'negative') { buckets.add('negatives'); buckets.add('negativeConstraint'); }
  if (kind === 'dailyVector' || kind === 'storyVector' || kind === 'storyDimension') { buckets.add('vectors'); }
  if (kind === 'storyTheme') { buckets.add('themes'); buckets.add('module'); buckets.add('modules'); }
  if (kind === 'storyThemeCard') { buckets.add('themeCards'); buckets.add('card'); buckets.add('cards'); }
  if (kind === 'skeleton') buckets.add('skeletons');
  if (kind === 'blueprint') buckets.add('blueprints');
  if (kind === 'twist') buckets.add('twists');
  if (kind === 'endingTone') { buckets.add('endingTones'); buckets.add('tone'); buckets.add('tones'); }
  if (kind === 'gravityRef') { buckets.add('gravityRefs'); buckets.add('gravityReference'); }
  if (kind === 'storyDimension') buckets.add('dimensions');
  const out = [];
  for (const b of buckets) out.push(`${b}:${id}`);
  out.push(id);
  return out;
}

function pushUnique(list, id) {
  if (!Array.isArray(list) || id === undefined || id === null || id === '') return;
  if (!list.includes(id)) list.push(id);
}

function findPackForItem(packs, packId) {
  if (packId && packs[packId]) return packs[packId];
  let hit = null;
  for (const pack of Object.values(packs || {})) {
    if (!pack || typeof pack !== 'object') continue;
    hit = pack;
    break;
  }
  return hit;
}

function findInPack(pack, kind, id) {
  if (!pack || !id) return null;
  const wm = WRITE_MAP[kind];
  if (!wm) return null;
  if (kind === 'slotTable') return null;
  const scopeObj = pack[wm.scope];
  if (!scopeObj) return null;
  const list = scopeObj[wm.packKey];
  if (Array.isArray(list)) {
    const idx = list.findIndex((x) => x && x.id === id);
    return idx >= 0 ? { list, idx, entry: list[idx], key: wm.packKey, scope: wm.scope } : null;
  }
  return null;
}

function findInAnyPack(packs, kind, id, preferPackId) {
  if (preferPackId && packs[preferPackId]) {
    const hit = findInPack(packs[preferPackId], kind, id);
    if (hit) return { ...hit, packId: preferPackId };
  }
  for (const [pid, pack] of Object.entries(packs || {})) {
    if (pid === preferPackId) continue;
    const hit = findInPack(pack, kind, id);
    if (hit) return { ...hit, packId: pid };
  }
  return null;
}

function removeIdFromDisabled(w, scope, id) {
  const list = w.disabledIds[scope];
  if (!Array.isArray(list)) return;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i] === id || list[i] === `slotTable:${id}`) list.splice(i, 1);
  }
}

/** 判断题材卡是否内联存储在自建题材的 phases 中（而非包级 themeCards）。 */
function inlineLocationForCard(packs, cardId) {
  if (!cardId) return '';
  let inline = false;
  for (const p of Object.values(packs || {})) {
    if (arr(p?.storyArc?.themeCards).some((c) => c && c.id === cardId)) return '';
    for (const t of arr(p?.storyArc?.customThemes)) {
      for (const ph of P1_P4) if (arr(t?.phases?.[ph]).some((c) => c && c.id === cardId)) inline = true;
    }
  }
  return inline ? 'inline' : '';
}

function collectPackItemIds(pack) {
  const ids = [];
  const push = (x) => { if (x && x.id) ids.push(x.id); };
  for (const k of ['customModules', 'cards', 'slots', 'furnaces', 'contrasts', 'foreshadowings', 'negatives', 'vectors']) arr(pack?.daily?.[k]).forEach(push);
  for (const k of ['customThemes', 'themeCards', 'vectors', 'skeletons', 'blueprints', 'twists', 'endingTones', 'gravityRefs']) arr(pack?.storyArc?.[k]).forEach(push);
  return ids;
}

function setPackItemText(pack, kind, id, patch) {
  const wm = WRITE_MAP[kind];
  if (!wm) return null;
  const arrList = pack?.[wm.scope]?.[wm.packKey];
  if (Array.isArray(arrList)) {
    const hit = arrList.find((x) => x && x.id === id);
    if (hit) { Object.assign(hit, patch); return hit; }
    return null;
  }
  return null;
}

/** 导入同 packId 的无损合并：保留旧包启用状态、镜头维权重，以及新包中没有的旧条目。 */
export function mergeImportedPack(oldPack, newPack) {
  const next = { ...obj(newPack) };
  if (!oldPack || typeof oldPack !== 'object') return next;
  if (oldPack.enabled === false) next.enabled = false;
  next.daily = { ...obj(next.daily) };
  next.storyArc = { ...obj(next.storyArc) };
  const mergeSection = (key, scope) => {
    const newList = arr(next[scope][key]);
    const oldList = arr(oldPack[scope]?.[key]);
    if (!oldList.length) return;
    const seen = new Set(newList.map((x) => x?.id).filter(Boolean));
    const merged = newList.map((x) => ({ ...x }));
    const oldById = new Map(oldList.filter((x) => x && x.id).map((x) => [x.id, x]));
    if (scope === 'daily' && key === 'vectors') {
      for (const v of merged) {
        const old = oldById.get(v.id);
        if (old && Number.isFinite(Number(old.weight))) v.weight = Number(old.weight);
      }
    }
    for (const old of oldList) {
      if (!old || !old.id || seen.has(old.id)) continue;
      merged.push({ ...old });
      seen.add(old.id);
    }
    next[scope][key] = merged;
  };
  for (const k of ['customModules', 'cards', 'slots', 'furnaces', 'contrasts', 'foreshadowings', 'negatives', 'vectors']) mergeSection(k, 'daily');
  for (const k of ['customThemes', 'themeCards', 'vectors', 'skeletons', 'blueprints', 'twists', 'endingTones', 'gravityRefs']) mergeSection(k, 'storyArc');
  // slotTables：新表优先，旧表独有保留
  const oldTables = obj(oldPack.daily?.slotTables);
  if (Object.keys(oldTables).length) {
    const newTables = { ...obj(next.daily.slotTables) };
    for (const [name, words] of Object.entries(oldTables)) if (!(name in newTables)) newTables[name] = words;
    next.daily.slotTables = newTables;
  }
  return next;
}

/**
 * 执行一个工作台写动作（就地修改 gs.workshop）。
 * 返回 { ok, message?, ... }；调用方负责 saveGlobalSettings / invalidateLexiconCache / onStateChanged / 重绘。
 */
export function applyWorkshopAction(gs, action) {
  if (!gs || typeof gs !== 'object' || !action || typeof action !== 'object') return { ok: false, message: '无效操作' };
  const w = ensureWorkshop(gs);
  if (!w) return { ok: false, message: '无法写入工作台设置' };
  try {
    return applyWorkshopActionInner(w, action);
  } finally {
    // 无论成功失败，都把 packs 还原为规范数组形状。
    w.packs = packsToArray(w.packs);
  }
}

function applyWorkshopActionInner(w, action) {
  const type = String(action.type || '');
  const kind = String(action.kind || '');

  try {
    switch (type) {
      case 'override': {
        const id = action.id;
        if (!id) return { ok: false, message: '缺少条目 ID，无法改写' };
        if (kind === 'slotTable') {
          w.officialOverrides.daily[`slotTable:${id}`] = Array.isArray(action.patch) ? action.patch.slice() : [];
          return { ok: true, message: '已写入官方词表覆盖' };
        }
        const wm = WRITE_MAP[kind];
        if (!wm) return { ok: false, message: `未知的改写类型：${kind}` };
        const map = w.officialOverrides[wm.scope];
        const key = `${wm.bucket}:${id}`;
        const patch = action.patch && typeof action.patch === 'object' ? { ...action.patch } : {};
        // 官方题材相位卡批量编辑：拆出特殊键（不写入 theme 覆盖本体）。
        if (kind === 'storyTheme') {
          const cardOverrides = Array.isArray(patch.__themeCardOverrides) ? patch.__themeCardOverrides : [];
          const newCards = Array.isArray(patch.__newThemeCards) ? patch.__newThemeCards : [];
          const removedCardIds = Array.isArray(patch.__removedThemeCardIds) ? patch.__removedThemeCardIds : [];
          delete patch.__themeCardOverrides;
          delete patch.__newThemeCards;
          delete patch.__removedThemeCardIds;
          for (const c of cardOverrides) {
            if (!c || !c.id) continue;
            const ck = `themeCard:${c.id}`;
            map[ck] = { ...(map[ck] && typeof map[ck] === 'object' ? map[ck] : {}), text: String(c.text || '') };
          }
          if (newCards.length) {
            const pack = ensureLocalPack(w);
            ensurePackShape(pack);
            for (const c of newCards) {
              if (!c || !c.id || !c.moduleId) continue;
              if (pack.storyArc.themeCards.some((x) => x && x.id === c.id)) continue;
              pack.storyArc.themeCards.push({ id: c.id, moduleId: c.moduleId, phase: P1_P4.includes(c.phase) ? c.phase : 'P1', text: String(c.text || '') });
            }
          }
          for (const cid of removedCardIds) if (cid) pushUnique(w.disabledIds.storyArc, String(cid));
        }
        // 同 key 的旧式别名键不清理；直接合并写入规范键。
        map[key] = { ...(map[key] && typeof map[key] === 'object' ? map[key] : {}), ...patch };
        return { ok: true, message: '已写入官方改写覆盖' };
      }
      case 'create': {
        const packId = action.packId || LOCAL_USER_PACK_ID;
        const pack = packId === LOCAL_USER_PACK_ID ? ensureLocalPack(w) : w.packs[packId];
        if (!pack) return { ok: false, message: `未找到目标扩展包：${packId}` };
        ensurePackShape(pack);
        const value = action.value && typeof action.value === 'object' ? { ...action.value } : null;
        if (!value) return { ok: false, message: '缺少要保存的内容' };
        if (kind === 'slotTable') {
          pack.daily.slotTables[value.name] = arr(value.words);
          return { ok: true, message: `词表「${value.name}」已保存` };
        }
        const wm = WRITE_MAP[kind];
        if (!wm) return { ok: false, message: `未知的新建类型：${kind}` };
        const list = kind === 'storyDimension' || kind === 'storyVector'
          ? pack.storyArc.vectors
          : pack[wm.scope][wm.packKey];
        // 编辑器保存失败后会在内存中保留已应用的草稿；重试/继续编辑后再次保存时
        // 只替换同 id 条目，避免在自建词库里留下重复项。
        const existingIndex = action.upsert === true ? list.findIndex((x) => x && x.id === value.id) : -1;
        if (existingIndex >= 0) list[existingIndex] = value;
        else list.push(value);
        if (kind === 'storyTheme') {
          // 新建自建题材时，确保默认 4 相位都存在
          const hit = pack.storyArc.customThemes.find((t) => t && t.id === value.id);
          if (hit) for (const p of P1_P4) if (!Array.isArray(hit.phases?.[p])) { hit.phases = obj(hit.phases); hit.phases[p] = []; }
        }
        return { ok: true, message: '已保存到自建词库' };
      }
      case 'update': {
        const item = obj(action.item);
        const id = item.id || action.id;
        const value = obj(action.value);
        if (!id) return { ok: false, message: '缺少条目 ID，无法保存' };
        const prefer = item._packId || action.packId || LOCAL_USER_PACK_ID;
        const packsAll = w.packs;
        if (kind === 'storyThemeCard') {
          // 内联在自建题材相位中 → 改 customThemes.phases；否则改包 themeCards（或追加）
          // 编辑器会带上 context.inlineLocation（'inline' | ''）；未带时保持旧探测逻辑。
          const ctxLoc = action.context && typeof action.context === 'object' ? action.context.inlineLocation : undefined;
          const explicit = ctxLoc === 'inline' ? true : (ctxLoc === '' || ctxLoc === 'pack' ? false : null);
          let inlineHit = null;
          if (explicit !== false) for (const [pid, pack] of Object.entries(packsAll)) {
            for (const t of arr(pack?.storyArc?.customThemes)) {
              for (const p of P1_P4) {
                const card = arr(t?.phases?.[p]).find((c) => c && c.id === id);
                if (card) { inlineHit = { pack, pid, card, theme: t, phaseKey: p }; break; }
              }
              if (inlineHit) break;
            }
            if (inlineHit) break;
          }
          if (inlineHit) {
            inlineHit.card.text = value.text;
            if (P1_P4.includes(value.phase)) inlineHit.card.phase = value.phase;
            return { ok: true, message: '已保存题材卡改写' };
          }
          const hit = findInAnyPack(packsAll, 'storyThemeCard', id, prefer);
          if (hit) {
            Object.assign(hit.entry, { text: value.text, moduleId: value.moduleId || hit.entry.moduleId, phase: P1_P4.includes(value.phase) ? value.phase : (hit.entry.phase || 'P1') });
            return { ok: true, message: '已保存题材卡改写' };
          }
          const pack = prefer === LOCAL_USER_PACK_ID ? ensureLocalPack(w) : packsAll[prefer];
          if (!pack) return { ok: false, message: '未找到所属扩展包' };
          ensurePackShape(pack);
          pack.storyArc.themeCards.push({ id, moduleId: value.moduleId || item.moduleId || '', phase: P1_P4.includes(value.phase) ? value.phase : 'P1', text: value.text || '' });
          return { ok: true, message: '已保存题材卡' };
        }
        if (kind === 'storyVector') {
          // 自建包 vectors 里的独立词条
          const hit = findInAnyPack(packsAll, 'storyVector', id, prefer);
          if (hit) { hit.entry.text = value.text; return { ok: true, message: '已保存镜头词条' }; }
          // 内联在自建题材相位里
          for (const pack of Object.values(packsAll)) {
            for (const t of arr(pack?.storyArc?.customThemes)) {
              for (const p of P1_P4) {
                const card = arr(t?.phases?.[p]).find((c) => c && c.id === id);
                if (card) { card.text = value.text; return { ok: true, message: '已保存镜头词条' }; }
              }
            }
          }
          return { ok: false, message: '未找到该自建镜头词条的来源，无法保存' };
        }
        if (kind === 'storyTheme') {
          const hit = findInAnyPack(packsAll, 'storyTheme', id, prefer);
          if (!hit) return { ok: false, message: '未找到该自建题材的来源，无法保存' };
          const old = hit.entry;
          const next = { ...old, ...value, id: old.id, phases: value.phases || old.phases };
          if (hit.list) hit.list[hit.idx] = next;
          return { ok: true, message: '已保存题材' };
        }
        if (kind === 'slotTable') return { ok: false, message: '请使用词表保存动作' };
        const hit = findInAnyPack(packsAll, kind, id, prefer);
        if (hit) {
          const old = hit.entry;
          hit.list[hit.idx] = { ...old, ...value, id: old.id };
          return { ok: true, message: '已保存' };
        }
        // 兜底：target pack 里不存在则新建
        const pack = prefer === LOCAL_USER_PACK_ID ? ensureLocalPack(w) : packsAll[prefer];
        if (!pack) return { ok: false, message: '未找到所属扩展包，无法保存' };
        ensurePackShape(pack);
        const wm = WRITE_MAP[kind];
        if (!wm) return { ok: false, message: `未知的保存类型：${kind}` };
        pack[wm.scope][wm.packKey].push({ ...value, id });
        return { ok: true, message: '已保存到自建词库' };
      }
      case 'restore': {
        const item = obj(action.item);
        const id = item.id || action.id || (kind === 'slotTable' ? (item.name || item._ghostLabel || '') : '');
        if (!id) return { ok: false, message: '缺少条目 ID' };
        if (kind === 'slotTable') {
          const key = `slotTable:${id}`;
          let removed = false;
          for (const map of [w.officialOverrides.daily]) {
            for (const k of [key, `slotBank:${id}`, `slotTables:${id}`, id]) if (k in map) { delete map[k]; removed = true; }
          }
          return { ok: removed, message: removed ? '已恢复官方词表原版' : '没有可恢复的官方改写' };
        }
        const wm = WRITE_MAP[kind];
        if (!wm) return { ok: false, message: `未知的恢复类型：${kind}` };
        const map = w.officialOverrides[wm.scope];
        let removed = false;
        for (const key of overrideKeyVariants(kind, id)) {
          if (Object.prototype.hasOwnProperty.call(map, key)) { delete map[key]; removed = true; }
        }
        // 官方题材恢复原版：一并清理其相位卡的覆盖（themeCard:ID）与挂载到该题材的自建追加卡。
        if (kind === 'storyTheme') {
          const srcItem = obj(action.item);
          for (const p of P1_P4) {
            for (const c of arr(srcItem?.phases?.[p])) {
              if (!c || !c.id) continue;
              const ck = `themeCard:${c.id}`;
              if (Object.prototype.hasOwnProperty.call(map, ck)) { delete map[ck]; removed = true; }
            }
          }
          for (const pack of Object.values(w.packs)) {
            const list = arr(pack?.storyArc?.themeCards);
            if (!list.length) continue;
            const kept = list.filter((c) => c && c.moduleId !== id);
            if (kept.length !== list.length) { pack.storyArc.themeCards = kept; removed = true; }
          }
        }
        return { ok: removed, message: removed ? '已恢复官方原版' : '没有可恢复的官方改写' };
      }
      case 'disable':
      case 'enable': {
        const item = obj(action.item);
        const wm = WRITE_MAP[kind] || (kind === 'slotTable' ? { scope: 'daily' } : null);
        if (!wm) return { ok: false, message: `未知的屏蔽类型：${kind}` };
        const scope = wm.scope;
        let id;
        if (kind === 'slotTable') id = `slotTable:${item.name || item.id}`;
        else id = item.id;
        if (!id) return { ok: false, message: '缺少条目 ID' };
        if (type === 'disable') {
          pushUnique(w.disabledIds[scope], id);
          if (kind === 'slotTable') pushUnique(w.disabledIds[scope], String(item.name || item.id));
          return { ok: true, message: '已屏蔽；可在「已屏蔽」筛选或恢复官方原版中找回' };
        }
        removeIdFromDisabled(w, scope, id);
        if (kind === 'slotTable') removeIdFromDisabled(w, scope, String(item.name || item.id));
        return { ok: true, message: '已恢复启用' };
      }
      case 'delete': {
        const item = obj(action.item);
        const id = item.id;
        const prefer = item._packId || action.packId || LOCAL_USER_PACK_ID;
        if (kind === 'slotTable') {
          const name = item.name || item.id;
          const pid = action.packId || item._packId || '';
          let removed = false;
          const targetId = pid && w.packs[pid] ? pid : LOCAL_USER_PACK_ID;
          const pack = targetId === LOCAL_USER_PACK_ID ? ensureLocalPack(w) : w.packs[targetId];
          if (pack && pack.daily?.slotTables && name in pack.daily.slotTables) { delete pack.daily.slotTables[name]; removed = true; }
          if (!removed) {
            for (const p of Object.values(w.packs)) if (p?.daily?.slotTables && name in p.daily.slotTables) { delete p.daily.slotTables[name]; removed = true; break; }
          }
          removeIdFromDisabled(w, 'daily', `slotTable:${name}`);
          delete w.officialOverrides.daily[`slotTable:${name}`];
          return { ok: removed, message: removed ? '已删除自建词表' : '未找到自建词表' };
        }
        if (!id) return { ok: false, message: '缺少条目 ID' };
        // 内联题材卡：从 customThemes 相位中移除
        if (kind === 'storyThemeCard') {
          for (const pack of Object.values(w.packs)) {
            for (const t of arr(pack?.storyArc?.customThemes)) {
              for (const p of P1_P4) {
                const list = arr(t?.phases?.[p]);
                const idx = list.findIndex((c) => c && c.id === id);
                if (idx >= 0) { list.splice(idx, 1); if (typeof t.count === 'number') t.count = Math.max(0, t.count - 1); return { ok: true, message: '已删除自建题材卡' }; }
              }
            }
          }
        }
        const hit = findInAnyPack(w.packs, kind, id, prefer);
        let removed = false;
        if (hit) {
          hit.list.splice(hit.idx, 1);
          removed = true;
        }
        if (kind === 'storyTheme') {
          // 级联删除引用该题材的包内 themeCards
          for (const pack of Object.values(w.packs)) {
            const list = arr(pack?.storyArc?.themeCards);
            if (!list.length) continue;
            pack.storyArc.themeCards = list.filter((c) => c && c.moduleId !== id);
          }
        }
        if (kind === 'dailyModule') {
          // 级联删除该大类下的自建日常卡，避免留下引用不存在大类的孤儿卡（校验器会阻断导出）。
          for (const pack of Object.values(w.packs)) {
            const list = arr(pack?.daily?.cards);
            if (!list.length) continue;
            pack.daily.cards = list.filter((c) => c && String(c.moduleId || '') !== String(id));
          }
        }
        if (removed) {
          removeIdFromDisabled(w, WRITE_MAP[kind]?.scope || 'daily', id);
          for (const map of [w.officialOverrides.daily, w.officialOverrides.storyArc]) {
            for (const key of overrideKeyVariants(kind, id)) if (key in map) delete map[key];
          }
        }
        return { ok: removed, message: removed ? '已删除自建条目' : '未找到自建条目' };
      }
      case 'copy': {
        // 由 view 传入 existingIds；此处兜底收集包内 ID
        const item = obj(action.item);
        const ctx2 = obj(action.context);
        const existing = new Set(arr(action.existingIds).map(String));
        for (const pack of Object.values(w.packs)) for (const id of collectPackItemIds(pack)) existing.add(id);
        if (item.id) existing.add(item.id);
        return copyItemToLocal(w, kind, item, ctx2, existing);
      }
      case 'saveSlotTable': {
        const name = String(action.name || '').trim();
        const words = arr(action.words).map((x) => String(x).trim()).filter(Boolean);
        if (!name) return { ok: false, message: '词表名不能为空' };
        if (!words.length) return { ok: false, message: '词表至少需要 1 条词条' };
        const source = String(action.source || 'new');
        if (source === 'official') {
          w.officialOverrides.daily[`slotTable:${name}`] = words;
          removeIdFromDisabled(w, 'daily', `slotTable:${name}`);
          return { ok: true, message: `官方词表「${name}」已覆盖保存` };
        }
        let packId = source === 'custom' || source === 'new' ? LOCAL_USER_PACK_ID : source;
        let pack = packId === LOCAL_USER_PACK_ID ? ensureLocalPack(w) : w.packs[packId];
        if (!pack) {
          packId = LOCAL_USER_PACK_ID;
          pack = ensureLocalPack(w);
        }
        ensurePackShape(pack);
        pack.daily.slotTables[name] = words;
        removeIdFromDisabled(w, 'daily', `slotTable:${name}`);
        return { ok: true, message: `词表「${name}」已保存` };
      }
      case 'deleteSlotTable': {
        const name = String(action.name || '').trim();
        if (!name) return { ok: false, message: '缺少词表名' };
        let removed = false;
        const pid = action.packId && w.packs[action.packId] ? action.packId : '';
        if (pid && w.packs[pid].daily?.slotTables && name in w.packs[pid].daily.slotTables) {
          delete w.packs[pid].daily.slotTables[name];
          removed = true;
        } else {
          for (const pack of Object.values(w.packs)) {
            if (pack?.daily?.slotTables && name in pack.daily.slotTables) { delete pack.daily.slotTables[name]; removed = true; break; }
          }
        }
        removeIdFromDisabled(w, 'daily', `slotTable:${name}`);
        delete w.officialOverrides.daily[`slotTable:${name}`];
        return { ok: removed, message: removed ? '已删除自建词表' : '未找到自建词表' };
      }
      case 'pack-toggle': {
        const packId = String(action.packId || '');
        const pack = w.packs[packId];
        if (!pack) return { ok: false, message: '未找到扩展包' };
        const next = action.enabled !== undefined ? Boolean(action.enabled) : pack.enabled === false;
        pack.enabled = next;
        return { ok: true, message: next ? '扩展包已启用' : '扩展包已停用（包内条目一并隐藏）', enabled: next, pack };
      }
      case 'pack-uninstall': {
        const packId = String(action.packId || '');
        if (packId === LOCAL_USER_PACK_ID) return { ok: false, message: '内置本地创作包不可卸载' };
        const pack = w.packs[packId];
        if (!pack) return { ok: false, message: '未找到扩展包' };
        const ids = new Set(collectPackItemIds(pack));
        for (const t of Object.keys(obj(pack.daily?.slotTables))) ids.add(`slotTable:${t}`);
        for (const id of ids) { removeIdFromDisabled(w, 'daily', id); removeIdFromDisabled(w, 'storyArc', id); }
        delete w.packs[packId];
        return { ok: true, message: `已卸载扩展包「${pack.name || packId}」` };
      }
      case 'pack-import': {
        const incoming = obj(action.pack);
        const packId = String(incoming.packId || action.packId || '');
        if (!packId) return { ok: false, message: '扩展包缺少 packId' };
        if (packId === LOCAL_USER_PACK_ID) {
          ensureLocalPack(w);
          const old = w.packs[LOCAL_USER_PACK_ID];
          const merged = mergeImportedPack(old, { ...incoming, packId: LOCAL_USER_PACK_ID, isBuiltinLocal: true, enabled: old.enabled !== false });
          const stored = { ...ensurePackShape(merged) };
          w.packs[LOCAL_USER_PACK_ID] = stored;
          return { ok: true, message: '已合并进本地创作包', packId, upgrade: true, pack: stored };
        }
        const old = w.packs[packId] && typeof w.packs[packId] === 'object' ? w.packs[packId] : null;
        const merged = ensurePackShape(mergeImportedPack(old, { ...incoming, packId }));
        w.packs[packId] = merged;
        return { ok: true, message: old ? `已无损升级扩展包「${merged.name || packId}」` : `已导入扩展包「${merged.name || packId}」`, packId, upgrade: Boolean(old), pack: merged };
      }
      default:
        return { ok: false, message: `未知操作：${type}` };
    }
  } catch (err) {
    return { ok: false, message: `保存失败：${err && err.message ? err.message : String(err)}` };
  }
}

function copyItemToLocal(w, kind, item, context, existing) {
  const pack = ensureLocalPack(w);
  const out = (value, message) => {
    // 保证 copy 后还能继续复制其它条目：把新 id 写回 existing（调用方传入的 Set 可能被复用）
    if (value && value.id && existing && typeof existing.add === 'function') existing.add(value.id);
    return { ok: true, message, created: value };
  };
  switch (kind) {
    case 'dailyModule': {
      const id = uniqueId(`cm_${slugify(item.name)}`, existing);
      const value = { id, name: `${item.name || '自定义大类'}（副本）`, icon: item.icon || '🧰', domains: arr(item.domains).length ? arr(item.domains).slice() : ['life'], description: item.description || '', safeRandom: item.safeRandom !== false, allowSolo: item.allowSolo === true, polarity: normalizePolarity(item.polarity, 'positive'), audience: normalizeAudience(item.audience, 'need_duo') };
      pack.daily.customModules.push(value);
      return out(value, '已复制为自建大类');
    }
    case 'dailyCard': {
      const id = uniqueId(`uc_${slugify(item.title || item.text, 'card')}`, existing);
      const base = stripMeta(item);
      const value = { ...base, id, title: `${item.title || firstChars(item.text, 10)}（副本）`, moduleId: item.moduleId || context.moduleId || '' };
      if (!value.moduleId) return { ok: false, message: '该卡缺少所属大类，无法复制到自建（请先编辑选择大类）' };
      pack.daily.cards.push(value);
      return out(value, '已复制为自建日常卡');
    }
    case 'slot': {
      const id = uniqueId(`sl_${slugify(item.name)}`, existing);
      const value = { id, name: `${item.name || '槽位模板'}（副本）`, template: item.template || item.text || '', domains: arr(item.domains).length ? arr(item.domains).slice() : ['life'], allowSolo: item.allowSolo === true, sentence: item.sentence || '', polarity: normalizePolarity(item.polarity, '*'), audience: normalizeAudience(item.audience, 'need_duo') };
      pack.daily.slots.push(value);
      return out(value, '已复制为自建槽位模板');
    }
    case 'furnace': {
      const id = uniqueId(`fu_${slugify(item.name || item.id)}`, existing);
      const value = { id, name: `${item.name || '熔炉组'}（副本）`, domains: arr(item.domains).length ? arr(item.domains).slice() : ['life'], action: arr(item.action).slice(), image: arr(item.image).slice(), actionGroups: arr(item.actionGroups).slice(), imageGroups: arr(item.imageGroups).slice(), polarity: normalizePolarity(item.polarity, '*'), audience: normalizeAudience(item.audience, 'need_duo') };
      pack.daily.furnaces.push(value);
      return out(value, '已复制为自建熔炉组');
    }
    case 'contrast': {
      const id = uniqueId(`dis_${slugify(item.title || item.container)}`, existing);
      const value = { id, title: `${item.title || '错频对撞'}（副本）`, container: item.container || '', payload: item.payload || '', cue: item.cue || '', tags: arr(item.tags).slice(), domains: arr(item.domains).length ? arr(item.domains).slice() : ['life'], polarity: normalizePolarity(item.polarity, '*'), audience: normalizeAudience(item.audience, 'need_duo') };
      pack.daily.contrasts.push(value);
      return out(value, '已复制为自建错频对撞');
    }
    case 'foreshadowing': {
      const id = uniqueId(`seed_${slugify(item.name)}`, existing);
      const value = { id, name: `${item.name || '分支伏笔'}（副本）`, minDelay: Number.isFinite(Number(item.minDelay)) ? Number(item.minDelay) : 2, maxDelay: Number.isFinite(Number(item.maxDelay)) ? Number(item.maxDelay) : 6, stage1: item.stage1 || '', stage2: item.stage2 || '', branches: { warm: item.branches?.warm || '', comedic: item.branches?.comedic || '', suspense: item.branches?.suspense || '', ferment: item.branches?.ferment || '', stalemate: item.branches?.stalemate || '', erupt: item.branches?.erupt || '' }, domains: arr(item.domains).length ? arr(item.domains).slice() : ['life'], polarity: normalizePolarity(item.polarity, '*'), audience: normalizeAudience(item.audience, 'need_duo') };
      pack.daily.foreshadowings.push(value);
      return out(value, '已复制为自建分支伏笔');
    }
    case 'negative': {
      const id = uniqueId(`sub_${slugify(item.label)}`, existing);
      const value = { id, label: `${item.label || '导演减法'}（副本）`, symptomPrompt: item.symptomPrompt || '', constraintText: item.constraintText || '', excludeModules: arr(item.excludeModules).slice(), domains: arr(item.domains).length ? arr(item.domains).slice() : ['life'], polarity: normalizePolarity(item.polarity, '*'), audience: normalizeAudience(item.audience, 'need_duo') };
      pack.daily.negatives.push(value);
      return out(value, '已复制为自建减法条目');
    }
    case 'dailyVector': {
      const id = nextNumericId('F', 19, existing);
      const value = { id, name: `${item.name || '向量维度'}（副本）`, weight: Number.isFinite(Number(item.weight)) ? Number(item.weight) : 1, guide: item.guide || '', polarity: normalizePolarity(item.polarity, '*'), audience: normalizeAudience(item.audience, 'need_duo') };
      pack.daily.vectors.push(value);
      return out(value, `已复制为自建向量 ${id}`);
    }
    case 'storyTheme': {
      const id = uniqueId(`XM_${slugify(item.name)}`, existing);
      const phases = {};
      for (const p of P1_P4) {
        phases[p] = arr(item.phases?.[p]).map((c, i) => ({ id: `${id}_P${p.slice(1)}_${String(i + 1).padStart(3, '0')}`, phase: p, text: c.text || '' }));
      }
      const value = { id, name: `${item.name || '自定义题材'}（副本）`, icon: item.icon || '📖', family: 'custom', familyName: '自定义题材', intensity: ['light', 'tension', 'intense'].includes(item.intensity) ? item.intensity : 'light', domains: arr(item.domains).length ? arr(item.domains).slice() : ['life'], allowSolo: item.allowSolo === true, description: item.description || '', phases };
      pack.storyArc.customThemes.push(value);
      return out(value, '已复制为自建题材（含全部相位卡）');
    }
    case 'storyThemeCard': {
      const themeId = item.moduleId || context.themeId || '';
      const phase = P1_P4.includes(item.phase) ? item.phase : 'P1';
      if (!themeId) return { ok: false, message: '题材卡缺少所属题材，无法复制' };
      const nums = [...existing].map((x) => /^XM_.*_P[1-4]_(\d{3})$/.exec(String(x))?.[1]).filter(Boolean).map(Number);
      const id = `${themeId}_P${phase.slice(1)}_${String(Math.max(0, ...nums) + 1).padStart(3, '0')}`;
      const value = { id, moduleId: themeId, phase, text: item.text || '' };
      pack.storyArc.themeCards.push(value);
      return out(value, `已复制为自建题材卡（${id}）`);
    }
    case 'storyVector': {
      const dimId = item.dimensionId || context.dimensionId || '';
      if (!dimId) return { ok: false, message: '镜头词条缺少所属维度，无法复制' };
      const used = new Set(arr(context.existingIds).map(String));
      for (const x of existing) used.add(x);
      const id = uniqueId(`${dimId}_${String((used.size % 999) + 1).padStart(3, '0')}`, used);
      const value = { id, dimensionId: dimId, text: item.text || '' };
      pack.storyArc.vectors.push(value);
      return out(value, `已复制为自建镜头词条（${id}）`);
    }
    case 'storyDimension': {
      const id = nextNumericId('V', 15, existing);
      const value = { id, name: `${item.name || '镜头维度'}（副本）`, phaseAffinity: arr(item.phaseAffinity).filter((p) => P1_P4.includes(p)), conflictTags: arr(item.conflictTags).slice(), vectors: arr(item.vectors).map((v, i) => ({ id: `${id}_${String(i + 1).padStart(3, '0')}`, text: v.text || '' })) };
      pack.storyArc.vectors.push(value);
      return out(value, `已复制为自建镜头维度 ${id}（含 ${value.vectors.length} 条词条）`);
    }
    case 'skeleton': {
      const id = uniqueId(`sk_${slugify(item.name)}`, existing);
      const value = { id, name: `${item.name || '结构骨架'}（副本）`, title: item.title || item.name || '结构骨架', fixedBeats: arr(item.beats).length, rhythm: item.rhythm || '', defaultEndingTone: item.defaultEndingTone || 'return_normal', editable: true, beats: arr(item.beats).map((b, i) => ({ beatIndex: i, phase: P1_P4.includes(b.phase) ? b.phase : 'P1', title: b.title || `节拍 ${i + 1}`, structuralTask: b.structuralTask || '', vectorAffinity: arr(b.vectorAffinity).slice(0, 6), onionLockMode: ['full', 'half', 'off'].includes(b.onionLockMode) ? b.onionLockMode : 'full', isTwistAnchor: b.isTwistAnchor === true })) };
      pack.storyArc.skeletons.push(value);
      return out(value, '已复制为自建骨架');
    }
    case 'blueprint': {
      const id = uniqueId(`bp_${slugify(item.name)}`, existing);
      const value = { id, name: `${item.name || '一键蓝图'}（副本）`, skeletonId: item.skeletonId || '', themes: arr(item.themes).map((t) => ({ id: t.id, primary: t.primary === true })), recommendedTwistLifecycle: item.recommendedTwistLifecycle || 'mid_ambush', defaultEndingTone: item.defaultEndingTone || 'return_normal' };
      pack.storyArc.blueprints.push(value);
      return out(value, '已复制为自建蓝图');
    }
    case 'twist': {
      const id = uniqueId(`tw_${slugify(item.name)}`, existing);
      const value = { id, name: `${item.name || '分阶段暗牌'}（副本）`, lifecycle: item.lifecycle || 'mid_ambush', intensity: item.intensity || 'tension', allowSolo: item.allowSolo === true, seedCue: item.seedCue ?? null, revealCue: item.revealCue || '' };
      pack.storyArc.twists.push(value);
      return out(value, '已复制为自建暗牌');
    }
    case 'endingTone': {
      const id = uniqueId(`tone_${slugify(item.name)}`, existing);
      const value = { id, name: `${item.name || '尾声风味'}（副本）`, icon: item.icon || '🌙', cue: item.cue || '' };
      pack.storyArc.endingTones.push(value);
      return out(value, '已复制为自建尾声风味');
    }
    case 'gravityRef': {
      const id = uniqueId(`g_${slugify(item.text || item.groupName, 'custom')}`, existing);
      const value = { id, group: item.group || 'custom', groupName: item.groupName || '自定义', text: item.text || '' };
      pack.storyArc.gravityRefs.push(value);
      return out(value, '已复制为自建主轴参考');
    }
    default:
      return { ok: false, message: `该类型暂不支持复制到自建：${kind}` };
  }
}

// ---------- 复制 / 下载 / 剪贴板 ----------

async function copyTextToClipboard(text) {
  const t = String(text ?? '');
  if (!t) return false;
  try {
    if (globalThis.navigator?.clipboard?.writeText) {
      await globalThis.navigator.clipboard.writeText(t);
      return true;
    }
  } catch { /* 继续尝试 execCommand */ }
  try {
    if (typeof document !== 'undefined' && document.body) {
      const ta = document.createElement('textarea');
      ta.value = t;
      ta.setAttribute('readonly', 'readonly');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.left = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus?.();
      ta.select?.();
      const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
      ta.remove?.();
      if (ok) return true;
    }
  } catch { /* 忽略 */ }
  return false;
}

function downloadTextFile(filename, text, mime = 'application/json') {
  try {
    if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') return false;
    const blob = new Blob([text], { type: `${mime};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || 'fateweave-pack.json';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click?.();
    a.remove?.();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* 忽略 */ } }, 1200);
    return true;
  } catch {
    return false;
  }
}

// 导出前剥掉视图层内部字段（_source / _packId / _disabled / _moduleName …），只留可回读的数据。
function stripInternalFields(value) {
  try {
    return JSON.parse(JSON.stringify(value, (key, val) => (key && key.startsWith('_') ? undefined : val)));
  } catch {
    return value;
  }
}

// ---------- 渲染：小部件 ----------

function sourceBadge(entry, data) {
  const item = entry.item || {};
  if (item._ghost) return '<span class="fd-ws-badge fd-ws-badge-off">已屏蔽 · 幽灵卡</span>';
  const badges = [];
  if (isCustom(item)) {
    const pid = item._packId || '';
    if (pid && pid !== LOCAL_USER_PACK_ID) {
      const packName = data.packs?.[pid]?.name || pid;
      badges.push(`<span class="fd-ws-badge fd-ws-badge-custom" title="来自扩展包 ${esc(pid)}">自建 · ${esc(packName)}</span>`);
    } else {
      badges.push('<span class="fd-ws-badge fd-ws-badge-custom">自建</span>');
    }
    if (item._disabled) badges.push('<span class="fd-ws-badge fd-ws-badge-off">已屏蔽</span>');
  } else if (entry.overridden) {
    badges.push('<span class="fd-ws-badge fd-ws-badge-override">已改写</span>');
    if (item._disabled) badges.push('<span class="fd-ws-badge fd-ws-badge-off">已屏蔽</span>');
  } else if (item._disabled) {
    badges.push('<span class="fd-ws-badge fd-ws-badge-off">已屏蔽</span>');
  }
  // 官方原生条目不再显示「官方」徽章：只有自建 / 已改写 / 扩展包 / 已屏蔽 / 幽灵卡才需要标识。
  return badges.join('');
}

function domainsHtml(domains) {
  const list = arr(domains).filter(Boolean);
  if (!list.length) return '';
  return list.map((d) => `<span class="fd-ws-domain-chip">${esc(domainLabel(d))}</span>`).join('');
}

function statusOf(entry, gs, cs) {
  const kind = INSPECT_KIND[entry.kind] || entry.kind;
  let item = entry.item;
  if (entry.kind === 'storyVector') item = { ...entry.item, id: entry.item.id, _disabled: entry.item._disabled === true };
  try {
    const res = inspectItemTriggerStatus(kind, item, gs, cs);
    return { active: res?.active === true, reason: res?.reason || (res?.active ? '' : '当前未激活（取决于本轮抽选与开关）') };
  } catch {
    return { active: false, reason: '状态检查失败（已按未激活显示）' };
  }
}

function lockLabel(mode) {
  return mode === 'half' ? '半解' : mode === 'off' ? '解锁' : '全锁';
}

function lifecycleLabel(id) {
  return id === 'two_stage' ? '双阶段埋线' : id === 'finale_encore' ? '终章返场' : '中段伏击';
}

function vectorDisabled(dim, v, data) {
  return v?._disabled === true || dim?._disabled === true || data.disabledS.has(v?.id || '');
}

function vectorOverridden(v, data) {
  return v?._source === 'override' || (!isCustom(v) && data.overrideS.has(v?.id || ''));
}

function vectorIsCustom(v) {
  return isCustom(v);
}

function renderVectorRows(entry, ctx, state) {
  const { data, gs, cs } = ctx;
  const dim = entry.item;
  const vectors = arr(dim.vectors);
  const showAll = state.expandVectors?.[dim.id] === true;
  const limit = 8;
  const shown = showAll ? vectors : vectors.slice(0, limit);
  const rows = shown.map((v) => {
    const dis = vectorDisabled(dim, v, data);
    const custom = vectorIsCustom(v);
    const over = vectorOverridden(v, data);
    const enc = `${dim.id}::${v.id}`;
    let st;
    try {
      const res = inspectItemTriggerStatus('storyVector', { id: v.id, _disabled: dis }, gs, cs);
      st = res?.active === true;
    } catch { st = false; }
    const ops = [];
    ops.push(`<button type="button" class="fd-ws-mini-btn" data-fd-ws-act="vec-trial" data-fd-ws-fv="${esc(enc)}" title="试演该词条">🧪</button>`);
    ops.push(`<button type="button" class="fd-ws-mini-btn" data-fd-ws-act="vec-edit" data-fd-ws-fv="${esc(enc)}" title="${over ? '改写官方词条' : '编辑词条'}">${over ? '✏️' : '✏️'}</button>`);
    if (dis) ops.push(`<button type="button" class="fd-ws-mini-btn" data-fd-ws-act="vec-enable" data-fd-ws-fv="${esc(enc)}" title="恢复词条">↩</button>`);
    else ops.push(`<button type="button" class="fd-ws-mini-btn" data-fd-ws-act="vec-disable" data-fd-ws-fv="${esc(enc)}" title="屏蔽词条">🚫</button>`);
    if (over) ops.push(`<button type="button" class="fd-ws-mini-btn" data-fd-ws-act="vec-restore" data-fd-ws-fv="${esc(enc)}" title="恢复官方原版">↩️</button>`);
    if (custom) ops.push(`<button type="button" class="fd-ws-mini-btn fd-ws-mini-danger" data-fd-ws-act="vec-delete" data-fd-ws-fv="${esc(enc)}" title="${state.pendingDelete === `vec:${enc}` ? '再次点击确认删除' : '删除自建词条'}">${state.pendingDelete === `vec:${enc}` ? '⚠️' : '🗑'}</button>`);
    return `<li class="fd-ws-vector-row${dis ? ' fd-ws-vector-off' : ''}">
      <span class="fd-ws-vec-dot ${st ? 'fd-ws-dot-on' : 'fd-ws-dot-off'}" title="${st ? '当前可触发' : '未激活 / 已屏蔽'}"></span>
      <span class="fd-ws-vec-text">${esc(v.text || '')}</span>
      <span class="fd-ws-vec-ops">${ops.join('')}</span>
    </li>`;
  }).join('');
  const more = vectors.length > limit
    ? `<button type="button" class="fd-link-btn" data-fd-ws-act="toggle-vectors" data-fd-ws-fv="${esc(dim.id)}">${showAll ? '收起词条' : `展开全部 ${vectors.length} 条词条（当前显示 ${limit}）`}</button>`
    : '';
  return `<div class="fd-ws-vectors"><div class="fd-ws-vectors-head"><span>镜头词条 ${vectors.length} 条</span>${more}</div>${vectors.length ? `<ul class="fd-ws-vector-list">${rows}</ul>` : '<div class="fd-ws-hint">该维度暂无词条，点「＋ 词条」添加。</div>'}</div>`;
}

// ---------- 填空造句：模板渲染 / 试拼 / 批量词 ----------

const SLOT_TOKEN_RE = /{{\s*slot:([^}]+?)\s*}}/g;

/** 批量录入解析：一行一个词，自动 trim、去空行、去重（保持首次出现顺序）。 */
export function parseBatchWords(text) {
  const out = [];
  const seen = new Set();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const word = line.trim();
    if (!word || seen.has(word)) continue;
    seen.add(word);
    out.push(word);
  }
  return out;
}

/** 词表数组 → Map<表名, 词[]>；幽灵（已屏蔽）表不参与填词。 */
export function slotTableMap(slotTables) {
  const map = new Map();
  for (const t of arr(slotTables)) {
    if (!t || t._ghost || !t.name) continue;
    map.set(t.name, arr(t.words));
  }
  return map;
}

function wordsOfTable(tableMap, name) {
  if (tableMap instanceof Map) return arr(tableMap.get(name));
  return arr(tableMap?.[name]);
}

/** 把模板里的 {{slot:表名}} 渲染为可点击的 [表名] 词块（绝不显示原始 token）。 */
export function renderSlotCardPreview(template, tableMap) {
  const parts = String(template ?? '').split(SLOT_TOKEN_RE);
  const tokens = [];
  let html = '';
  for (let i = 0; i < parts.length; i += 1) {
    if (i % 2 === 0) { html += esc(parts[i]); continue; }
    const table = parts[i].trim();
    tokens.push(table);
    html += `<button type="button" class="fd-ws-slot-chip" data-fd-ws-act="slot-preview" data-fd-ws-fv="${esc(table)}" title="预览词库「${esc(table)}」">[${esc(table)}]</button>`;
  }
  return { html, tokens };
}

/** 从词库随机取 n 个不重复词（不足时全取）。 */
export function pickRandomWords(words, n = 6, rng = Math.random) {
  const pool = arr(words).slice();
  const out = [];
  while (pool.length && out.length < n) {
    const idx = Math.min(pool.length - 1, Math.floor(rng() * pool.length));
    out.push(pool.splice(idx, 1)[0]);
  }
  return out;
}

/**
 * 试拼：用真实词库随机词替换模板里的全部词块。
 * 返回纯文本 text、高亮 HTML html、填充明细 fills；缺词表时用占位提示且 ok=false。
 */
export function buildSlotTrial(template, tableMap, rng = Math.random) {
  const parts = String(template ?? '').split(SLOT_TOKEN_RE);
  let text = '';
  let html = '';
  const fills = [];
  for (let i = 0; i < parts.length; i += 1) {
    if (i % 2 === 0) {
      text += parts[i];
      html += esc(parts[i]);
      continue;
    }
    const table = parts[i].trim();
    const words = wordsOfTable(tableMap, table);
    const ok = words.length > 0;
    const word = ok ? words[Math.min(words.length - 1, Math.floor(rng() * words.length))] : `（缺词表：${table}）`;
    fills.push({ table, word, ok });
    text += word;
    html += `<mark class="fd-ws-trial-word" title="来自词库「${esc(table)}」">${esc(word)}</mark>`;
  }
  return { text, html, fills, ok: fills.every((f) => f.ok), tokens: fills.length };
}

function renderCardBody(entry, ctx, state) {
  const { data } = ctx;
  const item = entry.item || {};
  switch (entry.kind) {
    case 'dailyCard': {
      const c = item;
      const metas = [];
      if (c.level) metas.push(`<span class="fd-ws-chip">${esc(c.level)}</span>`);
      if (c.intensity !== undefined) metas.push(`<span class="fd-ws-chip">强度 ${esc(c.intensity)}</span>`);
      if (c.mood) metas.push(`<span class="fd-ws-chip">情绪：${esc(c.mood)}</span>`);
      for (const s of arr(c.subtags).slice(0, 4)) metas.push(`<span class="fd-ws-chip">#${esc(s)}</span>`);
      const modChip = state.navFilter?.type === 'module' ? '' : (c._moduleName ? `<span class="fd-ws-chip fd-ws-chip-domain">${esc(c._moduleName)}</span>` : '');
      return `<div class="fd-ws-card-text">${esc(c.text || '')}</div>
        <div class="fd-ws-card-foot">${modChip}${metas.join('')}</div>`;
    }
    case 'slot': {
      const tableMap = slotTableMap(data.slotTables);
      const preview = renderSlotCardPreview(item.template || item.text || '', tableMap);
      const trial = state.slotTrial?.[entry.key];
      return `<div class="fd-ws-card-text fd-ws-slot-text">${preview.html}</div>
        ${trial ? `<div class="fd-ws-slot-trial" data-fd-ws-slot-trial="${esc(entry.key)}"><div class="fd-ws-slot-trial-head"><span class="fd-ws-hint">试拼结果 · 词来自真实词库</span><button type="button" class="fd-link-btn" data-fd-ws-act="slot-trial" data-fd-ws-fv="${esc(entry.key)}">换一组词</button></div><p class="fd-ws-slot-trial-text">${trial.html}</p></div>` : ''}`;
    }
    case 'slotTable': {
      return `<div class="fd-ws-card-text fd-ws-hint">该词表目前处于已屏蔽状态，词条内容未加载；点击「↩ 恢复」后会立即重新并入可用词表。</div>`;
    }
    case 'furnace': {
      const action = arr(item.action);
      const image = arr(item.image);
      const counts = new Map();
      [...action, ...image].forEach((w) => counts.set(w, (counts.get(w) || 0) + 1));
      const dupSet = new Set([...counts.entries()].filter(([, c]) => c > 1).map(([w]) => w));
      const chip = (w) => `<span class="fd-ws-word-chip${dupSet.has(w) ? ' fd-ws-dup' : ''}">${esc(w)}</span>`;
      return `<div class="fd-ws-furnace-view">
        <div class="fd-ws-word-col"><div class="fd-ws-word-col-head">左栏 · 行动词 <span>${action.length}</span></div><div class="fd-ws-chips">${action.map(chip).join('') || '<span class="fd-ws-hint">（空）</span>'}</div></div>
        <div class="fd-ws-word-col"><div class="fd-ws-word-col-head">右栏 · 意象词 <span>${image.length}</span></div><div class="fd-ws-chips">${image.map(chip).join('') || '<span class="fd-ws-hint">（空）</span>'}</div></div>
      </div>${dupSet.size ? `<div class="fd-ws-dup-warn">⚠️ 该组存在重复词：${[...dupSet].map(esc).join('、')}</div>` : ''}`;
    }
    case 'contrast': {
      const modNames = arr(item.tags).map((id) => data.modules.find((m) => m.id === id)?.name || id);
      return `<div class="fd-ws-contrast"><span class="fd-ws-contrast-box">${esc(item.container || '（外壳）')}</span><span class="fd-ws-contrast-x">×</span><span class="fd-ws-contrast-box fd-ws-contrast-core">${esc(item.payload || '（内核）')}</span></div>
        <div class="fd-ws-card-text">${esc(item.cue || '')}</div>
        <div class="fd-ws-card-foot">${modNames.length ? `<span class="fd-ws-hint">适用模块：${esc(modNames.slice(0, 4).join('、'))}${modNames.length > 4 ? ` 等 ${modNames.length} 个` : ''}</span>` : '<span class="fd-ws-hint">适用模块：全部</span>'}</div>`;
    }
    case 'foreshadowing': {
      const pol = normalizePolarity(item.polarity, '*');
      const posChips = [
        item.branches?.warm ? `<span class="fd-ws-chip fd-ws-chip-warm">☀️ 温暖：${esc(item.branches.warm)}</span>` : '',
        item.branches?.comedic ? `<span class="fd-ws-chip fd-ws-chip-comedy">😄 喜剧：${esc(item.branches.comedic)}</span>` : '',
        item.branches?.suspense ? `<span class="fd-ws-chip fd-ws-chip-suspense">🌫️ 悬疑：${esc(item.branches.suspense)}</span>` : '',
      ].filter(Boolean);
      const negChips = [
        item.branches?.ferment ? `<span class="fd-ws-chip fd-ws-chip-ferment">🌊 暗涌发酵回收：${esc(item.branches.ferment)}</span>` : '',
        item.branches?.stalemate ? `<span class="fd-ws-chip fd-ws-chip-stalemate">🧱 露馅僵局回收：${esc(item.branches.stalemate)}</span>` : '',
        item.branches?.erupt ? `<span class="fd-ws-chip fd-ws-chip-erupt">💥 正面引爆回收：${esc(item.branches.erupt)}</span>` : '',
      ].filter(Boolean);
      // 负面伏笔只展示暗涌/僵局/引爆三支；正面只展示温情/乌龙/轻悬念；通用（*）或旧包缺极性时两套都展示。
      const branchChips = pol === 'negative' ? negChips : pol === 'positive' ? posChips : [...posChips, ...negChips];
      return `<div class="fd-ws-branch-grid">
          <div class="fd-ws-branch"><span class="fd-ws-branch-tag">🌱 轻埋前兆</span><p>${esc(item.stage1 || '')}</p></div>
          <div class="fd-ws-branch"><span class="fd-ws-branch-tag">🎯 正式落地</span><p>${esc(item.stage2 || '')}</p></div>
        </div>
        <div class="fd-ws-chips fd-ws-branch-chips">
          ${branchChips.join('')}
        </div>
        <div class="fd-ws-card-foot"><span class="fd-ws-hint">回收窗口：轻埋后 ${esc(item.minDelay ?? 0)}–${esc(item.maxDelay ?? 0)} 轮</span></div>`;
    }
    case 'negative': {
      const ex = arr(item.excludeModules).map((id) => data.modules.find((m) => m.id === id)?.name || id);
      return `${item.symptomPrompt ? `<div class="fd-ws-card-text fd-ws-hint">要避免的套路：${esc(item.symptomPrompt)}</div>` : ''}
        <div class="fd-ws-neg-box"><span class="fd-ws-neg-tag">硬约束</span>${esc(item.constraintText || '')}</div>
        <div class="fd-ws-card-foot">${ex.length ? `<span class="fd-ws-hint">排除模块：${esc(ex.slice(0, 4).join('、'))}${ex.length > 4 ? ` 等 ${ex.length} 个` : ''}</span>` : '<span class="fd-ws-hint">排除模块：无（全部模块生效）</span>'}</div>`;
    }
    case 'dailyVector': {
      return `<div class="fd-ws-vector-weight"><span class="fd-ws-chip">权重 ${esc(item.weight ?? 1)} / 10</span></div>
        <div class="fd-ws-card-text">${esc(item.guide || '（未填写导向说明）')}</div>`;
    }
    case 'storyTheme': {
      const t = item;
      const counts = P1_P4.map((p) => ({ p, n: arr(t.phases?.[p]).length }));
      const total = counts.reduce((n, x) => n + x.n, 0);
      const intensity = t.intensity === 'intense' ? '强冲突' : t.intensity === 'tension' ? '张力' : '轻日常';
      const misses = counts.filter((x) => x.n === 0).map((x) => x.p);
      return `<div class="fd-ws-card-text">${esc(t.description || '（未填写题材说明）')}</div>
        <div class="fd-ws-theme-phases">
          ${counts.map((x) => `<span class="fd-ws-theme-phase fd-ws-theme-phase-${x.p}${x.n === 0 ? ' fd-ws-theme-phase-empty' : ''}">${x.p} ${x.n}</span>`).join('')}
          <span class="fd-ws-hint">共 ${total} 张 · ${esc(t.familyName || '题材')}</span>
        </div>
        <div class="fd-ws-card-foot"><span class="fd-ws-chip">烈度：${intensity}</span>${t.allowSolo ? '<span class="fd-ws-chip">可独处</span>' : ''}${misses.length ? `<span class="fd-ws-chip fd-ws-chip-warn">缺相：${misses.join('/')}</span>` : ''}</div>`;
    }
    case 'storyThemeCard': {
      return `<div class="fd-ws-card-text">${esc(item.text || '')}</div>
        <div class="fd-ws-card-foot"><span class="fd-ws-chip">${esc(item._themeName || entry.themeName || '')}</span><span class="fd-ws-chip">${esc(item.phase || 'P1')} · ${esc(PHASE_META.find((m) => m.id === item.phase)?.usage || '')}</span></div>`;
    }
    case 'storyDimension': {
      const dim = item;
      return `<div class="fd-ws-card-foot"><span class="fd-ws-chip">相位亲和：${arr(dim.phaseAffinity).map((p) => `${p} ${PHASE_META.find((m) => m.id === p)?.short || ''}`).join(' / ') || '—'}</span>${arr(dim.conflictTags).length ? `<span class="fd-ws-chip">冲突标签：${esc(arr(dim.conflictTags).join('、'))}</span>` : ''}</div>
        ${renderVectorRows(entry, ctx, state)}`;
    }
    case 'skeleton': {
      const s = item;
      const tone = data.endingTones.find((t) => t.id === s.defaultEndingTone);
      const beats = arr(s.beats).map((b, i) => `<li class="fd-ws-beat-item">
        <span class="fd-ws-beat-no">${i + 1}</span>
        <span class="fd-ws-phase fd-ws-phase-${esc(b.phase || 'P1')}">${esc(b.phase || 'P1')}</span>
        <strong>${esc(b.title || `节拍 ${i + 1}`)}</strong>
        <span class="fd-ws-lock fd-ws-lock-${esc(b.onionLockMode || 'full')}">${lockLabel(b.onionLockMode)}</span>
        ${b.isTwistAnchor ? '<span class="fd-ws-anchor">🎴 暗牌锚点</span>' : ''}
        <div class="fd-ws-beat-task">${esc(b.structuralTask || '')}</div>
      </li>`).join('');
      return `${s.rhythm ? `<div class="fd-ws-card-text fd-ws-rhythm">${esc(s.rhythm)}</div>` : ''}
        <ol class="fd-ws-beat-list">${beats || '<li class="fd-ws-hint">（无节拍）</li>'}</ol>
        <div class="fd-ws-card-foot"><span class="fd-ws-chip">共 ${arr(s.beats).length} 拍</span>${tone ? `<span class="fd-ws-chip">默认尾声：${esc(tone.name || tone.id)}</span>` : ''}</div>`;
    }
    case 'blueprint': {
      const sk = data.skeletons.find((x) => x.id === item.skeletonId);
      const primary = arr(item.themes).find((t) => t.primary) || arr(item.themes)[0];
      const themeName = (id) => data.themes.find((t) => t.id === id)?.name || id || '—';
      const tone = data.endingTones.find((t) => t.id === item.defaultEndingTone);
      return `<div class="fd-ws-card-text fd-ws-bp-line"><span class="fd-ws-chip">骨架</span> ${esc(sk?.name || item.skeletonId || '—')}</div>
        <div class="fd-ws-card-text fd-ws-bp-line"><span class="fd-ws-chip">题材</span> ★ ${esc(themeName(primary?.id))}${arr(item.themes).filter((t) => t.id !== primary?.id).map((t) => `<span class="fd-ws-bp-extra">＋ ${esc(themeName(t.id))}</span>`).join('')}</div>
        <div class="fd-ws-card-foot"><span class="fd-ws-chip">暗牌：${lifecycleLabel(item.recommendedTwistLifecycle)}</span><span class="fd-ws-chip">尾声：${esc(tone?.name || item.defaultEndingTone || '—')}</span></div>`;
    }
    case 'twist': {
      const two = item.lifecycle === 'two_stage';
      return `<div class="fd-ws-card-foot"><span class="fd-ws-chip">${lifecycleLabel(item.lifecycle)}</span><span class="fd-ws-chip">烈度：${esc(item.intensity || 'tension')}</span>${item.allowSolo ? '<span class="fd-ws-chip">可独处</span>' : ''}</div>
        <div class="fd-ws-twist-cues${two ? ' fd-ws-twist-two' : ''}">
          <div class="fd-ws-twist-cue ${two ? 'fd-ws-twist-seed-required' : 'fd-ws-twist-seed-optional'}"><span class="fd-ws-branch-tag">🪡 埋线 seedCue${two ? '（必填）' : '（可选）'}</span><p>${esc(item.seedCue || (two ? '⚠️ 双阶段埋线缺少 seedCue' : '（单次触发，无需埋线）'))}</p></div>
          <div class="fd-ws-twist-cue"><span class="fd-ws-branch-tag">🃏 揭示 revealCue</span><p>${esc(item.revealCue || '（未填写）')}</p></div>
        </div>`;
    }
    case 'endingTone':
      return `<div class="fd-ws-card-text fd-ws-tone-cue">${esc(item.cue || '')}</div>`;
    case 'gravityRef':
      return `<div class="fd-ws-card-text">${esc(item.text || '')}</div>
        <div class="fd-ws-card-foot"><span class="fd-ws-chip">${esc(item.groupName || '主轴参考')}</span></div>`;
    default:
      return '';
  }
}

function renderCard(entry, ctx, state) {
  const { gs, cs, data } = ctx;
  const item = entry.item || {};
  const st = statusOf(entry, gs, cs);
  const isGhost = item._ghost === true;
  const disabled = item._disabled === true || isGhost;
  const custom = isCustom(item);
  const viewMode = state.viewMode === 'grid' ? 'grid' : 'list';
  const showReason = state.reasonKey === entry.key;
  const lamp = `<button type="button" class="fd-ws-lamp ${st.active ? 'fd-ws-lamp-on' : 'fd-ws-lamp-off'}" data-fd-ws-act="toggle-reason" data-fd-ws-fv="${esc(entry.key)}" aria-expanded="${showReason ? 'true' : 'false'}" title="${esc(st.active ? '可触发：点击查看说明' : '未激活：点击查看原因')}">${st.active ? '🟢 可触发' : '⚪ 未激活'}</button>`;
  const acts = [];
  const secActs = [];
  const secondary = entry.kind === 'slot';
  const pushAct = (html, toSecondary = secondary) => { (toSecondary ? secActs : acts).push(html); };
  if (!isGhost) {
    if (entry.kind === 'slot') pushAct(`<button type="button" class="fd-btn fd-ws-card-btn" data-fd-ws-act="slot-trial" data-fd-ws-fv="${esc(entry.key)}" title="用真实词库随机词试拼该模板">🎲 试拼</button>`, false);
    pushAct(`<button type="button" class="fd-btn fd-ws-card-btn" data-fd-ws-act="trial" data-fd-ws-fv="${esc(entry.key)}" title="走真实总令合成试演${isArmableTrial(entry.kind) ? '，通过后挂起下一轮' : '（只读预览）'}">🧪 试演</button>`, false);
    const editLabel = entry.overridden ? '✏️ 改写' : custom ? '✏️ 编辑' : '✏️ 改写';
    pushAct(`<button type="button" class="fd-btn fd-ws-card-btn" data-fd-ws-act="edit" data-fd-ws-fv="${esc(entry.key)}">${editLabel}</button>`, false);
    pushAct(`<button type="button" class="fd-btn fd-ws-card-btn" data-fd-ws-act="copy" data-fd-ws-fv="${esc(entry.key)}">✨ 复制到自建</button>`);
  }
  if (disabled) pushAct(`<button type="button" class="fd-btn fd-ws-card-btn fd-ws-act-restore" data-fd-ws-act="enable" data-fd-ws-fv="${esc(entry.key)}">↩ 恢复</button>`);
  else if (!isGhost) pushAct(`<button type="button" class="fd-btn fd-ws-card-btn" data-fd-ws-act="disable" data-fd-ws-fv="${esc(entry.key)}">🚫 屏蔽</button>`);
  if (entry.overridden && !isGhost) pushAct(`<button type="button" class="fd-btn fd-ws-card-btn fd-ws-act-restore" data-fd-ws-act="restore" data-fd-ws-fv="${esc(entry.key)}">↩️ 恢复官方原版</button>`);
  if (custom && !isGhost) {
    const pending = state.pendingDelete === entry.key;
    pushAct(`<button type="button" class="fd-btn fd-ws-card-btn fd-ws-act-danger" data-fd-ws-act="delete" data-fd-ws-fv="${esc(entry.key)}">${pending ? '⚠️ 再次点击确认删除' : '🗑 删除'}</button>`);
  }
  if (entry.kind === 'storyTheme') pushAct(`<button type="button" class="fd-btn fd-ws-card-btn" data-fd-ws-act="new-theme-card" data-fd-ws-fv="${esc(item.id)}" data-fd-ws-arg="${esc(state.phaseFilter || 'P1')}">＋ 题材卡</button>`, false);
  if (entry.kind === 'storyDimension') pushAct(`<button type="button" class="fd-btn fd-ws-card-btn" data-fd-ws-act="new-vector" data-fd-ws-fv="${esc(item.id)}">＋ 词条</button>`, false);
  // 每卡最多 3 枚主操作，其余收进次级行（功能不丢）。
  const primaryActs = acts.slice(0, 3);
  const overflowActs = acts.slice(3);
  const reasonPanel = showReason
    ? `<div class="fd-ws-reason ${st.active ? 'fd-ws-reason-on' : 'fd-ws-reason-off'}">${st.active ? '🟢 当前可触发：取决于本轮抽选结果与可用池；试演可查看真实合成效果。' : `⚪ 未激活原因：${esc(st.reason)}`}</div>`
    : '';
  const justCreated = Boolean(state.lastCreatedId && String(item.id || '') === String(state.lastCreatedId));
  const title = entry.title || item.name || item.id || '未命名';
  const extraSource = entry._sourceLabel
    ? `<span class="fd-ws-badge fd-ws-source-badge">${esc(entry._sourceIcon || '')} ${esc(entry._sourceLabel)}${entry._sourceModuleName ? ` · ${esc(entry._sourceModuleName)}` : ''}</span>`
    : '';
  const selectedModule = !entry._sourceLabel && state.navFilter?.type === 'module';
  const selectedTheme = !entry._sourceLabel && state.navFilter?.type === 'theme';
  const duplicateBadges = selectedModule
    ? (DAILY_BADGE_KINDS.has(entry.kind) ? audienceBadge(entryAudience(entry)) : '')
    : (selectedTheme ? '' : `${entryBadgesHtml(entry)}${domainsHtml(entry.domains)}`);
  const batchChecked = Boolean(state.batch && Array.isArray(state.selected) && state.selected.includes(entry.key));
  const batchBox = state.batch
    ? `<label class="fd-ws-batch-check" title="批量选择"><input type="checkbox" data-fd-ws-act="batch-toggle" data-fd-ws-fv="${esc(entry.key)}" ${batchChecked ? 'checked' : ''} aria-label="选择：${esc(title)}"></label>`
    : '';
  const sharedCls = `fd-ws-card${viewMode === 'list' ? ' fd-ws-row' : ' fd-ws-grid-card'}${disabled ? ' fd-ws-card-off' : ''}${entry.overridden ? ' fd-ws-card-overridden' : ''}${justCreated ? ' fw-just-created' : ''}`;
  const cardAttrs = `data-fd-ws-card="${esc(entry.key)}" data-fd-ws-item-id="${esc(item.id || '')}"`;
  if (viewMode === 'list') {
    const rawPreview = String(renderCardBody(entry, ctx, { ...state, compactPreview: true }))
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 180);
    const levelMap = { L1: 'L1·轻松', L2: 'L2·摩擦', L3: 'L3·强事件' };
    const level = item.level && levelMap[item.level] ? `<span class="fd-ws-badge fd-ws-level">${levelMap[item.level]}</span>` : '';
    const menuActs = [
      ...acts.filter((html) => !html.includes('data-fd-ws-act="edit"')),
      ...secActs,
      lamp,
    ];
    const editHtml = isGhost ? '' : `<button type="button" class="fd-btn fd-ws-row-edit" data-fd-ws-act="edit" data-fd-ws-fv="${esc(entry.key)}">${entry.overridden ? '✏️ 改写' : custom ? '✏️ 编辑' : '✏️ 改写'}</button>`;
    return `<article class="${sharedCls}" ${cardAttrs}>
      ${batchBox}
      <button type="button" class="fd-ws-row-toggle${disabled ? ' fd-off' : ' fd-on'}" data-fd-ws-act="${disabled ? 'enable' : 'disable'}" data-fd-ws-fv="${esc(entry.key)}" aria-pressed="${disabled ? 'false' : 'true'}" title="${disabled ? '点击启用' : '点击屏蔽'}" aria-label="${disabled ? '启用' : '屏蔽'}：${esc(title)}"><span aria-hidden="true"></span></button>
      <div class="fd-ws-row-main">
        <div class="fd-ws-row-line"><span class="fd-ws-row-icon" aria-hidden="true">${esc(entry.icon || '📇')}</span><span class="fd-ws-row-title">${esc(title)}</span><span class="fd-ws-row-preview">${esc(rawPreview || '（无正文预览）')}</span></div>
        <div class="fd-ws-row-meta">${level}${extraSource}${sourceBadge(entry, data)}${duplicateBadges}</div>
      </div>
      <div class="fd-ws-row-actions">
        ${editHtml}
        <details class="fd-ws-more-menu"><summary class="fd-btn fd-ws-row-more" aria-label="更多操作：${esc(title)}">⋯</summary><div class="fd-ws-more-pop">${menuActs.join('')}</div></details>
      </div>
      ${reasonPanel}
    </article>`;
  }
  // 网格视图保留正文速览，但故事链等结构化条目只平铺紧凑摘要，避免整张题材/骨架卡撑满一屏。
  const compactGrid = entry._sourceTrack === 'story'
    || (!entry._sourceTrack && state.track === 'story')
    || String(entry.kind || '').startsWith('story');
  const gridBody = compactGrid
    ? `<div class="fd-ws-grid-summary">${esc(String(renderCardBody(entry, ctx, { ...state, compactPreview: true }))
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 220) || '（无正文预览）')}</div>`
    : `<div class="fd-ws-card-body">${renderCardBody(entry, ctx, state)}</div>`;
  return `<article class="${sharedCls}" ${cardAttrs}>
    ${batchBox}
    <div class="fd-ws-card-head">
      <div class="fd-ws-card-heading">
        <span class="fd-ws-card-icon" aria-hidden="true">${esc(entry.icon || '📇')}</span>
        <div class="fd-ws-card-title-wrap">
          <h4 class="fd-ws-card-title">${esc(title)}</h4>
          <div class="fd-ws-card-meta">${extraSource}${sourceBadge(entry, data)}${duplicateBadges}</div>
        </div>
      </div>
      <div class="fd-ws-card-lamp-wrap">${lamp}</div>
    </div>
    ${reasonPanel}
    ${gridBody}
    <div class="fd-ws-card-actions fd-ws-grid-actions">${[...primaryActs, ...overflowActs, ...secActs].join('')}</div>
  </article>`;
}

// ---------- 渲染：导航 / 胶囊 / 速览 / 阶段条 ----------

function renderTracks(state, data) {
  return `<div class="fd-ws-topbar">
    <div class="fd-ws-tracks" role="tablist" aria-label="创意工坊主轨">${TRACKS.map((t) => `<button type="button" role="tab" aria-selected="${state.track === t.id ? 'true' : 'false'}" class="fd-ws-track${state.track === t.id ? ' fd-on' : ''}" data-fd-ws-act="track" data-fd-ws-fv="${t.id}"><span class="fd-ws-track-title">${t.icon} ${esc(t.label)}</span></button>`).join('')}</div>
    <div class="fd-ws-topbar-new">${primaryNewHtml(state, data)}</div>
  </div>`;
}

/** L2 胶囊上的「单位数量」：全部来自实时数据，而不是生效/总数。 */
function capsuleCount(data, sectionId) {
  switch (sectionId) {
    case 'modules': return String(data.modules.length);
    case 'slots': return String(data.slotTemplates.length);
    case 'furnace': return String(data.furnaceList.length);
    case 'contrast': return String(data.contrastFormulas.length);
    case 'foreshadowing': return String(data.foreshadowings.length);
    case 'negative': return String(data.negativeConstraints.length);
    case 'vector': {
      const total = data.dailyVectors.length;
      const custom = data.dailyVectors.filter((v) => isCustom(v)).length;
      const builtin = Math.max(0, total - custom);
      return `${builtin}+${custom}`;
    }
    case 'themes': return String(data.themes.length);
    case 'dimensions': {
      const total = data.dimensions.length;
      const custom = data.dimensions.filter((d) => isCustom(d)).length;
      const builtin = Math.max(0, total - custom);
      return `${builtin}+${custom}`;
    }
    case 'skeletons': return String(data.skeletons.length);
    case 'blueprints': return String(data.blueprints.length);
    case 'twists': return String(data.twists.length);
    case 'endings': return String(data.endingTones.length + data.gravityRefs.length);
    default: return '';
  }
}

const CAPSULE_LABELS = Object.freeze({
  modules: '主题卡', slots: '填空造句', furnace: '灵感碰撞', contrast: '错频反差',
  foreshadowing: '分支伏笔', vector: '叙事镜头', negative: '导演减法',
  themes: '题材库', dimensions: '叙事镜头', skeletons: '结构骨架', blueprints: '一键蓝图',
  twists: '自定义暗线卡', endings: '尾声风味',
});

function renderCapsules(state, data, ctx = {}) {
  const sections = SECTIONS[state.track] || [];
  if (!sections.length) return '';
  const daily = state.track === 'daily';
  const items = sections.map((s) => {
    const label = CAPSULE_LABELS[s.id] || s.label;
    const count = capsuleCount(data, s.id);
    const on = state.section === s.id;
    return `<button type="button" role="tab" aria-selected="${on ? 'true' : 'false'}" class="fd-ws-capsule${on ? ' fd-on' : ''}" data-fd-ws-act="section" data-fd-ws-fv="${s.id}"><span class="fd-ws-capsule-label">${s.icon} ${esc(label)}</span>${count ? `<span class="fd-ws-capsule-count">(${esc(count)})</span>` : ''}</button>`;
  }).join('');
  const info = daily ? sectionMappingInfo('daily', state.section, ctx.gs || {}) : null;
  const toggle = info && info.trackKey
    ? `<label class="fd-ws-map-switch fd-ws-capsule-switch" title="${info.enabled ? '点击关闭该板块' : '点击启用该板块'}"><input type="checkbox" class="fd-ws-map-check" data-fd-ws-act="board-track-toggle" data-fd-ws-track="${esc(info.trackKey)}"${info.enabled ? ' checked' : ''} aria-label="${info.enabled ? '关闭' : '启用'}${esc(info.name)}" /><span>${info.enabled ? '启用' : '关闭'}</span></label>`
    : '';
  const infoBtn = `<button type="button" class="fd-ws-info-btn${state.infoOpen ? ' fd-on' : ''}" data-fd-ws-act="info-open" aria-haspopup="dialog" aria-expanded="${state.infoOpen ? 'true' : 'false'}" title="查看当前板块的归属与注入机制">ⓘ 机制</button>`;
  return `<div class="fd-ws-capsulebar" data-fd-ws-capsulebar>
    <div class="fd-ws-capsules${daily ? ' fd-ws-capsules-daily' : ''}" role="tablist" aria-label="二级板块">${items}</div>
    <div class="fd-ws-capsulebar-tail">${toggle}${infoBtn}</div>
  </div>`;
}

// ---------- 权重胶囊（真源：chatState.blocks[moduleId]） ----------

const WEIGHT_CYCLE = ['off', 'x1', 'x2', 'x3'];
const WEIGHT_LABEL = { off: '关', x1: '低', x2: '中', x3: '高' };

function blockWeight(cs, id) {
  const raw = cs && cs.blocks ? cs.blocks[id] : undefined;
  return raw === 'x1' || raw === 'x2' || raw === 'x3' ? raw : 'off';
}

function weightCapsule(cs, id) {
  const w = blockWeight(cs, id);
  return `<button type="button" class="fd-ws-weight fd-ws-weight-${w}" data-fd-ws-act="weight-cycle" data-fd-ws-fv="${esc(id)}" title="点击切换权重：关 → 低 → 中 → 高 → 关" aria-label="权重 ${WEIGHT_LABEL[w]}">${WEIGHT_LABEL[w]}</button>`;
}

// ---------- 左栏目录辅助 ----------

function navOpen(state, key, fallback) {
  const groups = state.prefs && state.prefs.groups ? state.prefs.groups : {};
  const v = groups[key];
  return v === undefined ? fallback : v;
}

function navRow({ act, fv, arg, ico, name, sub, on, ghost, extra, title }) {
  // 用 div 承载行级动作：行右侧可能再嵌权重胶囊等按钮，button 套 button 是非法 HTML。
  return `<div class="fd-ws-nav-row${on ? ' fd-on' : ''}${ghost ? ' fd-ws-nav-ghost' : ''}" role="button" tabindex="0" data-fd-ws-act="${act}" data-fd-ws-fv="${esc(fv)}"${arg !== undefined ? ` data-fd-ws-arg="${esc(arg)}"` : ''}${title ? ` title="${esc(title)}"` : ''}>
    <span class="fd-ws-nav-ico">${ico}</span>
    <span class="fd-ws-nav-main"><span class="fd-ws-nav-name">${esc(name)}</span>${sub ? `<span class="fd-ws-nav-sub">${esc(sub)}</span>` : ''}</span>
    <span class="fd-ws-nav-tail">${extra || ''}</span>
  </div>`;
}

function navGroup(title, body, count, openKey, state, fallbackOpen, extraClass) {
  const open = openKey ? navOpen(state, openKey, fallbackOpen) : true;
  const caret = openKey ? `<button type="button" class="fd-ws-nav-caret" data-fd-ws-act="nav-group-toggle" data-fd-ws-fv="${esc(openKey)}" aria-expanded="${open}">${open ? '▾' : '▸'}</button>` : '';
  return `<div class="fd-ws-nav-group${extraClass ? ` ${extraClass}` : ''}"><div class="fd-ws-nav-group-title">${caret}<span class="fd-ws-nav-group-label">${title}</span>${count !== undefined ? ` <span class="fd-ws-nav-group-count">(${count})</span>` : ''}</div>${open ? `<div class="fd-ws-nav-list">${body || '<div class="fd-ws-nav-empty">暂无条目</div>'}</div>` : ''}</div>`;
}

function themeDots(t) {
  const n = t.intensity === 'intense' ? 3 : t.intensity === 'tension' ? 2 : t.intensity === 'light' ? 1 : Math.max(0, Math.min(3, Number(t.intensity) || 0));
  return n ? `<span class="fd-ws-nav-dots" aria-label="烈度 ${n}">${'●'.repeat(n)}</span>` : '';
}

function phaseMini(d) {
  const aff = arr(d.phaseAffinity);
  if (!aff.length || aff.length >= 4) return '全相';
  if (aff.length === 1) return `仅${aff[0]}`;
  return aff.join('·');
}

function moduleRow(state, cs, m) {
  const total = arr(m.cards).length;
  const enabled = arr(m.cards).filter((c) => !c._disabled).length;
  const on = state.navFilter && state.navFilter.type === 'module' && String(state.navFilter.value) === String(m.id);
  const gate = m.audience === 'solo_ok' ? ' · 👤 独处可' : m.audience === 'need_group' ? ' · 🎭 群像' : '';
  return navRow({ act: 'nav-module', fv: m.id, ico: esc(m.icon || '🃏'), name: m.name || m.id, sub: `${enabled}/${total} 条${gate}`, on, extra: `<span class="fd-ws-nav-state${enabled > 0 ? ' fd-on' : ''}" aria-hidden="true">●</span>${weightCapsule(cs, m.id)}` });
}

function themeRow(state, t) {
  const on = state.navFilter && state.navFilter.type === 'theme' && String(state.navFilter.value) === String(t.id);
  return navRow({ act: 'nav-theme', fv: t.id, ico: esc(t.icon || '📖'), name: t.name || t.id, sub: `${t.count ?? 0} 张`, on, extra: themeDots(t) });
}

function renderNav(state, data, ctx, opts = {}) {
  const cs = ctx && ctx.cs;
  const active = (type, value) => state.navFilter && state.navFilter.type === type && String(state.navFilter.value) === String(value);
  const sec = state.section;
  const q = String(state.navSearch || '').trim().toLowerCase();
  const match = (...parts) => !q || parts.some((p) => String(p || '').toLowerCase().includes(q));
  const rows = [];
  let topNew = '';
  let head = '';

  if (state.track === 'daily' && sec === 'modules') {
    topNew = `<button type="button" class="fd-ws-nav-new" data-fd-ws-act="new-custom-module">＋ 新建大类</button>`;
    head = navRow({ act: 'nav-clear', fv: 'all-modules', ico: '🗂️', name: '全部主题卡', sub: `${data.cards.length} 条`, on: !state.navFilter });
    const matched = data.modules.filter((m) => match(m.name, m.id));
    const customs = matched.filter((m) => isCustom(m));
    const positives = matched.filter((m) => !isCustom(m) && normalizePolarity(m.polarity, 'positive') !== 'negative');
    const negatives = matched.filter((m) => !isCustom(m) && normalizePolarity(m.polarity, 'positive') === 'negative');
    const groups = [
      ['✨ 我的自定义', customs, 'polarity:custom'],
      ['☀️ 正面板块', positives, 'polarity:positive'],
      ['⚡ 负面板块', negatives, 'polarity:negative'],
    ];
    for (const [title, mods, key] of groups) {
      if (!mods.length) continue;
      rows.push(navGroup(title, mods.map((m) => moduleRow(state, cs, m)).join(''), mods.length, key, state, true));
    }
    if (!rows.length) rows.push('<div class="fd-ws-nav-empty">未找到匹配的大类</div>');
  } else if (state.track === 'daily' && sec === 'slots') {
    topNew = `<button type="button" class="fd-ws-nav-new" data-fd-ws-act="new-slot">＋ 新建大类</button>`;
    head = navRow({ act: 'nav-clear', fv: 'all-slots', ico: '🧩', name: '全部槽位模板', sub: `${data.slotTemplates.length} 条`, on: !state.navFilter });
    const tables = (data.slotTables || []).filter((t) => match(t.name));
    const tableRows = tables.map((t) => navRow({
      act: 'nav-table', fv: t.name, ico: '🧩', name: t.name,
      sub: t._ghost ? '已屏蔽' : `${arr(t.words).length} 词`,
      on: active('slotTable', t.name), ghost: !!t._ghost,
    })).join('');
    rows.push(navGroup('🧩 隔离词表', tableRows, tables.length, 'nav:slottables', state, true));
  } else if (state.track === 'story' && sec === 'themes') {
    topNew = `<button type="button" class="fd-ws-nav-new" data-fd-ws-act="new-theme">＋ 新建大类</button>`;
    head = navRow({ act: 'nav-clear', fv: 'all-themes', ico: '📖', name: '全部题材招式', sub: `${data.themes.length} 条`, on: !state.navFilter && !state.phaseFilter });
    const customs = data.themes.filter((t) => isCustom(t) && match(t.name, t.id));
    if (customs.length) rows.push(navGroup('✨ 我的自定义', customs.map((t) => themeRow(state, t)).join(''), customs.length, 'themes:custom', state, true));
    const fams = new Map();
    for (const t of data.themes) {
      if (isCustom(t) || !match(t.name, t.id, t.familyName)) continue;
      const f = String(t.family || '');
      if (!f || f === 'custom') continue;
      if (!fams.has(f)) fams.set(f, { title: t.familyName || `题材组 ${f}`, list: [] });
      fams.get(f).list.push(t);
    }
    for (const [f, g] of [...fams.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0])))) {
      rows.push(navGroup(`📁 ${esc(g.title)}`, g.list.map((t) => themeRow(state, t)).join(''), g.list.length, `themes:${f}`, state, true));
    }
    if (!rows.length) rows.push('<div class="fd-ws-nav-empty">未找到匹配的题材</div>');
  } else if (state.track === 'story' && sec === 'dimensions') {
    topNew = `<button type="button" class="fd-ws-nav-new" data-fd-ws-act="new-dimension">＋ 新建大类</button>`;
    const dims = data.dimensions.filter((d) => match(d.name, d.id));
    const curId = state.navFilter && state.navFilter.type === 'item' && state.navFilter.kind === 'storyDimension'
      ? state.navFilter.id
      : (dims[0] ? dims[0].id : '');
    const body = dims.map((d) => navRow({
      act: 'nav-item', fv: 'storyDimension', arg: d.id, ico: '🎥',
      name: `${d.id} ${d.name || ''}`.trim(), sub: `${arr(d.vectors).length} 词`,
      on: String(curId) === String(d.id), extra: `<span class="fd-ws-nav-phase">${phaseMini(d)}</span>`,
    })).join('');
    rows.push(navGroup('🎥 镜头维度', body, dims.length, 'nav:storydimensions', state, true));
  } else if (state.track === 'story' && sec === 'skeletons') {
    head = navRow({ act: 'nav-clear', fv: 'all-skeletons', ico: '🦴', name: '全部结构骨架', sub: `${data.skeletons.length} 条`, on: !(state.navFilter && state.navFilter.type === 'item') });
    const curId = state.navFilter && state.navFilter.type === 'item' && state.navFilter.kind === 'skeleton' ? String(state.navFilter.id) : '';
    const matched = data.skeletons.filter((it) => match(it.name, it.id, it.rhythm));
    const fixed4 = matched.filter((it) => Number(it.fixedBeats) === 4);
    const fixed5 = matched.filter((it) => Number(it.fixedBeats) === 5);
    const free = matched.filter((it) => Number(it.fixedBeats) !== 4 && Number(it.fixedBeats) !== 5);
    const groups = [
      ['🦴 四拍结构', fixed4, 'story:sk:4'],
      ['🦴 五拍结构', fixed5, 'story:sk:5'],
      ['🧱 自由节拍', free, 'story:sk:free'],
    ];
    for (const [title, list, key] of groups) {
      if (!list.length) continue;
      const body = list.map((it) => navRow({
        act: 'nav-item', fv: 'skeleton', arg: it.id, ico: '🦴', name: it.name || it.id,
        sub: `${arr(it.beats).length} 节拍 · ${it.fixedBeats || '自由'}`, on: curId === String(it.id),
      })).join('');
      rows.push(navGroup(title, body, list.length, key, state, true));
    }
    if (!rows.length) rows.push('<div class="fd-ws-nav-empty">未找到匹配的骨架</div>');
  } else if (state.track === 'story' && sec === 'blueprints') {
    head = navRow({ act: 'nav-clear', fv: 'all-blueprints', ico: '🗺️', name: '全部蓝图', sub: `${data.blueprints.length} 条`, on: !(state.navFilter && state.navFilter.type === 'item') });
    const curId = state.navFilter && state.navFilter.type === 'item' && state.navFilter.kind === 'blueprint' ? String(state.navFilter.id) : '';
    const skName = (id) => (data.skeletons.find((s) => String(s.id) === String(id))?.name) || id || '自由骨架';
    const groups = new Map();
    for (const it of data.blueprints) {
      if (!match(it.name, it.id, it.skeletonId, skName(it.skeletonId))) continue;
      const key = String(it.skeletonId || 'free');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(it);
    }
    for (const [key, list] of groups) {
      const body = list.map((it) => navRow({
        act: 'nav-item', fv: 'blueprint', arg: it.id, ico: '🗺️', name: it.name || it.id,
        sub: `${skName(it.skeletonId)}`, on: curId === String(it.id),
      })).join('');
      rows.push(navGroup(`🗺️ ${skName(key)}`, body, list.length, `story:bp:${key}`, state, true));
    }
    if (!rows.length) rows.push('<div class="fd-ws-nav-empty">未找到匹配的蓝图</div>');
  } else if (state.track === 'story' && sec === 'twists') {
    head = navRow({ act: 'nav-clear', fv: 'all-twists', ico: '🎴', name: '全部暗线卡', sub: `${data.twists.length} 条`, on: !(state.navFilter && state.navFilter.type === 'item') });
    const curId = state.navFilter && state.navFilter.type === 'item' && state.navFilter.kind === 'twist' ? String(state.navFilter.id) : '';
    const groups = [
      ['中段突袭', 'mid_ambush', 'story:tw:mid_ambush'],
      ['双阶段埋反', 'two_stage', 'story:tw:two_stage'],
      ['尾声安可', 'finale_encore', 'story:tw:finale_encore'],
    ];
    for (const [title, lc, key] of groups) {
      const list = data.twists.filter((it) => String(it.lifecycle || '') === lc && match(it.name, it.id, it.seedCue, it.revealCue));
      if (!list.length) continue;
      const body = list.map((it) => navRow({
        act: 'nav-item', fv: 'twist', arg: it.id, ico: '🎴', name: it.name || it.id,
        sub: `${title} · ${String(it.id || '')}`, on: curId === String(it.id),
      })).join('');
      rows.push(navGroup(`🎴 ${title}`, body, list.length, key, state, true));
    }
    if (!rows.length) rows.push('<div class="fd-ws-nav-empty">未找到匹配的暗线卡</div>');
  } else if (state.track === 'story' && sec === 'endings') {
    head = navRow({ act: 'nav-clear', fv: 'all-endings', ico: '🌙', name: '全部尾声', sub: `${data.endingTones.length + data.gravityRefs.length} 条`, on: !(state.navFilter && state.navFilter.type === 'item') });
    const nf = state.navFilter && state.navFilter.type === 'item' ? state.navFilter : null;
    const tones = data.endingTones.filter((it) => match(it.name, it.id, it.cue));
    const refs = data.gravityRefs.filter((it) => match(it.text, it.group, it.groupName));
    if (tones.length) {
      rows.push(navGroup('🌙 尾声风味', tones.map((it) => navRow({
        act: 'nav-item', fv: 'endingTone', arg: it.id, ico: it.icon || '🌙', name: it.name || it.id,
        sub: '尾声风味', on: nf && nf.kind === 'endingTone' && String(nf.id) === String(it.id),
      })).join(''), tones.length, 'story:end:tone', state, true));
    }
    if (refs.length) {
      rows.push(navGroup('🧭 主轴参考', refs.map((it) => navRow({
        act: 'nav-item', fv: 'gravityRef', arg: it.id, ico: '🧭', name: firstChars(it.text || it.id, 20),
        sub: it.groupName || '主轴参考', on: nf && nf.kind === 'gravityRef' && String(nf.id) === String(it.id),
      })).join(''), refs.length, 'story:end:ref', state, true));
    }
    if (!rows.length) rows.push('<div class="fd-ws-nav-empty">未找到匹配的尾声条目</div>');
  }

  const activeFilterChip = state.navFilter
    ? `<div class="fd-ws-nav-filter"><span>当前筛选：${esc(navFilterLabel(state.navFilter))}</span><button type="button" class="fd-link-btn" data-fd-ws-act="nav-clear">清除筛选</button></div>`
    : '';
  return `<nav class="fd-ws-nav${opts.drawer ? ' fd-ws-nav-drawer-copy' : ''}" aria-label="工坊大类导航">
    <div class="fd-ws-nav-top">
      <div class="fd-ws-nav-newrow">${topNew}${opts.drawer ? '<button type="button" class="fd-link-btn fd-ws-drawer-close" data-fd-ws-act="cat-drawer-close">关闭 ✕</button>' : ''}</div>
      <label class="fd-ws-nav-search"><span aria-hidden="true">🔍</span><input type="text" data-fd-ws-navsearch autocomplete="off" placeholder="搜大类…" aria-label="筛选大类" value="${esc(state.navSearch || '')}" /></label>
      ${activeFilterChip}
    </div>
    <div class="fd-ws-cat-list" data-scroll-key="ws-cat-list">
      ${head ? `<div class="fd-ws-nav-group fd-ws-nav-group-head"><div class="fd-ws-nav-list">${head}</div></div>` : ''}
      ${rows.join('')}
    </div>
  </nav>`;
}

function navFilterLabel(nf) {
  if (!nf) return '';
  if (nf.type === 'module') return `自建大类 ${nf.value}`;
  if (nf.type === 'slotTable') return `词表 {{slot:${nf.value}}}`;
  if (nf.type === 'furnace') return `熔炉组 ${nf.value}`;
  if (nf.type === 'theme') return `自建题材 ${nf.value}`;
  if (nf.type === 'item') return `单条自建（${nf.kind}）`;
  return String(nf.value || '');
}

// ---------- 渲染：机制速览 & P1-P4 完备度 ----------

function tallyDomains(entries) {
  const map = new Map();
  for (const e of entries) {
    const list = arr(e.domains);
    if (!list.length) continue;
    for (const d of list) map.set(d, (map.get(d) || 0) + 1);
  }
  return [...map.entries()].sort((a, b) => b[1] - a[1]);
}

function buildGuide(sectionId, data, baseEntries, state) {
  const meta = SECTION_GUIDE[sectionId] || { timing: '—', pick: '—', inject: '—' };
  const stats = [];
  const domains = tallyDomains(baseEntries);
  const domainChips = domains.slice(0, 8).map(([d, n]) => `<span class="fd-ws-stat-chip">${esc(domainLabel(d))} <b>${n}</b></span>`).join('');
  switch (sectionId) {
    case 'modules': {
      const enabledMods = data.modules.filter((m) => !m._disabled).length;
      stats.push(`<span class="fd-ws-stat-line">启用大类 <b>${enabledMods}</b> / ${data.modules.length} · 生效卡片 <b>${baseEntries.filter((e) => !e.item._disabled).length}</b> / ${baseEntries.length}</span>`);
      break;
    }
    case 'slots':
      stats.push(`<span class="fd-ws-stat-line">槽位模板 <b>${data.slotTemplates.length}</b> · 可用词表 <b>${(data.slotTables || []).filter((t) => !t._ghost).length}</b>（官方 ${(data.slotTables || []).filter((t) => t.source === 'official' && !t._ghost).length} + 自建/扩展包）</span>`);
      break;
    case 'furnace':
      stats.push(`<span class="fd-ws-stat-line">熔炉组 <b>${data.furnaceList.length}</b>（4×4 左右双栏；左右/同栏撞词保存时拦截）</span>`);
      break;
    case 'contrast':
      stats.push(`<span class="fd-ws-stat-line">错频配方 <b>${data.contrastFormulas.length}</b> · 绑定模块标签 <b>${data.contrastFormulas.filter((x) => arr(x.tags).length).length}</b></span>`);
      break;
    case 'foreshadowing':
      stats.push(`<span class="fd-ws-stat-line">伏笔种子 <b>${data.foreshadowings.length}</b> · 延迟窗口 <b>${data.foreshadowings.length ? Math.min(...data.foreshadowings.map((x) => Number(x.minDelay) || 0)) : '—'}–${data.foreshadowings.length ? Math.max(...data.foreshadowings.map((x) => Number(x.maxDelay) || 0)) : '—'}</b> 轮</span>`);
      break;
    case 'negative':
      stats.push(`<span class="fd-ws-stat-line">减法条目 <b>${data.negativeConstraints.length}</b> · 带排除模块 <b>${data.negativeConstraints.filter((x) => arr(x.excludeModules).length).length}</b></span>`);
      break;
    case 'vector': {
      const enabled = data.dailyVectors.filter((v) => !v._disabled);
      const weight = enabled.reduce((n, v) => n + (Number(v.weight) || 0), 0);
      stats.push(`<span class="fd-ws-stat-line">启用维度 <b>${enabled.length}</b> / ${data.dailyVectors.length} · 总权重 <b>${weight.toFixed(1)}</b></span>`);
      break;
    }
    case 'themes': {
      const enabled = data.themes.filter((t) => !t._disabled);
      const phaseCounts = P1_P4.map((p) => ({ p, cards: enabled.reduce((n, t) => n + arr(t.phases?.[p]).length, 0), themes: enabled.filter((t) => arr(t.phases?.[p]).length > 0).length }));
      const missing = phaseCounts.filter((x) => x.cards === 0).map((x) => x.p);
      const incomplete = enabled.filter((t) => P1_P4.some((p) => arr(t.phases?.[p]).length === 0));
      if (missing.length) stats.push(`<span class="fd-ws-stat-line fd-ws-stat-warn">⚠️ 缺相提示：${missing.join(' / ')} 当前没有题材卡，抽到对应节拍时会向相邻相位借牌；建议每相位至少补 2 张。</span>`);
      else stats.push(`<span class="fd-ws-stat-line fd-ws-stat-ok">✅ P1–P4 四相位齐备：${phaseCounts.map((x) => `${x.p} ${x.cards} 张`).join(' · ')}</span>`);
      if (incomplete.length) stats.push(`<span class="fd-ws-stat-line fd-ws-stat-warn">🪶 ${incomplete.length} 个启用的题材有缺相：${incomplete.slice(0, 3).map((t) => `${esc(t.name || t.id)}（缺 ${P1_P4.filter((p) => !arr(t.phases?.[p]).length).join('/')}）`).join('、')}${incomplete.length > 3 ? ' 等' : ''}；可在题材编辑页逐相位补卡。</span>`);
      stats.push(`<span class="fd-ws-stat-line">启用题材 <b>${enabled.length}</b> / ${data.themes.length} · 题材卡合计 <b>${phaseCounts.reduce((n, x) => n + x.cards, 0)}</b> 张</span>`);
      break;
    }
    case 'dimensions': {
      const aff = P1_P4.map((p) => ({ p, n: data.dimensions.filter((d) => arr(d.phaseAffinity).includes(p)).length }));
      stats.push(`<span class="fd-ws-stat-line">镜头维度 <b>${data.dimensions.length}</b> · 词条合计 <b>${data.dimensions.reduce((n, d) => n + arr(d.vectors).length, 0)}</b></span>`);
      stats.push(`<span class="fd-ws-stat-line">相位亲和分布：${aff.map((x) => `${x.p} ${x.n}`).join(' · ')}</span>`);
      break;
    }
    case 'skeletons': {
      const beatsTotal = data.skeletons.reduce((n, s) => n + arr(s.beats).length, 0);
      const anchors = data.skeletons.reduce((n, s) => n + arr(s.beats).filter((b) => b.isTwistAnchor).length, 0);
      stats.push(`<span class="fd-ws-stat-line">骨架 <b>${data.skeletons.length}</b> · 节拍合计 <b>${beatsTotal}</b> · 暗牌锚点 <b>${anchors}</b></span>`);
      break;
    }
    case 'blueprints': {
      const sk = new Set(); const th = new Set();
      for (const b of data.blueprints) { if (b.skeletonId) sk.add(b.skeletonId); for (const t of arr(b.themes)) if (t?.id) th.add(t.id); }
      stats.push(`<span class="fd-ws-stat-line">蓝图 <b>${data.blueprints.length}</b> · 引用骨架 <b>${sk.size}</b> 种 · 引用题材 <b>${th.size}</b> 个</span>`);
      break;
    }
    case 'twists': {
      const lc = ['mid_ambush', 'two_stage', 'finale_encore'].map((k) => ({ k, n: data.twists.filter((t) => t.lifecycle === k).length }));
      stats.push(`<span class="fd-ws-stat-line">暗牌 <b>${data.twists.length}</b> · ${lc.map((x) => `${lifecycleLabel(x.k)} ${x.n}`).join(' · ')}</span>`);
      break;
    }
    case 'endings':
      stats.push(`<span class="fd-ws-stat-line">尾声风味 <b>${data.endingTones.length}</b> · 主轴参考 <b>${data.gravityRefs.length}</b></span>`);
      break;
    default:
      break;
  }
  return { meta, stats, domainChips };
}

function renderPhaseBar(data, state) {
  const enabled = data.themes.filter((t) => !t._disabled);
  const active = state.phaseFilter;
  const tabs = PHASE_META.map((m) => {
    const cards = enabled.reduce((n, t) => n + arr(t.phases?.[m.id]).length, 0);
    const themes = enabled.filter((t) => arr(t.phases?.[m.id]).length > 0).length;
    const on = active === m.id;
    return `<button type="button" class="fd-ws-phase-tab fd-ws-phase-${m.id}${on ? ' fd-on' : ''}${cards === 0 ? ' fd-ws-phase-tab-empty' : ''}" data-fd-ws-act="phase" data-fd-ws-fv="${m.id}" aria-pressed="${on ? 'true' : 'false'}" title="点击只看 ${m.id} 相位题材卡（再点一次取消）">
      <span class="fd-ws-phase-tab-head"><b>${m.id} ${m.short}</b><span>${m.share}</span></span>
      <span class="fd-ws-phase-tab-usage">${esc(m.usage)}</span>
      <span class="fd-ws-phase-tab-count">${cards} 张 · ${themes}/${enabled.length} 题材</span>
    </button>`;
  }).join('');
  const missing = PHASE_META.filter((m) => enabled.every((t) => arr(t.phases?.[m.id]).length === 0)).map((m) => m.id);
  const incomplete = enabled.filter((t) => P1_P4.some((p) => arr(t.phases?.[p]).length === 0));
  let hint = '';
  if (!enabled.length) hint = '<span class="fd-ws-phase-hint fd-ws-phase-hint-warn">当前没有启用中的题材；新建一个自建题材并按 P1–P4 补卡。</span>';
  else if (missing.length) hint = `<span class="fd-ws-phase-hint fd-ws-phase-hint-warn">🪶 缺相温和提示：${missing.join(' / ')} 暂无题材卡，抽到对应节拍会向相邻相位借牌；点上方相位 Tab 可直接查看并补充。</span>`;
  else if (incomplete.length) hint = `<span class="fd-ws-phase-hint">🪶 ${incomplete.length} 个题材有缺相（${incomplete.slice(0, 3).map((t) => esc(t.name || t.id)).join('、')}${incomplete.length > 3 ? ' 等' : ''}）；补齐后该题材的相位覆盖更完整。</span>`;
  else hint = '<span class="fd-ws-phase-hint">✅ P1–P4 四相位均有题材卡；点相位 Tab 可按相位查看题材卡。</span>';
  return `<div class="fd-ws-phasebar" aria-label="P1-P4 完备度与相位筛选">
    <div class="fd-ws-phasebar-head"><strong>🎯 P1–P4 完备度</strong><span class="fd-ws-hint">点击相位 Tab 只显示该相位的题材卡；分布建议 25% / 30% / 25% / 20%</span>${active ? `<button type="button" class="fd-link-btn" data-fd-ws-act="phase" data-fd-ws-fv="${active}">取消只看 ${active}</button>` : ''}</div>
    <div class="fd-ws-phase-tabs">${tabs}</div>
    ${hint}
  </div>`;
}

function renderQuickBar(sectionId, data, baseEntries, state) {
  const { meta, stats, domainChips } = buildGuide(sectionId, data, baseEntries, state);
  const open = !!state.guideOpen;
  return `<section class="fd-ws-quick${open ? ' fd-open' : ''}" aria-label="机制速览">
    <div class="fd-ws-quick-head">
      <span class="fd-ws-quick-summary"><span class="fd-ws-quick-ico" aria-hidden="true">⚡</span>${esc(meta.timing)}</span>
      <button type="button" class="fd-ws-quick-toggle" data-fd-ws-act="guide-toggle" aria-expanded="${open ? 'true' : 'false'}">${open ? '收起详情 ▴' : '展开详情与域命中 ▾'}</button>
    </div>
    ${open ? `<div class="fd-ws-quick-body">
      <div class="fd-ws-quick-grid">
        <div class="fd-ws-quick-cell"><span class="fd-ws-quick-k">⏱ 触发时机</span><p>${esc(meta.timing)}</p></div>
        <div class="fd-ws-quick-cell"><span class="fd-ws-quick-k">🎲 抽选方式</span><p>${esc(meta.pick)}</p></div>
        <div class="fd-ws-quick-cell"><span class="fd-ws-quick-k">📮 注入去向</span><p>${esc(meta.inject)}</p></div>
        <div class="fd-ws-quick-cell"><span class="fd-ws-quick-k">🎯 域命中统计</span><div class="fd-ws-quick-domains">${domainChips || '<span class="fd-ws-hint">该板块不绑定域（全域生效）</span>'}</div></div>
      </div>
      ${sectionId === 'foreshadowing' ? `<div class="fd-ws-foreshadow-pick">
        <span class="fd-ws-quick-k">🧪 伏笔试演模式</span>
        <div class="fd-ws-mode-seg" role="group" aria-label="伏笔试演模式">
          <button type="button" class="fd-ws-mode-btn${normalizeForeshadowMode(state?.foreshadowMode) === 'plant' ? ' fd-on' : ''}" data-fd-ws-act="foreshadow-mode" data-fd-ws-fv="plant" aria-pressed="${normalizeForeshadowMode(state?.foreshadowMode) === 'plant' ? 'true' : 'false'}">🌱 试演埋笔 <small>stage1 · L1 · foreshadowPlanted</small></button>
          <button type="button" class="fd-ws-mode-btn${normalizeForeshadowMode(state?.foreshadowMode) === 'recover' ? ' fd-on' : ''}" data-fd-ws-act="foreshadow-mode" data-fd-ws-fv="recover" aria-pressed="${normalizeForeshadowMode(state?.foreshadowMode) === 'recover' ? 'true' : 'false'}">🌾 试演回收 <small>trend 分支 · L2 · foreshadow</small></button>
        </div>
        <span class="fd-ws-hint">选好后点卡片上的「🧪 试演」：先只读合成真实总令，再尝试挂起下一轮；两条路都会带上所选模式，可随时在试演面板切换。</span>
      </div>` : ''}
      <div class="fd-ws-quick-stats">${stats.join('')}</div>
    </div>` : ''}
  </section>`;
}

function renderTrialPanel(trial) {
  if (!trial || !trial.open) return '';
  const isForeshadow = trial.kind === 'foreshadowing';
  const fmode = normalizeForeshadowMode(trial.foreshadowMode);
  const status = trial.loading
    ? '<span class="fd-ws-trial-loading">⏳ 正在合成真实导演总令…</span>'
    : trial.error
      ? `<span class="fd-ws-trial-err">❌ ${esc(trial.error)}</span>`
      : trial.ok === false
        ? `<span class="fd-ws-trial-err">⚠️ ${esc(trial.message || '试演未通过')}</span>`
        : trial.mode === 'arm'
          ? `<span class="fd-ws-trial-ok">${trial.armed === false ? 'ℹ️' : '✅'} ${esc(trial.message || (trial.armed === false ? '已计算，但未挂起' : '已挂起，等待下一轮生效'))}</span>`
          : `<span class="fd-ws-trial-ok">✅ ${esc(trial.message || '试演预览已生成')}</span>`;
  const prompt = trial.prompt || trial.payload?.prompt || '';
  const fmodeLabel = fmode === 'recover' ? '回收' : '埋笔';
  const modeLabel = isForeshadow
    ? `${trial.mode === 'arm' ? '挂起下一轮' : '只读预览'} · ${fmodeLabel}`
    : (trial.mode === 'arm' ? '挂起下一轮' : '只读预览');
  const seg = isForeshadow
    ? `<div class="fd-ws-trial-modes" role="group" aria-label="伏笔试演模式">
        <button type="button" class="fd-ws-mode-btn${fmode === 'plant' ? ' fd-on' : ''}" data-fd-ws-act="trial-foreshadow" data-fd-ws-fv="plant" aria-pressed="${fmode === 'plant' ? 'true' : 'false'}"${trial.loading ? ' disabled' : ''}>🌱 试演埋笔 <small>stage1 · L1 · foreshadowPlanted</small></button>
        <button type="button" class="fd-ws-mode-btn${fmode === 'recover' ? ' fd-on' : ''}" data-fd-ws-act="trial-foreshadow" data-fd-ws-fv="recover" aria-pressed="${fmode === 'recover' ? 'true' : 'false'}"${trial.loading ? ' disabled' : ''}>🌾 试演回收 <small>trend 分支 · L2 · foreshadow</small></button>
      </div>`
    : '';
  const enableBtn = trial.canEnable && trial.ok === false
    ? '<button type="button" class="fd-btn fd-btn-primary" data-fd-ws-act="trial-enable">🔓 一键开启并重试</button>'
    : '';
  return `<section class="fd-ws-trial${trial.ok === false || trial.error ? ' fd-ws-trial-bad' : ''}" aria-label="试演结果">
    <div class="fd-ws-trial-head">
      <div><strong>🧪 试演 · ${esc(trial.label || '')}</strong><span class="fd-ws-badge ${trial.mode === 'arm' ? 'fd-ws-badge-override' : 'fd-ws-badge-official'}">${esc(modeLabel)}</span>${trial.summary ? `<span class="fd-ws-hint">${esc(trial.summary)}</span>` : ''}</div>
      <div class="fd-ws-trial-ops">${enableBtn}${prompt ? `<button type="button" class="fd-btn" data-fd-ws-act="trial-copy">📋 复制总令</button>` : ''}<button type="button" class="fd-btn fd-btn-ghost" data-fd-ws-act="trial-close">关闭</button></div>
    </div>
    ${seg}
    <div class="fd-ws-trial-status">${status}</div>
    ${prompt ? `<pre class="fd-ws-trial-prompt">${esc(prompt)}</pre>` : ''}
  </section>`;
}

// ---------- 渲染：扩展包 & AI 制卡中心 ----------

function packOverview(pack) {
  const daily = obj(pack?.daily);
  const story = obj(pack?.storyArc);
  let dailyCount = 0;
  for (const k of DAILY_PACK_KEYS) dailyCount += k === 'slotTables' ? Object.keys(obj(daily[k])).length : arr(daily[k]).length;
  let storyCount = 0;
  for (const k of STORY_PACK_KEYS) storyCount += arr(story[k]).length;
  let bytes = 0;
  try { bytes = byteSize(JSON.stringify(pack)); } catch { bytes = 0; }
  return { dailyCount, storyCount, total: dailyCount + storyCount, kb: Math.round((bytes / 1024) * 10) / 10, bytes };
}

function packSectionRows(pack) {
  const rows = [];
  const daily = obj(pack?.daily);
  const story = obj(pack?.storyArc);
  const dailyLabels = { customModules: '自定义大类', cards: '日常卡', slotTables: '隔离词表', slots: '槽位模板', furnaces: '灵感熔炉', contrasts: '错频对撞', foreshadowings: '分支伏笔', negatives: '导演减法', vectors: '日常叙事镜头' };
  const storyLabels = { customThemes: '故事链题材', themeCards: '题材卡', vectors: '镜头维度/词条', skeletons: '结构骨架', blueprints: '一键蓝图', twists: '分阶段暗牌', endingTones: '尾声风味', gravityRefs: '主轴参考', customSubplots: '自定义暗线卡' };
  for (const k of DAILY_PACK_KEYS) {
    const n = k === 'slotTables' ? Object.keys(obj(daily[k])).length : arr(daily[k]).length;
    if (n) rows.push({ key: `daily.${k}`, label: dailyLabels[k] || k, count: n });
  }
  for (const k of STORY_PACK_KEYS) {
    const n = arr(story[k]).length;
    if (n) rows.push({ key: `storyArc.${k}`, label: storyLabels[k] || k, count: n });
  }
  return rows;
}

function computeImportDiff(pack, data, oldPack) {
  // 粗略对比：与合并库已有 ID 冲突视为「覆盖/更新」，其余为「新增」；同 packId 升级时与旧包对比。
  const existing = new Set();
  for (const m of data.modules) { existing.add(m.id); for (const c of m.cards) existing.add(c.id); }
  for (const x of data.slotTemplates) existing.add(x.id);
  for (const x of data.contrastFormulas) existing.add(x.id);
  for (const x of data.foreshadowings) existing.add(x.id);
  for (const x of data.negativeConstraints) existing.add(x.id);
  for (const x of data.dailyVectors) existing.add(x.id);
  for (const x of data.themes) { existing.add(x.id); for (const p of P1_P4) for (const c of arr(x.phases[p])) existing.add(c.id); }
  for (const x of data.dimensions) { existing.add(x.id); for (const v of arr(x.vectors)) existing.add(v.id); }
  for (const x of [...data.skeletons, ...data.blueprints, ...data.twists, ...data.endingTones, ...data.gravityRefs]) existing.add(x.id);
  const oldIds = new Set();
  if (oldPack) {
    for (const k of DAILY_PACK_KEYS) { if (k === 'slotTables') Object.keys(obj(oldPack.daily?.[k])).forEach((x) => oldIds.add(x)); else arr(oldPack.daily?.[k]).forEach((x) => x?.id && oldIds.add(x.id)); }
    for (const k of STORY_PACK_KEYS) arr(oldPack.storyArc?.[k]).forEach((x) => x?.id && oldIds.add(x.id));
  }
  const rows = [];
  let added = 0; let updated = 0;
  const countIds = (k, list, scope) => {
    if (!list.length) return;
    const a = list.filter((id) => !existing.has(id) && !oldIds.has(id)).length;
    const u = list.filter((id) => existing.has(id) || oldIds.has(id)).length;
    added += a; updated += u;
    rows.push({ key: `${scope}.${k}`, label: k, added: a, updated: u, total: list.length });
  };
  for (const k of DAILY_PACK_KEYS) {
    if (k === 'slotTables') {
      const names = Object.keys(obj(pack.daily?.[k]));
      if (names.length) { countIds(k, names, 'daily'); }
    } else {
      countIds(k, arr(pack.daily?.[k]).map((x) => x?.id).filter(Boolean), 'daily');
    }
  }
  for (const k of STORY_PACK_KEYS) countIds(k, arr(pack.storyArc?.[k]).map((x) => x?.id).filter(Boolean), 'storyArc');
  return { rows, added, updated };
}

function packActiveRefs(cs, pack) {
  const arc = cs?.activeArc;
  if (!arc || typeof arc !== 'object') return [];
  const hits = [];
  const selected = new Set(arr(arc.selectedThemes).map((t) => (typeof t === 'string' ? t : t?.id)).filter(Boolean));
  for (const t of arr(pack?.storyArc?.customThemes)) if (selected.has(t.id)) hits.push(`题材「${t.name || t.id}」`);
  for (const s of arr(pack?.storyArc?.skeletons)) if (arc.skeletonId === s.id) hits.push(`骨架「${s.name || s.id}」`);
  if (arc.twist?.id) for (const t of arr(pack?.storyArc?.twists)) if (arc.twist.id === t.id) hits.push(`暗牌「${t.name || t.id}」`);
  for (const e of arr(pack?.storyArc?.endingTones)) if (arc.endingTone === e.id) hits.push(`尾声「${e.name || e.id}」`);
  return [...new Set(hits)];
}

function renderAiPanel(state, ctx, data) {
  const ai = state.pack.ai;
  const sel = new Set(ai.selections);
  const groups = [
    { id: 'daily', label: '🧰 日常工坊板块' },
    { id: 'storyArc', label: '📖 故事链工坊板块' },
  ];
  const checks = groups.map((g) => `<div class="fd-ws-ai-group"><div class="fd-ws-ai-group-title">${g.label}</div><div class="fd-ws-chips">${AI_PROMPT_SECTIONS.filter((s) => s.group === g.id).map((s) => `<label class="fd-ws-check-chip${sel.has(s.id) ? ' fd-on' : ''}" title="${esc(s.hint)}"><input type="checkbox" id="fd_ws_ai_${s.id}" data-fd-ws-ai-section="${s.id}"${sel.has(s.id) ? ' checked' : ''} /><span>${esc(s.label)}</span></label>`).join('')}</div></div>`).join('');
  const output = ai.output || '';
  return `<section class="fd-ws-pack-panel" id="fd_ws_ai_panel">
    <div class="fd-ws-pack-panel-head">
      <div><h3>🧠 AI 扩充提示词生成器</h3><p class="fd-ws-hint">把当前合并库的真实域 / 槽位词表名 / 模块与骨架 ID 和写作规范拼成一段规格，粘贴给外部 AI 生成可导入的 FateWeavePack v1 JSON。这里只负责「扩充词库」的提示词，不参与剧情生成。</p></div>
    </div>
    <div class="fd-ws-ai-form">
      ${checks}
      <label class="fd-ws-field"><span class="fd-ws-label">主题方向（可选）</span>
        <input class="fd-ws-input" id="fd_ws_ai_direction" type="text" data-fd-ws-ai-direction value="${esc(ai.direction)}" placeholder="例如：雨夜旧书店里的旧信与重逢；想补充日常卡、题材与暗牌" maxlength="200" autocomplete="off" />
      </label>
      <div class="fd-ws-btn-row">
        <button type="button" class="fd-btn" data-fd-ws-act="ai-generate">✨ 生成 / 刷新提示词</button>
        <button type="button" class="fd-btn fd-btn-primary" data-fd-ws-act="ai-copy">📋 一键复制 AI 扩充规格提示词</button>
        <button type="button" class="fd-btn fd-btn-ghost" data-fd-ws-act="ai-reset">↺ 恢复默认勾选</button>
        <span class="fd-ws-hint">已选 ${sel.size} 个板块；示例 JSON 只包含已选板块并自动补齐引用目标，可直接通过导入预检。</span>
      </div>
      <label class="fd-ws-field"><span class="fd-ws-label">提示词预览（可手动全选复制）</span>
        <textarea class="fd-ws-textarea fd-ws-ai-output" id="fd_ws_ai_output" readonly rows="8" placeholder="点「生成 / 刷新提示词」或直接点「一键复制」生成。">${esc(output)}</textarea>
      </label>
    </div>
  </section>`;
}

function renderImportPanel(state, ctx, data) {
  const imp = state.pack.import;
  const res = imp.result;
  const oldPack = res?.packId ? data.packs[res.packId] : null;
  const bytes = res?.stats?.bytes ?? (imp.raw ? byteSize(imp.raw) : 0);
  const kb = Math.round((bytes / 1024) * 10) / 10;
  const errors = arr(res?.errors);
  const warnings = arr(res?.warnings);
  const blocked = Boolean(res && (res.ok === false || errors.length > 0));
  const bigPack = bytes > 256 * 1024;
  let resultHtml = '';
  if (imp.error) resultHtml += `<div class="fd-ws-errors" role="alert">❌ ${esc(imp.error)}</div>`;
  if (res) {
    const diff = computeImportDiff(res.pack || {}, data, oldPack);
    const info = `<div class="fd-ws-import-info">
      <div class="fd-ws-import-title"><strong>${esc(res.packName || '（未命名包）')}</strong><span class="fd-ws-badge fd-ws-badge-official">${esc(res.packId || '无 packId')}</span><span class="fd-ws-chip">v${esc(res.version || '?')}</span><span class="fd-ws-chip">${diff.rows.reduce((n, r) => n + r.total, 0)} 条</span><span class="fd-ws-chip">${kb} KB</span></div>
      <div class="fd-ws-import-diff">${diff.rows.map((r) => `<span class="fd-ws-stat-chip">${esc(r.label)}：新增 <b>${r.added}</b>${r.updated ? ` / 覆盖或更新 <b>${r.updated}</b>` : ''}</span>`).join('') || '<span class="fd-ws-hint">包内没有可识别的板块条目</span>'}</div>
      <div class="fd-ws-hint">合计：新增 ${diff.added} 条 · 覆盖/更新 ${diff.updated} 条${oldPack ? ` · 同 packId 已安装（v${esc(oldPack.version || '?')} → v${esc(res.version || '?')}）：将按无损升级合并，保留你的向量权重与屏蔽记录` : ' · 新扩展包：追加到「我的扩展包」'}</div>
    </div>`;
    resultHtml += info;
    if (oldPack) resultHtml += `<div class="fd-ws-notice">♻️ 检测到同 packId「${esc(res.packId)}」已安装：确认导入会保留旧包启用状态、镜头维权重、屏蔽记录，以及新包中没有的旧条目（无损升级）。</div>`;
    if (bigPack) resultHtml += `<div class="fd-ws-warn-box">⚠️ 温和提示：包体积约 ${kb} KB，超过 256 KB。导入后首次合并与渲染会变慢，建议拆分为多个小包或精简重复条目；不影响继续导入。</div>`;
    if (blocked) resultHtml += `<div class="fd-ws-errors" role="alert"><strong>🚫 预检未通过：存在 ${errors.length} 条阻断错误，禁止强行导入。</strong>${errors.slice(0, 30).map((e) => `<div class="fd-ws-err-line"><code>${esc(e.path || '$')}</code> ${esc(e.message || '')}</div>`).join('')}${errors.length > 30 ? `<div>… 另有 ${errors.length - 30} 条错误</div>` : ''}</div>`;
    if (warnings.length) resultHtml += `<div class="fd-ws-warn-box"><strong>🟡 软建议 ${warnings.length} 条（不阻断；确认导入即视为接受）</strong><ul>${warnings.slice(0, 20).map((w) => `<li><code>${esc(w.path || '$')}</code> ${esc(w.message || '')}</li>`).join('')}${warnings.length > 20 ? `<li>… 另有 ${warnings.length - 20} 条软建议</li>` : ''}</ul></div>`;
    if (!blocked && !warnings.length) resultHtml += `<div class="fd-ws-lint-ok">✅ 预检通过：没有阻断错误，也没有软建议，可以导入。</div>`;
    else if (!blocked) resultHtml += `<div class="fd-ws-lint-ok">✅ 预检通过（无阻断错误）；${warnings.length} 条软建议可确认后忽略。</div>`;
  }
  const confirmLabel = blocked || !res ? '✅ 确认导入' : warnings.length ? `✅ 忽略 ${warnings.length} 条黄标建议并确认导入` : '✅ 确认导入';
  return `<section class="fd-ws-pack-panel" id="fd_ws_import_panel">
    <div class="fd-ws-pack-panel-head">
      <div><h3>📥 导入扩展包</h3><p class="fd-ws-hint">粘贴 FateWeavePack v1 JSON 或选择 .json 文件 → 预检清单 → 确认保存到 \`gs.workshop.packs\` 并热装载。阻断错误禁止强行导入；软建议黄标可确认；>256KB 给温和提示。</p></div>
    </div>
    <div class="fd-ws-import-form">
      <label class="fd-ws-field"><span class="fd-ws-label">粘贴 JSON（支持 \`\`\`json 代码块与前后说明文字）</span>
        <textarea class="fd-ws-textarea" id="fd_ws_import_raw" data-fd-ws-import-raw rows="6" placeholder='{"schema":"fate_weave_pack_v1","packId":"my_pack","name":"我的扩充包",...}' maxlength="2000000">${esc(imp.raw || '')}</textarea>
      </label>
      <div class="fd-ws-btn-row">
        <label class="fd-btn fd-ws-file-btn">📂 选择 .json 文件<input type="file" id="fd_ws_import_file" class="fd-ws-file" data-fd-ws-import-file accept=".json,application/json" /></label>
        ${imp.fileName ? `<span class="fd-ws-hint">已读取文件：${esc(imp.fileName)}</span>` : ''}
        <button type="button" class="fd-btn fd-btn-primary" data-fd-ws-act="import-check">🔍 预检</button>
        <button type="button" class="fd-btn" data-fd-ws-act="import-confirm"${blocked || !res ? ' disabled' : ''}>${confirmLabel}</button>
        <button type="button" class="fd-btn fd-btn-ghost" data-fd-ws-act="import-clear">清空</button>
      </div>
      ${resultHtml}
      <div class="fd-ws-hint">导入规则：不同 packId 追加为新扩展包；同 packId 覆盖/无损升级（保留权重、屏蔽与旧包独有条目）；本地创作包不受影响。</div>
    </div>
  </section>`;
}

function renderPackList(state, ctx, data) {
  const packs = data.packs || {};
  const order = [];
  if (packs[LOCAL_USER_PACK_ID]) order.push(LOCAL_USER_PACK_ID);
  for (const id of Object.keys(packs)) if (id !== LOCAL_USER_PACK_ID) order.push(id);
  const rows = order.map((pid) => {
    const pack = packs[pid];
    if (!pack || typeof pack !== 'object') return '';
    const ov = packOverview(pack);
    const isLocal = pid === LOCAL_USER_PACK_ID;
    const enabled = pack.enabled !== false;
    const refs = packActiveRefs(ctx.cs, pack);
    const pending = state.pendingUninstall === pid;
    const pendingDelete = state.pendingDelete === `pack:${pid}`;
    const isLocalPending = pendingDelete;
    return `<article class="fd-ws-pack-card${enabled ? '' : ' fd-ws-pack-off'}" data-fd-ws-pack="${esc(pid)}">
      <div class="fd-ws-pack-card-head">
        <div class="fd-ws-pack-card-title"><span class="fd-ws-pack-ico">${isLocal ? '🏠' : '📦'}</span><strong>${esc(pack.name || pid)}</strong>
          <span class="fd-ws-badge ${isLocal ? 'fd-ws-badge-custom' : 'fd-ws-badge-official'}">${isLocal ? '本地创作' : '导入包'}</span>
          <span class="fd-ws-badge ${enabled ? 'fd-ws-badge-ok' : 'fd-ws-badge-off'}">${enabled ? '启用中' : '已停用'}</span>
          <span class="fd-ws-chip">${esc(pid)}</span><span class="fd-ws-chip">v${esc(pack.version || '1.0.0')}</span>
        </div>
        <div class="fd-ws-pack-card-ops">
          <button type="button" class="fd-btn" data-fd-ws-act="pack-toggle" data-fd-ws-fv="${esc(pid)}">${enabled ? '⏸ 停用' : '▶ 启用'}</button>
          <button type="button" class="fd-btn" data-fd-ws-act="pack-export" data-fd-ws-fv="${esc(pid)}">⬇ 导出 JSON</button>
          <button type="button" class="fd-btn fd-btn-ghost" data-fd-ws-act="pack-copy" data-fd-ws-fv="${esc(pid)}">📋 复制 JSON</button>
          ${isLocal ? '' : `<button type="button" class="fd-btn ${pending || isLocalPending ? 'fd-ws-act-danger' : 'fd-btn-ghost'}" data-fd-ws-act="pack-uninstall" data-fd-ws-fv="${esc(pid)}">${pending ? '⚠️ 确认卸载（会移除该包全部条目）' : '🗑 卸载'}</button>`}
        </div>
      </div>
      <div class="fd-ws-pack-card-meta"><span class="fd-ws-chip">${ov.total} 条</span><span class="fd-ws-chip">约 ${ov.kb} KB</span><span class="fd-ws-chip">日常 ${ov.dailyCount} · 故事链 ${ov.storyCount}</span>${isLocal ? '<span class="fd-ws-hint">本地创作随工坊保存，不可卸载；可导出分享。</span>' : ''}</div>
      <div class="fd-ws-pack-card-sections">${packSectionRows(pack).map((r) => `<span class="fd-ws-stat-chip">${esc(r.label)} <b>${r.count}</b></span>`).join('') || '<span class="fd-ws-hint">空包</span>'}</div>
      ${pending ? `<div class="fd-ws-notice fd-ws-notice-strong">⚠️ 当前故事链正引用该包的 ${esc(refs.slice(0, 4).join('、'))}${refs.length > 4 ? ' 等' : ''}；卸载后本局引用会失效。再次点击「确认卸载」才会移除。</div>` : ''}
      ${!isLocal && !pending && refs.length ? `<div class="fd-ws-hint">当前故事链正在引用：${esc(refs.slice(0, 4).join('、'))}${refs.length > 4 ? ' 等' : ''}（卸载时会二次确认）。</div>` : ''}
    </article>`;
  }).join('');
  return `<section class="fd-ws-pack-panel" id="fd_ws_pack_list">
    <div class="fd-ws-pack-panel-head">
      <div><h3>🗂️ 我的扩展包（${order.length}）</h3><p class="fd-ws-hint">本地创作 + 导入包统一管理：启用/停用即时热装载；导出为归一化 FateWeavePack v1 JSON；卸载非内置包会清理其屏蔽记录；若当前故事链引用该包题材会二次确认。</p></div>
    </div>
    <div class="fd-ws-pack-list">${rows || '<div class="fd-ws-empty">还没有扩展包；可在上方导入或直接新建自定义条目（会自动写入本地创作包）。</div>'}</div>
  </section>`;
}

function renderPackCenter(state, ctx) {
  const data = ctx.data;
  const compatView = state.compatView === 'cards' ? 'cards' : 'packs';
  const subtabs = `<div class="fd-ws-pack-subtabs" role="tablist" aria-label="扩展包与旧卡池"><button type="button" role="tab" aria-selected="${compatView === 'packs' ? 'true' : 'false'}" class="fd-ws-pack-subtab${compatView === 'packs' ? ' fd-on' : ''}" data-fd-ws-act="pack-view" data-fd-ws-fv="packs">📦 扩展包 & AI 制卡</button><button type="button" role="tab" aria-selected="${compatView === 'cards' ? 'true' : 'false'}" class="fd-ws-pack-subtab${compatView === 'cards' ? ' fd-on' : ''}" data-fd-ws-act="pack-view" data-fd-ws-fv="cards">🃏 旧卡池（兼容）</button></div>`;
  const body = compatView === 'cards'
    ? `${typeof ctx.renderLegacyPane === 'function' ? ctx.renderLegacyPane('cards') : '<div class="fd-ws-empty">旧卡池迁移模块暂不可用。</div>'}`
    : `${renderAiPanel(state, ctx, data)}${renderImportPanel(state, ctx, data)}${renderPackList(state, ctx, data)}`;
  return `<div class="fd-ws-pack">
    <div class="fd-ws-pack-hero">
      <div><h2 class="fd-ws-pack-title">📦 扩展包 & AI 制卡中心</h2><p class="fd-ws-hint">AI 只负责扩充词库：生成规格提示词 → 复制给外部 AI → 把返回的 FateWeavePack v1 JSON 粘贴回导入预检。所有导入内容只写入 \`gs.workshop.packs\`，不会改动官方词库或把官方词库拷进设置。</p></div>
      <div class="fd-ws-pack-stats"><span class="fd-ws-stat-chip">本地自建 <b>${(data.slotTables || []).length && data.packs[LOCAL_USER_PACK_ID] ? packOverview(data.packs[LOCAL_USER_PACK_ID]).total : 0}</b> 条</span><span class="fd-ws-stat-chip">扩展包 <b>${Object.keys(data.packs || {}).filter((id) => id !== LOCAL_USER_PACK_ID).length}</b> 个</span><span class="fd-ws-stat-chip">启用中 <b>${Object.values(data.packs || {}).filter((p) => p && p.enabled !== false).length}</b> 个</span></div>
    </div>
    ${subtabs}
    ${compatView === 'cards' ? `<div class="fd-ws-legacy-wrap">${body}</div>` : body}
  </div>`;
}

// ---------- 渲染：画布布局 ----------

function boardTitle(sectionId, state, data) {
  const sec = SECTION_MAP[sectionId];
  if (!sec) return { icon: '📇', label: '条目', sub: '' };
  if (sectionId === 'vector' && data) {
    const total = arr(data.dailyVectors).length;
    const custom = arr(data.dailyVectors).filter((v) => isCustom(v)).length;
    const builtin = Math.max(0, total - custom);
    return {
      icon: sec.icon,
      label: custom > 0 ? `${sec.label} (${builtin}+${custom})` : `${sec.label} (${total})`,
      sub: `日常镜头维度与权重（内置 ${builtin} + 自建 ${custom}）`,
    };
  }
  if (sectionId === 'dimensions' && data) {
    const total = arr(data.dimensions).length;
    const custom = arr(data.dimensions).filter((d) => isCustom(d)).length;
    const builtin = Math.max(0, total - custom);
    return {
      icon: sec.icon,
      label: custom > 0 ? `故事链 ${builtin}+${custom} 维镜头` : `故事链 ${total} 维镜头`,
      sub: `镜头维度 × 词条（内置 ${builtin} + 自建 ${custom}，共 ${total}）`,
    };
  }
  return { icon: sec.icon, label: sec.label, sub: sec.sub };
}

function boardBtn(act, fv, label, primary, arg) {
  return `<button type="button" class="fd-btn${primary ? ' fd-btn-primary' : ''}" data-fd-ws-act="${act}"${fv !== undefined && fv !== null && fv !== '' ? ` data-fd-ws-fv="${esc(fv)}"` : ''}${arg !== undefined ? ` data-fd-ws-arg="${esc(arg)}"` : ''}>${label}</button>`;
}

/** 每个板块右上角唯一的「新建」入口（左栏不再重复）。 */
function boardActions(state, data) {
  const sec = state.section;
  const acts = [];
  const navModule = state.navFilter?.type === 'module' ? state.navFilter.value : '';
  const navTheme = state.navFilter?.type === 'theme' ? state.navFilter.value : '';
  const curDim = state.navFilter?.type === 'item' && state.navFilter.kind === 'storyDimension'
    ? state.navFilter.id
    : (data.dimensions[0] ? data.dimensions[0].id : '');
  if (state.track === 'daily' && sec === 'modules') {
    if (navModule) {
      const mod = arr(data.modules).find((m) => m && m.id === navModule);
      acts.push(boardBtn('edit-module', navModule, '✏️ 编辑大类'));
      if (mod && isCustom(mod)) {
        const pend = state.pendingDelete === `module:${navModule}`;
        acts.push(boardBtn('module-export', navModule, '⬇️ 导出'));
        acts.push(boardBtn('module-delete', navModule, pend ? '⚠️ 确认删除大类' : '🗑️ 删除大类'));
      }
    }
    acts.push(boardBtn('new-dailyCard', '', '＋ 新建卡片', true));
  } else if (state.track === 'daily' && sec === 'slots') {
    acts.push(boardBtn('new-slot', '', '＋ 新建造句模板', true));
  } else if (state.track === 'daily' && sec === 'furnace') {
    acts.push(boardBtn('new-furnace', '', '＋ 新建熔炉轨', true));
  } else if (state.track === 'daily' && sec === 'contrast') {
    acts.push(boardBtn('new-contrast', '', '＋ 新建错频', true));
  } else if (state.track === 'daily' && sec === 'foreshadowing') {
    acts.push(boardBtn('new-foreshadowing', '', '＋ 新建伏笔', true));
  } else if (state.track === 'daily' && sec === 'negative') {
    acts.push(boardBtn('new-negative', '', '＋ 新建减法', true));
  } else if (state.track === 'daily' && sec === 'vector') {
    acts.push(boardBtn('new-dailyVector', '', '＋ 新建引力维度', true));
  } else if (state.track === 'story' && sec === 'themes') {
    if (navTheme) acts.push(boardBtn('new-theme-card', navTheme, '＋ 新增招式卡', true, state.phaseFilter || 'P1'));
  } else if (state.track === 'story' && sec === 'dimensions') {
    acts.push(boardBtn('new-vector', curDim, '＋ 新增镜头词', true));
  } else if (state.track === 'story' && sec === 'skeletons') {
    acts.push(boardBtn('new-skeleton', '', '＋ 新建骨架', true));
  } else if (state.track === 'story' && sec === 'blueprints') {
    acts.push(boardBtn('new-blueprint', '', '＋ 新建蓝图', true));
  } else if (state.track === 'story' && sec === 'twists') {
    acts.push(boardBtn('new-twist', '', '＋ 新建暗牌', true));
  } else if (state.track === 'story' && sec === 'endings') {
    acts.push(boardBtn('new-endingTone', '', '＋ 新建尾声风味', true), boardBtn('new-gravityRef', '', '＋ 新建主轴参考'));
  }
  return acts.join('');
}

/** 2.0 顶栏唯一主操作：按当前板块直达对应的新建表单。 */
function primaryNewHtml(state, data) {
  const sec = state.section;
  const navModule = state.navFilter?.type === 'module' ? state.navFilter.value : '';
  const navTheme = state.navFilter?.type === 'theme' ? state.navFilter.value : '';
  const curDim = state.navFilter?.type === 'item' && state.navFilter.kind === 'storyDimension'
    ? state.navFilter.id
    : (data.dimensions[0] ? data.dimensions[0].id : '');
  let html = '';
  if (state.track === 'daily' && sec === 'modules') html = navModule ? boardBtn('new-dailyCard', '', '+ 新建', true) : boardBtn('new-custom-module', '', '+ 新建', true);
  else if (state.track === 'daily' && sec === 'slots') html = boardBtn('new-slot', '', '+ 新建', true);
  else if (state.track === 'daily' && sec === 'furnace') html = boardBtn('new-furnace', '', '+ 新建', true);
  else if (state.track === 'daily' && sec === 'contrast') html = boardBtn('new-contrast', '', '+ 新建', true);
  else if (state.track === 'daily' && sec === 'foreshadowing') html = boardBtn('new-foreshadowing', '', '+ 新建', true);
  else if (state.track === 'daily' && sec === 'negative') html = boardBtn('new-negative', '', '+ 新建', true);
  else if (state.track === 'daily' && sec === 'vector') html = boardBtn('new-dailyVector', '', '+ 新建', true);
  else if (state.track === 'story' && sec === 'themes') html = navTheme ? boardBtn('new-theme-card', navTheme, '+ 新建', true, state.phaseFilter || 'P1') : boardBtn('new-theme', '', '+ 新建', true);
  else if (state.track === 'story' && sec === 'dimensions') html = curDim ? boardBtn('new-vector', curDim, '+ 新建', true) : boardBtn('new-dimension', '', '+ 新建', true);
  else if (state.track === 'story' && sec === 'skeletons') html = boardBtn('new-skeleton', '', '+ 新建', true);
  else if (state.track === 'story' && sec === 'blueprints') html = boardBtn('new-blueprint', '', '+ 新建', true);
  else if (state.track === 'story' && sec === 'twists') html = boardBtn('new-twist', '', '+ 新建', true);
  else if (state.track === 'story' && sec === 'endings') html = boardBtn('new-endingTone', '', '+ 新建', true);
  return html;
}

/** 已选中自建主题大类时，将编辑/导出/删除收进工具栏的轻量更多菜单，避免第三级标题栏。 */
function moduleContextActions(state, data) {
  if (!(state.track === 'daily' && state.section === 'modules' && state.navFilter?.type === 'module')) return '';
  const id = state.navFilter.value;
  const mod = arr(data.modules).find((m) => m && m.id === id);
  const acts = [boardBtn('edit-module', id, '✏️ 编辑大类')];
  if (mod && isCustom(mod)) {
    const pend = state.pendingDelete === `module:${id}`;
    acts.push(boardBtn('module-export', id, '⬇️ 导出'), boardBtn('module-delete', id, pend ? '⚠️ 确认删除大类' : '🗑️ 删除大类'));
  }
  return `<details class="fd-ws-context-menu"><summary class="fd-ws-filter fd-ws-context-summary" title="当前大类操作">⚙ 大类</summary><div class="fd-ws-context-pop">${acts.join('')}</div></details>`;
}

/**
 * 自定义/官方大类详情条：当左侧选中某个大类（navFilter type=module）时，
 * 在画布上方展示说明、域、可独处（allowSolo）、安全随机池等元信息。
 */
function moduleDetailHtml(data, navFilter) {
  if (!navFilter || navFilter.type !== 'module') return '';
  const mod = arr(data?.modules).find((m) => m && m.id === navFilter.value);
  if (!mod) return '';
  const domains = arr(mod.domains).length ? arr(mod.domains) : (mod.domain ? [mod.domain] : []);
  const chips = [
    polarityBadge(normalizePolarity(mod.polarity, 'positive')),
    audienceBadge(normalizeAudience(mod.audience, 'need_duo')),
    `<span class="fd-ws-chip">域：${esc(domains.map(domainLabel).join(' / ') || '未标注')}</span>`,
    mod.allowSolo === true
      ? '<span class="fd-ws-chip fd-ws-chip-ok" data-fd-ws-allow-solo="1">可独处 · 纯单人场景也可抽取</span>'
      : '<span class="fd-ws-chip" data-fd-ws-allow-solo="0">不参与纯单人独处</span>',
    mod.safeRandom === false ? '<span class="fd-ws-chip fd-ws-chip-warn">不进安全随机池</span>' : '<span class="fd-ws-chip">可进安全随机池</span>',
    `<span class="fd-ws-chip">卡数 ${arr(mod.cards).length}</span>`,
    isCustom(mod) ? '<span class="fd-ws-chip">自建</span>' : '',
  ].join('');
  return `<div class="fd-ws-module-detail" data-fd-ws-module-detail="${esc(mod.id)}">
    <div class="fd-ws-module-detail-head"><span class="fd-ws-module-ico" aria-hidden="true">${esc(mod.icon || '🧰')}</span><strong>${esc(mod.name || mod.id)}</strong></div>
    <div class="fd-ws-module-detail-chips">${chips}</div>
    ${mod.description ? `<p class="fd-ws-module-detail-desc">${esc(mod.description)}</p>` : ''}
  </div>`;
}

/** 题材详情条：中文名、烈度、护航域；自建题材可就地编辑 / 导出 / 删除。 */
function themeDetailHtml(data, state) {
  if (!state.navFilter || state.navFilter.type !== 'theme') return '';
  const t = arr(data?.themes).find((x) => x && x.id === state.navFilter.value);
  if (!t) return '';
  const custom = isCustom(t);
  const dots = themeDots(t);
  const chips = [
    `<span class="fd-ws-chip">烈度 ${dots || '未标注'}</span>`,
    ...arr(t.domains).map((d) => `<span class="fd-ws-chip">护航域：${esc(domainLabel(d))}</span>`),
    `<span class="fd-ws-chip">卡数 ${t.count ?? 0}</span>`,
  ].join('');
  const delPending = state.pendingDelete === `theme:${t.id}`;
  const ops = custom ? `<div class="fd-ws-theme-ops">
      <button type="button" class="fd-btn" data-fd-ws-act="theme-edit" data-fd-ws-fv="${esc(t.id)}">✏️ 编辑题材</button>
      <button type="button" class="fd-btn" data-fd-ws-act="theme-export" data-fd-ws-fv="${esc(t.id)}">⬇️ 导出</button>
      <button type="button" class="fd-btn fd-btn-danger" data-fd-ws-act="theme-delete" data-fd-ws-fv="${esc(t.id)}">${delPending ? '⚠️ 确认删除题材' : '🗑️ 删除题材'}</button>
    </div>` : '';
  return `<div class="fd-ws-module-detail fd-ws-theme-detail" data-fd-ws-theme-detail="${esc(t.id)}">
    <div class="fd-ws-module-detail-head"><span class="fd-ws-module-ico" aria-hidden="true">${esc(t.icon || '📖')}</span><strong>${esc(t.name || t.id)}</strong>${custom ? '<span class="fd-ws-chip">自建</span>' : ''}</div>
    <div class="fd-ws-module-detail-chips">${chips}</div>
    ${t.description ? `<p class="fd-ws-module-detail-desc">${esc(t.description)}</p>` : ''}
    ${ops}
  </div>`;
}

// ---------- 全宽板块的本地语义筛选 ----------

function scopeFilterDefs(sectionId, track) {
  if (track === 'daily' && ['furnace', 'contrast', 'foreshadowing', 'negative', 'vector'].includes(sectionId)) {
    return [{ id: '', label: '全部' }, { id: '*', label: '通用' }, { id: 'life', label: '日常' }, { id: 'romance', label: '情感' }, { id: 'social', label: '社交' }, { id: 'world', label: '世界' }];
  }
  if (sectionId === 'twists') {
    return [{ id: '', label: '全部' }, { id: 'mid_ambush', label: '中段突袭' }, { id: 'two_stage', label: '双阶段埋反' }, { id: 'finale_encore', label: '尾声安可' }];
  }
  if (sectionId === 'endings') {
    return [{ id: '', label: '全部' }, { id: 'endingTone', label: '尾声风味' }, { id: 'gravityRef', label: '主轴参考' }];
  }
  return [];
}

function applyScopeFilter(entries, sectionId, sub) {
  if (!sub) return entries;
  if (sectionId === 'twists') return entries.filter((e) => String(e.item?.lifecycle || '') === sub);
  if (sectionId === 'endings') return entries.filter((e) => e.kind === sub);
  return entries.filter((e) => {
    const ds = arr(e.domains).length ? arr(e.domains) : arr(e.item?.domains);
    if (sub === '*') return !ds.length || ds.includes('*');
    return ds.includes(sub);
  });
}

function scopeFilterBar(state, sectionId, baseEntries) {
  const defs = scopeFilterDefs(sectionId, state.track);
  if (!defs.length) return '';
  return `<div class="fd-ws-scope-filters" role="group" aria-label="语义筛选">${defs.map((f) => {
    const on = (state.subFilter || '') === f.id;
    const n = applyScopeFilter(baseEntries, sectionId, f.id).length;
    return `<button type="button" class="fd-ws-filter${on ? ' fd-on' : ''}" data-fd-ws-act="scope-filter" data-fd-ws-fv="${esc(f.id)}" aria-pressed="${on ? 'true' : 'false'}">${esc(f.label)}<span class="fd-ws-filter-count">${n}</span></button>`;
  }).join('')}</div>`;
}

// ---------- 槽位词表详情（内联增删改） ----------

const SLOT_WORD_PAGE = 200;

function slotTableDetailHtml(state, ctx, table) {
  const words = arr(table.words);
  const ghost = !!table._ghost;
  const official = table.source === 'official';
  const limit = Math.max(SLOT_WORD_PAGE, Number(state.wordVisible) || 0);
  const shown = words.slice(0, limit);
  const editing = Number.isInteger(state.slotWordEdit) ? state.slotWordEdit : -1;
  const rows = shown.map((w, i) => `<div class="fd-ws-word-row${editing === i ? ' fd-editing' : ''}"><span class="fd-ws-word-text">${esc(w)}</span><span class="fd-ws-word-ops"><button type="button" class="fd-ws-mini-btn" data-fd-ws-act="slot-word-edit" data-fd-ws-arg="${i}" title="改名">✏️</button><button type="button" class="fd-ws-mini-btn fd-ws-mini-danger" data-fd-ws-act="slot-word-delete" data-fd-ws-arg="${i}" title="删除">🗑️</button></span></div>`).join('');
  const more = words.length > shown.length
    ? `<div class="fd-ws-more"><button type="button" class="fd-btn" data-fd-ws-act="slot-word-more">加载更多（已显示 ${shown.length} / ${words.length}）</button></div>`
    : '';
  const delPending = state.pendingDelete === `slotTable:${table.name}`;
  return `<div class="fd-ws-slot-detail" data-fd-ws-slot-table="${esc(table.name)}">
    <div class="fd-ws-board-head">
      <div class="fd-ws-board-title-wrap">
        <h2 class="fd-ws-board-title">🧩 词表「${esc(table.name)}」</h2>
        <span class="fd-ws-board-sub">${words.length} 词条${official ? '' : ' · 自建 / 扩展包'}</span>
      </div>
      <div class="fd-ws-board-actions">
        ${ghost
          ? `<button type="button" class="fd-btn" data-fd-ws-act="slot-table-restore" data-fd-ws-fv="${esc(table.name)}">↩ 恢复词表</button>`
          : `<button type="button" class="fd-btn fd-btn-primary" data-fd-ws-act="slot-word-focus">＋ 新增词条</button>`}
        ${!official && !ghost ? `<button type="button" class="fd-btn" data-fd-ws-act="slot-table-edit" data-fd-ws-fv="${esc(table.name)}">✏️ 编辑词表</button><button type="button" class="fd-btn fd-btn-danger" data-fd-ws-act="slot-table-delete" data-fd-ws-fv="${esc(table.name)}">${delPending ? '⚠️ 确认删除词表' : '🗑️ 删除词表'}</button>` : ''}
      </div>
    </div>
    ${ghost ? '<div class="fd-ws-hint">该词表已屏蔽，恢复后会立即重新并入可用词表。</div>' : `<div class="fd-ws-word-add">
      <input id="fd_ws_slot_word_input" class="fd-ws-search" type="text" data-fd-ws-slot-word value="${esc(state.slotWordInput || '')}" placeholder="输入词条，回车或点保存…" autocomplete="off" aria-label="新增词条" />
      <button type="button" class="fd-btn fd-btn-primary" data-fd-ws-act="slot-word-save">${editing >= 0 ? '保存修改' : '保存'}</button>
      ${editing >= 0 ? '<button type="button" class="fd-btn" data-fd-ws-act="slot-word-cancel">取消</button>' : ''}
    </div>
    <div class="fd-ws-batch">
      <label class="fd-ws-label" for="fd_ws_slot_batch">批量录入：一行一个词，自动去空行 / 去重</label>
      <textarea id="fd_ws_slot_batch" class="fd-ws-textarea" data-fd-ws-slot-batch rows="3" placeholder="可直接从别处粘贴多行词条…">${esc(state.slotBatchInput || '')}</textarea>
      <div class="fd-ws-batch-foot"><span class="fd-ws-hint" data-fd-ws-batch-count>${parseBatchWords(state.slotBatchInput).length} 个有效词</span><button type="button" class="fd-btn fd-btn-primary" data-fd-ws-act="slot-batch-save">批量导入</button></div>
    </div>
    <div class="fd-ws-word-list">${rows || '<div class="fd-ws-empty"><p>词表为空，先添加一个词条。</p></div>'}</div>
    ${more}`}
  </div>`;
}

// ---------- 填空造句：双页签 / 词库页 / 词块微预览 ----------

function renderSlotTabs(state, data) {
  const tab = state.slotTab === 'tables' ? 'tables' : 'templates';
  const btn = (id, label, n) => `<button type="button" role="tab" aria-selected="${tab === id ? 'true' : 'false'}" class="fd-ws-subtab${tab === id ? ' fd-on' : ''}" data-fd-ws-act="slot-tab" data-fd-ws-fv="${id}">${label} (${n})</button>`;
  return `<div class="fd-ws-subtabs" role="tablist" aria-label="填空造句页签">${btn('templates', '造句模板', arr(data.slotTemplates).length)}<span class="fd-ws-subtab-sep" aria-hidden="true">|</span>${btn('tables', '填空词库', arr(data.slotTables).length)}</div>`;
}

function renderSlotLibrary(state, ctx) {
  const tables = arr(ctx.data.slotTables);
  if (state.slotTable && !tables.some((t) => t.name === state.slotTable)) state.slotTable = '';
  const current = tables.find((t) => t.name === state.slotTable) || null;
  const rows = tables.map((t) => navRow({
    act: 'slot-lib-select',
    fv: t.name,
    ico: '🧩',
    name: t.name,
    count: `${arr(t.words).length} 词`,
    on: !!current && t.name === current.name,
    ghost: !!t._ghost,
  })).join('');
  const left = `<div class="fd-ws-slot-lib-nav" aria-label="词库列表">
    <button type="button" class="fd-btn fd-btn-primary fd-ws-slot-lib-new" data-fd-ws-act="new-slot-table">＋ 新建词库</button>
    <div class="fd-ws-nav-list">${rows || '<div class="fd-ws-nav-empty">暂无词库</div>'}</div>
  </div>`;
  const right = current
    ? `<button type="button" class="fd-ws-slot-lib-back" data-fd-ws-act="slot-lib-back">← 返回目录</button>${slotTableDetailHtml(state, ctx, current)}`
    : '<div class="fd-ws-empty"><div class="fd-ws-empty-ico">🧩</div><p>从左侧选择一个词库，或点「＋ 新建词库」创建第一张。</p></div>';
  return `<div class="fd-ws-slot-lib${current ? ' fd-has-selection' : ''}"><div class="fd-ws-slot-lib-left">${left}</div><div class="fd-ws-slot-lib-right">${right}</div></div>`;
}

function renderSlotPopover(state, ctx) {
  const p = state.slotPopover;
  if (!p || !p.table) return '';
  const table = arr(ctx.data.slotTables).find((t) => t.name === p.table);
  const picked = pickRandomWords(arr(table?.words), 6);
  return `<div class="fd-ws-slot-pop" role="dialog" aria-label="词库预览：${esc(p.table)}" data-fd-ws-slot-pop="${esc(p.table)}" style="position:fixed;top:${Math.round(p.top)}px;left:${Math.round(p.left)}px;width:${Math.round(p.width || 280)}px;max-height:${Math.round(p.maxHeight || 220)}px;overflow:auto;z-index:calc(var(--tt-z-modal, 35000) + 20);">
    <div class="fd-ws-slot-pop-head"><b>🧩 ${esc(p.table)}</b><button type="button" class="fd-ws-mini-btn" data-fd-ws-act="slot-popover-close" aria-label="关闭预览">✕</button></div>
    <div class="fd-ws-slot-pop-words">${picked.length ? picked.map((w) => `<span class="fd-ws-word-chip">${esc(w)}</span>`).join('') : '<span class="fd-ws-hint">该词库暂无词条。</span>'}</div>
    <button type="button" class="fd-btn fd-btn-primary" data-fd-ws-act="slot-popover-edit" data-fd-ws-fv="${esc(p.table)}">编辑词库 ↗</button>
  </div>`;
}

function currentCategoryLabel(state, data, sectionId) {
  const nf = state.navFilter;
  if (sectionId === 'modules') {
    if (nf && nf.type === 'module') {
      const m = arr(data.modules).find((x) => String(x.id) === String(nf.value));
      if (m) return `${m.icon || '🃏'} ${m.name || m.id} (${arr(m.cards).length})`;
    }
    const count = arr(data.cards).length;
    return `全部主题卡 (${count})`;
  }
  if (sectionId === 'themes' && nf && nf.type === 'theme') {
    const t = arr(data.themes).find((x) => String(x.id) === String(nf.value));
    if (t) return `${t.icon || '📖'} ${t.name || t.id} (${t.count ?? 0})`;
  }
  if (nf && nf.type === 'item') {
    const picked = collectBoardEntries(data, state.track, sectionId, { navFilter: nf });
    if (picked.length) {
      const title = picked[0].title || picked[0].item?.name || picked[0].item?.text || nf.id;
      return `${picked[0].icon || '📇'} ${firstChars(String(title), 24)} (${picked.length})`;
    }
  }
  const count = sectionId === 'slots' ? data.slotTemplates.length
    : sectionId === 'furnace' ? data.furnaceList.length
      : sectionId === 'contrast' ? data.contrastFormulas.length
        : sectionId === 'foreshadowing' ? data.foreshadowings.length
          : sectionId === 'negative' ? data.negativeConstraints.length
            : sectionId === 'vector' ? data.dailyVectors.length
              : sectionId === 'dimensions' ? data.dimensions.length
                : sectionId === 'skeletons' ? data.skeletons.length
                  : sectionId === 'blueprints' ? data.blueprints.length
                    : sectionId === 'twists' ? data.twists.length
                      : sectionId === 'endings' ? data.endingTones.length + data.gravityRefs.length : 0;
  return `${CAPSULE_LABELS[sectionId] || sectionId} (${count})`;
}

function renderCatChrome(state, data, ctx, sectionId) {
  const label = currentCategoryLabel(state, data, sectionId);
  const navHtml = renderNav(state, data, ctx);
  const newAct = sectionId === 'modules' ? 'new-custom-module' : sectionId === 'themes' ? 'new-theme' : sectionId === 'dimensions' ? 'new-dimension' : '';
  const drawer = state.catDrawerOpen
    ? `<div class="fd-ws-cat-drawer-backdrop" data-fd-ws-act="cat-drawer-close" aria-hidden="true"></div>
      <section class="fd-ws-cat-drawer" role="dialog" aria-modal="true" aria-label="选择大类">
        <div class="fd-ws-cat-drawer-head"><strong>📂 选择大类</strong><button type="button" class="fd-ws-icon-btn" data-fd-ws-act="cat-drawer-close" aria-label="关闭大类抽屉">✕</button></div>
        ${renderNav({ ...state, catDrawerOpen: false }, data, ctx, { drawer: true })}
      </section>`
    : '';
  return `<div class="fd-ws-cat-drawer-wrap"><button type="button" class="fd-ws-cat-drawer-trigger" data-fd-ws-act="cat-drawer-toggle" aria-expanded="${state.catDrawerOpen ? 'true' : 'false'}" aria-haspopup="dialog">📂 当前：${esc(label)} ▾</button>${newAct ? `<button type="button" class="fd-btn fd-ws-cat-drawer-new" data-fd-ws-act="${newAct}">＋ 大类</button>` : ''}</div>${drawer}<aside class="fd-ws-side">${navHtml}</aside>`;
}

function renderMechanismPopover(state, ctx, baseEntries) {
  if (!state.infoOpen) return '';
  const sectionId = state.section;
  const label = CAPSULE_LABELS[sectionId] || SECTION_MAP[sectionId]?.label || sectionId;
  const guide = buildGuide(sectionId, ctx.data, baseEntries || [], state);
  const info = sectionMappingInfo(state.track, sectionId, ctx.gs || {});
  const meta = guide.meta || SECTION_GUIDE[sectionId] || {};
  return `<div class="fd-ws-info-backdrop" data-fd-ws-act="info-close" aria-hidden="true"></div>
    <section class="fd-ws-info-pop" id="fd_ws_info_pop" role="dialog" aria-modal="true" aria-label="机制说明：${esc(label)}">
      <div class="fd-ws-info-head"><h3>ⓘ 机制 · ${esc(label)}</h3><button type="button" class="fd-ws-icon-btn" data-fd-ws-act="info-close" aria-label="关闭机制说明">✕</button></div>
      <div class="fd-ws-info-body">
        ${info ? `<p><b>归属：</b>${esc(info.group)}　<b>状态：</b>${info.enabled ? `已启用（${info.rate == null ? '常驻' : `${info.rate}%`}）` : '已关闭'}</p><p><b>注入位置：</b>${esc(info.injection)}</p>` : ''}
        <p><b>⏱ 触发时机：</b>${esc(meta.timing || '—')}</p>
        <p><b>🎲 抽选方式：</b>${esc(meta.pick || '—')}</p>
        <p><b>📮 注入去向：</b>${esc(meta.inject || info?.injection || '—')}</p>
        ${sectionId === 'foreshadowing' ? `<div class="fd-ws-foreshadow-pick"><span class="fd-ws-quick-k">🧪 伏笔试演模式</span><div class="fd-ws-mode-seg" role="group" aria-label="伏笔试演模式"><button type="button" class="fd-ws-mode-btn${normalizeForeshadowMode(state.foreshadowMode) === 'plant' ? ' fd-on' : ''}" data-fd-ws-act="foreshadow-mode" data-fd-ws-fv="plant" aria-pressed="${normalizeForeshadowMode(state.foreshadowMode) === 'plant' ? 'true' : 'false'}">🌱 试演埋笔</button><button type="button" class="fd-ws-mode-btn${normalizeForeshadowMode(state.foreshadowMode) === 'recover' ? ' fd-on' : ''}" data-fd-ws-act="foreshadow-mode" data-fd-ws-fv="recover" aria-pressed="${normalizeForeshadowMode(state.foreshadowMode) === 'recover' ? 'true' : 'false'}">🌾 试演回收</button></div></div>` : ''}
        <div class="fd-ws-quick-stats">${(guide.stats || []).join('')}</div>
        ${moduleDetailHtml(ctx.data, state.navFilter)}
        ${sectionId === 'themes' ? themeDetailHtml(ctx.data, state) : ''}
      </div>
    </section>`;
}

function renderBatchBar(state, entries) {
  if (!state.batch) return '';
  const total = entries.length;
  const selected = Array.isArray(state.selected) ? state.selected.length : 0;
  const expanded = state.batchExpanded === true;
  const none = selected === 0 ? ' disabled' : '';
  const confirm = state.batchConfirm === 'delete'
    ? `<div class="fd-ws-batch-confirm" role="alert"><span>将删除所选纯自建条目（不可恢复）；官方/导入包会自动跳过。</span><button type="button" class="fd-btn fd-ws-act-danger" data-fd-ws-act="batch-delete-confirm">确认删除</button><button type="button" class="fd-btn" data-fd-ws-act="batch-delete-cancel">取消</button></div>`
    : '';
  const noticeType = state.batchNoticeType === 'err' ? 'err' : state.batchNotice ? 'info' : '';
  const notice = state.batchNotice
    ? `<div class="fd-ws-batch-notice fd-ws-batch-notice-${noticeType}" role="${noticeType === 'err' ? 'alert' : 'status'}" tabindex="-1"><span>${esc(state.batchNotice)}</span>${noticeType === 'err' ? '<button type="button" class="fd-btn fd-ws-batch-retry" data-fd-ws-act="batch-retry">重试保存</button>' : ''}</div>`
    : '';
  return `<section class="fd-ws-batch-bar${expanded ? ' fd-open' : ''}" aria-label="批量管理">
    <div class="fd-ws-batch-head">
      <strong>☑ 批量管理</strong>
      <span class="fd-ws-batch-count"><span class="fd-ws-batch-count-long">已选 ${selected} / 当前筛选 ${total} 条（含尚未加载显示）</span><span class="fd-ws-batch-count-short">已选 ${selected} / ${total}</span></span>
      <button type="button" class="fd-btn fd-ws-batch-expand" data-fd-ws-act="batch-expand" aria-expanded="${expanded ? 'true' : 'false'}">${expanded ? '收起操作 ▴' : '展开操作 ▾'}</button>
    </div>
    <div class="fd-ws-batch-body">
      <div class="fd-ws-batch-ops fd-ws-batch-selectops">
        <button type="button" class="fd-btn" data-fd-ws-act="batch-select-all">全选当前筛选</button>
        <button type="button" class="fd-btn" data-fd-ws-act="batch-invert">反选</button>
        <button type="button" class="fd-btn" data-fd-ws-act="batch-clear"${none}>清空选择</button>
        <button type="button" class="fd-btn" data-fd-ws-act="batch-toggle-mode" aria-pressed="true">退出批量</button>
      </div>
      <div class="fd-ws-batch-ops">
        <button type="button" class="fd-btn" data-fd-ws-act="batch-enable"${none}>↩ 启用</button>
        <button type="button" class="fd-btn" data-fd-ws-act="batch-disable"${none}>🚫 屏蔽</button>
        <span class="fd-ws-batch-group"><label class="fd-ws-batch-label" for="fd_ws_batch_polarity">极性</label><select id="fd_ws_batch_polarity" class="fd-ws-batch-select" data-fd-ws-batch-select="polarity"><option value="default">跟随默认 / 继承</option><option value="positive">☀️ 正面</option><option value="negative">⚡ 负面</option></select><button type="button" class="fd-btn" data-fd-ws-act="batch-apply-polarity"${none}>应用极性</button></span>
        <span class="fd-ws-batch-group"><label class="fd-ws-batch-label" for="fd_ws_batch_audience">门控</label><select id="fd_ws_batch_audience" class="fd-ws-batch-select" data-fd-ws-batch-select="audience"><option value="default">跟随默认 / 继承</option><option value="solo_ok">单人可触发</option><option value="need_duo">需双人</option><option value="need_group">需群组</option></select><button type="button" class="fd-btn" data-fd-ws-act="batch-apply-audience"${none}>应用门控</button></span>
        <button type="button" class="fd-btn" data-fd-ws-act="batch-export"${none}>⬇ 导出所选（含依赖）</button>
        <button type="button" class="fd-btn fd-ws-act-danger" data-fd-ws-act="batch-delete-ask"${none}>🗑 删除纯自建…</button>
      </div>
      <div class="fd-ws-hint">点击卡片左侧复选框；按住 Shift 点击可选连续区间。批量写入一次提交，失败项会逐条回报，不会静默跳过。</div>
      ${confirm}${notice}
    </div>
  </section>`;
}

function renderBoard(ctx, state) {
  const { data, gs } = ctx;
  const sectionId = state.section;
  const twoCol = isTwoColumnSection(state.track, sectionId);
  const viewMode = state.viewMode === 'grid' ? 'grid' : 'list';
  const layoutCls = `fd-ws-layout${twoCol ? '' : ' fd-ws-layout-full'} fd-ws-view-${viewMode}`;
  const catChrome = twoCol ? renderCatChrome(state, data, ctx, sectionId) : '';
  const slotsTab = sectionId === 'slots' ? (state.slotTab === 'tables' ? 'tables' : 'templates') : '';

  if (sectionId === 'slots' && state.navFilter?.type === 'slotTable') {
    const table = (data.slotTables || []).find((t) => t.name === state.navFilter.value);
    if (table) {
      return `<div class="${layoutCls}"><main class="fd-ws-main" aria-label="词表详情">${slotTableDetailHtml(state, ctx, table)}</main></div>`;
    }
  }

  if (slotsTab === 'tables') {
    return `<div class="${layoutCls}"><main class="fd-ws-main" aria-label="填空词库">
      <div class="fd-ws-board-head"><div class="fd-ws-board-title-wrap"><h2 class="fd-ws-board-title">🧩 填空造句</h2><span class="fd-ws-board-sub">管理隔离词库：左右双栏，批量粘贴自动去空行 / 去重。</span></div></div>
      ${renderSlotTabs(state, data)}
      ${renderSlotLibrary(state, ctx)}
    </main></div>`;
  }

  const sec = boardTitle(sectionId, state, data);
  const defaultDim = sectionId === 'dimensions' && (!state.navFilter || state.navFilter.type !== 'item')
    ? (data.dimensions[0]?.id || '')
    : '';
  const entryState = defaultDim ? { ...state, navFilter: { type: 'item', kind: 'storyDimension', value: defaultDim } } : state;
  const collected = collectBoardEntries(data, state.track, sectionId, entryState)
    .filter((e) => !(sectionId === 'slots' && e.kind === 'slotTable'));
  const showPolarity = state.track === 'daily' && sectionId === 'modules';
  const isGlobalSearch = state.searchScope === 'all' && !!String(state.search || '').trim();
  let baseEntries;
  let scoped;
  let filterCounts;
  let filtered;
  let polActive = false;
  let polKey = 'all';
  const polCounts = showPolarity ? polarityFilterCounts(data) : null;
  if (isGlobalSearch) {
    const hits = searchWorkshopEntries(data, state.search, { filter: 'all' });
    baseEntries = hits;
    scoped = hits;
    filterCounts = {
      all: hits.length,
      custom: hits.filter((e) => isCustom(e.item)).length,
      modified: hits.filter((e) => e.overridden).length,
      disabled: hits.filter((e) => e.item._disabled === true || e.item._ghost === true).length,
    };
    filtered = filterBoardEntries(hits, { filter: state.filter, search: state.search });
  } else {
    polKey = showPolarity && (state.polarityFilter === 'positive' || state.polarityFilter === 'negative') ? state.polarityFilter : 'all';
    polActive = polKey !== 'all';
    baseEntries = polActive
      ? collected.filter((e) => {
        const p = entryPolarity(e);
        return p === polKey || p === '*';
      })
      : collected;
    scoped = applyScopeFilter(baseEntries, sectionId, state.subFilter);
    filterCounts = {
      all: scoped.length,
      custom: scoped.filter((e) => isCustom(e.item)).length,
      modified: scoped.filter((e) => e.overridden).length,
      disabled: scoped.filter((e) => e.item._disabled === true || e.item._ghost === true).length,
    };
    filtered = filterBoardEntries(scoped, { filter: state.filter, search: state.search });
  }
  const enabledCount = baseEntries.filter((e) => !e.item._disabled && !e.item._ghost).length;
  // 批量选择只针对本次筛选结果；筛选变化后自动剔除已不可选项，避免误操作藏在不可见列表中的条目。
  state.batchCandidates = filtered;
  if (state.batch && Array.isArray(state.selected) && state.selected.length) {
    const validKeys = new Set(filtered.map((e) => e.key));
    state.selected = state.selected.filter((key) => validKeys.has(key));
  }
  const page = paginateEntries(filtered, state.visibleCount);
  const crossSearch = !isGlobalSearch && !!state.search && !!state.navFilter && (state.navFilter.type === 'module' || state.navFilter.type === 'theme') && filtered.length === 0;
  const navChip = state.navFilter ? `<span class="fd-ws-board-chip">筛选：${esc(navFilterLabel(state.navFilter))}<button type="button" class="fd-link-btn" data-fd-ws-act="nav-clear">清除</button></span>` : '';
  const phaseChip = sectionId === 'themes' && state.phaseFilter ? `<span class="fd-ws-board-chip">相位：${esc(state.phaseFilter)}<button type="button" class="fd-link-btn" data-fd-ws-act="phase" data-fd-ws-fv="${esc(state.phaseFilter)}">取消</button></span>` : '';
  const emptyText = state.search
    ? `没有匹配「${esc(state.search)}」的条目`
    : state.filter === 'custom' ? '还没有自建条目：可在官方条目上点「✨ 复制到自建」或点右上角新建。'
      : state.filter === 'modified' ? '还没有改写过的官方条目：点官方条目的「✏️ 改写」开始。'
        : state.filter === 'disabled' ? '没有已屏蔽的条目：点条目上的「🚫 屏蔽」可临时停用。'
          : polActive ? `当前极性筛选（${polKey === 'positive' ? '☀️ 正面' : '⚡ 负面'}）下没有条目。`
            : '这个板块暂时没有条目。';
  const cardsHtml = page.visible.length
    ? page.visible.map((e) => renderCard(e, ctx, state)).join('')
    : `<div class="fd-ws-empty"><div class="fd-ws-empty-ico">🗂️</div><p>${emptyText}</p><div class="fd-ws-empty-ops">${polActive ? '<button type="button" class="fd-btn" data-fd-ws-act="polarity" data-fd-ws-fv="all">切到全部极性</button>' : ''}${state.filter !== 'all' ? '<button type="button" class="fd-btn" data-fd-ws-act="filter" data-fd-ws-fv="all">切到全部</button>' : ''}${state.search ? '<button type="button" class="fd-btn" data-fd-ws-act="clear-search">清除搜索</button>' : ''}${state.navFilter || state.phaseFilter ? '<button type="button" class="fd-btn" data-fd-ws-act="nav-clear">清除筛选</button>' : ''}</div></div>`;
  const moreHtml = page.hasMore
    ? `<div class="fd-ws-more"><button type="button" class="fd-btn" data-fd-ws-act="more">加载更多（已显示 ${page.visible.length} / ${page.total}，剩余 ${page.remaining} 条）</button><span class="fd-ws-hint">懒渲染：每次只渲染 ${PAGE_SIZE} 条卡片，避免一次生成上千 DOM。</span></div>`
    : (page.total > PAGE_SIZE ? `<div class="fd-ws-more"><span class="fd-ws-hint">已全部显示 ${page.total} 条。</span></div>` : '');
  const polarityBar = showPolarity
    ? `<div class="fd-ws-filters fd-ws-polarity-filters" role="group" aria-label="按极性筛选主题模块">${POLARITY_FILTERS.map((f) => {
      const on = polKey === f.id;
      return `<button type="button" class="fd-ws-filter fd-ws-pol-filter-${f.id}${on ? ' fd-on' : ''}" data-fd-ws-act="polarity" data-fd-ws-fv="${f.id}" aria-pressed="${on ? 'true' : 'false'}">${esc(f.label)}<span class="fd-ws-filter-count">${esc(polCounts[f.id])}</span></button>`;
    }).join('')}</div>` : '';
  const phaseFilters = sectionId === 'themes'
    ? `<div class="fd-ws-filters fd-ws-phase-filters" role="group" aria-label="按相位筛选题材卡"><button type="button" class="fd-ws-filter${!state.phaseFilter ? ' fd-on' : ''}" data-fd-ws-act="phase" data-fd-ws-fv="">全部相位</button>${P1_P4.map((p) => `<button type="button" class="fd-ws-filter${state.phaseFilter === p ? ' fd-on' : ''}" data-fd-ws-act="phase" data-fd-ws-fv="${p}" aria-pressed="${state.phaseFilter === p ? 'true' : 'false'}">${p}</button>`).join('')}</div>` : '';
  const moreFilters = `${polarityBar}${scopeFilterBar(state, sectionId, baseEntries)}${phaseFilters}`;
  const searchPlaceholder = isGlobalSearch ? '搜索全工坊名称 / 正文 / 标签…' : '搜索名称 / 正文 / 标签…（当前大类）';
  const toolbar = `<div class="fd-ws-toolbar" role="toolbar" aria-label="工坊万能工具栏">
    <div class="fd-ws-tool-search">
      <div class="fd-ws-search-wrap"><span class="fd-ws-search-ico" aria-hidden="true">🔍</span><input id="fd_ws_search" class="fd-ws-search" type="search" data-fd-ws-search value="${esc(state.search)}" placeholder="${searchPlaceholder}" autocomplete="off" aria-label="${esc(searchPlaceholder)}" />${state.search ? '<button type="button" class="fd-ws-search-clear" data-fd-ws-act="clear-search" aria-label="清除搜索">✕</button>' : ''}</div>
      <button type="button" class="fd-ws-scope-btn${state.searchScope === 'all' ? ' fd-on' : ''}" data-fd-ws-act="search-scope" data-fd-ws-fv="${state.searchScope === 'all' ? 'category' : 'all'}" aria-pressed="${state.searchScope === 'all' ? 'true' : 'false'}" title="切换搜索范围">${state.searchScope === 'all' ? '全工坊' : '当前大类'}</button>
    </div>
    <div class="fd-ws-tool-filters" role="group" aria-label="来源与状态筛选">${FILTERS.map((f) => `<button type="button" class="fd-ws-filter${state.filter === f.id ? ' fd-on' : ''}" data-fd-ws-act="filter" data-fd-ws-fv="${f.id}" aria-pressed="${state.filter === f.id ? 'true' : 'false'}">${esc(f.label)}<span class="fd-ws-filter-count">${filterCounts[f.id] ?? 0}</span></button>`).join('')}${moreFilters ? `<details class="fd-ws-filter-more"><summary class="fd-ws-filter fd-ws-filter-more-btn" title="极性 / 门控 / 相位筛选">筛选 ▾</summary><div class="fd-ws-filter-pop">${moreFilters}</div></details>` : ''}</div>
    <div class="fd-ws-tool-tools"><button type="button" class="fd-ws-filter fd-ws-batch-toggle${state.batch ? ' fd-on' : ''}" data-fd-ws-act="batch-toggle-mode" aria-pressed="${state.batch ? 'true' : 'false'}" title="批量选择、统一改属性、启用/屏蔽、导出与删除">☑ 批量</button>${moduleContextActions(state, data)}</div>
    <div class="fd-ws-view-switch" role="group" aria-label="浏览视图"><button type="button" class="fd-ws-view-btn${viewMode === 'list' ? ' fd-on' : ''}" data-fd-ws-act="view-mode" data-fd-ws-fv="list" aria-pressed="${viewMode === 'list' ? 'true' : 'false'}">☰ 列表</button><button type="button" class="fd-ws-view-btn${viewMode === 'grid' ? ' fd-on' : ''}" data-fd-ws-act="view-mode" data-fd-ws-fv="grid" aria-pressed="${viewMode === 'grid' ? 'true' : 'false'}">⊞ 网格</button></div>
  </div>`;
  const resultText = isGlobalSearch
    ? `全工坊搜索「${esc(state.search)}」命中 ${page.total} 条${state.filter !== 'all' ? '（已筛选）' : ''}`
    : `显示 ${page.visible.length} / ${page.total} 条${state.search ? `（搜索「${esc(state.search)}」）` : ''}${polActive ? `（${polKey === 'positive' ? '☀️ 正面' : '⚡ 负面'}）` : ''}`;
  return `<div class="${layoutCls}">
    ${catChrome}
    <main class="fd-ws-main" aria-label="${esc(sec.label)}画布">
      <div class="fd-ws-canvas-summary"><span class="fd-ws-board-count">生效 ${enabledCount} / 共 ${baseEntries.length}${isGlobalSearch ? ' · 全工坊' : ''}</span>${navChip}${phaseChip}<div class="fd-ws-result-line"><span>${resultText}</span>${state.search || state.filter !== 'all' || state.navFilter || state.phaseFilter || state.subFilter || polActive ? '<button type="button" class="fd-link-btn" data-fd-ws-act="reset-view">重置搜索与筛选</button>' : ''}</div></div>
      ${sectionId === 'slots' ? renderSlotTabs(state, data) : ''}
      ${toolbar}
      ${renderBatchBar(state, filtered)}
      ${renderTrialPanel(state.trial)}
      ${crossSearch ? `<div class="fd-ws-cross-search"><button type="button" class="fd-link-btn" data-fd-ws-act="search-all-categories">当前大类无匹配 · 点此在全部大类中搜索「${esc(state.search)}」</button></div>` : ''}
      <div class="fd-ws-canvas fd-ws-canvas-${viewMode}" id="fd_ws_canvas" data-scroll-key="ws-item-list" tabindex="-1" aria-live="polite">${cardsHtml}</div>
      ${moreHtml}
      ${slotsTab === 'templates' ? renderSlotPopover(state, ctx) : ''}
    </main>
    ${renderMechanismPopover(state, ctx, baseEntries)}
  </div>`;
}

// ---------- 渲染：现有入口（旧卡池 / 命运刻度） -----

// ---------- 主视图工厂 ----------

export function createWorkshopView(options = {}) {
  const initialPrefs = loadWorkshopPrefs();
  const state = {
    track: 'daily',
    section: 'modules',
    search: '',
    searchScope: initialPrefs.scope === 'all' ? 'all' : 'category',
    navSearch: '',
    filter: 'all',
    polarityFilter: 'all',
    navFilter: null,
    phaseFilter: '',
    guideOpen: false,
    infoOpen: false,
    catDrawerOpen: false,
    compatView: 'packs',
    viewMode: initialPrefs.view === 'grid' ? 'grid' : 'list',
    prefs: initialPrefs,
    navOpen: {},
    subFilter: '',
    wordVisible: 0,
    slotWordInput: '',
    slotWordEdit: -1,
    slotTab: 'templates',
    slotTable: '',
    slotBatchInput: '',
    slotPopover: null,
    slotTrial: {},
    mapOpen: {},
    visibleCount: PAGE_SIZE,
    reasonKey: '',
    mobileOpen: false,
    editor: null,
    drawerNav: [],
    drawerIndex: -1,
    batch: false,
    batchExpanded: false,
    selected: [],
    anchorKey: '',
    batchConfirm: '',
    batchNotice: '',
    batchNoticeType: '',
    writeNotice: null,
    trial: null,
    foreshadowMode: 'plant',
    pendingDelete: null,
    pendingUninstall: null,
    expandVectors: {},
    lastCreatedId: '',
    pack: {
      ai: { selections: AI_PROMPT_DEFAULT_SELECTIONS.slice(), direction: '', output: '' },
      import: { raw: '', fileName: '', result: null, error: '' },
    },
  };

  let boundRoot = null;
  let liveTimer = null;
  let highlightTimer = null;
  let safeTextGuard = null;
  let overlayTrap = null;
  let overlayEscapeUnsub = null;
  let overlayKind = '';
  let pendingFocusSelector = '';
  let batchRetryCommit = null;
  let batchWorkshopSnapshot = null;
  let pendingWriteRetry = null;
  const editorRetryCommits = new WeakMap();
  const debouncedSearchRerender = debounce(() => {
    state.visibleCount = PAGE_SIZE;
    rerender();
  }, 180);
  const debouncedNavSearchRerender = debounce(() => {
    rerender();
  }, 150);

  const getGs = () => (typeof options.getGlobalSettings === 'function' ? options.getGlobalSettings() : {}) || {};
  const getCs = () => (typeof options.getChatState === 'function' ? options.getChatState() : {}) || {};
  const getRuntime = () => (typeof options.getRuntimeData === 'function' ? options.getRuntimeData() : {}) || {};

  /** 保存失败/放弃时用来回滚尚未落盘的内存改写（只快照 workshop 子树）。 */
  function captureWorkshopSnapshot(gs) {
    if (!gs || typeof gs !== 'object') return null;
    try {
      const had = Object.prototype.hasOwnProperty.call(gs, 'workshop');
      if (!had) return { gs, had: false, raw: '' };
      const raw = JSON.stringify(gs.workshop);
      if (raw === undefined) return null;
      return { gs, had: true, raw };
    } catch { return null; }
  }

  function restoreWorkshopSnapshot(snapshot) {
    if (!snapshot || !snapshot.gs) return false;
    try {
      if (!snapshot.had) delete snapshot.gs.workshop;
      else snapshot.gs.workshop = JSON.parse(snapshot.raw);
      invalidateLexiconCache();
      return true;
    } catch { return false; }
  }

  function ensureEditorWorkshopSnapshot(ed, gs) {
    if (ed && !ed.workshopSnapshot) ed.workshopSnapshot = captureWorkshopSnapshot(gs);
  }

  function revertEditorWorkshopChanges(ed) {
    if (!ed || !ed.workshopSnapshot) return false;
    const restored = restoreWorkshopSnapshot(ed.workshopSnapshot);
    ed.workshopSnapshot = null;
    return restored;
  }

  function resolveCtx(gsArg, csArg, runtimeArg) {
    const gs = gsArg || getGs();
    const cs = csArg || getCs();
    const runtimeData = runtimeArg || getRuntime();
    let lex = null;
    let lexSource = 'shim';
    if (typeof options.getWorkshopLexicon === 'function') {
      try {
        const got = options.getWorkshopLexicon();
        if (got && typeof got === 'object') { lex = got; lexSource = 'callback'; }
      } catch { lex = null; }
    }
    if (!lex) lex = shimFromRuntime(runtimeData);
    const data = prepareData(lex, gs);
    return { gs, cs, runtimeData, lex, lexSource, data, prefs: state.prefs };
  }

  const rerender = () => {
    if (typeof options.rerender === 'function') options.rerender();
  };

  function closeOverlayTrap() {
    try { overlayTrap?.deactivate?.(); } catch { /* noop */ }
    overlayTrap = null;
    overlayKind = '';
  }

  function closeOverlayState(focusBack = false) {
    if (state.infoOpen) { state.infoOpen = false; if (focusBack) pendingFocusSelector = '[data-fd-ws-act="info-open"]'; }
    if (state.catDrawerOpen) { state.catDrawerOpen = false; if (focusBack) pendingFocusSelector = '[data-fd-ws-act="cat-drawer-toggle"]'; }
  }

  function closeTopWorkshopOverlay() {
    if (state.editor?.open) {
      const ed = state.editor;
      if (ed.pendingDeleteConfirm) {
        ed.pendingDeleteConfirm = false;
        pendingFocusSelector = '.fw-ws-drawer-more > summary';
        rerender();
        return;
      }
      if (state.editor.pendingClose) {
        state.editor.pendingClose = false;
        state.editor.pendingNavIndex = null;
        pendingFocusSelector = '#fd_ws_editor_save';
        rerender();
        return;
      }
      const openDetails = boundRoot?.querySelector?.('.fw-ws-drawer details[open]');
      if (openDetails) {
        openDetails.open = false;
        const summary = openDetails.querySelector?.('summary');
        if (summary && typeof summary.focus === 'function') summary.focus();
        return;
      }
      requestEditorClose();
      return;
    }
    if (state.infoOpen || state.catDrawerOpen) {
      closeOverlayState(true);
      rerender();
      return;
    }
    if (state.batch && state.batchConfirm) {
      state.batchConfirm = '';
      pendingFocusSelector = '[data-fd-ws-act="batch-delete-ask"]';
      rerender();
      return;
    }
    const openDetails = boundRoot?.querySelector?.('details[open]');
    if (openDetails) {
      openDetails.open = false;
      const summary = openDetails.querySelector?.('summary');
      if (summary && typeof summary.focus === 'function') summary.focus();
      return;
    }
    if (state.batch) {
      resetBatchState(true);
      batchRetryCommit = null;
      pendingFocusSelector = '[data-fd-ws-act="batch-toggle-mode"]';
      rerender();
    }
  }

  function closeWorkshopOverlayFromEscape() {
    // 全局栈在回调前已弹出当前层；释放旧订阅器，关闭后若仍有更下层视图（如编辑器下面的批量栏）再登记新层。
    const release = overlayEscapeUnsub;
    overlayEscapeUnsub = null;
    try { release?.(); } catch { /* noop */ }
    closeTopWorkshopOverlay();
    // 这次 Escape 只收掉了确认条/局部菜单时，工坊弹层仍然打开；补回全局栈，下一次 Escape 才能继续生效。
    scheduleWorkshopOverlaySync();
  }

  function syncWorkshopEscapeLayer(active) {
    if (!active) {
      const release = overlayEscapeUnsub;
      overlayEscapeUnsub = null;
      try { release?.(); } catch { /* noop */ }
      return;
    }
    if (!overlayEscapeUnsub) {
      overlayEscapeUnsub = registerEscapeLayer('workshop-v2-overlay', closeWorkshopOverlayFromEscape);
    } else {
      moveEscapeLayerToTop('workshop-v2-overlay');
    }
  }

  function syncWorkshopOverlay() {
    if (!boundRoot || typeof boundRoot.querySelector !== 'function') return;
    const applyPendingFocus = () => {
      if (!pendingFocusSelector) return false;
      const selector = pendingFocusSelector;
      pendingFocusSelector = '';
      const el = boundRoot.querySelector(selector);
      if (el && typeof el.focus === 'function') {
        try { el.focus({ preventScroll: true }); } catch { /* noop */ }
      }
      return true;
    };
    const hasEditor = Boolean(state.editor?.open);
    const hasPopover = state.infoOpen || state.catDrawerOpen;
    const hasBatch = Boolean(state.batch);
    syncWorkshopEscapeLayer(hasEditor || hasPopover || hasBatch);
    if (hasEditor) {
      const selector = '.fw-ws-drawer';
      const el = boundRoot.querySelector(selector);
      const overlay = drawerIsOverlay();
      if (overlay && el) {
        if (overlayTrap && overlayKind !== 'editor') closeOverlayTrap();
        if (!overlayTrap) {
          overlayKind = 'editor';
          overlayTrap = createFocusTrap(el, {
            container: () => boundRoot && typeof boundRoot.querySelector === 'function' ? boundRoot.querySelector(selector) : el,
            label: '编辑抽屉',
          });
          overlayTrap.activate();
        } else if (typeof document !== 'undefined' && document.activeElement && !el.contains(document.activeElement)) {
          overlayTrap.refresh?.();
        }
      } else if (overlayTrap) closeOverlayTrap();
      applyPendingFocus();
      return;
    }
    const kind = state.infoOpen ? 'info' : state.catDrawerOpen ? 'drawer' : '';
    if (!kind) {
      closeOverlayTrap();
      if (boundRoot.isConnected !== false) applyPendingFocus();
      return;
    }
    const selector = kind === 'info' ? '.fd-ws-info-pop' : '.fd-ws-cat-drawer';
    const el = boundRoot.querySelector(selector);
    if (!el) return;
    if (overlayTrap && overlayKind !== kind) closeOverlayTrap();
    if (!overlayTrap) {
      overlayKind = kind;
      overlayTrap = createFocusTrap(el, {
        container: () => boundRoot && typeof boundRoot.querySelector === 'function' ? boundRoot.querySelector(selector) : el,
        label: kind === 'info' ? '机制说明' : '选择大类',
      });
      overlayTrap.activate();
    } else if (typeof document !== 'undefined' && document.activeElement && !el.contains(document.activeElement)) {
      overlayTrap.refresh?.();
    }
  }

  function scheduleWorkshopOverlaySync() {
    if (typeof queueMicrotask === 'function') {
      queueMicrotask(() => { try { syncWorkshopOverlay(); } catch { /* noop */ } });
    }
  }

  function applyPrefs(patch) {
    try { state.prefs = updateWorkshopPrefs(patch); } catch { state.prefs = { ...state.prefs, ...patch }; }
    return state.prefs;
  }
  const scrollTop = (v) => {
    if (typeof options.scrollTop === 'function') options.scrollTop(v);
  };
  const toast = (text) => {
    try { showToastMessage(text); } catch { /* 忽略 */ }
  };

  /** 写回工作台：保存 + 失效词库缓存 + 通知主程序重建 runtimeData/重绘。 */
  function commit(opts = {}) {
    if (typeof options.commit !== 'function') return { ok: true, error: '' };
    return options.commit({ render: opts.render !== false });
  }

  function normalizeCommitResult(result) {
    if (result && typeof result === 'object' && typeof result.ok === 'boolean') {
      return { ok: result.ok, error: result.ok ? '' : String(result.error || '未知错误') };
    }
    if (result === false) return { ok: false, error: '宿主保存接口返回失败' };
    // 兼容旧测试/旧宿主：undefined / true 表示同步保存完成。
    return { ok: true, error: '' };
  }

  /**
   * 发起一次保存并在完成时回调。历史 commit 回调是同步的、没有返回值；
   * 真实宿主可能 return Promise<{ok,error}>。两条路都在这里统一，调用方据此决定是否提示成功。
   */
  function settleCommit(opts, onSettled) {
    let raw;
    try {
      raw = commit(opts);
    } catch (err) {
      raw = { ok: false, error: err?.message || String(err || '未知错误') };
    }
    if (raw && typeof raw.then === 'function') {
      return Promise.resolve(raw).then(
        normalizeCommitResult,
        (err) => ({ ok: false, error: err?.message || String(err || '未知错误') }),
      ).then((result) => {
        try { onSettled?.(result); } catch { /* 视图回调失败不应把已落盘写成失败 */ }
        return result;
      });
    }
    const result = normalizeCommitResult(raw);
    onSettled?.(result);
    return result;
  }

  function beginEditorCommit(ed, success) {
    if (!ed || state.editor !== ed) return { ok: false, error: '编辑器已关闭' };
    editorRetryCommits.set(ed, success);
    ed.saving = true;
    ed.saveError = '';
    const finish = (result) => {
      if (state.editor !== ed) return result;
      ed.saving = false;
      if (!result.ok) {
        ed.saveError = result.error || '未知错误';
        try { ed.failedDraftSnapshot = JSON.stringify(ed.draft); } catch { ed.failedDraftSnapshot = null; }
        rerender();
        toast(`保存失败：${ed.saveError}。修改仍在草稿中，尚未写入磁盘`);
        return result;
      }
      editorRetryCommits.delete(ed);
      ed.workshopSnapshot = null;
      return success(result);
    };
    const pending = settleCommit({ render: false }, finish);
    if (pending && typeof pending.then === 'function') {
      rerender();
      return pending;
    }
    return pending;
  }

  function retryEditorSave() {
    const ed = state.editor;
    if (!ed) return false;
    if (ed.saving) return false;
    const retry = editorRetryCommits.get(ed);
    if (typeof retry !== 'function') return handleEditorSave(ed.lastSaveIntent || {});
    // 失败后用户又改了草稿：按当前草稿重新走保存动作（创建动作会 upsert），
    // 不能继续用旧草稿对应的提交回调，否则会把旧内容当成新内容保存。
    let sameDraft = ed.failedDraftSnapshot == null;
    try { sameDraft = JSON.stringify(ed.draft) === ed.failedDraftSnapshot; } catch { sameDraft = false; }
    if (!sameDraft) return handleEditorSave(ed.lastSaveIntent || {});
    return beginEditorCommit(ed, retry);
  }

  /**
   * 新建/复制自定义日常大类或日常卡后，确保新大类在聊天状态里有默认低权（'x1'），
   * 这样「开箱即亮」：microPanel 第 5 组与 runtime 都能立刻看到它。
   * 具体写入由 workbench 的 ensureModuleWeight 回调完成（只在不存在/off 时设 'x1'，不覆盖用户已有权重）。
   */
  function ensureModuleWeight(moduleId) {
    if (!moduleId || typeof options.ensureModuleWeight !== 'function') return;
    try { options.ensureModuleWeight(String(moduleId)); } catch { /* 权重初始化失败不影响保存 */ }
  }

  function ensureWeightsForAction(action, res) {
    if (!action) return;
    const collect = (pack) => {
      if (!pack || typeof pack !== 'object') return;
      for (const m of arr(pack.daily?.customModules)) if (m && m.id) ensureModuleWeight(m.id);
      for (const c of arr(pack.daily?.cards)) if (c && c.moduleId) ensureModuleWeight(c.moduleId);
    };
    if (action.type === 'create') {
      const v = action.value || {};
      if (action.kind === 'dailyModule') ensureModuleWeight(v.id);
      else if (action.kind === 'dailyCard') ensureModuleWeight(v.moduleId);
      return;
    }
    if (action.type === 'copy') {
      const v = res && res.created;
      if (v && action.kind === 'dailyModule') ensureModuleWeight(v.id);
      else if (v && action.kind === 'dailyCard') ensureModuleWeight(v.moduleId);
      return;
    }
    if (action.type === 'pack-import') { collect(res && res.pack); return; }
    if (action.type === 'pack-toggle' && res && res.enabled) collect(res && res.pack);
  }

  function editorCtx(ctx) {
    return { lex: ctx.lex, gs: ctx.gs, chatState: ctx.cs };
  }

  function findEntry(ctx, key) {
    const all = collectBoardEntries(ctx.data, state.track, state.section, { ...state, navFilter: null, phaseFilter: '' });
    let hit = all.find((e) => e.key === key);
    if (hit) return hit;
    const cur = collectBoardEntries(ctx.data, state.track, state.section, state);
    hit = cur.find((e) => e.key === key);
    return hit || null;
  }

  function findVector(ctx, enc) {
    const [dimId, vecId] = String(enc || '').split('::');
    const dim = ctx.data.dimensions.find((d) => d.id === dimId);
    if (!dim) return null;
    // 单条词条可能在维度词条里，也可能内联在自建题材相位里
    let vec = (dim.vectors || []).find((v) => v.id === vecId);
    let inlineLocation = '';
    if (!vec) {
      for (const t of ctx.data.themes) {
        for (const p of P1_P4) {
          const card = arr(t.phases[p]).find((c) => c.id === vecId);
          if (card) { vec = { ...card, dimensionId: dimId }; inlineLocation = 'inline'; break; }
        }
        if (vec) break;
      }
    }
    if (!vec) return null;
    return { dim, vec, inlineLocation };
  }

  // ---------- 打开 / 关闭编辑器 ----------

  function drawerIsOverlay() {
    if (options.drawerOverlay === true) return true;
    if (options.drawerOverlay === false) return false;
    const hostW = Number(boundRoot?.clientWidth) || 0;
    // 内容区可用宽度不足 920px（含 1280 桌面模态的约 836px 内宽）时改为
    // 满宽覆盖，避免把左侧分类目录和列表挤成竖排单字折行。
    if (hostW > 0 && hostW < 920) return true;
    if (boundRoot?.closest?.('.fw-win-compact')) return true;
    try {
      if (typeof window !== 'undefined' && window.matchMedia?.('(max-width: 768px)')?.matches) return true;
      if (typeof window !== 'undefined' && window.innerWidth > 0 && window.innerWidth <= 768) return true;
    } catch { /* noop */ }
    return false;
  }

  function editorKeyOf(editorOrKind, itemArg) {
    const kind = typeof editorOrKind === 'string' ? editorOrKind : editorOrKind?.kind;
    const item = typeof editorOrKind === 'string' ? itemArg : editorOrKind?.item;
    if (!kind) return '';
    return `${kind}:${item?.id || item?.name || ''}`;
  }

  function editorRequestFromEntry(entry) {
    const item = entry.item;
    const request = { kind: entry.kind, mode: 'edit', item, context: {} };
    if (entry.kind === 'storyThemeCard') {
      request.context = { themeId: entry.themeId || item.moduleId, phase: entry.phase || item.phase, inlineLocation: item._inlineLocation === 'inline' ? 'inline' : '' };
    }
    if (entry.kind === 'storyVector') request.context = { dimensionId: entry.dimensionId || item.dimensionId || '', inlineLocation: item._inlineLocation || '' };
    if (entry.kind === 'storyDimension') request.context = { dimensionId: item.id };
    return request;
  }

  function buildEditorNav(ctx, request) {
    try {
      if (!['daily', 'story'].includes(state.track) || !state.section) return { nav: [], index: -1 };
      const all = collectBoardEntries(ctx.data, state.track, state.section, { ...state, navFilter: null, phaseFilter: '' });
      const nav = all.filter((e) => e.kind !== 'slotTable' && !e.item?._ghost);
      const key = editorKeyOf(request.kind, request.item);
      const index = nav.findIndex((e) => e.key === key);
      return { nav, index };
    } catch { return { nav: [], index: -1 }; }
  }

  function activateEditorRequest(request, nav, index) {
    closeOverlayState(false);
    closeOverlayTrap();
    if (state.editor) revertEditorWorkshopChanges(state.editor);
    const ctx = resolveCtx();
    const ed = createEditorState(request, { lex: ctx.lex, gs: ctx.gs, chatState: ctx.cs });
    ed.open = true;
    ed.baseline = JSON.stringify(ed.draft);
    state.editor = ed;
    state.drawerNav = nav || [];
    state.drawerIndex = Number.isInteger(index) ? index : -1;
    state.reasonKey = '';
    pendingFocusSelector = '#fd_ws_editor_form input:not([disabled]), #fd_ws_editor_form textarea:not([disabled]), #fd_ws_editor_form select:not([disabled])';
    rerender();
  }

  function openEditor(request, opts = {}) {
    const ctx = resolveCtx();
    const built = opts.keepNav && state.drawerNav?.length
      ? { nav: state.drawerNav, index: opts.index ?? state.drawerIndex }
      : buildEditorNav(ctx, request);
    activateEditorRequest(request, built.nav, built.index);
  }

  function openEditorAt(index, opts = {}) {
    const nav = opts.nav || state.drawerNav || [];
    if (!Number.isInteger(index) || index < 0 || index >= nav.length) return false;
    const entry = nav[index];
    if (!entry || entry.item?._ghost || entry.kind === 'slotTable') return false;
    const ctx = resolveCtx();
    const ed = createEditorState(editorRequestFromEntry(entry), { lex: ctx.lex, gs: ctx.gs, chatState: ctx.cs });
    if (state.editor) revertEditorWorkshopChanges(state.editor);
    ed.open = true;
    ed.baseline = JSON.stringify(ed.draft);
    state.editor = ed;
    state.drawerNav = nav;
    state.drawerIndex = index;
    state.reasonKey = '';
    pendingFocusSelector = '#fd_ws_editor_form input:not([disabled]), #fd_ws_editor_form textarea:not([disabled]), #fd_ws_editor_form select:not([disabled])';
    if (opts.render !== false) rerender();
    return true;
  }

  function editorDirty(editor) {
    if (!editor) return false;
    if (editor.saveError) return true; // 保存失败时，即使草稿与基线相同也仍有未落盘修改
    try { return JSON.stringify(editor.draft) !== editor.baseline; } catch { return false; }
  }

  /** 关闭编辑器：有未保存修改时先就地轻确认（不弹系统对话框）。 */
  function requestEditorClose(force = false, onClosed) {
    const ed = state.editor;
    if (!ed) {
      if (typeof onClosed === 'function') onClosed();
      return;
    }
    if (ed.saving) {
      toast('正在保存，请稍候…');
      return;
    }
    if (typeof onClosed === 'function') ed.afterClose = onClosed;
    if (!force && editorDirty(ed)) {
      ed.pendingClose = true;
      ed.pendingNavIndex = 'close';
      pendingFocusSelector = '[data-fd-ws-act="editor-save-continue"]';
      rerender();
      return;
    }
    const afterClose = typeof onClosed === 'function' ? onClosed : ed.afterClose;
    const returnKey = editorKeyOf(ed.kind, ed.item);
    revertEditorWorkshopChanges(ed);
    state.editor = null;
    state.drawerNav = [];
    state.drawerIndex = -1;
    if (returnKey && !String(returnKey).endsWith(':')) pendingFocusSelector = `[data-fd-ws-card="${returnKey.replace(/"/g, '\\"')}"]`;
    rerender();
    if (typeof afterClose === 'function') {
      try { afterClose(); } catch { /* 工作台关闭回调失败不影响编辑器关闭 */ }
    }
  }

  function closeEditor() {
    revertEditorWorkshopChanges(state.editor);
    state.editor = null;
    state.drawerNav = [];
    state.drawerIndex = -1;
    rerender();
  }

  /** 抽屉内上一条 / 下一条导航；脏草稿先就地确认，确认后再切到目标索引。 */
  function requestEditorNavigate(targetIndex) {
    const ed = state.editor;
    const nav = state.drawerNav || [];
    const target = Number(targetIndex);
    if (ed?.saving) {
      toast('正在保存，请稍候…');
      return false;
    }
    if (!ed || !Number.isInteger(target) || target < 0 || target >= nav.length) return false;
    const curKey = editorKeyOf(ed.kind, ed.item);
    const curIdx = Number.isInteger(state.drawerIndex) && state.drawerIndex >= 0
      ? state.drawerIndex
      : nav.findIndex((e) => e.key === curKey);
    if (curIdx === target) return false;
    if (editorDirty(ed)) {
      ed.pendingClose = true;
      ed.pendingNavIndex = target;
      pendingFocusSelector = '[data-fd-ws-act="editor-save-continue"]';
      rerender();
      return true;
    }
    return openEditorAt(target, { nav });
  }

  // ---------- 试演 ----------

  async function runTrial(kind, item, opts = {}) {
    const label = EDITOR_KIND_LABELS[kind] || kind;
    if (!item || typeof item !== 'object') { toast('未找到要试演的条目'); return; }
    if (item._disabled === true || item._ghost === true) {
      toast('该条目当前已屏蔽/未激活，请先恢复后再试演');
      return;
    }
    const isForeshadow = kind === 'foreshadowing';
    const fmode = isForeshadow ? normalizeForeshadowMode(opts.foreshadowMode ?? state.foreshadowMode) : '';
    if (isForeshadow) state.foreshadowMode = fmode;
    const payload = buildTrialPayload(kind, item, { ...opts, ...(isForeshadow ? { foreshadowMode: fmode } : {}) });
    if (!payload) { toast('该类型暂不支持试演'); return; }
    const armable = isArmableTrial(kind);
    const trial = {
      open: true, loading: true, kind, label, payload,
      mode: armable ? 'arm' : 'preview',
      ok: true, armed: undefined, message: '', prompt: '', summary: '', error: '', canEnable: null,
      foreshadowMode: fmode, item, themeId: opts.themeId, dimension: opts.dimension,
    };
    state.trial = trial;
    rerender();
    let res = null;
    try {
      if (isForeshadow) {
        // 伏笔：先只读实时模拟（真实总令，带 foreshadowMode），再尝试挂起下一轮（同样带 foreshadowMode）。
        // 两条路都交给主程序回调；onTrial → runDailyTrial，onArmTrial → buildDailyTrialCue。
        let previewRes = null;
        let armRes = null;
        if (typeof options.onTrial === 'function') {
          try { previewRes = await options.onTrial(payload); } catch (err) { previewRes = { ok: false, message: `试演预览失败：${err && err.message ? err.message : String(err)}` }; }
        } else {
          // 主程序未注入 onTrial 时的兜底：直接走 trialEngine 只读试演（真实总令合成，不改引擎状态）。
          try {
            const c = resolveCtx();
            previewRes = runWorkshopTrial({ ...payload, globalSettings: c.gs, chatState: c.cs, runtimeData: c.runtimeData });
          } catch (err) { previewRes = { ok: false, message: `试演预览失败：${err && err.message ? err.message : String(err)}` }; }
        }
        const blocked = previewRes && previewRes.ok === false && previewRes.canEnable;
        if (!blocked && typeof options.onArmTrial === 'function') {
          try { armRes = await options.onArmTrial(payload); } catch (err) { armRes = { ok: false, message: `试演挂起失败：${err && err.message ? err.message : String(err)}` }; }
        }
        res = mergeForeshadowTrialResults(previewRes, armRes);
        trial.mode = res.previewOnly ? 'preview' : 'arm';
      } else if (armable && typeof options.onArmTrial === 'function') {
        trial.mode = 'arm';
        res = await options.onArmTrial(payload);
      } else if (typeof options.onTrial === 'function') {
        trial.mode = 'preview';
        res = await options.onTrial(payload);
      } else {
        // 主程序未注入试演回调时的兜底：直接走 trialEngine 只读试演（真实总令合成，不改引擎状态）。
        trial.mode = 'preview';
        try {
          const c = resolveCtx();
          res = runWorkshopTrial({ ...payload, globalSettings: c.gs, chatState: c.cs, runtimeData: c.runtimeData });
        } catch (err) {
          res = { ok: false, message: `试演失败：${err && err.message ? err.message : String(err)}` };
        }
      }
    } catch (err) {
      res = { ok: false, message: `试演失败：${err && err.message ? err.message : String(err)}` };
    }
    const r = res && typeof res === 'object' ? res : { ok: true, message: String(res ?? '') };
    const ok = r.ok !== false;
    const mode = trial.mode;
    state.trial = {
      ...trial,
      loading: false,
      mode,
      ok,
      armed: r.armed,
      message: r.message || (ok ? (mode === 'arm' ? '已挂起，等待下一轮生效' : '试演预览已生成') : '试演未通过'),
      prompt: r.prompt || r.fullText || '',
      summary: r.summary || '',
      error: r.error || '',
      canEnable: r.canEnable || null,
    };
    rerender();
  }

  /** 把试演拒绝里的 canEnable 描述落到真实开关上（只开必要的那一个，不覆盖其它用户设置）。 */
  function applyCanEnable(canEnable) {
    const ctx = resolveCtx();
    const gs = ctx.gs;
    const cs = ctx.cs;
    const key = canEnable && canEnable.key;
    if (key === 'enabled') { gs.enabled = true; return true; }
    if (key === 'dailyEnabled') { cs.dailyEnabled = true; return true; }
    if (key === 'dailyTrack') {
      const track = String(canEnable.track || '');
      if (!track) return false;
      gs.dailySubModules = { ...obj(gs.dailySubModules), [track]: true };
      return true;
    }
    if (key === 'arcEnabled') { gs.arcEnabled = true; return true; }
    if (key === 'arcUnpaused') {
      if (!cs.activeArc || typeof cs.activeArc !== 'object') return false;
      cs.activeArc = { ...cs.activeArc, paused: false };
      cs.skipNextTurn = false;
      return true;
    }
    return false;
  }

  /** 🧪 试演被总开关 / 日常分轨 / 故事链模块关闭拦住时：一键开启并重试同一条目。 */
  async function enableForTrial() {
    const t = state.trial;
    const canEnable = t && t.canEnable;
    if (!canEnable) { toast('当前没有可一键开启的开关'); return; }
    if (canEnable.key === 'activeArc') {
      toast('还没有进行中的故事链：请先开局选题材，再来试演手牌');
      return;
    }
    const changed = applyCanEnable(canEnable);
    if (!changed) { toast('无法自动开启该开关，请到规则 / 日常设置里手动开启'); return; }
    t.canEnable = null;
    persistChange('🔓 已开启对应开关，正在重试试演…', () => {
      if (t && t.kind && t.item) {
        runTrial(t.kind, t.item, { foreshadowMode: t.foreshadowMode || state.foreshadowMode, themeId: t.themeId, dimension: t.dimension });
      }
    });
  }

  // ---------- 写动作统一出口 ----------

  function persistChange(okText, afterSuccess) {
    const finish = (saved) => {
      const ok = !saved || saved.ok !== false;
      if (!ok) {
        pendingWriteRetry = () => settleCommit({ render: false }, finish);
        state.writeNotice = { error: saved?.error || '未知错误', text: okText || '操作' };
        rerender();
        toast(`保存失败：${saved?.error || '未知错误'}。修改仍保留在当前会话，请重试保存`);
        return saved || { ok: false, error: '未知错误' };
      }
      pendingWriteRetry = null;
      if (state.writeNotice) state.writeNotice = null;
      if (typeof afterSuccess === 'function') {
        try { afterSuccess(); } catch { /* 写入成功后的界面行为失败不影响已落盘结果 */ }
      }
      rerender();
      if (okText) toast(okText);
      return saved || { ok: true, error: '' };
    };
    pendingWriteRetry = () => settleCommit({ render: false }, finish);
    const pending = settleCommit({ render: false }, finish);
    if (pending && typeof pending.then === 'function') rerender();
    return pending;
  }

  function runWrite(action, okText, afterSuccess) {
    const ctx = resolveCtx();
    const res = applyWorkshopAction(ctx.gs, action);
    if (!res.ok) {
      toast(res.message || '操作失败');
      return res;
    }
    ensureWeightsForAction(action, res);
    persistChange(okText || res.message || '', typeof afterSuccess === 'function' ? () => afterSuccess(res) : null);
    return res;
  }

  function resetBatchState(exit = false) {
    if (exit && batchWorkshopSnapshot) {
      restoreWorkshopSnapshot(batchWorkshopSnapshot);
      batchWorkshopSnapshot = null;
    }
    state.selected = [];
    state.anchorKey = '';
    state.batchConfirm = '';
    state.batchNotice = '';
    state.batchNoticeType = '';
    batchRetryCommit = null;
    if (exit) {
      state.batch = false;
      state.batchExpanded = false;
    }
  }

  function batchSelectedEntries(ctx) {
    const candidates = Array.isArray(state.batchCandidates) ? state.batchCandidates : [];
    const byKey = new Map(candidates.map((e) => [e.key, e]));
    return (Array.isArray(state.selected) ? state.selected : []).map((k) => byKey.get(k)).filter(Boolean);
  }

  function runBatchWrite(type, value) {
    const ctx = resolveCtx();
    const entries = batchSelectedEntries(ctx);
    if (!entries.length) {
      state.batchNotice = '请先勾选至少一个当前筛选内的条目。';
      rerender();
      return;
    }
    const plan = buildBatchWritePlan(entries, { type, value });
    const labels = { enable: '启用', disable: '屏蔽', polarity: '修改极性', audience: '修改门控', delete: '删除' };
    const skipReason = (reason) => {
      if (reason === 'unsupported') return type === 'polarity' ? '类型不支持修改极性' : type === 'audience' ? '类型不支持修改门控' : '类型不支持';
      if (reason === 'protected') {
        if (type === 'delete') return '非本地自建条目（官方/导入包/幽灵已保护）';
        if (type === 'enable' || type === 'disable') return '幽灵条目（不可启用/屏蔽）';
        return '幽灵或非本地包条目（受保护）';
      }
      if (reason === 'invalid') return '缺少有效 ID 或写入值无效';
      return '原因未知';
    };
    const describeSkipped = (skipped) => {
      const grouped = new Map();
      for (const s of skipped) {
        const label = skipReason(s && s.reason);
        grouped.set(label, (grouped.get(label) || 0) + 1);
      }
      return [...grouped.entries()].map(([label, n]) => `${label} ×${n}`).join('、');
    };
    if (!plan.actions.length) {
      const head = type === 'delete' ? '未执行：没有可删除的本地自建条目' : `未执行：所选 ${entries.length} 条均无法${labels[type] || type}`;
      state.batchNotice = `${head}——${describeSkipped(plan.skipped)}。`;
      toast(state.batchNotice);
      rerender();
      return;
    }
    let successCount = 0;
    const failed = [];
    const hadPendingSnapshot = Boolean(batchWorkshopSnapshot);
    if (!batchWorkshopSnapshot) batchWorkshopSnapshot = captureWorkshopSnapshot(ctx.gs);
    for (const { entry, action } of plan.actions) {
      let res;
      try {
        res = applyWorkshopAction(ctx.gs, action);
      } catch (err) {
        res = { ok: false, message: err && err.message ? err.message : String(err) };
      }
      if (!res || res.ok === false) {
        failed.push({ key: entry.key, title: entry.title || entry.item?.name || entry.key, message: res?.message || '操作失败' });
        continue;
      }
      ensureWeightsForAction(action, res);
      successCount += 1;
    }
    const failedKeys = new Set(failed.map((f) => f.key));
    const finish = (saved) => {
      const ok = !saved || saved.ok !== false;
      const parts = [`已${labels[type] || type} ${successCount} 条`];
      if (plan.skipped.length) parts.push(`跳过 ${plan.skipped.length} 条（${describeSkipped(plan.skipped)}）`);
      if (failed.length) parts.push(`失败 ${failed.length} 条：${failed[0].title}（${failed[0].message}）${failed.length > 1 ? ` 等 ${failed.length} 条` : ''}`);
      if (!ok) parts.push(`保存失败：${saved.error || '未知错误'}（${successCount} 条仅当前会话生效，请重试）`);
      state.batchNotice = `批量${labels[type] || type}：${parts.join('；')}。`;
      state.batchNoticeType = !ok ? 'err' : (failed.length ? 'warn' : 'ok');
      state.batchConfirm = '';
      if (ok) {
        state.selected = state.selected.filter((k) => failedKeys.has(k));
        state.anchorKey = state.selected[0] || '';
      }
      if (!ok) {
        batchRetryCommit = () => settleCommit({ render: false }, finish);
        try { showToastMessage(`批量保存失败：${saved.error || '未知错误'}，未写入磁盘`); } catch { /* 忽略 */ }
      } else {
        batchRetryCommit = null;
        if (successCount > 0) batchWorkshopSnapshot = null;
        if (failed.length) {
          try { showToastMessage(`批量操作部分失败：${failed[0].title}：${failed[0].message}`); } catch { /* 忽略 */ }
        } else {
          toast(state.batchNotice);
        }
      }
      rerender();
      return saved || { ok: true, error: '' };
    };
    if (successCount > 0) {
      batchRetryCommit = () => settleCommit({ render: false }, finish);
      const pending = settleCommit({ render: false }, finish);
      if (pending && typeof pending.then === 'function') {
        rerender();
        return pending;
      }
      return pending;
    }
    if (!hadPendingSnapshot) {
      restoreWorkshopSnapshot(batchWorkshopSnapshot);
      batchWorkshopSnapshot = null;
    }
    return finish({ ok: true, error: '' });
  }

  function collectStoryDependencies(ctx) {
    const out = [];
    for (const s of SECTIONS.story) {
      try {
        out.push(...collectBoardEntries(ctx.data, 'story', s.id, { navFilter: null, phaseFilter: '', search: '', filter: 'all', polarityFilter: 'all', subFilter: '' }));
      } catch { /* 单个板块依赖收集失败不阻塞其余依赖 */ }
    }
    return out;
  }

  async function exportBatchSelection() {
    const ctx = resolveCtx();
    const selectedEntries = batchSelectedEntries(ctx);
    if (!selectedEntries.length) {
      state.batchNotice = '请先勾选要导出的条目。';
      rerender();
      return;
    }
    try {
      const availableEntries = collectStoryDependencies(ctx);
      const pack = buildSelectedPack(selectedEntries, { availableEntries, name: `工坊批量导出（${selectedEntries.length} 条所选）` });
      if (!pack || typeof pack !== 'object') throw new Error('打包结果为空');
      const lex = normalizeLexCtx(ctx.lex);
      const installedPackIds = Object.keys(obj(ctx.gs?.workshop?.packs)).filter((id) => id !== pack.packId);
      const out = buildPackExport(pack, { daily: lex.daily, storyArc: lex.story }, { installedPackIds });
      if (!out || out.ok === false || !out.json) {
        const first = (Array.isArray(out?.errors) ? out.errors : []).find((e) => e && e.message);
        throw new Error(first?.message || '导出校验未通过');
      }
      const filename = out.filename || `${pack.packId}.fateweavepack.json`;
      let delivered = '';
      try {
        if (downloadTextFile(filename, out.json)) delivered = `已下载 ${filename}`;
      } catch { /* 回退到复制 */ }
      if (!delivered) {
        if (await copyTextToClipboard(out.json)) delivered = '下载不可用，已复制导出 JSON 到剪贴板';
      }
      if (!delivered) throw new Error('下载与剪贴板均不可用，请检查浏览器权限');
      const depNames = [...pack.daily.customModules, ...pack.daily.cards, ...pack.storyArc.customThemes, ...pack.storyArc.themeCards, ...pack.storyArc.skeletons, ...pack.storyArc.blueprints].map((x) => x?.id).filter(Boolean);
      const extra = Math.max(0, depNames.length - selectedEntries.length);
      state.batchNotice = `导出完成：已打包 ${selectedEntries.length} 条所选${extra ? `，并自动补齐 ${extra} 条依赖` : ''}。${delivered}`;
      toast(state.batchNotice);
    } catch (err) {
      state.batchNotice = `导出失败：${err && err.message ? err.message : String(err)}`;
      try { showToastMessage(state.batchNotice); } catch { /* 忽略 */ }
    }
    rerender();
  }

  function existingIdsForCopy(ctx, kind) {
    const data = ctx.data;
    const ids = new Set();
    const push = (list) => { for (const x of arr(list)) if (x && x.id) ids.add(x.id); };
    switch (kind) {
      case 'dailyModule': push(data.modules); break;
      case 'dailyCard': push(data.cards); break;
      case 'slot': push(data.slotTemplates); break;
      case 'furnace': push(data.furnaceList); break;
      case 'contrast': push(data.contrastFormulas); break;
      case 'foreshadowing': push(data.foreshadowings); break;
      case 'negative': push(data.negativeConstraints); break;
      case 'dailyVector': push(data.dailyVectors); break;
      case 'storyTheme': for (const t of data.themes) { ids.add(t.id); for (const p of P1_P4) push(t.phases[p]); } break;
      case 'storyThemeCard': for (const t of data.themes) for (const p of P1_P4) push(t.phases[p]); break;
      case 'storyVector': case 'storyDimension': for (const d of data.dimensions) { ids.add(d.id); push(d.vectors); } break;
      case 'skeleton': push(data.skeletons); break;
      case 'blueprint': push(data.blueprints); break;
      case 'twist': push(data.twists); break;
      case 'endingTone': push(data.endingTones); break;
      case 'gravityRef': push(data.gravityRefs); break;
      default: break;
    }
    // 包内条目也纳入
    for (const pack of Object.values(data.packs || {})) {
      for (const k of DAILY_PACK_KEYS) {
        if (k === 'slotTables') { for (const name of Object.keys(obj(pack?.daily?.[k]))) ids.add(name); }
        else for (const x of arr(pack?.daily?.[k])) if (x?.id) ids.add(x.id);
      }
      for (const k of STORY_PACK_KEYS) for (const x of arr(pack?.storyArc?.[k])) if (x?.id) ids.add(x.id);
    }
    return [...ids];
  }

  // ---------- 槽位词表（详情内联编辑） ----------

  function slotTableByName(ctx, name) {
    return collectAllSlotTables(ctx.lex, ctx.gs).find((t) => t.name === name) || null;
  }

  function slotTableWriteSource(table) {
    if (!table) return 'custom';
    if (table.source === 'official') return 'official';
    if (table.packId) return table.packId;
    return 'custom';
  }

  /** 当前正在编辑的词库：词库页签优先 state.slotTable，兼容旧的 navFilter 钻取。 */
  function selectedSlotTable(ctx) {
    if (state.slotTab === 'tables' && state.slotTable) return slotTableByName(ctx, state.slotTable);
    if (state.navFilter?.type === 'slotTable') return slotTableByName(ctx, state.navFilter.value);
    return null;
  }

  // ---------- 卡片动作 ----------

  async function handleCardAction(act, fv) {
    const ctx = resolveCtx();
    if (act === 'toggle-reason') {
      state.reasonKey = state.reasonKey === fv ? '' : fv;
      rerender();
      return;
    }
    if (act === 'edit') {
      const entry = findEntry(ctx, fv);
      if (!entry) { toast('未找到该条目，可能已被移除'); return; }
      if (entry.item._ghost) { toast('幽灵卡需先恢复后才能编辑'); return; }
      const item = entry.item;
      const request = { kind: entry.kind, mode: 'edit', item, context: {} };
      if (entry.kind === 'storyThemeCard') {
        // 内联在自建题材相位里的卡（customThemes.phases）标 _inlineLocation:'inline'；扩展包 themeCards 为 ''。
        request.context = { themeId: entry.themeId || item.moduleId, phase: entry.phase || item.phase, inlineLocation: item._inlineLocation === 'inline' ? 'inline' : '' };
      }
      if (entry.kind === 'storyVector') {
        request.context = { dimensionId: entry.dimensionId || item.dimensionId || '', inlineLocation: item._inlineLocation || '' };
      }
      if (entry.kind === 'storyDimension') request.context = { dimensionId: item.id };
      if (entry.kind === 'slotTable') { openSlotTableManager(entry.item.name); return; }
      openEditor(request);
      return;
    }
    if (act === 'copy') {
      const entry = findEntry(ctx, fv);
      if (!entry) { toast('未找到该条目'); return; }
      if (entry.item._ghost) { toast('幽灵卡无需复制'); return; }
      runWrite({
        type: 'copy', kind: entry.kind, item: entry.item,
        context: { moduleId: entry.moduleId || '', themeId: entry.themeId || entry?.item?.moduleId || '', dimensionId: entry.dimensionId || '' },
        existingIds: existingIdsForCopy(ctx, entry.kind),
      }, null);
      return;
    }
    if (act === 'disable' || act === 'enable') {
      const entry = findEntry(ctx, fv);
      if (!entry) { toast('未找到该条目'); return; }
      const res = runWrite({ type: act, kind: entry.kind, item: entry.item }, act === 'disable' ? '已屏蔽（可在「已屏蔽」筛选里找回）' : '已恢复启用');
      if (res.ok && act === 'enable') state.reasonKey = '';
      return;
    }
    if (act === 'restore') {
      const entry = findEntry(ctx, fv);
      if (!entry) { toast('未找到该条目'); return; }
      runWrite({ type: 'restore', kind: entry.kind, item: entry.item }, '已恢复官方原版（并清除官方改写）');
      return;
    }
    if (act === 'delete') {
      const entry = findEntry(ctx, fv);
      if (!entry) { toast('未找到该条目'); return; }
      if (!isCustom(entry.item) || entry.item._ghost) { toast('只能删除自建条目'); return; }
      if (state.pendingDelete !== fv) { state.pendingDelete = fv; rerender(); return; }
      state.pendingDelete = null;
      runWrite({ type: 'delete', kind: entry.kind, item: entry.item }, '已删除自建条目');
      return;
    }
    if (act === 'trial') {
      const entry = findEntry(ctx, fv);
      if (!entry) { toast('未找到该条目'); return; }
      await runTrial(entry.kind, entry.item, { themeId: entry.themeId, dimension: entry.kind === 'storyVector' ? ctx.data.dimensions.find((d) => d.id === (entry.dimensionId || entry.item.dimensionId)) : undefined });
      return;
    }
    if (act === 'toggle-vectors') {
      state.expandVectors = { ...state.expandVectors, [fv]: !state.expandVectors[fv] };
      rerender();
      return;
    }
    // 维度内单条词条动作
    if (act === 'vec-trial' || act === 'vec-edit' || act === 'vec-disable' || act === 'vec-enable' || act === 'vec-restore' || act === 'vec-delete') {
      const hit = findVector(ctx, fv);
      if (!hit) { toast('未找到该镜头词条'); return; }
      const { dim, vec, inlineLocation } = hit;
      if (act === 'vec-trial') {
        await runTrial('storyVector', { ...vec, dimensionId: dim.id }, { dimension: { ...dim, vectors: [vec] } });
        return;
      }
      if (act === 'vec-edit') {
        openEditor({ kind: 'storyVector', mode: 'edit', item: { ...vec, dimensionId: dim.id }, context: { dimensionId: dim.id, inlineLocation } });
        return;
      }
      if (act === 'vec-disable' || act === 'vec-enable') {
        runWrite({ type: act === 'vec-disable' ? 'disable' : 'enable', kind: 'storyVector', item: { ...vec, dimensionId: dim.id } }, act === 'vec-disable' ? '已屏蔽该镜头词条' : '已恢复该镜头词条');
        return;
      }
      if (act === 'vec-restore') {
        runWrite({ type: 'restore', kind: 'storyVector', item: { id: vec.id, dimensionId: dim.id } }, '已恢复官方词条原版');
        return;
      }
      if (act === 'vec-delete') {
        if (!vectorIsCustom(vec)) { toast('只能删除自建词条'); return; }
        const pdk = `vec:${fv}`;
        if (state.pendingDelete !== pdk) { state.pendingDelete = pdk; rerender(); return; }
        state.pendingDelete = null;
        runWrite({ type: 'delete', kind: 'storyVector', item: { ...vec, dimensionId: dim.id, inlineLocation, _packId: vec._packId || dim._packId || '' } }, '已删除自建镜头词条');
        return;
      }
    }
  }

  function item0ThemeId(entry) {
    return entry?.item?.moduleId || entry?.themeId || '';
  }

  // ---------- 编辑器动作 ----------

  function handleEditorLive() {
    // 预览与体检均在本地同步计算（无网络/无重表单），输入即刷新，避免防抖窗口内预览滞后。
    if (liveTimer) { clearTimeout(liveTimer); liveTimer = null; }
    if (!boundRoot || !state.editor) return;
    const ctx = resolveCtx();
    try { syncEditorLive(boundRoot, state.editor, editorCtx(ctx)); } catch { /* 忽略 */ }
  }

  function handleEditorAction(action, fv, el, root) {
    if (!state.editor || state.editor.saving) return;
    const ctx = resolveCtx();
    const ectx = editorCtx(ctx);
    const res = applyEditorAction(state.editor, action, fv, ectx, root, el);
    if (!res || !res.handled) return;
    if (res.tableSave) {
      ensureEditorWorkshopSnapshot(state.editor, ctx.gs);
      const wres = applyWorkshopAction(ctx.gs, { type: 'saveSlotTable', name: res.tableSave.name, words: res.tableSave.words, source: res.tableSave.source });
      if (wres.ok) {
        const ed = state.editor;
        const notice = wres.message || '词表已保存并立即生效';
        beginEditorCommit(ed, () => {
          if (state.editor !== ed) return { ok: true, error: '' };
          const hit = collectAllSlotTables(ctx.lex, ctx.gs).find((t) => t.name === res.tableSave.name);
          ed.draft.tableSource = hit ? (hit.source === 'official' ? 'official' : (hit.packId || 'custom')) : 'custom';
          ed.draft.tableWords = res.tableSave.words.join('\n');
          ed.notice = notice;
          ed.saveError = '';
          toast(notice);
          rerender();
          return { ok: true, error: '' };
        });
      } else {
        revertEditorWorkshopChanges(state.editor);
        state.editor.notice = wres.message || '词表保存失败';
        rerender();
      }
      return;
    }
    if (res.deleteTable) {
      ensureEditorWorkshopSnapshot(state.editor, ctx.gs);
      const wres = applyWorkshopAction(ctx.gs, { type: 'deleteSlotTable', name: res.deleteTable.name, packId: res.deleteTable.packId });
      if (wres.ok) {
        const ed = state.editor;
        const notice = wres.message || '词表已删除';
        beginEditorCommit(ed, () => {
          if (state.editor !== ed) return { ok: true, error: '' };
          ed.draft.tableName = '';
          ed.draft.tableWords = '';
          ed.draft.tableSource = 'new';
          ed.notice = notice;
          ed.saveError = '';
          toast(notice);
          rerender();
          return { ok: true, error: '' };
        });
      } else {
        revertEditorWorkshopChanges(state.editor);
        state.editor.notice = wres.message || '词表删除失败';
        rerender();
      }
      return;
    }
    if (res.focusTemplate) {
      handleEditorLive();
      return;
    }
    if (res.rerender) {
      rerender();
      return;
    }
    if (res.live || res.changed) {
      handleEditorLive();
    }
  }

  function locateCreatedEntry(kind, value, createdId) {
    if (!createdId) return;
    const targetId = kind === 'storyVector' && value?.dimensionId ? String(value.dimensionId) : createdId;
    const locate = () => {
      if (!boundRoot || typeof boundRoot.querySelector !== 'function') return;
      const card = boundRoot.querySelector(`[data-fd-ws-item-id="${targetId}"]`);
      if (!card) return;
      card.classList?.add?.('fw-just-created');
      try { card.scrollIntoView?.({ block: 'center', behavior: 'smooth' }); } catch {
        try { card.scrollIntoView?.(); } catch { /* noop */ }
      }
      if (highlightTimer) clearTimeout(highlightTimer);
      highlightTimer = setTimeout(() => {
        highlightTimer = null;
        state.lastCreatedId = '';
        card.classList?.remove?.('fw-just-created');
      }, 1200);
      highlightTimer?.unref?.();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(locate);
    else locate();
  }

  /**
   * Wave 2 抽屉保存：保存后留在当前条目刷新快照；next=true 时推进到相邻条目。
   * 旧编辑器行为保留在 handleEditorSaveLegacy，便于回退排查。
   */
  function handleEditorSave(opts = {}) {
    const ed = state.editor;
    if (!ed || ed.saving) return false;
    const targetIndex = Number.isInteger(opts.targetIndex) ? opts.targetIndex : null;
    const closeAfter = opts.closeAfter === true;
    const wasNext = opts.next === true;
    const ctx = resolveCtx();
    const ectx = editorCtx(ctx);
    const payload = buildEditorPayload(ed, ectx);
    if (!payload.ok) {
      ed.errors = payload.errors && payload.errors.length ? payload.errors : ['请检查必填项'];
      ed.saveError = '';
      rerender();
      return false;
    }
    ed.lastSaveIntent = { ...opts };
    ed.errors = [];
    ed.notice = '';
    ed.saveError = '';
    const kind = payload.kind;
    const value = payload.value || {};
    const item = payload.item || {};
    const wasIndex = state.drawerIndex;
    const nav = state.drawerNav || [];
    const wasCreate = payload.mode === 'create';
    const tableSave = payload.extra?.tableSave;
    const draftSnapshot = JSON.stringify(ed.draft);
    if (tableSave) {
      ensureEditorWorkshopSnapshot(ed, ctx.gs);
      const wres = applyWorkshopAction(ctx.gs, { type: 'saveSlotTable', name: tableSave.name, words: tableSave.words, source: tableSave.source });
      if (!wres.ok) {
        revertEditorWorkshopChanges(ed);
        ed.errors = [wres.message || '词表保存失败'];
        rerender();
        return false;
      }
      const afterTableSave = typeof ed.afterClose === 'function' ? ed.afterClose : null;
      return beginEditorCommit(ed, () => {
        if (state.editor !== ed) return { ok: true, error: '' };
        ed.draft.tableWords = tableSave.words.join('\n');
        ed.draft.tableSource = tableSave.source === 'official' ? 'official' : 'custom';
        ed.notice = wres.message || '词表已保存并立即生效';
        ed.errors = [];
        ed.saveError = '';
        ed.baseline = draftSnapshot;
        ed.pendingClose = false;
        ed.pendingNavIndex = null;
        const finishTableClose = () => {
          ed.afterClose = null;
          state.editor = null;
          state.drawerNav = [];
          state.drawerIndex = -1;
          if (afterTableSave) { try { afterTableSave(); } catch { /* 忽略关闭回调失败 */ } }
          rerender();
        };
        if (wasNext || targetIndex !== null || closeAfter) {
          const nextTarget = targetIndex !== null ? targetIndex : (wasNext ? wasIndex + 1 : -1);
          if (!closeAfter && nextTarget >= 0 && nextTarget < nav.length) {
            const moved = openEditorAt(nextTarget, { nav, render: false });
            if (moved) {
              ed.afterClose = null;
              rerender();
              toast(wres.message || '已保存，继续编辑下一条');
              return { ok: true, error: '' };
            }
          }
          finishTableClose();
          toast(wres.message || ed.notice || '已保存');
          return { ok: true, error: '' };
        }
        rerender();
        toast(wres.message || ed.notice);
        return { ok: true, error: '' };
      });
    }

    let action;
    if (payload.source === 'official' && payload.mode === 'edit') {
      if (kind === 'storyVector' && value?.inline) action = { type: 'override', kind, id: item.id, patch: { text: value.text } };
      else action = { type: 'override', kind, id: item.id, patch: value };
    } else if (payload.mode === 'create') {
      // 首次提交失败时条目已应用到内存草稿；之后即使改了标题/正文导致重新生成 id，
      // 也必须沿用第一次生成的 id 并 upsert，避免同一草稿在自建词库里出现两份。
      if (ed.inMemoryCreated && ed.inMemoryCreatedId) value.id = ed.inMemoryCreatedId;
      action = { type: 'create', kind, packId: payload.packId || LOCAL_USER_PACK_ID, value, context: state.editor.context || {} };
      if (ed.inMemoryCreated) action.upsert = true;
    } else {
      action = { type: 'update', kind, item, value, context: state.editor.context || {} };
    }
    ensureEditorWorkshopSnapshot(ed, ctx.gs);
    const res = applyWorkshopAction(ctx.gs, action);
    if (!res.ok) {
      revertEditorWorkshopChanges(ed);
      ed.errors = [res.message || '保存失败'];
      rerender();
      return false;
    }
    if (payload.mode === 'create') {
      ed.inMemoryCreated = true;
      ed.inMemoryCreatedId = String(value?.id || '');
    }
    ensureWeightsForAction(action, res);
    const createdId = action.type === 'create' ? String(value?.id || '') : '';
    const afterSave = typeof ed.afterClose === 'function' ? ed.afterClose : null;
    return beginEditorCommit(ed, () => {
      if (state.editor !== ed) {
        toast(res.message || '已保存并生效');
        return { ok: true, error: '' };
      }
      invalidateLexiconCache();
      if (createdId) {
        state.filter = 'all';
        state.search = '';
        state.lastCreatedId = createdId;
        if (kind === 'dailyVector') { state.track = 'daily'; state.section = 'vector'; state.navFilter = null; }
        else if (kind === 'storyDimension') { state.track = 'story'; state.section = 'dimensions'; state.navFilter = null; state.expandVectors[createdId] = true; }
        else if (kind === 'storyVector' && value?.dimensionId) {
          state.track = 'story'; state.section = 'dimensions';
          state.navFilter = { type: 'item', kind: 'storyDimension', id: value.dimensionId };
          state.expandVectors[value.dimensionId] = true;
        } else if (state.navFilter?.type === 'item') state.navFilter = null;
        if (kind !== 'storyVector') state.visibleCount = Math.max(state.visibleCount || PAGE_SIZE, 200);
      }
      const finishClose = (focusKey) => {
        state.editor = null;
        state.drawerNav = [];
        state.drawerIndex = -1;
        if (focusKey) pendingFocusSelector = `[data-fd-ws-card="${String(focusKey).replace(/"/g, '\\"')}"]`;
        if (afterSave) { try { afterSave(); } catch { /* 忽略关闭回调失败 */ } }
        rerender();
      };
      if (wasNext || targetIndex !== null || closeAfter) {
        const nextTarget = targetIndex !== null ? targetIndex : (wasNext ? wasIndex + 1 : -1);
        if (!wasCreate && nextTarget >= 0 && nextTarget < nav.length) {
          const moved = openEditorAt(nextTarget, { nav, render: false });
          if (moved) {
            rerender();
            toast(res.message || '已保存，继续编辑下一条');
            return { ok: true, error: '' };
          }
        }
        if (wasNext && wasCreate) {
          // 新建后条目已经进入索引；若通告栏还有下一条则继续，而不是直接关抽屉。
          const freshCtx = resolveCtx();
          const createdKey = editorKeyOf(kind, { id: createdId, name: value.name });
          const fresh = buildEditorNav(freshCtx, { kind, item: { id: createdId, name: value.name } });
          const createdIdx = fresh.nav.findIndex((e) => e.key === createdKey);
          if (createdIdx >= 0 && createdIdx + 1 < fresh.nav.length) {
            const moved = openEditorAt(createdIdx + 1, { nav: fresh.nav, render: false });
            if (moved) {
              rerender();
              toast(res.message || '已保存，继续编辑下一条');
              return { ok: true, error: '' };
            }
          }
        }
        if (createdId) {
          finishClose(editorKeyOf(kind, { id: createdId, name: value.name }));
          toast(res.message || '已保存并生效');
          locateCreatedEntry(kind, value, createdId);
          return { ok: true, error: '' };
        }
        const fallbackKey = editorKeyOf(kind, item);
        finishClose(closeAfter || nextTarget >= nav.length ? fallbackKey : '');
        toast(res.message || '已保存');
        return { ok: true, error: '' };
      }
      if (wasCreate) {
        finishClose(editorKeyOf(kind, { id: createdId, name: value.name }));
        toast(res.message || '已保存并生效');
        locateCreatedEntry(kind, value, createdId);
        return { ok: true, error: '' };
      }
      // 保留抽屉：用最新合并视图刷新当前条目快照，列表与滚动位置保持不动。
      const freshCtx = resolveCtx();
      const savedKey = editorKeyOf(kind, { id: item.id || value.id || value.name, name: item.name || value.name });
      const fresh = buildEditorNav(freshCtx, { kind, item: { id: item.id || value.id || item.name || value.name } });
      const freshIdx = fresh.nav.findIndex((e) => e.key === savedKey);
      if (freshIdx >= 0) {
        openEditorAt(freshIdx, { nav: fresh.nav, render: false });
        rerender();
      } else {
        closeEditor();
      }
      toast(res.message || '已保存并生效');
      return { ok: true, error: '' };
    });
  }

  function openSlotTableManager(tableName, opts = {}) {
    const ctx = resolveCtx();
    const req = { kind: 'slotTable', mode: 'create', draft: { tableName: '', tableWords: '', tableSource: 'new' } };
    const ed = createEditorState(req, { lex: ctx.lex, gs: ctx.gs, chatState: ctx.cs });
    if (tableName) {
      const hit = collectAllSlotTables(ctx.lex, ctx.gs).find((t) => t.name === tableName);
      if (hit) {
        ed.draft.tableName = hit.name;
        ed.draft.tableWords = hit.words.join('\n');
        ed.draft.tableSource = hit.source === 'official' ? 'official' : (hit.packId || 'custom');
      }
    } else if (!opts.fresh) {
      // 默认载入第一个自建表，便于直接编辑
      const local = collectAllSlotTables(ctx.lex, ctx.gs).find((t) => t.source !== 'official' && !t._ghost);
      if (local) {
        ed.draft.tableName = local.name;
        ed.draft.tableWords = local.words.join('\n');
        ed.draft.tableSource = local.packId || 'custom';
      }
    }
    ed.open = true;
    ed.baseline = JSON.stringify(ed.draft);
    if (state.editor) revertEditorWorkshopChanges(state.editor);
    state.editor = ed;
    state.drawerNav = [];
    state.drawerIndex = -1;
    state.reasonKey = '';
    rerender();
    scrollTop(0);
  }

  // ---------- 扩展包中心动作 ----------

  async function handlePackAction(act, fv) {
    const ctx = resolveCtx();
    const gs = ctx.gs;
    const data = ctx.data;
    if (act === 'ai-generate' || act === 'ai-copy') {
      const mergedDaily = { modules: data.modules, slotBanks: data.slotBanks };
      const mergedStory = { modules: data.themes, dimensions: data.dimensions, skeletons: data.skeletons, blueprints: data.blueprints, twists: data.twists, endingTones: data.endingTones, gravityReferences: data.gravityRefs };
      const output = buildAiExpansionPrompt({
        daily: mergedDaily,
        storyArc: mergedStory,
        slotTables: (data.slotTables || []).filter((t) => !t._ghost).map((t) => t.name),
        gs,
        selections: state.pack.ai.selections,
        direction: state.pack.ai.direction,
        packId: 'ai_expand_pack',
        packName: 'AI 扩充扩展包',
      });
      state.pack.ai.output = output;
      if (act === 'ai-generate') {
        rerender();
        toast(`已生成提示词（${output.length} 字，${state.pack.ai.selections.length} 个板块）`);
        return;
      }
      const ok = await copyTextToClipboard(output);
      rerender();
      toast(ok ? '📋 已复制 AI 扩充规格提示词，可直接粘贴给外部 AI' : '复制失败：请手动全选下方提示词预览复制');
      return;
    }
    if (act === 'ai-reset') {
      state.pack.ai.selections = AI_PROMPT_DEFAULT_SELECTIONS.slice();
      state.pack.ai.direction = '';
      state.pack.ai.output = '';
      rerender();
      return;
    }
    if (act === 'import-check') {
      const raw = state.pack.import.raw || '';
      if (!raw.trim()) { state.pack.import.result = null; state.pack.import.error = '请先粘贴 JSON 或选择 .json 文件。'; rerender(); return; }
      const extracted = extractPackJson(raw);
      const lexForValidator = { daily: normalizeLexCtx(ctx.lex).daily, storyArc: normalizeLexCtx(ctx.lex).story, story: normalizeLexCtx(ctx.lex).story };
      let res;
      try {
        res = validatePack(extracted, lexForValidator, { installedPackIds: Object.keys(data.packs || {}), existingPackIds: Object.keys(data.packs || {}) });
      } catch (err) {
        res = { ok: false, errors: [{ path: '$', message: `预检异常：${err && err.message ? err.message : String(err)}` }], warnings: [], stats: {}, packId: '', packName: '', version: '', upgrade: false, pack: null };
      }
      state.pack.import.result = res;
      state.pack.import.error = '';
      rerender();
      if (res.ok) toast(res.errors?.length ? '预检完成：有阻断错误' : `预检通过${res.warnings?.length ? `（${res.warnings.length} 条软建议）` : ''}`);
      else toast(`预检未通过：${res.errors?.length || 0} 条阻断错误`);
      return;
    }
    if (act === 'import-confirm') {
      const res = state.pack.import.result;
      if (!res || !res.pack || res.ok === false || (res.errors && res.errors.length)) {
        toast('预检未通过，禁止强行导入');
        return;
      }
      runWrite({ type: 'pack-import', pack: res.pack }, null, () => {
        state.pack.import = { raw: '', fileName: '', result: null, error: '' };
      });
      return;
    }
    if (act === 'import-clear') {
      state.pack.import = { raw: '', fileName: '', result: null, error: '' };
      rerender();
      return;
    }
    if (act === 'pack-toggle') {
      runWrite({ type: 'pack-toggle', packId: fv }, null);
      return;
    }
    if (act === 'pack-export' || act === 'pack-copy') {
      const pack = data.packs?.[fv];
      if (!pack) { toast('未找到扩展包'); return; }
      let json = '';
      let filename = `${fv}.fateweave.json`;
      try {
        if (typeof buildPackExport === 'function') {
          const lexForValidator = { daily: normalizeLexCtx(ctx.lex).daily, storyArc: normalizeLexCtx(ctx.lex).story };
          // 导出自身包时不要把自身算作「已安装同 ID 包」，避免误报冲突/升级提示；其它已安装包照常传入。
          const installedOthers = Object.keys(data.packs || {}).filter((id) => id !== fv);
          const out = buildPackExport(pack, lexForValidator, { installedPackIds: installedOthers });
          if (out && out.ok && out.json) { json = out.json; filename = out.filename || filename; }
          else if (out && out.json) { json = out.json; filename = out.filename || filename; }
        }
      } catch { json = ''; }
      if (!json) {
        try { json = JSON.stringify(pack, null, 2); } catch { json = ''; }
      }
      if (!json) { toast('导出失败：无法序列化扩展包'); return; }
      if (act === 'pack-copy') {
        const ok = await copyTextToClipboard(json);
        toast(ok ? `已复制扩展包 JSON（${Math.round(byteSize(json) / 1024 * 10) / 10} KB）` : '复制失败：请改用「导出 JSON」');
        return;
      }
      const downloaded = downloadTextFile(filename, json);
      if (downloaded) { toast(`已导出 ${filename}`); return; }
      const copied = await copyTextToClipboard(json);
      toast(copied ? '当前环境不支持下载，已改为复制 JSON 到剪贴板' : '下载与复制均不可用，请检查浏览器权限');
      return;
    }
    if (act === 'pack-uninstall') {
      if (fv === LOCAL_USER_PACK_ID) { toast('内置本地创作包不可卸载'); return; }
      const pack = data.packs?.[fv];
      if (!pack) { toast('未找到扩展包'); return; }
      const refs = packActiveRefs(ctx.cs, pack);
      if (refs.length && state.pendingUninstall !== fv) {
        state.pendingUninstall = fv;
        rerender();
        toast('当前故事链正引用该包，请再次点击确认卸载');
        return;
      }
      state.pendingUninstall = null;
      runWrite({ type: 'pack-uninstall', packId: fv }, null, () => {
        if (state.editor && state.editor.packId === fv) state.editor = null;
        if (state.trial && state.trial.open) state.trial = null;
      });
      return;
    }
  }

  // ---------- 点击总入口 ----------

  async function handleClick(act, fv, arg, el, event) {
    if (act === 'ed:' || String(act).startsWith('ed:')) return;
    if (['nav-module', 'nav-table', 'nav-furnace', 'nav-theme', 'nav-item'].includes(act)) {
      const navInput = boundRoot && boundRoot.querySelector ? boundRoot.querySelector('[data-fd-ws-navsearch]') : null;
      if (navInput) state.navSearch = String(navInput.value ?? '');
      closeOverlayState(false);
      state.infoOpen = false;
      state.catDrawerOpen = false;
      pendingFocusSelector = '#fd_ws_canvas';
    }
    switch (act) {
      case 'track': {
        if (!['daily', 'story', 'pack', 'dice'].includes(fv)) return;
        state.track = fv;
        state.section = fv === 'pack' ? '' : (SECTIONS[fv][0]?.id || '');
        state.navFilter = null;
        state.phaseFilter = '';
        state.subFilter = '';
        state.slotWordInput = '';
        state.slotWordEdit = -1;
        state.slotTab = 'templates';
        state.slotTable = '';
        state.slotBatchInput = '';
        state.slotPopover = null;
        state.slotTrial = {};
        state.wordVisible = 0;
        state.search = '';
        state.navSearch = '';
        state.filter = 'all';
        state.polarityFilter = 'all';
        state.visibleCount = PAGE_SIZE;
        state.reasonKey = '';
        state.pendingDelete = null;
        state.compatView = 'packs';
        closeOverlayState(false);
        state.infoOpen = false;
        state.catDrawerOpen = false;
        state.mobileOpen = fv === 'pack' ? false : true;
        resetBatchState(true);
        rerender();
        return;
      }
      case 'section': {
        const sec = SECTION_MAP[fv];
        if (!sec) return;
        state.track = sec.track;
        state.section = fv;
        state.navFilter = null;
        state.phaseFilter = '';
        state.subFilter = '';
        state.slotWordInput = '';
        state.slotWordEdit = -1;
        state.slotTab = 'templates';
        state.slotTable = '';
        state.slotBatchInput = '';
        state.slotPopover = null;
        state.slotTrial = {};
        state.wordVisible = 0;
        state.search = '';
        state.navSearch = '';
        state.filter = 'all';
        state.polarityFilter = 'all';
        state.visibleCount = PAGE_SIZE;
        state.reasonKey = '';
        state.pendingDelete = null;
        state.infoOpen = false;
        state.catDrawerOpen = false;
        state.mobileOpen = true;
        resetBatchState(true);
        rerender();
        return;
      }
      case 'batch-toggle-mode': {
        if (state.batch) resetBatchState(true);
        else { state.batch = true; resetBatchState(false); state.batchExpanded = false; }
        rerender();
        return;
      }
      case 'batch-retry': {
        if (!state.batch || typeof batchRetryCommit !== 'function') return;
        await batchRetryCommit();
        return;
      }
      case 'write-retry': {
        if (typeof pendingWriteRetry !== 'function') return;
        await pendingWriteRetry();
        return;
      }
      case 'batch-expand': {
        if (!state.batch) return;
        state.batchExpanded = !state.batchExpanded;
        rerender();
        return;
      }
      case 'batch-select-all': {
        if (!state.batch) return;
        const keys = (Array.isArray(state.batchCandidates) ? state.batchCandidates : []).map((e) => e.key);
        state.selected = keys.slice();
        state.anchorKey = keys[0] || '';
        state.batchConfirm = '';
        rerender();
        return;
      }
      case 'batch-invert': {
        if (!state.batch) return;
        const keys = (Array.isArray(state.batchCandidates) ? state.batchCandidates : []).map((e) => e.key);
        state.selected = invertBatchSelection(state.selected, keys);
        state.anchorKey = state.selected[0] || '';
        state.batchConfirm = '';
        rerender();
        return;
      }
      case 'batch-clear': {
        if (!state.batch) return;
        resetBatchState(false);
        rerender();
        return;
      }
      case 'batch-toggle': {
        if (!state.batch) return;
        const keys = (Array.isArray(state.batchCandidates) ? state.batchCandidates : []).map((e) => e.key);
        const checked = el && typeof el.checked === 'boolean' ? el.checked : false;
        const shiftKey = Boolean(event && event.shiftKey && state.anchorKey && keys.includes(state.anchorKey));
        state.selected = updateBatchSelection(state.selected, keys, fv, { checked, shiftKey, anchorKey: state.anchorKey });
        if (!shiftKey) state.anchorKey = fv;
        state.batchConfirm = '';
        rerender();
        return;
      }
      case 'batch-enable': if (state.batch) runBatchWrite('enable'); return;
      case 'batch-disable': if (state.batch) runBatchWrite('disable'); return;
      case 'batch-apply-polarity': {
        if (!state.batch) return;
        const sel = boundRoot && boundRoot.querySelector ? boundRoot.querySelector('[data-fd-ws-batch-select="polarity"]') : null;
        runBatchWrite('polarity', sel ? String(sel.value || 'default') : 'default');
        return;
      }
      case 'batch-apply-audience': {
        if (!state.batch) return;
        const sel = boundRoot && boundRoot.querySelector ? boundRoot.querySelector('[data-fd-ws-batch-select="audience"]') : null;
        runBatchWrite('audience', sel ? String(sel.value || 'default') : 'default');
        return;
      }
      case 'batch-delete-ask': {
        if (!state.batch || !Array.isArray(state.selected) || !state.selected.length) return;
        state.batchConfirm = 'delete';
        rerender();
        return;
      }
      case 'batch-delete-cancel': if (state.batch) { state.batchConfirm = ''; rerender(); } return;
      case 'batch-delete-confirm': if (state.batch) { state.batchConfirm = ''; runBatchWrite('delete'); } return;
      case 'batch-export': if (state.batch) await exportBatchSelection(); return;
      case 'search-scope': {
        const next = fv === 'all' ? 'all' : 'category';
        state.searchScope = next;
        applyPrefs({ scope: next });
        state.visibleCount = PAGE_SIZE;
        state.pendingDelete = null;
        rerender();
        return;
      }
      case 'view-mode': {
        const next = fv === 'grid' ? 'grid' : 'list';
        state.viewMode = next;
        applyPrefs({ view: next });
        state.visibleCount = PAGE_SIZE;
        state.pendingDelete = null;
        rerender();
        return;
      }
      case 'info-open': {
        state.catDrawerOpen = false;
        state.infoOpen = true;
        rerender();
        return;
      }
      case 'info-close': {
        if (!state.infoOpen) return;
        state.infoOpen = false;
        pendingFocusSelector = '[data-fd-ws-act="info-open"]';
        rerender();
        return;
      }
      case 'cat-drawer-toggle': {
        if (state.catDrawerOpen) {
          state.catDrawerOpen = false;
          pendingFocusSelector = '[data-fd-ws-act="cat-drawer-toggle"]';
        } else {
          state.infoOpen = false;
          state.catDrawerOpen = true;
        }
        rerender();
        return;
      }
      case 'cat-drawer-close': {
        if (!state.catDrawerOpen) return;
        state.catDrawerOpen = false;
        pendingFocusSelector = '[data-fd-ws-act="cat-drawer-toggle"]';
        rerender();
        return;
      }
      case 'pack-view': {
        state.compatView = fv === 'cards' ? 'cards' : 'packs';
        rerender();
        return;
      }
      case 'nav-group-toggle': {
        const group = String(fv || getAttr(el, 'data-fd-ws-group') || '');
        if (!group) return;
        const groups = { ...(state.prefs?.groups || {}) };
        // 所有工坊大类分组默认展开；未写入偏好时直接取反会把 undefined 变成 true，导致首次点击无法折叠。
        const currentlyOpen = navOpen(state, group, true);
        groups[group] = !currentlyOpen;
        applyPrefs({ groups: { [group]: groups[group] } });
        rerender();
        return;
      }
      case 'navsearch': {
        state.navSearch = String(fv || '');
        rerender();
        return;
      }
      case 'mobile-back': state.mobileOpen = false; rerender(); return;
      case 'filter': state.filter = ['all', 'custom', 'modified', 'disabled'].includes(fv) ? fv : 'all'; state.visibleCount = PAGE_SIZE; state.pendingDelete = null; rerender(); return;
      case 'polarity': {
        if (state.track !== 'daily' || state.section !== 'modules') return;
        state.polarityFilter = ['all', 'positive', 'negative'].includes(fv) ? fv : 'all';
        state.visibleCount = PAGE_SIZE;
        state.pendingDelete = null;
        rerender();
        return;
      }
      case 'phase': {
        if (state.section !== 'themes') return;
        state.phaseFilter = state.phaseFilter === fv ? '' : fv;
        state.visibleCount = PAGE_SIZE;
        state.mobileOpen = true;
        rerender();
        return;
      }
      case 'guide-toggle':
      case 'quick-toggle': state.guideOpen = !state.guideOpen; rerender(); return;
      case 'map-toggle': {
        const id = String(fv || '');
        if (!id) return;
        state.mapOpen = state.mapOpen || {};
        state.mapOpen[id] = !state.mapOpen[id];
        rerender();
        return;
      }
      case 'board-track-toggle': {
        const trackKey = getAttr(el, 'data-fd-ws-track') || fv;
        const meta = DAILY_SECTION_META_BY_TRACK[String(trackKey || '')];
        if (!meta) return;
        const ctx = resolveCtx();
        const gs = ctx.gs;
        if (meta.switchKey === 'dailyVectorEnabled') {
          gs.dailyVectorEnabled = gs.dailyVectorEnabled === false;
        } else {
          if (!gs.dailySubModules || typeof gs.dailySubModules !== 'object') gs.dailySubModules = {};
          gs.dailySubModules[meta.switchKey] = gs.dailySubModules[meta.switchKey] === false;
        }
        persistChange('', () => {
          if (typeof options.clearPromptSlots === 'function') { try { options.clearPromptSlots(); } catch { /* 忽略 */ } }
          if (typeof options.onStateChanged === 'function') { try { options.onStateChanged(); } catch { /* 忽略 */ } }
        });
        return;
      }
      case 'slot-tab': {
        state.slotTab = fv === 'tables' ? 'tables' : 'templates';
        state.slotPopover = null;
        state.mobileOpen = true;
        rerender();
        return;
      }
      case 'slot-lib-select': {
        state.slotTable = String(fv || '');
        state.slotWordInput = '';
        state.slotWordEdit = -1;
        state.wordVisible = 0;
        state.slotBatchInput = '';
        rerender();
        return;
      }
      case 'slot-lib-back': {
        state.slotTable = '';
        state.slotWordInput = '';
        state.slotWordEdit = -1;
        state.slotBatchInput = '';
        rerender();
        return;
      }
      case 'new-slot-table': openSlotTableManager('', { fresh: true }); return;
      case 'slot-preview': {
        const rect = el && typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
        const vw = (typeof window !== 'undefined' && window.innerWidth) || 1200;
        const vh = (typeof window !== 'undefined' && window.innerHeight) || 800;
        const geo = computeAnchoredPopoverGeometry({ anchorRect: rect, vw, vh, width: 280, popoverHeight: 220, align: 'start' });
        state.slotPopover = { table: String(fv || ''), top: geo.top, left: geo.left, width: geo.width, maxHeight: geo.maxHeight };
        rerender();
        return;
      }
      case 'slot-popover-close': state.slotPopover = null; rerender(); return;
      case 'slot-popover-edit': {
        const name = String(fv || '');
        state.slotPopover = null;
        state.slotTab = 'tables';
        state.slotTable = name;
        state.slotWordInput = '';
        state.slotWordEdit = -1;
        state.wordVisible = 0;
        state.mobileOpen = true;
        rerender();
        return;
      }
      case 'slot-trial': {
        const ctx = resolveCtx();
        const entry = findEntry(ctx, String(fv || ''));
        if (!entry) return;
        state.slotTrial = state.slotTrial || {};
        state.slotTrial[entry.key] = buildSlotTrial(entry.item?.template || entry.item?.text || '', slotTableMap(ctx.data.slotTables));
        rerender();
        return;
      }
      case 'slot-batch-save': {
        const ctx = resolveCtx();
        const table = selectedSlotTable(ctx);
        const words = parseBatchWords(state.slotBatchInput);
        if (!table) { toast('未找到该词表'); return; }
        if (!words.length) { toast('请先粘贴词条（一行一个词）'); return; }
        const merged = arr(table.words).slice();
        for (const w of words) if (!merged.includes(w)) merged.push(w);
        state.slotBatchInput = '';
        runWrite({ type: 'saveSlotTable', name: table.name, words: merged, source: slotTableWriteSource(table) }, `已批量导入 ${merged.length - arr(table.words).length} 个新词`);
        return;
      }
      case 'search-all-categories':
        state.navFilter = null;
        state.phaseFilter = '';
        state.searchScope = 'all';
        applyPrefs({ scope: 'all' });
        state.visibleCount = PAGE_SIZE;
        rerender();
        return;
      case 'more': state.visibleCount += PAGE_SIZE; rerender(); return;
      case 'clear-search': state.search = ''; state.searchScope = 'category'; applyPrefs({ scope: 'category' }); state.visibleCount = PAGE_SIZE; rerender(); return;
      case 'reset-view': state.search = ''; state.searchScope = 'category'; applyPrefs({ scope: 'category' }); state.filter = 'all'; state.polarityFilter = 'all'; state.navFilter = null; state.phaseFilter = ''; state.subFilter = ''; state.navSearch = ''; state.visibleCount = PAGE_SIZE; rerender(); return;
      case 'nav-clear': state.navFilter = null; state.phaseFilter = ''; state.visibleCount = PAGE_SIZE; rerender(); return;
      case 'nav-module': state.track = 'daily'; state.section = 'modules'; state.navFilter = { type: 'module', value: fv }; state.phaseFilter = ''; state.polarityFilter = 'all'; state.visibleCount = PAGE_SIZE; state.search = ''; state.filter = 'all'; state.mobileOpen = true; rerender(); return;
      case 'nav-table': state.track = 'daily'; state.section = 'slots'; state.navFilter = { type: 'slotTable', value: fv }; state.phaseFilter = ''; state.visibleCount = PAGE_SIZE; state.search = ''; state.filter = 'all'; state.mobileOpen = true; rerender(); return;
      case 'nav-furnace': state.track = 'daily'; state.section = 'furnace'; state.navFilter = { type: 'furnace', value: fv }; state.phaseFilter = ''; state.visibleCount = PAGE_SIZE; state.search = ''; state.filter = 'all'; state.mobileOpen = true; rerender(); return;
      case 'nav-theme': state.track = 'story'; state.section = 'themes'; state.navFilter = { type: 'theme', value: fv }; state.phaseFilter = ''; state.visibleCount = PAGE_SIZE; state.search = ''; state.filter = 'all'; state.mobileOpen = true; rerender(); return;
      case 'nav-item': {
        const kind = fv;
        const section = SECTION_OF_KIND[kind];
        if (!section) return;
        state.track = SECTION_MAP[section]?.track || state.track;
        state.section = section;
        state.navFilter = { type: 'item', kind, id: arg || '' };
        state.phaseFilter = '';
        state.visibleCount = PAGE_SIZE;
        state.search = '';
        state.filter = 'all';
        state.mobileOpen = true;
        rerender();
        return;
      }
      case 'scope-filter': state.subFilter = fv || ''; state.visibleCount = PAGE_SIZE; state.pendingDelete = null; rerender(); return;
      case 'weight-cycle': {
        const modId = String(fv || '');
        if (!modId) return;
        const ctx = resolveCtx();
        const cs = ctx.cs;
        if (!cs.blocks || typeof cs.blocks !== 'object') cs.blocks = {};
        const raw = cs.blocks[modId];
        const cur = raw === 'x1' || raw === 'x2' || raw === 'x3' ? raw : 'off';
        const next = WEIGHT_CYCLE[(WEIGHT_CYCLE.indexOf(cur) + 1) % WEIGHT_CYCLE.length];
        cs.blocks[modId] = next;
        persistChange(`权重已切换为「${WEIGHT_LABEL[next]}」（${next}）`);
        return;
      }
      case 'slot-word-focus': {
        const input = boundRoot && boundRoot.querySelector ? boundRoot.querySelector('#fd_ws_slot_word_input') : null;
        if (input && typeof input.focus === 'function') input.focus({ preventScroll: true });
        return;
      }
      case 'slot-word-cancel': state.slotWordInput = ''; state.slotWordEdit = -1; rerender(); return;
      case 'slot-word-more': state.wordVisible = (Number(state.wordVisible) || 0) + SLOT_WORD_PAGE; rerender(); return;
      case 'slot-word-edit': {
        const ctx = resolveCtx();
        const table = selectedSlotTable(ctx);
        const idx = Number(arg);
        const words = arr(table?.words);
        if (!(idx >= 0 && idx < words.length)) return;
        state.slotWordInput = words[idx];
        state.slotWordEdit = idx;
        rerender();
        return;
      }
      case 'slot-word-delete': {
        const ctx = resolveCtx();
        const table = selectedSlotTable(ctx);
        const idx = Number(arg);
        const words = arr(table?.words).slice();
        if (!(idx >= 0 && idx < words.length)) return;
        words.splice(idx, 1);
        state.slotWordInput = '';
        state.slotWordEdit = -1;
        runWrite({ type: 'saveSlotTable', name: table.name, words, source: slotTableWriteSource(table) }, '已删除该词条并立即生效');
        return;
      }
      case 'slot-word-save': {
        const ctx = resolveCtx();
        const table = selectedSlotTable(ctx);
        if (!table) { toast('未找到该词表'); return; }
        const text = String(state.slotWordInput || '').trim();
        if (!text) { toast('请先输入词条'); return; }
        const words = arr(table.words).slice();
        const editing = Number.isInteger(state.slotWordEdit) ? state.slotWordEdit : -1;
        if (editing >= 0 && editing < words.length) words[editing] = text;
        else if (!words.includes(text)) words.push(text);
        state.slotWordInput = '';
        state.slotWordEdit = -1;
        runWrite({ type: 'saveSlotTable', name: table.name, words, source: slotTableWriteSource(table) }, editing >= 0 ? '词条已更新并立即生效' : '词条已新增并立即生效');
        return;
      }
      case 'slot-table-edit': openSlotTableManager(String(fv || '')); return;
      case 'slot-table-restore': runWrite({ type: 'enable', kind: 'slotTable', item: { name: String(fv || '') } }, '词表已恢复'); return;
      case 'slot-table-delete': {
        const name = String(fv || '');
        if (!name) return;
        if (state.pendingDelete !== `slotTable:${name}`) { state.pendingDelete = `slotTable:${name}`; rerender(); return; }
        const ctx = resolveCtx();
        const table = slotTableByName(ctx, name);
        state.pendingDelete = null;
        state.navFilter = null;
        state.slotTable = '';
        runWrite({ type: 'deleteSlotTable', name, packId: table?.packId || '' }, '词表已删除');
        return;
      }
      case 'theme-edit': {
        const ctx = resolveCtx();
        const t = arr(ctx.data.themes).find((x) => x && x.id === fv);
        if (!t) { toast('未找到该题材，可能已被移除'); return; }
        openEditor({ kind: 'storyTheme', mode: 'edit', item: t, context: {} });
        return;
      }
      case 'theme-export': {
        const ctx = resolveCtx();
        const t = arr(ctx.data.themes).find((x) => x && x.id === fv);
        if (!t) { toast('未找到该题材'); return; }
        downloadTextFile(`theme-${t.id}.json`, JSON.stringify({ schema: 'fate_weave_theme_export_v1', theme: stripInternalFields(t) }, null, 2));
        toast('已导出题材 JSON 到下载目录');
        return;
      }
      case 'theme-delete': {
        const ctx = resolveCtx();
        const t = arr(ctx.data.themes).find((x) => x && x.id === fv);
        if (!t) { toast('未找到该题材'); return; }
        if (state.pendingDelete !== `theme:${t.id}`) { state.pendingDelete = `theme:${t.id}`; rerender(); return; }
        state.pendingDelete = null;
        state.navFilter = null;
        runWrite({ type: 'delete', kind: 'storyTheme', item: t }, '已删除自建题材');
        return;
      }
      case 'module-export': {
        const ctx = resolveCtx();
        const mod = arr(ctx.data.modules).find((x) => x && x.id === fv);
        if (!mod) { toast('未找到该大类'); return; }
        const json = JSON.stringify({ schema: 'fate_weave_module_export_v1', module: stripInternalFields(mod) }, null, 2);
        const ok = downloadTextFile(`module-${mod.id}.json`, json);
        toast(ok ? '已导出大类 JSON 到下载目录' : '当前环境不支持下载');
        return;
      }
      case 'module-delete': {
        const ctx = resolveCtx();
        const mod = arr(ctx.data.modules).find((x) => x && x.id === fv);
        if (!mod) { toast('未找到该大类'); return; }
        if (!isCustom(mod)) { toast('官方大类不能删除；可在权重胶囊处关闭或屏蔽'); return; }
        if (state.pendingDelete !== `module:${mod.id}`) { state.pendingDelete = `module:${mod.id}`; rerender(); return; }
        state.pendingDelete = null;
        state.navFilter = null;
        runWrite({ type: 'delete', kind: 'dailyModule', item: mod }, `已删除大类「${mod.name || mod.id}」及其卡片`);
        return;
      }
      case 'new-custom-module': openEditor({ kind: 'dailyModule', mode: 'create' }); return;
      case 'edit-module': {
        const ctx = resolveCtx();
        const mod = arr(ctx.data.modules).find((m) => m && m.id === fv);
        if (!mod) { toast('未找到该大类，可能已被移除'); return; }
        openEditor({ kind: 'dailyModule', mode: 'edit', item: mod, context: {} });
        return;
      }
      case 'new-theme': openEditor({ kind: 'storyTheme', mode: 'create' }); return;
      case 'new-dailyCard': openEditor({ kind: 'dailyCard', mode: 'create', context: { moduleId: state.navFilter?.type === 'module' ? state.navFilter.value : undefined } }); return;
      case 'new-slot': openEditor({ kind: 'slot', mode: 'create' }); return;
      case 'slot-tables-manager': openSlotTableManager(''); return;
      case 'new-furnace': openEditor({ kind: 'furnace', mode: 'create' }); return;
      case 'new-contrast': openEditor({ kind: 'contrast', mode: 'create' }); return;
      case 'new-foreshadowing': openEditor({ kind: 'foreshadowing', mode: 'create' }); return;
      case 'new-negative': openEditor({ kind: 'negative', mode: 'create' }); return;
      case 'new-dailyVector': openEditor({ kind: 'dailyVector', mode: 'create' }); return;
      case 'new-theme-card': {
        const themeId = fv || (state.navFilter?.type === 'theme' ? state.navFilter.value : '');
        openEditor({ kind: 'storyThemeCard', mode: 'create', context: { themeId, phase: P1_P4.includes(arg) ? arg : (state.phaseFilter || 'P1') } });
        return;
      }
      case 'new-dimension': openEditor({ kind: 'storyDimension', mode: 'create' }); return;
      case 'new-vector': openEditor({ kind: 'storyVector', mode: 'create', context: { dimensionId: fv || undefined } }); return;
      case 'new-skeleton': openEditor({ kind: 'skeleton', mode: 'create' }); return;
      case 'new-blueprint': openEditor({ kind: 'blueprint', mode: 'create' }); return;
      case 'new-twist': openEditor({ kind: 'twist', mode: 'create' }); return;
      case 'new-endingTone': openEditor({ kind: 'endingTone', mode: 'create' }); return;
      case 'new-gravityRef': openEditor({ kind: 'gravityRef', mode: 'create' }); return;
      case 'trial': case 'toggle-reason': case 'edit': case 'copy': case 'disable': case 'enable': case 'restore': case 'delete':
      case 'toggle-vectors': case 'vec-trial': case 'vec-edit': case 'vec-disable': case 'vec-enable': case 'vec-restore': case 'vec-delete': {
        await handleCardAction(act, fv);
        return;
      }
      case 'editor-save': handleEditorSave(); return;
      case 'editor-save-next': handleEditorSave({ next: true }); return;
      case 'editor-save-retry': retryEditorSave(); return;
      case 'editor-prev': {
        if (!state.editor) return;
        const nav = state.drawerNav || [];
        const key = editorKeyOf(state.editor.kind, state.editor.item);
        let idx = Number.isInteger(state.drawerIndex) && state.drawerIndex >= 0 ? state.drawerIndex : nav.findIndex((e) => e.key === key);
        if (idx < 0) idx = (nav.findIndex((e) => e.key === key) + 1) || 0;
        requestEditorNavigate(idx - 1);
        return;
      }
      case 'editor-next': {
        if (!state.editor) return;
        const nav = state.drawerNav || [];
        const key = editorKeyOf(state.editor.kind, state.editor.item);
        let idx = Number.isInteger(state.drawerIndex) && state.drawerIndex >= 0 ? state.drawerIndex : nav.findIndex((e) => e.key === key);
        if (idx < 0) idx = (nav.findIndex((e) => e.key === key) + 1) || 0;
        requestEditorNavigate(idx + 1);
        return;
      }
      case 'editor-save-continue': {
        const ed = state.editor;
        if (!ed) return;
        if (ed.pendingNavIndex === 'close') handleEditorSave({ closeAfter: true });
        else if (Number.isInteger(ed.pendingNavIndex)) handleEditorSave({ targetIndex: ed.pendingNavIndex });
        else handleEditorSave();
        return;
      }
      case 'editor-toggle': {
        const ed = state.editor;
        if (!ed || ed.saving) return;
        const entry = findEntry(ctx, editorKeyOf(ed.kind, ed.item));
        if (!entry) { toast('未找到该条目'); return; }
        if (editorDirty(ed)) { toast('请先保存或放弃当前修改，再切换启用状态'); return; }
        const kind = ed.kind;
        const item = entry.item;
        const actionType = item._disabled ? 'enable' : 'disable';
        ensureEditorWorkshopSnapshot(ed, ctx.gs);
        const wr = applyWorkshopAction(ctx.gs, { type: actionType, kind, item });
        if (!wr.ok) { revertEditorWorkshopChanges(ed); toast(wr.message || '操作失败'); return; }
        ensureWeightsForAction({ type: actionType, kind, item }, wr);
        const okText = actionType === 'disable' ? '已屏蔽（可在「已屏蔽」筛选里找回）' : '已恢复启用';
        beginEditorCommit(ed, () => {
          if (state.editor !== ed) return { ok: true, error: '' };
          invalidateLexiconCache();
          const freshCtx = resolveCtx();
          const fresh = buildEditorNav(freshCtx, { kind, item: { id: item.id || item.name, name: item.name } });
          const key = editorKeyOf(kind, item);
          const idx = fresh.nav.findIndex((e) => e.key === key);
          if (idx >= 0) {
            state.drawerNav = fresh.nav;
            openEditorAt(idx, { nav: fresh.nav, render: false });
          } else {
            state.editor = null;
            state.drawerNav = [];
            state.drawerIndex = -1;
          }
          rerender();
          toast(okText);
          return { ok: true, error: '' };
        });
        return;
      }
      case 'editor-restore': {
        const ed = state.editor;
        if (!ed || ed.saving) return;
        const entry = findEntry(ctx, editorKeyOf(ed.kind, ed.item));
        if (!entry) { toast('未找到该条目'); return; }
        if (editorDirty(ed)) { toast('请先保存或放弃当前修改，再还原官方原版'); return; }
        const kind = ed.kind;
        const item = entry.item;
        ensureEditorWorkshopSnapshot(ed, ctx.gs);
        const wr = applyWorkshopAction(ctx.gs, { type: 'restore', kind, item });
        if (!wr.ok) { revertEditorWorkshopChanges(ed); toast(wr.message || '还原失败'); return; }
        ensureWeightsForAction({ type: 'restore', kind, item }, wr);
        beginEditorCommit(ed, () => {
          if (state.editor !== ed) return { ok: true, error: '' };
          invalidateLexiconCache();
          const freshCtx = resolveCtx();
          const fresh = buildEditorNav(freshCtx, { kind, item: { id: item.id || item.name, name: item.name } });
          const key = editorKeyOf(kind, item);
          const idx = fresh.nav.findIndex((e) => e.key === key);
          if (idx >= 0) {
            state.drawerNav = fresh.nav;
            openEditorAt(idx, { nav: fresh.nav, render: false });
          } else {
            state.editor = null;
            state.drawerNav = [];
            state.drawerIndex = -1;
          }
          rerender();
          toast('已恢复官方原版（并清除官方改写）');
          return { ok: true, error: '' };
        });
        return;
      }
      case 'editor-copy': {
        const ed = state.editor;
        if (!ed || ed.saving) return;
        const entry = findEntry(ctx, editorKeyOf(ed.kind, ed.item));
        if (!entry) { toast('未找到该条目'); return; }
        if (entry.item._ghost) { toast('幽灵卡无需复制'); return; }
        if (editorDirty(ed)) { toast('请先保存或放弃当前修改，再复制条目'); return; }
        const kind = ed.kind;
        const item = entry.item;
        ensureEditorWorkshopSnapshot(ed, ctx.gs);
        const cp = applyWorkshopAction(ctx.gs, {
          type: 'copy', kind, item,
          context: { moduleId: entry.moduleId || '', themeId: entry.themeId || item.moduleId || '', dimensionId: entry.dimensionId || '', phase: entry.phase || item.phase || '' },
          existingIds: existingIdsForCopy(ctx, kind),
        });
        if (!cp.ok) { revertEditorWorkshopChanges(ed); toast(cp.message || '复制失败'); return; }
        ensureWeightsForAction({ type: 'copy', kind }, cp);
        beginEditorCommit(ed, () => {
          if (state.editor !== ed) return { ok: true, error: '' };
          invalidateLexiconCache();
          const created = cp.created || {};
          const newKey = editorKeyOf(kind, created);
          const freshCtx = resolveCtx();
          const fresh = buildEditorNav(freshCtx, { kind, item: { id: created.id || created.name, name: created.name } });
          const idx = fresh.nav.findIndex((e) => e.key === newKey);
          if (idx >= 0) {
            state.drawerNav = fresh.nav;
            activateEditorRequest(editorRequestFromEntry(fresh.nav[idx]), fresh.nav, idx);
          } else {
            state.editor = null;
            state.drawerNav = [];
            state.drawerIndex = -1;
          }
          rerender();
          toast(cp.message || '已复制到自建');
          return { ok: true, error: '' };
        });
        return;
      }
      case 'editor-delete-confirm': {
        if (!state.editor) return;
        state.editor.pendingDeleteConfirm = true;
        return handleClick('editor-delete', '', '', el);
      }
      case 'editor-delete-cancel': {
        if (state.editor) { state.editor.pendingDeleteConfirm = false; rerender(); }
        return;
      }
      case 'editor-delete': {
        const ed = state.editor;
        if (!ed || ed.saving) return;
        const entry = findEntry(ctx, editorKeyOf(ed.kind, ed.item));
        if (!entry) { toast('未找到该条目'); return; }
        if (!isCustom(entry.item) || entry.item._ghost) { toast('只能删除自建条目'); return; }
        if (!ed.pendingDeleteConfirm) { ed.pendingDeleteConfirm = true; rerender(); return; }
        const kind = ed.kind;
        const item = entry.item;
        ensureEditorWorkshopSnapshot(ed, ctx.gs);
        const wr = applyWorkshopAction(ctx.gs, { type: 'delete', kind, item });
        if (!wr.ok) { revertEditorWorkshopChanges(ed); toast(wr.message || '删除失败'); return; }
        ensureWeightsForAction({ type: 'delete', kind, item }, wr);
        beginEditorCommit(ed, () => {
          if (state.editor !== ed) return { ok: true, error: '' };
          invalidateLexiconCache();
          state.editor = null;
          state.drawerNav = [];
          state.drawerIndex = -1;
          state.pendingDelete = null;
          rerender();
          toast('已删除自建条目');
          return { ok: true, error: '' };
        });
        return;
      }
      case 'editor-cancel': case 'editor-close': requestEditorClose(); return;
      case 'editor-discard': {
        const ed = state.editor;
        const pni = ed?.pendingNavIndex;
        if (ed && Number.isInteger(pni) && pni >= 0 && pni < (state.drawerNav || []).length) {
          ed.pendingClose = false;
          ed.pendingNavIndex = null;
          openEditorAt(pni, { nav: state.drawerNav });
        } else {
          requestEditorClose(true);
        }
        return;
      }
      case 'editor-keep': if (state.editor) { state.editor.pendingClose = false; state.editor.pendingNavIndex = null; state.editor.afterClose = null; rerender(); } return;
      case 'trial-close': state.trial = null; rerender(); return;
      case 'foreshadow-mode': {
        const mode = normalizeForeshadowMode(fv);
        state.foreshadowMode = mode;
        if (state.trial && state.trial.open && state.trial.kind === 'foreshadowing' && state.trial.item) {
          await runTrial('foreshadowing', state.trial.item, { foreshadowMode: mode, themeId: state.trial.themeId, dimension: state.trial.dimension });
        } else {
          rerender();
        }
        return;
      }
      case 'trial-foreshadow': {
        const mode = normalizeForeshadowMode(fv);
        state.foreshadowMode = mode;
        const cur = state.trial;
        if (cur && cur.kind === 'foreshadowing' && cur.item) {
          await runTrial('foreshadowing', cur.item, { foreshadowMode: mode, themeId: cur.themeId, dimension: cur.dimension });
        } else {
          rerender();
        }
        return;
      }
      case 'trial-enable': { await enableForTrial(); return; }
      case 'trial-copy': {
        const prompt = state.trial?.prompt || state.trial?.payload?.prompt || '';
        if (!prompt) { toast('没有可复制的总令'); return; }
        const ok = await copyTextToClipboard(prompt);
        toast(ok ? '📋 已复制试演总令' : '复制失败，请手动选择文本复制');
        return;
      }
      case 'ai-generate': case 'ai-copy': case 'ai-reset': case 'import-check': case 'import-confirm': case 'import-clear':
      case 'pack-toggle': case 'pack-export': case 'pack-copy': case 'pack-uninstall': {
        await handlePackAction(act, fv);
        return;
      }
      case 'subtab': {
        if (['studio', 'cards', 'dice'].includes(fv) && typeof options.setSubTab === 'function') options.setSubTab(fv);
        return;
      }
      default:
        return;
    }
  }

  // ---------- 事件委托 ----------

  function onInput(e) {
    const target = e?.target || e?.srcElement || null;
    if (!target) return;
    // 中文 IME 组合态守卫：组合期间严禁同步状态、截断或重绘，彻底根治断字/吞字。
    if (e?.isComposing || safeTextGuard?.isEventComposing?.(e)) return;
    const ctx = resolveCtx();
    // 大类目录搜索：同样防抖刷新，避免在输入过程中重建大类列表打断中文 IME。
    const navSearchEl = target.getAttribute && target.getAttribute('data-fd-ws-navsearch') !== null ? target : null;
    if (navSearchEl) {
      state.navSearch = String(target.value ?? '');
      debouncedNavSearchRerender();
      return;
    }
    // 搜索框：防抖刷新，避免打字期全量重建 DOM 打断焦点与输入法。
    const searchEl = target.getAttribute && target.getAttribute('data-fd-ws-search') !== null ? target : null;
    if (searchEl) {
      state.search = String(target.value ?? '');
      debouncedSearchRerender();
      return;
    }
    // 词表详情内联输入框：只写状态、不重绘（保持焦点与光标）；保存/回车时再读 state。
    if (target.getAttribute && target.getAttribute('data-fd-ws-slot-word') !== null) {
      state.slotWordInput = String(target.value ?? '');
      return;
    }
    // 词库页批量录入：只写状态 + 就地更新计数，不重绘（保持焦点）。
    if (target.getAttribute && target.getAttribute('data-fd-ws-slot-batch') !== null) {
      state.slotBatchInput = String(target.value ?? '');
      const countEl = boundRoot && boundRoot.querySelector ? boundRoot.querySelector('[data-fd-ws-batch-count]') : null;
      if (countEl) countEl.textContent = `${parseBatchWords(state.slotBatchInput).length} 个有效词`;
      return;
    }
    // 扩展包粘贴框：只写状态，不重绘（避免输入时丢焦点/丢光标）；预检时读 state。
    if (target.getAttribute && target.getAttribute('data-fd-ws-import-raw') !== null) {
      state.pack.import.raw = String(target.value ?? '');
      state.pack.import.result = null;
      state.pack.import.error = '';
      return;
    }
    // AI 扩充主题方向：同样只写状态，生成时读取。
    if (target.getAttribute && target.getAttribute('data-fd-ws-ai-direction') !== null) {
      state.pack.ai.direction = String(target.value ?? '');
      return;
    }
    if (!state.editor) return;
    // 编辑器文本输入：实时刷新（防抖），不重建表单
    const act = getAttr(target, 'data-fd-ws-act');
    if (act && act.startsWith('ed:')) return; // select 的 change 会处理
    const f = getAttr(target, 'data-fd-f');
    if (!f) return;
    const res = applyEditorInput(state.editor, target, editorCtx(ctx));
    if (res?.handled) {
      state.editor.errors = [];
      handleEditorLive();
    }
  }

  function onChange(e) {
    const target = e?.target || e?.srcElement || null;
    if (!target) return;
    const ctx = resolveCtx();
    // 导入文件
    const isFile = target.getAttribute && target.getAttribute('data-fd-ws-import-file') !== null;
    if (isFile) {
      const file = target.files && target.files[0];
      if (!file) return;
      const fileName = file.name || 'pack.json';
      const applyText = (text) => {
        state.pack.import.raw = String(text || '');
        state.pack.import.fileName = fileName;
        state.pack.import.result = null;
        state.pack.import.error = '';
        rerender();
      };
      try {
        if (typeof file.text === 'function') { file.text().then(applyText).catch(() => { state.pack.import.error = '读取文件失败'; rerender(); }); return; }
        if (typeof FileReader !== 'undefined') {
          const fr = new FileReader();
          fr.onload = () => applyText(fr.result);
          fr.onerror = () => { state.pack.import.error = '读取文件失败'; rerender(); };
          fr.readAsText(file);
          return;
        }
      } catch { /* 忽略 */ }
      state.pack.import.error = '当前环境无法读取文件，请直接粘贴 JSON';
      rerender();
      return;
    }
    // AI 板块复选
    const aiSec = getAttr(target, 'data-fd-ws-ai-section');
    if (aiSec) {
      const checked = target.checked === true;
      const set = new Set(state.pack.ai.selections);
      if (checked) set.add(aiSec); else set.delete(aiSec);
      state.pack.ai.selections = AI_PROMPT_SECTIONS.map((s) => s.id).filter((id) => set.has(id));
      rerender();
      return;
    }
    if (!state.editor) return;
    const act = getAttr(target, 'data-fd-ws-act');
    if (act && act.startsWith('ed:')) {
      handleEditorAction(act.slice(3), getAttr(target, 'data-fd-ws-fv'), target, boundRoot);
      return;
    }
    const f = getAttr(target, 'data-fd-f');
    const multi = getAttr(target, 'data-fd-multi');
    const bool = getAttr(target, 'data-fd-bool');
    if (!f && !multi && !bool) return;
    const res = applyEditorInput(state.editor, target, editorCtx(ctx));
    if (res?.handled) {
      state.editor.errors = [];
      rerender();
    }
  }

  function onClick(e) {
    const root = boundRoot;
    if (!root) return;
    const target = e?.target || e?.srcElement || null;
    if (!target) return;
    const el = closestAttr(target, 'data-fd-ws-act', root);
    if (!el) return;
    const act = getAttr(el, 'data-fd-ws-act');
    if (!act) return;
    const fv = getAttr(el, 'data-fd-ws-fv');
    const arg = getAttr(el, 'data-fd-ws-arg');
    if (act.startsWith('ed:')) {
      handleEditorAction(act.slice(3), fv, el, root);
      return;
    }
    const p = handleClick(act, fv, arg, el, e);
    if (p && typeof p.catch === 'function') p.catch(() => { toast('操作失败，请重试'); });
  }

  function onKeydown(e) {
    const target = e?.target || null;
    const tag = String(target?.tagName || '').toUpperCase();
    const isInput = tag === 'INPUT' || tag === 'TEXTAREA';
    // IME 组合期间不拦截任何回车/快捷键，且输入框内阻止冒泡防酒馆快捷键抢键。
    if (e?.isComposing || safeTextGuard?.isEventComposing?.(e)) {
      if (isInput) e.stopPropagation?.();
      return;
    }
    if (state.editor?.open && e?.altKey && !e?.ctrlKey && !e?.metaKey && (e?.key === 'ArrowUp' || e?.key === 'ArrowDown')) {
      e.preventDefault?.();
      e.stopPropagation?.();
      const nav = state.drawerNav || [];
      const key = editorKeyOf(state.editor.kind, state.editor.item);
      let idx = Number.isInteger(state.drawerIndex) && state.drawerIndex >= 0 ? state.drawerIndex : nav.findIndex((x) => x.key === key);
      if (idx < 0) idx = -1;
      requestEditorNavigate(idx + (e.key === 'ArrowDown' ? 1 : -1));
      return;
    }
    if (isInput && e?.key !== 'Escape') {
      e.stopPropagation?.();
    }
    // Ctrl/Cmd+Enter：在任何编辑弹窗内直接保存。
    if (state.editor?.open && e?.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault?.();
      handleEditorSave();
      return;
    }
    if (e?.key === 'Enter' && target && target.getAttribute && target.getAttribute('data-fd-ws-slot-word') !== null) {
      e.preventDefault?.();
      handleClick('slot-word-save', '', '', target);
      return;
    }
    // 行级动作改用 div[role=button] 后，补上键盘激活（内嵌的真实按钮/输入框保持原生行为）。
    if ((e?.key === 'Enter' || e?.key === ' ') && target && target.getAttribute && target.getAttribute('data-fd-ws-act') !== null
      && !/^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(String(target.tagName || '').toUpperCase())) {
      e.preventDefault?.();
      handleClick(target.getAttribute('data-fd-ws-act'), target.getAttribute('data-fd-ws-fv') || '', target.getAttribute('data-fd-ws-arg') || '', target);
      return;
    }
    if (e?.key === 'Escape' && state.editor) {
      e.preventDefault?.();
      e.stopPropagation?.();
      closeTopWorkshopOverlay();
    }
  }

  /** workbench 每次重绘后调用；只对同一个 backdrop 绑定一次委托监听。 */
  function bind(root) {
    if (!root || typeof root.addEventListener !== 'function') return;
    if (boundRoot === root) return;
    safeTextGuard?.destroy?.();
    boundRoot = root;
    safeTextGuard = attachSafeTextDelegation(root, {
      allowEscape: true,
      onCompositionEnd: (ev) => {
        // 组合结束瞬间补派一次安全输入同步。
        onInput(ev);
      },
    });
    root.addEventListener('click', onClick);
    root.addEventListener('input', onInput);
    root.addEventListener('change', onChange);
    root.addEventListener('keydown', onKeydown);
  }

  // ---------- 渲染入口 ----------

  function render(gsArg, csArg, runtimeArg) {
    const ctx = resolveCtx(gsArg, csArg, runtimeArg);
    const track = TRACKS.find((t) => t.id === state.track) || TRACKS[0];
    const isPack = state.track === 'pack';
    const isDice = state.track === 'dice';
    if (!isPack && !isDice && !SECTIONS[state.track]?.some((s) => s.id === state.section)) {
      state.section = SECTIONS[state.track]?.[0]?.id || 'modules';
    }
    const packCtx = { ...ctx, renderLegacyPane: options.renderLegacyPane };
    const body = isDice
      ? `<div class="fd-ws-dice-wrap">${typeof options.renderDicePane === 'function' ? options.renderDicePane(ctx.gs, ctx.runtimeData) : '<div class="fd-ws-empty">命运刻度 DIY 面板暂不可用。</div>'}</div>`
      : isPack
        ? renderPackCenter(state, packCtx)
        : `<div class="fd-ws-studio">
        ${renderCapsules(state, ctx.data)}
        ${renderBoard(ctx, state)}
      </div>`;
    const editorOpen = Boolean(state.editor?.open);
    const overlay = editorOpen && drawerIsOverlay();
    const drawer = editorOpen
      ? renderWorkshopEditorDrawer(state.editor, editorCtx(ctx), editorDrawerMeta(ctx, overlay))
      : '';
    const content = editorOpen
      ? `<div class="fd-ws-editor-layout ${overlay ? 'is-overlay' : 'is-split'}">
          <div class="fw-ws-editor-main"${overlay ? ' inert aria-hidden="true"' : ''}>${body}</div>
          ${drawer}
        </div>`
      : body;
    const writeNotice = state.writeNotice
      ? `<div class="fd-ws-write-notice" role="alert"><span>⚠ 保存失败：${esc(state.writeNotice.error)}。${esc(state.writeNotice.text || '当前修改')}仅保留在当前会话，刷新或关闭后可能丢失。</span><button type="button" class="fd-btn fd-btn-primary fd-ws-write-retry" data-fd-ws-act="write-retry"${pendingWriteRetry ? '' : ' disabled'}>重试保存</button></div>`
      : '';
    const rendered = `<div class="fd-ws fd-ws-track-${esc(state.track)}${editorOpen ? ' fd-ws-editing' : ''}" id="fd_ws_root" data-fd-ws-track="${esc(state.track)}" data-fd-ws-section="${esc(state.section)}">
<div class="fd-ws-head">${renderTracks(state, ctx.data)}</div>
      ${writeNotice}
      ${content}
    </div>`;
    scheduleWorkshopOverlaySync();
    return rendered;
  }

  function editorDrawerMeta(ctx, overlay) {
    const nav = state.drawerNav || [];
    const index = Number.isInteger(state.drawerIndex) ? state.drawerIndex : -1;
    const ed = state.editor || {};
    const w = obj(ctx.gs?.workshop);
    const id = String(ed.item?.id || '');
    const overrides = [obj(obj(w.officialOverrides).daily), obj(obj(w.officialOverrides).storyArc)];
    const keys = id ? overrideKeyVariants(ed.kind, id) : [];
    return {
      overlay,
      total: nav.length,
      index,
      hasPrev: index > 0,
      hasNext: index >= 0 && index + 1 < nav.length,
      overridden: ed.source === 'official' && keys.some((k) => overrides.some((m) => Object.prototype.hasOwnProperty.call(m, k))),
      disabled: Boolean(ed.item?._disabled),
      canDelete: ed.mode === 'edit' && Boolean(ed.item) && ed.kind !== 'slotTable' && isCustom(ed.item),
    };
  }

  /** 供 workbench / 测试读取的只读快照。 */
  function getState() {
    return state;
  }

  function destroy() {
    debouncedSearchRerender.cancel();
    debouncedNavSearchRerender.cancel();
    syncWorkshopEscapeLayer(false);
    if (state.editor) revertEditorWorkshopChanges(state.editor);
    if (batchWorkshopSnapshot) {
      restoreWorkshopSnapshot(batchWorkshopSnapshot);
      batchWorkshopSnapshot = null;
    }
    pendingWriteRetry = null;
    batchRetryCommit = null;
    closeOverlayTrap();
    pendingFocusSelector = '';
    if (highlightTimer) {
      try { clearTimeout(highlightTimer); } catch { /* noop */ }
      highlightTimer = null;
    }
    if (liveTimer) {
      try { clearTimeout(liveTimer); } catch { /* noop */ }
      liveTimer = null;
    }
    safeTextGuard?.destroy?.();
    safeTextGuard = null;
    if (boundRoot && typeof boundRoot.removeEventListener === 'function') {
      boundRoot.removeEventListener('click', onClick);
      boundRoot.removeEventListener('input', onInput);
      boundRoot.removeEventListener('change', onChange);
      boundRoot.removeEventListener('keydown', onKeydown);
    }
    boundRoot = null;
  }

  return {
    render,
    bind,
    destroy,
    getState,
    runTrial,
    openEditor,
    closeEditor,
    requestEditorClose,
    isEditorDirty: () => editorDirty(state.editor),
    resetTrial: () => { state.trial = null; },
  };
}
