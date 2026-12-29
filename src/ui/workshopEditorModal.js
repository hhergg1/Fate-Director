/**
 * 创意工坊 v1.4.0 · 左写右看编辑器（纯渲染 + 纯逻辑，不直接绑定全局 DOM 事件）。
 *
 * 设计约定：
 * - 本模块只负责「草稿 → 表单 / 预览 / 体检 / 保存载荷」；DOM 事件由 workshopView 统一委托后调用
 *   applyEditorInput / applyEditorAction / syncEditorLive。
 * - 预览直接调用 promptComposer.composeDirectorPrompt（真实 [Fate & Weave 导演总令] 五段模板），
 *   不改引擎状态、不持久化。
 * - 所有动态文本一律经 escapeHtml。
 */
import { escapeHtml } from './dom.js';
import { lintCardDraft } from '../core/workshopValidator.js';
import { composeDirectorPrompt } from '../promptComposer.js';
import { getSoloSafeBankEntries } from '../constants.js';
import {
  insertSlotTokenAtCursor,
  rankSlotTables,
  validateTemplateSlots,
  formatSlotValidationMessage,
  foreshadowingBranchLabels,
} from '../core/workshopSlots.js';

// ---------- 公共常量 ----------

export const DOMAIN_OPTIONS = Object.freeze([
  { id: 'life', label: '🌿 日常与共处' },
  { id: 'romance', label: '💗 情感与亲密' },
  { id: 'social', label: '🎭 关系与博弈' },
  { id: 'world', label: '🧭 世界与危机' },
]);

export const PHASE_META = Object.freeze([
  { id: 'P1', short: '起势', share: '25%', usage: '起势埋钩带入主线' },
  { id: 'P2', short: '加压', share: '30%', usage: '加压拉扯放大张力' },
  { id: 'P3', short: '高潮', share: '25%', usage: '正面回收引爆拐点' },
  { id: 'P4', short: '余韵', share: '20%', usage: '收束余韵留白落定' },
]);

export const INTENSITY_OPTIONS = Object.freeze([
  { value: 'light', label: '轻日常（低刺激、空气感）' },
  { value: 'tension', label: '张力（摩擦与暗流）' },
  { value: 'intense', label: '强冲突（不可逆推进）' },
]);

export const LIFECYCLE_OPTIONS = Object.freeze([
  { value: 'mid_ambush', label: '中段伏击（单次翻牌）' },
  { value: 'two_stage', label: '双阶段埋线（先埋后翻）' },
  { value: 'finale_encore', label: '终章返场（尾声再响）' },
]);

export const ONION_OPTIONS = Object.freeze([
  { value: 'full', label: '全锁（信息完全隐藏，只埋不揭）' },
  { value: 'half', label: '半解（放出半截线索，留一半悬念）' },
  { value: 'off', label: '解锁（本拍正面揭晓或回收）' },
]);

export const LEVEL_OPTIONS = Object.freeze([
  { value: 'L1', label: 'L1 · 轻量日常' },
  { value: 'L2', label: 'L2 · 明确摩擦' },
  { value: 'L3', label: 'L3 · 强事件' },
]);

// v7.1 日常词库：极性（正/负/通用）与人数门控（独处/双人/多人）。
export const POLARITY_OPTIONS = Object.freeze([
  { value: 'positive', label: '☀️ 正面' },
  { value: 'negative', label: '⚡ 负面' },
]);

export const POLARITY_ANY_OPTIONS = Object.freeze([
  { value: 'positive', label: '☀️ 正面' },
  { value: 'negative', label: '⚡ 负面' },
  { value: '*', label: '✦ 正负通用' },
]);

export const AUDIENCE_OPTIONS = Object.freeze([
  { value: 'solo_ok', label: '🕊 独处可用' },
  { value: 'need_duo', label: '👥 需双人' },
  { value: 'need_group', label: '👨‍👩‍👧 需多人' },
]);

const POLARITY_VALUES = ['positive', 'negative', '*'];
const AUDIENCE_VALUES = ['solo_ok', 'need_duo', 'need_group'];

function draftPolarity(value, fallback = '*') {
  return POLARITY_VALUES.includes(value) ? value : fallback;
}

function draftAudience(value, fallback = 'need_duo') {
  return AUDIENCE_VALUES.includes(value) ? value : fallback;
}

/** 日常卡的极性/人数门控默认跟随所属大类（取不到时回退 positive / need_duo）。 */
function moduleDefaultsOf(ctx, moduleId) {
  const mod = allModulesOf(ctx).find((m) => m.id === moduleId);
  return {
    polarity: draftPolarity(mod?.polarity, 'positive'),
    audience: draftAudience(mod?.audience, 'need_duo'),
  };
}

export const EDITOR_KIND_LABELS = Object.freeze({
  dailyModule: '日常大类',
  dailyCard: '日常卡',
  slot: '槽位模板',
  slotTable: '隔离词表',
  furnace: '灵感熔炉',
  contrast: '错频对撞',
  foreshadowing: '分支伏笔',
  negative: '导演减法',
  dailyVector: '日常叙事镜头',
  storyTheme: '故事链题材',
  storyThemeCard: '题材卡',
  storyDimension: '故事链镜头维度',
  storyVector: '镜头词条',
  skeleton: '结构骨架',
  blueprint: '一键蓝图',
  twist: '分阶段暗牌',
  endingTone: '尾声风味',
  gravityRef: '主轴参考',
});

const LINT_KIND_MAP = Object.freeze({
  dailyCard: 'dailyCard',
  slot: 'slot',
  slotTable: 'slotTable',
  furnace: 'furnace',
  contrast: 'contrast',
  foreshadowing: 'foreshadowing',
  negative: 'negative',
  dailyVector: 'dailyVector',
  storyTheme: 'storyTheme',
  storyThemeCard: 'storyCard',
  storyVector: 'storyVector',
  skeleton: 'skeleton',
  blueprint: 'blueprint',
  twist: 'twist',
  endingTone: 'endingTone',
  gravityRef: 'gravityRef',
});

const EVENT_TIERS = Object.freeze([
  { min: 81, label: '顺风', cue: '事件整体偏向顺利，角色可以顺着自己的意愿把事情往前推。' },
  { min: 51, label: '平潮', cue: '事件波澜不惊，给角色留出喘息、观察与铺垫的空间。' },
  { min: 21, label: '逆风', cue: '事件出现小幅阻挠、误会或意外，需要角色临场接住。' },
  { min: 0, label: '惊变', cue: '事件突然偏离预期，带来一次需要立刻应对的变化。' },
]);

const P1_P4 = ['P1', 'P2', 'P3', 'P4'];

// ---------- 基础工具 ----------

export function domainLabel(id) {
  if (id === '*' || id === 'all') return '全域';
  const hit = DOMAIN_OPTIONS.find((d) => d.id === id);
  return hit ? hit.label : String(id || '未分域');
}

export function normalizeLexCtx(lex) {
  const daily = lex?.daily || lex?.dailyLexicon || {};
  const story = lex?.story || lex?.storyArc || lex?.storyLexicon || {};
  return { daily, story };
}

