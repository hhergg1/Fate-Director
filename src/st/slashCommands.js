/**
 * /fd 斜杠指令：纯调度器（无 DOM、Node 可测）+ SillyTavern 注册适配层。
 *
 * 设计原则：
 * - executeFdCommand 永不抛错，统一返回 { ok, subcommand, text }；
 * - text 一律为纯文本（绝不返回 HTML），可直接发布到 Quick Reply；
 * - 真正失败（引擎缺失之外的异常）经 reportError 写入诊断环形日志，绝不静默吞错。
 */
import { reportError } from '../core/diagnostics.js';
import { t } from '../core/i18n.js';
import { mutateArc } from '../engines/arc/arcStateMachine.js';
import { skipToNextBeat } from '../storyArcEngine.js';
import { APP_DISPLAY_NAME } from '../constants.js';

const KNOWN_SUBCOMMANDS = new Set(['roll', 'draw', 'arc', 'snooze', 'status']);
const ARC_ACTIONS = ['next', 'pause', 'resume', 'review'];
const ROLL_MODES = ['adv', 'dis', 'normal'];

function asObject(value) {
  return value && typeof value === 'object' ? value : {};
}

/** 把 ST 传入的字符串 / 命名参数对象统一成原始参数字符串。 */
function normalizeRawArgs(rawArgs) {
  if (typeof rawArgs === 'string') return rawArgs;
  if (rawArgs === null || rawArgs === undefined) return '';
  if (typeof rawArgs === 'object') {
    if (typeof rawArgs._ === 'string') return rawArgs._;
    if (typeof rawArgs.value === 'string') return rawArgs.value;
    if (typeof rawArgs.text === 'string') return rawArgs.text;
    if (Array.isArray(rawArgs.unnamedArgumentList)) return rawArgs.unnamedArgumentList.join(' ');
    return '';
  }
  try {
    return String(rawArgs);
  } catch (err) {
    reportError('slashCommands.normalizeArgs', err);
    return '';
  }
}

function buildHelpText() {
  return [
    t('cmd.help.title'),
    t('cmd.help.roll'),
    t('cmd.help.draw'),
    t('cmd.help.arc'),
    t('cmd.help.snooze'),
    t('cmd.help.status'),
  ].join('\n');
}

/** 解析 roll 的 [adv|dis] [+N|-N] [意图...]；第一个数字 token 作为修正值。 */
function parseRollSpec(rest) {
  const spec = { mode: 'normal', modifier: 0, intent: '' };
  const tokens = Array.isArray(rest) ? rest : [];
  let index = 0;

  const first = (tokens[0] || '').toLowerCase();
  if (ROLL_MODES.includes(first)) {
    spec.mode = first;
    index = 1;
  }

  const intentTokens = [];
  let modifierParsed = false;
  for (; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!modifierParsed) {
      const match = /^([+-]?\d+)$/.exec(token);
      if (match) {
        const raw = Number(match[1]);
        spec.modifier = Number.isFinite(raw) ? Math.max(-999, Math.min(999, Math.trunc(raw))) : 0;
        modifierParsed = true;
        continue;
      }
    }
    intentTokens.push(token);
  }
  spec.intent = intentTokens.join(' ').trim();
  return spec;
}

function resolveDiceVisibility(deps) {
  if (typeof deps?.diceVisibility === 'function') {
    const value = deps.diceVisibility();
    if (value === 'stealth' || value === 'visible') return value;
  }
  const fallback = deps?.getGlobalSettings?.()?.dice?.visibilityMode;
  return fallback === 'stealth' ? 'stealth' : 'visible';
}

function modeLabel(mode) {
  const normalized = ROLL_MODES.includes(mode) ? mode : 'normal';
  return t(`slash.roll.mode.${normalized}`);
}

function signedNumber(value) {
  const n = Number(value) || 0;
  return n > 0 ? `+${n}` : String(n);
}

/** 例：第 1 幕 · 第 2/4 节 · 裂痕击碎 · 暂停中 */
function describeArcSummary(arc, chatState) {
  if (!arc || typeof arc !== 'object') return t('slash.status.arcNone');
  const beats = Array.isArray(arc.beats) ? arc.beats : [];
  const total = beats.length;
  const stageIndex = Math.max(0, Math.min(Number(arc.stageIndex) || 0, Math.max(0, total - 1)));
  const beat = beats[stageIndex] || null;
  const parts = [];

  const actIndex = Math.max(1, Number(arc.actNumber) || 1);
  parts.push(t('slash.arc.act', { act: actIndex }));
  if (total > 0) parts.push(t('slash.arc.node', { node: stageIndex + 1, total }));
  if (beat?.title) parts.push(String(beat.title));
  else if (arc.arcGravity) parts.push(String(arc.arcGravity).slice(0, 24));

  let summary = parts.join(' · ');
  if (arc.paused === true) summary += ` · ${t('slash.arc.paused')}`;
  if (Math.max(0, Number(chatState?.snoozeTurns) || 0) > 0) summary += ` · ${t('slash.status.arcSleeping')}`;
  return summary;
}

