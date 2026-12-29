/**
 * 工坊槽位辅助函数回归：
 * - 光标插入 / 选区替换 / 边界夹取 / 非数值回退
 * - 槽位提取去重 / 校验 / 提示文案
 * - 词表独处安全稳定排序与浅拷贝标记
 * - 伏笔分支标签与分组规格
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import * as workshopSlots from '../src/core/workshopSlots.js';
import {
  FORESHADOW_BRANCH_LABELS,
  extractSlotTokens,
  formatSlotValidationMessage,
  foreshadowingBranchLabels,
  foreshadowingBranchSpec,
  insertSlotTokenAtCursor,
  rankSlotTables,
  validateTemplateSlots,
} from '../src/core/workshopSlots.js';

const POSITIVE = Object.freeze({
  warm: '温情顺滑',
  comedic: '滑稽乌龙',
  suspense: '轻悬念暗流',
});
const NEGATIVE = Object.freeze({
  ferment: '暗涌发酵回收',
  stalemate: '露馅僵局回收',
  erupt: '正面引爆回收',
});

const slotToken = (name) => `{{slot:${name}}}`;

/** 排序夹具：乙(soloOk)、丙(audience='solo_ok')、丁(allowSolo) 为独处安全，且彼此顺序为乙→丙→丁。 */
function buildTables() {
  return [
    { id: 'a', name: '甲', words: ['甲一'], source: 'official', allowSolo: false, audience: 'need_duo' },
    { id: 'b', name: '乙', words: ['乙一'], source: 'pack', soloOk: true },
    { id: 'c', name: '丙', words: ['丙一'], source: 'pack', audience: 'solo_ok' },
    { id: 'd', name: '丁', words: ['丁一'], source: 'official', allowSolo: true },
    { id: 'e', name: '戊', words: ['戊一'], source: 'pack', audience: 'need_group' },
  ];
}

test('模块只导出约定的公共 API', () => {
  assert.deepEqual(Object.keys(workshopSlots).sort(), [
    'FORESHADOW_BRANCH_LABELS',
    'extractSlotTokens',
    'formatSlotValidationMessage',
    'foreshadowingBranchLabels',
    'foreshadowingBranchSpec',
    'insertSlotTokenAtCursor',
    'rankSlotTables',
    'validateTemplateSlots',
  ].sort());
});

test('insertSlotTokenAtCursor: 在开头、中间、末尾插入空选区', () => {
  const startToken = slotToken('开场');
  assert.deepEqual(insertSlotTokenAtCursor('正文', 0, 0, '开场'), {
    text: `${startToken}正文`,
    caret: startToken.length,
    changed: true,
  });

  const midToken = slotToken('中段');
  assert.deepEqual(insertSlotTokenAtCursor('甲乙丙', 1, 1, '中段'), {
    text: `甲${midToken}乙丙`,
    caret: 1 + midToken.length,
    changed: true,
  });

  const endToken = slotToken('尾部');
  assert.deepEqual(insertSlotTokenAtCursor('甲乙', 2, 2, '尾部'), {
    text: `甲乙${endToken}`,
    caret: 2 + endToken.length,
    changed: true,
  });
});

test('insertSlotTokenAtCursor: 替换选区；插入结果与原文相同也仍算 changed', () => {
  const token = slotToken('替换');
  assert.deepEqual(insertSlotTokenAtCursor('前缀选中的内容后缀', 2, 7, '替换'), {
    text: `前缀${token}后缀`,
    caret: 2 + token.length,
    changed: true,
  });

  const existing = slotToken('同名');
  assert.deepEqual(insertSlotTokenAtCursor(existing, 0, existing.length, '同名'), {
    text: existing,
    caret: existing.length,
    changed: true,
  });

  assert.deepEqual(insertSlotTokenAtCursor(existing, 0, 0, '同名'), {
    text: `${existing}${existing}`,
    caret: existing.length,
    changed: true,
  });
});

