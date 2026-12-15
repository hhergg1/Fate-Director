/**
 * v5.1 调度算法确定性回归：全部随机性都注入固定 seed 的 mulberry32，
 * 任何一条断言失败都必须 100% 可复现。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MOOD_FACTORS,
  advancePhaseCursor,
  applyMotifCooldowns,
  computeCardWeight,
  decayMotifCooldowns,
  isPhaseAllowed,
  moodAffinityMultiplier,
  phaseGate,
  pickFurnacePair,
  pickLens,
  stratifiedDecisionSample,
  tensionMultiplier,
} from '../src/scheduling.js';
import { MAX_CUE_CHARS, MODULE_ORDER } from '../src/constants.js';
import { clearDataCache, getMergedRuntimeData, loadBaseData } from '../src/dataLoader.js';
import { composeCuePrompt } from '../src/promptComposer.js';
import { probeContext } from '../src/contextProbe.js';
import { createLifecycleController } from '../src/lifecycle.js';
import { getChatState, getGlobalSettings } from '../src/storage.js';
import { createStoryArc, pickTwistModifier, resolveBeatAffinity } from '../src/storyArcEngine.js';
import { migrateChatState, normalizeActiveArc } from '../src/core/schema.js';

/** 固定 seed 的确定性 rng（与 Math.random 完全隔离）。 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createMockHost({ chat = [{ is_user: true, mes: '第一句开场' }] } = {}) {
  const prompts = {};
  return {
    chat,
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

test('S2-1 阶段状态机：nsfw_play 前两轮绝不放出事后余韵，命中 E 后游标归零', () => {
  for (const cursor of [0, 1]) {
    const gate = phaseGate({ moduleId: 'nsfw_play', cursor });
    assert.equal(gate.gated, true);
    assert.ok(!gate.allowed.includes('aftercare'), `cursor=${cursor} 不得解锁 aftercare`);
    assert.ok(gate.allowed.every((p) => ['foreplay', 'sensory'].includes(p)));
  }

  const mid = phaseGate({ moduleId: 'nsfw_play', cursor: 2 });
  assert.ok(mid.allowed.includes('reversal'));
  assert.ok(!mid.allowed.includes('aftercare'));

  const late = phaseGate({ moduleId: 'nsfw_play', cursor: 4 });
  assert.ok(late.allowed.includes('aftercare'), '高步数必须解锁 E');
  assert.ok(late.allowed.includes('tempo'));

  const closing = phaseGate({ moduleId: 'nsfw_play', cursor: 0, contextSignal: { closing: true } });
  assert.ok(closing.allowed.includes('aftercare'), '上下文收尾信号必须能提前解锁 E');

  // 卡片级过滤：阶段不匹配的卡被挡，无阶段标记的通用卡永远放行。
  assert.equal(isPhaseAllowed({ phase: 'aftercare' }, phaseGate({ moduleId: 'nsfw_play', cursor: 0 })), false);
  assert.equal(isPhaseAllowed({ phase: 'foreplay' }, phaseGate({ moduleId: 'nsfw_play', cursor: 0 })), true);
  assert.equal(isPhaseAllowed({}, phaseGate({ moduleId: 'nsfw_play', cursor: 0 })), true);

  const advanced = advancePhaseCursor({ nsfw_play: 2 }, { moduleId: 'nsfw_play', phase: 'tempo' });
  assert.equal(advanced.nsfw_play, 3);
  const reset = advancePhaseCursor({ nsfw_play: 5 }, { moduleId: 'nsfw_play', phase: 'aftercare' });
  assert.equal(reset.nsfw_play, 0, '命中 E 必须归零');

  // 其他轨道互不影响，且未触发轨自然衰减。
  const decayed = advancePhaseCursor({ nsfw_play: 5, edge_tease: 5, combat_tactic: 5 }, { moduleId: 'edge_tease', phase: 'light_tease' });
  assert.equal(decayed.edge_tease, 6);
  assert.equal(decayed.combat_tactic, 5);
});

test('S2-2 三层母题衰减：命中 tsundere 后跨模块同母题权重精确降到 0.15x', () => {
  const cooldowns = applyMotifCooldowns({}, ['tsundere']);
  assert.equal(cooldowns.tsundere, 5);

  const sameMotif = computeCardWeight({
    base: 1,
    card: { id: 'human_quirk_01', moduleId: 'human_quirk', motifs: ['tsundere'], level: 'L1', mood: '轻松' },
    motifCooldowns: cooldowns,
  });
  const otherMotif = computeCardWeight({
    base: 1,
    card: { id: 'romance_sweet_01', moduleId: 'romance_sweet', motifs: ['care'], level: 'L1', mood: '轻松' },
    motifCooldowns: cooldowns,
  });
  assert.equal(otherMotif, 1);
  assert.ok(Math.abs(sameMotif - 0.15) < 1e-9, `期望 0.15x，实际 ${sameMotif}`);

  const doubleCooldown = applyMotifCooldowns(cooldowns, ['care']);
  const twoMotifs = computeCardWeight({
    base: 1,
    card: { id: 'mix_01', moduleId: 'bond_depth', motifs: ['tsundere', 'care'], level: 'L1', mood: '轻松' },
    motifCooldowns: doubleCooldown,
  });
  assert.ok(Math.abs(twoMotifs - 0.0225) < 1e-9, `多母题必须连乘，实际 ${twoMotifs}`);

  assert.deepEqual(decayMotifCooldowns({ tsundere: 1, care: 3 }), { care: 2 });
  // 有界：键数量上限 20，值恒在 0~5。
  const many = {};
  for (let i = 0; i < 40; i++) many[`motif_${i}`] = 9;
  const bounded = applyMotifCooldowns(many, []);
  assert.equal(Object.keys(bounded).length, 20);
  assert.ok(Object.values(bounded).every((v) => v <= 5));

  // 卡片级近窗强冷却。
  const recent = computeCardWeight({
    base: 1,
    card: { id: 'slice_vibe_01', moduleId: 'slice_vibe', motifs: [], level: 'L1', mood: '轻松' },
    recentIds: ['slice_vibe_01'],
  });
  assert.ok(recent < 0.05);
});

test('S2-3 马尔可夫氛围惯性 + L3 降温 + 连空熵增', () => {
  assert.equal(moodAffinityMultiplier('暧昧', '暧昧'), MOOD_FACTORS.same);
  assert.equal(moodAffinityMultiplier('暧昧', '擦边'), MOOD_FACTORS.adjacent);
  assert.equal(moodAffinityMultiplier('暧昧', '严肃'), MOOD_FACTORS.conflict);
  assert.equal(moodAffinityMultiplier('暧昧', '温情'), MOOD_FACTORS.adjacent);
  assert.equal(moodAffinityMultiplier('暧昧', '严肃', { presetLocked: true }), 1, '用户显式选预设时必须尊重预设');
  assert.equal(moodAffinityMultiplier(null, '严肃'), 1);

  assert.ok(tensionMultiplier({ level: 'L3', postHighCooldown: 2 }) < 0.5);
  assert.ok(tensionMultiplier({ level: 'L1', postHighCooldown: 2 }) > 1.2);
  assert.ok(tensionMultiplier({ level: 'L1', moduleId: 'slice_vibe', postHighCooldown: 2 }) > 1.5);
  assert.ok(tensionMultiplier({ level: 'L2', consecutiveFlatTurns: 3 }) > 1);
  assert.ok(tensionMultiplier({ level: 'L2', consecutiveFlatTurns: 9 }) <= 1.6);
  assert.equal(tensionMultiplier({ level: 'L1', consecutiveFlatTurns: 2 }), 1);
});

test('S2-4 正交副透镜：柔性模块绝不配冲突透镜，预算截断优先牺牲透镜', async () => {
  clearDataCache();
  const base = await loadBaseData();
  const lensPool = base.singleTurnPool.gravityDimensions;
  const rng = mulberry32(42);
  const forbidden = new Set(['F02', 'F09', 'F10', 'F11', 'F12']);
  let hits = 0;
  for (let i = 0; i < 300; i += 1) {
    const lens = pickLens({ moduleId: 'slice_vibe', lensPool, rng, probability: 1 });
    assert.ok(lens, '柔性模块必须能抽到兼容透镜');
    assert.ok(!forbidden.has(lens.id), `slice_vibe 不得配冲突/两难透镜：${lens.id}`);
    hits += 1;
  }
  assert.equal(hits, 300);
  assert.equal(pickLens({ moduleId: 'slice_vibe', lensPool, rng, probability: 0 }), null);

  // 短方向：透镜作为最低优先级半句正常出现。
  const shortPrompt = composeCuePrompt({
    singleDecision: { triggered: true, title: '轻声提醒', cueText: '轻声提醒对方注意脚下。', lens: { id: 'F08', name: '感官微距聚焦' } },
  });
  assert.ok(shortPrompt.includes('演出切入：感官微距聚焦'));

  // 超长方向：预算吃紧，先丢透镜，主方向仍完整落地。
  const huge = '这是一段极长的方向描述。'.repeat(40);
  const tightPrompt = composeCuePrompt({
    singleDecision: { triggered: true, moduleName: '留白治愈与空气滤镜', title: '超长方向', cueText: huge, lens: { id: 'F08', name: '感官微距聚焦' } },
  });
  assert.ok(!tightPrompt.includes('演出切入'), '预算不足时必须先裁掉副透镜');
  assert.ok(tightPrompt.includes('具体演出要求'), '主方向必须保留');
  assert.ok(tightPrompt.length <= MAX_CUE_CHARS, `prompt 超长：${tightPrompt.length}`);
});

test('S2-5 七轨熔炉异组配对：每轨 200 次连续抽样恒满足 left.group !== right.group', async () => {
  clearDataCache();
  const base = await loadBaseData();
  const tracks = base.furnaceAndSlots.furnace;
  assert.deepEqual(Object.keys(tracks).sort(), ['combat', 'craft', 'dramatic', 'general', 'intimate', 'journey', 'social']);
  for (const [trackKey, track] of Object.entries(tracks)) {
    const rng = mulberry32(7);
    for (let i = 0; i < 200; i += 1) {
      const pair = pickFurnacePair({
        action: track.action,
        image: track.image,
        actionGroups: track.actionGroups,
        imageGroups: track.imageGroups,
        rng,
      });
      const leftGroup = track.actionGroups[pair.leftIndex];
      const rightGroup = track.imageGroups[pair.rightIndex];
      assert.notEqual(leftGroup, rightGroup, `${trackKey} 第 ${i} 次抽到同组：${pair.left}×${pair.right}`);
    }
  }
});

test('S2-6 决策候选分层投喂：四层各有产出，层短缺时配额自动重分配', () => {
  const entries = [];
  for (let i = 0; i < 40; i += 1) entries.push({ id: `same${i}`, kind: 'card', card: { mood: '暧昧', subtags: [] }, weight: 1 });
  for (let i = 0; i < 10; i += 1) entries.push({ id: `adj${i}`, kind: 'card', card: { mood: '温情', subtags: [] }, weight: 1 });
  for (let i = 0; i < 5; i += 1) entries.push({ id: `con${i}`, kind: 'card', card: { mood: '严肃', subtags: [] }, weight: 1 });
  for (let i = 0; i < 3; i += 1) entries.push({ id: `cb${i}`, kind: 'seed', weight: 1 });

  const picked = stratifiedDecisionSample(entries, { rng: mulberry32(11), limit: 20, primaryMood: '暧昧' });
  assert.equal(picked.length, 20);
  const ids = picked.map((e) => e.id);
  for (const prefix of ['same', 'adj', 'con', 'cb']) {
    assert.ok(ids.some((id) => id.startsWith(prefix)), `缺少 ${prefix} 层候选`);
  }

  // 只有一层可用时全部取自该层，绝不返回空池。
  const single = stratifiedDecisionSample(entries.slice(0, 40), { rng: mulberry32(3), limit: 10, primaryMood: '暧昧' });
  assert.equal(single.length, 10);
  assert.ok(single.every((e) => e.id.startsWith('same')));

  assert.deepEqual(stratifiedDecisionSample([], { rng: mulberry32(1) }), []);
});

test('S2-7 故事链装配：节拍亲和、突变器、70/30 混血与旧存档零报错', async () => {
  clearDataCache();
  const base = await loadBaseData();
  const affinity = base.storyArcVectors.beatRoleAffinity;
  assert.deepEqual(resolveBeatAffinity(affinity, 0, 4), affinity['1']);
  assert.deepEqual(resolveBeatAffinity(affinity, 3, 4), affinity['5']);
  assert.deepEqual(resolveBeatAffinity(null, 0, 4), []);

  // 突变器：概率 0 必不出，概率 1 必出，且字段完整。
  assert.equal(pickTwistModifier(base, mulberry32(1), 0), null);
  const twist = pickTwistModifier(base, mulberry32(1), 1);
  assert.ok(twist.id.startsWith('tw_'));
  assert.ok(Array.isArray(twist.beats) && twist.beats.length > 0);
  assert.ok(twist.directive.length > 0);

  // 旧存档：缺全部新字段时静默补默认，脏数据不抛异常。
  const migrated = migrateChatState({ blocks: { life_friction: 'x1' }, history: [{ cardId: 'a', deck: 'life_friction' }], version: 2 });
  assert.deepEqual(migrated.phaseCursors, { nsfw_play: 0, edge_tease: 0, combat_tactic: 0 });
  assert.deepEqual(migrated.motifCooldowns, {});
  assert.equal(migrated.lastMood, null);
  assert.equal(migrated.consecutiveFlatTurns, 0);
  assert.equal(migrated.postHighCooldown, 0);

  const dirty = migrateChatState({
    phaseCursors: 'oops',
    motifCooldowns: [1, 2, 3],
    lastMood: '不存在的氛围',
    consecutiveFlatTurns: 'x',
    postHighCooldown: -5,
  });
  assert.deepEqual(dirty.phaseCursors, { nsfw_play: 0, edge_tease: 0, combat_tactic: 0 });
  assert.deepEqual(dirty.motifCooldowns, {});
  assert.equal(dirty.lastMood, null);
  assert.equal(dirty.consecutiveFlatTurns, 0);
  assert.equal(dirty.postHighCooldown, 0);

  const legacyArc = normalizeActiveArc({ nodes: [{ eventVectors: [] }] });
  assert.equal(legacyArc.twistModifier, null);
  assert.equal(legacyArc.mainModule, '');
  assert.equal(legacyArc.spiceModule, '');

  // 真实起一幕：机械路径零 API，主/调味模块与突变器必须落到 arc 上，且受影响节拍被改写。
  const host = createMockHost();
  const arc = await createStoryArc({
    chatState: getChatState(host),
    globalSettings: getGlobalSettings(host),
    runtimeData: base,
    probe: probeContext(host),
    host,
    totalTurns: 8,
    rng: mulberry32(9),
  });
  assert.ok(arc.nodes.length > 0);
  assert.equal(typeof arc.mainModule, 'string');
  if (arc.twist) {
    // 拐点暗牌：只在目标节的落子轮揭晓，绝不预先烘进任何节点目标。
    assert.ok(arc.twist.id.startsWith('tw_'));
    assert.ok(Number.isInteger(arc.twist.targetStageIndex) && arc.twist.targetStageIndex >= 0);
    assert.equal(arc.twist.triggered, false);
    assert.ok(!arc.nodes.some((node) => String(node.situationGoal).includes('突变器')), '暗牌不得预先剧透');
  } else if (arc.twistModifier) {
    assert.ok(arc.twistModifier.id.startsWith('tw_'));
    const affected = arc.nodes.filter((node) => arc.twistModifier.beats.includes(node.index));
    assert.ok(affected.length > 0, '突变器必须落在至少一个节拍上');
    assert.ok(affected.every((node) => node.situationGoal.includes('突变器')));
  }
});

test('S2-8 落地才推进：prepare 不写阶段游标/母题冷却，commit 才更新', async () => {
  clearDataCache();
  const base = await loadBaseData();
  const host = createMockHost({ chat: [{ is_user: true, mes: '我们继续往前走。' }] });
  const gs = getGlobalSettings(host);
  gs.triggerRate = 100;
  gs.moduleLockEnabled = false;
  // 固定只走「卡牌」弹药，保证抽到的一定是带阶段标记的 nsfw_play 卡片。
  gs.ammoWeights = { card: 100, slot: 0, furnace: 0 };
  // 多元化新轨会合法地抢走核心产出：本用例只验证调度状态推进，先关掉它们保持确定性。
  gs.dailySubModules = { cards: true, slots: false, furnace: false, contrast: false, foreshadowing: false, negativeConstraints: false };
  const chatState = getChatState(host);
  chatState.blocks = Object.fromEntries(MODULE_ORDER.map((m) => [m.id, 'off']));
  chatState.blocks.nsfw_play = 'x1';

  const lifecycle = createLifecycleController({
    host,
    getRuntimeData: () => Promise.resolve(getMergedRuntimeData(base, gs)),
  });

  const snapshot = () => JSON.stringify({
    cursors: chatState.phaseCursors,
    motifs: chatState.motifCooldowns,
    mood: chatState.lastMood,
    flat: chatState.consecutiveFlatTurns,
    cool: chatState.postHighCooldown,
  });
  const before = snapshot();

  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  const pending = lifecycle.getPendingTurn();
  assert.ok(pending, '拦截器必须产出在途事务');
  const st = pending.decision?.singleDecision || pending.singleDecision || {};
  assert.equal(snapshot(), before, 'prepare 阶段绝不允许推进任何调度状态');
  assert.deepEqual(chatState.phaseCursors, { nsfw_play: 0, edge_tease: 0, combat_tactic: 0 });

  host.chat.push({ is_user: false, mes: '我放慢脚步，等你跟上来。' });
  const res = await lifecycle.commitReceivedMessage(1);
  assert.equal(res.committed, true);

  assert.equal(st.triggered, true);
  assert.notEqual(st.phase, 'aftercare', '游标为 0 时绝不允许抽出 E 阶段');
  assert.equal(chatState.phaseCursors.nsfw_play, 1, '落地后阶段游标必须 +1');
  for (const motif of st.motifs || []) {
    assert.ok(chatState.motifCooldowns[motif] >= 4, `母题 ${motif} 必须挂上冷却`);
  }
  assert.ok(chatState.consecutiveFlatTurns === 0 || st.level === 'L1');
});