function describeStagedDice(staged, deps) {
  if (!staged || typeof staged !== 'object') return t('slash.status.diceNone');
  const mode = ROLL_MODES.includes(staged.mode) ? staged.mode : 'normal';
  const modifier = signedNumber(staged.modifier);
  const visibility = resolveDiceVisibility(deps);
  const roll = visibility === 'stealth' ? t('slash.status.diceStealth') : String(staged.roll ?? '?');
  return t('slash.status.diceLine', { mode: modeLabel(mode), modifier, roll });
}

async function runRoll(rest, deps) {
  const tokens = Array.isArray(rest) ? [...rest] : [];
  const eventIdx = tokens.findIndex((token) => String(token).toLowerCase() === 'event');
  const wantEvent = eventIdx >= 0;
  if (wantEvent) tokens.splice(eventIdx, 1);
  const stage = wantEvent ? deps.stageEventDice : deps.stageDice;
  if (typeof stage !== 'function') {
    return { ok: false, subcommand: 'roll', text: t('slash.roll.engineMissing') };
  }
  const spec = parseRollSpec(tokens);
  const staged = await stage(spec);
  if (!staged || typeof staged !== 'object') {
    return { ok: false, subcommand: 'roll', text: t('slash.roll.empty') };
  }

  // stageDice 若已自行写入则不重复覆盖/保存；否则落到 chatState.stagedRoll。
  // 暗骰占位对象只代表「已武装」，绝不能落进 stagedRoll（否则会泄露/污染明骰状态）。
  const chatState = deps.getChatState();
  if (!wantEvent && staged.visibility !== 'stealth' && chatState && typeof chatState === 'object' && chatState.stagedRoll !== staged) {
    chatState.stagedRoll = staged;
    deps.saveChatState?.();
  }

  const visibility = resolveDiceVisibility(deps);
  const tier = staged.tierLabel || staged.tierShort || '';
  const parts = [
    visibility === 'stealth'
      ? t('slash.roll.stealth')
      : (tier ? t('slash.roll.visible', { roll: staged.roll ?? '?', tier }) : t('slash.roll.visibleNoTier', { roll: staged.roll ?? '?' })),
  ];
  if (spec.mode !== 'normal') parts.push(t('slash.roll.modeSuffix', { mode: modeLabel(spec.mode) }));
  if (spec.modifier !== 0) parts.push(t('slash.roll.modifierSuffix', { modifier: signedNumber(spec.modifier) }));
  if (spec.intent) parts.push(t('slash.roll.intentSuffix', { intent: spec.intent }));

  return { ok: true, subcommand: 'roll', text: `${wantEvent ? '🌍 事件骰：' : ''}${parts.join('')}` };
}

async function runDraw(deps) {
  if (typeof deps.drawDaily !== 'function') {
    return { ok: false, subcommand: 'draw', text: t('slash.draw.engineMissing') };
  }
  const cue = await deps.drawDaily();
  if (!cue || typeof cue !== 'object') {
    return { ok: false, subcommand: 'draw', text: t('slash.draw.empty') };
  }

  const chatState = deps.getChatState();
  if (chatState && typeof chatState === 'object') {
    chatState.stagedCue = cue;
    deps.saveChatState?.();
  }

  // 盲抽：staged 内容仍照常写入，但摘要只显示「已预抽（盲抽）」。
  if (chatState && typeof chatState === 'object' && chatState.blindMode === true) {
    return { ok: true, subcommand: 'draw', text: t('slash.draw.blind') };
  }
  const title = cue.title || cue.cardTitle || t('slash.draw.untitled');
  return { ok: true, subcommand: 'draw', text: t('slash.draw.staged', { title }) };
}

