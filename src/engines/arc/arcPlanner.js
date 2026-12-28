/**
 * 故事链 v2.0 起幕器：严格校验 + 结构骨架 / 沙盒构建 + 暗牌选择 + 预抽首牌。
 * 零 AI、零网络、零后台续编；严格拒绝缺主轴 / 缺题材 / 缺骨架。
 */
import {
  ARC_ENDINGS,
  ARC_PACES,
  ARC_REMIND_INTERVAL_DEFAULT,
  normalizeArcRemindInterval,
} from '../../core/schema.js';
import {
  isAnyStoryThemeId,
  isAnyStoryVectorId,
  isAnyToneId,
} from '../../constants.js';
import {
  computeArcDomains,
  computeIntensityTier,
  getLexiconIndex,
  hydrateArcState,
} from './arcWeave.js';

const PHASES = ['P1', 'P2', 'P3', 'P4'];
const LIFECYCLES = ['mid_ambush', 'two_stage', 'finale_encore'];

const SANDBOX_TEMPLATES = Object.freeze({
  P1: {
    title: '起势', structuralTask: '将唯一主线自然带入当下场景，确立初始处境与首个待解变量',
    vectorAffinity: ['V01', 'V08', 'V09', 'V13'], onionLockMode: 'full',
  },
  P2: {
    title: '展开', structuralTask: '围绕主线变量推进互动与摩擦，放大信息差或情绪张力',
    vectorAffinity: ['V02', 'V04', 'V05', 'V06'], onionLockMode: 'full',
  },
  P3: {
    title: '拐点', structuralTask: '正面回收前两节积攒的矛盾或线索，推动一次不可逆的转折或表态',
    vectorAffinity: ['V01', 'V07', 'V11', 'V14'], onionLockMode: 'half',
  },
  P4: {
    title: '余韵', structuralTask: '解除悬念锁，收束本幕核心主线并留下清晰的人物微变或新常态',
    vectorAffinity: ['V03', 'V08', 'V09', 'V12'], onionLockMode: 'off',
  },
});

const INTENSITY_RANK = { light: 0, tension: 1, intense: 2 };

export class ArcSetupError extends Error {
  constructor(field, message) {
    super(message);
    this.name = 'ArcSetupError';
    this.field = field;
  }
}

const asArray = (value) => (Array.isArray(value) ? value : []);
const asText = (value, max = 160) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const normalizePhase = (phase, index, count) => {
  if (PHASES.includes(phase)) return phase;
  if (count <= 1) return 'P1';
  if (index === 0) return 'P1';
  if (index === count - 1) return 'P4';
  if (index / (count - 1) < 0.55) return 'P2';
  return 'P3';
};

function normalizeThemes(raw, lexicon) {
  const idx = getLexiconIndex(lexicon);
  const list = Array.isArray(raw) ? raw : [];
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    const id = typeof item === 'string' ? item : (item && typeof item === 'object' ? item.id : '');
    if (typeof id !== 'string' || !isAnyStoryThemeId(id) || !idx.moduleById.has(id)) {
      throw new ArcSetupError('themes', '题材必须来自当前词库（至少 1 个）。');
    }
    if (out.some((theme) => theme.id === id)) throw new ArcSetupError('themes', '同一题材不能重复选择。');
    const primary = typeof item === 'string' ? i === 0 : item.primary === true;
    out.push({ id, primary });
  }
  if (out.length < 1) throw new ArcSetupError('themes', '至少需要选择 1 个题材。');
  const primaryCount = out.filter((theme) => theme.primary).length;
  if (primaryCount < 1 || primaryCount > 2) throw new ArcSetupError('themes', '必须指定 1–2 个主核题材。');
  return out;
}

