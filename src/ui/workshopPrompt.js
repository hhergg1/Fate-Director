/**
 * 创意工坊 v1.4.0 · AI 扩充提示词生成器（纯函数，无 DOM / 无网络）。
 *
 * 只负责把「当前合并库的真实 ID / 词表名 / 域」与硬性写作规范拼成一段可直接粘贴给 AI 的规格提示词，
 * 让 AI 产出一个可被 workshopValidator.validatePack 接受的 FateWeavePack v1 JSON。
 * 注意：这里的「AI」只指扩充词库的生成器，与剧情引擎无关，不出现被禁止的旧文案。
 */
import { DOMAIN_OPTIONS } from './workshopEditorModal.js';

export const PACK_SCHEMA = 'fate_weave_pack_v1';

/** AI 扩充板块复选清单（与 FateWeavePack v1 的 daily / storyArc 字段一一对应）。 */
export const AI_PROMPT_SECTIONS = Object.freeze([
  { id: 'cards', group: 'daily', label: '日常卡（daily.cards）', hint: '具体可演的小事件，建议 15–45 字' },
  { id: 'slotTables', group: 'daily', label: '隔离词表（daily.slotTables）', hint: '表名 → 非空词条数组，供 {{slot:表名}} 引用' },
  { id: 'slots', group: 'daily', label: '槽位模板（daily.slots）', hint: '必须带 {{slot:表名}} 占位符' },
  { id: 'furnaces', group: 'daily', label: '灵感熔炉（daily.furnaces）', hint: '4 组 × 左右双栏：行动词 / 意象词，左右不重词' },
  { id: 'contrasts', group: 'daily', label: '错频对撞（daily.contrasts）', hint: '外壳 × 内核 + 触发说明' },
  { id: 'foreshadowings', group: 'daily', label: '分支伏笔（daily.foreshadowings）', hint: '轻埋前兆 + 正式落地 + 正向（温暖/喜剧/悬疑）或负向（暗涌发酵/露馅僵局/正面引爆）三分支' },
  { id: 'negatives', group: 'daily', label: '导演减法（daily.negatives）', hint: '防套路硬约束；不写字数限制 / 禁玩家措辞' },
  { id: 'vectors', group: 'daily', label: '18维引力向量（daily.vectors）', hint: 'F19 起自建维度，权重 0–10' },
  { id: 'customThemes', group: 'storyArc', label: '故事链题材（storyArc.customThemes）', hint: '必须含 P1/P2/P3/P4 相位；分布 25/30/25/20' },
  { id: 'themeCards', group: 'storyArc', label: '题材卡（storyArc.themeCards）', hint: '补挂到已有/自建题材的指定相位' },
  { id: 'storyVectors', group: 'storyArc', label: '14维镜头词条（storyArc.vectors）', hint: '自建维度 V15 起，或 Vxx_nnn 词条' },
  { id: 'skeletons', group: 'storyArc', label: '纯结构骨架（storyArc.skeletons）', hint: '1–8 拍，每拍含 phase / structuralTask / onionLockMode' },
  { id: 'blueprints', group: 'storyArc', label: '一键蓝图（storyArc.blueprints）', hint: '引用真实骨架 + 主材题材' },
  { id: 'twists', group: 'storyArc', label: '分阶段暗牌（storyArc.twists）', hint: 'two_stage 必须同时有 seedCue / revealCue' },
  { id: 'endingTones', group: 'storyArc', label: '尾声风味（storyArc.endingTones）', hint: 'tone_ 前缀自建尾声' },
  { id: 'gravityRefs', group: 'storyArc', label: '主轴参考（storyArc.gravityRefs）', hint: '长线母题 / 引力参照' },
]);

const DEFAULT_SELECTIONS = AI_PROMPT_SECTIONS.map((s) => s.id);

function arr(v) {
  return Array.isArray(v) ? v : [];
}

function shortList(list, max = 40) {
  return list.slice(0, max);
}

