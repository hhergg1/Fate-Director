import { getChatState, getGlobalSettings, saveChatState, saveGlobalSettings } from './src/storage.js';
import { resetEphemeralState, invalidateChatStateCache } from './src/core/store.js';
import { createSwipeDeletePersister } from './src/core/swipeDeletePersister.js';
import { getMergedRuntimeData, loadBaseData } from './src/dataLoader.js';
import { getMergedDailyLexicon, getMergedStoryLexicon } from './src/core/lexiconRegistry.js';
import { probeContext } from './src/contextProbe.js';
import { detectInlineRoll, stripInlineRoll } from './src/inlineRollParser.js';
import { createLifecycleController } from './src/lifecycle.js';
import { setArcPaused, skipToNextBeat } from './src/storyArcEngine.js';
import { clearDecisionPoolCache } from './src/singleTurnEngine.js';
import { applyTheme } from './src/ui/themeManager.js';
import { createStatusBadge } from './src/ui/statusBadge.js';
import { createFloatingDock } from './src/ui/floatingDock.js';
import { createWandMenuEntry } from './src/ui/wandMenuEntry.js';
import { isAnyEscapeLayerOpen, showToastMessage } from './src/ui/dom.js';
import {
  clearAllUndoTimers,
  closeMessageBadgePopover,
  renderAllMessageBadges,
  renderBadgeForMessageId,
} from './src/ui/messageBadge.js';
import { createMicroPanel } from './src/ui/microPanel.js';
import { createWorkbenchModal } from './src/ui/workbenchModal.js';
import { createArcReviewModal } from './src/ui/arcReviewModal.js';
import { createHandPopover } from './src/ui/handPopover.js';
import { createNudgePopover } from './src/ui/nudgePopover.js';
import { createPromptInspectorModal } from './src/ui/promptInspectorModal.js';
import { createFontScaleController, syncFontScaleUi } from './src/ui/uiScaleManager.js';
import { createSettingsDrawer } from './src/st/drawerSettings.js';
import { registerFdSlashCommands } from './src/st/slashCommands.js';
import { getDiagnostics, reportError } from './src/core/diagnostics.js';

function createHostProxy() {
  const getCtx = () => globalThis.SillyTavern?.getContext?.() || {};
  return {
    getContext: getCtx,
    get chat() { return getCtx().chat; },
    get chatMetadata() { return getCtx().chatMetadata; },
    get extensionSettings() { return getCtx().extensionSettings; },
    get extensionPrompts() { return getCtx().extensionPrompts; },
    get extension_prompt_types() { return getCtx().extension_prompt_types; },
    get setExtensionPrompt() { return getCtx().setExtensionPrompt; },
    get saveSettingsDebounced() { return getCtx().saveSettingsDebounced; },
    get saveMetadata() { return getCtx().saveMetadata; },
    get getRequestHeaders() { return getCtx().getRequestHeaders; },
    get groupId() { return getCtx().groupId; },
    get groups() { return getCtx().groups; },
    get characters() { return getCtx().characters; },
    get characterId() { return getCtx().characterId; },
    get name1() { return getCtx().name1; },
    get name2() { return getCtx().name2; },
    get ConnectionManagerRequestService() { return getCtx().ConnectionManagerRequestService; },
  };
}

const host = createHostProxy();
const swipeDeletePersister = createSwipeDeletePersister({
  persist: () => saveChatState(host),
  resolveChatId: () => host.getContext?.()?.chatId,
  debounceMs: 32,
  onError: (err) => reportError('index.messageSwipeDeleted.persist', err),
});
let baseData = null;
let runtimeData = null;
let liveInlineRoll = null;
let inputDebounceTimer = null;
let globalDomListenersBound = false;
let globalListenersDoc = null;
let globalListenersWin = null;

async function ensureRuntimeData() {
  if (!baseData) {
    baseData = await loadBaseData();
  }
  const gs = getGlobalSettings(host);
  runtimeData = getMergedRuntimeData(baseData, gs);
  return runtimeData;
}

function rebuildRuntimeData() {
  if (!baseData) return;
  runtimeData = getMergedRuntimeData(baseData, getGlobalSettings(host));
}

/** 工作台编辑视图：完整词库（含被屏蔽/停用条目及来源元数据），只读快照。 */
function getWorkshopLexicon() {
  if (!baseData) return { daily: null, story: null };
  const gs = getGlobalSettings(host);
  return {
    daily: getMergedDailyLexicon(baseData, gs, { activeOnly: false }),
    story: getMergedStoryLexicon(baseData.storyLexicon, gs, { activeOnly: false }),
  };
}

