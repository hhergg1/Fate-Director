/**
 * 故事链状态机：revision 并发锁、AbortController 任务注册表、时间线 Checkpoint。
 */
import { recordDiagnostic } from '../../core/diagnostics.js';
import { normalizeActiveArc as normalizeArcValue } from '../../core/schema.js';
import { normalizeHookText } from './arcParser.js';

function nextHookSeq(arc) {
  let max = 0;
  for (const hook of arc.realHooks || []) {
    const n = Number(String(hook.id || '').replace(/^H/i, ''));
    if (Number.isFinite(n) && n > max) max = n;
  }
  return max + 1;
}

export function addRealHook(arc, text) {
  if (!arc) return false;
  const normalized = normalizeHookText(text);
  if (!normalized) return false;
  const existing = Array.isArray(arc.realHooks) ? arc.realHooks : [];
  if (existing.some((h) => h.text === normalized)) return false;
  mutateArc(arc, (a) => {
    a.realHooks = Array.isArray(a.realHooks) ? a.realHooks : [];
    a.realHooks.push({ id: `H${nextHookSeq(a)}`, text: normalized, used: false, enabled: true });
    while (a.realHooks.length > 5) {
      const usedIdx = a.realHooks.findIndex((h) => h.used);
      if (usedIdx >= 0) a.realHooks.splice(usedIdx, 1);
      else a.realHooks.shift();
    }
  });
  return true;
}

export function removeRealHook(arc, hookId) {
  if (!arc || !Array.isArray(arc.realHooks)) return false;
  let changed = false;
  mutateArc(arc, (a) => {
    const before = a.realHooks.length;
    a.realHooks = a.realHooks.filter((h) => h.id !== hookId);
    changed = a.realHooks.length !== before;
  });
  return changed;
}

function markHookUsed(arc, hookId) {
  if (!arc || !hookId || !Array.isArray(arc.realHooks)) return;
  const hook = arc.realHooks.find((h) => h.id === hookId);
  if (hook) hook.used = true;
}

function applyActSpine(arc, spine, isFinalAct) {
  // 节数由 arcBeatCount 决定（1~20）：这里只做硬上限保护，绝不再截断为用户所选之外的数量。
  const nodes = (spine.nodes || []).slice(0, 20).map((node, idx) => ({
    ...node,
    index: idx + 1,
    status: 'ready',
    turnsSpent: 0,
    suggestedTurns: node.suggestedTurns || '1-2',
    lastJudge: null,
  }));
  arc.actTitle = spine.actTitle || arc.actTitle || '新的一幕';
  if (spine.aiArcTitle) arc.arcTitle = spine.aiArcTitle;
  arc.actPremise = spine.actPremise || arc.actPremise || '';
  arc.nodes = nodes;
  arc.currentNodeIndex = 0;
  arc.totalStages = nodes.length;
  arc.isFinalAct = Boolean(isFinalAct);
  // 新的幕脊梁一旦落位，跨幕回退留下的「待重构」提示即刻失效。
  arc.needsReweave = false;
  for (const text of spine.hookTexts || []) addRealHook(arc, text);
  arc.updatedAt = Date.now();
}

/**
 * 步骤 2：一幕 3~4 节宏观局势脊梁生成（零道具、零台词、强事件位移）。
 */

function markBoundHookUsed(arc, node) {
  if (!arc || !node) return;
  if (node.boundHookId) markHookUsed(arc, node.boundHookId);
  else if (node.boundHookText && Array.isArray(arc.realHooks)) {
    const hook = arc.realHooks.find((h) => h.text === node.boundHookText);
    if (hook) hook.used = true;
  }
}

export function computeNextActHistory(arc) {
  const stages = (arc.nodes || []).map((node) => node.stage).filter(Boolean).join(' → ');
  const summary = `第${arc.actIndex || 1}幕「${arc.actTitle || '未命名'}」：${stages || '局势推进'}`;
  return { actHistory: [...(arc.actHistory || []), summary].slice(-6), lastActSummary: summary };
}

export function computeArchivedEventIds(arc) {
  const ids = new Set(arc.usedEventIds || []);
  for (const node of arc.nodes || []) {
    for (const vec of node.eventVectors || []) {
      if (vec?.id) ids.add(vec.id);
    }
  }
  return Array.from(ids).slice(-400);
}