test('insertSlotTokenAtCursor: 数值越界夹到 [0,len]，倒序选区折叠，小数截断', () => {
  const front = slotToken('前');
  assert.deepEqual(insertSlotTokenAtCursor('abcd', -5, -2, '前'), {
    text: `${front}abcd`,
    caret: front.length,
    changed: true,
  });

  const back = slotToken('尾');
  assert.deepEqual(insertSlotTokenAtCursor('abcd', 999, 1000, '尾'), {
    text: `abcd${back}`,
    caret: 4 + back.length,
    changed: true,
  });

  const whole = slotToken('全');
  assert.deepEqual(insertSlotTokenAtCursor('abcd', -10, 500, '全'), {
    text: whole,
    caret: whole.length,
    changed: true,
  });

  const reversed = slotToken('反');
  assert.deepEqual(insertSlotTokenAtCursor('abcd', 3, 1, '反'), {
    text: `abc${reversed}d`,
    caret: 3 + reversed.length,
    changed: true,
  });

  const fractional = slotToken('小');
  assert.deepEqual(insertSlotTokenAtCursor('abcd', 1.9, 2.9, '小'), {
    text: `a${fractional}cd`,
    caret: 1 + fractional.length,
    changed: true,
  });
});

test('insertSlotTokenAtCursor: 非数字或非有限位置把 token 追加到末尾', () => {
  const text = '甲乙';
  const cases = [
    [undefined, undefined],
    [0, undefined],
    [0, null],
    [0, '2'],
    ['1', 2],
    [NaN, 1],
    [1, NaN],
    [Infinity, 1],
    [1, -Infinity],
  ];
  for (const [start, end] of cases) {
    const token = slotToken('追加');
    assert.deepEqual(
      insertSlotTokenAtCursor(text, start, end, '追加'),
      { text: `${text}${token}`, caret: 2 + token.length, changed: true },
      `start=${String(start)} end=${String(end)}`,
    );
  }
});

test('insertSlotTokenAtCursor: 非字符串文本强制转换，slotName 除 String 外原样保留', () => {
  const plain = slotToken('A');
  assert.deepEqual(insertSlotTokenAtCursor(null, undefined, undefined, 'A'), {
    text: plain,
    caret: plain.length,
    changed: true,
  });
  assert.deepEqual(insertSlotTokenAtCursor(undefined, 0, 0, 'A'), {
    text: plain,
    caret: plain.length,
    changed: true,
  });

  const numeric = slotToken('数');
  assert.deepEqual(insertSlotTokenAtCursor(12345, 1, 3, '数'), {
    text: `1${numeric}45`,
    caret: 1 + numeric.length,
    changed: true,
  });

  const spaced = slotToken(' 空格 名 ');
  assert.deepEqual(insertSlotTokenAtCursor('ab', 1, 1, ' 空格 名 '), {
    text: `a${spaced}b`,
    caret: 1 + spaced.length,
    changed: true,
  });

  assert.equal(insertSlotTokenAtCursor('', 0, 0, 0).text, slotToken('0'));
  assert.equal(insertSlotTokenAtCursor('', 0, 0, '$&').text, slotToken('$&'));
  assert.equal(insertSlotTokenAtCursor('', 0, 0, null).text, slotToken('null'));
});

test('extractSlotTokens: 空模板与非字符串输入返回空数组', () => {
  for (const template of ['', null, undefined, 123]) {
    assert.deepEqual(extractSlotTokens(template), []);
  }
});

test('extractSlotTokens: 支持空白变体，去重并保留首次出现顺序', () => {
  const template = '{{slot:甲}} {{ slot : 乙 }} {{slot:\t丙\n}} {{slot:甲}} {{slot:乙}} {{  slot  :  丁  }}';
  assert.deepEqual(extractSlotTokens(template), ['甲', '乙', '丙', '丁']);
  assert.deepEqual(extractSlotTokens('{{slot:B}}{{slot:A}}{{slot:B}}{{slot:C}}{{slot:A}}'), ['B', 'A', 'C']);
  assert.deepEqual(
    extractSlotTokens('{{slot:A B}}{{slot: A B }}{{ slot :  A   B  }}'),
    ['A B', 'A   B'],
  );
});

test('extractSlotTokens: 忽略空槽位名和破损占位符', () => {
  const template = '{{slot:}}{{slot:   }}{{ slot : }}{{slot}}\n{{slot:未闭合{{slot:好}} {{slot:尾}}';
  assert.deepEqual(extractSlotTokens(template), ['好', '尾']);
});

