/**
 * 故事链「每 X 轮推进提醒」小气泡。
 *
 * - 只读 activeArc 的提醒状态；只有明确动作（收口 / 跳节 / 落幕 / 延后）才改存档；
 * - 生成期间仅收起浮层，绝不动 nextRemindTurn；
 * - 几何只用 position: fixed + 动态 top / left / max-height，绝不写 bottom / inset；
 * - 与手牌浮层互斥：打开它前先关闭手牌浮层，手牌打开时由调用方关闭它。
 */
import { saveChatState } from '../storage.js';
import {
  armPivotNextTurn,
  concludeArc,
  isArcAdvanceRemindDue,
  skipToNextBeat,
  snoozeArcAdvanceReminder,
} from '../storyArcEngine.js';
import { ARC_REMIND_INTERVAL_DEFAULT, normalizeArcRemindInterval } from '../core/schema.js';
import { resolveDomainContext } from '../singleTurnEngine.js';
import { escapeHtml, showToastMessage } from './dom.js';

function clampText(value, max) {
  const chars = Array.from(String(value ?? '').replace(/\s+/g, ' ').trim());
  if (chars.length <= max) return chars.join('');
  return `${chars.slice(0, Math.max(1, max - 1)).join('')}…`;
}

function isPureSoloFor(globalSettings, chatState) {
  try {
    return resolveDomainContext(globalSettings || {}, chatState || {})?.isPureSolo === true;
  } catch {
    return false;
  }
}

/**
 * 纯几何计算：宽度约 280–310，375px 屏宽内左右钳制；固定锚在胶囊下方。
 * @returns {{top:number,left:number,maxHeight:number,width:number}}
 */
export function computeNudgeGeometry({ anchorRect = null, vw = 1024, vh = 768 } = {}) {
  const viewportW = Math.max(240, Number(vw) || 1024);
  const viewportH = Math.max(240, Number(vh) || 768);
  const width = Math.round(Math.min(304, Math.max(240, viewportW - 16)));
  const ar = anchorRect || null;
  const anchorBottom = ar && Number.isFinite(Number(ar.bottom)) ? Number(ar.bottom) : null;
  const anchorLeft = ar && Number.isFinite(Number(ar.left)) ? Number(ar.left) : null;
  const anchorWidth = ar && Number.isFinite(Number(ar.width)) ? Number(ar.width) : 0;
  let top = anchorBottom !== null ? anchorBottom + 6 : 8;
  top = Math.max(8, Math.min(top, Math.max(8, viewportH - 140)));
  const maxHeight = Math.max(120, Math.floor(viewportH - top - 8));
  let left;
  if (anchorLeft !== null) {
    left = anchorLeft + anchorWidth / 2 - width / 2;
  } else {
    left = (viewportW - width) / 2;
  }
  left = Math.min(Math.max(8, left), Math.max(8, viewportW - width - 8));
  return { top: Math.round(top), left: Math.round(left), maxHeight, width };
}

