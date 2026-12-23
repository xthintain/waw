# T007: Rust `spec::*` Workspace Path Fencing, Atomic Writes & Per-Workspace Lock

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `T004, T006`

## Goal

Fence all workspace `spec::*` paths in `spec_store.rs` and `spec_ops.rs` via `fs::resolve_against_root` + `reject_symlink_target`, replace raw `fs::write` with `file_atomic::write_bytes_atomic`, and guard `spec_ops` entrypoints with a per-workspace `Mutex` (`WAW-AUDIT-03`, `WAW-AUDIT-06`).

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-gap-remediation\plan\PLAN.md` (§2.3)
- Relevant files:
  - `D:\workspace\waw\native\waw-tools\src\tools\file_atomic.rs` _(created by `T004`)_
  - `D:\workspace\waw\native\waw-tools\src\tools\spec_store.rs` (lines 96–111: `SpecPaths`/`spec_paths`; lines 205–246: `load_template`/`seed_templates`/`seed_constitution`; lines 248–435: `read_artifact`/`scan_feature`/`write_feature_index`/`write_workspace_index`/`scan_feature_entry`/`list_feature_ids`/`scan_workspace`/`advance_stage`)
  - `D:\workspace\waw\native\waw-tools\src\tools\spec_ops.rs` (lines 70–83: `feature_dir`; lines 157–607: `op_index`, `op_read`, `op_write`, `op_create`, `op_write_contract`, `op_toggle_task`, `op_analyze`)
  - `D:\workspace\waw\native\waw-tools\src\tools\spec.rs` (lines 14–169: delegates to `spec_ops::op_*` — no changes needed unless signatures change; keep `op_*` signatures identical!)

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `D:\workspace\waw\native\waw-tools\src\tools\spec_store.rs`
  - `D:\workspace\waw\native\waw-tools\src\tools\spec_ops.rs`
- Forbidden / Non-goals:
  - Do not change the `pub fn op_*` signatures called by `spec.rs`.
  - **CRITICAL**: Do NOT workspace-fence host-supplied `templates_dir` (`__templatesDir` passed to `shipped_template`); it is a host asset directory outside `workspace_root`. Fence ONLY workspace-internal paths (`.specify/`, `specs/`, `contracts/`, etc.).
  - Never acquire the `spec` workspace lock inside `spec_store.rs` (acquire ONLY once at each `op_*` boundary in `spec_ops.rs`, preventing re-entrant deadlock).
  - Keep both `spec_store.rs` and `spec_ops.rs` under 800 lines (`AGENTS.md` limit).
  - Do not run `git commit`, `git push`, or alter remotes.

## Implementation / Research Steps

1. **In `D:\workspace\waw\native\waw-tools\src\tools\spec_store.rs`**:
   - Add `pub workspace_root: PathBuf` to `SpecPaths`.
   - Add `fence_rel(workspace: &Path, rel: &str) -> Result<PathBuf, String>` (rejecting empty/`..`/absolute/drive/UNC, calling `super::fs::resolve_against_root(workspace, rel)`) and `fence_write_rel(workspace: &Path, rel: &str) -> Result<PathBuf, String>` (calling `fence_rel` + `super::path_fence::reject_symlink_target`).
   - Change `spec_paths(workspace_root: &Path) -> Result<SpecPaths, String>` to fence `SPECS_DIR`, `SPECIFY_DIR`, and `CONSTITUTION_PATH` through `fence_rel` (and keep `workspace_root` on `SpecPaths`).
   - Update every disk helper in `spec_store.rs` (`load_template`, `seed_templates`, `seed_constitution`, `read_artifact`, `scan_feature`, `read_stage`, `write_feature_index`, `write_workspace_index`, `scan_feature_entry`, `list_feature_ids`, `scan_workspace`, `advance_stage`) to build/resolve every workspace subdir and file (`.specify/templates`, `.specify/templates/<name>-template.md`, `.specify/index.json`, `specs/<id>`, `specs/<id>/index.json`, `specs/<id>/<artifact>.md`, `specs/<id>/contracts`) through `fence_rel` (reads/dirs) and `fence_write_rel` + `super::file_atomic::write_bytes_atomic` (writes), checking `reject_symlink_target` on directories before `create_dir_all` as well.
   - Replace all 4 raw `fs::write` calls (lines 230, 244, 336, 346) with `super::file_atomic::write_bytes_atomic`.
2. **In `D:\workspace\waw\native\waw-tools\src\tools\spec_ops.rs`**:
   - At the start of all 7 `pub fn op_*` entrypoints (`op_index`, `op_read`, `op_create`, `op_write`, `op_write_contract`, `op_toggle_task`, `op_analyze`), acquire `let _lock = super::file_atomic::scoped_lock("spec", workspace, "workspace"); let _guard = _lock.lock().unwrap_or_else(|e| e.into_inner());` and call `let paths = spec_paths(workspace)?;`.
   - Route `feature_dir`, `contracts_dir`, `contracts/<file>`, `<artifact>.md`, `tasks.md`, and `op_analyze` `read_if` through `spec_store::fence_rel` (for reads) and `spec_store::fence_write_rel` (for writes/dir creation), rejecting symlinked directories and targets.
   - Replace all 5 raw `fs::write` calls (lines 270, 353, 394, 454, 511) with `super::file_atomic::write_bytes_atomic`.
3. **Add Rust unit tests** (`#[cfg(test)] mod tests` in `spec_store.rs` and/or `spec_ops.rs`):
   - Reject symlinked `specs`, `.specify`, `.specify/templates`, `specs/001-x`, `specs/001-x/contracts`, and `specs/001-x/spec.md` pointing outside workspace (`#[cfg(unix)]` + cross-platform tests).
   - Concurrent `op_toggle_task` across threads on the same `tasks.md` toggles two different tasks (`T001`, `T002`) without losing either update or leaving `.tmp` files.
   - `op_create` with external `templates_dir` (`__templatesDir`) succeeds and uses the external template even though `templates_dir` is outside `workspace_root`.

## Verification Gate

- `cargo test --manifest-path native/waw-tools/Cargo.toml` -> expected: exit `0`, 0 warnings, all unit tests pass.

## Blocker Policy

If blocked by missing dependencies, permissions, ambiguity, or failures outside owned paths, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths (or `none`)
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
