/**
 * 纯机械「📜 剧本大纲」弹窗（v2.0）。
 *
 * 只做纯本地编辑：主线、题材增删 / 主辅切换、每节临时焦点、暗牌窥视 / 移除。
 * 零 AI 生成、零单节重写、零网络请求。所有修改即时落盘并重算派生字段。
 */
import { saveChatState, saveGlobalSettings } from '../storage.js';
import { invalidateLexiconCache } from '../core/lexiconRegistry.js';
import { createDefaultLocalPack, normalizeCustomSubplot } from '../core/workshopModel.js';
import {
  APP_DISPLAY_NAME,
  ARC_PACE_COPY,
  ARC_REMIND_QUICK_VALUES,
  LOCAL_USER_PACK_ID,
  formatRemindHint,
} from '../constants.js';
import {
  ARC_REMIND_INTERVAL_DEFAULT,
  FORESHADOW_NOTE_SOFT_HINT_CHARS,
  MAX_FORESHADOW_NOTES,
  appendForeshadowNote,
  normalizeArcRemindInterval,
  normalizeForeshadowNotes,
  removeForeshadowNote,
  setForeshadowNoteResolved,
  updateForeshadowNote,
} from '../core/schema.js';
import {
  SUB_STATE_ICONS,
  SUB_STATE_LABELS,
  hydrateArcState,
  mutateArc,
  removeArcTwist,
  resolveArcSubState,
  setCurrentBeatFocus,
  setArcRemindInterval,
} from '../storyArcEngine.js';
import { VALVE_LABELS, resolveDailyValveMode } from '../engines/arc/arcOrchestration.js';
import { resolveDomainContext } from '../singleTurnEngine.js';
import { attachDesktopWindow } from './windowManager.js';
import { escapeHtml, createFocusTrap, registerEscapeLayer, showToastMessage } from './dom.js';
import {
  attachSafeTextDelegation,
  bindMobileKeyboardGuard,
  bindSafeTextInput,
  preserveScrollPositions,
} from './domUtils.js';
import { createDebouncedDraftSaver, loadDraft, clearDraft } from './draftStorage.js';

const ENDING_LABELS = {
  return_normal: '🌿 落定归常',
  open_hook: '🪝 留白暗钩',
  with_cost: '⚖️ 带价破局',
  aftershock: '💫 开放余震',
};
const LOCK_LABELS = {
  full: '🧅 悬念保活',
  half: '🧅 半开 · 高潮可揭破',
  off: '🔓 尾声收束',
};

function moduleName(lexicon, id) {
  const mod = (lexicon?.modules || []).find((item) => item.id === id);
  return mod ? (mod.name || mod.id) : id;
}

function skeletonName(lexicon, id) {
  const sk = (lexicon?.skeletons || []).find((item) => item.id === id);
  return sk ? (sk.name || sk.title || sk.id) : (id || '未命名骨架');
}

function endingLabel(lexicon, id) {
  const found = (lexicon?.endingTones || []).find((tone) => tone.id === id);
  if (found) return `${found.icon || ''} ${found.name || found.title || found.id}`.trim();
  return ENDING_LABELS[id] || id;
}

