export const EXT_KEY = 'fate_director';
export const PROMPT_TAG = 'fate_director_live_cue';

/**
 * 对外展示品牌名。内部存储键、CSS 前缀、DOM id 与 /fd 指令永远不随品牌改名。
 */
export const APP_DISPLAY_NAME = 'Fate & Weave';

/** 故事链出牌节奏：开局 / 大纲 / 工作台共用同一套大白话文案。 */
export const ARC_PACE_COPY = Object.freeze({
  natural: Object.freeze({
    label: '隔轮出牌（日常更活跃）',
    desc: '切入与收口必出牌；中间隔 1 轮出一次故事牌，空轮让日常七轨全开',
  }),
  compact: Object.freeze({
    label: '⚡ 每轮出牌（剧情更紧凑）',
    desc: '每轮都出故事牌密集推进；日常同步退为错频、伏笔与减法混音',
  }),
});

/** 推进提醒快捷档与统一说明（0 = 关闭）。 */
export const ARC_REMIND_QUICK_VALUES = Object.freeze([0, 2, 3, 4, 5]);
export function formatRemindHint(value) {
  const n = Math.max(0, Math.trunc(Number(value) || 0));
  if (n <= 0) return '推进提醒已关闭；仍可在剧本大纲或工作台随时重新开启。';
  return `每 ${n} 轮提醒一次是否推进下一阶段；只计真实推进的新楼层，本层 Swipe / 重roll 不计数。`;
}

/** 新导出文件的默认前缀；旧 fate-director-* schema 文件仍保持可导入。 */
export const EXPORT_FILE_PREFIX = 'fate-weave';

// 6 层通告单齐交火时单块可达 ~360 字：上限放宽到能完整容纳全部层，
// 预算裁剪仍按优先级执行，普通单层轮次长度不变（上限只封顶不撑长）。
export const MAX_CUE_CHARS = 420;
export const MAX_CUE_WITH_DICE_CHARS = 500;
export const MAX_HISTORY_ITEMS = 30;
/** 分支演化伏笔同一时间只允许 1 条处于活动状态。 */
export const MAX_ACTIVE_FORESHADOWING = 1;
/** 导演减法禁令的单条硬上限（短句，绝不限制篇幅）。 */
export const MAX_SUBTRACTION_CHARS = 18;
export const MAX_SNAPSHOT_BYTES = 200;

export const ALLOWED_GENERATION_TYPES = new Set([undefined, '', 'normal', 'swipe', 'regenerate']);
export const BLOCKED_GENERATION_TYPES = new Set(['quiet', 'continue', 'impersonate']);

export const FORBIDDEN_CONTROL_TAGS = [
  '【当前状态信息】',
  '<<<|catgodml|',
  '<summary>',
  '</summary>',
  '<comment>',
  '</comment>',
  '<options>',
  '</options>',
  '<details>',
  '</details>',
  '</think>',
  '<think>',
];

