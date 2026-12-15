export const EXT_KEY = 'fate_director';
export const PROMPT_TAG = 'fate_director_live_cue';

/**
 * 对外展示品牌名。内部存储键、CSS 前缀、DOM id 与 /fd 指令永远不随品牌改名。
 */
export const APP_DISPLAY_NAME = 'Fate & Weave';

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

export const MODULE_ORDER = [
  { id: 'life_friction', num: '①', domain: 'life', name: '物理微摩擦与环境落地', short: '微摩擦', icon: '☕', color: '#6b9b8e', safeRandom: true },
  { id: 'human_quirk', num: '②', domain: 'life', name: '活人毛边与反差破功', short: '活人感', icon: '🎭', color: '#7aa874', safeRandom: true },
  { id: 'romance_sweet', num: '③', domain: 'romance', name: '慢热暧昧与纯爱拉扯', short: '慢暧昧', icon: '💕', color: '#d97a96', safeRandom: true, context_req: ['affinity_mid'] },
  { id: 'ensemble_banter', num: '④', domain: 'social', name: '群像化学与多边互动', short: '群像', icon: '🥂', color: '#6b96c4', safeRandom: true, context_req: ['multi_npc'] },
  { id: 'world_alive', num: '⑤', domain: 'world', name: '外部世界与生态呼吸', short: '生态', icon: '🍃', color: '#5fa897', safeRandom: true },
  { id: 'mystery_hook', num: '⑥', domain: 'world', name: '探索好奇与轻度悬念', short: '轻悬念', icon: '🔍', color: '#7e78b8', safeRandom: false },
  { id: 'dilemma_bargain', num: '⑦', domain: 'social', name: '心理博弈与趣味两难', short: '微两难', icon: '⚖️', color: '#8f74ab', safeRandom: false },
  { id: 'slice_vibe', num: '⑧', domain: 'life', name: '留白治愈与空气滤镜', short: '空气感', icon: '🫧', color: '#76b5c5', safeRandom: true },
  { id: 'edge_tease', num: '⑨', domain: 'romance', name: '极致擦边与临界寸止', short: '擦边', icon: '🔥', color: '#d9843b', safeRandom: false, tier: 'edge_tease' },
  { id: 'nsfw_play', num: '⑩', domain: 'romance', name: '亲密实战与感官潮汐', short: '色色', icon: '💋', color: '#b54865', safeRandom: false, tier: 'nsfw_play' },
  { id: 'bond_depth', num: '⑪', domain: 'romance', name: '羁绊深潜与灵魂剖白', short: '走心', icon: '🕯️', color: '#6c85ad', safeRandom: false },
  { id: 'comedy_chaos', num: '⑫', domain: 'life', name: '荒诞喜剧与脱线整活', short: '喜剧', icon: '🎪', color: '#d4a24c', safeRandom: true },
  { id: 'caretaking_vuln', num: '⑬', domain: 'romance', name: '照料依赖与脆弱卸防', short: '照料', icon: '🩹', color: '#d18888', safeRandom: true },
  { id: 'jealousy_arena', num: '⑭', domain: 'social', name: '暗流修罗场与体面较劲', short: '修罗场', icon: '🦊', color: '#c46a87', safeRandom: false, context_req: ['multi_npc'] },
  { id: 'combat_tactic', num: '⑮', domain: 'world', name: '战术交锋与危机博弈', short: '战术', icon: '⚔️', color: '#5b7fa8', safeRandom: false },
  { id: 'stranger_clash', num: '⑯', domain: 'social', name: '初遇试探与立场摩擦', short: '初遇', icon: '🤝', color: '#8a8f98', safeRandom: false, context_req: ['stranger_low'] },
  { id: 'solo_ambient', num: '⑰', domain: 'world', name: '单人独处与独行留白', short: '独处', icon: '🌙', color: '#7d8fa8', safeRandom: true, context_req: ['solo_only'] },
  { id: 'banter_turn', num: '⑱', domain: 'life', name: '纯对话与闲扯拐点', short: '纯对话', icon: '💬', color: '#c9a227', safeRandom: true },
  // v6.0 新增 6 模块（19–24）。
  { id: 'coop_craft', num: '⑲', domain: 'life', name: '共事协作与师徒切磋', short: '共事', icon: '🛠️', color: '#8f9e6a', safeRandom: true },
  { id: 'journey_wander', num: '⑳', domain: 'world', name: '旅途迁徙与异境漫游', short: '旅途', icon: '🧳', color: '#6a9ea8', safeRandom: true },
  { id: 'power_shadow', num: '㉑', domain: 'social', name: '权力位差与暗面牵引', short: '位差', icon: '👑', color: '#a2738f', safeRandom: false },
  { id: 'friction_repair', num: '㉒', domain: 'romance', name: '真实摩擦与裂痕修复', short: '修复', icon: '💔', color: '#c47a86', safeRandom: false },
  { id: 'social_mask', num: '㉓', domain: 'social', name: '社交交涉与公开假面', short: '假面', icon: '🎩', color: '#7f8fb0', safeRandom: false },
  { id: 'crisis_eerie', num: '㉔', domain: 'world', name: '危机求生与诡异惊悚', short: '惊悚', icon: '👁️', color: '#8a6f5e', safeRandom: false },
];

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
 * 日常玩法 6 轨元数据（唯一真源）：面板、工作台、顶栏、悬浮条、X-Ray 全部读它。
 * rate 为默认概率（0..1）：核心 4 轨仅作旧档兼容的默认权重来源，层 3 两项仍是独立概率。
 * layer 决定它属于第 2 层（4 选 1 主玩法配比）还是第 3 层（独立附加机制）。
 * 顺序即「导演通告单」的渲染优先级：主事件 → 节奏参考 → 气氛反差 → 灵感佐料 → 伏笔暗线 → 写法硬约束。
 */
