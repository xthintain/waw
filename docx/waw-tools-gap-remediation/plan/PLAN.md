# Technical Plan: `waw-tools` Gap Remediation

## 1. Affected Files & Boundaries

### Rust (`native/waw-tools/`)

- `native/waw-tools/src/tools/file_atomic.rs` _(new)_: Shared atomic file write (`unique_temp_path`, `rename_with_retry`, `write_bytes_atomic`, `write_json_atomic` with `reject_symlink_target`), in-process `LockTable` (`OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>>`), and cross-process `CrossProcessLock` (`.waw/plans/<sessionKey>.lock` via `OpenOptions::create_new(true)` + retry + stale-lock eviction + `Drop`).
- `native/waw-tools/src/tools/mod.rs`: Register `pub mod file_atomic;`.
- `native/waw-tools/src/tools/plan.rs`: Use `file_atomic` for in-process + cross-process session locking, atomic JSON writes, and `fence_plan_dir` (rejecting empty/`..`/absolute/drive/UNC and routing through `fs::resolve_against_root` + `reject_symlink_target`).
- `native/waw-tools/src/tools/goal.rs`: Use `file_atomic` for per-(workspace, session) `Mutex`, unique temp filenames, and `fs::resolve_against_root` + `reject_symlink_target` on `goal_file`.
- `native/waw-tools/src/tools/spec_store.rs`: Route every workspace spec path through `fence_spec_rel` / `fence_spec_write` (`fs::resolve_against_root` + `reject_symlink_target`), replace all raw `fs::write` with `file_atomic::write_bytes_atomic`, and store `workspace_root` on `SpecPaths`. (Note: host-supplied `templates_dir` from `__templatesDir` is an asset directory outside `workspace_root` and is NOT workspace-fenced.)
- `native/waw-tools/src/tools/spec_ops.rs`: Acquire per-workspace `Mutex` once at each `op_*` entrypoint, route all feature/artifact/contracts/tasks/constitution paths through workspace-fenced `spec_store` helpers, and replace all raw `fs::write` with `file_atomic::write_bytes_atomic`.
- `native/waw-tools/build.ps1`: Use `Join-Path $dist ".waw-tools.$PID.tmp.exe"` with `try { ... } finally { Remove-Item ... }` cleanup.
- `native/waw-tools/dist/waw-tools.exe` _(gitignored build output)_: Rebuilt in Wave 4 via `build.ps1` so TS parity tests exercise the updated binary.

### TypeScript (`tui/`)

- `tui/src/agent/tools/desktop/native-runtime.ts`: Remove the 6 mutating `cmd::plan::*` names from `SHADOW_SAFE` (keep only `cmd::plan::get`).
- `tui/src/agent/tools/desktop/native-runtime.test.ts`: Add shadow regression tests for all 7 `cmd::plan::*` tools (`T001`), and update `emitNativeGoal` 2-arg `ports.emit` expectation (`T005`).
- `tui/src/plugins/session-file.ts`: Make `writeJsonAtomic` temp filenames unique (`${file}.${process.pid}.${nextTempSeq()}.tmp`), add `withLockFile(lockPath, fn)` using `open(lockPath, 'wx')` with retry/backoff + stale-lock eviction + `finally` unlink.
- `tui/src/plugins/plan/service.ts`: Wrap plan mutations (`create`, `addTodo`, `updateTodo`, `deleteTodo`, `setStatus`, `clear`) inside `serialized(...)` with `withLockFile` on fenced `.waw/plans/<sessionKey>.lock`.
- `tui/src/plugins/plan/store.ts`: Fence `plan.planDir` in `writePlan` via `resolvePathAgainstRoots` (rejecting `..`, absolute paths, drive/UNC, and symlinks) to align TS mirror writes with Rust `WAW-AUDIT-07`.
- `tui/src/plugins/spec/templates.ts`: Export `specTemplatesDir(): string | null`.
- `tui/src/agent/desktop-ports/types.ts`: Update `DesktopToolPorts.emit` signature to `(event: AgentEvent, sessionId?: string) => void`. _(Preserve pre-existing WIP `DocumentPort` hunks.)_
- `tui/src/agent/desktop-ports/create.ts`: Forward `(event, sessionId) => input.onEvent?.(event, sessionId)` on `emit`. _(Preserve pre-existing WIP `document` hunks.)_
- `tui/src/agent/tools/desktop/register.ts`: Pass `ctx.sessionId` as 2nd arg to `ports.emit?.(...)` in `emitNativeGoal` and `emitNativePlan`; pass `templatesDir: specTemplatesDir()` in `spec::*` `hostFor`. _(Preserve pre-existing WIP `registerDesktopDocumentTools` hunks.)_
- `tui/src/feed/feed.ts`: Add `nativeShell?: NativeShellJobPort` to `kernelFeed` options and forward to `createComposition`; preserve explicit `sessionId` / `event.sessionId` in `emit`, `runtime.onEvent`, and `kernel.bundled.setEmit`.
- `tui/test/native-wiring.test.ts`: Add `nativeShell` forwarding test, dual-session `kernelFeed` `emitNativePlan`/`emitNativeGoal` `sessionId` routing test, and `spec::*` `__templatesDir` wiring test.
- `tui/test/native-plan-parity.test.ts` & `tui/test/native-spec-parity.test.ts`: Add real sidecar cross-process `PlanService` + `WawTools` concurrency test, `spec::*` symlink/junction escape tests, and `__templatesDir` override test.

