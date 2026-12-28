/**
 * 故事链「手牌小气泡」浮层。
 *
 * 与顶栏 `.fd-hand-bubble`、微面板 `.fd-hand-strip` 同源：
 * 读取 activeArc.pendingHand，提供换一招 / 加戏 / 锁牌 / 收起本轮，
 * 并为暗牌与全局迷雾提供遮罩、窥视与盲换。
 *
 * 几何：position: fixed，仅动态写 top / left / max-height（基于 visualViewport），
 * 绝不使用 bottom: 0 / inset: 0。所有动态文本均先 escapeHtml。
 */
import { saveChatState } from '../storage.js';
import { escapeHtml, registerEscapeLayer } from './dom.js';
import { computeHandPopoverGeometry } from './popoverGeometry.js';
import { attachSafeTextDelegation, bindMobileKeyboardGuard, preserveScrollPositions } from './domUtils.js';
import { createDebouncedDraftSaver, loadDraft, clearDraft } from './draftStorage.js';
import {
  HAND_STATE_LABELS,
  SUB_STATE_ICONS,
  applyManualHandSelection,
  armPivotNextTurn,
  concludeArc,
  ensurePendingHand,
  removeHandSecondaryMove,
  rerollPendingHand,
  rerollHandLensOnly,
  rerollHandMoveOnly,
  rerollHandSecondaryMoveOnly,
  resolveArcSubState,
  setCurrentBeatFocus,
  skipToNextBeat,
  togglePendingHandLock,
} from '../storyArcEngine.js';
import {
  ARC_CARD_SUB_STATES,
  MAX_FORESHADOW_NOTES,
  appendForeshadowNote,
  normalizeForeshadowNotes,
} from '../core/schema.js';
import { VALVE_LABELS, resolveDailyValveMode } from '../engines/arc/arcOrchestration.js';
import { resolveDomainContext } from '../singleTurnEngine.js';

export { computeHandPopoverGeometry };

const HAND_HISTORY_LIMIT = 10;

function viewportSize() {
  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  const vw = Math.max(240, Number(vv?.width) || (typeof window !== 'undefined' ? window.innerWidth : 0) || 1024);
  const vh = Math.max(240, Number(vv?.height) || (typeof window !== 'undefined' ? window.innerHeight : 0) || 768);
  return { vw, vh };
}

function isSoloContext(globalSettings, chatState, runtimeData = null) {
  try {
    return resolveDomainContext(globalSettings, chatState, runtimeData)?.isPureSolo === true;
  } catch {
    return false;
  }
}

