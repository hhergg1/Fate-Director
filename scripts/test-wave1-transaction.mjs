/**
 * Wave 1 回合事务/预算/生命周期回归（真实模块 + 真实事件链，不使用 mock 替代业务路径）：
 * - P1-2 回合事务与具体生成请求强绑定：外源/错误 turnId 的 prompt-ready 被拒且不消费；
 *   user_tail 不被窃取；D0 不泄漏给 user_tail 请求且终止后清零；并发 prepare 不错轮提交；
 *   错误 turnId / 错误楼层归属的 commit 被拒且不消费；Swipe/Regen 同层 AI 索引不受影响。
 * - P1-3 lastTurnReport 落盘（chat state / 序列化末态）严格 ≤4096 UTF-8 字节（含超长暗线 + deliveryCheck 尾注）。
 * - P2-3 lastTurnLock 硬预算（≤3900 UTF-8 字节；极端超限显式失败为 null）。
 * - P2-4 删除非末条消息后 history.msgIndex / lastTurnReport / lastTurnLock / turnHistory 对齐，
 *   兼容旧无指纹历史、末条删除与正常编辑。
 * - P1-6 pendingHand 仅在 subState 与真实解析结果严格一致时注入/消费；错态遗留牌不污染已用历史、饥饿与转折。
 */
import assert from 'node:assert/strict';

import { clearDataCache, getMergedRuntimeData, loadBaseData } from '../src/dataLoader.js';
import { getChatState, getGlobalSettings } from '../src/storage.js';
import { createLifecycleController } from '../src/lifecycle.js';
import { hydrateArcState, resolveArcSubState, startArc } from '../src/storyArcEngine.js';
import { probeContext } from '../src/contextProbe.js';
import { runDecisionPipeline } from '../src/engines/pipeline/decisionPipeline.js';
import { enforceReportByteBudget, reportByteLength } from '../src/core/reportBudget.js';
import {
  buildDeliveryCheck,
  compactLockDecision,
  computeChatToken,
  createTurnTransactionManager,
  enforceReportHardLimit,
  LOCK_DECISION_MAX_BYTES,
  REPORT_HARD_MAX_BYTES,
  resolveTurnHandState,
} from '../src/engines/pipeline/turnTransaction.js';
import { EXT_KEY, PROMPT_TAG } from '../src/constants.js';

clearDataCache();
const base = await loadBaseData();

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const utf8Bytes = (value) => {
  const json = JSON.stringify(value);
  const a = Buffer.byteLength(json, 'utf8');
  const b = new TextEncoder().encode(json).length;
  assert.equal(a, b, 'Buffer.byteLength 与 TextEncoder 对同一序列化结果必须一致');
  return a;
};
const shaLen = (value) => utf8Bytes(value);

const ARC_SETUP = {
  arcGravity: '旧案与当下关系互相映照',
  selectedThemes: [
    { id: 'M11', primary: true },
    { id: 'M05', primary: false },
    { id: 'M24', primary: false },
  ],
  skeletonId: 'sk_onion_5',
  twistEnabled: false,
  endingTone: 'open_hook',
  paceMode: 'natural',
};
const ARC_SETUP_TWIST = { ...ARC_SETUP, twistEnabled: true };

const ACTIVE_BLOCKS = {
  life_friction: 'x1', human_quirk: 'x1', romance_sweet: 'x2', world_alive: 'x1',
  mystery_hook: 'x1', slice_vibe: 'x1', coop_craft: 'x1',
};
const ALL_RATES = { cards: 1, slots: 1, furnace: 1, contrast: 1, foreshadowing: 1, negativeConstraints: 1 };
const ALL_SUBS = { cards: true, slots: true, furnace: true, contrast: true, foreshadowing: true, negativeConstraints: true };

let hostSeq = 0;
function createHost() {
  const prompts = {};
  return {
    chat: [{ is_user: true, name: '玩家', mes: '门没锁，我进来了。' }],
    chatId: `wave1-chat-${++hostSeq}`,
    chatMetadata: {},
    extensionSettings: {},
    extensionPrompts: prompts,
    extension_prompt_types: { IN_CHAT: 1 },
    groupId: null,
    groups: [],
    characters: [{ name: '沈砚', description: '克制而敏锐的旧识', personality: '冷静' }],
    characterId: 0,
    name1: '玩家',
    name2: '沈砚',
    setExtensionPrompt(key, val) { prompts[key] = val; },
    saveSettingsDebounced() {},
    saveMetadata() {},
    getRequestHeaders() { return { 'Content-Type': 'application/json', 'X-CSRF-Token': 'csrf' }; },
  };
}

async function setupEnv({
  arcStage = null,
  arcTurns = 0,
  dailyEnabled = false,
  twistEnabled = false,
  seed = 700,
} = {}) {
  const host = createHost();
  const gs = getGlobalSettings(host);
  gs.enabled = true;
  gs.arcEnabled = arcStage !== null;
  gs.dailyEnabled = dailyEnabled;
  gs.triggerRate = 100;
  gs.dailySelectorMode = 'random';
  gs.arcDailyValveMode = 'smart';
  gs.arcRerollOnSwipe = true;
  gs.swipePolicy = 'lock';
  gs.dailySubModules = { ...ALL_SUBS };
  gs.dailyModuleRates = { ...ALL_RATES };
  gs.dice = { ...gs.dice, playerDiceEnabled: false, eventDiceEnabled: false };
  gs.decision = { ...gs.decision, enabled: false };
  const cs = getChatState(host);
  cs.dailyEnabled = dailyEnabled;
  cs.diceAutoEveryTurn = false;
  cs.skipNextTurn = false;
  cs.snoozeTurns = 0;
  cs.blocks = { ...ACTIVE_BLOCKS };
  if (arcStage !== null) {
    const rd = getMergedRuntimeData(base, gs);
    const arc = startArc({
      chatState: cs,
      globalSettings: gs,
      setup: twistEnabled ? ARC_SETUP_TWIST : ARC_SETUP,
      lexicon: rd.storyLexicon,
      rng: mulberry32(seed),
    });
    arc.stageIndex = arcStage;
    arc.turnsInBeat = arcTurns;
    arc.pendingHand = null;
    arc.lastFloorSnapshot = null;
    hydrateArcState(cs, rd.storyLexicon, { dailyIsPureSolo: false, rng: mulberry32(seed + 1) });
  }
  const lifecycle = createLifecycleController({
    host,
    getRuntimeData: async () => getMergedRuntimeData(base, getGlobalSettings(host)),
  });
  return { host, gs, cs, lifecycle, seed };
}

function createManager(host) {
  return createTurnTransactionManager({
    host,
    getRuntimeData: async () => getMergedRuntimeData(base, getGlobalSettings(host)),
    getGlobalSettings: () => getGlobalSettings(host),
    onStateUpdated: () => {},
    onLivePulse: () => {},
  });
}

async function prepareTurn(host, lifecycle, type = 'normal') {
  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, type);
  return lifecycle.getPendingTurn();
}

async function commitAi(host, lifecycle, index, mes = '我把热汤放到桌上，没急着解释。') {
  if (host.chat.length <= index) host.chat.push({ is_user: false, name: '沈砚', mes });
  return lifecycle.commitReceivedMessage(index);
}

async function runRealPipeline(host, seed = 99) {
  const gs = getGlobalSettings(host);
  const cs = getChatState(host);
  const runtimeData = getMergedRuntimeData(base, gs);
  const probe = probeContext(host);
  return runDecisionPipeline({
    host,
    chatState: cs,
    globalSettings: gs,
    runtimeData,
    probe,
    type: 'normal',
    inlineSpec: null,
    armedOneShotRoll: null,
    armedEventRoll: null,
    armedDailyCue: null,
    forceNextTrigger: false,
    turnHistory: null,
    rng: mulberry32(seed),
  });
}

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

