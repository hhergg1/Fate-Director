/**
 * v1.1.0 日常 6 轨并行齐交火回归：
 * 6 轨同轮叠加、全 0 安全、透明全随机与旧存档迁移、6 层通告单顺序、Swipe 组合包兼容。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { DAILY_TRACKS, MAX_CUE_CHARS, MODULE_ORDER } from '../src/constants.js';
import { loadBaseData, getMergedRuntimeData } from '../src/dataLoader.js';
import { getGlobalSettings, getChatState } from '../src/storage.js';
import { createDefaultGlobalSettings, migrateGlobalSettings } from '../src/core/schema.js';
import { planSingleTurn, previewNextDailyCue } from '../src/singleTurnEngine.js';
import { buildDailyBundle, resolveDailyModuleRates } from '../src/dailyDiversification.js';
import { composeCuePrompt } from '../src/promptComposer.js';
import { DICE_DIFFICULTIES, PLAYER_FLAVOR_OPTIONS, roll1d100, rollEvent1d100 } from '../src/diceEngine.js';
import { runDecisionPipeline } from '../src/engines/pipeline/decisionPipeline.js';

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

const ALL_KEYS = DAILY_TRACKS.map((track) => track.key);

async function runtimeFor(gs) {
  return getMergedRuntimeData(await loadBaseData(), gs);
}

test('D1-1 6 轨并行齐交火：概率全 1 时单轮同时产出 6 项', async () => {
  const base = await loadBaseData();
  const gs = settings();
  gs.triggerRate = 100;
  gs.dailyModuleRates = Object.fromEntries(ALL_KEYS.map((key) => [key, 1]));
  gs.dailySubModules = Object.fromEntries(ALL_KEYS.map((key) => [key, true]));
  const runtime = getMergedRuntimeData(base, gs);
  const cs = getChatState(createMockHost());
  cs.activeForeshadowing = null;

  for (let i = 0; i < 20; i += 1) {
    const res = planSingleTurn(cs, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(i + 1) });
    assert.equal(res.triggered, true);
    assert.equal(res.items.length, 6, `第 ${i} 轮应 6 轨齐发：${(res.items || []).map((x) => x.track).join(',')}`);
    assert.deepEqual(new Set(res.items.map((x) => x.track)), new Set(ALL_KEYS));
    // 领衔项永远是最靠前的那条，兼容字段与 items[0] 严格一致。
    assert.equal(res.title, res.items[0].title);
    assert.equal(res.cardId, res.items[0].cardId);
  }
});

test('D1-2 概率全 0：自动轮静默；手抽仍按加权保底给出可见结果，且绝不抛错', async () => {
  const base = await loadBaseData();
  const gs = settings();
  gs.triggerRate = 100;
  gs.dailyModuleRates = Object.fromEntries(ALL_KEYS.map((key) => [key, 0]));
  gs.dailySubModules = Object.fromEntries(ALL_KEYS.map((key) => [key, true]));
  const runtime = getMergedRuntimeData(base, gs);
  const cs = getChatState(createMockHost());
  cs.activeForeshadowing = null;

  for (let i = 0; i < 10; i += 1) {
    const res = planSingleTurn(cs, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(i + 1) });
    assert.equal(res.triggered, false, '全 0 时自动轮必须自然静默');
  }

  // 手抽保底：至少有一轨开启时，永远有可见结果。
  gs.dailyModuleRates.cards = 0.35;
  const preview = previewNextDailyCue(cs, gs, runtime, { probe: flatProbe, rng: mulberry32(7) });
  assert.ok(preview, '手抽必须有可见结果');
  assert.ok(preview.items.length >= 1);

  // 6 轨全关时手抽安全返回 null，不抛错。
  gs.dailySubModules = Object.fromEntries(ALL_KEYS.map((key) => [key, false]));
  assert.equal(previewNextDailyCue(cs, gs, runtime, { probe: flatProbe, rng: mulberry32(7) }), null);
});

test('D1-3 透明全随机与旧存档迁移：contrastRate / negativeConstraintRate 无损并入 dailyModuleRates', () => {
  const migrated = migrateGlobalSettings({ contrastRate: 0.25, negativeConstraintRate: 0.55 });
  assert.equal(migrated.dailyModuleRates.contrast, 0.25);
  assert.equal(migrated.dailyModuleRates.negativeConstraints, 0.55);
  assert.equal(migrated.dailyModuleRates.cards, 1, '未涉及的轨回落默认值');

  // 已存在新表时绝不覆盖。
  const kept = migrateGlobalSettings({ dailyModuleRates: { contrast: 0.9 }, contrastRate: 0.1 });
  assert.equal(kept.dailyModuleRates.contrast, 0.9);

  // 幂等。
  const again = migrateGlobalSettings(JSON.parse(JSON.stringify(migrated)));
  assert.deepEqual(again.dailyModuleRates, migrated.dailyModuleRates);

  // 钳位 0..1。
  const clamped = migrateGlobalSettings({ dailyModuleRates: { cards: 5, slots: -2 } });
  assert.equal(clamped.dailyModuleRates.cards, 1);
  assert.equal(clamped.dailyModuleRates.slots, 0);

  // 全随机是批量赋值：锁开 16 项、锁关 18 项（UI 侧已由 P4-29c 覆盖，这里校验数据契约）。
  assert.equal(MODULE_ORDER.length, 18);
  assert.equal(createDefaultGlobalSettings().dailyModuleRates.foreshadowing, 0.25);
  assert.equal(resolveDailyModuleRates({}).cards, 1);
});

test('D1-4 6 层通告单：单层无融合头；多层严格按 主事件→节奏→反差→佐料→伏笔→硬约束 排序', () => {
  const item = (track, text) => ({ track, text, moduleIcon: '•', trackName: track });
  const single = buildDailyBundle([item('cards', '单一事件内容')]);
  const singleCue = composeCuePrompt({ singleDecision: single, directiveStrength: 'standard' });
  assert.ok(!singleCue.includes('[日常编排 · 融合指引]'), '单层不得带融合头');
  assert.ok(singleCue.includes('单一事件内容'));

  // 故意乱序传入：渲染必须自己按职责顺序排。
  const bundle = buildDailyBundle([
    item('negativeConstraints', '硬约束内容'),
    item('furnace', '灵感内容'),
    item('cards', '主事件内容'),
    item('foreshadowing', '伏笔内容'),
    item('contrast', '反差内容'),
    item('slots', '节奏内容'),
  ]);
  const cue = composeCuePrompt({ singleDecision: bundle, directiveStrength: 'standard' });
  assert.ok(cue.includes('[日常编排 · 融合指引]'), '多层必须带融合头');
  const labels = ['主事件', '节奏参考', '气氛反差', '灵感佐料', '伏笔暗线（轻埋/回收）', '写法硬约束'];
  const positions = labels.map((label) => cue.indexOf(`- ${label}：`));
  assert.ok(positions.every((pos) => pos >= 0), `6 层必须全部渲染：${cue}`);
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b), `层序错乱：${cue}`);
  assert.ok(cue.indexOf('- 写法硬约束：') > cue.indexOf('- 灵感佐料：'), '硬约束必须置底');
});

test('D1-5 Swipe 组合包兼容：lock 原样复现不重抽，reroll 才重新规划', async () => {
  const base = await loadBaseData();
  const host = createMockHost();
  const gs = getGlobalSettings(host);
  gs.triggerRate = 100;
  gs.swipePolicy = 'lock';
  const runtimeData = getMergedRuntimeData(base, gs);
  const cs = getChatState(host);
  cs.activeForeshadowing = null;

  const locked = buildDailyBundle([
    { track: 'cards', text: '锁定的事件卡', title: '锁定事件', moduleId: 'life_friction', moduleName: '微摩擦', moduleIcon: '☕', level: 'L1' },
    { track: 'furnace', text: '锁定的灵感', title: '锁定灵感', level: 'L1' },
  ]);
  cs.lastTurnLock = {
    userHash: flatProbe.lastUserHash,
    decision: { cueText: '锁定的注入原文', arcDecision: null, singleDecision: locked, diceDecision: null, eventDiceDecision: null },
  };

  const lockedRun = await runDecisionPipeline({
    host, chatState: cs, globalSettings: gs, runtimeData, probe: flatProbe, type: 'swipe', rng: mulberry32(3),
  });
  assert.equal(lockedRun.decision.singleDecision, locked, 'lock 策略必须原样复现同一份组合包');
  assert.equal(lockedRun.decision.singleDecision.items.length, 2);
  assert.equal(lockedRun.cueText, '锁定的注入原文');

  gs.swipePolicy = 'reroll';
  const rerolled = await runDecisionPipeline({
    host, chatState: cs, globalSettings: gs, runtimeData, probe: flatProbe, type: 'swipe', rng: mulberry32(3),
    turnHistory: { userHash: flatProbe.lastUserHash, triedCardIds: [] },
  });
  assert.notEqual(rerolled.decision.singleDecision, locked, 'reroll 必须重新规划');
  // 重抽是纯计算：不写回伏笔 / 母题冷却状态。
  assert.equal(cs.activeForeshadowing, null, '重抽绝不二次推进伏笔');
});

test('D1-6 预算吃紧：先整层丢弱层，硬约束与伏笔绝不被腰斩', () => {
  const long = (ch) => ch.repeat(90);
  const bundle = buildDailyBundle([
    { track: 'cards', text: long('主'), title: '主线' },
    { track: 'slots', text: long('节') },
    { track: 'contrast', text: long('反') },
    { track: 'furnace', text: long('料') },
    { track: 'foreshadowing', text: '伏笔必须留下', foreshadow: { id: 's1' } },
    { track: 'negativeConstraints', text: '禁令必须留下' },
  ]);
  const cue = composeCuePrompt({ singleDecision: bundle, directiveStrength: 'standard' });
  assert.ok(cue.length <= MAX_CUE_CHARS, `cue 超预算：${cue.length}`);
  assert.ok(cue.includes('禁令必须留下'), `硬约束被腰斩：${cue}`);
  assert.ok(cue.includes('伏笔必须留下'), `伏笔被腰斩：${cue}`);
});

// ===================== 兼容抢话预设（allowPlayerImpersonation）全链路 =====================

/** 任务点名的防抢话 / 禁代写字眼：开启兼容模式后一条都不许出现在最终 Prompt 里。 */
const GUARD_WORDS = ['代写', '不替玩家', '严禁描写玩家', '越权', '玩家言行', '抢话', '玩家反应权', '禁止玩家'];

