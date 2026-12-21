/**
 * 故事链 v2.0 × 日常 v6.0 × 双骰 编排回归：
 * 三档分流阀、四态事件锚定、三合一决策大脑（1 HTTP / ≤60 题 / 无 Zone D）、
 * 五段总令、占位符预览、兼容抢话、温和锚定与 4KB 报告预算。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { clearDataCache, getMergedRuntimeData, loadBaseData } from '../src/dataLoader.js';
import { migrateChatState, migrateGlobalSettings } from '../src/core/schema.js';
import { probeContext } from '../src/contextProbe.js';
import { startArc } from '../src/engines/arc/arcPlanner.js';
import { hydrateArcState, buildArcTurnDecision, resolveArcSubState } from '../src/engines/arc/arcWeave.js';
import {
  EVENT_TARGET_LABELS as ORCH_EVENT_TARGET_LABELS,
  VALVE_ALLOWED_TRACKS,
  VALVE_LABELS,
  isDailyTrackAllowed,
  resolveDailyValveMode,
  resolveEscortNegativeDomains,
  resolveEventDieTarget,
  resolveValveAllowedTracks,
  shouldYieldDailyToArc,
} from '../src/engines/arc/arcOrchestration.js';
import { planSingleTurn } from '../src/singleTurnEngine.js';
import { runDirectorBrain } from '../src/engines/pipeline/directorBrain.js';
import { runDecisionPipeline } from '../src/engines/pipeline/decisionPipeline.js';
import {
  EVENT_TARGET_LABELS,
  GENTLE_MODULE_HINTS,
  composeCuePrompt,
  composeDirectorPrompt,
} from '../src/promptComposer.js';
import { enforceReportByteBudget, reportByteLength } from '../src/core/reportBudget.js';
import { clearDecisionFailureCooldown, isDecisionAvailable } from '../src/decisionGateway.js';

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

const ALL_RATES = { cards: 1, slots: 1, furnace: 1, contrast: 1, foreshadowing: 1, negativeConstraints: 1 };
const ALL_SUBS = { cards: true, slots: true, furnace: true, contrast: true, foreshadowing: true, negativeConstraints: true };
const ACTIVE_BLOCKS = {
  life_friction: 'x1', human_quirk: 'x1', romance_sweet: 'x2', world_alive: 'x1',
  mystery_hook: 'x1', slice_vibe: 'x1', coop_craft: 'x1', friction_repair: 'x1',
};

const ARC_SETUP = {
  arcGravity: '让旧案与眼前的关系互相映照',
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

function makeSettings(overrides = {}) {
  return migrateGlobalSettings({
    enabled: true,
    arcEnabled: true,
    dailyEnabled: true,
    triggerRate: 100,
    dailySelectorMode: 'decision',
    dailySubModules: ALL_SUBS,
    dailyModuleRates: ALL_RATES,
    arcDailyValveMode: 'smart',
    arcRerollOnSwipe: true,
    decision: {
      enabled: true,
      providerId: 'subq',
      protocol: 'auto',
      apiKeysByProvider: { subq: 'test-key-secret' },
      modelsByProvider: { subq: 'subq-snap-1.3' },
      timeoutMs: 5000,
    },
    ...overrides,
  });
}

function makeHost() {
  return {
    chat: [
      { is_user: true, mes: '门还开着，你回来得比预想早。' },
      { is_user: false, name: '沈砚', mes: '我把伞放在门口了，顺手带了热汤。' },
      { is_user: true, mes: '那件事，你打算什么时候告诉我？' },
    ],
  };
}

function makeProbe(host = makeHost()) {
  return probeContext(host);
}

function makeRuntime(gs) {
  return getMergedRuntimeData(base, gs);
}

function makeState(gs, { stageIndex = 1, turnsInBeat = 2, dueSeed = true, blocks = ACTIVE_BLOCKS } = {}) {
  const arc = startArc({
    chatState: { activeArc: null, lastConcludedArc: null },
    globalSettings: { ...gs },
    setup: ARC_SETUP,
    lexicon: LEX,
    rng: mulberry32(201),
  });
  arc.stageIndex = stageIndex;
  arc.turnsInBeat = turnsInBeat;
  arc.pendingHand = null;
  arc.lastFloorSnapshot = null;
  const cs = migrateChatState({
    dailyEnabled: true,
    blocks: { ...blocks },
    activeArc: arc,
    emptyStreak: 0,
    skipNextTurn: false,
  });
  hydrateArcState(cs, LEX, { dailyIsPureSolo: false, rng: mulberry32(202) });
  cs.activeForeshadowing = dueSeed ? { id: 'seed_01', turnsLeft: 0, plantedTurn: 1 } : null;
  return { cs, arc: cs.activeArc };
}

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

function byteLength(value) {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

test('O1 三档分流阀：七子态映射、暂停/关闭/不护航/手挂豁免、允许轨与护航联合域', () => {
  const { arc } = makeState(makeSettings(), { stageIndex: 0, turnsInBeat: 0, dueSeed: false });
  const states = [
    { stageIndex: 0, turnsInBeat: 0, expect: 'escort' },
    { stageIndex: 0, turnsInBeat: 1, expect: 'open' },
    { stageIndex: 1, turnsInBeat: 2, expect: 'blend' },
    { stageIndex: 0, turnsInBeat: 1, pivotArmed: true, expect: 'escort' },
    { stageIndex: 4, turnsInBeat: 0, expect: 'escort' },
    { stageIndex: 4, turnsInBeat: 1, expect: 'open' },
    { stageIndex: 4, turnsInBeat: 1, manualRestOverride: 'force_weave', expect: 'blend' },
  ];
  for (const row of states) {
    Object.assign(arc, {
      stageIndex: row.stageIndex,
      turnsInBeat: row.turnsInBeat,
      pivotArmed: row.pivotArmed === true,
      manualRestOverride: row.manualRestOverride || null,
    });
    assert.equal(resolveDailyValveMode(arc, {}), row.expect, JSON.stringify(row));
  }
  const weave = { ...arc, stageIndex: 1, turnsInBeat: 2, manualRestOverride: null, pivotArmed: false };
  assert.equal(resolveDailyValveMode(weave, { arcDailyValveMode: 'unrestricted' }), 'open');
  assert.equal(resolveDailyValveMode(weave, { enabled: false }), 'open');
  assert.equal(resolveDailyValveMode({ ...weave, paused: true }, {}), 'open');
  assert.equal(resolveDailyValveMode(weave, {}, { armedDailyCue: { id: 'x' } }), 'open');
  assert.equal(resolveDailyValveMode(null, {}), 'open');
  assert.deepEqual(VALVE_ALLOWED_TRACKS.escort, ['negativeConstraints']);
  assert.deepEqual(resolveValveAllowedTracks('blend'), ['contrast', 'foreshadowing', 'negativeConstraints']);
  assert.equal(resolveValveAllowedTracks('open'), null);
  assert.equal(isDailyTrackAllowed('escort', 'cards'), false);
  assert.equal(isDailyTrackAllowed('escort', 'negativeConstraints'), true);
  assert.equal(isDailyTrackAllowed('blend', 'contrast'), true);
  assert.equal(isDailyTrackAllowed('blend', 'cards'), false);
  assert.equal(isDailyTrackAllowed('open', 'cards'), true);
  assert.deepEqual(resolveEscortNegativeDomains({ arcDomains: ['romance', 'world'] }, ['life']), ['*', 'romance', 'world', 'life']);
  const plantArc = { ...arc, stageIndex: 0, turnsInBeat: 0, pivotArmed: false, manualRestOverride: null };
  assert.equal(shouldYieldDailyToArc({ activeArc: plantArc, globalSettings: {} }).valveMode, 'escort');
  assert.equal(VALVE_LABELS.escort.includes('1/7'), true);
  assert.equal(VALVE_LABELS.blend.includes('3/7'), true);
  assert.equal(VALVE_LABELS.open.includes('7/7'), true);
});

test('O2 事件骰四态锚定真值表：ambient / arc / daily / both 与余韵让位', () => {
  assert.equal(resolveEventDieTarget({}), 'ambient');
  assert.equal(resolveEventDieTarget({ hasArcOutput: true }), 'arc');
  assert.equal(resolveEventDieTarget({ hasDailyCore: true }), 'daily');
  assert.equal(resolveEventDieTarget({ hasArcOutput: true, hasDailyCore: true }), 'both');
  assert.equal(resolveEventDieTarget({ hasArcOutput: true, hasDailyCore: true, escort: true }), 'arc');
  assert.equal(resolveEventDieTarget({ hasArcOutput: true, hasDailyCore: true, valveMode: 'escort' }), 'arc');
  assert.equal(resolveEventDieTarget({ hasArcOutput: true, hasDailyCore: true, subState: 'finale_afterglow' }), 'daily');
  assert.equal(resolveEventDieTarget({
    hasArcOutput: true, hasDailyCore: true, subState: 'finale_afterglow', armedDailyCue: { id: 'a' },
  }), 'both');
  assert.equal(resolveEventDieTarget({ hasArcOutput: true, hasDailyCore: false, subState: 'finale_afterglow' }), 'arc');
  assert.equal(ORCH_EVENT_TARGET_LABELS.ambient, '外部局势');
  assert.equal(EVENT_TARGET_LABELS.both, '同步联动：故事链 + 日常火花');
});

test('O3 本地日常按阀位放行：escort 仅减法、blend 仅三轨、open 七轨；保底不泄漏禁用轨', () => {
  const gs = makeSettings({ dailySelectorMode: 'random' });
  const runtimeData = makeRuntime(gs);
  const probe = makeProbe();
  const attempts = {
    escort: { allowed: ['negativeConstraints'], must: [] },
    blend: { allowed: ['contrast', 'foreshadowing', 'negativeConstraints'], must: ['contrast', 'negativeConstraints'] },
    open: { allowed: ['cards', 'slots', 'furnace', 'contrast', 'foreshadowing', 'vectors', 'negativeConstraints'], must: ['cards', 'contrast'] },
  };
  for (const valveMode of ['escort', 'blend', 'open']) {
    let sawAny = false;
    for (let i = 0; i < 25; i += 1) {
      const cs = migrateChatState({ dailyEnabled: true, blocks: { ...ACTIVE_BLOCKS } });
      const out = planSingleTurn(cs, gs, runtimeData, probe, {
        valveMode,
        forceTrigger: true,
        rng: mulberry32(i + 900),
      });
      if (!out.triggered) continue;
      sawAny = true;
      const tracks = (out.items || []).map((item) => item.track);
      for (const track of tracks) {
        assert.ok(attempts[valveMode].allowed.includes(track), `${valveMode} 放行了禁用轨 ${track}`);
      }
      if (valveMode === 'escort') assert.ok(tracks.every((t) => t === 'negativeConstraints'));
    }
    assert.equal(sawAny, true, `${valveMode} 必须能产出题目`);
  }

  // 强制触发 + 全轨关闭的本地保底不能偷偷跨阀。
  const closedCards = migrateChatState({ dailyEnabled: true, blocks: { ...ACTIVE_BLOCKS } });
  const escortOut = planSingleTurn(closedCards, { ...gs, dailySubModules: ALL_SUBS }, runtimeData, probe, {
    valveMode: 'escort', forceTrigger: true, rng: mulberry32(7),
  });
  assert.ok(escortOut.triggered);
  assert.ok((escortOut.items || []).every((item) => item.track === 'negativeConstraints'));
});

test('O4 三合一大脑：blend 仅错频/伏笔/减法；escort 仅 B；open 六轨候选；全部严格 1 次 HTTP 且无 Zone D', async () => {
  const gs = makeSettings();
  const runtimeData = makeRuntime(gs);
  const host = makeHost();
  const probe = makeProbe(host);

  // blend：A(错频 5 + silence/noise) + B 10 + C 3 = 20
  {
    clearDecisionFailureCooldown();
    const { cs } = makeState(gs, { stageIndex: 1, turnsInBeat: 2, dueSeed: true });
    const { fetchImpl, calls } = mockDecision(() => 0.95);
    const res = await runDirectorBrain({
      host, chatState: cs, globalSettings: gs, runtimeData, probe, valveMode: 'blend', fetchImpl, rng: mulberry32(301),
    });
    assert.equal(calls.length, 1);
    const ids = Object.keys(calls[0].body.questions);
    assert.ok(ids.length <= 60);
    assert.equal(ids.filter((id) => id.startsWith('diag_')).length, 10);
    assert.equal(ids.filter((id) => id.startsWith('foreshadow_')).length, 3);
    assert.equal(ids.filter((id) => id.startsWith('daily_contrast_')).length, 5);
    assert.equal(ids.filter((id) => /^daily_(card|slot|furnace)_/.test(id)).length, 0);
    assert.ok(ids.includes('silence') && ids.includes('noise'));
    assert.ok(!ids.some((id) => /^arc|judge|zone_d/i.test(id)));
    assert.equal(res.meta.mode, '3-in-1');
    const tracks = res.singleDecision.items.map((item) => item.track).sort();
    assert.deepEqual(tracks, ['contrast', 'foreshadowing', 'negativeConstraints'].sort());
    assert.equal(res.xray.mode, '3-in-1');
    assert.equal(res.xray.diagnosis.applied, true);
    assert.equal(res.xray.foreshadowBranch.branch, 'warm');
  }

  // escort：只发 B 区 10 题；A/C 不发出，仍可只挂减法。
  {
    clearDecisionFailureCooldown();
    const { cs } = makeState(gs, { stageIndex: 0, turnsInBeat: 0, dueSeed: true });
    const { fetchImpl, calls } = mockDecision(() => 0.95);
    const res = await runDirectorBrain({
      host, chatState: cs, globalSettings: gs, runtimeData, probe, valveMode: 'escort', fetchImpl, rng: mulberry32(302),
    });
    assert.equal(calls.length, 1);
    const ids = Object.keys(calls[0].body.questions);
    assert.equal(ids.filter((id) => id.startsWith('diag_')).length, 10);
    assert.equal(ids.filter((id) => id.startsWith('daily_')).length, 0);
    assert.equal(ids.filter((id) => id.startsWith('foreshadow_')).length, 0);
    assert.deepEqual(res.singleDecision.items.map((item) => item.track), ['negativeConstraints']);
    assert.equal(res.xray.tracks.length, 0);
    assert.equal(res.xray.winner.track, 'negativeConstraints');
  }

  // open：A 区包含卡/槽/熔炉/错频四类候选，C 与 B 同轮并行。
  {
    clearDecisionFailureCooldown();
    const { cs } = makeState(gs, { stageIndex: 0, turnsInBeat: 1, dueSeed: true });
    const { fetchImpl, calls } = mockDecision(() => 0.95);
    const res = await runDirectorBrain({
      host, chatState: cs, globalSettings: gs, runtimeData, probe, valveMode: 'open', fetchImpl, rng: mulberry32(303),
    });
    assert.equal(calls.length, 1);
    const ids = Object.keys(calls[0].body.questions);
    assert.ok(ids.length <= 60);
    assert.ok(ids.some((id) => id.startsWith('daily_card_')));
    assert.ok(ids.some((id) => id.startsWith('daily_slot_')));
    assert.ok(ids.some((id) => id.startsWith('daily_furnace_')));
    assert.ok(ids.some((id) => id.startsWith('daily_contrast_')));
    assert.ok(ids.some((id) => id.startsWith('foreshadow_')));
    assert.ok(ids.some((id) => id.startsWith('diag_')));
    const tracks = new Set(res.singleDecision.items.map((item) => item.track));
    for (const track of ['cards', 'slots', 'furnace', 'contrast', 'foreshadowing', 'negativeConstraints']) {
      assert.ok(tracks.has(track), `open 六轨缺 ${track}: ${[...tracks]}`);
    }
  }
});

test('P1 决策管线严格 1 次 HTTP：1 HTTP / ≤60 题 / 五段总令 / 报告字段与 4KB；密钥不泄露', async () => {
  const gs = makeSettings();
  const runtimeData = makeRuntime(gs);
  const host = makeHost();
  const probe = makeProbe(host);
  const { cs } = makeState(gs, { stageIndex: 1, turnsInBeat: 2, dueSeed: false });
  clearDecisionFailureCooldown();
  assert.equal(isDecisionAvailable(gs), true);
  const { fetchImpl, calls } = mockDecision(() => 0.95);
  const result = await runDecisionPipeline({
    host, chatState: cs, globalSettings: gs, runtimeData, probe, type: 'normal',
    turnHistory: null, rng: mulberry32(401), fetchImpl,
  });
  assert.equal(calls.length, 1, '整轮生成只允许一次决策 HTTP');
  const ids = Object.keys(calls[0].body.questions);
  assert.ok(ids.length <= 60);
  assert.ok(!ids.some((id) => /^arc|judge|zone_d/i.test(id)));
  assert.equal(result.status, 'injected');
  assert.equal(result.valveMode, 'blend');
  assert.ok(result.cueText.length > 0);
  const report = result.report;
  assert.equal(report.composedPrompt, result.cueText);
  assert.equal(report.injectSlot.channel, 'user_tail');
  assert.equal(report.injectSlot.targetRole, 'user');
  assert.ok(['arc', 'daily', 'rules'].every((key) => result.decision.segments.some((s) => s.key === key)));
  for (const seg of result.decision.segments) {
    assert.equal(report.composedPrompt.slice(seg.start, seg.end), seg.text);
  }
  const meta = new Map(report.segmentsMeta.map((m) => [m.key, m]));
  assert.deepEqual([...meta.keys()].sort(), ['arc', 'daily', 'rules'].sort());
  assert.equal(meta.get('arc').source, '故事链 · 织布引擎');
  assert.equal(meta.get('daily').source, '日常 · 七板块');
  assert.equal(meta.get('rules').label, '导演守则');
  assert.equal(report.valveMode, 'blend');
  assert.equal(report.eventDieTarget, 'both');
  assert.ok(report.storyHandSummary.length > 0);
  assert.ok(report.dailySummary.length > 0);
  assert.equal(Object.hasOwn(report, 'rawCue'), false);
  assert.equal(report.deliveryCheck.attached, false);
  assert.equal(report.decisionXray.mode, '3-in-1');
  assert.ok(reportByteLength(report) < 4096, `报告超 4096B: ${reportByteLength(report)}`);
  assert.equal(JSON.stringify(report).includes('test-key-secret'), false, '报告不得泄露 API Key');
  assert.equal(result.cueText.includes('test-key-secret'), false, '提示词不得泄露 API Key');
  assert.equal(Object.hasOwn(result.decision, 'arcSwipePlan') && result.decision.arcSwipePlan !== null, false);
});

test('P2 五段总令：玩家裁决→主线→日常→事件走势→守则；占位符、偏移、球压与中性措辞', () => {
  const gs = makeSettings({ dailySelectorMode: 'random' });
  const runtimeData = makeRuntime(gs);
  const host = makeHost();
  const probe = makeProbe(host);
  const { cs, arc } = makeState(gs, { stageIndex: 1, turnsInBeat: 2, dueSeed: true });
  const arcDecision = buildArcTurnDecision(arc, LEX, { valveMode: 'open', isPureSolo: false });
  const daily = planSingleTurn(cs, gs, runtimeData, probe, {
    valveMode: 'open', forceTrigger: true, rng: mulberry32(500), guarantee: true,
  });
  const playerDice = {
    roll: 72, tierLabel: '顺势推进', tierShort: '顺势', tierCue: '行动更容易获得回应。',
    difficultyLabel: '标准', intent: '试探', mode: 'normal', modifier: 0, visibility: 'visible',
  };
  const eventDice = {
    roll: 31, tierLabel: '外部生变', tierShort: '生变', tierCue: '环境出现意外干扰。',
    difficultyLabel: '标准', mode: 'normal', modifier: 0, visibility: 'visible', track: 'event',
  };
  const composed = composeDirectorPrompt({
    arcDecision, singleDecision: daily, diceDecision: playerDice, eventDiceDecision: eventDice,
    eventDieTarget: 'both', valveMode: 'open', directiveStrength: 'standard',
  });
  const keys = composed.segments.map((s) => s.key);
  assert.deepEqual(keys, ['playerDice', 'arc', 'daily', 'eventDice', 'rules']);
  let cursor = 0;
  for (const seg of composed.segments) {
    assert.equal(seg.start, cursor);
    assert.equal(composed.fullText.slice(seg.start, seg.end), seg.text);
    cursor = seg.end + 1;
  }
  assert.equal(composed.fullText, composed.segments.map((s) => s.text).join('\n'));
  assert.ok(composed.fullText.includes('【玩家行动裁决】'));
  assert.ok(composed.fullText.includes('【宏观主线节奏】'));
  assert.ok(composed.fullText.includes('【事件走势判定】'));
  assert.ok(composed.fullText.includes('【导演守则】'));
  assert.ok(!/双方|两人/.test(composed.fullText), '中性措辞不得默认双方/两人');
  assert.ok(composed.fullText.includes('不预设人数'));
  assert.equal(composed.meta.segmentsMeta.length, 5);
  assert.equal(composed.meta.valveMode, 'open');
  assert.equal(composed.meta.preview, false);
  assert.equal(composed.meta.storyHandSummary, `主:${arcDecision.primaryCard.text.slice(0, 12)}｜${arcDecision.vectorCard.dimId}`);

  // 预览：尚未确定的轨道只显示占位符，不泄露任何真实内容。
  const preview = composeDirectorPrompt({
    preview: true,
    placeholders: { playerDice: true, eventDice: true, daily: true, dailyRules: true, eventTarget: true },
    valveMode: 'open',
  });
  assert.deepEqual(preview.segments.map((s) => s.key), ['playerDice', 'daily', 'eventDice', 'rules']);
  for (const seg of preview.segments) {
    assert.ok(seg.text.includes('[发送时动态抽选]'), `预览段 ${seg.key} 缺占位符`);
  }
  assert.ok(preview.segments.find((s) => s.key === 'eventDice').text.includes('锚定：[发送时动态抽选]'));
  assert.ok(preview.meta.placeholders.eventTarget);
  assert.ok(preview.meta.segmentsMeta.filter((m) => m.key !== 'rules').every((m) => m.placeholder === true));
  assert.ok(preview.segments.find((s) => s.key === 'rules').text.includes('[发送时动态抽选]'));
  assert.equal(composeCuePrompt({ singleDecision: daily, directiveStrength: 'standard' }), composeDirectorPrompt({ singleDecision: daily, directiveStrength: 'standard' }).fullText);
});

test('P3 球压 ≤25 字、兼容抢话零残留、温和锚定与纯独处视角', () => {
  const gs = makeSettings({ dailySelectorMode: 'random' });
  const runtimeData = makeRuntime(gs);
  const host = makeHost();
  const probe = makeProbe(host);
  const { cs, arc } = makeState(gs, { stageIndex: 0, turnsInBeat: 1, dueSeed: false });
  const restDecision = buildArcTurnDecision(arc, LEX, { valveMode: 'open' });
  assert.equal(restDecision.subState, 'play_rest');
  assert.ok(reportByteLength(restDecision.ballast) > 0);
  assert.ok(Array.from(restDecision.ballast).length <= 25);
  arc.arcGravity = '这是一条非常非常长的主线描述用来测试球压文本绝不会超过二十五个字符以上的限制要求';
  const longBallastDecision = buildArcTurnDecision(arc, LEX, { valveMode: 'open' });
  assert.ok(Array.from(longBallastDecision.ballast).length <= 25);
  const restPrompt = composeCuePrompt({ arcDecision: restDecision, singleDecision: null });
  assert.ok(restPrompt.includes('【暗流静默】'));
  assert.ok(!restPrompt.includes('【宏观主线节奏】'));
  assert.ok(!restPrompt.includes('🎬 结构任务'));

  // 纯独处事件锚定：isPureSolo 让事件骰口径追加单人视角。
  const soloArc = { ...restDecision, subState: 'play_weave', isPureSolo: true, primaryCard: { text: '独处时的细节' } };
  const soloPrompt = composeDirectorPrompt({
    arcDecision: soloArc,
    eventDiceDecision: { roll: 10, tierLabel: '微澜', tierCue: '环境轻变。', track: 'event' },
    eventDieTarget: 'arc',
  }).fullText;
  assert.ok(soloPrompt.includes('单人视角，用环境与心绪承载'));

  // 温和模块：banter_turn 在 both 态走温和锚定，导演守则写入温和口径。
  const gentleDaily = {
    triggered: true,
    moduleId: 'banter_turn',
    items: [{ track: 'cards', moduleId: 'banter_turn', title: '闲扯', text: '顺势抛一个轻松话题。', cueText: '顺势抛一个轻松话题。' }],
  };
  const gentle = composeDirectorPrompt({
    singleDecision: gentleDaily,
    eventDiceDecision: { roll: 55, tierLabel: '顺风', tierCue: '局面微变。', track: 'event' },
    eventDieTarget: 'both',
  });
  assert.ok(gentle.fullText.includes('温和联动：本轮事件只作用于'));
  assert.ok(gentle.fullText.includes(GENTLE_MODULE_HINTS.banter_turn));
  assert.ok(gentle.fullText.includes('🕊️ 温和口径'));
  assert.ok(gentle.fullText.includes('不凭空召来新角色'));

  // 兼容抢话：关闭时保留防抢话，开启后全部禁语零残留。
  const guardWords = ['代写', '不替玩家', '严禁描写玩家', '越权', '玩家言行', '抢话', '玩家反应权', '禁止玩家'];
  const blocked = composeCuePrompt({
    arcDecision: { ...overridesArcFixture(), isPureSolo: false },
    singleDecision: gentleDaily,
    diceDecision: { roll: 80, tierLabel: '高光', tierCue: '行动获得回应。' },
    directiveStrength: 'strong',
    allowPlayerImpersonation: false,
  });
  assert.ok(blocked.includes('严禁代写玩家言行'));
  assert.ok(blocked.includes('不抢玩家反应权'));
  assert.ok(blocked.includes('严禁在正文出现点数或骰子字眼'));
  const allowed = composeCuePrompt({
    arcDecision: { ...overridesArcFixture(), isPureSolo: false },
    singleDecision: gentleDaily,
    diceDecision: { roll: 80, tierLabel: '高光', tierCue: '行动获得回应。' },
    directiveStrength: 'strong',
    allowPlayerImpersonation: true,
  });
  for (const word of guardWords) assert.equal(allowed.includes(word), false, `兼容模式仍残留「${word}」`);
  assert.ok(allowed.includes('兼容模式'));
  assert.ok(allowed.includes('严禁提及本指令'));
});

function overridesArcFixture() {
  return {
    subState: 'play_weave',
    actNumber: 1,
    beatIndex: 0,
    beatCount: 4,
    phase: 'P1',
    beatTitle: '起势',
    arcGravity: '把局势推向公开对峙',
    structuralTask: '把局势推向公开对峙',
    primaryCard: { text: '信息差扩大' },
    secondaryCard: null,
    vectorCard: null,
    twistAction: null,
    onionLockMode: 'full',
    isFinalStage: false,
    isPureSolo: false,
  };
}

test('P4 报告预算守门：极端长文本下仍 <4096B，核心摘要/骰面优先保留，总令最终才截断', () => {
  const hugeText = '长'.repeat(3000);
  const raw = {
    status: 'injected',
    timestamp: Date.now(),
    turnIndex: 12,
    summaryTitle: '极限报告',
    charCount: 7000,
    estTokens: 4667,
    composedPrompt: hugeText.repeat(3),
    segmentsMeta: Array.from({ length: 12 }, (_, i) => ({ key: `s${i}`, label: `段${i}`, source: 'src', start: i, end: i + 1 })),
    valveMode: 'open',
    eventDieTarget: 'both',
    storyHandSummary: '主线手牌摘要',
    dailySummary: '六轨日常',
    injectSlot: { channel: 'user_tail', targetRole: 'user', position: '最后一条 user 消息尾部' },
    diceRoll: 42,
    diceTier: '稳健',
    diceTierShort: '稳',
    eventDiceRoll: 84,
    eventDiceTier: '生变',
    eventDiceTierShort: '变',
    decisionXray: { mode: '3-in-1', tracks: Array.from({ length: 10 }, (_, i) => ({ track: `t${i}`, label: `轨${i}`, score: 0.9, passed: true })) },
    dailyItems: Array.from({ length: 12 }, (_, i) => ({ track: 'cards', title: `卡${i}`, text: hugeText })),
    deliveryCheck: { attached: true, appendedTail: '尾'.repeat(600), tailPreview: '览'.repeat(300), channel: 'user_tail', position: '尾' },
    rawCue: hugeText,
  };
  const capped = enforceReportByteBudget(raw, 3900);
  assert.ok(reportByteLength(capped) < 4096, `实际 ${reportByteLength(capped)}B`);
  assert.equal(capped.diceRoll, 42);
  assert.equal(capped.eventDiceRoll, 84);
  assert.equal(capped.summaryTitle, '极限报告');
  assert.equal(Object.hasOwn(capped, 'rawCue'), false, '旧 rawCue 必须被预算压缩清除');
  assert.equal(capped.__composedPromptTrimmed, true, '极端情况最后才标记总令截断');
  assert.equal(capped.segmentsMeta.length, 0);
  assert.ok(capped.composedPrompt.length > 0);
  assert.equal(reportByteLength(enforceReportByteBudget({ status: 'skipped', composedPrompt: '' })), reportByteLength({ status: 'skipped', composedPrompt: '' }));
});

test('P5 全载流水线：A 六轨候选 + C 到期伏笔 + B 减法 + 双骰，一次 HTTP，报告仍 <4096B', async () => {
  const gs = makeSettings({
    dice: { playerDiceEnabled: true, eventDiceEnabled: true, visibilityMode: 'visible' },
  });
  const runtimeData = makeRuntime(gs);
  const host = makeHost();
  const probe = makeProbe(host);
  const { cs } = makeState(gs, { stageIndex: 0, turnsInBeat: 1, dueSeed: true });
  cs.diceAutoEveryTurn = true;
  clearDecisionFailureCooldown();
  const { fetchImpl, calls } = mockDecision(() => 0.95);
  const result = await runDecisionPipeline({
    host, chatState: cs, globalSettings: gs, runtimeData, probe, type: 'normal',
    turnHistory: null, rng: mulberry32(900), fetchImpl,
  });
  assert.equal(calls.length, 1, '全载仍只允许 1 次决策 HTTP');
  const ids = Object.keys(calls[0].body.questions);
  assert.ok(ids.length <= 60);
  assert.equal(result.valveMode, 'open');
  const tracks = new Set((result.decision.singleDecision?.items || []).map((item) => item.track));
  for (const track of ['cards', 'slots', 'furnace', 'contrast', 'foreshadowing', 'negativeConstraints']) {
    assert.ok(tracks.has(track), `全载六轨缺 ${track}`);
  }
  assert.ok(result.decision.diceDecision, '自动行动骰必须投出');
  assert.ok(result.decision.eventDiceDecision, '自动事件骰必须投出');
  assert.equal(result.decision.eventDieTarget, 'both');
  const report = result.report;
  assert.ok(reportByteLength(report) < 4096, `全载报告超 4KB: ${reportByteLength(report)}`);
  assert.ok(report.composedPrompt.length > 0);
  assert.equal(result.cueText.length > 0, true);
});
