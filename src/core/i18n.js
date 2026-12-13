/**
 * 集中式简体中文文案字典与极简 i18n 工具。
 *
 * 约定：
 * - 键名统一使用「域.子域.名称」的扁平点号格式（如 'mode.local.name'）。
 * - 插值占位符使用 {name} 形式，由 t(key, params) 完成替换。
 * - 本字典是增量收口：现有运行时文案暂不强制迁移，后续 UI 迭代可逐步改用 t()。
 */

import { recordDiagnostic } from './diagnostics.js';

export const ZH_CN = {
  // ---------- 通用 ----------
  'common.appName': 'Fate Director（命运导演）',
  'common.close': '关闭',
  'common.cancel': '取消',
  'common.confirm': '确认',
  'common.save': '保存',
  'common.retry': '重试',
  'common.copy': '复制',
  'common.copied': '已复制',
  'common.empty': '（暂无内容）',
  'common.loading': '加载中…',

  // ---------- 三种运行模式 ----------
  'mode.title': '运行模式',
  'mode.local.name': '纯本地零 API',
  'mode.local.desc': '只用本地词库与骰子驱动导演，不调用任何大模型接口，零延迟、零费用。',
  'mode.local.short': '纯本地',
  'mode.writer.name': '编剧 LLM 单核',
  'mode.writer.desc': '只让故事链总编剧走 LLM，日常微导演仍由本地引擎完成。',
  'mode.writer.short': '编剧单核',
  'mode.dual.name': '满血双核',
  'mode.dual.desc': '决策网关与总编剧双通道齐开，AI 判断和故事链规划全部启用。',
  'mode.dual.short': '双核',

  // ---------- 导演状态 ----------
  'director.state.label': '导演状态',
  'director.state.running': '运行中',
  'director.state.sleeping': '休眠中 · 剩 {turns} 轮',
  'director.state.paused': '已暂停',
  'director.state.idle': '待命中',

  // ---------- 通用状态与错误 ----------
  'status.ready': '就绪',
  'status.degraded': '已降级到本地',
  'error.network': '网络请求失败（Failed to fetch），请检查网络或接口地址。',
  'error.timeout': '请求超时，请稍后重试或调高超时时间。',
  'error.cors': '浏览器跨域（CORS）拦截，可在酒馆开启 /proxy/ 代理或改用 Connection Profile。',
  'error.noApi': '未配置可用的 API，请先在深度工作台填写接口信息。',
  'error.parse': '返回内容解析失败，已回退到本地模式。',
  'error.cancelled': '请求已取消。',
  'error.retryHint': '可稍后重试；连续失败会自动降级到本地引擎。',

  // ---------- 抽屉卡片 ----------
  'drawer.title': 'Fate Director（命运导演）',
  'drawer.subtitle': 'v3.0',
  'drawer.quick.microPanel': '打开微面板',
  'drawer.quick.workbench': '深度工作台',
  'drawer.quick.arcReview': '故事链审稿室',
  'drawer.quick.diagnostics': '查看诊断日志',
  'drawer.toggle': '命运导演总开关',
  'drawer.toggle.on': '已开启',
  'drawer.toggle.off': '已关闭',
  'drawer.errorBadge': '⚠ {count} 个错误',
  'drawer.errorBadge.none': '无错误',

  // ---------- 斜杠指令帮助 ----------
  'cmd.help.title': 'Fate Director 指令帮助',
  'cmd.help.roll': '/fd roll：立即掷一次命运骰（可带优/劣势与修正值）。',
  'cmd.help.draw': '/fd draw：立即抽一张日常卡并预览。',
  'cmd.help.arc': '/fd arc next|pause|resume|review：推进、暂停、恢复或审稿故事链。',
  'cmd.help.arc.next': '/fd arc next：推进到故事链下一节。',
  'cmd.help.arc.pause': '/fd arc pause：暂停故事链推进。',
  'cmd.help.arc.resume': '/fd arc resume：恢复故事链推进。',
  'cmd.help.arc.review': '/fd arc review：打开故事链审稿室。',
  'cmd.help.snooze': '/fd snooze <N>：休眠 N 轮后自动恢复（N=0 立即恢复）。',
  'cmd.help.status': '/fd status：查看运行模式、导演状态与本轮决策摘要。',
  'cmd.help.invalid': '无效的子命令：{sub}。可用：roll / draw / arc / snooze / status。',
  'cmd.arc.invalid': '无效的 arc 子命令：{sub}。可用：next / pause / resume / review。',

  // ---------- 决策透视（X-Ray） ----------
  'xray.title': '决策透视（X-Ray）',
  'xray.topCandidates': '最高分候选',
  'xray.candidateLine': '{rank}. {title} · {score} 分',
  'xray.sentinel': '静默哨兵：{reason}',
  'xray.sentinel.silent': '静默哨兵：本轮判定不插嘴',
  'xray.noise': '噪声扰动：{value}',
  'xray.noise.none': '噪声扰动：无',
  'xray.aggressiveness.title': '插嘴积极度',
  'xray.aggressiveness.eager': '积极',
  'xray.aggressiveness.balanced': '均衡',
  'xray.aggressiveness.reserved': '克制',
  'xray.aggressiveness.hint': '阈值为负时更容易插嘴：数值越小越积极，越大越克制。',

  // ---------- 深度工作台 ----------
  'workbench.title': '深度工作台',
  'workbench.group.basic': '基础运行',
  'workbench.group.appearance': '外观',
  'workbench.group.decision': '决策与导演',
  'workbench.group.arc': '故事链',
  'workbench.group.data': '数据与备份',
  'workbench.group.diagnostics': '诊断',
  'workbench.group.expertTuning': '专家网络调优',
  'workbench.group.advancedTuning': '高级调优',
  'workbench.action.importConfig': '导入配置',
  'workbench.action.exportConfig': '导出配置',
  'workbench.action.confirmOverrideApi': '确认覆盖外部接口',
  'workbench.action.clearLogs': '清空日志',
  'workbench.action.copyTroubleshootReport': '复制排障报告',

  // ---------- 设置抽屉（st/drawerSettings） ----------
  'drawer.state.running': '运行中',
  'drawer.state.sleeping': '休眠剩 {turns} 轮',
  'drawer.state.paused': '已暂停',
  'drawer.state.disabled': '已停用',
  'drawer.section.mode': '运行模式',
  'drawer.section.quick': '快捷入口',
  'drawer.mode.current': '当前：{name}',
  'drawer.mode.active': '当前',
  'drawer.topbar.capsule': '胶囊',
  'drawer.topbar.full': '完整',
  'drawer.footer.theme': '主题：{name}',
  'drawer.footer.topbar': '顶栏：{style}',
  'drawer.footer.topbarToggle': '点击切换顶栏样式（胶囊 ⇄ 完整）',

  // ---------- 斜杠指令（st/slashCommands） ----------
  'slash.helpString': '/fd roll | draw | arc | snooze | status · 命运导演指令',
  'slash.invalid': '无效的子命令：{sub}。可用：roll / draw / arc / snooze / status。',
  'slash.error': '指令「{sub}」执行失败，详情见诊断日志。',
  'slash.deps.missing': '指令依赖未就绪：缺少设置读取器。',
  'slash.roll.engineMissing': '掷骰引擎未就绪',
  'slash.roll.empty': '掷骰未产生结果',
  'slash.roll.stealth': '🎲 已预掷命运骰（无感暗骰，点数隐藏）',
  'slash.roll.visible': '🎲 {roll}/100 · {tier}',
  'slash.roll.visibleNoTier': '🎲 {roll}/100',
  'slash.roll.mode.adv': '优势',
  'slash.roll.mode.dis': '劣势',
  'slash.roll.mode.normal': '常规',
  'slash.roll.modeSuffix': ' · {mode}',
  'slash.roll.modifierSuffix': ' {modifier}',
  'slash.roll.intentSuffix': ' · 意图：{intent}',
  'slash.draw.engineMissing': '日常抽卡引擎未就绪',
  'slash.draw.empty': '当前没有可抽的日常卡',
  'slash.draw.staged': '🃏 已预抽：{title}',
  'slash.draw.blind': '已预抽（盲抽）',
  'slash.draw.untitled': '日常卡',
  'slash.arc.none': '当前没有进行中的故事链',
  'slash.arc.act': '第 {act} 幕',
  'slash.arc.node': '第 {node}/{total} 节',
  'slash.arc.paused': '暂停中',
  'slash.arc.nextMissing': '故事链推进器未就绪',
  'slash.arc.reviewMissing': '故事链审稿室未就绪',
  'slash.arc.reviewOpened': '📖 已打开故事链审稿室',
  'slash.snooze.set': '💤 已休眠 {turns} 轮',
  'slash.snooze.wake': '已立刻唤醒',
  'slash.snooze.hint': '用法：/fd snooze <N>（0–999 的整数，N=0 立即唤醒）。',
  'slash.status.header': '📋 Fate Director 状态',
  'slash.status.master': '总开关：{state}',
  'slash.status.on': '开',
  'slash.status.off': '关',
  'slash.status.daily': '日常：{state}',
  'slash.status.dailyPending': '日常：{state} · 待命卡：{title}',
  'slash.status.arc': '故事链：{summary}',
  'slash.status.arcNone': '无',
  'slash.status.arcSleeping': '休眠中',
  'slash.status.dice': '待命骰：{summary}',
  'slash.status.diceNone': '无',
  'slash.status.diceStealth': '暗骰',
  'slash.status.diceLine': '{mode} · 修正 {modifier} · 点数 {roll}',
  'slash.status.topbar': '顶栏样式：{style}',
  'slash.status.topbarCapsule': '胶囊',
  'slash.status.topbarFull': '完整',
};

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

