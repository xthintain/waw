# T006: `App.tsx` Zero-Sidebar Shell, CSS Cascade, Slash Routing & ModeDock Retirement

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `T005`

## Goal

Wire the top-level shell in `App.tsx` to eliminate the permanent left sidebar, permanent right `SidePaneRail`, narrow `panel` NodeTree, and global `⚙ 设置` `ModeDock` button; mount all Level 1/2 contextual popovers and workshops; update `styles.css` & `overlays.css` import cascade; route slash commands & Esc precedence cleanly while preserving 108/108 `UI_SLOT_IDS`.

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Plan reference: `/home/xthintain/gitRepo/waw/docx/desktop-holographic-overhaul/plan/PLAN.md`
- Relevant files:
  - `src/App.tsx`, `src/styles/app-shell.css`
  - `src/sidebar/ModeDock.tsx`
  - `src/styles.css`, `src/overlays.css`
  - `src/store/provider.tsx`, `src/store/api-slash.ts`, `src/store/api-send.ts`
  - `src/slash/tui-commands.ts`

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/App.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/sidebar/ModeDock.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/app-shell.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/store/provider.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/store/api-slash.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/store/api-send.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/slash/tui-commands.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/command/keys.ts`
- Forbidden / Non-goals:
  - Do NOT break `store-dialog.test.ts`, `store-side-pane.test.ts`, or `slash/tui-commands.test.ts`.
  - Keep `base.css` first and `ui-primitives.css` last in `src/styles.css`!
  - Keep `Settings.tsx` reachable ONLY as a fallback if `state.dialog === 'settings'` is dispatched programmatically by external plugins/tests (`store-dialog.test.ts`).

## Implementation Steps

1. **Retire Permanent Sidebars & Mount Contextual Hosts in `App.tsx`**:
   - In `mode === 'standard'`: render ONLY `<ChatPage />` inside `.standard` (ZERO `<StandardSidebar />`, ZERO `<ColumnResizer />`, ZERO `.sidebar-expand`, ZERO `<SidePaneRail />`, ZERO `panel` `<NodeTreeWorkspace compact />`).
   - In `mode === 'focus'`: render `<Stage />` at 100% viewport width inside `.focus-body` alongside `<FocusSidebar />` (collapsed HUD compatibility container from T005).
   - Mount contextual Level 1 & Level 2 hosts inside `.desk`:
     - `<WorkspacePopover />`, `<WorkspaceCenter />`
     - `<CapabilitiesPopover />`, `<CapabilitiesCenter />`
     - `<WallpaperPopover />`, `<WallpaperWorkshop />`
     - `<BrandMenuPopover />`
     - `<TasksPopover />`, `<TasksCenter />`
     - `<DesignTreeStage />`
   - Keep `<NodeTreeWorkspace compact={false} />` when `treeUi.projectId && treeProject`, `<Dialogs />`, `<ParallelPanel />`, `<BackgroundTaskPanel />`, `<PluginOverlays />`, and `<CommandPalette />`.
   - Update `waw-open-pane` listener in `App.tsx`: in `standard` mode, open `TasksPopover` (`dispatch({ type: 'side-pane', open: true })` + `openPopover('tasks')` + `requestPaneTab(...)`).
2. **Update `src/styles/app-shell.css`**:
   - `.standard` is single full-width column (`grid-template-columns: minmax(0, 1fr)`), no `padding-left: 26px` collapsed strip, no permanent `.side-pane` or `[data-nodetree='panel']` grid column splits.
   - `.focus-body` gives `Stage` full `minmax(0, 1fr)` width (collapsed `.focus-chat.is-collapsed` takes `0px` grid/layout space).
3. **Retire Global `⚙ 设置` from `ModeDock.tsx`**:
   - Remove the permanent `<button className="dock-settings">⚙ 设置</button>` from `ModeDock.tsx`!
   - Keep the compact mode switcher (`standard` / `focus`) and contextual dock actions (NodeTree button, Tasks button opening `TasksPopover`, plugin pane buttons) for when `ModeDock` is rendered inside `WorkspacePopover` or `FocusSidebar`.
4. **Update `src/styles.css` & `src/overlays.css` `@import` Cascade**:
   - In `src/overlays.css`: import `./overlays/capabilities/capabilities.css`, `./overlays/wallpaper/wallpaper-workshop.css`, `./overlays/workspace/workspace-hub.css`, `./overlays/tasks/tasks-hub.css` in clean order after `settings-*.css` and before/alongside `parallel.css` / `background-tasks.css`.
   - Verify `src/styles.css` keeps `./styles/base.css` first and `./styles/ui-primitives.css` last.
5. **Contextual Slash Routing & Esc Precedence (`tui-commands.ts`, `api-slash.ts`, `api-send.ts`, `provider.tsx`)**:
   - In `api-slash.ts` & `api-send.ts`: when `open_settings` (from `/tools`, `/skills`, `/plugins`, `/modules`, `/workflow`, `/config`) or `open_panel` fires:
     - `'工具与权限'` -> `openWorkshop('capabilities', { capabilitiesTab: 'tools' })`
     - `'内置 Skill'` -> `openWorkshop('capabilities', { capabilitiesTab: 'skills' })`
     - `'插件'` -> `openWorkshop('capabilities', { capabilitiesTab: 'plugins' })`
     - `'模块'` -> `openWorkshop('capabilities', { capabilitiesTab: 'modules' })`
     - `'工作流'` -> `openWorkshop('capabilities', { capabilitiesTab: 'workflows' })`
     - `'通用'` (`/config`) -> `openPopover('brand')`
     - Ensure `dispatchTuiSlash(...)` unit tests (`tui-commands.test.ts`) continue to pass without breaking return shapes!
   - In `provider.tsx`:
     - Update `onKeyDown` `Escape` chain: call `dismissTopOverlay()` before `state.palette` / `state.dialog` / `side-pane`!
     - Update `waw-desktop-dialog` `'tasks'` handler and `tray:settings` handler (`tray:settings` opens `openPopover('brand')` instead of legacy `Settings`).
   - In `src/command/keys.ts`: add `Space: [' ', 'Spacebar']` to `KEY_NAME_MATCH` (and `if (key === 'Space') return 'Space'` in `keyChips`) so `Alt+Space` (`holographic.toggle-scrim`) matches real `KeyboardEvent` (`event.key === ' '`) in `provider.tsx`!
   - Verify `ui-slot-coverage.test.ts` passes 108/108!

## Verification Gate

- `pnpm --dir desktop/agent-desktop test -- src/plugin/ui-slot-coverage.test.ts src/slash/tui-commands.test.ts src/store-dialog.test.ts src/store-side-pane.test.ts` -> expected: `exit 0` (`108/108` slots)
- `pnpm --dir desktop/agent-desktop build` -> expected: `exit 0`
- `pnpm lint` -> expected: `exit 0`

## Blocker Policy

If blocked by missing slot coverage, CSS cascade errors, or boundary violations, stop and return `STATUS: BLOCKED`.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