function appendActHistory(arc) {
  const next = computeNextActHistory(arc);
  arc.actHistory = next.actHistory;
  arc.lastActSummary = next.lastActSummary;
}

function archiveActVectors(arc) {
  arc.usedEventIds = computeArchivedEventIds(arc);
}

function markArcCompleted(arc) {
  arc.completed = true;
  arc.isFadingOut = true;
  arc.bgStatus = 'idle';
  arc.bgStatusText = '';
}

/**
 * 幕间滚动续编：归档前情 → 调用步骤 1 重新选库 → 调用步骤 2 生成新一幕 3~4 节脊梁。
 * 失败时静默降级为机械抽词，绝不阻塞聊天。
 */

function suggestedMaxTurns(node) {
  const nums = String(node?.suggestedTurns || '1-2').match(/\d+/g);
  return nums && nums.length ? Number(nums[nums.length - 1]) : 2;
}

/**
 * 双向手操延拍 `+1 轮`：本节预算 +delta，全链总轮数同步 +delta，**绝不重置 turnsSpent**。
 * 因此原本处于 `pivot（落子）` 的节会立即退回 `escalate（加压）`，子态由纯函数实时重算。
 *
 * @param {object} chatState
 * @param {number} [delta=1]
 * @returns {boolean} 是否真的改动
 */
export function extendCurrentArcBeat(chatState, delta = 1) {
  const arc = chatState?.activeArc;
  if (!arc) return false;
  const node = arc.nodes?.[arc.currentNodeIndex];
  if (!node) return false;
  const step = Math.max(1, Math.floor(Number(delta) || 1));
  mutateArc(arc, (a) => {
    const target = a.nodes?.[a.currentNodeIndex];
    if (!target) return;
    const budget = Math.max(1, Number(target.budgetTurns) || suggestedMaxTurns(target));
    target.budgetTurns = Math.min(20, budget + step);
    target.suggestedTurns = `1-${Math.min(9, target.budgetTurns)}`;
    a.totalTurns = Math.max(0, Number(a.totalTurns) || 0) + step;
    if (Number(a.plannedTurns) > 0) a.plannedTurns += step;
  });
  return true;
}

export function fadeOutArc(chatState) {
  if (!chatState?.activeArc) return false;
  mutateArc(chatState.activeArc, (arc) => { arc.isFadingOut = true; });
  return true;
}

export function cancelActiveArc(chatState) {
  if (!chatState) return false;
  if (chatState.activeArc?.arcId) abortArcTasks(chatState.activeArc.arcId, 'arc_cancelled');
  chatState.activeArc = null;
  return true;
}

/**
 * 起链：步骤 1 场记诊断/伏笔雷达/选库，步骤 2 生成第 1 幕 3~4 节宏观局势脊梁。
 * plannedTurns = 0 表示 ∞ 无限滚动连载。
 */

// 供 planner 复用的状态操作。
export { markHookUsed, applyActSpine, markBoundHookUsed, appendActHistory, archiveActVectors, markArcCompleted };

// ===================== Revision 并发锁 =====================

export const ARC_BG_STATUS = Object.freeze({
  IDLE: 'idle',
  ROLLING_ACT: 'rolling_act',
  JUDGING: 'judging',
  REROLLING_NODE: 'rerolling_node',
});

const ARC_STATUS_PRIORITY = {
  [ARC_BG_STATUS.JUDGING]: 1,
  [ARC_BG_STATUS.REROLLING_NODE]: 2,
  [ARC_BG_STATUS.ROLLING_ACT]: 3,
};

// arcId -> { token, controller, status, label, startedAt }（内存级，不落盘）
const inFlightControllers = new Map();
let taskTokenSeq = 0;

/**
 * 唯一合法的 activeArc 变更入口：执行 mutator 后递增 revision 与 updatedAt。
 */
export function mutateArc(arc, mutator) {
  if (!arc || typeof arc !== 'object') return arc;
  const result = typeof mutator === 'function' ? mutator(arc) : arc;
  const target = result && typeof result === 'object' ? result : arc;
  target.revision = Math.max(1, Number(target.revision) || 1) + 1;
  target.updatedAt = Date.now();
  return target;
}

