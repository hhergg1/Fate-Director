import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');

// v7.1：日常词库唯一 SSOT。全部终稿已无损整合进这一个文件，构建只读它。
const FILE_DAILY = path.join(ROOT, 'lexicon_daily_pure.md');
// 故事链 v2.0 词库唯一真相源：VN 向量 / 题材模块 / 结构骨架 / 蓝图 / 暗牌 / 尾声 / 主轴参考全部在此。
const FILE_STORY_LEXICON = path.join(ROOT, 'lexicon_story_arc_pure.md');

/** 故事链语义域与日常 v6.0 完全对齐；烈度三档与运行时 ARC_INTENSITIES 一致。 */
export const STORY_DOMAIN_IDS = ['life', 'romance', 'social', 'world'];
export const STORY_INTENSITY_IDS = ['light', 'tension', 'intense'];

/**
 * 按 `<!-- FD_SOURCE:xxx -->` 标记切出 v7.1 的完整终稿层。
 * 文件只保留 daily_v71_final 一个完整源段，不再叠加 v5/v6 历史层。
 */
function readDailyLayers() {
  const raw = fs.readFileSync(FILE_DAILY, 'utf8').replace(/\r\n/g, '\n');
  const layers = {};
  const re = /<!-- FD_SOURCE:([a-z0-9_]+) -->\n([\s\S]*?)\n<!-- \/FD_SOURCE:\1 -->/g;
  for (const match of raw.matchAll(re)) layers[match[1]] = match[2];
  if (!layers.daily_v71_final) throw new Error('lexicon_daily_pure.md 缺少 FD_SOURCE:daily_v71_final 段');
  return layers;
}

const DAILY_LAYERS = readDailyLayers();
/** 减法体检黑名单：禁止出现字数/篇幅/代写玩家视角等越权条款。 */
const FORBIDDEN_SUBTRACTION_RE = /(\d+\s*字|字数|篇幅|不超过.{0,4}字|玩家视角|代写玩家|禁止玩家)/;

// ---------- 故事链词库 v2.0（织布版）：解析 + 静态质检（唯一源：lexicon_story_arc_pure.md） ----------
export const STORY_PHASE_IDS = ['P1', 'P2', 'P3', 'P4'];
export const STORY_FAMILY_IDS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
export const STORY_ENDING_IDS = ['return_normal', 'open_hook', 'with_cost', 'aftershock'];
export const STORY_TWIST_LIFECYCLES = ['mid_ambush', 'two_stage', 'finale_encore'];
const STORY_SKELETON_IDS = [
  'sk_classic_4', 'sk_slow_tide_4', 'sk_confined_4', 'sk_onion_5', 'sk_double_peak_5',
  'sk_countdown_5', 'sk_chekhov_5', 'sk_rashomon_5', 'sk_trial_error_5', 'sk_sandbox',
];

/** “豆瓣影评式”空泛评价黑名单：命中即构建失败。 */
const STORY_FILLER_RE = /燃而不尬|赢得漂亮|高水准|名场面|足以照亮|喘息的机会|完美平衡|顶级|教科书级|堪称|影评|观众|读者|长线跑团|本格|社会派|公路电影|散文诗|新怪谈|都市传说|把笔墨|笔触|写足|令人拍案叫绝|令人啧啧称奇|回味无穷|酣畅淋漓|扣人心弦|赏心悦目|精彩纷呈|电影级|电影感|封神|绝了|后劲|回甘|甜度|高甜|上头|杀人于无形|长情笃定|暗糖|人间烟火|烟火气|滤镜|极致|完美|惊艳|丝滑|张力十足|高级感|氛围感|仪式感|治愈|松弛感|生命力|魅力|迷人|性感|慵懒|缱绻|缠绵|宠溺|戏剧张力|情感共鸣|化学反应|灵魂契合|完美无缺|十全十美|酣畅|淋漓尽致|丝丝入扣|层层递进|荡气回肠|余音绕梁|戳中|泪点|泪目|直击人心|心弦|心颤|心头一暖|暖到|甜到|酥到|苏到|燃爆|爽快|畅快|解压|令人|扣人心|引人入胜|满堂彩|全场哗然|震惊全场|惊艳全场/;
const STORY_NEUTRAL_RE = /(?:双方|两人|二人|两个人|双人)/;
const STORY_PHASE_SET = new Set(STORY_PHASE_IDS);
const STORY_DOMAIN_SET = new Set(STORY_DOMAIN_IDS);
const STORY_INTENSITY_SET = new Set(STORY_INTENSITY_IDS);
const STORY_TWIST_SET = new Set(STORY_TWIST_LIFECYCLES);
const STORY_ENDING_SET = new Set(STORY_ENDING_IDS);
const STORY_TIER_SET = new Set(['edge_tease', 'nsfw_play']);

function storyFail(message) {
  throw new Error(`故事链词库静态质检失败：${message}`);
}

function parseStoryBool(value, where) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (['true', '1', 'yes', '✅'].includes(raw)) return true;
  if (['false', '0', 'no', '❌'].includes(raw)) return false;
  storyFail(`${where} 布尔值非法：${value}`);
  return false;
}

function parseStoryList(value, { numeric = false, where = '' } = {}) {
  const raw = String(value ?? '').trim();
  if (!raw || raw === '—' || raw === '-') return [];
  return raw.split(/[,，]/).map((entry) => {
    const text = entry.trim();
    if (!text) return '';
    return numeric ? Number(text) : text;
  }).filter((entry) => entry !== '');
}

