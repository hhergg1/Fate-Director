/**
 * v1.1.0 四合一导演大脑回归：
 * 单次 HTTP、≤60 题、四区独立结算、挂起路径、渠道容量、失败降级、精简 X-Ray。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { loadBaseData, getMergedRuntimeData } from '../src/dataLoader.js';
import { DAILY_CORE_TRACK_KEYS, MODULE_ORDER } from '../src/constants.js';
import { createDefaultChatState, createDefaultGlobalSettings, capMetadataObject } from '../src/core/schema.js';
import { buildBrainPlan, interpretBrainAnswers, runDirectorBrain, resolveTrackThreshold, BRAIN_MAX_QUESTIONS } from '../src/engines/pipeline/directorBrain.js';
import { runDecisionPipeline } from '../src/engines/pipeline/decisionPipeline.js';
import { clearDecisionFailureCooldown } from '../src/decisionGateway.js';
import { getEffectiveModuleWeights } from '../src/dailyDiversification.js';

const probe = {
  turnCount: 12,
  isGroup: false,
  npcCount: null,
  presentNames: null,
  soloScene: false,
  affinityTier: null,
  lastUserIndex: 0,
  lastUserText: '雨还在下，我们谈谈吧。',
  lastUserHash: 'h1',
};
const CORE_KEYS = [...DAILY_CORE_TRACK_KEYS];

const host = {
  chat: [
    { is_user: true, mes: '雨还在下，我们谈谈吧。' },
    { is_user: false, name: 'Alice', mes: '她把伞收好，靠在门边看你。' },
  ],
};

function makeSettings(overrides = {}) {
  const gs = createDefaultGlobalSettings();
  gs.enabled = true;
  gs.triggerRate = 100;
  gs.dailySelectorMode = 'decision';
  gs.dailySubModules = { cards: true, slots: true, furnace: true, contrast: true, foreshadowing: true, negativeConstraints: true };
  gs.decision = {
    ...gs.decision,
    enabled: true,
    providerId: 'subq',
    apiKey: 'test-key',
    model: 'subq-snap-1.3',
  };
  Object.assign(gs, overrides);
  return gs;
}

function makeChatState({ withArc = true } = {}) {
  const cs = createDefaultChatState();
  cs.blocks.life_friction = 'x1';
  cs.blocks.human_quirk = 'x1';
  cs.blocks.banter_turn = 'x1';
  cs.lastMood = '温情';
  cs.activeForeshadowing = { id: 'seed_01', turnsLeft: 0, plantedTurn: 1 };
  if (withArc) {
    cs.activeArc = {
      arcId: 'arc-test',
      actIndex: 1,
      currentNodeIndex: 0,
      paused: false,
      isFadingOut: false,
      bgStatus: 'idle',
      pacingMode: 'decision_judge',
      nodes: [
        { index: 1, stage: '起势', status: 'ready', turnsSpent: 1, situationGoal: '让雨夜的对峙升温', exitCriteria: '双方说出真实来意', eventVectors: [] },
        { index: 2, stage: '转折', status: 'ready', turnsSpent: 0, situationGoal: '揭开旧信', exitCriteria: '旧信被打开', eventVectors: [] },
      ],
    };
  }
  return cs;
}

/** 记录请求并按 qid 给分：永远只返回一次成功响应。 */
function mockDecision(scoreFn) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url: String(url), body });
    const answers = {};
    for (const qid of Object.keys(body.questions || {})) answers[qid] = { noul: scoreFn(qid) };
    return { ok: true, status: 200, json: async () => ({ answers }) };
  };
  return { fetchImpl, calls };
}

async function setup() {
  clearDecisionFailureCooldown();
  const base = await loadBaseData();
  const gs = makeSettings();
  return { gs, cs: makeChatState(), runtimeData: getMergedRuntimeData(base, gs) };
}

test('B-1 四区全开：严格 1 次 HTTP，noul 题数 ≤ 60', async () => {
  const { gs, cs, runtimeData } = await setup();
  const { fetchImpl, calls } = mockDecision(() => 0.2);
  const res = await runDirectorBrain({ host, chatState: cs, globalSettings: gs, runtimeData, probe, fetchImpl, rng: () => 0.5 });
  assert.equal(calls.length, 1, '四合一必须只发一次 HTTP');
  const questions = calls[0].body.questions;
  const ids = Object.keys(questions);
  assert.ok(ids.length <= BRAIN_MAX_QUESTIONS, `题数超限：${ids.length}`);
  assert.ok(ids.every((id) => questions[id].type === 'noul'), '四区全部使用 noul 题');
  for (const prefix of ['arc_advance', 'arc_wrap', 'foreshadow_warm', 'diag_']) {
    assert.ok(ids.some((id) => id.startsWith(prefix)), `缺少 ${prefix} 区题目`);
  }
  assert.ok(ids.includes('silence') && ids.includes('noise'));
  assert.equal(res.meta.mode, '4-in-1');
  assert.equal(res.meta.questionCount, ids.length);
});

