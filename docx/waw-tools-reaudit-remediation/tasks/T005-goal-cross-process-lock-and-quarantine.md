# T005: `goal` Cross-Process Locking, Locked Quarantine & Clear Flag Parity

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `T003`

## Goal

Fix `REAUDIT-02`, `REAUDIT-09` (goal), `REAUDIT-10` (goal `cleared` flag parity), `REAUDIT-22` (`goal.rs` quarantine rename), and `REAUDIT-32` (goal concurrency tests) across Rust `goal.rs` and TS `goal/{store,index,tools}.ts` + `pursuit/index.ts`.

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-reaudit-remediation\plan\PLAN.md` (Contract A & Contract D)
- Relevant files:
  - `D:\workspace\waw\native\waw-tools\src\tools\goal.rs` (lines 1-451)
  - `D:\workspace\waw\tui\src\plugins\goal\store.ts` (lines 1-69)
  - `D:\workspace\waw\tui\src\plugins\goal\index.ts` (lines 1-153)
  - `D:\workspace\waw\tui\src\plugins\goal\tools.ts` (lines 1-201)
  - `D:\workspace\waw\tui\src\plugins\pursuit\index.ts` (lines 1-109)
  - `D:\workspace\waw\tui\src\plugins\goal\store.test.ts` (lines 1-60)
  - `D:\workspace\waw\tui\test\native-goal-parity.test.ts` (lines 1-199)
  - `D:\workspace\waw\tui\src\host\run-routes.ts` (lines 96-121, 279-360 — delegates exclusively to `goal/index.ts`; do NOT edit)

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `D:\workspace\waw\native\waw-tools\src\tools\goal.rs`
  - `D:\workspace\waw\tui\src\plugins\goal\store.ts`
  - `D:\workspace\waw\tui\src\plugins\goal\index.ts`
  - `D:\workspace\waw\tui\src\plugins\goal\tools.ts`
  - `D:\workspace\waw\tui\src\plugins\pursuit\index.ts`
  - `D:\workspace\waw\tui\src\plugins\goal\store.test.ts`
  - `D:\workspace\waw\tui\test\native-goal-parity.test.ts`
- Forbidden / Non-goals:
  - Do not modify `run-routes.ts`, `session-file.ts`, or `plan/` files.
  - Do not modify `ToolDefinition` metadata in `goal/tools.ts`.
  - Do not run `git commit` / `git push` or alter remotes.

## Implementation Steps

1. **Rust `goal.rs` cross-process lock & quarantine hygiene (`REAUDIT-02, 09, 22`)**:
   - Add `goal_lock_path(root: &Path, id: Option<&str>) -> Result<PathBuf, String>` returning `resolve_against_root(root, &format!(".waw/goals/{}.lock", session_key(id)))`.
   - Add `acquire_cross_lock(root: &Path, id: Option<&str>) -> Result<CrossProcessLock, String>`.
   - Acquire `scoped_lock("goal", root, &session_key(...))` AND `acquire_cross_lock(root, Some(&session))` at the entry of `get`, `update`, and `control` (so corrupt-JSON quarantine inside `read_goal` happens strictly under the lock!).
   - In `read_goal`: replace `let _ = fs::rename(&file, quarantine);` with `let _ = super::file_atomic::rename_with_retry(&file, Path::new(&quarantine));` (`REAUDIT-22`).
2. **TS `goal/store.ts` shared queue + `withLockFile` + locked quarantine (`REAUDIT-02, 09`)**:
   - Implement `withGoalLock<T>(workspaceRoot: string, sessionId: string | undefined, fn: () => Promise<T>): Promise<T>` in `goal/store.ts` combining an in-process per-`(normalizedWorkspaceRoot, sessionKey)` promise queue with `withLockFile(sessionLockPath(workspaceRoot, 'goals', sessionId), fn)` (mirroring `plan/service.ts`).
   - Update `readGoal(workspaceRoot, id, opts?: { locked?: boolean })` to call `readJsonQuarantining<Goal>(goalFilePath(workspaceRoot, id), { lockPath: sessionLockPath(workspaceRoot, 'goals', id), locked: opts?.locked })`.
   - Update `listGoals` to pass `{ lockPath: sessionLockPath(workspaceRoot, 'goals', sessionId) }` to `readJsonQuarantining`.
3. **Serialize all TS `goal` & `pursuit` read-modify-write paths (`REAUDIT-02, 09`)**:
   - In `goal/tools.ts`: wrap `cmd::goal::get`, `cmd::goal::update`, and `cmd::goal::control` handlers in `withGoalLock(workspaceRoot, ctx.sessionId, async () => ...)` using `readGoal(workspaceRoot, ctx.sessionId, { locked: true })`.
   - In `goal/index.ts`: wrap `control`, `set`, and `markInterrupted` in `withGoalLock(root, sessionId, async () => ...)` using `readGoal(root, sessionId, { locked: true })`. Keep `read` delegating to `readGoal(root, sessionId)` (which acquires lock only if JSON is corrupt).
   - In `pursuit/index.ts`: execute the goal read + `decidePursuit` + `writeGoal` decision inside `withGoalLock(workspaceRoot, input.sessionId, async () => ...)` (reading `readPlan` outside or alongside without holding both locks simultaneously — wait: read `plan` first, then enter `withGoalLock` to read `goal` with `{ locked: true }`, run `decidePursuit`, and `writeGoal` if `step.kind === 'goal'`, so `goal` state cannot be clobbered by a concurrent `pause`/`clear`!).
4. **No-op `clear` detection parity for `REAUDIT-10`**:
   - In BOTH `goal/tools.ts` (`action === 'clear'`) and `goal.rs` (`action == "clear"`):
     - When `current` is `None`/`null` (no-op clear): return `{ goal: null }` (unchanged).
     - When `current` existed and was written with `status: "cleared"`: return `{ goal: null, cleared: true }` (identically in both TS and Rust so `native-goal-parity.test.ts` exact text parity holds while `emitNativeGoal` in `T009` can distinguish real clear vs no-op!).
5. **Regression tests (`REAUDIT-32`)**:
   - In `goal/store.test.ts`: test `withGoalLock` serialization and `readGoal` locked quarantine when a concurrent `withGoalLock` writer fixes/overwrites the file before quarantine.
   - In `native-goal-parity.test.ts`: add a cross-process concurrency test running TS `goalTools` + two `WawTools` Rust clients (`client` and `secondClient`) concurrently mutating `.waw/goals/s1.json` (e.g. `pause`/`resume`/`awaiting_confirm`), asserting valid final JSON, zero `.tmp` leftovers, and zero leftover `.lock` files! (Note: run Rust tests with `cargo test` AND run `native-goal-parity.test.ts` with `$env:WAW_TOOLS_BIN = 'D:\workspace\waw\native\waw-tools\target\release\waw-tools.exe'` after `cargo build --release`, or note `dist/waw-tools.exe` rebuild happens in `T011`.)

## Verification Gate

- `cargo test --manifest-path D:\workspace\waw\native\waw-tools\Cargo.toml goal` -> expected: exit `0`.
- `cargo build --release --manifest-path D:\workspace\waw\native\waw-tools\Cargo.toml; $env:WAW_TOOLS_BIN='D:\workspace\waw\native\waw-tools\target\release\waw-tools.exe'; pnpm.cmd --filter @waw/tui test -- src/plugins/goal/store.test.ts test/native-goal-parity.test.ts; Remove-Item Env:WAW_TOOLS_BIN -ErrorAction SilentlyContinue` -> expected: exit `0`.

## Blocker Policy

If blocked by missing dependencies or failures outside owned paths, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths (or `none`)
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