function parseStoryMetadataLine(line) {
  const match = String(line).trim().match(/^>\s*元数据：(.+)$/);
  if (!match) return null;
  const out = {};
  for (const part of match[1].split(/\s*｜\s*/)) {
    const idx = part.indexOf('=');
    if (idx < 1) storyFail(`元数据字段缺少 “=”：${part}`);
    out[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
  }
  return out;
}

function stripBackticks(value) {
  return String(value ?? '').replace(/`/g, '').trim();
}

function tableCells(line) {
  const trimmed = String(line).trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return null;
  return trimmed.slice(1, -1).split('|').map((cell) => cell.trim());
}

/** 解析 lexicon_story_arc_pure.md 全文（不做阈值断言，供 validateStoryLexicon 使用）。 */
export function parseStoryLexicon(raw) {
  const story = {
    version: '2.0',
    families: [],
    modules: [],
    dimensions: [],
    skeletons: [],
    blueprints: [],
    twists: [],
    endingTones: [],
    gravityReferences: [],
  };
  let section = '';
  let currentFamily = null;
  let currentModule = null;
  let currentPhase = null;
  let currentDimension = null;
  let currentSkeleton = null;
  let currentGravityGroup = null;
  let inModuleList = false;

  const sectionHeaders = [
    [/^## 一、/, 'dimensions'],
    [/^## 二、/, 'modules'],
    [/^## 三、/, 'skeletons'],
    [/^## 四、/, 'blueprints'],
    [/^## 五、/, 'twists'],
    [/^## 六、/, 'endingTones'],
    [/^## 七、/, 'gravity'],
  ];

  for (const rawLine of String(raw ?? '').replace(/\r\n/g, '\n').split('\n')) {
    const line = rawLine.replace(/\s+$/, '');
    if (/^## /.test(line)) {
      const found = sectionHeaders.find(([re]) => re.test(line));
      section = found ? found[1] : 'ignore';
      currentFamily = null;
      currentModule = null;
      currentPhase = null;
      currentDimension = null;
      currentSkeleton = null;
      currentGravityGroup = null;
      continue;
    }
    if (!section || section === 'ignore') continue;

    if (section === 'dimensions') {
      const heading = line.match(/^### (V\d{2}) · (.+)$/);
      if (heading) {
        currentDimension = { id: heading[1], name: heading[2].trim(), phaseAffinity: [], conflictTags: [], count: 0, vectors: [] };
        story.dimensions.push(currentDimension);
        continue;
      }
      const meta = parseStoryMetadataLine(line);
      if (meta && currentDimension) {
        if (meta.phaseAffinity !== undefined) currentDimension.phaseAffinity = parseStoryList(meta.phaseAffinity, { where: `${currentDimension.id}.phaseAffinity` });
        if (meta.conflictTags !== undefined) currentDimension.conflictTags = parseStoryList(meta.conflictTags, { where: `${currentDimension.id}.conflictTags` });
        continue;
      }
      const item = line.match(/^\d+\.\s+(.+)$/);
      if (item && currentDimension) {
        currentDimension.count += 1;
        currentDimension.vectors.push({
          id: `${currentDimension.id}_${String(currentDimension.count).padStart(3, '0')}`,
          text: item[1].trim(),
        });
      }
      continue;
    }

    if (section === 'modules') {
      const familyHeading = line.match(/^### ([A-H]) 家族 · (.+)$/);
      if (familyHeading) {
        currentFamily = { id: familyHeading[1], name: familyHeading[2].trim() };
        if (!story.families.some((entry) => entry.id === currentFamily.id)) story.families.push({ ...currentFamily });
        currentModule = null;
        currentPhase = null;
        continue;
      }
      const moduleHeading = line.match(/^#### (M\d{2}) · (.+)$/);
      if (moduleHeading) {
        currentModule = {
          id: moduleHeading[1],
          name: moduleHeading[2].trim(),
          family: currentFamily?.id || '',
          familyName: currentFamily?.name || '',
          intensity: '',
          domains: [],
          allowSolo: false,
          _phaseText: { P1: [], P2: [], P3: [], P4: [] },
        };
        currentPhase = null;
        story.modules.push(currentModule);
        continue;
      }
      const meta = parseStoryMetadataLine(line);
      if (meta && currentModule) {
        if (meta.family !== undefined) {
          currentModule.family = meta.family;
          const family = story.families.find((entry) => entry.id === currentModule.family);
          if (family) currentModule.familyName = family.name;
        }
        if (meta.intensity !== undefined) currentModule.intensity = meta.intensity;
        if (meta.domains !== undefined) currentModule.domains = parseStoryList(meta.domains, { where: `${currentModule.id}.domains` });
        if (meta.allowSolo !== undefined) currentModule.allowSolo = parseStoryBool(meta.allowSolo, `${currentModule.id}.allowSolo`);
        if (meta.tier !== undefined) currentModule.tier = meta.tier;
        if (meta.soloOnly !== undefined) currentModule.soloOnly = parseStoryBool(meta.soloOnly, `${currentModule.id}.soloOnly`);
        if (meta.conflictTags !== undefined) currentModule.conflictTags = parseStoryList(meta.conflictTags, { where: `${currentModule.id}.conflictTags` });
        continue;
      }
      const phaseHeading = line.match(/^\*\*【(P[1-4]) · [^*]+】\*\*$/);
      if (phaseHeading && currentModule) {
        currentPhase = phaseHeading[1];
        continue;
      }
      const item = line.match(/^\d+\.\s+(.+)$/);
      if (item && currentModule && currentPhase) {
        currentModule._phaseText[currentPhase].push(item[1].trim());
      }
      continue;
    }

    if (section === 'skeletons') {
      const heading = line.match(/^### (sk_[a-z0-9_]+) · (.+)$/);
      if (heading) {
        currentSkeleton = {
          id: heading[1],
          name: heading[2].trim(),
          title: heading[2].trim(),
          fixedBeats: null,
          rhythm: '',
          defaultEndingTone: '',
          beats: [],
          editable: false,
        };
        story.skeletons.push(currentSkeleton);
        continue;
      }
      const meta = parseStoryMetadataLine(line);
      if (meta && currentSkeleton) {
        if (meta.fixedBeats !== undefined) {
          currentSkeleton.fixedBeats = /^\d+$/.test(meta.fixedBeats) ? Number(meta.fixedBeats) : meta.fixedBeats;
        }
        if (meta.rhythm !== undefined) currentSkeleton.rhythm = meta.rhythm;
        if (meta.defaultEndingTone !== undefined) currentSkeleton.defaultEndingTone = meta.defaultEndingTone;
        if (meta.editable !== undefined) currentSkeleton.editable = parseStoryBool(meta.editable, `${currentSkeleton.id}.editable`);
        continue;
      }
      const cells = tableCells(line);
      if (cells && currentSkeleton && cells.length === 7 && /^\d+$/.test(cells[0])) {
        currentSkeleton.beats.push({
          beatIndex: Number(cells[0]),
          phase: cells[1],
          title: cells[2],
          structuralTask: cells[3],
          vectorAffinity: parseStoryList(cells[4], { where: `${currentSkeleton.id}.vectorAffinity` }),
          onionLockMode: cells[5],
          isTwistAnchor: parseStoryBool(cells[6], `${currentSkeleton.id}.isTwistAnchor`),
        });
      }
      continue;
    }

    if (section === 'blueprints') {
      const cells = tableCells(line);
      if (!cells || cells.length !== 7) continue;
      const id = stripBackticks(cells[0]);
      if (!/^bp_\d{2}$/.test(id)) continue;
      const primary = parseStoryList(stripBackticks(cells[3]), { where: `${id}.primary` });
      const spice = parseStoryList(stripBackticks(cells[4]), { where: `${id}.spice` });
      story.blueprints.push({
        id,
        name: cells[1],
        skeletonId: stripBackticks(cells[2]),
        themes: [
          ...primary.map((themeId) => ({ id: themeId, primary: true })),
          ...spice.map((themeId) => ({ id: themeId, primary: false })),
        ],
        recommendedTwistLifecycle: stripBackticks(cells[5]),
        defaultEndingTone: stripBackticks(cells[6]),
      });
      continue;
    }

    if (section === 'twists') {
      const cells = tableCells(line);
      if (!cells || cells.length !== 7) continue;
      const id = stripBackticks(cells[0]);
      if (!/^tw_\d{2}$/.test(id)) continue;
      const seedRaw = cells[5] === '—' || cells[5] === '-' ? '' : cells[5];
      story.twists.push({
        id,
        name: cells[1],
        lifecycle: stripBackticks(cells[2]),
        intensity: stripBackticks(cells[3]),
        allowSolo: parseStoryBool(cells[4], `${id}.allowSolo`),
        seedCue: seedRaw || null,
        revealCue: cells[6],
      });
      continue;
    }

    if (section === 'endingTones') {
      const cells = tableCells(line);
      if (!cells || cells.length !== 4) continue;
      const id = stripBackticks(cells[0]);
      if (!STORY_ENDING_IDS.includes(id)) continue;
      story.endingTones.push({ id, name: cells[1], icon: cells[2], cue: cells[3] });
      continue;
    }

    if (section === 'gravity') {
      const heading = line.match(/^### ([a-z][a-z0-9_]*) · (.+)$/);
      if (heading) {
        currentGravityGroup = { id: heading[1], name: heading[2].trim() };
        continue;
      }
      const cells = tableCells(line);
      if (!cells || cells.length !== 2 || !currentGravityGroup) continue;
      const id = stripBackticks(cells[0]);
      if (!/^g_\d{2}$/.test(id)) continue;
      story.gravityReferences.push({ id, group: currentGravityGroup.id, groupName: currentGravityGroup.name, text: cells[1] });
    }
  }

  for (const mod of story.modules) {
    const phases = {};
    let total = 0;
    for (const phase of STORY_PHASE_IDS) {
      const texts = mod._phaseText[phase];
      phases[phase] = texts.map((text, idx) => ({
        id: `${mod.id}_${phase}_${String(idx + 1).padStart(3, '0')}`,
        phase,
        text,
      }));
      total += phases[phase].length;
    }
    mod.phases = phases;
    mod.count = total;
    delete mod._phaseText;
  }
  for (const dim of story.dimensions) dim.count = dim.vectors.length;

  return story;
}

function assertStoryCleanText(text, where) {
  if (typeof text !== 'string' || text.trim().length === 0) storyFail(`${where} 文案为空`);
  if (STORY_FILLER_RE.test(text)) storyFail(`${where} 命中影评废话黑名单：${text}`);
  if (STORY_NEUTRAL_RE.test(text)) storyFail(`${where} 仍有非中性措辞：${text}`);
}

/** 深度静态质检：任何数量 / 引用 / 枚举 / 黑名单 / 中性化 / 重复 ID 问题都直接抛错。 */
export function validateStoryLexicon(input) {
  if (!input || typeof input !== 'object') storyFail('解析结果为空');
  const story = input;
  const families = Array.isArray(story.families) ? story.families : [];
  const modules = Array.isArray(story.modules) ? story.modules : [];
  const dimensions = Array.isArray(story.dimensions) ? story.dimensions : [];
  const skeletons = Array.isArray(story.skeletons) ? story.skeletons : [];
  const blueprints = Array.isArray(story.blueprints) ? story.blueprints : [];
  const twists = Array.isArray(story.twists) ? story.twists : [];
  const endingTones = Array.isArray(story.endingTones) ? story.endingTones : [];
  const gravityReferences = Array.isArray(story.gravityReferences) ? story.gravityReferences : [];

  const familyById = new Map();
  if (families.length !== STORY_FAMILY_IDS.length) storyFail(`家族数量异常：${families.length}（期望 ${STORY_FAMILY_IDS.length}）`);
  for (const [idx, id] of STORY_FAMILY_IDS.entries()) {
    const family = families[idx];
    if (!family || family.id !== id) storyFail(`家族顺序异常：第 ${idx + 1} 个应为 ${id}`);
    if (typeof family.name !== 'string' || !family.name.trim()) storyFail(`家族 ${id} 名称为空`);
    if (familyById.has(id)) storyFail(`家族重复：${id}`);
    familyById.set(id, family.name.trim());
  }

  if (modules.length !== 37) storyFail(`题材模块数量异常：${modules.length}（期望 37）`);
  const moduleById = new Map();
  const moduleCardIds = new Set();
  for (let i = 0; i < 37; i += 1) {
    const expectedId = `M${String(i + 1).padStart(2, '0')}`;
    const mod = modules[i];
    if (!mod || mod.id !== expectedId) storyFail(`模块顺序异常：第 ${i + 1} 个应为 ${expectedId}`);
    if (moduleById.has(mod.id)) storyFail(`模块重复：${mod.id}`);
    if (typeof mod.name !== 'string' || !mod.name.trim()) storyFail(`模块 ${mod.id} 名称为空`);
    if (!familyById.has(mod.family)) storyFail(`模块 ${mod.id} 家族非法：${mod.family}`);
    if (mod.familyName !== familyById.get(mod.family)) storyFail(`模块 ${mod.id} familyName 不一致`);
    if (!STORY_INTENSITY_SET.has(mod.intensity)) storyFail(`模块 ${mod.id} 烈度非法：${mod.intensity}`);
    if (!Array.isArray(mod.domains) || mod.domains.length === 0) storyFail(`模块 ${mod.id} 缺少语义域`);
    if (new Set(mod.domains).size !== mod.domains.length) storyFail(`模块 ${mod.id} 语义域重复`);
    for (const domain of mod.domains) {
      if (!STORY_DOMAIN_SET.has(domain)) storyFail(`模块 ${mod.id} 语义域非法：${domain}`);
    }
    if (typeof mod.allowSolo !== 'boolean') storyFail(`模块 ${mod.id} allowSolo 非布尔`);
    if (mod.soloOnly !== undefined && typeof mod.soloOnly !== 'boolean') storyFail(`模块 ${mod.id} soloOnly 非布尔`);
    if (mod.tier !== undefined && !STORY_TIER_SET.has(mod.tier)) storyFail(`模块 ${mod.id} tier 非法：${mod.tier}`);
    if (mod.conflictTags !== undefined && (!Array.isArray(mod.conflictTags) || mod.conflictTags.some((tag) => typeof tag !== 'string' || !tag))) {
      storyFail(`模块 ${mod.id} conflictTags 非法`);
    }
    if (!mod.phases || typeof mod.phases !== 'object') storyFail(`模块 ${mod.id} 缺少 phases`);
    const phaseCounts = {};
    let count = 0;
    for (const phase of STORY_PHASE_IDS) {
      const cards = mod.phases[phase];
      if (!Array.isArray(cards) || cards.length === 0) storyFail(`模块 ${mod.id} 的 ${phase} 桶为空`);
      phaseCounts[phase] = cards.length;
      for (const [idx, card] of cards.entries()) {
        const expectedCardId = `${mod.id}_${phase}_${String(idx + 1).padStart(3, '0')}`;
        if (!card || card.id !== expectedCardId) storyFail(`模块 ${mod.id} 卡 ID 异常：${card?.id}`);
        if (card.phase !== phase) storyFail(`模块 ${mod.id} 卡 ${card.id} phase 不一致`);
        assertStoryCleanText(card.text, `模块 ${mod.id} ${phase}#${idx + 1}`);
        if (moduleCardIds.has(card.id)) storyFail(`故事链卡 ID 重复：${card.id}`);
        moduleCardIds.add(card.id);
        count += 1;
      }
    }
    if (count !== mod.count) storyFail(`模块 ${mod.id} count 不一致：${mod.count} != ${count}`);
    if (mod.id <= 'M31') {
      if (count < 55 || count > 65) storyFail(`模块 ${mod.id} 清洗后条数 ${count} 不在 55–65`);
    } else {
      if (count !== 40) storyFail(`模块 ${mod.id} 应为 40 条，实际 ${count}`);
      if (phaseCounts.P1 !== 10 || phaseCounts.P2 !== 14 || phaseCounts.P3 !== 10 || phaseCounts.P4 !== 6) {
        storyFail(`模块 ${mod.id} 相位分布应为 10/14/10/6，实际 ${JSON.stringify(phaseCounts)}`);
      }
    }
    moduleById.set(mod.id, mod);
  }

  if (dimensions.length !== 14) storyFail(`向量维度数量异常：${dimensions.length}（期望 14）`);
  const dimensionById = new Map();
  const vectorCardIds = new Set();
  for (let i = 0; i < 14; i += 1) {
    const expectedId = `V${String(i + 1).padStart(2, '0')}`;
    const dim = dimensions[i];
    if (!dim || dim.id !== expectedId) storyFail(`向量维度顺序异常：第 ${i + 1} 个应为 ${expectedId}`);
    if (dimensionById.has(dim.id)) storyFail(`向量维度重复：${dim.id}`);
    if (typeof dim.name !== 'string' || !dim.name.trim()) storyFail(`向量维度 ${dim.id} 名称为空`);
    if (!Array.isArray(dim.phaseAffinity) || dim.phaseAffinity.length === 0) storyFail(`向量维度 ${dim.id} 缺少 phaseAffinity`);
    if (new Set(dim.phaseAffinity).size !== dim.phaseAffinity.length) storyFail(`向量维度 ${dim.id} phaseAffinity 重复`);
    for (const phase of dim.phaseAffinity) {
      if (!STORY_PHASE_SET.has(phase)) storyFail(`向量维度 ${dim.id} phaseAffinity 非法：${phase}`);
    }
    if (!Array.isArray(dim.conflictTags) || dim.conflictTags.length === 0 || dim.conflictTags.some((tag) => typeof tag !== 'string' || !tag)) {
      storyFail(`向量维度 ${dim.id} conflictTags 非法`);
    }
    if (dim.id === 'V12' && (dim.phaseAffinity.length !== 1 || dim.phaseAffinity[0] !== 'P4')) {
      storyFail('V12 必须仅限 P4，严禁进入 P1–P3');
    }
    const expectedCount = i < 12 ? 100 : 50;
    if (!Array.isArray(dim.vectors) || dim.vectors.length !== expectedCount) {
      storyFail(`向量维度 ${dim.id} 条数异常：${dim.vectors?.length}（期望 ${expectedCount}）`);
    }
    if (dim.count !== expectedCount) storyFail(`向量维度 ${dim.id} count 不一致`);
    for (const [idx, vector] of dim.vectors.entries()) {
      const expectedVectorId = `${dim.id}_${String(idx + 1).padStart(3, '0')}`;
      if (!vector || vector.id !== expectedVectorId) storyFail(`向量 ID 异常：${vector?.id}`);
      assertStoryCleanText(vector.text, `维度 ${dim.id}#${idx + 1}`);
      if (vectorCardIds.has(vector.id)) storyFail(`向量 ID 重复：${vector.id}`);
      vectorCardIds.add(vector.id);
    }
    dimensionById.set(dim.id, dim);
  }

  if (skeletons.length !== STORY_SKELETON_IDS.length) storyFail(`结构骨架数量异常：${skeletons.length}（期望 ${STORY_SKELETON_IDS.length}）`);
  const skeletonById = new Map();
  for (const [idx, expectedId] of STORY_SKELETON_IDS.entries()) {
    const sk = skeletons[idx];
    if (!sk || sk.id !== expectedId) storyFail(`结构骨架顺序异常：第 ${idx + 1} 个应为 ${expectedId}`);
    if (skeletonById.has(sk.id)) storyFail(`结构骨架重复：${sk.id}`);
    if (!sk.name || sk.title !== sk.name) storyFail(`结构骨架 ${sk.id} name/title 不一致或为空`);
    if (!sk.rhythm) storyFail(`结构骨架 ${sk.id} 缺少 rhythm`);
    if (!STORY_ENDING_SET.has(sk.defaultEndingTone)) storyFail(`结构骨架 ${sk.id} 默认尾声非法：${sk.defaultEndingTone}`);
    if (!Array.isArray(sk.beats) || sk.beats.length === 0) storyFail(`结构骨架 ${sk.id} 缺少 beats`);
    const isSandbox = sk.id === 'sk_sandbox';
    if (isSandbox) {
      if (sk.fixedBeats !== '2-8') storyFail('sk_sandbox 的 fixedBeats 必须为 "2-8"');
      if (sk.editable !== true) storyFail('sk_sandbox 必须 editable=true');
      if (sk.beats.length < 2 || sk.beats.length > 8) storyFail('sk_sandbox 节数应在 2–8');
    } else {
      if (![4, 5].includes(sk.fixedBeats)) storyFail(`结构骨架 ${sk.id} 固定节数必须为 4 或 5`);
      if (sk.beats.length !== sk.fixedBeats) storyFail(`结构骨架 ${sk.id} 节数 ${sk.beats.length} 与 fixedBeats=${sk.fixedBeats} 不符`);
      if (sk.editable === true) storyFail(`结构骨架 ${sk.id} 不应可编辑`);
    }
    let anchorCount = 0;
    for (const [beatIdx, beat] of sk.beats.entries()) {
      if (beat.beatIndex !== beatIdx + 1) storyFail(`结构骨架 ${sk.id} 节序号异常`);
      if (!STORY_PHASE_SET.has(beat.phase)) storyFail(`结构骨架 ${sk.id} beat ${beat.beatIndex} phase 非法`);
      assertStoryCleanText(beat.title, `结构骨架 ${sk.id} beat ${beat.beatIndex} title`);
      assertStoryCleanText(beat.structuralTask, `结构骨架 ${sk.id} beat ${beat.beatIndex} task`);
      if (!Array.isArray(beat.vectorAffinity) || beat.vectorAffinity.length === 0) storyFail(`结构骨架 ${sk.id} beat ${beat.beatIndex} 缺少向量亲和`);
      if (new Set(beat.vectorAffinity).size !== beat.vectorAffinity.length) storyFail(`结构骨架 ${sk.id} beat ${beat.beatIndex} 向量亲和重复`);
      for (const vectorId of beat.vectorAffinity) {
        const dim = dimensionById.get(vectorId);
        if (!dim) storyFail(`结构骨架 ${sk.id} beat ${beat.beatIndex} 引用了不存在的向量：${vectorId}`);
        if (!dim.phaseAffinity.includes(beat.phase)) {
          storyFail(`结构骨架 ${sk.id} beat ${beat.beatIndex}（${beat.phase}）的向量 ${vectorId} 相位亲和非法（${dim.phaseAffinity.join('/')}）`);
        }
      }
      if (!['full', 'half', 'off'].includes(beat.onionLockMode)) storyFail(`结构骨架 ${sk.id} beat ${beat.beatIndex} 剥洋葱锁非法`);
      if (typeof beat.isTwistAnchor !== 'boolean') storyFail(`结构骨架 ${sk.id} beat ${beat.beatIndex} isTwistAnchor 非布尔`);
      if (beat.isTwistAnchor) anchorCount += 1;
    }
    if (!isSandbox && anchorCount !== 1) storyFail(`结构骨架 ${sk.id} 应恰有一个暗牌锚点，实际 ${anchorCount}`);
    if (isSandbox && anchorCount > 1) storyFail('sk_sandbox 至多一个暗牌锚点');
    skeletonById.set(sk.id, sk);
  }

  if (blueprints.length !== 28) storyFail(`一键蓝图数量异常：${blueprints.length}（期望 28）`);
  const blueprintIds = new Set();
  for (const [idx, bp] of blueprints.entries()) {
    const expectedId = `bp_${String(idx + 1).padStart(2, '0')}`;
    if (!bp || bp.id !== expectedId) storyFail(`一键蓝图顺序异常：第 ${idx + 1} 个应为 ${expectedId}`);
    if (blueprintIds.has(bp.id)) storyFail(`一键蓝图重复：${bp.id}`);
    if (!bp.name) storyFail(`一键蓝图 ${bp.id} 缺少名称`);
    if (!skeletonById.has(bp.skeletonId)) storyFail(`一键蓝图 ${bp.id} 引用了不存在的骨架：${bp.skeletonId}`);
    if (!Array.isArray(bp.themes) || bp.themes.length < 1 || bp.themes.length > 5) storyFail(`一键蓝图 ${bp.id} 题材数量应为 1–5`);
    const themeIds = new Set();
    let primaryCount = 0;
    for (const theme of bp.themes) {
      if (!theme || !moduleById.has(theme.id)) storyFail(`一键蓝图 ${bp.id} 引用了不存在的题材：${theme?.id}`);
      if (themeIds.has(theme.id)) storyFail(`一键蓝图 ${bp.id} 题材重复：${theme.id}`);
      if (typeof theme.primary !== 'boolean') storyFail(`一键蓝图 ${bp.id} 题材 primary 非布尔`);
      if (theme.primary) primaryCount += 1;
      themeIds.add(theme.id);
    }
    if (primaryCount < 1 || primaryCount > 2) storyFail(`一键蓝图 ${bp.id} 主核题材应为 1–2 个`);
    if (!STORY_TWIST_SET.has(bp.recommendedTwistLifecycle)) storyFail(`一键蓝图 ${bp.id} 推荐暗牌非法`);
    if (!STORY_ENDING_SET.has(bp.defaultEndingTone)) storyFail(`一键蓝图 ${bp.id} 默认尾声非法`);
    blueprintIds.add(bp.id);
  }

  if (twists.length !== 16) storyFail(`暗牌突变器数量异常：${twists.length}（期望 16）`);
  const twistIds = new Set();
  const twistLifecycles = new Set();
  for (const [idx, tw] of twists.entries()) {
    const expectedId = `tw_${String(idx + 1).padStart(2, '0')}`;
    if (!tw || tw.id !== expectedId) storyFail(`暗牌突变器顺序异常：第 ${idx + 1} 个应为 ${expectedId}`);
    if (twistIds.has(tw.id)) storyFail(`暗牌突变器重复：${tw.id}`);
    if (!tw.name) storyFail(`暗牌突变器 ${tw.id} 缺少名称`);
    if (!STORY_TWIST_SET.has(tw.lifecycle)) storyFail(`暗牌突变器 ${tw.id} 生命周期非法`);
    if (!STORY_INTENSITY_SET.has(tw.intensity)) storyFail(`暗牌突变器 ${tw.id} 烈度非法`);
    if (typeof tw.allowSolo !== 'boolean') storyFail(`暗牌突变器 ${tw.id} allowSolo 非布尔`);
    const hasSeed = typeof tw.seedCue === 'string' && tw.seedCue.trim().length > 0;
    if (tw.lifecycle === 'two_stage' && !hasSeed) storyFail(`two_stage 暗牌 ${tw.id} 缺少 seedCue`);
    if (tw.lifecycle !== 'two_stage' && tw.seedCue !== null) storyFail(`非 two_stage 暗牌 ${tw.id} 不应包含 seedCue`);
    if (hasSeed) assertStoryCleanText(tw.seedCue, `暗牌 ${tw.id} seedCue`);
    assertStoryCleanText(tw.revealCue, `暗牌 ${tw.id} revealCue`);
    twistIds.add(tw.id);
    twistLifecycles.add(tw.lifecycle);
  }
  for (const lifecycle of STORY_TWIST_LIFECYCLES) {
    if (!twistLifecycles.has(lifecycle)) storyFail(`暗牌突变器缺少生命周期类型：${lifecycle}`);
  }

  if (endingTones.length !== STORY_ENDING_IDS.length) storyFail(`尾声风味数量异常：${endingTones.length}（期望 4）`);
  const endingIds = new Set();
  for (const [idx, tone] of endingTones.entries()) {
    const expectedId = STORY_ENDING_IDS[idx];
    if (!tone || tone.id !== expectedId) storyFail(`尾声风味顺序异常：第 ${idx + 1} 个应为 ${expectedId}`);
    if (endingIds.has(tone.id)) storyFail(`尾声风味重复：${tone.id}`);
    if (!tone.name) storyFail(`尾声风味 ${tone.id} 缺少名称`);
    if (!tone.icon) storyFail(`尾声风味 ${tone.id} 缺少图标`);
    assertStoryCleanText(tone.cue, `尾声风味 ${tone.id} cue`);
    endingIds.add(tone.id);
  }

  if (gravityReferences.length !== 24) storyFail(`主轴参考池数量异常：${gravityReferences.length}（期望 24）`);
  const gravityIds = new Set();
  const gravityTexts = new Set();
  const gravityGroups = new Map();
  for (const [idx, ref] of gravityReferences.entries()) {
    const expectedId = `g_${String(idx + 1).padStart(2, '0')}`;
    if (!ref || ref.id !== expectedId) storyFail(`主轴参考顺序异常：第 ${idx + 1} 个应为 ${expectedId}`);
    if (gravityIds.has(ref.id)) storyFail(`主轴参考 ID 重复：${ref.id}`);
    if (!ref.group || !ref.groupName) storyFail(`主轴参考 ${ref.id} 缺少分组`);
    assertStoryCleanText(ref.text, `主轴参考 ${ref.id}`);
    if (gravityTexts.has(ref.text)) storyFail(`主轴参考文案重复：${ref.text}`);
    gravityTexts.add(ref.text);
    gravityIds.add(ref.id);
    if (!gravityGroups.has(ref.group)) gravityGroups.set(ref.group, { name: ref.groupName, count: 0 });
    const group = gravityGroups.get(ref.group);
    if (group.name !== ref.groupName) storyFail(`主轴参考分组 ${ref.group} 名称不一致`);
    group.count += 1;
  }
  if (gravityGroups.size !== 4) storyFail(`主轴参考应分为 4 组，实际 ${gravityGroups.size}`);
  for (const [groupId, group] of gravityGroups.entries()) {
    if (group.count !== 6) storyFail(`主轴参考分组 ${groupId} 应为 6 条，实际 ${group.count}`);
  }

  const globalIds = new Set();
  for (const id of [
    ...moduleCardIds,
    ...vectorCardIds,
    ...skeletons.map((sk) => sk.id),
    ...blueprints.map((bp) => bp.id),
    ...twists.map((tw) => tw.id),
    ...endingTones.map((tone) => tone.id),
    ...gravityReferences.map((ref) => ref.id),
  ]) {
    if (globalIds.has(id)) storyFail(`故事链资产 ID 重复：${id}`);
    globalIds.add(id);
  }

  return {
    version: '2.0',
    families: families.map((family) => ({ id: family.id, name: family.name.trim() })),
    modules,
    dimensions,
    skeletons,
    blueprints,
    twists,
    endingTones,
    gravityReferences,
  };
}

