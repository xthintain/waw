# Specification: WAW-Tools Re-Audit Full Remediation (`REAUDIT-01..33`)

## 1. Goal

Remediate all 33 confirmed findings (`REAUDIT-01..33`, comprising 5 P1, 12 P2, and 16 P3 defects) from the post-`98cda141` re-audit across Rust (`native/waw-tools`) and TypeScript (`tui/`), rebuild `native/waw-tools/dist/waw-tools.exe`, and prove full closure via Rust unit tests, TS Vitest parity/security suites, `typecheck`, `check-boundaries.mjs`, and Windows silent-process checks.

## 2. Scope

### In Scope

- **Wave 1 (`REAUDIT-01, 14, 15, 16, 17, 18, 31, 33`)**:
  - `nativeShell` Rust job lifecycle (`shell_jobs.rs`): settled-job eviction/pruning, `shutdown_all()` skipping settled jobs and batching unsettled termination, `kill_abort` checking `state.settled` before `SIGKILL`, and zero-`Vec<char>` UTF-8 char-boundary `append_tail`.
  - `nativeShell` TS client (`native-shell-job.ts`): monotonic `outSince`/`errSince` cursor handling on `outReset`/`errReset` and bounded transient RPC poll error recovery.
  - Host `emitScoped`/`emit` empty `sessionId === ''` normalization (`feed.ts`), `build.ps1` `$LASTEXITCODE` fail-fast check, `spec_sections.rs` UTF-16 pagination & `#`-only heading parity, and updating stale `39` tool count references to `62` (`CLAUDE.md`, `docs/tui.md`, `waw-tools.ts`).
- **Wave 1 Lock Foundation (`REAUDIT-04, 05, 06, 07, 20, 22`)**:
  - Coherent cross-process lockfile protocol (`file_atomic.rs`, `session-file.ts`): owner token verification before unlock, TOCTOU-free atomic-rename stale eviction, bounded non-spinning contention loop with monotonic deadline (`performance.now()`), Windows `PermissionDenied`/`EACCES`/`EPERM`/`EBUSY` delete-pending retry, `create_new`/`wx` temp files, transient-only rename retries, normalized/pruned `scoped_lock`, and lock-aware corrupt-JSON quarantine helper.
- **Wave 2 (`REAUDIT-02, 03, 08, 09, 11, 19, 21, 23, 26, 27, 28, 29`)**:
  - Roll cross-process locks & locked corrupt-file quarantine across `goal` (`goal.rs`, `goal/{store,index,tools}.ts`, `pursuit/index.ts`), `plan` (`plan.rs`, `plan/{store,service,tools}.ts`), and `spec` (`spec_ops.rs`, `spec_store.rs`, `spec/{io,service,index}.ts`).
  - Fence TS `localSpecIo` (`createLocalSpecIo(workspaceRoot)`) via `resolvePathAgainstRoots` + intermediate symlink checks and atomic writes (temp + `renameWithRetry`).
  - Enforce `plan` invariants: restrict `fence_plan_dir`/`fencePlanDir` strictly to `.waw/plans/<safe-id>` with intermediate symlink checks, key writes by caller `session_key`, write mirrors before main file, normalize `planDir` with `/` separators, align absent `planDir` refusal, and validate `update_todo` `status` at runtime.
  - Route `spec_store.rs` `write_workspace_index` via `fence_write_rel` and document intentional `updatedAt` exclusion in `feature_index_unchanged`.