test('validateTemplateSlots: 有效与缺失混合，支持数组与 Set，均按首次出现顺序', () => {
  const template = '{{slot:天气}}{{slot:动作}}{{slot:缺失甲}}{{ slot : 天气 }}{{slot:缺失乙}}{{slot:缺失甲}}{{slot:动作}}';
  const expected = {
    total: 4,
    valid: 2,
    orphanNames: ['缺失甲', '缺失乙'],
    validNames: ['天气', '动作'],
    ok: false,
  };
  for (const tables of [['天气', '动作', '未引用表'], new Set(['天气', '动作', '未引用表'])]) {
    assert.deepEqual(validateTemplateSlots(template, tables), expected);
  }
});

test('validateTemplateSlots: 全部有效、全部缺失、零引用与单一缺失', () => {
  assert.deepEqual(validateTemplateSlots('{{slot:甲}}{{slot:乙}}{{slot:甲}}', ['甲', '乙', '丙']), {
    total: 2,
    valid: 2,
    orphanNames: [],
    validNames: ['甲', '乙'],
    ok: true,
  });
  assert.deepEqual(validateTemplateSlots('{{slot:甲}}{{slot:乙}}{{slot:乙}}', new Set(['丙'])), {
    total: 2,
    valid: 0,
    orphanNames: ['甲', '乙'],
    validNames: [],
    ok: false,
  });
  assert.deepEqual(validateTemplateSlots('普通文本，没有槽位', ['甲', '乙']), {
    total: 0,
    valid: 0,
    orphanNames: [],
    validNames: [],
    ok: true,
  });
  assert.deepEqual(validateTemplateSlots('{{slot:甲}}{{slot:乙}}', new Set(['甲'])), {
    total: 2,
    valid: 1,
    orphanNames: ['乙'],
    validNames: ['甲'],
    ok: false,
  });
});

test('validateTemplateSlots: 缺省或非法词表集合视为无可用词表', () => {
  const expected = {
    total: 1,
    valid: 0,
    orphanNames: ['甲'],
    validNames: [],
    ok: false,
  };
  for (const tables of [undefined, null, [], '甲', {}]) {
    assert.deepEqual(validateTemplateSlots('{{slot:甲}}', tables), expected);
  }
});

test('formatSlotValidationMessage: 成功、零引用与缺失（去重）文案', () => {
  assert.equal(
    formatSlotValidationMessage(validateTemplateSlots('{{slot:甲}}{{slot:乙}}{{slot:甲}}', ['甲', '乙'])),
    '✓ 已引用 2 个有效词表',
  );
  assert.equal(
    formatSlotValidationMessage(validateTemplateSlots('无槽位', [])),
    '✓ 已引用 0 个有效词表',
  );
  assert.equal(
    formatSlotValidationMessage(validateTemplateSlots('{{slot:甲}}{{slot:缺一}}{{slot:缺二}}{{slot:缺一}}', ['甲'])),
    '⚠ 未找到词表：缺一、缺二',
  );
  assert.equal(formatSlotValidationMessage(), '⚠ 未找到词表：');
});

test('rankSlotTables: 未启用独处排序时保持原序，soloSafe 照常标记，推荐全为 false', () => {
  const tables = buildTables();
  const snapshot = structuredClone(tables);
  const ranked = rankSlotTables(tables);

  assert.deepEqual(ranked.map((table) => table.name), ['甲', '乙', '丙', '丁', '戊']);
  assert.deepEqual(ranked.map((table) => [table.name, table.soloSafe, table.recommended]), [
    ['甲', false, false],
    ['乙', true, false],
    ['丙', true, false],
    ['丁', true, false],
    ['戊', false, false],
  ]);
  assert.notEqual(ranked, tables);
  assert.deepEqual(tables, snapshot);
  ranked.forEach((table, index) => {
    assert.equal(tables.includes(table), false);
    assert.equal(table.words, tables[index].words);
  });
  for (const table of tables) {
    assert.equal(Object.hasOwn(table, 'soloSafe'), false);
    assert.equal(Object.hasOwn(table, 'recommended'), false);
  }
});

