/**
 * 创意工坊数据模型与纯函数归一化（v1.4.0）。
 *
 * 这里只负责「可持久化的轻量 Overlay」数据结构，不读取任何官方词库 JSON：
 * - packs: FateWeavePack v1（官方词库永远只读，用户新增/改写进 pack 或 officialOverrides）
 * - officialOverrides: { daily: Record<bucket:id, object>, storyArc: Record<bucket:id, object> }
 * - disabledIds: { daily: string[], storyArc: string[] }
 *
 * 所有归一化都必须幂等、可序列化、无异常。
 */
import {
  CUSTOM_DAILY_MODULE_PREFIX,
  CUSTOM_SKELETON_ID_RE,
  CUSTOM_STORY_THEME_PREFIX,
  CUSTOM_TONE_ID_RE,
  CUSTOM_TWIST_ID_RE,
  FATE_WEAVE_PACK_SCHEMA,
  LOCAL_USER_PACK_ID,
  OFFICIAL_TONE_IDS,
  normalizeItemAudience,
  normalizePolarity,
} from '../constants.js';

const ARC_ONION_MODES = Object.freeze(['full', 'half', 'off']);

export const DAILY_PACK_KEYS = Object.freeze([
  'customModules', 'cards', 'slotTables', 'slots', 'furnaces',
  'contrasts', 'foreshadowings', 'negatives', 'vectors',
]);
export const STORY_PACK_KEYS = Object.freeze([
  'customThemes', 'themeCards', 'vectors', 'skeletons',
  'blueprints', 'twists', 'endingTones', 'gravityRefs', 'customSubplots',
]);

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const str = (v, max = 240) => (typeof v === 'string' ? v.slice(0, max) : '');
const asArr = (v) => (Array.isArray(v) ? v : []);
const asStrArr = (v, maxItems = 24, maxLen = 80) => {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const item of v) {
    if (typeof item !== 'string' || !item) continue;
    const s = item.slice(0, maxLen);
    if (!out.includes(s)) out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
};
const asBool = (v, fb = false) => (typeof v === 'boolean' ? v : fb);
const asNum = (v, fb, min, max) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fb;
  return Math.max(min, Math.min(max, n));
};
const asInt = (v, fb, min, max) => Math.floor(asNum(v, fb, min, max));

function normalizeDomains(value) {
  const out = [];
  for (const item of asArr(value)) {
    if (typeof item !== 'string') continue;
    const d = item.trim().toLowerCase().slice(0, 32);
    if (!d || out.includes(d)) continue;
    out.push(d);
    if (out.length >= 16) break;
  }
  return out;
}

function normalizeStringGroups(value) {
  if (!Array.isArray(value)) return [];
  // 官方数据与旧包常用「与词一一对应的扁平分组标签」(['G1','G1','G2'])，运行引擎按索引读它；
  // 也兼容编辑器写出的嵌套分组 ([[words...], [words...]])，展开成同样对齐的扁平标签。
  if (value.length === 0 || value.every((item) => typeof item === 'string')) {
    // 扁平标签必须与词保持 1:1 对齐（允许重复标签），不能去重，否则熔炉分组会错位。
    return value
      .filter((item) => typeof item === 'string' && item)
      .map((item) => item.slice(0, 24))
      .slice(0, 64);
  }
  const out = [];
  for (let gi = 0; gi < value.slice(0, 16).length; gi += 1) {
    const group = value[gi];
    if (!Array.isArray(group)) continue;
    for (const word of asStrArr(group, 32, 24)) {
      if (word) out.push(`G${gi + 1}`);
    }
  }
  return out;
}

function normalizeStoryVectorId(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (/^V(?:0[1-9]|[1-9]\d{1,2})$/.test(trimmed)) return trimmed;
  if (/^V[A-Za-z0-9_-]{1,30}$/.test(trimmed)) return trimmed;
  return '';
}

// ---------- 日常 Overlay ----------

