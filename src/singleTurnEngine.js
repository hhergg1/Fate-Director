import { MAX_ACTIVE_SEEDS, MODULE_ORDER } from './constants.js';
import { checkItemEligibility } from './contextProbe.js';
import { getDecisionConfig, isDecisionAvailable, scoreCandidates } from './decisionGateway.js';
import {
  RECENT_CARD_WINDOW,
  computeCardWeight,
  isPhaseAllowed,
  phaseGate,
  pickFurnacePair,
  pickLens,
  stratifiedDecisionSample,
} from './scheduling.js';

function pickWeighted(items, weightFn, rng = Math.random) {
  if (!items.length) return null;
  let total = 0;
  const weights = items.map((it) => {
    const w = Math.max(0, Number(weightFn(it)) || 0);
    total += w;
    return w;
  });
  if (total <= 0) {
    return items[Math.floor(rng() * items.length)];
  }
  let r = rng() * total;
  for (let i = 0; i < items.length; i++) {
    r -= weights[i];
    if (r <= 0) return items[i];
  }
  return items[items.length - 1];
}

// 场景路由：独处时把镜头交给 solo_ambient 并压掉需要在场者的模块；
// 其余情况不额外干预（stranger_clash 的门控本身交给 contextReq 处理）。
function moduleRoutingMultiplier(mod, probe) {
  const solo = probe?.soloScene === true;
  let mult = 1;
  if (mod.id === 'solo_ambient') mult *= solo ? 3 : 1;
  if (solo && ['ensemble_banter', 'jealousy_arena', 'stranger_clash'].includes(mod.id)) mult *= 0.2;
  return mult;
}

function getEffectiveModuleWeights(chatState, globalSettings, runtimeData, probe) {
  const blocks = chatState?.blocks || {};
  const modules = runtimeData?.singleTurnPool?.modules || [];
  const explicitActive = [];

  for (const mod of modules) {
    const st = blocks[mod.id] || 'off';
    if (st === 'x1' || st === 'x2') {
      if (!checkItemEligibility(mod, probe, globalSettings)) continue;
      explicitActive.push({ mod, weight: (st === 'x2' ? 2 : 1) * moduleRoutingMultiplier(mod, probe) });
    }
  }

  if (explicitActive.length > 0) {
    return explicitActive;
  }

  const safePool = new Set(
    Array.isArray(globalSettings?.safeRandomPool) && globalSettings.safeRandomPool.length > 0
      ? globalSettings.safeRandomPool
      : MODULE_ORDER.filter((m) => m.safeRandom).map((m) => m.id)
  );

  const fallback = [];
  for (const mod of modules) {
    const st = blocks[mod.id] || 'off';
    if (st === 'blocked') continue;
    if (!safePool.has(mod.id)) continue;
    if (!checkItemEligibility(mod, probe, globalSettings)) continue;
    fallback.push({ mod, weight: moduleRoutingMultiplier(mod, probe) });
  }
  return fallback;
}

// 「收尾 / 高潮」字面信号：仅在正文已经明显走向收束时，才允许阶段机解锁终局阶段。
const CLOSING_SIGNAL_RE = /(收尾|结束|高潮|最后|战后|善后|余韵|释放|落幕|告别|收场|不行了|要到了|瘫软|平复)/;

function detectContextSignal(probe) {
  return { closing: CLOSING_SIGNAL_RE.test(String(probe?.lastUserText || '')) };
}

/**
 * 把聊天存档里的调度状态整理成纯函数参数：历史倒序提取最近抽过的卡与模块，
 * 老存档缺字段时全部退化为「无衰减」，绝不因为读不到历史而改变正常随机。
 */
function buildSchedulingContext(chatState) {
  const history = Array.isArray(chatState?.history) ? chatState.history : [];
  const recentIds = [];
  const historyModuleIds = [];
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const entry = history[i];
    if (!entry || typeof entry !== 'object') continue;
    if (entry.cardId && recentIds.length < RECENT_CARD_WINDOW) recentIds.push(entry.cardId);
    // 楼层快照里模块 id 存在 `deck` 字段（历史兼容），自定义写入也可能叫 moduleId。
    const moduleId = entry.moduleId || entry.deck;
    if (moduleId) historyModuleIds.push(moduleId);
  }
  const presetId = String(chatState?.activePresetId || '');
  return {
    recentIds,
    historyModuleIds,
    motifCooldowns: chatState?.motifCooldowns || {},
    lastMood: chatState?.lastMood || null,
    consecutiveFlatTurns: Number(chatState?.consecutiveFlatTurns) || 0,
    postHighCooldown: Number(chatState?.postHighCooldown) || 0,
    // 只有明确选了「专门风味」预设时才让用户意图压过氛围惯性（daily / 全随机属于中性默认）。
    presetLocked: Boolean(presetId) && presetId !== 'daily' && presetId !== 'random_all',
    phaseCursors: chatState?.phaseCursors || {},
  };
}

