# Technical Plan: WAW-Tools Re-Audit Full Remediation (`REAUDIT-01..33`)

## 1. Affected Files & Boundaries

### Rust (`native/waw-tools/`)

- `native/waw-tools/build.ps1`: fail fast on `cargo build --release` `$LASTEXITCODE -ne 0` (`REAUDIT-17`).
- `native/waw-tools/src/shell_jobs.rs`: bounded settled-job pruning, `shutdown_all()` killing only `!settled` jobs with batched Unix SIGTERM/SIGKILL, `kill_abort()` checking `state.settled` before `SIGKILL`, zero-`Vec<char>` UTF-8 char-boundary `append_tail` (`REAUDIT-01, 15, 31, 32`).
- `native/waw-tools/src/tools/file_atomic.rs`: owner-token `CrossProcessLock`, atomic-rename stale eviction, Windows `PermissionDenied` contention retry, `create_new(true)` temp write, transient-only `rename_with_retry`, canonicalized/pruned `scoped_lock` (`REAUDIT-04, 05, 07, 20, 22, 32`).
- `native/waw-tools/src/tools/goal.rs`: `.waw/goals/<session>.lock` cross-process locking across `get`/`update`/`control`, locked corrupt-file quarantine using `rename_with_retry`, `cleared: true` only when an existing goal was cleared (`REAUDIT-02, 09, 10, 22, 32`).
- `native/waw-tools/src/tools/plan.rs`: locked quarantine in `get`, strict `.waw/plans/<safe-id>` `fence_plan_dir` with intermediate symlink checks, write keyed by caller `session_key`, mirror-before-main ordering, POSIX `/` `planDir`, non-empty `planDir` enforcement, `update_todo` `status` enum validation, `cleared: bool` parity (`REAUDIT-09, 10, 11, 19, 21, 23, 28, 29, 32`).
- `native/waw-tools/src/tools/spec_ops.rs` & `spec_store.rs`: `.specify/spec.lock` cross-process locking across all 7 ops, `write_workspace_index` via `fence_write_rel`, doc comment on `feature_index_unchanged` `updatedAt` exclusion (`REAUDIT-08, 26, 27`).
- `native/waw-tools/src/tools/spec_sections.rs`: non-duplicating UTF-16 `js_slice_range` and `#`-only heading parity in `parse_h2`/`first_heading` (`REAUDIT-18, 32`).
- `native/waw-tools/src/tools/path_fence.rs`, `fs.rs`, `skill.rs`: extended Windows device names (`CONIN$`, `CONOUT$`, `CLOCK$`, `COM0`, `LPT0`, superscripts), `\\?\` verbatim prefix normalization, canonicalized `fs::remove` root guard, `skill.rs` `skills_dir` containment & Win32 segment validation (`REAUDIT-24, 25, 32`).
- `native/waw-tools/src/runtime.rs`: `hello` (`allowedRoots`, `workspaceRoot`) + `allow_root` RPC + `call`/`shell.start` canonical root containment enforcement when `allowed_roots` is configured (`REAUDIT-12`).

### TypeScript (`tui/`) & Docs (`CLAUDE.md`, `docs/tui.md`)

- `tui/src/host/native-tools/native-shell-job.ts` & `.test.ts`: monotonic `outSince`/`errSince` on `outReset`/`errReset`, bounded transient `pollOnce` error retries (`REAUDIT-14, 31, 32`).
- `tui/src/plugins/session-file.ts` & `.test.ts`: owner-token `withLockFile`, atomic-rename stale eviction, bounded `performance.now()` deadline without `EPERM` spin, Windows `EACCES`/`EPERM`/`EBUSY` acquire retries, `wx` temp writes, lock-aware `readJsonQuarantining` (`REAUDIT-04, 05, 06, 07, 09, 22, 32`).
- `tui/src/feed/feed.ts` & `tui/test/feed.test.ts`: normalize empty `sessionId === ''` in `emitScoped`/`emit` (`REAUDIT-16, 32`).
- `tui/src/plugins/goal/{store,index,tools}.ts`, `tui/src/plugins/pursuit/index.ts`, `tui/src/plugins/goal/store.test.ts`, `tui/test/native-goal-parity.test.ts`: shared `withGoalLock` (queue + `.waw/goals/<session>.lock`), locked quarantine, `pursuit` read-decide-write serialization, `cleared: true` parity (`REAUDIT-02, 09, 10, 32`; `run-routes.ts` delegates exclusively to `goal/index.ts`, so no direct disk access occurs there).
- `tui/src/plugins/plan/{store,service,tools}.ts`, `tui/src/plugins/plan/store.test.ts`, `tui/test/native-plan-parity.test.ts`: locked quarantine, strict `.waw/plans/<safe-id>` `fencePlanDir`, caller `sessionKey` write target, mirror-before-main commit, POSIX `planDir`, `update_todo` `status` validation, `cleared: bool` parity (`REAUDIT-09, 10, 11, 19, 21, 23, 29, 32`).
- `tui/src/plugins/spec/{io,service,index}.ts`, `tui/test/{native-spec-parity,host-spec-routes}.test.ts`: fenced & atomic `createLocalSpecIo(workspaceRoot)`, `.specify/spec.lock` + per-workspace queue in `createSpecService` (`REAUDIT-03, 08, 32`).
- `tui/src/plugin-hub/skill-book/read.ts` & `tui/test/native-skill-parity.test.ts`, `tui/test/native-tools-parity.test.ts`: `skillsDir` containment, Windows case-insensitive comparison, Win32 segment validation (`REAUDIT-24, 32`).
- `tui/src/agent/tools/desktop/native-runtime.ts`, `native-runtime.test.ts`, `register.ts`: strip all `__*` keys from raw `args`, remove `cmd::{plan,goal}::get` from `SHADOW_SAFE`, guard `emitNativePlan`/`emitNativeGoal` against no-op/concurrent `clear` (preserving all pre-existing `document` WIP code in `register.ts` untouched!) (`REAUDIT-10, 13, 30, 32`).
- `tui/src/host/native-tools/waw-tools.ts`, `waw-tools.test.ts`, `tui/src/agent/tools/desktop/shell.ts`, `tui/src/agent/tools/shell-exec-native.test.ts`, `tui/test/native-wiring.test.ts`: `WawTools` `allowedRoots`/`allowRoot`, trusted root registration from `register.ts` / `native-runtime.ts` / `desktop/shell.ts`, `spawn` spy assertion (`REAUDIT-12, 32`).
- `CLAUDE.md`, `docs/tui.md`, `tui/src/host/native-tools/waw-tools.ts`: update stale `39` tool count to `62` (`REAUDIT-33`).

### Boundary Preservation

- `scripts/check-boundaries.mjs` rules are strictly observed (`tui/` never imports `services/`, `web/`, or `desktop/`; `agent/` never imports `host/`). In `T010`, `native-runtime.ts` and `register.ts` use an optional structural `allowRoot?(root: string): Promise<void>` check on `NativeToolPort` so `tui/src/agent/desktop-ports/types.ts` (which carries unrelated `document` WIP edits) does not need modification.

## 2. Design Details & Contracts

### Contract A: Unified Cross-Process Lockfile Protocol (`file_atomic.rs` ↔ `session-file.ts`)

1. **Lock Path**: `<workspace>/.waw/<domain>/<sessionKey>.lock` (for `plans` and `goals`) or `<workspace>/.specify/spec.lock` (for `spec`), always validated via workspace path fencing and `reject_symlink_target` before directory creation or opening.
2. **Lock Payload & Owner Token**:
   - Written on exclusive create (`OpenOptions::create_new(true)` / `open(lockPath, 'wx')`):
     `{"pid":<pid>,"createdAt":<epoch_ms>,"token":"<pid>:<epoch_ms>:<unique_nonce>"}\n`
   - Handle is closed immediately after write (critical on Windows to avoid open-handle sharing violations).
3. **TOCTOU-Free Stale Eviction (`REAUDIT-04`)**:
   - On `AlreadyExists`/`EEXIST`: inspect `symlink_metadata`/`lstat`. Reject symlinks immediately.
   - If age (`now - modified`) exceeds `stale_after` (30s default): compute `evict_path = <lock_path>.evict.<pid>.<nonce>` and attempt `rename(lock_path, evict_path)`.
   - If `rename` succeeds: delete `evict_path` (`remove_file`/`unlink`, ignoring `NotFound`/`ENOENT`), mark `evicted = true`, and retry acquire. A contender NEVER deletes `lock_path` directly by path after `stat`.
   - If `rename` returns `NotFound`/`ENOENT`: another contender already evicted or released the lock -> retry immediately (still subject to overall deadline).
   - If `rename` returns `PermissionDenied`/`EACCES`/`EPERM`/`EBUSY`: do NOT mark `evicted`; fall through to deadline check and jittered sleep (`10..40ms`).
4. **Owner-Token-Checked Release (`REAUDIT-05`)**:
   - In `Drop` (Rust) and `finally` (TS): read `lock_path`, parse JSON, and unlink `lock_path` ONLY IF `parsed.token == owner_token`. If unreadable, missing, or token mismatches (because a stalled holder was evicted), leave the current owner's lock intact.
5. **Bounded Deadline & Windows Delete-Pending Retry (`REAUDIT-06, 07`)**:
   - Both Rust (`Instant::now()`) and TS (`performance.now()`) enforce monotonic deadlines. Even when `evicted` is true, check deadline before looping without sleep so an external stall cannot spin infinitely.
   - On `create_new`/`open('wx')` returning `PermissionDenied` (Windows delete-pending) or `EACCES`/`EPERM`/`EBUSY`, treat identically to contention: check deadline, sleep jittered backoff (`10..40ms`), and retry until deadline.
6. **Locked Corrupt-JSON Quarantine (`REAUDIT-09`)**:
   - Mutating handlers hold the session lock before calling `read_plan_map` / `read_goal` / `readPlan` / `readGoal`.
   - Uncontended readers (`readPlan`, `readGoal`, `listPlans`, `listGoals`) do NOT hold the lock on normal valid reads; ONLY when `JSON.parse` fails do they acquire the session lock (`withLockFile`), re-read the file, re-attempt `JSON.parse`, and quarantine (`.corrupt-<ms>`) ONLY if it is still corrupt inside the lock.

### Contract B: `hello` / `allow_root` / `call` Allowed-Roots (`runtime.rs` ↔ `waw-tools.ts`)

1. **Rust `Runtime` (`runtime.rs`)**:
   - State: `allowed_roots: Arc<Mutex<Option<Vec<PathBuf>>>>`, initialized to `None` (legacy permissive mode when neither `hello` nor `allow_root` configured roots, keeping standalone `new WawTools(binary)` parity tests working seamlessly).
   - `hello` params (`#[serde(default)]`): `{ workspaceRoot?: string, allowedRoots?: string[] }`.
     - If `allowed_roots` or `workspace_root` is provided in `hello`, canonicalize each non-empty root via `path_fence::canonicalize_best_effort` (erroring on empty/unresolvable root) and set `self.allowed_roots = Some(canonical_roots)`. (Note: explicit `allowedRoots: []` sets `Some(vec![])`, enforcing deny-all until `allow_root` registers a root.)
   - New RPC `"allow_root"` (`{ root?: string, roots?: string[] }`):
     - Canonicalize each provided root and append (deduped) to `self.allowed_roots` (promoting `None` -> `Some(vec![...])`).
   - Enforcement on `"call"` and `"shell.start"`:
     - When `self.allowed_roots` is `Some(roots)`:
       - `"call"` requires non-empty `workspaceRoot` (no fallback to `current_dir`), canonicalizes it via `path_fence::canonicalize_best_effort`, and checks `roots.iter().any(|r| path_fence::within_root(r, &canonical_ws))`. On mismatch, returns `ToolResult::error(format!("workspaceRoot not in allowed roots: {}", workspace_root.display()))`.
       - `"shell.start"` canonicalizes `params.cwd` and checks `within_root` against `roots`, returning `Response::error(id, format!("cwd not in allowed roots: {}", params.cwd))` on mismatch.
