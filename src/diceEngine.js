import { reportError } from './core/diagnostics.js';
import { pickFurnacePair } from './scheduling.js';

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

function d100(rng = Math.random) {
  return Math.floor(rng() * 100) + 1;
}

export const DICE_TIER_COLORS = ['#d18888', '#d9843b', '#9aa0a6', '#76b5c5', '#7aa874', '#9a8fc4', '#d4a24c'];

// 兜底刻度：与 data/dice_and_presets.json 的 daily（万象通用·自适应）11 档保持一致。
const DEFAULT_TIERS = [
  { min: 1, max: 3, tier: 'catastrophe', label: '崩盘反噬', color: '#991b1b', cue: '目标全盘落空，并贴合当前场景量级引爆最棘手的失控、反噬或连锁麻烦，局面瞬间转入被动善后。' },
  { min: 4, max: 10, tier: 'backfire', label: '挫败付价', color: '#dc2626', cue: '尝试明确失败且产生实质损失（体力、时间、体面、筹码或处境恶化），局势滑向不利一侧。' },
  { min: 11, max: 20, tier: 'blocked', label: '受阻留患', color: '#ea580c', cue: '行动被阻力打断未能成事，还顺带暴露一处短板、破绽或牵制后续发展的棘手隐患。' },
  { min: 21, max: 32, tier: 'deflected', label: '偏轨插曲', color: '#d97706', cue: '未能按原意达成，但未酿成硬伤；结果阴差阳错偏折向意料之外的岔路、插曲或新线索。' },
  { min: 33, max: 45, tier: 'costly', label: '险成有价', color: '#ca8a04', cue: '勉强触及目标，但过程磕绊且必须咽下明确代价（额外消耗、妥协、尴尬或埋下后患）。' },
  { min: 46, max: 55, tier: 'stalemate', label: '胶着微澜', color: '#64748b', cue: '成败暂未落定、局面悬而未决，却在微妙停顿间浮现一处风向变化或细小线索，将转机推向下一拍。' },
  { min: 56, max: 68, tier: 'smooth', label: '顺遂落地', color: '#0d9488', cue: '过程稳妥合拍，干脆利落地达成核心预期，没有节外生枝，局面按意图稳步向前推进。' },
  { min: 69, max: 80, tier: 'advantage', label: '得手占优', color: '#16a34a', cue: '不仅顺利成事，还额外收获利好（抢占先机、省下消耗、拿到新线索或氛围明显转好）。' },
  { min: 81, max: 90, tier: 'breakthrough', label: '破局出彩', color: '#2563eb', cue: '结果远超常规预期，一举打破当下僵局、瓶颈或隔阂，带来肉眼可见的转折与强烈正反馈。' },
  { min: 91, max: 97, tier: 'masterstroke', label: '神来妙手', color: '#7c3aed', cue: '时机、分寸与运气精准咬合，以极小代价撬动远超预期的丰厚回报，顺势将主动权牢牢攥在手中。' },
  { min: 98, max: 100, tier: 'miracle', label: '天命奇迹', color: '#eab308', cue: '罕见的完美天胡，天时、运气与局势奇妙共振，促成远超想象的完美结果或足以铭记的高光名场面。' },
];

export function resolveActiveDialId(chatState, diceAndPresets) {
  if (chatState?.dialOverride && chatState.dialOverride !== 'auto' && diceAndPresets?.dials?.[chatState.dialOverride]) {
    return chatState.dialOverride;
  }
  const blocks = chatState?.blocks || {};
  if (blocks.nsfw_play && blocks.nsfw_play !== 'off' && blocks.nsfw_play !== 'blocked') {
    return 'nsfw_play';
  }
  if (blocks.edge_tease && blocks.edge_tease !== 'off' && blocks.edge_tease !== 'blocked') {
    return 'edge_tease';
  }
  const preset = diceAndPresets?.presets?.find((p) => p.id === chatState?.activePresetId);
  if (preset?.dial && diceAndPresets?.dials?.[preset.dial]) {
    return preset.dial;
  }
  if ((blocks.mystery_hook && blocks.mystery_hook !== 'off') || (blocks.dilemma_bargain && blocks.dilemma_bargain !== 'off') || (blocks.bond_depth && blocks.bond_depth !== 'off')) {
    // 旧版内置 drama 刻度已并入 daily；仅当用户保留自建 drama 刻度时才继续使用它。
    return diceAndPresets?.dials?.drama ? 'drama' : 'daily';
  }
  if (blocks.romance_sweet && blocks.romance_sweet !== 'off' && blocks.romance_sweet !== 'blocked') {
    return 'romance';
  }
  return 'daily';
}

