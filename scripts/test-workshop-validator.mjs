/**
 * 共享校验器 + 温柔写卡体检 + 试演引擎联动 测试（v1.4.0）。
 * 运行：node --test scripts/test-workshop-validator.mjs
 *
 * 说明：本文件只读仓库 data/*.json 构造最小 mergedLexicon，自包含、不改动任何状态；
 * 与 lead / UI 的测试文件互不重叠。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { validatePack, lintCardDraft, buildPackExport } from '../src/core/workshopValidator.js';
import { runDailyTrial, runStoryTrial, runWorkshopTrial } from '../src/core/trialEngine.js';
import { FATE_WEAVE_PACK_SCHEMA, LOCAL_USER_PACK_ID, DAILY_TRACK_KEYS } from '../src/constants.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (name) => JSON.parse(fs.readFileSync(path.join(ROOT, 'data', name), 'utf8'));
const clone = (value) => JSON.parse(JSON.stringify(value));

const pool = readJson('single_turn_pool.json');
const furnaceData = readJson('furnace_and_slots.json');
const storyData = readJson('story_lexicon.json');

const official = (item) => ({ ...item, _source: 'official' });

/** 与 lexiconRegistry 合并结果同形的最小 mergedLexicon（官方数据，无扩展包）。 */
function buildMerged() {
  return {
    daily: {
      modules: pool.modules.map(official),
      slotBanks: clone(furnaceData.slotBanks),
      slotTemplates: furnaceData.slotTemplates.map(official),
      furnace: Object.fromEntries(Object.entries(furnaceData.furnace).map(([k, v]) => [k, official(v)])),
      contrastFormulas: pool.contrastFormulas.map(official),
      delayedSeeds: pool.delayedSeeds.map(official),
      negativeConstraints: pool.negativeConstraints.map(official),
      gravityDimensions: pool.gravityDimensions.map(official),
    },
    storyArc: {
      modules: storyData.modules.map(official),
      dimensions: storyData.dimensions.map(official),
      skeletons: storyData.skeletons.map(official),
      blueprints: storyData.blueprints.map(official),
      twists: storyData.twists.map(official),
      endingTones: storyData.endingTones.map(official),
      gravityReferences: storyData.gravityReferences.map(official),
    },
    installedPackIds: [],
  };
}

/** 规范示例包：覆盖全部日常 9 板块 + 故事链 8 类资产，应零错误零警告。 */
function makeCanonicalPack() {
  return {
    schema: FATE_WEAVE_PACK_SCHEMA,
    packId: 'my_theme_pack',
    name: '我的主题扩充包',
    version: '1.0.0',
    author: 'tester',
    description: 'v1.4.0 测试用示例包',
    enabled: true,
    daily: {
      customModules: [
        { id: 'cm_tea_house', name: '茶肆闲谈', icon: '🍵', color: '#6b9b8e', domains: ['life', 'social'], description: '茶馆里的日常微互动' },
      ],
      cards: [
        {
          id: 'cm_tea_house_01',
          moduleId: 'cm_tea_house',
          title: '续水',
          text: '茶博士续水时壶嘴在半空停了一拍，像是在等你先开口。',
          level: 'L2',
          intensity: 2,
          mood: 'quiet',
          subtags: ['茶肆'],
          motifs: ['茶'],
          contextReq: [],
        },
      ],
      slotTables: {
        茶肆微动作: ['指尖沿杯沿转了一圈', '把茶盏往对面推了推', '掀开碗盖又轻轻合上', '用茶盖撇去浮沫', '替对面续了半盏', '把点心碟转向对方'],
      },
      slots: [
        {
          id: 'tpl_tea_01',
          name: '茶肆闲坐',
          sentence: '因「{{slot:日常微触发}}」，茶肆里的对话慢了下来，接着「{{slot:茶肆微动作}}」成了自然的落点。',
          domains: ['life'],
          allowSolo: true,
        },
      ],
      furnaces: [
        {
          id: 'tea_house',
          name: '茶馆闲话',
          action: ['喘息', '递茶', '续水', '落座', '抬眼', '收声', '转身', '轻咳'],
          image: ['茶烟', '茶沫', '雨声', '竹帘', '灯影', '旧账', '杯沿', '檐角'],
          actionGroups: ['G1', 'G1', 'G2', 'G2', 'G3', 'G3', 'G4', 'G4'],
          imageGroups: ['G1', 'G1', 'G2', 'G2', 'G3', 'G3', 'G4', 'G4'],
          domains: ['life'],
        },
      ],
      contrasts: [
        {
          id: 'dis_tea_01',
          title: '茶桌下的暗流',
          container: '茶肆闲聊',
          payload: '彼此试探的旧事',
          cue: '让两人用聊家常的口吻说最要紧的话，把真正的来意压在茶烟与闲话底下。',
          domains: ['life'],
        },
      ],
      foreshadowings: [
        {
          id: 'seed_tea_01',
          name: '斗笠客的旧茶',
          minDelay: 2,
          maxDelay: 5,
          stage1: '角落里有位戴斗笠的客人一直没摘帽子，茶博士却给他上了从不上菜单的旧茶。',
          stage2: '斗笠客起身时露出腕上的旧疤，茶博士低声说「你等的船今晚到」。',
          branches: {
            warm: '茶博士多摆了一碟桂花糕',
            comedic: '邻桌小孩把斗笠客的帽子碰歪了',
            suspense: '斗笠客的手指在桌面上敲了三下',
          },
          domains: ['life'],
        },
      ],
      negatives: [
        {
          id: 'sub_tea_01',
          label: '别在茶肆直接掀桌',
          symptomPrompt: '角色容易把冲突写成当众摊牌',
          constraintText: '禁止在茶馆里直接掀桌或当众摊牌，冲突只能借茶具、眼神与话里有话渗透。',
          excludeModules: ['life_friction'],
          domains: ['life'],
        },
      ],
      vectors: [{ id: 'F17', name: '茶烟余韵', weight: 3, guide: '让场景的余味停留在茶烟与杯沿的温度上，不急着收束。' }],
    },
    storyArc: {
      customThemes: [
        {
          id: 'XM_tea_arc',
          name: '茶肆旧雨',
          familyName: '茶馆旧事',
          intensity: 'tension',
          domains: ['life', 'mystery'],
          allowSolo: false,
          description: '围绕一间老茶肆展开的旧事与试探。',
          phases: {
            P1: [{ id: 'XM_tea_arc_P1_001', phase: 'P1', text: '茶肆里有人认出你袖口的旧绣纹，却只添了一句无关紧要的闲话。' }],
            P2: [{ id: 'XM_tea_arc_P2_001', phase: 'P2', text: '旧账被人翻到台面上，茶博士的手在壶盖上停了停。' }],
            P3: [{ id: 'XM_tea_arc_P3_001', phase: 'P3', text: '斗笠客把旧茶推到桌心，等你先表态。' }],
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
          id: 'sk_tea_4',
          name: '茶肆四拍',
          title: '茶肆旧事四拍',
          rhythm: '慢热·试探·翻账·回甘',
          defaultEndingTone: 'return_normal',
          beats: [
            { beatIndex: 0, phase: 'P1', title: '入座', structuralTask: '让人物在茶肆里坐定，并埋下第一点旧识的痕迹。', vectorAffinity: ['V06', 'V08'], onionLockMode: 'full', isTwistAnchor: false },
            { beatIndex: 1, phase: 'P2', title: '试探', structuralTask: '用茶具与闲话试探彼此的来意，保持表面体面。', vectorAffinity: ['V06'], onionLockMode: 'half', isTwistAnchor: false },
            { beatIndex: 2, phase: 'P3', title: '翻账', structuralTask: '把旧账摆上桌面，让暗牌的第一段线索浮出。', vectorAffinity: ['V08'], onionLockMode: 'half', isTwistAnchor: true },
            { beatIndex: 3, phase: 'P4', title: '回甘', structuralTask: '在茶凉之前给出一个有余味的收束或新的钩子。', vectorAffinity: ['V06'], onionLockMode: 'off', isTwistAnchor: false },
          ],
        },
      ],
      blueprints: [
        {
          id: 'bp_tea_01',
          name: '茶肆旧雨·四拍',
          skeletonId: 'sk_tea_4',
          themes: [{ id: 'XM_tea_arc', primary: true }, { id: 'M01', primary: false }],
          recommendedTwistLifecycle: 'two_stage',
          defaultEndingTone: 'return_normal',
        },
      ],
      twists: [
        {
          id: 'tw_tea_01',
          name: '旧茶新客',
          lifecycle: 'two_stage',
          intensity: 'tension',
          allowSolo: false,
          seedCue: '斗笠客的杯底压着一张二十年前的茶票，茶博士收杯时把它悄悄扣在掌心。',
          revealCue: '茶票背面写着当年真正点茶的人的名字，正是此刻坐在对面替你添茶的人。',
        },
      ],
      endingTones: [{ id: 'tone_tea_done', name: '茶凉余温', icon: '🍵', cue: '以茶凉人未散作结，把未说尽的话留在杯底。' }],
      gravityRefs: [{ id: 'g_tea_01', group: 'tea', groupName: '茶馆旧雨', text: '茶肆的规矩与人情，是压在这段关系上的隐形重量。' }],
    },
  };
}

const mergedBase = buildMerged();

const codes = (list) => list.map((x) => x.code);
const hasCode = (list, code) => list.some((x) => x.code === code);
const hasWarn = (res, code) => hasCode(res.warnings, code);
const hasErr = (res, code) => hasCode(res.errors, code);
const issuePath = (list, code) => list.filter((x) => x.code === code).map((x) => x.path);
const validResult = (res) => {
  assert.equal(res.ok, true, `应通过，但出现错误：${JSON.stringify(res.errors)}`);
  assert.deepEqual(res.errors, []);
  assert.ok(res.pack, '通过时 pack 应为归一化后的包对象');
};

// ---------------------------------------------------------------------------
// 1. 合法包 / 结构 / 统计 / 合并词库兼容
// ---------------------------------------------------------------------------

test('合法完整包：ok、无错、统计与归一化正确', () => {
  const pack = makeCanonicalPack();
  const res = validatePack(pack, mergedBase);
  validResult(res);
  assert.equal(res.packId, 'my_theme_pack');
  assert.equal(res.packName, '我的主题扩充包');
  assert.equal(res.version, '1.0.0');
  assert.equal(res.upgrade, false);
  assert.deepEqual(res.stats.daily, {
    customModules: 1, cards: 1, slotTables: 1, slots: 1, furnaces: 1, contrasts: 1, foreshadowings: 1, negatives: 1, vectors: 1,
  });
  assert.deepEqual(res.stats.storyArc, {
    customThemes: 1, themeCards: 1, vectors: 2, skeletons: 1, blueprints: 1, twists: 1, endingTones: 1, gravityRefs: 1,
  });
  assert.equal(res.stats.totalItems, 18);
  assert.ok(res.stats.bytes > 1000);
  assert.ok(res.stats.kb > 1);
  assert.ok(Math.abs(res.stats.kb - res.stats.bytes / 1024) < 0.07, 'kb 应为 bytes/1024 的近似值');

  // 归一化结果：ID、别名、槽位、题材卡等
  const out = res.pack;
  assert.equal(out.schema, FATE_WEAVE_PACK_SCHEMA);
  assert.equal(out.packId, 'my_theme_pack');
  assert.equal(out.daily.customModules[0].id, 'cm_tea_house');
  assert.equal(out.daily.cards[0].moduleId, 'cm_tea_house');
  assert.match(out.daily.slots[0].template, /\{\{slot:茶肆微动作\}\}/);
  assert.equal(out.storyArc.customThemes[0].id, 'XM_tea_arc');
  assert.equal(out.storyArc.skeletons[0].id, 'sk_tea_4');
  assert.equal(out.storyArc.blueprints[0].skeletonId, 'sk_tea_4');
  assert.equal(out.storyArc.twists[0].lifecycle, 'two_stage');
  assert.equal(out.storyArc.endingTones[0].id, 'tone_tea_done');
  // 可二次序列化
  assert.doesNotThrow(() => JSON.stringify(out));
});

test('validatePack 接受 JSON 字符串', () => {
  const pack = makeCanonicalPack();
  const res = validatePack(JSON.stringify(pack), mergedBase);
  validResult(res);
  assert.equal(res.packId, 'my_theme_pack');
  assert.equal(res.stats.totalItems, 18);

  // { pack: {...} } 包装（对象与 JSON 字符串）
  const wrapped = validatePack({ pack }, mergedBase);
  validResult(wrapped);
  assert.equal(wrapped.packId, 'my_theme_pack');
  assert.equal(wrapped.stats.totalItems, 18);
  const wrappedStr = validatePack(JSON.stringify({ pack }), mergedBase);
  validResult(wrappedStr);
  assert.equal(wrappedStr.packId, 'my_theme_pack');
});

test('合并词库多种形态兼容；缺失时降级不 throw', () => {
  const pack = makeCanonicalPack();

  // { daily, storyArc }（UI 常用）
  validResult(validatePack(pack, { daily: mergedBase.daily, storyArc: mergedBase.storyArc }));
  // { daily, story }
  validResult(validatePack(pack, { daily: mergedBase.daily, story: mergedBase.storyArc }));
  // 组合对象 { dailyLexicon, storyLexicon }
  validResult(validatePack(pack, { dailyLexicon: mergedBase.daily, storyLexicon: mergedBase.storyArc }));
  // { lexicon: { daily, storyArc } }
  validResult(validatePack(pack, { lexicon: { daily: mergedBase.daily, storyArc: mergedBase.storyArc } }));
  // 数组 [daily, storyArc]
  validResult(validatePack(pack, [mergedBase.daily, mergedBase.storyArc]));
  // 第二参为空对象，走 options.baseMerged
  validResult(validatePack(pack, {}, { baseMerged: mergedBase }));
  // 扁平合并对象（daily 键与 story 键在同一对象）
  validResult(validatePack(pack, { ...mergedBase.daily, ...mergedBase.storyArc }));

  // 完全缺失词库：不 throw，但槽位断链应报错（不静默通过）
  let res;
  assert.doesNotThrow(() => { res = validatePack(pack, undefined); });
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'slot_ref_missing'), true);
  assert.equal(res.pack, null);

  // 畸形入参：不 throw
  assert.doesNotThrow(() => validatePack(pack, null));
  assert.doesNotThrow(() => validatePack(pack, 123));
  assert.doesNotThrow(() => validatePack(pack, 'not-a-lexicon'));
  assert.doesNotThrow(() => validatePack(pack, { daily: null, storyArc: 'bad' }));
});

