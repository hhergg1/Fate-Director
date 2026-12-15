import { FORBIDDEN_CONTROL_TAGS, MAX_CUE_CHARS, MAX_CUE_WITH_DICE_CHARS } from './constants.js';
import { NEUTRAL_DIRECTION_CLAUSE, stripImpersonationGuard } from './impersonation.js';

export function sanitizeCueText(raw) {
  let out = String(raw || '');
  out = out.replace(/<<<\|[\s\S]*?\|>>>/g, '');
  for (const tag of FORBIDDEN_CONTROL_TAGS) {
    out = out.split(tag).join('');
  }
  out = out.replace(/<<<\||\|>>>/g, '');
  out = out.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  return out;
}

/**
 * 统一导演简报（Unified Director Brief）· 五段式四轨总令。
 *
 * 叙事优先级金字塔：物理层（行动骰）> 战略层（故事链）> 战术层（日常）。
 * 所有生效轨道收口成**一份**连贯指令，空轨自动省略，纪律尾句只出现一次：
 *
 *   [玩家行动裁决] → [宏观主线节奏] → [本轮事件火花] → [事件走势判定] → [导演守则]
 */
const STRENGTH_TAILS = {
  gentle: {
    single: '请顺应当前场景与人物性格轻巧带出这一处细节或互动，勿显突兀。',
    arc: '请将上述局势柔和融入本轮行动或对话，贴合原设、不抢玩家反应权、不泄露大纲；若玩家转向他处，请按「{pivot}」顺势转弯。',
  },
  standard: {
    single: '请结合当前场景、在场人物性格与前文自然具象化展开，使其成为本轮回复中真实发生的细节或互动转折，不要一笔带过或无视。',
    arc: '请将上述局势自然织入本轮回复的行动、对话或环境变化中，务必贴合人物原设、不抢玩家反应权、不泄露幕后大纲；若玩家明确转向别处，请按「{pivot}」顺势软转弯。',
  },
  strong: {
    single: '务必在本轮回复中明确落地并驱动互动转折，将其具体化为在场角色真实发生的行为或对话推进，禁止忽略或敷衍略过。',
    arc: '务必在本轮推进并兑现上述核心局势，紧扣原设展现鲜明推力，不抢玩家反应权、不泄露幕后大纲；仅当玩家强硬偏离时，才按「{pivot}」顺势软转弯。',
  },
};

/** 子态标签（与 arcRhythm.SUB_STATE_LABELS 同义；此处不 import 以保持 promptComposer 零依赖）。 */
const SUB_STATE_LABELS = {
  plant: '切入',
  escalate: '加压',
  pivot: '落子',
  single_pivot: '单轮快切',
  finale: '收束',
};

/** 事件骰四态在 UI / 报告里的可读标签。 */
export const EVENT_TARGET_LABELS = {
  both: '同步联动：故事链 + 日常火花',
  arc: '专注故事链节拍',
  daily: '专注日常火花',
  ambient: '外部局势',
};

/** 剥洋葱锁：非尾声只保活，尾声正面回收。全部单/多人中性措辞。 */
export const ONION_LOCK_LINE = '🧅 悬念保活：可局部松动，但核心悬念不清零，顺势力露更深一层（顺应当下自然渗透，不适配时只在环境或微反应留暗线余温）。';
export const ONION_FINALE_LINE = '🔓 本节收束：正面回收核心悬念，留一点不可逆的余温或处境新常态。';

/** 剥洋葱锁 × 事件骰并存时的层级裁决律。 */
export const ONION_EVENT_ARBITRATION = '剥洋葱锁守住宏观悬念不提前清零，事件骰决定本轮局部盈亏与烈度：高点给予痛快的阶段性突破或筹码并揭开更深一层格局，低点制造棘手波折与压力但不提前把整幕戏演死。';

/**
 * v6.0 三类特殊日常模块的温和锚定口径。
 * 任务书里的旧名（solo_quiet / silent_healing）与词库真实 id 同时收录。
 */
