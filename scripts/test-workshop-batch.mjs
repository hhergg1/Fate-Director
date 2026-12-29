import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DAILY_BATCH_POLARITY_KINDS, DAILY_BATCH_AUDIENCE_KINDS,
  kindSupportsPolarity, kindSupportsAudience, isPureCustomEntry,
  buildBatchFieldAction, buildBatchToggleAction, buildBatchDeleteAction,
  buildBatchWritePlan, updateBatchSelection, invertBatchSelection,
  stripInternalFields, buildSelectedPack,
} from '../src/core/workshopBatch.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const entry = (kind, item, suffix = '') => ({ key: `${kind}:${item.id}${suffix}`, kind, item });
const localItem = (id) => ({ id, _source: 'custom', _packId: 'local_user_pack' });
const officialItem = (id) => ({ id, _source: 'official', _packId: '' });

test('批量事务纯模型导出：极性/门控支持的日常类型与注释约定', () => {
  assert.deepEqual(DAILY_BATCH_POLARITY_KINDS, ['dailyModule', 'dailyCard', 'slot', 'furnace', 'contrast', 'foreshadowing', 'negative', 'dailyVector']);
  assert.deepEqual(DAILY_BATCH_AUDIENCE_KINDS, DAILY_BATCH_POLARITY_KINDS);
  for (const kind of DAILY_BATCH_POLARITY_KINDS) {
    assert.equal(kindSupportsPolarity(kind), true);
    assert.equal(kindSupportsAudience(kind), true);
  }
  for (const kind of ['storyTheme', 'storyThemeCard', 'storyVector', 'skeleton', 'blueprint', 'twist', 'endingTone', 'gravityRef']) {
    assert.equal(kindSupportsPolarity(kind), false);
    assert.equal(kindSupportsAudience(kind), false);
  }
  const src = read('src/core/workshopBatch.js');
  assert.ok(src.includes('导入的其他扩展包/幽灵：跳过'), '字段批量必须明确记录导入包保护约定');
  assert.ok(!/settings\.json|localStorage|document|window/.test(src), '纯模型不得依赖 UI/存储/宿主');
});

test('选中集合：普通点选、Shift 连选、反向区间取消、反选与排序稳定', () => {
  const order = ['a', 'b', 'c', 'd', 'e'];
  let selected = updateBatchSelection([], order, 'b', { checked: true, anchorKey: 'b' });
  assert.deepEqual(selected, ['b']);
  selected = updateBatchSelection(selected, order, 'd', { checked: true, anchorKey: 'b' });
  assert.deepEqual(selected, ['b', 'd']);
  selected = updateBatchSelection(selected, order, 'd', { checked: true, shiftKey: true, anchorKey: 'b' });
  assert.deepEqual(selected, ['b', 'c', 'd'], 'Shift 连选补齐中间项且保持顺序');
  selected = updateBatchSelection(selected, order, 'b', { checked: false, shiftKey: true, anchorKey: 'd' });
  assert.deepEqual(selected, [], '反向 Shift 取消整个区间');
  selected = updateBatchSelection(selected, order, 'd', { checked: false, anchorKey: 'd' });
  assert.deepEqual(selected, []);
  assert.deepEqual(updateBatchSelection(['a', 'b'], order, 'a', { checked: true }), ['a', 'b'], '重复选中不重复');
  assert.deepEqual(updateBatchSelection(null, order, '', {}), []);
  assert.deepEqual(invertBatchSelection(['b', 'd'], order), ['a', 'c', 'e']);

  let viewSelected = updateBatchSelection([], order, 'a', { checked: true, anchorKey: 'a' });
  viewSelected = updateBatchSelection(viewSelected, order, 'c', { checked: true, shiftKey: true, anchorKey: 'a' });
  assert.deepEqual(viewSelected, ['a', 'b', 'c']);
});

test('删除与启停：只有本地自建非幽灵可删除；导入包/官方/幽灵受保护', () => {
  assert.equal(isPureCustomEntry(entry('dailyCard', localItem('c1'))), true);
  assert.equal(isPureCustomEntry(entry('dailyCard', { ...localItem('c1'), _ghost: true })), false);
  assert.equal(isPureCustomEntry(entry('dailyCard', { id: 'c1', _source: 'custom', _packId: 'pack_a' })), false);
  assert.equal(isPureCustomEntry(entry('dailyCard', officialItem('c1'))), false);

  assert.equal(buildBatchDeleteAction(entry('dailyCard', localItem('c1'))).ok, true);
  for (const item of [
    officialItem('c1'),
    { id: 'c1', _source: 'custom', _packId: 'pack_a' },
    { ...localItem('c1'), _ghost: true },
  ]) {
    const res = buildBatchDeleteAction(entry('dailyCard', item));
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'protected');
  }
  assert.equal(buildBatchDeleteAction(entry('dailyCard', localItem('c1'))).action.type, 'delete');

  assert.equal(buildBatchToggleAction(entry('storyTwist', localItem('t1')), true).action.type, 'enable');
  assert.equal(buildBatchToggleAction(entry('dailyCard', localItem('c1')), false).action.type, 'disable');
  const imported = entry('dailyCard', { id: 'i1', _source: 'custom', _packId: 'pack_a' });
  assert.equal(buildBatchToggleAction(imported, false).ok, true, '导入包条目仍走同一条禁用逻辑');
  assert.equal(buildBatchToggleAction(entry('dailyCard', { ...localItem('g1'), _ghost: true }), true).reason, 'protected');
});

