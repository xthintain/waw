# Technical Plan: `desktop/agent-desktop` 最近 6 次提交只读 Code Review 审计

## 1. Affected Files & Audit Domains（严格互不重叠）

| Task     | 审查 Commit                        | 核心审计文件（`desktop/agent-desktop/src/` 相对路径）                                                                                                                                                                                                                                                                     | 只读交叉参照对象（不可归属写入）                                                                                                                                                            |
| :------- | :--------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **T001** | `9c658d95`                         | `main/UserMessage.tsx`, `main/Transcript.tsx`, `lib/run-clock-format.ts`, `store/actions.ts`, `store/api-runs.ts`, `store/api-shared.ts`, `store/api.ts`, `store/reducer.ts`, `store/reducer/runs.ts`, `store/reducer/transcript.ts`, `types.ts`, `styles/turn-footer.css`, `turn-footer-edit.test.tsx`                   | `agent/tui-host-api.ts`, `tui/src/host/*`, `play.ts`, `fixtures.ts`, `styles/chat.css`                                                                                                      |
| **T002** | `de82bc28`                         | `main/ThinkingBlock.tsx`, `main/ThinkBatch.tsx`, `main/ToolBatch.tsx`, `main/ToolRow.tsx`, `styles/think-cards.css`, `styles/tool-cards.css`                                                                                                                                                                              | `main/RunStatus.tsx`, `main/ResponseCard.tsx`, `lib/tool-batch-summary.ts`, `settings/app-settings.ts`, `agent/tui-feed-map.ts`                                                             |
| **T003** | `de82bc28`, `7a647cab`             | `overlays/wallpaper/WallpaperPopover.tsx`, `overlays/wallpaper/WallpaperWorkshop.tsx`, `overlays/wallpaper/wallpaper-workshop.css`                                                                                                                                                                                        | `plugins/wallpaper-store.ts`, `plugins/wallpaper-themes.ts`, `plugins/wallpaper/entry.mjs`, `plugins/wallpaper/wallpaper-ui.mjs`, `components/settings/ThemeSelect.tsx`                     |
| **T004** | `29332bb7`, `16e64172`, `d5dfe9c9` | `store/provider.tsx`, `agent/holographic-ui-store.ts`, `overlays/workspace/WorkspacePopover.tsx`, `overlays/capabilities/CapabilitiesPopover.tsx`, `components/Dialogs.tsx`, `sidebar/SessionList.tsx`, `styles/dialogs.css`, `styles/composer.css`, `styles/chat.css`, `styles/markdown.css`, `styles/subagent-card.css` | `styles.css`（主题 token 表）, `overlays/settings-controls.css`, `overlays/parallel.css`, `styles/ui-primitives.css`, `holographic-overhaul.test.tsx`, `agent/holographic-ui-store.test.ts` |

## 2. Audit Methodology & Evidence Rules

1. **只读链路追踪**：
   - 先通过 `git show <commit> -- <files>` 精确查看每个提交的变更 hunk，再通读受影响文件的完整上下文以及跨边界的真实实现（例如宿主 `/run` vs `/regenerate`、插件 `wallpaper-store.ts` 的 ID 命名、主题 CSS 变量定义表、`z-index` 全局层叠上下文）。
2. **严重度分级标准**：
   - **P0（Critical / 数据损坏或阻断级故障）**：导致消息/状态静默丢失或历史分叉、宿主要求不匹配导致运行/持久化损坏、不可恢复的死锁/崩溃、严重权限或注入漏洞。
   - **P1（High / 真实功能 Bug 或显著交互缺陷）**：主路径功能失效、定时器/事件泄漏、跨组件或插件双向同步失灵、多会话状态串扰、键盘 Esc/焦点管理错误、遮挡或主题下不可读。
   - **P2（Medium / 边界条件、可访问性与性能隐患）**：极端输入或并发边界异常、CSS 主题 token 遗漏或微弱对比度退化、大列表渲染或重复逻辑、模块隔离边缘隐患。
   - **Nit（Low / 可读性、一致性与测试补充）**：文案/样式小瑕疵、命名或注释微调、额外单测用例建议。
