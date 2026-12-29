# Specification: `desktop/agent-desktop` 审计问题原子化修复

## 1. Goal

以最小、向后兼容且严格隔离的改动，修复上一轮审计确认的全部 **2 个 P0 + 17 个 P1**（及紧邻同文件内的关键 **P2**）缺陷，恢复实时/演示编辑重发的一致性、思考卡与工具计时准确性、壁纸预设主题同步与语义一致性、以及浮层层叠/Esc/远程切换/深色主题对比度的正确性。

## 2. Scope

### In Scope

1. **T001（原地编辑重发与回合底部计时，`9c658d95`）**：
   - `[T001 F1]`（P0）TUI Host 新增向后兼容的 `POST /edit-resend`（截断历史与 blocks 至目标用户轮次并替换文本后以 `suppressUserTurn: true` 重跑）及桌面端联动。
   - `[T001 F2]`（P0）Demo `editAndResend` 过滤 `stepsForDraft(text)` 的前导 `{ type: 'user' }` 步骤，杜绝重复用户气泡。
   - `[T001 F3]`（P1）编辑历史用户消息时清理不可重发的历史附件（`id === ''`）并在编辑 UI 给出明确提示。
   - `[T001 F4]`（P1）`lastRunMetaBySession` 透传宿主 `endedAt`、持久化到 `localStorage`、补齐后台会话与 `host-restart`/`host-lost`/`running` 清理、禁止跨轮次泄漏旧 `elapsedMs`、在 `delete-session`/`delete-project`/`clear-transcript`/`edit-user-message`/`rebase-session-id` 同步清理或迁移。
   - `[T001 F5]`（P1）`.user-edit-btn.primary` 改用 `var(--accent-ink, #fff)`，并在 `base.css` 与 `chrome.ts` 补齐 `--accent-ink`。
   - `[T001 F6]`（P1）`UserMessage.tsx` 将 `Escape` 监听挂在 `.user-edit-box`（不再漏过按钮焦点），退出编辑时将焦点归还触发按钮。
   - P2：`lib/run-clock-format.ts` 对 `endedAt > now` 时钟回拨容错；`Transcript.tsx` `canRegenerate` 排除仅含 `TaskNoticeCard` 的会话。
2. **T002（思考/工具卡分离、计时与样式，`de82bc28`）**：
   - `[T002 F-01]`（P1）桌面端 `ResponseCard` / `ToolBatch` / `ToolRow` 去重已经由 `ThinkBatchList` 渲染过的 `tool.thinking`，同时保留仅挂在工具卡上、未出现在 `message.thinking` 中的独立思考块（如 Demo 模式或旧数据）。
   - `[T002 F-02]`（P1）修复壁纸插件 `chrome.ts` 对 `.think-batch[data-style='ambient']` / `.think-card[data-style='ambient']` 的左边框与淡底覆盖。
   - `[T002 F-03]`（P1）`ToolCard` 新增可选 `startedAt?: number`，在 `tui-feed-map.ts` 写入并在 `ToolBatch` / `ToolRow` 消费（含 `visibilitychange` 切回前台立即刷新），防止切换会话或重挂载计时归零。
   - P2：`ThinkingBlock.tsx` 拦截 `startedAt === 0 && streaming` 异常计时；清理 `ToolRow.tsx` 未消费字段；补全 `think-cards.css` / `tool-cards.css` 的 `prefers-reduced-motion: reduce`。
