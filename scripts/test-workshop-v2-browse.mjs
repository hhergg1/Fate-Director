import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadBaseData } from '../src/dataLoader.js';
import { createDefaultGlobalSettings, createDefaultChatState } from '../src/core/schema.js';
import { getMergedDailyLexicon, getMergedStoryLexicon } from '../src/core/lexiconRegistry.js';
import { resolveWorkbenchTarget } from '../src/ui/workbenchModal.js';
import { createWorkshopView, prepareData, searchWorkshopEntries, TRACKS, SECTIONS } from '../src/ui/workshopView.js';
import {
  WORKSHOP_UI_PREFS_KEY, DEFAULT_WORKSHOP_UI_PREFS, normalizeWorkshopPrefs,
  loadWorkshopPrefs, saveWorkshopPrefs, updateWorkshopPrefs,
} from '../src/ui/workshopV2Prefs.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { data.set(key, String(value)); },
    removeItem: (key) => { data.delete(key); },
  };
}

function createThrowingStorage() {
  return {
    getItem() { throw new Error('storage blocked'); },
    setItem() { throw new Error('quota exceeded'); },
  };
}

const BASE = await loadBaseData();

function lexiconWithCustomTwist(gs) {
  return {
    daily: getMergedDailyLexicon(BASE, gs, { activeOnly: false }),
    story: getMergedStoryLexicon(BASE.storyLexicon, gs, { activeOnly: false }),
  };
}

test('工坊 2.0 本机 UI 偏好：默认列表、视图/侧栏/分组读写 localStorage，坏 JSON 与存储异常安全回退', () => {
  assert.equal(WORKSHOP_UI_PREFS_KEY, 'fw_ws_ui_prefs_v2');
  assert.deepEqual(DEFAULT_WORKSHOP_UI_PREFS, { view: 'list', railExpanded: false, scope: 'category', groups: {} });
  assert.deepEqual(normalizeWorkshopPrefs(null), { view: 'list', railExpanded: false, scope: 'category', groups: {} });
  assert.deepEqual(normalizeWorkshopPrefs('not-json'), { view: 'list', railExpanded: false, scope: 'category', groups: {} });

  const storage = memoryStorage();
  assert.equal(loadWorkshopPrefs(storage).view, 'list', '默认必须是紧凑列表');
  assert.equal(saveWorkshopPrefs({ view: 'grid', railExpanded: true, scope: 'all', groups: { 'polarity:negative': false } }, storage), true);
  const raw = storage.data.get(WORKSHOP_UI_PREFS_KEY);
  assert.ok(raw && raw.includes('"view":"grid"'));
  assert.deepEqual(loadWorkshopPrefs(storage), {
    view: 'grid', railExpanded: true, scope: 'all', groups: { 'polarity:negative': false },
  });
  let merged = updateWorkshopPrefs({ view: 'list', groups: { 'themes:A': true } }, storage);
  assert.equal(merged.view, 'list');
  assert.equal(merged.railExpanded, true, '未提供的字段应保留');
  assert.deepEqual(merged.groups, { 'polarity:negative': false, 'themes:A': true }, '分组折叠应按 key 合并');
  merged = updateWorkshopPrefs({ view: 'bogus', railExpanded: 'yes', groups: { bad: 'nope', ok: false } }, storage);
  assert.equal(merged.view, 'list', '非法视图不得覆盖有效值');
  assert.equal(merged.railExpanded, true, '非法布尔值不得覆盖有效值');
  assert.deepEqual(merged.groups, { 'polarity:negative': false, 'themes:A': true, ok: false }, '非法分组值应过滤');

  storage.data.set(WORKSHOP_UI_PREFS_KEY, '{broken');
  assert.deepEqual(loadWorkshopPrefs(storage), { view: 'list', railExpanded: false, scope: 'category', groups: {} });
  const fallback = loadWorkshopPrefs(createThrowingStorage());
  assert.equal(fallback.view, 'list');
  assert.doesNotThrow(() => saveWorkshopPrefs({ view: 'grid' }, createThrowingStorage()));
  assert.doesNotThrow(() => updateWorkshopPrefs({ railExpanded: true }, createThrowingStorage()));

  const prefsSource = read('src/ui/workshopV2Prefs.js');
  assert.ok(prefsSource.includes('localStorage'), '偏好必须走 localStorage');
  assert.ok(!/settings\.json|extensionSettings|getGlobalSettings|setExtensionSettings/.test(prefsSource), 'UI 偏好不得写入 settings');
  const preview = createWorkshopView({
    getGlobalSettings: () => createDefaultGlobalSettings(),
    getChatState: () => createDefaultChatState(),
    getRuntimeData: () => ({}),
    getWorkshopLexicon: () => lexiconWithCustomTwist(createDefaultGlobalSettings()),
  });
  assert.equal(preview.getState().viewMode, 'list', '工坊初始视图应为紧凑列表');
  preview.destroy();
});

