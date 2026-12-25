# T004: Fullscreen NodeTree + Netdisk Orb, Workspace/Remote Center & Tasks/DesignTree Stages

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `T001`

## Goal

Abolish narrow `panel` mode in `NodeTreeWorkspace` (shrinking it `<700` lines), integrate `NetdiskPanel` directly inside `NodeTreeVitals` Sync Orb popover, build the Level 1/2 Workspace & Remote Agent Center (mounting all 12 `sidebar.*` `<UiSlot>` tags cleanly), and build the Tasks Micro-Counter, Tasks Popover/Console (`chat.side-pane`), and DesignTree Document Review Stage.

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Plan reference: `/home/xthintain/gitRepo/waw/docx/desktop-holographic-overhaul/plan/PLAN.md`
- Design reference: `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy.md` (§3.2, §4.2 M2/M3, §4.3 M4, §6.1)
- Relevant files:
  - `src/overlays/nodetree/NodeTreeWorkspace.tsx` (currently 859 lines — extract helpers/subcomponents into `NodeTreeDetailSection.tsx` so `NodeTreeWorkspace.tsx` stays `<650` lines!)
  - `src/overlays/nodetree/NodeTreeVitals.tsx`, `src/styles/node-tree.css`
  - `src/components/settings/NetdiskPanel.tsx` (reuse inside `VitalsSheet`)
  - `src/sidebar/{SessionList,SidebarArrange,TreeTimeline,WorkspaceActions,PluginSlot,ParallelSessionRows,ModeDock}.tsx`
  - `src/main/{SidePane,TasksPanel,ScheduledTasks,DesignTreePane}.tsx`, `src/components/BackgroundTaskPanel.tsx`

## Owned Paths (Strict Scope)

- Allowed to modify / create:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/nodetree/NodeTreeWorkspace.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/nodetree/NodeTreeDetailSection.tsx` (new, `<300` lines)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/nodetree/NodeTreeVitals.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/node-tree.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/workspace/WorkspacePopover.tsx` (new)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/workspace/WorkspaceCenter.tsx` (new)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/workspace/workspace-hub.css` (new)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/tasks/TasksPopover.tsx` (new)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/tasks/TasksCenter.tsx` (new)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/tasks/DesignTreeStage.tsx` (new)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/tasks/tasks-hub.css` (new)
- Forbidden / Non-goals:
  - Do NOT modify `src/sidebar/SessionList.tsx`, `src/sidebar/ModeDock.tsx`, `src/main/SidePane.tsx`, `src/main/DesignTreePane.tsx`, `src/App.tsx`, `src/overlays.css`, or `src/styles.css`.
  - Do NOT import `tui-host-transport` or `tui-host-api/*` subfiles directly; always use `../../agent/tui-host-api`.

## Implementation Steps

1. **Fullscreen-Only `NodeTreeWorkspace` + Refactor (`NodeTreeWorkspace.tsx`, `NodeTreeDetailSection.tsx`, `styles/node-tree.css`)**:
   - Extract detail/diff/merge helper sections from `NodeTreeWorkspace.tsx` into `NodeTreeDetailSection.tsx` so `NodeTreeWorkspace.tsx` stays well under `650` lines (zero >800-line god-file!).
   - Remove the layout toggle (`panel` vs `full`) from `NodeTreeWorkspace`: always render in `full` fullscreen workbench mode (`FULL_LANES = 6`, `data-layout="full"`), keeping the `compact?: boolean` prop signature optional/ignored for backward source compatibility if needed.
   - Clean up unused narrow `panel` layout rules in `node-tree.css` (or keep fullscreen styles crisp and responsive).
2. **Integrated Baidu Netdisk Login inside `NodeTreeVitals.tsx`**:
   - Inside `VitalsSheet` (opened by clicking the Sync Orb in `NodeTreeVitals.tsx`), add an inline expandable/tabbed **百度网盘账号与登录** block rendering `<UiSlot id="settings.netdisk"><NetdiskPanel /></UiSlot>` alongside `<NodeTreeSync ... />`!
   - When `sync.phase === 'signed-out'` or `!status?.token?.valid`, highlight the dashed hollow sync orb (`nodetree-orb-rim`) and show a direct one-click prompt inside `VitalsSheet` to configure AppKey/SecretKey & scan QR code in place.