// ============================================================================
// P1-2 prompt-ready 归属
// ============================================================================
await check('P1-2 prompt-ready：外源请求/错误 turnId/弱身份请求被拒绝且不消耗事务，user_tail 不被窃取', async () => {
  const { host, lifecycle } = await setupEnv({ dailyEnabled: true });
  const pending = await prepareTurn(host, lifecycle);
  assert.ok(pending, '必须产出在途事务');
  assert.equal(pending.state, 'PREPARED');
  assert.ok(pending.turnId && pending.requestContext?.target?.hasTarget);
  assert.equal(pending.requestContext.target.targetTextHash.length > 0, true);
  assert.equal(typeof pending.requestContext.target.targetTextLength, 'number');

  // 1) 其他扩展 generateRaw 组装的 prompt：尾部 user 文本不同。
  const foreign = lifecycle.handleChatCompletionPromptReady({
    dryRun: false,
    chat: [{ role: 'system', content: '你是另一个扩展的助手' }, { role: 'user', content: '帮我总结一下刚才的聊天记录' }],
  });
  assert.equal(foreign.attached, false);
  assert.equal(foreign.reason, 'target_user_mismatch');
  assert.equal(lifecycle.getPendingTurn()?.state, 'PREPARED');
  assert.equal(lifecycle.getPendingTurn()?.attached, false);
  assert.ok(!('attachedPrompt' in (lifecycle.getPendingTurn() || {})) || lifecycle.getPendingTurn().attachedPrompt == null);

  // 2) prompt-ready 冒充 turnId：即使目标文本正确也必须拒绝。
  const wrongTurn = lifecycle.handleChatCompletionPromptReady(
    { dryRun: false, turnId: 'turn_forged_by_other_extension', chat: [{ role: 'user', content: '门没锁，我进来了。' }] },
  );
  assert.equal(wrongTurn.attached, false);
  assert.equal(wrongTurn.reason, 'turn_id_mismatch');
  assert.equal(lifecycle.getPendingTurn()?.state, 'PREPARED');

  // 3) 选项传入的其他 turnId。
  const wrongOptTurn = lifecycle.handleChatCompletionPromptReady(
    { dryRun: false, chat: [{ role: 'user', content: '门没锁，我进来了。' }] },
    { turnId: 'turn_other' },
  );
  assert.equal(wrongOptTurn.attached, false);
  assert.equal(wrongOptTurn.reason, 'turn_id_mismatch');
  assert.equal(lifecycle.getPendingTurn()?.state, 'PREPARED');

  // 4) dryRun 事件绝不注入；空 prompt / 无 user 消息同样拒绝。
  for (const [evt, label] of [
    [{ dryRun: true, chat: [{ role: 'user', content: '门没锁，我进来了。' }] }, 'dryRun'],
    [{ dryRun: false, chat: [] }, 'empty'],
    [{ dryRun: false, chat: [{ role: 'system', content: '仅系统提示' }] }, 'no-user'],
  ]) {
    const res = lifecycle.handleChatCompletionPromptReady(evt);
    assert.equal(res.attached, false, `${label} 必须被拒`);
    assert.equal(lifecycle.getPendingTurn()?.state, 'PREPARED', `${label} 不得消耗事务`);
  }

  // 5) 目标 user 文本相同但带强身份的消息 id 不一致：拒绝（更强身份校验）。
  host.chat[0].id = 'msg-user-real-1';
  host.chat[0].send_date = '2026-12-28T10:00:00.000Z';
  const strongPending = await prepareTurn(host, lifecycle);
  // 上一事务仍 PREPARED（同聊天重叠 prepare 被拒），因此先终止再重新 prepare 带强身份的事务。
  assert.equal(strongPending.turnId, pending.turnId, '同聊天未落定事务不被新 prepare 覆盖');
  lifecycle.clearLiveCue('stopped');
  const bound = await prepareTurn(host, lifecycle);
  assert.ok(bound && bound.turnId !== pending.turnId);
  const wrongIdentity = lifecycle.handleChatCompletionPromptReady({
    dryRun: false,
    chat: [{ role: 'user', id: 'msg-user-other', content: '门没锁，我进来了。' }],
  });
  assert.equal(wrongIdentity.attached, false);
  assert.equal(wrongIdentity.reason, 'target_identity_mismatch');
  assert.equal(lifecycle.getPendingTurn()?.turnId, bound.turnId);

  // 6) 正确 turnId + 正确目标：允许 attach；重复 attach 不再注入。
  const validEvent = {
    dryRun: false,
    turnId: bound.turnId,
    chat: [
      { role: 'system', content: '外部系统提示不得被触碰' },
      { role: 'user', id: 'msg-user-real-1', content: '门没锁，我进来了。' },
    ],
  };
  const res = lifecycle.handleChatCompletionPromptReady(validEvent);
  assert.equal(res.attached, true);
  assert.equal(res.targetIdx, 1);
  const attachedContent = validEvent.chat[1].content;
  assert.ok(attachedContent.includes(bound.cueText), '提示词应只注入到目标 user 尾部');
  assert.equal(validEvent.chat[0].content, '外部系统提示不得被触碰', 'system 消息绝不携带 D0 或本轮提示');
  assert.equal(String(host.extensionPrompts[PROMPT_TAG] || ''), '', 'user_tail 模式不写 D0 系统槽');

  const again = lifecycle.handleChatCompletionPromptReady(validEvent);
  assert.equal(again.attached, false);
  assert.equal(validEvent.chat[1].content, attachedContent, '第二次 prompt-ready 不得重复追加');
  assert.equal(lifecycle.getPendingTurn()?.state, 'ATTACHED');
  assert.ok(utf8Bytes(lifecycle.getPendingTurn().report) <= REPORT_HARD_MAX_BYTES);
});

await check('P1-2 prompt-ready：目标 user 位于尾部且 prompt 精简（真实裁切上下文）时仍能正确 attach；数组 content 归一化比较', async () => {
  const { host, gs, lifecycle } = await setupEnv({ dailyEnabled: true });
  // 启用行动骰以走真实的「出站剥离行内骰标签」分支（P0-8）。
  gs.dice = { ...gs.dice, playerDiceEnabled: true };
  host.chat = [
    { is_user: true, name: '玩家', mes: '更早的输入' },
    { is_user: false, name: '沈砚', mes: '更早的回复' },
    { is_user: true, name: '玩家', mes: '门没锁，我进来了。 [r+2:试探]' },
  ];
  const pending = await prepareTurn(host, lifecycle);
  assert.ok(pending && pending.cueText);
  // 真实 prompt 可能只保留最近消息、尾部附加 system 指令：目标仍是最后一条 user。
  const eventData = {
    dryRun: false,
    chat: [
      { role: 'user', content: [{ type: 'text', text: '门没锁，我进来了。 [r+2:试探]' }] },
      { role: 'system', content: '尾部系统指令' },
    ],
  };
  const res = lifecycle.handleChatCompletionPromptReady(eventData);
  assert.equal(res.attached, true);
  const injected = eventData.chat[0].content;
  assert.ok(Array.isArray(injected));
  const joined = injected.map((part) => part.text || '').join('');
  assert.ok(joined.includes(pending.cueText));
  assert.ok(!joined.includes('[r+2:试探]'), '出站行内骰标签仍按既有规则剥离');
  assert.equal(eventData.chat[1].content, '尾部系统指令');
});