export function resolveFurnaceTrackForDial(dialId) {
  if (dialId === 'edge_tease' || dialId === 'nsfw_play') return 'intimate';
  if (dialId === 'combat') return 'combat';
  if (dialId === 'romance' || dialId === 'drama') return 'dramatic';
  return 'general';
}

export function getDiceSettings(globalSettings) {
  const dice = globalSettings?.dice || {};
  return {
    visibilityMode: dice.visibilityMode === 'stealth' ? 'stealth' : 'visible',
    followFlavor: dice.followFlavor !== false,
    defaultScaleId: String(dice.defaultScaleId || ''),
  };
}

export function getCustomDiceScales(globalSettings) {
  const raw = globalSettings?.customDiceScales;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [id, scale] of Object.entries(raw)) {
    if (scale && typeof scale === 'object' && Array.isArray(scale.tiers) && scale.tiers.length >= 2) {
      out[id] = { ...scale, id, isCustom: true };
    }
  }
  return out;
}

export function listDiceScales(globalSettings, runtimeData) {
  const builtIn = runtimeData?.diceAndPresets?.dials || {};
  const custom = getCustomDiceScales(globalSettings);
  const merged = {};
  for (const [id, scale] of Object.entries(builtIn)) {
    merged[id] = { ...scale, id, ...(custom[id] ? { ...custom[id], isCustom: true } : {}) };
  }
  for (const [id, scale] of Object.entries(custom)) {
    if (!merged[id]) merged[id] = scale;
  }
  return Object.values(merged);
}

export function resolveDiceScaleId(chatState, runtimeData, globalSettings, overrideScaleId = null) {
  const scales = listDiceScales(globalSettings, runtimeData);
  const byId = Object.fromEntries(scales.map((scale) => [scale.id, scale]));
  if (overrideScaleId && byId[overrideScaleId]) return overrideScaleId;
  const settings = getDiceSettings(globalSettings);
  if (settings.followFlavor) {
    return resolveActiveDialId(chatState, { dials: byId, presets: runtimeData?.diceAndPresets?.presets || [] });
  }
  if (settings.defaultScaleId && byId[settings.defaultScaleId]) return settings.defaultScaleId;
  return resolveActiveDialId(chatState, { dials: byId, presets: runtimeData?.diceAndPresets?.presets || [] });
}

export function resolveDiceScale(chatState, runtimeData, globalSettings, overrideScaleId = null) {
  const scaleId = resolveDiceScaleId(chatState, runtimeData, globalSettings, overrideScaleId);
  const scales = listDiceScales(globalSettings, runtimeData);
  const scale = scales.find((item) => item.id === scaleId) || scales[0] || {
    id: 'daily', name: '轻日常', icon: '🍵', tiers: DEFAULT_TIERS,
  };
  return { scale, scaleId: scale.id || scaleId || 'daily' };
}

export function shortTierLabel(label) {
  const text = String(label || '').replace(/[\s（）()【】\[\]·、,，。:：]/g, '');
  return text.slice(0, 2) || '判定';
}

function tierDistance(roll, tier) {
  if (roll < tier.min) return tier.min - roll;
  if (roll > tier.max) return roll - tier.max;
  return 0;
}

/** 自定义刻度存在区间空洞时，取边界距离最近的档位，绝不硬编码某一档。 */
function nearestTier(tiers, roll) {
  if (!tiers.length) return null;
  return tiers.reduce((best, tier) => (tierDistance(roll, tier) < tierDistance(roll, best) ? tier : best));
}

