# T002 Report — Desktop Simple Tool Families Cleanup

- **Executor**: `Gemini Helium (High)` (`70cd90b4-3751-40d8-b12a-aa71c3bb53dc`)
- **Status**: `DONE` (Remediation Round 1: fixed `'../types.js'` -> `'../../types.js'` in `desktop/skill.ts`)
- **Changed Files**:
  - `D:\workspace\waw\tui\src\agent\tools\desktop\misc.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\skill.ts`
  - `D:\workspace\waw\tui\src\agent\tools\skill-read.ts` (DELETED)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\web.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\web-url.ts` (DELETED)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\web-url.test.ts` (DELETED)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\sandbox.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\browser-ui-llm.ts`

## Summary

- Gutted local TS execution bodies to `rustOnlyHandler` in `misc.ts`, `skill.ts`, `web.ts`, `sandbox.ts` (`sandbox::envd`), and `browser-ui-llm.ts` (`llm::list_models`), preserving all frozen `ToolDefinition`s and non-migrated siblings (`ask_human`, `sandbox::e2b`, `browser_use`).
- Deleted `skill-read.ts`, `web-url.ts`, and `web-url.test.ts` (`echo.ts` and `tui/test/skill-read.test.ts` preserved untouched).

## Verification

- `pnpm.cmd --filter @waw/tui typecheck` -> exit `0` (0 errors across `@waw/tui`).
- `vitest run` (`tool-catalog.snapshot.test.ts`, `register.test.ts`, `browser-ui-llm.test.ts`) -> exit `0` (`8 passed`).
- `Test-Path` on all 3 deleted files -> all `False`.
