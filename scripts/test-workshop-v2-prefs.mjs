/**
 * 工坊 2.0 UI 偏好模块（src/ui/workshopV2Prefs.js）回归测试。
 * 仅使用内存假存储，不读写真实 localStorage / 任何设置文件。
 * 运行：node scripts/test-workshop-v2-prefs.mjs
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
  WORKSHOP_UI_PREFS_KEY,
  DEFAULT_WORKSHOP_UI_PREFS,
  normalizeWorkshopPrefs,
  loadWorkshopPrefs,
  saveWorkshopPrefs,
  updateWorkshopPrefs,
} from '../src/ui/workshopV2Prefs.js';

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  PASS  ${name}`);
  } catch (err) {
    results.push({ name, ok: false, err });
    console.log(`  FAIL  ${name}\n${err?.stack || err}`);
  }
}

/** 期望的默认偏好（新对象，方便 deepEqual）。 */
function defaultPrefs() {
  return { view: 'list', railExpanded: false, scope: 'category', groups: {} };
}

/** 内存假存储：只实现 getItem/setItem，记录写入。 */
function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  const writes = [];
  return {
    map,
    writes,
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      writes.push({ key, value });
      map.set(key, String(value));
    },
  };
}

/** 临时替换 globalThis.localStorage 的描述符，结束后原样恢复。 */
function withGlobalLocalStorage(descriptor, fn) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, ...descriptor });
  try {
    return fn();
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  }
}

// ============================================================================
// 常量与默认值
// ============================================================================

await check('导出常量：key 正确、默认值冻结且为默认 list', () => {
  assert.equal(WORKSHOP_UI_PREFS_KEY, 'fw_ws_ui_prefs_v2');
  assert.deepEqual(DEFAULT_WORKSHOP_UI_PREFS, defaultPrefs());
  assert.equal(Object.isFrozen(DEFAULT_WORKSHOP_UI_PREFS), true);
  assert.equal(Object.isFrozen(DEFAULT_WORKSHOP_UI_PREFS.groups), true);
  assert.deepEqual(Object.keys(DEFAULT_WORKSHOP_UI_PREFS).sort(), ['groups', 'railExpanded', 'scope', 'view']);
  for (const name of ['normalizeWorkshopPrefs', 'loadWorkshopPrefs', 'saveWorkshopPrefs', 'updateWorkshopPrefs']) {
    assert.equal(typeof globalThis[name], 'undefined'); // 仅具名导出，不污染全局
  }
});

// ============================================================================
// normalizeWorkshopPrefs
// ============================================================================

await check('normalize：非对象 / 损坏值全部回退默认 list', () => {
  for (const raw of [undefined, null, 0, 1, NaN, '', 'list', '{"view":"grid"}', true, false, [], ['grid'], () => {}, Symbol('x')]) {
    assert.deepEqual(normalizeWorkshopPrefs(raw), defaultPrefs());
  }
});

await check('normalize：view 仅允许 list|grid，可正常切换', () => {
  assert.equal(normalizeWorkshopPrefs({ view: 'list' }).view, 'list');
  assert.equal(normalizeWorkshopPrefs({ view: 'grid' }).view, 'grid');
  for (const view of ['table', 'GRID', 'Grid', ' grid', '', 1, true, null, {}, ['grid']]) {
    assert.equal(normalizeWorkshopPrefs({ view }).view, 'list', `非法 view=${String(view)} 应回退 list`);
  }
});

await check('normalize：railExpanded 严格布尔', () => {
  assert.equal(normalizeWorkshopPrefs({ railExpanded: true }).railExpanded, true);
  assert.equal(normalizeWorkshopPrefs({ railExpanded: false }).railExpanded, false);
  for (const railExpanded of ['true', 'false', 1, 0, null, undefined, {}, []]) {
    assert.equal(normalizeWorkshopPrefs({ railExpanded }).railExpanded, false, `非法 railExpanded=${String(railExpanded)} 应回退 false`);
  }
});

