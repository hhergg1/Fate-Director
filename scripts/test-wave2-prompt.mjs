/**
 * Wave 2 Prompt 防复述/防隐喻转译约束与零注入回归。
 * - 有内容时，两种兼容模式都携带同一条“导演方向只内化、不复述/拆解/隐喻化”纪律。
 * - 总开关、日常、故事链暂停/未开拍、skipNextTurn 路径在 composer/pipeline/预览/生命周期均无注入。
 * - 不把外部 <xxs_postscript_cont> 当本插件模板，不清理外部槽位，不引入回退。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { clearDataCache, getMergedRuntimeData, loadBaseData } from '../src/dataLoader.js';
import { getChatState, getGlobalSettings } from '../src/storage.js';
import { createDefaultGlobalSettings, migrateGlobalSettings } from '../src/core/schema.js';
import { PROMPT_TAG } from '../src/constants.js';
import { createLifecycleController } from '../src/lifecycle.js';
import { composeDirectorPrompt } from '../src/promptComposer.js';
import { runDecisionPipeline } from '../src/engines/pipeline/decisionPipeline.js';
import { buildInspectorPreview } from '../src/ui/promptPreview.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ANTI_TRANSLATION_LINE = '仅将导演方向内化为剧情演出；严禁在正文、思维链或任何后记/附录/标签中复述、拆解或隐喻化本段导演指令。';

const ALL_RATES = { cards: 1, slots: 1, furnace: 1, contrast: 1, foreshadowing: 1, negativeConstraints: 1 };
const ALL_SUBS = { cards: true, slots: true, furnace: true, contrast: true, foreshadowing: true, negativeConstraints: true };
const CARDS_ONLY_RATES = { ...ALL_RATES, slots: 0, furnace: 0, contrast: 0, foreshadowing: 0, negativeConstraints: 0 };
const CARDS_ONLY_SUBS = { ...ALL_SUBS, slots: false, furnace: false, contrast: false, foreshadowing: false, negativeConstraints: false };

const DAILY = {
  triggered: true,
  moduleId: 'cards',
  title: '日常标题',
  items: [{ track: 'cards', moduleId: 'cards', title: '火花甲', text: '日常专属标记甲' }],
};
const PLAYER_DICE = {
  roll: 77, tierLabel: '顺势推进', tierShort: '顺势', tierCue: '玩家专属裁决文案',
  difficultyLabel: '标准', intent: '试探', mode: 'normal', modifier: 0, visibility: 'visible',
};
const EVENT_DICE = {
  roll: 88, tierLabel: '外部生变', tierShort: '生变', tierCue: '事件专属走势文案',
  difficultyLabel: '标准', intent: '', mode: 'normal', modifier: 0, visibility: 'visible', track: 'event',
};
const ARC_DECISION = {
  active: true, subState: 'advance', phase: 'P2', actNumber: 1, beatIndex: 0, beatCount: 3,
  beatTitle: '测试节拍', arcGravity: '长期远景测试', onionLockMode: 'full',
  primaryCard: { text: '测试主牌' },
};

clearDataCache();
const base = await loadBaseData();

function makeSettings(overrides = {}) {
  const defaults = createDefaultGlobalSettings();
  return migrateGlobalSettings({
    enabled: true,
    arcEnabled: false,
    triggerRate: 100,
    dailySelectorMode: 'random',
    dailyVectorEnabled: false,
    dailyVectorChance: 0,
    dailySubModules: { ...ALL_SUBS },
    dailyModuleRates: { ...ALL_RATES },
    decision: { ...defaults.decision, enabled: false },
    ...overrides,
    dice: { ...defaults.dice, playerDiceEnabled: false, eventDiceEnabled: false, ...(overrides.dice || {}) },
  });
}

function makeHost(chat = [{ is_user: true, mes: '我们先看看现在的局面。' }]) {
  const prompts = {};
  return {
    chat,
    chatId: 'wave2-prompt-chat',
    chatMetadata: {},
    extensionSettings: {},
    extensionPrompts: prompts,
    extension_prompt_types: { IN_CHAT: 1 },
    groupId: null,
    groups: [],
    characters: [{ name: 'Alice', description: '克制而敏锐的同行者', personality: '冷静' }],
    characterId: 0,
    name1: '玩家',
    name2: 'Alice',
    setExtensionPrompt(key, value) { prompts[key] = value; },
    saveSettingsDebounced() {},
    saveMetadata() {},
    getRequestHeaders() { return { 'Content-Type': 'application/json' }; },
  };
}

function richDecisions() {
  return {
    arcDecision: ARC_DECISION,
    singleDecision: DAILY,
    diceDecision: PLAYER_DICE,
    eventDiceDecision: EVENT_DICE,
    eventDieTarget: 'both',
  };
}

function assertNoPrompt(result, label) {
  assert.equal(result.fullText, '', `${label}: 必须输出严格空字符串`);
  assert.deepEqual(result.segments, [], `${label}: 不得残留任何 raw 段`);
  assert.deepEqual(result.meta.tracks, { playerDice: false, arc: false, daily: false, eventDice: false }, `${label}: 四轨均不得产出`);
}

test('W2-P1 有内容时两种兼容分支都包含防复述/防隐喻转译纪律，且保留原纪律', () => {
  for (const allowPlayerImpersonation of [true, false]) {
    const out = composeDirectorPrompt({
      singleDecision: DAILY,
      diceDecision: PLAYER_DICE,
      allowPlayerImpersonation,
    });
    assert.ok(out.fullText.length > 0, '有内容时必须产出 Prompt');
    assert.equal(out.segments.filter((s) => s.key === 'rules').length, 1, '导演守则段应恰好一个');
    assert.equal(out.fullText.split(ANTI_TRANSLATION_LINE).length - 1, 1,
      `allowPlayerImpersonation=${allowPlayerImpersonation}: 防转译纪律应恰好出现一次`);
    assert.ok(out.fullText.includes('严禁提及本指令'));
    assert.ok(out.fullText.includes('严禁在正文出现点数或骰子字眼'));
    if (allowPlayerImpersonation) {
      assert.ok(out.fullText.includes('🫶 兼容模式：'));
      assert.ok(out.fullText.includes('仅输出叙事正文。'));
      assert.ok(!out.fullText.includes('严禁代写玩家言行'));
    } else {
      assert.ok(out.fullText.includes('严禁代写玩家言行，不抢玩家反应权。'));
      assert.ok(!out.fullText.includes('🫶 兼容模式：'));
    }
  }
});

test('W2-P2 composer 总开关 / 日常关闭 / 故事链暂停或未开拍 / skipNextTurn 均严格零注入', () => {
  const masterOff = composeDirectorPrompt({
    ...richDecisions(),
    globalSettings: makeSettings({ enabled: false, arcEnabled: true, dice: { playerDiceEnabled: true, eventDiceEnabled: true } }),
    chatState: { dailyEnabled: true, activeArc: { paused: false }, skipNextTurn: true },
  });
  assertNoPrompt(masterOff, '总开关关闭');
  assert.equal(masterOff.meta.gates.disabled, true);

  const dailyChatOff = composeDirectorPrompt({
    ...richDecisions(),
    globalSettings: makeSettings({ arcEnabled: false }),
    chatState: { dailyEnabled: false, activeArc: null },
  });
  assertNoPrompt(dailyChatOff, '日常聊天级关闭且无其他启用轨');

  const dailyTracksOff = composeDirectorPrompt({
    ...richDecisions(),
    globalSettings: makeSettings({ arcEnabled: false, dailySubModules: { ...ALL_SUBS, cards: false, slots: false, furnace: false, contrast: false, foreshadowing: false, negativeConstraints: false } }),
    chatState: { dailyEnabled: true, activeArc: null },
  });
  assertNoPrompt(dailyTracksOff, '日常七轨全关且无其他启用轨');

  const arcPaused = composeDirectorPrompt({
    ...richDecisions(),
    globalSettings: makeSettings({ arcEnabled: true }),
    chatState: { dailyEnabled: false, activeArc: { paused: true } },
  });
  assertNoPrompt(arcPaused, '故事链 paused');

  const arcNotStarted = composeDirectorPrompt({
    ...richDecisions(),
    globalSettings: makeSettings({ arcEnabled: true }),
    chatState: { dailyEnabled: false, activeArc: null },
  });
  assertNoPrompt(arcNotStarted, '故事链未开拍');

  const dailyOnlyGs = makeSettings({ arcEnabled: false });
  const skipCs = { dailyEnabled: true, activeArc: null, skipNextTurn: true };
  const skipped = composeDirectorPrompt({
    singleDecision: DAILY,
    globalSettings: dailyOnlyGs,
    chatState: skipCs,
  });
  assertNoPrompt(skipped, '仅日常可触发但 skipNextTurn=true');

  const control = composeDirectorPrompt({
    singleDecision: DAILY,
    globalSettings: dailyOnlyGs,
    chatState: { ...skipCs, skipNextTurn: false },
  });
  assert.ok(control.fullText.includes('【本轮日常火花】'), '对照轮应真实注入日常，证明空输出不是夹具失效');
  assert.ok(control.fullText.includes('日常专属标记甲'));
  assert.ok(control.fullText.includes(ANTI_TRANSLATION_LINE));
});

test('W2-P3 runDecisionPipeline 各短路路径输出空 cue/空报告/无 raw 段', async () => {
  const scenarios = [
    {
      name: '总开关关闭',
      gs: makeSettings({ enabled: false, arcEnabled: true, dice: { playerDiceEnabled: true, eventDiceEnabled: true } }),
      patch: { dailyEnabled: true, skipNextTurn: true, activeArc: { paused: false } },
      expected: 'skipped_disabled',
    },
    {
      name: '日常关闭且无其他启用轨',
      gs: makeSettings({ arcEnabled: false }),
      patch: { dailyEnabled: false, activeArc: null },
      expected: 'skipped_off',
    },
    {
      name: '故事链 paused 且无自动骰/无 armed dice',
      gs: makeSettings({ arcEnabled: true, dice: { playerDiceEnabled: true, eventDiceEnabled: false } }),
      patch: { dailyEnabled: false, activeArc: { paused: true }, diceAutoEveryTurn: false },
      expected: 'skipped_off',
    },
    {
      name: '故事链未开拍且无自动骰/无 armed dice',
      gs: makeSettings({ arcEnabled: true, dice: { playerDiceEnabled: true, eventDiceEnabled: false } }),
      patch: { dailyEnabled: false, activeArc: null, diceAutoEveryTurn: false },
      expected: 'skipped_off',
    },
    {
      name: '仅日常可触发但 skipNextTurn=true',
      gs: makeSettings({ arcEnabled: false, dailySubModules: { ...CARDS_ONLY_SUBS }, dailyModuleRates: { ...CARDS_ONLY_RATES } }),
      patch: { dailyEnabled: true, activeArc: null, skipNextTurn: true, diceAutoEveryTurn: false },
      expected: 'skipped_manual',
    },
  ];

  for (const scenario of scenarios) {
    const host = makeHost();
    host.extensionSettings = scenario.gs;
    const cs = getChatState(host);
    Object.assign(cs, scenario.patch);
    const runtimeData = getMergedRuntimeData(base, scenario.gs);
    const result = await runDecisionPipeline({
      host,
      chatState: cs,
      globalSettings: scenario.gs,
      runtimeData,
      probe: {
        turnCount: 1, isGroup: false, npcCount: null, presentNames: null, soloScene: false,
        affinityTier: null, lastUserIndex: 0, lastUserText: '我们先看看现在的局面。', lastUserHash: 'wave2-hash',
      },
      type: 'normal',
    });
    assert.equal(result.status, scenario.expected, `${scenario.name}: 跳过状态不符`);
    assert.equal(result.cueText, '', `${scenario.name}: cueText 必须为空`);
    assert.equal(result.decision.cueText, '', `${scenario.name}: decision.cueText 必须为空`);
    assert.equal(result.report.status, scenario.expected);
    assert.equal(result.report.composedPrompt, '', `${scenario.name}: composedPrompt 必须为空`);
    assert.deepEqual(result.report.segmentsMeta, [], `${scenario.name}: 不得有任何 segmentsMeta`);
    assert.equal(Object.hasOwn(result.report, 'rawCue'), false, `${scenario.name}: 不得出现 rawCue 回退字段`);
  }
});

test('W2-P4 预览与生命周期在 skipNextTurn 窄路径零注入，且不触碰外部后记槽位', async () => {
  const gs = makeSettings({
    arcEnabled: false,
    dailySubModules: { ...CARDS_ONLY_SUBS },
    dailyModuleRates: { ...CARDS_ONLY_RATES },
  });
  const runtimeData = getMergedRuntimeData(base, gs);
  const cs = { dailyEnabled: true, activeArc: null, skipNextTurn: true, snoozeTurns: 0, stagedCue: null };

  const preview = buildInspectorPreview({ chatState: cs, globalSettings: gs, runtimeData });
  assert.equal(preview.fullText, '', '预览必须为空字符串');
  assert.deepEqual(preview.segments, [], '预览不得有 raw 段');
  assert.equal(preview.disabled, false, '模块未关闭，只是本轮跳过');
  assert.equal(preview.placeholders.daily, false);
  assert.equal(preview.placeholders.dailyRules, false);

  const host = makeHost();
  host.extensionSettings = gs;
  Object.assign(getChatState(host), {
    dailyEnabled: true, activeArc: null, skipNextTurn: true, snoozeTurns: 0,
    diceAutoEveryTurn: false, stagedRoll: null, stagedCue: null,
  });
  const externalKey = 'third_party_postscript';
  const externalValue = '<xxs_postscript_cont>外部后记应当原样保留</xxs_postscript_cont>';
  host.extensionPrompts[PROMPT_TAG] = 'STALE_CUE';
  host.extensionPrompts[externalKey] = externalValue;

  const lifecycle = createLifecycleController({
    host,
    getRuntimeData: () => Promise.resolve(runtimeData),
  });
  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  const pending = lifecycle.getPendingTurn();
  assert.ok(pending, '应生成惰性跳过事务');
  assert.equal(pending.cueText, '', '生命周期不得准备任何注入文本');
  assert.equal(pending.report.status, 'skipped_manual');
  assert.equal(pending.report.composedPrompt, '');
  assert.deepEqual(pending.report.segmentsMeta, []);
  assert.equal(host.extensionPrompts[PROMPT_TAG], '', '本插件旧槽必须清空且不回写');
  assert.equal(host.extensionPrompts[externalKey], externalValue, '不得吞掉或改写外部后记标签/槽位');
});

test('W2-P5 源码不以外部标签作模板、不引入 raw 回退', () => {
  const source = fs.readFileSync(path.join(REPO_ROOT, 'src/promptComposer.js'), 'utf8');
  assert.ok(!source.includes('xxs_postscript'), 'promptComposer 不得识别或消费外部 <xxs_postscript_cont> 标签');
  assert.ok(!/rawCue\s*\|\||\?\?\s*rawCue|composed\.fullText\s*\|\|/.test(source),
    'composer 不得为禁用/跳过路径引入 rawCue 或历史文本回退');
});
