export const EXT_KEY = 'fate_director';
export const PROMPT_TAG = 'fate_director_live_cue';

export const MAX_CUE_CHARS = 260;
export const MAX_CUE_WITH_DICE_CHARS = 320;
export const MAX_HISTORY_ITEMS = 30;
export const MAX_ACTIVE_SEEDS = 2;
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
];

export const DEFAULT_SAFE_RANDOM_POOL = MODULE_ORDER.filter((m) => m.safeRandom).map((m) => m.id);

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

export function createDefaultGlobalSettings() {
  return {
    version: 2,
    enabled: true,
    injectionMode: 'user_tail',
    directiveStrength: 'standard',
    theme: 'native',
    l2Position: 'header',
    r18Lock: true,
    lockEdgeTease: false,
    swipeLock: true,
    groupFirstOnly: true,
    triggerRate: 70,
    cooldownOnHighLevel: true,
    pityThreshold: 2,
    highHeatAutoRevert: true,
    highHeatRevertTurns: 6,
    ammoWeights: { card: 65, slot: 20, furnace: 15 },
    safeRandomPool: [...DEFAULT_SAFE_RANDOM_POOL],
    arcEnabled: true,
    arcSingleTurnFreq: 35,
    arcFlavor: 'balanced',
    arcContextTurns: 20,
    arcSpiceMix: 'light',
    arcManualAdvance: false,
    arcFogOfWar: true,
    arcOpenReviewAfterCreate: false,
    diceDoubleAnomaly: true,
    hotkeysEnabled: true,
    firstHintDismissed: false,
    favoritePresets: [],
    architect: {
      maxTokens: 0,
      maxTokensMigrated: true,
    },
    writerApi: {
      mode: 'auto',
      endpoint: '',
      apiKey: '',
      model: '',
      profileId: '',
      customHeaders: '',
      corsProxy: 'auto',
      timeoutMs: 90000,
      timeoutMigratedV2: true,
      timeoutMigratedV3: true,
    },
    blockedCardsGlobal: [],
    customCards: [],
    customDials: {},
  };
}

export function createDefaultChatState() {
  return {
    version: 2,
    blocks: createDefaultBlocks(),
    activePresetId: 'daily',
    previousCalmBlocks: createDefaultBlocks(),
    previousCalmPresetId: 'daily',
    highHeatTurnsLeft: 0,
    snoozeTurns: 0,
    blindMode: false,
    dialOverride: 'auto',
    shuffleBags: {},
    cooldownTurns: 0,
    emptyStreak: 0,
    activeSeeds: [],
    activeArc: null,
    likedCards: {},
    blockedCardsChat: [],
    history: [],
    stagedCue: null,
    skipNextTurn: false,
    lastTurnReport: null,
    lastTurnLock: null,
    lastGroupUserHash: '',
  };
}