await check('normalize：scope 仅允许 category|all', () => {
  assert.equal(normalizeWorkshopPrefs({ scope: 'category' }).scope, 'category');
  assert.equal(normalizeWorkshopPrefs({ scope: 'all' }).scope, 'all');
  for (const scope of ['ALL', 'all ', 'global', '', 1, true, null, {}, []]) {
    assert.equal(normalizeWorkshopPrefs({ scope }).scope, 'category', `非法 scope=${String(scope)} 应回退 category`);
  }
});

await check('normalize：字段级回退，未知字段丢弃', () => {
  const out = normalizeWorkshopPrefs({ view: 'grid', railExpanded: 'yes', scope: 'all', extra: 1, settings: { a: 1 } });
  assert.deepEqual(out, { view: 'grid', railExpanded: false, scope: 'all', groups: {} });
  assert.deepEqual(Object.keys(out).sort(), ['groups', 'railExpanded', 'scope', 'view']);
});

await check('normalize：groups 只保留字符串键 + 布尔值，且拷贝为新对象', () => {
  const rawGroups = { a: true, b: false, c: 'true', d: 1, e: 0, f: null, g: undefined, h: {}, i: [] };
  const raw = { view: 'grid', groups: rawGroups };
  const out = normalizeWorkshopPrefs(raw);
  assert.deepEqual(out.groups, { a: true, b: false });
  assert.notEqual(out.groups, rawGroups);
  assert.equal(Object.keys(out.groups).every((k) => typeof k === 'string'), true);
  // 不修改入参，且两次规范化互不共享
  assert.equal('c' in rawGroups, true);
  assert.notEqual(normalizeWorkshopPrefs(raw).groups, out.groups);
  // groups 非对象 / 数组回退空映射
  for (const groups of [undefined, null, 'a', 1, true, ['a'], [true]]) {
    assert.deepEqual(normalizeWorkshopPrefs({ groups }).groups, {});
  }
});

await check('normalize：__proto__ 键作为普通分组状态，不污染原型', () => {
  const raw = JSON.parse('{"groups":{"__proto__":true,"constructor":false,"ok":true}}');
  const out = normalizeWorkshopPrefs(raw);
  assert.equal(Object.getPrototypeOf(out.groups), Object.prototype);
  assert.equal(Object.prototype.hasOwnProperty.call(out.groups, '__proto__'), true);
  assert.equal(out.groups['__proto__'], true);
  assert.equal(out.groups.constructor, false);
  assert.equal(out.groups.ok, true);
  assert.equal({}.polluted, undefined);
});

await check('normalize：字段读取抛错时回退默认，不 throw', () => {
  const hostile = { get view() { throw new Error('boom'); } };
  assert.deepEqual(normalizeWorkshopPrefs(hostile), defaultPrefs());
  const hostileGroups = { groups: { get a() { throw new Error('boom'); } } };
  assert.deepEqual(normalizeWorkshopPrefs(hostileGroups), defaultPrefs());
});

// ============================================================================
// loadWorkshopPrefs
// ============================================================================

await check('load：无存储 / 缺失 key / 非字符串返回默认 list', () => {
  const empty = createMemoryStorage();
  assert.deepEqual(loadWorkshopPrefs(empty), defaultPrefs());
  assert.deepEqual(loadWorkshopPrefs(null), defaultPrefs());
  assert.deepEqual(loadWorkshopPrefs({}), defaultPrefs());
  const weird = { getItem: () => ({ view: 'grid' }) };
  assert.deepEqual(loadWorkshopPrefs(weird), defaultPrefs());
});

await check('load：损坏 JSON / 非对象 JSON / 空串回退默认', () => {
  for (const text of ['{broken', '', 'null', '[]', '"grid"', '42', 'true', '{"view":']) {
    const storage = createMemoryStorage({ [WORKSHOP_UI_PREFS_KEY]: text });
    assert.deepEqual(loadWorkshopPrefs(storage), defaultPrefs(), `非法存储文本 ${JSON.stringify(text)} 应回退默认`);
  }
});

