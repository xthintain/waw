# `waw-tools` Commit `98cda141` Read-Only Re-Audit

- **Status**: `DONE`
- **Tier 1 (Plan & Verify)**: Main conversation model
- **Tier 2 (Doc & Task Author)**: `Gemini Hydrogen (High)`
- **Tier 3 (Atomic Executor)**: `Gemini Helium (High)` (`TypeName: research`, `Mode: READ-ONLY`)
- **Execution Mode**: `wave-subagents`
- **Created**: `2026-12-23`

## Directory Map

- [plan/SPEC.md](./plan/SPEC.md) — 目标、范围、非目标与验收场景（严格只读复审）
- [plan/PLAN.md](./plan/PLAN.md) — 审计对象边界、四维并行审计契约、对抗复核设计、风险缓解与波次图
- [tasks/INDEX.md](./tasks/INDEX.md) — 原子审计任务清单、波次、依赖与状态
- `tasks/T001..T005-*.md` — 每个审计视角与对抗复核任务的独立执行规范
- `runs/<timestamp>/` — Tier 1 归档的各任务只读报告（`T001-report.md`..`T005-report.md`）与主对话复核记录（`VERIFY.md`）