test('B-2 Zone A 静默线胜出：本轮不插话', async () => {
  const { gs, cs, runtimeData } = await setup();
  const { fetchImpl } = mockDecision((qid) => (qid === 'silence' ? 0.92 : qid.startsWith('daily_') ? 0.3 : 0.1));
  const res = await runDirectorBrain({ host, chatState: cs, globalSettings: gs, runtimeData, probe, fetchImpl, rng: () => 0.5 });
  assert.equal(res.singleDecision, null);
  assert.equal(res.xray.intervention.intervened, false);
  assert.equal(res.xray.intervention.silenceScore, 0.92);
});

test('B-3 Zone B 独立门槛：A 未出手时绝不挂减法', async () => {
  const { gs, cs, runtimeData } = await setup();
  const { fetchImpl } = mockDecision((qid) => {
    if (qid === 'silence') return 0.95;
    if (qid === 'diag_sub_05') return 0.99;
    return 0.1;
  });
  const res = await runDirectorBrain({ host, chatState: cs, globalSettings: gs, runtimeData, probe, fetchImpl, rng: () => 0.5 });
  assert.equal(res.singleDecision, null);
  assert.equal(res.xray.diagnosis, null, '没有核心产出时不得有病症挂件');
});

test('B-4 Zone C 到期回收：三分支择优，并与 A 区同轮并行（不跨区串分）', async () => {
  const { gs, cs, runtimeData } = await setup();
  const { fetchImpl } = mockDecision((qid) => {
    if (qid === 'foreshadow_warm') return 0.9;
    if (qid === 'foreshadow_comedic') return 0.2;
    if (qid === 'foreshadow_suspense') return 0.3;
    if (qid.startsWith('daily_')) return 0.99;
    if (qid === 'silence') return 0.1;
    return 0.1;
  });
  const res = await runDirectorBrain({ host, chatState: cs, globalSettings: gs, runtimeData, probe, fetchImpl, rng: () => 0.5 });
  const items = res.singleDecision.items;
  assert.ok(items.some((i) => i.track === 'cards'), 'A 区照常出手，不再被 C 区毙掉');
  const fs = items.find((i) => i.track === 'foreshadowing');
  assert.ok(fs, 'C 区回收与 A 并行');
  assert.equal(fs.foreshadow.branch, 'warm');
  assert.equal(fs.foreshadowConsumedId, 'seed_01');
  assert.equal(res.xray.foreshadowBranch.branch, 'warm');
});

test('B-5 Zone D：故事链运行中达到阈值即推进 / 收束', async () => {
  const { gs, cs, runtimeData } = await setup();
  const advance = mockDecision((qid) => (qid === 'arc_advance' ? 0.9 : qid === 'arc_wrap' ? 0.1 : 0.1));
  const a = await runDirectorBrain({ host, chatState: cs, globalSettings: gs, runtimeData, probe, fetchImpl: advance.fetchImpl, rng: () => 0.5 });
  assert.equal(a.arcJudge.advanced, true);
  assert.equal(a.arcJudge.decision, 'ADVANCE');
  assert.equal(a.xray.arcJudge.advanced, true);

  const wrap = mockDecision((qid) => (qid === 'arc_wrap' ? 0.95 : qid === 'arc_advance' ? 0.1 : 0.1));
  const b = await runDirectorBrain({ host, chatState: cs, globalSettings: gs, runtimeData, probe, fetchImpl: wrap.fetchImpl, rng: () => 0.5 });
  assert.equal(b.arcJudge.wrapped, true);
  assert.equal(b.arcJudge.decision, 'WRAP');
});