export const GENTLE_MODULE_HINTS = Object.freeze({
  banter_turn: '对话交锋的气氛与主线暗流',
  solo_ambient: '独处时的环境细微变化、心绪波动与主线线索',
  solo_quiet: '独处时的环境细微变化、心绪波动与主线线索',
  slice_vibe: '宁静氛围与主线余温',
  silent_healing: '宁静氛围与主线余温',
});

function trimChinese(text, max) {
  const str = String(text || '').trim();
  if (str.length <= max) return str;
  const head = str.slice(0, max);
  let cut = -1;
  for (const p of ['。', '！', '？', '；', '…', '\n']) cut = Math.max(cut, head.lastIndexOf(p));
  if (cut >= max * 0.5) return head.slice(0, cut + 1);
  const comma = Math.max(head.lastIndexOf('，'), head.lastIndexOf('、'), head.lastIndexOf('：'));
  if (comma >= max * 0.6) return `${head.slice(0, comma)}…`;
  return `${head.replace(/[，、：；,\s]+$/, '')}…`;
}

// ---------------------------------------------------------------- ① 玩家行动裁决

function buildPlayerDiceSection(dice) {
  const intentPrefix = dice.intent ? `意图「${dice.intent}」` : '';
  const anomalySuffix = dice.anomaly ? `，附带命运偏折(${dice.anomaly})` : '';
  const difficulty = dice.difficultyLabel ? `${dice.difficultyLabel}·` : '';
  return {
    kind: 'dice',
    priority: 3,
    core: `[玩家行动裁决] 点数 ${dice.roll}/100（${difficulty}${dice.tierLabel || '判定'}） ${intentPrefix}${dice.tierCue || ''}${anomalySuffix}`.trim(),
    meta: [],
  };
}

// ---------------------------------------------------------------- ② 宏观主线节奏

function buildArcSection(arc, { strength }) {
  const meta = [];
  if (arc.fadingOut) {
    return {
      kind: 'arc',
      priority: 2,
      core: [
        '[宏观主线节奏 · 收束阶段]',
        '本幕核心局势：顺势自然收拢当前剧情暗线与情绪余韵，不留生硬断口。',
      ].join('\n'),
      meta,
    };
  }
  if (arc.pending) {
    return {
      kind: 'arc',
      priority: 2,
      core: [
        `[宏观主线节奏 · 第${arc.actIndex || 1}幕·续编中]`,
        '下一幕局势正在结合最新剧情实时滚动续编；本轮请顺应当前角色状态自然推进，避免无理由切景。',
      ].join('\n'),
      meta,
    };
  }

  const actNodes = arc.actNodes || '?';
  const nodeLabel = `${(arc.nodeIndex ?? 0) + 1}/${actNodes}`;
  const subState = arc.subState || 'escalate';
  const subLabel = SUB_STATE_LABELS[subState] || '推进';
  const tactic = subState === 'escalate' && arc.escalateTactic ? ` · ${arc.escalateTactic}` : '';
  const core = [
    `[宏观主线节奏 · 第${arc.actIndex || 1}幕·第${nodeLabel}节（${arc.stage || '推进'}）]`,
  ];
  if (arc.gravity) core.push(`🧲 主轴：${arc.gravity}`);
  core.push(`本节：${subLabel}${tactic}`);

  // meta 从「最该保留」到「最该先丢」排列：预算吃紧时从尾部 pop。
  if (arc.onionLocked) meta.push(ONION_LOCK_LINE);
  else meta.push(ONION_FINALE_LINE);
  const cut = arc.cut;
  if (cut?.dimId) {
    const micro = arc.microWord?.text ? ` × 「${trimChinese(arc.microWord.text, 14)}」` : '';
    meta.push(`🎯 切口：${cut.dimName || cut.dimId}〔${cut.dimId}〕${micro}`);
  }
  if (arc.twist?.title) meta.push(`🃏 暗牌：${arc.twist.title}（只写它造成的局势变化，不点破幕后）`);
  if (arc.boundHookText) meta.push(`🧵 可顺手回收：${arc.boundHookText}`);
  if (arc.themePrompt) meta.push(`🎨 主题：${arc.themePrompt}`);
  if (arc.exitCriteria) meta.push(`🚪 里程碑：${arc.exitCriteria}`);
  return { kind: 'arc', priority: 2, core: core.join('\n'), meta };
}

