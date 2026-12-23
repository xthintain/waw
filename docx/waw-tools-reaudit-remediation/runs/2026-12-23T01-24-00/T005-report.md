# T005 Report — `goal` Cross-Process Locking, Locked Quarantine & Clear Flag Parity

- **Executor**: `Gemini Helium (High)` (`2af56962-855f-43bf-a555-e0e7f5f7929c`)
- **Status**: `DONE`
- **Changed Files**:
  - `D:\workspace\waw\native\waw-tools\src\tools\goal.rs`
  - `D:\workspace\waw\tui\src\plugins\goal\store.ts`
  - `D:\workspace\waw\tui\src\plugins\goal\index.ts`
  - `D:\workspace\waw\tui\src\plugins\goal\tools.ts`
  - `D:\workspace\waw\tui\src\plugins\pursuit\index.ts`
  - `D:\workspace\waw\tui\src\plugins\goal\store.test.ts`
  - `D:\workspace\waw\tui\test\native-goal-parity.test.ts`

## Summary

- `goal.rs`: added `goal_lock_path`, `acquire_cross_lock`, and `quarantine_rename_with_retry` (retains source file if all retries fail); acquired `scoped_lock` + `CrossProcessLock` at entry of `get`/`update`/`control`; returned `{ "goal": null, "cleared": true }` on real clear vs `{ "goal": null }` on no-op clear.
- `goal/{store,index,tools}.ts` & `pursuit/index.ts`: added `withGoalLock` (per-normalized `(workspaceRoot, sessionKey)` queue + `withLockFile`), lock-aware `readGoal(..., { locked })` and `listGoals` quarantine; wrapped `tools.ts`, `index.ts`, and `pursuit/index.ts` mutations.
- Added unit/parity/cross-process concurrency tests (TS + two Rust `WawTools` clients racing `.waw/goals/s1.json`).

## Verification

- `cargo test --manifest-path D:\workspace\waw\native\waw-tools\Cargo.toml goal` -> exit `0` (`4 passed; 0 failed`).
- `cargo build --release` + `WAW_TOOLS_BIN=...\target\release\waw-tools.exe` `vitest run src/plugins/goal/store.test.ts test/native-goal-parity.test.ts` -> exit `0` (`10 passed`).