export function normalizeDailyModule(raw, index = 0) {
  if (!isObj(raw)) return null;
  let id = str(raw.id, 40).trim();
  if (!id) return null;
  if (!id.startsWith(CUSTOM_DAILY_MODULE_PREFIX)) {
    id = `${CUSTOM_DAILY_MODULE_PREFIX}${id.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 34)}`;
  }
  const domains = normalizeDomains(raw.domains?.length ? raw.domains : (raw.domain ? [raw.domain] : []));
  return {
    id,
    name: str(raw.name, 40) || `自定义大类 ${index + 1}`,
    icon: str(raw.icon, 8) || '✨',
    color: str(raw.color, 16) || '#8f8fa8',
    domain: domains[0] || 'life',
    domains,
    description: str(raw.description, 160),
    category: 'custom',
    safeRandom: asBool(raw.safeRandom, false),
    allowSolo: asBool(raw.allowSolo, false),
    polarity: normalizePolarity(raw.polarity, 'positive'),
    audience: normalizeItemAudience(raw.audience, 'need_duo'),
    contextReq: asStrArr(raw.contextReq, 8, 32),
    tier: str(raw.tier, 24) || undefined,
  };
}

export function normalizeDailyCard(raw, index = 0) {
  if (!isObj(raw)) return null;
  let id = str(raw.id, 64).trim();
  if (!id) return null;
  const rawLevel = raw.level;
  const level = rawLevel === 2 || rawLevel === 'L2' || rawLevel === '2' ? 'L2'
    : rawLevel === 3 || rawLevel === 'L3' || rawLevel === '3' ? 'L3' : 'L1';
  const intensity = asInt(raw.intensity ?? (level === 'L3' ? 3 : level === 'L2' ? 2 : 1), 1, 1, 3);
  const out = {
    id,
    moduleId: str(raw.moduleId, 40) || `cm_custom_module_${index + 1}`,
    title: str(raw.title, 80) || '未命名卡片',
    text: str(raw.text ?? raw.cue, 400),
    level,
    intensity,
    mood: str(raw.mood, 24) || '轻松',
    subtags: asStrArr(raw.subtags, 12, 32),
    motifs: asStrArr(raw.motifs, 12, 32),
    contextReq: asStrArr(raw.contextReq, 8, 32),
    polarity: normalizePolarity(raw.polarity, '*'),
    audience: normalizeItemAudience(raw.audience, 'need_duo'),
    isCustom: true,
  };
  if (raw.index !== undefined) out.index = asInt(raw.index, 0, 0, 999999);
  if (raw.minTurn !== undefined) out.minTurn = asInt(raw.minTurn, 0, 0, 9999);
  if (raw.tier) out.tier = str(raw.tier, 24);
  return out;
}

export function normalizeDailySlot(raw, index = 0) {
  if (!isObj(raw)) return null;
  const id = str(raw.id, 40).trim() || `tpl_custom_${index + 1}`;
  return {
    id,
    index: asInt(raw.index ?? index + 1, index + 1, 0, 9999),
    name: str(raw.name, 60) || `自定义槽位 ${index + 1}`,
    sentence: str(raw.sentence ?? raw.template ?? raw.text, 200),
    template: str(raw.template ?? raw.sentence ?? raw.text, 200),
    domains: normalizeDomains(raw.domains),
    allowSolo: asBool(raw.allowSolo, false),
    polarity: normalizePolarity(raw.polarity, '*'),
    audience: normalizeItemAudience(raw.audience, 'need_duo'),
  };
}

function normalizeFurnaceEntry(raw, fallbackId) {
  if (!isObj(raw)) return null;
  const action = asStrArr(raw.action, 64, 24);
  const image = asStrArr(raw.image, 64, 24);
  const out = {
    id: str(raw.id, 40) || fallbackId,
    name: str(raw.name, 60),
    action,
    image,
    actionGroups: normalizeStringGroups(raw.actionGroups),
    imageGroups: normalizeStringGroups(raw.imageGroups),
    polarity: normalizePolarity(raw.polarity, '*'),
    audience: normalizeItemAudience(raw.audience, 'need_duo'),
  };
  if (raw.domains !== undefined) out.domains = normalizeDomains(raw.domains);
  return out;
}

