/**
 * 纯机械故事链 v7 回归：节内三态、12 维周期、暗牌、延拍、季播、让路与四轨事件骰。
 * 所有随机性注入固定 seed 的 mulberry32，断言 100% 可复现。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { clearDataCache, loadBaseData } from '../src/dataLoader.js';
import { migrateChatState, migrateGlobalSettings, normalizeActiveArc } from '../src/core/schema.js';
import { MODULE_ORDER } from '../src/constants.js';
import {
  ESCALATE_TACTICS,
  SUB_STATE_LABELS,
  applyArcTurnDirective,
  createStoryArc,
  extendCurrentArcBeat,
  filterStoryCandidates,
  previewArcTurnDirective,
  resolveArcIntensityPreference,
  resolveArcLaunchMode,
  resolveArcTurnState,
  resolveEscortNegativeDomains,
  resolveEventDieTarget,
  resolveTwistStageIndex,
  shouldAutoRollNextAct,
  shouldYieldDailyToArc,
} from '../src/storyArcEngine.js';
import {
  GENTLE_MODULE_HINTS,
  ONION_EVENT_ARBITRATION,
  ONION_FINALE_LINE,
  ONION_LOCK_LINE,
  composeCuePrompt,
} from '../src/promptComposer.js';

function createMockHost({ chat = [{ is_user: true, mes: '我们先从门口开始看。' }] } = {}) {
  const prompts = {};
  return {
    chat,
    chatId: 'chat-A',
    chatMetadata: {},
    extensionSettings: {},
    extensionPrompts: prompts,
    extension_prompt_types: { IN_CHAT: 1 },
    groupId: null,
    groups: [],
    characters: [{ name: 'Alice', description: '安静敏锐的同行者', personality: '克制而温柔' }],
    characterId: 0,
    setExtensionPrompt(key, val) { prompts[key] = val; },
    saveSettingsDebounced() {},
    saveMetadata() {},
  };
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeNode(index, { turnsSpent = 0, budgetTurns = 2, status = 'ready' } = {}) {
  return {
    index,
    stage: `第${index}节`,
    status,
    turnsSpent,
    budgetTurns,
    suggestedTurns: `1-${budgetTurns}`,
    situationGoal: `第${index}节目标`,
    exitCriteria: `第${index}节判据`,
    eventVectors: [],
  };
}

function makeArc(overrides = {}) {
  const nodes = overrides.nodes || [makeNode(1), makeNode(2), makeNode(3)];
  return {
    arcId: 'arc_test',
    revision: 1,
    arcMode: 'lexicon_blend',
    arcGravity: '雨夜车站的旧识重逢',
    arcDomains: ['romance'],
    intensityTier: 'light',
    serialMode: false,
    twist: null,
    recentVectorIds: [],
    usedVectorCycle: [],
    usedWordIds: [],
    mainModule: 'M01',
    spiceModuleId: null,
    plannedTurns: 12,
    totalTurns: 12,
    totalTurnsSpent: 0,
    actIndex: 1,
    actTitle: '第一幕',
    isFinalAct: false,
    isFadingOut: false,
    completed: false,
    paused: false,
    bgStatus: 'idle',
    currentNodeIndex: 0,
    nodes,
    ...overrides,
  };
}

// ---------------------------------------------------------------- 1. 节内三态

test('A1 resolveArcTurnState：plant → escalate（战术轮换）→ pivot → finale，单轮预算为 single_pivot', () => {
  const arc = makeArc({ nodes: [makeNode(1, { budgetTurns: 4 }), makeNode(2), makeNode(3)] });
  const states = [];
  for (const turns of [0, 1, 2, 3]) {
    arc.nodes[0].turnsSpent = turns;
    states.push(resolveArcTurnState(arc));
  }
  assert.deepEqual(states.map((s) => s.subState), ['plant', 'escalate', 'escalate', 'pivot']);
  assert.deepEqual(states.filter((s) => s.subState === 'escalate').map((s) => s.escalateTactic), [ESCALATE_TACTICS[0], ESCALATE_TACTICS[1]]);
  assert.equal(states[3].onionLocked, true);

  // 战术 3 套循环，不因长节而重复同一句。
  arc.nodes[0].budgetTurns = 8;
  arc.nodes[0].turnsSpent = 3;
  assert.equal(resolveArcTurnState(arc).escalateTactic, ESCALATE_TACTICS[2]);
  arc.nodes[0].turnsSpent = 4;
  assert.equal(resolveArcTurnState(arc).escalateTactic, ESCALATE_TACTICS[0], '第 4 次加压回到第 1 套战术');

  // 预算只有 1 轮：中段直接单轮快切。
  const fast = makeArc({ nodes: [makeNode(1), makeNode(2, { budgetTurns: 1 }), makeNode(3)], currentNodeIndex: 1 });
  assert.equal(resolveArcTurnState(fast).subState, 'single_pivot');

  // 末节预算将尽：收束，剥洋葱锁解除。
  const last = makeArc({ nodes: [makeNode(1), makeNode(2, { turnsSpent: 1, budgetTurns: 2 })], currentNodeIndex: 1 });
  const finale = resolveArcTurnState(last);
  assert.equal(finale.subState, 'finale');
  assert.equal(finale.onionLocked, false);

  // 末节第一轮（预算 2）：仍是切入，不能一上来就收束。
  last.nodes[1].turnsSpent = 0;
  assert.equal(resolveArcTurnState(last).subState, 'plant');
});

test('A2 机械文案单/多人中性：0 次写死「双方 / 两人 / 二人」', () => {
  const corpus = [
    ONION_LOCK_LINE,
    ONION_FINALE_LINE,
    ONION_EVENT_ARBITRATION,
    ...ESCALATE_TACTICS,
    ...Object.values(SUB_STATE_LABELS),
    ...Object.values(GENTLE_MODULE_HINTS),
  ].join('\n');
  for (const needle of ['双方', '两人', '二人']) {
    assert.equal(corpus.includes(needle), false, `机械文案不得出现「${needle}」`);
  }
});

// ---------------------------------------------------------------- 2. 12 维切口与方案 B

test('A3 12 维切口：零副作用预览，连跑 12 轮不重样，第 13 轮开始新周期且避开近 3 轮', async () => {
  clearDataCache();
  const base = await loadBaseData();
  const arc = makeArc();
  const rng = mulberry32(7);
  const seen = [];
  for (let i = 0; i < 12; i += 1) {
    const snapshot = JSON.stringify(arc);
    const directive = previewArcTurnDirective(arc, base, {}, { rng });
    assert.ok(directive.cut?.dimId && /^V\d{2}$/.test(directive.cut.dimId), '切口必须是故事链 12 维之一');
    assert.equal(JSON.stringify(arc), snapshot, 'preview 绝不允许写任何状态');
    seen.push(directive.cut.dimId);
    applyArcTurnDirective(arc, directive);
  }
  assert.equal(new Set(seen).size, 12, `12 轮必须覆盖 12 个不同维度，实际 ${seen.join(',')}`);
  assert.equal(arc.usedVectorCycle.length, 0, '满 12 个自动清零');
  assert.equal(arc.recentVectorIds.length, 3);

  const next = previewArcTurnDirective(arc, base, {}, { rng }).cut.dimId;
  assert.equal(arc.recentVectorIds.includes(next), false, '新一轮也必须避开近 3 轮');
});

test('A4 方案 B：填主题未选模块 → custom_pure，全幕零模块词、零模块抽取', async () => {
  clearDataCache();
  const base = await loadBaseData();
  assert.equal(resolveArcLaunchMode({ userPitch: '雨夜重逢' }), 'custom_pure');
  assert.equal(resolveArcLaunchMode({ userPitch: '雨夜重逢', customModuleIds: ['M01'] }), 'custom_guided');
  assert.equal(resolveArcLaunchMode({ userPitch: '' }), 'lexicon_blend');

  const host = createMockHost();
  const arc = await createStoryArc({
    chatState: { blocks: {}, activeArc: null },
    globalSettings: { writerApi: { mode: 'mechanical' } },
    runtimeData: base,
    probe: { turnCount: 0, isGroup: false, npcCount: null, affinityTier: null, lastUserIndex: -1, lastUserText: '', lastUserHash: '' },
    host,
    totalTurns: 12,
    userPitch: '雨夜重逢',
    rng: mulberry32(3),
  });
  assert.equal(arc.arcMode, 'custom_pure');
  assert.equal(arc.mainModule, '');
  assert.equal(arc.spiceModuleId, null);
  assert.deepEqual(arc.primaryModuleIds, []);
  assert.equal(arc.arcGravity, '雨夜重逢', '主轴 100% 取玩家原话');

  const moduleWords = [
    ...base.storyArcVectors.modules.map((m) => m.name),
    ...base.storyArcVectors.modules.map((m) => m.id),
  ];
  const rng = mulberry32(11);
  for (let i = 0; i < 12; i += 1) {
    const directive = previewArcTurnDirective(arc, base, {}, { rng });
    assert.equal(directive.microWord, null, '纯净主题绝不抽模块微词');
    const text = [directive.cut?.text, directive.gravity, directive.escalateTactic, directive.twist?.title].filter(Boolean).join('\n');
    for (const word of moduleWords) {
      assert.equal(text.includes(word), false, `纯净主题出现模块词「${word}」：${text}`);
    }
    applyArcTurnDirective(arc, directive);
  }
});

test('A5 isPureSolo 与自动烈度软协同：单人或单一烈度分组才收窄，其余保持独立', () => {
  const solo = { activeModules: ['solo_ambient'], activeDomains: ['world'], isPureSolo: true };
  const lightOnly = { activeModules: ['life_friction', 'slice_vibe', 'banter_turn'], activeDomains: ['life'], isPureSolo: false };
  const mixed = { activeModules: ['life_friction', 'nsfw_play'], activeDomains: ['life', 'romance'], isPureSolo: false };

  assert.deepEqual(resolveArcIntensityPreference('auto', {}, solo), { intensity: 'light', aligned: true, reason: 'aligned' });
  assert.equal(resolveArcIntensityPreference('auto', {}, lightOnly).intensity, 'light');
  assert.equal(resolveArcIntensityPreference('auto', {}, mixed).intensity, 'auto');
  assert.equal(resolveArcIntensityPreference('intense', {}, mixed).intensity, 'intense', '手动选择 100% 优先');
  assert.equal(resolveArcIntensityPreference('auto', { enabled: false }, lightOnly).intensity, 'auto');
  assert.equal(resolveArcIntensityPreference('auto', {}, { activeModules: [], activeDomains: [], isPureSolo: false }).intensity, 'auto');

  // 独处过滤：多人骨架 / 模块 / 突变器必须被挡掉。
  const skeletons = [
    { id: 'sk_solo_ok', allowSolo: true },
    { id: 'sk_crowd', allowSolo: false },
  ];
  assert.deepEqual(filterStoryCandidates(skeletons, { allowSoloOnly: true }).map((s) => s.id), ['sk_solo_ok']);
  assert.equal(filterStoryCandidates(skeletons, { intensityTier: 'light' }).length, 2, '无烈度字段时不被误杀');
  assert.equal(filterStoryCandidates([
    { id: 'a', intensity: 'intense' },
    { id: 'b', intensity: 'light' },
  ], { safePool: true }).length, 1);
});

// ---------------------------------------------------------------- 3. 暗牌 / 延拍 / 季播

test('A6 拐点暗牌：目标节计算稳定，只在落子轮揭晓一次，其余轮次绝不剧透', () => {
  assert.equal(resolveTwistStageIndex(1), null);
  assert.equal(resolveTwistStageIndex(4), 2);
  assert.equal(resolveTwistStageIndex(6), 3);
  assert.equal(resolveTwistStageIndex(0), null);

  const target = resolveTwistStageIndex(3);
  const arc = makeArc({
    nodes: [makeNode(1), makeNode(2), makeNode(3)],
    currentNodeIndex: target,
    twist: { id: 'tw_false_clue', title: '认知误导与反转', cue: '线索指向错的人', targetStageIndex: target, triggered: false },
  });
  const rng = mulberry32(5);
  arc.nodes[target].turnsSpent = 0;
  assert.equal(previewArcTurnDirective(arc, null, {}, { rng }).twist, null, '切入轮不揭晓');
  arc.nodes[target].turnsSpent = 1;
  const onPivot = previewArcTurnDirective(arc, null, {}, { rng });
  assert.equal(onPivot.subState === 'pivot' || onPivot.subState === 'finale', true);
  if (onPivot.subState === 'pivot') {
    assert.equal(onPivot.twist?.id, 'tw_false_clue');
    applyArcTurnDirective(arc, onPivot);
    assert.equal(arc.twist.triggered, true);
    assert.equal(previewArcTurnDirective(arc, null, {}, { rng }).twist, null, '只揭晓一次');
  }
  // 非目标节永不揭晓。
  arc.twist.triggered = false;
  arc.currentNodeIndex = 0;
  arc.nodes[0].turnsSpent = 1;
  assert.equal(previewArcTurnDirective(arc, null, {}, { rng }).twist, null);
});

test('A7 +1 轮延拍：pivot 立刻退回 escalate，turnsSpent 不变，总轮数 +1', () => {
  const chatState = { activeArc: makeArc({ nodes: [makeNode(1, { turnsSpent: 1, budgetTurns: 2 }), makeNode(2), makeNode(3)] }) };
  assert.equal(resolveArcTurnState(chatState.activeArc).subState, 'pivot');
  const totalBefore = chatState.activeArc.totalTurns;
  assert.equal(extendCurrentArcBeat(chatState), true);
  assert.equal(chatState.activeArc.nodes[0].turnsSpent, 1, '绝不重置已演轮数');
  assert.equal(chatState.activeArc.nodes[0].budgetTurns, 3);
  assert.equal(chatState.activeArc.totalTurns, totalBefore + 1);
  assert.equal(resolveArcTurnState(chatState.activeArc).subState, 'escalate');
});

test('A8 ∞ 季播连载：一幕演完不解链，休整后自动开下一幕并递增幕数', async () => {
  clearDataCache();
  const base = await loadBaseData();
  const host = createMockHost();
  const arc = await createStoryArc({
    chatState: { blocks: {}, activeArc: null },
    globalSettings: { writerApi: { mode: 'mechanical' }, arcIntermissionTurns: 2 },
    runtimeData: base,
    probe: { turnCount: 0, isGroup: false, npcCount: null, affinityTier: null, lastUserIndex: -1, lastUserText: '', lastUserHash: '' },
    host,
    totalTurns: 0,
    serialMode: true,
    rng: mulberry32(13),
  });
  assert.equal(arc.serialMode, true);
  assert.equal(arc.plannedTurns, 0, '∞ 连载没有总轮数上限');

  arc.isFadingOut = true; // 模拟裁判 WRAP：连载下绝不允许因此解链
  arc.currentNodeIndex = arc.nodes.length - 1;
  const chatState = { activeArc: arc, arcCooldownRemaining: 0 };
  const actBefore = arc.actIndex;
  const { advanceArcNode } = await import('../src/storyArcEngine.js');
  await advanceArcNode(arc, { chatState, globalSettings: { arcIntermissionTurns: 2 }, runtimeData: base, probe: {}, host, rng: mulberry32(2) });
  assert.equal(chatState.activeArc, arc, '连载绝不摘链');
  assert.equal(arc.completed, false);
  assert.equal(arc.isFadingOut, false, '新一幕前必须清掉淡出标记');
  assert.ok(chatState.arcCooldownRemaining >= 1, '必须写入幕间休整倒计时');
  assert.equal(arc.actIndex, actBefore, '休整期内不立刻换幕');

  // 休整归零后才自动续幕：这是 ∞ 季播连载的防死锁点。
  for (const node of arc.nodes) node.status = 'done';
  assert.equal(shouldAutoRollNextAct({ arc, cooldownRemaining: 2 }), false, '休整中绝不续幕');
  assert.equal(shouldAutoRollNextAct({ arc, cooldownRemaining: 0 }), true, '∞ 连载休整归零必须续幕');
  assert.equal(
    shouldAutoRollNextAct({ arc: { ...arc, serialMode: false, isFinalAct: true }, cooldownRemaining: 0 }),
    false,
    '终幕不再续',
  );
});

// ---------------------------------------------------------------- 4. 让路 / 护航 / 事件骰

test('A9 让路时机：只在切入 / 单轮快切 / 收束让路，挂起卡永不让路，开关可关', () => {
  const arc = makeArc({ nodes: [makeNode(1), makeNode(2), makeNode(3)] });
  const gs = { arcYieldDaily: true };
  assert.equal(shouldYieldDailyToArc({ activeArc: arc, globalSettings: gs }).yield, true, 'plant 让路');
  arc.nodes[0].turnsSpent = 1;
  assert.equal(shouldYieldDailyToArc({ activeArc: arc, globalSettings: gs }).yield, false, '加压不让路');
  arc.currentNodeIndex = 2;
  arc.nodes[2].turnsSpent = 1;
  assert.equal(shouldYieldDailyToArc({ activeArc: arc, globalSettings: gs }).yield, true, 'finale 让路');
  assert.equal(shouldYieldDailyToArc({ activeArc: arc, globalSettings: gs, armedDailyCue: { cardId: 'x' } }).yield, false, '挂起卡最高优先');
  assert.equal(shouldYieldDailyToArc({ activeArc: arc, globalSettings: { arcYieldDaily: false } }).yield, false);
  assert.equal(shouldYieldDailyToArc({ activeArc: null, globalSettings: gs }).yield, false);
});

test('A10 escort 减法域：纯净主题自动烈度只走通用域，其余取并集', () => {
  assert.deepEqual(resolveEscortNegativeDomains({ arcMode: 'custom_pure', arcDomains: [] }, ['life']), ['*']);
  assert.deepEqual(
    resolveEscortNegativeDomains({ arcMode: 'custom_pure', arcDomains: ['world'] }, ['life']),
    ['*', 'world', 'life'],
  );
  assert.deepEqual(
    resolveEscortNegativeDomains({ arcMode: 'lexicon_blend', arcDomains: ['world'] }, ['romance']),
    ['*', 'world', 'romance'],
  );
});

test('A11 事件骰四态：中段并发 both、护航 arc、纯日常 daily、空窗 ambient', () => {
  assert.equal(resolveEventDieTarget({ hasArcOutput: true, hasDailyCore: true, subState: 'escalate' }), 'both');
  assert.equal(resolveEventDieTarget({ hasArcOutput: true, hasDailyCore: true, subState: 'pivot' }), 'both');
  assert.equal(resolveEventDieTarget({ hasArcOutput: true, hasDailyCore: true, subState: 'finale' }), 'arc');
  assert.equal(resolveEventDieTarget({ hasArcOutput: true, hasDailyCore: true, subState: 'plant', armedDailyCue: { cardId: 'x' } }), 'both');
  assert.equal(resolveEventDieTarget({ hasArcOutput: true, hasDailyCore: false, escort: true }), 'arc');
  assert.equal(resolveEventDieTarget({ hasArcOutput: false, hasDailyCore: true }), 'daily');
  assert.equal(resolveEventDieTarget({ hasArcOutput: false, hasDailyCore: false }), 'ambient');
});

test('A12 四轨总令：五段顺序、单纪律句、事件骰锚定与剥洋葱层级裁决、三模块温和护航', () => {
  const arcDecision = {
    actIndex: 2, nodeIndex: 1, actNodes: 4, stage: '变数', situationGoal: '把私下试探推到公开对峙',
    eventVectors: [{ text: '信息差扩大' }], exitCriteria: '摊牌',
    subState: 'pivot', onionLocked: true, gravity: '旧信', cut: { dimId: 'V07', dimName: '节奏变速', text: '呼吸骤停' },
    microWord: { id: 'M01_001', text: '袖口沾了雨' }, twist: null,
  };
  const daily = {
    triggered: true, moduleId: 'banter_turn', title: '闲扯拐点', cueText: '把话题故意岔开。',
    items: [{ track: 'cards', moduleId: 'banter_turn', text: '把话题故意岔开。' }],
  };
  const eventDice = { roll: 33, tierLabel: '暗流涌动', tierCue: '局势微妙偏折。' };
  const cue = composeCuePrompt({
    arcDecision, singleDecision: daily, eventDiceDecision: eventDice, eventDieTarget: 'both',
    directiveStrength: 'standard',
  });
  const order = ['[宏观主线节奏', '[本轮事件火花', '[事件走势判定]', '[导演守则]'].map((m) => cue.indexOf(m));
  assert.ok(order.every((idx, i) => idx >= 0 && (i === 0 || idx > order[i - 1])), `五段顺序错误：${cue}`);
  assert.equal((cue.match(/严禁提及/g) || []).length, 1, '纪律句只能有一条');
  assert.ok(cue.includes(ONION_EVENT_ARBITRATION), '锁 + 事件骰并存必须给出层级裁决');
  assert.ok(cue.includes('对话交锋的气氛与主线暗流'), 'banter_turn 必须温和锚定');
  assert.ok(!cue.includes('同步联动：顺势'), '温和模块绝不能走通用强联动口径');
  assert.ok(cue.length <= 500, `总令超长 ${cue.length}`);
});

// ---------------------------------------------------------------- 5. Schema 迁移

test('A13 activeArc 新字段迁移：旧档补默认、脏值钳位、幂等且体积极小', () => {
  const legacy = migrateChatState({ version: 2, activeArc: { nodes: [{ eventVectors: [] }], primaryModuleIds: ['M01'], themePrompt: '旧主题' } });
  assert.equal(legacy.activeArc.arcMode, 'custom_guided');
  assert.equal(legacy.activeArc.arcGravity, '旧主题');
  assert.equal(legacy.activeArc.twist, null, '旧档绝不回溯注入暗牌');
  assert.deepEqual(legacy.activeArc.recentVectorIds, []);
  assert.deepEqual(legacy.activeArc.usedVectorCycle, []);
  assert.equal(legacy.activeArc.serialMode, false);

  const dirty = normalizeActiveArc({
    nodes: [{ eventVectors: [] }],
    arcMode: 'nonsense',
    arcDomains: ['world', 'bad', 'world'],
    intensityTier: 'huge',
    recentVectorIds: ['V01', 'V01', 'bad', 'V02', 'V03', 'V04'],
    usedVectorCycle: Array.from({ length: 20 }, (_, i) => `V${String((i % 12) + 1).padStart(2, '0')}`),
    usedWordIds: Array.from({ length: 40 }, (_, i) => `w${i}`),
    twist: { id: 'tw_x', targetStageIndex: 99, triggered: 'yes' },
  });
  assert.equal(dirty.arcMode, 'ai_writer');
  assert.deepEqual(dirty.arcDomains, ['world']);
  assert.equal(dirty.intensityTier, 'tension');
  assert.deepEqual(dirty.recentVectorIds, ['V01', 'V02', 'V03']);
  assert.ok(dirty.usedVectorCycle.length <= 12);
  assert.equal(dirty.usedWordIds.length, 24);
  assert.equal(dirty.twist.targetStageIndex, 19);
  assert.equal(dirty.twist.triggered, false);

  const once = migrateChatState({ version: 2, activeArc: { nodes: [{ eventVectors: [] }] } });
  assert.deepEqual(migrateChatState(once), once, '迁移必须幂等');
  assert.ok(JSON.stringify(once.activeArc).length < 2048, 'activeArc 必须保持精简');

  const gs = migrateGlobalSettings({ version: 2 });
  assert.equal(gs.arcYieldDaily, true);
  assert.equal(gs.arcIntensityPreference, 'auto');
  assert.equal(gs.arcTwistEnabled, true);
});

test('A14 日常 16 维与故事链 12 维严格隔离：id 集合零交叉', async () => {
  clearDataCache();
  const base = await loadBaseData();
  const dailyDims = new Set((base.singleTurnPool.gravityDimensions || []).map((d) => d.id));
  const storyDims = new Set((base.storyArcVectors.dimensions || []).map((d) => d.id));
  assert.equal(dailyDims.size, 16);
  assert.equal(storyDims.size, 12);
  for (const id of dailyDims) assert.equal(storyDims.has(id), false, `维度 id 交叉：${id}`);
  assert.equal(MODULE_ORDER.length, 24);
});

test('A15 起链模式反馈与四轨归因：纯函数输出完整、可读、可空', async () => {
  const { describeLauncherMode, renderTrackAttribution } = await import('../src/ui/microPanel.js');
  assert.equal(describeLauncherMode({ pitch: '', moduleCount: 0 }), '🎲 双模块混血：自动抽风味词 + 骨架节奏 + 逐轮切口');
  assert.ok(describeLauncherMode({ pitch: '雨夜', moduleCount: 0 }).startsWith('🧲 纯净主题模式'));
  assert.ok(describeLauncherMode({ pitch: '雨夜', moduleCount: 1, guidedModuleName: '轻日常' }).includes('轻日常'));
  assert.ok(describeLauncherMode({ pitch: '', isPureSolo: true, intensityAligned: true, intensity: 'light' }).includes('独行适配'));
  assert.ok(describeLauncherMode({ pitch: '', intensityAligned: true, intensity: 'light' }).includes('自动匹配轻日常'));

  const html = renderTrackAttribution({
    status: 'injected',
    arcSubState: 'pivot',
    arcStage: '2/4',
    arcCut: 'V07·节奏变速',
    arcTwist: 1,
    dailyYieldedToArc: true,
    yieldReason: 'plant',
    eventDieTarget: 'both',
  });
  for (const needle of ['📖', '12维切口', '拐点暗牌', '🛡️', '🎲 事件骰']) {
    assert.ok(html.includes(needle), `归因缺少 ${needle}：${html}`);
  }
  assert.equal(renderTrackAttribution(null), '');
  assert.equal(renderTrackAttribution({ status: 'skipped_prob' }), '');
});

test('A16 故事链元数据：28 骨架 / 31 模块 / 10 突变器全部具备合法 intensity / domains / allowSolo', async () => {
  clearDataCache();
  const base = await loadBaseData();
  const allowedDomains = ['life', 'romance', 'social', 'world'];
  const allowedIntensity = ['light', 'tension', 'intense'];
  const check = (item, kind) => {
    assert.ok(allowedIntensity.includes(item.intensity), `${kind} ${item.id} 烈度非法：${item.intensity}`);
    assert.ok(Array.isArray(item.domains) && item.domains.length > 0, `${kind} ${item.id} 缺语义域`);
    assert.ok(item.domains.every((d) => allowedDomains.includes(d)), `${kind} ${item.id} 语义域非法：${item.domains}`);
    assert.equal(typeof item.allowSolo, 'boolean', `${kind} ${item.id} 缺 allowSolo`);
  };
  assert.equal(base.storyArcVectors.modules.length, 31);
  base.storyArcVectors.modules.forEach((m) => check(m, 'module'));
  assert.equal(base.storyArcSkeletons.skeletons.length, 28);
  base.storyArcSkeletons.skeletons.forEach((s) => check(s, 'skeleton'));
  assert.equal(base.storyArcSkeletons.twistModifiers.length, 10);
  base.storyArcSkeletons.twistModifiers.forEach((tw) => check(tw, 'twist'));

  // 强多人关系必须明确标为不适配独处。
  const byId = new Map(base.storyArcVectors.modules.map((m) => [m.id, m]));
  for (const id of ['M08', 'M09', 'M26']) {
    assert.equal(byId.get(id).allowSolo, false, `${id} 必须标记 allowSolo=false`);
  }
});
