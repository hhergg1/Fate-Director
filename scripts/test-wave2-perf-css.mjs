/**
 * Wave 2 P2-11 性能 / 对比度 / 转义静态回归：
 *  - 楼层内联控件与悬浮控件不再叠加实时 backdrop-filter，改用高不透明主题底色；
 *  - 手牌呼吸仅在待抽/待确认高亮门控下触发，且为有限脉冲；推进微点有限脉冲并受显示态门控；
 *  - prefers-reduced-motion 仍强制关闭动画；
 *  - messageBadge 的 roll / eventRoll innerHTML 插值统一走 formatRollForHtml（Number + escapeHtml）；
 *  - messageBadge 弹层 Escape 接入全局 registerEscapeLayer，不再新增匿名 keydown Escape 监听。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatRollForHtml } from '../src/ui/messageBadge.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const css = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
const badgeSource = fs.readFileSync(path.join(ROOT, 'src/ui/messageBadge.js'), 'utf8');
const statusSource = fs.readFileSync(path.join(ROOT, 'src/ui/statusBadge.js'), 'utf8');

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '');
}

function parseRules(source) {
  const clean = stripComments(source);
  const rules = [];
  const walk = (start, end, context) => {
    let i = start;
    while (i < end) {
      while (i < end && /[\s;]/.test(clean[i])) i += 1;
      if (i >= end) break;
      const open = clean.indexOf('{', i);
      if (open < 0 || open >= end) break;
      const prelude = clean.slice(i, open).trim();
      let depth = 0;
      let close = open;
      for (; close < end; close += 1) {
        if (clean[close] === '{') depth += 1;
        else if (clean[close] === '}') {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      if (close >= end) break;
      if (prelude.startsWith('@')) walk(open + 1, close, prelude);
      else rules.push({ selector: prelude, body: clean.slice(open + 1, close), context });
      i = close + 1;
    }
  };
  walk(0, clean.length, '');
  return rules;
}

const rules = parseRules(css);
const selectorParts = (selector) => selector.split(',').map((s) => s.trim()).filter(Boolean);
const rulesFor = (selector, { top = false } = {}) => rules.filter((rule) => (
  selectorParts(rule.selector).includes(selector) && (!top || rule.context === '')
));

function parseHex(hex) {
  const value = hex.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16));
}

function channelToLinear(c) {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function luminance([r, g, b]) {
  return 0.2126 * channelToLinear(r) + 0.7152 * channelToLinear(g) + 0.0722 * channelToLinear(b);
}

function contrastRatio(fg, bg) {
  const a = luminance(fg);
  const b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function compositeOver([r, g, b, alpha], backdrop) {
  const fg = [r, g, b];
  return [0, 1, 2].map((i) => Math.round((1 - alpha) * backdrop[i] + alpha * fg[i]));
}

test('W2-P11-CSS-1 楼层/悬浮控件移除实时 backdrop-filter，保留高不透明底色与前景色', () => {
  const controls = [
    '.fd-mes-controls',
    '.fd-mes-group',
    '.fd-mes-palette',
    '.fd-mes-float-entry',
    '.fd-mes-controls.fd-mes-controls--below',
    '.fd-floating-orb',
    '.fd-floating-minibar',
  ];
  for (const selector of controls) {
    const matched = rulesFor(selector);
    assert.ok(matched.length > 0, `${selector} 规则必须存在`);
    for (const rule of matched) {
      assert.doesNotMatch(
        rule.body,
        /(?:^|[\s;])-?(?:webkit-)?backdrop-filter\s*:/,
        `${selector} 不得再声明实时 backdrop-filter`,
      );
    }
  }

  // 楼层控件链内（含其后代/伪类规则）都不应再出现 backdrop-filter，避免换成别的选择器后又叠回来。
  for (const rule of rules) {
    if (/(?:fd-mes-|fd-floating-|fd-hand-bubble|fd-nudge-dot)/.test(rule.selector)) {
      assert.doesNotMatch(
        rule.body,
        /(?:^|[\s;])-?(?:webkit-)?backdrop-filter\s*:/,
        `楼层控件链 ${rule.selector} 不得使用 backdrop-filter`,
      );
    }
  }

  const colorMixOpacity = (body) => {
    const match = body.match(/color-mix\([^;]*?(\d+(?:\.\d+)?)%\s*,\s*transparent\s*\)/);
    return match ? Number(match[1]) : null;
  };

  for (const selector of [
    '.fd-mes-group',
    '.fd-mes-palette',
    '.fd-mes-float-entry',
    '.fd-mes-controls.fd-mes-controls--below',
    '.fd-floating-orb',
    '.fd-floating-minibar',
  ]) {
    const matched = rulesFor(selector, { top: true });
    assert.ok(matched.length > 0, `${selector} 顶层规则必须存在`);
    const body = matched[0].body;
    assert.match(body, /background(?:-color)?\s*:/, `${selector} 必须保留对比底色`);
    assert.ok(
      (colorMixOpacity(body) ?? 0) >= 85,
      `${selector} 主题底色不透明度必须 >=85% 以补足去掉 blur 后的对比度`,
    );
  }

  // 文字色继承/声明不缺失（.fd-mes-controls--below 的前景色继承自同一元素上的 .fd-mes-controls）。
  for (const selector of [
    '.fd-mes-controls',
    '.fd-mes-group',
    '.fd-mes-palette',
    '.fd-mes-float-entry',
    '.fd-floating-orb',
    '.fd-floating-minibar',
  ]) {
    const hasColor = rulesFor(selector, { top: true })
      .some((rule) => /(?:^|[\s;])color\s*:/.test(rule.body));
    assert.ok(hasColor, `${selector} 必须保留前景文字色`);
  }
  const below = rulesFor('.fd-mes-controls.fd-mes-controls--below', { top: true })[0];
  assert.match(below.body, /background-color\s*:/, '正文下方控件容器必须保留对比底色');

  // 深/浅主题跟随酒馆变量：底色用主题 blur tint，前景用主题 body color，不写死白字黑底。
  const group = rulesFor('.fd-mes-group', { top: true })[0];
  assert.match(group.body, /var\(--SmartThemeBlurTintColor/, '胶囊底色必须跟随主题 tint');
  assert.match(group.body, /var\(--SmartThemeBodyColor/, '胶囊文字必须跟随主题正文色');
});

test('W2-P11-CSS-2 静态 fallback 配色在浅色/深色底色上对比度均 >=4.5:1', () => {
  // :root 与 modern/washi 的主控件 fallback 色对（rgba 底色按最坏情况叠到白底/黑底上）。
  const pairs = [
    { name: 'native/modern', fg: '#eceef4', bg: [22, 24, 33, 0.94] },
    { name: 'washi', fg: '#f2ece0', bg: [24, 26, 33, 0.95] },
  ];
  for (const { name, fg, bg } of pairs) {
    const fgRgb = parseHex(fg);
    for (const backdrop of [[255, 255, 255], [0, 0, 0]]) {
      const ratio = contrastRatio(fgRgb, compositeOver(bg, backdrop));
      assert.ok(ratio >= 4.5, `${name} 在 ${backdrop[0] === 255 ? '浅色' : '深色'} 背景上的对比度 ${ratio.toFixed(2)} 必须 >=4.5`);
    }
  }
});

test('W2-P11-CSS-3 手牌呼吸有显式门控且有限次，普通/隐藏/rest/finale 无常驻动画', () => {
  const baseRules = rulesFor('.fd-mes-arc .fd-hand-bubble', { top: true });
  assert.equal(baseRules.length, 1, '基础手牌气泡应有且仅有一条顶层规则');
  assert.doesNotMatch(
    baseRules[0].body,
    /(?:^|[\s;])animation(?:-name)?\s*:/,
    '基础手牌气泡不得无条件常驻呼吸动画',
  );

  const breatheRules = rules.filter((rule) => rule.body.includes('fd-hand-bubble-breathe'));
  assert.ok(breatheRules.length >= 1, '必须保留受控的手牌呼吸规则');
  for (const rule of breatheRules) {
    assert.doesNotMatch(rule.body, /\binfinite\b/, '手牌呼吸不得是 infinite 常驻动画');
    assert.match(
      rule.body,
      /animation\s*:\s*fd-hand-bubble-breathe\s+2\.8s\s+ease-in-out\s+3\s*;/,
      '手牌呼吸应限制为 3 次脉冲',
    );
    for (const selector of selectorParts(rule.selector)) {
      assert.match(selector, /^\.fd-mes-arc \.fd-hand-bubble/, '手牌呼吸必须限定在手牌气泡上');
      const gated = /\.fd-hand-bubble-empty\[data-fd-hand-state="(?:plant|play_weave|pivot)"\]/.test(selector)
        || /\.fd-hand-bubble\.fd-hand-bubble-attention$/.test(selector)
        || /\[data-fd-needs-confirm="true"\]$/.test(selector);
      assert.ok(gated, `手牌呼吸必须显式门控（待抽/待确认高亮），但发现：${selector}`);
      assert.doesNotMatch(selector, /play_rest|finale|afterglow/, `rest/finale 不得触发手牌呼吸：${selector}`);
    }
  }

  const emptyDefault = rulesFor('.fd-mes-arc .fd-hand-bubble.fd-hand-bubble-empty', { top: true });
  assert.equal(emptyDefault.length, 1, '空态织招胶囊规则必须保留');
  assert.doesNotMatch(
    emptyDefault[0].body,
    /(?:^|[\s;])animation(?:-name)?\s*:/,
    '空态规则不得再声明 animation:none，否则会以同特异性后置覆盖 attention/needs-confirm 门控',
  );
  // 未命中门控时，所有匹配手牌气泡的常规规则都不得声明 keyframe 动画（默认静态）。
  const handAnimationRules = rules.filter((rule) => (
    /(?:^|,)\s*\.fd-mes-arc \.fd-hand-bubble(?:\b|$)/.test(rule.selector)
    && !(rule.context || '').includes('prefers-reduced-motion')
    && /(?:^|[\s;])animation(?:-name)?\s*:/.test(rule.body)
  ));
  for (const rule of handAnimationRules) {
    assert.match(rule.selector, /fd-hand-bubble-empty\[data-fd-hand-state="(?:plant|play_weave|pivot)"\]|\.fd-hand-bubble-attention|\[data-fd-needs-confirm="true"\]/, `非门控手牌规则不得声明动画：${rule.selector}`);
  }

  // 现有 statusBadge 确实写入门控属性/类，避免门控成为死代码。
  assert.match(
    statusSource,
    /handBubble\.setAttribute\('data-fd-hand-state',\s*subState\s*\|\|\s*''\)/,
    'statusBadge 必须继续写入 data-fd-hand-state 供 CSS 门控使用',
  );
  assert.match(
    statusSource,
    /handBubble\.classList\?\.(?:add|remove)\?\.\('fd-hand-bubble-empty'\)/,
    'statusBadge 必须继续切换 fd-hand-bubble-empty 待抽态',
  );
});

test('W2-P11-CSS-4 推进微点动画有限次且受显示态门控，reduced-motion 关闭全部动画', () => {
  const nudgeBase = rulesFor('.fd-nudge-dot', { top: true });
  assert.equal(nudgeBase.length, 1, '推进微点基础规则必须唯一');
  assert.doesNotMatch(nudgeBase[0].body, /\binfinite\b/, '推进微点不得常驻 infinite 动画');
  assert.match(
    nudgeBase[0].body,
    /animation\s*:\s*fd-nudge-breathe\s+2\.2s\s+ease-in-out\s+\d+\s*;/,
    '推进微点应保留有限次脉冲',
  );

  assert.match(statusSource, /nudgeDot\.style\.display\s*=\s*['"]none['"]/, '推进微点初始必须隐藏');
  assert.match(
    statusSource,
    /nudgeDot\.style\.display\s*=\s*nudgeDue\s*\?\s*['"]block['"]\s*:\s*['"]none['"]/,
    '推进微点必须只在 nudgeDue 时显示',
  );

  const reduced = rules.filter((rule) => /prefers-reduced-motion\s*:\s*reduce/.test(rule.context));
  const handReduced = reduced.filter((rule) => selectorParts(rule.selector).includes('.fd-mes-arc .fd-hand-bubble'));
  const nudgeReduced = reduced.filter((rule) => selectorParts(rule.selector).includes('.fd-nudge-dot'));
  assert.ok(handReduced.length > 0, '必须保留手牌气泡的 reduced-motion 规则');
  assert.ok(nudgeReduced.length > 0, '必须保留推进微点的 reduced-motion 规则');
  assert.ok(
    handReduced.some((rule) => /animation\s*:\s*none\s*!important/.test(rule.body)),
    'reduced-motion 下必须强制关闭手牌呼吸（!important 以覆盖更高特异性门控）',
  );
  assert.ok(
    nudgeReduced.some((rule) => /animation\s*:\s*none\s*!important/.test(rule.body)),
    'reduced-motion 下必须强制关闭推进微点动画',
  );
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/, 'style.css 必须保留 reduced-motion 媒体查询');
});

test('W2-P11-JS-1 messageBadge 数值插值走 Number + escapeHtml，拒绝 HTML 注入', () => {
  assert.equal(formatRollForHtml(42), '42');
  assert.equal(formatRollForHtml('87'), '87');
  assert.equal(formatRollForHtml(0), '0');
  assert.equal(formatRollForHtml(100), '100');
  assert.equal(formatRollForHtml(null), '');
  assert.equal(formatRollForHtml(undefined), '');
  assert.equal(formatRollForHtml(''), '');
  assert.equal(
    formatRollForHtml('<img src=x onerror=alert(1)>'),
    '&lt;img src=x onerror=alert(1)&gt;',
  );
  assert.equal(
    formatRollForHtml('42"><script>alert(1)</script>'),
    '42&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;',
  );
  assert.equal(formatRollForHtml('75\' onmouseover=\'alert(1)'), '75&#39; onmouseover=&#39;alert(1)');

  assert.match(badgeSource, /\$\{formatRollForHtml\(snapshot\.roll\)\}\/100/, 'snapshot.roll 必须经 formatRollForHtml 插入');
  assert.match(badgeSource, /\$\{formatRollForHtml\(snapshot\.eventRoll\)\}\/100/, 'snapshot.eventRoll 必须经 formatRollForHtml 插入');
  assert.doesNotMatch(badgeSource, /\$\{snapshot\.(?:roll|eventRoll)\}\/100/, '不得保留未转义的 roll/eventRoll innerHTML 插值');
});

test('W2-P11-JS-2 messageBadge 使用 registerEscapeLayer，不再添加匿名 keydown Escape 监听', () => {
  assert.match(badgeSource, /registerEscapeLayer/, 'messageBadge 必须接入全局 Escape 层栈');
  assert.match(badgeSource, /registerEscapeLayer\('fate-popover',\s*closePopover\)/, 'Escape 层 id 应为 fate-popover');
  assert.match(badgeSource, /escapeSub\?\.\(\);\s*\n\s*escapeSub\s*=\s*null;/, 'closePopover 必须释放 Escape 层');
  assert.doesNotMatch(
    badgeSource,
    /addEventListener\(\s*['"]keydown['"]\s*,\s*\(e\)\s*=>\s*\{\s*if\s*\(e\.key\s*===\s*['"]Escape['"]\)\s*closePopover\(\);/,
    '不得保留全局匿名 keydown Escape 监听',
  );
});
