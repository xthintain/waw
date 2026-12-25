# Specification: Frontend Design Philosophy Gap Audit & Module Completion

## 1. Goal

Complete a 100% module coverage gap-audit and architectural expansion of WAW's **Borderless Holographic & Contextual UI** design philosophy (`docx/frontend-design-philosophy.md`), ensuring every existing frontend module across `desktop/agent-desktop/src/` and `web/src/` has an explicit zero-clutter home, interaction flow, `UiSlot` / CSS token compatibility contract, and pure-SMIL animated SVG visual previews (`05-workflows-trees-netdisk.svg` and `06-capabilities-hitl-tasks.svg`).

## 2. Scope

### In Scope

1. **100% Full-Repo Module Coverage Matrix** across all 10 module families:
   - **M1 工作流（Workflows）**: `desktop/agent-desktop/src/components/settings/WorkflowsPanel.tsx`, `desktop/agent-desktop/src/main/WorkflowRunCard.tsx`, `web/src/pages/WorkflowsPage.tsx`, `web/src/components/workflows/canvas/{WorkflowCanvasEditor,LiteGraphHost}.tsx`, `web/src/components/workflows/{WorkflowTemplatesPanel,WorkflowRunsHistoryPanel}.tsx`, `web/src/components/chat/workflow-run-rail/WorkflowRunRail.tsx`, `web/src/components/chat/WorkflowResultCard.tsx`.
   - **M2 工程树 / 节点树工作台 + 百度网盘账号合一（Engineering NodeTree & Baidu Netdisk）**: `desktop/agent-desktop/src/overlays/nodetree/{NodeTreeWorkspace,NodeTreeVitals,NodeTreeCanvas,NodeTreeDiffView,NodeTreeMergeSheet,NodeTreeSync,NodeTreeDetail,NodeTreeCompareBar,NodeTreeSubbar,NodeTreeChanges}.tsx`, `desktop/agent-desktop/src/sidebar/{TreeTimeline,TreeProjectMark}.tsx`, `desktop/agent-desktop/src/components/settings/NetdiskPanel.tsx`, `desktop/agent-desktop/src/components/netdisk/NetdiskProblemBlock.tsx`, `desktop/agent-desktop/src/components/{TreeProjectDialog,SnapshotDialog,RestoreDialog}.tsx`, `web/src/components/engineering-tree/{EngineeringTreePage,TreeConversationPage,CommitGraph,RecentCommitRail,TreeRightPanel,TreeComposer,TreeConversationChat,TreeLogPanel,TreeSearchBar,TreeChatMoreSheet}.tsx`.
   - **M3 执行树（Design Tree）**: `desktop/agent-desktop/src/main/DesignTreePane.tsx` 与 `desktop/agent-desktop/src/lib/design-tree-{doc,execution,rows,source,text,verification}.ts`.
   - **M4 任务、汇报、定时任务与后台任务（Tasks, Reports, Schedules & Background Tasks）**: `desktop/agent-desktop/src/main/{SidePane,SidePaneRail,TasksPanel,ScheduledTasks,TaskStrip,TaskNoticeCard}.tsx`, `desktop/agent-desktop/src/components/BackgroundTaskPanel.tsx`, `web/src/components/chat/SchedulesPanel.tsx`.
   - **M5 并行子会话（Parallel Sessions）**: `desktop/agent-desktop/src/main/{ParallelRail,ParallelCard}.tsx`, `desktop/agent-desktop/src/overlays/ParallelPanel.tsx`, `desktop/agent-desktop/src/sidebar/ParallelSessionRows.tsx`.
   - **M6 工具与权限、内置指导 `usage`、内置 Skill `SKILL.md` 编辑器、插件市场、内核模块与 GitHub 生态发现**: `desktop/agent-desktop/src/components/settings/{ToolsPanel,PermissionPanel,BuiltinSkillsPanel,PluginsPanel,PluginSection,ModulesPanel,SkillMarketPanel}.tsx`, `desktop/agent-desktop/src/github-discover/{GithubDiscoverPane,GithubDiscoverSettings,DiscoverDetailDrawer,register}.tsx`, `web/src/pages/PluginsPage.tsx`, `web/src/components/{PluginManager,plugins/{PluginManager,PluginDialog,ConfigDialog,InstallDialog,McpConfigForm,PluginConfigForm,SkillConfigForm,ToolList}}.tsx`.
   - **M7 会话内嵌计划与目标轨（Plan / Goal / Spec）**: `desktop/agent-desktop/src/main/{TodoRail,GoalStatusBar,SpecIndex}.tsx`, `web/src/components/chat/{PlanPanel,GoalStatusBar,PlanApprovalModal,PlanSendConfirmModal}.tsx`.
   - **M8 人机协同审批与主栏画廊展示（HITL & `ui::present`）**: `desktop/agent-desktop/src/components/{HitlDialog,PresentGallery,RequestDialog,FolderBrowser}.tsx`, `desktop/agent-desktop/src/browser/{BrowserPane,browser-occlusion}.ts`, `web/src/components/GlobalHitlModal.tsx`, `web/src/components/chat/{PresentPanel,PresentImageGrid,PresentSandbox,ShellApprovalModal,WorkspaceSwitchModal,PlanApprovalModal}.tsx`.
   - **M9 字体排版、通用系统偏好、图形兼容守卫、宿主状态与命令栏兜底**: `desktop/agent-desktop/src/components/settings/{TypographyPanel,GeneralPanel,GraphicsRow,KeybindingsPanel,ThemeSelect}.tsx`, `desktop/agent-desktop/src/agent/HostStatusBar.tsx`, `desktop/agent-desktop/src/components/NoticeBar.tsx`, `desktop/agent-desktop/src/shell/TitleBar.tsx`, `desktop/agent-desktop/src/command/CommandPalette.tsx`, `web/src/pages/{LoginPage,SessionsPage,SettingsPage}.tsx`.
   - **M10 100% 插件开放度（`UiSlot` 与 CSS 顺序契约保留）**: `desktop/agent-desktop/src/plugin/{ui-slots.ts,ui-slot-coverage.test.ts,UiSlot.tsx,css-registry.ts,registry.ts}`, `desktop/agent-desktop/src/{styles.css,styles/base.css}`, `web/src/styles/{base.css,tokens.css}`.
