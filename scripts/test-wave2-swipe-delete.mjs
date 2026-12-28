/**
 * Wave 2 MESSAGE_SWIPE_DELETED 回归（脱敏夹具，不读写真实聊天/设置）：
 * - 删除非当前分支：旧 history 指纹/快照按当前分支校准，lastFloorSnapshot 重建安全前态，
 *   lastTurnReport 重建，saveMetadata 单次调用；重复调用幂等不写盘。
 * - 删除当前分支切换正文：新当前分支正文/快照/报告全部对齐。
 * - 非匹配楼层与非法载荷：不修改元数据、不保存。
 * - 多历史条目：受影响楼层全部校准，其他楼层与报告/快照保持不变。
 * - 新当前楼层无紧凑快照：lastFloorSnapshot 清空，历史标记为未触发。
 * - 非当前分支删除且历史已匹配当前分支：不产生无谓保存。
 */
import assert from 'node:assert/strict';

import { getChatState } from '../src/storage.js';
import { createLifecycleController } from '../src/lifecycle.js';
import { computeMessageFingerprint } from '../src/engines/pipeline/turnTransaction.js';
import { EXT_KEY } from '../src/constants.js';
import { handleMessageSwipeDeleted } from '../index.js';

const USER = { is_user: true, name: '玩家', mes: '脱敏用户输入' };

function fingerprintOf(msg) {
  const fp = computeMessageFingerprint(msg);
  return { msgKey: fp.key, msgContentHash: fp.contentHash, msgStrong: fp.strong, msgRole: fp.role };
}

function floorFields(msg) {
  const snap = msg.extra?.[EXT_KEY] || {};
  return {
    v: snap.v,
    mode: snap.mode,
    cardId: snap.cardId,
    title: snap.title,
    brief: snap.brief,
  };
}

function makeAi(patch = {}) {
  return {
    is_user: false,
    name: '沈砚',
    mes: '脱敏分支正文',
    ...patch,
  };
}

function makeArc(lastFloorSnapshot) {
  return {
    stageIndex: 1,
    turnsInBeat: 2,
    nextRemindTurn: 5,
    pivotArmed: false,
    manualRestOverride: null,
    paceMode: 'natural',
    twist: { seeded: false, triggered: false },
    starvation: { M11: 1 },
    recentVectorIds: ['vec_a'],
    beats: [{ beatFocusNote: '第一幕焦点' }, { beatFocusNote: '新当前楼层的焦点' }],
    totalTurnsSpent: 7,
    usedWordIds: ['word_a', 'word_b'],
    usedVectorCycle: ['vec_cycle_a'],
    lastFloorSnapshot,
  };
}

function makeOldFloorSnapshot(mesId = 1) {
  return {
    mesId,
    preStageIndex: 0,
    preTurnsInBeat: 0,
    preNextRemindTurn: 0,
    preSubState: 'plant',
    prePivotArmed: false,
    preManualRestOverride: null,
    preTwistSeeded: false,
    preTwistTriggered: false,
    preStarvation: {},
    preRecentVectorIds: [],
    preBeatFocusNote: '旧分支焦点',
    preTotalTurnsSpent: 1,
    preUsedWordIds: [],
    preUsedVectorCycle: [],
    rolledHand: { handId: 'hand_old_branch', subState: 'play_rest' },
  };
}

function createEnv(chat) {
  let saves = 0;
  const prompts = {};
  const host = {
    chat,
    chatMetadata: {},
    extensionSettings: {},
    extensionPrompts: prompts,
    extension_prompt_types: { IN_CHAT: 1 },
    characters: [{ name: '沈砚' }],
    name1: '玩家',
    name2: '沈砚',
    setExtensionPrompt(key, value) { prompts[key] = value; },
    saveSettingsDebounced() {},
    saveMetadata() { saves += 1; },
    getRequestHeaders() { return {}; },
  };
  const cs = getChatState(host);
  const lifecycle = createLifecycleController({
    host,
    getRuntimeData: async () => ({}),
    getBaseData: () => null,
  });
  return { host, cs, lifecycle, saves: () => saves };
}

