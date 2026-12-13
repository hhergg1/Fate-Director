# Fate Director（命运导演）· SillyTavern 扩展 v3.0.0

**给 RP 加一层「不抢戏的导演」。** Fate Director 是一个零构建、零外部依赖的 SillyTavern 第三方扩展：它同时驱动三个互不干扰的引擎，在合适的时机往对话里轻轻推一把。

| 引擎 | 作用 | 独立性 |
| --- | --- | --- |
| 🎲 物理层 · 1d100 命运骰 | 真实掷点 + 档位指令，给本轮定一个基调 | 不受总开关 / 休眠 / 故事链影响 |
| 📖 战略层 · 故事链 | 多幕多节的长线局势编排，带节拍裁判与幕间续编 | 独立开关与暂停 |
| 🃏 战术层 · 日常微导演 | 每轮挑一张微事件卡，点缀当下场景 | 独立开关与休眠 |

所有注入只发生在**发往模型的那一份副本**上，绝不会改写聊天记录里的正文。

---

## 安装

1. 把整个 `Fate Director` 目录放进 SillyTavern 的第三方扩展目录：
   - 新版：`data/<你的用户目录>/extensions/third-party/FateDirector/`
   - 旧版：`public/scripts/extensions/third-party/FateDirector/`
2. 刷新 SillyTavern 页面。
3. 打开「扩展设置」抽屉里的 **Fate Director（命运导演）** 卡片，或直接点击输入框上方的 🎨 微面板入口。

无 npm install、无打包步骤：浏览器直接加载原生 ES Module，`data/*.json` 通过 `import.meta.url` 读取。

---

## 三档模式快速上手

在扩展抽屉或工作台首屏一键切换：

1. **纯本地零 API**：机械故事链 + 随机洗牌袋。不配置任何模型也能用，完全离线。
2. **编剧 LLM 单核**：旁路 AI 编剧负责故事链，日常仍是随机洗牌袋。只需要一个编写模型。
3. **满血双核**：决策模型负责「这一轮该不该插话、插什么」，编剧模型负责长线剧情。推荐配置。

配置入口：微面板 ⚙️ → 深度工作台。常见调优项都在「专家网络调优 / 高级调优」折叠区里，默认值开箱即用。

---

## `/fd` 斜杠命令速查

| 命令 | 说明 |
| --- | --- |
| `/fd roll` | 预掷一颗命运骰进入待命（暗骰模式隐藏点数） |
| `/fd roll adv` / `/fd roll dis` | 优势 / 劣势掷骰 |
| `/fd roll +10 雨夜敲门` | 修正值 + 意图描述 |
| `/fd draw` | 预抽或换一张日常待命卡 |
| `/fd arc next` | 推进故事链到下一节 |
| `/fd arc pause` / `/fd arc resume` | 暂停 / 恢复故事链 |
| `/fd arc review` | 打开故事链审稿室 |
| `/fd snooze 5` | 休眠 5 轮（`/fd snooze 0` 立刻唤醒） |
| `/fd status` | 输出三引擎开关、待命骰 / 待命卡与故事链进度摘要 |

命令返回纯文本摘要，可直接接 Quick Reply 或脚本宏。

---

## 开发与测试

要求：Node.js v24+（仅开发期需要，运行时无依赖）。

```bash
# 全量单元测试（node:test，无外部测试框架）
node --test scripts/test-engines.mjs scripts/test-core-and-p0.mjs scripts/test-phase2-engines.mjs scripts/test-phase3-ux.mjs

# 动态导入自检：确认每个运行时模块都能被原生 ESM 解析
node scripts/check-imports.mjs
```

工程约定：

- 原生 ES Module + 纯 CSS，不引入构建链、不引入运行时依赖。
- 所有动态插入的文本必须经过 `src/ui/dom.js` 的 `escapeHtml`。
- 不允许静默 `catch {}`：错误统一交给 `src/core/diagnostics.js` 的 `reportError`。
- 配置字段一律先进 `src/core/schema.js`，迁移必须幂等。

---

## 数据与隐私

- 全局配置保存在 SillyTavern 的扩展设置（`extensionSettings.fate_director`）。
- 聊天级状态保存在 `chatMetadata`，每楼摘要保存在消息的 `extra.fate_director`。
- API Key 只存在本地设置中，导出配置时会被脱敏为空字符串。
- 除你自己配置的编剧 / 决策模型端点外，扩展不会向任何第三方发送数据。

---

## 版本

当前版本 **3.0.0**：v3 架构（schema / store / transport / diagnostics 四件套）、故事链四模块拆分与 revision 并发锁、统一导演简报、显式回合事务机、Decision X-Ray 透视面板、O(1) 楼层角标增量渲染、移动端抽屉适配。