export const DAILY_TRACKS = Object.freeze([
  {
    key: 'cards',
    layer: 'core',
    color: '#6b96c4',
    icon: '🃏',
    name: '现成事件卡',
    sub: '按题材抽一条写好的小事',
    rate: 1,
    rateLabel: '权重',
    sample: '示例：把对方随口一句故意按字面曲解抬杠',
  },
  {
    key: 'slots',
    layer: 'core',
    color: '#5fa897',
    icon: '🧩',
    name: '三段拼剧情',
    sub: '现拼「起因→转折→余韵」骨架',
    rate: 0.30,
    rateLabel: '权重',
    sample: '示例：提起旧事 → 语气突然卡壳 → 顺手岔开话题',
  },
  {
    key: 'furnace',
    layer: 'core',
    color: '#d9843b',
    icon: '🔥',
    name: '双词给灵感',
    sub: '丢两个反差词让 AI 自由发挥',
    rate: 0.35,
    rateLabel: '权重',
    sample: '示例：一本正经 × 莫名心虚（融入神态或措辞）',
  },
  {
    key: 'contrast',
    layer: 'core',
    color: '#7e78b8',
    icon: '⚡',
    name: '气氛反差',
    sub: '突然制造画风反差打破平淡',
    rate: 0.15,
    rateLabel: '权重',
    sample: '示例：用极严肃的架势，较真一件极幼稚的小事',
  },
  {
    key: 'foreshadowing',
    layer: 'independent',
    icon: '🔮',
    name: '跨轮伏笔',
    sub: '埋个细节，隔 3~6 轮再接回',
    funnelSub: '无在途伏笔时，顺手埋下跨轮细节的独立概率',
    rate: 0.25,
    rateLabel: '埋笔概率',
    sample: '示例：轻埋「视线多停半秒」→ 4轮后揭晓早注意到了',
  },
  {
    key: 'negativeConstraints',
    layer: 'independent',
    icon: '✂️',
    name: '防套路禁令',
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

/** 第 2 层主玩法配比：4 选 1 互斥抽选的默认权重（整数 0..100，相对比例）。 */
export const DAILY_CORE_TRACK_KEYS = Object.freeze(['cards', 'slots', 'furnace', 'contrast']);

/** 第 3 层独立增强：各自独立判定，不参与 4 选 1 配比。 */
export const DAILY_INDEPENDENT_TRACK_KEYS = Object.freeze(['foreshadowing', 'negativeConstraints']);

export const DEFAULT_DAILY_TRACK_WEIGHTS = Object.freeze({
  cards: 55,
  slots: 18,
  furnace: 17,
  contrast: 10,
});

/** 6 轨默认概率表（核心 4 项仅作旧档迁移来源；层 3 两项是真实独立概率）。 */
export const DEFAULT_DAILY_MODULE_RATES = Object.freeze(
  Object.fromEntries(DAILY_TRACKS.map((t) => [t.key, t.rate])),
);

/** 题材安全锁的默认锁单：等价于旧版 R18 硬锁（擦边 + 色色）。 */
export const DEFAULT_LOCKED_MODULE_IDS = Object.freeze(['edge_tease', 'nsfw_play']);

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
  // v6.0 新增模块的默认权重：只温和开启两条与日常画风最兼容的轨，
  // 强风格模块（旅途 / 位差 / 假面 / 惊悚）默认关闭，由预设或用户按需开启。
  blocks.coop_craft = 'x1';
  blocks.friction_repair = 'x1';
  return blocks;
}
