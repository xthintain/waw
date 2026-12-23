# Specification: `waw-tools` Commit `98cda141` Read-Only Re-Audit

## 1. Goal

Perform a rigorous, strictly **READ-ONLY** re-audit of commit `98cda141` (`fix(waw-tools): remediate P1/P2/P3 lock, fence, shadow and host gaps`) and the full 62-tool `native/waw-tools` + TS host wiring surface to uncover:

1. Any **omissions or incomplete remediations** against the prior audit (`D:\workspace\waw\CLAUDE-GAP-AUDIT-20261218-013129\GAP-AUDIT-REPORT.md`).
2. Any **new logic bugs, race conditions, security bypasses, or regressions** introduced by `98cda141` across Rust (`native/waw-tools`) and TypeScript (`tui/` & `packages/plan-core`).

## 2. Scope

### In Scope

- **Wave 1 — Lens A (`T001`: Cross-Process Locks, Atomicity & State Concurrency)**:
  - `native/waw-tools/src/tools/{file_atomic,plan,goal}.rs`
  - `tui/src/plugins/session-file.ts`, `tui/src/plugins/plan/{service,store,snapshot}.ts`, `tui/src/plugins/goal/store.ts`
  - Specific probes: TOCTOU stale-lock eviction race, `Drop`/unlink deleting another owner's lock without lock-token/owner check, `goal.rs` vs TS `goal/store.ts` cross-process locking, `plan` `clear` / `emitNativePlan` / `PlanSnapshotStore` races, Windows `AlreadyExists` vs `PermissionDenied` (`ERROR_ACCESS_DENIED`) on `create_new` / `open('wx')`, `plan.rs` corrupt-file quarantine race.
