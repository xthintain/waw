# T002: `nativeShell` TS Stream Cursor & Transient Poll Error Resilience

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `-`

## Goal

Fix `REAUDIT-14` and `REAUDIT-31` (TS half) in `native-shell-job.ts` so `outReset`/`errReset` never rewinds `outSince`/`errSince` backwards after `consume()`, and `pollOnce` tolerates transient RPC errors with bounded consecutive retries instead of prematurely abandoning a running job.

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-reaudit-remediation\plan\PLAN.md`
- Relevant files:
  - `D:\workspace\waw\tui\src\host\native-tools\native-shell-job.ts` (lines 200-255: `pollOnce` and `consume`)
  - `D:\workspace\waw\tui\src\host\native-tools\native-shell-job.test.ts` (lines 1-95: existing real-sidecar tests)

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `D:\workspace\waw\tui\src\host\native-tools\native-shell-job.ts`
  - `D:\workspace\waw\tui\src\host\native-tools\native-shell-job.test.ts`
- Forbidden / Non-goals:
  - Do not modify `waw-tools.ts`, `shell-exec-native.test.ts`, or Rust files.
  - Do not run `git commit` / `git push` or alter remotes.

## Implementation Steps

1. **Fix `outReset`/`errReset` cursor rewind (`REAUDIT-14`)**:
   - Inspect `NativeShellJob.pollOnce` (`native-shell-job.ts:218-235`):
     Currently `this.consume('out', poll.out)` advances `this.outSince` to the end of the last consumed chunk, and THEN `if (poll.outReset) this.outSince = poll.out[0]?.o ?? this.outSince` rewinds `this.outSince` back to `poll.out[0]?.o`, duplicating up to ~1 MiB of output on the next poll!
   - Replace those two lines so `outSince` / `errSince` are strictly monotonic:
     - `this.consume('out', poll.out)` and `this.consume('err', poll.err)` already update `this.outSince` / `this.errSince` to `chunk.o + buffer.byteLength`.
     - Only if `poll.outReset && poll.out.length === 0`, advance `this.outSince = Math.max(this.outSince, poll.totalOut)` (and symmetrically for `errReset`: `if (poll.errReset && poll.err.length === 0) this.errSince = Math.max(this.errSince, poll.totalErr)`). Never set `outSince`/`errSince` backwards!
2. **Tolerate bounded transient RPC errors in `pollOnce` (`REAUDIT-31`)**:
   - Add `private consecutivePollErrors = 0` and `const MAX_CONSECUTIVE_POLL_ERRORS = 5`.
   - On successful `shell.poll` response: reset `this.consecutivePollErrors = 0`.
   - In `catch (error)`:
     - Extract `message = error instanceof Error ? error.message : String(error)`.
     - Identify fatal permanent errors (`/unknown shell job:|waw-tools rpc closed|waw-tools exited/i.test(message)`).
     - Increment `this.consecutivePollErrors += 1`.
     - Only call `this.finish(errorResult(message))` when the error is fatal OR `this.consecutivePollErrors >= MAX_CONSECUTIVE_POLL_ERRORS`. Otherwise keep the interval running so the next poll can recover!
3. **Add regression tests (`REAUDIT-32`)**:
   - In `native-shell-job.test.ts`, add mock `WawTools` unit tests (that always run on both Windows and POSIX, outside the POSIX-only `describe.skipIf(!binary || !jobs)` block!) covering:
     1. **`outReset` cursor monotonicity (>1 MiB eviction simulation)**: first poll returns `outReset: true`, `out: [{ o: 100, d: base64('abc') }, { o: 103, d: base64('def') }]`, `totalOut: 106`; verify second poll sends `outSince: 106` (NOT `100`!) and `onOutput` receives `'abcdef'` exactly once without duplication, plus empty `out: []` with `outReset: true, totalOut: 200` advances `outSince` to `200`.
     2. **Transient `shell.poll` error recovery**: mock `request('shell.poll', ...)` rejecting twice with transient timeout, then resolving with `settled: true`; assert job settles cleanly with exitCode `0` and stdout intact.
     3. **Bounded failure ceiling**: mock `shell.poll` rejecting 5 consecutive times; assert job settles with `errorResult`.

## Verification Gate

- `pnpm.cmd --filter @waw/tui test -- src/host/native-tools/native-shell-job.test.ts` -> expected: exit `0`, all unit tests pass (and on POSIX with binary, real sidecar tests pass).

## Blocker Policy

If blocked by missing dependencies or failures outside owned paths, stop and return `STATUS: BLOCKED` with exact output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths (or `none`)
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