test('全工坊跨板块纯检索：命中主题卡/填空/伏笔/镜头/减法/错频与故事链自定义暗线卡，并给出精确来源', () => {
  const gs = createDefaultGlobalSettings();
  gs.workshop = gs.workshop || {};
  gs.workshop.packs = [{
    packId: 'pack_wave1_search', name: '检索测试包', version: '1.0.0', author: '测试', enabled: true,
    daily: {},
    storyArc: {
      twists: [{
        id: 'tw_wave1_search', name: '雨夜舶来暗线', lifecycle: 'mid_ambush', intensity: 'tension', allowSolo: false,
        seedCue: '旧车站的灯忽然熄灭。', revealCue: '她在灯下看见一封未寄出的信。',
      }],
    },
  }];
  const data = prepareData(lexiconWithCustomTwist(gs), gs);
  const expectHit = (query, key, track, section, labelPart, modulePart = '') => {
    const hits = searchWorkshopEntries(data, query);
    const hit = hits.find((h) => h.key === key);
    assert.ok(hit, `「${query}」应命中 ${key}`);
    assert.equal(hit._sourceTrack, track);
    assert.equal(hit._sourceSection, section);
    assert.ok(hit._sourceLabel.includes(labelPart), `来源标签应包含 ${labelPart}`);
    if (modulePart) assert.ok(hit._sourceModuleName.includes(modulePart), `来源大类应包含 ${modulePart}`);
    assert.ok(hit._sourceIcon, '应带来源板块图标');
    assert.equal(hit._sourceKey, `${track}/${section}`);
    return hit;
  };
  expectHit('感官预期小落差', 'dailyCard:life_friction_01', 'daily', 'modules', '主题卡', '物理微摩擦与环境落地');
  expectHit('日常微摩擦', 'slot:tpl_01', 'daily', 'slots', '填空造句');
  expectHit('环境气候酝酿', 'foreshadowing:seed_01', 'daily', 'foreshadowing', '分支伏笔');
  expectHit('角色内在起意', 'dailyVector:F01', 'daily', 'vector', '叙事镜头');
  expectHit('秒解冲突', 'negative:sub_01', 'daily', 'negative', '导演减法');
  expectHit('庄谐对撞', 'contrast:dis_01', 'daily', 'contrast', '错频反差');
  const customTwist = expectHit('雨夜舶来暗线', 'twist:tw_wave1_search', 'story', 'twists', '自定义暗线卡');
  assert.equal(customTwist.item._source, 'custom');
  assert.equal(customTwist.item._packId, 'pack_wave1_search');
  const themeHit = expectHit('轻日常与空气感', 'storyTheme:M01', 'story', 'themes', '题材库', '轻日常与空气感');
  assert.equal(themeHit.item.name, '轻日常与空气感');
  assert.equal(searchWorkshopEntries(data, '   ').length, 0, '空检索应返回空数组');
  assert.ok(searchWorkshopEntries(data, '雨夜舶来暗线', { filter: 'custom' }).length >= 1, '自定义筛选应保留自建命中');
  assert.equal(searchWorkshopEntries(data, '雨夜舶来暗线', { filter: 'modified' }).length, 0, '未改写筛选不应命中');
});

