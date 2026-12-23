# T003: Unified Cross-Process Lockfile Protocol & Atomic File Hygiene

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `-`

## Goal

Fix `REAUDIT-04`, `REAUDIT-05`, `REAUDIT-06`, `REAUDIT-07`, `REAUDIT-20`, `REAUDIT-22`, and provide the lock-aware quarantine primitive for `REAUDIT-09` across `native/waw-tools/src/tools/file_atomic.rs` and `tui/src/plugins/session-file.ts` (+ `session-file.test.ts`).

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-reaudit-remediation\plan\PLAN.md` (Contract A)
- Relevant files:
  - `D:\workspace\waw\native\waw-tools\src\tools\file_atomic.rs` (lines 1-397)
  - `D:\workspace\waw\tui\src\plugins\session-file.ts` (lines 1-194)
  - `D:\workspace\waw\tui\src\plugins\session-file.test.ts` (lines 1-139)

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `D:\workspace\waw\native\waw-tools\src\tools\file_atomic.rs`
  - `D:\workspace\waw\tui\src\plugins\session-file.ts`
  - `D:\workspace\waw\tui\src\plugins\session-file.test.ts`
- Forbidden / Non-goals:
  - Do not edit `plan/`, `goal/`, `spec/`, or `local/atomic-rename.ts`.
  - Do not run `git commit` / `git push` or alter remotes.

## Implementation Steps

1. **Owner-token lockfiles (`REAUDIT-05`)**:
   - In both `file_atomic.rs` (`CrossProcessLock`) and `session-file.ts` (`withLockFile`), generate a unique owner token per acquisition (`format!("{}:{}:{seq:08x}-{}", std::process::id(), now_millis(), random_hex(8))` in Rust using `super::plan_core::random_hex` or atomic counter + `now_millis`; `${process.pid}:${Date.now()}:${randomUUID()}` in TS).
   - Write `{"pid":<pid>,"createdAt":<ms>,"token":"<owner_token>"}\n` into the lockfile before closing the handle.
   - Store `token` on `CrossProcessLock` / in `withLockFile`. On release (`Drop` / `finally`), read `lock_path`, parse JSON, and unlink `lock_path` **ONLY IF** `parsed["token"] == owner_token` (ignoring missing/unreadable files). Never unlink another holder's lockfile!
2. **TOCTOU-free stale lock eviction (`REAUDIT-04`)**:
   - On `AlreadyExists` / `EEXIST`: after checking `symlink_metadata` / `lstat` (refusing symlinks!) and verifying age `> stale_after`:
     - Construct a unique sibling eviction path `<lock_path>.evict.<pid>.<nonce>`.
     - Atomically claim the stale lock via `fs::rename(&lock_path, &evict_path)` (Rust) / `rename(lockPath, evictPath)` (TS).
     - If `rename` succeeds: `remove_file`/`unlink` ONLY `evict_path` (ignoring `NotFound`/`ENOENT`), mark `evicted = true`, and continue.
     - If `rename` fails with `NotFound`/`ENOENT`: another contender already evicted or released it -> mark `evicted = true` and continue.
     - If `rename` fails with Windows transient access/sharing errors (`PermissionDenied`, or `EPERM`/`EACCES`/`EBUSY`): do NOT mark `evicted`; fall through to deadline check + jittered backoff sleep!
     - Never call `remove_file(lock_path)` or `unlink(lockPath)` directly during stale eviction.
3. **Eliminate TS infinite spin & add Windows delete-pending retries (`REAUDIT-06, 07`)**:
   - In `session-file.ts:withLockFile`: use monotonic `performance.now()` for `deadline` (`const deadline = performance.now() + timeoutMs`). Always check `if (performance.now() >= deadline) throw ...` BEFORE continuing even when `evicted` is `true`!
   - On `open(lockPath, 'wx')` / `OpenOptions::create_new(true)`:
     - In TS: if `code === 'EACCES' || code === 'EPERM' || code === 'EBUSY'` (Windows delete-pending or transient scan hold), treat as contention (check `deadline`, sleep jittered backoff `10..40ms`, retry) rather than throwing immediately!
     - In Rust: if `error.kind() == io::ErrorKind::PermissionDenied` (on Windows, or `raw_os_error()` in `[Some(5), Some(32), Some(33)]`), check `start.elapsed() >= timeout`, sleep backoff, and retry rather than aborting immediately!
4. **Scoped lock key normalization & pruning (`REAUDIT-20`)**:
   - In `file_atomic.rs:scoped_lock`: normalize `workspace` via `super::path_fence::canonicalize_best_effort(workspace)` (falling back to `workspace.to_path_buf()`), and on `cfg!(windows)` strip any `\\?\` verbatim prefix and lowercase the key so `C:\ws`, `c:/ws/`, and `C:\ws\.` map to the same `Mutex`.
   - When `guard.len() > 256`, prune unused entries (`guard.retain(|_, v| Arc::strong_count(v) > 1)`).
5. **Atomic helper hygiene & lock-aware quarantine (`REAUDIT-22, 09`)**:
   - In `file_atomic.rs:rename_with_retry`: on Windows, only retry when `error.kind() == io::ErrorKind::PermissionDenied` or `matches!(error.raw_os_error(), Some(5 | 32 | 33))`; return structural errors (`NotFound`, `AlreadyExists`, etc.) immediately.
   - In `file_atomic.rs:write_bytes_atomic` and `session-file.ts:writeJsonAtomic`: create temp file exclusively (`OpenOptions::new().write(true).create_new(true).open(&tmp)` / `open(tmp, 'wx')`), write all bytes, close, then `rename_with_retry` / `renameWithRetry`.
   - In `session-file.ts:readJsonQuarantining`: extend signature backward-compatibly to `readJsonQuarantining<T>(file: string, opts?: { lockPath?: string; locked?: boolean }): Promise<T | null>`:
     - On `JSON.parse` failure: if `opts?.locked === true` or `!opts?.lockPath`, quarantine directly (`renameWithRetry(file, `${file}.corrupt-${Date.now()}`)`); if `opts?.lockPath` and `!opts.locked`, acquire `withLockFile(opts.lockPath, ...)` -> re-read `file` -> re-attempt `JSON.parse` (returning parsed value if concurrent writer succeeded!) -> only quarantine inside the lock if still corrupt!
6. **Tests (`REAUDIT-32`)**:
   - In `file_atomic.rs`: add tests for (a) owner-token `Drop` NOT deleting a lock replaced after eviction, (b) stale eviction via rename leaving no `.evict.*` files, (c) `scoped_lock` normalizing case/slash variants on Windows/POSIX, (d) `rename_with_retry` failing fast on `NotFound`.
   - In `session-file.test.ts`: add tests for (a) owner-token `finally` NOT unlinking a lock replaced during stalled holder execution, (b) `EPERM`/`EACCES` on `open`/`unlink` respecting `timeoutMs` without infinite spin, (c) `readJsonQuarantining` with `lockPath` recovering valid JSON written concurrently before quarantine, and quarantining persistently corrupt JSON under lock.

## Verification Gate

- `cargo test --manifest-path D:\workspace\waw\native\waw-tools\Cargo.toml file_atomic` -> expected: exit `0`.
- `pnpm.cmd --filter @waw/tui test -- src/plugins/session-file.test.ts` -> expected: exit `0`.

## Blocker Policy

If blocked by compiler/runtime errors or boundary conflicts outside owned paths, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths (or `none`)
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
