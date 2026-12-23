# T010 Report — `hello`/`allow_root`/`call` Allowed-Roots Contract & Wiring Tests

- **Executor**: `Gemini Helium (High)` (`9e7db844-56a2-4740-9f62-d65345c1b42b`)
- **Status**: `DONE`
- **Changed Files**:
  - `D:\workspace\waw\native\waw-tools\src\runtime.rs`
  - `D:\workspace\waw\tui\src\host\native-tools\waw-tools.ts`
  - `D:\workspace\waw\tui\src\host\native-tools\waw-tools.test.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\native-runtime.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\register.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\shell.ts`
  - `D:\workspace\waw\tui\src\agent\tools\shell-exec-native.test.ts`
  - `D:\workspace\waw\tui\test\native-wiring.test.ts`

## Summary

- `REAUDIT-12`: Implemented `allowed_roots: Arc<Mutex<Option<Vec<PathBuf>>>>` in `runtime.rs` with `hello` (`workspaceRoot`/`allowedRoots`), `allow_root` RPC, and strict `within_root` enforcement on `call` and `shell.start` when configured (preserving legacy permissive mode when unconfigured).
- Wired trusted TS root registration in `waw-tools.ts`, `register.ts` (preserving `document` WIP), `native-runtime.ts`, and `desktop/shell.ts` without modifying `desktop-ports/types.ts`.
- `REAUDIT-32`: Added integration tests in `waw-tools.test.ts`, `shell-exec-native.test.ts` (with `spawn` spy + cross-platform `allowRoot`/`spawn` tests + win32 skip for POSIX-only job suite), and `native-wiring.test.ts` (`fallbackTs: true` + real `WawTools` root rejection).

## Verification

- `cargo test --manifest-path D:\workspace\waw\native\waw-tools\Cargo.toml` -> exit `0` (`102 passed; 0 failed`).
- `cargo build --release` + `WAW_TOOLS_BIN=...\target\release\waw-tools.exe` `vitest run` (4 suites) -> exit `0` (`44 passed | 3 skipped`).
- `node D:\workspace\waw\scripts\check-boundaries.mjs` -> exit `0` (`0 errors`).
