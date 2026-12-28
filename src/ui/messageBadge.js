import { readFloorSnapshot, saveChatState, saveGlobalSettings } from '../storage.js';
import { stageSwipeReroll } from '../diceEngine.js';
import { escapeHtml, findChatMessageById, findLatestChatMessage, registerEscapeLayer } from './dom.js';
import { APP_DISPLAY_NAME, DAILY_TRACK_BY_KEY } from '../constants.js';

/**
 * 把骰点值安全地放进 innerHTML：合法数值统一 Number() 规范化，
 * 非有限值保留原文案但完整转义，避免字符串被当作 HTML/属性注入。
 */
export function formatRollForHtml(value) {
  if (value === null || value === undefined || value === '') return '';
  const numeric = Number(value);
  return escapeHtml(Number.isFinite(numeric) ? numeric : value);
}

let singletonPopover = null;
let popoverAnchorEl = null;
let outsideClickBound = false;
let undoTimers = new Map();
let escapeSub = null;

function getHeaderTarget(mesEl, positionMode) {
  if (!mesEl) return null;
  if (positionMode === 'footer') {
    return mesEl.querySelector('.mes_block') || mesEl;
  }
  return (
    mesEl.querySelector('.mes_block .ch_name .flex1') ||
    mesEl.querySelector('.mes_block .ch_name') ||
    mesEl.querySelector('.mes_block .mes_header') ||
    mesEl.querySelector('.mes_block .mes_text') ||
    null
  );
}

function closePopover() {
  if (singletonPopover && singletonPopover.style.display !== 'none') {
    clearAllUndoTimers({ commitPending: true });
    singletonPopover.style.display = 'none';
  }
  escapeSub?.();
  escapeSub = null;
}

function armPopoverEscape() {
  escapeSub?.();
  escapeSub = registerEscapeLayer('fate-popover', closePopover);
}

/**
 * 立即清理所有「本档屏蔽」撤销定时器。
 * commitPending = true 时保留已生效的屏蔽（并同步按钮终态）；false 时回滚未确认的屏蔽。
 */
export function clearAllUndoTimers({ commitPending = true } = {}) {
  for (const [id, entry] of undoTimers) {
    clearTimeout(entry.timer);
    if (!commitPending && entry.chatState && entry.host) {
      entry.chatState.blockedCardsChat = (entry.chatState.blockedCardsChat || []).filter((x) => x !== id);
      saveChatState(entry.host);
    }
    if (entry.btn?.isConnected) {
      entry.btn.removeAttribute('data-fd-pending-undo');
      entry.btn.textContent = commitPending ? '✓ 已在本档屏蔽' : '🚫 本档屏蔽';
      entry.btn.disabled = Boolean(commitPending);
    }
  }
  undoTimers.clear();
}

function positionPopover(pop, anchorEl) {
  if (!pop || !anchorEl) return;
  const rect = anchorEl.getBoundingClientRect();
  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  const vh = Math.max(200, Number(vv?.height) || window.innerHeight || document.documentElement.clientHeight || 768);
  const vw = Math.max(240, Number(vv?.width) || window.innerWidth || document.documentElement.clientWidth || 1024);
  const margin = 8;

  // 只使用 top/left 定位：ST 的 html 在移动端高度为 0，绝不能依赖 bottom/inset。
  pop.style.maxHeight = 'none';
  pop.style.bottom = 'auto';
  pop.style.right = 'auto';
  const probeRect = pop.getBoundingClientRect();
  const measuredH = probeRect.height || 0;
  const measuredW = probeRect.width || 280;

  const spaceBelow = vh - rect.bottom - margin;
  const spaceAbove = rect.top - margin;
  const openBelow = rect.top < vh * 0.55 && (spaceBelow >= Math.min(measuredH, 180) || spaceBelow >= spaceAbove);

  let maxHeight;
  let top;
  if (openBelow) {
    maxHeight = Math.max(180, spaceBelow);
    top = rect.bottom + 6;
  } else {
    maxHeight = Math.max(180, spaceAbove);
    top = rect.top - Math.min(measuredH || maxHeight, maxHeight) - 6;
  }

  const effectiveH = Math.min(measuredH || maxHeight, maxHeight);
  top = Math.max(margin, Math.min(top, vh - effectiveH - margin));
  pop.style.maxHeight = `${Math.round(maxHeight)}px`;
  pop.style.top = `${Math.round(top)}px`;

  const left = Math.min(Math.max(margin, rect.left), Math.max(margin, vw - measuredW - margin));
  pop.style.left = `${Math.round(left)}px`;
  pop.style.overflowY = 'auto';
}