test('B-6 armedDailyCue：跳过 A/B/C，但仍保留 Zone D', async () => {
  const { gs, cs, runtimeData } = await setup();
  const plan = buildBrainPlan({
    host, chatState: cs, globalSettings: gs, runtimeData, probe,
    dailyCoreLocked: true, dailyActive: false, arc: cs.activeArc, rng: () => 0.5,
  });
  const ids = Object.keys(plan.questions);
  assert.ok(ids.includes('arc_advance') && ids.includes('arc_wrap'), '故事链运行中仍允许仅跑 D');
  assert.ok(!ids.some((id) => id.startsWith('daily_')), '不得再跑 A');
  assert.ok(!ids.some((id) => id.startsWith('diag_')), '不得再跑 B');
  assert.ok(!ids.some((id) => id.startsWith('foreshadow_')), '不得再跑 C');
  assert.equal(plan.zones.daily, null);
});

test('B-7 渠道容量：Ollama 32 题上限下仍只发一次 HTTP', async () => {
  const { gs, cs, runtimeData } = await setup();
  gs.decision = { ...gs.decision, providerId: 'ollama', apiKey: '' };
  const { fetchImpl, calls } = mockDecision(() => 0.2);
  await runDirectorBrain({ host, chatState: cs, globalSettings: gs, runtimeData, probe, fetchImpl, rng: () => 0.5 });
  assert.equal(calls.length, 1);
  assert.ok(Object.keys(calls[0].body.questions).length <= 32, '必须压到渠道单批上限');
});

test('B-8 请求失败：无感降级本地，绝不抛错阻断发送', async () => {
  const { gs, cs, runtimeData } = await setup();
  const fetchImpl = async () => { throw new TypeError('Failed to fetch'); };
  const res = await runDirectorBrain({ host, chatState: cs, globalSettings: gs, runtimeData, probe, fetchImpl, rng: () => 0.5 });
  assert.equal(res.fallbackLocal, true);
  assert.ok(res.error);
});

test('B-9 精简 X-Ray：每轨仅留短摘要与得分，且 lastTurnReport < 4096B', async () => {
  const { gs, cs, runtimeData } = await setup();
  const { fetchImpl } = mockDecision((qid) => (qid === 'silence' ? 0.1 : qid === 'diag_sub_05' ? 0.9 : 0.8));
  const res = await runDirectorBrain({ host, chatState: cs, globalSettings: gs, runtimeData, probe, fetchImpl, rng: () => 0.5 });
  const xray = res.xray;
  assert.equal(xray.mode, '4-in-1');
  for (const key of ['intervention', 'tracks', 'winner', 'diagnosis', 'foreshadowBranch', 'arcJudge']) {
    assert.ok(key in xray, `X-Ray 缺字段 ${key}`);
  }
  assert.deepEqual(Object.keys(xray.intervention).sort(), ['fired', 'intervened', 'silenceScore', 'topScore']);
  for (const row of xray.tracks) {
    assert.deepEqual(Object.keys(row).sort(), ['label', 'passed', 'score', 'threshold', 'track'], '每轨只留短摘要与得分');
  }
  const xrayBytes = new TextEncoder().encode(JSON.stringify(xray)).length;
  // 6 轨各 1 行短摘要（不含任何 60 题原始明细）是上限；真正的硬红线是下方报告 < 4096B。
  assert.ok(xrayBytes <= 1024, `X-Ray 超体积：${xrayBytes}B`);

  const report = {
    status: 'injected',
    timestamp: Date.now(),
    turnIndex: 12,
    summaryTitle: '测试摘要',
    charCount: 260,
    arcDailyMode: 'coexist_full',
    singleLens: { id: 'F01', name: '柔和视线' },
    singlePhase: 'foreplay',
    diceRoll: 88,
    diceTier: '命运高光',
    diceTierShort: '高光',
    diceTierColor: '#fff',
    diceVisibility: 'visible',
    diceDirective: '顺势推进。',
    diceAnomaly: '',
    reasonMode: 'user_tail',
    dailyDecisionMeta: { source: 'decision', topCandidates: [{ id: 'a', title: '候选 A', score: 0.8 }] },
    decisionXray: xray,
    rawCue: 'x'.repeat(260),
    deliveryCheck: { attached: true, channel: 'user_tail', appendedTail: 'y'.repeat(600), charCount: 600, estTokens: 400, tailPreview: 'z'.repeat(220) },
  };
  const capped = capMetadataObject(report);
  const bytes = new TextEncoder().encode(JSON.stringify(capped)).length;
  assert.ok(bytes < 4096, `lastTurnReport 超 4KB：${bytes}B`);
});

