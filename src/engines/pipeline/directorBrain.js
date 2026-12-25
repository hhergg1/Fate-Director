/**
 * 三合一导演大脑（v2.0）：一次 HTTP 请求内并发完成日常三区判别。
 *
 *   Zone A · 日常跨轨主竞标（按分流阀只放行相应轨）
 *   Zone B · 上一楼 AI 病症诊断（决定是否挂一条导演减法禁令）
 *   Zone C · 到期伏笔三分支回收
 *
 * 故事链场记裁判（旧 Zone D）已彻底移除：故事链由本地织布引擎确定性推进，
 * 不占用决策题额度，也不参与 noul。铁律：总计一次 askDecisionQuestions、
 * noul 题数 <= min(60, 渠道单批上限)，失败无感降级本地。
 */
import { askDecisionQuestions, getDecisionConfig, isDecisionAvailable } from '../../decisionGateway.js';
import { getDecisionProvider } from '../../decisionProviders.js';
import { resolveDomainContext } from '../../singleTurnEngine.js';
import { resolveArcSubState, SUB_STATE_LABELS } from '../arc/arcWeave.js';
import { isDailyTrackAllowed, resolveValveAllowedTracks } from '../arc/arcOrchestration.js';
import {
  NEGATIVE_FORESHADOW_BRANCHES,
  buildDailyBrainCandidates,
  buildDailyBundle,
  buildSubtractionDecision,
  isItemEligibleForTurn,
  resolveDailyTurnScope,
  resolveDailyModuleRates,
  resolveDailySubModules,
  toDailyBundleItem,
} from '../../dailyDiversification.js';

export const BRAIN_MAX_QUESTIONS = 60;
export const BRAIN_DIAGNOSIS_MIN_SCORE = 0.72;
export const BRAIN_SILENCE_FLOOR = 0.5;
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
const NEGATIVE_BRANCH_LABELS = { ferment: '暗涌发酵', stalemate: '露馅僵局', erupt: '正面引爆' };
const VALVE_MODES = ['escort', 'blend', 'open'];

const clamp01 = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
};

const round2 = (value) => Math.round(clamp01(value) * 100) / 100;