### Module Boundary Rules (`AGENTS.md` & `scripts/check-boundaries.mjs`)

- No cross-app imports (`tui/` never imports `services/`, `web/`, `desktop/`).
- `tui/src/agent/tools/desktop/register.ts` already imports `plugins/plan/*`; importing `specTemplatesDir` from `../../../plugins/spec/templates.js` stays strictly inside `tui/` and adds 0 boundary errors.
- Every edited file remains well under 800 lines; extracting `file_atomic.rs` keeps `plan.rs` (~620 lines), `goal.rs` (~360 lines), `spec_store.rs` (~480 lines), and `spec_ops.rs` (~640 lines) concise and DRY.

## 2. Design Details & Contracts

### 2.1 Cross-Process Lockfile Contract (`.waw/plans/<sessionKey>.lock`)

Both `native/waw-tools/src/tools/file_atomic.rs` (used by `plan.rs`) and `tui/src/plugins/session-file.ts` (used by `plan/service.ts`) implement the identical protocol:

- **Lock path**: `<workspace>/.waw/plans/<sessionKey>.lock`, fenced against workspace root (`fs::resolve_against_root` in Rust; `resolvePathAgainstRoots` in TS). Parent dir `.waw/plans` created on demand.
- **Acquire**:
  - Rust: `OpenOptions::new().write(true).create_new(true).open(&lock_path)`
  - TS: `await open(lockPath, 'wx')` (`node:fs/promises`)
  - Write small JSON payload `{"pid":<pid>,"createdAt":<epochMs>}` and **close the file handle immediately** (critical on Windows so stale-lock `unlink`/`remove_file` never hits an open-handle sharing violation).
- **Contention & Retry**:
  - On `AlreadyExists` / `EEXIST`: inspect lockfile `mtimeMs` (or `stat`). If `now - mtimeMs > 30_000` ms (`STALE_LOCK_MS`), attempt best-effort `remove_file` / `unlink` (ignoring `NotFound`/`ENOENT`) and retry immediately.
  - Otherwise sleep with bounded backoff (10–50ms) up to `LOCK_TIMEOUT_MS = 10_000` ms; fail with an explicit lock-timeout error if still held.
- **Release**:
  - Rust RAII `Drop` removes lockfile (ignoring `NotFound`).
  - TS `try { return await fn() } finally { await unlink(lockPath).catch(...) }`.
- **In-process pairing**:
  - Rust acquires `session_lock` (`Mutex`) first, then `CrossProcessLock` (avoids intra-process threads spinning on disk).
  - TS acquires per-session Promise queue `serialized(...)` first, then `withLockFile(...)`.

### 2.2 `planDir` Mirror Fencing (`plan.rs` & `plan/store.ts`)

- Before joining `planDir` in `write_plan` / `writePlan`:
  1. Reject empty string, `is_absolute` / `has_root`, Windows drive prefixes (`C:...`), UNC (`\\...`), or any `..` segment (`Component::ParentDir`).
  2. Resolve via `fs::resolve_against_root(workspace, plan_dir_raw)` (Rust) / `resolvePathAgainstRoots(workspaceRoot, plan.planDir)` (TS).
  3. Refuse write if `dir`, `meta.json`, or `todos.json` is a symlink (`reject_symlink_target` in Rust; `lstatSync` check in TS).

### 2.3 `spec::*` Path Fencing & Workspace Lock (`spec_store.rs` & `spec_ops.rs`)

- `SpecPaths` retains `workspace_root: PathBuf`.
- All workspace-relative paths (`specs`, `.specify`, `.specify/memory/constitution.md`, `.specify/templates`, `.specify/templates/<name>-template.md`, `.specify/index.json`, `specs/<id>`, `specs/<id>/index.json`, `specs/<id>/<artifact>.md`, `specs/<id>/contracts`, `specs/<id>/contracts/<file>`) resolve via `fence_spec_rel(workspace, rel)` (`reject_unsafe_rel` + `fs::resolve_against_root`), and all write targets additionally run `reject_symlink_target` (including parent dirs created under `specs/` / `.specify/`) before `file_atomic::write_bytes_atomic`.
- **Important invariant**: Host-supplied `__templatesDir` (`templates_dir: Option<&Path>`) is an application asset path outside `workspace_root`; `shipped_template` reads from it directly without fencing against `workspace_root`.
- **Locking**: Every `op_*` entrypoint in `spec_ops.rs` (`op_index`, `op_read`, `op_create`, `op_write`, `op_write_contract`, `op_toggle_task`, `op_analyze`) acquires `file_atomic::session_lock("spec", workspace, "workspace")` once at entry. `spec_store.rs` helpers NEVER acquire the spec lock themselves (prevents deadlock).

