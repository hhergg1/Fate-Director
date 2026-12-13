/**
 * 故事链解析与清洗层（纯函数）。
 * 所有解析失败都抛出带 code(TAG_EMPTY|TAG_PARSE) 与 rawPreview 的结构化错误。
 */
import { recordDiagnostic } from '../../core/diagnostics.js';

function pickRandom(arr, rng = Math.random) {
  if (!Array.isArray(arr) || arr.length === 0) return null;
  return arr[Math.floor(rng() * arr.length)];
}

function sampleUnique(arr, count, rng = Math.random) {
  const pool = Array.isArray(arr) ? [...arr] : [];
  const picked = [];
  while (pool.length > 0 && picked.length < count) {
    const idx = Math.floor(rng() * pool.length);
    picked.push(pool.splice(idx, 1)[0]);
  }
  return picked;
}

/**
 * 通用前置清洗：剥离 <think>/<thought>（含未闭合思考块）。
 * 若存在未闭合思考块，但后面紧跟目标标签，则直接从目标标签开始截取。
 */
export function stripThinking(rawText) {
  let text = String(rawText ?? '');
  text = text
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '')
    .replace(/<thought\b[^>]*>[\s\S]*?<\/thought>/gi, '');

  const unclosed = text.search(/<(?:think|thought)\b[^>]*>/i);
  if (unclosed !== -1) {
    const after = text.slice(unclosed);
    const target = after.match(/<(arc_init|node_weave|node_draft|act_spine|pacing_judge)\b/i);
    if (target && typeof target.index === 'number') {
      text = after.slice(target.index);
    } else {
      text = text.replace(/<\/?(?:think|thought)\b[^>]*>/gi, '');
    }
  }
  return text;
}

function cleanField(value) {
  return String(value ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * 仅作极端防失控上限（260字），优先在最近的中文标点处安全收尾，绝不拦腰切断词语。
 */
function safeTextCap(value, max = 260) {
  const text = String(value ?? '').trim();
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const punctuations = ['。', '！', '？', '；', '…', '，', '、', '：', ':'];
  let cutAt = -1;
  for (const mark of punctuations) {
    cutAt = Math.max(cutAt, head.lastIndexOf(mark));
  }
  if (cutAt >= Math.max(40, Math.floor(max * 0.5))) return head.slice(0, cutAt + 1).trim();
  return head.trim();
}

function extractTag(text, tag) {
  const escaped = String(tag).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`<${escaped}\\b[^>]*>([\\s\\S]*?)(?:</${escaped}>|(?=<[a-z_][a-z0-9_]*\\b)|$)`, 'i');
  const match = String(text ?? '').match(re);
  return match ? match[1].trim() : '';
}

function splitList(value) {
  return String(value ?? '')
    .split(/[\n|｜]+/)
    .map((item) => cleanField(item))
    .filter(Boolean);
}

function makeParseError(message, code = 'TAG_PARSE', raw = '') {
  const err = new Error(message);
  err.code = code;
  err.rawPreview = String(raw || '').slice(0, 4000);
  return err;
}

function repairJsonStringNewlines(text) {
  let out = '';
  let inString = false;
  let escaped = false;
  for (const ch of text) {
    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
      continue;
    }
    if (escaped) {
      out += ch;
      escaped = false;
    } else if (ch === '\\') {
      out += ch;
      escaped = true;
    } else if (ch === '"') {
      out += ch;
      inString = false;
    } else if (ch === '\n') {
      out += '\\n';
    } else if (ch === '\r') {
      out += '\\r';
    } else if (ch === '\t') {
      out += '\\t';
    } else {
      out += ch;
    }
  }
  return out;
}

function tryParseLooseJson(rawText) {
  const cleaned = stripThinking(rawText).replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  const candidate = cleaned.slice(start, end + 1);
  const variants = [
    candidate,
    repairJsonStringNewlines(candidate).replace(/,\s*([}\]])/g, '$1'),
  ];
  for (const variant of variants) {
    try {
      const parsed = JSON.parse(variant);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch (err) {
      // 控制流内的预期失败：记录 debug 级诊断，不打扰用户。
      recordDiagnostic({
        scope: 'storyArcEngine.tryParseLooseJson',
        level: 'debug',
        code: 'JSON_VARIANT',
        message: err?.message || 'variant parse failed',
        detail: { length: variant.length },
      });
    }
  }
  return null;
}

