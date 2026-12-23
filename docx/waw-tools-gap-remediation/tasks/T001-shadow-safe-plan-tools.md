# T001: Remove Mutating `cmd::plan::*` Tools from `SHADOW_SAFE`

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `-`

## Goal

Remove the 6 mutating `cmd::plan::*` tools from `SHADOW_SAFE` in `native-runtime.ts` (keeping only `cmd::plan::get`) and add shadow regression tests in `native-runtime.test.ts` (`WAW-AUDIT-01`).

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-gap-remediation\plan\PLAN.md`
- Relevant files:
  - `D:\workspace\waw\tui\src\agent\tools\desktop\native-runtime.ts` (lines 91–120: `SHADOW_SAFE` set; lines 282–298: shadow mode branch)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\native-runtime.test.ts` (lines 240–269: existing shadow tests for `fs::write_file` and `fs::read_file`)

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `D:\workspace\waw\tui\src\agent\tools\desktop\native-runtime.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\native-runtime.test.ts`
- Forbidden / Non-goals:
  - Do not modify `NATIVE_TOOL_NAMES` or any `ToolDefinition`.
  - Do not modify `emitNativeGoal` test expectations in `native-runtime.test.ts` (lines 167–200; owned by `T005`).
  - Do not refactor unrelated code or modify unowned paths.
  - Do not run `git commit`, `git push`, or alter remotes.

## Implementation / Research Steps

1. In `D:\workspace\waw\tui\src\agent\tools\desktop\native-runtime.ts` lines 113–119, remove `'cmd::plan::create'`, `'cmd::plan::add_todo'`, `'cmd::plan::update_todo'`, `'cmd::plan::delete_todo'`, `'cmd::plan::update'`, and `'cmd::plan::clear'` from `SHADOW_SAFE`, retaining `'cmd::plan::get'`.
2. In `D:\workspace\waw\tui\src\agent\tools\desktop\native-runtime.test.ts` (after line 269), add unit tests in `WAW_TOOL_RUNTIME=shadow` mode verifying:
   - Each of the 6 mutating `cmd::plan::*` tools (`create`, `add_todo`, `update_todo`, `delete_todo`, `update`, `clear`) executes `original` once and does NOT call `port.call`.
   - `cmd::plan::get` still calls `port.call` once in shadow mode and returns the TS result.

## Verification Gate

- `pnpm.cmd --dir tui exec vitest run src/agent/tools/desktop/native-runtime.test.ts` -> expected: exit `0`, all tests pass.
- `pnpm.cmd --dir tui run typecheck` -> expected: exit `0`.

## Blocker Policy

If blocked by missing dependencies, permissions, ambiguity, or failures outside owned paths, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths (or `none`)
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