/** 收集当前合并库的真实参考（域、词表名、模块/骨架/题材/维度/尾声/暗牌 ID）。 */
export function collectPromptReference({ daily, storyArc, slotTables } = {}) {
  const d = daily && typeof daily === 'object' ? daily : {};
  const s = storyArc && typeof storyArc === 'object' ? storyArc : {};
  const modules = arr(d.modules).map((m) => ({ id: m.id, name: m.name || m.id, domain: m.domain || (m.domains || [])[0] || '' }));
  const themes = arr(s.modules || s.themes).map((t) => ({ id: t.id, name: t.name || t.id, domains: arr(t.domains) }));
  const dimensions = arr(s.dimensions).map((x) => ({ id: x.id, name: x.name || x.id, count: arr(x.vectors).length }));
  const skeletons = arr(s.skeletons).map((x) => ({ id: x.id, name: x.name || x.id, beats: arr(x.beats).length }));
  const blueprints = arr(s.blueprints).map((x) => ({ id: x.id, name: x.name || x.id, skeletonId: x.skeletonId || '' }));
  const twists = arr(s.twists).map((x) => ({ id: x.id, name: x.name || x.id, lifecycle: x.lifecycle || '' }));
  const endingTones = arr(s.endingTones).map((x) => ({ id: x.id, name: x.name || x.id }));
  const gravityRefs = arr(s.gravityReferences).map((x) => ({ id: x.id, name: x.groupName || x.name || x.id }));
  let tables = [];
  if (Array.isArray(slotTables)) {
    tables = slotTables.map((t) => (typeof t === 'string' ? t : t?.name)).filter(Boolean);
  } else {
    const banks = d.slotBanks || d.furnaceAndSlots?.slotBanks || {};
    tables = Object.keys(banks).filter((k) => arr(banks[k]).length > 0);
  }
  return { domains: DOMAIN_OPTIONS.map((x) => ({ id: x.id, label: x.label })), modules, themes, dimensions, skeletons, blueprints, twists, endingTones, gravityRefs, slotTables: tables };
}

function linesOf(list, render, max = 60) {
  const rows = shortList(list, max).map(render);
  if (list.length > max) rows.push(`… 其余 ${list.length - max} 项略（以合并库为准）`);
  return rows.join('\n');
}

function pickTone(ref) {
  return ref.endingTones[0]?.id || 'return_normal';
}

function pickModule(ref) {
  return ref.modules[0]?.id || 'life_friction';
}

function pickTheme(ref) {
  return ref.themes[0]?.id || 'M01';
}

function pickSkeleton(ref) {
  return ref.skeletons[0]?.id || 'sk_classic_4';
}

/**
 * 生成「AI 扩充规格提示词」。返回纯文本，通常直接复制进外部 AI 对话。
 * 示例 JSON 用真实库 ID 构造，保证可被 validatePack 接受。
 */
