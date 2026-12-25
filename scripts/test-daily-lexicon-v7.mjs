/**
 * Wave 1 / v7.1 日常词库 SSOT 完整性校验。
 * 严格覆盖 task.md Part 5.1 的全部硬断言：31 模块 / 660 卡 / 18 镜头 /
 * 36 伏笔 / 36 模板与隔离词表 / 8 轨碰撞 / 46 减法 / 21 错频。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { loadBaseData, getMergedRuntimeData } from '../src/dataLoader.js';
import { getGlobalSettings } from '../src/storage.js';
import {
  createDefaultBlocks,
  MAX_SUBTRACTION_CHARS,
  SOLO_MULTI_PERSON_MARKERS,
  getSoloSafeBankEntries,
} from '../src/constants.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'data');

const VALID_POLARITIES = new Set(['positive', 'negative']);
const VALID_ITEM_POLARITIES = new Set(['positive', 'negative', '*']);
const VALID_AUDIENCES = new Set(['solo_ok', 'need_duo', 'need_group']);
const VALID_LEVELS = new Set(['L1', 'L2', 'L3']);
const VALID_TONES = new Set(['轻松', '搞怪', '温情', '暧昧', '走心', '严肃', '擦边', '色色', '悬疑', '冲突']);

function createMinimalHost() {
  return {
    chat: [{ is_user: true, mes: '我们继续聊聊吧。' }],
    chatMetadata: {},
    extensionSettings: {},
    extensionPrompts: {},
    extension_prompt_types: { IN_CHAT: 1 },
    groupId: null,
    groups: [],
    characters: [],
    characterId: 0,
    setExtensionPrompt() {},
    saveSettingsDebounced() {},
    saveMetadata() {},
  };
}

function assertAudience(value, label) {
  assert.ok(VALID_AUDIENCES.has(value), `${label} 非法 audience：${value}`);
}

function assertPolarity(value, label, { allowStar = false } = {}) {
  const allowed = allowStar ? VALID_ITEM_POLARITIES : VALID_POLARITIES;
  assert.ok(allowed.has(value), `${label} 非法 polarity：${value}`);
}

function assertUnique(ids, label) {
  const seen = new Set();
  for (const id of ids) {
    assert.ok(typeof id === 'string' && id.length > 0, `${label} 存在空 ID`);
    assert.ok(!seen.has(id), `${label} 存在重复 ID：${id}`);
    seen.add(id);
  }
}

test('V7-L1 主题模块严格 31 个（positive 18 / negative 13），零重复 ID，字段合法', async () => {
  const base = await loadBaseData();
  const modules = base.singleTurnPool.modules;
  assert.equal(modules.length, 31, '主题模块必须严格为 31 个');
  assertUnique(modules.map((m) => m.id), '主题模块');

  const positives = modules.filter((m) => m.polarity === 'positive');
  const negatives = modules.filter((m) => m.polarity === 'negative');
  assert.equal(positives.length, 18, '正面模块必须 18 个');
  assert.equal(negatives.length, 13, '负面模块必须 13 个');

  for (const mod of modules) {
    assertPolarity(mod.polarity, `模块 ${mod.id}`);
    assertAudience(mod.audience, `模块 ${mod.id}`);
    assert.ok(typeof mod.name === 'string' && mod.name.length > 0, `模块 ${mod.id} 缺 name`);
    assert.ok(Array.isArray(mod.cards) && mod.cards.length > 0, `模块 ${mod.id} 无词卡`);
    assert.ok(!/friction_repair/.test(mod.id), `模块 ID 残留旧模块：${mod.id}`);
  }
});

test('V7-L2 情景词卡严格 660 张（positive 396 / negative 264），零重复 ID，level/tone/极性/门控合法', async () => {
  const base = await loadBaseData();
  const modules = base.singleTurnPool.modules;
  const cards = modules.flatMap((m) => m.cards);
  assert.equal(cards.length, 660, '情景词卡必须严格为 660 张');
  assertUnique(cards.map((c) => c.id), '情景词卡');

  const polCount = { positive: 0, negative: 0 };
  const levelCount = { L1: 0, L2: 0, L3: 0 };
  const toneCount = new Map();
  const moduleById = new Map(modules.map((m) => [m.id, m]));

  for (const card of cards) {
    const label = `卡 ${card.id}`;
    const mod = moduleById.get(card.moduleId);
    assert.ok(mod, `${label} 的 moduleId 非法：${card.moduleId}`);
    assertPolarity(card.polarity, label);
    assertAudience(card.audience, label);
    assert.ok(VALID_LEVELS.has(card.level), `${label} 非法 level：${card.level}`);
    assert.ok(VALID_TONES.has(card.tone), `${label} 非法 tone：${card.tone}`);
    assert.ok(typeof card.title === 'string' && card.title.length > 0, `${label} 缺 title`);
    assert.ok(typeof card.text === 'string' && card.text.length > 0, `${label} 缺 text`);
    assert.ok(Number.isInteger(card.index) && card.index >= 1, `${label} index 非法`);
    polCount[card.polarity] += 1;
    levelCount[card.level] += 1;
    toneCount.set(card.tone, (toneCount.get(card.tone) || 0) + 1);
  }

  assert.equal(polCount.positive, 396, '正面词卡必须 396 张');
  assert.equal(polCount.negative, 264, '负面词卡必须 264 张');
  assert.ok(levelCount.L1 > 0 && levelCount.L2 > 0 && levelCount.L3 > 0, `L1-L3 均应非空：${JSON.stringify(levelCount)}`);
  assert.ok((toneCount.get('冲突') || 0) > 0, 'tone 必须合法包含「冲突」且至少有冲突基调卡');
});

test('V7-L3 全库 0 处残留 friction_repair（数据文件 / 基础数据 / 运行时合并 / 默认权重）', async () => {
  for (const name of readdirSync(DATA_DIR)) {
    if (!name.endsWith('.json')) continue;
    const raw = readFileSync(path.join(DATA_DIR, name), 'utf8');
    assert.ok(!raw.includes('friction_repair'), `data/${name} 残留 friction_repair`);
  }

  const base = await loadBaseData();
  assert.ok(!JSON.stringify(base).includes('friction_repair'), '基础数据 JSON 残留 friction_repair');

  const gs = getGlobalSettings(createMinimalHost());
  const runtime = getMergedRuntimeData(base, gs);
  assert.ok(!JSON.stringify(runtime).includes('friction_repair'), '运行时合并数据残留 friction_repair');

  const defaults = createDefaultBlocks();
  assert.ok(!Object.prototype.hasOwnProperty.call(defaults, 'friction_repair'), '默认权重表残留 friction_repair');
  assert.ok(!(gs.moduleWeights && Object.prototype.hasOwnProperty.call(gs.moduleWeights, 'friction_repair')), '默认存档权重残留 friction_repair');
});

test('V7-L4 叙事镜头严格 18 维 F01–F18：F06/F11/F12 为 positive，F17/F18 为 negative', async () => {
  const base = await loadBaseData();
  const dims = base.singleTurnPool.gravityDimensions;
  assert.equal(dims.length, 18, '叙事镜头必须严格为 18 维');
  assertUnique(dims.map((d) => d.id), '叙事镜头');

  const expectedIds = Array.from({ length: 18 }, (_, i) => `F${String(i + 1).padStart(2, '0')}`);
  assert.deepEqual(dims.map((d) => d.id).sort(), expectedIds, '叙事镜头必须连续为 F01–F18');

  for (const dim of dims) {
    assertPolarity(dim.polarity, `镜头 ${dim.id}`, { allowStar: true });
    assertAudience(dim.audience, `镜头 ${dim.id}`);
    assert.ok(typeof dim.name === 'string' && dim.name.length > 0, `镜头 ${dim.id} 缺 name`);
    assert.ok(typeof dim.guide === 'string' && dim.guide.length > 0, `镜头 ${dim.id} 缺 guide`);
    assert.ok(Number.isFinite(dim.weight) && dim.weight > 0, `镜头 ${dim.id} weight 非法`);
  }

  const byId = new Map(dims.map((d) => [d.id, d]));
  for (const id of ['F06', 'F11', 'F12']) {
    assert.equal(byId.get(id).polarity, 'positive', `${id} 必须为 positive`);
  }
  for (const id of ['F17', 'F18']) {
    assert.equal(byId.get(id).polarity, 'negative', `${id} 必须为 negative`);
  }
  assert.equal(byId.get('F07').audience, 'need_group', 'F07 必须标 need_group');
});

test('V7-L5 分支伏笔严格 36 套：seed_01–24 正面、seed_25–36 负面三档张力轨，无温情和好字段', async () => {
  const base = await loadBaseData();
  const seeds = base.singleTurnPool.delayedSeeds;
  assert.equal(seeds.length, 36, '分支伏笔必须严格为 36 套');
  assertUnique(seeds.map((s) => s.id), '分支伏笔');

  const positiveIds = Array.from({ length: 24 }, (_, i) => `seed_${String(i + 1).padStart(2, '0')}`);
  const negativeIds = Array.from({ length: 12 }, (_, i) => `seed_${String(i + 25).padStart(2, '0')}`);
  assert.deepEqual(seeds.slice(0, 24).map((s) => s.id).sort(), positiveIds, '正面伏笔必须为 seed_01–seed_24');
  assert.deepEqual(seeds.slice(24).map((s) => s.id).sort(), negativeIds, '负面伏笔必须为 seed_25–seed_36');

  for (const seed of seeds) {
    const label = `伏笔 ${seed.id}`;
    assert.ok(typeof seed.name === 'string' && seed.name.length > 0, `${label} 缺 name`);
    assert.ok(typeof seed.stage1 === 'string' && seed.stage1.length > 0, `${label} 缺 stage1`);
    assert.ok(Number.isInteger(seed.minDelay) && Number.isInteger(seed.maxDelay), `${label} 延迟非整数`);
    assert.ok(seed.minDelay >= 1 && seed.maxDelay >= seed.minDelay, `${label} 延迟区间非法`);
    assertAudience(seed.audience, label);
    assert.ok(seed.branches && typeof seed.branches === 'object', `${label} 缺 branches`);

    if (positiveIds.includes(seed.id)) {
      assert.equal(seed.polarity, 'positive', `${label} 必须为 positive`);
      for (const branch of ['warm', 'comedic', 'suspense']) {
        assert.ok(typeof seed.branches[branch] === 'string' && seed.branches[branch].length > 0, `${label}.${branch} 为空`);
      }
      for (const branch of ['ferment', 'stalemate', 'erupt']) {
        assert.ok(!(branch in seed.branches), `${label} 正面伏笔混入负面演进轨 ${branch}`);
      }
    } else {
      assert.equal(seed.polarity, 'negative', `${label} 必须为 negative`);
      const branchKeys = Object.keys(seed.branches).sort();
      assert.deepEqual(branchKeys, ['erupt', 'ferment', 'stalemate'], `${label} 必须只含三档张力演进轨`);
      for (const branch of ['ferment', 'stalemate', 'erupt']) {
        assert.ok(typeof seed.branches[branch] === 'string' && seed.branches[branch].length > 0, `${label}.${branch} 为空`);
      }
      for (const branch of ['warm', 'comedic', 'suspense']) {
        assert.ok(!(branch in seed.branches), `${label} 负面伏笔混入温情/和好分支 ${branch}`);
      }
      for (const branch of ['ferment', 'stalemate', 'erupt']) {
        assert.doesNotMatch(seed.branches[branch], /和好|和解|温情收束|重归于好/, `${label}.${branch} 出现温情和好文案`);
      }
    }
  }

  const byId = new Map(seeds.map((s) => [s.id, s]));
  assert.equal(byId.get('seed_26').audience, 'need_group', 'seed_26 必须标 need_group');
  assert.equal(byId.get('seed_33').audience, 'need_group', 'seed_33 必须标 need_group');
  assert.equal(byId.get('seed_34').audience, 'need_group', 'seed_34 必须标 need_group');
});

test('V7-L6 槽位模板严格 36 套连续编号（无已删模板 13 旧文案）；100% 占位符命中非空隔离词表', async () => {
  const { slotTemplates, slotBanks } = (await loadBaseData()).furnaceAndSlots;
  assert.equal(slotTemplates.length, 36, '槽位模板必须严格为 36 套');
  assertUnique(slotTemplates.map((t) => t.id), '槽位模板');
  assert.deepEqual(
    slotTemplates.map((t) => t.index).sort((a, b) => a - b),
    Array.from({ length: 36 }, (_, i) => i + 1),
    '槽位模板必须连续编号 1–36',
  );
  assert.deepEqual(
    slotTemplates.map((t) => t.id).sort(),
    Array.from({ length: 36 }, (_, i) => `tpl_${String(i + 1).padStart(2, '0')}`),
    '槽位模板 ID 必须为 tpl_01–tpl_36',
  );
  for (const tpl of slotTemplates) {
    assert.ok(!/裂痕笨拙修复/.test(tpl.name || ''), `${tpl.id} 残留已删旧模板 13 文案`);
    assert.ok(!/裂痕笨拙修复/.test(tpl.template || ''), `${tpl.id} 残留已删旧模板 13 文案`);
    assertPolarity(tpl.polarity, `模板 ${tpl.id}`, { allowStar: true });
    assertAudience(tpl.audience, `模板 ${tpl.id}`);
    assert.equal(typeof tpl.allowSolo, 'boolean', `模板 ${tpl.id} allowSolo 非布尔`);
    assert.equal(tpl.audience === 'solo_ok', tpl.allowSolo === true, `${tpl.id} allowSolo 与 audience 不一致`);
    assert.ok(typeof tpl.template === 'string' && tpl.template.length > 0, `${tpl.id} 缺 template`);
  }

  const bankNames = Object.keys(slotBanks);
  for (const bank of bankNames) {
    assert.ok(Array.isArray(slotBanks[bank]) && slotBanks[bank].length > 0, `隔离词表 ${bank} 为空`);
    for (const word of slotBanks[bank]) {
      assert.ok(typeof word === 'string' && word.trim().length > 0, `隔离词表 ${bank} 含空词`);
    }
  }

  const usedBanks = new Set();
  for (const tpl of slotTemplates) {
    const refs = [...tpl.template.matchAll(/\{\{slot:([^}]+)\}\}/g)].map((m) => m[1]);
    const expected = (tpl.template.match(/\{\{slot:/g) || []).length;
    assert.equal(refs.length, expected, `${tpl.id} 存在无法解析的占位符`);
    assert.ok(refs.length > 0, `${tpl.id} 不含任何槽位占位符`);
    for (const ref of refs) {
      usedBanks.add(ref);
      assert.ok(Object.prototype.hasOwnProperty.call(slotBanks, ref), `${tpl.id} 占位符 {{slot:${ref}}} 无对应隔离词表`);
      assert.ok(Array.isArray(slotBanks[ref]) && slotBanks[ref].length > 0, `${tpl.id} 引用的词表 ${ref} 为空`);
    }
    // 确保没有残缺的 {{slot: 前缀残留
    assert.equal(tpl.template.replace(/\{\{slot:[^}]+\}\}/g, '').includes('{{slot:'), false, `${tpl.id} 存在残缺占位符`);
  }
  for (const bank of bankNames) {
    assert.ok(usedBanks.has(bank), `隔离词表 ${bank} 未被任何模板引用`);
  }
});

test('V7-L7 solo_ok 模板引用的全部隔离词表均无多人互动穿帮标识', async () => {
  const { slotTemplates, slotBanks } = (await loadBaseData()).furnaceAndSlots;
  const leaks = [];
  for (const tpl of slotTemplates) {
    if (tpl.audience !== 'solo_ok') continue;
    const refs = new Set([...tpl.template.matchAll(/\{\{slot:([^}]+)\}\}/g)].map((m) => m[1]));
    for (const bank of refs) {
      const raw = slotBanks[bank] || [];
      assert.ok(raw.length > 0, `V7-L7: solo_ok 模板 ${tpl.id} 引用的词表 ${bank} 为空（原数据不得被删空）`);
      // 运行时 solo 投影：getSoloSafeBankEntries 过滤所有多人互动 marker。
      const projected = getSoloSafeBankEntries(raw);
      assert.ok(projected.length > 0, `V7-L7: ${tpl.id} → ${bank} 过滤后无可用词（solo 投影不得为空）`);
      for (const word of projected) {
        const hits = SOLO_MULTI_PERSON_MARKERS.filter((marker) => word.includes(marker));
        if (hits.length > 0) leaks.push(`${tpl.id} → ${bank} → 「${word}」[${hits.join(',')}]`);
      }
      // 原词表无损：投影只做过滤，不得改写源数组；带 marker 的词必须被剔除。
      for (const word of raw) {
        const unsafe = SOLO_MULTI_PERSON_MARKERS.some((marker) => word.includes(marker));
        assert.equal(
          projected.includes(word),
          !unsafe,
          `V7-L7: ${bank} 的「${word}」在 solo 投影中的保留状态错误`,
        );
      }
    }
  }
  assert.equal(
    leaks.length,
    0,
    `solo_ok 模板引用的词表存在 ${leaks.length} 处多人互动穿帮：\n${leaks.slice(0, 24).join('\n')}${leaks.length > 24 ? '\n…' : ''}`,
  );
});

test('V7-L8 灵感碰撞 8 轨：conflict 40×40=1600，全部 8 轨同轨左右轴 0 重复词', async () => {
  const furnace = (await loadBaseData()).furnaceAndSlots.furnace;
  const expectedTracks = ['general', 'intimate', 'dramatic', 'combat', 'journey', 'social', 'craft', 'conflict'];
  assert.deepEqual(Object.keys(furnace).sort(), [...expectedTracks].sort(), '灵感碰撞必须严格为 8 轨');

  for (const name of expectedTracks) {
    const track = furnace[name];
    assert.ok(track, `缺少碰撞轨 ${name}`);
    assert.ok(Array.isArray(track.action), `${name}.action 非数组`);
    assert.ok(Array.isArray(track.image), `${name}.image 非数组`);
    assert.ok(track.action.length > 0 && track.image.length > 0, `${name} 轨左右轴存在空轴`);
    assertPolarity(track.polarity, `碰撞轨 ${name}`, { allowStar: true });
    assertAudience(track.audience, `碰撞轨 ${name}`);

    const action = new Set(track.action);
    const image = new Set(track.image);
    assert.equal(action.size, track.action.length, `${name} 轨 action 轴存在重复词`);
    assert.equal(image.size, track.image.length, `${name} 轨 image 轴存在重复词`);
    const overlap = track.action.filter((word) => image.has(word));
    assert.equal(overlap.length, 0, `${name} 轨左右轴存在重复词：${overlap.slice(0, 8).join(',')}`);
  }

  const conflict = furnace.conflict;
  assert.equal(conflict.action.length, 40, 'conflict 轨 action 必须 40 词');
  assert.equal(conflict.image.length, 40, 'conflict 轨 image 必须 40 词');
  assert.equal(conflict.action.length * conflict.image.length, 1600, 'conflict 轨组合数必须为 1600');
  assert.equal(conflict.polarity, 'negative', 'conflict 轨必须为 negative');
});

test('V7-L9 导演减法严格 46 条：每条指令 ≤18 字，sub_41–46 均为 negative', async () => {
  const list = (await loadBaseData()).singleTurnPool.negativeConstraints;
  assert.equal(list.length, 46, '导演减法必须严格为 46 条');
  assertUnique(list.map((c) => c.id), '导演减法');
  assert.deepEqual(
    list.map((c) => c.id).sort(),
    Array.from({ length: 46 }, (_, i) => `sub_${String(i + 1).padStart(2, '0')}`),
    '导演减法 ID 必须为 sub_01–sub_46',
  );

  for (const item of list) {
    const label = `减法 ${item.id}`;
    assert.ok(typeof item.constraintText === 'string' && item.constraintText.length > 0, `${label} 缺 constraintText`);
    const charCount = [...item.constraintText].length;
    assert.ok(charCount <= MAX_SUBTRACTION_CHARS, `${label} 指令超长：${charCount} > ${MAX_SUBTRACTION_CHARS}（${item.constraintText}）`);
    assert.ok(item.constraintText.length <= 18, `${label} 指令 JS 长度超 18`);
    assert.ok(typeof item.label === 'string' && item.label.length > 0, `${label} 缺 label`);
    assert.ok(typeof item.symptomPrompt === 'string' && item.symptomPrompt.length > 0, `${label} 缺 symptomPrompt`);
    assertPolarity(item.polarity, label, { allowStar: true });
    assertAudience(item.audience, label);
  }

  const byId = new Map(list.map((c) => [c.id, c]));
  for (let i = 41; i <= 46; i += 1) {
    const id = `sub_${String(i).padStart(2, '0')}`;
    assert.equal(byId.get(id).polarity, 'negative', `${id} 必须为 negative`);
  }
});

test('V7-L10 错频反差严格 21 套：dis_20/dis_21 为 need_group，dis_17–21 为 negative', async () => {
  const list = (await loadBaseData()).singleTurnPool.contrastFormulas;
  assert.equal(list.length, 21, '错频反差必须严格为 21 套');
  assertUnique(list.map((c) => c.id), '错频反差');
  assert.deepEqual(
    list.map((c) => c.id).sort(),
    Array.from({ length: 21 }, (_, i) => `dis_${String(i + 1).padStart(2, '0')}`),
    '错频反差 ID 必须为 dis_01–dis_21',
  );

  for (const item of list) {
    const label = `错频 ${item.id}`;
    assert.ok(typeof item.title === 'string' && item.title.length > 0, `${label} 缺 title`);
    assert.ok(typeof item.cue === 'string' && item.cue.length > 0, `${label} 缺 cue`);
    assertPolarity(item.polarity, label, { allowStar: true });
    assertAudience(item.audience, label);
  }

  const byId = new Map(list.map((c) => [c.id, c]));
  for (let i = 17; i <= 21; i += 1) {
    const id = `dis_${String(i).padStart(2, '0')}`;
    assert.equal(byId.get(id).polarity, 'negative', `${id} 必须为 negative`);
  }
  assert.equal(byId.get('dis_20').audience, 'need_group', 'dis_20 必须标 need_group');
  assert.equal(byId.get('dis_21').audience, 'need_group', 'dis_21 必须标 need_group');
});
