/**
 * v7.1 日常两级极性 / 三档人数门控 / 防劫持引擎验收测试。
 * 覆盖：Schema 迁移默认、极性掷骰比例、空池回退、引擎正负隔离、solo/duo/group 零泄漏、
 * F07 降级、solo 模板槽位投影、负面伏笔三分支、纯甜清理、决策候选上限与锁定、元数据与过滤。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadBaseData, getMergedRuntimeData } from '../src/dataLoader.js';
import {
  createDefaultGlobalSettings,
  createDefaultChatState,
  migrateGlobalSettings,
  migrateChatState,
} from '../src/core/schema.js';
import {
  EXT_KEY,
  MODULE_ORDER,
  normalizeAudienceMode,
  isAudienceAllowed,
  getSoloSafeBankEntries,
  SOLO_MULTI_PERSON_MARKERS,
  FATE_WEAVE_PACK_SCHEMA,
} from '../src/constants.js';
import {
  rollTurnPolarity,
  resolveEffectiveTurnPolarity,
  resolveDailyTurnScope,
  isItemEligibleForTurn,
  getEffectiveModuleWeights,
  fillSlotTemplate,
  resolveLens,
  drawDailyVectorDimension,
  pickForeshadowBranch,
  maturedForeshadow,
  buildDailyBrainCandidates,
} from '../src/dailyDiversification.js';
import { planSingleTurn, previewNextDailyCue } from '../src/singleTurnEngine.js';
import { interpretBrainAnswers } from '../src/engines/pipeline/directorBrain.js';
import { filterDailyDecisionTracks } from '../src/promptComposer.js';
import { createTurnTransactionManager } from '../src/engines/pipeline/turnTransaction.js';
import { getChatState, getGlobalSettings } from '../src/core/store.js';
import { normalizeFateWeavePack } from '../src/core/workshopModel.js';

const BASE = await loadBaseData();
const MODULE_IDS = MODULE_ORDER.map((m) => m.id);
const ALL_RATES = { cards: 1, slots: 1, furnace: 1, contrast: 1, foreshadowing: 1, negativeConstraints: 1 };
const ALL_SUBS = { cards: true, slots: true, furnace: true, contrast: true, foreshadowing: true, negativeConstraints: true };

function rng32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeSettings(over = {}) {
  const gs = createDefaultGlobalSettings();
  gs.enabled = true;
  gs.triggerRate = 100;
  gs.moduleLockEnabled = false;
  gs.dailySelectorMode = 'random';
  gs.dailyNegativeRatio = 50;
  gs.dailyVectorChance = 100;
  gs.dailyModuleRates = { ...ALL_RATES };
  gs.dailySubModules = { ...ALL_SUBS };
  gs.decision = { ...gs.decision, enabled: false };
  gs.workshop = gs.workshop || { packs: [], officialOverrides: { daily: {}, storyArc: {} }, disabledIds: { daily: [], storyArc: [] } };
  Object.assign(gs, over);
  return gs;
}

function makeChat(over = {}) {
  const cs = createDefaultChatState();
  cs.dailyAudienceMode = over.audienceMode || 'duo';
  cs.blocks = Object.fromEntries(MODULE_IDS.map((id) => [id, 'x2']));
  for (const id of over.weightsOff || []) cs.blocks[id] = 'off';
  Object.assign(cs, over);
  return cs;
}

function makeProbe(i = 1, over = {}) {
  return {
    turnCount: i + 8,
    isGroup: false,
    npcCount: null,
    presentNames: null,
    soloScene: false,
    affinityTier: null,
    lastUserIndex: 0,
    lastUserText: '我们继续聊聊吧。',
    lastUserHash: `hash-${i}`,
    ...over,
  };
}

function findModule(runtime, moduleId) {
  return (runtime?.singleTurnPool?.modules || []).find((m) => m && m.id === moduleId);
}

function metaFor(item, runtime) {
  if (!item) return null;
  const pool = runtime?.singleTurnPool || {};
  const slots = runtime?.furnaceAndSlots || {};
  const track = item.track
    || (item.kind === 'vector' ? 'vectors'
      : item.kind === 'slot' || item.kind === 'template' ? 'slots'
        : item.kind === 'furnace' ? 'furnace'
          : item.kind === 'contrast' ? 'contrast'
            : item.kind === 'subtraction' ? 'negativeConstraints'
              : item.foreshadow ? 'foreshadowing' : 'cards');
  if (track === 'cards') {
    const mod = findModule(runtime, item.moduleId);
    const card = (mod?.cards || []).find((c) => c && (c.id === item.cardId || c.cardId === item.cardId));
    return {
      polarity: card?.polarity ?? mod?.polarity,
      audience: card?.audience ?? mod?.audience,
      id: card?.id || item.cardId,
    };
  }
  if (track === 'slots') {
    const tpl = (slots.slotTemplates || []).find((t) => t && t.id === item.cardId);
    return tpl ? { polarity: tpl.polarity, audience: tpl.audience, id: tpl.id } : null;
  }
  if (track === 'furnace') {
    const key = item.furnaceTrack || String(item.cardId || '').replace(/^furnace_/, '');
    const group = slots.furnace?.[key];
    return group ? { polarity: group.polarity, audience: group.audience, id: key } : null;
  }
  if (track === 'contrast') {
    const id = item.contrast?.id || String(item.cardId || '').replace(/^contrast:/, '');
    const f = (pool.contrastFormulas || []).find((x) => x && x.id === id);
    return f ? { polarity: f.polarity, audience: f.audience, id: f.id } : null;
  }
  if (track === 'foreshadowing') {
    const id = item.foreshadow?.id || item.foreshadowPlanted?.id || String(item.cardId || '');
    const seed = (pool.delayedSeeds || []).find((s) => s && s.id === id);
    return seed ? { polarity: seed.polarity, audience: seed.audience, id: seed.id } : null;
  }
  if (track === 'vectors') {
    const id = item.cardId || item.lens?.id;
    const dim = (pool.gravityDimensions || []).find((d) => d && d.id === id);
    return dim ? { polarity: dim.polarity, audience: dim.audience, id: dim.id } : null;
  }
  if (track === 'negativeConstraints') {
    const id = item.subtraction?.id || String(item.cardId || '').replace(/^sub:/, '');
    const c = (pool.negativeConstraints || []).find((x) => x && x.id === id);
    return c ? { polarity: c.polarity, audience: c.audience, id: c.id } : null;
  }
  return null;
}

function allItems(result) {
  return Array.isArray(result?.items) && result.items.length > 0 ? result.items : (result ? [result] : []);
}

function assertNoAudienceLeaks(result, runtime, mode, label) {
  for (const item of allItems(result)) {
    const meta = metaFor(item, runtime);
    assert.ok(meta, `${label}: 无法定位条目元数据 ${item.track}/${item.cardId}`);
    if (meta.audience) {
      assert.ok(isAudienceAllowed(meta.audience, mode),
        `${label}: ${item.track}/${meta.id} (${meta.audience}) 泄漏进 ${mode}`);
    }
  }
}

function assertNoNegativeOnPositive(result, runtime, label) {
  for (const item of allItems(result)) {
    const meta = metaFor(item, runtime);
    assert.ok(meta, `${label}: 无法定位条目元数据 ${item.track}/${item.cardId}`);
    assert.notEqual(meta.polarity, 'negative',
      `${label}: 正面轮出现负面条目 ${item.track}/${meta.id}`);
    if (item.track === 'vectors') {
      assert.ok(!['F17', 'F18'].includes(meta.id), `${label}: 正面轮出现负面镜头 ${meta.id}`);
    }
  }
}

function assertNoPositiveOnNegative(result, runtime, label) {
  for (const item of allItems(result)) {
    const meta = metaFor(item, runtime);
    assert.ok(meta, `${label}: 无法定位条目元数据 ${item.track}/${item.cardId}`);
    const strictTracks = ['cards', 'vectors', 'foreshadowing', 'negativeConstraints'];
    if (strictTracks.includes(item.track) && meta.polarity === 'positive') {
      assert.fail(`${label}: 负面轮出现正面条目 ${item.track}/${meta.id}`);
    }
    if (item.track === 'vectors') {
      assert.ok(!['F06', 'F11', 'F12'].includes(meta.id), `${label}: 负面轮出现正面镜头 ${meta.id}`);
    }
  }
}

function setBlocksByPolarity(cs, runtime, polarity, state) {
  for (const mod of runtime.singleTurnPool.modules || []) {
    if (!mod) continue;
    cs.blocks[mod.id] = mod.polarity === polarity ? state : 'off';
  }
}

// ---------------- 1. Schema 默认值与旧档迁移 ----------------
test('v71-S1: Schema 默认值、负比钳制、旧 soloMode / moduleWeights 迁移', () => {
  const gs = createDefaultGlobalSettings();
  assert.equal(gs.dailyNegativeRatio, 20);
  assert.equal(createDefaultChatState().dailyAudienceMode, 'duo');

  assert.equal(migrateGlobalSettings({ dailyNegativeRatio: 150 }).dailyNegativeRatio, 100);
  assert.equal(migrateGlobalSettings({ dailyNegativeRatio: -8 }).dailyNegativeRatio, 0);
  assert.equal(migrateGlobalSettings({ dailyNegativeRatio: 37.9 }).dailyNegativeRatio, 37);
  assert.equal(migrateGlobalSettings({ dailyNegativeRatio: 'x' }).dailyNegativeRatio, 20);

  assert.equal(migrateChatState({ soloMode: true }).dailyAudienceMode, 'solo');
  assert.equal(migrateChatState({ soloMode: false }).dailyAudienceMode, 'duo');
  assert.equal(migrateChatState({ dailyAudienceMode: 'group' }).dailyAudienceMode, 'group');
  assert.equal(migrateChatState({ dailyAudienceMode: 'bogus' }).dailyAudienceMode, 'duo');

  const old = migrateGlobalSettings({
    moduleWeights: {
      friction_repair: 'x2',
      life_friction: 2,
      edge_tease: 9,
      cm_my_module: 'x3',
      some_removed_id: 'x1',
    },
  });
  assert.equal(old.moduleWeights.friction_repair, undefined);
  assert.equal(old.moduleWeights.life_friction, 'x2');
  assert.equal(old.moduleWeights.cm_my_module, 'x3');
  assert.equal(old.moduleWeights.edge_tease, 'x3', '数字权重截断到 0..3');
  assert.equal(old.moduleWeights.some_removed_id, undefined);
  assert.ok(Object.keys(old.moduleWeights).length > 24, '补齐 31 模块默认项');
});

// ---------------- 2. 三档观众矩阵与条目门控 ----------------
test('v71-S2: 三档 audience 矩阵、默认兜底与 isItemEligibleForTurn', () => {
  assert.equal(normalizeAudienceMode('solo'), 'solo');
  assert.equal(normalizeAudienceMode('group'), 'group');
  assert.equal(normalizeAudienceMode('nope'), 'duo');

  assert.equal(isAudienceAllowed('solo_ok', 'solo'), true);
  assert.equal(isAudienceAllowed('need_duo', 'solo'), false);
  assert.equal(isAudienceAllowed('need_group', 'solo'), false);
  assert.equal(isAudienceAllowed('solo_ok', 'duo'), true);
  assert.equal(isAudienceAllowed('need_duo', 'duo'), true);
  assert.equal(isAudienceAllowed('need_group', 'duo'), false);
  assert.equal(isAudienceAllowed('solo_ok', 'group'), true);
  assert.equal(isAudienceAllowed('need_duo', 'group'), true);
  assert.equal(isAudienceAllowed('need_group', 'group'), true);
  assert.equal(isAudienceAllowed(undefined, 'solo'), false, '缺省 audience 按 need_duo 处理');
  assert.equal(isAudienceAllowed(undefined, 'duo'), true);

  assert.equal(isItemEligibleForTurn({ polarity: 'positive', audience: 'solo_ok' }, { turnPolarity: 'positive', audienceMode: 'solo' }), true);
  assert.equal(isItemEligibleForTurn({ polarity: 'negative', audience: 'solo_ok' }, { turnPolarity: 'positive', audienceMode: 'duo' }), false);
  assert.equal(isItemEligibleForTurn({ polarity: '*', audience: 'need_group' }, { turnPolarity: 'negative', audienceMode: 'duo' }), false);
  assert.equal(isItemEligibleForTurn({ polarity: '*', audience: 'need_group' }, { turnPolarity: 'negative', audienceMode: 'group' }), true);
  assert.equal(isItemEligibleForTurn({ audience: 'solo_ok' }, { turnPolarity: 'negative', audienceMode: 'duo' }), true, '缺省 polarity 视为 *');
  assert.equal(isItemEligibleForTurn(null, { turnPolarity: 'positive', audienceMode: 'duo' }), false);
});

// ---------------- 3. 第一级极性掷骰 ----------------
test('v71-S3: rollTurnPolarity 按负比掷骰且 0/100 强制，1000 次分布稳定', () => {
  assert.equal(rollTurnPolarity({ dailyNegativeRatio: 0 }, () => 0.001), 'positive');
  assert.equal(rollTurnPolarity({ dailyNegativeRatio: 100 }, () => 0.999), 'negative');
  assert.equal(rollTurnPolarity({ dailyNegativeRatio: 20 }, () => 0.199), 'negative');
  assert.equal(rollTurnPolarity({ dailyNegativeRatio: 20 }, () => 0.2), 'positive');

  const rng = rng32(20260701);
  let neg20 = 0;
  let neg70 = 0;
  let neg0 = 0;
  let pos100 = 0;
  for (let i = 0; i < 1000; i += 1) {
    if (rollTurnPolarity({ dailyNegativeRatio: 20 }, rng) === 'negative') neg20 += 1;
    if (rollTurnPolarity({ dailyNegativeRatio: 70 }, rng) === 'negative') neg70 += 1;
    if (rollTurnPolarity({ dailyNegativeRatio: 0 }, rng) === 'negative') neg0 += 1;
    if (rollTurnPolarity({ dailyNegativeRatio: 100 }, rng) === 'positive') pos100 += 1;
  }
  assert.ok(neg20 >= 150 && neg20 <= 250, `20% 负比应落在 15-25%（实际 ${neg20}）`);
  assert.ok(neg70 >= 650 && neg70 <= 750, `70% 负比应落在 65-75%（实际 ${neg70}）`);
  assert.equal(neg0, 0);
  assert.equal(pos100, 0);
});

// ---------------- 4. 空池回退与统一作用域 ----------------
test('v71-S4: 空池回退、双空 null、纯甜不回退、scope 统一请求/生效极性', () => {
  const runtime = getMergedRuntimeData(BASE, makeSettings());
  const gs50 = makeSettings({ dailyNegativeRatio: 50 });

  const negOnlyChat = makeChat({ dailyAudienceMode: 'duo' });
  setBlocksByPolarity(negOnlyChat, runtime, 'negative', 'x2');
  const fallbackToNeg = resolveEffectiveTurnPolarity({
    chatState: negOnlyChat, globalSettings: gs50, runtimeData: runtime, probe: makeProbe(1),
    audienceMode: 'duo', turnPolarity: 'positive', rng: rng32(1),
  });
  assert.equal(fallbackToNeg, 'negative', '正向池为空时 100% 回退负向');

  const posOnlyChat = makeChat({ dailyAudienceMode: 'duo' });
  setBlocksByPolarity(posOnlyChat, runtime, 'positive', 'x2');
  const fallbackToPos = resolveEffectiveTurnPolarity({
    chatState: posOnlyChat, globalSettings: gs50, runtimeData: runtime, probe: makeProbe(2),
    audienceMode: 'duo', turnPolarity: 'negative', rng: rng32(2),
  });
  assert.equal(fallbackToPos, 'positive', '负向池为空时回退正向');

  const allOff = makeChat({ dailyAudienceMode: 'duo', weightsOff: MODULE_IDS });
  const bothEmpty = resolveEffectiveTurnPolarity({
    chatState: allOff, globalSettings: gs50, runtimeData: runtime, probe: makeProbe(3),
    audienceMode: 'duo', turnPolarity: 'positive', rng: rng32(3),
  });
  assert.equal(bothEmpty, null, '双侧皆空返回 null 供安全跳过');

  const pureSweetNoFallback = resolveEffectiveTurnPolarity({
    chatState: negOnlyChat, globalSettings: makeSettings({ dailyNegativeRatio: 0 }), runtimeData: runtime,
    probe: makeProbe(4), audienceMode: 'duo', turnPolarity: 'negative', rng: rng32(4),
  });
  assert.equal(pureSweetNoFallback, null, 'ratio=0 绝不允许回退到负面');

  const pureSweetChat = makeChat({ dailyAudienceMode: 'duo' });
  const sweep = resolveDailyTurnScope({
    chatState: pureSweetChat, globalSettings: makeSettings({ dailyNegativeRatio: 0 }), runtimeData: runtime,
    probe: makeProbe(5), audienceMode: 'solo', turnPolarity: 'negative', rng: () => 0.99,
  });
  assert.equal(sweep.negativeRatio, 0);
  assert.equal(sweep.requestedPolarity, 'positive');
  assert.equal(sweep.audienceMode, 'solo');
  assert.equal(sweep.effectivePolarity, 'positive', '纯甜正向池存在时固定正向');

  const earned = resolveDailyTurnScope({
    chatState: makeChat({ dailyAudienceMode: 'duo' }), globalSettings: gs50, runtimeData: runtime,
    probe: makeProbe(6), audienceMode: 'duo', turnPolarity: 'negative', rng: () => 0.99,
  });
  assert.equal(earned.requestedPolarity, 'negative', '外部锁定的极性不得被 20% 掷骰改写');
  assert.equal(earned.effectivePolarity, 'negative');
});

// ---------------- 5. 引擎正负隔离与比例 ----------------
test('v71-E1: 200 轮引擎正负完全不混轨，锁定极性始终生效', () => {
  const gs = makeSettings({ dailyNegativeRatio: 50 });
  const runtime = getMergedRuntimeData(BASE, gs);
  const cs = makeChat({ dailyAudienceMode: 'duo' });
  let pos = 0;
  let neg = 0;
  for (let i = 0; i < 200; i += 1) {
    const r = planSingleTurn(cs, gs, runtime, makeProbe(i + 1), {
      forceTrigger: true, rng: rng32(1000 + i), audienceMode: 'duo',
    });
    if (!r?.triggered) continue;
    if (r.turnPolarity === 'negative') {
      neg += 1;
      assertNoPositiveOnNegative(r, runtime, `E1-#${i}`);
    } else {
      assert.equal(r.turnPolarity, 'positive', `E1-#${i}: 极性只允许 positive/negative`);
      pos += 1;
      assertNoNegativeOnPositive(r, runtime, `E1-#${i}`);
    }
    assertNoAudienceLeaks(r, runtime, 'duo', `E1-#${i}`);
  }
  assert.ok(pos >= 60, `200 轮 50% 应出现足量正面轮（实际 ${pos}）`);
  assert.ok(neg >= 40, `200 轮 50% 应出现足量负面轮（实际 ${neg}）`);
  assert.ok(pos / (pos + neg) >= 0.4 && pos / (pos + neg) <= 0.65, `50% 左右分布应稳定（实际正 ${pos}/负 ${neg}）`);

  for (let i = 0; i < 40; i += 1) {
    const forcedNeg = planSingleTurn(cs, gs, runtime, makeProbe(300 + i), {
      forceTrigger: true, turnPolarity: 'negative', audienceMode: 'duo', rng: rng32(5000 + i),
    });
    assert.ok(forcedNeg?.triggered, '锁定负向应可产出');
    assert.equal(forcedNeg.turnPolarity, 'negative');
    assertNoPositiveOnNegative(forcedNeg, runtime, `E1-negative-${i}`);

    const forcedPos = planSingleTurn(cs, gs, runtime, makeProbe(400 + i), {
      forceTrigger: true, turnPolarity: 'positive', audienceMode: 'duo', rng: rng32(6000 + i),
    });
    assert.ok(forcedPos?.triggered, '锁定正向应可产出');
    assert.equal(forcedPos.turnPolarity, 'positive');
    assertNoNegativeOnPositive(forcedPos, runtime, `E1-positive-${i}`);
  }
});

// ---------------- 6. 三档 audience 引擎零泄漏 + F07 ----------------
test('v71-E2: solo / duo / group 引擎抽选零泄漏，F07 只在 group 出现并可降级 F01', () => {
  const gs = makeSettings({ dailyNegativeRatio: 20 });
  const runtime = getMergedRuntimeData(BASE, gs);
  for (const mode of ['solo', 'duo', 'group']) {
    const cs = makeChat({ dailyAudienceMode: mode });
    let triggered = 0;
    for (let i = 0; i < 80; i += 1) {
      const r = planSingleTurn(cs, gs, runtime, makeProbe(i + 1, { isGroup: mode === 'group' }), {
        forceTrigger: true, audienceMode: mode, rng: rng32(9000 + i),
      });
      if (!r?.triggered) continue;
      triggered += 1;
      assertNoAudienceLeaks(r, runtime, mode, `E2-${mode}-#${i}`);
      if (mode !== 'group') {
        for (const item of allItems(r)) {
          if (item.track === 'vectors') assert.notEqual(item.cardId, 'F07', '非群像不得出现 F07');
        }
      }
    }
    assert.ok(triggered >= 60, `${mode}: 应稳定触发（实际 ${triggered}/80）`);
  }

  const soloChat = makeChat({ dailyAudienceMode: 'solo' });
  for (let i = 0; i < 30; i += 1) {
    const dim = drawDailyVectorDimension({ runtimeData: runtime, chatState: soloChat, rng: rng32(30 + i), turnPolarity: 'positive', audienceMode: 'solo' });
    assert.ok(dim && dim.id !== 'F07', `solo 向量抽选不得返回 F07（实际 ${dim?.id}）`);
  }
  const f07 = (runtime.singleTurnPool.gravityDimensions || []).find((d) => d.id === 'F07');
  assert.ok(f07, '官方 F07 维度存在');
  assert.equal(f07.audience, 'need_group');
  const onlyF07 = { singleTurnPool: { gravityDimensions: [f07] } };
  assert.equal(drawDailyVectorDimension({ runtimeData: onlyF07, chatState: { recentDailyVectorIds: [] }, turnPolarity: '*', audienceMode: 'solo', rng: () => 0 }), null);
  assert.equal(drawDailyVectorDimension({ runtimeData: onlyF07, chatState: { recentDailyVectorIds: [] }, turnPolarity: '*', audienceMode: 'duo', rng: () => 0 }), null);
  assert.equal(drawDailyVectorDimension({ runtimeData: onlyF07, chatState: { recentDailyVectorIds: [] }, turnPolarity: '*', audienceMode: 'group', rng: () => 0 })?.id, 'F07');
  for (let i = 0; i < 30; i += 1) {
    const lens = resolveLens('life_friction', runtime, rng32(77 + i), { turnPolarity: 'positive', audienceMode: 'solo' });
    assert.ok(lens && lens.id !== 'F07', `solo lens 不得为 F07（实际 ${lens?.id}）`);
  }
});

// ---------------- 7. solo 模板词表投影 ----------------
test('v71-E3: solo 模板槽位过滤多人字眼，duo 保留原文', () => {
  const runtime = {
    furnaceAndSlots: {
      slotTemplates: [{
        id: 'tpl_test_solo', tier: 'general', audience: 'solo_ok', polarity: 'positive',
        domains: ['*'], allowSolo: true, template: '{{slot:测试库}}',
      }],
      slotBanks: {
        测试库: [
          `同伴忽然凑近，${SOLO_MULTI_PERSON_MARKERS[0]}同时看向你`,
          '独自把杯沿擦了一遍',
        ],
      },
    },
  };
  const mod = { id: 'test_mod' };
  const solo = fillSlotTemplate(mod, runtime, () => 0, null, { audienceMode: 'solo', turnPolarity: 'positive' });
  assert.ok(solo, 'solo 模板仍可选');
  assert.equal(solo.text, '独自把杯沿擦了一遍');
  const duo = fillSlotTemplate(mod, runtime, () => 0, null, { audienceMode: 'duo', turnPolarity: 'positive' });
  assert.ok(duo.text.includes('同伴'), 'duo 保留原词表条目');
  assert.deepEqual(getSoloSafeBankEntries(runtime.furnaceAndSlots.slotBanks['测试库']), ['独自把杯沿擦了一遍']);
  assert.ok(SOLO_MULTI_PERSON_MARKERS.includes('同伴'));
});

// ---------------- 8. 负面伏笔三分支与受众 ----------------
test('v71-E4: 负面伏笔只走三档负向分支，正轮不回收、受众过滤正确', () => {
  const runtime = getMergedRuntimeData(BASE, makeSettings());
  const seed25 = runtime.singleTurnPool.delayedSeeds.find((s) => s.id === 'seed_25');
  const seed01 = runtime.singleTurnPool.delayedSeeds.find((s) => s.id === 'seed_01');
  assert.equal(seed25.polarity, 'negative');
  assert.equal(seed25.audience, 'need_duo');
  assert.ok(seed25.branches && Object.keys(seed25.branches).length >= 3);
  for (const mood of ['温情', '搞怪', '悬疑', '严肃', '暧昧', '轻松', '走心', '擦边', '色色', '']) {
    assert.ok(['ferment', 'stalemate', 'erupt'].includes(pickForeshadowBranch(seed25, mood)), `负面伏笔不得回落暖向分支：${mood}`);
    assert.ok(['warm', 'comedic', 'suspense'].includes(pickForeshadowBranch(seed01, mood)), `正面伏笔保持原三支：${mood}`);
  }

  const chatNeg = { activeForeshadowing: { id: 'seed_25', turnsLeft: 0 }, lastMood: '温情' };
  assert.equal(maturedForeshadow({ chatState: chatNeg, runtimeData: runtime, turnPolarity: 'positive', audienceMode: 'duo' }), null, '正轮到期负面伏笔不得回收');
  assert.equal(maturedForeshadow({ chatState: chatNeg, runtimeData: runtime, turnPolarity: 'negative', audienceMode: 'solo' }), null, 'solo 不得回收 need_duo 负面伏笔');
  const matured = maturedForeshadow({ chatState: chatNeg, runtimeData: runtime, turnPolarity: 'negative', audienceMode: 'duo' });
  assert.ok(matured, 'duo 负轮应回收');
  assert.ok(['ferment', 'stalemate', 'erupt'].includes(matured.foreshadow.branch));
  assert.ok(matured.cueText && matured.cueText.length > 0);

  const seed26 = runtime.singleTurnPool.delayedSeeds.find((s) => s.id === 'seed_26');
  assert.equal(seed26.audience, 'need_group');
  const chatGroupSeed = { activeForeshadowing: { id: 'seed_26', turnsLeft: 0 }, lastMood: '悬疑' };
  assert.equal(maturedForeshadow({ chatState: chatGroupSeed, runtimeData: runtime, turnPolarity: 'negative', audienceMode: 'duo' }), null);
  const maturedGroup = maturedForeshadow({ chatState: chatGroupSeed, runtimeData: runtime, turnPolarity: 'negative', audienceMode: 'group' });
  assert.ok(maturedGroup);
  assert.ok(['ferment', 'stalemate', 'erupt'].includes(maturedGroup.foreshadow.branch));
});

// ---------------- 9. 纯甜局 + 事务内负面伏笔清理 ----------------
test('v71-E5: ratio=0 纯甜局零负面产出，提交时静默清理在途负面伏笔', async () => {
  const gs = makeSettings({ dailyNegativeRatio: 0 });
  const runtime = getMergedRuntimeData(BASE, gs);
  const cs = makeChat({ dailyAudienceMode: 'duo' });
  let triggered = 0;
  let cards = 0;
  for (let i = 0; i < 120; i += 1) {
    const r = planSingleTurn(cs, gs, runtime, makeProbe(i + 1), {
      forceTrigger: true, rng: rng32(12000 + i), audienceMode: 'duo', turnPolarity: 'negative',
    });
    if (!r?.triggered) continue;
    triggered += 1;
    assert.equal(r.turnPolarity, 'positive', '纯甜局请求负向也必须落回正向');
    assertNoNegativeOnPositive(r, runtime, `E5-#${i}`);
    for (const item of allItems(r)) {
      if (item.track === 'cards') cards += 1;
      if (item.track === 'negativeConstraints') {
        const meta = metaFor(item, runtime);
        assert.notEqual(meta?.polarity, 'negative');
      }
    }
  }
  assert.ok(triggered >= 90, `纯甜局应稳定触发（实际 ${triggered}/120）`);
  assert.ok(cards > 0, '纯甜局仍应有正面故事卡');

  const makeHost = (ratio) => {
    const settings = makeSettings({ dailyNegativeRatio: ratio });
    const chatState = makeChat({ dailyAudienceMode: 'duo' });
    chatState.activeForeshadowing = { id: 'seed_25', turnsLeft: 1, plantedTurn: 1 };
    const host = {
      chat: [
        { is_user: true, is_system: false, mes: '你好', swipes: ['你好'], swipe_id: 0 },
        { is_user: false, is_system: false, mes: '回复', swipes: ['回复'], swipe_id: 0 },
      ],
      extensionSettings: { [EXT_KEY]: settings },
      chatMetadata: { [EXT_KEY]: chatState },
      saveSettingsDebounced() {},
      saveMetadata() {},
      getContext() { return { chatId: `test-${ratio}` }; },
    };
    return { host, chatState, settings };
  };
  const pure = makeHost(0);
  const mgr0 = createTurnTransactionManager({
    host: pure.host,
    getRuntimeData: async () => runtime,
    getGlobalSettings: () => getGlobalSettings(pure.host),
  });
  mgr0.prepare({ decision: { singleDecision: { triggered: false } }, report: null, cueText: '', dailyActive: false }, { userHash: 'u1' });
  const commit0 = await mgr0.commit(1);
  assert.equal(commit0.committed, true);
  assert.equal(getChatState(pure.host).activeForeshadowing, null, 'ratio=0 提交时必须清空在途负面伏笔');

  const mild = makeHost(20);
  const mgr20 = createTurnTransactionManager({
    host: mild.host,
    getRuntimeData: async () => runtime,
    getGlobalSettings: () => getGlobalSettings(mild.host),
  });
  mgr20.prepare({ decision: { singleDecision: { triggered: false } }, report: null, cueText: '', dailyActive: false }, { userHash: 'u2' });
  const commit20 = await mgr20.commit(1);
  assert.equal(commit20.committed, true);
  assert.ok(getChatState(mild.host).activeForeshadowing, 'ratio>0 时不得误清正常负面伏笔');
  assert.equal(getChatState(mild.host).activeForeshadowing.id, 'seed_25');
});

// ---------------- 10. 决策候选锁定 / 上限 60 ----------------
test('v71-B1: buildDailyBrainCandidates 锁定单极性、受众，候选硬上限 60', () => {
  const gs = makeSettings({ dailyNegativeRatio: 50 });
  const runtime = getMergedRuntimeData(BASE, gs);
  const negEntries = buildDailyBrainCandidates({
    chatState: makeChat({ dailyAudienceMode: 'solo' }), globalSettings: gs, runtimeData: runtime, probe: makeProbe(1),
    rng: rng32(501), maxCandidates: 80, turnPolarity: 'negative', audienceMode: 'solo',
  });
  assert.ok(negEntries.length > 0 && negEntries.length <= 60, `候选数应 1..60（实际 ${negEntries.length}）`);
  for (const entry of negEntries) {
    const track = entry.track === 'card' ? 'cards' : entry.track === 'slot' ? 'slots' : entry.track;
    const meta = metaFor({ ...entry.decision, track }, runtime);
    assert.ok(meta, `候选项元数据缺失：${entry.track}/${entry.decision?.cardId}`);
    assert.ok(isAudienceAllowed(meta.audience, 'solo'), `solo 候选泄漏 ${entry.track}/${meta.id} (${meta.audience})`);
    assert.notEqual(meta.polarity, 'positive', `负向锁定候选混入正极性 ${entry.track}/${meta.id}`);
  }

  const posEntries = buildDailyBrainCandidates({
    chatState: makeChat({ dailyAudienceMode: 'duo' }), globalSettings: gs, runtimeData: runtime,
    probe: makeProbe(2), rng: rng32(502), maxCandidates: 80, turnPolarity: 'positive', audienceMode: 'duo',
  });
  assert.ok(posEntries.length > 0 && posEntries.length <= 60);
  for (const entry of posEntries) {
    const track = entry.track === 'card' ? 'cards' : entry.track === 'slot' ? 'slots' : entry.track;
    const meta = metaFor({ ...entry.decision, track }, runtime);
    assert.ok(meta);
    assert.notEqual(meta.polarity, 'negative', `正向锁定候选混入负极性 ${entry.track}/${meta.id}`);
    assert.ok(isAudienceAllowed(meta.audience, 'duo'));
  }

  const baseMod = runtime.singleTurnPool.modules.find((m) => m.polarity === 'positive' && m.cards?.length);
  assert.ok(baseMod);
  const mods = Array.from({ length: 70 }, (_, i) => ({
    ...baseMod,
    id: `xm_${i}`,
    name: `自定义${i}`,
    polarity: 'positive',
    audience: 'solo_ok',
    cards: [{
      ...baseMod.cards[0],
      id: `xm_${i}_c0`, cardId: `xm_${i}_c0`, moduleId: `xm_${i}`,
      polarity: 'positive', audience: 'solo_ok', level: 'L1', title: `自定义卡${i}`,
    }],
  }));
  const syntheticRuntime = { singleTurnPool: { ...runtime.singleTurnPool, modules: mods } };
  const syntheticGs = makeSettings({
    dailyNegativeRatio: 0,
    dailyModuleRates: { cards: 1, slots: 0, furnace: 0, contrast: 0, foreshadowing: 0, negativeConstraints: 0 },
    dailySubModules: { cards: true, slots: false, furnace: false, contrast: false, foreshadowing: false, negativeConstraints: false },
  });
  const syntheticCs = createDefaultChatState();
  syntheticCs.dailyAudienceMode = 'solo';
  syntheticCs.blocks = Object.fromEntries(mods.map((m) => [m.id, 'x2']));
  const capped = buildDailyBrainCandidates({
    chatState: syntheticCs, globalSettings: syntheticGs, runtimeData: syntheticRuntime,
    probe: makeProbe(3), rng: () => 0.3, maxCandidates: 200, turnPolarity: 'positive',
    audienceMode: 'solo', allowedTracks: ['cards'],
  });
  assert.equal(capped.length, 60, '70 模块候选必须封顶 60');
  assert.equal(new Set(capped.map((e) => e.decision.cardId)).size, 60, '候选应去重');
});

// ---------------- 11. 报告/预抽元数据与 filter ----------------
test('v71-B2: 决策脑 / previewNextDailyCue 报告极性受众，过滤会重建领衔字段', () => {
  const gs = makeSettings({ dailyNegativeRatio: 50 });
  const runtime = getMergedRuntimeData(BASE, gs);
  const cs = makeChat({ dailyAudienceMode: 'duo' });
  const entries = buildDailyBrainCandidates({
    chatState: cs, globalSettings: gs, runtimeData: runtime, probe: makeProbe(1),
    rng: rng32(515), maxCandidates: 60, turnPolarity: 'negative', audienceMode: 'duo',
  });
  assert.ok(entries.length > 0);
  const zones = {
    rates: { cards: 1 },
    daily: {
      silenceQid: 'silence',
      entries: entries.map((e, i) => ({ ...e, qid: `q${i}` })),
    },
    diagnosis: { items: [] },
    polarity: 'negative',
    audienceMode: 'duo',
    valveMode: 'open',
  };
  const answers = { silence: { noul: 0.05 } };
  for (let i = 0; i < entries.length; i += 1) answers[`q${i}`] = { noul: 0.9 };
  const brain = interpretBrainAnswers({ answers, zones, force: true, runtimeData: runtime });
  assert.ok(brain.singleDecision, '决策脑应产出一项');
  assert.equal(brain.singleDecision.turnPolarity, 'negative');
  assert.equal(brain.singleDecision.audienceMode, 'duo');
  assert.equal(brain.xray.polarity, 'negative');
  assert.equal(brain.xray.audienceMode, 'duo');

  const sweetGs = makeSettings({ dailyNegativeRatio: 0 });
  const sweetRuntime = getMergedRuntimeData(BASE, sweetGs);
  const previewSweet = previewNextDailyCue(makeChat({ dailyAudienceMode: 'solo' }), sweetGs, sweetRuntime, {
    rng: rng32(33), probe: makeProbe(2, { isGroup: false }),
  });
  assert.ok(previewSweet, '预抽应返回');
  assert.equal(previewSweet.turnPolarity, 'positive');
  assert.equal(previewSweet.audienceMode, 'solo');
  assertNoAudienceLeaks(previewSweet, sweetRuntime, 'solo', 'preview-sweet');
  assertNoNegativeOnPositive(previewSweet, sweetRuntime, 'preview-sweet');

  const darkGs = makeSettings({ dailyNegativeRatio: 100 });
  const darkRuntime = getMergedRuntimeData(BASE, darkGs);
  const previewDark = previewNextDailyCue(makeChat({ dailyAudienceMode: 'duo' }), darkGs, darkRuntime, {
    rng: rng32(34), probe: makeProbe(3),
  });
  assert.ok(previewDark, '负比 100 预抽应返回');
  assert.equal(previewDark.turnPolarity, 'negative');
  assert.equal(previewDark.audienceMode, 'duo');
  assertNoPositiveOnNegative(previewDark, darkRuntime, 'preview-dark');
  assertNoAudienceLeaks(previewDark, darkRuntime, 'duo', 'preview-dark');

  const cardItem = {
    triggered: true, track: 'cards', kind: 'card', moduleId: 'edge_tease', cardId: 'edge_tease_18',
    title: '旧卡', text: '旧卡文本', level: 'L1', cueText: '旧卡文本',
  };
  const vectorItem = {
    triggered: true, track: 'vectors', kind: 'vector', moduleId: 'narrative_lens', cardId: 'F06',
    title: '镜头', text: '正向镜头文本', level: 'L1', cueText: '正向镜头文本',
  };
  const decision = {
    triggered: true, kind: 'card', items: [cardItem, vectorItem], moduleId: 'edge_tease',
    cardId: 'edge_tease_18', title: '旧卡', cueText: '旧卡文本',
  };
  const filteredGs = makeSettings({ dailyNegativeRatio: 50 });
  filteredGs.dailySubModules.cards = false;
  const scope = { turnPolarity: 'positive', audienceMode: 'duo', negativeRatio: 50, runtimeData: runtime };
  const filtered = filterDailyDecisionTracks(decision, filteredGs, scope);
  assert.ok(filtered);
  assert.equal(filtered.items.length, 1);
  assert.equal(filtered.kind, 'vector', '必须按剩余项重建 kind');
  assert.equal(filtered.cardId, 'F06', '必须按剩余项重建 cardId');
  assert.equal(filtered.moduleId, 'narrative_lens');

  const negativeOnly = {
    triggered: true, kind: 'vector', items: [{ ...vectorItem, cardId: 'F17', title: '负向镜头', cueText: '负向镜头文本' }],
  };
  assert.equal(filterDailyDecisionTracks(negativeOnly, makeSettings({ dailyNegativeRatio: 50 }), scope), null);
  const pureSweetScope = { ...scope, negativeRatio: 0 };
  assert.equal(filterDailyDecisionTracks(negativeOnly, makeSettings({ dailyNegativeRatio: 0 }), pureSweetScope), null, '纯甜局不得放过旧锁负面项');
});

// ---------------- 12. 旧 FateWeavePack v1 兼容 ----------------
test('v71-C1: 旧自建包缺 polarity/audience 时按默认值合并且可被 duo 引擎抽到', () => {
  const gs = makeSettings({ dailyNegativeRatio: 50 });
  gs.workshop = {
    ...gs.workshop,
    packs: [normalizeFateWeavePack({
      schema: FATE_WEAVE_PACK_SCHEMA,
      packId: 'legacy_zone_pack',
      name: '旧包',
      enabled: true,
      daily: {
        customModules: [{ id: 'cm_legacy_zone', name: '旧城区', icon: '🏙️', domains: ['life'], description: '旧包模块' }],
        cards: [{ id: 'cm_legacy_zone_01', moduleId: 'cm_legacy_zone', title: '旧街口', text: '旧街口的风吹过空告示牌。', level: 'L1' }],
        vectors: [{ id: 'F99', name: '旧镜头', weight: 2, guide: '让旧街景成为叙述背景。' }],
        foreshadowings: [{ id: 'seed_legacy_01', name: '旧告示', minDelay: 1, maxDelay: 2, stage1: '告示牌缺了一角。', stage2: '缺角下压着旧照片。', branches: { warm: '阿婆把告示抚平。' }, domains: ['life'] }],
        contrasts: [{ id: 'dis_legacy_01', title: '旧街对撞', container: '静默街口', payload: '突然响起的旧车铃', cue: '让旧车铃打断沉默。', domains: ['life'] }],
        furnaces: [{ id: 'legacy_zone', name: '旧街熔炉', action: ['走过', '停步'], image: ['路灯', '梧桐'], domains: ['life'] }],
      },
    }, 1)],
  };
  const runtime = getMergedRuntimeData(BASE, gs);
  const customMod = runtime.singleTurnPool.modules.find((m) => m.id === 'cm_legacy_zone');
  const customCard = customMod?.cards?.find((c) => c.id === 'cm_legacy_zone_01');
  assert.ok(customMod && customCard, '旧包模块与卡应合并');
  assert.equal(customMod.polarity, 'positive', '旧模块默认 positive');
  assert.equal(customMod.audience, 'need_duo', '旧模块默认 need_duo');
  assert.equal(customCard.polarity, '*', '旧卡默认 *');
  assert.equal(customCard.audience, 'need_duo', '旧卡默认 need_duo');
  assert.equal(runtime.singleTurnPool.gravityDimensions.find((d) => d.id === 'F99')?.polarity, '*');
  assert.equal(runtime.singleTurnPool.gravityDimensions.find((d) => d.id === 'F99')?.audience, 'need_duo');
  assert.equal(runtime.singleTurnPool.delayedSeeds.find((d) => d.id === 'seed_legacy_01')?.audience, 'need_duo');
  assert.equal(runtime.singleTurnPool.contrastFormulas.find((d) => d.id === 'dis_legacy_01')?.audience, 'need_duo');

  const soloChat = makeChat({ dailyAudienceMode: 'solo' });
  soloChat.blocks = Object.fromEntries(MODULE_ORDER.map((id) => [id, 'off']));
  soloChat.blocks.cm_legacy_zone = 'x2';
  const duoChat = makeChat({ dailyAudienceMode: 'duo' });
  duoChat.blocks = Object.fromEntries(MODULE_ORDER.map((id) => [id, 'off']));
  duoChat.blocks.cm_legacy_zone = 'x2';
  const filters = { turnPolarity: 'positive', audienceMode: 'solo' };
  assert.equal(getEffectiveModuleWeights(soloChat, gs, runtime, makeProbe(1), filters).length, 0, 'solo 不应选到 need_duo 旧模块');
  const duoWeights = getEffectiveModuleWeights(duoChat, gs, runtime, makeProbe(2), { ...filters, audienceMode: 'duo' });
  assert.ok(duoWeights.some((e) => e.mod.id === 'cm_legacy_zone'), 'duo 应选到旧包模块');

  const cardOnlyGs = makeSettings({
    dailyNegativeRatio: 50,
    dailyModuleRates: { cards: 1, slots: 0, furnace: 0, contrast: 0, foreshadowing: 0, negativeConstraints: 0 },
    dailySubModules: { cards: true, slots: false, furnace: false, contrast: false, foreshadowing: false, negativeConstraints: false },
  });
  let found = false;
  for (let i = 0; i < 20 && !found; i += 1) {
    const r = planSingleTurn(duoChat, cardOnlyGs, runtime, makeProbe(50 + i), {
      forceTrigger: true, turnPolarity: 'positive', audienceMode: 'duo', rng: rng32(700 + i),
    });
    if (r?.triggered && r.items?.some((it) => it.track === 'cards' && it.moduleId === 'cm_legacy_zone')) found = true;
  }
  assert.ok(found, '旧自建包卡应能在 duo 模式被真实抽中');
});