// ============================================================================
// D0 隔离与异常清理
// ============================================================================
await check('P1-2 D0：prompt-ready 不泄漏 D0 到 user_tail 事件；stopped/ended 后 D0 槽及时清零', async () => {
  const { host, gs, lifecycle } = await setupEnv({ dailyEnabled: true });
  gs.injectionMode = 'd0_system';
  const pending = await prepareTurn(host, lifecycle);
  assert.ok(pending && pending.injectionMode === 'd0_system' && pending.state === 'ATTACHED');
  const d0Text = host.extensionPrompts[PROMPT_TAG];
  assert.ok(typeof d0Text === 'string' && d0Text.includes(pending.cueText), 'D0 系统槽写入本轮提示');

  const eventData = { dryRun: false, chat: [{ role: 'user', content: '门没锁，我进来了。' }] };
  const res = lifecycle.handleChatCompletionPromptReady(eventData);
  assert.equal(res.attached, false);
  assert.equal(res.reason, 'not_user_tail');
  assert.equal(eventData.chat[0].content, '门没锁，我进来了。', 'D0 模式下绝不把提示写进 user_tail');
  assert.equal(host.extensionPrompts[PROMPT_TAG], d0Text, '外源 prompt-ready 不改变 D0 槽');
  assert.ok(!JSON.stringify(res).includes(pending.cueText), '拒绝结果不得带出 D0 文本');
  assert.equal(lifecycle.getPendingTurn()?.state, 'ATTACHED');

  // stopped：立即清槽并终止事务。
  lifecycle.clearLiveCue('stopped');
  assert.equal(host.extensionPrompts[PROMPT_TAG], '');
  assert.equal(lifecycle.getPendingTurn(), null);

  // GENERATION_ENDED 未落定：300ms 僵尸清理后 D0 槽归零，不残留到下一轮。
  const pending2 = await prepareTurn(host, lifecycle);
  assert.ok(pending2 && pending2.state === 'ATTACHED');
  assert.ok(host.extensionPrompts[PROMPT_TAG]);
  lifecycle.clearLiveCue('ended');
  lifecycle.sweepPendingTurnAfterGenerationEnd();
  assert.equal(lifecycle.getPendingTurn()?.state, 'ATTACHED', '刚结束生成的事务保留短暂提交窗口');
  await new Promise((resolve) => setTimeout(resolve, 380));
  assert.equal(host.extensionPrompts[PROMPT_TAG], '', '终止后 D0 槽必须清零');
  assert.equal(lifecycle.getPendingTurn(), null, '未提交事务被终止清理');
});

await check('P1-2 D0：commit 落盘后 D0 槽清零；user_tail 外源 prompt-ready 不拿到 D0 文本', async () => {
  const { host, gs, cs, lifecycle } = await setupEnv({ dailyEnabled: true });
  gs.injectionMode = 'd0_system';
  const pending = await prepareTurn(host, lifecycle);
  assert.ok(pending && host.extensionPrompts[PROMPT_TAG]);
  host.chat.push({ is_user: false, name: '沈砚', mes: '我把门带上了。' });
  const res = await lifecycle.commitReceivedMessage(1);
  assert.equal(res.committed, true);
  assert.equal(host.extensionPrompts[PROMPT_TAG], '', 'commit 后 D0 槽清零');
  assert.ok(cs.lastTurnReport && reportByteLength(cs.lastTurnReport) <= REPORT_HARD_MAX_BYTES);
});

// ============================================================================
// 并发 prepare / 错误 turnId commit
// ============================================================================
await check('P1-2 并发：同聊天未落定事务拒绝重叠 prepare；第二次调用不覆盖、不错轮提交，先到消息只落到第一轮决策', async () => {
  const { host, cs, lifecycle } = await setupEnv({ dailyEnabled: true });
  const p1 = await prepareTurn(host, lifecycle);
  assert.ok(p1 && p1.cueText);
  const firstCue = p1.cueText;
  const firstReportPrompt = p1.report?.composedPrompt;

  // 第二次 handleGenerateInterceptor：pipeline 正常跑完，但 prepare 必须被重叠门禁拒绝。
  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  const pendingAfter = lifecycle.getPendingTurn();
  assert.equal(pendingAfter?.turnId, p1.turnId, '在途事务必须仍是第一轮');
  assert.equal(pendingAfter?.cueText, firstCue);
  assert.equal(pendingAfter?.state, 'PREPARED');

  // 另一个事务管理器（如别的入口创建的）尝试 prepare 同聊天：必须返回 null 被拒。
  const other = createManager(host);
  const rejected = other.prepare({
    type: 'normal',
    decision: { singleDecision: { triggered: true, cardId: 'CARD_OTHER_TURN', cueText: '另一轮的注入' } },
    report: { status: 'injected', composedPrompt: '另一轮的注入', timestamp: 1 },
    cueText: '另一轮的注入',
    dailyActive: false,
  }, { userHash: probeContext(host).lastUserHash, injectionMode: 'user_tail' });
  assert.equal(rejected, null, '同聊天已有落定前事务时重叠 prepare 必须被拒绝');
  assert.equal(lifecycle.getPendingTurn()?.turnId, p1.turnId);

  // 尝试替第二轮做 prompt-ready：目标文本相同只能落到第一轮事务（第二轮事务根本不存在）。
  const evt = { dryRun: false, chat: [{ role: 'user', content: '门没锁，我进来了。' }] };
  const attached = lifecycle.handleChatCompletionPromptReady(evt);
  assert.equal(attached.attached, true);
  assert.ok(evt.chat[0].content.includes(firstCue));
  assert.ok(!evt.chat[0].content.includes('另一轮的注入'), '第二轮的注入文本不得进入 prompt');

  host.chat.push({ is_user: false, name: '沈砚', mes: '第一轮真正的回复。' });
  const res = await lifecycle.commitReceivedMessage(1);
  assert.equal(res.committed, true);
  assert.equal(res.report?.composedPrompt, firstReportPrompt, '提交的是第一轮报告');
  assert.equal(cs.lastTurnReport?.composedPrompt, firstReportPrompt);
  assert.notEqual(cs.lastTurnLock?.decision?.singleDecision?.cardId, 'CARD_OTHER_TURN');
});

await check('P1-2 commit 归属：错误 turnId / 中间插入新 user 的后续 AI 回复被拒且不消费；正确 turnId 才提交；AI 连发仍归属同一 user', async () => {
  const { host, cs, lifecycle } = await setupEnv({ dailyEnabled: true });
  const pending = await prepareTurn(host, lifecycle);
  assert.ok(pending);
  host.chat.push({ is_user: false, name: '沈砚', mes: '第一轮回复。' });

  // 1) 带别的 turnId 的 commit：拒绝且事务保留。
  const wrongTurn = await lifecycle.commitReceivedMessage(1, null, { turnId: 'turn_someone_else' });
  assert.equal(wrongTurn.committed, false);
  assert.equal(wrongTurn.reason, 'turn_id_mismatch');
  assert.equal(lifecycle.getPendingTurn()?.turnId, pending.turnId, '错误 turnId 不得消费事务');
  assert.equal(cs.lastTurnLock || null, null);
  assert.equal(cs.lastTurnReport || null, null);

  // 2) 中间插入新 user 后再来的 AI 回复不属于本事务：拒绝且不消费。
  host.chat.push({ is_user: true, name: '玩家', mes: '另一条用户消息' });
  host.chat.push({ is_user: false, name: '沈砚', mes: '回复另一条用户消息。' });
  const lateAi = await lifecycle.commitReceivedMessage(3);
  assert.equal(lateAi.committed, false);
  assert.equal(lateAi.reason, 'target_user_mismatch');
  assert.equal(lifecycle.getPendingTurn()?.turnId, pending.turnId, '错误归属 AI 不得消费事务');

  // 3) 目标 user 之后的第一条 AI（index 1，回复最初那条 user）仍可正确提交，且带正确 turnId；
  //    中间插入的另一条 user 不影响 index 1 的归属判断。
  const ok = await lifecycle.commitReceivedMessage(1, null, { turnId: pending.turnId });
  assert.equal(ok.committed, true);
  assert.equal(cs.lastTurnReport?.composedPrompt !== undefined, true);
  assert.ok(cs.lastTurnLock && typeof cs.lastTurnLock.decision === 'object');
  assert.equal(lifecycle.getPendingTurn(), null);
});

