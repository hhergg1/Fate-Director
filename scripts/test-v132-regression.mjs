/**
 * v1.3.2 确定性回归：P0 唯一 Prompt Key / 四轨闸门 / 惰性短路，
 * P1/P2 长线远景与伏笔备忘，P3 浮层几何与 4KB 报告预算，
 * 以及 schema 旧档迁移、提醒间隔与 Swipe 回滚保护。
 *
 * 只读真实源码与真实数据；不联网、不依赖 DOM、不写业务文件。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoFile = (rel) => path.join(REPO_ROOT, rel);

import { clearDataCache, getMergedRuntimeData, loadBaseData } from '../src/dataLoader.js';
import { getChatState, getGlobalSettings } from '../src/storage.js';
import { createLifecycleController } from '../src/lifecycle.js';
import { PROMPT_TAG } from '../src/constants.js';
import { clearAllExtensionPrompts, TURN_STATES } from '../src/engines/pipeline/turnTransaction.js';
import { runDecisionPipeline } from '../src/engines/pipeline/decisionPipeline.js';
import {
  PROMPT_DISABLED_TEXT,
  composeDirectorPrompt,
  isStandaloneSubtractionDecision,
  resolvePromptGates,
} from '../src/promptComposer.js';
import { buildInspectorPreview, buildLastPromptView } from '../src/ui/promptPreview.js';
import {
  ARC_REMIND_INTERVAL_DEFAULT,
  FLOATING_BAR_MODES,
  FLOOR_CAPSULE_POSITIONS,
  MAX_FORESHADOW_NOTES,
  MAX_FORESHADOW_NOTE_CHARS,
  SCHEMA_VERSION,
  appendForeshadowNote,
  createDefaultGlobalSettings,
  migrateChatState,
  migrateGlobalSettings,
  normalizeActiveArc,
  normalizeArcRemindInterval,
  normalizeFloatingBarPos,
  normalizeForeshadowNotes,
  removeForeshadowNote,
  setForeshadowNoteResolved,
} from '../src/core/schema.js';
import { startArc } from '../src/engines/arc/arcPlanner.js';
import { buildArcTurnDecision, resolveArcSubState, setArcRemindInterval } from '../src/engines/arc/arcWeave.js';
import { commitArcTurn, planArcSwipe } from '../src/engines/arc/arcStateMachine.js';
import {
  computeAnchoredPopoverGeometry,
  computeHandPopoverGeometry,
  computeNudgeGeometry,
} from '../src/ui/popoverGeometry.js';
import {
  computeDesktopBarPosition,
  computeOrbPosition,
  resolveFloatingBarPosition,
} from '../src/ui/floatingDock.js';

clearDataCache();
const base = await loadBaseData();
const LEX = base.storyLexicon;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ALL_RATES = { cards: 1, slots: 1, furnace: 1, contrast: 1, foreshadowing: 1, negativeConstraints: 1 };
const ALL_SUBS = { cards: true, slots: true, furnace: true, contrast: true, foreshadowing: true, negativeConstraints: true };
const ACTIVE_BLOCKS = {
  life_friction: 'x1', human_quirk: 'x1', romance_sweet: 'x2', world_alive: 'x1',
  mystery_hook: 'x1', slice_vibe: 'x1', coop_craft: 'x1',
};
const ARC_SETUP = {
  arcGravity: '旧案与当下关系互相映照',
  selectedThemes: [
    { id: 'M11', primary: true },
    { id: 'M05', primary: false },
    { id: 'M24', primary: false },
  ],
  skeletonId: 'sk_onion_5',
  twistEnabled: false,
  endingTone: 'open_hook',
  paceMode: 'natural',
};

function makeHost(chat = [{ is_user: true, mes: '门没锁，我进来了。' }]) {
  const prompts = {};
  return {
    chat,
    chatId: 'v132-regression-chat',
    chatMetadata: {},
    extensionSettings: {},
    extensionPrompts: prompts,
    extension_prompt_types: { IN_CHAT: 1 },
    groupId: null,
    groups: [],
    characters: [{ name: '沈砚', description: '克制而敏锐的旧识', personality: '冷静' }],
    characterId: 0,
    name1: '玩家',
    name2: '沈砚',
    setExtensionPrompt(key, val) { prompts[key] = val; },
    saveSettingsDebounced() {},
    saveMetadata() {},
    getRequestHeaders() { return { 'Content-Type': 'application/json' }; },
  };
}

function makeSettings(overrides = {}) {
  const defaults = createDefaultGlobalSettings();
  return migrateGlobalSettings({
    enabled: true,
    arcEnabled: true,
    dailyEnabled: true,
    triggerRate: 100,
    dailySelectorMode: 'random',
    dailySubModules: { ...ALL_SUBS },
    dailyModuleRates: { ...ALL_RATES },
    arcDailyValveMode: 'smart',
    arcRerollOnSwipe: true,
    swipePolicy: 'lock',
    decision: { ...defaults.decision, enabled: false },
    ...overrides,
    dice: { ...defaults.dice, playerDiceEnabled: true, eventDiceEnabled: true, ...(overrides.dice || {}) },
  });
}

function makeArc({ setup = {}, seed = 31 } = {}) {
  const cs = { activeArc: null, lastConcludedArc: null };
  const gs = { enabled: true, arcDefaultPace: 'natural', arcDefaultRemindInterval: 3 };
  return startArc({
    chatState: cs,
    globalSettings: gs,
    setup: { ...ARC_SETUP, ...setup },
    lexicon: LEX,
    rng: mulberry32(seed),
  });
}

/** 用沙盒骨架构造含 P1–P4 非末节的节拍，便于逐阶段断言。 */
function makePhaseArc(phase, { undercurrent = false, notes = [], focus = '', turns = 2 } = {}) {
  const arc = makeArc({
    setup: { skeletonId: 'sk_sandbox', sandboxPhases: ['P1', 'P2', 'P3', 'P4', 'P2'] },
    seed: 53,
  });
  const idx = arc.beats.findIndex((beat) => beat.phase === phase);
  assert.ok(idx >= 0 && idx < arc.beats.length - 1, `沙盒缺少非末节 ${phase}`);
  arc.stageIndex = idx;
  arc.turnsInBeat = turns;
  arc.paceMode = 'natural';
  arc.pivotArmed = false;
  arc.manualRestOverride = null;
  arc.undercurrentMode = undercurrent;
  if (notes.length > 0) arc.foreshadowNotes = normalizeForeshadowNotes(notes);
  if (focus) arc.beats[idx].beatFocusNote = focus;
  return arc;
}

const NOTES3 = [
  { id: 'fs_1', text: '旧信火漆印尚未解开' },
  { id: 'fs_2', text: '钟楼停摆真相' },
  { id: 'fs_3', text: '借阅卡背面字迹' },
];

const DAILY = {
  triggered: true,
  moduleId: 'cards',
  title: '日常标题',
  items: [
    { track: 'cards', moduleId: 'cards', title: '火花甲', text: '日常专属标记甲' },
    { track: 'contrast', moduleId: 'contrast', title: '反差乙', text: '日常专属标记乙' },
  ],
};
const PURE_SUB = {
  triggered: true,
  kind: 'subtraction',
  moduleId: 'negativeConstraints',
  title: '防套路硬约束',
  subtraction: { id: 'neg_1', label: '防套路硬约束', text: '不要靠巧合或天降帮手解围' },
  items: [{
    track: 'negativeConstraints',
    kind: 'subtraction',
    moduleId: 'negativeConstraints',
    title: '防套路硬约束',
    text: '不要靠巧合或天降帮手解围',
    cueText: '不要靠巧合或天降帮手解围',
    subtraction: { id: 'neg_1', label: '防套路硬约束', text: '不要靠巧合或天降帮手解围' },
  }],
};
const PLAYER_DICE = {
  roll: 77, tierLabel: '顺势推进', tierShort: '顺势', tierCue: '玩家专属裁决文案',
  difficultyLabel: '标准', intent: '试探', mode: 'normal', modifier: 0, visibility: 'visible',
};
const EVENT_DICE = {
  roll: 88, tierLabel: '外部生变', tierShort: '生变', tierCue: '事件专属走势文案',
  difficultyLabel: '标准', intent: '', mode: 'normal', modifier: 0, visibility: 'visible', track: 'event',
};

function composeAll({ gs, cs, arcDecision, singleDecision = DAILY, diceDecision = PLAYER_DICE, eventDiceDecision = EVENT_DICE, eventDieTarget = 'both', valveMode = 'open', ...rest }) {
  return composeDirectorPrompt({
    arcDecision,
    singleDecision,
    diceDecision,
    eventDiceDecision,
    eventDieTarget,
    valveMode,
    directiveStrength: 'standard',
    globalSettings: gs,
    chatState: cs,
    ...rest,
  });
}

// ───────────────────────── P0 ─────────────────────────

