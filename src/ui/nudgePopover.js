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
import { computeNudgeGeometry } from './popoverGeometry.js';

export { computeNudgeGeometry };

function clampText(value, max) {
  const chars = Array.from(String(value ?? '').replace(/\s+/g, ' ').trim());
  if (chars.length <= max) return chars.join('');
  return `${chars.slice(0, Math.max(1, max - 1)).join('')}…`;
}

function isPureSoloFor(globalSettings, chatState, runtimeData = null) {
  try {
    return resolveDomainContext(globalSettings || {}, chatState || {}, runtimeData)?.isPureSolo === true;
  } catch {
    return false;
  }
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

  let docClickHandler = null;
  let docKeyHandler = null;
  let docScrollHandler = null;
  let geoChangeHandler = null;

  function close() {
    isOpen = false;
    if (rootEl) {
      rootEl.style.display = 'none';
      rootEl.innerHTML = '';
    }
    anchorEl = null;
    unbindDocumentListeners();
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
    // 先按目标宽度铺开并测自然高度，再让共享几何决定贴锚点下方还是自动上翻。
    const width = computeNudgeGeometry({ vw, vh }).width;
    rootEl.style.visibility = 'hidden';
    rootEl.style.width = `${width}px`;
    rootEl.style.maxHeight = 'none';
    const measuredRect = typeof rootEl.getBoundingClientRect === 'function'
      ? rootEl.getBoundingClientRect()
      : null;
    const measured = Math.max(Number(rootEl.scrollHeight) || 0, Number(measuredRect?.height) || 0);
    const popoverHeight = measured > 0 ? Math.ceil(measured) : 150;
    const geo = computeNudgeGeometry({ anchorRect: rect, vw, vh, popoverHeight });
    rootEl.style.width = `${geo.width}px`;
    rootEl.style.maxHeight = `${geo.maxHeight}px`;
    rootEl.style.left = `${geo.left}px`;
    rootEl.style.top = `${geo.top}px`;
    rootEl.style.visibility = 'visible';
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
    docClickHandler = (e) => {
      if (!isOpen || !rootEl) return;
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      if (path.includes(rootEl)) return;
      if (anchorEl && path.includes(anchorEl)) return;
      close();
    };
    docKeyHandler = (e) => {
      if (!isOpen || e.key !== 'Escape') return;
      close();
    };
    geoChangeHandler = () => { if (isOpen) position(); };
    docScrollHandler = (e) => {
      if (!isOpen) return;
      if (rootEl && e.target && rootEl.contains(e.target)) return;
      position();
    };
    document.addEventListener('click', docClickHandler);
    document.addEventListener('keydown', docKeyHandler);
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', geoChangeHandler);
      window.visualViewport?.addEventListener?.('resize', geoChangeHandler);
      window.visualViewport?.addEventListener?.('scroll', geoChangeHandler);
    }
    document.addEventListener('scroll', docScrollHandler, true);
  }

  function unbindDocumentListeners() {
    if (!docListenersBound || typeof document === 'undefined') return;
    docListenersBound = false;
    if (docClickHandler) document.removeEventListener('click', docClickHandler);
    if (docKeyHandler) document.removeEventListener('keydown', docKeyHandler);
    if (docScrollHandler) document.removeEventListener('scroll', docScrollHandler, true);
    if (geoChangeHandler && typeof window !== 'undefined') {
      window.removeEventListener?.('resize', geoChangeHandler);
      window.visualViewport?.removeEventListener?.('resize', geoChangeHandler);
      window.visualViewport?.removeEventListener?.('scroll', geoChangeHandler);
    }
    docClickHandler = null;
    docKeyHandler = null;
    docScrollHandler = null;
    geoChangeHandler = null;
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
    bindDocumentListeners();
    isOpen = true;
    render();
    if (!isOpen) return false;
    onOverlayVisibilityChanged?.();
    return true;
  }

  function openFromCapsule(anchor = null) {
    if (isOpen) {
      render();
      return true;
    }
    return open(anchor || null);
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
    const dailyIsPureSolo = isPureSoloFor(gs, cs, getRuntimeData?.());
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
