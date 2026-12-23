# T001: Lens A — Cross-Process Locks, Atomicity & State Concurrency Audit

- **Mode**: `READ-ONLY`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `research`
- **Workspace**: `inherit`
- **Depends On**: `-`

## Goal

Produce a strictly read-only, line-cited audit report covering cross-process locking, atomic file writes, stale-lock eviction, and state concurrency across `file_atomic.rs`, `plan.rs`, `goal.rs`, and TS `session-file.ts` / `plan/*` / `goal/store.ts` after commit `98cda141`.

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-reaudit\plan\PLAN.md`
- Prior audit reference: `D:\workspace\waw\CLAUDE-GAP-AUDIT-20261218-013129\GAP-AUDIT-REPORT.md` (`WAW-AUDIT-02`, `WAW-AUDIT-06`, `WAW-AUDIT-09`)
- Relevant files:
  - `D:\workspace\waw\native\waw-tools\src\tools\file_atomic.rs` (397 lines: `unique_temp_path`, `rename_with_retry`, `write_bytes_atomic`, `write_json_atomic`, `scoped_lock`, `CrossProcessLock`, `Drop`)
  - `D:\workspace\waw\native\waw-tools\src\tools\plan.rs` (798 lines: `acquire_cross_lock`, read-modify-write handlers, corrupt-file quarantine)
  - `D:\workspace\waw\native\waw-tools\src\tools\goal.rs` (451 lines: `scoped_lock` usage, `goal_file`, `write_goal`)
  - `D:\workspace\waw\tui\src\plugins\session-file.ts` (194 lines: `withLockFile`, `writeJsonAtomic`)
  - `D:\workspace\waw\tui\src\plugins\plan\service.ts` (188 lines: `serialized` + `withLockFile`)
  - `D:\workspace\waw\tui\src\plugins\plan\store.ts` (133 lines: `readPlan`, `writePlan`, corrupt quarantine)
  - `D:\workspace\waw\tui\src\plugins\plan\snapshot.ts` (103 lines: `PlanSnapshotStore`)
  - `D:\workspace\waw\tui\src\plugins\goal\store.ts` (69 lines: TS goal read/write)
  - `D:\workspace\waw\tui\src\host\http-host.ts` (check any `/goal` or `/plan` HTTP routes interacting with stores)

## Owned Paths (Strict Scope)

- Allowed to modify (empty if `READ-ONLY`):
  - _(none — strictly READ-ONLY)_
- Forbidden / Non-goals:
  - Do NOT create, modify, format, or delete any file in the repository.
  - Do NOT run `git commit`, `git push`, `cargo build`, `build.ps1`, or any write/test command that mutates workspace/dist state.
  - Do NOT audit unrelated `document` / `waw-doc` WIP hunks.

## Implementation / Research Steps

1. Read `file_atomic.rs` and `session-file.ts` completely, focusing on `CrossProcessLock::acquire_with` (`file_atomic.rs:117-205`) and `withLockFile` (`session-file.ts:86-180`):
   - Trace the stale-lock eviction race (TOCTOU): Process A `stat`s lockfile -> sees stale -> Process B `stat`s stale -> Process B unlinks & `create_new`s fresh lock -> Process A calls `remove_file`/`unlink` and deletes Process B's fresh lock!
   - Trace `Drop` (`file_atomic.rs:198`) and `finally { unlink }` (`session-file.ts`) when a lock is evicted as stale while the original owner is still inside the critical section (no lock-token/UUID/inode verification before unlink).
   - Check Windows `ErrorKind::PermissionDenied` (`ERROR_ACCESS_DENIED` during pending delete or AV/indexer lock) vs `AlreadyExists` in `create_new(true)` / `open('wx')`, and check `rename_with_retry` error matching.
   - Check whether `CrossProcessLock` uses `session_key` vs `workspace` casing/non-canonicalization in `scoped_lock` (`file_atomic.rs:91`).
2. Read `goal.rs` and `tui/src/plugins/goal/store.ts` (plus `http-host.ts` / `goal/index.ts` callers):
   - Check whether `goal.rs` lacks `CrossProcessLock` while TS `goal/store.ts` writes from UI/host routes or `WAW_TOOL_RUNTIME=ts`/fallback, and whether `goal/store.ts` uses `writeJsonAtomic` or `withLockFile`.
3. Read `plan.rs`, `plan/service.ts`, `plan/store.ts`, `plan/snapshot.ts`:
   - Check `plan.rs` corrupt-file quarantine race (reading corrupt file outside/inside lock, temp/quarantine naming collisions, mirror `meta.json`/`todos.json` partial failure leaving main session JSON updated while mirror fails or vice-versa).
   - Check `emitNativePlan` + `PlanSnapshotStore` (`snapshot.ts`) races (concurrent `save` / `clear`, fire-and-forget out-of-order writes).
4. Record all candidate findings with exact `file:line`, interleaving trace, and check status against `WAW-AUDIT-02` / `06` / `09`.

## Verification Gate

- Direct `read_file` verification of every cited `file:line` in `file_atomic.rs`, `plan.rs`, `goal.rs`, `session-file.ts`, `plan/{service,store,snapshot}.ts`, and `goal/store.ts` -> expected: 0 unverified line numbers, 0 workspace modifications, `STATUS: DONE`.

## Blocker Policy

If any required file is unreadable or a path is missing, stop and return `STATUS: BLOCKED` with the exact missing path or error.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: `none`
- `SUMMARY`: Structured markdown report containing:
  1. **Remediation Check (`WAW-AUDIT-02`, `06`, `09`)**: `REMEDIATED` | `PARTIAL` | `NOT_REMEDIATED` with `file:line`
  2. **Candidate Findings**: each with `Title`, `Proposed Severity (P0-P3)`, `Category (Omission | New Regression | Latent Bug)`, `Locations (file:line)`, `Interleaving / Trigger`, `Impact`, `Suggested Minimal Fix`
  3. **Checked & Clean / Refuted Items**: areas verified safe with `file:line`
- `VERIFICATION`: list of files/line ranges directly read and confirmation of zero writes
- `RISKS_OR_NOTES`: any cross-lens interactions handed off to Wave 2 (`T005`)
