# `waw-tools` Gap Remediation (Audit Wave 1)

- **Status**: `DONE`
- **Tier 1 (Plan & Verify)**: Main conversation model
- **Tier 2 (Doc & Task Author)**: `Gemini Hydrogen (High)`
- **Tier 3 (Atomic Executor)**: `Gemini Helium (High)`
- **Execution Mode**: `wave-subagents`
- **Created**: `2026-12-23`

## Scope Summary

Remediates the 10 confirmed code-level findings from [GAP-AUDIT-REPORT.md](../../CLAUDE-GAP-AUDIT-20261218-013129/GAP-AUDIT-REPORT.md) (`WAW-AUDIT-01`..`04` P1; `WAW-AUDIT-05`, `06`, `07` P2; `WAW-AUDIT-09`, `11`, `12` P3) across `native/waw-tools` and `tui/`, with targeted Rust unit tests, TS host-wiring/shadow/concurrency/fencing tests, rebuilt `native/waw-tools/dist/waw-tools.exe`, and zero `ToolDefinition` drift.

## Directory Map

- [plan/SPEC.md](./plan/SPEC.md) — 目标、范围、非目标与验收场景
- [plan/PLAN.md](./plan/PLAN.md) — 技术设计、模块边界、契约与风险缓解
- [tasks/INDEX.md](./tasks/INDEX.md) — 原子任务清单、波次、依赖与状态
- [tasks/T001-shadow-safe-plan-tools.md](./tasks/T001-shadow-safe-plan-tools.md) — `WAW-AUDIT-01`：移除 `SHADOW_SAFE` 中 6 个写 `cmd::plan::*` 工具及回归测试
- [tasks/T002-ts-plan-lock-and-session-atomic.md](./tasks/T002-ts-plan-lock-and-session-atomic.md) — `WAW-AUDIT-02/07/09` TS 侧：跨进程 lockfile、`writeJsonAtomic` 唯一临时名与 `planDir` 围栏
- [tasks/T003-build-ps1-unique-temp.md](./tasks/T003-build-ps1-unique-temp.md) — `WAW-AUDIT-12`：`build.ps1` 使用 `$PID` 唯一临时名并做 `finally` 清理
- [tasks/T004-rust-file-atomic-and-lock-primitives.md](./tasks/T004-rust-file-atomic-and-lock-primitives.md) — Rust 共享原子写、会话互斥与跨进程 lockfile 原语（`file_atomic.rs`）
- [tasks/T005-ts-host-wiring-emit-shell-templates.md](./tasks/T005-ts-host-wiring-emit-shell-templates.md) — `WAW-AUDIT-04/05/11` TS 宿主接线：`ports.emit` `sessionId`、`nativeShell`、`__templatesDir`
- [tasks/T006-rust-plan-goal-locks-and-fencing.md](./tasks/T006-rust-plan-goal-locks-and-fencing.md) — `WAW-AUDIT-02/07/09` Rust 侧：`plan.rs` 跨进程锁与 `planDir` 围栏、`goal.rs` 会话锁与围栏
- [tasks/T007-rust-spec-fencing-atomic-and-lock.md](./tasks/T007-rust-spec-fencing-atomic-and-lock.md) — `WAW-AUDIT-03/06` Rust `spec::*` 工作区路径围栏、原子写与工作区互斥锁
- [tasks/T008-build-dist-and-parity-regression-tests.md](./tasks/T008-build-dist-and-parity-regression-tests.md) — 重建 `dist/waw-tools.exe`、端到端并发/逃逸/模板回归测试与全量门禁
- `runs/.gitkeep` — 执行报告与主对话独立复核归档目录