2. **Design Invariants Enforcement** across `docx/frontend-design-philosophy.md` and `05`/`06` SVGs:
   - Reuse existing WAW chat prose & `.ask` composer styling (`#1c212b` ink, `#2c5f97` accent, `.user` `#f2f6fb` asymmetric bubble `14px 14px 3px 14px`, `.response-body` with left `3px` blue gradient rail `#3a7bc8 -> #2c5f97 -> #1e4a78` + `2px 12px 12px 2px` card, `.quick-replies`, `.ask` composer), only removing/weakening the rectangular box & leading dots (`●`) on `.tool-batch` / `.tool-card`.
   - **No top-center status text in normal Chat Page state**; top-center borderless, dotless `60%` base-opacity (`0.60 -> 0.18 -> 0.60` breathing while running) tool `description` appears **only** on Fullscreen Stages when chat is tucked away.
   - Edge helper buttons (restore fullscreen, corner wallpaper, right-edge parallel rail micro-dots) show **icon-only without text when unfocused**, revealing labels only on focus/hover.
   - Mini popovers include a top-right **`全屏详情`** button (`⤢`) to expand directly into fullscreen detail centers.
   - Pure native SVG SMIL (`<animate>`, `<animateTransform>`) with **zero `<style>` tags**, explicit `opacity="0"` on non-initial phases, explicit non-`(0,0)` initial cursor coordinates, `<tspan>` for inline code, and `viewBox="0 0 1440 860"`.

### Explicit Non-Goals

- Do NOT modify any production source code, tests, or config files under `web/`, `desktop/`, `tui/`, `services/`, `packages/`, or `native/`.
- Do NOT overwrite existing root `docx/{SPEC.md,PLAN.md,TASKS.md,AUDIT.md,dispatch.json}` or existing `docx/frontend-design-philosophy/01..04-*.svg`.
- Do NOT execute `git commit`, `git push`, or alter git remotes inside atomic Tier 3 tasks (Tier 1 / caller handles archive & git lifecycle if needed).

