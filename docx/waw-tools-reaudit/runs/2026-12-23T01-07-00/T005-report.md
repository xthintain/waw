# T005 Synthesis Report — Independent Adversarial Verification (post-`98cda141`)

- **Executor**: `Gemini Helium (High)` (`22836fb3-8419-42e4-b3c4-4873a34df55c`)
- **Status**: `DONE` | **Mode**: `READ-ONLY`
- **Baseline Commit**: `98cda141` (`fix(waw-tools): remediate P1/P2/P3 lock, fence, shadow and host gaps`)

## 1. Summary Counts

- **Confirmed Deduplicated Findings**: **33** (`0 P0`, **`5 P1`**, **`12 P2`**, **`16 P3`**)
- **Refuted / Narrowed Wave 1 Claims**: **7**
- **Prior `WAW-AUDIT-01..14` Reconciliation**: 4 fully `REMEDIATED` (`01`, `04`, `05`, `11`), 7 `PARTIALLY_REMEDIATED` (`02`, `03`, `06`, `07`, `09`, `12`, `14`), 3 `DEFERRED` (`08`, `10`, `13`).

## 2. Confirmed P1 Findings (5)

1. **`REAUDIT-01` (P1)** — `JobRegistry` (`native/waw-tools/src/shell_jobs.rs:168-170,233-242`) never evicts settled jobs; `shutdown_all()` kills every historical PID sequentially (`shell.rs:318-342`), causing Unix PID-reuse `SIGKILL` hazard, exceeding `WAW_TOOLS_SHUTDOWN_TIMEOUT_MS = 1500ms` (`waw-tools.ts:18`) after >=15 commands (killing `waw-tools` before `self.bdy.shutdown()` at `runtime.rs:100`), and leaking ~2 MiB+/job. _(Newly exposed by `WAW-AUDIT-05` wiring `nativeShell` in `kernelFeed`.)_
2. **`REAUDIT-02` (P1)** — No cross-process lock (nor TS queue/lock) on `.waw/goals/<session>.json` (`goal.rs:19,226,243,258`, `goal/store.ts:40-42,66-69`, `goal/index.ts:56-137`, `pursuit/index.ts:60-63,77`, `run-routes.ts:96-121,279-360`).
3. **`REAUDIT-03` (P1)** — TS `localSpecIo` (`tui/src/plugins/spec/io.ts:29-48`) remains completely unfenced while live on HTTP `/spec/*` routes (`spec-routes.ts:101,182` → `spec/index.ts:99`) and on `WAW_TOOL_RUNTIME=ts`/fallback.
4. **`REAUDIT-04` (P1)** — Stale-lock eviction TOCTOU (`file_atomic.rs:154-178`, `session-file.ts:110-138`): two processes both see stale lock L0; B removes L0 and creates fresh L1; A blindly unlinks L1 by path and acquires L2 concurrently.
5. **`REAUDIT-05` (P1)** — Unconditional `Drop`/`finally` lockfile unlink without owner token (`file_atomic.rs:138-142,198-202`, `session-file.ts:100,148-152`): if holder A stalls >30s and B evicts & creates L1, A's release blindly deletes B's L1.

## 3. Confirmed P2 Findings (12)

