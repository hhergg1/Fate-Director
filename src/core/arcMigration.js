/**
 * 故事链 v2.0 纯机械归档迁移（无 IO、无词库依赖）。
 *
 * 旧 v7/v5 链以 `nodes[]` 表示节拍；v2.0 使用 10 套纯结构骨架 + `beats[]`。
 * 这里只做结构映射与尽力保留玩家的进度 / 主轴 / 题材 / 暗牌；
 * 依赖词库的派生字段（arcDomains / intensityTier）与手牌由运行时 hydrate 补全。
 */

const OLD_SKELETON_TO_NEW = Object.freeze({
  sk_classic_date: 'sk_slow_tide_4',
  sk_misunderstanding_sweet: 'sk_classic_4',
  sk_hero_journey: 'sk_classic_4',
  sk_tournament: 'sk_trial_error_5',
  sk_training: 'sk_trial_error_5',
  sk_ensemble_festival: 'sk_classic_4',
  sk_kisho: 'sk_classic_4',
  sk_romance_slow: 'sk_slow_tide_4',
  sk_edge_tension: 'sk_confined_4',
  sk_nsfw_wave: 'sk_slow_tide_4',
  sk_bottle: 'sk_confined_4',
  sk_mirror: 'sk_rashomon_5',
  sk_farce: 'sk_double_peak_5',
  sk_heist: 'sk_countdown_5',
  sk_combat_mind: 'sk_trial_error_5',
  sk_mystery_onion: 'sk_onion_5',
  sk_rashomon: 'sk_rashomon_5',
  sk_chekhov: 'sk_chekhov_5',
  sk_ticking: 'sk_countdown_5',
  sk_boiling: 'sk_onion_5',
  sk_dark_web: 'sk_confined_4',
  sk_roadtrip: 'sk_classic_4',
  sk_encore: 'sk_double_peak_5',
  sk_surreal: 'sk_slow_tide_4',
  sk_forced_coop: 'sk_double_peak_5',
  sk_parallel_converge: 'sk_rashomon_5',
  sk_domino_kindness: 'sk_chekhov_5',
  sk_micro_loop: 'sk_trial_error_5',
});

const SKELETON_DEFAULT_TONE = Object.freeze({
  sk_classic_4: 'return_normal',
  sk_slow_tide_4: 'return_normal',
  sk_confined_4: 'aftershock',
  sk_onion_5: 'open_hook',
  sk_double_peak_5: 'with_cost',
  sk_countdown_5: 'with_cost',
  sk_chekhov_5: 'return_normal',
  sk_rashomon_5: 'aftershock',
  sk_trial_error_5: 'return_normal',
});

const OLD_TWIST_TO_NEW = Object.freeze({
  tw_third_party: 'tw_01',
  tw_venue_shift: 'tw_02',
  tw_ticking_clock: 'tw_03',
  tw_comedy_relief: 'tw_04',
  tw_hidden_romance: 'tw_05',
  tw_false_clue: 'tw_06',
  tw_role_swap: 'tw_07',
  tw_cost_trade: 'tw_08',
  tw_secret_witness: 'tw_09',
  tw_open_hook: 'tw_10',
});

const TWIST_LIFECYCLE = Object.freeze({
  tw_01: 'mid_ambush', tw_02: 'mid_ambush', tw_03: 'mid_ambush', tw_04: 'mid_ambush',
  tw_05: 'mid_ambush', tw_06: 'two_stage', tw_07: 'mid_ambush', tw_08: 'finale_encore',
  tw_09: 'two_stage', tw_10: 'finale_encore', tw_11: 'mid_ambush', tw_12: 'two_stage',
  tw_13: 'mid_ambush', tw_14: 'two_stage', tw_15: 'mid_ambush', tw_16: 'finale_encore',
});

const DOMAIN_FALLBACK_THEME = Object.freeze({
  life: 'M01', romance: 'M10', social: 'M08', world: 'M21',
});

const PHASE_AFFINITY = Object.freeze({
  P1: ['V01', 'V08', 'V09', 'V13'],
  P2: ['V02', 'V04', 'V05', 'V06'],
  P3: ['V01', 'V07', 'V11', 'V14'],
  P4: ['V03', 'V08', 'V09', 'V12'],
});