export function buildAiExpansionPrompt(options = {}) {
  const daily = options.daily && typeof options.daily === 'object' ? options.daily : {};
  const storyArc = options.storyArc && typeof options.storyArc === 'object' ? options.storyArc : {};
  const gs = options.gs || {};
  let slotTables = options.slotTables;
  if (!Array.isArray(slotTables)) {
    const names = new Set(Object.keys(daily.slotBanks || {}).filter((k) => arr((daily.slotBanks || {})[k]).length));
    const packs = gs?.workshop?.packs && typeof gs.workshop.packs === 'object' ? gs.workshop.packs : {};
    for (const pack of Object.values(packs)) {
      if (!pack || typeof pack !== 'object' || pack.enabled === false) continue;
      for (const k of Object.keys(pack?.daily?.slotTables || {})) names.add(k);
    }
    slotTables = [...names];
  }
  const ref = collectPromptReference({ daily, storyArc, slotTables });
  const rawSel = Array.isArray(options.selections) ? options.selections.filter((x) => AI_PROMPT_SECTIONS.some((s) => s.id === x)) : null;
  const selected = new Set(rawSel && rawSel.length ? rawSel : DEFAULT_SELECTIONS);
  const direction = String(options.direction ?? '').trim();
  const packId = String(options.packId || 'ai_custom_pack').trim().replace(/[^A-Za-z0-9_.-]/g, '_') || 'ai_custom_pack';
  const packName = String(options.packName || 'AI 扩充扩展包').trim() || 'AI 扩充扩展包';
  const perSection = Math.max(1, Math.min(12, Number(options.perSection) || 3));

  const dailySel = AI_PROMPT_SECTIONS.filter((s) => s.group === 'daily' && selected.has(s.id));
  const storySel = AI_PROMPT_SECTIONS.filter((s) => s.group === 'storyArc' && selected.has(s.id));

  // ---------- 示例包（只包含已勾选板块；自动补齐引用目标） ----------
  const exampleDay = {};
  const exampleStory = {};
  const useCustomTheme = storySel.length > 0;
  const useCustomSkeleton = selected.has('skeletons');
  const customThemeId = 'XM_example_arc';
  const customSkeletonId = 'sk_example_4';
  const toneId = pickTone(ref);
  const officialModuleId = pickModule(ref);
  const officialThemeId = pickTheme(ref);
  const officialSkeletonId = pickSkeleton(ref);
  const realTable = ref.slotTables[0] || '';

  if (dailySel.length > 0) {
    exampleDay.customModules = [
      { id: 'cm_example_nook', name: '示例：旧书角', icon: '📚', domains: ['life'], description: '只作为示例的自建日常大类，可替换为你的主题。', safeRandom: true, polarity: 'positive', audience: 'need_duo' },
    ];
  }
  if (selected.has('cards')) {
    exampleDay.cards = [
      { id: 'uc_example_1', moduleId: officialModuleId, title: '示例：把随口一句当真', text: '对方随口说了句「改天一起去」，你当场翻开日历问「改天是哪天」。', level: 'L1', intensity: 1, mood: '轻微较真', subtags: ['口是心非'], motifs: ['试探'], polarity: 'positive', audience: 'need_duo' },
      { id: 'uc_example_2', moduleId: 'cm_example_nook', title: '示例：把书签放错页', text: '你故意把对方夹在书里的书签往后挪了两页，等对方翻到那里愣住。', level: 'L1', intensity: 1, mood: '促狭', subtags: ['小动作'], motifs: ['逗弄'], polarity: 'positive', audience: 'need_duo' },
    ];
    if (!exampleDay.customModules) exampleDay.customModules = [{ id: 'cm_example_nook', name: '示例：旧书角', icon: '📚', domains: ['life'], description: '只作为示例的自建日常大类，可替换为你的主题。', safeRandom: true, polarity: 'positive', audience: 'need_duo' }];
  }
  if (selected.has('slotTables')) {
    exampleDay.slotTables = {
      示例暗号表: ['把茶杯挪开半寸', '用指节敲了两下桌面', '忽然压低声音', '把话头轻轻岔开'],
    };
  }
  const slotTableRef = selected.has('slotTables') ? '示例暗号表' : realTable;
  if (selected.has('slots')) {
    exampleDay.slots = [
      {
        id: 'sl_example_1',
        name: '示例：三段小暗涌',
        sentence: '因果式',
        domains: ['life'],
        allowSolo: true,
        template: `因「{{slot:${slotTableRef || '日常微触发'}}}」起了个小头，对方先是「{{slot:${slotTableRef || '活人毛边偏转'}}}」，最后落在「{{slot:${slotTableRef || '温软与轻快余韵'}}}」。`,
        polarity: 'positive',
        audience: 'solo_ok',
      },
    ];
  }
  if (selected.has('furnaces')) {
    exampleDay.furnaces = [
      {
        id: 'fu_example_1',
        name: '示例：茶室微动作',
        domains: ['life'],
        action: ['敲了敲杯沿', '把茶推过去', '低头吹了吹', '忽然停住', '用袖口擦了擦', '指尖点了点桌面', '把糖罐挪近', '抬眼看了下'],
        image: ['像一句没说出口的话', '杯口的热气', '午后斜进来的光', '桌上那道旧划痕', '窗外的半截车铃', '茶汤里晃动的影子', '纸页翻动的轻响', '空气里淡淡的甜'],
        actionGroups: ['G1', 'G1', 'G2', 'G2', 'G3', 'G3', 'G4', 'G4'],
        imageGroups: ['G1', 'G1', 'G2', 'G2', 'G3', 'G3', 'G4', 'G4'],
        polarity: 'positive',
        audience: 'need_duo',
      },
    ];
  }
  if (selected.has('contrasts')) {
    exampleDay.contrasts = [
      { id: 'dis_example_1', title: '示例：温柔外壳 × 冷硬内核', container: '温声细语地递上一杯热茶', payload: '用最轻的语气划清界限', cue: '表面在照顾对方，句尾却把退路一条条收走。', tags: [officialModuleId], domains: ['life'], polarity: 'positive', audience: 'need_duo' },
    ];
  }
  if (selected.has('foreshadowings')) {
    exampleDay.foreshadowings = [
      {
        id: 'seed_example_1',
        name: '示例：那封没寄出的信',
        minDelay: 2,
        maxDelay: 5,
        stage1: '收书时从扉页里滑出半截没贴邮票的信封，对方抢先把话岔开。',
        stage2: '信被重新摊在桌上，落款日期正好是两人闹别扭的那天。',
        branches: {
          warm: '把信折好塞回对方手里，只说了句「下次别写错地址」。',
          comedic: '信里其实只写了半页菜单，两人对着那半页纸笑了很久。',
          suspense: '信纸背面还有一行被涂掉的字，越擦越显出轮廓。',
        },
        domains: ['life'],
        polarity: 'positive',
        audience: 'need_duo',
      },
    ];
  }
  if (selected.has('negatives')) {
    exampleDay.negatives = [
      { id: 'sub_example_1', label: '示例：避免全员读心', symptomPrompt: '角色还没开口，对方就准确说出全部心事。', constraintText: '角色只能根据可见动作、语气与已有信息推断对方心思；推断可以出错，不能直接读心。', excludeModules: [], domains: ['life'], polarity: 'negative', audience: 'need_duo' },
    ];
  }
  if (selected.has('vectors')) {
  exampleDay.vectors = [{ id: 'F19', name: '示例：旧物突然回响', weight: 1, guide: '让一件被忽略的旧物件在本轮成为情绪触发点。', polarity: '*', audience: 'need_duo' }];
  }
  if (useCustomTheme) {
    exampleStory.customThemes = [
      {
        id: customThemeId,
        name: '示例：雨夜旧书店',
        intensity: 'tension',
        domains: ['life', 'romance'],
        allowSolo: true,
        description: '一场雨把人困在同一家旧书店，旧账与新意一起被翻出来。',
        phases: {
          P1: [
            { id: 'XM_example_arc_P1_001', phase: 'P1', text: '雨突然大起来，两人被迫挤进同一家旧书店的窄门檐下。' },
            { id: 'XM_example_arc_P1_002', phase: 'P1', text: '书架尽头传来一声轻响，像有人把什么东西碰落又立刻扶稳。' },
          ],
          P2: [
            { id: 'XM_example_arc_P2_001', phase: 'P2', text: '两人同时去够最上层那本书，指尖在书脊上碰到又都缩回。' },
            { id: 'XM_example_arc_P2_002', phase: 'P2', text: '店主随口提起旧事，把其中一人的名字和另一人的沉默连在一起。' },
            { id: 'XM_example_arc_P2_003', phase: 'P2', text: '雨声盖住了半句解释，只留下对方明显放慢的呼吸。' },
          ],
          P3: [
            { id: 'XM_example_arc_P3_001', phase: 'P3', text: '那封夹在书里的旧信被翻出来，落款日期让所有辩解都失去意义。' },
            { id: 'XM_example_arc_P3_002', phase: 'P3', text: '其中一人当着对方的面把旧书买下，又把它推回对方怀里。' },
          ],
          P4: [
            { id: 'XM_example_arc_P4_001', phase: 'P4', text: '雨停了，两人站在亮起灯的店里，谁也没先提刚才那页纸。' },
            { id: 'XM_example_arc_P4_002', phase: 'P4', text: '旧书被放进同一个纸袋，袋口系得比平时都慢。' },
          ],
        },
      },
    ];
  }
  if (selected.has('themeCards')) {
    exampleStory.themeCards = [
      { id: 'XM_example_arc_P2_004', moduleId: customThemeId, phase: 'P2', text: '有人把店里那只老座钟拨慢了三分钟，说这样雨就会晚一点停。' },
    ];
  }
  if (selected.has('storyVectors')) {
    exampleStory.vectors = [
      {
        id: 'V15',
        name: '示例：环境声与静默',
        phaseAffinity: ['P2', 'P3'],
        conflictTags: ['多人同场'],
        vectors: [
          { id: 'V15_001', text: '雨声忽然小了半拍，像给接下来的话让出位置。' },
          { id: 'V15_002', text: '旧座钟的秒针声在安静里变得格外清楚。' },
        ],
      },
    ];
  }
  if (selected.has('skeletons')) {
    exampleStory.skeletons = [
      {
        id: customSkeletonId,
        name: '示例：雨夜四拍',
        title: '雨夜四拍：困住 → 试探 → 翻旧 → 留白',
        fixedBeats: 4,
        rhythm: '困住 → 试探 → 翻旧 → 留白',
        defaultEndingTone: toneId,
        beats: [
          { beatIndex: 0, phase: 'P1', title: '困在同一处', structuralTask: '用一个外力把两人放进同一空间，并留下一个待解的小异样。', vectorAffinity: ['V01'], onionLockMode: 'full', isTwistAnchor: false },
          { beatIndex: 1, phase: 'P2', title: '旧事试探', structuralTask: '让旧事以具体物件或一句话露面，角色各自试探但不点破。', vectorAffinity: ['V03'], onionLockMode: 'full', isTwistAnchor: false },
          { beatIndex: 2, phase: 'P3', title: '翻到那一页', structuralTask: '正面回收前两拍埋下的旧物或旧事，推动一次不可逆的表态。', vectorAffinity: ['V05'], onionLockMode: 'half', isTwistAnchor: true },
          { beatIndex: 3, phase: 'P4', title: '雨停之后', structuralTask: '收束眼前主线，把余味落在具体动作或没说完的半句话上。', vectorAffinity: ['V08'], onionLockMode: 'off', isTwistAnchor: false },
        ],
      },
    ];
  }
  if (selected.has('blueprints')) {
    exampleStory.blueprints = [
      {
        id: 'bp_example_1',
        name: '示例：雨夜旧书店弧',
        skeletonId: useCustomSkeleton ? customSkeletonId : officialSkeletonId,
        themes: [{ id: useCustomTheme ? customThemeId : officialThemeId, primary: true }],
        recommendedTwistLifecycle: 'mid_ambush',
        defaultEndingTone: toneId,
      },
    ];
  }
  if (selected.has('twists')) {
    exampleStory.twists = [
      {
        id: 'tw_example_1',
        name: '示例：旧信不是写给对方的',
        lifecycle: 'two_stage',
        intensity: 'tension',
        allowSolo: false,
        seedCue: '旧信第一次露面时，信封上的称呼被手指压住了一半。',
        revealCue: '信被摊开，称呼完整露出的瞬间，两人对旧事的理解同时翻面。',
      },
    ];
  }
  if (selected.has('endingTones')) {
    exampleStory.endingTones = [
      { id: 'tone_example_1', name: '示例：雨停灯亮', icon: '🌙', cue: '雨停在最该说清楚的那一刻，留下一个具体动作和半句没说完的话。' },
    ];
  }
  if (selected.has('gravityRefs')) {
    exampleStory.gravityRefs = [
      { id: 'g_example_1', group: 'example', groupName: '示例主轴', text: '一件一直没被说破的旧事，总在雨天自己浮上来。' },
    ];
  }

  const example = { schema: PACK_SCHEMA, packId, name: packName, version: '1.0.0', author: 'AI 工坊助手', description: '由 AI 扩充提示词生成的可导入示例；请替换为你的主题内容。' };
  if (Object.keys(exampleDay).length) example.daily = exampleDay;
  if (Object.keys(exampleStory).length) example.storyArc = exampleStory;
  const exampleJson = JSON.stringify(example, null, 2);

  // ---------- 规范文本 ----------
  const selectedLabels = [...selected].map((id) => AI_PROMPT_SECTIONS.find((s) => s.id === id)?.label || id);
  const domainText = ref.domains.map((d) => `${d.id}（${d.label.replace(/^\S+\s*/, '')}）`).join(' / ');
  const themeMetaText = 'P1 起势埋钩带入主线（25%）、P2 加压拉扯放大张力（30%）、P3 正面回收引爆拐点（25%）、P4 收束余韵留白落定（20%）';
  const sectionGuide = [];
  if (selected.has('cards')) sectionGuide.push('- daily.cards[]：`{ id, moduleId, title, text, level: "L1"|"L2"|"L3", intensity: 1–3, mood, subtags: [], motifs: [], polarity: "positive"|"negative", audience: "solo_ok"|"need_duo"|"need_group" }`；`moduleId` 必须引用真实日常大类（下方模块 ID）或本包 `customModules` 的 `cm_` ID；`text` 必填；`polarity` 缺省继承所属模块，`audience` 缺省 `need_duo`。');
  if (selected.has('slotTables')) sectionGuide.push('- daily.slotTables{}：`{ "词表名": ["词条1", "词条2", ...] }`；表名 1–40 字且不要与官方 20 表重名（重名会按追加合并处理）；每条非空。');
  if (selected.has('slots')) sectionGuide.push('- daily.slots[]：`{ id, name, sentence, domains: [], allowSolo, template, polarity: "positive"|"negative"|"*", audience: "solo_ok"|"need_duo"|"need_group" }`；`template` 必填，必须用 `{{slot:表名}}` 引用下方「当前可用槽位词表名」或本包 `slotTables` 中的表，表名两侧不能有空格；`polarity` / `audience` 缺省为 `*` / `need_duo`。');
  if (selected.has('furnaces')) sectionGuide.push('- daily.furnaces[]：`{ id, name, domains: [], action: string[8–40], image: string[8–40], actionGroups: ["G1".."G4"], imageGroups: ["G1".."G4"], polarity: "positive"|"negative"|"*", audience: "solo_ok"|"need_duo"|"need_group" }`；4×4 左右双栏（G1–G4 各一组），左栏行动词、右栏意象词，左右与同栏都不得重复词；`polarity` / `audience` 缺省为 `*` / `need_duo`。');
  if (selected.has('contrasts')) sectionGuide.push('- daily.contrasts[]：`{ id, title, container, payload, cue, tags: [模块ID], domains: [], polarity: "positive"|"negative"|"*", audience: "solo_ok"|"need_duo"|"need_group" }`；`container` / `payload` / `cue` 必填，`tags` 可留空数组表示全部模块适用；`polarity` / `audience` 缺省为 `*` / `need_duo`。');
  if (selected.has('foreshadowings')) sectionGuide.push('- daily.foreshadowings[]：`{ id, name, minDelay, maxDelay, stage1, stage2, branches: { warm, comedic, suspense } | { ferment, stalemate, erupt }, domains: [], polarity: "positive"|"negative"|"*", audience: "solo_ok"|"need_duo"|"need_group" }`；`stage1`（轻埋）与 `stage2`（落地）必填；`minDelay` ≤ `maxDelay`；正向伏笔写 `warm/comedic/suspense`（温情顺滑/滑稽乌龙/轻悬念暗流），负面伏笔写 `ferment/stalemate/erupt`（暗涌发酵回收/露馅僵局回收/正面引爆回收），`*` 通用伏笔可六键全写；`polarity` / `audience` 缺省为 `*` / `need_duo`。');
  if (selected.has('negatives')) sectionGuide.push('- daily.negatives[]：`{ id, label, symptomPrompt, constraintText, excludeModules: [模块ID], domains: [], polarity: "positive"|"negative"|"*", audience: "solo_ok"|"need_duo"|"need_group" }`；`constraintText` 写具体可判定的剧情/行为限制，不写「不超过 N 字」或「禁止玩家…」等会与抢玩开关冲突的措辞；`polarity` / `audience` 缺省为 `*` / `need_duo`。');
  if (selected.has('vectors')) sectionGuide.push('- daily.vectors[]：`{ id: "F19" 起, name, weight: 0–10, guide, polarity: "positive"|"negative"|"*", audience: "solo_ok"|"need_duo"|"need_group" }`；F01–F18 为官方保留，自建从 F19 起且不得重复；`polarity` / `audience` 缺省为 `*` / `need_duo`。');
  if (selected.has('customThemes')) sectionGuide.push('- storyArc.customThemes[]：`{ id: "XM_xxx", name, intensity: "light"|"tension"|"intense", domains: [], allowSolo, description, phases: { P1: [{id, phase, text}], P2: [...], P3: [...], P4: [...] } }`；**P1/P2/P3/P4 四个相位必须同时存在**；内联卡 `id` 必须形如 `XM_xxx_P1_001`（`P1` 与相位桶一致，序号三位补零）。');
  if (selected.has('themeCards')) sectionGuide.push('- storyArc.themeCards[]：`{ id: "XM_xxx_P2_004", moduleId, phase: "P1"|"P2"|"P3"|"P4", text }`；`id` 形如 `XM_xxx_P2_004`，`moduleId` 必须是合并库已有题材或本包 `customThemes` 的 `XM_` ID；`phase` 必填。');
  if (selected.has('storyVectors')) sectionGuide.push('- storyArc.vectors[]：自建维度 `{ id: "V15" 起, name, phaseAffinity: ["P1".."P4"], conflictTags: [], vectors: [{ id: "V15_001", text }, ...] }`；或单条词条 `{ id: "Vxx_nnn", dimensionId: "Vxx", text }`（`V01`–`V14` 为官方维度，`V15`–`V99` 为自建维度）。');
  if (selected.has('skeletons')) sectionGuide.push('- storyArc.skeletons[]：`{ id: "sk_xxx", name, title, fixedBeats, rhythm, defaultEndingTone, beats: [{ beatIndex, phase, title, structuralTask, vectorAffinity: ["V01"], onionLockMode: "full"|"half"|"off", isTwistAnchor }] }`；`beats` 1–8 拍，`beatIndex` 从 0 起，`phase` 只能是 P1–P4。');
  if (selected.has('blueprints')) sectionGuide.push('- storyArc.blueprints[]：`{ id: "bp_xxx", name, skeletonId, themes: [{ id, primary: true }, ...], recommendedTwistLifecycle: "mid_ambush"|"two_stage"|"finale_encore", defaultEndingTone }`；`skeletonId` 必须引用真实骨架（官方或本包 `skeletons`），`themes` 至少一个 `primary: true` 且引用真实题材（官方或本包 `customThemes`）。');
  if (selected.has('twists')) sectionGuide.push('- storyArc.twists[]：`{ id: "tw_xxx", name, lifecycle: "mid_ambush"|"two_stage"|"finale_encore", intensity: "light"|"tension"|"intense", allowSolo, seedCue, revealCue }`；`two_stage` 必须同时提供 `seedCue` 与 `revealCue`，其它 lifecycle 至少提供 `revealCue`。');
  if (selected.has('endingTones')) sectionGuide.push('- storyArc.endingTones[]：`{ id: "tone_xxx", name, icon, cue }`；`tone_` 前缀自建。');
  if (selected.has('gravityRefs')) sectionGuide.push('- storyArc.gravityRefs[]：`{ id: "g_xxx", group, groupName, text }`；`text` 必填。');

  // ---------- 参考 ID ----------
  const refLines = [];
  refLines.push(`- 合法域（只能取这 4 个，禁止自造）：${domainText}`);
  refLines.push(`- 官方日常大类（${ref.modules.length}）：${linesOf(ref.modules, (m) => `${m.id}=${m.name}`)}`);
  refLines.push(`- 当前可用槽位词表名（${ref.slotTables.length}）：${ref.slotTables.length ? ref.slotTables.join('、') : '（无）'}`);
  refLines.push(`- 官方故事链题材（${ref.themes.length}）：${linesOf(ref.themes, (t) => `${t.id}=${t.name}`)}`);
  refLines.push(`- 官方镜头维度（${ref.dimensions.length}）：${linesOf(ref.dimensions, (x) => `${x.id}=${x.name}(${x.count}词)`)}`);
  refLines.push(`- 官方结构骨架（${ref.skeletons.length}）：${linesOf(ref.skeletons, (x) => `${x.id}=${x.name}(${x.beats}拍)`)}`);
  refLines.push(`- 官方一键蓝图（${ref.blueprints.length}）：${linesOf(ref.blueprints, (x) => `${x.id}=${x.name}→${x.skeletonId}`, 20)}`);
  refLines.push(`- 官方暗牌（${ref.twists.length}）：${linesOf(ref.twists, (x) => `${x.id}=${x.name}(${x.lifecycle})`, 20)}`);
  refLines.push(`- 官方尾声调 ID：${ref.endingTones.map((x) => x.id).join(' / ') || 'return_normal'}`);
  refLines.push(`- 官方主轴参考分组：${[...new Set(ref.gravityRefs.map((x) => x.name))].slice(0, 12).join(' / ') || '（以合并库为准）'}`);

  const directionBlock = direction ? `【本次主题方向】\n${direction}\n` : '【本次主题方向】\n（未指定方向：请围绕「日常烟火 × 关系暗涌」自拟一个有画面感的小主题，并保证每个板块的内容都围绕同一主题展开。）\n';

  return `你是一位熟悉 Fate & Weave（Fate Director）v1.4.0 词库结构的创意工坊作者。请严格按下面的规格，为我生成一个可直接导入「创意工坊 → 扩展包 & AI 制卡」的 FateWeavePack v1 JSON 扩展包。只输出 JSON，不要输出解释、前言或后记。

${directionBlock}
【本次需要生成的板块】（每个板块建议 ${perSection} 条左右；只生成勾选的板块，未勾选的字段不要出现在 JSON 里）
${selectedLabels.map((x) => `- ${x}`).join('\n')}

【硬性规范（违反会被导入预检拦截）】
1. 顶层必须严格为：\`schema: "${PACK_SCHEMA}"\`、\`packId: "${packId}"\`（仅字母/数字/下划线/点/连字符，不要用保留值 local_user_pack）、\`name\`、\`version: "1.0.0"\`，内容只放在 \`daily\` 与 \`storyArc\` 两个分区；不要添加未知顶层字段。
2. **0 字数限制**：不要在任何字段里写「不超过 N 字」「限 N 字」之类的字数约束；卡面正文以「能直接演出来」为准，日常卡/题材卡建议 15–45 字、软上限 55 字，避免稀释主模型注意力。
3. **0 影评空话**：禁止「命运的齿轮开始转动」「空气中弥漫着」「气氛瞬间凝固」「仿佛时间静止」「那一刻仿佛世界都安静了」这类抽象影评空话与总结式评价；改写成具体动作、停顿、表情、物件或局势变化。
4. **P1–P4 分布规范**：每个自建题材的 \`phases\` 必须同时包含 P1 / P2 / P3 / P4；各相位卡数按 25% / 30% / 25% / 20% 分布（总量少时至少 P1–P4 各 1 张，P2 可多 1 张）；8 字用途说明：${themeMetaText}。不要把所有卡都堆在 P1 或 P3。
5. **域必须真实合法**：\`domains\` 只能取 ${domainText}，不可自造域；不需要绑定时用数组 \`["life"]\` 等，不要写 \`"*"\`。
6. **槽位引用不能断链**：\`{{slot:表名}}\` 只能引用下方「当前可用槽位词表名」或本包 \`daily.slotTables\` 中定义的词表；表名两侧不能有空格，不能为空。引用了新表就必须同时提供该表且非空。
7. **ID 规则**：自建日常大类 \`cm_\` 前缀；日常卡建议 \`uc_\` 开头且唯一；槽位 \`sl_\`；熔炉 \`fu_\`；错频 \`dis_\`；伏笔 \`seed_\`；减法 \`sub_\`；叙事镜头 \`F19\` 起；故事题材 \`XM_\`（如 \`XM_rain_bookstore\`）；题材卡 \`XM_xxx_P2_004\`；镜头词条 \`Vxx_nnn\`；自建镜头维度 \`V15\` 起；骨架 \`sk_\`；蓝图 \`bp_\`；暗牌 \`tw_\`；尾声 \`tone_\`；主轴参考 \`g_\`。
8. **引用必须真实**：日常卡 \`moduleId\`、蓝图 \`skeletonId\` / \`themes[].id\`、主题卡 \`moduleId\` 只能引用下方真实 ID 或本包内自建 ID；蓝图 \`themes\` 至少一个 \`primary: true\`。
9. **输出格式**：只给一个 \`\`\`json ... \`\`\` 代码块；JSON 内不能有注释、尾逗号、未转义换行；字符串里不要出现未转义的英文双引号。

【各板块字段结构】
${sectionGuide.join('\n') || '- （未勾选任何板块；如需示例请至少勾选一个板块。）'}

【当前合并库参考（真实 ID，可直接引用）】
${refLines.join('\n')}

【FateWeavePack v1 精确 JSON 示例（可导入的合法结构；请替换为你自己的主题内容，保持字段形状不变）】
\`\`\`json
${exampleJson}
\`\`\`

请现在输出你的 FateWeavePack v1 JSON：`;
}

/** 从粘贴文本里提取 JSON（兼容 ```json 代码围栏与前后说明文字）。 */
export function extractPackJson(text) {
  let raw = String(text ?? '').replace(/^\uFEFF/, '').trim();
  if (!raw) return '';
  const fence = /```(?:json|JSON)?\s*([\s\S]*?)```/.exec(raw);
  if (fence && fence[1] && fence[1].trim()) raw = fence[1].trim();
  if (raw.startsWith('{') && raw.endsWith('}')) return raw;
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start >= 0 && end > start) return raw.slice(start, end + 1).trim();
  return raw;
}

export { DEFAULT_SELECTIONS as AI_PROMPT_DEFAULT_SELECTIONS };
