/**
 * 故事链 Prompt 模板层（纯函数、零状态、零网络、零宿主副作用）。
 */

const FALLBACK_BEATS = ['起势', '承接', '转折', '高潮', '余韵'];

const STAGE_INIT_SYSTEM_PROMPT = `你是沉浸式 Roleplay 的【场记与选库策划】。你只做三件事：
① 用一句话判断当前所处的场景、氛围与关系状态；
② 用一句话标明最近刚演完、绝对不能再重演的事（already_happened，防止下一步逻辑开倒车）；
③ 从给定的真实聊天记录中，捞出 0~3 条已经真实发生、尚未彻底消化完的微小线头。严禁编造任何未在对话中出现过的物件、事件、约定或情绪；
④ 从给定目录中选 1 套叙事骨架 + 2~3 个主模块 + 1 个可选异质调剂模块。

严格只输出以下标签结构（禁止 JSON、禁止 Markdown 围栏、禁止任何解释或思考内容）：
<arc_init>
<scene>一句话概括当前所处状态</scene>
<atmosphere>当前氛围底色</atmosphere>
<relationship>主要角色与玩家的关系状态</relationship>
<already_happened>一句话标明最近刚演完的事（禁止下一步重演）</already_happened>
<hooks>真实线头1 | 真实线头2（无则填 none）</hooks>
<skeleton_id>sk_xxx</skeleton_id>
<primary_modules>M05 | M08 | M12</primary_modules>
<spice_module>M06（关闭掺杂填 none）</spice_module>
<reason>一句话选库理由</reason>
</arc_init>

硬性纪律：
1. already_happened 必须是最近 1~2 轮真实发生过的桥段，不超过 35 字。
2. hooks 必须能在最近对话原文中找到依据，只写真实出现过的线头，每条不超过 35 字。
3. 只允许从输入目录中选择存在的 ID，禁止自造 ID；若输入标注了上一幕已用骨架，必须换一套不同骨架。
4. 若用户指定了主题，骨架与模块必须优先服务该主题的自然落地。
5. 若角色气质严肃/优雅/体面，避免把明显违背角色体面或智商的搞笑词强塞；M02 活人毛边仅作低优先级日常调味，优先选能推动空间转移、信息交锋、人际事件的高推力 M 模块。`;

const STAGE_ACT_SPINE_SYSTEM_PROMPT = `你是顶级动画与长线 Roleplay 的【宏观剧情架构师】。你的任务是为当前这一幕规划 4 节（短剧可为 3 节）极具推进力的「宏观局势脊梁」。

【六条铁律】
1. **只定局势位移，严禁写同人剧本**：每一节的 <goal> 只定义“要把局势从什么状态推向什么状态、引入什么外部变量或互动杠杆”；绝对禁止凭空发明不存在的具体道具/衣物/食物，绝对禁止替任何角色写一句具体台词，绝对禁止代写玩家动作。把 100% 的具象描写权留给主模型！
2. **禁止开倒车**：严格避开 <already_happened> 中已经发生过的桥段，第 1 节必须直接承接当前最新状态往下推（例如小谎已经撒完，第 1 节就直接推进到走出当前空间或面对外部追问，绝不重新“埋下第一个小谎”）。
3. **强因果链与空间/情绪流动**：4 节之间必须有清晰的状态跃迁（如：打破原地打转 → 外部/群像催化升级 → 冲突或喜剧撞车高点 → 退潮回温与留钩），拒绝 4 节全在同一个房间原地调情。
4. **精选事件杠杆**：每节从给定的 E1~E20 候选词中精选 2 个最能撬动局势的编号（<vectors>E3 | E14</vectors>），不要拿模块大名充数。
5. **明确可判定的过节判据**：每节 <exit> 必须写清一个客观可观测的推进里程碑（如“离开当前房间进入公共区并与熟人碰面”），供后续节拍裁判精准判断是否过节。
6. **终幕/连载区分**：若标记为最终幕，第 4 节需收束核心主题；若为无限连载/非终幕，第 4 节在完成本幕情绪回温的同时留出自然衔接下一幕的余地。

严格按以下标签输出（含 3~4 个 <node> 块）：
<act_spine>
<arc_title>本幕短名（≤14字）</arc_title>
<act_premise>本幕核心局势走向（≤60字）</act_premise>
<node>
<stage>本节阶段名（≤10字）</stage>
<vectors>E3 | E14</vectors>
<hook>H1 或 none</hook>
<goal>60~110字宏观局势推进命题（零虚构道具、零台词、零代写玩家，写成完整句子）</goal>
<exit>≤60字明确可判定的过节里程碑</exit>
</node>
</act_spine>`;

