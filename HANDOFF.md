# Fate & Weave 项目交接文档

> 最后更新：2026-12-29
> 最新状态：**v1.5.3 正式发布（创意工坊 2.0 Wave 1 + Wave 2）**；当前 **515 / 515** Node 单测、**49** 个测试文件、导入检查 65 模块全绿，含 v1.5.2 审计收官双波与工坊统一平台/批量事务/可靠保存/词表校验。详见第 20–24 节。
> 关键变更：移动端微面板四段垂直 Flex（仅 `.fd-l1-body` 收缩滚动）、窄屏顶栏单行 + `⋯` 工具与字号抽屉、工作台移动端 4 列均分 Tab、桌面→窄屏 resize 立即重新钳位 `top`、故事链置顶 3 步进度条 + 折叠高级设定 + 独立覆盖选择器（原位更新 0px 跳动、废除抢焦点回搜索框）、草稿水合同步校验、`intensity`/`recommendedTwistLifecycle`/`dimId` 全量汉化、题材数量统一不限上限、手牌浮层 `📋 自选` 滚动保活与换牌复位、统一 `WINDOW_LAYER_BASE.float = 9990`、`arcReviewModal` 窄屏顶栏精简、`wb.studio` 徽标与副招按钮触控靶点修复。
> 公开发布版本：**v1.5.3**（`manifest.json` `version: 1.5.3`；此前 `v1.5.2` / `v1.5.1` / `v1.5.0` / `v1.4.1.1` / `v1.4.1` / `v1.4.0` / `v1.3.2` / `v1.3.1` / `v1.3.0` 标签保留）
> 本发布内容：**创意工坊 2.0 Wave 1 + Wave 2**、审计收官双波安全/事务/数据与无障碍/性能/Prompt 防转译修复（详见第 20–23 节；2026-12-29 升版 v1.5.3 并推送）。
> 当前工作树：v1.5.3 正式发布，已提交并推送 `main` 与标签 `v1.5.3`；后续开发请从该标签起。
> 当前引擎代际：**故事链 v2.0（纯机械织布）/ 日常 v7.1（七板块正负两级 + 三档受众）/ 命运骰 2.0**（正式发布基线 v1.5.3）。
> 工作区：当前会话仓库根目录（目录名可能沿用旧名，不影响对外品牌）
> 目标宿主：SillyTavern 第三方浏览器扩展（Native ES Module，无构建步骤，直接加载）

---

## 1. 项目概览与当前状态

**Fate & Weave** 是一款 SillyTavern 第三方扩展插件（`manifest.json` `version: 1.4.1.1`），采用**「战略层：纯机械故事链 v2.0（织布引擎）」+「战术层：日常 v7.1 微导演（31 模块 / 660 卡，正负两极 + 三档受众）」+「物理层：1d100 命运骰 2.0」**三位一体架构。v2.0 起故事链彻底移除 AI 编剧 / 场记裁判 / 单节重写/生成，引擎链路拆为 `core/`（schema / store / transport / diagnostics / i18n / arcMigration / reportBudget / writerChannel）、`engines/arc/`（arcWeave / arcPlanner / arcStateMachine / arcOrchestration）、`engines/pipeline/`（纯决策流水线 + 回合事务机 + 3 区决策大脑）与 `st/`（原生抽屉 / 斜杠指令）。

### 当前交付状态
- **代码与词库数据包已在工作区完整落盘**，可直接复制到 SillyTavern 扩展目录使用：
  - `node scripts/build-lexicons.mjs` 已运行并生成 `data/*.json`（新增 `data/story_lexicon.json`，旧 `story_arc_vectors.json` / `story_arc_skeletons.json` 已删除）
- `node --test scripts/test-*.mjs` → **457 / 457 全部通过（42 个测试文件，含 Wave 1/2 专项）**
  - 动态导入检查 `node scripts/check-imports.mjs` → **61 个运行时模块全部通过**
- 真实无头 Chrome（CDP）在 1920×1080、1280×800（暗/浅主题）、375×667 的 E2E 最终通过，零浏览器异常；v1.4.2 新增 375×667 / 375×812 / 1280×800 / 1920×1080 共 8 组主题与布局配置的 1068 项断言（第 13 节）；v1.4.3 新增字号/窗口/三浮窗共存/375 兼容三套 E2E 全部通过（详见第 14 节）；v1.4.1.1 热修新增 31 项 E2E 断言（底边/对角线缩放、重开记忆、字号白名单隔离、375 移动端兼容，详见第 15 节；历史验证见第 9–12 节）。v7.1 词库重构以 Node 单测与构建/导入/镜像校验为准（第 16 节）；Wave 2 新增 375×667 / 375×812 / 1280×800（暗/浅）/ 1920×1080 五组视口共 603 项无头 Chrome E2E 断言（第 17 节）。
- **待用户实机最终确认的事项**：
  - 用户需将最新的工作区内容 **覆盖复制**到 SillyTavern 第三方扩展目录（目录名可自定义，如 `public/scripts/extensions/third-party/Fate-Weave/`）并刷新浏览器后，实测起幕表单、手牌浮层、总体注入检视器、剧本大纲、结案补演与模型通道字段保留。若使用 AI 日常选卡，再在模型通道点「测试连通」。
  - **发布版本为 1.4.1.1**；`manifest.json` 从 `1.4.0` 升级 `version` 到 `1.4.1`，再以热修升到 `1.4.1.1`，`homePage` / `auto_update` / 品牌与 storage keys 均未改。本次发布累计第 13–15 节的功能（v1.4.2 移动端高频手感与控牌精修、v1.4.3 桌面端护眼缩放与窗口自由化升级、v1.4.1.1 桌面窗口缩放与字号隔离热修），已推送至 `origin/main` 并创建附注标签 `v1.4.1.1`；`v1.4.1` / `v1.4.0` / `v1.3.2` / `v1.3.1` / `v1.3.0` 标签保持不动。
  - **上一发布 v1.4.1（2026-12-23）**：`manifest.json` 从 `1.4.0` 升级 `version` 到 `1.4.1`，打包第 13–14 节（v1.4.2 移动端手感精修、v1.4.3 桌面端护眼缩放与窗口自由化升级），已推送至 `origin/main` 并创建附注标签 `v1.4.1`。
  - **上一发布 v1.4.0（2026-12-21）**：`manifest.json` 从 `1.3.2` 升级 `version` 到 `1.4.0`，打包第 10–12 节（创意工坊 Overlay 重构、工坊 IA 重整、日常第 7 板块「叙事镜头」与七板块统一命名/工坊 UX 精修），已推送至 `origin/main` 并创建附注标签 `v1.4.0`。
  - **上一发布 v1.3.1（2026-12-16）**：`manifest.json` 从 `1.3.0` 升级到 `1.3.1`，发布内容为出牌节奏修复 + 每 X 轮推进提醒 + 手牌快捷换节；`v1.3.1` 标签指向 `8dd1e1b`，`v1.3.0` 标签指向 `57b6c13`。
  - **2026-12-16 发布修正记录**：此前曾误将 1.3.0 状态下的修复提交 `83638e1` 推送到 `origin/main`；现按用户要求回滚并从远程 main 历史移除，功能改动与 `1.3.1` 版本更新合并重做为发布提交后租约强推。`v1.3.0` 标签仍指向 `57b6c13`。
  - ⚠️ **重要提醒**：用户此前曾将工作区生成文件剪切/移动到酒馆目录；请提醒后续 AI **只复制勿剪切**，且每次修改工作区文件后需同步复制到酒馆扩展目录才会在酒馆内生效。

---

## 2. 目录与模块清单

```text
Fate & Weave/
├── manifest.json                 # ST 扩展清单（version 1.4.1.1，generate_interceptor: "fateDirectorInterceptor"）
├── index.js                      # 入口：ST 上下文代理、拦截器注册、事件监听、抽屉与 /fd 指令挂载
├── style.css                     # 全部 UI 样式（4 套纯 CSS 变量主题 + 移动端抽屉）
├── README.md                     # 玩家向：定位、安装、双轨上手、十渠道速查、FAQ、隐私与开发
├── HANDOFF.md                    # 本文档
├── scripts/
│   ├── build-lexicons.mjs        # 只读 lexicon_daily_pure.md（日常 v7.1 唯一真相源）+ lexicon_story_arc_pure.md（故事链 v2.0）→ data/*.json
│   ├── build-daily-readable.mjs  # 从 data/*.json 回写可读镜像；--check 校验零漂移
│   ├── check-imports.mjs         # 动态导入自检（index.js + src/**/*.js，59 模块）
│   ├── test-v132-regression.mjs  # v1.3.2 回归：开关清零/双闸门/纯减法屏蔽、防急推/潜行/伏笔、显示位置与几何（19）
│   ├── test-story-lexicon-v2.mjs # 故事链 v2 词库：37 模块 / 14 维 / 10 骨架 / 28 蓝图 / 16 暗牌 / 4 尾声 / 约束（13）
│   ├── test-weave-engine.mjs     # 织布引擎：手牌 / 七子态 / 相位 / 反饥饿 / V10/V12 / 暗牌 / Swipe / 结案 / 迁移（14）
│   ├── test-weave-orchestration.mjs # 三档阀 / 事件骰四态 / 3 区 1 HTTP 大脑 / 五段总令 / 占位 / 预算（9）
│   ├── test-pipeline-v2.mjs      # 生命周期与事务：只读 prepare / 原子 commit / Swipe 目标校验 / 护航顺延 / 锁 / 超长锁 4KB 压缩（5）
│   ├── test-phase3-ux.mjs        # UI v2：起幕闸门 / 节奏与提醒浮层 / 手牌快捷换节 / 沙盒蓝图 / 手牌浮层 / 迷雾暗牌 / 大纲 / 检视器 / 工作台 / 375 几何（20）
│   ├── test-advance-reminder.mjs # 推进提醒：X 轮精确到点 / 无视再弹 / snooze / 改 X / Swipe / 挂起 / 跳节 / 末节补演（9）
│   ├── test-mobile-ux-v142.mjs   # v1.4.2 纯函数：换招/换镜 10 次不变量、单双人边界、权重锁开关默认与迁移（4）
│   ├── test-ui-window-scale.mjs  # v1.4.3 字号：归一/分端存储/根变量与控制器；窗口几何/记忆/拖拽缩放/跨断点/多层 z（16）
│   ├── test-daily-lexicon-v7.mjs # v7.1 词库完整性：31 模块 660 卡 / 18 维 / 36 伏笔 / 36 模板 / 8 轨熔炉 / 46 减法 / 21 错频（10）
│   ├── test-daily-polarity-engine.mjs # v7.1 两级极性 / 三档受众 / F07 与 solo 模板 / 负面伏笔 / 纯甜清理 / 决策锁定 / 旧包（12）
│   ├── test-daily-v7-ui-state.mjs # v7.1 Wave 2 UI 状态：折叠本机持久化 / 权重锁边界 / 扩展包极性往返 / 检视器摘要（8）
│   ├── test-director-brain.mjs   # 3-in-1 单次 HTTP / ≤60 题 / A/B/C / 6 轨独立过线 / 动态门槛 / 降级（13）
│   ├── test-engines.mjs          # 引擎基线、白名单、行内骰与两阶段事务（12）
│   ├── test-core-and-p0.mjs      # 核心与 P0：迁移 / 缓存 / transport / 诊断 / 新 promptComposer（14）
│   ├── test-daily-v52.mjs        # 日常 v6 词库 / 6 轨开关 / 通告单 / 命运骰解耦 / 伏笔 / 预览（14）
│   ├── test-daily-parallel.mjs   # 6 轨齐交火 / 手抽 / 透明随机 / 顺序 / 预算 / Swipe / 抢话兼容（12）
│   ├── test-daily-lock-probabilities.mjs # 6 项独立概率 + 题材安全锁 + 高热回退移除（12）
│   ├── test-scheduling-algorithms.mjs # 调度：阶段机 / 母题 / 氛围 / 副透镜 / 熔炉 / 投喂 / 落地推进（8）
│   ├── test-anti-spoiler.mjs     # 防剧透：静态文案 / 生成期零泄露 / 落地揭晓 / 取消删楼（6）
│   ├── test-armed-roll.mjs       # 主动挂起：保活 / 核销 / 切刻度 / 互斥 / 切聊 / 删楼 / 内联优先（6）
│   ├── test-dice-v2.mjs          # 双轨骰：难度区间 / 独立难度 / 4KB / swipePolicy（7）
│   ├── test-decision-adapter.mjs # 十渠道三协议适配器 / 分批 / 节流 / 模型列表（14）
│   ├── test-model-fetcher.mjs    # 模型列表拉取 / 端点推导 / 解析 / 鉴权 / 错误分类（10）
│   ├── test-release-hardening.mjs # 发版加固：路由 / Key 门控 / Retry-After / 截断 / 竞态 / 坏档（14）
│   └── test-ui-floating.mjs      # 三形态 Schema / 悬浮几何 / 小魔棒 / fixed 红线 / manifest 兼容（9）
├── data/                         # 只读静态数据包（由 build-lexicons.mjs 生成，勿手改）
│   ├── single_turn_pool.json     # 18 引力维度 / 31 模块（正 18 / 负 13）660 卡（正 396 / 负 264）/ 36 伏笔 / 21 错频 / 46 减法
│   ├── furnace_and_slots.json    # 36 槽位模板 + 28 张隔离词表 + 8 轨熔炉（含 conflict 40×40）
│   ├── dice_and_presets.json     # 5 套 1d100 刻度盘 + 8 档快捷预设 + 4 级难度区间 + 玩家/事件双轨基底
│   └── story_lexicon.json        # 故事链 v2：37 模块 2,100 词 / 14 维 1,300 / 10 骨架 / 28 蓝图 / 16 暗牌 / 4 尾声 / 24 主轴参考
└── src/
    ├── constants.js              # 全局常量、默认设置、MODULE_ORDER、违禁标签表
    ├── storage.js                # 兼容门面：双层持久化（extensionSettings / chatMetadata）与导入导出
    ├── dataLoader.js             # import.meta.url JSON 加载与自定义卡/刻度覆盖合并
    ├── contextProbe.js           # 只读 Fail-Open 环境探针与 minTurn/题材安全锁门控
    ├── inlineRollParser.js       # 行首/行尾 [r]/【r】/优劣势/修正值解析与剥离
    ├── diceEngine.js             # 1d100 + 优劣势 + %11 双数异变熔炉
    ├── dailyDiversification.js   # 6 轨独立概率纯函数：模块权重（含题材锁）、抽卡/槽位/熔炉、错频、减法、伏笔、组合包、A 区候选
    ├── singleTurnEngine.js       # 日常入口（委托多元化库）+ 决策智选池/静默闸门
    ├── promptComposer.js         # 五段式统一总令（空轨省略 / 预演占位 / 兼容抢话 / 纪律尾注）
    ├── storyArcEngine.js         # 纯机械故事链门面：重导出 engines/arc 四模块（无 AI 导出）
    ├── lifecycle.js              # 生命周期：读档/切聊补手、拦截器、待命/跳过/Swipe、真实提交
    ├── decisionProviders.js      # 十渠道注册表（端点/协议/认证/默认模型/窗口/批量/节流）
    ├── decisionAdapter.js        # 三协议适配器：请求转换、分批、节流、Retry-After、state 截断
    ├── decisionGateway.js        # 决策网关：渠道路由、Key/冷却门控、总预算、旧式 /score 兼容
    ├── core/                     # schema（v3 配置/迁移，含 v2 activeArc）/ store / transport / diagnostics / i18n /
    │                             # arcMigration（旧 nodes → v2 beats）/ reportBudget（≤3900B → 报告 <4096B）/ writerChannel（仅配置与测试）
    ├── engines/
    │   ├── arc/                  # arcWeave（手牌/七子态/决策）/ arcPlanner（起幕）/ arcStateMachine（提交/结案/补演）/
    │   │                         # arcOrchestration（三档阀/事件骰四态；旧 arcPrompts/Parser/Rhythm 已删除）
    │   └── pipeline/             # decisionPipeline（纯决策）/ turnTransaction（回合事务机）/ directorBrain（A/B/C 三区 3-in-1，无 Zone D）
    ├── st/                       # drawerSettings（原生扩展抽屉）/ slashCommands（/fd 指令）
    └── ui/                       # dom / themeManager / uiScaleManager / windowManager / capsuleKernel / statusBadge /
                                  # floatingDock / wandMenuEntry / microPanel /
                                  # messageBadge / arcReviewModal / workbenchModal /
                                  # handPopover（手牌浮层）/ nudgePopover（每 X 轮推进提醒）/
                                  # promptInspectorModal（总体注入）/
                                  # promptPreview（预览/上轮报告分段纯函数）
```

### 2.1 持久化与兼容说明

为保持老存档向下兼容，内部 `extension_settings` 与 `chat_metadata` 键名沿用原内部标识：`fate_director`、楼层快照 `extra.fate_director`、注入标签 `fate_director_live_cue`、以及配置/卡包 schema `fate-director-config-v1` / `fate-director-pack-v1` **全部保持不变**。品牌更名只影响展示层、文档与新导出文件的默认文件名（`fate-weave-*`）；旧版导出的配置与卡包仍可正常导入。

---

## 3. 绝对不可违背的工程红线（供后续 AI 严格遵守）

1. **零 KV Cache 破坏与零存档污染**：
   - 默认注入模式 `injectionMode: 'user_tail'`：在 `CHAT_COMPLETION_PROMPT_READY`（通过 `eventSource.makeLast` 尽量晚挂载）中**仅浅拷贝修改 `eventData.chat` 最后一条有内容的 `user` 消息尾部**，**严禁修改 `SillyTavern.getContext().chat[i].mes`**。
   - 备用 `'d0_system'` 模式仅使用 `setExtensionPrompt('fate_director_live_cue', ..., IN_CHAT, 0)`；**严禁调用 `registerThinkingStep` 或修改系统提示词头部**。
2. **两阶段事务与白名单免疫**：
   - `handleGenerateInterceptor` 只在 `undefined / '' / 'normal' / 'swipe' / 'regenerate'` 时工作；遇到 `'quiet' / 'continue' / 'impersonate'` 必须立刻清空 `@D0` 并返回。
   - 只有 `MESSAGE_RECEIVED`（注意 `commitReceivedMessage` 是 `async`，需 `await`）才正式提交洗牌袋、冷却、伏笔与故事链步进。
   - `GENERATION_ENDED`、`GENERATION_STOPPED`、`CHAT_CHANGED` 必须无条件清理 `@D0`。
3. **故事链零 AI 与模型调用边界（v2.0）**：
   - 故事链 v2.0 为纯机械织布引擎：不得恢复 AI 编剧 / 场记裁判 / 单节重写/生成 / 自动重构幕，也不得让故事链依赖决策模型或任何 `fetch`。故事链只由本地 `startArc / drawArcHand / buildArcTurnDecision / commitArcTurn / concludeArc` 等驱动。
   - 决策模型仅服务日常 Zone A/B/C：一轮最多 1 次 `askDecisionQuestions`、题数 ≤ `min(60, 渠道单批上限)`，绝不分批，不设 Zone D；模型失败/缺 Key/Ollama 不可用必须无感降级本地随机。**严禁调用主通道 `generateQuietPrompt()`**。
   - `src/core/writerChannel.js` 仅为保留工作台的既有 API 配置字段 / 拉取 / 测试连通；不得再接回故事链 AI。所有模型配置字段（Key / URL / Model / 拉取 / 测试）与 `manifest.json` 品牌 / `homePage` / `auto_update` 不得改动。
4. **前端性能与 CSS 纪律**：
   - **严禁使用 `backdrop-filter: blur()`**（使用 `--fd-bg-base` 实色衬底 + 高不透明 `--fd-bg`）。
   - **严禁使用全局 `MutationObserver`**（仅使用酒馆事件 `MESSAGE_RENDERED`、`MESSAGE_SWIPED`、`CHAT_CHANGED`、`APP_READY`）。
   - **所有 CSS 选择器必须以 `.fd-`（或 `:root` / `[data-fd-theme...]`）开头**。
5. **词库源头纪律**：
   - 修改词库规则必须改 `scripts/build-lexicons.mjs` 并重新生成 `data/*.json`，严禁在 JS 中硬编码缩水词库，也严禁把全量词库写入 `extensionSettings`。

---

## 4. 历史记录：OpenCode Zen AI 编剧通道排障（v1.2 时期，当前故事链已不调用）

> ⚠️ 以下为 v1.2 时期 AI 编剧通道的连接排障记录；v2.0 已从故事链移除 AI 编剧，`writerChannel` 仅保留配置与「测试连通」用途。当前最新改动见第 8 节。

v1.2 时期用户曾调试独立旁路 AI 编剧通道连接 **OpenCode Zen**（`https://opencode.ai/zen/go/v1/`，模型 `deepseek-v4.1-flash`，必须携带自定义标头 `x-opencode-session: st-ocg-session-01`）。

### 已排查确认的现象与根因
1. **浏览器直连报 `Failed to fetch` 的原因**：
   - 实测 `https://opencode.ai/zen/go/v1/chat/completions` 对 `OPTIONS` 预检返回 **404 且无 CORS 响应头**，浏览器直接拦截带 `Authorization` / `x-opencode-session` 的跨域请求。
2. **切换酒馆 `Connection Profile（ocg）` 报 `API request failed` 的原因**：
   - 酒馆 `ConnectionManagerRequestService.sendRequest(profileId, messages, maxTokens, custom, overridePayload)` 默认未开启 `includePreset` 且未带自定义请求头，导致缺少 `x-opencode-session` 被 OpenCode 返回 400。

### 代码中已落地的修复
1. **`customHeaders`（自定义请求标头）支持**：
   - `parseCustomHeaders(raw)` 支持多行 `Key: Value` 与 JSON 对象，在 OpenAI 兼容、Gemini 直连与 ST Profile 模式中通用。
2. **CORS `/proxy/` 自动/强制转发（`writerApi.corsProxy`: `'auto' | 'always' | 'never'`）**：
   - `sendWithCorsProxyFallback` 在浏览器直连遇到 CORS/网络 `TypeError`（或选为 `always`）时自动改走 SillyTavern 同源 `/proxy/${encodeURIComponent(url)}` 并附带 `X-CSRF-Token`（来自 `host.getRequestHeaders()`）。
   - 若酒馆未开启代理（返回 404/403），会给出明确的中文提示（要求在酒馆 `config.yaml` 设 `enableCorsProxy: true` 并重启，或走 Connection Profile）。
3. **ST Connection Profile 透传修复（`st_profile` 模式）**：
   - `callBypassRaw` 调用 `ConnectionManagerRequestService.sendRequest` 时第 4 参数传入 `{ stream: false, extractData: true, includePreset: true, signal }`，第 5 参数在有 `customHeaders` 时传入 `overridePayload: { custom_include_headers: formatCustomHeadersAsYaml(api.customHeaders) }`。
   - `workbenchModal.js` 在 `st_profile` 模式下也保留显示 `#fd_api_headers` 输入框，且 `testWriterConnection` 的 `maxTokens` 已提高至 `128`。

### 若用户实测 `ocg` Profile 仍报 `API request failed`，后续 AI 请按以下顺序排查
1. 请用户在酒馆运行终端（Node 控制台）或浏览器 F12 Console / Network 面板查看 `/api/backends/chat-completions/generate` 返回的具体状态码与 JSON 报错体（确认 `custom_include_headers` 是否被酒馆该版本 `ConnectionManagerRequestService` 转发到后端、以及 Profile 的 `chat_completion_source` / `custom_url` 是否完整）。
2. 若当前版本 SillyTavern 的 `ConnectionManagerRequestService` 忽略 `overridePayload.custom_include_headers`，可改用：
   - **方案 1**：在酒馆 `config.yaml` 开启 `enableCorsProxy: true` 重启酒馆，然后在插件里切回 `OpenAI 兼容独立 API` + `强制走酒馆 /proxy/`；
   - **方案 2**：直接用 `fetch('/api/backends/chat-completions/generate', ...)`（携带 `host.getRequestHeaders()`）或引导用户在酒馆预设中确认 `custom_include_headers` 格式。

---

## 5. 常用验证命令

```bash
# 1. 重新清洗并生成 data/*.json（日常 v7.1：31 模块 660 卡 / 18 维 / 36 伏笔 / 36 槽位 + 28 词表 / 8 轨熔炉 / 46 减法 / 21 错频；故事链 v2.0：37 模块 2100 词 / 14 维 1300 / 10 骨架 / 28 蓝图 / 16 暗牌 / 4 尾声 / 24 主轴参考）
node scripts/build-lexicons.mjs

# 2. 运行全部单元测试（386/386，30 个文件）
node --test scripts/test-*.mjs

# 3. 动态导入自检（index.js + src/**/*.js，共 59 个运行时模块）
node scripts/check-imports.mjs

# 4. 日常可读镜像漂移检查（不是构建输入）
node scripts/build-daily-readable.mjs --check
```

