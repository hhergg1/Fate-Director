import test from 'node:test';
import assert from 'node:assert/strict';
import { loadBaseData, getMergedRuntimeData } from '../src/dataLoader.js';
import { FATE_WEAVE_PACK_SCHEMA } from '../src/constants.js';
import {
  createDefaultGlobalSettings,
  createDefaultChatState,
} from '../src/core/schema.js';
import {
  normalizeFateWeavePack,
  migrateLegacyWorkshop,
} from '../src/core/workshopModel.js';
import {
  getMergedDailyLexicon,
  getMergedStoryLexicon,
  inspectItemTriggerStatus,
} from '../src/core/lexiconRegistry.js';
import { resolveActiveDomains, resolveDomainContext } from '../src/singleTurnEngine.js';
import {
  getEffectiveModuleWeights,
  buildDailyBrainCandidates,
  fillSlotTemplate,
  drawFurnaceSparks,
} from '../src/dailyDiversification.js';
import { buildBrainPlan } from '../src/engines/pipeline/directorBrain.js';
import { runDecisionPipeline, isArmedTrialCueStillAvailable } from '../src/engines/pipeline/decisionPipeline.js';
import { reportByteLength } from '../src/core/reportBudget.js';
import { startArc } from '../src/engines/arc/arcPlanner.js';
import { hydrateArcState, buildArcTurnDecision, resolveArcSubState } from '../src/engines/arc/arcWeave.js';
import {
  buildDailyTrialCue,
  buildStoryTrialHand,
  normalizeForeshadowMode,
  runDailyTrial,
} from '../src/core/trialEngine.js';

const base = await loadBaseData();

function makePack() {
  return {
    schema: FATE_WEAVE_PACK_SCHEMA,
    packId: 'my_theme_pack',
    name: '我的主题扩充包',
    version: '1.0.0',
    enabled: true,
    daily: {
      customModules: [
        { id: 'cm_tea_house', name: '茶肆闲谈', icon: '🍵', color: '#6b9b8e', domains: ['life', 'social'], description: '茶馆里的日常微互动' },
      ],
      cards: [
        { id: 'cm_tea_house_01', moduleId: 'cm_tea_house', title: '续水', text: '茶博士续水时壶嘴在半空停了一拍，像是在等你先开口。', level: 'L2', intensity: 2, mood: 'quiet', subtags: ['茶肆'] },
      ],
      slotTables: { 茶肆微动作: ['指尖沿杯沿转了一圈', '把茶盏往对面推了推'] },
      slots: [
        { id: 'tpl_tea_01', name: '茶肆闲坐', template: '因「{{slot:茶肆微动作}}」，茶肆里的对话慢了下来。', domains: ['life'], allowSolo: true },
      ],
      furnaces: [
        {
          id: 'tea_house', name: '茶馆闲话',
          action: ['递茶', '续水', '抬眼', '收声'],
          image: ['茶烟', '雨声', '灯影', '杯沿'],
          actionGroups: ['G1', 'G1', 'G2', 'G2'],
          imageGroups: ['G1', 'G1', 'G2', 'G2'],
          domains: ['life'],
        },
      ],
      contrasts: [
        { id: 'dis_tea_01', title: '茶桌下的暗流', container: '茶肆闲聊', payload: '彼此试探的旧事', cue: '让两人用聊家常的口吻说最要紧的话。', domains: ['life'] },
      ],
      foreshadowings: [
        {
          id: 'seed_tea_01', name: '斗笠客的旧茶', minDelay: 2, maxDelay: 5,
          stage1: '角落里有位戴斗笠的客人一直没摘帽子。',
          stage2: '斗笠客起身时露出腕上的旧疤。',
          branches: { warm: '茶博士多摆了一碟桂花糕', comedic: '邻桌小孩把斗笠客的帽子碰歪了', suspense: '斗笠客的手指在桌面上敲了三下' },
          domains: ['life'],
        },
      ],
      negatives: [
        { id: 'sub_tea_01', label: '别在茶肆直接掀桌', symptomPrompt: '角色容易把冲突写成当众摊牌', constraintText: '禁止在茶馆里直接掀桌或当众摊牌。', domains: ['life'] },
      ],
      vectors: [{ id: 'F17', name: '茶烟余韵', weight: 3, guide: '让余味停在茶烟与杯沿的温度上。' }],
    },
    storyArc: {
      customThemes: [
        {
          id: 'XM_tea_arc', name: '茶肆旧雨', familyName: '茶馆旧事', intensity: 'tension', domains: ['life', 'mystery'], allowSolo: false,
          description: '围绕一间老茶肆展开的旧事与试探。',
          phases: {
            P1: [{ id: 'XM_tea_arc_P1_001', phase: 'P1', text: '茶肆里有人认出你袖口的旧绣纹。' }],
            P2: [{ id: 'XM_tea_arc_P2_001', phase: 'P2', text: '旧账被人翻到台面上。' }],
            P3: [{ id: 'XM_tea_arc_P3_001', phase: 'P3', text: '斗笠客把旧茶推到桌心。' }],
            P4: [{ id: 'XM_tea_arc_P4_001', phase: 'P4', text: '茶凉了，旧事却刚刚开始有了回声。' }],
          },
        },
      ],
      themeCards: [
        { id: 'XM_tea_arc_P2_002', moduleId: 'XM_tea_arc', phase: 'P2', text: '茶肆打烊前的最后一位客人，偏偏是当年把旧账带走的人。' },
      ],
      vectors: [
        { dimensionId: 'V06', index: 101, text: '茶烟遮住了对坐两人的眼神，谁也没有先低头。' },
        { id: 'V17', name: '茶馆镜头', vectors: [{ id: 'V17_101', text: '壶嘴的热气在两人之间升起又散开。' }] },
      ],
      skeletons: [
        {
          id: 'sk_tea_4', name: '茶肆四拍', title: '茶肆旧事四拍', rhythm: '慢热·试探·翻账·回甘', defaultEndingTone: 'return_normal',
          beats: [
            { beatIndex: 0, phase: 'P1', title: '入座', structuralTask: '让人物在茶肆里坐定。', vectorAffinity: ['V06'], onionLockMode: 'full', isTwistAnchor: false },
            { beatIndex: 1, phase: 'P2', title: '试探', structuralTask: '用茶具与闲话试探彼此来意。', vectorAffinity: ['V06'], onionLockMode: 'half', isTwistAnchor: false },
            { beatIndex: 2, phase: 'P3', title: '翻账', structuralTask: '把旧账摆上桌面。', vectorAffinity: ['V06'], onionLockMode: 'half', isTwistAnchor: true },
            { beatIndex: 3, phase: 'P4', title: '回甘', structuralTask: '在茶凉之前收束。', vectorAffinity: ['V06'], onionLockMode: 'off', isTwistAnchor: false },
          ],
        },
      ],
      twists: [
        { id: 'tw_tea_01', name: '旧茶新客', lifecycle: 'two_stage', intensity: 'tension', allowSolo: false, seedCue: '斗笠客的杯底压着一张旧茶票。', revealCue: '茶票背面写着当年真正点茶的人的名字。' },
      ],
      endingTones: [{ id: 'tone_tea_done', name: '茶凉余温', icon: '🍵', cue: '以茶凉人未散作结。' }],
    },
  };
}

