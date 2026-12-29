# T002: 桌面端基础类型、Action、Clock/Timer 共享字段与 `tui-feed-map` 透传

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Wave**: `1`
- **Depends On**: `-`
- **Audit Findings**: `[T001 F1]` (桌面端 API 客户端), `[T001 F4]` (`endedAt` 透传与持久化存储), `[T002 F-03]` (`ToolCard.startedAt`), `[T001 P2]` (`run-clock-format` 未来时钟容错)

## Goal

补齐桌面端契约与传输层：新增 `tuiEditAndResend` 客户端方法、在 `ToolCard` 增加 `startedAt?: number`、在 `tui-feed-map` 透传宿主 `run_timing.endedAt`、新建 `lastRunMetaBySession` 的 `localStorage` 存储 helper，并修正 `formatTurnEndedAt` 的未来时间容错。

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Plan reference: `/home/xthintain/gitRepo/waw/docx/desktop-changes-remediation/plan/PLAN.md`
- Relevant files:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/types.ts` (lines 52-91: `ToolCard`; lines 313-321: `LastRunSummary`; line 393: `lastRunMetaBySession`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/agent/tui-types.ts` (`TuiAgentEvent` `run_timing` 定义)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/agent/tui-host-api/session.ts` (lines 72-82: `tuiRegenerate`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/agent/tui-feed-map.ts` (lines 253-256: `run_timing`; lines 520-560: `ToolCard` 构造)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/agent/tui-history.ts` (lines 130-210: 历史块恢复 `ToolCard`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/store/actions.ts` (lines 177-182: `run-timing` / `run-outcome`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/lib/run-clock-format.ts` (lines 48-61: `formatTurnEndedAt`)
  - 参考实现模式：`/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/llm/session-models.ts`（`localStorage` 读写与 `prune`）

## Owned Paths (Strict Scope)

- Allowed to modify / create:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/types.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/agent/tui-types.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/agent/tui-host-api/session.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/agent/tui-feed-map.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/agent/tui-history.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/store/actions.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/lib/run-meta-store.ts` (new)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/lib/run-clock-format.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/agent/tui-host-api.test.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/agent/tui-feed-map.test.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/lib/run-clock-format.test.ts`
- Forbidden / Non-goals:
  - **禁止**修改 `store/reducer/*`、`store/state.ts`、`store/provider.tsx`、`store/api-runs.ts`、`main/*`（均留给 Wave 2）。
  - **禁止**修改 `LastRunSummary` 形状（必须保持 `{ sessionId, outcome, elapsedMs }`）。
  - **禁止**运行 `git commit` / `git push`。

## Preserved Invariants

- `LastRunSummary` 类型保持 `{ sessionId: string; outcome: RunOutcome; elapsedMs: number | null }`。
- `tuiRun` / `tuiRegenerate` 签名与请求体完全保持不变。
- `formatTurnEndedAt` 对「2 天以内 `MM-DD HH:mm` / 超过 2 天 `YYYY-MM-DD`」既有契约保持不变，仅补充 `endedAt > now`（或负差）时仍合理展示（`MM-DD HH:mm` 而非误判或空白）。
- `lib/run-meta-store.ts` 作为纯 `lib/` 模块，不得 import `store/*` 或 `components/*`。

## Implementation Steps

1. **`types.ts` 与 `tui-types.ts`**：
   - 在 `ToolCard` (`types.ts`) 增加可选字段 `startedAt?: number`（仅对实时运行的工具记录开始时间戳，历史工具可为空）。
   - 定义导出类型 `RunMetaEntry = { elapsedMs: number | null; endedAt: number }`（可供 `AppState.lastRunMetaBySession` 与 `run-meta-store.ts` 共用）。
   - 核实 `tui-types.ts` 中 `TuiAgentEvent` 的 `run_timing` 分支包含 `endedAt?: string`。
2. **`agent/tui-host-api/session.ts`**：
   - 在 `tuiRegenerate` 旁新增 `tuiEditAndResend`：
     ```ts
     export async function tuiEditAndResend(
       sessionId: string,
       opts: {
         prompt: string
         userTurnFromEnd: number
         attachmentIds?: string[]
         target?: TuiRunTarget
       },
     ): Promise<{ ok: boolean; id?: string; message?: string; status?: number }>
     ```
     向 `POST /edit-resend` 发送 `{ sessionId, prompt: opts.prompt, userTurnFromEnd: opts.userTurnFromEnd, ...(opts.attachmentIds?.length ? { attachmentIds: opts.attachmentIds } : {}), ...opts.target }`（注意从 `tui-host-transport` 复用 `post` 或按需检查响应，保持与 `tuiRegenerate` 同风格）。
3. **`store/actions.ts` 与 `agent/tui-feed-map.ts` / `tui-history.ts`**：
   - `actions.ts`：`{ type: 'run-timing'; sessionId: string; elapsedMs: number; endedAt?: number }`。
   - `tui-feed-map.ts`：
     - `case 'run_timing'`：解析 `const parsedEnd = event.endedAt ? Date.parse(event.endedAt) : NaN`，仅当 `Number.isFinite(parsedEnd) && parsedEnd > 0` 时传 `endedAt: parsedEnd`。
     - `case 'tool'` 且 `block.status === 'run'` 时在构造的 `ToolCard` 中写入 `startedAt: Date.now()`。
   - `tui-history.ts`：仅当需要且字段存在时透传（历史回放默认无真实 wall-clock `startedAt`，保持 `undefined` 以免误报 0s/虚假耗时，仅对实时块不做假造）。
4. **新建 `desktop/agent-desktop/src/lib/run-meta-store.ts`**：
   - 定义 `RUN_META_KEY = 'waw:desktop:run-meta'`，上限 `MAX_RUN_META_ENTRIES = 200`。
   - 提供 `readRunMetaMap()`（安全 JSON parse，过滤无效条目）、`writeRunMetaMap(map)`（按最近 `endedAt` 截断并容错写入 `localStorage`）、`pruneRunMetaMap(map, validSessionIds)`。
5. **修正 `lib/run-clock-format.ts`**：
   - 在 `formatTurnEndedAt(endedAt, now = Date.now())` 中确认当 `endedAt > now` 时 `now - endedAt < 0`，不落入 `now - endedAt > TWO_DAYS_MS`，同时检查若年份与 `new Date(now).getFullYear()` 不同时可安全展示（至少保证未来时间戳不崩溃且与 `MM-DD HH:mm` 一致）。
6. **测试**：
   - 在 `tui-host-api.test.ts`、`tui-feed-map.test.ts`、`run-clock-format.test.ts` 补齐 `tuiEditAndResend` 请求体、`run_timing.endedAt` 解析与 `ToolCard.startedAt` 写入、`formatTurnEndedAt` 边界与 `run-meta-store`（可随 `run-clock-format.test.ts` 或新建 `lib/run-meta-store.test.ts`）测试。

## Verification Gate

- `pnpm --dir desktop/agent-desktop test -- src/agent/tui-host-api.test.ts src/agent/tui-feed-map.test.ts src/lib/run-clock-format.test.ts` -> expected: exit `0`。
- `pnpm --dir desktop/agent-desktop build` -> expected: `tsc --noEmit && vite build` exit `0`。

## Blocker Policy

若发现 `tui-feed-map.ts` 或 `types.ts` 变更影响未在 `ownedPaths` 内的上游调用方编译报错，停止并报告 exact error。

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