function normalizeTiers(scale) {
  return (scale?.tiers || [])
    .filter((tier) => tier && Number.isFinite(Number(tier.min)) && Number.isFinite(Number(tier.max)))
    .map((tier) => ({ ...tier, min: clamp(Number(tier.min), 1, 100), max: clamp(Number(tier.max), 1, 100) }))
    .sort((a, b) => a.min - b.min || a.max - b.max);
}

/** 把一个已锁定的点数映射到某套刻度：区间命中优先，自定义刻度有空洞时取最近档。 */
export function resolveRollAgainstScale(roll, scale) {
  const n = Number(roll);
  if (!Number.isFinite(n)) return null;
  const tiers = normalizeTiers(scale);
  return tiers.find((t) => n >= t.min && n <= t.max) || nearestTier(tiers, n) || null;
}

/**
 * 「主动挂起」的骰点只锁定点数，档位名 / 色标 / Cue 一律按**当前激活刻度**实时解析，
 * 因此挂起后切换刻度盘会立即联动，绝不会残留旧刻度的文案。
 */
export function describeArmedRoll(staged, chatState, runtimeData, globalSettings) {
  if (!staged || typeof staged !== 'object') return null;
  const stealth = staged.visibility === 'stealth';
  const roll = Number.isFinite(Number(staged.roll)) ? Number(staged.roll) : null;
  const { scale, scaleId } = resolveDiceScale(chatState, runtimeData, globalSettings);
  const tier = roll != null ? resolveRollAgainstScale(roll, scale) : null;
  return {
    roll,
    stealth,
    rawRolls: Array.isArray(staged.rawRolls) ? [...staged.rawRolls] : (roll != null ? [roll] : []),
    mode: staged.mode || 'normal',
    modifier: Number(staged.modifier || 0),
    intent: String(staged.intent || ''),
    scaleId,
    scaleName: scale?.name || '万象通用·自适应',
    scaleIcon: scale?.icon || '🎲',
    tierId: tier?.tier || '',
    tierLabel: tier?.label || '',
    tierShort: tier ? shortTierLabel(tier.label) : '',
    tierColor: tier?.color || scale?.color || '#7aa874',
    directive: tier?.cue || '',
    manualStaged: staged.manualStaged === true,
    chatId: staged.chatId || '',
  };
}

export function rollWithScale(scale, rollSpec = {}, globalSettings = {}, rng = Math.random, runtimeData = null) {
  const mode = rollSpec?.mode || 'normal';
  const modifier = Number(rollSpec?.modifier || 0);
  const intent = String(rollSpec?.intent || '').trim();

  const r1 = d100(rng);
  const r2 = mode === 'adv' || mode === 'dis' ? d100(rng) : null;

  let baseRoll = r1;
  if (mode === 'adv') baseRoll = Math.max(r1, r2);
  else if (mode === 'dis') baseRoll = Math.min(r1, r2);

  const finalRoll = clamp(baseRoll + modifier, 1, 100);
  const tiers = normalizeTiers(scale);
  const matchedTier = tiers.find((t) => finalRoll >= t.min && finalRoll <= t.max) || nearestTier(tiers, finalRoll) || {
    min: 26, max: 55, tier: 'mixed', label: '平稳有微澜', cue: '结果大致顺利，唯独在细枝末节处留下一丝耐人寻味的小插曲。',
  };

  let anomaly = null;
  if (globalSettings?.diceDoubleAnomaly !== false && finalRoll % 11 === 0) {
    const trackName = resolveFurnaceTrackForDial(scale?.id);
    const track = runtimeData?.furnaceAndSlots?.furnace?.[trackName] || runtimeData?.furnaceAndSlots?.furnace?.general;
    if (track?.action?.length && track?.image?.length) {
      // 异组反差配对：同一语义组的两词绝不组合，避免同义堆叠。
      const pair = pickFurnacePair({
        action: track.action,
        image: track.image,
        actionGroups: track.actionGroups,
        imageGroups: track.imageGroups,
        rng,
      });
      if (pair) anomaly = `${pair.left}×${pair.right}`;
    }
  }

  return {
    roll: finalRoll,
    rawRolls: r2 !== null ? [r1, r2] : [r1],
    mode,
    modifier,
    intent,
    dialId: scale?.id || 'daily',
    dialName: scale?.name || '轻日常',
    dialIcon: scale?.icon || '🍵',
    tier: matchedTier.tier,
    tierLabel: matchedTier.label,
    tierShort: shortTierLabel(matchedTier.label),
    tierColor: matchedTier.color || scale?.color || '#7aa874',
    tierCue: matchedTier.cue,
    directive: matchedTier.cue,
    anomaly,
    anomalyText: anomaly || '',
  };
}