function ensureSingletonPopover() {
  if (typeof document === 'undefined') return null;
  if (singletonPopover && document.body.contains(singletonPopover)) return singletonPopover;

  singletonPopover = document.createElement('div');
  singletonPopover.className = 'fd-l2-popover fd-portal-root';
  singletonPopover.style.display = 'none';
  singletonPopover.setAttribute('data-fd-theme', document.documentElement.getAttribute('data-fd-theme') || 'native');
  document.body.appendChild(singletonPopover);

  if (!outsideClickBound) {
    outsideClickBound = true;
    // 延迟到下一轮事件循环再挂载：打开弹层的那一次 click 不会再被当成「外部点击」。
    setTimeout(() => {
      document.addEventListener('click', (e) => {
        if (!singletonPopover || singletonPopover.style.display === 'none') return;
        // 弹层内按钮常触发 innerHTML 重渲染：事件冒泡到此节点时原 target 已脱链，
        // 必须忽略脱链 target，否则会把刚重新打开的弹层立刻关掉。
        if (!e.target || !e.target.isConnected) return;
        if (singletonPopover.contains(e.target)) return;
        if (popoverAnchorEl && (e.target === popoverAnchorEl || popoverAnchorEl.contains?.(e.target))) return;
        if (e.target.closest?.('.fd-l2-badge')) return;
        if (e.target.closest?.('.fd-mes-controls')) return;
        if (e.target.closest?.('.fd-empty-entry')) return;
        closePopover();
      });
    }, 0);
  }

  return singletonPopover;
}

export function openFatePopover({ anchorEl, title, bodyHtml = '', actionsHtml = '', onMount }) {
  const pop = ensureSingletonPopover();
  if (!pop) return null;
  popoverAnchorEl = anchorEl || null;

  pop.setAttribute('data-fd-theme', document.documentElement.getAttribute('data-fd-theme') || 'native');
  pop.innerHTML = `
    <div class="fd-l2-pop-head">
      <span>${escapeHtml(title || '命运微导')}</span>
      <button type="button" class="fd-btn fd-btn-ghost fd-icon-btn" data-fd-pop-close="1" title="关闭">✕</button>
    </div>
    <div class="fd-l2-pop-body">${bodyHtml}</div>
    ${actionsHtml ? `<div class="fd-l2-pop-actions">${actionsHtml}</div>` : ''}
  `;
  pop.style.display = 'flex';
  armPopoverEscape();
  positionPopover(pop, anchorEl);
  pop.querySelector('[data-fd-pop-close]')?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    closePopover();
  });
  onMount?.(pop, { close: closePopover });
  return pop;
}