function makeSettings(pack = makePack()) {
  const gs = createDefaultGlobalSettings();
  gs.enabled = true;
  gs.triggerRate = 100;
  gs.arcEnabled = true;
  gs.dailyEnabled = true;
  gs.dailySelectorMode = 'decision';
  gs.dailySubModules = { cards: true, slots: true, furnace: true, contrast: true, foreshadowing: true, negativeConstraints: true };
  gs.dailyModuleRates = { cards: 1, slots: 1, furnace: 1, contrast: 1, foreshadowing: 1, negativeConstraints: 1 };
  gs.decision = {
    ...gs.decision,
    enabled: true,
    providerId: 'subq',
    apiKey: 'test-key',
    apiKeysByProvider: { subq: 'test-key' },
    modelsByProvider: { subq: 'subq-snap-1.3' },
    model: 'subq-snap-1.3',
  };
  gs.workshop.packs.push(normalizeFateWeavePack(pack));
  return gs;
}

function makeChat(moduleId = 'cm_tea_house') {
  const cs = createDefaultChatState();
  for (const id of Object.keys(cs.blocks || {})) cs.blocks[id] = 'off';
  cs.blocks[moduleId] = 'x2';
  cs.lastMood = '温情';
  cs.activeForeshadowing = { id: 'seed_tea_01', turnsLeft: 0, plantedTurn: 1 };
  return cs;
}

const PROBE = {
  turnCount: 3, isGroup: false, npcCount: null, presentNames: null, soloScene: false, affinityTier: null,
  lastUserIndex: 0, lastUserText: '茶肆里，雨一直下。', lastUserHash: 'h1',
};
const HOST = { chat: [{ is_user: true, mes: '茶肆里，雨一直下。' }, { is_user: false, name: '茶博士', mes: '他把茶盏推到你面前。' }] };

function trialRuntime(gs) {
  const runtime = getMergedRuntimeData(base, gs);
  runtime.__workshopMergedDaily = getMergedDailyLexicon(base, gs);
  runtime.__workshopMergedStory = getMergedStoryLexicon(base.storyLexicon, gs);
  return runtime;
}

