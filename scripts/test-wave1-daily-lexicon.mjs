import test from 'node:test';
import assert from 'node:assert/strict';
import { loadBaseData, getMergedRuntimeData } from '../src/dataLoader.js';
import { createDefaultChatState, createDefaultGlobalSettings } from '../src/core/schema.js';
import { FATE_WEAVE_PACK_SCHEMA } from '../src/constants.js';
import { normalizeFateWeavePack } from '../src/core/workshopModel.js';
import { getMergedDailyLexicon, getMergedStoryLexicon } from '../src/core/lexiconRegistry.js';
import { planDailyLocal } from '../src/dailyDiversification.js';
import { planSingleTurn, previewNextDailyCue } from '../src/singleTurnEngine.js';

const base = await loadBaseData();

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PROBE = {
  turnCount: 3,
  isGroup: false,
  npcCount: null,
  presentNames: null,
  soloScene: false,
  affinityTier: null,
  lastUserIndex: 0,
  lastUserText: '我们继续聊聊吧。',
  lastUserHash: 'wave1',
};

function makeSettings({ subs = {}, rates = {} } = {}) {
  const gs = createDefaultGlobalSettings();
  gs.enabled = true;
  gs.triggerRate = 100;
  gs.moduleLockEnabled = false;
  gs.lockedModuleIds = [];
  gs.dailySelectorMode = 'random';
  // 允许正/负轮极性；测试通过 turnPolarity 锁定取值，或依赖确定性 rng 抽样两种轮次。
  gs.dailyNegativeRatio = 50;
  gs.dailyVectorEnabled = false;
  gs.dailyAudienceMode = 'duo';
  gs.dailySubModules = {
    cards: false, slots: false, furnace: false, contrast: false, foreshadowing: false, negativeConstraints: false,
    ...subs,
  };
  gs.dailyModuleRates = {
    cards: 0, slots: 0, furnace: 0, contrast: 0, foreshadowing: 0, negativeConstraints: 0,
    ...rates,
  };
  return gs;
}

function chatFor(moduleIds, cursors = {}) {
  const cs = createDefaultChatState();
  for (const id of Object.keys(cs.blocks || {})) cs.blocks[id] = 'off';
  for (const id of [].concat(moduleIds)) cs.blocks[id] = 'x2';
  cs.phaseCursors = { ...(cs.phaseCursors || {}), ...cursors };
  return cs;
}

// ---------------- 日常：阶段游标 / 主模块 ----------------

test('W1-D1 gateFor 读取真实 phaseCursors，解锁三个模块的后段分阶段卡（早期游标不外泄）', () => {
  const gs = makeSettings({ subs: { cards: true }, rates: { cards: 1 } });
  const runtime = getMergedRuntimeData(base, gs);
  const cases = [
    {
      moduleId: 'nsfw_play', cursor: 10, draws: 240,
      early: ['foreplay', 'sensory'], late: ['tempo', 'reversal', 'aftercare'], lateOnly: ['aftercare'],
    },
    {
      moduleId: 'edge_tease', cursor: 4, draws: 160,
      early: ['light_tease'], late: ['brink_tension'], lateOnly: ['brink_tension'],
    },
    {
      moduleId: 'combat_tactic', cursor: 4, draws: 400,
      early: ['opening', 'clash'], late: ['aftermath'], lateOnly: ['aftermath'],
    },
  ];
  for (const c of cases) {
    // 早期游标：只应命中前段阶段，确认过滤而非偶然。
    {
      const cs = chatFor(c.moduleId, { [c.moduleId]: 0 });
      const earlyPhases = new Set();
      let hits = 0;
      for (let i = 0; i < 60; i += 1) {
        const res = planSingleTurn(cs, gs, runtime, PROBE, {
          forceTrigger: true, rng: mulberry32(100 + i),
          turnPolarity: c.moduleId === 'combat_tactic' ? 'negative' : 'positive',
        });
        if (!res.triggered || !res.cardId) continue;
        hits += 1;
        assert.equal(res.moduleId, c.moduleId);
        assert.ok(c.early.includes(res.phase), `${c.moduleId} 早期游标命中非法阶段 ${res.phase}`);
        earlyPhases.add(res.phase);
      }
      assert.ok(hits > 0, `${c.moduleId} 早期游标应能出卡`);
      assert.ok(![...earlyPhases].some((p) => c.lateOnly.includes(p)), `${c.moduleId} 早期游标不应命中后段阶段`);
    }

    // 后段游标：必须命中后段，且后段专属阶段稳定出现。
    {
      const cs = chatFor(c.moduleId, { [c.moduleId]: c.cursor });
      const before = { ...cs.phaseCursors };
      const phases = new Set();
      let hits = 0;
      for (let i = 0; i < c.draws; i += 1) {
        const res = planSingleTurn(cs, gs, runtime, PROBE, {
          forceTrigger: true, rng: mulberry32(1000 + i),
          turnPolarity: c.moduleId === 'combat_tactic' ? 'negative' : 'positive',
        });
        if (!res.triggered || !res.cardId) continue;
        hits += 1;
        assert.equal(res.moduleId, c.moduleId);
        assert.ok(c.late.includes(res.phase), `${c.moduleId} 后段游标(${c.cursor})命中非法阶段 ${res.phase}`);
        phases.add(res.phase);
      }
      assert.ok(hits >= c.draws * 0.5, `${c.moduleId} 后段游标应稳定出卡，实际 ${hits}/${c.draws}`);
      for (const p of c.lateOnly) assert.ok(phases.has(p), `${c.moduleId} 后段游标未命中后段阶段 ${p}`);
      assert.deepEqual(cs.phaseCursors, before, 'planSingleTurn 不应自行推进/改写 phaseCursors');

      // 同一后的游标走 previewNextDailyCue（open）也必须拿到后段卡，而不是只看 planSingleTurn。
      let previewHit = false;
      for (let i = 0; i < 160 && !previewHit; i += 1) {
        const preview = previewNextDailyCue(cs, gs, runtime, { rng: mulberry32(7000 + i), probe: PROBE });
        if (!preview || !preview.cardId) continue;
        assert.equal(preview.moduleId, c.moduleId);
        assert.ok(c.late.includes(preview.phase), `${c.moduleId} 预览命中非法阶段 ${preview.phase}`);
        previewHit = true;
      }
      assert.ok(previewHit, `${c.moduleId} 预览未拿到后段卡`);
    }
  }
});

