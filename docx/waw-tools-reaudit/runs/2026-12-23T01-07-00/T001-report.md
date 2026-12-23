# T001 Audit Report — Lens A: Cross-Process Locks, Atomicity & State Concurrency (post-`98cda141`)

- **Executor**: `Gemini Helium (High)` (`549e9b1b-21bf-46a1-9d31-2e1d03ed79ed`)
- **Status**: `DONE` | **Mode**: `READ-ONLY`

## 1. Remediation Check (`WAW-AUDIT-02`, `06`, `09`)

- `WAW-AUDIT-02`: `PARTIAL` — `.waw/plans/<sessionKey>.lock` added in Rust (`plan.rs`, `file_atomic.rs`) & TS (`plan/service.ts`, `session-file.ts`), but has stale-lock eviction TOCTOU (`A-01`), tokenless `Drop`/`finally` unlink (`A-02`), Windows `PermissionDenied` retry omission (`A-05`), TS `withLockFile` busy-loop timeout bypass (`A-04`), unlocked corrupt-file quarantine (`A-07`), and `plan.sessionId` key mismatch (`A-09`).
- `WAW-AUDIT-06`: `PARTIAL` — Rust `spec_ops.rs`/`spec_store.rs` use `write_bytes_atomic` + in-process `scoped_lock`, but lack `CrossProcessLock` while HTTP `POST /spec/*` (`spec-routes.ts:188-270`) mutates via TS `localSpecIo` raw `writeFile` (`A-06`).
- `WAW-AUDIT-09`: `PARTIAL` — Rust `goal.rs` has unique temp names + in-process `scoped_lock`, but lacks cross-process lock across `goal.rs`, `goal/store.ts`, `goal/index.ts`, `pursuit/index.ts`, and `POST /goal` (`A-03`).

## 2. Candidate Findings

- **A-01 (P1, New Regression)**: Stale-lock eviction TOCTOU (`file_atomic.rs:154-175`, `session-file.ts:110-138`) — two processes both see stale lock, B removes & creates fresh lock L1, A blindly unlinks L1 by path and acquires L2 concurrently.
- **A-02 (P1, New Regression)**: Unconditional `Drop`/`finally` unlink without owner token (`file_atomic.rs:138-142,198-202`, `session-file.ts:100,148-152`) — holder A stalls >30s, B evicts & creates L1, A finishes and blindly unlinks L1.
- **A-03 (P1, Omission)**: No cross-process lock (and no TS lock/queue) on `.waw/goals/<session>.json` (`goal.rs:19,226,243,258`, `goal/store.ts:40-42,66-69`, `goal/index.ts:56-137`, `pursuit/index.ts:60-63,77`, `run-routes.ts:96-121,279-360`).
- **A-04 (P2, New Regression)**: TS `withLockFile` (`session-file.ts:116-129,138-144`) unconditionally sets `evicted = true` even when `unlink` fails with `EPERM`/`EACCES`/`EBUSY`, triggering `if (evicted) continue` and bypassing both `Date.now() >= deadline` and `sleep(delayMs)` (infinite tight spin-loop).
- **A-05 (P2, New Regression)**: Lock acquisition fails immediately on Windows `PermissionDenied`/`EACCES`/`EPERM`/`EBUSY` (`file_atomic.rs:154,190-192`, `session-file.ts:109-110`) during delete-pending lockfile contention.
- **A-06 (P2, Omission)**: `spec::*` lacks cross-process lock while `/spec/*` HTTP routes (`spec-routes.ts:188-270`) mutate via TS `localSpecIo` raw `writeFile` (`io.ts:34`).
- **A-07 (P2, Latent Bug)**: Unlocked corrupt-file quarantine (`plan.rs:108-122,231-237`, `plan/service.ts:89`, `plan/store.ts:75-77,98`, `goal/store.ts:40-42,58`, `pursuit/index.ts:60-63`, `session-file.ts:164-179`) can rename away a newly-created valid plan/goal written concurrently.
- **A-08 (P2, Latent Bug)**: `emitNativePlan` (`register.ts:76-102`) unlocked post-release `readFileSync` can emit a `cleared` record as non-null, and `PlanSnapshotStore.save` (`snapshot.ts:44-58`) fires unserialized / out-of-order.
- **A-09 (P3, Latent Bug)**: `write_plan`/`writePlan` (`plan.rs:140-141`, `plan/store.ts:116`) writes to `plan.sessionId` from JSON rather than the locked caller `session_key`.
- **A-10 (P3, New Regression)**: `scoped_lock` (`file_atomic.rs:91-100`) keys by raw `workspace.display()` (case/slash variants split the mutex on Windows) and never prunes entries.
- **A-11 (P3, Latent Bug)**: Partial failure in `write_plan` (`plan.rs:135,143,184,189`, `plan/store.ts:114-132`) commits main file before mirror writes; mirror failure skips emit/snapshot while main file changed.
- **A-12 (P3, Latent Bug)**: `file_atomic.rs:41-61` `rename_with_retry` retries non-transient Windows errors; temp files use `fs::write`/`writeFile` without `create_new`/`wx`; `goal.rs:64-65` quarantine uses raw `fs::rename`; `session-file.ts:93,139` uses wall-clock `Date.now()` instead of monotonic `performance.now()`.