3. **T003（壁纸弹窗/工坊、主题绑定与全量背景，`de82bc28` + `7a647cab`）**：
   - `[T003 F-01]`（P1）`WallpaperPopover.tsx` 将 `local:` 修正为 `local-` 并直接读取 `current.tone`。
   - `[T003 F-02]`（P1）移除 `WallpaperPopover.tsx` 与 `WallpaperWorkshop.tsx` 阻断 `ThemeSelect` 外部点击关闭的 `onMouseDown stopPropagation()`。
   - `[T003 F-03]`（P1）`WallpaperPopover.tsx` 增加 `StorageEvent` 反向监听。
   - `[T003 F-04]`（P1）对齐 `applyPresetTheme` 文案（标注「含壁纸」）与 `THEME_NONE` / 纯色模式对称性，为 `resetPresetThemes` 增加两步确认。
   - `[T003 F-05]`（P1）`WallpaperWorkshop.tsx` 在插件画廊已存在时避免重复渲染 `.wp-gallery-sec`。
   - P2：`WallpaperPopover.tsx` 与 `WallpaperWorkshop.tsx` 背景 URL 统一使用 `url(${JSON.stringify(...)})`；统一工坊遮罩文案为 `柔和 / 平衡 / 清晰`。
4. **T004（浮层 `z-index`、`Esc`、远程切换竞态与深色主题 Token，`29332bb7` + `16e64172` + `d5dfe9c9`）**：
   - `[T004 F-01]`（P1）修复全局浮层 `z-index` 层序：`.modal-back` `70`、`.palette-back`/`.bgt-panel` `72`、`.hitl-back` `75`、`.request-back` `78`、`.parallel-back` `80`。
   - `[T004 F-02]`（P1）`RequestDialog` 在 `danger: true` 时聚焦取消按钮，并以 `window` capture `Escape` 处理关闭。
   - `[T004 F-03]`（P1）`WorkspacePopover.selectRemoteProject` 与 `SessionList.newChatInProject` 增加防重锁、检查 `created.ok && created.id` 并显式报错（杜绝静默孤立会话与死 `.catch()`）、处理晚到回调与过滤归档会话。
   - `[T004 F-04]`（P1）移除 `HelpPanel.tsx` 重复的 `window` `Escape` 监听。
   - `[T004 F-05]`（P1）修复 `[data-theme='dark']` 下 `.md-inline-code` 与 `.prose` 硬编码浅色。
   - P2：`styles/chat.css` `--stop` 改用 `--danger`；`chrome.ts` 补齐 `--warn`；`CapabilitiesPopover.tsx` 外部点击白名单补 `.theme-select-menu` 并移除阻塞型 `stopPropagation`。

### Explicit Non-Goals & Preserved Invariants

- 不改变 `LastRunSummary` 形状（保持 `{ sessionId, outcome, elapsedMs }`）。
- 不修复或修改 `tui/src/feed/feed.ts:57` 既有的 `DocumentPort` TypeScript 编译错误（避免在 `tui/` 测试中触发 unrelated 类型改动）。
- 不修改 TUI host 后端的 `runner-support.ts` / `runner-tools.ts` 思考字段协议（`T002 F-01` 仅在桌面端做零破坏去重）。
- 不做跨文件大重构或无关代码格式化（遵守 `AGENTS.md` 模块隔离规则）。
- 不构建/修改 `desktop/agent-desktop/dist-dropin/` 产物的二进制打包（仅按任务范围验证源代码单测与 `vite build`）。

## 3. Acceptance Scenarios & Convergence Gates

1. **TUI Host 编辑截断重跑**：`POST /edit-resend` 对任意历史用户轮次（末尾或中间）正确截断内存 `history` / `blocks` 与落盘快照、替换文本并以 `suppressUserTurn: true` 发起新 run。
   - Verified by: `pnpm --filter @waw/tui test -- test/host-run-routes.test.ts test/edit-resend.test.ts test/feed-sessions.test.ts` -> exit `0`
2. **桌面端全部单测与构建**：Wave 1 与 Wave 2 全部新增/更新的单元测试与组件测试全数通过，且 `tsc --noEmit && vite build` 无新增类型或打包错误。
   - Verified by: `pnpm --dir desktop/agent-desktop test && pnpm --dir desktop/agent-desktop build` -> exit `0`
3. **模块边界检查**：不破坏仓库模块单向依赖与边界。
   - Verified by: `pnpm lint` -> exit `0`
