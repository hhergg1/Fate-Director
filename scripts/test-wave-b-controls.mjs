/**
 * Wave B 确定性回归测试：
 *  1. 暗线无上限（260 字完整注入 Prompt、lastTurnReport < 4096B）、原位编辑、草稿暂存隔离与清理、customSubplots 打包往返
 *  2. 洗牌袋抗重复（6 卡模块连续抽 6 次互不重复，第 7 次重置不紧挨第 6 张）+ 跨池借抽 / 指定模块单抽不改 moduleWeights
 *  3. 故事链开局 12 个题材无上限校验通过且 ★ 主核保持 1–2 个
 *  4. 副招独立换 / 撤（rerollHandSecondaryMoveOnly / removeHandSecondaryMove）+ 跨题材自选招式/自定义招式/自建镜头（applyManualHandSelection）
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_FORESHADOW_NOTE_CHARS,
  appendForeshadowNote,
  updateForeshadowNote,
} from '../src/core/schema.js';
import { enforceReportByteBudget, reportByteLength } from '../src/core/reportBudget.js';
import { createDefaultLocalPack, normalizeFateWeavePack } from '../src/core/workshopModel.js';
import { getMergedStoryLexicon, invalidateLexiconCache } from '../src/core/lexiconRegistry.js';
import { saveDraft, loadDraft, clearDraft, clearChatDrafts } from '../src/ui/draftStorage.js';
import {
  drawFromShuffleBag,
  recordShuffleBagCard,
  getEffectiveModuleWeights,
  planDailyLocal,
} from '../src/dailyDiversification.js';
import {
  validateArcSetup,
  startArc,
  buildArcTurnDecision,
  rerollHandSecondaryMoveOnly,
  removeHandSecondaryMove,
  applyManualHandSelection,
} from '../src/storyArcEngine.js';
import { loadBaseData } from '../src/dataLoader.js';

function makeSeededRng(seed = 42) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

test('WB-1 暗线无上限 + 原位编辑 + 报告 4096B 预算 + customSubplots 往返 + 草稿隔离', async () => {
  assert.equal(MAX_FORESHADOW_NOTE_CHARS, Infinity);
  const longText = '深夜书房窗缝里飘进的雪松香与信封火漆印记，实际上牵出十年前失踪的旧账本线索。'.repeat(7);
  assert.ok(longText.length >= 250, `长暗线应 >= 250 字，实际 ${longText.length}`);

  let notes = appendForeshadowNote([], longText, { id: 'sp_long' });
  assert.equal(notes.length, 1);
  assert.equal(notes[0].text, longText, '暗线不得再被 30 字截断');

  const editedText = `${longText}【补充：第三幕前回收】`;
  notes = updateForeshadowNote(notes, 'sp_long', editedText);
  assert.equal(notes[0].text, editedText, '原位编辑应完整保存长暗线');

  // 完整注入 buildArcDecision（不截断）
  const base = await loadBaseData();
  const cs = { blocks: {} };
  const gs = { enabled: true };
  const themes = [{ id: 'M01', primary: true }, { id: 'M02', primary: false }];
  const arc = startArc({
    chatState: cs,
    globalSettings: gs,
    lexicon: base.storyLexicon,
    setup: { arcGravity: '追查旧信', themes, skeletonId: base.storyLexicon.skeletons[0].id },
  });
  arc.foreshadowNotes = notes;
  const decision = buildArcTurnDecision(arc, base.storyLexicon, {});
  assert.equal(decision.foreshadowNotes[0].text, editedText, 'Prompt 决策层必须保留完整暗线文本');

  // 报告预算严格 < 4096B
  const bigReport = enforceReportByteBudget({
    status: 'injected',
    composedPrompt: 'x'.repeat(3000),
    foreshadowNotes: notes,
    foreshadowSummary: editedText,
  });
  assert.ok(reportByteLength(bigReport) < 4096, `报告字节数必须 < 4096B，实际 ${reportByteLength(bigReport)}`);
  assert.ok(bigReport.foreshadowNotes[0].text.length <= 81, '报告内暗线摘要应安全截断');

  // customSubplots 接入 FateWeavePack v1 与 lexiconRegistry
  const pack = createDefaultLocalPack();
  pack.storyArc.customSubplots.push({ id: 'sp_lib_1', title: '雪松信封', content: longText, createdAt: '2026-12-27T00:00:00Z' });
  const roundtrip = normalizeFateWeavePack(JSON.parse(JSON.stringify(pack)));
  assert.equal(roundtrip.storyArc.customSubplots.length, 1);
  assert.equal(roundtrip.storyArc.customSubplots[0].content, longText);
  const wsGs = { workshop: { packs: [roundtrip], officialOverrides: { daily: {}, storyArc: {} }, disabledIds: { daily: [], storyArc: [] } } };
  invalidateLexiconCache();
  const mergedStory = getMergedStoryLexicon(base.storyLexicon, wsGs, { activeOnly: false });
  assert.equal(mergedStory.customSubplots.length, 1);
  assert.equal(mergedStory.customSubplots[0].title, '雪松信封');

  // 草稿暂存按 chatId + fieldKey 隔离
  saveDraft('chat_A', 'arc_review_memo', 'A聊天未提交暗线');
  saveDraft('chat_B', 'arc_review_memo', 'B聊天未提交暗线');
  saveDraft('chat_A', 'hand_focus_note', 'A聊天加戏草稿');
  assert.equal(loadDraft('chat_A', 'arc_review_memo'), 'A聊天未提交暗线');
  assert.equal(loadDraft('chat_B', 'arc_review_memo'), 'B聊天未提交暗线');
  assert.equal(loadDraft('chat_A', 'hand_focus_note'), 'A聊天加戏草稿');
  clearDraft('chat_A', 'arc_review_memo');
  assert.equal(loadDraft('chat_A', 'arc_review_memo'), '');
  assert.equal(loadDraft('chat_B', 'arc_review_memo'), 'B聊天未提交暗线');
  clearChatDrafts('chat_A');
  assert.equal(loadDraft('chat_A', 'hand_focus_note'), '');
  assert.equal(loadDraft('chat_B', 'arc_review_memo'), 'B聊天未提交暗线');
  clearChatDrafts('chat_B');
});

test('WB-2 洗牌袋抗重复（6 卡 6 抽零重复 + 第 7 抽不紧挨第 6 抽）& 跨池借抽不改权重', async () => {
  const rng = makeSeededRng(12345);
  const mod = {
    id: 'mini_pool',
    polarity: 'positive',
    audience: 'solo_ok',
    cards: [1, 2, 3, 4, 5, 6].map((n) => ({
      id: `c${n}`,
      title: `卡${n}`,
      text: `正文${n}`,
      level: 'L1',
      polarity: 'positive',
      audience: 'solo_ok',
    })),
  };
  const cs = { blocks: { mini_pool: 'x1' }, shuffleBags: {} };
  const gs = { blockedCardsGlobal: [], lockedModuleIds: [] };
  const probe = { turnCount: 5, isGroup: false };

  const drawn = [];
  for (let i = 0; i < 6; i += 1) {
    const res = drawFromShuffleBag(mod, cs, gs, probe, false, null, rng, null, null, { audienceMode: 'solo', turnPolarity: 'positive' });
    assert.ok(res?.card);
    drawn.push(res.card.id);
    recordShuffleBagCard(cs, mod.id, res.card.id);
  }
  assert.equal(new Set(drawn).size, 6, `前 6 次必须覆盖全部 6 张互不重复: ${drawn.join(',')}`);

  // 第 7 次触发整圈重置，排除最近 2 张，绝不与第 6 张相同
  const seventh = drawFromShuffleBag(mod, cs, gs, probe, false, null, rng, null, null, { audienceMode: 'solo', turnPolarity: 'positive' });
  assert.equal(seventh.bagReset, true);
  assert.notEqual(seventh.card.id, drawn[5], '重置后第 7 张不得紧挨第 6 张重复');
  assert.notEqual(seventh.card.id, drawn[4], '重置后第 7 张应避开最近 2 张');

  // 跨池借抽 & 指定模块单抽：绝不修改 chatState.blocks（moduleWeights）
  const base = await loadBaseData();
  const oneMod = base.singleTurnPool.modules.find((m) => m.polarity === 'positive' && m.audience === 'solo_ok' && Array.isArray(m.cards) && m.cards.length > 0);
  assert.ok(oneMod);
  const blocksSnapshot = JSON.stringify({ [oneMod.id]: 'x1' });
  const csBorrow = { blocks: JSON.parse(blocksSnapshot), shuffleBags: {} };
  const gsBorrow = { enabled: true, dailyNegativeRatio: 0, lockedModuleIds: [], moduleLockEnabled: true };
  const effectiveSelected = getEffectiveModuleWeights(csBorrow, gsBorrow, base, probe, { audienceMode: 'duo', turnPolarity: 'positive' });
  const effectiveAll = getEffectiveModuleWeights(csBorrow, gsBorrow, base, probe, { audienceMode: 'duo', turnPolarity: 'positive', crossPoolBorrow: true });
  assert.equal(effectiveSelected.length, 1);
  assert.ok(effectiveAll.length > 5, '全库借抽应能跨出仅选模块');

  const pickedMod = effectiveAll.find((e) => e.mod.id !== oneMod.id)?.mod.id;
  assert.ok(pickedMod);
  const borrowed = planDailyLocal({
    chatState: csBorrow,
    globalSettings: gsBorrow,
    runtimeData: base,
    probe,
    rng: makeSeededRng(77),
    forceTrigger: true,
    guarantee: true,
    onlyModuleId: pickedMod,
    crossPoolBorrow: true,
  });
  assert.equal(borrowed.triggered, true);
  assert.equal(borrowed.moduleId, pickedMod, '指定模块单抽必须命中目标模块');
  assert.equal(JSON.stringify(csBorrow.blocks), blocksSnapshot, '跨池借抽绝不得改写已保存的 moduleWeights');
});

test('WB-3 故事链开局 12 题材无上限 + 副招独立换/撤 + 跨题材自选招镜', async () => {
  const base = await loadBaseData();
  const lex = base.storyLexicon;
  const twelve = lex.modules.slice(0, 12).map((m, i) => ({ id: m.id, primary: i < 2 }));
  const check = validateArcSetup({
    setup: { arcGravity: '十二线群像试炼', themes: twelve, skeletonId: lex.skeletons[0].id },
    lexicon: lex,
    globalSettings: {},
  });
  assert.equal(check.ok, true, `12 个题材应合法通过校验: ${check.message || ''}`);

  const cs = { blocks: {} };
  const arc = startArc({
    chatState: cs,
    globalSettings: {},
    lexicon: lex,
    setup: { arcGravity: '十二线群像试炼', themes: twelve, skeletonId: lex.skeletons[0].id },
    rng: makeSeededRng(9),
  });
  assert.equal(arc.selectedThemes.length, 12);
  assert.equal(arc.selectedThemes.filter((t) => t.primary).length, 2);

  // 确保有主招、副招与镜头
  const firstHand = arc.pendingHand || {};
  assert.ok(firstHand.primaryCard, '起幕后应有主招');
  const otherMod = lex.modules[3];
  const seedSecondary = { ...otherMod.phases.P1[0], moduleId: otherMod.id, moduleName: otherMod.name, phase: 'P1' };
  applyManualHandSelection(arc, lex, { secondaryCard: seedSecondary, keepLocked: true });
  const beforePrimaryId = arc.pendingHand.primaryCard.id;
  const beforeLensId = arc.pendingHand.vectorCard?.id;
  const beforeSecId = arc.pendingHand.secondaryCard.id;

  // 只换副招：主招、镜头、锁牌态 100% 不变
  const afterRerollSec = rerollHandSecondaryMoveOnly(arc, lex, { rng: makeSeededRng(33) });
  assert.ok(afterRerollSec?.secondaryCard);
  assert.equal(afterRerollSec.primaryCard.id, beforePrimaryId);
  assert.equal(afterRerollSec.vectorCard?.id, beforeLensId);
  assert.equal(afterRerollSec.locked, true);
  assert.notEqual(afterRerollSec.secondaryCard.id, beforeSecId);

  // 撤掉副招：主招与镜头不变，secondaryCard 清空
  const afterRemove = removeHandSecondaryMove(arc);
  assert.equal(afterRemove.secondaryCard, null);
  assert.equal(afterRemove.primaryCard.id, beforePrimaryId);
  assert.equal(afterRemove.vectorCard?.id, beforeLensId);
  assert.equal(afterRemove.locked, true);

  // 跨题材手选自定义招式 + 指定镜头
  const customDim = { id: 'V15', name: '自建长焦', phaseAffinity: ['P1', 'P2'], vectors: [{ id: 'V15_001', text: '透过门缝拍剪影' }] };
  const afterManual = applyManualHandSelection(arc, lex, {
    customMoveText: '主角突然把钥匙抛进喷泉池底',
    vectorCard: { id: 'V15_001', dimId: 'V15', dimName: customDim.name, text: '透过门缝拍剪影' },
    keepLocked: true,
  });
  assert.equal(afterManual.primaryCard.text, '主角突然把钥匙抛进喷泉池底');
  assert.equal(afterManual.vectorCard.id, 'V15_001');
  assert.equal(afterManual.manualOverride, true);
  assert.equal(afterManual.locked, true);
});