test('扩展包与兼容迁移：旧卡池位于 2.0 主导航的 pack 区，旧入口映射与旧卡池渲染回调均保持可用', () => {
  assert.deepEqual(TRACKS.map((t) => t.id), ['daily', 'story', 'pack', 'dice']);
  assert.equal(TRACKS.find((t) => t.id === 'pack').label, '扩展包 & 兼容迁移');
  assert.equal(TRACKS.some((t) => /旧卡池/.test(t.label)), false, '旧卡池不再占据主导航一级位置');
  assert.deepEqual(SECTIONS.story.map((s) => s.id), ['themes', 'dimensions', 'skeletons', 'blueprints', 'twists', 'endings']);
  assert.deepEqual(resolveWorkbenchTarget('cardpool'), { tab: 'studio', subTab: 'cards' });
  assert.deepEqual(resolveWorkbenchTarget('dice'), { tab: 'studio', subTab: 'dice' });
  assert.deepEqual(resolveWorkbenchTarget('studio'), { tab: 'studio', subTab: 'studio' });

  const gs = createDefaultGlobalSettings();
  const cs = createDefaultChatState();
  const lex = lexiconWithCustomTwist(gs);
  let legacyPaneRequested = '';
  const view = createWorkshopView({
    getGlobalSettings: () => gs,
    getChatState: () => cs,
    getRuntimeData: () => ({}),
    getWorkshopLexicon: () => lex,
    renderLegacyPane: (pane) => { legacyPaneRequested = pane; return `<div id="fd_legacy_probe">旧卡池完整渲染 ${pane}</div>`; },
  });
  const state = view.getState();
  state.track = 'pack';
  state.section = '';
  state.compatView = 'cards';
  const cardsHtml = view.render(gs, cs, {});
  assert.ok(cardsHtml.includes('data-fd-ws-act="pack-view"'), '扩展包区内应保留旧卡池子页切换');
  assert.ok(cardsHtml.includes('旧卡池（兼容）'), '旧卡池标签应保留在 pack 子页');
  assert.equal(legacyPaneRequested, 'cards', '旧卡池应通过原渲染回调完整挂载');
  assert.ok(cardsHtml.includes('id="fd_legacy_probe"'));
  assert.ok(cardsHtml.includes('旧卡池完整渲染 cards'));

  state.compatView = 'packs';
  const packsHtml = view.render(gs, cs, {});
  assert.ok(packsHtml.includes('data-fd-ws-act="pack-view"'));
  assert.ok(packsHtml.includes('扩展包 & AI 制卡'));
  assert.ok(!packsHtml.includes('id="fd_legacy_probe"'), '默认 pack 子页只展示扩展包与迁移入口');
  assert.ok(read('src/ui/workbenchModal.js').includes('renderCardsPane('), 'workbench 仍保留旧卡池渲染函数');
  view.destroy();
});

test('列表/网格与目录结构：默认列表、双行防竖排标记、稳定滚动键与本地偏好接入静态约束', () => {
  const src = read('src/ui/workshopView.js');
  const css = read('style.css');
  assert.ok(src.includes("data-scroll-key=\"ws-item-list\""), '卡片列表需稳定滚动键');
  assert.ok(src.includes('data-scroll-key="ws-cat-list"'), '大类列表需稳定滚动键');
  assert.ok(read('src/ui/workbenchModal.js').includes('preserveScrollPositions(backdrop, doRender)'), '工作台重绘需通过 preserveScrollPositions 保活滚动');
  assert.ok(src.includes('fd-ws-nav-name'), '左目录应使用防竖排标题类');
  assert.ok(src.includes("viewMode: initialPrefs.view === 'grid' ? 'grid' : 'list'"), '初始视图读取本地偏好');
  assert.ok(src.includes("searchScope: initialPrefs.scope === 'all' ? 'all' : 'category'"), '初始搜索范围读取本地偏好');
  assert.ok(/\.fd-ws-nav-name\s*\{[^}]*white-space:\s*nowrap;[^}]*text-overflow:\s*ellipsis;/s.test(css), '左目录标题必须单行省略');
  assert.ok(/\.fd-ws-row\s*\{[^}]*min-height:\s*44px;/s.test(css), '紧凑列表行高下限');
  const fixedRules = [...css.matchAll(/([^{}]+)\{([^{}]*position:\s*fixed[^{}]*)\}/g)];
  assert.ok(fixedRules.length > 0);
  for (const [, selector, body] of fixedRules) {
    if (selector.includes('.fd-ws-')) {
      assert.ok(/\.fd-ws-(info-|cat-drawer)/.test(selector), `工坊固定层仅允许抽屉/机制说明：${selector.trim().slice(0, 80)}`);
    }
    assert.ok(!/\b(bottom|inset)\s*:\s*0(?:\s*!important)?\s*;/.test(body), `固定层不得 bottom/inset:0：${selector.trim().slice(0, 80)}`);
  }
});
