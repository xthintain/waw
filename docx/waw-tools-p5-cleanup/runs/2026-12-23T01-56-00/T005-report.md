# T005 Report — Wire `bdyConfirmGate` in `register.ts` & Update Affected Unit Tests

- **Executor**: `Gemini Helium (High)` (`c0f40c3a-11b6-41a3-b7aa-584d2c678b95`)
- **Status**: `DONE`
- **Changed Files**:
  - `D:\workspace\waw\tui\src\agent\tools\desktop\register.ts`
  - `D:\workspace\waw\tui\src\agent\tool-edits-self-report.test.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\alignment.test.ts`
  - `D:\workspace\waw\tui\test\skill-read-cli.test.ts`
  - `D:\workspace\waw\tui\test\skill-market-tools.test.ts`
  - `D:\workspace\waw\tui\src\plugins\runner.test.ts`
  - `D:\workspace\waw\tui\src\plugins\goal\index.test.ts`
  - `D:\workspace\waw\tui\test\plugin-e2e.test.ts`
  - `D:\workspace\waw\tui\src\plugins\plan\nudge.test.ts`
  - `D:\workspace\waw\tui\src\plugins\plan\stages.test.ts`
  - `D:\workspace\waw\tui\src\plugins\plan\tools.test.ts`
  - `D:\workspace\waw\tui\src\plugins\spec\tools.test.ts`

## Summary

- Wired `bdyConfirmGate` in `register.ts:19,249-254` via `applyNativeToolRuntime`'s `beforeCall` hook for `bdy::{rm,cp,mv}`, preserving all `registerDesktopDocumentTools` WIP lines untouched.
- Updated all 11 non-parity integration/unit test files to run against `WawTools` / `PlanService` / remote `specTools` and verify direct Rust-only errors on local stripped handlers.

## Verification

- `vitest run` (13 test files incl. `tool-catalog.snapshot.test.ts` & `skill-read.test.ts`) -> exit `0` (`145 passed | 1 skipped`).
- `pnpm.cmd --filter @waw/tui typecheck` -> exit `0`.
- `node scripts/check-boundaries.mjs` -> exit `0` (`0 errors`, 1749 files).