let statusBadge = null;
let floatingDock = null;
let wandMenuEntry = null;
let microPanel = null;
let workbenchModal = null;
let arcReviewModal = null;
let handPopover = null;
let nudgePopover = null;
let fontScale = null;
let promptInspector = null;
let settingsDrawer = null;

let lastL2Position = null;

/**
 * 形态切换唯一入口：先关 L1，再原子清理 / 重挂悬浮层与楼层胶囊。
 * 绝不允许任何调用方只改 gs.uiDisplayMode 而留下幽灵面板。
 */
function setDisplayMode(mode) {
  const gs = getGlobalSettings(host);
  const next = ['floor', 'floating', 'wand_only'].includes(mode) ? mode : 'floor';
  gs.uiDisplayMode = next;
  if (next === 'wand_only') gs.showWandEntry = true;
  saveGlobalSettings(host);
  microPanel?.close();
  refreshUI();
  floatingDock?.syncDisplayMode({ closeMicroPanel: false });
  statusBadge?.syncDisplayMode();
  wandMenuEntry?.ensureMounted();
  showToastMessage(next === 'floor'
    ? '📌 已切回楼层顶栏模式'
    : next === 'wand_only' ? '🪄 已切换为仅小魔棒模式' : '🫧 已切换为悬浮窗模式');
}

function buildControlArgs() {
  const gs = getGlobalSettings(host);
  const cs = getChatState(host);
  return {
    globalSettings: gs,
    chatState: cs,
    armedRoll: lifecycle.getArmedRoll(),
    armedEventRoll: lifecycle.getArmedEventRoll(),
    armedDailyCue: lifecycle.getArmedDailyCue(),
    liveInlineRoll,
    runtimeData,
    lastReport: lifecycle.getLastTurnReport(),
    inFlight: lifecycle.getInFlightTurn(),
  };
}

/** L1 微面板 / 工作台 / 审稿室任一打开时，悬浮球与悬浮条都必须临时让位。 */
function isAnyOverlayOpen() {
  if (microPanel?.isOpen?.()) return true;
  if (promptInspector?.isOpen?.()) return true;
  if (isAnyEscapeLayerOpen()) return true;
  if (typeof document !== 'undefined' && document.querySelector?.('.fd-modal-backdrop')) return true;
  return false;
}

function refreshUI(options = {}) {
  const gs = getGlobalSettings(host);
  const cs = getChatState(host);
  // 工坊/扩展包/屏蔽项改动后，运行中的 runtimeData 必须立刻跟随（词库缓存在内部按设置签名失效）。
  rebuildRuntimeData();
  applyTheme(gs.theme);
  const controlArgs = buildControlArgs();
  statusBadge?.update(controlArgs);
  floatingDock?.update(controlArgs);
  wandMenuEntry?.update();
  if (!options?.skipMicroPanel) microPanel?.render();
  arcReviewModal?.render();
  // 手牌浮层与总体注入检视器都在微面板 / 顶栏重绘之后同步，确保锚点与新状态一致。
  handPopover?.refresh();
  nudgePopover?.refresh();
  promptInspector?.render();
  // 楼层角标只在 l2Position 档位真正变化时全量重建（其余高频事件走 O(1) 单楼更新）。
  const l2Position = gs.l2Position || 'header';
  if (lastL2Position === null) {
    lastL2Position = l2Position;
  } else if (l2Position !== lastL2Position) {
    lastL2Position = l2Position;
    renderAllMessageBadges({ host, globalSettings: gs, chatState: cs, onRefresh: refreshUI });
  }
  // 抽屉是全局设置的第二个视图：任何状态变化后同步刷新，保证两处永远一致。
  // refresh() 自身绝不回调 onStateChanged，因此不会形成递归。
  settingsDrawer?.refresh();
}

const lifecycle = createLifecycleController({
  host,
  getRuntimeData: ensureRuntimeData,
  getBaseData: () => baseData,
  onStateUpdated: refreshUI,
  onLivePulse: () => statusBadge?.triggerPulse(),
  onSwipeDeletedPersist: (targetHost) => {
    swipeDeletePersister.request(targetHost?.getContext?.()?.chatId);
  },
});

