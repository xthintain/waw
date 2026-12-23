# T001 Report — Rust-Only Runtime Switch, Shared Stub Helper & `kernelFeed` `WawTools` Wiring

- **Executor**: `Gemini Helium (High)` (`8d9e29c2-2ef5-44cb-a8d0-555676834b85`)
- **Status**: `DONE`
- **Changed Files**:
  - `D:\workspace\waw\tui\src\agent\tools\_result.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\native-runtime.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\native-runtime.test.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\shell.ts`
  - `D:\workspace\waw\tui\src\agent\tools\shell-exec-native.test.ts`
  - `D:\workspace\waw\tui\src\feed\feed.ts`
  - `D:\workspace\waw\tui\src\feed\api-context.ts`
  - `D:\workspace\waw\tui\src\feed\api-session.ts`

## Summary

- Added `rustOnlyResult` / `rustOnlyHandler` in `_result.ts:24-34`.
- Switched `native-runtime.ts` to Rust-only (removed `SHADOW_SAFE`, `comparable()`, `WAW_TOOL_RUNTIME=ts|shadow`, silent TS fallbacks; preserved `nativeToolRuntimeMode(): 'rust'`, `host.fallbackTs` before `!port.available()`, `NATIVE_SYNTAX_FALLBACK`, added optional `beforeCall` hook).
- Cleaned dead `nativeToolRuntimeMode()` checks in `desktop/shell.ts` & `shell-exec-native.test.ts`; wired lazy `ownedNativeTools = new WawTools()` into `feed.ts` and disposed it in `api-session.ts`.

## Verification

- `vitest run` (`native-runtime.test.ts`, `shell-exec-native.test.ts`, `feed.test.ts`) -> exit `0` (`35 passed | 3 skipped`).
- `pnpm.cmd --filter @waw/tui typecheck` -> exit `0`.
- `node scripts/check-boundaries.mjs` -> exit `0` (`0 errors`).