2. **TS Side (`waw-tools.ts`, `native-runtime.ts`, `register.ts`, `desktop/shell.ts`)**:
   - `WawTools` accepts optional `opts?: { allowedRoots?: string[] }` and exposes `async allowRoot(root: string): Promise<void>`.
   - When `opts?.allowedRoots !== undefined` or `allowRoot()` is called, `strictRoots = true`. `ensure()` sends `hello` with `{ allowedRoots: [...this.allowedRoots] }` (and awaits `helloPromise` before any `call`/`request` proceeds, including after child respawn).
   - `registerDesktopBuiltinTools` (`register.ts`) registers `ports.workspaceRoot` via `allowRoot` at boot; `applyNativeToolRuntime` (`native-runtime.ts`) and `registerDesktopShellTools` (`desktop/shell.ts`) register trusted `host?.workspaceRoot ?? resolveRoot(ctx.sessionId)` / `ports.rootFor(ctx.sessionId)` (NEVER model-supplied `args`) before invoking Rust.
   - Standalone `new WawTools(binary)` without `opts` or `allowRoot()` keeps `strictRoots = false` for backward compatibility with existing parity tests.

### Contract C: `nativeShell` Lifecycle & Stream Cursor (`shell_jobs.rs` ↔ `native-shell-job.ts`)