function openPopoverForSnapshot({ anchorEl, snapshot, host, globalSettings, chatState, onRefresh }) {
  const pop = ensureSingletonPopover();
  if (!pop || !snapshot) return;

  pop.setAttribute('data-fd-theme', document.documentElement.getAttribute('data-fd-theme') || 'native');
  const cardId = snapshot.cardId || '';
  const hasCardId = Boolean(cardId && !cardId.startsWith('arc:') && !cardId.startsWith('dice:'));
  const diceDetail = (snapshot.diceFull && typeof snapshot.diceFull === 'object')
    ? snapshot.diceFull
    : (snapshot.dice && typeof snapshot.dice === 'object' ? snapshot.dice : null);
  const diceStealth = (snapshot.diceVisibility || diceDetail?.visibility) === 'stealth';
  const rollInfo = snapshot.roll != null
    ? (diceStealth
      ? `<div><strong>命运判定：</strong>🙈 无感盲掷（点「重roll点数」可重新暗掷）</div>`
      : `<div><strong>命运判定：</strong><span class="fd-num">${formatRollForHtml(snapshot.roll)}/100</span> · ${escapeHtml(snapshot.tierShort || snapshot.tier || '')}${diceDetail?.anomaly ? ' ✨异变' : (snapshot.anomaly ? ' ✨异变' : '')}</div>
        ${snapshot.tier ? `<div class="fd-muted-note">档位：${escapeHtml(snapshot.tier)}</div>` : ''}
        ${diceDetail?.directive ? `<div class="fd-muted-note">档位指令：${escapeHtml(diceDetail.directive)}</div>` : ''}
        ${diceDetail?.anomaly ? `<div class="fd-muted-note">异变词：${escapeHtml(diceDetail.anomaly)}</div>` : ''}`)
    : '';
  const eventDiceDetail = (snapshot.eventDiceFull && typeof snapshot.eventDiceFull === 'object')
    ? snapshot.eventDiceFull
    : (snapshot.eventDice && typeof snapshot.eventDice === 'object' ? snapshot.eventDice : null);
  const eventStealth = (snapshot.eventDiceVisibility || eventDiceDetail?.visibility) === 'stealth';
  const eventRollInfo = snapshot.eventRoll != null
    ? (eventStealth
      ? '<div><strong>客观局势：</strong>🙈 无感盲掷</div>'
      : `<div><strong>客观局势：</strong><span class="fd-num">${formatRollForHtml(snapshot.eventRoll)}/100</span> · ${escapeHtml(snapshot.eventTierShort || snapshot.eventTier || '')}${eventDiceDetail?.anomaly || snapshot.eventAnomaly ? ' ✨异变' : ''}</div>
        ${snapshot.eventTier ? `<div class="fd-muted-note">档位：${escapeHtml(snapshot.eventTier)}</div>` : ''}
        ${eventDiceDetail?.directive ? `<div class="fd-muted-note">局势指令：${escapeHtml(eventDiceDetail.directive)}</div>` : ''}`)
    : '';
  const arcInfo = snapshot.arcStep
    ? `<div><strong>故事链节点：</strong>${escapeHtml(snapshot.arcStep)}</div>`
    : '';
  const dailyTrackNames = (Array.isArray(snapshot.dailyTracks) ? snapshot.dailyTracks : [])
    .map((track) => DAILY_TRACK_BY_KEY[track]?.name || track);
  const dailyInfo = dailyTrackNames.length > 1
    ? `<div><strong>日常叠加（${dailyTrackNames.length} 项）：</strong>${escapeHtml(dailyTrackNames.join(' · '))}</div>`
    : '';

  pop.innerHTML = `
    <div class="fd-l2-pop-head">
      <span>🎭 ${escapeHtml(snapshot.title || '命运微导')}</span>
      <button type="button" class="fd-btn fd-btn-ghost fd-icon-btn" data-fd-pop-close="1" title="关闭">✕</button>
    </div>
    <div class="fd-l2-pop-body">
      ${snapshot.mode === 'dice' ? '<div class="fd-muted-note">🎲 独立掷骰（随消息尾部附着，不受总开关/故事链影响）</div>' : ''}
      ${snapshot.focus ? `<div><strong>引力维度：</strong>${escapeHtml(snapshot.focus)}</div>` : ''}
      ${snapshot.deck ? `<div><strong>来源：</strong>${escapeHtml(snapshot.deck)}</div>` : ''}
      ${dailyInfo}
      ${arcInfo}
      ${rollInfo}
      ${eventRollInfo}
      ${snapshot.brief ? `<div style="margin-top:4px;color:var(--fd-text-muted);">${escapeHtml(snapshot.brief)}</div>` : ''}
      <div class="fd-muted-note" id="fd-pop-dice-reroll-status"></div>
    </div>
    <div class="fd-l2-pop-actions">
      ${snapshot.roll != null ? `<button type="button" class="fd-btn fd-mini-chip" data-fd-pop-reroll-dice="1">🔄 重抽本轮骰点</button>` : ''}
      ${hasCardId ? `<button type="button" class="fd-btn fd-mini-chip" data-fd-pop-like="${escapeHtml(cardId)}">💗 多来点</button>` : ''}
      ${hasCardId ? `<button type="button" class="fd-btn fd-mini-chip" data-fd-pop-block-chat="${escapeHtml(cardId)}">🚫 本档屏蔽</button>` : ''}
      ${hasCardId ? `<button type="button" class="fd-btn fd-mini-chip" data-fd-pop-block-perm="${escapeHtml(cardId)}">⛔ 永久屏蔽</button>` : ''}
    </div>
  `;

  pop.style.display = 'flex';
  armPopoverEscape();
  positionPopover(pop, anchorEl);

  pop.querySelector('[data-fd-pop-close]')?.addEventListener('click', () => closePopover());

  pop.querySelector('[data-fd-pop-reroll-dice]')?.addEventListener('click', async () => {
    const statusEl = pop.querySelector('#fd-pop-dice-reroll-status');
    try {
      const staged = await stageSwipeReroll({ chatState, globalSettings });
      if (!staged) {
        if (statusEl) statusEl.textContent = '本轮没有可重roll的命运骰。';
        return;
      }
      saveChatState(host);
      const stealth = staged.visibility === 'stealth';
      if (statusEl) {
        // 玩家主动重抽的点数对玩家可见（主动可掌控）；暗骰仍保持无感。
        statusEl.textContent = stealth
          ? '已挂起重抽（无感态隐藏点数），点酒馆重生成即可生效。'
          : `已挂起重抽：${staged.roll} ${staged.tierShort || staged.tierLabel || ''}，点酒馆重生成即可生效。`;
      }
      onRefresh?.();
    } catch (err) {
      if (statusEl) statusEl.textContent = `重roll失败：${err.message || err}`;
    }
  });

  pop.querySelector('[data-fd-pop-like]')?.addEventListener('click', (e) => {
    const id = e.currentTarget.getAttribute('data-fd-pop-like');
    if (!id) return;
    chatState.likedCards = chatState.likedCards || {};
    chatState.likedCards[id] = 1.6;
    saveChatState(host, chatState);
    e.currentTarget.textContent = '💗 已加权 ×1.6';
    onRefresh?.();
  });

  pop.querySelector('[data-fd-pop-block-chat]')?.addEventListener('click', (e) => {
    const btn = e.currentTarget;
    const id = btn.getAttribute('data-fd-pop-block-chat');
    if (!id) return;

    if (btn.getAttribute('data-fd-pending-undo') === '1') {
      const pendingUndo = undoTimers.get(id);
      if (pendingUndo) clearTimeout(pendingUndo.timer);
      undoTimers.delete(id);
      chatState.blockedCardsChat = (chatState.blockedCardsChat || []).filter((x) => x !== id);
      saveChatState(host);
      btn.removeAttribute('data-fd-pending-undo');
      btn.textContent = '🚫 本档屏蔽';
      onRefresh?.();
      return;
    }

    if (!Array.isArray(chatState.blockedCardsChat)) chatState.blockedCardsChat = [];
    if (!chatState.blockedCardsChat.includes(id)) chatState.blockedCardsChat.push(id);
    saveChatState(host);
    btn.setAttribute('data-fd-pending-undo', '1');
    btn.textContent = '已屏蔽 · 撤销';
    onRefresh?.();

    const t = setTimeout(() => {
      undoTimers.delete(id);
      if (btn && btn.isConnected) {
        btn.removeAttribute('data-fd-pending-undo');
        btn.textContent = '✓ 已在本档屏蔽';
        btn.disabled = true;
      }
    }, 4000);
    undoTimers.set(id, { timer: t, btn, host, chatState });
  });

  pop.querySelector('[data-fd-pop-block-perm]')?.addEventListener('click', (e) => {
    const id = e.currentTarget.getAttribute('data-fd-pop-block-perm');
    if (!id) return;
    if (!Array.isArray(globalSettings.blockedCardsGlobal)) globalSettings.blockedCardsGlobal = [];
    if (!globalSettings.blockedCardsGlobal.includes(id)) globalSettings.blockedCardsGlobal.push(id);
    saveGlobalSettings(host);
    e.currentTarget.textContent = '⛔ 已永久屏蔽';
    e.currentTarget.disabled = true;
    onRefresh?.();
  });
}