export function normalizeDailyPackSection(rawValue) {
  const raw = isObj(rawValue) ? rawValue : {};
  const customModules = [];
  for (let i = 0; i < asArr(raw.customModules).length && customModules.length < 200; i += 1) {
    const m = normalizeDailyModule(raw.customModules[i], i);
    if (!m || customModules.some((x) => x.id === m.id)) continue;
    customModules.push(m);
  }
  const cards = [];
  for (let i = 0; i < asArr(raw.cards).length && cards.length < 5000; i += 1) {
    const c = normalizeDailyCard(raw.cards[i], i);
    if (!c || cards.some((x) => x.id === c.id)) continue;
    cards.push(c);
  }
  const slotTables = {};
  let tableCount = 0;
  if (isObj(raw.slotTables)) {
    for (const [name, list] of Object.entries(raw.slotTables)) {
      if (tableCount >= 160) break;
      const key = str(name, 40).trim();
      if (!key) continue;
      slotTables[key] = asStrArr(list, 120, 48);
      tableCount += 1;
    }
  }
  const slots = asArr(raw.slots).slice(0, 120).map((x, i) => normalizeDailySlot(x, i)).filter(Boolean);
  let furnaces = [];
  if (Array.isArray(raw.furnaces)) {
    furnaces = raw.furnaces.slice(0, 60).map((x, i) => normalizeFurnaceEntry(x, `furnace_custom_${i + 1}`)).filter(Boolean);
  } else if (isObj(raw.furnaces)) {
    furnaces = Object.entries(raw.furnaces).slice(0, 60)
      .map(([id, x]) => normalizeFurnaceEntry({ ...(isObj(x) ? x : {}), id }, id)).filter(Boolean);
  }
  const contrasts = asArr(raw.contrasts).slice(0, 200).map((x, i) => {
    if (!isObj(x)) return null;
    return {
      id: str(x.id, 40) || `dis_custom_${i + 1}`,
      title: str(x.title, 60),
      container: str(x.container, 80),
      payload: str(x.payload, 160),
      cue: str(x.cue, 220),
      tags: asStrArr(x.tags, 12, 24),
      domains: normalizeDomains(x.domains),
      polarity: normalizePolarity(x.polarity, '*'),
      audience: normalizeItemAudience(x.audience, 'need_duo'),
    };
  }).filter(Boolean);
  const foreshadowings = asArr(raw.foreshadowings).slice(0, 200).map((x, i) => {
    if (!isObj(x)) return null;
    const branches = isObj(x.branches) ? x.branches : {};
    const normalizedBranches = {};
    for (const key of ['warm', 'comedic', 'suspense', 'ferment', 'stalemate', 'erupt']) {
      if (typeof branches[key] === 'string') normalizedBranches[key] = str(branches[key], 160);
    }
    const polarity = normalizePolarity(x.polarity, '*');
    // v7.1：负面伏笔三分支（ferment / stalemate / erupt）。旧包只带暖向三分支时，
    // 缺失的负向分支补为空串，保证编辑器与导出结构稳定（不伪造文案）。
    for (const key of ['ferment', 'stalemate', 'erupt']) {
      if (typeof normalizedBranches[key] !== 'string') normalizedBranches[key] = '';
    }
    // 旧自建包只认三分支；缺新负向分支时由 pickForeshadowBranch 回退到可用分支。
    return {
      id: str(x.id, 40) || `seed_custom_${i + 1}`,
      name: str(x.name, 60),
      minDelay: asInt(x.minDelay ?? 1, 1, 0, 99),
      maxDelay: asInt(x.maxDelay ?? 6, 6, 1, 99),
      stage1: str(x.stage1, 180),
      stage2: str(x.stage2, 180),
      branches: normalizedBranches,
      domains: normalizeDomains(x.domains),
      polarity,
      audience: normalizeItemAudience(x.audience, 'need_duo'),
    };
  }).filter(Boolean);
  const negatives = asArr(raw.negatives).slice(0, 200).map((x, i) => {
    if (!isObj(x)) return null;
    return {
      id: str(x.id, 40) || `sub_custom_${i + 1}`,
      label: str(x.label, 60),
      symptomPrompt: str(x.symptomPrompt, 200),
      constraintText: str(x.constraintText, 220),
      excludeModules: asStrArr(x.excludeModules, 24, 40),
      domains: normalizeDomains(x.domains),
      polarity: normalizePolarity(x.polarity, '*'),
      audience: normalizeItemAudience(x.audience, 'need_duo'),
    };
  }).filter(Boolean);
  const vectors = asArr(raw.vectors).slice(0, 200).map((x, i) => {
    if (!isObj(x)) return null;
    const id = str(x.id, 32).trim();
    if (!id || !/^[A-Za-z0-9_-]{1,32}$/.test(id)) return null;
    return {
      id,
      name: str(x.name, 60) || `自定义维度 ${i + 1}`,
      weight: asNum(x.weight, 1, 0, 10),
      guide: str(x.guide, 200),
      polarity: normalizePolarity(x.polarity, '*'),
      audience: normalizeItemAudience(x.audience, 'need_duo'),
    };
  }).filter(Boolean);
  return { customModules, cards, slotTables, slots, furnaces, contrasts, foreshadowings, negatives, vectors };
}

