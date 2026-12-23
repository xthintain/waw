# T009: Strip Model `__*` Keys, Fix `SHADOW_SAFE` & Guard `emitNativePlan`/`emitNativeGoal`

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `T005, T006`

## Goal

Fix `REAUDIT-13` (strip all `__*` keys from raw model `args`), `REAUDIT-30` (remove disk-mutating `cmd::plan::get`/`cmd::goal::get` from `SHADOW_SAFE`), `REAUDIT-10` (guard `emitNativePlan`/`emitNativeGoal` against no-op `clear` and concurrent clear races), and add unit tests (`REAUDIT-32`).

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-reaudit-remediation\plan\PLAN.md` (Contract D)
- Relevant files:
  - `D:\workspace\waw\tui\src\agent\tools\desktop\native-runtime.ts` (lines 100-130, 220-260)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\native-runtime.test.ts` (lines 1-411)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\register.ts` (lines 35-105)
- **CRITICAL WIP WARNING**:
  `register.ts` has pre-existing unstaged `document`/`waw-doc` WIP changes (`import { registerDesktopDocumentTools } from './document.js'` and `registerDesktopDocumentTools(registry, ports)`). You MUST make minimal surgical edits ONLY inside `emitNativeGoal` and `emitNativePlan` and preserve all `document` WIP edits untouched!

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `D:\workspace\waw\tui\src\agent\tools\desktop\native-runtime.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\native-runtime.test.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\register.ts`
- Forbidden / Non-goals:
  - Do NOT touch `registerDesktopDocumentTools` or any `document`/`waw-doc` WIP lines in `register.ts`.
  - Do NOT modify `desktop-ports/types.ts`, `session.ts`, `http-host.ts`, `composition.ts`, or `tool-catalog.snapshot.json`.
  - Do NOT run `git commit` / `git push` or alter remotes.

## Implementation Steps

1. **Strip all `__*` keys from raw model `args` (`REAUDIT-13`)**:
   - In `native-runtime.ts:229-242`, before injecting trusted host keys (`__configDir`, `__sessionId`, `__skillsDir`, `__templatesDir`, `__models`, `__activeModelId`, `__featureSteps`), construct `nativeArgs` by filtering out every own key of `args` starting with `'__'`:
     ```ts
     const nativeArgs: Record<string, unknown> = {}
     for (const [key, value] of Object.entries(args)) {
       if (!key.startsWith('__')) nativeArgs[key] = value
     }
     ```
   - Then inject host-controlled `__*` keys from `host` only when present with the expected type.
2. **Remove mutating `get` tools from `SHADOW_SAFE` (`REAUDIT-30`)**:
   - In `native-runtime.ts:100-120`, remove `'cmd::goal::get'` and `'cmd::plan::get'` from `SHADOW_SAFE` (since both quarantine corrupt JSON via `rename` on read, so running both TS and Rust in shadow mode is not side-effect-free!).
3. **Fix `emitNativeGoal` & `emitNativePlan` no-op/concurrent `clear` races (`REAUDIT-10`)**:
   - In `register.ts:emitNativeGoal`:
     - When `name === 'cmd::goal::control' && goal === null`: check `(parsed as { cleared?: unknown }).cleared === true`. If `cleared !== true`, return immediately without calling `ports.emit` (prevents no-op clear from broadcasting stale/empty `goal_updated`). When `cleared === true`, read the cleared record from disk and emit `{ type: 'goal_updated', goal: goal as never, sessionId: ctx.sessionId }`.
   - In `register.ts:emitNativePlan`:
     - When `name === 'cmd::plan::clear'`: parse `result`'s text JSON; check `parsed?.cleared === true`. If `cleared !== true`, return immediately without calling `ports.emit` or `snapshots.save(null, ctx.sessionId)`.
     - On non-`clear` plan mutations (`create`, `add_todo`, `update_todo`, `delete_todo`, `update`): after `readFileSync`, verify `plan` is an object with `plan.status !== 'cleared'`. If `!plan || plan.status === 'cleared'`, return immediately without emitting or saving a cleared plan object (a concurrent `clear` already emitted `null`).
4. **Tests (`REAUDIT-32`)**:
   - In `native-runtime.test.ts`:
     - Add tests verifying model-supplied `__templatesDir`, `__sessionId`, `__featureSteps`, `__activeModelId`, `__configDir`, `__skillsDir`, `__models` are ALL stripped before forwarding to `port.call` even when `host` omits those fields!
     - Update the `cmd::plan::get` shadow test (`lines 288-303`) and add `cmd::goal::get` shadow test verifying NEITHER `cmd::plan::get` NOR `cmd::goal::get` is double-run in `shadow` mode.
     - Add unit tests for `emitNativePlan` & `emitNativeGoal`: (a) no-op `clear` (`cleared: false` / `{ goal: null }`) emits nothing and writes no snapshot, (b) non-`clear` mutation finding `{ status: 'cleared' }` on disk skips emit/snapshot, (c) real `clear` (`cleared: true`) emits `null` / cleared goal and clears snapshot.

## Verification Gate

- `pnpm.cmd --filter @waw/tui test -- src/agent/tools/desktop/native-runtime.test.ts` -> expected: exit `0`.

## Blocker Policy

If blocked by missing dependencies, `document` WIP conflicts, or failures outside owned paths, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths (or `none`)
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
