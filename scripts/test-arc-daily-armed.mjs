/**
 * 日常挂起闭环 + 故事链自由节数 + 幕间休整回归。
 * 所有随机性注入固定 seed 的 mulberry32，断言 100% 可复现。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { clearDataCache, getMergedRuntimeData, loadBaseData } from '../src/dataLoader.js';
import { createLifecycleController } from '../src/lifecycle.js';
import { getChatState, getGlobalSettings } from '../src/storage.js';
import { previewNextDailyCue } from '../src/singleTurnEngine.js';
import { capMetadataObject, migrateChatState, migrateGlobalSettings } from '../src/core/schema.js';
import { invalidateChatStateCache } from '../src/core/store.js';
import { formatArcCapsule, resolveManualRollMode } from '../src/scheduling.js';
import {
  advanceArcNode,
  buildScaledArcSkeleton,
  planBeatLayout,
  reconcileSpineDraft,
  resolveActNodeCount,
} from '../src/storyArcEngine.js';
import { buildJudgePrompt } from '../src/engines/arc/arcPrompts.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createMockHost({ chat = [{ is_user: true, mes: '我们先从门口开始看。' }] } = {}) {
  const prompts = {};
  return {
    chat,
    chatId: 'chat-A',
    chatMetadata: {},
    extensionSettings: {},
    extensionPrompts: prompts,
    extension_prompt_types: { IN_CHAT: 1 },
    groupId: null,
    groups: [],
    characters: [{ name: 'Alice', description: '安静敏锐的同行者', personality: '克制而温柔' }],
    characterId: 0,
    setExtensionPrompt(key, val) { prompts[key] = val; },
    saveSettingsDebounced() {},
    saveMetadata() {},
  };
}

async function setup() {
  clearDataCache();
  const base = await loadBaseData();
  const host = createMockHost();
  const gs = getGlobalSettings(host);
  gs.triggerRate = 100;
  const runtimeData = getMergedRuntimeData(base, gs);
  const lifecycle = createLifecycleController({ host, getRuntimeData: () => Promise.resolve(runtimeData) });
  return { base, host, gs, lifecycle, runtimeData, chatState: getChatState(host) };
}

const flatProbe = {
  turnCount: 4, isGroup: false, npcCount: null, affinityTier: null,
  lastUserIndex: -1, lastUserText: '', lastUserHash: '',
};

// ---------------------------------------------------------------- 日常挂起

test('D1 previewNextDailyCue：零副作用，excludeCardId 保证必换新卡', async () => {
  const { gs, runtimeData, chatState } = await setup();
  const snapshot = () => JSON.stringify({
    cursors: chatState.phaseCursors,
    motifs: chatState.motifCooldowns,
    history: chatState.history,
    report: chatState.lastTurnReport,
    bags: chatState.shuffleBags,
    staged: chatState.stagedRoll,
    seeds: chatState.activeSeeds,
    mood: chatState.lastMood,
    flat: chatState.consecutiveFlatTurns,
  });
  const before = snapshot();

  const first = previewNextDailyCue(chatState, gs, runtimeData, { probe: flatProbe, rng: mulberry32(7) });
  const sameSeedNoExclude = previewNextDailyCue(chatState, gs, runtimeData, { probe: flatProbe, rng: mulberry32(7) });
  const excluded = previewNextDailyCue(chatState, gs, runtimeData, {
    probe: flatProbe,
    rng: mulberry32(7),
    excludeCardId: first.cardId,
  });

  assert.equal(snapshot(), before, '预抽绝不允许写任何状态');
  assert.ok(first?.cardId && first.cue && first.moduleId, '预抽必须返回完整可展示字段');
  assert.equal(sameSeedNoExclude.cardId, first.cardId, '同 seed 必须可复现');
  assert.notEqual(excluded.cardId, first.cardId, 'excludeCardId 必须保证换新卡');
  assert.equal(excluded.cue.length > 0, true);
});

test('D2 日常挂起：触发率 0 仍生效、中断保活、落地核销，且与骰点双挂起共存', async () => {
  const { host, gs, lifecycle } = await setup();
  gs.triggerRate = 0;

  const cue = await lifecycle.armNextDailyCue();
  assert.ok(cue?.cardId, '手抽必须产出具体卡');
  await lifecycle.stageDiceRoll({ mode: 'normal', modifier: 0, intent: '' });
  const roll = lifecycle.getArmedRoll();
  assert.ok(roll?.roll != null);

  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  const pending = lifecycle.getPendingTurn();
  assert.equal(pending?.decision?.singleDecision?.armedDaily, true, '挂起日常必须被直接采用');
  assert.equal(pending.decision.singleDecision.cardId, cue.cardId);
  assert.equal(pending.decision.diceDecision?.roll, roll.roll, '与骰点挂起必须可同轮共存');

  lifecycle.clearLiveCue('stopped');
  assert.equal(lifecycle.getArmedDailyCue()?.cardId, cue.cardId, '取消生成后日常挂起必须保活');
  assert.equal(lifecycle.getArmedRoll()?.roll, roll.roll, '取消生成后骰点挂起必须保活');

  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  host.chat.push({ is_user: false, mes: '我放慢脚步等你。' });
  const res = await lifecycle.commitReceivedMessage(1);
  assert.equal(res.committed, true);
  assert.equal(lifecycle.getArmedDailyCue(), null, '落地后必须核销日常挂起');
  assert.equal(lifecycle.getArmedRoll(), null, '落地后必须核销骰点挂起');
  const report = lifecycle.getLastTurnReport();
  assert.equal(report.status, 'injected');
  assert.ok(report.diceRoll === roll.roll || report.rawCue.includes(String(roll.roll)));
});

test('D3 切聊清空挂起、删楼保留挂起', async () => {
  const { host, lifecycle } = await setup();
  await lifecycle.armNextDailyCue();
  assert.ok(lifecycle.getArmedDailyCue()?.cardId);

  host.chatId = 'chat-B';
  host.chatMetadata = {};
  invalidateChatStateCache();
  lifecycle.clearLiveCue('chat_changed');
  lifecycle.resetTransient();
  assert.equal(lifecycle.getArmedDailyCue(), null, '切聊必须清空挂起槽');

  await lifecycle.armNextDailyCue();
  const second = lifecycle.getArmedDailyCue();
  assert.ok(second?.cardId);
  host.chat.pop();
  lifecycle.reconcileAfterMessageDeleted();
  assert.equal(lifecycle.getArmedDailyCue()?.cardId, second.cardId, '删楼绝不清空已挂起的下轮卡');
});

test('D4 顶栏职责与胶囊文案', () => {
  assert.equal(resolveManualRollMode({ chatState: { dailyEnabled: true }, globalSettings: {} }), 'daily');
  assert.equal(resolveManualRollMode({ chatState: { dailyEnabled: true }, globalSettings: { enabled: false } }), 'hidden');
  assert.equal(resolveManualRollMode({ chatState: { dailyEnabled: false, diceAutoEveryTurn: true }, globalSettings: {} }), 'dice');
  assert.equal(resolveManualRollMode({ chatState: { dailyEnabled: false, diceAutoEveryTurn: false }, globalSettings: {} }), 'hidden');
  assert.equal(resolveManualRollMode({ chatState: { dailyEnabled: false }, globalSettings: {}, armedRoll: { roll: 42 } }), 'dice');

  assert.equal(formatArcCapsule({ hasArc: true, idx: 3, nodes: 8, stage: '交锋' }), '📖 3/8 交锋');
  assert.equal(formatArcCapsule({ hasArc: true, idx: 3, nodes: 8, stage: '交锋', fog: true }), '📖 3/8');
  assert.equal(formatArcCapsule({ hasArc: true, idx: 3, nodes: 8, rest: 2 }), '📖 休整 2 轮');
  assert.equal(formatArcCapsule({ hasArc: false, creating: true }), '📖 构思中…');
  assert.equal(formatArcCapsule({ hasArc: true, idx: 1, nodes: 4, paused: true }), '📖 暂停 1/4');
});

test('D5 「重编本节」功能已彻底移除', () => {
  const files = [
    'index.js', 'src/ui/microPanel.js', 'src/ui/statusBadge.js', 'src/engines/arc/arcPlanner.js',
    'src/storyArcEngine.js', 'src/lifecycle.js', 'src/engines/arc/arcParser.js', 'src/engines/arc/arcPrompts.js', 'src/core/i18n.js',
  ];
  const needles = ['fd_arc_reroll_node', 'rerollCurrentArcNode', 'parseNodeRerollResponse', 'buildNodeRerollPrompt', 'STAGE_NODE_REROLL', '重编本节'];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    for (const needle of needles) assert.ok(!text.includes(needle), `${file} 仍残留 ${needle}`);
  }
});

// ---------------------------------------------------------------- 自由节数

function makeVectors(n) {
  const modules = ['M01', 'M19', 'M10', 'M24', 'M08', 'M13', 'M21'];
  return Array.from({ length: n }, (_, i) => ({
    id: `vec_${i}`,
    moduleId: modules[i % modules.length],
    text: `方向向量${i}：让局势产生第${i}次可观测的关系位移`,
  }));
}

const familyByModule = new Map([
  ['M01', 'A'], ['M02', 'A'], ['M08', 'B'], ['M09', 'B'], ['M10', 'C'], ['M13', 'C'],
  ['M15', 'D'], ['M17', 'D'], ['M19', 'E'], ['M21', 'E'], ['M24', 'F'], ['M26', 'F'], ['M29', 'G'], ['M30', 'G'],
]);

const skeleton = { id: 'sk_demo', title: '演示骨架', beats: ['起', '承', '转', '合', '韵'] };

test('D6 归一化伸缩：auto / 1 / 2 / 3 / 5 / 8 / 12 节全部精确产出且幕内向量零重复', () => {
  // auto 与旧逻辑完全一致
  assert.equal(resolveActNodeCount(30, 0, 'auto'), resolveActNodeCount(30, 0, undefined));
  assert.equal(resolveActNodeCount(30, 0, 8), 8);
  assert.equal(resolveActNodeCount(30, 0, '8'), 8);
  assert.equal(resolveActNodeCount(30, 0, 99), 20);
  assert.equal(resolveActNodeCount(30, 0, 0), resolveActNodeCount(30, 0, 'auto'));

  const vectors = makeVectors(120);
  for (const n of [1, 2, 3, 5, 8, 12]) {
    const nodes = buildScaledArcSkeleton(skeleton, n, {
      vectors,
      mainModule: 'M01',
      spiceModule: 'M08',
      twistModifier: { id: 'tw_demo', name: '演示突变', beats: [3], directive: '第三方变量强行切入' },
      affinityTable: { 1: ['V01', 'V04'], 2: ['V03'], 3: ['V02'], 4: ['V05'], 5: ['V12'] },
      familyByModule,
      moduleNames: { M01: '轻日常', M08: '群像' },
      rng: mulberry32(n),
    });
    assert.equal(nodes.length, n, `N=${n} 必须精确产出 ${n} 节`);
    const ids = nodes.flatMap((node) => node.eventVectors.map((v) => v.id));
    assert.equal(new Set(ids).size, ids.length, `N=${n} 幕内向量必须零重复`);
    for (const node of nodes) {
      assert.ok(node.stage && node.stage.length <= 14);
      assert.ok(node.situationGoal.length > 0 && node.situationGoal.length <= 70, `目标超长：${node.situationGoal}`);
      assert.ok(!/不写具体道具|状态跃迁|不写台词|开发模板/.test(node.situationGoal), `机械目标残留开发套话：${node.situationGoal}`);
      assert.ok(node.exitCriteria.length > 0);
    }
  }
});

test('D7 节拍布局：70/30 调味节落在中段，突变器挂 p≈0.6，节数硬钳位 1~20', () => {
  const layout = planBeatLayout(8, { hasSpice: true, hasTwist: true, rng: mulberry32(3) });
  assert.equal(layout.spiceSlots.length, Math.max(1, Math.round(8 * 0.3)));
  for (const idx of layout.spiceSlots) {
    assert.ok(layout.positions[idx] >= 0.2 - 1e-9 && layout.positions[idx] <= 0.8 + 1e-9, '调味节必须在 0.2~0.8 中段');
  }
  assert.ok(Math.abs(layout.positions[layout.twistIndex] - 0.6) <= 0.2);
  assert.deepEqual(planBeatLayout(1).positions, [0.5]);
  assert.equal(planBeatLayout(25).total, 20, '工程软护栏上限 20');
  assert.equal(planBeatLayout(0).total, 1, '下限 1');
  assert.deepEqual(planBeatLayout(5, { hasSpice: false }).spiceSlots, []);
});

test('D8 AI 编剧宽容补齐：少则用底稿补到 N，多则安全截断', async () => {
  const { base, gs } = await setup();
  const runtimeData = getMergedRuntimeData(base, gs);
  const vectors = makeVectors(80);
  const familyMap = new Map((runtimeData.storyArcVectors.modules || []).map((m) => [m.id, m.family]));
  const draft = buildScaledArcSkeleton(skeleton, 5, { vectors, familyByModule: familyMap, rng: mulberry32(1) });

  const short = reconcileSpineDraft({ nodes: [{ stage: 'a', eventVectors: [] }, { stage: 'b', eventVectors: [] }] }, draft, 5);
  assert.equal(short.nodes.length, 5);
  assert.ok(short.nodes.slice(2).every((node) => node.paddedFromDraft === true));
  assert.deepEqual(short.nodes.map((node) => node.index), [1, 2, 3, 4, 5]);

  const long = reconcileSpineDraft({ nodes: Array.from({ length: 8 }, (_, i) => ({ stage: `s${i}`, eventVectors: [] })) }, draft, 5);
  assert.equal(long.nodes.length, 5);

  const empty = reconcileSpineDraft({ nodes: [] }, draft, 7);
  assert.equal(empty.nodes.length, 5, '底稿只有 5 节时最多补到 5 节，绝不凭空造节');
});

test('D9 AI 裁判 O(1) 恒定窗口：N=12 时只看当前节 + 下一节预览', () => {
  const nodes = Array.from({ length: 12 }, (_, i) => ({
    index: i + 1,
    stage: `阶段${i + 1}`,
    situationGoal: `|第${i + 1}节独有目标|`,
    exitCriteria: `第${i + 1}节判据`,
    eventVectors: [{ id: `v${i}`, moduleId: 'M01', text: `第${i + 1}节独有向量` }],
  }));
  const arc = { actIndex: 2, plannedTurns: 40, nodes, currentNodeIndex: 4 };
  const prompt = buildJudgePrompt({ arc, node: nodes[4], nextStage: nodes[5].stage, cleanedContextText: '最近两轮上下文' });

  assert.ok(prompt.includes('|第5节独有目标|'), '必须包含当前节目标');
  assert.ok(prompt.includes(nodes[5].stage), '必须包含下一节一句话预览');
  for (const far of [0, 1, 2, 3, 5, 6, 7, 8, 9, 10, 11]) {
    assert.ok(!prompt.includes(`|第${far + 1}节独有目标|`), `裁判入参不得包含远端第 ${far + 1} 节`);
  }
});

// ---------------------------------------------------------------- 兼容与休整

test('D10 新字段旧档兼容、钳位与幂等迁移', () => {
  const migrated = migrateChatState({ version: 2 });
  assert.equal(migrated.arcCooldownRemaining, 0);
  assert.equal(migrateChatState({ arcCooldownRemaining: 99 }).arcCooldownRemaining, 30);
  assert.equal(migrateChatState({ arcCooldownRemaining: -3 }).arcCooldownRemaining, 0);
  assert.equal(migrateChatState({ arcCooldownRemaining: 'x' }).arcCooldownRemaining, 0);

  const gs = migrateGlobalSettings({ version: 2 });
  assert.equal(gs.arcBeatCount, 'auto');
  assert.equal(gs.arcIntermissionTurns, 2);
  assert.equal(gs.arcFogCapsule, false);
  assert.equal(migrateGlobalSettings({ arcBeatCount: 99 }).arcBeatCount, 20);
  assert.equal(migrateGlobalSettings({ arcBeatCount: 0 }).arcBeatCount, 1);
  assert.equal(migrateGlobalSettings({ arcBeatCount: 'x' }).arcBeatCount, 'auto');
  assert.equal(migrateGlobalSettings({ arcIntermissionTurns: 42 }).arcIntermissionTurns, 10);

  const once = migrateGlobalSettings({ arcBeatCount: 7, arcIntermissionTurns: 4 });
  assert.deepEqual(migrateGlobalSettings(once), once, '迁移必须幂等');

  // 全部调度字段取满时依然极小：远低于 capMetadataObject 的 4KB 兜底。
  const fat = migrateChatState({
    phaseCursors: { nsfw_play: 20, edge_tease: 20, combat_tactic: 20 },
    motifCooldowns: Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`motif_${i}`, 9])),
    lastMood: '暧昧',
    consecutiveFlatTurns: 999,
    postHighCooldown: 9,
    arcCooldownRemaining: 99,
  });
  assert.equal(fat.consecutiveFlatTurns, 99);
  assert.equal(fat.postHighCooldown, 3);
  assert.equal(fat.arcCooldownRemaining, 30);
  assert.equal(Object.keys(fat.motifCooldowns).length, 20, '母题冷却最多保留 20 个键');
  const subset = {
    phaseCursors: fat.phaseCursors,
    motifCooldowns: fat.motifCooldowns,
    lastMood: fat.lastMood,
    consecutiveFlatTurns: fat.consecutiveFlatTurns,
    postHighCooldown: fat.postHighCooldown,
    arcCooldownRemaining: fat.arcCooldownRemaining,
  };
  assert.ok(JSON.stringify(subset).length < 512, `调度字段必须有界，实际 ${JSON.stringify(subset).length}B`);
  const report = capMetadataObject({ status: 'injected', rawCue: 'x'.repeat(80), singleLens: { id: 'F08', name: '感官微距聚焦' }, arcCooldownRemaining: 30 });
  assert.equal(report.singleLens.name, '感官微距聚焦', '正常体量的报告必须原样保留');
  assert.equal(report.arcCooldownRemaining, 30);
});

test('D11 幕间休整：一幕收束后写入冷却，归零前绝不起新幕', async () => {
  const arc = {
    arcId: 'arc_test',
    actIndex: 1,
    currentNodeIndex: 0,
    revision: 1,
    bgStatus: 'idle',
    bgStatusText: '',
    plannedTurns: 12,
    totalTurnsSpent: 2,
    isFinalAct: false,
    isFadingOut: false,
    nodes: [{ index: 1, status: 'ready', turnsSpent: 1, eventVectors: [] }],
    usedEventIds: [],
  };
  const chatState = { arcCooldownRemaining: 0, activeArc: arc };
  const ctx = { chatState, globalSettings: { arcIntermissionTurns: 2 } };

  await advanceArcNode(arc, ctx);
  assert.equal(arc.nodes[0].status, 'done');
  assert.equal(chatState.arcCooldownRemaining, 2, '收束一幕必须写入休整轮数');
  assert.ok(String(arc.bgStatusText).includes('幕间休整'));

  chatState.arcCooldownRemaining = 1;
  const actBefore = arc.actIndex;
  const nodesBefore = arc.nodes.length;
  await advanceArcNode(arc, ctx);
  assert.equal(arc.actIndex, actBefore, '休整期内不得滚动新幕');
  assert.equal(arc.nodes.length, nodesBefore);
  assert.equal(chatState.arcCooldownRemaining, 1);
});
