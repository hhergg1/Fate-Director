/**
 * 工坊（Workshop）编辑器共享槽位辅助函数。
 *
 * 纯函数、纯 ES 模块：不依赖任何浏览器全局对象或存储，
 * 方便表单与 node:test 回归测试共同复用。
 */

const POSITIVE_BRANCH_LABELS = Object.freeze({
  warm: '温情顺滑',
  comedic: '滑稽乌龙',
  suspense: '轻悬念暗流',
});

const NEGATIVE_BRANCH_LABELS = Object.freeze({
  ferment: '暗涌发酵回收',
  stalemate: '露馅僵局回收',
  erupt: '正面引爆回收',
});

/** 伏笔分支键 → 表单展示文案。 */
export const FORESHADOW_BRANCH_LABELS = Object.freeze({
  positive: POSITIVE_BRANCH_LABELS,
  negative: NEGATIVE_BRANCH_LABELS,
});

function normalizePolarity(polarity) {
  return polarity === 'positive' || polarity === 'negative' ? polarity : '*';
}

/**
 * 返回指定极性的伏笔分支标签副本。
 * 正向/负向各返回三键；'*' 与未知极性返回正负六键合集。
 *
 * @param {'positive'|'negative'|'*'} [polarity]
 * @returns {Record<string, string>}
 */
export function foreshadowingBranchLabels(polarity) {
  const normalized = normalizePolarity(polarity);
  if (normalized === 'positive') return { ...POSITIVE_BRANCH_LABELS };
  if (normalized === 'negative') return { ...NEGATIVE_BRANCH_LABELS };
  return { ...POSITIVE_BRANCH_LABELS, ...NEGATIVE_BRANCH_LABELS };
}

function branchGroup(polarity) {
  return {
    polarity,
    fields: Object.entries(FORESHADOW_BRANCH_LABELS[polarity]).map(([name, label]) => ({ name, label })),
  };
}

/**
 * 伏笔表单的分组描述：正向只有 positive 组，负向只有 negative 组，
 * '*'（以及未知极性）同时包含 positive / negative 两组。
 *
 * @param {'positive'|'negative'|'*'} [polarity]
 * @returns {{ polarity: 'positive'|'negative'|'*', groups: Array<{ polarity: 'positive'|'negative', fields: Array<{ name: string, label: string }> }> }}
 */
export function foreshadowingBranchSpec(polarity) {
  const normalized = normalizePolarity(polarity);
  const groups = normalized === 'positive'
    ? [branchGroup('positive')]
    : normalized === 'negative'
      ? [branchGroup('negative')]
      : [branchGroup('positive'), branchGroup('negative')];
  return { polarity: normalized, groups };
}

/**
 * 在文本光标/选区处插入槽位占位符。
 * - start/end 必须是有限数字，否则把 token 追加到文本末尾；
 * - 有限数字截断为整数并夹到 [0, len]；end < start 时按折叠选区处理（end = start）；
 * - 插入替换选区后 caret 位于 token 末尾；即使替换后文本与原文相同，changed 也为 true。
 *
 * @param {*} text
 * @param {number} start
 * @param {number} end
 * @param {*} slotName
 * @returns {{ text: string, caret: number, changed: boolean }}
 */
export function insertSlotTokenAtCursor(text, start, end, slotName) {
  const source = String(text ?? '');
  const token = `{{slot:${String(slotName)}}}`;
  const len = source.length;
  const isPosition = (value) => typeof value === 'number' && Number.isFinite(value);

  if (!isPosition(start) || !isPosition(end)) {
    const next = source + token;
    return { text: next, caret: next.length, changed: true };
  }

  const clamp = (value) => Math.min(len, Math.max(0, Math.trunc(value)));
  const from = clamp(start);
  const to = Math.max(from, clamp(end));
  const next = source.slice(0, from) + token + source.slice(to);
  return { text: next, caret: from + token.length, changed: true };
}

/**
 * 提取模板里的槽位名（去重，按首次出现顺序）。
 * 支持 `{{ slot : 名称 }}` 及名称两侧空白；名称内部空白保留，空名称忽略。
 * 与引擎精确匹配不同，提取时会把 `{{ slot : 名称 }}` 规范化为 `名称`。
 *
 * @param {*} template
 * @returns {string[]}
 */
export function extractSlotTokens(template) {
  const source = String(template ?? '');
  const pattern = /\{\{\s*slot\s*:\s*([^{}]+?)\s*\}\}/g;
  const names = [];
  const seen = new Set();
  let match;
  while ((match = pattern.exec(source)) !== null) {
    const name = match[1].trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

function availableNameSet(tableNames) {
  const source = tableNames instanceof Set
    ? Array.from(tableNames)
    : Array.isArray(tableNames) ? tableNames : [];
  const available = new Set();
  for (const raw of source) {
    if (raw === null || raw === undefined) continue;
    available.add(String(raw));
  }
  return available;
}

/**
 * 校验模板槽位引用，只返回模板中出现的词表名（去重、按首次出现顺序）。
 *
 * @param {*} template
 * @param {string[]|Set<string>} [tableNames]
 * @returns {{ total: number, valid: number, orphanNames: string[], validNames: string[], ok: boolean }}
 */
export function validateTemplateSlots(template, tableNames) {
  const names = extractSlotTokens(template);
  const available = availableNameSet(tableNames);
  const validNames = [];
  const orphanNames = [];
  for (const name of names) {
    if (available.has(name)) validNames.push(name);
    else orphanNames.push(name);
  }
  return {
    total: names.length,
    valid: validNames.length,
    orphanNames,
    validNames,
    ok: orphanNames.length === 0,
  };
}

/**
 * 生成词表推荐顺序（返回新数组，元素为带标记的浅拷贝，原数组/原对象不变）。
 * - 只接受非 null、非数组的对象；其余值跳过；
 * - soloSafe：表自身声明 soloSafe/allowSolo/soloOk/solo_ok 为 true，或 audience === 'solo_ok'；
 * - recommended：仅在 options.allowSolo === true 时等于 soloSafe，否则一律 false；
 * - options.allowSolo === true 时，soloSafe 的表稳定前置；否则保持原顺序。
 *
 * @param {Array<object>} tables
 * @param {{ allowSolo?: boolean }} [options]
 * @returns {Array<object>}
 */
export function rankSlotTables(tables, options = {}) {
  const allowSolo = options?.allowSolo === true;
  const ranked = [];
  for (const table of Array.isArray(tables) ? tables : []) {
    if (table === null || typeof table !== 'object' || Array.isArray(table)) continue;
    const soloSafe = table.soloSafe === true
      || table.allowSolo === true
      || table.soloOk === true
      || table.solo_ok === true
      || table.audience === 'solo_ok';
    ranked.push({ ...table, soloSafe, recommended: allowSolo ? soloSafe : false });
  }
  if (!allowSolo) return ranked;
  return [
    ...ranked.filter((table) => table.soloSafe),
    ...ranked.filter((table) => !table.soloSafe),
  ];
}

/**
 * 把 validateTemplateSlots 的结果转成编辑器提示文案。
 *
 * @param {{ ok?: boolean, valid?: number, orphanNames?: string[] }} [validation]
 * @returns {string}
 */
export function formatSlotValidationMessage(validation) {
  if (validation?.ok === true) {
    const rawValid = Number(validation.valid);
    const valid = Number.isFinite(rawValid) ? rawValid : 0;
    return `✓ 已引用 ${valid} 个有效词表`;
  }
  const orphanNames = Array.isArray(validation?.orphanNames) ? validation.orphanNames : [];
  return `⚠ 未找到词表：${orphanNames.join('、')}`;
}