test('W1-D2 护航仅开 combat_tactic：真实主模块排除 sub_11/sub_13/sub_22/sub_24，且不误伤其他约束', () => {
  const gs = makeSettings({ subs: { cards: true, negativeConstraints: true }, rates: { cards: 0, negativeConstraints: 1 } });
  const runtime = getMergedRuntimeData(base, gs);
  const allConstraints = base.singleTurnPool.negativeConstraints;
  const excluded = new Set(allConstraints.filter((c) => (c.excludeModules || []).includes('combat_tactic')).map((c) => c.id));
  assert.deepEqual([...excluded].sort(), ['sub_11', 'sub_13', 'sub_22', 'sub_24']);
  const cs = chatFor('combat_tactic', { combat_tactic: 4 });
  const seen = new Map();
  for (let i = 0; i < 300; i += 1) {
    const res = planSingleTurn(cs, gs, runtime, PROBE, {
      forceTrigger: true, escort: true, rng: mulberry32(20000 + i), turnPolarity: 'positive',
    });
    assert.ok(res.triggered, `护航第 ${i} 次未触发`);
    const item = (res.items || []).find((x) => x.track === 'negativeConstraints');
    assert.ok(item, `护航第 ${i} 次未产出约束轨`);
    const subtractionId = item.subtraction?.id || res.subtraction?.id;
    assert.ok(subtractionId, `护航第 ${i} 次缺少 subtraction.id`);
    seen.set(subtractionId, (seen.get(subtractionId) || 0) + 1);
    assert.ok(!excluded.has(subtractionId), `护航第 ${i} 次命中被 combat_tactic 排除的约束 ${subtractionId}`);
  }
  assert.ok(seen.size >= 20, `抽样覆盖约束过少（${seen.size}），无法证明未误禁其他模块`);
  assert.ok((seen.get('sub_01') || 0) > 0, '未排除 combat_tactic 的 sub_01 应仍可命中');
  assert.ok((seen.get('sub_05') || 0) > 0, '未排除 combat_tactic 的 sub_05 应仍可命中');
  // 其它护卫模块：life_friction 自身没有排除约束，combat_tactic 专属排除约束在它场景下必须仍可出现（证明没有错误禁止其它模块）。
  const lifeExcluded = new Set(allConstraints.filter((c) => (c.excludeModules || []).includes('life_friction')).map((c) => c.id));
  {
    const csLife = chatFor('life_friction', { life_friction: 0 });
    const lifeSeen = new Map();
    for (let i = 0; i < 180; i += 1) {
      const res = planSingleTurn(csLife, gs, runtime, PROBE, {
        forceTrigger: true, escort: true, rng: mulberry32(30000 + i), turnPolarity: 'positive',
      });
      assert.ok(res.triggered);
      const item = (res.items || []).find((x) => x.track === 'negativeConstraints');
      assert.ok(item);
      const id = item.subtraction?.id || res.subtraction?.id;
      lifeSeen.set(id, (lifeSeen.get(id) || 0) + 1);
      assert.ok(!lifeExcluded.has(id), `life_friction 护航误命中自身排除约束 ${id}`);
    }
    assert.ok(lifeSeen.size >= 20, 'life_friction 护航抽样覆盖过少');
    // combat_tactic 的排除约束在 life_friction 场景下不应被误禁。
    const combatOnlyExcluded = [...excluded].filter((id) => !lifeExcluded.has(id));
    assert.ok(combatOnlyExcluded.length > 0);
    assert.ok(combatOnlyExcluded.some((id) => (lifeSeen.get(id) || 0) > 0), '其它模块不应继承 combat_tactic 的排除约束');
  }
  // nsfw_play 自身声明排除 sub_01/sub_02/sub_03：这些约束必须对该主模块生效，其余约束不应被误禁。
  const nsfwExcluded = new Set(allConstraints.filter((c) => (c.excludeModules || []).includes('nsfw_play')).map((c) => c.id));
  assert.ok(nsfwExcluded.size > 0, '真实词库应存在排除 nsfw_play 的约束');
  {
    const csNsfw = chatFor('nsfw_play', { nsfw_play: 10 });
    const nsfwSeen = new Map();
    for (let i = 0; i < 180; i += 1) {
      const res = planSingleTurn(csNsfw, gs, runtime, PROBE, {
        forceTrigger: true, escort: true, rng: mulberry32(35000 + i), turnPolarity: 'positive',
      });
      assert.ok(res.triggered);
      const item = (res.items || []).find((x) => x.track === 'negativeConstraints');
      assert.ok(item);
      const id = item.subtraction?.id || res.subtraction?.id;
      assert.ok(!nsfwExcluded.has(id), `nsfw_play 护航误命中自身排除约束 ${id}`);
      nsfwSeen.set(id, (nsfwSeen.get(id) || 0) + 1);
    }
    assert.ok(nsfwSeen.size >= 20, 'nsfw_play 护航抽样覆盖过少');
    assert.ok([...nsfwSeen.keys()].some((id) => !nsfwExcluded.has(id)), 'nsfw_play 不应误禁其它约束');
  }
});

