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

function buildDailyBlock(single, strength, arcPresent) {
  const focusName = single.focus || single.moduleName || '角色当下反应';
  const title = single.title || '微导演调度';
  const header = arcPresent ? '[本轮日常微火花 · 与宏观局势并行叠加]' : '[本轮导演指令 · 请自然融入本回合剧情]';
  const meta = [STRENGTH_TAILS[strength].single];
  // 减法禁令是唯一修饰层：排在力度尾巴之后、副透镜之前，预算吃紧时先丢透镜再丢它。
  if (single.subtraction?.text) meta.push(`✂️ 导演减法（本轮唯一轻修饰）：${single.subtraction.text}`);
  // 副透镜只做演出切角的半句微调：永远排在 meta 末尾，预算吃紧时第一个被裁掉。
  if (single.lens?.name) meta.push(`演出切入：${single.lens.name}`);

  let core;
  if (single.contrast) {
    core = [
      `[本轮错频对撞 · ${single.contrast.title || '反差破功'}]`,
      `外壳：${single.contrast.container || ''}｜内核：${single.contrast.payload || ''}`,
      `具体演出要求：${single.cueText || ''}`,
    ].join('\n');
  } else if (single.foreshadow) {
    core = [
      `[本轮伏笔${single.foreshadow.branch ? '回收' : '埋笔'} · ${single.foreshadow.id || ''}]`,
      `具体演出要求：${single.cueText || ''}`,
    ].join('\n');
  } else {
    core = [header, `切入维度：${focusName}｜方向：${title}`, `具体演出要求：${single.cueText || ''}`].join('\n');
  }
  return {
    kind: 'daily',
    priority: 1,
    core,
    meta,
  };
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