function fixedBeatsFromSkeleton(skeleton) {
  return (Array.isArray(skeleton.beats) ? skeleton.beats : []).map((beat, index) => ({
    beatIndex: index,
    title: asText(beat.title, 40) || `第${index + 1}节`,
    phase: PHASES.includes(beat.phase) ? beat.phase : normalizePhase('', index, skeleton.beats.length),
    structuralTask: asText(beat.structuralTask, 160),
    vectorAffinity: [...new Set(asArray(beat.vectorAffinity).filter((id) => isAnyStoryVectorId(id)))],
    onionLockMode: ['full', 'half', 'off'].includes(beat.onionLockMode) ? beat.onionLockMode : 'full',
    isTwistAnchor: beat.isTwistAnchor === true,
    beatFocusNote: '',
  }));
}

function sandboxBeats(skeleton, setup) {
  const templateByPhase = new Map();
  for (const beat of skeleton.beats || []) {
    if (beat && PHASES.includes(beat.phase) && !templateByPhase.has(beat.phase)) templateByPhase.set(beat.phase, beat);
  }
  const rawSpec = Array.isArray(setup.sandboxBeats) && setup.sandboxBeats.length > 0
    ? setup.sandboxBeats
    : (Array.isArray(setup.sandboxPhases) && setup.sandboxPhases.length > 0
      ? setup.sandboxPhases
      : null);
  const spec = rawSpec || fixedBeatsFromSkeleton(skeleton);
  if (!Array.isArray(spec) || spec.length < 2 || spec.length > 8) {
    throw new ArcSetupError('sandbox', '自由积木必须包含 2–8 节。');
  }
  const phases = spec.map((item, index) => {
    const phaseRaw = typeof item === 'string' ? item : (item && item.phase);
    return normalizePhase(phaseRaw, index, spec.length);
  });
  let anchorAssigned = false;
  const beats = spec.map((item, index) => {
    const phase = phases[index];
    const template = templateByPhase.get(phase) || SANDBOX_TEMPLATES[phase] || SANDBOX_TEMPLATES.P1;
    const raw = item && typeof item === 'object' ? item : {};
    const isAnchor = typeof raw.isTwistAnchor === 'boolean'
      ? raw.isTwistAnchor
      : (!anchorAssigned && phase === 'P3');
    if (isAnchor) anchorAssigned = true;
    return {
      beatIndex: index,
      title: asText(raw.title, 40) || template.title,
      phase,
      structuralTask: asText(raw.structuralTask, 160) || template.structuralTask,
      vectorAffinity: [...new Set((asArray(raw.vectorAffinity).length > 0 ? raw.vectorAffinity : template.vectorAffinity)
        .filter((id) => isAnyStoryVectorId(id)))],
      onionLockMode: ['full', 'half', 'off'].includes(raw.onionLockMode)
        ? raw.onionLockMode
        : template.onionLockMode,
      isTwistAnchor: isAnchor,
      beatFocusNote: asText(raw.beatFocusNote, 120),
    };
  });
  if (beats.length > 0) beats[beats.length - 1].onionLockMode = 'off';
  return beats;
}

function isSandboxSkeleton(skeleton) {
  return skeleton.id === 'sk_sandbox' || skeleton.editable === true || skeleton.fixedBeats === '2-8';
}

function pickTwist(lexicon, { lifecycle = 'mid_ambush', arcIntensity = 'tension', allowSoloOnly = false, rng = Math.random } = {}) {
  const idx = getLexiconIndex(lexicon);
  const all = idx.twists.filter((twist) => twist && twist.id);
  if (all.length === 0) return null;
  // 纯独处故事链只能使用显式 allowSolo:true 的转折；没有就返回 null，绝不静默回退到非独处转折。
  const pool = allowSoloOnly ? all.filter((twist) => twist.allowSolo === true) : all;
  if (pool.length === 0) return null;
  let candidates = pool.filter((twist) => twist.lifecycle === lifecycle);
  if (candidates.length === 0) candidates = pool.filter((twist) => twist.lifecycle === 'mid_ambush');
  if (candidates.length === 0) return null;
  const arcRank = INTENSITY_RANK[arcIntensity] ?? 1;
  const near = candidates.filter((twist) => (INTENSITY_RANK[twist.intensity] ?? 1) <= arcRank);
  if (near.length > 0) candidates = near;
  const index = Math.max(0, Math.min(candidates.length - 1, Math.floor(Number(rng()) * candidates.length)));
  return candidates[index];
}

