/**
 * 故事链「每 X 轮推进提醒」回归：
 * - schema 默认值 / 老档补全 / 快照字段
 * - 出牌节奏写入与七子态差异
 * - 提醒达点 / 无视后继续 / snooze / 修改 X / 挂起落子 / 新节重置 / 末节补演
 * - 本层 Swipe 回滚与「刚点过延后」保护
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { clearDataCache, loadBaseData } from '../src/dataLoader.js';
import {
  createDefaultGlobalSettings,
  migrateGlobalSettings,
  normalizeActiveArc,
} from '../src/core/schema.js';
import {
  armPivotNextTurn,
  isArcAdvanceRemindDue,
  jumpToFinale,
  resolveArcSubState,
  setArcRemindInterval,
  skipToNextBeat,
  snoozeArcAdvanceReminder,
} from '../src/engines/arc/arcWeave.js';
import { startArc } from '../src/engines/arc/arcPlanner.js';
import {
  commitArcTurn,
  concludeArc,
  planArcSwipe,
  undoConcludeArc,
} from '../src/engines/arc/arcStateMachine.js';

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

const SETUP = {
  arcGravity: '雨夜旧信里藏着未说完的告别',
  selectedThemes: [
    { id: 'M11', primary: true },
    { id: 'M05', primary: false },
    { id: 'M24', primary: false },
  ],
  skeletonId: 'sk_onion_5',
  twistEnabled: false,
  endingTone: 'open_hook',
  paceMode: 'compact',
  remindInterval: 3,
};

function makeArc({ setup = {}, globalSettings = null, seed = 31 } = {}) {
  const cs = { activeArc: null, lastConcludedArc: null };
  const gs = globalSettings || { enabled: true, arcDefaultPace: 'natural', arcDefaultRemindInterval: 3 };
  const arc = startArc({
    chatState: cs,
    globalSettings: gs,
    setup: { ...SETUP, ...setup },
    lexicon: LEX,
    rng: mulberry32(seed),
  });
  return { arc, chatState: cs, globalSettings: gs };
}

function commitTurn(arc, mesId, seed = 41) {
  const result = commitArcTurn(arc, {
    mesId,
    rolledHand: arc.pendingHand,
    lexicon: LEX,
    rng: mulberry32(seed),
  });
  return result;
}

test('R1 schema：默认 3 / 合法 0 或 1–20 / lastArcSetup 与旧 activeArc 补全', () => {
  const defaults = createDefaultGlobalSettings();
  assert.equal(defaults.arcDefaultRemindInterval, 3);
  assert.equal(migrateGlobalSettings({ version: 2 }).arcDefaultRemindInterval, 3);
  assert.equal(migrateGlobalSettings({ arcDefaultRemindInterval: 0 }).arcDefaultRemindInterval, 0);
  assert.equal(migrateGlobalSettings({ arcDefaultRemindInterval: '5' }).arcDefaultRemindInterval, 5);
  assert.equal(migrateGlobalSettings({ arcDefaultRemindInterval: 99 }).arcDefaultRemindInterval, 20);

  const migrated = migrateGlobalSettings({
    lastArcSetup: {
      themes: [{ id: 'M01', primary: true }],
      skeletonId: 'sk_classic_4',
      paceMode: 'compact',
    },
  });
  assert.equal(migrated.lastArcSetup.remindInterval, 3);
  assert.equal(migrated.lastArcSetup.paceMode, 'compact');

  const { arc } = makeArc();
  // 旧进行中存档：没有 remindInterval / nextRemindTurn，迁移后从当前已演轮数起算，绝不立刻误弹。
  const oldArc = JSON.parse(JSON.stringify(arc));
  oldArc.turnsInBeat = 5;
  delete oldArc.remindInterval;
  delete oldArc.nextRemindTurn;
  const normalized = normalizeActiveArc(oldArc);
  assert.equal(normalized.remindInterval, 3);
  assert.equal(normalized.nextRemindTurn, 8);
  assert.equal(isArcAdvanceRemindDue(normalized), false);

  const off = normalizeActiveArc({ ...normalized, remindInterval: 0, nextRemindTurn: 8 });
  assert.equal(off.nextRemindTurn, null);
  assert.equal(isArcAdvanceRemindDue(off), false);
});

test('R2 出牌节奏：启动写入 paceMode，compact 第 2 轮织招 / natural 第 2 轮呼吸', () => {
  const compact = makeArc({ setup: { paceMode: 'compact' } });
  assert.equal(compact.arc.paceMode, 'compact');
  assert.equal(compact.globalSettings.lastArcSetup.paceMode, 'compact');
  commitTurn(compact.arc, 1);
  assert.equal(compact.arc.turnsInBeat, 1);
  assert.equal(resolveArcSubState(compact.arc), 'play_weave');

  const natural = makeArc({ setup: { paceMode: 'natural' } });
  commitTurn(natural.arc, 1);
  assert.equal(natural.arc.turnsInBeat, 1);
  assert.equal(resolveArcSubState(natural.arc), 'play_rest');

  const fromGlobal = makeArc({
    setup: { paceMode: undefined, remindInterval: undefined },
    globalSettings: { enabled: true, arcDefaultPace: 'natural', arcDefaultRemindInterval: 4 },
  });
  assert.equal(fromGlobal.arc.remindInterval, 4);
  assert.equal(fromGlobal.arc.nextRemindTurn, 4);
  assert.equal(fromGlobal.globalSettings.lastArcSetup.remindInterval, 4);
  const off = makeArc({ setup: { remindInterval: 0 } });
  assert.equal(off.arc.remindInterval, 0);
  assert.equal(off.arc.nextRemindTurn, null);
});

test('R3 X=3 精确到点：第 1/2 轮不弹、第 3 轮触发；无视提醒再聊一轮仍提醒', () => {
  const { arc } = makeArc();
  assert.equal(isArcAdvanceRemindDue(arc), false);
  commitTurn(arc, 1);
  assert.equal(arc.turnsInBeat, 1);
  assert.equal(isArcAdvanceRemindDue(arc), false);
  commitTurn(arc, 2);
  assert.equal(arc.turnsInBeat, 2);
  assert.equal(isArcAdvanceRemindDue(arc), false);
  commitTurn(arc, 3);
  assert.equal(arc.turnsInBeat, 3);
  assert.equal(arc.nextRemindTurn, 3);
  assert.equal(isArcAdvanceRemindDue(arc), true);

  // 不点任何动作、不延后：下一轮真实提交后依旧处于提醒态，提示轮数实时变 4。
  commitTurn(arc, 4);
  assert.equal(arc.turnsInBeat, 4);
  assert.equal(arc.nextRemindTurn, 3);
  assert.equal(isArcAdvanceRemindDue(arc), true);
  assert.equal(arc.lastFloorSnapshot.preNextRemindTurn, 3, '快照记录提交前提醒阈值，供本层回滚');
});

test('R4 X=0 关闭：连跑 10 轮永不提醒；snooze 与运行中改 X 的落点', () => {
  const off = makeArc({ setup: { remindInterval: 0 } });
  for (let i = 1; i <= 10; i += 1) {
    commitTurn(off.arc, i, i + 100);
    assert.equal(isArcAdvanceRemindDue(off.arc), false);
  }
  assert.equal(off.arc.turnsInBeat, 10);
  assert.equal(off.arc.nextRemindTurn, null);
  assert.equal(snoozeArcAdvanceReminder(off.arc), null, '关闭状态下 snooze 不改状态');
  assert.equal(off.arc.nextRemindTurn, null);

  const { arc } = makeArc();
  for (let i = 1; i <= 4; i += 1) commitTurn(arc, i, i + 200);
  assert.equal(isArcAdvanceRemindDue(arc), true);
  assert.equal(snoozeArcAdvanceReminder(arc), 7);
  assert.equal(arc.nextRemindTurn, 7);
  assert.equal(isArcAdvanceRemindDue(arc), false);
  commitTurn(arc, 5, 301);
  assert.equal(isArcAdvanceRemindDue(arc), false);
  commitTurn(arc, 6, 302);
  assert.equal(isArcAdvanceRemindDue(arc), false);
  commitTurn(arc, 7, 303);
  assert.equal(isArcAdvanceRemindDue(arc), true);

  // 已触发时把 X 改为 2：从当前轮数重新顺延 +2；再次 snooze 也精准 +2。
  assert.equal(setArcRemindInterval(arc, 2), 2);
  assert.equal(arc.remindInterval, 2);
  assert.equal(arc.nextRemindTurn, 9);
  assert.equal(isArcAdvanceRemindDue(arc), false);
  commitTurn(arc, 8, 304);
  assert.equal(isArcAdvanceRemindDue(arc), false);
  commitTurn(arc, 9, 305);
  assert.equal(isArcAdvanceRemindDue(arc), true);
  assert.equal(snoozeArcAdvanceReminder(arc), 11);
  assert.equal(arc.nextRemindTurn, 11);
  assert.equal(isArcAdvanceRemindDue(arc), false);

  // 关闭后重新开启：从当前轮数 +X；未到点时修改 X：至少下一轮或 X 轮。
  assert.equal(setArcRemindInterval(arc, 0), 0);
  assert.equal(arc.nextRemindTurn, null);
  assert.equal(setArcRemindInterval(arc, 4), 4);
  assert.equal(arc.nextRemindTurn, 13);
  assert.equal(setArcRemindInterval(arc, 4), 4);
  assert.equal(arc.nextRemindTurn, 13);
});

test('R5 挂起落子：arm 立即免打扰、取消后微点恢复；落子提交自动进下节并重置提醒阈值', () => {
  const { arc } = makeArc();
  for (let i = 1; i <= 3; i += 1) commitTurn(arc, i, i + 500);
  assert.equal(isArcAdvanceRemindDue(arc), true);
  armPivotNextTurn(arc, true, LEX, { rng: mulberry32(510) });
  assert.equal(arc.pivotArmed, true);
  assert.equal(isArcAdvanceRemindDue(arc), false);
  armPivotNextTurn(arc, false, LEX, { rng: mulberry32(511) });
  assert.equal(arc.pivotArmed, false);
  assert.equal(isArcAdvanceRemindDue(arc), true, '取消挂起后到点提醒立即恢复');

  // 重新挂起并提交落子：自动进第 2 节，turns=0，nextRemindTurn=X。
  armPivotNextTurn(arc, true, LEX, { rng: mulberry32(512) });
  const res = commitTurn(arc, 4, 513);
  assert.equal(res.preState, 'pivot');
  assert.equal(arc.stageIndex, 1);
  assert.equal(arc.turnsInBeat, 0);
  assert.equal(arc.nextRemindTurn, 3);
  assert.equal(isArcAdvanceRemindDue(arc), false);
});

test('R6 跳节 / 跳尾声：清零轮数并重置 nextRemindTurn；旧快照失效', () => {
  const skip = makeArc();
  for (let i = 1; i <= 3; i += 1) commitTurn(skip.arc, i, i + 600);
  assert.equal(isArcAdvanceRemindDue(skip.arc), true);
  assert.equal(skipToNextBeat(skip.arc, LEX, { rng: mulberry32(610) }), true);
  assert.equal(skip.arc.stageIndex, 1);
  assert.equal(skip.arc.turnsInBeat, 0);
  assert.equal(skip.arc.nextRemindTurn, 3);
  assert.equal(skip.arc.lastFloorSnapshot, null);
  assert.equal(isArcAdvanceRemindDue(skip.arc), false);

  const jump = makeArc();
  for (let i = 1; i <= 2; i += 1) commitTurn(jump.arc, i, i + 620);
  assert.equal(jumpToFinale(jump.arc, LEX, { rng: mulberry32(630) }), true);
  assert.equal(jump.arc.stageIndex, jump.arc.beats.length - 1);
  assert.equal(jump.arc.turnsInBeat, 0);
  assert.equal(jump.arc.nextRemindTurn, 3);
  assert.equal(jump.arc.lastFloorSnapshot, null);
  assert.equal(isArcAdvanceRemindDue(jump.arc), false);
});

test('R7 本层 Swipe：第 2 轮重投 3 次始终 2 轮不触发；已 snooze 的第 3 轮重投保留延后', () => {
  const { arc } = makeArc();
  commitTurn(arc, 1, 701);
  commitTurn(arc, 2, 702);
  assert.equal(arc.turnsInBeat, 2);
  assert.equal(arc.lastFloorSnapshot.preTurnsInBeat, 1);
  for (let i = 0; i < 3; i += 1) {
    const plan = planArcSwipe(arc, {
      targetMesId: 2,
      lexicon: LEX,
      arcRerollOnSwipe: true,
      rng: mulberry32(710 + i),
    });
    assert.equal(plan.matched, true);
    assert.equal(plan.workingArc.turnsInBeat, 1, 'prepare 回滚到本层提交前');
    commitArcTurn(arc, { mesId: 2, swipePlan: plan, lexicon: LEX, rng: mulberry32(720 + i) });
    assert.equal(arc.turnsInBeat, 2, `第 ${i + 1} 次本层 swipe 后仍为 2 轮`);
    assert.equal(arc.nextRemindTurn, 3);
    assert.equal(isArcAdvanceRemindDue(arc), false);
  }

  commitTurn(arc, 3, 730);
  assert.equal(arc.turnsInBeat, 3);
  assert.equal(isArcAdvanceRemindDue(arc), true);
  assert.equal(snoozeArcAdvanceReminder(arc), 6);
  const plan = planArcSwipe(arc, {
    targetMesId: 3,
    lexicon: LEX,
    arcRerollOnSwipe: true,
    rng: mulberry32(731),
  });
  assert.equal(plan.matched, true);
  assert.equal(plan.workingArc.turnsInBeat, 2);
  assert.equal(plan.workingArc.nextRemindTurn, 6, '同一节回滚必须保留玩家刚点的延后');
  commitArcTurn(arc, { mesId: 3, swipePlan: plan, lexicon: LEX, rng: mulberry32(732) });
  assert.equal(arc.turnsInBeat, 3);
  assert.equal(arc.nextRemindTurn, 6);
  assert.equal(isArcAdvanceRemindDue(arc), false, '延后阈值不得被本层重投冲掉');
  assert.equal(arc.lastFloorSnapshot.preNextRemindTurn, 6, '新快照继续保留延后阈值');
});

test('R8 跨节回滚：从第 2 节落子提交回滚回第 1 节时恢复提交前阈值', () => {
  const { arc } = makeArc();
  for (let i = 1; i <= 3; i += 1) commitTurn(arc, i, i + 800);
  // 第 3 轮已到点且 snooze 到 6，再挂起落子提交，进入第 2 节并重置阈值为 3。
  snoozeArcAdvanceReminder(arc);
  assert.equal(arc.nextRemindTurn, 6);
  armPivotNextTurn(arc, true, LEX, { rng: mulberry32(810) });
  commitTurn(arc, 4, 811);
  assert.equal(arc.stageIndex, 1);
  assert.equal(arc.turnsInBeat, 0);
  assert.equal(arc.nextRemindTurn, 3);
  assert.equal(arc.lastFloorSnapshot.preStageIndex, 0);
  assert.equal(arc.lastFloorSnapshot.preNextRemindTurn, 6);
  const plan = planArcSwipe(arc, {
    targetMesId: 4,
    lexicon: LEX,
    arcRerollOnSwipe: true,
    rng: mulberry32(812),
  });
  assert.equal(plan.matched, true);
  assert.equal(plan.workingArc.stageIndex, 0, '跨节回滚回落子节');
  assert.equal(plan.workingArc.nextRemindTurn, 6, '跨节回滚恢复提交前快照阈值');
});

test('R9 末节提醒：到点触发；正式落幕→补演 1 轮后下一轮再提醒', () => {
  const { arc, chatState } = makeArc({ setup: { remindInterval: 3 } });
  jumpToFinale(arc, LEX, { rng: mulberry32(900) });
  for (let i = 1; i <= 3; i += 1) commitTurn(arc, i, i + 900);
  assert.equal(arc.stageIndex, arc.beats.length - 1);
  assert.equal(arc.turnsInBeat, 3);
  assert.equal(isArcAdvanceRemindDue(arc), true);

  const concluded = concludeArc(chatState, LEX);
  assert.ok(concluded && chatState.activeArc === null);
  const restored = undoConcludeArc(chatState, LEX, { rng: mulberry32(910) });
  assert.ok(restored);
  assert.equal(chatState.activeArc.stageIndex, chatState.activeArc.beats.length - 1);
  assert.equal(chatState.activeArc.pendingHand?.subState, 'finale_afterglow_card');
  assert.equal(chatState.activeArc.nextRemindTurn, chatState.activeArc.turnsInBeat + 1);
  assert.equal(isArcAdvanceRemindDue(chatState.activeArc), false, '补演这一轮先不打扰');
  commitTurn(chatState.activeArc, 4, 911);
  assert.equal(isArcAdvanceRemindDue(chatState.activeArc), true, '补演完一轮后再次温柔提醒');
});
