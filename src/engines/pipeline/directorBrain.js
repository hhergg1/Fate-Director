/**
 * 四合一导演大脑（v1.1.0）：一次 HTTP 请求内并发完成四项判别。
 *
 *   Zone A · 日常跨轨主竞标（卡 / 槽位 / 熔炉 / 错频 + 静默线 + 无关线）
 *   Zone B · 上一楼 AI 病症诊断（决定是否挂一条导演减法禁令）
 *   Zone C · 到期伏笔三分支回收
 *   Zone D · 故事链场记裁判（推进 / 收束 / 留在本节）
 *
 * 铁律：全部题目合并进同一次前向请求，noul 题数 <= min(60, 渠道单批上限)；
 * 失败一律无感降级本地，绝不阻断玩家发送。
 */
import { askDecisionQuestions, getDecisionConfig, isDecisionAvailable } from '../../decisionGateway.js';
import { getDecisionProvider } from '../../decisionProviders.js';
import { resolveDomainContext } from '../../singleTurnEngine.js';
import {
  buildDailyBrainCandidates,
  buildDailyBundle,
  buildSubtractionDecision,
  resolveDailyModuleRates,
  resolveDailySubModules,
  toDailyBundleItem,
} from '../../dailyDiversification.js';

export const BRAIN_MAX_QUESTIONS = 60;
export const BRAIN_DIAGNOSIS_MIN_SCORE = 0.72;
export const BRAIN_SILENCE_FLOOR = 0.5;
export const BRAIN_ARC_ADVANCE_MIN = 0.6;
export const BRAIN_ARC_WRAP_MIN = 0.7;
export const BRAIN_MAX_DIAGNOSIS = 10;
/** 6 轨动态门槛：rate 越高越容易过线（0.90 → 0.45），且永远不破静默参考线。 */
export const BRAIN_TRACK_BASE = 0.90;
export const BRAIN_TRACK_SPAN = 0.45;
/** B 区（防套路禁令）门槛对概率的轻度响应。 */
export const BRAIN_DIAGNOSIS_BASE = 0.85;
export const BRAIN_DIAGNOSIS_SPAN = 0.35;

/** B 区永远优先覆盖的 5 条高频病症：心理说明书 / 秒解误会 / 强行升华 / 复读总结 / 抢话接茬。 */
const HIGH_FREQUENCY_DIAGNOSIS = ['sub_05', 'sub_01', 'sub_15', 'sub_16', 'sub_13'];

const BRANCH_LABELS = { warm: '温情顺滑', comedic: '滑稽乌龙', suspense: '轻悬念暗流' };

const clamp01 = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
};

const round2 = (value) => Math.round(clamp01(value) * 100) / 100;

/** 单轨动态门槛：rate=0 不参选，rate=1 只需 0.45 且仍须赢过静默线。 */
export function resolveTrackThreshold(silenceScore = 0, rate = 0) {
  const r = clamp01(rate);
  const dynamic = Math.max(0, BRAIN_TRACK_BASE - r * BRAIN_TRACK_SPAN);
  return Math.max(clamp01(silenceScore), Math.round(dynamic * 100) / 100);
}

/** B 区门槛：rate 越高越宽容；rate=0 直接跳过。 */
export function resolveDiagnosisThreshold(rate = 0) {
  return Math.max(0, BRAIN_DIAGNOSIS_BASE - clamp01(rate) * BRAIN_DIAGNOSIS_SPAN);
}

function trimLabel(text, max = 18) {
  const str = String(text ?? '').trim();
  return str.length > max ? `${str.slice(0, max)}…` : str;
}

