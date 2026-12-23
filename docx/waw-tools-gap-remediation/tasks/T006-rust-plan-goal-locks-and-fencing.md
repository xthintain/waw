# T006: Rust `plan.rs` Cross-Process Lock & `planDir` Fencing + `goal.rs` Lock & Fencing

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `T004`

## Goal

Update `native/waw-tools/src/tools/plan.rs` (`WAW-AUDIT-02`, `WAW-AUDIT-07`) and `native/waw-tools/src/tools/goal.rs` (`WAW-AUDIT-09`) to use `file_atomic` locking, unique temp filenames, and strict workspace path fencing, with Rust unit tests.

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-gap-remediation\plan\PLAN.md` (§2.1, §2.2)
- Relevant files:
  - `D:\workspace\waw\native\waw-tools\src\tools\file_atomic.rs` _(created by `T004`)_
  - `D:\workspace\waw\native\waw-tools\src\tools\plan.rs` (lines 54–186: `session_lock`, `write_json_atomic`, `write_plan`; lines 233–492: mutating handlers; lines 494–631: tests)
  - `D:\workspace\waw\native\waw-tools\src\tools\goal.rs` (lines 39–109: `goal_file`, `read_goal`, `write_goal`; lines 254–339: `get`, `update`, `control`)
  - `D:\workspace\waw\native\waw-tools\src\tools\fs.rs` (lines 20–64: `resolve_against_root`)

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `D:\workspace\waw\native\waw-tools\src\tools\plan.rs`
  - `D:\workspace\waw\native\waw-tools\src\tools\goal.rs`
- Forbidden / Non-goals:
  - Do not modify `file_atomic.rs`, `spec_store.rs`, `spec_ops.rs`, or `fs.rs`.
  - Keep both `plan.rs` and `goal.rs` well under 800 lines (`AGENTS.md` limit).
  - Do not run `git commit`, `git push`, or alter remotes.

## Implementation / Research Steps

1. **In `D:\workspace\waw\native\waw-tools\src\tools\plan.rs`**:
   - Replace local `session_lock`, `rename_with_retry`, and `write_json_atomic` with `super::file_atomic::{rename_with_retry, scoped_lock, write_json_atomic, CrossProcessLock}`.
   - Add `plan_lock_path(workspace: &Path, session: Option<&str>) -> Result<PathBuf, String>` resolving `.waw/plans/{session_key}.lock` via `super::fs::resolve_against_root`, and acquire `let _xlock = CrossProcessLock::acquire(&plan_lock_path(workspace, session)?)` right after acquiring `session_lock` in `create`, `add_todo`, `update_todo`, `delete_todo`, `update`, and `clear` (propagating lock errors via `json_err`).
   - Add `fence_plan_dir(workspace: &Path, raw: &str) -> Result<PathBuf, String>`:
     - Reject empty string, `Path::new(raw).is_absolute()`, `has_root()`, Windows drive/UNC (`raw.starts_with("\\\\")`, `bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'`), or any `Component::ParentDir` / `Component::Prefix` / `Component::RootDir`.
     - Resolve via `super::fs::resolve_against_root(workspace, raw)?`.
     - Call `super::path_fence::reject_symlink_target(&dir)?` (and if `dir` exists, verify it is a directory, not a symlink).
   - Call `fence_plan_dir(workspace, plan_dir_raw)?` inside `write_plan` before writing `meta.json` and `todos.json` (both via `file_atomic::write_json_atomic`, which also rejects symlink targets).
   - Add Rust unit tests in `plan.rs`:
     - `fence_plan_dir` rejects `../../outside`, absolute paths, drive-prefixed/UNC paths, and symlinked `planDir` targets (`#[cfg(unix)]` / cross-platform lexical tests).
     - `write_plan` refuses tampered `planDir` without creating files outside workspace.
     - Concurrent threads calling `add_todo` on the same session preserve every todo via `CrossProcessLock` + `session_lock`.
2. **In `D:\workspace\waw\native\waw-tools\src\tools\goal.rs`**:
   - Change `goal_file(root: &Path, id: Option<&str>) -> Result<PathBuf, String>` to call `super::fs::resolve_against_root(root, &format!(".waw/goals/{}.json", session_key(id)))`.
   - Update `read_goal` to handle `goal_file(...).ok()?` (failing closed as `None` if fenced out, matching `plan.rs`), and `write_goal` to use `file_atomic::write_json_atomic(&file, &Value::Object(goal.clone()))` (unique temp filename `pid + seq`, `reject_symlink_target`, `rename_with_retry`).
   - Acquire `super::file_atomic::scoped_lock("goal", root, &session_key(Some(&session)))` in `get`, `update`, and `control`.
   - Add Rust unit tests in `goal.rs` covering concurrent `update`/`control` calls on the same session (no lost updates or `.tmp` collisions) and refusing a symlinked `.waw/goals/s1.json` outside workspace.

## Verification Gate

- `cargo test --manifest-path native/waw-tools/Cargo.toml` -> expected: exit `0`, 0 warnings, all tests pass.

## Blocker Policy

If blocked by missing dependencies, permissions, ambiguity, or failures outside owned paths, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths (or `none`)
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
