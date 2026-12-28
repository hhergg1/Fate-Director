import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ARC_INTENSITY_LABELS,
  ARC_TWIST_LIFECYCLE_LABELS,
  formatArcIntensityLabel,
  formatArcTwistLifecycleLabel,
  formatVectorDimLabel,
} from '../src/ui/microPanel.js';
import { WINDOW_LAYER_BASE } from '../src/ui/windowManager.js';
import { validateArcSetup } from '../src/engines/arc/arcPlanner.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('v1.5.1 B10: story_lexicon 全部 intensity 与 twist lifecycle 枚举均有中文映射，0 raw key 漏网', async () => {
  const lex = JSON.parse(await fs.readFile(path.join(ROOT, 'data/story_lexicon.json'), 'utf8'));
  const intensities = [...new Set((lex.modules || []).map((m) => m.intensity).filter(Boolean))];
  assert.ok(intensities.length >= 3);
  for (const val of intensities) {
    assert.ok(ARC_INTENSITY_LABELS[val], `缺少 intensity 中文映射: ${val}`);
    const label = formatArcIntensityLabel(val);
    assert.notEqual(label, val, `intensity 不应原样输出英文: ${val}`);
    assert.match(label, /[\u4e00-\u9fa5]/);
  }

  const lifecycles = [
    ...new Set([
      ...(lex.blueprints || []).map((b) => b.recommendedTwistLifecycle),
      ...(lex.twists || []).map((t) => t.lifecycle),
    ].filter(Boolean)),
  ];
  assert.ok(lifecycles.length >= 3);
  for (const val of lifecycles) {
    assert.ok(ARC_TWIST_LIFECYCLE_LABELS[val], `缺少 twist lifecycle 中文映射: ${val}`);
    const label = formatArcTwistLifecycleLabel(val);
    assert.notEqual(label, val, `lifecycle 不应原样输出英文: ${val}`);
    assert.match(label, /[\u4e00-\u9fa5]/);
  }

  const dimLabel = formatVectorDimLabel(lex, { dimId: 'V01', id: 'V01_01' });
  assert.equal(dimLabel, lex.dimensions.find((d) => d.id === 'V01').name);
  assert.notEqual(dimLabel, 'V01');
  assert.equal(formatVectorDimLabel(lex, { dimId: 'UNKNOWN_X' }), '叙事镜头');
});

test('v1.5.1 B19: WINDOW_LAYER_BASE.float 与 style.css --fd-z-panel (9990) 对齐且严守在 popover 之下', async () => {
  const css = await fs.readFile(path.join(ROOT, 'style.css'), 'utf8');
  const zPanel = Number(css.match(/--fd-z-panel:\s*(\d+)/)?.[1]);
  const zPop = Number(css.match(/--fd-z-popover:\s*(\d+)/)?.[1]);
  assert.equal(WINDOW_LAYER_BASE.float, zPanel);
  assert.ok(WINDOW_LAYER_BASE.float < zPop);
  assert.ok(zPop < WINDOW_LAYER_BASE.workbench);
  assert.ok(WINDOW_LAYER_BASE.workbench < WINDOW_LAYER_BASE.editor);
});

test('v1.5.1 B01/B02/B03/B04/B16/B17/B20: 关键移动端与故事链 CSS 红线静态锁定', async () => {
  const css = await fs.readFile(path.join(ROOT, 'style.css'), 'utf8');
  const microJs = await fs.readFile(path.join(ROOT, 'src/ui/microPanel.js'), 'utf8');
  const handJs = await fs.readFile(path.join(ROOT, 'src/ui/handPopover.js'), 'utf8');
  const wbJs = await fs.readFile(path.join(ROOT, 'src/ui/workbenchModal.js'), 'utf8');
  const arcReviewJs = await fs.readFile(path.join(ROOT, 'src/ui/arcReviewModal.js'), 'utf8');

  // 严禁恢复 flex: 1 100 auto 被 1 1 auto 覆盖
  assert.doesNotMatch(css, /\.fd-l1-panel\s*>\s*\.fd-l1-body\s*\{[^}]*flex:\s*1\s+1\s+auto/s);
  // 严禁手机端用 !important 强塞字号条
  assert.doesNotMatch(css, /\.fw-scale-quick\s*\{[^}]*display:\s*inline-flex\s*!important/s);
  // 严禁任何 position: fixed 使用 bottom: 0 或 inset: 0
  const fixedBlocks = css.match(/\{[^{}]*position:\s*fixed[^{}]*\}/gs) || [];
  for (const blk of fixedBlocks) {
    assert.doesNotMatch(blk, /(^|[;\s])(bottom|inset)\s*:\s*0\b/);
  }
  // 故事链无强制抢焦点回搜索框，无 .slice(0, 5) 截断题材，无「1–5 个」矛盾文案
  assert.doesNotMatch(microJs, /search\.focus\?\.\(\{\s*preventScroll:\s*true\s*\}\)/);
  assert.doesNotMatch(microJs, /launcherThemes\s*=\s*\(prev\.selectedThemes\s*\|\|\s*\[\]\)\.slice\(0,\s*5\)/);
  assert.doesNotMatch(microJs, /1–5 个/);
  assert.match(microJs, /hydrateLauncherDraftIfNeeded/);
  assert.match(microJs, /validateArcSetup\(\{\s*setup,\s*lexicon,\s*globalSettings,\s*dailyIsPureSolo:\s*isSolo\s*\}\)/);
  // B08/B13/B18/B16
  assert.match(handJs, /preserveScrollPositions/);
  assert.match(handJs, /manualPickerOpen\s*=\s*false;/);
  assert.match(handJs, /nextInput\?\.focus\?\.\(\{\s*preventScroll:\s*true\s*\}\)/);
  assert.match(wbJs, /restored\.focus\?\.\(\{\s*preventScroll:\s*true\s*\}\)/);
  assert.match(arcReviewJs, /fd-modal-close/);
  assert.match(arcReviewJs, /fd-review-status-strip/);
  // B15/B17/B20
  assert.match(css, /\.fd-ws-nav-badges\s*\{[^}]*flex-wrap:\s*nowrap/);
  assert.match(css, /\.fd-theme-pool-title\s*\{[^}]*flex:\s*1\s+1\s+auto/);
  assert.match(css, /\.fd-hand-secondary-ops\s+\.fd-btn\s*\{[^}]*min-height:\s*30px/);
});

test('v1.5.1 B11/B12: 8 个题材不截断 & validateArcSetup 兼容接收 dailyIsPureSolo', async () => {
  const lex = JSON.parse(await fs.readFile(path.join(ROOT, 'data/story_lexicon.json'), 'utf8'));
  const eightThemes = lex.modules.slice(0, 8).map((m, i) => ({ id: m.id, primary: i === 0 }));
  const setup = {
    arcGravity: '独行试炼测试主线',
    selectedThemes: eightThemes,
    skeletonId: lex.skeletons[0].id,
  };
  const checkSolo = validateArcSetup({ setup, lexicon: lex, dailyIsPureSolo: true });
  const checkDuo = validateArcSetup({ setup, lexicon: lex, dailyIsPureSolo: false });
  assert.equal(checkSolo.ok, true);
  assert.equal(checkDuo.ok, true);
  assert.equal(setup.selectedThemes.length, 8);
});
