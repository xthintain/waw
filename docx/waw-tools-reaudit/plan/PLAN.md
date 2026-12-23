# Technical Plan: `waw-tools` Commit `98cda141` Read-Only Re-Audit

## 1. Affected Files & Boundaries

### Audit Documentation Scope (Tier 2 Create-Only; Tier 1 Archives `runs/`)

- `D:\workspace\waw\docx\waw-tools-reaudit\README.md`
- `D:\workspace\waw\docx\waw-tools-reaudit\plan\SPEC.md`
- `D:\workspace\waw\docx\waw-tools-reaudit\plan\PLAN.md`
- `D:\workspace\waw\docx\waw-tools-reaudit\tasks\INDEX.md`
- `D:\workspace\waw\docx\waw-tools-reaudit\tasks\T001-cross-process-locks-atomicity.md`
- `D:\workspace\waw\docx\waw-tools-reaudit\tasks\T002-path-fencing-symlinks-win-security.md`
- `D:\workspace\waw\docx\waw-tools-reaudit\tasks\T003-spec-plan-logic-ts-rust-parity.md`
- `D:\workspace\waw\docx\waw-tools-reaudit\tasks\T004-host-wiring-nativeshell-shadow-tests.md`
- `D:\workspace\waw\docx\waw-tools-reaudit\tasks\T005-adversarial-verification-synthesis.md`
- `D:\workspace\waw\docx\waw-tools-reaudit\runs\.gitkeep`

### Read-Only Audit Surface (Inspected Only — Never Modified)

- **Baseline & Prior Reports**:
  - Commit `98cda141` (`37` files changed, `+2954/-268`)
  - `D:\workspace\waw\CLAUDE-GAP-AUDIT-20261218-013129\GAP-AUDIT-REPORT.md` (`WAW-AUDIT-01..14`)
  - `D:\workspace\waw\docx\waw-tools-gap-remediation\runs\2026-12-23T00-58-00\VERIFY.md`
- **Lens A (`T001`)**: `native/waw-tools/src/tools/{file_atomic.rs,plan.rs,goal.rs}`, `tui/src/plugins/session-file.ts`, `tui/src/plugins/plan/{service.ts,store.ts,snapshot.ts}`, `tui/src/plugins/goal/store.ts`.
- **Lens B (`T002`)**: `native/waw-tools/src/tools/{spec_store.rs,spec_ops.rs,plan.rs,goal.rs,fs.rs,path_fence.rs,skill.rs}`, `tui/src/plugins/plan/store.ts`, `tui/src/plugins/spec/io.ts`.
- **Lens C (`T003`)**: `native/waw-tools/src/tools/{spec_store.rs,spec_ops.rs,spec_sections.rs,plan.rs,plan_core.rs,plan_templates.rs}`, `tui/src/plugins/spec/*.ts`, `tui/src/plugins/plan/*.ts`, `packages/plan-core/src/*.ts`.
- **Lens D (`T004`)**: `tui/src/agent/tools/desktop/{native-runtime.ts,register.ts,shell.ts}`, `tui/src/agent/tools/shell-budget.ts`, `tui/src/agent/desktop-ports/{types.ts,create.ts}`, `tui/src/feed/feed.ts`, `tui/src/host/{http-host.ts,session.ts}`, `tui/src/host/native-tools/{waw-tools.ts,native-bdy.ts,native-shell-job.ts}`, `native/waw-tools/src/shell_jobs.rs`, `native/waw-tools/build.ps1`, `tui/test/native-{wiring,plan-parity,spec-parity}.test.ts` (+ callers of `ports.emit`, e.g., `tree.ts` if present).

## 2. Design Details & Audit Contracts

### 2.1 Strict Read-Only & Evidence Standard

- Every Wave 1 task (`T001`–`T004`) and Wave 2 task (`T005`) executes under `TypeName: research` (`Model: Gemini Helium (High)`, `Mode: READ-ONLY`, `Workspace: inherit`).
- **Evidence rule**: No finding may be reported without directly reading the exact lines (`file:line`), tracing the concrete call path / interleaving / bypass input, and explaining the failure mode and impact. Speculative or memory-based claims are forbidden.
- **Prior-audit reconciliation**: Every finding in `GAP-AUDIT-REPORT.md` (`WAW-AUDIT-01..14`) touched by `98cda141` must be explicitly checked for partial fixes, regressions, or unaddressed sibling paths (e.g., TS vs Rust, `goal.rs` vs `plan.rs`).

### 2.2 Disjoint Probe Focus by Lens

