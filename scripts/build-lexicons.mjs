import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');

const FILE_STORY_1 = path.join(ROOT, 'Fate Director 全量纯方向叙事向量词库 (v5.0 3360+完整版).md');
const FILE_STORY_2 = path.join(ROOT, 'Fate Director 全量纯方向叙事向量词库补全篇 (M14补全-M28 + 24套纯方向骨架.md');
const FILE_SINGLE = path.join(ROOT, 'Fate Director 单轮全模块纯方向叙事向量词库 (v5.0 重构版).md');

const META_SLOGAN_REWRITES = {
  'V05#100': '防御微松的瞬间，角色展露出超越表面设定的鲜活本真',
  'V06#100': '脱口而出的话语天然带有角色独一无二的语气指纹与思考惯性',
  'V07#99': '张弛错落的节奏交替推进，让长段相处始终保持新鲜呼吸感',
  'V08#99': '把情绪藏进具体五感细节之中，不靠直白说教点破心意',
  'V08#100': '空气里流动的微弱声响与光线变化，本身便足够承载整场张力',
  'V09#100': '角色顺着自身独立的念头与执拗行动，展现鲜活自主的生命力',
  'V10#91': '多角色按各自当下关注点自然插话接茬，彼此独立流动交织',
  'M02#66': '带着几分接地气的生活烟火气，打破过于精致规整的场景距离感',
  'M03#71': '以极度克制留白的微动作与停顿，传递绵长安静的治愈余温',
  'M06#70': '精明角色在各自意想不到的认知盲区里一本正经地接连翻车',
  'M07#62': '乌龙与包袱接二连三密集响起，几乎不给局中人喘息圆场的空隙',
  'M07#70': '彻底抛开日常的拘谨体面与常规顾忌，放飞脱线展开荒诞闹剧',
  'M08#61': '群像对话按照各自立场与关系亲疏错落流动，彼此独立互动',
  'M09#61': '各方守住体面教养与底线，用带刺的礼貌与潜台词展开暗流交锋',
  'M11#52': '每一丝心动试探都顺着角色独有的性格声线自然流露，绝不甜腻浮夸',
  'M13#69': '经历过这一次毫无保留的坦诚后，角色展现出沉甸甸的真实灵魂重量',
  'M13#70': '一次直击心底的剖白留下绵长后劲，悄悄改变往后许久的相处底色',
  'M15#79': '每一次轻度试探都在越界前半寸点到为止，留出耐人寻味的想象留白',
  'M16#70': '靠着极近距离的氛围、眼神、呼吸与权力微差，把禁忌张力拉满',
  'M16#78': '即便衣着严密整齐，极近的压迫感与体温依然制造出强烈感官刺激',
  'M17#5': '将全部感知聚光灯打在一处具体触感上（湿热温差、掌心阻力或细微水声）',
  'M17#54': '避开单调重复的动作模式，每一步都引入全新的感官焦点或节奏博弈',
  'M17#89': '每一次亲密触碰与呼吸交错都紧扣当下情动，推动彼此羁绊悄然深化',
  'M18#61': '事后温存细密绵长，把“被小心翼翼珍视与温柔善后”的安全感填满',
  'M19#44': '交锋中动作衔接利落干脆、重心与受力真实可感，每招皆有清晰反馈',
  'M19#75': '凌厉痛快又扣人心弦的激烈交锋，余韵让人久久难平',
  'M20#45': '智斗交锋步步为营、伏笔与条件有迹可循，全凭算计与观察逆转胜负',
  'M20#69': '对手与同伴皆保持清醒机敏的头脑，凭阅历与细节博弈决出高下',
  'M21#61': '周遭风土与异质法则借由沿途遭遇自然流露，于细节中感受世界厚度',
  'M23#52': '不急于赶路打卡，而是停驻在旅途中最具人情味与空气感的细碎片段',
  'M23#62': '哪怕只是短暂的近郊漫游，沿途光影与闲谈也透出流动的诗意质感',
  'M23#73': '迎着晨风启程、伴着晚霞歇脚，把每一程都过得舒缓从容而饱满',
  'M24#39': '每一条推论皆严格锚定在先前真实出现的客观细节与时间差之中',
  'M24#60': '线索严密咬合、节奏层层递进，反转既出人意料又完全合乎情理',
  'M25#69': '不靠血腥惊吓，全凭细微的规则违和与逻辑悬念营造刺骨寒意',
  'M25#70': '熟悉日常骤然泛起陌生诡异的质感，令人脊背发凉又欲罢不能',
  'M26#62': '即便是小圈子里的微妙立场角力，也透出步步惊心的利益博弈张力',
  'M27#50': '对手并非愚钝之辈，全靠漂亮的声东击西与时间差信息战稳稳得手',
  'M28#58': '放下非黑即白的简单评判，直面幽微复杂且充满灰度的人性真相',
  'M28#69': '突破常规非黑即白的安稳边界，直抵充满宿命重量与灵魂深度的拉扯',
};