/** v7.1 官方 31 模块（18 正面 + 13 负面）：顺序与数据/UI 分组一致，移除旧 `friction_repair`。 */
export const MODULE_ORDER = [
  // ☀️ 正面 18
  { id: 'life_friction', num: '①', domain: 'life', name: '物理微摩擦与环境落地', short: '微摩擦', icon: '☕', color: '#6b9b8e', safeRandom: true, polarity: 'positive', audience: 'solo_ok', category: 'daily' },
  { id: 'human_quirk', num: '②', domain: 'life', name: '活人毛边与反差破功', short: '活人感', icon: '🎭', color: '#7aa874', safeRandom: true, polarity: 'positive', audience: 'need_duo', category: 'daily' },
  { id: 'slice_vibe', num: '③', domain: 'life', name: '留白治愈与空气滤镜', short: '空气感', icon: '🫧', color: '#76b5c5', safeRandom: true, polarity: 'positive', audience: 'solo_ok', category: 'daily' },
  { id: 'comedy_chaos', num: '④', domain: 'life', name: '荒诞喜剧与脱线整活', short: '喜剧', icon: '🎪', color: '#d4a24c', safeRandom: true, polarity: 'positive', audience: 'need_duo', category: 'daily' },
  { id: 'banter_turn', num: '⑤', domain: 'life', name: '纯对话与闲扯拐点', short: '纯对话', icon: '💬', color: '#c9a227', safeRandom: true, polarity: 'positive', audience: 'need_duo', category: 'daily' },
  { id: 'coop_craft', num: '⑥', domain: 'life', name: '共事协作与技艺切磋', short: '共事', icon: '🛠️', color: '#8f9e6a', safeRandom: true, polarity: 'positive', audience: 'need_duo', category: 'daily' },
  { id: 'romance_sweet', num: '⑦', domain: 'romance', name: '慢热暧昧与纯爱拉扯', short: '慢暧昧', icon: '💕', color: '#d97a96', safeRandom: true, polarity: 'positive', audience: 'need_duo', category: 'emotion' },
  { id: 'edge_tease', num: '⑧', domain: 'romance', name: '极致擦边与临界寸止', short: '擦边', icon: '🔥', color: '#d9843b', safeRandom: false, polarity: 'positive', audience: 'need_duo', category: 'edge_tease', tier: 'edge_tease' },
  { id: 'nsfw_play', num: '⑨', domain: 'romance', name: '亲密实战与感官潮汐', short: '色色', icon: '💋', color: '#b54865', safeRandom: false, polarity: 'positive', audience: 'need_duo', category: 'nsfw_play', tier: 'nsfw_play' },
  { id: 'bond_depth', num: '⑩', domain: 'romance', name: '羁绊深潜与灵魂剖白', short: '走心', icon: '🕯️', color: '#6c85ad', safeRandom: false, polarity: 'positive', audience: 'need_duo', category: 'drama' },
  { id: 'caretaking_vuln', num: '⑪', domain: 'romance', name: '照料依赖与脆弱卸防', short: '照料', icon: '🩹', color: '#d18888', safeRandom: true, polarity: 'positive', audience: 'need_duo', category: 'emotion' },
  { id: 'ensemble_banter', num: '⑫', domain: 'social', name: '群像化学与多边互动', short: '群像', icon: '🥂', color: '#6b96c4', safeRandom: true, polarity: 'positive', audience: 'need_group', category: 'group' },
  { id: 'dilemma_bargain', num: '⑬', domain: 'social', name: '心理博弈与趣味两难', short: '微两难', icon: '⚖️', color: '#8f74ab', safeRandom: false, polarity: 'positive', audience: 'need_duo', category: 'drama' },
  { id: 'jealousy_arena', num: '⑭', domain: 'social', name: '轻甜修罗场与暗流争宠', short: '修罗场', icon: '🦊', color: '#c46a87', safeRandom: false, polarity: 'positive', audience: 'need_group', category: 'group' },
  { id: 'world_alive', num: '⑮', domain: 'world', name: '外部世界与生态呼吸', short: '生态', icon: '🍃', color: '#5fa897', safeRandom: true, polarity: 'positive', audience: 'solo_ok', category: 'daily' },
  { id: 'mystery_hook', num: '⑯', domain: 'world', name: '探索好奇与轻度悬念', short: '轻悬念', icon: '🔍', color: '#7e78b8', safeRandom: false, polarity: 'positive', audience: 'solo_ok', category: 'drama' },
  { id: 'solo_ambient', num: '⑰', domain: 'world', name: '单人独处与独行留白', short: '独处', icon: '🌙', color: '#7d8fa8', safeRandom: true, polarity: 'positive', audience: 'solo_ok', category: 'daily', context_req: ['solo_only'] },
  { id: 'journey_wander', num: '⑱', domain: 'world', name: '旅途迁徙与异境漫游', short: '旅途', icon: '🧳', color: '#6a9ea8', safeRandom: true, polarity: 'positive', audience: 'solo_ok', category: 'daily' },
  // ⚡ 负面 13
  { id: 'life_setback', num: '⑲', domain: 'life', name: '状态烦躁与诸事不顺', short: '不顺', icon: '🪫', color: '#8b7d6b', safeRandom: false, polarity: 'negative', audience: 'solo_ok', category: 'daily' },
  { id: 'emotional_crash', num: '⑳', domain: 'life', name: '情绪低谷与失控溃堤', short: '低谷', icon: '🌧️', color: '#7b7fa3', safeRandom: false, polarity: 'negative', audience: 'solo_ok', category: 'emotion' },
  { id: 'romance_quarrel', num: '㉑', domain: 'romance', name: '恋爱争执与情绪爆发', short: '争执', icon: '💥', color: '#c56b7f', safeRandom: false, polarity: 'negative', audience: 'need_duo', category: 'emotion' },
  { id: 'romance_coldwar', num: '㉒', domain: 'romance', name: '冷战僵持与信任裂痕', short: '冷战', icon: '🧊', color: '#7d8ba8', safeRandom: false, polarity: 'negative', audience: 'need_duo', category: 'emotion' },
  { id: 'high_stakes_arena', num: '㉓', domain: 'romance', name: '高压修罗场与当场逼宫', short: '逼宫', icon: '⚔️', color: '#b34d4d', safeRandom: false, polarity: 'negative', audience: 'need_group', category: 'group' },
  { id: 'obsessive_pull', num: '㉔', domain: 'romance', name: '偏执占有与情感拉扯', short: '偏执', icon: '⛓️', color: '#9b5f8f', safeRandom: false, polarity: 'negative', audience: 'need_duo', category: 'emotion' },
  { id: 'social_rupture', num: '㉕', domain: 'social', name: '立场翻脸与正面冲突', short: '翻脸', icon: '💢', color: '#b06d6d', safeRandom: false, polarity: 'negative', audience: 'need_duo', category: 'drama' },
  { id: 'external_pressure', num: '㉖', domain: 'social', name: '外部审视与处境受限', short: '受迫', icon: '🌐', color: '#8a7890', safeRandom: false, polarity: 'negative', audience: 'need_duo', category: 'drama' },
  { id: 'stranger_clash', num: '㉗', domain: 'social', name: '初遇试探与立场摩擦', short: '初遇', icon: '🤝', color: '#8a8f98', safeRandom: false, polarity: 'negative', audience: 'need_duo', category: 'drama', context_req: ['stranger_low'] },
  { id: 'power_shadow', num: '㉘', domain: 'social', name: '权力位差与暗面牵引', short: '位差', icon: '👑', color: '#a2738f', safeRandom: false, polarity: 'negative', audience: 'need_duo', category: 'drama' },
  { id: 'social_mask', num: '㉙', domain: 'social', name: '社交交涉与公开假面', short: '假面', icon: '🎩', color: '#7f8fb0', safeRandom: false, polarity: 'negative', audience: 'need_group', category: 'group' },
  { id: 'combat_tactic', num: '㉚', domain: 'world', name: '战术交锋与危机博弈', short: '战术', icon: '⚔️', color: '#5b7fa8', safeRandom: false, polarity: 'negative', audience: 'need_duo', category: 'drama' },
  { id: 'crisis_eerie', num: '㉛', domain: 'world', name: '危机求生与诡异惊悚', short: '惊悚', icon: '👁️', color: '#8a6f5e', safeRandom: false, polarity: 'negative', audience: 'solo_ok', category: 'drama' },
];

