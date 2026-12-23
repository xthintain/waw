# T009 Report — Strip Model `__*` Keys, Fix `SHADOW_SAFE` & Guard `emitNativePlan`/`emitNativeGoal`

- **Executor**: `Gemini Helium (High)` (`fc7ea285-9156-451e-bbe2-df20a7fc222d`)
- **Status**: `DONE`
- **Changed Files**:
  - `D:\workspace\waw\tui\src\agent\tools\desktop\native-runtime.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\register.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\native-runtime.test.ts`

## Summary

- `native-runtime.ts:100-112,227-230`: Removed `cmd::goal::get` and `cmd::plan::get` from `SHADOW_SAFE` (`REAUDIT-30`), and stripped all `__*` keys from raw model `args` before injecting host-controlled keys (`REAUDIT-13`).
- `register.ts:55-56,86-118`: Guarded `emitNativeGoal` and `emitNativePlan` against no-op `clear` (`cleared !== true`) and disk-cleared concurrent plan races (`REAUDIT-10`), preserving pre-existing `document`/`waw-doc` WIP lines untouched.
- `native-runtime.test.ts`: Added regression tests for `__*` stripping, `SHADOW_SAFE` exclusion of `cmd::{plan,goal}::get`, and no-op/concurrent `clear` guards (`REAUDIT-32`).

## Verification

- `pnpm.cmd --filter @waw/tui exec vitest run src/agent/tools/desktop/native-runtime.test.ts` -> exit `0` (`28 passed`).