- **Wave 3 (`REAUDIT-10, 13, 24, 25, 30`)**:
  - Harden `path_fence.rs`, `fs.rs`, `skill.rs`, and `skill-book/read.ts`: extended Windows device names (`CONIN$`, `CONOUT$`, `CLOCK$`, `COM0`, `LPT0`, superscripts), `\\?\` verbatim prefix normalization, canonicalized `fs::remove` root guard, and `skills_dir` containment + Win32 segment validation.
  - Strip all model-supplied `__*` internal host keys in `native-runtime.ts`, remove `cmd::plan::get`/`cmd::goal::get` from `SHADOW_SAFE` (so `SHADOW_SAFE` contains zero disk-mutating tools), and fix `emitNativePlan`/`emitNativeGoal` in `register.ts` against no-op `clear` and concurrent `clear` races.
- **Wave 4 (`REAUDIT-12, 32`)**:
  - Implement backward-compatible `hello`/`allow_root`/`call`/`shell.start` allowed-roots contract across `runtime.rs`, `waw-tools.ts`, `native-runtime.ts`, `register.ts`, and `desktop/shell.ts`, plus final wiring/regression tests (`shell-exec-native.test.ts` spy, `native-wiring.test.ts`, `waw-tools.test.ts`).
- **Wave 5 (`REAUDIT-32` & Final Gate)**:
  - Rebuild `native/waw-tools/dist/waw-tools.exe` via `build.ps1` and run all Rust, Vitest, snapshot, typecheck, boundary, and Windows process-leak checks.

### Explicit Non-Goals

- Do NOT modify any `ToolDefinition` `name`, `description`, `usage`, `inputSchema`, `source`, `scope`, or `category` (`tui/test/tool-catalog.snapshot.test.ts` must pass untouched).
- Do NOT disturb pre-existing unrelated `document`/`waw-doc` WIP changes in `register.ts`, `desktop-ports/*`, `session.ts`, `http-host.ts`, `composition.ts`, `tool-catalog.snapshot.json`, etc. Avoid editing `session.ts`, `http-host.ts`, `composition.ts`, and `desktop-ports/*`.
- Do NOT modify existing docs in `D:\workspace\waw\docx\waw-tools-gap-remediation\` or `D:\workspace\waw\docx\waw-tools-reaudit\`.
- Do NOT run `git commit`, `git push`, or alter remotes inside Tier 3 tasks.

## 3. Acceptance Scenarios & Convergence Gates

1. **Scenario 1 — Rust Sidecar & Cross-Process Lock Correctness**: Given concurrent Rust and TS callers contending on `.waw/plans/<session>.lock`, `.waw/goals/<session>.lock`, and `.specify/spec.lock` (including stale locks, stalled holders, and Windows sharing violations), when all writers finish, then zero updates are lost, no `.tmp` or stale `.lock` leaks remain, and no holder unlinks another holder's lock.
   - Verified by: `cargo test --manifest-path native/waw-tools/Cargo.toml` and `pnpm.cmd --filter @waw/tui test -- src/plugins/session-file.test.ts test/native-plan-parity.test.ts test/native-goal-parity.test.ts test/native-spec-parity.test.ts` -> expected: exit `0`, all assertions pass.
2. **Scenario 2 — `nativeShell` Lifecycle & Output Stream**: Given 25+ settled jobs and >1 MiB stdout ring-buffer eviction, when `shutdown_all()` or `NativeShellJob` polls run, then `shutdown_all()` skips settled PIDs and completes well under `1500ms`, `kill_abort` skips `SIGKILL` on settled jobs, and `NativeShellJob` emits zero duplicated output bytes.
   - Verified by: `cargo test --manifest-path native/waw-tools/Cargo.toml shell_jobs` and `pnpm.cmd --filter @waw/tui test -- src/host/native-tools/native-shell-job.test.ts src/agent/tools/shell-exec-native.test.ts` -> expected: exit `0`.
3. **Scenario 3 — Security Boundary Closure (`localSpecIo`, `__*`, `planDir`, `skill`, `allowedRoots`)**: Given traversal/symlink/junction inputs, spoofed `__templatesDir`/`__sessionId` args, non-`.waw/plans/<id>` `planDir`, Win32 device names (`CONIN$`, `COM0`, `COM¹`), or unauthorized `workspaceRoot` on strict `WawTools`, when invoked via Rust or TS HTTP routes, then all escapes and unauthorized roots fail closed.
   - Verified by: `pnpm.cmd --filter @waw/tui test -- test/host-spec-routes.test.ts test/native-spec-parity.test.ts test/native-skill-parity.test.ts test/native-tools-parity.test.ts src/agent/tools/desktop/native-runtime.test.ts src/host/native-tools/waw-tools.test.ts test/native-wiring.test.ts` -> expected: exit `0`.
4. **Scenario 4 — Build, Snapshot, Typecheck & Architecture Boundaries**: Given all edits applied and `dist/waw-tools.exe` rebuilt via `build.ps1`, when gates run on Windows, then `build.ps1` exits `0` (and fails fast if `cargo` fails), `tool-catalog.snapshot.test.ts` passes untouched, `typecheck` passes, `check-boundaries.mjs` reports 0 errors, and `OpenWith.exe` process delta is `0`.
   - Verified by: `powershell -NoProfile -ExecutionPolicy Bypass -File native/waw-tools/build.ps1; pnpm.cmd --filter @waw/tui typecheck; node scripts/check-boundaries.mjs; pnpm.cmd --filter @waw/tui test` -> expected: exit `0`, zero failures, zero `OpenWith.exe` delta.