// ---------- 故事链 Overlay ----------

export function normalizeStoryCardLite(raw) {
  if (!isObj(raw)) return null;
  const id = str(raw.id, 64).trim();
  if (!id) return null;
  return {
    id,
    phase: ['P1', 'P2', 'P3', 'P4'].includes(raw.phase) ? raw.phase : 'P1',
    text: str(raw.text, 260),
  };
}

export function normalizeStoryTheme(raw, index = 0) {
  if (!isObj(raw)) return null;
  let id = str(raw.id, 40).trim();
  if (!id) return null;
  if (!id.startsWith(CUSTOM_STORY_THEME_PREFIX)) {
    id = `${CUSTOM_STORY_THEME_PREFIX}${id.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 34)}`;
  }
  const domains = normalizeDomains(raw.domains);
  const phases = {};
  for (const p of ['P1', 'P2', 'P3', 'P4']) {
    const list = [];
    asArr(raw.phases?.[p]).slice(0, 200).forEach((card, i) => {
      const c = normalizeStoryCardLite(card);
      if (!c) return;
      c.phase = p;
      if (!c.id.startsWith(`${id}_P`)) c.id = `${id}_P${p.slice(1)}_${String(i + 1).padStart(3, '0')}`;
      if (!list.some((x) => x.id === c.id)) list.push(c);
    });
    phases[p] = list;
  }
  const count = Object.values(phases).reduce((n, l) => n + l.length, 0);
  return {
    id,
    name: str(raw.name, 40) || `自定义题材 ${index + 1}`,
    family: 'custom',
    familyName: str(raw.familyName, 40) || '自定义题材',
    intensity: ['light', 'tension', 'intense'].includes(raw.intensity) ? raw.intensity : 'light',
    domains,
    allowSolo: asBool(raw.allowSolo, false),
    description: str(raw.description, 160),
    conflictTags: asStrArr(raw.conflictTags, 12, 32),
    soloOnly: raw.soloOnly === true,
    tier: str(raw.tier, 24) || undefined,
    phases,
    count,
  };
}