test('W1-D3 open 模式约束以卡片阶段真实主模块为准 + 保底路径同样解析真实主模块', () => {
  // open：combat_tactic + life_friction 双开；卡片轨先确定主模块，约束轨必须按该模块过滤。
  const gs = makeSettings({
    subs: { cards: true, negativeConstraints: true },
    rates: { cards: 1, negativeConstraints: 1 },
  });
  const runtime = getMergedRuntimeData(base, gs);
  const allConstraints = base.singleTurnPool.negativeConstraints;
  const combatExcluded = new Set(allConstraints.filter((c) => (c.excludeModules || []).includes('combat_tactic')).map((c) => c.id));
  const cs = chatFor(['combat_tactic', 'life_friction'], { combat_tactic: 4, life_friction: 0 });
  const cardsByModule = new Map();
  let pairHits = 0;
  for (let i = 0; i < 240; i += 1) {
    // 不锁 turnPolarity：roll 决定正/负轮，combat_tactic（负向卡）与 life_friction（正向卡）均应自然出现。
    const res = planSingleTurn(cs, gs, runtime, PROBE, { forceTrigger: true, rng: mulberry32(40000 + i) });
    if (!res.triggered || !res.cardId) continue;
    const cardModule = res.moduleId;
    const cardTrack = (res.items || []).find((x) => x.track === 'cards');
    const subTrack = (res.items || []).find((x) => x.track === 'negativeConstraints');
    assert.ok(cardTrack, '卡片轨应存在');
    assert.equal(cardTrack.moduleId, cardModule);
    if (!subTrack) continue;
    const subId = subTrack.subtraction?.id || res.subtraction?.id;
    cardsByModule.set(cardModule, (cardsByModule.get(cardModule) || 0) + 1);
    pairHits += 1;
    if (cardModule === 'combat_tactic') {
      assert.ok(!combatExcluded.has(subId), `卡片主模块 combat_tactic 时不应命中排除约束 ${subId}`);
    } else {
      assert.equal(cardModule, 'life_friction');
      assert.ok(!(allConstraints.find((c) => c.id === subId)?.excludeModules || []).includes('life_friction'), `life_friction 主模块不应命中排除它的约束 ${subId}`);
    }
  }
  assert.ok(pairHits >= 80, `open 双轨有效配对数过少：${pairHits}`);
  assert.ok((cardsByModule.get('combat_tactic') || 0) > 0, '双模块应抽到 combat_tactic 卡片');
  assert.ok((cardsByModule.get('life_friction') || 0) > 0, '双模块应抽到 life_friction 卡片');

  // 保底路径：正常约束触发条件不成立时，由 guaranteeOneTrack 挑选约束轨；ctx.primary 仍须为真实主模块。
  {
    const gs2 = makeSettings({ subs: { cards: false, negativeConstraints: true }, rates: { cards: 0, negativeConstraints: 0 } });
    const runtime2 = getMergedRuntimeData(base, gs2);
    const cs2 = chatFor('combat_tactic', { combat_tactic: 4 });
    let guaranteed = 0;
    for (let i = 0; i < 200; i += 1) {
      const res = planDailyLocal({
        chatState: cs2, globalSettings: gs2, runtimeData: runtime2, probe: PROBE,
        rng: mulberry32(50000 + i), forceTrigger: true, escort: true, guarantee: true, turnPolarity: 'positive',
      });
      if (!res.triggered) continue;
      guaranteed += 1;
      const item = (res.items || []).find((x) => x.track === 'negativeConstraints');
      assert.ok(item, '保底应产出约束轨');
      const subId = item.subtraction?.id || res.subtraction?.id;
      assert.ok(!combatExcluded.has(subId), `保底路径命中 combat_tactic 排除约束 ${subId}`);
    }
    assert.ok(guaranteed >= 150, `保底路径触发过少：${guaranteed}/200`);
  }
});

// ---------------- 词库注册表：禁用自定义包 ----------------

const PACK_TAG = {
  disabled: '【禁用包】',
  a: '【A启用】',
  b: '【B禁用】',
};