function stripForBrain(mes) {
  return String(mes ?? '')
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '')
    .replace(/<thought\b[^>]*>[\s\S]*?<\/thought>/gi, '')
    .replace(/<details\b[^>]*>[\s\S]*?<\/details>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/【当前状态信息】[\s\S]*$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 打包最近 4 层上下文（≤1200 字），并显式标出「AI 刚写完的上一楼回复」。
 */
export function packBrainContext(host, layers = 4, maxChars = 1200) {
  const chat = Array.isArray(host?.chat) ? host.chat : [];
  const parts = [];
  let used = 0;
  let aiMarked = false;
  for (let i = chat.length - 1; i >= 0 && parts.length < layers; i -= 1) {
    const m = chat[i];
    if (!m || m.is_system) continue;
    const text = stripForBrain(m.mes);
    if (!text) continue;
    const isAi = !m.is_user;
    const prefix = isAi && !aiMarked ? '【上一楼 AI 回复 · 仅供 B 区诊断】' : '';
    if (isAi) aiMarked = true;
    const speaker = m.is_user ? '玩家' : (m.name || '角色');
    const line = `${prefix}${speaker}：${text}`;
    const remain = maxChars - used;
    if (remain <= 40) break;
    const clipped = line.length > remain ? line.slice(0, remain) : line;
    parts.unshift(clipped);
    used += clipped.length;
  }
  return parts.join('\n');
}

function buildArcStateText(arc) {
  if (!arc || arc.paused || arc.isFadingOut) return '';
  const node = arc.nodes?.[arc.currentNodeIndex];
  if (!node) return '';
  const next = arc.nodes?.[(arc.currentNodeIndex || 0) + 1];
  return [
    `【当前幕/节】第 ${arc.actIndex || 1} 幕 · 第 ${node.index}/${arc.nodes.length} 节 · ${node.stage || '推进'}`,
    `【本节局势目标】${node.situationGoal || '推进当前局势'}`,
    `【过节判据】${node.exitCriteria || '出现可观测的局势推进信号'}`,
    `【下一节预告】${next ? next.stage : (arc.isFinalAct ? '全链收束' : '下一幕新局势')}`,
  ].join('\n');
}

/**
 * 按轮次轮转病症：固定 5 条高频通用项，其余槽位优先装载当前激活域的专属病症，
 * 域内不够才回落到通用池；8–10 条封顶。
 */
export function selectDiagnosisConstraints(constraints, turnCount = 0, count = BRAIN_MAX_DIAGNOSIS, domainContext = null) {
  if (!Array.isArray(constraints) || constraints.length === 0) return [];
  const byId = new Map(constraints.map((c) => [c.id, c]));
  const picked = [];
  for (const id of HIGH_FREQUENCY_DIAGNOSIS) {
    const item = byId.get(id);
    if (item && picked.length < count) picked.push(item);
  }
  const active = new Set(domainContext?.activeDomains || []);
  const isDomainSpecific = (c) => Array.isArray(c.domains)
    && !c.domains.includes('*')
    && c.domains.some((d) => active.has(d));
  const domainRest = constraints.filter((c) => !HIGH_FREQUENCY_DIAGNOSIS.includes(c.id) && isDomainSpecific(c));
  const rest = constraints.filter((c) => !HIGH_FREQUENCY_DIAGNOSIS.includes(c.id) && !isDomainSpecific(c));
  let cursor = Math.max(0, Math.floor(Number(turnCount) || 0)) * 3;
  for (const item of domainRest) {
    if (picked.length >= count) break;
    if (!picked.some((p) => p.id === item.id)) picked.push(item);
  }
  cursor = Math.max(0, Math.floor(Number(turnCount) || 0)) * 3;
  while (picked.length < count && rest.length > 0) {
    const item = rest[cursor % rest.length];
    cursor += 1;
    if (!picked.some((p) => p.id === item.id)) picked.push(item);
    if (cursor > rest.length * 4) break;
  }
  return picked;
}

/**
 * 组装四区题目（纯函数，不发请求）。
 *
 * @returns {{ state:string, questions:object, zones:object, questionCount:number, cap:number, subs:object }}
 */
export function buildBrainPlan({
  host,
  chatState,
  globalSettings,
  runtimeData,
  probe,
  dailyCoreLocked = false,
  dailyActive = true,
  arc = null,
  rng = Math.random,
  escort = false,
  escortDomains = null,
}) {
  const subs = resolveDailySubModules(globalSettings, runtimeData);
  // 域绑定：本轮可用的语义域，槽位 / 熔炉 / 错频 / 减法全部按它过滤。
  const baseDomainContext = resolveDomainContext(globalSettings, chatState);
  // 护航态：减法候选域换成「故事链 ∪ 日常」的联合域，其余轨不参与。
  const domainContext = escort && Array.isArray(escortDomains)
    ? { ...baseDomainContext, activeDomains: escortDomains }
    : baseDomainContext;
  const cfg = getDecisionConfig(globalSettings);
  const provider = getDecisionProvider(cfg.providerId);
  const cap = Math.max(4, Math.min(BRAIN_MAX_QUESTIONS, Number(provider.maxQuestionsPerBatch) || BRAIN_MAX_QUESTIONS));

  const questions = {};
  const rates = resolveDailyModuleRates(globalSettings);
  // 6 轨各自独立：A 区按轨分组，每条轨用自己的独立概率算动态门槛。
  const zones = { arc: null, foreshadow: null, diagnosis: null, daily: null, rates, escort, escortDomains: escort ? escortDomains : null };
  const stateParts = [];
  const context = packBrainContext(host);
  if (context) stateParts.push(`【最近对话】\n${context}`);
  const arcState = buildArcStateText(arc);
  if (arcState) stateParts.push(arcState);
  if (chatState?.lastMood) stateParts.push(`【上轮氛围】${chatState.lastMood}`);
  const state = stateParts.join('\n\n');

  // ---------- Zone D · 故事链场记裁判（0/2 题） ----------
  const node = arc?.nodes?.[arc.currentNodeIndex];
  const canJudgeArc = Boolean(
    arc && !arc.paused && !arc.isFadingOut && node && node.status === 'ready'
    && arc.pacingMode !== 'fixed_turns'
    && (!arc.bgStatus || arc.bgStatus === 'idle'),
  );
  if (canJudgeArc) {
    zones.arc = { advanceQid: 'arc_advance', wrapQid: 'arc_wrap', nodeIndex: node.index, expectedTurn: (node.turnsSpent || 0) + 1 };
    questions.arc_advance = {
      type: 'noul',
      instructions: `故事链第 ${node.index}/${arc.nodes.length} 节「${node.stage || '推进'}」的推进里程碑是「${node.exitCriteria || '出现可观测推进'}」。最新剧情是否已经达成它，或出现了顺滑转向下一节的契机？`,
      criteria: { true: '已达成里程碑或可自然切节', false: '还没演透，应留在本节' },
    };
    questions.arc_wrap = {
      type: 'noul',
      instructions: '玩家是否已经明显收场、睡去或彻底转向无关话题，以至于本节与后续故事链局势都不再需要注入？',
      criteria: { true: '确实该收束整条故事链', false: '还应继续推进' },
    };
  }

  // ---------- Zone C · 到期伏笔三分支回收（0/3 题） ----------
  const activeForeshadowing = chatState?.activeForeshadowing;
  const seed = activeForeshadowing
    ? (runtimeData?.singleTurnPool?.delayedSeeds || []).find((s) => s.id === activeForeshadowing.id)
    : null;
  const canRecoverSeed = Boolean(
    !escort && subs.foreshadowing && !dailyCoreLocked && seed && (Number(activeForeshadowing?.turnsLeft) || 0) <= 0,
  );
  if (canRecoverSeed) {
    zones.foreshadow = { seedId: seed.id, seedName: seed.name, branches: {} };
    for (const branch of ['warm', 'comedic', 'suspense']) {
      const text = seed.branches?.[branch];
      if (!text) continue;
      const qid = `foreshadow_${branch}`;
      zones.foreshadow.branches[branch] = { qid, text, label: BRANCH_LABELS[branch] };
      questions[qid] = {
        type: 'noul',
        instructions: `上轮埋下的伏笔「${seed.name}」到期了。是否适合用「${BRANCH_LABELS[branch]}」的方式回收：${text}`,
        criteria: { true: '与当前场景氛围高度贴合，可自然回收', false: '当前氛围不搭，应换别的方式或再等' },
      };
    }
  }

  // ---------- Zone A · 日常跨轨主竞标（剩余额度） ----------
  const canBidDaily = Boolean(dailyActive && !dailyCoreLocked && !escort);
  let dailyEntries = [];
  if (canBidDaily) {
    dailyEntries = buildDailyBrainCandidates({
      chatState, globalSettings, runtimeData, probe, rng,
      maxCandidates: cap,
      domainContext,
      contrastBudget: 5,
    });
  }

  // ---------- Zone B · 上一楼病症诊断（0/8–10 题） ----------
  // 护航态下故事链本身就是核心产出：B 区必须照常诊断。
  const coreLikely = dailyEntries.length > 0 || Boolean(zones.foreshadow) || escort;
  const canDiagnose = Boolean(
    subs.negativeConstraints
    && rates.negativeConstraints > 0
    && !dailyCoreLocked
    && dailyActive
    && coreLikely,
  );
  let diagnosisItems = [];
  if (canDiagnose) {
    const constraints = runtimeData?.singleTurnPool?.negativeConstraints || [];
    const reservedForA = dailyEntries.length > 0 ? 2 : 0;
    const dCount = zones.arc ? 2 : 0;
    const cCount = zones.foreshadow ? Object.keys(zones.foreshadow.branches).length : 0;
    const available = Math.max(0, cap - dCount - cCount - reservedForA);
    const want = Math.min(BRAIN_MAX_DIAGNOSIS, Math.max(0, available));
    diagnosisItems = selectDiagnosisConstraints(constraints, probe?.turnCount || 0, want, domainContext);
    zones.diagnosis = { items: [] };
    for (const item of diagnosisItems) {
      const qid = `diag_${item.id}`;
      zones.diagnosis.items.push({ qid, constraintId: item.id, label: item.label });
      questions[qid] = {
        type: 'noul',
        instructions: `上一楼 AI 回复是否犯了这个毛病：${item.symptomPrompt} 若确实成立给高分，否则低分。`,
        criteria: { true: '确实出现了该毛病', false: '没有该毛病或只是轻微' },
      };
    }
  }

  // ---------- Zone A 配额：保证静默线 + 无关线各 1 条 ----------
  const fixedCount = (zones.arc ? 2 : 0)
    + (zones.foreshadow ? Object.keys(zones.foreshadow.branches).length : 0)
    + (zones.diagnosis ? zones.diagnosis.items.length : 0);
  const aBudget = Math.max(0, cap - fixedCount);
  if (dailyEntries.length > 0 && aBudget >= 2) {
    const realBudget = aBudget - 2;
    dailyEntries = dailyEntries.slice(0, Math.max(0, realBudget));
    zones.daily = { entries: [], silenceQid: 'silence', noiseQid: 'noise' };
    dailyEntries.forEach((entry, idx) => {
      const qid = `daily_${entry.track}_${idx}`;
      zones.daily.entries.push({ qid, track: entry.track, label: entry.label, decision: entry.decision });
      questions[qid] = {
        type: 'noul',
        instructions: `候选日常方向：「${entry.text}」\n它是否与当前场景、在场人物、当前话题高度相关，并能自然织入下一轮互动？`,
        criteria: { true: '高度相关且能自然织入', false: '无关、重复、突兀或会打断节奏' },
      };
    });
    questions.silence = {
      type: 'noul',
      instructions: '当前对话正处于高光情感爆发、严肃危机或紧凑对话中，是否应该保持静默、不插入任何额外日常事件？',
      criteria: { true: '应当保持静默', false: '可以自然插入一点日常火花' },
    };
    questions.noise = {
      type: 'noul',
      instructions: '这是一个与当前场景完全无关的生硬乱入或重复桥段吗？',
      criteria: { true: '是生硬乱入', false: '并不突兀' },
    };
  }

  return { state, questions, zones, questionCount: Object.keys(questions).length, cap, subs };
}

function branchDecision(seed, branch, text) {
  return {
    triggered: true,
    kind: 'seed_branch',
    moduleId: 'world_alive',
    moduleName: '伏笔回响',
    moduleIcon: '🌱',
    cardId: seed.id,
    title: `伏笔回收·${seed.name}`,
    level: 'L2',
    focus: '旧线回流',
    cueText: text,
    foreshadow: { id: seed.id, branch, text },
    foreshadowConsumedId: seed.id,
  };
}

/**
 * 解释四区答案：各区独立结算，严禁跨区串分。
 *
 * @returns {{ singleDecision: object|null, arcJudge: object|null, xray: object }}
 */
export function interpretBrainAnswers({ answers = {}, zones = {}, force = false, runtimeData = null } = {}) {
  const score = (qid) => clamp01(answers?.[qid]?.noul);
  const topTwo = (items) => {
    const scored = items
      .map((item) => ({ ...item, score: score(item.qid) }))
      .sort((a, b) => b.score - a.score);
    return { top: scored[0] || null, runner: scored[1] || null };
  };

  // ---- Zone A：每轨独立过线，可同轮并行叠加 ----
  const rates = zones.rates || {};
  let silenceScore = 0;
  const trackResults = [];
  const hitEntries = [];
  const CANDIDATE_TRACK_KEY = { card: 'cards', slot: 'slots', furnace: 'furnace', contrast: 'contrast' };
  if (zones.daily) {
    silenceScore = score(zones.daily.silenceQid);
    const groups = new Map();
    for (const entry of zones.daily.entries) {
      const key = CANDIDATE_TRACK_KEY[entry.track] || entry.track;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ ...entry, score: score(entry.qid) });
    }
    for (const [track, entries] of groups) {
      const top = [...entries].sort((a, b) => b.score - a.score)[0] || null;
      if (!top) continue;
      const rate = clamp01(rates[track] ?? 1);
      const threshold = resolveTrackThreshold(silenceScore, rate);
      const passed = rate > 0 && (force || top.score >= threshold);
      trackResults.push({
        track,
        label: trimLabel(top.label, 16),
        score: round2(top.score),
        threshold: round2(threshold),
        passed,
      });
      if (passed) hitEntries.push({ track, decision: top.decision, score: top.score });
    }
    // 手抽 / 挂起：一轨都不过线时取全场最高分，保证手抽永远有可见结果。
    if (force && hitEntries.length === 0) {
      const best = [...groups.entries()]
        .map(([track, entries]) => ({ track, top: [...entries].sort((a, b) => b.score - a.score)[0] }))
        .filter((x) => x.top)
        .sort((a, b) => b.top.score - a.top.score)[0];
      if (best) {
        hitEntries.push({ track: best.track, decision: best.top.decision, score: best.top.score });
        const row = trackResults.find((r) => r.track === best.track);
        if (row) row.passed = true;
      }
    }
  }

  // ---- Zone C：到期伏笔三分支回收（独立并行，绝不与 A 区互斥） ----
  let foreshadowResult = null;
  if (zones.foreshadow) {
    const branchItems = Object.entries(zones.foreshadow.branches).map(([branch, info]) => ({ branch, ...info }));
    const { top, runner } = topTwo(branchItems);
    const threshold = zones.daily ? silenceScore : BRAIN_SILENCE_FLOOR;
    if (top && top.score >= threshold) {
      const seed = (runtimeData?.singleTurnPool?.delayedSeeds || []).find((s) => s.id === zones.foreshadow.seedId);
      if (seed) {
        hitEntries.push({ track: 'foreshadowing', decision: branchDecision(seed, top.branch, top.text), score: top.score });
        foreshadowResult = { branch: top.branch, score: round2(top.score), runnerScore: round2(runner?.score || 0) };
      }
    }
  }

  // ---- Zone B：上一楼病症诊断 → 防套路禁令（门槛轻度响应独立概率） ----
  let diagnosis = null;
  const coreEntries = hitEntries.filter((e) => e.track !== 'negativeConstraints');
  // 护航态没有 A/C 区产出，但故事链就是核心产出：B 区诊断照常结算减法。
  if (zones.diagnosis && (coreEntries.length > 0 || zones.escort)) {
    const { top } = topTwo(zones.diagnosis.items);
    const rate = clamp01(rates.negativeConstraints ?? 0);
    const threshold = resolveDiagnosisThreshold(rate);
    if (top && rate > 0 && top.score >= threshold) {
      const constraint = (runtimeData?.singleTurnPool?.negativeConstraints || []).find((c) => c.id === top.constraintId);
      const conflicts = constraint?.excludeModules?.includes(coreEntries[0].decision.moduleId);
      if (constraint && !conflicts) {
        hitEntries.push({ track: 'negativeConstraints', decision: buildSubtractionDecision(constraint), score: top.score });
        diagnosis = { label: trimLabel(constraint.label), score: round2(top.score), applied: true, threshold: round2(threshold) };
      } else {
        diagnosis = { label: trimLabel(constraint?.label || top.label), score: round2(top.score), applied: false, threshold: round2(threshold) };
      }
    } else if (top) {
      diagnosis = { label: trimLabel(top.label), score: round2(top.score), applied: false, threshold: round2(threshold) };
    }
  }

  const bundleItems = hitEntries.map((e) => toDailyBundleItem(e.track, e.decision)).filter(Boolean);
  const singleDecision = bundleItems.length > 0 ? buildDailyBundle(bundleItems) : null;
  const winner = hitEntries[0]
    ? {
      track: hitEntries[0].track,
      label: trimLabel(toDailyBundleItem(hitEntries[0].track, hitEntries[0].decision)?.trackName || hitEntries[0].track),
      score: round2(hitEntries[0].score),
    }
    : null;

  // ---- Zone D：与现有裁判相同的滞回 ----
  let arcJudge = null;
  if (zones.arc) {
    const advance = score(zones.arc.advanceQid);
    const wrap = score(zones.arc.wrapQid);
    const range = Math.max(Math.abs(advance - wrap), 1e-6);
    let decision = 'STAY';
    if (wrap > BRAIN_ARC_WRAP_MIN && wrap > advance + 0.35 * range) decision = 'WRAP';
    else if (advance >= BRAIN_ARC_ADVANCE_MIN && advance > wrap + 0.15 * range) decision = 'ADVANCE';
    arcJudge = {
      decision,
      advanced: decision === 'ADVANCE',
      wrapped: decision === 'WRAP',
      nodeIndex: zones.arc.nodeIndex,
      score: round2(Math.max(advance, wrap)),
      advanceScore: round2(advance),
      wrapScore: round2(wrap),
    };
  }

  const xray = {
    mode: '4-in-1',
    intervention: {
      topScore: trackResults.length ? round2(Math.max(...trackResults.map((r) => r.score))) : 0,
      silenceScore: round2(silenceScore),
      intervened: Boolean(singleDecision),
      fired: bundleItems.length,
    },
    tracks: trackResults,
    winner,
    diagnosis,
    foreshadowBranch: foreshadowResult ? { branch: foreshadowResult.branch, score: foreshadowResult.score } : null,
    arcJudge: arcJudge ? { score: arcJudge.score, advanced: arcJudge.advanced } : null,
  };

  return { singleDecision, arcJudge, xray };
}

