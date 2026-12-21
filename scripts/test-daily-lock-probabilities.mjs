/**
 * 6 项日常玩法独立概率 + 自定义题材安全锁 + 高热回退彻底移除的确定性回归。
 *
 * 覆盖：
 * - 源码级断言：高热倒计时 / 自动回退 / 横幅已彻底删除，旧档残余字段静默清理；
 * - 题材锁：默认锁单、自定义锁单、域静音、原权重无损、解锁即恢复、20 轮永不自动重锁；
 * - 独立概率：总阀 0 全静默、总阀命中后 6 项各自独立掷点（可同轮多轨）、0% 恒不产出、
 *   大样本频率贴合设定值、全关安全空跑；
 * - 禁令只在确实有产出时附带。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { DAILY_TRACKS, DEFAULT_LOCKED_MODULE_IDS, MODULE_ORDER } from '../src/constants.js';
import { createDefaultChatState, createDefaultGlobalSettings, migrateChatState, migrateGlobalSettings } from '../src/core/schema.js';
import { getEffectiveModuleWeights, planDailyLocal } from '../src/dailyDiversification.js';
import { loadBaseData, getMergedRuntimeData } from '../src/dataLoader.js';
import { planSingleTurn, previewNextDailyCue, resolveDomainContext } from '../src/singleTurnEngine.js';

const ALL_KEYS = DAILY_TRACKS.map((track) => track.key);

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

async function runtimeFor(gs) {
  return getMergedRuntimeData(await loadBaseData(), gs);
}

const allBlocksOff = () => Object.fromEntries(MODULE_ORDER.map((m) => [m.id, 'off']));

/** 一次完整的本地日常判定（可指定总阀、6 项概率与种子）。 */
function runOnce({ gs, runtime, cs, seed = 1, forceTrigger = true }) {
  return planDailyLocal({
    chatState: cs,
    globalSettings: gs,
    runtimeData: runtime,
    probe: flatProbe,
    forceTrigger,
    rng: mulberry32(seed),
    domainContext: resolveDomainContext(gs, cs),
  });
}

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

// ---------------------------------------------------------------- 6 项独立概率

test('F2-1 7 项全开全 100%：总阀命中后同轮多轨叠加（绝非 4 选 1）', async () => {
  const gs = createDefaultGlobalSettings();
  gs.triggerRate = 100;
  gs.dailyVectorChance = 100;
  gs.dailyModuleRates = Object.fromEntries(ALL_KEYS.map((key) => [key, 1]));
  gs.dailySubModules = Object.fromEntries(ALL_KEYS.map((key) => [key, true]));
  const runtime = await runtimeFor(gs);
  const cs = createDefaultChatState();
  cs.activeForeshadowing = null;

  for (let i = 0; i < 10; i += 1) {
    const res = runOnce({ gs, runtime, cs, seed: i + 1 });
    assert.equal(res.triggered, true);
    const tracks = res.items.map((item) => item.track);
    assert.equal(tracks.length, ALL_KEYS.length, `第 ${i} 轮应 7 轨齐发：${tracks.join(',')}`);
    assert.deepEqual(new Set(tracks), new Set(ALL_KEYS));
  }
});

test('F2-2 单项 0%：该轨恒不产出；其它轨不受影响', async () => {
  const gs = createDefaultGlobalSettings();
  gs.triggerRate = 100;
  gs.dailyModuleRates = Object.fromEntries(ALL_KEYS.map((key) => [key, 1]));
  gs.dailyModuleRates.furnace = 0;
  gs.dailySubModules = Object.fromEntries(ALL_KEYS.map((key) => [key, true]));
  const runtime = await runtimeFor(gs);
  const cs = createDefaultChatState();
  cs.activeForeshadowing = null;

  for (let i = 0; i < 30; i += 1) {
    const tracks = runOnce({ gs, runtime, cs, seed: i + 1 }).items.map((item) => item.track);
    assert.ok(!tracks.includes('furnace'), '0% 的轨绝不允许产出');
    assert.ok(tracks.includes('cards'), '其它轨不受影响');
  }
});

