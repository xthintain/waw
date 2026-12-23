# T005-fix1 Report — Wire Shared `WawTools` in Remaining 5 Unit Test Files

- **Executor**: `Gemini Helium (High)` (`9cc8711d-23c3-48e4-af04-738af8b51e98`)
- **Status**: `DONE`
- **Changed Files**:
  - `D:\workspace\waw\tui\src\agent\tool-pipeline.test.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\on-demand.test.ts`
  - `D:\workspace\waw\tui\src\plugins\hooks\wiring.test.ts`
  - `D:\workspace\waw\tui\test\feed.test.ts`
  - `D:\workspace\waw\tui\test\feed-context.test.ts`

## Summary

- Wired per-file shared `WawTools` (`beforeAll`/`afterAll` `close()`) into `tool-pipeline.test.ts`, `on-demand.test.ts`, `hooks/wiring.test.ts`, `feed.test.ts`, and `feed-context.test.ts` (plus `feed.dispose?.()` cleanup and 20s poll cap alignment under 334-file parallel load).

## Verification

- Targeted 5 files -> exit `0` (`5 passed (5)`, `45 passed (45)`).
- Full `@waw/tui test` -> `330 passed | 4 failed (334)` (`3192 passed | 6 failed | 48 skipped`); all 5 owned files passed under full parallel load, with only the 4 pre-existing unrelated failures (`app.render.test.tsx`, `kernel-purity.test.ts`, `stream.test.tsx`, `host-restart.test.ts`).
- `pnpm.cmd --filter @waw/tui typecheck` -> exit `0`.