export function createArcReviewModal({
  host,
  getGlobalSettings,
  getChatState,
  getRuntimeData,
  getInFlight,
  onStateChanged,
  onOverlayVisibilityChanged,
} = {}) {
  let backdrop = null;
  let reviewWindow = null;
  let reviewWindowEl = null;
  let outsideUnsubscribe = null;
  let keyboardGuard = null;
  let safeTextGuard = null;
  let memoInputGuard = null;
  let memoEditGuard = null;
  let editingMemoId = '';
  let subplotLibOpen = false;
  let twistRevealed = false;
  let escapeUnsubscribe = null;
  let focusTrap = null;
  let busy = false;
  const getChatId = () => {
    try { return host?.getContext?.()?.chatId || 'default'; } catch { return 'default'; }
  };
  const memoDraftSaver = createDebouncedDraftSaver(getChatId, 'arc_review_memo', 200);

  function ensureLocalSubplotList(gs) {
    if (!gs || typeof gs !== 'object') return [];
    if (!gs.workshop || typeof gs.workshop !== 'object') {
      gs.workshop = { packs: [createDefaultLocalPack()], officialOverrides: { daily: {}, storyArc: {} }, disabledIds: { daily: [], storyArc: [] } };
    }
    if (!Array.isArray(gs.workshop.packs)) gs.workshop.packs = [];
    let local = gs.workshop.packs.find((p) => p && (p.packId === LOCAL_USER_PACK_ID || p.isBuiltinLocal === true));
    if (!local) {
      local = createDefaultLocalPack();
      gs.workshop.packs.unshift(local);
    }
    if (!local.storyArc || typeof local.storyArc !== 'object') local.storyArc = {};
    if (!Array.isArray(local.storyArc.customSubplots)) local.storyArc.customSubplots = [];
    return local.storyArc.customSubplots;
  }

  function listCustomSubplots(gs) {
    const out = [];
    const seen = new Set();
    const packs = Array.isArray(gs?.workshop?.packs) ? gs.workshop.packs : [];
    for (const p of packs) {
      if (!p || p.enabled === false) continue;
      for (const raw of Array.isArray(p?.storyArc?.customSubplots) ? p.storyArc.customSubplots : []) {
        const sp = normalizeCustomSubplot(raw);
        if (sp && !seen.has(sp.id)) {
          seen.add(sp.id);
          out.push(sp);
        }
      }
    }
    return out;
  }

  function saveSubplotCard(text) {
    const content = String(text || '').replace(/\r\n?/g, '\n').trim();
    if (!content) return false;
    const { globalSettings } = readState();
    const list = ensureLocalSubplotList(globalSettings);
    if (list.some((x) => x && String(x.content || '').trim() === content)) {
      showToastMessage('暗线库中已有相同内容');
      return false;
    }
    const card = {
      id: `sp_${Date.now().toString(36)}_${list.length + 1}`,
      title: content.replace(/\s+/g, ' ').slice(0, 18),
      content,
      createdAt: new Date().toISOString(),
    };
    list.push(card);
    saveGlobalSettings(host);
    invalidateLexiconCache();
    onStateChanged?.();
    showToastMessage('⭐ 已存入暗线常用卡库');
    return true;
  }

  function deleteSubplotCard(cardId) {
    const { globalSettings } = readState();
    const packs = Array.isArray(globalSettings?.workshop?.packs) ? globalSettings.workshop.packs : [];
    let removed = false;
    for (const p of packs) {
      const list = p?.storyArc?.customSubplots;
      if (!Array.isArray(list)) continue;
      const idx = list.findIndex((x) => x && x.id === cardId);
      if (idx >= 0) {
        list.splice(idx, 1);
        removed = true;
      }
    }
    if (removed) {
      saveGlobalSettings(host);
      invalidateLexiconCache();
      onStateChanged?.();
      render();
    }
  }

  function readState() {
    const globalSettings = typeof getGlobalSettings === 'function' ? getGlobalSettings() || {} : {};
    const chatState = typeof getChatState === 'function' ? getChatState() || {} : {};
    const runtimeData = typeof getRuntimeData === 'function' ? getRuntimeData() || null : null;
    return { globalSettings, chatState, runtimeData, lexicon: runtimeData?.storyLexicon || null };
  }

  function close() {
    escapeUnsubscribe?.();
    escapeUnsubscribe = null;
    focusTrap?.deactivate?.();
    focusTrap = null;
    outsideUnsubscribe?.();
    outsideUnsubscribe = null;
    keyboardGuard?.destroy?.();
    keyboardGuard = null;
    safeTextGuard?.destroy?.();
    safeTextGuard = null;
    memoInputGuard?.destroy?.();
    memoInputGuard = null;
    memoEditGuard?.destroy?.();
    memoEditGuard = null;
    editingMemoId = '';
    subplotLibOpen = false;
    memoDraftSaver.flush();
    busy = false;
    twistRevealed = false;
    reviewWindow?.destroy?.();
    reviewWindow = null;
    reviewWindowEl = null;
    backdrop?.remove?.();
    backdrop = null;
    onOverlayVisibilityChanged?.();
  }

  function persist(extra = {}) {
    const { chatState, lexicon } = readState();
    if (!chatState.activeArc) {
      close();
      return;
    }
    if (extra.refresh) hydrateArcState(chatState, lexicon);
    saveChatState(host);
    onStateChanged?.();
  }

  function isLocked() {
    return Boolean(typeof getInFlight === 'function' && getInFlight());
  }

  function isPureSoloFor(globalSettings, chatState) {
    try {
      return resolveDomainContext(globalSettings || {}, chatState || {}, runtimeData)?.isPureSolo === true;
    } catch {
      return false;
    }
  }

  function applyReviewPace(nextPace) {
    if (nextPace !== 'natural' && nextPace !== 'compact') return;
    if (isLocked()) return;
    const { globalSettings, chatState, lexicon } = readState();
    const arc = chatState.activeArc;
    if (!arc) return;
    mutateArc(arc, (target) => { target.paceMode = nextPace; });
    hydrateArcState(chatState, lexicon, { dailyIsPureSolo: isPureSoloFor(globalSettings, chatState) });
    saveChatState(host);
    onStateChanged?.();
    render();
  }

  function applyReviewRemind(nextX) {
    if (isLocked()) return;
    const { chatState } = readState();
    const arc = chatState.activeArc;
    if (!arc) return;
    setArcRemindInterval(arc, nextX);
    saveChatState(host);
    onStateChanged?.();
    render();
  }

  function applyReviewUndercurrent(enabled) {
    if (isLocked()) return;
    const { chatState } = readState();
    const arc = chatState.activeArc;
    if (!arc) return;
    mutateArc(arc, (target) => { target.undercurrentMode = enabled === true; });
    saveChatState(host);
    onStateChanged?.();
    render();
  }

  function addReviewMemo(rawText) {
    if (isLocked()) return;
    const { chatState } = readState();
    const arc = chatState.activeArc;
    if (!arc) return;
    const next = appendForeshadowNote(arc.foreshadowNotes, rawText, {
      id: `fs_${Date.now().toString(36)}_${(arc.foreshadowNotes?.length || 0) + 1}`,
    });
    if (next.length === normalizeForeshadowNotes(arc.foreshadowNotes).length) return;
    mutateArc(arc, (target) => { target.foreshadowNotes = next; });
    clearDraft(getChatId(), 'arc_review_memo');
    memoDraftSaver.cancel();
    saveChatState(host);
    onStateChanged?.();
    render();
  }

  function updateReviewMemo(id, nextText) {
    if (isLocked()) return;
    const { chatState } = readState();
    const arc = chatState.activeArc;
    if (!arc) return;
    const cleaned = String(nextText || '').replace(/\r\n?/g, '\n').trim();
    if (!cleaned) return;
    mutateArc(arc, (target) => {
      target.foreshadowNotes = updateForeshadowNote(target.foreshadowNotes, id, cleaned);
    });
    editingMemoId = '';
    saveChatState(host);
    onStateChanged?.();
    render();
  }

  function setReviewMemoResolved(id, resolved) {
    if (isLocked()) return;
    const { chatState } = readState();
    const arc = chatState.activeArc;
    if (!arc) return;
    mutateArc(arc, (target) => {
      target.foreshadowNotes = setForeshadowNoteResolved(target.foreshadowNotes, id, resolved);
    });
    saveChatState(host);
    onStateChanged?.();
    render();
  }

  function removeReviewMemo(id) {
    if (isLocked()) return;
    const { chatState } = readState();
    const arc = chatState.activeArc;
    if (!arc) return;
    mutateArc(arc, (target) => {
      target.foreshadowNotes = removeForeshadowNote(target.foreshadowNotes, id);
    });
    saveChatState(host);
    onStateChanged?.();
    render();
  }

  function syncReviewRemindUi(root, value) {
    const normalized = normalizeArcRemindInterval(value, ARC_REMIND_INTERVAL_DEFAULT);
    for (const btn of root.querySelectorAll('[data-fd-review-remind]')) {
      const active = Number(btn.getAttribute('data-fd-review-remind')) === normalized;
      btn.classList.toggle('fd-btn-primary', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    const hint = root.querySelector('#fd_review_remind_hint');
    if (hint) hint.textContent = formatRemindHint(normalized);
  }

  function themeChipHtml(theme, index, count, lexicon, arc, locked = false) {
    const primary = theme.primary === true;
    const lockAttr = locked ? ' disabled' : '';
    return `
      <span class="fd-review-theme-chip${primary ? ' fd-primary' : ''}" data-fd-review-theme="${escapeHtml(theme.id)}">
        <button type="button" class="fd-review-star${primary ? ' fd-on' : ''}" data-fd-review-theme-star="${escapeHtml(theme.id)}" title="${primary ? '主核题材（点击取消主核）' : '设为 ★ 主核'}" aria-label="${primary ? '取消主核' : '设为主核'}"${lockAttr}>${primary ? '★' : '☆'}</button>
        <span class="fd-review-theme-name">${escapeHtml(theme.id)} ${escapeHtml(moduleName(lexicon, theme.id))}</span>
        <button type="button" class="fd-review-theme-remove" data-fd-review-theme-remove="${escapeHtml(theme.id)}" title="移除题材" aria-label="移除题材"${count <= 1 || locked ? ' disabled' : ''}>✕</button>
      </span>`;
  }

  function beatHtml(beat, index, arc, lexicon, locked = false) {
    const stage = Math.max(0, Math.min(Number(arc.stageIndex) || 0, Math.max(0, (arc.beats?.length || 1) - 1)));
    const state = index < stage ? 'done' : index === stage ? 'current' : 'upcoming';
    const stateLabel = state === 'done' ? '已演完' : state === 'current' ? '当前节' : '待演';
    const isTwistTarget = Boolean(arc.twist && Number(arc.twist.targetStageIndex) === index);
    const isTwistSeed = Boolean(arc.twist && arc.twist.lifecycle === 'two_stage' && Number(arc.twist.seedStageIndex) === index);
    const turnText = index === stage
      ? `已演 ${Number(arc.turnsInBeat) || 0} 轮`
      : (index < stage ? '已通过' : '未开始');
    return `
      <div class="fd-review-beat" data-fd-review-beat="${index}" data-state="${state}">
        <div class="fd-review-beat-head">
          <span class="fd-review-beat-index">第 ${index + 1} 节 · ${escapeHtml(beat.phase || 'P1')} · ${escapeHtml(beat.title || '节拍')}</span>
          <span class="fd-review-beat-badges">
            <span class="fd-review-state-badge" data-state="${state}">${stateLabel}</span>
            ${isTwistTarget ? '<span class="fd-review-beat-badge">🃏 暗牌目标</span>' : ''}
            ${isTwistSeed ? '<span class="fd-review-beat-badge">🪡 暗牌埋线</span>' : ''}
            <span class="fd-muted-note">${escapeHtml(turnText)}</span>
          </span>
        </div>
        <div class="fd-review-beat-meta">
          <span>🧅 ${escapeHtml(LOCK_LABELS[beat.onionLockMode] || beat.onionLockMode || '悬念保活')}</span>
          <span>🎯 ${escapeHtml((beat.vectorAffinity || []).join(' / ') || '自动镜头')}</span>
        </div>
        ${beat.structuralTask ? `<div class="fd-review-beat-task">${escapeHtml(beat.structuralTask)}</div>` : ''}
        <label class="fd-review-focus-label" for="fd_review_beat_focus_${index}">✏️ 本节阶段目标（选填 · 防 AI 跳步抢跑）</label>
        <input type="text" class="fd-input" id="fd_review_beat_focus_${index}" maxlength="120" data-fd-review-beat-focus="${index}" value="${escapeHtml(beat.beatFocusNote || '')}" placeholder="如：仅限摸清规矩与首次受阻"${locked ? ' disabled' : ''}>
      </div>`;
  }

  function twistHtml(arc, lexicon, locked = false) {
    const twist = arc.twist;
    if (!twist) {
      return '<div class="fd-muted-note">本幕未挂载暗牌。可在开局时开启「暗牌」或换用带暗牌推荐的蓝图。</div>';
    }
    const targetBeat = arc.beats?.[twist.targetStageIndex];
    const masked = !twistRevealed;
    const status = twist.triggered ? '已翻开' : twist.seeded ? '已埋线 · 待翻盘' : '待触发';
    return `
      <div class="fd-review-twist" data-fd-review-twist="${escapeHtml(twist.id || '')}">
        <div class="fd-review-twist-head">
          <span class="fd-review-twist-title">🃏 暗牌 · ${twist.title ? escapeHtml(twist.title) : '未命名暗牌'}</span>
          <span class="fd-review-twist-status">${escapeHtml(status)} · 目标第 ${Number(twist.targetStageIndex) + 1} 节${targetBeat ? `（${escapeHtml(targetBeat.title || '')}）` : ''}</span>
        </div>
        <div class="fd-review-twist-body${masked ? ' fd-twist-mask' : ''}">
          ${masked
            ? `<span>🃏 暗牌内容已遮罩（${escapeHtml(twist.lifecycle === 'two_stage' ? '两段式埋线 / 翻盘' : twist.lifecycle === 'finale_encore' ? '尾声安可' : '中段突袭')}）。</span>
               <button type="button" class="fd-btn fd-mini-chip" data-fd-review-twist-peek="1">👁️ 窥视</button>`
            : `<div class="fd-review-twist-reveal">
                 ${twist.seedCue ? `<div><strong>埋线：</strong>${escapeHtml(twist.seedCue)}</div>` : ''}
                 <div><strong>翻盘：</strong>${escapeHtml(twist.revealCue || '')}</div>
                 <button type="button" class="fd-btn fd-mini-chip" data-fd-review-twist-hide="1">收起遮罩</button>
               </div>`}
        </div>
        <div class="fd-review-twist-actions">
          <button type="button" class="fd-btn fd-mini-chip fd-btn-ghost" data-fd-review-twist-remove="1"${locked ? ' disabled' : ''}>🗑️ 移除这张暗牌</button>
        </div>
      </div>`;
  }

  function render() {
    if (!backdrop) return;
    const { globalSettings, chatState, runtimeData, lexicon } = readState();
    const arc = chatState.activeArc;
    if (!arc) {
      close();
      return;
    }
    const subState = resolveArcSubState(arc);
    const valve = resolveDailyValveMode(arc, globalSettings, { armedDailyCue: null });
    const allModules = Array.isArray(lexicon?.modules) ? lexicon.modules : [];
    const chosenIds = new Set((arc.selectedThemes || []).map((theme) => theme.id));
    const addableModules = allModules.filter((mod) => !chosenIds.has(mod.id));
    const themeCount = (arc.selectedThemes || []).length;
    const primaryCount = (arc.selectedThemes || []).filter((theme) => theme.primary === true).length;
    const locked = isLocked();
    const pace = arc.paceMode === 'compact' ? 'compact' : 'natural';
    const paceCopy = ARC_PACE_COPY[pace];
    const remind = normalizeArcRemindInterval(arc.remindInterval, ARC_REMIND_INTERVAL_DEFAULT);
    const notes = normalizeForeshadowNotes(arc.foreshadowNotes);

    const doRender = () => {
      backdrop.innerHTML = `
      <div class="fd-modal fd-arc-review-modal" role="dialog" aria-modal="true" tabindex="-1" aria-label="${APP_DISPLAY_NAME} 故事链剧本大纲">
        <div class="fd-modal-head">
          <strong class="fd-modal-title">📜 ${escapeHtml(APP_DISPLAY_NAME)} 剧本大纲</strong>
          <button type="button" class="fd-btn fd-btn-ghost fd-icon-btn fd-modal-close" id="fd_review_close" aria-label="关闭剧本大纲">✕</button>
        </div>
        <div class="fd-modal-pane" data-scroll-key="arc-review-pane">
          <div class="fd-review-status-strip" role="status">
            <span class="fd-status-pill">第${Number(arc.actNumber) || 1}幕</span>
            <span class="fd-status-pill">${escapeHtml(skeletonName(lexicon, arc.skeletonId))}</span>
            <span class="fd-status-pill">${escapeHtml(`${SUB_STATE_ICONS[subState] || ''} ${SUB_STATE_LABELS[subState] || subState}`)}</span>
            <span class="fd-status-pill">${escapeHtml(VALVE_LABELS[valve] || valve)}</span>
          </div>
          ${locked ? '<div class="fd-notice fd-notice-warn"><span class="fd-notice-text">⏳ 命运演算中：本轮落地前暂不可改大纲，避免与已发送的牌序错位。</span></div>' : ''}
          <section class="fd-card">
            <div class="fd-card-title">
              <span>🧲 全幕长线远景</span>
              <span class="fd-muted-note">当前节奏：${escapeHtml(paceCopy.label)} · ${escapeHtml(endingLabel(lexicon, arc.endingTone))}</span>
            </div>
            <input type="text" class="fd-input" id="fd_review_gravity" maxlength="160" value="${escapeHtml(arc.arcGravity || '')}" placeholder="一句话写下全幕长线远景：故事的最终去向"${locked ? ' disabled' : ''}>
            <div class="fd-muted-note">远景是软引力，不是本轮硬任务：角色先按自身逻辑行动，玩家转向别处时顺着方向软转，不硬拉。修改后立即落盘。</div>
          </section>

          <section class="fd-card fd-review-pacing-card" id="fd_review_pacing_card">
            <div class="fd-card-title">
              <span>🎴 出牌节奏与推进提醒</span>
              <span class="fd-muted-note">运行中即时生效；提醒只计真实推进的新楼层，本层重roll不计</span>
            </div>
            <div class="fd-review-control-row">
              <span class="fd-review-control-label">出牌节奏</span>
              <div class="fd-arc-pace-toggle" role="group" aria-label="出牌节奏">
                <button type="button" class="fd-btn fd-mini-chip${pace === 'natural' ? ' fd-btn-primary' : ''}" data-fd-review-pace="natural" aria-pressed="${pace === 'natural' ? 'true' : 'false'}"${locked ? ' disabled' : ''}>${escapeHtml(ARC_PACE_COPY.natural.label)}</button>
                <button type="button" class="fd-btn fd-mini-chip${pace === 'compact' ? ' fd-btn-primary' : ''}" data-fd-review-pace="compact" aria-pressed="${pace === 'compact' ? 'true' : 'false'}"${locked ? ' disabled' : ''}>${escapeHtml(ARC_PACE_COPY.compact.label)}</button>
              </div>
            </div>
            <div class="fd-muted-note fd-arc-pace-hint" id="fd_review_pace_hint">${escapeHtml(paceCopy.desc)}</div>
            <div class="fd-review-control-row fd-review-undercurrent-row">
              <label class="fd-review-check">
                <input type="checkbox" id="fd_review_undercurrent" ${arc.undercurrentMode === true ? 'checked' : ''}${locked ? ' disabled' : ''}>
                <span>🌊 暗线潜行</span>
              </label>
              <span class="fd-muted-note">前期只埋细节不直奔主题，适合慢热与悬疑；P3/P4 自动解除</span>
            </div>
            <div class="fd-review-control-row fd-review-remind-row">
              <span class="fd-review-control-label">⏰ 推进提醒（每 X 轮 / 0 关闭）</span>
              <div class="fd-arc-remind-quick">
                ${ARC_REMIND_QUICK_VALUES.map((value) => `<button type="button" class="fd-btn fd-mini-chip${remind === value ? ' fd-btn-primary' : ''}" data-fd-review-remind="${value}" aria-pressed="${remind === value ? 'true' : 'false'}"${locked ? ' disabled' : ''}>${value === 0 ? '关' : `${value}轮`}</button>`).join('')}
              </div>
              <label class="fd-arc-remind-custom" title="可输入 1–20 轮；0 表示关闭">
                <input type="number" id="fd_review_remind_interval" class="fd-input fd-arc-remind-input" min="0" max="20" step="1" inputmode="numeric" value="${remind}" aria-label="每 X 轮提醒推进（0 关闭）"${locked ? ' disabled' : ''}>
                <span>轮</span>
              </label>
            </div>
            <div class="fd-muted-note" id="fd_review_remind_hint">${escapeHtml(formatRemindHint(remind))}</div>
          </section>

          <section class="fd-card fd-review-memo-card" id="fd_review_memo_card">
            <div class="fd-card-title">
              <span>🌊 暗线与伏笔备忘（${notes.length}/${MAX_FORESHADOW_NOTES}）</span>
              <span class="fd-muted-note">不限字数 · 已回收自动停止注入</span>
            </div>
            <div class="fd-review-memo-add fd-review-memo-add-multi">
              <textarea class="fd-input fd-textarea fd-memo-textarea" id="fd_review_memo_input" rows="2" placeholder="自由写下暗线或伏笔备忘（不限字数，支持多行；未提交自动暂存草稿）"${locked || notes.length >= MAX_FORESHADOW_NOTES ? ' disabled' : ''}>${escapeHtml(loadDraft(getChatId(), 'arc_review_memo'))}</textarea>
              <div class="fd-review-memo-toolbar">
                <span class="fd-muted-note" id="fd_review_memo_count">已写 ${Array.from(loadDraft(getChatId(), 'arc_review_memo')).length} 字 · 不限字数</span>
                <div class="fd-review-memo-btns">
                  <button type="button" class="fd-btn fd-mini-chip" id="fd_review_subplot_lib_toggle" aria-expanded="${subplotLibOpen ? 'true' : 'false'}"${locked ? ' disabled' : ''}>📚 暗线库选用 (${listCustomSubplots(globalSettings).length})</button>
                  <button type="button" class="fd-btn fd-mini-chip fd-btn-primary" id="fd_review_memo_add" ${locked || notes.length >= MAX_FORESHADOW_NOTES ? 'disabled' : ''}>＋ 添加暗线</button>
                </div>
              </div>
              ${subplotLibOpen ? `
              <div class="fd-subplot-lib" id="fd_review_subplot_lib">
                ${(() => {
                  const cards = listCustomSubplots(globalSettings);
                  if (!cards.length) return '<div class="fd-muted-note">暂无常用暗线卡。在下方已建暗线点「⭐ 存为暗线卡」即可跨聊天复用。</div>';
                  return cards.map((sp) => `
                    <div class="fd-subplot-lib-item" data-fd-subplot-id="${escapeHtml(sp.id)}">
                      <button type="button" class="fd-subplot-lib-pick" data-fd-subplot-pick="${escapeHtml(sp.id)}" title="点击填入或追加至当前聊天">${escapeHtml(sp.title)}：${escapeHtml(sp.content.slice(0, 60))}${sp.content.length > 60 ? '…' : ''}</button>
                      <button type="button" class="fd-btn fd-mini-chip fd-btn-ghost" data-fd-subplot-del="${escapeHtml(sp.id)}" title="从暗线库删除" aria-label="删除暗线卡">✕</button>
                    </div>`).join('');
                })()}
              </div>` : ''}
            </div>
            <div class="fd-review-memo-list">
              ${notes.length === 0
                ? '<div class="fd-muted-note">暂无备忘。前期记下想埋的暗线，后期自然会提醒 AI 顺势回收。</div>'
                : notes.map((note) => editingMemoId === note.id ? `
                  <div class="fd-review-memo-item fd-editing" data-fd-review-memo-item="${escapeHtml(note.id)}">
                    <textarea class="fd-input fd-textarea fd-memo-edit-area" id="fd_review_memo_edit_${escapeHtml(note.id)}" data-fd-review-memo-edit-input="${escapeHtml(note.id)}" rows="3">${escapeHtml(note.text)}</textarea>
                    <div class="fd-review-memo-edit-actions">
                      <button type="button" class="fd-btn fd-mini-chip fd-btn-ghost" data-fd-review-memo-edit-cancel="${escapeHtml(note.id)}">取消</button>
                      <button type="button" class="fd-btn fd-mini-chip fd-btn-primary" data-fd-review-memo-edit-save="${escapeHtml(note.id)}">保存修改</button>
                    </div>
                  </div>` : `
                  <div class="fd-review-memo-item${note.resolved ? ' fd-resolved' : ''}" data-fd-review-memo-item="${escapeHtml(note.id)}">
                    <label class="fd-review-memo-check">
                      <input type="checkbox" data-fd-review-memo-resolve="${escapeHtml(note.id)}"${note.resolved ? ' checked' : ''}${locked ? ' disabled' : ''}>
                      <span class="fd-review-memo-text">${escapeHtml(note.text)}</span>
                    </label>
                    <div class="fd-review-memo-item-ops">
                      <button type="button" class="fd-btn fd-mini-chip fd-btn-ghost" data-fd-review-memo-edit="${escapeHtml(note.id)}" title="原位编辑暗线"${locked ? ' disabled' : ''}>✏️ 编辑</button>
                      <button type="button" class="fd-btn fd-mini-chip fd-btn-ghost" data-fd-review-memo-star="${escapeHtml(note.id)}" title="存为跨聊天常用暗线卡"${locked ? ' disabled' : ''}>⭐ 存卡</button>
                      <button type="button" class="fd-btn fd-mini-chip fd-btn-ghost" data-fd-review-memo-remove="${escapeHtml(note.id)}" aria-label="删除备忘"${locked ? ' disabled' : ''}>✕</button>
                    </div>
                  </div>`).join('')}
            </div>
            <div class="fd-muted-note">提示：单条超 ${FORESHADOW_NOTE_SOFT_HINT_CHARS} 字时仅截断报告摘要，注入主 Prompt 仍保持完整文本。</div>
          </section>

          <section class="fd-card">
            <div class="fd-card-title">
              <span>🎭 题材模块（至少 1 个，不限上限 · 已选 ${themeCount} 个 · ${primaryCount} 个主核）</span>
              <span class="fd-muted-note">★ 主核用于切入与落子主干（1–2 个）；☆ 风味负责反饥饿轮转与质感副卡</span>
            </div>
            <div class="fd-review-theme-list">
              ${(arc.selectedThemes || []).map((theme, index) => themeChipHtml(theme, index, themeCount, lexicon, arc, locked)).join('')}
            </div>
            <div class="fd-row" style="justify-content:flex-start;gap:4px;">
              <select class="fd-input" id="fd_review_add_theme" style="flex:1;min-width:0;" ${addableModules.length === 0 || locked ? 'disabled' : ''}>
                ${addableModules.length === 0
                  ? '<option value="">已全部添加</option>'
                  : addableModules.map((mod) => `<option value="${escapeHtml(mod.id)}">${escapeHtml(mod.id)} ${escapeHtml(mod.name || mod.id)}</option>`).join('')}
              </select>
              <button type="button" class="fd-btn fd-mini-chip fd-btn-primary" id="fd_review_add_theme_btn" ${addableModules.length === 0 || locked ? 'disabled' : ''}>＋ 添加题材</button>
            </div>
            <div class="fd-muted-note">运行中增删题材会即时重算语义域、烈度与饥饿轮转，并在必要时为当前节重新预抽手牌。</div>
          </section>

          <section class="fd-card">
            <div class="fd-card-title">
              <span>🎞️ 节拍与临时焦点（${arc.beats?.length || 0} 节）</span>
              <span class="fd-muted-note">节数固定不可增删；每节轮数完全自由</span>
            </div>
            <div class="fd-review-beats">
              ${(arc.beats || []).map((beat, index) => beatHtml(beat, index, arc, lexicon, locked)).join('')}
            </div>
          </section>

          <section class="fd-card">
            <div class="fd-card-title"><span>🃏 本轮暗牌状态</span><span class="fd-muted-note">默认遮罩防剧透</span></div>
            ${twistHtml(arc, lexicon, locked)}
          </section>
        </div>
        <div class="fd-review-actions">
          <span class="fd-muted-note">所有改动即时保存，无需额外确认；关闭后继续按当前节拍推进。</span>
          <span class="fd-review-actions-right">
            <button type="button" class="fd-btn fd-btn-primary" id="fd_review_done">完成</button>
          </span>
        </div>
      </div>`;
    bindEvents(backdrop, runtimeData);
    mountReviewWindow();
    };
    preserveScrollPositions(backdrop, doRender);
  }

  function mountReviewWindow() {
    const modal = backdrop?.querySelector?.('.fd-arc-review-modal');
    if (!modal) return;
    keyboardGuard?.destroy?.();
    keyboardGuard = bindMobileKeyboardGuard(modal);
    safeTextGuard?.destroy?.();
    safeTextGuard = attachSafeTextDelegation(modal, { allowEscape: true });
    // 同一个窗口节点只 refresh（重挂标题栏/手柄），不要销毁重建：重建会清掉内联宽高。
    if (reviewWindow?.isActive?.() && reviewWindowEl === modal) {
      reviewWindow.refresh?.();
      return;
    }
    reviewWindow?.destroy?.();
    reviewWindow = null;
    reviewWindowEl = modal;
    reviewWindow = attachDesktopWindow({
      winId: 'arc_review',
      winEl: modal,
      headerEl: modal.querySelector?.('.fd-modal-head'),
      backdropEl: backdrop,
      defaultSize: ({ viewport }) => ({
        width: Math.min(760, Math.max(360, viewport.width - 80)),
        height: Math.min(640, Math.max(320, viewport.height - 80)),
      }),
      minSize: { minWidth: 320, minHeight: 300 },
      compactThreshold: 600,
      resizable: true,
      nonBlocking: true,
      layer: 'float',
    });
  }

  function applyThemes(arc, nextThemes) {
    mutateArc(arc, (target) => {
      target.selectedThemes = nextThemes.map((theme) => ({ id: theme.id, primary: theme.primary === true }));
      let primaries = 0;
      for (const theme of target.selectedThemes) {
        if (theme.primary) {
          primaries += 1;
          if (primaries > 2) theme.primary = false;
        }
      }
      if (target.selectedThemes.length > 0 && !target.selectedThemes.some((theme) => theme.primary)) {
        target.selectedThemes[0].primary = true;
      }
    });
  }

  function bindEvents(root, runtimeData) {
    root.querySelector('#fd_review_close')?.addEventListener('click', close);
    root.querySelector('#fd_review_done')?.addEventListener('click', () => {
      const { chatState, lexicon } = readState();
      if (chatState.activeArc && !isLocked()) hydrateArcState(chatState, lexicon);
      saveChatState(host);
      onStateChanged?.();
      close();
    });
    root.onclick = (e) => {
      const peek = e.target?.closest?.('[data-fd-review-twist-peek]');
      if (peek) {
        twistRevealed = true;
        render();
        return;
      }
      const hide = e.target?.closest?.('[data-fd-review-twist-hide]');
      if (hide) {
        twistRevealed = false;
        render();
        return;
      }
      const paceBtn = e.target?.closest?.('[data-fd-review-pace]');
      if (paceBtn) {
        applyReviewPace(paceBtn.getAttribute('data-fd-review-pace'));
        return;
      }
      const remindBtn = e.target?.closest?.('[data-fd-review-remind]');
      if (remindBtn) {
        applyReviewRemind(remindBtn.getAttribute('data-fd-review-remind'));
        return;
      }
      if (isLocked() && e.target !== backdrop) return;
      const removeTwist = e.target?.closest?.('[data-fd-review-twist-remove]');
      if (removeTwist) {
        const { chatState, lexicon } = readState();
        if (chatState.activeArc) {
          removeArcTwist(chatState.activeArc, lexicon);
          twistRevealed = false;
          persist({ refresh: true });
          render();
        }
        return;
      }
      const removeThemeBtn = e.target?.closest?.('[data-fd-review-theme-remove]');
      if (removeThemeBtn) {
        const { chatState, lexicon } = readState();
        const arc = chatState.activeArc;
        if (!arc || (arc.selectedThemes || []).length <= 1) return;
        const id = removeThemeBtn.getAttribute('data-fd-review-theme-remove');
        applyThemes(arc, (arc.selectedThemes || []).filter((theme) => theme.id !== id));
        persist({ refresh: true });
        render();
        return;
      }
      const starBtn = e.target?.closest?.('[data-fd-review-theme-star]');
      if (starBtn) {
        const { chatState, lexicon } = readState();
        const arc = chatState.activeArc;
        if (!arc) return;
        const id = starBtn.getAttribute('data-fd-review-theme-star');
        const next = (arc.selectedThemes || []).map((theme) => ({ ...theme }));
        const target = next.find((theme) => theme.id === id);
        if (!target) return;
        if (target.primary) {
          // 取消主核前必须保留至少一个主核。
          if (next.filter((theme) => theme.primary).length <= 1) return;
          target.primary = false;
        } else {
          if (next.filter((theme) => theme.primary).length >= 2) return;
          target.primary = true;
        }
        applyThemes(arc, next);
        persist({ refresh: true });
        render();
        return;
      }
      const addThemeBtn = e.target?.closest?.('#fd_review_add_theme_btn');
      if (addThemeBtn) {
        const select = root.querySelector('#fd_review_add_theme');
        const id = select?.value;
        if (!id) return;
        const { chatState, lexicon } = readState();
        const arc = chatState.activeArc;
        if (!arc) return;
        const next = [...(arc.selectedThemes || []).map((theme) => ({ ...theme })), { id, primary: false }];
        if (!next.some((theme) => theme.primary)) next[next.length - 1].primary = true;
        applyThemes(arc, next);
        persist({ refresh: true });
        render();
        return;
      }
      if (e.target === backdrop) {
        close();
      }
    };

    root.querySelector('#fd_review_gravity')?.addEventListener('change', (e) => {
      if (isLocked()) return;
      const { chatState } = readState();
      const arc = chatState.activeArc;
      if (!arc) return;
      mutateArc(arc, (target) => {
        target.arcGravity = String(e.target.value || '').replace(/\s+/g, ' ').trim().slice(0, 160);
      });
      saveChatState(host);
      onStateChanged?.();
    });

    root.querySelector('#fd_review_remind_interval')?.addEventListener('input', (e) => {
      if (isLocked()) return;
      const raw = String(e.target.value ?? '').trim();
      if (raw === '') return;
      syncReviewRemindUi(root, raw);
    });
    root.querySelector('#fd_review_remind_interval')?.addEventListener('change', (e) => {
      if (isLocked()) return;
      applyReviewRemind(e.target.value);
    });
    root.querySelector('#fd_review_undercurrent')?.addEventListener('change', (e) => {
      applyReviewUndercurrent(e.target.checked === true);
    });
    const addMemo = () => {
      const input = root.querySelector('#fd_review_memo_input');
      const value = String(input?.value || '').trim();
      if (!value) return;
      addReviewMemo(value);
      if (root.querySelector('#fd_review_memo_card')) root.querySelector('#fd_review_memo_input')?.focus?.();
    };
    root.querySelector('#fd_review_memo_add')?.addEventListener('click', addMemo);
    root.querySelector('#fd_review_subplot_lib_toggle')?.addEventListener('click', () => {
      subplotLibOpen = !subplotLibOpen;
      render();
    });
    for (const pickBtn of root.querySelectorAll('[data-fd-subplot-pick]')) {
      pickBtn.addEventListener('click', () => {
        const spId = pickBtn.getAttribute('data-fd-subplot-pick');
        const card = listCustomSubplots(readState().globalSettings).find((x) => x.id === spId);
        if (!card) return;
        const notes = normalizeForeshadowNotes(readState().chatState?.activeArc?.foreshadowNotes);
        if (notes.length < MAX_FORESHADOW_NOTES) {
          addReviewMemo(card.content);
        } else {
          const input = root.querySelector('#fd_review_memo_input');
          if (input) input.value = card.content;
          memoDraftSaver.schedule(card.content);
          showToastMessage('已达当前暗线条数上限，已填入输入框');
        }
      });
    }
    for (const delBtn of root.querySelectorAll('[data-fd-subplot-del]')) {
      delBtn.addEventListener('click', () => deleteSubplotCard(delBtn.getAttribute('data-fd-subplot-del')));
    }
    memoInputGuard?.destroy?.();
    memoInputGuard = null;
    const memoInputEl = root.querySelector('#fd_review_memo_input');
    if (memoInputEl) {
      memoInputGuard = bindSafeTextInput(memoInputEl, {
        onValue: (val) => {
          const countEl = root.querySelector('#fd_review_memo_count');
          if (countEl) countEl.textContent = `已写 ${Array.from(val).length} 字 · 不限字数`;
          memoDraftSaver.schedule(val);
        },
        allowEscape: true,
      });
    }
    memoEditGuard?.destroy?.();
    memoEditGuard = null;
    const memoEditEl = editingMemoId ? root.querySelector(`[data-fd-review-memo-edit-input="${editingMemoId}"]`) : null;
    if (memoEditEl) {
      memoEditGuard = bindSafeTextInput(memoEditEl, { allowEscape: true });
    }
    for (const checkbox of root.querySelectorAll('[data-fd-review-memo-resolve]')) {
      checkbox.addEventListener('change', (e) => {
        setReviewMemoResolved(checkbox.getAttribute('data-fd-review-memo-resolve'), e.target.checked === true);
      });
    }
    for (const button of root.querySelectorAll('[data-fd-review-memo-edit]')) {
      button.addEventListener('click', () => {
        editingMemoId = button.getAttribute('data-fd-review-memo-edit') || '';
        render();
      });
    }
    for (const button of root.querySelectorAll('[data-fd-review-memo-edit-cancel]')) {
      button.addEventListener('click', () => {
        editingMemoId = '';
        render();
      });
    }
    for (const button of root.querySelectorAll('[data-fd-review-memo-edit-save]')) {
      button.addEventListener('click', () => {
        const id = button.getAttribute('data-fd-review-memo-edit-save');
        const area = root.querySelector(`[data-fd-review-memo-edit-input="${id}"]`);
        if (area) updateReviewMemo(id, area.value);
      });
    }
    for (const button of root.querySelectorAll('[data-fd-review-memo-star]')) {
      button.addEventListener('click', () => {
        const id = button.getAttribute('data-fd-review-memo-star');
        const note = normalizeForeshadowNotes(readState().chatState?.activeArc?.foreshadowNotes).find((n) => n.id === id);
        if (note && saveSubplotCard(note.text)) render();
      });
    }
    for (const button of root.querySelectorAll('[data-fd-review-memo-remove]')) {
      button.addEventListener('click', () => {
        removeReviewMemo(button.getAttribute('data-fd-review-memo-remove'));
      });
    }

    for (const input of root.querySelectorAll('[data-fd-review-beat-focus]')) {
      input.addEventListener('change', (e) => {
        if (isLocked()) return;
        const { chatState } = readState();
        const arc = chatState.activeArc;
        if (!arc) return;
        const index = Number(input.getAttribute('data-fd-review-beat-focus'));
        const value = String(e.target.value || '').replace(/\s+/g, ' ').trim().slice(0, 120);
        if (index === (Number(arc.stageIndex) || 0)) {
          setCurrentBeatFocus(arc, value);
        } else if (Array.isArray(arc.beats) && arc.beats[index]) {
          mutateArc(arc, (target) => { target.beats[index].beatFocusNote = value; });
        }
        saveChatState(host);
        onStateChanged?.();
      });
    }
  }

  function open() {
    if (typeof document === 'undefined') return;
    const { chatState } = readState();
    if (!chatState.activeArc) return;
    const wasOpen = Boolean(backdrop);
    const triggerEl = wasOpen ? null : document.activeElement;
    if (!backdrop) {
      backdrop = document.createElement('div');
      backdrop.className = 'fd-root fd-modal-backdrop';
      document.body.appendChild(backdrop);
      escapeUnsubscribe = registerEscapeLayer('arc-review-modal', close);
      if (typeof document.addEventListener === 'function') {
        const onDocClick = (event) => {
          if (!backdrop) return;
          // 桌面浮窗模式不拦截背后聊天；只有移动端抽屉沿用点外部关闭。
          if (typeof window !== 'undefined' && Number(window.innerWidth) >= 769) return;
          if (backdrop.contains?.(event.target)) return;
          close();
        };
        document.addEventListener('click', onDocClick, true);
        outsideUnsubscribe = () => document.removeEventListener('click', onDocClick, true);
      }
    }
    twistRevealed = false;
    render();
    if (!wasOpen) {
      focusTrap = createFocusTrap(backdrop, {
        restoreFocusEl: triggerEl,
        container: () => backdrop?.querySelector?.('.fd-arc-review-modal') || backdrop,
        label: `${APP_DISPLAY_NAME} 故事链剧本大纲`,
      });
      focusTrap.activate();
    }
    onOverlayVisibilityChanged?.();
  }

  function refresh() {
    if (backdrop) render();
  }

  return { open, close, refresh, render, isOpen: () => Boolean(backdrop), flushDrafts: () => memoDraftSaver.flush() };
}
