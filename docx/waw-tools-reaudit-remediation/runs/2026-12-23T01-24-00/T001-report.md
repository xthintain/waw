# T001 Report — `nativeShell` Rust Job Lifecycle, Abort Safety & Tail Trimming

- **Executor**: `Gemini Helium (High)` (`c98ce8da-cd8c-48bb-9cab-1e4df08cb52b`)
- **Status**: `DONE`
- **Changed Files**:
  - `D:\workspace\waw\native\waw-tools\src\shell_jobs.rs`

## Summary

- Added `MAX_SETTLED_JOBS = 16`, `SETTLED_TTL = Duration::from_secs(30)`, `settled_at`, `tail_out_chars`, and `tail_err_chars` on `JobState`; added `JobRegistry::prune_settled(keep_id)` on `start()` and settled `poll()`, stamping `settled_at` in `wait_for_child` (`shell_jobs.rs:25-26,46-59,173,223-225,315-347,462-466`).
- Updated `shutdown_all()` to signal only `!state.settled` jobs with batched Unix `SIGTERM` -> single <=100ms wait -> `SIGKILL` only for still-unsettled groups and Windows `CREATE_NO_WINDOW` `taskkill.exe`; passed `job.state.clone()` into `kill_abort()` so Unix checks `state.settled` before `SIGKILL` (`shell_jobs.rs:235-238,245-313,469-493`).
- Replaced `Vec<char>` allocation in `append_tail()` with tracked `char_count` + `char_indices().nth(drop)` + `drain(..byte_idx)`, and added 3 unit tests (`shell_jobs.rs:429-439,551-626`).

## Verification

- `cargo test --manifest-path D:\workspace\waw\native\waw-tools\Cargo.toml shell_jobs` -> exit `0` (`5 passed; 0 failed`).