export function buildStoryLexiconAssets(raw = fs.readFileSync(FILE_STORY_LEXICON, 'utf8')) {
  return validateStoryLexicon(parseStoryLexicon(raw));
}



// ---------- v7.1 干净 SSOT 解析（唯一源：lexicon_daily_pure.md 的 daily_v71_final） ----------
const CLEAN_AUDIENCES = new Set(['solo_ok', 'need_duo', 'need_group']);
const CLEAN_POLARITIES = new Set(['positive', 'negative', '*']);

function cleanFail(message) {
  throw new Error(`v7.1 SSOT: ${message}`);
}

function cleanSection(raw, keyword) {
  const parts = raw.split(/\n(?=## )/);
  const found = parts.find((part) => part.split('\n', 1)[0].includes(keyword));
  if (!found) cleanFail(`缺少章节「${keyword}」`);
  return found.split('\n');
}

function cleanJsonMeta(line, label, where) {
  const match = line.trim().match(/^<!-- ([a-z-]+) (\{.*\}) -->$/);
  if (!match || match[1] !== label) cleanFail(`${where} 缺少 ${label} 元数据`);
  try {
    return JSON.parse(match[2]);
  } catch {
    cleanFail(`${where} 的 ${label} 元数据不是合法 JSON`);
  }
  return null;
}

function cleanPolarity(value, where) {
  if (!CLEAN_POLARITIES.has(value)) cleanFail(`${where} 极性非法：${value}`);
  return value;
}

function cleanAudience(value, where) {
  if (!CLEAN_AUDIENCES.has(value)) cleanFail(`${where} 人数档非法：${value}`);
  return value;
}

function parseCleanV71Vectors(raw) {
  const lines = cleanSection(raw, '18 大正交叙事向量维度');
  const out = [];
  for (const line of lines) {
    const match = line.match(/^\| `(F\d+)` \| (.+?) \| `([^`]+)` \| `\[([^\]]+)\]` \| (\d+) \| (.*?) \|(?: <!-- vector-meta (\{.*\}) -->)?$/);
    if (!match) continue;
    const meta = match[7] ? JSON.parse(match[7]) : {};
    const item = {
      id: match[1],
      name: match[2],
      weight: Number(match[5]),
      polarity: cleanPolarity(match[3], `向量 ${match[1]}`),
      audience: cleanAudience(match[4], `向量 ${match[1]}`),
      guide: match[6],
      ...meta,
    };
    out.push(item);
  }
  if (out.length !== 18) cleanFail(`向量维度应为 18，实际 ${out.length}`);
  return out;
}

function parseCleanV71Modules(raw) {
  const lines = cleanSection(raw, '31 个日常模块');
  const out = [];
  let mod = null;
  let cardCount = 0;
  const finish = () => {
    if (!mod) return;
    if (cardCount !== mod.expectedCards) cleanFail(`模块 ${mod.id} 卡数 ${cardCount} ≠ 标题 ${mod.expectedCards}`);
    out.push(mod);
    mod = null;
    cardCount = 0;
  };
  for (const line of lines) {
    const head = line.match(/^#### (\S+) (.+?)（`([^`]+)` · `polarity: ([^`]+)` · `domain: ([^`]+)` · `\[([^\]]+)\]` · (\d+) 条）$/);
    if (head) {
      finish();
      const where = `模块 ${head[3]}`;
      mod = {
        id: head[3],
        num: head[1],
        name: head[2],
        polarity: cleanPolarity(head[4], where),
        domain: head[5],
        audience: cleanAudience(head[6], where),
        expectedCards: Number(head[7]),
        cards: [],
        meta: null,
      };
      continue;
    }
    if (!mod) continue;
    if (mod.meta === null) {
      if (line.trim().startsWith('<!-- module-meta ')) {
        mod.meta = cleanJsonMeta(line, 'module-meta', `模块 ${mod.id}`);
        continue;
      }
      if (line.trim() !== '') cleanFail(`模块 ${mod.id} 缺少 module-meta`);
      continue;
    }
    const card = line.match(/^(\d+)\. \*\*(.+?)\*\* ((?:\[[^\]]+\] ?)+)：(.+)$/);
    if (card) {
      cardCount += 1;
      const index = Number(card[1]);
      const where = `${mod.id} 第 ${index} 卡`;
      if (index !== cardCount) cleanFail(`${where} 序号不连续`);
      const tags = [...card[3].matchAll(/\[([^\]]+)\]/g)].map((x) => x[1]);
      let level = null;
      let intensity = 0;
      let mood = '';
      let audiences = '';
      let phase;
      let motifs = [];
      for (const tag of tags) {
        const levelMatch = tag.match(/^L([1-3])·(.+)$/);
        if (levelMatch) {
          level = `L${levelMatch[1]}`;
          intensity = Number(levelMatch[1]);
          mood = levelMatch[2];
        } else if (tag.startsWith('motif:')) {
          motifs = tag.slice(6).split(',').filter(Boolean);
        } else if (CLEAN_AUDIENCES.has(tag)) {
          audiences = tag;
        } else if (tag.startsWith('phase:')) {
          phase = tag.slice(6);
        } else {
          cleanFail(`${where} 含未知标签 [${tag}]`);
        }
      }
      if (!level || !audiences) cleanFail(`${where} 缺少层级/人数标签`);
      const item = {
        id: `${mod.id}_${String(index).padStart(2, '0')}`,
        index,
        moduleId: mod.id,
        level,
        intensity,
        mood,
        tone: mood,
        subtags: [],
        motifs,
        title: card[2],
        text: card[4],
        audience: cleanAudience(audiences, where),
        polarity: mod.polarity,
        contextReq: [...(mod.meta.contextReq || [])],
      };
      item.phase = phase ?? null;
      mod.cards.push(item);
    }
  }
  finish();
  if (out.length !== 31) cleanFail(`模块应为 31，实际 ${out.length}`);
  return out.map((m) => {
    const item = {
      id: m.id,
      num: m.num,
      name: m.name,
      icon: m.meta.icon,
      color: m.meta.color,
      category: m.meta.category,
      safeRandom: m.meta.safeRandom,
    };
    if (m.meta.tier !== undefined) item.tier = m.meta.tier;
    item.contextReq = Array.isArray(m.meta.contextReq) ? m.meta.contextReq : [];
    item.polarity = m.polarity;
    item.domain = m.domain;
    item.domains = [m.domain];
    item.audience = m.audience;
    item.cards = m.cards;
    return item;
  });
}