export function normalizeStoryThemeCard(raw) {
  if (!isObj(raw)) return null;
  const themeId = str(raw.moduleId ?? raw.themeId, 40).trim();
  const id = str(raw.id, 64).trim();
  const text = str(raw.text, 260);
  if (!themeId || !id || !text) return null;
  return {
    id,
    moduleId: themeId,
    phase: ['P1', 'P2', 'P3', 'P4'].includes(raw.phase) ? raw.phase : 'P1',
    text,
  };
}

export function normalizeStoryVectorEntry(raw) {
  if (!isObj(raw)) return null;
  const rawId = str(raw.id, 32).trim();
  if (raw.dimensionId || raw.dimId) {
    const did = normalizeStoryVectorId(str(raw.dimensionId ?? raw.dimId, 32));
    const text = str(raw.text, 220);
    if (!did || !text) return null;
    const itemId = /^[A-Za-z0-9_-]+_\d{3,}$/.test(rawId) ? rawId : `${did}_${String(asInt(raw.index, 1, 1, 9999)).padStart(3, '0')}`;
    return { id: itemId, dimensionId: did, text };
  }
  const dimId = normalizeStoryVectorId(rawId);
  if (!dimId) return null;
  const vectors = [];
  asArr(raw.vectors).slice(0, 160).forEach((v, i) => {
    if (!isObj(v)) return;
    const text = str(v.text, 220);
    if (!text) return;
    const vid = str(v.id, 32) || `${dimId}_${String(i + 1).padStart(3, '0')}`;
    if (!vectors.some((x) => x.id === vid)) vectors.push({ id: vid, text });
  });
  const validPhases = asStrArr(raw.phaseAffinity, 4, 2).filter((p) => ['P1', 'P2', 'P3', 'P4'].includes(p));
  return {
    id: dimId,
    name: str(raw.name, 60) || `自定义镜头维度 ${dimId}`,
    phaseAffinity: validPhases.length ? validPhases : ['P1', 'P2', 'P3', 'P4'],
    conflictTags: asStrArr(raw.conflictTags, 12, 32),
    count: vectors.length,
    vectors,
  };
}

export function normalizeStorySkeleton(raw, index = 0) {
  if (!isObj(raw)) return null;
  let id = str(raw.id, 40).trim() || `sk_custom_${index + 1}`;
  if (!CUSTOM_SKELETON_ID_RE.test(id) && !/^sk-[A-Za-z0-9_]+$/.test(id)) {
    id = `sk_${id.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 34)}`;
  }
  const beats = [];
  asArr(raw.beats).slice(0, 8).forEach((b, i) => {
    if (!isObj(b)) return;
    beats.push({
      beatIndex: i,
      phase: ['P1', 'P2', 'P3', 'P4'].includes(b.phase) ? b.phase : 'P1',
      title: str(b.title, 40) || `节拍 ${i + 1}`,
      structuralTask: str(b.structuralTask, 160),
      vectorAffinity: asArr(b.vectorAffinity).map(normalizeStoryVectorId).filter(Boolean).slice(0, 6),
      onionLockMode: ARC_ONION_MODES.includes(b.onionLockMode) ? b.onionLockMode : 'full',
      isTwistAnchor: b.isTwistAnchor === true,
    });
  });
  const fixed = raw.fixedBeats;
  return {
    id,
    name: str(raw.name, 60) || `自定义骨架 ${index + 1}`,
    title: str(raw.title, 60) || '自定义结构骨架',
    fixedBeats: typeof fixed === 'string' || typeof fixed === 'number' || fixed === null ? (fixed ?? '2-8') : (beats.length || '2-8'),
    rhythm: str(raw.rhythm, 160),
    defaultEndingTone: isAnyToneIdSafe(raw.defaultEndingTone) ? raw.defaultEndingTone : 'return_normal',
    editable: raw.editable !== false,
    beats,
  };
}

function isAnyToneIdSafe(id) {
  return typeof id === 'string' && (OFFICIAL_TONE_IDS.includes(id) || CUSTOM_TONE_ID_RE.test(id));
}

