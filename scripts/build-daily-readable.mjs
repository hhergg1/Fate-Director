/**
 * 生成「纯可读版」日常词库：直接读取 data/*.json 渲染成便于阅读的 Markdown。
 *
 * 定位：仅供阅读的镜像，**绝不是构建输入**。
 * 唯一源文档是 lexicon_daily_pure.md（build-lexicons.mjs 只读它）。
 * 因为从产物生成，它永远与实际运行的数据一致，不会出现第三份不同步副本。
 *
 * 用法：node scripts/build-daily-readable.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'data');
const OUT = path.join(ROOT, 'lexicon_daily_readable.md');

const readJson = (name) => JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf8'));

const daily = readJson('single_turn_pool.json');
const furnaceSlots = readJson('furnace_and_slots.json');

const DOMAIN_TITLES = {
  life: '🌿 日常与共处',
  romance: '💗 情感与亲密',
  social: '🎭 关系与博弈',
  world: '🧭 世界与危机',
};
const DOMAIN_ORDER = ['life', 'romance', 'social', 'world'];
const FURNACE_TITLES = {
  general: '通用日常 / 对话与喜剧',
  intimate: '擦边与亲密感官',
  dramatic: '深情 / 裂痕与暗面张力',
  combat: '战术交锋',
  journey: '旅途 / 探索与惊悚求生',
  social: '社交交涉与权力位差',
  craft: '共事协作与技艺磨合',
  conflict: '冲突碰撞',
};
const POLARITY_TITLES = { positive: '☀️ 正面', negative: '⚡ 负面', '*': '🔀 兼容' };
const AUDIENCE_TITLES = { solo_ok: '单人可', need_duo: '需双人', need_group: '需三人+' };
const itemTag = (item) => `〔${POLARITY_TITLES[item?.polarity] || item?.polarity || '兼容'} · ${AUDIENCE_TITLES[item?.audience] || item?.audience || '单人可'}〕`;

const domainLabel = (domains) => {
  const list = Array.isArray(domains) ? domains : [];
  if (list.length === 0) return '通用';
  return list.map((d) => (d === '*' ? '通用' : (DOMAIN_TITLES[d] || d).replace(/^\S+\s/, ''))).join(' / ');
};
const domainTag = (domains) => {
  const list = Array.isArray(domains) ? domains : [];
  return `〔${list.length ? list.map((d) => (d === '*' ? '*' : d)).join('/') : '*'}〕`;
};

const lines = [];
const push = (...xs) => lines.push(...xs);

const totalCards = daily.modules.reduce((sum, m) => sum + m.cards.length, 0);
const totalFurnace = Object.values(furnaceSlots.furnace)
  .reduce((sum, t) => sum + t.action.length * t.image.length, 0);

push(
  '# Fate & Weave · 日常模块词库（v7.1 可读版）',
  '',
  '> 本文件由 `node scripts/build-daily-readable.mjs` 从 `data/*.json` **自动生成**，仅供阅读，**不是构建输入**。',
  '> 唯一源文档是 `lexicon_daily_pure.md`；要改内容请改它并重新构建，本文件会随之重生。',
  '',
  '## 总览',
  '',
  '| 区块 | 规模 |',
  '| :--- | :--- |',
  `| 叙事向量维度 | ${daily.gravityDimensions.length} 维 |`,
  `| 主题方向模块 | ${daily.modules.length} 个（正面 ${daily.modules.filter((m) => m.polarity === 'positive').length} · 负面 ${daily.modules.filter((m) => m.polarity === 'negative').length}） |`,
  `| 情景词卡 | ${totalCards} 张 |`,
  `| 分支演化伏笔 | ${daily.delayedSeeds.length} 套 |`,
  `| 纯方向槽位 | ${furnaceSlots.slotTemplates.length} 套模板 · ${Object.keys(furnaceSlots.slotBanks).length} 张隔离词表 |`,
  `| 灵感熔炉 | ${Object.keys(furnaceSlots.furnace).length} 轨 · ${totalFurnace} 组合 |`,
  `| 导演减法禁令 | ${daily.negativeConstraints.length} 条 |`,
  `| 错频对撞配方 | ${daily.contrastFormulas.length} 套 |`,
  '',
);

// ---------------------------------------------------------------- 一、向量维度
push('## 一、18 大正交叙事向量维度（底层引力焦点）', '', '| 维度 ID | 名称 | 默认权重 | 极性与人数 | 喂给 AI 的纯方向引力导向 |', '| :--- | :--- | :---: | :--- | :--- |');
for (const d of daily.gravityDimensions) {
  const minTurnNote = d.minTurn && !d.guide.includes('minTurn') ? `（\`minTurn: ${d.minTurn}\`）` : '';
  push(`| \`${d.id}\` | **${d.name}** | ${d.weight}% | ${itemTag(d)} | ${d.guide}${minTurnNote} |`);
}
push('');

// ---------------------------------------------------------------- 二、主题模块
push(`## 二、${daily.modules.length} 大单轮主题方向模块（4 大域）`, '');
for (const domain of DOMAIN_ORDER) {
  const mods = daily.modules.filter((m) => m.domain === domain);
  push(`### ${DOMAIN_TITLES[domain]}（\`${domain}\` · ${mods.length} 模块）`, '');
  for (const mod of mods) {
    push(`#### ${mod.num} ${mod.name}（\`${mod.id}\` · ${mod.cards.length} 条）${itemTag(mod)}`, '');
    for (const card of mod.cards) {
      const tags = [`\`[${card.level}·${card.mood}]\``, itemTag(card)];
      if (card.motifs?.length) tags.push(`\`[motif:${card.motifs.join(',')}]\``);
      if (card.phase) tags.push(`\`[phase:${card.phase}]\``);
      push(`${card.index}. **${card.title}** ${tags.join(' ')}：${card.text}`);
    }
    push('');
  }
}

// ---------------------------------------------------------------- 三、伏笔
push(`## 三、分支演化伏笔库（${daily.delayedSeeds.length} 套）`, '');
push('> 单聊最多 1 条在途；Swipe 幂等；分支只读上轮氛围，绝不读取命运骰点。', '');
for (const seed of daily.delayedSeeds) {
  push(
    `### ${seed.name}`,
    '',
    `- **适用域**：${domainLabel(seed.domains)} · **延迟**：${seed.minDelay}–${seed.maxDelay} 轮${itemTag(seed)} · \`${seed.id}\``,
    `- **前兆**：${seed.stage1}`,
    ...(seed.polarity === 'negative'
      ? [
        `- **负向发酵回收**：${seed.branches?.ferment || seed.stage2}`,
        `- **负向僵局回收**：${seed.branches?.stalemate || ''}`,
        `- **负向爆发回收**：${seed.branches?.erupt || ''}`,
      ]
      : [
        `- **温情顺滑回收**：${seed.branches?.warm || seed.stage2}`,
        `- **滑稽乌龙回收**：${seed.branches?.comedic || ''}`,
        `- **轻悬念暗流回收**：${seed.branches?.suspense || ''}`,
      ]),
    '',
  );
}

// ---------------------------------------------------------------- 四、槽位
push(`## 四、纯方向组合槽位（${furnaceSlots.slotTemplates.length} 套模板 · ${Object.keys(furnaceSlots.slotBanks).length} 张隔离词表）`, '');
push('### 槽位模板', '');
for (const tpl of furnaceSlots.slotTemplates) {
  push(`${tpl.index}. **${tpl.name}**〔${(tpl.domains || []).join('/')}〕${itemTag(tpl)}：${tpl.template}`);
}
push('', '### 隔离词表', '');
for (const [name, words] of Object.entries(furnaceSlots.slotBanks)) {
  push(`#### ${name}（${words.length} 词）`, '', words.join('｜'), '');
}

// ---------------------------------------------------------------- 五、熔炉
push(`## 五、灵感熔炉（${Object.keys(furnaceSlots.furnace).length} 轨）`, '');
push('> 每轨左右两轴各 4 个语义子组；抽词时严格异组配对，左右绝不撞词。', '');
for (const [key, track] of Object.entries(furnaceSlots.furnace)) {
  push(
    `### 轨 · ${FURNACE_TITLES[key] || key}（\`${key}\`）`,
    '',
    `- 极性与人数：${itemTag(track)}`,
    `- 规模：左轴 ${track.action.length} 词 × 右轴 ${track.image.length} 词 = **${track.action.length * track.image.length} 组合**`,
    `- 左轴：${track.action.join('｜')}`,
    `- 右轴：${track.image.join('｜')}`,
    '',
  );
}

// ---------------------------------------------------------------- 六、减法
push(`## 六、导演减法层（${daily.negativeConstraints.length} 条）`, '');
push('> 每轮至多挂 1 条，≤18 字；零字数限制、零篇幅限制、零玩家视角越权。', '');
for (const item of daily.negativeConstraints) {
  const excl = Array.isArray(item.excludeModules) && item.excludeModules.length
    ? ` · 与 ${item.excludeModules.join(',')} 互斥`
    : '';
  push(`- \`${item.id}\` ${domainTag(item.domains)} ${itemTag(item)} **${item.label}**：${item.constraintText}${excl}`);
  if (item.symptomPrompt) push(`  - 诊断：${item.symptomPrompt}`);
}
push('');

// ---------------------------------------------------------------- 七、错频
push(`## 七、错频对撞反差配方（${daily.contrastFormulas.length} 套）`, '');
for (const item of daily.contrastFormulas) {
  push(
    `### ${item.title} \`${item.id}\` ${domainTag(item.domains)} ${itemTag(item)}`,
    '',
    `- **外壳**：${item.container}`,
    `- **内核**：${item.payload}`,
    `- **纯方向指令**：${item.cue}`,
    '',
  );
}

const doc = `${lines.join('\n').replace(/\n{3,}/g, '\n\n')}\n`;
if (process.argv.includes('--check')) {
  // 漂移检查：可读镜像必须与 data/*.json 完全一致，避免第三份不同步副本。
  const current = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (current !== doc) {
    console.error('DRIFT: lexicon_daily_readable.md 与 data/*.json 不同步，请运行 node scripts/build-daily-readable.mjs');
    process.exit(1);
  }
  console.log('READABLE MIRROR OK: 与 data/*.json 完全一致');
} else {
  fs.writeFileSync(OUT, doc, 'utf8');
  console.log(JSON.stringify({
    out: 'lexicon_daily_readable.md',
    bytes: Buffer.byteLength(doc, 'utf8'),
    lines: doc.split('\n').length,
    modules: daily.modules.length,
    cards: totalCards,
    seeds: daily.delayedSeeds.length,
    slotTemplates: furnaceSlots.slotTemplates.length,
    slotBanks: Object.keys(furnaceSlots.slotBanks).length,
    furnaceTracks: Object.keys(furnaceSlots.furnace).length,
    constraints: daily.negativeConstraints.length,
    contrasts: daily.contrastFormulas.length,
  }, null, 2));
}