const STAGE_JUDGE_SYSTEM_PROMPT = `你是 Roleplay 的【精准节拍裁判】。对照当前节的 <exitCriteria> 里程碑，仅阅读最新 2 轮正文，判断故事链下一步动作：
- STAY：里程碑尚未达成，当前局势推进还没演透，适合继续留在本节。
- ADVANCE：最新正文已经自然达成 <exitCriteria>，或出现顺滑转向下一节的契机，适合立刻切节。
- WRAP：玩家明显已经收场、睡去或彻底转向无关话题，适合自然结束本条故事链。
同时检查最新 2 轮对话中是否新冒出 1 个值得后续回收的真实细节线头（严禁编造，无则填 none）。

严格按标签输出：
<pacing_judge>
<decision>STAY 或 ADVANCE 或 WRAP</decision>
<reason>≤20字判断理由</reason>
<new_hook>≤30字真实新线头 或 none</new_hook>
</pacing_judge>`;

const STAGE_NODE_REROLL_SYSTEM_PROMPT = `你是 Roleplay 的【单节即兴重编师】。只重写当前这一幕中的“当前这一节”，严禁改动其他节，也严禁改变整个故事链的主题与幕数。

【硬性纪律】
1. 只定局势位移，严禁写同人剧本：禁止发明具体道具/衣物/食物，禁止替角色写具体台词，禁止代写玩家动作。
2. 必须从给定的 E1~E12 真实事件杠杆中精选 2 条编号（写成 <vectors>E3 | E9</vectors>），禁止自造编号、禁止拿模块名充数。
3. 新一节必须承接 <already_happened> 与当前最新场景，禁止开倒车重演已发生桥段。
4. 必须保留真实的场记诊断与真实伏笔池，只换事件推力与局势目标。
5. 新的 <goal> 写 60~110 字完整句子；<exit> 写 ≤60 字可观测里程碑；<stage> ≤10 字。严禁硬截断中文句子。
6. 若角色气质严肃/优雅/体面，避免强塞违背体面或智商的搞笑词；优先推动空间转移、信息交锋、人际事件。

严格只输出以下标签结构（禁止 JSON、禁止 Markdown、禁止解释）：
<node_weave>
<stage>本节阶段名</stage>
<vectors>E3 | E9</vectors>
<goal>60~110字宏观局势推进命题</goal>
<exit>≤60字可判定过节里程碑</exit>
</node_weave>`;

function buildInitPrompt({
  cleanedContextText, themePrompt, skeletonCatalog, moduleCatalog,
  preferredModuleIds, spiceMix, charAnchors, actIndex = 1, actHistory = [], avoidSkeletonId = '',
}) {
  const skLines = skeletonCatalog.map((sk) => `- ${sk.id} | ${sk.title}: ${(sk.beats || []).join(' → ')}`).join('\n');
  const modLines = moduleCatalog.map((m) => `- ${m.id} | ${m.name} (${m.familyName || ''})`).join('\n');
  const charLines = (charAnchors || []).length
    ? charAnchors.map((c) => `- ${c.name}: ${c.summary || '参考最近对话'}`).join('\n')
    : '（从最近对话中识别在场角色）';
  const spiceInstruction = spiceMix === 'off'
    ? '用户已关闭异质掺杂，<spice_module> 必须填 none。'
    : spiceMix === 'bold'
      ? '请大胆挑选 1 个能与主基调产生惊艳反差的 <spice_module>（仍严禁 OOC）。'
      : '请轻度挑选 1 个不违背人设底线、能增添小惊喜的 <spice_module>。';
  const historyLines = (actHistory || []).length
    ? actHistory.map((item) => `- ${item}`).join('\n')
    : '- 暂无（当前为第 1 幕）';

  return [
    themePrompt ? `【用户主题】: ${themePrompt}` : '【主题模式】: 自由延展（基于当前剧情氛围自主立意）',
    `【当前幕数】: 第 ${actIndex} 幕`,
    `【前情幕纲（最近 6 幕）】:\n${historyLines}`,
    avoidSkeletonId ? `【上一幕已用骨架】: ${avoidSkeletonId}（本幕必须换一套不同骨架）` : '',
    preferredModuleIds?.length ? `【用户偏好模块】: ${preferredModuleIds.join(', ')}（优先参考）` : '',
    `【异质掺杂】: ${spiceInstruction}`,
    `【角色卡锚点】:\n${charLines}`,
    cleanedContextText ? `【最近真实剧情上下文】:\n${cleanedContextText}` : '【最近真实剧情上下文】:（新开局，暂无历史对话）',
    `【可选 ${skeletonCatalog.length} 套叙事骨架】:\n${skLines}`,
    `【可选 ${moduleCatalog.length} 个叙事模块】:\n${modLines}`,
  ].filter(Boolean).join('\n\n');
}