export function normalizeActiveArc(arc) {
  const out = normalizeArcValue(arc);
  if (out) out.revision = Math.max(1, Number(out.revision) || 1);
  return out;
}

/**
 * 注册一个在飞的故事链异步任务。若同 arcId 已有更低优先级的任务，先 abort 它。
 * finish() 会校验任务归属权：若槽位已被更高优先级任务接管，则不清理槽位、也不误清 bgStatus。
 * @returns {{signal:AbortSignal, expectedRev:number, status:string, token:string, finish:()=>boolean}}
 */
export function beginArcTask(arc, status, label = '') {
  if (!arc || !arc.arcId) {
    return { signal: new AbortController().signal, expectedRev: 0, status, token: '', finish: () => true };
  }
  const priority = ARC_STATUS_PRIORITY[status] || 0;
  const existing = inFlightControllers.get(arc.arcId);
  if (existing && (ARC_STATUS_PRIORITY[existing.status] || 0) < priority && !existing.controller.signal.aborted) {
    existing.controller.abort(`superseded_by_${status}`);
  }
  const controller = new AbortController();
  taskTokenSeq += 1;
  const taskToken = `${taskTokenSeq.toString(36)}-${Date.now().toString(36)}-${status}`;
  const entry = { token: taskToken, controller, status, label, startedAt: Date.now(), arc };
  inFlightControllers.set(arc.arcId, entry);
  return {
    signal: controller.signal,
    expectedRev: Math.max(1, Number(arc.revision) || 1),
    status,
    token: taskToken,
    finish: () => {
      const current = inFlightControllers.get(arc.arcId);
      if (!current || current.token !== taskToken) return false;
      inFlightControllers.delete(arc.arcId);
      if (arc.bgStatus === status) {
        arc.bgStatus = ARC_BG_STATUS.IDLE;
        arc.bgStatusText = '';
      }
      return true;
    },
  };
}

/**
 * 立即中断指定故事链（或全部）的在飞请求，供 cancelActiveArc 与 CHAT_CHANGED 调用。
 * @returns {number} 被中断的任务数
 */
export function abortArcTasks(arcIdOrAll = 'all', reason = 'aborted') {
  const entries = arcIdOrAll && arcIdOrAll !== 'all'
    ? [...inFlightControllers.entries()].filter(([id]) => id === arcIdOrAll)
    : [...inFlightControllers.entries()];
  for (const [id, entry] of entries) {
    try {
      entry.controller.abort(reason);
    } catch (err) {
      recordDiagnostic({
        scope: 'arcStateMachine.abortArcTasks',
        level: 'debug',
        code: 'ABORT_FAILED',
        message: err?.message || 'abort failed',
        detail: { arcId: id, reason },
      });
    }
    inFlightControllers.delete(id);
    // 被取消且没有继任任务：由取消方负责把状态归位，避免 bgStatus 永久卡在运行态。
    if (entry.arc && entry.arc.bgStatus === entry.status) {
      entry.arc.bgStatus = ARC_BG_STATUS.IDLE;
      entry.arc.bgStatusText = '';
    }
  }
  return entries.length;
}

export function getInFlightArcTaskCount() {
  return inFlightControllers.size;
}

/**
 * 异步结果落盘前的最后一道闸门：arc 仍是当前链、revision 未变、signal 未中断。
 * 任一条件不满足则丢弃结果并记录 stale_revision_dropped，绝不写脏新状态。
 */
export function commitAsyncArcResult(chatState, arc, expectedRev, applyFn, signal = null) {
  const currentRev = Math.max(1, Number(arc?.revision) || 1);
  const stale = !arc
    || (chatState ? chatState.activeArc !== arc : false)
    || currentRev !== expectedRev
    || Boolean(signal?.aborted);
  if (stale) {
    recordDiagnostic({
      scope: 'arcStateMachine.commitAsyncArcResult',
      level: 'debug',
      code: 'stale_revision_dropped',
      message: 'Async arc result dropped: stale revision / inactive arc / aborted.',
      detail: {
        arcId: arc?.arcId ?? null,
        expectedRev,
        currentRev: arc?.revision ?? null,
        isActiveArc: chatState ? chatState.activeArc === arc : null,
        aborted: Boolean(signal?.aborted),
      },
    });
    return { ok: false, dropped: true };
  }
  const result = typeof applyFn === 'function' ? applyFn() : undefined;
  return { ok: true, result };
}