const FORBIDDEN_META_KEYWORDS = [
  '纸片人', 'AI', '读者', '观众', '长线跑团', '叙事语言', '排排坐',
  '安全舒适区', '高水准', '工业糖精', '低俗直白', '机械描写', '设定说明书',
  '流水账', '机械降神', '降智套路', '扁平叙事', '安全叙事边界', '无菌感',
  '审美疲劳', '动作分镜', '空洞对波', '干巴巴', '神棍式', '本格', '社会派',
  '公路电影', '散文诗', '新怪谈', '都市传说', '把笔墨', '笔触写出', '写足',
];

const SINGLE_TURN_REPLACEMENTS = [
  ['静电', '细微刺痛'],
  ['学术', '严谨考据'],
  ['约定“今天丢的脸谁说出去谁是小狗”', '立下极其严肃的保密誓言'],
  ['谁说出去谁是小狗', '极其严肃的保密誓言'],
  ['敲门现身', '意外推门打断并现身'],
  ['敲门', '意外推门打断'],
  ['在走廊或角落', '在私下角落'],
  ['走廊', '私下角落'],
];

const MODULE_META = {
  M01: { family: 'A', familyName: '日常与生活质感', name: '轻日常与空气感' },
  M02: { family: 'A', familyName: '日常与生活质感', name: '活人毛边与生活微摩擦' },
  M03: { family: 'A', familyName: '日常与生活质感', name: '闲适治愈与留白温存' },
  M04: { family: 'A', familyName: '日常与生活质感', name: '经营养成与日常事务推进' },
  M05: { family: 'A', familyName: '日常与生活质感', name: '节庆聚会与特殊时段氛围' },
  M06: { family: 'B', familyName: '喜剧与群像化学', name: '轻喜剧与认知错位' },
  M07: { family: 'B', familyName: '喜剧与群像化学', name: '荒诞脱线与失控升级' },
  M08: { family: 'B', familyName: '喜剧与群像化学', name: '群像日常与多边化学反应', context_req: ['multi_npc'] },
  M09: { family: 'B', familyName: '喜剧与群像化学', name: '暗流修罗场与多方较劲', context_req: ['multi_npc'] },
  M10: { family: 'C', familyName: '情感、纯爱与深度羁绊', name: '慢热破冰与暗糖偏心' },
  M11: { family: 'C', familyName: '情感、纯爱与深度羁绊', name: '恋爱拉扯与双向试探' },
  M12: { family: 'C', familyName: '情感、纯爱与深度羁绊', name: '热恋黏糊与日常甜度' },
  M13: { family: 'C', familyName: '情感、纯爱与深度羁绊', name: '灵魂剖白与脆弱托付' },
  M14: { family: 'C', familyName: '情感、纯爱与深度羁绊', name: '照料依赖与无声守护' },
  M15: { family: 'D', familyName: '擦边与亲密光谱', name: '暧昧挑逗与感官试探', tier: 'edge_tease' },
  M16: { family: 'D', familyName: '擦边与亲密光谱', name: '极限寸止与禁忌张力', tier: 'edge_tease' },
  M17: { family: 'D', familyName: '擦边与亲密光谱', name: '亲密前戏与节奏拉扯', tier: 'nsfw_play' },
  M18: { family: 'D', familyName: '擦边与亲密光谱', name: '深度沉沦、反差破防与事后余韵', tier: 'nsfw_play' },
  M19: { family: 'E', familyName: '冒险、智斗与世界冲突', name: '热血交锋与战局反转' },
  M20: { family: 'E', familyName: '冒险、智斗与世界冲突', name: '机制智斗与信息博弈' },
  M21: { family: 'E', familyName: '冒险、智斗与世界冲突', name: '未知探索与奇遇变数' },
  M22: { family: 'E', familyName: '冒险、智斗与世界冲突', name: '承压求生与绝境周旋' },
  M23: { family: 'E', familyName: '冒险、智斗与世界冲突', name: '漫游迁徙与沿途见闻' },
  M24: { family: 'F', familyName: '悬疑、权谋与高概念', name: '线索推理与真相剥离' },
  M25: { family: 'F', familyName: '悬疑、权谋与高概念', name: '规则异化与日常违和' },
  M26: { family: 'F', familyName: '悬疑、权谋与高概念', name: '权谋博弈与立场站队' },
  M27: { family: 'F', familyName: '悬疑、权谋与高概念', name: '精密共犯与隐秘行动' },
  M28: { family: 'F', familyName: '悬疑、权谋与高概念', name: '认知错位、宿命与伦理灰区' },
};

