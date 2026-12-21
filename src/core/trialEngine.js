/**
 * 创意工坊「试演」纯函数后端。
 *
 * 输入一个已合并词库里的条目（日常六轨 / 故事链资产）与可选的试演情境，
 * 复用真实的决策结构与 `composeDirectorPrompt` 合成一条可复制的完整提示词。
 * 不写状态、不掷正式骰、不改故事链、不发请求。
 */
import { DAILY_TRACK_BY_KEY, DAILY_TRACK_KEYS } from '../constants.js';
import {
  buildCardDecision,
  buildContrastDecision,
  buildDailyBundle,
  buildDailyVectorDecision,
  buildFurnaceDecision,
  buildSlotDecision,
  buildSubtractionDecision,
  pickForeshadowBranch,
  toDailyBundleItem,
} from '../dailyDiversification.js';
import { pickFurnacePair } from '../scheduling.js';
import { composeDirectorPrompt, isDailyTrackEnabled } from '../promptComposer.js';
import { drawArcHand, isCardSubState, resolveArcSubState } from '../engines/arc/arcWeave.js';

const TRACKS = new Set(DAILY_TRACK_KEYS);
const FORESHADOW_MODES = new Map([
  ['plant', 'plant'], ['seed', 'plant'], ['bury', 'plant'], ['埋笔', 'plant'], ['埋设', 'plant'], ['试演埋笔', 'plant'],
  ['recover', 'recover'], ['harvest', 'recover'], ['reclaim', 'recover'], ['回收', 'recover'], ['试演回收', 'recover'],
]);
const STORY_KINDS = new Map([
  ['theme', 'theme'], ['module', 'theme'], ['题材', 'theme'],
  ['themecard', 'themeCard'], ['card', 'themeCard'], ['题材卡', 'themeCard'],
  ['vector', 'vector'], ['向量', 'vector'], ['dimension', 'vector'], ['镜头', 'vector'],
  ['skeleton', 'skeleton'], ['骨架', 'skeleton'], ['structure', 'skeleton'],
  ['blueprint', 'blueprint'], ['蓝图', 'blueprint'], ['archetype', 'blueprint'],
  ['twist', 'twist'], ['暗牌', 'twist'],
  ['endingtone', 'endingTone'], ['ending', 'endingTone'], ['尾声调', 'endingTone'],
  ['gravity', 'gravityReference'], ['gravityref', 'gravityReference'], ['gravityreference', 'gravityReference'], ['引力参照', 'gravityReference'],
]);

function text(value, max = 500) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);
}

function cleanQuestion(question) {
  return text(question, 600);
}

function withQuestion(composed, question) {
  const q = cleanQuestion(question);
  if (!q) return composed;
  return {
    ...composed,
    fullText: `${composed.fullText}\n\n【试演情境 / 当前想试的问题（仅本地试演附加，不进入正式注入）】\n${q}`,
  };
}

function moduleFor(merged, moduleId, fallbackDomainList) {
  const list = Array.isArray(merged?.modules) ? merged.modules : [];
  return list.find((m) => m.id === moduleId)
    || list.find((m) => Array.isArray(m.domains) && Array.isArray(fallbackDomainList)
      && m.domains.some((d) => fallbackDomainList.includes(d)))
    || list[0]
    || { id: moduleId || 'cm_trial', name: '试演模块', icon: '🧪', short: '试演', domains: fallbackDomainList || [] };
}

function fillSlotText(slot, runtimeData) {
  const banks = runtimeData?.furnaceAndSlots?.slotBanks || {};
  const template = String(slot?.template || slot?.sentence || '');
  return template.replace(/\{\{slot:([^}]+)\}\}/g, (_, bankName) => {
    const bank = banks[bankName];
    if (!Array.isArray(bank) || bank.length === 0) return `「${bankName}」`;
    return String(bank[0] || '');
  });
}

