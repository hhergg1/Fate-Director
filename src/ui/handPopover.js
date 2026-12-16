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
import { escapeHtml } from './dom.js';
import {
  HAND_STATE_LABELS,
  SUB_STATE_ICONS,
  armPivotNextTurn,
  concludeArc,
  ensurePendingHand,
  rerollPendingHand,
  resolveArcSubState,
  setCurrentBeatFocus,
  skipToNextBeat,
  togglePendingHandLock,
} from '../storyArcEngine.js';
import { VALVE_LABELS, resolveDailyValveMode } from '../engines/arc/arcOrchestration.js';
import { resolveDomainContext } from '../singleTurnEngine.js';

function viewportSize() {
  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  const vw = Math.max(240, Number(vv?.width) || (typeof window !== 'undefined' ? window.innerWidth : 0) || 1024);
  const vh = Math.max(240, Number(vv?.height) || (typeof window !== 'undefined' ? window.innerHeight : 0) || 768);
  return { vw, vh };
}

function isSoloContext(globalSettings, chatState) {
  try {
    return resolveDomainContext(globalSettings, chatState)?.isPureSolo === true;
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
  let handKey = '';
  let fogPeeked = false;
  let twistRevealed = false;
  let editingFocus = false;
  let focusDraft = '';

  function currentArc() {
    return getChatState?.()?.activeArc || null;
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
    editingFocus = false;
    focusDraft = '';
    if (rootEl) {
      rootEl.style.display = 'none';
      rootEl.innerHTML = '';
    }
    anchorEl = null;
    onOverlayVisibilityChanged?.();
  }

  function position() {
    if (!rootEl || !isOpen) return;
    const { vw, vh } = viewportSize();
    const anchor = resolveAnchor();
    const width = Math.min(330, Math.max(238, vw - 16));
    rootEl.style.visibility = 'hidden';
    rootEl.style.display = 'flex';
    rootEl.style.width = `${width}px`;
    rootEl.style.maxHeight = 'none';
    rootEl.style.left = '8px';
    rootEl.style.top = '8px';
    const measured = Math.max(80, rootEl.getBoundingClientRect?.().height || 0);
    const anchorRect = anchor && typeof anchor.getBoundingClientRect === 'function'
      ? anchor.getBoundingClientRect()
      : null;
    const usable = Boolean(anchorRect && (anchorRect.width > 0 || anchorRect.height > 0));
    let left;
    let top;
    if (usable) {
      left = Math.min(Math.max(8, anchorRect.left), Math.max(8, vw - width - 8));
      const placeBelow = anchorRect.bottom < vh * 0.55;
      if (placeBelow) {
        top = anchorRect.bottom + 6;
      } else {
        top = anchorRect.top - Math.min(measured, Math.max(120, vh - 16)) - 6;
      }
    } else {
      left = Math.max(8, (vw - width) / 2);
      top = 8;
    }
    const maxHeight = Math.max(160, vh - 16);
    const effectiveHeight = Math.min(measured, maxHeight);
    top = Math.max(8, Math.min(top, Math.max(8, vh - effectiveHeight - 8)));
    const appliedMaxHeight = Math.max(140, vh - top - 8);
    rootEl.style.left = `${Math.round(left)}px`;
    rootEl.style.top = `${Math.round(top)}px`;
    rootEl.style.maxHeight = `${Math.round(appliedMaxHeight)}px`;
    rootEl.style.visibility = 'visible';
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
    return rootEl;
  }

  function bindDocumentListeners() {
    if (docListenersBound || typeof document === 'undefined') return;
    docListenersBound = true;
    document.addEventListener('click', (e) => {
      if (!isOpen || !rootEl) return;
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      if (path.includes(rootEl)) return;
      if (anchorEl && path.includes(anchorEl)) return;
      if (e.target?.closest?.('.fd-hand-bubble') || e.target?.closest?.('.fd-hand-strip')) return;
      close();
    });
    document.addEventListener('keydown', (e) => {
      if (!isOpen) return;
      if (e.key !== 'Escape') return;
      // 输入框内 Esc 仅退出加戏编辑，避免直接丢掉浮层。
      if (editingFocus && e.target?.id === 'fd_hand_focus_input') return;
      close();
    });
    const onGeometryChange = () => { if (isOpen) position(); };
    window.addEventListener('resize', onGeometryChange);
    window.visualViewport?.addEventListener?.('resize', onGeometryChange);
    window.visualViewport?.addEventListener?.('scroll', onGeometryChange);
    document.addEventListener('scroll', (e) => {
      if (!isOpen) return;
      if (rootEl && e.target && rootEl.contains(e.target)) return;
      position();
    }, true);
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

  function cardHtml({ label, text, meta }) {
    return `
      <div class="fd-hand-card">
        <div class="fd-hand-card-label"><span>${escapeHtml(label)}</span><span class="fd-hand-card-meta">${escapeHtml(meta || '')}</span></div>
        <div class="fd-hand-card-text">${escapeHtml(text || '')}</div>
      </div>`;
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
    if (!arc || arc.paused === true || !hand) {
      close();
      return;
    }
    const key = `${hand.handId || ''}|${hand.primaryCard?.id || ''}|${hand.vectorCard?.id || ''}`;
    if (key !== handKey) {
      handKey = key;
      fogPeeked = false;
      twistRevealed = false;
      editingFocus = false;
      focusDraft = '';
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
    const disabledAttr = inFlight ? ' disabled aria-disabled="true"' : '';
    const actionTitle = inFlight ? '命运演算中，暂不可改牌' : '';
    const beats = Array.isArray(arc.beats) ? arc.beats : [];
    const currentStage = Math.max(0, Math.min(Number(arc.stageIndex) || 0, Math.max(0, beats.length - 1)));
    const finalStage = currentStage >= Math.max(0, beats.length - 1);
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
        ${cardHtml({ label: '★ 题材招式', text: primary?.text || '', meta: lookupMeta(runtimeData, primary, 'module') })}
        ${secondary ? cardHtml({ label: '✦ 质感副卡', text: secondary.text || '', meta: lookupMeta(runtimeData, secondary, 'module') }) : ''}
        ${vector ? cardHtml({ label: '🎯 镜头切口', text: vector.text || '', meta: lookupMeta(runtimeData, vector, 'vector') }) : ''}
        ${focusNote ? `<div class="fd-hand-focus"><span class="fd-hand-focus-label">✏️ 本节加戏</span><span>${escapeHtml(focusNote)}</span></div>` : ''}
        ${twistBlock}
      </div>`;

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

    const focusEditor = editingFocus
      ? `<div class="fd-hand-focus-editor">
          <input type="text" class="fd-input" id="fd_hand_focus_input" maxlength="120" value="${escapeHtml(focusDraft)}" placeholder="本轮想加的一点戏 / 临时焦点（≤120 字）" ${disabledAttr}>
          <div class="fd-hand-focus-actions">
            <button type="button" class="fd-btn fd-mini-chip fd-btn-primary" data-fd-hand-action="focus-save" ${disabledAttr}>保存</button>
            <button type="button" class="fd-btn fd-mini-chip fd-btn-ghost" data-fd-hand-action="focus-cancel">取消</button>
          </div>
        </div>`
      : '';

    const restBtn = state === 'play_weave'
      ? `<button type="button" class="fd-btn fd-mini-chip" data-fd-hand-action="rest" ${disabledAttr} title="${escapeHtml(actionTitle || '把本轮让给日常 6 轨全开')}">🃏 收起本轮</button>`
      : '';

    rootEl.innerHTML = `
      <div class="fd-hand-head">
        <div class="fd-hand-head-main">
          <span class="fd-hand-state">${escapeHtml(`${icon} ${label}`)}</span>
          <span class="fd-hand-valve">${escapeHtml(VALVE_LABELS[valve] || '')}</span>
        </div>
        <div class="fd-hand-head-actions">
          <button type="button" class="fd-btn fd-mini-chip fd-hand-lock${locked ? ' fd-btn-primary fd-on' : ''}" data-fd-hand-action="lock" aria-pressed="${locked ? 'true' : 'false'}" ${disabledAttr} title="${locked ? '本层 Swipe 会原样复投这张牌；点此解锁' : '锁定手牌：本层 Swipe 重roll 不换牌'}">${locked ? '🔒' : '🔓'} 锁牌</button>
          <button type="button" class="fd-btn fd-btn-ghost fd-icon-btn" data-fd-hand-action="close" aria-label="收起手牌浮层">✕</button>
        </div>
      </div>
      ${focusEditor}
      <div class="fd-hand-body">
        ${cardsHtml}
        ${fogOverlay}
      </div>
      <div class="fd-hand-actions">
        <button type="button" class="fd-btn fd-mini-chip" data-fd-hand-action="reroll" ${disabledAttr} title="${escapeHtml(actionTitle || '同相位换一张新牌（保留加戏与已激活暗牌）')}">🔄 换一招</button>
        <button type="button" class="fd-btn fd-mini-chip" data-fd-hand-action="focus" ${disabledAttr} title="${escapeHtml(actionTitle || '给本节加一句临时焦点')}">✏️ 加戏</button>
        ${restBtn}
      </div>
      ${quickHtml}
    `;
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
    if (getInFlight?.()) {
      render();
      return;
    }
    const lexicon = getRuntimeData?.()?.storyLexicon || null;
    const gs = getGlobalSettings?.() || {};
    const cs = getChatState?.() || {};
    const dailyIsPureSolo = isSoloContext(gs, cs);
    switch (action) {
      case 'twist-peek':
        twistRevealed = true;
        render();
        return;
      case 'lock':
        togglePendingHandLock(arc);
        commit();
        return;
      case 'reroll': {
        const next = rerollPendingHand(arc, lexicon, { dailyIsPureSolo });
        if (!next) {
          render();
          return;
        }
        // 盲换（迷雾未揭开）后仍保持遮罩；若已窥视则按新牌重新遮罩暗牌。
        twistRevealed = false;
        commit();
        return;
      }
      case 'focus':
        editingFocus = true;
        focusDraft = arc.beats?.[Math.min(arc.stageIndex || 0, Math.max(0, (arc.beats?.length || 1) - 1))]?.beatFocusNote || '';
        render();
        if (typeof document !== 'undefined') {
          const input = rootEl?.querySelector('#fd_hand_focus_input');
          input?.focus?.();
          input?.select?.();
        }
        return;
      case 'focus-cancel':
        editingFocus = false;
        focusDraft = '';
        render();
        return;
      case 'focus-save': {
        const input = typeof document !== 'undefined' ? rootEl?.querySelector('#fd_hand_focus_input') : null;
        const value = input ? input.value : focusDraft;
        setCurrentBeatFocus(arc, value);
        editingFocus = false;
        focusDraft = '';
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
        arc.manualRestOverride = 'force_rest';
        arc.pivotArmed = false;
        arc.pendingHand = null;
        ensurePendingHand(arc, lexicon, { dailyIsPureSolo });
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
      const btn = e.target?.closest?.('[data-fd-hand-action]');
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      handleAction(btn.getAttribute('data-fd-hand-action'));
    });
    rootEl.addEventListener('input', (e) => {
      if (e.target?.id === 'fd_hand_focus_input') focusDraft = e.target.value;
    });
    rootEl.addEventListener('keydown', (e) => {
      if (e.target?.id !== 'fd_hand_focus_input') return;
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        handleAction('focus-save');
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        handleAction('focus-cancel');
      }
    });
  }

  function refresh() {
    if (!isOpen) return;
    const arc = currentArc();
    if (!arc || arc.paused === true || !arc.pendingHand) {
      close();
      return;
    }
    if (!rootEl || !rootEl.__fdBound) {
      ensureEl();
      bindRootEvents();
    }
    if (!resolveAnchor()) {
      close();
      return;
    }
    render();
  }

  function open(anchor) {
    if (anchor !== undefined) anchorEl = anchor;
    const arc = currentArc();
    if (!arc || arc.paused === true || !arc.pendingHand) return false;
    isOpen = true;
    editingFocus = false;
    focusDraft = '';
    ensureEl();
    bindRootEvents();
    render();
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
    rootEl?.remove?.();
    rootEl = null;
  }

  return {
    open,
    toggle,
    close,
    refresh,
    isOpen: () => isOpen,
    destroy,
  };
}