await check('load：返回规范化后的新对象（每次都是新引用，互不影响）', () => {
  const storage = createMemoryStorage({
    [WORKSHOP_UI_PREFS_KEY]: JSON.stringify({ view: 'grid', railExpanded: true, scope: 'all', groups: { a: true, bad: 1 }, extra: 'x' }),
  });
  const first = loadWorkshopPrefs(storage);
  assert.deepEqual(first, { view: 'grid', railExpanded: true, scope: 'all', groups: { a: true } });
  first.groups.a = false;
  first.extra = 'mutated';
  const second = loadWorkshopPrefs(storage);
  assert.deepEqual(second, { view: 'grid', railExpanded: true, scope: 'all', groups: { a: true } });
  assert.notEqual(first, second);
  assert.notEqual(first.groups, second.groups);
  assert.deepEqual(DEFAULT_WORKSHOP_UI_PREFS, defaultPrefs());
});

await check('load：storage.getItem 抛错时回退默认且不 throw', () => {
  const throwing = { getItem() { throw new Error('SecurityError'); } };
  assert.deepEqual(loadWorkshopPrefs(throwing), defaultPrefs());
});

// ============================================================================
// saveWorkshopPrefs
// ============================================================================

await check('save：normalize 后写入唯一 key，成功返回 true', () => {
  const storage = createMemoryStorage();
  const ok = saveWorkshopPrefs({ view: 'grid', railExpanded: 'yes', scope: 'all', groups: { a: true, b: 'no' }, extra: 1 }, storage);
  assert.equal(ok, true);
  assert.equal(storage.writes.length, 1);
  assert.equal(storage.writes[0].key, 'fw_ws_ui_prefs_v2');
  assert.equal(storage.writes[0].key, WORKSHOP_UI_PREFS_KEY);
  assert.deepEqual(JSON.parse(storage.writes[0].value), { view: 'grid', railExpanded: false, scope: 'all', groups: { a: true } });
});

await check('save：非法入参也写入规范化默认值', () => {
  const storage = createMemoryStorage();
  assert.equal(saveWorkshopPrefs(null, storage), true);
  assert.deepEqual(JSON.parse(storage.map.get(WORKSHOP_UI_PREFS_KEY)), defaultPrefs());
});

await check('save：无存储 / setItem 抛错返回 false 且不 throw', () => {
  assert.equal(saveWorkshopPrefs(defaultPrefs(), null), false);
  assert.equal(saveWorkshopPrefs(defaultPrefs(), {}), false);
  const throwing = { setItem() { throw new Error('QuotaExceededError'); } };
  assert.equal(saveWorkshopPrefs({ view: 'grid' }, throwing), false);
});

// ============================================================================
// 持久化往返：list/grid 切换、railExpanded/scope、groups 合并
// ============================================================================

await check('持久化：默认 list → grid → list 切换往返', () => {
  const storage = createMemoryStorage();
  assert.equal(loadWorkshopPrefs(storage).view, 'list');
  const grid = updateWorkshopPrefs({ view: 'grid' }, storage);
  assert.deepEqual(grid, { view: 'grid', railExpanded: false, scope: 'category', groups: {} });
  assert.equal(loadWorkshopPrefs(storage).view, 'grid');
  const list = updateWorkshopPrefs({ view: 'list' }, storage);
  assert.equal(list.view, 'list');
  assert.equal(loadWorkshopPrefs(storage).view, 'list');
  // 仅保存 view 时其它字段保持默认
  saveWorkshopPrefs({ view: 'grid' }, storage);
  assert.deepEqual(loadWorkshopPrefs(storage), { view: 'grid', railExpanded: false, scope: 'category', groups: {} });
});

await check('持久化：railExpanded 与 scope 往返', () => {
  const storage = createMemoryStorage();
  const next = updateWorkshopPrefs({ railExpanded: true, scope: 'all' }, storage);
  assert.equal(next.railExpanded, true);
  assert.equal(next.scope, 'all');
  const loaded = loadWorkshopPrefs(storage);
  assert.equal(loaded.railExpanded, true);
  assert.equal(loaded.scope, 'all');
  assert.equal(loaded.view, 'list');
  updateWorkshopPrefs({ railExpanded: false, scope: 'category' }, storage);
  const back = loadWorkshopPrefs(storage);
  assert.equal(back.railExpanded, false);
  assert.equal(back.scope, 'category');
  // 非布尔 / 非法枚举的 patch 不改变当前有效值
  updateWorkshopPrefs({ railExpanded: true, scope: 'all' }, storage);
  updateWorkshopPrefs({ railExpanded: 'false', scope: 'nope' }, storage);
  const kept = loadWorkshopPrefs(storage);
  assert.equal(kept.railExpanded, true);
  assert.equal(kept.scope, 'all');
});

