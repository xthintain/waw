# T009: `WorkspacePopover.selectRemoteProject` 与 `SessionList.newChatInProject` 并发/错误/归档修复

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Wave**: `2`
- **Depends On**: `T006`
- **Audit Findings**: `[T004 F-03]` (`selectRemoteProject` 无防重、死 `.catch()`、静默孤立会话、晚到回调强切/误关、未过滤归档会话) & `[T004 P2]` (`SessionList.newChatInProject` 同源缺陷)

## Goal

修复 `WorkspacePopover.selectRemoteProject` 与 `SessionList.newChatInProject` 在连接 TUI Host 创建会话时的并发防重、静默失败建孤立会话、死 `.catch()`、晚到异步回调误关弹窗/强切会话，以及 `selectRemoteProject` 误选归档会话的问题。

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Plan reference: `/home/xthintain/gitRepo/waw/docx/desktop-changes-remediation/plan/PLAN.md`
- Dependency outputs from `T006`:
  - `reducer/sessions.ts` 的 `select-project` 已优先跳过归档会话
- Relevant files:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/workspace/WorkspacePopover.tsx` (lines 38-75, 110-135)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/sidebar/SessionList.tsx` (lines 114-135)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/workspace/workspace-hub.css` (inline error notice style)
  - 只读对照：`/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/agent/tui-host-api/session.ts` (`tuiNewSession` 返回 `{ ok: boolean; id?: string }`，永不 reject)

## Owned Paths (Strict Scope)

- Allowed to modify / create:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/workspace/WorkspacePopover.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/sidebar/SessionList.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/workspace/workspace-hub.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/workspace/remote-select-new-chat.test.tsx` (new)
- Forbidden / Non-goals:
  - **禁止**修改 `agent/tui-host-api/*`、`store/reducer/*`、`sidebar/RowMenu.tsx`。
  - **禁止**运行 `git commit` / `git push`。

## Preserved Invariants

- 离线 / Demo 模式（`!isTuiHostConnected()`）下，点远端节点或新建会话仍立即在前端创建本地会话并收起浮层。
- 不修改 `WorkspacePopover` 原有 `sidebar.*` `<UiSlot>` 挂载结构。

## Implementation Steps

1. **修复 `WorkspacePopover.tsx`**：
   - **归档会话过滤**：查找已有会话时仅匹配未归档会话：`const existing = state.sessions.find((session) => session.projectId === project.id && !session.archived)`。
   - **防重锁与挂载/浮层状态追踪**：
     - 增加 `pendingRemoteId` state（或 ref）以及 `mountedRef` / `openRef` / `reqSeqRef`；若 `pendingRemoteId` 非空，禁止并发触发第二次创建（同时在 `.workspace-remote-pill` 上设 `disabled={pendingRemoteId !== null}`）。
     - `useEffect` 追踪组件是否仍挂载及 `open` 是否仍为 `true`。
   - **消除死 `.catch()` 与静默孤立会话**：
     - `tuiNewSession({ projectId: project.id, title: '新会话' })` 返回 `{ ok, id }`；用 `try { const created = await tuiNewSession(...); ... } catch (err) { ... }` 并**严格检查 `if (!created.ok || !created.id)`**！
     - 当失败或未返回 `id` 时：**不再**创建仅存在于前端的孤立 UUID 会话、**不调用** `closePopover()`，而是在弹窗内展示明确错误提示 `remoteError`（如「创建远端会话失败，请确认 TUI host 连接正常」）。
   - **晚到回调保护**：
     - 若宿主已创建成功（`created.ok && created.id`），但请求返回时用户已关闭了当前 popover 或发起了更新的请求（`!openRef.current || reqSeqRef.current !== seq`）：仅用 `dispatch({ type: 'attach-session', session: local })` 保持会话列表同步而不抢夺当前焦点、不误关之后新打开的浮层；仅当仍打开且为最新请求时 `dispatch({ type: 'add-session', session: local })` 并 `closePopover()`。
   - **指针关闭细节**：将 `.holo-popover-backdrop` 的 `onMouseDown={() => closePopover()}` + `.workspace-popover` 的 `onMouseDown={(e) => e.stopPropagation()}` 改为仅在 backdrop `if (event.target === event.currentTarget) closePopover()`，避免阻断 `RowMenu` 内部/外部点击关闭。
2. **修复 `SessionList.tsx` (`newChatInProject`)**：
   - 增加 `pendingProjectRef`（或 state）防止双击项目菜单「新建对话」并发创建多个会话。
   - 改为 `async` + `try / catch` 并显式检查 `if (!created.ok || !created.id)`，失败时停止建孤立会话并向用户反馈错误（如在 `SessionList` 顶部显示可关闭的 inline 错误条，或通过 `confirmRequest` / 状态文本呈现）。
   - 追踪 `mountedRef` 与弹窗打开快照，避免晚到响应在组件卸载后或另起交互后强制关闭当前浮层。
3. **补充样式（`workspace-hub.css`）**：
   - 为 `.workspace-remote-error`（或 `.workspace-inline-err`）添加简洁紧凑的 `--danger` 报错样式。
4. **新增单测 `desktop/agent-desktop/src/overlays/workspace/remote-select-new-chat.test.tsx`**：
   - 覆盖：全部历史会话均已归档时点击远程节点不再复用归档会话；连点两次远程节点仅发一次 `tuiNewSession`；`tuiNewSession` 返回 `{ ok: false }` 或 reject 时不建孤立会话、不关浮层并显示错误；请求返回前用户手动关闭浮层时，晚到回调仅 `attach-session` 不抢焦点不强关新浮层；`SessionList.newChatInProject` 并发防重与失败提示。

## Verification Gate

- `pnpm --dir desktop/agent-desktop test -- src/overlays/workspace/remote-select-new-chat.test.tsx` -> expected: exit `0`。
- `pnpm --dir desktop/agent-desktop build` -> expected: `tsc --noEmit && vite build` exit `0`。

## Blocker Policy

若发现 `WorkspacePopover` 单元测试因 `sidebar/*` 子组件依赖复杂全局 store 需要大量 stub，允许在 `remote-select-new-chat.test.tsx` 内局部 mock 子组件或 `useDesktop`，禁止修改 `sidebar/` 其他未拥有文件。

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
