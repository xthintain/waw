# Atomic Tasks Index

| ID   | File                                                                                               | Wave | Depends On         | REAUDIT Coverage                             | Owned Paths                                                                                                                                                                                                                                                                                                                                       | Author Model             | Executor Model         | TypeName | Workspace | Mode              | Status |
| :--- | :------------------------------------------------------------------------------------------------- | :--- | :----------------- | :------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :----------------------- | :--------------------- | :------- | :-------- | :---------------- | :----- |
| T001 | [T001-native-shell-rust-lifecycle.md](./T001-native-shell-rust-lifecycle.md)                       | 1    | -                  | `REAUDIT-01, 15, 31, 32`                     | `native/waw-tools/src/shell_jobs.rs`                                                                                                                                                                                                                                                                                                              | `Gemini Hydrogen (High)` | `Gemini Helium (High)` | `self`   | `inherit` | `invoke_subagent` | `DONE` |
| T002 | [T002-native-shell-ts-cursor-resilience.md](./T002-native-shell-ts-cursor-resilience.md)           | 1    | -                  | `REAUDIT-14, 31, 32`                         | `tui/src/host/native-tools/native-shell-job.ts`, `tui/src/host/native-tools/native-shell-job.test.ts`                                                                                                                                                                                                                                             | `Gemini Hydrogen (High)` | `Gemini Helium (High)` | `self`   | `inherit` | `invoke_subagent` | `DONE` |
| T003 | [T003-cross-process-lock-and-atomic-hygiene.md](./T003-cross-process-lock-and-atomic-hygiene.md)   | 1    | -                  | `REAUDIT-04, 05, 06, 07, 09, 20, 22, 32`     | `native/waw-tools/src/tools/file_atomic.rs`, `tui/src/plugins/session-file.ts`, `tui/src/plugins/session-file.test.ts`                                                                                                                                                                                                                            | `Gemini Hydrogen (High)` | `Gemini Helium (High)` | `self`   | `inherit` | `invoke_subagent` | `DONE` |
| T004 | [T004-feed-build-sections-and-docs.md](./T004-feed-build-sections-and-docs.md)                     | 1    | -                  | `REAUDIT-16, 17, 18, 32, 33`                 | `tui/src/feed/feed.ts`, `tui/test/feed.test.ts`, `native/waw-tools/build.ps1`, `native/waw-tools/src/tools/spec_sections.rs`, `CLAUDE.md`, `docs/tui.md`, `tui/src/host/native-tools/waw-tools.ts`                                                                                                                                                | `Gemini Hydrogen (High)` | `Gemini Helium (High)` | `self`   | `inherit` | `invoke_subagent` | `DONE` |
| T005 | [T005-goal-cross-process-lock-and-quarantine.md](./T005-goal-cross-process-lock-and-quarantine.md) | 2    | `T003`             | `REAUDIT-02, 09, 10, 22, 32`                 | `native/waw-tools/src/tools/goal.rs`, `tui/src/plugins/goal/store.ts`, `tui/src/plugins/goal/index.ts`, `tui/src/plugins/goal/tools.ts`, `tui/src/plugins/pursuit/index.ts`, `tui/src/plugins/goal/store.test.ts`, `tui/test/native-goal-parity.test.ts`                                                                                          | `Gemini Hydrogen (High)` | `Gemini Helium (High)` | `self`   | `inherit` | `invoke_subagent` | `DONE` |
| T006 | [T006-plan-invariants-lock-and-quarantine.md](./T006-plan-invariants-lock-and-quarantine.md)       | 2    | `T003`             | `REAUDIT-09, 10, 11, 19, 21, 23, 28, 29, 32` | `native/waw-tools/src/tools/plan.rs`, `tui/src/plugins/plan/store.ts`, `tui/src/plugins/plan/service.ts`, `tui/src/plugins/plan/tools.ts`, `tui/src/plugins/plan/store.test.ts`, `tui/test/native-plan-parity.test.ts`                                                                                                                            | `Gemini Hydrogen (High)` | `Gemini Helium (High)` | `self`   | `inherit` | `invoke_subagent` | `DONE` |
| T007 | [T007-spec-fencing-lock-and-index-hygiene.md](./T007-spec-fencing-lock-and-index-hygiene.md)       | 2    | `T003`             | `REAUDIT-03, 08, 26, 27, 32`                 | `native/waw-tools/src/tools/spec_ops.rs`, `native/waw-tools/src/tools/spec_store.rs`, `tui/src/plugins/spec/io.ts`, `tui/src/plugins/spec/service.ts`, `tui/src/plugins/spec/index.ts`, `tui/test/native-spec-parity.test.ts`, `tui/test/host-spec-routes.test.ts`                                                                                | `Gemini Hydrogen (High)` | `Gemini Helium (High)` | `self`   | `inherit` | `invoke_subagent` | `DONE` |
| T008 | [T008-path-fence-windows-and-skill-hardening.md](./T008-path-fence-windows-and-skill-hardening.md) | 3    | `T003`             | `REAUDIT-24, 25, 32`                         | `native/waw-tools/src/tools/path_fence.rs`, `native/waw-tools/src/tools/fs.rs`, `native/waw-tools/src/tools/skill.rs`, `tui/src/plugin-hub/skill-book/read.ts`, `tui/test/native-skill-parity.test.ts`, `tui/test/native-tools-parity.test.ts`                                                                                                    | `Gemini Hydrogen (High)` | `Gemini Helium (High)` | `self`   | `inherit` | `invoke_subagent` | `DONE` |
| T009 | [T009-native-runtime-strip-shadow-and-emit.md](./T009-native-runtime-strip-shadow-and-emit.md)     | 3    | `T005, T006`       | `REAUDIT-10, 13, 30, 32`                     | `tui/src/agent/tools/desktop/native-runtime.ts`, `tui/src/agent/tools/desktop/native-runtime.test.ts`, `tui/src/agent/tools/desktop/register.ts`                                                                                                                                                                                                  | `Gemini Hydrogen (High)` | `Gemini Helium (High)` | `self`   | `inherit` | `invoke_subagent` | `DONE` |
| T010 | [T010-hello-call-allowed-roots-contract.md](./T010-hello-call-allowed-roots-contract.md)           | 4    | `T004, T008, T009` | `REAUDIT-12, 32`                             | `native/waw-tools/src/runtime.rs`, `tui/src/host/native-tools/waw-tools.ts`, `tui/src/host/native-tools/waw-tools.test.ts`, `tui/src/agent/tools/desktop/native-runtime.ts`, `tui/src/agent/tools/desktop/register.ts`, `tui/src/agent/tools/desktop/shell.ts`, `tui/src/agent/tools/shell-exec-native.test.ts`, `tui/test/native-wiring.test.ts` | `Gemini Hydrogen (High)` | `Gemini Helium (High)` | `self`   | `inherit` | `invoke_subagent` | `DONE` |
| T011 | [T011-dist-rebuild-and-full-regression-gate.md](./T011-dist-rebuild-and-full-regression-gate.md)   | 5    | `T010`             | `REAUDIT-01..33` (Full Gate)                 | `native/waw-tools/dist/waw-tools.exe` (rebuild output only; `READ-ONLY` on source)                                                                                                                                                                                                                                                                | `Gemini Hydrogen (High)` | `Gemini Helium (High)` | `self`   | `inherit` | `invoke_subagent` | `DONE` |

