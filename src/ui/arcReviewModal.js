/**
 * 宏观局势审稿室（Phase 4A.3：分镜时间轴）
 *
 * 版式自上而下分四段：
 *  1. 顶部紧凑元信息带：幕标题 / 骨架 / 已演轮数 / 节拍模式分段控制器 / 全揭迷雾 / 排错原文；
 *  2. 中部开场幕纲 + 分镜时间轴：已演节紧凑折叠，当前节可编辑，未演节受战争迷雾保护；
 *  3. 底部真实伏笔池：横向可删 Tag + 单行新增；
 *  4. 独立操作栏：左侧编排动作，右侧收尾动作。
 * 事件绑定只使用简单选择器（#id / [attr] / .class），以兼容单元测试的手写解析型假 DOM。
 */
import { saveChatState } from '../storage.js';
import { APP_DISPLAY_NAME } from '../constants.js';
import {
  addRealHook,
  cancelActiveArc,
  draftSingleArcNode,
  fadeOutArc,
  forceNextAct,
  isWriterConfigured,
  mutateArc,
  normalizeArcNodes,
  removeRealHook,
  resolveArcTurnState,
  resolveNodeBudget,
  reweaveCurrentAct,
  SUB_STATE_LABELS,
} from '../storyArcEngine.js';
import { isDecisionAvailable } from '../decisionGateway.js';
import { escapeHtml, bindEscapeToClose, withButtonLock } from './dom.js';
import { reportError } from '../core/diagnostics.js';

const PACING_OPTIONS = [
  { id: 'ai_judge', label: 'AI裁判' },
  { id: 'decision_judge', label: '决策裁判' },
  { id: 'fixed_turns', label: '固定轮数' },
  { id: 'manual', label: '纯手动' },
];

const ARC_MODE_LABELS = {
  lexicon_blend: '双模块混血',
  custom_pure: '纯净主题',
  custom_guided: '主题 + 指定风味',
  ai_writer: 'AI 编剧',
};

const INTENSITY_LABELS = { light: '轻日常', tension: '情感张力', intense: '强冲突' };

// 与旧版一致：局势目标以一句话为限；里程碑判据略长，但仍做上限保护。
const GOAL_MAX_CHARS = 85;
const EXIT_MAX_CHARS = 160;

