# Fate & Weave（Fate Director）工作区约定

- **总工作区规范**：参见上层 [TavernDev/AGENTS.md](../AGENTS.md)。本目录为独立开发仓，**严禁直接修改 `D:\tttavern\TauriTavern\` 下的运行文件**；`D:\SillyTavern` 已退役，严禁再引用或依赖旧路径。
- **类型与运行目标**：TauriTavern 前端扩展（已通过 `.tt-deploy.json` 映射运行目录名 `Fate-Director`）→ `D:\tttavern\TauriTavern\data\extensions\third-party\Fate-Director`

## 构建与回归测试

- 当前无 `package.json` 及前端打包构建步骤，入口为 `index.js` + `style.css`（目录含空格，命令中注意用引号包裹 `"Fate Director"`）。
- 词库构建脚本（按需）：`node scripts/build-lexicons.mjs`、`node scripts/build-daily-readable.mjs`。
- 静态导入检查：`node scripts/check-imports.mjs`
- 回归测试（`scripts/test-*.mjs`）：按改动范围运行对应脚本，例如：
  ```powershell
  Get-ChildItem scripts/test-*.mjs | ForEach-Object { node $_.FullName }
  ```

## 部署与回滚

改完代码并通过检查/测试、完成 `git commit` 后，使用统一部署脚本同步至 Portable 版 TauriTavern：

```powershell
# 预演变更清单与体积（不落盘）
node D:\tttavern\TavernDev\deploy-to-tt.mjs "Fate Director" --dry-run

# 正式部署（也支持用运行目录名 Fate-Director）
node D:\tttavern\TavernDev\deploy-to-tt.mjs "Fate Director"

# 秒级回滚至上一版备份
node D:\tttavern\TavernDev\deploy-to-tt.mjs --rollback "Fate Director"
```

- 部署完成后，在 TauriTavern 窗口内按 **`Ctrl+R`**（或重启）即可生效。

## 统一性能红线

- 禁止新增挂载在 `document.body` 上的全局 `subtree + characterData` `MutationObserver`。
- 禁止在面板隐藏或休眠态常驻间隔 `<2s` 的 `setInterval` 轮询。
- 禁止在未展开面板中预渲染海量 DOM 节点（按需渲染/懒加载/虚拟滚动）。
- 避免新增大量常驻实时 `backdrop-filter` 与无门控 `infinite` 动画。

## 安全与数据红线

- 严禁修改、覆盖或打印 `settings.json`、`secrets.json`、聊天 `.jsonl` 或任何 `.db` 文件中的敏感内容。
- 部署前必须先备份运行副本；开发辅助文件（`.git/`、`node_modules/`、`tests/`、`__tests__/`、`.tmp/`、`.cache/`、`*.map`、`AGENTS.md`、`.tt-deploy.json`、`*AUDIT*.md`）统一排除，不进入运行目录。