function resolveLens(moduleId, runtimeData, rng) {
  const lens = pickLens({
    moduleId,
    lensPool: runtimeData?.singleTurnPool?.gravityDimensions || [],
    rng,
  });
  return lens ? { id: lens.id, name: lens.name, guide: lens.guide } : null;
}

function drawFromShuffleBag(mod, chatState, globalSettings, probe, forceL1Only, excludeSet, rng = Math.random, sched = null, gate = null) {
  const globalBlocked = new Set(globalSettings?.blockedCardsGlobal || []);
  const chatBlocked = new Set(chatState?.blockedCardsChat || []);
  const likedMap = chatState?.likedCards || {};
  const drawnSet = new Set(chatState?.shuffleBags?.[mod.id] || []);

  const isCardAllowed = (card) => {
    if (globalBlocked.has(card.id) || chatBlocked.has(card.id)) return false;
    if (forceL1Only && card.level !== 'L1') return false;
    if (!isPhaseAllowed(card, gate)) return false;
    return checkItemEligibility(card, probe, globalSettings);
  };

  let candidates = mod.cards.filter((c) => isCardAllowed(c) && !drawnSet.has(c.id) && !excludeSet?.has(c.id));
  let bagReset = false;

  if (candidates.length === 0) {
    candidates = mod.cards.filter((c) => isCardAllowed(c) && !drawnSet.has(c.id));
  }

  if (candidates.length === 0) {
    bagReset = true;
    candidates = mod.cards.filter((c) => isCardAllowed(c) && !excludeSet?.has(c.id));
    if (candidates.length === 0) {
      candidates = mod.cards.filter(isCardAllowed);
    }
    if (candidates.length === 0) return null;
  }

  const chosen = pickWeighted(
    candidates,
    (c) => computeCardWeight({
      base: likedMap[c.id] ? Number(likedMap[c.id]) : 1,
      card: c,
      ...(sched || {}),
    }),
    rng
  );
  return { card: chosen, bagReset };
}

function pickGravityFocus(runtimeData, probe, rng = Math.random) {
  const dims = (runtimeData?.singleTurnPool?.gravityDimensions || []).filter(
    (d) => typeof d.minTurn !== 'number' || probe.turnCount >= d.minTurn
  );
  return pickWeighted(dims, (d) => d.weight, rng);
}

function fillSlotTemplate(mod, runtimeData, rng = Math.random) {
  const templates = runtimeData?.furnaceAndSlots?.slotTemplates || [];
  const banks = runtimeData?.furnaceAndSlots?.slotBanks || {};
  if (!templates.length) return null;

  let tierMatch = 'general';
  if (mod.id === 'edge_tease') tierMatch = 'edge_tease';
  else if (mod.id === 'nsfw_play') tierMatch = 'nsfw_play';
  else if (['romance_sweet', 'bond_depth', 'caretaking_vuln'].includes(mod.id)) tierMatch = 'dramatic';

  let pool = templates.filter((t) => t.tier === tierMatch);
  if (pool.length === 0) pool = templates.filter((t) => t.tier === 'general');
  if (pool.length === 0) pool = templates;

  const tpl = pool[Math.floor(rng() * pool.length)];
  const filled = tpl.template.replace(/\{\{slot:([^}]+)\}\}/g, (_, bankName) => {
    const bank = banks[bankName];
    if (!Array.isArray(bank) || bank.length === 0) return bankName;
    return bank[Math.floor(rng() * bank.length)];
  });

  return {
    id: tpl.id,
    title: `槽位·${tpl.name}`,
    text: filled,
    level: 'L1',
  };
}

