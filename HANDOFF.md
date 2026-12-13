# Fate Director（命运导演）项目交接文档

> 最后更新：2026-12-13  
> 工作区：`d:\工作区\Fate Director`  
> 目标宿主：SillyTavern 第三方浏览器扩展（Native ES Module，无构建步骤，直接加载）

---

## 1. 项目概览与当前状态

**Fate Director** 是一款 SillyTavern 第三方扩展插件（`manifest.json` `version: 3.2.0`），采用**「战略层：两阶段 AI / 机械故事链」+「战术层：单轮微导演」+「物理层：1d100 命运判定」**三位一体架构。v3 起核心链路拆为 `core/`（schema / store / transport / diagnostics / i18n）、`engines/arc/`（四模块 + revision 并发锁）、`engines/pipeline/`（纯决策流水线 + 回合事务机）与 `st/`（原生抽屉 / 斜杠指令）。

### 当前交付状态
- **代码与词库数据包已在工作区完整落盘**，可直接复制到 SillyTavern 扩展目录使用：
  - `node scripts/build-lexicons.mjs` 已运行并生成 `data/*.json`
  - `node --test scripts/test-engines.mjs scripts/test-core-and-p0.mjs scripts/test-phase2-engines.mjs scripts/test-phase3-ux.mjs` → **59 / 59 全部通过**
  - 动态导入检查 `node scripts/check-imports.mjs` → **33 个运行时模块全部通过**
- **待用户实机最终确认的事项**：
  - 用户需将最新的 `d:\工作区\Fate Director` **覆盖复制**到 SillyTavern 第三方扩展目录（如 `public/scripts/extensions/third-party/FateDirector/`）并刷新浏览器后，实测 `📖 故事链与编剧通道` 的 **`📡 测试连通`**（尤其是 OpenCode Zen `ocg` Profile 通道 / `/proxy/` 通道）。
  - ⚠️ **重要提醒**：用户此前曾将工作区生成文件剪切/移动到酒馆目录；请提醒后续 AI **只复制勿剪切**，且每次修改工作区文件后需同步复制到酒馆扩展目录才会在酒馆内生效。

---

## 2. 目录与模块清单

```text
Fate Director/
├── manifest.json                 # ST 扩展清单（version 3.2.0，generate_interceptor: "fateDirectorInterceptor"）
├── index.js                      # 入口：ST 上下文代理、拦截器注册、事件监听、抽屉与 /fd 指令挂载
├── style.css                     # 全部 UI 样式（4 套纯 CSS 变量主题 + 移动端抽屉）
├── README.md                     # 产品定位、安装、三档模式、/fd 速查、开发与测试
├── HANDOFF.md                    # 本文档
├── scripts/
│   ├── build-lexicons.mjs        # 3 份 .md 词库清洗/校验/打包脚本 -> 生成 data/*.json
│   ├── check-imports.mjs         # 动态导入自检（index.js + src/**/*.js）
│   ├── test-engines.mjs          # 引擎基线测试（11）
│   ├── test-core-and-p0.mjs      # 核心与 P0 回归（13）
│   ├── test-phase2-engines.mjs   # 故事链拆分与回合事务机（11）
│   └── test-phase3-ux.mjs        # 并发封口、UI 底座、/fd、X-Ray、Schema、L1 三标签、审稿室时间轴、4 中心工作台、刻度可视化（24）
├── data/                         # 只读静态数据包（由 build-lexicons.mjs 生成，勿手改）
│   ├── manifest.meta.json
│   ├── single_turn_pool.json     # 12 引力维度 + 14 模块 312 卡 + 16 双阶段延迟伏笔
│   ├── furnace_and_slots.json    # 12 槽位模板 + 7 组词库 + 三轨 7,700 熔炉
│   ├── dice_and_presets.json     # 5 套 1d100 刻度盘 + 8 档快捷预设 + 14→28 映射表
│   ├── story_arc_vectors.json    # V01–V12 (1,200) + M01–M28 (2,160) = 3,360 词
│   └── story_arc_skeletons.json  # 24 套纯方向叙事骨架
└── src/
    ├── constants.js              # 全局常量、默认设置、MODULE_ORDER、违禁标签表
    ├── storage.js                # 兼容门面：双层持久化（extensionSettings / chatMetadata）与导入导出
    ├── dataLoader.js             # import.meta.url JSON 加载与自定义卡/刻度覆盖合并
    ├── contextProbe.js           # 只读 Fail-Open 环境探针与 minTurn/r18Lock 门控
    ├── inlineRollParser.js       # 行首/行尾 [r]/【r】/优劣势/修正值解析与剥离
    ├── diceEngine.js             # 1d100 + 优劣势 + %11 双数异变熔炉
    ├── singleTurnEngine.js       # 洗牌袋、冷却、软保底、延迟伏笔、槽位路由 + 决策闸门
    ├── promptComposer.js         # 统一导演简报（骰 > 链 > 日常优先级）与 260/320 字硬截断
    ├── storyArcContext.js        # 0~80 层上下文清洗器（剥离 <think>/<details> 等）与人设锚点读取
    ├── storyArcEngine.js         # 兼容门面：重导出 engines/arc 四模块
    ├── lifecycle.js              # 精简编排器：回合事务委托、预抽/跳过/Swipe、时间线漂移
    ├── decisionGateway.js        # 决策模型自适应网关（协议协商、baseUrl 绑定、静默偏移钳制）
    ├── core/                     # schema（v3 配置/迁移）/ store / transport / diagnostics / i18n
    ├── engines/
    │   ├── arc/                  # arcPrompts / arcParser / arcStateMachine（并发锁）/ arcPlanner
    │   └── pipeline/             # decisionPipeline（纯决策）/ turnTransaction（回合状态机）
    ├── st/                       # drawerSettings（原生扩展抽屉）/ slashCommands（/fd 指令）
    └── ui/                       # dom / themeManager / statusBadge / microPanel /
                                  # messageBadge / arcReviewModal / workbenchModal
```