export function getLatestMessageId() {
  return findLatestChatMessage()?.id ?? -1;
}

export function renderBadgeForMessageId(msgId, { host, globalSettings, chatState, onRefresh }) {
  if (typeof document === 'undefined') return;
  const numericId = Number(msgId);
  if (!Number.isInteger(numericId) || numericId < 0) return;
  // 只认 #chat 内真实消息：绝不命中 #message_template 的隐藏克隆。
  const mesEl = findChatMessageById(numericId);
  if (!mesEl) return;

  // 最新一楼由 statusBadge 挂载交互控制条，不再显示旧静态 L2 角标。
  const latestId = getLatestMessageId();
  if (numericId === latestId && globalSettings.showInputTopbar !== false) {
    mesEl.querySelector('.fd-l2-badge')?.remove();
    return;
  }

  const ctx = host?.getContext?.() || {};
  const chat = ctx.chat || [];
  const msg = chat[numericId];

  const existing = mesEl.querySelector('.fd-l2-badge');
  const posMode = globalSettings.l2Position || 'header';
  const snap = readFloorSnapshot(msg);

  if (!snap || posMode === 'silent') {
    existing?.remove();
    return;
  }

  const target = getHeaderTarget(mesEl, posMode);
  if (!target) return;

  if (existing) existing.remove();

  const badge = document.createElement('span');
  badge.className = `fd-l2-badge${posMode === 'dot' ? ' fd-l2-dot' : ''}`;
  badge.setAttribute('data-fd-theme', document.documentElement.getAttribute('data-fd-theme') || 'native');

  const diceStealth = (snap.diceVisibility || snap.dice?.visibility) === 'stealth';
  const eventDiceStealth = (snap.eventDiceVisibility || snap.eventDice?.visibility) === 'stealth';
  if (posMode === 'dot') {
    badge.title = `${APP_DISPLAY_NAME} 触发详情（点击查看）`;
  } else if (chatState.blindMode || diceStealth || eventDiceStealth) {
    badge.textContent = snap.roll != null || snap.eventRoll != null ? '🎲' : '🎭 盲盒';
    badge.title = diceStealth || eventDiceStealth ? '无感盲掷（点击查看/重roll）' : '盲抽模式已开启（点击揭晓详情）';
    if (diceStealth || eventDiceStealth) badge.style.opacity = '0.55';
  } else {
    if (snap.roll != null) {
      badge.textContent = snap.tierShort ? `${snap.roll}·${snap.tierShort}` : `${snap.roll}`;
      badge.style.color = snap.dice?.color || '';
      badge.title = `命运 ${snap.roll}/100 · ${snap.tier || ''}（点击查看详情/重roll）`;
    } else if (snap.eventRoll != null) {
      badge.textContent = snap.eventTierShort ? `🌍 ${snap.eventRoll}·${snap.eventTierShort}` : `🌍 ${snap.eventRoll}`;
      badge.style.color = snap.eventDice?.color || '';
      badge.title = `客观局势 ${snap.eventRoll}/100 · ${snap.eventTier || ''}（点击查看详情）`;
    } else {
      const pieces = [];
      if (snap.arcStep) pieces.push(snap.arcStep);
      if (snap.title) pieces.push(snap.title);
      const extra = Array.isArray(snap.dailyTracks) ? Math.max(0, snap.dailyTracks.length - 1) : 0;
      badge.textContent = `${pieces.join(' · ') || '命运'}${extra > 0 ? ` +${extra}` : ''}`;
      badge.title = `点击查看本轮 ${APP_DISPLAY_NAME} 详情`;
    }
  }

  badge.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    openPopoverForSnapshot({
      anchorEl: badge,
      snapshot: snap,
      host,
      globalSettings,
      chatState,
      onRefresh,
    });
  });

  if (target.classList?.contains('mes_text')) {
    target.insertAdjacentElement('beforebegin', badge);
  } else {
    target.appendChild(badge);
  }
}

export function renderAllMessageBadges({ host, globalSettings, chatState, onRefresh }) {
  if (typeof document === 'undefined') return;
  // 隐藏模板永远不该有角标；先清掉历史残留，再只遍历 #chat 内有效楼层。
  const template = typeof document.getElementById === 'function'
    ? document.getElementById('message_template')
    : document.querySelector('#message_template');
  template?.querySelectorAll?.('.fd-l2-badge')?.forEach?.((node) => node.remove());

  const chatEl = typeof document.getElementById === 'function'
    ? document.getElementById('chat')
    : document.querySelector('#chat');
  const nodes = (chatEl || document).querySelectorAll('.mes[mesid]');
  for (const el of nodes) {
    if (el.closest?.('#message_template')) continue;
    const raw = el.getAttribute('mesid');
    const trimmed = raw === null || raw === undefined ? '' : String(raw).trim();
    if (trimmed === '' || !/^\d+$/.test(trimmed)) continue;
    const id = Number(trimmed);
    if (!Number.isInteger(id) || id < 0) continue;
    renderBadgeForMessageId(id, { host, globalSettings, chatState, onRefresh });
  }
}

export function closeMessageBadgePopover() {
  closePopover();
}
