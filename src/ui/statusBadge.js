import { MODULE_ORDER } from '../constants.js';
import {
  getDiceSettings,
  listDiceScales,
  resolveDiceScaleId,
} from '../diceEngine.js';
import { closeMessageBadgePopover, openFatePopover } from './messageBadge.js';
import { escapeHtml } from './dom.js';
import { getEphemeralState } from '../core/store.js';

function clampText(value, max) {
  const chars = Array.from(String(value ?? '').replace(/\s+/g, ' ').trim());
  if (chars.length <= max) return chars.join('');
  return `${chars.slice(0, max).join('')}…`;
}

function resolveDailyModeLabel(chatState, runtimeData) {
  const blocks = chatState?.blocks || {};
  const activeEntries = MODULE_ORDER.filter((m) => blocks[m.id] === 'x1' || blocks[m.id] === 'x2');
  if (activeEntries.length === 0) return '全随机';
  const presetId = chatState?.activePresetId || '';
  const preset = (runtimeData?.diceAndPresets?.presets || []).find((p) => p.id === presetId || p.name === presetId);
  if (preset?.name) return clampText(preset.name, 6);
  if (activeEntries.length === 1) return clampText(activeEntries[0].short || activeEntries[0].name, 6);
  return `混搭×${activeEntries.length}`;
}

let latestMesCache = null;

function findLatestMes() {
  if (typeof document === 'undefined') return null;
  // O(1) 快路径：缓存仍是末尾消息（无后续 .mes 兄弟节点）时直接复用。
  const cached = latestMesCache;
  if (cached?.el?.isConnected) {
    const next = cached.el.nextElementSibling;
    if (!next || !next.classList?.contains('mes')) return cached;
  }
  const nodes = document.querySelectorAll('.mes[mesid]');
  let bestEl = null;
  let bestId = -1;
  for (const el of nodes) {
    const id = Number(el.getAttribute('mesid'));
    if (Number.isInteger(id) && id >= 0 && id > bestId) {
      bestId = id;
      bestEl = el;
    }
  }
  latestMesCache = bestEl ? { el: bestEl, id: bestId } : null;
  return latestMesCache;
}

function stopEvent(e) {
  e.preventDefault();
  e.stopPropagation();
}