const SINGLE_MODULE_ORDER = [
  { id: 'life_friction', num: '①', name: '物理微摩擦与环境落地', icon: '☕', color: '#6b9b8e', safeRandom: true, category: 'daily' },
  { id: 'human_quirk', num: '②', name: '活人毛边与反差破功', icon: '🎭', color: '#7aa874', safeRandom: true, category: 'daily' },
  { id: 'romance_sweet', num: '③', name: '慢热暧昧与纯爱拉扯', icon: '💕', color: '#d97a96', safeRandom: true, category: 'emotion', context_req: ['affinity_mid'] },
  { id: 'ensemble_banter', num: '④', name: '群像化学与多边互动', icon: '🥂', color: '#6b96c4', safeRandom: true, category: 'group', context_req: ['multi_npc'] },
  { id: 'world_alive', num: '⑤', name: '外部世界与生态呼吸', icon: '🍃', color: '#5fa897', safeRandom: true, category: 'daily' },
  { id: 'mystery_hook', num: '⑥', name: '探索好奇与轻度悬念', icon: '🔍', color: '#7e78b8', safeRandom: false, category: 'drama' },
  { id: 'dilemma_bargain', num: '⑦', name: '心理博弈与趣味两难', icon: '⚖️', color: '#8f74ab', safeRandom: false, category: 'drama' },
  { id: 'slice_vibe', num: '⑧', name: '留白治愈与空气滤镜', icon: '🫧', color: '#76b5c5', safeRandom: true, category: 'daily' },
  { id: 'edge_tease', num: '⑨', name: '极致擦边与临界寸止', icon: '🔥', color: '#d9843b', safeRandom: false, category: 'edge_tease', tier: 'edge_tease' },
  { id: 'nsfw_play', num: '⑩', name: '亲密实战与感官潮汐', icon: '💋', color: '#b54865', safeRandom: false, category: 'nsfw_play', tier: 'nsfw_play' },
  { id: 'bond_depth', num: '⑪', name: '羁绊深潜与灵魂剖白', icon: '🕯️', color: '#6c85ad', safeRandom: false, category: 'drama' },
  { id: 'comedy_chaos', num: '⑫', name: '荒诞喜剧与脱线整活', icon: '🎪', color: '#d4a24c', safeRandom: true, category: 'daily' },
  { id: 'caretaking_vuln', num: '⑬', name: '照料依赖与脆弱卸防', icon: '🩹', color: '#d18888', safeRandom: true, category: 'emotion' },
  { id: 'jealousy_arena', num: '⑭', name: '暗流修罗场与体面较劲', icon: '🦊', color: '#c46a87', safeRandom: false, category: 'group', context_req: ['multi_npc'] },
];