// ---------------------------------------------------------------- ③ 本轮事件火花

/** 6 层职责正交：每层在通告单里的固定称谓（顺序即渲染优先级）。 */
const DAILY_LAYER_LABELS = {
  cards: '主事件',
  slots: '节奏参考',
  contrast: '气氛反差',
  furnace: '灵感佐料',
  foreshadowing: '伏笔暗线（轻埋/回收）',
  negativeConstraints: '写法硬约束',
};

/** 通告单渲染顺序（与 DAILY_TRACKS 的界面网格顺序解耦：这里只关心注意力权重）。 */
const DAILY_LAYER_ORDER = ['cards', 'slots', 'contrast', 'furnace', 'foreshadowing', 'negativeConstraints'];

const DAILY_FUSION_HEADER = '[日常编排 · 融合指引]';
const DAILY_FUSION_GUIDE = '本轮触发多项编排要素，请将它们自然融合成同一场连贯戏份，切勿生硬拆成多段无关事件；若细节有轻微冲突，以「主事件」与「写法硬约束」优先。';

/** 旧报告 / 挂起卡没有 items[]：按老字段还原成等价条目，行为 100% 不变。 */
function legacyDailyItems(single) {
  const items = [];
  if (single.contrast) {
    items.push({
      track: 'contrast',
      text: `外壳：${single.contrast.container || ''}｜内核：${single.contrast.payload || ''}；${single.cueText || ''}`,
      contrast: single.contrast,
    });
  } else if (single.foreshadow) {
    items.push({ track: 'foreshadowing', text: single.cueText || '', foreshadow: single.foreshadow });
  } else {
    items.push({ track: 'cards', text: single.cueText || '', title: single.title, focus: single.focus });
  }
  if (single.subtraction?.text) {
    items.push({ track: 'negativeConstraints', text: single.subtraction.text, title: single.subtraction.label });
  }
  return items;
}

/** 单层内容：灵感佐料只准进神态措辞，硬约束永远置底。 */
function dailyItemContent(item) {
  const text = String(item.text || '').trim();
  if (item.track === 'furnace') return `${text}（仅融入神态或措辞细节）`;
  if (item.track === 'negativeConstraints') return `${text}（始终置底，吃满近因注意力）`;
  if (item.track === 'contrast' && item.contrast) {
    return `外壳「${item.contrast.container || ''}」× 内核「${item.contrast.payload || ''}」：${text}`;
  }
  return text;
}

/**
 * 日常段：
 * - 仅 1 层命中 → 沿用极简精炼单段（45–80 字，不加融合头）；
 * - ≥ 2 层命中 → 导演通告单分层模板，按 主事件 → 节奏参考 → 气氛反差 → 灵感佐料 → 伏笔暗线 → 写法硬约束 渲染。
 */