---

## 6. v3.2 UI 架构（Phase 4A / 4B 已完成）

### 6.1 设计系统
- `style.css` 末尾的「Phase 4A：统一设计语言」区块定义 4px 基准间距、`11 / 12.5 / 13.5px` 三级字号、语义色（ok / warn / err / muted）与 4 套主题兜底变量。
- 标准组件：`.fd-segmented`（分段控制器）、`.fd-setting-row`（设定行）、`.fd-section-card` / `.fd-section-title`（分组卡片）、`.fd-status-pill` + `.fd-pill-*`（状态胶囊）、`.fd-scope-badge`（作用域徽章）、`.fd-preview-chip`（可点击预告芯片）。
- `src/ui/dom.js` 提供纯 HTML 构建器：`renderSegmented` / `renderSettingRow` / `renderStatusPill` / `renderScopeBadge`，全部自动 `escapeHtml`，零框架依赖。

### 6.2 L1 微面板（`src/ui/microPanel.js`）
- 三段固定骨架：`.fd-l1-top`（Header + 当前状态条 + 按需通知）→ `.fd-l1-tabs`（🎭 氛围 / 📖 故事链 / 🎲 命运骰）→ `.fd-l1-body`（独立滚动，`min-height:248px; max-height:368px`）→ `.fd-l1-bottom`（本轮结果条 + 可展开详情 / X-Ray / 积极度）。
- 智能默认 Tab：同会话记忆上次停留；`openLauncher(anchor)` 强制进故事链；`open(anchor, tab)` / `toggle(anchor, tab)` / `setTab(tab)` 支持直达。
- 状态芯片全部带 `data-fd-goto`，点击即切 Tab；待命干预芯片带 `data-fd-cancel`，点击 × 直接取消。
- 位置仍只算 `top`（绝不写 `bottom`），移动端 `top:100dvh + translateY(-100%)` 底部抽屉。

### 6.3 L3 工作台（`src/ui/workbenchModal.js`）
- 4 大中心：`rules`（导演规则）/ `models`（模型通道）/ `studio`（创意工坊，含 `cards` / `dice` 双子页）/ `debug`（调试与备份）。
- `resolveWorkbenchTarget(tab)` 是唯一路由入口：旧 id `overview/appearance/rules/arc/decision/models/cards/dice/studio/data/diagnostics/debug` 全部兼容，未知 id 回落 `rules`。
- 命运刻度 DIY 子页内置 `.fd-scale-viz`：按 `min~max` 占比着色、断层红色斜纹、重叠琥珀描边、1/25/50/75/100 刻度与图例，档位编辑后实时刷新。

### 6.4 审稿室（`src/ui/arcReviewModal.js`）
- 分镜时间轴：已演节紧凑折叠（`.fd-node-done`）、当前节高亮可编辑 goal / exitCriteria（`.fd-node-current`）、未演节战争迷雾可揭开（`.fd-node-upcoming` / `.fd-node-fog`）。
- 顶部元信息带含节拍模式分段控制器（决策模型未启用时禁用「决策裁判」），底部真实伏笔池与左右分区操作栏。

---

## 7. v3.3 架构补充（发版准备）

### 7.1 十渠道 · 三协议决策适配器
- `src/decisionProviders.js`：纯数据注册表，内置 10 个渠道（subq / liquid / nace / gemini / typesafe / openai / perplexity / openrouter / ollama / custom）。每个渠道声明端点、协议、认证方式、默认模型、上下文窗口、单批题量、节流间隔与是否支持在线拉模型。
  - 三种协议：`systemone`（state + 题目数组）、`gemini_decisions`（input 字符串 + `x-goog-api-key`）、`openai_decisions`（predicate 数组）；`auto` 由适配器按渠道探测。
  - 免 Key 渠道（Ollama）与自定义 / 反代渠道（任意兼容端点，可填代理 URL）。
- `src/decisionAdapter.js`：协议请求 / 响应转换、分批、节流、`Retry-After` 硬上限 5s、按渠道窗口截断 state、模型列表拉取 8s 超时。

### 7.2 运行时通路
- `src/decisionGateway.js` 的 `shouldUseDecisionAdapter()`：内置渠道走 `scoreCandidatesViaAdapter()`（经 `callDecisionModel`）；只有用户显式填了 `/score`、`/rerank` 之类的自定义网关端点时才保留旧式 score 协议链路。
- `getDecisionReadiness()` / `isDecisionAvailable()` 统一处理「未填 Key」「渠道冷却中」两种不可用状态；失败渠道按 (provider, endpoint) 冷却 60s，避免每轮重复付代价。
- `createRequestBudget()` 为一次选卡（含起幕 / 裁判）设置总预算与 deadline AbortController，超预算立即中止并回退本地随机。

### 7.3 创意工坊无上限渲染
- 卡片列表不再有 `.slice(0, N)` 显示上限：368 张内置卡全量渲染；超过 500 条时首屏 200 条，底部 `IntersectionObserver` 每次滚动追加 200 条，没有不可达的硬上限。
- 行式高密度卡片 + 整个列表容器事件委托；`.fd-card-row` 使用 `content-visibility: auto` + `contain-intrinsic-size` 跳过屏幕外行的布局 / 绘制（368 行实测约 7ms）。

### 7.4 元数据兜底与调试开关
- `src/core/schema.js` 的 `capMetadataObject()`：`lastTurnReport` / `lastTurnLock` / `stagedCue` / `arc.debug` 超过 4KB 时按「截断长字符串 → 限数组 / 键 / 深度 → 保留核心标量」逐级裁剪，正常档原样返回。
- `src/core/diagnostics.js` 的 `debugLog()`：每轮拦截日志默认静默；临时排查时在浏览器控制台执行 `localStorage.setItem('fateDirectorDebug','1')`（或 `globalThis.FATE_DIRECTOR_DEBUG = true`）即可恢复输出。

### 7.5 本轮结果展示与防剧透（v3.3.0）
- **单一主数据源**：UI 的本轮结果只读 `lastTurnReport` / `lastTurnReportMemory`，且只允许在 `commitReceivedMessage()` 成功后更新；`prepare()`、`attachToPromptReady()` 与生成期间绝不写入。
- **在途隔离**：`getInFlightTurn()` 只返回 `{ inFlight, state, startedAt }`，不含牌面、点数或提示词；生成期间顶栏 / 微面板显示「演算中」，旧的已落地结果保持不变。
- **取消零污染**：`GENERATION_STOPPED` / 切聊天 / 删楼会中止在途事务，UI 停留在上一已落地楼层。
- **干预分离**：`forceNextTrigger` / `armedOneShotRoll` / `stagedRoll` / `stagedCue` / `skipNextTurn` 只以可取消的待命 chip 展示，绝不提前显示内容或骰点数值。
- **不预抽下一轮**：已移除 commit 后自动预掷、开启自动骰时预掷、切换明暗时预掷；下一轮的随机 / 决策只在拦截器真正进入时发生。
- **删楼回退**：`reconcileAfterMessageDeleted()` 用 `chatState.history` 中仍存在的 `msgIndex` 快照重建展示；无可用快照则回到「尚未开局」。

- **被动防剧透，主动可掌控（Opt-In Visibility）**：系统自动判定的下一轮内容（未手掷部分 + 生成中在途新抽部分）严格保密；玩家主动点「🎲 手掷下轮」得到的点数、档位、色标与 Cue 立即展示，并可原地重掷、一键取消。
- **挂起槽生命周期**：`prepare()` 只读取（`reservePlan.hadArmedRoll` / `stagedRollId`），只有 `commitReceivedMessage()` 成功后核销；`GENERATION_STOPPED`、被新请求顶替或异常失败一律保活。内联 `[r]` 骰优先当次发送，且不核销挂起槽。
- **刻度联动**：挂起只锁 `roll`，档位名 / 色标 / Cue 在每次展示与注入时都按当前激活刻度重新解析。
- **互斥**：手掷自动取消「跳过下轮」；开启「跳过下轮」自动清空挂起槽。
- **切聊 / 删楼**：`CHAT_CHANGED` 清空挂起槽；`MESSAGE_DELETED` 只回退「本轮生效」视图，绝不清空已挂起的下轮手掷。

### 7.6 v5.1 词库升级（数据管道）
- 三份主词库 Markdown 已合并 v5.1 补充包（补充包本身在合并验证后删除）：单轮 312 → **368 卡 / 17 模块**（新增 `combat_tactic` 20、`stranger_clash` 20、`solo_ambient` 16），每张卡统一携带 `phase`（可选）、`motifs`（0~2）、`contextReq`、`intensity`、`mood`。
- 槽位模板 12 → **14 套**（新增战术交锋 / 初遇防备），词库 8 组（新增 `战术变数` 18 词）。
- 双词熔炉 3 → **4 轨**（新增「战术与奇遇熔炉」40×40），四轨左右词表全部带 `group` 分组标识，合计 **9,300 组合**。
- 故事链：`M29`（立场对立与被迫同盟）/ `M30`（师徒传承与上下位越界）/ `M31`（别离缺席与重逢回响）各 75 词，主题模块 **31 个 / 2,385 词**；骨架 24 → **28 套**；新增 **10 条骨架突变器**、5 拍节拍亲和表与 7 家族混血兼容矩阵。
- 写手口号废词：补充包定点替换表并入主词库「六、v5.1 写手口号废词清洗替换表」，构建脚本直接解析该表（优先于内建映射），本轮实际重写 **54** 条。
- 构建脚本不再硬编码单一计数：模块数 / 卡数 / 轨数 / 骨架数 / 突变器数 / 母题合法性 / 熔炉分组对齐 / 全库 ID 唯一性全部在 `main()` 中校验；UI 与测试里的模块数、骨架数、卡数改为运行时计算。

### 7.7 智能调度（v5.1 算法层）
- 纯函数库 `src/scheduling.js`（零副作用、全部支持注入 `rng`）：
  - **阶段状态机**：`nsfw_play`（A/B → B/C/D → 解锁 E，命中 E 归零）、`edge_tease`（轻试探 → 禁忌寸止）、`combat_tactic`（起手 → 交锋 → 高潮 → 余波）。
  - **三层连乘衰减**：卡片近窗 0.02、模块 0.4/0.7/0.9 递退、母题冷却期全库同母题 ×0.15。
  - **氛围惯性**：同 1.25 / 相邻 1.1 / 冲突 0.35；L3 后两轮降温、连续平淡每轮 +15%（封顶 +60%）。
  - **正交副透镜**：主卡确定后 55% 概率叠一条兼容透镜，按模块色调白名单过滤，预算不足时第一个被裁。
  - **异组熔炉**：左右词必须不同语义组，重试用尽后确定性扫描兜底。
  - **决策分层投喂**：主氛围 40% / 相邻 30% / 反差 20% / 回忆伏笔 10%，缺层自动重分配。
- 聊天状态新增 5 个有界字段：`phaseCursors` / `motifCooldowns` / `lastMood` / `consecutiveFlatTurns` / `postHighCooldown`，全部在 `commit()` 成功路径推进，`prepare()` 与取消路径只读不写。
- 故事链：节拍亲和加权抽样、主/调味模块 70/30 配额、突变器注入受影响节拍的局势目标。

### 7.8 v3.3.0 发版收口
- `manifest.json` 保持 `3.3.0`；README / HANDOFF 的规模数据与特性说明同步到 v5.1。
- 最终校验：`node scripts/check-imports.mjs`（38 模块）、`node --test scripts/test-*.mjs`（166/166）、`git diff --check`、`git status` 干净。

### 7.9 v5.1 联动改造：日常挂起、故事链节数与顶栏职责
- **日常挂起槽 `armedDailyCue`**（内存，与 `armedOneShotRoll` 平级）：`{ cardId, title, moduleId, moduleName, cue, intensity, mood, lens, templateText, mode, rolledAt, armedId }`（`armedId` 用于演算中重抽 / 取消后的身份化核销）。`prepare()` 只读、只在 `commitReceivedMessage()` 落地核销；取消生成 / 被顶替 / 异常一律保活；切聊清空、删楼保留；与「跳过下轮」严格互斥。
- **零副作用预抽**：`previewNextDailyCue(chatState, gs, runtimeData, { excludeCardId })` 复用完整调度权重（阶段游标 / 三层母题衰减 / 氛围惯性 / 独处路由 / 副透镜），不写任何状态；`excludeCardId` 保证连续重抽必换新卡。
- **100% 消费豁免**：`decisionPipeline` 检测到挂起卡时直接采用（不被随机重抽或 AI 选卡覆盖），无视触发率与静默门控，可与挂起骰点同轮共存。
- **重编本节彻底移除**：`rerollCurrentArcNode` / `parseNodeRerollResponse` / `buildNodeRerollPrompt` / `STAGE_NODE_REROLL_SYSTEM_PROMPT` / `fd_arc_reroll_node` 全部删除；故事链 Tab 四键定型为「审稿室 / 下一节 / 换条新幕（有进度时行内二次确认）/ 暂停·恢复」。
- **顶栏就近归属（现行架构）**：不再有全局手抽按钮或 `resolveManualRollMode()`；骰子胶囊与日常胶囊各自内置 `🔄` 与 `✕`，故事链胶囊保持纯展示，`🎨` 永远最右。详见 7.10 与 7.11。
- **故事链自由节数**：`arcBeatCount`（`'auto' | 1..20`）、`arcIntermissionTurns`（0..10）、`arcFogCapsule`、`arcCooldownRemaining`。自动模式与旧逻辑 100% 等价；手动模式经 `resolveActNodeCount()` 硬钳位 1..20。
- **归一化伸缩**：`planBeatLayout()` 负责 5 拍锚点区间、70/30 调味节（中段）、突变器落点（p≈0.6）；`buildScaledArcSkeleton()` 负责幕内向量严格去重与 40–70 字清爽目标（开发套话已从机械目标中移除，零道具/不代写协议下沉到 `promptComposer`）。
- **AI 编剧协同**：算法底稿随 Prompt 下发（要求同等节数），`N > 6` 时追加精简字数纪律；`reconcileSpineDraft()` 少则补、多则截，整幕绝不因节数失败。
- **AI 裁判 O(1)**：裁判 Prompt 恒定只含当前节目标 + 下一节拍位 + 最近 2 轮，12 节长幕也不膨胀（D9 断言）。
- **幕间休整**：一幕收束后写入 `arcCooldownRemaining`，每提交一轮减 1，归零前不自动起新幕；「换条新幕」手动续幕直接清零。

### 7.10 UX 闭环：顶栏就近归属、跨 Tab 挂起预览、起链节点数、审稿室 AI 增补
- **顶栏就近归属**：删除倒数第二个孤立的全局手抽组；骰子胶囊与日常胶囊各自内置 `🔄`（手掷 / 手抽）与 `✕`（仅挂起时出现），故事链胶囊保持纯净，`🎨` 永远最右。
- **点击隔离**：胶囊内 `🔄` / `✕` 全部 `stopPropagation()`，点按钮绝不误触展开；点胶囊文字主体则打开 / 切换到对应微面板 Tab。
- **统一清理函数**：`cancelArmedDaily()` 同时清空 `armedDailyCue` 与 `forceNextTrigger`；`cancelArmedRoll()` 清空内存挂起骰 + 持久化待命骰。顶栏、状态栏、预览卡三处同帧恢复。
- **身份化核销**：挂起槽新增 `armedId`，`reservePlan` 记录 `armedRollId` / `armedDailyId`；演算中重抽或取消后，旧回合提交只核销它当时真正用掉的那一份，绝不静默吞掉新挂起。
- **状态栏去重**：已挂起具体日常卡时只渲染 `下轮已挂起 · <短卡名> ×`，绝不并列 `待命：下轮卡 ×`；`force` 胶囊仅在无具体卡时独立显示。
- **跨 Tab 置顶预览区**：`#fd_armed_zone` 位于状态行与 Tab 栏之间，无挂起时零高度；日常与骰子各自展示完整 Cue / 当前刻度 Cue，并各自带重抽与取消；双挂起并列互不覆盖。
- **起链节点数**：微面板「开启故事链」在「篇幅」下新增「节点数」（自动 / 3 / 5 / 8 / 自定义 1~20）+ 实时摘要「共 N 节 · 约 T 轮」；起链时直接传入 `createStoryArc({ beatCount })` 并记忆到 `arcBeatCount`。
- **节数截断根治**：`applyActSpine()`、`parseActSpineResponse()`、`parseActSpineJson()` 原先硬编码 4 节上限，已统一放宽到 20 节硬上限，手动选择 5/8/12/20 节不再被悄悄截断。
- **审稿室单节增补**：`draftSingleArcNode()` 读取本幕主题 / 骨架 / 前后节 / 近期上下文 / 用户提示，有编剧走 AI，无编剧或失败自动降级为归一化进度 + 幕内防重复集合的向量算法节点；`＋ 添加节点` 先落完整占位节并立即打开生成行，按钮按编剧可用性显示「✨ AI 生成」或「🎲 词库生成」，请求期间 loading 防连点。
- **保存校准**：`normalizeArcNodes()` 过滤空壳节、补齐 `id/title/goal/status/budgetTurns/turnsSpent`、按剩余轮数重分配待演预算（每节保底 1 轮）并同步 `totalTurns / totalStages / currentNodeIndex`；「💾 保存并校准」显式执行，增删 / 生成后也会自动执行。
- **决策裁判联动**：新增节点被推进后，O(1) 裁判窗口只读该节目标 + 下一节预览（D14 / P4-11 断言）。
- **验证**：`node scripts/check-imports.mjs`（38 模块）；`node --test scripts/test-*.mjs`（当时 141/141；封版收口后 **166/166**，见 7.11 / 7.12）；无头 Chrome 探针在 1280×800 与 375×812 实测顶栏零溢出（375 下 `maxChildRight=355 < 375`）、跨 Tab 挂起卡正文完整且取消后同帧清空、起链卡同时具备「篇幅 + 节点数」且 🎬 只出现一次。

### 7.11 v3.3.0 封版收口（最终清扫）
- **Swipe 调度幂等**：`usedStagedCue` 只认真正消费的 `chatState.stagedCue`；`commit()` 对 `isSwipeOrRegen` 一律跳过 `updateSchedulingState()`，lock / reroll / free 三种策略下同一楼层都不再二次推进 `phaseCursors`、不重复扣 `motifCooldowns`、不累加 `consecutiveFlatTurns`。
- **审稿室在飞中止**：`arcReviewModal` 维护 `draftRequestSeq` + `AbortController`；关窗 / 新生成 / 增删节 / 保存校准时立即 abort，迟到结果按代次与 `node.id` 双重校验后丢弃，绝不按下标错位回写。
- **元数据核心字段优先**：`capMetadataObject()` 超限时先压缩 `appendedTail / rawCue / tailPreview / debug / candidates` 等低优先级大字段，再按「核心 → 普通 → 低优先级」排序裁剪；`lastTurnReport` 的字段顺序同步调整为核心摘要 / 骰面在前。真实全开负载（含 `appendedTail`）约 3.0–3.3KB，稳定低于 4KB。
- **注入原文透视**：`deliveryCheck` 新增 `appendedTail`（精确追加文本，600 字上限）、`channel / position / charCount / estTokens`；微面板「本轮生效」详情新增默认折叠抽屉与「📋 复制实际注入原文」，旧档自动回退 `rawCue`。
- **休眠 / 跳过可读性**：顶栏分别显示 `💤 休眠 N` 与 `⏭️ 跳过下轮`，圆点增加专属休眠 / 跳过态，title 明确点击后果，并带 Toast 反馈。
- **首启三步引导**：`!firstHintDismissed` 时展示「3 步上手」卡（直接发消息 / 提前定调 / 长线剧本），「知道了」写入持久标志；空存档入口改为 `🎨 上手`。
- **草稿防丢**：起链 pitch / 篇幅 / 节点数草稿在面板关闭重开后自动恢复，成功后或点「清空」复位；工作台新建卡表单同样跨关闭保留并显示「草稿已暂存」；审稿室脏态关闭先内联确认「继续编辑 / 放弃修改」。
- **验证**：`node scripts/check-imports.mjs`（38 模块）、`node --test scripts/test-*.mjs`（**166/166**）、词库重建 5/5 字节一致、`git diff --check` 干净、`git status` 干净；无头 Chrome 在 1280×800 暗 / 浅与 375×812 下复验双挂起 / 休眠 / 跳过三态顶栏零溢出、热区零重叠，注入抽屉 / 复制、引导卡、草稿恢复、脏关闭拦截全部通过。

### 7.12 v1.0.1 社区功能升级（兼容抢话预设 + 通用模型拉取）
- **兼容抢话预设 `allowPlayerImpersonation`**（`globalSettings`，默认 `false`）：旧档迁移默认关闭，非布尔值安全回落；导入导出保留，软恢复遵循默认语义。
- **全链路提示词适配**（`src/impersonation.js`）：`promptComposer` 的日常 / 骰点 / 故事链注入与 `appendedTail`，以及 `arcPrompts` 的起幕脊梁 / 续幕 / 审稿室单节生成共用同一过滤。开启后只剥离「严禁代写玩家言行 / 不抢玩家反应权 / 零代写玩家」等插件自带禁令；零道具、零台词、「严禁提及本指令」等纪律完整保留；内置词卡文本在运行时过滤，绝不改动 `data/*.json`。
- **工作台入口**：导演规则第一屏「兼容抢话预设」开关，切换即保存。
- **通用模型拉取** `src/core/modelFetcher.js`：`deriveModelsUrl()` 覆盖 OpenAI 兼容、OneAPI / NewAPI、OpenRouter、Gemini（`x-goog-api-key`）、Anthropic（`x-api-key` + `anthropic-version`）、Ollama（`/v1/models` → `/api/tags`）；`parseModelsPayload()` 兼容 `data / models / items / 顶层数组`，剥离 `models/` 前缀、去重排序、内置推荐置顶；8 秒 AbortController 超时 + 外部 signal，401/403、404/405、429、CORS、超时全部中文友好分类。
- **模型通道 UI**：编剧与决策双通道统一的「🔄 拉取模型」+ 可搜索列表（200px 滚动、推荐标、当前值高亮、点击回填并收起、可零请求重新展开、不覆写已有模型名）；切换渠道 / 修改端点即清空临时列表（不动已保存模型名），关窗 abort 在飞请求。
- **版本**：`manifest.json`、`EXTENSION_VERSION`、抽屉副标题、README、HANDOFF 全部对齐 `1.0.1`；`homePage` / `auto_update: true` 原样保留。
- **验证**：`node scripts/check-imports.mjs`（38 模块）、`node --test scripts/test-*.mjs`（**166/166**）、词库重建 5/5 字节一致、`git diff --check` / `git status` 干净；无头 Chrome 在 1280×800 暗 / 浅与 375×812 下验证导演规则开关、双拉取按钮、可搜索列表、浅色对比度（5.16:1）与顶栏零溢出，测完已删除探针。

### 7.13 v1.0.2 移动端滚动热修
- **根因 1（手势）**：模块格子的长按兜底只在 `touchmove` 时清计时器，不记录起始坐标与位移阈值，也没有 pointer 事件与手势状态机；移动端一旦判定为长按就会切换屏蔽，和竖向滚动互相打架。
- **根因 2（面板高度）**：`@media (max-width:680px)` 用 `!important` 把 `.fd-l1-panel` 写成 `top:100dvh + translateY(-100%)` 与 `max-height:85dvh`，覆盖了 `positionPanel()` 基于 `visualViewport` 的计算；同时 `.fd-l1-body` 被 `min-height:min(248px,42dvh)` 撑住，顶部固定区（挂起卡 / 引导卡）又没有上限，内容一多就把底部实况条挤出面板。
- **根因 3（工作台）**：移动端 `.fd-modal` 仍以 `100vh` 计算高度，地址栏存在时大于可视高度；`.fd-modal-body` 缺 `overscroll-behavior / touch-action`，嵌套滚动容易卡死。
- **修复**：新增纯函数 `computePanelGeometry()`（窄屏 top 钳位 ≤ `vh-320`，`maxHeight = max(220, vh-top-12)`），`positionPanel()` 在 ≤640px 时同时写 top / max-height，并监听 `visualViewport.resize`；移动端 CSS 取消 top / max-height 的 `!important` 覆盖，`.fd-l1-body` 改为 `min-height:0`、`touch-action:pan-y`、`overscroll-behavior:contain`、底部 16px 安全内距，顶部 / 底部固定区各自限高可滚；模块格子长按改为 8px 位移阈值 + pointer/touch 双通道状态机，全程不 `preventDefault`；工作台 `.fd-modal` 增加 `100dvh` 兜底与滚动链属性。
- **验证**：`node --test scripts/test-*.mjs`（**166/166**，新增 P4-20/P4-21）；无头 Chrome 在 **375×667** 与 **375×812** 下用真实触摸手势实测：面板底边 `655 / 800 ≤ 视口`，`.fd-l1-body` `clientHeight 194 / 292 ≥ 180` 且 `scrollHeight > clientHeight`，第 17 个模块与底部操作按钮均可划到，工作台可滚到底部、零横向溢出，顶栏 `maxChildRight=322.5 < 375`、零溢出零热区重叠；探针测完已删除。