const PHASE_TASK = Object.freeze({
  P1: '把唯一主线自然带入当下场景，确立初始处境与首个待解变量',
  P2: '围绕主线推进互动与摩擦，放大信息差或情绪张力',
  P3: '回收前面积攒的矛盾或线索，推动一次不可逆的转折或表态',
  P4: '解除悬念锁，收束主线并留下清晰可感的人物微变或新常态',
});

const PHASE_TITLE = Object.freeze({ P1: '起势', P2: '展开', P3: '拐点', P4: '余韵' });

const normalizeText = (value, max = 160) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const asArray = (value) => (Array.isArray(value) ? value : []);
const asRecord = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const clampInt = (value, min, max, fallback) => {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};

function phaseAt(index, count) {
  if (count <= 1) return 'P1';
  if (index === 0) return 'P1';
  if (index === count - 1) return 'P4';
  const t = index / (count - 1);
  if (t < 0.28) return 'P1';
  if (t < 0.62) return 'P2';
  if (t < 0.86) return 'P3';
  return 'P4';
}

function buildLegacyBeats(nodes) {
  const count = nodes.length;
  return nodes.map((node, index) => {
    const phase = phaseAt(index, count);
    return {
      beatIndex: index,
      title: normalizeText(node?.stage, 40) || PHASE_TITLE[phase],
      phase,
      structuralTask: normalizeText(node?.situationGoal, 160) || PHASE_TASK[phase],
      vectorAffinity: [...PHASE_AFFINITY[phase]],
      onionLockMode: index === count - 1 ? 'off' : 'full',
      isTwistAnchor: false,
      beatFocusNote: '',
    };
  });
}

function buildLegacyThemes(arc) {
  const picked = [];
  const add = (id, primary) => {
    if (typeof id !== 'string' || !/^M\d{2}$/.test(id)) return;
    if (picked.some((item) => item.id === id)) {
      if (primary) {
        const item = picked.find((x) => x.id === id);
        if (item && picked.filter((x) => x.primary).length < 2) item.primary = true;
      }
      return;
    }
    if (picked.length >= 5) return;
    picked.push({ id, primary: Boolean(primary) });
  };
  const explicitPrimary = asArray(arc.primaryModuleIds).filter((id) => typeof id === 'string').slice(0, 2);
  for (const id of explicitPrimary) add(id, true);
  if (explicitPrimary.length === 0) {
    if (typeof arc.mainModule === 'string' && arc.mainModule) add(arc.mainModule, true);
  }
  if (typeof arc.spiceModule === 'string' && arc.spiceModule) add(arc.spiceModule, false);
  if (picked.length === 0) {
    const domains = asArray(arc.arcDomains).filter((d) => typeof d === 'string');
    const fallback = domains.map((d) => DOMAIN_FALLBACK_THEME[d]).find(Boolean) || 'M01';
    add(fallback, true);
  }
  if (!picked.some((item) => item.primary)) picked[0].primary = true;
  return picked;
}

function migrateLegacyTwist(arc, beats) {
  const old = arc.twistModifier;
  if (!old || typeof old !== 'object') {
    const oldTwist = arc.twist;
    if (oldTwist && typeof oldTwist === 'object' && /^tw_\d{2}$/.test(String(oldTwist.id || ''))) {
      return oldTwist;
    }
    return null;
  }
  const mappedId = OLD_TWIST_TO_NEW[String(old.id || '')] || null;
  if (!mappedId) return null;
  const lifecycle = TWIST_LIFECYCLE[mappedId] || 'mid_ambush';
  const last = Math.max(0, beats.length - 1);
  let target = lifecycle === 'finale_encore' ? last : Math.max(0, last - 1);
  // 旧档若标了受影响节拍，尽量映射到最接近的中间节。
  const oldBeats = asArray(old.beats).map(Number).filter(Number.isFinite);
  if (lifecycle !== 'finale_encore' && oldBeats.length > 0 && beats.length > 2) {
    const anchor = Math.max(0, Math.min(last - 1, oldBeats[0] - 1));
    if (anchor > 0) target = anchor;
  }
  if (lifecycle === 'two_stage' && target < 1) target = Math.min(last, 1);
  if (lifecycle === 'two_stage' && target <= 0) {
    return {
      id: mappedId,
      title: normalizeText(old.name, 40),
      lifecycle: 'mid_ambush',
      targetStageIndex: Math.max(0, Math.min(last - 1, 0)),
      seedStageIndex: 0,
      seedCue: '',
      revealCue: normalizeText(old.directive, 220),
      seeded: false,
      triggered: false,
    };
  }
  return {
    id: mappedId,
    title: normalizeText(old.name, 40),
    lifecycle,
    targetStageIndex: target,
    seedStageIndex: lifecycle === 'two_stage' ? Math.max(0, target - 1) : 0,
    seedCue: lifecycle === 'two_stage' ? normalizeText(old.directive, 220) : '',
    revealCue: normalizeText(old.directive, 220) || '沿用原有突变方向。',
    seeded: false,
    triggered: false,
  };
}