export const MODULE_BY_ID = Object.freeze(Object.fromEntries(MODULE_ORDER.map((m) => [m.id, m])));
/** 官方负面 8 个强风格模块（旧存档迁移补齐默认权重为 off）。 */
export const V71_STRONG_NEGATIVE_MODULE_IDS = Object.freeze([
  'high_stakes_arena', 'obsessive_pull', 'external_pressure', 'stranger_clash',
  'power_shadow', 'social_mask', 'combat_tactic', 'crisis_eerie',
]);
/** 官方负面 5 个通用模块（开箱默认 x1）。 */
export const V71_CORE_NEGATIVE_MODULE_IDS = Object.freeze([
  'life_setback', 'emotional_crash', 'romance_quarrel', 'romance_coldwar', 'social_rupture',
]);

/** 4 大 UI 分组（4×6 矩阵）：与词库文档「分组与域绑定」表严格一致。 */
export const MODULE_DOMAIN_GROUPS = Object.freeze([
  { domain: 'life', title: '🌿 日常与共处' },
  { domain: 'romance', title: '💗 情感与亲密' },
  { domain: 'social', title: '🎭 关系与博弈' },
  { domain: 'world', title: '🧭 世界与危机' },
]);

/** 单个域的全部模块（顺序沿用 MODULE_ORDER）。 */
export function modulesOfDomain(domain) {
  return MODULE_ORDER.filter((m) => m.domain === domain);
}

export const DEFAULT_SAFE_RANDOM_POOL = MODULE_ORDER.filter((m) => m.safeRandom).map((m) => m.id);

/**
 * 日常玩法 7 轨元数据（唯一真源）：面板、工作台、顶栏、悬浮条、X-Ray 全部读它。
 * rate 为默认独立概率（0..1）：总阀命中后每轨各自独立掷点，同轮可多轨叠加。
 * 顺序即「导演通告单」的渲染优先级：主题卡 → 填空造句 → 错频反差 → 灵感碰撞 → 分支伏笔 → 叙事镜头 → 导演减法。
 */
