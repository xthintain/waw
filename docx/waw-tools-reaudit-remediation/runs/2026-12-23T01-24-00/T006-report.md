# T006 Report — `plan` Invariants, Tightened `planDir`, Locked Quarantine & Parity

- **Executor**: `Gemini Helium (High)` (`6e78873d-12f3-4c1b-abd3-e0f960455f7b`)
- **Status**: `DONE`
- **Changed Files**:
  - `D:\workspace\waw\native\waw-tools\src\tools\plan.rs`
  - `D:\workspace\waw\tui\src\plugins\plan\store.ts`
  - `D:\workspace\waw\tui\src\plugins\plan\service.ts`
  - `D:\workspace\waw\tui\src\plugins\plan\tools.ts`
  - `D:\workspace\waw\tui\src\plugins\plan\store.test.ts`
  - `D:\workspace\waw\tui\test\native-plan-parity.test.ts`

## Summary

- Tightened `fence_plan_dir` (`plan.rs:76`) & `fencePlanDir` (`store.ts:48`) to require strictly `[".waw", "plans", id]` (`^[a-zA-Z0-9_-]{1,64}$`), reject intermediate symlinks (`.waw`, `.waw/plans`), non-dir `<id>`, and symlinked `meta.json`/`todos.json` (`REAUDIT-11`), with POSIX `/` `planDir` (`REAUDIT-23`).
- Added locked corrupt-file quarantine in `plan.rs:285` (with non-deleting `quarantine_file` retry helper at `plan.rs:131`) and TS `store.ts`/`service.ts` (`REAUDIT-09`).
- Keyed writes by caller `session_key`/`sessionId`, enforced non-empty `planDir`, wrote mirrors before session file (`REAUDIT-19,21,28`), added `update_todo` `status` enum validation (`REAUDIT-29`), and added accurate `cleared: bool` parity (`REAUDIT-10`).

## Verification

- `cargo test --manifest-path D:\workspace\waw\native\waw-tools\Cargo.toml plan` -> exit `0` (`14 passed; 0 failed`).
- `cargo build --release` + `WAW_TOOLS_BIN=...\target\release\waw-tools.exe` `vitest run src/plugins/plan/store.test.ts test/native-plan-parity.test.ts` -> exit `0` (`14 passed`).