export function normalizeStoryBlueprint(raw, index = 0) {
  if (!isObj(raw)) return null;
  let id = str(raw.id, 40).trim() || `bp_custom_${String(index + 1).padStart(2, '0')}`;
  if (!/^bp_[A-Za-z0-9_]+$/.test(id) && !/^bp\d+$/.test(id)) {
    id = `bp_${id.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 32)}`;
  }
  const themes = asArr(raw.themes).map((t) => {
    if (typeof t === 'string') return { id: t.slice(0, 40), primary: false };
    if (!isObj(t)) return null;
    return { id: str(t.id, 40), primary: t.primary === true };
  }).filter((t) => t && t.id);
  return {
    id,
    name: str(raw.name, 60) || `自定义蓝图 ${index + 1}`,
    skeletonId: str(raw.skeletonId, 40) || 'sk_classic_4',
    themes,
    recommendedTwistLifecycle: ['mid_ambush', 'two_stage', 'finale_encore'].includes(raw.recommendedTwistLifecycle)
      ? raw.recommendedTwistLifecycle : 'mid_ambush',
    defaultEndingTone: isAnyToneIdSafe(raw.defaultEndingTone) ? raw.defaultEndingTone : 'return_normal',
  };
}

export function normalizeStoryTwist(raw, index = 0) {
  if (!isObj(raw)) return null;
  let id = str(raw.id, 40).trim() || `tw_custom_${index + 1}`;
  if (!CUSTOM_TWIST_ID_RE.test(id) && !/^tw_(?:[0-9]|1[0-6])$/.test(id)) {
    id = `tw_${id.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 34)}`;
  }
  return {
    id,
    name: str(raw.name, 60) || `自定义暗牌 ${index + 1}`,
    lifecycle: ['mid_ambush', 'two_stage', 'finale_encore'].includes(raw.lifecycle) ? raw.lifecycle : 'mid_ambush',
    intensity: ['light', 'tension', 'intense'].includes(raw.intensity) ? raw.intensity : 'tension',
    allowSolo: asBool(raw.allowSolo, false),
    seedCue: str(raw.seedCue, 220),
    revealCue: str(raw.revealCue, 220),
  };
}

export function normalizeStoryEndingTone(raw, index = 0) {
  if (!isObj(raw)) return null;
  let id = str(raw.id, 40).trim() || `tone_custom_${index + 1}`;
  if (!OFFICIAL_TONE_IDS.includes(id) && !CUSTOM_TONE_ID_RE.test(id)) {
    id = `tone_${id.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 34)}`;
  }
  return { id, name: str(raw.name, 40) || `自定义尾声 ${index + 1}`, icon: str(raw.icon, 8) || '🎬', cue: str(raw.cue, 200) };
}

export function normalizeStoryGravityRef(raw, index = 0) {
  if (!isObj(raw)) return null;
  const id = str(raw.id, 40).trim() || `g_custom_${index + 1}`;
  const group = str(raw.group, 24) || 'custom';
  return { id, group, groupName: str(raw.groupName, 40) || '自定义参考', text: str(raw.text, 200) };
}

export function normalizeCustomSubplot(raw, index = 0) {
  if (!isObj(raw)) return null;
  const content = typeof raw.content === 'string'
    ? raw.content.replace(/\r\n?/g, '\n').trim().slice(0, 20000)
    : (typeof raw.text === 'string' ? raw.text.replace(/\r\n?/g, '\n').trim().slice(0, 20000) : '');
  if (!content) return null;
  const id = str(raw.id, 48).trim() || `sp_${index + 1}_${Date.now().toString(36)}`;
  const title = str(raw.title, 80).trim() || content.replace(/\s+/g, ' ').slice(0, 18);
  const createdAt = typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt.slice(0, 40) : '';
  return { id, title, content, createdAt };
}