function dailyItemForTrack(track, item, runtimeData, chatState, foreshadowMode = 'plant') {
  const merged = runtimeData?.__workshopMergedDaily || null;
  const moduleId = item?.moduleId;
  if (track === 'cards') {
    const mod = moduleFor(merged, moduleId, item?.domains);
    const decision = buildCardDecision({
      mod,
      card: {
        ...item,
        id: item.id,
        title: item.title || item.name || '试演卡片',
        text: item.text || item.cue || '',
        level: item.level || 'L1',
        mood: item.mood || '',
        subtags: Array.isArray(item.subtags) ? item.subtags : [],
      },
      focus: { name: '试演' },
      lens: null,
    });
    return toDailyBundleItem('cards', decision);
  }
  if (track === 'slots') {
    const mod = moduleFor(merged, item?.moduleId, item?.domains);
    const filled = fillSlotText(item, runtimeData);
    return toDailyBundleItem('slots', buildSlotDecision({
      mod,
      slot: {
        id: item.id,
        title: `槽位·${item.name || item.id}`,
        text: filled,
        level: 'L1',
        domains: item.domains || [],
        allowSolo: item.allowSolo !== false,
      },
      focus: { name: '试演' },
    }));
  }
  if (track === 'furnace') {
    const mod = moduleFor(merged, item?.moduleId, item?.domains);
    const action = Array.isArray(item.action) ? item.action : [];
    const image = Array.isArray(item.image) ? item.image : [];
    const pair = pickFurnacePair({
      action,
      image,
      actionGroups: item.actionGroups || [],
      imageGroups: item.imageGroups || [],
    });
    if (!pair) return null;
    const sparks = {
      id: `furnace_${item.id || item.trackKey || 'trial'}`,
      trackKey: item.trackKey || 'general',
      title: `火花·${pair.left}×${pair.right}`,
      text: `以「${pair.left}」与「${pair.right}」为意象火花，自然长出贴合当前人设与场景的细节反应。`,
      level: 'L1',
    };
    return toDailyBundleItem('furnace', buildFurnaceDecision({ mod, sparks, focus: { name: '试演' } }));
  }
  if (track === 'contrast') {
    const recipe = {
      ...item,
      cue: item.cue || `让「${item.container || item.title || ''}」与「${item.payload || ''}」发生一次错频碰撞。`,
    };
    return toDailyBundleItem('contrast', buildContrastDecision(recipe, { name: '反差破功' }));
  }
  if (track === 'foreshadowing') {
    const seed = item || {};
    const mode = normalizeForeshadowMode(foreshadowMode);
    if (mode === 'recover') {
      const branch = pickForeshadowBranch(seed, chatState?.lastMood);
      const cueText = seed.branches?.[branch] || seed.stage2 || '';
      const decision = {
        triggered: true,
        kind: 'seed_branch',
        moduleId: 'world_alive',
        moduleName: '分支伏笔',
        moduleIcon: '🌱',
        cardId: seed.id || 'trial_seed',
        title: `伏笔回收·${seed.name || seed.id || '试演'}`,
        level: 'L2',
        focus: '旧线回流',
        cueText,
        foreshadow: { id: seed.id || 'trial_seed', branch, text: cueText },
      };
      return toDailyBundleItem('foreshadowing', decision);
    }
    const cueText = seed.stage1 || seed.stage2 || '';
    const delay = Math.max(1, Number(seed.maxDelay) || Number(seed.minDelay) || 1);
    const decision = {
      triggered: true,
      kind: 'seed_stage1',
      moduleId: 'world_alive',
        moduleName: '分支伏笔',
      moduleIcon: '🌱',
      cardId: seed.id || 'trial_seed',
      title: `轻埋伏笔·${seed.name || seed.id || '试演'}`,
      level: 'L1',
      focus: '生态埋线',
      cueText,
      foreshadow: { id: seed.id || 'trial_seed', branch: null, delay },
      foreshadowPlanted: { id: seed.id || 'trial_seed', turnsLeft: delay, plantedTurn: 0 },
    };
    return toDailyBundleItem('foreshadowing', decision);
  }
  if (track === 'negativeConstraints') {
    const decision = buildSubtractionDecision({
      id: item.id,
      label: item.label || item.title || '写法硬约束',
      constraintText: item.constraintText || item.text || '',
    });
    return toDailyBundleItem('negativeConstraints', decision);
  }
  if (track === 'vectors') {
    return toDailyBundleItem('vectors', buildDailyVectorDecision(item));
  }
  return null;
}