### 7.14 v1.1.0 日常多元化 + 四合一决策 + 故事链 UI 瘦身
- **词库 v5.2**：`build-lexicons.mjs` 直接读取根目录 `Fate & Weave 日常多元化词库 v5.2 升级补充包.md`（与其余词库源一样不纳入 git，只提交生成物）。新增第 18 模块 `banter_turn` 24 卡，单轮池 **18 模块 / 392 卡**；`contrastFormulas` 8 套、`negativeConstraints` 24 条（≤18 字，无字数/篇幅/玩家视角条款）、`delayedSeeds` 16 套升级为 `branches.{warm,comedic,suspense}`；8 套快捷预设补 `banter_turn` 权重。
- **Schema**：`dailySubModules`（6 开关，默认全开）、`contrastRate`（0.12）、`negativeConstraintRate`（0.30）、`decisionControlsTrigger`（true）；聊天级 `activeForeshadowing` 单槽（约 60B），旧 `activeSeeds` 迁移时只保留最近到期的一条后退休。
- **日常引擎**：`src/dailyDiversification.js` 统一核心轨分配（卡 / 槽 / 炉 / 错频 / 伏笔互斥择一）+ 唯一修饰层减法禁令；单轮 Prompt 恒为 **1 核心 + ≤1 条 ≤18 字禁令**；核心全关安全空跑；错频在本地绝不按上下文自动静默；伏笔单槽、关开关冻结、Swipe/Regen 不扣减、分支只读 `lastMood` 不读骰点；`previewNextDailyCue` 与真正注入完全一致。
- **四合一大脑**：`src/engines/pipeline/directorBrain.js` 把 A 日常竞标 / B 上一楼病症 / C 伏笔三分支 / D 故事链场记合并进一次 `askDecisionQuestions`（`decisionGateway` 单次调用、绝不分批）。题数上限 `min(60, 渠道单批上限)`；A 静默线、B 0.72 独立门槛、C 优先于 A、D 沿用滞回；`armedDailyCue` / 预抽卡只跳过 A/B/C、保留 D；失败无感降级本地。`decisionControlsTrigger=false` 时先掷本地概率。
- **X-Ray**：`lastTurnReport.decisionXray` 只存精简归因（mode / intervention / winner / runnerUp / diagnosis / foreshadowBranch / arcJudge，≤350B），微面板用 3 行大白话展示；`lastTurnReport` 压测 < 4096B。
- **故事链 UI**：未开链态单行 4 档节奏（仅自定义展开轮数 / 节数 / ∞），主键 `🎬 开始执导`，高级选项降级为文字链；运行态单行标题 + 分段节拍条 + `⏭️ 下一节` / `📜 剧本大纲` 2 主键，暂停 / 换幕 / 结束收进次级文字行并保留行内确认；工作台删除重复节数设置，只留幕间与顶栏迷雾；「审稿室」全面更名「剧本大纲」，时间轴待演节点击展开，保留 `AbortController`、按 `node.id` 回写与脏态确认。
- **版本**：`manifest.json`（`homePage` / `auto_update` 原样保留）、`EXTENSION_VERSION`、抽屉副标题、README、HANDOFF 全部对齐 `1.1.0`。
- **验证**：`node scripts/check-imports.mjs`（40 模块）、`node --test scripts/test-*.mjs`（**196/196**）、词库连续重建 5/5 字节一致、`git diff --check` / `git status` 干净；无头 Chrome（真实 CDP 触摸与滚轮手势）在 1280×800 暗 / 浅、375×812、375×667 共 **32/32** 项通过：顶栏双挂起零溢出、日常 Tab 20 格可滚到底（clientHeight 208–306 < scrollHeight 656–845）、故事链运行态 4 段节拍条 + 2 主键、工作台 6 开关 / 无重复节数、创意工坊 392 卡、剧本大纲 4 节点、零运行时错误；探针与临时文件已删除。

### 7.15 v1.1.0 增量：日常主界面重构 + 命运骰 2.0 正交双轨
- **日常 UI**：空状态栏无瞬态标签时整行不渲染；5+1 引擎做成微卡片（4 字名 + 7 字副标 + 开启高亮），点任意卡片即时在白话举例条解释；5 条核心全关显示黄字防呆与「恢复推荐组合」；18 题材改为 4 语义分组可折叠权重池，三态（关 / ×1 / ×2·×3）取代神秘小圆点；R18 提到顶行，网格里重复的「全随机」删除。
- **权重**：`blocks` 新增 `x3` 状态（3 倍权重），schema / 引擎 / 预设 / 热区判定全部同步。
- **命运骰 2.0**：`dice.playerDiceEnabled / playerDiceDifficulty / playerDiceFlavor / eventDiceEnabled / eventDiceDifficulty`；`data/dice_and_presets.json` 新增 4 套难度区间（standard 严格等于原 daily 11 档）与 `tracks.player / tracks.event` 两套 11 档基底；事件骰恒定 `universal_event`、绝不继承玩家风味。旧 `diceEnabled / activeDialId` 一次性迁移且幂等。
- **UI**：命运骰 Tab 重写为双卡片（玩家：难度 4 格 + 风味胶囊 + DIY；事件：仅难度 4 格），动态局势摘要、按需折叠的优劣势/修正/意图抽屉；顶栏升级双轨胶囊（独立 [x]、关闭轨收窄、双轨并行显示）；跨 Tab 挂起卡与底部「本轮生效」同时展示双骰。
- **生命周期**：`armedEventRoll` 与玩家骰平级（set/get/clear、STOP 保活、commit 核销、切聊清空、与跳过互斥）；`swipePolicy lock/reroll/free` 同时覆盖双骰；`isSwipeOrRegen` 不重复推进调度；楼层快照与 messageBadge 记录/回显双骰；`eventDice*` 进入 `capMetadataObject` 核心白名单。
- **验证**：`node scripts/check-imports.mjs`（40 模块）、`node --test scripts/test-*.mjs`（**208/208**）、词库连续重建 5/5 字节一致、`git diff --check` 干净；无头 Chrome（真实 CDP 触摸/滚轮）在 1280×800 暗/浅、375×812、375×667 共 **29/29** 项通过：顶栏「玩家骰 + 事件骰 + 日常卡 + 故事链」极限态零溢出零热区重叠、日常 Tab 6 微卡片 / 4 分组 18 标签 / 可滚到底、命运骰双卡片 4 难度等宽（68–74px 全等）/ 风味零裁断 / 事件骰零风味、浅色主题关键文字对比度 ≥3:1、零运行时错误；探针测完已删除。

### 7.16 v1.1.0 增量：AI 楼层限定 + 双态悬浮窗 + 顶栏互切 + 小魔棒入口
- **错挂根治**：`src/ui/dom.js` 新增纯查找 `findLatestAiMessageEl()`：只认 `#chat` 内 `is_user="false"`、非 `is_system="true"`、未隐藏（hidden / display:none / displayNone）的 `.mes`，倒序取最后一条。`statusBadge` 挂载前清理所有非目标 `.fd-mes-controls`；用户刚发送（新增 `MESSAGE_SENT` 下一拍同步）或中途停止时，胶囊停留在上一条 AI 楼层；0 条 AI 楼层时绝不挂到 User，由小魔棒 / 悬浮窗承接。
- **窄屏角色名**：挂载楼层加 `.fd-mes-active`，`@media (max-width:640px)` 下 `.ch_name` 允许换行，控制条 `order:99; flex:1 0 100%` 落到角色名下方；`.name_text` 省略号收敛，`.ch_name` 零横向溢出。
- **共享胶囊内核**：新增 `src/ui/capsuleKernel.js`，把双轨骰子 / 日常 / 故事链的 DOM 构建、状态解析、事件绑定与忙锁从 `statusBadge.js` 抽出。楼层条与悬浮条复用**同一个内核实例**，不存在第二套失步状态。
- **双态悬浮窗**：新增 `src/ui/floatingDock.js`。收起态 `#fd-floating-orb` 为 42px 贴边球（运行主题色环 / 休眠蓝紫环 + 💤 / 总开关灰暗环 / 任意挂起项 ⏳ 角标，3 秒无交互淡至 0.48）；Pointer Events + `setPointerCapture`，位移 ≤6px 视为点击展开，>6px 拖拽，松手按球心最近边缘磁吸并持久化 `{ edge, yRatio }`。展开态 `#fd-floating-dock` 复用三组胶囊，尾组含 `⚙️ 面板` / `↩ 贴回楼层` / `›`；条内连点 🔄 / ✕ 保持展开，点条外收起。`window.resize` 与 `visualViewport.resize` 只重算 `left/top` 并临时钳位，绝不覆写已存 `yRatio`。
- **fixed 红线**：悬浮球 / 悬浮条 / L1 面板全部只写 `left/top`，并显式 `right:auto; bottom:auto`；无任何 `bottom:0` / `inset:0`。悬浮条手机端 `box-sizing:border-box`，`max-width: min(336px, calc(100vw - 16px))`。
- **互切与提示**：微面板标题栏新增 `🫧 / 📌` 一键互切；工作台「导演规则 → 🖥️ 界面与入口」新增三形态选择器（📌 楼层胶囊 / 🫧 悬浮窗 / 🪄 仅小魔棒）+ 小魔棒入口开关，`wand_only` 自动勾选并锁定入口。手机 ≤640px 且 floor 时出现一次性轻提示（一键切换 / 以后再说，二者都持久关闭）。
- **小魔棒入口**：新增 `src/ui/wandMenuEntry.js`，在 `#extensionsMenu` 内幂等挂载唯一 `#fd-wand-entry`（原生 `.list-group-item.flex-container`），右侧实时状态（⏳ 已挂起 / 💤 休眠 / 运行中 / 已停用）；点击关闭菜单并打开 L1。菜单延迟渲染时用最多 40×500ms 的轻量重试补挂，不使用全局 MutationObserver。
- **无锚点定位**：`microPanel` 显式 `open(null)` 时清空旧锚点；无锚点分支改为水平居中、`top:8px` 安全区，`maxHeight = Math.max(220, vh - top - 12)`，绝不写 `bottom`。
- **Schema**：`uiDisplayMode`（floor / floating / wand_only，默认 floor）、`showWandEntry`（默认 true）、`floatingPos { edge, yRatio }`（默认 right / 0.35，比例 0.08~0.88）、`mobileFloatTipDismissed`（默认 false）。导入统一走 `migrateGlobalSettings` 归一化，`wand_only` 强制 `showWandEntry=true`。
- **验证**：`node scripts/check-imports.mjs`（43 模块）、`node --test scripts/test-*.mjs`（**223/223**）、词库连续重建 5/5 字节一致、`git diff --check` 干净；无头 Chrome（CDP）在 **1280×800 暗 / 1280×800 浅 / 375×812 / 375×667** 四场景全部通过：User 为最新楼层时仅 AI 楼层 1 条胶囊、User/系统 0 残留、`.ch_name` `scrollWidth == clientWidth`（375 下 341/341）、角色名宽 32px；floating 后 `#chat` 胶囊清零，悬浮条 336×63（375）/ 514×39（桌面）、零横向溢出、三组胶囊、双骰与日常手抽/取消成功且保持展开、「贴回楼层」恢复 floor；L1 无锚点场景面板底边 `655/667`、`800/812`，居中且 `.fd-l1-body` 可滚到底；所有 fixed 元素无 `bottom:0` / `inset:0`。探针与临时文件已删除。

### 7.17 v1.1.0 品牌更名：对外展示统一为 Fate & Weave
- **只改展示层**：`manifest.json` 的 `display_name` 改为 `Fate & Weave`，新增品牌化 `description`，`author` 改为 `Fate & Weave Team`；`homePage`、`auto_update`、`version` 原样保留。
- **单一品牌常量**：`src/constants.js` 新增 `APP_DISPLAY_NAME = 'Fate & Weave'` 与 `EXPORT_FILE_PREFIX = 'fate-weave'`；i18n、微面板、楼层条、悬浮窗、小魔棒、消息角标、工作台、剧本大纲与 `/fd` 命令描述统一引用。
- **内部标识零破坏**：`EXT_KEY = 'fate_director'`、`PROMPT_TAG = 'fate_director_live_cue'`、`extra.fate_director`、`fate-director-config-v1` / `fate-director-pack-v1` schema、`.fd-*` CSS、`#fd-*` DOM id、`/fd-*` 指令与 `fateDirectorInterceptor` 全部保持原样；旧版配置 / 卡包仍可导入。
- **新导出文件名**：`buildExportFilename(kind, date)` 统一生成 `fate-weave-config-YYYYMMDD-HHmmss.json`、`fate-weave-pack-*.json`、`fate-weave-diagnostics-*.txt`；工作台新增「下载配置文件 / 下载卡包文件 / 下载报告」按钮，导出提示同步显示默认文件名。
- **词库源文件更名**：4 份根目录词库 Markdown 与 `build-lexicons.mjs` 路径同步改为 `Fate & Weave ...`；重新生成 `data/*.json` 后零字节漂移。
- **文档**：README / HANDOFF 标题与正文更名；存储结构章节明确注明内部键名沿用旧标识以保老存档兼容；故事链在 README 中标注为实验性功能。
- **验证**：`node scripts/check-imports.mjs`（43 模块）、`node --test scripts/test-*.mjs`（**226/226**）、词库重建零漂移、`git diff --check` 干净、`git status` 干净。

### 7.18 v1.1.0 增量：悬浮层与 L1 面板彻底分离 + Pointer 拖拽修复
- **根因 1（大面板死赖不走）**：形态切换只改 `uiDisplayMode`，没有单一协调器关闭已打开的 L1，也没有销毁悬浮层 DOM；切回 floor 后只是把元素 `display:none`，形成幽灵窗。
- **根因 2（拖不动）**：旧拖拽只绑在浮球自身，电脑端迷你条完全没有拖拽入口；move/up 也未统一挂到 fixed 根容器，刷新重排还可能覆盖拖拽中的 `left/top`。
- **根因 3（残留关不掉）**：悬浮层、楼层胶囊与 L1 面板三套可见性各自为政，没有「先关面板、再原子互斥挂载」的路径。
- **架构分离**：`#fd-floating-root` 现在只承载悬浮层，绝不包含 Tab 或大面板；L1 `.fd-l1-panel.fd-micro-panel` 永远是点胶囊文字后临时弹出、`✕` / 空白 / Esc 即关的弹层。统一入口 `setDisplayMode(mode)` → 关闭 L1 → 刷新 → `floatingDock.syncDisplayMode()` → `statusBadge.syncDisplayMode()`。floor 与 wand_only 会 `.remove()` 整个悬浮根并解绑全局监听。
- **桌面**：常驻 36px 单行磨砂迷你条（实测高度 36px），左侧 `⋮⋮` 拖拽柄，中间共享三组胶囊，右侧 `📌` 切回顶栏；3 秒无交互淡至 0.68。
- **手机**：默认 40×40 贴边浮球（闲置 0.45），单点展开无 Tab 的紧凑轻控条；点胶囊文字打开 L1 时浮球/轻控条让位，关闭 L1 自动回球。
- **Pointer 拖拽**：fixed 根容器统一 `left/top` + `right/bottom:auto` + `transform:none`；pointerdown 记录起点并 `setPointerCapture`，位移 >5px 才进入拖拽；松手桌面保存 `{ xRatio, yRatio }`，手机按最近边缘磁吸保存 `{ edge, yRatio }`；拖拽后的合成 click 被捕获阶段吞掉。
- **UI 细节**：L1 标题栏新增常驻 `✕`；日常 5 张玩法引擎卡固定 2 列且副标自动换行零截断；日常总开关改为圆点状态药丸，删除 `[x] 开` / `[ ] 关` 的 ASCII 方括号。
- **验证**：`node scripts/check-imports.mjs`（43 模块）、`node --test scripts/test-*.mjs`（**228/228**）、`git diff --check` 干净。无头 Chrome 真实输入 E2E：1280×800 鼠标在 `⋮⋮` 上拖拽实测 `(180, 120)px`、迷你条高度 36px、拖拽不误弹 L1、L1 `✕` 关闭后迷你条仍在、`📌` 切回后悬浮根为 null 且楼层胶囊恢复、日常 5 卡 2 列副标 overflow 全为 0；375×667 触摸拖拽跨中线 `edge right → left`、40×40 浮球、轻控条 336×89 完整在视口内、点文字开 L1 后关闭回球；所有 fixed 元素无 `bottom:0` / `inset:0`。探针测完已删除。

### 7.19 v1.1.0 增量：日常 6 模块并行齐交火 + 题材池单击必生效
- **首击失灵根因（已在真实浏览器复现）**：题材标签同时绑 `pointerdown` 与 `touchstart`，而 `pointerdown` 对鼠标直接 `return`，导致 `moved` / `longPressed` 在鼠标路径上永不复位；`pointermove` 却对所有指针类型生效，位移 >8px 就 `moved = true`，随后的 `click` 守卫把**第一次点击吞掉**并复位标志，于是「第二次才生效」。这与预设无关，故表现为「所有预设下首击失灵」。次因：400ms 长按兜底在慢点时先触发屏蔽并吞掉 click；两类事件双绑导致计时器重复。
- **修复**：统一只走一套指针事件（有 `PointerEvent` 时不再叠加 `touch*`）；所有指针类型都在按下时复位标志；`pointermove` 仅在真正按住时参与判定；长按计时只给触屏类指针开。长按触发后额外用 `suppressClickUntil` 时间窗兜底——长按会重渲染，旧节点已脱链，闭包标志拦不住落在新节点上的 click。
- **题材池**：默认常开，任何预设（含全随机）之后都不再自动折叠；折叠头文案与真实开合状态严格同步（`展开微调 ▾` / `收起 ▴`）；头部新增 `全开×1`（尊重 R18 锁）与 `全清`，均 `preventDefault + stopPropagation`。
- **透明全随机**：删除 `getEffectiveModuleWeights` 里「权重全空就改用安全随机池」的黑盒分支；`全随机` 预设改为批量赋值（R18 锁开 → 16 项 ×1、擦边/色色为 0；锁关 → 18 项全 ×1），摘要如实显示 `已启 N/18`。安全随机池与弹药权重的旧 UI 一并下线（schema 字段保留以兼容旧存档）。
- **6 轨并行**：`DAILY_TRACKS` 成为唯一真源（大白话名 / 副标 / 默认概率 / 样例），`globalSettings.dailyModuleRates` 存 6 个独立概率（`0..1` 钳位），旧 `contrastRate` / `negativeConstraintRate` 迁移时无损并入。`planDailyLocal` 不再「5 选 1」：到期伏笔必还 → 全局触发率 → 6 轨各自独立掷点 → 组合包 `items[]`；禁令可单出；手抽 `previewNextDailyCue` 在 6 轨全未中时按概率加权保底抽中 1 轨。
- **四合一大脑**：Zone A 按轨分组、每轨独立过动态门槛 `max(静默线, 0.90 - rate * 0.45)`，多轨可同轮叠加；Zone B 门槛 `0.85 - rate * 0.35`，`rate = 0` 跳过；Zone C/D 照常独立结算。仍是**单次 HTTP、≤60 题**。
- **通告单**：单层保持极简单段（不加融合头）；≥2 层渲染 `[日常编排 · 融合指引]` + 固定顺序 `主事件 → 节奏参考 → 气氛反差 → 灵感佐料 → 伏笔暗线 → 写法硬约束（置底）`；命运骰与故事链区块完全独立。单块上限放宽到 420/500 字以完整容纳 6 层；预算吃紧时**先整层丢弱层**（佐料 → 反差 → 节奏），绝不腰斩置底的硬约束与伏笔。
- **UI**：6 卡统一 2×3 网格（点卡片切开关并聚焦、点右上概率胶囊只调概率不关闭，关闭态点它=开启并跳默认值）；底部两行「真实样例 + 精调条」（`-5% / 滑块 / +5%`，伏笔标注「埋笔概率」）；顶栏 / 悬浮条胶囊显示领衔项短名 + `+N`；挂起卡与「本轮生效」逐条列出命中模块与文案；楼层快照额外记录轨名以支持多模块角标。
- **兼容抢话预设回归**：`allowPlayerImpersonation` 全链路复查通过——工作台「导演规则」第一屏的 `#fd_allow_impersonation` 仍直读写 `globalSettings.allowPlayerImpersonation`；`promptComposer` 只在开启时把故事链尾巴的「不抢玩家反应权」换成中性句、并去掉纪律里的「严禁代写玩家言行」；词库侧无任何防抢话条款（`banned` 扫描 5 份 data 全零命中），24 条减法禁令不含玩家视角条款，`pickNegativeConstraint` 的抢话过滤继续保留。新增极限组合单测：6 模块齐交火 + 玩家骰（4 难度 × 5 风味）+ 客观事件骰 + 故事链，开启时零残留、关闭时约束完整。
- **验证**：`node scripts/check-imports.mjs`（43 模块）、`node --test scripts/test-*.mjs`（**241/241**）、词库零漂移、`git diff --check` 干净。无头 Chrome（真实 CDP 鼠标序列 `pointermove → pointerdown → pointerup → click`）在 1280×800 与 375×667 实测 **10/10**：全随机后单击题材标签一次即 `×1 → ×2`、切日常预设后单击一次即生效、折叠头文案同步、全清 / 全开×1 生效且不误触折叠、概率胶囊只调不关并聚焦精调条、`±5%` 与滑块实时落盘、6 卡副标零截断、375×667 日常 Tab 可滚到底、胶囊 `+5` 文案且 375px 零溢出、浅色主题同样零溢出零截断。探针与临时 E2E 脚本测完已删除。

### 7.20 v1.1.0 增量：日常词库 v6.0 全域升级 + 防串味域绑定 + 4×6 分组矩阵
- **单一源文档**：日常相关的全部详细源文档已**无损整合**进 `lexicon_daily_pure.md`（用 `<!-- FD_SOURCE:xxx -->` 分段收录 `single_v50` / `daily_v52` / `daily_v60` 三层，后面的层优先级更高）。`scripts/build-lexicons.mjs` 只读这一个文件；整合前后重建 `data/*.json` **字节级零漂移**，随后连续两次构建同样字节级幂等。
- **可读镜像**：`lexicon_daily_readable.md` 由 `node scripts/build-daily-readable.mjs` 从 `data/*.json` 生成（`--check` 做漂移检查），仅供阅读、**不是构建输入**，因此永远不会出现第三份不同步副本。
- **v6.0 规模**：叙事向量 **12 → 16 维**；主题模块 **18 → 24**（⑰ 补齐第 17–20 条，新增 ⑲–㉔ 各 20 条），总卡数 **392 → 516**；伏笔 **16 → 28**（`seed_17`–`seed_28`，仍是 1 前兆 + 3 分支）；槽位 **14 → 30 套模板 + 20 张隔离词表**（旧 14/8 全量替换）；熔炉 **4 → 7 轨**（轨 1–3 重构为 4×4，轨 4 原样保留，新增轨 5–7），组合数 **9300 → 9472**；减法 **24 → 40**；错频 **8 → 16**。
- **构建期硬校验**（任一不满足直接报错，坏词库绝不落盘）：30 套模板引用的每个 `{{slot:...}}` 都命中非空词表；7 轨熔炉每轴恰好 4 个语义子组、左右各自零重复词且左右不撞词；40 条减法 ≤18 字且无字数/篇幅/玩家视角越权条款；8 套预设覆盖全部 24 模块。
- **域绑定（Domain Binding）**：24 模块按 4 大语义域（`life` / `romance` / `social` / `world`）挂 `domains`；槽位、熔炉、伏笔、减法、错频全部带域标签，引擎只从**当前启用模块覆盖的域**里抽。`resolveActiveDomains(blocks)` 产出 `activeModules / activeDomains / isPureSolo`；纯独处态（只开 `solo_ambient`）只允许 `allowSolo` 模板、只走旅途熔炉、且不吃通用错频。同时删除了「权重全空就改用安全随机池」的黑盒兜底。
- **默认权重策略（老玩家无损）**：旧存档的 18 个模块权重 / 屏蔽态 / 自定义词卡 / `dailySubModules` 原样保留，新增 6 模块按 `createDefaultBlocks()` 增量补全——`coop_craft` 与 `friction_repair` 默认 `×1`（与日常画风最兼容），`journey_wander` / `power_shadow` / `social_mask` / `crisis_eerie` 默认 `off`（强风格，由预设或用户按需开启）。这样老用户升级后画风只多两缕温和气味，不会被惊悚或权谋突然闯戏。
- **四合一配额**：Zone A 的错频改为按域过滤后每轮轮换抽 4–6 套（不再把 16 套全塞死）；Zone B 诊断 = 5 条高频通用 + 最多 5 条**当前激活域专属**病症（战斗/惊悚/群像/亲密各有专治项）；仍严格**单次 HTTP、`noul.length ≤ 60`**。X-Ray 每轨只记短摘要 + 得分 + 门槛。
- **UI**：题材权重池改为 **4 组 × 6 格**矩阵（桌面 3 列×2 行、375px 2 列×3 行），每组头部有「分组名 · N/6」与极轻的 `全开` / `全关`（只动本组 6 格）；创意工坊新增 4 大分组筛选，516 卡全量无截断。
- **验证**：`node scripts/check-imports.mjs`（43 模块）、`node --test scripts/test-*.mjs`（**247/247**）、词库构建字节级幂等、`git diff --check` 干净。无头 Chrome（真实 CDP 鼠标事件）在 1280×800 与 375×667 实测 **7/7**：4 组各 6 格且分组头带计数与全开/全关、分组微操只动本组、1280 横向零溢出、375×667 为 2 列网格且能滚到底、滑动不误触、浅色主题零溢出、顶栏胶囊 `+N` 且 375px 零溢出。探针测完已删除。