export function normalizeStoryPackSection(rawValue) {
  const raw = isObj(rawValue) ? rawValue : {};
  const customThemes = [];
  asArr(raw.customThemes).forEach((x, i) => {
    if (customThemes.length >= 100) return;
    const t = normalizeStoryTheme(x, i);
    if (t && !customThemes.some((y) => y.id === t.id)) customThemes.push(t);
  });
  const themeCards = [];
  asArr(raw.themeCards).forEach((x) => {
    if (themeCards.length >= 5000) return;
    const c = normalizeStoryThemeCard(x);
    if (c && !themeCards.some((y) => y.id === c.id)) themeCards.push(c);
  });
  const vectors = [];
  asArr(raw.vectors).forEach((x) => {
    if (vectors.length >= 300) return;
    const v = normalizeStoryVectorEntry(x);
    if (v) vectors.push(v);
  });
  const skeletons = [];
  asArr(raw.skeletons).forEach((x, i) => {
    if (skeletons.length >= 80) return;
    const s = normalizeStorySkeleton(x, i);
    if (s && !skeletons.some((y) => y.id === s.id)) skeletons.push(s);
  });
  const blueprints = [];
  asArr(raw.blueprints).forEach((x, i) => {
    if (blueprints.length >= 120) return;
    const b = normalizeStoryBlueprint(x, i);
    if (b && !blueprints.some((y) => y.id === b.id)) blueprints.push(b);
  });
  const twists = [];
  asArr(raw.twists).forEach((x, i) => {
    if (twists.length >= 120) return;
    const t = normalizeStoryTwist(x, i);
    if (t && !twists.some((y) => y.id === t.id)) twists.push(t);
  });
  const endingTones = [];
  asArr(raw.endingTones).forEach((x, i) => {
    if (endingTones.length >= 80) return;
    const t = normalizeStoryEndingTone(x, i);
    if (t && !endingTones.some((y) => y.id === t.id)) endingTones.push(t);
  });
  const gravityRefs = [];
  asArr(raw.gravityRefs).forEach((x, i) => {
    if (gravityRefs.length >= 300) return;
    const g = normalizeStoryGravityRef(x, i);
    if (g) gravityRefs.push(g);
  });
  const customSubplots = [];
  asArr(raw.customSubplots).forEach((x, i) => {
    if (customSubplots.length >= 200) return;
    const sp = normalizeCustomSubplot(x, i);
    if (sp && !customSubplots.some((y) => y.id === sp.id)) customSubplots.push(sp);
  });
  return { customThemes, themeCards, vectors, skeletons, blueprints, twists, endingTones, gravityRefs, customSubplots };
}

// ---------- Pack / Workshop ----------

export function createDefaultLocalPack() {
  return {
    schema: FATE_WEAVE_PACK_SCHEMA,
    packId: LOCAL_USER_PACK_ID,
    name: '我的本地创作',
    version: '1.0.0',
    author: '本地用户',
    description: '在创意工坊中新建的自定义大类、卡片与改写默认保存在这里。',
    enabled: true,
    isBuiltinLocal: true,
    updatedAt: '',
    daily: normalizeDailyPackSection({}),
    storyArc: normalizeStoryPackSection({}),
  };
}

export function normalizeFateWeavePack(raw, fallbackIndex = 0) {
  if (!isObj(raw)) return null;
  const packId = str(raw.packId, 80).trim() || `pack_${fallbackIndex + 1}`;
  const isLocal = raw.isBuiltinLocal === true || packId === LOCAL_USER_PACK_ID;
  return {
    schema: str(raw.schema, 40) || FATE_WEAVE_PACK_SCHEMA,
    packId,
    name: str(raw.name, 60) || (isLocal ? '我的本地创作' : `扩展包 ${fallbackIndex + 1}`),
    version: str(raw.version, 24) || '1.0.0',
    author: str(raw.author, 60),
    description: str(raw.description, 240),
    enabled: raw.enabled !== false,
    isBuiltinLocal: isLocal,
    updatedAt: str(raw.updatedAt, 40),
    daily: normalizeDailyPackSection(raw.daily),
    storyArc: normalizeStoryPackSection(raw.storyArc),
  };
}

