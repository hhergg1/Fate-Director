import { MODULE_ORDER } from '../constants.js';
import { describeArmedRoll, getDiceSettings } from '../diceEngine.js';
import { closeMessageBadgePopover } from './messageBadge.js';
import { findLatestChatMessage } from './dom.js';
import { getEphemeralState } from '../core/store.js';
import { formatArcCapsule } from '../scheduling.js';

function clampText(value, max) {
  const chars = Array.from(String(value ?? '').replace(/\s+/g, ' ').trim());
  if (chars.length <= max) return chars.join('');
  return `${chars.slice(0, max).join('')}…`;
}

function resolveDailyModeLabel(chatState, runtimeData) {
  const blocks = chatState?.blocks || {};
  const activeEntries = MODULE_ORDER.filter((m) => ['x1', 'x2', 'x3'].includes(blocks[m.id]));
  if (activeEntries.length === 0) return '全随机';
  const presetId = chatState?.activePresetId || '';
  const preset = (runtimeData?.diceAndPresets?.presets || []).find((p) => p.id === presetId || p.name === presetId);
  if (preset?.name) return clampText(preset.name, 6);
  if (activeEntries.length === 1) return clampText(activeEntries[0].short || activeEntries[0].name, 6);
  return `混搭×${activeEntries.length}`;
}

function stopEvent(e) {
  e.preventDefault();
  e.stopPropagation();
}

