# T001: `nativeShell` Rust Job Lifecycle, Abort Safety & Tail Trimming

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `-`

## Goal

Fix `REAUDIT-01`, `REAUDIT-15`, and `REAUDIT-31` (Rust half) in `native/waw-tools/src/shell_jobs.rs` so settled jobs are bounded/evicted, `shutdown_all()` only kills still-running (`!settled`) jobs within `WAW_TOOLS_SHUTDOWN_TIMEOUT_MS`, `kill_abort()` checks `state.settled` before sending `SIGKILL`, and `append_tail()` trims at UTF-8 char boundaries without `Vec<char>` allocation.

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-reaudit-remediation\plan\PLAN.md`
- Relevant files:
  - `D:\workspace\waw\native\waw-tools\src\shell_jobs.rs` (lines 1-442: `JobState`, `JobRegistry::start/poll/kill/shutdown_all`, `append_tail`, `wait_for_child`, `kill_abort`, tests)
  - `D:\workspace\waw\native\waw-tools\src\shell.rs` (lines 318-342: `kill_tree` reference; do NOT edit)
  - `D:\workspace\waw\tui\src\host\native-tools\waw-tools.ts` (line 18: `WAW_TOOLS_SHUTDOWN_TIMEOUT_MS = 1_500`)

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `D:\workspace\waw\native\waw-tools\src\shell_jobs.rs`
- Forbidden / Non-goals:
  - Do not modify `shell.rs` or any other file.
  - Do not refactor unrelated code or run `git commit` / `git push`.

## Implementation Steps

1. **Bounded settled-job eviction (`REAUDIT-01`)**:
   - Add `settled_at: Option<Instant>` (and `tail_out_chars: usize`, `tail_err_chars: usize`) to `JobState`. Set `settled_at = Some(Instant::now())` when `wait_for_child` sets `state.settled = true`.
   - Define `const MAX_SETTLED_JOBS: usize = 16;` and `const SETTLED_TTL: Duration = Duration::from_secs(30);`.
   - Add `prune_settled(&self)` (called in `start()`): collect entries where `state.settled` is `true`, evict any entry older than `SETTLED_TTL`, and if more than `MAX_SETTLED_JOBS` settled entries remain, sort by `settled_at` ascending and remove the oldest until at most `MAX_SETTLED_JOBS` settled entries remain.
   - Note: Do NOT delete a job in `shutdown_all()` before `poll()` can observe its settled outcome (required by existing `shutdown_kills_a_running_job` test).
2. **`shutdown_all()` only kills unsettled jobs (`REAUDIT-01`)**:
   - In `JobRegistry::shutdown_all(&self)`: iterate `self.jobs` and collect ONLY jobs whose `state.lock()` shows `!state.settled`. Skip all already-settled jobs so historical PIDs are never signaled and 0ms is spent on them.
   - For the collected unsettled PIDs:
     - On `#[cfg(unix)]`: send `libc::SIGTERM` to `-(pid as i32)` for ALL unsettled PIDs first; if `!pids.is_empty()`, sleep **once** up to `Duration::from_millis(100)` (or short-circuit early if all unsettled jobs flip `settled == true` during that wait), then send `libc::SIGKILL` to `-(pid as i32)` ONLY for jobs still `!settled`!
     - On `#[cfg(windows)]`: run `taskkill.exe /PID <pid> /T /F` (with `CREATE_NO_WINDOW`) only for `!settled` jobs.
3. **`kill_abort()` checks `state.settled` (`REAUDIT-15`)**:
   - Pass `job.state.clone()` into `kill_abort(pid, job.state.clone())` in `JobRegistry::kill()`.
   - On `#[cfg(unix)]`, inside the spawned 500ms thread, after sleeping `500ms`, lock `state` and return immediately if `state.settled` is `true` (or lock poisoned) BEFORE sending `libc::SIGKILL`.
4. **Zero-`Vec<char>` UTF-8 char-boundary `append_tail` (`REAUDIT-31`)**:
   - Replace `let chars: Vec<char> = tail.chars().collect();` in `append_tail` with tracked `char_count: &mut usize`:
     - `*char_count += text.chars().count();`
     - `if *char_count > TAIL_KEEP_CHARS { let drop = *char_count - TAIL_KEEP_CHARS; if let Some((byte_idx, _)) = tail.char_indices().nth(drop) { tail.drain(..byte_idx); *char_count = TAIL_KEEP_CHARS; } }`
   - Verify multi-byte UTF-8 characters (CJK/emoji) never split mid-codepoint and allocate 0 `Vec<char>`.
5. **Unit tests (`REAUDIT-32`)**:
   - `shutdown_all_skips_settled_jobs_and_completes_quickly`: start and settle 25 short jobs, assert `jobs.len() <= MAX_SETTLED_JOBS`, call `shutdown_all()`, assert elapsed `< Duration::from_millis(300)`.
   - `append_tail_trims_multibyte_utf8_without_splitting`: verify `append_tail` keeps exact last `TAIL_KEEP_CHARS` chars across ASCII + multi-byte emoji.
   - `kill_abort_does_not_panic_and_respects_settled_state`: verify `kill(..., "abort")` on an already-settled job returns `Ok(())` and on a running job settles cleanly.

## Verification Gate

- `cargo test --manifest-path D:\workspace\waw\native\waw-tools\Cargo.toml shell_jobs` -> expected: exit `0`, all `shell_jobs::tests::*` pass.

## Blocker Policy

If blocked by missing toolchain, compiler errors outside `shell_jobs.rs`, or test failures you cannot resolve inside `shell_jobs.rs`, stop and return `STATUS: BLOCKED` with exact output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths (or `none`)
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
