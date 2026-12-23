# T002: Lens B — Path Fencing, Symlinks/Junctions & Cross-Platform Security Audit

- **Mode**: `READ-ONLY`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `research`
- **Workspace**: `inherit`
- **Depends On**: `-`

## Goal

Produce a strictly read-only, line-cited audit report covering path fencing, symlink/junction traversal, TS fallback fencing gaps, `skill::*`, and Windows/POSIX path edge cases across Rust (`spec_store.rs`, `spec_ops.rs`, `plan.rs`, `goal.rs`, `fs.rs`, `path_fence.rs`, `skill.rs`) and TS (`plan/store.ts`, `spec/io.ts`) after commit `98cda141`.

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-reaudit\plan\PLAN.md`
- Prior audit reference: `D:\workspace\waw\CLAUDE-GAP-AUDIT-20261218-013129\GAP-AUDIT-REPORT.md` (`WAW-AUDIT-03`, `WAW-AUDIT-07`, `WAW-AUDIT-08`)
- Relevant files:
  - `D:\workspace\waw\native\waw-tools\src\tools\path_fence.rs` (154 lines: `reject_symlink_target`, canonicalization helpers)
  - `D:\workspace\waw\native\waw-tools\src\tools\fs.rs` (729 lines: `resolve_against_root`, Win32 alias/device/drive checks)
  - `D:\workspace\waw\native\waw-tools\src\tools\spec_store.rs` (708 lines: `fence_rel`, `fence_write_rel`, `ensure_dir_rel`, `readdir_names`, `mtime_ms`, `spec_paths`)
  - `D:\workspace\waw\native\waw-tools\src\tools\spec_ops.rs` (695 lines: `op_index`, `op_read`, `op_write`, `op_create`, `op_write_contract`, `op_toggle_task`, `op_analyze`)
  - `D:\workspace\waw\native\waw-tools\src\tools\plan.rs` (798 lines: `plan_file_path`, `fence_plan_dir`, `write_plan`)
  - `D:\workspace\waw\native\waw-tools\src\tools\goal.rs` (451 lines: `goal_file` fencing)
  - `D:\workspace\waw\native\waw-tools\src\tools\skill.rs` (407 lines: `read_main_book` vs `read`)
  - `D:\workspace\waw\tui\src\plugins\plan\store.ts` (133 lines: TS `planDir` fencing in `writePlan`)
  - `D:\workspace\waw\tui\src\plugins\spec\io.ts` (109 lines: `localSpecIo` vs `remoteSpecIo`)
  - `D:\workspace\waw\tui\src\plugins\fs\path-fence.ts` (or TS `resolvePathAgainstRoots` definition — locate via search)

## Owned Paths (Strict Scope)

- Allowed to modify (empty if `READ-ONLY`):
  - _(none — strictly READ-ONLY)_
- Forbidden / Non-goals:
  - Do NOT create, modify, format, or delete any file in the repository.
  - Do NOT run `git commit`, `git push`, `cargo build`, `build.ps1`, or create test symlinks/junctions on disk.
  - Do NOT audit unrelated `document` / `waw-doc` WIP hunks.

## Implementation / Research Steps

1. Audit `plan.rs::fence_plan_dir` (`plan.rs:68-95`) and TS `plan/store.ts::writePlan`:
   - Check whether `fence_plan_dir` permits `.`, `.waw`, `.waw/plans`, or `.waw/goals` (overwriting/clobbering arbitrary `.waw/` subdirectories or root `meta.json`/`todos.json`).
   - Check `planDir` `\` vs `/` cross-surface portability (Rust vs TS, `web` / `desktop` / `tui` consumers).
2. Audit `spec_store.rs` (`fence_rel:137`, `fence_write_rel:144`, `ensure_dir_rel:164`, `readdir_names:252`, `mtime_ms:241`) and `spec_ops.rs`:
   - Check whether intermediate directories (`specs`, `.specify`, `specs/<id>`, `contracts`, `.specify/templates`) can be symlinks/junctions pointing outside `workspace_root` during `readdir_names`, `mtime_ms`, `op_read` (stage/template/constitution reads), `op_analyze`, `seed_templates`, `seed_constitution`, or `ensure_dir_rel` (`create_dir_all` traversing an existing symlink dir!).
   - Check whether `spec_ops::op_read` or `op_analyze` accepts/constructs any unsanitized artifact/feature/contract IDs.
3. Audit TS `tui/src/plugins/spec/io.ts`:
   - Check `localSpecIo` under `WAW_TOOL_RUNTIME=ts` or `fallbackTs: true` (e.g. remote/local fallback) — confirm whether `localSpecIo` lacks path fencing (`resolvePathAgainstRoots` / `lstatSync` symlink rejection) even though Rust `spec_store` was fenced.
4. Audit `skill.rs` (`read_main_book` vs `read`) and `fs.rs` / `path_fence.rs` Windows edge cases:
   - Check drive-relative paths (`C:foo`), case-insensitivity, 8.3 short names (`PROGRA~1`), trailing dots/spaces (`foo.`), reserved device names (`CON`, `NUL`, `AUX`, `COM1`, `LPT1`), and `\\?\` verbatim prefix vs non-verbatim root comparison.

## Verification Gate

- Direct `read_file` verification of every cited `file:line` across `path_fence.rs`, `fs.rs`, `spec_store.rs`, `spec_ops.rs`, `plan.rs`, `goal.rs`, `skill.rs`, `plan/store.ts`, and `spec/io.ts` -> expected: 0 unverified line numbers, 0 workspace modifications, `STATUS: DONE`.

## Blocker Policy

If any required file is unreadable or a path is missing, stop and return `STATUS: BLOCKED` with the exact missing path or error.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: `none`
- `SUMMARY`: Structured markdown report containing:
  1. **Remediation Check (`WAW-AUDIT-03`, `07`, `08`)**: `REMEDIATED` | `PARTIAL` | `NOT_REMEDIATED` with `file:line`
  2. **Candidate Findings**: each with `Title`, `Proposed Severity (P0-P3)`, `Category (Omission | New Regression | Latent Bug)`, `Locations (file:line)`, `Bypass / Attack Vector`, `Impact`, `Suggested Minimal Fix`
  3. **Checked & Clean / Refuted Items**: areas verified safe with `file:line`
- `VERIFICATION`: list of files/line ranges directly read and confirmation of zero writes
- `RISKS_OR_NOTES`: any cross-lens interactions handed off to Wave 2 (`T005`)