---

## 3. 绝对不可违背的工程红线（供后续 AI 严格遵守）

1. **零 KV Cache 破坏与零存档污染**：
   - 默认注入模式 `injectionMode: 'user_tail'`：在 `CHAT_COMPLETION_PROMPT_READY`（通过 `eventSource.makeLast` 尽量晚挂载）中**仅浅拷贝修改 `eventData.chat` 最后一条有内容的 `user` 消息尾部**，**严禁修改 `SillyTavern.getContext().chat[i].mes`**。
   - 备用 `'d0_system'` 模式仅使用 `setExtensionPrompt('fate_director_live_cue', ..., IN_CHAT, 0)`；**严禁调用 `registerThinkingStep` 或修改系统提示词头部**。
2. **两阶段事务与白名单免疫**：
   - `handleGenerateInterceptor` 只在 `undefined / '' / 'normal' / 'swipe' / 'regenerate'` 时工作；遇到 `'quiet' / 'continue' / 'impersonate'` 必须立刻清空 `@D0` 并返回。
   - 只有 `MESSAGE_RECEIVED`（注意 `commitReceivedMessage` 是 `async`，需 `await`）才正式提交洗牌袋、冷却、伏笔与故事链步进。
   - `GENERATION_ENDED`、`GENERATION_STOPPED`、`CHAT_CHANGED` 必须无条件清理 `@D0`。
3. **旁路 AI 编剧禁区**：
   - **严禁调用主通道 `generateQuietPrompt()`**。必须走独立旁路 `callBypassRaw`（OpenAI / Gemini + `/proxy/` 回退，或 `ConnectionManagerRequestService.sendRequest`）。
4. **前端性能与 CSS 纪律**：
   - **严禁使用 `backdrop-filter: blur()`**（使用 `--fd-bg-base` 实色衬底 + 高不透明 `--fd-bg`）。
   - **严禁使用全局 `MutationObserver`**（仅使用酒馆事件 `MESSAGE_RENDERED`、`MESSAGE_SWIPED`、`CHAT_CHANGED`、`APP_READY`）。
   - **所有 CSS 选择器必须以 `.fd-`（或 `:root` / `[data-fd-theme...]`）开头**。