export const DAILY_TRACKS = Object.freeze([
  {
    key: 'cards',
    icon: '🃏',
    name: '主题卡',
    sub: '按题材抽一条写好的小事',
    rate: 1,
    rateLabel: '独立概率',
    sample: '示例：把对方随口一句故意按字面曲解抬杠',
  },
  {
    key: 'slots',
    icon: '🧩',
    name: '填空造句',
    sub: '现拼「起因→转折→余韵」骨架',
    rate: 0.30,
    rateLabel: '独立概率',
    sample: '示例：提起旧事 → 语气突然卡壳 → 顺手岔开话题',
  },
  {
    key: 'furnace',
    icon: '🔥',
    name: '灵感碰撞',
    sub: '丢两个反差词让 AI 自由发挥',
    rate: 0.30,
    rateLabel: '独立概率',
    sample: '示例：一本正经 × 莫名心虚（融入神态或措辞）',
  },
  {
    key: 'contrast',
    icon: '⚡',
    name: '错频反差',
    sub: '突然制造画风反差打破平淡',
    rate: 0.15,
    rateLabel: '独立概率',
    sample: '示例：用极严肃的架势，较真一件极幼稚的小事',
  },
  {
    key: 'foreshadowing',
    icon: '🔮',
    name: '分支伏笔',
    sub: '埋个细节，隔 3~6 轮再接回',
    funnelSub: '无在途伏笔时，顺手埋下跨轮细节的独立概率',
    rate: 0.30,
    rateLabel: '埋笔概率',
    sample: '示例：轻埋「视线多停半秒」→ 4轮后揭晓早注意到了',
  },
  {
    key: 'vectors',
    icon: '🎚️',
    name: '叙事镜头',
    sub: '从 18 维视角里抽一条运镜',
    rate: 0.50,
    rateLabel: '触发概率',
    sample: '示例：叙事镜头（角色内在起意）：先拍对方的手，再拍表情',
  },
  {
    key: 'negativeConstraints',
    icon: '✂️',
    name: '导演减法',
    sub: '给 AI 立规矩，治说教与圆场',
    funnelSub: '日常出手时，额外附带 1 条反套路禁令的独立概率',
    rate: 0.30,
    rateLabel: '独立概率',
    sample: '示例：本轮禁止用旁白解释心理，只靠动作透出',
  },
]);

export const DAILY_TRACK_KEYS = Object.freeze(DAILY_TRACKS.map((t) => t.key));

export const DAILY_TRACK_BY_KEY = Object.freeze(
  Object.fromEntries(DAILY_TRACKS.map((t) => [t.key, t])),
);

/**
 * 7 板块统一命名与归属（唯一真源）：工坊 L2、映射条、微面板、工作台、检视器全部引用。
 * group 为职能组；injection 为本板块提示词落点；switchKey 为控制开关：
 * 六个日常子模块用自己的 key，叙事镜头用独立开关 dailyVectorEnabled。
 */
export const DAILY_SECTION_META = Object.freeze([
  { trackKey: 'cards', sectionId: 'modules', icon: '🃏', name: '主题卡', group: '主火花', groupKey: 'spark', injection: '【本轮日常火花】', switchKey: 'cards' },
  { trackKey: 'slots', sectionId: 'slots', icon: '🧩', name: '填空造句', group: '主火花', groupKey: 'spark', injection: '【本轮日常火花】', switchKey: 'slots' },
  { trackKey: 'furnace', sectionId: 'furnace', icon: '🔥', name: '灵感碰撞', group: '主火花', groupKey: 'spark', injection: '【本轮日常火花】', switchKey: 'furnace' },
  { trackKey: 'contrast', sectionId: 'contrast', icon: '⚡', name: '错频反差', group: '加料催化', groupKey: 'catalyst', injection: '【日常协同催化】', switchKey: 'contrast' },
  { trackKey: 'foreshadowing', sectionId: 'foreshadowing', icon: '🔮', name: '分支伏笔', group: '加料催化', groupKey: 'catalyst', injection: '【本轮日常火花】', switchKey: 'foreshadowing' },
  { trackKey: 'vectors', sectionId: 'vector', icon: '🎚️', name: '叙事镜头', group: '运镜与护栏', groupKey: 'guardrail', injection: '【本轮日常火花】', switchKey: 'dailyVectorEnabled' },
  { trackKey: 'negativeConstraints', sectionId: 'negative', icon: '✂️', name: '导演减法', group: '运镜与护栏', groupKey: 'guardrail', injection: '【导演守则】', switchKey: 'negativeConstraints' },
]);