/** 伏笔试演模式归一：plant=轻埋（stage1/L1），recover=到期回收（分支/L2）。 */
export function normalizeForeshadowMode(mode) {
  const key = String(mode == null ? '' : mode).trim().toLowerCase();
  return FORESHADOW_MODES.get(key) || 'plant';
}

/**
 * 日常七轨试演。返回 { ok, prompt, summary, meta } 或 { ok:false, message }。
 */
export function runDailyTrial({
  track,
  item,
  question = '',
  foreshadowMode = 'plant',
  globalSettings = {},
  chatState = {},
  runtimeData = null,
} = {}) {
  const trackKey = String(track || '');
  if (!TRACKS.has(trackKey)) return { ok: false, message: '未知的日常轨道，无法试演。' };
  if (!item || typeof item !== 'object') return { ok: false, message: '请先选择一条要试演的条目。' };
  if (item._disabled === true) return { ok: false, message: '该条目已屏蔽或所在扩展包已停用，先启用后再试演。' };
  if (globalSettings?.enabled === false) return { ok: false, message: '总开关已关闭，试演不会合成任何提示词。' };
  if (chatState?.dailyEnabled === false) return { ok: false, message: '日常模块已关闭，试演不会合成任何提示词。' };
  if (!isDailyTrackEnabled(globalSettings, trackKey)) {
    const label = DAILY_TRACK_BY_KEY?.[trackKey]?.name || trackKey;
    return { ok: false, message: `「${label}」轨道已关闭，先启用后再试演。` };
  }
  const tracked = dailyItemForTrack(trackKey, item, runtimeData, chatState, foreshadowMode);
  if (!tracked) return { ok: false, message: '该条目缺少可合成提示词的内容。' };
  const singleDecision = buildDailyBundle([tracked]);
  const composed = composeDirectorPrompt({
    singleDecision,
    valveMode: 'open',
    allowPlayerImpersonation: globalSettings?.allowPlayerImpersonation === true,
    globalSettings: null,
    chatState: null,
    allowRulesOnly: true,
  });
  if (!composed.fullText) return { ok: false, message: '合成结果为空，请检查条目内容。' };
  const withQ = withQuestion(composed, question);
  return {
    ok: true,
    prompt: withQ.fullText,
    summary: composed.meta?.dailySummary || '',
    meta: {
      scope: 'daily',
      track: trackKey,
      foreshadowMode: trackKey === 'foreshadowing' ? normalizeForeshadowMode(foreshadowMode) : null,
      itemId: item.id || '',
      itemName: item.title || item.name || item.label || item.id || '',
      segmentCount: composed.segments.length,
      characters: withQ.fullText.length,
    },
  };
}

function allThemes(merged) {
  return Array.isArray(merged?.modules) ? merged.modules : [];
}

function themeOf(merged, id) {
  return allThemes(merged).find((m) => m.id === id) || null;
}

function firstThemeCard(theme, phase = null) {
  if (!theme?.phases) return null;
  const order = phase && theme.phases[phase]
    ? [phase, ...['P1', 'P2', 'P3', 'P4'].filter((p) => p !== phase)]
    : ['P1', 'P2', 'P3', 'P4'];
  for (const p of order) {
    const list = theme.phases[p];
    if (Array.isArray(list) && list.length > 0) return { ...list[0], phase: list[0].phase || p };
  }
  return null;
}

function firstTheme(merged) {
  return allThemes(merged)[0] || null;
}

function beatOf(list, index = 0) {
  return Array.isArray(list) && list.length > 0 ? list[Math.max(0, Math.min(list.length - 1, index))] : null;
}

