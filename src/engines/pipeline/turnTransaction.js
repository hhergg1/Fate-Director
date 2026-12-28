/**
 * 显式回合事务机：IDLE → PREPARED → ATTACHED → COMMITTED | ABORTED。
 * 替代散落的 pendingTurn 闭包：
 * - 只“预订”资源，提交时才扣减；中断即无损回滚。
 * - chatToken 指纹隔离跨聊天脏写。
 * - 300ms 兜底回收僵尸事务。
 */
import { PROMPT_TAG } from '../../constants.js';
import {
  getChatState,
  saveChatState,
  saveGlobalSettings,
  appendHistory,
  writeFloorSnapshot,
  readFloorSnapshot,
} from '../../storage.js';
import { createStagedRoll, getDiceSettings, rollEvent1d100, rollOnce, stageSwipeReroll } from '../../diceEngine.js';
import { resolveDomainContext } from '../../singleTurnEngine.js';
import { normalizeNegativeRatio } from '../../dailyDiversification.js';
import { recordDiagnostic } from '../../core/diagnostics.js';
import { ARC_CARD_SUB_STATES } from '../../core/schema.js';
import { enforceReportByteBudget, reportByteLength } from '../../core/reportBudget.js';
import {
  advancePhaseCursor,
  applyMotifCooldowns,
  decayMotifCooldowns,
  decayPhaseCursors,
  isTerminalPhase,
} from '../../scheduling.js';
import { SUB_STATE_LABELS, commitArcTurn } from '../../storyArcEngine.js';
import { resolveArcSubState } from '../arc/arcWeave.js';

export const TURN_STATES = Object.freeze({
  IDLE: 'IDLE',
  PREPARED: 'PREPARED',
  ATTACHED: 'ATTACHED',
  COMMITTED: 'COMMITTED',
  ABORTED: 'ABORTED',
});

const TERMINAL_STATES = new Set([TURN_STATES.COMMITTED, TURN_STATES.ABORTED]);

/** lastTurnReport 的硬上限：UTF-8 JSON 字节必须严格 ≤ 4096。 */
export const REPORT_HARD_MAX_BYTES = 4096;

/**
 * 同一 host（聊天）上正在进行的非惰性回合事务登记表。
 * 即使调用方误建了多个事务管理器，也保证同一聊天不会被第二条 prepare 抢占。
 */
const ACTIVE_HOST_TURNS = new WeakMap();

export function hasUnsettledHostTransaction(host) {
  if (!host || typeof host !== 'object') return false;
  return ACTIVE_HOST_TURNS.has(host);
}

/**
 * 清空本插件在扩展提示词槽里的残留文本。
 * 只动 PROMPT_TAG 自己的键，绝不触碰酒馆内置提示词或其他插件槽位。
 */
export function clearAllExtensionPrompts(host) {
  try {
    const promptType = host?.extension_prompt_types?.IN_CHAT ?? 1;
    host?.setExtensionPrompt?.(PROMPT_TAG, '', promptType, 0, false);
    return true;
  } catch (err) {
    recordDiagnostic({
      scope: 'turnTransaction.clearExtensionPrompts',
      level: 'warn',
      code: 'PROMPT_CLEAR_FAILED',
      message: err?.message || 'setExtensionPrompt clear failed',
      detail: null,
    });
    return false;
  }
}

/**
 * 当前聊天身份指纹：优先 ST 的 chatId，其次角色/群组 + 首条消息指纹。
 * 注意：不含 chat.length，避免生成中新增楼层导致同聊天误判。
 */
/**
 * 「实际注入原文」描述：精确记录本次追加给 LLM 的文本（600 字硬上限保护元数据），
 * 同时保留 220 字尾预览供旧 UI 使用。纯函数，便于单测。
 */
export function buildDeliveryCheck(baseText, fullText, cueText = '') {
  const base = String(baseText ?? '');
  const full = String(fullText ?? '');
  const appended = full.startsWith(base) ? full.slice(base.length) : String(cueText || '');
  const appendedTail = appended.slice(0, 600);
  return {
    attached: true,
    channel: 'user_tail',
    targetRole: 'user',
    position: '最后一条 user 消息尾部',
    appendedTail,
    charCount: appendedTail.length,
    estTokens: Math.ceil(appendedTail.length / 1.5),
    tailPreview: full.slice(-220),
  };
}

export function computeChatToken(host) {
  const ctx = host?.getContext?.() || {};
  const chatId = ctx.chatId;
  if (chatId !== undefined && chatId !== null && chatId !== '') {
    return `chat:${Array.isArray(chatId) ? chatId.join('/') : chatId}`;
  }
  const chat = Array.isArray(host?.chat) ? host.chat : [];
  const first = chat[0];
  const fingerprint = `${first?.name || ''}:${String(first?.mes || '').slice(0, 24)}`;
  return `${ctx.groupId || ''}:${ctx.characterId ?? ''}:${ctx.name2 || ''}:${fingerprint}`;
}

// ============================================================================
// 回合绑定：消息身份、文本指纹、历史重定位（不依赖 host，便于纯函数测试与复用）
// ============================================================================

function fnv1aHash(input, seed = 2166136261) {
  let hash = seed >>> 0;
  const text = String(input ?? '');
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash.toString(36);
}

/** 双种子 FNV + 长度，稳定、无随机数，用于消息文本/请求归属指纹。 */
export function bindingTextHash(text) {
  const source = String(text ?? '');
  return `${fnv1aHash(source, 2166136261)}${fnv1aHash(source, 0x9e3779b9)}_${source.length}`;
}

function isUserLikeMessage(msg) {
  return Boolean(msg) && typeof msg === 'object' && (msg.is_user === true || msg.role === 'user');
}

function isSystemLikeMessage(msg) {
  return Boolean(msg) && typeof msg === 'object' && (msg.is_system === true || msg.role === 'system');
}

/** 兼容两种形态：宿主 chat 原生消息（mes）与 prompt-ready 的 OpenAI 风格消息（role/content）。 */
export function messageTextForBinding(msg) {
  if (!msg || typeof msg !== 'object') return '';
  if (typeof msg.mes === 'string') return msg.mes;
  if (msg.mes !== undefined && msg.mes !== null) return String(msg.mes);
  if (msg.content !== undefined && msg.content !== null) return extractTextFromMessageContent(msg.content);
  if (typeof msg.text === 'string') return msg.text;
  return '';
}

function normalizeBindingText(text, stripInlineRoll) {
  let value = String(text ?? '');
  if (typeof stripInlineRoll === 'function') {
    try {
      const stripped = stripInlineRoll(value);
      if (stripped && typeof stripped.cleanText === 'string') value = stripped.cleanText;
    } catch {
      /* 剥离失败时退回原文，避免把正常请求判为不匹配 */
    }
  }
  return value.replace(/\r\n?/g, '\n').replace(/\s+/g, ' ').trim();
}

function findLastUserMessage(chat) {
  if (!Array.isArray(chat)) return null;
  for (let i = chat.length - 1; i >= 0; i--) {
    const msg = chat[i];
    if (!msg || typeof msg !== 'object') continue;
    if (isSystemLikeMessage(msg)) continue;
    if (isUserLikeMessage(msg)) return { index: i, msg, text: messageTextForBinding(msg) };
  }
  return null;
}

/** 目标 AI 消息之前最近的一条 user 消息（跳过 AI 连发与系统消息；用于 commit 时校验「这一轮属于哪条 user」）。 */
function findPrecedingUserMessage(chat, aiIndex) {
  if (!Array.isArray(chat) || !Number.isFinite(Number(aiIndex))) return null;
  const start = Math.min(chat.length - 1, Math.floor(Number(aiIndex)) - 1);
  for (let i = start; i >= 0; i--) {
    const msg = chat[i];
    if (!msg || typeof msg !== 'object') continue;
    if (isSystemLikeMessage(msg) || !isUserLikeMessage(msg)) continue;
    return { index: i, msg, text: messageTextForBinding(msg) };
  }
  return null;
}

function messageRoleOf(msg) {
  if (isUserLikeMessage(msg)) return 'u';
  if (isSystemLikeMessage(msg)) return 's';
  return 'a';
}

/**
 * 历史条目绑定的稳定消息身份：
 * - 优先显式 ID（id/messageId/extra.id…）；
 * - 其次宿主时间戳（send_date/timestamp，编辑正文不变）；
 * - 都没有时退化为「角色 + 名字 + 正文指纹」（weak），仅用于 fixture/旧数据。
 */
export function computeMessageFingerprint(msg) {
  if (!msg || typeof msg !== 'object') {
    return { key: '', contentHash: '', strong: false, role: '', name: '' };
  }
  const role = messageRoleOf(msg);
  const name = String(msg.name || msg.extra?.name || '');
  const text = messageTextForBinding(msg);
  const contentHash = bindingTextHash(`${role}|${name}|${text}`);
  const explicitId = msg.id ?? msg.messageId ?? msg.msgId ?? msg.extra?.id ?? msg.extra?.messageId ?? msg.extra?.message_id;
  if (explicitId !== undefined && explicitId !== null && String(explicitId) !== '') {
    return { key: `id:${role}:${String(explicitId)}`, contentHash, strong: true, role, name };
  }
  const timestamp = msg.send_date ?? msg.timestamp ?? msg.time ?? msg.createdAt ?? msg.created_at;
  if (timestamp !== undefined && timestamp !== null && String(timestamp) !== '') {
    return { key: `ts:${role}:${name}:${String(timestamp)}`, contentHash, strong: true, role, name };
  }
  return { key: `wk:${role}:${name}:${contentHash}`, contentHash, strong: false, role, name };
}

const HISTORY_SNAPSHOT_KEYS = [
  'v', 'mode', 'cardId', 'deck', 'title', 'focus', 'roll', 'tier', 'tierShort', 'diceVisibility', 'anomaly',
  'arcStep', 'brief', 'dice', 'eventRoll', 'eventTier', 'eventTierShort', 'eventDiceVisibility', 'eventAnomaly', 'eventDice',
];

function stableStringifyForReconcile(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableStringifyForReconcile(item)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringifyForReconcile(value[key])}`).join(',')}}`;
}

function snapshotSubset(source, keys) {
  const out = {};
  if (!source || typeof source !== 'object') return out;
  for (const key of keys) {
    const value = source[key];
    if (value === undefined || value === null || value === '') continue;
    out[key] = value;
  }
  return out;
}

const SWIPE_CALIBRATION_DROP_KEYS = [
  ...HISTORY_SNAPSHOT_KEYS,
  'rawCue', 'deliveryCheck', 'contrastId', 'seedId', 'valveMode', 'eventDieTarget',
  'storyHandSummary', 'dailySummary',
];

/**
 * Swipe 删除只改当前分支正文/快照，不改楼层索引。旧 history 可能仍指向已删除分支
 * 的指纹与快照，必须按当前分支重建，不能保留旧 branch 的 cue/身份戳。
 */
function calibrateSwipeHistoryEntry(entry, fp, msgIndex, currentSnapshot) {
  const next = {
    ...entry,
    msgIndex,
    msgKey: fp.key,
    msgContentHash: fp.contentHash,
    msgStrong: fp.strong,
    msgRole: fp.role,
  };
  for (const key of SWIPE_CALIBRATION_DROP_KEYS) delete next[key];
  const compact = snapshotSubset(currentSnapshot, HISTORY_SNAPSHOT_KEYS);
  Object.assign(next, compact);
  if (Object.keys(compact).length > 0) {
    const cue = typeof compact.brief === 'string' ? compact.brief : '';
    next.status = 'injected';
    next.title = compact.title || '';
    next.rawCue = cue;
    next.charCount = cue.length;
    next.deliveryCheck = null;
  } else {
    next.status = 'skipped_prob';
    next.title = '未触发';
    next.rawCue = '';
    next.charCount = 0;
    next.deliveryCheck = null;
  }
  for (const key of Object.keys(next)) {
    if (next[key] === undefined) delete next[key];
  }
  return next;
}

/**
 * 删除消息后的历史重定位：
 * - 带 msgKey 的条目按稳定身份（或弱内容指纹）重定位；
 * - 旧无指纹条目优先用楼层注入快照（msg.extra.fate_director 的紧凑字段）匹配；
 * - 仍无法匹配时保守处理：末条删除出界者丢弃、原位编辑者保留原索引；
 *   若同索引已被其他条目的稳定身份占据，则视为旧条目对应消息已删除而丢弃。
 * - options.swipeDelete = { messageId, swipeId, newSwipeId }：原生 swipe 删除不移动楼层，
 *   仅校准被删消息所在楼层的历史指纹/快照，其他楼层保持不变。
 */
