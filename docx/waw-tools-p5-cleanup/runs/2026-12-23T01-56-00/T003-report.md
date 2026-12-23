# T003 Report — Desktop `fs`, `code`, and `bdy` Tool Families Cleanup

- **Executor**: `Gemini Helium (High)` (`0828fed7-e81c-4832-81dd-fc992df6150a`)
- **Status**: `DONE`
- **Changed Files**:
  - `D:\workspace\waw\tui\src\agent\tools\desktop\fs.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\code.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\code.test.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\bdy.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\bdy.test.ts`

## Summary

- `fs.ts`: Removed local `node:fs`/`git apply`/`applyCodexPatch` execution code; kept all 8 frozen `ToolDefinition`s wired to `rustOnlyHandler`.
- `code.ts` & `code.test.ts`: Gutted `code::map` to `rustOnlyHandler`; kept `code::syntax` Lua-only `luaparse` fallback (returning `rustOnlyResult` for non-Lua); updated `code.test.ts`.
- `bdy.ts` & `bdy.test.ts`: Extracted `bdyConfirmGate` for `bdy::{rm,cp,mv}` HITL confirmation & `unavailable` blocking, wired `registerDesktopBdyTools` to `rustOnlyResult`, and updated `bdy.test.ts`.

## Verification

- `vitest run` (`code.test.ts`, `bdy.test.ts`, `tool-catalog.snapshot.test.ts`, `remote/adapters.test.ts`) -> exit `0` (`20 passed`).
- `eslint` on all 5 files -> exit `0`.