test('B-10 decisionControlsTrigger=false：先掷本地概率，未命中则零请求且不插话', async () => {
  clearDecisionFailureCooldown();
  const base = await loadBaseData();
  const gs = makeSettings({ triggerRate: 0, decisionControlsTrigger: false });
  const cs = makeChatState({ withArc: false });
  cs.activeForeshadowing = null;
  const runtimeData = getMergedRuntimeData(base, gs);
  const { fetchImpl, calls } = mockDecision(() => 0.9);
  const res = await runDecisionPipeline({
    host, chatState: cs, globalSettings: gs, runtimeData, probe, type: 'normal', rng: () => 0.99, fetchImpl,
  });
  assert.equal(calls.length, 0, '本地掷骰未命中时绝不再发决策请求');
  assert.equal(res.cueText, '');

  gs.triggerRate = 100;
  clearDecisionFailureCooldown();
  const second = mockDecision((qid) => (qid === 'silence' ? 0.99 : 0.2));
  const res2 = await runDecisionPipeline({
    host, chatState: cs, globalSettings: gs, runtimeData, probe, type: 'normal', rng: () => 0.01, fetchImpl: second.fetchImpl,
  });
  assert.equal(second.calls.length, 1, '命中后交给 A 区拍板');
  assert.equal(res2.cueText, '', '静默线胜出时不注入');
});

test('B-11 三层漏斗过线：第 2 层只 1 条主玩法、独立层可叠加，仍只 1 次 HTTP / ≤60 题，报告 < 4096B', async () => {
  const { gs, cs, runtimeData } = await setup();
  gs.dailyModuleRates = { cards: 1, slots: 1, furnace: 1, contrast: 1, foreshadowing: 1, negativeConstraints: 1 };
  const { fetchImpl, calls } = mockDecision((qid) => {
    if (qid === 'silence') return 0.2;
    if (qid === 'noise') return 0.05;
    if (qid.startsWith('arc_')) return 0.1;
    if (qid.startsWith('diag_')) return 0.95;
    if (qid.startsWith('foreshadow_')) return qid === 'foreshadow_warm' ? 0.9 : 0.2;
    return 0.9;
  });
  const res = await runDirectorBrain({ host, chatState: cs, globalSettings: gs, runtimeData, probe, fetchImpl, rng: () => 0.5 });

  assert.equal(calls.length, 1, '多轨齐发也绝不能发第二次 HTTP');
  const ids = Object.keys(calls[0].body.questions);
  assert.ok(ids.length <= BRAIN_MAX_QUESTIONS, `题数超限：${ids.length}`);
  assert.ok(ids.every((id) => calls[0].body.questions[id].type === 'noul'), '全部仍是 noul 题');

  const tracks = new Set((res.singleDecision?.items || []).map((item) => item.track));
  assert.equal([...tracks].filter((key) => CORE_KEYS.includes(key)).length, 1, `第 2 层只允许 1 条（实际 ${[...tracks].join(',')}）`);
  assert.ok(tracks.has('foreshadowing'), '独立伏笔层应命中');
  assert.ok(tracks.has('negativeConstraints'), '独立禁令层应命中');
  // X-Ray 只留短摘要：绝不保存 60 题原始明细。
  const xrayJson = JSON.stringify(res.xray);
  assert.ok(!xrayJson.includes('instructions'), 'X-Ray 不得内嵌题干');
  assert.equal(res.xray.tracks.length, 1, 'A 区只竞标 1 条核心轨');
  assert.ok(res.xray.foreshadowBranch, '伏笔回收必须留下分支摘要');
  assert.ok(res.xray.diagnosis?.applied, '禁令附带时必须留下诊断摘要');

  const report = {
    status: 'injected',
    timestamp: Date.now(),
    turnIndex: 12,
    summaryTitle: '6 轨齐发测试摘要',
    charCount: 420,
    arcDailyMode: 'coexist_full',
    singleLens: { id: 'F01', name: '柔和视线' },
    singlePhase: 'foreplay',
    dailyItems: (res.singleDecision?.items || []).map((item) => ({ track: item.track, icon: item.moduleIcon, name: item.trackName, short: item.shortLabel, title: item.title, text: String(item.text || '').slice(0, 160) })),
    diceRoll: 88,
    diceTier: '命运高光',
    diceTierShort: '高光',
    diceTierColor: '#fff',
    diceVisibility: 'visible',
    diceDirective: '顺势推进。',
    eventDiceRoll: 12,
    eventDiceTier: '微生波折',
    eventDiceTierShort: '波折',
    eventDiceTierColor: '#d97706',
    eventDiceVisibility: 'visible',
    eventDiceDirective: '外界生变。',
    dailyDecisionMeta: res.meta,
    decisionXray: res.xray,
    rawCue: 'x'.repeat(420),
    deliveryCheck: { attached: true, channel: 'user_tail', appendedTail: 'y'.repeat(600), charCount: 600, estTokens: 400, tailPreview: 'z'.repeat(220) },
  };
  const capped = capMetadataObject(report);
  const bytes = new TextEncoder().encode(JSON.stringify(capped)).length;
  assert.ok(bytes < 4096, `6 轨 + 双骰 + 故事链 + X-Ray 全开时 lastTurnReport 必须 < 4096B：${bytes}B`);
});