export function reconcileHistoryAfterDelete(history, chat, options = {}) {
  const list = Array.isArray(history) ? history : [];
  const messages = Array.isArray(chat) ? chat : [];
  const maxItems = Number.isFinite(Number(options.maxItems)) ? Math.max(1, Math.floor(Number(options.maxItems))) : 30;
  const fingerprints = messages.map((msg) => computeMessageFingerprint(msg));
  const snapshots = messages.map((msg) => readFloorSnapshot(msg));
  const swipeRequested = options.swipeDelete !== undefined && options.swipeDelete !== null;
  const swipeMessageId = Number(options.swipeDelete?.messageId);
  const swipeIndex = swipeRequested && Number.isInteger(swipeMessageId)
    && swipeMessageId >= 0 && swipeMessageId < messages.length
    ? swipeMessageId
    : -1;
  if (swipeRequested && swipeIndex < 0) {
    return {
      entries: list.slice(),
      matches: [],
      removed: 0,
      changed: false,
      swipe: { index: -1, hadEntries: false, branchChanged: false, calibrated: false },
    };
  }
  const swipeMode = swipeIndex >= 0;
  const indexOfEntry = (entry) => {
    const n = Number(entry?.msgIndex);
    return Number.isFinite(n) ? Math.floor(n) : -1;
  };
  const oldMax = list.reduce((max, entry) => Math.max(max, indexOfEntry(entry)), -1);
  // 历史记录的最大旧索引越界，说明发生了删除（至少 oldMax - (len-1) 条）。
  const deletedEvidence = oldMax >= messages.length ? oldMax - messages.length + 1 : 0;
  const resolved = new Array(list.length).fill(null);

  // Pass 1：稳定身份 key。
  for (let i = 0; i < list.length; i++) {
    const entry = list[i];
    // Swipe 删除不移动楼层：受影响楼层的所有历史条目都留在原楼层，随后统一校准。
    if (swipeMode && indexOfEntry(entry) === swipeIndex) {
      const targetFp = fingerprints[swipeIndex];
      const entryRole = entry?.msgRole || '';
      if (entryRole ? entryRole === targetFp.role : targetFp.role === 'a') {
        resolved[i] = { newIndex: swipeIndex, match: 'swipe-floor' };
        continue;
      }
    }
    const key = entry?.msgKey;
    if (!key) continue;
    const oldIndex = indexOfEntry(entry);
    const candidates = [];
    for (let j = 0; j < fingerprints.length; j++) if (fingerprints[j].key === key) candidates.push(j);
    if (candidates.length === 0) continue;
    let pool = candidates;
    if (entry.msgContentHash) {
      const sameContent = candidates.filter((j) => fingerprints[j].contentHash === entry.msgContentHash);
      if (sameContent.length > 0) pool = sameContent;
    }
    const role = entry.msgRole || '';
    const roleMatched = pool.filter((j) => !role || fingerprints[j].role === role);
    const finalPool = roleMatched.length > 0 ? roleMatched : pool;
    let best = finalPool[0];
    for (const j of finalPool) if (Math.abs(j - oldIndex) < Math.abs(best - oldIndex)) best = j;
    resolved[i] = { newIndex: best, match: 'key' };
  }

  // Pass 2：旧无指纹历史 —— 用楼层快照（cardId/roll/…）重定位。
  for (let i = 0; i < list.length; i++) {
    if (resolved[i]) continue;
    const entry = list[i];
    const entrySnapshot = snapshotSubset(entry, HISTORY_SNAPSHOT_KEYS);
    if (Object.keys(entrySnapshot).length === 0) continue;
    const target = stableStringifyForReconcile(entrySnapshot);
    const candidates = [];
    for (let j = 0; j < snapshots.length; j++) {
      if (!snapshots[j]) continue;
      if (stableStringifyForReconcile(snapshotSubset(snapshots[j], HISTORY_SNAPSHOT_KEYS)) === target) candidates.push(j);
    }
    if (candidates.length === 0) continue;
    const oldIndex = indexOfEntry(entry);
    let best = candidates[0];
    for (const j of candidates) if (Math.abs(j - oldIndex) < Math.abs(best - oldIndex)) best = j;
    resolved[i] = { newIndex: best, match: 'snapshot' };
  }

  // Pass 3：原位兜底（编辑/无指纹旧数据/强身份编辑）。
  const claimedBy = (index, self) => resolved.some((r, k) => k !== self && r && r.newIndex === index);
  for (let i = 0; i < list.length; i++) {
    if (resolved[i]) continue;
    const entry = list[i];
    const oldIndex = indexOfEntry(entry);
    if (!entry.msgKey) {
      // 旧无指纹历史：历史条目只可能来自 assistant 楼层（commit 仅对 AI 消息写史）。
      // 1) 原位仍是未被认领的 AI 消息：视为原位（正常编辑兼容）。
      if (
        oldIndex >= 0 && oldIndex < messages.length
        && fingerprints[oldIndex].role === 'a'
        && !claimedBy(oldIndex, i)
      ) {
        resolved[i] = { newIndex: oldIndex, match: 'legacy-index' };
        continue;
      }
      // 2) 原位已变成 user/system 或越界（前面删楼导致平移）：自旧索引向前找最近的
      //    未被认领的 AI 楼层作为落点；找不到则放弃（视为对应消息已删除）。
      let found = -1;
      for (let j = Math.min(oldIndex, messages.length - 1); j >= 0; j--) {
        if (fingerprints[j].role === 'a' && !claimedBy(j, i)) { found = j; break; }
      }
      if (found >= 0) resolved[i] = { newIndex: found, match: 'legacy-shift' };
      continue;
    }
    if (oldIndex < 0 || oldIndex >= messages.length) continue;
    const current = fingerprints[oldIndex];
    const entryRole = entry.msgRole || '';
    if (entryRole && current.role !== entryRole) continue;
    const claimedByOther = resolved.some((r, k) => k !== i && r && r.newIndex === oldIndex && r.match !== 'in-place-edit');
    if (entry.msgStrong) {
      // 强身份未命中任何消息：通常是被删除；但保留原位同角色作为「旧版本强身份仅按正文」编辑兜底。
      if (claimedByOther) continue;
      resolved[i] = { newIndex: oldIndex, match: 'in-place-strong' };
      continue;
    }
    // 弱指纹未命中：编辑正文（原位保留）或消息被删后整体平移（丢弃）。
    if (claimedByOther) continue;
    const shiftBefore = resolved.some((r, k) => {
      if (!r) return false;
      const oldK = indexOfEntry(list[k]);
      return oldK > oldIndex && r.newIndex === oldK - 1;
    });
    if (deletedEvidence > 0 && shiftBefore) continue;
    resolved[i] = { newIndex: oldIndex, match: 'in-place-edit' };
  }

  const entries = [];
  const matches = [];
  let removed = 0;
  let swipeAffectedEntries = 0;
  let swipeBranchChanged = false;
  let swipeCalibratedChanged = false;
  const swipeEntryCurrent = new Array(list.length).fill(false);
  const swipeCurrentSnapshot = swipeMode ? snapshots[swipeIndex] : null;
  const swipeCurrentSubset = swipeMode
    ? snapshotSubset(swipeCurrentSnapshot, HISTORY_SNAPSHOT_KEYS)
    : {};
  const swipeCurrentSubsetJson = swipeMode ? stableStringifyForReconcile(swipeCurrentSubset) : '';
  if (swipeMode) {
    for (let i = 0; i < list.length; i++) {
      const entry = list[i];
      if (indexOfEntry(entry) !== swipeIndex) continue;
      const targetFp = fingerprints[swipeIndex];
      const entryRole = entry?.msgRole || '';
      if (!(entryRole ? entryRole === targetFp.role : targetFp.role === 'a')) continue;
      swipeAffectedEntries++;
      const entrySubsetJson = stableStringifyForReconcile(snapshotSubset(entry, HISTORY_SNAPSHOT_KEYS));
      const identityCurrent = entry?.msgKey === targetFp.key
        && entry?.msgContentHash === targetFp.contentHash
        && entry?.msgStrong === targetFp.strong
        && entry?.msgRole === targetFp.role;
      const subsetCurrent = entrySubsetJson === swipeCurrentSubsetJson;
      if (entry?.msgKey && identityCurrent && subsetCurrent) swipeEntryCurrent[i] = true;
      // 旧无指纹条目只能用快照判断分支是否变化；已有指纹则必须身份与快照同时一致。
      const branchUnchanged = entry?.msgKey
        ? identityCurrent && subsetCurrent
        : subsetCurrent;
      if (!branchUnchanged) swipeBranchChanged = true;
    }
  }
  for (let i = 0; i < list.length; i++) {
    const entry = list[i];
    const r = resolved[i];
    if (!r || r.newIndex < 0 || r.newIndex >= messages.length) {
      removed++;
      continue;
    }
    const fp = fingerprints[r.newIndex];
    let nextEntry = {
      ...entry,
      msgIndex: r.newIndex,
      msgKey: entry.msgKey || fp.key,
      msgContentHash: fp.contentHash,
      msgStrong: fp.strong,
      msgRole: fp.role,
    };
    if (swipeMode && r.newIndex === swipeIndex && !swipeEntryCurrent[i]) {
      nextEntry = calibrateSwipeHistoryEntry(entry, fp, swipeIndex, swipeCurrentSnapshot);
      if (stableStringifyForReconcile(nextEntry) !== stableStringifyForReconcile(entry)) {
        swipeCalibratedChanged = true;
      }
    } else if (swipeMode) {
      // Swipe 删除不改变任何楼层索引：非受影响楼层以及已匹配当前分支的条目必须保持原样。
      nextEntry = entry;
    }
    entries.push(nextEntry);
    matches.push({ oldIndex: indexOfEntry(entry), newIndex: r.newIndex, match: r.match });
  }
  const trimmed = entries.length > maxItems ? entries.slice(entries.length - maxItems) : entries;
  const indexChanged = list.some((entry, i) => {
    const r = resolved[i];
    const newIndex = r && r.newIndex >= 0 && r.newIndex < messages.length ? r.newIndex : -1;
    return newIndex !== indexOfEntry(entry);
  });
  const changed = indexChanged || entries.length !== list.length || trimmed.length !== list.length
    || swipeCalibratedChanged;
  const result = {
    entries: trimmed,
    matches,
    removed: removed + (entries.length - trimmed.length),
    changed,
  };
  if (swipeMode) {
    result.swipe = {
      index: swipeIndex,
      hadEntries: swipeAffectedEntries > 0,
      branchChanged: swipeBranchChanged,
      calibrated: swipeCalibratedChanged,
    };
  }
  return result;
}

function extractTextFromMessageContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join('\n');
  }
  return '';
}

function appendTailToMessageContent(content, addition) {
  if (typeof content === 'string') {
    const trimmed = content.replace(/\s+$/, '');
    return trimmed ? `${trimmed}\n\n${addition}` : addition;
  }
  if (Array.isArray(content)) {
    const cloned = content.map((part) => (part && typeof part === 'object' ? { ...part } : part));
    for (let i = cloned.length - 1; i >= 0; i--) {
      if (cloned[i] && cloned[i].type === 'text' && typeof cloned[i].text === 'string') {
        const trimmed = cloned[i].text.replace(/\s+$/, '');
        cloned[i].text = trimmed ? `${trimmed}\n\n${addition}` : addition;
        return cloned;
      }
    }
    cloned.push({ type: 'text', text: `\n\n${addition}` });
    return cloned;
  }
  return addition;
}

function stripInlineFromContent(content, stripInlineRoll) {
  if (typeof content === 'string') return stripInlineRoll(content).cleanText;
  if (Array.isArray(content)) {
    return content.map((part) => (
      part && part.type === 'text' && typeof part.text === 'string'
        ? { ...part, text: stripInlineRoll(part.text).cleanText }
        : part
    ));
  }
  return content;
}

function diceSnapshotDetail(dice) {
  if (!dice) return null;
  return {
    roll: dice.roll,
    tierLabel: dice.tierLabel || '',
    tierShort: dice.tierShort || '',
    tierColor: dice.tierColor || '',
    visibility: dice.visibility === 'stealth' ? 'stealth' : 'visible',
    directive: dice.directive || dice.tierCue || '',
    anomalyText: dice.anomalyText || dice.anomaly || '',
  };
}

