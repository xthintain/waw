# T011: Rebuild `dist/waw-tools.exe` & Full Regression Gate

- **Mode**: `EDIT` (rebuild `native/waw-tools/dist/waw-tools.exe` artifact only; `READ-ONLY` on source code)
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `T010`

## Goal

Rebuild `native/waw-tools/dist/waw-tools.exe` via `native/waw-tools/build.ps1`, run all Rust tests, all affected `@waw/tui` Vitest suites (including `tool-catalog.snapshot.test.ts` and all `native-*` parity suites against the freshly built `dist/waw-tools.exe`), `typecheck`, `check-boundaries.mjs`, and verify Windows `OpenWith.exe` process delta = 0.

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-reaudit-remediation\plan\PLAN.md`
- Spec reference: `D:\workspace\waw\docx\waw-tools-reaudit-remediation\plan\SPEC.md`

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `D:\workspace\waw\native\waw-tools\dist\waw-tools.exe` (via `build.ps1` only)
- Forbidden / Non-goals:
  - Do NOT modify any `.rs`, `.ts`, `.tsx`, `.json`, or `.md` source files. If any gate fails, stop and report `STATUS: FAILED` with exact failing output so Tier 1 can dispatch remediation.
  - Do NOT run `git commit` / `git push` or alter remotes.

## Verification Steps

1. **Verify `WAW_TOOLS_BIN` is unset** (`Remove-Item Env:WAW_TOOLS_BIN -ErrorAction SilentlyContinue`) so tests resolve `native/waw-tools/dist/waw-tools.exe` directly.
2. **Rebuild `dist/waw-tools.exe`**:
   `powershell -NoProfile -ExecutionPolicy Bypass -File D:\workspace\waw\native\waw-tools\build.ps1` -> expected exit `0`.
3. **Verify `build.ps1` `$LASTEXITCODE` guard (`REAUDIT-17`)** by checking `build.ps1` fails fast on non-zero `cargo` exit (via inspection or dry check; do NOT leave edits).
4. **Run full Rust test suite**:
   `cargo test --manifest-path D:\workspace\waw\native\waw-tools\Cargo.toml` -> expected exit `0`, 0 failures.
5. **Run `@waw/tui` typecheck & architecture boundary gate**:
   `pnpm.cmd --filter @waw/tui typecheck; node D:\workspace\waw\scripts\check-boundaries.mjs` -> expected exit `0`, 0 errors.
6. **Run `@waw/tui` full Vitest suite (or all affected suites + snapshot) while measuring Windows `OpenWith.exe` process delta**:
   Record `(Get-Process OpenWith -ErrorAction SilentlyContinue).Count` before and after running:
   - `pnpm.cmd --filter @waw/tui test -- test/tool-catalog.snapshot.test.ts`
   - `pnpm.cmd --filter @waw/tui test -- src/plugins/session-file.test.ts src/plugins/goal/store.test.ts src/plugins/plan/store.test.ts src/host/native-tools/waw-tools.test.ts src/host/native-tools/native-shell-job.test.ts src/agent/tools/desktop/native-runtime.test.ts src/agent/tools/shell-exec-native.test.ts test/feed.test.ts test/host-spec-routes.test.ts test/native-wiring.test.ts test/native-goal-parity.test.ts test/native-plan-parity.test.ts test/native-spec-parity.test.ts test/native-skill-parity.test.ts test/native-tools-parity.test.ts`
   - Also run full `pnpm.cmd --filter @waw/tui test` if fast, or verify all native-* parity suites (`native-bdy-parity`, `native-code-parity`, `native-github-*`, `native-memory-parity`, `native-patch-parity`, `native-sandbox-parity`, `native-syntax-parity`, `native-web-parity`).
     Verify `OpenWith.exe` process count delta == 0.
7. **Check `git status --short`** to confirm no unintended files (and all pre-existing `document`/`waw-doc` WIP files remain intact).

## Verification Gate

- Every command above exits `0` with 0 test failures, `check-boundaries.mjs` reports 0 errors, `tool-catalog.snapshot.test.ts` passes untouched, and `OpenWith.exe` delta == 0.

## Blocker Policy

If any build, test, typecheck, or boundary gate fails, stop immediately and return `STATUS: FAILED` with exact failing test/error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: `["D:\\workspace\\waw\\native\\waw-tools\\dist\\waw-tools.exe"]` (or `none` if blocked before build)
- `SUMMARY`: concise bullets of build + all gate results
- `VERIFICATION`: exact commands, exit codes, pass/fail counts, `OpenWith.exe` before/after counts
- `RISKS_OR_NOTES`: out-of-scope observations (including POSIX-only skipped suites on Windows, if any)
