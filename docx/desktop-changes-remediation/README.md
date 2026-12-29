# `desktop/agent-desktop` 审计发现分波次修复（Remediation）

- **Status**: `DONE` (All 9 tasks `T001`–`T009` verified — see [runs/2026-12-29T02-14-50/VERIFY.md](./runs/2026-12-29T02-14-50/VERIFY.md))
- **Tier 1 (Plan & Verify)**: Main conversation model
- **Tier 2 (Doc & Task Author)**: `Gemini Hydrogen (High)`
- **Tier 3 (Atomic Executor)**: `Gemini Helium (High)`
- **Execution Mode**: `wave-subagents`（Wave 1 全并行 5 个互不重叠任务 → Wave 2 全并行 4 个互不重叠任务）
- **Created**: `2026-12-29`
- **Input Audit**: [VERIFY.md](../desktop-changes-code-review/runs/2026-12-29T01-48-30/VERIFY.md)

## 覆盖范围

本轮修复覆盖上一轮 Code Review 审计汇总的全部 **2 个 P0 + 17 个 P1** 及紧邻同文件的关键 **P2** 缺陷，拆分为 2 个 Wave 共 9 个原子任务；同一 Wave 内所有任务的 `ownedPaths` 100% 严格互不重叠。

## Directory Map

- [plan/SPEC.md](./plan/SPEC.md) — 修复目标、范围、非目标、保留不变量与可观测验收门禁
- [plan/PLAN.md](./plan/PLAN.md) — 跨端契约、技术设计、共享文件单一归属矩阵与两波次 DAG
- [tasks/INDEX.md](./tasks/INDEX.md) — 9 个原子任务总表（Wave / 依赖 / 严格 `ownedPaths` / 状态）
- [tasks/T001-host-edit-resend-endpoint.md](./tasks/T001-host-edit-resend-endpoint.md) — Wave 1 · TUI Host `/edit-resend` 端点与历史截断重跑
- [tasks/T002-desktop-contracts-timers-meta.md](./tasks/T002-desktop-contracts-timers-meta.md) — Wave 1 · 桌面端类型契约、`startedAt`/`endedAt` 透传与持久化存储
- [tasks/T003-wallpaper-popover-workshop-fixes.md](./tasks/T003-wallpaper-popover-workshop-fixes.md) — Wave 1 · 壁纸弹窗/工坊 `local-` 前缀、下拉阻断、双向同步与去重
- [tasks/T004-theme-tokens-contrast-chrome.md](./tasks/T004-theme-tokens-contrast-chrome.md) — Wave 1 · 深色主题可读性、`--accent-ink`/`--warn`/`--danger` 与壁纸 `chrome.ts` 修复
- [tasks/T005-overlays-zindex-esc-focus.md](./tasks/T005-overlays-zindex-esc-focus.md) — Wave 1 · 浮层 `z-index` 层序、`RequestDialog`/`HelpPanel` Esc 与焦点修复
- [tasks/T006-run-meta-lifecycle-and-attachments.md](./tasks/T006-run-meta-lifecycle-and-attachments.md) — Wave 2 · `lastRunMetaBySession` 生命周期/持久化与历史附件清理
- [tasks/T007-live-demo-edit-resend-and-user-message.md](./tasks/T007-live-demo-edit-resend-and-user-message.md) — Wave 2 · Live/Demo `editAndResend` 联动与 `UserMessage` Esc/焦点修复
- [tasks/T008-thinking-dedup-and-card-timers.md](./tasks/T008-thinking-dedup-and-card-timers.md) — Wave 2 · 思考卡 `1 + N` 去重、工具计时恢复与减弱动效规则
- [tasks/T009-remote-project-and-new-chat-race.md](./tasks/T009-remote-project-and-new-chat-race.md) — Wave 2 · 远端项目切换与新建会话并发防重/报错/归档过滤
- [runs/](./runs/) — 留空由 Tier 1 归档执行报告与最终复核 `VERIFY.md`