export function createNudgePopover({
  host,
  getGlobalSettings,
  getChatState,
  getRuntimeData,
  getInFlight,
  getAnchor,
  onOpenPanel,
  onStateChanged,
  onBeforeOpen,
  onOverlayVisibilityChanged,
} = {}) {
  let rootEl = null;
  let isOpen = false;
  let anchorEl = null;
  let docListenersBound = false;

  function currentArc() {
    return getChatState?.()?.activeArc || null;
  }

  function isAvailable() {
    const arc = currentArc();
    return Boolean(isArcAdvanceRemindDue(arc) && !getInFlight?.());
  }

  function resolveAnchor() {
    if (anchorEl && anchorEl.isConnected !== false) return anchorEl;
    const next = typeof getAnchor === 'function' ? getAnchor() : null;
    if (next) {
      anchorEl = next;
      return next;
    }
    return null;
  }

  function close() {
    isOpen = false;
    if (rootEl) {
      rootEl.style.display = 'none';
      rootEl.innerHTML = '';
    }
    anchorEl = null;
    onOverlayVisibilityChanged?.();
  }

  function viewportSize() {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    const vw = Math.max(240, Number(vv?.width) || (typeof window !== 'undefined' ? window.innerWidth : 0) || 1024);
    const vh = Math.max(240, Number(vv?.height) || (typeof window !== 'undefined' ? window.innerHeight : 0) || 768);
    return { vw, vh };
  }

  function position() {
    if (!rootEl || !isOpen) return;
    const { vw, vh } = viewportSize();
    const anchor = resolveAnchor();
    const rect = anchor && typeof anchor.getBoundingClientRect === 'function'
      ? anchor.getBoundingClientRect()
      : null;
    const geo = computeNudgeGeometry({ anchorRect: rect, vw, vh });
    rootEl.style.width = `${geo.width}px`;
    rootEl.style.maxHeight = `${geo.maxHeight}px`;
    rootEl.style.left = `${geo.left}px`;
    rootEl.style.top = `${geo.top}px`;
    // 极限情况下（胶囊贴近视口底部）优先翻到胶囊上方，避免与胶囊重叠；
    // 仍只写 top/left/maxHeight，不使用 bottom/inset。
    if (rect && Number.isFinite(Number(rect.top)) && Number.isFinite(Number(rect.bottom))) {
      const desiredBelowTop = Math.round(Number(rect.bottom) + 6);
      const contentHeight = Math.max(Number(rootEl.scrollHeight) || 0, rootEl.getBoundingClientRect().height || 0);
      if (desiredBelowTop !== geo.top && contentHeight > 0 && desiredBelowTop + contentHeight > vh - 8) {
        const topAbove = Math.round(Number(rect.top) - 6 - contentHeight);
        if (topAbove >= 8) {
          rootEl.style.top = `${topAbove}px`;
          rootEl.style.maxHeight = `${Math.max(60, Math.floor(vh - topAbove - 8))}px`;
        }
      }
    }
  }

  function ensureEl() {
    if (typeof document === 'undefined') return null;
    if (rootEl && document.body.contains(rootEl)) return rootEl;
    rootEl = document.createElement('div');
    rootEl.className = 'fd-root fd-nudge-popover';
    rootEl.setAttribute('role', 'dialog');
    rootEl.setAttribute('aria-label', '故事链阶段推进提醒');
    rootEl.style.display = 'none';
    rootEl.addEventListener('click', (e) => {
      const btn = e.target?.closest?.('[data-fd-nudge-action]');
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      handleAction(btn.getAttribute('data-fd-nudge-action'));
    });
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
      close();
    });
    document.addEventListener('keydown', (e) => {
      if (!isOpen || e.key !== 'Escape') return;
      close();
    });
    const onGeometryChange = () => { if (isOpen) position(); };
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', onGeometryChange);
      window.visualViewport?.addEventListener?.('resize', onGeometryChange);
      window.visualViewport?.addEventListener?.('scroll', onGeometryChange);
    }
    document.addEventListener('scroll', (e) => {
      if (!isOpen) return;
      if (rootEl && e.target && rootEl.contains(e.target)) return;
      position();
    }, true);
  }

  function actionButtonsHtml({ final, interval }) {
    if (final) {
      return `
        <button type="button" class="fd-btn fd-btn-primary fd-nudge-action" data-fd-nudge-action="conclude">🏁 正式落幕</button>
        <button type="button" class="fd-btn fd-btn-ghost fd-nudge-action" data-fd-nudge-action="snooze">⏳ ${interval} 轮后再说</button>`;
    }
    return `
      <button type="button" class="fd-btn fd-btn-primary fd-nudge-action" data-fd-nudge-action="pivot">⚡ 下轮收口</button>
      <button type="button" class="fd-btn fd-nudge-action" data-fd-nudge-action="skip">⏭️ 直接进下节</button>
      <button type="button" class="fd-btn fd-btn-ghost fd-nudge-action" data-fd-nudge-action="snooze">⏳ ${interval} 轮后再说</button>`;
  }

  function render() {
    if (!rootEl || !isOpen) return;
    const arc = currentArc();
    if (!isAvailable(arc)) {
      close();
      return;
    }
    const gs = getGlobalSettings?.() || {};
    const beats = Array.isArray(arc.beats) ? arc.beats : [];
    const total = Math.max(1, beats.length);
    const stage = Math.max(0, Math.min(Number(arc.stageIndex) || 0, total - 1));
    const beat = beats[stage] || {};
    const final = stage >= total - 1;
    const turns = Math.max(0, Math.floor(Number(arc.turnsInBeat) || 0));
    const interval = Math.max(1, normalizeArcRemindInterval(arc.remindInterval, ARC_REMIND_INTERVAL_DEFAULT));
    const beatName = clampText(beat.title || beat.phase || '当前节', 12);
    const title = final
      ? `⏰ 尾声「${escapeHtml(beatName)}」已聊 ${turns} 轮，要正式落幕吗？`
      : `⏰ 第 ${stage + 1}/${total} 节「${escapeHtml(beatName)}」已聊 ${turns} 轮，推进到下一节吗？`;

    rootEl.setAttribute('data-fd-theme', gs.theme || 'native');
    rootEl.setAttribute('data-fd-nudge-turns', String(turns));
    rootEl.setAttribute('data-fd-nudge-final', final ? 'true' : 'false');
    rootEl.innerHTML = `
      <div class="fd-nudge-head">
        <div class="fd-nudge-title">${title}</div>
        <div class="fd-nudge-tools">
          <button type="button" class="fd-link-btn fd-nudge-panel-link" data-fd-nudge-action="panel">面板 ↗</button>
          <button type="button" class="fd-btn fd-btn-ghost fd-icon-btn fd-nudge-close" data-fd-nudge-action="close" aria-label="收起推进提醒">✕</button>
        </div>
      </div>
      <div class="fd-nudge-actions">${actionButtonsHtml({ final, interval })}</div>`;
    rootEl.style.display = 'flex';
    position();
  }

  function open(anchor = null) {
    const arc = currentArc();
    if (!isArcAdvanceRemindDue(arc) || getInFlight?.()) return false;
    if (anchor) anchorEl = anchor;
    if (!resolveAnchor()) return false;
    onBeforeOpen?.();
    ensureEl();
    isOpen = true;
    render();
    if (!isOpen) return false;
    onOverlayVisibilityChanged?.();
    return true;
  }

  function openFromCapsule(anchor = null) {
    const opened = open(anchor || null);
    if (!opened) {
      // 已打开时点击胶囊保持打开；若已关闭则尽量按最新状态重开。
      if (isAvailable()) return open(anchor || null);
    }
    return opened;
  }

  /** 生成开始：只收起浮层，不触碰 activeArc.nextRemindTurn。 */
  function notifyGenerationStarted() {
    if (isOpen) close();
  }

  /** 一轮 AI 回复正常 Commit 后：仍未处理且到点就再次弹出（即使玩家之前无视/点外关闭）。 */
  function notifyTurnCommitted() {
    const arc = currentArc();
    if (!isArcAdvanceRemindDue(arc) || getInFlight?.()) {
      if (isOpen) close();
      return false;
    }
    return open();
  }

  /** 启动 / 切聊 / 读档后，若当前已在提醒态则直接展示。 */
  function notifyReady() {
    const arc = currentArc();
    if (!isArcAdvanceRemindDue(arc) || getInFlight?.()) {
      if (isOpen) close();
      return false;
    }
    return isOpen ? (render(), true) : open();
  }

  /** 任意 UI 刷新：只同步已打开浮层；不主动打开（自动弹出由 commit / ready / 胶囊点击驱动）。 */
  function refresh() {
    if (!isOpen) return;
    const arc = currentArc();
    if (!isArcAdvanceRemindDue(arc) || getInFlight?.()) {
      close();
      return;
    }
    if (!resolveAnchor()) {
      close();
      return;
    }
    render();
  }

  function handleAction(action) {
    if (action === 'close') {
      close();
      return;
    }
    if (action === 'panel') {
      const anchor = anchorEl || resolveAnchor();
      close();
      onOpenPanel?.(anchor);
      return;
    }
    if (getInFlight?.()) {
      close();
      return;
    }
    const cs = getChatState?.() || {};
    const arc = cs.activeArc;
    if (!arc) {
      close();
      return;
    }
    const gs = getGlobalSettings?.() || {};
    const lexicon = getRuntimeData?.()?.storyLexicon || null;
    const dailyIsPureSolo = isPureSoloFor(gs, cs);
    const beats = Array.isArray(arc.beats) ? arc.beats : [];
    const lastStage = Math.max(0, beats.length - 1);
    const stage = Math.max(0, Math.min(Number(arc.stageIndex) || 0, lastStage));

    if (action === 'pivot') {
      if (stage >= lastStage) return;
      armPivotNextTurn(arc, true, lexicon, { dailyIsPureSolo });
      close();
      saveChatState(host);
      showToastMessage(`⏳ 已挂起：下轮落子后自动进入第 ${stage + 2} 节`);
      onStateChanged?.();
      return;
    }
    if (action === 'skip') {
      if (stage >= lastStage) return;
      skipToNextBeat(arc, lexicon, { dailyIsPureSolo });
      close();
      saveChatState(host);
      onStateChanged?.();
      return;
    }
    if (action === 'conclude') {
      concludeArc(cs, lexicon);
      close();
      saveChatState(host);
      onStateChanged?.();
      return;
    }
    if (action === 'snooze') {
      snoozeArcAdvanceReminder(arc);
      close();
      saveChatState(host);
      onStateChanged?.();
    }
  }

  return {
    open,
    openFromCapsule,
    notifyGenerationStarted,
    notifyTurnCommitted,
    notifyReady,
    refresh,
    close,
    isOpen: () => isOpen,
  };
}
