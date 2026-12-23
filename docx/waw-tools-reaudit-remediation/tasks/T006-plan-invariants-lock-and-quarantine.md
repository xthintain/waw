# T006: `plan` Invariants, Tightened `planDir`, Locked Quarantine & Parity

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `T003`

## Goal

Fix `REAUDIT-09` (plan), `REAUDIT-10` (plan `cleared` flag parity), `REAUDIT-11`, `REAUDIT-19`, `REAUDIT-21`, `REAUDIT-23`, `REAUDIT-28`, `REAUDIT-29`, and `REAUDIT-32` (plan tests) across `native/waw-tools/src/tools/plan.rs` and `tui/src/plugins/plan/{store,service,tools}.ts` + tests.

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-reaudit-remediation\plan\PLAN.md`
- Relevant files:
  - `D:\workspace\waw\native\waw-tools\src\tools\plan.rs` (lines 1-798)
  - `D:\workspace\waw\tui\src\plugins\plan\store.ts` (lines 1-133)
  - `D:\workspace\waw\tui\src\plugins\plan\service.ts` (lines 1-188)
  - `D:\workspace\waw\tui\src\plugins\plan\tools.ts` (lines 1-331)
  - `D:\workspace\waw\tui\src\plugins\plan\store.test.ts` (lines 1-127)
  - `D:\workspace\waw\tui\test\native-plan-parity.test.ts` (lines 1-509)

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `D:\workspace\waw\native\waw-tools\src\tools\plan.rs`
  - `D:\workspace\waw\tui\src\plugins\plan\store.ts`
  - `D:\workspace\waw\tui\src\plugins\plan\service.ts`
  - `D:\workspace\waw\tui\src\plugins\plan\tools.ts`
  - `D:\workspace\waw\tui\src\plugins\plan\store.test.ts`
  - `D:\workspace\waw\tui\test\native-plan-parity.test.ts`
- Forbidden / Non-goals:
  - Do not modify `ToolDefinition` metadata (`name`, `description`, `usage`, `inputSchema`, `source`, `scope`, `category`) in `plan/tools.ts`.
  - Do not modify `session-file.ts`, `register.ts`, or `packages/plan-core/`.
  - Do not run `git commit` / `git push` or alter remotes.

## Implementation Steps

1. **Tighten `fence_plan_dir` / `fencePlanDir` & check intermediate symlinks (`REAUDIT-11`)**:
   - Both Rust `fence_plan_dir` (`plan.rs`) and TS `fencePlanDir` (`plan/store.ts`) must:
     - Reject empty/whitespace/NUL/absolute/drive/UNC/`..` paths.
     - Normalize `\` to `/` and require **strictly 3 path segments**: `[".waw", "plans", id]` where `id` matches `^[a-zA-Z0-9_-]{1,64}$` (so `.`, `.waw`, `.waw/plans`, `.waw/goals`, `src`, `.waw/plans/a/b` are ALL rejected!).
     - Check intermediate symlinks on `.waw`, `.waw/plans`, `.waw/plans/<id>`, and mirror targets `.waw/plans/<id>/meta.json` and `.waw/plans/<id>/todos.json` (via `reject_symlink_target` in Rust and `rejectSymlink` in TS), plus verify `.waw/plans/<id>` is not a regular file if it exists.
2. **Locked corrupt-file quarantine (`REAUDIT-09`)**:
   - In `plan.rs`: in `get()`, acquire `scoped_lock("plan", workspace, session_key(session))` AND `acquire_cross_lock(workspace, session)` before calling `read_plan_map(workspace, session, true)`.
   - In `plan/store.ts`: add `opts?: { locked?: boolean }` to `readPlan(workspaceRoot, id, opts)` passing `{ lockPath: sessionLockPath(workspaceRoot, 'plans', id), locked: opts?.locked }` to `readJsonQuarantining`. In `listPlans`, pass `{ lockPath: sessionLockPath(workspaceRoot, 'plans', sessionId) }`.
   - In `plan/service.ts`: pass `{ locked: true }` when `mutate` and `clear` call `readPlan` inside `serialized(...)` (which already holds `withLockFile`).
3. **Key write path by locked caller `session_key` (`REAUDIT-19`) & mirror ordering (`REAUDIT-21`) & absent `planDir` (`REAUDIT-28`)**:
   - In `plan.rs`: change `write_plan(workspace: &Path, session: Option<&str>, plan: &mut Map<String, Value>)` to use caller `session` (`session_key(session)`) for `plan_file_path`, NOT `map_str(plan, "sessionId")`! Also require non-empty string `planDir` (returning an error instead of skipping mirrors if missing, aligning with TS `plan/store.ts` `REAUDIT-28`).
   - In `plan/store.ts`: change `writePlan(workspaceRoot: string, plan: Plan, sessionId?: string)` to write to `planFilePath(workspaceRoot, sessionId ?? plan.sessionId)` (and in `plan/service.ts:commit` / `clear`, always pass `sessionId`).
   - In BOTH `plan.rs` (`write_plan`) and `plan/store.ts` (`writePlan`): validate `fencePlanDir` and write `meta.json` and `todos.json` **BEFORE** committing the authoritative session file `<sessionKey>.json` (`REAUDIT-21`), so a mirror write failure never mutates the session file out of sync.
4. **POSIX `/` separator for `planDir` (`REAUDIT-23`)**:
   - In `plan.rs`: `let plan_dir = format!(".waw/plans/{id}");` (instead of `Path::new(".waw").join("plans").join(&id)`).
   - In `plan/service.ts`: use `posix.join('.waw', 'plans', id)` (i.e. `` `.waw/plans/${id}` ``) instead of `join('.waw', 'plans', id)`.
5. **Runtime `status` validation on `update_todo` (`REAUDIT-29`)**:
   - In `plan/tools.ts` (`cmd::plan::update_todo` handler) and `plan.rs` (`update_todo`): if `args.status` is provided (non-empty/non-undefined), validate it is one of `'pending' | 'in_progress' | 'completed' | 'skipped'`; otherwise return `jsonResult({ error: ... }, true)` / `json_err(...)` with the exact same error message (e.g. `invalid todo status: ${raw} (use pending|in_progress|completed|skipped)`).
6. **Accurate `cleared` flag on `cmd::plan::clear` (`REAUDIT-10`)**:
   - In `plan/service.ts:clear`: if `!plan || plan.status === 'cleared'`, return `{ ok: true, plan: null, cleared: false }` without writing or calling `onChange`; when an active/done/paused plan was cleared, return `{ ok: true, plan: null, cleared: true }`.
   - In `plan/tools.ts` (`cmd::plan::clear`): return `jsonResult({ ok: true, plan: null, cleared: result.cleared !== false })`.
   - In `plan.rs:clear`: only mark `"cleared"` and call `write_plan` when `read_plan_map` finds an existing plan whose `status` is not `"cleared"`; return `"cleared": true` if cleared, `"cleared": false` if no-op!
7. **Tests (`REAUDIT-32`)**:
   - In `plan.rs` & `plan/store.test.ts`: test `fence_plan_dir`/`fencePlanDir` rejecting `.`, `.waw`, `.waw/plans`, `.waw/goals`, `src`, `.waw/plans/a/b`, and intermediate symlinks (`.waw`, `.waw/plans`); test mirror failure leaving session file untouched; test `writePlan` using caller `sessionKey` even if JSON `plan.sessionId` differs; test `readPlan` locked quarantine.
   - In `native-plan-parity.test.ts`: test `cmd::plan::clear` returning `cleared: false` on no-op and `cleared: true` after `create`, invalid `update_todo` `status` parity, and POSIX `planDir` (`/`).

## Verification Gate

- `cargo test --manifest-path D:\workspace\waw\native\waw-tools\Cargo.toml plan` -> expected: exit `0`.
- `cargo build --release --manifest-path D:\workspace\waw\native\waw-tools\Cargo.toml; $env:WAW_TOOLS_BIN='D:\workspace\waw\native\waw-tools\target\release\waw-tools.exe'; pnpm.cmd --filter @waw/tui test -- src/plugins/plan/store.test.ts test/native-plan-parity.test.ts; Remove-Item Env:WAW_TOOLS_BIN -ErrorAction SilentlyContinue` -> expected: exit `0`.

## Blocker Policy

If blocked by missing dependencies or failures outside owned paths, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths (or `none`)
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
