# T004: Add Shared Rust `file_atomic` & Cross-Process Lock Primitives

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `-`

## Goal

Create `native/waw-tools/src/tools/file_atomic.rs` (and expose it from `mod.rs`) providing unique-temp atomic writes (`reject_symlink_target` + `rename_with_retry`), per-(domain, workspace, key) `Mutex` table, and cross-process atomic `create_new` lockfile guard with stale-lock eviction.

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-gap-remediation\plan\PLAN.md` (§2.1)
- Relevant files:
  - `D:\workspace\waw\native\waw-tools\src\tools\mod.rs` (lines 1–30: module declarations)
  - `D:\workspace\waw\native\waw-tools\src\tools\plan.rs` (lines 54–103: existing `session_lock`, `rename_with_retry`, `write_json_atomic` pattern to generalize)
  - `D:\workspace\waw\native\waw-tools\src\tools\path_fence.rs` (lines 143–154: `reject_symlink_target`)

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `D:\workspace\waw\native\waw-tools\src\tools\file_atomic.rs` _(create)_
  - `D:\workspace\waw\native\waw-tools\src\tools\mod.rs`
- Forbidden / Non-goals:
  - Do not modify `plan.rs`, `goal.rs`, `spec_store.rs`, or `spec_ops.rs` in this task (those belong to `T006` and `T007`).
  - Do not add any external crates to `Cargo.toml` (use only `std` and existing `serde_json`).
  - Do not run `git commit`, `git push`, or alter remotes.

## Implementation / Research Steps

1. Create `D:\workspace\waw\native\waw-tools\src\tools\file_atomic.rs` with:
   - `unique_temp_path(target: &Path) -> PathBuf`: uses `static TMP_SEQ: AtomicU64 = AtomicU64::new(0);` to return `<target>.<pid>.<seq>.tmp`.
   - `rename_with_retry(from: &Path, to: &Path) -> Result<(), String>`: Windows backoff `[20, 40, 80, 160]` ms (POSIX single attempt), cleaning up `from` on final error.
   - `write_bytes_atomic(file: &Path, bytes: &[u8]) -> Result<(), String>`: calls `super::path_fence::reject_symlink_target(file)?`, creates parent dir if needed, writes to `unique_temp_path(file)`, and calls `rename_with_retry`.
   - `write_json_atomic(file: &Path, value: &Value) -> Result<(), String>`: pretty-prints `value` with trailing `\n` and delegates to `write_bytes_atomic`.
   - `scoped_lock(domain: &str, workspace: &Path, key: &str) -> Arc<Mutex<()>>`: shared `OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>>` keyed by `format!("{domain}\0{}\0{key}", workspace.display())`.
   - `CrossProcessLock` RAII struct with `acquire(lock_path: &Path) -> Result<Self, String>` and `acquire_with(lock_path: &Path, timeout: Duration, stale_after: Duration) -> Result<Self, String>`:
     - Checks `reject_symlink_target(lock_path)?` and ensures parent dir exists.
     - Opens `OpenOptions::new().write(true).create_new(true).open(lock_path)`, writes `{"pid":<pid>,"createdAt":<ms>}\n`, and **drops/closes the `File` immediately** before returning `CrossProcessLock { path }`.
     - On `ErrorKind::AlreadyExists`: inspects `fs::metadata(lock_path)` `modified()`; if age > `stale_after` (default 30s), best-effort `fs::remove_file(lock_path)` (ignoring `NotFound`) and retry immediately; otherwise sleeps 10–40ms up to `timeout` (default 10s).
     - `impl Drop for CrossProcessLock`: best-effort `let _ = fs::remove_file(&self.path);`.
2. Add `pub mod file_atomic;` in `D:\workspace\waw\native\waw-tools\src\tools\mod.rs` (in alphabetical order).
3. Add `#[cfg(test)] mod tests` in `file_atomic.rs` covering:
   - `unique_temp_path` produces distinct paths for consecutive calls.
   - `write_bytes_atomic` writes cleanly, leaves no `.tmp` files, and refuses a symlink target (`#[cfg(unix)]` / Windows where supported, or tested via `reject_symlink_target`).
   - `CrossProcessLock::acquire_with` blocks/waits until released across threads, evicts a stale lockfile whose mtime is backdated beyond `stale_after`, and cleans up the lockfile on `Drop`.

## Verification Gate

- `cargo test --manifest-path native/waw-tools/Cargo.toml file_atomic` -> expected: exit `0`, 0 warnings, all unit tests pass.
- `cargo test --manifest-path native/waw-tools/Cargo.toml` -> expected: exit `0`, 0 warnings.

## Blocker Policy

If blocked by missing dependencies, permissions, ambiguity, or failures outside owned paths, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths (or `none`)
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