### 7.21 v1.2.0 增量：移除高热回退 + 自定义题材安全锁 + 6 项独立概率 + 零卡顿滑块
- **高热运行彻底移除**：删除 `chatState.highHeatTurnsLeft` 倒计时、`turnTransaction` 归零自动回退 `previousCalmBlocks`、微面板顶部黄色横幅与「立即回退」按钮，以及 `highHeatAutoRevert` / `highHeatRevertTurns` / `previousCalmBlocks` / `previousCalmPresetId` 四个 schema 字段与相关 i18n 文案。旧存档里的残余字段由 schema 白名单在迁移时静默丢弃，绝不报错。`highHeatPolicy`（决策模型在擦边内容时切本地防审查）与 `cooldownOnHighLevel` / `postHighCooldown`（高能后冷静）是另一套机制，原样保留。
- **自定义题材安全锁（无损）**：`r18Lock` / `safeLock` 迁移为 `moduleLockEnabled`，新增 `lockedModuleIds`（默认 `['edge_tease','nsfw_play']`，等价旧 R18 硬锁）；`lockEdgeTease` 并入锁单后下线。`isModuleLocked()` 是唯一判定入口：`getEffectiveModuleWeights` 把锁单内模块的**有效权重**置 0，`resolveDomainContext` 把锁单并入 `resolveActiveDomains` 的屏蔽列表，使对应槽位 / 熔炉 / 伏笔 / 减法 / 错频随域静默。**`chatState.blocks` 里的 ×1/×2/×3 永远不被改写**：锁定只是读取层过滤，解锁瞬间原样恢复，引擎也永不自动重新上锁。工作台「安全与外观」提供总开关 + 4 组 24 题材勾选芯片 + 「恢复默认 R18」；微面板锁胶囊显示 `🔒 题材锁 (N)`，`⚙` 直达配置区，4×6 矩阵中被锁格子灰显带 🔒，点击（含 ×2 徽章与右键屏蔽）只弹提示、不动权重；分组计数显示真实生效数；预设 / 分组全开 / 全开×1 一律跳过锁单内题材并保留其原值。
- **6 项独立概率（最终形态）**：`dailyModuleRates` 是唯一概率源，6 项默认 `cards 100% / slots 30% / furnace 30% / contrast 15% / foreshadowing 30% / negativeConstraints 30%`。总阀 `triggerRate` 命中后，6 项各自 `rng() < rate` 独立掷点，同轮可 0~6 轨叠加；`foreshadowing` 只在无在途伏笔时埋笔，`negativeConstraints` 只在本轮确有产出（含故事链护航态）时附带。Domain Binding 与题材锁继续对 6 项生效；`noul ≤ 60` 的四合一 A 区仍按轨分组、各用自身概率算动态门槛。中途曾试行的「4 选 1 共享 100% 归一化权重 + 四色比例条」已按产品要求完全回退，旧档里的 `dailyTrackWeights` 在迁移时无损映射回核心 4 项独立概率。
- **总阀单一入口**：微面板「日常微导演」顶部、6 张玩法卡正上方是全宽的 `🎯 日常插话概率（总阀）`（`step=1` 滑块 + 可键入数字框 + `%`；开启决策接管时提示「决策接管中 · 仅作离线兜底」）。工作台的 `日常插话概率` 滑块已移出，只保留 6 项独立概率的详细配置与一句指向微面板的引导。
- **零卡顿滑块**：删除共享底部调参栏、`-5% / +5%` 按钮与「点概率胶囊循环档位」的隐式自增；所有概率控件统一 `step=1`，每行只有独立 Toggle 启停，点卡片空白处不再切换开关。`input` 阶段只做 O(1) 原地更新（同行数字框与滑块 `--fd-fill` 轨道填充），**绝不 `render()`、绝不落盘**；`change` / 数字框 `blur` / `Enter` 才写回并保存。数字框去掉原生上下箭头，越界统一钳位 `0..100`。375px 两列布局下 6 张卡的标题完整显示、无省略号截断。
- **验证**：`node scripts/check-imports.mjs`（43 模块）、`node --test scripts/test-*.mjs`（**260/260**）、词库构建字节级幂等与可读镜像零漂移、`git diff --check` 干净。一次性无头 Chrome（真实 CDP 鼠标事件 + 真实 DOM）在 1280×800（深/浅）、375×812、375×667 实测 **23/23**：无高热横幅、4×6 矩阵 24 格且默认锁 2、点击被锁格子权重不变、总阀位于 6 卡正上方、6 个标题零截断（`scrollWidth <= clientWidth`）、无占比徽章与漏斗文案、工作台已无总阀、真实拖动总阀与玩法滑块各 10 帧节点引用不变且 0 次落盘、松手后提交、浅色对比度 13.62、各视口零横向溢出、375px 双挂起顶栏零溢出、375×667 微面板可滚到底。探针测完已删除。

### 7.22 故事链 v7 大修：纯机械引擎 + 四轨导演统一编排 + 故事链 UI 升级
- **烈度元数据单一真相源**：`lexicon_story_arc_pure.md` 末尾新增「五、故事链元数据」表（69 行），是 `intensity / domains / allowSolo` 的唯一来源；`scripts/build-lexicons.mjs` 的 `parseStoryMetadata()` 把它编译进 `data/story_arc_vectors.json`（31 模块）与 `data/story_arc_skeletons.json`（28 骨架 + 10 突变器）。缺项、重复、非法枚举、非法域、数量不为 31/28/10 一律抛错中断构建；连续两次构建字节级幂等。运行时 JS 里**没有任何**烈度表硬编码。
- **自动烈度软协同**：`resolveArcIntensityPreference(manual, gs, domainContext)`（`src/engines/arc/arcOrchestration.js`）。手选烈度 100% 服从；`auto` 时只有日常模块全部落在单一烈度分组才软对齐，总开关关闭 / 无模块 / 混勾多组时保持完全独立。`dailyEnabled` 是聊天级开关，由调用方并入 `domainContext` 传入。
- **`isPureSolo` 防穿帮起幕**：`lexicon_blend` 且 `resolveActiveDomains(...).isPureSolo === true` 时，骨架 / 模块 / 突变器全部先过 `allowSolo !== false` 过滤（`filterStoryCandidates`）。
- **三态起幕（方案 B）**：`resolveArcLaunchMode()` 决定 `arcMode`：有主题未选模块 → `custom_pure`（`mainModule = null`、`spiceModule = null`、`primaryModuleIds = []`，**全幕零模块抽取**，事件候选只从 12 维取，骨架/突变器在自动烈度下只用 `light|tension` 安全池）；有主题且选模块 → `custom_guided`；无主题 → `lexicon_blend`（保留 70/30 混血）。`ai_writer` 仅用于旧档迁移（无模块的旧链）。
- **`activeArc` v7 字段**（全部在 `normalizeActiveArc` 里加法式规范化，旧档缺省即默认）：`arcMode / arcGravity / intensityTier / arcDomains / serialMode / twist / recentVectorIds / usedVectorCycle / usedWordIds`。旧档 `twist` 恒为 `null`，绝不回溯注入暗牌；合计 < 300B。
- **`arcGravity` 长线主轴**：有主题取玩家原话；留空从主模块抽 1 条并记入 `usedWordIds`。每轮作为 S2 段的最高锚点注入，UI 用 `🧲 主轴` 展示（随机主轴遵守迷雾折叠）。
- **节内三态纯函数**：`src/engines/arc/arcRhythm.js` 的 `resolveArcTurnState()` 严格按 `finale → single_pivot → plant → pivot → escalate` 判定，加压阶段用 `(turnsSpent-1)%3` 轮换 3 套战术动词。**不落任何子态标记**，每次渲染与 `prepare()` 都实时重算。
- **12 维周期与硬屏蔽**：`usedVectorCycle`（满 12 清零）、`recentVectorIds`（近 3 轮硬屏蔽）、`usedWordIds`（最近 24 条）只在**回合提交**时由 `applyArcTurnDirective()` 核销；`previewArcTurnDirective()` 零副作用。与日常 16 维（`F01–F16`）严格隔离（故事链是 `V01–V12`）。
- **拐点暗牌**：`twist.targetStageIndex = min(total-2, max(1, round((total-1)*0.6)))`，只在目标节的 `pivot / single_pivot` 轮注入一次；开启暗牌后不再把突变器预先烘进节点目标（防剧透）。
- **剥洋葱锁 / 柔性引力 / 单多人中性**：非尾声可局部松动但核心悬念不清零；尾声正面回收并留下不可逆余温。全部文案使用「当前局势 / 场景线索 / 心绪变化 / 当下互动或独处进程」，**零次**出现「双方 / 两人 / 二人」。
- **`+1 轮` 延拍**：`extendCurrentArcBeat(chatState, delta=1)` 只加本节 `budgetTurns` 与 `totalTurns`（有限幕同步 `plannedTurns`），**绝不重置 `turnsSpent`**，因此 `pivot` 会立刻退回 `escalate`。
- **`∞ 季播连载` 防死锁**：`serialMode` 下 `advanceArcNode()` 永不解链，清掉淡出标记、写 `arcCooldownRemaining`，休整归零后自动续第 `actIndex+1` 幕。
- **`arcYieldDaily` + `escort`**：全局新开关（默认 true，旧档自动补全）。只在子态为 `plant / single_pivot / finale` 且没有 `armedDailyCue` 时让路；护航态跳过重型 5 轨，只保留分域减法，减法候选域由 `resolveEscortNegativeDomains()` 计算（`custom_pure` 且 `arcDomains` 为空时仅 `['*']`，否则 `故事链域 ∪ 日常域 ∪ ['*']`）。到期伏笔在护航轮顺延 1 轮（写回 `turnsLeft = 1`），身份与域完整保留。
- **决策引擎护航协同**：`buildBrainPlan({ escort, escortDomains })` 在护航态跳过 Zone A（日常竞标）与 Zone C（伏笔分支），但**复用 v6.0 的 Zone B 动态分域病症挑选器**（8–10 题，域换成 `escortDomains`）+ Zone D 故事链裁判（2 题）；`interpretBrainAnswers` 允许无 A/C 产出时也结算 B 区减法。严格 1 次 HTTP、`noul ≤ 60`。
- **事件骰四态动态锚定**：`resolveEventDieTarget()` → `both / arc / daily / ambient`。`both` 只在故事链 + 日常核心产出并发且处于中段 `escalate` / 非尾声 `pivot`（或有挂起卡并发）时成立。v6.0 三类特殊模块（`banter_turn` / `solo_ambient`(旧名 `solo_quiet`) / `slice_vibe`(旧名 `silent_healing`)）并发时自动收敛为温和锚定口径，绝不强塞物理事故或凭空召人。
- **五段式四轨总令**：`promptComposer.composeCuePrompt()` 重写为 `[玩家行动裁决] → [宏观主线节奏] → [本轮事件火花] → [事件走势判定] → [导演守则]`，空轨自动省略、纪律尾句只出现一次，保留原有预算裁剪与 `dropLayer` 降级。剥洋葱锁与事件骰并存时追加层级裁决律。`storyArcContext.CUE_MARKERS` 同步收录五个新头名，注入块仍可 100% 洗净。
- **报告增量**：`lastTurnReport` 新增极短 `dailyYieldedToArc / yieldReason / eventDieTarget / arcSubState / arcStage / arcCut / arcTwist`；满载（24 模块 + 故事链 + 双轨骰子）实测 < 4096B。
- **UI**：起链卡主题框下方实时模式反馈（`describeLauncherMode`）；`∞ 季播连载（每幕 N 节循环）`；折叠区新增「烈度偏好」与「启用拐点暗牌突变器」；运行态主卡改为「单行顶栏（幕·模式 + X/Y 节·本节 N/M 轮）+ 分段条 + 主轴行 + 子态/锁态胶囊 + 三主键（`+1 轮` / `⏭️ 下一节` / `📜 剧本大纲`）+ 次级确认行」；审稿室新增可编辑主轴与暗牌遮罩/窥视/移除，当前节显示「已演 X/Y 轮」；工作台新增「新节切入时日常自动让路」开关；「本轮生效」新增四轨归因块（`renderTrackAttribution`）。
- **验证**：`node scripts/check-imports.mjs`（45 模块）、`node --test scripts/test-*.mjs`（**283/283**，新增 `test-arc-mechanical.mjs` 16 条与 `test-arc-orchestration.mjs` 7 条）、词库构建两次字节级幂等、日常可读镜像零漂移、`git diff --check` 干净。一次性无头 Chrome（真实 CDP 鼠标事件）在 1280×800（深/浅）、375×812、375×667 实测 **13/13**：起链模式反馈实时切换、运行态顶栏/胶囊/三主键零折行溢出、`+1 轮` 实时刷新且 `turnsSpent` 不变、主轴编辑落盘、暗牌遮罩→窥视→收起、四轨归因三行齐全、4×6 矩阵 24 格、375px 双挂起顶栏零溢出、375×667 全 Tab `touch-action: pan-y` 且可滚到底、工作台让路开关可切换。探针测完已删除。

---

## 8. v2.0 故事链纯机械重构 + 新版 UI（当前，2026-12-16）

> 本节覆盖此前 7.x 的历史实现；与本节冲突的旧描述（AI 编剧 / 四合一 / 6 层通告单 / 旧 v7 故事链）均以本节为准。
> 版本为 **1.3.1**（`v1.3.0` 为上一发布标签）；本次发布升级版本号并附带 8.7 的节奏修复、推进提醒与手牌快捷换节，`manifest.json` 的 `homePage` / `auto_update` / 品牌与 storage keys 均未改。

### 8.1 数据与词库（`lexicon_story_arc_pure.md` → `data/story_lexicon.json`）
- 唯一真相源：`scripts/build-lexicons.mjs` 只读 `lexicon_daily_pure.md`（日常 v6.0）与 `lexicon_story_arc_pure.md`（故事链 v2.0）。旧 `data/story_arc_vectors.json` 与 `data/story_arc_skeletons.json` 已删除。
- 规模：**37 个题材模块**（M01–M31 各 60 条 + M32–M37 各 40 条 = 2,100）、**14 维镜头**（V01–V12 各 100 + V13/V14 各 50 = 1,300）、**10 套骨架**（9 固定 + `sk_sandbox` 2–8 节自由积木）、**28 套蓝图**、**16 张暗牌**、**4 种尾声风味**、**24 条主轴参考**。
- 约束：M32–M37 域映射保留；V12 仅在 P4 可用；`M33` 为 `soloOnly`；M16–M18 / M33 的 `conflictTags: ['group_crowd']` 禁抽 V10；纯独处由 `resolveDomainContext().isPureSolo` 驱动，同时约束题材与镜头；群体向题材 / 镜头由 `conflictTags` / `contextReq` 控制。
- 数据构建连续两次 SHA-256 一致；`node scripts/build-daily-readable.mjs --check` 通过；日常三份 JSON 未变。

### 8.2 引擎与生命周期
- `src/engines/arc/arcWeave.js`：手牌抽取（主材 / 副材 / 镜头 / 暗牌）、相位周期（P1–P4）、反饥饿、V12 相位限制、V10 冲突限抽、14 维周期与近 3 轮屏蔽、`hydrateArcState`、`buildArcTurnDecision`（含 `isPureSolo`）、手牌操作（锁牌 / 换一招 / 加戏 / 收起本轮 / 暗牌）、`isArcAdvanceRemindDue` / `snoozeArcAdvanceReminder` / `setArcRemindInterval` / `nextRemindTurnForNewBeat`（推进提醒纯函数）、`summarizeArcHand`。
- 七子态：`plant 切入` → `play_rest 呼吸` / `play_weave 织招` → `pivot 落子` → `finale_plant 尾声` → `finale_afterglow 余韵` / `finale_afterglow_card 余韵牌`。暗牌埋线 / 翻盘按生命周期与节点触发。
- `src/engines/arc/arcPlanner.js`：`validateArcSetup` / `startArc` / `buildSetupFromBlueprint`。起幕三缺一（主线 / 题材 / 骨架）拒绝；主核 1–2 个；沙盒 2–8 节；旧档同步迁移；`lastArcSetup` 不保存主轴文本；写入 `paceMode` 与 `remindInterval` / `nextRemindTurn`。
- `src/engines/arc/arcStateMachine.js`：`mutateArc`、`setArcPaused`、`cancelActiveArc`、`removeArcTwist`、`planArcSwipe`（纯函数）、`commitArcTurn`（只从快照前进一次、消费手牌、推进 / 暗牌 / 伏笔）、`concludeArc` / `undoConcludeArc` / `dismissConcludedArc`、`nextActNumber`。快照含 `preNextRemindTurn`；pivot 自动进节与跳节重置提醒阈值；Swipe 同节保留玩家刚点的更大延后、跨节恢复提交前快照；补演后下一次提醒落在再演一轮。
- `src/engines/arc/arcOrchestration.js`：三档阀位（`escort 1/7` 仅减法；`blend 3/7` 反差 + 伏笔 + 减法；`open 7/7`）；`smart` 映射为 `plant/pivot/finale_plant → escort`、`play_weave/finale_afterglow_card → blend`、`play_rest/finale_afterglow → open`；事件骰四态 `both / arc / daily / ambient`。
- `src/core/arcMigration.js`：旧 `nodes` 流程 → v2 `beats` 的纯函数迁移；`schema.js` 的 `normalizeActiveArc` 同时负责 v2 归一、旧档迁移与 pendingHand 校验；旧 `arcDailyMode='arc_only'` → `dailyEnabled=false`，旧 `arcYieldDaily=false` → `arcDailyValveMode='unrestricted'`。
- `src/lifecycle.js`：`hydrateArc` / 读档、切聊补全派生域与缺失手牌；`stageNextCue` 纯本地；prepare 只读、commit 原子推进；生成期禁止手牌改写的 UI 锁；Swipe 只回滚本层快照并校验目标楼层。
- 已删除旧 AI 故事链文件：`arcPrompts.js`、`arcParser.js`、`arcRhythm.js`、`storyArcContext.js`；`storyArcEngine.js` 仅重导出框架四模块。

### 8.3 决策大脑与统一总令
- `src/engines/pipeline/directorBrain.js`：**3-in-1（Zone A 日常竞标 / Zone B 上一楼病症诊断 / Zone C 到期伏笔分支）**；按阀位放行 A 轨（护航态只做分域减法 B）；B 限 8–10 题；严格 1 次 `askDecisionQuestions`、题数 ≤ `min(60, provider.maxQuestionsPerBatch)`，绝不批量；**无 Zone D 故事链裁判**；失败 / 缺 Key / 冷却自动降级本地。
- `src/promptComposer.js`：五段式 `玩家行动裁决 → 宏观主线节奏 / 底色 → 日常段 → 事件走势判定 → 导演守则`；空轨省略；纪律句只出现一次；球压文字 ≤ 25 字；`[发送时动态抽选]` 占位；`兼容抢话预设` 时无防抢话措辞；总令里始终有「严禁提及本指令 / 严禁正文出现点数或骰子字眼」。
- `src/core/reportBudget.js`：`enforceReportByteBudget` 默认 3900B，最终 `lastTurnReport` 严格 < 4096B；极端全载时优先保住 `turnIndex`、骰面摘要与核心字段。报告不再有 `rawCue`；UI 兼容旧报告 `rawCue` / `deliveryCheck.appendedTail`。
- 报告：`lastTurnReport` 新增 `composedPrompt`、`segmentsMeta`、`valveMode`、`eventDieTarget`、`storyHandSummary`、`dailySummary`、`injectSlot`、`decisionXray` 等；旧展示字段保留兼容。`lastTurnLock` 只存紧凑决策（无 `arcSwipePlan`、无整手牌）。

### 8.4 新版 UI
- **新增** `src/ui/handPopover.js`：顶栏手牌小气泡打开的手牌浮层（迷雾遮罩 / 偷看 / 盲换、锁牌、换一招、加戏、收起本轮、暗牌窥视与收起）；底部极轻快捷换节条「阶段控制：⚡ 下轮收口 / ⏭️ 直接进下节」（已挂起显示「⚡ 取消收口」；末节为「尾声控制：🏁 正式落幕」），inFlight 时与原有改动按钮一并锁定。`getInFlight` 时锁改动类按钮，查看与关闭可用。
- **新增** `src/ui/nudgePopover.js`：每 X 轮推进提醒气泡。fixed + 仅动态 `top/left/width/max-height`（无 `bottom:0`/`inset:0`）；胶囊贴视口底部时翻至胶囊上方避免遮挡；`resize` / `visualViewport.resize|scroll` / `scroll` 实时重算；`touch-action: pan-y`；`.fd-nudge-dot` 到点微点零横向占位；动作 `⚡ 下轮收口` / `⏭️ 直接进下节` / `⏳ X 轮后再说` / 末节 `🏁 正式落幕`；`面板 ↗`、`✕`、外部点击与 Esc 收起；打开前必先关闭手牌浮层，生成开始只收起不改提醒状态，Commit 后到点再次自动弹出。
- **新增** `src/ui/promptInspectorModal.js` + `promptPreview.js`：「上轮实际发送 / 下轮实时预览」双 Tab；五段色条、四轨徽章、可折叠 X-Ray、一键复制；预览零写入零随机零网络，未确定轨道用占位符。轨道未定（含日常未决）时事件骰目标也按动态占位。
- **微面板**：起幕必填闸门（主线 / 37 题材多选与 1–2 主核 / 10 骨架、沙盒 2–8 节、28 蓝图预填、24 主轴参考）；运行态手牌条、三档阀位胶囊、七子态、`下轮收口进下节`、`直接进下节`、提前收尾、暂停 / 结束；末节 `正式落幕` / `摸一张余韵牌`；结案卡 `补演 1 轮尾声` / `结束归常` / `带着前情开下一幕`。
- **剧本大纲** `arcReviewModal.js`：纯机械编辑（主线 / 题材增删与主核 / 每节临时焦点 / 暗牌窥视移除），运行中可切出牌节奏与每 X 轮推进提醒（即时落盘并刷新手牌/顶栏）；零 AI 生成 / 零网络；生成期编辑锁。
- **工作台** `workbenchModal.js`：四中心（导演规则 / 模型通道 / 创意工坊 / 调试与备份）；故事链偏好（smart/unrestricted、跟随本层重试、大白话默认出牌节奏、默认每 X 轮提醒、迷雾）；运行模式「纯本地 / 决策智选」；**保留模型通道的 API 字段、Key、URL、Model、拉取模型与测试连通**，编剧接口标注不再驱动故事链。
- **状态胶囊 / 胶囊内核**：新增手牌小气泡挂载；`index.js` 接入手牌/提醒浮层、切聊/删楼/停止清理、生成期禁用；读档与切聊自动 `hydrateArc`。故事链胶囊外层包 `.fd-mes-arc-wrap`（微点绝对定位零占位、不新增按钮），点击胶囊按 `isArcAdvanceRemindDue(arc)` 捕获优先唤出提醒，否则仍打开微面板；到点微点由 `applyLatestChrome` 同步。
- **入口接线**：`index.js` 监听 `GENERATION_STARTED` 收起提醒（不动轮数），`MESSAGE_RECEIVED` 真正 Commit 后刷新再 `notifyTurnCommitted` 自动重开，启动/切聊/APP_READY 到点用 `notifyReady`；`handPopover` 与 `nudgePopover` 打开入口双向互斥。
- **样式** `style.css`：手牌 / 检视器 / 起幕选择器 / 运行态 / 结案卡 / 推进提醒微点与气泡 / 手牌快捷条；fixed 浮层只写 top/left（无 `bottom`/`inset`）；375px 紧凑；滚动 `pan-y`；`prefers-reduced-motion`；无固定底栏。