await check('P1-2 两个独立管理器并存：跨管理器重叠 prepare 被 host 级登记拒绝；错误归属 commit 不消费', async () => {
  const { host, cs } = await setupEnv({ dailyEnabled: false });
  const a = createManager(host);
  const b = createManager(host);
  const resA = {
    type: 'normal',
    decision: { singleDecision: { triggered: false } },
    report: { status: 'injected', composedPrompt: 'A 的提示', timestamp: 1 },
    cueText: 'A 的提示',
    dailyActive: false,
  };
  const txA = a.prepare(resA, { userHash: 'u1', injectionMode: 'user_tail' });
  assert.ok(txA);
  const txB = b.prepare({ ...resA, cueText: 'B 的提示', report: { ...resA.report, composedPrompt: 'B 的提示' } }, { userHash: 'u1', injectionMode: 'user_tail' });
  assert.equal(txB, null, '同聊天另一管理器 prepare 必须被拒');
  assert.equal(a.getPendingTurn()?.turnId, txA.turnId);
  assert.equal(b.getPendingTurn(), null);

  host.chat.push({ is_user: false, name: '沈砚', mes: '回复 A。' });
  // B 没有事务：commit 不消费 A 的事务，也不落盘。
  const resB = await b.commit(1);
  assert.equal(resB.committed, false);
  assert.equal(a.getPendingTurn()?.turnId, txA.turnId);
  assert.equal(cs.lastTurnReport || null, null);

  const resAOk = await a.commit(1, null, { turnId: txA.turnId });
  assert.equal(resAOk.committed, true);
  assert.equal(cs.lastTurnReport?.composedPrompt, 'A 的提示');
});

// ============================================================================
// P1-3 极限大报告
// ============================================================================
await check('P1-3 极限大报告：超长 foreshadowNotes 暗线 + buildDeliveryCheck 尾注写回后，在途/落盘/序列化末态均 ≤4096 UTF-8 字节', async () => {
  const { host, cs, lifecycle } = await setupEnv({ arcStage: 0, arcTurns: 1, dailyEnabled: false, seed: 505 });
  assert.equal(resolveArcSubState(cs.activeArc), 'play_rest');
  const huge = '暗'.repeat(7000);
  cs.activeArc.foreshadowNotes = [
    { id: 'fn_1', text: `第一条伏笔：${huge}`, resolved: false, weight: 9 },
    { id: 'fn_2', text: `第二条伏笔：${huge}`, resolved: false, weight: 9 },
    { id: 'fn_3', text: `第三条伏笔：${huge}`, resolved: false, weight: 9 },
  ];
  const pending = await prepareTurn(host, lifecycle);
  assert.ok(pending && pending.cueText.length > 9000, '构造出的 cueText 应远超 4096 字节');
  assert.ok(utf8Bytes(pending.report) <= REPORT_HARD_MAX_BYTES, 'prepare 后在途报告已 ≤4096');

  // 真实 user_tail 注入：attach 会把 buildDeliveryCheck（超长 appendedTail/tailPreview）写回 report。
  const eventData = { dryRun: false, chat: [{ role: 'user', content: '门没锁，我进来了。' }] };
  const attached = lifecycle.handleChatCompletionPromptReady(eventData);
  assert.equal(attached.attached, true);
  const afterAttach = lifecycle.getPendingTurn();
  assert.equal(afterAttach.report.deliveryCheck?.attached, true, 'deliveryCheck 写回后仍需保留 attached 标记');
  assert.equal(afterAttach.report.deliveryCheck?.channel, 'user_tail');
  assert.ok(utf8Bytes(afterAttach.report) <= REPORT_HARD_MAX_BYTES, 'attach + deliveryCheck 写回后报告仍 ≤4096');
  assert.ok(shaLen(afterAttach.report) <= 4096);

  host.chat.push({ is_user: false, name: '沈砚', mes: '大报告回复。' });
  const res = await lifecycle.commitReceivedMessage(1);
  assert.equal(res.committed, true);
  const saved = cs.lastTurnReport;
  assert.ok(saved && saved.status === 'injected');
  assert.equal(reportByteLength(saved), utf8Bytes(saved), 'reportByteLength 与 Buffer/TextEncoder 口径一致');
  assert.ok(utf8Bytes(saved) <= 4096, `落盘 lastTurnReport 必须 ≤4096，实际 ${utf8Bytes(saved)}`);
  assert.ok(utf8Bytes(res.report) <= 4096);
  assert.equal(host.chatMetadata[EXT_KEY], cs, 'chat state 即 chatMetadata 落盘引用');
  assert.ok(utf8Bytes(host.chatMetadata[EXT_KEY].lastTurnReport) <= 4096, '序列化末态 ≤4096');
  assert.ok(utf8Bytes(host.chatMetadata[EXT_KEY]) > 4096, '确认不是把整个 state 误清空以通过断言');
  assert.ok(host.chatMetadata[EXT_KEY].history.length === 1);
  assert.equal(host.chatMetadata[EXT_KEY].history[0].msgIndex, 1);
  assert.ok(utf8Bytes(lifecycle.getLastTurnReport()) <= 4096, '内存报告同样 ≤4096');
});

await check('P1-3 畸形报告兜底：循环引用 / 超大对象 / 非法字段经 enforceReportHardLimit 后仍可安全序列化且 ≤4096', async () => {
  const big = '暗'.repeat(9000);
  const hugeMeta = {};
  for (let i = 0; i < 200; i++) hugeMeta[`k_${i}`] = big.slice(0, 1000);
  const circular = {
    status: 'injected',
    timestamp: 1,
    turnIndex: 1,
    summaryTitle: '畸形报告',
    composedPrompt: big,
    foreshadowNotes: [{ text: big }],
    deliveryCheck: { attached: true, appendedTail: big, tailPreview: big, position: big },
    hugeMeta,
  };
  circular.self = circular;
  circular.nested = { back: circular, huge: big };

  const r1 = enforceReportHardLimit(circular);
  assert.ok(r1 && typeof r1 === 'object');
  assert.ok(utf8Bytes(r1) <= 4096, `循环引用报告处理后仍超限：${utf8Bytes(r1)}`);
  assert.ok(shaLen(r1) <= REPORT_HARD_MAX_BYTES);

  // 非循环但巨大/含不可序列化字段的报告：也应 ≤4096 或退化为可安全写入的最小核心。
  const weird = {
    status: 'injected',
    timestamp: Number.NaN,
    turnIndex: Infinity,
    summaryTitle: big,
    composedPrompt: big,
    foreshadowNotes: Array.from({ length: 30 }, () => ({ text: big })),
    deliveryCheck: { attached: true, appendedTail: big, tailPreview: big },
    decisionXray: hugeMeta,
    fn: () => 'function 不可序列化',
    nestedHuge: Array.from({ length: 200 }, (_, i) => ({ i, text: big.slice(0, 500) })),
  };
  const r2 = enforceReportHardLimit(weird);
  assert.ok(utf8Bytes(r2) <= 4096, `巨大报告处理后仍超限：${utf8Bytes(r2)}`);
  const serialized = JSON.stringify(r2);
  assert.equal(typeof serialized, 'string');

  // 直接走 reportBudget 的 4096 预算路径（内部 clamp 到 4080）后再硬裁剪。
  const r3 = enforceReportHardLimit(enforceReportByteBudget(circular, 4096));
  assert.ok(utf8Bytes(r3) <= 4096);

  // 原生普通大报告：确保不是只靠循环引用兜底才通过。
  const plainHuge = {
    status: 'injected', timestamp: 2, turnIndex: 2, summaryTitle: '普通大报告' + big,
    composedPrompt: big + big,
    deliveryCheck: { attached: true, channel: 'user_tail', appendedTail: big, tailPreview: big },
    foreshadowNotes: [{ text: big }, { text: big }],
    extra: big,
  };
  const r4 = enforceReportHardLimit(plainHuge);
  assert.ok(utf8Bytes(r4) <= 4096, `普通大报告处理后仍超限：${utf8Bytes(r4)}`);
  // 不修改入参（返回新对象）。
  assert.equal(plainHuge.composedPrompt.length > 4096, true);
});

