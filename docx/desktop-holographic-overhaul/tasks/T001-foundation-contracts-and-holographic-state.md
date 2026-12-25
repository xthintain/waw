# T001: Foundation Contracts, Holographic UI Store, Occlusion & NodeTree Fullscreen Policy

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `-`

## Goal

Establish the shared state contracts (`holographic-ui-store.ts`), fullscreen-only NodeTree layout policy (`tree-store.ts`), extended WebView occlusion guard (`browser-occlusion.ts`), and holographic/contextual commands (`registry.ts`) with full unit test coverage.

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Plan reference: `/home/xthintain/gitRepo/waw/docx/desktop-holographic-overhaul/plan/PLAN.md`
- Relevant files:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/types.ts` (lines 1-419: `Mode`, `DialogKind`, `Surface`, `AppState`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/agent/tree-store.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/agent/tree-store.test.ts` (lines 250-305: `NodeTreeLayout`, `openNodeTree`, `setNodeTreeLayout`, `nodeTreeUi`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/browser/browser-occlusion.ts` (lines 1-29: `BrowserOcclusionFlags`, `browserOccluded`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/browser/browser-occlusion.test.ts` (lines 1-25)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/store/actions.ts`, `state.ts`, `reducer/ui.ts`, `reducer/runs.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/command/registry.ts` (lines 55-392) & `registry.test.ts`

## Owned Paths (Strict Scope)

- Allowed to modify (and create new files listed below):
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/types.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/agent/holographic-ui-store.ts` (new)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/agent/holographic-ui-store.test.ts` (new)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/agent/tree-store.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/agent/tree-store.test.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/browser/browser-occlusion.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/browser/browser-occlusion.test.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/store/actions.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/store/state.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/store/reducer/ui.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/store/reducer/runs.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/command/registry.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/command/registry.test.ts`
- Forbidden / Non-goals:
  - Do NOT modify any `.tsx` UI components or `.css` files in this wave.
  - Do NOT break existing reducer invariants tested by `store-dialog.test.ts`, `store-side-pane.test.ts`, or `reducer.test.ts`.
  - Do NOT run `git commit`, `git push`, or alter remotes.

## Implementation Steps

1. **Create `src/agent/holographic-ui-store.ts`**:
   - Implement a lightweight external store (`useSyncExternalStore`-compatible: `subscribeHolographicUi`, `getHolographicUiVersion`, `getHolographicUi`, `resetHolographicUi`):
     - `ContextualPopover = 'workspace' | 'capabilities' | 'wallpaper' | 'brand' | 'tasks' | null`
     - `FullscreenWorkshop = 'workspace' | 'capabilities' | 'wallpaper' | 'tasks' | 'design-tree' | null`
     - `CapabilitiesTab = 'plugins' | 'tools' | 'skills' | 'modules' | 'workflows' | 'discover'`
     - State fields: `scrimOpen: boolean`, `scrimAutoFrozen: boolean`, `stageAvailable: boolean`, `activePopover: ContextualPopover`, `activeWorkshop: FullscreenWorkshop`, `capabilitiesTab: CapabilitiesTab`, `pluginSettingsId: string | null`, `focusHudOpen: boolean`.
   - Export pure action helpers:
     - `openPopover(popover: Exclude<ContextualPopover, null>)` / `togglePopover(...)` / `closePopover()`
     - `openWorkshop(workshop: Exclude<FullscreenWorkshop, null>, opts?: { capabilitiesTab?: CapabilitiesTab })` / `closeWorkshop()` (opening a workshop closes `activePopover`)
     - `setCapabilitiesTab(tab: CapabilitiesTab)` / `openPluginSettings(pluginId: string | null)`
     - `openScrimChat(autoFrozen?: boolean)` / `closeScrimChat()` / `toggleScrimChat()`
     - `setStageAvailable(available: boolean)`
     - `toggleFocusHud()` / `setFocusHudOpen(open: boolean)`
     - `dismissTopOverlay(): boolean` (for Esc key precedence: closes `pluginSettingsId` -> `activeWorkshop` -> `activePopover` -> `scrimOpen`, returning `true` if something closed).
2. **Preserve `BuiltinSurface` in `src/types.ts`**:
   - Keep `BuiltinSurface = 'overview' | 'diff' | 'console' | 'tasks'` unchanged so `src/store/surfaces.ts` (`RANK`) and `UI_SLOT_IDS` (`stage.*`) remain 100% aligned (Workflows stage is served by `CapabilitiesCenter` `workflows` tab + `Stage` `tasks` surface).
3. **Abolish narrow `panel` mode in `src/agent/tree-store.ts`**:
   - Update `readStoredLayout()`, `openNodeTree(projectId, layout?)`, and `setNodeTreeLayout(layout)` so `nodeTreeLayout` is normalized to `'full'` (even if `'panel'` was persisted in `localStorage` or passed by legacy callers, resolve to `'full'`; keep `NodeTreeLayout = 'panel' | 'full'` type alias if referenced elsewhere so `tsc` stays clean, while runtime `nodeTreeUi().layout` is always `'full'`).
4. **Extend `src/browser/browser-occlusion.ts` & `browser-occlusion.test.ts`**:
   - Add optional flags to `BrowserOcclusionFlags`: `scrimChat?: boolean`, `contextualOverlay?: boolean`, `fullscreenWorkshop?: boolean`.
   - Update `browserOccluded(flags)` to return `true` if any of the 7 existing flags OR `flags.scrimChat || flags.contextualOverlay || flags.fullscreenWorkshop` is truthy.
   - Update `browser-occlusion.test.ts` to assert all 7 existing flags PLUS the 3 new flags.
5. **Update `src/store/{actions,state}.ts` and `src/store/reducer/{ui,runs}.ts`**:
   - Keep `dialog: 'settings'` and `side-pane` / `report-open` behavior in `reduceUi` 100% compatible with `store-dialog.test.ts` and `store-side-pane.test.ts`.
   - In `reduceUi`: when switching `mode` to `'focus'`, call `setStageAvailable(true)` or track stage availability cleanly; when switching `mode` to `'standard'`, keep `scrimOpen` false so normal Chat Page is unmasked.
   - In `reduceRuns`: when a run settles (`running: false` while `state.mode === 'focus'` and `owner === state.activeSessionId`), expose/trigger holographic auto-freeze (`openScrimChat(true)`) via an injectable callback or direct safe call in `holographic-ui-store`? Better (pure reducer rule per `AGENTS.md`): keep reducer pure — emit or handle auto-freeze inside `provider.tsx` (`T006`) or `Stage.tsx` (`T005`) observing `runsBySession` transition from running -> settled while `mode === 'focus'`! Do NOT put side effects inside pure `reduceRuns`! Document this clearly.
6. **Update `src/command/registry.ts` & `registry.test.ts`**:
   - Add commands:
     - `holographic.toggle-scrim` (`Alt+Space`, group `'视图'`, label `'切换全息蒙版聊天 / 全屏舞台'`, enabled when `host.mode === 'focus'`) -> calls `toggleScrimChat()`
     - `workspace.switcher` (`Ctrl+P`, group `'项目'`, label `'切换项目、会话与远端节点…'`) -> calls `togglePopover('workspace')`
     - `capabilities.open` (null or `'Ctrl+Shift+U'`, group `'视图'`, label `'能力、工具与工作流中心…'`) -> calls `openWorkshop('capabilities')`
     - `background.workshop` (null, group `'背景'`, label `'壁纸与排版工作坊…'`) -> calls `openWorkshop('wallpaper')`
   - Update `view.toggle-sidebar` (`Ctrl+B`): enabled in any mode, toggles `workspace` popover (`togglePopover('workspace')`) instead of old `toggleSidebar()`.
   - Update `settings.open` (`Ctrl+,`): keep `id: 'settings.open'`, `keys: 'Ctrl+,'`, routing to `openPopover('brand')` or `openWorkshop('capabilities')`? Keep `settings.open` opening `brand` popover (or `settings` fallback) without key conflicts! Ensure `registry.test.ts` (`no key conflicts`) passes!
7. **Write `src/agent/holographic-ui-store.test.ts`**:
   - Test popover toggle, workshop auto-closing popover, `dismissTopOverlay()` priority order, `scrimOpen` / `scrimAutoFrozen` lifecycle, and `resetHolographicUi()`.

## Verification Gate

- `pnpm --dir desktop/agent-desktop test -- src/agent/holographic-ui-store.test.ts src/browser/browser-occlusion.test.ts src/command/registry.test.ts src/store-dialog.test.ts src/store-side-pane.test.ts src/store/reducer.test.ts src/store-surfaces.test.ts` -> expected: `exit 0` (all passed)
- `pnpm --dir desktop/agent-desktop build` -> expected: `exit 0` (`tsc --noEmit && vite build`)

## Blocker Policy

If blocked by missing dependencies, ambiguity, or test failures outside owned paths, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
