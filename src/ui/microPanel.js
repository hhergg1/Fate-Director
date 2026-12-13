import { DEFAULT_SAFE_RANDOM_POOL, MODULE_ORDER } from '../constants.js';
import { saveChatState, saveGlobalSettings } from '../storage.js';
import { getEphemeralState, setEphemeralState } from '../core/store.js';
import {
  getDiceSettings,
  listDiceScales,
  resolveDiceScaleId,
} from '../diceEngine.js';
import {
  advanceArcNode,
  cancelActiveArc,
  createStoryArc,
  extendNodeTurns,
  fadeOutArc,
  reweaveCurrentAct,
} from '../storyArcEngine.js';
import { escapeHtml, withButtonLock } from './dom.js';

export function createMicroPanel({
  host,
  lifecycle,
  getProbe,
  getGlobalSettings,
  getChatState,
  getRuntimeData,
  onStateChanged,
  onOpenWorkbench,
  onOpenArcReview,
}) {
  let panelEl = null;
  let isOpen = false;
  let snoozeMenuOpen = false;
  let showRawReport = false;
  let showPayloadTail = false;
  let showStagedRaw = false;
  let launcherOpen = false;
  let launcherDeepOpen = false;
  let launcherPitch = '';
  let launcherOpenReview = true;
  let launcherModules = [];
  let launcherContextTurns = null;
  let launcherCustomTurns = 12;
  let cancelArcConfirm = false;
  let swipeTipText = '';
  let xrayOpen = false;
  let lastAnchorEl = null;
  let documentListenersBound = false;
  let progressTimer = null;
  let panelResizeObserver = null;
  let windowResizeHandler = null;

  function clearProgressTimer() {
    if (progressTimer) {
      clearInterval(progressTimer);
      progressTimer = null;
    }
  }

  function detachPositionObservers() {
    if (panelResizeObserver) {
      panelResizeObserver.disconnect();
      panelResizeObserver = null;
    }
    if (windowResizeHandler) {
      window.removeEventListener('resize', windowResizeHandler);
      windowResizeHandler = null;
    }
  }

  function close() {
    isOpen = false;
    snoozeMenuOpen = false;
    cancelArcConfirm = false;
    clearProgressTimer();
    detachPositionObservers();
    if (panelEl) panelEl.style.display = 'none';
  }

  function requestReposition() {
    if (!isOpen || !panelEl) return;
    const run = () => {
      if (isOpen && panelEl) positionPanel(lastAnchorEl);
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else run();
  }

  function attachPositionObservers() {
    if (panelEl && typeof ResizeObserver !== 'undefined' && !panelResizeObserver) {
      panelResizeObserver = new ResizeObserver(() => requestReposition());
      panelResizeObserver.observe(panelEl);
    }
    if (typeof window !== 'undefined' && !windowResizeHandler) {
      windowResizeHandler = () => requestReposition();
      window.addEventListener('resize', windowResizeHandler);
    }
  }

  /**
   * L1 微面板定位：只基于 top 计算，绝不写 bottom。
   *
   * SillyTavern 的 html 带 transform/perspective（成为 position:fixed 的包含块），
   * 移动端/窄屏下 body 又是 position:fixed，导致 html 高度塌缩为 0；
   * 此时任何依赖 bottom 的定位都会把面板算到负坐标、飞出视口。
   * 这里统一用视口高度（优先 visualViewport）与锚点矩形计算 top 并双向钳制。
   */
  function positionPanel(anchorEl) {
    if (!panelEl) return;
    const fallbackAnchor = document.querySelector('#send_form');
    const anchor = (anchorEl && anchorEl.isConnected !== false)
      ? anchorEl
      : (lastAnchorEl && lastAnchorEl.isConnected !== false ? lastAnchorEl : fallbackAnchor);

    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    const vw = Math.max(240, Number(vv?.width) || window.innerWidth || document.documentElement.clientWidth || 1024);
    const vh = Math.max(240, Number(vv?.height) || window.innerHeight || document.documentElement.clientHeight || 768);
    const margin = 8;

    panelEl.style.visibility = 'hidden';
    panelEl.style.display = 'flex';
    panelEl.style.top = 'auto';
    panelEl.style.bottom = 'auto';
    panelEl.style.maxHeight = 'none';
    const panelRect = panelEl.getBoundingClientRect();
    const panelWidth = panelRect.width || 344;
    const measuredH = panelRect.height || 0;

    const anchorRect = anchor && typeof anchor.getBoundingClientRect === 'function'
      ? anchor.getBoundingClientRect()
      : null;
    const anchorUsable = Boolean(anchorRect && (anchorRect.width > 0 || anchorRect.height > 0));

    let top;
    let maxH;
    if (!anchorUsable) {
      // 锚点不可用：水平居中、垂直靠下的可见位置。
      maxH = Math.max(220, vh - 16);
      const effH = Math.min(measuredH || maxH, maxH);
      top = Math.max(margin, vh - effH - 16);
      panelEl.style.left = `${Math.round(Math.max(margin, (vw - panelWidth) / 2))}px`;
    } else if (anchorRect.top < vh * 0.55) {
      // 锚点在视口上半区：向下展开。
      maxH = Math.max(220, vh - anchorRect.bottom - 16);
      const effH = Math.min(measuredH || maxH, maxH);
      top = Math.min(vh - effH - margin, anchorRect.bottom + 6);
    } else {
      // 锚点在视口下半区：向上展开（仍然只用 top，不用 bottom）。
      maxH = Math.max(220, anchorRect.top - 16);
      const effH = Math.min(measuredH || maxH, maxH);
      top = anchorRect.top - effH - 6;
    }

    const effH = Math.min(measuredH || maxH, maxH);
    top = Math.max(margin, Math.min(top, vh - effH - margin));
    panelEl.style.top = `${Math.round(top)}px`;
    panelEl.style.bottom = 'auto';
    panelEl.style.maxHeight = `${Math.round(Math.min(maxH, vh - 16))}px`;

    if (anchorUsable) {
      const left = Math.min(Math.max(margin, anchorRect.left), Math.max(margin, vw - panelWidth - margin));
      panelEl.style.left = `${Math.round(left)}px`;
    }
    panelEl.style.visibility = 'visible';
  }

  function ensureEl() {
    if (typeof document === 'undefined') return null;
    if (panelEl && document.body.contains(panelEl)) return panelEl;
    if (panelEl) detachPositionObservers();

    panelEl = document.createElement('div');
    panelEl.className = 'fd-root fd-l1-panel fd-portal-root';
    panelEl.style.display = 'none';
    document.body.appendChild(panelEl);

    // 延迟到下一轮事件循环再挂载外部点击监听：打开面板的那一次 click 不会再把它同帧关掉。
    if (!documentListenersBound) {
      documentListenersBound = true;
      setTimeout(() => {
        document.addEventListener('click', (e) => {
          if (!isOpen || !panelEl) return;
          // 按钮点击常触发重渲染（innerHTML 替换），冒泡到 document 时原 target 已脱链。
          // 必须先用事件派发时固化的 composedPath 判定，再对脱链 target 做保护。
          const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
          if (path.includes(panelEl) || (lastAnchorEl && path.includes(lastAnchorEl))) return;
          if (!e.target || !e.target.isConnected) return;
          if (panelEl.contains(e.target)) return;
          if (lastAnchorEl && (lastAnchorEl === e.target || lastAnchorEl.contains(e.target))) return;
          if (e.target.closest?.('.fd-l0-wrap')) return;
          if (e.target.closest?.('.fd-mes-controls')) return;
          if (e.target.closest?.('.fd-l2-popover')) return;
          if (e.target.closest?.('.fd-empty-entry')) return;
          close();
        });

        document.addEventListener('keydown', (e) => {
          if (e.key === 'Escape' && isOpen) close();
        });
      }, 0);
    }

    return panelEl;
  }

  // ---------- 输入焦点保护：重渲染后无感恢复输入值与光标 ----------
  const FOCUSABLE_INPUT_TYPES = new Set(['text', 'search', 'textarea', 'password', 'url', 'tel', 'number']);

  function captureFocusState() {
    if (typeof document === 'undefined' || !panelEl) return null;
    const active = document.activeElement;
    if (!active || !active.id || !panelEl.contains(active)) return null;
    const state = {
      id: active.id,
      value: 'value' in active ? active.value : undefined,
      start: typeof active.selectionStart === 'number' ? active.selectionStart : null,
      end: typeof active.selectionEnd === 'number' ? active.selectionEnd : null,
    };
    return state;
  }

  function restoreFocusState(state) {
    if (!state || !panelEl) return;
    const next = panelEl.querySelector(`#${state.id}`);
    if (!next) return;
    if (state.value !== undefined && 'value' in next && next.value !== state.value) next.value = state.value;
    next.focus?.({ preventScroll: true });
    const type = next.type || (next.tagName === 'TEXTAREA' ? 'textarea' : 'text');
    if (state.start != null && FOCUSABLE_INPUT_TYPES.has(type) && typeof next.setSelectionRange === 'function') {
      next.setSelectionRange(state.start, state.end);
    }
  }

  function snapshotSafeHeatFallback(chatState) {
    const b = chatState.blocks || {};
    const hasHeat = b.edge_tease === 'x1' || b.edge_tease === 'x2' || b.nsfw_play === 'x1' || b.nsfw_play === 'x2';
    if (!hasHeat && !chatState.highHeatTurnsLeft) {
      chatState.previousCalmPresetId = chatState.activePresetId || 'daily';
      chatState.previousCalmBlocks = { ...b };
    }
  }

  function activateHeatCooldownIfNeeded(globalSettings, chatState) {
    const b = chatState.blocks || {};
    const hasHeat = b.edge_tease === 'x1' || b.edge_tease === 'x2' || b.nsfw_play === 'x1' || b.nsfw_play === 'x2';
    const revertTurns = globalSettings.highHeatRevertTurns ?? 6;
    if (hasHeat && globalSettings.highHeatAutoRevert !== false && revertTurns > 0 && !chatState.highHeatTurnsLeft) {
      chatState.highHeatTurnsLeft = revertTurns;
    } else if (!hasHeat) {
      chatState.highHeatTurnsLeft = 0;
    }
  }

  function applyPreset(preset) {
    const globalSettings = getGlobalSettings();
    const chatState = getChatState();
    snapshotSafeHeatFallback(chatState);

    for (const m of MODULE_ORDER) {
      chatState.blocks[m.id] = 'off';
    }
    for (const [id, w] of Object.entries(preset.weights || {})) {
      if (w >= 2) chatState.blocks[id] = 'x2';
      else if (w >= 1) chatState.blocks[id] = 'x1';
    }
    chatState.activePresetId = preset.id || preset.name;
    activateHeatCooldownIfNeeded(globalSettings, chatState);
    saveChatState(host);
    onStateChanged?.();
    render();
  }

  function toggleBlock(modId, makeX2 = false) {
    const globalSettings = getGlobalSettings();
    const chatState = getChatState();
    const cur = chatState.blocks[modId] || 'off';
    if (!makeX2) {
      snapshotSafeHeatFallback(chatState);
      chatState.blocks[modId] = cur === 'off' || cur === 'blocked' ? 'x1' : 'off';
    } else if (cur === 'x1' || cur === 'x2') {
      chatState.blocks[modId] = cur === 'x1' ? 'x2' : 'x1';
    }
    chatState.activePresetId = '';
    activateHeatCooldownIfNeeded(globalSettings, chatState);
    saveChatState(host);
    onStateChanged?.();
    render();
  }

  function toggleBlockBlacklist(modId) {
    const chatState = getChatState();
    const cur = chatState.blocks[modId] || 'off';
    chatState.blocks[modId] = cur === 'blocked' ? 'off' : 'blocked';
    chatState.activePresetId = '';
    saveChatState(host);
    onStateChanged?.();
    render();
  }

  async function handleStartArc(turns) {
    if (getEphemeralState('arcCreationStatus')?.active) return;
    const globalSettings = getGlobalSettings();
    const chatState = getChatState();
    const runtimeData = getRuntimeData();

    const pitch = launcherPitch.trim();
    const chosenMods = [...launcherModules];
    const openReviewAfter = launcherOpenReview;
    const ctxTurns = launcherContextTurns ?? globalSettings.arcContextTurns ?? 20;

    launcherOpen = false;
    launcherDeepOpen = false;
    setEphemeralState('arcCreationStatus', {
      active: true,
      phaseText: '🤖 1/2 读上下文诊断选库',
      startedAt: Date.now(),
    });
    onStateChanged?.();
    render();

    clearProgressTimer();
    progressTimer = setInterval(() => {
      if (!getEphemeralState('arcCreationStatus')?.active) {
        clearProgressTimer();
        return;
      }
      onStateChanged?.();
      if (isOpen) render();
    }, 1000);

    try {
      const arc = await createStoryArc({
        chatState,
        globalSettings,
        runtimeData,
        probe: getProbe?.(),
        host,
        totalTurns: turns,
        userPitch: pitch,
        customModuleIds: chosenMods.length ? chosenMods : null,
        contextTurns: ctxTurns,
        spiceMix: globalSettings.arcSpiceMix || 'light',
        onProgress: (p) => {
          setEphemeralState('arcCreationStatus', {
            active: true,
            phaseText: `🤖 ${p.label || '构思中'}`,
            startedAt: getEphemeralState('arcCreationStatus')?.startedAt || Date.now(),
          });
          onStateChanged?.();
          if (isOpen) render();
        },
      });
      chatState.activeArc = arc;
      setEphemeralState('arcCreationStatus', null);
      saveChatState(host);
      clearProgressTimer();
      onStateChanged?.();
      if (openReviewAfter) {
        close();
        onOpenArcReview?.();
      } else if (isOpen) {
        render();
      }
    } catch (err) {
      setEphemeralState('arcCreationStatus', null);
      clearProgressTimer();
      swipeTipText = `起链异常：${err.message || err}`;
      onStateChanged?.();
      if (isOpen) render();
    }
  }

  function render() {
    const el = ensureEl();
    if (!el || !isOpen) return;
    const focusState = captureFocusState();

    const globalSettings = getGlobalSettings();
    const chatState = getChatState();
    const runtimeData = getRuntimeData();
    el.setAttribute('data-fd-theme', globalSettings.theme || 'native');
    el.classList.toggle('fd-expanded-drawer', launcherDeepOpen || showRawReport || showStagedRaw);

    const blocks = chatState.blocks || {};
    const activeEntries = MODULE_ORDER.map((m) => ({
      mod: m,
      weight: blocks[m.id] === 'x2' ? 2 : blocks[m.id] === 'x1' ? 1 : 0,
    })).filter((x) => x.weight > 0);
    const totalWeight = activeEntries.reduce((sum, x) => sum + x.weight, 0);
    const isRandomMode = activeEntries.length === 0;
    const randomPool = new Set(globalSettings.safeRandomPool || DEFAULT_SAFE_RANDOM_POOL);

    const presets = [...(runtimeData?.diceAndPresets?.presets || [])];
    const matchedPreset = presets.find((p) => p.id === chatState.activePresetId || p.name === chatState.activePresetId);

    const statusText = !globalSettings.enabled
      ? '已停用'
      : chatState.snoozeTurns > 0
        ? `休眠中 · 剩${chatState.snoozeTurns}轮`
        : isRandomMode
          ? '全随机池'
          : matchedPreset?.name || `已选 ${activeEntries.length} 项`;

    const presetsHtml = presets
      .map((p) => {
        const active = (p.id && chatState.activePresetId === p.id) || (p.isFullRandom && isRandomMode);
        return `<button type="button" class="fd-preset-chip${active ? ' fd-active' : ''}" data-fd-preset="${escapeHtml(p.id || p.name)}">${escapeHtml(p.icon ? `${p.icon} ${p.name}` : p.name)}</button>`;
      })
      .join('');

    const heatActive = blocks.edge_tease === 'x1' || blocks.edge_tease === 'x2' || blocks.nsfw_play === 'x1' || blocks.nsfw_play === 'x2';
    const heatHtml = heatActive && chatState.highHeatTurnsLeft > 0
      ? `<div class="fd-heat-bar"><span>高热运行中 · 剩 <span class="fd-num">${chatState.highHeatTurnsLeft}</span> 轮回退</span><button type="button" class="fd-btn fd-mini-chip" id="fd_heat_reset_now">🕊️ 一键回日常</button></div>`
      : '';

    const cellsHtml = MODULE_ORDER.map((m) => {
      const state = blocks[m.id] || 'off';
      const inRandom = isRandomMode && randomPool.has(m.id);
      const isActive = state === 'x1' || state === 'x2';
      return `
        <div class="fd-block-cell${inRandom ? ' fd-in-random-pool' : ''}" data-fd-mod="${m.id}" data-fd-state="${state}" style="--fd-block-color:${m.color};" title="${escapeHtml(m.name)}（左键开关 · 右键/长按屏蔽）">
          ${inRandom ? '<span class="fd-random-dot"></span>' : ''}
          <span class="fd-block-name">${escapeHtml(`${m.icon}${m.short}`)}</span>
          ${isActive ? `<button type="button" class="fd-x2-badge${state === 'x2' ? ' fd-is-x2' : ''}" data-fd-x2="${m.id}" title="加倍权重">${state === 'x2' ? '×2' : '×1'}</button>` : ''}
        </div>
      `;
    }).join('');

    const randomBtnCell = `<div class="fd-block-cell" data-fd-all-random="1" data-fd-state="${isRandomMode ? 'x1' : 'off'}" title="清空单选切回全随机"><span class="fd-block-name">🌀 全随机</span></div>`;
    const r18BtnCell = `<div class="fd-block-cell" data-fd-r18-lock="1" data-fd-state="${globalSettings.r18Lock ? 'x1' : 'off'}" title="控制是否锁定成人/亲密内容"><span class="fd-block-name">${globalSettings.r18Lock ? '🔒 R18锁' : '🔓 开放'}</span></div>`;

    const ratioHtml = activeEntries.length > 0
      ? activeEntries.map(({ mod, weight }) => {
          const pct = Math.round((weight / totalWeight) * 100);
          return `<div class="fd-ratio-seg" style="width:${(weight / totalWeight) * 100}%;background:${mod.color};" title="${escapeHtml(mod.name)} ${pct}%"></div>`;
        }).join('')
      : `<div class="fd-ratio-seg" style="width:100%;background:var(--fd-accent);opacity:0.45;" title="安全全随机底池（${randomPool.size} 模块）"></div>`;

    const report = lifecycle.getLastTurnReport();
    const forceNext = lifecycle.getForceNextTrigger();
    const staged = chatState.stagedCue;

    let reportLineHtml = `<span class="fd-report-summary"><span class="fd-report-dot-off">○</span>尚未拦截到发送（发一条消息即生效）</span>`;
    if (report?.status === 'injected') {
      reportLineHtml = `<span class="fd-report-summary" title="${escapeHtml(report.summaryTitle)}"><span class="fd-report-dot-on">●</span>上轮已注入：🃏 ${escapeHtml(report.summaryTitle)}（<span class="fd-num">${report.charCount}</span>字）</span>`;
    } else if (report && report.status !== 'never') {
      reportLineHtml = `<span class="fd-report-summary"><span class="fd-report-dot-off">○</span>上轮未注入（${escapeHtml(report.reasonText)}）</span>`;
    }

    const deliveryHtml = report?.status === 'injected'
      ? report.deliveryCheck?.attached
        ? `<div class="fd-delivery-ok"><span>✅ 实发包已确认附着于最终用户消息尾部</span><button type="button" class="fd-btn fd-mini-chip" id="fd_toggle_tail">${showPayloadTail ? '收起尾部' : '看发包尾部'}</button></div>`
        : `<div class="fd-delivery-warn">⚠️ 未在最终发包中检测到附着（请检查 API 模式或预设钩子顺序）</div>`
      : '';

    const decisionMeta = report?.dailyDecisionMeta;
    const xrayHtml = decisionMeta?.source === 'decision' ? (() => {
      const candidates = Array.isArray(decisionMeta.topCandidates) ? decisionMeta.topCandidates.slice(0, 3) : [];
      const threshold = Number(decisionMeta.threshold) || 0;
      const noise = Number(decisionMeta.noiseScore ?? decisionMeta.sentinel) || 0;
      const bias = Number(decisionMeta.silenceBias) || 0;
      const maxAbs = Math.max(1e-6, ...candidates.map((c) => Math.abs(Number(c.score) || 0)), Math.abs(threshold), Math.abs(noise));
      const row = (label, value, cls) => `
        <div class="fd-xray-row ${cls}">
          <span class="fd-xray-label">${escapeHtml(label)}</span>
          <div class="fd-xray-track"><div class="fd-xray-fill" style="width:${Math.max(2, Math.min(100, (Math.abs(Number(value) || 0) / maxAbs) * 100))}%"></div></div>
          <span class="fd-num">${(Number(value) || 0).toFixed(2)}</span>
        </div>`;
      return `
        <details class="fd-xray" ${xrayOpen ? 'open' : ''}>
          <summary>🔍 决策透视（X-Ray）</summary>
          <div class="fd-xray-body">
            ${candidates.map((c, i) => row(`${i + 1}. ${c.title || c.id || '候选'}${c.moduleName ? ` · ${c.moduleName}` : ''}`, c.score, 'fd-xray-cand')).join('')}
            ${row('静默哨兵线', threshold, 'fd-xray-threshold')}
            ${row('噪音线', noise, 'fd-xray-noise')}
            <div class="fd-xray-bias">
              <span>插嘴积极度</span>
              ${[['-0.15', '积极'], ['0', '均衡'], ['0.15', '克制']].map(([val, label]) => `<button type="button" class="fd-btn fd-mini-chip${Math.abs(bias - Number(val)) < 1e-9 ? ' fd-btn-primary' : ''}" data-fd-silence-bias="${val}">${label}</button>`).join('')}
              <span class="fd-muted-note">负值更积极 · 正值更克制</span>
            </div>
          </div>
        </details>`;
    })() : '';

    const armedRoll = lifecycle.getArmedRoll();
    const diceState = typeof lifecycle.getDiceState === 'function'
      ? lifecycle.getDiceState()
      : { visibility: getDiceSettings(globalSettings).visibilityMode, staged: chatState.stagedRoll || null, effective: armedRoll };
    const activeDice = diceState.staged || diceState.effective || null;
    const activeDiceVisibility = activeDice?.visibility || diceState.visibility || 'visible';
    const activeDiceVisible = Boolean(activeDice && activeDice.roll != null && activeDiceVisibility !== 'stealth');
    const diceScales = listDiceScales(globalSettings, runtimeData);
    const currentScaleId = activeDice?.scaleId || resolveDiceScaleId(chatState, runtimeData, globalSettings);
    const diceMode = activeDice?.mode || 'normal';
    const diceModifier = Number(activeDice?.modifier || 0);
    const diceIntent = activeDice?.intent || '';
    const diceTierColor = activeDice?.tierColor || '#7aa874';
    const diceTierText = activeDice?.tierShort || activeDice?.tierLabel || '判定';
    const diceDirective = activeDice?.directive || '';
    const lastDiceHtml = report?.diceRoll != null
      ? `<span class="fd-report-summary" style="color:${escapeHtml(report.diceTierColor || 'var(--fd-text-muted)')};" title="${escapeHtml(report.diceDirective || '')}">🎲 ${report.diceVisibility === 'stealth' ? '无感盲掷' : `${report.diceRoll}/100 · ${report.diceTierShort || report.diceTier || ''}`}</span>`
      : '';
    const diceConsoleHtml = (activeDice || chatState.diceAutoEveryTurn) ? `
      <div class="fd-dice-console">
        <div class="fd-row" style="gap:6px;">
          <span style="font-weight:600;color:${escapeHtml(diceTierColor)};">
            ${activeDiceVisible ? `🎲 当前点数：${activeDice.roll}/100 · ${escapeHtml(diceTierText)}` : '🎲 无感盲掷待命中 · 发送后自动判定'}
          </span>
          <div style="display:flex;gap:3px;flex-wrap:wrap;">
            <button type="button" class="fd-btn fd-mini-chip${chatState.diceAutoEveryTurn ? ' fd-btn-primary' : ''}" id="fd_dice_auto_toggle" title="每轮自动 1d100（独立于总开关/休眠/日常/故事链）">${chatState.diceAutoEveryTurn ? '每轮自动·开' : '每轮自动·关'}</button>
            <button type="button" class="fd-btn fd-mini-chip" id="fd_dice_reroll" title="重新掷一次并覆盖当前待命骰">🔄 重roll</button>
            <button type="button" class="fd-btn fd-mini-chip" id="fd_dice_visibility_toggle" title="切换明骰/无感">${activeDiceVisibility === 'stealth' ? '👁️ 明骰' : '🙈 无感'}</button>
            <button type="button" class="fd-btn fd-mini-chip" id="fd_dice_cancel" title="取消待命骰">✕ 取消</button>
          </div>
        </div>
        <div class="fd-muted-note" style="max-height:52px;overflow-y:auto;">${activeDiceVisible ? escapeHtml(diceDirective || '命中档位后按档位指令生效。') : '无感盲掷待命中 · 发送后自动判定'}</div>
        <div class="fd-row" style="gap:4px;flex-wrap:wrap;font-size:10.5px;">
          <select class="fd-btn fd-mini-chip" id="fd_dice_scale_select" style="max-width:135px;padding:2px 4px;" title="命运刻度方案">
            ${diceScales.map((scale) => `<option value="${escapeHtml(scale.id)}" ${scale.id === currentScaleId ? 'selected' : ''}>${escapeHtml(`${scale.icon || '🎲'} ${scale.name}`)}</option>`).join('')}
          </select>
          <button type="button" class="fd-btn fd-mini-chip${diceMode === 'normal' ? ' fd-btn-primary' : ''}" data-fd-dice-mode="normal">普通</button>
          <button type="button" class="fd-btn fd-mini-chip${diceMode === 'adv' ? ' fd-btn-primary' : ''}" data-fd-dice-mode="adv">优势</button>
          <button type="button" class="fd-btn fd-mini-chip${diceMode === 'dis' ? ' fd-btn-primary' : ''}" data-fd-dice-mode="dis">劣势</button>
          <input type="number" class="fd-input" id="fd_dice_modifier" value="${diceModifier}" style="width:54px;padding:2px 4px;" title="修正值">
          <input type="text" class="fd-input" id="fd_dice_intent" value="${escapeHtml(diceIntent)}" placeholder="意图（可选）" style="flex:1;min-width:80px;padding:2px 4px;">
          <button type="button" class="fd-btn fd-mini-chip" id="fd_dice_diy" title="打开工作台 1d100 命运刻度页">⚙️ DIY档位</button>
        </div>
      </div>
    ` : '';
    const arc = chatState.activeArc;
    const creatingArc = getEphemeralState('arcCreationStatus')?.active;

    let arcZoneHtml = '';
    if (creatingArc) {
      const creation = getEphemeralState('arcCreationStatus') || {};
      const elapsed = Math.max(0, Math.floor((Date.now() - (creation.startedAt || Date.now())) / 1000));
      arcZoneHtml = `<div class="fd-arc-strip"><span class="fd-arc-strip-text">${escapeHtml(creation.phaseText || '🤖 AI 构思中')}（<span class="fd-num">${elapsed}s</span>）</span></div>`;
    } else if (arc) {
      const drift = getEphemeralState('arcDrift');
      const actNodes = arc.nodes?.length || 1;
      const idx = Math.min((arc.currentNodeIndex || 0) + 1, actNodes);
      const node = arc.nodes?.[arc.currentNodeIndex] || arc.nodes?.[0];
      const engBadge = arc.decisionFast ? '🧠 决策' : arc.engineType === 'ai' ? '🤖 AI' : '⚙️ 机械';
      const judgeText = node?.lastJudge
        ? ` · [AI踩点:${node.lastJudge.decision === 'STAY' ? '留1轮' : node.lastJudge.decision === 'WRAP' ? '收尾' : '推进'}]`
        : '';
      const bgText = arc.bgStatus === 'judging'
        ? ' · ⏳裁判中...'
        : arc.bgStatus === 'rolling_act'
          ? ` · ⏳${arc.bgStatusText || '续编下一幕...'}`
          : arc.bgStatus === 'rerolling_node'
            ? ' · ⏳即时重roll中...'
            : '';
      const pausedText = arc.paused ? ' · ⏸已暂停' : '';
      const vectorText = (node?.eventVectors || []).map((v) => v.text).join(' ＋ ');
      const goalText = node?.situationGoal || vectorText || '局势推进';
      const plannedText = arc.plannedTurns > 0 ? `${arc.plannedTurns}轮` : '∞';
      arcZoneHtml = `
        <div class="fd-arc-strip">
          <span class="fd-arc-strip-text" title="${escapeHtml(`${goalText}｜${arc.selectionReason || ''}`)}">📖 第${arc.actIndex || 1}幕「${escapeHtml(arc.actTitle || arc.arcTitle || '')}」 · ${idx}/${actNodes}节·${escapeHtml(node?.stage || '推进')} · 累计${arc.totalTurnsSpent || 0}/${plannedText}${judgeText}${bgText}${pausedText} · ${engBadge}</span>
          <div style="display:flex;gap:2px;flex-shrink:0;">
            <button type="button" class="fd-btn fd-mini-chip${arc.paused ? ' fd-btn-warn' : ''}" id="fd_arc_pause" title="${arc.paused ? '恢复故事链注入与后台裁判' : '暂停故事链注入与后台裁判（保留全部进度与伏笔）'}">${arc.paused ? '▶ 恢复' : '⏸ 暂停'}</button>
            <button type="button" class="fd-btn fd-mini-chip" id="fd_arc_review" title="打开导演审稿室">👁️审稿</button>
            <button type="button" class="fd-btn fd-mini-chip" id="fd_arc_extend" title="当前节多留1轮">＋1轮</button>
            <button type="button" class="fd-btn fd-mini-chip" id="fd_arc_next" title="提前滚入下一节/下一幕">⏭</button>
            <button type="button" class="fd-btn fd-mini-chip" id="fd_arc_reweave" title="重新规划本幕局势脊梁">🔄</button>
            <button type="button" class="fd-btn fd-mini-chip" id="fd_arc_fade" title="顺势淡出收尾">🌊</button>
            <button type="button" class="fd-btn fd-mini-chip fd-btn-warn" id="fd_arc_cancel_btn" title="立即取消故事链">🗑️</button>
          </div>
        </div>
        <div class="fd-arc-meta-line" style="gap:4px;flex-wrap:wrap;">
          <span>编剧：</span>
          <select class="fd-btn fd-mini-chip" id="fd_arc_engine_mode" style="padding:2px 4px;">
            <option value="dual_core" ${(globalSettings.arcEngineMode || 'dual_core') === 'dual_core' ? 'selected' : ''}>⚡双核旗舰</option>
            <option value="decision_fast" ${globalSettings.arcEngineMode === 'decision_fast' ? 'selected' : ''}>🧠纯决策极速</option>
            <option value="llm_only" ${globalSettings.arcEngineMode === 'llm_only' ? 'selected' : ''}>🤖纯LLM</option>
            <option value="mechanical" ${globalSettings.arcEngineMode === 'mechanical' ? 'selected' : ''}>⚙️机械</option>
          </select>
          <span>链中日常：</span>
          <select class="fd-btn fd-mini-chip" id="fd_arc_daily_mode" style="padding:2px 4px;">
            <option value="coexist_full" ${(chatState.arcDailyMode || 'coexist_full') === 'coexist_full' ? 'selected' : ''}>并行开</option>
            <option value="coexist_l1" ${chatState.arcDailyMode === 'coexist_l1' ? 'selected' : ''}>仅L1润色</option>
            <option value="arc_only" ${chatState.arcDailyMode === 'arc_only' ? 'selected' : ''}>链中静音</option>
          </select>
        </div>
        ${drift?.drifted ? `
          <div class="fd-arc-meta-line" style="gap:4px;flex-wrap:wrap;color:#fbbf24;">
            <span>⚠️ 检测到删楼/分支回溯：可回退至第 ${drift.targetCursor?.actIndex || 1} 幕第 ${(drift.targetCursor?.nodeIndex || 0) + 1} 节</span>
            <div style="display:flex;gap:3px;">
              <button type="button" class="fd-btn fd-mini-chip fd-btn-primary" id="fd_arc_drift_rollback">一键回退</button>
              <button type="button" class="fd-btn fd-mini-chip" id="fd_arc_drift_dismiss">忽略</button>
            </div>
          </div>
        ` : ''}
        ${cancelArcConfirm ? `<div class="fd-arc-meta-line"><span>确认废弃当前故事链？</span><div style="display:flex;gap:4px;"><button type="button" class="fd-btn fd-mini-chip fd-btn-warn" id="fd_arc_cancel_yes">确定</button><button type="button" class="fd-btn fd-mini-chip" id="fd_arc_cancel_no">取消</button></div></div>` : ''}
      `;
    } else if (launcherOpen) {
      const ctxVal = launcherContextTurns ?? globalSettings.arcContextTurns ?? 20;
      const all28 = runtimeData?.storyArcVectors?.modules || [];
      arcZoneHtml = `
        <div class="fd-arc-launcher">
          <div class="fd-row">
            <strong>📖 开启故事链</strong>
            <button type="button" class="fd-btn fd-mini-chip fd-btn-ghost" id="fd_arc_close_launcher">收起</button>
          </div>
          <input type="text" class="fd-input" id="fd_arc_pitch" value="${escapeHtml(launcherPitch)}" placeholder="可选一句话主题（如：圣诞节派对 / 雨夜独处）">
          <div class="fd-row" style="font-size:10.5px;">
            <span>读上下文：</span>
            <div style="display:flex;gap:3px;">
              ${[10, 20, 40].map((n) => `<button type="button" class="fd-btn fd-mini-chip${ctxVal === n ? ' fd-btn-primary' : ''}" data-fd-ctx-turns="${n}">${n}层</button>`).join('')}
            </div>
            <label style="display:inline-flex;align-items:center;gap:3px;cursor:pointer;">
              <input type="checkbox" id="fd_arc_open_review" ${launcherOpenReview ? 'checked' : ''}> 生成后审稿
            </label>
          </div>
          <div style="display:flex;gap:4px;">
            <button type="button" class="fd-btn fd-btn-primary" style="flex:1;" data-fd-launch-turns="6">短剧 6轮</button>
            <button type="button" class="fd-btn fd-btn-primary" style="flex:1;" data-fd-launch-turns="12">单集 12轮</button>
            <button type="button" class="fd-btn fd-btn-primary" style="flex:1;" data-fd-launch-turns="30">长篇 30轮</button>
            <button type="button" class="fd-btn fd-btn-primary" style="flex:1;" data-fd-launch-turns="0">∞ 无限连载</button>
          </div>
          <div class="fd-row" style="font-size:10.5px;">
            <input type="number" class="fd-input" min="0" id="fd_arc_custom_turns" value="${launcherCustomTurns}" style="width:100px;" placeholder="0=∞">
            <button type="button" class="fd-btn fd-mini-chip fd-btn-primary" id="fd_arc_launch_custom">自定义轮数开启</button>
            <span class="fd-muted-note">填 0 或留空 = ∞ 无限滚动连载</span>
          </div>
          <div>
            <button type="button" class="fd-btn fd-mini-chip fd-btn-ghost" id="fd_arc_toggle_deep">${launcherDeepOpen ? '▴ 收起' : '▾ 展开'} 28 模块深度混搭（默认由 AI 场记自主精选）</button>
            ${launcherDeepOpen ? `<div style="display:flex;flex-wrap:wrap;gap:3px;max-height:110px;overflow-y:auto;margin-top:4px;">${all28.map((m) => `<button type="button" class="fd-btn fd-mini-chip${launcherModules.includes(m.id) ? ' fd-btn-primary' : ''}" data-fd-pick-m="${m.id}">${escapeHtml(m.id)} ${escapeHtml(m.name)}</button>`).join('')}</div>` : ''}
          </div>
          <div class="fd-row" style="font-size:10.5px;flex-wrap:wrap;">
            <span>编剧：</span>
            <select class="fd-btn fd-mini-chip" id="fd_arc_engine_mode" style="padding:2px 4px;">
              <option value="dual_core" ${(globalSettings.arcEngineMode || 'dual_core') === 'dual_core' ? 'selected' : ''}>⚡双核旗舰</option>
              <option value="decision_fast" ${globalSettings.arcEngineMode === 'decision_fast' ? 'selected' : ''}>🧠纯决策极速</option>
              <option value="llm_only" ${globalSettings.arcEngineMode === 'llm_only' ? 'selected' : ''}>🤖纯LLM</option>
              <option value="mechanical" ${globalSettings.arcEngineMode === 'mechanical' ? 'selected' : ''}>⚙️机械</option>
            </select>
            <span>链中日常：</span>
            <select class="fd-btn fd-mini-chip" id="fd_arc_daily_mode" style="padding:2px 4px;">
              <option value="coexist_full" ${(chatState.arcDailyMode || 'coexist_full') === 'coexist_full' ? 'selected' : ''}>并行开</option>
              <option value="coexist_l1" ${chatState.arcDailyMode === 'coexist_l1' ? 'selected' : ''}>仅L1润色</option>
              <option value="arc_only" ${chatState.arcDailyMode === 'arc_only' ? 'selected' : ''}>链中静音</option>
            </select>
          </div>
        </div>
      `;
    } else if (Array.isArray(chatState.activeSeeds) && chatState.activeSeeds.length > 0) {
      arcZoneHtml = `<div class="fd-arc-meta-line"><span>⏳ 活跃延迟伏笔 ${chatState.activeSeeds.length} 条（最近 ${Math.min(...chatState.activeSeeds.map((s) => s.turnsLeft ?? 1))} 轮后回响）</span></div>`;
    }

    el.innerHTML = `
      <div class="fd-l1-header">
        <div class="fd-l1-title-group">
          <button type="button" class="fd-switch" id="fd_main_switch" role="switch" aria-checked="${globalSettings.enabled ? 'true' : 'false'}" title="Fate Director 总开关"></button>
          <span class="fd-l1-status-label">${escapeHtml(statusText)}</span>
        </div>
        <div class="fd-l1-tools">
          <button type="button" class="fd-btn fd-icon-btn${chatState.snoozeTurns > 0 ? ' fd-active' : ''}" id="fd_btn_snooze" title="休眠倒计时">💤</button>
          <button type="button" class="fd-btn fd-icon-btn${chatState.blindMode ? ' fd-active' : ''}" id="fd_btn_blind" title="${chatState.blindMode ? '盲抽模式已开启（防剧透）' : '盲抽模式已关闭'}">${chatState.blindMode ? '🙈' : '👁️'}</button>
          <button type="button" class="fd-btn fd-icon-btn" id="fd_btn_workbench" title="打开工作台（设置 / API / 试抽）">⚙️</button>
        </div>
      </div>

      ${snoozeMenuOpen ? `
        <div class="fd-snooze-menu">
          <span>休眠暂停：</span>
          <div style="display:flex;gap:3px;">
            <button type="button" class="fd-btn fd-mini-chip" data-fd-snooze="3">3轮</button>
            <button type="button" class="fd-btn fd-mini-chip" data-fd-snooze="5">5轮</button>
            <button type="button" class="fd-btn fd-mini-chip" data-fd-snooze="0">恢复</button>
          </div>
        </div>
      ` : ''}

      ${heatHtml}

      <div class="fd-zone-label fd-zone-director">🎭 导演层 · 日常微火花 & 故事链</div>
      <div class="fd-presets-row" id="fd_presets_row">${presetsHtml}</div>

      <div class="fd-blocks-grid">${cellsHtml}${randomBtnCell}${r18BtnCell}</div>

      <div class="fd-ratio-bar">${ratioHtml}</div>

      <div class="fd-report-bar">
        <div class="fd-report-line">
          ${reportLineHtml}
          ${lastDiceHtml}
          <div class="fd-report-actions">
            ${report?.diceRoll != null ? `<button type="button" class="fd-btn fd-mini-chip" id="fd_btn_reroll_last_dice" title="解除 Swipe 锁并重新掷点，点酒馆重生成即生效">🔄 重roll点数</button>` : ''}
            ${report?.rawCue ? `<button type="button" class="fd-btn fd-mini-chip" id="fd_toggle_raw">${showRawReport ? '收起' : '看原文'}</button>` : ''}
            ${report?.status === 'injected' ? `<button type="button" class="fd-btn fd-mini-chip" id="fd_btn_swipe_reroll" title="重抽一张待命，点酒馆重生成立即换卡">🔄 换卡</button>` : ''}
            <button type="button" class="fd-btn fd-mini-chip${forceNext ? ' fd-btn-primary' : ''}" id="fd_btn_force_next" title="下轮触发率临时拉满 100%">下轮必触发</button>
          </div>
        </div>
        ${showRawReport && report?.rawCue ? `
          <div class="fd-report-raw">${escapeHtml(showPayloadTail && report.deliveryCheck?.tailPreview ? report.deliveryCheck.tailPreview : report.rawCue)}</div>
          ${deliveryHtml}
        ` : ''}
        <div class="fd-staged-bar">
          <div style="display:flex;gap:4px;">
            <button type="button" class="fd-btn fd-mini-chip${chatState.dailyEnabled !== false ? ' fd-btn-primary' : ''}" id="fd_btn_daily_toggle" title="日常微导演独立开关（与骰点、故事链互不误伤）">🃏 日常${chatState.dailyEnabled !== false ? '开' : '关'}</button>
            <button type="button" class="fd-btn fd-mini-chip${globalSettings.dailySelectorMode === 'decision' ? ' fd-btn-primary' : ''}" id="fd_daily_selector_mode" title="随机洗牌袋 ⇄ 决策模型智选">${globalSettings.dailySelectorMode === 'decision' ? '🧠 智选' : '🎲 随机'}</button>
            <button type="button" class="fd-btn fd-mini-chip${globalSettings.swipePolicy === 'reroll' ? ' fd-btn-primary' : ''}" id="fd_reroll_on_swipe" title="开启后每次 Swipe/重生成自动重抽骰点与日常卡">${globalSettings.swipePolicy === 'reroll' ? '🔄 联动重抽·开' : '🔄 联动重抽·关'}</button>
            <button type="button" class="fd-btn fd-mini-chip" id="fd_btn_stage_draw">${staged ? '🔄 换一张' : '🎲 预抽下轮'}</button>
            <button type="button" class="fd-btn fd-mini-chip${chatState.skipNextTurn ? ' fd-btn-warn' : ''}" id="fd_btn_skip_next">${chatState.skipNextTurn ? '🚫 已取消本轮(点恢复)' : '🚫 跳过本轮'}</button>
          </div>
          <select class="fd-btn fd-mini-chip" id="fd_strength_select" title="导演指令力度" style="padding:2px 4px;">
            <option value="gentle" ${globalSettings.directiveStrength === 'gentle' ? 'selected' : ''}>柔推</option>
            <option value="standard" ${(globalSettings.directiveStrength || 'standard') === 'standard' ? 'selected' : ''}>标准</option>
            <option value="strong" ${globalSettings.directiveStrength === 'strong' ? 'selected' : ''}>强导演</option>
          </select>
        </div>
        ${globalSettings.dailySelectorMode === 'decision' ? `
          <div class="fd-staged-bar" style="font-size:10.5px;">
            <span>惊喜度：</span>
            ${[['0.45', '稳健'], ['0.85', '平衡'], ['1.35', '大胆']].map(([val, label]) => `<button type="button" class="fd-btn fd-mini-chip${Number(globalSettings.decision?.temperature) === Number(val) ? ' fd-btn-primary' : ''}" data-fd-surprise="${val}">${label}</button>`).join('')}
            <label style="display:inline-flex;align-items:center;gap:3px;cursor:pointer;">
              <input type="checkbox" id="fd_smart_silence" ${globalSettings.decision?.smartSilence !== false ? 'checked' : ''}> 智能静默
            </label>
          </div>
        ` : ''}
        ${staged ? `
          <div class="fd-staged-bar">
            <span class="fd-report-summary">下轮待命：🃏 ${escapeHtml(staged.title)}</span>
            <div style="display:flex;gap:3px;">
              <button type="button" class="fd-btn fd-mini-chip" id="fd_btn_staged_raw">${showStagedRaw ? '收起' : '看原文'}</button>
              <button type="button" class="fd-btn fd-mini-chip" id="fd_btn_staged_discard">✕ 弃</button>
            </div>
          </div>
          ${showStagedRaw ? `<div class="fd-report-raw">${escapeHtml(staged.rawCue)}</div>` : ''}
        ` : ''}
        ${swipeTipText ? `<div class="fd-muted-note">${escapeHtml(swipeTipText)}</div>` : ''}
        ${xrayHtml}
      </div>

      <div class="fd-zone-label fd-zone-physical">🎲 物理层 · 1d100 命运骰（独立不受休眠 / 故事链影响）</div>
      ${diceConsoleHtml}

      <div class="fd-l1-footer">
        <div class="fd-l1-actions">
          <div class="fd-l1-dice-group">
            <button type="button" class="fd-btn${activeDice ? ' fd-btn-primary' : ''}" id="fd_btn_arm_dice">🎲 下轮1d100</button>
          </div>
          ${!arc && !launcherOpen && !creatingArc ? `<button type="button" class="fd-btn" id="fd_btn_open_launcher">📖 故事链</button>` : ''}
        </div>
        ${arcZoneHtml}
      </div>

      ${!globalSettings.firstHintDismissed ? `
        <div class="fd-hint-bar">
          <span>左键开关 · 亮起后点×2加倍 · 右键/长按排除 · 句尾[r]/【r】掷骰</span>
          <button type="button" class="fd-btn fd-mini-chip fd-onboard-btn" id="fd_onboard_ok">知道了</button>
        </div>
      ` : ''}
    `;

    bindEvents(el);
    restoreFocusState(focusState);
    requestReposition();
  }

  function bindEvents(el) {
    el.querySelector('#fd_main_switch')?.addEventListener('click', () => {
      const gs = getGlobalSettings();
      const cs = getChatState();
      gs.enabled = !gs.enabled;
      // 总开关作为三引擎的门控：关闭时同步收起日常与暂停故事链，避免顶栏显示与实跑错位。
      cs.dailyEnabled = gs.enabled;
      if (cs.activeArc) cs.activeArc.paused = !gs.enabled;
      saveGlobalSettings(host);
      saveChatState(host);
      onStateChanged?.();
      render();
    });

    el.querySelector('#fd_btn_snooze')?.addEventListener('click', () => {
      snoozeMenuOpen = !snoozeMenuOpen;
      render();
    });

    for (const btn of el.querySelectorAll('[data-fd-snooze]')) {
      btn.addEventListener('click', () => {
        const cs = getChatState();
        cs.snoozeTurns = Number(btn.getAttribute('data-fd-snooze')) || 0;
        snoozeMenuOpen = false;
        saveChatState(host);
        onStateChanged?.();
        render();
      });
    }

    el.querySelector('#fd_btn_blind')?.addEventListener('click', () => {
      const cs = getChatState();
      cs.blindMode = !cs.blindMode;
      saveChatState(host);
      onStateChanged?.();
      render();
    });

    el.querySelector('#fd_btn_workbench')?.addEventListener('click', () => {
      close();
      onOpenWorkbench?.();
    });

    el.querySelector('#fd_heat_reset_now')?.addEventListener('click', () => {
      const cs = getChatState();
      if (cs.previousCalmBlocks) {
        cs.blocks = { ...cs.previousCalmBlocks };
        cs.activePresetId = cs.previousCalmPresetId || 'daily';
      } else {
        for (const m of MODULE_ORDER) cs.blocks[m.id] = 'off';
        cs.activePresetId = '';
      }
      cs.highHeatTurnsLeft = 0;
      saveChatState(host);
      onStateChanged?.();
      render();
    });

    const pRow = el.querySelector('#fd_presets_row');
    pRow?.addEventListener('wheel', (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        pRow.scrollLeft += e.deltaY;
      }
    }, { passive: false });

    const allPresets = [...(getRuntimeData()?.diceAndPresets?.presets || [])];
    for (const chip of el.querySelectorAll('[data-fd-preset]')) {
      chip.addEventListener('click', () => {
        const key = chip.getAttribute('data-fd-preset');
        const found = allPresets.find((p) => p.id === key || p.name === key);
        if (found) applyPreset(found);
      });
    }

    for (const cell of el.querySelectorAll('[data-fd-mod]')) {
      const modId = cell.getAttribute('data-fd-mod');
      let pressTimer = null;
      let longPressed = false;

      cell.addEventListener('click', (e) => {
        if (longPressed) {
          longPressed = false;
          return;
        }
        if (e.target.closest?.('[data-fd-x2]')) return;
        toggleBlock(modId, e.shiftKey);
      });

      cell.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        toggleBlockBlacklist(modId);
      });

      cell.addEventListener('touchstart', () => {
        longPressed = false;
        pressTimer = setTimeout(() => {
          longPressed = true;
          toggleBlockBlacklist(modId);
        }, 400);
      }, { passive: true });
      cell.addEventListener('touchend', () => clearTimeout(pressTimer), { passive: true });
      cell.addEventListener('touchmove', () => clearTimeout(pressTimer), { passive: true });
    }

    for (const badge of el.querySelectorAll('[data-fd-x2]')) {
      badge.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleBlock(badge.getAttribute('data-fd-x2'), true);
      });
    }

    el.querySelector('[data-fd-all-random]')?.addEventListener('click', () => {
      const cs = getChatState();
      for (const m of MODULE_ORDER) {
        if (cs.blocks[m.id] !== 'blocked') cs.blocks[m.id] = 'off';
      }
      cs.activePresetId = 'random_all';
      cs.highHeatTurnsLeft = 0;
      saveChatState(host);
      onStateChanged?.();
      render();
    });

    el.querySelector('[data-fd-r18-lock]')?.addEventListener('click', () => {
      const gs = getGlobalSettings();
      gs.r18Lock = !gs.r18Lock;
      saveGlobalSettings(host);
      onStateChanged?.();
      render();
    });

    el.querySelector('#fd_toggle_raw')?.addEventListener('click', () => {
      showRawReport = !showRawReport;
      render();
    });

    el.querySelector('#fd_toggle_tail')?.addEventListener('click', () => {
      showPayloadTail = !showPayloadTail;
      render();
    });

    el.querySelector('#fd_btn_force_next')?.addEventListener('click', () => {
      lifecycle.toggleForceNextTrigger();
      onStateChanged?.();
      render();
    });

    el.querySelector('#fd_btn_swipe_reroll')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      const res = await lifecycle.rerollForSwipe();
      swipeTipText = res ? `已换好新卡「${res.title}」，点酒馆重生成即可生效` : '暂无可抽取的替换卡';
      onStateChanged?.();
      render();
    }));

    el.querySelector('#fd_btn_daily_toggle')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      await lifecycle.toggleDailyEnabled();
      onStateChanged?.();
      render();
    }));

    el.querySelector('#fd_daily_selector_mode')?.addEventListener('click', () => {
      lifecycle.setDailySelectorMode(getGlobalSettings().dailySelectorMode === 'decision' ? 'random' : 'decision');
      onStateChanged?.();
      render();
    });

    el.querySelector('#fd_reroll_on_swipe')?.addEventListener('click', () => {
      lifecycle.setRerollOnSwipe(getGlobalSettings().swipePolicy !== 'reroll');
      onStateChanged?.();
      render();
    });

    for (const btn of el.querySelectorAll('[data-fd-surprise]')) {
      btn.addEventListener('click', () => {
        const gs = getGlobalSettings();
        gs.decision = gs.decision || {};
        gs.decision.temperature = Number(btn.getAttribute('data-fd-surprise'));
        saveGlobalSettings(host);
        onStateChanged?.();
        render();
      });
    }

    for (const btn of el.querySelectorAll('[data-fd-silence-bias]')) {
      btn.addEventListener('click', () => {
        const gs = getGlobalSettings();
        gs.decision = gs.decision || {};
        gs.decision.silenceBias = Number(btn.getAttribute('data-fd-silence-bias')) || 0;
        saveGlobalSettings(host);
        onStateChanged?.();
        render();
      });
    }

    el.querySelector('.fd-xray')?.addEventListener('toggle', (e) => {
      xrayOpen = Boolean(e.target.open);
    });

    el.querySelector('#fd_smart_silence')?.addEventListener('change', (e) => {
      const gs = getGlobalSettings();
      gs.decision = gs.decision || {};
      gs.decision.smartSilence = e.target.checked;
      saveGlobalSettings(host);
    });

    el.querySelector('#fd_arc_engine_mode')?.addEventListener('change', (e) => {
      lifecycle.setArcEngineMode(e.target.value);
      onStateChanged?.();
      render();
    });

    el.querySelector('#fd_arc_daily_mode')?.addEventListener('change', (e) => {
      lifecycle.setArcDailyMode(e.target.value);
      onStateChanged?.();
      render();
    });

    el.querySelector('#fd_btn_stage_draw')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      const res = await lifecycle.stageNextCue();
      swipeTipText = res ? '' : '当前过滤条件下未抽到可用卡';
      onStateChanged?.();
      render();
    }));

    el.querySelector('#fd_btn_skip_next')?.addEventListener('click', () => {
      lifecycle.toggleSkipNextTurn();
      swipeTipText = '';
      onStateChanged?.();
      render();
    });

    el.querySelector('#fd_btn_staged_raw')?.addEventListener('click', () => {
      showStagedRaw = !showStagedRaw;
      render();
    });

    el.querySelector('#fd_btn_staged_discard')?.addEventListener('click', () => {
      lifecycle.discardStagedCue();
      showStagedRaw = false;
      onStateChanged?.();
      render();
    });

    el.querySelector('#fd_strength_select')?.addEventListener('change', (e) => {
      const gs = getGlobalSettings();
      gs.directiveStrength = e.target.value;
      saveGlobalSettings(host);
      onStateChanged?.();
    });

    el.querySelector('#fd_btn_arm_dice')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      if (lifecycle.getArmedRoll()) lifecycle.clearStagedRoll();
      else await lifecycle.stageDiceRoll({ mode: 'normal', modifier: 0, intent: '' });
      onStateChanged?.();
      render();
    }));

    const applyDiceSpec = async (patch = {}) => {
      const state = typeof lifecycle.getDiceState === 'function' ? lifecycle.getDiceState() : null;
      const base = state?.effective || lifecycle.getArmedRoll() || {};
      await lifecycle.stageDiceRoll({
        mode: patch.mode ?? base.mode ?? 'normal',
        modifier: patch.modifier ?? base.modifier ?? 0,
        intent: patch.intent ?? base.intent ?? '',
        scaleId: patch.scaleId ?? base.scaleId ?? null,
      });
      onStateChanged?.();
      render();
    };

    el.querySelector('#fd_dice_auto_toggle')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      await lifecycle.toggleDiceAutoEveryTurn();
      onStateChanged?.();
      render();
    }));

    el.querySelector('#fd_dice_reroll')?.addEventListener('click', () => applyDiceSpec({}));

    el.querySelector('#fd_dice_cancel')?.addEventListener('click', () => {
      lifecycle.clearStagedRoll();
      onStateChanged?.();
      render();
    });

    el.querySelector('#fd_dice_visibility_toggle')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      const state = typeof lifecycle.getDiceState === 'function' ? lifecycle.getDiceState() : null;
      await lifecycle.setDiceVisibility(state?.visibility === 'stealth' ? 'visible' : 'stealth');
      onStateChanged?.();
      render();
    }));

    for (const btn of el.querySelectorAll('[data-fd-dice-mode]')) {
      btn.addEventListener('click', () => {
        const mode = btn.getAttribute('data-fd-dice-mode');
        const state = typeof lifecycle.getDiceState === 'function' ? lifecycle.getDiceState() : null;
        const curMode = state?.effective?.mode || 'normal';
        applyDiceSpec({ mode: curMode === mode ? 'normal' : mode });
      });
    }

    el.querySelector('#fd_dice_scale_select')?.addEventListener('change', (e) => {
      applyDiceSpec({ scaleId: e.target.value });
    });

    el.querySelector('#fd_dice_modifier')?.addEventListener('change', (e) => {
      applyDiceSpec({ modifier: Number(e.target.value) || 0 });
    });

    el.querySelector('#fd_dice_intent')?.addEventListener('change', (e) => {
      applyDiceSpec({ intent: e.target.value });
    });

    el.querySelector('#fd_dice_diy')?.addEventListener('click', () => {
      close();
      onOpenWorkbench?.('dice');
    });

    el.querySelector('#fd_btn_reroll_last_dice')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      const res = await lifecycle.rerollLastDiceForSwipe();
      swipeTipText = res
        ? (res.visibility === 'stealth'
          ? '已重roll（无感态隐藏点数），点酒馆重生成即生效'
          : `已重roll：🎲 ${res.roll}/100 · ${res.tierLabel}，点酒馆重生成即生效`)
        : '本轮没有可重roll的命运骰';
      onStateChanged?.();
      render();
    }));

    el.querySelector('#fd_btn_open_launcher')?.addEventListener('click', () => {
      launcherOpen = true;
      render();
    });

    el.querySelector('#fd_arc_close_launcher')?.addEventListener('click', () => {
      launcherOpen = false;
      launcherDeepOpen = false;
      render();
    });

    el.querySelector('#fd_arc_pitch')?.addEventListener('input', (e) => {
      launcherPitch = e.target.value;
    });

    el.querySelector('#fd_arc_open_review')?.addEventListener('change', (e) => {
      launcherOpenReview = e.target.checked;
    });

    for (const btn of el.querySelectorAll('[data-fd-ctx-turns]')) {
      btn.addEventListener('click', () => {
        launcherContextTurns = Number(btn.getAttribute('data-fd-ctx-turns'));
        render();
      });
    }

    for (const btn of el.querySelectorAll('[data-fd-launch-turns]')) {
      btn.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
        await handleStartArc(Number(btn.getAttribute('data-fd-launch-turns')) || 0);
      }));
    }

    el.querySelector('#fd_arc_custom_turns')?.addEventListener('input', (e) => {
      launcherCustomTurns = e.target.value;
    });

    el.querySelector('#fd_arc_launch_custom')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      const raw = String(launcherCustomTurns ?? '').trim();
      await handleStartArc(raw === '' ? 0 : Math.max(0, Math.floor(Number(raw) || 0)));
    }));

    el.querySelector('#fd_arc_toggle_deep')?.addEventListener('click', () => {
      launcherDeepOpen = !launcherDeepOpen;
      render();
    });

    for (const btn of el.querySelectorAll('[data-fd-pick-m]')) {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-fd-pick-m');
        if (launcherModules.includes(id)) {
          launcherModules = launcherModules.filter((x) => x !== id);
        } else {
          launcherModules.push(id);
        }
        render();
      });
    }

    el.querySelector('#fd_arc_pause')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      await lifecycle.toggleArcPaused();
      onStateChanged?.();
      render();
    }));

    el.querySelector('#fd_arc_review')?.addEventListener('click', () => {
      close();
      onOpenArcReview?.();
    });

    el.querySelector('#fd_arc_extend')?.addEventListener('click', () => {
      const cs = getChatState();
      extendNodeTurns(cs);
      saveChatState(host);
      onStateChanged?.();
      render();
    });

    el.querySelector('#fd_arc_next')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      const cs = getChatState();
      const arc = cs.activeArc;
      if (!arc) return;
      await advanceArcNode(arc, {
        chatState: cs,
        globalSettings: getGlobalSettings(),
        runtimeData: getRuntimeData(),
        probe: getProbe?.(),
        host,
      });
      saveChatState(host);
      onStateChanged?.();
      render();
    }));

    el.querySelector('#fd_arc_fade')?.addEventListener('click', () => {
      const cs = getChatState();
      fadeOutArc(cs);
      saveChatState(host);
      onStateChanged?.();
      render();
    });

    el.querySelector('#fd_arc_reweave')?.addEventListener('click', (e) => withButtonLock(e.currentTarget, async () => {
      const cs = getChatState();
      const arc = cs.activeArc;
      if (!arc) return;
      await reweaveCurrentAct(arc, {
        chatState: cs,
        globalSettings: getGlobalSettings(),
        runtimeData: getRuntimeData(),
        probe: getProbe?.(),
        host,
      });
      saveChatState(host);
      onStateChanged?.();
      render();
    }));

    el.querySelector('#fd_arc_cancel_btn')?.addEventListener('click', () => {
      cancelArcConfirm = !cancelArcConfirm;
      render();
    });

    el.querySelector('#fd_arc_drift_rollback')?.addEventListener('click', () => {
      lifecycle.rollbackArcToLatestFloor();
      onStateChanged?.();
      render();
    });

    el.querySelector('#fd_arc_drift_dismiss')?.addEventListener('click', () => {
      lifecycle.dismissArcDrift();
      render();
    });

    el.querySelector('#fd_arc_cancel_no')?.addEventListener('click', () => {
      cancelArcConfirm = false;
      render();
    });

    el.querySelector('#fd_arc_cancel_yes')?.addEventListener('click', () => {
      const cs = getChatState();
      cancelActiveArc(cs);
      cancelArcConfirm = false;
      saveChatState(host);
      onStateChanged?.();
      render();
    });

    el.querySelector('#fd_onboard_ok')?.addEventListener('click', () => {
      const gs = getGlobalSettings();
      gs.firstHintDismissed = true;
      saveGlobalSettings(host);
      render();
    });
  }

  function toggle(anchorEl) {
    lastAnchorEl = anchorEl || lastAnchorEl;
    if (isOpen) {
      close();
      return;
    }
    isOpen = true;
    ensureEl();
    attachPositionObservers();
    render();
    positionPanel(lastAnchorEl);
  }

  function open(anchorEl) {
    lastAnchorEl = anchorEl || lastAnchorEl;
    isOpen = true;
    ensureEl();
    attachPositionObservers();
    render();
    positionPanel(lastAnchorEl);
  }

  function openLauncher(anchorEl) {
    lastAnchorEl = anchorEl || lastAnchorEl;
    isOpen = true;
    launcherOpen = true;
    ensureEl();
    attachPositionObservers();
    render();
    positionPanel(lastAnchorEl);
  }

  return {
    toggle,
    open,
    openLauncher,
    close,
    render: () => { if (isOpen) render(); },
    isOpen: () => isOpen,
  };
}
