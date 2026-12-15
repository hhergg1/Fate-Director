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
 * 统一导演简报（Unified Director Brief）。
 * 叙事优先级金字塔：物理层（1d100）> 战略层（故事链）> 战术层（日常）。
 * 三个块内部不再各自附加纪律，全部在文末统一收口一次。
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

function buildDiceBlock(dice) {
  const isEvent = dice.track === 'event';
  const intentPrefix = dice.intent ? `意图「${dice.intent}」` : '';
  const anomalySuffix = dice.anomaly ? `，附带命运偏折(${dice.anomaly})` : '';
  const difficulty = dice.difficultyLabel ? `${dice.difficultyLabel}·` : '';
  return {
    kind: isEvent ? 'eventDice' : 'dice',
    priority: 3,
    core: `${isEvent ? '[客观局势判定]' : '[玩家行动判定]'} 点数 ${dice.roll}/100（${difficulty}${dice.tierLabel || '判定'}） ${intentPrefix}${dice.tierCue || ''}${anomalySuffix}`.trim(),
    meta: [],
  };
}

function buildArcBlock(arc) {
  if (arc.fadingOut) {
    return {
      kind: 'arc',
      priority: 2,
      core: [
        `[故事链宏观导演 · ${arc.arcTitle || '收束阶段'}]`,
        '本幕核心局势：顺势自然收拢当前剧情暗线与情绪余韵，不留生硬断口。',
      ].join('\n'),
      meta: [],
    };
  }
  if (arc.pending) {
    return {
      kind: 'arc',
      priority: 2,
      core: [
        `[故事链宏观导演 · 第${arc.actIndex || 1}幕·续编中]`,
        '下一幕局势正在结合最新剧情实时滚动续编；本轮请顺应当前角色状态自然推进，避免无理由切景。',
      ].join('\n'),
      meta: [],
    };
  }
  const actNodes = arc.actNodes || '?';
  const nodeLabel = `${(arc.nodeIndex ?? 0) + 1}/${actNodes}`;
  const vectors = (arc.eventVectors || []).map((v) => v.text).filter(Boolean);
  const core = [
    `[故事链宏观导演 · 第${arc.actIndex || 1}幕·第${nodeLabel}节（${arc.stage || '推进'}）]`,
    `本节局势目标：${arc.situationGoal || (vectors.length ? `围绕「${vectors[0]}」推进，引出「${vectors[1] || '后续变化'}」` : '推动局势产生明确的外部变化与关系位移')}`,
    `事件推力向量：${vectors.length ? vectors.join(' ＋ ') : '以当前局势与关系张力自然推进'}`,
  ];
  if (arc.exitCriteria) core.push(`推进里程碑：${arc.exitCriteria}`);
  const meta = [];
  if (arc.themePrompt) meta.push(`核心主题：${arc.themePrompt}`);
  if (arc.boundHookText) meta.push(`可顺手回收的前文真实线头：${arc.boundHookText}`);
  return { kind: 'arc', priority: 2, core: core.join('\n'), meta };
}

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
 * 日常块：
 * - 仅 1 层命中 → 沿用极简精炼单段（45–80 字，不加融合头）；
 * - ≥ 2 层命中 → 导演通告单分层模板，按 主事件 → 节奏参考 → 气氛反差 → 灵感佐料 → 伏笔暗线 → 写法硬约束 渲染。
 */
function buildDailyBlock(single, strength, arcPresent) {
  const focusName = single.focus || single.moduleName || '角色当下反应';
  const title = single.title || '微导演调度';
  const header = arcPresent ? '[本轮日常微火花 · 与宏观局势并行叠加]' : '[本轮导演指令 · 请自然融入本回合剧情]';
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
        DAILY_FUSION_GUIDE,
        ...list.map((item) => `- ${DAILY_LAYER_LABELS[item.track] || '补充要素'}：${dailyItemContent(item)}`),
      ].join('\n');
    }
    const only = list[0] || null;
    if (only?.track === 'negativeConstraints') {
      return [`[本轮导演减法 · ${only.title || '轻修饰'}]`, `具体演出要求：${only.text || ''}`].join('\n');
    }
    if (only?.track === 'contrast' && only.contrast) {
      return [
        `[本轮错频对撞 · ${only.contrast.title || '反差破功'}]`,
        `外壳：${only.contrast.container || ''}｜内核：${only.contrast.payload || ''}`,
        `具体演出要求：${only.text || ''}`,
      ].join('\n');
    }
    if (only?.track === 'foreshadowing') {
      return [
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

function blockText(block, allowPlayerImpersonation = false) {
  const text = sanitizeCueText([block.core, ...block.meta].filter(Boolean).join('\n'));
  // 词卡/向量文本若自带防抢话字眼，只在运行时做轻量过滤，绝不改动 data/*.json 源产物。
  return allowPlayerImpersonation ? stripImpersonationGuard(text) : text;
}

function assemble(blocks, allowPlayerImpersonation = false) {
  return [...blocks].sort((a, b) => b.priority - a.priority).map((b) => blockText(b, allowPlayerImpersonation)).join('\n');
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

export function composeCuePrompt({
  arcDecision = null,
  singleDecision = null,
  diceDecision = null,
  eventDiceDecision = null,
  directiveStrength = 'standard',
  allowPlayerImpersonation = false,
}) {
  const strength = STRENGTH_TAILS[directiveStrength] ? directiveStrength : 'standard';
  const allowImpersonation = allowPlayerImpersonation === true;
  const blocks = [];
  if (diceDecision) blocks.push(buildDiceBlock(diceDecision));
  if (eventDiceDecision) blocks.push(buildDiceBlock(eventDiceDecision));
  if (arcDecision) blocks.push(buildArcBlock(arcDecision));
  if (singleDecision?.triggered) blocks.push(buildDailyBlock(singleDecision, strength, Boolean(arcDecision)));
  if (blocks.length === 0) return '';

  const hardLimit = diceDecision || eventDiceDecision ? MAX_CUE_WITH_DICE_CHARS : MAX_CUE_CHARS;
  const discipline = buildDiscipline({
    strength,
    hasArc: Boolean(arcDecision),
    hasDice: Boolean(diceDecision || eventDiceDecision),
    pivot: arcDecision?.pivot,
    allowPlayerImpersonation: allowImpersonation,
  });
  const budget = Math.max(120, hardLimit - discipline.length - 1);

  // ① 先丢故事链附加元信息（核心主题 / 回收线头），保住 situationGoal 与 exitCriteria。
  for (const block of blocks.filter((b) => b.kind === 'arc')) {
    while (block.meta.length > 0 && assemble(blocks, allowImpersonation).length > budget) block.meta.pop();
  }
  // ② 再丢日常次要修饰（力度尾巴）。
  for (const block of blocks.filter((b) => b.kind === 'daily')) {
    while (block.meta.length > 0 && assemble(blocks, allowImpersonation).length > budget) block.meta.pop();
  }
  // ③ 最后对最长的非核心块做标点安全截断；物理层判定最后才动。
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