function parseCleanV71Seeds(raw) {
  const lines = cleanSection(raw, '分支演化伏笔库');
  const out = [];
  let seed = null;
  const finish = () => {
    if (!seed) return;
    if (Object.keys(seed.branches).length !== 3) cleanFail(`伏笔 ${seed.id} 分支应为 3`);
    out.push(seed);
    seed = null;
  };
  for (const line of lines) {
    const head = line.match(/^#### `(seed_\d+)` · (.+?) `polarity: ([^`]+)` `\[([^\]]+)\]`$/);
    if (head) {
      finish();
      const where = `伏笔 ${head[1]}`;
      seed = {
        id: head[1],
        name: head[2],
        minDelay: 0,
        maxDelay: 0,
        stage1: '',
        stage2: '',
        branches: {},
        domains: [],
        polarity: cleanPolarity(head[3], where),
        audience: cleanAudience(head[4], where),
      };
      continue;
    }
    if (!seed) continue;
    if (line.startsWith('- 适用域：')) {
      seed.domains = [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    } else if (line.startsWith('- 延迟：')) {
      const delay = line.match(/^\- 延迟：(\d+)[–-](\d+) 轮$/);
      if (!delay) cleanFail(`伏笔 ${seed.id} 延迟格式非法`);
      seed.minDelay = Number(delay[1]);
      seed.maxDelay = Number(delay[2]);
    } else if (line.startsWith('- 前兆：')) {
      seed.stage1 = line.slice('- 前兆：'.length);
    } else if (line.startsWith('- 延展：')) {
      seed.stage2 = line.slice('- 延展：'.length);
    } else if (line.startsWith('- 分支 ')) {
      const branch = line.match(/^- 分支 `([^`]+)`（[^）]*）：(.*)$/);
      if (!branch) cleanFail(`伏笔 ${seed.id} 分支格式非法`);
      seed.branches[branch[1]] = branch[2];
    }
  }
  finish();
  if (out.length !== 36) cleanFail(`伏笔应为 36，实际 ${out.length}`);
  return out;
}

function parseCleanV71TemplatesAndBanks(raw) {
  const lines = cleanSection(raw, '纯方向组合槽位');
  const templates = [];
  const banks = {};
  let tpl = null;
  let bankName = null;
  const finishTemplate = () => {
    if (!tpl) return;
    if (!tpl.template) cleanFail(`模板 ${tpl.id} 缺少模板正文`);
    templates.push(tpl);
    tpl = null;
  };
  const finishBank = (words) => {
    if (bankName === null) return;
    const list = words.split('｜').map((w) => w.trim()).filter(Boolean);
    if (list.length === 0) cleanFail(`词表 ${bankName} 为空`);
    banks[bankName] = list;
    bankName = null;
  };
  let pendingWords = null;
  for (const line of lines) {
    if (line.startsWith('### 隔离词表')) {
      finishTemplate();
      continue;
    }
    const tplHead = line.match(/^### `(tpl_\d+)` · (.+?) · (.+?) `polarity: ([^`]+)` `\[([^\]]+)\]`$/);
    if (tplHead) {
      finishTemplate();
      const where = `模板 ${tplHead[1]}`;
      tpl = {
        id: tplHead[1],
        index: Number(tplHead[1].slice(4)),
        name: tplHead[2],
        sentence: tplHead[3],
        domains: [],
        allowSolo: false,
        template: '',
        polarity: cleanPolarity(tplHead[4], where),
        audience: cleanAudience(tplHead[5], where),
      };
      continue;
    }
    if (tpl) {
      if (line.startsWith('<!-- template-meta ')) {
        const meta = cleanJsonMeta(line, 'template-meta', `模板 ${tpl.id}`);
        tpl.domains = meta.domains || [];
        tpl.allowSolo = meta.allowSolo === true;
      } else if (line.startsWith('- 模板：')) {
        tpl.template = line.slice('- 模板：'.length);
      }
      continue;
    }
    if (line.startsWith('#### ')) {
      finishTemplate();
      finishBank(pendingWords || '');
      pendingWords = null;
      const bankHead = line.match(/^#### (.+?)（\d+ 词）$/);
      if (!bankHead) cleanFail(`词表标题非法：${line}`);
      bankName = bankHead[1];
      continue;
    }
    if (bankName !== null) {
      if (line.trim() === '') {
        finishBank(pendingWords || '');
        pendingWords = null;
      } else if (pendingWords === null) {
        pendingWords = line;
      }
    }
  }
  finishTemplate();
  finishBank(pendingWords || '');
  if (templates.length !== 36) cleanFail(`模板应为 36，实际 ${templates.length}`);
  if (Object.keys(banks).length !== 28) cleanFail(`词表应为 28，实际 ${Object.keys(banks).length}`);
  return { templates, banks };
}

function parseCleanV71Furnace(raw) {
  const lines = cleanSection(raw, '灵感熔炉');
  const out = {};
  let track = null;
  let side = null;
  const finish = () => {
    if (!track) return;
    if (track.action.length !== track.actionGroups.length || track.image.length !== track.imageGroups.length) {
      cleanFail(`熔炉 ${track.key} 分组错位`);
    }
    const item = {
      action: track.action,
      image: track.image,
      actionGroups: track.actionGroups,
      imageGroups: track.imageGroups,
      ...track.meta,
    };
    out[track.key] = item;
    track = null;
    side = null;
  };
  for (const line of lines) {
    const head = line.match(/^### `([a-z_]+)` · .+$/);
    if (head) {
      finish();
      track = { key: head[1], action: [], image: [], actionGroups: [], imageGroups: [], meta: null };
      continue;
    }
    if (!track) continue;
    if (track.meta === null) {
      if (line.startsWith('<!-- furnace-meta ')) {
        track.meta = cleanJsonMeta(line, 'furnace-meta', `熔炉 ${track.key}`);
        cleanPolarity(track.meta.polarity, `熔炉 ${track.key}`);
        cleanAudience(track.meta.audience, `熔炉 ${track.key}`);
        continue;
      }
      if (line.trim() !== '') cleanFail(`熔炉 ${track.key} 缺少 furnace-meta`);
    }
    if (line.startsWith('- 左轴（动作）：')) {
      side = 'action';
      continue;
    }
    if (line.startsWith('- 右轴（意象）：')) {
      side = 'image';
      continue;
    }
    if (!side) continue;
    const row = line.match(/^\s+- `(G\d)`：(.*)$/);
    if (row) {
      const words = row[2].split('｜').map((w) => w.trim()).filter(Boolean);
      track[side].push(...words);
      track[`${side}Groups`].push(...words.map(() => row[1]));
    }
  }
  finish();
  const keys = Object.keys(out);
  if (keys.length !== 8) cleanFail(`熔炉应为 8 轨，实际 ${keys.length}`);
  for (const key of keys) {
    for (const sideName of ['action', 'image']) {
      const groups = new Set(out[key][`${sideName}Groups`]);
      if (groups.size !== 4) cleanFail(`熔炉 ${key}.${sideName} 应有 4 个语义子组`);
    }
  }
  return out;
}

function parseCleanV71Constraints(raw) {
  const lines = cleanSection(raw, '导演减法层');
  const out = [];
  let item = null;
  let hasMeta = false;
  const finish = () => {
    if (!item) return;
    if (!hasMeta) cleanFail(`减法 ${item.id} 缺少 constraint-meta`);
    out.push(item);
    item = null;
    hasMeta = false;
  };
  for (const line of lines) {
    const head = line.match(/^- `(sub_\d+)` · (.+?) `polarity: ([^`]+)` `\[([^\]]+)\]`$/);
    if (head) {
      finish();
      const where = `减法 ${head[1]}`;
      item = {
        id: head[1],
        label: head[2],
        symptomPrompt: '',
        constraintText: '',
        excludeModules: [],
        polarity: cleanPolarity(head[3], where),
        audience: cleanAudience(head[4], where),
        domains: [],
      };
      continue;
    }
    if (!item) continue;
    if (line.startsWith('  <!-- constraint-meta ')) {
      const meta = cleanJsonMeta(line, 'constraint-meta', `减法 ${item.id}`);
      item.domains = meta.domains || [];
      item.excludeModules = meta.excludeModules || [];
      hasMeta = true;
    } else if (line.startsWith('  - 诊断：')) {
      item.symptomPrompt = line.slice('  - 诊断：'.length);
    } else if (line.startsWith('  - 禁令：')) {
      item.constraintText = line.slice('  - 禁令：'.length);
    }
  }
  finish();
  if (out.length !== 46) cleanFail(`减法应为 46，实际 ${out.length}`);
  return out;
}

function parseCleanV71Contrasts(raw) {
  const lines = cleanSection(raw, '错频反差');
  const out = [];
  let item = null;
  let hasMeta = false;
  const finish = () => {
    if (!item) return;
    if (!hasMeta) cleanFail(`错频 ${item.id} 缺少 contrast-meta`);
    out.push(item);
    item = null;
    hasMeta = false;
  };
  for (const line of lines) {
    const head = line.match(/^### `(dis_\d+)` · (.+?) `polarity: ([^`]+)` `\[([^\]]+)\]`$/);
    if (head) {
      finish();
      const where = `错频 ${head[1]}`;
      item = {
        id: head[1],
        title: head[2],
        container: '',
        payload: '',
        cue: '',
        tags: [],
        polarity: cleanPolarity(head[3], where),
        audience: cleanAudience(head[4], where),
        domains: [],
      };
      continue;
    }
    if (!item) continue;
    if (line.startsWith('<!-- contrast-meta ')) {
      const meta = cleanJsonMeta(line, 'contrast-meta', `错频 ${item.id}`);
      item.domains = meta.domains || [];
      item.tags = meta.tags || [];
      hasMeta = true;
    } else if (line.startsWith('- 外壳：')) {
      item.container = line.slice('- 外壳：'.length);
    } else if (line.startsWith('- 内核：')) {
      item.payload = line.slice('- 内核：'.length);
    } else if (line.startsWith('- 指令：')) {
      item.cue = line.slice('- 指令：'.length);
    }
  }
  finish();
  if (out.length !== 21) cleanFail(`错频应为 21，实际 ${out.length}`);
  return out;
}

function buildDailyV71CleanAssets() {
  const raw = DAILY_LAYERS.daily_v71_final;
  const gravityDimensions = parseCleanV71Vectors(raw);
  const modules = parseCleanV71Modules(raw);
  const delayedSeeds = parseCleanV71Seeds(raw);
  const { templates: slotTemplates, banks: slotBanks } = parseCleanV71TemplatesAndBanks(raw);
  const furnace = parseCleanV71Furnace(raw);
  const negativeConstraints = parseCleanV71Constraints(raw);
  const contrastFormulas = parseCleanV71Contrasts(raw);

  const totalCards = modules.reduce((sum, mod) => sum + mod.cards.length, 0);
  if (totalCards !== 660) cleanFail(`总卡数应为 660，实际 ${totalCards}`);
  if (gravityDimensions.length !== 18) cleanFail('向量数不为 18');
  if (delayedSeeds.length !== 36) cleanFail('伏笔数不为 36');
  if (slotTemplates.length !== 36) cleanFail('模板数不为 36');
  if (Object.keys(slotBanks).length !== 28) cleanFail('词表数不为 28');
  if (Object.keys(furnace).length !== 8) cleanFail('熔炉轨数不为 8');
  if (negativeConstraints.length !== 46) cleanFail('减法则数不为 46');
  if (contrastFormulas.length !== 21) cleanFail('错频数不为 21');
  for (const c of negativeConstraints) {
    if (c.constraintText.length > 18) cleanFail(`减法 ${c.id} 超 18 字：${c.constraintText}`);
    if (FORBIDDEN_SUBTRACTION_RE.test(c.constraintText)) cleanFail(`减法 ${c.id} 含越权限制`);
  }
  if (Object.keys(furnace).includes('conflict')) {
    const conflict = furnace.conflict;
    if (conflict.action.length !== 40 || conflict.image.length !== 40) cleanFail('v7.1 冲突熔炉应为 40×40');
  }
  return {
    gravityDimensions, modules, delayedSeeds, contrastFormulas, negativeConstraints,
    slotTemplates, slotBanks, furnace, totalCards,
  };
}

function buildDiceAndPresets() {
  const dials = {
    daily: {
      id: 'daily', name: '万象通用·自适应', icon: '🧭', color: '#0d9488',
      tiers: [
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
      ],
    },
    romance: {
      id: 'romance', name: '恋爱特化·心动羁绊', icon: '', color: '#f43f5e',
      tiers: [
        { min: 1, max: 3, tier: 'backfire_love', label: '弄巧成拙', color: '#be123c', cue: '一番好意彻底办砸或误触旧疤，气氛骤冷、对方委屈或赌气疏离，需要放低姿态真心安抚修补。' },
        { min: 4, max: 10, tier: 'jealous_miss', label: '生醋冷脸', color: '#e11d48', cue: '表达失当引发明显误会或酸意，对方嘴硬转冷拉开距离，眼底却藏着等你主动贴近的失落。' },
        { min: 11, max: 20, tier: 'clumsy_care', label: '迟钝记账', color: '#ea580c', cue: '关心没落在心坎上显得木讷，对方轻叹或嗔怪几句，虽未真动怒却暗暗在心里记了笔小账。' },
        { min: 21, max: 32, tier: 'mild_pout', label: '岔拍小憾', color: '#d97706', cue: '互动略显拘谨或被外事打断，甜度不及预期，却反倒勾起对方想独占你注意力的微妙执念。' },
        { min: 33, max: 45, tier: 'awkward_true', label: '拙意软心', color: '#ca8a04', cue: '过程手忙脚乱差点出糗，笨拙得令人忍俊不禁，对方却透过这份不完美看清你的真心而软下神色。' },
        { min: 46, max: 55, tier: 'quiet_warmth', label: '平淡相守', color: '#8b5cf6', cue: '没有刻意起伏的桥段，只是寻常对话与安静陪伴，却在某个自然而然的小动作里透出长久亲昵。' },
        { min: 56, max: 68, tier: 'sweet_land', label: '心意落定', color: '#10b981', cue: '关怀与情绪准确传达到位，对方自然流露出欣喜、松弛与默契回应，两人的温度稳步攀升。' },
        { min: 69, max: 80, tier: 'favoritism', label: '偏爱显形', color: '#ec4899', cue: '互动触发对方罕见的温柔与偏心，主动为你破例、细心照料，或展露只对你开放的柔软一面。' },
        { min: 81, max: 90, tier: 'open_heart', label: '卸防交心', color: '#f43f5e', cue: '精准触碰情感深处，对方卸下平日防备与伪装，吐露藏在心底的依赖、脆弱或直白动人的真心。' },
        { min: 91, max: 97, tier: 'overflow_love', label: '炽爱满溢', color: '#d946ef', cue: '双向奔赴的默契彻底点燃，对方眼神滚烫、主动靠近回应，把积攒的珍视毫无保留地倾泻给你。' },
        { min: 98, max: 100, tier: 'eternal_moment', label: '定情永恒', color: '#f59e0b', cue: '情感浓度攀至顶点，宛如命运馈赠的纯粹瞬间，铸就足以铭刻在两人关系史上的高光定格。' },
      ],
    },
    edge_tease: {
      id: 'edge_tease', name: '暧昧特化·拉扯寸止', icon: '', color: '#ec4899',
      tiers: [
        { min: 1, max: 3, tier: 'cold_slip', label: '骤冷失据', color: '#9f1239', cue: '试探踩中雷区或撞上突发打断，气氛骤然僵冷尴尬，对方似笑非笑或冷眼晾着，逼你独自收拾残局。' },
        { min: 4, max: 10, tier: 'reversed', label: '反客为主', color: '#be123c', cue: '本想试探却当场露怯，反被对方一眼看穿心思并顺势拿捏戏弄，暧昧拉扯的主导权瞬间易手。' },
        { min: 11, max: 20, tier: 'evasive_hook', label: '回避反将', color: '#e11d48', cue: '分寸略显生硬，对方眉梢微挑装作听不懂轻巧带过，表面降温实则抛回一根带刺的反将钩子。' },
        { min: 21, max: 32, tier: 'missed_beat', label: '错拍擦肩', color: '#ea580c', cue: '微妙信号差了半拍未能接住，两人眼神或动作遗憾错开，空气里留下一缕说不清的余韵与悬念。' },
        { min: 33, max: 45, tier: 'near_slip', label: '破功险稳', color: '#d97706', cue: '试探奏效令对方气息微乱，你自己却也差点漏馅失态，两人在克制与越界的钢丝上勉强维持体面。' },
        { min: 46, max: 55, tier: 'heated_silence', label: '暗流发烫', color: '#7c3aed', cue: '谁都没捅破那层薄纸，静默却悄然升温，眼神停顿与欲言又止间的潜台词比话语本身更灼人。' },
        { min: 56, max: 68, tier: 'tease_hit', label: '顺水牵引', color: '#db2777', cue: '分寸拿捏得恰到好处，对方嘴上未必松口，呼吸、距离或细微动作却诚实地朝你偏了一寸。' },
        { min: 69, max: 80, tier: 'heartbeat', label: '心乱失衡', color: '#ec4899', cue: '一句轻描淡写的贴近精准戳中软肋，对方罕见地微顿语塞、移开视线或耳根泛热，防线明显松动。' },
        { min: 81, max: 90, tier: 'brink', label: '寸止临界', color: '#f43f5e', cue: '距离拉近到呼吸相闻的危险边缘，对方几乎顺从却在最后半寸强忍停住，拉扯张力绷紧至极。' },
        { min: 91, max: 97, tier: 'unraveled', label: '失守回勾', color: '#c026d3', cue: '游刃有余的拉扯彻底击穿对方克制，对方不由自主主动回勾，或吐露半真半假的越界暗示。' },
        { min: 98, max: 100, tier: 'fated_spark', label: '心动共振', color: '#f59e0b', cue: '眼神、呼吸与空气完美咬合，无需挑明便已心照不宣，定格令两人久久失神的顶级暧昧名场面。' },
      ],
    },
    nsfw_play: {
      id: 'nsfw_play', name: '色色特化·感官潮汐', icon: '', color: '#db2777',
      tiers: [
        { min: 1, max: 3, tier: 'abrupt_halt', label: '骤停惊变', color: '#881337', cue: '突发外界动静、体力告急或敏感过载令节奏被迫骤停，两人在凌乱喘息与未尽燥热中狼狈应对。' },
        { min: 4, max: 10, tier: 'dom_reversal', label: '反制易位', color: '#be123c', cue: '原本意图落空且节奏被彻底打翻，攻守主导权瞬间易位，在对方强势掌控或捉弄下羞耻感拉满。' },
        { min: 11, max: 20, tier: 'off_rhythm', label: '失准偏锋', color: '#e11d48', cue: '触碰时机或力道略有偏差，未激起预期反应，对方轻蹙眉或低哼不满，顺势牵引你调整节奏。' },
        { min: 21, max: 32, tier: 'coy_resist', label: '欲拒还迎', color: '#ea580c', cue: '试探略显生涩或克制，对方呼吸微乱却仍强撑理智轻拒，反而激起更浓的拉扯感与征服欲。' },
        { min: 33, max: 45, tier: 'eager_clumsy', label: '急切失衡', color: '#d97706', cue: '情动过快导致动作略显慌乱磕绊，虽失了几分从容，却因滚烫渴求显得格外真实，热度持续飙升。' },
        { min: 46, max: 55, tier: 'slow_tide', label: '缓潮蓄力', color: '#9333ea', cue: '节奏放缓进入细水长流的贴合磨合，每一次吐息与摩挲都在悄然蓄力，身体敏感度层层叠高。' },
        { min: 56, max: 68, tier: 'in_sync', label: '合拍升温', color: '#db2777', cue: '呼吸与律动自然契合，对方身体诚实地软化迎合，细碎反应、顺从度与黏人感明显增多。' },
        { min: 69, max: 80, tier: 'melting', label: '沦陷索取', color: '#ec4899', cue: '精准触中对方的敏感点与隐秘偏好，对方理智开始松散，吐息凌乱、不自觉贴紧索取更多。' },
        { min: 81, max: 90, tier: 'overwhelm', label: '潮涌失控', color: '#f43f5e', cue: '感官刺激层层叠加直逼临界，对方彻底抛开平日矜持与伪装，在强烈浪潮中颤栗低唤。' },
        { min: 91, max: 97, tier: 'climax_sync', label: '巅峰共鸣', color: '#c026d3', cue: '节奏、张力与感官刺激全线拉满，双方在极致沉溺与高度默契中迎来酣畅淋漓的释放。' },
        { min: 98, max: 100, tier: 'bliss_afterglow', label: '销魂蚀骨', color: '#f59e0b', cue: '身心彻底交融的极致余韵，时间感仿佛融化，留下令人筋疲力尽却意犹未尽的沉醉高潮。' },
      ],
    },
    combat: {
      id: 'combat', name: '战斗特化·战术博弈', icon: '⚔️', color: '#2563eb',
      tiers: [
        { min: 1, max: 3, tier: 'guard_break', label: '破防重创', color: '#7f1d1d', cue: '意图被彻底看穿并遭迎头痛击，防线崩塌、招式/术式反噬或关键凭仗失手，陷入必须搏命求生的绝境。' },
        { min: 4, max: 10, tier: 'out_of_pos', label: '失位挨打', color: '#dc2626', cue: '攻防落空且重心尽失，硬吃对手一记狠辣反击或陷入恶劣地形，被迫转入狼狈苦撑。' },
        { min: 11, max: 20, tier: 'telegraphed', label: '露绽受制', color: '#ea580c', cue: '行动被提前预判化解，自身暴露明显空档或破绽，战场节奏与先手权滑向对手。' },
        { min: 21, max: 32, tier: 'parried', label: '格挡滑偏', color: '#d97706', cue: '攻势被稳稳招架、闪避或擦边偏折，未造成实质杀伤，但借机试探出对手的部分习惯或底牌。' },
        { min: 33, max: 45, tier: 'trade_blows', label: '换伤抢势', color: '#ca8a04', cue: '硬顶压力勉强命中目标或守住要害，却付出明确的体力、消耗或挂彩代价，换得一线喘息空间。' },
        { min: 46, max: 55, tier: 'clash_even', label: '拆招僵持', color: '#475569', cue: '双方攻防严丝合缝、势均力敌，激烈对峙中战局重心发生微妙偏移，胜负仍悬于下一拍。' },
        { min: 56, max: 68, tier: 'clean_hit', label: '破口压制', color: '#0284c7', cue: '战术执行干脆利落，稳稳撕开缺口命中目标或抢占有利身位，成功打乱对手节奏。' },
        { min: 69, max: 80, tier: 'press_combo', label: '连势占先', color: '#0d9488', cue: '攻防衔接行云流水，不仅打出可观战果，还借地形或余势持续施压，令对手应对捉襟见肘。' },
        { min: 81, max: 90, tier: 'heavy_break', label: '重击破势', color: '#2563eb', cue: '洞穿要害祭出极具压迫力的杀招，重创敌方防线或强行瓦解其底牌，战局瞬间大幅倾斜。' },
        { min: 91, max: 97, tier: 'god_reversal', label: '神技逆转', color: '#7c3aed', cue: '宛如预知未来般的极限操作与华丽反杀，以小博大彻底改写攻守格局，震慑在场强敌。' },
        { min: 98, max: 100, tier: 'finisher', label: '绝杀天威', color: '#eab308', cue: '登峰造极的巅峰一击，力量、时机与意志完美合一，一锤定音终结僵局并铸就史诗级名场面。' },
      ],
    },
  };

  const presets = [
    { id: 'daily', name: '日常', icon: '🍵', dial: 'daily', flavor: 'none', weights: { life_friction: 1, human_quirk: 1, world_alive: 1, slice_vibe: 1, banter_turn: 2, combat_tactic: 0, stranger_clash: 0, coop_craft: 2, journey_wander: 1, power_shadow: 0, social_mask: 0, crisis_eerie: 0 } },
    { id: 'romance', name: '暧昧', icon: '💕', dial: 'romance', flavor: 'romance_sweet', weights: { romance_sweet: 2, slice_vibe: 1, human_quirk: 1, caretaking_vuln: 1, banter_turn: 2, combat_tactic: 0, stranger_clash: 1, coop_craft: 1, journey_wander: 0, power_shadow: 1, social_mask: 0, crisis_eerie: 0 } },
    { id: 'edge_tease', name: '擦边', icon: '🔥', dial: 'edge_tease', flavor: 'edge_tease', weights: { edge_tease: 2, romance_sweet: 1, banter_turn: 1, combat_tactic: 0, stranger_clash: 1, coop_craft: 0, journey_wander: 0, power_shadow: 1, social_mask: 0, crisis_eerie: 0 } },
    { id: 'nsfw_play', name: '色色', icon: '💋', dial: 'nsfw_play', flavor: 'nsfw_tide', weights: { nsfw_play: 2, edge_tease: 1, banter_turn: 0, combat_tactic: 0, stranger_clash: 0, coop_craft: 0, journey_wander: 0, power_shadow: 1, social_mask: 0, crisis_eerie: 0 } },
    { id: 'ensemble', name: '群像', icon: '🥂', dial: 'daily', flavor: 'none', weights: { ensemble_banter: 2, comedy_chaos: 1, world_alive: 1, jealousy_arena: 1, banter_turn: 1, combat_tactic: 1, stranger_clash: 2, coop_craft: 1, journey_wander: 1, power_shadow: 2, social_mask: 2, crisis_eerie: 0 } },
    { id: 'comedy', name: '乐子', icon: '🎪', dial: 'daily', flavor: 'none', weights: { comedy_chaos: 2, human_quirk: 1, life_friction: 1, banter_turn: 2, combat_tactic: 0, stranger_clash: 1, coop_craft: 2, journey_wander: 1, power_shadow: 0, social_mask: 1, crisis_eerie: 0 } },
    { id: 'mystery', name: '悬念', icon: '🔍', dial: 'daily', flavor: 'none', weights: { mystery_hook: 2, dilemma_bargain: 1, bond_depth: 1, world_alive: 1, banter_turn: 1, combat_tactic: 3, stranger_clash: 2, coop_craft: 1, journey_wander: 2, power_shadow: 2, social_mask: 2, crisis_eerie: 3, solo_ambient: 1 } },
    { id: 'random_all', name: '全随机', icon: '🌀', dial: 'daily', flavor: 'none', isFullRandom: true, weights: {} },
  ];

  const map14to28 = {
    life_friction: ['M01', 'M02'], human_quirk: ['M02', 'M06'], romance_sweet: ['M10', 'M11', 'M12'],
    ensemble_banter: ['M08'], world_alive: ['M01', 'M05', 'M23'], mystery_hook: ['M21', 'M24', 'M25'],
    dilemma_bargain: ['M20', 'M26', 'M28'], slice_vibe: ['M01', 'M03'], edge_tease: ['M15', 'M16'],
    nsfw_play: ['M17', 'M18'], bond_depth: ['M13', 'M28'], comedy_chaos: ['M06', 'M07'],
    caretaking_vuln: ['M14', 'M03'], jealousy_arena: ['M09'],
    combat_tactic: ['M19', 'M20'], stranger_clash: ['M09', 'M27'], solo_ambient: ['M01', 'M23'],
  };

  // 命运骰 2.0：4 级难度区间 + 玩家万象基底 + 客观事件万象基底。
  // standard 严格复用 daily 的 11 档区间，保证老用户默认手感 100% 不变。
  const dailyRanges = dials.daily.tiers.map((tier) => [tier.min, tier.max]);
  const difficulties = {
    easy: [[1, 2], [3, 7], [8, 13], [14, 20], [21, 27], [28, 35], [36, 50], [51, 65], [66, 78], [79, 90], [91, 100]],
    standard: dailyRanges,
    hard: [[1, 8], [9, 20], [21, 35], [36, 50], [51, 60], [61, 70], [71, 78], [79, 85], [86, 91], [92, 96], [97, 100]],
    brutal: [[1, 12], [13, 28], [29, 47], [48, 65], [66, 74], [75, 82], [83, 88], [89, 93], [94, 96], [97, 98], [99, 100]],
  };
  for (const [id, ranges] of Object.entries(difficulties)) {
    let cursor = 1;
    for (const [min, max] of ranges) {
      if (min !== cursor || max < min) throw new Error(`Difficulty ${id} not contiguous at ${cursor}`);
      cursor = max + 1;
    }
    if (cursor !== 101) throw new Error(`Difficulty ${id} does not cover 1..100`);
    if (ranges.length !== 11) throw new Error(`Difficulty ${id} must have 11 tiers`);
  }

  const playerCues = [
    '行动彻底落空并触发连锁反噬：局面失控、代价超出预期，必须先收拾残局再谈目标。',
    '尝试明确失败并付出实质代价（体力、时间、体面、筹码或处境恶化），局势滑向不利。',
    '行动被阻力打断未能成事，还暴露一处短板、破绽或牵制后续的隐患。',
    '未按原意达成但未酿成硬伤：结果阴差阳错拐向意外岔路、插曲或新线索。',
    '勉强触及目标，过程磕绊且必须咽下明确代价（额外消耗、妥协、尴尬或后患）。',
    '成败悬而未决，却在停顿间浮现一处风向变化或细小线索，把转机推向下一拍。',
    '过程稳妥合拍，干脆达成核心预期，没有节外生枝，局面按意图稳步向前。',
    '不仅顺利成事，还额外收获利好（抢占先机、省下消耗、拿到新线索或氛围转好）。',
    '结果远超常规预期，一举打破僵局、瓶颈或隔阂，带来肉眼可见的转折与正反馈。',
    '时机、分寸与运气精准咬合，以极小代价撬动远超预期的回报，主动权牢牢在手。',
    '罕见的完美天胡：天时、运气与局势奇妙共振，促成远超想象的完美结果或高光名场面。',
  ];
  const tracks = {
    player: dials.daily.tiers.map((tier, idx) => ({
      ...tier,
      track: 'player',
      index: idx,
      cue: playerCues[idx],
    })),
    event: [
      { index: 0, tier: 'sudden_crisis', label: '骤变危机', color: '#991b1b', cue: '外部局势骤然恶化：环境、第三方或突发变故同时施压，局面被迫转入危机应对。' },
      { index: 1, tier: 'sudden_block', label: '突生阻滞', color: '#dc2626', cue: '外界冒出明确阻力：道路、规则、他人态度或资源突然收紧，原定节奏被打断。' },
      { index: 2, tier: 'adverse', label: '局势偏逆', color: '#ea580c', cue: '大环境开始向不利一侧倾斜：风向、时机或外围条件接连拖后腿。' },
      { index: 3, tier: 'ripple', label: '微生波折', color: '#d97706', cue: '出现一处不大不小的外部波折或误会，需要多花半拍处理。' },
      { index: 4, tier: 'hidden_var', label: '暗藏变数', color: '#ca8a04', cue: '表面平稳，暗处却埋着一条尚未显形的变数或第三方动向。' },
      { index: 5, tier: 'calm', label: '波澜不惊', color: '#64748b', cue: '外界维持原样，没有额外助力也没有明显阻力，局势按自身惯性流动。' },
      { index: 6, tier: 'tailwind', label: '顺风微助', color: '#0d9488', cue: '外部条件轻微转好：时机、环境或旁人的态度恰好递来一点方便。' },
      { index: 7, tier: 'better', label: '天时渐佳', color: '#16a34a', cue: '局势稳步向好：阻力减弱、信息变清晰，外部开始站在这一边。' },
      { index: 8, tier: 'great', label: '局势大好', color: '#2563eb', cue: '外部环境明显有利：资源、时机与人心同时到位，局面豁然开朗。' },
      { index: 9, tier: 'momentum', label: '顺水推舟', color: '#7c3aed', cue: '大势已成：外部力量主动推着事情往前走，几乎不费力气就能借势。' },
      { index: 10, tier: 'perfect', label: '天时地利', color: '#eab308', cue: '外部条件臻于完美：天时、地利与第三方动向罕见地全部对齐。' },
    ],
  };
  for (const [id, list] of Object.entries(tracks)) {
    if (list.length !== 11) throw new Error(`Track ${id} must have 11 tiers`);
  }

  return {
    dials,
    presets,
    map14to28,
    difficulties,
    tracks,
    safeRandomDefaultIds: [],
  };
}

function main() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const storyLexicon = buildStoryLexiconAssets(fs.readFileSync(FILE_STORY_LEXICON, 'utf8'));
  // ---------- v7.1 全量单层日常词库：31 模块 / 660 卡 / 18 维 / 36 伏笔 / 36 模板 / 28 词表 / 8 熔炉轨 ----------
  // 只读 lexicon_daily_pure.md 的 daily_v71_final 段，不再加载任何 v5/v6 旧层。
  const daily = buildDailyV71CleanAssets();
  const singleTurn = {
    gravityDimensions: daily.gravityDimensions,
    modules: daily.modules,
    delayedSeeds: daily.delayedSeeds,
    slotTemplates: daily.slotTemplates,
    slotBanks: daily.slotBanks,
    furnace: daily.furnace,
  };
  const contrastFormulas = daily.contrastFormulas;
  const negativeConstraints = daily.negativeConstraints;
  const seedBranchSets = singleTurn.delayedSeeds.length;

  // 4 大分组 / 域标签：模块、伏笔、减法、错频全部挂 domains，供 Domain Binding 过滤。
  for (const mod of singleTurn.modules) {
    if (!mod.domain) throw new Error(`模块 ${mod.id} 缺少 domain`);
    mod.domains = [mod.domain];
  }
  for (const formula of contrastFormulas) formula.domains = formula.domains?.length ? formula.domains : ['*'];
  for (const constraint of negativeConstraints) constraint.domains = constraint.domains?.length ? constraint.domains : ['*'];
  const diceAndPresets = buildDiceAndPresets();
  // 8 个快捷预设适配 v7.1：补齐新负模块覆盖、全随机安全池跟随新模块。
  const presetExtras = {
    daily: { life_setback: 1, emotional_crash: 1, external_pressure: 1 },
    romance: { romance_quarrel: 1, romance_coldwar: 1, obsessive_pull: 1, high_stakes_arena: 1 },
    edge_tease: { obsessive_pull: 1, romance_coldwar: 1 },
    nsfw_play: { obsessive_pull: 1, romance_quarrel: 1 },
    ensemble: { high_stakes_arena: 2, social_rupture: 1, external_pressure: 1, obsessive_pull: 1 },
    comedy: { life_setback: 1, social_rupture: 1, emotional_crash: 1 },
    mystery: { external_pressure: 1, stranger_clash: 1, social_rupture: 1, high_stakes_arena: 1 },
  };
  for (const preset of diceAndPresets.presets) {
    if (!preset.weights || preset.id === 'random_all') continue;
    Object.assign(preset.weights, presetExtras[preset.id] || {});
  }
  diceAndPresets.safeRandomDefaultIds = singleTurn.modules.filter((m) => m.safeRandom).map((m) => m.id);

  const totalDimVectors = storyLexicon.dimensions.reduce((acc, d) => acc + d.count, 0);
  const totalModVectors = storyLexicon.modules.reduce((acc, m) => acc + m.count, 0);
  const totalSingleCards = singleTurn.modules.reduce((acc, m) => acc + m.cards.length, 0);
  const furnaceCount = Object.values(singleTurn.furnace).reduce((acc, track) => acc + track.action.length * track.image.length, 0);
  const slotBankCount = Object.keys(singleTurn.slotBanks).length;

  const allIds = [
    ...storyLexicon.dimensions.flatMap((d) => d.vectors.map((v) => v.id)),
    ...storyLexicon.modules.flatMap((m) => Object.values(m.phases).flat().map((c) => c.id)),
    ...storyLexicon.modules.map((m) => m.id),
    ...singleTurn.modules.flatMap((m) => m.cards.map((c) => c.id)),
    ...storyLexicon.skeletons.map((s) => s.id),
    ...storyLexicon.blueprints.map((b) => b.id),
    ...storyLexicon.twists.map((t) => t.id),
    ...storyLexicon.endingTones.map((t) => t.id),
    ...storyLexicon.gravityReferences.map((g) => g.id),
    ...contrastFormulas.map((c) => c.id),
    ...negativeConstraints.map((c) => c.id),
  ];
  const duplicateIds = [...new Set(allIds.filter((id, idx) => allIds.indexOf(id) !== idx))];
  if (duplicateIds.length > 0) throw new Error(`Duplicate ids: ${duplicateIds.join(', ')}`);

  for (const [trackKey, track] of Object.entries(singleTurn.furnace)) {
    if (track.action.length !== track.actionGroups.length || track.image.length !== track.imageGroups.length) {
      throw new Error(`Furnace group misalignment in ${trackKey}`);
    }
    for (const group of [...track.actionGroups, ...track.imageGroups]) {
      if (!/^G\d$/.test(group)) throw new Error(`Bad furnace group ${group} in ${trackKey}`);
    }
  }

  const expected = {
    storyDimensions: 14,
    storyModules: 37,
    storyModuleVectors: 2100,
    storySkeletons: 10,
    storyBlueprints: 28,
    storyTwists: 16,
    storyEndingTones: 4,
    storyGravityReferences: 24,
    singleModules: 31,
    singleCards: 660,
    contrastFormulas: 21,
    negativeConstraints: 46,
    seedBranchSets: 36,
    slotTemplates: 36,
    slotBanks: 28,
  };
  const actual = {
    storyDimensions: storyLexicon.dimensions.length,
    storyModules: storyLexicon.modules.length,
    storyModuleVectors: totalModVectors,
    storySkeletons: storyLexicon.skeletons.length,
    storyBlueprints: storyLexicon.blueprints.length,
    storyTwists: storyLexicon.twists.length,
    storyEndingTones: storyLexicon.endingTones.length,
    storyGravityReferences: storyLexicon.gravityReferences.length,
    singleModules: singleTurn.modules.length,
    singleCards: totalSingleCards,
    contrastFormulas: contrastFormulas.length,
    negativeConstraints: negativeConstraints.length,
    seedBranchSets,
    slotTemplates: singleTurn.slotTemplates.length,
    slotBanks: slotBankCount,
  };
  if (totalDimVectors !== 1300) throw new Error(`Story dimension vectors mismatch: ${totalDimVectors}`);
  for (const [key, want] of Object.entries(expected)) {
    if (actual[key] !== want) throw new Error(`Count mismatch ${key}: ${actual[key]} !== ${want}`);
  }


  // ---------- v6.0 静态质检（构建即报错，绝不让坏词库落盘） ----------
  // ① 槽位模板引用的每一个词表都必须存在且非空。
  const slotRefs = new Set();
  for (const tpl of singleTurn.slotTemplates) {
    for (const m of tpl.template.matchAll(/\{\{slot:([^}]+)\}\}/g)) slotRefs.add(m[1]);
  }
  for (const ref of slotRefs) {
    if (!Array.isArray(singleTurn.slotBanks[ref]) || singleTurn.slotBanks[ref].length === 0) {
      throw new Error(`槽位模板引用了不存在的词表：${ref}`);
    }
  }
  for (const [name, words] of Object.entries(singleTurn.slotBanks)) {
    if (!Array.isArray(words) || words.length === 0) throw new Error(`槽位词表为空：${name}`);
  }

  // ② 熔炉：每轨左右各自不得有重复词，左右之间也不得撞词；结构上每轴必须 4 个语义子组。
  for (const [trackKey, track] of Object.entries(singleTurn.furnace)) {
    for (const side of ['action', 'image']) {
      const words = track[side];
      const dup = words.filter((w, i) => words.indexOf(w) !== i);
      if (dup.length > 0) throw new Error(`熔炉 ${trackKey}.${side} 存在重复词：${[...new Set(dup)].join(',')}`);
      const groups = new Set(track[`${side}Groups`]);
      if (groups.size !== 4) throw new Error(`熔炉 ${trackKey}.${side} 应为 4 个语义子组，实际 ${groups.size}`);
    }
    const cross = track.action.filter((w) => track.image.includes(w));
    if (cross.length > 0) throw new Error(`熔炉 ${trackKey} 左右撞词：${cross.join(',')}`);
  }

  // ③ 8 套快捷预设必须覆盖全部 24 模块（全随机是运行时批量赋值，不参与）。
  const presetCovered = new Set();
  for (const preset of diceAndPresets.presets) {
    for (const [id, weight] of Object.entries(preset.weights || {})) if (Number(weight) > 0) presetCovered.add(id);
  }
  for (const mod of singleTurn.modules) {
    if (!presetCovered.has(mod.id)) throw new Error(`快捷预设未覆盖模块：${mod.id}`);
  }

  fs.writeFileSync(path.join(DATA_DIR, 'story_lexicon.json'), JSON.stringify(storyLexicon, null, 2), 'utf8');
  for (const legacyStoryFile of ['story_arc_vectors.json', 'story_arc_skeletons.json']) {
    const legacyPath = path.join(DATA_DIR, legacyStoryFile);
    if (fs.existsSync(legacyPath)) fs.unlinkSync(legacyPath);
  }
  fs.writeFileSync(path.join(DATA_DIR, 'single_turn_pool.json'), JSON.stringify({
    gravityDimensions: singleTurn.gravityDimensions,
    modules: singleTurn.modules,
    delayedSeeds: singleTurn.delayedSeeds,
    contrastFormulas,
    negativeConstraints,
  }, null, 2), 'utf8');
  fs.writeFileSync(path.join(DATA_DIR, 'furnace_and_slots.json'), JSON.stringify({ slotTemplates: singleTurn.slotTemplates, slotBanks: singleTurn.slotBanks, furnace: singleTurn.furnace }, null, 2), 'utf8');
  fs.writeFileSync(path.join(DATA_DIR, 'dice_and_presets.json'), JSON.stringify(diceAndPresets, null, 2), 'utf8');
  console.log('Lexicon build OK:', JSON.stringify({
    ...actual,
    storyDimensionVectors: totalDimVectors,
    furnaceTracks: Object.keys(singleTurn.furnace).length,
    diceDials: Object.keys(diceAndPresets.dials).length,
    quickPresets: diceAndPresets.presets.length,
  }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) main();