export function createArcReviewModal({
  host,
  getGlobalSettings,
  getChatState,
  getRuntimeData,
  getProbe,
  onOpenWriterConfig,
  onStateChanged,
  onOverlayVisibilityChanged,
}) {
  let backdrop = null;
  let busyMessage = '';
  let showDebug = false;
  let hookInput = '';
  let revealAll = false;
  let revealedNodes = new Set();
  // 拐点暗牌：默认遮罩，点「窥视」才临时展示。
  let twistRevealed = false;
  // 待演节点的展开状态：默认收起成一行，点一下才展开编辑。
  let expandedNodes = new Set();
  let escapeUnsubscribe = null;
  let actionInFlight = false;
  // 单节 AI 增补：正在编辑哪一节、是否在飞、上一轮结果提示。
  let draftingNodeIndex = null;
  let nodeDraftBusy = false;
  let nodeDraftMessage = '';
  // 在飞请求的代次与中止器：关窗 / 新请求 / 结构变更时立即失效，迟到的结果绝不回写。
  let draftRequestSeq = 0;
  let activeDraftController = null;
  // 未保存修改保护：节点目标 / 线头 / 增删 / AI 回写都会置脏。
  let isDirty = false;
  let discardConfirm = false;

  function abortActiveDraft() {
    draftRequestSeq += 1;
    activeDraftController?.abort();
    activeDraftController = null;
    nodeDraftBusy = false;
  }

  function close() {
    abortActiveDraft();
    escapeUnsubscribe?.();
    escapeUnsubscribe = null;
    actionInFlight = false;
    busyMessage = '';
    showDebug = false;
    hookInput = '';
    revealAll = false;
    revealedNodes = new Set();
    twistRevealed = false;
    expandedNodes = new Set();
    draftingNodeIndex = null;
    nodeDraftMessage = '';
    isDirty = false;
    discardConfirm = false;
    backdrop?.remove();
    backdrop = null;
    onOverlayVisibilityChanged?.();
  }

  /** 关闭入口统一走这里：有未保存修改时先展开内联确认，无修改一秒即关。 */
  function requestClose() {
    if (!backdrop) return;
    if (discardConfirm) {
      discardConfirm = false;
      render();
      return;
    }
    if (!isDirty) {
      close();
      return;
    }
    discardConfirm = true;
    render();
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

  /** 结构校准必须走 mutateArc：既重排预算，也递增 revision 让在飞异步任务失效。 */
  function calibrateArc(arc) {
    let result = null;
    mutateArc(arc, (a) => { result = normalizeArcNodes(a); });
    return result || { removed: 0, reallocated: 0, pending: 0, remaining: 0 };
  }

  /** 节拍模式分段控制器：决策模型不可用时禁用「决策裁判」而不是报错。 */
  function pacingSegmentedHtml(pacingMode, decisionAvailable) {
    const items = PACING_OPTIONS.map((opt) => {
      const active = pacingMode === opt.id;
      const disabled = opt.id === 'decision_judge' && !decisionAvailable;
      const disabledAttr = disabled ? ' disabled' : '';
      const titleAttr = disabled ? ' title="决策模型未启用，不可选"' : '';
      return `<button type="button" class="fd-segmented-item${active ? ' fd-active' : ''}" data-fd-pacing="${escapeHtml(opt.id)}" aria-pressed="${active ? 'true' : 'false'}"${disabledAttr}${titleAttr}>${escapeHtml(opt.label)}</button>`;
    }).join('');
    return `<div class="fd-segmented" role="group" aria-label="节拍模式">${items}</div>`;
  }

  /** 顶部紧凑元信息带：幕标题 / 骨架 / 已演轮数 / 节拍模式 / 全揭迷雾 / 排错原文。 */
  function metaStripHtml(arc, pacingMode, decisionAvailable, plannedText, hasDebugContent) {
    const rhythm = resolveArcTurnState(arc);
    const twist = arc.twist;
    const twistChip = twist
      ? (twist.triggered
        ? `<span class="fd-btn fd-mini-chip">🃏 已触发：${escapeHtml(arc.twistModifier?.name || twist.title || twist.id)}</span>`
        : (twistRevealed
          ? `<span class="fd-btn fd-mini-chip fd-twist-mask">🃏 ${escapeHtml(twist.title || twist.id)} · 第 ${twist.targetStageIndex + 1} 节揭晓</span>
             <button type="button" class="fd-btn fd-mini-chip" id="fd_twist_hide">收起</button>`
          : `<span class="fd-btn fd-mini-chip fd-twist-mask">🃏 拐点暗牌 · 待第 ${twist.targetStageIndex + 1} 节落子揭晓</span>
             <button type="button" class="fd-btn fd-mini-chip" id="fd_twist_peek">窥视</button>`)
        + `<button type="button" class="fd-btn fd-mini-chip fd-btn-ghost" id="fd_twist_remove" title="移除本幕暗牌">移除</button>`)
      : '';
    return `
      <div class="fd-meta-strip">
        <span class="fd-btn fd-mini-chip">🎬 第 ${arc.actIndex || 1} 幕 · ${escapeHtml(arc.actTitle || arc.arcTitle || '本幕')}</span>
        <span class="fd-btn fd-mini-chip">${escapeHtml(ARC_MODE_LABELS[arc.arcMode] || '双模块混血')}${arc.serialMode ? ' · 连载' : ''}</span>
        <span class="fd-btn fd-mini-chip">烈度：${escapeHtml(INTENSITY_LABELS[arc.intensityTier] || '情感张力')}</span>
        <span class="fd-btn fd-mini-chip">${escapeHtml(SUB_STATE_LABELS[rhythm.subState] || '推进')} · 本节 ${Math.min(rhythm.budgetTurns, rhythm.turnsSpent + 1)}/${rhythm.budgetTurns} 轮</span>
        ${twistChip}
        <span class="fd-muted-note">骨架：${escapeHtml(arc.skeletonName || arc.skeletonId || '自然推进')}</span>
        <span class="fd-btn fd-mini-chip fd-num">已演 ${arc.totalTurnsSpent || 0} 轮 / ${escapeHtml(plannedText)}</span>
        ${pacingSegmentedHtml(pacingMode, decisionAvailable)}
        <button type="button" class="fd-btn fd-mini-chip" id="fd_review_reveal_all">${revealAll ? '🌫️ 恢复未演迷雾' : '👁️ 全揭迷雾'}</button>
        ${hasDebugContent ? `<button type="button" class="fd-btn fd-mini-chip" id="fd_review_toggle_debug">${showDebug ? '🪵 收起排错' : '🪵 排错原文'}</button>` : ''}
      </div>
    `;
  }

  /**
   * 单个分镜节点：
   *  - 已演：紧凑单行，只保留 ✓ / stage / 已演轮数；
   *  - 当前：高亮，展示向量胶囊、上次裁判理由徽章、可逐键编辑 goal / exitCriteria；
   *  - 未演：战争迷雾开启时只给「揭开此节」，揭开后与当前节同样可读可编辑。
   */
  function timelineNodeHtml(node, idx, arc, actNodes, globalSettings, writerReady = false) {
    const currentIdx = Number.isInteger(arc.currentNodeIndex) ? arc.currentNodeIndex : 0;
    const isDone = idx < currentIdx || node.status === 'done';
    const isCurrent = !isDone && idx === currentIdx;
    const isFogged = !isDone && !isCurrent
      && Boolean(globalSettings.arcFogOfWar)
      && !revealAll
      && !revealedNodes.has(idx);
    const turns = Number(node.turnsSpent) || 0;
    const stage = escapeHtml(node.stage || '推进');

    const classes = ['fd-timeline-node'];
    if (isDone) classes.push('fd-node-done');
    else if (isCurrent) classes.push('fd-node-current');
    else classes.push('fd-node-upcoming');
    if (isFogged) classes.push('fd-node-fog');

    const statusPill = isDone
      ? `<span class="fd-status-pill fd-pill-ok">✓ 已演 ${turns} 轮</span>`
      : isCurrent
        ? `<span class="fd-status-pill fd-pill-ok">● 当前节</span><span class="fd-muted-note">已演 ${turns}/${resolveNodeBudget(node)} 轮</span>`
        : isFogged
          ? '<span class="fd-status-pill fd-pill-muted">🌫️ 迷雾</span>'
          : '<span class="fd-status-pill fd-pill-muted">🎬 待演</span>';
    const isExpanded = isCurrent || revealAll || expandedNodes.has(idx) || draftingNodeIndex === idx;

    const headHtml = `
      <div class="fd-node-head">
        <span class="fd-node-stage${!isDone && !isFogged ? ' fd-node-clickable' : ''}" ${!isDone && !isFogged ? `data-fd-expand-node="${idx}"` : ''}>${isDone ? '✓ ' : ''}第 ${idx + 1}/${actNodes} 节 · ${stage}</span>
        ${statusPill}
        ${isFogged ? `<button type="button" class="fd-btn fd-mini-chip" data-fd-reveal-node="${idx}">👁️ 揭开此节</button>` : ''}
        ${!isDone && !isFogged ? `<button type="button" class="fd-btn fd-mini-chip" data-fd-ai-node="${idx}" title="${writerReady ? 'AI 生成本节' : '词库生成本节'}">${writerReady ? '✨' : '🎲'}</button>` : ''}
        ${!isDone && actNodes > 1 ? `<button type="button" class="fd-btn fd-mini-chip fd-btn-ghost" data-fd-delete-node="${idx}" title="删除本节">×</button>` : ''}
      </div>
    `;

    if (isDone) {
      return `<div class="${classes.join(' ')}">${headHtml}</div>`;
    }

    if (isFogged) {
      return `
        <div class="${classes.join(' ')}">
          ${headHtml}
          <div class="fd-node-body fd-muted-note">🌫️ 战争迷雾隐藏中（点击「👁️ 揭开此节」或顶部「全揭迷雾」查看）</div>
        </div>
      `;
    }

    if (!isExpanded) {
      return `
        <div class="${classes.join(' ')}">
          ${headHtml}
          <div class="fd-node-body fd-muted-note">${escapeHtml(node.situationGoal || '点击节名展开编辑')}</div>
        </div>
      `;
    }

    const vectorsHtml = (node.eventVectors || []).length
      ? (node.eventVectors || []).map((vec) => `
          <span class="fd-preview-chip" title="模块 ${escapeHtml(vec.moduleId)}">
            ${escapeHtml(vec.text)}
            <span class="fd-muted">[${escapeHtml(vec.moduleId)}]</span>
          </span>
        `).join('')
      : '<span class="fd-muted-note">（暂无事件向量）</span>';

    const judgeHtml = node.lastJudge
      ? `<div class="fd-row"><span class="fd-status-pill fd-pill-muted">🧠 上次裁判：${escapeHtml(node.lastJudge.decision)} · ${escapeHtml(node.lastJudge.reason)}</span></div>`
      : '';

    return `
      <div class="${classes.join(' ')}">
        ${headHtml}
        ${draftingNodeIndex === idx ? `
          <div class="fd-node-draft-row">
            <input type="text" class="fd-input" id="fd_node_hint_input" maxlength="120" placeholder="一句想法（可留空）：这一节你想看到什么？">
            <div class="fd-row" style="justify-content:flex-end;gap:4px;">
              <button type="button" class="fd-btn fd-btn-primary fd-mini-chip" id="fd_node_hint_generate" ${nodeDraftBusy ? 'disabled' : ''}>${nodeDraftBusy ? '⏳ 生成中…' : writerReady ? '✨ 生成' : '🎲 词库生成'}</button>
              <button type="button" class="fd-btn fd-mini-chip" id="fd_node_hint_cancel">取消</button>
            </div>
            ${nodeDraftMessage ? `<div class="fd-muted-note">${escapeHtml(nodeDraftMessage)}</div>` : ''}
          </div>` : ''}
        <div class="fd-node-body">
          <div class="fd-muted-note">事件推力向量</div>
          <div class="fd-row">${vectorsHtml}</div>
          ${node.boundHookText ? `<div class="fd-muted-note">回收真实线头：${escapeHtml(node.boundHookText)}</div>` : ''}
          ${judgeHtml}
          <div class="fd-muted-note">本节局势目标（可微调，零道具/零台词）</div>
          <textarea class="fd-textarea" data-fd-edit-goal="${idx}">${escapeHtml(node.situationGoal || '')}</textarea>
          <div class="fd-muted-note">推进里程碑 exitCriteria（达成即切下一节）</div>
          <textarea class="fd-textarea" data-fd-edit-exit="${idx}">${escapeHtml(node.exitCriteria || '')}</textarea>
        </div>
      </div>
    `;
  }

  /** 底部真实伏笔池：横向可删 Tag + 单行输入。 */
  function hookPoolHtml(arc) {
    const hooks = arc.realHooks || [];
    const tagsHtml = hooks.length
      ? hooks.map((hook) => `
          <span class="fd-hook-tag${hook.used ? ' fd-muted' : ''}" title="${escapeHtml(hook.text)}${hook.used ? '（已回收）' : ''}">
            <span>${escapeHtml(hook.id)} · ${escapeHtml(hook.text)}</span>
            <button type="button" class="fd-btn fd-btn-ghost fd-mini-chip" data-fd-del-hook="${escapeHtml(hook.id)}" title="删除误判线头">✕</button>
          </span>
        `).join('')
      : '<span class="fd-muted-note">尚未捞到真实线头（绝不编造，后续由节拍裁判增量捕捉）</span>';

    return `
      <div class="fd-hook-pool">
        <div class="fd-section-title">🧵 真实伏笔池（仅来自真实对话，上限 5 条）</div>
        <div class="fd-row">${tagsHtml}</div>
        <div class="fd-row">
          <input type="text" class="fd-input" id="fd_add_hook_input" maxlength="35" value="${escapeHtml(hookInput)}" placeholder="手动新增一条真实线头（≤35字）" style="flex:1;">
          <button type="button" class="fd-btn fd-btn-primary fd-mini-chip" id="fd_add_hook_btn">＋ 新增</button>
        </div>
      </div>
    `;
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
    const writerReady = isWriterConfigured(globalSettings, host);
    const engineBadge = arc.decisionFast
      ? `<span class="fd-btn fd-btn-primary fd-mini-chip">🧠 纯决策极速链</span>`
      : isAi
        ? `<span class="fd-btn fd-btn-primary fd-mini-chip">🤖 AI 宏观编剧</span>`
        : `<span class="fd-btn fd-mini-chip">⚙️ 机械局势</span>`;
    const actNodes = arc.nodes?.length || 1;
    const pacingMode = arc.pacingMode || (isAi ? 'ai_judge' : 'fixed_turns');
    const plannedText = arc.plannedTurns > 0 ? `目标 ${arc.plannedTurns} 轮` : '∞ 无限滚动连载';
    const decisionAvailable = isDecisionAvailable(globalSettings);
    const hasDebugContent = Boolean(arc.fallbackReason || arc.debug?.lastError || arc.debug?.lastRawPreview);

    const openingHtml = `
      <div class="fd-card-title">
        <span>🎬 ${escapeHtml(arc.actTitle || arc.arcTitle || '本幕')}</span>
        <span class="fd-muted-note">${escapeHtml(arc.actPremise || '')}</span>
      </div>
      ${arc.selectionReason ? `<div class="fd-muted-note">${escapeHtml(arc.selectionReason)}</div>` : ''}
      <div class="fd-grid-2">
        <div class="fd-setting-main">
          <div class="fd-setting-title">🧲 全幕长线主轴</div>
          <input type="text" class="fd-input" id="fd_review_gravity" maxlength="120" value="${escapeHtml(arc.arcGravity || '')}" placeholder="一句话主轴：始终作为最高锚点">
          ${arc.themePrompt ? `<div class="fd-setting-title">主题</div><div class="fd-setting-desc">「${escapeHtml(arc.themePrompt)}」</div>` : ''}
          <div class="fd-setting-title">骨架</div>
          <div class="fd-setting-desc">${escapeHtml(arc.skeletonName || arc.skeletonId || '自然推进')}</div>
          <div class="fd-setting-title">主模块</div>
          <div class="fd-setting-desc">${(arc.primaryModuleIds || []).map((id) => escapeHtml(moduleLabel(runtimeData, id))).join('、')}${arc.spiceModuleId ? ` ｜ 调剂：${escapeHtml(moduleLabel(runtimeData, arc.spiceModuleId))}` : ''}</div>
        </div>
        <div class="fd-setting-main">
          <div class="fd-setting-title">诊断</div>
          <div class="fd-setting-desc">${escapeHtml(arc.diagnosis?.currentScene || '')} ｜ ${escapeHtml(arc.diagnosis?.atmosphere || '')} ｜ ${escapeHtml(arc.diagnosis?.relationship || '')}</div>
          ${arc.alreadyHappened ? `<div class="fd-setting-title">已发生（禁止重演）</div><div class="fd-setting-desc">${escapeHtml(arc.alreadyHappened)}</div>` : ''}
        </div>
      </div>
    `;

    const historyHtml = (arc.actHistory || []).length
      ? (arc.actHistory || []).map((item) => `<div class="fd-code-box">${escapeHtml(item)}</div>`).join('')
      : '';
    const historyDetails = historyHtml
      ? `<details class="fd-card fd-section-card"><summary class="fd-card-title"><span>📜 前情幕纲记录（最近 6 幕）</span></summary>${historyHtml}</details>`
      : '';

    const nodesHtml = (arc.nodes || []).length
      ? (arc.nodes || []).map((node, idx) => timelineNodeHtml(node, idx, arc, actNodes, globalSettings, writerReady)).join('')
      : '<div class="fd-muted-note">本幕暂无分镜节点。</div>';

    const debugHtml = hasDebugContent && showDebug
      ? `
        <div class="fd-card fd-section-card">
          <div class="fd-card-title"><span>🪵 原始返回与排错</span></div>
          ${arc.fallbackReason ? `<div class="fd-error-box">降级原因：${escapeHtml(arc.fallbackReason)}</div>` : ''}
          ${arc.debug?.lastError ? `<div class="fd-error-box">最近错误：${escapeHtml(arc.debug.lastError)}</div>` : ''}
          <pre class="fd-report-raw">${escapeHtml(arc.debug?.lastRawPreview || '（无原始返回）')}</pre>
        </div>
      `
      : '';

    backdrop.innerHTML = `
      <div class="fd-modal" role="dialog" aria-label="${APP_DISPLAY_NAME} 故事链剧本大纲">
        <div class="fd-modal-head">
          <div class="fd-row">
            <strong>📜 ${APP_DISPLAY_NAME} 剧本大纲</strong>
            ${engineBadge}
            ${arc.isFinalAct ? '<span class="fd-btn fd-mini-chip fd-btn-warn">终幕收束</span>' : ''}
            <span class="fd-muted-note fd-num">${escapeHtml(arc.modelName || '')}${arc.durationMs ? ` · ${(arc.durationMs / 1000).toFixed(1)}s` : ''}</span>
            ${arc.bgStatus === 'judging' ? '<span class="fd-btn fd-mini-chip">⏳ 裁判中...</span>' : ''}
            ${arc.bgStatus === 'rolling_act' ? `<span class="fd-btn fd-mini-chip">⏳ ${escapeHtml(arc.bgStatusText || '续编下一幕...')}</span>` : ''}
          </div>
          <button type="button" class="fd-btn fd-btn-ghost fd-icon-btn" id="fd_review_close">✕</button>
        </div>
        ${metaStripHtml(arc, pacingMode, decisionAvailable, plannedText, hasDebugContent)}
        ${discardConfirm ? `
          <div class="fd-notice fd-notice-warn" id="fd_discard_confirm">
            <span class="fd-notice-text">有未保存修改，确定放弃？</span>
            <span class="fd-notice-actions">
              <button type="button" class="fd-btn fd-mini-chip" id="fd_discard_no">继续编辑</button>
              <button type="button" class="fd-btn fd-mini-chip fd-btn-warn" id="fd_discard_yes">放弃修改</button>
            </span>
          </div>` : ''}
        ${arc.needsReweave ? `
          <div class="fd-notice fd-notice-warn" style="margin:6px 10px 0;">
            <span class="fd-notice-text">已跨幕回退，建议重构本幕以对齐当前剧情</span>
            <span class="fd-notice-actions">
              <button type="button" class="fd-btn fd-mini-chip fd-btn-primary" id="fd_review_needs_reweave">立即重构本幕</button>
            </span>
          </div>` : ''}
        <div class="fd-modal-pane">
          <div class="fd-card fd-section-card">${openingHtml}</div>
          ${historyDetails}
          <div class="fd-section-card">
            <div class="fd-section-title">🎞️ 分镜时间轴</div>
            <div class="fd-timeline">${nodesHtml}</div>
            ${actNodes < 20 ? `<button type="button" class="fd-btn fd-mini-chip" id="fd_add_beat" style="margin-top:4px;">＋ 添加一节</button>` : `<div class="fd-muted-note">已达单幕 20 节软上限。</div>`}
          </div>
          ${hookPoolHtml(arc)}
          ${busyMessage ? `<div class="fd-success-box">${escapeHtml(busyMessage)}</div>` : ''}
          ${debugHtml}
        </div>
        <div class="fd-review-actions">
          <div class="fd-review-actions-left">
            <button type="button" class="fd-btn" id="fd_review_reweave_act">🪄 重构本幕</button>
            <button type="button" class="fd-btn" id="fd_review_force_next">⏭ 提前滚入下一幕</button>
          </div>
          <div class="fd-review-actions-right">
            <button type="button" class="fd-btn fd-btn-primary" id="fd_review_normalize">💾 保存并校准</button>
            <button type="button" class="fd-btn" id="fd_review_fade">🌊 顺势淡出</button>
            <button type="button" class="fd-btn fd-btn-warn" id="fd_review_cancel">🗑️ 立即取消故事链</button>
          </div>
        </div>
      </div>
    `;

    backdrop.querySelector('#fd_review_close')?.addEventListener('click', requestClose);
    backdrop.querySelector('#fd_discard_yes')?.addEventListener('click', () => {
      isDirty = false;
      close();
    });
    backdrop.querySelector('#fd_discard_no')?.addEventListener('click', () => {
      discardConfirm = false;
      render();
    });

    backdrop.querySelector('#fd_review_toggle_debug')?.addEventListener('click', () => {
      showDebug = !showDebug;
      render();
    });

    // 长线主轴可编辑：与节点目标一样逐键落盘，并纳入脏态防护。
    backdrop.querySelector('#fd_review_gravity')?.addEventListener('input', (e) => {
      const value = String(e.target.value ?? '').slice(0, 120);
      mutateArc(arc, (a) => { a.arcGravity = value; });
      isDirty = true;
      saveChatState(host);
      onStateChanged?.();
    });

    // 拐点暗牌：默认遮罩，窥视只是临时展开，移除才真正写回存档。
    backdrop.querySelector('#fd_twist_peek')?.addEventListener('click', () => {
      twistRevealed = true;
      render();
    });
    backdrop.querySelector('#fd_twist_hide')?.addEventListener('click', () => {
      twistRevealed = false;
      render();
    });
    backdrop.querySelector('#fd_twist_remove')?.addEventListener('click', () => {
      mutateArc(arc, (a) => { a.twist = null; });
      twistRevealed = false;
      isDirty = true;
      saveChatState(host);
      onStateChanged?.();
      render();
    });

    // 分段控制器：点击即落盘节拍模式；决策模型未启用时按钮带 disabled，直接忽略点击。
    for (const btn of backdrop.querySelectorAll('[data-fd-pacing]')) {
      btn.addEventListener('click', () => {
        if (btn.getAttribute('disabled') !== null || btn.disabled) return;
        const value = btn.getAttribute('data-fd-pacing');
        mutateArc(arc, (a) => { a.pacingMode = value; });
        isDirty = true;
        saveChatState(host);
        onStateChanged?.();
        render();
      });
    }

    backdrop.querySelector('#fd_review_reveal_all')?.addEventListener('click', () => {
      revealAll = !revealAll;
      render();
    });

    for (const btn of backdrop.querySelectorAll('[data-fd-reveal-node]')) {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-fd-reveal-node'));
        revealedNodes.add(idx);
        expandedNodes.add(idx);
        render();
      });
    }

    for (const el of backdrop.querySelectorAll('[data-fd-expand-node]')) {
      el.addEventListener('click', () => {
        const idx = Number(el.getAttribute('data-fd-expand-node'));
        if (expandedNodes.has(idx)) expandedNodes.delete(idx);
        else expandedNodes.add(idx);
        render();
      });
    }

    backdrop.querySelector('#fd_add_hook_input')?.addEventListener('input', (e) => {
      hookInput = String(e.target.value ?? '');
    });

    // 回车即新增：与「＋ 新增」按钮走同一条路径。
    backdrop.querySelector('#fd_add_hook_input')?.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault?.();
      backdrop.querySelector('#fd_add_hook_btn')?.click?.();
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
        isDirty = true;
        saveChatState(host);
        onStateChanged?.();
        render();
      });
    });

    for (const btn of backdrop.querySelectorAll('[data-fd-del-hook]')) {
      btn.addEventListener('click', () => {
        lockAction(btn, async () => {
          removeRealHook(arc, btn.getAttribute('data-fd-del-hook'));
          isDirty = true;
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
        const value = String(ta.value ?? '').slice(0, GOAL_MAX_CHARS);
        mutateArc(arc, (a) => {
          if (a.nodes?.[idx]) a.nodes[idx].situationGoal = value;
        });
        isDirty = true;
        saveChatState(host);
        onStateChanged?.();
      });
    }

    for (const ta of backdrop.querySelectorAll('[data-fd-edit-exit]')) {
      ta.addEventListener('input', () => {
        const idx = Number(ta.getAttribute('data-fd-edit-exit'));
        const value = String(ta.value ?? '').slice(0, EXIT_MAX_CHARS);
        mutateArc(arc, (a) => {
          if (a.nodes?.[idx]) a.nodes[idx].exitCriteria = value;
        });
        isDirty = true;
        saveChatState(host);
        onStateChanged?.();
      });
    }

    backdrop.querySelector('#fd_add_beat')?.addEventListener('click', (e) => {
      const btn = e.currentTarget;
      lockAction(btn, async () => {
        abortActiveDraft();
        const nodes = arc.nodes || [];
        if (nodes.length >= 20) { busyMessage = '单幕最多 20 节。'; render(); return; }
        const insertAt = nodes.length;
        // 先用纯向量算法落一个完整占位节（零网络），并立即打开 AI 输入行。
        const draft = await draftSingleArcNode({
          activeArc: arc,
          insertIndex: insertAt,
          globalSettings,
          runtimeData: getRuntimeData(),
          host,
          probe: getProbe?.(),
          useAI: false,
        });
        if (!draft) { busyMessage = '向量候选不足，无法新增节点。'; render(); return; }
        mutateArc(arc, (a) => {
          a.nodes.push(draft);
          a.totalStages = a.nodes.length;
        });
        draftingNodeIndex = insertAt;
        nodeDraftMessage = '';
        revealedNodes.add(insertAt);
        isDirty = true;
        const res = calibrateArc(arc);
        busyMessage = `已添加第 ${arc.nodes.length} 节（待演 ${res.pending} 节 · 剩余 ${res.remaining} 轮预算）`;
        saveChatState(host);
        onStateChanged?.();
        render();
      }, '⏳ 生成占位节…');
    });

    // 单节 AI 生成 / 补全 / 重写：有编剧走 AI，无编剧自动降级向量算法。
    for (const btn of backdrop.querySelectorAll('[data-fd-ai-node]')) {
      btn.addEventListener('click', () => {
        draftingNodeIndex = Number(btn.getAttribute('data-fd-ai-node'));
        nodeDraftMessage = '';
        revealedNodes.add(draftingNodeIndex);
        render();
      });
    }

    backdrop.querySelector('#fd_node_hint_cancel')?.addEventListener('click', () => {
      draftingNodeIndex = null;
      nodeDraftMessage = '';
      render();
    });

    backdrop.querySelector('#fd_node_hint_generate')?.addEventListener('click', (e) => {
      const btn = e.currentTarget;
      const idx = draftingNodeIndex;
      if (idx == null || nodeDraftBusy) return;
      const hint = String(backdrop.querySelector('#fd_node_hint_input')?.value || '').trim();
      lockAction(btn, async () => {
        // 新请求立即开启新代次，并中止上一笔仍在飞的生成。
        activeDraftController?.abort();
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        activeDraftController = controller;
        const reqSeq = ++draftRequestSeq;
        // 目标身份一律用 node.id：缺失时先补一个稳定 id，绝不靠会偏移的数组下标回写。
        if (!arc.nodes?.[idx]) { nodeDraftBusy = false; render(); return; }
        if (!arc.nodes[idx].id) {
          mutateArc(arc, (a) => {
            if (a.nodes?.[idx] && !a.nodes[idx].id) a.nodes[idx].id = `node_${idx + 1}_${String(arc.arcId || 'arc').slice(-6)}`;
          });
        }
        const targetId = arc.nodes[idx].id;
        nodeDraftBusy = true;
        render();
        try {
          const draft = await draftSingleArcNode({
            activeArc: arc,
            insertIndex: idx,
            userHint: hint,
            globalSettings,
            runtimeData: getRuntimeData(),
            host,
            probe: getProbe?.(),
            signal: controller?.signal || null,
          });
          // 已中止 / 已被新请求取代 / 弹窗已关闭：迟到的结果一律丢弃。
          if (controller?.signal.aborted || reqSeq !== draftRequestSeq || !backdrop) return;
          if (!draft) {
            nodeDraftMessage = '生成失败：没有可用向量。';
            return;
          }
          const stillThere = arc.nodes?.find((n) => n.id === targetId);
          if (!stillThere) return;
          mutateArc(arc, (a) => {
            const target = a.nodes?.find((n) => n.id === targetId);
            if (!target) return;
            target.stage = draft.stage;
            target.title = draft.stage;
            target.situationGoal = draft.situationGoal;
            target.goal = draft.situationGoal;
            target.eventVectors = draft.eventVectors;
            target.exitCriteria = draft.exitCriteria;
            target.suggestedTurns = draft.suggestedTurns || target.suggestedTurns || '1-2';
            target.budgetTurns = draft.budgetTurns || target.budgetTurns;
          });
          nodeDraftMessage = draft.source === 'ai'
            ? '✅ AI 编剧已生成，可继续微调'
            : `🎲 已用向量算法生成${draft.fallbackReason ? `（${draft.fallbackReason}）` : ''}`;
          busyMessage = nodeDraftMessage;
          draftingNodeIndex = null;
          isDirty = true;
          calibrateArc(arc);
          saveChatState(host);
          onStateChanged?.();
        } finally {
          nodeDraftBusy = false;
          if (reqSeq === draftRequestSeq) activeDraftController = null;
        }
        render();
      }, '⏳ 生成中…');
    });

    backdrop.querySelector('#fd_review_normalize')?.addEventListener('click', (e) => {
      const btn = e.currentTarget;
      lockAction(btn, async () => {
        abortActiveDraft();
        const res = calibrateArc(arc);
        isDirty = false;
        discardConfirm = false;
        saveChatState(host);
        busyMessage = `已校准：${arc.nodes.length} 节 · 待演 ${res.pending} 节 · 剩余 ${res.remaining} 轮（每节保底 1 轮）`;
        onStateChanged?.();
        render();
      }, '⏳ 校准中…');
    });

    for (const btn of backdrop.querySelectorAll('[data-fd-delete-node]')) {
      btn.addEventListener('click', () => {
        lockAction(btn, async () => {
          abortActiveDraft();
          const idx = Number(btn.getAttribute('data-fd-delete-node'));
          if ((arc.nodes || []).length <= 1) { busyMessage = '至少要保留 1 节。'; render(); return; }
          if (idx <= (arc.currentNodeIndex || 0)) { busyMessage = '不能删除已演完或正在演的历史节。'; render(); return; }
          mutateArc(arc, (a) => {
            a.nodes.splice(idx, 1);
            a.nodes.forEach((n, i) => { n.index = i + 1; });
            a.totalStages = a.nodes.length;
            if (a.currentNodeIndex >= a.nodes.length) a.currentNodeIndex = a.nodes.length - 1;
          });
          isDirty = true;
          saveChatState(host);
          onStateChanged?.();
          render();
        });
      });
    }

    const runReweaveAct = (btn) => {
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
    };

    backdrop.querySelector('#fd_review_reweave_act')?.addEventListener('click', (e) => runReweaveAct(e.currentTarget));
    backdrop.querySelector('#fd_review_needs_reweave')?.addEventListener('click', (e) => runReweaveAct(e.currentTarget));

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
      // 背景点击关闭只在创建时绑定一次：render() 反复重建内容，绝不能重复累积监听。
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) requestClose();
      });
      document.body.appendChild(backdrop);
    }
    // 审稿室可反复打开：仅在未绑定时挂一次 Esc，close() 里解绑。
    if (!escapeUnsubscribe) escapeUnsubscribe = bindEscapeToClose(() => Boolean(backdrop), requestClose);
    busyMessage = '';
    showDebug = false;
    hookInput = '';
    revealAll = false;
    revealedNodes = new Set();
    isDirty = false;
    discardConfirm = false;
    onOverlayVisibilityChanged?.();
    render();
    const pane = backdrop?.querySelector('.fd-modal-pane');
    if (pane) pane.scrollTop = 0;
  }

  return { open, close, render };
}