function migrateSkeletonId(arc, beatCount) {
  const oldId = typeof arc.skeletonId === 'string' ? arc.skeletonId : '';
  const mapped = OLD_SKELETON_TO_NEW[oldId];
  if (oldId && oldId.startsWith('sk_')) {
    const candidate = mapped || oldId;
    const expect = /_5$/.test(candidate) ? 5 : 4;
    if (candidate === 'sk_sandbox' || beatCount === expect) return candidate;
  }
  if (beatCount <= 4) return 'sk_classic_4';
  return 'sk_onion_5';
}

function seededStarvation(themes) {
  const out = {};
  for (const item of themes) out[item.id] = 0;
  return out;
}

/**
 * 把旧版 activeArc（nodes[]）转换成 v2.0 结构。
 * 非旧结构时返回 null（交给正常规范化流程）。
 *
 * @param {object} raw
 * @returns {object|null}
 */
export function migrateLegacyArc(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (Array.isArray(raw.beats) && Array.isArray(raw.selectedThemes)) return null;
  const nodes = asArray(raw.nodes).filter((node) => node && typeof node === 'object');
  if (nodes.length === 0) return null;

  const beats = buildLegacyBeats(nodes);
  const themes = buildLegacyThemes(raw);
  const skeletonId = migrateSkeletonId(raw, beats.length);
  const twist = migrateLegacyTwist(raw, beats);
  if (twist && Number.isInteger(twist.targetStageIndex)) {
    for (const beat of beats) beat.isTwistAnchor = beat.beatIndex === twist.targetStageIndex;
  }
  const stageIndex = clampInt(raw.currentNodeIndex, 0, Math.max(0, beats.length - 1), 0);
  const turnsInBeat = Math.max(0, Number(raw.nodes?.[stageIndex]?.turnsSpent ?? raw.nodes?.[0]?.turnsSpent) || 0);

  return {
    arcVersion: 2,
    actNumber: clampInt(raw.actIndex, 1, 99, 1),
    paused: raw.paused === true,
    arcGravity: normalizeText(raw.arcGravity || raw.themePrompt, 120),
    selectedThemes: themes,
    skeletonId,
    beats,
    stageIndex,
    turnsInBeat,
    totalTurnsSpent: Math.max(0, Number(raw.totalTurnsSpent) || 0),
    paceMode: raw.paceMode === 'compact' ? 'compact' : 'natural',
    pivotArmed: false,
    manualRestOverride: null,
    endingTone: SKELETON_DEFAULT_TONE[skeletonId] || 'return_normal',
    arcDomains: [...new Set(asArray(raw.arcDomains).filter((d) => ['life', 'romance', 'social', 'world'].includes(d)))],
    intensityTier: ['light', 'tension', 'intense'].includes(raw.intensityTier) ? raw.intensityTier : 'tension',
    starvation: seededStarvation(themes),
    twist,
    recentVectorIds: asArray(raw.recentVectorIds).filter((id) => /^V\d{2}$/.test(String(id))).slice(-3),
    usedVectorCycle: asArray(raw.usedVectorCycle).filter((id) => /^V\d{2}$/.test(String(id))).slice(-14),
    usedWordIds: asArray(raw.usedWordIds).filter((id) => typeof id === 'string' && id).slice(-24),
    pendingHand: null,
    lastFloorSnapshot: null,
  };
}

export const LEGACY_ARC_MIGRATION_MAPS = Object.freeze({
  OLD_SKELETON_TO_NEW,
  SKELETON_DEFAULT_TONE,
  OLD_TWIST_TO_NEW,
  TWIST_LIFECYCLE,
});