await check('update：groups 按键合并而非覆盖整个映射，后续更新保留旧键', () => {
  const storage = createMemoryStorage();
  updateWorkshopPrefs({ groups: { a: true, b: false } }, storage);
  assert.deepEqual(loadWorkshopPrefs(storage).groups, { a: true, b: false });
  updateWorkshopPrefs({ groups: { c: true, a: false } }, storage);
  assert.deepEqual(loadWorkshopPrefs(storage).groups, { a: false, b: false, c: true });
  // 同一次 update 里既换 view 又合并 groups
  const merged = updateWorkshopPrefs({ view: 'grid', groups: { b: true } }, storage);
  assert.deepEqual(merged, { view: 'grid', railExpanded: false, scope: 'category', groups: { a: false, b: true, c: true } });
  assert.deepEqual(loadWorkshopPrefs(storage), merged);
  // 不影响保存前的 groups 入参对象
  const patchGroups = { d: true };
  updateWorkshopPrefs({ groups: patchGroups }, storage);
  assert.deepEqual(patchGroups, { d: true });
});

await check('update：groups 中非法值/非对象不覆盖、不清除已有合法状态', () => {
  const storage = createMemoryStorage();
  updateWorkshopPrefs({ groups: { a: true, b: false } }, storage);
  updateWorkshopPrefs({ groups: { a: 'no', b: 1, c: null } }, storage);
  assert.deepEqual(loadWorkshopPrefs(storage).groups, { a: true, b: false });
  for (const groups of [null, undefined, 'x', 1, true, ['a'], [{ a: true }]]) {
    updateWorkshopPrefs({ groups }, storage);
    assert.deepEqual(loadWorkshopPrefs(storage).groups, { a: true, b: false }, `非法 groups=${String(groups)} 不应清除旧状态`);
  }
});

await check('update：非对象 patch 不修改存储、不 throw，返回当前规范化结果', () => {
  const storage = createMemoryStorage();
  updateWorkshopPrefs({ view: 'grid', groups: { a: true } }, storage);
  const before = storage.writes.length;
  for (const patch of [null, undefined, 'grid', 1, [], ['grid']]) {
    const out = updateWorkshopPrefs(patch, storage);
    assert.deepEqual(out, { view: 'grid', railExpanded: false, scope: 'category', groups: { a: true } });
  }
  assert.equal(storage.writes.length, before);
});

await check('update：存储里是损坏 JSON 时以默认值为底合并并写回合法 JSON', () => {
  const storage = createMemoryStorage({ [WORKSHOP_UI_PREFS_KEY]: '{broken' });
  const out = updateWorkshopPrefs({ view: 'grid', groups: { a: true } }, storage);
  assert.deepEqual(out, { view: 'grid', railExpanded: false, scope: 'category', groups: { a: true } });
  assert.deepEqual(JSON.parse(storage.map.get(WORKSHOP_UI_PREFS_KEY)), out);
  assert.deepEqual(loadWorkshopPrefs(storage), out);
});

await check('异常安全：storage 读写均抛错时 load 回退、save 为 false、update 返回合并结果', () => {
  const throwing = {
    getItem() { throw new Error('read denied'); },
    setItem() { throw new Error('write denied'); },
  };
  assert.deepEqual(loadWorkshopPrefs(throwing), defaultPrefs());
  assert.equal(saveWorkshopPrefs({ view: 'grid' }, throwing), false);
  let out;
  assert.doesNotThrow(() => { out = updateWorkshopPrefs({ view: 'grid', railExpanded: true }, throwing); });
  assert.deepEqual(out, { view: 'grid', railExpanded: true, scope: 'category', groups: {} });
});

// ============================================================================
// 默认存储：globalThis.localStorage
// ============================================================================