function makePack(packId, enabled, tag) {
  const cid = `cm_${packId}`;
  const themeId = `XM_${packId}`;
  const sharedTable = '测试共用词表';
  const ownTable = `测试词表_${packId}`;
  return {
    schema: FATE_WEAVE_PACK_SCHEMA,
    packId,
    name: `${tag} Wave1 包`,
    version: '1.0.0',
    enabled,
    daily: {
      customModules: [{
        id: cid, name: `${tag} 自定义大类`, icon: '🧪', color: '#888888',
        domains: ['life'], description: 'wave1 禁用包测试',
      }],
      cards: [
        { id: `${cid}_01`, moduleId: cid, title: `${tag} 自定义卡`, text: `${tag} 自定义大类卡内容`, level: 'L1', intensity: 1, mood: 'quiet' },
        { id: 'life_friction_01', moduleId: 'life_friction', title: `${tag} 覆盖生活摩擦`, text: `${tag} 覆盖 life_friction_01 正文`, level: 'L1', intensity: 2, mood: 'quiet' },
      ],
      slotTables: {
        [sharedTable]: [`${tag} 共用词表条目`],
        [ownTable]: [`${tag} 独立词表条目`],
      },
      slots: [{ id: 'tpl_01', name: `${tag} 覆盖模板`, template: `${tag} 覆盖 tpl_01 {{slot:日常微触发}}`, domains: ['life'], allowSolo: true }],
      furnaces: [{ id: `furn_${packId}`, name: `${tag} 熔炉`, action: ['推', '拉', '看', '收'], image: ['灯', '雨', '茶', '风'], actionGroups: ['G1', 'G1', 'G2', 'G2'], imageGroups: ['G1', 'G1', 'G2', 'G2'], domains: ['life'] }],
      contrasts: [{ id: 'dis_01', title: `${tag} 覆盖错频`, container: '容器', payload: '载荷', cue: `${tag} 覆盖 dis_01 提示`, domains: ['life'] }],
      foreshadowings: [{
        id: 'seed_01', name: `${tag} 覆盖伏笔`, minDelay: 2, maxDelay: 5,
        stage1: `${tag} 覆盖 seed_01 一阶段`, stage2: `${tag} 覆盖 seed_01 二阶段`,
        branches: { warm: `${tag}暖`, comedic: `${tag}喜`, suspense: `${tag}悬`, ferment: `${tag}酵`, stalemate: `${tag}僵`, erupt: `${tag}爆` },
        domains: ['life'],
      }],
      negatives: [{
        id: 'sub_01', label: `${tag} 覆盖禁令`, symptomPrompt: '症状', constraintText: `${tag} 覆盖 sub_01 约束`,
        domains: ['life'], excludeModules: ['life_friction'], polarity: '*', audience: 'solo_ok',
      }],
      vectors: [{ id: 'F01', name: `${tag} 覆盖镜头`, weight: 9, guide: `${tag} 覆盖 F01 引导`, polarity: '*', audience: 'solo_ok' }],
    },
    storyArc: {
      customThemes: [{
        id: themeId, name: `${tag} 自定义题材`, familyName: '测试', intensity: 'tension', domains: ['life'],
        allowSolo: false, description: 'wave1 故事题材',
        phases: { P1: [{ id: `${themeId}_P1_001`, phase: 'P1', text: `${tag} 自定义题材 P1 卡` }], P2: [], P3: [], P4: [] },
      }],
      themeCards: [
        { id: 'M01_P1_001', moduleId: 'M01', phase: 'P1', text: `${tag} 覆盖 M01_P1_001 正文` },
        { id: `${themeId}_P2_001`, moduleId: themeId, phase: 'P2', text: `${tag} 自定义题材 P2 卡` },
      ],
      vectors: [
        { id: 'V01_001', dimensionId: 'V01', text: `${tag} 覆盖 V01_001 文本` },
        { id: `VW_${packId}`, name: `${tag} 自定义镜头`, vectors: [{ id: `VW_${packId}_001`, text: `${tag} 自定义镜头文本` }] },
      ],
      skeletons: [{
        id: `sk_${packId}`, name: `${tag} 骨架`, title: `${tag} 四拍骨架`, rhythm: '起承转合', defaultEndingTone: 'return_normal',
        beats: ['P1', 'P2', 'P3', 'P4'].map((phase, i) => ({ beatIndex: i, phase, title: `拍${i + 1}`, structuralTask: '任务', vectorAffinity: ['V01'], onionLockMode: 'full', isTwistAnchor: false })),
      }],
      blueprints: [{ id: `bp_${packId}`, name: `${tag} 蓝图`, skeletonId: `sk_${packId}`, themes: [{ id: 'M01', primary: true }] }],
      twists: [{ id: `tw_${packId}`, name: `${tag} 暗牌`, lifecycle: 'two_stage', intensity: 'tension', allowSolo: false, seedCue: `${tag} 种子`, revealCue: `${tag} 揭晓` }],
      endingTones: [{ id: `tone_${packId}`, name: `${tag} 尾声`, icon: '🧪', cue: `${tag} 收束` }],
      gravityRefs: [{ id: `gr_${packId}`, group: 'custom', groupName: `${tag} 参考组`, text: `${tag} 重力参考` }],
      customSubplots: [{ id: `sp_${packId}`, title: `${tag} 支线`, content: `${tag} 支线内容` }],
    },
  };
}

function withPacks(...packs) {
  const gs = createDefaultGlobalSettings();
  for (const p of packs) gs.workshop.packs.push(normalizeFateWeavePack({ ...p, enabled: p.enabled === true }));
  return gs;
}

function activeDaily(gs) {
  return getMergedDailyLexicon(base, gs, { activeOnly: true });
}
function fullDaily(gs) {
  return getMergedDailyLexicon(base, gs, { activeOnly: false });
}
function activeStory(gs) {
  return getMergedStoryLexicon(base.storyLexicon, gs, { activeOnly: true });
}
function fullStory(gs) {
  return getMergedStoryLexicon(base.storyLexicon, gs, { activeOnly: false });
}

function dailySnapshot(lex) {
  const pick = (x) => JSON.parse(JSON.stringify({
    id: x.id, text: x.text, title: x.title, cue: x.cue, name: x.name,
    stage1: x.stage1, stage2: x.stage2, branches: x.branches,
    template: x.template, guide: x.guide, weight: x.weight,
    polarity: x.polarity, audience: x.audience, _source: x._source,
  }));
  return {
    modules: lex.modules
      .map((m) => ({
        id: m.id,
        cards: m.cards.map((c) => ({ id: c.id, title: c.title, text: c.text, polarity: c.polarity, audience: c.audience, _source: c._source })),
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    gravityDimensions: lex.gravityDimensions.map(pick).sort((a, b) => a.id.localeCompare(b.id)),
    delayedSeeds: lex.delayedSeeds.map(pick).sort((a, b) => a.id.localeCompare(b.id)),
    contrastFormulas: lex.contrastFormulas.map(pick).sort((a, b) => a.id.localeCompare(b.id)),
    negativeConstraints: lex.negativeConstraints.map(pick).sort((a, b) => a.id.localeCompare(b.id)),
    slotTemplates: lex.slotTemplates.map(pick).sort((a, b) => a.id.localeCompare(b.id)),
    slotBanks: JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(lex.slotBanks || {}).sort(([a], [b]) => a.localeCompare(b))))),
    furnaceIds: Object.keys(lex.furnace || {}).sort(),
  };
}

