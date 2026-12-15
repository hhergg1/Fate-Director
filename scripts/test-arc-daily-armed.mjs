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
import { capMetadataObject, migrateChatState, migrateGlobalSettings, normalizeActiveArc } from '../src/core/schema.js';
import { invalidateChatStateCache } from '../src/core/store.js';
import { formatArcCapsule } from '../src/scheduling.js';
import {
  advanceArcNode,
  buildScaledArcSkeleton,
  draftSingleArcNode,
  normalizeArcNodes,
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
    foreshadowing: chatState.activeForeshadowing,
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

  // 故事链自身的节点数配置：旧档缺失回落 auto，越界钳位，坏值回落 auto。
  assert.equal(normalizeActiveArc({ nodes: [{ eventVectors: [] }] }).beatCount, 'auto');
  assert.equal(normalizeActiveArc({ nodes: [{ eventVectors: [] }], beatCount: 42 }).beatCount, 20);
  assert.equal(normalizeActiveArc({ nodes: [{ eventVectors: [] }], beatCount: 0 }).beatCount, 'auto');
  assert.equal(normalizeActiveArc({ nodes: [{ eventVectors: [] }], beatCount: 'x' }).beatCount, 'auto');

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

// ---------------------------------------------------------------- 审稿室单节增补

function makeReviewArc() {
  return {
    arcId: 'arc_review_t',
    revision: 1,
    actIndex: 1,
    actTitle: '第一幕·雨夜车站',
    arcTitle: '雨夜车站',
    themePrompt: '雨夜车站的旧识重逢',
    skeletonBeats: ['起势', '承接', '转折', '高潮', '余韵'],
    mainModule: 'M01',
    spiceModuleId: null,
    plannedTurns: 12,
    totalTurns: 12,
    totalTurnsSpent: 2,
    isFinalAct: false,
    currentNodeIndex: 0,
    nodes: [
      { index: 1, stage: '起势', status: 'done', turnsSpent: 2, situationGoal: '前节目标：在站台认出旧识', eventVectors: [{ id: 'v1', moduleId: 'M01', text: '旧识出现' }], exitCriteria: '认出对方' },
      { index: 2, stage: '推进', status: 'ready', turnsSpent: 0, situationGoal: '后节目标：检票口的阻拦', eventVectors: [{ id: 'v2', moduleId: 'M02', text: '检票阻拦' }], exitCriteria: '通过检票口' },
    ],
  };
}

test('D12 draftSingleArcNode：AI 结合前后节与上下文；失败 / 无编剧无感降级向量算法', async () => {
  const { gs, host, runtimeData } = await setup();
  const arc = makeReviewArc();
  gs.writerApi = { mode: 'direct', endpoint: 'https://writer.test/v1', model: 'm' };

  let captured = '';
  const fetchImpl = async (_url, init) => {
    captured = String(init?.body || '');
    return {
      ok: true,
      status: 200,
      async json() {
        return { choices: [{ message: { content: '<node_draft><stage>变数</stage><vectors>E1 | E2</vectors><goal>前一节的旧识在检票口被拦下，主角必须在暴露与帮忙之间做出选择。</goal><exit>检票口冲突表面化</exit></node_draft>' } }] };
      },
      async text() { return ''; },
    };
  };

  const aiNode = await draftSingleArcNode({
    activeArc: arc, insertIndex: 1, userHint: '让旧识也被拦住', recentContext: '玩家：我回头看见她。',
    globalSettings: gs, runtimeData, host, fetchImpl, rng: mulberry32(3),
  });
  assert.equal(aiNode.source, 'ai');
  assert.ok(aiNode.situationGoal.includes('检票口'));
  assert.equal(aiNode.eventVectors.length, 2);
  assert.ok(aiNode.exitCriteria);
  assert.ok(captured.includes('前一节') && captured.includes('后一节'), 'Prompt 必须带前后节摘要');
  assert.ok(captured.includes('让旧识也被拦住'), 'Prompt 必须带用户提示');
  assert.ok(captured.includes('我回头看见她'), 'Prompt 必须带近期上下文');

  const failed = await draftSingleArcNode({
    activeArc: arc, insertIndex: 1, globalSettings: gs, runtimeData, host,
    fetchImpl: async () => { throw new Error('boom'); }, rng: mulberry32(4),
  });
  assert.equal(failed.source, 'algorithm', 'AI 失败必须无感降级');
  assert.ok(failed.situationGoal && failed.eventVectors.length > 0 && failed.exitCriteria, '降级也必须产出完整可读节点');
  assert.ok(failed.fallbackReason, '降级原因必须可见');

  const noWriter = await draftSingleArcNode({
    activeArc: arc, insertIndex: 1, globalSettings: { writerApi: { mode: 'mechanical' } },
    runtimeData, host, rng: mulberry32(5),
  });
  assert.equal(noWriter.source, 'algorithm');
  assert.ok(noWriter.situationGoal.length > 0 && noWriter.stage.length > 0);
});

test('D13 normalizeArcNodes：过滤空壳、补齐字段、按剩余轮数重分配预算', () => {
  const arc = {
    arcId: 'arc_norm_t', plannedTurns: 20, totalTurns: 20, totalTurnsSpent: 5, currentNodeIndex: 1,
    nodes: [
      { stage: '已演', status: 'done', turnsSpent: 2, situationGoal: 'g1', eventVectors: [{ id: 'a' }], suggestedTurns: '1-2' },
      { stage: '当前', status: 'ready', turnsSpent: 3, situationGoal: 'g2', eventVectors: [{ id: 'b' }], suggestedTurns: '1-2' },
      { stage: '待演A', status: 'pending', situationGoal: 'g3', eventVectors: [{ id: 'c' }], suggestedTurns: '1-3' },
      {},
      { stage: '待演B', status: 'ready', situationGoal: 'g4', eventVectors: [{ id: 'd' }], suggestedTurns: '1-5' },
    ],
  };
  const res = normalizeArcNodes(arc);
  assert.equal(res.removed, 1, '空壳节必须被过滤');
  assert.equal(arc.nodes.length, 4);
  assert.equal(arc.nodes[2].status, 'ready', 'pending 必须归一为可演状态');
  assert.ok(arc.nodes.every((n) => n.id && n.title && n.goal && n.status && n.turnsSpent != null), '完整字段必须补齐');
  assert.equal(arc.totalStages, 4);
  assert.equal(arc.totalTurns, 20);
  assert.equal(arc.currentNodeIndex, 1, '指针绝不错乱');
  const pending = arc.nodes.slice(1);
  assert.ok(pending.every((n) => n.budgetTurns >= 1), '每节保底 1 轮');
  assert.equal(pending.reduce((sum, n) => sum + n.budgetTurns, 0), 15, '剩余 15 轮必须被完整分配');

  // 当前节之前的空壳节被清掉时，指针必须同步左移，绝不错位。
  const arc2 = {
    currentNodeIndex: 3,
    nodes: [
      {},
      { situationGoal: 'a', eventVectors: [{ id: 'a' }] },
      { situationGoal: 'b', eventVectors: [{ id: 'b' }] },
      { situationGoal: 'c', eventVectors: [{ id: 'c' }] },
    ],
  };
  normalizeArcNodes(arc2);
  assert.equal(arc2.nodes.length, 3);
  assert.equal(arc2.currentNodeIndex, 2, '删除当前节之前的空壳后指针必须左移');
  assert.equal(arc2.nodes[2].situationGoal, 'c', '当前节身份绝不能被错位替换');
});

test('D14 决策裁判 O(1) 窗口：推进到审稿室新增节点后只读该节 + 下一节预览', () => {
  const arc = makeReviewArc();
  arc.nodes.push({
    index: 3, stage: '新节点', status: 'ready', turnsSpent: 0,
    situationGoal: '新节点目标：在候车厅被陌生人递上一张旧车票',
    eventVectors: [{ id: 'v3', moduleId: 'M03', text: '陌生人递票' }],
    exitCriteria: '接过车票并发现日期不对', suggestedTurns: '1-2', lastJudge: null,
  });
  arc.currentNodeIndex = 2;
  const node = arc.nodes[2];
  const prompt = buildJudgePrompt({ arc, node, nextStage: '余韵', cleanedContextText: '最近两轮正文' });
  assert.ok(prompt.includes(node.situationGoal), '裁判必须读到新节点目标');
  assert.ok(prompt.includes('余韵'), '必须带下一节预览');
  assert.equal(prompt.includes('前节目标'), false, '绝不能回读远端已演节点');
});

test('D15 capMetadataObject：核心骰面 / 卡片摘要优先保留，低优先级大字段先裁', () => {
  const bytes = (v) => new TextEncoder().encode(JSON.stringify(v)).length;
  const core = {
    status: 'injected',
    timestamp: 1730000000000,
    turnIndex: 9,
    summaryTitle: '📖 第3幕·第2节·推进',
    charCount: 320,
    arcDailyMode: 'coexist_full',
    diceRoll: 87,
    diceTier: '神技逆转',
    diceTierShort: '神技',
    diceTierColor: '#7c3aed',
  };
  const auxiliary = {
    rawCue: '长'.repeat(900),
    deliveryCheck: {
      attached: true,
      channel: 'user_tail',
      position: '最后一条 user 消息尾部',
      appendedTail: '尾'.repeat(900),
      tailPreview: '尾'.repeat(500),
      charCount: 900,
      estTokens: 600,
    },
    debug: { lastRawPreview: 'x'.repeat(800), lastError: 'err' },
    dailyDecisionMeta: {
      source: 'decision',
      topCandidates: Array.from({ length: 3 }, (_, i) => ({ id: `c${i}`, title: '候选'.repeat(20), moduleName: '模块', score: 0.9 })),
    },
  };
  // 最坏顺序：核心字段排在最后，仍必须全部保留。
  const oversized = { ...auxiliary, ...core };
  assert.ok(bytes(oversized) > 4096, `样本必须超过 4KB，实际 ${bytes(oversized)}B`);
  const capped = capMetadataObject(oversized);
  assert.ok(bytes(capped) <= 4096, `裁剪后必须 <= 4KB，实际 ${bytes(capped)}B`);
  for (const [key, value] of Object.entries(core)) {
    assert.deepEqual(capped[key], value, `核心字段 ${key} 必须 100% 保留`);
  }
  assert.ok(!capped.deliveryCheck?.appendedTail || capped.deliveryCheck.appendedTail.length < 900, 'appendedTail 必须优先被压缩');

  // 真实全开负载（含 appendedTail）稳定 < 4096B，不触发任何裁剪。
  const realistic = {
    ...core,
    singleLens: { id: 'F08', name: '感官微距聚焦', reason: '保持风格连续' },
    singlePhase: 'nsfw_play:climax',
    diceDirective: '宛如预知未来般的极限操作与华丽反杀，以小博大彻底改写攻守格局。'.repeat(2).slice(0, 180),
    diceAnomaly: '双数共鸣 · 命运回响',
    reasonText: '独立掷骰（随消息尾部附着）',
    dailyDecisionMeta: auxiliary.dailyDecisionMeta,
    rawCue: '【本幕局势】'.repeat(30).slice(0, 320),
    deliveryCheck: {
      attached: true,
      channel: 'user_tail',
      position: '最后一条 user 消息尾部',
      appendedTail: '【Fate & Weave】'.repeat(40).slice(0, 400),
      tailPreview: '尾'.repeat(220),
      charCount: 400,
      estTokens: 267,
    },
  };
  assert.ok(bytes(realistic) < 4096, `真实负载 ${bytes(realistic)}B 必须 < 4096`);
  assert.equal(capMetadataObject(realistic), realistic, '未超限必须原样返回同一引用');
});