## 3. Acceptance Scenarios & Convergence Gates

1. **Scenario 1 — Complete Design Spec (`T001`)**:
   - Given the current `docx/frontend-design-philosophy.md` (covering `01`..`04` SVGs and Sections `0`–`三`), when `T001` completes, then `docx/frontend-design-philosophy.md` preserves existing baseline content while adding Sections `四`–`七` (covering M1–M10 full module coverage matrix, Holographic HITL/`ui::present` & `browser_hide`/`browser_show` occlusion state machine, `UiSlot` 100% openness migration map & `base.css` public token contract, and embedded previews/links for `01`..`06` SVGs).
   - Verified by: `npx prettier --check docx/frontend-design-philosophy.md && pnpm lint` plus section/module/link verification script -> expected: exit `0`, all 10 module families & all 6 SVGs verified present.

2. **Scenario 2 — Workflows + NodeTree + Baidu Netdisk + Design Tree SVG (`T002`)**:
   - Given the SVG hard gate and SMIL conventions of `03`/`04` SVGs, when `T002` creates `docx/frontend-design-philosophy/05-workflows-trees-netdisk.svg`, then it renders a 4-phase seamless SMIL loop (`viewBox="0 0 1440 860"`) demonstrating:
     - (a) `/workflow` quick-pick mini-popover -> `全屏详情` -> 100% fullscreen LiteGraph workflow holographic stage (with top-center borderless `60%` breathing tool `description` and unboxed progress line above `.ask` on chat return);
     - (b) Project Switcher engineering-tree row (`+ 快照` / recent snapshot) -> 100% fullscreen NodeTree workbench (DAG branch graph, file diff/merge preview) with top-right Baidu Netdisk Sync Ring (`NodeTreeVitals`) inline dashed-ring QR/credential popover (`NetdiskPanel` merged in-place);
     - (c) Design Tree (`DesignTreePane`) unboxed single-line confirmation anchor above `.ask` (breathing `60% -> 18% -> 60%` on `awaiting_confirmation`) -> fullscreen Document review/reject/parallel-run stage.
   - Verified by: XML well-formedness check (`ET.parse`), `0 <style>` tag assertion, `viewBox="0 0 1440 860"`, explicit `opacity="0"` on non-initial phases, non-`(0,0)` cursor coordinates -> expected: exit `0`, all assertions pass.

3. **Scenario 3 — Capabilities + HITL/Present + Tasks/Plan/Parallel SVG (`T003`)**:
   - Given the SVG hard gate and SMIL conventions of `01`..`04` SVGs, when `T003` creates `docx/frontend-design-philosophy/06-capabilities-hitl-tasks.svg`, then it renders a 4-phase seamless SMIL loop (`viewBox="0 0 1440 860"`) demonstrating:
     - (a) Chat page with unboxed single-line Plan/Goal/Spec rail above `.ask` (`TodoRail`/`GoalStatusBar`/`SpecIndex`), top-right `.thread-head` Tasks/Schedules/Reports micro-counter badge -> floating tasks/schedules/reports popover, and right-edge unfocused icon-only Parallel Sessions micro-dot rail (`ParallelRail`);
     - (b) Capability entry (`/tools`/`/skills`/`/plugins`/`/modules`) -> mini-popover with quick toggles & per-plugin inline `⚙` (`PluginSection`) -> `全屏详情` -> Fullscreen Capabilities, Builtin `SKILL.md` Editor, Tool `usage` Guidance & GitHub Ecosystem Discovery Center;
     - (c) Fullscreen Browser/Document holographic stage interrupted by `HitlDialog` / `ui::present` (`PresentGallery`): auto-freeze underlying snapshot + `browser_hide` + dark scrim overlay + centered approval card with inline `记住此类规则 / 权限策略…` (`PermissionPanel`) or `ui::present` gallery, followed by seamless `browser_show` recovery.
   - Verified by: XML well-formedness check (`ET.parse`), `0 <style>` tag assertion, `viewBox="0 0 1440 860"`, explicit `opacity="0"` on non-initial phases, non-`(0,0)` cursor coordinates -> expected: exit `0`, all assertions pass.