function buildActSpinePrompt({
  arc, eventCandidates, cleanedContextText, alreadyHappened,
  actIndex = 1, actNodeCount = 4, isFinalAct = false, wantHooks = false,
}) {
  const hookLines = (arc.realHooks || [])
    .filter((h) => h.enabled !== false && !h.used)
    .map((h) => `- ${h.id}: ${h.text}`)
    .join('\n') || '- 暂无可用真实伏笔（hook 填 none）';
  const eventLines = eventCandidates
    .map((v, idx) => `E${idx + 1} | [${v.moduleId}] ${v.text}`)
    .join('\n');
  const historyLines = (arc.actHistory || []).length
    ? arc.actHistory.map((item) => `- ${item}`).join('\n')
    : '- 暂无';

  return [
    arc.themePrompt ? `【核心主题】: ${arc.themePrompt}` : '【核心主题】: 延续当前剧情自然发展',
    `【当前幕】: 第 ${actIndex} 幕 / ${isFinalAct ? '最终幕（需收束全链）' : '连载幕（结尾留钩）'}`,
    `【本幕目标节数】: ${actNodeCount} 节`,
    `【场记诊断】:\n当前场景: ${arc.diagnosis?.currentScene || '承接当前剧情'}\n当前氛围: ${arc.diagnosis?.atmosphere || '自然延续'}\n关系状态: ${arc.diagnosis?.relationship || '如常互动'}`,
    `【已经发生、绝不能再重演】: ${alreadyHappened || '承接当前最新剧情，禁止开倒车重演前文'}`,
    `【前情幕纲（最近 6 幕）】:\n${historyLines}`,
    `【本链未用完的真实伏笔池】:\n${hookLines}`,
    `【真实事件杠杆候选池 E1~E20（必须从这里选编号，禁止自造词/模块名充数）】:\n${eventLines || 'E1 | 暂无可用候选'}`,
    `【选定骨架「${arc.skeletonName || arc.skeletonId || '自然推进'}」拍位】: ${(arc.skeletonBeats || FALLBACK_BEATS).join(' → ')}`,
    arc.mainModule ? `【本幕主模块】: ${arc.mainModule}（基调，约占 3~4 拍）` : '',
    arc.spiceModule || arc.spiceModuleId ? `【本幕调味模块】: ${arc.spiceModule || arc.spiceModuleId}（只占 1~2 拍，制造反差）` : '',
    arc.twistModifier
      ? `【本幕骨架突变器】: ${arc.twistModifier.name}（作用于第 ${(arc.twistModifier.beats || []).join(' / ')} 拍）——${arc.twistModifier.directive}`
      : '',
    wantHooks
      ? '【额外任务·真实伏笔】: 请顺手从最近真实对话中捞 0~3 条已经发生、尚未消化完的真实线头，用「 | 」分隔写在 <hooks>真实线头1 | 真实线头2</hooks>（无则填 none）。严禁编造未出现过的事件。'
      : '',
    `【最近真实对话（只用于判断承接，不要照抄）】:\n${cleanedContextText || '（暂无）'}`,
  ].filter(Boolean).join('\n\n');
}