export function roll1d100(rollSpec, chatState, runtimeData, globalSettings, rng = Math.random) {
  const { scale, scaleId } = resolveDiceScale(chatState, runtimeData, globalSettings, rollSpec?.scaleId || null);
  const result = rollWithScale(scale, rollSpec, globalSettings, rng, runtimeData);
  result.dialId = scaleId;
  return result;
}

export function rollOnce(rollSpec, chatState, runtimeData, globalSettings, rng = Math.random) {
  return roll1d100(rollSpec, chatState, runtimeData, globalSettings, rng);
}

export function createStagedRoll(rollResult, overrides = {}) {
  const visibility = overrides.visibility === 'stealth' ? 'stealth' : 'visible';
  return {
    id: overrides.id || `dice_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`,
    roll: rollResult?.roll ?? null,
    rawRolls: Array.isArray(rollResult?.rawRolls) ? [...rollResult.rawRolls] : [],
    mode: rollResult?.mode || 'normal',
    modifier: Number(rollResult?.modifier || 0),
    intent: String(rollResult?.intent || ''),
    scaleId: rollResult?.dialId || 'daily',
    scaleName: rollResult?.dialName || '轻日常',
    scaleIcon: rollResult?.dialIcon || '🍵',
    tierId: rollResult?.tier || 'mixed',
    tierLabel: rollResult?.tierLabel || '平稳有微澜',
    tierShort: rollResult?.tierShort || shortTierLabel(rollResult?.tierLabel),
    tierColor: rollResult?.tierColor || '#7aa874',
    directive: rollResult?.directive || rollResult?.tierCue || '',
    anomalyText: rollResult?.anomalyText || rollResult?.anomaly || '',
    visibility,
    manualStaged: overrides.manualStaged === true,
    ...(overrides.chatId ? { chatId: String(overrides.chatId) } : {}),
    createdAt: Date.now(),
  };
}

/**
 * 把挂起骰转成注入用决策。
 * 传入 `{ chatState, runtimeData, globalSettings }` 时按最新激活刻度重新解析档位，
 * 否则退回挂起当时保存的字段（保证旧调用点行为不变）。
 */
export function stagedRollToDecision(staged, { chatState, runtimeData, globalSettings } = {}) {
  if (!staged) return null;
  const resolved = chatState
    ? (describeArmedRoll(staged, chatState, runtimeData, globalSettings) || staged)
    : staged;
  return {
    roll: resolved.roll,
    rawRolls: resolved.rawRolls,
    mode: resolved.mode,
    modifier: resolved.modifier,
    intent: resolved.intent,
    dialId: resolved.scaleId,
    dialName: resolved.scaleName,
    dialIcon: resolved.scaleIcon,
    tier: resolved.tierId,
    tierLabel: resolved.tierLabel,
    tierShort: resolved.tierShort,
    tierColor: resolved.tierColor,
    tierCue: resolved.directive,
    directive: resolved.directive,
    anomaly: staged.anomalyText || null,
    anomalyText: staged.anomalyText || '',
    visibility: resolved.visibility ?? staged.visibility,
  };
}

