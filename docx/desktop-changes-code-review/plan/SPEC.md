# Specification: `desktop/agent-desktop` 最近 6 次提交只读 Code Review 审计

## 1. Goal

对 `desktop/agent-desktop` 最近的 6 个提交（`29332bb7`、`16e64172`、`d5dfe9c9`、`9c658d95`、`de82bc28`、`7a647cab`）执行一次严格、可实证、完全只读的分域 Code Review 审计，定位真实运行时 Bug、前后端/宿主协议断点、状态一致性缺陷、定时器/内存泄漏、插件同步问题、CSS 主题与层级冲突、可访问性瑕疵及测试覆盖缺口，并按 `P0 / P1 / P2 / Nit` 给出可落地的最小修复建议。

## 2. Scope

### In Scope

1. **Commit `9c658d95`（T001）**：用户消息暂停态原地编辑重发与回合底部耗时/结束时间显示链路（`UserMessage.tsx`、`Transcript.tsx`、`run-clock-format.ts`、`store/actions.ts`、`store/api-runs.ts`、`store/api-shared.ts`、`store/api.ts`、`store/reducer.ts`、`store/reducer/runs.ts`、`store/reducer/transcript.ts`、`types.ts`、`styles/turn-footer.css`、`turn-footer-edit.test.tsx`，及只读参照宿主/播放路径）。
2. **Commit `de82bc28` 思考与工具卡部分（T002）**：思考卡与工具卡分离渲染、`startedAt: 0` / `finishedAt` 边界、`runStartRef` 计时与 interval 清理、4 种 `toolCardStyle`（`ambient` / `web` / `line` / `beats`）与批处理组件（`ThinkingBlock.tsx`、`ThinkBatch.tsx`、`ToolBatch.tsx`、`ToolRow.tsx`、`styles/think-cards.css`、`styles/tool-cards.css`）。
3. **Commit `de82bc28` + `7a647cab` 壁纸与主题部分（T003）**：`WallpaperPopover.tsx`、`WallpaperWorkshop.tsx`、`wallpaper-workshop.css` 及其与 `wallpaper` 插件（`wallpaper-store.ts`、`wallpaper-themes.ts`、`plugins/wallpaper/*`、`ThemeSelect.tsx`）的双向同步、全量列表性能/滚动与 portal 交互。
4. **Commit `29332bb7` + `16e64172` + `d5dfe9c9`（T004）**：浮层 Esc 顺序与外部点击关闭、远端无会话项目切换、`z-index` 矩阵完整性、亮/暗主题 CSS token 替换遗漏与对比度检查（`store/provider.tsx`、`agent/holographic-ui-store.ts`、`overlays/workspace/WorkspacePopover.tsx`、`overlays/capabilities/CapabilitiesPopover.tsx`、`components/Dialogs.tsx`、`sidebar/SessionList.tsx`、`styles/dialogs.css`、`styles/composer.css`、`styles/chat.css`、`styles/markdown.css`、`styles/subagent-card.css`）。

### Explicit Non-Goals

- **严禁修改任何生产源码、测试源码或样式文件**（本次流水线仅输出审计证据与修复建议）。
- **严禁执行构建、修改性脚本、或 `git commit` / `git push`**。
- 不对 `desktop/agent-desktop` 之外的包（`services/*`、`web/`、`tui/` 本体）做越界重构或修改建议（仅在核对桌面宿主协议契约时做只读交叉引用）。

## 3. Acceptance Scenarios & Convergence Gates

1. **全量覆盖 6 个提交且职责不重叠**：
   - T001..T004 覆盖上述全部指定文件与检查点，各任务审计域（`ownedPaths`）互不重叠。
   - Verified by: Tier 1 检查 4 份报告均已覆盖全部指定 commit 与核心检查点，且 `git status --short` 除 `docx/desktop-changes-code-review/` 外无任何变更。
2. **证据链完整、无臆测**：
   - 每条发现必须附带精确的 `file:line`（含相关上下文行号或 commit diff hunk）、可复现的触发路径（状态前置条件 -> 操作序列 -> 异常表现）以及最小修复方案。
   - 凡标记为「未发现问题」的检查点，必须说明核实过的源码位置与理由。
   - Verified by: 每份任务均执行了只读 `git show` 与 `rg` 校验命令，输出完整 `P0 / P1 / P2 / Nit` 分级清单与 `STATUS: DONE`。
3. **跨模块边界与测试缺口识别**：
   - 每份报告必须对照 `AGENTS.md` 中的模块隔离规范检查是否存在跨模块越界，并列出关键未测路径（如 live vs demo 差异、多会话竞态、极端时间/数据边界、键盘/焦点与无障碍属性）。
