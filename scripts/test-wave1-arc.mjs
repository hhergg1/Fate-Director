/**
 * Wave 1 故事链 / 骰子回归：
 * - P1-5 任意数量合法题材（12 题材）在 startArc / migrate / lastConcludedArc / 续写间完整保留
 * - P1-7 手写自定义招式与跨题材锁牌经归一化、快照、重载、Swipe 原样保留
 * - P2-14 玩家骰显式 scaleId 优先、dialId 规范化、自定义 11 档严格按区间匹配
 * - P3-2 撤销「下轮收口」布防不再无故重抽有效手牌
 * - P3-3 回滚恢复未被玩家改写的 preBeatFocusNote，并保留玩家提交后编辑
 * - P3-4 纯独处且词库无 allowSolo 转折时返回 null 并记录清晰降级，不崩溃
 * - P1-6 manualRestOverride = 'force_weave' 在休息/尾声被真实解析器识别，并贯穿持久化与回滚
 * - 暂停故事链后 Swipe 维持冻结，不回滚 activeArc
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  clearDataCache,
  getMergedRuntimeData,
  loadBaseData,
} from '../src/dataLoader.js';
import { getChatState, getGlobalSettings } from '../src/storage.js';
import {
  createDefaultGlobalSettings,
  migrateChatState,
  normalizeActiveArc,
} from '../src/core/schema.js';
import { createLifecycleController } from '../src/lifecycle.js';
import { startArc } from '../src/engines/arc/arcPlanner.js';
import {
  commitArcTurn,
  concludeArc,
  planArcSwipe,
  undoConcludeArc,
} from '../src/engines/arc/arcStateMachine.js';
import {
  applyManualHandSelection,
  armPivotNextTurn,
  hydrateArcState,
  resolveArcSubState,
  setCurrentBeatFocus,
} from '../src/engines/arc/arcWeave.js';
import {
  createStagedRoll,
  describeArmedRoll,
  listDiceScales,
  resolveRollAgainstScale,
  rollDiceTrack,
} from '../src/diceEngine.js';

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
  arcGravity: '雨夜旧信里藏着未说完的告别',
  selectedThemes: [
    { id: 'M11', primary: true },
    { id: 'M05', primary: false },
  ],
  skeletonId: 'sk_onion_5',
  twistEnabled: false,
  endingTone: 'open_hook',
  paceMode: 'natural',
  remindInterval: 3,
};

function makeArc({ lexicon = LEX, setup = {}, seed = 1, dailyIsPureSolo = false } = {}) {
  const chatState = { activeArc: null, lastConcludedArc: null };
  const globalSettings = createDefaultGlobalSettings();
  const arc = startArc({
    chatState,
    globalSettings,
    setup: { ...BASE_SETUP, ...setup },
    lexicon,
    rng: mulberry32(seed),
    dailyIsPureSolo,
  });
  return { arc, chatState, globalSettings };
}

function commitTurns(arc, count, { lexicon = LEX, seed = 100, startMes = 1 } = {}) {
  for (let i = 0; i < count; i += 1) {
    commitArcTurn(arc, {
      mesId: startMes + i,
      rolledHand: arc.pendingHand,
      lexicon,
      rng: mulberry32(seed + i),
    });
  }
}

// ---------------------------------------------------------------- P1-5

test('P1-5 十二题材：startArc / migrate / lastConcludedArc / 续写完整保留题材、权重、领域、强度与饥饿键', () => {
  const themes = Array.from({ length: 12 }, (_, i) => ({
    id: `M${String(i + 1).padStart(2, '0')}`,
    primary: i < 2,
  }));
  const { arc, chatState, globalSettings } = makeArc({
    seed: 11,
    setup: { selectedThemes: themes, twistEnabled: true },
  });
  assert.equal(arc.selectedThemes.length, 12);
  assert.deepEqual(arc.selectedThemes.map((t) => t.id), themes.map((t) => t.id));
  assert.deepEqual(arc.selectedThemes.map((t) => t.primary), themes.map((t) => t.primary));
  assert.equal(Object.keys(arc.starvation).length, 12);
  arc.starvation.M01 = 3;
  arc.starvation.M12 = 7;
  const expectDomains = [...arc.arcDomains];
  const expectIntensity = arc.intensityTier;

  // 表单回填权重 / 续写来源：lastArcSetup 也不得截断题材或丢失主/副权重。
  assert.equal(globalSettings.lastArcSetup.themes.length, 12);
  assert.deepEqual(globalSettings.lastArcSetup.themes, themes);

  const active = migrateChatState(JSON.parse(JSON.stringify({ activeArc: arc }))).activeArc;
  assert.equal(active.selectedThemes.length, 12);
  assert.deepEqual(active.selectedThemes.map((t) => t.id), themes.map((t) => t.id));
  assert.deepEqual(active.selectedThemes.map((t) => t.primary), themes.map((t) => t.primary));
  assert.deepEqual(active.arcDomains, expectDomains);
  assert.equal(active.intensityTier, expectIntensity);
  assert.equal(Object.keys(active.starvation).length, 12);
  assert.equal(active.starvation.M01, 3);
  assert.equal(active.starvation.M12, 7);

  concludeArc(chatState, LEX);
  assert.equal(chatState.activeArc, null);
  const migratedChat = migrateChatState(JSON.parse(JSON.stringify(chatState)));
  const archived = migratedChat.lastConcludedArc.arc;
  assert.equal(archived.selectedThemes.length, 12);
  assert.deepEqual(archived.selectedThemes.map((t) => t.id), themes.map((t) => t.id));
  assert.deepEqual(archived.arcDomains, expectDomains);
  assert.equal(archived.intensityTier, expectIntensity);
  assert.equal(Object.keys(archived.starvation).length, 12);
  assert.equal(archived.starvation.M01, 3);
  assert.equal(archived.starvation.M12, 7);

  // 「从上一幕续写 / 补演」：归档恢复后 12 题材仍在。
  const resumeState = { activeArc: null, lastConcludedArc: migratedChat.lastConcludedArc };
  const resumed = undoConcludeArc(resumeState, LEX, { rng: mulberry32(12) });
  assert.ok(resumed);
  assert.equal(resumed.selectedThemes.length, 12);
  assert.deepEqual(resumed.selectedThemes.map((t) => t.id), themes.map((t) => t.id));
  assert.equal(Object.keys(resumed.starvation).length, 12);
});

// ---------------------------------------------------------------- P1-7

test('P1-7 手写长招 + 跨题材副招：normalize（migrate）/ 重载 / commit / planArcSwipe 原样保留且不重抽', () => {
  const { arc } = makeArc({ seed: 30 });
  commitTurns(arc, 2, { seed: 31 });
  assert.equal(resolveArcSubState(arc), 'play_weave');
  const longText = `手写长招：${'在雨里把旧信折成一只纸船，顺着积水漂向站台尽头。'.repeat(12)}`;
  const hand = applyManualHandSelection(arc, LEX, {
    customMoveText: longText,
    secondaryCard: {
      id: 'M24_P2_001',
      moduleId: 'M24',
      moduleName: '旧信',
      phase: 'P2',
      text: '跨题材副招',
    },
  });
  assert.ok(hand);
  assert.equal(hand.locked, true);
  assert.equal(hand.manualOverride, true);

  // 落盘 / 重载 / 切聊迁移。
  const normalized = migrateChatState(JSON.parse(JSON.stringify({ activeArc: arc }))).activeArc;
  const ph = normalized.pendingHand;
  assert.ok(ph, '重载后手牌不得丢失');
  assert.equal(ph.primaryCard.id, hand.primaryCard.id);
  assert.equal(ph.primaryCard.moduleId, 'custom_manual');
  assert.equal(ph.primaryCard.moduleName, '自定义招式');
  assert.equal(ph.primaryCard.phase, hand.primaryCard.phase, '手写招式的节拍相位应完整保留');
  assert.equal(ph.primaryCard.text, longText);
  assert.equal(ph.primaryCard.manual, true);
  assert.equal(ph.secondaryCard.id, 'M24_P2_001');
  assert.equal(ph.secondaryCard.moduleId, 'M24');
  assert.equal(ph.secondaryCard.text, '跨题材副招');
  assert.equal(ph.locked, true);
  assert.equal(ph.manualOverride, true);

  // 快照与 Swipe（默认重投开启）也不得洗掉手写/自定义/锁定手牌。
  commitArcTurn(arc, {
    mesId: 3,
    rolledHand: arc.pendingHand,
    lexicon: LEX,
    rng: mulberry32(32),
  });
  assert.equal(arc.lastFloorSnapshot.rolledHand.primaryCard.text, longText);
  assert.equal(arc.lastFloorSnapshot.rolledHand.secondaryCard.id, 'M24_P2_001');
  assert.equal(arc.lastFloorSnapshot.rolledHand.locked, true);
  const plan = planArcSwipe(arc, {
    targetMesId: 3,
    lexicon: LEX,
    arcRerollOnSwipe: true,
    rng: mulberry32(33),
  });
  assert.equal(plan.matched, true);
  assert.equal(plan.rerolled, false, '手写招式不得因查不到官方 ID 被重抽');
  assert.equal(plan.hand.primaryCard.text, longText);
  assert.equal(plan.hand.primaryCard.moduleId, 'custom_manual');
  assert.equal(plan.hand.secondaryCard.id, 'M24_P2_001');
  assert.equal(plan.hand.locked, true);
  assert.equal(plan.hand.manualOverride, true);
});

test('P1-7 跨题材锁定官方牌：即使无 manualOverride，locked:true 在 Swipe 重投开启时仍原样保留', () => {
  const { arc } = makeArc({ seed: 40 });
  commitTurns(arc, 2, { seed: 41 });
  const officialId = 'M24_P2_001';
  arc.pendingHand = {
    ...arc.pendingHand,
    primaryCard: { id: officialId, moduleId: 'M24' },
    locked: true,
    manualOverride: false,
  };
  commitArcTurn(arc, {
    mesId: 3,
    rolledHand: arc.pendingHand,
    lexicon: LEX,
    rng: mulberry32(42),
  });
  const plan = planArcSwipe(arc, {
    targetMesId: 3,
    lexicon: LEX,
    arcRerollOnSwipe: true,
    rng: mulberry32(43),
  });
  assert.equal(plan.matched, true);
  assert.equal(plan.rerolled, false);
  assert.equal(plan.hand.primaryCard.id, officialId);
  assert.equal(plan.hand.locked, true);
});

// ---------------------------------------------------------------- P2-14

test('P2-14 玩法骰：显式 rollSpec.scaleId 优先、dialId 规范为 scale id、自定义 11 档按 [min,max] 命中 L9', () => {
  const gs = createDefaultGlobalSettings();
  gs.dice.playerDiceFlavor = 'romance_sweet';
  gs.dice.playerDiceDifficulty = 'standard';
  const runtime = getMergedRuntimeData(base, gs);
  const roll = (spec, opts = {}) => rollDiceTrack({
    rollSpec: spec,
    globalSettings: gs,
    runtimeData: runtime,
    rng: () => 0.5,
    ...opts,
  });

  // 配置的默认风味是恋爱，但显式 scaleId:'combat' 必须优先。
  const explicit = roll({ mode: 'normal', modifier: 0, scaleId: 'combat' });
  assert.equal(explicit.dialId, 'combat');
  assert.equal(explicit.flavor, 'combat_clash');
  assert.equal(explicit.scaleExplicit, true);
  const combatScale = listDiceScales(gs, runtime).find((s) => s.id === 'combat');
  assert.equal(explicit.dialName, combatScale.name);
  assert.match(explicit.dialName, /战斗/);
  const combatExpect = resolveRollAgainstScale(explicit.roll, combatScale);
  assert.equal(explicit.tier, combatExpect.tier);
  assert.equal(explicit.tierLabel, combatExpect.label);

  // 无显式 scaleId：跟随配置风味，且输出的 dialId 是规范 scale id 而非旧 flavor id。
  gs.dice.playerDiceFlavor = 'combat_clash';
  const canonical = roll({ mode: 'normal', modifier: 0 });
  assert.equal(canonical.flavor, 'combat_clash');
  assert.equal(canonical.dialId, 'combat');
  assert.equal(canonical.scaleExplicit, false);

  // 自定义 11 档：index 8 为 L8[81,83]，index 9 为 L9[84,90]。
  // 旧实现按标准难度下标取 sorted[8]（L8）；正确实现必须按区间命中 sorted[9]（L9）。
  gs.customDiceScales = {
    c11: {
      name: '自定义11档',
      icon: '🧪',
      tiers: [
        { min: 1, max: 3, tier: 't1', label: 'A1', cue: 'a1' },
        { min: 4, max: 10, tier: 't2', label: 'A2', cue: 'a2' },
        { min: 11, max: 20, tier: 't3', label: 'A3', cue: 'a3' },
        { min: 21, max: 32, tier: 't4', label: 'A4', cue: 'a4' },
        { min: 33, max: 45, tier: 't5', label: 'A5', cue: 'a5' },
        { min: 46, max: 55, tier: 't6', label: 'A6', cue: 'a6' },
        { min: 56, max: 68, tier: 't7', label: 'A7', cue: 'a7' },
        { min: 69, max: 80, tier: 't8', label: 'A8', cue: 'a8' },
        { min: 81, max: 83, tier: 'l8', label: 'L8', cue: 'l8' },
        { min: 84, max: 90, tier: 'l9', label: 'L9', cue: 'l9' },
        { min: 91, max: 100, tier: 'l10', label: 'L10', cue: 'l10' },
      ],
    },
  };
  gs.dice.playerDiceFlavor = 'romance_sweet';
  const custom = roll({ mode: 'normal', modifier: 0, scaleId: 'c11' }, { rng: () => 0.83 });
  assert.equal(custom.roll, 84);
  assert.equal(custom.dialId, 'c11');
  assert.equal(custom.scaleExplicit, true);
  assert.equal(custom.tier, 'l9');
  assert.equal(custom.tierLabel, 'L9');
  assert.equal(custom.tierIndex, 9);
  assert.notEqual(custom.tierLabel, 'L8');
  assert.equal(custom.tierCue, 'l9');

  // 挂起骰持久化显式刻度标记，并在描述时继续锁定同一刻度。
  const staged = createStagedRoll(custom, {});
  assert.equal(staged.scaleId, 'c11');
  assert.equal(staged.scaleExplicit, true);
  const armed = describeArmedRoll(staged, null, runtime, gs);
  assert.equal(armed.scaleId, 'c11');
  assert.equal(armed.tierLabel, 'L9');
  assert.equal(armed.tierIndex, 9);
  assert.equal(armed.scaleExplicit, true);
});

// ---------------------------------------------------------------- P3-2

test('P3-2 撤销下轮收口：当前有效手牌（含自动/自定义锁牌）直接保留，不再 force:true, excludeOld:true 重抽', () => {
  const { arc } = makeArc({ seed: 20 });
  commitTurns(arc, 2, { seed: 21 });
  assert.equal(resolveArcSubState(arc), 'play_weave');
  assert.ok(arc.pendingHand);

  armPivotNextTurn(arc, true, LEX, { rng: mulberry32(22) });
  assert.equal(resolveArcSubState(arc), 'pivot');
  const pivotHand = arc.pendingHand;
  assert.ok(pivotHand?.primaryCard);
  const pivotId = pivotHand.primaryCard.id;
  const after = armPivotNextTurn(arc, false, LEX, { rng: mulberry32(23) });
  assert.equal(resolveArcSubState(arc), 'play_weave');
  assert.ok(after, '撤销布防后应仍可出牌');
  assert.equal(after.primaryCard.id, pivotId, '不得无故重抽当前有效手牌');
  assert.equal(arc.pendingHand, pivotHand, '应直接复用当前手牌对象');

  // 当前是手写自定义/锁定牌时，撤销布防同样不得洗掉。
  armPivotNextTurn(arc, true, LEX, { rng: mulberry32(24) });
  const customText = `撤销布防必须留住的手写长招：${'雾里点灯，灯芯忽然映出旧信上的落款。'.repeat(10)}`;
  applyManualHandSelection(arc, LEX, { customMoveText: customText });
  const kept = armPivotNextTurn(arc, false, LEX, { rng: mulberry32(25) });
  assert.ok(kept);
  assert.equal(kept.primaryCard.text, customText);
  assert.equal(kept.locked, true);
  assert.equal(kept.manualOverride, true);
  assert.equal(arc.pendingHand, kept);
});

// ---------------------------------------------------------------- P3-3

test('P3-3 回滚恢复提交后未被玩家改写前的 preBeatFocusNote；玩家提交后编辑的焦点保留', () => {
  // 场景 A：提交后焦点被系统加戏文本改写，回滚必须恢复提交前文本。
  const { arc: a } = makeArc({ seed: 3 });
  setCurrentBeatFocus(a, '提交前焦点：只到门口探听');
  commitArcTurn(a, { mesId: 1, rolledHand: a.pendingHand, lexicon: LEX, rng: mulberry32(4) });
  assert.equal(a.lastFloorSnapshot.preBeatFocusNote, '提交前焦点：只到门口探听');
  assert.equal(a.lastFloorSnapshot.postBeatFocusNote, '提交前焦点：只到门口探听');
  setCurrentBeatFocus(a, '提交后系统加戏：直接推门质问');
  a.lastFloorSnapshot.postBeatFocusNote = '提交后系统加戏：直接推门质问';
  const restored = planArcSwipe(a, {
    targetMesId: 1,
    lexicon: LEX,
    arcRerollOnSwipe: false,
    rng: mulberry32(5),
  });
  assert.equal(restored.matched, true);
  assert.equal(restored.workingArc.beats[0].beatFocusNote, '提交前焦点：只到门口探听');
  assert.equal(a.beats[0].beatFocusNote, '提交后系统加戏：直接推门质问', 'planArcSwipe 不得改写活状态');

  // 场景 B：玩家在提交后亲手编辑焦点，回滚不得用旧快照覆盖玩家新编辑。
  const { arc: b } = makeArc({ seed: 3 });
  setCurrentBeatFocus(b, '提交前焦点');
  commitArcTurn(b, { mesId: 1, rolledHand: b.pendingHand, lexicon: LEX, rng: mulberry32(4) });
  setCurrentBeatFocus(b, '玩家提交后编辑：只推进到门口探听');
  const kept = planArcSwipe(b, {
    targetMesId: 1,
    lexicon: LEX,
    arcRerollOnSwipe: false,
    rng: mulberry32(5),
  });
  assert.equal(kept.matched, true);
  assert.equal(kept.workingArc.beats[0].beatFocusNote, '玩家提交后编辑：只推进到门口探听');
  assert.equal(b.beats[0].beatFocusNote, '玩家提交后编辑：只推进到门口探听');

  // 快照 postBeatFocusNote 字段持久化后仍可参与回滚判定。
  const migrated = migrateChatState(JSON.parse(JSON.stringify({ activeArc: b }))).activeArc;
  assert.equal(migrated.lastFloorSnapshot.postBeatFocusNote, '提交前焦点');
  assert.equal(migrated.lastFloorSnapshot.preBeatFocusNote, '提交前焦点');
});

// ---------------------------------------------------------------- P3-4

test('P3-4 纯独处且词库无 allowSolo:true 转折：返回 null、写入清晰降级原因且不阻断后续回合', () => {
  const noSoloLex = JSON.parse(JSON.stringify(LEX));
  for (const twist of noSoloLex.twists || []) delete twist.allowSolo;

  const { arc } = makeArc({
    lexicon: noSoloLex,
    seed: 2,
    dailyIsPureSolo: true,
    setup: { selectedThemes: [{ id: 'M01', primary: true }], twistEnabled: true },
  });
  assert.equal(arc.twist, null, '纯独处不得静默回退到非独处转折');
  assert.equal(arc.twistDegradation?.code, 'solo_twist_unavailable');
  assert.equal(arc.twistDegradation?.status, 'degraded');
  assert.equal(arc.twistDegradation?.reason, 'no_allow_solo_twist');
  assert.equal(arc.twistDegradation?.allowSoloOnly, true);
  assert.ok(arc.twistDegradation?.message);
  const migrated = migrateChatState({ activeArc: JSON.parse(JSON.stringify(arc)) }).activeArc;
  assert.equal(migrated.twist, null);
  assert.equal(migrated.twistDegradation?.reason, 'no_allow_solo_twist');
  assert.doesNotThrow(() => {
    commitArcTurn(arc, {
      mesId: 1,
      rolledHand: arc.pendingHand,
      lexicon: noSoloLex,
      rng: mulberry32(5),
    });
  });
  assert.equal(arc.totalTurnsSpent, 1, '降级开局仍可正常推进回合');

  // 存在 allowSolo:true 转折但均不符合本次生命周期时，同样 null + 明确原因。
  const onlyFinaleLex = JSON.parse(JSON.stringify(LEX));
  for (const twist of onlyFinaleLex.twists || []) {
    if (twist.allowSolo === true) twist.lifecycle = 'finale_encore';
  }
  const restricted = makeArc({
    lexicon: onlyFinaleLex,
    seed: 3,
    dailyIsPureSolo: true,
    setup: {
      selectedThemes: [{ id: 'M01', primary: true }],
      twistEnabled: true,
      preferredTwistLifecycle: 'mid_ambush',
    },
  });
  assert.equal(restricted.arc.twist, null);
  assert.equal(restricted.arc.twistDegradation?.reason, 'no_eligible_solo_twist');
});

// ---------------------------------------------------------------- P1-6

test('P1-6 manualRestOverride=force_weave 在 play_rest/finale_afterglow 下解析为 play_weave/余韵牌，且持久化、快照回滚、清除均正确', () => {
  // 休息态：turns=1 → play_rest；force_weave → play_weave；commit 消费覆盖；回滚恢复。
  const { arc } = makeArc({ seed: 7 });
  commitArcTurn(arc, { mesId: 1, rolledHand: arc.pendingHand, lexicon: LEX, rng: mulberry32(8) });
  assert.equal(resolveArcSubState(arc), 'play_rest');
  arc.manualRestOverride = 'force_weave';
  assert.equal(resolveArcSubState(arc), 'play_weave');
  assert.equal(normalizeActiveArc(JSON.parse(JSON.stringify(arc))).manualRestOverride, 'force_weave');
  assert.equal(migrateChatState({ activeArc: JSON.parse(JSON.stringify(arc)) }).activeArc.manualRestOverride, 'force_weave');

  commitArcTurn(arc, { mesId: 2, rolledHand: arc.pendingHand, lexicon: LEX, rng: mulberry32(9) });
  assert.equal(arc.lastFloorSnapshot.preManualRestOverride, 'force_weave');
  assert.equal(arc.manualRestOverride, null, '提交后清除覆盖');
  assert.equal(resolveArcSubState(arc), 'play_weave', 'turns=2 回到自然织招');
  const rolledBack = planArcSwipe(arc, {
    targetMesId: 2,
    lexicon: LEX,
    arcRerollOnSwipe: false,
    rng: mulberry32(10),
  });
  assert.equal(rolledBack.matched, true);
  assert.equal(rolledBack.workingArc.manualRestOverride, 'force_weave', '回滚恢复提交前覆盖状态');
  assert.equal(resolveArcSubState(rolledBack.workingArc), 'play_weave');

  // 清除后回到原态。
  arc.manualRestOverride = 'force_weave';
  assert.equal(resolveArcSubState(arc), 'play_weave');
  arc.manualRestOverride = null;
  assert.equal(resolveArcSubState(arc), 'play_weave');
  const restArc = { ...arc, turnsInBeat: 1, manualRestOverride: null };
  assert.equal(resolveArcSubState(restArc), 'play_rest');
  restArc.manualRestOverride = 'force_weave';
  assert.equal(resolveArcSubState(restArc), 'play_weave');
  restArc.manualRestOverride = null;
  assert.equal(resolveArcSubState(restArc), 'play_rest');
  assert.equal(resolveArcSubState({ ...restArc, manualRestOverride: 'force_rest' }), 'play_rest');

  // 末节：finale_afterglow + force_weave → finale_afterglow_card；清除 → finale_afterglow。
  const { arc: finale } = makeArc({ seed: 13, setup: { selectedThemes: [{ id: 'M11', primary: true }] } });
  finale.stageIndex = finale.beats.length - 1;
  finale.turnsInBeat = 1;
  finale.manualRestOverride = 'force_weave';
  assert.equal(resolveArcSubState(finale), 'finale_afterglow_card');
  assert.equal(normalizeActiveArc(JSON.parse(JSON.stringify(finale))).manualRestOverride, 'force_weave');
  finale.manualRestOverride = null;
  assert.equal(resolveArcSubState(finale), 'finale_afterglow');
});

// ---------------------------------------------------------------- 暂停故事链 + Swipe

const ARC_PIPELINE_SETUP = {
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

const ACTIVE_BLOCKS = {
  life_friction: 'x1', human_quirk: 'x1', romance_sweet: 'x2', world_alive: 'x1',
  mystery_hook: 'x1', slice_vibe: 'x1', coop_craft: 'x1',
};
const ALL_RATES = { cards: 1, slots: 1, furnace: 1, contrast: 1, foreshadowing: 1, negativeConstraints: 1 };
const ALL_SUBS = { cards: true, slots: true, furnace: true, contrast: true, foreshadowing: true, negativeConstraints: true };

function createPipelineHost() {
  const prompts = {};
  return {
    chat: [{ is_user: true, mes: '门没锁，我进来了。' }],
    chatId: 'wave1-arc-paused-chat',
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
    getRequestHeaders() { return { 'Content-Type': 'application/json', 'X-CSRF-Token': 'csrf' }; },
  };
}

test('暂停故事链后 Swipe 维持冻结：不生成 swipe 计划、不允许 arc 提交，activeArc 不回滚也不改写', async () => {
  const host = createPipelineHost();
  const gs = getGlobalSettings(host);
  gs.enabled = true;
  gs.arcEnabled = true;
  gs.dailyEnabled = true;
  gs.triggerRate = 100;
  gs.dailySelectorMode = 'random';
  gs.arcDailyValveMode = 'smart';
  gs.arcRerollOnSwipe = true;
  gs.swipePolicy = 'lock';
  gs.dailySubModules = { ...ALL_SUBS };
  gs.dailyModuleRates = { ...ALL_RATES };
  gs.dice = { ...gs.dice, playerDiceEnabled: false, eventDiceEnabled: false };
  gs.decision = { ...gs.decision, enabled: false };

  const cs = getChatState(host);
  cs.dailyEnabled = true;
  cs.diceAutoEveryTurn = false;
  cs.skipNextTurn = false;
  cs.snoozeTurns = 0;
  cs.blocks = { ...ACTIVE_BLOCKS };
  cs.activeForeshadowing = null;

  const rd = getMergedRuntimeData(base, gs);
  startArc({
    chatState: cs,
    globalSettings: gs,
    setup: ARC_PIPELINE_SETUP,
    lexicon: rd.storyLexicon,
    rng: mulberry32(701),
  });
  cs.activeArc.stageIndex = 0;
  cs.activeArc.turnsInBeat = 0;
  cs.activeArc.pendingHand = null;
  cs.activeArc.lastFloorSnapshot = null;
  hydrateArcState(cs, rd.storyLexicon, { dailyIsPureSolo: false, rng: mulberry32(702) });
  const lifecycle = createLifecycleController({
    host,
    getRuntimeData: async () => getMergedRuntimeData(base, getGlobalSettings(host)),
  });

  // 先正常提交一轮，建立 lastFloorSnapshot。
  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  assert.ok(lifecycle.getPendingTurn());
  host.chat.push({ is_user: false, name: '沈砚', mes: '第一版回复' });
  const committed = await lifecycle.commitReceivedMessage(1);
  assert.equal(committed.committed, true);
  assert.ok(cs.activeArc, '正常提交后故事链仍活跃');
  assert.equal(cs.activeArc.lastFloorSnapshot?.mesId, 1);

  // 暂停后发起 Swipe：命中快照也不得回滚或改写 activeArc。
  cs.activeArc.paused = true;
  const frozen = JSON.stringify(cs.activeArc);
  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'swipe');
  const pending = lifecycle.getPendingTurn();
  assert.ok(pending, '暂停时 Swipe 仍走常规生成准备流程');
  assert.equal(pending.isSwipeOrRegen, true);
  assert.equal(pending.decision.arcSwipePlan ?? null, null, '暂停时不得产生故事链 Swipe 计划');
  assert.equal(pending.decision.arcCommitEnabled, false, '暂停时不得允许故事链提交');
  assert.equal(pending.decision.arcDecision ?? null, null, '暂停时不得生成故事链出牌决策');
  assert.equal(JSON.stringify(cs.activeArc), frozen, 'Swipe prepare 不得改写冻结的 activeArc');

  const recommitted = await lifecycle.commitReceivedMessage(1);
  assert.equal(recommitted.committed, true);
  assert.equal(JSON.stringify(cs.activeArc), frozen, 'Swipe 提交后 activeArc 仍冻结不回滚');
  assert.equal(cs.activeArc.paused, true);
  assert.equal(cs.activeArc.lastFloorSnapshot?.mesId, 1);
});