export function validateDiceScale(scale) {
  const messages = [];
  const tiers = Array.isArray(scale?.tiers) ? scale.tiers : [];
  if (tiers.length < 2) messages.push('至少需要 2 个档位');
  if (tiers.length > 12) messages.push('最多允许 12 个档位');
  for (const tier of tiers) {
    const min = Number(tier.min);
    const max = Number(tier.max);
    if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max > 100 || min > max) {
      messages.push(`档位「${tier.label || '未命名'}」的点数区间不合法`);
    }
  }
  const sorted = [...tiers].sort((a, b) => Number(a.min) - Number(b.min));
  let cursor = 1;
  for (const tier of sorted) {
    const min = Number(tier.min);
    const max = Number(tier.max);
    if (!Number.isFinite(min) || !Number.isFinite(max)) continue;
    if (min > cursor) messages.push(`警告：${cursor}~${min - 1} 未被任何档位覆盖`);
    else if (min < cursor) messages.push(`警告：${min}~${Math.min(cursor - 1, max)} 存在区间重叠`);
    cursor = Math.max(cursor, max + 1);
  }
  if (cursor <= 100) messages.push(`警告：${cursor}~100 未被任何档位覆盖`);
  return { ok: messages.length === 0, messages };
}

export function autoAlignDiceScale(scale) {
  const tiers = Array.isArray(scale?.tiers) && scale.tiers.length >= 2 ? scale.tiers.slice(0, 12) : DEFAULT_TIERS;
  const count = Math.max(2, Math.min(12, tiers.length));
  const base = Math.floor(100 / count);
  const remainder = 100 % count;
  let cursor = 1;
  return {
    ...scale,
    tiers: tiers.map((tier, idx) => {
      const size = base + (idx < remainder ? 1 : 0);
      const min = cursor;
      const max = cursor + size - 1;
      cursor = max + 1;
      return { ...tier, min, max };
    }),
  };
}

export function newCustomDiceScale(id, name = '自定义刻度') {
  return {
    id,
    name,
    icon: '🎲',
    isCustom: true,
    tiers: DEFAULT_TIERS.map((tier) => ({ ...tier })),
  };
}

export function cloneDiceScale(scale, id, name) {
  return {
    ...scale,
    id,
    name: name || `${scale?.name || '刻度'}副本`,
    isCustom: true,
    tiers: (scale?.tiers || DEFAULT_TIERS).map((tier) => ({ ...tier })),
  };
}

let diceRuntimeProvider = null;

export function registerDiceRuntimeProvider(provider) {
  diceRuntimeProvider = typeof provider === 'function' ? provider : null;
}

async function getDiceRuntimeData() {
  try {
    if (diceRuntimeProvider) return await diceRuntimeProvider();
  } catch (err) {
    reportError('diceEngine.getDiceRuntimeData', err);
  }
  return null;
}

/**
 * Swipe/重生成联动重抽：沿用原骰的优劣势/修正值/意图，重新掷一颗并解除 Swipe 锁。
 */
export function rerollDiceWithMeta(meta, chatState, runtimeData, globalSettings, rng = Math.random) {
  const spec = {
    mode: meta?.mode || 'normal',
    modifier: Number(meta?.modifier || 0),
    intent: meta?.intent || '',
    scaleId: meta?.scaleId || null,
  };
  const result = roll1d100(spec, chatState, runtimeData, globalSettings, rng);
  const visibility = getDiceSettings(globalSettings).visibilityMode;
  const staged = createStagedRoll(result, { visibility });
  if (chatState) {
    chatState.stagedRoll = staged;
    chatState.lastTurnLock = null;
  }
  return staged;
}

/**
 * 发后重roll：解除 Swipe 锁，重新掷一颗新点数进入 stagedRoll，点酒馆重生成即生效。
 */
export async function stageSwipeReroll({ chatState, globalSettings }) {
  const prev = chatState?.lastTurnLock?.decision?.diceDecision;
  if (!prev) return null;
  const runtimeData = await getDiceRuntimeData();
  const spec = {
    mode: prev.mode || 'normal',
    modifier: Number(prev.modifier || 0),
    intent: prev.intent || '',
    scaleId: prev.dialId || null,
  };
  const result = roll1d100(spec, chatState, runtimeData, globalSettings);
  const visibility = getDiceSettings(globalSettings).visibilityMode;
  const staged = createStagedRoll(result, { visibility });
  chatState.stagedRoll = staged;
  chatState.lastTurnLock = null;
  return staged;
}
