# WAW-Tools Re-Audit Full Remediation (`REAUDIT-01..33`)

- **Status**: `DONE`
- **Tier 1 (Plan & Verify)**: Main conversation model
- **Tier 2 (Doc & Task Author)**: `Gemini Hydrogen (High)`
- **Tier 3 (Atomic Executor)**: `Gemini Helium (High)`
- **Execution Mode**: `wave-subagents`
- **Created**: `2026-12-23`

## Directory Map

- [plan/SPEC.md](./plan/SPEC.md) — 目标、范围、非目标与验收场景（覆盖 `REAUDIT-01..33`）
- [plan/PLAN.md](./plan/PLAN.md) — 技术设计、跨进程锁契约、`hello`/`call` allowed-roots 契约、模块边界与波次依赖图
- [tasks/INDEX.md](./tasks/INDEX.md) — 11 个原子任务清单（5 个波次）、依赖关系、`ownedPaths` 互斥矩阵与 `REAUDIT-01..33` 映射
- `tasks/T001-*.md` .. `tasks/T011-*.md` — 每个原子任务的独立执行规范
- `runs/` — 执行报告与主对话独立复核记录目录