test('顶层结构错误：坏 schema / 空 packId / 不安全 packId / 空 name', () => {
  // 坏 schema
  let p = makeCanonicalPack();
  p.schema = 'fate_weave_pack_v2';
  let res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'schema_invalid'), true);
  assert.deepEqual(issuePath(res.errors, 'schema_invalid'), ['schema']);
  assert.equal(res.pack, null);

  // 缺 schema
  p = makeCanonicalPack();
  delete p.schema;
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'schema_invalid'), true);
  assert.deepEqual(issuePath(res.errors, 'schema_invalid'), ['schema']);

  // 空 packId
  p = makeCanonicalPack();
  p.packId = '   ';
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'pack_id_required'), true);
  assert.deepEqual(issuePath(res.errors, 'pack_id_required'), ['packId']);

  // 不安全 packId
  for (const badId of ['../evil', 'has space', '中文包', 'a/b', 'x'.repeat(80)]) {
    p = makeCanonicalPack();
    p.packId = badId;
    res = validatePack(p, mergedBase);
    assert.equal(res.ok, false, `packId「${badId}」应被拒绝`);
    assert.equal(hasErr(res, 'pack_id_invalid'), true, `packId「${badId}」应报 pack_id_invalid`);
    assert.deepEqual(issuePath(res.errors, 'pack_id_invalid'), ['packId']);
  }

  // 空 name
  p = makeCanonicalPack();
  p.name = '';
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'name_required'), true);
  assert.deepEqual(issuePath(res.errors, 'name_required'), ['name']);

  // packId 合法字符（点/连字符/下划线）
  p = makeCanonicalPack();
  p.packId = 'tea-pack_v1.2';
  validResult(validatePack(p, mergedBase));
});

test('非对象 / 坏 JSON / 空字符串：返回错误且不 throw', () => {
  for (const input of [null, undefined, 123, true, [], '"str"']) {
    let res;
    assert.doesNotThrow(() => { res = validatePack(input, mergedBase); });
    assert.equal(res.ok, false);
    assert.ok(res.errors.length >= 1);
    assert.equal(res.pack, null);
    assert.ok(res.stats && res.stats.daily && res.stats.storyArc);
    assert.equal(Array.isArray(res.warnings), true);
  }

  let res = validatePack('{bad json', mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'json_invalid'), true);
  assert.deepEqual(issuePath(res.errors, 'json_invalid'), ['$']);

  res = validatePack('   ', mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'json_empty'), true);
  assert.equal(res.pack, null);

  res = validatePack('[]', mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'pack_type'), true);
  assert.equal(res.pack, null);
});

test('local_user_pack 保留值：仅 warning，不阻断', () => {
  const p = makeCanonicalPack();
  p.packId = LOCAL_USER_PACK_ID;
  const res = validatePack(p, mergedBase);
  validResult(res);
  assert.equal(res.packId, LOCAL_USER_PACK_ID);
  assert.equal(hasWarn(res, 'reserved_pack_id'), true);
  assert.equal(hasErr(res, 'reserved_pack_id'), false);
});

test('未知顶层/板块字段：warning 且不阻断', () => {
  const p = makeCanonicalPack();
  p.fooBar = 1;
  p.daily.unknownDaily = true;
  p.storyArc.unknownStory = {};
  const res = validatePack(p, mergedBase);
  validResult(res);
  const unknownPaths = issuePath(res.warnings, 'unknown_field');
  assert.ok(unknownPaths.includes('fooBar'));
  assert.ok(unknownPaths.includes('daily.unknownDaily'));
  assert.ok(unknownPaths.includes('storyArc.unknownStory'));
});

// ---------------------------------------------------------------------------
// 2. 日常槽位 / 熔炉 / 其他板块
// ---------------------------------------------------------------------------

test('槽位断链：缺表、空表、各板块 {{slot:…}} 均报错并指出位置', () => {
  const p = makeCanonicalPack();
  p.daily.slots[0].sentence = '因「{{slot:missing_table}}」，对话慢了下来。';
  p.daily.cards[0].text = '茶博士停了一拍，忽然「{{slot:missing_card}}」。';
  p.daily.furnaces[0].action[0] = '{{slot:missing_furnace}}';
  p.daily.contrasts[0].cue = '让两人「{{slot:missing_contrast}}」地说下去。';
  p.daily.foreshadowings[0].stage2 = '斗笠客「{{slot:missing_seed}}」时露出旧疤。';
  p.daily.negatives[0].constraintText = '禁止「{{slot:missing_sub}}」式摊牌。';

  const res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(res.pack, null);
  const missing = res.errors.filter((e) => e.code === 'slot_ref_missing');
  assert.equal(missing.length, 6, `应有 6 处断链，实际：${JSON.stringify(missing)}`);
  const byPath = Object.fromEntries(missing.map((e) => [e.path, e]));
  assert.ok(byPath['daily.slots[0].sentence']);
  assert.ok(byPath['daily.cards[0].text']);
  assert.ok(byPath['daily.furnaces[0].action[0]']);
  assert.ok(byPath['daily.contrasts[0].cue']);
  assert.ok(byPath['daily.foreshadowings[0].stage2']);
  assert.ok(byPath['daily.negatives[0].constraintText']);
  for (const [table, entry] of Object.entries({
    missing_table: byPath['daily.slots[0].sentence'],
    missing_card: byPath['daily.cards[0].text'],
    missing_furnace: byPath['daily.furnaces[0].action[0]'],
    missing_contrast: byPath['daily.contrasts[0].cue'],
    missing_seed: byPath['daily.foreshadowings[0].stage2'],
    missing_sub: byPath['daily.negatives[0].constraintText'],
  })) {
    assert.match(entry.message, new RegExp(table), `message 应包含缺失表名 ${table}`);
    assert.match(entry.message, /断链|缺失/);
  }
});

test('槽位空表：声明空表阻断、引用空表断链；合并库空表也断链', () => {
  // 声明空表且被引用
  let p = makeCanonicalPack();
  p.daily.slotTables['空表'] = [];
  p.daily.slots[0].sentence = '因「{{slot:空表}}」，对话慢了下来。';
  let res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'slot_table_empty'), true);
  const emptyTable = res.errors.find((e) => e.code === 'slot_table_empty');
  assert.match(emptyTable.path, /空表/);
  assert.match(emptyTable.message, /空表/);
  assert.equal(hasErr(res, 'slot_ref_missing'), true);
  assert.deepEqual(issuePath(res.errors, 'slot_ref_missing'), ['daily.slots[0].sentence']);

  // 声明空表但未被引用：仍阻断
  p = makeCanonicalPack();
  p.daily.slotTables['没人用的空表'] = [];
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'slot_table_empty'), true);

  // 合并库中同名表为空（被其他包声明为空）：引用也应断链
  p = makeCanonicalPack();
  p.daily.slots[0].sentence = '因「{{slot:空表}}」，对话慢了下来。';
  const mergedWithEmpty = buildMerged();
  mergedWithEmpty.daily.slotBanks = { ...mergedWithEmpty.daily.slotBanks, 空表: [] };
  res = validatePack(p, mergedWithEmpty);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'slot_ref_missing'), true);
  assert.match(res.errors.find((e) => e.code === 'slot_ref_missing').message, /空表/);
});