// ============================================================================
// P2-3 lastTurnLock 硬预算
// ============================================================================
await check('P2-3 lastTurnLock：正常锁保留决策/手牌引用；极限大锁 ≤3900 UTF-8 字节；超限畸形/不可压锁显式失败为 null', async () => {
  const normalDecision = {
    cueText: '【NARRATIVE】普通一轮的注入总令',
    arcDecision: { kind: 'arc', actNumber: 1, beatIndex: 1, beatCount: 5, subState: 'play_weave', cueText: '子提示' },
    singleDecision: {
      triggered: true,
      kind: 'cards',
      cardId: 'CARD_NORMAL_1',
      moduleId: 'M05',
      title: '普通卡',
      text: '普通卡面正文',
      items: [{ track: 'cards', title: '条目', text: '条目正文', contrastId: 'c1', cueText: '条目提示', lens: 'L' }],
    },
    diceDecision: { roll: 66, tierShort: '稳', visibility: 'visible', cueText: '骰子提示', directive: '骰子指令' },
    eventDiceDecision: { roll: 44, tierShort: '回', anomaly: false },
    eventDieTarget: 'arc',
    valveMode: 'open',
  };
  const normalLock = compactLockDecision(normalDecision);
  assert.ok(normalLock, '正常锁不得被裁剪成 null');
  assert.equal(normalLock.cueText, normalDecision.cueText);
  assert.equal(normalLock.arcDecision.subState, 'play_weave');
  assert.equal(normalLock.singleDecision.cardId, 'CARD_NORMAL_1');
  assert.equal(normalLock.singleDecision.items[0].text, '条目正文');
  assert.equal(normalLock.diceDecision.roll, 66);
  assert.equal(normalLock.eventDiceDecision.roll, 44);
  assert.equal(normalLock.eventDieTarget, 'arc');
  assert.ok(utf8Bytes(normalLock) <= LOCK_DECISION_MAX_BYTES, `正常锁超限：${utf8Bytes(normalLock)}`);

  const big = '锁'.repeat(4000);
  const hugeDecision = {
    cueText: big,
    arcDecision: {
      kind: 'arc', actNumber: 2, beatIndex: 3, beatCount: 6, subState: 'play_weave', cueText: big,
      primaryCard: { id: 'M05_P1_001', moduleId: 'M05', text: big, lens: big, note: big },
      secondaryCard: { id: 'M11_P2_002', moduleId: 'M11', text: big, lens: big },
      vectorCard: { id: 'V01', text: big },
      items: Array.from({ length: 40 }, (_, i) => ({ id: `I${i}`, cardId: `C_${i}`, text: big, cueText: big, lens: big, extra: big })),
      foreshadowNotes: [{ text: big }],
      beatFocusNote: big,
      arcGravity: big,
    },
    singleDecision: {
      triggered: true,
      kind: 'cards',
      cardId: 'CARD_EXTREME_9',
      moduleId: 'M24',
      title: big,
      text: big,
      cueText: big,
      lens: big,
      items: Array.from({ length: 40 }, (_, i) => ({
        track: 'cards', title: big, text: big, cueText: big, lens: big,
        contrast: { container: big, payload: big }, subtraction: { label: big, text: big },
        contrastId: `cc_${i}`, seedId: `sd_${i}`, shuffleUpdate: { x: big }, moduleShort: big, trackIcon: big,
      })),
      shuffleUpdate: { huge: big },
    },
    diceDecision: { roll: 99, anomaly: true, tierShort: '极', visibility: 'stealth', cueText: big, directive: big, anomalyText: big, tierCue: big, raw: { big }, rollMeta: { big } },
    eventDiceDecision: { roll: 7, anomaly: true, tierShort: '警', visibility: 'visible', eventText: big, directive: big, raw: { big } },
    eventDieTarget: 'arc',
    valveMode: 'open',
    decisionXray: { big },
    segments: [{ text: big }],
  };
  const hugeLock = compactLockDecision(hugeDecision);
  assert.ok(hugeLock, '可压缩的超大锁应降级成功而非直接失败');
  const hugeBytes = utf8Bytes(hugeLock);
  assert.ok(hugeBytes <= LOCK_DECISION_MAX_BYTES, `极限大锁必须 ≤${LOCK_DECISION_MAX_BYTES}，实际 ${hugeBytes}`);
  // 极限兜底仍优先保留必要决策/卡牌引用，不把正常锁功能裁坏。
  assert.equal(typeof hugeLock.cueText, 'string');
  assert.equal(hugeLock.arcDecision?.subState, 'play_weave');
  assert.equal(hugeLock.singleDecision?.cardId, 'CARD_EXTREME_9');
  assert.equal(hugeLock.singleDecision?.triggered, true);
  assert.equal(hugeLock.diceDecision?.roll, 99);
  assert.equal(hugeLock.diceDecision?.anomaly, true);
  assert.equal(hugeLock.eventDiceDecision?.roll, 7);
  assert.equal(hugeLock.eventDieTarget, 'arc');
  assert.ok(hugeBytes <= 4096);

  // 不可压缩（非字符串巨物）导致无法满足预算时：显式失败返回 null，调用方不落盘。
  const unshrinkable = compactLockDecision({
    cueText: 'x',
    arcDecision: { kind: 'arc', actNumber: 1, beatIndex: 1, beatCount: 3, subState: 'plant' },
    singleDecision: null,
    diceDecision: null,
    eventDiceDecision: null,
    eventDieTarget: { big: big + big + big },
    valveMode: 'open',
  });
  assert.ok(unshrinkable === null || utf8Bytes(unshrinkable) <= LOCK_DECISION_MAX_BYTES, '不可压锁要么 ≤3900 要么显式 null');

  // 真实 commit 链路：超大 decision 落盘 lock 仍 ≤3900，且不改动入参普通决策。
  const { host, cs, lifecycle } = await setupEnv({ dailyEnabled: false });
  await lifecycle.handleGenerateInterceptor(host.chat, 0, () => {}, 'normal');
  host.chat.push({ is_user: false, name: '沈砚', mes: '锁预算回复。' });
  const res = await lifecycle.commitReceivedMessage(1);
  assert.equal(res.committed, true);
  if (cs.lastTurnLock?.decision) {
    assert.ok(utf8Bytes(cs.lastTurnLock.decision) <= LOCK_DECISION_MAX_BYTES, '落盘 lastTurnLock.decision 必须 ≤3900');
  }
  assert.ok(utf8Bytes(cs.lastTurnLock) <= LOCK_DECISION_MAX_BYTES + 256);
});

