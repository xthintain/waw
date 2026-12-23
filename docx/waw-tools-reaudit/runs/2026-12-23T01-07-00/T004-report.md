# T004 Audit Report — Lens D: Host Event Wiring, `nativeShell`, `SHADOW_SAFE`, Fallback & Build/Test Gaps (post-`98cda141`)

- **Executor**: `Gemini Helium (High)` (`e5262cf6-528c-4620-b568-9ff646e4e0c2`)
- **Status**: `DONE` | **Mode**: `READ-ONLY`

## 1. Remediation Check (`WAW-AUDIT-01`, `04`, `05`, `12`, `13`, `14`)

- `WAW-AUDIT-01`: `REMEDIATED` (`SHADOW_SAFE` removes all 6 mutating `cmd::plan::*`; `spec::*` never in `SHADOW_SAFE`). Minor residual: `cmd::plan::get`/`cmd::goal::get` quarantine corrupt files (`D-06`).
- `WAW-AUDIT-04`: `REMEDIATED` (`ports.emit` 2-arg + `emitScoped`), minor `''` empty-string edge (`D-04`) and sync-read/clear edge (`D-05`).
- `WAW-AUDIT-05`: `REMEDIATED` (`kernelFeed` forwards `nativeShell` to `createComposition`), **newly exposing latent POSIX `shell_jobs.rs` / `native-shell-job.ts` bugs (`D-01`, `D-02`, `D-03`, `D-07`)**.
- `WAW-AUDIT-12`: `PARTIALLY_REMEDIATED` (`build.ps1` uses `$PID` temp name + `finally`, but does not check `$LASTEXITCODE` after `cargo build --release`, `D-08`).
- `WAW-AUDIT-13`: `NOT_REMEDIATED` (deferred: `CLAUDE.md:52`, `docs/tui.md:820-822`, `waw-tools.ts:247-251` still say `39`).
- `WAW-AUDIT-14`: `PARTIALLY_REMEDIATED` (remaining test gaps in `D-09`).

## 2. Candidate Findings

- **D-01 (P1, Latent Bug newly exposed by `WAW-AUDIT-05`)**: `JobRegistry` (`shell_jobs.rs:168-170,233-242`) never evicts settled jobs, and `shutdown_all()` kills EVERY historical PID (settled or not!) sleeping 100ms sequentially per PID (`shell.rs:318-331`). Causes (1) Unix PID-reuse `SIGKILL` hazard on `-pid`, (2) after >=15 commands exceeds `WAW_TOOLS_SHUTDOWN_TIMEOUT_MS = 1500ms` (`waw-tools.ts:18`) causing `SIGKILL` before `self.bdy.shutdown()` (`runtime.rs:100`), (3) unbounded memory leak (up to 2 MiB+ per job).
- **D-02 (P2, Latent Bug newly exposed by `WAW-AUDIT-05`)**: `NativeShellJob.pollOnce` (`native-shell-job.ts:223-226`) resets `this.outSince`/`errSince` **backwards** (`poll.out[0]?.o`) AFTER `consume()` already advanced it, duplicating up to 1 MiB of output on every ring-buffer eviction.
- **D-03 (P2, Latent Bug newly exposed by `WAW-AUDIT-05`)**: `kill_abort(pid)` (`shell_jobs.rs:218-231,368-379`) spawns detached thread sleeping 500ms then unconditionally sending `SIGKILL` to `pid` without checking `state.settled` (PID-reuse hazard on fast-exiting jobs).
- **D-04 (P2, New Regression)**: `emitScoped` (`feed.ts:192-197`) treats empty string `sessionId === ''` as authoritative (`'' ?? explicit ?? activeId` -> `''`), stripping `sessionId` and `requestId`.
- **D-05 (P2, Omission)**: `emitNativePlan`/`emitNativeGoal` (`register.ts:55-67,85-101`) post-lock `readFileSync` can emit a `{ status: 'cleared' }` plan object on race, and `clear` emits unconditionally when nothing existed.
- **D-06 (P3, Omission)**: `SHADOW_SAFE` includes `cmd::plan::get`/`cmd::goal::get`, which quarantine corrupt JSON via rename.
- **D-07 (P3, Latent Bug/Perf)**: `NativeShellJob.pollOnce` (`native-shell-job.ts:236-237`) aborts tracking on any transient RPC error (leaving child untracked/unkilled); `shell_jobs.rs:331-337` `append_tail` allocates `Vec<char>` of up to 131k chars per 16 KiB chunk while holding `JobState` mutex.
- **D-08 (P2, Omission)**: `native/waw-tools/build.ps1:3` does not check `$LASTEXITCODE` after `cargo build --release` (PowerShell 5.1 `$ErrorActionPreference = 'Stop'` does not stop on native exit codes, silently copying stale `target\release\waw-tools.exe` into `dist\` with exit 0).
- **D-09 (P3, Omission)**: Test coverage gaps — `shell-exec-native.test.ts:130-155` doesn't spy on `spawn` (passes even if nativeShell falls back); missing >1 MiB `outReset` and multi-settled-job `shutdown` tests; missing `fallbackTs: true` and `sessionId === ''` tests; `native-spec-parity` misses `.specify/` and `spec.md` symlink cases.
- **D-10 (P3, Omission)**: `CLAUDE.md:52`, `docs/tui.md:820-822`, `waw-tools.ts:247-251` still cite 39 tools.