function drawFurnaceSparks(mod, runtimeData, rng = Math.random) {
  const furnace = runtimeData?.furnaceAndSlots?.furnace;
  if (!furnace) return null;

  let trackKey = 'general';
  if (mod.id === 'edge_tease' || mod.id === 'nsfw_play') trackKey = 'intimate';
  else if (mod.id === 'combat_tactic') trackKey = 'combat';
  else if (['mystery_hook', 'dilemma_bargain', 'bond_depth'].includes(mod.id)) trackKey = 'dramatic';

  const track = furnace[trackKey] || furnace.general;
  if (!track?.action?.length || !track?.image?.length) return null;

  // 双词熔炉强制异组反差：彻底消灭「喘息 × 呼吸」这类同义废组合。
  const pair = pickFurnacePair({
    action: track.action,
    image: track.image,
    actionGroups: track.actionGroups,
    imageGroups: track.imageGroups,
    rng,
  });
  if (!pair) return null;
  const a1 = pair.left;
  const i1 = pair.right;
  let a2 = track.action[Math.floor(rng() * track.action.length)];
  if (a2 === a1 && track.action.length > 1) {
    a2 = track.action[(track.action.indexOf(a1) + 1) % track.action.length];
  }

  return {
    id: `furnace_${trackKey}`,
    title: `火花·${a1}×${i1}`,
    text: `以「${a1}」与「${i1}」为意象火花（辅以「${a2}」的微偏折），自然长出贴合当前人设与场景的细节反应。`,
    level: 'L1',
  };
}

/**
 * 纯无状态预抽：复用完整调度权重（阶段游标 / 三层母题衰减 / 氛围惯性 / 独处路由 / 副透镜）
 * 抽一张「下轮日常卡」，**绝不写任何状态**（不推进游标、不写冷却、不碰 lastTurnReport / history）。
 * 传入 excludeCardId 可保证连续重抽每次必换新卡。
 */
export function previewNextDailyCue(chatState, globalSettings, runtimeData, options = {}) {
  const rng = options.rng || Math.random;
  const probe = options.probe || {
    turnCount: Array.isArray(chatState?.history) ? chatState.history.length : 0,
    isGroup: false,
    npcCount: null,
    affinityTier: null,
    lastUserIndex: -1,
    lastUserText: '',
    lastUserHash: '',
  };
  const decision = planSingleTurn(chatState, globalSettings, runtimeData, probe, {
    rng,
    forceTrigger: true,
    noSeeds: true,
    dailyFull: true,
    arcActive: Boolean(options.arcActive),
    excludeCardIds: options.excludeCardId ? [options.excludeCardId] : null,
  });
  if (!decision?.triggered) return null;
  return {
    cardId: decision.cardId || '',
    title: decision.title || '',
    moduleId: decision.moduleId || '',
    moduleName: decision.moduleName || '',
    moduleIcon: decision.moduleIcon || '🃏',
    cue: decision.cueText || '',
    intensity: decision.level || 'L1',
    mood: decision.mood || '',
    lens: decision.lens || null,
    templateText: decision.kind === 'slot' ? (decision.cueText || '') : '',
    mode: decision.kind || 'card',
    motifs: Array.isArray(decision.motifs) ? decision.motifs : [],
    phase: decision.phase || null,
    focus: decision.focus || '',
    rolledAt: Date.now(),
  };
}