### 8.5 验证结果
- `node --test scripts/test-*.mjs` → **216 / 216** 通过（20 个测试文件）。
  - 新增：`test-advance-reminder.mjs`（9）；此前新增：`test-story-lexicon-v2.mjs`（13）、`test-weave-engine.mjs`（14）、`test-weave-orchestration.mjs`（9）、`test-pipeline-v2.mjs`（4）。
  - 重写：`test-phase3-ux.mjs`（旧 79 条 → 16 条 UI v2 回归，本轮新增节奏草稿/提醒浮层/互斥/手牌快捷换节 4 条）；更新：`test-director-brain.mjs` 等日常/骰子/核心用例以匹配 v2 总令与三区大脑。
  - 删除：`test-arc-mechanical.mjs`、`test-arc-orchestration.mjs`、`test-arc-daily-armed.mjs`、`test-phase2-engines.mjs`（旧 v7 / 旧导入，由新测试取代）。
- `node scripts/check-imports.mjs` → **49 模块 OK**。
- 词库连续两次重建 SHA-256 一致；`node scripts/build-daily-readable.mjs --check` → OK；`git diff --check` 干净。
- 真实无头 Chrome（CDP + 临时假 ST 上下文，非单测 fake DOM）全部通过、桌面 / 移动端全程零浏览器异常：
  - 既有覆盖：深色启动与顶栏、微面板几何、起幕（28 蓝图 / 10 骨架 / 沙盒）、手牌浮层（迷雾 / 偷看 / 锁牌 / 换一招）、inFlight 全锁、大纲、本地生成闭环（拦截 → commit）、注入检视器双 Tab、工作台模型通道字段、Theme 切换、末节结案/补演/下一幕。
  - **本轮新增 E2E**：375×667 起幕表单点 compact 后说明/高亮不回退，题材/骨架/蓝图预填后仍保留，宽阔/窄屏按钮 162px + 162px 不溢出；真实生成提交第 1 轮不提醒、第 2 轮到点自动弹气泡（1280×800），动态 geometry、无 bottom/inset/right、胶囊下方、微点零横向占位；375×667 与 375×812 气泡在视口内且 `controls` 无横向溢出；外部点击仅关气泡且微点保留；第 3 轮真实 Commit 自动重弹并显示「已聊 3 轮」；到点点击故事链胶囊优先开提醒而非微面板；`GENERATION_STARTED`/`GENERATION_STOPPED` 中断不增轮数、微点保留；`snooze` 到 next=5 且微点熄灭；手牌打开 ↔ 提醒打开严格互斥；375×667 手牌底部快捷条无横向溢出；手牌「下轮收口」挂起/取消与「直接进下节」真实换节（stage=1、turns=0、next=2、快照清空）；375×667 大纲节奏卡可来回切换 compact/natural 且无横向溢出。
  - E2E 报告 974B（严格 <4096B），无页面异常；临时 harness `.tmp/e2e` 与截图已按清理规则删除。

### 8.6 已知边界与注意事项
- 本轮未在真实 SillyTavern 宿主进程中跑全链路；E2E 使用真实 Chrome 与真实模块/CSS，但宿主上下文是自建假 `SillyTavern.getContext()`。真实酒馆的 DOM 结构差异、扩展加载顺序与移动端软键盘需用户拷贝后确认。
- 实时模型渠道只做了配置/连通性测试入口保留与本地 mock 测试，未使用真实 Key 对全部 10 家渠道发请求（避免产生费用/泄露 Key）。
- 极端全载下 `enforceReportByteBudget` 可能触发兜底裁剪（`segmentsMeta` 清空 / `__composedPromptTrimmed`），但实际注入总令不截断；检视器会用标题重新切分上轮文本。
- 生成中 `暂停 / 结束本幕` 保留为中止类操作；手牌变更、跳节、提前收尾、收口、落幕与大纲编辑均被禁用。若暂停或结束本幕，落地时事务不会推进故事链（保持与提示词一致的保守行为）。

### 8.7 2026-12-16 v1.3.1：紧凑出牌节奏修复 + 每 X 轮推进提醒 + 手牌快捷换节
- **旧「紧凑推演」点击无效根因**：`microPanel.js` 起幕模板渲染了 `data-fd-arc-pace` 两个按钮，但事件委托没有任何匹配分支；`launcherPaceMode` 仅在预填/重置时写入，所以点击既不更新草稿也不触发重绘。现已补 `[data-fd-arc-pace]` 点击委托：即时写入 `launcherPaceMode`、清空错误并重绘；同时把选项文案统一为 `隔轮出牌（日常更活跃）` / `⚡ 每轮出牌（剧情更紧凑）`，补充动态白话说明。题材、骨架、蓝图预填与「沿用上次 / 带着前情开下一幕」均保留玩家所选节奏与提醒草稿。
- **推进提醒数据模型**：全局 `arcDefaultRemindInterval`（默认 3，0 关闭，1–20；超出夹到 20）；`activeArc.remindInterval` / `nextRemindTurn`、`lastArcSetup.remindInterval`、`lastFloorSnapshot.preNextRemindTurn` 均走 `src/core/schema.js` 归一化。老存档与旧进行中存档迁移时 `remindInterval=3` 且 `nextRemindTurn = 当前节已演轮数 + 3`，保证不瞬间误弹。
- **到点规则**：`isArcAdvanceRemindDue(arc) = !paused && remindInterval > 0 && !pivotArmed && nextRemindTurn != null && turnsInBeat >= nextRemindTurn`。`snoozeArcAdvanceReminder` 从当前轮数顺延 X 轮；运行中 `setArcRemindInterval` 按关闭/已触发/未触发/已超阈值分情况算出下一次；挂起落子/取消、跳节、直达尾声、末节补演均正确处理阈值。
- **Swipe 与中断**：`buildSnapshot` 记录提交前 `preNextRemindTurn`；`rollbackActiveArc` 在同节保留玩家刚点过的更大延后值，跨节恢复提交前快照；pivot 自动进节由 `applyAdvance` 重置为新的 `nextRemindTurn = interval`；`GENERATION_STOPPED` / prepare 不推进轮数也不改提醒阈值（E2E 已实测）。
- **自动浮现与重弹**：`MESSAGE_RECEIVED` 真正 Commit 成功后 `refreshUI()` 再 `nudgePopover.notifyTurnCommitted()`；`GENERATION_STARTED` 只调用 `notifyGenerationStarted()` 收起（并保留微点），不改 arc；启动 / 切聊 / APP_READY 到点用 `notifyReady`。无视提醒直接发下一句时，生成期不挡屏，落地后按新轮数继续弹出。
- **入口与视觉**：顶栏故事链胶囊外新增 `.fd-mes-arc-wrap` 与 `<span class="fd-nudge-dot">` 微点（0 横向占位、非按钮、不扩 `.fd-mes-controls`）；到点时点胶囊捕获阶段优先开提醒，否则维持原微面板入口。`.fd-nudge-popover` 为 fixed 浮层，只写动态 top/left/width/maxHeight，无 bottom/inset/right，375px 两档高度与 1280px 均实测在视口内；手牌浮层与提醒浮层双向互斥。
- **运行中入口**：剧本大纲顶部新增「出牌节奏与推进提醒」卡（出牌节奏、快捷 X=关/2/3/4/5 与 0–20 数字输入；生成期禁用）；工作台故事链偏好新增「每 X 轮提醒进入下一阶段」默认值；手牌浮层底部新增「阶段控制：⚡ 下轮收口 · ⏭️ 直接进下节」（已挂起显示「⚡ 取消收口」；末节「尾声控制：🏁 正式落幕」），原有手牌动作不变。
- **明确未改**：工作台模型通道 API/Key/URL/Model/拉取/测试、Zone A/B/C 决策模型、故事链 v6.0/词库数据与 v2 机械规则、日常三档阀、双轨骰、单层快照机制、总体注入检视器、`manifest.json` 品牌 / `homePage` / `auto_update` 均未改；仅按发布要求将版本号由 1.3.0 升为 **1.3.1**。
- **验证**：`node --test scripts/test-*.mjs` 216/216（20 文件）；`node scripts/check-imports.mjs` 49 模块 OK；无头 Chrome E2E 通过（375×667 / 375×812 / 1280×800，报告 974B <4096B）；`git diff --check` 干净；版本四处（manifest / README / i18n 抽屉副标题 / 工作台 `EXTENSION_VERSION`）对齐 `1.3.1`。
- **发布**：功能改动与 1.3.1 版本更新合并为一个发布提交，commit message 保持 `fix(story-arc): fix compact pace toggle, clarify pace copy, and add configurable X-turn advance reminder popover`；以 `--force-with-lease` 推送 `origin/main`（移除原误推 `83638e1` 历史），并创建/推送附注标签 `v1.3.1`；`v1.3.0` 标签仍指向 `57b6c13`。

## 9. 2026-12-20 v1.3.2 专项：开关清零 + 防急推/暗线潜行/伏笔备忘 + 桌面显示与主题适配

> 版本说明：本节 **v1.3.2** 已作为正式发布版本完成发布——`manifest.json` `version` 从 `1.3.1` 升级为 `1.3.2`（`homePage` / `auto_update` / 品牌与 storage keys 未改），`README.md` 标题版本同步 `1.3.2`，功能提交与升版提交已推送 `origin/main` 并创建附注标签 `v1.3.2`；上一发布 `v1.3.1` 与 `v1.3.0` 标签保持不动。

### 9.1 P0：开关关闭清零根治（Clear-First）
- **唯一 Prompt Key**：全仓仍只使用 `src/constants.js` 的 `PROMPT_TAG = fate_director_live_cue`；所有清槽只清本插件槽位，不碰其他扩展。
- **事务第一行清槽**：`turnTransaction.js` 导出 `clearAllExtensionPrompts(host)`，并在 `prepare()` 第一行调用；`inert` 分支只记录空报告，不消费锁/骰/挂起日常。
- **拦截器关口前移**：`index.js` 全局拦截器在 `await ensureRuntimeData()` **之前**先调用 `lifecycle.clearAllExtensionPrompts()`；`handleGenerateInterceptor` 也再次保守清槽。
- **事件清理**：`CHAT_CHANGED` / 新增 `CHAT_CREATED`、`GENERATION_ENDED`、`GENERATION_STOPPED` 经生命周期清槽；`GENERATION_STOPPED` 维持中止在途事务语义，`GENERATION_STARTED` **只收起提醒浮层**，不中止已 attach 的在途事务、不改弧状态，且 `PENDING_CLEAR_REASONS` 不含 `generation_started`。
- **UI 开关入口**：微面板起幕/运行态总开关不再改写 `cs.dailyEnabled`/`arc.paused`，只更新 `gs.enabled` 并清槽；抽屉总开关改走 `lifecycle.clearAllExtensionPrompts()`；工作台/大纲等模块开关、暂停、骰子开关、切聊入口均清槽；故事链关闭/暂停时，原本给日常的纯减法也在 `composeDirectorPrompt` / 预览侧被屏蔽。
- **闸门与零泄漏**：`resolvePromptGates` 解析总开关、日常（至少一轨开启）、故事链（需活动弧且未暂停）、行动骰、事件骰；总开关或全部模块关闭时跳过取数/词库/决策 HTTP，不读快照、不消费挂起；任一模块关闭时对应段不注入；全部关闭时 `fullText === ''`、`segments === []`，不输出空壳标题，预览/检视器显示禁用文案「当前插件总开关或所有功能模块均已关闭，下一轮不会注入任何提示词」。`handleChatCompletionPromptReady` 会按当前闸门复核已 attach 的提示词，失配则清槽并 `abort('disabled')`。
- **检视器预览复制修复**：`promptInspectorModal.js` 复制按钮改为基于 `segments.text || view.fullText || view.text` 判定可用性，预览 Tab 也能一键复制完整总令；同时保留总体注入检视器既有结构。
- **测试更新**：旧 `test-weave-orchestration` 中断言呼吸轮包含 `<arcGravity>` 的用例已按 P1 新规则改为验证呼吸轮不泄露 `<arcGravity>`；新增 `test-v132-regression.mjs` 覆盖 P0-1..P0-7。

### 9.2 P1/P2：防急推、暗线潜行与伏笔备忘
- **五段总令**（`promptComposer.js`）：P1/P2 注入「长线远景（非本轮任务）」「逻辑优先铁律」与阶段边界天花板（`ONION_LINES` 阶段锁），移除「禁另起无关事件」等催命措辞；`play_rest` 呼吸轮只输出「暗流静默」段，不泄露 `<arcGravity>` 原文；P3/P4 自然解除长线/潜行约束。
- **暗线潜行**：`activeArc.undercurrentMode` 纳入 schema/迁移/快照；P1/P2 注入暗线潜行约束，P3/P4 自动解除。起幕表单与大纲顶部均有「🌊 暗线潜行」开关与说明。
- **伏笔备忘**：`activeArc.foreshadowNotes` 最多 3 条、单条 30 字（`normalizeForeshadowNotes`、`appendForeshadowNote`、`removeForeshadowNote`、`setForeshadowNoteResolved`）；未回收条目 P1/P2 注入「暗线存根（保一致 · 暂勿点破）」，P3/P4 自动转为「待回收伏笔（顺势收网）」；`resolved: true` 后不再注入；本层 Swipe 回滚保留玩家新增备忘与 `beatFocusNote`（`preBeatFocusNote` / `preNextRemindTurn` 入快照，但回滚不覆盖玩家编辑）。
- **UI 入口**：`arcReviewModal.js` 顶部新增「🌊 暗线与伏笔备忘（N/3）」区块（新增、勾选已回收灰显、删除、不超过 3 条、单条 30 字上限与说明），每节输入框标为「本节阶段目标（选填 · 防 AI 跳步抢跑）」并带示例 placeholder；`microPanel` 起幕新增暗线潜行勾选和一行轻说明；`handPopover` 在存在未回收备忘时显示「🌊 暗线备忘（N条）」，可展开新增 25 字内备忘（共享 3 条上限）。`beatFocusNote` 仍受单条长度归一化约束。
- **未改动**：日常 v6.0 词库、故事链数据/机械织布规则、Zone A/B/C 决策模型与三档阀、双轨骰与单层快照机制保持不变；仅新增/扩展上文说明的字段与输出约束。

### 9.3 P3：桌面端显示升级与主题适配
- **设置字段**（`schema.js` + 工作台）：`floorCapsulePosition`（`name_row` / `below_text`，默认保持 `name_row`）、`floatingBarMode`（`floating` / `docked_input`，默认 `floating`）、`floatingBarPos`（`null | { xRatio, yRatio }`，归一化 0–1）；工作台「显示与界面」提供「楼层胶囊位置」「悬浮条显示方式」「重置悬浮条位置」，即时保存生效。
- **桌面自适应**（仅 `@media (min-width: 769px)`）：统一 `--fd-fs-*` 语义字号，`--fd-fs-base: clamp(13px, 0.9vw, 15.5px)`；微面板 `clamp(420px, 40vw, 640px)`，工作台 `clamp(680px, 72vw, 1120px)`，检视器 `clamp(520px, 54vw, 820px)`；`<=768px` 保留紧凑尺寸与滚动体验。
- **主题联动**：面板/浮层边框、投影、毛玻璃背景、状态胶囊文字与状态点接入 `--SmartTheme*` 变量并提供静态回退，使用 `@supports color-mix` 渐进增强；骰子条/状态胶囊不再硬编码深色实底。
- **胶囊位置与防重复**：`statusBadge.js` 按 `floorCapsulePosition` 挂载到原名字行或 `.mes_text` 之后的 `.fd-mes-controls--below`；切换/流式重绘前清理该 `.mes` 内旧 `.fd-mes-controls`，保留最新楼层单条，`below_text` 下类切换与去重均在挂载时完成。
- **浮层智能翻转**：手牌与推进提醒浮层共用 `src/ui/popoverGeometry.js`：基于 `visualViewport.height` 与实测高度，上方/下方空间比较决定位置，只输出动态 `top` / `left` / 宽度 / `max-height`，不写 `bottom: 0` / `inset: 0`；贴底锚点自动上翻、左右钳制在视口内。
- **悬浮条停靠/位置记忆**：`floatingDock.js` 在 `docked_input` 下把迷你条全宽停靠在 `#form_sheld` 顶部（缺失时优雅回退自由悬浮）；自由悬浮拖拽在 `pointerup/mouseup/touchend` 将归一化比例写入 `gs.floatingBarPos`，初始化与 resize 防抖后按视口边界钳制还原。
- **移动端修复**：375×667 视口下 L1 微面板贴近底部时，收紧 `.fd-l1-panel > .fd-l1-top` / `.fd-l1-body` / `.fd-l1-bottom` 的弹性与各自滚动约束，保证底部操作区可完整滚到。

### 9.4 验证与已知边界
- **单测**：`node --test scripts/test-*.mjs` → **235 / 235 全部通过（21 个测试文件）**；新增 `scripts/test-v132-regression.mjs` 19 条，覆盖 P0 清零/闸门、P1 长线/潜行/伏笔与 Swipe 保留、P3 位置/翻转/报告 <4096B、M1/M2 迁移与提醒间隔。`node scripts/check-imports.mjs` → **50 模块 OK**；`git diff --check` 干净。
- **无头 Chrome E2E**：1920×1080、1280×800（暗/浅双主题）、375×667 共 **88 / 88 条断言通过**，无浏览器异常；覆盖桌面面板宽度/字号、主题变量、below_text 去重、贴底翻转与无 bottom/inset、拖拽位置记忆与 docked_input、开关清零/预览禁用文案、3 条伏笔备忘新增/回收/预览同步等。E2E 发现并修复两个真实缺陷：预览复制按钮误禁用；375×667 微面板底部操作区被裁切。
- **已知边界**：自由悬浮窗形态沿用既有入口（手牌小气泡与提醒仍挂楼层胶囊，悬浮条本身不新增微点/手牌气泡），本轮显示升级的楼层胶囊/提醒/手牌验证在楼层顶栏形态下完成；真实 SillyTavern 宿主的 DOM 差异与移动端软键盘仍需用户覆盖复制后实机确认。
- **发布**：功能提交 `9d8ef69`（`fix(core,story-arc,ui): clear prompts when switches off, add anti-rush stage ceiling and foreshadow notes, and upgrade desktop/theme UI`）与版本升版提交一并推送 `origin/main`，并创建/推送附注标签 `v1.3.2`；版本四处（manifest / README / i18n 抽屉副标题 / 工作台 `EXTENSION_VERSION`）对齐 `1.3.2`，`v1.3.1` / `v1.3.0` 标签保持不动。临时 E2E 目录 `.tmp/e2e` 与测试日志已在提交前清理。

## 10. 2026-12-20/21 v1.4.0 创意工坊全面重构：Overlay 词库注册表 + 全板块开放 + `FateWeavePack v1`

> 版本说明：本节是 **v1.4.0** 功能内容。本轮提交为 `feat(workshop): ...`，**未修改 `manifest.json` 版本**（当前仍为 `1.3.2`，`README.md` 标题也仍指向当前发布版）；正式发布时再按惯例单独做版本升版提交。`homePage` / `auto_update` / 品牌与 storage keys 均未改。

### 10.1 底层：Overlay 合并注册表与旧档无损迁移
- **新增 `src/core/lexiconRegistry.js`**：官方词库只读、绝不复制进设置；合并所有 `enabled !== false` 的扩展包 + `officialOverrides` + `disabledIds`，条目附 `_source: 'official' | 'override' | 'custom'`、`_packId`、`_disabled`。导出 `getMergedDailyLexicon` / `getActiveDailyLexicon` / `getMergedStoryLexicon` / `getActiveStoryLexicon` / `invalidateLexiconCache` / `inspectItemTriggerStatus`；运行引擎消费 `activeOnly` 视图（自动过滤屏蔽项），任意增删改/开关包后清缓存即可 0 刷新热更新。
- **新增 `src/core/workshopModel.js`**：`FateWeavePack v1`（`schema: 'fate_weave_pack_v1'`）全字段规范化（`normalizeDailyPackSection` / `normalizeStoryPackSection` / `normalizeFateWeavePack`）、内置不可卸载的 `local_user_pack`（我的本地创作）、`createDefaultWorkshop` / `normalizeWorkshop` / `migrateLegacyWorkshop`。旧版 `globalSettings` 里的自定义日常卡与屏蔽列表在首次加载时无损迁入本地包与 `disabledIds`，一条不丢；之后只存增量、改写与屏蔽 ID。
- **`src/core/schema.js`**：新增 `workshop`（packs / officialOverrides / disabledIds）及包内条目归一化入口；官方 `data/*.json` 保持零突变。

### 10.2 全引擎接入与自定义「一等公民」
- `singleTurnEngine.js`、`decisionPipeline.js`、`engines/arc/arcPlanner.js`、`promptComposer.js`、`dailyDiversification.js`、`dataLoader.js` 全部改为从合并视图取数；自定义日常大类正确接入 `resolveActiveDomains` 域绑定与 60 题决策配额（单轮仍严格 1 次 HTTP、`noul.length <= 60`），自定义故事链题材 / 骨架 / 蓝图 / 暗牌 / 尾声 / 主轴参考完整进入织布引擎。
- **失效 ID 优雅降级**：停用/卸载包或删除自定义大类后，进行中的 `activeArc`、挂起 `armedDailyCue` 或预设引用到失效 ID 时，各引擎跳过而不是报错。
- **新增 `src/core/trialEngine.js`**：日常六板块与故事链 8 类资产的「🧪 试演」纯函数（`runDailyTrial` / `runStoryTrial` / `runWorkshopTrial`），生成挂起日常 cue 或故事链试演手牌；总开关关闭时即便有试演卡也严格 0 注入。

### 10.3 共享校验器与 `FateWeavePack v1` AI 扩充流水线
- **`src/core/workshopValidator.js`**：`validatePack(packJson, mergedLexicon)` 做结构与跨表静态质检（槽位 `{{slot:表名}}` 断链、熔炉左右/同栏撞词、故事链相位与强度、骨架节数与 `onionLockMode`、蓝图引用、双阶段暗牌 `seedCue`/`revealCue`），并统计包体体积、同 `packId` 升级与 ID 冲突；`lintCardDraft(kind, draft, mergedLexicon)` 做非阻断「温柔体检」（影评空话、>55 字、减法层字数限制/代写玩家、槽位断链、熔炉撞词）；`buildPackExport` 导出可回读的合法包。
- **`src/ui/workshopPrompt.js`**：根据当前真实词库生成「🤖 一键复制给 AI 的制卡规格提示词」（自动注入真实 `domains`、全部槽位词表名、官方 ID 与规范）；`extractPackJson` 从 AI 回复里提取包 JSON。

### 10.4 创意工坊 UI（`src/ui/workshopView.js` + `workshopEditorModal.js`）
- 工作台「🎨 创意工坊」三大主轨：日常工坊（6 大板块 + 16 维向量）、故事链工坊（题材 / 镜头 / 骨架 / 蓝图 / 暗牌 / 尾声）、扩展包 & AI 制卡。双栏布局：左侧总览与分类，右侧按当前板块懒渲染；单类超过 `PAGE_SIZE = 24` 条分页/展开，绝不一次性渲染全库。
- 全板块统一操作：查看、筛选（全部 / 只看自建 / 已改写 / 已屏蔽）、屏蔽/恢复、改写（`↩️ 恢复官方原版`）、新建、复制到自建、更多菜单。单卡触发状态灯（🟢 可触发 / ⚪ 未激活 + 原因）由 `inspectItemTriggerStatus` 计算。
- 编辑器（`workshopEditorModal.js`）：一句话机制速览卡、左写右看真实总令实时模拟预览（`🎲 随机联调一次`）、温柔体检、槽位词表芯片在光标处插入 `{{slot:...}}`、熔炉 4×4 分组左右撞词标红、故事链 P1–P4 完备度与骨架积木、`🧪 一键挂起试演`。
- 扩展包中心：AI 提示词复制、JSON 粘贴/`.json` 文件导入预检、单包总开关、同 `packId` 无损升级、导出分享、干净卸载；工坊改动即时保存并触发全局刷新。
- 微面板日常 Tab 出现第 5 组「✨ 自定义扩展」（新建大类后关闭再打开微面板即出现，无需刷新页面），可与四个官方域分组一样切权重/全开全关；故事链开局多选题材弹层立刻出现自建题材。

