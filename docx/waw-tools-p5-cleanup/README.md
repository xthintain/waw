# P5 Rust-Only 收口 & Legacy TS Tool Cleanup

- **Status**: `DONE`
- **Tier 1 (Plan & Verify)**: Main conversation model
- **Tier 2 (Doc & Task Author)**: `Gemini Hydrogen (High)`
- **Tier 3 (Atomic Executor)**: `Gemini Helium (High)`
- **Execution Mode**: `wave-subagents`
- **Created**: `2026-12-23`

## Directory Map

- [plan/SPEC.md](./plan/SPEC.md) — 目标、范围、非目标与验收场景
- [plan/PLAN.md](./plan/PLAN.md) — 技术设计、文件处置表（`DELETE` / `GUT_TO_STUB` / `PRESERVE_LIVE`）、模块边界与波次规划
- [tasks/INDEX.md](./tasks/INDEX.md) — 原子任务清单、波次、依赖与状态
- `tasks/T001-<slug>.md` .. `tasks/T008-<slug>.md` — 每个原子任务的独立执行规范
- `runs/` — 执行报告与主对话独立复核记录