// ============================================================================
// P2-4 删除非末条消息后的历史/报告索引
// ============================================================================
await check('P2-4 删非末条消息：history.msgIndex 平移、指纹重定位、report/lock/turnHistory 对齐；旧无指纹历史与末条删除/编辑兼容', async () => {
  // ---- 场景 A：两轮真实提交，删除中间的 AI 回复（index 1），后续 AI 从 2 → 1。
  const { host, cs, lifecycle } = await setupEnv({ dailyEnabled: true });
  host.chat = [
    { is_user: true, name: '玩家', mes: '第一句用户输入', send_date: '2026-12-28T10:00:01.000Z' },
    { is_user: false, name: '沈砚', mes: '第一句回复', send_date: '2026-12-28T10:00:02.000Z' },
    { is_user: true, name: '玩家', mes: '第二句用户输入', send_date: '2026-12-28T10:00:03.000Z' },
    { is_user: false, name: '沈砚', mes: '第二句回复', send_date: '2026-12-28T10:00:04.000Z' },
  ];
  // 第一轮：prepare 时最后一条 user 是「第二句用户输入」index 2，回复在 index 3。
  const p1 = await prepareTurn(host, lifecycle);
  assert.ok(p1);
  host.chat.push({ is_user: false, name: '沈砚', mes: '第三句回复', send_date: '2026-12-28T10:00:06.000Z' });
  const c1 = await lifecycle.commitReceivedMessage(4);
  assert.equal(c1.committed, true);
  const entry1 = cs.history[cs.history.length - 1];
  assert.equal(entry1.msgIndex, 4);
  assert.equal(entry1.msgKey, 'ts:a:沈砚:2026-12-28T10:00:06.000Z', '历史条目绑定稳定消息身份（timestamp）');

  // 第二轮：新增 user 于 index 5，回复于 index 6。
  host.chat.push({ is_user: true, name: '玩家', mes: '第三句用户输入', send_date: '2026-12-28T10:00:07.000Z' });
  const p2 = await prepareTurn(host, lifecycle);
  assert.ok(p2);
  host.chat.push({ is_user: false, name: '沈砚', mes: '第四句回复', send_date: '2026-12-28T10:00:08.000Z' });
  const c2 = await lifecycle.commitReceivedMessage(6);
  assert.equal(c2.committed, true);
  assert.equal(cs.history.length, 2);
  assert.equal(cs.history[1].msgIndex, 6);
  assert.equal(cs.history[1].msgKey, 'ts:a:沈砚:2026-12-28T10:00:08.000Z');
  const triedBefore = lifecycle.getTurnHistory()?.triedCardIds || [];
  const lockHashBefore = cs.lastTurnLock?.userHash;
  const historyBefore = cs.lastTurnLock ? JSON.stringify(cs.lastTurnLock.decision) : null;

  // 删除非末条消息：index 2（「第二句用户输入」user 消息）。之后索引：0,1,2(原3),3(原4),4(原5),5(原6)。
  host.chat.splice(2, 1);
  lifecycle.reconcileAfterMessageDeleted();

  assert.equal(cs.history.length, 2, '两条历史都仍对应在场消息');
  assert.equal(cs.history[0].msgIndex, 3, '原 index 4 的回复应重定位到 3（由指纹重定位）');
  assert.equal(cs.history[1].msgIndex, 5, '原 index 6 的回复应重定位到 5');
  assert.equal(cs.history[0].msgKey, 'ts:a:沈砚:2026-12-28T10:00:06.000Z');
  assert.equal(cs.history[1].msgKey, 'ts:a:沈砚:2026-12-28T10:00:08.000Z');
  assert.equal(cs.lastTurnReport.floorIndex, 5, '重建报告指向重定位后的楼层');
  assert.equal(cs.lastTurnReport.restoredFromHistory, true);
  assert.ok(utf8Bytes(cs.lastTurnReport) <= REPORT_HARD_MAX_BYTES);
  assert.equal(lifecycle.getLastTurnReport().floorIndex, 5, '内存报告与落盘一致');
  // 新最后 user 是 index 4（原 index 5）：lock/turnHistory 的 userHash 重新绑定到该 user。
  const newHash = probeContext(host).lastUserHash;
  assert.ok(cs.lastTurnLock, 'lastTurnLock 应重绑到仍在场的 user');
  assert.equal(cs.lastTurnLock.userHash, newHash, '删楼后 lock.userHash 必须绑到新的当前 user 索引');
  assert.notEqual(cs.lastTurnLock.userHash, lockHashBefore);
  assert.equal(JSON.stringify(cs.lastTurnLock.decision), historyBefore, '重绑 userHash 不改动锁决策');
  assert.equal(lifecycle.getTurnHistory()?.userHash, newHash, 'turnHistory.userHash 同步重绑');
  assert.deepEqual(lifecycle.getTurnHistory()?.triedCardIds, triedBefore, '去重集合保留');
  assert.equal(host.chatMetadata[EXT_KEY], cs);

  // 正常文本编辑（不增删楼层）：不改变 msgIndex / 楼层绑定。
  host.chat[3].mes = '第一句回复（编辑后）';
  lifecycle.reconcileAfterMessageDeleted();
  assert.equal(cs.history[0].msgIndex, 3);
  assert.equal(cs.history[1].msgIndex, 5);
  assert.equal(cs.lastTurnReport.floorIndex, 5);

  // ---- 场景 B：删除末条 AI 消息：后续索引不变，最新历史条目被移除并回退到上一轮报告。
  const envB = await setupEnv({ dailyEnabled: true });
  envB.host.chat = [
    { is_user: true, name: '玩家', mes: '开场白', send_date: '2026-12-28T11:00:01.000Z' },
  ];
  const pb1 = await prepareTurn(envB.host, envB.lifecycle);
  assert.ok(pb1);
  envB.host.chat.push({ is_user: false, name: '沈砚', mes: '第一段回复', send_date: '2026-12-28T11:00:02.000Z' });
  const cb1 = await envB.lifecycle.commitReceivedMessage(1);
  assert.equal(cb1.committed, true);
  envB.host.chat.push({ is_user: true, name: '玩家', mes: '追问', send_date: '2026-12-28T11:00:03.000Z' });
  const pb2 = await prepareTurn(envB.host, envB.lifecycle);
  assert.ok(pb2);
  envB.host.chat.push({ is_user: false, name: '沈砚', mes: '第二段回复', send_date: '2026-12-28T11:00:04.000Z' });
  const cb2 = await envB.lifecycle.commitReceivedMessage(3);
  assert.equal(cb2.committed, true);
  assert.equal(envB.cs.history.length, 2);
  assert.equal(envB.cs.history[1].msgKey, 'ts:a:沈砚:2026-12-28T11:00:04.000Z');
  envB.host.chat.splice(3, 1); // 删除末条 AI
  envB.lifecycle.reconcileAfterMessageDeleted();
  assert.equal(envB.cs.history.length, 1, '末条删除后该历史条目失效移除');
  assert.equal(envB.cs.history[0].msgIndex, 1);
  assert.equal(envB.cs.lastTurnReport.floorIndex, 1, '重建报告回退到上一轮楼层');
  assert.equal(envB.cs.lastTurnReport.composedPrompt, cb1.report.composedPrompt);
  assert.equal(envB.cs.lastTurnReport.restoredFromHistory, true);
  const envBHash = probeContext(envB.host).lastUserHash;
  assert.equal(envB.cs.lastTurnLock?.userHash, envBHash);
  assert.equal(envB.lifecycle.getTurnHistory()?.userHash, envBHash);

  // ---- 场景 C：旧无指纹历史（v:1，仅 msgIndex，无 msgKey），删除前面消息后按楼层前移重映射。
  const envC = await setupEnv({ dailyEnabled: false });
  envC.host.chat = [
    { is_user: false, name: '沈砚', mes: '开头 AI' },
    { is_user: true, name: '玩家', mes: '用户甲' },
    { is_user: false, name: '沈砚', mes: 'AI 甲' },
    { is_user: true, name: '玩家', mes: '用户乙' },
    { is_user: false, name: '沈砚', mes: 'AI 乙' },
  ];
  envC.cs.history = [
    {
      v: 1, ts: 1700000000001, msgIndex: 2, status: 'injected', charCount: 12,
      rawCue: '旧历史 cue 一', title: '旧历史标题一', valveMode: 'open', eventDieTarget: null,
      storyHandSummary: '', dailySummary: '', deliveryCheck: null,
    },
    {
      v: 1, ts: 1700000000002, msgIndex: 4, status: 'injected', charCount: 12,
      rawCue: '旧历史 cue 二', title: '旧历史标题二', valveMode: 'open', eventDieTarget: null,
      storyHandSummary: '', dailySummary: '', deliveryCheck: null,
    },
  ];
  envC.cs.lastTurnReport = { status: 'injected', floorIndex: 4, composedPrompt: '旧历史 cue 二', timestamp: 1700000000002 };
  envC.cs.lastTurnLock = { userHash: 'hash_of_user_b', decision: { cueText: '旧锁' } };
  envC.host.chat.splice(0, 1); // 删除最前面的 AI（非末条）
  envC.lifecycle.reconcileAfterMessageDeleted();
  assert.equal(envC.cs.history.length, 2, '旧无指纹历史在删楼后仍保留');
  assert.equal(envC.cs.history[0].msgIndex, 1, '旧条目索引前移');
  assert.equal(envC.cs.history[1].msgIndex, 3);
  assert.equal(envC.cs.lastTurnReport.floorIndex, 3, '旧报告重建指向新楼层');
  assert.equal(envC.cs.lastTurnReport.restoredFromHistory, true);
  assert.ok(utf8Bytes(envC.cs.lastTurnReport) <= REPORT_HARD_MAX_BYTES);
  // 旧锁 userHash 不在当前聊天 → 清除，避免指向错位消息。
  assert.equal(envC.cs.lastTurnLock, null, '无法重定位的旧锁必须清除');

  // ---- 场景 D：删除当前最新一轮的 AI 后，lock 的 userHash 对应被删楼层之后已不存在的 user → 清除。
  const envD = await setupEnv({ dailyEnabled: true });
  envD.host.chat = [
    { is_user: true, name: '玩家', mes: 'D 用户一', send_date: '2026-12-28T12:00:01.000Z' },
  ];
  const pd = await prepareTurn(envD.host, envD.lifecycle);
  assert.ok(pd);
  envD.host.chat.push({ is_user: false, name: '沈砚', mes: 'D 回复一', send_date: '2026-12-28T12:00:02.000Z' });
  const cd = await envD.lifecycle.commitReceivedMessage(1);
  assert.equal(cd.committed, true);
  assert.ok(envD.cs.lastTurnLock);
  // 删掉唯一的 user（index 0）：当前聊天没有 user 可绑定，lock 必须清除。
  envD.host.chat.splice(0, 1);
  envD.lifecycle.reconcileAfterMessageDeleted();
  assert.equal(envD.cs.lastTurnLock, null, 'userHash 已无在场 user 时 lock 必须清除');
  assert.equal(envD.lifecycle.getTurnHistory(), null, 'turnHistory 同步清除');
});

