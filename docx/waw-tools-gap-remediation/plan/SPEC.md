# Specification: `waw-tools` Gap Remediation

## 1. Goal

Remediate all 4 P1 findings (`WAW-AUDIT-01..04`), 3 code P2 findings (`WAW-AUDIT-05, 06, 07`), and 3 low-risk P3 findings (`WAW-AUDIT-09, 11, 12`) identified in `CLAUDE-GAP-AUDIT-20261218-013129/GAP-AUDIT-REPORT.md` across `native/waw-tools` and `tui/`, backed by Rust unit tests, Vitest parity/wiring/concurrency/security regression tests, and an updated `native/waw-tools/dist/waw-tools.exe` build without changing any `ToolDefinition`.

## 2. Scope

### In Scope

- **`WAW-AUDIT-01` (`SHADOW_SAFE`)**: Remove the 6 mutating `cmd::plan::*` tools (`create`, `add_todo`, `update_todo`, `delete_todo`, `update`, `clear`) from `SHADOW_SAFE` in `tui/src/agent/tools/desktop/native-runtime.ts`, keeping only `cmd::plan::get`, and add shadow regression tests in `tui/src/agent/tools/desktop/native-runtime.test.ts`.
- **`WAW-AUDIT-02` (Cross-process `plan` lock)**: Serialize read-modify-write plan mutations across Node (`tui/src/plugins/plan/service.ts` + `tui/src/plugins/session-file.ts`) and Rust (`native/waw-tools/src/tools/plan.rs`) using an atomic lockfile at `.waw/plans/<sessionKey>.lock` (`create_new` / `'wx'`) with retry/backoff and stale-lock eviction.
- **`WAW-AUDIT-03` (`spec::*` path fencing)**: Route all workspace spec disk paths (`specs/`, `.specify/`, `.specify/memory/constitution.md`, `.specify/templates/`, `specs/<id>/`, `contracts/`, `index.json`) in `native/waw-tools/src/tools/spec_store.rs` and `spec_ops.rs` through workspace-fenced helpers backed by `fs::resolve_against_root` and `path_fence::reject_symlink_target`.
- **`WAW-AUDIT-04` (`ports.emit` `sessionId` propagation)**: Update `DesktopToolPorts.emit` to `(event: AgentEvent, sessionId?: string) => void`, forward `sessionId` in `tui/src/agent/desktop-ports/create.ts`, pass `ctx.sessionId` in `emitNativeGoal` and `emitNativePlan` (`tui/src/agent/tools/desktop/register.ts`), and ensure `tui/src/feed/feed.ts` honors explicit `sessionId` / `event.sessionId` instead of overwriting with `activeId`.
- **`WAW-AUDIT-05` (`nativeShell` forwarding)**: Add `nativeShell?: NativeShellJobPort` to `kernelFeed` options in `tui/src/feed/feed.ts` and forward it into `createComposition(...)`.
- **`WAW-AUDIT-06` (`spec::*` atomic writes & lock)**: Replace raw `fs::write` in `spec_store.rs` and `spec_ops.rs` with atomic temp+rename (`pid` + atomic counter + Windows `rename_with_retry` + `reject_symlink_target`) and guard mutating/indexing `spec_ops` entrypoints with a per-workspace `Mutex`.
- **`WAW-AUDIT-07` (`planDir` mirror fencing)**: Validate/fence `planDir` before writing `meta.json`/`todos.json` in `native/waw-tools/src/tools/plan.rs` (and align TS `tui/src/plugins/plan/store.ts`) rejecting `..`, absolute paths, drive/UNC prefixes, and symlink targets; use unique temp filenames (`pid` + atomic counter).
- **`WAW-AUDIT-09` (`goal.rs` session lock & unique temp filename)**: Add per-(workspace, session) `Mutex`, fence `goal_file` via `fs::resolve_against_root` + `reject_symlink_target`, and use unique temp filenames (`pid` + atomic counter) in `native/waw-tools/src/tools/goal.rs`; also make `writeJsonAtomic` in `tui/src/plugins/session-file.ts` use `pid` + monotonic counter.
- **`WAW-AUDIT-11` (`__templatesDir` wiring)**: Export `specTemplatesDir()` from `tui/src/plugins/spec/templates.ts` and pass `templatesDir` from `tui/src/agent/tools/desktop/register.ts` `hostFor` for `spec::*`.
- **`WAW-AUDIT-12` (`build.ps1` unique temp name)**: Update `native/waw-tools/build.ps1` to use `dist/.waw-tools.$PID.tmp.exe` with `try / finally` cleanup.

### Explicit Non-Goals