function attachTwist(arc, lexicon, setup, options) {
  if (setup.twistEnabled === false) return null;
  const idx = getLexiconIndex(lexicon);
  const last = Math.max(0, arc.beats.length - 1);
  const beats = arc.beats;
  const anchorIndex = beats.findIndex((beat) => beat.isTwistAnchor === true);
  const preferredLifecycle = LIFECYCLES.includes(setup.preferredTwistLifecycle)
    ? setup.preferredTwistLifecycle
    : 'mid_ambush';
  const allowSoloOnly = options.dailyIsPureSolo === true
    || (arc.selectedThemes.length > 0 && arc.selectedThemes.every((theme) => idx.moduleById.get(theme.id)?.soloOnly === true));
  const noteSoloDegradation = (reason, message) => {
    arc.twistDegradation = {
      code: 'solo_twist_unavailable',
      status: 'degraded',
      reason,
      message,
      allowSoloOnly: true,
      lifecycle: preferredLifecycle,
    };
  };
  if (allowSoloOnly) {
    const soloTwists = idx.twists.filter((twist) => twist && twist.id && twist.allowSolo === true);
    if (soloTwists.length === 0) {
      noteSoloDegradation(
        'no_allow_solo_twist',
        '纯独处故事链未挂暗牌：当前词库没有 allowSolo:true 的转折，已降级为无转折开局（不会回退非独处转折）。',
      );
      return null;
    }
  }

  let chosen = pickTwist(lexicon, {
    lifecycle: preferredLifecycle,
    arcIntensity: arc.intensityTier,
    allowSoloOnly,
    rng: options.rng,
  });
  if (!chosen) {
    if (allowSoloOnly) {
      noteSoloDegradation(
        'no_eligible_solo_twist',
        '纯独处故事链未挂暗牌：没有符合当前生命周期/烈度的 allowSolo:true 转折，已降级为无转折开局。',
      );
    }
    return null;
  }

  const targetForMid = anchorIndex >= 0 ? Math.min(anchorIndex, Math.max(0, last - 1)) : Math.max(0, last - 1);
  let target = targetForMid;
  if (chosen.lifecycle === 'finale_encore') {
    target = last;
  } else if (chosen.lifecycle === 'two_stage') {
    // 两段式必须在非末节揭晓（末节已进入无限余韵），且前节可埋线。
    target = anchorIndex >= 1 && anchorIndex < last ? anchorIndex : Math.min(Math.max(1, last - 1), last);
    if (target < 1 || target >= last) {
      // 2 节沙盒没有合法的两段式目标：回退中段同类暗牌。
      chosen = pickTwist(lexicon, {
        lifecycle: 'mid_ambush',
        arcIntensity: arc.intensityTier,
        allowSoloOnly,
        rng: options.rng,
      });
      if (!chosen) {
        if (allowSoloOnly) {
          noteSoloDegradation(
            'no_eligible_solo_twist',
            '纯独处故事链未挂暗牌：没有符合当前节拍数的 allowSolo:true 转折，已降级为无转折开局。',
          );
        }
        return null;
      }
      target = targetForMid;
    }
  }
  if (chosen.lifecycle === 'mid_ambush') {
    target = Math.min(target, Math.max(0, last - 1));
  }
  if (last === 0) target = 0;
  const seedStageIndex = chosen.lifecycle === 'two_stage' ? Math.max(0, target - 1) : 0;
  for (const beat of beats) {
    beat.isTwistAnchor = beat.beatIndex === target;
  }
  return {
    id: chosen.id,
    title: chosen.name || chosen.id,
    lifecycle: chosen.lifecycle,
    targetStageIndex: target,
    seedStageIndex,
    seedCue: chosen.lifecycle === 'two_stage' ? (chosen.seedCue || '') : '',
    revealCue: chosen.revealCue || '',
    seeded: false,
    triggered: false,
  };
}