function buildDailySection(single, strength, arcPresent) {
  const focusName = single.focus || single.moduleName || '角色当下反应';
  const title = single.title || '微导演调度';
  const header = arcPresent ? '[本轮事件火花 · 与主线并行]' : '[本轮事件火花]';
  const items = [...(Array.isArray(single.items) && single.items.length > 0 ? single.items : legacyDailyItems(single))]
    .filter((item) => item && String(item.text || '').trim())
    .sort((a, b) => DAILY_LAYER_ORDER.indexOf(a.track) - DAILY_LAYER_ORDER.indexOf(b.track));
  const meta = [STRENGTH_TAILS[strength].single];
  const hasConstraintItem = items.some((item) => item.track === 'negativeConstraints');
  // 减法禁令若未作为独立层出现，仍作为修饰尾巴保留（旧路径）。
  if (!hasConstraintItem && single.subtraction?.text) meta.push(`✂️ 导演减法（本轮唯一轻修饰）：${single.subtraction.text}`);
  // 副透镜只做演出切角的半句微调：永远排在 meta 末尾，预算吃紧时第一个被裁掉。
  if (single.lens?.name) meta.push(`演出切入：${single.lens.name}`);

  const renderCore = (list) => {
    if (list.length >= 2) {
      return [
        DAILY_FUSION_HEADER,
        // 融合指引只是礼貌性说明：预算吃紧时它是第一个被牺牲的。
        ...(guideDropped ? [] : [DAILY_FUSION_GUIDE]),
        ...list.map((item) => `- ${DAILY_LAYER_LABELS[item.track] || '补充要素'}：${dailyItemContent(item)}`),
      ].join('\n');
    }
    const only = list[0] || null;
    if (only?.track === 'negativeConstraints') {
      return [`${header} · 写法硬约束`, `[本轮导演减法 · ${only.title || '轻修饰'}]`, `具体演出要求：${only.text || ''}`].join('\n');
    }
    if (only?.track === 'contrast' && only.contrast) {
      return [
        `${header} · 错频对撞`,
        `[本轮错频对撞 · ${only.contrast.title || '反差破功'}]`,
        `外壳：${only.contrast.container || ''}｜内核：${only.contrast.payload || ''}`,
        `具体演出要求：${only.text || ''}`,
      ].join('\n');
    }
    if (only?.track === 'foreshadowing') {
      return [
        `${header} · 伏笔`,
        `[本轮伏笔${only.foreshadow?.branch ? '回收' : '埋笔'} · ${only.foreshadow?.id || ''}]`,
        `具体演出要求：${only.text || ''}`,
      ].join('\n');
    }
    return [
      header,
      `切入维度：${only?.focus || focusName}｜方向：${only?.title || title}`,
      `具体演出要求：${only?.text || ''}`,
    ].join('\n');
  };

  const dropped = new Set();
  let guideDropped = false;
  const block = {
    kind: 'daily',
    priority: 1,
    core: renderCore(items),
    meta,
    /**
     * 预算吃紧时的降级：整层丢弃弱层，绝不让置底的硬约束 / 伏笔被腰斩。
     * 返回 true 表示已丢一层，调用方应重新评估预算。
     */
    dropLayer() {
      const remaining = items.filter((item) => !dropped.has(item.track));
      if (remaining.length <= 1) return false;
      // 先丢纯说明性的融合指引（保留标题与全部真实条目）。
      if (!guideDropped && remaining.length >= 2) {
        guideDropped = true;
        block.core = renderCore(remaining);
        return true;
      }
      for (const key of ['furnace', 'contrast', 'slots']) {
        if (dropped.has(key)) continue;
        if (!remaining.some((item) => item.track === key)) continue;
        dropped.add(key);
        block.core = renderCore(items.filter((item) => !dropped.has(item.track)));
        return true;
      }
      return false;
    },
  };
  return block;
}

// ---------------------------------------------------------------- ④ 事件走势判定

function buildEventSection(dice, { eventDieTarget = null, gentleModuleId = '', isPureSolo = false } = {}) {
  const anomalySuffix = dice.anomaly ? `，附带命运偏折(${dice.anomaly})` : '';
  const difficulty = dice.difficultyLabel ? `${dice.difficultyLabel}·` : '';
  const target = eventDieTarget || 'ambient';
  const meta = [];
  if (target === 'both') {
    if (gentleModuleId && GENTLE_MODULE_HINTS[gentleModuleId]) {
      meta.push(`温和联动：本轮事件只作用于${GENTLE_MODULE_HINTS[gentleModuleId]}，绝不强塞突兀事故或凭空召来他人。`);
    } else {
      meta.push('同步联动：顺势让日常火花成为推进主线的意外契机，逆势让日常插曲把主线搅得更棘手；若触发拐点暗牌，以暗牌为主轴、日常为催化。');
    }
  } else if (target === 'arc') {
    meta.push(`锚定故事链：事件直接决定本节拍的展开顺逆与局势烈度${isPureSolo ? '（单人视角，用环境与心绪变化承载）' : ''}。`);
  } else if (target === 'daily') {
    meta.push('锚定日常：事件只作用于本轮日常火花的顺逆与情绪走向。');
  } else {
    meta.push('锚定环境：事件作用于当前环境与外部局势的自然变化。');
  }
  return {
    kind: 'eventDice',
    priority: 3,
    core: `[事件走势判定] 点数 ${dice.roll}/100（${difficulty}${dice.tierLabel || '判定'}）${dice.tierCue || ''}${anomalySuffix}`.trim(),
    meta,
  };
}