- Do **NOT** modify or revert any pre-existing unrelated WIP hunks (`document` / `waw-doc` hunks in `register.ts`, `types.ts`, `create.ts`, `composition.ts`, `http-host.ts`, `session.ts`, `events.ts`, `desktop/*`, `package.json`, `tool-catalog.snapshot.json`).
- Do **NOT** alter any `ToolDefinition` (`name`, `description`, `usage`, `inputSchema`, `source`, `scope`, `category`); `tui/test/tool-catalog.snapshot.test.ts` must pass untouched.
- Defer `WAW-AUDIT-08` (allowed roots RPC protocol change), `WAW-AUDIT-10` (emoji lone-surrogate / `## #` edge), and `WAW-AUDIT-13` (secondary doc copy drift) out of this remediation wave.
- Do **NOT** run `git commit`, `git push`, or trigger GUI popups (`OpenWith.exe` process count delta must be `0`).

## 3. Acceptance Scenarios & Convergence Gates

1. **Scenario 1 (`WAW-AUDIT-01` shadow safety)**: Given `WAW_TOOL_RUNTIME=shadow`, when any mutating `cmd::plan::*` tool (`create`, `add_todo`, `update_todo`, `delete_todo`, `update`, `clear`) runs, then `port.call` is NOT invoked (only TS handler runs), whereas `cmd::plan::get` still calls `port.call`.
   - Verified by: `pnpm.cmd --dir tui exec vitest run src/agent/tools/desktop/native-runtime.test.ts` -> expected: exit `0`, all tests pass.
2. **Scenario 2 (`WAW-AUDIT-02`, `07`, `09` plan & goal durability/fencing)**: Given concurrent mutations from TS `PlanService` and Rust `waw-tools` on the same session, or a tampered `planDir` (`../outside`, absolute, drive/UNC, symlink target), or concurrent `cmd::goal::*` calls, then no updates are lost, no `.tmp` collisions occur, and traversal/symlink writes fail closed.
   - Verified by: `cargo test --manifest-path native/waw-tools/Cargo.toml` and `pnpm.cmd --dir tui exec vitest run src/plugins/session-file.test.ts src/plugins/plan/service.test.ts src/plugins/plan/store.test.ts test/native-plan-parity.test.ts test/native-goal-parity.test.ts` -> expected: exit `0`, all pass, 0 Rust compiler warnings.
3. **Scenario 3 (`WAW-AUDIT-03`, `06`, `11` spec fencing, atomicity & `__templatesDir`)**: Given a workspace with symlinked/junctioned `specs/`, `.specify/`, `.specify/templates/`, `specs/<id>/`, or `contracts/` pointing outside root, or concurrent `spec::*` mutations, or external `__templatesDir` override, then out-of-root reads/writes fail closed, symlink targets are refused on write, concurrent mutations serialize cleanly via atomic temp+rename, and `spec::*` `hostFor` passes `templatesDir`.
   - Verified by: `cargo test --manifest-path native/waw-tools/Cargo.toml` and `pnpm.cmd --dir tui exec vitest run test/native-spec-parity.test.ts` -> expected: exit `0`, all pass.
4. **Scenario 4 (`WAW-AUDIT-04`, `05` multi-session emit & `nativeShell` forwarding)**: Given `kernelFeed` with `activeId = session-a`, when a tool call runs in `session-b` and emits `plan_updated` or `goal_updated`, then subscribed events carry `sessionId: 'session-b'`; and when `nativeShell` is passed to `kernelFeed` in `rust` mode, `shell::exec` dispatches to `nativeShell.spawn`.
   - Verified by: `pnpm.cmd --dir tui exec vitest run test/native-wiring.test.ts` -> expected: exit `0`, all pass.
5. **Scenario 5 (`WAW-AUDIT-12` & global gates)**: Given all edits landed, `build.ps1` produces `native/waw-tools/dist/waw-tools.exe` using `$PID`-unique temp naming, `ToolDefinition` snapshot is unchanged, `tui` typechecks cleanly, boundary check has 0 new errors, and `OpenWith.exe` count delta = 0.
   - Verified by:
     - `powershell -NoProfile -ExecutionPolicy Bypass -File native/waw-tools/build.ps1` -> exit `0`
     - `pnpm.cmd --dir tui exec vitest run test/native-plan-parity.test.ts test/native-spec-parity.test.ts test/native-goal-parity.test.ts test/tool-catalog.snapshot.test.ts test/native-wiring.test.ts src/agent/tools/desktop/native-runtime.test.ts src/plugins/session-file.test.ts src/plugins/plan/service.test.ts src/plugins/plan/store.test.ts` -> exit `0`
     - `pnpm.cmd --dir tui run typecheck` -> exit `0`
     - `node scripts/check-boundaries.mjs` -> exit `0`