export function splitWords(text) {
  return String(text ?? '')
    .split(/[\n\r]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 多行批量词：逐行 trim、去空行、去重（保留首次出现顺序与末尾换行）。 */
export function normalizeBatchText(text) {
  const raw = String(text ?? '');
  const seen = new Set();
  const kept = [];
  for (const line of raw.split(/[\r\n]+/)) {
    const w = line.trim();
    if (!w || seen.has(w)) continue;
    seen.add(w);
    kept.push(w);
  }
  return kept.join('\n') + (kept.length && /[\r\n]\s*$/.test(raw) ? '\n' : '');
}

function splitInlineWords(text) {
  return String(text ?? '')
    .split(/[\n\r、,，;；]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function str(v, max = 400) {
  return String(v ?? '').trim().slice(0, max);
}

function slugify(name, fallback = 'custom') {
  const s = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24);
  return s || fallback;
}

function uniqueId(base, existing) {
  if (!existing || !existing.has(base)) return base;
  for (let n = 2; n < 999; n += 1) {
    const cand = `${base}_${n}`;
    if (!existing.has(cand)) return cand;
  }
  return `${base}_${Date.now().toString(36)}`;
}

function nextNumericId(prefix, start, existing, width = 2) {
  for (let n = start; n < 999; n += 1) {
    const cand = `${prefix}${String(n).padStart(width, '0')}`;
    if (!existing.has(cand)) return cand;
  }
  return `${prefix}${String(start).padStart(width, '0')}`;
}

function groupIds(ids) {
  return ids.map((id) => `G${id}`);
}

/** 收集全部可用槽位表：官方 20 表 + 本地包 + 各扩展包（含已屏蔽/幽灵）。 */
export function collectAllSlotTables(lex, gs) {
  const { daily } = normalizeLexCtx(lex);
  const out = [];
  const seen = new Set();
  const disabled = new Set(Array.isArray(gs?.workshop?.disabledIds?.daily) ? gs.workshop.disabledIds.daily : []);
  const banks = daily?.slotBanks || daily?.furnaceAndSlots?.slotBanks || {};
  const packsRaw = gs?.workshop?.packs;
  const packList = Array.isArray(packsRaw) ? packsRaw : (packsRaw && typeof packsRaw === 'object' ? Object.values(packsRaw) : []);
  const packMap = new Map();
  for (const p of packList) if (p && typeof p === 'object' && p.packId) packMap.set(p.packId, p);
  const ordered = [];
  if (packMap.has('local_user_pack')) ordered.push(['local_user_pack', packMap.get('local_user_pack')]);
  for (const [id, pack] of packMap) if (id !== 'local_user_pack') ordered.push([id, pack]);
  // 先收集自建/扩展包词表（同名时以包内为准；与合并库 slotBanks 对照后标出真实来源）
  const customMap = new Map();
  for (const [packId, pack] of ordered) {
    const tables = pack?.daily?.slotTables && typeof pack.daily.slotTables === 'object' ? pack.daily.slotTables : {};
    for (const [name, words] of Object.entries(tables)) {
      const list = Array.isArray(words) ? words.filter(Boolean) : [];
      if (!list.length || customMap.has(name)) continue;
      const off = disabled.has(`slotTable:${name}`) || disabled.has(name) || pack.enabled === false;
      customMap.set(name, {
        name,
        words: list,
        source: packId === 'local_user_pack' ? 'custom' : packId,
        packId,
        _disabled: off,
        _ghost: false,
        soloSafe: getSoloSafeBankEntries(list).length > 0,
      });
    }
  }
  for (const [name, words] of Object.entries(banks)) {
    const list = Array.isArray(words) ? words.filter(Boolean) : [];
    if (!list.length) continue;
    const custom = customMap.get(name);
    if (custom) {
      const words = custom.words.length ? custom.words : list;
      out.push({ ...custom, words, soloSafe: getSoloSafeBankEntries(words).length > 0 });
      customMap.delete(name);
    } else {
      const off = disabled.has(`slotTable:${name}`) || disabled.has(name);
      out.push({ name, words: list, source: 'official', packId: '', _disabled: off, _ghost: false, soloSafe: getSoloSafeBankEntries(list).length > 0 });
    }
    seen.add(name);
  }
  for (const [name, custom] of customMap) {
    if (seen.has(name)) continue;
    out.push(custom);
    seen.add(name);
  }
  // 幽灵表：disabledIds 里有 slotTable:<名> 但合并库里没有任何词条（例如 activeOnly 视图 / 仅剩屏蔽记录）。
  for (const key of disabled) {
    const m = /^slotTable:(.+)$/.exec(String(key));
    if (!m) continue;
    const name = m[1].trim();
    if (!name || seen.has(name)) continue;
    out.push({ name, words: [], source: 'official', packId: '', _disabled: true, _ghost: true, soloSafe: false });
    seen.add(name);
  }
  return out;
}

/** 渲染槽位模板：把 {{slot:表名}} 替换为随机（或指定）词条，缺失表保持原样。 */
export function renderSlotTemplate(template, tableMap, opts = {}) {
  const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;
  const picks = opts.picks && typeof opts.picks === 'object' ? opts.picks : {};
  const used = {};
  return String(template ?? '').replace(/\{\{\s*slot:([^{}]*?)\s*\}\}/g, (m, raw) => {
    const name = raw.trim();
    const listRaw = tableMap instanceof Map ? tableMap.get(name) : tableMap?.[name];
    const list = Array.isArray(listRaw) ? listRaw.filter(Boolean) : [];
    if (!name || !list.length) return `{{slot:${name}}}`;
    if (Object.prototype.hasOwnProperty.call(picks, name)) return String(picks[name]);
    const idx = used[name] || 0;
    used[name] = idx + 1;
    const pick = list[Math.min(list.length - 1, Math.floor(rng() * list.length))];
    return String(pick);
  });
}

/** 卡片展示用：高亮 {{slot:表名}} 占位符（先转义再包 span，安全）。 */
export function highlightSlotTokens(text) {
  const safe = escapeHtml(String(text ?? ''));
  return safe.replace(/\{\{slot:([^{}]+)\}\}/g, (m, name) => `<span class="fd-ws-slot-token">{{slot:${name}}}</span>`);
}

export function parseGroupsToText(list, groups, fallbackPer = 4) {
  const arr = Array.isArray(list) ? list : [];
  const gs = Array.isArray(groups) ? groups : [];
  const out = ['', '', '', ''];
  if (gs.length === arr.length && gs.some(Boolean)) {
    arr.forEach((w, i) => {
      const gi = Math.max(0, Math.min(3, Number(String(gs[i] || 'G1').replace(/[^0-9]/g, '')) - 1 || 0));
      out[gi] = out[gi] ? `${out[gi]}\n${w}` : String(w);
    });
    return out;
  }
  const size = Math.max(1, Math.ceil(arr.length / fallbackPer) || 1);
  for (let g = 0; g < fallbackPer; g += 1) {
    out[g] = arr.slice(g * size, (g + 1) * size).join('\n');
  }
  return out;
}

export function furnaceWords(draft) {
  const groups = Array.isArray(draft?.groups) ? draft.groups : [];
  const action = [];
  const image = [];
  const actionGroups = [];
  const imageGroups = [];
  groups.slice(0, 4).forEach((g, gi) => {
    const label = `G${gi + 1}`;
    splitInlineWords(g?.action).forEach((w) => { action.push(w); actionGroups.push(label); });
    splitInlineWords(g?.image).forEach((w) => { image.push(w); imageGroups.push(label); });
  });
  return { action, image, actionGroups, imageGroups };
}

/** 熔炉撞词检测：左右两栏 + 同栏重复都算；返回 Map<词, 次数> 与重复词数组。 */
export function furnaceDuplicateInfo(draft) {
  const { action, image } = furnaceWords(draft);
  const counts = new Map();
  [...action, ...image].forEach((w) => counts.set(w, (counts.get(w) || 0) + 1));
  const dups = [];
  for (const [w, c] of counts) if (c > 1) dups.push(w);
  return { counts, dups };
}

// ---------- 合并库读取助手 ----------

function lexThemes(story) {
  const list = story?.modules || story?.themes || [];
  return Array.isArray(list) ? list : [];
}

function lexDimensions(story) {
  const list = story?.dimensions || [];
  return Array.isArray(list) ? list : [];
}

function lexList(story, key) {
  const list = story?.[key];
  return Array.isArray(list) ? list : [];
}

function allThemesOf(ctx) {
  const { story } = normalizeLexCtx(ctx?.lex);
  return lexThemes(story);
}

function allModulesOf(ctx) {
  const { daily } = normalizeLexCtx(ctx?.lex);
  return Array.isArray(daily?.modules) ? daily.modules : [];
}

function packList(gs, pick) {
  const packs = gs?.workshop?.packs && typeof gs.workshop.packs === 'object' ? gs.workshop.packs : {};
  const out = [];
  for (const [id, pack] of Object.entries(packs)) {
    if (!pack || typeof pack !== 'object') continue;
    const list = pick(pack, id);
    if (Array.isArray(list)) for (const x of list) if (x && x.id) out.push({ ...x, _packId: id });
  }
  return out;
}

function existingIdSet(kind, ctx) {
  const { daily, story } = normalizeLexCtx(ctx?.lex);
  const gs = ctx?.gs || {};
  const set = new Set();
  const add = (list, key = 'id') => { for (const x of list || []) if (x && x[key]) set.add(x[key]); };
  switch (kind) {
    case 'dailyModule':
      add(allModulesOf(ctx)); add(packList(gs, (p) => p.daily?.customModules)); break;
    case 'dailyCard':
      for (const m of allModulesOf(ctx)) add(m.cards || []);
      add(packList(gs, (p) => p.daily?.cards)); break;
    case 'slot':
      add(daily?.slotTemplates || daily?.slots || []); add(packList(gs, (p) => p.daily?.slots)); break;
    case 'furnace':
      for (const k of Object.keys(daily?.furnace || daily?.furnaceAndSlots?.furnace || {})) set.add(k);
      add(packList(gs, (p) => p.daily?.furnaces)); break;
    case 'contrast':
      add(daily?.contrastFormulas || []); add(packList(gs, (p) => p.daily?.contrasts)); break;
    case 'foreshadowing':
      add(daily?.foreshadowings || []); add(packList(gs, (p) => p.daily?.foreshadowings)); break;
    case 'negative':
      add(daily?.negativeConstraints || []); add(packList(gs, (p) => p.daily?.negatives)); break;
    case 'dailyVector':
      add(daily?.dailyVectors || []);
      add(daily?.gravityDimensions || []);
      add(daily?.vectors || []);
      add(packList(gs, (p) => p.daily?.vectors)); break;
    case 'storyTheme':
      add(lexThemes(story)); add(packList(gs, (p) => p.storyArc?.customThemes)); break;
    case 'storyThemeCard':
      for (const t of lexThemes(story)) for (const p of P1_P4) add(t.phases?.[p] || []);
      add(packList(gs, (p) => p.storyArc?.themeCards)); break;
    case 'storyVector':
      for (const d of lexDimensions(story)) add(d.vectors || []);
      add(packList(gs, (p) => p.storyArc?.vectors)); break;
    case 'storyDimension':
      add(lexDimensions(story));
      add(packList(gs, (p) => p.storyArc?.vectors).filter((x) => x && !x.dimensionId && !x.dimId)); break;
    case 'skeleton':
      add(lexList(story, 'skeletons')); add(packList(gs, (p) => p.storyArc?.skeletons)); break;
    case 'blueprint':
      add(lexList(story, 'blueprints')); add(packList(gs, (p) => p.storyArc?.blueprints)); break;
    case 'twist':
      add(lexList(story, 'twists')); add(packList(gs, (p) => p.storyArc?.twists)); break;
    case 'endingTone':
      add(lexList(story, 'endingTones')); add(packList(gs, (p) => p.storyArc?.endingTones)); break;
    case 'gravityRef':
      add(lexList(story, 'gravityReferences')); add(packList(gs, (p) => p.storyArc?.gravityRefs)); break;
    default: break;
  }
  return set;
}

// ---------- 草稿构建 ----------

function freshDraft(kind) {
  switch (kind) {
    case 'dailyModule':
      return { name: '', icon: '🧰', domains: ['life'], description: '', safeRandom: true, allowSolo: false, polarity: 'positive', audience: 'need_duo' };
    case 'dailyCard':
      return { moduleId: '', title: '', text: '', level: 'L1', intensity: 1, mood: '', subtags: '', motifs: '', polarity: 'positive', audience: 'need_duo' };
    case 'slot':
      return { name: '', template: '', domains: ['life'], allowSolo: false, sentence: '', tableName: '', tableWords: '', tableSource: 'new', polarity: '*', audience: 'need_duo' };
    case 'slotTable':
      return { tableName: '', tableWords: '', tableSource: 'new' };
    case 'furnace':
      return { name: '', domains: ['life'], groups: [0, 1, 2, 3].map(() => ({ action: '', image: '' })), polarity: '*', audience: 'need_duo' };
    case 'contrast':
      return { title: '', container: '', payload: '', cue: '', tags: [], domains: ['life'], polarity: '*', audience: 'need_duo' };
    case 'foreshadowing':
      return { name: '', stage1: '', stage2: '', warm: '', comedic: '', suspense: '', ferment: '', stalemate: '', erupt: '', minDelay: 2, maxDelay: 6, domains: ['life'], polarity: '*', audience: 'need_duo' };
    case 'negative':
      return { label: '', symptomPrompt: '', constraintText: '', excludeModules: [], domains: ['life'], polarity: '*', audience: 'need_duo' };
    case 'dailyVector':
      return { id: '', name: '', weight: 1, guide: '', polarity: '*', audience: 'need_duo' };
    case 'storyTheme':
      return { name: '', icon: '📖', domains: ['life'], intensity: 'light', allowSolo: false, description: '', phases: { P1: '', P2: '', P3: '', P4: '' } };
    case 'storyThemeCard':
      return { themeId: '', phase: 'P1', text: '', inlineLocation: '' };
    case 'storyDimension':
      return { id: '', name: '', phaseAffinity: ['P1', 'P2'], conflictTags: '' };
    case 'storyVector':
      return { dimensionId: '', index: '', text: '' };
    case 'skeleton':
      return { name: '', title: '', rhythm: '', defaultEndingTone: 'return_normal', beats: [] };
    case 'blueprint':
      return { name: '', skeletonId: '', primaryThemeId: '', extraThemeIds: [], recommendedTwistLifecycle: 'mid_ambush', defaultEndingTone: 'return_normal' };
    case 'twist':
      return { name: '', lifecycle: 'mid_ambush', intensity: 'tension', allowSolo: false, seedCue: '', revealCue: '' };
    case 'endingTone':
      return { name: '', icon: '🌿', cue: '' };
    case 'gravityRef':
      return { group: 'custom', groupName: '自定义', text: '' };
    default:
      return {};
  }
}

function beatToDraft(b) {
  return {
    title: str(b?.title, 40),
    phase: P1_P4.includes(b?.phase) ? b.phase : 'P1',
    structuralTask: str(b?.structuralTask, 160),
    onionLockMode: ['full', 'half', 'off'].includes(b?.onionLockMode) ? b.onionLockMode : 'full',
    isTwistAnchor: b?.isTwistAnchor === true,
    vectorAffinity: Array.isArray(b?.vectorAffinity) ? b.vectorAffinity.filter(Boolean) : [],
  };
}

export function createEditorState(request, ctx) {
  const kind = String(request?.kind || 'dailyCard');
  const item = request?.item && typeof request.item === 'object' ? request.item : null;
  const mode = request?.mode === 'edit' && item ? 'edit' : 'create';
  const base = freshDraft(kind);
  let draft = base;
  let source = 'custom';
  let packId = 'local_user_pack';
  let context = request?.context && typeof request.context === 'object' ? { ...request.context } : {};

  if (mode === 'create') {
    draft = { ...base, ...(request?.draft && typeof request.draft === 'object' ? request.draft : {}) };
    if (kind === 'dailyCard' && !draft.moduleId) {
      const mods = allModulesOf(ctx);
      draft.moduleId = context.moduleId || mods[0]?.id || '';
    }
    if (kind === 'dailyCard') {
      // 新建日常卡：极性/人数门控默认跟随所属大类（显式传入的 draft 值优先）。
      const passed = request?.draft && typeof request.draft === 'object' ? request.draft : {};
      const defaults = moduleDefaultsOf(ctx, draft.moduleId);
      if (passed.polarity === undefined) draft.polarity = defaults.polarity;
      if (passed.audience === undefined) draft.audience = defaults.audience;
    }
    if (kind === 'storyThemeCard' && !draft.themeId) {
      const themes = allThemesOf(ctx);
      draft.themeId = context.themeId || themes[0]?.id || '';
      draft.phase = P1_P4.includes(context.phase) ? context.phase : 'P1';
    }
    if (kind === 'storyVector' && !draft.dimensionId) {
      const dims = lexDimensions(normalizeLexCtx(ctx?.lex).story);
      draft.dimensionId = context.dimensionId || dims[0]?.id || '';
    }
    if (kind === 'skeleton') {
      draft.beats = [{ title: '起势入局', phase: 'P1', structuralTask: '', onionLockMode: 'full', isTwistAnchor: false, vectorAffinity: [] }];
    }
    if (kind === 'slot') {
      draft.tableSource = 'new';
      draft.tableName = '';
      draft.tableWords = '';
    }
    if (kind === 'storyThemeCard') {
      const theme = allThemesOf(ctx).find((t) => t.id === draft.themeId);
      const card = theme?.phases?.[draft.phase]?.find((c) => c.id === context.cardId);
      draft.inlineLocation = card ? 'inline' : '';
    }
    return { kind, mode, item: null, source, packId, context, draft, errors: [], notice: '', random: null, pendingFocus: null };
  }

  // ---- 编辑：按条目来源决定草稿与写回通道 ----
  const itemSource = item._source === 'custom' ? 'custom' : 'official';
  source = itemSource;
  packId = item._packId || (itemSource === 'custom' ? 'local_user_pack' : '');
  switch (kind) {
    case 'dailyModule':
      draft = { name: str(item.name, 40), icon: str(item.icon, 8) || '🧰', domains: Array.isArray(item.domains) ? item.domains.slice() : ['life'], description: str(item.description, 200), safeRandom: item.safeRandom !== false, allowSolo: item.allowSolo === true, polarity: draftPolarity(item.polarity, 'positive'), audience: draftAudience(item.audience, 'need_duo') };
      break;
    case 'dailyCard': {
      const modDefaults = moduleDefaultsOf(ctx, item.moduleId || '');
      draft = { moduleId: item.moduleId || '', title: str(item.title, 80), text: str(item.text || item.cue, 400), level: item.level || 'L1', intensity: Number.isFinite(Number(item.intensity)) ? Number(item.intensity) : 1, mood: str(item.mood, 40), subtags: (item.subtags || []).join('、'), motifs: (item.motifs || []).join('、'), polarity: draftPolarity(item.polarity, modDefaults.polarity), audience: draftAudience(item.audience, modDefaults.audience) };
      break;
    }
    case 'slot':
      draft = { name: str(item.name, 60), template: str(item.template || item.text, 500), domains: Array.isArray(item.domains) ? item.domains.slice() : ['life'], allowSolo: item.allowSolo === true, sentence: str(item.sentence, 40), tableName: '', tableWords: '', tableSource: 'new', polarity: draftPolarity(item.polarity, '*'), audience: draftAudience(item.audience, 'need_duo') };
      break;
    case 'slotTable':
      draft = { tableName: str(context.tableName || item.name, 40), tableWords: splitWords(item.words || []).join('\n'), tableSource: 'official' };
      break;
    case 'furnace': {
      const aTexts = parseGroupsToText(item.action || [], item.actionGroups);
      const iTexts = parseGroupsToText(item.image || [], item.imageGroups);
      draft = { name: str(item.name || item.label, 60), domains: Array.isArray(item.domains) ? item.domains.slice() : ['life'], groups: [0, 1, 2, 3].map((i) => ({ action: aTexts[i], image: iTexts[i] })), polarity: draftPolarity(item.polarity, '*'), audience: draftAudience(item.audience, 'need_duo') };
      break;
    }
    case 'contrast':
      draft = { title: str(item.title, 60), container: str(item.container, 80), payload: str(item.payload, 160), cue: str(item.cue, 220), tags: Array.isArray(item.tags) ? item.tags.slice() : [], domains: Array.isArray(item.domains) ? item.domains.slice() : ['life'], polarity: draftPolarity(item.polarity, '*'), audience: draftAudience(item.audience, 'need_duo') };
      break;
    case 'foreshadowing':
      draft = { name: str(item.name, 60), stage1: str(item.stage1, 180), stage2: str(item.stage2, 180), warm: str(item.branches?.warm, 160), comedic: str(item.branches?.comedic, 160), suspense: str(item.branches?.suspense, 160), ferment: str(item.branches?.ferment, 160), stalemate: str(item.branches?.stalemate, 160), erupt: str(item.branches?.erupt, 160), minDelay: Number.isFinite(Number(item.minDelay)) ? Number(item.minDelay) : 2, maxDelay: Number.isFinite(Number(item.maxDelay)) ? Number(item.maxDelay) : 6, domains: Array.isArray(item.domains) ? item.domains.slice() : ['life'], polarity: draftPolarity(item.polarity, '*'), audience: draftAudience(item.audience, 'need_duo') };
      break;
    case 'negative':
      draft = { label: str(item.label, 60), symptomPrompt: str(item.symptomPrompt, 200), constraintText: str(item.constraintText, 220), excludeModules: Array.isArray(item.excludeModules) ? item.excludeModules.slice() : [], domains: Array.isArray(item.domains) ? item.domains.slice() : ['life'], polarity: draftPolarity(item.polarity, '*'), audience: draftAudience(item.audience, 'need_duo') };
      break;
    case 'dailyVector':
      draft = { id: item.id || '', name: str(item.name, 60), weight: Number.isFinite(Number(item.weight)) ? Number(item.weight) : 1, guide: str(item.guide, 200), polarity: draftPolarity(item.polarity, '*'), audience: draftAudience(item.audience, 'need_duo') };
      break;
    case 'storyTheme': {
      const isCustom = itemSource === 'custom';
      const phases = { P1: '', P2: '', P3: '', P4: '' };
      // 官方与自建题材都载入现有 P1–P4 卡正文（每行一张卡），便于左写右看与官方覆盖。
      for (const p of P1_P4) phases[p] = (item.phases?.[p] || []).map((c) => c.text || '').filter(Boolean).join('\n');
      draft = { name: str(item.name, 40), icon: str(item.icon, 8) || '📖', domains: Array.isArray(item.domains) ? item.domains.slice() : ['life'], intensity: item.intensity || 'light', allowSolo: item.allowSolo === true, description: str(item.description, 160), phases, isCustom, originalPhases: isCustom ? { ...phases } : null };
      break;
    }
    case 'storyThemeCard':
      draft = { themeId: item.moduleId || item.themeId || context.themeId || '', phase: P1_P4.includes(item.phase) ? item.phase : (P1_P4.includes(context.phase) ? context.phase : 'P1'), text: str(item.text, 260), inlineLocation: context.inlineLocation || '' };
      break;
    case 'storyDimension':
      draft = { id: item.id || '', name: str(item.name, 60), phaseAffinity: Array.isArray(item.phaseAffinity) ? item.phaseAffinity.slice() : ['P1', 'P2'], conflictTags: (item.conflictTags || []).join('、') };
      break;
    case 'storyVector': {
      const dimId = item.dimensionId || context.dimensionId || '';
      const dim = lexDimensions(normalizeLexCtx(ctx?.lex).story).find((d) => d.id === dimId);
      const vec = dim?.vectors?.find((v) => v.id === item.id);
      draft = { dimensionId: dimId, index: String(vec?.id || item.id || '').split('_').pop() || '', text: str(item.text, 220), vectorId: item.id || '', inline: false };
      break;
    }
    case 'skeleton':
      draft = { name: str(item.name, 60), title: str(item.title, 60), rhythm: str(item.rhythm, 160), defaultEndingTone: item.defaultEndingTone || 'return_normal', beats: (item.beats || []).map(beatToDraft) };
      break;
    case 'blueprint': {
      const themes = Array.isArray(item.themes) ? item.themes : [];
      const primary = themes.find((t) => t.primary) || themes[0];
      draft = { name: str(item.name, 60), skeletonId: item.skeletonId || '', primaryThemeId: primary?.id || '', extraThemeIds: themes.filter((t) => t.id !== primary?.id).map((t) => t.id), recommendedTwistLifecycle: item.recommendedTwistLifecycle || 'mid_ambush', defaultEndingTone: item.defaultEndingTone || 'return_normal' };
      break;
    }
    case 'twist':
      draft = { name: str(item.name, 60), lifecycle: item.lifecycle || 'mid_ambush', intensity: item.intensity || 'tension', allowSolo: item.allowSolo === true, seedCue: str(item.seedCue, 220), revealCue: str(item.revealCue, 220) };
      break;
    case 'endingTone':
      draft = { name: str(item.name, 40), icon: str(item.icon, 8) || '🌿', cue: str(item.cue, 240) };
      break;
    case 'gravityRef':
      draft = { group: str(item.group, 30) || 'custom', groupName: str(item.groupName, 40) || '自定义', text: str(item.text, 200) };
      break;
    default:
      draft = { ...base };
  }
  return { kind, mode, item, source, packId, context, draft, errors: [], notice: '', random: null, pendingFocus: null, slotSeed: Math.floor(Math.random() * 0x7fffffff) };
}

// ---------- 草稿读取 / 写入（路径） ----------

function getPath(obj, path) {
  const segs = String(path).split('.');
  let cur = obj;
  for (const s of segs) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[s];
  }
  return cur;
}

function setPath(obj, path, value) {
  const segs = String(path).split('.');
  let cur = obj;
  for (let i = 0; i < segs.length - 1; i += 1) {
    const s = segs[i];
    if (cur[s] === null || typeof cur[s] !== 'object') cur[s] = /^\d+$/.test(segs[i + 1]) ? [] : {};
    cur = cur[s];
  }
  cur[segs[segs.length - 1]] = value;
}

function toggleArrayPath(obj, path, value, on) {
  const cur = getPath(obj, path);
  const arr = Array.isArray(cur) ? cur.slice() : [];
  const idx = arr.indexOf(value);
  if (on && idx < 0) arr.push(value);
  if (!on && idx >= 0) arr.splice(idx, 1);
  setPath(obj, path, arr);
}

function readData(el, key) {
  const camel = String(key).replace(/-([a-z])/g, (m, c) => c.toUpperCase());
  const fromDs = el?.dataset?.[`fd${camel[0].toUpperCase()}${camel.slice(1)}`] ?? el?.dataset?.[camel];
  if (fromDs !== undefined && fromDs !== null) return fromDs;
  // 真实 DOM 的 dataset 与属性名（kebab-case）并不总是同步；最小假 DOM 甚至只实现 getAttribute。
  const kebab = String(key).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
  const get = (name) => (typeof el?.getAttribute === 'function' ? el.getAttribute(name) : null);
  const direct = get(`data-fd-${kebab}`) ?? get(`data-fd-${key}`) ?? get(`data-fd-${camel}`);
  if (direct !== null && direct !== undefined) return direct;
  try {
    for (const a of Array.from(el?.attributes || [])) {
      const n = a && typeof a === 'object' ? a.name : a;
      if (typeof n !== 'string' || !n.startsWith('data-fd-')) continue;
      const k = n.slice('data-fd-'.length);
      if (k === key || k.replace(/-([a-z])/g, (m, c) => c.toUpperCase()) === camel) return get(n);
    }
  } catch { /* 忽略：无属性列表的宿主 */ }
  return undefined;
}

/** 读取编辑器控件值：文本 / 数字 / 下拉。 */
export function applyEditorInput(editor, el, ctx) {
  if (!editor || !el) return { handled: false, changed: false };
  const f = readData(el, 'f');
  const multi = readData(el, 'multi');
  const bool = readData(el, 'bool');
  if (multi) {
    const value = String(el.value ?? el.getAttribute?.('value') ?? '');
    if (!value) return { handled: false, changed: false };
    const on = el.checked === true || el.checked === 'true';
    toggleArrayPath(editor.draft, multi, value, on);
    return { handled: true, changed: true };
  }
  if (bool) {
    const on = el.checked === true || el.checked === 'true';
    setPath(editor.draft, bool, on);
    return { handled: true, changed: true };
  }
  if (!f) return { handled: false, changed: false };
  const isNum = el.type === 'number' || readData(el, 'num') === '1' || readData(el, 'num') === 'true';
  let value;
  if (isNum) {
    const n = Number(el.value);
    value = Number.isFinite(n) ? n : 0;
  } else {
    value = String(el.value ?? '');
  }
  if (/^groups\.\d+\.(action|image)$/.test(f)) value = normalizeBatchText(value);
  setPath(editor.draft, f, value);
  return { handled: true, changed: true, field: f, rerenderForm: editor.kind === 'foreshadowing' && f === 'polarity' };
}

function insertSlotToken(editor, name, root) {
  const ta = root?.querySelector?.('#fd_ws_f_template') || null;
  const start = typeof ta?.selectionStart === 'number' ? ta.selectionStart : null;
  const end = typeof ta?.selectionEnd === 'number' ? ta.selectionEnd : start;
  const cur = String(editor.draft.template ?? '');
  const inserted = insertSlotTokenAtCursor(cur, start, end, name);
  const next = inserted.text;
  const caret = inserted.caret;
  editor.draft.template = next;
  if (ta) {
    ta.value = next;
    try { ta.focus?.(); ta.setSelectionRange?.(caret, caret); } catch { /* 假 DOM / 不支持选区时忽略 */ }
  }
  return { changed: true, caret };
}

/**
 * 编辑器按钮 / 下拉动作。action 为去掉 `ed:` 前缀后的名字。
 * 返回 { handled, changed, rerender?, live?, tableSave?, deleteTable? }。
 */
export function applyEditorAction(editor, action, fv, ctx, root, el) {
  if (!editor) return { handled: false, changed: false };
  const a = String(action || '');
  const d = editor.draft;
  switch (a) {
    case 'set': {
      const field = readData(el, 'wsField') || readData(el, 'field');
      if (!field) return { handled: true, changed: false };
      setPath(d, field, fv ?? '');
      return { handled: true, changed: true, rerender: true };
    }
    case 'insert-slot': {
      if (!fv) return { handled: true, changed: false };
      const res = insertSlotToken(editor, String(fv), root);
      return { handled: true, changed: res.changed, live: true, focusTemplate: true };
    }
    case 'add-beat': {
      if (!Array.isArray(d.beats)) d.beats = [];
      if (d.beats.length >= 8) {
        editor.notice = '骨架最多 8 个节拍（保存时仍可保留 1–8 拍）。';
        return { handled: true, changed: false, rerender: true };
      }
      d.beats.push({ title: `节拍 ${d.beats.length + 1}`, phase: 'P2', structuralTask: '', onionLockMode: 'full', isTwistAnchor: false, vectorAffinity: [] });
      return { handled: true, changed: true, rerender: true };
    }
    case 'remove-beat': {
      const idx = Number(fv);
      if (!Array.isArray(d.beats) || d.beats.length <= 1 || !Number.isInteger(idx) || idx < 0 || idx >= d.beats.length) {
        editor.notice = '骨架至少保留 1 个节拍。';
        return { handled: true, changed: false, rerender: true };
      }
      d.beats.splice(idx, 1);
      return { handled: true, changed: true, rerender: true };
    }
    case 'move-beat-up':
    case 'move-beat-down': {
      const idx = Number(fv);
      const to = a === 'move-beat-up' ? idx - 1 : idx + 1;
      if (!Array.isArray(d.beats) || idx < 0 || idx >= d.beats.length || to < 0 || to >= d.beats.length) {
        return { handled: true, changed: false };
      }
      const tmp = d.beats[idx];
      d.beats[idx] = d.beats[to];
      d.beats[to] = tmp;
      return { handled: true, changed: true, rerender: true };
    }
    case 'table-load': {
      const name = String(el?.value ?? fv ?? '');
      const tables = collectAllSlotTables(ctx?.lex, ctx?.gs);
      const hit = tables.find((t) => t.name === name);
      if (!hit) {
        d.tableName = '';
        d.tableWords = '';
        d.tableSource = 'new';
      } else {
        d.tableName = hit.name;
        d.tableWords = hit.words.join('\n');
        d.tableSource = hit.source === 'official' ? 'official' : (hit.packId || 'custom');
      }
      return { handled: true, changed: true, rerender: true };
    }
    case 'table-new': {
      d.tableName = '';
      d.tableWords = '';
      d.tableSource = 'new';
      return { handled: true, changed: true, rerender: true };
    }
    case 'table-save': {
      const name = str(d.tableName, 40);
      const words = splitWords(d.tableWords);
      if (!name) {
        editor.notice = '请先填写词表名（如「茶室暗号」）。';
        return { handled: true, changed: false, rerender: true };
      }
      if (!words.length) {
        editor.notice = '词表至少需要 1 条词条（每行一条）。';
        return { handled: true, changed: false, rerender: true };
      }
      const tables = collectAllSlotTables(ctx?.lex, ctx?.gs);
      const hit = tables.find((t) => t.name === name);
      const source = hit ? (hit.source === 'official' ? 'official' : (hit.packId || 'custom')) : (d.tableSource === 'official' ? 'official' : (d.tableSource && d.tableSource !== 'new' ? d.tableSource : 'new'));
      return { handled: true, changed: false, tableSave: { name, words, source }, rerender: true };
    }
    case 'table-delete': {
      const name = str(d.tableName, 40);
      const tables = collectAllSlotTables(ctx?.lex, ctx?.gs);
      const hit = tables.find((t) => t.name === name);
      if (!name || !hit) {
        editor.notice = '请先从下拉框选择一个自建词表。';
        return { handled: true, changed: false, rerender: true };
      }
      if (hit.source === 'official') {
        editor.notice = '官方词表不支持删除；如需停用请用「屏蔽」或直接覆盖词条。';
        return { handled: true, changed: false, rerender: true };
      }
      return { handled: true, changed: false, deleteTable: { name, packId: hit.packId }, rerender: true };
    }
    case 'clear-random': {
      editor.random = null;
      return { handled: true, changed: true, rerender: true };
    }
    case 'randomize': {
      randomizePreview(editor, ctx);
      return { handled: true, changed: true, rerender: true };
    }
    case 'foreshadow-mode': {
      // 伏笔预览双段：只切换只读模拟的埋笔/回收视角，不写入保存载荷。
      d.foreshadowMode = fv === 'recover' ? 'recover' : 'plant';
      return { handled: true, changed: true, rerender: true };
    }
    case 'reroll-slot': {
      // 「换一组词」：只换预览随机种子，不动草稿正文。
      editor.slotSeed = Math.floor(Math.random() * 0x7fffffff);
      return { handled: true, changed: true, rerender: true };
    }
    default:
      return { handled: false, changed: false };
  }
}

export function focusEditorTemplate(root) {
  const ta = root?.querySelector?.('#fd_ws_f_template');
  if (!ta) return;
  try { ta.focus?.(); } catch { /* 忽略 */ }
}

// ---------- 预览：随机联调 ----------

export function randomizePreview(editor, ctx, rng = Math.random) {
  const { daily, story } = normalizeLexCtx(ctx?.lex);
  const dims = lexDimensions(story).filter((d) => Array.isArray(d.vectors) && d.vectors.length);
  let vector = null;
  if (dims.length) {
    const dim = dims[Math.min(dims.length - 1, Math.floor(rng() * dims.length))];
    const v = dim.vectors[Math.min(dim.vectors.length - 1, Math.floor(rng() * dim.vectors.length))];
    if (v) vector = { dimId: dim.id, dimName: dim.name || dim.id, id: v.id || '', text: v.text || '' };
  }
  let slot = null;
  const templates = Array.isArray(daily?.slotTemplates) ? daily.slotTemplates : [];
  if (templates.length) {
    const tpl = templates[Math.min(templates.length - 1, Math.floor(rng() * templates.length))];
    const map = {};
    for (const t of collectAllSlotTables(ctx?.lex, ctx?.gs)) {
      if (!t._disabled && !t._ghost && t.words.length) map[t.name] = t.words;
    }
    const template = tpl.template || tpl.text || '';
    const rendered = renderSlotTemplate(template, map, { rng });
    slot = { templateId: tpl.id || '', name: tpl.name || '', template, rendered };
  }
  const roll = 1 + Math.floor(rng() * 100);
  const tier = EVENT_TIERS.find((t) => roll >= t.min) || EVENT_TIERS[EVENT_TIERS.length - 1];
  const event = {
    roll,
    difficultyLabel: '常规',
    tierLabel: tier.label,
    tierCue: tier.cue,
    anomaly: roll % 5 === 0 ? '旧线索意外回响' : '',
  };
  editor.random = { vector, slot, event };
  return editor.random;
}

/** 由种子生成稳定随机序列（mulberry32），让「换一组词」可复现。 */
export function seededRng(seed) {
  let a = (Number(seed) >>> 0) || 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- 预览：真实总令合成 ----------

function arcBase(partial) {
  return {
    active: true,
    subState: 'advance',
    actNumber: 1,
    beatIndex: 0,
    beatCount: 4,
    phase: 'P1',
    beatTitle: '起势入局',
    arcGravity: '（故事链长线远景）',
    structuralTask: '',
    primaryCard: null,
    secondaryCard: null,
    vectorCard: null,
    twistAction: null,
    isFinalStage: false,
    endingToneName: '',
    endingToneIcon: '',
    endingToneCue: '',
    onionLockMode: 'full',
    ...partial,
  };
}

function firstCardOf(theme, phase) {
  const p = P1_P4.includes(phase) ? phase : 'P1';
  const list = theme?.phases?.[p] || [];
  return list[0] ? { text: list[0].text || '', phase: p } : null;
}

export function buildDraftPreview(editor, ctx) {
  const { daily, story } = normalizeLexCtx(ctx?.lex);
  const kind = editor?.kind || '';
  const d = editor?.draft || {};
  const random = editor?.random || null;
  const themes = lexThemes(story);
  const dims = lexDimensions(story);
  const skeletons = lexList(story, 'skeletons');
  const endingTones = lexList(story, 'endingTones');
  const twists = lexList(story, 'twists');
  const defaultSkeleton = skeletons[0] || null;
  const defaultPhaseMeta = PHASE_META[1];
  let arc = null;
  let single = null;
  let hasContent = false;

  const randomVector = random?.vector
    ? { dimId: random.vector.dimId, dimName: random.vector.dimName, text: random.vector.text }
    : null;

  switch (kind) {
    case 'dailyCard': {
      const text = str(d.text, 400);
      const title = str(d.title, 80);
      if (text) {
        hasContent = true;
        single = { triggered: true, items: [{ track: 'cards', moduleId: d.moduleId, title, text }] };
      }
      break;
    }
    case 'slot': {
      const template = String(d.template ?? '');
      if (template.trim()) {
        hasContent = true;
        const map = {};
        for (const t of collectAllSlotTables(ctx?.lex, ctx?.gs)) if (!t._disabled && !t._ghost && t.words.length) map[t.name] = t.words;
        const text = renderSlotTemplate(template, map, { rng: seededRng(editor?.slotSeed) });
        single = { triggered: true, items: [{ track: 'slots', title: str(d.name, 60), text }] };
      }
      break;
    }
    case 'slotTable': {
      const words = splitWords(d.tableWords);
      if (words.length && str(d.tableName, 40)) {
        hasContent = true;
        single = { triggered: true, items: [{ track: 'slots', title: `槽位词表「${str(d.tableName, 40)}」`, text: words.slice(0, 6).join(' / ') }] };
      }
      break;
    }
    case 'furnace': {
      const { action, image } = furnaceWords(d);
      if (action.length || image.length) {
        hasContent = true;
        const text = `行动词：${action.slice(0, 6).join('、') || '（空）'}；意象词：${image.slice(0, 6).join('、') || '（空）'}`;
        single = { triggered: true, items: [{ track: 'furnace', title: str(d.name, 60), text }] };
      }
      break;
    }
    case 'contrast': {
      const container = str(d.container, 80);
      const payload = str(d.payload, 160);
      const cue = str(d.cue, 220);
      if (container || payload || cue) {
        hasContent = true;
        single = {
          triggered: true,
          items: [{
            track: 'contrast',
            title: str(d.title, 60) || `${container || '外壳'} × ${payload || '内核'}`,
            text: cue || `${container} × ${payload}`,
            contrast: { container, payload },
          }],
        };
      }
      break;
    }
    case 'foreshadowing': {
      const stage1 = str(d.stage1, 180);
      const stage2 = str(d.stage2, 180);
      const fmode = d.foreshadowMode === 'recover' ? 'recover' : 'plant';
      const posBranches = [str(d.warm, 160), str(d.comedic, 160), str(d.suspense, 160)];
      const negBranches = [str(d.ferment, 160), str(d.stalemate, 160), str(d.erupt, 160)];
      const pickedBranches = d.polarity === 'negative' ? negBranches : d.polarity === '*' ? posBranches.concat(negBranches) : posBranches;
      const branchText = pickedBranches.filter(Boolean).join(' / ');
      if (stage1 || stage2 || branchText) {
        hasContent = true;
        const name = str(d.name, 60) || '分支伏笔';
        // 埋笔（L1 / foreshadowPlanted）与回收（L2 / foreshadow）走同一真实总令模板，但文案明显不同。
        const text = fmode === 'recover'
          ? [stage2 || stage1, branchText ? `按当前氛围选分支落地：${branchText}` : ''].filter(Boolean).join(' → ')
          : [stage1 || stage2, '轻埋 L1 · foreshadowPlanted'].filter(Boolean).join(' ');
        single = { triggered: true, items: [{ track: 'foreshadowing', title: `${name} · ${fmode === 'recover' ? '试演回收（L2 / foreshadow）' : '试演埋笔（L1 / foreshadowPlanted）'}`, text }] };
      }
      break;
    }
    case 'negative': {
      const text = str(d.constraintText, 220) || str(d.symptomPrompt, 200);
      if (text) {
        hasContent = true;
        single = { triggered: true, items: [{ track: 'negativeConstraints', title: str(d.label, 60), text, subtraction: { label: str(d.label, 60), text } }] };
      }
      break;
    }
    case 'dailyVector': {
      const name = str(d.name, 60);
      if (name || d.guide) {
        hasContent = true;
        single = { triggered: true, items: [{ track: 'cards', title: `18维引力 · ${name || '自定义维度'}`, text: `权重 ${Number(d.weight) || 0}：${str(d.guide, 200) || '（未填写导向说明）'}` }] };
      }
      break;
    }
    case 'storyTheme': {
      const name = str(d.name, 40);
      const existing = editor.item && editor.item.id ? themes.find((t) => t.id === editor.item.id) : null;
      // 优先读取左栏草稿（P1→P4 第一个非空相位的首行），保证输入时「实时模拟总令」即时变化；
      // 官方题材没有相位文本框（d.phases 为空），再回退到现有官方 P1 题材卡。
      let card = null;
      for (const p of P1_P4) {
        const line = splitWords(d.phases?.[p])[0];
        if (line) {
          card = { text: line, phase: p };
          break;
        }
      }
      if (!card && existing) card = firstCardOf(existing, 'P1');
      const previewPhase = P1_P4.includes(card?.phase) ? card.phase : 'P1';
      const previewPhaseIdx = Math.max(0, P1_P4.indexOf(previewPhase));
      const previewPhaseMeta = PHASE_META[previewPhaseIdx] || PHASE_META[0];
      arc = arcBase({
        phase: previewPhase,
        beatIndex: previewPhaseIdx,
        beatTitle: name || '自制题材',
        structuralTask: name ? `围绕自定义题材「${name}」在 ${previewPhase}（${previewPhaseMeta.usage}）入场：${str(d.description, 120) || '先立住题材底色与首个待解变量'}` : '',
        arcGravity: str(d.description, 160) || name || '（尚未填写题材说明）',
        primaryCard: card,
        subState: 'advance',
      });
      break;
    }
    case 'storyThemeCard': {
      const theme = themes.find((t) => t.id === d.themeId);
      const phase = P1_P4.includes(d.phase) ? d.phase : 'P1';
      const idx = P1_P4.indexOf(phase);
      const pm = PHASE_META[idx];
      arc = arcBase({
        phase: P1_P4.includes(d.phase) ? d.phase : 'P1',
        beatIndex: idx,
        beatTitle: theme?.name || '题材卡',
        structuralTask: `在 ${pm.id}（${pm.usage}）织入本张题材卡：${str(d.text, 80) || '（待填写正文）'}`,
        arcGravity: theme?.description || theme?.name || d.themeId || '（题材卡预览）',
        primaryCard: str(d.text, 260) ? { text: str(d.text, 260), phase } : null,
      });
      break;
    }
    case 'storyDimension':
    case 'storyVector': {
      const dimId = kind === 'storyDimension' ? d.id : d.dimensionId;
      const dim = dims.find((x) => x.id === dimId);
      const dimName = kind === 'storyDimension' ? (str(d.name, 60) || dim?.name || '镜头维度') : (dim?.name || dimId || '镜头维度');
      const affinity = kind === 'storyDimension' ? (Array.isArray(d.phaseAffinity) ? d.phaseAffinity : []) : (dim?.phaseAffinity || []);
      const phase = affinity.includes('P2') ? 'P2' : (affinity[0] || 'P2');
      let vText = str(d.text, 220);
      if (kind === 'storyDimension' && !vText) vText = dim?.vectors?.[0]?.text || '';
      const vCard = randomVector || (vText ? { dimId: dimId || dim?.id || '', dimName, text: vText } : null);
      arc = arcBase({
        phase,
        beatIndex: Math.max(0, P1_P4.indexOf(phase)),
        beatTitle: dimName,
        structuralTask: `镜头维度「${dimName}」以 ${phase} 亲和度切入当前节拍（${defaultPhaseMeta.usage}）`,
        arcGravity: str(d.guide, 200) || dimName,
        vectorCard: vCard,
      });
      break;
    }
    case 'skeleton': {
      const beats = Array.isArray(d.beats) ? d.beats : [];
      const beat = beats[0] || {};
      const phase = P1_P4.includes(beat.phase) ? beat.phase : 'P1';
      arc = arcBase({
        phase,
        beatIndex: 0,
        beatCount: Math.max(1, beats.length),
        beatTitle: str(beat.title, 40) || str(d.name, 60) || '结构骨架',
        structuralTask: str(beat.structuralTask, 160),
        arcGravity: str(d.rhythm, 160) || str(d.name, 60) || '（尚未填写节奏）',
        onionLockMode: ['full', 'half', 'off'].includes(beat.onionLockMode) ? beat.onionLockMode : 'full',
        isFinalStage: beats.length <= 1,
        subState: 'advance',
      });
      break;
    }
    case 'blueprint': {
      const sk = skeletons.find((s) => s.id === d.skeletonId) || defaultSkeleton;
      const beat = sk?.beats?.[0] || {};
      const theme = themes.find((t) => t.id === d.primaryThemeId);
      const phase = P1_P4.includes(beat.phase) ? beat.phase : 'P1';
      arc = arcBase({
        phase,
        beatIndex: 0,
        beatCount: Math.max(1, sk?.beats?.length || 1),
        beatTitle: beat.title || sk?.name || '一键蓝图',
        structuralTask: beat.structuralTask || '',
        arcGravity: theme?.description || theme?.name || '（尚未选择主材题材）',
        primaryCard: theme ? firstCardOf(theme, phase) : null,
        onionLockMode: ['full', 'half', 'off'].includes(beat.onionLockMode) ? beat.onionLockMode : 'full',
        subState: 'advance',
      });
      break;
    }
    case 'twist': {
      const lifecycle = LIFECYCLE_OPTIONS.find((x) => x.value === d.lifecycle) || LIFECYCLE_OPTIONS[0];
      const twoStage = d.lifecycle === 'two_stage';
      const reveal = str(d.revealCue, 220);
      const seed = str(d.seedCue, 220);
      const mode = twoStage ? 'seed' : 'reveal';
      const text = mode === 'seed' ? (seed || reveal) : (reveal || seed);
      arc = arcBase({
        phase: twoStage ? 'P2' : 'P3',
        beatIndex: twoStage ? 1 : 2,
        beatTitle: str(d.name, 60) || '暗牌',
        structuralTask: `暗牌「${str(d.name, 60) || '未命名'}」以 ${lifecycle.label} 介入当前节拍`,
        arcGravity: randomVector?.text || '（暗牌以故事链主轴为落点）',
        twistAction: text ? { mode, text, title: str(d.name, 60) } : null,
        vectorCard: randomVector,
      });
      break;
    }
    case 'endingTone': {
      const name = str(d.name, 40) || '尾声风味';
      arc = arcBase({
        subState: 'finale_afterglow_card',
        phase: 'P4',
        beatIndex: 3,
        beatTitle: '尾声落定',
        arcGravity: '（终章收束，不再抛新主线大坑）',
        isFinalStage: true,
        endingToneName: name,
        endingToneIcon: str(d.icon, 8) || '',
        endingToneCue: str(d.cue, 240),
        vectorCard: randomVector,
      });
      break;
    }
    case 'gravityRef': {
      const text = str(d.text, 200);
      arc = arcBase({
        phase: 'P2',
        beatIndex: 1,
        beatTitle: str(d.groupName, 40) || str(d.name, 60) || '主轴参考',
        arcGravity: text || '（尚未填写主轴参考）',
        structuralTask: text ? `以「${text}」作为长线底色约束当前节拍的推进方向` : '',
        vectorCard: randomVector,
      });
      break;
    }
    default:
      break;
  }

  // 随机联调：给日常草稿补上故事链片段；给故事链草稿补上槽位日常片段。
  if (kind === 'slotTable' || kind === 'dailyCard' || kind === 'slot' || kind === 'furnace' || kind === 'contrast' || kind === 'foreshadowing' || kind === 'negative' || kind === 'dailyVector') {
    if (randomVector) {
      arc = arcBase({
        phase: 'P2',
        beatIndex: 1,
        beatTitle: `随机联调 · ${randomVector.dimName}`,
        structuralTask: `随机 14 维镜头：${randomVector.text}`,
        arcGravity: randomVector.text || '（随机镜头联调）',
        vectorCard: randomVector,
      });
    }
  }
  if (kind !== 'slotTable' && random?.slot && !single) {
    single = { triggered: true, items: [{ track: 'slots', title: '随机槽位联调', text: random.slot.rendered }] };
  }
  if (kind === 'slotTable' && random?.slot && !single) {
    single = { triggered: true, items: [{ track: 'slots', title: '随机槽位联调', text: random.slot.rendered }] };
  }

  const eventDice = random?.event || null;
  const placeholders = hasContent || single ? null : { daily: true, dailyRules: true };
  const chatState = arc ? { activeArc: {} } : {};
  let composed = { fullText: '', segments: [], meta: {} };
  try {
    composed = composeDirectorPrompt({
      arcDecision: arc,
      singleDecision: single,
      eventDiceDecision: eventDice,
      eventDieTarget: eventDice ? 'both' : null,
      valveMode: 'open',
      directiveStrength: 'standard',
      allowPlayerImpersonation: false,
      placeholders,
      preview: true,
      globalSettings: null,
      chatState,
    });
  } catch {
    composed = { fullText: '', segments: [], meta: {} };
  }
  const notes = [];
  if (randomVector) notes.push(`镜头 ${randomVector.dimId}「${randomVector.dimName}」：${randomVector.text}`);
  if (random?.slot) notes.push(`槽位「${random.slot.name || random.slot.templateId}」→ ${random.slot.rendered}`);
  if (eventDice) notes.push(`事件骰 ${eventDice.roll}/100 · ${eventDice.tierLabel}${eventDice.anomaly ? `（${eventDice.anomaly}）` : ''}`);
  return {
    fullText: composed.fullText || '',
    segments: Array.isArray(composed.segments) ? composed.segments : [],
    meta: composed.meta || {},
    random: random || null,
    randomNotes: notes,
    hasContent,
    arcActive: Boolean(arc),
    length: (composed.fullText || '').length,
  };
}

/** 去掉段落正文开头与段头重复的【标题】。 */
function stripSegTitle(text) {
  return String(text ?? '').replace(/^【[^】]*】\s*/, '');
}

/** 预览正文排版：叙事镜头独占一行时加 · 前缀（纯函数，便于测试）。 */
export function formatPreviewText(text) {
  return String(text ?? '')
    .split('\n')
    .map((line) => (/^\s*叙事镜头（/.test(line) ? `· ${line.trim()}` : line))
    .join('\n');
}

/** 镜头徽章：日常 18 维与故事链 14 维用不同徽章（纯函数，便于测试）。 */
export function previewBadges(text) {
  const raw = String(text ?? '');
  const out = [];
  if (/叙事镜头（/.test(raw)) out.push('<span class="fd-ws-pv-badge fd-ws-pv-badge-daily">叙事镜头（日常）</span>');
  if (/镜头切口：/.test(raw)) out.push('<span class="fd-ws-pv-badge fd-ws-pv-badge-story">14维镜头（故事链）</span>');
  return out.join('');
}

/** 预览 HTML（含段落高亮；纯函数，便于测试）。 */
export function renderPreviewHtml(preview) {
  const segs = Array.isArray(preview?.segments) ? preview.segments : [];
  if (!segs.length) {
    return '<div class="fd-ws-pv-empty">还没有可合成的片段：先填写左侧正文或点「🎲 随机联调一次」。</div>';
  }
  const body = segs.map((seg) => {
    const key = escapeHtml(seg.key || 'seg');
    const label = escapeHtml(seg.label || seg.key || '片段');
    const raw = String(seg.text || '');
    return `<section class="fd-ws-pv-seg fd-ws-pv-seg-${key}"><div class="fd-ws-pv-seg-head">【${label}】${previewBadges(raw)}${seg.placeholder ? '<span class="fd-ws-pv-ph">占位</span>' : ''}</div><pre class="fd-ws-pv-text">${escapeHtml(formatPreviewText(stripSegTitle(raw)))}</pre></section>`;
  }).join('');
  return `<div class="fd-ws-pv-banner"><span class="fd-ws-pv-title">[Fate &amp; Weave 导演总令]</span><span class="fd-ws-pv-meta">实时模拟预览 · ${Number(preview?.length) || 0} 字</span></div>${body}`;
}

export function buildDraftLint(editor, ctx) {
  if (!editor) return [];
  const lintKind = LINT_KIND_MAP[editor.kind];
  if (!lintKind) return [];
  const { daily, story } = normalizeLexCtx(ctx?.lex);
  const lex = { daily, storyArc: story };
  const d = editor.draft || {};
  let draft = d;
  if (editor.kind === 'furnace') {
    const f = furnaceWords(d);
    draft = { name: str(d.name, 60), action: f.action, image: f.image };
  } else if (editor.kind === 'slotTable') {
    draft = { name: str(d.tableName, 40), words: splitWords(d.tableWords) };
  } else if (editor.kind === 'storyThemeCard') {
    draft = { moduleId: d.themeId, phase: d.phase, text: d.text };
  } else if (editor.kind === 'blueprint') {
    draft = {
      name: d.name,
      skeletonId: d.skeletonId,
      themes: [{ id: d.primaryThemeId || '', primary: true }, ...(d.extraThemeIds || []).map((id) => ({ id, primary: false }))],
      recommendedTwistLifecycle: d.recommendedTwistLifecycle,
      defaultEndingTone: d.defaultEndingTone,
    };
  } else if (editor.kind === 'storyVector') {
    draft = { dimensionId: d.dimensionId, text: d.text };
  } else if (editor.kind === 'contrast') {
    draft = { title: d.title, container: d.container, payload: d.payload, cue: d.cue };
  }
  try {
    const out = lintCardDraft(lintKind, draft, lex);
    return Array.isArray(out) ? out.filter((x) => x && x.message) : [];
  } catch {
    return [];
  }
}

export function buildLintHtml(lint) {
  const list = Array.isArray(lint) ? lint : [];
  if (!list.length) return '<div class="fd-ws-lint-ok fd-ws-lint-ok-line">✅ 体检通过</div>';
  return `<ul class="fd-ws-lint-list">${list.map((x) => `<li class="fd-ws-lint-item fd-ws-lint-${x.level === 'warn' ? 'warn' : 'info'}"><span class="fd-ws-lint-ico">${x.level === 'warn' ? '⚠️' : '💡'}</span><span>${escapeHtml(x.message)}</span></li>`).join('')}</ul>`;
}

// ---------- 保存载荷 ----------

function validateBeat(beats, errors) {
  if (!Array.isArray(beats) || beats.length < 1) {
    errors.push('结构骨架至少需要 1 个节拍。');
    return;
  }
  if (beats.length > 8) errors.push('结构骨架最多 8 个节拍。');
  beats.forEach((b, i) => {
    if (!str(b.title, 40)) errors.push(`第 ${i + 1} 拍缺少标题。`);
    if (!str(b.structuralTask, 160)) errors.push(`第 ${i + 1} 拍缺少结构任务。`);
  });
}

/**
 * 校验并生成保存载荷。返回 { ok, errors, kind, mode, source, packId, item, value, extra }。
 * 官方条目（含已改写）走 officialOverrides；自建条目走来源包（本地包 / 扩展包）。
 */
export function buildEditorPayload(editor, ctx) {
  const errors = [];
  const kind = editor?.kind || '';
  const d = editor?.draft || {};
  const mode = editor?.mode || 'create';
  const source = editor?.source || 'custom';
  const packId = editor?.packId || 'local_user_pack';
  const item = editor?.item || null;
  const existing = existingIdSet(kind, ctx);
  let value = null;

  switch (kind) {
    case 'dailyModule': {
      const name = str(d.name, 40);
      if (!name) errors.push('请填写大类名称。');
      const domains = (d.domains || []).filter(Boolean);
      if (!domains.length) errors.push('至少选择一个合法域（日常 / 情感 / 关系 / 世界）。');
      if (mode === 'create') {
        const id = uniqueId(`cm_${slugify(name)}`, existing);
        value = { id, name, icon: str(d.icon, 8) || '🧰', domains, description: str(d.description, 200), safeRandom: d.safeRandom !== false, allowSolo: d.allowSolo === true, polarity: draftPolarity(d.polarity, 'positive'), audience: draftAudience(d.audience, 'need_duo') };
      } else {
        const base = { name, icon: str(d.icon, 8) || '🧰', domains, description: str(d.description, 200), safeRandom: d.safeRandom !== false, allowSolo: d.allowSolo === true, polarity: draftPolarity(d.polarity, 'positive'), audience: draftAudience(d.audience, 'need_duo') };
        value = source === 'official' ? base : { id: item?.id, ...base };
      }
      break;
    }
    case 'dailyCard': {
      const text = str(d.text, 400);
      if (!text) errors.push('请填写日常卡正文（text）。');
      const moduleId = str(d.moduleId, 40) || item?.moduleId || '';
      if (!moduleId) errors.push('请选择所属日常大类。');
      const modDefaults = moduleDefaultsOf(ctx, moduleId);
      const base = {
        title: str(d.title, 80),
        text,
        level: LEVEL_OPTIONS.some((x) => x.value === d.level) ? d.level : 'L1',
        intensity: Number.isFinite(Number(d.intensity)) ? Math.max(1, Math.min(3, Number(d.intensity))) : 1,
        mood: str(d.mood, 40),
        subtags: splitInlineWords(d.subtags),
        motifs: splitInlineWords(d.motifs),
        polarity: draftPolarity(d.polarity, modDefaults.polarity),
        audience: draftAudience(d.audience, modDefaults.audience),
      };
      if (mode === 'create') value = { id: uniqueId(`uc_${slugify(text, 'card')}`, existing), moduleId, ...base };
      else if (source === 'official') value = base;
      else value = { id: item?.id, moduleId, ...base };
      break;
    }
    case 'slot': {
      const name = str(d.name, 60);
      const template = str(d.template, 500);
      if (!name) errors.push('请填写槽位模板名称。');
      if (!template) errors.push('请填写槽位正文（可用 {{slot:表名}} 引用词表）。');
      if (template) {
        const tableNames = collectAllSlotTables(ctx?.lex, ctx?.gs)
          .filter((t) => !t._ghost && t.words.length)
          .map((t) => t.name);
        const validation = validateTemplateSlots(template, tableNames);
        if (!validation.ok) errors.push(formatSlotValidationMessage(validation));
      }
      const domains = (d.domains || []).filter(Boolean);
      const base = { name, template, domains, allowSolo: d.allowSolo === true, sentence: str(d.sentence, 40), polarity: draftPolarity(d.polarity, '*'), audience: draftAudience(d.audience, 'need_duo') };
      if (mode === 'create') value = { id: uniqueId(`sl_${slugify(name)}`, existing), ...base };
      else if (source === 'official') value = base;
      else value = { id: item?.id, ...base };
      break;
    }
    case 'slotTable': {
      const name = str(d.tableName, 40);
      const words = splitWords(d.tableWords);
      if (!name) errors.push('请填写词表名。');
      if (!words.length) errors.push('词表至少需要 1 条词条。');
      const tables = collectAllSlotTables(ctx?.lex, ctx?.gs);
      const hit = tables.find((t) => t.name === name);
      const src = hit ? (hit.source === 'official' ? 'official' : (hit.packId || 'custom')) : 'new';
      return { ok: errors.length === 0, errors, kind, mode, source: 'custom', packId, item, value: null, extra: { tableSave: { name, words, source: src } } };
    }
    case 'furnace': {
      const name = str(d.name, 60);
      if (!name) errors.push('请填写熔炉分组名称。');
      const { action, image, actionGroups, imageGroups } = furnaceWords(d);
      if (!action.length) errors.push('左栏（行动词）至少填写 1 个词。');
      if (!image.length) errors.push('右栏（意象词）至少填写 1 个词。');
      if (action.length > 64 || image.length > 64) errors.push('行动词与意象词各最多 64 个。');
      const { dups } = furnaceDuplicateInfo(d);
      if (dups.length) errors.push(`左右重复词需先处理：${dups.slice(0, 6).join('、')}`);
      const domains = (d.domains || []).filter(Boolean);
      const base = { name, domains, action, image, actionGroups, imageGroups, polarity: draftPolarity(d.polarity, '*'), audience: draftAudience(d.audience, 'need_duo') };
      if (mode === 'create') value = { id: uniqueId(`fu_${slugify(name)}`, existing), ...base };
      else if (source === 'official') value = base;
      else value = { id: item?.id, ...base };
      break;
    }
    case 'contrast': {
      const container = str(d.container, 80);
      const payload = str(d.payload, 160);
      const cue = str(d.cue, 220);
      if (!container) errors.push('请填写外壳（container）。');
      if (!payload) errors.push('请填写内核（payload）。');
      if (!cue) errors.push('请填写对撞后的触发说明（cue）。');
      const base = { title: str(d.title, 60) || `${container} × ${payload}`, container, payload, cue, tags: (d.tags || []).filter(Boolean), domains: (d.domains || []).filter(Boolean), polarity: draftPolarity(d.polarity, '*'), audience: draftAudience(d.audience, 'need_duo') };
      if (mode === 'create') value = { id: uniqueId(`dis_${slugify(base.title)}`, existing), ...base };
      else if (source === 'official') value = base;
      else value = { id: item?.id, ...base };
      break;
    }
    case 'foreshadowing': {
      const name = str(d.name, 60);
      if (!name) errors.push('请填写伏笔名称。');
      if (!str(d.stage1, 180)) errors.push('请填写轻埋前兆（stage1）。');
      if (!str(d.stage2, 180)) errors.push('请填写正式落地（stage2）。');
      const minDelay = Math.max(0, Math.min(99, Number(d.minDelay) || 0));
      const maxDelay = Math.max(minDelay, Math.min(99, Number(d.maxDelay) || 0));
      const polarity = draftPolarity(d.polarity, '*');
      const posBranches = { warm: str(d.warm, 160), comedic: str(d.comedic, 160), suspense: str(d.suspense, 160) };
      const negBranches = { ferment: str(d.ferment, 160), stalemate: str(d.stalemate, 160), erupt: str(d.erupt, 160) };
      // 保持数据形状：正向伏笔只写暖向三支，负面伏笔只写负向三支，通用伏笔六支全写。
      const branches = polarity === 'negative' ? negBranches : polarity === 'positive' ? posBranches : { ...posBranches, ...negBranches };
      const base = {
        name,
        minDelay,
        maxDelay,
        stage1: str(d.stage1, 180),
        stage2: str(d.stage2, 180),
        branches,
        domains: (d.domains || []).filter(Boolean),
        polarity,
        audience: draftAudience(d.audience, 'need_duo'),
      };
      if (mode === 'create') value = { id: uniqueId(`seed_${slugify(name)}`, existing), ...base };
      else if (source === 'official') value = base;
      else value = { id: item?.id, ...base };
      break;
    }
    case 'negative': {
      const label = str(d.label, 60);
      const constraintText = str(d.constraintText, 220);
      if (!label) errors.push('请填写减法条目标签（label）。');
      if (!constraintText) errors.push('请填写硬约束正文（constraintText）。');
      const base = { label, symptomPrompt: str(d.symptomPrompt, 200), constraintText, excludeModules: (d.excludeModules || []).filter(Boolean), domains: (d.domains || []).filter(Boolean), polarity: draftPolarity(d.polarity, '*'), audience: draftAudience(d.audience, 'need_duo') };
      if (mode === 'create') value = { id: uniqueId(`sub_${slugify(label)}`, existing), ...base };
      else if (source === 'official') value = base;
      else value = { id: item?.id, ...base };
      break;
    }
    case 'dailyVector': {
      const name = str(d.name, 60);
      if (!name) errors.push('请填写向量维度名称。');
      const weightRaw = Number(d.weight);
      const weight = Number.isFinite(weightRaw) ? Math.max(0, Math.min(10, weightRaw)) : 1;
      const base = { name, weight, guide: str(d.guide, 200), polarity: draftPolarity(d.polarity, '*'), audience: draftAudience(d.audience, 'need_duo') };
      if (mode === 'create') value = { id: nextNumericId('F', 19, existing), ...base };
      else if (source === 'official') value = base;
      else value = { id: item?.id, ...base };
      break;
    }
    case 'storyTheme': {
      const name = str(d.name, 40);
      if (!name) errors.push('请填写题材名称。');
      const domains = (d.domains || []).filter(Boolean);
      if (!domains.length) errors.push('至少选择一个合法域（日常 / 情感 / 关系 / 世界）。');
      const intensity = INTENSITY_OPTIONS.some((x) => x.value === d.intensity) ? d.intensity : 'light';
      if (mode === 'create') {
        const id = uniqueId(`XM_${slugify(name)}`, existing);
        const phases = {};
        for (const p of P1_P4) {
          phases[p] = splitWords(d.phases?.[p]).map((text, i) => ({ id: `${id}_P${p.slice(1)}_${String(i + 1).padStart(3, '0')}`, phase: p, text }));
        }
        value = { id, name, icon: str(d.icon, 8) || '📖', family: 'custom', familyName: '自定义题材', intensity, domains, allowSolo: d.allowSolo === true, description: str(d.description, 160), phases };
      } else if (source === 'official') {
        value = { name, intensity, domains, allowSolo: d.allowSolo === true, description: str(d.description, 160) };
        // 官方题材的相位卡按行对比（每行一张卡）：
        //  改动行 → 写入 themeCard:ID 覆盖；新增行 → 保存为挂在该题材下的自建题材卡；清空行 → 屏蔽该卡。
        const allCardIds = new Set();
        for (const t of allThemesOf(ctx)) {
          for (const p of P1_P4) for (const c of (t.phases?.[p] || [])) if (c && c.id) allCardIds.add(c.id);
        }
        const cardOverrides = [];
        const newCards = [];
        const removedCardIds = [];
        const targetThemeId = item?.id || '';
        for (const p of P1_P4) {
          const oldList = Array.isArray(item?.phases?.[p]) ? item.phases[p] : [];
          const lines = String(d.phases?.[p] || '').replace(/\r\n?/g, '\n').split('\n').map((s) => s.trim());
          while (lines.length && !lines[lines.length - 1]) lines.pop();
          const total = Math.max(oldList.length, lines.length);
          for (let i = 0; i < total; i += 1) {
            const oldCard = oldList[i];
            const line = lines[i] || '';
            if (oldCard) {
              if (!line) { if (oldCard.id) removedCardIds.push(oldCard.id); }
              else if (line !== String(oldCard.text || '').trim()) cardOverrides.push({ id: oldCard.id, text: line });
            } else if (line) {
              let seq = i + 1;
              let cid = `${targetThemeId}_${p}_${String(seq).padStart(3, '0')}`;
              while (allCardIds.has(cid)) { seq += 1; cid = `${targetThemeId}_${p}_${String(seq).padStart(3, '0')}`; }
              allCardIds.add(cid);
              newCards.push({ id: cid, moduleId: targetThemeId, phase: p, text: line });
            }
          }
        }
        if (cardOverrides.length) value.__themeCardOverrides = cardOverrides;
        if (newCards.length) value.__newThemeCards = newCards;
        if (removedCardIds.length) value.__removedThemeCardIds = removedCardIds;
      } else {
        const id = item?.id || uniqueId(`XM_${slugify(name)}`, existing);
        const oldPhases = item?.phases || {};
        const phases = {};
        for (const p of P1_P4) {
          const oldList = Array.isArray(oldPhases[p]) ? oldPhases[p] : [];
          const usedIds = new Set();
          const nextIdx = () => {
            for (let n = 1; n < 1000; n += 1) {
              const cand = `${id}_P${p.slice(1)}_${String(n).padStart(3, '0')}`;
              if (!usedIds.has(cand) && !oldList.some((c) => c.id === cand)) return cand;
            }
            return `${id}_P${p.slice(1)}_999`;
          };
          phases[p] = splitWords(d.phases?.[p]).map((text) => {
            const hit = oldList.find((c) => !usedIds.has(c.id) && String(c.text || '').trim() === text);
            const cid = hit ? hit.id : nextIdx();
            usedIds.add(cid);
            return { id: cid, phase: p, text };
          });
        }
        value = { id, name, icon: str(d.icon, 8) || '📖', family: 'custom', familyName: '自定义题材', intensity, domains, allowSolo: d.allowSolo === true, description: str(d.description, 160), phases };
      }
      break;
    }
    case 'storyThemeCard': {
      const themeId = str(d.themeId, 40) || item?.moduleId || '';
      const phase = P1_P4.includes(d.phase) ? d.phase : 'P1';
      const text = str(d.text, 260);
      if (!themeId) errors.push('请选择所属题材。');
      if (!text) errors.push('请填写题材卡正文。');
      if (mode === 'create') {
        const theme = allThemesOf(ctx).find((t) => t.id === themeId);
        const used = new Set();
        for (const p of P1_P4) for (const c of theme?.phases?.[p] || []) used.add(c.id);
        for (const x of existing) used.add(x);
        const nums = [...used].map((id) => Number(String(id).split('_').pop())).filter((n) => Number.isFinite(n));
        const next = Math.max(0, ...nums) + 1;
        value = { id: `${themeId}_P${phase.slice(1)}_${String(next).padStart(3, '0')}`, moduleId: themeId, phase, text };
      } else if (source === 'official') {
        value = { text };
      } else {
        const inlineLocation = editor.draft.inlineLocation || '';
        value = { id: item?.id, moduleId: themeId, phase, text, inlineLocation };
      }
      break;
    }
    case 'storyDimension': {
      const name = str(d.name, 60);
      if (!name) errors.push('请填写镜头维度名称。');
      const phaseAffinity = (d.phaseAffinity || []).filter((p) => P1_P4.includes(p));
      if (!phaseAffinity.length) errors.push('至少选择一个相位亲和（P1–P4）。');
      const conflictTags = splitInlineWords(d.conflictTags);
      if (mode === 'create') {
        value = { id: nextNumericId('V', 15, existing), name, phaseAffinity, conflictTags, vectors: [] };
      } else if (source === 'official') {
        value = { name, phaseAffinity, conflictTags };
      } else {
        value = { id: item?.id, name, phaseAffinity, conflictTags };
      }
      break;
    }
    case 'storyVector': {
      const dimId = str(d.dimensionId, 32) || item?.dimensionId || '';
      const text = str(d.text, 220);
      if (!dimId) errors.push('请选择所属镜头维度。');
      if (!text) errors.push('请填写镜头词条正文。');
      const dim = lexDimensions(normalizeLexCtx(ctx?.lex).story).find((x) => x.id === dimId);
      const used = new Set();
      for (const v of dim?.vectors || []) used.add(v.id);
      for (const x of existing) used.add(x);
      const m = /^[A-Za-z0-9_-]+_(\d{3,})$/.exec(String(item?.id || ''));
      const inline = Boolean(m && dim?.vectors?.some((v) => v.id === item.id));
      const newId = uniqueId(`${dimId}_${String((used.size % 999) + 1).padStart(3, '0')}`, used);
      if (mode === 'create') {
        value = { id: newId, dimensionId: dimId, text, inline: Boolean(dim) };
      } else if (source === 'official' || inline) {
        value = { text, inline };
      } else {
        value = { id: item?.id, dimensionId: dimId, text, inline: false };
      }
      break;
    }
    case 'skeleton': {
      const name = str(d.name, 60);
      if (!name) errors.push('请填写骨架名称。');
      validateBeat(Array.isArray(d.beats) ? d.beats : [], errors);
      const beats = (Array.isArray(d.beats) ? d.beats : []).slice(0, 8).map((b, i) => ({
        beatIndex: i,
        phase: P1_P4.includes(b.phase) ? b.phase : 'P1',
        title: str(b.title, 40) || `节拍 ${i + 1}`,
        structuralTask: str(b.structuralTask, 160),
        vectorAffinity: Array.isArray(b.vectorAffinity) ? b.vectorAffinity.filter(Boolean).slice(0, 6) : [],
        onionLockMode: ['full', 'half', 'off'].includes(b.onionLockMode) ? b.onionLockMode : 'full',
        isTwistAnchor: b.isTwistAnchor === true,
      }));
      const base = {
        name,
        title: str(d.title, 60) || name,
        fixedBeats: beats.length,
        rhythm: str(d.rhythm, 160),
        defaultEndingTone: str(d.defaultEndingTone, 40) || 'return_normal',
        beats,
      };
      if (mode === 'create') value = { id: uniqueId(`sk_${slugify(name)}`, existing), ...base, editable: true };
      else if (source === 'official') value = base;
      else value = { id: item?.id, ...base, editable: true };
      break;
    }
    case 'blueprint': {
      const name = str(d.name, 60);
      if (!name) errors.push('请填写蓝图名称。');
      if (!str(d.skeletonId, 40)) errors.push('请选择骨架。');
      if (!str(d.primaryThemeId, 40)) errors.push('请选择主材题材。');
      const themes = [];
      if (str(d.primaryThemeId, 40)) themes.push({ id: str(d.primaryThemeId, 40), primary: true });
      for (const id of d.extraThemeIds || []) if (id && id !== d.primaryThemeId) themes.push({ id, primary: false });
      const base = { name, skeletonId: str(d.skeletonId, 40), themes, recommendedTwistLifecycle: LIFECYCLE_OPTIONS.some((x) => x.value === d.recommendedTwistLifecycle) ? d.recommendedTwistLifecycle : 'mid_ambush', defaultEndingTone: str(d.defaultEndingTone, 40) || 'return_normal' };
      if (mode === 'create') value = { id: uniqueId(`bp_${slugify(name)}`, existing), ...base };
      else if (source === 'official') value = base;
      else value = { id: item?.id, ...base };
      break;
    }
    case 'twist': {
      const name = str(d.name, 60);
      const lifecycle = LIFECYCLE_OPTIONS.some((x) => x.value === d.lifecycle) ? d.lifecycle : 'mid_ambush';
      const revealCue = str(d.revealCue, 220);
      const seedCue = str(d.seedCue, 220);
      if (!name) errors.push('请填写暗牌名称。');
      if (!revealCue) errors.push('请填写揭示文案（revealCue）。');
      if (lifecycle === 'two_stage' && !seedCue) errors.push('双阶段埋线必须同时填写埋线文案（seedCue）与揭示文案（revealCue）。');
      const base = { name, lifecycle, intensity: INTENSITY_OPTIONS.some((x) => x.value === d.intensity) ? d.intensity : 'tension', allowSolo: d.allowSolo === true, seedCue: seedCue || null, revealCue };
      if (mode === 'create') value = { id: uniqueId(`tw_${slugify(name)}`, existing), ...base };
      else if (source === 'official') value = base;
      else value = { id: item?.id, ...base };
      break;
    }
    case 'endingTone': {
      const name = str(d.name, 40);
      const cue = str(d.cue, 240);
      if (!name) errors.push('请填写尾声风味名称。');
      if (!cue) errors.push('请填写尾声提示（cue）。');
      const base = { name, icon: str(d.icon, 8) || '🌿', cue };
      if (mode === 'create') value = { id: uniqueId(`tone_${slugify(name)}`, existing), ...base };
      else if (source === 'official') value = base;
      else value = { id: item?.id, ...base };
      break;
    }
    case 'gravityRef': {
      const text = str(d.text, 200);
      if (!text) errors.push('请填写主轴参考内容。');
      const base = { group: str(d.group, 30) || 'custom', groupName: str(d.groupName, 40) || '自定义', text };
      if (mode === 'create') value = { id: uniqueId(`g_${slugify(text, 'custom')}`, existing), ...base };
      else if (source === 'official') value = base;
      else value = { id: item?.id, ...base };
      break;
    }
    default:
      errors.push('未知的编辑类型。');
  }
  return { ok: errors.length === 0, errors, kind, mode, source, packId, item, value, extra: null };
}

// ---------- 表单渲染助手 ----------

function idOf(f) {
  return `fd_ws_f_${String(f).replace(/[^A-Za-z0-9_-]/g, '_')}`;
}

function fieldWrap(label, inner, hint, required) {
  return `<label class="fd-ws-field"><span class="fd-ws-label">${escapeHtml(label)}${required ? '<span class="fd-ws-req">*</span>' : ''}</span>${inner}${hint ? `<span class="fd-ws-hint">${escapeHtml(hint)}</span>` : ''}</label>`;
}

function textField(label, f, value, opts = {}) {
  const id = idOf(f);
  return fieldWrap(label, `<input id="${id}" class="fd-ws-input" type="${opts.type || 'text'}" data-fd-f="${escapeHtml(f)}"${opts.num ? ' data-fd-num="1"' : ''} value="${escapeHtml(value)}" placeholder="${escapeHtml(opts.placeholder || '')}" maxlength="${Number(opts.maxlength) || 400}"${opts.min !== undefined ? ` min="${opts.min}"` : ''}${opts.max !== undefined ? ` max="${opts.max}"` : ''}${opts.step !== undefined ? ` step="${opts.step}"` : ''} autocomplete="off" />`, opts.hint, opts.required);
}

function areaField(label, f, value, opts = {}) {
  const id = idOf(f);
  return fieldWrap(label, `<textarea id="${id}" class="fd-ws-textarea" data-fd-f="${escapeHtml(f)}" rows="${Number(opts.rows) || 4}" placeholder="${escapeHtml(opts.placeholder || '')}" maxlength="${Number(opts.maxlength) || 600}">${escapeHtml(value)}</textarea>`, opts.hint, opts.required);
}

function selectField(label, f, value, options, opts = {}) {
  const id = idOf(f);
  const optsHtml = (options || []).map((o) => {
    const v = String(o.value ?? '');
    return `<option value="${escapeHtml(v)}"${v === String(value ?? '') ? ' selected' : ''}>${escapeHtml(o.label ?? v)}</option>`;
  }).join('');
  return fieldWrap(label, `<select id="${id}" class="fd-ws-select" data-fd-f="${escapeHtml(f)}">${optsHtml}</select>`, opts.hint, opts.required);
}

function checkField(label, f, checked, opts = {}) {
  const id = idOf(f);
  return `<label class="fd-ws-check"><input id="${id}" type="checkbox" data-fd-bool="${escapeHtml(f)}"${checked ? ' checked' : ''} /><span>${escapeHtml(label)}</span>${opts.hint ? `<span class="fd-ws-hint">${escapeHtml(opts.hint)}</span>` : ''}</label>`;
}

function multiChips(label, f, selected, options, opts = {}) {
  const sel = new Set(Array.isArray(selected) ? selected : []);
  const items = (options || []).map((o) => {
    const v = String(o.value ?? '');
    const on = sel.has(v);
    return `<label class="fd-ws-check-chip${on ? ' fd-on' : ''}"><input id="${idOf(`${f}_${v}`)}" type="checkbox" data-fd-multi="${escapeHtml(f)}" value="${escapeHtml(v)}"${on ? ' checked' : ''} /><span>${escapeHtml(o.label ?? v)}</span></label>`;
  }).join('');
  return `<div class="fd-ws-field"><span class="fd-ws-label">${escapeHtml(label)}</span><div class="fd-ws-chips">${items || '<span class="fd-ws-hint">暂无可选项</span>'}</div>${opts.hint ? `<span class="fd-ws-hint">${escapeHtml(opts.hint)}</span>` : ''}</div>`;
}

function domainChips(selected) {
  return multiChips('适用画风', 'domains', selected, DOMAIN_OPTIONS.map((d) => ({ value: d.id, label: d.label })), { hint: '至少选择 1 个画风；域命中统计与故事链题材锁会据此过滤。' });
}

/** 极性 + 人数门控两联下拉（日常词库 v7.1）。any=false 时极性仅 positive/negative。 */
function polarityAudienceRow(draft, { any = true } = {}) {
  return `<div class="fd-ws-row fd-ws-row-2">${selectField('极性', 'polarity', draft.polarity, any ? POLARITY_ANY_OPTIONS : POLARITY_OPTIONS)}${selectField('人数门控', 'audience', draft.audience, AUDIENCE_OPTIONS)}</div>`;
}

function moduleCheckOptions(ctx) {
  return allModulesOf(ctx).map((m) => ({ value: m.id, label: `${m.icon || '📇'} ${m.name || m.id}` }));
}

function themeOptions(ctx) {
  return allThemesOf(ctx).map((t) => ({ value: t.id, label: `${t.icon || '📖'} ${t.name || t.id}（${t.id}）` }));
}

function skeletonOptions(ctx) {
  return lexList(normalizeLexCtx(ctx?.lex).story, 'skeletons').map((s) => ({ value: s.id, label: `${s.name || s.id}（${s.id} · ${(s.beats || []).length} 拍）` }));
}

function toneOptions(ctx) {
  return lexList(normalizeLexCtx(ctx?.lex).story, 'endingTones').map((t) => ({ value: t.id, label: `${t.icon || '🌿'} ${t.name || t.id}` }));
}

function dimOptions(ctx) {
  return lexDimensions(normalizeLexCtx(ctx?.lex).story).map((d) => ({ value: d.id, label: `${d.id} ${d.name || ''}`.trim() }));
}

function phaseBadge(p) {
  const meta = PHASE_META.find((x) => x.id === p) || PHASE_META[0];
  return `<span class="fd-ws-phase fd-ws-phase-${meta.id}">${meta.id} ${meta.short}</span>`;
}

function slotTableManagerHtml(editor, ctx) {
  const d = editor.draft;
  const tables = collectAllSlotTables(ctx?.lex, ctx?.gs);
  const options = [{ value: '', label: '— 选择已有词表载入 / 新建词表 —' }].concat(tables.map((t) => ({
    value: t.name,
    label: `${t.name}（${t._ghost ? '已屏蔽' : `${t.words.length} 词`} · ${t.source === 'official' ? '官方' : '自建'}${t._disabled ? ' · 已屏蔽' : ''}）`,
  })));
  const isOfficial = d.tableSource === 'official';
  const hit = tables.find((t) => t.name === d.tableName);
  const isCustom = Boolean(hit && hit.source !== 'official');
  return `<div class="fd-ws-table-mgr" id="fd_ws_table_mgr">
    <div class="fd-ws-table-mgr-head"><strong>🧩 隔离词表管理（同页）</strong><span class="fd-ws-hint">在官方 20 表之外维护专属词表；模板里用 <code>{{slot:表名}}</code> 引用。</span></div>
    <div class="fd-ws-row fd-ws-row-2">
      <label class="fd-ws-field"><span class="fd-ws-label">载入已有词表</span>
        <select class="fd-ws-select" data-fd-ws-act="ed:table-load" id="fd_ws_table_load">${options.map((o) => `<option value="${escapeHtml(o.value)}"${String(o.value) === String(d.tableName || '') ? ' selected' : ''}>${escapeHtml(o.label)}</option>`).join('')}</select>
      </label>
      <label class="fd-ws-field"><span class="fd-ws-label">词表名${isOfficial ? '（官方词表：保存将写入官方改写覆盖）' : ''}</span>
        <input class="fd-ws-input" id="fd_ws_f_tableName" type="text" data-fd-f="tableName" value="${escapeHtml(d.tableName || '')}" placeholder="如：茶室暗号" maxlength="40" autocomplete="off" />
      </label>
    </div>
    <label class="fd-ws-field"><span class="fd-ws-label">词条（每行一条，保存后立即生效）</span>
      <textarea class="fd-ws-textarea" id="fd_ws_f_tableWords" data-fd-f="tableWords" rows="5" placeholder="每行一个词条，如：\n把茶盏轻轻推过去\n指节在杯沿停了一拍" maxlength="2400">${escapeHtml(d.tableWords || '')}</textarea>
    </label>
    <div class="fd-ws-btn-row">
      <button type="button" class="fd-btn" data-fd-ws-act="ed:table-save">💾 保存词表</button>
      <button type="button" class="fd-btn" data-fd-ws-act="ed:table-new">＋ 新建词表</button>
      ${isCustom ? `<button type="button" class="fd-btn fd-btn-ghost" data-fd-ws-act="ed:table-delete">🗑 删除自建词表</button>` : ''}
    </div>
    <span class="fd-ws-hint">提示：官方词表可覆盖词条（写入官方改写），也可另起新表名做隔离词表；新建表名不要与官方 20 表重名（重名会按覆盖官方处理）。</span>
  </div>`;
}

// ---------- 表单主体 ----------

function renderKindForm(editor, ctx) {
  const d = editor.draft;
  const kind = editor.kind;
  const { daily, story } = normalizeLexCtx(ctx?.lex);
  switch (kind) {
    case 'dailyModule':
      return [
        `<div class="fd-ws-row fd-ws-row-2">${textField('大类名称', 'name', d.name, { required: true, maxlength: 40, placeholder: '如：深夜茶室' })}${textField('Emoji 图标', 'icon', d.icon, { maxlength: 8, placeholder: '🧰' })}</div>`,
        domainChips(d.domains),
        polarityAudienceRow(d, { any: false }),
        areaField('说明（可选）', 'description', d.description, { rows: 3, maxlength: 200, placeholder: '这个大类的底色、常驻场景或使用边界' }),
        checkField('允许进入安全随机池', 'safeRandom', d.safeRandom, { hint: '关闭后安全模式下不会随机抽到该大类的卡。' }),
        checkField('单人独处也可用', 'allowSolo', d.allowSolo, { hint: '开启后，即使当前是纯单人独处场景，该大类也会参与抽取；默认关闭。' }),
        editor.source === 'official' && editor.mode === 'edit' ? '<div class="fd-ws-note">正在改写官方大类：仅保存覆盖字段到 officialOverrides.daily（键 module:ID），不改动官方词库文件；可用「↩️ 恢复官方原版」清除覆盖。</div>' : '',
      ].join('');
    case 'dailyCard': {
      const mods = allModulesOf(ctx).map((m) => ({ value: m.id, label: `${m.icon || '📇'} ${m.name || m.id}（${m.id}）` }));
      const moduleLocked = editor.mode === 'edit' && editor.source === 'official';
      return [
        moduleLocked
          ? `<div class="fd-ws-field"><span class="fd-ws-label">所属大类</span><div class="fd-ws-readonly">${escapeHtml(mods.find((m) => m.value === d.moduleId)?.label || d.moduleId || '—')} <span class="fd-ws-hint">（官方卡不可迁移；如需换大类请复制到自建）</span></div></div>`
          : selectField('所属日常大类', 'moduleId', d.moduleId, mods, { required: true, hint: '官方 24 类与自建大类均可挂载。' }),
        textField('卡片标题（可选）', 'title', d.title, { maxlength: 80, placeholder: '主事件短标题，如：故意按字面抬杠' }),
        areaField('正文（必填，建议 15–45 字）', 'text', d.text, { rows: 4, required: true, maxlength: 400, placeholder: '写成一件具体、可演的小事，避免抽象影评空话。' }),
        `<div class="fd-ws-row fd-ws-row-3">${selectField('层级', 'level', d.level, LEVEL_OPTIONS)}${textField('强度 1–3', 'intensity', d.intensity, { type: 'number', num: true, min: 1, max: 3, step: 1 })}${textField('情绪标签（可选）', 'mood', d.mood, { maxlength: 40, placeholder: '如：微酸 / 松弛' })}</div>`,
        polarityAudienceRow(d, { any: false }),
        `<div class="fd-ws-row fd-ws-row-2">${textField('子标签（顿号/逗号分隔）', 'subtags', d.subtags, { maxlength: 120, placeholder: '如：口是心非、日常斗嘴' })}${textField('母题（顿号/逗号分隔）', 'motifs', d.motifs, { maxlength: 120, placeholder: '如：试探、偏心' })}</div>`,
      ].join('');
    }
    case 'slot': {
  const tables = rankSlotTables(collectAllSlotTables(ctx?.lex, ctx?.gs).filter((t) => !t._ghost && !t._disabled && t.words.length), { allowSolo: d.allowSolo === true });
      const names = tables.map((t) => t.name);
      const validation = validateTemplateSlots(d.template, names);
      const chips = tables.map((t) => `<button type="button" class="fd-ws-chip-btn${t.source === 'official' ? '' : ' fd-ws-chip-custom'}${t._disabled ? ' fd-ws-chip-off' : ''}${t.soloSafe ? ' fd-ws-chip-solo' : ''}" data-fd-ws-act="ed:insert-slot" data-fd-ws-fv="${escapeHtml(t.name)}" title="${escapeHtml(t.source === 'official' ? '官方词表' : '自建/扩展包词表')} · ${t.words.length} 词${t.soloSafe ? ' · 👤 独处安全' : ''}">${t.soloSafe ? '👤 ' : ''}${escapeHtml(t.name)}<span class="fd-ws-chip-count">${t.words.length}</span></button>`).join('');
      return [
        `<div class="fd-ws-row fd-ws-row-2">${textField('模板名称', 'name', d.name, { required: true, maxlength: 60, placeholder: '如：三段式茶室暗涌' })}<div>${checkField('单人独处也可用', 'allowSolo', d.allowSolo, { hint: '单人场景下只抽允许独处的模板。' })}</div></div>`,
        domainChips(d.domains),
        polarityAudienceRow(d),
        areaField('槽位正文（必填）', 'template', d.template, { rows: 4, required: true, maxlength: 500, placeholder: '例如：{{slot:动作}}，随后{{slot:反转}}，最后{{slot:余韵}}。' }),
        `<div class="fd-ws-field"><span class="fd-ws-label">全部可用词表芯片（官方 20 + 自建 + 扩展包）· 点击在光标处插入${d.allowSolo ? ' · 👤 独处安全词表优先' : ''}</span><div class="fd-ws-chips fd-ws-slot-chips" id="fd_ws_slot_chips">${chips || '<span class="fd-ws-hint">暂无可用词表，请在「填空词库」页签新建。</span>'}</div><div class="fd-ws-slot-validation${validation.ok ? ' is-valid' : ' is-invalid'}" id="fd_ws_slot_validation" role="status" aria-live="polite">${escapeHtml(formatSlotValidationMessage(validation))}</div></div>`,
        `<details class="fd-ws-advanced"><summary>高级选项</summary>${textField('句式风格（可选）', 'sentence', d.sentence, { maxlength: 40, placeholder: '如：因果式 / 递进式' })}</details>`,
      ].join('');
    }
    case 'slotTable': {
      return [
        `<div class="fd-ws-note">这里集中管理官方 20 表与自建隔离词表；保存后立刻热更新到槽位芯片与合并库。</div>`,
        slotTableManagerHtml(editor, ctx),
      ].join('');
    }
    case 'furnace': {
      const groups = Array.isArray(d.groups) ? d.groups : [];
      const { dups } = furnaceDuplicateInfo(d);
      const rowsHtml = [0, 1, 2, 3].map((gi) => {
        const g = groups[gi] || { action: '', image: '' };
        const gDup = splitInlineWords(g.action).some((w) => dups.includes(w)) || splitInlineWords(g.image).some((w) => dups.includes(w));
        return `<div class="fd-ws-furnace-row${gDup ? ' fd-ws-dup-field' : ''}" data-fd-furnace-row="${gi}">
          <div class="fd-ws-furnace-tag">G${gi + 1}</div>
          <label class="fd-ws-field"><span class="fd-ws-label">左栏 · 行动词（每行一个）<span class="fd-ws-hint" data-fd-furnace-count="${gi}.action">${splitInlineWords(g.action).length} 词</span></span><textarea class="fd-ws-textarea" id="${idOf(`groups.${gi}.action`)}" data-fd-f="groups.${gi}.action" rows="3" maxlength="600" placeholder="轻轻敲了敲桌面">${escapeHtml(g.action || '')}</textarea></label>
          <label class="fd-ws-field"><span class="fd-ws-label">右栏 · 意象词（每行一个）<span class="fd-ws-hint" data-fd-furnace-count="${gi}.image">${splitInlineWords(g.image).length} 词</span></span><textarea class="fd-ws-textarea" id="${idOf(`groups.${gi}.image`)}" data-fd-f="groups.${gi}.image" rows="3" maxlength="600" placeholder="像一句没说出口的话">${escapeHtml(g.image || '')}</textarea></label>
        </div>`;
      }).join('');
      const all = furnaceWords(d);
      const dupChips = (list) => list.map((w) => `<span class="fd-ws-word-chip${dups.includes(w) ? ' fd-ws-dup' : ''}">${escapeHtml(w)}</span>`).join('');
      return [
        `<div class="fd-ws-row fd-ws-row-2">${textField('熔炉分组名称', 'name', d.name, { required: true, maxlength: 60, placeholder: '如：茶室微动作' })}<div></div></div>`,
        domainChips(d.domains),
        polarityAudienceRow(d),
        `<div class="fd-ws-furnace-grid">${rowsHtml}</div>`,
        `<div class="fd-ws-furnace-dups" id="fd_ws_furnace_dups">${furnaceDupHtml(d)}</div>`,
        `<div class="fd-ws-field"><span class="fd-ws-label">词条预览（行动词 / 意象词；重复词实时标红）</span><div class="fd-ws-word-preview"><div class="fd-ws-word-col"><span class="fd-ws-hint">行动词 ${all.action.length} 个</span><div class="fd-ws-chips">${dupChips(all.action) || '<span class="fd-ws-hint">（空）</span>'}</div></div><div class="fd-ws-word-col"><span class="fd-ws-hint">意象词 ${all.image.length} 个</span><div class="fd-ws-chips">${dupChips(all.image) || '<span class="fd-ws-hint">（空）</span>'}</div></div></div></div>`,
        `<div class="fd-ws-note">真实结构：4 组左右双栏（G1–G4），左栏行动词、右栏意象词；左右或同栏撞词会在保存时被拦截。</div>`,
      ].join('');
    }
    case 'contrast':
      return [
        textField('标题（可选）', 'title', d.title, { maxlength: 60, placeholder: '如：温柔外壳 × 冷硬内核' }),
        `<div class="fd-ws-row fd-ws-row-2">${textField('外壳 container', 'container', d.container, { required: true, maxlength: 80, placeholder: '表面上呈现的样子' })}${textField('内核 payload', 'payload', d.payload, { required: true, maxlength: 160, placeholder: '底下真正驱动的东西' })}</div>`,
        areaField('触发说明 cue（必填）', 'cue', d.cue, { rows: 3, required: true, maxlength: 220, placeholder: '让外壳与内核同时成立的具体演法。' }),
        multiChips('适用模块（勾选 = 这些模块可抽中；全不选 = 全部模块）', 'tags', d.tags, moduleCheckOptions(ctx)),
        domainChips(d.domains),
        polarityAudienceRow(d),
      ].join('');
    case 'foreshadowing':
      {
        const pol = d.polarity === 'negative' ? 'negative' : d.polarity === 'positive' ? 'positive' : '*';
        const labels = foreshadowingBranchLabels(pol);
        const posBranches = `<div class="fd-ws-row fd-ws-row-2">${areaField(`${labels.warm}（warm）`, 'warm', d.warm, { rows: 2, maxlength: 160, placeholder: '关系升温时如何顺滑回收。' })}${areaField(`${labels.comedic}（comedic）`, 'comedic', d.comedic, { rows: 2, maxlength: 160, placeholder: '轻松氛围下如何歪打正着。' })}</div>
        ${areaField(`${labels.suspense}（suspense）`, 'suspense', d.suspense, { rows: 2, maxlength: 160, placeholder: '紧张氛围下如何把疑点放大。' })}`;
        const negBranches = `<div class="fd-ws-row fd-ws-row-2">${areaField(`${labels.ferment}（ferment）`, 'ferment', d.ferment, { rows: 2, maxlength: 160, placeholder: '负面伏笔在暗处发酵后如何回收。' })}${areaField(`${labels.stalemate}（stalemate）`, 'stalemate', d.stalemate, { rows: 2, maxlength: 160, placeholder: '负面伏笔露馅后如何陷入僵局。' })}</div>
        ${areaField(`${labels.erupt}（erupt）`, 'erupt', d.erupt, { rows: 2, maxlength: 160, placeholder: '负面伏笔被正面引爆后如何回收。' })}`;
        const branchBlock = pol === 'negative'
          ? `<div class="fd-ws-note">⚡ 负面伏笔：三分支标签为「暗涌发酵回收 / 露馅僵局回收 / 正面引爆回收」（键仍为 ferment / stalemate / erupt）。</div>${negBranches}`
          : pol === 'positive'
            ? posBranches
            : `<div class="fd-ws-note">✦ 通用伏笔：可同时填写正/负两套分支；回收时按当前极性选用对应分支。</div>${posBranches}${negBranches}`;
        return [
        `<div class="fd-ws-row fd-ws-row-2">${textField('伏笔名称', 'name', d.name, { required: true, maxlength: 60, placeholder: '如：那封没寄出的信' })}<div></div></div>`,
        polarityAudienceRow(d),
        `<div class="fd-ws-row fd-ws-row-2">${textField('最短延迟（轮）', 'minDelay', d.minDelay, { type: 'number', num: true, min: 0, max: 99, step: 1, hint: '轻埋后至少隔几轮再回收。' })}${textField('最长延迟（轮）', 'maxDelay', d.maxDelay, { type: 'number', num: true, min: 0, max: 99, step: 1, hint: '超过此轮数自动进入回收窗口。' })}</div>`,
        areaField('轻埋前兆（必填）', 'stage1', d.stage1, { rows: 3, required: true, maxlength: 180, placeholder: '埋下时只露出一角的细节或异样。' }),
        areaField('正式落地（必填）', 'stage2', d.stage2, { rows: 3, required: true, maxlength: 180, placeholder: '到期回收时正面兑现的走向。' }),
        branchBlock,
        domainChips(d.domains),
        ].join('');
      }
    case 'negative':
      return [
        `<div class="fd-ws-row fd-ws-row-2">${textField('减法条目标签', 'label', d.label, { required: true, maxlength: 60, placeholder: '如：禁止配角集体降智' })}<div></div></div>`,
        areaField('要避免的套路症状（可选）', 'symptomPrompt', d.symptomPrompt, { rows: 3, maxlength: 200, placeholder: '描述模型容易犯的偷懒写法。' }),
        areaField('硬约束正文（必填）', 'constraintText', d.constraintText, { rows: 3, required: true, maxlength: 220, placeholder: '写具体、可判定的剧情或行为限制；不要写「不超过 N 字」「禁止玩家…」这类会与抢话开关冲突的措辞。' }),
        multiChips('排除模块（这些模块下不应用该减法）', 'excludeModules', d.excludeModules, moduleCheckOptions(ctx)),
        domainChips(d.domains),
        polarityAudienceRow(d),
      ].join('');
    case 'dailyVector':
      return [
        editor.mode === 'edit' && editor.source === 'official'
          ? `<div class="fd-ws-field"><span class="fd-ws-label">镜头维度 ID</span><div class="fd-ws-readonly">${escapeHtml(d.id)} <span class="fd-ws-hint">（官方 18 维镜头；ID 不可改）</span></div></div>`
          : editor.mode === 'edit' ? `<div class="fd-ws-field"><span class="fd-ws-label">镜头维度 ID</span><div class="fd-ws-readonly">${escapeHtml(d.id)}</div></div>` : '<div class="fd-ws-note">新建自建维度会自动分配 F19 起的 ID（官方 18 维为 F01–F18）。</div>',
        textField('维度名称', 'name', d.name, { required: true, maxlength: 60, placeholder: '如：突如其来的旧物' }),
        textField('权重 0–10', 'weight', d.weight, { type: 'number', num: true, min: 0, max: 10, step: 0.5, hint: '权重越高，抽卡与决策评分时越偏向该维度。' }),
        areaField('导向说明 guide', 'guide', d.guide, { rows: 3, maxlength: 200, placeholder: '这个维度希望把剧情往哪个方向带。' }),
        polarityAudienceRow(d),
      ].join('');
    case 'storyTheme': {
      const isCustom = editor.mode === 'create' || editor.source === 'custom';
      const phaseBlocks = P1_P4.map((p) => {
        const meta = PHASE_META.find((x) => x.id === p);
        const count = (editor.item?.phases?.[p] || []).length;
        const countHint = !isCustom && editor.mode === 'edit' ? ` · 现有 ${count} 张` : '';
        return `<div class="fd-ws-phase-block"><div class="fd-ws-phase-head">${phaseBadge(p)}<strong>${escapeHtml(meta.usage)}</strong><span class="fd-ws-hint">目标占比 ${meta.share}${countHint}</span></div>
          <textarea class="fd-ws-textarea" id="${idOf(`phases.${p}`)}" data-fd-f="phases.${p}" rows="3" maxlength="1200" placeholder="每行一张题材卡（该相位 ${p} 的正文）">${escapeHtml(d.phases?.[p] || '')}</textarea></div>`;
      }).join('');
      return [
        `<div class="fd-ws-row fd-ws-row-2">${textField('题材名称', 'name', d.name, { required: true, maxlength: 40, placeholder: '如：雨夜旧书店' })}${textField('Emoji 图标', 'icon', d.icon, { maxlength: 8, placeholder: '📖' })}</div>`,
        domainChips(d.domains),
        `<div class="fd-ws-row fd-ws-row-2">${selectField('故事链烈度', 'intensity', d.intensity, INTENSITY_OPTIONS, { hint: '决定故事链抽中该题材时的整体强度。' })}<div>${checkField('单人独处也可用', 'allowSolo', d.allowSolo, { hint: '单人视角下也可进入该题材。' })}</div></div>`,
        areaField('题材说明', 'description', d.description, { rows: 3, maxlength: 160, placeholder: '一句话说清这个题材的底色、冲突来源与情绪落点。' }),
        `<div class="fd-ws-section-title">P1–P4 相位结构（默认 4 相位：25% / 30% / 25% / 20%）</div>`,
        `<div class="fd-ws-phase-blocks">${phaseBlocks}</div>`,
        isCustom && editor.mode === 'create' ? '<div class="fd-ws-note">新建题材默认带 P1–P4 四个空相位；可先保存，再在「题材卡」板块逐张补充正文。也可直接在相位框里每行写一张卡。</div>' : '',
        isCustom && editor.mode === 'edit' ? '<div class="fd-ws-note">每个相位框「每行一张卡」；保存时按行重建该相位卡组（同文本优先保留原 ID，避免丢失屏蔽/引用）。</div>' : '',
        !isCustom && editor.mode === 'edit' ? '<div class="fd-ws-note">官方题材的相位卡「每行一张」：改动行写入 officialOverrides.storyArc（键 themeCard:ID 覆盖）；新增行保存为挂在该题材下的自建题材卡；清空行=屏蔽该卡（可在题材卡板块恢复）。</div>' : '',
      ].join('');
    }
    case 'storyThemeCard': {
      const themes = allThemesOf(ctx);
      const theme = themes.find((t) => t.id === d.themeId);
      const locked = editor.mode === 'edit';
      const phase = P1_P4.includes(d.phase) ? d.phase : 'P1';
      const counts = P1_P4.map((p) => ({ p, n: (theme?.phases?.[p] || []).length }));
      return [
        locked
          ? `<div class="fd-ws-field"><span class="fd-ws-label">所属题材</span><div class="fd-ws-readonly">${escapeHtml(theme?.name || d.themeId || '—')}（${escapeHtml(d.themeId)}） <span class="fd-ws-hint">（题材卡不可迁移题材；如需换题材请新建）</span></div></div>`
          : selectField('所属题材', 'themeId', d.themeId, themeOptions(ctx), { required: true, hint: '官方 37 题材与自建题材均可挂载。' }),
        `<div class="fd-ws-field"><span class="fd-ws-label">相位（必选 P1–P4；8 字用途说明）<span class="fd-ws-req">*</span></span><div class="fd-ws-phase-picks">${PHASE_META.map((m) => `<button type="button" class="fd-ws-phase-pick fd-ws-phase-${m.id}${phase === m.id ? ' fd-on' : ''}" data-fd-ws-act="ed:set" data-fd-ws-field="phase" data-fd-ws-fv="${m.id}"${locked && phase !== m.id ? ' disabled' : ''}><span class="fd-ws-phase-pick-id">${m.id} · ${m.short} · ${m.share}</span><span class="fd-ws-phase-pick-usage">${escapeHtml(m.usage)}</span></button>`).join('')}</div>${locked ? '<span class="fd-ws-hint">编辑已有题材卡时相位固定（移动相位会改变它在节拍中的位置；请新建到目标相位）。</span>' : ''}</div>`,
        theme ? `<div class="fd-ws-hint">当前题材各相位卡数：${counts.map((c) => `${phaseBadge(c.p)} ${c.n}`).join(' ')}</div>` : '',
        areaField('题材卡正文（必填，建议 15–45 字）', 'text', d.text, { rows: 4, required: true, maxlength: 260, placeholder: '写成能在该相位直接演出来的具体片段。' }),
        editor.source === 'official' && editor.mode === 'edit' ? '<div class="fd-ws-note">正在改写官方题材卡：仅保存正文覆盖到 officialOverrides.storyArc（键 themeCard:ID）；可用「↩️ 恢复官方原版」清除覆盖。</div>' : '',
      ].join('');
    }
    case 'storyDimension':
      return [
        editor.mode === 'edit'
          ? `<div class="fd-ws-field"><span class="fd-ws-label">镜头维度 ID</span><div class="fd-ws-readonly">${escapeHtml(d.id)} <span class="fd-ws-hint">（${editor.source === 'official' ? '官方 14 维 V01–V14；ID 不可改' : '自建维度 V15+'}）</span></div></div>`
          : '<div class="fd-ws-note">新建自建镜头维度会自动分配 V15 起的 ID（官方 14 维为 V01–V14）。</div>',
        textField('镜头维度名称', 'name', d.name, { required: true, maxlength: 60, placeholder: '如：环境声与静默' }),
        `<div class="fd-ws-field"><span class="fd-ws-label">相位亲和（多选，至少 1 个）<span class="fd-ws-req">*</span></span><div class="fd-ws-chips">${PHASE_META.map((m) => { const on = (d.phaseAffinity || []).includes(m.id); return `<label class="fd-ws-check-chip${on ? ' fd-on' : ''}"><input id="${idOf(`phaseAffinity_${m.id}`)}" type="checkbox" data-fd-multi="phaseAffinity" value="${m.id}"${on ? ' checked' : ''} /><span>${m.id} ${m.short} · ${escapeHtml(m.usage)}</span></label>`; }).join('')}</div><span class="fd-ws-hint">亲和相位决定该维度在哪些节拍更容易被抽中。</span></div>`,
        textField('冲突标签（顿号/逗号分隔，可选）', 'conflictTags', d.conflictTags, { maxlength: 120, placeholder: '如：动作密集、多人同场' }),
        editor.mode === 'edit' && editor.item?.vectors?.length ? `<div class="fd-ws-note">该维度现有 ${editor.item.vectors.length} 条镜头词条；在「14维镜头」卡片上可逐条编辑、试演、屏蔽或删除自建词条。</div>` : '',
      ].join('');
    case 'storyVector': {
      const dims = lexDimensions(story);
      const locked = editor.mode === 'edit';
      const dim = dims.find((x) => x.id === d.dimensionId);
      return [
        locked
          ? `<div class="fd-ws-field"><span class="fd-ws-label">所属镜头维度</span><div class="fd-ws-readonly">${escapeHtml(dim ? `${dim.id} ${dim.name || ''}` : d.dimensionId)} <span class="fd-ws-hint">（词条不可跨维度迁移；如需迁移请新建）</span></div></div>`
          : selectField('所属镜头维度', 'dimensionId', d.dimensionId, dimOptions(ctx), { required: true }),
        areaField('镜头词条正文（必填）', 'text', d.text, { rows: 3, required: true, maxlength: 220, placeholder: '一条可被导演总令直接使用的镜头或画面切口。' }),
        editor.mode === 'edit' && editor.source === 'official' ? '<div class="fd-ws-note">正在改写官方镜头词条：仅保存正文覆盖到 officialOverrides.storyArc（键 vector:词条ID）；可用「↩️ 恢复官方原版」清除覆盖。</div>' : '',
        editor.mode === 'edit' && editor.source === 'custom' && d.inlineLocation === 'inline' ? '<div class="fd-ws-note">该词条内联在自建/官方题材相位中，保存时写回其所在题材相位。</div>' : '',
      ].join('');
    }
    case 'skeleton': {
      const beats = Array.isArray(d.beats) ? d.beats : [];
      const dims = lexDimensions(story);
      const beatBlocks = beats.map((b, i) => {
        const ms = (b.vectorAffinity || []).map((id) => `<label class="fd-ws-check-chip fd-ws-chip-sm${(b.vectorAffinity || []).includes(id) ? ' fd-on' : ''}"><input id="${idOf(`beat${i}_va_${id}`)}" type="checkbox" data-fd-multi="beats.${i}.vectorAffinity" value="${id}"${(b.vectorAffinity || []).includes(id) ? ' checked' : ''} /><span>${id}</span></label>`).join('');
        return `<div class="fd-ws-beat" data-fd-beat="${i}">
          <div class="fd-ws-beat-head"><strong>第 ${i + 1} 拍</strong><div class="fd-ws-beat-ops">
            <button type="button" class="fd-btn fd-btn-ghost fd-icon-btn" data-fd-ws-act="ed:move-beat-up" data-fd-ws-fv="${i}"${i === 0 ? ' disabled' : ''} title="上移" aria-label="上移第 ${i + 1} 拍">↑</button>
            <button type="button" class="fd-btn fd-btn-ghost fd-icon-btn" data-fd-ws-act="ed:move-beat-down" data-fd-ws-fv="${i}"${i === beats.length - 1 ? ' disabled' : ''} title="下移" aria-label="下移第 ${i + 1} 拍">↓</button>
            <button type="button" class="fd-btn fd-btn-ghost fd-icon-btn" data-fd-ws-act="ed:remove-beat" data-fd-ws-fv="${i}"${beats.length <= 1 ? ' disabled' : ''} title="删除本拍" aria-label="删除第 ${i + 1} 拍">🗑</button>
          </div></div>
          <div class="fd-ws-row fd-ws-row-3">
            ${textField('节拍标题', `beats.${i}.title`, b.title, { maxlength: 40, required: true, placeholder: '如：起势入局' })}
            ${selectField('相位', `beats.${i}.phase`, b.phase, PHASE_META.map((m) => ({ value: m.id, label: `${m.id} ${m.short} · ${m.usage}` })))}
            ${selectField('洋葱锁', `beats.${i}.onionLockMode`, b.onionLockMode, ONION_OPTIONS)}
          </div>
          ${areaField('强结构任务', `beats.${i}.structuralTask`, b.structuralTask, { rows: 2, required: true, maxlength: 160, placeholder: '这一拍必须完成的剧情任务；写具体、可判定。' })}
          <div class="fd-ws-row fd-ws-row-2">
            <div>${checkField('🎴 暗牌锚点', `beats.${i}.isTwistAnchor`, b.isTwistAnchor === true, { hint: '勾选后，暗牌优先在此拍埋线或翻牌。' })}</div>
            <div class="fd-ws-field"><span class="fd-ws-label">镜头亲和（可选，最多 6 个）</span><div class="fd-ws-chips">${dims.map((dm) => `<label class="fd-ws-check-chip fd-ws-chip-sm${(b.vectorAffinity || []).includes(dm.id) ? ' fd-on' : ''}"><input id="${idOf(`beat${i}_va_${dm.id}`)}" type="checkbox" data-fd-multi="beats.${i}.vectorAffinity" value="${dm.id}"${(b.vectorAffinity || []).includes(dm.id) ? ' checked' : ''} /><span>${dm.id}</span></label>`).join('')}</div></div>
          </div>
        </div>`;
      }).join('');
      return [
        `<div class="fd-ws-row fd-ws-row-2">${textField('骨架名称', 'name', d.name, { required: true, maxlength: 60, placeholder: '如：慢热试探四拍' })}${textField('展示标题（可选）', 'title', d.title, { maxlength: 60, placeholder: '默认同骨架名称' })}</div>`,
        `<div class="fd-ws-row fd-ws-row-2">${textField('节奏概述', 'rhythm', d.rhythm, { maxlength: 160, placeholder: '起势 → 展开 → 拐点 → 余韵' })}${selectField('默认尾声风味', 'defaultEndingTone', d.defaultEndingTone, toneOptions(ctx))}</div>`,
        `<div class="fd-ws-section-title">节拍积木（1–8 拍；支持加拍 / 删除 / 上下移动）</div>`,
        `<div class="fd-ws-beats">${beatBlocks}</div>`,
        `<div class="fd-ws-btn-row"><button type="button" class="fd-btn" data-fd-ws-act="ed:add-beat"${beats.length >= 8 ? ' disabled' : ''}>＋ 加一节</button><span class="fd-ws-hint">共 ${beats.length} 拍（固定拍数 = 节拍数）</span></div>`,
      ].join('');
    }
    case 'blueprint': {
      const themes = allThemesOf(ctx);
      const extras = new Set(d.extraThemeIds || []);
      const extraOptions = themes.filter((t) => t.id !== d.primaryThemeId).map((t) => ({ value: t.id, label: `${t.icon || '📖'} ${t.name}（${t.id}）` }));
      return [
        textField('蓝图名称', 'name', d.name, { required: true, maxlength: 60, placeholder: '如：雨夜重逢三步弧' }),
        `<div class="fd-ws-row fd-ws-row-2">${selectField('骨架', 'skeletonId', d.skeletonId, skeletonOptions(ctx), { required: true, hint: '决定节拍数、相位分布与洋葱锁。' })}${selectField('推荐暗牌生命周期', 'recommendedTwistLifecycle', d.recommendedTwistLifecycle, LIFECYCLE_OPTIONS)}</div>`,
        `<div class="fd-ws-row fd-ws-row-2">${selectField('主材题材（必选）', 'primaryThemeId', d.primaryThemeId, [{ value: '', label: '— 请选择主材题材 —' }].concat(themeOptions(ctx)), { required: true, hint: '蓝图以主材题材的相位卡为主线织牌。' })}${selectField('默认尾声风味', 'defaultEndingTone', d.defaultEndingTone, toneOptions(ctx))}</div>`,
        multiChips('辅材题材（可多选；同场景陪衬/交错）', 'extraThemeIds', d.extraThemeIds, extraOptions, { hint: '辅材题材的卡会以「质感」形式出现，不抢主线。' }),
        `<div class="fd-ws-note">保存后：题材引用顺序为 [主材, ...辅材]；主材题材以 primary:true 写入蓝图的 themes 数组。</div>`,
      ].join('');
    }
    case 'twist': {
      const twoStage = d.lifecycle === 'two_stage';
      return [
        `<div class="fd-ws-row fd-ws-row-2">${textField('暗牌名称', 'name', d.name, { required: true, maxlength: 60, placeholder: '如：旧照片背后的字' })}<div></div></div>`,
        `<div class="fd-ws-row fd-ws-row-3">${selectField('触发时机', 'lifecycle', d.lifecycle, LIFECYCLE_OPTIONS)}${selectField('烈度', 'intensity', d.intensity, INTENSITY_OPTIONS)}<div>${checkField('单人独处也可用', 'allowSolo', d.allowSolo)}</div></div>`,
        twoStage ? '<div class="fd-ws-note fd-ws-note-strong">双阶段埋线：必须同时填写「埋线文案」与「揭示文案」；引擎会先埋后翻。</div>' : `<div class="fd-ws-note">当前为单次触发（${escapeHtml(LIFECYCLE_OPTIONS.find((x) => x.value === d.lifecycle)?.label || d.lifecycle)}）：只填「揭示文案」即可；埋线文案可留空。</div>`,
        `<div class="fd-ws-row fd-ws-row-2">
          <div class="${twoStage ? '' : 'fd-ws-dim'}">${areaField(`🪡 埋线文案${twoStage ? '（必填）' : '（可选）'}`, 'seedCue', d.seedCue, { rows: 3, required: twoStage, maxlength: 220, placeholder: '提前埋下、但不点破的异样细节或伏笔。' })}</div>
          <div>${areaField('🃏 揭示文案（必填）', 'revealCue', d.revealCue, { rows: 3, required: true, maxlength: 220, placeholder: '翻牌时正面揭晓的走向或反转。' })}</div>
        </div>`,
        twoStage ? '' : '<div class="fd-ws-hint">把「触发时机」切到「双阶段埋线」会自动强调埋线 + 揭示双框必填。</div>',
      ].join('');
    }
    case 'endingTone':
      return [
        `<div class="fd-ws-row fd-ws-row-2">${textField('尾声风味名称', 'name', d.name, { required: true, maxlength: 40, placeholder: '如：雨过天晴' })}${textField('Emoji 图标', 'icon', d.icon, { maxlength: 8, placeholder: '🌿' })}</div>`,
        areaField('尾声调提示（必填）', 'cue', d.cue, { rows: 4, required: true, maxlength: 240, placeholder: '终章最后落定时，给导演总令的收束指引。' }),
        editor.mode === 'edit' && editor.source === 'official' ? '<div class="fd-ws-note">正在改写官方尾声风味：仅保存 name/icon/cue 覆盖到 officialOverrides.storyArc（键 endingTone:ID）。</div>' : '',
      ].join('');
    case 'gravityRef':
      return [
        `<div class="fd-ws-row fd-ws-row-2">${textField('分组名 group', 'group', d.group, { maxlength: 30, placeholder: '如：bond / custom' })}${textField('分组显示名 groupName', 'groupName', d.groupName, { maxlength: 40, placeholder: '如：心照不宣' })}</div>`,
        areaField('主轴参考正文（必填）', 'text', d.text, { rows: 3, required: true, maxlength: 200, placeholder: '一条可反复回响的长线底色或关系母题。' }),
      ].join('');
    default:
      return '<div class="fd-ws-note">未知的编辑类型。</div>';
  }
}

function furnaceDupHtml(draft) {
  const { action, image } = furnaceWords(draft);
  const { dups, counts } = furnaceDuplicateInfo(draft);
  if (!dups.length) return `<div class="fd-ws-dup-ok">✅ 暂无重复词（行动词 ${action.length} / 意象词 ${image.length}）</div>`;
  return `<div class="fd-ws-dup-warn">⚠️ 发现重复词 ${dups.length} 个（左右两栏或同栏内撞词，保存前请改掉）：${dups.map((w) => `<span class="fd-ws-word-chip fd-ws-dup" title="出现 ${counts.get(w)} 次">${escapeHtml(w)} ×${counts.get(w)}</span>`).join('')}</div>`;
}

// ---------- 编辑器整体渲染 ----------

export function editorTitle(editor) {
  const label = EDITOR_KIND_LABELS[editor.kind] || '条目';
  if (editor.mode === 'create') return `新建${label}`;
  if (editor.source === 'official') return `改写官方${label}`;
  return `编辑自建${label}`;
}

export function renderWorkshopEditor(editor, ctx) {
  if (!editor || !editor.kind) return '';
  const title = editorTitle(editor);
  const preview = buildDraftPreview(editor, ctx);
  const lint = buildDraftLint(editor, ctx);
  const errors = Array.isArray(editor.errors) && editor.errors.length
    ? `<div class="fd-ws-errors" role="alert">${editor.errors.map((e) => `<div>❌ ${escapeHtml(e)}</div>`).join('')}</div>`
    : '';
  const notice = editor.notice
    ? `<div class="fd-ws-notice">${escapeHtml(editor.notice)}</div>`
    : '';
  const confirmBar = editor.pendingClose
    ? `<div class="fd-ws-confirm" role="alertdialog" aria-label="未保存修改确认">
        <span>有未保存的修改，关闭后会丢失。</span>
        <div class="fd-ws-confirm-actions">
          <button type="button" class="fd-btn fd-btn-ghost" data-fd-ws-act="editor-keep">继续编辑</button>
          <button type="button" class="fd-btn fd-btn-danger" data-fd-ws-act="editor-discard">放弃修改并关闭</button>
        </div>
      </div>`
    : '';
  const deleteConfirm = editor.pendingDeleteConfirm
    ? `<div class="fd-ws-confirm" role="alertdialog" aria-label="删除自建条目确认">
        <span>确定删除这个自建条目？删除后需重新创建。</span>
        <div class="fd-ws-confirm-actions">
          <button type="button" class="fd-btn fd-btn-danger" data-fd-ws-act="editor-delete-confirm">确认删除</button>
          <button type="button" class="fd-btn fd-btn-ghost" data-fd-ws-act="editor-delete-cancel">取消</button>
        </div>
      </div>`
    : '';
  const randomNotes = preview.randomNotes?.length
    ? `<div class="fd-ws-random-notes">🎲 ${preview.randomNotes.map((n) => escapeHtml(n)).join(' · ')}</div>`
    : '';
  return `<div class="fd-ws-editor" role="dialog" aria-modal="true" tabindex="-1" aria-label="${escapeHtml(title)}">
    <div class="fd-ws-editor-head">
      <div class="fd-ws-editor-title-wrap">
        <span class="fd-ws-editor-mode">${editor.mode === 'create' ? '＋ 新建' : (editor.source === 'official' ? '✏️ 改写官方' : '✏️ 编辑自建')}</span>
        <strong class="fd-ws-editor-title">${escapeHtml(title)}</strong>
        <span class="fd-ws-badge${editor.source === 'official' ? ' fd-ws-badge-official' : ' fd-ws-badge-custom'}">${editor.source === 'official' ? '官方' : '自建'}</span>
      </div>
      <div class="fd-ws-editor-head-actions">
        <button type="button" class="fd-btn" data-fd-ws-act="editor-cancel">取消</button>
        <button type="button" class="fd-btn fd-btn-primary" data-fd-ws-act="editor-save" id="fd_ws_editor_save">💾 保存并生效</button>
        <button type="button" class="fd-btn fd-btn-ghost fd-icon-btn" data-fd-ws-act="editor-close" aria-label="关闭编辑器">✕</button>
      </div>
    </div>
    <div class="fd-ws-editor-body">
      <div class="fd-ws-editor-form" id="fd_ws_editor_form">
        ${confirmBar}${deleteConfirm}${errors}${notice}
        ${renderKindForm(editor, ctx)}
      </div>
      <aside class="fd-ws-editor-preview" aria-label="实时总令预览">
        <div class="fd-ws-pv-head">
          <strong>👁 实时模拟总令</strong>
          ${editor.kind === 'slot' ? '<button type="button" class="fd-btn fd-btn-ghost" data-fd-ws-act="ed:reroll-slot">🎲 换一组词</button>' : ''}
          <button type="button" class="fd-btn fd-btn-primary fd-ws-random-btn" data-fd-ws-act="ed:randomize">🎲 随机联调一次</button>
        </div>
        ${editor.kind === 'foreshadowing' ? `<div class="fd-ws-trial-modes" role="group" aria-label="伏笔模拟模式">
          <button type="button" class="fd-ws-mode-btn${(editor.draft.foreshadowMode || 'plant') === 'plant' ? ' fd-on' : ''}" data-fd-ws-act="ed:foreshadow-mode" data-fd-ws-fv="plant" aria-pressed="${(editor.draft.foreshadowMode || 'plant') === 'plant' ? 'true' : 'false'}">🌱 埋笔预览 <small>stage1 · L1 · foreshadowPlanted</small></button>
          <button type="button" class="fd-ws-mode-btn${editor.draft.foreshadowMode === 'recover' ? ' fd-on' : ''}" data-fd-ws-act="ed:foreshadow-mode" data-fd-ws-fv="recover" aria-pressed="${editor.draft.foreshadowMode === 'recover' ? 'true' : 'false'}">🌾 回收预览 <small>trend 分支 · L2 · foreshadow</small></button>
        </div>` : ''}
        ${randomNotes}
        <div class="fd-ws-pv-body" id="fd_ws_editor_preview_body">${renderPreviewHtml(preview)}</div>
        <div class="fd-ws-pv-hint">预览直接套用真实 <code>[Fate &amp; Weave 导演总令]</code> 模板（只读模拟，不改引擎状态）。${editor.random ? ' <button type="button" class="fd-link-btn" data-fd-ws-act="ed:clear-random">清除随机联调</button>' : ''}</div>
        <div class="fd-ws-lint" id="fd_ws_editor_lint">
          <div class="fd-ws-lint-head">🩺 温柔体检 <span class="fd-ws-hint">（空话 / 超长 / 槽位断链 / 减法冲突实时提示，不阻断保存）</span></div>
          <div class="fd-ws-lint-body" id="fd_ws_editor_lint_body">${buildLintHtml(lint)}</div>
        </div>
      </aside>
    </div>
  </div>`;
}

/** 输入防抖后的轻量刷新：只更新预览、体检、熔炉撞词标记，不重建表单（保留焦点/光标）。 */
export function syncEditorLive(root, editor, ctx) {
  if (!root || !editor) return;
  const preview = buildDraftPreview(editor, ctx);
  const lint = buildDraftLint(editor, ctx);
  if (editor.kind === 'slot') {
    const box = root.querySelector?.('#fd_ws_slot_validation');
    if (box) {
      const tables = collectAllSlotTables(ctx?.lex, ctx?.gs).filter((t) => !t._ghost && t.words.length);
      const validation = validateTemplateSlots(editor.draft.template, tables.map((t) => t.name));
      box.textContent = formatSlotValidationMessage(validation);
      box.classList.toggle('is-valid', validation.ok);
      box.classList.toggle('is-invalid', !validation.ok);
    }
  }
  const pv = root.querySelector?.('#fd_ws_editor_preview_body');
  if (pv) pv.innerHTML = renderPreviewHtml(preview);
  const lintBody = root.querySelector?.('#fd_ws_editor_lint_body');
  if (lintBody) lintBody.innerHTML = buildLintHtml(lint);
  if (editor.kind === 'furnace') {
    const dupBox = root.querySelector?.('#fd_ws_furnace_dups');
    if (dupBox) dupBox.innerHTML = furnaceDupHtml(editor.draft);
    const { dups } = furnaceDuplicateInfo(editor.draft);
    const rows = root.querySelectorAll?.('[data-fd-furnace-row]') || [];
    for (const row of rows) {
      const gi = Number(row.getAttribute?.('data-fd-furnace-row') ?? row.dataset?.fdFurnaceRow ?? -1);
      const g = editor.draft.groups?.[gi] || { action: '', image: '' };
      const hasDup = splitInlineWords(g.action).some((w) => dups.includes(w)) || splitInlineWords(g.image).some((w) => dups.includes(w));
      if (row.classList) row.classList.toggle('fd-ws-dup-field', hasDup);
      else row.setAttribute?.('class', `fd-ws-furnace-row${hasDup ? ' fd-ws-dup-field' : ''}`);
    }
    const counters = root.querySelectorAll?.('[data-fd-furnace-count]') || [];
    for (const el of counters) {
      const [gi, side] = String(el.getAttribute?.('data-fd-furnace-count') || '').split('.');
      const g = editor.draft.groups?.[Number(gi)] || {};
      el.textContent = `${splitInlineWords(g[side]).length} 词`;
    }
  }
}

/**
 * Wave 2：右侧滑出编辑抽屉。表单、校验、预览与旧编辑器共用同一套内核，
 * 只替换外壳与头部/底部操作区。
 */
export function renderWorkshopEditorDrawer(editor, ctx, meta = {}) {
  if (!editor || !editor.kind) return '';
  const title = editorTitle(editor);
  const preview = buildDraftPreview(editor, ctx);
  const lint = buildDraftLint(editor, ctx);
  const errors = Array.isArray(editor.errors) && editor.errors.length
    ? `<div class="fd-ws-errors" role="alert">${editor.errors.map((e) => `<div>❌ ${escapeHtml(e)}</div>`).join('')}</div>`
    : '';
  const notice = editor.notice ? `<div class="fd-ws-notice">${escapeHtml(editor.notice)}</div>` : '';
  const saveError = editor.saveError
    ? `<div class="fd-ws-save-error" role="alert"><span>💾 保存失败：${escapeHtml(editor.saveError)}。修改仍留在草稿中，尚未写入磁盘。</span><button type="button" class="fd-btn fd-btn-primary" data-fd-ws-act="editor-save-retry"${editor.saving ? ' disabled' : ''}>重试保存</button></div>`
    : '';
  const confirmBar = editor.pendingClose
    ? `<div class="fd-ws-confirm" role="alertdialog" aria-label="未保存修改确认">
        <span>有未保存的修改，确定离开当前条目？</span>
        <div class="fd-ws-confirm-actions">
          <button type="button" class="fd-btn fd-btn-primary" data-fd-ws-act="editor-save-continue">保存并继续</button>
          <button type="button" class="fd-btn fd-btn-danger" data-fd-ws-act="editor-discard">放弃修改</button>
          <button type="button" class="fd-btn fd-btn-ghost" data-fd-ws-act="editor-keep">留在当前</button>
        </div>
      </div>`
    : '';
  const deleteConfirm = editor.pendingDeleteConfirm
    ? `<div class="fd-ws-confirm" role="alertdialog" aria-label="删除自建条目确认">
        <span>确定删除这个自建条目？删除后需重新创建。</span>
        <div class="fd-ws-confirm-actions">
          <button type="button" class="fd-btn fd-btn-danger" data-fd-ws-act="editor-delete-confirm">确认删除</button>
          <button type="button" class="fd-btn fd-btn-ghost" data-fd-ws-act="editor-delete-cancel">取消</button>
        </div>
      </div>`
    : '';
  const randomNotes = preview.randomNotes?.length
    ? `<div class="fd-ws-random-notes">🎲 ${preview.randomNotes.map((n) => escapeHtml(n)).join(' · ')}</div>`
    : '';
  const total = Number(meta.total) || 0;
  const index = Number.isInteger(meta.index) && meta.index >= 0 ? meta.index : -1;
  const pos = total && index >= 0 ? `${index + 1} / ${total}` : '';
  const hasPrev = meta.hasPrev === true;
  const hasNext = meta.hasNext === true;
  const canCopy = editor.mode === 'edit' && !!editor.item && editor.kind !== 'slotTable';
  return `<aside class="fw-ws-drawer${meta.overlay ? ' fw-ws-drawer-overlay' : ''}${editor.saving ? ' is-saving' : ''}" role="dialog" aria-modal="${meta.overlay ? 'true' : 'false'}" tabindex="-1" aria-label="${escapeHtml(`编辑抽屉：${title}`)}" aria-busy="${editor.saving ? 'true' : 'false'}" data-fd-ws-drawer>
    <div class="fw-ws-drawer-head">
      <div class="fw-ws-drawer-title-wrap">
        <span class="fw-ws-drawer-kicker">${editor.mode === 'create' ? '＋ 新建' : (editor.source === 'official' ? '✏️ 改写官方' : '✏️ 编辑自建')}</span>
        <strong class="fw-ws-drawer-title">${escapeHtml(title)}</strong>
        <span class="fd-ws-badge${editor.source === 'official' ? ' fd-ws-badge-official' : ' fd-ws-badge-custom'}">${editor.source === 'official' ? '官方' : '自建'}</span>
        ${meta.overridden ? '<span class="fd-ws-badge fd-ws-badge-rewritten">已改写</span>' : ''}
      </div>
      <div class="fw-ws-drawer-nav" role="group" aria-label="连续编辑">
        <button type="button" class="fd-icon-btn fw-ws-drawer-step" data-fd-ws-act="editor-prev" aria-label="上一条" title="Alt+↑ 上一条"${hasPrev && !editor.saving ? '' : ' disabled'}>↑</button>
        <span class="fw-ws-drawer-pos" aria-live="polite">${escapeHtml(pos || '— / —')}</span>
        <button type="button" class="fd-icon-btn fw-ws-drawer-step" data-fd-ws-act="editor-next" aria-label="下一条" title="Alt+↓ 下一条"${hasNext && !editor.saving ? '' : ' disabled'}>↓</button>
      </div>
      <div class="fw-ws-drawer-head-actions"${editor.saving ? ' inert' : ''}>
        ${meta.overridden ? '<button type="button" class="fd-btn fd-btn-ghost fw-ws-drawer-restore" data-fd-ws-act="editor-restore" title="还原官方原版">↺ 还原原版</button>' : ''}
        <details class="fw-ws-drawer-more">
          <summary class="fd-icon-btn" aria-label="更多操作" title="更多操作">⋯</summary>
          <div class="fw-ws-drawer-menu" role="menu">
            ${canCopy ? '<button type="button" role="menuitem" class="fd-btn fd-btn-ghost" data-fd-ws-act="editor-copy">✨ 复制为新自建卡</button>' : ''}
            ${editor.mode === 'edit' && editor.kind !== 'slotTable' ? `<button type="button" role="menuitem" class="fd-btn fd-btn-ghost" data-fd-ws-act="editor-toggle">${meta.disabled ? '✓ 启用' : '⊘ 屏蔽'}</button>` : ''}
            ${meta.canDelete ? '<button type="button" role="menuitem" class="fd-btn fd-btn-danger" data-fd-ws-act="editor-delete">🗑️ 删除自建</button>' : ''}
          </div>
        </details>
        <button type="button" class="fd-btn fd-btn-ghost fd-icon-btn fw-ws-drawer-close" data-fd-ws-act="editor-cancel" aria-label="关闭编辑抽屉" title="关闭（Esc）"${editor.saving ? ' disabled' : ''}>✕</button>
      </div>
    </div>
    <div class="fw-ws-drawer-body fd-ws-editor-body"${editor.saving ? ' inert' : ''}>
      <div class="fd-ws-editor-form" id="fd_ws_editor_form">
        ${confirmBar}${deleteConfirm}${saveError}${errors}${notice}
        ${renderKindForm(editor, ctx)}
      </div>
      <aside class="fd-ws-editor-preview" aria-label="实时总令预览">
        <div class="fd-ws-pv-head">
          <strong>👁 实时模拟总令</strong>
          ${editor.kind === 'slot' ? '<button type="button" class="fd-btn fd-btn-ghost" data-fd-ws-act="ed:reroll-slot">🎲 换一组词</button>' : ''}
          <button type="button" class="fd-btn fd-btn-primary fd-ws-random-btn" data-fd-ws-act="ed:randomize">🎲 随机联调一次</button>
        </div>
        ${editor.kind === 'foreshadowing' ? `<div class="fd-ws-trial-modes" role="group" aria-label="伏笔模拟模式">
          <button type="button" class="fd-ws-mode-btn${(editor.draft.foreshadowMode || 'plant') === 'plant' ? ' fd-on' : ''}" data-fd-ws-act="ed:foreshadow-mode" data-fd-ws-fv="plant" aria-pressed="${(editor.draft.foreshadowMode || 'plant') === 'plant' ? 'true' : 'false'}">🌱 埋笔预览</button>
          <button type="button" class="fd-ws-mode-btn${editor.draft.foreshadowMode === 'recover' ? ' fd-on' : ''}" data-fd-ws-act="ed:foreshadow-mode" data-fd-ws-fv="recover" aria-pressed="${editor.draft.foreshadowMode === 'recover' ? 'true' : 'false'}">🌾 回收预览</button>
        </div>` : ''}
        ${randomNotes}
        <div class="fd-ws-pv-body" id="fd_ws_editor_preview_body">${renderPreviewHtml(preview)}</div>
        <div class="fd-ws-pv-hint">只读模拟，不改引擎状态。${editor.random ? ' <button type="button" class="fd-link-btn" data-fd-ws-act="ed:clear-random">清除随机联调</button>' : ''}</div>
        <div class="fd-ws-lint" id="fd_ws_editor_lint">
          <div class="fd-ws-lint-head">🩺 温柔体检 <span class="fd-ws-hint">（实时提示，不阻断保存）</span></div>
          <div class="fd-ws-lint-body" id="fd_ws_editor_lint_body">${buildLintHtml(lint)}</div>
        </div>
      </aside>
    </div>
    <div class="fw-ws-drawer-foot">
      <span class="fw-ws-drawer-hint">Ctrl/Cmd+Enter 保存 · Alt+↑/↓ 切换</span>
      <div class="fw-ws-drawer-foot-actions">
        <button type="button" class="fd-btn" data-fd-ws-act="editor-save" id="fd_ws_editor_save"${editor.saving ? ' disabled' : ''}>${editor.saving ? '保存中…' : '💾 保存'}</button>
        <button type="button" class="fd-btn fd-btn-primary" data-fd-ws-act="editor-save-next"${editor.saving ? ' disabled' : ''}>${editor.saving ? '保存中…' : (hasNext ? '保存并编辑下一条 ⏭' : '保存并完成')}</button>
      </div>
    </div>
  </aside>`;
}
