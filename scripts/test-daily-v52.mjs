/**
 * v1.1.0 日常多元化（词库 v5.2）回归：
 * 词库完整性、6 个独立开关、1 核心 + ≤1 减法预算、错频老实触发、
 * 命运骰完全解耦、伏笔单槽/冻结/Swipe 幂等、挂起预览与注入一致。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { MODULE_ORDER, MAX_SUBTRACTION_CHARS } from '../src/constants.js';
import { loadBaseData, getMergedRuntimeData } from '../src/dataLoader.js';
import { getGlobalSettings, getChatState } from '../src/storage.js';
import { createLifecycleController } from '../src/lifecycle.js';
import { composeCuePrompt } from '../src/promptComposer.js';
import { planSingleTurn, previewNextDailyCue } from '../src/singleTurnEngine.js';
import { pickNegativeConstraint } from '../src/dailyDiversification.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const flatProbe = {
  turnCount: 12,
  isGroup: false,
  npcCount: null,
  presentNames: null,
  soloScene: false,
  affinityTier: null,
  lastUserIndex: 0,
  lastUserText: '我们继续聊聊吧。',
  lastUserHash: 'hash-1',
};

function createMockHost({ chat = [{ is_user: true, mes: '我们继续聊聊吧。' }] } = {}) {
  const prompts = {};
  return {
    chat,
    chatMetadata: {},
    extensionSettings: {},
    extensionPrompts: prompts,
    extension_prompt_types: { IN_CHAT: 1 },
    groupId: null,
    groups: [],
    characters: [{ name: 'Alice', description: 'Calm maid.', personality: 'Rational' }],
    characterId: 0,
    setExtensionPrompt(key, value) { prompts[key] = value; },
    saveSettingsDebounced() {},
    saveMetadata() {},
  };
}

const settings = (patch = {}) => {
  const gs = getGlobalSettings(createMockHost());
  Object.assign(gs, patch);
  return gs;
};

const runtimeFor = async (gs) => getMergedRuntimeData(await loadBaseData(), gs);

const onlySub = (key) => ({
  cards: false, slots: false, furnace: false, contrast: false, foreshadowing: false, negativeConstraints: false,
  [key]: true,
});

// ===================== 1. 词库完整性 =====================

test('V52-1 第 18 模块 banter_turn：24 张卡且结构完整、id 唯一', async () => {
  const base = await loadBaseData();
  assert.equal(base.singleTurnPool.modules.length, 31);
  assert.equal(base.singleTurnPool.modules.reduce((sum, m) => sum + m.cards.length, 0), 660);
  const banter = base.singleTurnPool.modules.find((m) => m.id === 'banter_turn');
  assert.ok(banter, '必须有第 18 模块');
  assert.equal(banter.cards.length, 24);
  const ids = new Set();
  for (const card of banter.cards) {
    assert.match(card.id, /^banter_turn_\d{2}$/);
    assert.ok(!ids.has(card.id), `重复 id ${card.id}`);
    ids.add(card.id);
    assert.equal(card.moduleId, 'banter_turn');
    assert.equal(card.level, 'L1');
    assert.ok(Array.isArray(card.motifs) && card.motifs.length <= 2);
    assert.ok(card.mood && card.title && card.text);
  }
});

test('V52-2 减法禁令：46 条、≤18 字、无字数/篇幅/玩家视角越权条款', async () => {
  const base = await loadBaseData();
  const list = base.singleTurnPool.negativeConstraints;
  const moduleIds = new Set(MODULE_ORDER.map((m) => m.id));
  assert.equal(list.length, 46);
  assert.equal(new Set(list.map((c) => c.id)).size, 46);
  for (const item of list) {
    assert.equal(typeof item.constraintText, 'string');
    assert.ok(item.constraintText.length <= MAX_SUBTRACTION_CHARS, `${item.id} 超长 ${item.constraintText.length}`);
    assert.doesNotMatch(item.constraintText, /(\d+\s*字|字数|篇幅|不超过.{0,4}字|玩家视角|代写玩家|禁止玩家)/);
    assert.ok(item.label && item.symptomPrompt);
    assert.ok(Array.isArray(item.excludeModules));
    for (const id of item.excludeModules) assert.ok(moduleIds.has(id), `${item.id} 互斥模块非法：${id}`);
  }
});

test('V52-3 错频对撞：21 套配方字段完整、静默标签均为合法模块', async () => {
  const base = await loadBaseData();
  const list = base.singleTurnPool.contrastFormulas;
  const moduleIds = new Set(MODULE_ORDER.map((m) => m.id));
  assert.equal(list.length, 21);
  assert.equal(new Set(list.map((c) => c.id)).size, 21);
  for (const item of list) {
    assert.ok(item.id && item.title && item.container && item.payload && item.cue);
    assert.ok(Array.isArray(item.tags));
    for (const id of item.tags) assert.ok(moduleIds.has(id), `${item.id} 标签非法：${id}`);
  }
});

test('V52-4 伏笔：36 套 × 3 分支非空，延迟范围合法', async () => {
  const base = await loadBaseData();
  const seeds = base.singleTurnPool.delayedSeeds;
  assert.equal(seeds.length, 36);
  for (const seed of seeds) {
    assert.ok(seed.id && seed.name && seed.stage1);
    assert.ok(Number.isInteger(seed.minDelay) && Number.isInteger(seed.maxDelay));
    assert.ok(seed.minDelay >= 1 && seed.maxDelay >= seed.minDelay);
    const branches = seed.polarity === 'negative'
      ? ['ferment', 'stalemate', 'erupt']
      : ['warm', 'comedic', 'suspense'];
    for (const branch of branches) {
      assert.ok(typeof seed.branches?.[branch] === 'string' && seed.branches[branch].length > 0, `${seed.id}.${branch} 为空`);
    }
  }
});

test('V52-5 8 套快捷预设：权重键全部合法且 banter_turn 分布合理', async () => {
  const base = await loadBaseData();
  const moduleIds = new Set(MODULE_ORDER.map((m) => m.id));
  const presets = base.diceAndPresets.presets;
  assert.equal(presets.length, 8);
  for (const preset of presets) {
    for (const [id, weight] of Object.entries(preset.weights || {})) {
      assert.ok(moduleIds.has(id), `${preset.id} 权重键非法：${id}`);
      assert.ok(Number(weight) >= 0 && Number(weight) <= 3);
    }
  }
  const weightOf = (id) => presets.find((p) => p.id === id)?.weights?.banter_turn;
  assert.equal(weightOf('daily'), 2);
  assert.equal(weightOf('romance'), 2);
  assert.equal(weightOf('comedy'), 2);
  assert.equal(weightOf('mystery'), 1);
  assert.equal(weightOf('ensemble'), 1);
  assert.equal(weightOf('nsfw_play'), 0);
});

// ===================== 2. 独立开关与预算 =====================

test('V52-6 6 个子模块逐项开关：关闭即该轨 0 产出', async () => {
  const base = await loadBaseData();
  const gs = settings({ ammoWeights: { card: 100, slot: 0, furnace: 0 } });
  gs.dailyVectorEnabled = false;
  const runtime = getMergedRuntimeData(base, gs);
  const cs = getChatState(createMockHost());

  // 只开 cards：200 次绝不出现槽位/熔炉/错频/伏笔
  gs.dailySubModules = onlySub('cards');
  for (let i = 0; i < 200; i += 1) {
    const res = planSingleTurn(cs, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(i + 1) });
    if (!res.triggered) continue;
    assert.ok(['card'].includes(res.kind), `cards-only 抽到 ${res.kind}`);
    assert.ok(!res.contrast);
    assert.ok(!res.foreshadow);
  }

  // 只开 contrast：必定是错频
  gs.dailySubModules = onlySub('contrast');
  gs.dailyModuleRates = { ...gs.dailyModuleRates, contrast: 1 };
  for (let i = 0; i < 50; i += 1) {
    const res = planSingleTurn(cs, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(i + 100) });
    assert.equal(res.triggered, true);
    assert.equal(res.kind, 'contrast');
  }

  // 只开 negativeConstraints：禁令是「附带」层，没有主事件/伏笔时绝不单独产出。
  gs.dailySubModules = onlySub('negativeConstraints');
  gs.dailyModuleRates = { ...gs.dailyModuleRates, negativeConstraints: 1 };
  const res = planSingleTurn(cs, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(7) });
  assert.equal(res.triggered, false, '没有主事件时禁令不得单独成层');
});

test('V52-7 6 轨全关：日常安全空跑、不抛错', async () => {
  const base = await loadBaseData();
  const gs = settings();
  const runtime = getMergedRuntimeData(base, gs);
  const cs = getChatState(createMockHost());
  gs.dailySubModules = {
    cards: false, slots: false, furnace: false, contrast: false, foreshadowing: false, negativeConstraints: false,
  };
  gs.dailyVectorEnabled = false;
  for (let i = 0; i < 20; i += 1) {
    const res = planSingleTurn(cs, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(i + 1) });
    assert.equal(res.triggered, false);
    assert.equal(res.reason, 'daily_all_off');
  }

  // 只留禁令：没有主事件时安全空跑，绝不因为缺少核心轨而抛错。
  gs.dailySubModules.negativeConstraints = true;
  gs.dailyModuleRates = { ...gs.dailyModuleRates, negativeConstraints: 1 };
  const lone = planSingleTurn(cs, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(3) });
  assert.equal(lone.triggered, false);
  assert.equal(lone.reason, 'empty_pool');
});

test('V52-8 五段总令日常段：单层日常火花，多层七轨交火并按固定轨序渲染', async () => {
  const base = await loadBaseData();
  const gs = settings();
  gs.dailyVectorChance = 100;
  gs.dailyModuleRates = { cards: 1, slots: 1, furnace: 1, contrast: 1, foreshadowing: 1, negativeConstraints: 1 };
  const runtime = getMergedRuntimeData(base, gs);
  const cs = getChatState(createMockHost());
  const LAYER_ORDER = ['- 主题卡：', '- 填空造句：', '- 错频反差：', '- 灵感碰撞（仅神态/措辞）：', '- 分支伏笔：', '- 叙事镜头（'];
  let singles = 0;
  let multis = 0;
  for (let i = 0; i < 120; i += 1) {
    const res = planSingleTurn(cs, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(i + 1) });
    if (!res.triggered) continue;
    const cue = composeCuePrompt({ singleDecision: res, directiveStrength: 'standard' });
    assert.ok(!cue.includes('【玩家行动裁决】'), '日常块绝不可混入命运骰');
    assert.ok((res.items || []).length >= 2, '全开时必须多轨齐交火');
    multis += 1;
    assert.ok(cue.includes('【本轮日常七轨交火】'), `多层必须走七轨交火段：${cue}`);
    const positions = LAYER_ORDER.map((label) => cue.indexOf(label)).filter((idx) => idx >= 0);
    assert.deepEqual(positions, [...positions].sort((a, b) => a - b), `日常轨序错乱：${cue}`);
    if ((res.items || []).some((item) => item.track === 'negativeConstraints')) {
      assert.ok(cue.includes('【导演守则】'));
      assert.ok(cue.indexOf('✂️ 硬约束「') > cue.indexOf('【导演守则】'), `硬约束必须移入导演守则：${cue}`);
    }
  }
  assert.ok(multis > 0, '必须覆盖多层齐交火路径');

  // 单层路径：只留事件卡，绝不出现融合头。
  gs.dailyVectorEnabled = false;
  gs.dailyModuleRates = { cards: 1, slots: 0, furnace: 0, contrast: 0, foreshadowing: 0, negativeConstraints: 0 };
  for (let i = 0; i < 60; i += 1) {
    const res = planSingleTurn(cs, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(i + 500) });
    if (!res.triggered) continue;
    const cue = composeCuePrompt({ singleDecision: res, directiveStrength: 'standard' });
    assert.equal((res.items || []).length, 1, '只开一轨时只能单层');
    assert.ok(cue.includes('【本轮日常火花】'), `单层必须渲染日常火花：${cue}`);
    assert.ok(!cue.includes('【本轮日常七轨交火】') && !cue.includes('【日常协同催化（节流混音）】'), `单层不得冒充多层/混音头：${cue}`);
    singles += 1;
  }
  assert.ok(singles > 0, '必须覆盖单层路径');
});

test('V52-9 错频本地按概率老实触发：高危/深色氛围下绝不自动静默', async () => {
  const base = await loadBaseData();
  const gs = settings();
  gs.dailyModuleRates = { ...gs.dailyModuleRates, contrast: 1 };
  const runtime = getMergedRuntimeData(base, gs);
  const cs = getChatState(createMockHost());
  gs.dailySubModules = onlySub('contrast');
  cs.lastMood = '色色';
  cs.blocks = Object.fromEntries(MODULE_ORDER.map((m) => [m.id, 'off']));
  cs.blocks.nsfw_play = 'x1';
  cs.blocks.bond_depth = 'x1';
  cs.blocks.combat_tactic = 'x1';
  for (let i = 0; i < 30; i += 1) {
    const res = planSingleTurn(cs, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(i + 3) });
    assert.equal(res.kind, 'contrast', '本地模式不得因氛围/高热而自动静默');
  }
});

test('V52-10 命运骰 100% 解耦：骰点变化不影响核心产出与伏笔分支', async () => {
  const base = await loadBaseData();
  const gs = settings();
  gs.dailyModuleRates = { ...gs.dailyModuleRates, contrast: 0.5 };
  const runtime = getMergedRuntimeData(base, gs);
  const cs = getChatState(createMockHost());
  gs.dailySubModules = onlySub('contrast');
  const plain = { ...cs, stagedRoll: null, diceAutoEveryTurn: false };
  const withDice = { ...cs, stagedRoll: { id: 's1', roll: 99, mode: 'adv' }, diceAutoEveryTurn: true };
  for (let i = 0; i < 20; i += 1) {
    const a = planSingleTurn(plain, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(i + 1) });
    const b = planSingleTurn(withDice, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(i + 1) });
    assert.equal(a.cardId, b.cardId, '骰点不得影响日常核心');
  }

  gs.dailySubModules = onlySub('foreshadowing');
  cs.activeForeshadowing = { id: 'seed_01', turnsLeft: 0, plantedTurn: 1 };
  for (const mood of ['温情', '搞怪', '悬疑']) {
    cs.lastMood = mood;
    const a = planSingleTurn({ ...cs, stagedRoll: null }, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(5) });
    const b = planSingleTurn({ ...cs, stagedRoll: { id: 's', roll: 1 } }, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(5) });
    assert.equal(a.foreshadow.branch, b.foreshadow.branch, '骰点不得影响伏笔分支');
  }
});

test('V52-11 伏笔：并发上限 1、关开关冻结、重开续跑', async () => {
  const base = await loadBaseData();
  const gs = settings();
  const runtime = getMergedRuntimeData(base, gs);
  const cs = getChatState(createMockHost());
  gs.dailyVectorEnabled = false;
  gs.dailySubModules = onlySub('foreshadowing');

  cs.activeForeshadowing = { id: 'seed_01', turnsLeft: 3, plantedTurn: 1 };
  for (let i = 0; i < 100; i += 1) {
    const res = planSingleTurn(cs, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(i) });
    assert.notEqual(res.kind, 'seed_stage1', '已有活动伏笔时不得再埋');
  }

  cs.activeForeshadowing = { id: 'seed_01', turnsLeft: 0, plantedTurn: 1 };
  gs.dailySubModules = onlySub('foreshadowing');
  gs.dailySubModules.foreshadowing = false;
  assert.equal(planSingleTurn(cs, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(1) }).triggered, false, '关闭即冻结');

  gs.dailySubModules.foreshadowing = true;
  const resumed = planSingleTurn(cs, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(1) });
  assert.equal(resumed.kind, 'seed_branch', '重开后继续回收');
});

test('V52-12 Swipe/Regen 幂等：不重复扣减倒计时，且状态体积极简', async () => {
  const base = await loadBaseData();
  const host = createMockHost({ chat: [{ is_user: true, mes: '继续。' }] });
  const gs = getGlobalSettings(host);
  gs.triggerRate = 100;
  gs.dailySubModules = onlySub('foreshadowing');
  const lifecycle = createLifecycleController({
    host,
    getRuntimeData: () => Promise.resolve(getMergedRuntimeData(base, gs)),
  });
  const cs = getChatState(host);
  cs.activeForeshadowing = { id: 'seed_01', turnsLeft: 3, plantedTurn: 1 };

  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'swipe');
  host.chat.push({ is_user: false, mes: '好的。' });
  await lifecycle.commitReceivedMessage(1);
  assert.equal(cs.activeForeshadowing.turnsLeft, 3, 'Swipe 绝不重复扣减');

  host.chat.push({ is_user: true, mes: '再来。' });
  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  host.chat.push({ is_user: false, mes: '嗯。' });
  await lifecycle.commitReceivedMessage(3);
  assert.equal(cs.activeForeshadowing.turnsLeft, 2, '正常落地才扣减');

  const bytes = new TextEncoder().encode(JSON.stringify(cs.activeForeshadowing)).length;
  assert.ok(bytes <= 80, `伏笔状态必须极简：${bytes}B`);
});

test('V52-13 减法守卫：与主产出模块互斥时跳过，抢话模式过滤玩家视角条款', async () => {
  const base = await loadBaseData();
  const list = base.singleTurnPool.negativeConstraints;
  const bondConflict = list.find((c) => c.excludeModules.includes('bond_depth'));
  assert.ok(bondConflict);
  assert.equal(pickNegativeConstraint({ constraints: [bondConflict], primaryModuleId: 'bond_depth', rng: () => 0.1 }), null);
  const ok = pickNegativeConstraint({ constraints: [bondConflict], primaryModuleId: 'life_friction', rng: () => 0.1 });
  assert.equal(ok.id, bondConflict.id);

  const synthetic = [{ id: 'x', label: '测试', constraintText: '禁止代写玩家反应。', excludeModules: [] }];
  assert.equal(pickNegativeConstraint({ constraints: synthetic, primaryModuleId: '', allowPlayerImpersonation: false, rng: () => 0.1 })?.id, 'x');
  assert.equal(pickNegativeConstraint({ constraints: synthetic, primaryModuleId: '', allowPlayerImpersonation: true, rng: () => 0.1 }), null);
});

test('V52-14 挂起预览 = 实际注入：错频/减法/伏笔字段原样透传，绝不私加', async () => {
  const base = await loadBaseData();
  const host = createMockHost({ chat: [{ is_user: true, mes: '继续。' }] });
  const gs = getGlobalSettings(host);
  gs.triggerRate = 100;
  gs.dailyModuleRates = { ...gs.dailyModuleRates, negativeConstraints: 1 };
  gs.dailySubModules = { cards: true, slots: true, furnace: true, contrast: true, foreshadowing: true, negativeConstraints: true };
  const lifecycle = createLifecycleController({
    host,
    getRuntimeData: () => Promise.resolve(getMergedRuntimeData(base, gs)),
  });
  const cs = getChatState(host);
  const armed = await lifecycle.armNextDailyCue();
  assert.ok(armed, '必须能挂起一张卡');

  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  const pending = lifecycle.getPendingTurn();
  const injected = pending.decision.singleDecision;
  assert.equal(injected.cardId, armed.cardId, '挂起卡必须原样使用');
  assert.equal(injected.cueText, armed.cue, 'Cue 原文必须一致');
  assert.deepEqual(injected.subtraction || null, armed.subtraction || null, '减法禁令不得后台补抽');
  assert.deepEqual(injected.contrast || null, armed.contrast || null);
  const cue = pending.cueText;
  if (armed.subtraction) assert.ok(cue.includes(armed.subtraction.text));
});
