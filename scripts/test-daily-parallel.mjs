/**
 * v1.1.0 日常 6 轨并行齐交火回归：
 * 6 轨同轮叠加、全 0 安全、透明全随机与旧存档迁移、6 层通告单顺序、Swipe 组合包兼容。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { DAILY_TRACKS, MODULE_ORDER } from '../src/constants.js';
import { loadBaseData, getMergedRuntimeData } from '../src/dataLoader.js';
import { getGlobalSettings, getChatState } from '../src/storage.js';
import { createDefaultGlobalSettings, migrateGlobalSettings } from '../src/core/schema.js';
import { planSingleTurn, previewNextDailyCue, resolveActiveDomains } from '../src/singleTurnEngine.js';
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

test('D1-1 7 轨独立齐交火：概率全 1 时单轮同时产出 7 项', async () => {
  const base = await loadBaseData();
  const gs = settings();
  gs.triggerRate = 100;
  gs.dailyVectorChance = 100;
  gs.dailyModuleRates = Object.fromEntries(ALL_KEYS.map((key) => [key, 1]));
  gs.dailySubModules = Object.fromEntries(ALL_KEYS.map((key) => [key, true]));
  const runtime = getMergedRuntimeData(base, gs);
  const cs = getChatState(createMockHost());
  cs.activeForeshadowing = null;

  for (let i = 0; i < 20; i += 1) {
    const res = planSingleTurn(cs, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(i + 1) });
    assert.equal(res.triggered, true);
    assert.equal(res.items.length, ALL_KEYS.length, `第 ${i} 轮应 7 轨齐发：${(res.items || []).map((x) => x.track).join(',')}`);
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
  gs.dailyVectorChance = 0;
  gs.dailyModuleRates = Object.fromEntries(ALL_KEYS.map((key) => [key, 0]));
  gs.dailySubModules = Object.fromEntries(ALL_KEYS.map((key) => [key, true]));
  const runtime = getMergedRuntimeData(base, gs);
  const cs = getChatState(createMockHost());
  cs.activeForeshadowing = null;

  for (let i = 0; i < 10; i += 1) {
    const res = planSingleTurn(cs, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(i + 1) });
    assert.equal(res.triggered, false, '全 0 时自动轮必须自然静默');
    assert.equal(res.reason, 'empty_pool');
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
  assert.equal(MODULE_ORDER.length, 24);
  assert.equal(createDefaultGlobalSettings().dailyModuleRates.foreshadowing, 0.3);
  assert.equal(resolveDailyModuleRates({}).cards, 1);
});

test('D1-4 五段总令中的日常段：单层用日常火花，多层齐发按固定轨序渲染，硬约束移入导演守则', () => {
  const item = (track, text) => ({ track, text, moduleIcon: '•', trackName: track });
  const single = buildDailyBundle([item('cards', '单一事件内容')]);
  const singleCue = composeCuePrompt({ singleDecision: single, directiveStrength: 'standard' });
  assert.ok(!singleCue.includes('【日常协同催化（节流混音）】'), '单层不得冒充混音态');
  assert.ok(singleCue.includes('【本轮日常火花】'), '单层必须渲染日常火花段');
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
  assert.ok(cue.includes('【本轮日常七轨交火】'), '多层必须走七轨齐发段');
  const labels = ['- 主题卡：', '- 填空造句：', '- 错频反差：', '- 灵感碰撞（仅神态/措辞）：', '- 分支伏笔：'];
  const positions = labels.map((label) => cue.indexOf(label));
  assert.ok(positions.every((pos) => pos >= 0), `日常多轨必须全部渲染：${cue}`);
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b), `层序错乱：${cue}`);
  assert.ok(cue.includes('【导演守则】'), '导演守则必须存在');
  assert.ok(cue.indexOf('✂️ 硬约束「') > cue.indexOf('【导演守则】'), '硬约束必须移入导演守则');
  assert.ok(cue.includes('硬约束内容'));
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
  // 新架构只锁定日常/骰子决策，再由统一总令 composer 重新渲染，不再沿用旧 cue 字符串。
  assert.ok(lockedRun.cueText.includes('锁定的事件卡'), '锁定卡内容必须保留');
  assert.ok(lockedRun.cueText.includes('锁定的灵感'), '锁定组合包其它条目必须保留');
  assert.notEqual(lockedRun.cueText, '锁定的注入原文');

  gs.swipePolicy = 'reroll';
  const rerolled = await runDecisionPipeline({
    host, chatState: cs, globalSettings: gs, runtimeData, probe: flatProbe, type: 'swipe', rng: mulberry32(3),
    turnHistory: { userHash: flatProbe.lastUserHash, triedCardIds: [] },
  });
  assert.notEqual(rerolled.decision.singleDecision, locked, 'reroll 必须重新规划');
  // 重抽是纯计算：不写回伏笔 / 母题冷却状态。
  assert.equal(cs.activeForeshadowing, null, '重抽绝不二次推进伏笔');
});

test('D1-6 长文多层：统一总令不腰斩伏笔与硬约束（整份报告预算由 reportBudget 单独守护）', () => {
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
  assert.ok(cue.includes('禁令必须留下'), `硬约束被腰斩：${cue}`);
  assert.ok(cue.includes('伏笔必须留下'), `伏笔被腰斩：${cue}`);
  assert.ok(cue.includes('【导演守则】'));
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
  subState: 'play_weave',
  actNumber: 1,
  beatIndex: 1,
  beatCount: 3,
  phase: 'P2',
  beatTitle: '对峙试探',
  arcGravity: '让雨夜的对峙升温',
  structuralTask: '把试探推向明面',
  primaryCard: { text: '旧信被翻出' },
  secondaryCard: { text: '门外传来脚步' },
  vectorCard: { dimId: 'V04', dimName: '对话力学', text: '答非所问但顺着自己思路自然接下' },
  twistAction: null,
  endingTone: 'open_hook',
  endingToneName: '留白暗钩',
  endingToneCue: '留一缕问号',
  endingToneIcon: '🪝',
  onionLockMode: 'full',
  beatFocusNote: '',
  isFinalStage: false,
  isPureSolo: false,
};

test('D2-1 兼容抢话：7 模块齐交火 + 双骰（全难度/全风味）+ 故事链，零防抢话残留', async () => {
  const base = await loadBaseData();
  const gs = createDefaultGlobalSettings();
  const runtimeData = getMergedRuntimeData(base, gs);
  const cs = getChatState(createMockHost());
  cs.activeForeshadowing = null;
  gs.triggerRate = 100;
  gs.dailyVectorChance = 100;
  gs.dailyModuleRates = Object.fromEntries(ALL_KEYS.map((key) => [key, 1]));
  gs.dailySubModules = Object.fromEntries(ALL_KEYS.map((key) => [key, true]));

  const bundle = planSingleTurn(cs, gs, runtimeData, flatProbe, { forceTrigger: true, rng: mulberry32(11) });
  assert.equal(bundle.items.length, ALL_KEYS.length, '极限组合必须是 7 轨齐发');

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
      assert.ok(allowed.includes('【本轮日常七轨交火】'), '七轨日常段必须存在');
      assert.ok(allowed.includes('【玩家行动裁决】'), '玩家骰必须存在');
      assert.ok(allowed.includes('【事件走势判定】'), '事件骰必须存在');
      assert.ok(allowed.includes('【宏观主线节奏'), '故事链必须存在');
      assert.ok(allowed.includes('【导演守则】'), '导演守则必须存在');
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

  // 禁令是「附带」层：单独开启时不产出（见 D3-2 的叠加断言），其余 5 轨必须能单独产出。
  for (const key of ALL_KEYS.filter((k) => k !== 'negativeConstraints')) {
    gs.dailyModuleRates = Object.fromEntries(ALL_KEYS.map((k) => [k, k === key ? 1 : 0]));
    gs.dailyVectorChance = key === 'vectors' ? 100 : 0;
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

// ===================== 防串味域绑定（Domain Binding） =====================

function allBlocksOff(cs) {
  cs.blocks = Object.fromEntries(MODULE_ORDER.map((m) => [m.id, 'off']));
}

const domainCtx = (activeDomains, isPureSolo = false) => ({ activeModules: [], activeDomains, isPureSolo });

test('D3-1 resolveActiveDomains：权重 / 屏蔽 / 纯独处三态判定', () => {
  const weights = { life_friction: 'x1', combat_tactic: 'x2', nsfw_play: 'off', solo_ambient: 'blocked' };
  const res = resolveActiveDomains(weights);
  assert.deepEqual(res.activeModules, ['life_friction', 'combat_tactic']);
  assert.deepEqual([...res.activeDomains].sort(), ['life', 'world']);
  assert.equal(res.isPureSolo, false);

  const solo = resolveActiveDomains({ solo_ambient: 'x1' });
  assert.equal(solo.isPureSolo, true, '只开单人独处才是纯独处态');
  assert.deepEqual(solo.activeDomains, ['world']);
  assert.equal(resolveActiveDomains({}).isPureSolo, false);
});

test('D3-2 防串味：只开日常轻喜剧模块时 200 连抽零战斗/惊悚/亲密串入', async () => {
  const base = await loadBaseData();
  const gs = createDefaultGlobalSettings();
  const runtimeData = getMergedRuntimeData(base, gs);
  const cs = getChatState(createMockHost());
  cs.activeForeshadowing = null;
  gs.triggerRate = 100;
  gs.dailyModuleRates = { cards: 1, slots: 1, furnace: 1, contrast: 1, foreshadowing: 0, negativeConstraints: 1 };
  gs.dailySubModules = { cards: true, slots: true, furnace: true, contrast: true, foreshadowing: false, negativeConstraints: true };
  gs.dailyVectorEnabled = false;
  allBlocksOff(cs);
  for (const id of ['life_friction', 'human_quirk', 'slice_vibe', 'comedy_chaos', 'banter_turn', 'coop_craft']) cs.blocks[id] = 'x1';
  const ctx = domainCtx(['life']);

  let slots = 0;
  let furnaces = 0;
  let contrasts = 0;
  let constraints = 0;
  for (let i = 0; i < 200; i += 1) {
    const res = planSingleTurn(cs, gs, runtimeData, flatProbe, { forceTrigger: true, rng: mulberry32(i + 1) });
    if (!res.triggered) continue;
    for (const item of res.items) {
      if (item.track === 'cards') {
        assert.equal(MODULE_ORDER.find((m) => m.id === item.moduleId)?.domain, 'life', `事件卡串入 ${item.moduleId}`);
      }
      if (item.track === 'slots') {
        slots += 1;
        assert.ok(item.slotDomains.includes('life'), `槽位串味：${item.slotDomains}`);
      }
      if (item.track === 'furnace') {
        furnaces += 1;
        assert.ok(['general', 'craft'].includes(item.furnaceTrack), `熔炉串轨：${item.furnaceTrack}`);
      }
      if (item.track === 'contrast') {
        contrasts += 1;
        const domains = item.contrast?.domains || [];
        assert.ok(domains.includes('*') || domains.includes('life'), `错频串味：${domains}`);
        assert.ok(!/亲密|擦边|战术|惊悚/.test(item.text), `错频内容串味：${item.text}`);
      }
      if (item.track === 'negativeConstraints') {
        constraints += 1;
        const domains = item.subtraction?.domains || ['*'];
        assert.ok(domains.includes('*') || domains.includes('life'), `减法串味：${domains}`);
        assert.ok(!['sub_29', 'sub_30', 'sub_31', 'sub_32', 'sub_33', 'sub_34', 'sub_35', 'sub_36', 'sub_37', 'sub_38', 'sub_39', 'sub_40'].includes(item.subtraction?.id), `抽到域外减法：${item.subtraction?.id}`);
      }
    }
  }
  assert.ok(slots > 0 && furnaces > 0 && contrasts > 0 && constraints > 0, '四条轨都必须真实跑到');
});

test('D3-3 纯单人独处态：槽位只出独处模板、熔炉只走旅途轨、错频不吃通用池', async () => {
  const base = await loadBaseData();
  const gs = createDefaultGlobalSettings();
  const runtimeData = getMergedRuntimeData(base, gs);
  const cs = getChatState(createMockHost());
  cs.activeForeshadowing = null;
  gs.triggerRate = 100;
  gs.dailyModuleRates = { cards: 1, slots: 1, furnace: 1, contrast: 1, foreshadowing: 0, negativeConstraints: 0 };
  gs.dailySubModules = { cards: true, slots: true, furnace: true, contrast: true, foreshadowing: false, negativeConstraints: false };
  allBlocksOff(cs);
  cs.blocks.solo_ambient = 'x1';
  // 纯独处场景：soloScene 必须为真，否则 solo_only 模块会被上下文资格过滤器挡掉。
  const soloProbe = { ...flatProbe, soloScene: true };

  let slotHits = 0;
  let furnaceHits = 0;
  let contrastHits = 0;
  for (let i = 0; i < 100; i += 1) {
    const res = planSingleTurn(cs, gs, runtimeData, soloProbe, { forceTrigger: true, rng: mulberry32(i + 9) });
    if (!res.triggered) continue;
    for (const item of res.items) {
      if (item.track === 'slots') {
        slotHits += 1;
        assert.equal(item.slotAllowSolo, true, `纯独处抽到多人模板：${item.title}`);
        assert.ok(item.slotDomains.includes('world'), `纯独处只允许 world 域：${item.slotDomains}`);
      }
      if (item.track === 'furnace') {
        furnaceHits += 1;
        assert.equal(item.furnaceTrack, 'journey', `纯独处只走旅途轨：${item.furnaceTrack}`);
      }
      if (item.track === 'contrast') {
        contrastHits += 1;
        assert.ok((item.contrast?.domains || []).includes('world'), `纯独处不得吃通用错频：${item.contrast?.domains}`);
      }
    }
  }
  assert.ok(slotHits > 0 && furnaceHits > 0 && contrastHits > 0, `三条轨都必须真实跑到（slots=${slotHits} furnace=${furnaceHits} contrast=${contrastHits}）`);
});

test('D3-4 危机 + 战术同开：世界域专属槽位 / 熔炉 / 伏笔 / 减法全部可达', async () => {
  const base = await loadBaseData();
  const gs = createDefaultGlobalSettings();
  const runtimeData = getMergedRuntimeData(base, gs);
  const cs = getChatState(createMockHost());
  cs.activeForeshadowing = null;
  gs.triggerRate = 100;
  gs.dailyModuleRates = { cards: 1, slots: 1, furnace: 1, contrast: 1, foreshadowing: 1, negativeConstraints: 1 };
  gs.dailySubModules = { cards: true, slots: true, furnace: true, contrast: true, foreshadowing: true, negativeConstraints: true };
  allBlocksOff(cs);
  cs.blocks.crisis_eerie = 'x1';
  cs.blocks.combat_tactic = 'x1';

  const furnaceTracks = new Set();
  const slotDomains = new Set();
  const constraintIds = new Set();
  let seedPlanted = 0;
  for (let i = 0; i < 160; i += 1) {
    const res = planSingleTurn(cs, gs, runtimeData, flatProbe, { forceTrigger: true, rng: mulberry32(i + 31) });
    if (!res.triggered) continue;
    for (const item of res.items) {
      if (item.track === 'furnace') furnaceTracks.add(item.furnaceTrack);
      if (item.track === 'slots') for (const d of item.slotDomains) slotDomains.add(d);
      if (item.track === 'negativeConstraints') constraintIds.add(item.subtraction?.id);
      if (item.track === 'foreshadowing' && item.foreshadowPlanted) seedPlanted += 1;
    }
  }
  assert.ok([...furnaceTracks].every((k) => ['combat', 'journey'].includes(k)), `熔炉应落在战斗/旅途：${[...furnaceTracks]}`);
  assert.ok(slotDomains.has('world'), '必须能命中世界域槽位');
  assert.ok([...constraintIds].some((id) => /^sub_(29|3[0-5])$/.test(id || '')), `必须能命中战斗/惊悚专属减法：${[...constraintIds]}`);
  assert.ok(seedPlanted > 0, '必须能埋下伏笔');
});