async function runArc(rest, deps) {
  const action = (rest[0] || '').toLowerCase();
  if (!ARC_ACTIONS.includes(action)) {
    return { ok: false, subcommand: 'arc', text: t('cmd.arc.invalid', { sub: action || '（空）' }) };
  }

  if (action === 'review') {
    if (typeof deps.openArcReview !== 'function') {
      return { ok: false, subcommand: 'arc', text: t('slash.arc.reviewMissing') };
    }
    deps.openArcReview();
    return { ok: true, subcommand: 'arc', text: t('slash.arc.reviewOpened') };
  }

  const chatState = deps.getChatState();
  const arc = chatState?.activeArc || null;

  if (action === 'next') {
    let result = null;
    if (typeof deps.arcNext === 'function') {
      result = await deps.arcNext();
    } else if (arc) {
      // 未注入控制器时直接走纯机械跳节：立即推进、失效旧快照并预抽新节切入牌。
      const lexicon = deps.lexicon || deps.getRuntimeData?.()?.storyLexicon || null;
      skipToNextBeat(arc, lexicon);
      deps.saveChatState?.();
      deps.onStateChanged?.();
      result = arc;
    } else {
      return { ok: false, subcommand: 'arc', text: t('slash.arc.nextMissing') };
    }
    const freshState = asObject(deps.getChatState());
    const nextArc = freshState.activeArc || (result && typeof result === 'object' && Array.isArray(result.beats) ? result : null);
    return {
      ok: true,
      subcommand: 'arc',
      text: nextArc ? `📖 ${describeArcSummary(nextArc, freshState)}` : t('slash.arc.none'),
    };
  }

  if (!arc || typeof arc !== 'object') {
    return { ok: false, subcommand: 'arc', text: t('slash.arc.none') };
  }

  const wantsPause = action === 'pause';
  const handler = wantsPause ? deps.arcPause : deps.arcResume;
  if (typeof handler === 'function') {
    await handler();
  } else {
    // 没有注入控制器时也能用：走唯一合法变更入口 mutateArc（自动递增 revision）并落盘。
    // 允许宿主注入自己的 mutateArc（便于测试与并发锁），缺省用引擎实现。
    const mutate = typeof deps.mutateArc === 'function' ? deps.mutateArc : mutateArc;
    mutate(arc, (a) => { a.paused = wantsPause; });
    deps.clearAllExtensionPrompts?.();
    deps.saveChatState?.();
  }
  deps.onStateChanged?.();

  return {
    ok: true,
    subcommand: 'arc',
    text: `📖 ${describeArcSummary(arc, asObject(deps.getChatState()))}`,
  };
}

function runSnooze(rest, deps) {
  const token = rest[0];
  const turns = typeof token === 'string' && /^[+-]?\d+$/.test(token) ? Number(token) : NaN;
  if (!Number.isInteger(turns) || turns < 0 || turns > 999) {
    return { ok: false, subcommand: 'snooze', text: t('slash.snooze.hint') };
  }

  const chatState = deps.getChatState();
  if (chatState && typeof chatState === 'object') {
    chatState.snoozeTurns = turns;
    deps.saveChatState?.();
  }
  deps.onStateChanged?.();
  return {
    ok: true,
    subcommand: 'snooze',
    text: turns === 0 ? t('slash.snooze.wake') : t('slash.snooze.set', { turns }),
  };
}

function runStatus(deps) {
  const globalSettings = asObject(deps.getGlobalSettings());
  const chatState = asObject(deps.getChatState());
  const onOff = (value) => (value ? t('slash.status.on') : t('slash.status.off'));

  const masterOn = globalSettings.enabled !== false;
  const dailyOn = chatState.dailyEnabled !== false;
  const cueTitle = chatState.stagedCue?.title || chatState.stagedCue?.cardTitle || '';
  const arcSummary = chatState.activeArc
    ? describeArcSummary(chatState.activeArc, chatState)
    : t('slash.status.arcNone');

  const lines = [
    t('slash.status.master', { state: onOff(masterOn) }),
    cueTitle
      ? t('slash.status.dailyPending', { state: onOff(dailyOn), title: cueTitle })
      : t('slash.status.daily', { state: onOff(dailyOn) }),
    t('slash.status.arc', { summary: arcSummary }),
    t('slash.status.dice', { summary: describeStagedDice(chatState.stagedRoll, deps) }),
  ];
  return { ok: true, subcommand: 'status', text: [t('slash.status.header'), ...lines].join('\n') };
}

