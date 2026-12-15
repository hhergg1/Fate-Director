import { getChatState, getGlobalSettings, saveChatState, saveGlobalSettings } from './src/storage.js';
import { resetEphemeralState, invalidateChatStateCache } from './src/core/store.js';
import { getMergedRuntimeData, loadBaseData } from './src/dataLoader.js';
import { probeContext } from './src/contextProbe.js';
import { detectInlineRoll, stripInlineRoll } from './src/inlineRollParser.js';
import { createLifecycleController } from './src/lifecycle.js';
import { abortArcTasks, advanceArcNode } from './src/storyArcEngine.js';
import { clearDecisionPoolCache } from './src/singleTurnEngine.js';
import { applyTheme } from './src/ui/themeManager.js';
import { createStatusBadge } from './src/ui/statusBadge.js';
import { createFloatingDock } from './src/ui/floatingDock.js';
import { createWandMenuEntry } from './src/ui/wandMenuEntry.js';
import { showToastMessage } from './src/ui/dom.js';
import {
  clearAllUndoTimers,
  closeMessageBadgePopover,
  renderAllMessageBadges,
  renderBadgeForMessageId,
} from './src/ui/messageBadge.js';
import { createMicroPanel } from './src/ui/microPanel.js';
import { createWorkbenchModal } from './src/ui/workbenchModal.js';
import { createArcReviewModal } from './src/ui/arcReviewModal.js';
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
let baseData = null;
let runtimeData = null;
let liveInlineRoll = null;
let inputDebounceTimer = null;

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

let statusBadge = null;
let floatingDock = null;
let wandMenuEntry = null;
let microPanel = null;
let workbenchModal = null;
let arcReviewModal = null;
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
  if (typeof document !== 'undefined' && document.querySelector?.('.fd-modal-backdrop')) return true;
  return false;
}

function refreshUI() {
  const gs = getGlobalSettings(host);
  const cs = getChatState(host);
  applyTheme(gs.theme);
  const controlArgs = buildControlArgs();
  statusBadge?.update(controlArgs);
  floatingDock?.update(controlArgs);
  wandMenuEntry?.update();
  microPanel?.render();
  arcReviewModal?.render();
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
  onStateUpdated: refreshUI,
  onLivePulse: () => statusBadge?.triggerPulse(),
});

// Register interceptor synchronously so SillyTavern always resolves manifest.generate_interceptor
globalThis.fateDirectorInterceptor = async function fateDirectorInterceptor(chat, contextSize, abort, type) {
  try {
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

function attachDomListeners() {
  if (typeof document === 'undefined') return;

  document.addEventListener('input', (e) => {
    const target = e.target;
    if (!target || target.id !== 'send_textarea') return;
    clearTimeout(inputDebounceTimer);
    inputDebounceTimer = setTimeout(() => {
      liveInlineRoll = detectInlineRoll(target.value);
      refreshUI();
    }, 80);
  });

  document.addEventListener('click', (e) => {
    if (e.target?.closest?.('#send_but')) {
      preCaptureInlineRollFromInput();
    }
  }, true);

  document.addEventListener('keydown', (e) => {
    if (e.target?.id === 'send_textarea' && e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey) {
      preCaptureInlineRollFromInput();
      return;
    }

    const gs = getGlobalSettings(host);
    if (gs.hotkeysEnabled === false || !e.altKey) return;
    const key = String(e.key || '').toLowerCase();
    if (key === 'd') {
      e.preventDefault();
      microPanel?.toggle(statusBadge?.getAnchorElement());
    } else if (key === 'r') {
      e.preventDefault();
      lifecycle.toggleArmedRoll();
      refreshUI();
    }
  }, true);
}

async function initFateDirector() {
  const ctx = host.getContext();
  if (!ctx) return;

  await ensureRuntimeData();
  const gs = getGlobalSettings(host);
  applyTheme(gs.theme);

  workbenchModal = createWorkbenchModal({
    host,
    lifecycle,
    getGlobalSettings: () => getGlobalSettings(host),
    getChatState: () => getChatState(host),
    getRuntimeData: () => runtimeData,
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
  });

  arcReviewModal = createArcReviewModal({
    host,
    getGlobalSettings: () => getGlobalSettings(host),
    getChatState: () => getChatState(host),
    getRuntimeData: () => runtimeData,
    getProbe: () => probeContext(host),
    onOpenWriterConfig: () => workbenchModal?.open('arc'),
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
    onOverlayVisibilityChanged: () => floatingDock?.syncVisibility(),
    onSetDisplayMode: setDisplayMode,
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
      refreshUI();
    },
    onToggleDaily: async () => {
      await lifecycle.toggleDailyEnabled();
      refreshUI();
    },
    onToggleArc: async () => {
      await lifecycle.toggleArcPaused();
      refreshUI();
    },
    onOpenArcPanel: (anchor) => microPanel?.openLauncher(anchor || statusBadge?.getAnchorElement()),
    onClearDice: () => {
      lifecycle.cancelArmedRoll();
      refreshUI();
    },
    onSetArcDailyMode: (mode) => {
      lifecycle.setArcDailyMode(mode);
      refreshUI();
    },
    onSetDisplayMode: setDisplayMode,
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
        await advanceArcNode(arc, {
          chatState: cs,
          globalSettings: getGlobalSettings(host),
          runtimeData,
          probe: probeContext(host),
          host,
        });
        saveChatState(host);
        refreshUI();
        return arc;
      },
      openArcReview: () => arcReviewModal?.open(),
      diceVisibility: () => getGlobalSettings(host).dice?.visibilityMode || 'visible',
      onStateChanged: refreshUI,
      // 显式注入幂等的暂停/恢复：直接设定目标态，不依赖「翻转」语义。
      arcPause: () => lifecycle.setArcPaused(true),
      arcResume: () => lifecycle.setArcPaused(false),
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
        try {
          const res = await lifecycle.commitReceivedMessage(msgId);
          liveInlineRoll = null;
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

    if (event_types.GENERATION_STOPPED) {
      eventSource.on(event_types.GENERATION_STOPPED, () => {
        lifecycle.clearLiveCue('stopped');
        refreshUI();
      });
    }

    if (event_types.CHAT_CHANGED) {
      eventSource.on(event_types.CHAT_CHANGED, () => {
        abortArcTasks('all', 'chat_changed');
        lifecycle.clearLiveCue('chat_changed');
        // 新聊天必须重新读取自己的 chatMetadata（含已提交的 lastTurnReport），不能吃上一聊天的缓存。
        invalidateChatStateCache();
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
        floatingDock?.syncDisplayMode({ closeMicroPanel: false });
        arcReviewModal?.close();
        statusBadge?.ensureMounted();
        settingsDrawer?.refresh();
        refreshUI();
        lifecycle.checkArcTimelineDrift();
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
        }, 80);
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

    if (event_types.MESSAGE_DELETED) {
      eventSource.on(event_types.MESSAGE_DELETED, () => {
        lifecycle.clearLiveCue('message_deleted');
        lifecycle.checkArcTimelineDrift();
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
          lifecycle.checkArcTimelineDrift();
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