// ===================== 时间线 Checkpoint =====================

export function createArcCursor(arc) {
  if (!arc) return null;
  const node = arc.nodes?.[arc.currentNodeIndex] || null;
  return {
    arcId: arc.arcId,
    actIndex: arc.actIndex || 1,
    nodeIndex: arc.currentNodeIndex || 0,
    turnsSpent: node?.turnsSpent || 0,
    totalTurnsSpent: arc.totalTurnsSpent || 0,
    stage: node?.stage || '',
    isFadingOut: Boolean(arc.isFadingOut),
  };
}

function isCursorEarlier(cursor, current) {
  const cAct = Number(cursor?.actIndex) || 1;
  const curAct = Number(current?.actIndex) || 1;
  if (cAct !== curAct) return cAct < curAct;
  const cNode = Number(cursor?.nodeIndex) || 0;
  const curNode = Number(current?.nodeIndex) || 0;
  if (cNode !== curNode) return cNode < curNode;
  return (Number(cursor?.totalTurnsSpent) || 0) < (Number(current?.totalTurnsSpent) || 0);
}

/**
 * 删楼 / 分支回溯检测：最近一条带 arcCursor 的 AI 楼层若严格早于当前进度，即判定漂移。
 */
export function detectArcTimelineDrift(chat, chatState) {
  const arc = chatState?.activeArc;
  if (!arc || !Array.isArray(chat)) return { drifted: false };
  const currentCursor = createArcCursor(arc);
  for (let i = chat.length - 1; i >= 0; i -= 1) {
    const msg = chat[i];
    if (!msg || msg.is_system || msg.is_user) continue;
    const cursor = msg.extra?.fate_director?.arcCursor;
    if (!cursor || typeof cursor !== 'object') continue;
    if (cursor.arcId !== arc.arcId) {
      return { drifted: false, currentCursor, sourceMsgIndex: i, reason: 'different_arc' };
    }
    if (isCursorEarlier(cursor, currentCursor)) {
      return { drifted: true, targetCursor: cursor, currentCursor, sourceMsgIndex: i };
    }
    return { drifted: false, currentCursor, sourceMsgIndex: i };
  }
  return { drifted: false, currentCursor };
}

/**
 * 应用回退：同幕内精确回退节点/轮数；跨幕时标记 needsReweave 供用户重编。
 */
export function rollbackArcToCursor(chatState, targetCursor) {
  const arc = chatState?.activeArc;
  if (!arc) return { ok: false, reason: 'no_active_arc' };
  if (!targetCursor || targetCursor.arcId !== arc.arcId) return { ok: false, reason: 'arc_mismatch' };

  const nodes = Array.isArray(arc.nodes) ? arc.nodes : [];
  const targetAct = Math.max(1, Number(targetCursor.actIndex) || 1);
  const currentAct = Math.max(1, Number(arc.actIndex) || 1);
  if (targetAct > currentAct) return { ok: false, reason: 'target_in_future' };
  if (nodes.length === 0) return { ok: false, reason: 'no_nodes' };

  const nodeIndex = Math.max(0, Math.min(nodes.length - 1, Number(targetCursor.nodeIndex) || 0));
  const crossAct = targetAct < currentAct;

  mutateArc(arc, (a) => {
    a.actIndex = targetAct;
    a.currentNodeIndex = nodeIndex;
    a.totalTurnsSpent = Math.max(0, Number(targetCursor.totalTurnsSpent) || 0);
    a.isFadingOut = Boolean(targetCursor.isFadingOut);
    a.completed = false;
    a.bgStatus = ARC_BG_STATUS.IDLE;
    a.bgStatusText = '';
    a.nodes = (a.nodes || []).map((node, idx) => {
      if (idx < nodeIndex) return { ...node, status: 'done' };
      if (idx === nodeIndex) {
        return { ...node, status: 'ready', turnsSpent: Math.max(0, Number(targetCursor.turnsSpent) || 0), lastJudge: null };
      }
      return { ...node, status: 'ready', turnsSpent: 0, lastJudge: null };
    });
    a.totalStages = a.nodes.length;
    if (crossAct) a.needsReweave = true;
  });

  return { ok: true, crossAct, needsReweave: crossAct };
}