export function planSingleTurn(chatState, globalSettings, runtimeData, probe, options = {}) {
  const rng = options.rng || Math.random;
  const arcActive = Boolean(options.arcActive);
  const forceTrigger = Boolean(options.forceTrigger);
  const excludeSet = options.excludeCardIds ? new Set(options.excludeCardIds) : null;
  // coexist_full：故事链激活时日常不降频、不锁 L1、不禁用伏笔种植。
  const arcSqueeze = arcActive && options.dailyFull !== true;

  if (chatState?.snoozeTurns > 0) {
    return { triggered: false, reason: 'snoozed' };
  }

  const seeds = Array.isArray(chatState?.activeSeeds) ? chatState.activeSeeds : [];
  // noSeeds：纯预览 / 手动预抽时绝不预支伏笔的种植或回响，避免「看一眼」就改变后续剧情。
  const maturedSeed = !arcSqueeze && !options.noSeeds ? seeds.find((s) => s.turnsLeft <= 0) : null;
  if (maturedSeed) {
    return {
      triggered: true,
      kind: 'seed_stage2',
      moduleId: 'world_alive',
      moduleName: '伏笔回响',
      moduleIcon: '🌱',
      cardId: maturedSeed.id,
      title: `伏笔回响·${maturedSeed.name}`,
      level: 'L2',
      focus: '旧线回流',
      cueText: `${maturedSeed.stage2}（若当前场景不再适配，请轻巧改写为极淡的余波或忽略）`,
      consumedSeedId: maturedSeed.id,
    };
  }

  if (!forceTrigger && chatState?.cooldownTurns > 0) {
    return { triggered: false, reason: 'cooldown' };
  }

  let rate = Number(globalSettings?.triggerRate ?? 70);
  if (arcSqueeze) {
    rate = Number(globalSettings?.arcSingleTurnFreq ?? 35);
  } else if ((chatState?.emptyStreak || 0) >= Number(globalSettings?.pityThreshold ?? 2)) {
    rate = 95;
  }

  if (!forceTrigger && rng() * 100 >= rate) {
    return { triggered: false, reason: 'rolled_empty' };
  }

  const eligibleMods = getEffectiveModuleWeights(chatState, globalSettings, runtimeData, probe);
  if (eligibleMods.length === 0) {
    return { triggered: false, reason: 'empty_pool' };
  }

  const pickedModEntry = pickWeighted(eligibleMods, (e) => e.weight, rng);
  const mod = pickedModEntry.mod;

  const allSeeds = runtimeData?.singleTurnPool?.delayedSeeds || [];
  const activeSeedIds = new Set(seeds.map((s) => s.id));
  const availableSeeds = allSeeds.filter((s) => !activeSeedIds.has(s.id));
  if (!arcSqueeze && !options.noSeeds && seeds.length < MAX_ACTIVE_SEEDS && availableSeeds.length > 0 && mod.id !== 'nsfw_play' && mod.id !== 'edge_tease' && rng() < 0.12) {
    const seed = availableSeeds[Math.floor(rng() * availableSeeds.length)];
    const delay = Math.floor(rng() * (seed.maxDelay - seed.minDelay + 1)) + seed.minDelay;
    return {
      triggered: true,
      kind: 'seed_stage1',
      moduleId: mod.id,
      moduleName: mod.name,
      moduleIcon: mod.icon,
      cardId: seed.id,
      title: `轻埋伏笔·${seed.name}`,
      level: 'L1',
      focus: '生态埋线',
      cueText: seed.stage1,
      plantedSeed: {
        id: seed.id,
        name: seed.name,
        stage2: seed.stage2,
        turnsLeft: delay,
        totalDelay: delay,
      },
    };
  }

  const ammoW = globalSettings?.ammoWeights || { card: 65, slot: 20, furnace: 15 };
  const ammoChoices = [
    { kind: 'card', w: ammoW.card ?? 65 },
    { kind: 'slot', w: ammoW.slot ?? 20 },
    { kind: 'furnace', w: ammoW.furnace ?? 15 },
  ];
  const ammoPicked = pickWeighted(ammoChoices, (a) => a.w, rng)?.kind || 'card';
  const focus = pickGravityFocus(runtimeData, probe, rng);
  const forceL1Only = arcSqueeze;
  const sched = buildSchedulingContext(chatState);
  const contextSignal = detectContextSignal(probe);
  const gate = phaseGate({ moduleId: mod.id, cursor: sched.phaseCursors?.[mod.id] || 0, contextSignal });

  if (ammoPicked === 'slot') {
    const slotRes = fillSlotTemplate(mod, runtimeData, rng);
    if (slotRes) {
      return {
        triggered: true,
        kind: 'slot',
        moduleId: mod.id,
        moduleName: mod.name,
        moduleIcon: mod.icon,
        cardId: slotRes.id,
        title: slotRes.title,
        level: slotRes.level,
        focus: focus?.name || '',
        cueText: slotRes.text,
      };
    }
  }

  if (ammoPicked === 'furnace') {
    const furnaceRes = drawFurnaceSparks(mod, runtimeData, rng);
    if (furnaceRes) {
      return {
        triggered: true,
        kind: 'furnace',
        moduleId: mod.id,
        moduleName: mod.name,
        moduleIcon: mod.icon,
        cardId: furnaceRes.id,
        title: furnaceRes.title,
        level: furnaceRes.level,
        focus: focus?.name || '',
        cueText: furnaceRes.text,
      };
    }
  }

  const drawRes = drawFromShuffleBag(mod, chatState, globalSettings, probe, forceL1Only, excludeSet, rng, sched, gate);
  if (!drawRes || !drawRes.card) {
    const furnaceRes = drawFurnaceSparks(mod, runtimeData, rng);
    if (!furnaceRes) return { triggered: false, reason: 'empty_cards' };
    return {
      triggered: true,
      kind: 'furnace',
      moduleId: mod.id,
      moduleName: mod.name,
      moduleIcon: mod.icon,
      cardId: furnaceRes.id,
      title: furnaceRes.title,
      level: 'L1',
      focus: focus?.name || '',
      cueText: furnaceRes.text,
    };
  }

  const { card, bagReset } = drawRes;
  let cueText = card.text;
  if (card.subtags?.includes('memory')) {
    cueText += '（仅限呼应前文真实发生过的细节，严禁凭空捏造；若无素材则自然转为当下新细节）';
  }

  return {
    triggered: true,
    kind: 'card',
    moduleId: mod.id,
    moduleName: mod.name,
    moduleIcon: mod.icon,
    cardId: card.id,
    title: card.title,
    level: card.level,
    mood: card.mood,
    focus: focus?.name || '',
    cueText,
    phase: card.phase || null,
    motifs: card.motifs || [],
    lens: resolveLens(mod.id, runtimeData, rng),
    shuffleUpdate: { moduleId: mod.id, cardId: card.id, reset: bagReset },
  };
}