function buildArcDecisionBase(kind, item, merged) {
  const theme = firstTheme(merged);
  const sample = firstThemeCard(theme);
  return {
    kind: 'arc',
    active: true,
    paused: false,
    actNumber: 1,
    beatIndex: 0,
    beatCount: 1,
    beatTitle: '试演节拍',
    phase: 'P2',
    subState: 'play_weave',
    isFinalStage: false,
    arcGravity: theme ? `${theme.name || theme.id}` : '试演题材',
    structuralTask: '',
    beatFocusNote: '',
    primaryCard: sample ? { text: sample.text, phase: sample.phase } : null,
    secondaryCard: null,
    vectorCard: null,
    twistAction: null,
    onionLockMode: 'full',
    undercurrentMode: false,
    foreshadowNotes: [],
    isPureSolo: false,
    endingTone: 'return_normal',
    endingToneName: '',
    endingToneIcon: '',
    endingToneCue: '',
    ballast: '',
    _trialAsset: kind,
  };
}

/**
 * 故事链资产试演。kind 支持 theme/themeCard/vector/skeleton/blueprint/twist/endingTone/gravityReference。
 * 复用同一份真实 `composeDirectorPrompt` 的故事链节奏段与守则段。
 */
export function runStoryTrial({
  kind,
  item,
  question = '',
  globalSettings = {},
  chatState = {},
  runtimeData = null,
} = {}) {
  const merged = runtimeData?.__workshopMergedStory || null;
  const rawKind = String(kind || '');
  const normalizedKind = STORY_KINDS.get(rawKind.toLowerCase()) || STORY_KINDS.get(rawKind) || null;
  if (!normalizedKind) return { ok: false, message: '未知的故事链资产类型，无法试演。' };
  if (!item || typeof item !== 'object') return { ok: false, message: '请先选择一项要试演的故事链资产。' };
  if (item._disabled === true) return { ok: false, message: '该资产已屏蔽或所在扩展包已停用，先启用后再试演。' };
  if (globalSettings?.enabled === false) return { ok: false, message: '总开关已关闭，试演不会合成任何提示词。' };
  if (globalSettings?.arcEnabled === false) return { ok: false, message: '故事链模块已关闭，试演不会合成任何提示词。' };
  if (chatState?.activeArc?.paused === true) return { ok: false, message: '故事链当前处于暂停状态，先恢复后再试演。' };

  const decision = buildArcDecisionBase(normalizedKind, item, merged);
  let summary = '';

  if (normalizedKind === 'theme') {
    const theme = item;
    const card = firstThemeCard(theme);
    decision.beatTitle = theme.name || theme.id;
    decision.arcGravity = theme.name || theme.id;
    decision.primaryCard = card ? { text: card.text, phase: card.phase } : null;
    decision.phase = card?.phase || 'P2';
    summary = `题材「${theme.name || theme.id}」`;
  } else if (normalizedKind === 'themeCard') {
    const owner = themeOf(merged, item.moduleId);
    decision.beatTitle = owner?.name || item.moduleId || '题材卡';
    decision.arcGravity = owner?.name || item.moduleId || '试演题材';
    decision.primaryCard = { text: item.text, phase: item.phase };
    decision.phase = ['P1', 'P2', 'P3', 'P4'].includes(item.phase) ? item.phase : 'P2';
    summary = `题材卡「${item.text || item.id}」`;
  } else if (normalizedKind === 'vector') {
    const dim = item;
    const vector = Array.isArray(dim.vectors) && dim.vectors.length > 0 ? dim.vectors[0] : null;
    decision.beatTitle = dim.name || dim.id || '镜头维度';
    decision.vectorCard = vector
      ? { dimId: dim.id, dimName: dim.name || dim.id, text: vector.text, id: vector.id }
      : null;
    decision.phase = Array.isArray(dim.phaseAffinity) && dim.phaseAffinity.includes('P2')
      ? 'P2'
      : (Array.isArray(dim.phaseAffinity) && dim.phaseAffinity[0]) || 'P2';
    summary = `镜头维度「${dim.name || dim.id}」`;
  } else if (normalizedKind === 'skeleton') {
    const skeleton = item;
    const beats = Array.isArray(skeleton.beats) ? skeleton.beats : [];
    const beat = beatOf(beats, 0);
    decision.beatTitle = beat?.title || skeleton.name || skeleton.id || '骨架';
    decision.structuralTask = beat?.structuralTask || '';
    decision.phase = beat?.phase || 'P2';
    decision.beatCount = Math.max(1, beats.length);
    decision.beatIndex = 0;
    decision.isFinalStage = beats.length <= 1;
    decision.onionLockMode = beat?.onionLockMode || 'full';
    summary = `骨架「${skeleton.name || skeleton.id}」`;
  } else if (normalizedKind === 'blueprint') {
    const blueprint = item;
    const skeletons = Array.isArray(merged?.skeletons) ? merged.skeletons : [];
    const skeleton = skeletons.find((s) => s.id === blueprint.skeletonId) || null;
    const beats = Array.isArray(skeleton?.beats) ? skeleton.beats : [];
    const beat = beatOf(beats, 0);
    const refs = Array.isArray(blueprint.themes) ? blueprint.themes : [];
    const primaryTheme = refs.map((r) => themeOf(merged, r.id)).find(Boolean) || firstTheme(merged);
    const theme = primaryTheme || null;
    const card = firstThemeCard(theme, beat?.phase || null);
    decision.beatTitle = (theme?.name || '试演题材');
    decision.arcGravity = theme?.name || theme?.id || '试演题材';
    decision.primaryCard = card ? { text: card.text, phase: card.phase } : null;
    decision.structuralTask = beat?.structuralTask || '';
    decision.phase = beat?.phase || 'P2';
    decision.beatCount = Math.max(1, beats.length);
    decision.onionLockMode = beat?.onionLockMode || 'full';
    summary = `蓝图「${blueprint.name || blueprint.id}」`;
  } else if (normalizedKind === 'twist') {
    const twist = item;
    const textOfTwist = twist.revealCue || twist.seedCue || '';
    decision.twistAction = { mode: 'reveal', text: textOfTwist, title: twist.name || '' };
    decision.beatTitle = twist.name || twist.id || '暗牌';
    summary = `暗牌「${twist.name || twist.id}」`;
  } else if (normalizedKind === 'endingTone') {
    const tone = item;
    decision.isFinalStage = true;
    decision.phase = 'P4';
    decision.endingTone = tone.id;
    decision.endingToneName = tone.name || tone.id;
    decision.endingToneIcon = tone.icon || '';
    decision.endingToneCue = tone.cue || '';
    decision.beatTitle = '尾声落定';
    decision.subState = 'finale_afterglow_card';
    summary = `尾声调「${tone.name || tone.id}」`;
  } else if (normalizedKind === 'gravityReference') {
    const ref = item;
    decision.arcGravity = ref.text || ref.name || ref.id || '引力参照';
    decision.beatTitle = ref.groupName || ref.name || '引力参照';
    summary = `引力参照「${ref.name || ref.id}」`;
  }

  const composed = composeDirectorPrompt({
    arcDecision: decision,
    globalSettings: null,
    chatState: null,
    allowPlayerImpersonation: globalSettings?.allowPlayerImpersonation === true,
  });
  if (!composed.fullText) return { ok: false, message: '合成结果为空，请检查资产内容。' };
  const withQ = withQuestion(composed, question);
  return {
    ok: true,
    prompt: withQ.fullText,
    summary,
    meta: {
      scope: 'storyArc',
      kind: normalizedKind,
      itemId: item.id || '',
      itemName: item.name || item.title || item.text || item.id || '',
      segmentCount: composed.segments.length,
      characters: withQ.fullText.length,
    },
  };
}