3. **跨模块与方法隔离审查（依据 `AGENTS.md`）**：
   - 验证 UI 组件未直接侵入业务底层状态、store / lib 未反向依赖 `components/*`、跨端契约仍归口 `@waw/shared-types` 或已登记副本。

## 3. High-Risk Audit Focus Matrix

| Risk ID  | 风险描述                                                                                                                                                                                   | 重点核实链路                                                                                     | 归属任务 |
| :------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------- | :------- |
| **R-01** | `editAndResend` 在 reducer 中截断本地历史后，live 路径调用 `tuiRun` 而非截断宿主 JSONL；demo 路径调用 `startDemo(sessionId, stepsForDraft(text))` 可能重复追加 user 气泡                   | `UserMessage.tsx` -> `api-runs.ts` -> `reducer/transcript.ts` -> `tui-host-api.ts` / `play.ts`   | T001     |
| **R-02** | `lastRunMetaBySession` 仅驻留内存未持久化，且 `host-restart` / `host-lost` / `run-outcome` / `hydrate` 对其写入与清理的时序一致性                                                          | `reducer/runs.ts` -> `Transcript.tsx` -> `run-clock-format.ts`                                   | T001     |
| **R-03** | 拆分后 `ToolRow` 构造 `{ startedAt: 0, finishedAt: tool.thinkingMs }` 传入 `ThinkingBlock`，以及 `ToolBatch`/`ToolRow` 内 `runStartRef` 在工具切换或组件重挂时的计时漂移                   | `ToolRow.tsx` -> `ThinkingBlock.tsx` / `ThinkBatch.tsx` / `ToolBatch.tsx`                        | T002     |
| **R-04** | `WallpaperPopover` 中 `current.id.startsWith('local:')` 与 `wallpaper-store.ts` 实际生成的 `local-...` 前缀是否错配；以及 `StorageEvent` / `applyPresetTheme` 绑定目标与插件侧消费是否对称 | `WallpaperPopover.tsx` -> `wallpaper-store.ts` -> `wallpaper-themes.ts` -> `plugins/wallpaper/*` | T003     |
| **R-05** | `WallpaperPopover` 全量渲染 23+ 壁纸大图/缩略图时的滚动、焦点与 `theme-select-menu` portal 外部点击关闭竞态                                                                                | `WallpaperPopover.tsx` / `WallpaperWorkshop.tsx` / `wallpaper-workshop.css`                      | T003     |
| **R-06** | `dismissTopOverlay`、`provider.tsx` 全局 `Escape`、弹窗 backdrop `onMouseDown` 与 `ThemeSelect` / `RowMenu` / `modal-back` 的 `z-index` 层叠及焦点回归                                     | `provider.tsx` / `holographic-ui-store.ts` / `*Popover.tsx` / `Dialogs.tsx` / `dialogs.css`      | T004     |
| **R-07** | `16e64172` 与 `d5dfe9c9` 替换硬编码浅色为 CSS 变量后，是否仍有遗漏的硬编码颜色、`color-mix` 在暗色主题下的对比度、以及新建无会话远程项目后 `selectRemoteProject` 状态同步问题              | `composer.css` / `chat.css` / `markdown.css` / `subagent-card.css` / `WorkspacePopover.tsx`      | T004     |

## 4. Execution Strategy & Wave Graph

- **Wave 1（全并行只读执行）**：`T001`、`T002`、`T003`、`T004` 同时分派给 `Gemini Helium (High)`（`TypeName: research`, `Workspace: inherit`）。
- 4 个任务各自独立完成只读分析并直接回报结构化审计清单；Tier 1 收集结果后统一归档至 `runs/<timestamp>/` 并生成 `VERIFY.md`。