// ===================== 🧠 决策智选（System One） =====================

const S_SKIP_TEXT = '当前对话正处于高光情感爆发、严肃危机或紧凑对话中，不宜强行插入额外随机事件，本轮应保持静默由原剧情自然延续。';
const S_NOISE_TEXT = '与当前场景氛围、在场人物和当前话题毫无关联的生硬乱入或重复桥段。';

const DECISION_INSTRUCTIONS = [
  '你是沉浸式 Roleplay 的【日常微事件筛选器】。逐条评估候选发展方向是否适合自然织入下一轮剧情。',
  '打分规则（务必拉开差距，否则一律 0 分）：',
  '1. 与当前场景、在场人物、当前话题高度相关，并能自然推动互动或关系位移 → 高分。',
  '2. 与当前强情绪/严肃氛围冲突、重复最近 3 轮刚演过的内容、角色当下物理无法触发、或仅因字面词沾边而无实质互动价值 → 最低分 0 分。',
  '3. 若当前剧情本身极为紧凑、不适合插入额外微事件，请给「静默」候选高分。',
  '4. 末尾「噪音」项代表生硬乱入，正常应显著低于所有真实候选。',
].join('\n');

let decisionPoolCache = null;

export function clearDecisionPoolCache() {
  decisionPoolCache = null;
}

export function getDecisionPoolMeta() {
  if (!decisionPoolCache) return null;
  return {
    key: decisionPoolCache.key,
    poolSize: decisionPoolCache.entries.length,
    sentinel: Math.max(decisionPoolCache.skipScore, decisionPoolCache.noiseScore),
    skipScore: decisionPoolCache.skipScore,
    noiseScore: decisionPoolCache.noiseScore,
    durationMs: decisionPoolCache.durationMs,
    protocolUsed: decisionPoolCache.protocolUsed,
    supportsSilenceGate: decisionPoolCache.supportsSilenceGate,
  };
}

function trimAtPunctuation(text, max) {
  const str = String(text ?? '').trim();
  if (str.length <= max) return str;
  const head = str.slice(0, max);
  const idx = Math.max(...['。', '！', '？', '；', '…', '\n'].map((p) => head.lastIndexOf(p)));
  if (idx >= max * 0.5) return head.slice(0, idx + 1);
  const comma = Math.max(head.lastIndexOf('，'), head.lastIndexOf('、'), head.lastIndexOf('：'));
  if (comma >= max * 0.6) return `${head.slice(0, comma)}…`;
  return `${head.replace(/[，、：；,\s]+$/, '')}…`;
}

