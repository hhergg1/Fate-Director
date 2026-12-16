/**
 * v1.1.0 命运骰 2.0：4 级难度正交区间、玩家/事件双轨、风味隔离、旧档迁移、
 * 挂起生命周期与 4KB 元数据核心字段保护。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { loadBaseData, getMergedRuntimeData } from '../src/dataLoader.js';
import {
  capMetadataObject,
  createDefaultGlobalSettings,
  migrateGlobalSettings,
} from '../src/core/schema.js';
import { getChatState, getGlobalSettings } from '../src/storage.js';
import { createLifecycleController } from '../src/lifecycle.js';
import { probeContext } from '../src/contextProbe.js';
import { runDecisionPipeline } from '../src/engines/pipeline/decisionPipeline.js';
import {
  DICE_DIFFICULTY_IDS,
  describeArmedRoll,
  resolveDifficultyTierIndex,
} from '../src/diceEngine.js';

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

function createMockHost({ chat = [{ is_user: true, mes: '继续。' }] } = {}) {
  const prompts = {};
  return {
    chat,
    chatMetadata: {},
    extensionSettings: {},
    extensionPrompts: prompts,
    extension_prompt_types: { IN_CHAT: 1 },
    groupId: null,
    groups: [],
    characters: [{ name: 'Alice', description: '', personality: '' }],
    characterId: 0,
    setExtensionPrompt(key, value) { prompts[key] = value; },
    saveSettingsDebounced() {},
    saveMetadata() {},
  };
}

test('D2-1 4 级难度区间：严格 1–100 连续、11 档、无断层无重叠', async () => {
  const base = await loadBaseData();
  assert.deepEqual(Object.keys(base.diceAndPresets.difficulties).sort(), [...DICE_DIFFICULTY_IDS].sort());
  for (const id of DICE_DIFFICULTY_IDS) {
    const ranges = base.diceAndPresets.difficulties[id];
    assert.equal(ranges.length, 11, `${id} 必须 11 档`);
    let cursor = 1;
    for (const [min, max] of ranges) {
      assert.equal(min, cursor, `${id} 在 ${cursor} 处断层`);
      assert.ok(max >= min);
      cursor = max + 1;
    }
    assert.equal(cursor, 101, `${id} 必须覆盖到 100`);
    let prev = -1;
    for (let roll = 1; roll <= 100; roll += 1) {
      const idx = resolveDifficultyTierIndex(roll, id, base);
      assert.ok(idx >= 0 && idx <= 10);
      assert.ok(idx >= prev, `${id} 档位索引必须单调`);
      prev = idx;
    }
    for (const [idx, [min, max]] of ranges.entries()) {
      assert.equal(resolveDifficultyTierIndex(min, id, base), idx);
      assert.equal(resolveDifficultyTierIndex(max, id, base), idx);
    }
  }
});

test('D2-2 双轨独立：事件骰恒定万象通用，绝不继承玩家风味，且无玩家主语', async () => {
  const base = await loadBaseData();
  const gs = createDefaultGlobalSettings();
  const runtime = getMergedRuntimeData(base, gs);
  gs.dice.playerDiceFlavor = 'combat_clash';
  gs.dice.playerDiceDifficulty = 'easy';
  gs.dice.eventDiceDifficulty = 'brutal';

  const eventA = describeArmedRoll({ roll: 74, track: 'event', visibility: 'visible' }, null, runtime, gs);
  gs.dice.playerDiceFlavor = 'romance_sweet';
  const eventB = describeArmedRoll({ roll: 74, track: 'event', visibility: 'visible' }, null, runtime, gs);
  assert.equal(eventA.tierLabel, eventB.tierLabel, '玩家风味不得影响事件骰');
  assert.equal(eventA.scaleId, 'universal_event');
  assert.match(eventA.scaleName, /客观事件/);

  for (const tier of base.diceAndPresets.tracks.event) {
    assert.doesNotMatch(String(tier.cue), /(你|玩家|尝试|操作)/, `事件骰文案不得出现玩家主语：${tier.cue}`);
  }
  const player = describeArmedRoll({ roll: 74, track: 'player', visibility: 'visible' }, null, runtime, gs);
  assert.notEqual(player.tierLabel, eventA.tierLabel, '同一 difficulty 下玩家轨应使用玩家基底/风味');
});

test('D2-3 旧存档迁移：diceEnabled + activeDialId 无损进入玩家轨，且幂等', () => {
  const legacy = migrateGlobalSettings({ diceEnabled: false, activeDialId: 'romance', version: 3 });
  assert.equal(legacy.dice.playerDiceEnabled, false);
  assert.equal(legacy.dice.playerDiceFlavor, 'romance');
  assert.equal(legacy.dice.eventDiceEnabled, false, '事件骰默认关闭，不打扰老用户');
  assert.equal(legacy.dice.playerDiceDifficulty, 'standard');
  assert.equal(legacy.dice.eventDiceDifficulty, 'standard');

  const again = migrateGlobalSettings(JSON.parse(JSON.stringify(legacy)));
  assert.equal(again.dice.playerDiceEnabled, false);
  assert.equal(again.dice.playerDiceFlavor, 'romance');

  const neutral = migrateGlobalSettings({ activeDialId: 'daily' });
  assert.equal(neutral.dice.playerDiceFlavor, 'none');
});

test('D2-4 挂起骰实时重算：改难度 / 风味立即反映到档位名与 Cue，点数锁定不变', async () => {
  const base = await loadBaseData();
  const gs = createDefaultGlobalSettings();
  const runtime = getMergedRuntimeData(base, gs);
  const staged = { roll: 50, track: 'event', visibility: 'visible' };

  gs.dice.eventDiceDifficulty = 'easy';
  const easy = describeArmedRoll(staged, null, runtime, gs);
  gs.dice.eventDiceDifficulty = 'brutal';
  const brutal = describeArmedRoll(staged, null, runtime, gs);
  assert.equal(easy.roll, 50);
  assert.equal(brutal.roll, 50);
  assert.notEqual(easy.tierLabel, brutal.tierLabel, '难度变化必须实时重算档位');
  assert.notEqual(easy.directive, brutal.directive, 'Cue 必须实时重算');

  const playerStaged = { roll: 50, track: 'player', visibility: 'visible' };
  gs.dice.playerDiceFlavor = 'none';
  const plain = describeArmedRoll(playerStaged, null, runtime, gs);
  gs.dice.playerDiceFlavor = 'combat_clash';
  const combat = describeArmedRoll(playerStaged, null, runtime, gs);
  assert.notEqual(plain.tierLabel, combat.tierLabel, '风味变化必须实时重算');
});

test('D2-5 事件骰生命周期：STOP 保活、commit 核销、挂起参与本轮注入', async () => {
  const base = await loadBaseData();
  const host = createMockHost({ chat: [{ is_user: true, mes: '继续。' }] });
  const gs = getGlobalSettings(host);
  gs.triggerRate = 0;
  gs.dice.eventDiceEnabled = true;
  const lifecycle = createLifecycleController({
    host,
    getRuntimeData: () => Promise.resolve(getMergedRuntimeData(base, gs)),
  });

  const armed = await lifecycle.stageEventRoll({});
  assert.ok(armed?.roll != null, '手掷事件骰必须立刻产出点数');
  assert.equal(armed.track, 'event');

  lifecycle.clearLiveCue('stopped');
  assert.deepEqual(lifecycle.getArmedEventRoll(), armed, 'GENERATION_STOPPED 必须完整保活');

  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  const pending = lifecycle.getPendingTurn();
  assert.ok(pending?.decision?.eventDiceDecision, '挂起事件骰必须参与本轮注入');
  assert.equal(pending.decision.eventDiceDecision.track, 'event');

  host.chat.push({ is_user: false, mes: '好。' });
  await lifecycle.commitReceivedMessage(1);
  assert.equal(lifecycle.getArmedEventRoll(), null, 'commit 必须核销挂起事件骰');
});

test('D2-6 4KB 保护：超限裁剪仍保留玩家/事件双骰核心摘要，落盘 < 4096B', () => {
  const report = {
    status: 'injected',
    timestamp: Date.now(),
    turnIndex: 12,
    summaryTitle: '双骰测试',
    charCount: 320,
    arcDailyMode: 'coexist_full',
    diceRoll: 50,
    diceTier: '胶着微澜',
    diceTierShort: '胶着',
    diceTierColor: '#64748b',
    diceVisibility: 'visible',
    diceDirective: '局面悬而未决。',
    eventDiceRoll: 74,
    eventDiceTier: '顺风微助',
    eventDiceTierShort: '顺风',
    eventDiceTierColor: '#0d9488',
    eventDiceVisibility: 'visible',
    eventDiceDirective: '外部条件轻微转好。',
    decisionXray: { mode: '4-in-1', intervention: { topScore: 0.88, silenceScore: 0.19, intervened: true } },
    rawCue: 'x'.repeat(260),
    deliveryCheck: { attached: true, appendedTail: 'y'.repeat(600), charCount: 600 },
    junkLargeField: 'z'.repeat(8000),
  };
  const capped = capMetadataObject(report);
  assert.equal(capped.diceRoll, 50);
  assert.equal(capped.eventDiceRoll, 74);
  assert.equal(capped.eventDiceTierShort, '顺风');
  assert.equal(capped.eventDiceDirective, '外部条件轻微转好。');
  const bytes = new TextEncoder().encode(JSON.stringify(capped)).length;
  assert.ok(bytes < 4096, `裁剪后必须 <4096B：${bytes}`);
});

test('D2-7 双骰接入 swipePolicy：lock 复现、reroll 双双重掷且零调度二次推进', async () => {
  const base = await loadBaseData();
  const host = createMockHost({ chat: [{ is_user: true, mes: '继续。' }] });
  const gs = getGlobalSettings(host);
  gs.triggerRate = 0;
  gs.dice.playerDiceEnabled = true;
  gs.dice.eventDiceEnabled = true;
  const runtimeData = getMergedRuntimeData(base, gs);
  const probe = probeContext(host);
  const cs = getChatState(host);
  const lockedDice = { roll: 42, tierLabel: '锁定玩家', tierShort: '锁', tierColor: '#fff', directive: 'lock-p', visibility: 'visible', mode: 'normal', modifier: 0, intent: '', track: 'player' };
  const lockedEvent = { roll: 84, tierLabel: '锁定事件', tierShort: '锁', tierColor: '#fff', directive: 'lock-e', visibility: 'visible', mode: 'normal', modifier: 0, intent: '', track: 'event' };
  cs.lastTurnLock = {
    userHash: probe.lastUserHash,
    decision: { cueText: 'LOCKED CUE', arcDecision: null, singleDecision: null, diceDecision: lockedDice, eventDiceDecision: lockedEvent },
  };
  const turnHistory = {
    userHash: probe.lastUserHash,
    triedCardIds: new Set(),
    originalRollMeta: { hadRoll: true, hadEvent: true, mode: 'normal', modifier: 0, intent: '', eventRollMeta: { mode: 'normal', modifier: 0, intent: '' } },
  };

  gs.swipePolicy = 'lock';
  const locked = await runDecisionPipeline({
    host, chatState: cs, globalSettings: gs, runtimeData, probe, type: 'swipe', rng: mulberry32(1), turnHistory,
  });
  // Swipe lock 复现的是双骰决策本身；统一总令会按当前 composer 重新渲染（故不再是旧 cue 字符串）。
  assert.ok(locked.cueText.includes('点数 42/100'), 'lock 必须复现该楼层玩家骰结果');
  assert.ok(locked.cueText.includes('点数 84/100'), 'lock 必须复现该楼层事件骰结果');
  assert.ok(locked.cueText.includes('锁定玩家') && locked.cueText.includes('锁定事件'));
  assert.equal(locked.decision.diceDecision, lockedDice);
  assert.equal(locked.decision.eventDiceDecision, lockedEvent);

  gs.swipePolicy = 'reroll';
  const before = JSON.stringify({
    cursors: cs.phaseCursors,
    motifs: cs.motifCooldowns,
    foreshadow: cs.activeForeshadowing,
    flat: cs.consecutiveFlatTurns,
  });
  const rerolled = await runDecisionPipeline({
    host, chatState: cs, globalSettings: gs, runtimeData, probe, type: 'swipe', rng: mulberry32(2), turnHistory,
  });
  assert.ok(rerolled.decision.diceDecision, 'reroll 必须重掷玩家骰');
  assert.ok(rerolled.decision.eventDiceDecision, 'reroll 必须重掷事件骰');
  assert.equal(rerolled.decision.eventDiceDecision.track, 'event');
  assert.equal(
    JSON.stringify({ cursors: cs.phaseCursors, motifs: cs.motifCooldowns, foreshadow: cs.activeForeshadowing, flat: cs.consecutiveFlatTurns }),
    before,
    'Swipe 重掷绝不允许二次推进调度状态',
  );
});