/**
 * MESSAGE_SWIPE_DELETED 的测试入口：重新计算当前分支并仅在有变化时持久化。
 * 默认使用模块级 lifecycle；测试可注入隔离的 controller。
 */
export function handleMessageSwipeDeleted(payload, controller = lifecycle) {
  try {
    return controller.reconcileAfterSwipeDeleted(payload);
  } catch (err) {
    reportError('index.messageSwipeDeleted', err);
    return null;
  }
}

// Register interceptor synchronously so SillyTavern always resolves manifest.generate_interceptor
globalThis.fateDirectorInterceptor = async function fateDirectorInterceptor(chat, contextSize, abort, type) {
  try {
    // Clear-First：在加载运行时数据之前先移除旧槽提示，避免加载失败 fail-open 时把上一轮提示词带进新生成。
    lifecycle.clearAllExtensionPrompts();
    await ensureRuntimeData();
    return await lifecycle.handleGenerateInterceptor(chat, contextSize, abort, type);
  } catch (err) {
    console.warn('[FateDirector] Interceptor fail-open:', err);
  }
};

function preCaptureInlineRollFromInput() {
  if (typeof document === 'undefined') return;
  const ta = document.querySelector('#send_textarea');
  if (!ta || typeof ta.value !== 'string') return;
  const { cleanText, rollSpec } = stripInlineRoll(ta.value);
  if (rollSpec) {
    ta.value = cleanText;
    lifecycle.setArmedRoll(rollSpec);
    liveInlineRoll = null;
    refreshUI();
  }
}

/** 行内骰子指令的稳定指纹：用于避免每次普通打字都触发全量 refreshUI。 */
export function inlineRollFingerprint(spec) {
  if (!spec) return '';
  return JSON.stringify([
    String(spec.raw ?? ''),
    String(spec.mode ?? ''),
    Number(spec.modifier) || 0,
    String(spec.intent ?? ''),
  ]);
}

/** 全局热键的可编辑目标门控：输入框、下拉框、textarea 或 contenteditable 一律让行。 */
export function isEditableEventTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = String(target.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable === true) return true;
  try {
    return Boolean(target.closest?.('[contenteditable=""], [contenteditable="true"]'));
  } catch {
    return false;
  }
}

export function handleGlobalInput(e) {
  if (typeof document === 'undefined') return;
  const target = e?.target;
  if (!target || target.id !== 'send_textarea') return;
  clearTimeout(inputDebounceTimer);
  inputDebounceTimer = setTimeout(() => {
    inputDebounceTimer = null;
    const nextSpec = detectInlineRoll(target.value);
    // 只在「是否检测到指令 / 具体指令内容」真正变化时才刷新界面。
    if (inlineRollFingerprint(nextSpec) === inlineRollFingerprint(liveInlineRoll)) return;
    liveInlineRoll = nextSpec;
    refreshUI();
  }, 80);
}

export function handleGlobalClick(e) {
  if (e?.target?.closest?.('#send_but')) {
    preCaptureInlineRollFromInput();
  }
}

export function handleGlobalKeydown(e) {
  if (!e) return;
  // P2-7：中文/九宫格输入法的组合态 Enter 只用于选词上屏，不截断文本、不触发备骰。
  if (e.isComposing || e.keyCode === 229) return;
  if (e.target?.id === 'send_textarea' && e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey) {
    preCaptureInlineRollFromInput();
    return;
  }

  const gs = getGlobalSettings(host);
  if (gs.hotkeysEnabled === false || !e.altKey) return;
  // P2-10：任何插件弹层打开，或焦点/事件目标处于可编辑态时，Alt 热键一律让行。
  if (isAnyOverlayOpen()) return;
  const doc = typeof document !== 'undefined' ? document : null;
  if (isEditableEventTarget(e.target) || isEditableEventTarget(doc?.activeElement)) return;
  const key = String(e.key || '').toLowerCase();
  if (key === 'd') {
    e.preventDefault();
    microPanel?.toggle(statusBadge?.getAnchorElement());
  } else if (key === 'r') {
    e.preventDefault();
    lifecycle.toggleArmedRoll();
    refreshUI();
  }
}

function handlePageUnload() {
  teardownGlobalListeners();
}