// ---------------------------------------------------------------- ⑤ 导演守则

function buildRulesSection({ hasArc, hasDice, arbitration, allowPlayerImpersonation }) {
  const meta = [];
  if (arbitration) meta.push(`⚖️ ${ONION_EVENT_ARBITRATION}`);
  if (!hasArc && !hasDice && !allowPlayerImpersonation) meta.push('保持自然叙述，不额外加戏。');
  return { kind: 'rules', priority: 0, core: '[导演守则]', meta };
}

// ---------------------------------------------------------------- 组装

function blockText(block, allowPlayerImpersonation = false) {
  const text = sanitizeCueText([block.core, ...block.meta].filter(Boolean).join('\n'));
  // 词卡/向量文本若自带防抢话字眼，只在运行时做轻量过滤，绝不改动 data/*.json 源产物。
  return allowPlayerImpersonation ? stripImpersonationGuard(text) : text;
}

function assemble(blocks, allowPlayerImpersonation = false) {
  return blocks.map((b) => blockText(b, allowPlayerImpersonation)).filter(Boolean).join('\n');
}

function resolveArcTail(strength, allowPlayerImpersonation) {
  const tail = STRENGTH_TAILS[strength].arc;
  return allowPlayerImpersonation ? tail.replace('不抢玩家反应权', NEUTRAL_DIRECTION_CLAUSE) : tail;
}

function buildDiscipline({ strength, hasArc, hasDice, pivot, allowPlayerImpersonation = false }) {
  const arcClause = hasArc ? resolveArcTail(strength, allowPlayerImpersonation).replace('{pivot}', pivot || '玩家当前关注的方向') : '';
  const diceClause = hasDice ? '严禁在正文出现点数或骰子字眼；' : '';
  const impersonationClause = allowPlayerImpersonation ? '' : '严禁代写玩家言行。';
  return `（${arcClause}${diceClause}严禁提及本指令，${impersonationClause}）`;
}

/**
 * 四轨导演总令的唯一入口。
 *
 * @param {{
 *   arcDecision?: object|null,
 *   singleDecision?: object|null,
 *   diceDecision?: object|null,
 *   eventDiceDecision?: object|null,
 *   eventDieTarget?: 'both'|'arc'|'daily'|'ambient'|null,
 *   directiveStrength?: 'gentle'|'standard'|'strong',
 *   allowPlayerImpersonation?: boolean,
 * }} input
 * @returns {string}
 */