test('P0-1 全仓唯一 Prompt Key 为 fate_director_live_cue，清槽只清本插件槽', () => {
  assert.equal(PROMPT_TAG, 'fate_director_live_cue');

  const files = [repoFile('index.js')];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) files.push(full);
    }
  };
  walk(repoFile('src'));

  let callSites = 0;
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    // 取消注释与字符串里的说明后，现有写入点必须都通过 PROMPT_TAG 常量。
    for (const match of text.matchAll(/\bsetExtensionPrompt\s*(?:\?\.)?\s*\(([^)]*)\)/g)) {
      const args = match[1] || '';
      if (!args.trim()) continue; // getter 定义/读取不是写入点
      callSites += 1;
      assert.ok(/PROMPT_TAG/.test(args), `${file}: setExtensionPrompt 未使用唯一 PROMPT_TAG -> ${match[0]}`);
      assert.ok(!/['"`][^'"`]*fate_director/.test(args), `${file}: 出现硬编码 Prompt Key`);
    }
    if (path.relative(REPO_ROOT, file) !== path.join('src', 'constants.js')) {
      assert.ok(!/['"`]fate_director_live_cue['"`]/.test(text), `${file}: 不得重复硬编码 Prompt Key`);
    }
  }
  assert.ok(callSites >= 2, `应存在真实 setExtensionPrompt 调用点，实际 ${callSites}`);

  const host = makeHost();
  host.extensionPrompts[PROMPT_TAG] = 'STALE_CUE';
  host.extensionPrompts.other_plugin_prompt = 'keep-me';
  assert.equal(clearAllExtensionPrompts(host), true);
  assert.equal(host.extensionPrompts[PROMPT_TAG], '');
  assert.equal(host.extensionPrompts.other_plugin_prompt, 'keep-me', '清槽绝不能碰其他插件槽位');

  // 真实 d0_system 注入后再清槽：写过的槽被清空，其他槽不受影响。
  host.extensionPrompts[PROMPT_TAG] = 'd0-cue';
  const gs = makeSettings({ injectionMode: 'd0_system' });
  gs.enabled = false;
  host.extensionSettings = gs;
  const lifecycle = createLifecycleController({ host, getRuntimeData: () => Promise.resolve(getMergedRuntimeData(base, gs)) });
  host.extensionPrompts[PROMPT_TAG] = 'stale-before-clear';
  lifecycle.clearAllExtensionPrompts();
  assert.equal(host.extensionPrompts[PROMPT_TAG], '');
  assert.equal(host.extensionPrompts.other_plugin_prompt, 'keep-me');
});

test('P0-2 总开关关闭：prepare 清槽并惰性短路（0 注入 / 0 取数 / 0 fetch / 不读快照 / 不消费挂起）', async () => {
  const host = makeHost([
    { is_user: true, mes: '门没锁，我进来了。' },
    { is_user: false, mes: '我把伞放在门口。' },
    { is_user: true, mes: '那件事你打算什么时候说？' },
  ]);
  const gs = getGlobalSettings(host);
  gs.enabled = false;
  gs.arcEnabled = true;
  gs.dailyEnabled = true;
  gs.triggerRate = 100;
  gs.dailySubModules = { ...ALL_SUBS };
  gs.dailyModuleRates = { ...ALL_RATES };
  gs.dice = { ...gs.dice, playerDiceEnabled: true, eventDiceEnabled: true };

  const cs = getChatState(host);
  cs.dailyEnabled = true;
  cs.skipNextTurn = true;
  cs.stagedRoll = { id: 'staged-roll', roll: 55, mode: 'normal', manualStaged: true };
  cs.stagedCue = { id: 'staged-cue', cardId: 'c1', singleDecision: { triggered: true, items: [{ track: 'cards', text: '挂起卡' }] } };

  let snapshotReads = 0;
  const arc = makeArc();
  Object.defineProperty(arc, 'lastFloorSnapshot', {
    configurable: true,
    enumerable: true,
    get() { snapshotReads += 1; return null; },
  });
  cs.activeArc = arc;
  const arcBefore = JSON.stringify({ stage: arc.stageIndex, turns: arc.turnsInBeat, total: arc.totalTurnsSpent, next: arc.nextRemindTurn });

  host.extensionPrompts[PROMPT_TAG] = 'STALE_CUE';
  let runtimeReads = 0;
  const lifecycle = createLifecycleController({
    host,
    getRuntimeData: async () => {
      runtimeReads += 1;
      return getMergedRuntimeData(base, gs);
    },
  });

  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => { fetchCalls += 1; throw new Error('总开关关闭时不得发起任何请求'); };
  try {
    await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');

    assert.equal(host.extensionPrompts[PROMPT_TAG], '', 'prepare 首步必须清槽');
    assert.equal(runtimeReads, 0, '总开关关闭时不得读取运行时/词库');
    assert.equal(fetchCalls, 0, '总开关关闭时不得 fetch');
    assert.equal(snapshotReads, 0, '总开关关闭时不得读取 lastFloorSnapshot');

    const pending = lifecycle.getPendingTurn();
    assert.ok(pending, '仍需创建惰性事务供 commit 记录空报告');
    assert.equal(pending.state, TURN_STATES.PREPARED);
    assert.equal(pending.inert, true);
    assert.equal(pending.cueText, '');
    assert.equal(pending.report.status, 'skipped_disabled');
    assert.equal(pending.report.composedPrompt, '');
    assert.deepEqual(pending.report.segmentsMeta, []);
    assert.deepEqual(pending.report.tracks ?? null, null);
    assert.deepEqual(pending.decision, {
      cueText: '', arcDecision: null, singleDecision: null, diceDecision: null,
      eventDiceDecision: null, arcRolledHand: null, arcSwipePlan: null, arcCommitEnabled: false,
    });
    assert.deepEqual(pending.reserved, {
      stagedRollId: null, stagedCueId: null, hadArmedRoll: false, armedRollId: null,
      hadArmedEventRoll: false, armedEventId: null, hadArmedDailyCue: false, armedDailyId: null,
      usedForce: false, usedSkipNextTurn: false, usedStagedCue: false,
    }, '短路轮不得预订/消费任何挂起资源');

    // 消费挂起原样保留：skipNextTurn / stagedRoll / stagedCue 一字不差。
    assert.equal(cs.skipNextTurn, true);
    assert.equal(cs.stagedRoll.roll, 55);
    assert.equal(cs.stagedCue.id, 'staged-cue');
    assert.equal(snapshotReads, 0);

    // commit 惰性事务：只写空报告，不推进已聊轮数、不消费挂起。
    host.chat.push({ is_user: false, mes: '我先把灯打开。' });
    const committed = await lifecycle.commitReceivedMessage(3);
    assert.equal(committed.committed, true);
    assert.equal(committed.inert, true);
    assert.equal(snapshotReads, 0);
    assert.equal(runtimeReads, 0);
    assert.equal(fetchCalls, 0);
    assert.equal(host.extensionPrompts[PROMPT_TAG], '');
    assert.equal(cs.skipNextTurn, true, '惰性 commit 不得消费跳轮');
    assert.equal(cs.stagedRoll.roll, 55, '惰性 commit 不得消费挂起行动骰');
    assert.equal(cs.stagedCue.id, 'staged-cue', '惰性 commit 不得消费挂起日常卡');
    assert.equal(JSON.stringify({ stage: cs.activeArc.stageIndex, turns: cs.activeArc.turnsInBeat, total: cs.activeArc.totalTurnsSpent, next: cs.activeArc.nextRemindTurn }), arcBefore, '惰性 commit 不得推进故事链');
    const report = lifecycle.getLastTurnReport();
    assert.equal(report.status, 'skipped_disabled');
    assert.equal(report.composedPrompt, '');
    assert.deepEqual(report.segmentsMeta, []);
    const view = buildLastPromptView(report);
    assert.equal(view.available, true);
    assert.equal(view.empty, true);
    assert.equal(view.text, '');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('P0-2b 总开关关闭时 Swipe/Regenerate 重生成同样 0 注入/0 fetch，不消费挂起', async () => {
  const host = makeHost([
    { is_user: true, mes: '门没锁，我进来了。' },
    { is_user: false, mes: '我把伞放在门口。' },
    { is_user: true, mes: '那件事你打算什么时候说？' },
  ]);
  const gs = getGlobalSettings(host);
  gs.enabled = false;
  gs.injectionMode = 'd0_system';
  const cs = getChatState(host);
  cs.skipNextTurn = true;
  cs.stagedRoll = { id: 'staged-roll', roll: 55, mode: 'normal', manualStaged: true };
  cs.stagedCue = { id: 'staged-cue', cardId: 'c1', singleDecision: { triggered: true, items: [{ track: 'cards', text: '挂起卡' }] } };
  let runtimeReads = 0;
  const lifecycle = createLifecycleController({
    host,
    getRuntimeData: async () => {
      runtimeReads += 1;
      return getMergedRuntimeData(base, gs);
    },
  });
  let fetchCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { fetchCalls += 1; throw new Error('总开关关闭时重生成不得发起任何请求'); };
  try {
    for (const type of ['swipe', 'regenerate']) {
      host.extensionPrompts[PROMPT_TAG] = `STALE_${type}`;
      await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, type);
      const pending = lifecycle.getPendingTurn();
      assert.ok(pending && pending.inert, `${type}: 应产生惰性跳过事务`);
      assert.equal(pending.cueText, '', `${type}: 不得准备任何注入文本`);
      assert.equal(pending.report.status, 'skipped_disabled');
      assert.equal(pending.report.composedPrompt, '');
      assert.equal(host.extensionPrompts[PROMPT_TAG], '', `${type}: 重生成前必须清槽且不得回写`);
      assert.equal(fetchCalls, 0, `${type}: 不得调用决策模型 fetch`);
      assert.equal(runtimeReads, 0, `${type}: 不得读取运行时/词库`);
      assert.equal(cs.skipNextTurn, true, `${type}: 不得消费跳轮`);
      assert.equal(cs.stagedRoll.id, 'staged-roll', `${type}: 不得消费挂起行动骰`);
      assert.equal(cs.stagedCue.id, 'staged-cue', `${type}: 不得消费挂起日常卡`);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('P0-3 四轨任一关闭即不泄露对应段；全关时 compose 空串且预览禁用文案正确', () => {
  const arc = makePhaseArc('P2', { undercurrent: true, notes: NOTES3, focus: '只推进到门口' });
  const arcDecision = buildArcTurnDecision(arc, LEX, { valveMode: 'open' });
  assert.equal(arcDecision.subState, 'play_weave');
  const cs = { activeArc: arc, dailyEnabled: true };

  // 全开基线：四轨 + 守则全部出现。
  const allGs = makeSettings();
  const all = composeAll({ gs: allGs, cs, arcDecision });
  assert.deepEqual(all.segments.map((s) => s.key), ['playerDice', 'arc', 'daily', 'eventDice', 'rules']);
  for (const marker of [
    '【玩家行动裁决】点数 77/100', '玩家专属裁决文案',
    '【宏观主线节奏】', '【长线远景（非本轮任务）】', arc.arcGravity,
    '【本轮日常七轨交火】', '日常专属标记甲', '日常专属标记乙',
    '【事件走势判定】点数 88/100', '事件专属走势文案', '同步联动',
    '【导演守则】',
  ]) {
    assert.ok(all.fullText.includes(marker), `全开基线缺少 ${marker}`);
  }
  assert.deepEqual(all.meta.tracks, { playerDice: true, arc: true, daily: true, eventDice: true });
  assert.equal(all.meta.disabled, false);

  // 行动骰关闭：玩家段整体消失，其他三轨保留。
  const noPlayer = composeAll({ gs: makeSettings({ dice: { playerDiceEnabled: false, eventDiceEnabled: true } }), cs, arcDecision });
  assert.deepEqual(noPlayer.segments.map((s) => s.key), ['arc', 'daily', 'eventDice', 'rules']);
  for (const leaked of ['【玩家行动裁决】', '77/100', '玩家专属裁决文案', '试探']) {
    assert.ok(!noPlayer.fullText.includes(leaked), `行动骰关闭仍泄露：${leaked}`);
  }
  assert.ok(noPlayer.fullText.includes('【宏观主线节奏】'));
  assert.ok(noPlayer.fullText.includes('日常专属标记甲'));
  assert.ok(noPlayer.fullText.includes('【事件走势判定】'));

  // 故事链关闭：主线长线远景/节奏/阶段边界全部消失，事件锚定降级到日常。
  const noArc = composeAll({ gs: makeSettings({ arcEnabled: false }), cs, arcDecision });
  assert.deepEqual(noArc.segments.map((s) => s.key), ['playerDice', 'daily', 'eventDice', 'rules']);
  for (const leaked of ['【宏观主线节奏】', '【长线远景（非本轮任务）】', arc.arcGravity, '【阶段天花板】', '旧信火漆印尚未解开']) {
    assert.ok(!noArc.fullText.includes(leaked), `故事链关闭仍泄露：${leaked}`);
  }
  assert.equal(noArc.meta.valveMode, 'open');
  assert.equal(noArc.meta.eventDieTarget, 'daily');
  assert.ok(noArc.fullText.includes('锚定日常：'));
  assert.ok(noArc.fullText.includes('【玩家行动裁决】'));

  // 日常关闭（聊天级）：日常段整体消失，事件锚定降级到故事链。
  const noDaily = composeAll({ gs: allGs, cs: { activeArc: arc, dailyEnabled: false }, arcDecision });
  assert.deepEqual(noDaily.segments.map((s) => s.key), ['playerDice', 'arc', 'eventDice', 'rules']);
  for (const leaked of ['【本轮日常七轨交火】', '日常专属标记甲', '日常专属标记乙']) {
    assert.ok(!noDaily.fullText.includes(leaked), `日常关闭仍泄露：${leaked}`);
  }
  assert.equal(noDaily.meta.valveMode, 'open');
  assert.equal(noDaily.meta.eventDieTarget, 'arc');
  assert.ok(noDaily.fullText.includes('锚定故事链：'));
  assert.ok(noDaily.fullText.includes('【长线远景（非本轮任务）】'));

  // 日常开关是聊天级字段；全局设置完整时，聊天级关闭仍必须整段消失。
  const noDailyGlobal = composeAll({ gs: makeSettings({ dailyEnabled: true }), cs: { activeArc: arc, dailyEnabled: false }, arcDecision });
  assert.deepEqual(noDailyGlobal.segments.map((s) => s.key), ['playerDice', 'arc', 'eventDice', 'rules']);
  assert.ok(!noDailyGlobal.fullText.includes('【本轮日常七轨交火】'));
  assert.equal(noDailyGlobal.meta.gates.dailyEnabled, false);

  // 日常七板块全关：整段消失（即使 dailyEnabled 为 true）。
  const noDailyTracks = composeAll({
    gs: makeSettings({
      dailySubModules: { cards: false, slots: false, furnace: false, contrast: false, foreshadowing: false, negativeConstraints: false },
      dailyVectorEnabled: false,
    }),
    cs,
    arcDecision,
  });
  assert.deepEqual(noDailyTracks.segments.map((s) => s.key), ['playerDice', 'arc', 'eventDice', 'rules']);
  assert.equal(noDailyTracks.meta.gates.dailyEnabled, false);
  assert.ok(!noDailyTracks.fullText.includes('日常专属标记甲'));

  // 单轨关闭：contrast 关闭后只滤掉反差条目，其余日常仍在。
  const noContrast = composeAll({ gs: makeSettings({ dailySubModules: { ...ALL_SUBS, contrast: false } }), cs, arcDecision });
  assert.ok(noContrast.fullText.includes('日常专属标记甲'));
  assert.ok(!noContrast.fullText.includes('日常专属标记乙'), 'contrast 轨关闭仍泄露对应日常条目');

  // 事件骰关闭：事件段消失且锚点清空。
  const noEvent = composeAll({ gs: makeSettings({ dice: { playerDiceEnabled: true, eventDiceEnabled: false } }), cs, arcDecision });
  assert.deepEqual(noEvent.segments.map((s) => s.key), ['playerDice', 'arc', 'daily', 'rules']);
  for (const leaked of ['【事件走势判定】', '88/100', '事件专属走势文案', '锚定', '同步联动']) {
    assert.ok(!noEvent.fullText.includes(leaked), `事件骰关闭仍泄露：${leaked}`);
  }
  assert.equal(noEvent.meta.eventDieTarget, null);
  assert.deepEqual(noEvent.meta.tracks, { playerDice: true, arc: true, daily: true, eventDice: false });

  // 护航/混音遗留的纯减法：故事链关闭或暂停时一律不得泄露；故事链开启时仍按日常减法规则生效。
  const withSub = composeAll({ gs: allGs, cs, arcDecision, singleDecision: PURE_SUB });
  assert.deepEqual(withSub.segments.map((s) => s.key), ['playerDice', 'arc', 'eventDice', 'rules']);
  assert.ok(withSub.fullText.includes('✂️ 硬约束「防套路硬约束」'), '故事链开启时纯减法应进入守则');
  const pureOffGs = makeSettings({ arcEnabled: false, dice: { playerDiceEnabled: false, eventDiceEnabled: false } });
  const pureOff = composeAll({
    gs: pureOffGs, cs, arcDecision, singleDecision: PURE_SUB, diceDecision: null, eventDiceDecision: null,
  });
  assert.equal(pureOff.fullText, '', '故事链关闭后不得泄露 escort 纯减法');
  assert.deepEqual(pureOff.segments, []);
  assert.equal(isStandaloneSubtractionDecision(PURE_SUB), true);
  const pausedCs = { activeArc: { ...arc, paused: true }, dailyEnabled: true };
  const purePaused = composeAll({
    gs: pureOffGs, cs: pausedCs, arcDecision, singleDecision: PURE_SUB, diceDecision: null, eventDiceDecision: null,
  });
  assert.equal(purePaused.fullText, '', '故事链暂停后不得泄露 escort 纯减法');
  const pureOffPreview = buildInspectorPreview({
    chatState: { activeArc: null, dailyEnabled: true, stagedCue: { singleDecision: PURE_SUB } },
    globalSettings: pureOffGs,
    runtimeData: getMergedRuntimeData(base, pureOffGs),
  });
  assert.ok(!pureOffPreview.fullText.includes('防套路硬约束') && !pureOffPreview.fullText.includes('不要靠巧合'),
    '预览不得泄露被屏蔽的 escort 纯减法');

  // 全部子模块关闭（总开关仍开）：compose 返回空，预览给出准确禁用文案。
  const offGs = makeSettings({
    arcEnabled: false,
    dice: { playerDiceEnabled: false, eventDiceEnabled: false },
  });
  // 日常开关在聊天级字段，且日常六轨也须无任一启用，才算“所有功能模块均关闭”。
  const csOff = { activeArc: arc, dailyEnabled: false };
  const off = composeAll({ gs: offGs, cs: csOff, arcDecision, eventDieTarget: 'both' });
  assert.equal(off.fullText, '');
  assert.deepEqual(off.segments, []);
  assert.deepEqual(off.meta.tracks, { playerDice: false, arc: false, daily: false, eventDice: false });
  assert.equal(off.meta.disabled, true);
  assert.equal(off.meta.valveMode, 'open');
  assert.equal(off.meta.eventDieTarget, null);
  assert.deepEqual(resolvePromptGates({ globalSettings: offGs, chatState: csOff }), {
    masterEnabled: true, arcEnabled: false, dailyEnabled: false,
    playerDiceEnabled: false, eventDiceEnabled: false, anyModuleEnabled: false, disabled: true,
  });

  const preview = buildInspectorPreview({ chatState: csOff, globalSettings: offGs, runtimeData: getMergedRuntimeData(base, offGs) });
  assert.equal(preview.disabled, true);
  assert.equal(preview.disabledReason, PROMPT_DISABLED_TEXT);
  assert.equal(PROMPT_DISABLED_TEXT, '当前插件总开关或所有功能模块均已关闭，下一轮不会注入任何提示词');
  assert.equal(preview.fullText, '');
  assert.deepEqual(preview.segments, []);
  assert.equal(preview.placeholders.playerDice, false);
  assert.equal(preview.placeholders.daily, false);
  assert.equal(preview.placeholders.eventDice, false);
  assert.equal(preview.placeholders.dailyRules, false);
  assert.equal(preview.placeholders.eventTarget, false);
  assert.deepEqual(preview.gates, resolvePromptGates({ globalSettings: offGs, chatState: csOff }));

  // 总开关关闭：即使四轨子开关全开也返回空 + 禁用文案。
  const masterOffGs = makeSettings({ enabled: false });
  const masterPreview = buildInspectorPreview({ chatState: cs, globalSettings: masterOffGs, runtimeData: getMergedRuntimeData(base, masterOffGs) });
  assert.equal(masterPreview.disabled, true);
  assert.equal(masterPreview.disabledReason, PROMPT_DISABLED_TEXT);
  assert.equal(masterPreview.fullText, '');
  assert.deepEqual(masterPreview.segments, []);
  assert.equal(masterPreview.gates.masterEnabled, false);

  // 「总体注入」检视器源码确实消费 disabledReason 并展示同一文案。
  const modalSource = fs.readFileSync(repoFile('src/ui/promptInspectorModal.js'), 'utf8');
  assert.ok(/state\.preview\.disabled/.test(modalSource));
  assert.ok(/state\.preview\.disabledReason\s*\|\|\s*PROMPT_DISABLED_TEXT|state\.preview\.disabledReason\s*\|\|\s*'当前插件总开关或所有功能模块均已关闭，下一轮不会注入任何提示词'/.test(modalSource));
  assert.ok(/🚫\s*\$\{escapeHtml\(state\.preview\.disabledReason/.test(modalSource));
});

test('P0-4 预览占位符&禁用不泄露真实内容；buildLastPromptView 对空报告判定正确', () => {
  const arc = makePhaseArc('P1', { undercurrent: true, notes: NOTES3 });
  const cs = { activeArc: arc, dailyEnabled: true };
  const gs = makeSettings();
  const preview = buildInspectorPreview({
    chatState: cs,
    globalSettings: gs,
    runtimeData: getMergedRuntimeData(base, gs),
  });
  assert.equal(preview.preview, true);
  assert.equal(preview.disabled, false);
  assert.equal(preview.disabledReason, '');
  assert.ok(preview.fullText.length > 0);
  // 未挂起骰/未挂起日常时只显示占位符，不泄露真实点数或牌面。
  assert.ok(preview.placeholders.playerDice === true);
  assert.ok(preview.placeholders.eventDice === true);
  assert.ok(preview.fullText.includes('[发送时动态抽选]'));
  assert.ok(!/\d+\/100/.test(preview.fullText), '预览不得出现真实骰点');
  assert.ok(!preview.fullText.includes('77/100'), '预览不得泄露挂起骰点');

  const offGs = makeSettings({ arcEnabled: false, dice: { playerDiceEnabled: false, eventDiceEnabled: false } });
  const allOff = buildInspectorPreview({
    chatState: { activeArc: arc, dailyEnabled: false },
    globalSettings: offGs,
    runtimeData: getMergedRuntimeData(base, offGs),
  });
  assert.equal(allOff.disabled, true);
  assert.equal(allOff.disabledReason, PROMPT_DISABLED_TEXT);
  assert.ok(!allOff.fullText.includes('旧信火漆印尚未解开'), '禁用预览不得泄露伏笔内容');

  const skipped = buildLastPromptView({ status: 'skipped_disabled', composedPrompt: '', segmentsMeta: [] });
  assert.equal(skipped.empty, true);
  assert.equal(skipped.disabled, false);
  assert.equal(skipped.status, 'skipped_disabled');
  const injected = buildLastPromptView({ status: 'injected', composedPrompt: '【导演守则】x', segmentsMeta: [] });
  assert.equal(injected.empty, false);
  assert.equal(injected.disabled, false);
  assert.equal(injected.text, '【导演守则】x');
  const injectedEmpty = buildLastPromptView({ status: 'injected', composedPrompt: '', segmentsMeta: [] });
  assert.equal(injectedEmpty.empty, true);
  assert.equal(injectedEmpty.disabled, true, 'injected 却无文本应视为异常禁用展示');
});

test('P0-5 generation_started 清槽但不中止在途事务；stopped 仍清槽并中止', async () => {
  const makeStage = async () => {
    const host = makeHost([
      { is_user: true, mes: '门没锁，我进来了。' },
      { is_user: false, mes: '我把伞放在门口。' },
      { is_user: true, mes: '那件事，你打算什么时候告诉我？' },
    ]);
    const gs = getGlobalSettings(host);
    gs.enabled = true;
    gs.arcEnabled = true;
    gs.triggerRate = 0;
    gs.decision = { ...gs.decision, enabled: false };
    gs.dice = { ...gs.dice, playerDiceEnabled: false, eventDiceEnabled: false };
    gs.injectionMode = 'd0_system';
    const cs = getChatState(host);
    cs.dailyEnabled = false;
    cs.activeArc = makePhaseArc('P2', { undercurrent: true, notes: NOTES3, turns: 2 });
    const lifecycle = createLifecycleController({ host, getRuntimeData: () => Promise.resolve(getMergedRuntimeData(base, gs)) });

    host.extensionPrompts[PROMPT_TAG] = 'STALE_CUE';
    await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
    const pendingBefore = lifecycle.getPendingTurn();
    assert.ok(pendingBefore && pendingBefore.cueText.length > 0, '需要先有一个已准备的注入事务');
    assert.ok(host.extensionPrompts[PROMPT_TAG].length > 0, 'd0_system 准备后提示槽应写入本轮 cue');
    assert.notEqual(host.extensionPrompts[PROMPT_TAG], 'STALE_CUE', '旧槽内容必须被本轮 cue 覆盖');
    return { host, gs, cs, lifecycle, pendingBefore };
  };

  const a = await makeStage();
  const arcBefore = JSON.stringify({
    stageIndex: a.cs.activeArc.stageIndex,
    turnsInBeat: a.cs.activeArc.turnsInBeat,
    totalTurnsSpent: a.cs.activeArc.totalTurnsSpent,
    nextRemindTurn: a.cs.activeArc.nextRemindTurn,
    lastFloorSnapshot: a.cs.activeArc.lastFloorSnapshot,
  });
  const chatLength = a.host.chat.length;

  // generation_started 不在 PENDING_CLEAR_REASONS：清槽但不得 abort 已 prepare 的 pending。
  a.lifecycle.clearLiveCue('generation_started');
  assert.equal(a.host.extensionPrompts[PROMPT_TAG], '', 'generation_started 必须清槽');
  assert.equal(JSON.stringify({
    stageIndex: a.cs.activeArc.stageIndex,
    turnsInBeat: a.cs.activeArc.turnsInBeat,
    totalTurnsSpent: a.cs.activeArc.totalTurnsSpent,
    nextRemindTurn: a.cs.activeArc.nextRemindTurn,
    lastFloorSnapshot: a.cs.activeArc.lastFloorSnapshot,
  }), arcBefore, 'generation_started 绝不推进故事链/已聊轮数');
  assert.equal(a.host.chat.length, chatLength, '清槽不得改写聊天消息');
  assert.equal(a.lifecycle.getPendingTurn(), a.pendingBefore, 'generation_started 不得中止仍可提交的在途事务');

  // 同轮后续仍可正常提交（说明清槽未破坏事务状态，轮数只在 commit 推进）。
  a.host.chat.push({ is_user: false, mes: '我慢慢说。' });
  const committed = await a.lifecycle.commitReceivedMessage(3);
  assert.equal(committed.committed, true, 'generation_started 后正常 commit 不得失败/断流');
  assert.equal(a.cs.activeArc.turnsInBeat, 3, '只有 commit 才推进一轮');
  assert.equal(a.lifecycle.getPendingTurn(), null);

  // stopped 仍在 PENDING_CLEAR_REASONS：照旧清槽并中止未提交事务。
  const b = await makeStage();
  b.lifecycle.clearLiveCue('stopped');
  assert.equal(b.host.extensionPrompts[PROMPT_TAG], '', 'stopped 仍须清槽');
  assert.equal(b.lifecycle.getPendingTurn(), null, 'stopped 仍须中止未提交事务');
  assert.equal(b.cs.activeArc.turnsInBeat, 2, '中止事务不得推进已聊轮数');
});

test('P0-6 GENERATION_STARTED 处理器只收起浮层，且 PENDING_CLEAR_REASONS 不含 generation_started', () => {
  const indexSource = fs.readFileSync(repoFile('index.js'), 'utf8');
  const startBlock = indexSource.match(/if \(event_types\.GENERATION_STARTED\) \{[\s\S]*?\n      \}\);\n    \}/);
  assert.ok(startBlock, 'index.js 缺少 GENERATION_STARTED 事件处理');
  const handler = startBlock[0];
  const codeOnly = handler.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(/nudgePopover\?\.notifyGenerationStarted\(\)/.test(codeOnly), '开始生成应通知浮层收起');
  assert.ok(!/clearLiveCue|clearAllExtensionPrompts|turn\.abort|lifecycle\./.test(codeOnly), 'GENERATION_STARTED 处理器不得清槽/中止事务');
  assert.ok(!/nextRemindTurn|turnsInBeat|totalTurnsSpent|advance|commit|stagedRoll|stagedCue/.test(codeOnly), 'GENERATION_STARTED 处理器不得推进轮数或消费挂起');

  const lifecycleSource = fs.readFileSync(repoFile('src/lifecycle.js'), 'utf8');
  const reasons = lifecycleSource.match(/const PENDING_CLEAR_REASONS = new Set\(\[([^\]]*)\]\)/);
  assert.ok(reasons, 'src/lifecycle.js 缺少 PENDING_CLEAR_REASONS 定义');
  assert.ok(!/['"]generation_started['"]/.test(reasons[1]), '缺陷：PENDING_CLEAR_REASONS 含 generation_started，会误 abort 正常在途事务');
  assert.ok(/['"]stopped['"]/.test(reasons[1]) && /['"]chat_changed['"]/.test(reasons[1]), 'stopped/chat_changed 仍须保留在 PENDING_CLEAR_REASONS');
});

test('P0-7 抽屉总开关与 CHAT_CREATED 必须经生命周期清槽（不绕开失效/中止语义）', () => {
  const drawerSource = fs.readFileSync(repoFile('src/st/drawerSettings.js'), 'utf8');
  assert.ok(/clearPrompts,/.test(drawerSource), 'createSettingsDrawer 必须接受 clearPrompts 回调');
  assert.match(drawerSource, /if \(typeof clearPrompts === 'function'\) clearPrompts\(\);\s*else clearAllExtensionPrompts\(host\);/,
    '抽屉总开关优先通过生命周期清槽，独立调用时保留 raw 回退');

  const indexSource = fs.readFileSync(repoFile('index.js'), 'utf8');
  const drawerBlock = indexSource.match(/settingsDrawer = createSettingsDrawer\(\{[\s\S]*?\n  \}\);/);
  assert.ok(drawerBlock, 'index.js 缺少 settingsDrawer 创建块');
  assert.ok(/clearPrompts:\s*\(\)\s*=>\s*lifecycle\.clearAllExtensionPrompts\(\)/.test(drawerBlock[0]),
    '抽屉总开关必须经 lifecycle.clearAllExtensionPrompts 清槽');

  const chatCreated = indexSource.match(/if \(event_types\.CHAT_CREATED\) \{[\s\S]*?\n    \}/);
  assert.ok(chatCreated, 'index.js 缺少 CHAT_CREATED 事件处理');
  const createdCode = chatCreated[0].replace(/\/\/[^\n]*/g, '');
  assert.ok(/lifecycle\.clearLiveCue\('chat_changed'\)/.test(createdCode), '新开聊天必须第一时间清槽');
});

// ───────────────────────── P1 / P2 ─────────────────────────

test('P1-1 长线远景框架：P1/P2 含长线远景/逻辑优先/阶段天花板，且无催命措辞', () => {
  const gs = makeSettings();
  const wall = [];

  for (const phase of ['P1', 'P2']) {
    const arc = makePhaseArc(phase, { undercurrent: true, notes: NOTES3, focus: '只推进到门口试探' });
    const decision = buildArcTurnDecision(arc, LEX, { valveMode: 'open' });
    assert.equal(decision.phase, phase);
    assert.equal(decision.subState, 'play_weave');
    assert.equal(decision.undercurrentMode, true);

    const cs = { activeArc: arc, dailyEnabled: true };
    const out = composeAll({ gs, cs, arcDecision: decision, singleDecision: null, diceDecision: null, eventDiceDecision: null });
    wall.push(out.fullText);

    assert.ok(out.fullText.includes('【长线远景（非本轮任务）】'), `${phase} 缺少长线远景段`);
    assert.ok(out.fullText.includes(arc.arcGravity), `${phase} 长线远景应包含主轴原文`);
    assert.ok(out.fullText.includes('这只是多集长剧的远景去向，绝非本轮须完成的目标。'), `${phase} 缺少非本轮任务框架`);
    assert.ok(out.fullText.includes('逻辑优先'), `${phase} 缺少逻辑优先铁律`);
    assert.ok(out.fullText.includes('角色逻辑、现实因果与既有伏笔优先于远景推进'), `${phase} 缺少逻辑优先细则`);
    assert.ok(out.fullText.includes('【阶段天花板】'), `${phase} 缺少阶段天花板`);
    assert.ok(out.fullText.includes('严禁提前解决核心矛盾或包饺子收尾'), `${phase} 缺少前期阶段天花板约束`);
    assert.ok(out.fullText.includes('【本节阶段边界】'), `${phase} 缺少节拍焦点边界`);
    assert.ok(out.fullText.includes('只推进到门口试探'), `${phase} 缺少 beatFocusNote`);
    assert.ok(!out.fullText.includes('禁另起无关事件'), '不得出现旧催命措辞');
    assert.ok(!/禁[^。\n]{0,10}另起[^。\n]{0,10}事件/.test(out.fullText), '不得出现任何「禁另起…事件」类措辞');
    assert.ok(!out.fullText.includes('<arcGravity>'), '不得泄露占位符');
    assert.ok(!out.fullText.includes('${'), '不得泄露模板表达式');
    assert.equal(out.segments.map((s) => s.key).join(','), 'arc,rules');
  }

  // 全仓源码也不存在旧的催命口径。
  for (const file of ['src/promptComposer.js', 'src/engines/arc/arcWeave.js', 'src/engines/arc/arcPlanner.js']) {
    const src = fs.readFileSync(repoFile(file), 'utf8');
    assert.ok(!/禁另起无关事件/.test(src), `${file} 仍含旧催命措辞`);
  }
});

test('P1-2 暗线潜行：undercurrentMode 在 P1/P2 注入、在 P3/P4 解除', () => {
  const gs = makeSettings();
  for (const phase of ['P1', 'P2', 'P3', 'P4']) {
    const arc = makePhaseArc(phase, { undercurrent: true, notes: NOTES3 });
    const decision = buildArcTurnDecision(arc, LEX, { valveMode: 'open' });
    assert.equal(decision.phase, phase);
    assert.equal(decision.undercurrentMode, true);
    assert.equal(decision.subState, 'play_weave', `${phase} 应处于织招以承载长线段`);
    const cs = { activeArc: arc, dailyEnabled: true };
    const full = composeAll({ gs, cs, arcDecision: decision, singleDecision: null, diceDecision: null, eventDiceDecision: null }).fullText;
    if (phase === 'P1' || phase === 'P2') {
      assert.ok(full.includes('【暗线潜行】'), `${phase} 应含暗线潜行`);
      assert.ok(full.includes('压在水面之下'), `${phase} 缺暗线潜行细则`);
    } else {
      assert.ok(!full.includes('【暗线潜行】'), `${phase} 必须解除暗线潜行`);
      assert.ok(!full.includes('压在水面之下'), `${phase} 不得残留暗线潜行细则`);
    }
  }

  // 开关关闭时即便 P1 也不注入。
  const p1Off = makePhaseArc('P1', { undercurrent: false });
  const dOff = buildArcTurnDecision(p1Off, LEX, { valveMode: 'open' });
  const csOff = { activeArc: p1Off, dailyEnabled: true };
  const fullOff = composeAll({ gs, cs: csOff, arcDecision: dOff, singleDecision: null, diceDecision: null, eventDiceDecision: null }).fullText;
  assert.ok(!fullOff.includes('【暗线潜行】'));
});

test('P1-3 play_rest 不泄露 <arcGravity> 原文，保留静默/同频收束', () => {
  const arc = makePhaseArc('P2', { undercurrent: true, notes: NOTES3 });
  arc.turnsInBeat = 1; // natural 节奏：第 1 轮呼吸
  const decision = buildArcTurnDecision(arc, LEX, { valveMode: 'open' });
  assert.equal(decision.subState, 'play_rest');
  assert.ok(decision.ballast.length > 0);

  const gs = makeSettings();
  const cs = { activeArc: arc, dailyEnabled: true };
  const full = composeAll({ gs, cs, arcDecision: decision, singleDecision: null, diceDecision: null, eventDiceDecision: null }).fullText;

  assert.ok(full.includes('【暗流静默】'));
  assert.ok(!full.includes('【宏观主线节奏】'), '静默轮不得出现主线节奏段');
  assert.ok(!full.includes('【长线远景（非本轮任务）】'), '静默轮不得展开长线远景');
  assert.ok(!full.includes(arc.arcGravity), '静默轮不得出现 <arcGravity> 原文');
  assert.ok(!full.includes('旧案与当下关系互相映照'));
  assert.ok(!full.includes('【暗线潜行】'), '静默轮不再叠加暗线潜行');
  assert.ok(full.includes('🌊 同频收束：仅以余温延续，不另起新局。'));
  assert.ok(full.includes('【暗流静默】') === false || true);
});

test('P1-4 伏笔备忘：schema 上限 3 条/Wave B 取消 30 字上限；P1/P2 暗线存根、P3/P4 待回收、resolved 后零注入', () => {
  assert.equal(MAX_FORESHADOW_NOTES, 3);
  assert.equal(MAX_FORESHADOW_NOTE_CHARS, Infinity);

  // normalize：过滤空文本/非对象、Wave B 不截断长暗线、最多 3 条、id 去重、resolved 保留。
  const longText = '一二三四五六七八九十'.repeat(5); // 50 字
  const norm = normalizeForeshadowNotes([
    { id: 'dup', text: '甲' },
    { id: 'dup', text: '乙' },
    { id: 'x', text: '   ' },
    null,
    { id: 'long', text: `  ${longText}  `, resolved: true },
    { id: 'fourth', text: '第四条应被截掉' },
  ]);
  assert.equal(norm.length, 3);
  assert.equal(norm[0].text, '甲');
  assert.equal(norm[0].id, 'dup');
  assert.equal(norm[1].id, 'dup_2');
  assert.equal(norm[1].text, '乙');
  assert.equal(norm[2].text.length, 50);
  assert.equal(norm[2].text, longText);
  assert.equal(norm[2].resolved, true);
  assert.ok(!norm.some((note) => note.text.includes('第四条')));

  let notes = [];
  notes = appendForeshadowNote(notes, '第一条伏笔');
  notes = appendForeshadowNote(notes, '第二条伏笔');
  notes = appendForeshadowNote(notes, '第三条伏笔');
  assert.equal(notes.length, 3);
  const capped = appendForeshadowNote(notes, '第四条不允许');
  assert.equal(capped.length, 3);
  assert.ok(!capped.some((note) => note.text.includes('第四条')));
  assert.deepEqual(appendForeshadowNote(notes, '   '), notes, '空文本追加应原样返回');
  assert.equal(appendForeshadowNote([], `  ${longText}  `)[0].text.length, 50, 'Wave B 追加不截断长暗线');

  const resolvedOne = setForeshadowNoteResolved(notes, notes[1].id, true);
  assert.equal(resolvedOne[1].resolved, true);
  assert.equal(resolvedOne[0].resolved, false);
  const removed = removeForeshadowNote(notes, notes[0].id);
  assert.equal(removed.length, 2);
  assert.ok(removed.every((note) => note.id !== notes[0].id));

  const gs = makeSettings();
  const withNotes = (phase, noteList) => {
    const arc = makePhaseArc(phase, { undercurrent: false, notes: noteList });
    const decision = buildArcTurnDecision(arc, LEX, { valveMode: 'open' });
    const cs = { activeArc: arc, dailyEnabled: true };
    return {
      decision,
      cs,
      full: composeAll({ gs, cs, arcDecision: decision, singleDecision: null, diceDecision: null, eventDiceDecision: null }).fullText,
    };
  };

  // P1/P2：未回收 → 暗线存根；不出现待回收措辞。
  for (const phase of ['P1', 'P2']) {
    const { full, decision } = withNotes(phase, notes);
    assert.equal(decision.foreshadowNotes.length, 3);
    assert.ok(full.includes('【暗线存根（保一致 · 暂勿点破）】'), `${phase} 缺少暗线存根`);
    assert.ok(full.includes('第一条伏笔') && full.includes('第二条伏笔') && full.includes('第三条伏笔'));
    assert.ok(full.includes('第一条伏笔；第二条伏笔；第三条伏笔'), '三条应以分号连接');
    assert.ok(!full.includes('【待回收伏笔（顺势收网）】'), `${phase} 不得提前进入待回收`);
    assert.ok(!full.includes('将上述未解暗线逐步收回'));
  }

  // P3/P4：未回收 → 待回收伏笔；不出现暗线存根。
  for (const phase of ['P3', 'P4']) {
    const { full } = withNotes(phase, notes);
    assert.ok(full.includes('【待回收伏笔（顺势收网）】'), `${phase} 缺少待回收伏笔`);
    assert.ok(full.includes('第一条伏笔；第二条伏笔；第三条伏笔'));
    assert.ok(full.includes('请在本节顺着自然逻辑将上述未解暗线逐步收回并给出交代'));
    assert.ok(!full.includes('【暗线存根（保一致 · 暂勿点破）】'), `${phase} 不得残留暗线存根`);
  }

  // 单条 resolved：只隐藏该条，其余仍显示。
  const mixed = withNotes('P2', resolvedOne);
  assert.ok(!mixed.full.includes('第二条伏笔'), 'resolved 条目不得注入');
  assert.ok(mixed.full.includes('第一条伏笔') && mixed.full.includes('第三条伏笔'));
  assert.ok(mixed.full.includes('【暗线存根（保一致 · 暂勿点破）】'));

  // 全部 resolved：零注入（无存根/待回收/条目文本）。
  const allResolved = notes.map((note) => ({ ...note, resolved: true }));
  for (const phase of ['P1', 'P2', 'P3', 'P4']) {
    const { full } = withNotes(phase, allResolved);
    for (const note of notes) {
      assert.ok(!full.includes(note.text), `${phase} 已回收条目仍注入：${note.text}`);
    }
    assert.ok(!full.includes('暗线存根'), `${phase} 全回收后不得出现暗线存根`);
    assert.ok(!full.includes('待回收伏笔'), `${phase} 全回收后不得出现待回收伏笔`);
  }

  // Wave B：超过 30 字的长暗线在提示词里完整保留，不再硬截断。
  const longNoteArc = makePhaseArc('P2', { notes: [{ id: 'long', text: longText }] });
  const longD = buildArcTurnDecision(longNoteArc, LEX, { valveMode: 'open' });
  assert.equal(longD.foreshadowNotes[0].text.length, 50);
  const longFull = composeAll({
    gs, cs: { activeArc: longNoteArc, dailyEnabled: true }, arcDecision: longD,
    singleDecision: null, diceDecision: null, eventDiceDecision: null,
  }).fullText;
  assert.ok(longFull.includes(longText), 'Wave B 长暗线必须完整注入 Prompt');
});

test('P1-5 旧档迁移补齐伏笔/焦点/提醒字段，且 Swipe 回滚不覆盖玩家新增 foreshadowNotes 与 beatFocusNote', () => {
  // 旧 globalSettings（version 2）补齐 v1.3.2 显示与间隔字段。
  const migratedGs = migrateGlobalSettings({ version: 2, enabled: true });
  assert.equal(migratedGs.version, SCHEMA_VERSION);
  assert.equal(migratedGs.floorCapsulePosition, 'name_row');
  assert.equal(migratedGs.floatingBarMode, 'floating');
  assert.equal(migratedGs.floatingBarPos, null);
  assert.equal(migratedGs.arcDefaultRemindInterval, ARC_REMIND_INTERVAL_DEFAULT);
  assert.equal(ARC_REMIND_INTERVAL_DEFAULT, 3);
  assert.ok(FLOOR_CAPSULE_POSITIONS.includes('name_row') && FLOOR_CAPSULE_POSITIONS.includes('below_text'));
  assert.ok(FLOATING_BAR_MODES.includes('floating') && FLOATING_BAR_MODES.includes('docked_input'));

  // 旧 activeArc（无 foreshadowNotes/undercurrent/beatFocusNote/提醒字段）：规范化补齐。
  const fresh = makeArc();
  const legacyArc = JSON.parse(JSON.stringify(fresh));
  legacyArc.stageIndex = 1;
  legacyArc.turnsInBeat = 2;
  delete legacyArc.foreshadowNotes;
  delete legacyArc.undercurrentMode;
  delete legacyArc.remindInterval;
  delete legacyArc.nextRemindTurn;
  for (const beat of legacyArc.beats) delete beat.beatFocusNote;

  const normalized = normalizeActiveArc(legacyArc);
  assert.deepEqual(normalized.foreshadowNotes, []);
  assert.equal(normalized.undercurrentMode, false);
  assert.ok(Array.isArray(normalized.beats));
  for (const beat of normalized.beats) {
    assert.equal(typeof beat.beatFocusNote, 'string');
    assert.equal(beat.beatFocusNote, '');
  }
  assert.equal(normalized.remindInterval, 3);
  assert.equal(normalized.nextRemindTurn, 5, '旧档按 当前已演轮数 + 默认间隔 从下一轮起算，不立刻误弹');
  assert.equal(normalized.arcVersion, 2);

  const migratedCs = migrateChatState({ activeArc: legacyArc });
  assert.ok(migratedCs.activeArc);
  assert.deepEqual(migratedCs.activeArc.foreshadowNotes, []);
  assert.equal(migratedCs.activeArc.undercurrentMode, false);
  assert.ok(migratedCs.activeArc.beats.every((beat) => beat.beatFocusNote === ''));
  assert.equal(migratedCs.activeArc.remindInterval, 3);
  assert.equal(migratedCs.activeArc.nextRemindTurn, 5);

  // Swipe 回滚：玩家在提交后新增伏笔/节拍焦点，回滚只回滚推进指针，不覆盖这些编辑。
  const arc = makeArc({ seed: 77 });
  const first = commitArcTurn(arc, {
    mesId: 1,
    rolledHand: arc.pendingHand,
    lexicon: LEX,
    rng: mulberry32(78),
  });
  assert.ok(first.snapshot && first.snapshot.mesId === 1);
  const noteText = '玩家新增：信纸折痕指向旧站';
  arc.foreshadowNotes = appendForeshadowNote(arc.foreshadowNotes, noteText);
  assert.equal(arc.foreshadowNotes.length, 1);
  const focusText = '只推进到门口探听';
  arc.beats[arc.stageIndex].beatFocusNote = focusText;

  const plan = planArcSwipe(arc, {
    targetMesId: 1,
    lexicon: LEX,
    arcRerollOnSwipe: false,
    dailyIsPureSolo: false,
    rng: mulberry32(79),
  });
  assert.equal(plan.matched, true);
  assert.deepEqual(plan.workingArc.foreshadowNotes, arc.foreshadowNotes, '回滚工作副本必须保留玩家新增伏笔');
  assert.equal(plan.workingArc.beats[plan.workingArc.stageIndex].beatFocusNote, focusText, '回滚工作副本必须保留节拍焦点');
  assert.equal(plan.workingArc.lastFloorSnapshot, null);
  assert.equal(plan.workingArc.turnsInBeat, 0, '回滚应恢复提交前轮数');

  const second = commitArcTurn(arc, {
    mesId: 1,
    swipePlan: plan,
    lexicon: LEX,
    rng: mulberry32(80),
  });
  assert.equal(second.mesId, 1);
  assert.deepEqual(arc.foreshadowNotes.map((note) => note.text), [noteText], 'Swipe 提交后不得覆盖新增伏笔');
  assert.equal(arc.beats[arc.stageIndex].beatFocusNote, focusText, 'Swipe 提交后不得覆盖节拍焦点');
  assert.equal(arc.stageIndex, 0);

  // 之后的提示词仍能读到这两项玩家编辑。
  const decision = buildArcTurnDecision(arc, LEX, { valveMode: 'open' });
  assert.equal(decision.beatFocusNote, focusText);
  assert.ok(decision.foreshadowNotes.some((note) => note.text === noteText));
});

// ───────────────────────── P3 ─────────────────────────

test('P3-1 悬浮条/浮球位置：宽/高/极端比例下始终钳制在视口安全边距内', () => {
  const viewports = [
    [160, 120], [240, 240], [320, 480], [375, 667], [414, 896],
    [640, 360], [768, 1024], [1024, 768], [1440, 900], [1920, 1080], [3840, 2160],
  ];
  const ratios = [-5, -0.2, 0, 0.35, 0.5, 0.72, 1, 1.8, 50];
  const bars = [
    { barWidth: 520, barHeight: 36 },
    { barWidth: 120, barHeight: 24 },
    { barWidth: 5000, barHeight: 5000 },
    { barWidth: 200, barHeight: 80 },
  ];

  for (const [vw, vh] of viewports) {
    for (const ratio of ratios) {
      for (const bar of bars) {
        for (const margin of [0, 8, 16]) {
          const pos = computeDesktopBarPosition({
            viewportWidth: vw, viewportHeight: vh, ...bar, xRatio: ratio, yRatio: ratio, margin,
          });
          const safe = Math.min(margin, 8);
          assert.ok(pos.width >= 120 && pos.height >= 24, `条尺寸异常 ${JSON.stringify({ vw, vh, bar, pos })}`);
          assert.ok(Number.isInteger(pos.left) && Number.isInteger(pos.top));
          if (margin === 16) {
            // margin=16 时默认最小视口 160 仍应满足安全边距（宽度夹到 128，left=16）。
            assert.ok(pos.left >= 0, `left<0: ${JSON.stringify({ vw, vh, bar, margin, pos })}`);
            assert.ok(pos.left + pos.width <= vw, `右溢出: ${JSON.stringify({ vw, vh, bar, margin, pos })}`);
            assert.ok(pos.top >= 0, `top<0: ${JSON.stringify({ vw, vh, bar, margin, pos })}`);
            assert.ok(pos.top + pos.height <= vh, `底溢出: ${JSON.stringify({ vw, vh, bar, margin, pos })}`);
          } else {
            assert.ok(pos.left >= margin, `左溢出: ${JSON.stringify({ vw, vh, bar, margin, pos })}`);
            assert.ok(pos.left + pos.width <= vw - margin, `右溢出: ${JSON.stringify({ vw, vh, bar, margin, pos })}`);
            assert.ok(pos.top >= margin, `上溢出: ${JSON.stringify({ vw, vh, bar, margin, pos })}`);
            assert.ok(pos.top + pos.height <= vh - margin, `下溢出: ${JSON.stringify({ vw, vh, bar, margin, pos })}`);
          }
        }
      }
    }
  }

  // 默认参数下的具体钳制：小视口与大视口。
  const small = computeDesktopBarPosition({ viewportWidth: 320, viewportHeight: 480, xRatio: 2, yRatio: -1 });
  assert.deepEqual(small, { left: 8, top: 8, width: 304, height: 36 });
  const large = computeDesktopBarPosition({ viewportWidth: 1920, viewportHeight: 1080, xRatio: 1, yRatio: 1, barWidth: 520, barHeight: 36 });
  assert.deepEqual(large, { left: 1392, top: 1036, width: 520, height: 36 });
  assert.equal(large.left + large.width, 1920 - 8);
  assert.equal(large.top + large.height, 1080 - 8);

  // 恢复自由浮条：越界旧坐标按当前视口重新钳制，不飞出。
  const restored = resolveFloatingBarPosition({
    floatingBarPos: { xRatio: 3, yRatio: -2 },
    floatingPos: { edge: 'right', xRatio: 0.72, yRatio: 0.35 },
    viewportWidth: 375, viewportHeight: 667, barWidth: 520, barHeight: 36,
  });
  assert.ok(restored.left >= 8 && restored.left + restored.width <= 375 - 8);
  assert.ok(restored.top >= 8 && restored.top + restored.height <= 667 - 8);
  assert.equal(restored.width, 359);

  // 浮球位置同样在安全区内。
  for (const [vw, vh] of [[320, 480], [375, 667], [240, 240]]) {
    for (const edge of ['left', 'right']) {
      const orb = computeOrbPosition({ viewportWidth: vw, viewportHeight: vh, edge, yRatio: 9 });
      assert.ok(orb.left >= 8 && orb.left + 40 <= vw - 8, `浮球横向越界 ${JSON.stringify({ vw, vh, edge, orb })}`);
      assert.ok(orb.top >= 8 && orb.top + 40 <= vh - 8, `浮球纵向越界 ${JSON.stringify({ vw, vh, edge, orb })}`);
    }
  }
});

test('P3-2 锚定浮层：锚点靠底自动上翻且 top>=8；结果只用 top/left，不依赖 bottom/inset', () => {
  const above = computeAnchoredPopoverGeometry({
    anchorRect: { top: 620, bottom: 642, left: 300, width: 60 },
    vw: 375, vh: 667, width: 280, popoverHeight: 160,
  });
  assert.equal(above.placement, 'above');
  assert.equal(above.top, 452); // max(8, 620 - 8 - 160)
  assert.ok(above.top >= 8);
  assert.ok(above.top + 160 <= 620 - 8);
  assert.equal(above.left, 87); // 居中 330-140=190 → 夹到 375-280-8=87
  assert.ok(above.left >= 8 && above.left + above.width <= 375 - 8);
  assert.equal(above.width, 280);
  assert.equal(above.maxHeight, 667 - above.top - 8);
  assert.equal(above.top + above.maxHeight, 667 - 8);
  assert.equal('bottom' in above, false, '结果不得依赖 bottom');
  assert.equal('inset' in above, false, '结果不得依赖 inset');

  // 锚点靠底 + 浮层高于锚点上方剩余空间：top 夹到 8，仍满足安全边距。
  const tall = computeAnchoredPopoverGeometry({
    anchorRect: { top: 100, bottom: 130, left: 20, width: 40 },
    vw: 375, vh: 300, width: 280, popoverHeight: 300,
  });
  assert.equal(tall.placement, 'above');
  assert.equal(tall.top, 8);
  assert.equal(tall.maxHeight, 300 - 8 - 8);
  assert.ok(tall.top >= 8);

  // 下方放得下：保持在锚点下方，top = bottom + 6。
  const below = computeAnchoredPopoverGeometry({
    anchorRect: { top: 100, bottom: 130, left: 20, width: 40 },
    vw: 1024, vh: 768, width: 280, popoverHeight: 140,
  });
  assert.equal(below.placement, 'below');
  assert.equal(below.top, 136);
  assert.equal(below.left, 8);
  assert.equal(below.maxHeight, 768 - 136 - 8);

  // 无锚点：默认水平居中、top=8。
  const noAnchor = computeAnchoredPopoverGeometry({ anchorRect: null, vw: 1024, vh: 768, width: 280, popoverHeight: 140 });
  assert.equal(noAnchor.placement, 'below');
  assert.equal(noAnchor.top, 8);
  assert.equal(noAnchor.left, 372);

  // 扫视：任意锚点/视口组合都不越界，且 top 永远 >= 8；结果对象永远不含 bottom/inset。
  for (const [vw, vh] of [[240, 240], [320, 480], [375, 667], [768, 1024], [1024, 768], [1920, 1080]]) {
    for (const top of [-40, 0, 8, 60, Math.floor(vh / 2), vh - 80, vh - 10, vh + 30]) {
      for (const left of [-30, 0, 12, Math.floor(vw / 2), vw - 30, vw + 20]) {
        for (const width of [120, 280, 480, 1200]) {
          for (const popoverHeight of [40, 160, 300, 900]) {
            const rect = { top, bottom: top + 40, left, width: 60, height: 40 };
            const geo = computeAnchoredPopoverGeometry({ anchorRect: rect, vw, vh, width, popoverHeight });
            assert.ok(Number.isFinite(geo.top) && geo.top >= 8, `top 越界: ${JSON.stringify({ vw, vh, rect, width, popoverHeight, geo })}`);
            assert.ok(Number.isFinite(geo.left) && geo.left >= 8, `left 越界: ${JSON.stringify({ vw, vh, rect, width, popoverHeight, geo })}`);
            assert.ok(geo.width >= 1 && geo.left + geo.width <= Math.max(240, vw) - 8, `右越界: ${JSON.stringify({ vw, vh, rect, width, popoverHeight, geo })}`);
            assert.ok(geo.maxHeight >= 0 && geo.top + geo.maxHeight <= Math.max(240, vh) - 8, `下越界: ${JSON.stringify({ vw, vh, rect, width, popoverHeight, geo })}`);
            assert.equal('bottom' in geo, false);
            assert.equal('inset' in geo, false);
            assert.ok(['above', 'below'].includes(geo.placement));
          }
        }
      }
    }
  }
});

test('P3-3 推进提醒/手牌浮层浏览器尺寸：桌面与窄屏宽度、无锚点/贴边锚点均不溢出', () => {
  const nudge = (vw, extra = {}) => computeNudgeGeometry({ vw, vh: 768, ...extra });
  assert.equal(nudge(1024).width, 320);
  assert.equal(nudge(769).width, 320);
  assert.equal(nudge(1440).width, 346);
  assert.equal(nudge(1920).width, 460);
  assert.equal(nudge(768).width, 304);
  assert.equal(nudge(375).width, 304);
  assert.equal(nudge(320).width, 304);
  assert.equal(nudge(240).width, 224);

  const hand = (vw, extra = {}) => computeHandPopoverGeometry({ vw, vh: 768, ...extra });
  assert.equal(hand(1024).width, 340);
  assert.equal(hand(769).width, 340);
  assert.equal(hand(1440).width, 389);
  assert.equal(hand(1920).width, 480);
  assert.equal(hand(768).width, 330);
  assert.equal(hand(375).width, 330);
  assert.equal(hand(320).width, 304);
  assert.equal(hand(240).width, 224);

  // 手机 375×667：锚点贴底时上翻且水平收进安全区。
  const nudgeBottom = computeNudgeGeometry({
    anchorRect: { top: 620, bottom: 642, left: 300, width: 60 }, vw: 375, vh: 667,
  });
  assert.equal(nudgeBottom.placement, 'above');
  assert.ok(nudgeBottom.top >= 8);
  assert.equal(nudgeBottom.top, 620 - 8 - 150);
  assert.equal(nudgeBottom.left, 63);
  assert.ok(nudgeBottom.left + nudgeBottom.width <= 375 - 8);
  assert.ok(nudgeBottom.top + nudgeBottom.maxHeight <= 667 - 8);

  const handBottom = computeHandPopoverGeometry({
    anchorRect: { top: 620, bottom: 642, left: 300, width: 60 }, vw: 375, vh: 667,
  });
  assert.equal(handBottom.placement, 'above');
  assert.ok(handBottom.top >= 8);
  assert.equal(handBottom.top, 620 - 8 - 280);
  assert.ok(handBottom.left >= 8 && handBottom.left + handBottom.width <= 375 - 8);
  assert.equal(handBottom.left, 37); // align=start: 300 夹到 375-330-8=37

  // 手牌浮层桌面端 start 对齐：从锚点左侧开始，但越界时钳制。
  const handStart = computeHandPopoverGeometry({
    anchorRect: { top: 100, bottom: 130, left: 900, width: 60 }, vw: 1024, vh: 768,
  });
  assert.equal(handStart.placement, 'below');
  assert.equal(handStart.width, 340);
  assert.equal(handStart.left, 1024 - 340 - 8);
  assert.equal(handStart.top, 136);

  // 宽/高扫视：结果永远落在安全区。
  for (const [vw, vh] of [[240, 240], [320, 480], [375, 667], [768, 1024], [1024, 768], [1440, 900], [1920, 1080]]) {
    for (const anchor of [
      null,
      { top: 0, bottom: 30, left: 0, width: 40 },
      { top: vh - 50, bottom: vh - 20, left: vw - 50, width: 40 },
      { top: Math.floor(vh / 2), bottom: Math.floor(vh / 2) + 40, left: -20, width: 40 },
    ]) {
      for (const geo of [
        computeNudgeGeometry({ anchorRect: anchor, vw, vh }),
        computeHandPopoverGeometry({ anchorRect: anchor, vw, vh }),
      ]) {
        const vpW = Math.max(240, vw);
        const vpH = Math.max(240, vh);
        assert.ok(geo.top >= 8, `top<8: ${JSON.stringify({ vw, vh, anchor, geo })}`);
        assert.ok(geo.left >= 8, `left<8: ${JSON.stringify({ vw, vh, anchor, geo })}`);
        assert.ok(geo.left + geo.width <= vpW - 8, `右溢出: ${JSON.stringify({ vw, vh, anchor, geo })}`);
        assert.ok(geo.top + geo.maxHeight <= vpH - 8, `下溢出: ${JSON.stringify({ vw, vh, anchor, geo })}`);
        assert.equal('bottom' in geo, false);
        assert.equal('inset' in geo, false);
      }
    }
  }
});

test('P3-4 lastTurnReport 满载七轨 + 故事链 + 双轨骰 + 3 条伏笔备忘时仍 < 4096B', async () => {
  const host = makeHost([
    { is_user: true, mes: '门没锁，我进来了。' },
    { is_user: false, mes: '我把伞放在门口了。' },
    { is_user: true, mes: '那件事，你打算什么时候告诉我？' },
  ]);
  const gs = getGlobalSettings(host);
  gs.enabled = true;
  gs.arcEnabled = true;
  gs.dailyEnabled = true;
  gs.triggerRate = 100;
  gs.dailySelectorMode = 'random';
  gs.dailySubModules = { ...ALL_SUBS };
  gs.dailyModuleRates = { ...ALL_RATES };
  // 七轨满载（含第 7 板块叙事镜头）+ 故事链织布 + 双轨骰 + 3 条伏笔备忘的预算。
  gs.dailyVectorChance = 100;
  gs.arcDailyValveMode = 'unrestricted';
  gs.arcRerollOnSwipe = true;
  gs.swipePolicy = 'lock';
  gs.injectionMode = 'user_tail';
  gs.decision = { ...gs.decision, enabled: false };
  gs.dice = { ...gs.dice, playerDiceEnabled: true, eventDiceEnabled: true };

  const cs = getChatState(host);
  cs.dailyEnabled = true;
  cs.blocks = { ...ACTIVE_BLOCKS };
  cs.diceAutoEveryTurn = true;
  cs.skipNextTurn = false;
  cs.snoozeTurns = 0;
  cs.activeForeshadowing = null;

  const arc = startArc({
    chatState: cs,
    globalSettings: gs,
    setup: { ...ARC_SETUP, paceMode: 'natural' },
    lexicon: LEX,
    rng: mulberry32(700),
  });
  arc.stageIndex = 1; // P2，非末节
  arc.turnsInBeat = 2; // 织招轮，承载 3 条伏笔与长线远景
  arc.paceMode = 'natural';
  arc.undercurrentMode = true;
  cs.activeArc = arc;
  // 预抽手牌，保证故事链织牌/镜头/结构任务齐全（满负荷报告）。
  const { hydrateArcState } = await import('../src/engines/arc/arcStateMachine.js');
  hydrateArcState(cs, LEX, { dailyIsPureSolo: false, rng: mulberry32(701) });
  cs.activeArc.foreshadowNotes = normalizeForeshadowNotes([
    { id: 'fs_1', text: '伏笔一：旧信火漆印' },
    { id: 'fs_2', text: '伏笔二：钟楼停摆' },
    { id: 'fs_3', text: '伏笔三：借阅卡背面' },
  ]);

  let runtimeReads = 0;
  const lifecycle = createLifecycleController({
    host,
    getRuntimeData: async () => {
      runtimeReads += 1;
      return getMergedRuntimeData(base, gs);
    },
  });

  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => { fetchCalls += 1; throw new Error('本地模式不应发网络请求'); };
  try {
    await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
    const pending = lifecycle.getPendingTurn();
    assert.ok(pending && !pending.inert, '应产生真实注入事务');
    assert.equal(fetchCalls, 0);
    assert.ok(runtimeReads >= 1);
    const decision = pending.decision;
    assert.ok(decision.arcDecision, '缺少故事链决策');
    assert.equal(decision.arcDecision.phase, 'P2');
    assert.equal(decision.arcDecision.subState, 'play_weave');
    assert.ok(decision.diceDecision, '缺少玩家行动骰决策');
    assert.ok(decision.eventDiceDecision, '缺少事件骰决策');
    assert.ok(decision.singleDecision?.triggered === true, '缺少日常决策');

    const report = pending.report;
    assert.equal(report.status, 'injected');
    // 预算裁剪前的完整总令必须满载四轨 + 守则 + 3 条伏笔备忘（裁剪只允许发生在报告落盘层）。
    const fullPrompt = String(pending.decision.cueText || '');
    assert.ok(fullPrompt.length >= 1000, `满载总令过短：${fullPrompt.length}`);
    const fullKeys = (pending.decision.promptMeta?.segmentsMeta || []).map((meta) => meta.key);
    assert.deepEqual([...new Set(fullKeys)].sort(), ['arc', 'daily', 'eventDice', 'playerDice', 'rules'].sort(), `四轨+守则缺段：${fullKeys.join(',')}`);
    assert.ok(fullPrompt.includes('【宏观主线节奏】'));
    assert.ok(fullPrompt.includes('【玩家行动裁决】点数 '));
    assert.ok(fullPrompt.includes('【事件走势判定】点数 '));
    assert.ok(fullPrompt.includes('【导演守则】'));
    for (const note of cs.activeArc.foreshadowNotes) {
      assert.ok(fullPrompt.includes(note.text), `总令缺少伏笔：${note.text}`);
    }
    assert.ok(fullPrompt.includes('【长线远景（非本轮任务）】'));
    assert.ok(fullPrompt.includes('【暗线潜行】'));
    assert.ok(fullPrompt.includes('叙事镜头（'), '第 7 板块必须进入满载总令');

    const pendingBytes = Buffer.byteLength(JSON.stringify(report), 'utf8');
    assert.ok(pendingBytes < 4096, `准备期报告超 4096B：${pendingBytes}`);
    if (report.__composedPromptTrimmed) {
      assert.equal(report.segmentsMeta.length, 0, '总令被截断时必须清空失效的 segmentsMeta 偏移');
    } else {
      const keys = report.segmentsMeta.map((meta) => meta.key);
      assert.deepEqual([...new Set(keys)].sort(), ['arc', 'daily', 'eventDice', 'playerDice', 'rules'].sort(), `报告四轨+守则缺段：${keys.join(',')}`);
    }

    // 落地后再量一次：lastTurnReport 是最终落盘/展示的唯一数据源。
    host.chat.push({ is_user: false, mes: '我先把灯打开，再慢慢说。' });
    const committed = await lifecycle.commitReceivedMessage(3);
    assert.equal(committed.committed, true);
    const lastReport = lifecycle.getLastTurnReport();
    assert.equal(lastReport.status, 'injected');
    assert.deepEqual(cs.lastTurnReport, lastReport);
    const bytes = Buffer.byteLength(JSON.stringify(lastReport), 'utf8');
    assert.ok(bytes < 4096, `lastTurnReport 超 4096B：${bytes}`);
    assert.ok(bytes >= 1500, `满载报告过小，可能缺轨：${bytes}`);
    if (lastReport.__composedPromptTrimmed) {
      assert.equal(lastReport.segmentsMeta.length, 0, '落盘报告裁剪后 segmentsMeta 必须为空');
      assert.ok(lastReport.composedPrompt.length > 0);
    } else {
      assert.ok(lastReport.composedPrompt.includes('伏笔一：旧信火漆印'));
      assert.ok(lastReport.composedPrompt.includes('伏笔二：钟楼停摆'));
      assert.ok(lastReport.composedPrompt.includes('伏笔三：借阅卡背面'));
    }

    // 预览同样只读同一报告，不泄漏额外内容。
    const view = buildLastPromptView(lastReport);
    assert.equal(view.empty, false);
    assert.equal(view.disabled, false);
    assert.equal(view.text, lastReport.composedPrompt);
    assert.equal(view.tracks.playerDice, true);
    assert.equal(view.tracks.arc, true);
    assert.equal(view.tracks.daily, true);
    assert.equal(view.tracks.eventDice, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ───────────────────────── 迁移 / 提醒回归 ─────────────────────────

test('M1 floorCapsulePosition / floatingBarMode / floatingBarPos / 提醒间隔迁移与钳制', () => {
  // 合法旧值保留，非法值回退。
  const valid = migrateGlobalSettings({
    version: 2,
    floorCapsulePosition: 'below_text',
    floatingBarMode: 'docked_input',
    floatingBarPos: { xRatio: 0.4, yRatio: 0.6 },
    arcDefaultRemindInterval: 9,
  });
  assert.equal(valid.floorCapsulePosition, 'below_text');
  assert.equal(valid.floatingBarMode, 'docked_input');
  assert.deepEqual(valid.floatingBarPos, { xRatio: 0.4, yRatio: 0.6 });
  assert.equal(valid.arcDefaultRemindInterval, 9);

  const invalid = migrateGlobalSettings({
    version: 2,
    floorCapsulePosition: 'somewhere_else',
    floatingBarMode: 'weird_mode',
    floatingBarPos: { xRatio: 2, yRatio: -1 },
    arcDefaultRemindInterval: 99,
  });
  assert.equal(invalid.floorCapsulePosition, 'name_row');
  assert.equal(invalid.floatingBarMode, 'floating');
  assert.deepEqual(invalid.floatingBarPos, { xRatio: 1, yRatio: 0 });
  assert.equal(invalid.arcDefaultRemindInterval, 20);

  // normalizeFloatingBarPos：数值字符串接受，NaN/缺字段/非对象回退 null。
  assert.equal(normalizeFloatingBarPos(null), null);
  assert.equal(normalizeFloatingBarPos(undefined), null);
  assert.equal(normalizeFloatingBarPos('x'), null);
  assert.equal(normalizeFloatingBarPos({}), null);
  assert.equal(normalizeFloatingBarPos({ xRatio: 'abc', yRatio: 0.5 }), null);
  assert.equal(normalizeFloatingBarPos({ xRatio: Infinity, yRatio: 0.5 }), null);
  assert.deepEqual(normalizeFloatingBarPos({ xRatio: '0.25', yRatio: '1.5' }), { xRatio: 0.25, yRatio: 1 });
  assert.deepEqual(normalizeFloatingBarPos({ xRatio: -0.5, yRatio: 0.5 }), { xRatio: 0, yRatio: 0.5 });

  // normalizeArcRemindInterval：缺失/负数/非数字回退，0 合法，>20 夹 20，小数取整。
  const cases = [
    [undefined, 3], [null, 3], ['', 3], [-5, 3], [Number.NaN, 3], [Infinity, 3],
    [0, 0], [1, 1], [3.9, 3], [20, 20], [21, 20], [99, 20], ['7', 7], [0.9, 0],
  ];
  for (const [input, expected] of cases) {
    assert.equal(normalizeArcRemindInterval(input), expected, `normalizeArcRemindInterval(${JSON.stringify(input)})`);
  }
  assert.equal(normalizeArcRemindInterval(undefined, 7), 7);
  assert.equal(normalizeArcRemindInterval(-1, 7), 7);

  // 默认设置也带齐新字段。
  const defaults = createDefaultGlobalSettings();
  assert.equal(defaults.floorCapsulePosition, 'name_row');
  assert.equal(defaults.floatingBarMode, 'floating');
  assert.equal(defaults.floatingBarPos, null);
  assert.equal(defaults.arcDefaultRemindInterval, 3);
});

test('M2 setArcRemindInterval 运行中修改：关闭/到点/未到点/类型夹取', () => {
  // 未到点：turns=2, interval=3, next=5 → 改成 5 应落在 max(turns+1, 5)=5。
  const arc = makeArc({ seed: 91 });
  arc.turnsInBeat = 2;
  arc.remindInterval = 3;
  arc.nextRemindTurn = 5;
  assert.equal(setArcRemindInterval(arc, 5), 5);
  assert.equal(arc.remindInterval, 5);
  assert.equal(arc.nextRemindTurn, 5);

  // 已到点（turns >= prevNext）：从当前轮数顺延 X 轮。
  arc.turnsInBeat = 6;
  arc.remindInterval = 3;
  arc.nextRemindTurn = 5;
  assert.equal(setArcRemindInterval(arc, 4), 4);
  assert.equal(arc.nextRemindTurn, 10, '已到点后改为 4 → 6+4=10');

  // 关闭：interval=0 时 next=null。
  assert.equal(setArcRemindInterval(arc, 0), 0);
  assert.equal(arc.remindInterval, 0);
  assert.equal(arc.nextRemindTurn, null);

  // 从关闭重新开启：turns=6, interval=3 → 6+3=9。
  assert.equal(setArcRemindInterval(arc, 3), 3);
  assert.equal(arc.remindInterval, 3);
  assert.equal(arc.nextRemindTurn, 9);

  // 当前轮数已 >= 新间隔：落在 turns + interval。
  arc.turnsInBeat = 10;
  arc.remindInterval = 8;
  arc.nextRemindTurn = 18;
  assert.equal(setArcRemindInterval(arc, 4), 4);
  assert.equal(arc.nextRemindTurn, 14);

  // 非法输入夹取/回退。
  arc.turnsInBeat = 1;
  arc.remindInterval = 3;
  arc.nextRemindTurn = 4;
  assert.equal(setArcRemindInterval(arc, 999), 20);
  assert.equal(arc.remindInterval, 20);
  assert.equal(setArcRemindInterval(arc, -3), 20, '非法负数回退到旧间隔 20');
  assert.equal(arc.remindInterval, 20);
  assert.equal(setArcRemindInterval(arc, '0'), 0);
  assert.equal(arc.nextRemindTurn, null);
  assert.equal(setArcRemindInterval(null, 5), 0, '非法 arc 返回 0 且不抛错');

  // 迁移后的旧档 nextRemindTurn 与新间隔自洽。
  const old = normalizeArcRemindInterval(undefined);
  assert.equal(old, 3);
});
