/**
 * 全链路防剧透回归：事前未知、事后透明。
 * - 生成期（prepare → 未 commit）：UI 可读数据里绝不出现牌面标题、Cue 正文或新骰点。
 * - 落地后（commit）：本轮结果一次性揭晓（含可选副透镜）。
 * - 取消 / 待命干预 / 删楼：既不泄露，也不挤掉上一已落地回合。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

import { clearDataCache, getMergedRuntimeData, loadBaseData } from '../src/dataLoader.js';
import { createLifecycleController } from '../src/lifecycle.js';
import { getChatState, getGlobalSettings } from '../src/storage.js';

const SPOILER_WORDS = /(下一轮将注入|待注入预览|下轮预告|下轮将注入|即将注入)/;

function createMockHost({ chat = [{ is_user: true, mes: '我们先从门口开始看。' }] } = {}) {
  const prompts = {};
  return {
    chat,
    chatMetadata: {},
    extensionSettings: {},
    extensionPrompts: prompts,
    extension_prompt_types: { IN_CHAT: 1 },
    groupId: null,
    groups: [],
    characters: [{ name: 'Alice', description: '安静敏锐的同行者', personality: '克制而温柔' }],
    characterId: 0,
    setExtensionPrompt(key, val) { prompts[key] = val; },
    saveSettingsDebounced() {},
    saveMetadata() {},
  };
}

async function setup() {
  clearDataCache();
  const base = await loadBaseData();
  const host = createMockHost();
  const gs = getGlobalSettings(host);
  gs.triggerRate = 100;
  const lifecycle = createLifecycleController({
    host,
    getRuntimeData: () => Promise.resolve(getMergedRuntimeData(base, gs)),
  });
  return { host, gs, lifecycle, chatState: getChatState(host) };
}

test('A1 全仓文案静态扫描：UI / 生命周期 / 事务层不得出现下一轮剧透措辞', () => {
  const files = [
    'src/ui/statusBadge.js', 'src/ui/microPanel.js', 'src/ui/messageBadge.js', 'src/ui/workbenchModal.js',
    'src/ui/arcReviewModal.js', 'src/lifecycle.js', 'src/engines/pipeline/turnTransaction.js',
    'src/engines/pipeline/decisionPipeline.js',
  ];
  for (const file of files) {
    const text = fs.readFileSync(path.join(REPO_ROOT, file), 'utf8');
    assert.ok(!SPOILER_WORDS.test(text), `${file} 仍含下一轮剧透措辞`);
    // 待命项只允许展示存在性与非剧透标签，绝不允许读取牌面/点数/正文。
    assert.ok(!/stagedCue\??\.(title|rawCue|cueText|roll|cardTitle)/.test(text), `${file} 泄露了待命卡内容`);
  }
});

test('A2 仅 prepare 未 commit：可读状态里绝无待提交牌面、Cue 正文与新骰点', async () => {
  const { lifecycle } = await setup();
  await lifecycle.handleGenerateInterceptor([{ is_user: true, mes: '我们先从门口开始看。' }], 0, () => {}, 'normal');

  const pending = lifecycle.getPendingTurn();
  assert.ok(pending, '必须产出在途事务');
  const inFlight = lifecycle.getInFlightTurn();
  assert.deepEqual(Object.keys(inFlight).sort(), ['armedUsedRoll', 'inFlight', 'startedAt', 'state'], '在途状态只允许非剧透字段');
  assert.equal(inFlight.armedUsedRoll, null, '未挂起时不得带出任何点数');
  assert.equal(inFlight.inFlight, true);

  const visible = JSON.stringify({ inFlight, report: lifecycle.getLastTurnReport() });
  assert.equal(lifecycle.getLastTurnReport().status, 'never');
  for (const leaked of [pending.cueText, pending.title, pending.cardId].filter(Boolean)) {
    assert.ok(!visible.includes(leaked), `生成期泄露了待提交内容：${String(leaked).slice(0, 40)}`);
  }
  assert.ok(!/\d+\/100/.test(visible), '生成期不得出现新骰点数值');
});

test('A3 落地 commit：本轮结果一次性揭晓（含可选副透镜），且无下一轮文案', async () => {
  const { host, lifecycle } = await setup();
  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  const pending = lifecycle.getPendingTurn();
  const expectedLens = pending.decision?.singleDecision?.lens || null;

  host.chat.push({ is_user: false, mes: '我放慢脚步，等你跟上来。' });
  const res = await lifecycle.commitReceivedMessage(1);
  assert.equal(res.committed, true);

  const report = lifecycle.getLastTurnReport();
  assert.equal(report.status, 'injected');
  assert.ok(report.composedPrompt.length > 0, '落地后必须完整展示本轮注入原文');
  assert.equal(Object.hasOwn(report, 'rawCue'), false, '报告不再双写旧 rawCue 字段');
  assert.ok(!SPOILER_WORDS.test(JSON.stringify(report)), '本轮结果不得夹带下一轮预告');
  assert.equal(report.singleLens?.name || null, expectedLens?.name || null, '副透镜必须与决策一致');
  assert.equal(lifecycle.getInFlightTurn(), null, '落地后在途状态必须清空');
});

test('A4 prepare 后立即取消生成：UI 停留在上一已落地回合，零泄露零污染', async () => {
  const { host, lifecycle } = await setup();
  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  host.chat.push({ is_user: false, mes: '我放慢脚步，等你跟上来。' });
  await lifecycle.commitReceivedMessage(1);
  const previous = JSON.parse(JSON.stringify(lifecycle.getLastTurnReport()));

  host.chat.push({ is_user: true, mes: '继续。' });
  await lifecycle.handleGenerateInterceptor(host.chat, 2, () => {}, 'normal');
  assert.ok(lifecycle.getInFlightTurn()?.inFlight);

  lifecycle.clearLiveCue('stopped');
  assert.equal(lifecycle.getPendingTurn(), null);
  assert.equal(lifecycle.getInFlightTurn(), null);
  assert.deepEqual(JSON.parse(JSON.stringify(lifecycle.getLastTurnReport())), previous, '取消后必须保留上一已落地回合');
});

test('A5 待命干预与「本轮结果」分离：可取消、不预抽、不推进调度游标', async () => {
  const { host, lifecycle, chatState } = await setup();
  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  host.chat.push({ is_user: false, mes: '我放慢脚步，等你跟上来。' });
  await lifecycle.commitReceivedMessage(1);

  const reportBefore = JSON.stringify(lifecycle.getLastTurnReport());
  const stagedBefore = JSON.stringify(chatState.stagedCue || null);
  const cursorsBefore = JSON.stringify(chatState.phaseCursors);
  const motifsBefore = JSON.stringify(chatState.motifCooldowns);

  lifecycle.setForceNextTrigger(true);
  assert.equal(lifecycle.getForceNextTrigger(), true);
  assert.equal(JSON.stringify(lifecycle.getLastTurnReport()), reportBefore, '待命干预不得替换本轮结果');
  assert.equal(JSON.stringify(chatState.stagedCue || null), stagedBefore, '待命干预不得预抽下一轮卡');

  lifecycle.setForceNextTrigger(false);
  assert.equal(lifecycle.getForceNextTrigger(), false);
  assert.equal(JSON.stringify(chatState.phaseCursors), cursorsBefore);
  assert.equal(JSON.stringify(chatState.motifCooldowns), motifsBefore);
});

test('A6 删除最新楼层：回退到空态「尚未开局」，不残留已删楼层的结果', async () => {
  const { host, lifecycle } = await setup();
  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  host.chat.push({ is_user: false, mes: '我放慢脚步，等你跟上来。' });
  await lifecycle.commitReceivedMessage(1);
  assert.equal(lifecycle.getLastTurnReport().status, 'injected');

  host.chat.pop();
  lifecycle.reconcileAfterMessageDeleted();
  const report = lifecycle.getLastTurnReport();
  assert.equal(report.status, 'never');
  assert.equal(report.composedPrompt, '');
});