function mockDecision(answerFor) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url: String(url), body });
    const answers = {};
    for (const qid of Object.keys(body.questions || {})) answers[qid] = { noul: answerFor(qid) };
    return { ok: true, status: 200, json: async () => ({ answers }) };
  };
  return { fetchImpl, calls };
}

// ---------------------------------------------------------------------------
// 1. 合并注册表 / 只读官方 / 屏蔽 / 包禁用 / 旧数据迁移
// ---------------------------------------------------------------------------

test('CM1 Overlay 合并：自定义条目全来源标记，官方 JSON 不被改写；覆盖/屏蔽/停用生效', () => {
  const gs = makeSettings();
  const officialCard = base.singleTurnPool.modules[0].cards[0];
  const officialText = officialCard.text;
  const full = getMergedDailyLexicon(base, gs);
  assert.equal(full.modules.find((m) => m.id === 'cm_tea_house')?._source, 'custom');
  assert.equal(full.modules.find((m) => m.id === 'cm_tea_house')?.cards[0]?.id, 'cm_tea_house_01');
  assert.equal(full.slotTemplates.find((s) => s.id === 'tpl_tea_01')?._source, 'custom');
  assert.equal(full.slotBanks['茶肆微动作']?.length, 2);
  assert.equal(full.furnace.tea_house?._source, 'custom');
  assert.equal(full.contrastFormulas.find((c) => c.id === 'dis_tea_01')?._source, 'custom');
  assert.equal(full.delayedSeeds.find((s) => s.id === 'seed_tea_01')?._source, 'custom');
  assert.equal(full.negativeConstraints.find((n) => n.id === 'sub_tea_01')?._source, 'custom');
  assert.equal(full.gravityDimensions.find((v) => v.id === 'F17')?._source, 'custom');
  assert.equal(base.singleTurnPool.modules[0].cards[0].text, officialText, '官方 base 不应被改写');

  // 改写官方单条 + 屏蔽官方单条；只改设置增量
  gs.workshop.officialOverrides.daily[`card:${officialCard.id}`] = { text: '改动后的官方卡文字' };
  gs.workshop.disabledIds.daily.push(base.singleTurnPool.modules[1].cards[0].id);
  const mergedAgain = getMergedDailyLexicon(base, gs);
  assert.equal(mergedAgain.modules[0].cards[0].text, '改动后的官方卡文字');
  assert.equal(mergedAgain.modules[0].cards[0]._source, 'override');
  assert.equal(base.singleTurnPool.modules[0].cards[0].text, officialText, '官方 JSON 仍不可变');
  const active = getMergedDailyLexicon(base, gs, { activeOnly: true });
  assert.equal(active.modules[1].cards.some((c) => c.id === base.singleTurnPool.modules[1].cards[0].id), false);

  // 停用包：完整视图保留但 active 视图不出现
  gs.workshop.packs.find((p) => p.packId === 'my_theme_pack').enabled = false;
  const fn = getMergedDailyLexicon(base, gs);
  const ac = getMergedDailyLexicon(base, gs, { activeOnly: true });
  assert.equal(fn.modules.find((m) => m.id === 'cm_tea_house')?._disabled, true);
  assert.equal(ac.modules.some((m) => m.id === 'cm_tea_house'), false);
  assert.equal(ac.furnace.tea_house, undefined);
});

test('CM2 旧 customCards / blockedCardsGlobal 无损迁入本地包，并标记 legacyMigrated', () => {
  const officialModule = base.singleTurnPool.modules[0].id;
  const gs = createDefaultGlobalSettings();
  gs.customCards = [{ id: 'legacy_card_1', moduleId: officialModule, title: '旧卡', text: '旧版正文', level: 'L1', mood: '温情' }];
  gs.blockedCardsGlobal = ['legacy_card_2'];
  gs.workshop = migrateLegacyWorkshop(undefined, { customCards: gs.customCards, blockedCardsGlobal: gs.blockedCardsGlobal });
  assert.equal(gs.workshop.legacyMigrated, true);
  const local = gs.workshop.packs.find((p) => p.packId === 'local_user_pack');
  assert.ok(local.daily.cards.some((c) => c.id === 'legacy_card_1'));
  assert.ok(gs.workshop.disabledIds.daily.includes('legacy_card_2'));
  const merged = getMergedDailyLexicon(base, gs);
  assert.ok(merged.modules.find((m) => m.id === officialModule).cards.some((c) => c.id === 'legacy_card_1'));
});

// ---------------------------------------------------------------------------
// 2. 自定义日常大类：动态域 / 权重 / 六轨 / 状态灯
// ---------------------------------------------------------------------------

