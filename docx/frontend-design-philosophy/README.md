# Frontend Design Philosophy — Full Module Coverage & Holographic UI Suite

- **Status**: `DONE`
- **Tier 1 (Plan & Verify)**: Main conversation model
- **Tier 2 (Doc & Task Author)**: `Gemini Hydrogen (High)`
- **Tier 3 (Atomic Executor)**: `Gemini Helium (High)`
- **Execution Mode**: `parallel-subagents` (Wave 1: `T001`, `T002`, `T003` — 3 disjoint targets)
- **Created**: `2026-12-25`
- **Latest Run Verification**: [runs/2026-12-25T02-40-00/VERIFY.md](./runs/2026-12-25T02-40-00/VERIFY.md)

## Directory Map

- [plan/SPEC.md](./plan/SPEC.md) — 目标、范围、10 大模块族归位矩阵、设计不变量与验收门禁
- [plan/PLAN.md](./plan/PLAN.md) — 技术架构、跨端归位映射、全息 WebView 协同、`UiSlot` 兼容契约与波次编排
- [tasks/INDEX.md](./tasks/INDEX.md) — Wave 1 原子任务清单、严格 `ownedPaths` 隔离与状态追踪
- [tasks/T001-complete-module-coverage-doc.md](./tasks/T001-complete-module-coverage-doc.md) — 扩写主设计文档 `docx/frontend-design-philosophy.md`（100% 模块覆盖 + `UiSlot` + 01..06 预览）
- [tasks/T002-workflows-nodetree-netdisk-svg.md](./tasks/T002-workflows-nodetree-netdisk-svg.md) — 生成纯 SMIL 动态 SVG `05-workflows-trees-netdisk.svg`
- [tasks/T003-capabilities-hitl-tasks-svg.md](./tasks/T003-capabilities-hitl-tasks-svg.md) — 生成纯 SMIL 动态 SVG `06-capabilities-hitl-tasks.svg`
- `runs/<timestamp>/` — Tier 3 执行报告与 Tier 1 独立复核记录（执行阶段生成）