test('rankSlotTables: allowSolo 为 true 时独处安全表稳定前置，recommended 跟随 soloSafe', () => {
  const tables = buildTables();
  const snapshot = structuredClone(tables);
  const ranked = rankSlotTables(tables, { allowSolo: true });

  assert.deepEqual(ranked.map((table) => table.name), ['乙', '丙', '丁', '甲', '戊']);
  assert.deepEqual(ranked.map((table) => table.id), ['b', 'c', 'd', 'a', 'e']);
  assert.deepEqual(ranked.map((table) => table.source), ['pack', 'pack', 'official', 'official', 'pack']);
  assert.deepEqual(ranked.map((table) => table.soloSafe), [true, true, true, false, false]);
  assert.deepEqual(ranked.map((table) => table.recommended), [true, true, true, false, false]);
  assert.equal(ranked[0].words, tables[1].words);
  assert.equal(ranked[0].words[0], '乙一');
  assert.notEqual(ranked, tables);
  assert.deepEqual(tables, snapshot);
  for (const table of ranked) {
    assert.equal(tables.includes(table), false);
  }
});

test('rankSlotTables: allowSolo 仅在严格等于 true 时启用', () => {
  const tables = buildTables();
  const snapshot = structuredClone(tables);
  for (const options of [undefined, {}, { allowSolo: false }, { allowSolo: 1 }, { allowSolo: 'true' }, null]) {
    const ranked = rankSlotTables(tables, options);
    assert.deepEqual(ranked.map((table) => table.name), ['甲', '乙', '丙', '丁', '戊']);
    assert.deepEqual(ranked.map((table) => table.recommended), [false, false, false, false, false]);
    assert.deepEqual(tables, snapshot);
  }
});

test('rankSlotTables: 忽略 null/基本值/函数/数组，接受纯对象并识别 solo_ok 标志', () => {
  const plain = { name: '纯对象', words: ['词'] };
  const flagged = { name: '下划线', solo_ok: true, words: ['词2'] };
  const flaggedFalse = { name: '假标记', allowSolo: false, soloOk: false, solo_ok: false, audience: 'need_group' };
  const inputs = [null, undefined, '表名', 7, true, () => {}, [{ name: '数组内表' }], plain, flagged, flaggedFalse];

  const ranked = rankSlotTables(inputs, { allowSolo: true });
  assert.deepEqual(ranked.map((table) => table.name), ['下划线', '纯对象', '假标记']);
  assert.deepEqual(ranked.map((table) => table.soloSafe), [true, false, false]);
  assert.deepEqual(ranked.map((table) => table.recommended), [true, false, false]);
  assert.equal(ranked[0].solo_ok, true);
  assert.equal(Object.hasOwn(plain, 'soloSafe'), false);
  assert.equal(Object.hasOwn(plain, 'recommended'), false);
  assert.equal(inputs.length, 10);
});

test('rankSlotTables: 非数组输入返回空数组，旧的 soloSafe/recommended 标记会被覆盖', () => {
  for (const input of [null, undefined, {}, '表']) {
    assert.deepEqual(rankSlotTables(input, { allowSolo: true }), []);
  }

  const table = { name: '旧标记', allowSolo: true, soloSafe: false, recommended: false };
  assert.deepEqual(rankSlotTables([table]), [
    { name: '旧标记', allowSolo: true, soloSafe: true, recommended: false },
  ]);
  assert.deepEqual(rankSlotTables([table], { allowSolo: true }), [
    { name: '旧标记', allowSolo: true, soloSafe: true, recommended: true },
  ]);
  assert.equal(table.soloSafe, false);
  assert.equal(table.recommended, false);
});

test('FORESHADOW_BRANCH_LABELS: 正负标签精确且整棵树被冻结', () => {
  assert.deepEqual(FORESHADOW_BRANCH_LABELS, { positive: POSITIVE, negative: NEGATIVE });
  assert.equal(Object.isFrozen(FORESHADOW_BRANCH_LABELS), true);
  assert.equal(Object.isFrozen(FORESHADOW_BRANCH_LABELS.positive), true);
  assert.equal(Object.isFrozen(FORESHADOW_BRANCH_LABELS.negative), true);
  assert.throws(() => { FORESHADOW_BRANCH_LABELS.positive.warm = '被改'; }, TypeError);
  assert.throws(() => { FORESHADOW_BRANCH_LABELS.extra = {}; }, TypeError);
});