test('F2-3 总阀 0：本轮日常完全静默；总阀 100：各轨按自身概率触发', async () => {
  const gs = createDefaultGlobalSettings();
  gs.dailyModuleRates = Object.fromEntries(ALL_KEYS.map((key) => [key, 1]));
  gs.dailySubModules = Object.fromEntries(ALL_KEYS.map((key) => [key, true]));
  gs.triggerRate = 0;
  const runtime = await runtimeFor(gs);
  const cs = createDefaultChatState();
  cs.activeForeshadowing = null;

  for (let i = 0; i < 10; i += 1) {
    const res = runOnce({ gs, runtime, cs, seed: i + 1, forceTrigger: false });
    assert.equal(res.triggered, false, '总阀 0 时 6 项均不得触发');
    assert.equal(res.reason, 'rolled_empty');
  }

  gs.triggerRate = 100;
  assert.equal(runOnce({ gs, runtime, cs, seed: 1, forceTrigger: false }).triggered, true, '总阀 100 必须触发');
});

test('F2-4 大样本：单项 50% 的实际出场频率贴合设定（固定种子 ±5pp）', async () => {
  const gs = createDefaultGlobalSettings();
  gs.triggerRate = 100;
  gs.dailyModuleRates = Object.fromEntries(ALL_KEYS.map((key) => [key, 1]));
  gs.dailyModuleRates.slots = 0.5;
  gs.dailySubModules = Object.fromEntries(ALL_KEYS.map((key) => [key, true]));
  const runtime = await runtimeFor(gs);
  const cs = createDefaultChatState();
  cs.activeForeshadowing = null;

  const N = 1200;
  let hits = 0;
  for (let i = 0; i < N; i += 1) {
    if (runOnce({ gs, runtime, cs, seed: i + 1 }).items.some((item) => item.track === 'slots')) hits += 1;
  }
  const freq = hits / N;
  assert.ok(Math.abs(freq - 0.5) < 0.05, `50% 设定实测 ${(freq * 100).toFixed(1)}%`);
});

test('F2-5 6 项全关：安全空跑，不抛错', async () => {
  const gs = createDefaultGlobalSettings();
  gs.triggerRate = 100;
  gs.dailySubModules = Object.fromEntries(ALL_KEYS.map((key) => [key, false]));
  gs.dailyVectorEnabled = false;
  const runtime = await runtimeFor(gs);
  const cs = createDefaultChatState();
  const res = runOnce({ gs, runtime, cs });
  assert.equal(res.triggered, false);
  assert.equal(res.reason, 'daily_all_off');
});

test('F2-6 手抽预览：复用同一套独立判定，多轨结果一并预览', async () => {
  const gs = createDefaultGlobalSettings();
  gs.dailyVectorChance = 100;
  gs.dailyModuleRates = Object.fromEntries(ALL_KEYS.map((key) => [key, 1]));
  gs.dailySubModules = Object.fromEntries(ALL_KEYS.map((key) => [key, true]));
  const runtime = await runtimeFor(gs);
  const cs = createDefaultChatState();
  cs.activeForeshadowing = null;
  const preview = previewNextDailyCue(cs, gs, runtime, { probe: flatProbe, rng: mulberry32(7) });
  assert.ok(preview, '手抽必须有可见结果');
  // 手抽预览按设计不埋新伏笔（noSeeds），其余 5 轨必须齐全。
  assert.deepEqual(
    new Set(preview.items.map((x) => x.track)),
    new Set(ALL_KEYS.filter((key) => key !== 'foreshadowing')),
    `预览必须包含全部可预览命中轨：${preview.items.map((x) => x.track).join(',')}`,
  );
});

test('F2-7 禁令只在确实有产出时附带：无主事件时绝不单独成层', async () => {
  const gs = createDefaultGlobalSettings();
  gs.triggerRate = 100;
  gs.dailyModuleRates = Object.fromEntries(ALL_KEYS.map((key) => [key, 1]));
  gs.dailyModuleRates.foreshadowing = 0;
  // 错频不依赖题材模块，必须一并关掉才能构造「零产出」。
  gs.dailySubModules = { cards: true, slots: true, furnace: true, contrast: false, foreshadowing: true, negativeConstraints: true };
  gs.dailyVectorEnabled = false;
  const runtime = await runtimeFor(gs);
  const cs = createDefaultChatState();
  cs.blocks = allBlocksOff();
  cs.activeForeshadowing = null;
  const res = runOnce({ gs, runtime, cs });
  assert.equal(res.triggered, false, '没有任何其他产出时禁令不得单独成层');
});