/**
 * 按点号键取中文文案，并做 {name} 插值。
 * 缺键时返回安全兜底：params.fallback（若提供）或键名本身。
 * 任何异常输入都不会抛错。
 *
 * @param {string} key 字典键
 * @param {Record<string, unknown>} [params] 插值参数，可含 fallback
 * @returns {string}
 */
export function t(key, params = {}) {
  let lookupKey = '';
  try {
    lookupKey = key === null || key === undefined ? '' : String(key);
  } catch (err) {
    recordDiagnostic({ scope: 'i18n.t.key', level: 'debug', code: 'I18N_KEY_COERCE', message: err?.message || '文案键转换失败' });
    lookupKey = '';
  }

  try {
    const safeParams = params !== null && typeof params === 'object' ? params : {};
    const raw = hasOwn(ZH_CN, lookupKey) ? ZH_CN[lookupKey] : undefined;

    let template;
    if (raw !== null && raw !== undefined) {
      template = String(raw);
    } else if (hasOwn(safeParams, 'fallback') && safeParams.fallback !== undefined) {
      template = String(safeParams.fallback);
    } else {
      template = lookupKey;
    }

    return template.replace(/\{(\w+)\}/g, (whole, name) => {
      if (!hasOwn(safeParams, name) || safeParams[name] === undefined) return whole;
      return String(safeParams[name]);
    });
  } catch (err) {
    // 兜底：参数值转换异常时返回键名，保证 t() 永不抛错。
    recordDiagnostic({ scope: 'i18n.t', level: 'debug', code: 'I18N_INTERPOLATE', message: err?.message || '文案插值失败', detail: { key: lookupKey } });
    return lookupKey;
  }
}

/**
 * 判断字典中是否存在某个键（仅认自身属性）。
 *
 * @param {string} key 字典键
 * @returns {boolean}
 */
export function hasKey(key) {
  if (key === null || key === undefined) return false;
  try {
    return hasOwn(ZH_CN, String(key));
  } catch (err) {
    recordDiagnostic({ scope: 'i18n.hasKey', level: 'debug', code: 'I18N_KEY_COERCE', message: err?.message || '文案键转换失败' });
    return false;
  }
}