test('CM3 自定义日常大类进入引擎：动态域、权重、六轨候选与状态灯', () => {
  const gs = makeSettings();
  const cs = makeChat();
  const runtime = trialRuntime(gs);
  const domains = resolveActiveDomains(cs.blocks, [], runtime.singleTurnPool.modules);
  assert.ok(domains.activeModules.includes('cm_tea_house'));
  assert.deepEqual([...domains.activeDomains].sort(), ['life', 'social']);
  const ctx = resolveDomainContext(gs, cs, runtime);
  assert.ok(ctx.activeDomains.includes('life'));
  const weights = getEffectiveModuleWeights(cs, gs, runtime, PROBE);
  assert.equal(weights.find((e) => e.mod.id === 'cm_tea_house')?.weight, 2);

  const plan = buildBrainPlan({ host: HOST, chatState: cs, globalSettings: gs, runtimeData: runtime, probe: PROBE, rng: () => 0.5 });
  assert.ok(plan.questionCount > 0 && plan.questionCount <= 60, '决策题量必须 ≤ 60');
  const planJson = JSON.stringify(plan);
  assert.match(planJson, /续水/);
  assert.match(planJson, /cm_tea_house/);
  assert.match(planJson, /斗笠客的旧茶|seed_tea_01/);
  assert.match(planJson, /别在茶肆直接掀桌|sub_tea_01/);

  const customCard = runtime.singleTurnPool.modules.find((m) => m.id === 'cm_tea_house').cards[0];
  assert.equal(inspectItemTriggerStatus('dailyCard', customCard, gs, cs).active, true);
  cs.blocks.cm_tea_house = 'off';
  const reason = inspectItemTriggerStatus('dailyCard', customCard, gs, cs);
  assert.equal(reason.active, false);
  assert.ok(reason.reason.includes('大类') || reason.reason.includes('权重'));
});

test('CM4 自定义槽位 / 熔炉 / 错频配方可被本地引擎实际选中', () => {
  const gs = makeSettings();
  const cs = makeChat();
  const runtime = trialRuntime(gs);
  const customModule = runtime.singleTurnPool.modules.find((m) => m.id === 'cm_tea_house');
  const customSlot = runtime.furnaceAndSlots.slotTemplates.find((s) => s.id === 'tpl_tea_01');
  const customFurnace = runtime.furnaceAndSlots.furnace.tea_house;
  const customFormula = runtime.singleTurnPool.contrastFormulas.find((c) => c.id === 'dis_tea_01');
  assert.ok(customSlot && customFurnace && customFormula);

  const filled = fillSlotTemplate(customModule, {
    furnaceAndSlots: {
      slotTemplates: [customSlot],
      slotBanks: { 茶肆微动作: runtime.furnaceAndSlots.slotBanks['茶肆微动作'] },
    },
  }, () => 0, { activeDomains: new Set(['life']), isPureSolo: false });
  assert.ok(filled.text.includes('指尖沿杯沿转了一圈'));

  const sparks = drawFurnaceSparks(customModule, {
    furnaceAndSlots: { furnace: { tea_house: customFurnace } },
  }, () => 0, { activeDomains: new Set(['life']), isPureSolo: false });
  assert.ok(sparks, '自定义熔炉应生成双词火花');
  assert.ok(customFurnace.action.includes(sparks.title.split('·')[1]?.split('×')[0]));
  assert.ok(customFurnace.image.includes(sparks.title.split('×')[1]));

  const contrastEntries = buildDailyBrainCandidates({
    chatState: cs,
    globalSettings: gs,
    runtimeData: {
      ...runtime,
      singleTurnPool: { ...runtime.singleTurnPool, contrastFormulas: [customFormula], modules: [customModule] },
    },
    probe: PROBE,
    rng: () => 0,
    domainContext: resolveDomainContext(gs, cs, runtime),
    allowedTracks: ['contrast'],
    maxCandidates: 4,
    contrastBudget: 4,
  });
  assert.ok(contrastEntries.some((e) => e.track === 'contrast' && e.label.includes('茶桌下的暗流')));
});

// ---------------------------------------------------------------------------
// 3. 决策管线与报告预算（真实 mock HTTP）
// ---------------------------------------------------------------------------

