# T001–T009 Remediation 独立验证报告（`VERIFY.md`）

- **Date**: `2026-12-29`
- **Waves**: Wave 1 (`T001`–`T005`, parallel) → Wave 2 (`T006`–`T009`, parallel)
- **Executor**: `Gemini Helium (High)` × 9
- **Doc Author**: `Gemini Hydrogen (High)`
- **Verifier**: Main conversation model (Tier 1)

## 验证门禁结果

| 门禁                                                                                                                      | 结果                                                    |
| :------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------ |
| `pnpm --dir desktop/agent-desktop build`                                                                                  | `exit 0` (`tsc --noEmit && vite build`)                 |
| `pnpm --dir desktop/agent-desktop test`                                                                                   | `exit 0`（全量通过，含 6 个新增测试文件）               |
| `pnpm --filter @waw/tui exec vitest run test/host-run-routes.test.ts test/edit-resend.test.ts test/feed-sessions.test.ts` | `exit 0`（3/3 files, 31/31 tests）                      |
| `pnpm lint`                                                                                                               | `exit 0`（ESLint + 边界检查 1753 文件，基线 0，新增 0） |

## 变更范围

- 48 个已跟踪文件修改（`+1594 / -267`）+ 6 个新增单测文件 + 1 个新增纯工具模块 `desktop/agent-desktop/src/lib/run-meta-store.ts` + 本审计修复文档目录。
- 严格遵循 `ownedPaths`，无越界修改，未触碰既有 `tui/src/feed/feed.ts:57` `DocumentPort` 错误。

## 已修复问题总览

- **2 × P0**：
  - `T001` + `T007`: Live `editAndResend` 接入新增 `POST /edit-resend`（按 `userTurnFromEnd` 截断宿主历史与块并保留多模态/附件）；Demo `editAndResend` 过滤首步 `user` 避免重复气泡。
- **17 × P1**：
  - `T002` + `T008`: `ResponseCard` → `ToolBatch` → `ToolRow` 去重同轮思考（消除 `1+N` 重复渲染）；`ToolCard.startedAt` 持久化计时 + `visibilitychange` 刷新；`chrome.ts` 同步 `ambient` 思考卡左边框与淡底。
  - `T003`: `WallpaperPopover` 修正 `local-` 前缀、移除 `stopPropagation`、补充 `StorageEvent` 监听、纯色/预设语义对齐、`resetPresetThemes` 两步确认、`WallpaperWorkshop` 去重双画廊、`url(${JSON.stringify(...)})` 转义。
  - `T004`: `--accent-ink` 补齐（深色与壁纸主题对比度修复）、`.md-inline-code` / `.prose` 修复纯深色可读性、`--stop` → `--danger`、`chrome.ts` 补 `--warn`。
  - `T005`: 浮层 `z-index` 层序重构（70 < 72 < 75 < 78 < 80）、`RequestDialog` 危险确认聚焦取消按钮 + capture `Escape`、`HelpPanel` 移除重复 `window` `Escape`、`CapabilitiesPopover` `.theme-select-menu` 护栏。
  - `T006` + `T007`: `lastRunMetaBySession` 持久化、解析宿主真实 `endedAt`、防跨轮次泄漏、覆盖 `host-restart`/`host-lost` 后台会话、联动 `delete-session`/`clear-transcript`/`rebase-session-id`/`edit-user-message`；历史附件空 ID 过滤与 UI 提示；`UserMessage` 容器级 `Esc` 与焦点回归；`canRegenerate` 排 `TaskNoticeCard`。
  - `T009`: `WorkspacePopover.selectRemoteProject` 与 `SessionList.newChatInProject` 防并发重入、显式校验失败不再建孤立会话、晚到回调仅 `attach-session` 不抢焦点不误关浮层、过滤归档会话。
