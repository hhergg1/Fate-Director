/**
 * 「主动挂起下轮手掷」回归：即见即得、可重掷可取消、中断保活、落地核销、
 * 切刻度实时重解析、生效豁免与互斥、切聊清零、删楼保活。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { MODULE_ORDER } from '../src/constants.js';
import { clearDataCache, getMergedRuntimeData, loadBaseData } from '../src/dataLoader.js';
import { describeArmedRoll, stagedRollToDecision } from '../src/diceEngine.js';
import { createLifecycleController } from '../src/lifecycle.js';
import { getChatState, getGlobalSettings } from '../src/storage.js';
import { invalidateChatStateCache } from '../src/core/store.js';

function createMockHost({ chat = [{ is_user: true, mes: '我们从门口开始看。' }] } = {}) {
  const prompts = {};
  return {
    chat,
    chatId: 'chat-A',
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
  const runtimeData = getMergedRuntimeData(base, gs);
  const lifecycle = createLifecycleController({
    host,
    getRuntimeData: () => Promise.resolve(runtimeData),
  });
  return { host, gs, lifecycle, runtimeData, chatState: getChatState(host) };
}

test('B1 中断保活、落地核销：取消生成不吞骰子，commit 后才清零并翻成本轮结果', async () => {
  const { host, lifecycle } = await setup();
  await lifecycle.stageDiceRoll({ mode: 'normal', modifier: 0, intent: '试探' });
  const armed = lifecycle.getArmedRoll();
  assert.ok(armed?.roll != null, '手掷必须立刻产出可见点数');

  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  const inFlight = lifecycle.getInFlightTurn();
  assert.ok(inFlight?.inFlight);
  assert.equal(inFlight.armedUsedRoll, armed.roll, '在途状态只允许暴露玩家已挂起的点数');

  lifecycle.clearLiveCue('stopped');
  assert.equal(lifecycle.getArmedRoll()?.roll, armed.roll, '取消生成后挂起点数必须完好保留');
  assert.equal(lifecycle.getInFlightTurn(), null);

  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  host.chat.push({ is_user: false, mes: '我放慢脚步等你。' });
  const res = await lifecycle.commitReceivedMessage(1);
  assert.equal(res.committed, true);
  assert.equal(lifecycle.getArmedRoll(), null, '落地后挂起槽必须核销');
  assert.equal(lifecycle.getLastTurnReport().diceRoll, armed.roll, '本轮结果必须就是挂起的点数');
});

test('B2 切刻度实时联动：挂起 87 后切到 edge_tease，预览与注入同步重解析', async () => {
  const { gs, runtimeData, chatState } = await setup();
  chatState.stagedRoll = {
    id: 'manual_87',
    roll: 87,
    scaleId: 'daily',
    tierLabel: '旧刻度档位',
    directive: '旧刻度 Cue',
    visibility: 'visible',
    manualStaged: true,
  };

  const before = describeArmedRoll(chatState.stagedRoll, chatState, runtimeData, gs);
  assert.equal(before.scaleId, 'daily');
  assert.equal(before.roll, 87);

  chatState.dialOverride = 'edge_tease';
  const after = describeArmedRoll(chatState.stagedRoll, chatState, runtimeData, gs);
  assert.equal(after.scaleId, 'edge_tease', '必须按最新激活刻度解析');
  assert.equal(after.roll, 87, '点数必须锁定不变');
  assert.notEqual(after.tierLabel, before.tierLabel, '档位名必须随刻度变化');
  assert.notEqual(after.directive, '旧刻度 Cue', 'Cue 必须重新解析而非沿用旧文案');
  assert.notEqual(after.tierColor, undefined);

  const decision = stagedRollToDecision(chatState.stagedRoll, { chatState, runtimeData, globalSettings: gs });
  assert.equal(decision.roll, 87);
  assert.equal(decision.dialId, 'edge_tease', '实际注入也必须使用最新刻度');
  assert.equal(decision.tierLabel, after.tierLabel);
  assert.equal(decision.tierCue, after.directive);
});

test('B3 生效豁免与互斥：触发率 0 也绝不吞挂起骰，且与「跳过下轮」互斥', async () => {
  const { host, gs, lifecycle, chatState } = await setup();
  gs.triggerRate = 0;
  chatState.skipNextTurn = true;

  await lifecycle.stageDiceRoll({});
  assert.equal(chatState.skipNextTurn, false, '手掷必须自动取消「跳过下轮」');
  const armed = lifecycle.getArmedRoll();

  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  const pending = lifecycle.getPendingTurn();
  assert.equal(pending?.decision?.diceDecision?.roll, armed.roll, '触发率为 0 也绝不能吞掉挂起骰');

  lifecycle.clearLiveCue('stopped');
  lifecycle.toggleSkipNextTurn();
  assert.equal(chatState.skipNextTurn, true);
  assert.equal(chatState.stagedRoll, null, '开启跳过下轮必须清空挂起槽');
  assert.equal(lifecycle.getArmedRoll(), null);
});

test('B4 切聊清零：切换聊天后挂起槽不得串台', async () => {
  const { host, lifecycle } = await setup();
  await lifecycle.stageDiceRoll({});
  assert.ok(lifecycle.getArmedRoll()?.roll != null);

  // 与 index.js 的 CHAT_CHANGED 顺序一致：新聊天 + 清内存 + 失效缓存。
  host.chatId = 'chat-B';
  host.chatMetadata = {};
  invalidateChatStateCache();
  lifecycle.clearLiveCue('chat_changed');
  lifecycle.resetTransient();
  lifecycle.resetTurnMemory();

  assert.equal(lifecycle.getArmedRoll(), null, '切聊必须清空挂起槽，严防串台');
});

test('B5 删楼保活：删楼只回退「本轮生效」，绝不清空已挂起的下轮手掷', async () => {
  const { host, lifecycle } = await setup();
  isolateCardTrack(host);

  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  host.chat.push({ is_user: false, mes: '第一轮回复' });
  await lifecycle.commitReceivedMessage(1);
  assert.equal(lifecycle.getLastTurnReport().status, 'injected');

  await lifecycle.stageDiceRoll({});
  const armed = lifecycle.getArmedRoll();
  assert.ok(armed?.roll != null);

  host.chat.pop();
  lifecycle.reconcileAfterMessageDeleted();
  assert.equal(lifecycle.getLastTurnReport().status, 'never', '删楼必须回退本轮视图');
  assert.equal(lifecycle.getArmedRoll()?.roll, armed.roll, '删楼绝不清空已挂起的下轮手掷');
});

test('B6 内联掷骰优先当次发送，且不残留/不核销挂起槽', async () => {
  const { host, lifecycle } = await setup();
  await lifecycle.stageDiceRoll({});
  const armed = lifecycle.getArmedRoll();

  host.chat.push({ is_user: true, mes: '我压低声音 [r+5:观察]' });
  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  const pending = lifecycle.getPendingTurn();
  assert.equal(pending?.decision?.diceDecision?.intent, '观察', '内联骰必须优先作用于当次发送');

  host.chat.push({ is_user: false, mes: '回复' });
  await lifecycle.commitReceivedMessage(host.chat.length - 1);
  assert.equal(lifecycle.getArmedRoll()?.roll, armed.roll, '内联骰不得顺手核销挂起槽');
});

/**
 * 只留一个题材 + 事件卡 100%：让「本轮生效」稳定出现。
 * 6 轨改为独立并行后，全关并不等于必定有产出，会让本用例变成偶发空抽。
 */
function isolateCardTrack(host) {
  const chatState = getChatState(host);
  chatState.blocks = Object.fromEntries(MODULE_ORDER.map((m) => [m.id, 'off']));
  chatState.blocks.banter_turn = 'x1';
  const gs = getGlobalSettings(host);
  gs.dailyModuleRates = { ...gs.dailyModuleRates, cards: 1 };
}
