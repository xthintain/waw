# T001: TUI Host `/edit-resend` 端点与会话历史截断重跑

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Wave**: `1`
- **Depends On**: `-`
- **Audit Findings**: `[T001 F1]` (P0 · 宿主历史未截断与缺 `suppressUserTurn`)

## Goal

在 TUI Host 侧新增向后兼容的 `POST /edit-resend` 端点及 `Feed.editAndResend` 实现，支持按末尾起算的用户轮次索引截断内存 `history` 与 `blocks`、更新目标用户消息文本并以 `suppressUserTurn: true` 发起重跑。

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Plan reference: `/home/xthintain/gitRepo/waw/docx/desktop-changes-remediation/plan/PLAN.md`
- Relevant files:
  - `/home/xthintain/gitRepo/waw/tui/src/feed/session-turn.ts` (lines 38-52: `trimToLastUserTurn`, `trimBlocksToLastUserTurn`)
  - `/home/xthintain/gitRepo/waw/tui/src/feed/types.ts` (lines 527-534: `regenerate?` on `Feed`)
  - `/home/xthintain/gitRepo/waw/tui/src/feed/api-session.ts` (lines 541-576: `regenerate` 实现，含中止运行中回合、截断、递增 `historyVersion`、清 `checkpoint`、`suppressUserTurn: true`)
  - `/home/xthintain/gitRepo/waw/tui/src/host/run-routes.ts` (lines 387-424: `POST /regenerate` 路由与校验)
  - `/home/xthintain/gitRepo/waw/tui/test/host-run-routes.test.ts` (lines 1-140: `/run` 与 `/regenerate` HTTP 路由测试)

## Owned Paths (Strict Scope)

- Allowed to modify / create:
  - `/home/xthintain/gitRepo/waw/tui/src/feed/session-turn.ts`
  - `/home/xthintain/gitRepo/waw/tui/src/feed/types.ts`
  - `/home/xthintain/gitRepo/waw/tui/src/feed/api-session.ts`
  - `/home/xthintain/gitRepo/waw/tui/src/host/run-routes.ts`
  - `/home/xthintain/gitRepo/waw/tui/test/host-run-routes.test.ts`
  - `/home/xthintain/gitRepo/waw/tui/test/edit-resend.test.ts` (new)
- Forbidden / Non-goals:
  - **禁止**修改 `/home/xthintain/gitRepo/waw/tui/src/feed/feed.ts`（尤其不要动第 57 行的既有 `DocumentPort` TS 错误）。
  - **禁止**修改现有 `POST /run` 与 `POST /regenerate` 的对外契约或行为。
  - **禁止**修改 `desktop/` 下任何文件；**禁止**运行 `git commit` / `git push`。

## Preserved Invariants

- `Feed.editAndResend` 必须是可选方法（`editAndResend?(...)`），确保所有既有 test harness 的 `Partial<Feed>` 零破坏。
- `trimToLastUserTurn` 与 `trimBlocksToLastUserTurn` 的签名和行为保持完全兼容（可通过 `userTurnFromEnd = 0` 复用统一 helper，禁止复制循环逻辑）。
- 修改目标用户消息文本时，保留该消息原有的多模态附件分片（`LlmMessage.content` 若为数组，替换/更新 text part，保留 image/非 text part）和 `StreamBlock.attachments`。

## Implementation Steps

1. **扩展 `tui/src/feed/session-turn.ts`**：
   - 新增辅助函数 `replaceUserMessageText(message: LlmMessage, text: string): LlmMessage`：若 `typeof message.content === 'string'` 则返回 `{ ...message, content: text }`；若为数组，保留非 `text` 分片并把文本分片替换为单个 `{ type: 'text', text }`。
   - 新增 `trimToUserTurnFromEnd(messages: LlmMessage[], fromEnd: number, newText?: string): LlmMessage[] | null`：从后向前数第 `fromEnd`（0-based）个 `role === 'user'` 消息；越界或 `fromEnd < 0` 或非整数返回 `null`；截断为 `messages.slice(0, idx + 1)`，若传入 `newText` 则更新末项文本。`trimToLastUserTurn` 直接委托 `trimToUserTurnFromEnd(messages, 0)`。
   - 新增 `trimBlocksToUserTurnFromEnd(blocks: StreamBlock[], fromEnd: number, newText?: string): StreamBlock[]`：从后向前数第 `fromEnd`（0-based）个 `kind === 'user'` block，截断为 `blocks.slice(0, idx + 1)`，若传入 `newText` 则替换末项 `text`（保留 `attachments`）。`trimBlocksToLastUserTurn` 直接委托 `trimBlocksToUserTurnFromEnd(blocks, 0)`。