test('槽位：空格占位符仅 warning 并自动对齐；text 别名；空模板回填；表合并 warning', () => {
  // 空格占位符 + 自动修正
  let p = makeCanonicalPack();
  p.daily.slots[0].sentence = '因「{{slot: 日常微触发 }}」，茶肆安静下来。';
  let res = validatePack(p, mergedBase);
  validResult(res);
  assert.equal(hasWarn(res, 'slot_ref_spacing'), true);
  assert.match(res.pack.daily.slots[0].sentence, /\{\{slot:日常微触发\}\}/);
  assert.doesNotMatch(res.pack.daily.slots[0].sentence, /\{\{slot: 日常微触发 \}\}/);

  // 槽位正文写在 text 字段（兼容别名）
  p = makeCanonicalPack();
  p.daily.slots[0] = { id: 'tpl_tea_02', name: 'text槽位', text: '因「{{slot:茶肆微动作}}」，茶肆安静下来。', domains: ['life'], allowSolo: true };
  res = validatePack(p, mergedBase);
  validResult(res);
  assert.equal(res.pack.daily.slots[0].template, '因「{{slot:茶肆微动作}}」，茶肆安静下来。');
  assert.equal(res.pack.daily.slots[0].sentence, '因「{{slot:茶肆微动作}}」，茶肆安静下来。');

  // 空模板 + 有效 sentence：归一化前回填，避免运行时空模板
  p = makeCanonicalPack();
  p.daily.slots[0].template = '';
  res = validatePack(p, mergedBase);
  validResult(res);
  assert.equal(res.pack.daily.slots[0].template, p.daily.slots[0].sentence);

  // 与已启用表同名：warning 且追加合并（不阻断）
  p = makeCanonicalPack();
  p.daily.slotTables['日常微触发'] = ['本包新增触发词'];
  res = validatePack(p, mergedBase);
  validResult(res);
  assert.equal(hasWarn(res, 'slot_table_merge'), true);
  assert.equal(hasErr(res, 'slot_table_merge'), false);
});

test('槽位模板：缺少正文 / 非数组槽位表 / 非字符串词条', () => {
  let p = makeCanonicalPack();
  delete p.daily.slots[0].sentence;
  let res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'slot_text_missing'), true);
  assert.deepEqual(issuePath(res.errors, 'slot_text_missing'), ['daily.slots[0].template']);

  p = makeCanonicalPack();
  p.daily.slotTables = 'bad';
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'slot_tables_type'), true);

  p = makeCanonicalPack();
  p.daily.slotTables['茶肆微动作'] = ['正常词', 42];
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'slot_table_item_type'), true);
  assert.match(issuePath(res.errors, 'slot_table_item_type')[0], /^daily\.slotTables/);
});

test('熔炉同组撞词阻断；不同组错位允许', () => {
  // 同组撞词：action[0]='喘息'(G1) 与 image[0]='喘息'(G1)
  let p = makeCanonicalPack();
  p.daily.furnaces[0].image[0] = '喘息';
  let res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'furnace_word_collision'), true);
  const collisions = res.errors.filter((e) => e.code === 'furnace_word_collision');
  assert.equal(collisions.length, 1);
  assert.equal(collisions[0].path, 'daily.furnaces[0].image[0]');
  assert.match(collisions[0].message, /喘息/);
  assert.match(collisions[0].message, /G1/);
  assert.match(collisions[0].message, /action\[0\]/);
  assert.equal(res.pack, null);

  // 同词不同组：允许（设计上的错位碰撞）
  p = makeCanonicalPack();
  p.daily.furnaces[0].image[0] = '喘息';
  p.daily.furnaces[0].imageGroups = ['G2', 'G1', 'G2', 'G2', 'G3', 'G3', 'G4', 'G4'];
  res = validatePack(p, mergedBase);
  validResult(res);
  assert.equal(hasErr(res, 'furnace_word_collision'), false);

  // 多条左右词同组重复也应全部报出
  p = makeCanonicalPack();
  p.daily.furnaces[0].action = ['递茶', '续水'];
  p.daily.furnaces[0].image = ['递茶', '续水'];
  p.daily.furnaces[0].actionGroups = ['G1', 'G2'];
  p.daily.furnaces[0].imageGroups = ['G1', 'G2'];
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(res.errors.filter((e) => e.code === 'furnace_word_collision').length, 2);
});

test('熔炉空侧、空子组、扁平分组不足、嵌套分组兼容', () => {
  // 空侧
  let p = makeCanonicalPack();
  p.daily.furnaces[0].action = [];
  let res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'furnace_side_empty'), true);
  assert.deepEqual(issuePath(res.errors, 'furnace_side_empty'), ['daily.furnaces[0].action']);

  p = makeCanonicalPack();
  p.daily.furnaces[0].image = [];
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.deepEqual(issuePath(res.errors, 'furnace_side_empty'), ['daily.furnaces[0].image']);

  // 扁平标签少于词数：warning（未覆盖的词运行时按 G1–G4 轮转），不阻断
  p = makeCanonicalPack();
  p.daily.furnaces[0].action = ['喘息', '递茶'];
  p.daily.furnaces[0].actionGroups = ['G1'];
  p.daily.furnaces[0].image = ['茶烟', '茶沫'];
  p.daily.furnaces[0].imageGroups = ['G1', 'G2'];
  res = validatePack(p, mergedBase);
  validResult(res);
  assert.equal(hasWarn(res, 'furnace_group_misaligned'), true);
  assert.equal(hasErr(res, 'furnace_group_empty'), false);

  // 嵌套分组：合法
  p = makeCanonicalPack();
  p.daily.furnaces[0] = {
    id: 'tea_house',
    name: '茶馆闲话',
    action: ['喘息', '递茶', '续水'],
    image: ['茶烟', '雨声', '灯影'],
    actionGroups: [['喘息', '递茶'], ['续水']],
    imageGroups: [['茶烟'], ['雨声', '灯影']],
  };
  res = validatePack(p, mergedBase);
  validResult(res);
  assert.equal(hasErr(res, 'furnace_word_collision'), false);

  // 嵌套分组：空子组 → 阻断
  p = makeCanonicalPack();
  p.daily.furnaces[0].action = ['喘息', '递茶'];
  p.daily.furnaces[0].actionGroups = [['喘息', '递茶'], []];
  p.daily.furnaces[0].image = ['茶烟', '雨声'];
  p.daily.furnaces[0].imageGroups = [['茶烟'], ['雨声']];
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'furnace_group_empty'), true);
  assert.match(issuePath(res.errors, 'furnace_group_empty')[0], /^daily\.furnaces\[0\]\.actionGroups\[1\]$/);

  // 嵌套展开数量与词表不一致：warning，不阻断（运行时回退 G1–G4）
  p = makeCanonicalPack();
  p.daily.furnaces[0].action = ['喘息', '递茶'];
  p.daily.furnaces[0].actionGroups = [['喘息'], ['递茶', '续水']];
  p.daily.furnaces[0].image = ['茶烟', '雨声'];
  p.daily.furnaces[0].imageGroups = [['茶烟'], ['雨声']];
  res = validatePack(p, mergedBase);
  validResult(res);
  assert.equal(hasWarn(res, 'furnace_group_misaligned'), true);

  // 熔炉对象映射形态（id → 熔炉）
  p = makeCanonicalPack();
  p.daily.furnaces = { tea_house: p.daily.furnaces[0] };
  res = validatePack(p, mergedBase);
  validResult(res);
  assert.equal(res.stats.daily.furnaces, 1);
});

test('日常：卡/大类/反差/伏笔/减法/向量的必填与阻断', () => {
  // 卡缺模块 / 缺正文 / 缺 id
  let p = makeCanonicalPack();
  delete p.daily.cards[0].moduleId;
  let res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'card_module_missing'), true);
  assert.deepEqual(issuePath(res.errors, 'card_module_missing'), ['daily.cards[0].moduleId']);

  p = makeCanonicalPack();
  p.daily.cards[0].moduleId = 'cm_missing_module';
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'card_module_unknown'), true);
  assert.deepEqual(issuePath(res.errors, 'card_module_unknown'), ['daily.cards[0].moduleId']);

  p = makeCanonicalPack();
  delete p.daily.cards[0].text;
  delete p.daily.cards[0].cue;
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'card_text_missing'), true);
  assert.deepEqual(issuePath(res.errors, 'card_text_missing'), ['daily.cards[0].text']);

  // 自定义大类缺 id 阻断；缺 name 仅 warning
  p = makeCanonicalPack();
  delete p.daily.customModules[0].id;
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'module_id_missing'), true);

  p = makeCanonicalPack();
  delete p.daily.customModules[0].name;
  res = validatePack(p, mergedBase);
  validResult(res);
  assert.equal(hasWarn(res, 'module_name_missing'), true);

  // 反差缺内容阻断
  p = makeCanonicalPack();
  delete p.daily.contrasts[0].cue;
  delete p.daily.contrasts[0].container;
  delete p.daily.contrasts[0].payload;
  delete p.daily.contrasts[0].title;
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'contrast_content_missing'), true);
  assert.deepEqual(issuePath(res.errors, 'contrast_content_missing'), ['daily.contrasts[0]']);

  // 减法缺 constraintText 阻断（引擎只接受字符串 constraintText）
  p = makeCanonicalPack();
  delete p.daily.negatives[0].constraintText;
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'negative_constraint_missing'), true);
  assert.deepEqual(issuePath(res.errors, 'negative_constraint_missing'), ['daily.negatives[0].constraintText']);

  // 日常向量 id 非法阻断
  p = makeCanonicalPack();
  p.daily.vectors[0].id = 'X1';
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'daily_vector_id_invalid'), true);
  assert.deepEqual(issuePath(res.errors, 'daily_vector_id_invalid'), ['daily.vectors[0].id']);

  // 伏笔缺 stage 仅 warning（软提醒）
  p = makeCanonicalPack();
  delete p.daily.foreshadowings[0].stage2;
  res = validatePack(p, mergedBase);
  validResult(res);
  assert.equal(hasWarn(res, 'foreshadowing_stage_missing'), true);
});

// ---------------------------------------------------------------------------
// 3. 故事链：题材/题卡/暗牌/骨架/蓝图/镜头词条
// ---------------------------------------------------------------------------