function buildNodeRerollPrompt({ arc, node, eventCandidates, cleanedContextText, alreadyHappened }) {
  const hookLines = (arc.realHooks || [])
    .filter((h) => h.enabled !== false && !h.used)
    .map((h) => `- ${h.id}: ${h.text}`)
    .join('\n') || '- 暂无可用真实伏笔（保持原有真实伏笔即可）';
  const eventLines = eventCandidates
    .map((v, idx) => `E${idx + 1} | [${v.moduleId}] ${v.text}`)
    .join('\n');
  const oldVectors = (node.eventVectors || []).map((v) => v.text).join(' ＋ ') || '无';
  const actNodes = arc.nodes?.length || 1;

  return [
    arc.themePrompt ? `【核心主题】: ${arc.themePrompt}` : '【核心主题】: 延续当前剧情自然发展',
    `【当前幕/节】: 第 ${arc.actIndex || 1} 幕 · 第 ${node.index}/${actNodes} 节 · ${node.stage || '推进'}`,
    `【本幕大纲】: ${arc.actPremise || arc.actTitle || '延续本幕局势'}`,
    `【场记诊断】:\n当前场景: ${arc.diagnosis?.currentScene || '承接当前剧情'}\n当前氛围: ${arc.diagnosis?.atmosphere || '自然延续'}\n关系状态: ${arc.diagnosis?.relationship || '如常互动'}`,
    `【已经发生、绝不能再重演】: ${alreadyHappened || '承接当前最新剧情，禁止开倒车重演前文'}`,
    `【真实伏笔池（仅可顺手回收，不可编造）】:\n${hookLines}`,
    `【当前这一节（只允许改写此节）】:\n阶段: ${node.stage || '推进'}\n目标: ${node.situationGoal || '推进局势'}\n向量: ${oldVectors}\n过节判据: ${node.exitCriteria || '出现可观测推进'}`,
    `【真实事件杠杆候选池 E1~E12（必须从这里选 2 个编号）】:\n${eventLines || 'E1 | 暂无可用候选'}`,
    `【最近真实对话（只用于判断承接，不要照抄）】:\n${cleanedContextText || '（暂无）'}`,
  ].filter(Boolean).join('\n\n');
}

function buildJudgePrompt({ arc, node, nextStage, cleanedContextText }) {
  const vectorText = (node.eventVectors || []).map((v) => v.text).join(' ＋ ') || '无';
  const actNodes = arc.nodes?.length || 1;
  return [
    `【当前幕/节】: 第 ${arc.actIndex || 1} 幕 · 第 ${node.index}/${actNodes} 节 · ${node.stage}`,
    `【本节已演轮数】: ${node.turnsSpent || 0}（未设硬上限）`,
    `【本节局势目标】: ${node.situationGoal || '推进当前局势'}`,
    `【过节判据 exitCriteria】: ${node.exitCriteria || '出现可观测的局势推进信号'}`,
    `【事件推力向量】: ${vectorText}`,
    `【下一节拍位】: ${nextStage || '自然收束'}`,
    `【最近 2 轮真实对话】:\n${cleanedContextText || '（暂无）'}`,
  ].join('\n\n');
}

/**
 * 起链：步骤 1 场记诊断/伏笔雷达/选库，步骤 2 生成第 1 幕 3~4 节宏观局势脊梁。
 * plannedTurns = 0 表示 ∞ 无限滚动连载。
 */
const DECISION_ARC_SETUP_INSTRUCTIONS = [
  '你是长线 Roleplay 的【故事链策划】。下面给出当前语境、用户核心主题，以及全部可选叙事骨架与叙事模块。',
  '请判断每一套骨架/每一个模块与「用户核心主题 + 当前剧情氛围 + 在场人物」的契合度：',
  '1. 高度契合、能自然长成有推进力的故事 → 高分；',
  '2. 与主题无关、与当前氛围冲突、或与「上一幕已用骨架」重复 → 0 分；',
  '3. 末尾「噪音」项代表完全不相关的生硬拼贴，正常应显著低于真实候选；',
  '4. 严肃/优雅的角色避免挑选违背体面或智商的搞笑方向，M02 活人毛边在宏观故事中降权。',
].join('\n');

const DECISION_LEVERAGE_INSTRUCTIONS = [
  '你是长线 Roleplay 的【事件杠杆筛选器】。下面每条候选是一个「事件推力向量」，用于推动下一幕局势位移。',
  '评分标准：',
  '1. 与当前主题、场景、人物关系高度相关，能制造空间转移、信息交锋、人际事件或外部变量 → 高分；',
  '2. 只是静态氛围、原地打转、重复已演内容、或纯微表情细节 → 0 分；',
  '3. 与当前情绪/场景冲突或角色当下无法触发 → 0 分。',
].join('\n');

// 供 planner / parser 复用的常量。
export { FALLBACK_BEATS, STAGE_INIT_SYSTEM_PROMPT, STAGE_ACT_SPINE_SYSTEM_PROMPT, STAGE_JUDGE_SYSTEM_PROMPT, STAGE_NODE_REROLL_SYSTEM_PROMPT, DECISION_ARC_SETUP_INSTRUCTIONS, DECISION_LEVERAGE_INSTRUCTIONS };
export { buildInitPrompt, buildActSpinePrompt, buildNodeRerollPrompt, buildJudgePrompt };
