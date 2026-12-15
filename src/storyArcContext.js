import { checkItemEligibility } from './contextProbe.js';
import { reportError } from './core/diagnostics.js';

const DEFAULT_CONTEXT_BUDGET_CHARS = 4500;

const CUE_MARKERS = [
  '[本轮导演指令',
  '[本轮日常微火花',
  '[故事链导演指令',
  '[故事链宏观导演',
  '[命运判定结果',
  '[玩家行动判定',
  '[客观局势判定',
  // v7 五段式四轨总令（旧格式标记全部保留，老楼层仍可正常剥离）。
  '[玩家行动裁决]',
  '[宏观主线节奏',
  '[本轮事件火花',
  '[事件走势判定]',
  '[导演守则]',
];

/**
 * 按行剥离 Fate & Weave 注入块：从任一 cue 起始标记开始，直到
 * 「含‘严禁’且以全角/半角右括号收尾」的纪律行、空行或文本结束。
 * 这样可同时兼容新旧格式（含标题内部自带括号的故事链宏观导演头）。
 */
function stripCueBlocks(text) {
  const lines = String(text).split('\n');
  const kept = [];
  let skipping = false;
  for (const line of lines) {
    if (!skipping && CUE_MARKERS.some((marker) => line.trimStart().startsWith(marker))) {
      skipping = true;
    }
    if (!skipping) {
      kept.push(line);
      continue;
    }
    const trimmedEnd = line.trimEnd();
    if (trimmedEnd === '' || (/[）)]$/.test(trimmedEnd) && trimmedEnd.includes('严禁'))) {
      skipping = false;
    }
  }
  return kept.join('\n');
}

export function cleanMessageText(raw) {
  let text = stripCueBlocks(String(raw || ''));
  text = text.replace(/<director_cue>[\s\S]*?<\/director_cue>/gi, '');
  text = text
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<details>[\s\S]*?<\/details>/gi, '')
    .replace(/<comment>[\s\S]*?<\/comment>/gi, '')
    .replace(/<options>[\s\S]*?<\/options>/gi, '')
    .replace(/<summary>[\s\S]*?<\/summary>/gi, '')
    .replace(/<fate_director_cue>[\s\S]*?<\/fate_director_cue>/gi, '')
    .replace(/\[本轮导演指令[\s\S]*?言行。\)/g, '')
    .replace(/\[故事链导演指令[\s\S]*?转弯。\)/g, '')
    .replace(/\[命运判定结果[\s\S]*?字眼。\)/g, '')
    .replace(/\[(?:玩家行动判定|客观局势判定)[\s\S]*?字眼。\)/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text;
}

function extractHeadTailSentences(text, maxChars = 160) {
  if (!text || text.length <= maxChars) return text;
  const sentences = text
    .split(/(?<=[。！？!?…])/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (sentences.length <= 2) {
    const half = Math.floor((maxChars - 3) / 2);
    return `${text.slice(0, half)} … ${text.slice(-half)}`;
  }
  const first = sentences[0];
  const last = sentences[sentences.length - 1];
  const joined = `${first} … ${last}`;
  return joined.length <= maxChars ? joined : `${first.slice(0, Math.floor(maxChars * 0.48))} … ${last.slice(-Math.floor(maxChars * 0.48))}`;
}

export function extractCleanedContext(chat, maxTurns = 20, budgetChars = DEFAULT_CONTEXT_BUDGET_CHARS) {
  const n = Math.max(0, Math.min(80, Number(maxTurns) ?? 20));
  if (n === 0 || !Array.isArray(chat) || chat.length === 0) {
    return { text: '', turnsRead: 0 };
  }

  const nonSystem = chat.filter((m) => m && !m.is_system);
  const slice = nonSystem.slice(-n);
  if (slice.length === 0) return { text: '', turnsRead: 0 };

  const entries = slice
    .map((m, idx) => {
      const who = m.is_user ? '玩家' : (m.name || '角色');
      const cleaned = cleanMessageText(m.mes);
      if (!cleaned) return null;
      return { who, cleaned, isRecent: idx >= slice.length - 8 };
    })
    .filter(Boolean);

  if (entries.length === 0) return { text: '', turnsRead: 0 };

  let lines = entries.map((e) => `${e.who}: ${e.isRecent ? e.cleaned.slice(0, 600) : e.cleaned.slice(0, 320)}`);
  let joined = lines.join('\n');

  if (joined.length > budgetChars) {
    lines = entries.map((e) => (e.isRecent ? `${e.who}: ${e.cleaned.slice(0, 480)}` : `${e.who}: ${extractHeadTailSentences(e.cleaned, 140)}`));
    joined = lines.join('\n');
  }

  while (joined.length > budgetChars && lines.length > 2) {
    lines.shift();
    joined = lines.join('\n');
  }

  return { text: joined, turnsRead: entries.length };
}

export function readCharacterAnchors(host) {
  const profiles = [];
  try {
    const chars = Array.isArray(host?.characters) ? host.characters : [];
    const formatChar = (c) => {
      if (!c) return null;
      const name = c.name || '角色';
      const parts = [
        c.personality ? `性格:${cleanMessageText(c.personality)}` : '',
        c.description ? `设定:${cleanMessageText(c.description)}` : '',
        c.scenario ? `场景:${cleanMessageText(c.scenario)}` : '',
      ].filter(Boolean);
      const summary = parts.join(' | ').slice(0, 400);
      return { name, summary };
    };

    if (host?.groupId && Array.isArray(host?.groups)) {
      const grp = host.groups.find((g) => g.id === host.groupId);
      if (grp && Array.isArray(grp.members)) {
        for (const avatar of grp.members.slice(0, 5)) {
          const found = chars.find((c) => c.avatar === avatar);
          const formatted = formatChar(found);
          if (formatted) profiles.push(formatted);
        }
      }
    } else if (host?.characterId !== undefined && chars[host.characterId]) {
      const formatted = formatChar(chars[host.characterId]);
      if (formatted) profiles.push(formatted);
    } else if (host?.name2) {
      const byName = chars.find((c) => c.name === host.name2);
      profiles.push(formatChar(byName) || { name: String(host.name2), summary: '' });
    }
  } catch (err) {
    // Fail-Open：锚点读取失败不阻塞故事链，但记录诊断。
    reportError('storyArcContext.readCharacterAnchors', err);
  }
  return profiles;
}

export function buildSkeletonCatalog(runtimeData, probe, globalSettings) {
  const skeletons = runtimeData?.storyArcSkeletons?.skeletons || [];
  return skeletons
    .filter((sk) => checkItemEligibility(sk, probe, globalSettings))
    .map((sk) => ({ id: sk.id, title: sk.title, group: sk.group || '', beats: sk.beats || [] }));
}

export function buildModuleCatalog(runtimeData, probe, globalSettings) {
  const modules = runtimeData?.storyArcVectors?.modules || [];
  return modules
    .filter((m) => checkItemEligibility(m, probe, globalSettings))
    .map((m) => ({ id: m.id, name: m.name, family: m.family || '', familyName: m.familyName || '' }));
}