test('非法 phase：骨架节拍、顶层题卡、题材相位键、内联卡', () => {
  // 骨架节拍 P5
  let p = makeCanonicalPack();
  p.storyArc.skeletons[0].beats[1].phase = 'P5';
  let res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'phase_invalid'), true);
  assert.deepEqual(issuePath(res.errors, 'phase_invalid'), ['storyArc.skeletons[0].beats[1].phase']);

  // 顶层题卡 P9
  p = makeCanonicalPack();
  p.storyArc.themeCards[0].phase = 'P9';
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.deepEqual(issuePath(res.errors, 'phase_invalid'), ['storyArc.themeCards[0].phase']);

  // 顶层题卡缺 phase
  p = makeCanonicalPack();
  delete p.storyArc.themeCards[0].phase;
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'phase_missing'), true);
  assert.deepEqual(issuePath(res.errors, 'phase_missing'), ['storyArc.themeCards[0].phase']);

  // 自定义题材 phases 键非法
  p = makeCanonicalPack();
  p.storyArc.customThemes[0].phases.P5 = [{ id: 'XM_tea_arc_P5_001', phase: 'P5', text: '越界相位' }];
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  const phaseErr = res.errors.find((e) => e.code === 'phase_invalid');
  assert.match(phaseErr.path, /^storyArc\.customThemes\[0\]\.phases\.P5$/);
  assert.match(phaseErr.message, /P1 \| P2 \| P3 \| P4/);

  // 内联相位卡 phase 非法
  p = makeCanonicalPack();
  p.storyArc.customThemes[0].phases.P1[0].phase = 'PX';
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.deepEqual(issuePath(res.errors, 'phase_invalid'), ['storyArc.customThemes[0].phases.P1[0].phase']);

  // 内联相位卡 phase 与桶不一致：仅 warning
  p = makeCanonicalPack();
  p.storyArc.customThemes[0].phases.P1[0].phase = 'P2';
  res = validatePack(p, mergedBase);
  validResult(res);
  assert.equal(hasWarn(res, 'phase_mismatch'), true);
});

test('题材卡 intensity 非法；自定义题材 intensity 非法', () => {
  let p = makeCanonicalPack();
  p.storyArc.themeCards[0].intensity = 'hot';
  let res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'intensity_invalid'), true);
  assert.deepEqual(issuePath(res.errors, 'intensity_invalid'), ['storyArc.themeCards[0].intensity']);

  p = makeCanonicalPack();
  p.storyArc.customThemes[0].intensity = 'very-hot';
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'intensity_invalid'), true);
  assert.deepEqual(issuePath(res.errors, 'intensity_invalid'), ['storyArc.customThemes[0].intensity']);

  // 合法值 tension 已由规范包覆盖；light / intense 也合法
  p = makeCanonicalPack();
  p.storyArc.themeCards[0].intensity = 'light';
  validResult(validatePack(p, mergedBase));
  p.storyArc.themeCards[0].intensity = 'intense';
  validResult(validatePack(p, mergedBase));
});

test('two_stage 暗牌必须同时含 seedCue 与 revealCue', () => {
  // 缺 seedCue
  let p = makeCanonicalPack();
  p.storyArc.twists[0].seedCue = '';
  let res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'twist_seed_cue_missing'), true);
  assert.deepEqual(issuePath(res.errors, 'twist_seed_cue_missing'), ['storyArc.twists[0].seedCue']);

  // 缺 revealCue
  p = makeCanonicalPack();
  delete p.storyArc.twists[0].revealCue;
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'twist_reveal_cue_missing'), true);
  assert.deepEqual(issuePath(res.errors, 'twist_reveal_cue_missing'), ['storyArc.twists[0].revealCue']);

  // 两者都缺
  p = makeCanonicalPack();
  p.storyArc.twists[0].seedCue = '   ';
  p.storyArc.twists[0].revealCue = '';
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(res.errors.filter((e) => e.code === 'twist_seed_cue_missing').length, 1);
  assert.equal(res.errors.filter((e) => e.code === 'twist_reveal_cue_missing').length, 1);

  // type: 'two_stage' 兼容（无 lifecycle）：仍强制两段 cue
  p = makeCanonicalPack();
  p.storyArc.twists[0] = { id: 'tw_tea_01', name: '旧茶新客', type: 'two_stage', seedCue: '', revealCue: '茶票背面写着真相。' };
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.deepEqual(issuePath(res.errors, 'twist_seed_cue_missing'), ['storyArc.twists[0].seedCue']);

  // type: 'two_stage' 且 cue 齐全：通过，且归一化后 lifecycle 补齐为 two_stage
  p = makeCanonicalPack();
  p.storyArc.twists[0] = { id: 'tw_tea_01', name: '旧茶新客', type: 'two_stage', seedCue: '杯底压着旧茶票。', revealCue: '茶票背面写着真相。' };
  res = validatePack(p, mergedBase);
  validResult(res);
  assert.equal(res.pack.storyArc.twists[0].lifecycle, 'two_stage');

  // twoStage: true 兼容
  p = makeCanonicalPack();
  p.storyArc.twists[0] = { id: 'tw_tea_01', name: '旧茶新客', twoStage: true, seedCue: '', revealCue: '真相。' };
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'twist_seed_cue_missing'), true);

  // mid_ambush 不要求 seedCue/revealCue
  p = makeCanonicalPack();
  p.storyArc.twists[0] = { id: 'tw_tea_01', name: '旧茶新客', lifecycle: 'mid_ambush', intensity: 'light' };
  res = validatePack(p, mergedBase);
  validResult(res);

  // lifecycle 非法
  p = makeCanonicalPack();
  p.storyArc.twists[0].lifecycle = 'weird';
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'twist_lifecycle_invalid'), true);
  assert.deepEqual(issuePath(res.errors, 'twist_lifecycle_invalid'), ['storyArc.twists[0].lifecycle']);
});

test('骨架：至少 2 节；节拍必要字段与 onionLockMode 枚举', () => {
  // 只有 1 节
  let p = makeCanonicalPack();
  p.storyArc.skeletons[0].beats = p.storyArc.skeletons[0].beats.slice(0, 1);
  let res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'skeleton_beats_min'), true);
  assert.deepEqual(issuePath(res.errors, 'skeleton_beats_min'), ['storyArc.skeletons[0].beats']);
  assert.match(res.errors.find((e) => e.code === 'skeleton_beats_min').message, /至少需要 2 节/);

  // beats 缺失
  p = makeCanonicalPack();
  delete p.storyArc.skeletons[0].beats;
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'skeleton_beats_required'), true);

  // 节拍 phase 缺失 / onionLockMode 非法 / 缺失 / title 缺失 / structuralTask 缺失
  p = makeCanonicalPack();
  delete p.storyArc.skeletons[0].beats[0].phase;
  delete p.storyArc.skeletons[0].beats[1].onionLockMode;
  p.storyArc.skeletons[0].beats[2].onionLockMode = 'sticky';
  delete p.storyArc.skeletons[0].beats[1].title;
  p.storyArc.skeletons[0].beats[2].structuralTask = '';
  p.storyArc.skeletons[0].beats[3].phase = 'P0';
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'phase_missing'), true);
  assert.ok(issuePath(res.errors, 'phase_missing').includes('storyArc.skeletons[0].beats[0].phase'));
  assert.equal(hasErr(res, 'onion_lock_missing'), true);
  assert.deepEqual(issuePath(res.errors, 'onion_lock_missing'), ['storyArc.skeletons[0].beats[1].onionLockMode']);
  assert.equal(hasErr(res, 'onion_lock_invalid'), true);
  assert.deepEqual(issuePath(res.errors, 'onion_lock_invalid'), ['storyArc.skeletons[0].beats[2].onionLockMode']);
  assert.match(res.errors.find((e) => e.code === 'onion_lock_invalid').message, /full \| half \| off/);
  assert.equal(hasErr(res, 'beat_title_missing'), true);
  assert.deepEqual(issuePath(res.errors, 'beat_title_missing'), ['storyArc.skeletons[0].beats[1].title']);
  assert.equal(hasErr(res, 'beat_task_missing'), true);
  assert.deepEqual(issuePath(res.errors, 'beat_task_missing'), ['storyArc.skeletons[0].beats[2].structuralTask']);
  assert.ok(issuePath(res.errors, 'phase_invalid').includes('storyArc.skeletons[0].beats[3].phase'));

  // 超过 8 节：warning（归一化只保留前 8 节）
  p = makeCanonicalPack();
  p.storyArc.skeletons[0].beats = Array.from({ length: 9 }, (_, i) => ({
    beatIndex: i, phase: ['P1', 'P2', 'P3', 'P4'][i % 4], title: `节拍${i + 1}`, structuralTask: `任务${i + 1}`,
    vectorAffinity: ['V06'], onionLockMode: 'full', isTwistAnchor: false,
  }));
  res = validatePack(p, mergedBase);
  validResult(res);
  assert.equal(hasWarn(res, 'skeleton_beats_truncated'), true);
  assert.equal(res.pack.storyArc.skeletons[0].beats.length, 8);
});

test('蓝图：skeletonId / themes 必须在合并库或本包中存在', () => {
  // 骨架不存在
  let p = makeCanonicalPack();
  p.storyArc.blueprints[0].skeletonId = 'sk_missing';
  let res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'blueprint_skeleton_unknown'), true);
  assert.deepEqual(issuePath(res.errors, 'blueprint_skeleton_unknown'), ['storyArc.blueprints[0].skeletonId']);
  assert.match(res.errors.find((e) => e.code === 'blueprint_skeleton_unknown').message, /sk_missing/);

  // 缺 skeletonId
  p = makeCanonicalPack();
  delete p.storyArc.blueprints[0].skeletonId;
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'blueprint_skeleton_missing'), true);
  assert.deepEqual(issuePath(res.errors, 'blueprint_skeleton_missing'), ['storyArc.blueprints[0].skeletonId']);

  // themes 含不存在题材（字符串项）
  p = makeCanonicalPack();
  p.storyArc.blueprints[0].themes = [{ id: 'XM_tea_arc', primary: true }, 'M99'];
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'blueprint_theme_unknown'), true);
  assert.deepEqual(issuePath(res.errors, 'blueprint_theme_unknown'), ['storyArc.blueprints[0].themes[1]']);
  assert.match(res.errors.find((e) => e.code === 'blueprint_theme_unknown').message, /M99/);

  // themes 含不存在题材（对象项）
  p = makeCanonicalPack();
  p.storyArc.blueprints[0].themes = [{ id: 'XM_ghost', primary: true }];
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.deepEqual(issuePath(res.errors, 'blueprint_theme_unknown'), ['storyArc.blueprints[0].themes[0].id']);

  // themes 不是数组
  p = makeCanonicalPack();
  p.storyArc.blueprints[0].themes = 'M01';
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'blueprint_themes_type'), true);
  assert.deepEqual(issuePath(res.errors, 'blueprint_themes_type'), ['storyArc.blueprints[0].themes']);

  // 缺 themes：仅 warning，不阻断
  p = makeCanonicalPack();
  delete p.storyArc.blueprints[0].themes;
  res = validatePack(p, mergedBase);
  validResult(res);
  assert.equal(hasWarn(res, 'blueprint_themes_missing'), true);

  // 空 themes：仅 warning
  p = makeCanonicalPack();
  p.storyArc.blueprints[0].themes = [];
  res = validatePack(p, mergedBase);
  validResult(res);
  assert.equal(hasWarn(res, 'blueprint_themes_empty'), true);

  // recommendedTwistLifecycle 非法
  p = makeCanonicalPack();
  p.storyArc.blueprints[0].recommendedTwistLifecycle = 'forever';
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'blueprint_lifecycle_invalid'), true);

  // 只引用官方题材 + 官方骨架：通过
  p = makeCanonicalPack();
  p.storyArc.blueprints[0] = { id: 'bp_tea_01', name: '只用官方题材', skeletonId: 'sk_classic_4', themes: ['M01', 'M02'] };
  res = validatePack(p, mergedBase);
  validResult(res);
  assert.equal(res.pack.storyArc.blueprints[0].skeletonId, 'sk_classic_4');
});

