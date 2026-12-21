/**
 * v1.5 第 7 板块「叙事镜头」回归：
 * 七板块命名唯一、open 阀位真实抽选、4 轮去重、escort/blend 让路、
 * 三开关清零、决策模型配额不变。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DAILY_SECTION_META,
  DAILY_SECTION_META_BY_TRACK,
  DAILY_TRACKS,
} from '../src/constants.js';
import { loadBaseData, getMergedRuntimeData } from '../src/dataLoader.js';
import { getGlobalSettings, getChatState } from '../src/storage.js';
import { createDefaultChatState, createDefaultGlobalSettings } from '../src/core/schema.js';
import { planSingleTurn } from '../src/singleTurnEngine.js';
import {
  attachDailyVector,
  buildDailyBundle,
  buildDailyVectorDecision,
  toDailyBundleItem,
} from '../src/dailyDiversification.js';
import { composeCuePrompt } from '../src/promptComposer.js';
import { runDirectorBrain, BRAIN_MAX_QUESTIONS } from '../src/engines/pipeline/directorBrain.js';
import { clearDecisionFailureCooldown } from '../src/decisionGateway.js';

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
  lastUserHash: 'hash-vector',
};

function createMockHost() {
  return {
    chat: [{ is_user: true, mes: '我们继续聊聊吧。' }],
    chatMetadata: {},
    extensionSettings: {},
    extensionPrompts: {},
    extension_prompt_types: { IN_CHAT: 1 },
    groupId: null,
    groups: [],
    characters: [{ name: 'Alice', description: 'Calm maid.', personality: 'Rational' }],
    characterId: 0,
    setExtensionPrompt() {},
    saveSettingsDebounced() {},
    saveMetadata() {},
  };
}

const makeGs = (patch = {}) => Object.assign(getGlobalSettings(createMockHost()), patch);

const SIX_KEYS = DAILY_TRACKS.filter((track) => track.key !== 'vectors').map((track) => track.key);

async function runtimeFor(gs) {
  return getMergedRuntimeData(await loadBaseData(), gs);
}

function vectorOnlySetup() {
  const gs = makeGs();
  gs.triggerRate = 100;
  gs.dailyVectorEnabled = true;
  gs.dailyVectorChance = 100;
  gs.dailySubModules = Object.fromEntries(SIX_KEYS.map((key) => [key, false]));
  return gs;
}

test('V1 七板块命名唯一且覆盖全部日常轨道，旧命名无残留', () => {
  const expected = ['主题卡', '填空造句', '灵感碰撞', '错频反差', '分支伏笔', '叙事镜头', '导演减法'];
  assert.deepEqual(DAILY_SECTION_META.map((meta) => meta.name), expected);
  assert.equal(new Set(DAILY_SECTION_META.map((meta) => meta.sectionId)).size, 7, '板块 ID 不得重复');
  assert.deepEqual(
    DAILY_SECTION_META.map((meta) => meta.groupKey),
    ['spark', 'spark', 'spark', 'catalyst', 'catalyst', 'guardrail', 'guardrail'],
  );
  for (const track of DAILY_TRACKS) {
    assert.ok(DAILY_SECTION_META_BY_TRACK[track.key], `缺少 ${track.key} 的板块元数据`);
  }
  assert.equal(DAILY_SECTION_META_BY_TRACK.vectors.switchKey, 'dailyVectorEnabled');
  const names = DAILY_TRACKS.map((track) => track.name).join('|');
  for (const old of ['现成事件卡', '三段拼剧情', '双词给灵感', '气氛反差', '跨轮伏笔', '防套路禁令', '16维向量', '方向槽位']) {
    assert.ok(!names.includes(old), `旧命名残留：${old}`);
  }
});

test('V2 open 阀位下第 7 板块真实抽选，并生成可执行运镜文案', async () => {
  const gs = vectorOnlySetup();
  const runtime = await runtimeFor(gs);
  const cs = getChatState(createMockHost());
  cs.activeForeshadowing = null;

  const res = planSingleTurn(cs, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(1) });
  assert.equal(res.triggered, true);
  assert.deepEqual(res.items.map((item) => item.track), ['vectors']);
  const item = res.items[0];
  assert.match(item.text, /^叙事镜头（.+）：.+/);
  assert.ok(item.lens?.id && item.lens?.name, '必须携带维度 ID 与中文名');
  assert.equal(item.cardId, item.lens.id);
});

test('V3 连续 4 轮内不重复同一镜头维度', async () => {
  const gs = vectorOnlySetup();
  const runtime = await runtimeFor(gs);
  const cs = getChatState(createMockHost());
  cs.activeForeshadowing = null;
  const seen = [];
  for (let i = 0; i < 12; i += 1) {
    const res = planSingleTurn(cs, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(i + 3) });
    const item = res.items?.find((x) => x.track === 'vectors');
    assert.ok(item, `第 ${i + 1} 轮应抽到叙事镜头`);
    assert.ok(!seen.slice(-4).includes(item.cardId), `第 ${i + 1} 轮重复了 4 轮内的镜头 ${item.cardId}`);
    seen.push(item.cardId);
    cs.recentDailyVectorIds = [...cs.recentDailyVectorIds, item.cardId].slice(-4);
  }
  assert.equal(new Set(seen.slice(0, 5)).size, 5, '前 5 轮必须互不相同');
});

test('V4 概率 0 或开关关闭时绝不产出叙事镜头', async () => {
  const gs = vectorOnlySetup();
  const runtime = await runtimeFor(gs);
  const cs = getChatState(createMockHost());
  cs.activeForeshadowing = null;

  gs.dailyVectorChance = 0;
  for (let i = 0; i < 10; i += 1) {
    const res = planSingleTurn(cs, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(i + 11) });
    assert.ok(!(res.items || []).some((item) => item.track === 'vectors'));
  }

  gs.dailyVectorChance = 100;
  gs.dailyVectorEnabled = false;
  for (let i = 0; i < 10; i += 1) {
    const res = planSingleTurn(cs, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(i + 21) });
    assert.ok(!(res.items || []).some((item) => item.track === 'vectors'));
  }
});

test('V5 escort / blend 阀位自动让路，open 阀位才参与', async () => {
  const gs = makeGs();
  gs.triggerRate = 100;
  gs.dailyVectorChance = 100;
  gs.dailySubModules = Object.fromEntries(DAILY_TRACKS.map((track) => [track.key, true]));
  const runtime = await runtimeFor(gs);
  const cs = getChatState(createMockHost());
  cs.activeForeshadowing = null;

  for (const valveMode of ['escort', 'blend']) {
    for (let i = 0; i < 8; i += 1) {
      const res = planSingleTurn(cs, gs, runtime, flatProbe, { forceTrigger: true, valveMode, rng: mulberry32(i + 31) });
      assert.ok(!(res.items || []).some((item) => item.track === 'vectors'), `${valveMode} 阀位不得出叙事镜头`);
    }
  }
  const open = planSingleTurn(cs, gs, runtime, flatProbe, { forceTrigger: true, valveMode: 'open', rng: mulberry32(41) });
  assert.ok((open.items || []).some((item) => item.track === 'vectors'), 'open 阀位应参与');
});

test('V6 三开关关闭时已挂起 / 已锁定的叙事镜头不注入总令', () => {
  const dim = { id: 'F01', name: '角色内在起意', guide: '先拍对方的手，再拍表情。', weight: 16 };
  const bundle = buildDailyBundle([
    toDailyBundleItem('cards', {
      kind: 'card', cardId: 'x1', title: '微摩擦', cueText: '她把杯子推过来。',
      moduleName: '微摩擦', moduleIcon: '☕', level: 'L1',
    }),
    toDailyBundleItem('vectors', buildDailyVectorDecision(dim)),
  ]);
  const on = composeCuePrompt({ singleDecision: bundle });
  assert.ok(on.includes('叙事镜头（角色内在起意）'));

  const vectorOff = composeCuePrompt({
    singleDecision: { ...bundle, armedDaily: true },
    globalSettings: { ...createDefaultGlobalSettings(), dailyVectorEnabled: false },
  });
  assert.ok(!vectorOff.includes('叙事镜头（'), '关闭第 7 板块后挂起试演也不得注入');
  assert.ok(vectorOff.includes('她把杯子推过来。'), '其余轨道不受影响');

  const dailyOff = composeCuePrompt({
    singleDecision: bundle,
    globalSettings: createDefaultGlobalSettings(),
    chatState: { dailyEnabled: false },
  });
  assert.ok(!dailyOff.includes('叙事镜头（'));

  const masterOff = composeCuePrompt({
    singleDecision: bundle,
    globalSettings: { ...createDefaultGlobalSettings(), enabled: false },
  });
  assert.equal(masterOff, '', '总开关关闭必须严格 0 注入');
});

test('V7 attachDailyVector 不重复追加且尊重开关', async () => {
  const gs = vectorOnlySetup();
  const runtime = await runtimeFor(gs);
  const cs = getChatState(createMockHost());
  const dim = { id: 'F02', name: '关系张力', guide: '让两人距离先缩短再拉开。', weight: 10 };
  const withVector = buildDailyBundle([
    toDailyBundleItem('cards', { kind: 'card', cardId: 'x2', title: '事件', cueText: '内容', moduleName: '事件', moduleIcon: '🃏', level: 'L1' }),
    toDailyBundleItem('vectors', buildDailyVectorDecision(dim)),
  ]);
  const same = attachDailyVector(withVector, {
    chatState: cs, globalSettings: gs, runtimeData: runtime, rng: () => 0.1,
  });
  assert.equal(same, withVector, '已有镜头时不得重复追加');

  const cardOnly = buildDailyBundle([
    toDailyBundleItem('cards', { kind: 'card', cardId: 'x3', title: '事件', cueText: '内容', moduleName: '事件', moduleIcon: '🃏', level: 'L1' }),
  ]);
  const off = attachDailyVector(cardOnly, {
    chatState: cs, globalSettings: { ...gs, dailyVectorEnabled: false }, runtimeData: runtime, rng: () => 0.1,
  });
  assert.equal(off, cardOnly);
});

test('V8 第 7 板块开启时决策模型仍严格 1 次 HTTP、noul 题 ≤ 60', async () => {
  clearDecisionFailureCooldown();
  const base = await loadBaseData();
  const gs = createDefaultGlobalSettings();
  gs.enabled = true;
  gs.triggerRate = 100;
  gs.dailySelectorMode = 'decision';
  gs.dailyVectorEnabled = true;
  gs.dailyVectorChance = 100;
  gs.dailySubModules = Object.fromEntries(DAILY_TRACKS.map((track) => [track.key, true]));
  gs.decision = {
    ...gs.decision,
    enabled: true,
    providerId: 'subq',
    apiKey: 'test-key',
    apiKeysByProvider: { subq: 'test-key' },
    modelsByProvider: { subq: 'subq-snap-1.3' },
    model: 'subq-snap-1.3',
  };
  const cs = createDefaultChatState();
  for (const id of Object.keys(cs.blocks || {})) cs.blocks[id] = 'x1';
  const runtime = getMergedRuntimeData(base, gs);
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    const answers = {};
    for (const qid of Object.keys(body.questions || {})) answers[qid] = { noul: 0.2 };
    return { ok: true, status: 200, json: async () => ({ answers }) };
  };
  const res = await runDirectorBrain({
    host: { chat: [{ is_user: true, mes: '我们继续。' }] },
    chatState: cs,
    globalSettings: gs,
    runtimeData: runtime,
    probe: flatProbe,
    fetchImpl,
    rng: () => 0.5,
  });
  assert.ok(res);
  assert.equal(calls.length, 1, '四合一必须只发一次 HTTP');
  const questions = calls[0].questions || {};
  const ids = Object.keys(questions);
  assert.ok(ids.length <= BRAIN_MAX_QUESTIONS, `题数超限：${ids.length}`);
  assert.ok(ids.every((id) => questions[id].type === 'noul'));
  assert.ok(!ids.some((id) => /vector|lens/i.test(id)), '第 7 板块不得占用决策模型题额');
});