function parseNumberedStream(text) {
  const results = [];
  const normalized = text.replace(/\r?\n/g, '、').replace(/、+/g, '、');
  const regex = /(?:^|、)\s*(\d+)\.\s*([^]*?)(?=(?:、\s*\d+\.\s)|$)/g;
  let m;
  while ((m = regex.exec(normalized)) !== null) {
    const num = Number(m[1]);
    const content = m[2].replace(/^、+|、+$/g, '').trim();
    if (content) results.push({ num, content });
  }
  return results;
}

function buildStoryArcAssets(rewriteLog) {
  const raw1 = fs.readFileSync(FILE_STORY_1, 'utf8');
  const raw2 = fs.readFileSync(FILE_STORY_2, 'utf8');
  const dimensions = [];
  const modules = [];

  const lines1 = raw1.split(/\r?\n/);
  let current = null;
  let buffer = [];

  const flush1 = () => {
    if (!current) return;
    const joined = buffer.join('\n').trim();
    let items = parseNumberedStream(joined);
    if (current.id === 'M14') items = items.filter((it) => it.num <= 10);
    current._rawItems = items;
    if (current.kind === 'V') dimensions.push(current);
    else modules.push(current);
    current = null;
    buffer = [];
  };

  for (const line of lines1) {
    const vMatch = line.match(/^###\s+(V\d{2})\s*·\s*(.+?)（/);
    const mMatch = line.match(/^####\s+(M\d{2})\s*·\s*(.+?)（/);
    if (vMatch) {
      flush1();
      current = { kind: 'V', id: vMatch[1], name: vMatch[2].trim() };
    } else if (mMatch) {
      flush1();
      current = { kind: 'M', id: mMatch[1], name: mMatch[2].trim() };
    } else if (/^---/.test(line) || /^##\s+/.test(line)) {
      flush1();
    } else if (current && line.trim()) {
      buffer.push(line.trim());
    }
  }
  flush1();

  const lines2 = raw2.split(/\r?\n/);
  let current2 = null;
  let buffer2 = [];
  let inSkeletons = false;
  const skeletonRows = [];
  let currentSkGroup = '';

  const flush2 = () => {
    if (!current2) return;
    const joined = buffer2.join('\n').trim();
    const items = parseNumberedStream(joined);
    if (current2.id === 'M14') {
      const m14 = modules.find((m) => m.id === 'M14');
      if (!m14) throw new Error('M14 base not found in File 1');
      m14._rawItems = m14._rawItems.concat(items);
    } else {
      current2._rawItems = items;
      modules.push(current2);
    }
    current2 = null;
    buffer2 = [];
  };

  for (const line of lines2) {
    if (/^##\s+五、/.test(line)) {
      flush2();
      inSkeletons = true;
      continue;
    }
    if (inSkeletons) {
      const grpMatch = line.match(/^###\s+([A-C])\.\s*(.+)$/);
      if (grpMatch) {
        currentSkGroup = `${grpMatch[1]}. ${grpMatch[2].trim()}`;
        continue;
      }
      const rowMatch = line.match(/^\|\s*`(sk_[^`]+)`\s*\|\s*([^|]+)\|\s*([^|]+)\|$/);
      if (rowMatch) {
        const beats = rowMatch[3]
          .trim()
          .split(/\s*→\s*/)
          .map((b) => b.replace(/^\d+\.\s*/, '').trim())
          .filter(Boolean);
        skeletonRows.push({
          id: rowMatch[1].trim(),
          title: rowMatch[2].trim(),
          group: currentSkGroup,
          beats,
        });
      }
      continue;
    }
    const mMatch = line.match(/^####\s+(M\d{2})\s*·\s*(.+?)（/);
    if (mMatch) {
      flush2();
      current2 = { kind: 'M', id: mMatch[1], name: mMatch[2].trim() };
    } else if (/^---/.test(line) || /^##\s+/.test(line)) {
      flush2();
    } else if (current2 && line.trim()) {
      buffer2.push(line.trim());
    }
  }
  flush2();

  const memoryRe = /(前文|旧事|回声|兑现)/;
  const cleanVectorList = (groupList) =>
    groupList.map((grp) => {
      const vectors = grp._rawItems.map((it) => {
        const key = `${grp.id}#${it.num}`;
        let text = it.content;
        if (META_SLOGAN_REWRITES[key]) {
          rewriteLog.push({ key, from: text, to: META_SLOGAN_REWRITES[key] });
          text = META_SLOGAN_REWRITES[key];
        }
        const entry = {
          id: `${grp.id}_${String(it.num).padStart(3, '0')}`,
          index: it.num,
          text,
        };
        if (memoryRe.test(text)) {
          entry.minTurn = 6;
          entry.tags = ['memory'];
        }
        return entry;
      });
      const meta = MODULE_META[grp.id] || {};
      const out = { id: grp.id, name: grp.name, count: vectors.length, vectors };
      if (meta.family) out.family = meta.family;
      if (meta.familyName) out.familyName = meta.familyName;
      if (meta.context_req) out.context_req = meta.context_req;
      if (meta.tier) out.tier = meta.tier;
      return out;
    });

  const skeletons = skeletonRows.map((sk) => {
    const out = { ...sk };
    if (sk.id === 'sk_edge_tension') out.tier = 'edge_tease';
    if (sk.id === 'sk_nsfw_wave') out.tier = 'nsfw_play';
    if (sk.id === 'sk_ensemble_festival') out.context_req = ['multi_npc'];
    return out;
  });

  return {
    dimensions: cleanVectorList(dimensions),
    modules: cleanVectorList(modules),
    skeletons,
  };
}