test('题材卡：目标题材不存在 / 缺 moduleId / 缺 id / 缺正文', () => {
  let p = makeCanonicalPack();
  p.storyArc.themeCards[0].moduleId = 'XM_missing_theme';
  let res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'theme_card_theme_unknown'), true);
  assert.deepEqual(issuePath(res.errors, 'theme_card_theme_unknown'), ['storyArc.themeCards[0].moduleId']);
  assert.match(res.errors.find((e) => e.code === 'theme_card_theme_unknown').message, /XM_missing_theme/);

  p = makeCanonicalPack();
  delete p.storyArc.themeCards[0].moduleId;
  delete p.storyArc.themeCards[0].themeId;
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'theme_card_theme_missing'), true);
  assert.deepEqual(issuePath(res.errors, 'theme_card_theme_missing'), ['storyArc.themeCards[0].moduleId']);

  p = makeCanonicalPack();
  delete p.storyArc.themeCards[0].id;
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'theme_card_id_missing'), true);
  assert.deepEqual(issuePath(res.errors, 'theme_card_id_missing'), ['storyArc.themeCards[0].id']);

  p = makeCanonicalPack();
  p.storyArc.themeCards[0].text = '';
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'theme_card_text_missing'), true);
  assert.deepEqual(issuePath(res.errors, 'theme_card_text_missing'), ['storyArc.themeCards[0].text']);

  // 顶层题卡指向官方题材：通过
  p = makeCanonicalPack();
  p.storyArc.themeCards[0] = { id: 'M01_P2_999', moduleId: 'M01', phase: 'P2', text: '茶肆里有人提起旧年的那场雨。' };
  res = validatePack(p, mergedBase);
  validResult(res);
});

test('故事链镜头词条：单条与维度形式、维度校验', () => {
  // 单条词条 dimensionId 非法
  let p = makeCanonicalPack();
  p.storyArc.vectors = [{ dimensionId: 'X06', index: 101, text: '茶烟遮住眼神。' }];
  let res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'story_vector_dimension_invalid'), true);
  assert.deepEqual(issuePath(res.errors, 'story_vector_dimension_invalid'), ['storyArc.vectors[0].dimensionId']);

  // 单条词条引用不存在的维度
  p = makeCanonicalPack();
  p.storyArc.vectors = [{ dimensionId: 'V99', index: 101, text: '茶烟遮住眼神。' }];
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'story_vector_dimension_unknown'), true);
  assert.deepEqual(issuePath(res.errors, 'story_vector_dimension_unknown'), ['storyArc.vectors[0].dimensionId']);

  // 单条词条缺 text
  p = makeCanonicalPack();
  p.storyArc.vectors = [{ dimensionId: 'V06', index: 101, text: '' }];
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'story_vector_text_missing'), true);
  assert.deepEqual(issuePath(res.errors, 'story_vector_text_missing'), ['storyArc.vectors[0].text']);

  // 把 {id:'V06_001', text} 当单条写：会被归一化当成非法维度 id → 阻断并提示正确写法
  p = makeCanonicalPack();
  p.storyArc.vectors = [{ id: 'V06_001', text: '茶烟遮住眼神。' }];
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'story_vector_dimension_invalid'), true);
  assert.match(res.errors.find((e) => e.code === 'story_vector_dimension_invalid').message, /dimensionId/);

  // 维度形式 id 非法
  p = makeCanonicalPack();
  p.storyArc.vectors = [{ id: 'X17', name: '茶馆镜头', vectors: [{ id: 'X17_101', text: '壶嘴热气升起。' }] }];
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'story_vector_id_invalid'), true);
  assert.deepEqual(issuePath(res.errors, 'story_vector_id_invalid'), ['storyArc.vectors[0].id']);

  // 维度形式内词条缺 text
  p = makeCanonicalPack();
  p.storyArc.vectors = [{ id: 'V17', name: '茶馆镜头', vectors: [{ id: 'V17_101', text: '' }] }];
  res = validatePack(p, mergedBase);
  assert.equal(res.ok, false);
  assert.equal(hasErr(res, 'story_vector_text_missing'), true);
  assert.deepEqual(issuePath(res.errors, 'story_vector_text_missing'), ['storyArc.vectors[0].vectors[0].text']);

  // 单条词条挂到本包维度形式新增的维度：通过
  p = makeCanonicalPack();
  p.storyArc.vectors = [
    { id: 'V17', name: '茶馆镜头', vectors: [{ id: 'V17_101', text: '壶嘴的热气升起。' }] },
    { dimensionId: 'V17', index: 102, text: '茶烟散开时，对坐的人已经换了。' },
  ];
  res = validatePack(p, mergedBase);
  validResult(res);
});

test('缺失可选 id 自动生成：仅 warning，归一化后 ID 与蓝图引用对齐', () => {
  const p = makeCanonicalPack();
  // 骨架缺 id，蓝图引用自动生成的 sk_custom_1
  delete p.storyArc.skeletons[0].id;
  p.storyArc.blueprints[0].skeletonId = 'sk_custom_1';
  delete p.storyArc.blueprints[0].id;
  delete p.storyArc.twists[0].id;
  delete p.storyArc.endingTones[0].id;
  delete p.storyArc.gravityRefs[0].id;
  const res = validatePack(p, mergedBase);
  validResult(res);
  assert.equal(hasWarn(res, 'skeleton_id_missing'), true);
  assert.equal(hasWarn(res, 'blueprint_id_missing'), true);
  assert.equal(hasWarn(res, 'twist_id_missing'), false, '暗牌 id 缺失不强制提醒（归一化提供稳定回退）');
  assert.equal(hasWarn(res, 'ending_tone_name_missing'), false);
  assert.equal(res.pack.storyArc.skeletons[0].id, 'sk_custom_1');
  assert.equal(res.pack.storyArc.blueprints[0].id, 'bp_custom_01');
  assert.equal(res.pack.storyArc.blueprints[0].skeletonId, 'sk_custom_1');
  assert.equal(res.pack.storyArc.twists[0].id, 'tw_custom_1');
  assert.equal(res.pack.storyArc.endingTones[0].id, 'tone_custom_1');
  assert.equal(res.pack.storyArc.gravityRefs[0].id, 'g_custom_1');
});

test('别名兼容：自定义题材/骨架/大类自动前缀 + 引用自动对齐', () => {
  const p = makeCanonicalPack();
  // 自定义大类：tea_house → cm_tea_house；卡引用 tea_house
  p.daily.customModules[0].id = 'tea_house';
  p.daily.cards[0].moduleId = 'tea_house';
  // 自定义题材：tea_arc → XM_tea_arc；题卡/蓝图引用 tea_arc；requiredThemes 别名
  p.storyArc.customThemes[0].id = 'tea_arc';
  p.storyArc.themeCards[0].moduleId = 'tea_arc';
  // 自定义骨架：tea_4 → sk_tea_4；蓝图引用 tea_4
  p.storyArc.skeletons[0].id = 'tea_4';
  p.storyArc.blueprints[0].skeletonId = 'tea_4';
  delete p.storyArc.blueprints[0].themes;
  p.storyArc.blueprints[0].requiredThemes = ['tea_arc', 'M01'];

  const res = validatePack(p, mergedBase);
  validResult(res);
  assert.equal(hasWarn(res, 'id_alias_rewritten'), true);
  assert.equal(hasWarn(res, 'blueprint_themes_missing'), false);
  const out = res.pack;
  assert.equal(out.daily.customModules[0].id, 'cm_tea_house');
  assert.equal(out.daily.cards[0].moduleId, 'cm_tea_house');
  assert.equal(out.storyArc.customThemes[0].id, 'XM_tea_arc');
  assert.equal(out.storyArc.themeCards[0].moduleId, 'XM_tea_arc');
  assert.equal(out.storyArc.skeletons[0].id, 'sk_tea_4');
  assert.equal(out.storyArc.blueprints[0].skeletonId, 'sk_tea_4');
  assert.deepEqual(out.storyArc.blueprints[0].themes.map((t) => t.id), ['XM_tea_arc', 'M01']);
});

// ---------------------------------------------------------------------------
// 4. 命名空间冲突 / 升级 / 体积
// ---------------------------------------------------------------------------