function collectModuleIds(field, moduleCatalog) {
  const ids = new Set();
  const text = String(field ?? '');
  for (const match of text.matchAll(/\bM(?:0[1-9]|1[0-9]|2[0-8])\b/gi)) {
    ids.add(match[0].toUpperCase());
  }
  if (text) {
    for (const mod of moduleCatalog) {
      if (text.includes(mod.id) || (mod.name && text.includes(mod.name)) || (mod.familyName && text.includes(mod.familyName))) {
        ids.add(mod.id);
      }
    }
  }
  return Array.from(ids);
}

function matchSkeletonId(rawField, catalog, fullText, fallbackId = '') {
  const field = String(rawField ?? '').trim();
  if (!catalog.length) return '';
  if (field) {
    const exact = catalog.find((sk) => String(sk.id).toLowerCase() === field.toLowerCase());
    if (exact) return exact.id;
  }
  const idMatch = field.match(/sk_[a-z0-9_]+/i) || String(fullText ?? '').match(/sk_[a-z0-9_]+/i);
  if (idMatch) {
    const byId = catalog.find((sk) => String(sk.id).toLowerCase() === idMatch[0].toLowerCase());
    if (byId) return byId.id;
  }
  if (field) {
    const byTitle = catalog.find((sk) => sk.title && (field.includes(sk.title) || sk.title.includes(field)));
    if (byTitle) return byTitle.id;
  }
  if (fallbackId && catalog.some((sk) => sk.id === fallbackId)) return fallbackId;
  return catalog[0]?.id || '';
}