5. **词库源头纪律**：
   - 修改词库规则必须改 `scripts/build-lexicons.mjs` 并重新生成 `data/*.json`，严禁在 JS 中硬编码缩水词库，也严禁把全量词库写入 `extensionSettings`。

---

## 4. 近期重点改动与 OpenCode Zen API 排障结论（最新上下文）

用户当前正在调试独立旁路 AI 编剧通道连接 **OpenCode Zen**（`https://opencode.ai/zen/go/v1/`，模型 `deepseek-v4.1-flash`，必须携带自定义标头 `x-opencode-session: st-ocg-session-01`）。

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
# 1. 重新清洗并生成 data/*.json（会校验 3360 故事链词、24 骨架、312 单轮卡、7700 熔炉等）
node scripts/build-lexicons.mjs

# 2. 运行全部单元测试（59/59）
node --test scripts/test-engines.mjs scripts/test-core-and-p0.mjs scripts/test-phase2-engines.mjs scripts/test-phase3-ux.mjs

# 3. 动态导入自检（index.js + src/**/*.js，共 33 个运行时模块）
node scripts/check-imports.mjs
```

---

## 6. v3.2 UI 架构（Phase 4A / 4B 已完成）

### 6.1 设计系统
- `style.css` 末尾的「Phase 4A：统一设计语言」区块定义 4px 基准间距、`11 / 12.5 / 13.5px` 三级字号、语义色（ok / warn / err / muted）与 4 套主题兜底变量。
- 标准组件：`.fd-segmented`（分段控制器）、`.fd-setting-row`（设定行）、`.fd-section-card` / `.fd-section-title`（分组卡片）、`.fd-status-pill` + `.fd-pill-*`（状态胶囊）、`.fd-scope-badge`（作用域徽章）、`.fd-preview-chip`（可点击预告芯片）。
- `src/ui/dom.js` 提供纯 HTML 构建器：`renderSegmented` / `renderSettingRow` / `renderStatusPill` / `renderScopeBadge`，全部自动 `escapeHtml`，零框架依赖。

### 6.2 L1 微面板（`src/ui/microPanel.js`）
- 三段固定骨架：`.fd-l1-top`（Header + 下轮预告 + 按需通知）→ `.fd-l1-tabs`（🎭 氛围 / 📖 故事链 / 🎲 命运骰）→ `.fd-l1-body`（独立滚动，`min-height:248px; max-height:368px`）→ `.fd-l1-bottom`（上轮实况条 + 可展开详情 / X-Ray / 积极度）。
- 智能默认 Tab：同会话记忆上次停留；`openLauncher(anchor)` 强制进故事链；`open(anchor, tab)` / `toggle(anchor, tab)` / `setTab(tab)` 支持直达。
- 预告芯片全部带 `data-fd-goto`，点击即切 Tab。
- 位置仍只算 `top`（绝不写 `bottom`），移动端 `top:100dvh + translateY(-100%)` 底部抽屉。

### 6.3 L3 工作台（`src/ui/workbenchModal.js`）
- 4 大中心：`rules`（导演规则）/ `models`（模型通道）/ `studio`（创意工坊，含 `cards` / `dice` 双子页）/ `debug`（调试与备份）。
- `resolveWorkbenchTarget(tab)` 是唯一路由入口：旧 id `overview/appearance/rules/arc/decision/models/cards/dice/studio/data/diagnostics/debug` 全部兼容，未知 id 回落 `rules`。
- 命运刻度 DIY 子页内置 `.fd-scale-viz`：按 `min~max` 占比着色、断层红色斜纹、重叠琥珀描边、1/25/50/75/100 刻度与图例，档位编辑后实时刷新。

### 6.4 审稿室（`src/ui/arcReviewModal.js`）
- 分镜时间轴：已演节紧凑折叠（`.fd-node-done`）、当前节高亮可编辑 goal / exitCriteria（`.fd-node-current`）、未演节战争迷雾可揭开（`.fd-node-upcoming` / `.fd-node-fog`）。
- 顶部元信息带含节拍模式分段控制器（决策模型未启用时禁用「决策裁判」），底部真实伏笔池与左右分区操作栏。
```