test('foreshadowingBranchLabels: 三种极性返回准确且互不共享可变引用', () => {
  assert.deepEqual(foreshadowingBranchLabels('positive'), POSITIVE);
  assert.deepEqual(foreshadowingBranchLabels('negative'), NEGATIVE);
  assert.deepEqual(foreshadowingBranchLabels('*'), { ...POSITIVE, ...NEGATIVE });
  assert.deepEqual(Object.keys(foreshadowingBranchLabels('*')), [
    'warm', 'comedic', 'suspense', 'ferment', 'stalemate', 'erupt',
  ]);

  const positive = foreshadowingBranchLabels('positive');
  const negative = foreshadowingBranchLabels('negative');
  const wildcard = foreshadowingBranchLabels('*');
  assert.notEqual(positive, FORESHADOW_BRANCH_LABELS.positive);
  assert.notEqual(negative, FORESHADOW_BRANCH_LABELS.negative);
  positive.warm = '被改';
  negative.erupt = '被改';
  wildcard.suspense = '被改';
  wildcard.ferment = '被改';
  assert.deepEqual(FORESHADOW_BRANCH_LABELS.positive, POSITIVE);
  assert.deepEqual(FORESHADOW_BRANCH_LABELS.negative, NEGATIVE);
  assert.equal(foreshadowingBranchLabels('positive').warm, '温情顺滑');
  assert.equal(foreshadowingBranchLabels('negative').erupt, '正面引爆回收');
  assert.equal(foreshadowingBranchLabels('*').suspense, '轻悬念暗流');
  assert.equal(foreshadowingBranchLabels('*').ferment, '暗涌发酵回收');
});

test('foreshadowingBranchLabels: 未知极性回退到 * 六键合集', () => {
  for (const polarity of [undefined, null, '', 'unknown']) {
    assert.deepEqual(foreshadowingBranchLabels(polarity), { ...POSITIVE, ...NEGATIVE });
  }
});

test('foreshadowingBranchSpec: 正向/负向各一组三字段，* 合并两组', () => {
  const positiveFields = [
    { name: 'warm', label: '温情顺滑' },
    { name: 'comedic', label: '滑稽乌龙' },
    { name: 'suspense', label: '轻悬念暗流' },
  ];
  const negativeFields = [
    { name: 'ferment', label: '暗涌发酵回收' },
    { name: 'stalemate', label: '露馅僵局回收' },
    { name: 'erupt', label: '正面引爆回收' },
  ];

  assert.deepEqual(foreshadowingBranchSpec('positive'), {
    polarity: 'positive',
    groups: [{ polarity: 'positive', fields: positiveFields }],
  });
  assert.deepEqual(foreshadowingBranchSpec('negative'), {
    polarity: 'negative',
    groups: [{ polarity: 'negative', fields: negativeFields }],
  });
  assert.deepEqual(foreshadowingBranchSpec('*'), {
    polarity: '*',
    groups: [
      { polarity: 'positive', fields: positiveFields },
      { polarity: 'negative', fields: negativeFields },
    ],
  });
});

test('foreshadowingBranchSpec: 未知极性规范化为 *，返回值可独立修改', () => {
  const fallback = foreshadowingBranchSpec();
  assert.equal(fallback.polarity, '*');
  assert.deepEqual(fallback.groups.map((group) => group.polarity), ['positive', 'negative']);
  assert.deepEqual(fallback, foreshadowingBranchSpec('bogus'));

  const custom = foreshadowingBranchSpec('positive');
  custom.groups[0].fields[0].label = '被改';
  assert.equal(foreshadowingBranchSpec('positive').groups[0].fields[0].label, '温情顺滑');
  assert.equal(FORESHADOW_BRANCH_LABELS.positive.warm, '温情顺滑');
});

test('rankSlotTables honors explicit soloSafe and keeps stable order', () => {
  const explicit = { name: '显式单人安全', words: ['甲'], soloSafe: true };
  const groupOnly = { name: '仅多人', words: ['乙'], allowSolo: false };
  const fallback = { name: '旧标记', words: ['丙'], allowSolo: true };
  const ranked = rankSlotTables([groupOnly, explicit, fallback], { allowSolo: true });
  assert.deepEqual(ranked.map((t) => t.name), ['显式单人安全', '旧标记', '仅多人']);
  assert.equal(ranked[0].soloSafe, true);
  assert.equal(ranked[0].recommended, true);
  assert.equal(ranked[2].recommended, false);
  assert.equal('soloSafe' in groupOnly, false, '不得回写原始词表');
});