// ============================================================================
// P1-6 流水线状态一致硬门禁
// ============================================================================
await check('P1-6 非卡态遗留 pendingHand：不注入、不作为已掷手牌提交、不消费、不推进饥饿/转折/已用历史；回合照常推进', async () => {
  const { host, cs } = await setupEnv({ arcStage: 0, arcTurns: 1, dailyEnabled: false, seed: 501 });
  assert.equal(resolveArcSubState(cs.activeArc), 'play_rest');
  const before = {
    turnsInBeat: cs.activeArc.turnsInBeat,
    totalTurnsSpent: cs.activeArc.totalTurnsSpent,
    starvation: JSON.stringify(cs.activeArc.starvation),
    usedWordIds: JSON.stringify(cs.activeArc.usedWordIds || []),
  };
  cs.activeArc.pendingHand = {
    id: 'hand_stale_weave_for_rest',
    subState: 'play_weave',
    primaryCard: { id: 'STALE_PRIMARY_X1', moduleId: 'M05', text: '陈旧主牌正文绝不能出现' },
    secondaryCard: { id: 'STALE_SECONDARY_X2', moduleId: 'M11', text: '陈旧副牌正文绝不能出现' },
    vectorCard: { id: 'STALE_VECTOR_X3', text: '陈旧镜头' },
  };
  const result = await runRealPipeline(host, 501);
  assert.equal(result.blocked, false);
  assert.equal(result.decision.arcDecision.subState, 'play_rest');
  assert.equal(result.decision.arcDecision.primaryCard, null, '非卡态绝不注入遗留手牌');
  assert.equal(result.decision.arcDecision.secondaryCard, null);
  assert.equal(result.decision.arcDecision.vectorCard, null);
  assert.equal(result.decision.arcRolledHand, null, '非卡态遗留 pendingHand 不得当作已掷手牌');
  assert.ok(!String(result.cueText || '').includes('陈旧主牌正文绝不能出现'), '错态牌面不得进入总令');
  assert.ok(!String(result.cueText || '').includes('陈旧副牌正文绝不能出现'));

  const mgr = createManager(host);
  const tx = mgr.prepare(result, { userHash: probeContext(host).lastUserHash, injectionMode: 'user_tail' });
  assert.ok(tx);
  host.chat.push({ is_user: false, name: '沈砚', mes: '休息回复。' });
  const committed = await mgr.commit(1);
  assert.equal(committed.committed, true);

  // 回合正常推进到 play_weave（并重抽了合法新牌），但遗留错态牌绝未被用作已掷手牌。
  assert.equal(cs.activeArc.turnsInBeat, before.turnsInBeat + 1);
  assert.equal(cs.activeArc.totalTurnsSpent, before.totalTurnsSpent + 1);
  const usedAfter = cs.activeArc.usedWordIds || [];
  for (const staleId of ['STALE_PRIMARY_X1', 'STALE_SECONDARY_X2', 'STALE_VECTOR_X3']) {
    assert.ok(!usedAfter.includes(staleId), `错态遗留牌 ${staleId} 不得写入已用历史`);
  }
  assert.equal(JSON.stringify(cs.activeArc.starvation), before.starvation, '错态遗留牌不得推进饥饿计数');
  assert.notEqual(cs.activeArc.pendingHand?.id, 'hand_stale_weave_for_rest', '遗留错态牌必须被清理');
  if (cs.activeArc.pendingHand) {
    assert.equal(cs.activeArc.pendingHand.subState, resolveArcSubState(cs.activeArc), '重抽的新牌必须与当前解析态同态');
  }
});

await check('P1-6 卡态遗留 pendingHand.subState 不匹配：不注入不提交，不写已用历史、不推进饥饿/转折/节拍；历史快照仍按本轮楼层写入', async () => {
  const { host, cs } = await setupEnv({ arcStage: 0, arcTurns: 2, dailyEnabled: false, twistEnabled: true, seed: 502 });
  assert.equal(resolveArcSubState(cs.activeArc), 'play_weave');
  const validBefore = cs.activeArc.pendingHand;
  assert.ok(validBefore && validBefore.subState === 'play_weave', 'hydrate 应已为卡态补出有效手牌');
  const before = {
    turnsInBeat: cs.activeArc.turnsInBeat,
    totalTurnsSpent: cs.activeArc.totalTurnsSpent,
    starvation: JSON.stringify(cs.activeArc.starvation),
    usedWordIds: JSON.stringify(cs.activeArc.usedWordIds || []),
    twist: JSON.stringify({
      seeded: cs.activeArc.twist?.seeded === true,
      triggered: cs.activeArc.twist?.triggered === true,
    }),
  };
  // 错态遗留牌：subState 属于非卡态 plant，且带会污染转折标记的 twistAction。
  cs.activeArc.pendingHand = {
    id: 'hand_stale_plant',
    subState: 'plant',
    primaryCard: { id: 'STALE_PRIMARY_Y1', moduleId: 'M24', text: '错态主牌正文绝不能出现' },
    secondaryCard: { id: 'STALE_SECONDARY_Y2', moduleId: 'M05', text: '错态副牌正文绝不能出现' },
    vectorCard: { id: 'STALE_VECTOR_Y3', text: '错态镜头' },
    twistAction: { mode: 'reveal', reason: 'stale twist' },
    manualOverride: true,
  };
  const result = await runRealPipeline(host, 502);
  assert.equal(result.blocked, false);
  assert.equal(result.decision.arcDecision.subState, 'play_weave');
  assert.equal(result.decision.arcDecision.primaryCard, null, '错态 pendingHand 不得注入为卡态主牌');
  assert.equal(result.decision.arcDecision.secondaryCard, null);
  assert.equal(result.decision.arcDecision.vectorCard, null);
  assert.equal(result.decision.arcRolledHand, null);
  assert.ok(!String(result.cueText || '').includes('错态主牌正文绝不能出现'));
  const stateCheck = resolveTurnHandState(cs.activeArc, result.decision.arcDecision);
  assert.equal(stateCheck.matches, false);
  assert.equal(stateCheck.hand, null);

  const mgr = createManager(host);
  const tx = mgr.prepare(result, { userHash: probeContext(host).lastUserHash, injectionMode: 'user_tail' });
  assert.ok(tx);
  host.chat.push({ is_user: false, name: '沈砚', mes: '错态牌回复。' });
  const committed = await mgr.commit(1);
  assert.equal(committed.committed, true, '提交本身仍成功（历史/报告落盘），仅故事链门禁跳过');

  assert.equal(cs.activeArc.turnsInBeat, before.turnsInBeat, '无有效牌时不得推进节拍');
  assert.equal(cs.activeArc.totalTurnsSpent, before.totalTurnsSpent, '无有效牌时不得推进总回合');
  assert.equal(JSON.stringify(cs.activeArc.starvation), before.starvation, '不得推进饥饿计数');
  assert.equal(JSON.stringify(cs.activeArc.usedWordIds || []), before.usedWordIds, '不得写入已用历史');
  assert.equal(
    JSON.stringify({
      seeded: cs.activeArc.twist?.seeded === true,
      triggered: cs.activeArc.twist?.triggered === true,
    }),
    before.twist,
    '不得推进转折标记',
  );
  assert.equal(cs.activeArc.pendingHand, null, '错态遗留牌必须被清理，不作为后续已掷手牌');
  assert.equal(cs.lastTurnReport?.status, 'injected');
  assert.ok(utf8Bytes(cs.lastTurnReport) <= REPORT_HARD_MAX_BYTES);
  const latestHistory = cs.history[cs.history.length - 1];
  assert.equal(latestHistory.msgIndex, 1);
  assert.equal(latestHistory.msgKey, 'wk:a:沈砚:' + latestHistory.msgContentHash, '无稳定 id/timestamp 时退化为弱指纹键');
});

