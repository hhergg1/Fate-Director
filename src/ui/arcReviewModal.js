import { saveChatState } from '../storage.js';
import {
  addRealHook,
  cancelActiveArc,
  fadeOutArc,
  forceNextAct,
  mutateArc,
  removeRealHook,
  reweaveCurrentAct,
} from '../storyArcEngine.js';
import { escapeHtml, bindEscapeToClose, withButtonLock } from './dom.js';
import { reportError } from '../core/diagnostics.js';

const PACING_OPTIONS = [
  { id: 'ai_judge', label: '🤖 AI自动踩点' },
  { id: 'decision_judge', label: '🧠 决策裁判' },
  { id: 'fixed_turns', label: '⏱ 固定轮数' },
  { id: 'manual', label: '✋ 纯手动' },
];

export function createArcReviewModal({
  host,
  getGlobalSettings,
  getChatState,
  getRuntimeData,
  getProbe,
  onOpenWriterConfig,
  onStateChanged,
}) {
  let backdrop = null;
  let busyMessage = '';
  let showDebug = false;
  let hookInput = '';
  let revealAll = false;
  let revealedNodes = new Set();
  let escapeUnsubscribe = null;
  let actionInFlight = false;

  function close() {
    escapeUnsubscribe?.();
    escapeUnsubscribe = null;
    actionInFlight = false;
    busyMessage = '';
    showDebug = false;
    hookInput = '';
    revealAll = false;
    revealedNodes = new Set();
    backdrop?.remove();
    backdrop = null;
  }

  /**
   * 动作互斥守卫：render() 会重建按钮，按钮级锁挡不住重建后的第二次点击，
   * 因此在模态级别再加一道在飞标志，确保 reroll / 重构等重操作不会并发执行。
   */
  function guardAction(asyncFn) {
    return async () => {
      if (actionInFlight) return;
      actionInFlight = true;
      try {
        return await asyncFn();
      } finally {
        actionInFlight = false;
      }
    };
  }

  /** withButtonLock + guardAction 的组合包装；异常统一上报诊断，不吞错。 */
  function lockAction(btn, asyncFn, loadingText) {
    const task = withButtonLock(btn, guardAction(asyncFn), loadingText);
    Promise.resolve(task).catch((err) => {
      actionInFlight = false;
      reportError('arcReview.action', err);
    });
  }

  function moduleLabel(runtimeData, id) {
    const mod = (runtimeData?.storyArcVectors?.modules || []).find((m) => m.id === id);
    return mod ? `${id} ${mod.name}` : id;
  }

  function buildCtx(globalSettings, chatState) {
    return {
      chatState,
      globalSettings,
      runtimeData: getRuntimeData(),
      probe: getProbe?.(),
      host,
    };
  }

  function render() {
    if (!backdrop) return;
    const globalSettings = getGlobalSettings();
    const chatState = getChatState();
    const arc = chatState.activeArc;
    const runtimeData = getRuntimeData();
    backdrop.setAttribute('data-fd-theme', globalSettings.theme || 'native');

    if (!arc) {
      close();
      return;
    }

    const isAi = arc.engineType === 'ai';
    const engineBadge = arc.decisionFast
      ? `<span class="fd-btn fd-btn-primary fd-mini-chip">🧠 纯决策极速链</span>`
      : isAi
        ? `<span class="fd-btn fd-btn-primary fd-mini-chip">🤖 AI 宏观编剧</span>`
        : `<span class="fd-btn fd-mini-chip">⚙️ 机械局势</span>`;
    const actNodes = arc.nodes?.length || 1;
    const pacingMode = arc.pacingMode || (isAi ? 'ai_judge' : 'fixed_turns');
    const plannedText = arc.plannedTurns > 0 ? `目标 ${arc.plannedTurns} 轮` : '∞ 无限滚动连载';

    const historyHtml = (arc.actHistory || []).length
      ? (arc.actHistory || []).map((item) => `<div class="fd-code-box">${escapeHtml(item)}</div>`).join('')
      : `<div class="fd-muted-note">暂无已完结幕纲（本幕持续滚动中）</div>`;

    const hooksHtml = (arc.realHooks || []).length
      ? (arc.realHooks || []).map((hook) => `
          <span class="fd-btn fd-mini-chip" style="${hook.used ? 'opacity:0.45;text-decoration:line-through;' : ''}" title="${escapeHtml(hook.text)}">
            ${escapeHtml(hook.id)} · ${escapeHtml(hook.text)}
            <button type="button" class="fd-btn fd-mini-chip" style="padding:0 3px;margin-left:3px;" data-fd-del-hook="${escapeHtml(hook.id)}" title="删除误判线头">✕</button>
          </span>
        `).join('')
      : `<span class="fd-muted-note">尚未捞到真实线头（绝不编造，后续由节拍裁判增量捕捉）</span>`;

    const nodesHtml = (arc.nodes || []).map((node, idx) => {
      const isCurrent = idx === arc.currentNodeIndex;
      const isDone = node.status === 'done' || idx < arc.currentNodeIndex;
      const unlocked = isDone || isCurrent || !globalSettings.arcFogOfWar || revealAll || revealedNodes.has(idx);
      const stateTag = isDone
        ? '✅ 已演完'
        : isCurrent
          ? `● 当前节（已演 ${node.turnsSpent || 0} 轮）`
          : '🎬 待演';
      const vectorsHtml = (node.eventVectors || []).length
        ? (node.eventVectors || []).map((vec) => `
            <span class="fd-btn fd-mini-chip" title="模块 ${escapeHtml(vec.moduleId)}">
              ${escapeHtml(vec.text)}
              <span class="fd-muted-note">[${escapeHtml(vec.moduleId)}]</span>
            </span>
          `).join('')
        : `<span class="fd-muted-note">（暂无事件向量）</span>`;
      const judgeHtml = node.lastJudge
        ? `<div class="fd-muted-note"><strong>AI 节拍裁判：</strong>${escapeHtml(node.lastJudge.decision)}（${escapeHtml(node.lastJudge.reason)}）</div>`
        : '';

      return `
        <div class="fd-card" style="${isCurrent ? 'border-color:var(--fd-accent);' : ''}">
          <div class="fd-card-title">
            <span>第 ${idx + 1}/${actNodes} 节 · ${escapeHtml(node.stage)} · ${stateTag}</span>
            <div style="display:flex;gap:4px;">
              ${!unlocked ? `<button type="button" class="fd-btn fd-mini-chip" data-fd-reveal-node="${idx}">👁️ 揭雾</button>` : ''}
            </div>
          </div>
          ${unlocked ? `
            <div style="display:flex;flex-direction:column;gap:6px;font-size:12px;">
              <div><strong>事件推力向量：</strong></div>
              <div style="display:flex;flex-wrap:wrap;gap:4px;">${vectorsHtml}</div>
              ${node.boundHookText ? `<div><strong>回收真实线头：</strong>${escapeHtml(node.boundHookText)}</div>` : ''}
              ${judgeHtml}
              <label class="fd-muted-note">本节局势目标（可微调，零道具/零台词）：</label>
              <textarea class="fd-textarea" style="min-height:66px;" data-fd-edit-goal="${idx}">${escapeHtml(node.situationGoal || '')}</textarea>
              <div class="fd-muted-note"><strong>推进里程碑：</strong>${escapeHtml(node.exitCriteria || '')}</div>
            </div>
          ` : `<div class="fd-muted-note">🌫️ 战争迷雾隐藏中（点击「👁️ 揭雾」或顶部「全部揭雾」查看）</div>`}
        </div>
      `;
    }).join('');

    const debugHtml = (arc.fallbackReason || arc.debug?.lastError || arc.debug?.lastRawPreview)
      ? `
        <details class="fd-card" ${showDebug ? 'open' : ''}>
          <summary class="fd-card-title" style="cursor:pointer;">
            <span>🪵 原始返回与排错</span>
            <button type="button" class="fd-btn fd-mini-chip" id="fd_review_toggle_debug">${showDebug ? '收起' : '展开'}</button>
          </summary>
          ${arc.fallbackReason ? `<div class="fd-error-box">降级原因：${escapeHtml(arc.fallbackReason)}</div>` : ''}
          ${arc.debug?.lastError ? `<div class="fd-error-box">最近错误：${escapeHtml(arc.debug.lastError)}</div>` : ''}
          <pre class="fd-report-raw" style="white-space:pre-wrap;word-break:break-word;max-height:260px;overflow:auto;">${escapeHtml(arc.debug?.lastRawPreview || '（无原始返回）')}</pre>
        </details>
      `
      : '';

    backdrop.innerHTML = `
      <div class="fd-modal" role="dialog" aria-label="故事链宏观局势审稿室">
        <div class="fd-modal-head">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong>👁️ 宏观局势审稿室 · 第 ${arc.actIndex || 1} 幕</strong>
            ${engineBadge}
            <span class="fd-btn fd-mini-chip">累计 ${arc.totalTurnsSpent || 0} 轮 / ${escapeHtml(plannedText)}</span>
            ${arc.isFinalAct ? '<span class="fd-btn fd-mini-chip fd-btn-warn">终幕收束</span>' : ''}
            <span class="fd-muted-note fd-num">${escapeHtml(arc.modelName || '')}${arc.durationMs ? ` · ${(arc.durationMs / 1000).toFixed(1)}s` : ''}</span>
            ${arc.bgStatus === 'judging' ? '<span class="fd-btn fd-mini-chip">⏳ 裁判中...</span>' : ''}
            ${arc.bgStatus === 'rolling_act' ? `<span class="fd-btn fd-mini-chip">⏳ ${escapeHtml(arc.bgStatusText || '续编下一幕...')}</span>` : ''}
          </div>
          <button type="button" class="fd-btn fd-btn-ghost fd-icon-btn" id="fd_review_close">✕</button>
        </div>
        <div class="fd-modal-pane">
          <div class="fd-card">
            <div class="fd-card-title"><span>🎬 ${escapeHtml(arc.actTitle || arc.arcTitle || '本幕')}</span><span class="fd-muted-note">${escapeHtml(arc.actPremise || '')}</span></div>
            <div class="fd-grid-2">
              <label>节拍模式
                <select class="fd-input" id="fd_review_pacing">
                  ${PACING_OPTIONS.map((opt) => `<option value="${opt.id}" ${pacingMode === opt.id ? 'selected' : ''}>${opt.label}</option>`).join('')}
                </select>
              </label>
              <div class="fd-muted-note" style="align-self:end;">${escapeHtml(arc.selectionReason || '')}</div>
            </div>
            <div style="display:flex;flex-direction:column;gap:4px;font-size:12px;margin-top:6px;">
              ${arc.themePrompt ? `<div><strong>主题：</strong>「${escapeHtml(arc.themePrompt)}」</div>` : ''}
              <div><strong>骨架：</strong>${escapeHtml(arc.skeletonName || arc.skeletonId || '自然推进')}</div>
              <div><strong>主模块：</strong>${(arc.primaryModuleIds || []).map((id) => escapeHtml(moduleLabel(runtimeData, id))).join('、')}${arc.spiceModuleId ? ` ｜ 调剂：${escapeHtml(moduleLabel(runtimeData, arc.spiceModuleId))}` : ''}</div>
              <div><strong>诊断：</strong>${escapeHtml(arc.diagnosis?.currentScene || '')} ｜ ${escapeHtml(arc.diagnosis?.atmosphere || '')} ｜ ${escapeHtml(arc.diagnosis?.relationship || '')}</div>
              ${arc.alreadyHappened ? `<div><strong>已发生（禁止重演）：</strong>${escapeHtml(arc.alreadyHappened)}</div>` : ''}
            </div>
          </div>

          ${(arc.actHistory || []).length ? `
            <details class="fd-card">
              <summary class="fd-card-title" style="cursor:pointer;"><span>📜 前情幕纲记录（最近 6 幕）</span></summary>
              <div style="display:flex;flex-direction:column;gap:4px;margin-top:6px;">${historyHtml}</div>
            </details>
          ` : ''}

          <div class="fd-card">
            <div class="fd-card-title"><span>🧵 真实伏笔雷达（仅来自真实对话，上限 5 条）</span></div>
            <div style="display:flex;flex-wrap:wrap;gap:4px;">${hooksHtml}</div>
            <div class="fd-row" style="margin-top:6px;">
              <input type="text" class="fd-input" style="flex:1;" id="fd_add_hook_input" maxlength="35" value="${escapeHtml(hookInput)}" placeholder="手动新增一条真实线头（≤35字）">
              <button type="button" class="fd-btn fd-btn-primary fd-mini-chip" id="fd_add_hook_btn">＋ 新增</button>
            </div>
          </div>

          <div class="fd-row" style="justify-content:flex-end;">
            <button type="button" class="fd-btn fd-mini-chip" id="fd_review_reveal_all">${revealAll ? '🌫️ 恢复未演迷雾' : '👁️ 全部揭雾'}</button>
          </div>

          ${nodesHtml}
          ${busyMessage ? `<div class="fd-success-box">${escapeHtml(busyMessage)}</div>` : ''}
          ${debugHtml}
        </div>
        <div class="fd-modal-head" style="border-top:var(--fd-divider);border-bottom:none;">
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" class="fd-btn" id="fd_review_reweave_act">🪄 重构本幕</button>
            <button type="button" class="fd-btn" id="fd_review_force_next">⏭ 提前滚入下一幕</button>
            <button type="button" class="fd-btn" id="fd_review_fade">🌊 顺势淡出</button>
          </div>
          <div style="display:flex;gap:6px;align-items:center;">
            <button type="button" class="fd-btn fd-btn-warn" id="fd_review_cancel">🗑️ 立即取消故事链</button>
          </div>
        </div>
      </div>
    `;

    backdrop.querySelector('#fd_review_close')?.addEventListener('click', close);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) close();
    });

    backdrop.querySelector('#fd_review_toggle_debug')?.addEventListener('click', () => {
      showDebug = !showDebug;
      render();
    });

    backdrop.querySelector('#fd_review_pacing')?.addEventListener('change', (e) => {
      mutateArc(arc, (a) => { a.pacingMode = e.target.value; });
      saveChatState(host);
      onStateChanged?.();
      render();
    });

    backdrop.querySelector('#fd_review_reveal_all')?.addEventListener('click', () => {
      revealAll = !revealAll;
      render();
    });

    for (const btn of backdrop.querySelectorAll('[data-fd-reveal-node]')) {
      btn.addEventListener('click', () => {
        revealedNodes.add(Number(btn.getAttribute('data-fd-reveal-node')));
        render();
      });
    }

    backdrop.querySelector('#fd_add_hook_input')?.addEventListener('input', (e) => {
      hookInput = e.target.value;
    });

    backdrop.querySelector('#fd_add_hook_btn')?.addEventListener('click', (e) => {
      const btn = e.currentTarget;
      lockAction(btn, async () => {
        if (!addRealHook(arc, hookInput)) {
          busyMessage = '该线头为空或已存在。';
          render();
          return;
        }
        hookInput = '';
        saveChatState(host);
        onStateChanged?.();
        render();
      });
    });

    for (const btn of backdrop.querySelectorAll('[data-fd-del-hook]')) {
      btn.addEventListener('click', () => {
        lockAction(btn, async () => {
          removeRealHook(arc, btn.getAttribute('data-fd-del-hook'));
          saveChatState(host);
          onStateChanged?.();
          render();
        });
      });
    }

    // 目标编辑是 textarea 的 input 事件（同步落盘、无异步窗口）：withButtonLock 会禁用控件
    // 并回写 textContent，反而破坏连续输入，故这里保持逐键保存不加按钮锁。
    for (const ta of backdrop.querySelectorAll('[data-fd-edit-goal]')) {
      ta.addEventListener('input', () => {
        const idx = Number(ta.getAttribute('data-fd-edit-goal'));
        mutateArc(arc, (a) => {
          if (a.nodes?.[idx]) a.nodes[idx].situationGoal = ta.value.slice(0, 85);
        });
        saveChatState(host);
        onStateChanged?.();
      });
    }

    backdrop.querySelector('#fd_review_reweave_act')?.addEventListener('click', (e) => {
      const btn = e.currentTarget;
      lockAction(btn, async () => {
        busyMessage = '🤖 正在重新规划本幕 3~4 节宏观局势脊梁...';
        render();
        try {
          await reweaveCurrentAct(arc, buildCtx(globalSettings, chatState));
          busyMessage = '本幕局势脊梁已重构。';
        } catch (err) {
          busyMessage = `重构本幕失败：${err.message || err}`;
          reportError('arcReview.reweaveAct', err);
        }
        arc.bgStatus = 'idle';
        arc.bgStatusText = '';
        saveChatState(host);
        onStateChanged?.();
        render();
      }, '⏳ 重构中...');
    });

    backdrop.querySelector('#fd_review_force_next')?.addEventListener('click', (e) => {
      const btn = e.currentTarget;
      lockAction(btn, async () => {
        busyMessage = '⏭ 正在提前滚入下一幕并续编...';
        render();
        try {
          await forceNextAct(arc, buildCtx(globalSettings, chatState));
          busyMessage = arc.isFadingOut ? '故事链已圆满收束。' : `已滚动到第 ${arc.actIndex} 幕。`;
        } catch (err) {
          busyMessage = `滚幕失败：${err.message || err}`;
          reportError('arcReview.forceNextAct', err);
        }
        arc.bgStatus = 'idle';
        arc.bgStatusText = '';
        saveChatState(host);
        onStateChanged?.();
        render();
      }, '⏳ 滚幕中...');
    });

    backdrop.querySelector('#fd_review_fade')?.addEventListener('click', (e) => {
      const btn = e.currentTarget;
      lockAction(btn, async () => {
        fadeOutArc(chatState);
        saveChatState(host);
        busyMessage = '已标记为顺势淡出：将在下一轮温和收束后结束故事链。';
        onStateChanged?.();
        render();
      });
    });

    backdrop.querySelector('#fd_review_cancel')?.addEventListener('click', (e) => {
      const btn = e.currentTarget;
      lockAction(btn, async () => {
        cancelActiveArc(chatState);
        saveChatState(host);
        onStateChanged?.();
        close();
      });
    });
  }

  function open() {
    if (typeof document === 'undefined') return;
    if (!getChatState().activeArc) return;
    if (!backdrop) {
      backdrop = document.createElement('div');
      backdrop.className = 'fd-modal-backdrop fd-portal-root';
      document.body.appendChild(backdrop);
    }
    // 审稿室可反复打开：仅在未绑定时挂一次 Esc，close() 里解绑。
    if (!escapeUnsubscribe) escapeUnsubscribe = bindEscapeToClose(() => Boolean(backdrop), close);
    busyMessage = '';
    showDebug = false;
    hookInput = '';
    revealAll = false;
    revealedNodes = new Set();
    render();
    const pane = backdrop?.querySelector('.fd-modal-pane');
    if (pane) pane.scrollTop = 0;
  }

  return { open, close, render };
}
