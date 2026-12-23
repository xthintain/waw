# T007 Report — `spec` TS Workspace Fencing, Cross-Process `.specify/spec.lock` & Index Hygiene

- **Executor**: `Gemini Helium (High)` (`6f2bad7c-f4bc-488d-8af9-8d5145034d85`)
- **Status**: `DONE`
- **Changed Files**:
  - `D:\workspace\waw\native\waw-tools\src\tools\spec_ops.rs`
  - `D:\workspace\waw\native\waw-tools\src\tools\spec_store.rs`
  - `D:\workspace\waw\tui\src\plugins\spec\io.ts`
  - `D:\workspace\waw\tui\src\plugins\spec\service.ts`
  - `D:\workspace\waw\tui\test\native-spec-parity.test.ts`
  - `D:\workspace\waw\tui\test\host-spec-routes.test.ts`

## Summary

- `REAUDIT-03, 08`: Implemented fenced & atomic `createLocalSpecIo(workspaceRoot)` in `tui/src/plugins/spec/io.ts` (including symlink component walk, `stat` fencing outside `try/catch`, `wx` temp + `renameWithRetry`, and `isUnchangedFeatureIndex` parity guard), wired by default in `service.ts`.
- `REAUDIT-08`: Added `.specify/spec.lock` cross-process locking across all 7 ops in `spec_ops.rs` and per-workspace async queue + `withLockFile` in `tui/src/plugins/spec/service.ts`.
- `REAUDIT-26, 27, 32`: Routed `write_workspace_index` through `fence_write_rel`, documented `updatedAt` exclusion in `feature_index_unchanged`, added symlink escape tests (Rust + TS + HTTP routes) and cross-process TS + 2x Rust concurrency test.

## Verification

- `cargo test --manifest-path D:\workspace\waw\native\waw-tools\Cargo.toml spec` -> exit `0` (`11 passed; 0 failed`).
- `cargo build --release` + `WAW_TOOLS_BIN=...\target\release\waw-tools.exe` `vitest run` (6 spec suites) -> exit `0` (`45 passed`).
- `node D:\workspace\waw\scripts\check-boundaries.mjs` -> exit `0` (`0 errors`).