/**
 * 执行一条 /fd 指令（纯调度，无 DOM，可在 Node 中直接测试）。
 *
 * deps 契约：
 * @param {object} rawArgs 原始参数（字符串；也兼容 ST 的命名参数对象）
 * @param {object} [deps]
 * @param {() => object} deps.getGlobalSettings 必填：读取全局设置
 * @param {() => object} deps.getChatState 必填：读取聊天级状态
 * @param {() => void} [deps.saveChatState] 写回聊天状态（saveMetadata）
 * @param {() => void} [deps.saveGlobalSettings] 写回全局设置（saveSettingsDebounced）
 * @param {(spec: { mode: 'adv'|'dis'|'normal', modifier: number, intent: string }) => Promise<object>} [deps.stageDice]
 *        预掷一颗命运骰并返回 stagedRoll 对象；缺省时 roll 子命令返回「掷骰引擎未就绪」。
 * @param {() => Promise<object|null>} [deps.drawDaily] 预抽一张日常卡，返回 stagedCue 或 null。
 * @param {() => any} [deps.arcNext] 推进故事链下一节。
 * @param {() => any} [deps.arcPause] 暂停故事链（缺省时经 mutateArc 翻转 activeArc.paused）。
 * @param {() => any} [deps.arcResume] 恢复故事链（缺省时经 mutateArc 翻转 activeArc.paused）。
 * @param {() => void} [deps.clearAllExtensionPrompts] 缺省暂停/恢复分支的提示词槽清空回调。
 * @param {(arc: object, mutator: (arc: object) => void) => object} [deps.mutateArc]
 *        回退分支使用的 activeArc 变更入口（缺省用引擎实现，自动递增 revision）。
 * @param {() => void} [deps.onStateChanged] 状态落盘后通知宿主刷新 UI。
 * @param {() => void} [deps.openArcReview] 打开故事链审稿室。
 * @param {() => 'visible'|'stealth'} [deps.diceVisibility] 骰面可见性；缺省回退 globalSettings.dice.visibilityMode。
 * @param {() => number} [deps.rng] 仅用于确定性测试（调度器本身不直接掷骰）。
 * @returns {Promise<{ ok: boolean, subcommand: string, text: string }>} text 为纯文本摘要，绝不是 HTML。
 */
export async function executeFdCommand(rawArgs, deps = {}) {
  const safeDeps = deps && typeof deps === 'object' ? deps : {};
  const raw = normalizeRawArgs(rawArgs);
  const tokens = raw.trim() ? raw.trim().split(/\s+/) : [];
  const subcommand = (tokens[0] || '').toLowerCase();
  const rest = tokens.slice(1);

  if (!subcommand) {
    return { ok: true, subcommand: '', text: buildHelpText() };
  }
  if (!KNOWN_SUBCOMMANDS.has(subcommand)) {
    return { ok: false, subcommand, text: t('slash.invalid', { sub: subcommand }) };
  }
  if (typeof safeDeps.getGlobalSettings !== 'function' || typeof safeDeps.getChatState !== 'function') {
    return { ok: false, subcommand, text: t('slash.deps.missing') };
  }

  try {
    switch (subcommand) {
      case 'roll':
        return await runRoll(rest, safeDeps);
      case 'draw':
        return await runDraw(safeDeps);
      case 'arc':
        return await runArc(rest, safeDeps);
      case 'snooze':
        return runSnooze(rest, safeDeps);
      case 'status':
        return runStatus(safeDeps);
      default:
        return { ok: false, subcommand, text: t('slash.invalid', { sub: subcommand }) };
    }
  } catch (err) {
    reportError('slashCommands.execute', err, { subcommand });
    return { ok: false, subcommand, text: t('slash.error', { sub: subcommand }) };
  }
}

/**
 * 把 /fd 注册进 SillyTavern（优先新式 SlashCommand，回退旧式 registerSlashCommand）。
 * @param {object} options
 * @param {object} options.host 酒馆 host（提供 getContext()）
 * @param {object} [options.deps] 透传给 executeFdCommand 的依赖
 * @returns {boolean} 注册成功为 true；当前酒馆不支持斜杠指令时为 false（静默）。
 */
export function registerFdSlashCommands({ host, deps = {} } = {}) {
  try {
    const ctx = host?.getContext?.() || {};

    if (ctx.SlashCommandParser?.addCommandObject && ctx.SlashCommand?.fromProps) {
      const command = ctx.SlashCommand.fromProps({
        name: 'fd',
        helpString: t('slash.helpString'),
        callback: async (args) => (await executeFdCommand(args, deps)).text,
        unnamedArgumentList: [],
        returns: '发布到 Quick Reply 的纯文本摘要',
      });
      ctx.SlashCommandParser.addCommandObject(command);
      return true;
    }

    if (typeof ctx.registerSlashCommand === 'function') {
      ctx.registerSlashCommand(
        'fd',
        async (args) => (await executeFdCommand(args, deps)).text,
        `${APP_DISPLAY_NAME} 命令`,
      );
      return true;
    }

    return false;
  } catch (err) {
    reportError('slashCommands.register', err);
    return false;
  }
}