await check('默认存储：未传 storage 时读写 globalThis.localStorage', () => {
  const fake = createMemoryStorage();
  withGlobalLocalStorage({ value: fake, writable: true }, () => {
    assert.deepEqual(loadWorkshopPrefs(), defaultPrefs());
    assert.equal(saveWorkshopPrefs({ view: 'grid', railExpanded: true, groups: { a: true } }), true);
    assert.equal(fake.writes.length, 1);
    assert.equal(fake.writes[0].key, WORKSHOP_UI_PREFS_KEY);
    assert.deepEqual(loadWorkshopPrefs(), { view: 'grid', railExpanded: true, scope: 'category', groups: { a: true } });
    const updated = updateWorkshopPrefs({ scope: 'all', groups: { b: false } });
    assert.equal(updated.groups.a, true);
    assert.equal(updated.groups.b, false);
    assert.deepEqual(loadWorkshopPrefs(), { view: 'grid', railExpanded: true, scope: 'all', groups: { a: true, b: false } });
    assert.equal(fake.writes.every((w) => w.key === WORKSHOP_UI_PREFS_KEY), true);
  });
});

await check('默认存储：访问 localStorage 被禁（getter 抛错）时回退默认、保存返回 false', () => {
  withGlobalLocalStorage({ get() { throw new Error('SecurityError'); } }, () => {
    assert.deepEqual(loadWorkshopPrefs(), defaultPrefs());
    assert.equal(saveWorkshopPrefs({ view: 'grid' }), false);
    assert.deepEqual(updateWorkshopPrefs({ view: 'grid' }), { view: 'grid', railExpanded: false, scope: 'category', groups: {} });
  });
});

// ============================================================================
// 静态断言：无设置文件依赖、key 写入仅经 localStorage
// ============================================================================

await check('静态：模块源码不出现 settings.json，无外部依赖，不使用其它存储/写 key 通道', async () => {
  const source = await readFile(new URL('../src/ui/workshopV2Prefs.js', import.meta.url), 'utf8');
  assert.equal(source.includes('settings.json'), false, '模块不得引用 settings.json');
  assert.equal(/\bimport\s/.test(source), false, '模块应为零依赖 ESM，不导入任何外部模块');
  assert.equal(/\brequire\s*\(/.test(source), false, '模块不应使用 require');
  // 去掉注释后只看可执行代码
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  for (const forbidden of ['document.cookie', 'sessionStorage', 'indexedDB', 'XMLHttpRequest', 'fetch(', 'navigator.sendBeacon', 'window.name']) {
    assert.equal(code.includes(forbidden), false, `不应出现 ${forbidden}`);
  }
  assert.equal(code.includes('settings.json'), false);
  // 唯一的 setItem 调用：store.setItem(WORKSHOP_UI_PREFS_KEY, JSON.stringify(normalized))
  const setCalls = code.match(/\.setItem\(/g) || [];
  assert.equal(setCalls.length, 1, '只允许一处 setItem 写入');
  assert.match(code, /store\.setItem\(\s*WORKSHOP_UI_PREFS_KEY\s*,\s*JSON\.stringify\(normalized\)\s*\)/);
  const getCalls = code.match(/\.getItem\(/g) || [];
  assert.equal(getCalls.length, 1, '只允许一处 getItem 读取');
  assert.match(code, /store\.getItem\(\s*WORKSHOP_UI_PREFS_KEY\s*\)/);
  // 默认存储来源只能是 globalThis.localStorage
  assert.match(code, /globalThis\.localStorage/);
  assert.equal(/localStorage\s*[.\[]/.test(code.replace(/globalThis\.localStorage/g, '')), false, '除 globalThis.localStorage 外不得直接访问其它 localStorage 通道');
  // key 常量字面量仅出现一次（作为导出常量），其余读写都复用该常量
  const keyLiterals = source.match(/['"]fw_ws_ui_prefs_v2['"]/g) || [];
  assert.equal(keyLiterals.length, 1, 'key 字面量只能出现在 WORKSHOP_UI_PREFS_KEY 定义处');
});

// ============================================================================
// 汇总
// ============================================================================
const failed = results.filter((r) => !r.ok);
console.log(`\nWorkshop V2 prefs tests: ${results.length - failed.length}/${results.length} passed`);
if (failed.length > 0) {
  console.error('Failed:');
  for (const f of failed) console.error(` - ${f.name}`);
  process.exitCode = 1;
}
