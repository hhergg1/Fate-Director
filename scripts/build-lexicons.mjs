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
      id: 'daily', name: '轻日常', icon: '🍵',
      tiers: [
        { min: 1, max: 5, tier: 'crit_fail', label: '大翻车/意外喜剧', cue: '事情以滑稽无害的方式彻底出糗或反向偏离预期，但毫无真实伤害，化作好笑的生活插曲。' },
        { min: 6, max: 25, tier: 'fail', label: '轻微受阻/可爱小波折', cue: '遇上一点接地气的小卡壳、嘴硬露馅或慢半拍窘境，需要顺手找补或搭把手。' },
        { min: 26, max: 55, tier: 'mixed', label: '平稳有微澜', cue: '结果大致顺利，唯独在细枝末节处留下一丝耐人寻味的小插曲或微妙停顿。' },
        { min: 56, max: 85, tier: 'success', label: '顺遂小确幸', cue: '顺手推进得恰好合心意，还附带一点意料之外的轻松愉悦或贴心照应。' },
        { min: 86, max: 95, tier: 'great', label: '惊艳超常', cue: '表现格外利落漂亮，让在场者不由得刮目相看、露出一瞬间的惊喜反应。' },
        { min: 96, max: 100, tier: 'crit_success', label: '命运高光/绝佳巧合', cue: '天时地利与人意严丝合缝咬合，撞出令人会心一笑的绝妙高光时刻。' },
      ],
    },
    romance: {
      id: 'romance', name: '恋爱暧昧', icon: '💕',
      tiers: [
        { min: 1, max: 5, tier: 'crit_fail', label: '羞耻破功/可爱翻车', cue: '原本想帅气或从容表达心意，却一秒破功露馅、语无伦次或闹出让人耳根通红的小乌龙。' },
        { min: 6, max: 25, tier: 'fail', label: '轻微错拍/嘴硬卡壳', cue: '试探稍微失手半拍或被对方一句反问堵住，气氛反而生出微妙又可爱的拉扯感。' },
        { min: 26, max: 55, tier: 'mixed', label: '微温试探有留白', cue: '信号准确递了出去，对方虽未直接挑明却心照不宣地接住了暗流。' },
        { min: 56, max: 85, tier: 'success', label: '心动命中/温柔偏心', cue: '举动恰到好处戳中对方心坎，换来藏不住的柔和眼神与不经意的偏爱回馈。' },
        { min: 86, max: 95, tier: 'great', label: '直球撩动/防线松动', cue: '不经意的举动产生远超预期的撩动效果，让对方平日维持的矜持瞬间松动。' },
        { min: 96, max: 100, tier: 'crit_success', label: '灵魂共振/极致心动', cue: '视线、气氛与时机在毫厘间完美共振，留下一幕足以被铭记许久的心动瞬间。' },
      ],
    },
    edge_tease: {
      id: 'edge_tease', name: '极致擦边', icon: '🔥',
      tiers: [
        { min: 1, max: 5, tier: 'crit_fail', label: '临界失守/反被拿捏', cue: '原本打算游刃有余撩拨对方，却被对方一个反杀瞬间攻守易形，自己先乱了呼吸。' },
        { min: 6, max: 25, tier: 'fail', label: '意外打断/悬而未决', cue: '正要贴近的瞬间被外界小动静或自身微窘打断，热度未散反增焦灼悬念。' },
        { min: 26, max: 55, tier: 'mixed', label: '有来有回/势均力敌', cue: '试探与克制恰好打成平手，空气温度缓缓升高却依然稳稳悬在红线之外。' },
        { min: 56, max: 85, tier: 'success', label: '精准试探/呼吸微乱', cue: '不着痕迹地踩中对方敏感边缘，换来一声被极力压住的轻颤或失神停顿。' },
        { min: 86, max: 95, tier: 'great', label: '寸止满分/张力拉丝', cue: '只差半寸便要越界的距离拿捏得滴水不漏，把对方的克制逼到临界边缘。' },
        { min: 96, max: 100, tier: 'crit_success', label: '危险共犯/极限蛊惑', cue: '在极具张力的氛围下完成一次毫无破绽的极限越界试探，空气烫得发颤。' },
      ],
    },
    nsfw_play: {
      id: 'nsfw_play', name: '亲密色色', icon: '💋',
      tiers: [
        { min: 1, max: 5, tier: 'crit_fail', label: '敏感破防/瞬间软脚', cue: '刺激精准撞上最招架不住的弱点，平日的从容或主导感一秒瓦解，只剩失控轻颤。' },
        { min: 6, max: 25, tier: 'fail', label: '耐力告急/呼吸失序', cue: '略微急切或笨拙的小插曲惹来轻笑与喘息错拍，真实的人体反应反而更添粘腻感。' },
        { min: 26, max: 55, tier: 'mixed', label: '细腻贴合/缓步升温', cue: '动作与呼吸稳稳咬合节拍，感官热度如同潮汐一样一层层耐心叠加。' },
        { min: 56, max: 85, tier: 'success', label: '契合入微/情动深处', cue: '精准踩中彼此最偏爱的角度与力道，引发藏不住的尾音轻哼与本能缠紧。' },
        { min: 86, max: 95, tier: 'great', label: '防线崩塌/沉沦失神', cue: '连绵的感官冲击彻底融化理智自持，平日绝不示人的柔软与依赖悉数倾泻。' },
        { min: 96, max: 100, tier: 'crit_success', label: '潮汐巅峰/身心共鸣', cue: '感官与爱意在顶峰完全交融，迎来令人彻底失神、余颤绵长的极致高光时刻。' },
      ],
    },
    drama: {
      id: 'drama', name: '冒险正剧', icon: '🎭',
      tiers: [
        { min: 1, max: 5, tier: 'crit_fail', label: '致命破绽/局势急转', cue: '判断出现严重误算或关键防线露出破绽，引出突发危机与紧迫压力（绝不强行抹杀角色）。' },
        { min: 6, max: 25, tier: 'fail', label: '计划受阻/付出代价', cue: '行动遭遇预期之外的阻力或规则反制，虽未彻底失败却必须付出额外代价或临时改道。' },
        { min: 26, max: 55, tier: 'mixed', label: '险中求稳/留有隐患', cue: '勉强达成眼下阶段性目的，但留下了一处暗藏后患或有待解决的微弱缺口。' },
        { min: 56, max: 85, tier: 'success', label: '稳健推进/占得先机', cue: '判断精准且执行利落，顺利破开眼前的阻碍并握住下一拍的主动权。' },
        { min: 86, max: 95, tier: 'great', label: '奇谋破局/惊艳逆转', cue: '敏锐抓住对手忽略的细微漏洞，以小博大打出极具戏剧张力的漂亮反制。' },
        { min: 96, max: 100, tier: 'crit_success', label: '命运眷顾/名场面定乾坤', cue: '前期埋下的线索与当下决断在毫厘间完美咬合，一举扭转大局定格高光。' },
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
    { id: 'mystery', name: '悬念', icon: '🔍', dial: 'drama', weights: { mystery_hook: 2, dilemma_bargain: 1, bond_depth: 1, world_alive: 1 } },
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