export const DAILY_SECTION_META_BY_TRACK = Object.freeze(
  Object.fromEntries(DAILY_SECTION_META.map((m) => [m.trackKey, m])),
);

/** 7 轨默认独立概率表（总阀命中后各自掷点；叙事镜头的概率来自 dailyVectorChance）。 */
export const DEFAULT_DAILY_MODULE_RATES = Object.freeze(
  Object.fromEntries(DAILY_TRACKS.filter((t) => t.key !== 'vectors').map((t) => [t.key, t.rate])),
);

/** 题材安全锁的默认锁单：等价于旧版 R18 硬锁（擦边 + 色色）。 */
export const DEFAULT_LOCKED_MODULE_IDS = Object.freeze(['edge_tease', 'nsfw_play']);

/** v7.1 三档人数门控：日常所有板块共用。 */
export const DAILY_AUDIENCE_MODES = Object.freeze(['solo', 'duo', 'group']);
export const DAILY_ITEM_AUDIENCES = Object.freeze(['solo_ok', 'need_duo', 'need_group']);

export function normalizeAudienceMode(value, fallback = 'duo') {
  return DAILY_AUDIENCE_MODES.includes(value) ? value : fallback;
}

export function normalizeItemAudience(value, fallback = 'need_duo') {
  return DAILY_ITEM_AUDIENCES.includes(value) ? value : fallback;
}

/** v7.1 极性：positive / negative；旧条目缺省用 `*` 表示两种极性都可用。 */
export const DAILY_POLARITIES = Object.freeze(['positive', 'negative']);
export const DAILY_ITEM_POLARITIES = Object.freeze(['positive', 'negative', '*']);

export function normalizePolarity(value, fallback = '*') {
  return DAILY_ITEM_POLARITIES.includes(value) ? value : fallback;
}

/** 某条目极性是否允许在当前已锁定的 turnPolarity 下被抽中。 */
export function isPolarityAllowed(itemPolarity, turnPolarity) {
  const item = normalizePolarity(itemPolarity, '*');
  if (item === '*') return true;
  const turn = normalizePolarity(turnPolarity, '*');
  return turn === '*' ? true : item === turn;
}

/**
 * 当前在场人数档位是否允许某个日常条目。
 * solo 只放 solo_ok；duo 放 solo_ok + need_duo；group 全放。
 */
export function isAudienceAllowed(itemAudience, chatAudienceMode) {
  const mode = normalizeAudienceMode(chatAudienceMode, 'duo');
  const audience = normalizeItemAudience(itemAudience, 'need_duo');
  if (mode === 'solo') return audience === 'solo_ok';
  if (mode === 'duo') return audience !== 'need_group';
  return true;
}

/**
 * solo 独处时，模板词表不得带出第二人或群体指涉。
 *
 * 源文档与 data 词表仍按 SSOT 无损保留；仅在 solo 运行时投影过滤，
 * 避免把「同伴」「众人」等需要额外角色配合的措辞抽进单人场景。
 * 一对一对话里的「对方 / 彼此 / 双方 / 两人」属于合法双人语汇，不在此列。
 */
export const SOLO_MULTI_PERSON_MARKERS = Object.freeze([
  '同伴', '众人', '旁人', '大家', '大伙', '他们', '她们',
  '多人', '三人', '你俩', '所有人', '别人', '他人',
  '熟人', '路人',
]);

export function getSoloSafeBankEntries(entries) {
  if (!Array.isArray(entries)) return [];
  return entries.filter((entry) => {
    const text = String(entry ?? '');
    return !SOLO_MULTI_PERSON_MARKERS.some((marker) => text.includes(marker));
  });
}

/**
 * 某题材此刻是否被题材安全锁屏蔽（纯读，绝不改写任何状态）。
 *
 * @param {{moduleLockEnabled?: boolean, lockedModuleIds?: string[]}} globalSettings
 * @param {string} moduleId
 * @returns {boolean}
 */
export function isModuleLocked(globalSettings, moduleId) {
  if (globalSettings?.moduleLockEnabled === false) return false;
  const list = globalSettings?.lockedModuleIds;
  return Array.isArray(list) && list.includes(moduleId);
}

export const THEMES = [
  { id: 'native', name: '原生融合', desc: '100% 继承 SillyTavern 当前主题配色' },
  { id: 'modern', name: '现代极简', desc: '1px 细描边、8px 圆角、利落层级' },
  { id: 'j-modern', name: '日系现代', desc: '柔和胶囊、低饱和莫兰迪淡彩与轻盈投影' },
  { id: 'washi', name: '日系和纸', desc: '宣纸/深墨靛底色、纤细虚线与朱印微徽章' },
];