function applySingleTurnReplacements(str) {
  let out = str;
  for (const [from, to] of SINGLE_TURN_REPLACEMENTS) {
    if (out.includes(from)) out = out.split(from).join(to);
  }
  return out;
}

function buildSingleTurnAssets(singleRewriteLog) {
  const raw3 = fs.readFileSync(FILE_SINGLE, 'utf8');
  const lines = raw3.split(/\r?\n/);

  const gravityDimensions = [];
  const modules = [];
  const delayedSeeds = [];
  const slotTemplates = [];
  const slotBanks = {};
  const furnace = {
    general: { action: [], image: [] },
    intimate: { action: [], image: [] },
    dramatic: { action: [], image: [] },
  };

  let section = '';
  let currentMod = null;
  let furnaceTrack = '';
  const memDetectRe = /(前文|旧事|旧约|陈年|兑现|黑历史|后台伏笔|之前托人)/;

  for (const line of lines) {
    if (/^##\s+一、/.test(line)) { section = 'gravity'; continue; }
    if (/^##\s+二、/.test(line)) { section = 'modules'; continue; }
    if (/^##\s+三、/.test(line)) { section = 'seeds'; currentMod = null; continue; }
    if (/^##\s+四、/.test(line)) { section = 'slots'; continue; }
    if (/^##\s+五、/.test(line)) { section = 'furnace'; continue; }
    if (/^##\s+六、/.test(line)) { section = 'done'; continue; }

    if (section === 'gravity') {
      const gm = line.match(/^\|\s*`(F\d{2})`\s*\|\s*\*\*([^*]+)\*\*\s*\|\s*(\d+%)\s*\|\s*(.+?)\s*\|$/);
      if (gm) {
        const guide = gm[4].trim();
        const item = { id: gm[1], name: gm[2].trim(), weight: Number(gm[3].replace('%', '')), guide };
        if (guide.includes('minTurn: 6') || memDetectRe.test(guide)) item.minTurn = 6;
        gravityDimensions.push(item);
      }
    } else if (section === 'modules') {
      const modHead = line.match(/^###\s+([①-⑭])\s+(?:【新增】)?(.+?)\s*（`([a-z_]+)`\s*·\s*\d+\s*条）/);
      if (modHead) {
        const meta = SINGLE_MODULE_ORDER.find((m) => m.id === modHead[3]);
        if (!meta) throw new Error(`Unknown single turn module: ${modHead[3]}`);
        currentMod = {
          id: meta.id, num: meta.num, name: meta.name, icon: meta.icon, color: meta.color,
          category: meta.category, safeRandom: meta.safeRandom,
          ...(meta.tier ? { tier: meta.tier } : {}),
          ...(meta.context_req ? { context_req: meta.context_req } : {}),
          cards: [],
        };
        modules.push(currentMod);
        continue;
      }
      if (currentMod) {
        const cardMatch = line.match(/^(\d+)\.\s+\*\*`([^`]+)`\s*(.+?)\*\*(?:（`minTurn:\s*(\d+)`）)?：(.+)$/);
        if (cardMatch) {
          const idx = Number(cardMatch[1]);
          const bracketRaw = cardMatch[2];
          let title = cardMatch[3].trim();
          const explicitMinTurn = cardMatch[4] ? Number(cardMatch[4]) : null;
          let body = cardMatch[5].trim();
          const origCombined = `${title}：${body}`;
          title = applySingleTurnReplacements(title);
          body = applySingleTurnReplacements(body);
          if (`${title}：${body}` !== origCombined) {
            singleRewriteLog.push({ key: `${currentMod.id}#${idx}`, from: origCombined, to: `${title}：${body}` });
          }
          const tags = [...bracketRaw.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1]);
          const primaryParts = tags[0].split('·');
          const level = primaryParts[0];
          const mood = primaryParts[1] || '轻松';
          const subtags = tags.slice(1);
          const needsMemory = subtags.includes('memory') || memDetectRe.test(title) || memDetectRe.test(body);
          if (needsMemory && !subtags.includes('memory')) subtags.push('memory');

          const card = {
            id: `${currentMod.id}_${String(idx).padStart(2, '0')}`,
            index: idx, moduleId: currentMod.id, level, mood, subtags, title, text: body,
          };
          if (explicitMinTurn !== null) card.minTurn = explicitMinTurn;
          else if (needsMemory) card.minTurn = 6;
          if (currentMod.context_req) card.context_req = [...currentMod.context_req];
          if (currentMod.tier) card.tier = currentMod.tier;
          currentMod.cards.push(card);
        }
      }
    } else if (section === 'seeds') {
      const sm = line.match(/^\|\s*`(seed_\d+)`\s*\|\s*([^|]+)\|\s*([^|]+)\|\s*([^|]+)\|\s*([^|]+)\|$/);
      if (sm) {
        const [minD, maxD] = sm[3].trim().replace(/轮/, '').trim().split(/[–-]/).map((n) => Number(n.trim()));
        delayedSeeds.push({
          id: sm[1].trim(), name: sm[2].trim(), minDelay: minD, maxDelay: maxD,
          stage1: applySingleTurnReplacements(sm[4].trim()),
          stage2: applySingleTurnReplacements(sm[5].trim()),
        });
      }
    } else if (section === 'slots') {
      const tm = line.match(/^模板\s*(\d+)（([^）]+)）：(.+)$/);
      if (tm) {
        const name = tm[2].trim();
        let tier = 'general';
        if (name.includes('擦边') || name.includes('隐秘刺激')) tier = 'edge_tease';
        else if (name.includes('亲密') || name.includes('破防与余韵')) tier = 'nsfw_play';
        else if (name.includes('纯爱') || name.includes('灵魂')) tier = 'dramatic';
        slotTemplates.push({ id: `tpl_${String(tm[1]).padStart(2, '0')}`, index: Number(tm[1]), name, tier, template: tm[3].trim() });
      }
      const bm = line.match(/^\*\s+\*\*`([^`]+)`（\d+\s*词）\*\*：(.+)$/);
      if (bm) {
        slotBanks[bm[1].trim()] = bm[2].split('｜').map((w) => applySingleTurnReplacements(w.trim())).filter(Boolean);
      }
    } else if (section === 'furnace') {
      if (line.includes('通用日常')) { furnaceTrack = 'general'; continue; }
      if (line.includes('擦边 / 亲密')) { furnaceTrack = 'intimate'; continue; }
      if (line.includes('深情与戏剧')) { furnaceTrack = 'dramatic'; continue; }
      const fm = line.match(/^\s*\*\s+\*\*([^*（]+)（\d+）\*\*：(.+)$/);
      if (fm && furnaceTrack) {
        const label = fm[1].trim();
        const words = fm[2].split('、').map((w) => w.trim()).filter(Boolean);
        if (label.includes('动作') || label.includes('节奏') || label.includes('心境')) furnace[furnaceTrack].action = words;
        else furnace[furnaceTrack].image = words;
      }
    }
  }

  return { gravityDimensions, modules, delayedSeeds, slotTemplates, slotBanks, furnace };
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
    { id: 'daily', name: '日常', icon: '🍵', dial: 'daily', weights: { life_friction: 1, human_quirk: 1, world_alive: 1, slice_vibe: 1 } },
    { id: 'romance', name: '暧昧', icon: '💕', dial: 'romance', weights: { romance_sweet: 2, slice_vibe: 1, human_quirk: 1, caretaking_vuln: 1 } },
    { id: 'edge_tease', name: '擦边', icon: '🔥', dial: 'edge_tease', weights: { edge_tease: 2, romance_sweet: 1 } },
    { id: 'nsfw_play', name: '色色', icon: '💋', dial: 'nsfw_play', weights: { nsfw_play: 2, edge_tease: 1 } },
    { id: 'ensemble', name: '群像', icon: '🥂', dial: 'daily', weights: { ensemble_banter: 2, comedy_chaos: 1, world_alive: 1, jealousy_arena: 1 } },
    { id: 'comedy', name: '乐子', icon: '🎪', dial: 'daily', weights: { comedy_chaos: 2, human_quirk: 1, life_friction: 1 } },
    { id: 'mystery', name: '悬念', icon: '🔍', dial: 'daily', weights: { mystery_hook: 2, dilemma_bargain: 1, bond_depth: 1, world_alive: 1 } },
    { id: 'random_all', name: '全随机', icon: '🌀', dial: 'daily', isFullRandom: true, weights: {} },
  ];

  const map14to28 = {
    life_friction: ['M01', 'M02'], human_quirk: ['M02', 'M06'], romance_sweet: ['M10', 'M11', 'M12'],
    ensemble_banter: ['M08'], world_alive: ['M01', 'M05', 'M23'], mystery_hook: ['M21', 'M24', 'M25'],
    dilemma_bargain: ['M20', 'M26', 'M28'], slice_vibe: ['M01', 'M03'], edge_tease: ['M15', 'M16'],
    nsfw_play: ['M17', 'M18'], bond_depth: ['M13', 'M28'], comedy_chaos: ['M06', 'M07'],
    caretaking_vuln: ['M14', 'M03'], jealousy_arena: ['M09'],
  };

  return { dials, presets, map14to28, safeRandomDefaultIds: SINGLE_MODULE_ORDER.filter((m) => m.safeRandom).map((m) => m.id) };
}

function main() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const storyRewriteLog = [];
  const singleRewriteLog = [];
  const storyArc = buildStoryArcAssets(storyRewriteLog);
  const singleTurn = buildSingleTurnAssets(singleRewriteLog);
  const diceAndPresets = buildDiceAndPresets();

  const totalDimVectors = storyArc.dimensions.reduce((acc, d) => acc + d.count, 0);
  const totalModVectors = storyArc.modules.reduce((acc, m) => acc + m.count, 0);
  const totalSingleCards = singleTurn.modules.reduce((acc, m) => acc + m.cards.length, 0);
  const furnaceCount =
    singleTurn.furnace.general.action.length * singleTurn.furnace.general.image.length +
    singleTurn.furnace.intimate.action.length * singleTurn.furnace.intimate.image.length +
    singleTurn.furnace.dramatic.action.length * singleTurn.furnace.dramatic.image.length;

  for (const d of storyArc.dimensions) {
    for (const v of d.vectors) {
      for (const kw of FORBIDDEN_META_KEYWORDS) if (v.text.includes(kw)) throw new Error(`Leak in ${v.id}`);
    }
  }
  for (const m of storyArc.modules) {
    for (const v of m.vectors) {
      for (const kw of FORBIDDEN_META_KEYWORDS) if (v.text.includes(kw)) throw new Error(`Leak in ${v.id}`);
    }
  }
  if (totalDimVectors !== 1200 || totalModVectors !== 2160 || storyArc.skeletons.length !== 24 || totalSingleCards !== 312 || furnaceCount !== 7700) {
    throw new Error(`Count mismatch: ${totalDimVectors}/${totalModVectors}/${storyArc.skeletons.length}/${totalSingleCards}/${furnaceCount}`);
  }

  const manifestMeta = {
    version: '2.0.0',
    generatedAt: new Date().toISOString(),
    counts: {
      storyDimensions: storyArc.dimensions.length, storyDimensionVectors: totalDimVectors,
      storyModules: storyArc.modules.length, storyModuleVectors: totalModVectors,
      storyTotalVectors: totalDimVectors + totalModVectors, storySkeletons: storyArc.skeletons.length,
      singleGravityDimensions: singleTurn.gravityDimensions.length, singleModules: singleTurn.modules.length,
      singleCards: totalSingleCards, delayedSeeds: singleTurn.delayedSeeds.length,
      slotTemplates: singleTurn.slotTemplates.length, slotBankCount: Object.keys(singleTurn.slotBanks).length,
      furnaceCombinations: furnaceCount, diceDials: Object.keys(diceAndPresets.dials).length,
      quickPresets: diceAndPresets.presets.length,
    },
    rewrittenStoryItems: storyRewriteLog,
    rewrittenSingleTurnItems: singleRewriteLog,
  };

  fs.writeFileSync(path.join(DATA_DIR, 'story_arc_vectors.json'), JSON.stringify({ dimensions: storyArc.dimensions, modules: storyArc.modules }, null, 2), 'utf8');
  fs.writeFileSync(path.join(DATA_DIR, 'story_arc_skeletons.json'), JSON.stringify({ skeletons: storyArc.skeletons }, null, 2), 'utf8');
  fs.writeFileSync(path.join(DATA_DIR, 'single_turn_pool.json'), JSON.stringify({ gravityDimensions: singleTurn.gravityDimensions, modules: singleTurn.modules, delayedSeeds: singleTurn.delayedSeeds }, null, 2), 'utf8');
  fs.writeFileSync(path.join(DATA_DIR, 'furnace_and_slots.json'), JSON.stringify({ slotTemplates: singleTurn.slotTemplates, slotBanks: singleTurn.slotBanks, furnace: singleTurn.furnace }, null, 2), 'utf8');
  fs.writeFileSync(path.join(DATA_DIR, 'dice_and_presets.json'), JSON.stringify(diceAndPresets, null, 2), 'utf8');
  fs.writeFileSync(path.join(DATA_DIR, 'manifest.meta.json'), JSON.stringify(manifestMeta, null, 2), 'utf8');
  console.log('Lexicon build OK:', JSON.stringify(manifestMeta.counts));
}

main();