test('字段批量：本地自建 update、官方 override、导入包/幽灵 protected；默认值清空字段', () => {
  const local = entry('dailyCard', localItem('c1'));
  const official = entry('dailyCard', officialItem('o1'));
  const imported = entry('dailyCard', { id: 'p1', _source: 'custom', _packId: 'pack_a' });
  const ghost = entry('dailyCard', { ...localItem('g1'), _ghost: true });
  const legacyLocal = entry('dailyCard', { id: 'legacy', _source: 'custom', _packId: '' });

  let res = buildBatchFieldAction(local, 'polarity', 'negative');
  assert.deepEqual(res, { ok: true, action: { type: 'update', kind: 'dailyCard', item: local.item, value: { polarity: 'negative' } } });
  res = buildBatchFieldAction(official, 'audience', 'need_group');
  assert.deepEqual(res, { ok: true, action: { type: 'override', kind: 'dailyCard', id: 'o1', patch: { audience: 'need_group' } } });
  res = buildBatchFieldAction(legacyLocal, 'audience', 'solo_ok');
  assert.equal(res.action.type, 'update', '历史本地自建无 packId 仍可写');
  res = buildBatchFieldAction(entry('dailyCard', { id: 'ov1', _source: 'override', _disabled: true }), 'polarity', 'positive');
  assert.equal(res.action.type, 'override', '官方覆盖条目可改覆盖字段');

  for (const e of [imported, ghost]) {
    const blocked = buildBatchFieldAction(e, 'audience', 'need_duo');
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, 'protected');
  }
  const cleared = buildBatchFieldAction(local, 'polarity', 'default');
  assert.equal(cleared.action.type, 'update');
  assert.ok(Object.prototype.hasOwnProperty.call(cleared.action.value, 'polarity'));
  assert.equal(cleared.action.value.polarity, undefined, 'default 以 undefined 清空字段');
  assert.equal(buildBatchFieldAction(local, 'polarity', 'bogus').reason, 'invalid');
  assert.equal(buildBatchFieldAction(official, 'audience', 'group').reason, 'invalid');
  assert.equal(buildBatchFieldAction(entry('storyTheme', { id: 'm1', _source: 'official' }), 'polarity', 'negative').reason, 'unsupported');
  assert.equal(buildBatchFieldAction({ ...official, kind: 'storyBlueprint' }, 'audience', 'solo_ok').reason, 'unsupported');
  assert.equal(buildBatchFieldAction({ ...official, item: { _source: 'official' } }, 'polarity', 'positive').reason, 'invalid');
});

test('写入计划：一次为每个选中项生成最多一个动作，并携带跳过原因', () => {
  const entries = [
    entry('dailyCard', localItem('c1')),
    entry('dailyCard', officialItem('o1')),
    entry('dailyCard', { id: 'p1', _source: 'custom', _packId: 'pack_a' }),
    entry('dailyCard', { ...localItem('g1'), _ghost: true }),
    entry('storyTheme', { id: 'm1', _source: 'official' }),
  ];
  const plan = buildBatchWritePlan(entries, { type: 'audience', value: 'need_duo' });
  assert.equal(plan.actions.length, 2);
  assert.deepEqual(plan.actions.map((x) => x.action.type), ['update', 'override']);
  assert.equal(plan.skipped.length, 3);
  assert.deepEqual(plan.skipped.map((x) => x.reason), ['protected', 'protected', 'unsupported']);

  const del = buildBatchWritePlan(entries, { type: 'delete' });
  assert.equal(del.actions.length, 1);
  assert.equal(del.actions[0].entry.key, 'dailyCard:c1');
  assert.equal(del.skipped.length, 4);
  assert.ok(del.skipped.every((x) => x.reason === 'protected'));

  const toggle = buildBatchWritePlan(entries, { type: 'disable' });
  assert.equal(toggle.actions.length, 4, '除幽灵外均可禁用');
  assert.equal(toggle.skipped.length, 1);
  assert.deepEqual(buildBatchWritePlan(entries, { type: 'unknown' }).skipped.map((x) => x.reason), ['invalid', 'invalid', 'invalid', 'invalid', 'invalid']);
  assert.deepEqual(buildBatchWritePlan(null, { type: 'delete' }), { actions: [], skipped: [] });
});

