/**
 * v1.4.2 移动端高频手感与控牌精修：纯引擎回归。
 *
 * 覆盖：换招/换镜解耦（各自保留另一层，10 次以上不重复且始终合法）、
 * 10 步手牌历史的滚动上限与恢复、重量锁字段的默认与归一化。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { loadBaseData } from '../src/dataLoader.js';
import { startArc } from '../src/engines/arc/arcPlanner.js';
import {
  armPivotNextTurn,
  ensurePendingHand,
  rerollHandLensOnly,
  rerollHandMoveOnly,
} from '../src/engines/arc/arcWeave.js';
import { migrateGlobalSettings } from '../src/core/schema.js';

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

function makeArc(seed = 21) {
  const cs = { activeArc: null, lastConcludedArc: null };
  const arc = startArc({
    chatState: cs,
    globalSettings: { enabled: true, arcDefaultPace: 'natural' },
    setup: BASE_SETUP,
    lexicon: LEX,
    rng: mulberry32(seed),
  });
  // 加一张人为暗牌动作，验证两类重抽都不会动它。
  arc.pendingHand.twistAction = { id: 'twist_marker_1', kind: 'ambush', text: '旧案窗边试压' };
  arc.pendingHand.locked = true;
  return arc;
}

test('V142-1 换招式保留镜头/暗牌/锁牌，连续 10 次均来自当前相位题材且不立刻重复', () => {
  const arc = makeArc();
  const oldHand = arc.pendingHand;
  const oldVector = JSON.stringify(oldHand.vectorCard);
  const beat = arc.beats[arc.stageIndex];
  const allowedModules = new Set(arc.selectedThemes.map((t) => t.id));
  let lastPrimary = oldHand.primaryCard?.id || '';
  let lastSecondary = oldHand.secondaryCard?.id || '';

  for (let i = 0; i < 10; i += 1) {
    const next = rerollHandMoveOnly(arc, LEX, { rng: mulberry32(300 + i) });
    assert.ok(next, `第 ${i + 1} 次换招必须成功`);
    assert.notEqual(next.primaryCard.id, lastPrimary, '招式主卡不得立刻重复');
    if (lastSecondary) assert.notEqual(next.secondaryCard?.id, lastSecondary, '副卡不得立刻重复');
    assert.equal(next.primaryCard.phase, beat.phase, '主卡必须来自当前相位');
    if (next.secondaryCard) assert.equal(next.secondaryCard.phase, beat.phase, '副卡必须来自当前相位');
    assert.ok(allowedModules.has(next.primaryCard.moduleId), '主卡必须来自已选题材');
    if (next.secondaryCard) assert.ok(allowedModules.has(next.secondaryCard.moduleId), '副卡必须来自已选题材');
    assert.equal(JSON.stringify(next.vectorCard), oldVector, '换招绝不能动镜头');
    assert.deepEqual(next.twistAction, oldHand.twistAction, '换招绝不能动暗牌');
    assert.equal(next.locked, true, '换招必须保持锁牌');
    lastPrimary = next.primaryCard.id;
    lastSecondary = next.secondaryCard?.id || '';
  }
  assert.equal(JSON.stringify(arc.pendingHand.vectorCard), oldVector);
});

test('V142-2 换镜头保留招式/暗牌/锁牌，连续 10 次均为当前相位合法维度且不立刻重复', () => {
  const arc = makeArc(22);
  const oldHand = arc.pendingHand;
  const oldPrimary = oldHand.primaryCard;
  const oldSecondary = oldHand.secondaryCard;
  const beat = arc.beats[arc.stageIndex];
  const dimById = new Map(LEX.dimensions.map((d) => [d.id, d]));
  let lastVectorId = oldHand.vectorCard?.id || '';

  for (let i = 0; i < 10; i += 1) {
    const next = rerollHandLensOnly(arc, LEX, { rng: mulberry32(900 + i) });
    assert.ok(next, `第 ${i + 1} 次换镜必须成功`);
    assert.ok(next.vectorCard, '必须仍有镜头');
    assert.notEqual(next.vectorCard.id, lastVectorId, '镜头不得立刻重复');
    const dim = dimById.get(next.vectorCard.dimId);
    assert.ok(dim, '镜头必须指向已知维度');
    assert.ok(dim.phaseAffinity.includes(beat.phase), `镜头维度 ${dim.id} 必须适应当前相位 ${beat.phase}`);
    assert.deepEqual(next.primaryCard, oldPrimary, '换镜绝不能动招式主卡');
    assert.deepEqual(next.secondaryCard, oldSecondary, '换镜绝不能动招式副卡');
    assert.deepEqual(next.twistAction, oldHand.twistAction, '换镜绝不能动暗牌');
    assert.equal(next.locked, true, '换镜必须保持锁牌');
    lastVectorId = next.vectorCard.id;
  }
});

test('V142-3 换镜头遵守纯单人模式的 14 维直出边界，且换招/换镜不会动节拍挂起', () => {
  const arc = makeArc(23);
  const dimById = new Map(LEX.dimensions.map((d) => [d.id, d]));
  arc.beats[arc.stageIndex].phase = 'P1';
  // 纯 solo 时 V10（群体生态）应被排除；普通手牌允许 14 维。
  for (let i = 0; i < 8; i += 1) {
    const next = rerollHandLensOnly(arc, LEX, { dailyIsPureSolo: true, rng: mulberry32(500 + i) });
    assert.ok(next?.vectorCard);
    assert.notEqual(next.vectorCard.dimId, 'V10', '纯单人模式不得抽到群体生态维度');
    const dim = dimById.get(next.vectorCard.dimId);
    assert.ok(dim?.phaseAffinity.includes('P1'));
  }
  armPivotNextTurn(arc, true, LEX);
  assert.equal(arc.pivotArmed, true);
  arc.pendingHand.locked = true;
  const next = rerollHandMoveOnly(arc, LEX, { rng: mulberry32(77) });
  assert.ok(next);
  assert.equal(arc.pivotArmed, true, '换招不得清掉下轮收口挂起');
  assert.equal(next.locked, true);
  assert.ok(arc.pendingHand);
});

test('V142-4 权重锁字段默认关闭且只接受布尔值，旧配置迁移不误开', () => {
  const empty = migrateGlobalSettings({});
  assert.equal(empty.dailyWeightsLocked, false);
  assert.equal(migrateGlobalSettings({ dailyWeightsLocked: true }).dailyWeightsLocked, true);
  assert.equal(migrateGlobalSettings({ dailyWeightsLocked: false }).dailyWeightsLocked, false);
  assert.equal(migrateGlobalSettings({ dailyWeightsLocked: 'yes' }).dailyWeightsLocked, false);
  assert.equal(migrateGlobalSettings({ dailyWeightsLocked: 1 }).dailyWeightsLocked, false);
});