### 10.5 验证与已知边界
- **单测**：`node --test scripts/test-*.mjs` → **307 / 307 全部通过（24 个测试文件）**；新增 `scripts/test-workshop-core.mjs`、`test-workshop-validator.mjs`、`test-workshop-ui.mjs`（UI 文件 24 条，含导入粘贴与题材预览两条 E2E 回归）。`node scripts/check-imports.mjs` → **57 个运行时模块 OK**；`node scripts/build-lexicons.mjs` 零漂移；`git diff --check` 干净。
- **无头 Chrome E2E**（1280×800、1920×1080、375×667）：三大主轨切换、日常 7 个板块 + 故事链 6 类资产列表懒渲染；新建自定义日常大类并加卡后微面板出现「✨ 自定义扩展」第 5 组且可切权重；改写官方卡后 `↩️ 恢复官方原版` 清空 override；新建自定义故事链题材（P1/P2）后开局题材选择器立刻出现；故事链题材试演生成完整只读总令；槽位芯片插入 `{{slot:...}}`；熔炉左右撞词同时触发内联警告与体检提示；AI 制卡提示词一键复制（约 1.6 万字）；1920/1280/375 三视口零横向溢出、无 `bottom: 0` / `inset: 0` 固定元素，375 端二级钻取与整页滚动可到底；深/浅主题下文本与边框跟随 `--SmartTheme*` 变量。
- **E2E 发现并修复的真实缺陷**：①「扩展包 & AI 制卡」的 JSON 粘贴框没有写回 `state.pack.import.raw`，导致「🔍 预检」永远提示「请先粘贴 JSON」、导入确认永远不可用；②故事链题材编辑器的实时总令预览不随输入刷新（日常卡编辑器正常）。
- **已知边界**：E2E 用伪造 SillyTavern 上下文 + 无头 Chrome，真实宿主 DOM、移动端软键盘与不同用户主题仍需实机覆盖确认；题材试演是只读预览（不挂起手牌），可挂起的是日常六板块与故事链手牌类试演。

## 11. 2026-12-21 v1.5.0 创意工坊 IA 重构：单行主轨 / 目录式左栏 / 全宽板块 / 权重胶囊 / 卡片降噪

> 版本说明：本节是 **v1.5.0** 功能内容，本轮提交 `refactor(workshop-ui): ...`，**未修改 `manifest.json` 版本**（正式发布时再单独升版），也未 push。

### 11.1 顶部层级：L1 单行 + L2 唯一入口 + 折叠速览
- `.fd-ws-head` 压成单行（桌面与 375 端均 ≤44px）：`🎨 创意工坊` + 右侧分段标签 `日常工坊｜故事链工坊｜扩展包 & AI 制卡`；删除 `gs.workshop` 开发者说明与「只存增量」副标题。
- `.fd-ws-capsules` 是唯一板块入口；左栏不再任何板块按钮。
- 机制速览默认折叠为约 32px 的单行提示 + `展开详情与域命中 ▾`，展开后仍是 4 格详情（触发时机 / 抽选方式 / 注入去向 / 域命中统计）。

### 11.2 布局路由与左栏目录
- 新增并导出 `isTwoColumnSection(track, section)`：只有 `daily/modules`、`daily/slots`、`story/themes`、`story/dimensions` 双栏；其余 10 个板块走 `fd-ws-layout-full`，不渲染 `.fd-ws-nav`，画布铺满并自动 2–3 列。
- 左栏目录化：`全部主题卡` + `⭐ 我的自定义大类` + 4 组共 24 个官方中文大类（组名来自 `MODULE_DOMAIN_GROUPS`）；槽位模板全量入口 + 隔离词表目录（点表进入词条列表，可快捷增删改）；37 个官方题材按 A–H `familyName` 分组 + 自建题材 + 烈度点 + P1–P4 相位微标；V01–V14 镜头中文名 + 词条数 + 相位微标。
- 分组默认只展开首个或含选中项的分组，caret 依据按钮自身 `aria-expanded` 取反。
- `+ 新建主题大类` 只出现在日常·主题卡左栏，`+ 新建题材大类` 只出现在故事链·题材模块左栏；各板块右上角保留唯一的卡片/槽位等新建入口。

### 11.3 权重胶囊与行级交互
- 左栏每行权重胶囊直接操作 `chatState.blocks`（`off → x1 → x2 → x3 → off`），立即 `saveChatState` 并刷新微面板与状态灯；不是 `gs.moduleWeights`。
- 行级动作由 `<button>` 改为 `<div class="fd-ws-nav-row" role="button" tabindex="0">`，消除权重按钮嵌套按钮的非法 HTML；`onKeydown` 对非输入/按钮元素补 Enter/Space 激活。
- 修正 item 型 `navFilter` 字段应为 `id`（维度高亮与画布筛选两处）。
- 自建大类标题栏补齐就地 `✏️ 编辑 / ⬇️ 导出 / 🗑️ 删除`（二次确认）；导出使用 `stripInternalFields` 去掉 `_` 前缀视图字段，删除大类时级联清理各包内该大类的自建卡，避免孤儿卡阻断校验。

### 11.4 卡片降噪与全宽筛选
- 单卡移除 `所属大类: life_friction`、`M01`、`L1`、`ID ...` 等内部标识；仅非原生官方卡显示来源标（自建 / 已改写 / 包名），状态灯 🟢/⚪ 与紧凑操作行保留。
- 全宽板块顶部提供本地语义筛选胶囊（按真实 `domains`：全部 / 通用 / 日常 / 情感 / 社交 / 世界）；故事链题材保留相位筛选。

### 11.5 验证与已知边界
- **单测**：`node --test scripts/test-*.mjs` → **316 / 316 全部通过（24 个测试文件）**；`test-workshop-ui.mjs` 33 条（既有语义未减，新增布局路由、目录完整性、权重联动、新建预填、导航去重、按钮唯一性、卡片降噪、速览折叠、大类导出/删除级联与键盘激活）。`node scripts/check-imports.mjs` → **57 个运行时模块 OK**；`git diff --check` 干净。
- **无头 Chrome E2E**（1920×1080、1280×800 深浅主题、375×667）→ 33 项断言全过：L1 ≤44px、L2 唯一入口、速览折叠、24 大类/37 题材/14 维全目录、4 组中文分组、权重胶囊改 `chatState.blocks` 且不触发行导航、全宽板块无左栏且画布满宽、卡片无内部 ID/官方徽章、深/浅主题跟随 `--SmartTheme*`、无 `fixed + bottom:0/inset:0`、375 零横向溢出且目录→画布→返回钻取正常。
- **已知边界**：E2E 使用伪造 SillyTavern 上下文 + 无头 Chrome；真实宿主、不同用户主题与移动端软键盘仍需实机确认。分组默认收起是刻意设计（减少首屏噪音），需要看全部条目时点 caret 或 `全部主题卡`。

---

## 12. 2026-12-21 v1.5 日常第 7 板块激活 + 七板块统一命名 + 创意工坊 UX 精修

> 本节记录未发布的功能改动，本轮只 commit、不 push、不改 `manifest.json` 版本。

### 12.1 第 7 板块「叙事镜头」正式接入
- 设置：`globalSettings.dailyVectorEnabled`（默认 true）、`dailyVectorChance`（默认 50，0–100）；聊天状态 `chatState.recentDailyVectorIds`（去重、最多 4 条）。
- 抽选：仅在 open 阀位（纯日常 / 呼吸 / 尾声余韵 / 故事链暂停或关闭 / 无限制）且总开关、日常、第 7 板块三开关都开启时，按概率从合并词库的 16 维引力里抽 1 条；跳过屏蔽维度，优先避开最近 4 轮，池耗尽回退；纯单人独处时优先 `allowSolo !== false` 的维度，按 weight 加权。
- 注入：在 `【本轮日常火花】`（多层为 `【本轮日常七轨交火】`）末尾追加一行 `· 叙事镜头（<维度中文名>）：<可执行运镜引导>`（引导最多 60 字）。故事链的 14 维镜头仍是 `🎯 镜头切口：…`，检视器分别显示徽章 `叙事镜头（日常）` 与 `14维镜头（故事链）`。
- 隔离：日常 16 维与故事链 14 维各有自己的词库、冷却数组（`recentDailyVectorIds` vs `recentVectorIds`）、状态与注入溯源标，互不复用。
- 三档分流阀：escort / blend 时第 7 板块自动让路；open 时参与；玩家手动挂起试演时仍按开关与概率闸门过滤。
- 决策模型：第 7 板块不生成任何决策题，仍严格 1 次 HTTP、`noul` 题 ≤60；决策模型选出主轨后由本地 `attachDailyVector` 追加镜头，重复项不追加。
- 清零：总开关 / 日常 / 第 7 板块任一关闭时，组合层会过滤掉镜头条目；挂起试演与 Swipe 重 roll 同样受限，关闭时严格 0 注入。
- Swipe / Regenerate：重 roll 重新抽选；`GENERATION_STOPPED` 不推进、不写冷却；只有真正 commit 才把维度 ID 写入最近 4 轮。

### 12.2 七板块统一命名与双向映射
- `src/constants.js` 新增 `DAILY_SECTION_META`（7 条，含 `trackKey / sectionId / icon / name / group / groupKey / injection / switchKey`）与 `DAILY_SECTION_META_BY_TRACK`。唯一名称：主题卡、填空造句、灵感碰撞、错频反差、分支伏笔、叙事镜头、导演减法；职能组：主火花 / 加料催化 / 运镜与护栏。
- `DAILY_TRACKS` 名称同步；`DAILY_TRACKS` 顺序即规范顺序（叙事镜头在导演减法之前）。
- 创意工坊 L2 按 3/2/2 分组单行排列；每个板块顶部映射条显示 `归属：… ｜ 状态：🟢 已启用（概率）/⚪ 已关闭 ｜ 注入：【…】`，右侧行内开关（Clear-First 刷新）与默认折叠的「展开机制详解」。
- 工作台日常设置 7 行，每行含独立开关、概率和「词库」按钮直达工坊对应板块。
- 三档分流阀标签统一为 `护航 1/7`、`混音 3/7`、`全开 7/7`。

### 12.3 填空造句与编辑体验
- 填空造句改为「造句模板 / 填空词库」双页签，去掉左侧常驻 20 条词表栏；模板页全宽卡片墙，词库页左右双栏（表名目录 + 词条增删改/多行批量粘贴）。
- 模板里的 `{{slot:表名}}` 渲染为 `[表名]` 词块，点击弹出微预览（6 个随机词 + `编辑词库 ↗`，fixed 动态定位，无 `bottom:0 / inset:0`）；「试拼」用真实词库随机填词并高亮。
- 编辑弹窗：模板弹窗不再放「隔离词表管理（同页）」；控件显式绑定主题背景/文字/边框/hover；`allowSolo` 等显示为「单人独处也可用」等白话；右栏预览不再重复 `【本轮日常火花】` / `【导演守则】` 标题，模板真实随机填词并支持「换一组词」；无体检问题时只留一行绿字；支持 `Ctrl/Cmd+Enter` 保存与未保存关闭确认。
- 卡片主操作收敛为最多 3 枚；熔炉分组与词库支持批量录入（trim / 去空 / 去重 / 实时计数）；具体大类内搜索 0 结果时提供「在全部大类中搜索」入口。

### 12.4 验证
- 单测：`node --test scripts/test-*.mjs` → **331 / 331 全部通过（25 个测试文件）**；新增 `scripts/test-daily-vector.mjs`（8 条）。
- `node scripts/check-imports.mjs` → **57 个运行时模块 OK**；`git diff --check` 干净。
- 无头 Chrome E2E（1920×1080、1280×800 深浅主题、375×667）：基础链路与工坊 UX 两批断言在修复后复验通过；E2E 使用伪造 SillyTavern 上下文，真实宿主、用户主题与移动端软键盘仍需实机确认。

---

## 13. 2026-12-23 v1.4.2 移动端高频手感与控牌精修（随 v1.4.1 发布）

> 版本说明：本轮功能提交为 `fix(mobile-ux): ...`，开发期只 commit、不改 `manifest.json` 版本；现已随 v1.4.1 发布（版本升至 1.4.1 并推送）。`homePage` / `auto_update` / 品牌 / storage keys 与模型通道配置均未动。

### 13.1 日常权重：局部更新 + 权重锁
- 全局设置新增 `dailyWeightsLocked`（默认 false，仅接受布尔值，旧配置迁移不误开）。
- 日常 Tab 顶部新增双态按钮 `#fd_daily_weights_lock`：`🔓 可调权` ↔ `🔒 权重已锁`（`aria-pressed` 同步）。锁定后单格点击、长按/右键、分组全开全关、题材池调整等入口统一被拦截：弹出 1.5 秒提示「权重已锁定，点上方解锁后修改」，按钮闪动 600ms，`vibe` 面板挂 `.fd-weights-locked` 并显示 `#fd_weight_lock_note`；数据不变。
- 权重点击改为局部 DOM 更新（`patchWeightDom` + `afterWeightMutation`），不再重建整个权重点列表；局部更新前后记录并恢复列表 `scrollTop`。持久化落盘触发 `onStateChanged({ skipMicroPanel: true })`，`index.js` 的 `refreshUI` 据此跳过微面板重绘，避免整页刷新把滚动位置打回顶部。

### 13.2 挂起预览：固定控制行 + 历史撤回
- `src/lifecycle.js` 新增 10 步 `dailyPreviewHistory`（`pushDailyPreviewHistory` / `undoDailyPreview` / `getDailyPreviewHistory` / `clearDailyPreviewHistory`）。首次挂起、重抽、取消都会压栈；`↩️ 上一条` 弹栈并同步恢复 `armedDailyCue` 与预览；切聊/重置清空。
- 挂起预览卡拆成 `.fd-armed-preview-controls`（固定控制行：`🔄 重抽`、`↩️ 上一条`、中间留白、最右 `✕`）与独立可滚的 `.fd-armed-preview-body`（`.fd-armed-preview-body` 最大高度独立滚动，不推动控制行）。
- 取消预览后显示 6 秒提示条与 `↩️ 撤回`（`#fd_preview_daily_undo_inline`）；重抽后可立即用上一条回退，另有 6 秒提示中的内联撤回按钮。无历史时 `#fd_preview_daily_undo` 禁用，切聊清理计时器。

### 13.3 手牌：换招/换镜/回溯与加戏编辑
- `src/engines/arc/arcWeave.js` 新增 `rerollHandMoveOnly(activeArc, lexicon, options)` 与 `rerollHandLensOnly(activeArc, lexicon, options)`，由 `src/storyArcEngine.js` 重导出：
  - 换招：保留 `vectorCard`、`twistAction` 与 `locked`；按当前相位重新抽主/副招式，优先排除旧招式 ID，保留原 `handId` 语义并写回 `pendingHand`。
  - 换镜：保留主/副招式、暗牌与 `locked`；按当前相位合法镜头、正交避撞（避开当前招式模块）、最近镜头冷却重抽，优先排除旧镜头 ID；纯单人模式仍排除 V10 等内容型镜头。
  - 两者都不会动 `pivotArmed` / 节拍，无手牌时回退到 `rerollPendingHand`，找不到牌返回 null。
- `src/ui/handPopover.js`：
  - 顶部动作行 `.fd-hand-tools`：`🔄 换招`、`🎯 换镜`、`🎲 全换`、`↩️ 上一条`；中部将招式、镜头、暗牌与 `✏️ 加戏` 拆层展示；底部保留 `✏️ 加戏`、`🔒 锁牌`、`🃏 收起本轮改走呼吸` 与远端 `✕`，并保留既有极轻快捷换节条 `.fd-hand-quick`。
  - 10 步完整手牌快照 `handHistory`（`captureSnapshot` / `restoreSnapshot`）：换招、换镜、全换、改加戏、隐藏本轮前压栈；`hand-undo` 恢复上一份 `pendingHand`、`manualRestOverride`、`pivotArmed` 与当前节焦点（仅同 `stageIndex` 可恢复）；操作失败自动回滚压栈；`pendingHand.handId` 变化、隐藏后重现或切聊时清空历史。
  - 隐藏本轮（`rest`）不再直接关闭：设置 `manualRestOverride='force_rest'`、清 `pendingHand`、置 `handHidden`，渲染「🙈 本轮已隐藏」与一键「↩️ 撤回隐藏」；可在隐藏态回退到上一份手牌。关闭浮层、暂停或切聊会复位隐藏态。
  - 加戏编辑区移入浮层主体：顶部显示当前手牌摘要（招式 + 镜头），中间是 `rows="2"` 的 `textarea#fd_hand_focus_input`（≤120 字），底部是 `保存加戏` 按钮；聚焦与输入期间原有快捷键保留（Enter 保存、Esc 取消）。
  - 生成期 `getInFlight()` 仍只放行查看/关闭类动作，换招、换镜、全换、加戏、锁牌、换节与隐藏等会改牌的动作全部禁用。

### 13.4 移动端键盘避让与主题对比度精修
- `handPopover` 用命名监听器绑定 `window.visualViewport` 的 `resize`/`scroll`，关闭时 `removeEventListener` 解绑；定位时把可视视口高度与偏移写入 `--fw-vv-height` / `--fw-vv-top`，移动端编辑加戏时给根节点加 `.fd-hand-keyboard-open`，CSS 用 `top: calc(var(--fw-vv-top, 0px) + 8px); max-height: calc(var(--fw-vv-height, 100dvh) - 16px)` 让弹窗留在键盘上方（不写 `bottom` / `inset`）。聚焦后 `revealFocusInput` 将编辑区滚到顶部，保证输入框和保存按钮都在可见区域。
- `style.css` 末尾新增 v1.4.2 覆盖块：
  - 权重锁按钮/提示/锁定态光标、挂起预览控制行与独立滚动正文、手牌顶部工具、加戏编辑区/摘要、隐藏态撤回、快捷换节条；
  - 故事大纲与起幕/微面板题材的 ★/✦/×/✓ 圆钮（`.fd-review-star`、`.fd-review-theme-remove`、`.fd-arc-theme-star`、`.fd-arc-theme-remove`、`.fd-arc-theme-card-mark`）统一主题变量底/字/边，不再回退到浏览器默认灰白按钮；移动端最小 30px、桌面 28px；手牌关闭圆钮 `.fd-hand-head-actions .fd-icon-btn` 同为 28×28（移动端 30×30）。
  - 故事大纲复选框 `.fd-review-check input`、`.fd-review-memo-check input` 使用 `accent-color` 与主题一致；微面板/预览/手牌操作按钮在移动端保持 ≥30px 触控高度。

### 13.5 附带修复：`lastTurnLock` 4KB 预算
- 全量回归在随机日常组合包（cards + 叙事镜头 vector）下发现 `lastTurnLock` 偶发超过 4096B（实测 4178B，原先只有 `lastTurnReport` 走预算，锁对象里的 `singleDecision.items` 同时保留 `text/cueText/lens/id/shuffleUpdate/moduleShort/trackIcon` 多份副本）。`src/engines/pipeline/turnTransaction.js` 的 `compactLockDecision` 现导出并在写入前执行 `fitLockDecisionToBudget`：
  - 锁 ≤3900B 时原样保留；超出时剥掉每个 item 的重复副本（`cueText/id/lens/shuffleUpdate/moduleShort/trackIcon`，保留 `text` 与提示词复投所需字段）并去掉顶层 `shuffleUpdate`；极端体量再逐级缩短两份仅作标记/回退的 `cueText`，最后才缩短条目正文；锁对象本身仍不携带手牌或回滚计划。
  - 新增 `scripts/test-pipeline-v2.mjs` T5 固定构造超长双条组合包，断言压缩后（含 `userHash` 包装）< 4096B 且条目正文、`cardId`、复投字段完整；`test-pipeline-v2.mjs` 连跑 20 次全绿。
- 同期修复 `scripts/test-phase3-ux.mjs`：新增 UI-V2-17..20、`test-mobile-ux-v142.mjs` 4 条、以及新增 `compactLockDecision` 回归后，测试总数由 331 增加到 **340**。

### 13.6 验证
- 单测：`node --test scripts/test-*.mjs` → **340 / 340 全部通过（26 个测试文件）**。新增：
  - `scripts/test-mobile-ux-v142.mjs`（4 条）：`V142-1` 换招 10 次保镜头/暗牌/锁牌且不立刻重复；`V142-2` 换镜 10 次保招式/暗牌/锁牌且相位合法不重复；`V142-3` 纯单人模式换镜排除 V10 且不丢节拍挂起；`V142-4` `dailyWeightsLocked` 默认 false、仅布尔值、旧配置迁移不误开。
  - `scripts/test-phase3-ux.mjs` 新增 `UI-V2-17`（权重锁：局部更新不重建列表、滚动保持、全部入口拦截与落盘）、`UI-V2-18`（预览控制行：重抽/上一条/取消撤回与 10 步封顶）、`UI-V2-19`（手牌拆抽换镜、10 步历史、焦点摘要与隐藏撤回）、`UI-V2-20`（移动端键盘视口、关闭解绑、触控尺寸与主题按钮对比度 CSS 契约）。
  - `scripts/test-pipeline-v2.mjs` 新增 `T5`（超长日常组合包落锁前自动去重，保留 Swipe 复投字段且 4KB 内）。
- `node scripts/check-imports.mjs` → **57 个运行时模块 OK**；`git diff --check` 干净。
- 真实无头 Chrome（CDP，伪造 SillyTavern 上下文）全量 E2E：**1068 passed / 0 failed**：
  - 权重场景 56 项（滚动零跳顶、局部 DOM、锁定拦截、刷新/持久化）；
  - 日常预览 76 项（控制行 0px 漂移、10 步历史、取消撤回、6 秒提示）；
  - 手牌与软键盘 288 项（4 组视口 375×667 / 375×812 / 1280×800 / 1920×1080；换招/换镜/全换/上一条、隐藏撤回、摘要 + textarea + 保存加戏、聚焦 330px 键盘视口全部可见、≤768px 与触摸触控尺寸）；
  - 主题对比度 648 项（8 组主题/布局配置：375×667 下 modern / j-modern / washi / native 浅 / native 深，1280×800 modern / native 浅，1920×1080 native 浅；故事大纲、起幕题材、日常预览、手牌四区所有目标元素 ≥4.5:1，圆钮为正圆且移动端 ≥30px、桌面 ≥28px；实测最低为 native 深色下 `★` 5.59:1）。
- **已知边界**：E2E 使用伪造 SillyTavern 上下文与无头 Chrome；真实宿主的用户自定义主题、真实 iOS/Android 软键盘与触屏手势仍需实机确认。`handHidden` 隐藏态只在浮层打开期间保留，关闭浮层/暂停/切聊即复位。

---

## 14. 2026-12-23 v1.4.3 桌面端护眼缩放与窗口自由化升级（随 v1.4.1 发布）

> 版本说明：本轮功能提交为 `feat(desktop-ux): add device-scoped font scaling, eye-care contrast uplift, and draggable resizable desktop windows with viewport clamping`，开发期只 commit、不改 `manifest.json` 版本；现已随 v1.4.1 发布（版本升至 1.4.1 并推送）。`homePage` / `auto_update` / 品牌 / storage keys 与模型通道配置、日常 7 板块、故事链 v2.0、创意工坊 Overlay、双轨骰均未改。改动文件：`index.js`、`style.css`、`src/ui/microPanel.js`、`src/ui/workbenchModal.js`、`src/ui/arcReviewModal.js`、`src/ui/promptInspectorModal.js`、`src/ui/workshopView.js`；新增 `src/ui/uiScaleManager.js`、`src/ui/windowManager.js`、`scripts/test-ui-window-scale.mjs`。

### 14.1 按设备独立的插件级字号缩放
- **`src/ui/uiScaleManager.js`**：
  - 倍率范围 `FONT_SCALE_MIN=0.85` – `FONT_SCALE_MAX=1.40`（步进 `0.05`），4 档预设 `90% 紧凑 / 100% 标准 / 115% 舒适 / 130% 大字`；`normalizeFontScale` 负责钳制、对齐与非法值回退 1.0。
  - 倍率保存在当前浏览器 `localStorage` 的 `fw_ui_font_scale_v1`（同键内保存 `{ desktop, mobile }` 两份映射；`window.innerWidth <= 768` 归 mobile，否则 desktop），损坏 JSON / 隐私模式写入异常安全兜底；**不写入** `globalSettings` / `settings.json`。
  - `applyFontScaleToRoots` 只向插件 UI 根节点列表注入 `--fw-font-scale` / `--fw-fs-*` 与运行时 `<style>`，绝不改 `html` / `body` 或酒馆原生选择器字号，也不在 `:root` 写全局规则。
  - `createFontScaleController` 启动应用、监听 768px 断点自动切换两端独立记忆、合并快捷点击 (`A-` / `100%` / `A+`)；`fontScaleQuickHtml` / `fontScaleSettingsCardHtml` / `handleFontScaleQuickClick` / `syncFontScaleUi` 统一工作台与微面板控件。达到 85% / 140% 时对应按钮禁用；工作台设置卡同时提供滑块、4 档预设与百分比读数。
- **`style.css` 与标题栏接入**：
  - 全插件 UI 的字面字号改为 `calc(<原 px> * var(--fw-font-scale, 1))`，缩放范围为插件根节点内；工作台与微面板标题栏右上角提供 `A- / 100% / A+`，工作台「显示与界面」设置提供完整字号设置卡。
  - 新增语义对比度变量 `--fw-c-ok / warn / danger / info / violet / pink`（以 `--fd-text` 为底色的 `color-mix`），替换工坊、预览、锁、检视器、状态徽章、错误/成功框与故事大纲等处的硬编码状态色或过暗辅助灰；`.fd-ws-map-sep` 继承 muted，选中轨文字使用正文色，缩放角 `◿` 去透明度；暗/浅主题对比度均 ≥ 4.5:1。
  - 放宽按钮/胶囊/权重格/操作行的行高与内边距（含 `min-height` 兜底），修复 130%–140% 下标题、工具栏、工作台胶囊与微面板标签裁切；新增宽屏桌面规则让日常胶囊可换行、微面板标题组可收缩。