test('CM5 自定义词库进入决策管线：报告 <4096B、题量 ≤60、单卡正常注入', async () => {
  const gs = makeSettings();
  const cs = makeChat();
  const runtime = trialRuntime(gs);
  const { fetchImpl, calls } = mockDecision((qid) => (
    qid === 'silence' ? 0.1 : qid === 'noise' ? 0.05 : /^foreshadow_/.test(qid) ? 0.2 : 0.95
  ));
  const res = await runDecisionPipeline({
    host: HOST, chatState: cs, globalSettings: gs, runtimeData: runtime, probe: PROBE,
    type: 'normal', rng: () => 0.5, fetchImpl,
  });
  assert.equal(res.status, 'injected');
  assert.ok(res.cueText && res.cueText.length > 0);
  assert.equal(calls.length, 1);
  assert.ok(Object.keys(calls[0].body.questions || {}).length <= 60);
  assert.ok(JSON.stringify(calls[0].body.questions).includes('续水'), '自定义卡应进入决策候选');
  assert.ok(res.report, 'injected 必须带报告');
  assert.ok(reportByteLength(res.report) < 4096, `report 超预算: ${reportByteLength(res.report)}`);
});

// ---------------------------------------------------------------------------
// 4. 自定义故事链：起幕、手牌、结局调、向量与状态灯
// ---------------------------------------------------------------------------

test('CM6 自定义故事链可起幕：骨架/题材卡/暗牌/结局调/新向量维度全部生效', () => {
  const gs = makeSettings();
  const storyLex = getMergedStoryLexicon(base.storyLexicon, gs);
  assert.ok(storyLex.modules.some((m) => m.id === 'XM_tea_arc'));
  assert.ok(storyLex.skeletons.some((s) => s.id === 'sk_tea_4'));
  assert.ok(storyLex.twists.some((t) => t.id === 'tw_tea_01'));
  assert.ok(storyLex.endingTones.some((t) => t.id === 'tone_tea_done'));
  const v17 = storyLex.dimensions.find((d) => d.id === 'V17');
  assert.ok(v17 && v17.vectors.some((v) => v.id === 'V17_101'));

  const cs = createDefaultChatState();
  const setup = {
    arcGravity: '茶肆旧事', selectedThemes: [{ id: 'XM_tea_arc', primary: true }],
    skeletonId: 'sk_tea_4', twistEnabled: true, endingTone: 'tone_tea_done',
    paceMode: 'natural', preferredTwistLifecycle: 'two_stage',
  };
  const arc = startArc({ chatState: cs, globalSettings: gs, setup, lexicon: storyLex, rng: () => 0.1 });
  assert.ok(arc.selectedThemes.some((t) => t.id === 'XM_tea_arc'));
  assert.equal(arc.skeletonId, 'sk_tea_4');
  assert.equal(arc.endingTone, 'tone_tea_done');
  assert.ok(arc.twist && arc.twist.id);
  hydrateArcState(cs, storyLex, { dailyIsPureSolo: false, rng: () => 0.2 });
  assert.ok(['plant', 'play_rest', 'play_weave'].includes(resolveArcSubState(cs.activeArc)));
  const decision = buildArcTurnDecision(cs.activeArc, storyLex, { isPureSolo: false });
  assert.ok(decision && decision.kind === 'arc');
  assert.ok(decision.skeletonId === 'sk_tea_4');
  assert.ok(inspectItemTriggerStatus('storyTheme', storyLex.modules.find((m) => m.id === 'XM_tea_arc'), gs, cs).active);
  assert.equal(inspectItemTriggerStatus('skeleton', storyLex.skeletons.find((s) => s.id === 'sk_tea_4'), gs, cs).active, true);
  assert.equal(inspectItemTriggerStatus('endingTone', storyLex.endingTones.find((t) => t.id === 'tone_tea_done'), gs, cs).active, true);
});

// ---------------------------------------------------------------------------
// 5. 试演（日常六轨 + 故事链手牌）与总开关/分轨闸门
// ---------------------------------------------------------------------------

test('CM7 日常六轨均可使用自定义条目试演，总开关/轨道关闭时拒绝并给 canEnable', () => {
  const gs = makeSettings();
  const cs = makeChat();
  const runtime = trialRuntime(gs);
  const full = getMergedDailyLexicon(base, gs);
  const customModule = full.modules.find((m) => m.id === 'cm_tea_house');
  const items = {
    cards: customModule.cards[0],
    slots: full.slotTemplates.find((s) => s.id === 'tpl_tea_01'),
    furnace: full.furnace.tea_house,
    contrast: full.contrastFormulas.find((c) => c.id === 'dis_tea_01'),
    foreshadowing: full.delayedSeeds.find((s) => s.id === 'seed_tea_01'),
    negativeConstraints: full.negativeConstraints.find((n) => n.id === 'sub_tea_01'),
  };
  for (const [track, item] of Object.entries(items)) {
    const cue = buildDailyTrialCue({ track, item, globalSettings: gs, chatState: cs, runtimeData: runtime });
    assert.equal(cue.ok, true, `${track} 试演应成功: ${cue.message || ''}`);
    assert.equal(cue.cue?.trial, true);
    assert.equal(cue.scope, 'daily');
    const res = runDailyTrial({ track, item, globalSettings: gs, chatState: cs, runtimeData: runtime });
    assert.equal(res.ok, true, `${track} runDailyTrial 应成功`);
    assert.ok(res.prompt && res.prompt.length > 0);
    assert.ok(res.meta && res.meta.track === track);
  }
  gs.enabled = false;
  const blocked = buildDailyTrialCue({ track: 'cards', item: items.cards, globalSettings: gs, chatState: cs, runtimeData: runtime });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.canEnable?.key, 'enabled');
  gs.enabled = true;
  gs.dailySubModules.cards = false;
  const trackBlocked = buildDailyTrialCue({ track: 'cards', item: items.cards, globalSettings: gs, chatState: cs, runtimeData: runtime });
  assert.equal(trackBlocked.ok, false);
  assert.equal(trackBlocked.canEnable?.key, 'dailyTrack');
});

