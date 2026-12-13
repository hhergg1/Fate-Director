import { MODULE_ORDER } from '../constants.js';
import {
  describeArmedRoll,
  getDiceSettings,
  listDiceScales,
  resolveDiceScaleId,
} from '../diceEngine.js';
import { closeMessageBadgePopover, openFatePopover } from './messageBadge.js';
import { escapeHtml, findLatestChatMessage } from './dom.js';
import { getEphemeralState } from '../core/store.js';
import { formatArcCapsule, resolveManualRollMode } from '../scheduling.js';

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

function stopEvent(e) {
  e.preventDefault();
  e.stopPropagation();
}

export function createStatusBadge({
  onTogglePanel,
  onToggleDiceAuto,
  onRerollDice,
  onManualDailyRoll,
  onToggleDaily,
  onRerollDaily,
  onToggleArc,
  onOpenArcReview,
  onOpenArcPanel,
  onSetDiceVisibility,
  onStageDice,
  onClearDice,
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

    group.appendChild(sw);
    group.appendChild(viewBtn);
    return { group, sw, dot, view: viewBtn };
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

    // 唯一的「手抽 / 手掷下轮」按钮：职责随日常 / 骰子状态切换，与故事链彻底解绑。
    const manualGroup = document.createElement('div');
    manualGroup.className = 'fd-mes-group fd-mes-manual';
    const manual = document.createElement('button');
    manual.type = 'button';
    manual.className = 'fd-mes-seg fd-mes-roll';
    manual.textContent = '🔄';
    manual.addEventListener('click', (e) => {
      stopEvent(e);
      const mode = resolveManualRollMode({
        chatState: lastArgs?.chatState || {},
        globalSettings: lastArgs?.globalSettings || {},
        armedRoll: lastArgs?.armedRoll,
      });
      if (mode === 'daily') runAction('manual-daily', onManualDailyRoll);
      else if (mode === 'dice') runAction('manual-dice', onRerollDice);
    });
    manualGroup.appendChild(manual);

    el.appendChild(dice.group);
    el.appendChild(daily.group);
    el.appendChild(arc.group);
    el.appendChild(manualGroup);
    el.appendChild(palette);

    return { el, dice, daily, arc, manual, manualGroup, palette, warnDot };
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
    const { globalSettings = {}, chatState = {}, runtimeData, lastReport, inFlight } = args;
    const auto = chatState.diceAutoEveryTurn === true;
    const lastRoll = lastReport?.diceRoll ?? null;
    const lastShort = lastReport?.diceTierShort || lastReport?.diceTier || '';
    const lastStealth = lastReport?.diceVisibility === 'stealth';
    // 玩家主动挂起的手掷骰：只锁点数，档位按当前激活刻度实时解析。
    const armed = describeArmedRoll(chatState.stagedRoll || args.armedRoll, chatState, runtimeData, globalSettings);

    let text = '🎲 关';
    let color = '';
    if (inFlight) {
      // 在途回合只显示非剧透状态：系统现场抽取的内容绝不提前露出；
      // 但玩家自己挂起的点数属于已知信息，允许以简短状态延续显示，避免闪烁消失。
      text = armed && inFlight.armedUsedRoll != null ? `🎲 演算中 · 挂起 ${inFlight.armedUsedRoll}` : '🎲 演算中';
    } else if (armed) {
      text = armed.stealth ? '🎲 下轮已挂 · 暗骰' : `🎲 下轮已定 · ${armed.roll} ${armed.tierShort}`;
      color = armed.stealth ? '' : armed.tierColor;
    } else if (lastRoll != null) {
      text = lastStealth ? '🎲 本轮盲掷' : `🎲 本轮${lastRoll}·${lastShort || '判定'}`;
      color = lastStealth ? '' : (lastReport.diceTierColor || '');
    } else if (auto) {
      text = '🎲 每轮自动';
    }
    groupTitle('dice', inFlight
      ? (armed && inFlight.armedUsedRoll != null ? `本轮演算中 · 使用已挂起 ${inFlight.armedUsedRoll}：回复落地后揭晓其余内容` : '本轮演算中：回复落地后揭晓')
      : armed
        ? (armed.stealth ? '下轮已挂起暗骰：落地后揭晓' : `下轮已挂起：${armed.roll}/100 · ${armed.tierLabel}（${armed.scaleName}）\n点开可重掷或取消`)
        : lastRoll != null
          ? `本轮结果：${lastStealth ? '无感盲掷' : `${lastRoll}/100 · ${lastReport.diceTier || ''}`}${lastReport.diceAnomaly ? `（异变：${lastReport.diceAnomaly}）` : ''}`
          : auto ? '每轮自动 1d100：发送时现场判定' : '每轮自动 1d100 已关闭');
    return { text, color, active: auto, armed: Boolean(armed) };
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
    } else if (mutedByArc) {
      text = '🃏 链中静音';
      title = '故事链运行中，日常被设为静音（点左段开关一键切回并行并立即启用）';
    } else if (enabled && blocked) {
      text = '🃏 待唤醒';
      title = chatState.skipNextTurn ? '已挂起：跳过下轮' : '已休眠或总开关关闭';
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

    const diceView = resolveDiceView(lastArgs);
    latestBar.dice.dot.className = `fd-mes-dot${diceView.active ? ' fd-mes-dot-on' : ''}`;
    latestBar.dice.sw.title = diceView.active ? '关闭每轮自动掷骰' : '开启每轮自动掷骰（独立于总开关）';
    latestBar.dice.sw.classList.toggle('fd-mes-off', !diceView.active);
    setSegmentText(latestBar.dice.view, 'dice-view', diceView.text);
    latestBar.dice.view.style.color = diceView.color || '';
    latestBar.dice.view.classList.toggle('fd-mes-dim', !diceView.active && !diceView.color);
    latestBar.dice.view.classList.toggle('fd-mes-armed', Boolean(diceView.armed));

    const dailyView = resolveDailyView(lastArgs);
    latestBar.daily.dot.className = `fd-mes-dot${dailyView.active ? ' fd-mes-dot-on' : ''}`;
    latestBar.daily.sw.title = dailyView.active ? '关闭日常微导演' : '开启日常微导演（自动唤醒休眠/跳过）';
    latestBar.daily.sw.classList.toggle('fd-mes-off', !dailyView.active);
    setSegmentText(latestBar.daily.view, 'daily-view', dailyView.text);
    latestBar.daily.view.classList.toggle('fd-mes-dim', !dailyView.active);
    latestBar.daily.view.classList.toggle('fd-mes-armed', Boolean(dailyView.armed));

    // 纯故事链模式（日常与骰子全关）或总开关关闭时，直接隐藏手抽按钮。
    const manualMode = resolveManualRollMode({ chatState, globalSettings, armedRoll: lastArgs?.armedRoll });
    latestBar.manualGroup.style.display = manualMode === 'hidden' ? 'none' : '';
    latestBar.manual.title = manualMode === 'daily' ? '手抽 / 重抽下一轮日常卡' : '手掷 / 重掷下一轮命运骰';
    latestBar.manual.classList.toggle('fd-mes-armed', Boolean(chatState.stagedRoll || lastArgs?.armedRoll || lastArgs?.armedDailyCue));

    const arcView = resolveArcView(lastArgs);
    latestBar.arc.dot.className = `fd-mes-dot${arcView.active ? ' fd-mes-dot-on' : ''}`;
    latestBar.arc.sw.title = arcView.hasArc
      ? (arcView.paused ? '恢复故事链注入' : '暂停故事链注入（保留进度）')
      : '打开起链面板';
    latestBar.arc.sw.classList.toggle('fd-mes-off', !arcView.active);
    setSegmentText(latestBar.arc.view, 'arc-view', arcView.text);
    latestBar.arc.view.classList.toggle('fd-mes-dim', !arcView.hasArc);

    const blocks = chatState.blocks || {};
    const heat = blocks.edge_tease === 'x1' || blocks.edge_tease === 'x2'
      ? 'edge'
      : blocks.nsfw_play === 'x1' || blocks.nsfw_play === 'x2'
        ? 'nsfw'
        : '';
    latestBar.warnDot.style.display = heat ? 'block' : 'none';
    latestBar.warnDot.className = `fd-mes-warn-dot${heat === 'nsfw' ? ' fd-mes-warn-nsfw' : heat === 'edge' ? ' fd-mes-warn-edge' : ''}`;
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
      return '<div class="fd-pop-line">🧠 本轮判断为「不宜插话」，不打扰剧情</div>';
    }
    if (meta.source === 'decision') {
      const score = Number(meta.score || 0).toFixed(2);
      const sentinel = Number(meta.sentinel || 0).toFixed(2);
      const secs = ((Number(meta.durationMs) || 0) / 1000).toFixed(1);
      return `<div class="fd-pop-line">🧠 AI 智能挑选 · 得分 ${score}（静默线 ${sentinel}）· ${secs}s · 可选项 ${Number(meta.poolSize) || 0} 张（重roll 0ms 瞬切）</div>`;
    }
    if (meta.degraded) {
      return `<div class="fd-pop-line">⚠️ AI 选卡暂不可用：${escapeHtml(meta.reason || '已回退本地随机')}</div>`;
    }
    return '';
  }

  function openDicePopover(anchorEl) {
    if (!lastArgs) return;
    const { globalSettings = {}, chatState = {}, runtimeData, lastReport, inFlight } = lastArgs;
    const settings = getDiceSettings(globalSettings);
    const pending = chatState.stagedRoll || lastArgs.armedRoll || null;
    const armed = describeArmedRoll(pending, chatState, runtimeData, globalSettings);
    const hasPending = Boolean(pending);
    const scales = listDiceScales(globalSettings, runtimeData);
    const currentScaleId = armed?.scaleId || resolveDiceScaleId(chatState, runtimeData, globalSettings);
    const lastRoll = lastReport?.diceRoll;
    const lastStealth = lastReport?.diceVisibility === 'stealth';

    const resultHtml = inFlight
      ? '<div class="fd-muted-note">⏳ 本轮演算中：回复落地后揭晓，绝不提前剧透。</div>'
      : lastRoll != null
        ? `<div class="fd-pop-big"><span class="fd-num">${lastStealth ? '无感盲掷' : `${lastRoll}/100`}</span>${lastStealth ? '' : ` · ${escapeHtml(lastReport.diceTierShort || lastReport.diceTier || '')}`}</div>
           ${lastReport.diceDirective ? `<div class="fd-pop-quote">${escapeHtml(lastReport.diceDirective)}</div>` : ''}
           ${lastReport.diceAnomaly ? `<div class="fd-muted-note">✨ 双数异变：${escapeHtml(lastReport.diceAnomaly)}</div>` : ''}`
        : '<div class="fd-muted-note">本轮没有掷骰记录。</div>';
    const pendingHtml = armed
      ? `<div class="fd-pop-big"><span class="fd-num" style="color:${escapeHtml(armed.tierColor)};">${armed.stealth ? '暗骰' : `${armed.roll}/100`}</span>${armed.stealth ? '' : ` · ${escapeHtml(armed.tierShort)}`}</div>
         ${armed.directive ? `<div class="fd-pop-quote">${escapeHtml(armed.directive)}</div>` : ''}
         <div class="fd-muted-note">${escapeHtml(`${armed.scaleIcon} ${armed.scaleName}`)}${armed.intent ? ` · 意图「${escapeHtml(armed.intent)}」` : ''}</div>`
      : '<div class="fd-muted-note">当前没有待命骰。</div>';

    const body = `
      <div class="fd-pop-section-title">本轮实况</div>
      ${resultHtml}
      <div class="fd-pop-section-title" style="margin-top:6px;">下轮已挂起</div>
      ${pendingHtml}
      <div class="fd-pop-section-title" style="margin-top:6px;">下轮刻度方案（主动干预）</div>
      <select class="fd-input fd-pop-select" data-fd-pop-dice-scale>
        ${scales.map((s) => `<option value="${escapeHtml(s.id)}" ${s.id === currentScaleId ? 'selected' : ''}>${escapeHtml(`${s.icon || '🎲'} ${s.name}`)}</option>`).join('')}
      </select>
      <div class="fd-muted-note">当前模式：${settings.visibilityMode === 'stealth' ? '🙈 无感暗骰' : '👁 明骰'}（明暗只影响展示，不影响判定）</div>
      ${decisionMetaLine(lastReport?.dailyDecisionMeta)}
    `;
    const actions = `
      ${hasPending ? '<button type="button" class="fd-btn fd-mini-chip" data-fd-pop-dice-clear>✕ 取消待命骰</button>' : ''}
      <button type="button" class="fd-btn fd-mini-chip" data-fd-pop-dice-vis>${settings.visibilityMode === 'stealth' ? '👁 切明骰' : '🙈 切无感'}</button>
      <button type="button" class="fd-btn fd-mini-chip" data-fd-pop-dice-reroll>🔄 重掷</button>
      <button type="button" class="fd-btn fd-mini-chip" data-fd-pop-dice-diy>⚙️ DIY档位</button>
    `;

    openFatePopover({
      anchorEl,
      title: '🎲 命运骰',
      bodyHtml: body,
      actionsHtml: actions,
      onMount: (pop, { close }) => {
        pop.querySelector('[data-fd-pop-dice-clear]')?.addEventListener('click', async (e) => {
          e.preventDefault();
          e.stopPropagation();
          await onClearDice?.();
          close();
          openDicePopover(anchorEl);
        });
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
    const { chatState = {}, lastReport, inFlight } = lastArgs;
    const staged = chatState.stagedCue;
    const report = lastReport && lastReport.status !== 'never' ? lastReport : null;
    const delivery = report?.deliveryCheck;
    const deliveryText = delivery
      ? (delivery.attached
        ? `✅ 实发包已附着（${escapeHtml(delivery.channel || 'user_tail')}）`
        : '⚠️ 未在最终发包中检测到附着')
      : '暂无实发包校验记录';

    const body = `
      <div class="fd-pop-section-title">本轮实际注入</div>
      ${inFlight
        ? '<div class="fd-muted-note">⏳ 本轮演算中：回复落地后揭晓，绝不提前剧透。</div>'
        : `<div class="fd-pop-raw">${report?.rawCue ? escapeHtml(report.rawCue) : '<span class="fd-muted-note">本轮没有注入原文</span>'}</div>
           ${report?.singleLens?.name ? `<div class="fd-pop-line">🎯 副透镜：${escapeHtml(report.singleLens.name)}</div>` : ''}
           <div class="fd-pop-line">${deliveryText}</div>`}
      <div class="fd-pop-section-title" style="margin-top:6px;">待命干预</div>
      <div class="fd-muted-note">${staged ? '已挂起下轮卡（内容保密，发送后揭晓）' : '当前没有待命卡'}</div>
      <div class="fd-pop-line">跳过下轮：${chatState.skipNextTurn ? '已挂起' : '未挂起'}</div>
      ${decisionMetaLine(report?.dailyDecisionMeta)}
    `;
    const actions = `
      <button type="button" class="fd-btn fd-mini-chip" data-fd-pop-daily-reroll>🔄 挂起重抽下轮卡</button>
      <button type="button" class="fd-btn fd-mini-chip${chatState.skipNextTurn ? ' fd-btn-warn' : ''}" data-fd-pop-skip>${chatState.skipNextTurn ? '✅ 取消跳过' : '🚫 跳过下轮'}</button>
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
