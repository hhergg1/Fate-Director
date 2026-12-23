/**
 * v1.2.0 悬浮窗 / 界面形态：Schema、几何钳位、手势判定、小魔棒状态与 fixed 红线。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  createDefaultGlobalSettings,
  enforceUiDisplayInvariants,
  migrateGlobalSettings,
  normalizeFloatingPos,
} from '../src/core/schema.js';
import { ZH_CN } from '../src/core/i18n.js';
import {
  ORB_SIZE,
  SAFE_MARGIN,
  classifyPointerGesture,
  computeDockPosition,
  computeOrbPosition,
  resolveFloatingPosFromPoint,
} from '../src/ui/floatingDock.js';
import { resolveWandEntryStatus } from '../src/ui/wandMenuEntry.js';
import { buildExportFilename, exportEngineConfig, validateAndImportConfig } from '../src/storage.js';

const CSS = readFileSync(new URL('../style.css', import.meta.url), 'utf8');

function cssRule(selector) {
  const start = CSS.indexOf(selector);
  assert.ok(start >= 0, `缺少选择器 ${selector}`);
  const open = CSS.indexOf('{', start);
  const end = CSS.indexOf('}', open);
  assert.ok(open >= 0 && end > open, `选择器 ${selector} 规则不完整`);
  return CSS.slice(open + 1, end);
}

test('F1-1 Schema：新字段默认值向后兼容，wand_only 强制入口，floatingPos 钳位且迁移幂等', () => {
  const defaults = createDefaultGlobalSettings();
  assert.equal(defaults.uiDisplayMode, 'floor');
  assert.equal(defaults.showWandEntry, true);
  assert.deepEqual(defaults.floatingPos, { edge: 'right', yRatio: 0.35, xRatio: 0.72 });
  assert.equal(defaults.mobileFloatTipDismissed, false);

  const migrated = migrateGlobalSettings({
    version: 3,
    uiDisplayMode: 'wand_only',
    showWandEntry: false,
    floatingPos: { edge: 'diagonal', yRatio: 9 },
  });
  assert.equal(migrated.uiDisplayMode, 'wand_only');
  assert.equal(migrated.showWandEntry, true, 'wand_only 必须防自锁');
  assert.deepEqual(migrated.floatingPos, { edge: 'right', yRatio: 0.88, xRatio: 0.72 });

  const again = migrateGlobalSettings(JSON.parse(JSON.stringify(migrated)));
  assert.equal(again.uiDisplayMode, 'wand_only');
  assert.equal(again.showWandEntry, true);
  assert.deepEqual(again.floatingPos, migrated.floatingPos);
});

test('F1-2 normalizeFloatingPos：非法输入安全回落，比例严格 0.08~0.88', () => {
  assert.deepEqual(normalizeFloatingPos(null), { edge: 'right', yRatio: 0.35, xRatio: 0.72 });
  assert.deepEqual(normalizeFloatingPos({ edge: 'left', yRatio: -3 }), { edge: 'left', yRatio: 0.08, xRatio: 0.72 });
  assert.deepEqual(normalizeFloatingPos({ edge: 'oops', yRatio: 2 }), { edge: 'right', yRatio: 0.88, xRatio: 0.72 });
  const settings = { uiDisplayMode: 'wand_only', showWandEntry: false };
  enforceUiDisplayInvariants(settings);
  assert.equal(settings.showWandEntry, true);
});

test('F1-2b 导入导出与软复位：新字段往返保真，导入脏值统一归一化并防自锁', () => {
  const gs = createDefaultGlobalSettings();
  gs.uiDisplayMode = 'floating';
  gs.showWandEntry = false;
  gs.floatingPos = { edge: 'left', yRatio: 0.6 };
  gs.mobileFloatTipDismissed = true;

  const exported = exportEngineConfig(gs);
  assert.equal(exported.config.uiDisplayMode, 'floating');
  assert.equal(exported.config.showWandEntry, false);
  assert.deepEqual(exported.config.floatingPos, { edge: 'left', yRatio: 0.6, xRatio: 0.72 });
  assert.equal(exported.config.mobileFloatTipDismissed, true);

  const imported = validateAndImportConfig(JSON.stringify(exported), gs);
  assert.equal(imported.ok, true);
  assert.equal(imported.merged.uiDisplayMode, 'floating');
  assert.deepEqual(imported.merged.floatingPos, { edge: 'left', yRatio: 0.6, xRatio: 0.72 });

  const dirty = validateAndImportConfig(JSON.stringify({
    schema: 'fate-director-config-v1',
    config: {
      ...exported.config,
      uiDisplayMode: 'wand_only',
      showWandEntry: false,
      floatingPos: { edge: 'diagonal', yRatio: 42 },
    },
  }), gs);
  assert.equal(dirty.ok, true);
  assert.equal(dirty.merged.uiDisplayMode, 'wand_only');
  assert.equal(dirty.merged.showWandEntry, true, '导入 wand_only 必须强制入口');
  assert.deepEqual(dirty.merged.floatingPos, { edge: 'right', yRatio: 0.88, xRatio: 0.72 }, '导入脏值必须钳位');

  // 软复位回到默认：形态与提示标记全部回落到安全默认值。
  const reset = createDefaultGlobalSettings();
  assert.equal(reset.uiDisplayMode, 'floor');
  assert.equal(reset.showWandEntry, true);
  assert.deepEqual(reset.floatingPos, { edge: 'right', yRatio: 0.35, xRatio: 0.72 });
  assert.equal(reset.mobileFloatTipDismissed, false);
});

test('F1-3 几何：三视口下球与悬浮条完整落在安全区，放大比例也不越界', () => {
  for (const [viewportWidth, viewportHeight] of [[1280, 800], [375, 812], [375, 667]]) {
    for (const edge of ['left', 'right']) {
      for (const yRatio of [-1, 0.08, 0.35, 0.88, 2]) {
        const orb = computeOrbPosition({ viewportWidth, viewportHeight, edge, yRatio });
        assert.ok(orb.left >= SAFE_MARGIN, `${viewportWidth}x${viewportHeight}/${edge}: left=${orb.left}`);
        assert.ok(orb.left + ORB_SIZE <= viewportWidth - SAFE_MARGIN, `${viewportWidth}x${viewportHeight}/${edge}: 右越界`);
        assert.ok(orb.top >= SAFE_MARGIN, `${viewportWidth}x${viewportHeight}/${edge}: top=${orb.top}`);
        assert.ok(orb.top + ORB_SIZE <= viewportHeight - SAFE_MARGIN, `${viewportWidth}x${viewportHeight}/${edge}: 下越界`);

        const dock = computeDockPosition({
          viewportWidth,
          viewportHeight,
          edge,
          orbTop: orb.top,
          dockWidth: 336,
          dockHeight: 120,
        });
        assert.ok(dock.left >= SAFE_MARGIN);
        assert.ok(dock.left + dock.width <= viewportWidth - SAFE_MARGIN, `${viewportWidth}x${viewportHeight}/${edge}: 悬浮条右越界`);
        assert.ok(dock.top >= SAFE_MARGIN);
        assert.ok(dock.top + 120 <= viewportHeight - SAFE_MARGIN, `${viewportWidth}x${viewportHeight}/${edge}: 悬浮条下越界`);
      }
    }
  }
});

test('F1-4 手势与持久化：5px 内为点击，超过即拖拽；松手按最近边缘换算比例', () => {
  assert.equal(classifyPointerGesture({ dx: 5, dy: 0 }), 'click');
  assert.equal(classifyPointerGesture({ dx: 3, dy: 3 }), 'click');
  assert.equal(classifyPointerGesture({ dx: 5.1, dy: 0 }), 'drag');
  assert.equal(classifyPointerGesture({ dx: 0, dy: -20 }), 'drag');

  const left = resolveFloatingPosFromPoint({ left: -200, top: 9999, viewportWidth: 375, viewportHeight: 667 });
  assert.equal(left.edge, 'left');
  assert.equal(left.yRatio, 0.88, '越界纵向位置必须钳位到上限');

  const right = resolveFloatingPosFromPoint({ left: 370, top: -99, viewportWidth: 375, viewportHeight: 667 });
  assert.equal(right.edge, 'right');
  assert.equal(right.yRatio, 0.08, '越界纵向位置必须钳位到下限');
});

test('F1-5 小魔棒状态优先级：总开关关闭 > 休眠/跳过 > 任意挂起 > 运行中', () => {
  assert.equal(resolveWandEntryStatus({ globalSettings: { enabled: false } }).label, '已停用');
  assert.equal(resolveWandEntryStatus({ chatState: { snoozeTurns: 2 }, armedRoll: { roll: 1 } }).label, '休眠');
  assert.equal(resolveWandEntryStatus({ chatState: { skipNextTurn: true } }).label, '休眠');
  assert.equal(resolveWandEntryStatus({ armedEventRoll: { roll: 66 } }).label, '已挂起');
  assert.equal(resolveWandEntryStatus({ chatState: { stagedCue: { id: 'x' } } }).label, '已挂起');
  assert.equal(resolveWandEntryStatus({}).label, '运行中');
});

test('F1-5b 新导出文件名统一 fate-weave-* 前缀，旧 schema 导入保持兼容', () => {
  const at = new Date('2026-12-15T12:34:56.000Z');
  assert.equal(buildExportFilename('config', at), 'fate-weave-config-20261215-123456.json');
  assert.equal(buildExportFilename('pack', at), 'fate-weave-pack-20261215-123456.json');
  assert.equal(buildExportFilename('diagnostics', at), 'fate-weave-diagnostics-20261215-123456.txt');
  assert.equal(buildExportFilename('unknown', at), 'fate-weave-config-20261215-123456.json');

  const legacy = JSON.stringify({
    schema: 'fate-director-config-v1',
    config: { uiDisplayMode: 'floor' },
  });
  const imported = validateAndImportConfig(legacy, createDefaultGlobalSettings());
  assert.equal(imported.ok, true, '旧版 fate-director-config-v1 必须继续可导入');
});

test('F1-6 fixed 红线：悬浮根容器只用 left+top，绝不出现 bottom:0 或 inset:0', () => {
  for (const selector of ['.fd-floating-root {']) {
    const rule = cssRule(selector);
    assert.match(rule, /position:\s*fixed/, `${selector} 必须 fixed`);
    assert.match(rule, /right:\s*auto/, `${selector} 必须 right:auto`);
    assert.match(rule, /bottom:\s*auto/, `${selector} 必须 bottom:auto`);
    assert.doesNotMatch(rule, /bottom\s*:\s*0(?:px)?\s*(?:;|})/, `${selector} 严禁 bottom:0`);
    assert.doesNotMatch(rule, /inset\s*:/, `${selector} 严禁 inset`);
  }
  assert.match(CSS, /\.fd-mes-active \.ch_name\s*\{[^}]*flex-wrap:\s*wrap/s, '窄屏必须允许换行');
  assert.match(CSS, /\.fd-mes-active \.ch_name > \.fd-mes-controls\s*\{[^}]*order:\s*99/s, '控制条必须落到角色名下方');
});

test('F1-7 manifest：只改展示名，homePage / auto_update 原样保留且版本三处一致', () => {
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.display_name, 'Fate & Weave');
  assert.match(manifest.description, /Fate & Weave/);
  assert.equal(manifest.author, 'Fate & Weave Team');
  assert.equal(manifest.homePage, 'https://github.com/hhergg1/Fate-Director');
  assert.equal(manifest.auto_update, true);
  // 版本不再写死：manifest 是唯一事实源，README 标题与 i18n 抽屉副标题必须同步。
  // 允许三段或四段数字版本（如 1.4.1.1 热修版本）。
  assert.match(manifest.version, /^\d+\.\d+\.\d+(?:\.\d+)?$/);
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  assert.ok(readme.includes(`扩展 v${manifest.version}`), 'README 标题版本必须与 manifest 一致');
  assert.equal(ZH_CN['drawer.subtitle'], `v${manifest.version}`, '抽屉副标题版本必须与 manifest 一致');
  assert.equal(manifest.generate_interceptor, 'fateDirectorInterceptor');
});