/** 供给 UI 的稳定类型归一（试演 / 挂起试演共用）。 */
export function normalizeStoryTrialKind(kind) {
  const rawKind = String(kind || '');
  return STORY_KINDS.get(rawKind.toLowerCase()) || STORY_KINDS.get(rawKind) || null;
}

/** 挂起试演统一使用对象型 canEnable，UI 可据此提供立即开启/恢复按钮。 */
function canEnableDaily(track, globalSettings, chatState) {
  if (globalSettings?.enabled === false) return { key: 'enabled' };
  if (chatState?.dailyEnabled === false) return { key: 'dailyEnabled' };
  if (track && !isDailyTrackEnabled(globalSettings, track)) return { key: 'dailyTrack', track };
  return null;
}

/**
 * 构建「挂起试演」的日常挂起槽载荷。
 * 纯函数：不写挂起槽、不丢次数、不触发 HTTP；由 lifecycle 校验在途并挂起。
 */
export function buildDailyTrialCue({
  track,
  item,
  foreshadowMode = 'plant',
  globalSettings = {},
  chatState = {},
  runtimeData = null,
} = {}) {
  const trackKey = String(track || '');
  if (!TRACKS.has(trackKey)) return { ok: false, message: '未知的日常轨道，无法挂起试演。' };
  if (!item || typeof item !== 'object') return { ok: false, message: '请先选择一条要试演的条目。' };
  if (item._disabled === true) return { ok: false, message: '该条目已屏蔽或所在扩展包已停用，先启用后再试演。' };
  const canEnable = canEnableDaily(trackKey, globalSettings, chatState);
  if (canEnable) {
    const message = canEnable.key === 'enabled'
      ? '总开关已关闭，无法挂起试演。'
      : canEnable.key === 'dailyEnabled'
        ? '日常模块已关闭，无法挂起试演。'
        : `「${DAILY_TRACK_BY_KEY?.[trackKey]?.name || trackKey}」轨道已关闭，无法挂起试演。`;
    return { ok: false, message, canEnable };
  }
  let tracked = null;
  let bundle = null;
  try {
    tracked = dailyItemForTrack(trackKey, item, runtimeData, chatState, foreshadowMode);
    bundle = tracked ? buildDailyBundle([tracked]) : null;
  } catch (err) {
    bundle = null;
  }
  if (!tracked || !bundle) return { ok: false, message: '该条目缺少可合成提示词的内容。' };
  const itemName = item.title || item.name || item.label || item.id || '';
  const cue = {
    cardId: bundle.cardId || tracked.id || '',
    title: bundle.title || '',
    moduleId: bundle.moduleId || '',
    moduleName: bundle.moduleName || '',
    moduleIcon: bundle.moduleIcon || '🃏',
    cue: bundle.cueText || '',
    cueText: bundle.cueText || '',
    items: Array.isArray(bundle.items) ? bundle.items : [],
    intensity: bundle.level || 'L1',
    mood: bundle.mood || '',
    lens: bundle.lens || null,
    templateText: trackKey === 'slots' ? (bundle.cueText || '') : '',
    mode: bundle.kind || 'card',
    motifs: Array.isArray(bundle.motifs) ? bundle.motifs : [],
    phase: bundle.phase || null,
    focus: bundle.focus || '',
    contrast: bundle.contrast || null,
    subtraction: bundle.subtraction || null,
    foreshadow: bundle.foreshadow || null,
    rolledAt: Date.now(),
    trial: true,
    trialMeta: { scope: 'daily', track: trackKey, itemId: item.id || item.trackKey || '' },
  };
  return {
    ok: true,
    scope: 'daily',
    track: trackKey,
    itemName,
    foreshadowMode: trackKey === 'foreshadowing' ? normalizeForeshadowMode(foreshadowMode) : null,
    cue,
    message: `已挂起：下一轮将优先试演「${itemName || trackKey}」`,
  };
}

