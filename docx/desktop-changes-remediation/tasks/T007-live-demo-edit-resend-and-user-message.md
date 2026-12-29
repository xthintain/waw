# T007: Live & Demo `editAndResend` 联动与 `UserMessage` 编辑交互/焦点修复

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Wave**: `2`
- **Depends On**: `T001, T002`
- **Audit Findings**: `[T001 F1]` (Live `editAndResend` 调用 `/edit-resend`), `[T001 F2]` (Demo 重复用户气泡), `[T001 F3]` (历史附件不可重发提示), `[T001 F6]` (`UserMessage` `.user-edit-box` Esc 拦截与焦点回归), `[T001 P2]` (`canRegenerate` 排除仅含 `TaskNoticeCard`)

## Goal

将桌面端 `editAndResend` 接入 TUI Host `/edit-resend`（同时保留会话/工作区/模型同步与错误回退提示）、消除 Demo 模式重复用户气泡、在 `UserMessage` 修复非输入框焦点的 `Escape` 泄漏与退出焦点回归，并完善历史附件提示与 `canRegenerate` 判定。

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Plan reference: `/home/xthintain/gitRepo/waw/docx/desktop-changes-remediation/plan/PLAN.md`
- Dependency outputs from `T001` & `T002`:
  - `T001`：宿主 `POST /edit-resend` 接收 `{ sessionId, prompt, userTurnFromEnd, attachmentIds, ...target }`
  - `T002`：`desktop/agent-desktop/src/agent/tui-host-api/session.ts` 导出 `tuiEditAndResend`
- Relevant files:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/store/api-runs.ts` (lines 352-406: `editAndResend`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/UserMessage.tsx` (lines 1-145)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/Transcript.tsx` (lines 45-60, 180-210)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/turn-footer-edit.test.tsx` (lines 1-72)
  - 只读对照：`/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/fixtures.ts` (`stepsForDraft`) 与 `src/play.ts` (`playSteps`)

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/store/api-runs.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/UserMessage.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/Transcript.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/turn-footer-edit.test.tsx`
- Forbidden / Non-goals:
  - **禁止**修改 `fixtures.ts`、`play.ts`、`store/reducer/*`、`styles/turn-footer.css`、`agent/tui-host-api/session.ts`。
  - **禁止**运行 `git commit` / `git push`。

## Preserved Invariants

- 正常发送流程（`startTui` / `startDemo`）与 `regenerate()` 行为保持不变。
- 输入法组合键（`isComposing || keyCode === 229`）期间不触发 `Escape` 或 `Ctrl/Cmd+Enter`。

## Implementation Steps

1. **修复 `store/api-runs.ts` 的 `editAndResend`（`[T001 F1]` & `[T001 F2]`）**：
   - 在 dispatch `edit-user-message` 之前定位 `targetIdx = session.messages.findIndex((m) => m.id === messageId && m.role === 'user')`。
   - 计算 `userTurnFromEnd`：`session.messages.slice(targetIdx + 1).filter((m) => m.role === 'user').length`（0 表示最后一条用户消息，1 表示倒数第二条，与 `T001` 宿主协议严格对齐）。
   - **Demo 模式（`[T001 F2]`）**：调用 `startDemo(sessionId, stepsForDraft(text).filter((step) => step.type !== 'user'))`，避免在已保留的编辑气泡之后再追加一条相同用户气泡。
   - **Live 模式（`[T001 F1]`）**：
     - 保留 `bindWorkspace(sessionId, sessionId)`、`activateModel`、`syncActiveModelToHost`、`syncActiveReasoningToHost`。
     - 改为调用 `tuiEditAndResend(sessionId, { prompt: text, userTurnFromEnd, attachmentIds: (target.attachments ?? []).map((item) => item.id).filter(Boolean), target: runTargetFor(sessionId) })`（无需再单独 `tuiCancel(sessionId)` 导致宿主异步残留，因为宿主 `editAndResend` 内部会按 `regenerate` 模式 abort 并 `await` 旧 run 结算后再截断！）。
     - 若 `!res.ok`，还原状态并 `appendLocalNotice`（与 `regenerate` 一致；注意：`res.id && res.id !== sessionId` 时做 `rebase-session-id`）。
2. **修复 `main/UserMessage.tsx`（`[T001 F6]` & `[T001 F3]`）**：
   - 增加 `triggerRef = useRef<HTMLButtonElement>(null)` 绑定到 `.user-edit-trigger`。
   - 增加 `restoreFocusRef = useRef(false)`：点击「取消」或按 `Escape` 退出编辑态时置为 `true`，在 `useEffect([editing])` 中当 `!editing && restoreFocusRef.current` 时调用 `triggerRef.current?.focus()` 并复位（会话进入 `running` 被强制退出时不抢焦点）。
   - 将 `Escape` 键盘拦截从仅 `<textarea>` 移至外层 `<div className="user-edit-box" onKeyDown={...}>`：这样焦点位于「取消」或「保存并重发」按钮上时按 `Escape` 也会 `preventDefault() + stopPropagation() + cancel(true)`，不再冒泡到 `provider.tsx` 的全局 `window` listener！`<textarea>` 上保留 `Ctrl/Cmd+Enter` 提交逻辑（`isComposing` 守卫保留）。
   - **历史附件不可重发提示（`[T001 F3]`）**：增加可选 prop `droppedHistoryAttachments?: boolean`。为 `true` 且处于 `editing` 时，在 `.user-edit-actions` 或 `.user-edit-box` 内渲染一条清晰提示（例如 `历史附件无法随编辑重发，重发后将仅保留文本`）。
3. **更新 `main/Transcript.tsx`（`[T001 F3]` & `[T001 P2]`）**：
   - 计算 `canRegenerate` 时排除仅含后台任务回执（`TaskNoticeCard`）的会话：`!running && session.messages.some((m) => m.role === 'user' && !parseTaskNotice(m.text))`。
   - 传给 `<UserMessage>` `droppedHistoryAttachments={Boolean(message.attachments?.some((a) => !a.id))}`。
4. **扩充单测 `turn-footer-edit.test.tsx`**：
   - 覆盖 `UserMessage`：焦点在「取消」/「保存并重发」按钮上按 `Escape` 退出编辑且阻止冒泡、退出后焦点回到 `.user-edit-trigger`、`droppedHistoryAttachments` 提示展示、`isComposing` 不触发 `Esc`/提交。
   - 覆盖 `api-runs` 的 `editAndResend`：Demo 模式不重复派发 `user` action；Live 模式计算正确 `userTurnFromEnd`（包括编辑历史中间消息）并调用 `tuiEditAndResend`（Mock `tuiEditAndResend`）。

## Verification Gate

- `pnpm --dir desktop/agent-desktop test -- src/turn-footer-edit.test.tsx` -> expected: exit `0`。
- `pnpm --dir desktop/agent-desktop build` -> expected: `tsc --noEmit && vite build` exit `0`。

## Blocker Policy

若发现 `api-runs.ts` 的单元测试构造 `DesktopApiDeps` 缺少某个导出 helper，在 `turn-footer-edit.test.tsx` 内局部构造最小 deps stub，禁止越界修改 `store/api.ts`。

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
