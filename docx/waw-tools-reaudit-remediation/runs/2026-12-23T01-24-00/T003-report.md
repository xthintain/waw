# T003 Report — Unified Cross-Process Lockfile Protocol & Atomic File Hygiene

- **Executor**: `Gemini Helium (High)` (`80c50d3c-d7fb-49d5-8f41-d80d6f5b8a74`)
- **Status**: `DONE`
- **Changed Files**:
  - `D:\workspace\waw\native\waw-tools\src\tools\file_atomic.rs`
  - `D:\workspace\waw\tui\src\plugins\session-file.ts`
  - `D:\workspace\waw\tui\src\plugins\session-file.test.ts`

## Summary

- `native/waw-tools/src/tools/file_atomic.rs`: Added owner-token lockfile creation & token-checked `Drop` (`next_lock_token:43`, `Drop:292`), TOCTOU-free atomic-rename stale eviction (`unique_evict_path:54`, `acquire_with:183+`), Windows transient `PermissionDenied`/`{5,32,33}` retry on lock acquire & `rename_with_retry`, canonicalized/verbatim-stripped/lowercased `scoped_lock` with `>256` pruning (`66,160`), `create_new(true)` temp creation (`129`), and 4 new unit tests.
- `tui/src/plugins/session-file.ts`: Added owner-token `withLockFile` & token-checked `finally` unlink (`93,173`), atomic `rename(lockPath, evictPath)` stale eviction (`19,129-149`), monotonic `performance.now()` deadline enforced before any `continue` (`100,153`), `open(tmp, 'wx')` in `writeJsonAtomic` (`238`), and lock-aware `readJsonQuarantining(file, { lockPath?, locked? })` (`195`).
- `tui/src/plugins/session-file.test.ts`: Added unit tests covering owner-token release preservation, bounded `EPERM`/`EACCES` retry without spin, clean `.evict.*` cleanup, and `readJsonQuarantining` recovery vs. locked quarantine.

## Verification

- `cargo test --manifest-path D:\workspace\waw\native\waw-tools\Cargo.toml file_atomic` -> exit `0` (`11 passed; 0 failed`).
- `pnpm.cmd --filter @waw/tui exec vitest run src/plugins/session-file.test.ts` -> exit `0` (`13 passed`).

## Notes

- `file_atomic.rs:rename_with_retry` deletes `from` on final failure (intended for temp files in `write_bytes_atomic`); `T005` should note this when quarantining corrupt goal files.
