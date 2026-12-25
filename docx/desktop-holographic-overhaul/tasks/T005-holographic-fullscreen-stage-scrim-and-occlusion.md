# T005: Holographic Fullscreen Stage, Frozen Snapshot Scrim & 5-Step WebView Occlusion

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `T001, T002, T003, T004`

## Goal

Transform `Stage.tsx` into a 100% fullscreen holographic stage with top-center unboxed breathing `description`, post-operation frozen snapshot scrim + centered normal `ChatPage` overlay (`Alt+Space` / blank scrim click), wire all contextual triggers into `ChatPage`, `Transcript`, and `Composer`, convert `FocusSidebar` to a collapsible HUD preserving all 11 `focus.*` slots, and complete the 5-step `BrowserPane` native WebView occlusion protocol.

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Plan reference: `/home/xthintain/gitRepo/waw/docx/desktop-holographic-overhaul/plan/PLAN.md`
- Design reference: `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy.md` (§0, §2, §5)
- Relevant files:
  - `src/main/Stage.tsx`, `src/styles/stage.css`
  - `src/main/ChatPage.tsx`, `src/main/Transcript.tsx`, `src/main/Composer.tsx`
  - `src/browser/BrowserPane.tsx`, `src/styles/browser.css`
  - `src/sidebar/FocusSidebar.tsx`, `src/sidebar/focus.css`
  - Exports from T001–T004:
    - `holographic-ui-store.ts` (`openScrimChat`, `closeScrimChat`, `toggleScrimChat`, `togglePopover`, `openWorkshop`, `setStageAvailable`, `toggleFocusHud`, etc.)
    - `DesignTreeAnchor` (`src/main/DesignTreeAnchor.tsx`)
    - `WallpaperAnchor` (`src/overlays/wallpaper/WallpaperAnchor.tsx`)
    - `TasksMicroCounter` (`src/overlays/tasks/TasksPopover.tsx`)

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/Stage.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/ChatPage.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/Composer.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/Transcript.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/browser/BrowserPane.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/sidebar/FocusSidebar.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/sidebar/focus.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/stage.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/browser.css`
- Forbidden / Non-goals:
  - Do NOT modify `src/App.tsx`, `src/styles.css`, `src/overlays.css`, or `src/styles/app-shell.css` (owned by T006).
  - Do NOT render any top-center tool `description` status line on `ChatPage` (top-center unboxed breathing `description` belongs EXCLUSIVELY to `Stage`!).
  - Do NOT break any `<UiSlot>` tags in `Stage.tsx`, `ChatPage.tsx`, `Composer.tsx`, `Transcript.tsx`, `BrowserPane.tsx`, or `FocusSidebar.tsx`.

## Implementation Steps

1. **Holographic Fullscreen `Stage.tsx` & `styles/stage.css`**:
   - Track run completion on the active session while `state.mode === 'focus'`: when `sessionOwnsRun(state, session.id)` transitions from `true` to `false` (run ended), automatically call `openScrimChat(true)` to freeze the stage + open the dark scrim (`rgba(13, 18, 26, 0.89)`, `backdrop-filter: blur(10px)`) with the centered normal `<ChatPage inScrim />`!
   - Render top-center **unboxed breathing `description`** ONLY inside `Stage` (never on `ChatPage`):
     - Source: the currently running tool's `description` (from `session.slot` / newest running tool in `session.messages` / `runTrailBySession`), or settled step summary while live.
     - Visual: NO rectangular bar/pill box, NO border, NO background slab, NO leading `●` dot; base opacity `0.60`, breathing `0.60 → 0.18 → 0.60` (`1.35s ease-in-out`) when running, smooth vertical slide-fade transition (`key={description}`) as tools advance.
   - Top-right Stage controls:
     - Icon-only button (`title`/`Tip`: `切换至动作流聊天页`) calling `setStageAvailable(true)` + `setMode('standard')` to interrupt fullscreen stage into Action Stream (`ChatPage`).
     - Icon-only toggle (`Alt+Space` indicator) to open/close `scrimOpen`.
   - When `holographicUi.scrimOpen` is `true` in `mode === 'focus'`:
     - Apply `.stage-frozen` snapshot freeze styling on the underlying stage surface.
     - Render `.holographic-scrim` (`rgba(13, 18, 26, 0.89)`): clicking blank scrim calls `closeScrimChat()` (toggling `Expanded Chat <-> Fullscreen Stage Inspection`); centered `.holographic-scrim-chat` renders `<ChatPage inScrim />` with a top-right `×` close button (`closeScrimChat()`).
   - Keep `Stage` built-in surface tabs (`overview`, `diff`, `console`, `tasks`) and plugin surfaces (`BrowserPane`, `GithubDiscoverPane`) intact, plus a quick link/button to open the fullscreen `CapabilitiesCenter` `workflows` tab if desired (without changing `BuiltinSurface` or `UI_SLOT_IDS`).
2. **5-Step WebView Occlusion Protocol (`BrowserPane.tsx` & `styles/browser.css`)**:
   - Subscribe `BrowserPane.tsx` to `subscribeHolographicUi`.
   - Pass `scrimChat: state.mode === 'focus' && hui.scrimOpen`, `contextualOverlay: hui.activePopover !== null`, `fullscreenWorkshop: hui.activeWorkshop !== null` into `browserOccluded({...})`.
   - When `occluded` is `true` and `snapshot.created` is `true` (or stage is frozen), render a frozen visual backdrop placeholder inside `.browser-viewport` (`data-occluded="1"`) while `hideBrowser()` keeps the native child WebView hidden; restore with `syncBrowserBounds` + `showBrowser()` as soon as `occluded` returns `false`.
3. **`ChatPage.tsx` Anchors & Action Stream Restore Button**:
   - Accept optional `{ inScrim?: boolean }` prop.
   - Mount `<DesignTreeAnchor />` directly above `<TodoRail />` / `<TaskStrip />` / `<Composer />`.
   - Mount `<WallpaperAnchor />` in bottom-right corner of `.chat-page` (when `!inScrim`).
   - When `state.mode === 'standard'` and `!inScrim` and (`hui.stageAvailable` or `session.readySurfaces.length > 0` or `getPluginSurfaces().length > 0`), render a top-right pure-icon `[⤢]` button (`.chat-restore-stage-btn`) whose text `恢复全屏界面` is **hidden (`max-width: 0; opacity: 0`) when unfocused** and expands cleanly ONLY on `:hover` / `:focus-visible`! Clicking calls `setMode('focus')` + `closeScrimChat()`.
4. **`Transcript.tsx` Interactive Header Anchors**:
   - Make `.thread-head .who` interactive (button / clickable header with keyboard support) to call `togglePopover('workspace')` (`Ctrl/Cmd+P`).
   - Mount `<TasksMicroCounter />` inside `.thread-head-side` right beside `<ContextCard />` and `<BrandMark />`.
5. **`Composer.tsx` Capabilities & Workflows Trigger**:
   - Add an icon-only Capabilities & Workflows button inside `.ask` (right next to `.attach` or before pickers, `aria-label="能力、工具与工作流"`, `onClick={() => togglePopover('capabilities')}`). Keep all existing `<UiSlot id="chat.composer*">` slots intact.
6. **Collapsible `FocusSidebar.tsx` HUD (`sidebar/focus.css`)**:
   - Keep ALL 11 `<UiSlot id="focus.*">` tags rendered in `FocusSidebar.tsx`!
   - When `hui.focusHudOpen` is `false` (default), render `FocusSidebar` as a non-intrusive zero-width / visually-hidden compatibility container (`className="focus-chat is-collapsed"`) so the Stage occupies 100% of the viewport width while every `focus.*` plugin slot stays mounted and `ui-slot-coverage.test.ts` stays 108/108! When `hui.focusHudOpen` is `true`, slide out as a floating translucent HUD drawer without squeezing the Stage layout.

## Verification Gate

- `pnpm --dir desktop/agent-desktop test -- src/plugin/ui-slot-coverage.test.ts src/browser/browser-occlusion.test.ts` -> expected: `exit 0`
- `pnpm --dir desktop/agent-desktop build` -> expected: `exit 0`
- `pnpm lint` -> expected: `exit 0`

## Blocker Policy

If blocked by missing exports from `T001`–`T004`, boundary errors, or build failures outside owned paths, stop and return `STATUS: BLOCKED`.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