- `JobRegistry` retains at most `MAX_SETTLED_JOBS = 16` settled jobs (evicting oldest settled jobs > 5s on `start`/`poll`). `shutdown_all()` collects ONLY `!state.settled` jobs, sends `SIGTERM` to all unsettled process groups on Unix, waits once (100ms), then sends `SIGKILL` to still-unsettled groups — bounded O(1) ~100ms shutdown regardless of historical command count.
- `kill_abort(pid, state)` checks `state.settled` inside the 500ms sleeper thread before issuing `SIGKILL`.
- `append_tail` tracks `tail_out_chars` / `tail_err_chars` and trims via `tail.char_indices().nth(drop)` + `tail.drain(..idx)` without `Vec<char>`.
- `NativeShellJob.pollOnce` never rewinds `outSince`/`errSince` below its post-`consume()` value when `outReset`/`errReset` is true (using `Math.max(this.outSince, poll.totalOut)` only if `poll.out.length === 0`), and retries transient RPC errors up to `MAX_CONSECUTIVE_POLL_ERRORS = 5` before settling with error.

### Contract D: `emitNativePlan` / `emitNativeGoal` & `__*` Stripping (`register.ts` ↔ `native-runtime.ts`)

- `native-runtime.ts` strips ALL keys matching `key.startsWith('__')` from raw model `args` BEFORE injecting trusted host keys (`__configDir`, `__sessionId`, `__skillsDir`, `__templatesDir`, `__models`, `__activeModelId`, `__featureSteps`).
- `SHADOW_SAFE` removes `cmd::plan::get` and `cmd::goal::get` so zero mutating tools (including corrupt-JSON rename quarantine) remain in `SHADOW_SAFE`.
- `plan.rs` / `plan/service.ts` / `plan/tools.ts` return `cleared: true` only when an existing non-cleared plan was cleared (`cleared: false` on no-op); `goal.rs` / `goal/tools.ts` include `cleared: true` only when an existing goal was cleared.
- `emitNativePlan` (`register.ts`) skips emit/snapshot on `cmd::plan::clear` unless `parsed.cleared === true`, and on non-`clear` mutations skips emit/snapshot if disk `plan.status === 'cleared'`. `emitNativeGoal` skips emit on `clear` unless `parsed.cleared === true`.