test('ID 冲突：与官方同 ID 仅 warning，不阻断', () => {
  const p = makeCanonicalPack();
  // 自定义大类原始 id 与官方 life_friction 同 ID（自动前缀，不冲突，仅提示）
  p.daily.customModules[0].id = 'life_friction';
  p.daily.cards[0].moduleId = 'cm_life_friction';
  p.daily.cards[0].id = 'life_friction_01';
  p.daily.slots[0].id = 'tpl_01';
  p.daily.furnaces[0].id = 'general';
  p.daily.contrasts[0].id = 'dis_01';
  p.daily.foreshadowings[0].id = 'seed_01';
  p.daily.negatives[0].id = 'sub_01';
  p.daily.vectors[0].id = 'F01';
  p.storyArc.skeletons[0].id = 'sk_classic_4';
  p.storyArc.blueprints[0].id = 'bp_01';
  p.storyArc.blueprints[0].skeletonId = 'sk_classic_4';
  p.storyArc.twists[0].id = 'tw_01';
  p.storyArc.endingTones[0].id = 'return_normal';
  p.storyArc.gravityRefs[0].id = 'g_01';

  const res = validatePack(p, mergedBase);
  validResult(res);
  const officialConflicts = res.warnings.filter((w) => w.code === 'id_conflict_official');
  assert.ok(officialConflicts.length >= 11, `应有多条官方 ID 冲突 warning，实际 ${officialConflicts.length}：${JSON.stringify(officialConflicts.map((w) => w.path))}`);
  // 关键路径
  const paths = officialConflicts.map((w) => w.path);
  assert.ok(paths.includes('daily.customModules[0].id'));
  assert.ok(paths.includes('daily.cards[0].id'));
  assert.ok(paths.includes('daily.slots[0].id'));
  assert.ok(paths.includes('daily.furnaces[0].id'));
  assert.ok(paths.includes('storyArc.skeletons[0].id'));
  assert.ok(paths.includes('storyArc.blueprints[0].id'));
  assert.ok(paths.includes('storyArc.twists[0].id'));
  assert.ok(paths.includes('storyArc.endingTones[0].id'));
  assert.ok(paths.includes('storyArc.gravityRefs[0].id'));
  // 官方对象被跳过/保留语义说明
  const skWarn = officialConflicts.find((w) => w.path === 'storyArc.skeletons[0].id');
  assert.match(skWarn.message, /跳过|不会覆盖|覆盖/);
  assert.equal(hasErr(res, 'id_conflict_official'), false);
});

test('本包内重复 ID：仅 warning', () => {
  const p = makeCanonicalPack();
  p.daily.cards.push({ ...clone(p.daily.cards[0]), text: '另一张同 ID 的卡。' });
  p.daily.slotTables['茶肆微动作'] = ['词一', '词一'];
  const res = validatePack(p, mergedBase);
  validResult(res);
  assert.equal(hasWarn(res, 'id_duplicate'), true);
  assert.equal(hasWarn(res, 'id_conflict_upgrade'), false);
  assert.equal(res.pack.daily.cards.length, 1, '归一化应去重');
});

test('upgrade 检测：installedPackIds / options.isUpgrade / 合并条目 _packId；同包覆盖仅 warning', () => {
  // 模拟已安装同 packId：合并库里已有本包条目（带 _packId）
  const mergedInstalled = buildMerged();
  mergedInstalled.installedPackIds = ['my_theme_pack'];
  mergedInstalled.daily._meta = { installedPackIds: ['my_theme_pack'] };
  mergedInstalled.daily.modules.push({
    id: 'cm_tea_house', name: '茶肆闲谈', _packId: 'my_theme_pack', _source: 'custom',
    cards: [{ id: 'cm_tea_house_01', moduleId: 'cm_tea_house', title: '续水', text: '旧版正文。', _packId: 'my_theme_pack' }],
  });
  mergedInstalled.daily.slots = [{ id: 'tpl_tea_01', name: '茶肆闲坐', template: '旧模板', _packId: 'my_theme_pack' }];
  mergedInstalled.daily.furnace.tea_house = { id: 'tea_house', name: '旧茶馆', action: ['旧'], image: ['旧'], _packId: 'my_theme_pack' };
  mergedInstalled.storyArc.modules.push({
    id: 'XM_tea_arc', name: '旧版茶肆旧雨', _packId: 'my_theme_pack', _source: 'custom',
    phases: { P1: [{ id: 'XM_tea_arc_P1_001', phase: 'P1', text: '旧版相位卡。', _packId: 'my_theme_pack' }] },
  });
  mergedInstalled.storyArc.themeCards = [{ id: 'XM_tea_arc_P2_002', moduleId: 'XM_tea_arc', phase: 'P2', text: '旧版题卡。', _packId: 'my_theme_pack' }];
  mergedInstalled.storyArc.skeletons.push({ id: 'sk_tea_4', name: '旧版骨架', _packId: 'my_theme_pack', beats: [] });
  mergedInstalled.storyArc.blueprints.push({ id: 'bp_tea_01', name: '旧版蓝图', _packId: 'my_theme_pack' });
  mergedInstalled.storyArc.twists.push({ id: 'tw_tea_01', name: '旧版暗牌', _packId: 'my_theme_pack' });
  mergedInstalled.storyArc.endingTones.push({ id: 'tone_tea_done', name: '旧版尾声', _packId: 'my_theme_pack' });
  mergedInstalled.storyArc.gravityReferences.push({ id: 'g_tea_01', groupName: '旧参考', _packId: 'my_theme_pack' });

  const p = makeCanonicalPack();
  const res = validatePack(p, mergedInstalled);
  validResult(res);
  assert.equal(res.upgrade, true);
  assert.equal(hasWarn(res, 'upgrade_mode'), true);
  const upgradeConflicts = res.warnings.filter((w) => w.code === 'id_conflict_upgrade');
  assert.ok(upgradeConflicts.length >= 6, `同包覆盖应给 id_conflict_upgrade warning，实际 ${upgradeConflicts.length}`);
  assert.equal(hasErr(res, 'id_conflict_upgrade'), false);
  assert.equal(res.pack.daily.cards[0].text, p.daily.cards[0].text, '升级应带新正文');

  // options.installedPackIds
  let res2 = validatePack(p, mergedBase, { installedPackIds: ['my_theme_pack'] });
  validResult(res2);
  assert.equal(res2.upgrade, true);
  assert.equal(hasWarn(res2, 'upgrade_mode'), true);

  // options.isUpgrade
  res2 = validatePack(p, mergedBase, { isUpgrade: true });
  validResult(res2);
  assert.equal(res2.upgrade, true);
  assert.equal(hasWarn(res2, 'upgrade_mode'), true);

  // 合并库 _meta.installedPackIds（registry 形态，无顶层 installedPackIds）
  const mergedMeta = buildMerged();
  mergedMeta.daily._meta = { installedPackIds: ['my_theme_pack'] };
  res2 = validatePack(p, mergedMeta);
  validResult(res2);
  assert.equal(res2.upgrade, true);

  // 不同 packId 不算升级
  const other = makeCanonicalPack();
  other.packId = 'other_pack';
  res2 = validatePack(other, mergedBase, { installedPackIds: ['my_theme_pack'] });
  validResult(res2);
  assert.equal(res2.upgrade, false);
  assert.equal(hasWarn(res2, 'upgrade_mode'), false);
});

test('包体超过 256KB：warning 且不阻断', () => {
  const p = makeCanonicalPack();
  p.description = '茶'.repeat(300 * 1024); // UTF-8 约 900KB
  const res = validatePack(p, mergedBase);
  validResult(res);
  assert.ok(res.stats.bytes > 256 * 1024);
  assert.ok(res.stats.kb > 256);
  assert.equal(hasWarn(res, 'pack_too_large'), true);
  const warn = res.warnings.find((w) => w.code === 'pack_too_large');
  assert.match(warn.message, /256KB/);
  assert.match(warn.message, /KB/);
  assert.equal(hasErr(res, 'pack_too_large'), false);

  // 未超限的规范包不应有该 warning
  const small = validatePack(makeCanonicalPack(), mergedBase);
  assert.equal(hasWarn(small, 'pack_too_large'), false);
});

// ---------------------------------------------------------------------------
// 5. lintCardDraft：温柔写卡体检
// ---------------------------------------------------------------------------

const cleanText = '茶博士续水时壶嘴在半空停了一拍。';

test('lint 空话检测：命中示例短语、大小写/空格/全角不敏感', () => {
  const draft = { id: 'x', text: '这段戏燃而不尬，高水准名场面，非常有张力，让人心动。' };
  const out = lintCardDraft('dailyCard', draft, mergedBase);
  assert.ok(out.length >= 3);
  assert.equal(out.every((x) => x.level === 'warn'), true);
  const all = out.map((x) => x.message).join('\n');
  for (const phrase of ['燃而不尬', '高水准', '名场面', '非常有张力', '让人心动']) {
    assert.match(all, new RegExp(phrase));
  }
  assert.match(all, /空话/);

  // 空格 / 大小写不敏感
  const spaced = lintCardDraft('dailyCard', { text: '燃 而 不 尬，YYDS！绝 绝 子！氛围 感 拉 满。' }, mergedBase);
  const msg = spaced.map((x) => x.message).join('\n');
  assert.match(msg, /燃而不尬/);
  assert.match(msg, /yyds/i);
  assert.match(msg, /绝绝子/);
  assert.match(msg, /氛围感拉满/);

  // 干净正文不命中空话
  const clean = lintCardDraft('dailyCard', { text: cleanText }, mergedBase);
  assert.deepEqual(clean, []);
});

test('lint 长度体检：>55 字 warn 并提示 15–45 字；短文本不提醒', () => {
  const longText = '茶'.repeat(56);
  const out = lintCardDraft('dailyCard', { text: longText }, mergedBase);
  assert.equal(out.length, 1);
  assert.equal(out[0].level, 'warn');
  assert.match(out[0].message, /56/);
  assert.match(out[0].message, /55/);
  assert.match(out[0].message, /15–45/);

  // 恰好 55 字：不提醒（>55 才提醒）
  const exact = '茶'.repeat(55);
  assert.deepEqual(lintCardDraft('dailyCard', { text: exact }, mergedBase), []);

  // storyCard / storyTheme 内联相位卡同样体检
  const longStory = '茶'.repeat(60);
  assert.match(lintCardDraft('storyCard', { text: longStory }, mergedBase).map((x) => x.message).join(), /60 字/);
  const themeOut = lintCardDraft('storyTheme', {
    id: 'XM_t', name: '茶事', phases: { P1: [{ id: 'XM_t_P1_001', text: longStory }] },
  }, mergedBase);
  assert.match(themeOut.map((x) => x.message).join('\n'), /60 字/);

  // 槽位模板天然较长，不做 55 字限制
  const slotOut = lintCardDraft('slot', {
    id: 'tpl_x', name: '长槽位',
    sentence: '因「{{slot:日常微触发}}」，茶肆里的对话慢了下来，茶博士把壶嘴停在半空，像是在等谁先开口，窗外雨声也轻了。',
  }, mergedBase);
  assert.equal(slotOut.some((x) => /超过 55 字/.test(x.message)), false);
});

