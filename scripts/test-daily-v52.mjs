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
  assert.equal(base.singleTurnPool.modules.length, 18);
  assert.equal(base.singleTurnPool.modules.reduce((sum, m) => sum + m.cards.length, 0), 392);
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

test('V52-2 减法禁令：24 条、≤18 字、无字数/篇幅/玩家视角越权条款', async () => {
  const base = await loadBaseData();
  const list = base.singleTurnPool.negativeConstraints;
  const moduleIds = new Set(MODULE_ORDER.map((m) => m.id));
  assert.equal(list.length, 24);
  assert.equal(new Set(list.map((c) => c.id)).size, 24);
  for (const item of list) {
    assert.equal(typeof item.constraintText, 'string');
    assert.ok(item.constraintText.length <= MAX_SUBTRACTION_CHARS, `${item.id} 超长 ${item.constraintText.length}`);
    assert.doesNotMatch(item.constraintText, /(\d+\s*字|字数|篇幅|不超过.{0,4}字|玩家视角|代写玩家|禁止玩家)/);
    assert.ok(item.label && item.symptomPrompt);
    assert.ok(Array.isArray(item.excludeModules));
    for (const id of item.excludeModules) assert.ok(moduleIds.has(id), `${item.id} 互斥模块非法：${id}`);
  }
});

test('V52-3 错频对撞：8 套配方字段完整、静默标签均为合法模块', async () => {
  const base = await loadBaseData();
  const list = base.singleTurnPool.contrastFormulas;
  const moduleIds = new Set(MODULE_ORDER.map((m) => m.id));
  assert.equal(list.length, 8);
  assert.equal(new Set(list.map((c) => c.id)).size, 8);
  for (const item of list) {
    assert.ok(item.id && item.title && item.container && item.payload && item.cue);
    assert.ok(Array.isArray(item.tags));
    for (const id of item.tags) assert.ok(moduleIds.has(id), `${item.id} 标签非法：${id}`);
  }
});

test('V52-4 伏笔：16 套 × 3 分支非空，延迟范围合法', async () => {
  const base = await loadBaseData();
  const seeds = base.singleTurnPool.delayedSeeds;
  assert.equal(seeds.length, 16);
  for (const seed of seeds) {
    assert.ok(seed.id && seed.name && seed.stage1);
    assert.ok(Number.isInteger(seed.minDelay) && Number.isInteger(seed.maxDelay));
    assert.ok(seed.minDelay >= 1 && seed.maxDelay >= seed.minDelay);
    for (const branch of ['warm', 'comedic', 'suspense']) {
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
  const runtime = getMergedRuntimeData(base, gs);
  const cs = getChatState(createMockHost());

  // 只开 cards：200 次绝不出现槽位/熔炉/错频/伏笔
  gs.dailySubModules = onlySub('cards');
  for (let i = 0; i < 200; i += 1) {
    const res = planSingleTurn(cs, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(i + 1) });
    if (!res.triggered) continue;
    assert.ok(['card'].includes(res.kind), `cards-only 抽到 ${res.kind}`);
    assert.equal(res.contrast, undefined);
    assert.equal(res.foreshadow, undefined);
  }

  // 只开 contrast：必定是错频
  gs.dailySubModules = onlySub('contrast');
  gs.contrastRate = 0.5;
  for (let i = 0; i < 50; i += 1) {
    const res = planSingleTurn(cs, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(i + 100) });
    assert.equal(res.triggered, true);
    assert.equal(res.kind, 'contrast');
  }

  // 只开 negativeConstraints：修饰层绝不单独产出
  gs.dailySubModules = onlySub('negativeConstraints');
  gs.negativeConstraintRate = 1;
  const res = planSingleTurn(cs, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(7) });
  assert.equal(res.triggered, false);
});

test('V52-7 5 条核心轨全关：日常安全空跑、不抛错', async () => {
  const base = await loadBaseData();
  const gs = settings();
  const runtime = getMergedRuntimeData(base, gs);
  const cs = getChatState(createMockHost());
  gs.dailySubModules = {
    cards: false, slots: false, furnace: false, contrast: false, foreshadowing: false, negativeConstraints: true,
  };
  for (let i = 0; i < 20; i += 1) {
    const res = planSingleTurn(cs, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(i + 1) });
    assert.equal(res.triggered, false);
    assert.equal(res.reason, 'daily_all_off');
  }
});

test('V52-8 Prompt 预算铁律：恒为 1 个核心产出 + ≤1 条减法禁令', async () => {
  const base = await loadBaseData();
  const gs = settings({ negativeConstraintRate: 1 });
  const runtime = getMergedRuntimeData(base, gs);
  const cs = getChatState(createMockHost());
  let cores = 0;
  let subtracts = 0;
  for (let i = 0; i < 200; i += 1) {
    const res = planSingleTurn(cs, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(i + 1) });
    if (!res.triggered) continue;
    const cue = composeCuePrompt({ singleDecision: res, directiveStrength: 'standard' });
    assert.ok(cue.length <= 260, `cue 超预算：${cue.length}`);
    const coreMarkers = (cue.match(/具体演出要求/g) || []).length;
    assert.equal(coreMarkers, 1, `必须恰好 1 个核心产出：${cue}`);
    const subMarkers = (cue.match(/导演减法/g) || []).length;
    assert.ok(subMarkers <= 1, `减法禁令最多 1 条：${cue}`);
    cores += 1;
    subtracts += subMarkers;
  }
  assert.ok(cores > 100);
  assert.ok(subtracts > 0, '减法概率 100% 时至少应挂上一次');
});

test('V52-9 错频本地按概率老实触发：高危/深色氛围下绝不自动静默', async () => {
  const base = await loadBaseData();
  const gs = settings({ contrastRate: 0.5 });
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
  const gs = settings({ contrastRate: 0.5 });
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
  gs.negativeConstraintRate = 1;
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