## 3. Risks & Mitigations

| Risk                                                                                                   | Impact                                             | Mitigation                                                                                                                                           | Enforced In                  |
| :----------------------------------------------------------------------------------------------------- | :------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------- |
| R-01: Disturbing unrelated `document`/`waw-doc` WIP edits in `register.ts` or `desktop-ports/types.ts` | Breaks parallel WIP work or pollutes snapshot      | Avoid `desktop-ports/types.ts`, `session.ts`, `http-host.ts`, `composition.ts`; make surgical edits in `register.ts` only                            | `T009`, `T010`               |
| R-02: Parity tests spawning stale `dist/waw-tools.exe` during Waves 2–4                                | False negatives/positives before final rebuild     | Run `cargo test` per wave; use `WAW_TOOLS_BIN=.../target/release/waw-tools.exe` during mid-wave parity checks; run `build.ps1` + full gate in Wave 5 | `T005..T008`, `T010`, `T011` |
| R-03: `allowRoot` breaking standalone `new WawTools(binary)` parity tests                              | Breaks 12+ existing test files                     | Keep `allowed_roots = None` (permissive) until `hello` sets roots or `allow_root` is called; wire `allowRoot` only in host runtime                   | `T010`                       |
| R-04: Non-reentrant `withLockFile` deadlock during `readJsonQuarantining`                              | 10s lock timeout on corrupt files inside mutations | Pass `{ locked: true }` from callers already holding `withLockFile`                                                                                  | `T003`, `T005`, `T006`       |
| R-05: Boundary violation in `scripts/check-boundaries.mjs`                                             | Fails `pnpm lint`                                  | Keep `agent/` free of `host/` imports; keep `plugins/spec/` using `agent/tools/resolve-path.ts` and `local/atomic-rename.ts`                         | `T007`, `T010`, `T011`       |