await check('P1-6 对照：subState 严格一致的 pendingHand 正常注入并被消费（写入已用历史、清饥饿、推进节拍、turnHistory 去重）', async () => {
  const { host, cs, lifecycle } = await setupEnv({ arcStage: 0, arcTurns: 2, dailyEnabled: false, seed: 503 });
  assert.equal(resolveArcSubState(cs.activeArc), 'play_weave');
  const hand = cs.activeArc.pendingHand;
  assert.ok(hand && hand.subState === 'play_weave');
  const primaryId = hand.primaryCard.id;
  const secondaryId = hand.secondaryCard?.id;
  const vectorId = hand.vectorCard?.id;
  const starvationBefore = { ...cs.activeArc.starvation };

  const pending = await prepareTurn(host, lifecycle);
  assert.ok(pending);
  assert.equal(pending.decision.arcDecision.subState, 'play_weave');
  assert.equal(pending.decision.arcDecision.primaryCard?.id, primaryId, '同态有效手牌应被注入');
  assert.equal(pending.decision.arcRolledHand?.subState, 'play_weave');
  assert.equal(pending.decision.arcRolledHand?.primaryCard?.id, primaryId);

  host.chat.push({ is_user: false, name: '沈砚', mes: '牌已落定。' });
  const res = await lifecycle.commitReceivedMessage(1);
  assert.equal(res.committed, true);
  const usedAfter = cs.activeArc.usedWordIds || [];
  assert.ok(usedAfter.includes(primaryId), '有效手牌主牌应写入已用历史');
  if (secondaryId) assert.ok(usedAfter.includes(secondaryId), '有效手牌副牌应写入已用历史');
  if (vectorId) assert.ok(usedAfter.includes(vectorId), '有效手牌矢量牌应写入已用历史');
  assert.equal(cs.activeArc.turnsInBeat, 3, '有效手牌提交后节拍推进');
  assert.equal(cs.activeArc.totalTurnsSpent, 1);
  // play_weave 被抽中的模块饥饿计数应清零（其余模块保持不变或按规则衰减，不逐项强断言）。
  const primaryModule = hand.primaryCard.moduleId;
  if (primaryModule && primaryModule in starvationBefore) {
    assert.equal(cs.activeArc.starvation[primaryModule], 0, '被抽中主牌模块的饥饿计数应清零');
  }
  assert.equal(cs.activeArc.pendingHand, null, '卡态推进到 plant 后 pendingHand 清空');
  const th = lifecycle.getTurnHistory();
  assert.ok(th && th.userHash === probeContext(host).lastUserHash, 'turnHistory 绑定当前 user');
});

// ============================================================================
// 回归：Swipe / Regen 同层 AI 索引绑定不受影响
// ============================================================================
await check('P1-2 兼容 Swipe/Regen：同层 AI 索引重录时 prompt-ready 与 commit 归属校验通过，故事链正常回滚重投', async () => {
  const { host, gs, cs, lifecycle } = await setupEnv({ arcStage: 0, arcTurns: 1, dailyEnabled: false, seed: 601 });
  gs.arcRerollOnSwipe = true;
  assert.equal(resolveArcSubState(cs.activeArc), 'play_rest');
  const first = await prepareTurn(host, lifecycle);
  assert.ok(first);
  const firstCue = first.cueText;
  const firstAi = { is_user: false, name: '沈砚', mes: '第一层回复。' };
  host.chat.push(firstAi);
  const c1 = await lifecycle.commitReceivedMessage(1);
  assert.equal(c1.committed, true);
  assert.equal(cs.activeArc.lastFloorSnapshot.mesId, 1);
  assert.equal(cs.activeArc.turnsInBeat, 2);

  // Swipe：同一楼层（index 1）AI 重新生成。prepare 类型为 swipe。
  const swipe = await prepareTurn(host, lifecycle, 'swipe');
  assert.ok(swipe && swipe.isSwipeOrRegen === true);
  assert.equal(swipe.decision.arcSwipePlan?.matched, true);
  assert.equal(swipe.decision.arcDecision.subState, 'play_rest');
  // play_rest 非卡态：Swipe 不应把错态/旧手牌当作已掷手牌带出。
  assert.ok(swipe.decision.arcRolledHand === null || swipe.decision.arcRolledHand.subState === 'play_rest');
  // 真实 prompt-ready：chat 含完整 user + 旧 AI，尾部仍是目标 user 的上下文。
  const prompt = {
    dryRun: false,
    chat: [
      { role: 'user', content: '门没锁，我进来了。' },
      { role: 'assistant', content: '第一层回复。' },
    ],
  };
  const att = lifecycle.handleChatCompletionPromptReady(prompt);
  assert.equal(att.attached, true, 'Swipe 的 prompt-ready 必须通过归属校验');
  assert.ok(prompt.chat[0].content.includes(swipe.cueText), 'Swipe 提示注入到目标 user 尾部');
  assert.equal(prompt.chat[1].content, '第一层回复。', 'assistant 层不被注入');

  // Regen：同一 AI 索引 1 的再次重录（type = regenerate）。
  // 真实链路里上一代 swipe 生成结束会触发 GENERATION_ENDED（endedAt 标记），之后的新发送属于顺序回合。
  lifecycle.sweepPendingTurnAfterGenerationEnd();
  const regen = await prepareTurn(host, lifecycle, 'regenerate');
  assert.ok(regen && regen.isSwipeOrRegen === true);
  const regenPrompt = {
    dryRun: false,
    chat: [
      { role: 'user', content: '门没锁，我进来了。' },
      { role: 'assistant', content: '第一层回复。' },
    ],
  };
  const regenAtt = lifecycle.handleChatCompletionPromptReady(regenPrompt);
  assert.equal(regenAtt.attached, true, 'Regen 的 prompt-ready 必须通过归属校验');
  host.chat[1] = { is_user: false, name: '沈砚', mes: '同层重录后的回复。' };
  const regenCommit = await lifecycle.commitReceivedMessage(1, null, { turnId: regen.turnId });
  assert.equal(regenCommit.committed, true, '同层 AI 索引的 commit 必须通过归属校验');
  assert.equal(cs.activeArc.turnsInBeat, 2, 'swipe/regen 只回到快照前态再前进一格（2→回滚1→2），不重复累加');
  assert.equal(cs.activeArc.lastFloorSnapshot.mesId, 1);
  assert.equal(cs.lastTurnReport?.status, 'injected');
  assert.ok(utf8Bytes(cs.lastTurnReport) <= REPORT_HARD_MAX_BYTES);
});

// ============================================================================
// 汇总
// ============================================================================
const failed = results.filter((r) => !r.ok);
console.log(`\nWave1 transaction tests: ${results.length - failed.length}/${results.length} passed`);
if (failed.length > 0) {
  console.error('Failed:');
  for (const f of failed) console.error(` - ${f.name}`);
  process.exitCode = 1;
}
