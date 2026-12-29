# T006: `lastRunMetaBySession` 生命周期与持久化、历史附件清理及 `select-project` 归档优先跳过

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Wave**: `2`
- **Depends On**: `T002`
- **Audit Findings**: `[T001 F3]` (reducer 清理不可重发附件), `[T001 F4]` (`lastRunMetaBySession` 生命周期/持久化/后台会话/清理迁移), `[T004 F-03]` (`select-project` 优先跳过归档会话)

## Goal

完善 `lastRunMetaBySession` 的完整生命周期（接收宿主 `endedAt`、持久化至 `localStorage`、禁止跨轮次泄漏旧 `elapsedMs`、补齐后台会话与增删改 ID 清理迁移），并在 `edit-user-message` 清理不可重发的空 ID 历史附件，以及在 `select-project` 优先选中未归档会话。

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Plan reference: `/home/xthintain/gitRepo/waw/docx/desktop-changes-remediation/plan/PLAN.md`
- Dependency outputs from `T002`:
  - `desktop/agent-desktop/src/store/actions.ts` (`run-timing` 新增 `endedAt?: number`)
  - `desktop/agent-desktop/src/lib/run-meta-store.ts` (`readRunMetaMap`, `writeRunMetaMap`, `pruneRunMetaMap`)
- Relevant files:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/store/state.ts` (lines 40-62: `initialState()`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/store/reducer/runs.ts` (lines 55-120, 127-205, 290-334)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/store/reducer/transcript.ts` (lines 61-82: `clear-transcript`; lines 173-184: `edit-user-message`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/store/reducer/sessions.ts` (lines 74-82: `select-project`; lines 104-122: `delete-session`; lines 171-186: `delete-project`; lines 226-285: `rebase-session-id`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/store/provider.tsx` (lines 520-545: `hydrate` / `lastRunMetaBySession` 同步持久化)

## Owned Paths (Strict Scope)

- Allowed to modify / create:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/store/state.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/store/reducer/runs.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/store/reducer/transcript.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/store/reducer/sessions.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/store/provider.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/store/run-meta-lifecycle.test.ts` (new)
- Forbidden / Non-goals:
  - **禁止**修改 `LastRunSummary` 形状（保持 `{ sessionId, outcome, elapsedMs }`）。
  - **禁止**修改 `store/api-runs.ts` 或 `main/*`（属于 `T007`/`T008`）或 `overlays/workspace/*`（属于 `T009`）。
  - **禁止**运行 `git commit` / `git push`。

## Preserved Invariants

- 既有 `reducer.test.ts`、`store-run-state.test.ts`、`host-restart.test.ts`、`store/session-project.test.ts` 行为兼容。
- 禁止在 `runs.ts`、`transcript.ts`、`sessions.ts` 中直接调用 `localStorage`（reducer 保持纯函数，持久化写入统一在 `provider.tsx` effect 与 `state.ts` 初始化中调用 `run-meta-store.ts`）。

## Implementation Steps

1. **初始化读取（`store/state.ts`）**：
   - 在 `initialState()` 中通过 `readRunMetaMap()` 填充 `lastRunMetaBySession`。
2. **修复 `store/reducer/runs.ts`**：
   - `host-restart`：将 `lastRunMetaBySession` 的记录扩展到 `affected` 集合中的**全部**会话（不仅 `activeSessionId`），每项写 `{ elapsedMs: null, endedAt: Date.now() }`。
   - `host-lost`：将 `lastRunMetaBySession` 的记录扩展到 `owners` 集合中的**全部**会话，每项写 `{ elapsedMs: null, endedAt: Date.now() }`。
   - `running` (`action.running === true` 且 `fresh`)：清除当前会话在 `lastRunMetaBySession` 中的旧条目（防止新回合中途异常结束时泄漏上一轮 `elapsedMs`）。
   - `running` (`action.running === false`)：若该会话在 `runsBySession[owner]` 中存在且本轮没有更晚的 `lastRunMetaBySession[owner]`（如本地 `cancel()` 未走 `run-outcome`），或作为兜底：保留在 `run-timing` / `run-outcome` 写入的数据，若 `lastRunMetaBySession[owner]` 不存在则可写入 `{ elapsedMs: null, endedAt: Date.now() }`（注意不覆盖同轮 `run-timing` / `run-outcome` 已写入的 `elapsedMs`！）。
   - `run-timing`：使用 `endedAt: action.endedAt ?? Date.now()`。
   - `run-outcome`：**删除**第 325 行 `?? state.lastRunMetaBySession?.[action.sessionId]?.elapsedMs` 的跨轮回退，仅使用本轮 `same ? prev.elapsedMs : null`！
3. **修复 `store/reducer/transcript.ts`**：
   - `clear-transcript`：同步从 `lastRunMetaBySession` 删除 `action.sessionId`。
   - `edit-user-message`：
     - 对被编辑消息的 `attachments` 过滤掉空 id（`item.id.length > 0`），过滤后若为空则移除 `attachments` 属性，避免前端芯片保留而宿主未收到附件。
     - 同步清除该 `sessionId` 的陈旧 `lastRunMetaBySession[action.sessionId]`（新分支尚未结束）。
4. **修复 `store/reducer/sessions.ts`**：
   - `select-project`：优先选择 `!item.archived` 的会话：`state.sessions.find((item) => item.projectId === action.id && !item.archived) ?? state.sessions.find((item) => item.projectId === action.id)`。
   - `delete-session`：从 `lastRunMetaBySession` 删除 `action.id`。
   - `delete-project`：从 `lastRunMetaBySession` 删除属于该项目（`removedIds`）的全部会话条目。
   - `rebase-session-id`：把 `lastRunMetaBySession[action.fromId]` 迁移到 `action.toId`（若目标已有记录则丢弃旧占位符 key）。
5. **同步持久化（`store/provider.tsx`）**：
   - 监听 `state.lastRunMetaBySession` 变化写入 `writeRunMetaMap(...)`；在 `hydrate` 完成（`sessions` 列表来自真实宿主）时调用 `pruneRunMetaMap` 清理已不存在的会话 ID。
6. **新增测试 `desktop/agent-desktop/src/store/run-meta-lifecycle.test.ts`**：
   - 覆盖：`run-timing` 使用 `action.endedAt`；`running: true` 清除旧轮 `elapsedMs` 且 `run-outcome` 不泄漏旧轮耗时；`host-restart`/`host-lost` 为后台会话写入 `lastRunMetaBySession`；`delete-session`/`delete-project`/`clear-transcript`/`rebase-session-id` 清理与迁移；`edit-user-message` 过滤 `id: ''` 历史附件；`select-project` 跳过归档会话；`run-meta-store` 持久化往返。

## Verification Gate

- `pnpm --dir desktop/agent-desktop test -- src/store/run-meta-lifecycle.test.ts src/store/reducer.test.ts src/store-run-state.test.ts src/store/host-restart.test.ts src/store/session-project.test.ts` -> expected: exit `0`。
- `pnpm --dir desktop/agent-desktop build` -> expected: `tsc --noEmit && vite build` exit `0`。

## Blocker Policy

若发现 `store/reducer/sessions.ts` 的 `select-project` 在某些现有单测中预期选中归档会话，立即核实具体用例并回报。

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