function staleEntryFor(msg, msgIndex, extra = {}) {
  const snap = msg.extra?.[EXT_KEY] || {};
  return {
    ts: 1700000000000 + msgIndex,
    msgIndex,
    status: 'injected',
    charCount: 7,
    rawCue: '旧分支提示词',
    title: snap.title || '旧分支标题',
    brief: snap.brief || '旧分支摘要',
    cardId: snap.cardId || 'card_old',
    v: 1,
    mode: 'single',
    deliveryCheck: { ok: false, missing: ['旧分支'] },
    contrastId: 'old_contrast',
    ...fingerprintOf(msg),
    ...extra,
  };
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

await check('非当前分支删除：重建当前快照/历史/报告，仅保存一次且重复调用幂等', async () => {
  const current = makeAi({
    mes: '当前分支正文',
    swipes: ['当前分支正文'],
    swipe_id: 0,
    send_date: '2026-12-28T13:00:00.000Z',
    extra: {
      [EXT_KEY]: {
        v: 1, mode: 'single', cardId: 'card_current',
        title: '当前标题', brief: '当前分支摘要',
      },
    },
  });
  const deleted = makeAi({ ...current, mes: '被删的非当前分支正文' });
  const env = createEnv([USER, current]);
  env.cs.history = [staleEntryFor(deleted, 1)];
  env.cs.activeArc = makeArc(makeOldFloorSnapshot(1));
  env.cs.lastTurnReport = {
    status: 'injected',
    floorIndex: 1,
    timestamp: 1,
    composedPrompt: '旧分支提示词',
    restoredFromHistory: false,
  };

  env.lifecycle.reconcileAfterSwipeDeleted({ messageId: 1, swipeId: 0, newSwipeId: 0 });
  assert.equal(env.saves(), 1, '受影响状态只保存一次');
  const fp = fingerprintOf(current);
  const entry = env.cs.history[0];
  assert.equal(entry.msgIndex, 1);
  assert.equal(entry.msgKey, fp.msgKey);
  assert.equal(entry.msgContentHash, fp.msgContentHash);
  assert.equal(entry.msgStrong, fp.msgStrong);
  assert.equal(entry.msgRole, fp.msgRole);
  assert.equal(entry.title, '当前标题');
  assert.equal(entry.brief, '当前分支摘要');
  assert.equal(entry.cardId, 'card_current');
  assert.equal(entry.rawCue, '当前分支摘要', '旧分支 rawCue 不得残留');
  assert.equal(entry.deliveryCheck, null);
  assert.equal('contrastId' in entry, false, '旧分支身份戳必须清除');

  const arcSnap = env.cs.activeArc.lastFloorSnapshot;
  assert.equal(arcSnap.mesId, 1);
  assert.equal(arcSnap.preStageIndex, 1, '按当前 activeArc 状态重建前态');
  assert.equal(arcSnap.preTurnsInBeat, 2);
  assert.equal(arcSnap.preTotalTurnsSpent, 7);
  assert.equal(arcSnap.preBeatFocusNote, '新当前楼层的焦点');
  assert.equal(arcSnap.rolledHand, null, '旧分支手牌不得保留');
  assert.notDeepEqual(arcSnap, makeOldFloorSnapshot(1));

  assert.equal(env.cs.lastTurnReport.floorIndex, 1);
  assert.equal(env.cs.lastTurnReport.restoredFromHistory, true);
  assert.equal(env.cs.lastTurnReport.composedPrompt, '当前分支摘要');
  assert.equal(env.lifecycle.getLastTurnReport().composedPrompt, '当前分支摘要');

  const afterFirst = JSON.stringify({
    history: env.cs.history,
    arc: env.cs.activeArc.lastFloorSnapshot,
    report: env.cs.lastTurnReport,
  });
  env.lifecycle.reconcileAfterSwipeDeleted({ messageId: 1, swipeId: 0, newSwipeId: 0 });
  assert.equal(env.saves(), 1, '重复事件不重复写盘');
  assert.equal(JSON.stringify({
    history: env.cs.history,
    arc: env.cs.activeArc.lastFloorSnapshot,
    report: env.cs.lastTurnReport,
  }), afterFirst, '重复事件状态幂等');
});

await check('删除当前分支切换正文：弱指纹历史按新当前正文/快照重建', async () => {
  const newCurrent = makeAi({
    mes: '切换后的新当前正文',
    swipes: ['切换后的新当前正文'],
    swipe_id: 0,
    extra: {
      [EXT_KEY]: {
        v: 1, mode: 'arc', cardId: 'card_new', title: '新当前标题', brief: '新当前摘要',
      },
    },
  });
  const deletedOld = makeAi({
    mes: '被删除的旧当前正文',
    extra: { [EXT_KEY]: { v: 1, mode: 'single', cardId: 'card_deleted', title: '被删标题', brief: '被删摘要' } },
  });
  const env = createEnv([USER, newCurrent]);
  env.cs.history = [staleEntryFor(deletedOld, 1)];
  env.cs.activeArc = makeArc(makeOldFloorSnapshot(1));
  env.cs.lastTurnReport = {
    status: 'injected', floorIndex: 1, timestamp: 2, composedPrompt: '被删分支旧提示词',
  };

  handleMessageSwipeDeleted({ messageId: 1, swipeId: 1, newSwipeId: 0 }, env.lifecycle);
  assert.equal(env.saves(), 1);
  const fp = fingerprintOf(newCurrent);
  const entry = env.cs.history[0];
  assert.equal(entry.msgKey, fp.msgKey, '弱指纹必须切换为新当前正文指纹');
  assert.equal(entry.msgContentHash, fp.msgContentHash);
  assert.equal(entry.mode, 'arc');
  assert.equal(entry.cardId, 'card_new');
  assert.equal(entry.title, '新当前标题');
  assert.equal(entry.brief, '新当前摘要');
  assert.equal(entry.rawCue, '新当前摘要');
  assert.equal(env.cs.lastTurnReport.composedPrompt, '新当前摘要');
  assert.equal(env.cs.activeArc.lastFloorSnapshot.mesId, 1);
  assert.equal(env.cs.activeArc.lastFloorSnapshot.rolledHand, null);
});

await check('删除其他楼层或非法载荷：无匹配状态不调用 saveMetadata', async () => {
  const ai1 = makeAi({
    mes: '未受影响的楼层正文',
    send_date: '2026-12-28T14:00:00.000Z',
    extra: { [EXT_KEY]: { v: 1, mode: 'single', cardId: 'card_floor1', title: '楼层一标题', brief: '楼层一摘要' } },
  });
  const ai2 = makeAi({
    mes: '其他楼层正文',
    send_date: '2026-12-28T14:00:10.000Z',
    extra: { [EXT_KEY]: { v: 1, mode: 'single', cardId: 'card_floor2', title: '楼层二标题', brief: '楼层二摘要' } },
  });
  const env = createEnv([USER, ai1, ai2]);
  const matchedEntry = {
    ts: 3, msgIndex: 1, status: 'injected', title: '楼层一标题', brief: '楼层一摘要',
    cardId: 'card_floor1', v: 1, mode: 'single', rawCue: '楼层一摘要',
    ...fingerprintOf(ai1),
  };
  env.cs.history = [matchedEntry];
  env.cs.activeArc = makeArc(makeOldFloorSnapshot(1));
  env.cs.lastTurnReport = {
    status: 'injected', floorIndex: 1, composedPrompt: '楼层一摘要', restoredFromHistory: true,
  };
  const before = JSON.stringify({
    history: env.cs.history,
    arc: env.cs.activeArc,
    report: env.cs.lastTurnReport,
  });

  env.lifecycle.reconcileAfterSwipeDeleted({ messageId: 2, swipeId: 0, newSwipeId: 0 });
  assert.equal(env.saves(), 0, '其他楼层删除不保存');
  env.lifecycle.reconcileAfterSwipeDeleted({ messageId: 99, swipeId: 0, newSwipeId: 0 });
  assert.equal(env.saves(), 0, '非法 messageId 不保存');
  env.lifecycle.reconcileAfterSwipeDeleted(null);
  assert.equal(env.saves(), 0, '空载荷不保存');
  assert.equal(JSON.stringify({
    history: env.cs.history,
    arc: env.cs.activeArc,
    report: env.cs.lastTurnReport,
  }), before, '无匹配楼层时状态逐字节不变');
});

await check('多历史条目：受影响楼层全部校准，其他楼层、报告与快照保持不变', async () => {
  const ai1 = makeAi({
    mes: '当前一楼正文',
    send_date: '2026-12-28T15:00:00.000Z',
    extra: { [EXT_KEY]: { v: 1, mode: 'single', cardId: 'card_c1', title: '当前一楼', brief: '当前一楼摘要' } },
  });
  const deletedAt1 = makeAi({ ...ai1, mes: '一楼被删分支' });
  const ai3 = makeAi({
    mes: '三楼正文',
    send_date: '2026-12-28T15:00:20.000Z',
    extra: { [EXT_KEY]: { v: 1, mode: 'single', cardId: 'card_c3', title: '三楼标题', brief: '三楼摘要' } },
  });
  const floor3Entry = {
    ts: 4, msgIndex: 3, status: 'injected', title: '三楼标题', brief: '三楼摘要',
    cardId: 'card_c3', v: 1, mode: 'single', rawCue: '三楼摘要',
    ...fingerprintOf(ai3),
  };
  const floor3EntryBefore = JSON.stringify(floor3Entry);
  const env = createEnv([USER, ai1, USER, ai3]);
  env.cs.history = [
    staleEntryFor(deletedAt1, 1, { ts: 2 }),
    staleEntryFor(deletedAt1, 1, { ts: 3 }),
    floor3Entry,
  ];
  const oldSnap3 = { ...makeOldFloorSnapshot(3), preSubState: 'play_rest', preStageIndex: 2 };
  env.cs.activeArc = makeArc(oldSnap3);
  const reportBefore = {
    status: 'injected', floorIndex: 3, composedPrompt: '三楼摘要', restoredFromHistory: true,
  };
  env.cs.lastTurnReport = { ...reportBefore };
  const arcBefore = JSON.stringify(oldSnap3);

  env.lifecycle.reconcileAfterSwipeDeleted({ messageId: 1, swipeId: 0, newSwipeId: 0 });
  assert.equal(env.saves(), 1);
  assert.equal(env.cs.history.length, 3);
  const fp1 = fingerprintOf(ai1);
  for (const index of [0, 1]) {
    assert.equal(env.cs.history[index].msgIndex, 1);
    assert.equal(env.cs.history[index].msgKey, fp1.msgKey);
    assert.equal(env.cs.history[index].msgContentHash, fp1.msgContentHash);
    assert.equal(env.cs.history[index].brief, '当前一楼摘要');
  }
  assert.equal(JSON.stringify(env.cs.history[2]), floor3EntryBefore, '其他楼层历史条目不得被改写');
  assert.deepEqual(env.cs.lastTurnReport, reportBefore, '较新楼层的报告不受影响');
  assert.equal(JSON.stringify(env.cs.activeArc.lastFloorSnapshot), arcBefore, '其他楼层快照不受影响');
});

await check('新当前楼层无紧凑快照：lastFloorSnapshot 清空，历史降级为未触发', async () => {
  const newCurrent = makeAi({ mes: '新的无快照分支正文', extra: {} });
  const deletedOld = makeAi({
    mes: '被删的旧分支正文',
    extra: { [EXT_KEY]: { v: 1, mode: 'single', cardId: 'card_deleted', title: '被删标题', brief: '被删摘要' } },
  });
  const env = createEnv([USER, newCurrent]);
  env.cs.history = [staleEntryFor(deletedOld, 1)];
  env.cs.activeArc = makeArc(makeOldFloorSnapshot(1));
  env.cs.lastTurnReport = {
    status: 'injected', floorIndex: 1, composedPrompt: '被删摘要', restoredFromHistory: false,
  };

  env.lifecycle.reconcileAfterSwipeDeleted({ messageId: 1, swipeId: 1, newSwipeId: 0 });
  assert.equal(env.saves(), 1);
  assert.equal(env.cs.activeArc.lastFloorSnapshot, null, '新当前楼层无快照时必须清空');
  assert.equal(env.cs.history[0].status, 'skipped_prob');
  assert.equal(env.cs.history[0].rawCue, '');
  assert.equal(env.cs.history[0].charCount, 0);
  assert.equal(env.cs.history[0].msgContentHash, fingerprintOf(newCurrent).msgContentHash);
  assert.equal(env.cs.lastTurnReport.status, 'skipped_prob');
  assert.equal(env.cs.lastTurnReport.composedPrompt, '');
});

await check('非当前分支删除且历史已匹配当前分支：不产生无谓保存', async () => {
  const current = makeAi({
    mes: '历史已匹配的当前正文',
    swipes: ['历史已匹配的当前正文'],
    swipe_id: 0,
    send_date: '2026-12-28T16:00:00.000Z',
    extra: { [EXT_KEY]: { v: 1, mode: 'single', cardId: 'card_same', title: '同分支标题', brief: '同分支摘要' } },
  });
  const env = createEnv([USER, current]);
  env.cs.history = [{
    ts: 5, msgIndex: 1, status: 'injected', title: '同分支标题', brief: '同分支摘要',
    cardId: 'card_same', v: 1, mode: 'single', rawCue: '同分支摘要',
    ...fingerprintOf(current),
  }];
  env.cs.activeArc = makeArc(makeOldFloorSnapshot(1));
  env.cs.lastTurnReport = {
    status: 'injected', floorIndex: 1, composedPrompt: '同分支摘要', restoredFromHistory: true,
  };
  const before = JSON.stringify({
    history: env.cs.history,
    arc: env.cs.activeArc.lastFloorSnapshot,
    report: env.cs.lastTurnReport,
  });
  env.lifecycle.reconcileAfterSwipeDeleted({ messageId: 1, swipeId: 0, newSwipeId: 0 });
  assert.equal(env.saves(), 0);
  assert.equal(JSON.stringify({
    history: env.cs.history,
    arc: env.cs.activeArc.lastFloorSnapshot,
    report: env.cs.lastTurnReport,
  }), before);
});

await check('事件绑定存在且处理函数可导入', async () => {
  assert.equal(typeof handleMessageSwipeDeleted, 'function');
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../index.js', import.meta.url), 'utf8');
  const matches = source.match(/eventSource\.on\(event_types\.MESSAGE_SWIPE_DELETED/g) || [];
  assert.equal(matches.length, 1, 'MESSAGE_SWIPE_DELETED 必须且只绑定一次');
  assert.ok(source.includes('handleMessageSwipeDeleted(eventData)'));
});

const failed = results.filter((r) => !r.ok);
console.log(`\nWave2 swipe-delete tests: ${results.length - failed.length}/${results.length} passed`);
if (failed.length > 0) {
  console.error('Failed:');
  for (const f of failed) console.error(` - ${f.name}`);
  process.exitCode = 1;
}