/**
 * 构建「挂起试演」的故事链手牌。仅 themeCard / twist 可挂为手牌；
 * 其它资产用实时模拟预览即可。若当前处于静默子态，由 lifecycle 一并写 force_weave。
 */
export function buildStoryTrialHand({
  kind,
  item,
  globalSettings = {},
  chatState = {},
  runtimeData = null,
} = {}) {
  const normalizedKind = normalizeStoryTrialKind(kind);
  if (!normalizedKind) return { ok: false, message: '未知的故事链资产类型，无法挂起试演。' };
  if (!item || typeof item !== 'object') return { ok: false, message: '请先选择一项要试演的故事链资产。' };
  if (item._disabled === true) return { ok: false, message: '该资产已屏蔽或所在扩展包已停用，先启用后再试演。' };
  if (globalSettings?.enabled === false) {
    return { ok: false, message: '总开关已关闭，无法挂起试演。', canEnable: { key: 'enabled' } };
  }
  if (globalSettings?.arcEnabled === false) {
    return { ok: false, message: '故事链模块已关闭，无法挂起试演。', canEnable: { key: 'arcEnabled' } };
  }
  const arc = chatState?.activeArc;
  if (!arc) return { ok: false, message: '当前聊天还没有进行中的故事链，无法挂起手牌试演。', canEnable: { key: 'activeArc' } };
  if (arc.paused === true) return { ok: false, message: '故事链当前处于暂停状态，先恢复后再试演。', canEnable: { key: 'arcUnpaused' } };
  if (normalizedKind !== 'themeCard' && normalizedKind !== 'twist') {
    return {
      ok: false,
      message: '该故事链资产只支持「实时模拟预览」，不支持挂为手牌试演。',
    };
  }
  const merged = runtimeData?.__workshopMergedStory || null;
  if (!merged || !Array.isArray(merged.modules)) {
    return { ok: false, message: '故事链词库尚未加载，无法挂起手牌试演。' };
  }
  const prevSubState = resolveArcSubState(arc);
  const forceWeave = !isCardSubState(prevSubState);
  const targetSubState = forceWeave
    ? (prevSubState === 'finale_afterglow' ? 'finale_afterglow_card' : 'play_weave')
    : prevSubState;
  const itemName = item.name || item.title || item.id || '';
  let hand = null;
  if (normalizedKind === 'themeCard') {
    const owner = merged.modules.find((m) => m.id === item.moduleId);
    if (!owner) return { ok: false, message: '题材卡所属题材不在可用词库中，无法挂起试演。' };
    const cueText = text(item.text, 220);
    if (!cueText || !item.id) return { ok: false, message: '该题材卡缺少可试演内容。' };
    hand = {
      handId: `hand_trial_${item.id}`.slice(0, 64),
      subState: targetSubState,
      primaryCard: { id: item.id, moduleId: item.moduleId, text: cueText },
      secondaryCard: null,
      vectorCard: null,
      twistAction: null,
      locked: true,
    };
  } else {
    const twistText = text(item.revealCue || item.seedCue || item.text, 240);
    if (!twistText || !item.id) return { ok: false, message: '该暗牌缺少可试演内容。' };
    const baseArc = forceWeave ? { ...arc, manualRestOverride: 'force_weave' } : arc;
    const baseHand = arc.pendingHand && arc.pendingHand.subState === targetSubState
      ? arc.pendingHand
      : drawArcHand(baseArc, merged, { subState: targetSubState });
    if (!baseHand) return { ok: false, message: '当前题材与词库不足以生成暗牌试演所需的手牌。' };
    hand = {
      handId: `hand_trial_twist_${item.id}`.slice(0, 64),
      subState: targetSubState,
      primaryCard: { ...baseHand.primaryCard },
      secondaryCard: baseHand.secondaryCard ? { ...baseHand.secondaryCard } : null,
      vectorCard: baseHand.vectorCard ? { ...baseHand.vectorCard } : null,
      twistAction: { mode: 'reveal', id: item.id, title: item.name || item.id || '暗牌', text: twistText },
      locked: true,
    };
  }
  return {
    ok: true,
    scope: 'storyArc',
    kind: normalizedKind,
    itemName,
    hand,
    manualRestOverride: forceWeave ? 'force_weave' : null,
    message: normalizedKind === 'themeCard'
      ? `已挂起：下一轮将优先试演题材卡「${itemName || item.id}」`
      : `已挂起：下一轮将优先试演暗牌「${itemName || item.id}」`,
  };
}

/** 统一入口：供 lifecycle 与工作台调用。 */
export function runWorkshopTrial(payload = {}) {
  const scope = payload.scope === 'storyArc' || payload.scope === 'story' || payload.area === 'story'
    ? 'storyArc'
    : 'daily';
  if (scope === 'storyArc') {
    return runStoryTrial({
      kind: payload.kind || payload.assetKind || payload.type,
      item: payload.item,
      question: payload.question,
      globalSettings: payload.globalSettings,
      chatState: payload.chatState,
      runtimeData: payload.runtimeData,
    });
  }
  return runDailyTrial({
    track: payload.track || payload.kind,
    item: payload.item,
    foreshadowMode: payload.foreshadowMode || payload.foreshadow || payload.mode,
    question: payload.question,
    globalSettings: payload.globalSettings,
    chatState: payload.chatState,
    runtimeData: payload.runtimeData,
  });
}