test('lint 减法层：字数限制词 / 代写玩家禁令 + 抢话开关冲突说明', () => {
  // 字数限制词
  let out = lintCardDraft('negative', { id: 'sub_x', label: 'x', constraintText: '禁止角色当众摊牌，请保持简短，字数不超过 20 字。' }, mergedBase);
  const wordMsg = out.map((x) => x.message).join('\n');
  assert.match(wordMsg, /简短|字数|不超过/);
  assert.match(wordMsg, /字数限制/);
  assert.match(wordMsg, /抢话/);
  assert.match(wordMsg, /代写玩家/);
  assert.match(wordMsg, /冲突/);

  // 代写玩家禁令（多种措辞）
  for (const constraintText of [
    '禁止玩家自行决定行动，必须按提示走。',
    '不许玩家在这段剧情里离场。',
    '玩家必须接受茶博士的提议。',
    '强制玩家留下来喝完这盏茶。',
  ]) {
    out = lintCardDraft('negative', { id: 'sub_x', label: 'x', constraintText }, mergedBase);
    const msg = out.map((x) => x.message).join('\n');
    assert.match(msg, /代写|限制玩家/, `「${constraintText}」应命中断言玩家禁令`);
    assert.match(msg, /抢话/);
    assert.match(msg, /代写玩家/);
    assert.match(msg, /冲突/);
    assert.equal(out.every((x) => x.level === 'warn'), true);
    assert.equal(out.length >= 1, true);
  }

  // 两种问题同时命中
  out = lintCardDraft('negative', { constraintText: '禁止玩家自由行动，回复保持简短，不超过 30 字。' }, mergedBase);
  assert.ok(out.length >= 2);
  assert.ok(out.some((x) => /字数限制/.test(x.message)));
  assert.ok(out.some((x) => /禁令/.test(x.message)));

  // kind 归一化：constraint / subtraction / negativeConstraint 也视为减法层
  for (const kind of ['negative', 'negativeConstraint', 'subtraction', 'constraint']) {
    out = lintCardDraft(kind, { constraintText: '禁止玩家离场。' }, mergedBase);
    assert.ok(out.length >= 1, `kind=${kind} 应触发减法层体检`);
    assert.match(out.map((x) => x.message).join('\n'), /抢话/);
  }

  // 干净减法条：不应误报
  out = lintCardDraft('negative', {
    id: 'sub_tea_01', label: '别在茶肆直接掀桌',
    symptomPrompt: '角色容易把冲突写成当众摊牌',
    constraintText: '禁止在茶馆里直接掀桌或当众摊牌，冲突只能借茶具、眼神与话里有话渗透。',
  }, mergedBase);
  assert.deepEqual(out, []);

  // 明显属于减法层的 dailyCard 文案（“禁止玩家…”）也提示抢话冲突
  out = lintCardDraft('dailyCard', { text: '禁止玩家离开茶肆，玩家必须留下。' }, mergedBase);
  assert.match(out.map((x) => x.message).join('\n'), /抢话/);
});

test('lint 槽位实时检查：缺失 / 空格 / 自建表可用 / 槽位表草稿', () => {
  // 缺失
  let out = lintCardDraft('slot', { id: 'tpl_x', sentence: '因「{{slot:不存在的表}}」，茶肆安静下来。' }, mergedBase);
  assert.ok(out.some((x) => /槽位/.test(x.message) && /不存在的表/.test(x.message)));
  assert.match(out.map((x) => x.message).join('\n'), /缺失/);

  // 官方表 + 本包自建表（草稿内 slotTables）可用
  const own = { slotTables: { 茶肆微动作: ['指尖沿杯沿转了一圈', '把茶盏往对面推了推'] } };
  out = lintCardDraft('slot', {
    id: 'tpl_x', sentence: '因「{{slot:日常微触发}}」，接着「{{slot:茶肆微动作}}」。', ...own,
  }, mergedBase);
  assert.deepEqual(out, []);

  // 自建表为空：仍视为缺失
  out = lintCardDraft('slot', {
    id: 'tpl_x', sentence: '因「{{slot:空表}}」。', slotTables: { 空表: [] },
  }, mergedBase);
  assert.ok(out.some((x) => /空表/.test(x.message) && /缺失|为空/.test(x.message)));

  // 空格占位符：提示空格；表存在时仅空格警告
  out = lintCardDraft('slot', { id: 'tpl_x', sentence: '因「{{slot: 日常微触发 }}」。' }, mergedBase);
  assert.ok(out.some((x) => /空白|空格/.test(x.message)));

  // 卡正文里的槽位引用同样检查（dailyCard / negative 等）
  out = lintCardDraft('dailyCard', { text: '茶博士递茶时「{{slot:没有的表}}」。' }, mergedBase);
  assert.ok(out.some((x) => /没有的表/.test(x.message)));
  out = lintCardDraft('negative', { constraintText: '禁止出现「{{slot:没有的表}}」式描写。' }, mergedBase);
  assert.ok(out.some((x) => /没有的表/.test(x.message)));

  // 槽位表草稿：name 干净、自建行中含缺失引用 → 提示；干净行无警告
  out = lintCardDraft('slotTable', { name: '茶肆微动作', lines: ['指尖沿杯沿转了一圈', '把茶盏往对面推了推'] }, mergedBase);
  assert.deepEqual(out, []);
  out = lintCardDraft('slotTable', { name: '茶肆微动作', lines: ['正常词', '{{slot:missing_tbl}}'] }, mergedBase);
  assert.ok(out.some((x) => /missing_tbl/.test(x.message)));
});

test('lint 熔炉实时检测：同组撞词 / 空侧 / 干净熔炉不提醒', () => {
  // 同组撞词（扁平分组）
  let out = lintCardDraft('furnace', {
    id: 'x', name: '茶馆闲话',
    action: ['喘息', '递茶'], image: ['喘息', '茶烟'],
    actionGroups: ['G1', 'G2'], imageGroups: ['G1', 'G2'],
  }, mergedBase);
  assert.ok(out.length >= 1);
  const msg = out.map((x) => x.message).join('\n');
  assert.match(msg, /撞词/);
  assert.match(msg, /喘息/);
  assert.equal(out.every((x) => x.level === 'warn'), true);

  // 同词不同组：不提醒
  out = lintCardDraft('furnace', {
    id: 'x', name: '茶馆闲话',
    action: ['喘息', '递茶'], image: ['喘息', '茶烟'],
    actionGroups: ['G1', 'G2'], imageGroups: ['G2', 'G2'],
  }, mergedBase);
  assert.equal(out.some((x) => /撞词/.test(x.message)), false);

  // 空侧
  out = lintCardDraft('furnace', { id: 'x', name: '空熔炉', action: [], image: ['茶烟'] }, mergedBase);
  assert.ok(out.some((x) => /为空/.test(x.message)));

  // 嵌套分组撞词
  out = lintCardDraft('furnace', {
    id: 'x', name: '嵌套熔炉',
    action: ['喘息', '递茶'], image: ['喘息', '茶烟'],
    actionGroups: [['喘息', '递茶']], imageGroups: [['喘息', '茶烟']],
  }, mergedBase);
  assert.ok(out.some((x) => /撞词/.test(x.message) && /喘息/.test(x.message)));

  // 干净熔炉：[]（规范包里的 tea_house）
  out = lintCardDraft('furnace', makeCanonicalPack().daily.furnaces[0], mergedBase);
  assert.deepEqual(out, []);
});

test('lint 永不 throw、永不阻断：畸形入参 / 循环引用 / 未知 kind / JSON 字符串 / 缺词库', () => {
  assert.deepEqual(lintCardDraft(undefined, undefined, undefined), []);
  assert.deepEqual(lintCardDraft(null, null, null), []);
  assert.deepEqual(lintCardDraft('dailyCard', {}, mergedBase), []);
  assert.deepEqual(lintCardDraft('dailyCard', 'not json', mergedBase), []);
  assert.deepEqual(lintCardDraft('dailyCard', 123, mergedBase), []);

  // 循环引用
  const cyclic = { id: 'x', text: '茶博士停了一拍。' };
  cyclic.self = cyclic;
  let out;
  assert.doesNotThrow(() => { out = lintCardDraft('dailyCard', cyclic, mergedBase); });
  assert.deepEqual(out, []);

  // 未知 kind：仍对正文做空话/长度检查
  out = lintCardDraft('someWeirdKind', { text: '这场戏高水准，名场面。' }, mergedBase);
  assert.ok(out.some((x) => /空话/.test(x.message)));
  out = lintCardDraft('someWeirdKind', { text: '茶'.repeat(70) }, mergedBase);
  assert.ok(out.some((x) => /70 字/.test(x.message)));

  // 缺词库 / 畸形词库：不 throw；槽位引用因缺表被提示
  assert.doesNotThrow(() => lintCardDraft('slot', { sentence: '因「{{slot:日常微触发}}」。' }, undefined));
  assert.doesNotThrow(() => lintCardDraft('furnace', { action: ['a'], image: ['a'] }, 'bad'));
  out = lintCardDraft('slot', { sentence: '因「{{slot:日常微触发}}」。' }, undefined);
  assert.ok(out.some((x) => /日常微触发/.test(x.message)));

  // JSON 字符串草稿
  out = lintCardDraft('dailyCard', JSON.stringify({ text: '高水准名场面。' }), mergedBase);
  assert.ok(out.some((x) => /空话/.test(x.message)));

  // kind 归一化：card 同 dailyCard；storyTheme 内联卡超长；storyCard 空话
  assert.ok(lintCardDraft('card', { text: '燃而不尬。' }, mergedBase).some((x) => /空话/.test(x.message)));
  assert.ok(lintCardDraft('storyCard', { text: '名场面。' }, mergedBase).some((x) => /空话/.test(x.message)));
  assert.ok(lintCardDraft('themeCard', { text: '名场面。' }, mergedBase).some((x) => /空话/.test(x.message)));
  assert.ok(lintCardDraft('storyTheme', { phases: { P2: [{ text: '燃而不尬。' }] } }, mergedBase).some((x) => /空话/.test(x.message)));
});

// ---------------------------------------------------------------------------
// 6. buildPackExport
// ---------------------------------------------------------------------------

test('buildPackExport：合法包导出可回读；非法包仍给原始 JSON；不 throw', () => {
  const pack = makeCanonicalPack();
  const exp = buildPackExport(pack, mergedBase);
  assert.equal(exp.ok, true);
  assert.equal(exp.filename, 'my_theme_pack.fateweavepack.json');
  assert.equal(exp.packId, 'my_theme_pack');
  assert.ok(exp.bytes > 1000);
  assert.ok(exp.kb > 1);
  assert.ok(exp.json.length > 100);
  const parsed = JSON.parse(exp.json);
  assert.equal(parsed.packId, 'my_theme_pack');
  assert.equal(parsed.schema, FATE_WEAVE_PACK_SCHEMA);
  // 回读再校验
  const again = validatePack(exp.json, mergedBase);
  validResult(again);
  assert.equal(again.upgrade, false);

  // 非法包：ok=false，但仍输出原始对象 JSON（便于修正）
  const bad = makeCanonicalPack();
  bad.schema = 'wrong';
  const expBad = buildPackExport(bad, mergedBase);
  assert.equal(expBad.ok, false);
  assert.ok(expBad.errors.length >= 1);
  assert.ok(expBad.json.length > 10);
  assert.equal(JSON.parse(expBad.json).packId, 'my_theme_pack');

  // 非法 JSON 字符串 / 空值：不 throw
  assert.doesNotThrow(() => buildPackExport('{bad', mergedBase));
  assert.equal(buildPackExport('{bad', mergedBase).ok, false);
  assert.equal(buildPackExport(null, mergedBase).ok, false);
  assert.equal(buildPackExport('   ', mergedBase).ok, false);
  // 包装 { pack: … } 兼容
  const wrapped = buildPackExport({ pack: makeCanonicalPack() }, mergedBase);
  assert.equal(wrapped.ok, true);
  assert.equal(wrapped.packId, 'my_theme_pack');
});