- **Lens A (`T001` — Concurrency & Locking)**:
  1. `CrossProcessLock::acquire_with` (`file_atomic.rs:117-205`) & `withLockFile` (`session-file.ts:86-180`): Check stale-lock eviction TOCTOU (Process A `stat`s stale lock -> Process B evicts & creates fresh lock -> Process A calls `remove_file`/`unlink` and deletes B's fresh lock!) and `Drop`/release `unlink` without checking lock ownership token/inode/UUID.
  2. `AlreadyExists` vs Windows `PermissionDenied` (`ERROR_ACCESS_DENIED` on pending-delete lockfile) in `create_new(true)` / `open('wx')`, plus `rename_with_retry` error variants.
  3. `goal.rs` (`scoped_lock` in-process only vs TS `tui/src/plugins/goal/store.ts` or host/UI routes): Check whether TS writes goal files concurrently without `withLockFile`, and check `goal.rs` `scoped_lock` key normalization (`workspace.display()` vs canonical path / case on Windows).
  4. `plan.rs` corrupt-file quarantine (`read_plan_or_quarantine` / `rename_with_retry`) & `emitNativePlan` / `PlanSnapshotStore` (`snapshot.ts`) races and out-of-order snapshot writes.
- **Lens B (`T002` — Path Fencing & Cross-Platform Security)**:
  1. `fence_plan_dir` (`plan.rs:68-95`) & `plan/store.ts`: Does `fence_plan_dir` allow `.` or `.waw/plans` or overwrite arbitrary `.waw/<other>` directories (e.g. `.waw/goals`, `.waw/specs`) because `resolve_against_root` only checks root containment, not `.waw/plans/<id>` subdir prefix?
  2. `spec_store.rs` (`fence_rel`, `fence_write_rel`, `ensure_dir_rel`) & `spec_ops.rs`: Check intermediate symlink/junction traversal on `specs/`, `.specify/`, `specs/<id>/`, `contracts/` during `readdir_names`, `mtime_ms`, `read_stage`, `op_read`, `op_analyze`, `seed_templates`, `seed_constitution`, and whether `ensure_dir_rel` rejects intermediate symlink dirs before `create_dir_all`.
  3. TS `localSpecIo` (`tui/src/plugins/spec/io.ts`) under `WAW_TOOL_RUNTIME=ts` or `fallbackTs`: confirm whether it remains unfenced.
  4. `skill::read_main_book` (`skill.rs`) vs `skill::read`, plus Windows edge cases in `path_fence.rs`/`fs.rs` (drive-relative `C:foo`, case-folding, 8.3 short names, trailing dots/spaces, reserved device names `CON`/`NUL`/`PRN`, `\\?\` verbatim prefix vs non-verbatim comparisons) and `planDir` `\` vs `/` cross-surface portability.
- **Lens C (`T003` — Business Logic & TS↔Rust Parity)**:
  1. `spec_store.rs:412-454`: Check `feature_index_unchanged` ignoring `updatedAt` — does any consumer (TS `spec/service.ts`, UI, `op_index`, `scan_workspace`, `advance_stage`) rely on fresh `updatedAt` or artifact mtime drift?
  2. `spec_ops.rs` vs `tui/src/plugins/spec/{service,tools}.ts` and `spec_sections.rs` vs `sections.ts`: compare `op_read`, `op_create`, `op_write`, `op_write_contract`, `op_toggle_task`, `op_analyze` error messages, stage monotonicity, and empty/corrupt file handling.
  3. `plan.rs` vs `tui/src/plugins/plan/{service,store,tools}.ts` & `packages/plan-core/src/*.ts`: check `plan.rs::clear` when no plan exists (returned payload, `emitNativePlan` firing unconditionally vs TS `service.clear` skipping `onChange` when no plan existed), `plan_core.rs` / `plan_templates.rs` invariants.
  4. Multi-project session root mismatch: check whether `cmd::plan::*` / `cmd::goal::*` use `ports.workspaceRoot` while `spec::*` / session tools use `ports.rootFor(ctx.sessionId)` (check `register.ts`, `plan/index.ts`, `goal/index.ts`, `composition.ts`).
- **Lens D (`T004` — Host Wiring, `nativeShell`, `SHADOW_SAFE`, Fallback & Tests)**:
  1. Trace every caller of `ports.emit` across `tui/src/` (including `register.ts`, `tree.ts` if any, etc.) and trace `feed.ts` `emitScoped` / `emit` (`null` vs `undefined` vs `''` for `sessionId`, `requestId` lookup via `states.get(sid)?.checkpoint?.requestId` when `sessionId !== activeId`, `emitNativePlan` reading file synchronously after async/concurrent state or clear).
  2. Trace `nativeShell` from `http-host.ts` → `session.ts` → `feed.ts` (`kernelFeed`) → `composition.ts` → `create.ts` → `shell.ts` → `shell-budget.ts`: verify `WawToolsShellJobs.available()` Windows vs POSIX gating, error/timeout/abort cleanup, and audit `native/waw-tools/src/shell_jobs.rs` + `native-shell-job.ts` for latent bugs now exposed in production POSIX runs.
  3. Check `SHADOW_SAFE` and `fallbackTs` handling in `native-runtime.ts` / `register.ts` (e.g., `spec::index` / `spec::read` write-on-read side effects like `scan_workspace` writing `index.json` or seeding templates/constitution in shadow mode!).
  4. Audit `build.ps1` and `tui/test/native-{wiring,plan-parity,spec-parity}.test.ts` + `native-runtime.test.ts` for test gaps, mocked-out seams, or false-positive assertions.

### 2.3 Wave 2 Adversarial Report Contract (`T005`)

Tier 1 passes all 4 Wave 1 reports into `T005` (`Model: Gemini Helium (High)`, `TypeName: research`). `T005` must output:

1. **Prior Audit (`GAP-AUDIT-REPORT.md`) Remediation Verdict Table** (`WAW-AUDIT-01..14`: `REMEDIATED` | `PARTIALLY_REMEDIATED` | `NOT_REMEDIATED` | `DEFERRED` with `file:line`).
2. **Confirmed Findings Ranked by Severity (`P0` / `P1` / `P2` / `P3`)**: deduplicated, each with `ID`, `Title`, `Severity`, `Category` (`Omission` | `New Regression` | `Latent Bug`), `Locations` (`file:line`), `Root Cause & Trigger`, `Impact`, and `Concrete Minimal Fix`.
3. **Refuted Candidates (`REFUTED`)**: every Wave 1 claim disproven by code/control-flow inspection, with exact counter-evidence (`file:line`).

## 3. Risks & Mitigations

| Risk                                                                                                                 | Impact                                              | Mitigation                                                                                                          | Enforced In               |
| :------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------ | :------------------------ |
| R-01: Subagent attempts file edits or build commands (`cargo build`, `build.ps1`, `git`)                             | Violates strict read-only guarantee or corrupts WIP | Enforce `TypeName: research`, `Mode: READ-ONLY`, `Owned Paths: none`, and explicit non-goals in every `T00N` doc    | `INDEX.md`, `T001`–`T005` |
| R-02: False positives from superficial grep without reading full control flow                                        | Pollutes audit report with invalid findings         | Require full function reads in Wave 1 and mandatory independent re-verification + `REFUTED` list in Wave 2 (`T005`) | `T001`–`T005`             |
| R-03: Pre-existing `document`/`waw-doc` WIP hunks confused with `98cda141` regressions                               | Wastes effort auditing out-of-scope WIP             | Explicitly list WIP exclusion in `SPEC.md` and each task's `Forbidden / Non-goals`                                  | `SPEC.md`, `T001`–`T005`  |
| R-04: Overlooking cross-lens interactions (e.g., `emitNativePlan` sync read + `plan.clear` + `feed.ts` `emitScoped`) | Misses multi-component bugs                         | Wave 2 `T005` explicitly cross-references Wave 1 reports across lenses C & D and A & B                              | `T005`                    |

## 4. Execution Strategy & Wave Graph

- **Wave 1** _(4 parallel disjoint `research` tasks; `Model: Gemini Helium (High)`; `Mode: READ-ONLY`)_:
  - `T001`: Lens A — Cross-Process Locks, Atomicity & State Concurrency
  - `T002`: Lens B — Path Fencing, Symlinks/Junctions & Cross-Platform Security
  - `T003`: Lens C — `spec::*` & `cmd::plan::*` Business Logic & TS↔Rust Parity
  - `T004`: Lens D — Host Event Wiring, `nativeShell`, `SHADOW_SAFE`, Fallback & Build/Test Gaps
- **Wave 2** _(1 adversarial verification & synthesis `research` task; `Model: Gemini Helium (High)`; `Mode: READ-ONLY`)_:
  - `T005` _(depends on `T001, T002, T003, T004`)_: Independent verification of all Wave 1 candidates, false-positive elimination (`REFUTED`), deduplication, prior-audit reconciliation, and severity-ranked (`P0`–`P3`) minimal fix synthesis.
- **Tier 1 Archival**: Tier 1 saves `T001`–`T005` reports and independent verification (`VERIFY.md`) under `docx/waw-tools-reaudit/runs/<YYYY-MM-DDTHH-MM-SS>/`.
