/**
 * 故事链 v2.0 词库（织布版）确定性回归：
 *   - 37 模块 × 四相位桶（M01–M31 55–65 条；M32–M37 40 条 = 10/14/10/6）
 *   - 14 维正交向量（V01–V12 各 100 / V13–V14 各 50，与日常 F01–F16 严格隔离）
 *   - 0 影评废话黑名单 / 0 非中性措辞（双方 · 两人 · 二人 · 两个人 · 双人）
 *   - 10 套固定节数骨架 + 28 蓝图 + 16 分阶段暗牌 + 4 尾声风味 + 24 主轴参考
 *   - parse / validate 导出、坏数据硬抛错、构建结果与 data/story_lexicon.json 同源、内存构建幂等
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  STORY_DOMAIN_IDS,
  STORY_ENDING_IDS,
  STORY_FAMILY_IDS,
  STORY_INTENSITY_IDS,
  STORY_PHASE_IDS,
  STORY_TWIST_LIFECYCLES,
  buildStoryLexiconAssets,
  parseStoryLexicon,
  validateStoryLexicon,
} from './build-lexicons.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_PATH = path.join(ROOT, 'lexicon_story_arc_pure.md');
const DATA_PATH = path.join(ROOT, 'data', 'story_lexicon.json');
const raw = fs.readFileSync(SOURCE_PATH, 'utf8');
const source = buildStoryLexiconAssets(raw);
const stored = JSON.parse(fs.readFileSync(DATA_PATH, 'utf8'));

const FILLER_RE = /燃而不尬|赢得漂亮|高水准|名场面|足以照亮|喘息的机会|完美平衡|顶级|教科书级|堪称|影评|观众|读者|长线跑团|本格|社会派|公路电影|散文诗|新怪谈|都市传说|把笔墨|笔触|写足|令人拍案叫绝|令人啧啧称奇|回味无穷|酣畅淋漓|扣人心弦|赏心悦目|精彩纷呈|电影级|电影感|封神|绝了|后劲|回甘|甜度|高甜|上头|杀人于无形|长情笃定|暗糖|人间烟火|烟火气|滤镜|极致|完美|惊艳|丝滑|张力十足|高级感|氛围感|仪式感|治愈|松弛感|生命力|魅力|迷人|性感|慵懒|缱绻|缠绵|宠溺|戏剧张力|情感共鸣|化学反应|灵魂契合|完美无缺|十全十美|酣畅|淋漓尽致|丝丝入扣|层层递进|荡气回肠|余音绕梁|戳中|泪点|泪目|直击人心|心弦|心颤|心头一暖|暖到|甜到|酥到|苏到|燃爆|爽快|畅快|解压|令人|扣人心|引人入胜|满堂彩|全场哗然|震惊全场|惊艳全场/;
const NEUTRAL_RE = /(?:双方|两人|二人|两个人|双人)/;

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function allModuleCards(story) {
  return story.modules.flatMap((mod) => STORY_PHASE_IDS.flatMap((phase) => mod.phases[phase]));
}

test('构建导出 parse / validate / build 三个入口，且解析与静态质检可分离', () => {
  assert.equal(typeof parseStoryLexicon, 'function');
  assert.equal(typeof validateStoryLexicon, 'function');
  assert.equal(typeof buildStoryLexiconAssets, 'function');
  const parsed = parseStoryLexicon(raw);
  assert.equal(parsed.version, '2.0');
  assert.equal(parsed.modules.length, 37);
  assert.doesNotThrow(() => validateStoryLexicon(clone(parsed)));
});

test('故事链词库 v2.0 顶层字段与计数完整', () => {
  assert.deepEqual(Object.keys(source).sort(), [
    'blueprints', 'dimensions', 'endingTones', 'families', 'gravityReferences',
    'modules', 'skeletons', 'twists', 'version',
  ].sort());
  assert.equal(source.version, '2.0');
  assert.equal(source.families.length, 8);
  assert.equal(source.modules.length, 37);
  assert.equal(source.dimensions.length, 14);
  assert.equal(source.skeletons.length, 10);
  assert.equal(source.blueprints.length, 28);
  assert.equal(source.twists.length, 16);
  assert.equal(source.endingTones.length, 4);
  assert.equal(source.gravityReferences.length, 24);
  assert.deepEqual(source.families.map((family) => family.id), STORY_FAMILY_IDS);
  assert.deepEqual(source.modules.map((mod) => mod.id), Array.from({ length: 37 }, (_, i) => `M${String(i + 1).padStart(2, '0')}`));
});

test('37 个题材模块：P1–P4 全非空、M01–M31 55–65 条、M32–M37 精确 40 条', () => {
  const families = new Map(source.families.map((family) => [family.id, family.name]));
  for (const mod of source.modules) {
    assert.ok(families.has(mod.family), `${mod.id} family`);
    assert.equal(mod.familyName, families.get(mod.family), `${mod.id} familyName`);
    assert.ok(STORY_INTENSITY_IDS.includes(mod.intensity), `${mod.id} intensity`);
    assert.ok(Array.isArray(mod.domains) && mod.domains.length > 0, `${mod.id} domains`);
    assert.ok(mod.domains.every((domain) => STORY_DOMAIN_IDS.includes(domain)), `${mod.id} domains 合法`);
    assert.equal(typeof mod.allowSolo, 'boolean', `${mod.id} allowSolo`);
    for (const phase of STORY_PHASE_IDS) {
      assert.ok(Array.isArray(mod.phases[phase]) && mod.phases[phase].length > 0, `${mod.id}.${phase} 非空`);
    }
    const total = STORY_PHASE_IDS.reduce((sum, phase) => sum + mod.phases[phase].length, 0);
    assert.equal(mod.count, total, `${mod.id} count`);
    if (mod.id <= 'M31') {
      assert.ok(total >= 55 && total <= 65, `${mod.id} 清洗后 ${total} 条应在 55–65`);
      for (const phase of STORY_PHASE_IDS) assert.ok(mod.phases[phase].length >= 1, `${mod.id}.${phase}`);
    } else {
      assert.equal(total, 40, `${mod.id} 40 条`);
      assert.deepEqual(
        Object.fromEntries(STORY_PHASE_IDS.map((phase) => [phase, mod.phases[phase].length])),
        { P1: 10, P2: 14, P3: 10, P4: 6 },
        `${mod.id} 相位分布`,
      );
    }
  }
  // M32–M37 为 H 家族新增，直接来自补充包；M01–M31 清洗后每模块 60 条。
  assert.deepEqual(source.modules.slice(31).map((mod) => mod.family), ['H', 'H', 'H', 'H', 'H', 'H']);
  assert.deepEqual(source.modules.slice(0, 31).map((mod) => mod.count), Array(31).fill(60));
  assert.deepEqual(source.modules.slice(31).map((mod) => mod.count), Array(6).fill(40));
});

test('每个模块四相位桶均为可执行指令：卡 ID 规范、0 黑名单、0 非中性措辞、无重复', () => {
  const allIds = new Set();
  for (const mod of source.modules) {
    const texts = new Set();
    for (const phase of STORY_PHASE_IDS) {
      const cards = mod.phases[phase];
      cards.forEach((card, idx) => {
        assert.equal(card.id, `${mod.id}_${phase}_${String(idx + 1).padStart(3, '0')}`);
        assert.equal(card.phase, phase);
        assert.equal(typeof card.text, 'string');
        assert.ok(card.text.trim().length >= 3, `${card.id} 太短`);
        assert.doesNotMatch(card.text, FILLER_RE, `${card.id} 命中黑名单：${card.text}`);
        assert.doesNotMatch(card.text, NEUTRAL_RE, `${card.id} 非中性措辞：${card.text}`);
        assert.ok(!texts.has(card.text), `${card.id} 与同模块重复`);
        texts.add(card.text);
        assert.ok(!allIds.has(card.id), `模块卡 ID 重复：${card.id}`);
        allIds.add(card.id);
      });
    }
  }
});

test('模块元数据映射：主核/独行/群像避撞与分级标签', () => {
  const byId = new Map(source.modules.map((mod) => [mod.id, mod]));
  assert.equal(byId.get('M33').soloOnly, true);
  assert.equal(byId.get('M33').allowSolo, true);
  assert.deepEqual(byId.get('M16').conflictTags, ['group_crowd']);
  assert.deepEqual(byId.get('M17').conflictTags, ['group_crowd']);
  assert.deepEqual(byId.get('M18').conflictTags, ['group_crowd']);
  assert.deepEqual(byId.get('M33').conflictTags, ['group_crowd']);
  assert.equal(byId.get('M15').tier, 'edge_tease');
  assert.equal(byId.get('M16').tier, 'edge_tease');
  assert.equal(byId.get('M17').tier, 'nsfw_play');
  assert.equal(byId.get('M18').tier, 'nsfw_play');
  assert.equal(byId.get('M32').allowSolo, false);
  assert.equal(byId.get('M35').allowSolo, false);
  assert.equal(byId.get('M08').allowSolo, false);
  assert.equal(byId.get('M09').allowSolo, false);
  assert.equal(byId.get('M26').allowSolo, false);
  assert.equal(byId.get('M37').intensity, 'intense');
});

test('14 维向量：V01–V12 × 100 / V13–V14 × 50，V12 只允许 P4，与日常 F 维隔离', () => {
  assert.equal(source.dimensions.length, 14);
  const vectorIds = new Set();
  for (const [idx, dim] of source.dimensions.entries()) {
    assert.equal(dim.id, `V${String(idx + 1).padStart(2, '0')}`);
    assert.ok(dim.name.length > 0);
    assert.ok(Array.isArray(dim.phaseAffinity) && dim.phaseAffinity.length > 0);
    assert.ok(dim.phaseAffinity.every((phase) => STORY_PHASE_IDS.includes(phase)));
    assert.ok(Array.isArray(dim.conflictTags) && dim.conflictTags.length > 0);
    const want = idx < 12 ? 100 : 50;
    assert.equal(dim.count, want);
    assert.equal(dim.vectors.length, want);
    dim.vectors.forEach((vector, i) => {
      assert.equal(vector.id, `${dim.id}_${String(i + 1).padStart(3, '0')}`);
      assert.equal(typeof vector.text, 'string');
      assert.ok(vector.text.trim().length > 0);
      assert.doesNotMatch(vector.text, FILLER_RE, `${vector.id} 命中黑名单：${vector.text}`);
      assert.doesNotMatch(vector.text, NEUTRAL_RE, `${vector.id} 非中性措辞：${vector.text}`);
      assert.ok(!vectorIds.has(vector.id), `向量 ID 重复：${vector.id}`);
      vectorIds.add(vector.id);
    });
  }
  assert.deepEqual(source.dimensions.find((dim) => dim.id === 'V12').phaseAffinity, ['P4']);
  assert.deepEqual(
    source.dimensions.map((dim) => dim.phaseAffinity),
    [
      ['P1', 'P2', 'P3'], ['P2', 'P3'], ['P1', 'P2', 'P3', 'P4'], ['P1', 'P2', 'P3'],
      ['P2', 'P3'], ['P1', 'P2', 'P3'], ['P2', 'P3'], ['P1', 'P2', 'P4'], ['P1', 'P2', 'P4'],
      ['P1', 'P2', 'P3'], ['P2', 'P3'], ['P4'], ['P1', 'P2', 'P3'], ['P1', 'P2', 'P3'],
    ],
  );
  // 与日常 16 维（F01–F16）在 ID / 命名空间上零交叉。
  const dailyPool = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'single_turn_pool.json'), 'utf8'));
  const dailyIds = new Set(dailyPool.gravityDimensions.map((dim) => dim.id));
  assert.equal(dailyIds.size, 16);
  for (const id of dailyIds) {
    assert.match(id, /^F\d{2}$/);
    assert.ok(!source.dimensions.some((dim) => dim.id === id));
  }
  for (const id of vectorIds) assert.ok(!dailyIds.has(id));
});

test('10 套固定节数纯结构骨架：节数、相位亲和、剥洋葱锁与暗牌锚点全部合法', () => {
  const dimById = new Map(source.dimensions.map((dim) => [dim.id, dim]));
  const expectedIds = [
    'sk_classic_4', 'sk_slow_tide_4', 'sk_confined_4', 'sk_onion_5', 'sk_double_peak_5',
    'sk_countdown_5', 'sk_chekhov_5', 'sk_rashomon_5', 'sk_trial_error_5', 'sk_sandbox',
  ];
  assert.deepEqual(source.skeletons.map((sk) => sk.id), expectedIds);
  for (const sk of source.skeletons) {
    assert.equal(sk.title, sk.name);
    assert.ok(sk.rhythm.length > 0);
    assert.ok(STORY_ENDING_IDS.includes(sk.defaultEndingTone));
    if (sk.id === 'sk_sandbox') {
      assert.equal(sk.fixedBeats, '2-8');
      assert.equal(sk.editable, true);
      assert.ok(sk.beats.length >= 2 && sk.beats.length <= 8);
    } else {
      assert.ok([4, 5].includes(sk.fixedBeats), `${sk.id} 固定 4/5 节`);
      assert.equal(sk.beats.length, sk.fixedBeats, `${sk.id} 节数`);
      assert.ok(!sk.editable, `${sk.id} 不可编辑`);
      assert.equal(sk.beats.filter((beat) => beat.isTwistAnchor).length, 1, `${sk.id} 一暗牌锚点`);
    }
    sk.beats.forEach((beat, idx) => {
      assert.equal(beat.beatIndex, idx + 1);
      assert.ok(STORY_PHASE_IDS.includes(beat.phase));
      assert.ok(beat.title.length > 0 && beat.structuralTask.length > 0);
      assert.ok(['full', 'half', 'off'].includes(beat.onionLockMode));
      assert.equal(typeof beat.isTwistAnchor, 'boolean');
      assert.ok(Array.isArray(beat.vectorAffinity) && beat.vectorAffinity.length > 0);
      for (const vectorId of beat.vectorAffinity) {
        const dim = dimById.get(vectorId);
        assert.ok(dim, `${sk.id} 引用了不存在的向量 ${vectorId}`);
        assert.ok(dim.phaseAffinity.includes(beat.phase), `${sk.id} beat ${beat.beatIndex} 的 ${vectorId} 不可进入 ${beat.phase}`);
      }
      assert.doesNotMatch(beat.structuralTask, FILLER_RE, `${sk.id} beat ${beat.beatIndex} 任务黑名单`);
      assert.doesNotMatch(beat.structuralTask, NEUTRAL_RE, `${sk.id} beat ${beat.beatIndex} 任务非中性`);
    });
  }
});

test('28 套一键导演蓝图：引用骨架、题材、暗牌、尾声 100% 合法', () => {
  const moduleIds = new Set(source.modules.map((mod) => mod.id));
  const skeletonIds = new Set(source.skeletons.map((sk) => sk.id));
  assert.deepEqual(source.blueprints.map((bp) => bp.id), Array.from({ length: 28 }, (_, i) => `bp_${String(i + 1).padStart(2, '0')}`));
  for (const bp of source.blueprints) {
    assert.ok(bp.name.length > 0);
    assert.ok(skeletonIds.has(bp.skeletonId), `${bp.id} skeletonId`);
    assert.ok(bp.themes.length >= 1 && bp.themes.length <= 5, `${bp.id} 题材数`);
    const primary = bp.themes.filter((theme) => theme.primary);
    assert.ok(primary.length >= 1 && primary.length <= 2, `${bp.id} 主核数`);
    const themeIds = new Set();
    for (const theme of bp.themes) {
      assert.ok(moduleIds.has(theme.id), `${bp.id} 题材 ${theme.id}`);
      assert.ok(!themeIds.has(theme.id));
      assert.equal(typeof theme.primary, 'boolean');
      themeIds.add(theme.id);
    }
    assert.ok(STORY_TWIST_LIFECYCLES.includes(bp.recommendedTwistLifecycle));
    assert.ok(STORY_ENDING_IDS.includes(bp.defaultEndingTone));
    assert.ok(bp.themes.some((theme) => theme.primary));
  }
  // 28 套蓝图覆盖全部 9 套固定骨架；M09 / M14 / M31 不在一键蓝图预填范围内，仍可由玩家手动点选。
  assert.deepEqual(new Set(source.blueprints.map((bp) => bp.skeletonId)), new Set([...skeletonIds].filter((id) => id !== 'sk_sandbox')));
  const covered = new Set(source.blueprints.flatMap((bp) => bp.themes.map((theme) => theme.id)));
  assert.equal(covered.size, 34);
  for (const manualOnly of ['M09', 'M14', 'M31']) assert.ok(moduleIds.has(manualOnly) && !covered.has(manualOnly));
});

test('16 条分阶段暗牌：生命周期齐备，two_stage 必有 seedCue，非 two_stage 不得带 seedCue', () => {
  assert.deepEqual(source.twists.map((tw) => tw.id), Array.from({ length: 16 }, (_, i) => `tw_${String(i + 1).padStart(2, '0')}`));
  const lifecycles = new Set();
  for (const tw of source.twists) {
    assert.ok(tw.name.length > 0);
    assert.ok(STORY_TWIST_LIFECYCLES.includes(tw.lifecycle));
    assert.ok(STORY_INTENSITY_IDS.includes(tw.intensity));
    assert.equal(typeof tw.allowSolo, 'boolean');
    assert.ok(tw.revealCue.length > 0);
    if (tw.lifecycle === 'two_stage') {
      assert.equal(typeof tw.seedCue, 'string');
      assert.ok(tw.seedCue.length > 0, `${tw.id} 缺少 seedCue`);
    } else {
      assert.equal(tw.seedCue, null, `${tw.id} 非 two_stage 不应有 seedCue`);
    }
    for (const text of [tw.seedCue, tw.revealCue].filter(Boolean)) {
      assert.doesNotMatch(text, FILLER_RE, `${tw.id} 黑名单`);
      assert.doesNotMatch(text, NEUTRAL_RE, `${tw.id} 非中性`);
    }
    lifecycles.add(tw.lifecycle);
  }
  assert.deepEqual([...lifecycles].sort(), [...STORY_TWIST_LIFECYCLES].sort());
  const byId = new Map(source.twists.map((tw) => [tw.id, tw]));
  assert.equal(byId.get('tw_06').lifecycle, 'two_stage');
  assert.ok(byId.get('tw_06').seedCue);
  assert.equal(byId.get('tw_08').lifecycle, 'finale_encore');
  assert.equal(byId.get('tw_01').lifecycle, 'mid_ambush');
});

test('4 种尾声风味与 24 条主轴参考池（4 组 × 6）完整且无空文案', () => {
  assert.deepEqual(source.endingTones.map((tone) => tone.id), ['return_normal', 'open_hook', 'with_cost', 'aftershock']);
  const expectedNames = ['落定归常', '留白暗钩', '带价破局', '开放余震'];
  source.endingTones.forEach((tone, idx) => {
    assert.equal(tone.name, expectedNames[idx]);
    assert.ok(tone.icon.length > 0);
    assert.ok(tone.cue.length > 0);
    assert.doesNotMatch(tone.cue, FILLER_RE);
    assert.doesNotMatch(tone.cue, NEUTRAL_RE);
  });
  assert.equal(source.gravityReferences.length, 24);
  const groups = new Map();
  const texts = new Set();
  for (const [idx, ref] of source.gravityReferences.entries()) {
    assert.equal(ref.id, `g_${String(idx + 1).padStart(2, '0')}`);
    assert.ok(ref.group.length > 0 && ref.groupName.length > 0);
    assert.ok(ref.text.length > 0);
    assert.ok(!texts.has(ref.text), '主轴参考文案重复');
    texts.add(ref.text);
    assert.doesNotMatch(ref.text, FILLER_RE);
    assert.doesNotMatch(ref.text, NEUTRAL_RE);
    groups.set(ref.group, (groups.get(ref.group) || 0) + 1);
  }
  assert.equal(groups.size, 4);
  for (const [groupId, count] of groups) assert.equal(count, 6, `${groupId} 应为 6 条`);
  // 主轴参考仅作为 UI 灵感参考池存在，数据侧不产生任何自动注入字段。
  assert.ok(source.gravityReferences.every((ref) => Object.keys(ref).sort().join(',') === 'group,groupName,id,text'));
});

test('静态质检会对缺项、坏枚举、黑名单、非中性、重复 ID、非法引用硬抛错', () => {
  const cases = [];
  {
    const bad = clone(source);
    bad.modules[0].phases.P4[0].text = '燃而不尬、张力十足的高水准动作戏';
    cases.push(['影评废话黑名单', bad]);
  }
  {
    const bad = clone(source);
    bad.modules[0].phases.P1[0].text = '双方在门口僵持不下';
    cases.push(['非中性措辞', bad]);
  }
  {
    const bad = clone(source);
    bad.modules[0].count -= bad.modules[0].phases.P4.length;
    bad.modules[0].phases.P4 = [];
    cases.push(['空相位桶', bad]);
  }
  {
    const bad = clone(source);
    bad.dimensions[0].vectors[1].id = bad.dimensions[0].vectors[0].id;
    cases.push(['重复向量 ID', bad]);
  }
  {
    const bad = clone(source);
    bad.dimensions[12].count = 100;
    cases.push(['维度 count 不一致', bad]);
  }
  {
    const bad = clone(source);
    bad.skeletons[0].beats[0].vectorAffinity = ['V12'];
    cases.push(['骨架向量相位亲和非法', bad]);
  }
  {
    const bad = clone(source);
    bad.blueprints[0].skeletonId = 'sk_missing';
    cases.push(['蓝图引用缺失骨架', bad]);
  }
  {
    const bad = clone(source);
    bad.blueprints[0].themes = [];
    cases.push(['蓝图缺少题材', bad]);
  }
  {
    const bad = clone(source);
    const twoStage = bad.twists.find((tw) => tw.lifecycle === 'two_stage');
    twoStage.seedCue = null;
    cases.push(['two_stage 缺少 seedCue', bad]);
  }
  {
    const bad = clone(source);
    bad.twists[0].lifecycle = 'two_stage';
    bad.twists[0].seedCue = null;
    cases.push(['生命周期与 seedCue 不匹配', bad]);
  }
  {
    const bad = clone(source);
    bad.twists[0].lifecycle = 'unknown_lifecycle';
    cases.push(['暗牌生命周期非法', bad]);
  }
  {
    const bad = clone(source);
    bad.endingTones[0].id = 'settle';
    cases.push(['尾声风味旧枚举', bad]);
  }
  {
    const bad = clone(source);
    bad.gravityReferences.pop();
    cases.push(['主轴参考数量不足', bad]);
  }
  {
    const bad = clone(source);
    bad.modules[31].phases.P1.pop();
    bad.modules[31].count -= 1;
    cases.push(['M32–M37 固定 40 条', bad]);
  }
  for (const [label, bad] of cases) {
    assert.throws(() => validateStoryLexicon(bad), /故事链词库静态质检失败/, label);
  }
});

test('data/story_lexicon.json 与源文档同源，连续内存构建字节级幂等，旧双 JSON 已移除', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'data', 'story_arc_vectors.json')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'data', 'story_arc_skeletons.json')), false);
  assert.deepEqual(stored, source);
  const first = JSON.stringify(buildStoryLexiconAssets(raw), null, 2);
  const second = JSON.stringify(buildStoryLexiconAssets(raw), null, 2);
  assert.equal(first, second, '连续两次内存构建必须字节级一致');
  assert.equal(first, JSON.stringify(source, null, 2));
  assert.equal(fs.readFileSync(DATA_PATH, 'utf8'), first, 'data/story_lexicon.json 必须与当前源文档构建产物完全一致');
});

test('源文档 JSON 产物包含 37 模块逐相位计数与 14 维向量计数（供消费端核对）', () => {
  const phaseCounts = Object.fromEntries(source.modules.map((mod) => [
    mod.id,
    Object.fromEntries(STORY_PHASE_IDS.map((phase) => [phase, mod.phases[phase].length])),
  ]));
  assert.deepEqual(phaseCounts.M01, { P1: 15, P2: 21, P3: 15, P4: 9 });
  assert.deepEqual(phaseCounts.M18, { P1: 15, P2: 21, P3: 15, P4: 9 });
  assert.deepEqual(phaseCounts.M31, { P1: 15, P2: 21, P3: 15, P4: 9 });
  assert.deepEqual(phaseCounts.M32, { P1: 10, P2: 14, P3: 10, P4: 6 });
  assert.deepEqual(phaseCounts.M37, { P1: 10, P2: 14, P3: 10, P4: 6 });
  assert.equal(allModuleCards(source).length, 2100);
  assert.equal(source.dimensions.reduce((sum, dim) => sum + dim.vectors.length, 0), 1300);
  for (const mod of source.modules) {
    assert.ok(!('vectors' in mod), `${mod.id} 不再产出旧 vectors 平铺字段`);
    assert.ok(!('primaryModuleIds' in mod), `${mod.id} 不混入旧运行时字段`);
  }
});