test('B-12 动态门槛单调：概率越高越容易过线，rate=0 永不参选', async () => {
  assert.ok(resolveTrackThreshold(0, 0.15) > resolveTrackThreshold(0, 1), '概率越高门槛越低');
  for (const rate of [0, 0.15, 0.3, 0.5, 1]) {
    assert.ok(resolveTrackThreshold(0.7, rate) >= 0.7, `静默线必须是下限（rate=${rate}）`);
  }
  assert.equal(resolveTrackThreshold(0, 1), 0.45);
  assert.equal(resolveTrackThreshold(0, 0.15), 0.83);
  assert.equal(resolveTrackThreshold(0.9, 1), 0.9, '静默线更高时必须用静默线');

  const { gs, cs, runtimeData } = await setup();
  gs.dailyTrackWeights = { cards: 0, slots: 0, furnace: 0, contrast: 0 };
  gs.dailyModuleRates = { cards: 0, slots: 0, furnace: 0, contrast: 0, foreshadowing: 0, negativeConstraints: 0 };
  cs.activeForeshadowing = null; // 到期伏笔是必还的债，与本条无关，先清掉
  const { fetchImpl } = mockDecision((qid) => (qid.startsWith('daily_') ? 0.99 : 0.1));
  const res = await runDirectorBrain({ host, chatState: cs, globalSettings: gs, runtimeData, probe, fetchImpl, rng: () => 0.5 });
  assert.equal(res.singleDecision, null, '概率全为 0 时绝不因模型高分而出手');
});

test('B-13 24 模块 + 全词库全开：仍 1 次 HTTP、noul ≤ 60，A 区覆盖启用模块、B 区含激活域病症', async () => {
  const { gs, cs, runtimeData } = await setup();
  for (const mod of MODULE_ORDER) cs.blocks[mod.id] = 'x1';
  gs.dailyModuleRates = { cards: 1, slots: 1, furnace: 1, contrast: 1, foreshadowing: 1, negativeConstraints: 1 };

  const plan = buildBrainPlan({
    host, chatState: cs, globalSettings: gs, runtimeData, probe, arc: cs.activeArc, rng: () => 0.5,
  });
  assert.ok(plan.questionCount <= BRAIN_MAX_QUESTIONS, `题数超限：${plan.questionCount}`);
  const coveredModules = new Set(plan.zones.daily.entries.map((e) => e.decision.moduleId));
  const eligibleIds = getEffectiveModuleWeights(cs, gs, runtimeData, probe).map((e) => e.mod.id);
  assert.ok(eligibleIds.length >= 20, `启用模块应足够多：${eligibleIds.length}`);
  for (const id of eligibleIds) {
    assert.ok(coveredModules.has(id), `A 区未覆盖启用模块：${id}`);
  }
  const diagIds = plan.zones.diagnosis.items.map((i) => i.constraintId);
  assert.ok(diagIds.length >= 5 && diagIds.length <= 10, `B 区题数应为 8–10：${diagIds.length}`);
  assert.ok(diagIds.some((id) => /^sub_(29|3\d|40)$/.test(id)), `B 区必须装载激活域专属病症：${diagIds}`);
  assert.ok(diagIds.some((id) => ['sub_05', 'sub_01', 'sub_15', 'sub_16', 'sub_13'].includes(id)), 'B 区必须保留高频通用病症');

  const { fetchImpl, calls } = mockDecision(() => 0.5);
  await runDirectorBrain({ host, chatState: cs, globalSettings: gs, runtimeData, probe, fetchImpl, rng: () => 0.5 });
  assert.equal(calls.length, 1, '全开也严格只发 1 次 HTTP');
  assert.ok(Object.keys(calls[0].body.questions).length <= BRAIN_MAX_QUESTIONS);
  assert.ok(Object.values(calls[0].body.questions).every((q) => q.type === 'noul'), '全部 noul、零输出 token');
});