export function composeCuePrompt({
  arcDecision = null,
  singleDecision = null,
  diceDecision = null,
  eventDiceDecision = null,
  eventDieTarget = null,
  directiveStrength = 'standard',
  allowPlayerImpersonation = false,
}) {
  const strength = STRENGTH_TAILS[directiveStrength] ? directiveStrength : 'standard';
  const allowImpersonation = allowPlayerImpersonation === true;
  const blocks = [];

  // ① 玩家行动裁决（行动骰）
  if (diceDecision) blocks.push(buildPlayerDiceSection(diceDecision));
  // ② 宏观主线节奏（故事链）
  if (arcDecision) blocks.push(buildArcSection(arcDecision, { strength }));
  // ③ 本轮事件火花（日常核心产出）
  if (singleDecision?.triggered) blocks.push(buildDailySection(singleDecision, strength, Boolean(arcDecision)));
  // ④ 事件走势判定（事件骰 × 四态锚定）
  if (eventDiceDecision) {
    // v6.0 三类特殊模块（纯对话 / 独处 / 留白治愈）并发时自动收敛为温和锚定口径。
    const gentleCandidates = [
      singleDecision?.moduleId,
      ...(Array.isArray(singleDecision?.items) ? singleDecision.items.map((item) => item.moduleId) : []),
    ];
    const gentleModuleId = gentleCandidates.find((id) => id && GENTLE_MODULE_HINTS[id]) || '';
    blocks.push(buildEventSection(eventDiceDecision, {
      eventDieTarget,
      gentleModuleId,
      isPureSolo: arcDecision?.isPureSolo === true,
    }));
  }
  // ⑤ 导演守则（层级裁决 + 统一纪律）：只有在确实有内容要收口时才出现，空轮仍返回空串。
  if (blocks.length > 0) {
    blocks.push(buildRulesSection({
      hasArc: Boolean(arcDecision),
      hasDice: Boolean(diceDecision || eventDiceDecision),
      arbitration: Boolean(arcDecision && eventDiceDecision && arcDecision.onionLocked),
      allowPlayerImpersonation: allowImpersonation,
    }));
  }

  const hardLimit = diceDecision || eventDiceDecision ? MAX_CUE_WITH_DICE_CHARS : MAX_CUE_CHARS;
  const discipline = buildDiscipline({
    strength,
    hasArc: Boolean(arcDecision),
    hasDice: Boolean(diceDecision || eventDiceDecision),
    pivot: arcDecision?.pivot,
    allowPlayerImpersonation: allowImpersonation,
  });
  const budget = Math.max(120, hardLimit - discipline.length - 1);

  // ① 先丢故事链附加元信息（主线轴 / 切口 / 暗线 / 里程碑），保住子态与局势目标。
  for (const block of blocks.filter((b) => b.kind === 'arc')) {
    while (block.meta.length > 0 && assemble(blocks, allowImpersonation).length > budget) block.meta.pop();
  }
  // ② 再丢日常次要修饰（力度尾巴）。
  for (const block of blocks.filter((b) => b.kind === 'daily')) {
    while (block.meta.length > 0 && assemble(blocks, allowImpersonation).length > budget) block.meta.pop();
  }
  // ③ 再丢守则段的层级裁决句：它只是锦上添花，绝不能为它砍掉真实日常层。
  for (const block of blocks.filter((b) => b.kind === 'rules')) {
    while (block.meta.length > 0 && assemble(blocks, allowImpersonation).length > budget) block.meta.pop();
  }
  // ④ 最后对最长的非核心块做标点安全截断；物理层判定最后才动。
  let guard = 0;
  while (assemble(blocks, allowImpersonation).length > budget && guard < 40) {
    guard += 1;
    const ordered = [...blocks].sort((a, b) => {
      const aDice = a.kind === 'dice' || a.kind === 'eventDice';
      const bDice = b.kind === 'dice' || b.kind === 'eventDice';
      if (aDice && !bDice) return 1;
      if (bDice && !aDice) return -1;
      return blockText(b, allowImpersonation).length - blockText(a, allowImpersonation).length;
    });
    const target = ordered[0];
    if (!target) break;
    // 日常多层：先整层丢弱层（保留置底的硬约束 / 伏笔），再考虑硬截断。
    if (target.kind === 'daily' && typeof target.dropLayer === 'function' && target.dropLayer()) continue;
    const current = blockText(target, allowImpersonation);
    const next = trimChinese(current, Math.max(60, current.length - 60));
    if (next.length >= current.length) break;
    target.core = next;
    target.meta = [];
  }

  const body = assemble(blocks, allowImpersonation);
  if (!body) return '';
  return `${body}\n${discipline}`;
}