test('导出打包：剔除以 _ 开头的合并视图元字段并保留业务字段、递归数组', () => {
  const value = {
    id: 'c1', name: '卡', _source: 'official', _packId: 'pack_a', _ghost: true,
    nested: { keep: 1, _disabled: true }, list: [{ id: 'x', _source: 'custom', _disabled: true, tag: ['a'] }],
  };
  const out = stripInternalFields(value);
  assert.deepEqual(out, { id: 'c1', name: '卡', nested: { keep: 1 }, list: [{ id: 'x', tag: ['a'] }] });
  assert.notEqual(out, value);
  assert.equal(stripInternalFields('plain'), 'plain');
  assert.equal(stripInternalFields(null), null);
});

test('批量导出：蓝图自动补齐骨架与题材依赖，schema 与 packId 合法', () => {
  const blueprint = entry('blueprint', {
    id: 'bp_1', title: '蓝', _source: 'official', _packId: 'pack_x',
    skeletonId: 'sk_1', themes: ['th_1', { id: 'th_2' }], nested: { keep: true, _disabled: true },
  });
  const skeleton = entry('skeleton', { id: 'sk_1', name: '骨', _source: 'official' });
  const theme1 = entry('storyTheme', { id: 'th_1', name: '题一', _source: 'official', phases: { P1: [{ id: 'c1', text: '行' }] } });
  const theme2 = entry('storyTheme', { id: 'th_2', name: '题二', _source: 'official' });
  const unrelated = entry('twist', { id: 'tw_x', name: '无关' });
  const pack = buildSelectedPack([blueprint], {
    packId: 'ws selected/Test-1', name: '导出', now: 1700000000000,
    availableEntries: [skeleton, theme1, theme2, unrelated, blueprint],
  });
  assert.equal(pack.schema, 'fate_weave_pack_v1');
  assert.equal(pack.packId, 'ws_selected_Test-1');
  assert.equal(pack.updatedAt, new Date(1700000000000).toISOString());
  assert.deepEqual(pack.storyArc.blueprints.map((x) => x.id), ['bp_1']);
  assert.deepEqual(pack.storyArc.skeletons.map((x) => x.id), ['sk_1']);
  assert.deepEqual(pack.storyArc.customThemes.map((x) => x.id), ['th_1', 'th_2']);
  assert.deepEqual(pack.storyArc.twists, [], '不相关条目不得打包');
  assert.deepEqual(pack.storyArc.blueprints[0], {
    id: 'bp_1', title: '蓝', skeletonId: 'sk_1', themes: ['th_1', { id: 'th_2' }], nested: { keep: true },
  });
  assert.deepEqual(pack.storyArc.customThemes[0].phases, { P1: [{ id: 'c1', text: '行' }] });
  assert.deepEqual(pack.daily, { customModules: [], cards: [], slotTables: {}, slots: [], furnaces: [], contrasts: [], foreshadowings: [], negatives: [], vectors: [] });
  assert.deepEqual(pack.storyArc.vectors, []);
  assert.equal(pack.name, '导出');

  const minimal = buildSelectedPack([], { now: 0 });
  assert.equal(minimal.updatedAt, new Date(0).toISOString());
  assert.match(minimal.packId, /^ws_selected_/);
  assert.equal(minimal.storyArc.gravityRefs.length, 0);
});

test('批量导出：题材卡依赖所属题材，按 key 去重，支持独立槽表/故事维度', () => {
  const card = entry('storyThemeCard', { id: 'tc_1', moduleId: 'th_1', phase: 'P1', text: '卡', _source: 'official' });
  const theme = entry('storyTheme', { id: 'th_1', name: '题', phases: { P1: [{ id: 'tc_1', text: '卡' }] } });
  const slotTable = entry('slotTable', { name: '动作表', words: ['走', '停'], _disabled: true });
  const dim = entry('storyDimension', { id: 'd1', name: '维度', vectors: [] });
  const pack = buildSelectedPack([card, slotTable, dim], { packId: 'ws_dedup', availableEntries: [card, theme, card] });
  assert.deepEqual(pack.storyArc.themeCards.map((x) => x.id), ['tc_1']);
  assert.deepEqual(pack.storyArc.customThemes.map((x) => x.id), ['th_1']);
  assert.deepEqual(pack.daily.slotTables, { '动作表': ['走', '停'] });
  assert.deepEqual(pack.storyArc.vectors.map((x) => x.id), ['d1']);
});