## REAUDIT-01..33 Complete Coverage Map

| Finding      | Severity | Primary Task(s)    |
| :----------- | :------- | :----------------- |
| `REAUDIT-01` | P1       | `T001`             |
| `REAUDIT-02` | P1       | `T005`             |
| `REAUDIT-03` | P1       | `T007`             |
| `REAUDIT-04` | P1       | `T003`             |
| `REAUDIT-05` | P1       | `T003`             |
| `REAUDIT-06` | P2       | `T003`             |
| `REAUDIT-07` | P2       | `T003`             |
| `REAUDIT-08` | P2       | `T007`             |
| `REAUDIT-09` | P2       | `T003, T005, T006` |
| `REAUDIT-10` | P2       | `T005, T006, T009` |
| `REAUDIT-11` | P2       | `T006`             |
| `REAUDIT-12` | P2       | `T010`             |
| `REAUDIT-13` | P2       | `T009`             |
| `REAUDIT-14` | P2       | `T002`             |
| `REAUDIT-15` | P2       | `T001`             |
| `REAUDIT-16` | P2       | `T004`             |
| `REAUDIT-17` | P2       | `T004`             |
| `REAUDIT-18` | P3       | `T004`             |
| `REAUDIT-19` | P3       | `T006`             |
| `REAUDIT-20` | P3       | `T003`             |
| `REAUDIT-21` | P3       | `T006`             |
| `REAUDIT-22` | P3       | `T003, T005`       |
| `REAUDIT-23` | P3       | `T006`             |
| `REAUDIT-24` | P3       | `T008`             |
| `REAUDIT-25` | P3       | `T008`             |
| `REAUDIT-26` | P3       | `T007`             |
| `REAUDIT-27` | P3       | `T007`             |
| `REAUDIT-28` | P3       | `T006`             |
| `REAUDIT-29` | P3       | `T006`             |
| `REAUDIT-30` | P3       | `T009`             |
| `REAUDIT-31` | P3       | `T001, T002`       |
| `REAUDIT-32` | P3       | `T001..T011`       |
| `REAUDIT-33` | P3       | `T004`             |