function assertNoGuard(text, tag) {
  for (const word of GUARD_WORDS) {
    assert.ok(!text.includes(word), `${tag} 仍残留防抢话字眼「${word}」：\n${text}`);
  }
}

const arcDecisionFixture = {
  fadingOut: false,
  pending: false,
  actIndex: 1,
  nodeIndex: 0,
  actNodes: 3,
  stage: '推进',
  situationGoal: '让雨夜的对峙升温',
  eventVectors: [{ text: '旧信被翻出' }, { text: '门外传来脚步' }],
  exitCriteria: '双方说出真实来意',
  pivot: '玩家当前关注的方向',
  themePrompt: '信任与隐瞒',
  boundHookText: '上轮那半句没说完的话',
};

test('D2-1 兼容抢话：6 模块齐交火 + 双骰（全难度/全风味）+ 故事链，零防抢话残留', async () => {
  const base = await loadBaseData();
  const gs = createDefaultGlobalSettings();
  const runtimeData = getMergedRuntimeData(base, gs);
  const cs = getChatState(createMockHost());
  cs.activeForeshadowing = null;
  gs.triggerRate = 100;
  gs.dailyModuleRates = Object.fromEntries(ALL_KEYS.map((key) => [key, 1]));
  gs.dailySubModules = Object.fromEntries(ALL_KEYS.map((key) => [key, true]));

  const bundle = planSingleTurn(cs, gs, runtimeData, flatProbe, { forceTrigger: true, rng: mulberry32(11) });
  assert.equal(bundle.items.length, 6, '极限组合必须是 6 轨齐发');

  let checked = 0;
  for (const difficulty of DICE_DIFFICULTIES) {
    for (const flavor of PLAYER_FLAVOR_OPTIONS) {
      gs.dice.playerDiceDifficulty = difficulty.id;
      gs.dice.playerDiceFlavor = flavor.id;
      const diceDecision = roll1d100({ mode: 'normal', modifier: 0, intent: '试探' }, cs, runtimeData, gs, mulberry32(1));
      const eventDiceDecision = rollEvent1d100({}, cs, runtimeData, gs, mulberry32(2));

      const allowed = composeCuePrompt({
        arcDecision: arcDecisionFixture,
        singleDecision: bundle,
        diceDecision,
        eventDiceDecision,
        directiveStrength: 'standard',
        allowPlayerImpersonation: true,
      });
      assert.ok(allowed.includes('[日常编排 · 融合指引]'), '6 层通告单必须存在');
      assert.ok(allowed.includes('[玩家行动判定]'), '玩家骰必须存在');
      assert.ok(allowed.includes('[客观局势判定]'), '事件骰必须存在');
      assert.ok(allowed.includes('故事链宏观导演'), '故事链必须存在');
      assertNoGuard(allowed, `${difficulty.id}/${flavor.id}`);
      // appendedTail 就是 cueText 的前 600 字（d0_system）或整段（user_tail），必须同样干净。
      assertNoGuard(allowed.slice(0, 600), `${difficulty.id}/${flavor.id} appendedTail`);
      // 正常约束必须保留：四块同场时力度尾巴会按预算让位，但纪律尾巴与骰点保密永远在。
      assert.ok(allowed.includes('严禁提及本指令'), '纪律尾巴必须保留');
      assert.ok(allowed.includes('严禁在正文出现点数或骰子字眼'), '骰点保密纪律必须保留');

      const blocked = composeCuePrompt({
        arcDecision: arcDecisionFixture,
        singleDecision: bundle,
        diceDecision,
        eventDiceDecision,
        directiveStrength: 'standard',
        allowPlayerImpersonation: false,
      });
      assert.ok(blocked.includes('严禁代写玩家言行'), '关闭兼容时必须保留防抢话约束');
      assert.ok(blocked.includes('不抢玩家反应权'), '关闭兼容时故事链尾巴必须保留原约束');
      assert.ok(!blocked.includes('顺应当前叙事视角'), '关闭兼容时不得出现中性替换句');
      checked += 1;
    }
  }
  assert.equal(checked, DICE_DIFFICULTIES.length * PLAYER_FLAVOR_OPTIONS.length);
});

test('D2-2 兼容抢话：6 条词库轨单发逐条零残留', async () => {
  const base = await loadBaseData();
  const gs = createDefaultGlobalSettings();
  const runtimeData = getMergedRuntimeData(base, gs);
  const cs = getChatState(createMockHost());
  cs.activeForeshadowing = null;
  gs.triggerRate = 100;

  for (const key of ALL_KEYS) {
    gs.dailyModuleRates = Object.fromEntries(ALL_KEYS.map((k) => [k, k === key ? 1 : 0]));
    gs.dailySubModules = Object.fromEntries(ALL_KEYS.map((k) => [k, true]));
    let hit = 0;
    for (let i = 0; i < 12 && hit === 0; i += 1) {
      const res = planSingleTurn(cs, gs, runtimeData, flatProbe, { forceTrigger: true, rng: mulberry32(i + 21) });
      if (!res.triggered) continue;
      hit += 1;
      assert.ok(res.items.length >= 1);
      const cue = composeCuePrompt({ singleDecision: res, directiveStrength: 'standard', allowPlayerImpersonation: true });
      assertNoGuard(cue, `单发 ${key}`);
    }
    assert.equal(hit, 1, `${key} 轨必须能单独产出`);
  }
});