### 2.4 `ports.emit` & `kernelFeed` Event Routing (`types.ts`, `create.ts`, `register.ts`, `feed.ts`)

- `DesktopToolPorts.emit?: (event: AgentEvent, sessionId?: string) => void`
- `create.ts`: `emit: (event, sessionId) => input.onEvent?.(event, sessionId)`
- `register.ts`: `emitNativeGoal` and `emitNativePlan` pass `ctx.sessionId` both on the event payload and as the 2nd arg to `ports.emit?.(...)`.
- `feed.ts`:
  - `kernelFeed` opts accepts `nativeShell?: NativeShellJobPort` and forwards `...(opts.nativeShell ? { nativeShell: opts.nativeShell } : {})` to `createComposition`.
  - Shared `emitScoped(event, sessionId)` computes `const explicit = typeof event.sessionId === 'string' && event.sessionId ? event.sessionId : undefined; const sid = sessionId ?? explicit ?? activeId; emit(event, sid, sid ? states.get(sid)?.checkpoint?.requestId : undefined)`.
  - `emit(e, forSession, forRequest)` preserves explicit `e.sessionId` when `forSession === undefined`, only falling back to `activeId` when neither `forSession` nor `e.sessionId` is present.

## 3. Risks & Mitigations

| Risk                                                                                     | Impact                                           | Mitigation                                                                                                                                             | Enforced In                                      |
| :--------------------------------------------------------------------------------------- | :----------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------- |
| R-01: Concurrent edits to Rust crate in `Workspace: inherit` break `cargo test` mid-edit | Build errors or race conditions across subagents | Serialize all `.rs` editing tasks (`T004` W1 -> `T006` W2 -> `T007` W3); `T003` (`build.ps1`) only AST-checks in W1, and `T008` runs `build.ps1` in W4 | Wave DAG, `T003`, `T004`, `T006`, `T007`, `T008` |
| R-02: Multiple tasks touching `register.ts` or `native-runtime.test.ts`                  | Merge conflicts / lost edits                     | `T001` (W1) finishes `native-runtime.test.ts` before `T005` (W2); `T005` exclusively owns `register.ts`                                                | Wave 1->2 dependency                             |
| R-03: Pre-existing WIP hunks (`document` / `waw-doc`) reverted or broken                 | Unrelated feature regression                     | Explicitly document exact WIP line ranges in `T005`; `git diff` audited before & after                                                                 | `T005`, `VERIFY.md`                              |
| R-04: Open lockfile handle on Windows prevents stale-lock eviction                       | Deadlock after crash                             | Write PID/timestamp and close handle immediately; only unlink on `Drop`/`finally` or stale timeout                                                     | `T002`, `T004`                                   |
| R-05: Fencing `__templatesDir` against `workspace_root` breaks `spec::new`               | Runtime error when host passes `templatesDir`    | Explicitly exempt host `templates_dir` in `shipped_template`, fence only `.specify/` & `specs/`                                                        | `T007`                                           |
| R-06: Windows test spawning `OpenWith.exe` or GUI popup                                  | Blocked/noisy silent run                         | Never spawn detached unknown extensions; verify `OpenWith.exe` process delta = 0                                                                       | `T005`, `T008`                                   |

## 4. Execution Strategy & Wave Graph

- **Wave 1** _(4 parallel disjoint tasks; only `T004` edits/compiles Rust)_:
  - `T001`: `WAW-AUDIT-01` (`native-runtime.ts`, `native-runtime.test.ts`)
  - `T002`: `WAW-AUDIT-02/07/09` TS (`session-file.ts`, `plan/service.ts`, `plan/store.ts` + tests)
  - `T003`: `WAW-AUDIT-12` (`build.ps1` edit + PowerShell AST parse check, no cargo)
  - `T004`: Rust shared `file_atomic.rs` + `mod.rs` (`cargo test` safe)
- **Wave 2** _(2 parallel disjoint tasks: TS wiring vs Rust plan/goal)_:
  - `T005` _(depends on `T001`)_: `WAW-AUDIT-04/05/11` TS host wiring (`types.ts`, `create.ts`, `register.ts`, `feed.ts`, `templates.ts`, `native-runtime.test.ts`, `native-wiring.test.ts`)
  - `T006` _(depends on `T004`)_: `WAW-AUDIT-02/07/09` Rust (`plan.rs`, `goal.rs`)
- **Wave 3** _(1 Rust task: spec fencing/atomicity/lock)_:
  - `T007` _(depends on `T004, T006`)_: `WAW-AUDIT-03/06` Rust (`spec_store.rs`, `spec_ops.rs`)
- **Wave 4** _(1 integration/build/parity wave)_:
  - `T008` _(depends on `T002, T003, T005, T006, T007`)_: Run `build.ps1` to rebuild `dist/waw-tools.exe`, add real-sidecar cross-process concurrency & symlink escape & `__templatesDir` parity tests in `native-plan-parity.test.ts` & `native-spec-parity.test.ts`, and execute the full verification gate.