2. **扩展 `tui/src/feed/types.ts`**：
   - 定义 `EditResendOptions = RunOptions & { prompt: string; userTurnFromEnd: number }`（或独立字段 + `RunOptions`）。
   - 在 `Feed` 接口中 `regenerate?` 旁边增加可选方法：`editAndResend?(sessionId: string | undefined, opts: EditResendOptions): Promise<RegenerateOutcome>`。
3. **实现 `tui/src/feed/api-session.ts`**：
   - 在 `sessionApi(ctx)` 的返回类型 `Pick<Feed, ...>` 与实现对象中新增 `async editAndResend(sessionId, opts)`。
   - 复用与 `regenerate` 相同的会话加载、中止旧 run 并等待 `state.done`（2s 上限）的逻辑（提取局部 helper 避免在 `api-session.ts` 内重复这段 abort-and-settle 逻辑）。
   - 校验 `const prompt = opts.prompt.trim()` 非空及 `Number.isInteger(opts.userTurnFromEnd) && opts.userTurnFromEnd >= 0`；调用 `trimToUserTurnFromEnd(state.history, opts.userTurnFromEnd, prompt)`，若为 `null` 返回 `'nothing'`。
   - 同步截断 `state.blocks = trimBlocksToUserTurnFromEnd(state.blocks, opts.userTurnFromEnd, prompt)`，设置 `state.history = trimmed`、`state.historyVersion += 1`、`state.checkpoint = null`。
   - **持久化截断后快照（关键）**：若新 run 马上被用户取消或失败，不能让旧分支重新在磁盘复活，立即通过 `ctx.api.writeSessionFile` 或 `ctx.api.run(prompt, { ...opts, sessionId: id, suppressUserTurn: true })` 发起新 run（与 `regenerate` 一致，注意不要把 `userTurnFromEnd`/`prompt` 当成多余未知字段透传污染）。
4. **新增 `POST /edit-resend` 路由（`tui/src/host/run-routes.ts`）**：
   - `handleRunRoutes` 顶部已有 `if (opts.loopback === false)` 403 守卫，在该函数内处理 `req.method === 'POST' && path === '/edit-resend'`。
   - 校验 `prompt`（非空 string，否则 400）、`userTurnFromEnd`（非负整数，缺省可设为 `0`，非法类型返回 400）、`baseUrlNeedsApiKey(body)`（400）。
   - 若 `!feed.editAndResend`，返回 `501 { ok: false, message: 'edit-resend unavailable' }`；调用 `feed.editAndResend(sessionId, ...)`，若返回 `'nothing'` 返回 `409 { ok: false, message: 'target user turn not found' }`，成功返回 `200 { ok: true, ...(id ? { id } : {}) }`。
5. **补充单测**：
   - 在 `tui/test/host-run-routes.test.ts` 覆盖 `POST /edit-resend` 的 400/409/200 及 `baseUrl` 校验。
   - 新建 `tui/test/edit-resend.test.ts` 测试 `trimToUserTurnFromEnd` / `trimBlocksToUserTurnFromEnd`（含末轮、中间历史轮次、多模态文本替换保留图片分片、越界返回 `null`）以及 `sessionApi` 的 `editAndResend` 截断与 `suppressUserTurn: true` 调起。

## Verification Gate

- `pnpm --filter @waw/tui test -- test/host-run-routes.test.ts test/edit-resend.test.ts test/feed-sessions.test.ts` -> expected: exit `0`，所有用例通过。
- 注意：不要把 `tui/src/feed/feed.ts:57` 既有的 `DocumentPort` 类型错误纳入阻断；针对新建/修改文件单独检查无语法与逻辑错误。

## Blocker Policy

如果 `tui/` 测试运行因环境变量或依赖缺失无法启动，立即停止并返回 `STATUS: BLOCKED` 及完整命令输出。

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