/**
 * 对外的表单校验（不写状态）。返回第一个错误；所有字段可通过多次调用定位。
 */
export function validateArcSetup({ setup = {}, lexicon = null, globalSettings = {}, dailyIsPureSolo = false } = {}) {
  const idx = getLexiconIndex(lexicon);
  const errors = [];
  try {
    if (idx.modules.length === 0) throw new ArcSetupError('lexicon', '故事链词库尚未加载。');
    const gravity = asText(setup.arcGravity, 160);
    if (!gravity) throw new ArcSetupError('arcGravity', '请先填写本幕唯一主线。');
    normalizeThemes(setup.selectedThemes ?? setup.themes, lexicon);
    const skeleton = idx.skeletonById.get(setup.skeletonId);
    if (!skeleton) throw new ArcSetupError('skeletonId', '请选择一个结构骨架。');
    if (!isSandboxSkeleton(skeleton)) {
      const fixed = Number(skeleton.fixedBeats);
      if (Number.isFinite(fixed) && fixed > 0 && (skeleton.beats?.length || 0) !== fixed) {
        throw new ArcSetupError('skeletonId', '结构骨架数据不完整。');
      }
    }
    if (setup.endingTone && !idx.endingById.has(setup.endingTone)) {
      throw new ArcSetupError('endingTone', '尾声风味无效。');
    }
    if (setup.paceMode && !ARC_PACES.includes(setup.paceMode)) {
      throw new ArcSetupError('paceMode', '推演节奏无效。');
    }
    if (isSandboxSkeleton(skeleton)) {
      sandboxBeats(skeleton, setup);
    } else if (!Array.isArray(skeleton.beats) || skeleton.beats.length === 0) {
      throw new ArcSetupError('skeletonId', '结构骨架缺少节拍表。');
    }
    return { ok: true, errors: [] };
  } catch (err) {
    if (err instanceof ArcSetupError) {
      errors.push({ field: err.field, message: err.message });
      return { ok: false, errors, message: err.message };
    }
    throw err;
  }
}

/** 从蓝图生成仅用于表单预填的 setup（不启动）。 */
export function buildSetupFromBlueprint(blueprint, {
  paceMode = 'natural',
  remindInterval = ARC_REMIND_INTERVAL_DEFAULT,
  undercurrentMode = false,
} = {}) {
  if (!blueprint || typeof blueprint !== 'object') return null;
  const themes = (Array.isArray(blueprint.themes) ? blueprint.themes : []).map((theme) => ({
    id: theme.id,
    primary: theme.primary === true,
  }));
  return {
    arcGravity: '',
    selectedThemes: themes,
    skeletonId: blueprint.skeletonId,
    twistEnabled: true,
    endingTone: blueprint.defaultEndingTone || 'return_normal',
    paceMode: ARC_PACES.includes(paceMode) ? paceMode : 'natural',
    remindInterval: normalizeArcRemindInterval(remindInterval, ARC_REMIND_INTERVAL_DEFAULT),
    undercurrentMode: undercurrentMode === true,
    preferredTwistLifecycle: blueprint.recommendedTwistLifecycle || 'mid_ambush',
  };
}

/**
 * 同步开拍。成功时写入 chatState.activeArc 与 globalSettings.lastArcSetup。
 */
