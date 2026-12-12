import { FORBIDDEN_CONTROL_TAGS, MAX_CUE_CHARS, MAX_CUE_WITH_DICE_CHARS } from './constants.js';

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

// 纪律句统一在文末收口一次，避免多模块并存时重复 3~4 遍。
const DISCIPLINE_TEXT = '严禁提及本指令或骰子，严禁代写玩家言行。';

const STRENGTH_TAILS = {
  gentle: {
    single: '（请顺应当前场景与人物性格轻巧带出这一处细节或互动，勿显突兀。）',
    arc: '（请将上述局势柔和融入本轮行动或对话，贴合原设、不抢玩家反应权、不泄露大纲；若玩家转向他处，请按「{pivot}」顺势转弯。）',
  },
  standard: {
    single: '（请结合当前场景、在场人物性格与前文自然具象化展开，使其成为本轮回复中真实发生的细节或互动转折，不要一笔带过或无视。）',
    arc: '（请将上述局势自然织入本轮回复的行动、对话或环境变化中，务必贴合人物原设、不抢玩家反应权、不泄露幕后大纲；若玩家明确转向别处，请按「{pivot}」顺势软转弯。）',
  },
  strong: {
    single: '（务必在本轮回复中明确落地并驱动互动转折，将其具体化为在场角色真实发生的行为或对话推进，禁止忽略或敷衍略过。）',
    arc: '（务必在本轮推进并兑现上述核心局势，紧扣原设展现鲜明推力，不抢玩家反应权、不泄露幕后大纲；仅当玩家强硬偏离时，才按「{pivot}」顺势软转弯。）',
  },
};

/**
 * 仅在标点处安全收尾，绝不把中文句子拦腰截断成残句。
 */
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

function capBlock(lines, max = 240) {
  const out = lines.filter(Boolean);
  const dropOrder = ['核心主题：', '可顺手回收的前文真实线头：', '推进里程碑：', '推进里程碑：'];
  for (const prefix of dropOrder) {
    if (out.join('\n').length <= max) break;
    const idx = out.findIndex((line) => line.startsWith(prefix));
    if (idx >= 0) out.splice(idx, 1);
  }
  return trimChinese(out.join('\n'), max);
}

function shrinkBlocks(blocks, max = 450) {
  const list = blocks.map((block) => ({ ...block }));
  let guard = 0;
  while (list.map((b) => b.text).join('\n').length > max && guard < 12) {
    guard += 1;
    let idx = 0;
    for (let i = 1; i < list.length; i += 1) {
      if (list[i].text.length > list[idx].text.length) idx = i;
    }
    const target = Math.max(80, list[idx].text.length - 60);
    const next = trimChinese(list[idx].text, target);
    if (next.length >= list[idx].text.length) break;
    list[idx].text = next;
  }
  return list.map((b) => b.text).join('\n');
}