### 14.2 桌面窗口自由拖动、缩放与置顶（`src/ui/windowManager.js`）
- **仅桌面启用**：`window.innerWidth >= 769` 才挂载桌面窗口；≤768px 清除内联坐标、隐藏拖拽/缩放/复位控件，交还原有移动端布局（`touch-action: pan-y`、软键盘避让、抽屉等不变）。
- **分级交互**：
  - 非阻塞浮窗：`microPanel`、`arcReviewModal`、`promptInspectorModal` 通过 `attachDesktopWindow` 挂载；其遮罩改为透明且 `pointer-events: none`（`.fw-win-backdrop-docked`），面板自身可交互，可拖到聊天区两侧继续滚动/点击/发送；桌面端点击浮窗外部不再强制拦截，页面其他区域可用；点击任一浮窗自动置顶。
  - 工作台：保留半透明可关闭遮罩（非阻塞之外的背景交互以遮罩规则为准），支持拖拽/缩放；编辑器窗口层永远高于工作台并保留防丢稿确认。
- **标题栏与手柄**：拖动/双击只从标题栏空白区域开始，统一过滤 `button, input, select, textarea, a, label, [data-no-drag]`，不吞关闭/标签/字号/复位点击；支持右边缘、底边缘、右下角 `◿` 三向缩放；最小宽高随窗口不同（微面板/大纲/检视器 320×300，工作台 min 480×420、初始宽 `min(1120px, max(680px, 72vw))`，编辑器 min 460×380）。
- **容器自适应**：`ResizeObserver` 按窗口自身宽度切换 `.fw-win-compact`（阈值 760px，严格 `<760`），工作台缩至 compact 后目录/画布单栏、编辑器预览下移；工作台自身宽度 ≥1200px 时加 `.fw-win-wide` 走三列画布；窄屏挂卸与跨回桌面通过 `matchMedia`/视口变化重新激活并套用记忆几何。
- **几何与防丢**：矩形只存本机 `localStorage` 键 `fw_win_geo_v1`（按 `winId`）；`clampWindowGeometry` 保证大窗/换屏后标题栏与左右至少 160px 可抓取、始终在可见视口内；支持双击最大（`94vw × 90vh`）↔ 默认尺寸，顶栏 `↺` 清除本窗记忆并回中复位。
- **层级**：`WINDOW_LAYER_BASE = { float: 9980, workbench: 10000, editor: 10020 }`；层栈管理器避免反复重挂（>19 次）导致 z 饱和，仍保证浮窗低于工作台、编辑器最高、点击置顶。`index.js` 创建控制器并同步刷新工作台/微面板字号与窗口；`workshopView.js` 的脏稿关闭路径带 `requestEditorClose` / pending close，保证编辑器关闭确认不丢稿。
- **定位红线**：所有 `.fw-win` / 遮罩 / 手柄均显式写 `top/left/width/height` 或类定位，不使用 `bottom:0` / `inset:0`；移动端不产生桌面手柄与 `position:fixed` 覆盖。

### 14.3 验证与边界
- **单测**：`node --test scripts/test-*.mjs` → **352 / 352 全部通过（27 个测试文件）**；新增 `scripts/test-ui-window-scale.mjs` **12 条**（`V143-1..12`）：字号归一、设备隔离与坏档兜底、根变量不碰 `html/body`、跨 768px 控制器、快捷/设置卡极值禁用；窗口几何钳制、居中/最大化/紧凑 759/760、按 `winId` 记忆、拖拽/三向缩放/双击/复位、窄屏不激活与跨回桌面重挂、多层 z 与 >19 次重挂后置顶。
- `node scripts/check-imports.mjs` → **59 个运行时模块 OK**；`git diff --check` 干净。
- **真实无头 Chrome（CDP，伪造 SillyTavern 上下文）E2E**：
  - 字号/窗口套件：基线 100%、字号 130%/140%、工作台/微面板/编辑器/大纲/检视器窗口拖拽（+120/+60）、三向缩放、`620px` 触发 compact 单栏、关闭重开几何记忆、双击最大/还原、窄视口钳制、`↺` 复位、工作台/编辑器脏稿关闭流程、三层切换与移动端退回全部通过；`v143-suite` `0 failures`。
  - 附加套件 `v143-extra`：1920 宽屏 900px 胶囊折行与三列画布、非阻塞三浮窗（微面板/大纲/检视器）共存与点击置顶、背景 textarea 聚焦/滚轮穿透、大纲拖拽缩放最大化还原与复位、关闭大纲后保留微面板/检视器、375px 移动端无横向溢出与无桌面控件，`0 failures`。
  - 对比度审计：深/浅主题下工作台（工坊）、微面板、大纲、检视器**全部目标控件 ≥ 4.5:1**（实测最低 6.09:1）。
- **临时物与工作树**：本轮 `.tmp/e2e`（harness、日志、截图、探针）与本轮测试日志均已清理；保留其他会话遗留文件（`consolidate.mjs` / `debug-solo.mjs` / `lexicon_daily*` / `merge-v6.mjs` / `stray/`）。提交前工作区只剩上述改动文件。
- **已知边界**：E2E 使用伪造 SillyTavern 上下文与无头 Chrome；真实宿主的不同用户主题、真实触屏与软键盘尺寸仍需实机确认；桌面窗口仅在内嵌浏览器视口 `width >= 769` 激活，宿主若自行修改 `window.innerWidth` 以窄屏模拟触控也不会挂载窗口。

---

## 15. 2026-12-23 v1.4.1.1 桌面窗口缩放与字号隔离热修（随 v1.4.1.1 发布）

> 版本说明：本轮功能提交为 `0f3a5c5 fix(desktop-ux): enable vertical and diagonal resizing across all desktop windows and isolate font scaling from inline compact UI`，开发期只 commit、不改版本、不 push；现已随 v1.4.1.1 发布（版本升至 1.4.1.1 并推送），累计打包第 13–14 节与本节内容。`homePage` / `auto_update` / 品牌 / storage keys、模型通道、日常 7 板块、故事链 v2.0 均未改。改动文件：`style.css`、`src/ui/uiScaleManager.js`、`src/ui/microPanel.js`、`src/ui/arcReviewModal.js`、`src/ui/promptInspectorModal.js`、`src/ui/workbenchModal.js`、`scripts/test-ui-window-scale.mjs`。

### 15.1 桌面窗口竖向/对角线缩放与几何保持
- **根因**：`.fd-l1-body` 同时有 `max-height: 368px` 与 `min-height: min(248px, 42vh)`，窗口拉高时正文不跟随、压矮时又顶住底栏；`.fw-win.fw-win-attached` 缺少 flex 高度契约；底部/角部手柄热区仅 6px/16px 且 `z-index: 5`；微面板、大纲、检视器与工作台每次重绘都 `destroy()` + `attach()`，会清掉内联宽高并覆盖正在拖动/刚记住的几何。
- **样式**：桌面端 `.fw-win.fw-win-attached` 加 `display:flex !important; flex-direction:column; min-height:0`，子项 `min-height:0`；`.fw-win-attached .fd-l1-body` 改为 `flex:1 1 auto; min-height:0; max-height:none`，正文随窗口高度伸缩；缩放手柄 `z-index:20`，右边缘宽 7px、底边缘高 7px、右下角 18×18px。
- **窗口复用**：`microPanel.mountMicroWindow()` 在窗口 active 时只 `refresh()`；`arcReviewModal` / `promptInspectorModal` 记录 `reviewWindowEl` / `inspectorWindowEl`，同一节点只 refresh；`workbenchModal` 记录 `workbenchWindowEl` / `editorWindowEl`，工作台和编辑器节点未变时只 refresh，编辑器节点消失才销毁 `editorWindow`，关闭时重置引用。重绘不再丢内联几何，进行中的缩放也不会被默认值覆盖。

### 15.2 字号只作用于独立大窗口
- **白名单收窄**：`FONT_SCALE_ROOT_SELECTOR` 移除 `.fd-root` / `.fd-portal-root` 等共享根类，仅保留独立窗口与遮罩类（`.fd-l1-panel`、`.fd-micro-panel`、`.fd-modal-backdrop`、`.fd-workbench-modal`、`.fd-arc-review-modal`、`.fd-prompt-inspector`、`.fd-prompt-inspector-backdrop`、`.fd-inspector-modal`、`.fw-win`、`.fw-win-backdrop`、`.fw-win-layer`、`.fw-modal`、`.fw-panel`、`.fd-window-root`、`.fd-ws-editor-overlay`、`.fd-ws-editor-window`、`.fd-ws-editor`、`.fd-drawer-root`）；新增导出 `FONT_SCALE_COMPACT_LOCK_SELECTOR` 与 `isFontScalableRoot(selector)`。
- **内嵌小 UI 硬锁**：楼层胶囊/徽标（`.fd-mes-controls`）、正文下悬浮条、顶栏手牌气泡、提醒/手牌浮层、提示条、菜单入口等设置 `--fw-font-scale: 1 !important`，不再随字号设置变大；标题栏字号快捷按钮只跟随至 1.1 倍，避免放大后挤占标题。

### 15.3 验证与边界
- **单测**：`node --test scripts/test-*.mjs` → **356 / 356 全部通过（27 个测试文件）**；`scripts/test-ui-window-scale.mjs` 扩为 **16 条**，新增 `V143-13` 白名单/硬锁、`V143-14` 底边+对角线缩放落盘与重开恢复、`V143-15` 宿主 `innerHTML` 重写后 refresh 保留几何、`V143-16` CSS 高度/手柄契约。`node scripts/check-imports.mjs` → **59 个运行时模块 OK**；`git diff --check` 干净。
- **真实无头 Chrome（CDP）E2E**（临时 harness 已删除）：**31 项断言全部通过**。1280×800 下微面板底边 -120px / +100px、右下角对角线 +80px 宽 / +50px 高均生效，底栏始终完整可见，无 inline `bottom` / `inset`，关闭重开后位置与尺寸精确恢复；1920×1080 同样通过；字号 1.3 倍时大窗口正文 26px，而胶囊/悬浮条/手牌气泡/提醒与手牌浮层/锁定小 UI 均为 12px；375×667 下桌面窗口类与手柄全部消失、`scrollWidth=375` 无横向溢出、小 UI 仍保持 100%；暗/浅背景与三种尺寸截图人工检查通过。
- **已知边界**：E2E 使用伪造 SillyTavern 上下文与无头 Chrome；真实宿主主题、触屏与软键盘尺寸仍需实机确认。桌面窗口与缩放仅在内嵌浏览器视口 `width >= 769` 激活。

---

## 16. 2026-12-25 v7.1 日常词库重构（两级极性 + 三档受众；未升版、未推送）

> 工作树状态：在发布版 v1.4.1.1（`62c99bd`）之上完成本次开发提交 `feat(daily-v7): rebuild daily lexicon SSOT with positive/negative polarity, 3-tier audience gating, and two-tier anti-hijack draw engine`；`manifest.json` 版本仍 `1.4.1.1`，不创建标签、不推送。

### 16.1 单一真相源与构建
- `lexicon_daily_pure.md` 已按三份 v7.1 终稿（Part1 正面 18 模块、Part2 负面 13 模块、Part3 其余板块）重建为**唯一干净 SSOT**（`FD_SOURCE:daily_v71_final`，1817 行；不再保留旧 v6.0 分层与旧模板/旧计数），公开数据全部由构建生成，不手改 JSON。
- `scripts/build-lexicons.mjs` 清理旧 v5/v6 解析器，只解析 v7.1 SSOT；保留故事链 v2.0 构建，生成 `data/single_turn_pool.json`、`furnace_and_slots.json`、`dice_and_presets.json`；`lexicon_daily_readable.md` 由 `build-daily-readable.mjs` 从数据镜像回写。
- 构建规模：31 模块 / 660 卡（正 396 / 负 264）、18 维镜头、36 伏笔（正 24 / 负 12）、36 槽位模板 + 28 隔离词表、8 轨熔炉（新增 `conflict` 40×40）、46 条减法（`sub_41–46` 负面）、21 套错频（`dis_17–21` 负面）；快捷预设与工坊提示同步适配 31 模块。全库 0 处 `friction_repair`。
- 数据结构：模块 / 卡 / 镜头 / 伏笔 / 模板 / 减法 / 错频 / 熔炉均带 `polarity` 与 `audience`；负面伏笔 `seed_25–36` 仅使用 `ferment / stalemate / erupt` 三档张力演进，不再含 `warm / comedic / suspense`。

### 16.2 配置、迁移与 UI 桥接
- `src/constants.js`：31 模块元数据、`DAILY_AUDIENCE_MODES`、`SOLO_MULTI_PERSON_MARKERS`、`isAudienceAllowed`、`getSoloSafeBankEntries`、新默认权重与强负面模块清单；移除旧 `friction_repair`。
- `src/core/schema.js`：全局 `dailyNegativeRatio` 默认 20（整数 0–100）；聊天级 `dailyAudienceMode` 默认 `duo`（旧 `soloMode===true → solo`，否则 `duo`）；旧权重静默清理 `friction_repair`、补齐新模块默认权重且不丢其他自定义权重。
- `lexiconRegistry` / `workshopModel` / `workshopValidator` / `workshopPrompt` 与工坊 UI：自建模块缺省 `polarity='positive'`、`audience='need_duo'`，自建子卡缺省 `polarity='*'`、`audience='need_duo'`；移除旧 24 模块 / 16 维 / 旧三分支假设，31 模块下微面板、工坊与检视器保持可打开、可调权重。
- `promptPreview`：当本轮报告被裁掉分段标题时，用 `lastTurnReport` 的骰 / 叙事镜头 / 事件等字段补全推演路径，避免小屏丢失轨道显示。

### 16.3 抽选引擎与决策防劫持
- `src/dailyDiversification.js`：新增 `rollTurnPolarity`、`resolveEffectiveTurnPolarity`、`resolveDailyTurnScope`、`isItemEligibleForTurn`；所有 7 轨（模块 / 卡、伏笔、模板、镜头、熔炉、减法、错频）统一应用极性与受众过滤。先掷极性再锁池；单侧空池 100% 回退另一侧，双侧空安全跳过；纯甜 `ratio=0` 不回退负面。`solo` 模板槽位投影过滤多人字眼；`F07` 在非 `group` 降级 `F01`；负面伏笔只走三档张力支。
- `src/singleTurnEngine.js`、`src/engines/pipeline/directorBrain.js`、`src/engines/pipeline/decisionPipeline.js`：决策模型前先锁定本轮 scope（极性 + 受众），A/B/C 共用同一 scope；只把锁定极性且受众合法的候选送给模型打分，总题数 ≤60；`lastTurnReport` 追加 `polarity` / `audienceMode`，仍保持 <4096B；模型失败降级本地也沿用同一 scope。
- `src/engines/pipeline/turnTransaction.js`：纯甜清理在途负面伏笔，并在本轮应用伏笔后再次清理，确保无旧 / 越锁负面种子在纯甜局存活；正常提交不改变手牌、故事链、双轨骰其他语义。

### 16.4 验证与边界
- `node --test scripts/test-*.mjs` → **378 / 378 全部通过（29 个测试文件）**；新增 `test-daily-lexicon-v7.mjs`（10 条）与 `test-daily-polarity-engine.mjs`（12 条），同步更新旧测试的 24→31 模块、16→18 向量、30→36 模板、28→36 伏笔、16→21 错频、7→8 熔炉轨、40→46 减法等计数断言。
- `node scripts/check-imports.mjs` → **59 个运行时模块 OK**；`node scripts/build-lexicons.mjs` 成功；`node scripts/build-daily-readable.mjs --check` → `READABLE MIRROR OK`；`git diff --check` 干净。
- 覆盖范围：比例 0/100/20/70 分布、空池回退与双空、solo/duo/group 门控与泄漏、F07 降级、单人模板多人字眼过滤、负面伏笔三支与不回落、纯甜清理、决策候选锁极性与 ≤60、报告字段、旧档清 `friction_repair` 不丢权重、旧自建包缺省极性/受众合并且可被 duo 抽到。
- 已知边界：本轮未跑真实 SillyTavern / Chrome E2E；新测试使用确定性随机与内存伪造 host。v1.4.x 的旧 UI / E2E 基线逻辑未改，但正式发版前仍需实机复核 31 模块下微面板 / 工坊交互、真实宿主主题与旧扩展包导入。
- 提交信息：`feat(daily-v7): rebuild daily lexicon SSOT with positive/negative polarity, 3-tier audience gating, and two-tier anti-hijack draw engine`（只 commit，不 push、不升版本）。

---

## 17. 2026-12-25 v7.1 Wave 2 日常 UI 闭环（微面板 / 悬浮条 / 工坊 / 检视器；未升版、未推送）

> 工作树状态：在 v7.1 词库提交 `002f16a` 之上完成本次开发提交 `feat(daily-v7-ui): add polarity ratio slider, dual-section collapsible micro-panel, 3-tier audience toggle, and workshop/inspector polarity support`；`manifest.json` 版本仍 `1.4.1.1`，不创建标签、不推送。

### 17.1 微面板日常 Tab
- 顶部新增三态场景门控 **🕊 独处 / 👥 双人 / 👨‍👩‍👧 群像**（`data-fd-audience`），即时写入 `chatState.dailyAudienceMode`（经 `saveChatState` 持久化）；该项是场景设定而非权重，**不受权重锁拦截**，仅在标题中说明当前门控。
- 新增 **负面比例滑块（0–100，5% 步进）** 与四档口味胶囊「纯甜 100/0 / 微辣 80/20 / 拉扯 60/40 / 高压 30/70」，写入 `globalSettings.dailyNegativeRatio`（`saveGlobalSettings`），文案同步解释 0% 纯甜与回退规则。
- 主题模块列表拆成可折叠的 **☀️ 正面 (18) / ⚡ 负面 (13)** 两个大板块；折叠态只写本机 `localStorage`（键 `fw_mp_polarity_fold_v1`），`loadPolarityFold` 对损坏 JSON / 非对象值回退默认展开，不污染扩展设置与聊天存档。
- 门控不满足的模块保持原有权重与开关，仅静默标出 `需双人 / 需多人`（不灰掉整卡、不清权重）；正负板块头显示总数与当前可用数；新 5 个通用负面默认 `x1`，强负面默认 `off` 由引擎层提供，UI 仅如实展示。
- 权重锁边界：锁定态下比例滑块、口味胶囊、单格/长按/分组全开全关仍被拦截并显示 1.5s 轻提示 + 局部闪烁；**三态门控切换放行**。所有交互走局部 DOM 更新（`patchWeightDom` / `patchAudienceDom` / `patchPolarityDom`）并记录/恢复 `scrollTop`，不整面板重绘、不跳顶。

### 17.2 悬浮条与固定控件
- 挂起预览（`buildArmedPreviewHtml`）第二行新增极性微标 `☀️ 正面 / ⚡ 负面`（手动挂起带来源说明，自动/未定轮显示中性）；第一行固定控制栏继续 `position:sticky; top:0`，重抽/上一条/取消 5 次操作后按钮横向位移 0px；10 步撤回栈行为不变。
- `.fw-compact-fixed-ui` 覆盖微面板顶部、比例尺、门控、悬浮条控制行、底部操作栏等固定区域，强制 `font-size: 100% !important`（`--fw-font-scale:1 !important`），不受 85–140% 设备字号与 85–140% 窗口缩放影响；正文与卡片仍按设备字号缩放。

### 17.3 创意工坊与扩展包
- 主题模块页新增 **「全部 (31) / ☀️ 正面 (18) / ⚡ 负面 (13)」** 筛选条与数量；日常全部列表（模块、卡、伏笔、模板、镜头、熔炉、减法、错频）显示极性 / 人数微标；故事链工坊不显示极性 UI，避免与故事链旧数据混淆。
- 编辑器为模块、卡片与副卡增加 **极性（positive / negative / *）** 与 **人数门控（solo_ok / need_duo / need_group）** 选择器（`#fd_ws_f_polarity`、`#fd_ws_f_audience` 等）；保存后写回 `FateWeavePack v1` 草稿并热更新注册表；`FateWeavePack v1` 导入导出保真携带 `polarity` / `audience`，旧包缺字段按「模块 positive + need_duo，子卡 `*` + need_duo」补齐；卡片默认继承所属模块的受众，用户显式设置优先。
- 负面伏笔编辑器的分支标题自动切换为「暗涌发酵回收 / 露馅僵局回收 / 正面引爆回收」（`ferment / stalemate / erupt`）；正面伏笔仍显示原「温暖 / 喜剧 / 悬疑」标签；旧包若只有旧三分支则按正面兼容读取。
- 工坊主轨 / 二级胶囊 / 卡片画布在 375px 与 620px 紧凑布局下保持单列与横向不溢出，底部操作按钮与编辑表单不产生横向滚动。

### 17.4 总体注入检视器
- 顶部信息摘要栏展示：**命中极性**（含 `0%` 纯甜、`100%` 全负、空池回退与「发送时抽取」占位提示）、**当前负面比例**、**场景门控**，并随「上轮实际发送 / 下轮实时预览」切换来源；无上轮报告时默认打开「下轮实时预览」（`activeTab` 不再落到空的「上轮空注入」页），有报告时仍默认上轮实际发送。
- `promptPreview` 为被 4096B 预算裁掉分段标题的报告补齐骰 / 叙事镜头 / 事件等摘要字段，保证摘要栏与小屏推演路径不丢轨道；字号 85–140% 与 1920×1080 下摘要栏不重叠、不横向溢出。

### 17.5 验证与边界
- `node --test scripts/test-*.mjs` → **386 / 386 全部通过（30 个测试文件）**；新增 `test-daily-v7-ui-state.mjs`（8 条：折叠本机持久化与坏 JSON、权重锁四类操作边界、三态门控不受锁、`FateWeavePack v1` 极性/受众/负面分支往返与旧包兼容、检视器摘要格式化、无上轮报告默认预览）。
- 无头 Chrome（CDP）五组视口 E2E（375×667、375×812、1280×800 暗/浅、1920×1080）共 **603 项断言全部通过**：三态门控与比例尺局部更新不跳顶、权重锁拦截与门控放行、预览重抽 5 次 0px 漂移与 10 步撤回、工坊 31/18/13 筛选与徽标、编辑器极性 / 受众 / 伏笔分支、`FateWeavePack v1` 往返、fixed 弹层扫描无 `bottom:0` / `inset:0`、对比度最小 8.18–9.14、1920 缩放、620px compact、135% 字号隔离。
- `node scripts/check-imports.mjs` → **59 个运行时模块 OK**；`node scripts/build-lexicons.mjs` 成功；`node scripts/build-daily-readable.mjs --check` → `READABLE MIRROR OK`；`git diff --check` 干净。
- 已知边界：E2E 仍使用伪造 SillyTavern 上下文与无头 Chrome，真实宿主主题、触屏、软键盘与旧扩展包实机导入仍需发版前人工复核；Wave 2 未改故事链引擎、模型通道 API / Key / URL / Model 与拉取测试、双轨骰、单层快照与 manifest 品牌 / `homePage` / `auto_update`。
- 提交信息：`feat(daily-v7-ui): add polarity ratio slider, dual-section collapsible micro-panel, 3-tier audience toggle, and workshop/inspector polarity support`（只 commit，不 push、不升版本）。

---

## 18. 2026-12-27 Wave A 体验止血与性能专项优化（P0-1~P0-4 + 全站滑块卡点 + 5 项性能优化）

### 18.1 六大核心修复与新增
- **通用工具层（`src/ui/domUtils.js`）**：新增零依赖纯 JS 工具模块，收敛 `bindMobileKeyboardGuard`（`visualViewport` 软键盘避让严格状态机）、`bindSafeTextInput` / `attachSafeTextDelegation`（中文 IME 组合态守卫 + 防酒馆抢键）、`preserveScrollPositions`（递归多层滚动位置保活）、`enhanceRangeWithDefaultTick` / `computeRangeTickPercent` / `snapRangeValueToDefault`（全站滑块默认刻度卡点与吸附）、`debounce` 与 `getActiveGuardCounts`。
- **P0-1 手机端半屏死锁根治**：
  - `src/ui/windowManager.js`：窄屏（`<= 768px`）启动、`refresh` 及跨断点切换时彻底清除 `position/left/top/width/height/max-height/max-width/transform/margin/z-index` 与 `.fw-desktop-win` / `.fw-win` 类；
  - `style.css`：补齐 `@media (max-width: 768px)` 全套满屏安全高度规则（修复 681–768px 断点真空），严禁任何 `position: fixed` 使用 `bottom: 0` / `inset: 0`；
  - `microPanel` / `workbenchModal` / `arcReviewModal` / `promptInspectorModal` / `handPopover` 统一接入 `bindMobileKeyboardGuard`：仅在 `innerWidth <= 768` + 焦点位于弹窗内输入框 + `visualViewport.height < innerHeight * 0.85` 时挂 `.fw-kb-open` 与 `--fw-vv-*`，失焦 120ms / 视口回弹 ≥ 88% / 关窗即刻恢复满屏安全高度并解绑监听。