function normalizeHookText(text) {
  return cleanField(text)
    .replace(/^["'“”「」『』]+|["'“”「」『』]+$/g, '')
    .slice(0, 35);
}

function parseHooks(raw) {
  return splitList(raw)
    .map(normalizeHookText)
    .filter((text) => text && !/^(none|null|无|暂无|没有)$/i.test(text))
    .slice(0, 3);
}

function parseArcInitResponse(rawText, catalogs = {}) {
  const skeletonCatalog = Array.isArray(catalogs.skeletonCatalog) ? catalogs.skeletonCatalog : [];
  const moduleCatalog = Array.isArray(catalogs.moduleCatalog) ? catalogs.moduleCatalog : [];
  const spiceMix = catalogs.spiceMix || 'light';
  const stripped = stripThinking(rawText);
  if (stripped.trim().length < 5) {
    throw makeParseError('起链返回为空或过短', 'TAG_EMPTY', rawText);
  }

  const initMatch = stripped.match(/<arc_init\b[^>]*>([\s\S]*?)(?:<\/arc_init>|$)/i);
  const text = initMatch ? initMatch[1] : stripped;
  const hasTags = /<(?:scene|atmosphere|relationship|hooks|skeleton_id|primary_modules|spice_module|reason)\b/i.test(text);
  const json = hasTags ? null : tryParseLooseJson(stripped);
  const diag = json?.contextDiagnosis && typeof json.contextDiagnosis === 'object' ? json.contextDiagnosis : {};
  const sel = json?.selection && typeof json.selection === 'object' ? json.selection : {};
  const val = (tag) => cleanField(extractTag(text, tag));

  let hookTexts = parseHooks(val('hooks'));
  if (hookTexts.length === 0 && Array.isArray(diag.unresolvedHooks)) {
    hookTexts = diag.unresolvedHooks.map(normalizeHookText).filter(Boolean).slice(0, 3);
  }

  const skeletonRaw = val('skeleton_id') || cleanField(sel.skeletonId);
  const skeletonId = matchSkeletonId(skeletonRaw, skeletonCatalog, stripped, catalogs.defaultSkeletonId || '') || skeletonCatalog[0]?.id || '';

  const primaryTag = val('primary_modules');
  const jsonPrimary = Array.isArray(sel.primaryModuleIds) ? sel.primaryModuleIds.map((id) => String(id)).join(' | ') : '';
  const primarySource = primaryTag || jsonPrimary;
  const validModuleIds = new Set(moduleCatalog.map((m) => m.id));
  let primaryModuleIds = collectModuleIds(primarySource, moduleCatalog)
    .filter((id) => validModuleIds.has(id))
    .slice(0, 3);
  let fillCursor = 0;
  while (primaryModuleIds.length < 2 && fillCursor < moduleCatalog.length) {
    const id = moduleCatalog[fillCursor].id;
    if (!primaryModuleIds.includes(id)) primaryModuleIds.push(id);
    fillCursor += 1;
  }

  const spiceRaw = val('spice_module') || cleanField(sel.spiceModuleId);
  const spiceCandidates = collectModuleIds(spiceRaw, moduleCatalog)
    .filter((id) => validModuleIds.has(id) && !primaryModuleIds.includes(id));
  const spiceModuleId = spiceMix === 'off' ? null : (spiceCandidates[0] || null);

  return {
    diagnosis: {
      currentScene: val('scene') || cleanField(diag.currentScene) || '承接当前剧情',
      atmosphere: val('atmosphere') || cleanField(diag.atmosphere) || '自然延续',
      relationship: val('relationship') || cleanField(diag.relationshipState) || '如常互动',
    },
    alreadyHappened: cleanField(val('already_happened')) || cleanField(diag.alreadyHappened) || '',
    hookTexts,
    skeletonId,
    primaryModuleIds,
    spiceModuleId,
    selectionReason: (val('reason') || cleanField(sel.selectionReason) || '按当前氛围自动选库').slice(0, 120),
  };
}

function parseActSpineJson(json, eventCandidates, arc) {
  const used = new Set();
  const pickVectors = () => {
    const fresh = eventCandidates.filter((v) => v && v.id && !used.has(v.id));
    const picked = sampleUnique(fresh, 2, Math.random);
    const fallback = picked.length > 0 ? picked : sampleUnique(eventCandidates, 2, Math.random);
    for (const vec of fallback) used.add(vec.id);
    return fallback.slice(0, 2).map((v) => ({ id: v.id, moduleId: v.moduleId, text: v.text }));
  };

  const nodes = json.nodes.slice(0, 20).map((node, idx) => {
    const stage = cleanField(node?.stage || node?.name || `第${idx + 1}节`).slice(0, 12) || `第${idx + 1}节`;
    const goal = cleanField(node?.situationCue || node?.dramaticGoal || node?.goal || node?.hiddenTitle || '');
    const exit = cleanField(node?.exitHint || node?.exit || node?.exitCriteria || '');
    const targetTurns = Number(node?.targetTurns);
    // 兜底目标必须来自真实向量方向，绝不写成放之四海皆准的空话。
    const vectors = pickVectors();
    return {
      index: idx + 1,
      stage,
      status: 'ready',
      turnsSpent: 0,
      suggestedTurns: Number.isFinite(targetTurns) && targetTurns > 0 ? `1-${Math.min(9, Math.floor(targetTurns))}` : '1-2',
      situationGoal: safeTextCap(goal || `${stage}：围绕「${vectors[0]?.text || '当前局势'}」推进，引出「${vectors[1]?.text || '后续变化'}」`),
      eventVectors: vectors,
      boundHookText: null,
      exitCriteria: safeTextCap(exit || '出现可观测的局势推进信号，可进入下一节'),
      lastJudge: null,
    };
  });

  const aiTitle = cleanField(json.arcTitle || json.actTitle || json.title || '').slice(0, 14);
  const premise = cleanField(
    json.corePremise
    || json.actPremise
    || (Array.isArray(json.actOutline) ? json.actOutline.join(' / ') : ''),
  );
  const hookTexts = (Array.isArray(json.hooks) ? json.hooks : [])
    .map(normalizeHookText)
    .filter(Boolean)
    .slice(0, 3);

  return {
    actTitle: aiTitle || arc.actTitle || '新的一幕',
    aiArcTitle: aiTitle,
    actPremise: safeTextCap(premise || '局势向前滚动'),
    hookTexts,
    nodes,
  };
}

function parseActSpineResponse(rawText, eventCandidates, arc) {
  const stripped = stripThinking(rawText);
  if (stripped.trim().length < 15) {
    throw makeParseError('本幕脊梁返回为空或过短', 'TAG_EMPTY', rawText);
  }

  // 兼容模型直接返回 JSON 的情况：与标签格式映射到同一内部结构。
  if (!/<node\b/i.test(stripped)) {
    const json = tryParseLooseJson(stripped);
    if (json && Array.isArray(json.nodes) && json.nodes.length > 0) {
      return parseActSpineJson(json, eventCandidates, arc);
    }
  }

  const hookTexts = [];
  const hooksRaw = extractTag(stripped, 'hooks');
  if (hooksRaw && !/^(none|null|无|暂无)$/i.test(cleanField(hooksRaw))) {
    for (const piece of splitList(hooksRaw)) {
      const text = normalizeHookText(piece);
      if (text && !hookTexts.includes(text)) hookTexts.push(text);
      if (hookTexts.length >= 3) break;
    }
  }

  const nodes = [];
  const usedInAct = new Set();
  const nodeRe = /<node\b[^>]*>([\s\S]*?)(?:<\/node>|(?=<node\b)|(?=<\/act_spine>)|$)/gi;
  let match;
  while ((match = nodeRe.exec(stripped)) !== null && nodes.length < 20) {
    const block = match[1] || '';
    const index = nodes.length + 1;
    const stage = (cleanField(extractTag(block, 'stage')) || `第${index}节`).slice(0, 12);
    const vectorsRaw = extractTag(block, 'vectors');

    const pickedIndexes = [];
    for (const item of String(vectorsRaw).matchAll(/\bE(\d{1,2})\b/gi)) {
      const idx = Number(item[1]);
      if (idx >= 1 && idx <= eventCandidates.length && !pickedIndexes.includes(idx)) pickedIndexes.push(idx);
    }
    const chosen = pickedIndexes
      .slice(0, 2)
      .map((idx) => eventCandidates[idx - 1])
      .filter((vec) => vec && !usedInAct.has(vec.id));
    while (chosen.length < 2) {
      const fallback = pickRandom(
        eventCandidates.filter((v) => !usedInAct.has(v.id) && !chosen.some((picked) => picked.id === v.id)),
        Math.random,
      );
      if (!fallback) break;
      chosen.push(fallback);
    }
    // 候选池很小时允许跨节复用，但绝不产出空向量节点。
    while (chosen.length < 2) {
      const reused = pickRandom(
        eventCandidates.filter((v) => v && !chosen.some((picked) => picked.id === v.id)),
        Math.random,
      );
      if (!reused) break;
      chosen.push(reused);
    }
    if (chosen.length === 0) continue;
    for (const vec of chosen) usedInAct.add(vec.id);

    let goal = cleanField(extractTag(block, 'goal'));
    // 兜底不留空话：直接用本节真实选中的向量拼出方向。
    if (goal.length < 10) {
      goal = `${stage}：围绕「${chosen[0]?.text || '当前局势'}」推进，引出「${chosen[1]?.text || '后续变化'}」`;
    }
    let exitCriteria = cleanField(extractTag(block, 'exit'));
    if (!exitCriteria) exitCriteria = '出现可观测的局势推进信号，可进入下一节';

    let boundHookText = null;
    const hookRaw = extractTag(block, 'hook');
    const hookMatch = String(hookRaw).match(/\bH(\d+)\b/i);
    if (hookMatch && Array.isArray(arc.realHooks)) {
      const hook = arc.realHooks.find((h) => h.id === `H${hookMatch[1]}` && h.enabled !== false && !h.used);
      if (hook) boundHookText = hook.text;
    }

    nodes.push({
      index,
      stage,
      status: 'ready',
      turnsSpent: 0,
      suggestedTurns: '1-2',
      situationGoal: safeTextCap(goal),
      eventVectors: chosen.slice(0, 2).map((v) => ({ id: v.id, moduleId: v.moduleId, text: v.text })),
      boundHookText,
      exitCriteria: safeTextCap(exitCriteria),
      lastJudge: null,
    });
  }

  if (nodes.length < 1) {
    throw makeParseError('本幕脊梁解析失败：没有提取到任何有效节点', 'TAG_PARSE', stripped);
  }

  const aiArcTitle = cleanField(extractTag(stripped, 'arc_title')).slice(0, 14);
  return {
    actTitle: aiArcTitle || arc.actTitle || '新的一幕',
    aiArcTitle,
    actPremise: safeTextCap(cleanField(extractTag(stripped, 'act_premise')) || '局势向前滚动'),
    hookTexts,
    nodes,
  };
}

function parsePacingJudgeResponse(rawText, fallbackDecision) {
  const stripped = stripThinking(rawText);
  const val = (tag) => cleanField(extractTag(stripped, tag));
  const decisionRaw = val('decision').toUpperCase();
  const decision = decisionRaw.includes('ADVANCE')
    ? 'ADVANCE'
    : decisionRaw.includes('WRAP')
      ? 'WRAP'
      : decisionRaw.includes('STAY')
        ? 'STAY'
        : fallbackDecision;
  const reason = val('reason').slice(0, 20) || (decision === 'STAY' ? '方向尚未演透' : decision === 'WRAP' ? '自然收束' : '方向已落地');
  const newHookRaw = val('new_hook');
  const newHook = /^(none|null|无|暂无|没有)$/i.test(newHookRaw) ? '' : normalizeHookText(newHookRaw).slice(0, 30);
  return { decision, reason, newHook };
}

/**
 * 单节草稿解析：AI 只负责措辞，节数与向量合法性由这里兜底。
 * 解析失败抛结构化错误，调用方会无感降级到向量算法节点。
 */
function parseSingleNodeDraft(rawText, eventCandidates = [], fallback = {}) {
  const stripped = stripThinking(rawText);
  if (stripped.trim().length < 5) {
    throw makeParseError('单节草稿返回为空或过短', 'TAG_EMPTY', rawText);
  }
  const stage = cleanField(extractTag(stripped, 'stage')).slice(0, 12) || fallback.stage || '推进';
  const goal = cleanField(extractTag(stripped, 'goal'));
  const exit = cleanField(extractTag(stripped, 'exit'));
  const vectorsRaw = extractTag(stripped, 'vectors');

  const pickedIndexes = [];
  for (const item of String(vectorsRaw).matchAll(/E(\d{1,2})/gi)) {
    const idx = Number(item[1]);
    if (idx >= 1 && idx <= eventCandidates.length && !pickedIndexes.includes(idx)) pickedIndexes.push(idx);
  }
  const chosen = pickedIndexes.slice(0, 2).map((idx) => eventCandidates[idx - 1]).filter(Boolean);
  const usedIds = new Set(chosen.map((v) => v.id));
  for (const vec of fallback.eventVectors || []) {
    if (chosen.length >= 2) break;
    if (!vec?.id || usedIds.has(vec.id)) continue;
    chosen.push(vec);
    usedIds.add(vec.id);
  }
  for (const vec of sampleUnique(eventCandidates.filter((v) => v && !usedIds.has(v.id)), 2 - chosen.length, Math.random)) {
    chosen.push(vec);
  }

  if (!goal && chosen.length === 0 && !exit) {
    throw makeParseError('单节草稿未包含任何可用字段', 'TAG_PARSE', stripped);
  }
  const vectorText = chosen.map((v) => v.text).filter(Boolean).join('、');
  const goalText = goal || fallback.situationGoal
    || `${stage}：围绕「${vectorText || '当前局势'}」推进，制造可观测的关系或局面位移`;
  return {
    stage,
    situationGoal: safeTextCap(goalText, 160),
    eventVectors: chosen.slice(0, 2).map((v) => ({ id: v.id, moduleId: v.moduleId, text: v.text })),
    exitCriteria: safeTextCap(exit || fallback.exitCriteria || '出现可观测的局势推进信号，可进入下一节', 120),
  };
}

// 跨模块共享的纯工具（原 storyArcEngine 内部私有）。
export { pickRandom, sampleUnique, normalizeHookText, cleanField, safeTextCap, splitList, makeParseError };

// 供 planner / 门面复用的解析器。
export { tryParseLooseJson, parseHooks, parseArcInitResponse, parseActSpineJson, parseActSpineResponse, parseSingleNodeDraft, parsePacingJudgeResponse };