test('CM8 故事链题材卡/暗牌试演可生成锁定手牌；未开故事链/模块关闭时拒绝', () => {
  const gs = makeSettings();
  const cs = createDefaultChatState();
  const storyLex = getMergedStoryLexicon(base.storyLexicon, gs);
  const setup = {
    arcGravity: '茶肆旧事', selectedThemes: [{ id: 'XM_tea_arc', primary: true }],
    skeletonId: 'sk_tea_4', twistEnabled: true, endingTone: 'tone_tea_done',
    paceMode: 'natural', preferredTwistLifecycle: 'two_stage',
  };
  const runtime = trialRuntime(gs);
  runtime.storyLexicon = storyLex;
  runtime.activeArc = null;
  const noArc = buildStoryTrialHand({
    kind: 'themeCard', item: storyLex.modules.find((m) => m.id === 'XM_tea_arc').phases.P2[0],
    globalSettings: gs, chatState: cs, runtimeData: runtime,
  });
  assert.equal(noArc.ok, false);
  assert.match(noArc.message, /故事链/);
  startArc({ chatState: cs, globalSettings: gs, setup, lexicon: storyLex, rng: () => 0.1 });
  hydrateArcState(cs, storyLex, { dailyIsPureSolo: false, rng: () => 0.2 });
  runtime.activeArc = cs.activeArc;
  const card = storyLex.modules.find((m) => m.id === 'XM_tea_arc').phases.P2[0];
  const handRes = buildStoryTrialHand({
    kind: 'themeCard', item: card, globalSettings: gs, chatState: cs, runtimeData: runtime,
  });
  assert.equal(handRes.ok, true, handRes.message);
  assert.equal(handRes.hand.locked, true);
  assert.equal(handRes.hand.primaryCard.id, card.id);
  assert.equal(handRes.hand.primaryCard.moduleId, 'XM_tea_arc');
  assert.ok(handRes.hand.subState === 'play_weave' || handRes.hand.subState === 'play_rest' || handRes.hand.subState === 'plant');
  if (handRes.manualRestOverride) assert.equal(handRes.manualRestOverride, 'force_weave');
  const twist = storyLex.twists.find((t) => t.id === 'tw_tea_01');
  const twistRes = buildStoryTrialHand({
    kind: 'twist', item: twist, globalSettings: gs, chatState: cs, runtimeData: runtime,
  });
  assert.equal(twistRes.ok, true, twistRes.message);
  assert.equal(twistRes.hand.twistAction.id, 'tw_tea_01');
  assert.equal(twistRes.hand.locked, true);
  gs.arcEnabled = false;
  const off = buildStoryTrialHand({
    kind: 'themeCard', item: card, globalSettings: gs, chatState: cs, runtimeData: runtime,
  });
  assert.equal(off.ok, false);
  assert.equal(off.canEnable?.key, 'arcEnabled');
});