function stripForDecisionContext(mes) {
  return String(mes ?? '')
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '')
    .replace(/<thought\b[^>]*>[\s\S]*?<\/thought>/gi, '')
    .replace(/<details\b[^>]*>[\s\S]*?<\/details>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/【当前状态信息】[\s\S]*$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function packDecisionContext(host, layers = 4, maxChars = 1200) {
  const chat = Array.isArray(host?.chat) ? host.chat : [];
  const parts = [];
  let used = 0;
  for (let i = chat.length - 1; i >= 0 && parts.length < layers; i--) {
    const m = chat[i];
    if (!m || m.is_system) continue;
    const text = stripForDecisionContext(m.mes);
    if (!text) continue;
    const speaker = m.is_user ? '玩家' : (m.name || '角色');
    const line = `${speaker}：${text}`;
    const remain = maxChars - used;
    if (remain <= 40) break;
    const clipped = line.length > remain ? trimAtPunctuation(line, remain) : line;
    parts.unshift(clipped);
    used += clipped.length;
  }
  return parts.join('\n');
}

function buildDecksSignature(chatState, globalSettings) {
  const blocks = chatState?.blocks || {};
  const active = MODULE_ORDER
    .filter((m) => blocks[m.id] === 'x1' || blocks[m.id] === 'x2')
    .map((m) => `${m.id}${blocks[m.id] === 'x2' ? '2' : '1'}`)
    .sort();
  return [
    active.join(','),
    chatState?.activePresetId || '',
    globalSettings?.dailySelectorMode || 'random',
    chatState?.blindMode ? 'blind' : '',
  ].join('|');
}

function collectDecisionEntries(chatState, globalSettings, runtimeData, probe, excludeSet, rng, l1Only = false) {
  const eligibleMods = getEffectiveModuleWeights(chatState, globalSettings, runtimeData, probe);
  const globalBlocked = new Set(globalSettings?.blockedCardsGlobal || []);
  const chatBlocked = new Set(chatState?.blockedCardsChat || []);
  const liked = chatState?.likedCards || {};
  const sched = buildSchedulingContext(chatState);
  const contextSignal = detectContextSignal(probe);
  const pool = [];

  for (const { mod, weight } of eligibleMods) {
    const bag = new Set(chatState?.shuffleBags?.[mod.id] || []);
    const gate = phaseGate({ moduleId: mod.id, cursor: sched.phaseCursors?.[mod.id] || 0, contextSignal });
    for (const card of mod.cards || []) {
      if (globalBlocked.has(card.id) || chatBlocked.has(card.id)) continue;
      if (excludeSet.has(card.id)) continue;
      if (l1Only && card.level !== 'L1') continue;
      if (!isPhaseAllowed(card, gate)) continue;
      if (!checkItemEligibility(card, probe, globalSettings)) continue;
      pool.push({
        id: card.id,
        text: card.text,
        kind: 'card',
        moduleId: mod.id,
        moduleName: mod.name,
        moduleIcon: mod.icon,
        card,
        weight: computeCardWeight({
          base: weight * (bag.has(card.id) ? 0.35 : 1),
          card,
          ...sched,
        }),
        likeWeight: Number(liked[card.id]) || 1,
        selectable: true,
      });
    }
  }

  // 分层多样性投喂：主氛围 40% / 相邻 30% / 反差 20% / 回忆伏笔 10%。
  const cardEntries = stratifiedDecisionSample(pool, { rng, limit: 70, primaryMood: sched.lastMood });

  const seedEntries = l1Only ? [] : (chatState?.activeSeeds || []).slice(0, 2).map((seed) => ({
    id: `seed:${seed.id}`,
    text: seed.stage2,
    kind: 'seed',
    moduleId: 'world_alive',
    moduleName: '伏笔回响',
    moduleIcon: '🌱',
    seed,
    weight: 1,
    likeWeight: 1,
    selectable: (seed.turnsLeft ?? 1) <= 0,
  }));

  const hookEntries = ((chatState?.activeArc?.realHooks) || [])
    .filter((h) => h.enabled !== false && !h.used)
    .slice(0, 5)
    .map((hook) => ({
      id: `hook:${hook.id}`,
      text: `可顺手回收的真实线头：${hook.text}`,
      kind: 'hook',
      moduleId: 'arc_hook',
      moduleName: '故事链伏笔',
      moduleIcon: '🧵',
      hook,
      weight: 1,
      likeWeight: 1,
      selectable: false,
    }));

  return [...cardEntries, ...seedEntries, ...hookEntries];
}

function meanStd(values) {
  if (!values.length) return { mean: 0, sigma: 0 };
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
  return { mean, sigma: Math.sqrt(variance) };
}

async function ensureDecisionPool({ chatState, globalSettings, runtimeData, probe, host, rng, excludeIds, force, l1Only = false, signal = null }) {
  const key = `${probe?.lastUserHash || ''}|${buildDecksSignature(chatState, globalSettings)}|${l1Only ? 'l1' : 'full'}`;
  const excludes = new Set(excludeIds || []);

  if (decisionPoolCache && decisionPoolCache.key === key) {
    for (const id of excludes) decisionPoolCache.tried.add(id);
    const remaining = decisionPoolCache.entries.filter((e) => !decisionPoolCache.tried.has(e.id));
    if (remaining.length > 0) return decisionPoolCache;
    excludes.clear();
    for (const id of decisionPoolCache.tried) excludes.add(id);
  }

  const entries = collectDecisionEntries(chatState, globalSettings, runtimeData, probe, excludes, rng, l1Only);
  const items = [
    ...entries.map((e) => ({ text: e.text })),
    { text: S_SKIP_TEXT },
    { text: S_NOISE_TEXT },
  ];
  const state = packDecisionContext(host);
  const res = await scoreCandidates({
    items,
    state,
    instructions: DECISION_INSTRUCTIONS,
    globalSettings,
    host,
    signal,
  });

  const scored = entries.map((entry, idx) => ({ ...entry, score: Number(res.scores[idx]) || 0 }));
  const skipScore = Number(res.scores[entries.length]) || 0;
  const noiseScore = Number(res.scores[entries.length + 1]) || 0;

  decisionPoolCache = {
    key,
    entries: scored,
    skipScore,
    noiseScore,
    durationMs: res.durationMs,
    protocolUsed: res.protocolUsed,
    supportsSilenceGate: res.supportsSilenceGate,
    tried: new Set(excludes),
    forceUsed: Boolean(force),
  };
  return decisionPoolCache;
}

function candidateTitle(entry) {
  if (!entry) return '';
  if (entry.kind === 'seed') return `伏笔·${entry.seed?.name || ''}`;
  return entry.card?.title || '';
}

/**
 * 纯函数静默闸门：双哨兵 + 标准差阈值 + 插嘴积极度偏移。
 * silenceBias 为负更积极（阈值更低），为正更克制（阈值更高）；sigma 为 0 时仍按单位方差平滑生效。
 */
export function gateDecisionPool(pool, { smartSilence, force, silenceBias = 0 }) {
  const realEntries = pool.entries.filter((e) => e.selectable);
  const selectableScores = realEntries.map((e) => e.score);
  const { sigma } = meanStd(selectableScores);
  const sentinel = Math.max(pool.skipScore, pool.noiseScore);
  const threshold = sentinel + (0.1 + silenceBias) * (sigma || 1);
  const topCandidates = [...realEntries]
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((e) => ({ id: e.id, title: candidateTitle(e), moduleName: e.moduleName || '', score: e.score }));

  const skipLeads = realEntries.length === 0
    || pool.skipScore > Math.max(...realEntries.map((e) => e.score));

  if (smartSilence && pool.supportsSilenceGate && skipLeads && !force) {
    return { silence: true, entries: [], sentinel, sigma, threshold, topCandidates };
  }

  const passed = realEntries.filter((e) => e.score > threshold);
  if (passed.length > 0) {
    return { silence: false, entries: passed.slice(0, 12), sentinel, sigma, threshold, topCandidates };
  }
  if (force) {
    const top = [...realEntries].sort((a, b) => b.score - a.score).slice(0, 6);
    if (top.length > 0) return { silence: false, entries: top, sentinel, sigma, threshold, topCandidates, relaxed: true };
  }
  return { silence: true, entries: [], sentinel, sigma, threshold, topCandidates };
}

function softmaxSampleEntries(entries, temperature, rng) {
  if (!entries.length) return null;
  const scores = entries.map((e) => e.score);
  const { mean, sigma } = meanStd(scores);
  const sd = sigma || 1;
  const T = Math.max(0.1, Number(temperature) || 0.85);
  const logits = entries.map((e) => {
    const z = (e.score - mean) / sd;
    const w = Math.max(1e-6, (e.weight || 1) * (e.likeWeight || 1));
    return z / T + Math.log(w);
  });
  const maxLogit = Math.max(...logits);
  const exps = logits.map((l) => Math.exp(l - maxLogit));
  const total = exps.reduce((a, b) => a + b, 0);
  let r = rng() * total;
  for (let i = 0; i < entries.length; i++) {
    r -= exps[i];
    if (r <= 0) return entries[i];
  }
  return entries[entries.length - 1];
}

function entryToDecision(entry, runtimeData, probe, rng) {
  const focus = pickGravityFocus(runtimeData, probe, rng);
  if (entry.kind === 'seed') {
    const seed = entry.seed;
    return {
      triggered: true,
      kind: 'seed_stage2',
      moduleId: 'world_alive',
      moduleName: '伏笔回响',
      moduleIcon: '🌱',
      cardId: seed.id,
      title: `伏笔回响·${seed.name}`,
      level: 'L2',
      focus: '旧线回流',
      cueText: `${seed.stage2}（若当前场景不再适配，请轻巧改写为极淡的余波或忽略）`,
      consumedSeedId: seed.id,
    };
  }
  const card = entry.card;
  let cueText = card.text;
  if (card.subtags?.includes('memory')) {
    cueText += '（仅限呼应前文真实发生过的细节，严禁凭空捏造；若无素材则自然转为当下新细节）';
  }
  return {
    triggered: true,
    kind: 'card',
    moduleId: entry.moduleId,
    moduleName: entry.moduleName,
    moduleIcon: entry.moduleIcon,
    cardId: card.id,
    title: card.title,
    level: card.level,
    mood: card.mood,
    focus: focus?.name || '',
    cueText,
    phase: card.phase || null,
    motifs: card.motifs || [],
    lens: resolveLens(entry.moduleId, runtimeData, rng),
    shuffleUpdate: { moduleId: entry.moduleId, cardId: card.id, reset: false },
  };
}

function isHighHeat(chatState) {
  const b = chatState?.blocks || {};
  return b.edge_tease === 'x1' || b.edge_tease === 'x2' || b.nsfw_play === 'x1' || b.nsfw_play === 'x2';
}

/**
 * 日常智选入口：决策网关可用时用双哨兵校准 + 温度 Softmax 采样，
 * 否则/超时/报错时静默降级回本地洗牌袋。
 */
export async function planSingleTurnSmart(chatState, globalSettings, runtimeData, probe, options = {}) {
  const rng = options.rng || Math.random;
  const decisionOn = globalSettings?.dailySelectorMode === 'decision' && isDecisionAvailable(globalSettings);
  if (!decisionOn) {
    return planSingleTurn(chatState, globalSettings, runtimeData, probe, options);
  }
  const cfg = getDecisionConfig(globalSettings);
  if (cfg.highHeatPolicy === 'fallback_local' && isHighHeat(chatState)) {
    const local = planSingleTurn(chatState, globalSettings, runtimeData, probe, options);
    return { ...local, decisionMeta: { source: 'local', degraded: true, reason: '高热内容自动切本地防审查' } };
  }

  try {
    const pool = options.poolOverride || await ensureDecisionPool({
      chatState,
      globalSettings,
      runtimeData,
      probe,
      host: options.host,
      rng,
      excludeIds: options.excludeCardIds,
      force: options.force,
      l1Only: Boolean(options.arcActive && options.dailyFull !== true),
      signal: options.signal || null,
    });
    const gated = gateDecisionPool(pool, { smartSilence: cfg.smartSilence, force: options.force, silenceBias: cfg.silenceBias });
    const baseMeta = {
      source: 'decision',
      durationMs: pool.durationMs,
      protocolUsed: pool.protocolUsed,
      supportsSilenceGate: pool.supportsSilenceGate,
      sentinel: gated.sentinel,
      threshold: gated.threshold,
      silenceBias: cfg.silenceBias,
      topCandidates: gated.topCandidates,
      poolSize: gated.entries.length,
      skipScore: pool.skipScore,
      noiseScore: pool.noiseScore,
      cached: true,
    };
    if (gated.silence) {
      return {
        triggered: false,
        reason: 'decision_silence',
        decisionMeta: { ...baseMeta, silence: true },
      };
    }
    const picked = softmaxSampleEntries(gated.entries, cfg.temperature, rng);
    if (!picked) {
      return { triggered: false, reason: 'decision_silence', decisionMeta: { ...baseMeta, silence: true } };
    }
    pool.tried.add(picked.id);
    const decision = entryToDecision(picked, runtimeData, probe, rng);
    return {
      ...decision,
      decisionMeta: {
        ...baseMeta,
        score: picked.score,
        cardId: picked.id,
        title: candidateTitle(picked),
        temperature: cfg.temperature,
      },
    };
  } catch (err) {
    const local = planSingleTurn(chatState, globalSettings, runtimeData, probe, options);
    return { ...local, decisionMeta: { source: 'local', degraded: true, reason: err?.message || String(err) } };
  }
}
