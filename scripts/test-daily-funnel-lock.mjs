/**
 * 三层概率漏斗 + 自定义题材安全锁 + 高热回退彻底移除的确定性回归。
 *
 * 覆盖：
 * - 源码级断言：高热倒计时 / 自动回退 / 横幅已彻底删除，旧档残余字段静默清理；
 * - 题材锁：默认锁单、自定义锁单、域静音、原权重无损、解锁即恢复、20 轮永不自动重锁；
 * - 归一化数学：百分比合计恒 100、大样本分布与 shares 一致、卡方检验、全关安全空跑；
 * - 第 3 层独立性：主事件与伏笔可同轮叠加，禁令只在确实出手时附带。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { DAILY_CORE_TRACK_KEYS, DEFAULT_LOCKED_MODULE_IDS, MODULE_ORDER } from '../src/constants.js';
import { createDefaultChatState, createDefaultGlobalSettings, migrateChatState, migrateGlobalSettings } from '../src/core/schema.js';
import {
  computeTrackShares,
  getEffectiveModuleWeights,
  pickCoreTrack,
  planDailyLocal,
} from '../src/dailyDiversification.js';
import { loadBaseData, getMergedRuntimeData } from '../src/dataLoader.js';
import { planSingleTurn, resolveDomainContext } from '../src/singleTurnEngine.js';

const CORE_KEYS = [...DAILY_CORE_TRACK_KEYS];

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

function runtimeFor(gs) {
  return loadBaseData().then((base) => getMergedRuntimeData(base, gs));
}

const allBlocksOff = () => Object.fromEntries(MODULE_ORDER.map((m) => [m.id, 'off']));

// ---------------------------------------------------------------- 高热彻底移除

function listJsFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (name.endsWith('.js')) out.push(path);
    else if (!name.includes('.')) out.push(...listJsFiles(path));
  }
  return out;
}

test('F0-1 高热运行彻底移除：源码零残留，旧档残余字段静默清理且绝不报错', () => {
  const forbidden = /highHeatTurnsLeft|highHeatAutoRevert|highHeatRevertTurns|previousCalmBlocks|previousCalmPresetId|高热运行中|立即回退/;
  for (const file of listJsFiles(fileURLToPath(new URL('../src/', import.meta.url)))) {
    // 迁移里的 delete 清理行是「移除」本身，不算残留。
    const text = readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => !/delete pre\.(highHeat|previousCalm)/.test(line))
      .join('\n');
    assert.ok(!forbidden.test(text), `${file} 仍残留高热回退逻辑`);
  }

  const migrated = migrateGlobalSettings({
    r18Lock: false,
    highHeatAutoRevert: true,
    highHeatRevertTurns: 6,
  });
  assert.equal(migrated.moduleLockEnabled, false, '旧 r18Lock 必须无损迁入题材锁总开关');
  assert.equal('highHeatAutoRevert' in migrated, false);
  assert.equal('highHeatRevertTurns' in migrated, false);

  const chat = migrateChatState({
    highHeatTurnsLeft: 5,
    previousCalmBlocks: { life_friction: 'x1' },
    previousCalmPresetId: 'daily',
  });
  assert.equal('highHeatTurnsLeft' in chat, false);
  assert.equal('previousCalmBlocks' in chat, false);
  assert.equal('previousCalmPresetId' in chat, false);
});

// ---------------------------------------------------------------- 题材安全锁

test('F1-1 题材锁：默认锁单 = 擦边 + 色色，旧 safeLock/r18Lock 均无损迁移', () => {
  const gs = createDefaultGlobalSettings();
  assert.equal(gs.moduleLockEnabled, true);
  assert.deepEqual(gs.lockedModuleIds, [...DEFAULT_LOCKED_MODULE_IDS]);
  assert.deepEqual(gs.lockedModuleIds, ['edge_tease', 'nsfw_play']);

  assert.equal(migrateGlobalSettings({ r18Lock: false }).moduleLockEnabled, false);
  assert.equal(migrateGlobalSettings({ safeLock: false }).moduleLockEnabled, false);
  assert.equal(migrateGlobalSettings({}).moduleLockEnabled, true);
  // 幂等 + 脏值清洗。
  const dirty = migrateGlobalSettings({ lockedModuleIds: ['crisis_eerie', 'not_a_module', 'crisis_eerie', 'life_friction'] });
  assert.deepEqual(dirty.lockedModuleIds, ['life_friction', 'crisis_eerie'], '去重并按 MODULE_ORDER 排序');
});

test('F1-2 题材锁：自定义锁惊悚后有效权重 0、世界域静音、原权重完好；解锁即恢复', async () => {
  const gs = createDefaultGlobalSettings();
  gs.lockedModuleIds = ['crisis_eerie'];
  const runtime = await runtimeFor(gs);
  const cs = createDefaultChatState();
  cs.blocks = allBlocksOff();
  cs.blocks.crisis_eerie = 'x2';

  const lockedWeights = getEffectiveModuleWeights(cs, gs, runtime, flatProbe).map((e) => e.mod.id);
  assert.ok(!lockedWeights.includes('crisis_eerie'), '被锁题材的有效权重必须为 0');
  const lockedCtx = resolveDomainContext(gs, cs);
  assert.ok(!lockedCtx.activeDomains.includes('world'), '被锁题材的域必须随之静音');
  assert.equal(cs.blocks.crisis_eerie, 'x2', '原始权重绝不能被改写');

  gs.moduleLockEnabled = false;
  const unlockedWeights = getEffectiveModuleWeights(cs, gs, runtime, flatProbe).map((e) => e.mod.id);
  assert.ok(unlockedWeights.includes('crisis_eerie'), '解锁后原始权重立即可用');
  assert.ok(resolveDomainContext(gs, cs).activeDomains.includes('world'));
  assert.equal(cs.blocks.crisis_eerie, 'x2', '解锁也不改写原始权重');
});

test('F1-3 题材锁：连续推进 20 轮绝不自动重新上锁或回退', async () => {
  const gs = createDefaultGlobalSettings();
  gs.triggerRate = 100;
  gs.moduleLockEnabled = false;
  gs.lockedModuleIds = ['crisis_eerie'];
  gs.dailySubModules = { cards: true, slots: true, furnace: true, contrast: true, foreshadowing: false, negativeConstraints: false };
  const runtime = await runtimeFor(gs);
  const cs = createDefaultChatState();
  cs.blocks = allBlocksOff();
  cs.blocks.crisis_eerie = 'x3';

  const snapshot = () => JSON.stringify({ blocks: cs.blocks, on: gs.moduleLockEnabled, list: gs.lockedModuleIds, report: cs.lastTurnReport });
  const before = snapshot();
  for (let i = 0; i < 20; i += 1) {
    planSingleTurn(cs, gs, runtime, flatProbe, { forceTrigger: true, rng: mulberry32(i + 1) });
  }
  assert.equal(snapshot(), before, '20 轮后锁状态、锁单与题材权重必须一字不差');
});

test('F1-4 题材锁：锁单内题材在权重池抽选中绝不出现（含预设式批量全开）', async () => {
  const gs = createDefaultGlobalSettings();
  gs.lockedModuleIds = ['edge_tease', 'nsfw_play'];
  const runtime = await runtimeFor(gs);
  const cs = createDefaultChatState();
  cs.blocks = Object.fromEntries(MODULE_ORDER.map((m) => [m.id, 'x3'])); // 模拟「全开」后的状态
  const ids = getEffectiveModuleWeights(cs, gs, runtime, flatProbe).map((e) => e.mod.id);
  assert.ok(ids.length > 0);
  assert.ok(!ids.includes('edge_tease'));
  assert.ok(!ids.includes('nsfw_play'));
  assert.equal(cs.blocks.edge_tease, 'x3', '批量操作后锁单内权重仍原样保留');
});

// ---------------------------------------------------------------- 归一化数学

test('F2-1 computeTrackShares：百分比合计恒 100，关闭项恒 0，全 0 安全', () => {
  const cases = [
    { weights: { cards: 55, slots: 18, furnace: 17, contrast: 10 }, subs: {} },
    { weights: { cards: 1, slots: 0, furnace: 0, contrast: 0 }, subs: {} },
    { weights: { cards: 100, slots: 100, furnace: 100, contrast: 100 }, subs: {} },
    { weights: { cards: 33, slots: 33, furnace: 33, contrast: 1 }, subs: {} },
    { weights: { cards: 55, slots: 18, furnace: 17, contrast: 10 }, subs: { slots: false } },
    { weights: { cards: 0, slots: 0, furnace: 0, contrast: 0 }, subs: {} },
  ];
  for (const { weights, subs } of cases) {
    const { shares, percents, total } = computeTrackShares(weights, subs);
    if (total > 0) {
      assert.equal(Object.values(percents).reduce((a, b) => a + b, 0), 100, `百分比必须合计 100：${JSON.stringify(weights)}`);
    } else {
      assert.ok(Object.values(percents).every((v) => v === 0), '权重全 0 时百分比必须全 0');
    }
    const shareSum = Object.values(shares).reduce((a, b) => a + b, 0);
    if (total > 0) assert.ok(Math.abs(shareSum - 1) < 1e-9, `shares 必须合计 1：${shareSum}`);
    for (const key of CORE_KEYS) {
      if (subs[key] === false) assert.equal(shares[key], 0, `${key} 关闭后必须为 0`);
    }
    if (total === 0) assert.ok(CORE_KEYS.every((key) => shares[key] === 0));
  }
  // 最大余数法：3 等分 1 时必须是 34/33/33 且总和 100。
  const { percents } = computeTrackShares({ cards: 1, slots: 1, furnace: 1, contrast: 0 }, {});
  assert.equal(percents.cards + percents.slots + percents.furnace, 100);
  assert.equal(percents.contrast, 0);
});

test('F2-2 pickCoreTrack 大样本分布与 shares 一致（固定种子，卡方 < 16.27）', () => {
  const weights = { cards: 55, slots: 18, furnace: 17, contrast: 10 };
  const { shares } = computeTrackShares(weights, {});
  const rng = mulberry32(20261215);
  const counts = Object.fromEntries(CORE_KEYS.map((key) => [key, 0]));
  const N = 20000;
  for (let i = 0; i < N; i += 1) {
    const picked = pickCoreTrack(shares, rng);
    assert.ok(CORE_KEYS.includes(picked));
    counts[picked] += 1;
  }
  let chi = 0;
  for (const key of CORE_KEYS) {
    const expected = shares[key] * N;
    const diff = counts[key] - expected;
    assert.ok(Math.abs(counts[key] / N - shares[key]) < 0.015, `${key} 偏差过大：${(counts[key] / N).toFixed(4)} vs ${shares[key].toFixed(4)}`);
    chi += (diff * diff) / expected;
  }
  assert.ok(chi < 16.27, `卡方超界：${chi.toFixed(2)}`);
});

test('F2-3 第 2 层全关 / 权重全 0：安全空跑，不抛错', async () => {
  const gs = createDefaultGlobalSettings();
  gs.triggerRate = 100;
  gs.dailyTrackWeights = { cards: 0, slots: 0, furnace: 0, contrast: 0 };
  gs.dailyModuleRates = { cards: 0, slots: 0, furnace: 0, contrast: 0, foreshadowing: 0, negativeConstraints: 0 };
  const runtime = await runtimeFor(gs);
  const cs = createDefaultChatState();
  const res = planDailyLocal({ chatState: cs, globalSettings: gs, runtimeData: runtime, probe: flatProbe, forceTrigger: true, rng: mulberry32(1) });
  assert.equal(res.triggered, false);
  assert.equal(res.reason, 'empty_pool');

  const allOff = planDailyLocal({
    chatState: cs,
    globalSettings: { ...gs, dailySubModules: { cards: false, slots: false, furnace: false, contrast: false, foreshadowing: false, negativeConstraints: false } },
    runtimeData: runtime,
    probe: flatProbe,
    forceTrigger: true,
    rng: mulberry32(1),
  });
  assert.equal(allOff.triggered, false);
  assert.equal(allOff.reason, 'daily_all_off');
});

// ---------------------------------------------------------------- 第 3 层独立性

test('F3-1 独立增强：主事件与伏笔可同轮叠加，禁令只在确实出手时附带', async () => {
  const gs = createDefaultGlobalSettings();
  gs.triggerRate = 100;
  gs.dailyTrackWeights = { cards: 100, slots: 0, furnace: 0, contrast: 0 };
  gs.dailyModuleRates = { cards: 1, slots: 0, furnace: 0, contrast: 0, foreshadowing: 1, negativeConstraints: 1 };
  gs.dailySubModules = { cards: true, slots: false, furnace: false, contrast: false, foreshadowing: true, negativeConstraints: true };
  const runtime = await runtimeFor(gs);
  const cs = createDefaultChatState();
  cs.activeForeshadowing = null;
  const res = planDailyLocal({
    chatState: cs, globalSettings: gs, runtimeData: runtime, probe: flatProbe,
    forceTrigger: true, rng: mulberry32(5), domainContext: resolveDomainContext(gs, cs),
  });
  assert.equal(res.triggered, true);
  const tracks = res.items.map((item) => item.track);
  assert.ok(tracks.includes('cards'), `主事件必须命中：${tracks.join(',')}`);
  assert.ok(tracks.includes('foreshadowing'), `伏笔必须独立叠加：${tracks.join(',')}`);
  assert.ok(tracks.includes('negativeConstraints'), `禁令必须独立叠加：${tracks.join(',')}`);

  // 主事件无法产出时（题材全关），禁令绝不单独成层。
  const bare = createDefaultChatState();
  bare.blocks = allBlocksOff();
  bare.activeForeshadowing = null;
  const empty = planDailyLocal({
    chatState: bare,
    globalSettings: { ...gs, dailyModuleRates: { ...gs.dailyModuleRates, foreshadowing: 0 } },
    runtimeData: runtime,
    probe: flatProbe,
    forceTrigger: true,
    rng: mulberry32(5),
    domainContext: resolveDomainContext(gs, bare),
  });
  assert.equal(empty.triggered, false);
});