test('CM9 伏笔试演支持埋笔 / 回收双模式，提示词与载荷可区分', () => {
  const gs = makeSettings();
  const cs = makeChat();
  const runtime = trialRuntime(gs);
  const seed = getMergedDailyLexicon(base, gs).delayedSeeds.find((s) => s.id === 'seed_tea_01');
  assert.equal(normalizeForeshadowMode(), 'plant');
  assert.equal(normalizeForeshadowMode('试演回收'), 'recover');
  assert.equal(normalizeForeshadowMode('recover'), 'recover');

  const plantCue = buildDailyTrialCue({
    track: 'foreshadowing', item: seed, foreshadowMode: 'plant',
    globalSettings: gs, chatState: cs, runtimeData: runtime,
  });
  const recoverCue = buildDailyTrialCue({
    track: 'foreshadowing', item: seed, foreshadowMode: 'recover',
    globalSettings: gs, chatState: cs, runtimeData: runtime,
  });
  assert.equal(plantCue.ok, true, plantCue.message);
  assert.equal(recoverCue.ok, true, recoverCue.message);
  assert.equal(plantCue.foreshadowMode, 'plant');
  assert.equal(recoverCue.foreshadowMode, 'recover');
  assert.equal(plantCue.cue.items[0].kind, 'seed_stage1');
  assert.equal(recoverCue.cue.items[0].kind, 'seed_branch');
  assert.equal(plantCue.cue.items[0].foreshadowPlanted?.id, 'seed_tea_01');
  assert.equal(plantCue.cue.items[0].foreshadowPlanted?.turnsLeft, 5);
  assert.equal(plantCue.cue.items[0].foreshadowPlanted?.plantedTurn, 0);
  assert.equal(recoverCue.cue.items[0].foreshadowPlanted, undefined);
  const branch = recoverCue.cue.items[0].foreshadow?.branch;
  assert.ok(branch, '回收模式应选出分支');
  assert.equal(recoverCue.cue.items[0].cueText, seed.branches[branch]);

  const plantRes = runDailyTrial({
    track: 'foreshadowing', item: seed, foreshadowMode: 'plant',
    globalSettings: gs, chatState: cs, runtimeData: runtime,
  });
  const recoverRes = runDailyTrial({
    track: 'foreshadowing', item: seed, foreshadowMode: 'recover',
    globalSettings: gs, chatState: cs, runtimeData: runtime,
  });
  assert.equal(plantRes.ok, true, plantRes.message);
  assert.equal(recoverRes.ok, true, recoverRes.message);
  assert.equal(plantRes.meta?.foreshadowMode, 'plant');
  assert.equal(recoverRes.meta?.foreshadowMode, 'recover');
  assert.equal(plantRes.meta?.track, 'foreshadowing');
  assert.equal(recoverRes.meta?.track, 'foreshadowing');
  assert.ok(plantRes.prompt.includes(seed.stage1));
  assert.ok(recoverRes.prompt.includes(seed.branches[branch]));
  assert.notEqual(plantRes.prompt, recoverRes.prompt);
});

test('CM10 六轨试演挂起后精准注入；总开关关闭时严格 0 注入且不调用 HTTP', async () => {
  const gs = makeSettings();
  const cs = makeChat();
  gs.dailySelectorMode = 'local';
  const runtime = trialRuntime(gs);
  const full = getMergedDailyLexicon(base, gs);
  const customModule = full.modules.find((m) => m.id === 'cm_tea_house');
  const items = {
    cards: customModule.cards[0],
    slots: full.slotTemplates.find((s) => s.id === 'tpl_tea_01'),
    furnace: full.furnace.tea_house,
    contrast: full.contrastFormulas.find((c) => c.id === 'dis_tea_01'),
    foreshadowing: full.delayedSeeds.find((s) => s.id === 'seed_tea_01'),
    negativeConstraints: full.negativeConstraints.find((n) => n.id === 'sub_tea_01'),
  };
  const cues = {};
  for (const [track, item] of Object.entries(items)) {
    const built = buildDailyTrialCue({
      track, item, globalSettings: gs, chatState: cs, runtimeData: runtime,
    });
    assert.equal(built.ok, true, `${track}: ${built.message || ''}`);
    cues[track] = built.cue;
    let fetchCalled = false;
    const res = await runDecisionPipeline({
      host: HOST, chatState: cs, globalSettings: gs, runtimeData: runtime, probe: PROBE,
      type: 'normal', armedDailyCue: built.cue,
      fetchImpl: async () => { fetchCalled = true; throw new Error('试演注入不应调用 HTTP'); },
    });
    assert.equal(fetchCalled, false, `${track} 不应调用 HTTP`);
    assert.equal(res.status, 'injected', `${track} 应正常注入`);
    const marker = String(built.cue.cue || built.cue.cueText || '').slice(0, 10);
    assert.ok(marker.length > 0, `${track} 试演应带可注入文本`);
    assert.ok(res.cueText.includes(marker), `${track} 提示词应包含试演内容`);
  }

  gs.enabled = false;
  let fetchCalled = false;
  const blocked = await runDecisionPipeline({
    host: HOST, chatState: cs, globalSettings: gs, runtimeData: runtime, probe: PROBE,
    type: 'normal', armedDailyCue: cues.cards,
    fetchImpl: async () => { fetchCalled = true; throw new Error('总开关关闭不应调用 HTTP'); },
  });
  assert.equal(fetchCalled, false, '总开关关闭时不应调用 HTTP');
  assert.equal(blocked.status, 'skipped_disabled');
  assert.ok(!blocked.cueText.includes('续水'));
  assert.ok(!JSON.stringify(blocked.decision || {}).includes('cm_tea_house'));
});