/** 幂等绑定全局监听：重复初始化时先解绑旧 document/window 监听，避免热重载叠加。 */
export function attachDomListeners() {
  if (typeof document === 'undefined') return;
  if (globalDomListenersBound) teardownGlobalListeners();
  // 脚本热重载会重新求值本模块：先调用上一份模块留下的清理钩子，杜绝旧监听残留。
  const previousTeardown = globalThis.__fateDirectorTeardownGlobalListeners;
  if (typeof previousTeardown === 'function' && previousTeardown !== teardownGlobalListeners) {
    try { previousTeardown(); } catch { /* 旧实例已清理失败不应阻塞本次重挂 */ }
  }
  globalListenersDoc = document;
  globalListenersWin = typeof window !== 'undefined' ? window : null;
  document.addEventListener('input', handleGlobalInput);
  document.addEventListener('click', handleGlobalClick, true);
  document.addEventListener('keydown', handleGlobalKeydown, true);
  // 卸载时彻底释放；beforeunload 与 pagehide 都监听，兼容桌面刷新与移动端后台回收。
  globalListenersWin?.addEventListener?.('beforeunload', handlePageUnload);
  globalListenersWin?.addEventListener?.('pagehide', handlePageUnload);
  globalListenersWin?.addEventListener?.('unload', handlePageUnload);
  globalDomListenersBound = true;
  globalThis.__fateDirectorTeardownGlobalListeners = teardownGlobalListeners;
}

/** 卸载/页面离开时释放全部全局监听与待触发的输入防抖定时器。 */
export function teardownGlobalListeners() {
  clearTimeout(inputDebounceTimer);
  inputDebounceTimer = null;
  if (!globalDomListenersBound) return;
  globalListenersDoc?.removeEventListener?.('input', handleGlobalInput);
  globalListenersDoc?.removeEventListener?.('click', handleGlobalClick, true);
  globalListenersDoc?.removeEventListener?.('keydown', handleGlobalKeydown, true);
  globalListenersWin?.removeEventListener?.('beforeunload', handlePageUnload);
  globalListenersWin?.removeEventListener?.('pagehide', handlePageUnload);
  globalListenersWin?.removeEventListener?.('unload', handlePageUnload);
  globalDomListenersBound = false;
  globalListenersDoc = null;
  globalListenersWin = null;
  if (globalThis.__fateDirectorTeardownGlobalListeners === teardownGlobalListeners) {
    globalThis.__fateDirectorTeardownGlobalListeners = null;
  }
}

