# Fate Director（命运导演）· SillyTavern 插件全量代码审计与逆向工程诊断报告

> 审计对象：`D:\工作区\Fate Director`（33 个有效文件，35,232 行）
> 审计方式：严格只读静态分析 + `node --test scripts/test-engines.mjs` 只读测试执行
> 审计时间基准：工作区文件 mtime 2026-12-09 ~ 2026-12-10；本报告生成于 2026-12-12
> 结论口径：**事实**均来自源码与实测；**推断**一律标注 `[Audit Note]`

---

## 1. 仓库全景与工程基础

### 1.1 目录树（全量有效文件 + LOC）

```text
Fate Director/                                    33 files / 35,232 lines total
├── manifest.json                                    12
├── index.js                                        422   ← ST 扩展入口（ES Module）
├── style.css                                       508
├── HANDOFF.md                                      121
├── Fate Director 全量纯方向叙事向量词库 (v5.0 3360+完整版).md   301
├── Fate Director 全量纯方向叙事向量词库补全篇 (M14补全-M28 + 24套纯方向骨架.md  216
├── Fate Director 单轮全模块纯方向叙事向量词库 (v5.0 重构版).md   529
├── scripts/
│   ├── build-lexicons.mjs                          554   ← 词库清洗/校验/打包生成器
│   └── test-engines.mjs                             469   ← node:test 测试（11 条）
├── data/                                            22,657 lines / ~721 KB 静态数据包
│   ├── manifest.meta.json                          249
│   ├── single_turn_pool.json                      3,919   (137,994 B)
│   ├── furnace_and_slots.json                      567   ( 15,487 B)
│   ├── dice_and_presets.json                       407   ( 11,134 B)
│   ├── story_arc_skeletons.json                    296   ( 10,735 B)
│   └── story_arc_vectors.json                   17,219   (533,246 B)
└── src/
    ├── constants.js                                151
    ├── storage.js                                  428
    ├── dataLoader.js                                80
    ├── contextProbe.js                             101
    ├── inlineRollParser.js                          60
    ├── diceEngine.js                               341
    ├── singleTurnEngine.js                         705
    ├── promptComposer.js                           146
    ├── storyArcContext.js                          126
    ├── storyArcEngine.js                         2,239
    ├── lifecycle.js                              1,085
    └── ui/
        ├── themeManager.js                           25
        ├── statusBadge.js                           617
        ├── microPanel.js                         1,164
        ├── messageBadge.js                          343
        ├── arcReviewModal.js                        364
        └── workbenchModal.js                      1,157
```

行数构成：运行时 JS 9,865 行（不含 2 个构建/测试脚本 1,023 行）、CSS 508 行、`manifest.json` 12 行、数据 JSON 22,657 行、文档 Markdown 1,167 行。

### 1.2 元信息与构建方式

**`manifest.json`（完整原文，12 行）：**

```json
{
  "display_name": "Fate Director（命运导演）",
  "loading_order": 50,
  "requires": [],
  "optional": [],
  "js": "index.js",
  "css": "style.css",
  "author": "Fate Director Team",
  "version": "2.0.0",
  "homePage": "",
  "generate_interceptor": "fateDirectorInterceptor"
}
```

**`package.json`：不存在。** 仓库根目录没有任何 Node 包清单、锁文件、`node_modules/`、`tsconfig.json`、`vite/webpack/rollup` 配置。

**构建链判定：纯原生 ES Module 直接加载，零构建步骤。**
- SillyTavern 按 `manifest.json` 直接以 `<script type="module" src=".../index.js">` 方式加载入口，`index.js` 再静态 `import` 全部 `src/**/*.js`（全部为相对路径 ESM）。
- `style.css` 由 ST 直接注入，无预处理器。
- 数据不是打包进来的，而是运行时按 `import.meta.url` 解析相对 URL 后 `fetch`：`dataLoader.js:3-15` 用 `new URL('../data/${filename}', import.meta.url)`；在 Node 下（`file:` 协议）回退到 `node:fs/promises`，以便测试脚本直接跑。
- 唯一“构建”是数据生成：`node scripts/build-lexicons.mjs` 读取 3 份中文词库 Markdown，清洗/校验后写出 `data/*.json`（`build-lexicons.mjs:498-552`）。

**是否包含配套 SillyTavern Server Plugin（后端 Node.js 路由）：否。**
- 仓库里没有任何服务端入口、Express 路由、`server.js` 或 `endpoints/`。
- 唯一的“后端”交互是借用 ST 自带的两个服务端能力：`/proxy/<url>`（ST 的 CORS 代理，需 `enableCorsProxy: true`，见 `storyArcEngine.js:417-446`）与 `ConnectionManagerRequestService`（ST 的 Connection Profile 请求服务，`storyArcEngine.js:461-498`）。插件自身不注册任何路由。

**运行环境**：本机 Node `v24.12.0` 可执行测试与数据生成；浏览器侧目标为 SillyTavern 的扩展目录（HANDOFF 建议 `public/scripts/extensions/third-party/FateDirector/`）。

### 1.3 演进历史

**事实：本工作区不是 git 仓库，`git log` 无法执行。** `git log` 返回 `fatal: not a git repository (or any of the parent directories): .git`；父目录 `D:\工作区` 也不是仓库。因此**无法提供真实的 15~20 条提交记录**，也无法核对版本 tag、作者与回滚点。

可用的替代证据（明确标注为替代，不是 git 历史）：
- 文件 mtime：数据包与文档集中在 2026-12-09；`style.css` 2026-12-10 13:04；`index.js` 2026-12-10 20:27；`src/` 2026-12-10 20:29。说明最后一轮改动集中在 **UI/入口层与 src 运行时代码**。
- `HANDOFF.md` 自述的最近方向（2026-12-09 更新）：
  1. 独立旁路 AI 编剧通道接入 **OpenCode Zen**（`https://opencode.ai/zen/go/v1/`，模型 `deepseek-v4.1-flash`，需自定义头 `x-opencode-session`）；
  2. 新增 **`customHeaders`** 解析（多行 `Key: Value` 或 JSON），贯穿 OpenAI 兼容 / Gemini 直连 / ST Profile 三种模式；
  3. 新增 **CORS `/proxy/` 自动/强制转发**（`writerApi.corsProxy: auto|always|never`）并携带 `X-CSRF-Token`；
  4. 修复 **ST Connection Profile 透传**：`sendRequest(..., { includePreset: true }, { custom_include_headers })`；
  5. 决策模型网关（System One）、故事链双核、四主题 UI、三层 UI 结构的持续扩展。
- `data/manifest.meta.json`：`version 2.0.0`、`generatedAt 2026-12-09T13:12:22.788Z`，记录了 40 条故事链词条改写与 5 条单轮词条改写。

`[Audit Note]` 对一个 2.0.0、上万行的插件来说，没有 git 是**最高的工程风险之一**：无法二分定位回归、无法审计改动、无法安全回滚。建议在交付给外部架构师前先 `git init` 并提交一个基线。

### 1.4 现有文档

- **无 README**。唯一的工程说明是 `HANDOFF.md`（121 行），其核心定位原文：

> **Fate Director** 是一款 SillyTavern 第三方扩展插件（`manifest.json` `version: 2.0.0`），采用**「战略层：两阶段 AI / 机械故事链」+「战术层：单轮微导演」+「物理层：1d100 命运判定」**三位一体架构。

HANDOFF 还包含：模块清单、5 条“工程红线”（零 KV Cache 破坏、两阶段事务、旁路 AI 禁区、CSS 纪律、词库源头纪律）、OpenCode Zen 排障结论、验证命令。它自称 `node --test scripts/test-engines.mjs` **11/11 全部通过**、静态安全审计与 18 个运行时模块导入检查均通过。

- 三份大 `.md` 是**词库源数据**而非用户文档，由 `build-lexicons.mjs` 解析：12 个叙事维度（1,200 词）、28 个主题模块（2,160 词）、24 套叙事骨架、14 个单轮模块（312 卡）、16 条延迟伏笔、12 个槽位模板、7 组槽位词库、三轨熔炉（7,700 组合）。
- **实测与 HANDOFF 的“11/11 通过”不一致**：本次只读执行 `node --test scripts/test-engines.mjs` 结果为 **8 通过 / 3 失败**（失败：测试 4、8、9，详见 §4.4 与 §6）。

---

## 2. 产品功能与交互逆向（PM 视角）

### 2.1 核心功能清单（按用户场景）

| # | 用户场景 | 触发方式 | 输入 | 输出 / 副作用 |
|---|---------|---------|------|--------------|
| F1 | 每轮自动注入一句“导演微指令” | ST 生成前拦截器（manifest `generate_interceptor`） | 当前聊天、14 模块开关、预设、随机数、上下文探针 | 260~450 字中文 cue，附着在发出的 user 消息尾部（或 @D0），并在楼层写入快照 |
| F2 | 决策模型“智选”日常卡 | `dailySelectorMode: 'decision'` + 决策网关已配置 | 最近 4 层聊天（≤1200 字）、最多 70 张候选卡 + 2 条哨兵句 | 对候选打分 → 双哨兵门控 → 温度 Softmax 采样；失败静默降级本地洗牌袋 |
| F3 | 启动故事链（长线剧情导演） | L1 面板「📖 故事链」→ 6/12/30/∞/自定义轮数 | 可选主题、读上下文层数、28 模块深选、骨架 | 两次 AI 调用（选库诊断 + 本幕 3~4 节脊梁）或机械降级；结果存入 `chatMetadata` |
| F4 | 故事链逐轮推进 | 每条 AI 消息提交（`MESSAGE_RECEIVED`） | 当前节点、已演轮数、节拍模式 | `turnsSpent++`；按 `fixed_turns`/`ai_judge`/`decision_judge`/`manual` 决定留/进/收；必要时后台续编下一幕 |
| F5 | 审稿与手工干预 | 顶栏中段 / L1「👁️审稿」/ 状态条 | 当前 activeArc | 揭雾、改单节目标、改节拍模式、增删真实线头、重构本幕、提前滚幕、淡出、取消、单节重 roll |
| F6 | 1d100 命运骰 | 输入框行首/行尾 `[r]`、`【r+】`、`[r-10:意图]`；顶栏/面板按钮；每轮自动 | 优劣势、修正值、意图、刻度方案 | 点数 1~100 → 命中档位 cue，并入 cue；写入楼层快照 |
| F7 | 双数异变 | 骰点 `% 11 === 0`（默认开） | 骰点、熔炉轨道 | 追加“动作 × 意象”异变词（如 `微光×铃响`） |
| F8 | 延迟伏笔两段式 | 抽卡时有 12% 概率埋下 seed（最多 2 条） | seed 池、随机延迟 | 第 1 段立即注入；N 轮后第 2 段“回响” |
| F9 | 槽位模板 / 熔炉火花 | 弹药权重命中 `slot` / `furnace` | 12 套模板 + 7 组词库 / 三轨熔炉 | 生成一段模板化指令代替普通卡 |
| F10 | 高热自动回退 | 启用擦边/色色模块后 | `highHeatRevertTurns` | 倒计时结束恢复“安全日常”积木与预设 |
| F11 | 楼层角标与详情 | 每条消息顶部/底部/圆点 | 该楼层 `msg.extra.fate_director` | 点击弹 Popover：本轮骰点/指令/故事链节点；可“多来点/本档屏蔽（4s 撤销）/永久屏蔽/重 roll” |
| F12 | 最新消息三引擎控制条 | `MESSAGE_RENDERED` 等 | 运行时状态 | 骰/日常/链三组“开关·查看·重 roll”+ 调色板按钮 + 警告点 |
| F13 | 深度工作台 | L1 ⚙️ / Popover「DIY档位」 | — | 7 个分区：总览试抽、卡池、编剧通道、决策网关、命运刻度、外观、数据备份 |
| F14 | 配置/卡包导入导出 | 工作台「数据与备份」 | JSON 文本 | `fate-director-config-v1` / `fate-director-pack-v1` 严格 Schema 校验 |
| F15 | 主题切换 | 工作台外观 | native/modern/j-modern/washi | `data-fd-theme` 属性 + 纯 CSS 变量热切 |
| F16 | 快捷键 | Alt+D 面板 / Alt+R 掷骰 | 键盘事件 | 全局 document 捕获阶段监听 |
| F17 | 空存档兜底入口 | 聊天 0 条消息时 | `#nonQRFormItems` | 注入 🎨 按钮打开微面板 |

### 2.2 UI 注入点与交互路径

插件**完全不使用** ST 的扩展抽屉/设置面板/魔棒菜单，也**不注册任何 Slash Command 或宏**；它在 ST DOM 上自己“长”出 6 个入口、共 4 层：

| 层 | 注入位置（真实选择器） | 代码 | 用户闭环 |
|----|----------------------|------|---------|
| L0/顶栏 | 最新楼层 `.mes_block .ch_name` 内、`.mes_buttons` 之前插入 `.fd-mes-controls`；空存档时 `#nonQRFormItems` 前插 `.fd-empty-entry` | `statusBadge.js:203-265` | 点🎨开 L1；三段分别开关/查看/重 roll 骰、日常、故事链 |
| L1 | `document.body` 下 `.fd-root.fd-l1-panel.fd-portal-root`（`position:fixed`，底部锚定输入区上方，344px 宽） | `microPanel.js:147-178, 556-657` | 总开关、💤休眠、🙈盲抽、⚙️工作台、预设芯片、4×4 积木网格、权重比例条、上轮报告、骰控制台、故事链条、待命卡、快捷动作、新手提示 |
| L2 | 每条消息 `.mes_block .ch_name .flex1`（header）/ `.mes_block`（footer）/ 圆点；详情 Popover 单例挂在 `body` | `messageBadge.js:15-27, 92-341` | 点角标看本轮详情 → 反馈/屏蔽/重 roll；4 秒撤销窗口 |
| L3 | `document.body` 下 `.fd-modal-backdrop.fd-portal-root` → `.fd-modal` | `workbenchModal.js:1145-1156`；`arcReviewModal.js:345-361` | 工作台 7 页签；审稿室 |

补充入口：`#send_textarea` 的行内骰子预捕获（`index.js:99-110`）与输入 80ms 防抖实时预览（`index.js:115-123`）；`#send_but` 点击捕获（`index.js:125-129`）；Enter 捕获（`index.js:131-135`）。**没有任何 `registerExtensionSettings`/抽屉 UI**，也没有 `registerSlashCommand`。

完整操作闭环示例（故事链）：
`顶栏 📖 段 → 打开 L1 →「📖 故事链」launcher → 填主题/选层数/选轮数 → createStoryArc（AI 或机械）→ 写入 activeArc → 审稿室/顶栏展示 → 每轮 commit 推进 → 幕末后台续编 → 淡出或取消`。

### 2.3 配置项全景表

> 说明：“UI”列为真实控件位置；“生效”列按代码是否有读取点判定（`dead` = 仅 UI 读写、引擎从不读取；`hidden` = 引擎读取但无 UI 入口）。全局设置存 `extensionSettings.fate_director`，聊天级存 `chatMetadata.fate_director`。

**A. 全局设置（`createDefaultGlobalSettings()` + `storage.js:36-57` 后补）**

| 字段 | UI 控件 | 默认值 | 实际影响范围 | 状态 |
|---|---|---|---|---|
| `version` | 无 | `2` | 无任何迁移代码读取 | dead |
| `enabled` | L1 头部开关 | `true` | 门控日常+故事链（`masterAwake`），**不门控骰子** | 生效 |
| `injectionMode` | 工作台▸总览 select | `user_tail` | `user_tail`→改 `CHAT_COMPLETION_PROMPT_READY` 的 chat 副本；`d0_system`→`setExtensionPrompt` | 生效 |
| `directiveStrength` | L1 select + 工作台 | `standard` | `STRENGTH_TAILS` 语气尾巴 | 生效 |
| `theme` | 工作台▸外观 | `native` | `applyTheme` | 生效 |
| `l2Position` | 工作台▸外观 | `header` | 角标挂载位置（header/dot/footer/silent） | 生效 |
| `r18Lock` | L1 R18 格 + 工作台 | `true` | 封禁 `nsfw_play` tier 卡片/骨架/向量 | 生效 |
| `lockEdgeTease` | 工作台▸外观 | `false` | 封禁 `edge_tease` tier | 生效 |
| `swipeLock` | 工作台▸总览 | `true` | Swipe/重生成复用 `lastTurnLock` | 生效 |
| `groupFirstOnly` | 工作台▸总览 | `true` | 群聊同一玩家消息只触发一次 | 生效 |
| `triggerRate` | 工作台滑块 10~100 | `70` | 日常触发概率 | 生效 |
| `cooldownOnHighLevel` | 工作台 checkbox | `true` | L2/L3 后 `cooldownTurns=1` | 生效 |
| `pityThreshold` | 工作台 number | `2` | 连空 N 轮后概率拉到 95% | 生效 |
| `highHeatAutoRevert` | 间接（由轮数输入框派生） | `true` | 是否回退 | 生效·无独立控件 |
| `highHeatRevertTurns` | 工作台 number | `6` | 高热倒计时轮数（0=关） | 生效 |
| `ammoWeights` | 无 | `{card:65,slot:20,furnace:15}` | 卡/槽位/熔炉三选一权重 | hidden |
| `safeRandomPool` | 工作台 checkbox×14 | 8 个 safe 模块 | 无积木激活时的全随机池 | 生效 |
| `arcEnabled` | 无 | `true` | 故事链总门控 | hidden（永远 true） |
| `arcSingleTurnFreq` | 无 | `35` | 故事链激活且非 coexist_full 时的日常触发率 | hidden |
| `arcFlavor` | 工作台▸故事链 select | `balanced` | **引擎从不读取** | dead |
| `arcContextTurns` | 工作台 number 0~80 | `20` | 故事链 AI 读上下文层数 | 生效 |
| `arcSpiceMix` | 工作台/launcher | `light` | 是否选第 4 个异质模块 | 生效 |
| `arcManualAdvance` | 无 | `false` | `pacingMode` 缺省时用 manual | hidden |
| `arcFogOfWar` | 无 | `true` | 审稿室未演节点遮罩 | hidden |
| `arcOpenReviewAfterCreate` | 无 | `false` | **从不读取**（launcher 用自己的局部变量） | dead |
| `diceDoubleAnomaly` | 工作台▸骰 | `true` | `%11` 异变 | 生效 |
| `hotkeysEnabled` | 工作台▸外观 | `true` | Alt+D / Alt+R | 生效 |
| `firstHintDismissed` | 提示条「知道了」 | `false` | 隐藏新手提示 | 生效 |
| `favoritePresets` | 无 | `[]` | 只被合并进预设芯片，**无任何代码写入** | dead slot |
| `architect.maxTokens` | 工作台 number | `0` | 旁路 AI 输出上限（0=不限） | 生效 |
| `architect.maxTokensMigrated` | 无 | `true` | 迁移标记 | legacy |
| `writerApi.mode` | 工作台▸编剧通道 | `auto` | auto/openai/gemini/st_profile/mechanical | 生效 |
| `writerApi.endpoint` | text | `''` | Base URL | 生效 |
| `writerApi.apiKey` | password | `''` | 明文存 ST 设置；Gemini 时拼进 URL query | 生效·敏感 |
| `writerApi.model` | text | `''` | 模型名 | 生效 |
| `writerApi.profileId` | select | `''` | ST Connection Profile | 生效 |
| `writerApi.customHeaders` | textarea | `''` | 自定义请求头（可含密钥） | 生效·敏感 |
| `writerApi.corsProxy` | select | `auto` | auto/always/never | 生效 |
| `writerApi.timeoutMs` | number | `90000` | AbortController 超时（0=无限） | 生效 |
| `writerApi.timeoutMigratedV2/V3` | 无 | `true` | 一次性迁移标记 | legacy |
| `blockedCardsGlobal` | Popover + 工作台列表 | `[]` | 全局永久屏蔽卡 | 生效 |
| `customCards` | 工作台▸卡池 | `[]` | 合并进运行时卡池 | 生效 |
| `customDials` | 仅“卡包导入” | `{}` | `dataLoader` 合并进刻度 | 生效·与 `customDiceScales` 重复 |
| `dice.visibilityMode` | 顶栏/Popover/工作台 | `visible` | `stealth` 隐藏点数 | 生效 |
| `dice.followFlavor` | 工作台▸骰 | `true` | 刻度跟随模块风向 | 生效 |
| `dice.defaultScaleId` | 工作台▸骰 | `''` | 固定刻度 | 生效 |
| `customDiceScales` | 工作台▸骰编辑器 | `{}` | 覆写/新增刻度方案 | 生效 |
| `showInputTopbar` | 工作台▸外观 | `true` | 最新楼层控制条 | 生效 |
| `dailySelectorMode` | L1 按钮/工作台 | `random` | 随机袋 ↔ 决策智选 | 生效 |
| `rerollOnSwipe` | L1 按钮/工作台 | `false` | Swipe 联动重抽 | 生效 |
| `arcEngineMode` | L1/工作台 | `dual_core` | dual_core/decision_fast/llm_only/mechanical | 生效 |
| `decision.enabled` | 工作台▸决策 | `false` | 决策网关总开关 | 生效 |
| `decision.protocol` | select | `auto` | auto/state/input/rerank | 生效 |
| `decision.baseUrl` | text | `''` | 打分端点根 | 生效 |
| `decision.apiKey` | password | `''` | Bearer | 生效·敏感 |
| `decision.model` | text | `''` | 模型名 | 生效 |
| `decision.batchSize` | number | `50` | 每批候选上限（4~200） | 生效 |
| `decision.concurrency` | number | `2` | 并发批数（1~6） | 生效 |
| `decision.minIntervalMs` | number | `0` | 批间节流 | 生效 |
| `decision.timeoutMs` | number | `4500` | 日常硬超时 | 生效 |
| `decision.arcTimeoutMs` | number | `12000` | 起幕/裁判超时 | 生效 |
| `decision.highHeatPolicy` | select | `fallback_local` | 高热时是否仍走 API | 生效 |
| `decision.temperature` | number/快捷按钮 | `0.85` | Softmax 温度 | 生效 |
| `decision.smartSilence` | checkbox | `true` | 静默哨兵门控 | 生效 |
| `decision.detectedProtocol` | 无（自动缓存） | `null` | 协议协商结果 | 运行时 |
| `arcNodeMaxTurns` | 工作台 number | **未在默认值中定义**（读到即 0） | 单节硬上限 | 生效·默认值分裂 |

**B. 聊天级状态（`createDefaultChatState()` + `storage.js:129-132` 后补）**

| 字段 | 入口 | 默认 | 影响 |
|---|---|---|---|
| `version` | 无 | `2` | 无读取 → dead |
| `blocks`（14 键） | L1 4×4 网格 | 4 个 `x1` | 每模块 `off/x1/x2/blocked`，驱动权重与决策池 |
| `activePresetId` | 预设芯片 | `daily` | 与 blocks 联动 |
| `previousCalmBlocks` / `previousCalmPresetId` | 自动快照 | 默认积木/daily | 高热回退目标 |
| `highHeatTurnsLeft` | 自动 | `0` | 高热倒计时 |
| `snoozeTurns` | 💤 菜单 3/5/0 | `0` | 暂停日常+故事链（不暂停骰） |
| `blindMode` | 🙈 按钮 | `false` | 角标/待命卡隐藏剧透 |
| `dialOverride` | **无 UI** | `auto` | 强制骰刻度 | hidden |
| `shuffleBags` | 自动 | `{}` | 每模块不重复抽牌袋 |
| `cooldownTurns` | 自动 | `0` | 冷却 |
| `emptyStreak` | 自动 | `0` | 保底计数 |
| `activeSeeds` | 自动 | `[]` | 延迟伏笔（≤2） |
| `activeArc` | launcher/审稿室 | `null` | 故事链全量状态（见 §3.5） |
| `likedCards` | Popover💗 | `{}` | 加权（1.6） |
| `blockedCardsChat` | Popover🚫 | `[]` | 本档屏蔽（4s 可撤销） |
| `history` | 自动 | `[]` | 最近 30 条注入记录 |
| `stagedCue` | 预抽/换卡 | `null` | 下轮待命卡 |
| `skipNextTurn` | 跳过按钮 | `false` | 跳过下一轮 |
| `lastTurnReport` | 自动 | `null` | 上轮报告（面板/Popover 展示） |
| `lastTurnLock` | 自动 | `null` | Swipe 锁（防 SL） |
| `lastGroupUserHash` | 自动 | `''` | 群聊首条去重 |
| `stagedRoll` | 顶栏/骰控制台 | `null` | 待命骰 |
| `diceAutoEveryTurn` | 顶栏/面板 | `false` | 每轮自动掷骰 |
| `dailyEnabled` | 顶栏/面板 | `true` | 日常独立开关 |
| `arcDailyMode` | 顶栏/面板 | `coexist_full` | 并行开 / 仅 L1 / 链中静音 |
| `arcCreationStatus` | 起链过程 | 无默认 | **瞬时状态却被写入 chatMetadata** |

`[Audit Note]` 配置层的系统性问题：默认值**分裂在三处**（`constants.js`、`storage.js:36-57`、`workbenchModal` 内联写入），且 `getGlobalSettings()` 每次调用都重新构造默认对象并递归补齐（一次渲染会被调用数十次）。`arcNodeMaxTurns` 甚至只存在于 UI 与读取点，不在默认 schema 中。

### 2.4 代码可见的体验痛点

1. **零 i18n，全中文硬编码**：所有文案直接写在模板字符串里（如 `microPanel.js:556-657`、`workbenchModal.js:578-591`），无 `t()`/语言表/`data-i18n`。同时中英混杂：`L1/L2/L3`、`Dry-Run`、`System One`、`Profile`、`batchSize`、`concurrency`、`minIntervalMs`、`timeoutMs`、`Base URL`、`API Key`、`CORS`、`Swipe`、`ST Profile`、`Tokens`、`POV` 与中文同屏。
2. **异步操作缺 Loading/禁用**：顶栏有 `busyMap`（`statusBadge.js:172-184`），但 L1 面板里 `#fd_arc_next`、`#fd_arc_reweave`、`#fd_btn_stage_draw`、`#fd_btn_daily_toggle` 等 `await` 期间按钮不禁用、无 spinner（`microPanel.js:867-1095`）；工作台「测试连通」有文本状态，但「模拟抽 3 轮」「决策连通」期间整页 `render()` 重建。
3. **无错误提示 UI，只有 console**：26 处 `catch` 中大量 `catch { /* ignore */ }`（`contextProbe.js:59`、`storyArcEngine.js:283,399,1554,1627,2056,2173`、`diceEngine.js:296`、`storage.js:340` 等）；失败只在 `console.warn/error` 出现，用户看不到。全库**没有 `alert()`、没有 `toastr`**（这点是优点）。
4. **移动端适配隐患**：控制条段高 23px、字号 11.5px（`style.css:212-267`）、L1 面板固定 344px（`style.css:373-393`）、工作台固定 `height: min(640px, 100vh - 32px)` 与 176px 侧栏（`style.css:481-487`）。触控目标远小于 44px；虽有 600/680px 两处媒体查询，但只是缩小字号/改列，没有重排为移动端底部抽屉。
5. **z-index 硬编码**：`9990`（L1）、`9995`（Popover）、`9998`（modal），另有 `5`/`4`（`style.css:140,205,375,475,480`）。与 ST 自身弹窗/抽屉的层级无协调机制。
6. **CSS 全局污染受控但仍存在**：`:root` 上定义一整套 `--fd-*` 变量（`style.css:3-23`，命名有前缀，风险低）；`@keyframes fd-single-breath` 等全局动画名有前缀；`.fd-root, .fd-root *, ...` 的 `box-sizing` 重置��作用于自身子树。
7. **`innerHTML` 全量重渲染**：面板/工作台/审稿室每次交互都整块替换（`microPanel.js:556`、`workbenchModal.js:578`、`arcReviewModal.js:161`），输入框内容依赖闭包变量保存；若在 `#fd_dice_intent` 类输入框打字期间发生外部刷新，未提交文本会丢失。
8. **无焦点管理/无 Escape 关闭工作台与审稿室**：只有 L1 面板和 Popover 监听 Escape（`microPanel.js:173-175`、`messageBadge.js:85-87`）；两个 modal 无焦点陷阱、无 Esc。
9. **图标即按钮、纯 emoji 无文字**：顶栏三段与调色板、L1 工具区大量 emoji（🎲/🃏/📖/💤/🙈/👁️/⚙️），`aria-label` 仅部分存在。
10. **主题联动弱**：`native` 主题靠读取 ST 的 `--SmartTheme*` 变量（`style.css:4-23`），其余 3 套是固定色，不随 ST 主题变化。

---

## 3. SillyTavern 深度耦合与集成面

### 3.1 ST 内部 API 依赖

**总判定：耦合方式总体规范。** 运行时代码只通过 `globalThis.SillyTavern.getContext()` 取宿主能力（`index.js:18-39` 的 `createHostProxy`），**没有任何 `../../../script.js`、`../../../../script.js`、`st-context.js` 之类的相对路径内部导入**，也没有读取未公开的模块内部变量。所有能力访问都带可选链兜底。

| ST API / 上下文字段 | 使用位置 | 用途 | 脆弱性 |
|---|---|---|---|
| `globalThis.SillyTavern.getContext()` | `index.js:19` | 唯一宿主入口 | 低（公开接口） |
| `ctx.chat` | `contextProbe.js:13`、`lifecycle.js:880`、`storyArcContext.js:39-46` | 读消息、定位楼层 | 低 |
| `ctx.chatMetadata` | `storage.js:127` | 聊天级持久化根 | 低 |
| `ctx.extensionSettings` | `storage.js:34`、`storyArcEngine.js:272` | 全局设置根、读 `connectionManager.profiles` | 中（依赖 ST 内部设置结构） |
| `ctx.extensionPrompts` / `extension_prompt_types` | `contextProbe.js:36-58`、`lifecycle.js:438-447` | D0 注入与状态探测 | 中（读其他扩展写入的提示词文本做正则推断） |
| `ctx.setExtensionPrompt(tag, val, IN_CHAT, 0, false)` | `lifecycle.js:439,447` | `d0_system` 注入/清理 | 低 |
| `ctx.saveSettingsDebounced()` | `storage.js:207-213` | 保存全局设置 | 低 |
| `ctx.saveMetadata()` | `storage.js:215-227` | 保存聊天元数据 | 低 |
| `ctx.getRequestHeaders()` | `storyArcEngine.js:388-401` | 取 `X-CSRF-Token` 供 `/proxy/` | 低 |
| `ctx.groupId` / `ctx.groups` | `contextProbe.js:27-34`、`storyArcContext.js:92-100` | 群聊成员数、角色锚点 | 中 |
| `ctx.characters` / `ctx.characterId` / `ctx.name1` / `ctx.name2` | `storyArcContext.js:76-111` | 角色卡锚点 | 中（依赖字段名 `personality/description/scenario/avatar`） |
| `ctx.ConnectionManagerRequestService.sendRequest` | `storyArcEngine.js:461-498` | ST Connection Profile 旁路请求 | 中（方法签名随 ST 版本变化） |
| `ctx.eventSource` / `ctx.event_types` | `index.js:256-404` | 事件订阅 | 低 |
| `window.jQuery` | `index.js:410-414` | 仅用于 `$(ready)` 初始化 | 低（已回退 DOMContentLoaded） |
| DOM：`#send_textarea`、`#send_but`、`#send_form`、`#nonQRFormItems` | `index.js:101,126,132`、`statusBadge.js:248`、`microPanel.js:109` | 输入框/发送按钮/空存档入口 | **高**（ST 内部 DOM id） |
| DOM：`.mes[mesid]`、`.mes_block`、`.ch_name`、`.flex1`、`.mes_buttons`、`.mes_header`、`.mes_text` | `statusBadge.js:215-229`、`messageBadge.js:15-27` | 控制条/角标挂载 | **高**（ST 消息 DOM 结构） |

### 3.2 事件与生成拦截链路

**`generate_interceptor`：使用。** `manifest.json` 声明 `"generate_interceptor": "fateDirectorInterceptor"`；`index.js:90-97` 在模块顶层同步挂到 `globalThis.fateDirectorInterceptor`（保证 ST 解析 manifest 时已存在），内部 `await ensureRuntimeData()` 后交给 `lifecycle.handleGenerateInterceptor(chat, contextSize, abort, type)`，任何异常 fail-open（只 `console.warn`）。

**监听的 `eventSource` / `event_types`（全部在 `index.js:256-404`）：**

| 事件 | 处理 | 关键行为 |
|---|---|---|
| `CHAT_COMPLETION_PROMPT_READY` | `makeLast` 注册（无则 `on`） | `user_tail` 模式下把 cue 追加到最后一条有内容的 user 消息（浅拷贝，不改原 chat） |
| `MESSAGE_RECEIVED` | `async (msgId)` | `await commitReceivedMessage(msgId)`：提交洗牌袋、冷却、伏笔、故事链推进、楼层快照、历史 |
| `GENERATION_ENDED` | `clearLiveCue('ended')` | 仅清 D0；**不清 pendingTurn** |
| `GENERATION_STOPPED` | `clearLiveCue('stopped')` + 刷新 | 清 D0 并清 pendingTurn |
| `CHAT_CHANGED` | 清 cue、清决策池缓存、关弹层、重挂 UI、80ms 后再同步一次 | 切换聊天 |
| `MESSAGE_RENDERED` | 重渲染该楼角标 + 全部角标 | 每次渲染 O(全部楼层) |
| `MESSAGE_SWIPED` | 同上 | Swipe |
| `MESSAGE_DELETED` | 清 cue、关弹层、重渲染、80ms 后再来一次 | 删除 |
| `APP_READY` | 重挂 UI | 初始化完成后 |

**未监听的关键事件**（`[Audit Note]` 兼容缺口）：`MESSAGE_EDITED` / `MESSAGE_UPDATED`（编辑后楼层快照与角标不更新）、`MESSAGE_SWIPE_DELETED`、`GENERATION_STARTED`、`GROUP_UPDATED` / `GROUP_CHAT_DELETED`、`CHAT_DELETED`、`SETTINGS_UPDATED`、`CHARACTER_EDITED`。

**上下文注入方式：**
- 默认 `user_tail`：不改系统提示、不改 `chat[i].mes`，只在 `CHAT_COMPLETION_PROMPT_READY` 的 `eventData.chat` 副本上追加尾注（`lifecycle.js:613-649`）。这是对 KV Cache 最友好的做法。
- 备用 `d0_system`：`setExtensionPrompt('fate_director_live_cue', cue, IN_CHAT, 0, false)`（`lifecycle.js:445-448`），深度 0。
- **没有**使用 `registerMacro`、**没有**写入 Regex 扩展、**没有**写 World Info、**没有**调用 `generateQuietPrompt` / `generateRaw`。

### 3.3 多场景兼容性检查

| 场景 | 是否处理 | 证据与结论 |
|---|---|---|
| 切换聊天 `CHAT_CHANGED` | ✅ | `index.js:302-330`：清 cue、清 `decisionPoolCache`、重置 `liveInlineRoll`、关 Popover/面板/审稿室、重挂状态条；80ms 后再同步一次以避开 ST DOM 晚一拍 |
| 群聊 Group Chat | ⚠️ 部分 | `probeContext` 用 `groupId`+`groups[].members` 求 NPC 数（`contextProbe.js:27-34`）；`groupFirstOnly` 用 `lastGroupUserHash` 去重（`lifecycle.js:709-717,903`）；`readCharacterAnchors` 最多取 5 名成员。**未**处理群成员变动事件，未对“多角色同时回复/多楼”做 story arc 推进去重（靠 pendingTurn 单例间接去重） |
| 消息编辑 / 删除 / Swipe | ⚠️ 部分 | 删除：清 cue + 重渲染；**未删除** `history` 中指向已删楼层的记录，**未清** `lastTurnLock`。Swipe：`MESSAGE_SWIPED` 只重渲染；决策层面靠 `swipeLock` 复用或 `rerollOnSwipe` 重抽（`lifecycle.js:728-761`）。编辑：**完全未处理** |
| 中途中断生成 | ✅ 有清场，⚠️ 有副作用丢失 | `GENERATION_STOPPED`→`clearLiveCue('stopped')` 会清 `pendingTurn`（`lifecycle.js:436-443`）。但拦截器在生成前就清掉了 `stagedRoll`/`armedOneShotRoll` 并保存（`lifecycle.js:870-874`），**中断后这颗待命骰/挂骰不会回滚** |
| 页面刷新恢复状态 | ⚠️ 部分 | 持久化：全局设置、聊天级状态、楼层快照。**不持久化**：`pendingTurn`、`armedOneShotRoll`、`turnHistory`、`decisionPoolCache`、`lastTurnReportMemory`、面板 UI 局部状态。`arcCreationStatus` 反而可能被持久化（见 §4.3） |

### 3.4 数据存储 Schema

**根 Key 统一为 `fate_director`**（`EXT_KEY`，`constants.js:1`）。

**(1) `extensionSettings.fate_director`（全局设置，ST `settings.json`）**
完整结构 = §2.3-A 的所有字段，嵌套：
```json
{
  "fate_director": {
    "version": 2, "enabled": true, "injectionMode": "user_tail", "directiveStrength": "standard",
    "theme": "native", "l2Position": "header", "r18Lock": true, "lockEdgeTease": false,
    "swipeLock": true, "groupFirstOnly": true, "triggerRate": 70, "cooldownOnHighLevel": true,
    "pityThreshold": 2, "highHeatAutoRevert": true, "highHeatRevertTurns": 6,
    "ammoWeights": { "card": 65, "slot": 20, "furnace": 15 },
    "safeRandomPool": ["life_friction"], "arcEnabled": true, "arcSingleTurnFreq": 35,
    "arcFlavor": "balanced", "arcContextTurns": 20, "arcSpiceMix": "light",
    "arcManualAdvance": false, "arcFogOfWar": true, "arcOpenReviewAfterCreate": false,
    "diceDoubleAnomaly": true, "hotkeysEnabled": true, "firstHintDismissed": false,
    "favoritePresets": [],
    "architect": { "maxTokens": 0, "maxTokensMigrated": true },
    "writerApi": { "mode": "auto", "endpoint": "", "apiKey": "", "model": "", "profileId": "",
      "customHeaders": "", "corsProxy": "auto", "timeoutMs": 90000,
      "timeoutMigratedV2": true, "timeoutMigratedV3": true },
    "blockedCardsGlobal": [], "customCards": [], "customDials": {},
    "dice": { "visibilityMode": "visible", "followFlavor": true, "defaultScaleId": "" },
    "customDiceScales": {}, "showInputTopbar": true, "dailySelectorMode": "random",
    "rerollOnSwipe": false, "arcEngineMode": "dual_core", "arcNodeMaxTurns": 0,
    "decision": { "enabled": false, "protocol": "auto", "baseUrl": "", "apiKey": "", "model": "",
      "batchSize": 50, "concurrency": 2, "minIntervalMs": 0, "timeoutMs": 4500,
      "arcTimeoutMs": 12000, "highHeatPolicy": "fallback_local", "temperature": 0.85,
      "smartSilence": true, "detectedProtocol": null }
  }
}
```

**(2) `chatMetadata.fate_director`（单聊天，写入聊天 `.jsonl` 的 metadata 行）**
```json
{
  "fate_director": {
    "version": 2,
    "blocks": { "life_friction": "x1", "human_quirk": "x1", "world_alive": "x1", "slice_vibe": "x1",
      "romance_sweet": "off", "...": "off|blocked" },
    "activePresetId": "daily", "previousCalmBlocks": {}, "previousCalmPresetId": "daily",
    "highHeatTurnsLeft": 0, "snoozeTurns": 0, "blindMode": false, "dialOverride": "auto",
    "shuffleBags": { "life_friction": ["life_friction_01"] }, "cooldownTurns": 0, "emptyStreak": 0,
    "activeSeeds": [{ "id": "seed_01", "name": "...", "stage2": "...", "turnsLeft": 3, "totalDelay": 5 }],
    "activeArc": { "...": "见下" },
    "likedCards": { "life_friction_01": 1.6 }, "blockedCardsChat": [],
    "history": [{ "ts": 0, "msgIndex": 12, "status": "injected", "charCount": 220, "rawCue": "...",
      "deliveryCheck": {}, "v": 1, "mode": "card", "cardId": "", "deck": "", "title": "", "focus": "",
      "roll": 42, "tier": "", "tierShort": "", "diceVisibility": "", "anomaly": "", "arcStep": "", "brief": "" }],
    "stagedCue": { "id": "staged_x", "mode": "card", "deck": "", "title": "", "focus": "", "cardId": "",
      "rawCue": "", "singleDecision": {}, "createdAt": 0, "manualStaged": true, "decisionMeta": null },
    "skipNextTurn": false, "lastTurnReport": { "status": "injected", "timestamp": 0, "turnIndex": 0,
      "reasonText": "", "summaryTitle": "", "charCount": 0, "rawCue": "", "deliveryCheck": {},
      "arcDailyMode": "", "dailyDecisionMeta": null, "diceRoll": 42, "diceTier": "", "diceTierShort": "",
      "diceTierColor": "", "diceVisibility": "visible", "diceDirective": "", "diceAnomaly": "" },
    "lastTurnLock": { "userHash": "abc", "decision": { "...": "完整 decision 对象（含 cueText）" } },
    "lastGroupUserHash": "", "stagedRoll": { "id": "dice_x", "roll": 42, "rawRolls": [42],
      "mode": "normal", "modifier": 0, "intent": "", "scaleId": "daily", "scaleName": "", "scaleIcon": "",
      "tierId": "", "tierLabel": "", "tierShort": "", "tierColor": "", "directive": "", "anomalyText": "",
      "visibility": "visible", "manualStaged": false, "createdAt": 0 },
    "diceAutoEveryTurn": false, "dailyEnabled": true, "arcDailyMode": "coexist_full",
    "arcCreationStatus": { "active": true, "phaseText": "", "startedAt": 0 }
  }
}
```

**(3) `activeArc` 完整结构（聊天级，`storyArcEngine.createStoryArc` 创建、`storage.normalizeActiveArc` 规范化）**
```json
{
  "arcId": "arc_lx2k", "engineType": "ai|mechanical", "modelName": "",
  "arcTitle": "主题·骨架名", "themePrompt": "", "skeletonId": "sk_kisho", "skeletonName": "",
  "skeletonBeats": ["起势", "承接", "转折", "高潮", "余韵"],
  "primaryModuleIds": ["M05", "M08"], "spiceModuleId": "M06", "selectionReason": "",
  "pacingMode": "ai_judge|decision_judge|fixed_turns|manual", "contextLayers": 20,
  "diagnosis": { "currentScene": "", "atmosphere": "", "relationship": "" },
  "alreadyHappened": "", "realHooks": [{ "id": "H1", "text": "≤35字", "used": false, "enabled": true }],
  "plannedTurns": 12, "totalTurns": 12, "totalTurnsSpent": 3, "actIndex": 1,
  "actHistory": ["第1幕「…」：起势 → 承接"], "actTitle": "", "actPremise": "",
  "usedEventIds": ["E1_003"], "isFinalAct": false, "currentNodeIndex": 1, "totalStages": 4,
  "nodes": [{ "index": 1, "stage": "起势", "status": "ready|done", "turnsSpent": 1,
    "suggestedTurns": "1-2", "situationGoal": "", "eventVectors": [{ "id": "M05_012", "moduleId": "M05", "text": "" }],
    "boundHookText": null, "exitCriteria": "", "lastJudge": { "decision": "STAY", "reason": "", "turn": 1 } }],
  "bgStatus": "idle|rolling_act|judging|rerolling_node", "bgStatusText": "", "paused": false,
  "engineMode": "dual_core", "decisionFast": false, "decisionMeta": null,
  "isFadingOut": false, "completed": false,
  "debug": { "lastRawPreview": "", "lastError": "" }, "fallbackReason": "",
  "createdAt": 0, "updatedAt": 0, "durationMs": 0, "lastActSummary": ""
}
```

**(4) 角色卡 `data.extensions`：不使用。** 全库没有任何对 `characters[i].data.extensions` 的读写；角色卡只被只读地用于取 `name/personality/description/scenario/avatar`（`storyArcContext.js:76-111`）。

**(5) `localStorage` / `IndexedDB` / 外部文件 / 后端接口：均不使用。** 持久化 100% 依赖 ST 的 `extensionSettings` + `chatMetadata` + 消息对象 `extra`。导入导出是用户手动复制 JSON 文本（`storage.js:315-428`）。

**(6) 消息级快照 `msg.extra.fate_director`（`storage.js:244-309`）**
```json
{ "v": 1, "mode": "single|arc|card|slot|furnace|dice", "cardId": "", "deck": "", "title": "≤28",
  "focus": "≤16", "roll": 42, "tier": "", "tierShort": "≤8", "diceVisibility": "visible",
  "anomaly": "≤18", "arcStep": "", "brief": "≤44",
  "dice": { "roll": 42, "tier": "≤20", "tierShort": "≤8", "color": "≤20", "visibility": "visible",
            "directive": "≤90", "anomaly": "≤24" },
  "diceFull": { "roll": 42, "rawRolls": [42], "mode": "normal", "modifier": 0, "intent": "",
                "dialId": "daily", "dialName": "", "dialIcon": "", "tier": "", "tierLabel": "",
                "tierShort": "", "tierColor": "", "tierCue": "", "directive": "", "anomaly": null,
                "anomalyText": "", "visibility": "visible" } }
```

### 3.5 LLM 与外部网络调用

**A. 旁路 AI 编剧（`callBypassRaw`，`storyArcEngine.js:448-580`）** —— 用于故事链的选库、本幕脊梁、节拍裁判、单节重编，以及连通性测试。

| 模式 | 传输 | 端点 | 备注 |
|---|---|---|---|
| `st_profile`（或 auto 且有 profileId + ST 服务） | `ConnectionManagerRequestService.sendRequest(profileId, messages, maxTokens, {stream:false, extractData:true, includePreset:true, signal}, overridePayload)` | ST 内部 `/api/backends/chat-completions/generate` | `overridePayload.custom_include_headers` 透传自定义头（YAML） |
| `openai` | `fetch`（可走 `/proxy/`） | `${endpoint}/chat/completions`（已含则不再拼） | Bearer `apiKey`，`temperature: 0.75` |
| `gemini` | `fetch`（可走 `/proxy/`） | `${base}/models/${model}:generateContent?key=...` | **API Key 在 URL query 中** |
| `mechanical` | 无网络 | — | 抛 `MECHANICAL_ONLY`，上层机械降级 |

- **Prompt 模板位置**：`storyArcEngine.js:15-93`（`STAGE_INIT_SYSTEM_PROMPT`、`STAGE_ACT_SPINE_SYSTEM_PROMPT`、`STAGE_JUDGE_SYSTEM_PROMPT`、`STAGE_NODE_REROLL_SYSTEM_PROMPT`）；用户侧 prompt 由 `buildInitPrompt/buildActSpinePrompt/buildNodeRerollPrompt/buildJudgePrompt`（`storyArcEngine.js:863-963`）拼装；决策侧指令在 `singleTurnEngine.js:327-334`、`storyArcEngine.js:1865-1880`；提示力度尾巴在 `promptComposer.js:14-27`。
- **Token 控制**：`architect.maxTokens`（0=不限，默认 0）；上下文按**字符预算**而非 token 控制：故事链上下文 4,500 字符/最多 80 层（`storyArcContext.js:3,39-74`）、裁判 1,400 字符/2 层、重编 1,600 字符/2 层、决策上下文 1,200 字符/4 层；单条消息最近 8 条截 600 字、其余 320 字或首尾句各 140 字。
- **流式处理**：**无**。普通 fetch 不带 `stream`，ST Profile 明确 `stream:false`；全部非流式 JSON 一次性解析。
- **重试 / 超时**：无重试、无退避；超时用 `AbortController`（默认 90,000ms，0=不限；`storyArcEngine.js:354-361,462-463,509-510`）。ST Profile 模式下还用 `Promise.race` 兜底超时（`:483-490`）。CORS 失败只做一次 `/proxy/` 回退（`:417-446`）。
- **并发锁**：无全局互斥。故事链靠 `arc.bgStatus` 状态位（`idle/rolling_act/judging/rerolling_node`）做粗粒度互斥（`storyArcEngine.js:1406-1408,1669,1521`、`lifecycle.js:991`）；决策网关内部用 worker 池 + `minIntervalMs` 节流（`decisionGateway.js:172-191`）。多个 writer 请求（例如后台续幕 + 用户手动重 roll）仍可能同时在飞。

**B. 决策模型网关（`decisionGateway.scoreCandidates`，`decisionGateway.js:223-262`）**
- `POST ${baseUrl}/score`（state/input 协议）或 `${baseUrl}/rerank`（rerank 协议；若 baseUrl 已以 `/rerank` 结尾则原样使用）。
- 三种 payload：`state` → `{model,state,instructions,candidates[]}`；`input` → `{model,instructions,input:[{state,candidate}]}`；`rerank` → `{model,query,documents[]}`。
- 响应解析兼容 `scores/probabilities/logits` 数组，或 `results[]/data[]/candidates[]` 中的 `relevance_score/score/probability/logit/value` 并带 `index` 还原顺序（`decisionGateway.js:99-129`）。
- 认证：`Authorization: Bearer <decision.apiKey>`；超时 `AbortController`；批处理 `batchSize`；并发 `concurrency`；节流 `minIntervalMs`。

**C. 其它网络面**：`/proxy/${encodeURIComponent(url)}`（ST 同源代理，附 `X-CSRF-Token`）；无 WebSocket、无遥测、无第三方 SDK。

---

## 4. 架构流向与技术债审计（架构师视角）

### 4.1 核心数据流与模块依赖

**依赖方向（自上而下，无循环）：**
```
index.js（入口/宿主代理/事件总线）
├── storage.js ── constants.js
├── dataLoader.js ── (data/*.json)
├── contextProbe.js
├── inlineRollParser.js
├── lifecycle.js
│   ├── storage, contextProbe, inlineRollParser, constants
│   ├── diceEngine ── (data)
│   ├── singleTurnEngine ── decisionGateway, contextProbe, constants
│   ├── promptComposer ── constants
│   └── storyArcEngine ── storyArcContext, decisionGateway, contextProbe
└── ui/*  ── storage, diceEngine, storyArcEngine, constants
```

**主链（注入一轮）：**
```
用户点发送
→ ST 调 globalThis.fateDirectorInterceptor(chat, ctxSize, abort, type)
→ lifecycle.handleGenerateInterceptor
   ├─ probeContext(host, chat)            读楼层/群聊/好感推断
   ├─ 类型白名单（undefined/''/normal/swipe/regenerate）
   ├─ 行内骰解析/剥离（并就地改写 chat[i].mes）
   ├─ 门控：masterAwake / arcActive / dailyActive / group 去重 / swipe 锁
   ├─ planSingleTurnSmart（可能 HTTP → 决策模型；超时降级本地）
   ├─ roll1d100（刻度/优劣势/修正/%11 异变）
   └─ composeCuePrompt（240 字/块、450 字总预算、违禁标签清洗）
→ pendingTurn = { cueText, decision, report }，写 lastTurnReport
→ CHAT_COMPLETION_PROMPT_READY
   ├─ user_tail：浅拷贝最后一条 user 消息，content 末尾追加 cue
   └─ d0_system：setExtensionPrompt('fate_director_live_cue', cue, IN_CHAT, 0)
→ ST 主模型生成
→ MESSAGE_RECEIVED → await lifecycle.commitReceivedMessage(msgId)
   ├─ 清 pendingTurn；写 lastTurnLock/lastGroupUserHash
   ├─ 扣减：armed 骰、force、skip、stagedCue、snooze、seeds、高热倒计时
   ├─ 日常记账：洗牌袋、冷却、空连、消耗/种下伏笔
   ├─ 故事链：node.turnsSpent++ → fixed/ai_judge/decision_judge → advance/rollNextAct（后台）
   ├─ writeFloorSnapshot(msg) + appendHistory(chatState)
   ├─ 每轮自动预掷下一颗骰
   └─ saveMetadata → refreshUI → statusBadge/microPanel/messageBadges 重渲染
```

**故事链侧流：**
```
L1 launcher → createStoryArc
  ├─ (双核) 决策模型选骨架/模块 → (LLM) 本幕脊梁 或 机械组装
  ├─ 生成 arc {nodes[3~4], realHooks, diagnosis, ...}
  └─ chatState.activeArc = arc → saveMetadata
每轮 commit → advanceArcNode → 最后一节且未终幕 → rollNextActWithAI（再跑一次选库+脊梁）
审稿室 → reweaveCurrentAct / forceNextAct / rerollCurrentArcNode / fadeOutArc / cancelActiveArc
```

### 4.2 代码质量与风险点

**A. 状态管理混乱（事实）**
- 全局可变单例散落各处：`diceRuntimeProvider`（`diceEngine.js:287-291`）、`decisionPoolCache`（`singleTurnEngine.js:336`）、`cachedBaseData`（`dataLoader.js:1`）、`singletonPopover`+`undoTimers`（`messageBadge.js:4-5`）、`normalizedArcObjects` WeakSet（`storage.js:158`）。没有集中 store，UI 与内存状态靠 `onStateChanged` 回调 + 全量重渲染同步。
- `getGlobalSettings()` / `getChatState()` 是**带副作用的读函数**：每次调用都构造默认对象、递归补齐、就地修正（`storage.js:10-124`），并被调用 60+ 次。它们是“读”，但会写 `store[EXT_KEY]`。
- 默认值分裂在三处（见 §2.3），`arcNodeMaxTurns` 不在默认 schema 中。
- UI 局部状态（`launcherPitch`、`showRawReport`、`activeDialId`、`dryRunResults`…）保存在闭包里，`close()` 只清一部分，重新打开可能残留上一次的状态。

**B. 并发与竞态（`[Audit Note]`，均有代码位置）**
1. `pendingTurn` 在 `handleChatCompletionPromptReady` 附着后**不清空**（`lifecycle.js:613-649`）；若本次生成没有 `MESSAGE_RECEIVED`（出错/被别的扩展吞掉），下一次生成（哪怕是 `quiet` 摘要）也可能把旧 cue 追加进不相干的 prompt。`GENERATION_ENDED` 也只清 D0、不清 `pendingTurn`（`index.js:289-293`）。
2. `handleGenerateInterceptor` 对 `quiet/continue/impersonate` 提前返回时**不清 `pendingTurn`**（`lifecycle.js:655-662`），加剧上一条。
3. 待命骰在生成前即被消费并保存（`lifecycle.js:870-874`），生成被中断/失败时不回滚。
4. `commitReceivedMessage` 只认 `host.chat`/`host.chatMetadata` 当前值，**没有聊天身份校验**；若在生成中途切换聊天且 ST 仍投递 `MESSAGE_RECEIVED`，状态会记到新聊天上。
5. 故事链后台任务 `runArcTask` 不 await、错误 `.catch(() => {})` 吞掉（`lifecycle.js:975-982`）；`createStoryArc`/`rollNextActWithAI` 在 `await` 之后才检查 `activeArc` 是否仍是自己（部分函数检查，部分不检查，如 `rollNextActWithAI` 无检查）。
6. 快速连续点击：顶栏有 `busyMap` 防抖，L1 面板与审稿室没有；`#fd_arc_next` 连点可重复 `advanceArcNode`（`bgStatus` 只挡 `rolling_act`，普通推进是同步的，末节会连发续幕）。
7. 起链过程中 `arcCreationStatus` 写在 chatState 并可能随任意 `saveMetadata` 落盘；刷新后可能永久显示“构思中…”（`microPanel.js:246-315`）。

**C. 性能与内存**
- `renderAllMessageBadges` 在 `MESSAGE_RENDERED/RECEIVED/SWIPED/DELETED/CHAT_CHANGED/APP_READY` 上都遍历**全部** `.mes[mesid]`，每条又 `querySelector` 并删除/重建角标（`messageBadge.js:330-339`、`index.js:249-403`）；`statusBadge.findLatestMes` 也每次全量扫描（`statusBadge.js:34-47`）。长聊天（1000+ 楼）下是 O(n) DOM 重建 × 每事件，且 `CHAT_CHANGED`/`MESSAGE_DELETED` 还各多做一次（80ms 后）。
- `refreshUI()` 触发 `microPanel.render()`：面板打开时每次状态变化都整块 `innerHTML` 重建 + 重新绑定数十个监听器（`microPanel.js:556-661`）。
- 故事链上下文清洗是 O(层数 × 文本长度)，有预算上限，风险可控。
- 计数上限做得不错：`history` 30、`usedEventIds` 400、`realHooks` 5、`actHistory` 6、`activeSeeds` 2。
- `ResizeObserver` 与 window resize 监听在 `close()` 时正确断开（`microPanel.js:63-72`）；`progressTimer` 也会清。document 级监听器是一次性注册，长期存在但数量固定。
- `undoTimers` Map 在弹层关闭时**不清理**（`messageBadge.js:5,220-228`），要等 4 秒定时器自然结束；多次屏蔽会累积短时定时器，不是长泄漏。

**D. 安全隐患**
- **API Key 明文保存在 ST 设置里**（`writerApi.apiKey`、`decision.apiKey`、`customHeaders` 可能含 token），并作为 `value` 渲染进 password input 的 DOM。
- **导出配置会泄露编剧 Key**：`exportEngineConfig` 只清 `decision.apiKey`，**没有清 `writerApi.apiKey` 与 `writerApi.customHeaders`**（`storage.js:315-326`）。
- **Gemini Key 拼在 URL query**（`storyArcEngine.js:517-519`），会进入浏览器历史/代理日志/错误信息。
- 自定义 Header 会被发送到用户填写的任意端点（SSRF 面很小，但可被恶意导入配置利用来外带）。
- 导入配置时 `Object.assign(gs, res.merged)` 并把 `host.extensionSettings[EXT_KEY] = res.merged`（`workbenchModal.js:1068-1069`），导入的 `writerApi.endpoint/apiKey` 会立即生效——恶意 JSON 可把后续旁路请求指向攻击者端点。
- XSS 面**总体控制良好**：所有 `innerHTML` 拼接都逐项 `escapeHtml`（`microPanel.js`、`workbenchModal.js`、`arcReviewModal.js`、`messageBadge.js`、`statusBadge.js` 都有本地 `escapeHtml` 定义）。潜在口子是 `openFatePopover({ bodyHtml, actionsHtml })` 接受原始 HTML 字符串（`messageBadge.js:92-114`），当前调用方都转义了，但它是未来注入的入口。`escapeHtml` 不转义单引号，目前所有属性都用双引号，暂无实际问题。
- 无 CSP 冲突、无 `eval`、无 `new Function`、无动态 `<script>`。

### 4.3 遗留标记

**事实：全库 33 个文件中 `TODO` / `FIXME` / `HACK` / `XXX` / `BUG` 注释数量为 0**（`ops_grep` 全仓检索，0 命中）。这不是“没有债”，而是**债没有被标记**。以下为等价于遗留标记的代码证据：

| 位置 | 形态 | 说明 |
|---|---|---|
| `constants.js:4-5` | `MAX_CUE_CHARS=260`、`MAX_CUE_WITH_DICE_CHARS=320` | 只被测试引用，运行时从未使用；`promptComposer` 实际用 240/450 预算 |
| `constants.js:11` | `BLOCKED_GENERATION_TYPES` | 从未使用（逻辑改用 `ALLOWED_GENERATION_TYPES`） |
| `constants.js:99` | `arcOpenReviewAfterCreate` | 从未读取 |
| `constants.js:94` | `arcFlavor` | 只在工作台读写 |
| `constants.js:103` | `favoritePresets` | 只读合并，无写入 |
| `constants.js:136` | `dialOverride` | 只在 diceEngine 读，无 UI |
| `constants.js:90,93,97,98` | `ammoWeights/arcSingleTurnFreq/arcManualAdvance/arcFogOfWar` | 生效但无 UI |
| `storage.js:158` | `normalizedArcObjects` WeakSet | 只规范化一次，后续原地修改不会再校验 |
| `storage.js:281-294` | 快照二次裁剪后不再复测字节数；随后又塞入 `diceFull` | 200 字节上限形同虚设 |
| `lifecycle.js:668-681` | 直接改 `userMsg.mes` | 违反 HANDOFF 自己的“严禁修改 chat[i].mes”红线 |
| `storyArcEngine.js:1406-1408` 等 | `bgStatus` 字符串状态机 | 无枚举、无状态迁移校验 |
| `scripts/test-engines.mjs:314-320,374` | 断言 `situationCue` 与 AI 返回的 `arcTitle` | 与现实现（`situationGoal`、`buildArcTitle` 覆盖）脱节 → 测试 8/9 失败 |
| `scripts/test-engines.mjs:156` | 断言 cue ≤ 320 字 | 与 `promptComposer` 450 字预算矛盾 → 测试 4 失败 |
| 26 处 `catch` | 其中约 20 处为 `catch {}` 静默 | 错误不可观测 |

### 4.4 实测测试状态（只读执行）

```
node --test scripts/test-engines.mjs
ℹ tests 11   ℹ pass 8   ℹ fail 3
✖ 4. promptComposer 硬预算截断与违禁标签清洗
✖ 8. parseCustomHeaders 与两阶段 AI 总编剧请求携带自定义标头
✖ 9. 故事链 API 超时/失败无感机械降级且保留主题词
```

与 `HANDOFF.md:16,119-121` 声明的“11/11 全部通过”**直接矛盾**。三处失败都不是网络问题：4 是预算常量与实现不一致；8 是 `createStoryArc` 最终用 `buildArcTitle()` 覆盖 AI 返回的 `arcTitle`；9 是测试仍断言旧字段 `situationCue`。`[Audit Note]` 说明测试基线已腐化，不能作为回归保护。
## 5. 核心源码完整快照（Token 感知策略）

**规模判定：情况 B（大型插件）。** 自研源码 = 运行时 JS 9,865 行 + 构建/测试脚本 1,023 行 + CSS 508 行 + `manifest.json` 12 行 = **11,408 行**（不含 22,657 行数据 JSON 与 1,167 行文档），远超 3,500 行阈值。

**本节的取舍：**
- §5.1 声明完整贴出的 13 个核心文件（入口 / 状态存储 / ST 集成 / Prompt 构建 / 核心业务逻辑），共 **6,195 行**，在 §5.3 逐文件原文给出，未删减。
- §5.2 对 UI 层与纯样式文件给出**完整导出签名 + 关键 DOM ID/Class + 核心片段 + 职责**，不全文粘贴（它们主要是 `innerHTML` 模板与事件绑定）。
- §5.4 附“未完整贴出文件清单”，便于后续按需点名调取。

### 5.1 完整贴出的核心源码清单

| 文件 | 行数 | 角色 |
|---|---|---|
| `index.js` | 422 | 入口：宿主代理、拦截器注册、事件总线、DOM 监听 |
| `src/constants.js` | 151 | 全局常量、默认设置、模块表 |
| `src/storage.js` | 428 | 持久化：设置/聊天状态/楼层快照/导入导出/迁移 |
| `src/dataLoader.js` | 80 | 数据包加载与自定义覆盖合并 |
| `src/contextProbe.js` | 101 | 只读上下文探针与门槛判定 |
| `src/inlineRollParser.js` | 60 | 行内骰解析/剥离 |
| `src/diceEngine.js` | 341 | 1d100、刻度、异变、待命骰 |
| `src/singleTurnEngine.js` | 705 | 日常微导演：洗牌袋/伏笔/弹药/决策智选 |
| `src/decisionGateway.js` | 311 | 决策模型网关（HTTP 打分） |
| `src/promptComposer.js` | 146 | cue 拼装、清洗、预算截断 |
| `src/storyArcContext.js` | 126 | 上下文清洗、角色锚点、目录 |
| `src/storyArcEngine.js` | 2,239 | 故事链核心：Prompt、解析、传输、状态机 |
| `src/lifecycle.js` | 1,085 | 拦截器事务、Pending→Commit、注入 |

### 5.2 UI 层与样式（签名 + DOM 契约 + 核心片段）

#### `src/ui/themeManager.js`（25 行）
```js
export function applyTheme(themeId)   // → 合法 themeId；写 documentElement 与所有 portal 根的 data-fd-theme
export function getAppliedTheme()     // → 当前 data-fd-theme 或 'native'
```
DOM 契约：`data-fd-theme="native|modern|j-modern|washi"` 落在 `document.documentElement` 与 `.fd-portal-root, .fd-modal-backdrop, .fd-panel, .fd-popover, .fd-badge`。4 套主题全部是纯 CSS 变量（`style.css:3-86`）。

#### `src/ui/statusBadge.js`（617 行）
```js
export function createStatusBadge({
  onTogglePanel, onToggleDiceAuto, onRerollDice, onToggleDaily, onRerollDaily,
  onToggleArc, onRerollArc, onOpenArcReview, onOpenArcPanel, onSetDiceVisibility,
  onStageDice, onToggleSkip, onOpenWorkbench, onSetArcDailyMode,
}) // → { ensureMounted(), update(args), triggerPulse(), getAnchorElement(), destroy() }
```
DOM 契约（挂载在最新楼层 `.mes_block .ch_name` 内、`.mes_buttons` 之前）：
`.fd-mes-controls[role=toolbar]` → 3× `.fd-mes-group.fd-mes-{dice,daily,arc}`，每组 `.fd-mes-seg.fd-mes-switch`（含 `.fd-mes-dot`，激活 `.fd-mes-dot-on`）+ `.fd-mes-seg.fd-mes-view` + `.fd-mes-seg.fd-mes-roll`；末尾 `.fd-mes-palette`（含 `.fd-mes-warn-dot.fd-mes-warn-{edge,nsfw}`）。空存档时 `#nonQRFormItems` 前插 `.fd-empty-entry`。Popover 复用 `openFatePopover`，按钮用 `data-fd-pop-dice-vis|dice-reroll|dice-scale|dice-diy|daily-reroll|skip`。
核心片段（唯一性维护）：
```js
// 同一时间只允许最新楼层存在一条交互条
document.querySelectorAll('.fd-mes-controls').forEach((node) => {
  if (node !== bar.el) node.remove();
});
```
职责：三引擎顶栏开关/查看/重 roll；明骰/暗骰文本；日常模式标签；故事链进度与忙碌状态；Popover 内骰点详情与日常实况。

#### `src/ui/microPanel.js`（1,164 行）
```js
export function createMicroPanel({
  host, lifecycle, getProbe, getGlobalSettings, getChatState, getRuntimeData,
  onStateChanged, onOpenWorkbench, onOpenArcReview,
}) // → { toggle(anchorEl), open(anchorEl), openLauncher(anchorEl), close(), render(), isOpen() }
```
DOM 契约：`document.body > .fd-root.fd-l1-panel.fd-portal-root`（`position:fixed`，344px，底部锚定）。区块：`.fd-l1-header`、`.fd-snooze-menu`、`.fd-heat-bar`、`.fd-presets-row`、`.fd-blocks-grid > .fd-block-cell[data-fd-mod][data-fd-state=off|x1|x2|blocked]`（含 `.fd-x2-badge`、`.fd-random-dot`、`.fd-in-random-pool`）、`.fd-ratio-bar > .fd-ratio-seg`、`.fd-report-bar`、`.fd-dice-console`、`.fd-staged-bar`、`.fd-arc-strip`、`.fd-arc-launcher`、`.fd-l1-footer`、`.fd-hint-bar`。
关键 ID（按区）：头部 `fd_main_switch / fd_btn_snooze / fd_btn_blind / fd_btn_workbench`；报告 `fd_toggle_raw / fd_toggle_tail / fd_btn_force_next / fd_btn_swipe_reroll / fd_btn_reroll_last_dice`；骰 `fd_dice_auto_toggle / fd_dice_reroll / fd_dice_visibility_toggle / fd_dice_cancel / fd_dice_scale_select / fd_dice_modifier / fd_dice_intent / fd_dice_diy`（`data-fd-dice-mode`）；日常 `fd_btn_daily_toggle / fd_daily_selector_mode / fd_reroll_on_swipe / fd_btn_stage_draw / fd_btn_skip_next / fd_strength_select / fd_smart_silence`（`data-fd-surprise`）；待命 `fd_btn_staged_raw / fd_btn_staged_discard`；故事链 `fd_arc_pause / fd_arc_review / fd_arc_extend / fd_arc_next / fd_arc_reweave / fd_arc_fade / fd_arc_cancel_btn / fd_arc_cancel_yes / fd_arc_cancel_no / fd_arc_engine_mode / fd_arc_daily_mode`；起链 `fd_arc_close_launcher / fd_arc_pitch / fd_arc_open_review / fd_arc_custom_turns / fd_arc_launch_custom / fd_arc_toggle_deep`（`data-fd-ctx-turns / data-fd-launch-turns / data-fd-pick-m`）；底部 `fd_btn_arm_dice / fd_btn_open_launcher`；提示 `fd_onboard_ok`。
核心片段（定位策略）：
```js
// 锚点在视口上半区时向下展开，下半区时向上展开；确保不遮住锚点与输入区。
if (anchorRect.top < vh * 0.55) { /* top = anchor.bottom + 6 */ }
else { /* bottom = vh - anchor.top + 6 */ }
```
职责：L1 悬浮微面板的全部交互——总开关、休眠、盲抽、预设、积木、权重、上轮报告、骰控制台、故事链起链/运行/审稿入口、待命卡、跳过与力度。

#### `src/ui/messageBadge.js`（343 行）
```js
export function openFatePopover({ anchorEl, title, bodyHtml, actionsHtml, onMount }) // → popover el
export function getLatestMessageId() // → number
export function renderBadgeForMessageId(msgId, { host, globalSettings, chatState, onRefresh })
export function renderAllMessageBadges({ host, globalSettings, chatState, onRefresh })
export function closeMessageBadgePopover()
```
DOM 契约：楼层内 `.fd-l2-badge`（dot 形态 `.fd-l2-dot`），挂载目标按 `l2Position` 取 `.mes_block .ch_name .flex1` → `.ch_name` → `.mes_header` → `.mes_text`（footer 模式挂 `.mes_block`）。单例弹层 `body > .fd-l2-popover.fd-portal-root`，内含 `.fd-l2-pop-head / .fd-l2-pop-body / .fd-l2-pop-actions`，动作按钮 `data-fd-pop-reroll-dice | like | block-chat | block-perm`。
职责：逐楼角标渲染；详情 Popover；多来点加权（1.6）、本档屏蔽（4 秒撤销）、永久屏蔽、重 roll 骰点。

#### `src/ui/arcReviewModal.js`（364 行）
```js
export function createArcReviewModal({ host, getGlobalSettings, getChatState, getRuntimeData, getProbe, onOpenWriterConfig, onStateChanged })
// → { open(), close(), render() }
```
DOM 契约：`body > .fd-modal-backdrop.fd-portal-root > .fd-modal`，含 `.fd-modal-head`、`.fd-modal-pane`、`.fd-card`、`.fd-grid-2`、`.fd-textarea`、`.fd-code-box`、`.fd-error-box`、`.fd-success-box`、`.fd-report-raw`。关键 ID：`fd_review_close / fd_review_pacing / fd_review_reveal_all / fd_review_toggle_debug / fd_review_reweave_act / fd_review_force_next / fd_review_fade / fd_review_cancel / fd_add_hook_input / fd_add_hook_btn`；属性 `data-fd-reveal-node / data-fd-edit-goal / data-fd-del-hook`。
职责：故事链审稿室（迷雾揭晓、单节目标微调、节拍模式切换、真实线头增删、重构本幕、提前滚幕、淡出、取消、原始返回排错）。

#### `src/ui/workbenchModal.js`（1,157 行）
```js
export function createWorkbenchModal({ host, lifecycle, getGlobalSettings, getChatState, getRuntimeData, rebuildRuntimeData, onStateChanged })
// → { open(tab = 'overview'), close(), render() }
const NAV_TABS = ['overview','cards','arc','decision','dice','appearance','data'];
```
DOM 契约：`body > .fd-modal-backdrop.fd-portal-root > .fd-modal > .fd-modal-head + .fd-modal-body(.fd-modal-nav + .fd-modal-pane)`；页签按钮 `[data-fd-tab]`，激活 `.fd-nav-item.fd-active`；关闭 `fd_wb_close`。
关键 ID（按页）：总览 `fd_wb_dryrun / fd_wb_inj_mode / fd_wb_strength / fd_wb_trig / fd_wb_trig_val / fd_wb_pity / fd_wb_heat_turns / fd_wb_cd / fd_wb_swipe_lock / fd_wb_group_first`（`data-fd-safe-mod`）；卡池 `fd_nc_mod / fd_nc_lvl / fd_nc_title / fd_nc_text / fd_nc_add / fd_reset_bag / fd_card_search / fd_card_filter`（`data-fd-unblock-perm`）；编剧通道 `fd_api_mode / fd_api_timeout / fd_architect_max_tokens / fd_api_profile / fd_api_url / fd_api_model / fd_api_key / fd_api_cors_proxy / fd_api_headers / fd_test_writer_api / fd_arc_ctx_turns / fd_arc_node_max_turns / fd_arc_spice / fd_arc_flavor`；命运刻度 `fd_dice_scale_pick / fd_dice_default_scale / fd_dice_scale_new / fd_dice_scale_copy / fd_dice_scale_restore / fd_dice_scale_delete / fd_dice_follow_flavor / fd_dice_stealth / fd_dice_set_default / fd_dice_auto_align / fd_dice_test_roll / fd_dice_scale_name / fd_dice_tier_add / fd_dice_anom`（`data-fd-tier-min/max/label/cue/color/up/down/del`）；外观 `data-fd-theme-pick / fd_l2_pos / fd_show_topbar / fd_hotkeys / fd_r18_main / fd_r18_edge`；数据 `fd_exp_config / fd_exp_pack / fd_import_area / fd_imp_config / fd_imp_pack`；决策 `fd_decision_protocol / fd_decision_model / fd_decision_base / fd_decision_key / fd_decision_batch / fd_decision_conc / fd_decision_interval / fd_decision_timeout / fd_decision_arc_timeout / fd_decision_heat / fd_decision_enabled / fd_decision_temp / fd_decision_silence / fd_decision_test`（`data-fd-daily-selector`）。
职责：L3 深度工作台的全部配置、试抽、卡池管理、API 连通测试、刻度 DIY、主题、导入导出、决策网关。

#### `style.css`（508 行）
- 4 套主题变量块：`:root,[data-fd-theme="native"]`（继承 `--SmartTheme*`）、`modern`、`j-modern`、`washi`（`style.css:3-86`）。
- 选择器全部以 `.fd-` / `:root` / `[data-fd-theme...]` 开头；无 `backdrop-filter`；无无限循环动画（仅 2 个一次性 keyframes：`fd-single-breath`、`fd-dice-console-in`）。
- 层级：`.fd-l1-panel` z-index 9990、`.fd-l2-popover` 9995、`.fd-modal-backdrop` 9998。
- 媒体查询：`max-width:600px`（L0/顶栏）、`max-width:680px`（工作台改纵向）、`prefers-reduced-motion`。
- 已知遗留：`.fd-l0-*`（pill/dice-chip/text/wrap）、`.fd-skip-mark`、`.fd-hint-bar` 等旧 L0 样式仍保留，但当前 JS 已不再生成对应节点。

### 5.3 核心源码（逐文件完整、未删减）

#### `index.js`（422 行）

```js
import { getChatState, getGlobalSettings, saveGlobalSettings } from './src/storage.js';
import { getMergedRuntimeData, loadBaseData } from './src/dataLoader.js';
import { probeContext } from './src/contextProbe.js';
import { detectInlineRoll, stripInlineRoll } from './src/inlineRollParser.js';
import { createLifecycleController } from './src/lifecycle.js';
import { clearDecisionPoolCache } from './src/singleTurnEngine.js';
import { applyTheme } from './src/ui/themeManager.js';
import { createStatusBadge } from './src/ui/statusBadge.js';
import {
  closeMessageBadgePopover,
  renderAllMessageBadges,
  renderBadgeForMessageId,
} from './src/ui/messageBadge.js';
import { createMicroPanel } from './src/ui/microPanel.js';
import { createWorkbenchModal } from './src/ui/workbenchModal.js';
import { createArcReviewModal } from './src/ui/arcReviewModal.js';

function createHostProxy() {
  const getCtx = () => globalThis.SillyTavern?.getContext?.() || {};
  return {
    getContext: getCtx,
    get chat() { return getCtx().chat; },
    get chatMetadata() { return getCtx().chatMetadata; },
    get extensionSettings() { return getCtx().extensionSettings; },
    get extensionPrompts() { return getCtx().extensionPrompts; },
    get extension_prompt_types() { return getCtx().extension_prompt_types; },
    get setExtensionPrompt() { return getCtx().setExtensionPrompt; },
    get saveSettingsDebounced() { return getCtx().saveSettingsDebounced; },
    get saveMetadata() { return getCtx().saveMetadata; },
    get getRequestHeaders() { return getCtx().getRequestHeaders; },
    get groupId() { return getCtx().groupId; },
    get groups() { return getCtx().groups; },
    get characters() { return getCtx().characters; },
    get characterId() { return getCtx().characterId; },
    get name1() { return getCtx().name1; },
    get name2() { return getCtx().name2; },
    get ConnectionManagerRequestService() { return getCtx().ConnectionManagerRequestService; },
  };
}

const host = createHostProxy();
let baseData = null;
let runtimeData = null;
let liveInlineRoll = null;
let inputDebounceTimer = null;

async function ensureRuntimeData() {
  if (!baseData) {
    baseData = await loadBaseData();
  }
  const gs = getGlobalSettings(host);
  runtimeData = getMergedRuntimeData(baseData, gs);
  return runtimeData;
}

function rebuildRuntimeData() {
  if (!baseData) return;
  runtimeData = getMergedRuntimeData(baseData, getGlobalSettings(host));
}

let statusBadge = null;
let microPanel = null;
let workbenchModal = null;
let arcReviewModal = null;

function refreshUI() {
  const gs = getGlobalSettings(host);
  const cs = getChatState(host);
  applyTheme(gs.theme);
  statusBadge?.update({
    globalSettings: gs,
    chatState: cs,
    armedRoll: lifecycle.getArmedRoll(),
    liveInlineRoll,
    runtimeData,
    lastReport: lifecycle.getLastTurnReport(),
  });
  microPanel?.render();
  arcReviewModal?.render();
}

const lifecycle = createLifecycleController({
  host,
  getRuntimeData: ensureRuntimeData,
  onStateUpdated: refreshUI,
  onLivePulse: () => statusBadge?.triggerPulse(),
});

// Register interceptor synchronously so SillyTavern always resolves manifest.generate_interceptor
globalThis.fateDirectorInterceptor = async function fateDirectorInterceptor(chat, contextSize, abort, type) {
  try {
    await ensureRuntimeData();
    return await lifecycle.handleGenerateInterceptor(chat, contextSize, abort, type);
  } catch (err) {
    console.warn('[FateDirector] Interceptor fail-open:', err);
  }
};

function preCaptureInlineRollFromInput() {
  if (typeof document === 'undefined') return;
  const ta = document.querySelector('#send_textarea');
  if (!ta || typeof ta.value !== 'string') return;
  const { cleanText, rollSpec } = stripInlineRoll(ta.value);
  if (rollSpec) {
    ta.value = cleanText;
    lifecycle.setArmedRoll(rollSpec);
    liveInlineRoll = null;
    refreshUI();
  }
}

function attachDomListeners() {
  if (typeof document === 'undefined') return;

  document.addEventListener('input', (e) => {
    const target = e.target;
    if (!target || target.id !== 'send_textarea') return;
    clearTimeout(inputDebounceTimer);
    inputDebounceTimer = setTimeout(() => {
      liveInlineRoll = detectInlineRoll(target.value);
      refreshUI();
    }, 80);
  });

  document.addEventListener('click', (e) => {
    if (e.target?.closest?.('#send_but')) {
      preCaptureInlineRollFromInput();
    }
  }, true);

  document.addEventListener('keydown', (e) => {
    if (e.target?.id === 'send_textarea' && e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey) {
      preCaptureInlineRollFromInput();
      return;
    }

    const gs = getGlobalSettings(host);
    if (gs.hotkeysEnabled === false || !e.altKey) return;
    const key = String(e.key || '').toLowerCase();
    if (key === 'd') {
      e.preventDefault();
      microPanel?.toggle(statusBadge?.getAnchorElement());
    } else if (key === 'r') {
      e.preventDefault();
      lifecycle.toggleArmedRoll();
      refreshUI();
    }
  }, true);
}

async function initFateDirector() {
  const ctx = host.getContext();
  if (!ctx) return;

  await ensureRuntimeData();
  const gs = getGlobalSettings(host);
  applyTheme(gs.theme);

  workbenchModal = createWorkbenchModal({
    host,
    lifecycle,
    getGlobalSettings: () => getGlobalSettings(host),
    getChatState: () => getChatState(host),
    getRuntimeData: () => runtimeData,
    rebuildRuntimeData,
    onStateChanged: () => {
      refreshUI();
      renderAllMessageBadges({
        host,
        globalSettings: getGlobalSettings(host),
        chatState: getChatState(host),
        onRefresh: refreshUI,
      });
    },
  });

  arcReviewModal = createArcReviewModal({
    host,
    getGlobalSettings: () => getGlobalSettings(host),
    getChatState: () => getChatState(host),
    getRuntimeData: () => runtimeData,
    getProbe: () => probeContext(host),
    onOpenWriterConfig: () => workbenchModal?.open('arc'),
    onStateChanged: refreshUI,
  });

  microPanel = createMicroPanel({
    host,
    lifecycle,
    getProbe: () => probeContext(host),
    getGlobalSettings: () => getGlobalSettings(host),
    getChatState: () => getChatState(host),
    getRuntimeData: () => runtimeData,
    onStateChanged: refreshUI,
    onOpenWorkbench: (tab) => workbenchModal?.open(tab || 'overview'),
    onOpenArcReview: () => arcReviewModal?.open(),
  });

  statusBadge = createStatusBadge({
    onTogglePanel: (anchor) => microPanel?.toggle(anchor),
    onToggleDiceAuto: async () => {
      await lifecycle.toggleDiceAutoEveryTurn();
      refreshUI();
    },
    onRerollDice: async () => {
      await lifecycle.rerollTopbarDice();
      refreshUI();
    },
    onToggleDaily: async () => {
      await lifecycle.toggleDailyEnabled();
      refreshUI();
    },
    onRerollDaily: async () => {
      await lifecycle.rerollDailyCue();
      refreshUI();
    },
    onToggleArc: async () => {
      await lifecycle.toggleArcPaused();
      refreshUI();
    },
    onRerollArc: async () => {
      await lifecycle.rerollCurrentArcNode();
      refreshUI();
    },
    onOpenArcReview: () => arcReviewModal?.open(),
    onOpenArcPanel: (anchor) => microPanel?.openLauncher(anchor || statusBadge?.getAnchorElement()),
    onSetDiceVisibility: async (mode) => {
      await lifecycle.setDiceVisibility(mode);
      refreshUI();
    },
    onStageDice: async (spec) => {
      await lifecycle.stageDiceRoll(spec);
      refreshUI();
    },
    onToggleSkip: () => {
      lifecycle.toggleSkipNextTurn();
      refreshUI();
    },
    onSetArcDailyMode: (mode) => {
      lifecycle.setArcDailyMode(mode);
      refreshUI();
    },
    onOpenWorkbench: (tab) => workbenchModal?.open(tab || 'overview'),
  });

  attachDomListeners();
  statusBadge.ensureMounted();
  refreshUI();
  renderAllMessageBadges({
    host,
    globalSettings: gs,
    chatState: getChatState(host),
    onRefresh: refreshUI,
  });

  const { eventSource, event_types } = ctx;
  if (eventSource && event_types) {
    const promptReadyHandler = (eventData) => {
      lifecycle.handleChatCompletionPromptReady(eventData);
    };
    if (typeof eventSource.makeLast === 'function' && event_types.CHAT_COMPLETION_PROMPT_READY) {
      eventSource.makeLast(event_types.CHAT_COMPLETION_PROMPT_READY, promptReadyHandler);
    } else if (event_types.CHAT_COMPLETION_PROMPT_READY) {
      eventSource.on(event_types.CHAT_COMPLETION_PROMPT_READY, promptReadyHandler);
    }

    if (event_types.MESSAGE_RECEIVED) {
      eventSource.on(event_types.MESSAGE_RECEIVED, async (msgId) => {
        const res = await lifecycle.commitReceivedMessage(msgId);
        liveInlineRoll = null;
        if (res?.committed && res.msgIndex >= 0) {
          renderBadgeForMessageId(res.msgIndex, {
            host,
            globalSettings: getGlobalSettings(host),
            chatState: getChatState(host),
            onRefresh: refreshUI,
          });
        }
        refreshUI();
        renderAllMessageBadges({
          host,
          globalSettings: getGlobalSettings(host),
          chatState: getChatState(host),
          onRefresh: refreshUI,
        });
      });
    }

    if (event_types.GENERATION_ENDED) {
      eventSource.on(event_types.GENERATION_ENDED, () => {
        lifecycle.clearLiveCue('ended');
      });
    }

    if (event_types.GENERATION_STOPPED) {
      eventSource.on(event_types.GENERATION_STOPPED, () => {
        lifecycle.clearLiveCue('stopped');
        refreshUI();
      });
    }

    if (event_types.CHAT_CHANGED) {
      eventSource.on(event_types.CHAT_CHANGED, () => {
        lifecycle.clearLiveCue('chat_changed');
        clearDecisionPoolCache();
        liveInlineRoll = null;
        closeMessageBadgePopover();
        microPanel?.close();
        arcReviewModal?.close();
        statusBadge?.ensureMounted();
        refreshUI();
        renderAllMessageBadges({
          host,
          globalSettings: getGlobalSettings(host),
          chatState: getChatState(host),
          onRefresh: refreshUI,
        });
        // 酒馆切换聊天后 DOM 可能晚一拍刷新，补一次同步确保最新楼层控制条正确迁移。
        setTimeout(() => {
          statusBadge?.ensureMounted();
          refreshUI();
          renderAllMessageBadges({
            host,
            globalSettings: getGlobalSettings(host),
            chatState: getChatState(host),
            onRefresh: refreshUI,
          });
        }, 80);
      });
    }

    if (event_types.MESSAGE_RENDERED) {
      eventSource.on(event_types.MESSAGE_RENDERED, (msgId) => {
        renderBadgeForMessageId(msgId, {
          host,
          globalSettings: getGlobalSettings(host),
          chatState: getChatState(host),
          onRefresh: refreshUI,
        });
        refreshUI();
        renderAllMessageBadges({
          host,
          globalSettings: getGlobalSettings(host),
          chatState: getChatState(host),
          onRefresh: refreshUI,
        });
      });
    }

    if (event_types.MESSAGE_SWIPED) {
      eventSource.on(event_types.MESSAGE_SWIPED, (msgId) => {
        renderBadgeForMessageId(msgId, {
          host,
          globalSettings: getGlobalSettings(host),
          chatState: getChatState(host),
          onRefresh: refreshUI,
        });
        refreshUI();
        renderAllMessageBadges({
          host,
          globalSettings: getGlobalSettings(host),
          chatState: getChatState(host),
          onRefresh: refreshUI,
        });
      });
    }

    if (event_types.MESSAGE_DELETED) {
      eventSource.on(event_types.MESSAGE_DELETED, () => {
        lifecycle.clearLiveCue('message_deleted');
        liveInlineRoll = null;
        closeMessageBadgePopover();
        refreshUI();
        renderAllMessageBadges({
          host,
          globalSettings: getGlobalSettings(host),
          chatState: getChatState(host),
          onRefresh: refreshUI,
        });
        setTimeout(() => {
          refreshUI();
          renderAllMessageBadges({
            host,
            globalSettings: getGlobalSettings(host),
            chatState: getChatState(host),
            onRefresh: refreshUI,
          });
        }, 80);
      });
    }

    if (event_types.APP_READY) {
      eventSource.on(event_types.APP_READY, () => {
        statusBadge?.ensureMounted();
        refreshUI();
        renderAllMessageBadges({
          host,
          globalSettings: getGlobalSettings(host),
          chatState: getChatState(host),
          onRefresh: refreshUI,
        });
      });
    }
  }

  saveGlobalSettings(host);
}

if (typeof window !== 'undefined') {
  const jq = window.jQuery || window.$;
  if (typeof jq === 'function') {
    jq(() => {
      initFateDirector().catch((err) => console.error('[FateDirector] Init error:', err));
    });
  } else if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      initFateDirector().catch((err) => console.error('[FateDirector] Init error:', err));
    });
  } else {
    initFateDirector().catch((err) => console.error('[FateDirector] Init error:', err));
  }
}
```

#### `src/constants.js`（151 行）

```js
export const EXT_KEY = 'fate_director';
export const PROMPT_TAG = 'fate_director_live_cue';

export const MAX_CUE_CHARS = 260;
export const MAX_CUE_WITH_DICE_CHARS = 320;
export const MAX_HISTORY_ITEMS = 30;
export const MAX_ACTIVE_SEEDS = 2;
export const MAX_SNAPSHOT_BYTES = 200;

export const ALLOWED_GENERATION_TYPES = new Set([undefined, '', 'normal', 'swipe', 'regenerate']);
export const BLOCKED_GENERATION_TYPES = new Set(['quiet', 'continue', 'impersonate']);

export const FORBIDDEN_CONTROL_TAGS = [
  '【当前状态信息】',
  '<<<|catgodml|',
  '<summary>',
  '</summary>',
  '<comment>',
  '</comment>',
  '<options>',
  '</options>',
  '<details>',
  '</details>',
  '</think>',
  '<think>',
];

export const MODULE_ORDER = [
  { id: 'life_friction', num: '①', name: '物理微摩擦与环境落地', short: '微摩擦', icon: '☕', color: '#6b9b8e', safeRandom: true },
  { id: 'human_quirk', num: '②', name: '活人毛边与反差破功', short: '活人感', icon: '🎭', color: '#7aa874', safeRandom: true },
  { id: 'romance_sweet', num: '③', name: '慢热暧昧与纯爱拉扯', short: '慢暧昧', icon: '💕', color: '#d97a96', safeRandom: true, context_req: ['affinity_mid'] },
  { id: 'ensemble_banter', num: '④', name: '群像化学与多边互动', short: '群像', icon: '🥂', color: '#6b96c4', safeRandom: true, context_req: ['multi_npc'] },
  { id: 'world_alive', num: '⑤', name: '外部世界与生态呼吸', short: '生态', icon: '🍃', color: '#5fa897', safeRandom: true },
  { id: 'mystery_hook', num: '⑥', name: '探索好奇与轻度悬念', short: '轻悬念', icon: '🔍', color: '#7e78b8', safeRandom: false },
  { id: 'dilemma_bargain', num: '⑦', name: '心理博弈与趣味两难', short: '微两难', icon: '⚖️', color: '#8f74ab', safeRandom: false },
  { id: 'slice_vibe', num: '⑧', name: '留白治愈与空气滤镜', short: '空气感', icon: '🫧', color: '#76b5c5', safeRandom: true },
  { id: 'edge_tease', num: '⑨', name: '极致擦边与临界寸止', short: '擦边', icon: '🔥', color: '#d9843b', safeRandom: false, tier: 'edge_tease' },
  { id: 'nsfw_play', num: '⑩', name: '亲密实战与感官潮汐', short: '色色', icon: '💋', color: '#b54865', safeRandom: false, tier: 'nsfw_play' },
  { id: 'bond_depth', num: '⑪', name: '羁绊深潜与灵魂剖白', short: '走心', icon: '🕯️', color: '#6c85ad', safeRandom: false },
  { id: 'comedy_chaos', num: '⑫', name: '荒诞喜剧与脱线整活', short: '喜剧', icon: '🎪', color: '#d4a24c', safeRandom: true },
  { id: 'caretaking_vuln', num: '⑬', name: '照料依赖与脆弱卸防', short: '照料', icon: '🩹', color: '#d18888', safeRandom: true },
  { id: 'jealousy_arena', num: '⑭', name: '暗流修罗场与体面较劲', short: '修罗场', icon: '🦊', color: '#c46a87', safeRandom: false, context_req: ['multi_npc'] },
];

export const DEFAULT_SAFE_RANDOM_POOL = MODULE_ORDER.filter((m) => m.safeRandom).map((m) => m.id);

export const THEMES = [
  { id: 'native', name: '原生融合', desc: '100% 继承 SillyTavern 当前主题配色' },
  { id: 'modern', name: '现代极简', desc: '1px 细描边、8px 圆角、利落层级' },
  { id: 'j-modern', name: '日系现代', desc: '柔和胶囊、低饱和莫兰迪淡彩与轻盈投影' },
  { id: 'washi', name: '日系和纸', desc: '宣纸/深墨靛底色、纤细虚线与朱印微徽章' },
];

export const L2_POSITIONS = [
  { id: 'header', name: '消息顶栏（默认）' },
  { id: 'dot', name: '微尘圆点' },
  { id: 'footer', name: '消息底栏' },
  { id: 'silent', name: '完全静默' },
];

export function createDefaultBlocks() {
  const blocks = {};
  for (const m of MODULE_ORDER) {
    blocks[m.id] = 'off';
  }
  blocks.life_friction = 'x1';
  blocks.human_quirk = 'x1';
  blocks.world_alive = 'x1';
  blocks.slice_vibe = 'x1';
  return blocks;
}

export function createDefaultGlobalSettings() {
  return {
    version: 2,
    enabled: true,
    injectionMode: 'user_tail',
    directiveStrength: 'standard',
    theme: 'native',
    l2Position: 'header',
    r18Lock: true,
    lockEdgeTease: false,
    swipeLock: true,
    groupFirstOnly: true,
    triggerRate: 70,
    cooldownOnHighLevel: true,
    pityThreshold: 2,
    highHeatAutoRevert: true,
    highHeatRevertTurns: 6,
    ammoWeights: { card: 65, slot: 20, furnace: 15 },
    safeRandomPool: [...DEFAULT_SAFE_RANDOM_POOL],
    arcEnabled: true,
    arcSingleTurnFreq: 35,
    arcFlavor: 'balanced',
    arcContextTurns: 20,
    arcSpiceMix: 'light',
    arcManualAdvance: false,
    arcFogOfWar: true,
    arcOpenReviewAfterCreate: false,
    diceDoubleAnomaly: true,
    hotkeysEnabled: true,
    firstHintDismissed: false,
    favoritePresets: [],
    architect: {
      maxTokens: 0,
      maxTokensMigrated: true,
    },
    writerApi: {
      mode: 'auto',
      endpoint: '',
      apiKey: '',
      model: '',
      profileId: '',
      customHeaders: '',
      corsProxy: 'auto',
      timeoutMs: 90000,
      timeoutMigratedV2: true,
      timeoutMigratedV3: true,
    },
    blockedCardsGlobal: [],
    customCards: [],
    customDials: {},
  };
}

export function createDefaultChatState() {
  return {
    version: 2,
    blocks: createDefaultBlocks(),
    activePresetId: 'daily',
    previousCalmBlocks: createDefaultBlocks(),
    previousCalmPresetId: 'daily',
    highHeatTurnsLeft: 0,
    snoozeTurns: 0,
    blindMode: false,
    dialOverride: 'auto',
    shuffleBags: {},
    cooldownTurns: 0,
    emptyStreak: 0,
    activeSeeds: [],
    activeArc: null,
    likedCards: {},
    blockedCardsChat: [],
    history: [],
    stagedCue: null,
    skipNextTurn: false,
    lastTurnReport: null,
    lastTurnLock: null,
    lastGroupUserHash: '',
  };
}
```

#### `src/storage.js`（428 行）

```js
import {
  EXT_KEY,
  MAX_HISTORY_ITEMS,
  MAX_SNAPSHOT_BYTES,
  createDefaultGlobalSettings,
  createDefaultChatState,
  createDefaultBlocks,
} from './constants.js';

function ensureDefaultsInPlace(target, defaults) {
  for (const key of Object.keys(defaults)) {
    const defVal = defaults[key];
    const curVal = target[key];
    if (curVal === undefined || curVal === null) {
      target[key] = Array.isArray(defVal)
        ? [...defVal]
        : defVal && typeof defVal === 'object'
          ? { ...defVal }
          : defVal;
    } else if (
      defVal &&
      typeof defVal === 'object' &&
      !Array.isArray(defVal) &&
      typeof curVal === 'object' &&
      !Array.isArray(curVal)
    ) {
      ensureDefaultsInPlace(curVal, defVal);
    }
  }
  return target;
}

export function getGlobalSettings(host) {
  const store = host?.extensionSettings;
  const defaults = createDefaultGlobalSettings();
  defaults.dice = { visibilityMode: 'visible', followFlavor: true, defaultScaleId: '' };
  defaults.customDiceScales = {};
  defaults.showInputTopbar = true;
  defaults.dailySelectorMode = 'random';
  defaults.rerollOnSwipe = false;
  defaults.arcEngineMode = 'dual_core';
  defaults.decision = {
    enabled: false,
    protocol: 'auto',
    baseUrl: '',
    apiKey: '',
    model: '',
    batchSize: 50,
    concurrency: 2,
    minIntervalMs: 0,
    timeoutMs: 4500,
    arcTimeoutMs: 12000,
    highHeatPolicy: 'fallback_local',
    temperature: 0.85,
    smartSilence: true,
    detectedProtocol: null,
  };
  if (!store) return defaults;
  if (!store[EXT_KEY] || typeof store[EXT_KEY] !== 'object') {
    store[EXT_KEY] = defaults;
  } else {
    const existing = store[EXT_KEY];
    const alreadyMigratedV2 = Boolean(existing?.writerApi?.timeoutMigratedV2);
    const alreadyMigratedV3 = Boolean(existing?.writerApi?.timeoutMigratedV3);
    const alreadyMigratedMaxTokens = Boolean(existing?.architect?.maxTokensMigrated);

    ensureDefaultsInPlace(existing, defaults);

    const api = existing.writerApi;
    if (api && !alreadyMigratedV2) {
      if (Number(api.timeoutMs) !== 0 && (!api.timeoutMs || Number(api.timeoutMs) <= 20000)) {
        api.timeoutMs = 90000;
      }
      api.timeoutMigratedV2 = true;
    }
    // V3：旧版单阶段超时 <= 45s（含 45000）统一放宽到 90s；0 表示不限时，保持不动。
    if (api && !alreadyMigratedV3) {
      const timeout = Number(api.timeoutMs);
      const isUnlimited = api.timeoutMs !== null && api.timeoutMs !== undefined && api.timeoutMs !== '' && timeout === 0;
      if (!isUnlimited && (!Number.isFinite(timeout) || timeout <= 45000)) {
        api.timeoutMs = 90000;
      }
      api.timeoutMigratedV3 = true;
    }

    if (!existing.architect || typeof existing.architect !== 'object') {
      existing.architect = { maxTokens: 0, maxTokensMigrated: true };
    }
    // 旧默认输出上限（1600 / 1800 / 4096）迁移为 0（不限制）。
    if (!alreadyMigratedMaxTokens) {
      const oldMax = Number(existing.architect.maxTokens);
      if (!Number.isFinite(oldMax) || [1600, 1800, 4096].includes(oldMax)) {
        existing.architect.maxTokens = 0;
      }
      existing.architect.maxTokensMigrated = true;
    }

    if (!existing.dice || typeof existing.dice !== 'object') existing.dice = { ...defaults.dice };
    if (existing.dice.visibilityMode !== 'stealth') existing.dice.visibilityMode = 'visible';
    if (existing.dice.followFlavor === undefined) existing.dice.followFlavor = true;
    existing.dice.defaultScaleId = String(existing.dice.defaultScaleId || '');
    if (!existing.customDiceScales || typeof existing.customDiceScales !== 'object' || Array.isArray(existing.customDiceScales)) {
      existing.customDiceScales = {};
    }
    if (typeof existing.showInputTopbar !== 'boolean') existing.showInputTopbar = true;
    if (!['random', 'decision'].includes(existing.dailySelectorMode)) existing.dailySelectorMode = 'random';
    existing.rerollOnSwipe = existing.rerollOnSwipe === true;
    if (!['dual_core', 'decision_fast', 'llm_only', 'mechanical'].includes(existing.arcEngineMode)) {
      existing.arcEngineMode = 'dual_core';
    }
    if (!existing.decision || typeof existing.decision !== 'object' || Array.isArray(existing.decision)) {
      existing.decision = { ...defaults.decision };
    } else {
      for (const [key, def] of Object.entries(defaults.decision)) {
        if (existing.decision[key] === undefined) existing.decision[key] = def;
      }
      if (!['auto', 'state', 'input', 'rerank'].includes(existing.decision.protocol)) existing.decision.protocol = 'auto';
      if (existing.decision.detectedProtocol && !['state', 'input', 'rerank'].includes(existing.decision.detectedProtocol)) {
        existing.decision.detectedProtocol = null;
      }
    }
  }
  return store[EXT_KEY];
}

export function getChatState(host) {
  const meta = host?.chatMetadata;
  const defaults = createDefaultChatState();
  defaults.stagedRoll = null;
  defaults.diceAutoEveryTurn = false;
  defaults.dailyEnabled = true;
  defaults.arcDailyMode = 'coexist_full';
  if (!meta) return defaults;
  if (!meta[EXT_KEY] || typeof meta[EXT_KEY] !== 'object') {
    meta[EXT_KEY] = defaults;
  } else {
    ensureDefaultsInPlace(meta[EXT_KEY], defaults);
    if (!meta[EXT_KEY].blocks || typeof meta[EXT_KEY].blocks !== 'object') {
      meta[EXT_KEY].blocks = createDefaultBlocks();
    }
    if (!Object.prototype.hasOwnProperty.call(meta[EXT_KEY], 'stagedRoll')) meta[EXT_KEY].stagedRoll = null;
    meta[EXT_KEY].diceAutoEveryTurn = meta[EXT_KEY].diceAutoEveryTurn === true;
    meta[EXT_KEY].dailyEnabled = meta[EXT_KEY].dailyEnabled !== false;
    if (!['coexist_full', 'coexist_l1', 'arc_only'].includes(meta[EXT_KEY].arcDailyMode)) {
      meta[EXT_KEY].arcDailyMode = 'coexist_full';
    }
    if (meta[EXT_KEY].stagedRoll && typeof meta[EXT_KEY].stagedRoll === 'object') {
      const staged = meta[EXT_KEY].stagedRoll;
      if (staged.visibility !== 'stealth') staged.visibility = 'visible';
    } else {
      meta[EXT_KEY].stagedRoll = null;
    }
    normalizeActiveArc(meta[EXT_KEY]);
  }
  return meta[EXT_KEY];
}

const normalizedArcObjects = new WeakSet();

function normalizeActiveArc(chatState) {
  const arc = chatState?.activeArc;
  if (!arc || typeof arc !== 'object') {
    if (chatState) chatState.activeArc = null;
    return;
  }
  if (normalizedArcObjects.has(arc)) return;
  normalizedArcObjects.add(arc);
  // 旧版纯向量微表情故事链（pickedVectors）与宏观局势模型不兼容，安全丢弃旧链。
  const firstNode = Array.isArray(arc.nodes) ? arc.nodes[0] : null;
  if (!firstNode || !Array.isArray(firstNode.eventVectors)) {
    chatState.activeArc = null;
    return;
  }
  arc.realHooks = Array.isArray(arc.realHooks) ? arc.realHooks : [];
  arc.plannedTurns = Math.max(0, Number(arc.plannedTurns ?? arc.totalTurns) || 0);
  arc.totalTurns = arc.plannedTurns;
  arc.totalTurnsSpent = Math.max(0, Number(arc.totalTurnsSpent) || 0);
  arc.actIndex = Math.max(1, Number(arc.actIndex) || 1);
  arc.actHistory = Array.isArray(arc.actHistory) ? arc.actHistory.filter((x) => typeof x === 'string').slice(-6) : [];
  arc.usedEventIds = Array.isArray(arc.usedEventIds) ? arc.usedEventIds : [];
  arc.actTitle = String(arc.actTitle || '');
  arc.actPremise = String(arc.actPremise || '');
  arc.alreadyHappened = String(arc.alreadyHappened || '');
  arc.nodes = arc.nodes.map((node, idx) => ({
    ...node,
    index: idx + 1,
    status: node.status === 'done' ? 'done' : 'ready',
    turnsSpent: Math.max(0, Number(node.turnsSpent) || 0),
    suggestedTurns: String(node.suggestedTurns || '1-2'),
    eventVectors: Array.isArray(node.eventVectors) ? node.eventVectors : [],
    situationGoal: String(node.situationGoal || ''),
    exitCriteria: String(node.exitCriteria || ''),
    lastJudge: node.lastJudge || null,
  }));
  arc.totalStages = arc.nodes.length;
  arc.isFinalAct = Boolean(arc.isFinalAct) || (arc.plannedTurns > 0 && arc.plannedTurns - arc.totalTurnsSpent <= 8);
  arc.pacingMode = ['ai_judge', 'fixed_turns', 'manual', 'decision_judge'].includes(arc.pacingMode) ? arc.pacingMode : 'fixed_turns';
  arc.bgStatus = 'idle';
  arc.bgStatusText = '';
  arc.paused = arc.paused === true;
  arc.isFadingOut = Boolean(arc.isFadingOut);
  arc.debug = arc.debug && typeof arc.debug === 'object'
    ? arc.debug
    : { lastRawPreview: '', lastError: '' };
}

export function saveGlobalSettings(host) {
  try {
    host?.saveSettingsDebounced?.();
  } catch (err) {
    console.warn('[FateDirector] saveSettingsDebounced failed:', err);
  }
}

export function saveChatState(host) {
  try {
    if (typeof host?.saveMetadata === 'function') {
      return host.saveMetadata();
    }
    if (typeof host?.saveMetadataDebounced === 'function') {
      return host.saveMetadataDebounced();
    }
  } catch (err) {
    console.warn('[FateDirector] saveMetadata failed:', err);
  }
  return undefined;
}

export function estimateGlobalSizeBytes(globalSettings) {
  const json = JSON.stringify(globalSettings || {});
  return new TextEncoder().encode(json).length;
}

export function appendHistory(chatState, entry) {
  if (!Array.isArray(chatState.history)) {
    chatState.history = [];
  }
  chatState.history.push(entry);
  while (chatState.history.length > MAX_HISTORY_ITEMS) {
    chatState.history.shift();
  }
}

export function buildCompactSnapshot(raw) {
  const dice = raw.dice && typeof raw.dice === 'object'
    ? {
      roll: typeof raw.dice.roll === 'number' ? raw.dice.roll : null,
      tier: String(raw.dice.tierLabel || '').slice(0, 20),
      tierShort: String(raw.dice.tierShort || '').slice(0, 8),
      color: String(raw.dice.tierColor || '').slice(0, 20),
      visibility: raw.dice.visibility === 'stealth' ? 'stealth' : 'visible',
      directive: String(raw.dice.directive || '').slice(0, 90),
      anomaly: String(raw.dice.anomalyText || '').slice(0, 24),
    }
    : null;

  const compact = {
    v: 1,
    mode: raw.mode || 'single',
    cardId: raw.cardId || '',
    deck: raw.deck || '',
    title: String(raw.title || '').slice(0, 28),
    focus: String(raw.focus || '').slice(0, 16),
    roll: typeof raw.roll === 'number' ? raw.roll : null,
    tier: raw.tier || '',
    tierShort: String(raw.tierShort || '').slice(0, 8),
    diceVisibility: raw.diceVisibility || '',
    anomaly: String(raw.anomaly || '').slice(0, 18),
    arcStep: raw.arcStep || '',
    brief: String(raw.brief || '').slice(0, 44),
    dice,
  };

  for (const k of Object.keys(compact)) {
    if (compact[k] === null || compact[k] === '') {
      delete compact[k];
    }
  }

  let encoded = JSON.stringify(compact);
  if (new TextEncoder().encode(encoded).length >= MAX_SNAPSHOT_BYTES) {
    if (compact.brief) compact.brief = compact.brief.slice(0, 18);
    if (compact.title) compact.title = compact.title.slice(0, 16);
    if (compact.dice?.directive) compact.dice.directive = compact.dice.directive.slice(0, 50);
    encoded = JSON.stringify(compact);
    if (new TextEncoder().encode(encoded).length >= MAX_SNAPSHOT_BYTES) {
      delete compact.brief;
      delete compact.anomaly;
      if (compact.dice) {
        delete compact.dice.anomaly;
        if (compact.dice.directive) compact.dice.directive = compact.dice.directive.slice(0, 36);
      }
    }
  }
  return compact;
}

export function writeFloorSnapshot(msg, snapshot) {
  if (!msg || typeof msg !== 'object') return null;
  if (!msg.extra || typeof msg.extra !== 'object') {
    msg.extra = {};
  }
  const compact = buildCompactSnapshot(snapshot);
  msg.extra[EXT_KEY] = compact;
  if (snapshot?.dice && typeof snapshot.dice === 'object') {
    msg.extra[EXT_KEY].diceFull = { ...snapshot.dice };
  }
  return compact;
}

export function readFloorSnapshot(msg) {
  return msg?.extra?.[EXT_KEY] || null;
}

export function exportEngineConfig(globalSettings) {
  const { customCards, customDials, ...engineOnly } = globalSettings;
  // 决策模型 API Key 仅保存在本地，导出时永远剥离。
  if (engineOnly.decision && typeof engineOnly.decision === 'object') {
    engineOnly.decision = { ...engineOnly.decision, apiKey: '' };
  }
  return {
    schema: 'fate-director-config-v1',
    exportedAt: new Date().toISOString(),
    config: engineOnly,
  };
}

export function exportCustomPack(globalSettings) {
  return {
    schema: 'fate-director-pack-v1',
    exportedAt: new Date().toISOString(),
    customCards: globalSettings.customCards || [],
    customDials: globalSettings.customDials || {},
  };
}

function validateJsonWithLine(rawText) {
  try {
    return { ok: true, data: JSON.parse(rawText) };
  } catch (err) {
    const posMatch = String(err.message).match(/position\s+(\d+)/i);
    let line = 1;
    if (posMatch) {
      const pos = Number(posMatch[1]);
      line = rawText.slice(0, pos).split('\n').length;
    }
    return { ok: false, error: err.message, line };
  }
}

export function validateAndImportConfig(rawText, globalSettings) {
  const parsed = validateJsonWithLine(rawText);
  if (!parsed.ok) return parsed;
  const payload = parsed.data;
  if (!payload || payload.schema !== 'fate-director-config-v1' || typeof payload.config !== 'object') {
    return { ok: false, error: 'Schema 不匹配：需要 fate-director-config-v1 且包含 config 对象', line: 1 };
  }
  const c = payload.config;
  const errors = [];
  if (c.triggerRate !== undefined && (typeof c.triggerRate !== 'number' || c.triggerRate < 0 || c.triggerRate > 100)) {
    errors.push('config.triggerRate 必须为 0–100 之间的数字');
  }
  if (c.theme !== undefined && !['native', 'modern', 'j-modern', 'washi'].includes(c.theme)) {
    errors.push('config.theme 必须为 native / modern / j-modern / washi');
  }
  if (c.l2Position !== undefined && !['header', 'dot', 'footer', 'silent'].includes(c.l2Position)) {
    errors.push('config.l2Position 必须为 header / dot / footer / silent');
  }
  if (c.blockedCardsGlobal !== undefined && !Array.isArray(c.blockedCardsGlobal)) {
    errors.push('config.blockedCardsGlobal 必须为数组');
  }
  if (errors.length > 0) {
    return { ok: false, error: errors.join('；'), line: 1 };
  }

  const preservedCards = globalSettings.customCards || [];
  const preservedDials = globalSettings.customDials || {};
  const defaults = createDefaultGlobalSettings();
  const next = ensureDefaultsInPlace(JSON.parse(JSON.stringify(c)), defaults);
  next.customCards = preservedCards;
  next.customDials = preservedDials;
  next.showInputTopbar = typeof c.showInputTopbar === 'boolean'
    ? c.showInputTopbar
    : globalSettings?.showInputTopbar !== false;
  next.decision = next.decision || {};
  next.decision.apiKey = globalSettings?.decision?.apiKey || '';
  next.decision.detectedProtocol = globalSettings?.decision?.detectedProtocol || null;
  return { ok: true, merged: next };
}

export function validateAndImportPack(rawText, globalSettings) {
  const parsed = validateJsonWithLine(rawText);
  if (!parsed.ok) return parsed;
  const payload = parsed.data;
  if (!payload || payload.schema !== 'fate-director-pack-v1') {
    return { ok: false, error: 'Schema 不匹配：需要 fate-director-pack-v1', line: 1 };
  }
  if (payload.customCards !== undefined && !Array.isArray(payload.customCards)) {
    return { ok: false, error: 'customCards 必须为数组', line: 1 };
  }
  const validatedCards = [];
  for (let i = 0; i < (payload.customCards || []).length; i++) {
    const card = payload.customCards[i];
    if (!card || typeof card.id !== 'string' || typeof card.moduleId !== 'string' || typeof card.text !== 'string') {
      return { ok: false, error: `customCards[${i}] 缺少必填字段 id / moduleId / text`, line: 1 };
    }
    validatedCards.push({
      id: card.id,
      moduleId: card.moduleId,
      level: ['L1', 'L2', 'L3'].includes(card.level) ? card.level : 'L1',
      mood: card.mood || '轻松',
      subtags: Array.isArray(card.subtags) ? card.subtags : [],
      title: card.title || '自定义指令',
      text: card.text,
      ...(card.minTurn ? { minTurn: Number(card.minTurn) } : {}),
      ...(Array.isArray(card.context_req) ? { context_req: card.context_req } : {}),
      isCustom: true,
    });
  }
  if (payload.customDials !== undefined && (typeof payload.customDials !== 'object' || Array.isArray(payload.customDials))) {
    return { ok: false, error: 'customDials 必须为对象', line: 1 };
  }
  return {
    ok: true,
    customCards: validatedCards,
    customDials: payload.customDials || globalSettings.customDials || {},
  };
}
```

#### `src/dataLoader.js`（80 行）

```js
let cachedBaseData = null;

async function defaultFetchJson(filename) {
  const url = new URL(`../data/${filename}`, import.meta.url);
  if (url.protocol === 'file:' && typeof process !== 'undefined' && process.versions?.node) {
    const { readFile } = await import('node:fs/promises');
    const text = await readFile(url, 'utf8');
    return JSON.parse(text);
  }
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`Failed to load ${filename}: HTTP ${resp.status}`);
  }
  return resp.json();
}

export async function loadBaseData(customReader = defaultFetchJson) {
  if (cachedBaseData) return cachedBaseData;

  const [singleTurnPool, furnaceAndSlots, diceAndPresets, storyArcVectors, storyArcSkeletons] =
    await Promise.all([
      customReader('single_turn_pool.json'),
      customReader('furnace_and_slots.json'),
      customReader('dice_and_presets.json'),
      customReader('story_arc_vectors.json'),
      customReader('story_arc_skeletons.json'),
    ]);

  cachedBaseData = Object.freeze({
    singleTurnPool,
    furnaceAndSlots,
    diceAndPresets,
    storyArcVectors,
    storyArcSkeletons,
  });
  return cachedBaseData;
}

export function clearDataCache() {
  cachedBaseData = null;
}

export function getMergedRuntimeData(baseData, globalSettings) {
  const customCards = Array.isArray(globalSettings?.customCards) ? globalSettings.customCards : [];
  const customDials = globalSettings?.customDials || {};

  const modules = baseData.singleTurnPool.modules.map((mod) => {
    const extras = customCards.filter((c) => c.moduleId === mod.id);
    if (extras.length === 0) return mod;
    const overrideMap = new Map(extras.map((e) => [e.id, e]));
    const mergedCards = mod.cards.map((c) => (overrideMap.has(c.id) ? { ...c, ...overrideMap.get(c.id) } : c));
    for (const extra of extras) {
      if (!mod.cards.some((c) => c.id === extra.id)) {
        mergedCards.push(extra);
      }
    }
    return { ...mod, cards: mergedCards };
  });

  const dials = { ...baseData.diceAndPresets.dials };
  for (const [dialId, override] of Object.entries(customDials)) {
    if (dials[dialId] && override && Array.isArray(override.tiers)) {
      dials[dialId] = { ...dials[dialId], ...override };
    }
  }

  return {
    singleTurnPool: {
      ...baseData.singleTurnPool,
      modules,
    },
    furnaceAndSlots: baseData.furnaceAndSlots,
    diceAndPresets: {
      ...baseData.diceAndPresets,
      dials,
    },
    storyArcVectors: baseData.storyArcVectors,
    storyArcSkeletons: baseData.storyArcSkeletons,
  };
}
```

#### `src/contextProbe.js`（101 行）

```js
export function probeContext(host, chatSnapshot) {
  const result = {
    turnCount: 0,
    isGroup: false,
    npcCount: null,
    affinityTier: null,
    lastUserIndex: -1,
    lastUserText: '',
    lastUserHash: '',
  };

  try {
    const chat = Array.isArray(chatSnapshot) ? chatSnapshot : Array.isArray(host?.chat) ? host.chat : [];
    let userCount = 0;
    for (let i = 0; i < chat.length; i++) {
      const m = chat[i];
      if (!m || m.is_system) continue;
      if (m.is_user) {
        userCount++;
        result.lastUserIndex = i;
        result.lastUserText = String(m.mes || '');
      }
    }
    result.turnCount = Math.max(userCount, Math.floor(chat.length / 2));
    result.lastUserHash = simpleHash(`${result.lastUserIndex}:${result.lastUserText}`);

    if (host?.groupId) {
      result.isGroup = true;
      const groups = Array.isArray(host?.groups) ? host.groups : [];
      const grp = groups.find((g) => g.id === host.groupId);
      if (grp && Array.isArray(grp.members)) {
        result.npcCount = grp.members.length;
      }
    }

    const extPrompts = host?.extensionPrompts;
    if (extPrompts && typeof extPrompts === 'object') {
      let combined = '';
      for (const val of Object.values(extPrompts)) {
        if (typeof val === 'string') combined += '\n' + val;
        else if (val && typeof val.value === 'string') combined += '\n' + val.value;
      }
      if (combined.includes('【当前状态信息】') || combined.includes('在场角色')) {
        const presentMatch = combined.match(/在场(?:角色|人物|NPC)[：:]\s*([^\n]+)/);
        if (presentMatch) {
          const names = presentMatch[1]
            .split(/[、,，/]+/)
            .map((s) => s.trim())
            .filter(Boolean);
          if (names.length > 0) result.npcCount = names.length;
        }
        const affMatch = combined.match(/好感(?:度)?[：:]\s*(\d+)/);
        if (affMatch) {
          const aff = Number(affMatch[1]);
          result.affinityTier = aff >= 40 ? 'mid_plus' : 'low';
        }
      }
    }
  } catch {
    // Strictly Fail-Open
  }

  return result;
}

export function checkItemEligibility(item, probe, globalSettings) {
  if (!item) return false;

  if (typeof item.minTurn === 'number' && probe.turnCount < item.minTurn) {
    return false;
  }

  if (item.tier === 'nsfw_play' && globalSettings?.r18Lock !== false) {
    return false;
  }
  if (item.tier === 'edge_tease' && globalSettings?.lockEdgeTease === true) {
    return false;
  }

  if (Array.isArray(item.context_req)) {
    for (const req of item.context_req) {
      if (req === 'multi_npc' && probe.npcCount !== null && probe.npcCount < 2) {
        return false;
      }
      if (req === 'affinity_mid' && probe.affinityTier === 'low') {
        return false;
      }
    }
  }

  return true;
}

export function simpleHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}
```

#### `src/inlineRollParser.js`（60 行）

```js
const TAG_BODY = String.raw`([\[【])\s*[rR](?:([+-])(?!\d))?(?:([+-]\d+))?(?:\s*[:：]\s*([^\]】]+?))?\s*([\]】])`;
const START_REGEX = new RegExp(`^\\s*${TAG_BODY}`);
const END_REGEX = new RegExp(`${TAG_BODY}\\s*$`);

function buildSpec(match) {
  const openBracket = match[1];
  const closeBracket = match[5];
  if (!openBracket || !closeBracket) return null;

  const advFlag = match[2] || '';
  let modifier = match[3] ? Number(match[3]) : 0;
  let intent = (match[4] || '').trim();

  if (!match[3] && intent) {
    const trailMod = intent.match(/^(.*?)\s*([+-]\d+)$/);
    if (trailMod) {
      intent = trailMod[1].trim();
      modifier = Number(trailMod[2]);
    }
  }

  let mode = 'normal';
  if (advFlag === '+') mode = 'adv';
  else if (advFlag === '-') mode = 'dis';

  return {
    raw: match[0].trim(),
    mode,
    modifier: Number.isFinite(modifier) ? modifier : 0,
    intent,
  };
}

export function stripInlineRoll(text) {
  const input = String(text ?? '');
  if (!input.trim()) {
    return { cleanText: input, rollSpec: null };
  }

  const endMatch = input.match(END_REGEX);
  if (endMatch) {
    const rollSpec = buildSpec(endMatch);
    const cleanText = input.slice(0, endMatch.index).trimEnd();
    return { cleanText, rollSpec };
  }

  const startMatch = input.match(START_REGEX);
  if (startMatch) {
    const rollSpec = buildSpec(startMatch);
    const cleanText = input.slice(startMatch[0].length).trimStart();
    return { cleanText, rollSpec };
  }

  return { cleanText: input, rollSpec: null };
}

export function detectInlineRoll(text) {
  const { rollSpec } = stripInlineRoll(text);
  return rollSpec;
}
```

#### `src/diceEngine.js`（341 行）

```js
function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

function d100(rng = Math.random) {
  return Math.floor(rng() * 100) + 1;
}

export const DICE_TIER_COLORS = ['#d18888', '#d9843b', '#9aa0a6', '#76b5c5', '#7aa874', '#9a8fc4', '#d4a24c'];

const DEFAULT_TIERS = [
  { min: 1, max: 10, tier: 'catastrophe', label: '大惨案', cue: '局势骤然恶化，出现难以挽回的坏结果。' },
  { min: 11, max: 30, tier: 'setback', label: '微妙波折', cue: '结果不顺，出现明显的阻力或代价。' },
  { min: 31, max: 55, tier: 'mixed', label: '平稳有微澜', cue: '结果大致顺利，唯独在细枝末节处留下一丝耐人寻味的小插曲。' },
  { min: 56, max: 80, tier: 'smooth', label: '顺遂小确幸', cue: '行动顺利推进，并带来一点意料之外的温柔或便利。' },
  { min: 81, max: 100, tier: 'miracle', label: '神来之笔', cue: '结果远超预期，出现戏剧性的转机或惊喜。' },
];

export function resolveActiveDialId(chatState, diceAndPresets) {
  if (chatState?.dialOverride && chatState.dialOverride !== 'auto' && diceAndPresets?.dials?.[chatState.dialOverride]) {
    return chatState.dialOverride;
  }
  const blocks = chatState?.blocks || {};
  if (blocks.nsfw_play && blocks.nsfw_play !== 'off' && blocks.nsfw_play !== 'blocked') {
    return 'nsfw_play';
  }
  if (blocks.edge_tease && blocks.edge_tease !== 'off' && blocks.edge_tease !== 'blocked') {
    return 'edge_tease';
  }
  const preset = diceAndPresets?.presets?.find((p) => p.id === chatState?.activePresetId);
  if (preset?.dial && diceAndPresets?.dials?.[preset.dial]) {
    return preset.dial;
  }
  if ((blocks.mystery_hook && blocks.mystery_hook !== 'off') || (blocks.dilemma_bargain && blocks.dilemma_bargain !== 'off') || (blocks.bond_depth && blocks.bond_depth !== 'off')) {
    return 'drama';
  }
  if (blocks.romance_sweet && blocks.romance_sweet !== 'off' && blocks.romance_sweet !== 'blocked') {
    return 'romance';
  }
  return 'daily';
}

export function resolveFurnaceTrackForDial(dialId) {
  if (dialId === 'edge_tease' || dialId === 'nsfw_play') return 'intimate';
  if (dialId === 'romance' || dialId === 'drama') return 'dramatic';
  return 'general';
}

export function getDiceSettings(globalSettings) {
  const dice = globalSettings?.dice || {};
  return {
    visibilityMode: dice.visibilityMode === 'stealth' ? 'stealth' : 'visible',
    followFlavor: dice.followFlavor !== false,
    defaultScaleId: String(dice.defaultScaleId || ''),
  };
}

export function getCustomDiceScales(globalSettings) {
  const raw = globalSettings?.customDiceScales;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [id, scale] of Object.entries(raw)) {
    if (scale && typeof scale === 'object' && Array.isArray(scale.tiers) && scale.tiers.length >= 2) {
      out[id] = { ...scale, id, isCustom: true };
    }
  }
  return out;
}

export function listDiceScales(globalSettings, runtimeData) {
  const builtIn = runtimeData?.diceAndPresets?.dials || {};
  const custom = getCustomDiceScales(globalSettings);
  const merged = {};
  for (const [id, scale] of Object.entries(builtIn)) {
    merged[id] = { ...scale, id, ...(custom[id] ? { ...custom[id], isCustom: true } : {}) };
  }
  for (const [id, scale] of Object.entries(custom)) {
    if (!merged[id]) merged[id] = scale;
  }
  return Object.values(merged);
}

export function resolveDiceScaleId(chatState, runtimeData, globalSettings, overrideScaleId = null) {
  const scales = listDiceScales(globalSettings, runtimeData);
  const byId = Object.fromEntries(scales.map((scale) => [scale.id, scale]));
  if (overrideScaleId && byId[overrideScaleId]) return overrideScaleId;
  const settings = getDiceSettings(globalSettings);
  if (settings.followFlavor) {
    return resolveActiveDialId(chatState, { dials: byId, presets: runtimeData?.diceAndPresets?.presets || [] });
  }
  if (settings.defaultScaleId && byId[settings.defaultScaleId]) return settings.defaultScaleId;
  return resolveActiveDialId(chatState, { dials: byId, presets: runtimeData?.diceAndPresets?.presets || [] });
}

export function resolveDiceScale(chatState, runtimeData, globalSettings, overrideScaleId = null) {
  const scaleId = resolveDiceScaleId(chatState, runtimeData, globalSettings, overrideScaleId);
  const scales = listDiceScales(globalSettings, runtimeData);
  const scale = scales.find((item) => item.id === scaleId) || scales[0] || {
    id: 'daily', name: '轻日常', icon: '🍵', tiers: DEFAULT_TIERS,
  };
  return { scale, scaleId: scale.id || scaleId || 'daily' };
}

export function shortTierLabel(label) {
  const text = String(label || '').replace(/[\s（）()【】\[\]·、,，。:：]/g, '');
  return text.slice(0, 2) || '判定';
}

function normalizeTiers(scale) {
  return (scale?.tiers || [])
    .filter((tier) => tier && Number.isFinite(Number(tier.min)) && Number.isFinite(Number(tier.max)))
    .map((tier) => ({ ...tier, min: clamp(Number(tier.min), 1, 100), max: clamp(Number(tier.max), 1, 100) }))
    .sort((a, b) => a.min - b.min || a.max - b.max);
}

export function rollWithScale(scale, rollSpec = {}, globalSettings = {}, rng = Math.random, runtimeData = null) {
  const mode = rollSpec?.mode || 'normal';
  const modifier = Number(rollSpec?.modifier || 0);
  const intent = String(rollSpec?.intent || '').trim();

  const r1 = d100(rng);
  const r2 = mode === 'adv' || mode === 'dis' ? d100(rng) : null;

  let baseRoll = r1;
  if (mode === 'adv') baseRoll = Math.max(r1, r2);
  else if (mode === 'dis') baseRoll = Math.min(r1, r2);

  const finalRoll = clamp(baseRoll + modifier, 1, 100);
  const tiers = normalizeTiers(scale);
  const matchedTier = tiers.find((t) => finalRoll >= t.min && finalRoll <= t.max) || tiers[2] || {
    min: 26, max: 55, tier: 'mixed', label: '平稳有微澜', cue: '结果大致顺利，唯独在细枝末节处留下一丝耐人寻味的小插曲。',
  };

  let anomaly = null;
  if (globalSettings?.diceDoubleAnomaly !== false && finalRoll % 11 === 0) {
    const trackName = resolveFurnaceTrackForDial(scale?.id);
    const track = runtimeData?.furnaceAndSlots?.furnace?.[trackName] || runtimeData?.furnaceAndSlots?.furnace?.general;
    if (track?.action?.length && track?.image?.length) {
      const w1 = track.action[Math.floor(rng() * track.action.length)];
      const w2 = track.image[Math.floor(rng() * track.image.length)];
      anomaly = `${w1}×${w2}`;
    }
  }

  return {
    roll: finalRoll,
    rawRolls: r2 !== null ? [r1, r2] : [r1],
    mode,
    modifier,
    intent,
    dialId: scale?.id || 'daily',
    dialName: scale?.name || '轻日常',
    dialIcon: scale?.icon || '🍵',
    tier: matchedTier.tier,
    tierLabel: matchedTier.label,
    tierShort: shortTierLabel(matchedTier.label),
    tierColor: matchedTier.color || scale?.color || '#7aa874',
    tierCue: matchedTier.cue,
    directive: matchedTier.cue,
    anomaly,
    anomalyText: anomaly || '',
  };
}

export function roll1d100(rollSpec, chatState, runtimeData, globalSettings, rng = Math.random) {
  const { scale, scaleId } = resolveDiceScale(chatState, runtimeData, globalSettings, rollSpec?.scaleId || null);
  const result = rollWithScale(scale, rollSpec, globalSettings, rng, runtimeData);
  result.dialId = scaleId;
  return result;
}

export function rollOnce(rollSpec, chatState, runtimeData, globalSettings, rng = Math.random) {
  return roll1d100(rollSpec, chatState, runtimeData, globalSettings, rng);
}

export function createStagedRoll(rollResult, overrides = {}) {
  const visibility = overrides.visibility === 'stealth' ? 'stealth' : 'visible';
  return {
    id: overrides.id || `dice_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`,
    roll: rollResult?.roll ?? null,
    rawRolls: Array.isArray(rollResult?.rawRolls) ? [...rollResult.rawRolls] : [],
    mode: rollResult?.mode || 'normal',
    modifier: Number(rollResult?.modifier || 0),
    intent: String(rollResult?.intent || ''),
    scaleId: rollResult?.dialId || 'daily',
    scaleName: rollResult?.dialName || '轻日常',
    scaleIcon: rollResult?.dialIcon || '🍵',
    tierId: rollResult?.tier || 'mixed',
    tierLabel: rollResult?.tierLabel || '平稳有微澜',
    tierShort: rollResult?.tierShort || shortTierLabel(rollResult?.tierLabel),
    tierColor: rollResult?.tierColor || '#7aa874',
    directive: rollResult?.directive || rollResult?.tierCue || '',
    anomalyText: rollResult?.anomalyText || rollResult?.anomaly || '',
    visibility,
    manualStaged: overrides.manualStaged === true,
    createdAt: Date.now(),
  };
}

export function stagedRollToDecision(staged) {
  if (!staged) return null;
  return {
    roll: staged.roll,
    rawRolls: staged.rawRolls,
    mode: staged.mode,
    modifier: staged.modifier,
    intent: staged.intent,
    dialId: staged.scaleId,
    dialName: staged.scaleName,
    dialIcon: staged.scaleIcon,
    tier: staged.tierId,
    tierLabel: staged.tierLabel,
    tierShort: staged.tierShort,
    tierColor: staged.tierColor,
    tierCue: staged.directive,
    directive: staged.directive,
    anomaly: staged.anomalyText || null,
    anomalyText: staged.anomalyText || '',
    visibility: staged.visibility,
  };
}

export function validateDiceScale(scale) {
  const messages = [];
  const tiers = Array.isArray(scale?.tiers) ? scale.tiers : [];
  if (tiers.length < 2) messages.push('至少需要 2 个档位');
  if (tiers.length > 12) messages.push('最多允许 12 个档位');
  for (const tier of tiers) {
    const min = Number(tier.min);
    const max = Number(tier.max);
    if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max > 100 || min > max) {
      messages.push(`档位「${tier.label || '未命名'}」的点数区间不合法`);
    }
  }
  const sorted = [...tiers].sort((a, b) => Number(a.min) - Number(b.min));
  let cursor = 1;
  for (const tier of sorted) {
    const min = Number(tier.min);
    const max = Number(tier.max);
    if (!Number.isFinite(min) || !Number.isFinite(max)) continue;
    if (min > cursor) messages.push(`警告：${cursor}~${min - 1} 未被任何档位覆盖`);
    else if (min < cursor) messages.push(`警告：${min}~${Math.min(cursor - 1, max)} 存在区间重叠`);
    cursor = Math.max(cursor, max + 1);
  }
  if (cursor <= 100) messages.push(`警告：${cursor}~100 未被任何档位覆盖`);
  return { ok: messages.length === 0, messages };
}

export function autoAlignDiceScale(scale) {
  const tiers = Array.isArray(scale?.tiers) && scale.tiers.length >= 2 ? scale.tiers.slice(0, 12) : DEFAULT_TIERS;
  const count = Math.max(2, Math.min(12, tiers.length));
  const base = Math.floor(100 / count);
  const remainder = 100 % count;
  let cursor = 1;
  return {
    ...scale,
    tiers: tiers.map((tier, idx) => {
      const size = base + (idx < remainder ? 1 : 0);
      const min = cursor;
      const max = cursor + size - 1;
      cursor = max + 1;
      return { ...tier, min, max };
    }),
  };
}

export function newCustomDiceScale(id, name = '自定义刻度') {
  return {
    id,
    name,
    icon: '🎲',
    isCustom: true,
    tiers: DEFAULT_TIERS.map((tier) => ({ ...tier })),
  };
}

export function cloneDiceScale(scale, id, name) {
  return {
    ...scale,
    id,
    name: name || `${scale?.name || '刻度'}副本`,
    isCustom: true,
    tiers: (scale?.tiers || DEFAULT_TIERS).map((tier) => ({ ...tier })),
  };
}

let diceRuntimeProvider = null;

export function registerDiceRuntimeProvider(provider) {
  diceRuntimeProvider = typeof provider === 'function' ? provider : null;
}

async function getDiceRuntimeData() {
  try {
    if (diceRuntimeProvider) return await diceRuntimeProvider();
  } catch {
    // ignore
  }
  return null;
}

/**
 * Swipe/重生成联动重抽：沿用原骰的优劣势/修正值/意图，重新掷一颗并解除 Swipe 锁。
 */
export function rerollDiceWithMeta(meta, chatState, runtimeData, globalSettings, rng = Math.random) {
  const spec = {
    mode: meta?.mode || 'normal',
    modifier: Number(meta?.modifier || 0),
    intent: meta?.intent || '',
    scaleId: meta?.scaleId || null,
  };
  const result = roll1d100(spec, chatState, runtimeData, globalSettings, rng);
  const visibility = getDiceSettings(globalSettings).visibilityMode;
  const staged = createStagedRoll(result, { visibility });
  if (chatState) {
    chatState.stagedRoll = staged;
    chatState.lastTurnLock = null;
  }
  return staged;
}

/**
 * 发后重roll：解除 Swipe 锁，重新掷一颗新点数进入 stagedRoll，点酒馆重生成即生效。
 */
export async function stageSwipeReroll({ chatState, globalSettings }) {
  const prev = chatState?.lastTurnLock?.decision?.diceDecision;
  if (!prev) return null;
  const runtimeData = await getDiceRuntimeData();
  const spec = {
    mode: prev.mode || 'normal',
    modifier: Number(prev.modifier || 0),
    intent: prev.intent || '',
    scaleId: prev.dialId || null,
  };
  const result = roll1d100(spec, chatState, runtimeData, globalSettings);
  const visibility = getDiceSettings(globalSettings).visibilityMode;
  const staged = createStagedRoll(result, { visibility });
  chatState.stagedRoll = staged;
  chatState.lastTurnLock = null;
  return staged;
}
```

#### `src/singleTurnEngine.js`（705 行）

```js
import { MAX_ACTIVE_SEEDS, MODULE_ORDER } from './constants.js';
import { checkItemEligibility } from './contextProbe.js';
import { getDecisionConfig, isDecisionAvailable, scoreCandidates } from './decisionGateway.js';

function pickWeighted(items, weightFn, rng = Math.random) {
  if (!items.length) return null;
  let total = 0;
  const weights = items.map((it) => {
    const w = Math.max(0, Number(weightFn(it)) || 0);
    total += w;
    return w;
  });
  if (total <= 0) {
    return items[Math.floor(rng() * items.length)];
  }
  let r = rng() * total;
  for (let i = 0; i < items.length; i++) {
    r -= weights[i];
    if (r <= 0) return items[i];
  }
  return items[items.length - 1];
}

function getEffectiveModuleWeights(chatState, globalSettings, runtimeData, probe) {
  const blocks = chatState?.blocks || {};
  const modules = runtimeData?.singleTurnPool?.modules || [];
  const explicitActive = [];

  for (const mod of modules) {
    const st = blocks[mod.id] || 'off';
    if (st === 'x1' || st === 'x2') {
      if (!checkItemEligibility(mod, probe, globalSettings)) continue;
      explicitActive.push({ mod, weight: st === 'x2' ? 2 : 1 });
    }
  }

  if (explicitActive.length > 0) {
    return explicitActive;
  }

  const safePool = new Set(
    Array.isArray(globalSettings?.safeRandomPool) && globalSettings.safeRandomPool.length > 0
      ? globalSettings.safeRandomPool
      : MODULE_ORDER.filter((m) => m.safeRandom).map((m) => m.id)
  );

  const fallback = [];
  for (const mod of modules) {
    const st = blocks[mod.id] || 'off';
    if (st === 'blocked') continue;
    if (!safePool.has(mod.id)) continue;
    if (!checkItemEligibility(mod, probe, globalSettings)) continue;
    fallback.push({ mod, weight: 1 });
  }
  return fallback;
}

function drawFromShuffleBag(mod, chatState, globalSettings, probe, forceL1Only, excludeSet, rng = Math.random) {
  const globalBlocked = new Set(globalSettings?.blockedCardsGlobal || []);
  const chatBlocked = new Set(chatState?.blockedCardsChat || []);
  const likedMap = chatState?.likedCards || {};
  const drawnSet = new Set(chatState?.shuffleBags?.[mod.id] || []);

  const isCardAllowed = (card) => {
    if (globalBlocked.has(card.id) || chatBlocked.has(card.id)) return false;
    if (forceL1Only && card.level !== 'L1') return false;
    return checkItemEligibility(card, probe, globalSettings);
  };

  let candidates = mod.cards.filter((c) => isCardAllowed(c) && !drawnSet.has(c.id) && !excludeSet?.has(c.id));
  let bagReset = false;

  if (candidates.length === 0) {
    candidates = mod.cards.filter((c) => isCardAllowed(c) && !drawnSet.has(c.id));
  }

  if (candidates.length === 0) {
    bagReset = true;
    candidates = mod.cards.filter((c) => isCardAllowed(c) && !excludeSet?.has(c.id));
    if (candidates.length === 0) {
      candidates = mod.cards.filter(isCardAllowed);
    }
    if (candidates.length === 0) return null;
  }

  const chosen = pickWeighted(
    candidates,
    (c) => (likedMap[c.id] ? Number(likedMap[c.id]) : 1),
    rng
  );
  return { card: chosen, bagReset };
}

function pickGravityFocus(runtimeData, probe, rng = Math.random) {
  const dims = (runtimeData?.singleTurnPool?.gravityDimensions || []).filter(
    (d) => typeof d.minTurn !== 'number' || probe.turnCount >= d.minTurn
  );
  return pickWeighted(dims, (d) => d.weight, rng);
}

function fillSlotTemplate(mod, runtimeData, rng = Math.random) {
  const templates = runtimeData?.furnaceAndSlots?.slotTemplates || [];
  const banks = runtimeData?.furnaceAndSlots?.slotBanks || {};
  if (!templates.length) return null;

  let tierMatch = 'general';
  if (mod.id === 'edge_tease') tierMatch = 'edge_tease';
  else if (mod.id === 'nsfw_play') tierMatch = 'nsfw_play';
  else if (['romance_sweet', 'bond_depth', 'caretaking_vuln'].includes(mod.id)) tierMatch = 'dramatic';

  let pool = templates.filter((t) => t.tier === tierMatch);
  if (pool.length === 0) pool = templates.filter((t) => t.tier === 'general');
  if (pool.length === 0) pool = templates;

  const tpl = pool[Math.floor(rng() * pool.length)];
  const filled = tpl.template.replace(/\{\{slot:([^}]+)\}\}/g, (_, bankName) => {
    const bank = banks[bankName];
    if (!Array.isArray(bank) || bank.length === 0) return bankName;
    return bank[Math.floor(rng() * bank.length)];
  });

  return {
    id: tpl.id,
    title: `槽位·${tpl.name}`,
    text: filled,
    level: 'L1',
  };
}

function drawFurnaceSparks(mod, runtimeData, rng = Math.random) {
  const furnace = runtimeData?.furnaceAndSlots?.furnace;
  if (!furnace) return null;

  let trackKey = 'general';
  if (mod.id === 'edge_tease' || mod.id === 'nsfw_play') trackKey = 'intimate';
  else if (['mystery_hook', 'dilemma_bargain', 'bond_depth'].includes(mod.id)) trackKey = 'dramatic';

  const track = furnace[trackKey] || furnace.general;
  if (!track?.action?.length || !track?.image?.length) return null;

  const a1 = track.action[Math.floor(rng() * track.action.length)];
  const i1 = track.image[Math.floor(rng() * track.image.length)];
  let a2 = track.action[Math.floor(rng() * track.action.length)];
  if (a2 === a1 && track.action.length > 1) {
    a2 = track.action[(track.action.indexOf(a1) + 1) % track.action.length];
  }

  return {
    id: `furnace_${trackKey}`,
    title: `火花·${a1}×${i1}`,
    text: `以「${a1}」与「${i1}」为意象火花（辅以「${a2}」的微偏折），自然长出贴合当前人设与场景的细节反应。`,
    level: 'L1',
  };
}

export function planSingleTurn(chatState, globalSettings, runtimeData, probe, options = {}) {
  const rng = options.rng || Math.random;
  const arcActive = Boolean(options.arcActive);
  const forceTrigger = Boolean(options.forceTrigger);
  const excludeSet = options.excludeCardIds ? new Set(options.excludeCardIds) : null;
  // coexist_full：故事链激活时日常不降频、不锁 L1、不禁用伏笔种植。
  const arcSqueeze = arcActive && options.dailyFull !== true;

  if (chatState?.snoozeTurns > 0) {
    return { triggered: false, reason: 'snoozed' };
  }

  const seeds = Array.isArray(chatState?.activeSeeds) ? chatState.activeSeeds : [];
  const maturedSeed = !arcSqueeze ? seeds.find((s) => s.turnsLeft <= 0) : null;
  if (maturedSeed) {
    return {
      triggered: true,
      kind: 'seed_stage2',
      moduleId: 'world_alive',
      moduleName: '伏笔回响',
      moduleIcon: '🌱',
      cardId: maturedSeed.id,
      title: `伏笔回响·${maturedSeed.name}`,
      level: 'L2',
      focus: '旧线回流',
      cueText: `${maturedSeed.stage2}（若当前场景不再适配，请轻巧改写为极淡的余波或忽略）`,
      consumedSeedId: maturedSeed.id,
    };
  }

  if (!forceTrigger && chatState?.cooldownTurns > 0) {
    return { triggered: false, reason: 'cooldown' };
  }

  let rate = Number(globalSettings?.triggerRate ?? 70);
  if (arcSqueeze) {
    rate = Number(globalSettings?.arcSingleTurnFreq ?? 35);
  } else if ((chatState?.emptyStreak || 0) >= Number(globalSettings?.pityThreshold ?? 2)) {
    rate = 95;
  }

  if (!forceTrigger && rng() * 100 >= rate) {
    return { triggered: false, reason: 'rolled_empty' };
  }

  const eligibleMods = getEffectiveModuleWeights(chatState, globalSettings, runtimeData, probe);
  if (eligibleMods.length === 0) {
    return { triggered: false, reason: 'empty_pool' };
  }

  const pickedModEntry = pickWeighted(eligibleMods, (e) => e.weight, rng);
  const mod = pickedModEntry.mod;

  const allSeeds = runtimeData?.singleTurnPool?.delayedSeeds || [];
  const activeSeedIds = new Set(seeds.map((s) => s.id));
  const availableSeeds = allSeeds.filter((s) => !activeSeedIds.has(s.id));
  if (!arcSqueeze && seeds.length < MAX_ACTIVE_SEEDS && availableSeeds.length > 0 && mod.id !== 'nsfw_play' && mod.id !== 'edge_tease' && rng() < 0.12) {
    const seed = availableSeeds[Math.floor(rng() * availableSeeds.length)];
    const delay = Math.floor(rng() * (seed.maxDelay - seed.minDelay + 1)) + seed.minDelay;
    return {
      triggered: true,
      kind: 'seed_stage1',
      moduleId: mod.id,
      moduleName: mod.name,
      moduleIcon: mod.icon,
      cardId: seed.id,
      title: `轻埋伏笔·${seed.name}`,
      level: 'L1',
      focus: '生态埋线',
      cueText: seed.stage1,
      plantedSeed: {
        id: seed.id,
        name: seed.name,
        stage2: seed.stage2,
        turnsLeft: delay,
        totalDelay: delay,
      },
    };
  }

  const ammoW = globalSettings?.ammoWeights || { card: 65, slot: 20, furnace: 15 };
  const ammoChoices = [
    { kind: 'card', w: ammoW.card ?? 65 },
    { kind: 'slot', w: ammoW.slot ?? 20 },
    { kind: 'furnace', w: ammoW.furnace ?? 15 },
  ];
  const ammoPicked = pickWeighted(ammoChoices, (a) => a.w, rng)?.kind || 'card';
  const focus = pickGravityFocus(runtimeData, probe, rng);
  const forceL1Only = arcSqueeze;

  if (ammoPicked === 'slot') {
    const slotRes = fillSlotTemplate(mod, runtimeData, rng);
    if (slotRes) {
      return {
        triggered: true,
        kind: 'slot',
        moduleId: mod.id,
        moduleName: mod.name,
        moduleIcon: mod.icon,
        cardId: slotRes.id,
        title: slotRes.title,
        level: slotRes.level,
        focus: focus?.name || '',
        cueText: slotRes.text,
      };
    }
  }

  if (ammoPicked === 'furnace') {
    const furnaceRes = drawFurnaceSparks(mod, runtimeData, rng);
    if (furnaceRes) {
      return {
        triggered: true,
        kind: 'furnace',
        moduleId: mod.id,
        moduleName: mod.name,
        moduleIcon: mod.icon,
        cardId: furnaceRes.id,
        title: furnaceRes.title,
        level: furnaceRes.level,
        focus: focus?.name || '',
        cueText: furnaceRes.text,
      };
    }
  }

  const drawRes = drawFromShuffleBag(mod, chatState, globalSettings, probe, forceL1Only, excludeSet, rng);
  if (!drawRes || !drawRes.card) {
    const furnaceRes = drawFurnaceSparks(mod, runtimeData, rng);
    if (!furnaceRes) return { triggered: false, reason: 'empty_cards' };
    return {
      triggered: true,
      kind: 'furnace',
      moduleId: mod.id,
      moduleName: mod.name,
      moduleIcon: mod.icon,
      cardId: furnaceRes.id,
      title: furnaceRes.title,
      level: 'L1',
      focus: focus?.name || '',
      cueText: furnaceRes.text,
    };
  }

  const { card, bagReset } = drawRes;
  let cueText = card.text;
  if (card.subtags?.includes('memory')) {
    cueText += '（仅限呼应前文真实发生过的细节，严禁凭空捏造；若无素材则自然转为当下新细节）';
  }

  return {
    triggered: true,
    kind: 'card',
    moduleId: mod.id,
    moduleName: mod.name,
    moduleIcon: mod.icon,
    cardId: card.id,
    title: card.title,
    level: card.level,
    mood: card.mood,
    focus: focus?.name || '',
    cueText,
    shuffleUpdate: { moduleId: mod.id, cardId: card.id, reset: bagReset },
  };
}

// ===================== 🧠 决策智选（System One） =====================

const S_SKIP_TEXT = '当前对话正处于高光情感爆发、严肃危机或紧凑对话中，不宜强行插入额外随机事件，本轮应保持静默由原剧情自然延续。';
const S_NOISE_TEXT = '与当前场景氛围、在场人物和当前话题毫无关联的生硬乱入或重复桥段。';

const DECISION_INSTRUCTIONS = [
  '你是沉浸式 Roleplay 的【日常微事件筛选器】。逐条评估候选发展方向是否适合自然织入下一轮剧情。',
  '打分规则（务必拉开差距，否则一律 0 分）：',
  '1. 与当前场景、在场人物、当前话题高度相关，并能自然推动互动或关系位移 → 高分。',
  '2. 与当前强情绪/严肃氛围冲突、重复最近 3 轮刚演过的内容、角色当下物理无法触发、或仅因字面词沾边而无实质互动价值 → 最低分 0 分。',
  '3. 若当前剧情本身极为紧凑、不适合插入额外微事件，请给「静默」候选高分。',
  '4. 末尾「噪音」项代表生硬乱入，正常应显著低于所有真实候选。',
].join('\n');

let decisionPoolCache = null;

export function clearDecisionPoolCache() {
  decisionPoolCache = null;
}

export function getDecisionPoolMeta() {
  if (!decisionPoolCache) return null;
  return {
    key: decisionPoolCache.key,
    poolSize: decisionPoolCache.entries.length,
    sentinel: Math.max(decisionPoolCache.skipScore, decisionPoolCache.noiseScore),
    skipScore: decisionPoolCache.skipScore,
    noiseScore: decisionPoolCache.noiseScore,
    durationMs: decisionPoolCache.durationMs,
    protocolUsed: decisionPoolCache.protocolUsed,
    supportsSilenceGate: decisionPoolCache.supportsSilenceGate,
  };
}

function trimAtPunctuation(text, max) {
  const str = String(text ?? '').trim();
  if (str.length <= max) return str;
  const head = str.slice(0, max);
  const idx = Math.max(...['。', '！', '？', '；', '…', '\n'].map((p) => head.lastIndexOf(p)));
  if (idx >= max * 0.5) return head.slice(0, idx + 1);
  const comma = Math.max(head.lastIndexOf('，'), head.lastIndexOf('、'), head.lastIndexOf('：'));
  if (comma >= max * 0.6) return `${head.slice(0, comma)}…`;
  return `${head.replace(/[，、：；,\s]+$/, '')}…`;
}

function stripForDecisionContext(mes) {
  return String(mes ?? '')
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '')
    .replace(/<thought\b[^>]*>[\s\S]*?<\/thought>/gi, '')
    .replace(/<details\b[^>]*>[\s\S]*?<\/details>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/【当前状态信息】[\s\S]*$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function packDecisionContext(host, layers = 4, maxChars = 1200) {
  const chat = Array.isArray(host?.chat) ? host.chat : [];
  const parts = [];
  let used = 0;
  for (let i = chat.length - 1; i >= 0 && parts.length < layers; i--) {
    const m = chat[i];
    if (!m || m.is_system) continue;
    const text = stripForDecisionContext(m.mes);
    if (!text) continue;
    const speaker = m.is_user ? '玩家' : (m.name || '角色');
    const line = `${speaker}：${text}`;
    const remain = maxChars - used;
    if (remain <= 40) break;
    const clipped = line.length > remain ? trimAtPunctuation(line, remain) : line;
    parts.unshift(clipped);
    used += clipped.length;
  }
  return parts.join('\n');
}

function buildDecksSignature(chatState, globalSettings) {
  const blocks = chatState?.blocks || {};
  const active = MODULE_ORDER
    .filter((m) => blocks[m.id] === 'x1' || blocks[m.id] === 'x2')
    .map((m) => `${m.id}${blocks[m.id] === 'x2' ? '2' : '1'}`)
    .sort();
  return [
    active.join(','),
    chatState?.activePresetId || '',
    globalSettings?.dailySelectorMode || 'random',
    chatState?.blindMode ? 'blind' : '',
  ].join('|');
}

function weightedSampleWithoutReplacement(entries, limit, rng) {
  const pool = [...entries];
  const picked = [];
  while (pool.length > 0 && picked.length < limit) {
    let total = 0;
    const weights = pool.map((e) => {
      const w = Math.max(0.001, Number(e.weight) || 1);
      total += w;
      return w;
    });
    let r = rng() * total;
    let idx = pool.length - 1;
    for (let i = 0; i < pool.length; i++) {
      r -= weights[i];
      if (r <= 0) { idx = i; break; }
    }
    picked.push(pool.splice(idx, 1)[0]);
  }
  return picked;
}

function collectDecisionEntries(chatState, globalSettings, runtimeData, probe, excludeSet, rng, l1Only = false) {
  const eligibleMods = getEffectiveModuleWeights(chatState, globalSettings, runtimeData, probe);
  const globalBlocked = new Set(globalSettings?.blockedCardsGlobal || []);
  const chatBlocked = new Set(chatState?.blockedCardsChat || []);
  const liked = chatState?.likedCards || {};
  const pool = [];

  for (const { mod, weight } of eligibleMods) {
    const bag = new Set(chatState?.shuffleBags?.[mod.id] || []);
    for (const card of mod.cards || []) {
      if (globalBlocked.has(card.id) || chatBlocked.has(card.id)) continue;
      if (excludeSet.has(card.id)) continue;
      if (l1Only && card.level !== 'L1') continue;
      if (!checkItemEligibility(card, probe, globalSettings)) continue;
      pool.push({
        id: card.id,
        text: card.text,
        kind: 'card',
        moduleId: mod.id,
        moduleName: mod.name,
        moduleIcon: mod.icon,
        card,
        weight: weight * (bag.has(card.id) ? 0.35 : 1),
        likeWeight: Number(liked[card.id]) || 1,
        selectable: true,
      });
    }
  }

  const cardEntries = weightedSampleWithoutReplacement(pool, 70, rng);

  const seedEntries = l1Only ? [] : (chatState?.activeSeeds || []).slice(0, 2).map((seed) => ({
    id: `seed:${seed.id}`,
    text: seed.stage2,
    kind: 'seed',
    moduleId: 'world_alive',
    moduleName: '伏笔回响',
    moduleIcon: '🌱',
    seed,
    weight: 1,
    likeWeight: 1,
    selectable: (seed.turnsLeft ?? 1) <= 0,
  }));

  const hookEntries = ((chatState?.activeArc?.realHooks) || [])
    .filter((h) => h.enabled !== false && !h.used)
    .slice(0, 5)
    .map((hook) => ({
      id: `hook:${hook.id}`,
      text: `可顺手回收的真实线头：${hook.text}`,
      kind: 'hook',
      moduleId: 'arc_hook',
      moduleName: '故事链伏笔',
      moduleIcon: '🧵',
      hook,
      weight: 1,
      likeWeight: 1,
      selectable: false,
    }));

  return [...cardEntries, ...seedEntries, ...hookEntries];
}

function meanStd(values) {
  if (!values.length) return { mean: 0, sigma: 0 };
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
  return { mean, sigma: Math.sqrt(variance) };
}

async function ensureDecisionPool({ chatState, globalSettings, runtimeData, probe, host, rng, excludeIds, force, l1Only = false }) {
  const key = `${probe?.lastUserHash || ''}|${buildDecksSignature(chatState, globalSettings)}|${l1Only ? 'l1' : 'full'}`;
  const excludes = new Set(excludeIds || []);

  if (decisionPoolCache && decisionPoolCache.key === key) {
    for (const id of excludes) decisionPoolCache.tried.add(id);
    const remaining = decisionPoolCache.entries.filter((e) => !decisionPoolCache.tried.has(e.id));
    if (remaining.length > 0) return decisionPoolCache;
    excludes.clear();
    for (const id of decisionPoolCache.tried) excludes.add(id);
  }

  const entries = collectDecisionEntries(chatState, globalSettings, runtimeData, probe, excludes, rng, l1Only);
  const items = [
    ...entries.map((e) => ({ text: e.text })),
    { text: S_SKIP_TEXT },
    { text: S_NOISE_TEXT },
  ];
  const state = packDecisionContext(host);
  const res = await scoreCandidates({
    items,
    state,
    instructions: DECISION_INSTRUCTIONS,
    globalSettings,
  });

  const scored = entries.map((entry, idx) => ({ ...entry, score: Number(res.scores[idx]) || 0 }));
  const skipScore = Number(res.scores[entries.length]) || 0;
  const noiseScore = Number(res.scores[entries.length + 1]) || 0;

  decisionPoolCache = {
    key,
    entries: scored,
    skipScore,
    noiseScore,
    durationMs: res.durationMs,
    protocolUsed: res.protocolUsed,
    supportsSilenceGate: res.supportsSilenceGate,
    tried: new Set(excludes),
    forceUsed: Boolean(force),
  };
  return decisionPoolCache;
}

function gateDecisionPool(pool, { smartSilence, force }) {
  const realEntries = pool.entries.filter((e) => e.selectable);
  const selectableScores = realEntries.map((e) => e.score);
  const { sigma } = meanStd(selectableScores);
  const sentinel = Math.max(pool.skipScore, pool.noiseScore);
  const threshold = sentinel + 0.1 * (sigma || 0);

  const skipLeads = realEntries.length === 0
    || pool.skipScore > Math.max(...realEntries.map((e) => e.score));

  if (smartSilence && pool.supportsSilenceGate && skipLeads && !force) {
    return { silence: true, entries: [], sentinel, sigma, threshold };
  }

  const passed = realEntries.filter((e) => e.score > threshold);
  if (passed.length > 0) {
    return { silence: false, entries: passed.slice(0, 12), sentinel, sigma, threshold };
  }
  if (force) {
    const top = [...realEntries].sort((a, b) => b.score - a.score).slice(0, 6);
    if (top.length > 0) return { silence: false, entries: top, sentinel, sigma, threshold, relaxed: true };
  }
  return { silence: true, entries: [], sentinel, sigma, threshold };
}

function softmaxSampleEntries(entries, temperature, rng) {
  if (!entries.length) return null;
  const scores = entries.map((e) => e.score);
  const { mean, sigma } = meanStd(scores);
  const sd = sigma || 1;
  const T = Math.max(0.1, Number(temperature) || 0.85);
  const logits = entries.map((e) => {
    const z = (e.score - mean) / sd;
    const w = Math.max(1e-6, (e.weight || 1) * (e.likeWeight || 1));
    return z / T + Math.log(w);
  });
  const maxLogit = Math.max(...logits);
  const exps = logits.map((l) => Math.exp(l - maxLogit));
  const total = exps.reduce((a, b) => a + b, 0);
  let r = rng() * total;
  for (let i = 0; i < entries.length; i++) {
    r -= exps[i];
    if (r <= 0) return entries[i];
  }
  return entries[entries.length - 1];
}

function entryToDecision(entry, runtimeData, probe, rng) {
  const focus = pickGravityFocus(runtimeData, probe, rng);
  if (entry.kind === 'seed') {
    const seed = entry.seed;
    return {
      triggered: true,
      kind: 'seed_stage2',
      moduleId: 'world_alive',
      moduleName: '伏笔回响',
      moduleIcon: '🌱',
      cardId: seed.id,
      title: `伏笔回响·${seed.name}`,
      level: 'L2',
      focus: '旧线回流',
      cueText: `${seed.stage2}（若当前场景不再适配，请轻巧改写为极淡的余波或忽略）`,
      consumedSeedId: seed.id,
    };
  }
  const card = entry.card;
  let cueText = card.text;
  if (card.subtags?.includes('memory')) {
    cueText += '（仅限呼应前文真实发生过的细节，严禁凭空捏造；若无素材则自然转为当下新细节）';
  }
  return {
    triggered: true,
    kind: 'card',
    moduleId: entry.moduleId,
    moduleName: entry.moduleName,
    moduleIcon: entry.moduleIcon,
    cardId: card.id,
    title: card.title,
    level: card.level,
    mood: card.mood,
    focus: focus?.name || '',
    cueText,
    shuffleUpdate: { moduleId: entry.moduleId, cardId: card.id, reset: false },
  };
}

function isHighHeat(chatState) {
  const b = chatState?.blocks || {};
  return b.edge_tease === 'x1' || b.edge_tease === 'x2' || b.nsfw_play === 'x1' || b.nsfw_play === 'x2';
}

/**
 * 日常智选入口：决策网关可用时用双哨兵校准 + 温度 Softmax 采样，
 * 否则/超时/报错时静默降级回本地洗牌袋。
 */
export async function planSingleTurnSmart(chatState, globalSettings, runtimeData, probe, options = {}) {
  const rng = options.rng || Math.random;
  const decisionOn = globalSettings?.dailySelectorMode === 'decision' && isDecisionAvailable(globalSettings);
  if (!decisionOn) {
    return planSingleTurn(chatState, globalSettings, runtimeData, probe, options);
  }
  const cfg = getDecisionConfig(globalSettings);
  if (cfg.highHeatPolicy === 'fallback_local' && isHighHeat(chatState)) {
    const local = planSingleTurn(chatState, globalSettings, runtimeData, probe, options);
    return { ...local, decisionMeta: { source: 'local', degraded: true, reason: '高热内容自动切本地防审查' } };
  }

  try {
    const pool = await ensureDecisionPool({
      chatState,
      globalSettings,
      runtimeData,
      probe,
      host: options.host,
      rng,
      excludeIds: options.excludeCardIds,
      force: options.force,
      l1Only: Boolean(options.arcActive && options.dailyFull !== true),
    });
    const gated = gateDecisionPool(pool, { smartSilence: cfg.smartSilence, force: options.force });
    const baseMeta = {
      source: 'decision',
      durationMs: pool.durationMs,
      protocolUsed: pool.protocolUsed,
      supportsSilenceGate: pool.supportsSilenceGate,
      sentinel: gated.sentinel,
      poolSize: gated.entries.length,
      skipScore: pool.skipScore,
      noiseScore: pool.noiseScore,
      cached: true,
    };
    if (gated.silence) {
      return {
        triggered: false,
        reason: 'decision_silence',
        decisionMeta: { ...baseMeta, silence: true },
      };
    }
    const picked = softmaxSampleEntries(gated.entries, cfg.temperature, rng);
    if (!picked) {
      return { triggered: false, reason: 'decision_silence', decisionMeta: { ...baseMeta, silence: true } };
    }
    pool.tried.add(picked.id);
    const decision = entryToDecision(picked, runtimeData, probe, rng);
    return {
      ...decision,
      decisionMeta: {
        ...baseMeta,
        score: picked.score,
        cardId: picked.id,
        title: picked.kind === 'seed' ? `伏笔·${picked.seed?.name || ''}` : picked.card?.title || '',
        temperature: cfg.temperature,
      },
    };
  } catch (err) {
    const local = planSingleTurn(chatState, globalSettings, runtimeData, probe, options);
    return { ...local, decisionMeta: { source: 'local', degraded: true, reason: err?.message || String(err) } };
  }
}
```

#### `src/decisionGateway.js`（311 行）

```js
/**
 * 无状态决策模型自适应网关（System One）。
 * 零本地索引：只把「语境 state + 指令 instructions + 候选文本」发给判别模型，
 * 统一取回浮点分数组，供日常微导演 / 故事链双核 / 节拍裁判复用。
 */

export const DECISION_DEFAULTS = {
  enabled: false,
  protocol: 'auto',
  baseUrl: '',
  apiKey: '',
  model: '',
  batchSize: 50,
  concurrency: 2,
  minIntervalMs: 0,
  timeoutMs: 4500,
  arcTimeoutMs: 12000,
  highHeatPolicy: 'fallback_local',
  temperature: 0.85,
  smartSilence: true,
  detectedProtocol: null,
};

const PROTOCOL_ORDER = ['state', 'input', 'rerank'];

function clampInt(value, min, max, fallback) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function clampNum(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function getDecisionConfig(globalSettings) {
  if (!globalSettings || typeof globalSettings !== 'object') return { ...DECISION_DEFAULTS };
  if (!globalSettings.decision || typeof globalSettings.decision !== 'object' || Array.isArray(globalSettings.decision)) {
    globalSettings.decision = { ...DECISION_DEFAULTS };
    return globalSettings.decision;
  }
  const cfg = globalSettings.decision;
  for (const [key, def] of Object.entries(DECISION_DEFAULTS)) {
    if (cfg[key] === undefined) cfg[key] = def;
  }
  if (!['auto', ...PROTOCOL_ORDER].includes(cfg.protocol)) cfg.protocol = 'auto';
  if (cfg.detectedProtocol && !PROTOCOL_ORDER.includes(cfg.detectedProtocol)) cfg.detectedProtocol = null;
  cfg.baseUrl = String(cfg.baseUrl || '').trim();
  cfg.apiKey = String(cfg.apiKey || '');
  cfg.model = String(cfg.model || '').trim();
  cfg.batchSize = clampInt(cfg.batchSize, 4, 200, 50);
  cfg.concurrency = clampInt(cfg.concurrency, 1, 6, 2);
  cfg.minIntervalMs = clampInt(cfg.minIntervalMs, 0, 10000, 0);
  cfg.timeoutMs = clampInt(cfg.timeoutMs, 500, 60000, 4500);
  cfg.arcTimeoutMs = clampInt(cfg.arcTimeoutMs, 1000, 120000, 12000);
  cfg.temperature = clampNum(cfg.temperature, 0.1, 3, 0.85);
  cfg.highHeatPolicy = cfg.highHeatPolicy === 'always_api' ? 'always_api' : 'fallback_local';
  cfg.smartSilence = cfg.smartSilence !== false;
  cfg.enabled = cfg.enabled === true;
  return cfg;
}

export function isDecisionAvailable(globalSettings) {
  const cfg = getDecisionConfig(globalSettings);
  return Boolean(cfg.enabled && cfg.baseUrl);
}

export function buildDecisionEndpoint(baseUrl, protocol) {
  const url = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!url) return '';
  if (protocol === 'rerank') {
    if (/\/rerank$/i.test(url)) return url;
    return `${url}/rerank`;
  }
  if (/\/(score|decide|decision)$/i.test(url)) return url;
  return `${url}/score`;
}

function buildPayload(protocol, { model, state, instructions, texts }) {
  if (protocol === 'state') {
    return { model, state, instructions, candidates: texts };
  }
  if (protocol === 'input') {
    return { model, instructions, input: texts.map((candidate) => ({ state, candidate })) };
  }
  return { model, query: `${instructions}\n\n${state}`, documents: texts };
}

function normalizeScore(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * 统一提取分数组：兼容 scores / probabilities / results[] / data[]，并按 index 还原顺序。
 */
export function extractDecisionScores(payload, expectedCount = 0) {
  if (!payload || typeof payload !== 'object') return null;
  for (const key of ['scores', 'probabilities', 'logits']) {
    if (Array.isArray(payload[key])) {
      const arr = payload[key].map(normalizeScore);
      if (arr.length && arr.every((v) => v !== null)) return arr;
    }
  }
  const list = Array.isArray(payload.results)
    ? payload.results
    : Array.isArray(payload.data)
      ? payload.data
      : Array.isArray(payload.candidates)
        ? payload.candidates
        : null;
  if (!list) return null;

  const out = new Array(expectedCount || list.length).fill(null);
  let seq = 0;
  for (const item of list) {
    const score = normalizeScore(
      item?.relevance_score ?? item?.score ?? item?.probability ?? item?.logit ?? item?.value,
    );
    const rawIdx = Number(item?.index ?? item?.document_index ?? item?.id);
    const idx = Number.isInteger(rawIdx) && rawIdx >= 0 && rawIdx < out.length ? rawIdx : seq;
    if (score !== null && idx < out.length && out[idx] === null) out[idx] = score;
    seq += 1;
  }
  if (out.every((v) => v === null)) return null;
  return out.map((v) => (v === null ? 0 : v));
}

async function postJson(url, payload, { apiKey, timeoutMs, fetchImpl }) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const fetchFn = fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fetchFn) throw new Error('当前环境不支持 fetch');
    const res = await fetchFn(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller?.signal,
    });
    if (!res || !res.ok) {
      const status = res?.status ?? '?';
      let detail = '';
      try {
        const raw = await res.text();
        detail = String(raw || '').slice(0, 180);
      } catch { /* ignore */ }
      throw new Error(`决策模型 HTTP ${status}${detail ? `：${detail}` : ''}`);
    }
    const json = await res.json();
    if (json?.error) throw new Error(`决策模型返回错误：${json.error.message || json.error}`);
    return json;
  } catch (err) {
    if (err?.name === 'AbortError') throw new Error(`决策模型超时（${timeoutMs}ms）`);
    if (err instanceof TypeError) throw new Error(`决策模型网络/CORS 失败：${err.message}`);
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function chunk(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function runWithThrottle(batches, { concurrency, minIntervalMs }, task) {
  const results = new Array(batches.length);
  let cursor = 0;
  let lastStart = 0;
  const workerCount = Math.max(1, Math.min(concurrency, batches.length));
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < batches.length) {
      const idx = cursor;
      cursor += 1;
      if (minIntervalMs > 0) {
        const wait = Math.max(0, lastStart + minIntervalMs - Date.now());
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
        lastStart = Date.now();
      }
      results[idx] = await task(batches[idx], idx);
    }
  });
  await Promise.all(workers);
  return results.flat();
}

async function requestProtocol(protocol, { texts, state, instructions, cfg, timeoutMs, fetchImpl }) {
  const url = buildDecisionEndpoint(cfg.baseUrl, protocol);
  const payload = buildPayload(protocol, { model: cfg.model, state, instructions, texts });
  const json = await postJson(url, payload, { apiKey: cfg.apiKey, timeoutMs, fetchImpl });
  const scores = extractDecisionScores(json, texts.length);
  if (!scores) throw new Error('决策模型返回体无法解析出分数数组');
  return scores;
}

async function negotiateProtocol({ texts, state, instructions, cfg, timeoutMs, fetchImpl }) {
  const byUrl = /\/rerank/i.test(cfg.baseUrl) ? 'rerank' : null;
  if (byUrl) return byUrl;
  if (cfg.detectedProtocol) return cfg.detectedProtocol;
  let lastErr = null;
  for (const protocol of PROTOCOL_ORDER) {
    try {
      await requestProtocol(protocol, { texts, state, instructions, cfg, timeoutMs, fetchImpl });
      cfg.detectedProtocol = protocol;
      return protocol;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('决策模型协议协商失败');
}

/**
 * 主入口：给一组候选文本打分。
 * @returns {{ scores:number[], durationMs:number, protocolUsed:string, supportsSilenceGate:boolean }}
 */
export async function scoreCandidates({
  items = [],
  state = '',
  instructions = '',
  globalSettings,
  timeoutMs = null,
  fetchImpl = null,
}) {
  const startedAt = Date.now();
  const texts = (items || [])
    .map((item) => (typeof item === 'string' ? item : item?.text))
    .map((text) => String(text ?? '').trim())
    .filter(Boolean);
  if (texts.length === 0) return { scores: [], durationMs: 0, protocolUsed: 'none', supportsSilenceGate: true };

  const cfg = getDecisionConfig(globalSettings);
  if (!cfg.baseUrl) throw new Error('决策模型未配置 Base URL');
  const effectiveTimeout = clampInt(timeoutMs ?? cfg.timeoutMs, 300, 120000, cfg.timeoutMs);

  const protocol = cfg.protocol === 'auto'
    ? await negotiateProtocol({ texts, state, instructions, cfg, timeoutMs: effectiveTimeout, fetchImpl })
    : (cfg.detectedProtocol || cfg.protocol);

  const batches = chunk(texts, cfg.batchSize);
  const scores = await runWithThrottle(batches, cfg, (batch) => requestProtocol(protocol, {
    texts: batch,
    state,
    instructions,
    cfg,
    timeoutMs: effectiveTimeout,
    fetchImpl,
  }));

  return {
    scores,
    durationMs: Date.now() - startedAt,
    protocolUsed: protocol,
    supportsSilenceGate: protocol !== 'rerank',
  };
}

const TEST_STATE = '深夜的便利店门口，刚下过雨，地面反光。玩家与一位嘴硬但心软的旧友偶遇，气氛微妙，对方手里拎着两罐热咖啡。';
const TEST_INSTRUCTIONS = '评估每条候选是否适合自然织入下一轮剧情。凡与当前场景氛围、在场人物冲突，或仅字面沾边而无实质互动价值的，评 0 分。';
const TEST_POSITIVE = '旧友把其中一罐咖啡塞过来，嘴上嫌弃却先替玩家拉开拉环。';
const TEST_NEGATIVE = '便利店店员突然开始背诵圆周率，并邀请两人一起参加数学竞赛。';

/**
 * 真·双候选连通测试：正例 vs 负例，正例分严格高于负例才亮绿灯。
 */
export async function testDecisionGateway(draftConfig = {}, fetchImpl = null) {
  const globalSettings = { decision: { ...DECISION_DEFAULTS, ...draftConfig, enabled: true } };
  const startedAt = Date.now();
  try {
    const res = await scoreCandidates({
      items: [{ text: TEST_POSITIVE }, { text: TEST_NEGATIVE }],
      state: TEST_STATE,
      instructions: `${TEST_INSTRUCTIONS} 其中一条明显违和、一条高度契合，请拉开差距。`,
      globalSettings,
      timeoutMs: draftConfig.timeoutMs || DECISION_DEFAULTS.timeoutMs,
      fetchImpl,
    });
    const positiveScore = res.scores[0];
    const negativeScore = res.scores[1];
    const passed = Number.isFinite(positiveScore) && Number.isFinite(negativeScore) && positiveScore > negativeScore;
    return {
      ok: passed,
      passed,
      protocolUsed: res.protocolUsed,
      durationMs: res.durationMs || (Date.now() - startedAt),
      positiveScore,
      negativeScore,
      supportsSilenceGate: res.supportsSilenceGate,
      message: passed
        ? `✅ 连通成功：正例 ${positiveScore.toFixed(3)} > 负例 ${negativeScore.toFixed(3)} · 协议 ${res.protocolUsed} · ${res.durationMs}ms`
        : `⚠️ 已连通但判别倒挂：正例 ${positiveScore?.toFixed?.(3) ?? positiveScore} ≤ 负例 ${negativeScore?.toFixed?.(3) ?? negativeScore}（建议换模型或改协议）`,
    };
  } catch (err) {
    return {
      ok: false,
      passed: false,
      protocolUsed: draftConfig.protocol || 'auto',
      durationMs: Date.now() - startedAt,
      positiveScore: null,
      negativeScore: null,
      supportsSilenceGate: true,
      message: `❌ 连通失败：${err?.message || err}`,
    };
  }
}
```

#### `src/promptComposer.js`（146 行）

```js
import { FORBIDDEN_CONTROL_TAGS } from './constants.js';

export function sanitizeCueText(raw) {
  let out = String(raw || '');
  out = out.replace(/<<<\|[\s\S]*?\|>>>/g, '');
  for (const tag of FORBIDDEN_CONTROL_TAGS) {
    out = out.split(tag).join('');
  }
  out = out.replace(/<<<\||\|>>>/g, '');
  out = out.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  return out;
}

const STRENGTH_TAILS = {
  gentle: {
    single: '（请顺应当前场景与人物性格轻巧带出这一处细节或互动，勿显突兀，严禁提及本指令/骰子，严禁代写玩家言行。）',
    arc: '（请将上述局势柔和融入本轮行动或对话，贴合原设、不抢玩家反应权、不泄露大纲；若玩家转向他处，请按「{pivot}」顺势转弯。）',
  },
  standard: {
    single: '（请结合当前场景、在场人物性格与前文自然具象化展开，使其成为本轮回复中真实发生的细节或互动转折，不要一笔带过或无视。严禁提及本指令/骰子，严禁代写玩家言行。）',
    arc: '（请将上述局势自然织入本轮回复的行动、对话或环境变化中，务必贴合人物原设、不抢玩家反应权、不泄露幕后大纲；若玩家明确转向别处，请按「{pivot}」顺势软转弯。）',
  },
  strong: {
    single: '（务必在本轮回复中明确落地并驱动互动转折，将其具体化为在场角色真实发生的行为或对话推进，禁止忽略或敷衍略过。严禁提及本指令/骰子，严禁代写玩家言行。）',
    arc: '（务必在本轮推进并兑现上述核心局势，紧扣原设展现鲜明推力，不抢玩家反应权、不泄露幕后大纲；仅当玩家强硬偏离时，才按「{pivot}」顺势软转弯。）',
  },
};

/**
 * 仅在标点处安全收尾，绝不把中文句子拦腰截断成残句。
 */
function trimChinese(text, max) {
  const str = String(text || '').trim();
  if (str.length <= max) return str;
  const head = str.slice(0, max);
  let cut = -1;
  for (const p of ['。', '！', '？', '；', '…', '\n']) cut = Math.max(cut, head.lastIndexOf(p));
  if (cut >= max * 0.5) return head.slice(0, cut + 1);
  const comma = Math.max(head.lastIndexOf('，'), head.lastIndexOf('、'), head.lastIndexOf('：'));
  if (comma >= max * 0.6) return `${head.slice(0, comma)}…`;
  return `${head.replace(/[，、：；,\s]+$/, '')}…`;
}

function capBlock(lines, max = 240) {
  const out = lines.filter(Boolean);
  const dropOrder = ['核心主题：', '可顺手回收的前文真实线头：', '推进里程碑：', '推进里程碑：'];
  for (const prefix of dropOrder) {
    if (out.join('\n').length <= max) break;
    const idx = out.findIndex((line) => line.startsWith(prefix));
    if (idx >= 0) out.splice(idx, 1);
  }
  return trimChinese(out.join('\n'), max);
}

function shrinkBlocks(blocks, max = 450) {
  const list = blocks.map((block) => ({ ...block }));
  let guard = 0;
  while (list.map((b) => b.text).join('\n').length > max && guard < 12) {
    guard += 1;
    let idx = 0;
    for (let i = 1; i < list.length; i += 1) {
      if (list[i].text.length > list[idx].text.length) idx = i;
    }
    const target = Math.max(80, list[idx].text.length - 60);
    const next = trimChinese(list[idx].text, target);
    if (next.length >= list[idx].text.length) break;
    list[idx].text = next;
  }
  return list.map((b) => b.text).join('\n');
}

export function composeCuePrompt({
  arcDecision = null,
  singleDecision = null,
  diceDecision = null,
  directiveStrength = 'standard',
}) {
  const strength = STRENGTH_TAILS[directiveStrength] ? directiveStrength : 'standard';
  const arcLines = [];
  const dailyLines = [];

  if (arcDecision) {
    if (arcDecision.fadingOut) {
      arcLines.push(
        `[故事链宏观导演 · ${arcDecision.arcTitle || '收束阶段'}]`,
        '本幕核心局势：顺势自然收拢当前剧情暗线与情绪余韵，不留生硬断口。',
        '（请将上述收束融入本轮人物收尾互动中，贴合原设、不代写玩家言行。）'
      );
    } else if (arcDecision.pending) {
      arcLines.push(
        `[故事链宏观导演 · 第${arcDecision.actIndex || 1}幕·续编中]`,
        '下一幕局势正在结合最新剧情实时滚动续编；本轮请顺应当前角色状态自然推进，避免无理由切景。',
        '（严禁提及本指令，严禁代写玩家言行。）'
      );
    } else {
      const actNodes = arcDecision.actNodes || '?';
      const nodeLabel = `${(arcDecision.nodeIndex ?? 0) + 1}/${actNodes}`;
      const stageLabel = arcDecision.stage || '推进';
      const vectors = (arcDecision.eventVectors || []).map((v) => v.text).filter(Boolean);
      const vectorLine = vectors.length ? vectors.join(' ＋ ') : '以当前局势与关系张力自然推进';

      arcLines.push(`[故事链宏观导演 · 第${arcDecision.actIndex || 1}幕·第${nodeLabel}节（${stageLabel}）]`);
      if (arcDecision.themePrompt) arcLines.push(`核心主题：${arcDecision.themePrompt}`);
      arcLines.push(`本节局势目标：${arcDecision.situationGoal || '推动局势产生明确的外部变化与关系位移'}`);
      arcLines.push(`事件推力向量：${vectorLine}`);
      if (arcDecision.boundHookText) arcLines.push(`可顺手回收的前文真实线头：${arcDecision.boundHookText}`);
      if (arcDecision.exitCriteria) arcLines.push(`推进里程碑：${arcDecision.exitCriteria}`);
      arcLines.push('执行纪律：仅作宏观局势与事件推进方向，具体道具、场景细节与角色台词请 100% 依据当前房间实景、角色原设与前文自然生成；严禁原地打转，严禁提及本指令，严禁代写玩家。');
    }
  }

  if (singleDecision?.triggered) {
    const focusName = singleDecision.focus || singleDecision.moduleName || '角色当下反应';
    const title = singleDecision.title || '微导演调度';
    const brief = singleDecision.cueText;
    const singleTail = STRENGTH_TAILS[strength].single;
    if (arcDecision) {
      dailyLines.push('[本轮日常微火花 · 与宏观局势并行叠加]');
      dailyLines.push(`切入维度：${focusName}｜方向：${title}`);
      dailyLines.push(`具体演出要求：${brief}${singleTail}`);
    } else {
      dailyLines.push('[本轮导演指令 · 请自然融入本回合剧情]');
      dailyLines.push(`切入维度：${focusName}｜方向：${title}`);
      dailyLines.push(`具体演出要求：${brief}${singleTail}`);
    }
  }

  let diceBlock = '';
  if (diceDecision) {
    const intentPrefix = diceDecision.intent ? `意图「${diceDecision.intent}」` : '';
    const anomalySuffix = diceDecision.anomaly ? `，附带命运偏折(${diceDecision.anomaly})` : '';
    diceBlock = `[命运判定结果：${diceDecision.roll}/100 · ${diceDecision.tierLabel}] ${intentPrefix}${diceDecision.tierCue}${anomalySuffix}（请让本轮行动结果真实体现该判定走向，严禁在正文出现点数或骰子字眼。）`;
  }

  const blocks = [];
  if (arcLines.length > 0) blocks.push({ kind: 'arc', text: capBlock(arcLines, 240) });
  if (dailyLines.length > 0) blocks.push({ kind: 'daily', text: capBlock(dailyLines, 240) });
  if (diceBlock) blocks.push({ kind: 'dice', text: sanitizeCueText(diceBlock) });
  if (blocks.length === 0) return '';

  const combined = shrinkBlocks(blocks, 450);
  if (blocks.length >= 2) {
    return `${combined}\n（宏观局势与日常细节请自然交织，以当前场景和人设优先，严禁提及指令或代写玩家。）`;
  }
  return combined;
}
```

#### `src/storyArcContext.js`（126 行）

```js
import { checkItemEligibility } from './contextProbe.js';

const DEFAULT_CONTEXT_BUDGET_CHARS = 4500;

export function cleanMessageText(raw) {
  let text = String(raw || '');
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
  } catch {
    // Fail-Open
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
```

#### `src/storyArcEngine.js`（2239 行）

````js
import { checkItemEligibility } from './contextProbe.js';
import { getDecisionConfig, isDecisionAvailable, scoreCandidates } from './decisionGateway.js';
import {
  extractCleanedContext,
  readCharacterAnchors,
  buildSkeletonCatalog,
  buildModuleCatalog,
} from './storyArcContext.js';

const MICRO_DIM_IDS = new Set(['V05', 'V07', 'V08', 'V09']);
const MACRO_DIM_IDS = new Set(['V01', 'V04', 'V10', 'V11']);
const FALLBACK_BEATS = ['起势', '承接', '转折', '高潮', '余韵'];
const DEFAULT_CONTEXT_LAYERS = 20;

const STAGE_INIT_SYSTEM_PROMPT = `你是沉浸式 Roleplay 的【场记与选库策划】。你只做三件事：
① 用一句话判断当前所处的场景、氛围与关系状态；
② 用一句话标明最近刚演完、绝对不能再重演的事（already_happened，防止下一步逻辑开倒车）；
③ 从给定的真实聊天记录中，捞出 0~3 条已经真实发生、尚未彻底消化完的微小线头。严禁编造任何未在对话中出现过的物件、事件、约定或情绪；
④ 从给定目录中选 1 套叙事骨架 + 2~3 个主模块 + 1 个可选异质调剂模块。

严格只输出以下标签结构（禁止 JSON、禁止 Markdown 围栏、禁止任何解释或思考内容）：
<arc_init>
<scene>一句话概括当前所处状态</scene>
<atmosphere>当前氛围底色</atmosphere>
<relationship>主要角色与玩家的关系状态</relationship>
<already_happened>一句话标明最近刚演完的事（禁止下一步重演）</already_happened>
<hooks>真实线头1 | 真实线头2（无则填 none）</hooks>
<skeleton_id>sk_xxx</skeleton_id>
<primary_modules>M05 | M08 | M12</primary_modules>
<spice_module>M06（关闭掺杂填 none）</spice_module>
<reason>一句话选库理由</reason>
</arc_init>

硬性纪律：
1. already_happened 必须是最近 1~2 轮真实发生过的桥段，不超过 35 字。
2. hooks 必须能在最近对话原文中找到依据，只写真实出现过的线头，每条不超过 35 字。
3. 只允许从输入目录中选择存在的 ID，禁止自造 ID；若输入标注了上一幕已用骨架，必须换一套不同骨架。
4. 若用户指定了主题，骨架与模块必须优先服务该主题的自然落地。
5. 若角色气质严肃/优雅/体面，避免把明显违背角色体面或智商的搞笑词强塞；M02 活人毛边仅作低优先级日常调味，优先选能推动空间转移、信息交锋、人际事件的高推力 M 模块。`;

const STAGE_ACT_SPINE_SYSTEM_PROMPT = `你是顶级动画与长线 Roleplay 的【宏观剧情架构师】。你的任务是为当前这一幕规划 4 节（短剧可为 3 节）极具推进力的「宏观局势脊梁」。

【六条铁律】
1. **只定局势位移，严禁写同人剧本**：每一节的 <goal> 只定义“要把局势从什么状态推向什么状态、引入什么外部变量或互动杠杆”；绝对禁止凭空发明不存在的具体道具/衣物/食物，绝对禁止替任何角色写一句具体台词，绝对禁止代写玩家动作。把 100% 的具象描写权留给主模型！
2. **禁止开倒车**：严格避开 <already_happened> 中已经发生过的桥段，第 1 节必须直接承接当前最新状态往下推（例如小谎已经撒完，第 1 节就直接推进到走出当前空间或面对外部追问，绝不重新“埋下第一个小谎”）。
3. **强因果链与空间/情绪流动**：4 节之间必须有清晰的状态跃迁（如：打破原地打转 → 外部/群像催化升级 → 冲突或喜剧撞车高点 → 退潮回温与留钩），拒绝 4 节全在同一个房间原地调情。
4. **精选事件杠杆**：每节从给定的 E1~E20 候选词中精选 2 个最能撬动局势的编号（<vectors>E3 | E14</vectors>），不要拿模块大名充数。
5. **明确可判定的过节判据**：每节 <exit> 必须写清一个客观可观测的推进里程碑（如“离开当前房间进入公共区并与熟人碰面”），供后续节拍裁判精准判断是否过节。
6. **终幕/连载区分**：若标记为最终幕，第 4 节需收束核心主题；若为无限连载/非终幕，第 4 节在完成本幕情绪回温的同时留出自然衔接下一幕的余地。

严格按以下标签输出（含 3~4 个 <node> 块）：
<act_spine>
<arc_title>本幕短名（≤14字）</arc_title>
<act_premise>本幕核心局势走向（≤60字）</act_premise>
<node>
<stage>本节阶段名（≤10字）</stage>
<vectors>E3 | E14</vectors>
<hook>H1 或 none</hook>
<goal>60~110字宏观局势推进命题（零虚构道具、零台词、零代写玩家，写成完整句子）</goal>
<exit>≤60字明确可判定的过节里程碑</exit>
</node>
</act_spine>`;

const STAGE_JUDGE_SYSTEM_PROMPT = `你是 Roleplay 的【精准节拍裁判】。对照当前节的 <exitCriteria> 里程碑，仅阅读最新 2 轮正文，判断故事链下一步动作：
- STAY：里程碑尚未达成，当前局势推进还没演透，适合继续留在本节。
- ADVANCE：最新正文已经自然达成 <exitCriteria>，或出现顺滑转向下一节的契机，适合立刻切节。
- WRAP：玩家明显已经收场、睡去或彻底转向无关话题，适合自然结束本条故事链。
同时检查最新 2 轮对话中是否新冒出 1 个值得后续回收的真实细节线头（严禁编造，无则填 none）。

严格按标签输出：
<pacing_judge>
<decision>STAY 或 ADVANCE 或 WRAP</decision>
<reason>≤20字判断理由</reason>
<new_hook>≤30字真实新线头 或 none</new_hook>
</pacing_judge>`;

const STAGE_NODE_REROLL_SYSTEM_PROMPT = `你是 Roleplay 的【单节即兴重编师】。只重写当前这一幕中的“当前这一节”，严禁改动其他节，也严禁改变整个故事链的主题与幕数。

【硬性纪律】
1. 只定局势位移，严禁写同人剧本：禁止发明具体道具/衣物/食物，禁止替角色写具体台词，禁止代写玩家动作。
2. 必须从给定的 E1~E12 真实事件杠杆中精选 2 条编号（写成 <vectors>E3 | E9</vectors>），禁止自造编号、禁止拿模块名充数。
3. 新一节必须承接 <already_happened> 与当前最新场景，禁止开倒车重演已发生桥段。
4. 必须保留真实的场记诊断与真实伏笔池，只换事件推力与局势目标。
5. 新的 <goal> 写 60~110 字完整句子；<exit> 写 ≤60 字可观测里程碑；<stage> ≤10 字。严禁硬截断中文句子。
6. 若角色气质严肃/优雅/体面，避免强塞违背体面或智商的搞笑词；优先推动空间转移、信息交锋、人际事件。

严格只输出以下标签结构（禁止 JSON、禁止 Markdown、禁止解释）：
<node_weave>
<stage>本节阶段名</stage>
<vectors>E3 | E9</vectors>
<goal>60~110字宏观局势推进命题</goal>
<exit>≤60字可判定过节里程碑</exit>
</node_weave>`;

function pickRandom(arr, rng = Math.random) {
  if (!Array.isArray(arr) || arr.length === 0) return null;
  return arr[Math.floor(rng() * arr.length)];
}

function sampleUnique(arr, count, rng = Math.random) {
  const pool = Array.isArray(arr) ? [...arr] : [];
  const picked = [];
  while (pool.length > 0 && picked.length < count) {
    const idx = Math.floor(rng() * pool.length);
    picked.push(pool.splice(idx, 1)[0]);
  }
  return picked;
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

/**
 * 通用前置清洗：剥离 <think>/<thought>（含未闭合思考块）。
 * 若存在未闭合思考块，但后面紧跟目标标签，则直接从目标标签开始截取。
 */
export function stripThinking(rawText) {
  let text = String(rawText ?? '');
  text = text
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '')
    .replace(/<thought\b[^>]*>[\s\S]*?<\/thought>/gi, '');

  const unclosed = text.search(/<(?:think|thought)\b[^>]*>/i);
  if (unclosed !== -1) {
    const after = text.slice(unclosed);
    const target = after.match(/<(arc_init|node_weave|pacing_judge)\b/i);
    if (target && typeof target.index === 'number') {
      text = after.slice(target.index);
    } else {
      text = text.replace(/<\/?(?:think|thought)\b[^>]*>/gi, '');
    }
  }
  return text;
}

function cleanField(value) {
  return String(value ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * 仅作极端防失控上限（260字），优先在最近的中文标点处安全收尾，绝不拦腰切断词语。
 */
function safeTextCap(value, max = 260) {
  const text = String(value ?? '').trim();
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const punctuations = ['。', '！', '？', '；', '…', '，', '、', '：', ':'];
  let cutAt = -1;
  for (const mark of punctuations) {
    cutAt = Math.max(cutAt, head.lastIndexOf(mark));
  }
  if (cutAt >= Math.max(40, Math.floor(max * 0.5))) return head.slice(0, cutAt + 1).trim();
  return head.trim();
}

function extractTag(text, tag) {
  const escaped = String(tag).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`<${escaped}\\b[^>]*>([\\s\\S]*?)(?:</${escaped}>|(?=<[a-z_][a-z0-9_]*\\b)|$)`, 'i');
  const match = String(text ?? '').match(re);
  return match ? match[1].trim() : '';
}

function splitList(value) {
  return String(value ?? '')
    .split(/[\n|｜]+/)
    .map((item) => cleanField(item))
    .filter(Boolean);
}

function makeParseError(message, code = 'TAG_PARSE', raw = '') {
  const err = new Error(message);
  err.code = code;
  err.rawPreview = String(raw || '').slice(0, 4000);
  return err;
}

function repairJsonStringNewlines(text) {
  let out = '';
  let inString = false;
  let escaped = false;
  for (const ch of text) {
    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
      continue;
    }
    if (escaped) {
      out += ch;
      escaped = false;
    } else if (ch === '\\') {
      out += ch;
      escaped = true;
    } else if (ch === '"') {
      out += ch;
      inString = false;
    } else if (ch === '\n') {
      out += '\\n';
    } else if (ch === '\r') {
      out += '\\r';
    } else if (ch === '\t') {
      out += '\\t';
    } else {
      out += ch;
    }
  }
  return out;
}

function tryParseLooseJson(rawText) {
  const cleaned = stripThinking(rawText).replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  const candidate = cleaned.slice(start, end + 1);
  const variants = [
    candidate,
    repairJsonStringNewlines(candidate).replace(/,\s*([}\]])/g, '$1'),
  ];
  for (const variant of variants) {
    try {
      const parsed = JSON.parse(variant);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // try next variant
    }
  }
  return null;
}

export function parseCustomHeaders(raw) {
  const result = {};
  const text = String(raw || '').trim();
  if (!text) return result;

  if (text.startsWith('{')) {
    try {
      const obj = JSON.parse(text);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        for (const [k, v] of Object.entries(obj)) {
          const key = String(k).trim();
          const val = String(v ?? '').replace(/[\r\n]+/g, ' ').trim();
          if (key && /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(key) && val !== '') {
            result[key] = val;
          }
        }
        return result;
      }
    } catch {
      // fall through
    }
  }

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue;
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0) continue;
    const key = trimmed.slice(0, colonIdx).trim();
    const val = trimmed.slice(colonIdx + 1).replace(/[\r\n]+/g, ' ').trim();
    if (key && /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(key) && val !== '') {
      result[key] = val;
    }
  }
  return result;
}

export function listAvailableProfiles(host) {
  try {
    const cm = host?.extensionSettings?.connectionManager;
    if (cm && Array.isArray(cm.profiles)) {
      return cm.profiles
        .filter((p) => p && p.id)
        .map((p) => ({ id: p.id, name: p.name || p.model || p.id, model: p.model || '' }));
    }
    if (cm && cm.profiles && typeof cm.profiles === 'object') {
      return Object.values(cm.profiles)
        .filter((p) => p && p.id)
        .map((p) => ({ id: p.id, name: p.name || p.model || p.id, model: p.model || '' }));
    }
  } catch {
    // ignore
  }
  return [];
}

export function resolveArcModules(chatState, runtimeData, globalSettings, probe, customModuleIds = null) {
  const map14to28 = runtimeData?.diceAndPresets?.map14to28 || {};
  const allMods = runtimeData?.storyArcVectors?.modules || [];
  const modById = new Map(allMods.map((m) => [m.id, m]));

  const candidateIds = [];
  if (Array.isArray(customModuleIds) && customModuleIds.length > 0) {
    candidateIds.push(...customModuleIds);
  } else {
    const blocks = chatState?.blocks || {};
    const active14 = Object.entries(blocks)
      .filter(([, st]) => st === 'x1' || st === 'x2')
      .map(([id]) => id);
    const source14 = active14.length > 0 ? active14 : ['life_friction', 'human_quirk', 'slice_vibe'];
    for (const id14 of source14) {
      for (const m28 of map14to28[id14] || []) {
        if (!candidateIds.includes(m28)) candidateIds.push(m28);
      }
    }
  }

  const eligible = candidateIds
    .map((id) => modById.get(id))
    .filter((m) => m && checkItemEligibility(m, probe, globalSettings));

  if (eligible.length > 0) return eligible;
  return ['M01', 'M02', 'M03']
    .map((id) => modById.get(id))
    .filter((m) => m && checkItemEligibility(m, probe, globalSettings));
}

function selectSkeleton(targetModules, runtimeData, globalSettings, probe, customSkeletonId = null, rng = Math.random) {
  const skeletons = runtimeData?.storyArcSkeletons?.skeletons || [];
  if (customSkeletonId) {
    const exact = skeletons.find((s) => s.id === customSkeletonId);
    if (exact && checkItemEligibility(exact, probe, globalSettings)) return exact;
  }

  const modIds = new Set((targetModules || []).map((m) => m.id));
  const eligible = skeletons.filter((s) => checkItemEligibility(s, probe, globalSettings));
  if (eligible.length === 0) return skeletons[0] || null;

  const preferred = eligible.filter((sk) => {
    if (modIds.has('M17') || modIds.has('M18')) return sk.id === 'sk_nsfw_wave';
    if (modIds.has('M15') || modIds.has('M16')) return sk.id === 'sk_edge_tension';
    if (modIds.has('M10') || modIds.has('M11') || modIds.has('M12')) {
      return ['sk_romance_slow', 'sk_classic_date', 'sk_misunderstanding_sweet'].includes(sk.id);
    }
    if (modIds.has('M06') || modIds.has('M07')) return ['sk_farce', 'sk_kisho'].includes(sk.id);
    if (modIds.has('M24') || modIds.has('M25')) return ['sk_mystery_onion', 'sk_boiling', 'sk_rashomon'].includes(sk.id);
    if (modIds.has('M19') || modIds.has('M20')) return ['sk_hero_journey', 'sk_combat_mind', 'sk_tournament'].includes(sk.id);
    if (modIds.has('M27')) return sk.id === 'sk_heist';
    return ['sk_kisho', 'sk_mirror', 'sk_bottle', 'sk_chekhov'].includes(sk.id);
  });

  return pickRandom(preferred.length > 0 ? preferred : eligible, rng);
}

function hasWriterApi(globalSettings, host) {
  const api = globalSettings?.writerApi || {};
  if (api.mode === 'mechanical') return false;
  if (api.mode === 'st_profile') return Boolean(api.profileId);
  return Boolean((api.profileId && host?.ConnectionManagerRequestService) || (api.endpoint && api.model));
}

function resolveTimeoutMs(globalSettings) {
  const value = globalSettings?.writerApi?.timeoutMs;
  if (value === undefined || value === null || value === '') return 90000;
  const raw = Number(value);
  if (!Number.isFinite(raw)) return 90000;
  if (raw <= 0) return 0;
  return Math.max(2000, Math.min(600000, raw));
}

function resolveMaxTokens(globalSettings, override = null) {
  const explicit = Number(override);
  if (Number.isFinite(explicit) && explicit > 0) return Math.floor(explicit);
  const configured = Number(globalSettings?.architect?.maxTokens);
  return Number.isFinite(configured) && configured > 0 ? Math.floor(configured) : 0;
}

function formatWriterError(err, timeoutMs) {
  if (!err) return '编剧调用失败';
  if (err.code === 'NO_API') return '未配置独立编剧API';
  if (err.code === 'MECHANICAL_ONLY') return '已设定纯机械组装';
  if (err.name === 'AbortError' || String(err.message).includes('timeout')) {
    return timeoutMs > 0 ? `请求超时(${Math.round(timeoutMs / 1000)}s)` : '请求超时';
  }
  if (String(err.message).startsWith('HTTP_')) return `HTTP ${String(err.message).replace('HTTP_', '')}`;
  return String(err.message || '网络请求失败').slice(0, 60);
}

function formatCustomHeadersAsYaml(raw) {
  const parsed = parseCustomHeaders(raw);
  const entries = Object.entries(parsed);
  if (entries.length === 0) return '';
  return entries.map(([k, v]) => `${k}: ${JSON.stringify(String(v))}`).join('\n');
}

function applyStCsrfHeaders(headers, host) {
  const out = { ...headers };
  try {
    const stHeaders = typeof host?.getRequestHeaders === 'function' ? host.getRequestHeaders() : null;
    if (stHeaders && typeof stHeaders === 'object') {
      for (const [k, v] of Object.entries(stHeaders)) {
        if (k.toLowerCase() === 'x-csrf-token' && v) {
          out[k] = v;
        }
      }
    }
  } catch { /* ignore */ }
  return out;
}

function isNetworkOrCorsFailure(err) {
  if (!err || err.name === 'AbortError') return false;
  const msg = String(err.message || err).toLowerCase();
  return err instanceof TypeError || msg.includes('failed to fetch') || msg.includes('networkerror') || msg.includes('cors');
}

function buildCorsHintError(detail) {
  const err = new Error(
    `${detail}。请任选其一解决：① 在 SillyTavern 的 config.yaml 设置 enableCorsProxy: true 并重启酒馆；② 将接口配置进酒馆 Connection Profile 后改选「酒馆已配 Connection Profile」`,
  );
  err.code = 'CORS_BLOCKED';
  return err;
}

async function sendWithCorsProxyFallback(f, url, { headers, body, signal }, host, corsProxyMode = 'auto') {
  const proxyUrl = `/proxy/${encodeURIComponent(url)}`;
  if (corsProxyMode === 'always') {
    const proxyRes = await f(proxyUrl, { method: 'POST', headers: applyStCsrfHeaders(headers, host), body, signal });
    if (proxyRes.status === 404 || proxyRes.status === 403) {
      throw buildCorsHintError(`酒馆 /proxy/ 未开启或被拒绝 (HTTP ${proxyRes.status})`);
    }
    return { res: proxyRes, viaProxy: true };
  }

  try {
    const res = await f(url, { method: 'POST', headers, body, signal });
    return { res, viaProxy: false };
  } catch (err) {
    if (!isNetworkOrCorsFailure(err) || corsProxyMode === 'never') {
      if (isNetworkOrCorsFailure(err)) throw buildCorsHintError('直连被浏览器跨域 (CORS) 或网络策略拦截 (Failed to fetch)');
      throw err;
    }
    try {
      const proxyRes = await f(proxyUrl, { method: 'POST', headers: applyStCsrfHeaders(headers, host), body, signal });
      if (proxyRes.status === 404 || proxyRes.status === 403) {
        throw buildCorsHintError(`浏览器跨域 (CORS) 拦截直连，且酒馆 /proxy/ 未开启 (HTTP ${proxyRes.status})`);
      }
      return { res: proxyRes, viaProxy: true };
    } catch (proxyErr) {
      if (proxyErr?.code === 'CORS_BLOCKED') throw proxyErr;
      throw buildCorsHintError('浏览器跨域 (CORS) 拦截直连，且转发 /proxy/ 失败');
    }
  }
}

async function callBypassRaw({ systemPrompt, userPrompt, maxTokens = null, ignoreMaxTokenLimit = false }, globalSettings, host, fetchImpl) {
  const api = globalSettings?.writerApi || {};
  const timeoutMs = resolveTimeoutMs(globalSettings);
  const effectiveMaxTokens = ignoreMaxTokenLimit ? 0 : resolveMaxTokens(globalSettings, maxTokens);
  const mode = api.mode || 'auto';
  const corsProxyMode = api.corsProxy || 'auto';

  if (mode === 'mechanical') {
    const err = new Error('mechanical_only');
    err.code = 'MECHANICAL_ONLY';
    throw err;
  }

  if ((mode === 'st_profile' || (mode === 'auto' && api.profileId)) && host?.ConnectionManagerRequestService?.sendRequest) {
    const controller = new AbortController();
    const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(new Error('timeout')), timeoutMs) : null;
    try {
      const yamlHeaders = formatCustomHeadersAsYaml(api.customHeaders);
      const customOpts = {
        stream: false,
        extractData: true,
        includePreset: true,
        signal: controller.signal,
      };
      const overridePayload = yamlHeaders ? { custom_include_headers: yamlHeaders } : undefined;
      const request = host.ConnectionManagerRequestService.sendRequest(
        api.profileId,
        [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        effectiveMaxTokens > 0 ? effectiveMaxTokens : undefined,
        customOpts,
        overridePayload,
      );
      const resp = timeoutMs > 0
        ? await Promise.race([
          request,
          new Promise((_, reject) => {
            controller.signal.addEventListener('abort', () => reject(new Error('timeout')), { once: true });
          }),
        ])
        : await request;
      const content = typeof resp === 'string' ? resp : resp?.content || resp?.choices?.[0]?.message?.content || '';
      const profiles = listAvailableProfiles(host);
      const matched = profiles.find((p) => p.id === api.profileId);
      return { content, modelName: matched?.name || `Profile:${api.profileId}`, viaProxy: false };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  if (!api.endpoint || !api.model) {
    const err = new Error('no_api_configured');
    err.code = 'NO_API';
    throw err;
  }

  const f = fetchImpl || globalThis.fetch;
  if (typeof f !== 'function') throw new Error('no_fetch_available');

  const controller = new AbortController();
  const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(new Error('timeout')), timeoutMs) : null;

  try {
    const extraHeaders = parseCustomHeaders(api.customHeaders);
    const isGemini = mode === 'gemini' || api.endpoint.includes('generativelanguage.googleapis.com');
    if (isGemini) {
      const base = api.endpoint.replace(/\/$/, '');
      const url = base.includes(':generateContent')
        ? `${base}${api.apiKey ? `?key=${encodeURIComponent(api.apiKey)}` : ''}`
        : `${base}/models/${encodeURIComponent(api.model)}:generateContent${api.apiKey ? `?key=${encodeURIComponent(api.apiKey)}` : ''}`;
      const generationConfig = { temperature: 0.75 };
      if (effectiveMaxTokens > 0) generationConfig.maxOutputTokens = effectiveMaxTokens;
      const { res, viaProxy } = await sendWithCorsProxyFallback(
        f,
        url,
        {
          headers: { 'Content-Type': 'application/json', ...extraHeaders },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
            generationConfig,
          }),
          signal: controller.signal,
        },
        host,
        corsProxyMode,
      );
      if (!res.ok) {
        const errBody = typeof res.text === 'function' ? await res.text().catch(() => '') : '';
        throw new Error(`HTTP_${res.status}${errBody ? ` ${errBody.slice(0, 120)}` : ''}`);
      }
      const json = await res.json();
      const content = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      return { content, modelName: api.model, viaProxy };
    } else {
      const base = api.endpoint.replace(/\/$/, '');
      const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
      const headers = { 'Content-Type': 'application/json', ...extraHeaders };
      if (api.apiKey) headers.Authorization = `Bearer ${api.apiKey}`;
      const body = {
        model: api.model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        temperature: 0.75,
      };
      if (effectiveMaxTokens > 0) body.max_tokens = effectiveMaxTokens;
      const { res, viaProxy } = await sendWithCorsProxyFallback(
        f,
        url,
        {
          headers,
          body: JSON.stringify(body),
          signal: controller.signal,
        },
        host,
        corsProxyMode,
      );
      if (!res.ok) {
        const errBody = typeof res.text === 'function' ? await res.text().catch(() => '') : '';
        throw new Error(`HTTP_${res.status}${errBody ? ` ${errBody.slice(0, 120)}` : ''}`);
      }
      const json = await res.json();
      const content = json?.choices?.[0]?.message?.content || '';
      return { content, modelName: api.model, viaProxy };
    }
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 统一建筑师调用：不传 max_tokens（配置为 0 时不限制）、单次 90s 默认超时、
 * 返回前执行 stripThinking，避免 <think> 污染标签解析。
 */
async function callArchitectModel({ systemPrompt, userPrompt }, globalSettings, host, fetchImpl) {
  const res = await callBypassRaw({ systemPrompt, userPrompt }, globalSettings, host, fetchImpl);
  return {
    content: stripThinking(res.content || ''),
    rawContent: String(res.content || ''),
    modelName: res.modelName,
    viaProxy: Boolean(res.viaProxy),
  };
}

export async function testWriterConnection(globalSettings, host, fetchImpl = null) {
  const start = Date.now();
  const res = await callBypassRaw(
    { systemPrompt: '你是连通性测试助手，无论收到什么，都只回复两个字母：OK', userPrompt: '请只回复 OK', ignoreMaxTokenLimit: true },
    globalSettings,
    host,
    fetchImpl,
  );
  const hdrCount = Object.keys(parseCustomHeaders(globalSettings?.writerApi?.customHeaders)).length;
  return {
    ok: true,
    durationMs: Date.now() - start,
    modelName: res.modelName,
    viaProxy: Boolean(res.viaProxy),
    headerCount: hdrCount,
  };
}

function collectModuleIds(field, moduleCatalog) {
  const ids = new Set();
  const text = String(field ?? '');
  for (const match of text.matchAll(/\bM(?:0[1-9]|1[0-9]|2[0-8])\b/gi)) {
    ids.add(match[0].toUpperCase());
  }
  if (text) {
    for (const mod of moduleCatalog) {
      if (text.includes(mod.id) || (mod.name && text.includes(mod.name)) || (mod.familyName && text.includes(mod.familyName))) {
        ids.add(mod.id);
      }
    }
  }
  return Array.from(ids);
}

function matchSkeletonId(rawField, catalog, fullText, fallbackId = '') {
  const field = String(rawField ?? '').trim();
  if (!catalog.length) return '';
  if (field) {
    const exact = catalog.find((sk) => String(sk.id).toLowerCase() === field.toLowerCase());
    if (exact) return exact.id;
  }
  const idMatch = field.match(/sk_[a-z0-9_]+/i) || String(fullText ?? '').match(/sk_[a-z0-9_]+/i);
  if (idMatch) {
    const byId = catalog.find((sk) => String(sk.id).toLowerCase() === idMatch[0].toLowerCase());
    if (byId) return byId.id;
  }
  if (field) {
    const byTitle = catalog.find((sk) => sk.title && (field.includes(sk.title) || sk.title.includes(field)));
    if (byTitle) return byTitle.id;
  }
  if (fallbackId && catalog.some((sk) => sk.id === fallbackId)) return fallbackId;
  return catalog[0]?.id || '';
}

function normalizeHookText(text) {
  return cleanField(text)
    .replace(/^["'“”「」『』]+|["'“”「」『』]+$/g, '')
    .slice(0, 35);
}

function parseHooks(raw) {
  return splitList(raw)
    .map(normalizeHookText)
    .filter((text) => text && !/^(none|null|无|暂无|没有)$/i.test(text))
    .slice(0, 3);
}

function parseArcInitResponse(rawText, catalogs = {}) {
  const skeletonCatalog = Array.isArray(catalogs.skeletonCatalog) ? catalogs.skeletonCatalog : [];
  const moduleCatalog = Array.isArray(catalogs.moduleCatalog) ? catalogs.moduleCatalog : [];
  const spiceMix = catalogs.spiceMix || 'light';
  const stripped = stripThinking(rawText);
  if (stripped.trim().length < 5) {
    throw makeParseError('起链返回为空或过短', 'TAG_EMPTY', rawText);
  }

  const initMatch = stripped.match(/<arc_init\b[^>]*>([\s\S]*?)(?:<\/arc_init>|$)/i);
  const text = initMatch ? initMatch[1] : stripped;
  const hasTags = /<(?:scene|atmosphere|relationship|hooks|skeleton_id|primary_modules|spice_module|reason)\b/i.test(text);
  const json = hasTags ? null : tryParseLooseJson(stripped);
  const diag = json?.contextDiagnosis && typeof json.contextDiagnosis === 'object' ? json.contextDiagnosis : {};
  const sel = json?.selection && typeof json.selection === 'object' ? json.selection : {};
  const val = (tag) => cleanField(extractTag(text, tag));

  let hookTexts = parseHooks(val('hooks'));
  if (hookTexts.length === 0 && Array.isArray(diag.unresolvedHooks)) {
    hookTexts = diag.unresolvedHooks.map(normalizeHookText).filter(Boolean).slice(0, 3);
  }

  const skeletonRaw = val('skeleton_id') || cleanField(sel.skeletonId);
  const skeletonId = matchSkeletonId(skeletonRaw, skeletonCatalog, stripped, catalogs.defaultSkeletonId || '') || skeletonCatalog[0]?.id || '';

  const primaryTag = val('primary_modules');
  const jsonPrimary = Array.isArray(sel.primaryModuleIds) ? sel.primaryModuleIds.map((id) => String(id)).join(' | ') : '';
  const primarySource = primaryTag || jsonPrimary;
  const validModuleIds = new Set(moduleCatalog.map((m) => m.id));
  let primaryModuleIds = collectModuleIds(primarySource, moduleCatalog)
    .filter((id) => validModuleIds.has(id))
    .slice(0, 3);
  let fillCursor = 0;
  while (primaryModuleIds.length < 2 && fillCursor < moduleCatalog.length) {
    const id = moduleCatalog[fillCursor].id;
    if (!primaryModuleIds.includes(id)) primaryModuleIds.push(id);
    fillCursor += 1;
  }

  const spiceRaw = val('spice_module') || cleanField(sel.spiceModuleId);
  const spiceCandidates = collectModuleIds(spiceRaw, moduleCatalog)
    .filter((id) => validModuleIds.has(id) && !primaryModuleIds.includes(id));
  const spiceModuleId = spiceMix === 'off' ? null : (spiceCandidates[0] || null);

  return {
    diagnosis: {
      currentScene: val('scene') || cleanField(diag.currentScene) || '承接当前剧情',
      atmosphere: val('atmosphere') || cleanField(diag.atmosphere) || '自然延续',
      relationship: val('relationship') || cleanField(diag.relationshipState) || '如常互动',
    },
    alreadyHappened: cleanField(val('already_happened')) || cleanField(diag.alreadyHappened) || '',
    hookTexts,
    skeletonId,
    primaryModuleIds,
    spiceModuleId,
    selectionReason: (val('reason') || cleanField(sel.selectionReason) || '按当前氛围自动选库').slice(0, 120),
  };
}

function parseActSpineResponse(rawText, eventCandidates, arc) {
  const stripped = stripThinking(rawText);
  if (stripped.trim().length < 15) {
    throw makeParseError('本幕脊梁返回为空或过短', 'TAG_EMPTY', rawText);
  }

  const hookTexts = [];
  const hooksRaw = extractTag(stripped, 'hooks');
  if (hooksRaw && !/^(none|null|无|暂无)$/i.test(cleanField(hooksRaw))) {
    for (const piece of splitList(hooksRaw)) {
      const text = normalizeHookText(piece);
      if (text && !hookTexts.includes(text)) hookTexts.push(text);
      if (hookTexts.length >= 3) break;
    }
  }

  const nodes = [];
  const usedInAct = new Set();
  const nodeRe = /<node\b[^>]*>([\s\S]*?)(?:<\/node>|(?=<node\b)|(?=<\/act_spine>)|$)/gi;
  let match;
  while ((match = nodeRe.exec(stripped)) !== null && nodes.length < 4) {
    const block = match[1] || '';
    const index = nodes.length + 1;
    const stage = (cleanField(extractTag(block, 'stage')) || `第${index}节`).slice(0, 12);
    const vectorsRaw = extractTag(block, 'vectors');

    const pickedIndexes = [];
    for (const item of String(vectorsRaw).matchAll(/\bE(\d{1,2})\b/gi)) {
      const idx = Number(item[1]);
      if (idx >= 1 && idx <= eventCandidates.length && !pickedIndexes.includes(idx)) pickedIndexes.push(idx);
    }
    const chosen = pickedIndexes
      .slice(0, 2)
      .map((idx) => eventCandidates[idx - 1])
      .filter((vec) => vec && !usedInAct.has(vec.id));
    while (chosen.length < 2) {
      const fallback = pickRandom(
        eventCandidates.filter((v) => !usedInAct.has(v.id) && !chosen.some((picked) => picked.id === v.id)),
        Math.random,
      );
      if (!fallback) break;
      chosen.push(fallback);
    }
    if (chosen.length === 0) continue;
    for (const vec of chosen) usedInAct.add(vec.id);

    let goal = cleanField(extractTag(block, 'goal'));
    if (goal.length < 10) goal = `${stage}：推动局势产生明确的外部变化与关系位移`;
    let exitCriteria = cleanField(extractTag(block, 'exit'));
    if (!exitCriteria) exitCriteria = '出现可观测的局势推进信号，可进入下一节';

    let boundHookText = null;
    const hookRaw = extractTag(block, 'hook');
    const hookMatch = String(hookRaw).match(/\bH(\d+)\b/i);
    if (hookMatch && Array.isArray(arc.realHooks)) {
      const hook = arc.realHooks.find((h) => h.id === `H${hookMatch[1]}` && h.enabled !== false && !h.used);
      if (hook) boundHookText = hook.text;
    }

    nodes.push({
      index,
      stage,
      status: 'ready',
      turnsSpent: 0,
      suggestedTurns: '1-2',
      situationGoal: safeTextCap(goal),
      eventVectors: chosen.slice(0, 2).map((v) => ({ id: v.id, moduleId: v.moduleId, text: v.text })),
      boundHookText,
      exitCriteria: safeTextCap(exitCriteria),
      lastJudge: null,
    });
  }

  if (nodes.length < 2) {
    throw makeParseError(`本幕脊梁解析失败：仅提取到 ${nodes.length} 个有效节点`, 'TAG_PARSE', stripped);
  }

  return {
    actTitle: (cleanField(extractTag(stripped, 'arc_title')) || arc.actTitle || '新的一幕').slice(0, 14),
    actPremise: safeTextCap(cleanField(extractTag(stripped, 'act_premise')) || '局势向前滚动'),
    hookTexts,
    nodes,
  };
}

function parseNodeRerollResponse(rawText, eventCandidates, currentNode) {
  const stripped = stripThinking(rawText);
  if (stripped.trim().length < 10) {
    throw makeParseError('单节重roll返回为空或过短', 'TAG_EMPTY', rawText);
  }

  const stage = (cleanField(extractTag(stripped, 'stage')) || currentNode?.stage || '推进').slice(0, 12);
  const vectorsRaw = extractTag(stripped, 'vectors');
  const pickedIndexes = [];
  for (const item of String(vectorsRaw).matchAll(/\bE(\d{1,2})\b/gi)) {
    const idx = Number(item[1]);
    if (idx >= 1 && idx <= eventCandidates.length && !pickedIndexes.includes(idx)) pickedIndexes.push(idx);
  }
  const chosen = pickedIndexes
    .slice(0, 2)
    .map((idx) => eventCandidates[idx - 1])
    .filter(Boolean);
  while (chosen.length < 2) {
    const fallback = eventCandidates.find((vec) => vec && !chosen.some((picked) => picked.id === vec.id));
    if (!fallback) break;
    chosen.push(fallback);
  }
  if (chosen.length === 0) {
    throw makeParseError('单节重roll未解析到有效事件向量', 'TAG_PARSE', stripped);
  }

  let goal = cleanField(extractTag(stripped, 'goal'));
  if (goal.length < 10) goal = '推动当前局势产生明确的外部变化、信息交锋或关系位移';
  let exitCriteria = cleanField(extractTag(stripped, 'exit'));
  if (!exitCriteria) exitCriteria = '出现可观测的局势推进信号，可进入下一节';

  return {
    stage,
    eventVectors: chosen.slice(0, 2).map((v) => ({ id: v.id, moduleId: v.moduleId, text: v.text })),
    situationGoal: safeTextCap(goal),
    exitCriteria: safeTextCap(exitCriteria),
  };
}

function parsePacingJudgeResponse(rawText, fallbackDecision) {
  const stripped = stripThinking(rawText);
  const val = (tag) => cleanField(extractTag(stripped, tag));
  const decisionRaw = val('decision').toUpperCase();
  const decision = decisionRaw.includes('ADVANCE')
    ? 'ADVANCE'
    : decisionRaw.includes('WRAP')
      ? 'WRAP'
      : decisionRaw.includes('STAY')
        ? 'STAY'
        : fallbackDecision;
  const reason = val('reason').slice(0, 20) || (decision === 'STAY' ? '方向尚未演透' : decision === 'WRAP' ? '自然收束' : '方向已落地');
  const newHookRaw = val('new_hook');
  const newHook = /^(none|null|无|暂无|没有)$/i.test(newHookRaw) ? '' : normalizeHookText(newHookRaw).slice(0, 30);
  return { decision, reason, newHook };
}

function buildInitPrompt({
  cleanedContextText, themePrompt, skeletonCatalog, moduleCatalog,
  preferredModuleIds, spiceMix, charAnchors, actIndex = 1, actHistory = [], avoidSkeletonId = '',
}) {
  const skLines = skeletonCatalog.map((sk) => `- ${sk.id} | ${sk.title}: ${(sk.beats || []).join(' → ')}`).join('\n');
  const modLines = moduleCatalog.map((m) => `- ${m.id} | ${m.name} (${m.familyName || ''})`).join('\n');
  const charLines = (charAnchors || []).length
    ? charAnchors.map((c) => `- ${c.name}: ${c.summary || '参考最近对话'}`).join('\n')
    : '（从最近对话中识别在场角色）';
  const spiceInstruction = spiceMix === 'off'
    ? '用户已关闭异质掺杂，<spice_module> 必须填 none。'
    : spiceMix === 'bold'
      ? '请大胆挑选 1 个能与主基调产生惊艳反差的 <spice_module>（仍严禁 OOC）。'
      : '请轻度挑选 1 个不违背人设底线、能增添小惊喜的 <spice_module>。';
  const historyLines = (actHistory || []).length
    ? actHistory.map((item) => `- ${item}`).join('\n')
    : '- 暂无（当前为第 1 幕）';

  return [
    themePrompt ? `【用户主题】: ${themePrompt}` : '【主题模式】: 自由延展（基于当前剧情氛围自主立意）',
    `【当前幕数】: 第 ${actIndex} 幕`,
    `【前情幕纲（最近 6 幕）】:\n${historyLines}`,
    avoidSkeletonId ? `【上一幕已用骨架】: ${avoidSkeletonId}（本幕必须换一套不同骨架）` : '',
    preferredModuleIds?.length ? `【用户偏好模块】: ${preferredModuleIds.join(', ')}（优先参考）` : '',
    `【异质掺杂】: ${spiceInstruction}`,
    `【角色卡锚点】:\n${charLines}`,
    cleanedContextText ? `【最近真实剧情上下文】:\n${cleanedContextText}` : '【最近真实剧情上下文】:（新开局，暂无历史对话）',
    `【可选 24 套叙事骨架】:\n${skLines}`,
    `【可选 28 个叙事模块】:\n${modLines}`,
  ].filter(Boolean).join('\n\n');
}

function buildActSpinePrompt({
  arc, eventCandidates, cleanedContextText, alreadyHappened,
  actIndex = 1, actNodeCount = 4, isFinalAct = false, wantHooks = false,
}) {
  const hookLines = (arc.realHooks || [])
    .filter((h) => h.enabled !== false && !h.used)
    .map((h) => `- ${h.id}: ${h.text}`)
    .join('\n') || '- 暂无可用真实伏笔（hook 填 none）';
  const eventLines = eventCandidates
    .map((v, idx) => `E${idx + 1} | [${v.moduleId}] ${v.text}`)
    .join('\n');
  const historyLines = (arc.actHistory || []).length
    ? arc.actHistory.map((item) => `- ${item}`).join('\n')
    : '- 暂无';

  return [
    arc.themePrompt ? `【核心主题】: ${arc.themePrompt}` : '【核心主题】: 延续当前剧情自然发展',
    `【当前幕】: 第 ${actIndex} 幕 / ${isFinalAct ? '最终幕（需收束全链）' : '连载幕（结尾留钩）'}`,
    `【本幕目标节数】: ${actNodeCount} 节`,
    `【场记诊断】:\n当前场景: ${arc.diagnosis?.currentScene || '承接当前剧情'}\n当前氛围: ${arc.diagnosis?.atmosphere || '自然延续'}\n关系状态: ${arc.diagnosis?.relationship || '如常互动'}`,
    `【已经发生、绝不能再重演】: ${alreadyHappened || '承接当前最新剧情，禁止开倒车重演前文'}`,
    `【前情幕纲（最近 6 幕）】:\n${historyLines}`,
    `【本链未用完的真实伏笔池】:\n${hookLines}`,
    `【真实事件杠杆候选池 E1~E20（必须从这里选编号，禁止自造词/模块名充数）】:\n${eventLines || 'E1 | 暂无可用候选'}`,
    `【选定骨架「${arc.skeletonName || arc.skeletonId || '自然推进'}」拍位】: ${(arc.skeletonBeats || FALLBACK_BEATS).join(' → ')}`,
    wantHooks
      ? '【额外任务·真实伏笔】: 请顺手从最近真实对话中捞 0~3 条已经发生、尚未消化完的真实线头，用「 | 」分隔写在 <hooks>真实线头1 | 真实线头2</hooks>（无则填 none）。严禁编造未出现过的事件。'
      : '',
    `【最近真实对话（只用于判断承接，不要照抄）】:\n${cleanedContextText || '（暂无）'}`,
  ].filter(Boolean).join('\n\n');
}

function buildNodeRerollPrompt({ arc, node, eventCandidates, cleanedContextText, alreadyHappened }) {
  const hookLines = (arc.realHooks || [])
    .filter((h) => h.enabled !== false && !h.used)
    .map((h) => `- ${h.id}: ${h.text}`)
    .join('\n') || '- 暂无可用真实伏笔（保持原有真实伏笔即可）';
  const eventLines = eventCandidates
    .map((v, idx) => `E${idx + 1} | [${v.moduleId}] ${v.text}`)
    .join('\n');
  const oldVectors = (node.eventVectors || []).map((v) => v.text).join(' ＋ ') || '无';
  const actNodes = arc.nodes?.length || 1;

  return [
    arc.themePrompt ? `【核心主题】: ${arc.themePrompt}` : '【核心主题】: 延续当前剧情自然发展',
    `【当前幕/节】: 第 ${arc.actIndex || 1} 幕 · 第 ${node.index}/${actNodes} 节 · ${node.stage || '推进'}`,
    `【本幕大纲】: ${arc.actPremise || arc.actTitle || '延续本幕局势'}`,
    `【场记诊断】:\n当前场景: ${arc.diagnosis?.currentScene || '承接当前剧情'}\n当前氛围: ${arc.diagnosis?.atmosphere || '自然延续'}\n关系状态: ${arc.diagnosis?.relationship || '如常互动'}`,
    `【已经发生、绝不能再重演】: ${alreadyHappened || '承接当前最新剧情，禁止开倒车重演前文'}`,
    `【真实伏笔池（仅可顺手回收，不可编造）】:\n${hookLines}`,
    `【当前这一节（只允许改写此节）】:\n阶段: ${node.stage || '推进'}\n目标: ${node.situationGoal || '推进局势'}\n向量: ${oldVectors}\n过节判据: ${node.exitCriteria || '出现可观测推进'}`,
    `【真实事件杠杆候选池 E1~E12（必须从这里选 2 个编号）】:\n${eventLines || 'E1 | 暂无可用候选'}`,
    `【最近真实对话（只用于判断承接，不要照抄）】:\n${cleanedContextText || '（暂无）'}`,
  ].filter(Boolean).join('\n\n');
}

function buildJudgePrompt({ arc, node, nextStage, cleanedContextText }) {
  const vectorText = (node.eventVectors || []).map((v) => v.text).join(' ＋ ') || '无';
  const actNodes = arc.nodes?.length || 1;
  return [
    `【当前幕/节】: 第 ${arc.actIndex || 1} 幕 · 第 ${node.index}/${actNodes} 节 · ${node.stage}`,
    `【本节已演轮数】: ${node.turnsSpent || 0}（未设硬上限）`,
    `【本节局势目标】: ${node.situationGoal || '推进当前局势'}`,
    `【过节判据 exitCriteria】: ${node.exitCriteria || '出现可观测的局势推进信号'}`,
    `【事件推力向量】: ${vectorText}`,
    `【下一节拍位】: ${nextStage || '自然收束'}`,
    `【最近 2 轮真实对话】:\n${cleanedContextText || '（暂无）'}`,
  ].join('\n\n');
}

function buildHooksFromTexts(texts, startSeq = 1) {
  return (texts || []).slice(0, 3).map((text, idx) => ({
    id: `H${startSeq + idx}`,
    text: String(text).slice(0, 35),
    used: false,
    enabled: true,
  }));
}

function nextHookSeq(arc) {
  let max = 0;
  for (const hook of arc.realHooks || []) {
    const n = Number(String(hook.id || '').replace(/^H/i, ''));
    if (Number.isFinite(n) && n > max) max = n;
  }
  return max + 1;
}

export function addRealHook(arc, text) {
  if (!arc) return false;
  const normalized = normalizeHookText(text);
  if (!normalized) return false;
  arc.realHooks = Array.isArray(arc.realHooks) ? arc.realHooks : [];
  if (arc.realHooks.some((h) => h.text === normalized)) return false;
  arc.realHooks.push({ id: `H${nextHookSeq(arc)}`, text: normalized, used: false, enabled: true });
  while (arc.realHooks.length > 5) {
    const usedIdx = arc.realHooks.findIndex((h) => h.used);
    if (usedIdx >= 0) arc.realHooks.splice(usedIdx, 1);
    else arc.realHooks.shift();
  }
  return true;
}

export function removeRealHook(arc, hookId) {
  if (!arc || !Array.isArray(arc.realHooks)) return false;
  const before = arc.realHooks.length;
  arc.realHooks = arc.realHooks.filter((h) => h.id !== hookId);
  return arc.realHooks.length !== before;
}

function markHookUsed(arc, hookId) {
  if (!arc || !hookId || !Array.isArray(arc.realHooks)) return;
  const hook = arc.realHooks.find((h) => h.id === hookId);
  if (hook) hook.used = true;
}

function computeActNodeCount(plannedTurns, totalTurnsSpent = 0) {
  const planned = Number(plannedTurns) || 0;
  if (planned > 0 && planned <= 6) return 3;
  if (planned > 0 && planned - totalTurnsSpent <= 4) return 3;
  return 4;
}

function pickStageNames(beats, count) {
  const source = Array.isArray(beats) && beats.length > 0 ? beats : FALLBACK_BEATS;
  if (count === source.length) return [...source];
  return Array.from({ length: count }, (_, idx) => {
    const rawIdx = Math.round((idx / Math.max(1, count - 1)) * (source.length - 1));
    return source[Math.min(source.length - 1, Math.max(0, rawIdx))];
  });
}

function buildMechanicalActSpine({ arc, eventCandidates, skeleton, actNodeCount, isFinalAct, rng = Math.random }) {
  const stageNames = pickStageNames(skeleton?.beats, actNodeCount);
  const usedInAct = new Set();
  const nodes = stageNames.map((stageName, idx) => {
    const usable = eventCandidates.filter((v) => !usedInAct.has(v.id));
    // 候选不足时允许跨节复用，绝不产出空向量节点。
    const pool = usable.length > 0 ? usable : eventCandidates;
    const picked = sampleUnique(pool, 2, rng);
    for (const vec of picked) usedInAct.add(vec.id);
    const stage = (stageName || `第${idx + 1}节`).slice(0, 12);
    const goalTail = idx === actNodeCount - 1
      ? (isFinalAct ? '完成本幕核心主题收束并留下余韵' : '完成本幕情绪回温并留下下一幕钩子')
      : '制造新的关系张力、信息差或外部变量';
    return {
      index: idx + 1,
      stage,
      status: 'ready',
      turnsSpent: 0,
      suggestedTurns: '1-2',
      situationGoal: safeTextCap(`${stage}：推动局势从当前状态走向更明确的状态跃迁，${goalTail}，不写具体道具与台词`),
      eventVectors: picked.map((v) => ({ id: v.id, moduleId: v.moduleId, text: v.text })),
      boundHookText: null,
      exitCriteria: idx === actNodeCount - 1 ? '本幕核心局势完成收束，出现自然收尾信号' : '出现可观测的局势推进信号，可进入下一节',
      lastJudge: null,
    };
  });
  return {
    actTitle: (arc.themePrompt ? `${arc.themePrompt.slice(0, 8)}·${skeleton?.title || '局势'}` : skeleton?.title || '新的一幕').slice(0, 14),
    actPremise: safeTextCap(isFinalAct ? '本幕收束核心主题并走向结局' : '局势持续升级并向下一幕滚动'),
    nodes,
  };
}

function buildArcTitle(themePrompt, skeleton) {
  const theme = String(themePrompt || '').trim();
  const skTitle = skeleton?.title || '故事链';
  return theme ? `${theme.slice(0, 8)}·${skTitle}` : skTitle;
}

function resolveRuntimeData(ctx) {
  if (ctx?.runtimeData) return Promise.resolve(ctx.runtimeData);
  if (typeof ctx?.getRuntimeData === 'function') return Promise.resolve(ctx.getRuntimeData());
  return Promise.resolve(null);
}

function resolveProbe(ctx) {
  if (ctx?.probe) return ctx.probe;
  return { turnCount: 0, isGroup: false, npcCount: null, affinityTier: null, lastUserIndex: -1, lastUserText: '', lastUserHash: '' };
}

function collectActVectorIds(arc, extraExcludeIds = null) {
  const used = new Set(arc.usedEventIds || []);
  for (const id of extraExcludeIds || []) {
    if (id) used.add(id);
  }
  for (const node of arc.nodes || []) {
    for (const vec of node.eventVectors || []) {
      if (vec?.id) used.add(vec.id);
    }
  }
  return used;
}

function shuffleInPlace(arr, rng = Math.random) {
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * 事件杠杆候选池：严格隔离微表情维度，强制 14 条 M 模块 + 最多 6 条宏观底层轴。
 * 返回 20 条 E1~E20 真实词条（不足时安全降级，但仍不会抽微观维度）。
 */
function buildEventCandidates({ arc, runtimeData, probe, globalSettings, rng, extraExcludeIds = null, moduleCount = 14, macroCount = 6 }) {
  const allModules = runtimeData?.storyArcVectors?.modules || [];
  const allDimensions = runtimeData?.storyArcVectors?.dimensions || [];
  const modMap = new Map(allModules.map((m) => [m.id, m]));
  const usedIds = collectActVectorIds(arc, extraExcludeIds);
  const targetCount = Math.max(2, Number(moduleCount) + Number(macroCount));
  const moduleLimit = Math.max(1, Number(moduleCount) || 14);
  const macroLimit = Math.max(1, Number(macroCount) || 6);

  const modulePool = [];
  const macroPool = [];
  const moduleIds = [...(arc.primaryModuleIds || [])];
  if (arc.spiceModuleId && !moduleIds.includes(arc.spiceModuleId)) moduleIds.push(arc.spiceModuleId);

  for (const id of moduleIds) {
    const mod = modMap.get(id);
    if (!mod || !Array.isArray(mod.vectors)) continue;
    for (const vec of mod.vectors) {
      if (!vec?.id || usedIds.has(vec.id)) continue;
      if (!checkItemEligibility(vec, probe, globalSettings)) continue;
      modulePool.push({ id: vec.id, moduleId: mod.id, text: vec.text });
    }
  }

  for (const dim of allDimensions) {
    if (!dim || !Array.isArray(dim.vectors)) continue;
    if (MICRO_DIM_IDS.has(dim.id)) continue;
    if (!MACRO_DIM_IDS.has(dim.id)) continue;
    for (const vec of dim.vectors) {
      if (!vec?.id || usedIds.has(vec.id)) continue;
      if (!checkItemEligibility(vec, probe, globalSettings)) continue;
      macroPool.push({ id: vec.id, moduleId: dim.id, text: vec.text });
    }
  }

  const modulePicked = sampleUnique(modulePool, moduleLimit, rng);
  const macroPicked = sampleUnique(macroPool, macroLimit, rng);
  const combined = [...modulePicked, ...macroPicked];
  const seen = new Set(combined.map((v) => v.id));

  // 候选不足时只在允许的两类池内补齐，绝不回退到微观维度。
  for (const pool of [modulePool, macroPool]) {
    for (const vec of pool) {
      if (combined.length >= targetCount) break;
      if (seen.has(vec.id)) continue;
      seen.add(vec.id);
      combined.push(vec);
    }
  }

  return shuffleInPlace(combined, rng).map((v) => ({ id: v.id, moduleId: v.moduleId, text: v.text }));
}

export async function initArcWithAI({
  chatState, globalSettings, runtimeData, probe, host, themePrompt, contextLayers,
  preferredModuleIds, customSkeletonId, spiceMix, fetchImpl, rng,
  actIndex = 1, actHistory = [], avoidSkeletonId = '',
}) {
  const skeletonCatalog = buildSkeletonCatalog(runtimeData, probe, globalSettings);
  const moduleCatalog = buildModuleCatalog(runtimeData, probe, globalSettings);
  const { text: cleanedContextText, turnsRead } = extractCleanedContext(host?.chat, contextLayers);
  const charAnchors = readCharacterAnchors(host);
  const userPrompt = buildInitPrompt({
    cleanedContextText, themePrompt, skeletonCatalog, moduleCatalog,
    preferredModuleIds, spiceMix, charAnchors, actIndex, actHistory, avoidSkeletonId,
  });

  const res = await callArchitectModel(
    { systemPrompt: STAGE_INIT_SYSTEM_PROMPT, userPrompt },
    globalSettings,
    host,
    fetchImpl,
  );
  const parsed = parseArcInitResponse(res.content, {
    skeletonCatalog,
    moduleCatalog,
    spiceMix,
    defaultSkeletonId: selectSkeleton(
      resolveArcModules(chatState, runtimeData, globalSettings, probe, preferredModuleIds),
      runtimeData,
      globalSettings,
      probe,
      customSkeletonId,
      rng,
    )?.id || skeletonCatalog[0]?.id || '',
  });

  // 第 2+ 幕强制换骨架，避免同一套拍位重复滚。
  if (avoidSkeletonId && parsed.skeletonId === avoidSkeletonId && skeletonCatalog.length > 1) {
    const alternative = skeletonCatalog.find((sk) => sk.id !== avoidSkeletonId);
    if (alternative) parsed.skeletonId = alternative.id;
  }

  return {
    engineType: 'ai',
    modelName: res.modelName,
    diagnosis: parsed.diagnosis,
    alreadyHappened: parsed.alreadyHappened || '',
    hookTexts: parsed.hookTexts,
    skeletonId: parsed.skeletonId,
    primaryModuleIds: parsed.primaryModuleIds,
    spiceModuleId: parsed.spiceModuleId,
    selectionReason: parsed.selectionReason,
    turnsRead,
    rawPreview: res.content.slice(0, 4000),
    debugError: '',
  };
}

function initArcMechanically({ chatState, globalSettings, runtimeData, probe, customModuleIds, customSkeletonId, themePrompt, contextLayers, rng, error }) {
  const targetModules = resolveArcModules(chatState, runtimeData, globalSettings, probe, customModuleIds);
  const skeleton = selectSkeleton(targetModules, runtimeData, globalSettings, probe, customSkeletonId, rng);
  const primaryIds = targetModules.slice(0, 3).map((m) => m.id);
  return {
    engineType: 'mechanical',
    modelName: '本地机械组装',
    diagnosis: {
      currentScene: '承接当前剧情',
      atmosphere: '自然延续',
      relationship: '如常互动',
    },
    hookTexts: [],
    alreadyHappened: '',
    skeletonId: skeleton?.id || customSkeletonId || '',
    primaryModuleIds: primaryIds.length ? primaryIds : ['M01', 'M02'],
    spiceModuleId: primaryIds.length >= 3 ? primaryIds[2] : null,
    selectionReason: '未配置旁路 AI，使用本地机械选库',
    turnsRead: contextLayers,
    rawPreview: '',
    debugError: error ? formatWriterError(error, resolveTimeoutMs(globalSettings)) : '',
    skeleton,
  };
}

function applyActSpine(arc, spine, isFinalAct) {
  const nodes = (spine.nodes || []).slice(0, 4).map((node, idx) => ({
    ...node,
    index: idx + 1,
    status: 'ready',
    turnsSpent: 0,
    suggestedTurns: node.suggestedTurns || '1-2',
    lastJudge: null,
  }));
  arc.actTitle = spine.actTitle || arc.actTitle || '新的一幕';
  arc.actPremise = spine.actPremise || arc.actPremise || '';
  arc.nodes = nodes;
  arc.currentNodeIndex = 0;
  arc.totalStages = nodes.length;
  arc.isFinalAct = Boolean(isFinalAct);
  for (const text of spine.hookTexts || []) addRealHook(arc, text);
  arc.updatedAt = Date.now();
}

/**
 * 步骤 2：一幕 3~4 节宏观局势脊梁生成（零道具、零台词、强事件位移）。
 */
export async function buildActSpineWithAI(arc, ctx = {}) {
  if (!arc) return null;
  const runtimeData = await resolveRuntimeData(ctx);
  const globalSettings = ctx.globalSettings || {};
  const probe = resolveProbe(ctx);
  const rng = ctx.rng || Math.random;
  const isFinalAct = Boolean(arc.isFinalAct);
  const actNodeCount = computeActNodeCount(arc.plannedTurns, arc.totalTurnsSpent);
  const eventCandidates = Array.isArray(ctx.eventCandidatesOverride) && ctx.eventCandidatesOverride.length > 0
    ? ctx.eventCandidatesOverride
    : buildEventCandidates({
      arc, runtimeData, probe, globalSettings, rng, extraExcludeIds: ctx.excludeIds || null,
    });

  if (arc.engineType !== 'ai' || !hasWriterApi(globalSettings, ctx.host)) {
    const spine = buildMechanicalActSpine({
      arc,
      eventCandidates,
      skeleton: { title: arc.skeletonName || arc.skeletonId, beats: arc.skeletonBeats || FALLBACK_BEATS },
      actNodeCount,
      isFinalAct,
      rng,
    });
    applyActSpine(arc, spine, isFinalAct);
    arc.bgStatus = 'idle';
    return arc;
  }

  try {
    const { text: cleanedContextText } = extractCleanedContext(ctx.host?.chat, 6, 2400);
    const userPrompt = buildActSpinePrompt({
      arc,
      eventCandidates,
      cleanedContextText,
      alreadyHappened: ctx.alreadyHappened || arc.alreadyHappened || '',
      actIndex: arc.actIndex || 1,
      actNodeCount,
      isFinalAct,
      wantHooks: Boolean(ctx.wantHooks),
    });
    const res = await callArchitectModel(
      { systemPrompt: STAGE_ACT_SPINE_SYSTEM_PROMPT, userPrompt },
      globalSettings,
      ctx.host,
      ctx.fetchImpl || null,
    );
    const spine = parseActSpineResponse(res.content, eventCandidates, arc);
    applyActSpine(arc, spine, isFinalAct);
    arc.debug = { ...(arc.debug || {}), lastRawPreview: res.content.slice(0, 4000), lastError: '' };
    arc.modelName = res.modelName || arc.modelName;
  } catch (err) {
    const spine = buildMechanicalActSpine({
      arc,
      eventCandidates,
      skeleton: { title: arc.skeletonName || arc.skeletonId, beats: arc.skeletonBeats || FALLBACK_BEATS },
      actNodeCount,
      isFinalAct,
      rng,
    });
    applyActSpine(arc, spine, isFinalAct);
    arc.debug = { ...(arc.debug || {}), lastError: formatWriterError(err, resolveTimeoutMs(globalSettings)) };
  }
  arc.bgStatus = 'idle';
  return arc;
}

function nextStageName(arc) {
  const next = arc.nodes?.[(arc.currentNodeIndex || 0) + 1];
  if (next) return next.stage;
  return arc.isFinalAct ? '全链收束' : '下一幕新局势';
}

function suggestedMaxTurns(node) {
  const nums = String(node?.suggestedTurns || '1-2').match(/\d+/g);
  return nums && nums.length ? Number(nums[nums.length - 1]) : 2;
}

/**
 * System One 节拍裁判：三句判别句并行打分 + 非对称滞回（防早切误杀）。
 */
async function runDecisionJudge(arc, ctx, node, expectedTurn, globalSettings) {
  const nextStage = nextStageName(arc);
  const statements = [
    { id: 'STAY', text: `继续留在第 ${node.index} 节「${node.stage}」：推进里程碑「${node.exitCriteria || '出现可观测推进'}」尚未达成，当前局势还没演透，应保持本节继续推进。` },
    { id: 'ADVANCE', text: `进入下一节「${nextStage}」：最新剧情已经自然达成里程碑「${node.exitCriteria || '出现可观测推进'}」，或出现顺滑转向下一节的契机，应立刻切节。` },
    { id: 'WRAP', text: '自然结束故事链：玩家已经明显收场、睡去或彻底转向无关话题，本节与后续局势都不再需要注入。' },
  ];
  const unusedHooks = (arc.realHooks || []).filter((h) => h.enabled !== false && !h.used).slice(0, 3);
  const hookItems = unusedHooks.map((h) => ({ text: `可顺手回收的真实线头：${h.text}` }));

  const { text: cleanedContextText } = extractCleanedContext(ctx.host?.chat, 2, 1400);
  const state = [
    `【当前幕/节】: 第 ${arc.actIndex || 1} 幕 · 第 ${node.index}/${arc.nodes?.length || 1} 节 · ${node.stage}`,
    `【本节已演轮数】: ${expectedTurn}（未设硬上限）`,
    `【本节局势目标】: ${node.situationGoal || '推进当前局势'}`,
    `【过节判据 exitCriteria】: ${node.exitCriteria || '出现可观测的局势推进信号'}`,
    `【事件推力向量】: ${(node.eventVectors || []).map((v) => v.text).join(' ＋ ') || '无'}`,
    `【下一节拍位】: ${nextStage || '自然收束'}`,
    `【最近 2 轮真实对话】:\n${cleanedContextText || '（暂无）'}`,
  ].join('\n\n');

  const cfg = getDecisionConfig(globalSettings);
  const res = await scoreCandidates({
    items: [...statements, ...hookItems],
    state,
    instructions: '判断故事链节拍下一步动作（STAY / ADVANCE / WRAP 三选一）；并额外评估真实伏笔是否值得顺手回收。只按语义契合度打分。',
    globalSettings,
    timeoutMs: cfg.arcTimeoutMs,
  });

  if (ctx.chatState && ctx.chatState.activeArc !== arc) return;
  if ((node.turnsSpent || 0) !== expectedTurn) return;

  const stay = res.scores[0] || 0;
  const advance = res.scores[1] || 0;
  const wrap = res.scores[2] || 0;
  const range = (Math.max(stay, advance, wrap) - Math.min(stay, advance, wrap)) || 1;

  const hookScores = res.scores.slice(3);
  const bestHookScore = Math.max(stay, advance, wrap);
  hookScores.forEach((score, idx) => {
    if (score > bestHookScore && unusedHooks[idx] && !node.boundHookText) {
      node.boundHookText = unusedHooks[idx].text;
    }
  });

  node.lastJudge = {
    decision: 'STAY',
    reason: `决策 S${stay.toFixed(2)}/A${advance.toFixed(2)}/W${wrap.toFixed(2)}`,
    turn: expectedTurn,
  };

  if (expectedTurn > 0 && wrap > stay + 0.35 * range && wrap > advance + 0.35 * range) {
    node.lastJudge.decision = 'WRAP';
    arc.isFadingOut = true;
    return;
  }
  if (advance > stay + 0.15 * range) {
    node.lastJudge.decision = 'ADVANCE';
    await advanceArcNode(arc, ctx);
  }
}

/**
 * 调用 3：基于 exitCriteria 的精准节拍裁判 + 增量伏笔捕捉。
 * nodeMaxTurns = 0 时不设单节硬上限，裁判 STAY 可一直留。
 */
export async function judgePacingAsync(arc, ctx = {}) {
  if (!arc || !['ai_judge', 'decision_judge'].includes(arc.pacingMode) || arc.isFadingOut) return arc;
  if (arc.paused) return arc;
  if (arc.bgStatus && arc.bgStatus !== 'idle') return arc;
  const node = arc.nodes?.[arc.currentNodeIndex];
  if (!node || node.status !== 'ready') return arc;

  const globalSettings = ctx.globalSettings || {};
  const expectedArcId = arc.arcId;
  const expectedIndex = arc.currentNodeIndex;
  const expectedTurn = node.turnsSpent || 0;
  const nodeMaxTurns = Math.max(0, Number(globalSettings?.arcNodeMaxTurns) || 0);

  // 仅当用户在设置中显式填写了单节上限时才强切。
  if (nodeMaxTurns > 0 && expectedTurn >= nodeMaxTurns) {
    await advanceArcNode(arc, ctx);
    return arc;
  }

  // System One 节拍裁判：三句自然语言判别打分 + 非对称滞回防抖。
  if (arc.pacingMode === 'decision_judge' && isDecisionAvailable(globalSettings)) {
    arc.bgStatus = 'judging';
    try {
      await runDecisionJudge(arc, ctx, node, expectedTurn, globalSettings);
    } catch (err) {
      arc.debug = { ...(arc.debug || {}), lastError: formatWriterError(err, resolveTimeoutMs(globalSettings)) };
    } finally {
      arc.bgStatus = 'idle';
    }
    return arc;
  }

  if (!hasWriterApi(globalSettings, ctx.host)) {
    if (expectedTurn >= suggestedMaxTurns(node)) await advanceArcNode(arc, ctx);
    return arc;
  }

  arc.bgStatus = 'judging';
  try {
    const { text: cleanedContextText } = extractCleanedContext(ctx.host?.chat, 2, 1400);
    const userPrompt = buildJudgePrompt({ arc, node, nextStage: nextStageName(arc), cleanedContextText });
    const res = await callArchitectModel(
      { systemPrompt: STAGE_JUDGE_SYSTEM_PROMPT, userPrompt },
      globalSettings,
      ctx.host,
      ctx.fetchImpl || null,
    );

    if (ctx.chatState && ctx.chatState.activeArc !== arc) return arc;
    if (arc.arcId !== expectedArcId || arc.currentNodeIndex !== expectedIndex) return arc;
    if ((node.turnsSpent || 0) !== expectedTurn) return arc;

    const fallback = expectedTurn >= suggestedMaxTurns(node) ? 'ADVANCE' : 'STAY';
    const judge = parsePacingJudgeResponse(res.content, fallback);
    node.lastJudge = { decision: judge.decision, reason: judge.reason, turn: expectedTurn };
    if (judge.newHook) addRealHook(arc, judge.newHook);
    arc.debug = { ...(arc.debug || {}), lastRawPreview: res.content.slice(0, 4000), lastError: '' };

    if (judge.decision === 'ADVANCE') {
      await advanceArcNode(arc, ctx);
    } else if (judge.decision === 'WRAP') {
      arc.isFadingOut = true;
    }
  } catch (err) {
    arc.debug = { ...(arc.debug || {}), lastError: formatWriterError(err, resolveTimeoutMs(globalSettings)) };
  } finally {
    arc.bgStatus = 'idle';
  }
  return arc;
}

function markBoundHookUsed(arc, node) {
  if (!arc || !node) return;
  if (node.boundHookId) markHookUsed(arc, node.boundHookId);
  else if (node.boundHookText && Array.isArray(arc.realHooks)) {
    const hook = arc.realHooks.find((h) => h.text === node.boundHookText);
    if (hook) hook.used = true;
  }
}

function computeIsFinalAct(arc) {
  const planned = Math.max(0, Number(arc?.plannedTurns) || 0);
  if (planned === 0) return false;
  return planned - (Number(arc.totalTurnsSpent) || 0) <= 8;
}

function appendActHistory(arc) {
  const stages = (arc.nodes || []).map((node) => node.stage).filter(Boolean).join(' → ');
  const summary = `第${arc.actIndex || 1}幕「${arc.actTitle || '未命名'}」：${stages || '局势推进'}`;
  arc.actHistory = [...(arc.actHistory || []), summary].slice(-6);
  arc.lastActSummary = summary;
}

function archiveActVectors(arc) {
  const ids = new Set(arc.usedEventIds || []);
  for (const node of arc.nodes || []) {
    for (const vec of node.eventVectors || []) {
      if (vec?.id) ids.add(vec.id);
    }
  }
  arc.usedEventIds = Array.from(ids).slice(-400);
}

function markArcCompleted(arc) {
  arc.completed = true;
  arc.isFadingOut = true;
  arc.bgStatus = 'idle';
  arc.bgStatusText = '';
}

/**
 * 幕间滚动续编：归档前情 → 调用步骤 1 重新选库 → 调用步骤 2 生成新一幕 3~4 节脊梁。
 * 失败时静默降级为机械抽词，绝不阻塞聊天。
 */
export async function rollNextActWithAI(arc, ctx = {}) {
  if (!arc) return null;
  if (arc.bgStatus === 'rolling_act') return arc;
  appendActHistory(arc);
  archiveActVectors(arc);
  arc.actIndex = (Number(arc.actIndex) || 1) + 1;
  arc.isFinalAct = computeIsFinalAct(arc);
  arc.bgStatus = 'rolling_act';
  arc.bgStatusText = `正在续编第${arc.actIndex}幕...`;
  arc.updatedAt = Date.now();

  const runtimeData = await resolveRuntimeData(ctx);
  const globalSettings = ctx.globalSettings || {};
  const probe = resolveProbe(ctx);
  const rng = ctx.rng || Math.random;
  const alreadyHappened = arc.lastActSummary || '';
  const hasApi = arc.engineType === 'ai' && hasWriterApi(globalSettings, ctx.host);
  const actEngineMode = resolveArcEngineMode(globalSettings, ctx.host);
  const useDecision = isDecisionAvailable(globalSettings) && (actEngineMode === 'dual_core' || actEngineMode === 'decision_fast');

  let decisionSetup = null;
  if (useDecision) {
    try {
      decisionSetup = await selectArcSetupWithDecision({
        chatState: ctx.chatState,
        globalSettings,
        runtimeData,
        probe,
        host: ctx.host,
        themePrompt: arc.themePrompt || '',
        actIndex: arc.actIndex,
        actHistory: arc.actHistory || [],
        avoidSkeletonId: arc.skeletonId || '',
        spiceMix: globalSettings.arcSpiceMix || 'light',
      });
    } catch {
      decisionSetup = null;
    }
  }

  let init = null;
  try {
    if (hasApi && !decisionSetup) {
      init = await initArcWithAI({
        chatState: ctx.chatState,
        globalSettings,
        runtimeData,
        probe,
        host: ctx.host,
        themePrompt: arc.themePrompt || '',
        contextLayers: arc.contextLayers || DEFAULT_CONTEXT_LAYERS,
        preferredModuleIds: null,
        customSkeletonId: null,
        spiceMix: globalSettings.arcSpiceMix || 'light',
        fetchImpl: ctx.fetchImpl || null,
        rng,
        actIndex: arc.actIndex,
        actHistory: arc.actHistory || [],
        avoidSkeletonId: arc.skeletonId || '',
      });
    }
  } catch (err) {
    arc.debug = { ...(arc.debug || {}), lastError: formatWriterError(err, resolveTimeoutMs(globalSettings)) };
  }
  if (!init) {
    init = initArcMechanically({
      chatState: ctx.chatState,
      globalSettings,
      runtimeData,
      probe,
      customModuleIds: null,
      customSkeletonId: null,
      themePrompt: arc.themePrompt || '',
      contextLayers: arc.contextLayers || DEFAULT_CONTEXT_LAYERS,
      rng,
      error: null,
    });
  }
  if (decisionSetup) {
    init.skeletonId = decisionSetup.skeletonId || init.skeletonId;
    init.primaryModuleIds = decisionSetup.primaryModuleIds || init.primaryModuleIds;
    init.spiceModuleId = decisionSetup.spiceModuleId || null;
    init.selectionReason = decisionSetup.selectionReason || init.selectionReason;
    if (actEngineMode === 'dual_core') init.engineType = 'ai';
  }

  const allSkeletons = runtimeData?.storyArcSkeletons?.skeletons || [];
  const skeleton = init.skeleton
    || allSkeletons.find((s) => s.id === init.skeletonId)
    || allSkeletons[0]
    || { id: '', title: '故事链', beats: FALLBACK_BEATS };

  arc.engineType = init.engineType === 'ai' ? 'ai' : arc.engineType;
  arc.skeletonId = skeleton.id || init.skeletonId || arc.skeletonId;
  arc.skeletonName = skeleton.title || arc.skeletonName;
  arc.skeletonBeats = skeleton.beats || FALLBACK_BEATS;
  arc.primaryModuleIds = init.primaryModuleIds || arc.primaryModuleIds;
  arc.spiceModuleId = init.spiceModuleId || null;
  arc.selectionReason = init.selectionReason || arc.selectionReason;
  arc.diagnosis = init.diagnosis || arc.diagnosis;
  arc.alreadyHappened = init.alreadyHappened || alreadyHappened;
  for (const text of init.hookTexts || []) addRealHook(arc, text);

  try {
    let decisionCandidates = null;
    if (decisionSetup) {
      try {
        decisionCandidates = await filterEventLeverageWithDecision({ arc, runtimeData, probe, globalSettings, host: ctx.host, rng });
      } catch {
        decisionCandidates = null;
      }
    }
    if (actEngineMode === 'decision_fast' && decisionSetup) {
      const skeletonForSpine = { title: arc.skeletonName || arc.skeletonId, beats: arc.skeletonBeats || FALLBACK_BEATS };
      const spine = buildMechanicalActSpine({
        arc,
        eventCandidates: decisionCandidates || buildEventCandidates({ arc, runtimeData, probe, globalSettings, rng }),
        skeleton: skeletonForSpine,
        actNodeCount: computeActNodeCount(arc.plannedTurns, arc.totalTurnsSpent),
        isFinalAct: arc.isFinalAct,
        rng,
      });
      applyActSpine(arc, spine, arc.isFinalAct);
      arc.decisionFast = true;
    } else {
      await buildActSpineWithAI(arc, {
        ...ctx,
        runtimeData,
        globalSettings,
        probe,
        rng,
        alreadyHappened: arc.alreadyHappened,
        excludeIds: arc.usedEventIds || null,
        eventCandidatesOverride: decisionCandidates,
        wantHooks: actEngineMode === 'dual_core',
      });
    }
  } finally {
    arc.bgStatus = 'idle';
    arc.bgStatusText = '';
    arc.updatedAt = Date.now();
  }
  return arc;
}

/**
 * 推进到下一节；本幕最后一节完成时自动滚入下一幕（终幕则圆满归档）。
 */
export async function advanceArcNode(arc, ctx = {}) {
  if (!arc) return null;
  if (arc.bgStatus === 'rolling_act') return arc;
  const node = arc.nodes?.[arc.currentNodeIndex];
  if (node && node.status !== 'done') {
    node.status = 'done';
    markBoundHookUsed(arc, node);
  }

  if ((arc.currentNodeIndex || 0) + 1 < (arc.nodes?.length || 0)) {
    arc.currentNodeIndex = (arc.currentNodeIndex || 0) + 1;
    arc.bgStatus = 'idle';
    return arc;
  }

  const planned = Math.max(0, Number(arc.plannedTurns) || 0);
  if (arc.isFadingOut || arc.isFinalAct || (planned > 0 && (arc.totalTurnsSpent || 0) >= planned)) {
    markArcCompleted(arc);
    return arc;
  }

  await rollNextActWithAI(arc, ctx);
  arc.bgStatus = 'idle';
  return arc;
}

/**
 * 手动“提前滚入下一幕”：跳过本幕剩余节点，直接归档并滚动。
 */
export async function forceNextAct(arc, ctx = {}) {
  if (!arc) return null;
  for (let i = arc.currentNodeIndex || 0; i < (arc.nodes?.length || 0); i += 1) {
    const node = arc.nodes[i];
    if (!node) continue;
    node.status = 'done';
    markBoundHookUsed(arc, node);
  }
  if (arc.isFinalAct || arc.isFadingOut) {
    markArcCompleted(arc);
    return arc;
  }
  await rollNextActWithAI(arc, ctx);
  arc.bgStatus = 'idle';
  return arc;
}

export async function manualAdvanceArc(chatState, ctx = {}) {
  if (!chatState?.activeArc) return null;
  return advanceArcNode(chatState.activeArc, { ...ctx, chatState });
}

/**
 * 重构本幕：保留 actIndex / 累计轮数，重新采样事件杠杆并生成新的 3~4 节脊梁。
 */
export async function reweaveCurrentAct(arc, ctx = {}) {
  if (!arc) return null;
  const currentIds = [];
  for (const node of arc.nodes || []) {
    for (const vec of node.eventVectors || []) {
      if (vec?.id) currentIds.push(vec.id);
    }
  }
  arc.usedEventIds = Array.from(new Set([...(arc.usedEventIds || []), ...currentIds])).slice(-400);
  arc.bgStatus = 'rolling_act';
  arc.bgStatusText = '正在重构本幕...';
  try {
    await buildActSpineWithAI(arc, {
      ...ctx,
      alreadyHappened: ctx.alreadyHappened || arc.alreadyHappened || '',
      excludeIds: [...(arc.usedEventIds || []), ...currentIds],
    });
  } finally {
    arc.bgStatus = 'idle';
    arc.bgStatusText = '';
    arc.updatedAt = Date.now();
  }
  return arc;
}

export async function reweaveRemainingArc(chatState, ctx = {}) {
  return reweaveCurrentAct(chatState?.activeArc, { ...ctx, chatState });
}

/**
 * 单节即时重roll：只换当前节的推力向量/局势目标，不动故事链进度。
 * AI 模式走一次极轻量单节微调用；失败或机械模式下降级为毫秒级机械重抽 2 条向量。
 */
export async function rerollCurrentArcNode(arc, ctx = {}) {
  if (!arc) return null;
  const node = arc.nodes?.[arc.currentNodeIndex];
  if (!node) return null;

  const runtimeData = await resolveRuntimeData(ctx);
  const globalSettings = ctx.globalSettings || {};
  const probe = resolveProbe(ctx);
  const rng = ctx.rng || Math.random;
  const oldIds = (node.eventVectors || []).map((v) => v?.id).filter(Boolean);
  const eventCandidates = buildEventCandidates({
    arc,
    runtimeData,
    probe,
    globalSettings,
    rng,
    extraExcludeIds: oldIds,
    moduleCount: 8,
    macroCount: 4,
  });

  if (eventCandidates.length === 0) return arc;

  const useAi = arc.engineType === 'ai' && hasWriterApi(globalSettings, ctx.host);
  let applied = null;

  if (useAi) {
    try {
      const { text: cleanedContextText } = extractCleanedContext(ctx.host?.chat, 2, 1600);
      const userPrompt = buildNodeRerollPrompt({
        arc,
        node,
        eventCandidates,
        cleanedContextText,
        alreadyHappened: ctx.alreadyHappened || arc.alreadyHappened || '',
      });
      const res = await callArchitectModel(
        { systemPrompt: STAGE_NODE_REROLL_SYSTEM_PROMPT, userPrompt },
        globalSettings,
        ctx.host,
        ctx.fetchImpl || null,
      );
      applied = parseNodeRerollResponse(res.content, eventCandidates, node);
      arc.debug = { ...(arc.debug || {}), lastRawPreview: res.content.slice(0, 4000), lastError: '' };
      arc.modelName = res.modelName || arc.modelName;
    } catch (err) {
      arc.debug = { ...(arc.debug || {}), lastError: formatWriterError(err, resolveTimeoutMs(globalSettings)) };
      applied = null;
    }
  }

  if (!applied) {
    const picked = sampleUnique(eventCandidates, 2, rng);
    if (picked.length === 0) return arc;
    applied = {
      stage: node.stage || '推进',
      eventVectors: picked.map((v) => ({ id: v.id, moduleId: v.moduleId, text: v.text })),
      situationGoal: safeTextCap(node.situationGoal || '推动当前局势产生明确的外部变化与关系位移'),
      exitCriteria: safeTextCap(node.exitCriteria || '出现可观测的局势推进信号，可进入下一节'),
    };
  }

  node.stage = (applied.stage || node.stage || '推进').slice(0, 12);
  node.eventVectors = applied.eventVectors;
  node.situationGoal = applied.situationGoal;
  node.exitCriteria = applied.exitCriteria;
  node.lastJudge = null;
  arc.usedEventIds = Array.from(new Set([...(arc.usedEventIds || []), ...oldIds])).slice(-400);
  arc.updatedAt = Date.now();
  return arc;
}

export function extendNodeTurns(chatState) {
  const arc = chatState?.activeArc;
  if (!arc) return false;
  const node = arc.nodes?.[arc.currentNodeIndex];
  if (!node) return false;
  const upper = suggestedMaxTurns(node);
  node.suggestedTurns = `1-${Math.min(9, upper + 1)}`;
  return true;
}

export function advanceNodeNow(chatState) {
  const arc = chatState?.activeArc;
  if (!arc) return { advanced: false, ended: false };
  const node = arc.nodes?.[arc.currentNodeIndex];
  if (node) node.status = 'done';
  if ((arc.currentNodeIndex || 0) + 1 < (arc.nodes?.length || 0)) {
    arc.currentNodeIndex = (arc.currentNodeIndex || 0) + 1;
    return { advanced: true, ended: false };
  }
  markArcCompleted(arc);
  return { advanced: false, ended: true };
}

export function fadeOutArc(chatState) {
  if (!chatState?.activeArc) return false;
  chatState.activeArc.isFadingOut = true;
  return true;
}

export function cancelActiveArc(chatState) {
  if (!chatState) return false;
  chatState.activeArc = null;
  return true;
}

/**
 * 起链：步骤 1 场记诊断/伏笔雷达/选库，步骤 2 生成第 1 幕 3~4 节宏观局势脊梁。
 * plannedTurns = 0 表示 ∞ 无限滚动连载。
 */
const DECISION_ARC_SETUP_INSTRUCTIONS = [
  '你是长线 Roleplay 的【故事链策划】。下面给出当前语境、用户核心主题，以及全部可选叙事骨架与叙事模块。',
  '请判断每一套骨架/每一个模块与「用户核心主题 + 当前剧情氛围 + 在场人物」的契合度：',
  '1. 高度契合、能自然长成有推进力的故事 → 高分；',
  '2. 与主题无关、与当前氛围冲突、或与「上一幕已用骨架」重复 → 0 分；',
  '3. 末尾「噪音」项代表完全不相关的生硬拼贴，正常应显著低于真实候选；',
  '4. 严肃/优雅的角色避免挑选违背体面或智商的搞笑方向，M02 活人毛边在宏观故事中降权。',
].join('\n');

const DECISION_LEVERAGE_INSTRUCTIONS = [
  '你是长线 Roleplay 的【事件杠杆筛选器】。下面每条候选是一个「事件推力向量」，用于推动下一幕局势位移。',
  '评分标准：',
  '1. 与当前主题、场景、人物关系高度相关，能制造空间转移、信息交锋、人际事件或外部变量 → 高分；',
  '2. 只是静态氛围、原地打转、重复已演内容、或纯微表情细节 → 0 分；',
  '3. 与当前情绪/场景冲突或角色当下无法触发 → 0 分。',
].join('\n');

export function resolveArcEngineMode(globalSettings, host) {
  const requested = globalSettings?.arcEngineMode || 'dual_core';
  const hasDecision = isDecisionAvailable(globalSettings);
  const hasLlm = hasWriterApi(globalSettings, host);
  if (requested === 'mechanical') return 'mechanical';
  if (requested === 'decision_fast') return hasDecision ? 'decision_fast' : (hasLlm ? 'llm_only' : 'mechanical');
  if (requested === 'llm_only') return hasLlm ? 'llm_only' : (hasDecision ? 'decision_fast' : 'mechanical');
  if (hasDecision && hasLlm) return 'dual_core';
  if (hasDecision) return 'decision_fast';
  if (hasLlm) return 'llm_only';
  return 'mechanical';
}

async function selectArcSetupWithDecision({
  chatState, globalSettings, runtimeData, probe, host,
  themePrompt, actIndex = 1, actHistory = [], avoidSkeletonId = '', spiceMix = 'light',
}) {
  const skeletonCatalog = buildSkeletonCatalog(runtimeData, probe, globalSettings);
  const moduleCatalog = buildModuleCatalog(runtimeData, probe, globalSettings);
  if (skeletonCatalog.length === 0 && moduleCatalog.length === 0) return null;

  const contextLayers = globalSettings?.arcContextTurns ?? DEFAULT_CONTEXT_LAYERS;
  const { text: cleanedContextText } = extractCleanedContext(host?.chat, contextLayers);
  const themeLine = `【用户核心主题（最高优先级）】: ${themePrompt || '延续当前剧情氛围，自由立意'}`;
  const state = [
    themeLine,
    `【当前幕数】: 第 ${actIndex} 幕`,
    (actHistory || []).length ? `【前情幕纲（最近 6 幕）】:\n${actHistory.map((x) => `- ${x}`).join('\n')}` : '',
    avoidSkeletonId ? `【上一幕已用骨架】: ${avoidSkeletonId}（本幕必须评 0 分）` : '',
    `【最近真实剧情上下文】:\n${cleanedContextText || '（新开局，暂无历史对话）'}`,
    `【角色锚点】:\n${readCharacterAnchors(host).map((c) => `- ${c.name}: ${c.summary || '参考最近对话'}`).join('\n') || '（从最近对话识别）'}`,
    themeLine,
  ].filter(Boolean).join('\n\n');

  const skeletonItems = skeletonCatalog.map((sk) => ({
    text: `骨架 ${sk.id}｜${sk.title}：${(sk.beats || []).join(' → ')}`,
    kind: 'skeleton',
    id: sk.id,
  }));
  const moduleItems = moduleCatalog.map((m) => ({
    text: `模块 ${m.id}｜${m.name}（${m.familyName || m.family || ''}）`,
    kind: 'module',
    id: m.id,
    family: m.family || '',
  }));
  const noiseText = '与用户主题、当前场景和在场人物完全无关的生硬拼贴，纯粹凑数。';
  const items = [...skeletonItems, ...moduleItems, { text: noiseText, kind: 'noise', id: '__noise__' }];

  const cfg = getDecisionConfig(globalSettings);
  const res = await scoreCandidates({
    items,
    state,
    instructions: DECISION_ARC_SETUP_INSTRUCTIONS,
    globalSettings,
    timeoutMs: cfg.arcTimeoutMs,
  });

  const scored = items.map((item, idx) => ({ ...item, score: Number(res.scores[idx]) || 0 }));
  const noiseScore = scored.find((x) => x.kind === 'noise')?.score ?? 0;
  const skeletonScored = scored.filter((x) => x.kind === 'skeleton').sort((a, b) => b.score - a.score);
  const moduleScored = scored.filter((x) => x.kind === 'module').sort((a, b) => b.score - a.score);
  const skeletonPick = skeletonScored[0];
  if (!skeletonPick) return null;

  const primary = moduleScored.filter((m) => m.score > noiseScore).slice(0, 3);
  const primaryIds = (primary.length > 0 ? primary : moduleScored.slice(0, 3)).map((m) => m.id);

  let spiceModuleId = null;
  if (spiceMix !== 'off') {
    const families = new Set(primary.map((m) => m.family).filter(Boolean));
    const spicePick = moduleScored.find((m) => !primaryIds.includes(m.id) && m.score > noiseScore && (!m.family || !families.has(m.family)));
    spiceModuleId = spicePick?.id || null;
  }

  return {
    skeletonId: skeletonPick.id,
    primaryModuleIds: primaryIds,
    spiceModuleId,
    selectionReason: `🧠 决策精选：骨架 ${skeletonPick.id}(${skeletonPick.score.toFixed(2)})｜模块 ${primaryIds.join(',')}${spiceModuleId ? `｜调剂 ${spiceModuleId}` : ''}`,
    durationMs: res.durationMs,
    protocolUsed: res.protocolUsed,
    scores: scored.map((x) => ({ id: x.id, kind: x.kind, score: x.score })),
  };
}

async function filterEventLeverageWithDecision({ arc, runtimeData, probe, globalSettings, host, rng }) {
  const used = collectActVectorIds(arc);
  const moduleIds = [...(arc.primaryModuleIds || []), arc.spiceModuleId].filter(Boolean);
  const modById = new Map((runtimeData?.storyArcVectors?.modules || []).map((m) => [m.id, m]));

  const modulePool = [];
  for (const id of moduleIds) {
    const mod = modById.get(id);
    for (const vec of mod?.vectors || []) {
      if (!vec?.id || used.has(vec.id)) continue;
      if (!checkItemEligibility(vec, probe, globalSettings)) continue;
      modulePool.push({ id: vec.id, moduleId: mod.id, text: vec.text });
    }
  }
  const macroPool = [];
  for (const dim of runtimeData?.storyArcVectors?.dimensions || []) {
    if (!MACRO_DIM_IDS.has(dim.id)) continue;
    for (const vec of dim.vectors || []) {
      if (!vec?.id || used.has(vec.id)) continue;
      if (!checkItemEligibility(vec, probe, globalSettings)) continue;
      macroPool.push({ id: vec.id, moduleId: dim.id, text: vec.text });
    }
  }

  const sampled = [
    ...sampleUnique(modulePool, 120, rng),
    ...sampleUnique(macroPool, 40, rng),
  ];
  if (sampled.length === 0) return null;

  const { text: cleanedContextText } = extractCleanedContext(host?.chat, 6, 1600);
  const state = [
    `【核心主题】: ${arc.themePrompt || '延续当前剧情'}`,
    `【场记诊断】: 场景 ${arc.diagnosis?.currentScene || '承接当前'}｜氛围 ${arc.diagnosis?.atmosphere || '自然'}｜关系 ${arc.diagnosis?.relationship || '如常'}`,
    `【本幕大纲】: ${arc.actPremise || arc.actTitle || '推动局势位移'}`,
    `【已发生、禁止重演】: ${arc.alreadyHappened || '承接最新剧情'}`,
    `【最近真实对话】:\n${cleanedContextText || '（暂无）'}`,
  ].join('\n\n');

  const cfg = getDecisionConfig(globalSettings);
  const res = await scoreCandidates({
    items: sampled.map((v) => ({ text: v.text })),
    state,
    instructions: DECISION_LEVERAGE_INSTRUCTIONS,
    globalSettings,
    timeoutMs: cfg.arcTimeoutMs,
  });

  return sampled
    .map((v, idx) => ({ ...v, score: Number(res.scores[idx]) || 0 }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 20);
}

export async function createStoryArc({
  chatState, globalSettings, runtimeData, probe: probeInput, host,
  totalTurns = 5, userPitch = '', customModuleIds = null, customSkeletonId = null,
  contextTurns = null, spiceMix = null, pacingMode = null,
  onProgress = null, fetchImpl = null, rng = Math.random,
}) {
  const probe = probeInput || {
    turnCount: 0, isGroup: false, npcCount: null, affinityTier: null,
    lastUserIndex: -1, lastUserText: '', lastUserHash: '',
  };
  const startTime = Date.now();
  const themePrompt = String(userPitch || '').trim();
  const contextLayers = contextTurns ?? globalSettings?.arcContextTurns ?? DEFAULT_CONTEXT_LAYERS;
  const effectiveSpiceMix = spiceMix ?? globalSettings?.arcSpiceMix ?? 'light';
  const plannedTurns = Math.max(0, Math.floor(Number(totalTurns) || 0));
  const hasApi = hasWriterApi(globalSettings, host);
  const arcEngineMode = resolveArcEngineMode(globalSettings, host);
  const useDecision = arcEngineMode === 'dual_core' || arcEngineMode === 'decision_fast';

  let decisionSetup = null;
  if (useDecision) {
    onProgress?.({ stage: 1, label: '🧠 1/3 决策模型精选骨架与主模块' });
    try {
      decisionSetup = await selectArcSetupWithDecision({
        chatState,
        globalSettings,
        runtimeData,
        probe,
        host,
        themePrompt,
        actIndex: 1,
        actHistory: [],
        avoidSkeletonId: '',
        spiceMix: effectiveSpiceMix,
      });
    } catch {
      decisionSetup = null;
    }
  }

  let init = null;
  if (decisionSetup) {
    init = initArcMechanically({
      chatState, globalSettings, runtimeData, probe,
      customModuleIds, customSkeletonId, themePrompt, contextLayers, rng,
      error: null,
    });
    init.skeletonId = decisionSetup.skeletonId || init.skeletonId;
    init.primaryModuleIds = decisionSetup.primaryModuleIds || init.primaryModuleIds;
    init.spiceModuleId = decisionSetup.spiceModuleId || null;
    init.selectionReason = decisionSetup.selectionReason || init.selectionReason;
    init.engineType = arcEngineMode === 'dual_core' ? 'ai' : 'mechanical';
    init.modelName = arcEngineMode === 'dual_core' ? '双核旗舰（决策+LLM）' : '🧠 纯决策极速链';
  } else if (hasApi) {
    onProgress?.({ stage: 1, label: '1/3 场记诊断与真实伏笔雷达' });
    try {
      init = await initArcWithAI({
        chatState,
        globalSettings,
        runtimeData,
        probe,
        host,
        themePrompt,
        contextLayers,
        preferredModuleIds: customModuleIds,
        customSkeletonId,
        spiceMix: effectiveSpiceMix,
        fetchImpl,
        rng,
        actIndex: 1,
        actHistory: [],
        avoidSkeletonId: '',
      });
    } catch (err) {
      init = initArcMechanically({
        chatState, globalSettings, runtimeData, probe,
        customModuleIds, customSkeletonId, themePrompt, contextLayers, rng, error: err,
      });
    }
  } else {
    init = initArcMechanically({
      chatState, globalSettings, runtimeData, probe,
      customModuleIds, customSkeletonId, themePrompt, contextLayers, rng,
      error: globalSettings?.writerApi?.mode === 'mechanical' ? { code: 'MECHANICAL_ONLY', message: 'mechanical_only' } : { code: 'NO_API', message: 'no_api' },
    });
  }

  const allSkeletons = runtimeData?.storyArcSkeletons?.skeletons || [];
  const skeleton = init.skeleton
    || allSkeletons.find((s) => s.id === init.skeletonId)
    || allSkeletons[0]
    || { id: '', title: '故事链', beats: FALLBACK_BEATS };

  const arc = {
    arcId: `arc_${Date.now().toString(36)}`,
    engineType: init.engineType,
    modelName: init.modelName || (init.engineType === 'ai' ? 'AI总编剧' : '本地机械组装'),
    arcTitle: buildArcTitle(themePrompt, skeleton),
    themePrompt,
    skeletonId: skeleton.id || init.skeletonId || '',
    skeletonName: skeleton.title || '',
    skeletonBeats: skeleton.beats || FALLBACK_BEATS,
    primaryModuleIds: init.primaryModuleIds || [],
    spiceModuleId: init.spiceModuleId || null,
    selectionReason: init.selectionReason || '',
    pacingMode: pacingMode || (init.engineType === 'ai' ? 'ai_judge' : 'fixed_turns'),
    contextLayers,
    diagnosis: init.diagnosis,
    alreadyHappened: init.alreadyHappened || '',
    realHooks: buildHooksFromTexts(init.hookTexts),
    plannedTurns,
    totalTurns: plannedTurns,
    totalTurnsSpent: 0,
    actIndex: 1,
    actHistory: [],
    actTitle: '',
    actPremise: '',
    usedEventIds: [],
    isFinalAct: plannedTurns > 0 && plannedTurns <= 8,
    currentNodeIndex: 0,
    totalStages: 0,
    nodes: [],
    bgStatus: 'idle',
    bgStatusText: '',
    paused: false,
    engineMode: arcEngineMode,
    decisionFast: arcEngineMode === 'decision_fast',
    decisionMeta: decisionSetup
      ? {
        durationMs: decisionSetup.durationMs,
        protocolUsed: decisionSetup.protocolUsed,
        reason: decisionSetup.selectionReason,
      }
      : null,
    isFadingOut: false,
    completed: false,
    debug: {
      lastRawPreview: init.rawPreview || '',
      lastError: init.debugError || '',
    },
    fallbackReason: init.debugError || '',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  const ctx = { chatState, globalSettings, runtimeData, probe, host, fetchImpl, rng };

  let decisionCandidates = null;
  if (useDecision && decisionSetup) {
    try {
      onProgress?.({ stage: 2, label: '🧠 2/3 决策模型精准筛事件杠杆' });
      decisionCandidates = await filterEventLeverageWithDecision({ arc, runtimeData, probe, globalSettings, host, rng });
    } catch {
      decisionCandidates = null;
    }
  }

  if (arcEngineMode === 'decision_fast') {
    onProgress?.({ stage: 3, label: '🧠 3/3 纯决策极速编排（零 LLM 等待）' });
    const spine = buildMechanicalActSpine({
      arc,
      eventCandidates: decisionCandidates || buildEventCandidates({ arc, runtimeData, probe, globalSettings, rng }),
      skeleton,
      actNodeCount: computeActNodeCount(plannedTurns, 0),
      isFinalAct: arc.isFinalAct,
      rng,
    });
    applyActSpine(arc, spine, arc.isFinalAct);
  } else {
    if (arc.engineType === 'ai') {
      onProgress?.({ stage: 2, label: '2/3 规划第 1 幕宏观局势脊梁' });
    }
    await buildActSpineWithAI(arc, {
      ...ctx,
      alreadyHappened: arc.alreadyHappened,
      excludeIds: null,
      eventCandidatesOverride: decisionCandidates,
      wantHooks: arcEngineMode === 'dual_core',
    });
  }

  if (!arc.nodes.some((node) => node.status === 'ready')) {
    onProgress?.({ stage: 3, label: '3/3 机械兜底生成局势脊梁' });
    const candidates = decisionCandidates || buildEventCandidates({ arc, runtimeData, probe, globalSettings, rng });
    const spine = buildMechanicalActSpine({
      arc,
      eventCandidates: candidates,
      skeleton,
      actNodeCount: computeActNodeCount(plannedTurns, 0),
      isFinalAct: arc.isFinalAct,
      rng,
    });
    applyActSpine(arc, spine, arc.isFinalAct);
  }

  arc.updatedAt = Date.now();
  arc.durationMs = Date.now() - startTime;
  return arc;
}

export async function regenerateArcWithFreshVectors(arc, ctx = {}) {
  if (!arc) return null;
  return createStoryArc({
    ...ctx,
    totalTurns: Number(arc.plannedTurns) || 0,
    userPitch: arc.themePrompt || '',
    customModuleIds: null,
    customSkeletonId: null,
    contextTurns: arc.contextLayers || null,
    pacingMode: arc.pacingMode || null,
  });
}

/**
 * 兼容旧调用：把“扩幕”解释为直接滚入下一幕。
 */
export async function expandNextAct(arc, ctx = {}) {
  return rollNextActWithAI(arc, ctx);
}
````

#### `src/lifecycle.js`（1085 行）

```js
import {
  ALLOWED_GENERATION_TYPES,
  PROMPT_TAG,
  createDefaultBlocks,
} from './constants.js';
import { getGlobalSettings, getChatState, saveChatState, saveGlobalSettings, appendHistory, writeFloorSnapshot } from './storage.js';
import { probeContext } from './contextProbe.js';
import { stripInlineRoll } from './inlineRollParser.js';
import { roll1d100, rollOnce, createStagedRoll, stagedRollToDecision, getDiceSettings, stageSwipeReroll, registerDiceRuntimeProvider, rerollDiceWithMeta } from './diceEngine.js';
import { planSingleTurn, planSingleTurnSmart } from './singleTurnEngine.js';
import { composeCuePrompt } from './promptComposer.js';
import {
  advanceArcNode,
  judgePacingAsync,
  rerollCurrentArcNode as rerollArcNodeWithAI,
} from './storyArcEngine.js';

const SKIP_REASON_TEXT = {
  skipped_prob: '概率空抽',
  skipped_cooldown: '冷静期休息',
  skipped_snooze: '休眠中',
  skipped_disabled: '总开关已暂停',
  skipped_type: '非正常发送类型',
  skipped_group_dedup: '群聊首条已触发',
  skipped_empty: '当前池无可用卡',
  skipped_manual: '已手动取消本轮注入',
  skipped_off: '日常与故事链均已暂停',
};

function mapSingleReasonToStatus(reason) {
  if (reason === 'snoozed') return 'skipped_snooze';
  if (reason === 'cooldown') return 'skipped_cooldown';
  if (reason === 'empty_pool' || reason === 'empty_cards') return 'skipped_empty';
  return 'skipped_prob';
}

function diceReportFields(dice) {
  if (!dice) return {};
  return {
    diceRoll: dice.roll,
    diceTier: dice.tierLabel || '',
    diceTierShort: dice.tierShort || '',
    diceTierColor: dice.tierColor || '',
    diceVisibility: dice.visibility === 'stealth' ? 'stealth' : 'visible',
    diceDirective: dice.directive || dice.tierCue || '',
    diceAnomaly: dice.anomalyText || dice.anomaly || '',
  };
}

function diceSnapshotDetail(dice) {
  if (!dice) return null;
  return {
    roll: dice.roll,
    tierLabel: dice.tierLabel || '',
    tierShort: dice.tierShort || '',
    tierColor: dice.tierColor || '',
    visibility: dice.visibility === 'stealth' ? 'stealth' : 'visible',
    directive: dice.directive || dice.tierCue || '',
    anomalyText: dice.anomalyText || dice.anomaly || '',
  };
}

function extractTextFromMessageContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join('\n');
  }
  return '';
}

function appendTailToMessageContent(content, addition) {
  if (typeof content === 'string') {
    const trimmed = content.replace(/\s+$/, '');
    return trimmed ? `${trimmed}\n\n${addition}` : addition;
  }
  if (Array.isArray(content)) {
    const cloned = content.map((part) => (part && typeof part === 'object' ? { ...part } : part));
    for (let i = cloned.length - 1; i >= 0; i--) {
      if (cloned[i] && cloned[i].type === 'text' && typeof cloned[i].text === 'string') {
        const trimmed = cloned[i].text.replace(/\s+$/, '');
        cloned[i].text = trimmed ? `${trimmed}\n\n${addition}` : addition;
        return cloned;
      }
    }
    cloned.push({ type: 'text', text: `\n\n${addition}` });
    return cloned;
  }
  return addition;
}

export function createLifecycleController({ host, getRuntimeData, onStateUpdated = null, onLivePulse = null }) {
  let pendingTurn = null;
  let armedOneShotRoll = null;
  let forceNextTrigger = false;
  let lastTurnReportMemory = null;
  // 仅保留最近 1 条用户消息的重roll记录：已试卡 ID + 原始骰点参数。
  let turnHistory = null;

  registerDiceRuntimeProvider(getRuntimeData);

  function getStagedRoll() {
    const chatState = getChatState(host);
    return chatState?.stagedRoll || null;
  }

  function getArmedRoll() {
    return getStagedRoll() || armedOneShotRoll;
  }

  function setArmedRoll(spec) {
    armedOneShotRoll = spec || null;
    if (spec) {
      const chatState = getChatState(host);
      if (chatState.stagedRoll) {
        chatState.stagedRoll = null;
        saveChatState(host);
      }
    }
    onStateUpdated?.();
  }

  function clearStagedRoll() {
    const chatState = getChatState(host);
    chatState.stagedRoll = null;
    chatState.lastTurnLock = null;
    armedOneShotRoll = null;
    saveChatState(host);
    onStateUpdated?.();
  }

  async function stageDiceRoll(spec = {}) {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    const settings = getDiceSettings(globalSettings);
    const base = chatState.stagedRoll || armedOneShotRoll || {};
    const merged = {
      mode: spec.mode || base.mode || 'normal',
      modifier: Number(spec.modifier ?? base.modifier ?? 0) || 0,
      intent: String(spec.intent ?? base.intent ?? '').trim(),
      scaleId: spec.scaleId || base.scaleId || null,
    };

    if (settings.visibilityMode === 'stealth') {
      chatState.stagedRoll = null;
      armedOneShotRoll = { ...merged, visibility: 'stealth', manualStaged: spec.manualStaged === true };
      chatState.lastTurnLock = null;
      saveChatState(host);
      onStateUpdated?.();
      return null;
    }

    const runtimeData = await getRuntimeData();
    const result = rollOnce(merged, chatState, runtimeData, globalSettings);
    const staged = createStagedRoll(result, { visibility: 'visible', manualStaged: spec.manualStaged === true });
    chatState.stagedRoll = staged;
    chatState.lastTurnLock = null;
    armedOneShotRoll = null;
    saveChatState(host);
    onStateUpdated?.();
    return staged;
  }

  async function rerollStagedRoll(spec = {}) {
    return stageDiceRoll(spec);
  }

  async function setDiceVisibility(mode) {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    globalSettings.dice = globalSettings.dice || {};
    globalSettings.dice.visibilityMode = mode === 'stealth' ? 'stealth' : 'visible';
    saveGlobalSettings(host);
    if (globalSettings.dice.visibilityMode === 'stealth') {
      if (chatState.stagedRoll) {
        armedOneShotRoll = {
          mode: chatState.stagedRoll.mode,
          modifier: chatState.stagedRoll.modifier,
          intent: chatState.stagedRoll.intent,
          scaleId: chatState.stagedRoll.scaleId,
          visibility: 'stealth',
        };
        chatState.stagedRoll = null;
        saveChatState(host);
      }
      onStateUpdated?.();
      return null;
    }
    if (!chatState.stagedRoll && armedOneShotRoll) {
      return stageDiceRoll(armedOneShotRoll);
    }
    if (globalSettings.dice.visibilityMode === 'visible' && chatState.diceAutoEveryTurn === true && !chatState.stagedRoll) {
      return stageDiceRoll({ mode: 'normal', modifier: 0, intent: '' });
    }
    onStateUpdated?.();
    return chatState.stagedRoll || null;
  }

  async function rerollLastDiceForSwipe() {
    const chatState = getChatState(host);
    const globalSettings = getGlobalSettings(host);
    const staged = await stageSwipeReroll({ chatState, globalSettings });
    if (staged) {
      saveChatState(host);
      onStateUpdated?.();
    }
    return staged;
  }

  function getDiceState() {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    return {
      visibility: getDiceSettings(globalSettings).visibilityMode,
      autoEveryTurn: chatState.diceAutoEveryTurn === true,
      staged: getStagedRoll(),
      armed: armedOneShotRoll,
      effective: getArmedRoll(),
    };
  }

  async function toggleArmedRoll() {
    if (getArmedRoll()) {
      clearStagedRoll();
      return null;
    }
    return stageDiceRoll({ mode: 'normal', modifier: 0, intent: '' });
  }

  /**
   * 顶栏「每轮自动 Roll 点」独立开关：与总开关/休眠/日常/故事链完全解耦。
   * 明骰开启瞬间立即预掷一颗；无感模式保持 stagedRoll=null，发送瞬间再暗掷。
   */
  async function toggleDiceAutoEveryTurn() {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    const next = !(chatState.diceAutoEveryTurn === true);
    chatState.diceAutoEveryTurn = next;
    if (!next) {
      chatState.stagedRoll = null;
      armedOneShotRoll = null;
      saveChatState(host);
      onStateUpdated?.();
      return { enabled: false, staged: null };
    }
    const visibility = getDiceSettings(globalSettings).visibilityMode;
    if (visibility === 'stealth') {
      chatState.stagedRoll = null;
      saveChatState(host);
      onStateUpdated?.();
      return { enabled: true, staged: null, visibility };
    }
    let staged = chatState.stagedRoll || null;
    if (!staged) {
      const runtimeData = await getRuntimeData();
      const result = rollOnce({ mode: 'normal', modifier: 0, intent: '' }, chatState, runtimeData, globalSettings);
      staged = createStagedRoll(result, { visibility: 'visible' });
      chatState.stagedRoll = staged;
    }
    chatState.lastTurnLock = null;
    saveChatState(host);
    onStateUpdated?.();
    return { enabled: true, staged, visibility };
  }

  /**
   * 顶栏「即时重roll」：立即重掷新点数；原本关闭时作为下轮单次挂骰生效。
   */
  async function rerollTopbarDice() {
    const chatState = getChatState(host);
    const state = getDiceState();
    const base = state.effective || {};
    const staged = await stageDiceRoll({
      mode: base.mode || 'normal',
      modifier: Number(base.modifier || 0),
      intent: base.intent || '',
      scaleId: base.scaleId || null,
      manualStaged: true,
    });
    chatState.lastTurnLock = null;
    saveChatState(host);
    onStateUpdated?.();
    return staged || getArmedRoll();
  }

  function setArcDailyMode(mode) {
    const chatState = getChatState(host);
    chatState.arcDailyMode = ['coexist_full', 'coexist_l1', 'arc_only'].includes(mode) ? mode : 'coexist_full';
    saveChatState(host);
    onStateUpdated?.();
    return chatState.arcDailyMode;
  }

  function setDailySelectorMode(mode) {
    const globalSettings = getGlobalSettings(host);
    globalSettings.dailySelectorMode = mode === 'decision' ? 'decision' : 'random';
    saveGlobalSettings(host);
    onStateUpdated?.();
    return globalSettings.dailySelectorMode;
  }

  function setRerollOnSwipe(value) {
    const globalSettings = getGlobalSettings(host);
    globalSettings.rerollOnSwipe = value === true;
    saveGlobalSettings(host);
    onStateUpdated?.();
    return globalSettings.rerollOnSwipe;
  }

  function setArcEngineMode(mode) {
    const globalSettings = getGlobalSettings(host);
    globalSettings.arcEngineMode = ['dual_core', 'decision_fast', 'llm_only', 'mechanical'].includes(mode) ? mode : 'dual_core';
    saveGlobalSettings(host);
    onStateUpdated?.();
    return globalSettings.arcEngineMode;
  }

  function isDailyEnabled() {
    return getChatState(host).dailyEnabled !== false;
  }

  function wakeMasterIfNeeded() {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    let changed = false;
    if (globalSettings.enabled === false) {
      globalSettings.enabled = true;
      changed = true;
    }
    if (chatState.snoozeTurns > 0) {
      chatState.snoozeTurns = 0;
      changed = true;
    }
    if (chatState.skipNextTurn) {
      chatState.skipNextTurn = false;
      changed = true;
    }
    if (changed) saveGlobalSettings(host);
    return changed;
  }

  async function toggleDailyEnabled() {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    const blockedByMaster = globalSettings.enabled === false || chatState.snoozeTurns > 0;
    const currentlyActive = chatState.dailyEnabled !== false && !blockedByMaster && !chatState.skipNextTurn;
    const next = !currentlyActive;
    chatState.dailyEnabled = next;
    if (next) {
      wakeMasterIfNeeded();
      chatState.skipNextTurn = false;
    }
    saveChatState(host);
    onStateUpdated?.();
    return { enabled: next, stagedCue: chatState.stagedCue || null };
  }

  /**
   * 顶栏日常「即时重roll」：按当前积木权重重抽一张不同方向卡，自动解除 Swipe 锁。
   */
  async function rerollDailyCue() {
    const chatState = getChatState(host);
    if (chatState.dailyEnabled === false) chatState.dailyEnabled = true;
    wakeMasterIfNeeded();
    chatState.lastTurnLock = null;
    const prevId = chatState.stagedCue?.cardId || '';
    const staged = await stageNextCue(prevId ? [prevId] : [], { force: true });
    chatState.lastTurnLock = null;
    saveChatState(host);
    onStateUpdated?.();
    return staged;
  }

  function toggleArcPaused() {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    const arc = chatState.activeArc;
    if (!arc) return null;
    const blockedByMaster = globalSettings.enabled === false || chatState.snoozeTurns > 0;
    const next = !arc.paused && !blockedByMaster;
    arc.paused = next;
    if (!next) {
      wakeMasterIfNeeded();
      chatState.skipNextTurn = false;
    }
    saveChatState(host);
    onStateUpdated?.();
    return { paused: next, arc };
  }

  async function rerollCurrentArcNode() {
    const chatState = getChatState(host);
    const arc = chatState.activeArc;
    if (!arc || !arc.nodes?.length) return null;
    arc.bgStatus = 'rerolling_node';
    arc.bgStatusText = '正在即时重roll当前节...';
    saveChatState(host);
    onStateUpdated?.();
    try {
      await rerollArcNodeWithAI(arc, {
        chatState,
        globalSettings: getGlobalSettings(host),
        runtimeData: await getRuntimeData(),
        probe: probeContext(host),
        host,
      });
      chatState.lastTurnLock = null;
    } finally {
      arc.bgStatus = 'idle';
      arc.bgStatusText = '';
      saveChatState(host);
      onStateUpdated?.();
    }
    return arc;
  }

  function getForceNextTrigger() { return forceNextTrigger; }
  function setForceNextTrigger(val) { forceNextTrigger = Boolean(val); onStateUpdated?.(); }
  function toggleForceNextTrigger() { forceNextTrigger = !forceNextTrigger; onStateUpdated?.(); return forceNextTrigger; }

  function getLastTurnReport() {
    const chatReport = getChatState(host)?.lastTurnReport;
    return lastTurnReportMemory || chatReport || {
      status: 'never', timestamp: 0, turnIndex: 0,
      reasonText: '尚未拦截到发送', summaryTitle: '', charCount: 0, rawCue: '', deliveryCheck: null,
    };
  }

  function recordTurnReport(chatState, report) {
    lastTurnReportMemory = report;
    if (chatState && typeof chatState === 'object') chatState.lastTurnReport = report;
  }

  function clearLiveCue(reason = '') {
    try {
      const promptType = host?.extension_prompt_types?.IN_CHAT ?? 1;
      host?.setExtensionPrompt?.(PROMPT_TAG, '', promptType, 0, false);
    } catch { /* fail-safe */ }
    if (reason === 'stopped' || reason === 'chat_changed') pendingTurn = null;
    if (reason === 'chat_changed') turnHistory = null;
  }

  function injectLiveCue(cueText) {
    const promptType = host?.extension_prompt_types?.IN_CHAT ?? 1;
    host?.setExtensionPrompt?.(PROMPT_TAG, cueText || '', promptType, 0, false);
  }

  function rememberTurn(userHash, decision) {
    if (!userHash) return;
    if (!turnHistory || turnHistory.userHash !== userHash) {
      turnHistory = { userHash, triedCardIds: new Set(), originalRollMeta: null };
    }
    if (!turnHistory.originalRollMeta) {
      const dice = decision?.diceDecision;
      turnHistory.originalRollMeta = dice
        ? {
          hadRoll: true,
          mode: dice.mode || 'normal',
          modifier: Number(dice.modifier || 0),
          intent: dice.intent || '',
          scaleId: dice.dialId || null,
        }
        : { hadRoll: false, mode: 'normal', modifier: 0, intent: '', scaleId: null };
    }
    const cardId = decision?.singleDecision?.cardId;
    if (cardId) turnHistory.triedCardIds.add(cardId);
  }

  async function buildDecision({ chatState, globalSettings, runtimeData, probe, rollSpec, preRolledDice = null, forceTrigger = false, stagedCue = null, excludeCardIds = null, rng, arcActive = null, dailyActive = true, dailyFull = false, forceDaily = false }) {
    const arcEnabledForTurn = arcActive === null
      ? (globalSettings.arcEnabled !== false && !(chatState.snoozeTurns > 0) && globalSettings.enabled !== false)
      : Boolean(arcActive);
    const arc = arcEnabledForTurn ? chatState.activeArc : null;
    let arcDecision = null;
    if (arc && !arc.paused) {
      const actNodes = arc.nodes?.length || 1;
      if (arc.isFadingOut) {
        arcDecision = {
          fadingOut: true, arcId: arc.arcId, arcTitle: arc.actTitle || arc.arcTitle,
          actIndex: arc.actIndex || 1, nodeIndex: arc.currentNodeIndex, actNodes, stage: '收束',
        };
      } else {
        const node = arc.nodes?.[arc.currentNodeIndex];
        if (node) {
          arcDecision = {
            fadingOut: false,
            pending: arc.bgStatus === 'rolling_act' || node.status !== 'ready',
            arcId: arc.arcId,
            arcTitle: arc.actTitle || arc.arcTitle,
            skeletonName: arc.skeletonName,
            themePrompt: arc.themePrompt,
            actIndex: arc.actIndex || 1,
            nodeIndex: arc.currentNodeIndex,
            actNodes,
            stage: node.stage,
            situationGoal: node.situationGoal || '',
            eventVectors: node.eventVectors || [],
            boundHookText: node.boundHookText || null,
            exitCriteria: node.exitCriteria || '',
            lastJudge: node.lastJudge || null,
          };
        }
      }
    }

    const dailyOn = Boolean(dailyActive);
    const singleDecision = dailyOn
      ? (stagedCue && stagedCue.singleDecision
        ? stagedCue.singleDecision
        : await planSingleTurnSmart(chatState, globalSettings, runtimeData, probe, {
          arcActive: Boolean(arcDecision),
          forceTrigger,
          excludeCardIds,
          rng,
          dailyFull,
          host,
          force: forceDaily,
        }))
      : null;

    let diceDecision = preRolledDice || (rollSpec ? roll1d100(rollSpec, chatState, runtimeData, globalSettings, rng) : null);
    if (diceDecision && !diceDecision.visibility) {
      diceDecision = { ...diceDecision, visibility: getDiceSettings(globalSettings).visibilityMode };
    }
    const cueText = composeCuePrompt({
      arcDecision, singleDecision, diceDecision,
      directiveStrength: globalSettings?.directiveStrength || 'standard',
    });

    return { cueText, arcDecision, singleDecision, diceDecision };
  }

  async function stageNextCue(excludeIds = [], options = {}) {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    const runtimeData = await getRuntimeData();
    const probe = probeContext(host);

    const excludes = new Set(excludeIds);
    if (chatState.stagedCue?.cardId) excludes.add(chatState.stagedCue.cardId);

    const arcActive = Boolean(
      globalSettings.enabled !== false
      && !(chatState.snoozeTurns > 0)
      && globalSettings.arcEnabled !== false
      && chatState.activeArc
      && !chatState.activeArc.paused
    );
    const singleDecision = await planSingleTurnSmart(chatState, globalSettings, runtimeData, probe, {
      arcActive,
      forceTrigger: true,
      excludeCardIds: [...excludes],
      dailyFull: (chatState.arcDailyMode || 'coexist_full') === 'coexist_full',
      host,
      force: options.force === true,
    });
    if (!singleDecision?.triggered) return null;

    const rawCue = composeCuePrompt({ singleDecision, directiveStrength: globalSettings?.directiveStrength || 'standard' });
    const staged = {
      id: `staged_${Date.now().toString(36)}`, mode: singleDecision.kind || 'card',
      deck: singleDecision.moduleId || '', title: singleDecision.title || '预抽灵感',
      focus: singleDecision.focus || '', cardId: singleDecision.cardId || '',
      rawCue, singleDecision, createdAt: Date.now(),
      manualStaged: options.manual !== false,
      decisionMeta: singleDecision.decisionMeta || null,
    };

    chatState.stagedCue = staged;
    if (options.manual !== false) chatState.skipNextTurn = false;
    saveChatState(host);
    onStateUpdated?.();
    return staged;
  }

  function discardStagedCue() {
    const chatState = getChatState(host);
    chatState.stagedCue = null;
    saveChatState(host);
    onStateUpdated?.();
  }

  function toggleSkipNextTurn() {
    const chatState = getChatState(host);
    chatState.skipNextTurn = !chatState.skipNextTurn;
    if (chatState.skipNextTurn) chatState.stagedCue = null;
    saveChatState(host);
    onStateUpdated?.();
    return chatState.skipNextTurn;
  }

  async function rerollForSwipe() {
    const chatState = getChatState(host);
    const prevCardId = chatState.lastTurnLock?.decision?.singleDecision?.cardId || chatState.history?.[chatState.history.length - 1]?.cardId || '';
    chatState.lastTurnLock = null;
    return stageNextCue(prevCardId ? [prevCardId] : [], { force: true });
  }

  async function dryRunPreview(count = 3) {
    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    const runtimeData = await getRuntimeData();
    const probe = probeContext(host);
    const results = [];
    for (let i = 0; i < count; i++) {
      results.push({ round: i + 1, ...(await buildDecision({ chatState, globalSettings, runtimeData, probe, rollSpec: null })) });
    }
    return results;
  }

  function handleChatCompletionPromptReady(eventData) {
    if (!eventData || eventData.dryRun === true) return;
    if (!pendingTurn || !pendingTurn.cueText) return;

    const globalSettings = getGlobalSettings(host);
    if ((globalSettings.injectionMode || 'user_tail') !== 'user_tail') return;
    if (!Array.isArray(eventData.chat) || eventData.chat.length === 0) return;

    let targetIdx = -1;
    let fallbackUserIdx = -1;
    for (let i = eventData.chat.length - 1; i >= 0; i--) {
      const m = eventData.chat[i];
      if (m && m.role === 'user') {
        if (fallbackUserIdx === -1) fallbackUserIdx = i;
        if (extractTextFromMessageContent(m.content).trim().length > 0) {
          targetIdx = i;
          break;
        }
      }
    }
    if (targetIdx === -1) targetIdx = fallbackUserIdx;
    if (targetIdx === -1) return;

    const origMsg = eventData.chat[targetIdx];
    const nextContent = appendTailToMessageContent(origMsg.content, pendingTurn.cueText);
    eventData.chat[targetIdx] = { ...origMsg, content: nextContent };

    const fullText = extractTextFromMessageContent(nextContent);
    const deliveryCheck = { attached: true, channel: 'user_tail', targetRole: 'user', tailPreview: fullText.slice(-220) };
    const chatState = getChatState(host);
    if (pendingTurn.report) {
      pendingTurn.report.deliveryCheck = deliveryCheck;
      recordTurnReport(chatState, pendingTurn.report);
    }
    console.log(`[FateDirector] Attached cue to outgoing user_tail | msgIdx=${targetIdx} | chars=${pendingTurn.cueText.length}`);
    onStateUpdated?.();
  }

  async function handleGenerateInterceptor(chat, _contextSize, _abort, type) {
    const chatState = getChatState(host);
    const probe = probeContext(host, chat);

    if (!ALLOWED_GENERATION_TYPES.has(type)) {
      clearLiveCue('blocked_type');
      const report = { status: 'skipped_type', timestamp: Date.now(), turnIndex: probe.turnCount, reasonText: `${SKIP_REASON_TEXT.skipped_type} (${type})`, summaryTitle: '', charCount: 0, rawCue: '', deliveryCheck: null };
      recordTurnReport(chatState, report);
      console.log(`[FateDirector] Interceptor fired | type=${type} | status=${report.status} | chars=0`);
      onStateUpdated?.();
      return;
    }

    const globalSettings = getGlobalSettings(host);
    const injectionMode = globalSettings.injectionMode || 'user_tail';

    let inlineSpec = null;
    if (probe.lastUserIndex >= 0 && Array.isArray(chat) && chat[probe.lastUserIndex]) {
      const userMsg = chat[probe.lastUserIndex];
      const stripped = stripInlineRoll(userMsg.mes || '');
      if (stripped.rollSpec) {
        inlineSpec = stripped.rollSpec;
        userMsg.mes = stripped.cleanText;
        probe.lastUserText = stripped.cleanText;
        try {
          if (typeof document !== 'undefined') {
            const mesEl = document.querySelector(`.mes[mesid="${probe.lastUserIndex}"] .mes_text`);
            if (mesEl && mesEl.textContent?.includes(stripped.rollSpec.raw)) mesEl.textContent = stripped.cleanText;
          }
        } catch { /* ignore */ }
      }
    }

    const stagedRoll = chatState.stagedRoll || null;
    const stagedDecision = stagedRoll && stagedRoll.roll != null ? stagedRollToDecision(stagedRoll) : null;
    const autoDice = chatState.diceAutoEveryTurn === true;
    const autoSpec = autoDice ? { mode: 'normal', modifier: 0, intent: '' } : null;
    const armedSpec = inlineSpec || armedOneShotRoll || null;
    const effectiveRollSpec = armedSpec || (stagedDecision ? {
      mode: stagedDecision.mode,
      modifier: stagedDecision.modifier,
      intent: stagedDecision.intent,
      scaleId: stagedDecision.dialId,
    } : autoSpec);
    const preRolledDice = !inlineSpec && stagedDecision ? stagedDecision : null;
    const hasDice = Boolean(effectiveRollSpec || preRolledDice || autoDice);
    const isSwipeOrRegen = type === 'swipe' || type === 'regenerate';

    // 三引擎独立判定：总开关/休眠仅暂停日常与故事链，1d100 永远独立。
    const masterAwake = globalSettings.enabled !== false && !(chatState.snoozeTurns > 0);
    const arcActive = Boolean(
      masterAwake
      && globalSettings.arcEnabled !== false
      && chatState.activeArc
      && !chatState.activeArc.paused
    );
    const arcDailyMode = chatState.arcDailyMode || 'coexist_full';
    const arcMutesDaily = Boolean(arcActive && arcDailyMode === 'arc_only');
    const groupDeduped = Boolean(
      probe.isGroup
      && globalSettings.groupFirstOnly
      && !isSwipeOrRegen
      && !effectiveRollSpec
      && !chatState.stagedCue
      && probe.lastUserHash
      && chatState.lastGroupUserHash === probe.lastUserHash
    );
    const dailyActive = Boolean(
      masterAwake
      && chatState.dailyEnabled !== false
      && !chatState.skipNextTurn
      && !groupDeduped
      && !arcMutesDaily
    );
    const dailyFull = arcDailyMode === 'coexist_full';
    const activeStaged = dailyActive ? (chatState.stagedCue || null) : null;

    // 重roll本层联动重抽：Swipe/重生成时优先消费手动待命，否则自动重抽。
    let swipeStagedCue = activeStaged;
    let swipePreRolledDice = preRolledDice;
    let swipeRollSpec = effectiveRollSpec;
    const rerollOnSwipe = globalSettings.rerollOnSwipe === true;
    const swipeRerollActive = Boolean(
      rerollOnSwipe
      && isSwipeOrRegen
      && !inlineSpec
      && turnHistory
      && turnHistory.userHash === probe.lastUserHash
    );
    if (swipeRerollActive) {
      if (dailyActive) {
        if (chatState.stagedCue?.manualStaged === true) {
          swipeStagedCue = chatState.stagedCue;
        } else {
          const fresh = await stageNextCue([...turnHistory.triedCardIds], { manual: false });
          if (fresh) swipeStagedCue = fresh;
        }
      }
      const wantDice = autoDice || turnHistory.originalRollMeta?.hadRoll === true;
      if (wantDice) {
        if (chatState.stagedRoll?.manualStaged === true) {
          swipePreRolledDice = stagedRollToDecision(chatState.stagedRoll);
          swipeRollSpec = null;
        } else {
          const runtimeData = await getRuntimeData();
          swipePreRolledDice = rerollDiceWithMeta(turnHistory.originalRollMeta, chatState, runtimeData, globalSettings);
          swipeRollSpec = null;
        }
      }
      chatState.lastTurnLock = null;
    }
    const hasSwipeDice = Boolean(swipeRollSpec || swipePreRolledDice);

    if (!hasDice && !hasSwipeDice && !arcActive && !dailyActive) {
      if (groupDeduped) {
        clearLiveCue('group_dedup');
        recordTurnReport(chatState, { status: 'skipped_prob', timestamp: Date.now(), turnIndex: probe.turnCount, reasonText: SKIP_REASON_TEXT.skipped_group_dedup, summaryTitle: '', charCount: 0, rawCue: '', deliveryCheck: null });
        onStateUpdated?.();
        return;
      }
      clearLiveCue('no_engine');
      const status = globalSettings.enabled === false
        ? 'skipped_disabled'
        : chatState.snoozeTurns > 0
          ? 'skipped_snooze'
          : chatState.skipNextTurn
            ? 'skipped_manual'
            : 'skipped_off';
      const report = { status, timestamp: Date.now(), turnIndex: probe.turnCount, reasonText: SKIP_REASON_TEXT[status] || '本轮机位为空', summaryTitle: '', charCount: 0, rawCue: '', deliveryCheck: null };
      recordTurnReport(chatState, report);
      pendingTurn = {
        userHash: probe.lastUserHash, isGroup: probe.isGroup, isSwipeOrRegen,
        usedArmedRoll: false, usedStagedRoll: false, usedSkipNextTurn: Boolean(chatState.skipNextTurn), usedStagedCue: false,
        dailyActive, cueText: '', injectionMode,
        decision: { cueText: '', arcDecision: null, singleDecision: null, diceDecision: null },
        report,
      };
      onStateUpdated?.();
      return;
    }

    let decision = null;
    const usedForce = forceNextTrigger;
    const reuseLock = !swipeStagedCue
      && !swipeRerollActive
      && isSwipeOrRegen
      && !inlineSpec
      && !armedOneShotRoll
      && globalSettings.swipeLock
      && chatState.lastTurnLock
      && chatState.lastTurnLock.userHash === probe.lastUserHash
      && chatState.lastTurnLock.decision
      && chatState.lastTurnLock.decision.cueText
      && (!chatState.lastTurnLock.decision.arcDecision || arcActive)
      && (!chatState.lastTurnLock.decision.singleDecision || dailyActive);
    if (reuseLock) {
      decision = chatState.lastTurnLock.decision;
    } else {
      const runtimeData = await getRuntimeData();
      decision = await buildDecision({
        chatState, globalSettings, runtimeData, probe,
        rollSpec: swipeRollSpec,
        preRolledDice: swipePreRolledDice,
        forceTrigger: usedForce,
        stagedCue: swipeStagedCue,
        arcActive,
        dailyActive,
        dailyFull,
        forceDaily: swipeRerollActive || Boolean(swipeStagedCue && swipeStagedCue.manualStaged),
      });
    }
    rememberTurn(probe.lastUserHash, decision);

    if (!decision.cueText) {
      clearLiveCue('empty_cue');
      const status = mapSingleReasonToStatus(decision.singleDecision?.reason);
      const isSilence = decision.singleDecision?.reason === 'decision_silence';
      const report = { status, timestamp: Date.now(), turnIndex: probe.turnCount, reasonText: isSilence ? '决策智能静默：剧情紧凑，本轮不插嘴' : (SKIP_REASON_TEXT[status] || '概率空抽'), summaryTitle: '', charCount: 0, rawCue: '', deliveryCheck: null, dailyDecisionMeta: decision.singleDecision?.decisionMeta || null };
      recordTurnReport(chatState, report);
      pendingTurn = { userHash: probe.lastUserHash, isGroup: probe.isGroup, isSwipeOrRegen, usedArmedRoll: Boolean(armedSpec), usedStagedRoll: Boolean(!reuseLock && swipePreRolledDice), usedForce, usedSkipNextTurn: Boolean(chatState.skipNextTurn), usedStagedCue: Boolean(swipeStagedCue), dailyActive, cueText: '', injectionMode, decision, report };
      onStateUpdated?.();
      return;
    }

    if (injectionMode === 'd0_system') injectLiveCue(decision.cueText);
    else clearLiveCue('user_tail_mode');

    const summaryTitle = decision.arcDecision
      ? (decision.arcDecision.fadingOut
        ? `📖 ${decision.arcDecision.arcTitle || '故事链收束'}`
        : `📖 第${decision.arcDecision.actIndex || 1}幕·第${(decision.arcDecision.nodeIndex ?? 0) + 1}节·${decision.arcDecision.stage || '推进'}`)
      : decision.singleDecision?.triggered
        ? `${decision.singleDecision.moduleIcon || '🃏'} ${decision.singleDecision.title}`
        : decision.diceDecision ? `🎲 ${decision.diceDecision.roll} · ${decision.diceDecision.tierLabel}` : '✦ 命运微导演';

    const deliveryCheck = injectionMode === 'd0_system'
      ? { attached: true, channel: 'd0_system', targetRole: 'system', tailPreview: decision.cueText.slice(-220) }
      : { attached: false, channel: 'user_tail', targetRole: 'user', tailPreview: '' };

    const diceOnly = Boolean(decision.diceDecision && !decision.arcDecision && !decision.singleDecision?.triggered);
    const report = {
      status: 'injected',
      timestamp: Date.now(),
      turnIndex: probe.turnCount,
      reasonText: diceOnly
        ? (globalSettings.enabled === false ? '独立掷骰（总开关暂停）' : '独立掷骰（日常/故事链未参与）')
        : (decision.diceDecision ? '独立掷骰（随消息尾部附着）' : (swipeStagedCue ? '已采用预抽待命卡' : `模式：${injectionMode}`)),
      summaryTitle,
      charCount: decision.cueText.length,
      rawCue: decision.cueText,
      deliveryCheck,
      arcDailyMode,
      dailyDecisionMeta: decision.singleDecision?.decisionMeta || null,
      ...diceReportFields(decision.diceDecision),
    };
    recordTurnReport(chatState, report);
    console.log(`[FateDirector] Interceptor fired | type=${type || 'normal'} | mode=${injectionMode} | status=injected | chars=${decision.cueText.length}`);

    pendingTurn = { userHash: probe.lastUserHash, isGroup: probe.isGroup, isSwipeOrRegen, usedArmedRoll: Boolean(armedSpec), usedStagedRoll: Boolean(!reuseLock && swipePreRolledDice), usedForce, usedSkipNextTurn: Boolean(chatState.skipNextTurn), usedStagedCue: Boolean(swipeStagedCue), dailyActive, cueText: decision.cueText, injectionMode, decision, report };
    if ((!reuseLock && swipePreRolledDice) || armedSpec) {
      chatState.stagedRoll = null;
      armedOneShotRoll = null;
      saveChatState(host);
    }
    onLivePulse?.();
    onStateUpdated?.();
  }

  async function commitReceivedMessage(msgIndex, msgObj = null) {
    const chat = host?.chat || [];
    let resolvedIndex = typeof msgIndex === 'number' && Number.isFinite(msgIndex) ? msgIndex : Number.isFinite(Number(msgIndex)) ? Number(msgIndex) : -1;
    let msg = msgObj || (resolvedIndex >= 0 ? chat[resolvedIndex] : null);
    if (!msg && Array.isArray(chat) && chat.length > 0) {
      for (let i = chat.length - 1; i >= 0; i--) {
        if (chat[i] && !chat[i].is_user && !chat[i].is_system) {
          resolvedIndex = i;
          msg = chat[i];
          break;
        }
      }
    }
    if (!msg || msg.is_user || msg.is_system) return { committed: false, msgIndex: resolvedIndex };
    if (!pendingTurn) return { committed: false, msgIndex: resolvedIndex };

    const pending = pendingTurn;
    pendingTurn = null;

    const globalSettings = getGlobalSettings(host);
    const chatState = getChatState(host);
    const { decision, report } = pending;

    if (report) recordTurnReport(chatState, report);
    if (pending.isGroup && pending.userHash) chatState.lastGroupUserHash = pending.userHash;
    if (pending.userHash) chatState.lastTurnLock = { userHash: pending.userHash, decision };
    if (turnHistory && turnHistory.userHash === pending.userHash) {
      const cardId = decision.singleDecision?.cardId;
      if (cardId) turnHistory.triedCardIds.add(cardId);
    }

    if (pending.usedArmedRoll || armedOneShotRoll) armedOneShotRoll = null;
    if (pending.usedForce || forceNextTrigger) forceNextTrigger = false;
    if (pending.usedSkipNextTurn || chatState.skipNextTurn) chatState.skipNextTurn = false;
    if (pending.usedStagedCue) chatState.stagedCue = null;

    if (chatState.snoozeTurns > 0) chatState.snoozeTurns = Math.max(0, chatState.snoozeTurns - 1);

    const isHighHeat =
      (chatState.blocks?.edge_tease && chatState.blocks.edge_tease !== 'off' && chatState.blocks.edge_tease !== 'blocked') ||
      (chatState.blocks?.nsfw_play && chatState.blocks.nsfw_play !== 'off' && chatState.blocks.nsfw_play !== 'blocked');
    if (isHighHeat && globalSettings.highHeatAutoRevert && chatState.highHeatTurnsLeft > 0) {
      chatState.highHeatTurnsLeft -= 1;
      if (chatState.highHeatTurnsLeft <= 0) {
        chatState.blocks = chatState.previousCalmBlocks ? { ...chatState.previousCalmBlocks } : createDefaultBlocks();
        chatState.activePresetId = chatState.previousCalmPresetId || 'daily';
      }
    }

    if (Array.isArray(chatState.activeSeeds) && chatState.activeSeeds.length > 0) {
      chatState.activeSeeds = chatState.activeSeeds.map((s) => ({ ...s, turnsLeft: s.turnsLeft - 1 }));
    }

    const st = decision.singleDecision;
    if (pending.dailyActive !== false && (!pending.isSwipeOrRegen || pending.usedStagedCue)) {
      if (st?.triggered) {
        chatState.emptyStreak = 0;
        if (st.shuffleUpdate) {
          const { moduleId, cardId, reset } = st.shuffleUpdate;
          if (!chatState.shuffleBags || typeof chatState.shuffleBags !== 'object') chatState.shuffleBags = {};
          if (reset) chatState.shuffleBags[moduleId] = [];
          if (!Array.isArray(chatState.shuffleBags[moduleId])) chatState.shuffleBags[moduleId] = [];
          if (!chatState.shuffleBags[moduleId].includes(cardId)) chatState.shuffleBags[moduleId].push(cardId);
        }
        if (st.consumedSeedId) chatState.activeSeeds = (chatState.activeSeeds || []).filter((s) => s.id !== st.consumedSeedId);
        if (st.plantedSeed) chatState.activeSeeds = [...(chatState.activeSeeds || []), st.plantedSeed];
        if (globalSettings.cooldownOnHighLevel && (st.level === 'L2' || st.level === 'L3')) chatState.cooldownTurns = 1;
      } else {
        if (chatState.cooldownTurns > 0) chatState.cooldownTurns = Math.max(0, chatState.cooldownTurns - 1);
        else if (!pending.usedSkipNextTurn) chatState.emptyStreak = (chatState.emptyStreak || 0) + 1;
      }
    }

    const arc = chatState.activeArc;
    let arcSnapshotStep = '';
    if (arc && !arc.paused && decision.arcDecision && !pending.isSwipeOrRegen) {
      const actNodes = arc.nodes?.length || 1;
      if (arc.isFadingOut) {
        arcSnapshotStep = `第${arc.actIndex || 1}幕 ${arc.currentNodeIndex + 1}/${actNodes}·收束`;
        chatState.activeArc = null;
      } else {
        const node = arc.nodes?.[arc.currentNodeIndex];
        arcSnapshotStep = `第${arc.actIndex || 1}幕 ${arc.currentNodeIndex + 1}/${actNodes}`;
        if (node && node.status === 'ready' && arc.bgStatus !== 'rolling_act') {
          node.turnsSpent = (node.turnsSpent || 0) + 1;
          arc.totalTurnsSpent = (arc.totalTurnsSpent || 0) + 1;
          const planned = Math.max(0, Number(arc.plannedTurns) || 0);
          arc.isFinalAct = planned > 0 && planned - arc.totalTurnsSpent <= 8;

          const arcCtx = {
            chatState,
            globalSettings,
            host,
            probe: probeContext(host),
            getRuntimeData,
          };
          const runArcTask = (task) => {
            Promise.resolve(task)
              .then(() => {
                saveChatState(host);
                onStateUpdated?.();
              })
              .catch(() => {});
          };
          const suggestedNums = String(node.suggestedTurns || '1-2').match(/\d+/g);
          const suggestedMax = suggestedNums && suggestedNums.length ? Number(suggestedNums[suggestedNums.length - 1]) : 2;
          const pacingMode = arc.pacingMode || (globalSettings.arcManualAdvance ? 'manual' : 'fixed_turns');
          if (pacingMode === 'fixed_turns') {
            if (node.turnsSpent >= suggestedMax) {
              runArcTask(advanceArcNode(arc, arcCtx));
            }
          } else if (pacingMode === 'ai_judge') {
            if (!arc.bgStatus || arc.bgStatus === 'idle') {
              runArcTask(judgePacingAsync(arc, arcCtx));
            }
          }
        }
      }
    }

    if (decision.cueText) {
      const snapshotPayload = {
        mode: decision.arcDecision ? 'arc' : st?.triggered ? st.kind : 'dice',
        cardId: st?.cardId || '', deck: st?.moduleId || '',
        title: decision.arcDecision
          ? (decision.arcDecision.fadingOut
            ? decision.arcDecision.arcTitle || '故事链收束'
            : `第${decision.arcDecision.actIndex || 1}幕·第${(decision.arcDecision.nodeIndex ?? 0) + 1}节·${decision.arcDecision.stage || '推进'}`)
          : st?.title || (decision.diceDecision ? `命运 ${decision.diceDecision.roll}` : ''),
        focus: st?.focus || '', roll: decision.diceDecision?.roll ?? null,
        tier: decision.diceDecision?.tierLabel || '',
        tierShort: decision.diceDecision?.tierShort || '',
        diceVisibility: decision.diceDecision?.visibility || '',
        anomaly: decision.diceDecision?.anomalyText || decision.diceDecision?.anomaly || '',
        dice: diceSnapshotDetail(decision.diceDecision),
        arcStep: arcSnapshotStep,
        brief: decision.arcDecision
          ? (decision.arcDecision.situationGoal
            || (decision.arcDecision.eventVectors || []).map((v) => v.text).join(' ＋ ')
            || '故事链局势推进')
          : st?.cueText || decision.diceDecision?.tierCue || '',
      };

      const compact = writeFloorSnapshot(msg, snapshotPayload);
      appendHistory(chatState, {
        ts: Date.now(), msgIndex: resolvedIndex, status: 'injected',
        charCount: report?.charCount || decision.cueText.length, rawCue: decision.cueText,
        deliveryCheck: report?.deliveryCheck || null, ...compact,
      });
      console.log(`[FateDirector] Committed to msg #${resolvedIndex} | title=${snapshotPayload.title || '命运判定'}`);
    } else {
      appendHistory(chatState, {
        ts: Date.now(), msgIndex: resolvedIndex, status: report?.status || 'skipped_prob',
        title: report?.reasonText || '未触发', charCount: 0, rawCue: '',
      });
    }

    // 每轮 Commit 后的自动预掷闭环：明骰立刻为下一轮预掷；无感态保持不显示。
    if (chatState.diceAutoEveryTurn === true) {
      const diceSettings = getDiceSettings(globalSettings);
      if (diceSettings.visibilityMode === 'stealth') {
        chatState.stagedRoll = null;
      } else if (!chatState.stagedRoll) {
        try {
          const runtimeData = await getRuntimeData();
          const lastDice = decision.diceDecision;
          const spec = {
            mode: lastDice?.mode || 'normal',
            modifier: Number(lastDice?.modifier || 0),
            intent: lastDice?.intent || '',
            scaleId: lastDice?.dialId || null,
          };
          const result = rollOnce(spec, chatState, runtimeData, globalSettings);
          chatState.stagedRoll = createStagedRoll(result, { visibility: 'visible' });
        } catch {
          // 预掷失败不阻塞正常 Commit，下一轮发送瞬间仍会兜底掷骰。
        }
      }
    }

    saveChatState(host);
    onStateUpdated?.();
    return { committed: true, msgIndex: resolvedIndex };
  }

  return {
    handleGenerateInterceptor, handleChatCompletionPromptReady, commitReceivedMessage,
    clearLiveCue, dryRunPreview,
    getArmedRoll, setArmedRoll, toggleArmedRoll,
    getStagedRoll, clearStagedRoll, stageDiceRoll, rerollStagedRoll,
    setDiceVisibility, rerollLastDiceForSwipe, getDiceState,
    toggleDiceAutoEveryTurn, rerollTopbarDice,
    isDailyEnabled, toggleDailyEnabled, rerollDailyCue,
    setArcDailyMode, setDailySelectorMode, setRerollOnSwipe, setArcEngineMode,
    toggleArcPaused, rerollCurrentArcNode,
    getForceNextTrigger, setForceNextTrigger, toggleForceNextTrigger,
    getLastTurnReport, stageNextCue, discardStagedCue, toggleSkipNextTurn, rerollForSwipe,
    getTurnHistory: () => (turnHistory
      ? {
        userHash: turnHistory.userHash,
        triedCardIds: [...turnHistory.triedCardIds],
        originalRollMeta: turnHistory.originalRollMeta,
      }
      : null),
    getPendingTurn: () => pendingTurn,
  };
}
```

> 以上 13 个文件共 6195 行，均为仓库原文（仅统一换行符为 LF）。
### 5.4 未完整贴出文件清单（路径 · 行数 · 职责）

| 文件 | 行数 | 职责 | 为何不全文粘贴 |
|---|---:|---|---|
| `style.css` | 508 | 4 套主题变量 + 全部 UI 样式 | 纯样式，已在 §5.2 给出选择器/层级/媒体查询契约 |
| `src/ui/themeManager.js` | 25 | 主题属性热切 | 已在 §5.2 给出完整签名与行为 |
| `src/ui/statusBadge.js` | 617 | 最新楼层三引擎控制条 + 两个 Popover | UI 模板与 DOM 绑定，已给出签名/DOM/片段 |
| `src/ui/microPanel.js` | 1,164 | L1 悬浮微面板 | 同上 |
| `src/ui/messageBadge.js` | 343 | L2 楼层角标 + 单例详情 Popover | 同上 |
| `src/ui/arcReviewModal.js` | 364 | 故事链审稿室 | 同上 |
| `src/ui/workbenchModal.js` | 1,157 | L3 七页签工作台 | 同上 |
| `scripts/build-lexicons.mjs` | 554 | 解析 3 份词库 MD → 校验计数/违禁词 → 写 `data/*.json` | 构建工具，非运行时 |
| `scripts/test-engines.mjs` | 469 | `node:test` 11 条测试（当前 8 通过 / 3 失败） | 测试代码，非运行时 |
| `data/manifest.meta.json` | 249 | 数据包版本、计数、40+5 条改写日志 | 数据 |
| `data/single_turn_pool.json` | 3,919 | 12 引力维度 + 14 模块 312 卡 + 16 延迟伏笔 | 数据（138 KB） |
| `data/furnace_and_slots.json` | 567 | 12 槽位模板 + 7 组词库 + 三轨熔炉（7,700 组合） | 数据 |
| `data/dice_and_presets.json` | 407 | 5 套刻度 + 8 档预设 + 14→28 映射 | 数据 |
| `data/story_arc_skeletons.json` | 296 | 24 套叙事骨架 | 数据 |
| `data/story_arc_vectors.json` | 17,219 | 12 维度 1,200 词 + 28 模块 2,160 词 | 数据（533 KB） |
| `Fate Director 全量纯方向叙事向量词库 (v5.0 3360+完整版).md` | 301 | 故事链词库源文件 1 | 内容源数据 |
| `Fate Director 全量纯方向叙事向量词库补全篇 (M14补全-M28 + 24套纯方向骨架.md` | 216 | 词库源文件 2（M14–M28 + 24 骨架） | 内容源数据 |
| `Fate Director 单轮全模块纯方向叙事向量词库 (v5.0 重构版).md` | 529 | 单轮微导演词库源文件 | 内容源数据 |
| `HANDOFF.md` | 121 | 项目交接说明 | 已在 §1.4 完整摘录定位与红线 |
| `manifest.json` | 12 | ST 扩展清单 | 已在 §1.2 完整贴出 |

> 数据包可由 `node scripts/build-lexicons.mjs` 从 3 份 Markdown 确定性重生成；UI 文件与脚本可按需点名调取。

---

## 6. 审计补充说明

### 6.1 未完成的分支功能、隐藏配置入口与“死代码”

**A. 有 UI 但引擎从不消费（死配置）**
| 字段 | 位置 | 证据 |
|---|---|---|
| `arcFlavor` | `workbenchModal.js:329-335, 767-770` | 全库无读取点 |
| `arcOpenReviewAfterCreate` | `constants.js:99` | 0 引用；起链后的审稿由 `microPanel` 自己的 `launcherOpenReview` 局部变量控制 |
| `favoritePresets` | `constants.js:103`、`microPanel.js:337,729` | 只被合并进预设芯片，无任何写入 |
| `version`（全局/聊天） | `constants.js:75,128` | 无迁移逻辑读取 |

**B. 引擎生效但无 UI 入口（隐藏配置）**
`ammoWeights`、`arcEnabled`、`arcSingleTurnFreq`、`arcManualAdvance`、`arcFogOfWar`、`dialOverride`、`arcNodeMaxTurns`（甚至不在默认 schema 中）。用户只能通过导入 JSON 或手改 `settings.json` 触达。

**C. 导出但运行时未引用的函数/常量**
`MAX_CUE_CHARS`、`MAX_CUE_WITH_DICE_CHARS`、`BLOCKED_GENERATION_TYPES`、`getDecisionPoolMeta`、`manualAdvanceArc`、`reweaveRemainingArc`、`advanceNodeNow`、`regenerateArcWithFreshVectors`、`expandNextAct`、`getAppliedTheme`、`buildCompactSnapshot`、`clearDataCache`（后者仅测试使用）。

**D. 双份“自定义刻度”存储**
`globalSettings.customDiceScales`（工作台编辑器写入，`diceEngine.getCustomDiceScales` 读取）与 `globalSettings.customDials`（只由卡包导入写入，`dataLoader.getMergedRuntimeData` 合并进 `diceAndPresets.dials`）是两套并行机制，UI 只管理前者，导入却写后者，用户会看到“导入了但编辑器里没有”。

**E. 文档化上限未落地**
`MAX_CUE_CHARS=260` / `MAX_CUE_WITH_DICE_CHARS=320` 是 HANDOFF 宣称的“260/320 字硬截断”，但 `promptComposer` 实际是每块 240、合计 450 字；这正是测试 4 失败的原因。

**F. 测试基线腐化**
`HANDOFF` 声称 11/11，实测 8/11（§4.4）。测试 8 断言 AI 返回的 `arcTitle` 生效，而 `createStoryArc` 末尾用 `buildArcTitle(themePrompt, skeleton)` 覆盖；测试 9 断言已不存在的 `node.situationCue` 字段。

### 6.2 最值得重构的 Top 3 模块

**1) `src/lifecycle.js`（1,085 行）—— 事务与竞态是最高优先级**
理由：它是 ST 集成与状态提交的唯一咽喉，却同时承担：拦截、门控、骰子、日常、故事链推进、报告、快照、历史、预掷。现存可复现的逻辑缺口集中在此：
- `pendingTurn` 在附着后不清空、在 blocked 类型分支不清空，可能把 cue 注入到不相干的 `quiet` 请求；
- 待命骰在生成前被消费且不可回滚；
- `commitReceivedMessage` 无聊天身份校验；
- 后台故事链任务 fire-and-forget、异常吞掉；
- 就地修改 `chat[i].mes`（违反自定红线）。
重构建议：拆成 `decisionPipeline`（纯函数：probe → gate → plan → compose）与 `commitTransaction`（显式 pending 状态机 + chat token 校验 + 可回滚的消费记录），把 IO 与状态迁移分离，并为上述每个竞态加测试。

**2) `src/storyArcEngine.js`（2,239 行）—— 单文件承担 6 种职责**
理由：系统 Prompt 常量、标签/JSON 宽松解析、HTTP 传输（OpenAI/Gemini/ST Profile/CORS 代理）、决策网关集成、幕/节状态机、审稿操作全部混在一个模块。后果是解析与传输的任何改动都可能波及状态机，且难以单测（目前只有端到端 mock）。
重构建议：拆为 `arcTransport.js`（callBypassRaw + 错误归一）、`arcPrompts.js`（4 个系统 Prompt + 4 个 user Prompt 构建）、`arcParser.js`（stripThinking/extractTag/parse*Response）、`arcPlanner.js`（选库/脊梁/裁判）、`arcStore.js`（arc 对象不变量与迁移）。

**3) `src/constants.js` + `src/storage.js` 的设置 Schema —— 默认值三处分裂**
理由：默认值散落在 `constants.js`、`storage.js:36-57` 与 UI 内联赋值；`getGlobalSettings()` 每次调用都重建并递归补齐默认值（60+ 次/渲染）；迁移靠 `timeoutMigratedV2/V3`、`maxTokensMigrated` 等一次性标记而非版本号；`version` 字段形同虚设；死键和隐藏键混杂。
重构建议：单一 `settingsSchema`（声明类型、默认值、UI、迁移、是否敏感），由它生成默认对象、校验器、迁移器与工作台表单；`getGlobalSettings()` 变为纯读取 + 首次初始化；删除死键或补 UI。

> 荣誉提名：`src/ui/microPanel.js` + `src/ui/workbenchModal.js`（2,321 行 `innerHTML` 模板）。若要提升可维护性与移动端体验，应迁移到组件化渲染（局部更新而非整块替换）与统一的事件委托。

### 6.3 其它优先建议

1. **先建 git 基线**（无版本控制是当前最大的工程风险）。
2. **修复导出的密钥泄漏**：`exportEngineConfig` 需剥离 `writerApi.apiKey` 与 `customHeaders`（当前只剥离 `decision.apiKey`）。
3. **Gemini Key 不要放 URL query**，改用 `x-goog-api-key` 头。
4. **恢复测试绿灯或明确弃用**：修正测试 4/8/9 的断言或实现，并在 CI 中跑。
5. **补事件覆盖**：`MESSAGE_EDITED`、`MESSAGE_SWIPE_DELETED`、`GROUP_UPDATED`、`CHAT_DELETED`。
6. **性能**：把 `renderAllMessageBadges` 从“每事件全量重建”改为按消息 id 增量更新，`findLatestMes` 缓存最新楼层。
7. **移动端**：控制条与面板按触控目标 ≥ 40px 重排，工作台在小屏改为全屏抽屉。
8. **i18n**：至少把 UI 文案集中到一个字典，消除中英混杂。
9. **可观测性**：把约 20 处静默 `catch {}` 改为带 `console.warn` 或写入 `lastTurnReport` 的可诊断错误。
