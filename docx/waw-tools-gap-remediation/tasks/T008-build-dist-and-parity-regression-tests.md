# T008: Rebuild `dist/waw-tools.exe`, Add Real-Sidecar Parity Tests & Run Full Gates

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `T002, T003, T005, T006, T007`

## Goal

Rebuild `native/waw-tools/dist/waw-tools.exe` via `build.ps1`, add end-to-end real-sidecar regression tests for cross-process `plan` locking (`WAW-AUDIT-02`), `spec::*` symlink/junction escape (`WAW-AUDIT-03`), and `__templatesDir` override (`WAW-AUDIT-11`), and run all verification gates.

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-gap-remediation\plan\PLAN.md`
- Relevant files:
  - `D:\workspace\waw\native\waw-tools\build.ps1` _(updated by `T003`)_
  - `D:\workspace\waw\native\waw-tools\dist\waw-tools.exe` _(gitignored release binary built by `build.ps1`)_
  - `D:\workspace\waw\tui\test\native-plan-parity.test.ts` (lines 335–370: `emitNativePlan` test)
  - `D:\workspace\waw\tui\test\native-spec-parity.test.ts` (lines 221–292: `contracts`, `implement`, `analyze`, `read` edge cases)

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `D:\workspace\waw\native\waw-tools\dist\waw-tools.exe` _(generated via `build.ps1`)_
  - `D:\workspace\waw\tui\test\native-plan-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-spec-parity.test.ts`
- Forbidden / Non-goals:
  - Do not modify any Rust or TS production source files unless a bug is uncovered (in which case stop and report `STATUS: BLOCKED` with exact error output).
  - Do not touch any pre-existing WIP files (`document` / `waw-doc`).
  - Do not run `git commit`, `git push`, or alter remotes.

## Implementation / Research Steps

1. Run `powershell -NoProfile -ExecutionPolicy Bypass -File D:\workspace\waw\native\waw-tools\build.ps1` so `native/waw-tools/dist/waw-tools.exe` reflects all `T004`/`T006`/`T007` changes and leaves zero `.waw-tools.*.tmp.exe` residue.
2. In `D:\workspace\waw\tui\test\native-plan-parity.test.ts`:
   - Add an integration test verifying concurrent `PlanService` (TS) + `WawTools` (`cmd::plan::add_todo` / `cmd::plan::update_todo` in Rust sidecar process) mutations on the same workspace and session do not lose updates and leave no `.lock` / `.tmp` files behind.
3. In `D:\workspace\waw\tui\test\native-spec-parity.test.ts`:
   - Add a real-sidecar symlink/junction root-escape test (`symlinkSync(..., ..., process.platform === 'win32' ? 'junction' : 'dir')` on `specs` or `specs/001-x/contracts` pointing to an outside temp dir) verifying `spec::new` / `spec::contracts` / `spec::read` fail closed and never read or overwrite outside files.
   - Add a real-sidecar `__templatesDir` override test verifying a custom `spec-template.md` in `__templatesDir` is used by `spec::new` when passed in `host.templatesDir` / `__templatesDir`.
4. Record `OpenWith.exe` process count before and after running all commands (delta must be `0`).
5. Run the complete verification gate suite below.

## Verification Gate

- `cargo test --manifest-path native/waw-tools/Cargo.toml` -> expected: exit `0`, 0 warnings, all unit tests pass.
- `powershell -NoProfile -ExecutionPolicy Bypass -File native/waw-tools/build.ps1` -> expected: exit `0`, `dist/waw-tools.exe` updated.
- `pnpm.cmd --dir tui exec vitest run test/native-plan-parity.test.ts test/native-spec-parity.test.ts test/native-goal-parity.test.ts test/tool-catalog.snapshot.test.ts test/native-wiring.test.ts test/feed.test.ts src/agent/tools/desktop/native-runtime.test.ts src/plugins/session-file.test.ts src/plugins/plan/service.test.ts src/plugins/plan/store.test.ts` -> expected: exit `0`, all tests pass.
- `pnpm.cmd --dir tui run typecheck` -> expected: exit `0`.
- `node scripts/check-boundaries.mjs` -> expected: exit `0`, 0 new errors.
- `OpenWith.exe` process count delta = `0`.

## Blocker Policy

If blocked by missing dependencies, permissions, ambiguity, or failures outside owned paths, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths (or `none`)
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