export function createStatusBadge({
  onTogglePanel,
  onOpenPanelTab,
  onToggleDiceAuto,
  onRerollDice,
  onTogglePlayerDice,
  onToggleEventDice,
  onRerollEventDice,
  onClearEventDice,
  onManualDailyRoll,
  onToggleDaily,
  onToggleArc,
  onOpenArcPanel,
  onClearDice,
  onCancelArmedDaily,
  onSetArcDailyMode,
}) {
  let lastArgs = null;
  let latestBar = null;
  let emptyBtn = null;
  let pulseTimer = null;
  let toastTimer = null;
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
    sw.addEventListener('click', async (e) => {
      stopEvent(e);
      if (key === 'dice') {
        const enabled = await runAction('dice-switch', onTogglePlayerDice);
        showToast(enabled ? '🎲 玩家行动骰已开启' : '🎲 玩家行动骰已关闭');
      } else if (key === 'daily') {
        const arc = lastArgs?.chatState?.activeArc;
        const arcActive = Boolean(arc && !arc.paused && lastArgs?.globalSettings?.enabled !== false && !(lastArgs?.chatState?.snoozeTurns > 0));
        const mutedByArc = arcActive && (lastArgs?.chatState?.arcDailyMode || 'coexist_full') === 'arc_only';
        await runAction('daily-switch', mutedByArc ? () => onSetArcDailyMode?.('coexist_full') : onToggleDaily);
        const cs = lastArgs?.chatState || {};
        showToast(mutedByArc
          ? '📖 已切回日常并行'
          : Number(cs.snoozeTurns) > 0
            ? `💤 休眠中：还剩 ${Number(cs.snoozeTurns)} 轮`
            : cs.skipNextTurn
              ? '⏭️ 已跳过下轮'
              : cs.dailyEnabled === false ? '🃏 日常已关闭' : '🃏 日常已开启');
      } else {
        await runAction('arc-switch', () => {
          const hasArc = Boolean(lastArgs?.chatState?.activeArc?.nodes?.length);
          return hasArc ? onToggleArc?.() : onOpenArcPanel?.(viewBtn);
        });
        if (lastArgs?.chatState?.activeArc) {
          showToast(lastArgs.chatState.activeArc.paused ? '📖 故事链已暂停' : '📖 故事链已恢复');
        }
      }
    });

    const viewBtn = document.createElement('button');
    viewBtn.type = 'button';
    viewBtn.className = 'fd-mes-seg fd-mes-view';
    viewBtn.addEventListener('click', (e) => {
      stopEvent(e);
      if (key === 'arc') {
        const hasArc = Boolean(lastArgs?.chatState?.activeArc?.nodes?.length);
        if (!hasArc) {
          onOpenArcPanel?.(viewBtn);
          return;
        }
      }
      // 胶囊文字主体只负责「打开 / 切换到对应 Tab」，绝不顺带重抽。
      onOpenPanelTab?.(viewBtn, key === 'daily' ? 'vibe' : key);
    });

    group.appendChild(sw);
    group.appendChild(viewBtn);

    // 事件骰：与玩家骰并列的第二段 [x] 🌍，独立启停。
    let eventSw = null;
    let eventDot = null;
    let eventView = null;
    if (key === 'dice') {
      eventSw = document.createElement('button');
      eventSw.type = 'button';
      eventSw.className = 'fd-mes-seg fd-mes-switch fd-mes-event-switch';
      eventSw.setAttribute('aria-label', '客观事件骰开关');
      eventDot = document.createElement('span');
      eventDot.className = 'fd-mes-dot';
      eventSw.appendChild(eventDot);
      eventSw.addEventListener('click', async (e) => {
        stopEvent(e);
        const enabled = await runAction('event-dice-switch', onToggleEventDice);
        showToast(enabled ? '🌍 客观事件骰已开启' : '🌍 客观事件骰已关闭');
      });
      eventView = document.createElement('button');
      eventView.type = 'button';
      eventView.className = 'fd-mes-seg fd-mes-view fd-mes-event-view';
      eventView.addEventListener('click', (e) => {
        stopEvent(e);
        onOpenPanelTab?.(eventView, 'dice');
      });
      // 此刻 roll / cancel 尚未创建：直接追加即可保证顺序为 [玩家][事件][🎲][✕]。
      group.appendChild(eventSw);
      group.appendChild(eventView);
    }

    // 重抽与取消就近归属：按钮必须在自己的胶囊内部，绝不再做全局孤立按钮。
    let rollBtn = null;
    let cancelBtn = null;
    if (key === 'dice' || key === 'daily') {
      rollBtn = document.createElement('button');
      rollBtn.type = 'button';
      rollBtn.className = 'fd-mes-seg fd-mes-roll';
      rollBtn.textContent = '🔄';
      rollBtn.addEventListener('click', async (e) => {
        stopEvent(e);
        if (key === 'dice') {
          const settings = getDiceSettings(lastArgs?.globalSettings || {});
          const results = [];
          if (settings.playerDiceEnabled !== false) results.push(await runAction('topbar-dice-roll', onRerollDice));
          if (settings.eventDiceEnabled === true) results.push(await runAction('topbar-event-roll', onRerollEventDice));
          const res = results.find(Boolean);
          if (res) {
            const label = res.track === 'event' ? '🌍 事件骰' : '🎲 玩家骰';
            showToast(res.visibility === 'stealth' || res.roll == null
              ? `${label} 下轮已挂起：暗骰`
              : `${label} 下轮已挂起：${res.roll} ${res.tierShort || ''}`.trim());
          }
        } else {
          const res = await runAction('topbar-daily-roll', onManualDailyRoll);
          if (res) showToast(`🃏 下轮已挂起：${res.title || '已抽到新卡'}`);
        }
      });

      cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'fd-mes-seg fd-mes-cancel';
      cancelBtn.textContent = '✕';
      cancelBtn.addEventListener('click', async (e) => {
        stopEvent(e);
        if (key === 'dice') {
          await runAction('topbar-dice-cancel', onClearDice);
          await runAction('topbar-event-cancel', onClearEventDice);
          showToast('已取消下轮挂起骰点');
        } else {
          await runAction('topbar-daily-cancel', onCancelArmedDaily);
          showToast('已取消下轮挂起日常卡');
        }
      });
      group.appendChild(rollBtn);
      group.appendChild(cancelBtn);
    }
    return { group, sw, dot, view: viewBtn, eventSw, eventDot, eventView, roll: rollBtn, cancel: cancelBtn };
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

    // 三引擎胶囊各自就近承载自己的重抽 / 取消；不再保留任何全局孤立手抽按钮。
    el.appendChild(dice.group);
    el.appendChild(daily.group);
    el.appendChild(arc.group);
    el.appendChild(palette);

    return { el, dice, daily, arc, palette, warnDot };
  }

  async function runAction(key, fn) {
    if (!fn || busyMap[key]) return undefined;
    busyMap[key] = true;
    applyLatestBar();
    let result;
    try {
      result = await fn();
    } catch (err) {
      console.warn('[FateDirector] Control action failed:', err);
    } finally {
      busyMap[key] = false;
      applyLatestBar();
    }
    return result;
  }

  /** 顶栏轻提示：fixed 定位只用 top，绝不写 bottom / inset。 */
  function showToast(text) {
    if (!text || typeof document === 'undefined' || !document.body) return;
    document.querySelectorAll?.('.fd-toast').forEach?.((node) => node.remove());
    const node = document.createElement('div');
    node.className = 'fd-toast';
    node.setAttribute('role', 'status');
    node.textContent = String(text);
    document.body.appendChild(node);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.remove(), 2000);
  }

  // 酒馆会把 #message_template 的 innerHTML 克隆进每一层消息：
  // 一旦控制条被挂进模板，就会无限复制出无事件的死壳，必须主动清理。
  function purgeTemplateControls() {
    if (typeof document === 'undefined') return;
    const template = typeof document.getElementById === 'function'
      ? document.getElementById('message_template')
      : document.querySelector('#message_template');
    template?.querySelectorAll?.('.fd-mes-controls')?.forEach?.((node) => node.remove());
  }

  function syncLatest() {
    if (typeof document === 'undefined') return;
    purgeTemplateControls();
    const latest = findLatestChatMessage();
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
    purgeTemplateControls();
    if (
      latestBar
      && latestBar.id === latest.id
      && latestBar.el.isConnected
      && latest.el.contains(latestBar.el)
    ) {
      return;
    }
    removeLatestBar();

    const bar = createLatestBar();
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
    latestBar = { ...bar, id: latest.id, mesEl: latest.el };
  }

  function removeLatestBar() {
    if (typeof document !== 'undefined') {
      document.querySelectorAll('.fd-mes-controls').forEach((node) => node.remove());
    }
    latestBar = null;
  }

  function ensureEmptyEntry() {
    if (typeof document === 'undefined') return;
    // 用真实楼层判定：隐藏模板 #message_template 里的 .mes[mesid=""] 不算消息。
    if (findLatestChatMessage()) {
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
    emptyBtn.title = 'Fate Director（当前为空存档：点这里查看 3 步上手并起链）';
    emptyBtn.setAttribute('aria-label', '打开 Fate Director 微面板与 3 步上手引导');
    emptyBtn.textContent = '🎨 上手';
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
    const { globalSettings = {}, chatState = {}, runtimeData, lastReport, inFlight } = args;
    const settings = getDiceSettings(globalSettings);
    const playerEnabled = settings.playerDiceEnabled !== false;
    const eventEnabled = settings.eventDiceEnabled === true;
    // 玩家主动挂起的手掷骰：只锁点数，档位按当前难度 / 风味实时解析。
    const playerArmed = describeArmedRoll(chatState.stagedRoll || args.armedRoll, chatState, runtimeData, globalSettings);
    const eventArmed = describeArmedRoll(args.armedEventRoll, chatState, runtimeData, globalSettings);
    const lastRoll = lastReport?.diceRoll ?? null;
    const lastStealth = lastReport?.diceVisibility === 'stealth';
    const lastEvent = lastReport?.eventDiceRoll ?? null;
    const lastEventStealth = lastReport?.eventDiceVisibility === 'stealth';
    const both = playerEnabled && eventEnabled;

    const playerNum = !playerEnabled
      ? null
      : playerArmed
        ? (playerArmed.stealth ? '🙈' : String(playerArmed.roll ?? '?'))
        : lastRoll != null
          ? (lastStealth ? '🙈' : String(lastRoll))
          : null;
    const playerShort = playerArmed
      ? (playerArmed.stealth ? '暗骰' : playerArmed.tierShort)
      : lastStealth ? '盲掷' : (lastReport?.diceTierShort || lastReport?.diceTier || '');
    const playerColor = playerArmed
      ? playerArmed.tierColor
      : lastRoll != null && !lastStealth ? (lastReport?.diceTierColor || '') : '';

    const eventNum = !eventEnabled
      ? null
      : eventArmed
        ? (eventArmed.stealth ? '🙈' : String(eventArmed.roll ?? '?'))
        : lastEvent != null
          ? (lastEventStealth ? '🙈' : String(lastEvent))
          : null;
    const eventShort = eventArmed
      ? (eventArmed.stealth ? '暗骰' : eventArmed.tierShort)
      : lastEventStealth ? '盲掷' : (lastReport?.eventDiceTierShort || lastReport?.eventDiceTier || '');
    const eventColor = eventArmed
      ? eventArmed.tierColor
      : lastEvent != null && !lastEventStealth ? (lastReport?.eventDiceTierColor || '') : '';

    const playerText = `🎲${playerNum != null ? ` ${playerNum}` : ''}${!both && playerNum != null && playerShort ? `·${playerShort}` : ''}`;
    const eventText = `🌍${eventNum != null ? ` ${eventNum}` : ''}${!both && eventNum != null && eventShort ? `·${eventShort}` : ''}`;

    groupTitle('dice', [
      playerEnabled
        ? `玩家行动骰：${playerArmed ? `下轮已挂起 ${playerArmed.roll ?? '暗骰'} · ${playerArmed.tierLabel}` : lastRoll != null ? `本轮 ${lastRoll}/100 · ${lastReport.diceTier || ''}` : `已开启（${settings.playerDiceDifficulty}）`}`
        : '玩家行动骰已关闭',
      eventEnabled
        ? `客观事件骰：${eventArmed ? `下轮已挂起 ${eventArmed.roll ?? '暗骰'} · ${eventArmed.tierLabel}` : lastEvent != null ? `本轮 ${lastEvent}/100 · ${lastReport.eventDiceTier || ''}` : `已开启（${settings.eventDiceDifficulty}）`}`
        : '客观事件骰已关闭',
      '点 [x] 图标启停对应轨道；点文字打开命运骰 Tab',
    ].join('\n'));

    return {
      player: { enabled: playerEnabled, text: playerText, color: playerColor, armed: Boolean(playerArmed) },
      event: { enabled: eventEnabled, text: eventText, color: eventColor, armed: Boolean(eventArmed) },
      active: playerEnabled || eventEnabled,
      armed: Boolean(playerArmed || eventArmed),
      armedPlayer: Boolean(playerArmed),
      armedEvent: Boolean(eventArmed),
      both,
    };
  }

  function resolveDailyView(args) {
    const { globalSettings = {}, chatState = {}, runtimeData, lastReport, inFlight } = args;
    const enabled = chatState.dailyEnabled !== false;
    const blocked = globalSettings.enabled === false || chatState.snoozeTurns > 0 || Boolean(chatState.skipNextTurn);
    const arc = chatState.activeArc;
    const arcActive = Boolean(arc && !arc.paused && globalSettings.enabled !== false && !(chatState.snoozeTurns > 0));
    const mutedByArc = arcActive && (chatState.arcDailyMode || 'coexist_full') === 'arc_only';
    const active = enabled && !blocked && !mutedByArc;
    // 玩家主动挂起的下轮日常卡：内容已知，直接翻牌展示。
    const armedDaily = args.armedDailyCue || null;
    let text = '🃏 关';
    let title = '日常微导演已关闭';
    if (inFlight) {
      text = armedDaily ? '🃏 演算中·用挂起' : '🃏 演算中';
      title = armedDaily ? `本轮演算中 · 使用已挂起：${armedDaily.title || ''}` : '本轮演算中：回复落地后揭晓';
    } else if (armedDaily) {
      text = `🃏 下轮·${clampText(armedDaily.title || '已挂起', 6)}`;
      title = `下轮已挂起：${armedDaily.title || ''}（${armedDaily.moduleName || ''}）${armedDaily.lens?.name ? ` · 副透镜 ${armedDaily.lens.name}` : ''}`;
    } else if (Number(chatState.snoozeTurns) > 0) {
      text = `💤 休眠 ${Number(chatState.snoozeTurns)}`;
      title = `日常与故事链休眠中（还剩 ${Number(chatState.snoozeTurns)} 轮）· 点左段开关立即唤醒`;
    } else if (chatState.skipNextTurn) {
      text = '⏭️ 跳过下轮';
      title = '已挂起：跳过下轮 · 点左段开关取消';
    } else if (mutedByArc) {
      text = '🃏 链中静音';
      title = '故事链运行中，日常被设为静音（点左段开关一键切回并行并立即启用）';
    } else if (enabled && blocked) {
      text = '🃏 已暂停';
      title = '总开关已关闭 · 点左段开关重新开启';
    } else if (enabled) {
      if (lastReport && lastReport.status !== 'never') {
        if (lastReport.status === 'injected') {
          text = `🃏 ${clampText(lastReport.summaryTitle || '本轮生效', 6)}`;
          title = `本轮生效：${lastReport.summaryTitle || '已注入'}`;
        } else if (lastReport.dailyDecisionMeta?.silence) {
          text = '🃏 本轮静默';
          title = '本轮判断为不宜插话（自然推进）';
        } else {
          text = '🃏 本轮未插话';
          title = `本轮未插话：${lastReport.reasonText || lastReport.status || '自然推进'}`;
        }
      } else {
        text = `🃏 ${resolveDailyModeLabel(chatState, runtimeData)}`;
        title = '尚未开局 · 发送消息后随机判定';
      }
    }
    groupTitle('daily', title);
    return { text, active, armed: Boolean(armedDaily) };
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
    // 起链进度是纯过程状态，存在瞬时 store（不落盘），绝不能读已废弃的 chatState 字段。
    const creating = Boolean(getEphemeralState('arcCreationStatus')?.active);

    // 迷雾模式只暴露进度数字；幕间休整时给出专用提示。
    const fog = globalSettings.arcFogCapsule === true;
    const rest = Math.max(0, Number(chatState.arcCooldownRemaining) || 0);
    const text = formatArcCapsule({
      idx, nodes, stage: clampText(node?.stage || '推进', 7), fog, rest,
      paused, busy, creating, hasArc,
    });

    if (hasArc) {
      groupTitle('arc', `第${arc.actIndex || 1}幕 · 第${idx}/${nodes}节 · ${node?.stage || '推进'}\n目标：${node?.situationGoal || '推进当前局势'}\n点击中段打开剧本大纲${blocked && !paused ? '（当前受总开关/休眠拦截）' : ''}`);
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

    const diceView = resolveDiceView(lastArgs);
    latestBar.dice.dot.className = `fd-mes-dot${diceView.player.enabled ? ' fd-mes-dot-on' : ''}`;
    latestBar.dice.sw.title = diceView.player.enabled ? '关闭玩家行动骰' : '开启玩家行动骰';
    latestBar.dice.sw.classList.toggle('fd-mes-off', !diceView.player.enabled);
    setSegmentText(latestBar.dice.view, 'dice-view', diceView.player.text);
    latestBar.dice.view.style.color = diceView.player.color || '';
    latestBar.dice.view.classList.toggle('fd-mes-dim', !diceView.player.enabled);
    latestBar.dice.view.classList.toggle('fd-mes-armed', diceView.armedPlayer);
    latestBar.dice.view.classList.toggle('fd-mes-track-off', !diceView.player.enabled);
    if (latestBar.dice.eventSw) {
      latestBar.dice.eventDot.className = `fd-mes-dot${diceView.event.enabled ? ' fd-mes-dot-on' : ''}`;
      latestBar.dice.eventSw.title = diceView.event.enabled ? '关闭客观事件骰' : '开启客观事件骰';
      latestBar.dice.eventSw.classList.toggle('fd-mes-off', !diceView.event.enabled);
      setSegmentText(latestBar.dice.eventView, 'event-dice-view', diceView.event.text);
      latestBar.dice.eventView.style.color = diceView.event.color || '';
      latestBar.dice.eventView.classList.toggle('fd-mes-dim', !diceView.event.enabled);
      latestBar.dice.eventView.classList.toggle('fd-mes-armed', diceView.armedEvent);
      latestBar.dice.eventView.classList.toggle('fd-mes-track-off', !diceView.event.enabled);
    }
    if (latestBar.dice.roll) {
      latestBar.dice.roll.title = diceView.armed ? '重掷下轮骰（必换新点数）' : '手掷下轮骰';
      latestBar.dice.roll.classList.toggle('fd-mes-armed', diceView.armed);
      latestBar.dice.roll.style.display = diceView.active ? '' : 'none';
    }
    if (latestBar.dice.cancel) {
      latestBar.dice.cancel.style.display = diceView.armed ? '' : 'none';
      latestBar.dice.cancel.title = '取消下轮挂起骰点';
    }

    const dailyView = resolveDailyView(lastArgs);
    const dailySnoozed = Number(chatState.snoozeTurns) > 0;
    const dailySkipped = Boolean(chatState.skipNextTurn);
    latestBar.daily.dot.className = `fd-mes-dot${dailyView.active ? ' fd-mes-dot-on' : ''}${dailySnoozed ? ' fd-mes-dot-sleep' : ''}${dailySkipped ? ' fd-mes-dot-skip' : ''}`;
    latestBar.daily.sw.title = dailySnoozed
      ? `休眠中（还剩 ${Number(chatState.snoozeTurns)} 轮）：点击立即唤醒`
      : dailySkipped
        ? '已跳过下轮：点击取消并恢复日常'
        : dailyView.active ? '关闭日常微导演' : '开启日常微导演（自动唤醒休眠/跳过）';
    latestBar.daily.sw.classList.toggle('fd-mes-off', !dailyView.active);
    setSegmentText(latestBar.daily.view, 'daily-view', dailyView.text);
    latestBar.daily.view.classList.toggle('fd-mes-dim', !dailyView.active);
    latestBar.daily.view.classList.toggle('fd-mes-armed', Boolean(dailyView.armed));
    if (latestBar.daily.roll) {
      latestBar.daily.roll.title = dailyView.armed ? '重抽下轮日常卡（必换新卡）' : '手抽下轮日常卡';
      latestBar.daily.roll.classList.toggle('fd-mes-armed', Boolean(dailyView.armed));
    }
    if (latestBar.daily.cancel) {
      latestBar.daily.cancel.style.display = dailyView.armed ? '' : 'none';
      latestBar.daily.cancel.title = '取消下轮挂起日常卡';
    }

    const arcView = resolveArcView(lastArgs);
    latestBar.arc.dot.className = `fd-mes-dot${arcView.active ? ' fd-mes-dot-on' : ''}`;
    latestBar.arc.sw.title = arcView.hasArc
      ? (arcView.paused ? '恢复故事链注入' : '暂停故事链注入（保留进度）')
      : '打开起链面板';
    latestBar.arc.sw.classList.toggle('fd-mes-off', !arcView.active);
    setSegmentText(latestBar.arc.view, 'arc-view', arcView.text);
    latestBar.arc.view.classList.toggle('fd-mes-dim', !arcView.hasArc);

    const blocks = chatState.blocks || {};
    const heat = ['x1', 'x2', 'x3'].includes(blocks.edge_tease)
      ? 'edge'
      : ['x1', 'x2', 'x3'].includes(blocks.nsfw_play)
        ? 'nsfw'
        : '';
    latestBar.warnDot.style.display = heat ? 'block' : 'none';
    latestBar.warnDot.className = `fd-mes-warn-dot${heat === 'nsfw' ? ' fd-mes-warn-nsfw' : heat === 'edge' ? ' fd-mes-warn-edge' : ''}`;
  }

  // ---------- 对外接口 ----------

  function update(args = {}) {
    lastArgs = args;
    syncLatest();
  }

  function ensureMounted() {
    purgeTemplateControls();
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
    return latestBar?.palette || emptyBtn || null;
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