test('CM11 停用包后 activeArc 安全回退、挂起试演自动失效且管线零报错', async () => {
  const gs = makeSettings();
  const cs = createDefaultChatState();
  const storyLex = getMergedStoryLexicon(base.storyLexicon, gs);
  const setup = {
    arcGravity: '茶肆旧事', selectedThemes: [{ id: 'XM_tea_arc', primary: true }],
    skeletonId: 'sk_tea_4', twistEnabled: true, endingTone: 'tone_tea_done',
    paceMode: 'natural', preferredTwistLifecycle: 'two_stage',
  };
  startArc({ chatState: cs, globalSettings: gs, setup, lexicon: storyLex, rng: () => 0.1 });
  hydrateArcState(cs, storyLex, { dailyIsPureSolo: false, rng: () => 0.2 });
  assert.equal(cs.activeArc.selectedThemes[0].id, 'XM_tea_arc');

  const trialRuntimeEnabled = trialRuntime(gs);
  const trialCue = buildDailyTrialCue({
    track: 'cards', item: getMergedDailyLexicon(base, gs).modules.find((m) => m.id === 'cm_tea_house').cards[0],
    globalSettings: gs, chatState: makeChat(), runtimeData: trialRuntimeEnabled,
  });
  assert.equal(trialCue.ok, true, trialCue.message);

  gs.workshop.packs.find((p) => p.packId === 'my_theme_pack').enabled = false;
  const activeStory = getMergedStoryLexicon(base.storyLexicon, gs, { activeOnly: true });
  assert.doesNotThrow(() => hydrateArcState(cs, activeStory, { dailyIsPureSolo: false, rng: () => 0.3 }));
  assert.ok(cs.activeArc.selectedThemes.every((t) => t.id !== 'XM_tea_arc'));
  assert.notEqual(cs.activeArc.skeletonId, 'sk_tea_4');
  assert.equal(cs.activeArc.skeletonId, 'sk_classic_4');
  assert.equal(cs.activeArc.selectedThemes[0].id, 'M01');
  assert.doesNotThrow(() => buildArcTurnDecision(cs.activeArc, activeStory, { valveMode: 'open' }));

  const activeRuntime = getMergedRuntimeData(base, gs);
  assert.equal(isArmedTrialCueStillAvailable(trialCue.cue, activeRuntime), false);
  const cs2 = makeChat();
  cs2.blocks[base.singleTurnPool.modules[0].id] = 'x2';
  gs.dailySelectorMode = 'local';
  const res = await runDecisionPipeline({
    host: HOST, chatState: cs2, globalSettings: gs, runtimeData: activeRuntime, probe: PROBE,
    type: 'normal', armedDailyCue: trialCue.cue,
    fetchImpl: async () => { throw new Error('不应为已失效试演调用 HTTP'); },
  });
  assert.notEqual(res.status, 'error');
  assert.ok(!JSON.stringify(res.decision || {}).includes('cm_tea_house'));
  assert.ok(!JSON.stringify(res.decision || {}).includes('续水'));
});

test('CM12 自建日常大类 allowSolo：与 solo_ambient 同启时仍保持纯单人独处态', () => {
  const withSolo = makePack();
  withSolo.daily.customModules[0].allowSolo = true;
  const gs = makeSettings(withSolo);
  const runtime = getMergedRuntimeData(base, gs);
  const mod = runtime.singleTurnPool.modules.find((m) => m.id === 'cm_tea_house');
  assert.equal(mod.allowSolo, true, 'allowSolo 必须随扩展包进入合并运行时词库');
  const cs = createDefaultChatState();
  for (const id of Object.keys(cs.blocks || {})) cs.blocks[id] = 'off';
  cs.blocks.solo_ambient = 'x1';
  cs.blocks.cm_tea_house = 'x2';
  const soloDomains = resolveActiveDomains(cs.blocks, [], runtime.singleTurnPool.modules);
  assert.equal(soloDomains.isPureSolo, true, '声明 allowSolo 的自建大类不应打破纯单人独处态');
  assert.ok(soloDomains.activeModules.includes('solo_ambient'));
  assert.ok(soloDomains.activeModules.includes('cm_tea_house'));
  assert.equal(resolveDomainContext(gs, cs, runtime).isPureSolo, true);

  withSolo.daily.customModules[0].allowSolo = false;
  const gsStrict = makeSettings(withSolo);
  const runtimeStrict = getMergedRuntimeData(base, gsStrict);
  assert.equal(resolveActiveDomains(cs.blocks, [], runtimeStrict.singleTurnPool.modules).isPureSolo, false, '未声明 allowSolo 的自建大类会打破纯单人独处态');
});