export function resolveTrackThreshold(silenceScore = 0, rate = 0) {
  const r = clamp01(rate);
  const dynamic = Math.max(0, BRAIN_TRACK_BASE - r * BRAIN_TRACK_SPAN);
  return Math.max(clamp01(silenceScore), Math.round(dynamic * 100) / 100);
}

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
  if (!arc || arc.paused || !Array.isArray(arc.beats) || arc.beats.length === 0) return '';
  const stage = Math.max(0, Math.min(arc.beats.length - 1, Number(arc.stageIndex) || 0));
  const beat = arc.beats[stage];
  const subState = resolveArcSubState(arc);
  return [
    `【当前幕/节】第 ${Math.max(1, Number(arc.actNumber) || 1)} 幕 · 第 ${stage + 1}/${arc.beats.length} 节 · ${beat.phase || 'P1'} · ${beat.title || '节拍'} · ${SUB_STATE_LABELS[subState] || subState}`,
    `【唯一主线】${arc.arcGravity || '（未填写）'}`,
    `【结构任务】${beat.structuralTask || '推进当前节拍'}`,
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
 * 组装三区题目（纯函数，不发请求）。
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
  valveMode = null,
  escortDomains = null,
  armedDailyCue = null,
  excludeCardIds = null,
  dailyScope = null,
  turnPolarity = null,
  audienceMode = null,
}) {
  const effectiveValve = VALVE_MODES.includes(valveMode) ? valveMode : (escort ? 'escort' : 'open');
  const allowedTracks = resolveValveAllowedTracks(effectiveValve);
  const baseSubs = resolveDailySubModules(globalSettings, runtimeData);
  const subs = {
    ...baseSubs,
    cards: baseSubs.cards && isDailyTrackAllowed(effectiveValve, 'cards'),
    slots: baseSubs.slots && isDailyTrackAllowed(effectiveValve, 'slots'),
    furnace: baseSubs.furnace && isDailyTrackAllowed(effectiveValve, 'furnace'),
    contrast: baseSubs.contrast && isDailyTrackAllowed(effectiveValve, 'contrast'),
    foreshadowing: baseSubs.foreshadowing && isDailyTrackAllowed(effectiveValve, 'foreshadowing'),
    negativeConstraints: baseSubs.negativeConstraints && isDailyTrackAllowed(effectiveValve, 'negativeConstraints'),
  };
  // 域绑定：本轮可用的语义域，槽位 / 熔炉 / 错频 / 减法全部按它过滤。
  const baseDomainContext = resolveDomainContext(globalSettings, chatState, runtimeData);
  const domainContext = effectiveValve === 'escort' && Array.isArray(escortDomains)
    ? { ...baseDomainContext, activeDomains: escortDomains }
    : baseDomainContext;
  const cfg = getDecisionConfig(globalSettings);
  const provider = getDecisionProvider(cfg.providerId);
  const cap = Math.max(4, Math.min(BRAIN_MAX_QUESTIONS, Number(provider.maxQuestionsPerBatch) || BRAIN_MAX_QUESTIONS));
  // 第一级极性只在本轮作用域里掷一次；A/B/C 三区与本地兜底必须共用同一份结果。
  const scope = dailyScope || resolveDailyTurnScope({
    chatState,
    globalSettings,
    runtimeData,
    probe,
    rng,
    audienceMode,
    turnPolarity,
  });
  const effectivePolarity = scope.effectivePolarity;
  const scopeAudienceMode = scope.audienceMode;
  const negativeRatio = scope.negativeRatio;

  const questions = {};
  const rates = resolveDailyModuleRates(globalSettings);
  const zones = {
    foreshadow: null,
    diagnosis: null,
    daily: null,
    rates,
    escort: effectiveValve === 'escort',
    valveMode: effectiveValve,
    armedDailyCue: Boolean(armedDailyCue),
    polarity: effectivePolarity,
    audienceMode: scopeAudienceMode,
    negativeRatio,
  };
  const stateParts = [];
  const context = packBrainContext(host);
  if (context) stateParts.push(`【最近对话】\n${context}`);
  const arcState = buildArcStateText(arc);
  if (arcState) stateParts.push(arcState);
  if (chatState?.lastMood) stateParts.push(`【上轮氛围】${chatState.lastMood}`);
  const state = stateParts.join('\n\n');

  // ---------- Zone C · 到期伏笔三分支回收（0/3 题） ----------
  const activeForeshadowing = chatState?.activeForeshadowing;
  const seed = activeForeshadowing
    ? (runtimeData?.singleTurnPool?.delayedSeeds || []).find((s) => s.id === activeForeshadowing.id)
    : null;
  const seedIsNegative = seed?.polarity === 'negative';
  const branchKeys = seedIsNegative ? NEGATIVE_FORESHADOW_BRANCHES : ['warm', 'comedic', 'suspense'];
  const branchLabels = seedIsNegative ? NEGATIVE_BRANCH_LABELS : BRANCH_LABELS;
  const canRecoverSeed = Boolean(
    !dailyCoreLocked
    && subs.foreshadowing
    && seed
    && (Number(activeForeshadowing?.turnsLeft) || 0) <= 0
    && effectivePolarity !== null
    && !(seedIsNegative && negativeRatio <= 0)
    && isItemEligibleForTurn(seed, {
      turnPolarity: effectivePolarity,
      audienceMode: scopeAudienceMode,
      fallbackPolarity: '*',
      fallbackAudience: 'need_duo',
    }),
  );
  if (canRecoverSeed) {
    zones.foreshadow = {
      seedId: seed.id,
      seedName: seed.name,
      polarity: seed.polarity || '*',
      branches: {},
    };
    for (const branch of branchKeys) {
      const text = seed.branches?.[branch];
      if (!text) continue;
      const qid = `foreshadow_${branch}`;
      zones.foreshadow.branches[branch] = { qid, text, label: branchLabels[branch] };
      questions[qid] = {
        type: 'noul',
        instructions: `上轮埋下的伏笔「${seed.name}」到期了。是否适合用「${branchLabels[branch]}」的方式回收：${text}`,
        criteria: { true: '与当前场景氛围高度贴合，可自然回收', false: '当前氛围不搭，应换别的方式或再等' },
      };
    }
  }

  // ---------- Zone A · 日常跨轨主竞标（按阀位放行） ----------
  const canBidDaily = Boolean(
    dailyActive
    && !dailyCoreLocked
    && effectiveValve !== 'escort'
    && effectivePolarity !== null,
  );
  const cCount = zones.foreshadow ? Object.keys(zones.foreshadow.branches).length : 0;
  // 优先给 B 区保留完整 8–10 题，再给 A 区静默 / 噪音参考线留 2 题。
  const aCandidateBudget = Math.max(0, cap - cCount - BRAIN_MAX_DIAGNOSIS - 2);
  let dailyEntries = [];
  if (canBidDaily && aCandidateBudget > 0) {
    dailyEntries = buildDailyBrainCandidates({
      chatState,
      globalSettings,
      runtimeData,
      probe,
      rng,
      maxCandidates: aCandidateBudget,
      domainContext,
      contrastBudget: 5,
      allowedTracks,
      excludeCardIds,
      turnPolarity: effectivePolarity,
      audienceMode: scopeAudienceMode,
    }).slice(0, aCandidateBudget);
  }

  // ---------- Zone B · 上一楼病症诊断（0/8–10 题） ----------
  const coreLikely = dailyEntries.length > 0
    || Boolean(zones.foreshadow)
    || effectiveValve === 'escort'
    || effectiveValve === 'blend';
  const canDiagnose = Boolean(
    subs.negativeConstraints
    && rates.negativeConstraints > 0
    && !dailyCoreLocked
    && dailyActive
    && effectivePolarity !== null
    && coreLikely,
  );
  let diagnosisItems = [];
  if (canDiagnose) {
    const constraints = (runtimeData?.singleTurnPool?.negativeConstraints || []).filter((item) => (
      !(item?.polarity === 'negative' && negativeRatio <= 0)
      && isItemEligibleForTurn(item, {
        turnPolarity: effectivePolarity,
        audienceMode: scopeAudienceMode,
        fallbackPolarity: '*',
        fallbackAudience: 'solo_ok',
      })
    ));
    const reservedForA = dailyEntries.length > 0 ? 2 : 0;
    const available = Math.max(0, cap - cCount - reservedForA);
    const want = Math.min(BRAIN_MAX_DIAGNOSIS, available);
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
  const bCount = zones.diagnosis ? zones.diagnosis.items.length : 0;
  const aBudget = Math.max(0, cap - bCount - cCount);
  if (dailyEntries.length > 0 && aBudget >= 2) {
    dailyEntries = dailyEntries.slice(0, Math.max(0, aBudget - 2));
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

  return {
    state,
    questions,
    zones,
    questionCount: Object.keys(questions).length,
    cap,
    subs,
    scope: {
      requestedPolarity: scope.requestedPolarity,
      effectivePolarity,
      audienceMode: scopeAudienceMode,
      negativeRatio,
    },
  };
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
 * 解释三区答案：各区独立结算，严禁跨区串分。
 * 不再产出 arcJudge / 故事链推进结果。
 *
 * @returns {{ singleDecision: object|null, xray: object }}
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
  // 护航 / 混音态即使 A/C 无产出，也按阀位结算 B 区减法。
  const bMayApply = zones.valveMode === 'escort' || zones.valveMode === 'blend';
  if (zones.diagnosis && (coreEntries.length > 0 || bMayApply)) {
    const { top } = topTwo(zones.diagnosis.items);
    const rate = clamp01(rates.negativeConstraints ?? 0);
    const threshold = resolveDiagnosisThreshold(rate);
    if (top && rate > 0 && top.score >= threshold) {
      const constraint = (runtimeData?.singleTurnPool?.negativeConstraints || []).find((c) => c.id === top.constraintId);
      const conflicts = constraint?.excludeModules?.includes(coreEntries[0]?.decision?.moduleId);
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
  const bundled = bundleItems.length > 0 ? buildDailyBundle(bundleItems) : null;
  const singleDecision = bundled
    ? {
      ...bundled,
      turnPolarity: zones.polarity || null,
      audienceMode: zones.audienceMode || 'duo',
    }
    : null;
  const winner = hitEntries[0]
    ? {
      track: hitEntries[0].track,
      label: trimLabel(toDailyBundleItem(hitEntries[0].track, hitEntries[0].decision)?.trackName || hitEntries[0].track),
      score: round2(hitEntries[0].score),
    }
    : null;

  const xray = {
    mode: '3-in-1',
    valveMode: zones.valveMode || 'open',
    polarity: zones.polarity || null,
    audienceMode: zones.audienceMode || 'duo',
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
  };

  return { singleDecision, xray };
}

/**
 * 执行三合一：一次 HTTP；任何失败都返回 fallbackLocal，由调用方走本地多元。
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
  valveMode = null,
  escortDomains = null,
  armedDailyCue = null,
  arcOverride = null,
  excludeCardIds = null,
  force = false,
  rng = Math.random,
  fetchImpl = null,
  signal = null,
  dailyScope = null,
  turnPolarity = null,
  audienceMode = null,
} = {}) {
  if (!isDecisionAvailable(globalSettings)) return { skipped: true, reason: 'unavailable' };
  const arc = arcOverride || chatState?.activeArc || null;
  const plan = buildBrainPlan({
    host, chatState, globalSettings, runtimeData, probe, dailyCoreLocked, dailyActive, arc, rng,
    escort, valveMode, escortDomains, armedDailyCue, excludeCardIds,
    dailyScope, turnPolarity, audienceMode,
  });
  if (plan.questionCount === 0) return { skipped: true, reason: 'no_questions', subs: plan.subs };

  const cfg = getDecisionConfig(globalSettings);
  const startedAt = Date.now();
  try {
    const res = await askDecisionQuestions({
      state: plan.state,
      questions: plan.questions,
      globalSettings,
      timeoutMs: cfg.timeoutMs,
      fetchImpl,
      signal,
    });
    const interpreted = interpretBrainAnswers({ answers: res.answers, zones: plan.zones, force, runtimeData });
    return {
      ...interpreted,
      meta: {
        source: 'decision',
        mode: '3-in-1',
        durationMs: Date.now() - startedAt,
        protocolUsed: res.protocol,
        questionCount: plan.questionCount,
        subs: plan.subs,
        polarity: plan.scope?.effectivePolarity ?? null,
        audienceMode: plan.scope?.audienceMode || 'duo',
      },
    };
  } catch (err) {
    return { fallbackLocal: true, error: err, subs: plan.subs };
  }
}