6. **`REAUDIT-06` (P2)** — TS `withLockFile` (`session-file.ts:116-129,138-144`) unconditionally sets `evicted = true` even when `unlink` throws `EPERM`/`EACCES`/`EBUSY`, triggering `if (evicted) continue` and spinning forever while bypassing `deadline` and `sleep`.
7. **`REAUDIT-07` (P2)** — Rust (`file_atomic.rs:154,190-192`) & TS (`session-file.ts:109-110`) abort immediately on Windows `PermissionDenied`/`EACCES`/`EPERM`/`EBUSY` (delete-pending lockfile) instead of retrying.
8. **`REAUDIT-08` (P2)** — `spec::*` lacks cross-process locking (`spec_ops.rs` in-process only) while HTTP `POST /spec/*` (`spec-routes.ts:188-270`) mutates via TS `localSpecIo` raw non-atomic `writeFile` (`io.ts:34`).
9. **`REAUDIT-09` (P2)** — Unlocked corrupt-file quarantine (`plan.rs:108-122,231-237`, `plan/service.ts:89`, `plan/store.ts:75-77,98`, `goal/store.ts:40-42,58`, `pursuit/index.ts:60-63`) can rename away a valid plan/goal written concurrently.
10. **`REAUDIT-10` (P2)** — `emitNativePlan`/`emitNativeGoal` (`register.ts:55-67,76-102`) unconditionally emit & write `null` snapshot on no-op `clear`, and post-lock `readFileSync` can emit a `{ status: 'cleared' }` plan object on concurrent clear.
11. **`REAUDIT-11` (P2)** — `fence_plan_dir`/`fencePlanDir` (`plan.rs:68-106`, `plan/store.ts:35-57`) accept arbitrary in-workspace subdirs (`.`, `.waw`, `.waw/goals`, `src`) and skip intermediate internal symlink checks (`.waw`, `.waw/plans`).
12. **`REAUDIT-12` (P2)** — `hello`/`call` `workspaceRoot` & allowed-roots contract unimplemented (`runtime.rs:110-134,211-218`; deferred `WAW-AUDIT-08`).
13. **`REAUDIT-13` (P2, P1 on packaged builds missing `templates/spec-kit`)** — `native-runtime.ts:229-242` spreads raw model `args` without stripping `__*` internal host keys; live vectors verified for `__templatesDir` (when `specTemplatesDir()` is `null`), `__featureSteps` (when empty/spec off), `__sessionId` (when `ctx.sessionId` is `undefined`), and `__activeModelId`.
14. **`REAUDIT-14` (P2)** — `NativeShellJob.pollOnce` (`native-shell-job.ts:223-226`) rewinds `outSince`/`errSince` backwards after `consume()` when `outReset`/`errReset` fires, duplicating up to ~1 MiB of output. _(Exposed by `WAW-AUDIT-05`.)_
15. **`REAUDIT-15` (P2)** — `kill_abort(pid)` (`shell_jobs.rs:218-231,368-379`) spawns a detached 500ms `SIGKILL` thread without checking `state.settled`. _(Exposed by `WAW-AUDIT-05`.)_
16. **`REAUDIT-16` (P2)** — `emitScoped` (`feed.ts:178-197`) treats empty string `sessionId === ''` as authoritative over `event.sessionId` and `activeId`, stripping both `sessionId` and `requestId`.
17. **`REAUDIT-17` (P2)** — `native/waw-tools/build.ps1:3` omits `$LASTEXITCODE` check after `cargo build --release` (PowerShell 5.1 silently copies stale `target\release\waw-tools.exe` into `dist\` with exit 0).

## 4. Confirmed P3 Findings (16)

- `REAUDIT-18`: `spec_sections.rs:26-43,71-87,98-113` `js_slice_range` duplicates straddling supplementary-plane emoji across pages & drops `#`-only headings (`WAW-AUDIT-10`).
- `REAUDIT-19`: `write_plan`/`writePlan` (`plan.rs:140-141`, `plan/store.ts:116`) keys output path from `plan.sessionId` inside JSON instead of locked caller `session_key`.
- `REAUDIT-20`: `scoped_lock` (`file_atomic.rs:91-100`) keys by raw `workspace.display()` (case/slash variants split mutex on Windows) and never prunes entries.
- `REAUDIT-21`: `write_plan` (`plan.rs:135-189`, `plan/store.ts:114-132`) commits main file before mirror writes; mirror failure skips emit/snapshot while main file changed.
- `REAUDIT-22`: Atomic helper hygiene (`file_atomic.rs:41-61,76`, `goal.rs:64-65`, `session-file.ts:93,139,187`).
- `REAUDIT-23`: `planDir` serializes `\` on Windows (`plan.rs:279-283`, `plan/service.ts:162`), causing literal-`\` dir on POSIX if synced.
- `REAUDIT-24`: `skill.rs:44-66,114-125,210-225,255` & TS `skill-book/read.ts:67,81,108` shared book-root hardening gaps.
- `REAUDIT-25`: `path_fence.rs:14-57` misses extended Windows device names (`CONIN$`, `CONOUT$`, `CLOCK$`, `COM0`, `LPT0`, superscripts) and verbatim `\\?\` prefix fails closed.
- `REAUDIT-26`: `spec_store.rs:455-462` (`write_workspace_index`) uses cached `paths.specify_dir.join("index.json")` instead of `fence_write_rel`.
- `REAUDIT-27`: `spec_store.rs:412-423` (`feature_index_unchanged`) ignores `updatedAt` (no current consumer breaks; document intentionally).
- `REAUDIT-28`: `plan.rs:134-137` skips mirrors if `planDir` absent vs TS `plan/store.ts:113-114` throwing.
- `REAUDIT-29`: `update_todo` (`plan.rs:377`, `plan/tools.ts:191`) omits runtime `status` enum validation.
- `REAUDIT-30`: `SHADOW_SAFE` (`native-runtime.ts:111,113`) includes `cmd::{plan,goal}::get` which quarantine corrupt JSON via rename.
- `REAUDIT-31`: `NativeShellJob.pollOnce` (`native-shell-job.ts:236-237`) stops tracking on transient RPC error; `shell_jobs.rs:331-337` `append_tail` allocates `Vec<char>` under mutex.
- `REAUDIT-32`: Residual test gaps (`shell-exec-native.test.ts` spy, >1 MiB `outReset`, `shutdown_all` settled-job skip, `fallbackTs`/`__*` strip, `sessionId === ''`, lock TOCTOU/`EPERM`, `goal` cross-process concurrency).
- `REAUDIT-33`: Stale `39` tool count in `CLAUDE.md:52`, `docs/tui.md:820-822`, `waw-tools.ts:247-251` (`WAW-AUDIT-13`).

## 5. Refuted / Narrowed Claims (7)

1. `fs::remove` 8.3 short-name root bypass (`F-B7`) — **REFUTED** (`fs.rs:53` rejects lexical mismatch before `fs.rs:402`).
2. `within_root` `\\?\` mismatch as security bypass (`F-B7`) — **REFUTED** (fails closed; tracked as false-deny `REAUDIT-25`).
3. `write_workspace_index` unguarded `.specify/` symlink (`F-B8`) — **PARTIALLY REFUTED** (`spec_store.rs:456,460` + `file_atomic.rs:68` already check; narrowed to `REAUDIT-26`).
4. `PlanSnapshotStore.save` race as new `98cda141` regression / cleared resurrection (`A-08`) — **REFUTED** (inherited from `plan/index.ts:52`, `snapshot.ts:74` blocks non-`active` resurrection; live-UI clear race kept in `REAUDIT-10`).
5. All 7 `__*` keys spoofable in normal host wiring (`F-B4`/`C-04`) — **PARTIALLY REFUTED** (`configDir`/`skillsDir`/`models` overwritten in `register.ts`; `bdy::*` reads `params.host.configDir`; narrowed to 4 live vectors in `REAUDIT-13`).
6. No test covers `.specify/` and `spec.md` symlink escapes (`D-09`) — **PARTIALLY REFUTED** (`spec_store.rs:625-672` covers all 6 symlink paths in Rust unit tests).
7. Windows `planDir` `\` breaks Web/Desktop UI (`F-B5`) — **REFUTED for UI** (display-only; POSIX cross-OS write quirk kept in `REAUDIT-23`).

## 6. Recommended Remediation Wave Order

- **Wave A (Immediate POSIX `nativeShell` safety)**: `REAUDIT-01`, `REAUDIT-14`, `REAUDIT-15`, `REAUDIT-31`.
- **Wave B (Locking protocol correctness)**: `REAUDIT-04`, `REAUDIT-05`, `REAUDIT-06`, `REAUDIT-07`, `REAUDIT-22`.
- **Wave C (Roll fixed locks to goal/spec + quarantine safety)**: `REAUDIT-02`, `REAUDIT-08`, `REAUDIT-09`, `REAUDIT-19`.
- **Wave D (Security boundary closure)**: `REAUDIT-03`, `REAUDIT-13`, `REAUDIT-11`.
- **Wave E (Event/Build/Parity/Test/Doc polish)**: `REAUDIT-10`, `REAUDIT-16`, `REAUDIT-17`, `REAUDIT-18`, `REAUDIT-20..29`, `REAUDIT-30`, `REAUDIT-32`, `REAUDIT-33`.
- **Deferred decision**: `REAUDIT-12` (`WAW-AUDIT-08`).