export function createStatusBadge({
  onTogglePanel,
  onToggleDiceAuto,
  onRerollDice,
  onToggleDaily,
  onRerollDaily,
  onToggleArc,
  onRerollArc,
  onOpenArcReview,
  onOpenArcPanel,
  onSetDiceVisibility,
  onStageDice,
  onToggleSkip,
  onOpenWorkbench,
  onSetArcDailyMode,
}) {
  let lastArgs = null;
  let latestBar = null;
  let emptyBtn = null;
  let pulseTimer = null;
  const busyMap = {};

  // ---------- 最新楼层三引擎交互控制条 ----------

  function createGroup(key) {
    const group = document.createElement('div');
    group.className = `fd-mes-group fd-mes-${key}`;

    const sw = document.createElement('button');
    sw.type = 'button';
    sw.className = 'fd-mes-seg fd-mes-switch';
    sw.setAttribute('aria-label', `${key} 开关`);
    const dot = document.createElement('span');
    dot.className = 'fd-mes-dot';
    sw.appendChild(dot);
    sw.addEventListener('click', (e) => {
      stopEvent(e);
      if (key === 'dice') runAction('dice-switch', onToggleDiceAuto);
      else if (key === 'daily') {
        const arc = lastArgs?.chatState?.activeArc;
        const arcActive = Boolean(arc && !arc.paused && lastArgs?.globalSettings?.enabled !== false && !(lastArgs?.chatState?.snoozeTurns > 0));
        const mutedByArc = arcActive && (lastArgs?.chatState?.arcDailyMode || 'coexist_full') === 'arc_only';
        runAction('daily-switch', mutedByArc ? () => onSetArcDailyMode?.('coexist_full') : onToggleDaily);
      } else {
        runAction('arc-switch', () => {
          const hasArc = Boolean(lastArgs?.chatState?.activeArc?.nodes?.length);
          return hasArc ? onToggleArc?.() : onOpenArcPanel?.(viewBtn);
        });
      }
    });

    const viewBtn = document.createElement('button');
    viewBtn.type = 'button';
    viewBtn.className = 'fd-mes-seg fd-mes-view';
    viewBtn.addEventListener('click', (e) => {
      stopEvent(e);
      if (key === 'dice') openDicePopover(viewBtn);
      else if (key === 'daily') openDailyPopover(viewBtn);
      else {
        const hasArc = Boolean(lastArgs?.chatState?.activeArc?.nodes?.length);
        if (hasArc) onOpenArcReview?.();
        else onOpenArcPanel?.(viewBtn);
      }
    });

    const roll = document.createElement('button');
    roll.type = 'button';
    roll.className = 'fd-mes-seg fd-mes-roll';
    roll.textContent = '🔄';
    roll.title = key === 'dice' ? '立即重掷命运骰' : key === 'daily' ? '立即换一张待命卡' : '即时重roll当前节';
    roll.addEventListener('click', (e) => {
      stopEvent(e);
      if (key === 'dice') runAction('dice-roll', onRerollDice);
      else if (key === 'daily') runAction('daily-roll', onRerollDaily);
      else runAction('arc-roll', onRerollArc);
    });

    group.appendChild(sw);
    group.appendChild(viewBtn);
    group.appendChild(roll);
    return { group, sw, dot, view: viewBtn, roll };
  }

  function createCapsuleButton(className, title) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `fd-capsule-seg ${className}`;
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.dataset.state = 'off';
    return btn;
  }

  // 一体式三段微胶囊：物理骰 / 导演状态 / 微面板直达。三段始终有明确文本，绝不空白。
  function createCapsuleBar() {
    const el = document.createElement('div');
    el.className = 'fd-mes-controls fd-mes-controls-capsule';
    el.setAttribute('role', 'toolbar');
    el.setAttribute('aria-label', 'Fate Director 三引擎微胶囊');

    const diceChip = createCapsuleButton('fd-capsule-dice', '物理骰：点击查看 / 开关 / 重roll');
    diceChip.addEventListener('click', (e) => {
      stopEvent(e);
      openDicePopover(diceChip);
    });

    const dirChip = createCapsuleButton('fd-capsule-dir', '导演：日常与故事链');
    dirChip.addEventListener('click', (e) => {
      stopEvent(e);
      openDirectorPopover(dirChip);
    });

    const panelBtn = createCapsuleButton('fd-capsule-panel', '打开 / 收起微面板');
    panelBtn.textContent = '✦';
    const warnDot = document.createElement('span');
    warnDot.className = 'fd-capsule-warn';
    warnDot.style.display = 'none';
    panelBtn.appendChild(warnDot);
    panelBtn.addEventListener('click', (e) => {
      stopEvent(e);
      onTogglePanel?.(panelBtn);
    });

    el.appendChild(diceChip);
    el.appendChild(dirChip);
    el.appendChild(panelBtn);
    return { el, capsule: { diceChip, dirChip, panelBtn, warnDot } };
  }

  function createLatestBar() {
    const el = document.createElement('div');
    el.className = 'fd-mes-controls';
    el.setAttribute('role', 'toolbar');
    el.setAttribute('aria-label', 'Fate Director 三引擎快捷控制');

    const dice = createGroup('dice');
    const daily = createGroup('daily');
    const arc = createGroup('arc');

    const palette = document.createElement('button');
    palette.type = 'button';
    palette.className = 'fd-mes-palette';
    palette.title = '打开/收起 L1 微面板';
    palette.setAttribute('aria-label', '打开 L1 微面板');
    const icon = document.createElement('span');
    icon.textContent = '🎨';
    palette.appendChild(icon);
    const warnDot = document.createElement('span');
    warnDot.className = 'fd-mes-warn-dot';
    warnDot.style.display = 'none';
    palette.appendChild(warnDot);
    palette.addEventListener('click', (e) => {
      stopEvent(e);
      onTogglePanel?.(palette);
    });

    el.appendChild(dice.group);
    el.appendChild(daily.group);
    el.appendChild(arc.group);
    el.appendChild(palette);

    return { el, dice, daily, arc, palette, warnDot };
  }

  async function runAction(key, fn) {
    if (!fn || busyMap[key]) return;
    busyMap[key] = true;
    applyLatestBar();
    try {
      await fn();
    } catch (err) {
      console.warn('[FateDirector] Control action failed:', err);
    } finally {
      busyMap[key] = false;
      applyLatestBar();
    }
  }

  function syncLatest() {
    if (typeof document === 'undefined') return;
    const latest = findLatestMes();
    if (!latest) {
      removeLatestBar();
      ensureEmptyEntry();
      return;
    }
    removeEmptyEntry();
    if (lastArgs?.globalSettings?.showInputTopbar === false) {
      removeLatestBar();
      return;
    }
    ensureLatestBar(latest);
    applyLatestBar();
  }

  function ensureLatestBar(latest) {
    const wantCapsule = (lastArgs?.globalSettings?.topbarStyle || 'capsule') !== 'full';
    if (
      latestBar
      && latestBar.id === latest.id
      && latestBar.el.isConnected
      && latest.el.contains(latestBar.el)
      && latestBar.isCapsule === wantCapsule
    ) {
      return;
    }
    removeLatestBar();

    const bar = wantCapsule ? createCapsuleBar() : createLatestBar();
    const chName = latest.el.querySelector('.mes_block .ch_name') || latest.el.querySelector('.ch_name');
    const buttons = chName?.querySelector('.mes_buttons');
    if (chName) {
      if (buttons && buttons.parentElement === chName) chName.insertBefore(bar.el, buttons);
      else chName.appendChild(bar.el);
    } else {
      const block = latest.el.querySelector('.mes_block') || latest.el;
      block.appendChild(bar.el);
    }

    latest.el.querySelectorAll('.fd-l2-badge').forEach((node) => node.remove());
    // 同一时间只允许最新楼层存在一条交互条
    document.querySelectorAll('.fd-mes-controls').forEach((node) => {
      if (node !== bar.el) node.remove();
    });

    bar.el.setAttribute('data-fd-theme', lastArgs?.globalSettings?.theme || 'native');
    latestBar = { ...bar, id: latest.id, mesEl: latest.el, isCapsule: wantCapsule };
  }

  function removeLatestBar() {
    if (typeof document !== 'undefined') {
      document.querySelectorAll('.fd-mes-controls').forEach((node) => node.remove());
    }
    latestBar = null;
  }

  function ensureEmptyEntry() {
    if (typeof document === 'undefined') return;
    if (document.querySelectorAll('.mes[mesid]').length > 0) {
      removeEmptyEntry();
      return;
    }
    const anchor = document.querySelector('#nonQRFormItems');
    if (!anchor) {
      removeEmptyEntry();
      return;
    }
    if (emptyBtn && emptyBtn.isConnected) return;
    emptyBtn = document.createElement('button');
    emptyBtn.type = 'button';
    emptyBtn.className = 'fd-empty-entry';
    emptyBtn.title = 'Fate Director（当前为空存档，打开微面板起链）';
    emptyBtn.setAttribute('aria-label', '打开 Fate Director 微面板');
    emptyBtn.textContent = '🎨';
    emptyBtn.addEventListener('click', (e) => {
      stopEvent(e);
      onTogglePanel?.(emptyBtn);
    });
    anchor.prepend(emptyBtn);
  }

  function removeEmptyEntry() {
    emptyBtn?.remove();
    emptyBtn = null;
  }

  function resolveDiceView(args) {
    const { globalSettings = {}, chatState = {}, armedRoll, liveInlineRoll, lastReport } = args;
    const auto = chatState.diceAutoEveryTurn === true;
    const visibility = getDiceSettings(globalSettings).visibilityMode;
    const staged = liveInlineRoll || chatState.stagedRoll || armedRoll || null;
    const hasStaged = Boolean(staged);
    const stagedVisible = Boolean(staged && staged.roll != null && staged.visibility !== 'stealth');
    const lastRoll = lastReport?.diceRoll ?? null;
    const lastShort = lastReport?.diceTierShort || lastReport?.diceTier || '';

    let text = '🎲 关';
    let color = '';
    if (auto) {
      color = stagedVisible ? (staged.tierColor || '') : '';
      if (visibility === 'stealth') text = '🎲 暗骰';
      else if (stagedVisible) text = `🎲 ${staged.roll}·${staged.tierShort || staged.tierLabel || '判定'}`;
      else text = '🎲 开';
      if (stagedVisible) {
        groupTitle('dice', `下轮命运骰 ${staged.roll}/100 · ${staged.tierLabel || ''}\n${staged.directive || ''}${staged.anomalyText ? `\n双数异变：${staged.anomalyText}` : ''}`);
      } else {
        groupTitle('dice', '每轮自动 1d100 已开启');
      }
    } else if (stagedVisible) {
      text = `🎲 ${staged.roll}(单)`;
      color = staged.tierColor || '';
      groupTitle('dice', `下轮单次挂骰 ${staged.roll}/100 · ${staged.tierLabel || ''}`);
    } else if (lastRoll != null) {
      text = `🎲 关·上轮${lastReport.diceVisibility === 'stealth' ? '暗' : lastRoll}`;
      groupTitle('dice', '每轮自动掷骰已关闭；显示上轮实际点数');
    } else {
      groupTitle('dice', '每轮自动 1d100 已关闭');
    }
    return { text, color, active: auto };
  }

  function resolveDailyView(args) {
    const { globalSettings = {}, chatState = {}, runtimeData } = args;
    const enabled = chatState.dailyEnabled !== false;
    const blocked = globalSettings.enabled === false || chatState.snoozeTurns > 0 || Boolean(chatState.skipNextTurn);
    const arc = chatState.activeArc;
    const arcActive = Boolean(arc && !arc.paused && globalSettings.enabled !== false && !(chatState.snoozeTurns > 0));
    const mutedByArc = arcActive && (chatState.arcDailyMode || 'coexist_full') === 'arc_only';
    const active = enabled && !blocked && !mutedByArc;
    const staged = chatState.stagedCue;
    const blind = Boolean(chatState.blindMode);
    let text = '🃏 关';
    if (mutedByArc) {
      text = '🃏 链中静音';
    } else if (enabled && blocked) {
      text = '🃏 待唤醒';
    } else if (enabled) {
      if (staged) text = `🃏 ${blind ? '已待命' : clampText(staged.title || '已待命', 6)}`;
      else text = `🃏 ${resolveDailyModeLabel(chatState, runtimeData)}`;
    }
    groupTitle('daily', mutedByArc
      ? '故事链运行中，日常被设为静音（点左段开关一键切回并行并立即启用）'
      : enabled
        ? (staged && !blind ? `下轮待命：${staged.title || ''}` : '日常微导演独立开关')
        : '日常微导演已关闭');
    return { text, active };
  }

  function resolveArcView(args) {
    const { globalSettings = {}, chatState = {} } = args;
    const arc = chatState.activeArc;
    const hasArc = Boolean(arc && Array.isArray(arc.nodes) && arc.nodes.length > 0);
    const paused = Boolean(hasArc && arc.paused);
    const blocked = !globalSettings.enabled || (chatState.snoozeTurns > 0);
    const idx = hasArc ? Math.min((arc.currentNodeIndex || 0) + 1, arc.nodes.length) : 0;
    const nodes = hasArc ? arc.nodes.length : 0;
    const node = hasArc ? (arc.nodes[arc.currentNodeIndex] || arc.nodes[0]) : null;
    const busy = Boolean(hasArc && ['rolling_act', 'judging', 'rerolling_node'].includes(arc.bgStatus));
    const creating = Boolean(getEphemeralState('arcCreationStatus')?.active);

    let text = '📖 无故事链';
    if (!hasArc && creating) text = '📖 构思中…';
    else if (hasArc && paused) text = `📖 暂停 ${idx}/${nodes}`;
    else if (hasArc && busy) text = '📖 续编中…';
    else if (hasArc) text = `📖 ${idx}/${nodes} ${clampText(node?.stage || '推进', 7)}`;

    if (hasArc) {
      groupTitle('arc', `第${arc.actIndex || 1}幕 · 第${idx}/${nodes}节 · ${node?.stage || '推进'}\n目标：${node?.situationGoal || '推进当前局势'}\n点击中段打开审稿室${blocked && !paused ? '（当前受总开关/休眠拦截）' : ''}`);
    } else {
      groupTitle('arc', '当前无活跃故事链，点击中段打开起链面板');
    }
    return { text, active: hasArc && !paused && !blocked, hasArc, paused };
  }

  function groupTitle(key, title) {
    if (!latestBar) return;
    const group = latestBar[key]?.group;
    if (group) group.title = title || '';
  }

  function setSegmentText(btn, key, text) {
    if (!btn) return;
    btn.textContent = busyMap[key] ? '…' : text;
  }

  function applyLatestBar() {
    if (!latestBar || !lastArgs) return;
    const { globalSettings = {}, chatState = {} } = lastArgs;
    latestBar.el.setAttribute('data-fd-theme', globalSettings.theme || 'native');

    if (latestBar.isCapsule) {
      applyCapsuleBar();
      return;
    }

    const diceView = resolveDiceView(lastArgs);
    latestBar.dice.dot.className = `fd-mes-dot${diceView.active ? ' fd-mes-dot-on' : ''}`;
    latestBar.dice.sw.title = diceView.active ? '关闭每轮自动掷骰' : '开启每轮自动掷骰（独立于总开关）';
    latestBar.dice.sw.classList.toggle('fd-mes-off', !diceView.active);
    setSegmentText(latestBar.dice.view, 'dice-view', diceView.text);
    latestBar.dice.view.style.color = diceView.color || '';
    latestBar.dice.view.classList.toggle('fd-mes-dim', !diceView.active && !diceView.color);
    latestBar.dice.roll.style.display = '';
    setSegmentText(latestBar.dice.roll, 'dice-roll', '🔄');

    const dailyView = resolveDailyView(lastArgs);
    latestBar.daily.dot.className = `fd-mes-dot${dailyView.active ? ' fd-mes-dot-on' : ''}`;
    latestBar.daily.sw.title = dailyView.active ? '关闭日常微导演' : '开启日常微导演（自动唤醒休眠/跳过）';
    latestBar.daily.sw.classList.toggle('fd-mes-off', !dailyView.active);
    setSegmentText(latestBar.daily.view, 'daily-view', dailyView.text);
    latestBar.daily.view.classList.toggle('fd-mes-dim', !dailyView.active);
    latestBar.daily.roll.style.display = '';
    setSegmentText(latestBar.daily.roll, 'daily-roll', '🔄');

    const arcView = resolveArcView(lastArgs);
    latestBar.arc.dot.className = `fd-mes-dot${arcView.active ? ' fd-mes-dot-on' : ''}`;
    latestBar.arc.sw.title = arcView.hasArc
      ? (arcView.paused ? '恢复故事链注入' : '暂停故事链注入（保留进度）')
      : '打开起链面板';
    latestBar.arc.sw.classList.toggle('fd-mes-off', !arcView.active);
    setSegmentText(latestBar.arc.view, 'arc-view', arcView.text);
    latestBar.arc.view.classList.toggle('fd-mes-dim', !arcView.hasArc);
    latestBar.arc.roll.style.display = arcView.hasArc ? '' : 'none';
    setSegmentText(latestBar.arc.roll, 'arc-roll', '🔄');

    const blocks = chatState.blocks || {};
    const heat = blocks.edge_tease === 'x1' || blocks.edge_tease === 'x2'
      ? 'edge'
      : blocks.nsfw_play === 'x1' || blocks.nsfw_play === 'x2'
        ? 'nsfw'
        : '';
    latestBar.warnDot.style.display = heat ? 'block' : 'none';
    latestBar.warnDot.className = `fd-mes-warn-dot${heat === 'nsfw' ? ' fd-mes-warn-nsfw' : heat === 'edge' ? ' fd-mes-warn-edge' : ''}`;
  }

  function applyCapsuleBar() {
    if (!latestBar?.capsule || !lastArgs) return;
    const { globalSettings = {}, chatState = {} } = lastArgs;
    const { diceChip, dirChip, warnDot } = latestBar.capsule;
    const visibility = getDiceSettings(globalSettings).visibilityMode;
    const staged = lastArgs.liveInlineRoll || chatState.stagedRoll || lastArgs.armedRoll || null;
    const auto = chatState.diceAutoEveryTurn === true;

    // 左段：物理骰。永远有明确文本（– / 自动 / 暗 / 具体点数）。
    let diceText = '–';
    let diceState = 'off';
    if (visibility === 'stealth' && (auto || staged)) {
      diceText = '暗';
      diceState = 'on';
    } else if (staged?.roll != null) {
      diceText = String(staged.roll);
      diceState = 'on';
    } else if (auto) {
      diceText = '自动';
      diceState = 'on';
    }
    diceChip.textContent = diceText;
    diceChip.dataset.state = diceState;
    diceChip.title = staged?.roll != null && visibility !== 'stealth'
      ? `物理骰待命 ${staged.roll}/100 · ${staged.tierLabel || staged.tierShort || ''}（点击操作）`
      : '物理骰：点击查看 / 开关 / 重roll';

    // 中段：导演。故事链进度 / 暂停 / 休眠 / 日常 / 待命 总有明确文本。
    const snooze = Math.max(0, Number(chatState.snoozeTurns) || 0);
    const arc = chatState.activeArc;
    let dirText = '日常';
    let dirState = chatState.dailyEnabled !== false ? 'on' : 'off';
    let dirTitle = '导演：日常微火花（点击操作）';
    if (globalSettings.enabled === false) {
      dirText = '⏸';
      dirState = 'paused';
      dirTitle = '总开关已关闭';
    } else if (snooze > 0) {
      dirText = '💤';
      dirState = 'paused';
      dirTitle = `休眠中 · 剩 ${snooze} 轮`;
    } else if (arc) {
      const nodes = Math.max(1, arc.nodes?.length || 0);
      const idx = Math.min((arc.currentNodeIndex || 0) + 1, nodes);
      if (arc.paused) {
        dirText = '⏸';
        dirState = 'paused';
      } else {
        dirText = `${arc.actIndex || 1}·${idx}/${nodes}`;
        dirState = 'on';
      }
      dirTitle = `故事链：第 ${arc.actIndex || 1} 幕 · 第 ${idx}/${nodes} 节（点击操作）`;
    } else if (chatState.stagedCue) {
      dirText = '待命';
      dirTitle = '导演：待命卡已就绪（点击操作）';
    }
    dirChip.textContent = dirText;
    dirChip.dataset.state = dirState;
    dirChip.title = dirTitle;

    // 右段：微面板直达，高热时带 5px 警告点。
    const blocks = chatState.blocks || {};
    const heat = blocks.edge_tease === 'x1' || blocks.edge_tease === 'x2'
      || blocks.nsfw_play === 'x1' || blocks.nsfw_play === 'x2';
    warnDot.style.display = heat ? 'block' : 'none';
    warnDot.className = `fd-capsule-warn${heat ? ' fd-capsule-warn-on' : ''}`;
  }

  // ---------- 查看弹层（与历史 L2 共用单例 Popover） ----------

  function diceSpecFromState(args, overrides = {}) {
    const staged = args.chatState?.stagedRoll || args.armedRoll || {};
    return {
      mode: overrides.mode ?? staged.mode ?? 'normal',
      modifier: Number(overrides.modifier ?? staged.modifier ?? 0) || 0,
      intent: overrides.intent ?? staged.intent ?? '',
      scaleId: overrides.scaleId ?? staged.scaleId ?? null,
    };
  }

  function decisionMetaLine(meta) {
    if (!meta) return '';
    if (meta.silence) {
      return '<div class="fd-pop-line">🧠 决策智能静默 · 静默哨兵领先，本轮不打扰剧情</div>';
    }
    if (meta.source === 'decision') {
      const score = Number(meta.score || 0).toFixed(2);
      const sentinel = Number(meta.sentinel || 0).toFixed(2);
      const secs = ((Number(meta.durationMs) || 0) / 1000).toFixed(1);
      return `<div class="fd-pop-line">🧠 决策智选 · 得分 ${score}（哨兵 ${sentinel}）· ${secs}s · 合格池 ${Number(meta.poolSize) || 0} 张（重roll 0ms 瞬切）</div>`;
    }
    if (meta.degraded) {
      return `<div class="fd-pop-line">⚠️ 决策降级：${escapeHtml(meta.reason || '已回退本地洗牌袋')}</div>`;
    }
    return '';
  }

  function openDicePopover(anchorEl) {
    if (!lastArgs) return;
    const { globalSettings = {}, chatState = {}, runtimeData, lastReport } = lastArgs;
    const settings = getDiceSettings(globalSettings);
    const staged = chatState.stagedRoll || lastArgs.armedRoll || null;
    const stagedVisible = Boolean(staged && staged.roll != null && staged.visibility !== 'stealth');
    const scales = listDiceScales(globalSettings, runtimeData);
    const currentScaleId = staged?.scaleId || resolveDiceScaleId(chatState, runtimeData, globalSettings);
    const lastRoll = lastReport?.diceRoll;
    const lastStealth = lastReport?.diceVisibility === 'stealth';

    const nextHtml = stagedVisible
      ? `<div class="fd-pop-big"><span class="fd-num">${staged.roll}/100</span> · ${escapeHtml(staged.tierLabel || staged.tierShort || '')}</div>
         ${staged.directive ? `<div class="fd-pop-quote">${escapeHtml(staged.directive)}</div>` : ''}
         ${staged.anomalyText ? `<div class="fd-muted-note">✨ 双数异变：${escapeHtml(staged.anomalyText)}</div>` : ''}`
      : staged
        ? '<div class="fd-muted-note">🙈 下轮无感暗骰待命，发送瞬间掷点。</div>'
        : '<div class="fd-muted-note">当前没有待命骰。</div>';
    const lastHtml = lastRoll != null
      ? `<div class="fd-pop-line">上轮实际：<span class="fd-num">${lastStealth ? '无感盲掷' : `${lastRoll}/100`}</span>${lastStealth ? '' : ` · ${escapeHtml(lastReport.diceTierShort || lastReport.diceTier || '')}`}</div>
         ${lastReport.diceDirective ? `<div class="fd-pop-quote">${escapeHtml(lastReport.diceDirective)}</div>` : ''}
         ${lastReport.diceAnomaly ? `<div class="fd-muted-note">✨ 异变：${escapeHtml(lastReport.diceAnomaly)}</div>` : ''}`
      : '<div class="fd-muted-note">上轮没有掷骰记录。</div>';

    const body = `
      <div class="fd-pop-section-title">下轮待命</div>
      ${nextHtml}
      <div class="fd-pop-section-title" style="margin-top:6px;">上轮实况</div>
      ${lastHtml}
      <div class="fd-pop-section-title" style="margin-top:6px;">刻度方案</div>
      <select class="fd-input fd-pop-select" data-fd-pop-dice-scale>
        ${scales.map((s) => `<option value="${escapeHtml(s.id)}" ${s.id === currentScaleId ? 'selected' : ''}>${escapeHtml(`${s.icon || '🎲'} ${s.name}`)}</option>`).join('')}
      </select>
      <div class="fd-muted-note">当前模式：${settings.visibilityMode === 'stealth' ? '🙈 无感暗骰' : '👁 明骰'}</div>
      ${decisionMetaLine(lastReport?.dailyDecisionMeta || chatState.stagedCue?.decisionMeta)}
    `;
    const actions = `
      <button type="button" class="fd-btn fd-mini-chip" data-fd-pop-dice-vis>${settings.visibilityMode === 'stealth' ? '👁 切明骰' : '🙈 切无感'}</button>
      <button type="button" class="fd-btn fd-mini-chip" data-fd-pop-dice-reroll>🔄 重roll</button>
      <button type="button" class="fd-btn fd-mini-chip" data-fd-pop-dice-diy>⚙️ DIY档位</button>
    `;

    openFatePopover({
      anchorEl,
      title: '🎲 命运骰',
      bodyHtml: body,
      actionsHtml: actions,
      onMount: (pop, { close }) => {
        pop.querySelector('[data-fd-pop-dice-vis]')?.addEventListener('click', async (e) => {
          e.preventDefault();
          e.stopPropagation();
          await onSetDiceVisibility?.(settings.visibilityMode === 'stealth' ? 'visible' : 'stealth');
          close();
          openDicePopover(anchorEl);
        });
        pop.querySelector('[data-fd-pop-dice-reroll]')?.addEventListener('click', async (e) => {
          e.preventDefault();
          e.stopPropagation();
          await onRerollDice?.();
          close();
          openDicePopover(anchorEl);
        });
        pop.querySelector('[data-fd-pop-dice-scale]')?.addEventListener('change', async (e) => {
          e.stopPropagation();
          await onStageDice?.(diceSpecFromState(lastArgs, { scaleId: e.target.value }));
          close();
          openDicePopover(anchorEl);
        });
        pop.querySelector('[data-fd-pop-dice-diy]')?.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          close();
          onOpenWorkbench?.('dice');
        });
      },
    });
  }

  function openDailyPopover(anchorEl) {
    if (!lastArgs) return;
    const { chatState = {}, lastReport } = lastArgs;
    const staged = chatState.stagedCue;
    const report = lastReport && lastReport.status !== 'never' ? lastReport : null;
    const delivery = report?.deliveryCheck;
    const deliveryText = delivery
      ? (delivery.attached
        ? `✅ 实发包已附着（${escapeHtml(delivery.channel || 'user_tail')}）`
        : '⚠️ 未在最终发包中检测到附着')
      : '暂无实发包校验记录';

    const body = `
      <div class="fd-pop-section-title">本楼实际注入</div>
      <div class="fd-pop-raw">${report?.rawCue ? escapeHtml(report.rawCue) : '<span class="fd-muted-note">本轮没有注入原文</span>'}</div>
      <div class="fd-pop-line">${deliveryText}</div>
      <div class="fd-pop-section-title" style="margin-top:6px;">下轮待命卡</div>
      <div class="fd-pop-raw">${staged?.rawCue ? escapeHtml(staged.rawCue) : '<span class="fd-muted-note">当前没有预抽待命卡</span>'}</div>
      ${staged?.title ? `<div class="fd-pop-line">🎴 ${escapeHtml(staged.title)}</div>` : ''}
      <div class="fd-pop-line">跳过本轮：${chatState.skipNextTurn ? '已跳过' : '未跳过'}</div>
      ${decisionMetaLine(report?.dailyDecisionMeta || staged?.decisionMeta)}
    `;
    const actions = `
      <button type="button" class="fd-btn fd-mini-chip" data-fd-pop-daily-reroll>🔄 换一张</button>
      <button type="button" class="fd-btn fd-mini-chip${chatState.skipNextTurn ? ' fd-btn-warn' : ''}" data-fd-pop-skip>${chatState.skipNextTurn ? '✅ 恢复本轮' : '🚫 跳过本轮'}</button>
    `;
    openFatePopover({
      anchorEl,
      title: '🃏 日常模块',
      bodyHtml: body,
      actionsHtml: actions,
      onMount: (pop, { close }) => {
        pop.querySelector('[data-fd-pop-daily-reroll]')?.addEventListener('click', async (e) => {
          e.preventDefault();
          e.stopPropagation();
          await onRerollDaily?.();
          close();
          openDailyPopover(anchorEl);
        });
        pop.querySelector('[data-fd-pop-skip]')?.addEventListener('click', async (e) => {
          e.preventDefault();
          e.stopPropagation();
          await onToggleSkip?.();
          close();
          openDailyPopover(anchorEl);
        });
      },
    });
  }

  function openDirectorPopover(anchorEl) {
    if (!lastArgs) return;
    const { chatState = {}, lastReport } = lastArgs;
    const arc = chatState.activeArc;
    const dailyView = resolveDailyView(lastArgs);
    const arcView = resolveArcView(lastArgs);
    const staged = chatState.stagedCue;
    const arcMeta = arc
      ? `<div class="fd-pop-line">📖 ${escapeHtml(arcView.text)}${arc.bgStatusText ? ` · ${escapeHtml(arc.bgStatusText)}` : ''}</div>
         <div class="fd-muted-note">第 ${arc.actIndex || 1} 幕 · 第 ${Math.min((arc.currentNodeIndex || 0) + 1, arc.nodes?.length || 1)}/${arc.nodes?.length || 1} 节${arc.paused ? ' · 已暂停' : ''}</div>`
      : '<div class="fd-pop-line">📖 当前没有活跃故事链</div>';
    const body = `
      <div class="fd-pop-section-title">日常微导演</div>
      <div class="fd-pop-line">${escapeHtml(dailyView.text)} · 待命卡：${escapeHtml(staged?.title || '无')}</div>
      <div class="fd-pop-section-title" style="margin-top:6px;">故事链</div>
      ${arcMeta}
      <div class="fd-pop-section-title" style="margin-top:6px;">链中日常档位</div>
      <div class="fd-row" style="gap:3px;flex-wrap:wrap;">
        ${[['coexist_full', '并行开'], ['coexist_l1', '仅L1'], ['arc_only', '链中静音']].map(([val, label]) => `<button type="button" class="fd-btn fd-mini-chip${(chatState.arcDailyMode || 'coexist_full') === val ? ' fd-btn-primary' : ''}" data-fd-pop-arc-daily="${val}">${label}</button>`).join('')}
      </div>
      ${decisionMetaLine(lastReport?.dailyDecisionMeta)}
    `;
    const actions = `
      <button type="button" class="fd-btn fd-mini-chip" data-fd-pop-daily-toggle>${chatState.dailyEnabled !== false ? '关闭日常' : '开启日常'}</button>
      <button type="button" class="fd-btn fd-mini-chip" data-fd-pop-daily-reroll>🔄 换卡</button>
      <button type="button" class="fd-btn fd-mini-chip" data-fd-pop-arc-toggle>${arc?.paused ? '▶️ 恢复故事链' : '⏸️ 暂停故事链'}</button>
      ${arc ? '<button type="button" class="fd-btn fd-mini-chip" data-fd-pop-arc-reroll>🔄 重roll本节</button>' : ''}
      <button type="button" class="fd-btn fd-mini-chip" data-fd-pop-arc-review>📖 审稿室</button>
    `;
    openFatePopover({
      anchorEl,
      title: '🎭 导演控制',
      bodyHtml: body,
      actionsHtml: actions,
      onMount: (pop, { close }) => {
        const bindAction = (selector, fn) => {
          pop.querySelector(selector)?.addEventListener('click', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            await fn?.();
            close();
          });
        };
        bindAction('[data-fd-pop-daily-toggle]', onToggleDaily);
        bindAction('[data-fd-pop-daily-reroll]', onRerollDaily);
        bindAction('[data-fd-pop-arc-toggle]', onToggleArc);
        bindAction('[data-fd-pop-arc-reroll]', onRerollArc);
        for (const btn of pop.querySelectorAll('[data-fd-pop-arc-daily]')) {
          btn.addEventListener('click', async (e) => {
            e.stopPropagation();
            await onSetArcDailyMode?.(btn.getAttribute('data-fd-pop-arc-daily'));
            close();
          });
        }
        pop.querySelector('[data-fd-pop-arc-review]')?.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          close();
          onOpenArcReview?.();
        });
      },
    });
  }

  // ---------- 对外接口 ----------

  function update(args = {}) {
    lastArgs = args;
    syncLatest();
  }

  function ensureMounted() {
    if (!lastArgs) {
      syncLatest();
      return getAnchorElement();
    }
    update(lastArgs);
    return getAnchorElement();
  }

  function triggerPulse() {
    const target = latestBar?.palette || emptyBtn;
    if (!target) return;
    target.classList.remove('fd-pulse');
    void target.offsetWidth;
    target.classList.add('fd-pulse');
    clearTimeout(pulseTimer);
    pulseTimer = setTimeout(() => target.classList.remove('fd-pulse'), 850);
  }

  function getAnchorElement() {
    return latestBar?.palette || latestBar?.capsule?.panelBtn || emptyBtn || null;
  }

  function destroy() {
    clearTimeout(pulseTimer);
    removeLatestBar();
    removeEmptyEntry();
    closeMessageBadgePopover();
  }

  return {
    ensureMounted,
    update,
    triggerPulse,
    getAnchorElement,
    destroy,
  };
}