function storySnapshot(lex) {
  const phases = (m) => Object.fromEntries(['P1', 'P2', 'P3', 'P4'].map((p) => [
    p,
    (m.phases?.[p] || []).map((c) => ({ id: c.id, text: c.text, phase: c.phase, _source: c._source })),
  ]));
  return {
    modules: lex.modules
      .map((m) => ({ id: m.id, phases: phases(m) }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    customThemes: (lex.customThemes || []).map((m) => ({ id: m.id, phases: phases(m) })).sort((a, b) => a.id.localeCompare(b.id)),
    dimensions: lex.dimensions
      .map((d) => ({ id: d.id, count: d.count, vectors: (d.vectors || []).map((v) => ({ id: v.id, text: v.text, _source: v._source })) }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    skeletons: (lex.skeletons || []).map((x) => ({ id: x.id, name: x.name })).sort((a, b) => a.id.localeCompare(b.id)),
    blueprints: (lex.blueprints || []).map((x) => ({ id: x.id, name: x.name })).sort((a, b) => a.id.localeCompare(b.id)),
    twists: (lex.twists || []).map((x) => ({ id: x.id, name: x.name })).sort((a, b) => a.id.localeCompare(b.id)),
    endingTones: (lex.endingTones || []).map((x) => ({ id: x.id, name: x.name })).sort((a, b) => a.id.localeCompare(b.id)),
    gravityReferences: (lex.gravityReferences || []).map((x) => ({ id: x.id, text: x.text })).sort((a, b) => a.id.localeCompare(b.id)),
    customSubplots: (lex.customSubplots || []).map((x) => ({ id: x.id, title: x.title, content: x.content })).sort((a, b) => a.id.localeCompare(b.id)),
  };
}

function officialTargetsDaily() {
  const lf = base.singleTurnPool.modules.find((m) => m.id === 'life_friction').cards.find((c) => c.id === 'life_friction_01');
  const cardText = lf.text;
  return {
    cardText,
    byId: (lex, key, id) => lex[key].find((x) => x.id === id),
  };
}

test('W1-L1 禁用包不污染 active 词库（M01 15/V01 100 与生活摩擦/五件套/F01 完好），管理视图仍可见禁用包', () => {
  const baselineDaily = dailySnapshot(activeDaily(withPacks()));
  const baselineStory = storySnapshot(activeStory(withPacks()));
  assert.equal(baselineStory.modules.find((m) => m.id === 'M01').phases.P1.length, 15);
  assert.equal(baselineStory.modules.find((m) => m.id === 'M01').phases.P1[0].id, 'M01_P1_001');
  assert.equal(baselineStory.dimensions.find((d) => d.id === 'V01').vectors.length, 100);

  const disabledPack = makePack('wave1_disabled', false, PACK_TAG.disabled);
  const gs = withPacks(disabledPack);
  assert.equal(gs.workshop.packs.find((p) => p.packId === 'wave1_disabled').enabled, false);

  // activeOnly 100% 与无包官方一致：无覆盖、无删除、无禁用条目残留。
  const dActive = activeDaily(gs);
  const sActive = activeStory(gs);
  assert.deepEqual(dailySnapshot(dActive), baselineDaily, '禁用包不得改变任何 active 日常条目');
  assert.deepEqual(storySnapshot(sActive), baselineStory, '禁用包不得改变任何 active 故事条目');

  // 逐点断言官方条目源与正文。
  const tf = base.furnaceAndSlots;
  const pool = base.singleTurnPool;
  const targets = [
    ['gravityDimensions', 'F01', 'guide', pool.gravityDimensions.find((x) => x.id === 'F01').guide],
    ['delayedSeeds', 'seed_01', 'stage1', pool.delayedSeeds.find((x) => x.id === 'seed_01').stage1],
    ['contrastFormulas', 'dis_01', 'cue', pool.contrastFormulas.find((x) => x.id === 'dis_01').cue],
    ['negativeConstraints', 'sub_01', 'constraintText', pool.negativeConstraints.find((x) => x.id === 'sub_01').constraintText],
    ['slotTemplates', 'tpl_01', 'template', tf.slotTemplates.find((x) => x.id === 'tpl_01').template],
  ];
  for (const [key, id, field, expect] of targets) {
    const item = dActive[key].find((x) => x.id === id);
    assert.ok(item, `active 缺少官方 ${key}/${id}`);
    assert.equal(item._source, 'official', `${key}/${id} 应保持官方来源`);
    assert.equal(item[field], expect, `${key}/${id} 不得被禁用包覆盖`);
    assert.ok(!String(item[field]).includes(PACK_TAG.disabled));
  }
  const lfCard = dActive.modules.find((m) => m.id === 'life_friction').cards.find((c) => c.id === 'life_friction_01');
  assert.ok(lfCard && lfCard._source === 'official');
  assert.equal(lfCard.text, officialTargetsDaily().cardText);
  assert.ok(!lfCard.text.includes(PACK_TAG.disabled));
  // 禁用包的 custom module / 独占 slot bank / furnace 不进入 active。
  assert.ok(!dActive.modules.some((m) => m.id === 'cm_wave1_disabled'));
  assert.ok(!dActive.customModules.some((m) => m.id === 'cm_wave1_disabled'));
  assert.ok(!Object.prototype.hasOwnProperty.call(dActive.slotBanks, '测试词表_wave1_disabled'));
  assert.ok(!Object.prototype.hasOwnProperty.call(dActive.furnace, 'furn_wave1_disabled'));
  // 故事：M01 主题卡、V01 向量、自定义题材/镜头/资产不进入 active。
  const m01Active = sActive.modules.find((m) => m.id === 'M01');
  assert.equal(m01Active.phases.P1.length, 15, 'M01 phase1 应保持 15 张');
  assert.ok(m01Active.phases.P1.every((c) => c._source === 'official'));
  assert.equal(m01Active.phases.P1.find((c) => c.id === 'M01_P1_001').text, base.storyLexicon.modules.find((m) => m.id === 'M01').phases.P1.find((c) => c.id === 'M01_P1_001').text);
  const v01Active = sActive.dimensions.find((d) => d.id === 'V01');
  assert.equal(v01Active.vectors.length, 100, 'V01 向量应保持 100 条');
  assert.ok(v01Active.vectors.every((v) => v._source === 'official'));
  assert.equal(v01Active.vectors.find((v) => v.id === 'V01_001').text, base.storyLexicon.dimensions.find((d) => d.id === 'V01').vectors.find((v) => v.id === 'V01_001').text);
  assert.ok(!sActive.modules.some((m) => m.id === 'XM_wave1_disabled'));
  assert.ok(!sActive.customThemes.some((m) => m.id === 'XM_wave1_disabled'));
  assert.ok(!sActive.dimensions.some((d) => d.id === 'VW_wave1_disabled'));
  assert.ok(!sActive.skeletons.some((x) => x.id === 'sk_wave1_disabled'));
  assert.ok(!sActive.blueprints.some((x) => x.id === 'bp_wave1_disabled'));
  assert.ok(!sActive.twists.some((x) => x.id === 'tw_wave1_disabled'));
  assert.ok(!sActive.endingTones.some((x) => x.id === 'tone_wave1_disabled'));
  assert.ok(!sActive.gravityReferences.some((x) => x.id === 'gr_wave1_disabled'));
  assert.ok(!sActive.customSubplots.some((x) => x.id === 'sp_wave1_disabled'));

  // 管理视图（非 activeOnly）：禁用包本身及独占条目仍可管理，但不得覆盖官方内容。
  const dFull = fullDaily(gs);
  const sFull = fullStory(gs);
  assert.ok(dFull._meta.installedPackIds.includes('wave1_disabled'), '管理视图应仍能列出禁用包');
  assert.equal(gs.workshop.packs.find((p) => p.packId === 'wave1_disabled').enabled, false);
  const cmFull = dFull.customModules.find((m) => m.id === 'cm_wave1_disabled');
  assert.ok(cmFull && cmFull._disabled === true, '全量视图应保留禁用自定义大类并标记 _disabled');
  const cmMod = dFull.modules.find((m) => m.id === 'cm_wave1_disabled');
  assert.ok(cmMod && cmMod._disabled === true);
  assert.ok(cmMod.cards.some((c) => c.id === 'cm_wave1_disabled_01' && c._disabled === true));
  assert.equal(dFull.furnace.furn_wave1_disabled?._disabled, true);
  assert.ok(dFull.slotBanks['测试词表_wave1_disabled']?.includes(`${PACK_TAG.disabled} 独立词表条目`));
  // 共用词表在本次快照里仅由禁用包提供，因此全量管理视图保留其禁用占位是预期行为；active 已在上方验证不含该词表。
  assert.ok(dFull.gravityDimensions.find((x) => x.id === 'F01')._source === 'official');
  assert.ok(!dFull.gravityDimensions.find((x) => x.id === 'F01').guide.includes(PACK_TAG.disabled));
  assert.ok(dFull.modules.find((m) => m.id === 'life_friction').cards.find((c) => c.id === 'life_friction_01').text === officialTargetsDaily().cardText);
  assert.ok(dFull.negativeConstraints.find((x) => x.id === 'sub_01').constraintText === base.singleTurnPool.negativeConstraints.find((x) => x.id === 'sub_01').constraintText);
  const themeFull = sFull.customThemes.find((m) => m.id === 'XM_wave1_disabled');
  assert.ok(themeFull && themeFull._disabled === true, '全量视图应保留禁用自定义题材');
  assert.ok(themeFull.phases.P1.some((c) => c.id === 'XM_wave1_disabled_P1_001' && c._disabled === true));
  assert.equal(sFull.modules.find((m) => m.id === 'M01').phases.P1.length, 15);
  assert.equal(sFull.modules.find((m) => m.id === 'M01').phases.P1.find((c) => c.id === 'M01_P1_001')._source, 'official');
  assert.equal(sFull.dimensions.find((d) => d.id === 'V01').vectors.length, 100);
  assert.equal(sFull.dimensions.find((d) => d.id === 'VW_wave1_disabled')?._disabled, true);
  assert.equal(sFull.skeletons.find((x) => x.id === 'sk_wave1_disabled')?._disabled, true);
  assert.equal(sFull.blueprints.find((x) => x.id === 'bp_wave1_disabled')?._disabled, true);
  assert.equal(sFull.twists.find((x) => x.id === 'tw_wave1_disabled')?._disabled, true);
  assert.equal(sFull.endingTones.find((x) => x.id === 'tone_wave1_disabled')?._disabled, true);
  assert.equal(sFull.gravityReferences.find((x) => x.id === 'gr_wave1_disabled')?._disabled, true);
});

test('W1-L2 优先级 官方 < 官方覆盖 < 按序启用自定义包；禁用包不遮挡更早启用包，重启用完整恢复', () => {
  // 基线：无包官方。
  const gsOfficial = withPacks();
  const officialD = dailySnapshot(activeDaily(gsOfficial));
  const officialS = storySnapshot(activeStory(gsOfficial));

  // 官方覆盖基线。
  const gsOverride = withPacks();
  gsOverride.workshop.officialOverrides.daily = {
    'card:life_friction_01': { text: '【官方覆盖】life_friction_01' },
    'vector:F01': { guide: '【官方覆盖】F01' },
    'negativeConstraint:sub_01': { constraintText: '【官方覆盖】sub_01' },
    'delayedSeed:seed_01': { stage1: '【官方覆盖】seed_01' },
    'contrast:dis_01': { cue: '【官方覆盖】dis_01' },
    'slot:tpl_01': { template: '【官方覆盖】tpl_01 {{slot:日常微触发}}' },
  };
  gsOverride.workshop.officialOverrides.storyArc = {
    'themeCard:M01_P1_001': { text: '【官方覆盖】M01_P1_001' },
    'vector:V01_001': { text: '【官方覆盖】V01_001' },
  };
  const overrideD = activeDaily(gsOverride);
  const overrideS = activeStory(gsOverride);
  const expectDailyOverride = {
    cardText: '【官方覆盖】life_friction_01',
    F01: '【官方覆盖】F01',
    sub_01: '【官方覆盖】sub_01',
    seed_01: '【官方覆盖】seed_01',
    dis_01: '【官方覆盖】dis_01',
    tpl_01: '【官方覆盖】tpl_01 {{slot:日常微触发}}',
  };
  assert.equal(overrideD.modules.find((m) => m.id === 'life_friction').cards.find((c) => c.id === 'life_friction_01').text, expectDailyOverride.cardText);
  assert.equal(overrideD.gravityDimensions.find((x) => x.id === 'F01').guide, expectDailyOverride.F01);
  assert.equal(overrideD.negativeConstraints.find((x) => x.id === 'sub_01').constraintText, expectDailyOverride.sub_01);
  assert.equal(overrideD.delayedSeeds.find((x) => x.id === 'seed_01').stage1, expectDailyOverride.seed_01);
  assert.equal(overrideD.contrastFormulas.find((x) => x.id === 'dis_01').cue, expectDailyOverride.dis_01);
  assert.equal(overrideD.slotTemplates.find((x) => x.id === 'tpl_01').template, expectDailyOverride.tpl_01);
  assert.equal(overrideS.modules.find((m) => m.id === 'M01').phases.P1.find((c) => c.id === 'M01_P1_001').text, '【官方覆盖】M01_P1_001');
  assert.equal(overrideS.dimensions.find((d) => d.id === 'V01').vectors.find((v) => v.id === 'V01_001').text, '【官方覆盖】V01_001');
  assert.equal(overrideS.modules.find((m) => m.id === 'M01').phases.P1.length, 15);
  assert.equal(overrideS.dimensions.find((d) => d.id === 'V01').vectors.length, 100);
  const overrideDsnap = dailySnapshot(overrideD);
  const overrideSsnap = storySnapshot(overrideS);

  // 官方覆盖 + 已启用 A + 禁用 B：启用 A 应高于官方覆盖；禁用 B 不得遮挡 A，也不得改变官方覆盖条目。
  const packA = makePack('wave1_a', true, PACK_TAG.a);
  const packB = makePack('wave1_b', false, PACK_TAG.b);
  const gs = withPacks();
  gs.workshop.officialOverrides.daily = JSON.parse(JSON.stringify(gsOverride.workshop.officialOverrides.daily));
  gs.workshop.officialOverrides.storyArc = JSON.parse(JSON.stringify(gsOverride.workshop.officialOverrides.storyArc));
  gs.workshop.packs.push(normalizeFateWeavePack(packA));
  gs.workshop.packs.push(normalizeFateWeavePack(packB));

  const assertCustom = (d, s, tag, label) => {
    assert.equal(d.modules.find((m) => m.id === 'life_friction').cards.find((c) => c.id === 'life_friction_01').text, `${tag} 覆盖 life_friction_01 正文`, label);
    assert.equal(d.gravityDimensions.find((x) => x.id === 'F01').guide, `${tag} 覆盖 F01 引导`, label);
    assert.equal(d.negativeConstraints.find((x) => x.id === 'sub_01').constraintText, `${tag} 覆盖 sub_01 约束`, label);
    assert.equal(d.delayedSeeds.find((x) => x.id === 'seed_01').stage1, `${tag} 覆盖 seed_01 一阶段`, label);
    assert.equal(d.contrastFormulas.find((x) => x.id === 'dis_01').cue, `${tag} 覆盖 dis_01 提示`, label);
    assert.equal(d.slotTemplates.find((x) => x.id === 'tpl_01').template, `${tag} 覆盖 tpl_01 {{slot:日常微触发}}`, label);
    assert.equal(s.modules.find((m) => m.id === 'M01').phases.P1.find((c) => c.id === 'M01_P1_001').text, `${tag} 覆盖 M01_P1_001 正文`, label);
    assert.equal(s.modules.find((m) => m.id === 'M01').phases.P1.length, 15, label);
    assert.equal(s.dimensions.find((d2) => d2.id === 'V01').vectors.find((v) => v.id === 'V01_001').text, `${tag} 覆盖 V01_001 文本`, label);
    assert.equal(s.dimensions.find((d2) => d2.id === 'V01').vectors.length, 100, label);
  };

  // 状态 1：A 启用，B 禁用（B 与 A 同 id 覆盖全部点位，但不得生效/遮挡 A）。
  let d1 = activeDaily(gs);
  let s1 = activeStory(gs);
  assertCustom(d1, s1, PACK_TAG.a, 'A 启用 + B 禁用时应由 A 覆盖');
  const d1Full = fullDaily(gs);
  assert.ok(d1Full.slotBanks['测试共用词表']?.includes(`${PACK_TAG.a} 共用词表条目`), '全量视图应包含已启用 A 的词表条目');
  assert.ok(!d1Full.slotBanks['测试共用词表']?.some((line) => line.includes(PACK_TAG.b)), '禁用 B 不得向已有共用词表注入条目');
  for (const label of ['life_friction_01', 'F01', 'sub_01', 'seed_01', 'dis_01', 'tpl_01']) {
    assert.ok(!JSON.stringify(dailySnapshot(d1)).includes(`${PACK_TAG.b} 覆盖`), '禁用 B 的文本不得出现在 active 日常');
  }
  for (const label of ['M01_P1_001', 'V01_001']) {
    assert.ok(!JSON.stringify(storySnapshot(s1)).includes(`${PACK_TAG.b} 覆盖`), '禁用 B 的文本不得出现在 active 故事');
  }
  assert.ok(d1.modules.find((m) => m.id === 'cm_wave1_a'), 'A 的自定义大类应在 active');
  assert.ok(!d1.modules.some((m) => m.id === 'cm_wave1_b'), '禁用 B 的自定义大类不得进入 active');
  assert.ok(d1.slotBanks['测试共用词表']?.includes(`${PACK_TAG.a} 共用词表条目`));
  assert.ok(!d1.slotBanks['测试共用词表']?.some((line) => line.includes(PACK_TAG.b)), '禁用 B 不得向共用词表注入条目');
  assert.ok(d1.furnace.furn_wave1_a && !d1.furnace.furn_wave1_b);
  assert.ok(s1.customThemes.some((m) => m.id === 'XM_wave1_a') && !s1.customThemes.some((m) => m.id === 'XM_wave1_b'));
  assert.ok(s1.dimensions.some((d2) => d2.id === 'VW_wave1_a') && !s1.dimensions.some((d2) => d2.id === 'VW_wave1_b'));
  assert.ok(s1.skeletons.some((x) => x.id === 'sk_wave1_a') && !s1.skeletons.some((x) => x.id === 'sk_wave1_b'));
  const d1snap = dailySnapshot(d1);
  const s1snap = storySnapshot(s1);

  // 状态 2：重新启用 B（不重载/不重建 gs）：后启用的 B 覆盖 A（按序生效）。
  gs.workshop.packs.find((p) => p.packId === 'wave1_b').enabled = true;
  let d2 = activeDaily(gs);
  let s2 = activeStory(gs);
  assertCustom(d2, s2, PACK_TAG.b, 'B 重新启用后应由 B 覆盖');
  assert.ok(d2.modules.some((m) => m.id === 'cm_wave1_b'), '重启用后 B 的自定义大类应恢复');
  assert.ok(d2.slotBanks['测试共用词表']?.includes(`${PACK_TAG.a} 共用词表条目`) && d2.slotBanks['测试共用词表']?.includes(`${PACK_TAG.b} 共用词表条目`), '启用的词表应按序追加');
  assert.ok(d2.furnace.furn_wave1_b && d2.furnace.furn_wave1_b._disabled !== true && d2.furnace.furn_wave1_a);
  assert.ok(s2.customThemes.some((m) => m.id === 'XM_wave1_b' && m._disabled !== true));
  assert.ok(s2.dimensions.some((d2d) => d2d.id === 'VW_wave1_b' && d2d._disabled !== true));
  assert.ok(s2.skeletons.some((x) => x.id === 'sk_wave1_b' && x._disabled !== true));

  // 状态 3：再次禁用 B：必须完整回到 A（含独占条目、词表、资产与全部覆盖），并保留 A 不被 B 遮挡。
  gs.workshop.packs.find((p) => p.packId === 'wave1_b').enabled = false;
  assert.deepEqual(dailySnapshot(activeDaily(gs)), d1snap, '禁用 B 后日常应完整恢复 A 状态');
  assert.deepEqual(storySnapshot(activeStory(gs)), s1snap, '禁用 B 后故事应完整恢复 A 状态');

  // 状态 4：A、B 同时禁用：回到官方覆盖状态（证明禁用不删除官方/官方覆盖，也完整撤销自定义覆盖）。
  gs.workshop.packs.find((p) => p.packId === 'wave1_a').enabled = false;
  assert.deepEqual(dailySnapshot(activeDaily(gs)), overrideDsnap, 'A/B 均禁用后日常应完整回到官方覆盖');
  assert.deepEqual(storySnapshot(activeStory(gs)), overrideSsnap, 'A/B 均禁用后故事应完整回到官方覆盖');
  const dOff = activeDaily(gs);
  const sOff = activeStory(gs);
  assert.equal(dOff.modules.find((m) => m.id === 'life_friction').cards.find((c) => c.id === 'life_friction_01').text, expectDailyOverride.cardText);
  assert.equal(sOff.modules.find((m) => m.id === 'M01').phases.P1.length, 15);
  assert.equal(sOff.dimensions.find((d2) => d2.id === 'V01').vectors.length, 100);
  const offSFull = fullStory(gs);
  assert.equal(offSFull.modules.find((m) => m.id === 'M01').phases.P1.length, 15, '全量视图同样不得被禁用包删卡');
  assert.equal(offSFull.modules.find((m) => m.id === 'M01').phases.P1.find((c) => c.id === 'M01_P1_001').text, '【官方覆盖】M01_P1_001');
  assert.equal(offSFull.dimensions.find((d2) => d2.id === 'V01').vectors.length, 100, '全量视图同样不得被禁用包删向量');
  assert.equal(offSFull.dimensions.find((d2) => d2.id === 'V01').vectors.find((v) => v.id === 'V01_001').text, '【官方覆盖】V01_001');

  // 状态 5：全部禁用时，若连官方覆盖也不存在，应回到纯官方基线（禁用包不删除官方条目）。
  const gsNoOverride = withPacks();
  gsNoOverride.workshop.packs.push(normalizeFateWeavePack({ ...makePack('wave1_a', false, PACK_TAG.a), enabled: false }));
  gsNoOverride.workshop.packs.push(normalizeFateWeavePack({ ...makePack('wave1_b', false, PACK_TAG.b), enabled: false }));
  assert.deepEqual(dailySnapshot(activeDaily(gsNoOverride)), officialD, '无覆盖且包全禁用时应回到纯官方日常');
  assert.deepEqual(storySnapshot(activeStory(gsNoOverride)), officialS, '无覆盖且包全禁用时应回到纯官方故事');
  const nf = fullStory(gsNoOverride);
  assert.equal(nf.modules.find((m) => m.id === 'M01').phases.P1.length, 15);
  assert.equal(nf.dimensions.find((d2) => d2.id === 'V01').vectors.length, 100);

  // 状态 6：重新启用 A：覆盖完整恢复。
  gs.workshop.packs.find((p) => p.packId === 'wave1_a').enabled = true;
  assert.deepEqual(dailySnapshot(activeDaily(gs)), d1snap, '重新启用 A 后日常应完整恢复');
  assert.deepEqual(storySnapshot(activeStory(gs)), s1snap, '重新启用 A 后故事应完整恢复');
});