export function createDefaultWorkshop() {
  return {
    packs: [createDefaultLocalPack()],
    officialOverrides: { daily: {}, storyArc: {} },
    disabledIds: { daily: [], storyArc: [] },
    legacyMigrated: true,
  };
}

function normalizeOverrideMap(raw) {
  const out = {};
  if (!isObj(raw)) return out;
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (count >= 4000) break;
    if (typeof key !== 'string' || !key || !isObj(value)) continue;
    out[key.slice(0, 120)] = value;
    count += 1;
  }
  return out;
}

function normalizeDisabledIds(raw) {
  const out = [];
  for (const item of asArr(raw)) {
    if (typeof item !== 'string' || !item) continue;
    const id = item.slice(0, 80);
    if (!out.includes(id)) out.push(id);
    if (out.length >= 4000) break;
  }
  return out;
}

/**
 * 归一化 workshop。缺省时创建默认本地包；marker 缺省根据是否存在 packs 判断，
 * 便于 migrateGlobalSettings 在首次升级时识别旧 customCards / blockedCardsGlobal。
 */
export function normalizeWorkshop(value, options = {}) {
  const fallback = options.fallbackWorkshop || createDefaultWorkshop();
  if (!isObj(value)) return fallback;
  const packs = [];
  const seen = new Set();
  asArr(value.packs).forEach((pack, i) => {
    const p = normalizeFateWeavePack(pack, i);
    if (!p) return;
    if (seen.has(p.packId)) return;
    seen.add(p.packId);
    packs.push(p);
  });
  if (!seen.has(LOCAL_USER_PACK_ID)) {
    const base = createDefaultLocalPack();
    const existing = packs.find((p) => p.packId === LOCAL_USER_PACK_ID);
    if (existing) existing.isBuiltinLocal = true;
    else packs.unshift(base);
  }
  for (const p of packs) {
    if (p.packId === LOCAL_USER_PACK_ID) p.isBuiltinLocal = true;
  }
  return {
    packs,
    officialOverrides: {
      daily: normalizeOverrideMap(value.officialOverrides?.daily),
      storyArc: normalizeOverrideMap(value.officialOverrides?.storyArc),
    },
    disabledIds: {
      daily: normalizeDisabledIds(value.disabledIds?.daily),
      storyArc: normalizeDisabledIds(value.disabledIds?.storyArc),
    },
    legacyMigrated: asBool(value.legacyMigrated, false),
  };
}

/**
 * 首次迁移旧版 `customCards` / `blockedCardsGlobal` 到默认本地包与 disabledIds。
 * 旧字段仍保留（供旧 API 与旧测试兼容）；运行时注册表会与 legacy 字段去重合并。
 */
export function migrateLegacyWorkshop(workshopValue, legacy = {}) {
  const hasWorkshop = isObj(workshopValue) && Array.isArray(workshopValue.packs);
  const normalized = normalizeWorkshop(isObj(workshopValue) ? workshopValue : createDefaultWorkshop());
  if (!hasWorkshop) normalized.legacyMigrated = false;
  if (normalized.legacyMigrated) return normalized;
  const local = normalized.packs.find((p) => p.packId === LOCAL_USER_PACK_ID) || normalized.packs[0];
  if (local) {
    const existing = new Set(local.daily.cards.map((c) => c.id));
    asArr(legacy.customCards).forEach((raw, i) => {
      const card = normalizeDailyCard(raw, i);
      if (!card || existing.has(card.id)) return;
      local.daily.cards.push(card);
      existing.add(card.id);
    });
  }
  for (const id of asArr(legacy.blockedCardsGlobal)) {
    if (typeof id !== 'string' || !id) continue;
    if (!normalized.disabledIds.daily.includes(id)) normalized.disabledIds.daily.push(id);
  }
  normalized.legacyMigrated = true;
  return normalized;
}