/**
 * 执行四合一：一次 HTTP；任何失败都返回 fallbackLocal，由调用方走本地多元。
 */
export async function runDirectorBrain({
  host,
  chatState,
  globalSettings,
  runtimeData,
  probe,
  dailyCoreLocked = false,
  dailyActive = true,
  escort = false,
  escortDomains = null,
  force = false,
  rng = Math.random,
  fetchImpl = null,
  signal = null,
} = {}) {
  if (!isDecisionAvailable(globalSettings)) return { skipped: true, reason: 'unavailable' };
  const arc = chatState?.activeArc || null;
  const plan = buildBrainPlan({
    host, chatState, globalSettings, runtimeData, probe, dailyCoreLocked, dailyActive, arc, rng, escort, escortDomains,
  });
  if (plan.questionCount === 0) return { skipped: true, reason: 'no_questions', subs: plan.subs };

  const cfg = getDecisionConfig(globalSettings);
  const timeoutMs = plan.zones.arc ? Math.max(cfg.timeoutMs, cfg.arcTimeoutMs) : cfg.timeoutMs;
  const startedAt = Date.now();
  try {
    const res = await askDecisionQuestions({
      state: plan.state,
      questions: plan.questions,
      globalSettings,
      timeoutMs,
      fetchImpl,
      signal,
    });
    const interpreted = interpretBrainAnswers({ answers: res.answers, zones: plan.zones, force, runtimeData });
    return {
      ...interpreted,
      meta: {
        source: 'decision',
        mode: '4-in-1',
        durationMs: Date.now() - startedAt,
        protocolUsed: res.protocol,
        questionCount: plan.questionCount,
        subs: plan.subs,
      },
    };
  } catch (err) {
    return { fallbackLocal: true, error: err, subs: plan.subs };
  }
}
