# T005: Wire `ports.emit` `sessionId`, `nativeShell`, and `__templatesDir` in TS Host

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `T001`

## Goal

Propagate explicit `sessionId` through `DesktopToolPorts.emit`, `createDesktopToolPorts`, `emitNativeGoal`/`emitNativePlan`, and `kernelFeed`; forward `nativeShell` in `kernelFeed`; and export + pass `specTemplatesDir()` for `spec::*` (`WAW-AUDIT-04`, `WAW-AUDIT-05`, `WAW-AUDIT-11`).

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-gap-remediation\plan\PLAN.md` (§2.4)
- Relevant files:
  - `D:\workspace\waw\tui\src\agent\desktop-ports\types.ts` (line 494: `emit?: (event: AgentEvent) => void`; lines 308–383, 469–470: **pre-existing WIP `DocumentPort` hunks**)
  - `D:\workspace\waw\tui\src\agent\desktop-ports\create.ts` (line 117: `emit: (event) => input.onEvent?.(event)`; lines 9, 45–46, 115: **pre-existing WIP `document` hunks**)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\register.ts` (lines 66, 85, 99: `ports.emit?.(...)`; lines 176–179: `spec::*` `hostFor`; lines 20, 133–135: **pre-existing WIP `registerDesktopDocumentTools` hunks**)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\native-runtime.test.ts` (lines 167–200: `emitNativeGoal` unit test)
  - `D:\workspace\waw\tui\src\feed\feed.ts` (lines 54–96: `kernelFeed` opts; lines 171–181: `emit`; lines 651–666: `runtime.onEvent` & `createComposition`; lines 1252–1255: `kernel.bundled.setEmit`)
  - `D:\workspace\waw\tui\src\plugins\spec\templates.ts` (lines 18–41: `templateDir`, `readTemplate`)
  - `D:\workspace\waw\tui\test\native-wiring.test.ts` (lines 1–66: composition wiring tests)

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `D:\workspace\waw\tui\src\agent\desktop-ports\types.ts`
  - `D:\workspace\waw\tui\src\agent\desktop-ports\create.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\register.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\native-runtime.test.ts`
  - `D:\workspace\waw\tui\src\feed\feed.ts`
  - `D:\workspace\waw\tui\src\plugins\spec\templates.ts`
  - `D:\workspace\waw\tui\test\native-wiring.test.ts`
- Forbidden / Non-goals:
  - **CRITICAL (WIP preservation)**: Do NOT touch, revert, or modify any pre-existing unrelated WIP hunks (`DocumentPort`, `document`, `registerDesktopDocumentTools`) in `types.ts`, `create.ts`, or `register.ts`, and do NOT touch `composition.ts`, `document.ts`, `http-host.ts`, `session.ts`, `events.ts`, or `tool-catalog.snapshot.json`.
  - Do not change any `ToolDefinition`; `tool-catalog.snapshot.test.ts` must still pass untouched.
  - Do not run `git commit`, `git push`, or alter remotes.

## Implementation / Research Steps

1. **Export `specTemplatesDir` (`WAW-AUDIT-11`)**:
   - In `D:\workspace\waw\tui\src\plugins\spec\templates.ts`, add `export function specTemplatesDir(): string | null { return templateDir() }`.
2. **Propagate `sessionId` in `DesktopToolPorts.emit` (`WAW-AUDIT-04`)**:
   - In `D:\workspace\waw\tui\src\agent\desktop-ports\types.ts:494`, change `emit?: (event: AgentEvent) => void` to `emit?: (event: AgentEvent, sessionId?: string) => void`.
   - In `D:\workspace\waw\tui\src\agent\desktop-ports\create.ts:117`, change `emit: (event) => input.onEvent?.(event)` to `emit: (event, sessionId) => input.onEvent?.(event, sessionId)`.
   - In `D:\workspace\waw\tui\src\agent\tools\desktop\register.ts`:
     - Import `specTemplatesDir` from `'../../../plugins/spec/templates.js'`.
     - Lines 66, 85, 99: pass `ctx.sessionId` as the 2nd argument to `ports.emit?.(..., ctx.sessionId)`.
     - Lines 176–179 (`spec::*` `hostFor`): call `const templatesDir = specTemplatesDir()` and return `{ skillsDir: ports.config.skillsDir, ...(templatesDir ? { templatesDir } : {}) }`.
   - In `D:\workspace\waw\tui\src\agent\tools\desktop\native-runtime.test.ts` lines 177 and 192, update `expect(emit).toHaveBeenLastCalledWith({...}, 's1')` to match the 2-argument `ports.emit` call.
3. **Preserve explicit `sessionId` & forward `nativeShell` in `kernelFeed` (`WAW-AUDIT-04`, `WAW-AUDIT-05`)**:
   - In `D:\workspace\waw\tui\src\feed\feed.ts`:
     - Import `NativeShellJobPort` from `'../agent/desktop-ports/types.js'` (lines 54–59).
     - Add `nativeShell?: NativeShellJobPort` to `kernelFeed` `opts` (around line 82) and forward `...(opts.nativeShell ? { nativeShell: opts.nativeShell } : {})` in `createComposition(cfg, { ... })` (around line 661).
     - Update `emit(e, forSession, forRequest)` (lines 171–180) so when `forSession === undefined`, it checks `typeof e.sessionId === 'string' && e.sessionId ? e.sessionId : activeId` rather than unconditionally overwriting `e.sessionId` with `activeId` (while still honoring explicit `forSession` including `null`).
     - Extract a shared local `emitScoped(event: AgentEvent, sessionId?: string)` inside `kernelFeed` used by both `runtime.onEvent` (lines 651–654) and `kernel.bundled.setEmit` (lines 1252–1255): resolve `const explicit = typeof event.sessionId === 'string' && event.sessionId ? event.sessionId : undefined; const sid = sessionId ?? explicit ?? activeId; emit(event, sid, sid ? states.get(sid)?.checkpoint?.requestId : undefined)`.
4. **Add host-wiring tests in `D:\workspace\waw\tui\test\native-wiring.test.ts`**:
   - Test `kernelFeed` forwards `nativeShell` into `shell::exec` (`WAW_TOOL_RUNTIME=rust` with a mock `NativeShellJobPort` where `available: () => true` and `spawn` returns an immediate exit handle, verifying `spawn` is called without launching external GUI processes).
   - Test dual-session `kernelFeed` event routing: activate `session-a` (`activeId = 'session-a'`), run a turn on `session-b` invoking `cmd::plan::create` and `cmd::goal::update` via a mock `NativeToolPort` + fake `LlmProvider`, and assert emitted `plan_updated` and `goal_updated` events carry `sessionId: 'session-b'`.
   - Test `spec::*` `hostFor` passes `__templatesDir` pointing to existing `spec-template.md`.

## Verification Gate

- `pnpm.cmd --dir tui exec vitest run src/agent/tools/desktop/native-runtime.test.ts test/native-wiring.test.ts test/feed.test.ts test/tool-catalog.snapshot.test.ts` -> expected: exit `0`, all tests pass.
- `pnpm.cmd --dir tui run typecheck` -> expected: exit `0`.
- `node scripts/check-boundaries.mjs` -> expected: exit `0`, 0 new errors.
- Verify `OpenWith.exe` process count delta = `0`.

## Blocker Policy

If blocked by missing dependencies, permissions, ambiguity, or failures outside owned paths, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths (or `none`)
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