export function startArc({
  chatState,
  globalSettings = null,
  setup = {},
  lexicon = null,
  rng = Math.random,
  dailyIsPureSolo = false,
} = {}) {
  if (!chatState || typeof chatState !== 'object') throw new ArcSetupError('chatState', '缺少聊天状态。');
  const check = validateArcSetup({ setup, lexicon, globalSettings, dailyIsPureSolo });
  if (!check.ok) throw new ArcSetupError(check.errors[0]?.field || 'setup', check.errors[0]?.message || '起幕条件不完整。');
  const idx = getLexiconIndex(lexicon);
  const gravity = asText(setup.arcGravity, 160);
  const selectedThemes = normalizeThemes(setup.selectedThemes ?? setup.themes, lexicon);
  const skeleton = idx.skeletonById.get(setup.skeletonId);
  const beats = isSandboxSkeleton(skeleton)
    ? sandboxBeats(skeleton, setup)
    : fixedBeatsFromSkeleton(skeleton);
  if (beats.length < 2 || beats.length > 8) {
    throw new ArcSetupError('skeletonId', '结构骨架必须为 2–8 节。');
  }
  const endingToneRaw = setup.endingTone
    || skeleton.defaultEndingTone
    || 'return_normal';
  const endingTone = isAnyToneId(endingToneRaw) && idx.endingById.has(endingToneRaw)
    ? endingToneRaw
    : (idx.endingById.has('return_normal')
      ? 'return_normal'
      : (idx.endingTones[0]?.id || ARC_ENDINGS[0]));
  const paceMode = ARC_PACES.includes(setup.paceMode)
    ? setup.paceMode
    : (ARC_PACES.includes(globalSettings?.arcDefaultPace) ? globalSettings.arcDefaultPace : 'natural');
  const globalRemind = normalizeArcRemindInterval(
    globalSettings?.arcDefaultRemindInterval,
    ARC_REMIND_INTERVAL_DEFAULT,
  );
  const remindInterval = normalizeArcRemindInterval(setup.remindInterval, globalRemind);
  const undercurrentMode = setup.undercurrentMode === true;
  const priorAct = Number(chatState.lastConcludedArc?.actNumber);
  const actNumber = Number.isFinite(Number(setup.actNumber)) && Number(setup.actNumber) >= 1
    ? Math.min(99, Math.floor(Number(setup.actNumber)))
    : (Number.isFinite(priorAct) ? Math.max(1, Math.min(99, Math.floor(priorAct) + 1)) : 1);

  const arc = {
    arcVersion: 2,
    actNumber,
    paused: false,
    arcGravity: gravity,
    selectedThemes,
    skeletonId: skeleton.id,
    beats,
    stageIndex: 0,
    turnsInBeat: 0,
    totalTurnsSpent: 0,
    paceMode,
    remindInterval,
    nextRemindTurn: remindInterval > 0 ? remindInterval : null,
    undercurrentMode,
    foreshadowNotes: [],
    pivotArmed: false,
    manualRestOverride: null,
    endingTone,
    arcDomains: computeArcDomains(selectedThemes, lexicon),
    intensityTier: computeIntensityTier(selectedThemes, lexicon),
    starvation: Object.fromEntries(selectedThemes.map((theme) => [theme.id, 0])),
    twist: null,
    twistDegradation: null,
    recentVectorIds: [],
    usedVectorCycle: [],
    usedWordIds: [],
    pendingHand: null,
    lastFloorSnapshot: null,
  };
  arc.twist = attachTwist(arc, lexicon, setup, { dailyIsPureSolo, rng });
  chatState.activeArc = arc;
  chatState.lastConcludedArc = null;
  hydrateArcState(chatState, lexicon, { dailyIsPureSolo, rng });
  if (globalSettings && typeof globalSettings === 'object') {
    globalSettings.lastArcSetup = {
      themes: selectedThemes.map((theme) => ({ id: theme.id, primary: theme.primary })),
      skeletonId: skeleton.id,
      twistEnabled: setup.twistEnabled !== false,
      endingTone,
      paceMode,
      remindInterval,
      undercurrentMode,
    };
  }
  return arc;
}
