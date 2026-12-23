# T002 Report — `nativeShell` TS Stream Cursor & Transient Poll Error Resilience

- **Executor**: `Gemini Helium (High)` (`2247ccbb-6949-4cf1-bd70-a754455fd19a`)
- **Status**: `DONE`
- **Changed Files**:
  - `D:\workspace\waw\tui\src\host\native-tools\native-shell-job.ts`
  - `D:\workspace\waw\tui\src\host\native-tools\native-shell-job.test.ts`

## Summary

- `REAUDIT-14` (`native-shell-job.ts:229-234`): replaced `outReset`/`errReset` cursor rewinds (`poll.out[0]?.o ?? this.outSince`) with monotonic updates advancing `outSince`/`errSince` to `Math.max(..., poll.totalOut/totalErr)` only when `outReset && out.length === 0` (or `errReset && err.length === 0`).
- `REAUDIT-31` (`native-shell-job.ts:20-21,73,225,244-249`): added `MAX_CONSECUTIVE_POLL_ERRORS = 5`, `FATAL_POLL_ERROR`, and `consecutivePollErrors` counter; resets on success and settles only on fatal error or `>= 5` consecutive transient errors.
- `REAUDIT-32` (`native-shell-job.test.ts:30,97-255`): added 4 always-on mock-`WawTools` unit tests and fixed POSIX real-sidecar `describe.skipIf` guard to `!binary || !jobs?.available()`.

## Verification

- `pnpm.cmd --filter @waw/tui exec vitest run src/host/native-tools/native-shell-job.test.ts` -> exit `0` (`4 passed | 5 skipped (9)`).
- `pnpm.cmd exec eslint tui/src/host/native-tools/native-shell-job.ts tui/src/host/native-tools/native-shell-job.test.ts` -> exit `0`.
