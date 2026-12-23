# T004: Lens D — Host Event Wiring, `nativeShell`, `SHADOW_SAFE`, Fallback & Build/Test Gaps Audit

- **Mode**: `READ-ONLY`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `research`
- **Workspace**: `inherit`
- **Depends On**: `-`

## Goal

Produce a strictly read-only, line-cited audit report covering host event routing (`ports.emit` / `feed.ts`), `nativeShell` end-to-end wiring & `shell_jobs.rs`, `SHADOW_SAFE` & `fallbackTs` edges, `build.ps1`, and test suite coverage/false-positive gaps after commit `98cda141`.

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-reaudit\plan\PLAN.md`
- Prior audit reference: `D:\workspace\waw\CLAUDE-GAP-AUDIT-20261218-013129\GAP-AUDIT-REPORT.md` (`WAW-AUDIT-01`, `04`, `05`, `12`, `13`, `14`)
- Relevant files:
  - `D:\workspace\waw\tui\src\agent\tools\desktop\native-runtime.ts` (295 lines: `SHADOW_SAFE:95`, `applyNativeToolRuntime`)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\register.ts` (239 lines: `emitNativeGoal:37`, `emitNativePlan:76`, `hostFor`, `onNativeResult`)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\shell.ts` (392 lines) & `tui\src\agent\tools\shell-budget.ts` (293 lines)
  - `D:\workspace\waw\tui\src\agent\desktop-ports\types.ts` (508 lines) & `create.ts` (135 lines)
  - `D:\workspace\waw\tui\src\agent\composition.ts` (check `emit`, `nativeShell`, `modules`)
  - `D:\workspace\waw\tui\src\feed\feed.ts` (1275 lines: `kernelFeed`, `emitScoped:192`, `emit`, `states.get(sid)?.checkpoint?.requestId`, `nativeShell:677`)
  - `D:\workspace\waw\tui\src\host\http-host.ts` (967 lines) & `tui\src\host\session.ts` (291 lines)
  - `D:\workspace\waw\tui\src\host\native-tools\{waw-tools.ts,native-bdy.ts,native-shell-job.ts}`
  - `D:\workspace\waw\native\waw-tools\src\shell_jobs.rs` (442 lines) & `native\waw-tools\build.ps1` (17 lines)
  - `D:\workspace\waw\tui\test\native-{wiring,plan-parity,spec-parity}.test.ts` & `tui\src\agent\tools\desktop\native-runtime.test.ts`
  - Search all callers of `ports.emit` across `tui/src/` (e.g., `tree.ts` or any other desktop tools)

## Owned Paths (Strict Scope)

- Allowed to modify (empty if `READ-ONLY`):
  - _(none — strictly READ-ONLY)_
- Forbidden / Non-goals:
  - Do NOT create, modify, format, or delete any file in the repository.
  - Do NOT run `git commit`, `git push`, `cargo build`, `build.ps1`, or any write/test command.
  - Do NOT audit unrelated `document` / `waw-doc` WIP hunks (ignore `DocumentPort` / `registerDesktopDocumentTools` hunks in `types.ts`, `create.ts`, `register.ts`).

## Implementation / Research Steps

1. Trace every `ports.emit` caller and `feed.ts` `emitScoped` / `emit` / `runtime.onEvent` / `kernel.bundled.setEmit`:
   - Search `tui/src/` for all `.emit(` / `ports.emit` usages (e.g., `register.ts`, `tree.ts`, etc.).
   - Inspect `feed.ts` `emitScoped` and `emit` for `null` vs `undefined` vs `''` `sessionId` edge cases, `requestId` mismatch when `sessionId !== activeId` (does `states.get(sid)?.checkpoint?.requestId` match or misroute?), and `emitNativePlan` reading the plan file synchronously from disk (`readPlan`) while `plan_updated` fires.
2. Trace `nativeShell` end-to-end (`http-host.ts` → `session.ts` → `feed.ts` → `composition.ts` → `create.ts` → `shell.ts` → `shell-budget.ts` → `native-shell-job.ts` → `shell_jobs.rs`):
   - Verify `WawToolsShellJobs.available()` Windows vs POSIX gating (`supports()` vs `available()`), startup/spawn/poll/kill error handling, timeout & `AbortSignal` cleanup, output chunking/truncation, and process-group kill (`-pid`) behavior in `shell_jobs.rs` / `native-shell-job.ts` now that production POSIX wiring is live!
3. Audit `SHADOW_SAFE`, `fallbackTs`, and `native-runtime.ts`:
   - Check every entry remaining in `SHADOW_SAFE`: specifically check whether `spec::index` or `spec::read` has disk side effects (e.g. `scan_workspace` writing `specs/<id>/index.json` or `.specify/index.json` or seeding templates/constitution) that violate shadow mode!
   - Check `fallbackTs` path in `register.ts` / `native-runtime.ts` (e.g., remote workspace or `spec` fallback).
4. Audit `build.ps1` and tests (`native-wiring.test.ts`, `native-plan-parity.test.ts`, `native-spec-parity.test.ts`, `native-runtime.test.ts`):
   - Check `build.ps1` for residual race/error handling issues.
   - Check each test file for mocks that bypass real wiring, missing negative cases, or assertions that can pass vacuously (false positives).

## Verification Gate

- Direct `read_file` verification of every cited `file:line` across host, feed, shell, runtime, and test files -> expected: 0 unverified line numbers, 0 workspace modifications, `STATUS: DONE`.

## Blocker Policy

If any required file is unreadable or a path is missing, stop and return `STATUS: BLOCKED` with the exact missing path or error.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: `none`
- `SUMMARY`: Structured markdown report containing:
  1. **Remediation Check (`WAW-AUDIT-01`, `04`, `05`, `12`, `13`, `14`)**: status with `file:line`
  2. **Candidate Findings**: each with `Title`, `Proposed Severity (P0-P3)`, `Category (Omission | New Regression | Latent Bug)`, `Locations (file:line)`, `Trigger / Control Flow`, `Impact`, `Suggested Minimal Fix`
  3. **Checked & Clean / Refuted Items**: wiring/tests verified sound with `file:line`
- `VERIFICATION`: list of files/line ranges directly read and confirmation of zero writes
- `RISKS_OR_NOTES`: any cross-lens interactions handed off to Wave 2 (`T005`)