- **P0-2 中文 IME 断字/吞字与防抢键根治**：全站输入框（`workshopView`、`microPanel`、`workbenchModal`、`handPopover`、`arcReviewModal`）接入 `compositionstart/compositionend` + `e.isComposing` 守卫；搜索输入改为 180ms 防抖且打字期不改写 `.value`、不重建父容器；`INPUT/TEXTAREA` 阻断 `keydown/keyup/keypress` 冒泡防酒馆快捷键抢键。
- **P0-3 创意工坊自建镜头闭环**：放宽 `workshopModel.js` 对日常镜头（支持 `F100+` 与自定义 ID）与故事链维度（支持 `V100+` / 自定义 `V` 前缀 ID）的校验，补齐默认 `polarity: '*'` / `audience: 'need_duo'` / `weight: 1` / `phaseAffinity`；移除 `workshopView.js` L505 `/^F\d{2}$/` 硬过滤；修复 `workshopEditorModal.js` 的 `existingIdSet('dailyVector' / 'storyDimension')` 防撞车；标题栏/胶囊/包装行动态显示实时总数（`18+N` / `14+N`）；新建保存后自动切换至可见视图并平滑滚动高亮 1.2s（`.fw-just-created`）。
- **P0-4 全站滚动位置保活**：`microPanel`、`workbenchModal`、`arcReviewModal`、`promptInspectorModal` 全部接入 `preserveScrollPositions`，消除嵌套可滚容器与大纲弹窗操作回顶。
- **全站滑块默认刻度卡点**：微面板正/负配比滑块（默认 `20%` 即 `80/20`，严格受 `🔒 权重已锁` 保护）、日常总阀滑块（默认 `70%`）、七轨概率滑块（默认各轨基准 / 镜头 `50%`）、工作台字号滑块（默认 `100%`）与概率滑块均挂载 `.fw-range-tick` 默认刻度点（吸附高亮 + 点击/双击一键归位），深浅双主题显式绑定 `--SmartTheme*` 变量与安全静态回退色。
- **5 项性能专项优化**：① 全仓静态核验零 `characterData: true` `MutationObserver`（流式 50 次追加零抖动）；② `lexiconRegistry.js` 升级 `registryVersion` 版本号 + FNV-1a 轻量哈希缓存（O(1) 引用命中，告别全量 `JSON.stringify`）；③ 字号滑块拖动 `persist: false` 预览 + `change` 落盘、搜索输入 180ms 防抖；④ 保持懒渲染与父容器委托；⑤ `promptInspectorModal`、`nudgePopover`、`microPanel`、`workbenchModal`、`arcReviewModal`、`handPopover`、`workshopView` 关窗/销毁时 100% 释放监听与定时器。

### 18.2 验证结果
- `node scripts/check-imports.mjs` → **60 / 60 模块通过**
- `node --test scripts/test-*.mjs` → **393 / 393 全部通过（31 个测试文件，新增 `test-wave-a-stability-perf.mjs`）**
- 真实无头 Chrome（CDP）四视口 E2E 探针（测完即删）：`375×667`、`375×812`、`1280×800`（暗/浅）、`1920×1080` 共 **9 / 9 项全部通过**（移动端满屏安全高度与零溢出、软键盘避让与回弹复原、IME 九宫格序列与自建镜头 `18+1`/`14+1`、零回顶 `scrollTop=240`、默认卡点对比度暗 `15.8:1` / 浅 `16.96:1` 与权重锁拦截、桌面三向缩放手柄与字号隔离 `1.35` vs `1`、零 `fixed bottom:0/inset:0`、流式 50 次追加零抖动）。
- `git diff --check` 干净。
- 提交信息：`fix(mobile-ime-perf): resolve mobile half-screen lock, IME composition breakage, custom lens persistence, scroll jumps, add slider default ticks, and optimize runtime performance`。

---

## 19. 2026-12-27 Wave B 产品体验与控牌深度升级（直观滑块 / 暗线全套 / 洗牌袋借抽 / 自由织招与副卡控牌）

### 19.1 核心功能交付
- **微面板日常顶栏直观化重构（`microPanel.js` + `style.css`）**：
  - 删除冗余且方向反直觉的第二条比例进度条（`.fd-polarity-split`）；
  - 合并场景门控与基调配比至单张紧凑浅边框卡片（`#fd_daily_control_card` + 1px `.fd-daily-divider`），顶部读数徽标 **`☀️ 正 X% · ⚡ 负 Y%`** 置顶，4 档胶囊同向递增 **`纯甜 0%` · `微辣 20%` · `拉扯 40%` · `高压 70%`**；
  - 单条顺直觉浓度滑块（左 `纯甜 0%` ◄━━●━━━━━━► 右 `全负 100%`），轨道左段填充 width 与 `neg%` 严格一致，20% 默认刻度标改用双沿微凸 + 小菱形（不被圆点遮死，深色对比度 **15.8:1**）；
  - 防误触锁更名为护盾语义 **`🛡️ 权重未锁`** ↔ **`🛡️ 权重已锁`**，与顶栏 `题材锁` 视觉与语义彻底拉开；
  - 移动端复核：`.fw-scale-quick`（`A- / % / A+`）在窄屏保持紧凑可见且不挤压标题栏。
- **暗线体验四连升级（`schema.js` / `reportBudget.js` / `arcWeave.js` / `promptComposer.js` / `draftStorage.js` / `workshopModel.js` / `lexiconRegistry.js` / `arcReviewModal.js`）**：
  - 彻底取消 30 字硬上限（`MAX_FORESHADOW_NOTE_CHARS = Infinity`），支持多行 `<textarea>` 与实时字数软提示，完整注入主 Prompt（同步清除 `arcWeave.js` L968 与 `promptComposer.js` L96 两处隐藏 `30` 字截断）；`reportBudget.js` 落盘截断摘要严守 `lastTurnReport < 4096B`；
  - 新增原位 **`✏️ 编辑`**（复用 `bindSafeTextInput` 防 IME 断字）与 **`updateForeshadowNote`**；
  - 新建 [draftStorage.js](file:///d:/tttavern/TavernDev/Fate%20Director/src/ui/draftStorage.js)（`sessionStorage` + 内存回退），按 `chatId + fieldKey` 自动暂存暗线输入框、开局核心主题与织招加戏框草稿，切窗/关闭重开零丢失；
  - 新增 `customSubplots` 自定义暗线常用卡库（接入 `workshopModel.js` / `lexiconRegistry.js` / `workshopView.js` 与 `FateWeavePack v1` 导入导出），大纲弹窗提供 **`⭐ 存卡`** 与 **`📚 暗线库选用`**。
- **日常重 Roll 洗牌袋防重 + 悬浮条跨池借抽（`dailyDiversification.js` / `singleTurnEngine.js` / `lifecycle.js` / `microPanel.js`）**：
  - 新增 `recordShuffleBagCard` / `resetShuffleBag` / `recordRecentDailyVector` / `recordRecentSlotTemplate`，整池轮完重置时保留最近 2 张防首尾紧挨复读；
  - 悬浮条 `.fd-armed-preview-body` 顶边新增 **`🎯 已选池`** ↔ **`🌐 全库借抽`** 与 **`📂 挑模块`**（不动第 1 行固定控制栏坐标，0px 漂移；绝不改写已保存的 `moduleWeights`）。
- **故事链题材不限 + 织招常驻 + 副招独立换/撤 + 自选招镜（`arcPlanner.js` / `arcMigration.js` / `arcWeave.js` / `statusBadge.js` / `handPopover.js`）**：
  - 取消开局与大纲 5 题材硬上限（至少 1 个、上不封顶，`★ 主核` 保持 1–2 个）；
  - 故事链激活且无待发手牌时，顶栏与微面板常驻显示 **`🃏 摸一招` / `🃏 织招 · 摸一招`**，点击立刻补摸并展开浮层；
  - 新增并导出纯函数 `rerollHandSecondaryMoveOnly`、`removeHandSecondaryMove`、`applyManualHandSelection`；手牌气泡清晰标注 **`🔗 双材副招（来源题材）`** 并配独立 **`🎲 换副招`** / **`✕ 撤掉`**（全部入 10 步 `↩️` 撤回栈且保持锁牌态）；
  - 新增 **`📋 自选`** 轻量面板（Tab 1 跨全题材挑主/副招或手写自定义招式；Tab 2 挑全部 `14+N` 维镜头并标相位兼容）。

### 19.2 验证结果
- `node scripts/check-imports.mjs` → **61 / 61 模块通过**
- `node --test scripts/test-*.mjs` → **396 / 396 全部通过（32 个测试文件，新增 `test-wave-b-controls.mjs`）**
- 真实无头 Chrome（CDP）E2E 探针（测完即删）：**4 / 4 套件全部通过**（`E2E-B1` 单卡配比栏/单向滑块/护盾锁/手机字号可达/跨池借抽 0px 漂移与权重零改写，`E2E-B2` 8 题材/180 字暗线 IME/草稿持久化/原位编辑/暗线库，`E2E-B3` 常驻织招自动补摸/副招换撤与撤回/自选面板，`E2E-B4` 浅色主题与零 `fixed bottom:0/inset:0`）。
- `git diff --check` 干净。
- 提交信息：`feat(ux-wave-b): streamline polarity slider UI, remove subplot/genre limits with draft and library support, add shuffle-bag cross-pool reroll, and split arc secondary move controls`。

---

## 20. 2026-12-28 Wave 1 审计收官波：安全、回合事务与数据保活

### 20.1 安全与配置导入
- `src/storage.js` / `src/decisionAdapter.js` / `src/decisionGateway.js` / `src/singleTurnEngine.js`：导入配置不再把本地 API Key 复用到导入端点；密钥按 `providerId@normalizedOrigin` 绑定；渠道配置、候选 ID 与来源校验严格化；空卡在候选裁剪前过滤，避免题号错位。
- `src/core/store.js` / `src/ui/workbenchModal.js`：保存异常不再吞掉，保存结果显式返回 `{ ok, error }` 并给出导入/保存提示。

### 20.2 回合事务、预算与历史
- `src/engines/pipeline/turnTransaction.js` / `src/engines/pipeline/decisionPipeline.js` / `src/lifecycle.js`：prepare 与 commit 通过 `turnId`、`chatToken` 和目标楼层指纹绑定；重叠 prepare 显式拒绝；报告在附加 `deliveryCheck` 前强制执行 4KB 最终预算；锁牌预算不足时明确失败；待发手牌限定同一子态；删除非末条消息后可重定位历史事务。

### 20.3 数据、故事链与日常保活
- `src/core/schema.js` / `src/engines/arc/arcWeave.js` / `arcStateMachine.js` / `arcPlanner.js` / `src/diceEngine.js` / `src/dailyDiversification.js` / `src/core/lexiconRegistry.js`：12 个已选题材完整保留（含 `lastConcludedArc`）；休息/终章不再凭空补手牌，强行开演有明确提示并可一键退回休息态；手写与锁牌跨重载/Swipe 保留；`preBeatFocusNote` 随 Swipe 回滚；日常门控使用本机 `phaseCursors[moduleId]`，约束轨使用真实 `primaryModuleId`；禁用词包不再覆盖或删除官方/已启用词条；11 档骰盘尊重显式 `scaleId` 与自定义分档。
- UI/草稿：`workshopView.js` 修复复制自建卡引用错误；`statusBadge.js` / `style.css` 修复「🃏 摸一招」20px 裁切；`draftStorage.js` 在防抖调度时冻结 `chatId`，切聊前刷新草稿；`handPopover.js` 修复休息态强行开演并补全草稿刷新。

### 20.4 验证
- 新增 `test-wave1-security.mjs`、`test-wave1-transaction.mjs`、`test-wave1-arc.mjs`、`test-wave1-daily-lexicon.mjs`、`test-wave1-drafts.mjs`，并同步原有回归；提交 `a3fe007`。

---

## 21. 2026-12-28 Wave 2 收官波：v1.5.2 无障碍、性能、手机首开与 Prompt 防转译

### 21.1 `<xxs_postscript_cont>` 溯源结论
- 全仓检索 `xxs` / `postscript` 及本插件模板后，确认 `<xxs_postscript_cont>` **不是本插件代码或模板**；本插件不硬写正则吞掉该标签。测试只验证外部 `third_party_postscript` 槽位与第三方后记块原样保留，同时本插件旧槽位在关闭/暂停/跳过时清空。

### 21.2 Prompt 防复述 / 防隐喻转译
- `src/promptComposer.js`：两处兼容纪律分支汇合后追加一条 `DIRECTION_INTERNALIZE_LINE`，要求仅将导演方向内化为剧情演出，禁止在正文、思维链、后记、附录或标签中复述、拆解或隐喻化导演指令。`composeDirectorPrompt` 直接调用时也消费 `chatState.skipNextTurn`，关闭总开关/日常、故事链暂停或未开拍、跳过下轮均为空字符串与空 segments；`messageBadge.js` 动态数值插入改为 `Number()` + `escapeHtml`。

### 21.3 输入法、焦点与全局监听
- `index.js`：聊天输入 `Enter` 在 `isComposing || keyCode === 229` 时直接放行；普通输入仅在指令指纹真正变化时才刷新，不再每次按键 80ms 全量重绘。
- `src/ui/dom.js`：新增共享 `createFocusTrap`（`role=dialog`、`aria-modal`、初焦点、Tab/Shift+Tab 闭环、可见触发按钮归还）与 `registerEscapeLayer` 单一 LIFO Escape 栈；工作台、大纲、检视器、创意工坊编辑器（含自选/加戏模态）统一接入。
- `index.js`：全局监听具名化、幂等初始化与 `teardownGlobalListeners()`；`Alt+D` / `Alt+R` 在任意插件弹层打开或可编辑输入态中让行。微面板关闭后先聚焦仍可见的楼层入口，再打开工作台/大纲，关闭时焦点回到该入口；检视器下层微面板保留自身焦点归属。

### 21.4 渲染性能、阀位与手机首开
- `style.css`：最新 AI 楼层与悬浮控件不再叠加实时 `backdrop-filter: blur(8px)`，改为自适应的半透明高对比底色；手牌呼吸与推进微点改为显式显示态门控的有限次动画，`prefers-reduced-motion` 下全部关闭；固定弹层无 `bottom:0` / `inset:0`。
- `src/ui/promptPreview.js` / `promptInspectorModal.js` 等：删除旧 6 轨文案，统一读取 7 轨 `VALVE_LABELS`（1/7、3/7、7/7）。
- `src/ui/microPanel.js`：`<=768px` 首次打开不再重复展示悬浮窗提示和 3 步卡，只在可滚动主体顶部保留 1 条可收起的新手卡；375×500 下主体可见高度由 48.9px 提升至 273px，375×812 为 585px。
- `src/ui/statusBadge.js`：空聊天 `🎨 上手` 使用唯一 ID 去重并随 `CHAT_CHANGED` / 空聊天刷新轻量自愈，容器重绘后只清理插件节点、不误删第三方入口；README 入口位置同步为真实行为。

### 21.5 验证
- 新增 `test-wave2-ux-perf.mjs`（7）、`test-wave2-perf-css.mjs`（6）、`test-wave2-prompt.mjs`（5）、`test-wave2-ui-entry.mjs`（7）；全量 `457 / 457` 通过（42 个文件），`check-imports` 61 个运行时模块通过。
- 无头 Chrome CDP 最终 **111 / 111**：1280×800 深/浅主题、375×812 的工作台/大纲/检视器/编辑器焦点陷阱与 Escape 顺序、工作台 → 编辑器两级 Escape、焦点归还、对比度 ≥4.5:1、零实时 blur、零常驻 infinite、零 `fixed bottom:0/inset:0`、375×500/375×812 首开及空聊天入口重复刷新/容器重绘自愈、0 console.error / pageerror。
- 探针测完即删除；模型通道 API 配置、品牌、`homePage` / `auto_update` 未改，`manifest.json` 版本升至 `1.5.2` 并对齐 `i18n.js` 抽屉副标题与 README。
- 提交信息：`fix(ux-a11y-perf): guard IME enter, add modal focus trap and LIFO escape stack, teardown global listeners, trim blur/animations, unify 7-track valves, fix mobile first-run layout, and harden anti-echo prompt`。

---

## 22. 2026-12-29 创意工坊 2.0 Wave 1：骨架瘦身、防竖排目录与高密度浏览

### 22.1 工作台侧栏与两级顶栏
- `src/ui/workbenchModal.js` 在桌面端切入 `studio` Hub 时自动给工作台加 `.fw-wb-rail-collapsed`（侧栏 48px，仅图标与 `title`/`aria-label`，顶部 `»` 展开钮）；切回规则/模型/调试自动恢复宽栏。用户手动展开/折叠状态经由 `src/ui/workshopV2Prefs.js` 存入 `localStorage`（键 `fw_ws_ui_prefs_v2`），不写扩展设置。
- `src/ui/workshopView.js` 移除工作台内容区重复的「创意工坊」标题壳，顶部统一为 1 行主轨（日常工坊｜故事链工坊｜扩展包 & 兼容迁移｜命运刻度 DIY，右侧唯一 `+ 新建`）+ 1 行板块条（实时数量，右侧总开关与 `ⓘ 机制`）；机制详解改为轻量弹层，接入 LIFO Escape 栈，平时不占位。旧卡池完整迁入「扩展包 & 兼容迁移」子页，保留迁移、导入导出与旧卡池浏览能力。

### 22.2 目录、工具栏与双视图
- 左侧目录改为双行防竖排结构：第一行图标 + 名称（单行省略）+ 状态微标/开关，第二行 `20/20 条` 与门控提示；日常主题卡按「我的自定义 / 正面 / 负面」分组，故事链按题材家族分组，分组折叠态持久化。窄工作台（`.fw-win-compact`）与 `<=768px` 改为内容区顶部 `📂 当前… ▾` 全宽抽屉（搜索、分组、遮罩/Escape 关闭并归还焦点）。
- 右侧统一为 1 行工具栏：当前大类/全工坊跨板块搜索（默认 `当前大类`，`全工坊` 命中全部日常/故事链板块并带来源板块/大类徽标）、全部/自建/已改写/已屏蔽/开关筛选、默认「☰ 列表」/「⊞ 网格」切换；列表每行包含启停、名称与摘要、紧凑标签、编辑与 `⋯` 操作（改写 / 复制到自建 / 启停或屏蔽 / 恢复或删除）。长列表以 `DocumentFragment` + 父容器单一事件委托渲染，并通过 `data-scroll-key` 与 `preserveScrollPositions` 保持滚动位置。
- 本地偏好模块 `src/ui/workshopV2Prefs.js` 提供 `loadWorkshopPrefs` / `saveWorkshopPrefs` / `updateWorkshopPrefs` / `normalizeWorkshopPrefs`，对所有损坏 JSON 与存储异常安全回退。

### 22.3 验证与文档
- 新增 `scripts/test-workshop-v2-prefs.mjs`（26）与 `scripts/test-workshop-v2-browse.mjs`（7）；全量 `node --test scripts/test-*.mjs` 为 **470 / 470** 通过（47 个文件）；`node scripts/check-imports.mjs` 为 `IMPORT CHECK OK: 63 modules`。
- 一次性的无头 Chrome CDP 验收脚本（临时目录 `.tmp/audit151/`，验完即删）覆盖 375×667、375×500、620px 窄工作台、768、1280×800 深/浅主题、1920×1080、85%/135% 字号，及列表/网格/刷新记忆/滚动保活/全工坊中文搜索/复制到自建/编辑/故事链/抽屉/Escape/焦点归还/对比度：最终 **110 / 110** 通过，0 页面或控制台错误；无 `position: fixed` 的 `bottom:0`/`inset:0`。
- 当次 Wave 2 提交未单独升版、随后随 v1.5.3 发布统一升版；未触及模型通道 API 配置、品牌、`homePage` / `auto_update`，旧 Wave 1/2 防回退单测与现有编辑器/复制/导入导出能力保持全绿。

## 23. 2026-12-29 创意工坊 2.0 Wave 2：故事链统一、批量操作、可靠保存与词表校验

### 23.1 故事链工坊统一平台
- `src/ui/workshopView.js` 将故事链视角、题材、骨架、蓝图、暗线、尾声与叙事维度统一到左目录 + 单行工具栏 + 卡片列表/网格；窄屏目录收进内容区顶部全宽抽屉。工具栏支持极性、启用状态、门控状态筛选，`◀/▶` 可在搜索过滤后前后移动焦点，字段筛选变化保持 scroll key 与滚动位置。
- `src/core/workshopBatch.js` 提供纯函数批量目标计算、类型能力判断与计划校验；批量条支持全选可见/清空、启用、屏蔽、恢复、打标签、删除与结果报告。删除二次确认，自建限制与不可用动作有明确原因；批量动作经快照机制原子回滚（任一写入失败不会留下半批数据）。`src/core/workshopSlots.js` 提供槽位插入、去重提取、模板校验/格式化和伏笔分支稿纸 metadata；`soloSafe` 从真实词条派生，禁用/幽灵词表不进入推荐芯片也不冒用 👤。

### 23.2 编辑抽屉、保存与安全边界
- 编辑抽屉在宽屏与列表并排（`.fd-ws-editor-layout`），窄屏切换全宽覆盖；支持真实保存/失败保留并重试、`Ctrl/⌘+S`、输入防抖与草稿回填、未保存关闭确认与转储确认、取消/放弃时内存快照回滚、重开恢复。故事链字段（相位、极性、题材域、伏笔分支等）在编辑器按卡种呈现真实选项，模板槽位 chip 与 `{{slot:…}}`/`{{branch:…}}` 校验共用词表清单；校验错误阻止保存。

### 23.3 Escape 栈、焦点与幂等同步
- `src/ui/dom.js` 提供可重排的全局 layer 栈（LIFO）；`src/ui/workbenchModal.js` 用 `captureFocusTrap` 管理焦点循环与关闭后归还，Escape 可按顶层层逐级关闭弹层/抽屉/确认；`closeTopWorkshopOverlay` 统一处理编辑器、批量、词表管理器、删除/未保存确认与局部菜单；关闭后焦点回到触发元素（或 reopen 预定的目标），编辑抽屉关闭后能继续编辑下一条。Toast 与保存错误只在真实成功后提示，失败不通知宿主成功且保留现场供重试。

### 23.4 验证与文档
- 新增 `scripts/test-workshop-batch.mjs`（8）与 `scripts/test-workshop-slots.mjs`（24），扩展 `scripts/test-workshop-ui.mjs` 至 54；全量 49 个测试文件共 **515** 项通过，`node scripts/check-imports.mjs` 为 `IMPORT CHECK OK: 65 modules`。无头 Chrome DOM/布局/对比度/移动端审计与 Wave 1 审查均已覆盖 375/620/768/1280/1920 视口，所有页面内 `window.__errors` 为空。
- 文档同步更新 README 与 HANDOFF；测试/浏览器临时文件在验收后清理并重建，仅保留正式测试脚本。当次 Wave 2 提交未单独升版、未改模型通道/品牌/设置文件及运行时目录；随后随 v1.5.3 发布统一升版并推送。

## 24. 2026-12-29 v1.5.3 发布：创意工坊 2.0 正式版
- 升版范围：`manifest.json` → `1.5.3`，`src/core/i18n.js` 的 `drawer.subtitle` → `v1.5.3`，README 标题/最新版本说明与 HANDOFF 状态头同步。`homePage`、`auto_update`、模型通道与运行时目录未改。
- 发布内容：创意工坊 2.0 Wave 1（两级顶栏、可折叠侧栏、双行防竖排目录、跨板块搜索、紧凑列表/网格）+ Wave 2（故事链统一目录/工具栏/双视图、批量事务操作条、宽屏并排/窄屏全宽编辑抽屉、保存并下一条、失败重试与放弃回滚、词表管理/槽位与伏笔分支校验、全局 LIFO Escape 与焦点归还），并包含 v1.5.2 审计收官双波。
- 发布验证：`node scripts/check-imports.mjs` 为 `IMPORT CHECK OK: 65 modules`；49 个测试文件共 **515 / 515** 通过（含 `test-workshop-batch` 8、`test-workshop-slots` 24、`test-workshop-ui` 54 与版本三处一致性断言）；无头 Chrome 视口/DOM/布局/对比度验收在升版前已完成，页面错误为 0。
- 交付：提交 `main`、附注标签 `v1.5.3`，并推送提交与标签到 `origin`（`https://github.com/hhergg1/Fate-Director.git`）；临时验收文件与测试 Chrome 已清理。
