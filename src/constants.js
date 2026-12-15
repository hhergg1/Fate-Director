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
  { id: 'life_friction', num: '①', name: '物理微摩擦与环境落地', short: '微摩擦', icon: '☕', color: '#6b9b8e', safeRandom: true },
  { id: 'human_quirk', num: '②', name: '活人毛边与反差破功', short: '活人感', icon: '🎭', color: '#7aa874', safeRandom: true },
  { id: 'romance_sweet', num: '③', name: '慢热暧昧与纯爱拉扯', short: '慢暧昧', icon: '💕', color: '#d97a96', safeRandom: true, context_req: ['affinity_mid'] },
  { id: 'ensemble_banter', num: '④', name: '群像化学与多边互动', short: '群像', icon: '🥂', color: '#6b96c4', safeRandom: true, context_req: ['multi_npc'] },
  { id: 'world_alive', num: '⑤', name: '外部世界与生态呼吸', short: '生态', icon: '🍃', color: '#5fa897', safeRandom: true },
  { id: 'mystery_hook', num: '⑥', name: '探索好奇与轻度悬念', short: '轻悬念', icon: '🔍', color: '#7e78b8', safeRandom: false },
  { id: 'dilemma_bargain', num: '⑦', name: '心理博弈与趣味两难', short: '微两难', icon: '⚖️', color: '#8f74ab', safeRandom: false },
  { id: 'slice_vibe', num: '⑧', name: '留白治愈与空气滤镜', short: '空气感', icon: '🫧', color: '#76b5c5', safeRandom: true },
  { id: 'edge_tease', num: '⑨', name: '极致擦边与临界寸止', short: '擦边', icon: '🔥', color: '#d9843b', safeRandom: false, tier: 'edge_tease' },
  { id: 'nsfw_play', num: '⑩', name: '亲密实战与感官潮汐', short: '色色', icon: '💋', color: '#b54865', safeRandom: false, tier: 'nsfw_play' },
  { id: 'bond_depth', num: '⑪', name: '羁绊深潜与灵魂剖白', short: '走心', icon: '🕯️', color: '#6c85ad', safeRandom: false },
  { id: 'comedy_chaos', num: '⑫', name: '荒诞喜剧与脱线整活', short: '喜剧', icon: '🎪', color: '#d4a24c', safeRandom: true },
  { id: 'caretaking_vuln', num: '⑬', name: '照料依赖与脆弱卸防', short: '照料', icon: '🩹', color: '#d18888', safeRandom: true },
  { id: 'jealousy_arena', num: '⑭', name: '暗流修罗场与体面较劲', short: '修罗场', icon: '🦊', color: '#c46a87', safeRandom: false, context_req: ['multi_npc'] },
  { id: 'combat_tactic', num: '⑮', name: '战术交锋与危机博弈', short: '战术', icon: '⚔️', color: '#5b7fa8', safeRandom: false },
  { id: 'stranger_clash', num: '⑯', name: '初遇试探与立场摩擦', short: '初遇', icon: '🤝', color: '#8a8f98', safeRandom: false, context_req: ['stranger_low'] },
  { id: 'solo_ambient', num: '⑰', name: '单人独处与独行留白', short: '独处', icon: '🌙', color: '#7d8fa8', safeRandom: true, context_req: ['solo_only'] },
  { id: 'banter_turn', num: '⑱', name: '纯对话与闲扯拐点', short: '纯对话', icon: '💬', color: '#c9a227', safeRandom: true },
];

export const DEFAULT_SAFE_RANDOM_POOL = MODULE_ORDER.filter((m) => m.safeRandom).map((m) => m.id);

/**
 * 日常玩法 6 轨元数据（唯一真源）：面板、工作台、顶栏、悬浮条、X-Ray 全部读它。
 * rate 为默认独立概率（0..1），rateLabel 决定精调条上的文案。
 * 顺序即「导演通告单」的渲染优先级：主事件 → 节奏参考 → 气氛反差 → 灵感佐料 → 伏笔暗线 → 写法硬约束。
 */
export const DAILY_TRACKS = Object.freeze([
  {
    key: 'cards',
    icon: '🃏',
    name: '现成事件卡',
    sub: '按题材抽一条写好的小事',
    rate: 1,
    rateLabel: '独立概率',
    sample: '示例：把对方随口一句故意按字面曲解抬杠',
  },
  {
    key: 'slots',
    icon: '🧩',
    name: '三段拼剧情',
    sub: '现拼「起因→转折→余韵」骨架',
    rate: 0.30,
    rateLabel: '独立概率',
    sample: '示例：提起旧事 → 语气突然卡壳 → 顺手岔开话题',
  },
  {
    key: 'furnace',
    icon: '🔥',
    name: '双词给灵感',
    sub: '丢两个反差词让 AI 自由发挥',
    rate: 0.35,
    rateLabel: '独立概率',
    sample: '示例：一本正经 × 莫名心虚（融入神态或措辞）',
  },
  {
    key: 'contrast',
    icon: '⚡',
    name: '气氛反差',
    sub: '突然制造画风反差打破平淡',
    rate: 0.15,
    rateLabel: '独立概率',
    sample: '示例：用极严肃的架势，较真一件极幼稚的小事',
  },
  {
    key: 'foreshadowing',
    icon: '🔮',
    name: '跨轮伏笔',
    sub: '埋个细节，隔 3~6 轮再接回',
    rate: 0.25,
    rateLabel: '埋笔概率',
    sample: '示例：轻埋「视线多停半秒」→ 4轮后揭晓早注意到了',
  },
  {
    key: 'negativeConstraints',
    icon: '✂️',
    name: '防套路禁令',
    sub: '给 AI 立规矩，治说教与圆场',
    rate: 0.30,
    rateLabel: '独立概率',
    sample: '示例：本轮禁止用旁白解释心理，只靠动作透出',
  },
]);

export const DAILY_TRACK_KEYS = Object.freeze(DAILY_TRACKS.map((t) => t.key));

export const DAILY_TRACK_BY_KEY = Object.freeze(
  Object.fromEntries(DAILY_TRACKS.map((t) => [t.key, t])),
);

/** 6 轨默认独立概率表。 */
export const DEFAULT_DAILY_MODULE_RATES = Object.freeze(
  Object.fromEntries(DAILY_TRACKS.map((t) => [t.key, t.rate])),
);

/** 概率胶囊一键步进的常用档位。 */
export const DAILY_RATE_STEPS = Object.freeze([0.15, 0.30, 0.50, 0.75, 1]);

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
  return blocks;
}