3. **Workspace, Sessions & Remote Agent Popover + Fullscreen Center (`src/overlays/workspace/*`)**:
   - `WorkspacePopover.tsx` (Level 1, shown when `activePopover === 'workspace'`):
     - Mounts all `sidebar.*` slots (`<UiSlot id="sidebar">`, `<UiSlot id="sidebar.mark"><Mark /></UiSlot>`, `<UiSlot id="sidebar.plugin-slot"><PluginSlot /></UiSlot>`, `<UiSlot id="sidebar.actions"><WorkspaceActions /></UiSlot>`, `<SessionList />`, `<UiSlot id="sidebar.mode-dock"><ModeDock /></UiSlot>`) inside a clean floating popover card!
     - Also shows Remote Agent quick target pills (`kind === 'remote'` projects + `+ 远程主机` button opening `dialog: 'remote'`).
     - Top-right **`⤢` (`全屏详情`)** button -> `openWorkshop('workspace')`.
   - `WorkspaceCenter.tsx` (Level 2, shown when `activeWorkshop === 'workspace'`):
     - 3-column fullscreen panorama:
       - Left column: All local directories, engineering-tree projects (with snapshot counts & `+ 快照`), and Remote Agent nodes.
       - Center column: Selected project details (`writableRoots`/location, tree timeline, quick actions) or Remote Agent details (`ssh-remote.ts` host/transport/port/user/diagnostics + remote connection setup + `dialog: 'remote'`).
       - Right column: Full-text session search across all projects, active `ParallelSessionRows`, and one-click session switch (closing the workshop on pick).
4. **Tasks Micro-Counter, Tasks Popover/Console & DesignTree Stage (`src/overlays/tasks/*`)**:
   - Export `TasksMicroCounter` from `TasksPopover.tsx`:
     - Subscribes to `side-pane-store`, `task-store`, `workflow-run-store`, and `design-tree-store`.
     - **Idle = zero DOM** (returns `null` when there are 0 active background tasks, 0 live workflow runs, 0 scheduled jobs, and 0 unread reports).
     - Active = renders an unboxed micro-counter badge in `.thread-head-side` (clicking calls `togglePopover('tasks')` or `dispatch({ type: 'side-pane', open: !state.sidePaneOpen })`).
   - `TasksPopover.tsx`: Level 1 floating popover shown when `activePopover === 'tasks' || (state.mode === 'standard' && state.sidePaneOpen)` — wraps `<UiSlot id="chat.side-pane"><SidePane onClose={...} /></UiSlot>` with a top-right **`⤢` (`全屏详情`)** button -> `openWorkshop('tasks')`.
   - `TasksCenter.tsx`: Level 2 Fullscreen Tasks Console (`activeWorkshop === 'tasks'`) unifying `<TasksPanel />`, `<ScheduledTasks />`, workflow runs, reports, and detached shell tasks (`tuiFetchTaskOutput`) in a clean full-viewport layout.
   - `DesignTreeStage.tsx`: Fullscreen / dark-scrim Document Review Stage (`activeWorkshop === 'design-tree'`) wrapping `<DesignTreePane sessionId={session.id} />` with top-right `×` close button (`closeWorkshop()`).

## Verification Gate

- `wc -l desktop/agent-desktop/src/overlays/nodetree/NodeTreeWorkspace.tsx` -> strictly `< 700` lines
- `pnpm --dir desktop/agent-desktop test -- src/plugin/ui-slot-coverage.test.ts src/agent/tree-vitals.test.ts src/lib/tree-vitals-status.test.ts src/lib/node-tree-layout.test.ts` -> expected: `exit 0`
- `pnpm --dir desktop/agent-desktop build` -> expected: `exit 0`
- `pnpm lint` -> expected: `exit 0`

## Blocker Policy

If blocked by missing exports from `T001`, boundary errors, or test failures outside owned paths, stop and return `STATUS: BLOCKED`.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
