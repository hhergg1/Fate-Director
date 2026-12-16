/**
 * 故事链 v2.0 纯机械织布引擎回归。
 *
 * 覆盖：起幕校验 / 七子态 / 手牌相位与维度过滤 / 反饥饿 / 暗牌 / 14 维周期 /
 * 自然与紧凑节奏 / 落子与跳转 / 单层快照 / Swipe 纯计划与提交 / 结案与补演 / 旧档迁移。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { clearDataCache, loadBaseData } from '../src/dataLoader.js';
import {
  armPivotNextTurn,
  buildArcBallast,
  buildArcTurnDecision,
  computeArcDomains,
  computeIntensityTier,
  drawArcHand,
  ensurePendingHand,
  hydrateArcState,
  jumpToFinale,
  resolveArcSubState,
  resolveArcTwistAction,
  rerollPendingHand,
  setCurrentBeatFocus,
  skipToNextBeat,
  summarizeArcHand,
  SUB_STATE_LABELS,
  STORY_VECTOR_CYCLE_MAX,
} from '../src/engines/arc/arcWeave.js';
import {
  ArcSetupError,
  buildSetupFromBlueprint,
  startArc,
  validateArcSetup,
} from '../src/engines/arc/arcPlanner.js';
import {
  commitArcTurn,
  concludeArc,
  dismissConcludedArc,
  nextActNumber,
  planArcSwipe,
  removeArcTwist,
  undoConcludeArc,
} from '../src/engines/arc/arcStateMachine.js';
import {
  migrateChatState,
  migrateGlobalSettings,
  normalizeActiveArc,
} from '../src/core/schema.js';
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

const BASE_SETUP = {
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

function makeArc({ setup = {}, rngSeed = 21, dailyIsPureSolo = false, chatState = null, globalSettings = null, mutate = null } = {}) {
  const cs = chatState || { activeArc: null, lastConcludedArc: null };
  const gs = globalSettings || { enabled: true, arcDefaultPace: 'natural' };
  const arc = startArc({
    chatState: cs,
    globalSettings: gs,
    setup: { ...BASE_SETUP, ...setup },
    lexicon: LEX,
    rng: mulberry32(rngSeed),
    dailyIsPureSolo,
  });
  if (mutate) {
    mutate(arc);
    hydrateArcState(cs, LEX, { dailyIsPureSolo, rng: mulberry32(rngSeed + 1) });
  }
  return { arc, chatState: cs, globalSettings: gs };
}

function atStage(arc, stageIndex, turnsInBeat = 0, extra = {}) {
  arc.stageIndex = stageIndex;
  arc.turnsInBeat = turnsInBeat;
  arc.pendingHand = null;
  arc.lastFloorSnapshot = null;
  Object.assign(arc, extra);
}

test('W1 起幕校验：必填主轴 / 1–5 题材与 1–2 主核 / 2–8 自由沙盒；失败不写状态', () => {
  const cs = { activeArc: null };
  const valid = validateArcSetup({ setup: BASE_SETUP, lexicon: LEX });
  assert.equal(valid.ok, true);
  assert.equal(validateArcSetup({ setup: { ...BASE_SETUP, arcGravity: '  ' }, lexicon: LEX }).errors[0].field, 'arcGravity');
  assert.equal(validateArcSetup({ setup: { ...BASE_SETUP, selectedThemes: [] }, lexicon: LEX }).errors[0].field, 'themes');
  assert.equal(validateArcSetup({ setup: { ...BASE_SETUP, selectedThemes: [{ id: 'M11', primary: false }] }, lexicon: LEX }).errors[0].field, 'themes');
  assert.equal(validateArcSetup({ setup: { ...BASE_SETUP, selectedThemes: [{ id: 'M99', primary: true }] }, lexicon: LEX }).errors[0].field, 'themes');
  assert.equal(validateArcSetup({ setup: { ...BASE_SETUP, skeletonId: 'sk_nope' }, lexicon: LEX }).errors[0].field, 'skeletonId');
  assert.equal(validateArcSetup({ setup: { ...BASE_SETUP, endingTone: 'nope' }, lexicon: LEX }).errors[0].field, 'endingTone');
  assert.equal(validateArcSetup({ setup: { ...BASE_SETUP, paceMode: 'nope' }, lexicon: LEX }).errors[0].field, 'paceMode');

  const sandbox2 = validateArcSetup({ setup: { ...BASE_SETUP, skeletonId: 'sk_sandbox', sandboxPhases: ['P1', 'P4'] }, lexicon: LEX });
  assert.equal(sandbox2.ok, true);
  const sandbox8 = validateArcSetup({ setup: { ...BASE_SETUP, skeletonId: 'sk_sandbox', sandboxPhases: ['P1', 'P2', 'P2', 'P3', 'P3', 'P2', 'P2', 'P4'] }, lexicon: LEX });
  assert.equal(sandbox8.ok, true);
  const sandbox1 = validateArcSetup({ setup: { ...BASE_SETUP, skeletonId: 'sk_sandbox', sandboxPhases: ['P1'] }, lexicon: LEX });
  const sandbox9 = validateArcSetup({ setup: { ...BASE_SETUP, skeletonId: 'sk_sandbox', sandboxPhases: Array(9).fill('P2') }, lexicon: LEX });
  assert.equal(sandbox1.ok, false);
  assert.equal(sandbox9.ok, false);
  assert.equal(sandbox1.errors[0].field, 'sandbox');
  assert.equal(sandbox9.errors[0].field, 'sandbox');

  assert.throws(() => startArc({ chatState: cs, setup: { ...BASE_SETUP, arcGravity: '' }, lexicon: LEX }), ArcSetupError);
  assert.equal(cs.activeArc, null, '校验失败绝不写入 activeArc');
  const setup2 = startArc({
    chatState: cs,
    setup: { ...BASE_SETUP, skeletonId: 'sk_sandbox', sandboxPhases: ['P1', 'P2', 'P3', 'P4', 'P2', 'P3'] },
    lexicon: LEX,
  });
  assert.equal(setup2.beats.length, 6);
});

test('W2 起幕装配：结构、题材派生域/烈度、蓝本预填、暗牌锚点与下一幕编号', () => {
  const { arc, chatState, globalSettings } = makeArc({
    setup: { preferredTwistLifecycle: 'two_stage', twistEnabled: true, endingTone: undefined, paceMode: undefined },
    globalSettings: { enabled: true, arcDefaultPace: 'compact' },
  });
  assert.equal(arc.arcVersion, 2);
  assert.equal(arc.beats.length, 5);
  assert.equal(arc.arcDomains.includes('romance'), true);
  assert.equal(arc.arcDomains.includes('life'), true);
  assert.equal(arc.intensityTier, 'tension');
  assert.equal(arc.paceMode, 'compact', '未指定节奏时遵循全局默认');
  assert.equal(['return_normal', 'open_hook', 'with_cost', 'aftershock'].includes(arc.endingTone), true);
  assert.equal(arc.endingTone, 'open_hook', '缺省沿用骨架 defaultEndingTone');
  assert.equal(globalSettings.lastArcSetup.arcGravity, undefined, 'lastArcSetup 不再自动带入主轴文本');
  assert.equal(globalSettings.lastArcSetup.skeletonId, 'sk_onion_5');
  assert.ok(arc.twist, 'twistEnabled 默认开启');
  assert.equal(arc.twist.lifecycle, 'two_stage');
  assert.equal(arc.twist.targetStageIndex, 2);
  assert.equal(arc.twist.seedStageIndex, 1);
  assert.equal(arc.beats[2].isTwistAnchor, true);
  assert.equal(arc.twist.triggered, false);
  assert.equal(arc.twist.seeded, false);
  assert.match(arc.pendingHand.primaryCard.id, /^M11_P1_/);
  assert.equal(arc.pendingHand.subState, 'plant');

  // 上一幕已结案：默认接续下一幕编号。
  chatState.lastConcludedArc = { actNumber: 3, arc: null };
  const next = startArc({
    chatState,
    setup: { ...BASE_SETUP, twistEnabled: false },
    lexicon: LEX,
    rng: mulberry32(2),
  });
  assert.equal(next.actNumber, 4);
  assert.equal(chatState.lastConcludedArc, null);
  const explicit = startArc({
    chatState: { activeArc: null },
    setup: { ...BASE_SETUP, actNumber: 9, twistEnabled: false },
    lexicon: LEX,
  });
  assert.equal(explicit.actNumber, 9);

  // 蓝图只预填表单，主轴留空，不自动开拍。
  const blueprint = LEX.blueprints[0];
  const prefill = buildSetupFromBlueprint(blueprint, { paceMode: 'compact' });
  assert.equal(prefill.arcGravity, '');
  assert.equal(prefill.skeletonId, blueprint.skeletonId);
  assert.equal(prefill.paceMode, 'compact');
  assert.equal(validateArcSetup({ setup: prefill, lexicon: LEX }).ok, false);
  assert.equal(computeArcDomains([{ id: 'M11', primary: true }], LEX).includes('romance'), true);
  assert.equal(computeIntensityTier([{ id: 'M05', primary: true }], LEX), 'light');
});

test('W3 七子态：植物/呼吸/织招/落子/尾声/余韵牌/无限余韵，兼容别名与覆盖优先级', () => {
  const { arc } = makeArc({ setup: { twistEnabled: false }, mutate: null });
  assert.equal(resolveArcSubState(arc), 'plant');
  arc.turnsInBeat = 1;
  assert.equal(resolveArcSubState(arc), 'play_rest');
  arc.turnsInBeat = 2;
  assert.equal(resolveArcSubState(arc), 'play_weave');
  arc.turnsInBeat = 1;
  arc.pivotArmed = true;
  assert.equal(resolveArcSubState(arc), 'pivot');
  arc.pivotArmed = false;
  arc.manualRestOverride = 'force_weave';
  assert.equal(resolveArcSubState(arc), 'play_weave');
  arc.manualRestOverride = 'force_rest';
  arc.turnsInBeat = 2;
  assert.equal(resolveArcSubState(arc), 'play_rest');
  arc.manualRestOverride = null;
  arc.paceMode = 'compact';
  assert.equal(resolveArcSubState(arc), 'play_weave', '紧凑节奏跳过呼吸');
  arc.paceMode = 'natural';
  arc.twist = { lifecycle: 'mid_ambush', targetStageIndex: 0, triggered: false, seeded: false };
  arc.turnsInBeat = 1;
  assert.equal(resolveArcSubState(arc), 'play_weave', '中段暗牌在目标节首轮强制织招');
  arc.twist.triggered = true;
  assert.equal(resolveArcSubState(arc), 'play_rest');

  arc.stageIndex = arc.beats.length - 1;
  arc.turnsInBeat = 0;
  assert.equal(resolveArcSubState(arc), 'finale_plant');
  arc.turnsInBeat = 1;
  assert.equal(resolveArcSubState(arc), 'finale_afterglow');
  arc.manualRestOverride = 'force_weave';
  assert.equal(resolveArcSubState(arc), 'finale_afterglow_card');
  arc.turnsInBeat = 3;
  assert.equal(resolveArcSubState(arc), 'finale_afterglow_card', '余韵牌不受普通轮次覆盖');
  assert.deepEqual(
    Object.values(SUB_STATE_LABELS).filter(Boolean).length,
    7,
  );
});

test('W4 抽牌相位与反饥饿：当前相位优先、风味轮转、P4 绝不向早相位借牌', () => {
  const { arc } = makeArc({ setup: { twistEnabled: false } });
  const pendingBeforeDraw = arc.pendingHand.primaryCard.id;
  const drawPlant = drawArcHand(arc, LEX, { rng: mulberry32(4) });
  assert.match(drawPlant.primaryCard.id, /^M11_P1_/);
  assert.equal(arc.pendingHand.primaryCard.id, pendingBeforeDraw, '纯抽牌绝不修改 pendingHand');

  // 反饥饿：非主核题材连续未上场后，在织招轮抢到领衔。
  atStage(arc, 3, 2);
  arc.starvation = { M11: 0, M05: 4, M24: 0 };
  const weave = drawArcHand(arc, LEX, { subState: 'play_weave', rng: mulberry32(5) });
  assert.equal(weave.primaryCard.moduleId, 'M05', '饥饿题材应获得领衔');
  assert.equal(weave.secondaryCard?.moduleId, 'M24', 'P3 织招带副材（非主核优先）');

  // P4：把全部 P4 卡都标成已用，依然只能在 P4 内回收，绝不借用 P1–P3。
  const used = [];
  for (const theme of arc.selectedThemes) {
    const mod = LEX.modules.find((m) => m.id === theme.id);
    for (const card of mod.phases.P4 || []) used.push(card.id);
  }
  atStage(arc, 4, 0);
  arc.usedWordIds = used;
  const finalHand = drawArcHand(arc, LEX, { subState: 'finale_plant', rng: mulberry32(6) });
  assert.ok(finalHand.primaryCard);
  assert.ok(finalHand.secondaryCard);
  for (const card of [finalHand.primaryCard, finalHand.secondaryCard]) {
    assert.match(card.id, /_P4_/, 'P4 手牌不得来自早相位');
  }
});

test('W5 向量过滤：V12 仅 P4 / V10 纯独处与群像冲突禁用 / 14 维周期与近期屏蔽', () => {
  const { arc } = makeArc({ setup: { twistEnabled: false } });
  atStage(arc, 0, 0);
  arc.beats[0].vectorAffinity = ['V12'];
  for (let i = 0; i < 40; i += 1) {
    const hand = drawArcHand(arc, LEX, { subState: 'plant', rng: () => (i + 0.5) / 40 });
    assert.notEqual(hand.vectorCard?.dimId, 'V12', 'P1 不允许 V12');
  }
  atStage(arc, 4, 0);
  arc.beats[4].vectorAffinity = ['V12'];
  const finalHand = drawArcHand(arc, LEX, { subState: 'finale_plant', rng: () => 0.1 });
  assert.equal(finalHand.vectorCard?.dimId, 'V12');

  // 中期循环：V03 / V08 / V09 已用，P4 只能选 V12。
  atStage(arc, 4, 0);
  arc.beats[4].vectorAffinity = ['V03', 'V08', 'V09', 'V12'];
  arc.usedVectorCycle = ['V03', 'V08', 'V09'];
  const cycleHand = drawArcHand(arc, LEX, { subState: 'finale_plant', rng: () => 0.1 });
  assert.equal(cycleHand.vectorCard?.dimId, 'V12', '循环内维度不得重复');

  // 纯独处：即使全篇唯一题材是 soloOnly，也绝不抽到 V10（群像生态）。
  const solo = makeArc({
    setup: {
      twistEnabled: false,
      selectedThemes: [{ id: 'M33', primary: true }],
    },
    mutate: null,
  }).arc;
  atStage(solo, 0, 0);
  solo.beats[0].vectorAffinity = ['V10'];
  for (let i = 0; i < 30; i += 1) {
    const hand = drawArcHand(solo, LEX, { subState: 'plant', dailyIsPureSolo: true, rng: () => 0.05 + i * 0.01 });
    assert.notEqual(hand.vectorCard?.dimId, 'V10', '纯独处禁止 V10');
  }

  // 群像冲突标签：M16 带 group_crowd，目标亲和故意写 V10 也不能抽到。
  const crowd = makeArc({
    setup: { twistEnabled: false, selectedThemes: [{ id: 'M16', primary: true }] },
    mutate: null,
  }).arc;
  atStage(crowd, 0, 0);
  crowd.beats[0].vectorAffinity = ['V10'];
  for (let i = 0; i < 30; i += 1) {
    const hand = drawArcHand(crowd, LEX, { subState: 'plant', rng: () => 0.05 + i * 0.01 });
    assert.notEqual(hand.vectorCard?.dimId, 'V10', '冲突标签禁止 V10');
  }

  // 14 维周期：已有 13 维在 cycle 内时，本轮选中的第 14 维提交后 cycle 归零。
  const cyc = makeArc({ setup: { twistEnabled: false } }).arc;
  atStage(cyc, 4, 0);
  cyc.beats[4].vectorAffinity = ['V03'];
  cyc.usedVectorCycle = ['V01', 'V02', 'V04', 'V05', 'V06', 'V07', 'V08', 'V09', 'V10', 'V11', 'V12', 'V13', 'V14'];
  const cycHand = drawArcHand(cyc, LEX, { subState: 'finale_plant', rng: () => 0.1 });
  assert.equal(cycHand.vectorCard?.dimId, 'V03');
  assert.equal(cyc.usedVectorCycle.length, 13);
  commitArcTurn(cyc, { mesId: 1, rolledHand: cycHand, lexicon: LEX, rng: mulberry32(8) });
  assert.equal(cyc.usedVectorCycle.length, 0, '14 维走满后开启新循环');
  assert.ok(cyc.recentVectorIds.includes('V03'));
  assert.ok(cyc.usedWordIds.includes(cycHand.vectorCard.id));
  assert.ok(cyc.usedWordIds.length <= 24);
});

test('W6 暗牌：中段目标节首轮织招翻牌；两段式先埋线后翻牌；移除暗牌不改卡面', () => {
  const mid = makeArc({ setup: { twistEnabled: true, preferredTwistLifecycle: 'mid_ambush' } }).arc;
  assert.equal(mid.twist.lifecycle, 'mid_ambush');
  const target = mid.twist.targetStageIndex;
  atStage(mid, target, 0);
  hydrateArcState({ activeArc: mid }, LEX, { rng: mulberry32(12) });
  const plantHand = mid.pendingHand;
  assert.notEqual(plantHand?.twistAction?.mode, 'reveal');
  commitArcTurn(mid, { mesId: 1, rolledHand: plantHand, lexicon: LEX, rng: mulberry32(13) });
  assert.equal(resolveArcSubState(mid), 'play_weave');
  assert.equal(mid.pendingHand?.twistAction?.mode, 'reveal');
  assert.equal(mid.pendingHand.twistAction.id, mid.twist.id);
  const revealHand = mid.pendingHand;
  commitArcTurn(mid, { mesId: 2, rolledHand: revealHand, lexicon: LEX, rng: mulberry32(14) });
  assert.equal(mid.twist.triggered, true);
  assert.equal(resolveArcTwistAction(mid), null);

  const two = makeArc({ setup: { twistEnabled: true, preferredTwistLifecycle: 'two_stage' } }).arc;
  assert.equal(two.twist.lifecycle, 'two_stage');
  atStage(two, two.twist.seedStageIndex, 0);
  hydrateArcState({ activeArc: two }, LEX, { rng: mulberry32(15) });
  assert.equal(two.pendingHand?.twistAction?.mode, 'seed');
  commitArcTurn(two, { mesId: 1, rolledHand: two.pendingHand, lexicon: LEX, rng: mulberry32(16) });
  assert.equal(two.twist.seeded, true);
  assert.equal(two.twist.triggered, false);
  atStage(two, two.twist.targetStageIndex, 1, { pivotArmed: true });
  hydrateArcState({ activeArc: two }, LEX, { rng: mulberry32(17) });
  assert.equal(two.pendingHand?.twistAction?.mode, 'reveal');
  commitArcTurn(two, { mesId: 2, rolledHand: two.pendingHand, lexicon: LEX, rng: mulberry32(18) });
  assert.equal(two.twist.triggered, true);

  const beforePrimary = two.pendingHand?.primaryCard?.id || null;
  removeArcTwist(two, LEX);
  assert.equal(two.twist, null);
  assert.equal(two.pendingHand?.twistAction, null);
  if (two.pendingHand?.primaryCard) assert.equal(two.pendingHand.primaryCard.id, beforePrimary);
});

test('W7 手动操作：挑焦 / 挂落子 / 跳过 / 直达尾声 / 换牌排除旧牌并保留暗牌动作', () => {
  const { arc } = makeArc({ setup: { twistEnabled: true } });
  assert.equal(setCurrentBeatFocus(arc, '补一句只属两人的旧称'), '补一句只属两人的旧称');
  assert.equal(arc.beats[0].beatFocusNote, '补一句只属两人的旧称');
  const oldIds = [arc.pendingHand.primaryCard.id, arc.pendingHand.secondaryCard?.id, arc.pendingHand.vectorCard?.id].filter(Boolean);
  const rerolled = rerollPendingHand(arc, LEX, { rng: mulberry32(20) });
  assert.ok(rerolled);
  assert.equal(oldIds.includes(rerolled.primaryCard.id), false);
  assert.equal(rerolled.locked, false);
  assert.equal(arc.pendingHand, rerolled);

  arc.turnsInBeat = 1;
  const pivotHand = armPivotNextTurn(arc, true, LEX, { rng: mulberry32(21) });
  assert.equal(resolveArcSubState(arc), 'pivot');
  assert.ok(pivotHand);
  assert.equal(pivotHand.subState, 'pivot');
  assert.equal(armPivotNextTurn(arc, false, LEX), arc.pendingHand);
  assert.equal(resolveArcSubState(arc), 'play_rest');

  arc.lastFloorSnapshot = { mesId: 1 };
  assert.equal(skipToNextBeat(arc, LEX, { rng: mulberry32(22) }), true);
  assert.equal(arc.stageIndex, 1);
  assert.equal(arc.turnsInBeat, 0);
  assert.equal(arc.lastFloorSnapshot, null);
  assert.equal(arc.pendingHand.subState, 'plant');
  assert.equal(skipToNextBeat(arc, LEX), true);
  assert.equal(skipToNextBeat(arc, LEX), true);
  assert.equal(skipToNextBeat(arc, LEX), true);
  assert.equal(arc.stageIndex, 4);
  assert.equal(skipToNextBeat(arc, LEX), false, '末节不能继续跳过');

  assert.equal(jumpToFinale(arc, LEX, { rng: mulberry32(23) }), true);
  assert.equal(arc.stageIndex, 4);
  assert.equal(resolveArcSubState(arc), 'finale_plant');
  assert.equal(arc.lastFloorSnapshot, null);
  assert.ok(arc.pendingHand);
});

test('W8 九轮完整走查（4 节慢潮）：植物→呼吸→落子→目标节翻牌→尾声→无限余韵，全程本地且快照对齐', () => {
  const { arc } = makeArc({
    setup: { twistEnabled: true, preferredTwistLifecycle: 'mid_ambush', skeletonId: 'sk_slow_tide_4' },
    rngSeed: 31,
  });
  assert.equal(arc.twist.targetStageIndex, 2);
  const seen = [];
  const observed = new Set();
  let mes = 0;
  const commit = (hand) => {
    const pre = resolveArcSubState(arc);
    seen.push(pre);
    observed.add(pre);
    mes += 1;
    const res = commitArcTurn(arc, { mesId: mes, rolledHand: hand, lexicon: LEX, rng: mulberry32(30 + mes) });
    assert.equal(res.preState, pre);
    assert.equal(arc.lastFloorSnapshot.mesId, mes);
    observed.add(resolveArcSubState(arc));
    return res;
  };

  commit(arc.pendingHand); // 1 plant
  assert.equal(resolveArcSubState(arc), 'play_rest');
  const pivot0 = armPivotNextTurn(arc, true, LEX, { rng: mulberry32(32) });
  commit(pivot0); // 2 pivot → stage1
  assert.equal(arc.stageIndex, 1);
  assert.equal(arc.turnsInBeat, 0);
  commit(arc.pendingHand); // 3 stage1 plant
  const pivot1 = armPivotNextTurn(arc, true, LEX, { rng: mulberry32(33) });
  commit(pivot1); // 4 pivot → stage2
  assert.equal(arc.stageIndex, 2);
  commit(arc.pendingHand); // 5 stage2 plant → turns1, twist 强制织招
  assert.equal(resolveArcSubState(arc), 'play_weave');
  assert.equal(arc.pendingHand?.twistAction?.mode, 'reveal');
  commit(arc.pendingHand); // 6 织招翻牌
  assert.equal(arc.twist.triggered, true);
  assert.equal(resolveArcSubState(arc), 'play_weave');
  const pivot2 = armPivotNextTurn(arc, true, LEX, { rng: mulberry32(34) });
  commit(pivot2); // 7 pivot → stage3
  assert.equal(arc.stageIndex, 3);
  commit(arc.pendingHand); // 8 finale_plant → 余韵
  assert.equal(arc.turnsInBeat, 1);
  assert.equal(arc.pendingHand, null);
  commit(null); // 9 finale_afterglow 无牌
  assert.equal(arc.turnsInBeat, 2);
  assert.equal(arc.stageIndex, 3);
  for (const state of ['plant', 'play_rest', 'pivot', 'play_weave', 'finale_plant', 'finale_afterglow']) {
    assert.ok(observed.has(state), `九轮走查缺少子态 ${state}`);
  }
  assert.equal(seen.length, 9);
  assert.equal(arc.totalTurnsSpent, 9);
  const decision = buildArcTurnDecision(arc, LEX, { valveMode: 'open', isPureSolo: false });
  assert.equal(decision.subState, 'finale_afterglow');
  assert.ok(decision.ballast.length > 0 && Array.from(decision.ballast).length <= 25);
  assert.equal(decision.primaryCard, null);
  assert.equal(decision.hasCard, false);
  assert.equal(summarizeArcHand(null), '');
  assert.ok(Array.from(buildArcBallast(arc)).length <= 25);
});

test('W9 自然/紧凑节奏与落子：紧凑除植物/落子/尾声外恒织招；落子提交后推进下一节', () => {
  const { arc } = makeArc({ setup: { twistEnabled: false, paceMode: 'compact' } });
  commitArcTurn(arc, { mesId: 1, rolledHand: arc.pendingHand, lexicon: LEX });
  assert.equal(resolveArcSubState(arc), 'play_weave');
  assert.ok(arc.pendingHand);
  commitArcTurn(arc, { mesId: 2, rolledHand: arc.pendingHand, lexicon: LEX });
  assert.equal(resolveArcSubState(arc), 'play_weave');
  const pivot = armPivotNextTurn(arc, true, LEX, { rng: mulberry32(40) });
  const before = arc.stageIndex;
  commitArcTurn(arc, { mesId: 3, rolledHand: pivot, lexicon: LEX, rng: mulberry32(41) });
  assert.equal(arc.stageIndex, before + 1);
  assert.equal(arc.turnsInBeat, 0);
  assert.equal(arc.pivotArmed, false);
  assert.equal(arc.pendingHand.subState, 'plant');

  const natural = makeArc({ setup: { twistEnabled: false } }).arc;
  commitArcTurn(natural, { mesId: 1, rolledHand: natural.pendingHand, lexicon: LEX });
  assert.equal(resolveArcSubState(natural), 'play_rest');
  assert.equal(natural.pendingHand, null);
  commitArcTurn(natural, { mesId: 2, rolledHand: null, lexicon: LEX });
  assert.equal(natural.turnsInBeat, 2);
  assert.equal(natural.pendingHand.subState, 'play_weave');
});

test('W10 Swipe 纯计划：命中快照才回滚，重抽/锁牌/无牌；目标不符不产生 workingArc', () => {
  const { arc } = makeArc({ setup: { twistEnabled: false }, rngSeed: 51 });
  commitArcTurn(arc, { mesId: 5, rolledHand: arc.pendingHand, lexicon: LEX, rng: mulberry32(52) });
  const before = JSON.stringify(arc);
  const plan = planArcSwipe(arc, { targetMesId: 5, lexicon: LEX, arcRerollOnSwipe: true, rng: mulberry32(53) });
  assert.equal(plan.matched, true);
  assert.equal(plan.preSubState, 'plant');
  assert.equal(plan.workingArc.stageIndex, 0);
  assert.equal(plan.workingArc.turnsInBeat, 0);
  assert.equal(plan.workingArc.lastFloorSnapshot, null);
  assert.ok(plan.originalHand.primaryCard.id);
  assert.equal(plan.rerolled, true);
  assert.notEqual(plan.hand.primaryCard.id, plan.originalHand.primaryCard.id);
  assert.equal(JSON.stringify(arc), before, 'planArcSwipe 纯函数绝不改源状态');

  const lockedPlan = planArcSwipe(arc, { targetMesId: 5, lexicon: LEX, arcRerollOnSwipe: false, rng: mulberry32(54) });
  assert.equal(lockedPlan.matched, true);
  assert.equal(lockedPlan.rerolled, false);
  assert.equal(lockedPlan.hand.primaryCard.id, lockedPlan.originalHand.primaryCard.id);

  const other = planArcSwipe(arc, { targetMesId: 4, lexicon: LEX, arcRerollOnSwipe: true, rng: mulberry32(55) });
  assert.equal(other.matched, false);
  assert.equal(other.workingArc, undefined);
  assert.equal(JSON.stringify(arc), before);

  const frozen = makeArc({ setup: { twistEnabled: false } }).arc;
  frozen.turnsInBeat = 1;
  frozen.pendingHand = null;
  commitArcTurn(frozen, { mesId: 7, rolledHand: null, lexicon: LEX });
  const restPlan = planArcSwipe(frozen, { targetMesId: 7, lexicon: LEX, arcRerollOnSwipe: true, rng: mulberry32(56) });
  assert.equal(restPlan.matched, true);
  assert.equal(restPlan.hand, null);
  assert.equal(restPlan.originalHand, null);
});

test('W11 Swipe 提交与幂等：重投只从快照前进一次；锁手牌保留原牌；不匹配的目标绝不推进', () => {
  const { arc } = makeArc({ setup: { twistEnabled: false }, rngSeed: 61 });
  commitArcTurn(arc, { mesId: 2, rolledHand: arc.pendingHand, lexicon: LEX, rng: mulberry32(62) });
  assert.equal(arc.turnsInBeat, 1);
  const afterOriginal = JSON.stringify({
    stage: arc.stageIndex, turns: arc.turnsInBeat, total: arc.totalTurnsSpent, used: arc.usedWordIds,
  });
  const plan1 = planArcSwipe(arc, { targetMesId: 2, lexicon: LEX, arcRerollOnSwipe: true, rng: mulberry32(63) });
  commitArcTurn(arc, { mesId: 2, swipePlan: plan1, lexicon: LEX, rng: mulberry32(64) });
  assert.equal(arc.turnsInBeat, 1, '重投后状态必须回到与原始同一楼层的推进量');
  assert.equal(arc.totalTurnsSpent, 1);
  assert.equal(arc.pendingHand, null, '植物提交后进入呼吸态应无手牌');

  // 再 swipe 同一楼：仍回滚到同一前态，再前进一次（幂等）。
  const plan2 = planArcSwipe(arc, { targetMesId: 2, lexicon: LEX, arcRerollOnSwipe: true, rng: mulberry32(65) });
  assert.equal(plan2.matched, true);
  const snapshotBefore2 = JSON.stringify({
    stage: plan2.workingArc.stageIndex, turns: plan2.workingArc.turnsInBeat, total: plan2.workingArc.totalTurnsSpent,
  });
  commitArcTurn(arc, { mesId: 2, swipePlan: plan2, lexicon: LEX, rng: mulberry32(66) });
  assert.equal(JSON.stringify({
    stage: arc.stageIndex, turns: arc.turnsInBeat, total: arc.totalTurnsSpent,
  }), JSON.stringify({ stage: 0, turns: 1, total: 1 }), '连续 swipe 同一楼只前进一格');
  assert.equal(snapshotBefore2, JSON.stringify({ stage: 0, turns: 0, total: 0 }));
  assert.notEqual(afterOriginal, JSON.stringify({
    stage: arc.stageIndex, turns: arc.turnsInBeat, total: arc.totalTurnsSpent, used: arc.usedWordIds,
  }), '重抽后 usedWordIds 会变化是合法的');

  // 锁牌：不重抽但依旧只前进一格。
  const lockedPlan = planArcSwipe(arc, { targetMesId: 2, lexicon: LEX, arcRerollOnSwipe: false, rng: mulberry32(67) });
  assert.equal(lockedPlan.hand, lockedPlan.originalHand);
  const preTurns = lockedPlan.workingArc.turnsInBeat;
  commitArcTurn(arc, { mesId: 2, swipePlan: lockedPlan, lexicon: LEX, rng: mulberry32(68) });
  assert.equal(arc.turnsInBeat, preTurns + 1);

  // 非快照目标：plan matched=false；提交时若无 swipePlan 绝不能误当普通回合推进。
  const noMatch = planArcSwipe(arc, { targetMesId: 999, lexicon: LEX, arcRerollOnSwipe: true });
  assert.equal(noMatch.matched, false);
  assert.equal(arc.turnsInBeat, 1);
});

test('W12 结案 / 补演 / 下一幕：归档不含瞬态手牌，补演强制余韵牌，次幕编号递增', () => {
  const { arc, chatState } = makeArc({ setup: { twistEnabled: false }, rngSeed: 71 });
  skipToNextBeat(arc, LEX);
  skipToNextBeat(arc, LEX);
  skipToNextBeat(arc, LEX);
  assert.equal(arc.stageIndex, 3);
  commitArcTurn(arc, { mesId: 9, rolledHand: arc.pendingHand, lexicon: LEX, rng: mulberry32(72) });
  const concluded = concludeArc(chatState, LEX);
  assert.ok(concluded);
  assert.equal(chatState.activeArc, null);
  assert.equal(concluded.arc.pendingHand, null);
  assert.equal(concluded.arc.lastFloorSnapshot, null);
  assert.ok(concluded.summary.includes('第1幕'));
  assert.ok(concluded.summary.includes('无暗牌'));
  assert.equal(concluded.actNumber, 1);
  assert.equal(nextActNumber(chatState), 2);
  assert.equal(migrateChatState({ lastConcludedArc: concluded }).lastConcludedArc.arc.arcVersion, 2);
  assert.equal(concluded.arc.twist, null);

  const restored = undoConcludeArc(chatState, LEX, { rng: mulberry32(73) });
  assert.ok(restored);
  assert.equal(chatState.activeArc, restored);
  assert.equal(chatState.lastConcludedArc, null);
  assert.equal(restored.stageIndex, restored.beats.length - 1);
  assert.equal(restored.manualRestOverride, 'force_weave');
  assert.equal(resolveArcSubState(restored), 'finale_afterglow_card');
  assert.ok(restored.pendingHand);
  assert.equal(restored.pendingHand.subState, 'finale_afterglow_card');
  assert.equal(undoConcludeArc(chatState, LEX), null, '已有活跃故事链时不可重复补演');
  chatState.activeArc = null;
  assert.equal(dismissConcludedArc({ lastConcludedArc: concluded }), true);
  assert.equal(chatState.lastConcludedArc, null);
});

test('W13 旧档迁移：nodes 逐节迁入 beats、twist 映射、收益/模式迁移、幂等与坏数据安全', () => {
  const oldArc = {
    arcId: 'arc_old',
    revision: 5,
    actIndex: 2,
    arcGravity: '旧站重逢',
    arcDomains: ['romance', 'social'],
    primaryModuleIds: ['M11'],
    mainModule: 'M11',
    spiceModule: 'M05',
    skeletonId: 'sk_mystery_onion',
    currentNodeIndex: 1,
    totalTurnsSpent: 4,
    paused: false,
    nodes: [
      { index: 1, stage: '起势', status: 'ready', turnsSpent: 2, situationGoal: '目标一', eventVectors: [] },
      { index: 2, stage: '承接', status: 'ready', turnsSpent: 2, situationGoal: '目标二', eventVectors: [] },
      { index: 3, stage: '转折', status: 'ready', turnsSpent: 0, situationGoal: '目标三', eventVectors: [] },
      { index: 4, stage: '余韵', status: 'ready', turnsSpent: 0, situationGoal: '目标四', eventVectors: [] },
    ],
    twistModifier: { id: 'tw_false_clue', name: '假线索', directive: '反转指向自己人', beats: [3] },
  };
  const migrated = normalizeActiveArc(oldArc);
  assert.equal(migrated.arcVersion, 2);
  assert.equal(migrated.actNumber, 2);
  assert.equal(migrated.beats.length, 4);
  assert.equal(migrated.selectedThemes[0].id, 'M11');
  assert.equal(migrated.selectedThemes[0].primary, true);
  assert.equal(migrated.selectedThemes[1].id, 'M05');
  assert.equal(migrated.selectedThemes[1].primary, false);
  assert.equal(migrated.stageIndex, 1);
  assert.equal(migrated.turnsInBeat, 2);
  assert.equal(migrated.totalTurnsSpent, 4);
  assert.equal(migrated.twist.id, 'tw_06');
  assert.equal(migrated.twist.lifecycle, 'two_stage');
  assert.equal(migrated.twist.triggered, false);
  assert.equal(migrated.twist.revealCue.includes('反转指向自己人'), true);
  assert.equal(migrated.pendingHand, null);
  assert.equal(migrated.lastFloorSnapshot, null);
  assert.equal(Object.hasOwn(migrated, 'nodes'), false);
  assert.equal(normalizeActiveArc(migrated), migrated, '已规范化对象必须命中缓存');

  assert.equal(normalizeActiveArc({ nodes: [null, 'oops'] }), null);
  assert.equal(normalizeActiveArc({ beats: [null, 'oops'], selectedThemes: [{ id: 'M01', primary: true }] }), null);
  const partial = normalizeActiveArc({ beats: [{ beatIndex: 0, title: '起', phase: 'P1' }, null, 'oops'], selectedThemes: [{ id: 'M01', primary: true }] });
  assert.equal(partial.beats.length, 1);
  assert.equal(normalizeActiveArc(partial), partial);

  const gs = migrateGlobalSettings({
    version: 2,
    arcYieldDaily: false,
    arcEngineMode: 'llm_only',
    arcRerollOnSwipe: false,
    arcDailyValveMode: undefined,
    writerApi: { mode: 'openai', endpoint: 'https://x', apiKey: 'secret', model: 'm' },
  });
  assert.equal(gs.arcDailyValveMode, 'unrestricted', '旧 arcYieldDaily=false 等价为不护航');
  assert.equal(gs.arcRerollOnSwipe, false);
  assert.equal(gs.writerApi.apiKey, 'secret', '旧工作台模型配置不被迁移破坏');
  const smart = migrateGlobalSettings({ version: 2, arcYieldDaily: true });
  assert.equal(smart.arcDailyValveMode, 'smart');
  const legacyChat = migrateChatState({ arcDailyMode: 'arc_only', dailyEnabled: true });
  assert.equal(legacyChat.dailyEnabled, false, '旧 arc_only 迁移为关闭日常');
});

test('W14 快照与派生：snapshot 只存必要字段，hydrate 不覆盖有效手牌但能补全缺失', () => {
  const { arc, chatState } = makeArc({ setup: { twistEnabled: false }, rngSeed: 81 });
  const originalPrimary = arc.pendingHand.primaryCard.id;
  hydrateArcState(chatState, LEX, { rng: mulberry32(82) });
  assert.equal(chatState.activeArc.pendingHand.primaryCard.id, originalPrimary, '有效手牌不被覆盖');
  chatState.activeArc.pendingHand = null;
  hydrateArcState(chatState, LEX, { rng: mulberry32(83) });
  assert.equal(chatState.activeArc.pendingHand.subState, 'plant');
  assert.ok(chatState.activeArc.pendingHand.primaryCard?.id);

  // 清除 pending 后，已进入呼吸态应保持无牌。
  chatState.activeArc.turnsInBeat = 1;
  chatState.activeArc.pendingHand = { bogus: true };
  hydrateArcState(chatState, LEX);
  assert.equal(chatState.activeArc.pendingHand, null);

  const before = JSON.stringify(chatState.activeArc);
  hydrateArcState(chatState, LEX, { rng: mulberry32(84) });
  assert.equal(JSON.stringify(chatState.activeArc), before, 'hydrate 幂等');
  assert.equal(ensurePendingHand(chatState.activeArc, LEX), null, '呼吸态保持无牌');
});
