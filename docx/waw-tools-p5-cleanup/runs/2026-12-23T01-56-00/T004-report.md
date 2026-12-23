# T004 Report — Plugin Tool Families Cleanup

- **Executor**: `Gemini Helium (High)` (`b41bbd9c-f23a-43fe-874c-8bf0e28b1b43`)
- **Status**: `DONE`
- **Changed Files**:
  - `D:\workspace\waw\tui\src\plugins\memory\tools.ts`
  - `D:\workspace\waw\tui\src\plugins\github-discover\index.ts`
  - `D:\workspace\waw\tui\src\plugins\goal\tools.ts`
  - `D:\workspace\waw\tui\src\plugins\plan\tools.ts`
  - `D:\workspace\waw\tui\src\plugins\spec\tools.ts`

## Summary

- Replaced local TS handler bodies with `rustOnlyHandler(...)` in `memory/tools.ts`, `github-discover/index.ts`, `goal/tools.ts`, and `plan/tools.ts` (`+35 / -639` net lines), preserving all frozen `ToolDefinition`s, constants, and `summaryForModel`.
- Guarded all 17 `spec::*` handlers in `spec/tools.ts` with `if (!getRemoteWorkspace(ctx.sessionId)) return rustOnlyResult(...)`, preserving remote `remoteSpecIo` execution intact.

## Verification

- `vitest run` (`tool-catalog.snapshot.test.ts`, `remote/composition.test.ts`, `github-discover-routes.test.ts`) -> exit `0` (`9 passed`).
- `typecheck`: 0 errors in `src/plugins/*` (caught import path typo in sibling `T002`'s `desktop/skill.ts`).