- **Wave 1 — Lens B (`T002`: Path Fencing, Symlinks/Junctions & Cross-Platform Security)**:
  - `native/waw-tools/src/tools/{spec_store,spec_ops,plan,goal,fs,path_fence,skill}.rs`
  - `tui/src/plugins/plan/store.ts`, `tui/src/plugins/spec/io.ts`
  - Specific probes: `fence_plan_dir` allowing `.` or `.waw/plans` or arbitrary `.waw/...` overwrites; `spec_store.rs` `fence_rel` / `fence_write_rel` / `ensure_dir_rel` symlink/junction bypasses on intermediate dirs, `readdir_names`, `mtime_ms`, `op_read` stage scan, or `op_analyze`; TS `localSpecIo` unfenced under `WAW_TOOL_RUNTIME=ts` or fallback; `skill::read_main_book` vs `skill::read`; Windows drive-letter/case/8.3/trailing-dot/reserved-device-name edge cases; `planDir` `\` vs `/` cross-surface portability.
- **Wave 1 — Lens C (`T003`: `spec::*` & `cmd::plan::*` Business Logic & TS↔Rust Parity)**:
  - `native/waw-tools/src/tools/{spec_store,spec_ops,spec_sections,plan,plan_core,plan_templates}.rs`
  - `tui/src/plugins/spec/*.ts`, `tui/src/plugins/plan/*.ts`, `packages/plan-core/src/*.ts`
  - Specific probes: `feature_index_unchanged` ignoring `updatedAt` staleness; `op_create` / `op_write` / `op_toggle_task` error handling & stage monotonicity; `plan.rs` `clear` emit/write parity vs TS `service.clear` (clearing when no plan exists; `emitNativePlan` unconditional firing vs TS `onChange`); `cmd::plan::*` / `cmd::goal::*` using `ports.workspaceRoot` vs `ports.rootFor(ctx.sessionId)` in multi-project sessions.
- **Wave 1 — Lens D (`T004`: Host Event Wiring, `nativeShell`, `SHADOW_SAFE`, Fallback & Build/Test Gaps)**:
  - `tui/src/agent/tools/desktop/{native-runtime,register,shell}.ts`, `tui/src/agent/tools/shell-budget.ts`
  - `tui/src/agent/desktop-ports/{types,create}.ts`, `tui/src/feed/feed.ts`, `tui/src/host/{http-host,session}.ts`
  - `tui/src/host/native-tools/{waw-tools,native-bdy,native-shell-job}.ts`, `native/waw-tools/build.ps1`, `tui/test/native-*.test.ts`
  - Specific probes: Every caller of `ports.emit` (`tree.ts`, `register.ts`, etc.) and `feed.ts` `emit` / `emitScoped` (`null` vs `undefined` vs `''`, `requestId` mismatch when `sessionId !== activeId`, synchronous `emitNativePlan` file read vs async event); `nativeShell` reaching `shell.ts` via `kernelFeed` (Windows vs POSIX `WawToolsShellJobs.available()`, error/timeout/abort cleanup, latent bugs in `shell_jobs.rs` / `native-shell-job.ts`); `SHADOW_SAFE` and `fallbackTs` edge cases (`spec::index` / `spec::read`); test gaps or false-positive assertions in `native-wiring.test.ts`, `native-plan-parity.test.ts`, `native-spec-parity.test.ts`.
- **Wave 2 — Adversarial Verification & Synthesis (`T005`)**:
  - Reads all Wave 1 findings (`T001`..`T004`), independently verifies EVERY candidate against live code (`file:line`), eliminates false positives into an explicit `REFUTED` table, deduplicates overlaps, cross-checks against `GAP-AUDIT-REPORT.md` (`WAW-AUDIT-01..14`), and ranks confirmed findings (`P0`/`P1`/`P2`/`P3`) with concrete minimal fixes.

### Explicit Non-Goals

- **STRICT READ-ONLY**: No Tier 2 or Tier 3 task may modify, format, create, or delete ANY repository source file, test file, or config file (`Mode: READ-ONLY`, `Owned Paths: none`, `TypeName: research`). Tier 3 returns structured markdown reports via `send_message`; Tier 1 archives them under `runs/<timestamp>/`.
- Do **NOT** audit, modify, or revert pre-existing unrelated `document` / `waw-doc` WIP hunks.
- Do **NOT** run `git commit`, `git push`, `cargo build`, `build.ps1`, or destructive/state-mutating commands.
- Do **NOT** trigger Windows GUI popups (`OpenWith.exe` delta must remain `0`).

## 3. Acceptance Scenarios & Convergence Gates

1. **Scenario 1 (Wave 1 Disjoint Lens Completeness)**: Given all 4 Wave 1 `research` subagents (`T001`–`T004`) inspect their assigned live files, each returns a structured report with exact `file:line` citations, explicit `CONFIRMED` / `OMISSION` / `REFUTED` sections, and zero repo mutations.
   - Verified by: Tier 1 inspects `T001`–`T004` reports and checks `git status --porcelain` shows zero new/modified repo source files -> expected: all 4 reports complete with verbatim `file:line` evidence.
2. **Scenario 2 (Wave 2 Adversarial Verification & Prior-Audit Reconciliation)**: Given `T001`–`T004` outputs plus `GAP-AUDIT-REPORT.md`, `T005` independently verifies every candidate claim against live code, produces a deduplicated severity-ranked list (`P0`–`P3`) + `REFUTED` table + remediation status for `WAW-AUDIT-01..14` + concrete minimal fixes.
   - Verified by: Tier 1 archives `T001`–`T005` reports and records independent spot-check & `VERIFY.md` under `docx/waw-tools-reaudit/runs/<timestamp>/` -> expected: `VERIFY.md` `Overall Status: PASSED`, zero unverified claims.
3. **Scenario 3 (Strict Read-Only & WIP Preservation)**: Throughout the entire audit, no source, test, config, `native/waw-tools/dist/`, or pre-existing `docx/` files outside `docx/waw-tools-reaudit/` are modified.
   - Verified by: `git status --porcelain` diffed before/after audit (excluding `docx/waw-tools-reaudit/`) -> expected: identical pre-existing worktree state, `OpenWith.exe` delta = `0`.
