# T004 Report — `emitScoped` Empty-String Fix, `build.ps1` Fail-Fast, `spec_sections` UTF-16/Heading Parity & Doc Counts

- **Executor**: `Gemini Helium (High)` (`47fb21b9-d86d-48a2-b9c5-9f0e05667697`)
- **Status**: `DONE`
- **Changed Files**:
  - `D:\workspace\waw\tui\src\feed\feed.ts`
  - `D:\workspace\waw\tui\test\feed.test.ts`
  - `D:\workspace\waw\native\waw-tools\build.ps1`
  - `D:\workspace\waw\native\waw-tools\src\tools\spec_sections.rs`
  - `D:\workspace\waw\CLAUDE.md`
  - `D:\workspace\waw\docs\tui.md`
  - `D:\workspace\waw\tui\src\host\native-tools\waw-tools.ts` (comment line 248 only)

## Summary

- `REAUDIT-16` (`feed.ts:174-198`, `feed.test.ts:305-363`): normalized empty `sessionId === ''` to `undefined` in `emit` and `emitScoped` (preserving `null`), with regression test.
- `REAUDIT-17` (`build.ps1:4`) & `REAUDIT-18` (`spec_sections.rs:34,74-127,255-290`): added `$LASTEXITCODE -ne 0` fail-fast check after `cargo build --release`; fixed `js_slice_range` supplementary-plane deduplication and `#`-only heading parity with unit tests.
- `REAUDIT-33` (`CLAUDE.md:52`, `docs/tui.md:822`, `waw-tools.ts:248`): updated stale `39` tool count to `62`.

## Verification

- `cargo test --manifest-path D:\workspace\waw\native\waw-tools\Cargo.toml spec_sections` -> exit `0` (`3 passed; 0 failed`).
- `pnpm.cmd --filter @waw/tui exec vitest run test/feed.test.ts` -> exit `0` (`13 passed`).
