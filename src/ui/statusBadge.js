/**
 * 楼层控制条：只把共享胶囊内核挂载到「最新可见 AI 楼层」。
 *
 * 严格红线：任何 is_user="true" 或 is_system="true" 的楼层都不得出现
 * .fd-mes-controls。用户刚发送消息 / 中途停止生成时，胶囊停留在上一条
 * AI 楼层；聊天里没有任何 AI 楼层时由小魔棒或悬浮窗承接。
 */
import { closeMessageBadgePopover } from './messageBadge.js';
import { findLatestAiMessageEl, findLatestChatMessage } from './dom.js';
import { createCapsuleKernel } from './capsuleKernel.js';
import { APP_DISPLAY_NAME } from '../constants.js';
import { HAND_STATE_LABELS, isArcAdvanceRemindDue, resolveArcSubState } from '../storyArcEngine.js';

const EMPTY_ENTRY_ID = 'fd-empty-entry';
/**
 * 仅本插件创建的入口带 `.fd-empty-entry`；去重清理只认这个插件标记，
 * 绝不按 🎨 / 文案匹配，避免误删第三方同类按钮。
 */
const EMPTY_ENTRY_MARKER_SELECTOR = '.fd-empty-entry';

export function createStatusBadge({
  onTogglePanel,
  onOpenPanelTab,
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
  onToggleHandPopover,
  onArcNudgeRequested,
  onSetDisplayMode,
}) {
  let lastArgs = null;
  let latestBar = null;
  let emptyBtn = null;
  let pulseTimer = null;

  const kernel = createCapsuleKernel({
    onOpenPanelTab,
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
  });

  // ---------- 最新 AI 楼层三引擎交互控制条 ----------

  function createLatestBar() {
    const el = document.createElement('div');
    el.className = 'fd-mes-controls fw-compact-fixed-ui';
    el.setAttribute('role', 'toolbar');
    el.setAttribute('aria-label', `${APP_DISPLAY_NAME} 三引擎快捷控制`);

    const view = kernel.createEngineBar();

    // 顶栏最左侧：一键进入悬浮窗模式（楼层条与悬浮层严格互斥）。
    const floatEntry = document.createElement('button');
    floatEntry.type = 'button';
    floatEntry.className = 'fd-mes-float-entry';
    floatEntry.title = '切到悬浮窗模式（手机/美化推荐）';
    floatEntry.setAttribute('aria-label', '切到悬浮窗模式');
    floatEntry.textContent = '🫧';
    floatEntry.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      onSetDisplayMode?.('floating');
    });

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
      e.preventDefault();
      e.stopPropagation();
      onTogglePanel?.(palette);
    });

    // 手牌小气泡：仅当故事链运行中且有预抽手牌时出现，紧贴故事链胶囊右侧。
    const handBubble = document.createElement('button');
    handBubble.type = 'button';
    handBubble.className = 'fd-hand-bubble fw-compact-fixed-ui';
    handBubble.setAttribute('aria-label', '查看本轮故事链手牌');
    handBubble.title = '查看本轮故事链手牌';
    handBubble.textContent = '🃏';
    handBubble.style.display = 'none';
    handBubble.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      onToggleHandPopover?.(handBubble);
    });

    // 推进提醒微点：零布局定位（由外层 .fd-mes-arc-wrap 承担 position: relative），
    // 绝不往 .fd-mes-controls 追加新胶囊/新按钮，保证 375px 极限态不横向扩容。
    const nudgeDot = document.createElement('span');
    nudgeDot.className = 'fd-nudge-dot';
    nudgeDot.style.display = 'none';
    nudgeDot.setAttribute('aria-hidden', 'true');

    // 到点时点击故事链胶囊优先重新唤出提醒浮层；由微面板 / 手牌 / 提醒内部动作继续原有入口。
    view.groups.arc.view.addEventListener('click', (e) => {
      if (typeof onArcNudgeRequested !== 'function') return;
      const arc = lastArgs?.chatState?.activeArc;
      if (!isArcAdvanceRemindDue(arc) || lastArgs?.inFlight) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation?.();
      onArcNudgeRequested(view.groups.arc.group);
    }, true);

    // 三引擎胶囊各自就近承载自己的重抽 / 取消；不再保留任何全局孤立手抽按钮。
    el.appendChild(floatEntry);
    el.appendChild(view.groups.dice.group);
    el.appendChild(view.groups.daily.group);
    view.groups.arc.group.appendChild(handBubble);
    const arcWrap = document.createElement('span');
    arcWrap.className = 'fd-mes-arc-wrap';
    arcWrap.appendChild(view.groups.arc.group);
    arcWrap.appendChild(nudgeDot);
    el.appendChild(arcWrap);
    el.appendChild(palette);

    return { el, ...view.groups, view, palette, warnDot, floatEntry, handBubble, nudgeDot, arcWrap };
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

  /** 清理除目标容器之外的所有楼层控制条（User / 系统楼层必须 0 残留）。 */
  function purgeControlsOutside(targetEl) {
    if (typeof document === 'undefined') return;
    document.querySelectorAll?.('.fd-mes-controls')?.forEach?.((node) => {
      if (!targetEl || !targetEl.contains(node)) node.remove();
    });
  }

  function syncLatest() {
    if (typeof document === 'undefined') return;
    purgeTemplateControls();
    const globalSettings = lastArgs?.globalSettings || {};
    const mode = globalSettings.uiDisplayMode || 'floor';
    const topbarVisible = globalSettings.showInputTopbar !== false;

    // 悬浮窗 / 仅小魔棒形态绝不保留楼层胶囊，避免两套入口并存。
    if (mode !== 'floor' || !topbarVisible) {
      removeLatestBar();
      if (mode === 'floor' && !findLatestChatMessage()) ensureEmptyEntry();
      else removeEmptyEntry();
      return;
    }

    const latest = findLatestAiMessageEl();
    if (!latest) {
      removeLatestBar();
      // 没有任何 AI 楼层时绝不下沉到 User 楼层；空存档仍保留 3 步上手入口。
      if (!findLatestChatMessage()) ensureEmptyEntry();
      else removeEmptyEntry();
      return;
    }
    removeEmptyEntry();
    ensureLatestBar(latest);
    applyLatestChrome();
  }

  function ensureLatestBar(latest) {
    purgeTemplateControls();
    const position = lastArgs?.globalSettings?.floorCapsulePosition === 'below_text'
      ? 'below_text'
      : 'name_row';
    const textEl = position === 'below_text'
      ? (latest.el.querySelector('.mes_block .mes_text') || latest.el.querySelector('.mes_text'))
      : null;
    const desiredPosition = position === 'below_text' && textEl ? 'below_text' : 'name_row';
    if (
      latestBar
      && latestBar.id === latest.id
      && latestBar.position === desiredPosition
      && latestBar.el.isConnected
      && latest.el.contains(latestBar.el)
      && (desiredPosition !== 'below_text' || latestBar.el.previousElementSibling === textEl)
    ) {
      latest.el.classList.add('fd-mes-active');
      latest.el.classList.toggle('fd-mes-below', desiredPosition === 'below_text');
      return;
    }
    // 位置切换 / 流式重绘：先清掉该楼层旧位置的条，再严格挂到目标位置，避免重复。
    latest.el.querySelectorAll?.('.fd-mes-controls')?.forEach?.((node) => node.remove());
    removeLatestBar();

    const bar = createLatestBar();
    let mountedBelow = false;
    if (desiredPosition === 'below_text' && textEl?.parentElement) {
      textEl.insertAdjacentElement('afterend', bar.el);
      mountedBelow = true;
    }
    if (!mountedBelow) {
      const chName = latest.el.querySelector('.mes_block .ch_name') || latest.el.querySelector('.ch_name');
      const buttons = chName?.querySelector('.mes_buttons');
      if (chName) {
        if (buttons && buttons.parentElement === chName) chName.insertBefore(bar.el, buttons);
        else chName.appendChild(bar.el);
      } else {
        const block = latest.el.querySelector('.mes_block') || latest.el;
        block.appendChild(bar.el);
      }
    }
    bar.el.classList.toggle('fd-mes-controls--below', mountedBelow);

    latest.el.classList.add('fd-mes-active');
    latest.el.classList.toggle('fd-mes-below', mountedBelow);
    latest.el.querySelectorAll?.('.fd-l2-badge')?.forEach?.((node) => node.remove());
    // 同一时间只允许最新 AI 楼层存在一条交互条。
    purgeControlsOutside(bar.el);

    latestBar = { ...bar, id: latest.id, mesEl: latest.el, position: mountedBelow ? 'below_text' : 'name_row' };
    applyLatestChrome();
  }

  function removeLatestBar() {
    if (typeof document !== 'undefined') {
      document.querySelectorAll?.('.fd-mes-controls')?.forEach?.((node) => node.remove());
      document.querySelectorAll?.('.fd-mes-active')?.forEach?.((node) => node.classList?.remove?.('fd-mes-active'));
      document.querySelectorAll?.('.fd-mes-below')?.forEach?.((node) => node.classList?.remove?.('fd-mes-below'));
    }
    if (latestBar?.view) kernel.destroyView(latestBar.view);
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
    // 只有「仍挂在当前锚点里的同一个节点」才复用：不重绑事件，也不接受脱链/被克隆的旧引用。
    // 入口引用失效或 #nonQRFormItems 被重绘时，走下面重建分支自愈挂回唯一入口。
    const reusable = Boolean(emptyBtn && emptyBtn.isConnected && emptyBtn.parentNode === anchor);
    if (emptyBtn && !reusable) {
      emptyBtn.remove?.();
      emptyBtn = null;
    }
    // 插入前只清理带本插件标记的重复/遗留节点，保留第三方 🎨 按钮。
    anchor.querySelectorAll?.(EMPTY_ENTRY_MARKER_SELECTOR)?.forEach?.((node) => {
      if (node !== emptyBtn) node.remove?.();
    });
    if (reusable) return;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = EMPTY_ENTRY_ID;
    btn.className = 'fd-empty-entry';
    btn.setAttribute('data-fd-empty-entry', '1');
    btn.title = `${APP_DISPLAY_NAME}（当前为空存档：点这里查看 3 步上手并起链）`;
    btn.setAttribute('aria-label', `打开 ${APP_DISPLAY_NAME} 微面板与 3 步上手引导`);
    btn.textContent = '🎨 上手';
    // 事件只在新建节点时绑定一次；复用分支已提前返回，不会重复叠加监听。
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      onTogglePanel?.(btn);
    });
    emptyBtn = btn;
    anchor.prepend(btn);
  }

  function removeEmptyEntry() {
    emptyBtn?.remove?.();
    emptyBtn = null;
    if (typeof document !== 'undefined') {
      document.querySelectorAll?.(EMPTY_ENTRY_MARKER_SELECTOR)?.forEach?.((node) => node.remove?.());
    }
  }

  function applyLatestChrome() {
    if (!latestBar || !lastArgs) return;
    const { globalSettings = {}, chatState = {} } = lastArgs;
    latestBar.el.setAttribute('data-fd-theme', globalSettings.theme || 'native');

    const blocks = chatState.blocks || {};
    const heat = ['x1', 'x2', 'x3'].includes(blocks.edge_tease)
      ? 'edge'
      : ['x1', 'x2', 'x3'].includes(blocks.nsfw_play)
        ? 'nsfw'
        : '';
    latestBar.warnDot.style.display = heat ? 'block' : 'none';
    latestBar.warnDot.className = `fd-mes-warn-dot${heat === 'nsfw' ? ' fd-mes-warn-nsfw' : heat === 'edge' ? ' fd-mes-warn-edge' : ''}`;
    const arc = chatState.activeArc;
    const hand = arc?.pendingHand;
    const hasHand = Boolean(hand?.primaryCard);
    // Wave B：故事链激活且未暂停时，织招入口常驻显性（无手牌时显示「🃏 织招 · 摸一招」）。
    const showHand = Boolean(
      arc
      && arc.paused !== true
      && typeof onToggleHandPopover === 'function',
    );
    if (latestBar.handBubble) {
      latestBar.handBubble.style.display = showHand ? '' : 'none';
      if (showHand) {
        const subState = resolveArcSubState(arc);
        const label = HAND_STATE_LABELS[subState] || '手牌';
        if (hasHand) {
          latestBar.handBubble.textContent = '🃏';
          latestBar.handBubble.title = `查看本轮故事链手牌（${label}）`;
          latestBar.handBubble.setAttribute('aria-label', `查看本轮故事链手牌（${label}）`);
          latestBar.handBubble.classList?.remove?.('fd-hand-bubble-empty');
        } else {
          latestBar.handBubble.textContent = '🃏 摸一招';
          latestBar.handBubble.title = '织招 · 点此立刻摸一招并打开手牌浮层';
          latestBar.handBubble.setAttribute('aria-label', '织招：点此摸一招并打开手牌浮层');
          latestBar.handBubble.classList?.add?.('fd-hand-bubble-empty');
        }
        latestBar.handBubble.setAttribute('data-fd-hand-state', subState || '');
      }
    }
    if (latestBar.nudgeDot) {
      const nudgeDue = isArcAdvanceRemindDue(arc);
      latestBar.nudgeDot.style.display = nudgeDue ? 'block' : 'none';
      latestBar.nudgeDot.title = nudgeDue
        ? `推进提醒：第 ${Number(arc?.turnsInBeat) || 0} 轮已到点`
        : '';
    }
  }

  // ---------- 对外接口 ----------

  function update(args = {}) {
    lastArgs = args;
    kernel.setArgs(args);
    syncLatest();
  }

  /** 形态切换/初始化/切聊时由统一协调器调用：按当前模式原子清理并重挂。 */
  function syncDisplayMode() {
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

  /** 推进提醒浮层的锚点（包裹故事链胶囊组，含零占位微点）。 */
  function getArcCapsuleElement() {
    return latestBar?.arcWrap || latestBar?.view?.groups?.arc?.group || null;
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
    syncDisplayMode,
    triggerPulse,
    getAnchorElement,
    getArcCapsuleElement,
    destroy,
    // 悬浮窗复用同一个内核实例：状态、忙锁与事件绑定绝不出现第二套。
    kernel,
  };
}