export const L2_POSITIONS = [
  { id: 'header', name: '消息顶栏（默认）' },
  { id: 'dot', name: '微尘圆点' },
  { id: 'footer', name: '消息底栏' },
  { id: 'silent', name: '完全静默' },
];

export function createDefaultBlocks() {
  const blocks = {};
  for (const m of MODULE_ORDER) {
    blocks[m.id] = 'off';
  }
  blocks.life_friction = 'x1';
  blocks.human_quirk = 'x1';
  blocks.world_alive = 'x1';
  blocks.slice_vibe = 'x1';
  blocks.coop_craft = 'x1';
  // v7.1：5 个通用负面模块默认 x1；8 个强风格负面模块保持关闭，由预设或用户按需开启。
  for (const id of V71_CORE_NEGATIVE_MODULE_IDS) blocks[id] = 'x1';
  return blocks;
}

// ---------- 创意工坊自定义 ID 与 FateWeavePack v1 约定 ----------
// 官方 ID 保持原格式（M01..M37 / V01..V14），自定义资产使用不冲突的前缀，
// 这样解析器/旧存档迁移都能一眼区分，同时官方词库本身继续保持只读。
export const FATE_WEAVE_PACK_SCHEMA = 'fate_weave_pack_v1';
export const LOCAL_USER_PACK_ID = 'local_user_pack';
export const CUSTOM_DAILY_MODULE_PREFIX = 'cm_';
export const CUSTOM_STORY_THEME_PREFIX = 'XM_';
export const CUSTOM_STORY_VECTOR_MAX = 99;
export const CUSTOM_STORY_THEME_ID_RE = /^XM_[A-Za-z0-9_]{1,37}$/;
export const CUSTOM_STORY_CARD_ID_RE = /^XM_[A-Za-z0-9_]{1,29}_P[1-4]_\d{3}$/;
export const CUSTOM_STORY_VECTOR_ID_RE = /^V(?:0[1-9]|[1-9]\d)$/;
export const CUSTOM_DAILY_MODULE_ID_RE = /^cm_[A-Za-z0-9_]{1,37}$/;
export const CUSTOM_TWIST_ID_RE = /^tw_[A-Za-z0-9_]{1,37}$/;
export const CUSTOM_TONE_ID_RE = /^tone_[A-Za-z0-9_]{1,37}$/;
export const CUSTOM_SKELETON_ID_RE = /^sk_[A-Za-z0-9_]{1,37}$/;
export const OFFICIAL_TONE_IDS = Object.freeze(['return_normal', 'open_hook', 'with_cost', 'aftershock']);

export function isCustomDailyModuleId(id) {
  return typeof id === 'string' && CUSTOM_DAILY_MODULE_ID_RE.test(id);
}
export function isCustomStoryThemeId(id) {
  return typeof id === 'string' && CUSTOM_STORY_THEME_ID_RE.test(id);
}
export function isCustomStoryCardId(id) {
  return typeof id === 'string' && CUSTOM_STORY_CARD_ID_RE.test(id);
}
/** 官方或自定义故事链题材 ID（不检查是否存在于当前合并词库，存在性由 validateArcSetup 判断）。 */
export function isAnyStoryThemeId(id) {
  return typeof id === 'string' && (/^M\d{2}$/.test(id) || isCustomStoryThemeId(id));
}
export function isAnyStoryVectorId(id) {
  return typeof id === 'string' && (/^V(?:0[1-9]|1[0-4])$/.test(id) || CUSTOM_STORY_VECTOR_ID_RE.test(id));
}
export function isAnyTwistId(id) {
  return typeof id === 'string' && (/^tw_(?:[0-9]|1[0-6])$/.test(id) || CUSTOM_TWIST_ID_RE.test(id));
}
export function isAnyToneId(id) {
  return typeof id === 'string' && (OFFICIAL_TONE_IDS.includes(id) || CUSTOM_TONE_ID_RE.test(id));
}
export function isCustomToneId(id) {
  return typeof id === 'string' && CUSTOM_TONE_ID_RE.test(id);
}
export function isAnySkeletonId(id) {
  return typeof id === 'string' && /^(?:sk_[A-Za-z0-9_]{1,37}|sk-[A-Za-z0-9_]{1,37})$/.test(id);
}