export function createHandPopover({
  host,
  getGlobalSettings,
  getChatState,
  getRuntimeData,
  getInFlight,
  onStateChanged,
  onOverlayVisibilityChanged,
} = {}) {
  let rootEl = null;
  let anchorEl = null;
  let isOpen = false;
  let docListenersBound = false;
  let docClickHandler = null;
  let docScrollHandler = null;
  let geoChangeHandler = null;
  let keyboardGuard = null;
  let safeTextGuard = null;
  let handKey = '';
  let fogPeeked = false;
  let twistRevealed = false;
  let editingFocus = false;
  let focusDraft = '';
  let memoExpanded = false;
  let memoDraft = '';
  let handHistory = [];
  let handHidden = false;
  let lastKnownHandId = '';
  let manualPickerOpen = false;
  let manualPickerTab = 'move';
  let manualPickerQuery = '';
  let manualCustomMove = '';
  let escapeUnsubscribe = null;
  const getChatId = () => {
    try { return host?.getContext?.()?.chatId || 'default'; } catch { return 'default'; }
  };
  const focusDraftSaver = createDebouncedDraftSaver(getChatId, 'hand_focus_note', 200);

  function currentArc() {
    return getChatState?.()?.activeArc || null;
  }

  function cloneJson(value) {
    if (value == null) return value;
    try {
      return JSON.parse(JSON.stringify(value));
    } catch {
      return null;
    }
  }

  function currentBeatOf(arc) {
    if (!arc || !Array.isArray(arc.beats) || arc.beats.length === 0) return null;
    const stage = Math.max(0, Math.min(Number(arc.stageIndex) || 0, arc.beats.length - 1));
    return arc.beats[stage] || null;
  }

  function captureSnapshot(arc) {
    return {
      pendingHand: cloneJson(arc.pendingHand),
      focus: currentBeatOf(arc)?.beatFocusNote || '',
      manualRestOverride: arc.manualRestOverride ?? null,
      pivotArmed: arc.pivotArmed === true,
      stageIndex: Number(arc.stageIndex) || 0,
    };
  }

  function pushHistory(arc) {
    if (!arc) return;
    if (handHistory.length >= HAND_HISTORY_LIMIT) handHistory.shift();
    handHistory.push(captureSnapshot(arc));
  }

  function restoreSnapshot(arc, snapshot) {
    if (!arc || !snapshot) return false;
    if ((Number(arc.stageIndex) || 0) !== (Number(snapshot.stageIndex) || 0)) return false;
    arc.pendingHand = cloneJson(snapshot.pendingHand);
    arc.manualRestOverride = snapshot.manualRestOverride ?? null;
    arc.pivotArmed = snapshot.pivotArmed === true;
    const beat = currentBeatOf(arc);
    if (beat) beat.beatFocusNote = String(snapshot.focus || '');
    return true;
  }

  function isVisibleAnchor(el) {
    if (!el || el.isConnected === false) return false;
    if (el.style?.display === 'none') return false;
    const panel = el.closest?.('.fd-l1-panel');
    if (panel && panel.style?.display === 'none') return false;
    return true;
  }

  function resolveAnchor() {
    if (isVisibleAnchor(anchorEl)) return anchorEl;
    if (typeof document === 'undefined') return null;
    const strip = [...document.querySelectorAll('.fd-hand-strip')].find((el) => isVisibleAnchor(el));
    if (strip) {
      anchorEl = strip;
      return strip;
    }
    const bubble = document.querySelector('.fd-hand-bubble');
    if (isVisibleAnchor(bubble) && bubble.style.display !== 'none') {
      anchorEl = bubble;
      return bubble;
    }
    return null;
  }

  function close() {
    isOpen = false;
    handHidden = false;
    editingFocus = false;
    focusDraft = '';
    memoExpanded = false;
    memoDraft = '';
    manualPickerOpen = false;
    manualPickerQuery = '';
    manualCustomMove = '';
    focusDraftSaver.flush();
    if (rootEl) {
      rootEl.style.display = 'none';
      rootEl.innerHTML = '';
    }
    anchorEl = null;
    unbindDocumentListeners();
    keyboardGuard?.destroy?.();
    keyboardGuard = null;
    safeTextGuard?.destroy?.();
    safeTextGuard = null;
    escapeUnsubscribe?.();
    escapeUnsubscribe = null;
    onOverlayVisibilityChanged?.();
  }

  // 全局 LIFO 栈的 Escape 消费：输入框内先取消编辑，其余情况才收起浮层。
  function closeFromEscape() {
    if (!isOpen) return;
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    if (editingFocus && active?.id === 'fd_hand_focus_input') {
      handleAction('focus-cancel');
      return;
    }
    if (active?.id === 'fd_hand_memo_input') {
      handleAction('memo-cancel');
      return;
    }
    close();
  }

  function position() {
    if (!rootEl || !isOpen) return;
    const { vw, vh } = viewportSize();
    const anchor = resolveAnchor();
    const width = computeHandPopoverGeometry({ vw, vh }).width;
    rootEl.style.visibility = 'hidden';
    rootEl.style.display = 'flex';
    rootEl.style.width = `${width}px`;
    rootEl.style.maxHeight = 'none';
    const measuredRect = typeof rootEl.getBoundingClientRect === 'function'
      ? rootEl.getBoundingClientRect()
      : null;
    const measured = Math.max(
      Number(rootEl.scrollHeight) || 0,
      Number(measuredRect?.height) || 0,
      80,
    );
    const anchorRect = anchor && typeof anchor.getBoundingClientRect === 'function'
      ? anchor.getBoundingClientRect()
      : null;
    const geo = computeHandPopoverGeometry({
      anchorRect: anchorRect || null,
      vw,
      vh,
      popoverHeight: Math.ceil(measured),
    });
    rootEl.style.left = `${geo.left}px`;
    rootEl.style.top = `${geo.top}px`;
    rootEl.style.width = `${geo.width}px`;
    rootEl.style.maxHeight = `${geo.maxHeight}px`;
    rootEl.style.visibility = 'visible';
    keyboardGuard?.update?.();
  }

  function ensureEl() {
    if (typeof document === 'undefined') return null;
    if (rootEl && document.body.contains(rootEl)) return rootEl;
    rootEl = document.createElement('div');
    rootEl.className = 'fd-root fd-hand-popover';
    rootEl.setAttribute('role', 'dialog');
    rootEl.setAttribute('aria-label', '故事链本轮手牌');
    rootEl.style.display = 'none';
    document.body.appendChild(rootEl);
    bindDocumentListeners();
    if (!keyboardGuard) keyboardGuard = bindMobileKeyboardGuard(rootEl);
    if (!safeTextGuard) {
      safeTextGuard = attachSafeTextDelegation(rootEl, {
        allowEscape: true,
        onCompositionEnd: (ev) => {
          if (ev?.target?.id === 'fd_hand_focus_input') {
            focusDraft = ev.target.value;
            focusDraftSaver.schedule(focusDraft);
          }
          if (ev?.target?.id === 'fd_hand_memo_input') memoDraft = ev.target.value;
          if (ev?.target?.id === 'fd_hand_custom_move_input') manualCustomMove = ev.target.value;
        },
      });
    }
    return rootEl;
  }

  function bindDocumentListeners() {
    if (docListenersBound || typeof document === 'undefined') return;
    docListenersBound = true;
    docClickHandler = (e) => {
      if (!isOpen || !rootEl) return;
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      if (path.includes(rootEl)) return;
      if (anchorEl && path.includes(anchorEl)) return;
      if (e.target?.closest?.('.fd-hand-bubble') || e.target?.closest?.('.fd-hand-strip')) return;
      close();
    };
    geoChangeHandler = () => {
      if (!isOpen) return;
      position();
      if (editingFocus) revealFocusInput();
    };
    docScrollHandler = (e) => {
      if (!isOpen) return;
      if (rootEl && e.target && rootEl.contains(e.target)) return;
      position();
    };
    document.addEventListener('click', docClickHandler);
    window.addEventListener('resize', geoChangeHandler);
    window.visualViewport?.addEventListener?.('resize', geoChangeHandler);
    window.visualViewport?.addEventListener?.('scroll', geoChangeHandler);
    document.addEventListener('scroll', docScrollHandler, true);
  }

  function unbindDocumentListeners() {
    if (!docListenersBound || typeof document === 'undefined') return;
    docListenersBound = false;
    if (docClickHandler) document.removeEventListener('click', docClickHandler);
    if (docScrollHandler) document.removeEventListener('scroll', docScrollHandler, true);
    if (geoChangeHandler) {
      window.removeEventListener?.('resize', geoChangeHandler);
      window.visualViewport?.removeEventListener?.('resize', geoChangeHandler);
      window.visualViewport?.removeEventListener?.('scroll', geoChangeHandler);
    }
    docClickHandler = null;
    docScrollHandler = null;
    geoChangeHandler = null;
  }

  /** 软键盘弹出 / 视口收缩后把加戏输入区滚进浮层内可视范围（不改动页面滚动）。 */
  function revealFocusInput() {
    if (!rootEl || !isOpen || !editingFocus) return;
    const body = rootEl.querySelector?.('.fd-hand-body');
    const input = rootEl.querySelector?.('#fd_hand_focus_input');
    if (body && typeof body.scrollTop === 'number') body.scrollTop = 0;
    try {
      input?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    } catch {
      // 旧 WebView 不支持 scrollIntoView options 时忽略。
    }
  }

  function asArray(value) {
    return Array.isArray(value) ? value : [];
  }

  function lookupMeta(runtimeData, card, kind) {
    const lex = runtimeData?.storyLexicon || {};
    if (kind === 'module') {
      const mod = asArray(lex.modules).find((item) => item.id === (card?.moduleId || String(card?.id || '').slice(0, 3)));
      return mod ? `${mod.id} · ${mod.name || mod.id}` : (card?.moduleId || String(card?.id || '').slice(0, 3));
    }
    const dimId = card?.dimId || String(card?.id || '').slice(0, 3);
    const dim = asArray(lex.dimensions).find((item) => item.id === dimId);
    return dim ? `${dim.id} · ${dim.name || dim.id}` : dimId;
  }

  function cardHtml({ label, text, meta, kind = '' }) {
    return `
      <div class="fd-hand-card${kind ? ` fd-hand-${kind}-card` : ''}">
        <div class="fd-hand-card-label"><span>${escapeHtml(label)}</span><span class="fd-hand-card-meta">${escapeHtml(meta || '')}</span></div>
        <div class="fd-hand-card-text">${escapeHtml(text || '')}</div>
      </div>`;
  }

  function renderHidden() {
    if (!rootEl || !isOpen) return;
    const inFlight = Boolean(getInFlight?.());
    const disabledAttr = inFlight ? ' disabled aria-disabled="true"' : '';
    const canUndo = handHistory.length > 0;
    const undoDisabled = (!canUndo || inFlight) ? ' disabled aria-disabled="true"' : '';
    rootEl.innerHTML = `
      <div class="fd-hand-head">
        <div class="fd-hand-head-main">
          <span class="fd-hand-state">🙈 本轮已隐藏</span>
        </div>
        <div class="fd-hand-head-actions">
          <button type="button" class="fd-btn fd-btn-ghost fd-icon-btn" data-fd-hand-action="close" aria-label="收起手牌浮层">✕</button>
        </div>
      </div>
      <div class="fd-hand-tools" role="group" aria-label="手牌调整">
        <button type="button" class="fd-btn fd-mini-chip" data-fd-hand-action="reroll-move" disabled aria-disabled="true">🔄 换招</button>
        <button type="button" class="fd-btn fd-mini-chip" data-fd-hand-action="reroll-lens" disabled aria-disabled="true">🎯 换镜</button>
        <button type="button" class="fd-btn fd-mini-chip" data-fd-hand-action="reroll" disabled aria-disabled="true">🎲 全换</button>
        <button type="button" class="fd-btn fd-mini-chip" data-fd-hand-action="hand-undo"${undoDisabled} title="${canUndo ? '撤回隐藏，恢复上一份手牌' : '没有可撤回的手牌记录'}">↩️ 上一条</button>
      </div>
      <div class="fd-hand-body fd-hand-hidden-body">
        <div class="fd-hand-hidden-note">已隐藏本轮，把这一轮让给日常。</div>
        <button type="button" class="fd-btn fd-mini-chip fd-btn-primary" data-fd-hand-action="hand-undo"${undoDisabled}>↩️ 撤回隐藏</button>
      </div>
    `;
    position();
  }

  function render() {
    if (!rootEl || !isOpen) return;
    const gs = getGlobalSettings?.() || {};
    const cs = getChatState?.() || {};
    const runtimeData = getRuntimeData?.() || null;
    rootEl.setAttribute('data-fd-theme', gs.theme || 'native');
    const arc = cs.activeArc;
    const state = arc ? resolveArcSubState(arc) : null;
    const hand = arc?.pendingHand;
    if (!arc || arc.paused === true) {
      close();
      return;
    }
    if (!hand) {
      if (handHidden) {
        renderHidden();
        return;
      }
      close();
      return;
    }
    if (handHidden) {
      handHidden = false;
      handHistory = [];
    }
    const currentHandId = hand.handId || '';
    if (lastKnownHandId && lastKnownHandId !== currentHandId) {
      handHistory = [];
    }
    lastKnownHandId = currentHandId;
    const key = `${hand.handId || ''}|${hand.primaryCard?.id || ''}|${hand.vectorCard?.id || ''}`;
    if (key !== handKey) {
      handKey = key;
      fogPeeked = false;
      twistRevealed = false;
      editingFocus = false;
      focusDraft = '';
      memoExpanded = false;
      memoDraft = '';
      manualPickerOpen = false;
      manualPickerQuery = '';
      manualCustomMove = '';
    }
    const inFlight = Boolean(getInFlight?.());
    const fogOn = gs.arcFogOfWar !== false;
    const fogHidden = fogOn && !fogPeeked;
    const valve = resolveDailyValveMode(arc, gs, { armedDailyCue: null });
    const locked = hand.locked === true;
    const label = HAND_STATE_LABELS[state] || '手牌';
    const icon = SUB_STATE_ICONS[state] || '🃏';
    const primary = hand.primaryCard;
    const secondary = hand.secondaryCard;
    const vector = hand.vectorCard;
    const twist = hand.twistAction;
    const twistMasked = Boolean(twist) && !twistRevealed;
    const beat = arc.beats?.[Math.min(arc.stageIndex || 0, Math.max(0, (arc.beats?.length || 1) - 1))];
    const focusNote = beat?.beatFocusNote || '';
    const allNotes = normalizeForeshadowNotes(arc.foreshadowNotes);
    const unresolvedNotes = allNotes.filter((note) => note.resolved !== true);
    const disabledAttr = inFlight ? ' disabled aria-disabled="true"' : '';
    const actionTitle = inFlight ? '命运演算中，暂不可改牌' : '';
    const beats = Array.isArray(arc.beats) ? arc.beats : [];
    const currentStage = Math.max(0, Math.min(Number(arc.stageIndex) || 0, Math.max(0, beats.length - 1)));
    const finalStage = currentStage >= Math.max(0, beats.length - 1);
    const canUndo = handHistory.length > 0 && !inFlight;
    const undoAttr = canUndo ? '' : ' disabled aria-disabled="true"';
    const quickHtml = finalStage
      ? `<div class="fd-hand-quick">
          <span class="fd-hand-quick-label">尾声控制：</span>
          <button type="button" class="fd-btn fd-mini-chip" data-fd-hand-action="conclude" ${disabledAttr} title="${escapeHtml(actionTitle || '正式落幕本幕')}">🏁 正式落幕</button>
        </div>`
      : `<div class="fd-hand-quick">
          <span class="fd-hand-quick-label">阶段控制：</span>
          <button type="button" class="fd-btn fd-mini-chip" data-fd-hand-action="pivot" ${disabledAttr} title="${escapeHtml(actionTitle || (arc.pivotArmed ? '取消挂起收口' : '挂起下轮落子收口'))}">${arc.pivotArmed ? '⚡ 取消收口' : '⚡ 下轮收口'}</button>
          <span class="fd-dot-sep">·</span>
          <button type="button" class="fd-btn fd-mini-chip" data-fd-hand-action="skip-next" ${disabledAttr} title="${escapeHtml(actionTitle || '立即进入下一节')}">⏭️ 直接进下节</button>
        </div>`;

    const twistBlock = twist
      ? (twistMasked
        ? `<button type="button" class="fd-hand-twist fd-twist-mask" data-fd-hand-action="twist-peek" ${disabledAttr} title="点此窥视本轮暗牌">
            <span>${twist.mode === 'seed' ? '🪡 本轮暗牌将埋线（点此窥视）' : '🃏 本轮暗牌将翻开（点此窥视）'}</span>
          </button>`
        : `<div class="fd-hand-twist">
            <div class="fd-hand-card-label"><span>${twist.mode === 'seed' ? '🪡 暗牌埋线' : '🃏 暗牌翻盘'}</span><button type="button" class="fd-link-btn" data-fd-hand-action="twist-hide">收起</button></div>
            <div class="fd-hand-card-text">${escapeHtml(twist.title || '')}${twist.text ? `：${escapeHtml(twist.text)}` : ''}</div>
          </div>`)
      : '';

    const cardsHtml = `
      <div class="fd-hand-cards${fogHidden ? ' fd-hand-blurred' : ''}" aria-hidden="${fogHidden ? 'true' : 'false'}">
        ${cardHtml({ label: '🎴 招式：题材招式（主卡）', text: primary?.text || '', meta: lookupMeta(runtimeData, primary, 'module'), kind: 'move' })}
        ${secondary ? `
        <div class="fd-hand-card fd-hand-move-card fd-hand-secondary-card">
          <div class="fd-hand-card-label">
            <span>🔗 双材副招（${escapeHtml(lookupMeta(runtimeData, secondary, 'module') || secondary.moduleId || '副题材')}）</span>
            <span class="fd-hand-secondary-ops">
              <button type="button" class="fd-btn fd-mini-chip" data-fd-hand-action="reroll-secondary"${disabledAttr} title="只换副招，保留主招、镜头与锁牌态">🎲 换副招</button>
              <button type="button" class="fd-btn fd-mini-chip fd-btn-ghost" data-fd-hand-action="remove-secondary"${disabledAttr} title="撤掉副招，回归干净单招">✕ 撤掉</button>
            </span>
          </div>
          <div class="fd-hand-card-text">${escapeHtml(secondary.text || '')}</div>
        </div>` : ''}
        ${vector ? cardHtml({ label: '🎯 镜头：故事链镜头', text: vector.text || '', meta: lookupMeta(runtimeData, vector, 'vector'), kind: 'lens' }) : ''}
        ${focusNote ? `<div class="fd-hand-focus"><span class="fd-hand-focus-label">✏️ 加戏：</span><span>${escapeHtml(focusNote)}</span></div>` : ''}
        ${twistBlock}
      </div>`;

    const buildManualPickerHtml = () => {
      if (!manualPickerOpen) return '';
      const storyLex = runtimeData?.storyLexicon || {};
      const modules = Array.isArray(storyLex.modules) ? storyLex.modules : [];
      const dims = Array.isArray(storyLex.dimensions) ? storyLex.dimensions : [];
      const curPhase = beat?.phase || 'P2';
      const q = manualPickerQuery.trim().toLowerCase();
      let listHtml = '';
      if (manualPickerTab === 'move') {
        const rows = [];
        for (const mod of modules) {
          const phases = mod?.phases || {};
          for (const ph of ['P1', 'P2', 'P3', 'P4']) {
            for (const c of Array.isArray(phases[ph]) ? phases[ph] : []) {
              const hay = `${mod.id} ${mod.name || ''} ${c.text || ''}`.toLowerCase();
              if (q && !hay.includes(q)) continue;
              rows.push({ mod, ph, card: c });
              if (rows.length >= 60) break;
            }
            if (rows.length >= 60) break;
          }
          if (rows.length >= 60) break;
        }
        listHtml = rows.length === 0
          ? '<div class="fd-muted-note">未找到匹配招式</div>'
          : rows.map(({ mod, ph, card }) => `
            <div class="fd-manual-pick-row">
              <div class="fd-manual-pick-text"><strong>${escapeHtml(mod.name || mod.id)} · ${escapeHtml(ph)}</strong> ${escapeHtml(card.text || '')}</div>
              <div class="fd-manual-pick-ops">
                <button type="button" class="fd-btn fd-mini-chip" data-fd-manual-set="primary" data-fd-manual-mod="${escapeHtml(mod.id)}" data-fd-manual-ph="${escapeHtml(ph)}" data-fd-manual-id="${escapeHtml(card.id)}">主招</button>
                <button type="button" class="fd-btn fd-mini-chip fd-btn-ghost" data-fd-manual-set="secondary" data-fd-manual-mod="${escapeHtml(mod.id)}" data-fd-manual-ph="${escapeHtml(ph)}" data-fd-manual-id="${escapeHtml(card.id)}">副招</button>
              </div>
            </div>`).join('');
        listHtml += `
          <div class="fd-manual-custom-move">
            <textarea class="fd-input fd-textarea" id="fd_hand_custom_move_input" rows="2" placeholder="或手写本轮自定义招式（不限题材，自动锁牌防误洗）">${escapeHtml(manualCustomMove)}</textarea>
            <button type="button" class="fd-btn fd-mini-chip fd-btn-primary" data-fd-hand-action="manual-custom-apply"${disabledAttr}>使用自定义招式</button>
          </div>`;
      } else {
        const rows = [];
        for (const d of dims) {
          const compat = !Array.isArray(d.phaseAffinity) || d.phaseAffinity.length === 0 || d.phaseAffinity.includes(curPhase);
          for (const v of Array.isArray(d.vectors) ? d.vectors : []) {
            const hay = `${d.id} ${d.name || ''} ${v.text || ''}`.toLowerCase();
            if (q && !hay.includes(q)) continue;
            rows.push({ dim: d, vec: v, compat });
            if (rows.length >= 60) break;
          }
          if (rows.length >= 60) break;
        }
        listHtml = rows.length === 0
          ? '<div class="fd-muted-note">未找到匹配镜头</div>'
          : rows.map(({ dim, vec, compat }) => `
            <div class="fd-manual-pick-row">
              <div class="fd-manual-pick-text"><strong>${escapeHtml(dim.id)} ${escapeHtml(dim.name || '')}</strong>${compat ? ' <span class="fd-manual-compat">适相位</span>' : ''} ${escapeHtml(vec.text || '')}</div>
              <button type="button" class="fd-btn fd-mini-chip" data-fd-manual-set="lens" data-fd-manual-dim="${escapeHtml(dim.id)}" data-fd-manual-id="${escapeHtml(vec.id)}">选用</button>
            </div>`).join('');
      }
      return `
        <div class="fd-manual-picker" id="fd_hand_manual_picker">
          <div class="fd-manual-picker-tabs">
            <button type="button" class="fd-btn fd-mini-chip${manualPickerTab === 'move' ? ' fd-btn-primary' : ''}" data-fd-hand-action="manual-tab-move">挑招式</button>
            <button type="button" class="fd-btn fd-mini-chip${manualPickerTab === 'lens' ? ' fd-btn-primary' : ''}" data-fd-hand-action="manual-tab-lens">挑镜头 (${dims.length}维)</button>
            <input type="search" class="fd-input fd-manual-search" id="fd_hand_manual_search" value="${escapeHtml(manualPickerQuery)}" placeholder="搜索全库…" autocomplete="off">
            <button type="button" class="fd-btn fd-mini-chip fd-btn-ghost" data-fd-hand-action="manual-close">收起</button>
          </div>
          <div class="fd-manual-picker-list" data-scroll-key="hand-manual-list">${listHtml}</div>
        </div>`;
    };

    const fogOverlay = fogHidden
      ? `<div class="fd-hand-fog" role="group" aria-label="全局迷雾遮罩">
          <div class="fd-hand-fog-title">🌫️ 全局迷雾已开启</div>
          <div class="fd-hand-fog-hint">本轮手牌先遮住，避免提前剧透。</div>
          <div class="fd-hand-fog-actions">
            <button type="button" class="fd-btn fd-mini-chip fd-btn-primary" data-fd-hand-action="peek-fog" ${disabledAttr}>🕵️ 偷看一眼</button>
            <button type="button" class="fd-btn fd-mini-chip" data-fd-hand-action="reroll" ${disabledAttr} title="${escapeHtml(actionTitle)}">🙈 盲换一招</button>
          </div>
        </div>`
      : '';

    const memoHtml = unresolvedNotes.length > 0
      ? `<div class="fd-hand-memo">
          <div class="fd-hand-memo-head">
            <span class="fd-hand-memo-label">🌊 暗线备忘（${unresolvedNotes.length}条）</span>
            ${allNotes.length < MAX_FORESHADOW_NOTES
              ? `<button type="button" class="fd-btn fd-mini-chip" data-fd-hand-action="memo-expand"${inFlight ? ' disabled aria-disabled="true"' : ''} title="记下一条想埋或想收的暗线（不限字数）">＋ 记一条</button>`
              : `<span class="fd-muted-note">已达 ${MAX_FORESHADOW_NOTES} 条上限</span>`}
          </div>
          ${memoExpanded && allNotes.length < MAX_FORESHADOW_NOTES
            ? `<div class="fd-hand-memo-editor">
                <input type="text" class="fd-input" id="fd_hand_memo_input" value="${escapeHtml(memoDraft)}" placeholder="新增一条暗线备忘（不限字数）"${disabledAttr}>
                <div class="fd-hand-memo-actions">
                  <button type="button" class="fd-btn fd-mini-chip fd-btn-primary" data-fd-hand-action="memo-add"${disabledAttr}>保存</button>
                  <button type="button" class="fd-btn fd-mini-chip fd-btn-ghost" data-fd-hand-action="memo-cancel">取消</button>
                </div>
              </div>`
            : ''}
        </div>`
      : '';

    const focusEditor = editingFocus
      ? `<div class="fd-hand-focus-editor">
          <div class="fd-hand-focus-summary" aria-label="当前手牌摘要">
            <div class="fd-hand-focus-summary-line"><span class="fd-hand-focus-summary-label">🎴 招式</span><span class="fd-hand-focus-summary-text">${escapeHtml(fogHidden ? '迷雾遮罩中' : [primary?.text || '', secondary?.text || ''].filter(Boolean).join(' / ') || '本状态无招式牌')}</span></div>
            <div class="fd-hand-focus-summary-line"><span class="fd-hand-focus-summary-label">🎯 镜头</span><span class="fd-hand-focus-summary-text">${escapeHtml(fogHidden ? '迷雾遮罩中' : (vector?.text || '本轮无镜头'))}</span></div>
          </div>
          <textarea class="fd-input fd-hand-focus-input" id="fd_hand_focus_input" rows="2" maxlength="120" placeholder="本轮想加的一点戏 / 临时焦点（≤120 字）" ${disabledAttr}>${escapeHtml(focusDraft)}</textarea>
          <div class="fd-hand-focus-actions">
            <button type="button" class="fd-btn fd-mini-chip fd-btn-ghost" data-fd-hand-action="focus-cancel">取消</button>
            <button type="button" class="fd-btn fd-mini-chip fd-btn-primary fd-hand-focus-save" data-fd-hand-action="focus-save" ${disabledAttr}>保存加戏</button>
          </div>
        </div>`
      : '';

    const restBtn = state === 'play_weave'
      ? `<button type="button" class="fd-btn fd-mini-chip fd-hand-rest" data-fd-hand-action="rest" ${disabledAttr} title="${escapeHtml(actionTitle || '隐藏本轮手牌，把本轮让给日常 7 轨全开')}">🙈 隐藏本轮</button>`
      : '';

    preserveScrollPositions(rootEl, () => {
      rootEl.innerHTML = `
      <div class="fd-hand-head">
        <div class="fd-hand-head-main">
          <span class="fd-hand-state">${escapeHtml(`${icon} ${label}`)}</span>
          <span class="fd-hand-valve">${escapeHtml(VALVE_LABELS[valve] || '')}</span>
        </div>
        <div class="fd-hand-head-actions">
          <button type="button" class="fd-btn fd-btn-ghost fd-icon-btn" data-fd-hand-action="close" aria-label="收起手牌浮层">✕</button>
        </div>
      </div>
      ${arc.manualRestOverride === 'force_weave' ? `
      <div class="fd-hand-force-banner" role="status">
        <span>⚡ 已切换为本轮强行开演</span>
        <button type="button" class="fd-btn fd-mini-chip" data-fd-hand-action="return-rest">退回休息态</button>
      </div>` : ''}
      <div class="fd-hand-tools" role="group" aria-label="手牌调整">
        <button type="button" class="fd-btn fd-mini-chip" data-fd-hand-action="reroll-move" ${disabledAttr} title="${escapeHtml(actionTitle || '只换主干招式，保留镜头、暗牌与锁牌态')}">🔄 换招</button>
        <button type="button" class="fd-btn fd-mini-chip" data-fd-hand-action="reroll-lens" ${disabledAttr} title="${escapeHtml(actionTitle || '只换故事链镜头，保留招式、暗牌与锁牌态')}">🎯 换镜</button>
        <button type="button" class="fd-btn fd-mini-chip" data-fd-hand-action="manual-toggle" ${disabledAttr} title="跨全题材自选招式、镜头或手写自定义招式">📋 自选</button>
        <button type="button" class="fd-btn fd-mini-chip" data-fd-hand-action="reroll" ${disabledAttr} title="${escapeHtml(actionTitle || '整套重抽：招式与镜头一起换，解开锁牌')}">🎲 全换</button>
        <button type="button" class="fd-btn fd-mini-chip" data-fd-hand-action="hand-undo"${undoAttr} title="${canUndo ? '回退到上一份手牌' : '没有可撤回的手牌记录'}">↩️ 上一条</button>
      </div>
      <div class="fd-hand-body" data-scroll-key="hand-body">
        ${focusEditor}
        ${buildManualPickerHtml()}
        ${cardsHtml}
        ${fogOverlay}
        ${memoHtml}
      </div>
      <div class="fd-hand-actions">
        <button type="button" class="fd-btn fd-mini-chip" data-fd-hand-action="focus" ${disabledAttr} title="${escapeHtml(actionTitle || '给本节加一句临时焦点')}">✏️ 加戏</button>
        <button type="button" class="fd-btn fd-mini-chip fd-hand-lock${locked ? ' fd-btn-primary fd-on' : ''}" data-fd-hand-action="lock" aria-pressed="${locked ? 'true' : 'false'}" ${disabledAttr} title="${locked ? '本层 Swipe 会原样复投这张牌；点此解锁' : '锁定手牌：本层 Swipe 重roll 不换牌'}">${locked ? '🔒' : '🔓'} 锁牌</button>
        <button type="button" class="fd-btn fd-mini-chip" data-fd-hand-action="skip-next" ${disabledAttr} title="${escapeHtml(actionTitle || '跳过余下节拍，立即进入下一节')}">⏭️ 换节</button>
        ${restBtn}
      </div>
      ${quickHtml}
    `;
    });
    rootEl.setAttribute('data-fd-hand-state', state || '');
    position();
  }

  function commit() {
    saveChatState(host);
    onStateChanged?.();
    refresh();
  }

  async function handleAction(action) {
    const arc = currentArc();
    if (!arc) {
      close();
      return;
    }
    // 纯查看 / 关闭类操作在生成期间仍可用；只锁会改动本轮手牌或节拍的动作。
    if (action === 'close') {
      close();
      return;
    }
    if (action === 'peek-fog') {
      fogPeeked = true;
      render();
      return;
    }
    if (action === 'twist-peek') {
      twistRevealed = true;
      render();
      return;
    }
    if (action === 'twist-hide') {
      twistRevealed = false;
      render();
      return;
    }
    if (action === 'memo-expand') {
      memoExpanded = true;
      render();
      if (typeof document !== 'undefined') {
        const input = rootEl?.querySelector('#fd_hand_memo_input');
        input?.focus?.();
      }
      return;
    }
    if (action === 'memo-cancel') {
      memoExpanded = false;
      memoDraft = '';
      render();
      return;
    }
    if (getInFlight?.()) {
      render();
      return;
    }
    const lexicon = getRuntimeData?.()?.storyLexicon || null;
    const gs = getGlobalSettings?.() || {};
    const cs = getChatState?.() || {};
    const dailyIsPureSolo = isSoloContext(gs, cs, getRuntimeData?.());
    switch (action) {
      case 'twist-peek':
        twistRevealed = true;
        render();
        return;
      case 'lock':
        togglePendingHandLock(arc);
        lastKnownHandId = arc.pendingHand?.handId || '';
        commit();
        return;
      case 'reroll': {
        pushHistory(arc);
        const next = rerollPendingHand(arc, lexicon, { dailyIsPureSolo });
        if (!next) {
          handHistory.pop();
          render();
          return;
        }
        // 盲换（迷雾未揭开）后仍保持遮罩；若已窥视则按新牌重新遮罩暗牌。
        twistRevealed = false;
        lastKnownHandId = next.handId || '';
        commit();
        return;
      }
      case 'reroll-move': {
        pushHistory(arc);
        const next = rerollHandMoveOnly(arc, lexicon, { dailyIsPureSolo });
        if (!next) {
          handHistory.pop();
          render();
          return;
        }
        lastKnownHandId = next.handId || '';
        commit();
        return;
      }
      case 'reroll-lens': {
        pushHistory(arc);
        const next = rerollHandLensOnly(arc, lexicon, { dailyIsPureSolo });
        if (!next) {
          handHistory.pop();
          render();
          return;
        }
        lastKnownHandId = next.handId || '';
        commit();
        return;
      }
      case 'reroll-secondary': {
        pushHistory(arc);
        const next = rerollHandSecondaryMoveOnly(arc, lexicon, { dailyIsPureSolo });
        if (!next) {
          handHistory.pop();
          render();
          return;
        }
        lastKnownHandId = next.handId || '';
        commit();
        return;
      }
      case 'remove-secondary': {
        if (!arc.pendingHand?.secondaryCard) return;
        pushHistory(arc);
        const next = removeHandSecondaryMove(arc);
        if (!next) {
          handHistory.pop();
          render();
          return;
        }
        lastKnownHandId = next.handId || '';
        commit();
        return;
      }
      case 'manual-toggle':
        manualPickerOpen = !manualPickerOpen;
        render();
        return;
      case 'manual-close':
        manualPickerOpen = false;
        render();
        return;
      case 'manual-tab-move':
        manualPickerTab = 'move';
        render();
        return;
      case 'manual-tab-lens':
        manualPickerTab = 'lens';
        render();
        return;
      case 'manual-custom-apply': {
        const area = typeof document !== 'undefined' ? rootEl?.querySelector('#fd_hand_custom_move_input') : null;
        const text = String(area ? area.value : manualCustomMove || '').trim();
        if (!text) return;
        pushHistory(arc);
        const next = applyManualHandSelection(arc, lexicon, { customMoveText: text, keepLocked: true });
        if (!next) { handHistory.pop(); return; }
        manualCustomMove = '';
        manualPickerOpen = false;
        lastKnownHandId = next.handId || '';
        commit();
        return;
      }
      case 'hand-undo': {
        if (handHistory.length === 0) {
          render();
          return;
        }
        const snapshot = handHistory[handHistory.length - 1];
        if (!restoreSnapshot(arc, snapshot)) {
          handHistory = [];
          render();
          return;
        }
        handHistory.pop();
        handHidden = false;
        twistRevealed = false;
        lastKnownHandId = arc.pendingHand?.handId || '';
        commit();
        return;
      }
      case 'focus':
        editingFocus = true;
        focusDraft = loadDraft(getChatId(), 'hand_focus_note')
          || arc.beats?.[Math.min(arc.stageIndex || 0, Math.max(0, (arc.beats?.length || 1) - 1))]?.beatFocusNote
          || '';
        render();
        position();
        if (typeof document !== 'undefined') {
          const input = rootEl?.querySelector('#fd_hand_focus_input');
          input?.focus?.();
          input?.select?.();
          revealFocusInput();
        }
        return;
      case 'focus-cancel':
        editingFocus = false;
        focusDraft = '';
        focusDraftSaver.clear();
        render();
        return;
      case 'focus-save': {
        const input = typeof document !== 'undefined' ? rootEl?.querySelector('#fd_hand_focus_input') : null;
        const value = input ? input.value : focusDraft;
        const previousFocus = currentBeatOf(arc)?.beatFocusNote || '';
        const nextFocus = String(value || '').replace(/\s+/g, ' ').trim().slice(0, 120);
        if (nextFocus !== previousFocus) pushHistory(arc);
        setCurrentBeatFocus(arc, value);
        editingFocus = false;
        focusDraft = '';
        focusDraftSaver.clear();
        lastKnownHandId = arc.pendingHand?.handId || '';
        commit();
        return;
      }
      case 'memo-add': {
        const input = typeof document !== 'undefined' ? rootEl?.querySelector('#fd_hand_memo_input') : null;
        const value = String(input ? input.value : memoDraft || '').replace(/\r\n?/g, '\n').trim();
        const notes = normalizeForeshadowNotes(arc.foreshadowNotes);
        if (!value || notes.length >= MAX_FORESHADOW_NOTES) {
          render();
          return;
        }
        arc.foreshadowNotes = appendForeshadowNote(notes, value, {
          id: `fs_${Date.now().toString(36)}_${notes.length + 1}`,
        });
        memoExpanded = false;
        memoDraft = '';
        commit();
        return;
      }
      case 'pivot': {
        armPivotNextTurn(arc, arc.pivotArmed !== true, lexicon, { dailyIsPureSolo });
        commit();
        return;
      }
      case 'skip-next': {
        skipToNextBeat(arc, lexicon, { dailyIsPureSolo });
        commit();
        return;
      }
      case 'conclude': {
        concludeArc(cs, lexicon);
        commit();
        return;
      }
      case 'rest': {
        pushHistory(arc);
        arc.manualRestOverride = 'force_rest';
        arc.pivotArmed = false;
        arc.pendingHand = null;
        handHidden = true;
        saveChatState(host);
        onStateChanged?.();
        refresh();
        return;
      }
      case 'return-rest': {
        pushHistory(arc);
        // 取消手动强行开演后清除强制标记，回到当前节拍的自然状态。
        arc.manualRestOverride = null;
        arc.pivotArmed = false;
        arc.pendingHand = null;
        handHidden = true;
        saveChatState(host);
        onStateChanged?.();
        close();
        return;
      }
      default:
        return;
    }
  }

  function bindRootEvents() {
    if (!rootEl || rootEl.__fdBound) return;
    rootEl.__fdBound = true;
    rootEl.addEventListener('click', (e) => {
      const manualBtn = e.target?.closest?.('[data-fd-manual-set]');
      if (manualBtn) {
        e.preventDefault();
        e.stopPropagation();
        if (getInFlight?.()) return;
        const arc = currentArc();
        const lexicon = getRuntimeData?.()?.storyLexicon || null;
        if (!arc || !lexicon) return;
        const mode = manualBtn.getAttribute('data-fd-manual-set');
        const id = manualBtn.getAttribute('data-fd-manual-id');
        if (mode === 'lens') {
          const dimId = manualBtn.getAttribute('data-fd-manual-dim');
          const dim = (lexicon.dimensions || []).find((d) => d.id === dimId);
          const vec = (dim?.vectors || []).find((v) => v.id === id);
          if (!dim || !vec) return;
          pushHistory(arc);
          applyManualHandSelection(arc, lexicon, { vectorCard: { ...vec, dimId: dim.id, dimName: dim.name || dim.id }, keepLocked: true });
        } else {
          const modId = manualBtn.getAttribute('data-fd-manual-mod');
          const ph = manualBtn.getAttribute('data-fd-manual-ph');
          const mod = (lexicon.modules || []).find((m) => m.id === modId);
          const card = (mod?.phases?.[ph] || []).find((c) => c.id === id);
          if (!mod || !card) return;
          pushHistory(arc);
          const picked = { ...card, moduleId: mod.id, moduleName: mod.name || mod.id, phase: ph };
          applyManualHandSelection(arc, lexicon, mode === 'secondary' ? { secondaryCard: picked, keepLocked: true } : { primaryCard: picked, keepLocked: true });
        }
        manualPickerOpen = false;
        lastKnownHandId = arc.pendingHand?.handId || '';
        commit();
        return;
      }
      const btn = e.target?.closest?.('[data-fd-hand-action]');
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      handleAction(btn.getAttribute('data-fd-hand-action'));
    });
    rootEl.addEventListener('input', (e) => {
      if (e?.isComposing || safeTextGuard?.isEventComposing?.(e)) return;
      if (e.target?.id === 'fd_hand_focus_input') {
        focusDraft = e.target.value;
        focusDraftSaver.schedule(focusDraft);
      }
      if (e.target?.id === 'fd_hand_memo_input') memoDraft = e.target.value;
      if (e.target?.id === 'fd_hand_custom_move_input') manualCustomMove = e.target.value;
      if (e.target?.id === 'fd_hand_manual_search') {
        manualPickerQuery = e.target.value;
        const pos = typeof e.target.selectionStart === 'number' ? e.target.selectionStart : manualPickerQuery.length;
        render();
        const nextInput = rootEl?.querySelector('#fd_hand_manual_search');
        nextInput?.focus?.({ preventScroll: true });
        try { nextInput?.setSelectionRange?.(pos, pos); } catch { /* noop */ }
      }
    });
    rootEl.addEventListener('keydown', (e) => {
      if (e?.isComposing || safeTextGuard?.isEventComposing?.(e)) {
        if (e.target?.id === 'fd_hand_memo_input' || e.target?.id === 'fd_hand_focus_input') e.stopPropagation?.();
        return;
      }
      if (e.target?.id === 'fd_hand_memo_input') {
        e.stopPropagation?.();
        if (e.key === 'Enter') {
          e.preventDefault();
          handleAction('memo-add');
        } else if (e.key === 'Escape') {
          e.preventDefault();
          handleAction('memo-cancel');
        }
        return;
      }
      if (e.target?.id !== 'fd_hand_focus_input') return;
      e.stopPropagation?.();
      if (e.key === 'Enter') {
        e.preventDefault();
        handleAction('focus-save');
      } else if (e.key === 'Escape') {
        e.preventDefault();
        handleAction('focus-cancel');
      }
    });
  }

  function refresh() {
    if (!isOpen) return;
    const arc = currentArc();
    if (!arc || arc.paused === true) {
      close();
      return;
    }
    if (!arc.pendingHand && !handHidden) {
      close();
      return;
    }
    if (!rootEl || !rootEl.__fdBound) {
      ensureEl();
      bindRootEvents();
    }
    bindDocumentListeners();
    if (!handHidden && !resolveAnchor()) {
      close();
      return;
    }
    render();
  }

  function open(anchor) {
    if (anchor !== undefined) anchorEl = anchor;
    const arc = currentArc();
    if (!arc || arc.paused === true) return false;
    // P1-6：只在真实解析状态下手牌缺失/错态时补摸；休息/尾声态必须先显式强行开演。
    const stateBefore = resolveArcSubState(arc);
    const handMatchesState = Boolean(arc.pendingHand
      && (!arc.pendingHand.subState || arc.pendingHand.subState === stateBefore));
    if (!handMatchesState) {
      const lexicon = getRuntimeData?.()?.storyLexicon || null;
      const gs = getGlobalSettings?.() || {};
      const cs = getChatState?.() || {};
      const dailyIsPureSolo = isSoloContext(gs, cs, getRuntimeData?.());
      const previousOverride = arc.manualRestOverride;
      const restLike = stateBefore === 'play_rest' || stateBefore === 'finale_afterglow';
      if (restLike) arc.manualRestOverride = 'force_weave';
      const drawState = resolveArcSubState(arc);
      if (!ARC_CARD_SUB_STATES.includes(drawState)) {
        if (restLike) arc.manualRestOverride = previousOverride;
        return false;
      }
      const keepExisting = arc.pendingHand && arc.pendingHand.subState === drawState;
      const drawn = keepExisting
        ? arc.pendingHand
        : ensurePendingHand(arc, lexicon, { subState: drawState, dailyIsPureSolo, force: true });
      if (!drawn) {
        if (restLike) arc.manualRestOverride = previousOverride;
        return false;
      }
      saveChatState(host);
      onStateChanged?.();
    }
    isOpen = true;
    editingFocus = false;
    focusDraft = '';
    memoExpanded = false;
    memoDraft = '';
    ensureEl();
    bindDocumentListeners();
    bindRootEvents();
    render();
    escapeUnsubscribe?.();
    escapeUnsubscribe = registerEscapeLayer('hand-popover', closeFromEscape);
    onOverlayVisibilityChanged?.();
    return true;
  }

  function toggle(anchor) {
    if (isOpen) {
      close();
      return false;
    }
    return open(anchor);
  }

  function destroy() {
    close();
    handHistory = [];
    unbindDocumentListeners();
    rootEl?.remove?.();
    rootEl = null;
  }

  function clearHistory() {
    handHistory = [];
    handHidden = false;
    lastKnownHandId = '';
  }

  return {
    open,
    toggle,
    close,
    refresh,
    clearHistory,
    flushDrafts() { focusDraftSaver.flush(); },
    isOpen: () => isOpen,
    destroy,
  };
}