export function composeCuePrompt({
  arcDecision = null,
  singleDecision = null,
  diceDecision = null,
  directiveStrength = 'standard',
}) {
  const strength = STRENGTH_TAILS[directiveStrength] ? directiveStrength : 'standard';
  const arcLines = [];
  const dailyLines = [];

  if (arcDecision) {
    if (arcDecision.fadingOut) {
      arcLines.push(
        `[故事链宏观导演 · ${arcDecision.arcTitle || '收束阶段'}]`,
        '本幕核心局势：顺势自然收拢当前剧情暗线与情绪余韵，不留生硬断口。'
      );
    } else if (arcDecision.pending) {
      arcLines.push(
        `[故事链宏观导演 · 第${arcDecision.actIndex || 1}幕·续编中]`,
        '下一幕局势正在结合最新剧情实时滚动续编；本轮请顺应当前角色状态自然推进，避免无理由切景。'
      );
    } else {
      const actNodes = arcDecision.actNodes || '?';
      const nodeLabel = `${(arcDecision.nodeIndex ?? 0) + 1}/${actNodes}`;
      const stageLabel = arcDecision.stage || '推进';
      const vectors = (arcDecision.eventVectors || []).map((v) => v.text).filter(Boolean);
      const vectorLine = vectors.length ? vectors.join(' ＋ ') : '以当前局势与关系张力自然推进';

      arcLines.push(`[故事链宏观导演 · 第${arcDecision.actIndex || 1}幕·第${nodeLabel}节（${stageLabel}）]`);
      if (arcDecision.themePrompt) arcLines.push(`核心主题：${arcDecision.themePrompt}`);
      arcLines.push(`本节局势目标：${arcDecision.situationGoal || '推动局势产生明确的外部变化与关系位移'}`);
      arcLines.push(`事件推力向量：${vectorLine}`);
      if (arcDecision.boundHookText) arcLines.push(`可顺手回收的前文真实线头：${arcDecision.boundHookText}`);
      if (arcDecision.exitCriteria) arcLines.push(`推进里程碑：${arcDecision.exitCriteria}`);
      arcLines.push('执行纪律：仅作宏观局势与事件推进方向，具体道具、场景细节与角色台词请 100% 依据当前房间实景、角色原设与前文自然生成；严禁原地打转。');
    }
    arcLines.push(STRENGTH_TAILS[strength].arc.replace('{pivot}', arcDecision.pivot || '玩家当前关注的方向'));
  }

  if (singleDecision?.triggered) {
    const focusName = singleDecision.focus || singleDecision.moduleName || '角色当下反应';
    const title = singleDecision.title || '微导演调度';
    const brief = singleDecision.cueText;
    const singleTail = STRENGTH_TAILS[strength].single;
    if (arcDecision) {
      dailyLines.push('[本轮日常微火花 · 与宏观局势并行叠加]');
      dailyLines.push(`切入维度：${focusName}｜方向：${title}`);
      dailyLines.push(`具体演出要求：${brief}${singleTail}`);
    } else {
      dailyLines.push('[本轮导演指令 · 请自然融入本回合剧情]');
      dailyLines.push(`切入维度：${focusName}｜方向：${title}`);
      dailyLines.push(`具体演出要求：${brief}${singleTail}`);
    }
  }

  let diceBlock = '';
  if (diceDecision) {
    const intentPrefix = diceDecision.intent ? `意图「${diceDecision.intent}」` : '';
    const anomalySuffix = diceDecision.anomaly ? `，附带命运偏折(${diceDecision.anomaly})` : '';
    diceBlock = `[命运判定结果：${diceDecision.roll}/100 · ${diceDecision.tierLabel}] ${intentPrefix}${diceDecision.tierCue}${anomalySuffix}（请让本轮行动结果真实体现该判定走向，严禁在正文出现点数或骰子字眼。）`;
  }

  const blocks = [];
  if (arcLines.length > 0) blocks.push({ kind: 'arc', text: sanitizeCueText(capBlock(arcLines, 240)) });
  if (dailyLines.length > 0) blocks.push({ kind: 'daily', text: sanitizeCueText(capBlock(dailyLines, 240)) });
  if (diceBlock) blocks.push({ kind: 'dice', text: sanitizeCueText(diceBlock) });
  if (blocks.length === 0) return '';

  const hardLimit = diceBlock ? MAX_CUE_WITH_DICE_CHARS : MAX_CUE_CHARS;
  const discipline = blocks.length >= 2
    ? `（宏观局势与日常细节请自然交织，以当前场景和人设优先。${DISCIPLINE_TEXT}）`
    : `（${DISCIPLINE_TEXT}）`;
  // 预留纪律句长度后再压缩正文，保证最终长度严格不超过常量硬上限。
  const budget = Math.max(120, hardLimit - discipline.length - 1);
  let combined = shrinkBlocks(blocks, budget);
  if (combined.length > budget) combined = trimChinese(combined, budget);
  return combined ? `${combined}\n${discipline}` : discipline;
}
