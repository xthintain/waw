# T001: Expand Master Design Doc with Full-Repo Module Coverage & UiSlot Contract

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `-`

## Goal

Expand `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy.md` into a 100% module-complete architectural specification covering all 10 frontend module families (`desktop/agent-desktop/src/` & `web/src/`), the Holographic HITL/`ui::present` WebView coordination protocol, the `UiSlot` & CSS token 100% openness migration table, and embedded previews for `01`..`06` SVGs.

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Plan reference: `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy/plan/PLAN.md`
- Spec reference: `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy/plan/SPEC.md`
- Relevant files:
  - `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy.md` (lines 1-106: existing Sections `0`–`三` and `01`–`04` SVG links — preserve existing structure & content)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugin/ui-slots.ts` (lines 1-152: `UI_SLOT_IDS` contract)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/browser/browser-occlusion.ts` (lines 1-29: `BrowserOcclusionFlags` and `browserOccluded`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/base.css` (lines 1-100: public CSS tokens `--app-*`, `--accent`, `--ink*`, `--surface*`, `--think-*`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/components/Settings.tsx` (lines 1-217: all legacy Settings sections)

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy.md`
- Forbidden / Non-goals:
  - Do NOT create or modify any `.svg` files (`01`..`06` belong outside `T001`).
  - Do NOT modify any files under `desktop/`, `web/`, `tui/`, `services/`, `packages/`, `native/`, or `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy/{README.md,plan/*,tasks/*}`.
  - Do NOT run `git commit`, `git push`, or alter remotes.

## Implementation Steps

1. Read `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy.md` in full (`106` lines) to preserve all existing sections (`0`, `一`, `二`, `三`) and `01`–`04` SVG links verbatim (updating only the top SVG index list to add `05` and `06`).
2. Add the two new SVG entries to the top `动态预览图` list right after `03-ambient-plugins-workspace.svg`:
   - `./frontend-design-philosophy/05-workflows-trees-netdisk.svg` — 工作流 LiteGraph 全息舞台、工程树/节点树工作台 + 百度网盘同步环就地登录、执行树待确认与打回流转
   - `./frontend-design-philosophy/06-capabilities-hitl-tasks.svg` — 会话内嵌 Plan/Goal 单行轨 + 任务/并行微锚点、能力/插件/Skill(`SKILL.md`)/工具 `usage`/GitHub 生态中心、全息态 HITL/`ui::present` 定格快照蒙版与就地权限策略
3. Expand Section `一` / add **Section `四`：全仓库前端模块 100% 归位矩阵（Desktop × Web 对齐）** covering all 10 module families from `plan/SPEC.md` & `plan/PLAN.md` with exact source file paths, legacy anchor, new contextual/fullscreen home, and interaction path:
   - **M1 工作流**: `WorkflowsPanel.tsx`, `WorkflowRunCard.tsx`, `WorkflowsPage.tsx`, `WorkflowCanvasEditor.tsx`, `LiteGraphHost.tsx`, `WorkflowTemplatesPanel.tsx`, `WorkflowRunsHistoryPanel.tsx`, `WorkflowRunRail.tsx`, `WorkflowResultCard.tsx`.
   - **M2 工程树 / 节点树工作台 + 百度网盘合一**: `NodeTreeWorkspace.tsx` (abolishing `layout === 'panel'`), `NodeTreeVitals.tsx`, `NodeTreeCanvas.tsx`, `NodeTreeDiffView.tsx`, `NodeTreeMergeSheet.tsx`, `NodeTreeSync.tsx`, `TreeTimeline.tsx`, `NetdiskPanel.tsx`, `NetdiskProblemBlock.tsx`, `TreeProjectDialog.tsx`, `SnapshotDialog.tsx`, `RestoreDialog.tsx`, and web `web/src/components/engineering-tree/{EngineeringTreePage,TreeConversationPage,CommitGraph,RecentCommitRail,TreeRightPanel,TreeComposer,TreeConversationChat,TreeLogPanel,TreeSearchBar,TreeChatMoreSheet}.tsx`. Embed preview `![工作流与工程树、网盘、执行树动态预览](./frontend-design-philosophy/05-workflows-trees-netdisk.svg)`.
   - **M3 执行树**: `DesignTreePane.tsx` + `design-tree-{doc,execution,rows,source,text,verification}.ts`.
   - **M4 任务、汇报、定时任务与后台任务**: `SidePane.tsx`, `SidePaneRail.tsx`, `TasksPanel.tsx`, `ScheduledTasks.tsx`, `TaskStrip.tsx`, `TaskNoticeCard.tsx`, `BackgroundTaskPanel.tsx`, `web/src/components/chat/SchedulesPanel.tsx`.
   - **M5 并行子会话**: `ParallelRail.tsx`, `ParallelCard.tsx`, `ParallelPanel.tsx`, `ParallelSessionRows.tsx`.
   - **M6 工具与权限、内置指导 `usage`、内置 Skill `SKILL.md` 编辑器、插件市场、内核模块与 GitHub 生态发现**: `ToolsPanel.tsx`, `PermissionPanel.tsx`, `BuiltinSkillsPanel.tsx`, `PluginsPanel.tsx`, `PluginSection.tsx`, `ModulesPanel.tsx`, `SkillMarketPanel.tsx`, `github-discover/{GithubDiscoverPane,GithubDiscoverSettings,DiscoverDetailDrawer}.tsx`, web `PluginsPage.tsx` & `PluginManager.tsx`. Embed preview `![能力插件、全息 HITL 与任务并行动态预览](./frontend-design-philosophy/06-capabilities-hitl-tasks.svg)`.
   - **M7 会话内嵌计划与目标轨**: `TodoRail.tsx`, `GoalStatusBar.tsx`, `SpecIndex.tsx`, web `PlanPanel.tsx` & `GoalStatusBar.tsx`.
   - **M8 人机协同审批与主栏画廊**: `HitlDialog.tsx`, `PresentGallery.tsx`, `RequestDialog.tsx`, `FolderBrowser.tsx`, `BrowserPane.tsx`, `browser-occlusion.ts`, web `GlobalHitlModal.tsx`, `PresentPanel.tsx`, `ShellApprovalModal.tsx`, `PlanApprovalModal.tsx`, `WorkspaceSwitchModal.tsx`.
   - **M9 字体排版、通用系统偏好、图形兼容守卫、宿主状态、命令栏与 Web 登录/会话**: `TypographyPanel.tsx`, `GeneralPanel.tsx`, `GraphicsRow.tsx`, `KeybindingsPanel.tsx`, `ThemeSelect.tsx`, `HostStatusBar.tsx`, `NoticeBar.tsx`, `TitleBar.tsx`, `CommandPalette.tsx`, web `LoginPage.tsx`, `SessionsPage.tsx`, `SettingsPage.tsx`.
4. Add **Section `五`：全息态人机协同（HITL & `ui::present`）与原生 WebView 遮挡协同规范**:
   - Document normal-chat vs. fullscreen holographic stage behavior;
   - Document the 5-step `Frozen Snapshot + browser_hide + Scrim + HitlDialog(inline PermissionPanel rule saving)/PresentGallery + browser_show` sequence grounded in `browser-occlusion.ts` (`BrowserOcclusionFlags`, `browserOccluded`). Include a clean `mermaid` `sequenceDiagram` (quoting labels containing special characters if needed, no HTML tags).
5. Add **Section `六`：100% 插件开放度（`UiSlot` 兼容映射与 CSS 令牌契约）**:
   - Map every `UI_SLOT_IDS` group (`app*`, `titlebar*`, `sidebar*`, `focus.*`, `chat*`, `transcript.*`, `response*`, `tool.*`, `thinking.*`, `stage*`, `dialogs`/`dialog.*`, `background-tasks`, `settings*`, `palette`, `plugin.overlays`) to its new holographic/contextual location;
   - Document `ui-slot-coverage.test.ts` invariant and `base.css` public tokens (`--app-font-*`, `--app-zoom`, `--accent`, `--ok`, `--warn`, `--danger`, `--ink*`, `--surface*`, `--border`, `--window-edge`, `--think-*`) + `styles.css` import order & `css-registry.ts` override rules.
6. Format ONLY `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy.md` with `npx prettier --write --end-of-line auto docx/frontend-design-philosophy.md`.

## Verification Gate

- `npx prettier --check docx/frontend-design-philosophy.md` -> expected: exit `0`.
- `python3 -c "text=open('docx/frontend-design-philosophy.md').read(); req=['WorkflowsPanel.tsx','NodeTreeWorkspace.tsx','NetdiskPanel.tsx','DesignTreePane.tsx','SidePane.tsx','ParallelRail.tsx','ToolsPanel.tsx','PermissionPanel.tsx','BuiltinSkillsPanel.tsx','PluginsPanel.tsx','PluginSection.tsx','ModulesPanel.tsx','GithubDiscoverPane.tsx','TodoRail.tsx','GoalStatusBar.tsx','HitlDialog.tsx','PresentGallery.tsx','browser-occlusion.ts','TypographyPanel.tsx','GraphicsRow.tsx','HostStatusBar.tsx','CommandPalette.tsx','LoginPage.tsx','SessionsPage.tsx','UI_SLOT_IDS','05-workflows-trees-netdisk.svg','06-capabilities-hitl-tasks.svg']; missing=[r for r in req if r not in text]; assert not missing, f'Missing: {missing}'; print('DOC_COMPLETENESS_OK')"` -> expected: exit `0`, prints `DOC_COMPLETENESS_OK`.
- `pnpm lint` -> expected: exit `0`.

## Blocker Policy

If blocked by missing files, permission errors, or ambiguity in `plan/PLAN.md`, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: `["/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy.md"]`
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