// ---------------------------------------------------------------------------
// 7. 试演引擎联动（trialEngine）
// ---------------------------------------------------------------------------

/** 构造 trialEngine 所需的运行态：合并词库 + 本包自定义条目 + 槽位表。 */
function buildTrialRuntime(pack, merged) {
  const dailyMerged = {
    ...merged.daily,
    modules: [...merged.daily.modules, ...(pack?.daily?.customModules || [])],
  };
  const storyMerged = {
    ...merged.storyArc,
    modules: [...(merged.storyArc.modules || []), ...(pack?.storyArc?.customThemes || [])],
    skeletons: [...(merged.storyArc.skeletons || []), ...(pack?.storyArc?.skeletons || [])],
    blueprints: [...(merged.storyArc.blueprints || []), ...(pack?.storyArc?.blueprints || [])],
    twists: [...(merged.storyArc.twists || []), ...(pack?.storyArc?.twists || [])],
    endingTones: [...(merged.storyArc.endingTones || []), ...(pack?.storyArc?.endingTones || [])],
    gravityReferences: [...(merged.storyArc.gravityReferences || []), ...(pack?.storyArc?.gravityRefs || [])],
  };
  return {
    __workshopMergedDaily: dailyMerged,
    __workshopMergedStory: storyMerged,
    furnaceAndSlots: {
      slotBanks: { ...furnaceData.slotBanks, ...(pack?.daily?.slotTables || {}) },
      slotTemplates: furnaceData.slotTemplates,
    },
  };
}

test('试演联动：日常七轨自定义条目可试演；负向仅守则；禁注入状态拒绝合成', () => {
  const pack = makeCanonicalPack();
  const res = validatePack(pack, mergedBase);
  validResult(res);
  const out = res.pack;
  const runtimeData = buildTrialRuntime(out, mergedBase);

  // 七轨 key 与规范包条目一一对应
  assert.deepEqual([...DAILY_TRACK_KEYS], ['cards', 'slots', 'furnace', 'contrast', 'foreshadowing', 'vectors', 'negativeConstraints']);
  const items = {
    cards: out.daily.cards[0],
    slots: out.daily.slots[0],
    furnace: out.daily.furnaces[0],
    contrast: out.daily.contrasts[0],
    foreshadowing: out.daily.foreshadowings[0],
    vectors: mergedBase.daily.gravityDimensions[0],
    negativeConstraints: out.daily.negatives[0],
  };
  const expectPattern = {
    cards: /茶博士/,
    slots: /指尖沿杯沿转了一圈/,
    furnace: /喘息|递茶|续水|落座|抬眼|收声|转身|轻咳|茶烟|茶沫|雨声|竹帘|灯影|旧账|杯沿|檐角/,
    contrast: /茶桌下的暗流|茶肆闲聊|彼此试探/,
    foreshadowing: /斗笠|茶票|桂花糕|茶博士/,
    vectors: /叙事镜头（/,
    negativeConstraints: /禁止在茶馆里直接掀桌/,
  };
  for (const track of DAILY_TRACK_KEYS) {
    const trial = runDailyTrial({ track, item: items[track], runtimeData, question: '这一拍怎么写得更有茶肆味道？' });
    assert.equal(trial.ok, true, `日常轨 ${track} 试演失败：${trial.message || ''}`);
    assert.ok(trial.prompt && trial.prompt.length > 40, `日常轨 ${track} 提示词过短`);
    assert.equal(trial.meta.scope, 'daily');
    assert.equal(trial.meta.track, track);
    assert.match(trial.prompt, expectPattern[track], `日常轨 ${track} 试演提示词应包含自定义条目内容`);
    assert.match(trial.prompt, /试演情境/);
    // 槽位已被真实填充，而不是原样占位符
    if (track === 'slots') assert.doesNotMatch(trial.prompt, /\{\{slot:/);
  }

  // 负向仅守则：没有正向段时也应生成【导演守则】并携带硬约束
  const negativeTrial = runDailyTrial({ track: 'negativeConstraints', item: items.negativeConstraints, runtimeData });
  assert.equal(negativeTrial.ok, true);
  assert.match(negativeTrial.prompt, /【导演守则】/);
  assert.match(negativeTrial.prompt, /硬约束「别在茶肆直接掀桌」/);
  assert.match(negativeTrial.prompt, /禁止在茶馆里直接掀桌/);
  assert.match(negativeTrial.prompt, /严禁代写玩家言行/);

  // 抢话模式（allowPlayerImpersonation=true）：守则切换为“兼容模式”，不再出现“严禁代写玩家言行”
  const allowTrial = runDailyTrial({
    track: 'negativeConstraints', item: items.negativeConstraints, runtimeData,
    globalSettings: { allowPlayerImpersonation: true },
  });
  assert.equal(allowTrial.ok, true);
  assert.match(allowTrial.prompt, /兼容模式/);
  assert.doesNotMatch(allowTrial.prompt, /严禁代写玩家言行/);

  // 禁注入状态：条目被屏蔽 / 轨道关闭 / 总开关关闭 / 日常关闭 → 拒绝合成
  const disabledItem = { ...items.cards, _disabled: true };
  let t = runDailyTrial({ track: 'cards', item: disabledItem, runtimeData });
  assert.equal(t.ok, false);
  assert.match(t.message, /屏蔽|停用/);

  t = runDailyTrial({ track: 'furnace', item: items.furnace, runtimeData, globalSettings: { dailySubModules: { furnace: false } } });
  assert.equal(t.ok, false);
  assert.match(t.message, /关闭/);

  t = runDailyTrial({ track: 'cards', item: items.cards, runtimeData, globalSettings: { enabled: false } });
  assert.equal(t.ok, false);
  assert.match(t.message, /总开关/);

  t = runDailyTrial({ track: 'cards', item: items.cards, runtimeData, chatState: { dailyEnabled: false } });
  assert.equal(t.ok, false);
  assert.match(t.message, /日常模块已关闭/);

  // 无内容条目 → 拒绝合成（不生成空提示词）
  t = runDailyTrial({ track: 'cards', item: { id: 'empty', moduleId: 'cm_tea_house', text: '' }, runtimeData });
  assert.equal(t.ok, false);

  // 统一入口
  t = runWorkshopTrial({ scope: 'daily', track: 'cards', item: items.cards, runtimeData });
  assert.equal(t.ok, true);
  assert.equal(t.meta.track, 'cards');
});

test('试演联动：故事链 8 类资产可试演；自定义骨架/蓝图/暗牌/尾声/引力参照生效；禁注入状态拒绝', () => {
  const pack = makeCanonicalPack();
  const res = validatePack(pack, mergedBase);
  validResult(res);
  const out = res.pack;
  const runtimeData = buildTrialRuntime(out, mergedBase);
  const story = out.storyArc;
  const dimItem = { id: 'V17', name: '茶馆镜头', phaseAffinity: ['P2'], vectors: [{ id: 'V17_101', text: '壶嘴的热气在两人之间升起又散开。' }] };

  const cases = [
    ['theme', story.customThemes[0], /茶肆|旧绣纹|闲话/],
    ['themeCard', story.themeCards[0], /茶肆打烊前|最后一位客人|旧账/],
    ['vector', dimItem, /壶嘴|热气|两人之间/],
    ['skeleton', story.skeletons[0], /茶肆|入座|坐定/],
    ['blueprint', story.blueprints[0], /茶肆|旧雨|坐定/],
    ['twist', story.twists[0], /旧茶新客|茶票|添茶的人/],
    ['endingTone', story.endingTones[0], /茶凉|余温|未说尽/],
    ['gravityReference', story.gravityRefs[0], /茶肆的规矩与人情|茶馆旧雨|隐形重量/],
  ];
  for (const [kind, item, pattern] of cases) {
    const trial = runStoryTrial({ kind, item, runtimeData, question: '这个资产在故事链里怎么落地？' });
    assert.equal(trial.ok, true, `故事链资产 ${kind} 试演失败：${trial.message || ''}`);
    assert.ok(trial.prompt && trial.prompt.length > 40, `故事链资产 ${kind} 提示词过短`);
    assert.equal(trial.meta.scope, 'storyArc');
    assert.match(trial.prompt, pattern, `故事链资产 ${kind} 提示词应包含自定义内容`);
    assert.match(trial.prompt, /试演情境/);
  }

  // 负向/守则段：故事链试演带导演守则（暗牌等）
  const twistTrial = runStoryTrial({ kind: 'twist', item: story.twists[0], runtimeData });
  assert.match(twistTrial.prompt, /【导演守则】/);

  // 禁注入状态：条目被屏蔽 / 总开关 / 故事链关闭 / 暂停 / 未知类型 / 空 item
  const disabled = { ...story.twists[0], _disabled: true };
  let t = runStoryTrial({ kind: 'twist', item: disabled, runtimeData });
  assert.equal(t.ok, false);
  assert.match(t.message, /屏蔽|停用/);

  t = runStoryTrial({ kind: 'theme', item: story.customThemes[0], runtimeData, globalSettings: { enabled: false } });
  assert.equal(t.ok, false);
  assert.match(t.message, /总开关/);

  t = runStoryTrial({ kind: 'theme', item: story.customThemes[0], runtimeData, globalSettings: { arcEnabled: false } });
  assert.equal(t.ok, false);
  assert.match(t.message, /故事链模块已关闭/);

  t = runStoryTrial({ kind: 'theme', item: story.customThemes[0], runtimeData, chatState: { activeArc: { paused: true } } });
  assert.equal(t.ok, false);
  assert.match(t.message, /暂停/);

  t = runStoryTrial({ kind: 'unknownKind', item: story.customThemes[0], runtimeData });
  assert.equal(t.ok, false);

  t = runStoryTrial({ kind: 'twist', item: null, runtimeData });
  assert.equal(t.ok, false);

  // 统一入口（scope: storyArc）
  t = runWorkshopTrial({ scope: 'storyArc', kind: 'blueprint', item: story.blueprints[0], runtimeData });
  assert.equal(t.ok, true);
  assert.equal(t.meta.kind, 'blueprint');
});
