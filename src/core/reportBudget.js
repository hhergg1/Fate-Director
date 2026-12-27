/**
 * lastTurnReport 字节预算守门（默认 3900B → 落盘 JSON 仍 < 4096B）。
 * 高优先级：本轮总令、段偏移、阀位 / 锚定 / 手牌摘要、骰面；低优先级先裁。
 */
export const REPORT_BYTE_BUDGET = 3900;

const textEncoder = typeof TextEncoder === 'function' ? new TextEncoder() : null;

export function reportByteLength(value) {
  try {
    const json = JSON.stringify(value);
    if (json === undefined) return 0;
    return textEncoder ? textEncoder.encode(json).length : json.length * 3;
  } catch {
    return Infinity;
  }
}

function clone(value) {
  if (value === null || value === undefined) return value;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return value;
  }
}

function truncateChars(text, max) {
  const str = String(text ?? '');
  const chars = Array.from(str);
  if (chars.length <= max) return str;
  return chars.slice(0, Math.max(0, max)).join('');
}

function trimTextByBytes(text, maxBytes) {
  const str = String(text ?? '');
  let chars = Array.from(str);
  if (reportByteLength(str) <= maxBytes) return str;
  let lo = 0;
  let hi = chars.length;
  let best = '';
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const candidate = chars.slice(0, mid).join('');
    if (reportByteLength(candidate) <= maxBytes) {
      best = candidate;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

function compactXray(xray) {
  if (!xray || typeof xray !== 'object') return xray;
  return {
    mode: xray.mode || '',
    intervention: xray.intervention ? {
      topScore: xray.intervention.topScore,
      silenceScore: xray.intervention.silenceScore,
      intervened: xray.intervention.intervened,
      fired: xray.intervention.fired,
    } : null,
    tracks: Array.isArray(xray.tracks)
      ? xray.tracks.slice(0, 8).map((track) => ({
        track: track.track, label: truncateChars(track.label || '', 18), score: track.score, passed: track.passed,
      }))
      : [],
    winner: xray.winner ? { track: xray.winner.track, score: xray.winner.score } : null,
    diagnosis: xray.diagnosis ? {
      label: truncateChars(xray.diagnosis.label || '', 18), score: xray.diagnosis.score, applied: xray.diagnosis.applied,
    } : null,
    foreshadowBranch: xray.foreshadowBranch || null,
  };
}

function compactSegmentsMeta(list) {
  return (Array.isArray(list) ? list : []).map((meta) => ({
    key: meta.key,
    label: truncateChars(meta.label || '', 18),
    source: truncateChars(meta.source || '', 20),
    start: meta.start,
    end: meta.end,
    ...(meta.placeholder ? { placeholder: true } : {}),
  }));
}

function compactDailyItems(items) {
  return (Array.isArray(items) ? items : []).slice(0, 4).map((item) => ({
    track: item.track || '',
    title: truncateChars(item.title || '', 20),
    text: truncateChars(item.text || '', 80),
  }));
}

function stepCompress(report) {
  if (report.deliveryCheck && typeof report.deliveryCheck === 'object') {
    report.deliveryCheck = {
      ...report.deliveryCheck,
      appendedTail: truncateChars(report.deliveryCheck.appendedTail, 140),
      tailPreview: truncateChars(report.deliveryCheck.tailPreview, 120),
    };
  }
  report.dailyItems = compactDailyItems(report.dailyItems);
  report.decisionXray = compactXray(report.decisionXray);
  report.segmentsMeta = compactSegmentsMeta(report.segmentsMeta);
  if (report.dailyDecisionMeta && typeof report.dailyDecisionMeta === 'object') {
    report.dailyDecisionMeta = {
      source: report.dailyDecisionMeta.source || '',
      mode: report.dailyDecisionMeta.mode || '',
      durationMs: report.dailyDecisionMeta.durationMs,
      questionCount: report.dailyDecisionMeta.questionCount,
      ...(report.polarity || report.dailyDecisionMeta.polarity
        ? { polarity: report.polarity || report.dailyDecisionMeta.polarity }
        : {}),
      ...(report.audienceMode || report.dailyDecisionMeta.audienceMode
        ? { audienceMode: report.audienceMode || report.dailyDecisionMeta.audienceMode }
        : {}),
    };
  }
  delete report.rawCue;
  return report;
}

/**
 * 确保 report 序列化后严格 < 4096B（默认预算 3900B）。
 * 返回新对象；若已满足预算则原样返回。
 */
export function enforceReportByteBudget(report, maxBytes = REPORT_BYTE_BUDGET) {
  if (!report || typeof report !== 'object') return report;
  const budget = Math.max(512, Math.min(4080, Number(maxBytes) || REPORT_BYTE_BUDGET));
  if (reportByteLength(report) <= budget) return report;
  const out = clone(report);
  stepCompress(out);
  if (reportByteLength(out) <= budget) return out;

  // 2) 长暗线 / 摘要安全截断：确保落盘 report 永不因无上限暗线突破 4096B。
  if (Array.isArray(out.foreshadowNotes)) {
    out.foreshadowNotes = out.foreshadowNotes.map((note) => {
      if (!note || typeof note !== 'object') return note;
      const raw = String(note.text || '');
      return { ...note, text: raw.length > 80 ? `${truncateChars(raw, 80)}…` : raw };
    });
  }
  if (typeof out.foreshadowSummary === 'string' && out.foreshadowSummary.length > 80) {
    out.foreshadowSummary = `${truncateChars(out.foreshadowSummary, 80)}…`;
  }
  if (reportByteLength(out) <= budget) return out;

  // 3) 先舍低价值字段，再舍 X-Ray；总令与段摘要保留。
  delete out.dailyItems;
  delete out.dailyDecisionMeta;
  if (out.deliveryCheck) {
    out.deliveryCheck = {
      attached: Boolean(out.deliveryCheck.attached),
      channel: out.deliveryCheck.channel,
      position: out.deliveryCheck.position,
    };
  }
  if (reportByteLength(out) <= budget) return out;
  out.decisionXray = null;
  if (reportByteLength(out) <= budget) return out;

  // 3) 最后才标点安全地截断总令（极端场景），并清空失效偏移。
  out.segmentsMeta = [];
  const overhead = reportByteLength({ ...out, composedPrompt: '' });
  const promptBudget = Math.max(80, budget - overhead);
  out.composedPrompt = trimTextByBytes(out.composedPrompt, promptBudget);
  out.__composedPromptTrimmed = true;
  out.charCount = out.composedPrompt.length;
  out.estTokens = Math.ceil(out.composedPrompt.length / 1.5);
  if (reportByteLength(out) <= budget) return out;

  // 4) 极端兜底：仅保留核心字段。
  const core = {
    status: out.status || 'injected',
    timestamp: out.timestamp || 0,
    turnIndex: out.turnIndex || 0,
    summaryTitle: truncateChars(out.summaryTitle || '', 60),
    composedPrompt: out.composedPrompt,
    segmentsMeta: [],
    valveMode: out.valveMode || 'open',
    eventDieTarget: out.eventDieTarget || null,
    storyHandSummary: truncateChars(out.storyHandSummary || '', 40),
    dailySummary: truncateChars(out.dailySummary || '', 40),
    diceRoll: out.diceRoll,
    diceTier: truncateChars(out.diceTier || '', 12),
    diceTierShort: truncateChars(out.diceTierShort || '', 8),
    diceVisibility: out.diceVisibility || '',
    eventDiceRoll: out.eventDiceRoll,
    eventDiceTier: truncateChars(out.eventDiceTier || '', 12),
    eventDiceTierShort: truncateChars(out.eventDiceTierShort || '', 8),
    eventDiceVisibility: out.eventDiceVisibility || '',
    decisionXray: null,
    ...(out.polarity ? { polarity: out.polarity } : {}),
    ...(out.requestedPolarity ? { requestedPolarity: out.requestedPolarity } : {}),
    ...(out.audienceMode ? { audienceMode: out.audienceMode } : {}),
    injectSlot: out.injectSlot || null,
    charCount: out.charCount || 0,
    estTokens: out.estTokens || 0,
  };
  const rem = Math.max(80, budget - reportByteLength({ ...core, composedPrompt: '' }));
  core.composedPrompt = trimTextByBytes(core.composedPrompt, rem);
  core.charCount = core.composedPrompt.length;
  core.estTokens = Math.ceil(core.composedPrompt.length / 1.5);
  core.__composedPromptTrimmed = true;
  return core;
}