## 4. Execution Strategy & Wave Graph

- **Wave 1 (Parallel, 0 dependencies, strictly disjoint `ownedPaths`)**:
  - `T001`: `nativeShell` Rust job lifecycle, abort safety, O(1) tail (`REAUDIT-01, 15, 31`)
  - `T002`: `nativeShell` TS stream cursor & transient error retries (`REAUDIT-14, 31`)
  - `T003`: Shared cross-process lockfile protocol & atomic hygiene (`REAUDIT-04, 05, 06, 07, 20, 22` + `REAUDIT-09` helper)
  - `T004`: `emitScoped` empty-string fix, `build.ps1` exit-code check, `spec_sections.rs` UTF-16/heading fixes, `39 -> 62` docs (`REAUDIT-16, 17, 18, 33`)
- **Wave 2 (Parallel, depends on `T003`, strictly disjoint `ownedPaths`)**:
  - `T005`: `goal` cross-process lock & locked quarantine (`REAUDIT-02, 09, 10[goal], 22`)
  - `T006`: `plan` invariants, tightened `planDir`, locked quarantine (`REAUDIT-09, 10[plan], 11, 19, 21, 23, 28, 29`)
  - `T007`: `spec` TS fencing, cross-process `.specify/spec.lock`, `write_workspace_index` fence & `updatedAt` doc (`REAUDIT-03, 08, 26, 27`)
- **Wave 3 (Parallel, `T008` depends on `T003`, `T009` depends on `T005, T006`; strictly disjoint `ownedPaths`)**:
  - `T008`: `path_fence.rs`, `fs.rs`, `skill.rs`, `skill-book/read.ts` hardening (`REAUDIT-24, 25`)
  - `T009`: `native-runtime.ts` `__*` stripping & `SHADOW_SAFE` fix + `register.ts` `emitNativePlan`/`emitNativeGoal` clear race fixes (`REAUDIT-10, 13, 30`)
- **Wave 4 (Depends on `T004, T008, T009`)**:
  - `T010`: `hello`/`allow_root`/`call` allowed-roots contract + `shell-exec-native.test.ts` spy & `native-wiring.test.ts` tests (`REAUDIT-12, 32`)
- **Wave 5 (Depends on `T010`)**:
  - `T011`: Rebuild `native/waw-tools/dist/waw-tools.exe` via `build.ps1` + full Rust/Vitest/snapshot/typecheck/boundary/`OpenWith.exe` verification gate (`REAUDIT-32`)
