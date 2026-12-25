# Desktop Holographic & Contextual UI Overhaul (`desktop/agent-desktop`)

- **Status**: `DONE`
- **Tier 1 (Plan & Verify)**: Main conversation model
- **Tier 2 (Doc & Task Author)**: `Gemini Hydrogen (High)`
- **Tier 3 (Atomic Executor)**: `Gemini Helium (High)`
- **Execution Mode**: `wave-subagents`
- **Created**: `2026-12-25`

## Directory Map

- [plan/SPEC.md](./plan/SPEC.md) — 目标、范围、非目标与验收场景（对齐 `docx/frontend-design-philosophy.md` Pillars 0–3 & M1–M10）
- [plan/PLAN.md](./plan/PLAN.md) — 技术设计、模块边界、契约、108/108 `UI_SLOT_IDS` 映射与 5 波次 DAG
- [tasks/INDEX.md](./tasks/INDEX.md) — 原子任务清单、波次、依赖、互不重叠 `ownedPaths` 与状态
- [tasks/T001-foundation-contracts-and-holographic-state.md](./tasks/T001-foundation-contracts-and-holographic-state.md) — Wave 1：状态契约、全息 UI Store、WebView 遮挡守卫与命令表
- [tasks/T002-prose-baseline-unboxed-tools-and-silent-chat-top.md](./tasks/T002-prose-baseline-unboxed-tools-and-silent-chat-top.md) — Wave 2：Pillar 0 正文基线、无框呼吸工具条、静默顶部与极简微点轨
- [tasks/T003-contextual-settings-hubs-and-workshops.md](./tasks/T003-contextual-settings-hubs-and-workshops.md) — Wave 2：跟随式设置体系（ModelPicker Hub、能力/工作流中心、壁纸与排版工坊、品牌菜单、行内改键与 HITL 权限规则）
- [tasks/T004-nodetree-fullscreen-netdisk-orb-workspace-and-tasks.md](./tasks/T004-nodetree-fullscreen-netdisk-orb-workspace-and-tasks.md) — Wave 2：全屏节点树与网盘同步环合一、工作区/远端中心、任务与执行树舞台
- [tasks/T005-holographic-fullscreen-stage-scrim-and-occlusion.md](./tasks/T005-holographic-fullscreen-stage-scrim-and-occlusion.md) — Wave 3：全息全屏舞台、置顶呼吸 `description`、定格快照蒙版展开聊天与 5 步 WebView 遮挡协同
- [tasks/T006-shell-integration-css-cascade-and-slash-routing.md](./tasks/T006-shell-integration-css-cascade-and-slash-routing.md) — Wave 4：`App.tsx` 零常驻边栏集成、CSS 层叠入口、斜杠/快捷键直连与 `ModeDock` 退场
- [tasks/T007-verification-and-regression-tests.md](./tasks/T007-verification-and-regression-tests.md) — Wave 5：全息重构集成/回归测试、108/108 槽位门禁、构建与 Lint 验收
- [tasks/T008-fix1-browser-geometry-and-strictmode-polish.md](./tasks/T008-fix1-browser-geometry-and-strictmode-polish.md) — Wave 6：真实浏览器几何间距与 `<StrictMode>` 模型中心页签修复
- [runs/2026-12-25T03-01-00/VERIFY.md](./runs/2026-12-25T03-01-00/VERIFY.md) — 执行报告与主对话独立复核记录（含 `:5190` 真实 Chrome 几何验收）