async function initFateDirector() {
  const ctx = host.getContext();
  if (!ctx) return;

  await ensureRuntimeData();
  // 旧档迁移 / 切聊读档后先补全故事链派生域与预抽手牌，再渲染首帧 UI。
  await lifecycle.hydrateArc();
  const gs = getGlobalSettings(host);
  applyTheme(gs.theme);
  if (!fontScale) {
    fontScale = createFontScaleController({
      onScaleChanged: () => {
        syncFontScaleUi(typeof document !== 'undefined' ? document : undefined);
        workbenchModal?.refreshFontScale?.();
      },
    });
  }

  workbenchModal = createWorkbenchModal({
    host,
    lifecycle,
    getGlobalSettings: () => getGlobalSettings(host),
    getChatState: () => getChatState(host),
    getRuntimeData: () => runtimeData,
    getWorkshopLexicon,
    onTrial: (payload) => lifecycle.runWorkshopTrial(payload),
    onArmTrial: (payload) => lifecycle.armWorkshopTrial(payload),
    rebuildRuntimeData,
    onStateChanged: () => {
      refreshUI();
      renderAllMessageBadges({
        host,
        globalSettings: getGlobalSettings(host),
        chatState: getChatState(host),
        onRefresh: refreshUI,
      });
    },
    onOverlayVisibilityChanged: () => floatingDock?.syncVisibility(),
    onSetDisplayMode: setDisplayMode,
    fontScale,
  });

  promptInspector = createPromptInspectorModal({
    host,
    getGlobalSettings: () => getGlobalSettings(host),
    getChatState: () => getChatState(host),
    getRuntimeData: () => runtimeData,
    getLastReport: () => lifecycle.getLastTurnReport(),
    getArmedDailyCue: () => lifecycle.getArmedDailyCue(),
    getArmedRoll: () => lifecycle.getArmedRoll(),
    getArmedEventRoll: () => lifecycle.getArmedEventRoll(),
    onOverlayVisibilityChanged: () => floatingDock?.syncVisibility(),
  });

  handPopover = createHandPopover({
    host,
    getGlobalSettings: () => getGlobalSettings(host),
    getChatState: () => getChatState(host),
    getRuntimeData: () => runtimeData,
    getInFlight: () => lifecycle.getInFlightTurn(),
    onStateChanged: refreshUI,
    onOverlayVisibilityChanged: () => floatingDock?.syncVisibility(),
  });

  arcReviewModal = createArcReviewModal({
    host,
    getGlobalSettings: () => getGlobalSettings(host),
    getChatState: () => getChatState(host),
    getRuntimeData: () => runtimeData,
    getInFlight: () => lifecycle.getInFlightTurn(),
    onStateChanged: refreshUI,
    onOverlayVisibilityChanged: () => floatingDock?.syncVisibility(),
  });

  microPanel = createMicroPanel({
    host,
    lifecycle,
    getProbe: () => probeContext(host),
    getGlobalSettings: () => getGlobalSettings(host),
    getChatState: () => getChatState(host),
    getRuntimeData: () => runtimeData,
    onStateChanged: refreshUI,
    onOpenWorkbench: (tab) => workbenchModal?.open(tab || 'rules'),
    onOpenArcReview: () => arcReviewModal?.open(),
    onOpenPromptInspector: () => promptInspector?.open(),
    onOpenHandPopover: (anchor) => {
      nudgePopover?.close();
      handPopover?.open(anchor);
    },
    onOverlayVisibilityChanged: () => floatingDock?.syncVisibility(),
    onSetDisplayMode: setDisplayMode,
    fontScale,
  });

  statusBadge = createStatusBadge({
    onTogglePanel: (anchor) => microPanel?.toggle(anchor),
    onOpenPanelTab: (anchor, tab) => microPanel?.open(anchor, tab),
    onToggleDiceAuto: async () => {
      await lifecycle.toggleDiceAutoEveryTurn();
      refreshUI();
    },
    onTogglePlayerDice: async () => {
      const enabled = lifecycle.togglePlayerDiceEnabled();
      refreshUI();
      return enabled;
    },
    onToggleEventDice: async () => {
      const enabled = lifecycle.toggleEventDiceEnabled();
      refreshUI();
      return enabled;
    },
    onRerollEventDice: async () => {
      const staged = await lifecycle.rerollTopbarEventDice();
      refreshUI();
      return staged;
    },
    onClearEventDice: () => {
      lifecycle.clearArmedEventRoll();
      refreshUI();
    },
    onRerollDice: async () => {
      const staged = await lifecycle.rerollTopbarDice();
      refreshUI();
      return staged;
    },
    onManualDailyRoll: async () => {
      // 手抽 / 重抽：已有挂起卡时排除它，保证每次点击必换新卡。
      const cue = await lifecycle.armNextDailyCue({ excludeCardId: lifecycle.getArmedDailyCue()?.cardId || null });
      refreshUI();
      return cue;
    },
    onCancelArmedDaily: () => {
      lifecycle.cancelArmedDaily();
      microPanel?.notifyDailyPreviewCancelled?.();
      refreshUI();
    },
    onToggleDaily: async () => {
      await lifecycle.toggleDailyEnabled();
      refreshUI();
    },
    onToggleArc: async () => {
      const cs = getChatState(host);
      const arc = cs?.activeArc;
      if (!arc) return;
      lifecycle.setArcPaused(arc.paused !== true);
      refreshUI();
    },
    onOpenArcPanel: (anchor) => microPanel?.openLauncher(anchor || statusBadge?.getAnchorElement()),
    onClearDice: () => {
      lifecycle.cancelArmedRoll();
      refreshUI();
    },
    onToggleHandPopover: (anchor) => {
      nudgePopover?.close();
      handPopover?.toggle(anchor);
    },
    onArcNudgeRequested: (anchor) => nudgePopover?.openFromCapsule(anchor),
    onSetDisplayMode: setDisplayMode,
  });

  nudgePopover = createNudgePopover({
    host,
    getGlobalSettings: () => getGlobalSettings(host),
    getChatState: () => getChatState(host),
    getRuntimeData: () => runtimeData,
    getInFlight: () => lifecycle.getInFlightTurn(),
    getAnchor: () => statusBadge?.getArcCapsuleElement(),
    onBeforeOpen: () => handPopover?.close(),
    onOpenPanel: (anchor) => microPanel?.open(anchor || null, 'arc'),
    onStateChanged: refreshUI,
  });

  floatingDock = createFloatingDock({
    kernel: statusBadge.kernel,
    host,
    getGlobalSettings: () => getGlobalSettings(host),
    getChatState: () => getChatState(host),
    onSetDisplayMode: setDisplayMode,
    closePanel: () => microPanel?.close(),
    isOverlayOpen: isAnyOverlayOpen,
  });

  wandMenuEntry = createWandMenuEntry({
    getGlobalSettings: () => getGlobalSettings(host),
    getChatState: () => getChatState(host),
    getArmedState: () => ({
      armedDailyCue: lifecycle.getArmedDailyCue(),
      armedRoll: lifecycle.getArmedRoll(),
      armedEventRoll: lifecycle.getArmedEventRoll(),
    }),
    onOpenPanel: () => microPanel?.open(null, 'vibe'),
  });
  wandMenuEntry.ensureMounted();

  settingsDrawer = createSettingsDrawer({
    host,
    getGlobalSettings: () => getGlobalSettings(host),
    getChatState: () => getChatState(host),
    saveGlobalSettings: () => saveGlobalSettings(host),
    saveChatState: () => saveChatState(host),
    onOpenMicroPanel: () => microPanel?.toggle(statusBadge?.getAnchorElement()),
    onOpenWorkbench: (tab) => workbenchModal?.open(tab || 'rules'),
    onOpenArcReview: () => arcReviewModal?.open(),
    onOpenDiagnostics: () => workbenchModal?.open('debug'),
    getDiagnostics,
    clearPrompts: () => lifecycle.clearAllExtensionPrompts(),
    onStateChanged: refreshUI,
  });
  settingsDrawer.mount();

  registerFdSlashCommands({
    host,
    deps: {
      getGlobalSettings: () => getGlobalSettings(host),
      getChatState: () => getChatState(host),
      saveChatState: () => saveChatState(host),
      stageDice: (spec) => lifecycle.stageDiceRoll(spec),
      stageEventDice: (spec) => lifecycle.stageEventRoll(spec),
      drawDaily: () => lifecycle.stageNextCue(),
      arcNext: async () => {
        const cs = getChatState(host);
        const arc = cs.activeArc;
        if (!arc) return null;
        skipToNextBeat(arc, runtimeData?.storyLexicon || null);
        saveChatState(host);
        refreshUI();
        return arc;
      },
      openArcReview: () => arcReviewModal?.open(),
      diceVisibility: () => getGlobalSettings(host).dice?.visibilityMode || 'visible',
      onStateChanged: refreshUI,
      // 显式注入幂等的暂停/恢复：直接设定目标态，不依赖「翻转」语义。
      arcPause: () => {
        const cs = getChatState(host);
        if (!cs?.activeArc) return null;
        lifecycle.setArcPaused(true);
        refreshUI();
        return cs.activeArc;
      },
      arcResume: () => {
        const cs = getChatState(host);
        if (!cs?.activeArc) return null;
        lifecycle.setArcPaused(false);
        refreshUI();
        return cs.activeArc;
      },
      clearAllExtensionPrompts: () => lifecycle.clearAllExtensionPrompts(),
    },
  });

  attachDomListeners();
  statusBadge.ensureMounted();
  refreshUI();
  renderAllMessageBadges({
    host,
    globalSettings: gs,
    chatState: getChatState(host),
    onRefresh: refreshUI,
  });
  nudgePopover?.notifyReady();

  const { eventSource, event_types } = ctx;
  if (eventSource && event_types) {
    const promptReadyHandler = (eventData) => {
      lifecycle.handleChatCompletionPromptReady(eventData);
    };
    if (typeof eventSource.makeLast === 'function' && event_types.CHAT_COMPLETION_PROMPT_READY) {
      eventSource.makeLast(event_types.CHAT_COMPLETION_PROMPT_READY, promptReadyHandler);
    } else if (event_types.CHAT_COMPLETION_PROMPT_READY) {
      eventSource.on(event_types.CHAT_COMPLETION_PROMPT_READY, promptReadyHandler);
    }

    if (event_types.MESSAGE_RECEIVED) {
      eventSource.on(event_types.MESSAGE_RECEIVED, async (msgId) => {
        let committed = false;
        try {
          const res = await lifecycle.commitReceivedMessage(msgId);
          liveInlineRoll = null;
          committed = res?.committed === true;
          if (res?.committed && res.msgIndex >= 0) {
            renderBadgeForMessageId(res.msgIndex, {
              host,
              globalSettings: getGlobalSettings(host),
              chatState: getChatState(host),
              onRefresh: refreshUI,
            });
          }
        } catch (err) {
          reportError('index.messageReceived', err);
        } finally {
          refreshUI();
          if (committed) nudgePopover?.notifyTurnCommitted();
        }
      });
    }

    if (event_types.MESSAGE_SENT) {
      eventSource.on(event_types.MESSAGE_SENT, () => {
        // 发送后 #chat 末尾变成 User 楼层：下一拍同步，胶囊必须停留在上一条 AI 楼层。
        setTimeout(() => {
          statusBadge?.ensureMounted();
          refreshUI();
        }, 0);
      });
    }

    if (event_types.GENERATION_ENDED) {
      eventSource.on(event_types.GENERATION_ENDED, () => {
        lifecycle.clearLiveCue('ended');
        // 主生成正常结束时 MESSAGE_RECEIVED 已消费 pendingTurn；异常结束时 300ms 后兜底清理。
        lifecycle.sweepPendingTurnAfterGenerationEnd();
      });
    }

    if (event_types.GENERATION_STARTED) {
      eventSource.on(event_types.GENERATION_STARTED, () => {
        // 只为流式输出让路：收起浮层，绝不修改 activeArc.nextRemindTurn / 已聊轮数。
        nudgePopover?.notifyGenerationStarted();
      });
    }

    if (event_types.GENERATION_STOPPED) {
      eventSource.on(event_types.GENERATION_STOPPED, () => {
        lifecycle.clearLiveCue('stopped');
        refreshUI();
      });
    }

    if (event_types.CHAT_CHANGED) {
      eventSource.on(event_types.CHAT_CHANGED, () => {
        // P1-7：旧聊天尚未开始的延迟落盘必须丢弃；已飞行中的保存让其自然结束，
        // 单飞队列会等它结算后再处理新聊天的保存请求。
        swipeDeletePersister.cancelPending();
        // P2-13：先落盘原聊天尚未触发的防抖草稿，再清理/关闭任何上下文。
        try { handPopover?.flushDrafts?.(); } catch (err) { reportError('chat_changed.flushHandDraft', err); }
        try { arcReviewModal?.flushDrafts?.(); } catch (err) { reportError('chat_changed.flushArcReviewDraft', err); }
        try { microPanel?.flushDrafts?.(); } catch (err) { reportError('chat_changed.flushMicroPanelDraft', err); }
        lifecycle.clearLiveCue('chat_changed');
        // 新聊天必须重新读取自己的 chatMetadata（含已提交的 lastTurnReport），不能吃上一聊天的缓存。
        invalidateChatStateCache();
        // 读档即补全目标聊天的故事链派生字段与缺失手牌（不覆盖有效手牌）。
        lifecycle.hydrateArc().catch((err) => reportError('chat_changed.hydrateArc', err));
        // 进程内瞬态不属于任何聊天存档：切换聊天必须同时清空，防止串台。
        lifecycle.resetTransient();
        lifecycle.resetTurnMemory();
        clearTimeout(inputDebounceTimer);
        resetEphemeralState();
        clearDecisionPoolCache();
        liveInlineRoll = null;
        clearAllUndoTimers({ commitPending: true });
        closeMessageBadgePopover();
        microPanel?.close();
        microPanel?.clearDailyUndoPrompt?.();
        handPopover?.close();
        handPopover?.clearHistory?.();
        nudgePopover?.close();
        promptInspector?.close();
        floatingDock?.syncDisplayMode({ closeMicroPanel: false });
        arcReviewModal?.close();
        statusBadge?.ensureMounted();
        settingsDrawer?.refresh();
        refreshUI();
        renderAllMessageBadges({
          host,
          globalSettings: getGlobalSettings(host),
          chatState: getChatState(host),
          onRefresh: refreshUI,
        });
        // 酒馆切换聊天后 DOM 可能晚一拍刷新，补一次同步确保最新楼层控制条正确迁移。
        setTimeout(() => {
          statusBadge?.ensureMounted();
          refreshUI();
          renderAllMessageBadges({
            host,
            globalSettings: getGlobalSettings(host),
            chatState: getChatState(host),
            onRefresh: refreshUI,
          });
          nudgePopover?.notifyReady();
        }, 80);
      });
    }

    if (event_types.CHAT_CREATED) {
      eventSource.on(event_types.CHAT_CREATED, () => {
        try { handPopover?.flushDrafts?.(); } catch (err) { reportError('chat_created.flushHandDraft', err); }
        try { arcReviewModal?.flushDrafts?.(); } catch (err) { reportError('chat_created.flushArcReviewDraft', err); }
        try { microPanel?.flushDrafts?.(); } catch (err) { reportError('chat_created.flushMicroPanelDraft', err); }
        // 新开聊天：即使酒馆没有伴随 CHAT_CHANGED，也必须第一时间清空注入槽并中止旧聊天残留事务。
        lifecycle.clearLiveCue('chat_changed');
      });
    }

    if (event_types.MESSAGE_RENDERED) {
      eventSource.on(event_types.MESSAGE_RENDERED, (msgId) => {
        // O(1)：只刷新该楼层角标，绝不在高频事件里做 O(n) 全量重建。
        renderBadgeForMessageId(msgId, {
          host,
          globalSettings: getGlobalSettings(host),
          chatState: getChatState(host),
          onRefresh: refreshUI,
        });
        refreshUI();
      });
    }

    if (event_types.MESSAGE_SWIPED) {
      eventSource.on(event_types.MESSAGE_SWIPED, (msgId) => {
        renderBadgeForMessageId(msgId, {
          host,
          globalSettings: getGlobalSettings(host),
          chatState: getChatState(host),
          onRefresh: refreshUI,
        });
        refreshUI();
      });
    }

    if (event_types.MESSAGE_SWIPE_DELETED) {
      eventSource.on(event_types.MESSAGE_SWIPE_DELETED, (eventData) => {
        handleMessageSwipeDeleted(eventData);
        const msgId = Number(eventData?.messageId);
        const syncBadge = () => {
          if (!Number.isInteger(msgId) || msgId < 0) return;
          renderBadgeForMessageId(msgId, {
            host,
            globalSettings: getGlobalSettings(host),
            chatState: getChatState(host),
            onRefresh: refreshUI,
          });
        };
        syncBadge();
        refreshUI();
        // 原生删除 swipe 后会重渲染当前楼层，晚一拍同步角标与控制条。
        setTimeout(() => {
          syncBadge();
          refreshUI();
        }, 80);
      });
    }

    if (event_types.MESSAGE_DELETED) {
      eventSource.on(event_types.MESSAGE_DELETED, () => {
        lifecycle.clearLiveCue('message_deleted');
        // 删楼后「本轮结果」必须回退到仍然存在的最新已提交楼层，而不是停留在被删楼层。
        lifecycle.reconcileAfterMessageDeleted();
        liveInlineRoll = null;
        closeMessageBadgePopover();
        refreshUI();
        renderAllMessageBadges({
          host,
          globalSettings: getGlobalSettings(host),
          chatState: getChatState(host),
          onRefresh: refreshUI,
        });
        setTimeout(() => {
          refreshUI();
          renderAllMessageBadges({
            host,
            globalSettings: getGlobalSettings(host),
            chatState: getChatState(host),
            onRefresh: refreshUI,
          });
        }, 80);
      });
    }

    if (event_types.MESSAGE_EDITED) {
      eventSource.on(event_types.MESSAGE_EDITED, (msgId) => {
        // 只刷新该楼层角标与 UI，不清空回合事务。
        renderBadgeForMessageId(msgId, {
          host,
          globalSettings: getGlobalSettings(host),
          chatState: getChatState(host),
          onRefresh: refreshUI,
        });
        refreshUI();
      });
    }

    if (event_types.APP_READY) {
      eventSource.on(event_types.APP_READY, () => {
        statusBadge?.ensureMounted();
        refreshUI();
        renderAllMessageBadges({
          host,
          globalSettings: getGlobalSettings(host),
          chatState: getChatState(host),
          onRefresh: refreshUI,
        });
        nudgePopover?.notifyReady();
      });
    }
  }

  saveGlobalSettings(host);
}

if (typeof window !== 'undefined') {
  const jq = window.jQuery || window.$;
  if (typeof jq === 'function') {
    jq(() => {
      initFateDirector().catch((err) => console.error('[FateDirector] Init error:', err));
    });
  } else if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      initFateDirector().catch((err) => console.error('[FateDirector] Init error:', err));
    });
  } else {
    initFateDirector().catch((err) => console.error('[FateDirector] Init error:', err));
  }
}