export const LOCK_DECISION_MAX_BYTES = 3900;
const LOCK_TEXT_ENCODER = typeof TextEncoder === 'function' ? new TextEncoder() : null;
const LOCK_ITEM_DROP_KEYS = new Set(['cueText', 'id', 'lens', 'shuffleUpdate', 'moduleShort', 'trackIcon']);
const LOCK_DICE_DROP_KEYS = new Set(['directive', 'anomalyText', 'tierCue', 'tierLabel', 'difficultyLabel', 'detail', 'raw', 'prompt', 'text', 'notes', 'meta']);

function lockJsonBytes(value) {
  try {
    const json = JSON.stringify(value);
    if (!json) return 0;
    return LOCK_TEXT_ENCODER ? LOCK_TEXT_ENCODER.encode(json).length : json.length * 3;
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

function clipLockText(value, maxChars) {
  const text = typeof value === 'string' ? value : '';
  if (text.length <= maxChars) return text;
  return [...text].slice(0, maxChars).join('');
}

/**
 * 日常组合包每个条目都带一份 item.cueText / item.text / item.lens 副本；
 * swipe 复投只要 items[].text 和 prompt 用到的迷你字段，
 * 超长 lock 时去掉副本，避免 lastTurnLock 突破扩展元数据 4KB 上限。
 */
function compactSingleDecisionForLock(singleDecision) {
  if (!singleDecision || typeof singleDecision !== 'object') return singleDecision;
  const out = {};
  for (const [key, value] of Object.entries(singleDecision)) {
    if (key === 'items' || key === 'shuffleUpdate') continue;
    out[key] = value;
  }
  if (Array.isArray(singleDecision.items)) {
    out.items = singleDecision.items.map((item) => {
      if (!item || typeof item !== 'object') return item;
      const compact = {};
      for (const [key, value] of Object.entries(item)) {
        if (LOCK_ITEM_DROP_KEYS.has(key)) continue;
        compact[key] = value;
      }
      if (compact.text === undefined && item.cueText !== undefined) compact.text = item.cueText;
      return compact;
    });
  }
  return out;
}

function lockFits(value) {
  return lockJsonBytes(value) <= LOCK_DECISION_MAX_BYTES;
}

/**
 * 超限时先裁骰子决策冗余：保留复投/展示必需字段（roll/anomaly/tier/directive 短文本等），
 * 去掉长 tierCue/anomalyText/展示标签；正常体积的 lock 不会走到这里。
 */
function stripDiceDecisionForLock(dice) {
  if (!dice || typeof dice !== 'object') return dice;
  const out = {};
  for (const [key, value] of Object.entries(dice)) {
    if (LOCK_DICE_DROP_KEYS.has(key)) continue;
    out[key] = value;
  }
  if (dice.directive !== undefined || dice.tierCue !== undefined) {
    out.directive = clipLockText(dice.directive || dice.tierCue || '', 40);
  }
  if (dice.anomalyText !== undefined) out.anomalyText = clipLockText(dice.anomalyText, 40);
  return out;
}

function stripItemMetadata(item, { keepContrast = true, keepSubtraction = true, keepForeshadow = false } = {}) {
  if (!item || typeof item !== 'object') return item;
  const out = { ...item };
  delete out.contrast;
  if (keepContrast && item.contrast && typeof item.contrast === 'object') {
    out.contrast = { container: clipLockText(item.contrast.container, 40), payload: clipLockText(item.contrast.payload, 60) };
  }
  delete out.subtraction;
  if (keepSubtraction && item.subtraction && typeof item.subtraction === 'object') {
    out.subtraction = { label: clipLockText(item.subtraction.label, 30), text: clipLockText(item.subtraction.text, 80) };
  }
  if (!keepForeshadow) delete out.foreshadow;
  for (const key of ['lens', 'moduleShort', 'trackIcon', 'cueText', 'id', 'shuffleUpdate', 'shortLabel', 'contrastId', 'seedId']) delete out[key];
  if (typeof out.title === 'string') out.title = clipLockText(out.title, 60);
  return out;
}

/**
 * P2-3：lastTurnLock 硬预算。任何路径返回前都以 UTF-8 JSON 字节实测；
 * 超限时按「骰子冗余 → 条目元数据 → 条目正文 → 条目数/精简字段 → 显式失败(null)」顺序裁剪。
 * 正常体积的 lock（≤3900B）原样返回，不改变既有行为。
 */
function fitLockDecisionToBudget(lock) {
  if (!lock || typeof lock !== 'object') return null;
  if (lockFits(lock)) return lock;
  let next = { ...lock, singleDecision: compactSingleDecisionForLock(lock.singleDecision) };
  if (lockFits(next)) return next;
  // 1) 裁骰子决策冗余。
  next = { ...next, diceDecision: stripDiceDecisionForLock(next.diceDecision) };
  if (next.eventDiceDecision) next = { ...next, eventDiceDecision: stripDiceDecisionForLock(next.eventDiceDecision) };
  if (typeof next.eventDieTarget === 'string') next = { ...next, eventDieTarget: clipLockText(next.eventDieTarget, 40) };
  if (lockFits(next)) return next;
  // 2) 外层 cueText 只用于标记“有锁定注入原文”；先截短它，优先保住日常条目语义。
  next = { ...next, cueText: clipLockText(next.cueText, 600) };
  if (lockFits(next)) return next;
  if (next.singleDecision && Array.isArray(next.singleDecision.items)) {
    next = {
      ...next,
      singleDecision: { ...next.singleDecision, cueText: clipLockText(next.singleDecision.cueText, 300) },
    };
    if (lockFits(next)) return next;
  }
  // 3) 极端体量时继续压缩两份重复总令（外层只做标记，single 顶层仅作历史回退）。
  next = { ...next, cueText: clipLockText(next.cueText, 30) };
  if (next.singleDecision && Array.isArray(next.singleDecision.items)) {
    next = {
      ...next,
      singleDecision: { ...next.singleDecision, cueText: clipLockText(next.singleDecision.cueText, 30) },
    };
    if (lockFits(next)) return next;
    // 4) 逐级缩短条目正文。
    for (const limit of [220, 140, 80, 40]) {
      next = {
        ...next,
        singleDecision: {
          ...next.singleDecision,
          items: next.singleDecision.items.map((item) => (
            item && typeof item === 'object' && typeof item.text === 'string'
              ? { ...item, text: clipLockText(item.text, limit) }
              : item
          )),
        },
      };
      if (lockFits(next)) return next;
    }
    // 5) 裁剪条目元数据（对比度/减法/伏笔/短标签），保留 track/title/text/cardId/moduleId。
    next = {
      ...next,
      singleDecision: {
        ...next.singleDecision,
        items: next.singleDecision.items.map((item) => stripItemMetadata(item, { keepContrast: false, keepSubtraction: false })),
      },
    };
    if (lockFits(next)) return next;
    // 6) 压条目数量与最短正文，保留手牌/卡牌引用（cardId/kind/track）。
    for (const cap of [12, 6, 3]) {
      next = {
        ...next,
        singleDecision: {
          ...next.singleDecision,
          items: next.singleDecision.items.slice(0, cap).map((item) => {
            if (!item || typeof item !== 'object') return item;
            const minimal = {
              track: clipLockText(item.track, 24),
              title: clipLockText(item.title, 30),
              text: clipLockText(item.text, 20),
            };
            if (item.kind) minimal.kind = clipLockText(item.kind, 24);
            if (item.cardId) minimal.cardId = clipLockText(item.cardId, 48);
            if (item.moduleId) minimal.moduleId = clipLockText(item.moduleId, 24);
            return minimal;
          }),
        },
      };
      if (lockFits(next)) return next;
    }
    // 7) 剥掉条目，仅留卡牌/手牌引用与决策核心。
    next = {
      ...next,
      singleDecision: {
        triggered: next.singleDecision.triggered === true,
        kind: clipLockText(next.singleDecision.kind, 24),
        cardId: clipLockText(next.singleDecision.cardId, 64),
        moduleId: clipLockText(next.singleDecision.moduleId, 24),
        title: clipLockText(next.singleDecision.title, 40),
        cueText: clipLockText(next.singleDecision.cueText, 20),
      },
    };
    if (lockFits(next)) return next;
  }
  // 8) 极端兜底：只保留回合推进/骰子/卡牌引用所需最小字段。
  next = {
    cueText: clipLockText(next.cueText, 20),
    arcDecision: next.arcDecision
      ? {
        kind: 'arc',
        actNumber: next.arcDecision.actNumber,
        beatIndex: next.arcDecision.beatIndex,
        beatCount: next.arcDecision.beatCount,
        subState: clipLockText(next.arcDecision.subState, 24),
      }
      : null,
    singleDecision: next.singleDecision && typeof next.singleDecision === 'object'
      ? {
        triggered: next.singleDecision.triggered === true,
        kind: clipLockText(next.singleDecision.kind, 24),
        cardId: clipLockText(next.singleDecision.cardId, 64),
      }
      : null,
    diceDecision: next.diceDecision && typeof next.diceDecision === 'object'
      ? {
        roll: next.diceDecision.roll,
        anomaly: next.diceDecision.anomaly === true,
        tierShort: clipLockText(next.diceDecision.tierShort, 16),
        visibility: next.diceDecision.visibility === 'stealth' ? 'stealth' : 'visible',
      }
      : null,
    eventDiceDecision: next.eventDiceDecision && typeof next.eventDiceDecision === 'object'
      ? {
        roll: next.eventDiceDecision.roll,
        anomaly: next.eventDiceDecision.anomaly === true,
        tierShort: clipLockText(next.eventDiceDecision.tierShort, 16),
      }
      : null,
    eventDieTarget: typeof next.eventDieTarget === 'string' ? clipLockText(next.eventDieTarget, 20) : next.eventDieTarget,
    valveMode: clipLockText(next.valveMode, 16) || 'open',
  };
  if (lockFits(next)) return next;
  // 9) 显式失败：调用方不得落盘超限 lock。
  return null;
}

/**
 * 写入 lastTurnLock 的紧凑决策：只保留 swipe 复投需要的日常/骰子结果。
 * 绝不携带 story arc 的 swipe 回滚计划或整手牌（那是运行时瞬态）。
 */
export function compactLockDecision(decision) {
  if (!decision || typeof decision !== 'object') return null;
  const lock = {
    cueText: decision.cueText || '',
    arcDecision: decision.arcDecision
      ? {
        kind: 'arc',
        actNumber: decision.arcDecision.actNumber,
        beatIndex: decision.arcDecision.beatIndex,
        beatCount: decision.arcDecision.beatCount,
        subState: decision.arcDecision.subState,
      }
      : null,
    singleDecision: decision.singleDecision || null,
    diceDecision: decision.diceDecision || null,
    eventDiceDecision: decision.eventDiceDecision || null,
    eventDieTarget: decision.eventDieTarget || null,
    valveMode: decision.valveMode || 'open',
  };
  return fitLockDecisionToBudget(lock);
}

function trimStringByUtf8Bytes(text, maxBytes) {
  const source = String(text ?? '');
  if (!(Number(maxBytes) > 0)) return '';
  if (reportByteLength(source) <= maxBytes) return source;
  const chars = Array.from(source);
  let lo = 0;
  let hi = chars.length;
  let best = '';
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const candidate = chars.slice(0, mid).join('');
    if (reportByteLength(candidate) <= maxBytes) {
      best = candidate;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

function clipReportString(value, maxChars) {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'string' ? value : String(value);
  return text.length > maxChars ? text.slice(0, maxChars) : text;
}

/**
 * P1-3：lastTurnReport 硬上限（UTF-8 JSON 字节严格 ≤ 4096）。
 * 在 buildDeliveryCheck 写回之后、持久化之前调用；先走 reportBudget 的结构化压缩，
 * 若仍超限（超长暗线/尾注/异常元数据），继续裁剪可选字段并最终保底核心字段。
 * 返回新对象（或原对象，当已满足预算时）。
 */
export function enforceReportHardLimit(report, maxBytes = REPORT_HARD_MAX_BYTES) {
  if (!report || typeof report !== 'object') return report;
  const limit = Math.max(256, Math.min(REPORT_HARD_MAX_BYTES, Number(maxBytes) || REPORT_HARD_MAX_BYTES));
  let out;
  try {
    out = enforceReportByteBudget(report, limit);
  } catch {
    // 畸形报告（循环引用 / toJSON 抛错 / BigInt 等）不能让预算兜底中断。
    out = report;
  }
  if (!out || typeof out !== 'object') out = report;
  if (reportByteLength(out) <= limit) return out;

  try {
    out = JSON.parse(JSON.stringify(out));
    if (!out || typeof out !== 'object' || Array.isArray(out)) out = report;
  } catch {
    // 不可序列化的报告：只保留可安全写入的顶层标量核心字段。
    const safeTop = (value) => (typeof value === 'string' ? value : '');
    out = {
      status: clipReportString(safeTop(report.status) || 'injected', 24),
      timestamp: Number.isFinite(Number(report.timestamp)) ? Number(report.timestamp) : 0,
      turnIndex: Number.isFinite(Number(report.turnIndex)) ? Number(report.turnIndex) : 0,
      summaryTitle: clipReportString(safeTop(report.summaryTitle), 48),
      composedPrompt: '',
      segmentsMeta: [],
    };
  }
  // 1) 裁剪 reportBudget 未覆盖的可选字段（超长暗线、尾注、杂项元数据）。
  if (typeof out.deliveryCheck === 'object' && out.deliveryCheck) {
    const dc = out.deliveryCheck;
    out.deliveryCheck = {
      attached: Boolean(dc.attached),
      channel: clipReportString(dc.channel, 24),
      ...(dc.targetRole ? { targetRole: clipReportString(dc.targetRole, 12) } : {}),
      ...(dc.position ? { position: clipReportString(dc.position, 40) } : {}),
      ...(typeof dc.appendedTail === 'string' && dc.appendedTail ? { appendedTail: clipReportString(dc.appendedTail, 60) } : {}),
      ...(typeof dc.tailPreview === 'string' && dc.tailPreview ? { tailPreview: clipReportString(dc.tailPreview, 60) } : {}),
    };
  }
  if (Array.isArray(out.foreshadowNotes)) {
    out.foreshadowNotes = out.foreshadowNotes.slice(0, 3).map((note) => (
      note && typeof note === 'object' ? { ...note, text: clipReportString(String(note.text || ''), 40) } : clipReportString(String(note), 40)
    ));
  }
  if (Array.isArray(out.foreshadowSummary)) out.foreshadowSummary = out.foreshadowSummary.slice(0, 3).map((line) => clipReportString(String(line), 40));
  if (typeof out.foreshadowSummary === 'string') out.foreshadowSummary = clipReportString(out.foreshadowSummary, 60);
  out.segmentsMeta = [];
  delete out.dailyItems;
  delete out.dailyDecisionMeta;
  if (out.decisionXray) out.decisionXray = null;
  if (typeof out.eventDieTarget === 'string') out.eventDieTarget = clipReportString(out.eventDieTarget, 48);
  else if (out.eventDieTarget && typeof out.eventDieTarget === 'object') {
    out.eventDieTarget = reportByteLength(out.eventDieTarget) > 160 ? null : out.eventDieTarget;
  }
  for (const key of ['polarity', 'requestedPolarity', 'audienceMode', 'injectSlot', 'diceVisibility', 'eventDiceVisibility', 'valveMode', 'status', 'arcSubState', 'arcStage', 'arcCut', 'arcTwist', 'singleLens', 'singlePhase']) {
    if (typeof out[key] === 'string') out[key] = clipReportString(out[key], 40);
  }
  for (const key of ['summaryTitle', 'storyHandSummary', 'dailySummary', 'reasonText', 'diceTier', 'diceTierShort', 'eventDiceTier', 'eventDiceTierShort']) {
    if (typeof out[key] === 'string') out[key] = clipReportString(out[key], 48);
  }
  for (const key of ['savedSample', 'sample', 'debug', 'xray', 'notes']) {
    if (key in out) {
      out[key] = typeof out[key] === 'string' ? clipReportString(out[key], 40) : null;
    }
  }
  if (reportByteLength(out) <= limit) return out;

  // 2) 先截断总令正文，保留其余已裁剪字段。
  out.composedPrompt = trimStringByUtf8Bytes(out.composedPrompt, 80);
  const overheadWithPrompt = reportByteLength({ ...out, composedPrompt: '' });
  if (overheadWithPrompt < limit) {
    out.composedPrompt = trimStringByUtf8Bytes(out.composedPrompt, Math.max(0, limit - overheadWithPrompt));
    out.charCount = out.composedPrompt.length;
    out.estTokens = Math.ceil(out.composedPrompt.length / 1.5);
    out.__composedPromptTrimmed = true;
    if (reportByteLength(out) <= limit) return out;
  }

  // 3) 保底核心字段（剥离一切可选元数据）。
  const core = {
    status: clipReportString(out.status, 24) || 'injected',
    timestamp: Number.isFinite(Number(out.timestamp)) ? Number(out.timestamp) : 0,
    turnIndex: Number.isFinite(Number(out.turnIndex)) ? Number(out.turnIndex) : 0,
    summaryTitle: clipReportString(out.summaryTitle || '', 48),
    composedPrompt: '',
    segmentsMeta: [],
    valveMode: clipReportString(out.valveMode, 12) || 'open',
    eventDieTarget: typeof out.eventDieTarget === 'string' ? clipReportString(out.eventDieTarget, 24) : null,
    diceRoll: out.diceRoll,
    diceTierShort: clipReportString(out.diceTierShort || '', 8),
    diceVisibility: clipReportString(out.diceVisibility || '', 12),
    eventDiceRoll: out.eventDiceRoll,
    eventDiceTierShort: clipReportString(out.eventDiceTierShort || '', 8),
    eventDiceVisibility: clipReportString(out.eventDiceVisibility || '', 12),
    decisionXray: null,
    deliveryCheck: out.deliveryCheck && typeof out.deliveryCheck === 'object'
      ? {
        attached: Boolean(out.deliveryCheck.attached),
        channel: clipReportString(out.deliveryCheck.channel, 16) || 'user_tail',
        ...(typeof out.deliveryCheck.appendedTail === 'string' && out.deliveryCheck.appendedTail
          ? { appendedTail: clipReportString(out.deliveryCheck.appendedTail, 40) }
          : {}),
        ...(typeof out.deliveryCheck.tailPreview === 'string' && out.deliveryCheck.tailPreview
          ? { tailPreview: clipReportString(out.deliveryCheck.tailPreview, 40) }
          : {}),
      }
      : undefined,
    charCount: 0,
    estTokens: 0,
  };
  if (core.deliveryCheck === undefined) delete core.deliveryCheck;
  const coreOverhead = reportByteLength({ ...core, composedPrompt: '' });
  if (coreOverhead <= limit) {
    core.composedPrompt = trimStringByUtf8Bytes(String(out.composedPrompt ?? ''), Math.max(0, limit - coreOverhead));
    core.charCount = core.composedPrompt.length;
    core.estTokens = Math.ceil(core.composedPrompt.length / 1.5);
    core.__composedPromptTrimmed = true;
    if (reportByteLength(core) <= limit) return core;
  }
  // 4) 最终兜底：只留最小核心，保证绝不超限写入。
  const minimal = {
    status: clipReportString(core.status, 24) || 'injected',
    timestamp: core.timestamp,
    turnIndex: core.turnIndex,
    summaryTitle: clipReportString(core.summaryTitle || '', 24),
    composedPrompt: '',
    segmentsMeta: [],
    valveMode: 'open',
    charCount: 0,
    estTokens: 0,
    __composedPromptTrimmed: true,
  };
  const minimalOverhead = reportByteLength(minimal);
  if (minimalOverhead < limit) minimal.composedPrompt = trimStringByUtf8Bytes('', 0);
  if (reportByteLength(minimal) <= limit) return minimal;
  return { status: 'injected', composedPrompt: '' };
}

/**
 * P1-6：以真实 activeArc 解析出的当前 subState 为准；返回 { state, hand, matches, hasPending }。
 * 只有 pendingHand.subState 与当前解析 subState 严格一致时才视为可注入/可消费的手牌。
 */
export function resolveTurnHandState(activeArc, arcDecision = null) {
  let parsed = null;
  try {
    parsed = activeArc ? resolveArcSubState(activeArc) : null;
  } catch {
    parsed = null;
  }
  let state = ARC_CARD_SUB_STATES.includes(parsed) ? parsed : null;
  if (!state && ARC_CARD_SUB_STATES.includes(arcDecision?.subState)) state = arcDecision.subState;
  const pending = activeArc && typeof activeArc === 'object' ? activeArc.pendingHand || null : null;
  const matches = Boolean(state && pending && typeof pending === 'object' && pending.subState === state && ARC_CARD_SUB_STATES.includes(pending.subState));
  return {
    state,
    hand: matches ? pending : null,
    matches,
    hasPending: Boolean(pending),
    cardState: Boolean(state),
  };
}

function buildRequestBinding(chat, chatToken, stripInlineRoll) {
  const list = Array.isArray(chat) ? chat : [];
  const target = findLastUserMessage(list);
  const normalizedText = target ? normalizeBindingText(target.text, stripInlineRoll) : '';
  const targetFingerprint = target ? computeMessageFingerprint(target.msg) : null;
  return {
    chatToken,
    hasTarget: Boolean(target),
    targetIndex: target ? target.index : -1,
    targetTextHash: bindingTextHash(normalizedText),
    targetTextLength: normalizedText.length,
    targetName: target ? String(target.msg?.name || '') : '',
    // 稳定消息身份（id / send_date / timestamp）：仅当 prompt-ready 侧也携带强身份时参与校验。
    targetKey: targetFingerprint?.key || '',
    targetStrong: targetFingerprint?.strong === true,
    targetContentHash: targetFingerprint?.contentHash || '',
    userCount: list.filter((msg) => isUserLikeMessage(msg) && !isSystemLikeMessage(msg)).length,
  };
}

export function createTurnTransactionManager({
  host,
  getRuntimeData,
  getGlobalSettings = () => ({}),
  onStateUpdated = null,
  onLivePulse = null,
  stripInlineRoll = (text) => ({ cleanText: text }),
}) {
  let current = null;
  let sequence = 0;
  let armedOneShotRoll = null;
  // 客观事件骰：与玩家一次性骰完全平级的内存挂起槽（各自独立挂起 / 核销 / 保活）。
  let armedEventRoll = null;
  // 已挂起的具体日常卡：与 armedOneShotRoll 平级的内存槽，只在落地提交时核销。
  let armedDailyCue = null;
  let armedIdentitySeq = 0;
  let forceNextTrigger = false;
  let endedCleanupTimer = null;

  /**
   * 每次挂起都打一个稳定身份戳：在途回合只核销「它当时真正用掉的那一份」。
   * 没有身份戳时，玩家在演算中重抽的新卡会被旧回合的提交一并清掉（静默吞卡）。
   */
  function nextArmedId(prefix) {
    armedIdentitySeq += 1;
    return `${prefix}_${Date.now().toString(36)}_${armedIdentitySeq}`;
  }

  /** 聊天 id 用于给持久化的挂起骰定归属；取不到时返回空串（保持旧行为）。 */
  function readChatId(host) {
    try {
      return String(host?.chatId || host?.getContext?.()?.chatId || '');
    } catch {
      return '';
    }
  }

  function cancelEndedCleanup() {
    if (endedCleanupTimer) {
      clearTimeout(endedCleanupTimer);
      endedCleanupTimer = null;
    }
  }

  function injectD0(cueText) {
    try {
      const promptType = host?.extension_prompt_types?.IN_CHAT ?? 1;
      host?.setExtensionPrompt?.(PROMPT_TAG, cueText || '', promptType, 0, false);
    } catch (err) {
      recordDiagnostic({
        scope: 'turnTransaction.injectD0',
        level: 'warn',
        code: 'D0_INJECT_FAILED',
        message: err?.message || 'setExtensionPrompt failed',
        detail: null,
      });
    }
  }

  // ---------- 骰子/强制触发的回合级预订状态 ----------
  function getArmedRoll() {
    return armedOneShotRoll;
  }

  function setArmedRoll(spec) {
    armedOneShotRoll = spec
      ? { ...spec, armedId: spec.armedId || nextArmedId('roll') }
      : null;
    if (spec) {
      const chatState = getChatState(host);
      // 挂起手掷与「跳过下轮」严格互斥，避免两个意图互相打架。
      if (chatState.skipNextTurn) chatState.skipNextTurn = false;
      if (chatState.stagedRoll) {
        chatState.stagedRoll = null;
        saveChatState(host);
      }
    }
    onStateUpdated?.();
    return armedOneShotRoll;
  }

  function clearArmedRoll() {
    armedOneShotRoll = null;
  }

  // ---------- 客观事件骰挂起槽（与玩家骰平级） ----------
  function getArmedEventRoll() {
    return armedEventRoll;
  }

  function setArmedEventRoll(spec) {
    armedEventRoll = spec
      ? { ...spec, armedId: spec.armedId || nextArmedId('event') }
      : null;
    if (armedEventRoll) {
      const chatState = getChatState(host);
      if (chatState.skipNextTurn) chatState.skipNextTurn = false;
    }
    onStateUpdated?.();
    return armedEventRoll;
  }

  function clearArmedEventRoll() {
    armedEventRoll = null;
    onStateUpdated?.();
  }

  // ---------- 日常卡挂起槽（生命周期与一次性骰点严格一致） ----------
  function getArmedDailyCue() {
    return armedDailyCue;
  }

  function setArmedDailyCue(payload) {
    armedDailyCue = payload && typeof payload === 'object'
      ? { ...payload, armedId: payload.armedId || nextArmedId('daily'), rolledAt: Number(payload.rolledAt) || Date.now() }
      : null;
    if (armedDailyCue) {
      const chatState = getChatState(host);
      // 与「跳过下轮 / 临时静音」严格互斥。
      if (chatState.skipNextTurn) chatState.skipNextTurn = false;
    }
    onStateUpdated?.();
    return armedDailyCue;
  }

  function clearArmedDailyCue() {
    armedDailyCue = null;
    onStateUpdated?.();
  }

  /**
   * 统一取消入口：清空挂起日常卡，并撤掉由它带出的「下轮必触发」，
   * 避免取消后状态栏又冒出一颗新的待命胶囊（看起来像没取消成功）。
   */
  function cancelArmedDaily() {
    armedDailyCue = null;
    forceNextTrigger = false;
    onStateUpdated?.();
  }

  /** 统一取消入口：清空内存挂起骰与持久化待命骰，并解除本轮去重锁。 */
  function cancelArmedRoll() {
    clearStagedRoll();
  }

  /** 切换聊天时清空所有进程内一次性状态，避免暗骰/强制触发串台到新聊天。 */
  function resetTransient() {
    armedOneShotRoll = null;
    armedEventRoll = null;
    armedDailyCue = null;
    forceNextTrigger = false;
    // 持久化的挂起骰归属某个聊天：切聊时只有确认是别的聊天留下的才清理，绝不误删本聊天的合法挂起。
    const chatState = getChatState(host);
    const chatId = readChatId(host);
    if (chatState?.stagedRoll?.chatId && chatId && chatState.stagedRoll.chatId !== chatId) {
      chatState.stagedRoll = null;
      saveChatState(host);
    }
  }

  function getForceNextTrigger() {
    return forceNextTrigger;
  }

  function setForceNextTrigger(value) {
    forceNextTrigger = Boolean(value);
    onStateUpdated?.();
    return forceNextTrigger;
  }

  function toggleForceNextTrigger() {
    return setForceNextTrigger(!forceNextTrigger);
  }

  // ---------- 事务状态动作 ----------
  function prepare(pipelineResult, context = {}) {
    const chatToken = computeChatToken(host);
    // 跨管理器兜底：同一 host 上已有别的管理器落定的活跃事务时，按聊天归属串行化/拒绝。
    const hostActive = host && typeof host === 'object' ? ACTIVE_HOST_TURNS.get(host) : null;
    if (hostActive && (!current || hostActive.turnId !== current.turnId)) {
      if (hostActive.chatToken === chatToken) {
        recordDiagnostic({
          scope: 'turnTransaction.prepare',
          level: 'warn',
          code: 'TURN_OVERLAP_REJECTED',
          message: 'Overlapping prepare in the same chat was rejected by the host-level active turn registry.',
          detail: {
            activeTurnId: hostActive.turnId,
            incomingType: pipelineResult?.type || null,
          },
        });
        return null;
      }
      // 另一个聊天的事务尚未清理：安全终止它，再开始新聊天的回合。
      try { hostActive.abort?.(); } catch { /* ignore */ }
    }
    // 同一聊天存在未落定事务时不覆盖、不中止旧事务：拒绝重叠 prepare，
    // 保证先到消息只能提交到与它绑定的那一轮决策。
    if (current && !TERMINAL_STATES.has(current.state)) {
      if (current.chatToken === chatToken) {
        // 惰性跳过事务（总开关关闭/类型屏蔽）不携带注入或决策，允许新的惰性事务替换，
        // 保持「关闭时每次重生成都清槽、0 注入、0 消费」的既有行为；活跃事务之间绝不替换。
        const bothInert = current.inert === true && pipelineResult?.inert === true;
        // 上一代生成已明确结束（GENERATION_ENDED）后的新发送属于顺序回合：允许替换旧事务。
        const sequentialAfterEnd = Boolean(current.endedAt);
        if (!bothInert && !sequentialAfterEnd) {
          recordDiagnostic({
            scope: 'turnTransaction.prepare',
            level: 'warn',
            code: 'TURN_OVERLAP_REJECTED',
            message: 'Overlapping prepare in the same chat was rejected; the unsettled transaction stays bound to its own turn.',
            detail: {
              activeTurnId: current.turnId,
              activeState: current.state,
              incomingType: pipelineResult?.type || null,
            },
          });
          return null;
        }
      }
      abort('superseded');
    }
    cancelEndedCleanup();
    clearAllExtensionPrompts(host);

    const turnId = context.turnId && typeof context.turnId === 'string'
      ? context.turnId
      : `turn_${Date.now().toString(36)}_${++sequence}`;
    const createdAt = Date.now();
    const injectionMode = context.injectionMode || 'user_tail';
    const requestContext = {
      turnId,
      chatToken,
      createdAt,
      userHash: context.userHash || '',
      injectionMode,
      target: buildRequestBinding(host?.chat, chatToken, stripInlineRoll),
    };
    const tx = {
      turnId,
      state: TURN_STATES.PREPARED,
      chatToken,
      requestContext,
      attachedPrompt: null,
      userHash: context.userHash || '',
      isGroup: Boolean(context.isGroup),
      isSwipeOrRegen: Boolean(pipelineResult.isSwipeOrRegen),
      injectionMode,
      cueText: pipelineResult.cueText || '',
      stripInlineFromUserTail: Boolean(pipelineResult.stripInlineFromUserTail),
      decision: pipelineResult.decision,
      report: pipelineResult.report,
      dailyActive: pipelineResult.dailyActive,
      // 日常护航态：本轮重型日常让路给故事链，只保留分域减法。
      escort: pipelineResult.escort === true,
      valveMode: pipelineResult.valveMode || pipelineResult.decision?.valveMode || 'open',
      turnHistory: context.turnHistory || null,
      reserved: { ...(pipelineResult.reservePlan || {}) },
      inert: pipelineResult.inert === true,
      endedCleanupTimer: null,
      createdAt,
    };
    Object.defineProperties(tx, {
      attached: { get: () => tx.state === TURN_STATES.ATTACHED, enumerable: false },
      consumedStagedRollId: { get: () => tx.reserved.stagedRollId || null, enumerable: false },
    });
    current = tx;
    if (!tx.inert && host && typeof host === 'object') {
      ACTIVE_HOST_TURNS.set(host, {
        turnId: tx.turnId,
        chatToken: tx.chatToken,
        abort: () => { if (current?.turnId === tx.turnId) abort('superseded'); },
      });
    }

    if (tx.injectionMode === 'd0_system' && tx.cueText) {
      injectD0(tx.cueText);
      tx.state = TURN_STATES.ATTACHED;
    }
    onLivePulse?.();
    onStateUpdated?.();
    return tx;
  }

  function attachToPromptReady(eventData, options = {}) {
    const tx = current;
    if (!eventData || eventData.dryRun === true || !tx) return { attached: false, reason: 'no_transaction' };
    // D0 模式在 prepare 阶段已写入系统槽（state=ATTACHED）；prompt-ready 事件一律按模式拒绝，
    // 既不重复注入，也不把 D0 文本带入 user_tail。user_tail 的重复事件才归为 not_prepared。
    if (tx.injectionMode !== 'user_tail') return { attached: false, reason: 'not_user_tail' };
    if (tx.state !== TURN_STATES.PREPARED) return { attached: false, reason: 'not_prepared' };
    if (!tx.cueText) return { attached: false, reason: 'empty_cue' };
    if (computeChatToken(host) !== tx.chatToken) {
      abort('chat_token_mismatch');
      return { attached: false, reason: 'chat_token_mismatch' };
    }
    // P1-2：turnId / 请求归属强校验。不匹配时只拒绝，不消费、不清 D0、不改变 pending。
    const requestedTurnId = options?.turnId
      ?? eventData?.turnId
      ?? eventData?.requestContext?.turnId
      ?? eventData?.requestId
      ?? null;
    if (requestedTurnId !== null && requestedTurnId !== undefined && String(requestedTurnId) !== ''
      && String(requestedTurnId) !== tx.turnId) {
      recordDiagnostic({
        scope: 'turnTransaction.attachToPromptReady',
        level: 'warn',
        code: 'PROMPT_READY_TURN_MISMATCH',
        message: 'Prompt-ready carried a different turnId; rejected without consuming the active transaction.',
        detail: { activeTurnId: tx.turnId, incomingTurnId: String(requestedTurnId) },
      });
      return { attached: false, reason: 'turn_id_mismatch' };
    }
    const incomingChatToken = eventData?.requestContext?.chatToken ?? eventData?.chatToken ?? null;
    if (incomingChatToken !== null && incomingChatToken !== undefined && String(incomingChatToken) !== ''
      && String(incomingChatToken) !== tx.chatToken) {
      return { attached: false, reason: 'chat_token_mismatch' };
    }

    const chat = eventData.chat;
    if (!Array.isArray(chat) || chat.length === 0) return { attached: false, reason: 'empty_prompt_chat' };
    const expected = tx.requestContext?.target || null;
    const candidate = findLastUserMessage(chat);
    if (!candidate) return { attached: false, reason: 'no_user_message' };
    if (!expected || !expected.hasTarget) {
      recordDiagnostic({
        scope: 'turnTransaction.attachToPromptReady',
        level: 'warn',
        code: 'PROMPT_READY_NO_BINDING',
        message: 'Prepared transaction has no target user message fingerprint; prompt-ready rejected.',
        detail: { turnId: tx.turnId },
      });
      return { attached: false, reason: 'missing_request_binding' };
    }
    const normalizedCandidate = normalizeBindingText(candidate.text, stripInlineRoll);
    const candidateHash = bindingTextHash(normalizedCandidate);
    const candidateUsers = chat.filter((msg) => isUserLikeMessage(msg) && !isSystemLikeMessage(msg)).length;
    // 仅以「最后一条 user 的内容指纹」判定归属：真实酒馆 prompt 可能因上下文裁剪
    // 少于 host.chat 消息数，不能要求 user 数量相等；目标文本不符即视为外部请求。
    if (candidateHash !== expected.targetTextHash) {
      recordDiagnostic({
        scope: 'turnTransaction.attachToPromptReady',
        level: 'warn',
        code: 'PROMPT_READY_TARGET_MISMATCH',
        message: 'Prompt-ready target user message does not belong to the prepared turn; rejected without consuming.',
        detail: {
          turnId: tx.turnId,
          expectedHash: expected.targetTextHash,
          candidateHash,
          expectedUsers: expected.userCount,
          candidateUsers,
          expectedLength: expected.targetTextLength,
          candidateLength: normalizedCandidate.length,
        },
      });
      return { attached: false, reason: 'target_user_mismatch' };
    }
    // 若两侧都携带稳定消息身份（id/timestamp），进一步要求一致。
    if (expected.targetKey && expected.targetStrong) {
      const candidateFingerprint = computeMessageFingerprint(candidate.msg);
      if (candidateFingerprint.strong && candidateFingerprint.key !== expected.targetKey) {
        return { attached: false, reason: 'target_identity_mismatch' };
      }
    }
    const targetIdx = candidate.index;

    const origMsg = chat[targetIdx];
    const baseContent = tx.stripInlineFromUserTail
      ? stripInlineFromContent(origMsg.content, stripInlineRoll)
      : origMsg.content;
    const nextContent = appendTailToMessageContent(baseContent, tx.cueText);
    chat[targetIdx] = { ...origMsg, content: nextContent };
    tx.state = TURN_STATES.ATTACHED;
    tx.attachedPrompt = {
      targetIdx,
      targetHash: candidateHash,
      attachedAt: Date.now(),
    };

    const baseText = extractTextFromMessageContent(baseContent);
    const fullText = extractTextFromMessageContent(nextContent);
    const deliveryCheck = buildDeliveryCheck(baseText, fullText, tx.cueText);
    if (tx.report && typeof tx.report === 'object') {
      // P1-3：尾注写回后立即硬裁剪，避免超长暗线/尾注把在途报告撑过 4096B。
      tx.report = enforceReportHardLimit({ ...tx.report, deliveryCheck }, REPORT_HARD_MAX_BYTES);
    }
    // 只更新在途事务的 report；主视图必须等 commit 落地后才允许看到本轮结果。
    onStateUpdated?.();
    return { attached: true, targetIdx };
  }

  function abort(reason = 'aborted') {
    cancelEndedCleanup();
    injectD0('');
    clearAllExtensionPrompts(host);
    const tx = current;
    if (!tx) return { aborted: false, reason };
    tx.attachedPrompt = null;
    tx.state = TURN_STATES.ABORTED;
    current = null;
    const active = host && typeof host === 'object' ? ACTIVE_HOST_TURNS.get(host) : null;
    if (active && active.turnId === tx.turnId) ACTIVE_HOST_TURNS.delete(host);
    return { aborted: true, reason, turnId: tx.turnId };
  }

  function markGenerationEnded() {
    const tx = current;
    if (!tx || TERMINAL_STATES.has(tx.state)) return;
    cancelEndedCleanup();
    // 记录生成本身已结束：紧随其后的新发送属于顺序回合，允许 supersede 旧事务而不再被重叠门禁拒绝。
    tx.endedAt = Date.now();
    endedCleanupTimer = setTimeout(() => {
      endedCleanupTimer = null;
      if (current !== tx) return;
      recordDiagnostic({
        scope: 'turnTransaction',
        level: 'warn',
        code: 'ZOMBIE_TURN',
        message: 'Generation ended without commit; residual transaction aborted.',
        detail: { turnId: tx.turnId, state: tx.state, chatToken: tx.chatToken },
      });
      abort('generation_ended_without_commit');
      onStateUpdated?.();
    }, 300);
  }

  function getTransactionState() {
    return {
      state: current?.state || TURN_STATES.IDLE,
      turnId: current?.turnId || null,
      chatToken: current?.chatToken || computeChatToken(host),
      attached: current?.state === TURN_STATES.ATTACHED,
      requestContext: current?.requestContext || null,
      attachedPrompt: current?.attachedPrompt || null,
    };
  }

  function getPendingTurn() {
    return current;
  }

  /**
   * v5.1 调度状态推进（只在 commit 成功路径调用，prepare / 取消绝不污染）：
   * - 阶段游标：未触发轨自然衰减，命中轨按阶段推进，终局归零；
   * - 母题冷却：先衰减再给本轮命中的母题挂满冷却；
   * - 氛围与张力：记录上一落地回合的氛围，L3 / 终局后进入降温，连续平淡累积熵增压力。
   */
  function updateSchedulingState(chatState, st, { dailyActive = true } = {}) {
    // 日常引擎未参与本轮（纯故事链 / Swipe 重录）时整段不动，避免同一楼层被重复计数。
    if (!dailyActive) return;
    const triggered = Boolean(st?.triggered);
    const moduleId = triggered ? st.moduleId : null;
    const phase = triggered ? st.phase || null : null;
    const level = triggered ? st.level : null;
    const motifs = triggered && Array.isArray(st.motifs) ? st.motifs : [];

    chatState.phaseCursors = advancePhaseCursor(
      decayPhaseCursors(chatState.phaseCursors, moduleId),
      { moduleId, phase },
    );
    chatState.motifCooldowns = applyMotifCooldowns(decayMotifCooldowns(chatState.motifCooldowns), motifs);

    if (triggered && st.mood) chatState.lastMood = st.mood;
    if (triggered && (level === 'L2' || level === 'L3')) chatState.consecutiveFlatTurns = 0;
    else chatState.consecutiveFlatTurns = Math.min(99, (Number(chatState.consecutiveFlatTurns) || 0) + 1);

    const prevCooldown = Number(chatState.postHighCooldown) || 0;
    chatState.postHighCooldown = level === 'L3' || isTerminalPhase(moduleId, phase)
      ? Math.max(prevCooldown, 2)
      : Math.max(0, prevCooldown - 1);
  }

  function applyShuffleUpdate(chatState, update) {
    if (!update || typeof update !== 'object' || !update.moduleId) return;
    if (!chatState.shuffleBags || typeof chatState.shuffleBags !== 'object') chatState.shuffleBags = {};
    if (update.reset) chatState.shuffleBags[update.moduleId] = [];
    if (!Array.isArray(chatState.shuffleBags[update.moduleId])) chatState.shuffleBags[update.moduleId] = [];
    if (update.cardId && !chatState.shuffleBags[update.moduleId].includes(update.cardId)) {
      chatState.shuffleBags[update.moduleId].push(update.cardId);
    }
  }

  function applyForeshadowEffects(chatState, item) {
    if (!item || typeof item !== 'object') return;
    if (item.foreshadowConsumedId && chatState.activeForeshadowing?.id === item.foreshadowConsumedId) {
      chatState.activeForeshadowing = null;
    }
    if (item.foreshadowPlanted) {
      chatState.activeForeshadowing = {
        id: item.foreshadowPlanted.id,
        turnsLeft: Math.max(0, Number(item.foreshadowPlanted.turnsLeft) || 0),
        plantedTurn: Math.max(0, Number(item.foreshadowPlanted.plantedTurn) || 0),
      };
    }
  }

  /**
   * 纯甜模式（dailyNegativeRatio=0）：静默失效所有在途负面伏笔。
   * 旧档 activeForeshadowing 不保存极性，按运行库里的种子定义判定；查不到时不误删。
   */
  async function purgePureSweetNegativeForeshadow(chatState, globalSettings) {
    if (!chatState?.activeForeshadowing) return;
    if (normalizeNegativeRatio(globalSettings?.dailyNegativeRatio) > 0) return;
    try {
      const runtimeData = await getRuntimeData();
      const seed = (runtimeData?.singleTurnPool?.delayedSeeds || [])
        .find((entry) => entry?.id === chatState.activeForeshadowing?.id);
      if (seed?.polarity === 'negative') chatState.activeForeshadowing = null;
    } catch (err) {
      recordDiagnostic({
        scope: 'turnTransaction.pureSweetForeshadow',
        level: 'warn',
        code: 'PURE_SWEET_FORESHADOW_LOOKUP_FAILED',
        message: err?.message || 'failed to inspect delayed seed polarity',
        detail: null,
      });
    }
  }

  // ---------- 提交 ----------
  async function commit(msgIndex, msgObj = null, commitOptions = {}) {
    const chat = host?.chat || [];
    let resolvedIndex = typeof msgIndex === 'number' && Number.isFinite(msgIndex)
      ? msgIndex
      : Number.isFinite(Number(msgIndex)) ? Number(msgIndex) : -1;
    let msg = msgObj || (resolvedIndex >= 0 ? chat[resolvedIndex] : null);
    if (!msg && Array.isArray(chat) && chat.length > 0) {
      for (let i = chat.length - 1; i >= 0; i--) {
        if (chat[i] && !chat[i].is_user && !chat[i].is_system) {
          resolvedIndex = i;
          msg = chat[i];
          break;
        }
      }
    }
    if (!msg || msg.is_user || msg.is_system) return { committed: false, msgIndex: resolvedIndex };
    const tx = current;
    if (!tx || TERMINAL_STATES.has(tx.state)) return { committed: false, msgIndex: resolvedIndex };

    const currentToken = computeChatToken(host);
    if (currentToken !== tx.chatToken) {
      recordDiagnostic({
        scope: 'turnTransaction.commit',
        level: 'warn',
        code: 'CHAT_TOKEN_MISMATCH',
        message: 'Late commit from another chat was rejected.',
        detail: { turnId: tx.turnId, expected: tx.chatToken, actual: currentToken, msgIndex: resolvedIndex },
      });
      abort('chat_token_mismatch');
      return { committed: false, reason: 'chat_token_mismatch', msgIndex: resolvedIndex };
    }

    // P1-2：commit 归属校验。turnId 不匹配或 AI 消息不是绑定目标 user 的回复时只拒绝、不消费。
    const requestedTurnId = commitOptions?.turnId ?? msgObj?.turnId ?? null;
    if (requestedTurnId !== null && requestedTurnId !== undefined && String(requestedTurnId) !== ''
      && String(requestedTurnId) !== tx.turnId) {
      recordDiagnostic({
        scope: 'turnTransaction.commit',
        level: 'warn',
        code: 'COMMIT_TURN_MISMATCH',
        message: 'Commit carried a different turnId; rejected without consuming the active transaction.',
        detail: { activeTurnId: tx.turnId, incomingTurnId: String(requestedTurnId), msgIndex: resolvedIndex },
      });
      return { committed: false, reason: 'turn_id_mismatch', msgIndex: resolvedIndex, turnId: tx.turnId };
    }
    const expectedTarget = tx.requestContext?.target || null;
    if (expectedTarget && expectedTarget.hasTarget) {
      const chatNow = Array.isArray(host?.chat) ? host.chat : [];
      const normalizeText = (text) => bindingTextHash(normalizeBindingText(text, stripInlineRoll));
      // 只认「目标 AI 之前最近的 user」：AI 连发时仍归属同一条 user；但若中间插入了新的 user
      // （另一个请求轮次），这条 AI 绝不属于本轮事务，必须拒绝且不消费。
      const bindingIndex = resolvedIndex >= 0 ? resolvedIndex : chatNow.indexOf(msg);
      const preceding = findPrecedingUserMessage(chatNow, bindingIndex >= 0 ? bindingIndex : chatNow.length);
      const matchedUser = preceding && normalizeText(preceding.text) === expectedTarget.targetTextHash
        ? preceding
        : null;
      // 目标 AI 必须位于绑定 user 之后；Swipe/Regen 同层 AI 索引（同 index 重录）天然满足。
      if (!matchedUser || (bindingIndex >= 0 && bindingIndex <= matchedUser.index)) {
        recordDiagnostic({
          scope: 'turnTransaction.commit',
          level: 'warn',
          code: 'COMMIT_TARGET_MISMATCH',
          message: 'Commit message is not the reply bound to the prepared target user message; rejected without consuming.',
          detail: {
            turnId: tx.turnId,
            msgIndex: resolvedIndex,
            expectedHash: expectedTarget.targetTextHash,
            resolvedTargetIndex: expectedTarget.targetIndex,
            precedingUserIndex: preceding ? preceding.index : null,
            matchedUserIndex: matchedUser ? matchedUser.index : null,
          },
        });
        return { committed: false, reason: 'target_user_mismatch', msgIndex: resolvedIndex, turnId: tx.turnId };
      }
    }

    // 跨管理器兜底：若同一 host 上登记的是另一条活跃事务，本消息绝不属于当前事务。
    const hostActive = host && typeof host === 'object' ? ACTIVE_HOST_TURNS.get(host) : null;
    if (!tx.inert && hostActive && hostActive.turnId !== tx.turnId) {
      recordDiagnostic({
        scope: 'turnTransaction.commit',
        level: 'warn',
        code: 'COMMIT_TURN_OVERLAP',
        message: 'Commit rejected: another transaction is active for this chat.',
        detail: { activeTurnId: hostActive.turnId, txTurnId: tx.turnId, msgIndex: resolvedIndex },
      });
      return { committed: false, reason: 'turn_overlap', msgIndex: resolvedIndex, turnId: tx.turnId };
    }

    cancelEndedCleanup();
    tx.state = TURN_STATES.COMMITTED;
    current = null;
    if (host && typeof host === 'object') {
      const active = ACTIVE_HOST_TURNS.get(host);
      if (active && active.turnId === tx.turnId) ACTIVE_HOST_TURNS.delete(host);
    }
    // 事务落定即清理 D0 / 扩展注入瞬态，避免残留到下一轮。
    injectD0('');
    clearAllExtensionPrompts(host);

    const globalSettings = getGlobalSettings();
    const chatState = getChatState(host);
    const { decision } = tx;
    // P1-3：在 buildDeliveryCheck 写回之后、持久化 lastTurnReport 之前再次硬裁剪 ≤4096 UTF-8 字节。
    const report = tx.report ? enforceReportHardLimit(tx.report, REPORT_HARD_MAX_BYTES) : null;
    if (report) tx.report = report;

    // 双闸门短路轮：只记录「本轮空注入」报告，不更新锁定、不消费任何挂起与调度状态。
    if (tx.inert) {
      if (report) chatState.lastTurnReport = report;
      saveChatState(host);
      onStateUpdated?.();
      return { committed: true, msgIndex: resolvedIndex, report, decision, inert: true };
    }

    if (report) chatState.lastTurnReport = report;
    if (tx.isGroup && tx.userHash) chatState.lastGroupUserHash = tx.userHash;
    if (tx.userHash) {
      if (!decision || typeof decision !== 'object') {
        chatState.lastTurnLock = { userHash: tx.userHash, decision: null };
      } else {
        let lockDecision = null;
        try {
          lockDecision = compactLockDecision(decision);
        } catch {
          // P2-3：畸形/不可序列化决策按显式失败处理，绝不中断提交或写入超限 lock。
          lockDecision = null;
        }
        if (lockDecision && lockJsonBytes(lockDecision) <= LOCK_DECISION_MAX_BYTES) {
          chatState.lastTurnLock = { userHash: tx.userHash, decision: lockDecision };
        } else {
          // P2-3：极端超限时显式失败，绝不落盘超限 lock；清空为 null 以防旧锁误用。
          recordDiagnostic({
            scope: 'turnTransaction.commit',
            level: 'warn',
            code: 'LOCK_BUDGET_EXCEEDED',
            message: 'lastTurnLock exceeded hard budget; explicit failure recorded and prior lock cleared.',
            detail: { turnId: tx.turnId, bytes: lockDecision ? lockJsonBytes(lockDecision) : null },
          });
          chatState.lastTurnLock = { userHash: tx.userHash, decision: null };
        }
      }
    }
    if (tx.turnHistory && tx.turnHistory.userHash === tx.userHash) {
      const cardId = decision?.singleDecision?.cardId;
      if (cardId) tx.turnHistory.triedCardIds.add(cardId);
    }

    // 统一消费预订资源（只有真正用到的才扣减；按身份核销，绝不吞掉演算中重抽的新挂起）。
    if (tx.reserved.hadArmedRoll
      && (!armedOneShotRoll || !tx.reserved.armedRollId || armedOneShotRoll.armedId === tx.reserved.armedRollId)) {
      armedOneShotRoll = null;
    }
    if (tx.reserved.hadArmedEventRoll
      && (!armedEventRoll || !tx.reserved.armedEventId || armedEventRoll.armedId === tx.reserved.armedEventId)) {
      armedEventRoll = null;
    }
    if (tx.reserved.hadArmedDailyCue
      && (!armedDailyCue || !tx.reserved.armedDailyId || armedDailyCue.armedId === tx.reserved.armedDailyId)) {
      armedDailyCue = null;
    }
    if (tx.reserved.stagedRollId && chatState.stagedRoll?.id === tx.reserved.stagedRollId) {
      chatState.stagedRoll = null;
    }
    if (tx.reserved.stagedCueId && chatState.stagedCue?.id === tx.reserved.stagedCueId) {
      chatState.stagedCue = null;
    } else if (tx.reserved.usedStagedCue) {
      chatState.stagedCue = null;
    }
    if (tx.reserved.usedForce) forceNextTrigger = false;
    if (tx.reserved.usedSkipNextTurn) chatState.skipNextTurn = false;

    if (chatState.snoozeTurns > 0) chatState.snoozeTurns = Math.max(0, chatState.snoozeTurns - 1);

    await purgePureSweetNegativeForeshadow(chatState, globalSettings);

    // 分支演化伏笔：只在真正落地且非 Swipe/Regen / 非护航时递减（同一楼层重录绝不重复扣减）。
    // 护航 1/7 期间伏笔轨被暂停：已有倒计时原地停留；已到期（<=0）顺延 1 轮，状态/域绝不丢失。
    if (
      !tx.isSwipeOrRegen
      && tx.dailyActive !== false
      && globalSettings.dailySubModules?.foreshadowing !== false
      && chatState.activeForeshadowing
    ) {
      const currentTurnsLeft = Number(chatState.activeForeshadowing.turnsLeft) || 0;
      const nextTurnsLeft = tx.valveMode === 'escort'
        ? (currentTurnsLeft <= 0 ? 1 : currentTurnsLeft)
        : Math.max(0, currentTurnsLeft - 1);
      chatState.activeForeshadowing = {
        ...chatState.activeForeshadowing,
        turnsLeft: nextTurnsLeft,
      };
    }

    const st = decision?.singleDecision;
    if (tx.dailyActive !== false && (!tx.isSwipeOrRegen || tx.reserved.usedStagedCue)) {
      if (st?.triggered) {
        chatState.emptyStreak = 0;
        // 多轨组合包：逐条落地洗牌袋与伏笔消费 / 埋设，不以领衔项吞掉其它轨。
        const items = Array.isArray(st.items) && st.items.length > 0 ? st.items : [st];
        for (const item of items) {
          applyShuffleUpdate(chatState, item?.shuffleUpdate);
          applyForeshadowEffects(chatState, item);
        }
        // 兼容旧单轨对象：顶层字段也结算一次（幂等）。
        applyShuffleUpdate(chatState, st.shuffleUpdate);
        applyForeshadowEffects(chatState, st);
        // 纯甜清理必须晚于本轮 applyForeshadowEffects：ratio=0 时既清在途负面，
        // 也清掉本轮无条件埋下的任何旧/越锁负面伏笔，确保纯甜局不存活负面种子。
        await purgePureSweetNegativeForeshadow(chatState, globalSettings);
        // 第 7 板块「叙事镜头」：只记真正落地的维度，最近 4 轮去重，Swipe 不推进。
        const vectorIds = items
          .filter((item) => item?.track === 'vectors' && item.id)
          .map((item) => item.id);
        if (st.kind === 'vector' && st.cardId) vectorIds.push(st.cardId);
        if (vectorIds.length > 0) {
          const merged = [...vectorIds, ...(Array.isArray(chatState.recentDailyVectorIds) ? chatState.recentDailyVectorIds : [])];
          chatState.recentDailyVectorIds = [...new Set(merged)].slice(0, 4);
        }
        if (globalSettings.cooldownOnHighLevel && (st.level === 'L2' || st.level === 'L3')) chatState.cooldownTurns = 1;
      } else {
        if (chatState.cooldownTurns > 0) chatState.cooldownTurns = Math.max(0, chatState.cooldownTurns - 1);
        else if (!tx.reserved.usedSkipNextTurn) chatState.emptyStreak = (chatState.emptyStreak || 0) + 1;
      }
    }

    // ---- v5.1 调度状态：只有真正落地才推进，prepare / 取消绝不污染游标 ----
    // Swipe / Regenerate 是同一楼层的重录：无论 swipePolicy 是 lock / reroll / free，
    // 都绝不二次推进 phaseCursors、不重复扣 motifCooldowns、不累加 consecutiveFlatTurns。
    updateSchedulingState(chatState, st, {
      dailyActive: tx.dailyActive !== false && !tx.isSwipeOrRegen,
    });

    const arcInfo = decision?.arcDecision || null;
    const arcSnapshotStep = arcInfo
      ? `第${arcInfo.actNumber}幕·第${arcInfo.beatIndex + 1}/${arcInfo.beatCount}节·${SUB_STATE_LABELS[arcInfo.subState] || arcInfo.subState}`
      : '';
    // ---- 故事链：本地确定性提交（普通发送 / 命中本层的 Swipe 计划） ----
    // 无后台 / 无 AI；prepare 已给出只读回滚计划，这里才原子落盘。
    if (decision?.arcCommitEnabled && chatState.activeArc && !chatState.activeArc.paused) {
      const activeArc = chatState.activeArc;
      const useSwipe = Boolean(decision.arcSwipePlan?.matched);
      const snapshotMes = Number(activeArc.lastFloorSnapshot?.mesId);
      const targetMatches = !useSwipe || (Number.isFinite(snapshotMes) && snapshotMes === resolvedIndex);
      if (targetMatches) {
        try {
          const runtimeData = await getRuntimeData();
          const domainContext = resolveDomainContext(globalSettings, chatState, runtimeData);
          // P1-6 硬门禁：只有与当前解析 subState 严格一致的 pendingHand / 已掷手牌才能进入提交。
          // 错态遗留牌既不消费，也不得推进已用历史、饥饿计数或转折标记。
          const planWorking = useSwipe ? (decision.arcSwipePlan.workingArc || null) : null;
          const gateArc = planWorking || activeArc;
          let gateState = null;
          try { gateState = resolveArcSubState(gateArc); } catch { gateState = null; }
          const cardState = ARC_CARD_SUB_STATES.includes(gateState);
          const isValidHand = (hand) => Boolean(hand && typeof hand === 'object' && cardState
            && hand.subState === gateState && ARC_CARD_SUB_STATES.includes(hand.subState));
          const rolledCandidate = useSwipe
            ? (decision.arcSwipePlan.hand || decision.arcRolledHand || null)
            : (decision.arcRolledHand || null);
          const rolledValid = isValidHand(rolledCandidate);
          const effectiveRolled = rolledValid ? rolledCandidate : null;
          const pending = gateArc?.pendingHand || null;
          const pendingValid = isValidHand(pending);
          const stalePending = Boolean(pending) && !pendingValid;
          let effectiveSwipe = useSwipe ? decision.arcSwipePlan : null;
          if (stalePending) {
            recordDiagnostic({
              scope: 'turnTransaction.commit',
              level: 'warn',
              code: 'ARC_HAND_STATE_MISMATCH',
              message: 'Stale pendingHand does not match the resolved subState; blocked from consumption.',
              detail: {
                turnId: tx.turnId,
                msgIndex: resolvedIndex,
                resolvedState: gateState,
                pendingState: pending?.subState || null,
                pendingCardId: pending?.cardId || pending?.id || null,
                hadValidRolledHand: rolledValid,
                swipe: useSwipe,
              },
            });
            if (useSwipe) {
              // 回滚工作副本里的遗留牌同样不得被 commitArcTurn 回退取出。
              effectiveSwipe = {
                ...effectiveSwipe,
                hand: effectiveRolled,
                workingArc: { ...(effectiveSwipe.workingArc || planWorking || {}), pendingHand: null },
              };
            } else {
              activeArc.pendingHand = null;
            }
          }
          if (rolledCandidate && !rolledValid) {
            recordDiagnostic({
              scope: 'turnTransaction.commit',
              level: 'warn',
              code: 'ARC_ROLLED_HAND_STATE_MISMATCH',
              message: 'Rolled hand does not match the resolved subState; blocked from consumption.',
              detail: {
                turnId: tx.turnId,
                msgIndex: resolvedIndex,
                resolvedState: gateState,
                rolledState: rolledCandidate?.subState || null,
                rolledCardId: rolledCandidate?.cardId || rolledCandidate?.id || null,
              },
            });
          }
          const hasValidHand = Boolean(effectiveRolled) || pendingValid;
          const hasInvalidCandidate = Boolean(rolledCandidate && !rolledValid) || stalePending;
          if (cardState && !hasValidHand && hasInvalidCandidate) {
            recordDiagnostic({
              scope: 'turnTransaction.commitArcTurn',
              level: 'warn',
              code: 'ARC_COMMIT_SKIPPED_HAND_MISMATCH',
              message: 'Arc commit skipped: no valid hand for the resolved card subState.',
              detail: { turnId: tx.turnId, msgIndex: resolvedIndex, resolvedState: gateState, swipe: useSwipe },
            });
          } else {
            commitArcTurn(activeArc, {
              mesId: resolvedIndex,
              rolledHand: effectiveRolled,
              swipePlan: effectiveSwipe,
              lexicon: runtimeData?.storyLexicon || null,
              dailyIsPureSolo: domainContext.isPureSolo === true,
            });
          }
        } catch (err) {
          recordDiagnostic({
            scope: 'turnTransaction.commitArcTurn',
            level: 'warn',
            code: 'ARC_COMMIT_FAILED',
            message: err?.message || 'arc commit failed',
            detail: { msgIndex: resolvedIndex, swipe: useSwipe },
          });
        }
      }
    }

    // P2-4：历史条目绑定稳定消息身份，供删楼后的索引重定位。
    const historyFingerprint = computeMessageFingerprint(msg);
    const historyIdentity = {
      msgKey: historyFingerprint.key,
      msgContentHash: historyFingerprint.contentHash,
      msgStrong: historyFingerprint.strong,
      msgRole: historyFingerprint.role,
    };
    if (decision?.cueText) {
      const snapshotPayload = {
        mode: decision.arcDecision ? 'arc' : st?.triggered ? st.kind : 'dice',
        cardId: st?.cardId || '',
        deck: st?.moduleId || '',
        title: arcInfo
          ? `第${arcInfo.actNumber}幕·第${arcInfo.beatIndex + 1}/${arcInfo.beatCount}节·${SUB_STATE_LABELS[arcInfo.subState] || arcInfo.subState}`
          : st?.title
            || (decision.diceDecision ? `命运 ${decision.diceDecision.roll}` : '')
            || (decision.eventDiceDecision ? `局势 ${decision.eventDiceDecision.roll}` : ''),
        focus: st?.focus || '',
        roll: decision.diceDecision?.roll ?? null,
        tier: decision.diceDecision?.tierLabel || '',
        tierShort: decision.diceDecision?.tierShort || '',
        diceVisibility: decision.diceDecision?.visibility || '',
        anomaly: decision.diceDecision?.anomalyText || decision.diceDecision?.anomaly || '',
        dice: diceSnapshotDetail(decision.diceDecision),
        eventRoll: decision.eventDiceDecision?.roll ?? null,
        eventTier: decision.eventDiceDecision?.tierLabel || '',
        eventTierShort: decision.eventDiceDecision?.tierShort || '',
        eventDiceVisibility: decision.eventDiceDecision?.visibility || '',
        eventAnomaly: decision.eventDiceDecision?.anomalyText || decision.eventDiceDecision?.anomaly || '',
        eventDice: diceSnapshotDetail(decision.eventDiceDecision),
        // 多模块齐交火的身份戳：只存轨名，不占 200 字节摘要预算。
        dailyTracks: Array.isArray(st?.items) ? st.items.map((item) => item.track) : [],
        arcStep: arcSnapshotStep,
        brief: arcInfo
          ? (arcInfo.beatFocusNote || arcInfo.structuralTask || arcInfo.arcGravity || '主线推进').slice(0, 80)
          : st?.cueText || decision.diceDecision?.tierCue || decision.eventDiceDecision?.tierCue || '',
      };
      const compact = writeFloorSnapshot(msg, snapshotPayload);
      appendHistory(chatState, {
        ts: Date.now(),
        msgIndex: resolvedIndex,
        status: 'injected',
        charCount: report?.charCount || decision.cueText.length,
        rawCue: decision.cueText,
        deliveryCheck: report?.deliveryCheck || null,
        ...compact,
        ...historyIdentity,
        // 错频/伏笔的轻量身份戳：供下一轮防连抽冷却，不占楼层快照预算。
        ...(st?.contrast?.id ? { contrastId: st.contrast.id } : {}),
        ...(st?.foreshadow?.id ? { seedId: st.foreshadow.id } : {}),
      });
    } else {
      appendHistory(chatState, {
        ts: Date.now(),
        msgIndex: resolvedIndex,
        status: report?.status || 'skipped_prob',
        title: report?.reasonText || '未触发',
        charCount: 0,
        rawCue: '',
        ...historyIdentity,
      });
    }

    // 不在回合结束时预抽下一轮：下一轮的随机/决策只在拦截器真正进入时发生。
    saveChatState(host);
    onStateUpdated?.();
    return { committed: true, msgIndex: resolvedIndex, report, decision };
  }

  const getStagedRoll = () => getChatState(host)?.stagedRoll || null;
  const getEffectiveArmedRoll = () => getStagedRoll() || armedOneShotRoll;

  function clearStagedRoll() {
    const chatState = getChatState(host);
    chatState.stagedRoll = null;
    chatState.lastTurnLock = null;
    armedOneShotRoll = null;
    saveChatState(host);
    onStateUpdated?.();
  }

  async function stageDiceRoll(spec = {}) {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    const settings = getDiceSettings(globalSettings);
    // 主动手掷优先于「跳过下轮」，两者绝不允许同时挂起。
    if (chatState.skipNextTurn) chatState.skipNextTurn = false;
    const base = chatState.stagedRoll || armedOneShotRoll || {};
    const merged = {
      mode: spec.mode || base.mode || 'normal',
      modifier: Number(spec.modifier ?? base.modifier ?? 0) || 0,
      intent: String(spec.intent ?? base.intent ?? '').trim(),
      scaleId: spec.scaleId || base.scaleId || null,
    };

    if (settings.visibilityMode === 'stealth') {
      // 暗骰只武装一次性内存骰（armedOneShotRoll），绝不写入 chatState.stagedRoll，
      // 也绝不把点数暴露到任何 UI；返回规范占位对象让调用方知道「已成功武装」。
      chatState.stagedRoll = null;
      setArmedRoll({ ...merged, visibility: 'stealth', manualStaged: spec.manualStaged === true });
      chatState.lastTurnLock = null;
      saveChatState(host);
      onStateUpdated?.();
      return {
        visibility: 'stealth',
        mode: merged.mode,
        modifier: merged.modifier,
        intent: merged.intent,
        scaleId: merged.scaleId,
        roll: null,
      };
    }

    const runtimeData = await getRuntimeData();
    let result = rollOnce(merged, chatState, runtimeData, globalSettings);
    // 手掷 / 重掷必须换新点数：连续点同一颗按钮时绝不允许原地复读上一次结果。
    const excludeRoll = Number.isFinite(Number(spec.excludeRoll)) ? Number(spec.excludeRoll) : null;
    if (excludeRoll != null) {
      for (let attempt = 0; attempt < 40 && Number(result?.roll) === excludeRoll; attempt += 1) {
        result = rollOnce(merged, chatState, runtimeData, globalSettings);
      }
    }
    const staged = createStagedRoll(result, {
      visibility: 'visible',
      manualStaged: spec.manualStaged === true,
      chatId: readChatId(host),
    });
    chatState.stagedRoll = staged;
    chatState.lastTurnLock = null;
    armedOneShotRoll = null;
    saveChatState(host);
    onStateUpdated?.();
    return staged;
  }

  const rerollStagedRoll = (spec = {}) => stageDiceRoll(spec);

  async function setDiceVisibility(mode) {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    globalSettings.dice = globalSettings.dice || {};
    globalSettings.dice.visibilityMode = mode === 'stealth' ? 'stealth' : 'visible';
    saveGlobalSettings(host);
    if (globalSettings.dice.visibilityMode === 'stealth') {
      if (chatState.stagedRoll) {
        setArmedRoll({
          mode: chatState.stagedRoll.mode,
          modifier: chatState.stagedRoll.modifier,
          intent: chatState.stagedRoll.intent,
          scaleId: chatState.stagedRoll.scaleId,
          visibility: 'stealth',
        });
        chatState.stagedRoll = null;
        saveChatState(host);
      }
      onStateUpdated?.();
      return null;
    }
    // 切换明暗只改展示偏好：绝不在 UI 操作时提前掷出下一轮点数。
    onStateUpdated?.();
    return chatState.stagedRoll || null;
  }

  async function rerollLastDiceForSwipe() {
    const chatState = getChatState(host);
    const globalSettings = getGlobalSettings(host);
    const staged = await stageSwipeReroll({ chatState, globalSettings });
    if (staged) {
      saveChatState(host);
      onStateUpdated?.();
    }
    return staged;
  }

  function getDiceState() {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    return {
      visibility: getDiceSettings(globalSettings).visibilityMode,
      autoEveryTurn: chatState.diceAutoEveryTurn === true,
      staged: getStagedRoll(),
      armed: armedOneShotRoll,
      effective: getEffectiveArmedRoll(),
      eventArmed: armedEventRoll,
      eventEffective: armedEventRoll,
    };
  }

  async function toggleArmedRoll() {
    if (getEffectiveArmedRoll()) {
      clearStagedRoll();
      return null;
    }
    return stageDiceRoll({ mode: 'normal', modifier: 0, intent: '' });
  }

  async function toggleDiceAutoEveryTurn() {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    const next = !(chatState.diceAutoEveryTurn === true);
    chatState.diceAutoEveryTurn = next;
    clearAllExtensionPrompts(host);
    if (!next) {
      chatState.stagedRoll = null;
      armedOneShotRoll = null;
      armedEventRoll = null;
      saveChatState(host);
      onStateUpdated?.();
      return { enabled: false, staged: null };
    }
    const visibility = getDiceSettings(globalSettings).visibilityMode;
    if (visibility === 'stealth') {
      chatState.stagedRoll = null;
      saveChatState(host);
      onStateUpdated?.();
      return { enabled: true, staged: null, visibility };
    }
    // 开启自动掷骰只改变「发送时掷点」的策略，不在开关当下预抽下一轮。
    chatState.lastTurnLock = null;
    saveChatState(host);
    onStateUpdated?.();
    return { enabled: true, staged: chatState.stagedRoll || null, visibility };
  }

  async function rerollTopbarDice() {
    const chatState = getChatState(host);
    const state = getDiceState();
    const base = state.effective || {};
    const staged = await stageDiceRoll({
      mode: base.mode || 'normal',
      modifier: Number(base.modifier || 0),
      intent: base.intent || '',
      scaleId: base.scaleId || null,
      manualStaged: true,
      excludeRoll: base.roll ?? null,
    });
    chatState.lastTurnLock = null;
    saveChatState(host);
    onStateUpdated?.();
    return staged || getEffectiveArmedRoll();
  }

  /** 手掷客观事件骰：与玩家骰完全平级，独立挂起 / 重掷 / 取消。 */
  async function stageEventRoll(spec = {}) {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    const settings = getDiceSettings(globalSettings);
    const base = armedEventRoll || {};
    const merged = {
      mode: spec.mode || base.mode || 'normal',
      modifier: Number(spec.modifier ?? base.modifier ?? 0) || 0,
      intent: String(spec.intent ?? base.intent ?? '').trim(),
    };
    if (settings.visibilityMode === 'stealth') {
      setArmedEventRoll({ ...merged, track: 'event', visibility: 'stealth', manualStaged: spec.manualStaged === true });
      return { ...merged, track: 'event', visibility: 'stealth', roll: null };
    }
    const runtimeData = await getRuntimeData();
    let result = rollEvent1d100(merged, chatState, runtimeData, globalSettings);
    const excludeRoll = Number.isFinite(Number(spec.excludeRoll)) ? Number(spec.excludeRoll) : null;
    if (excludeRoll != null) {
      for (let attempt = 0; attempt < 40 && Number(result?.roll) === excludeRoll; attempt += 1) {
        result = rollEvent1d100(merged, chatState, runtimeData, globalSettings);
      }
    }
    const staged = createStagedRoll(result, {
      visibility: 'visible',
      manualStaged: spec.manualStaged === true,
      chatId: readChatId(host),
    });
    return setArmedEventRoll(staged);
  }

  async function rerollTopbarEventDice() {
    const base = armedEventRoll || {};
    return stageEventRoll({
      mode: base.mode || 'normal',
      modifier: Number(base.modifier || 0),
      intent: base.intent || '',
      manualStaged: true,
      excludeRoll: base.roll ?? null,
    });
  }

  async function toggleArmedEventRoll() {
    if (armedEventRoll) {
      clearArmedEventRoll();
      return null;
    }
    return stageEventRoll({ mode: 'normal', modifier: 0, intent: '' });
  }


  return {
    prepare,
    attachToPromptReady,
    commit,
    abort,
    markGenerationEnded,
    getPendingTurn,
    getTransactionState,
    getArmedRoll,
    setArmedRoll,
    clearArmedRoll,
    getArmedEventRoll,
    setArmedEventRoll,
    clearArmedEventRoll,
    getArmedDailyCue,
    setArmedDailyCue,
    clearArmedDailyCue,
    cancelArmedDaily,
    cancelArmedRoll,
    resetTransient,
    getForceNextTrigger,
    setForceNextTrigger,
    toggleForceNextTrigger,
    computeChatToken: () => computeChatToken(host),
    getStagedRoll,
    getEffectiveArmedRoll,
    clearStagedRoll,
    stageDiceRoll,
    setDiceVisibility,
    rerollLastDiceForSwipe,
    getDiceState,
    toggleArmedRoll,
    toggleDiceAutoEveryTurn,
    rerollTopbarDice,
    stageEventRoll,
    rerollTopbarEventDice,
    toggleArmedEventRoll,
    clearAllExtensionPrompts: () => clearAllExtensionPrompts(host),
  };
}
