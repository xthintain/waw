# T003: Contextual Settings Hubs & Workshops (ModelPicker, Capabilities, Wallpaper, BrandMark, Keybindings & HITL)

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `T001`

## Goal

Build every contextual settings entry point (Level 1 popovers + Level 2 fullscreen workshops): upgrade `ModelPicker` & `ModelPickerDialog` with `ModelsPanel`, create `CapabilitiesPopover` & `CapabilitiesCenter` (M1 & M6), create `WallpaperAnchor` / `WallpaperPopover` / `WallpaperWorkshop` (Pillar 3.1 & M9), upgrade `BrandMark` + `BrandMenuPopover` (M9), add inline keybinding capture inside `CommandPalette` (M9), and embed `PermissionPanel` inside `HitlDialog` (M8).

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Plan reference: `/home/xthintain/gitRepo/waw/docx/desktop-holographic-overhaul/plan/PLAN.md`
- Design reference: `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy.md` (§1, §3.1, §4.1 M1/M6/M8/M9, §6)
- Relevant existing panels to reuse inside contextual hosts (do NOT modify these panels):
  - `src/components/settings/models/ModelsPanel.tsx`
  - `src/components/settings/{ToolsPanel,PermissionPanel,BuiltinSkillsPanel,PluginsPanel,PluginSection,ModulesPanel,WorkflowsPanel,TypographyPanel,GeneralPanel,SettingsRow}.tsx`
  - `src/github-discover/{GithubDiscoverPane,GithubDiscoverSettings}.tsx`
  - `src/browser/BrowserSettings.tsx`
  - `src/plugin/registry.ts` (`getSettingsSections`, `getBackgroundImages`)
  - `src/settings/keybindings.ts`, `src/settings/app-settings.ts`
  - `src/agent/tui-host-api/index.ts` (ONLY import host API from `../../agent/tui-host-api` or `../agent/tui-host-api`!)

## Owned Paths (Strict Scope)

- Allowed to modify / create:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/ModelPicker.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/ReasoningPicker.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/BrandMark.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/command/CommandPalette.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/components/HitlDialog.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/capabilities/CapabilitiesPopover.tsx` (new)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/capabilities/CapabilitiesCenter.tsx` (new)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/capabilities/capabilities.css` (new)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/wallpaper/WallpaperAnchor.tsx` (new)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/wallpaper/WallpaperPopover.tsx` (new)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/wallpaper/WallpaperWorkshop.tsx` (new)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/wallpaper/wallpaper-workshop.css` (new)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/brand/BrandMenuPopover.tsx` (new)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/command-palette.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/hitl.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/model-dialog.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/composer.css`
- Forbidden / Non-goals:
  - Do NOT modify `src/components/Settings.tsx`, `src/components/Dialogs.tsx`, `src/App.tsx`, `src/overlays.css`, or `src/styles.css`.
  - Do NOT import `tui-host-transport` or `tui-host-api/*` subfiles directly; always import from `.../agent/tui-host-api`.
  - Keep every new/modified file `< 450` lines.

## Implementation Steps

1. **`ModelPicker.tsx` & `ReasoningPicker.tsx` (`styles/composer.css`, `styles/model-dialog.css`)**:
   - In `ModelPicker.tsx`, add a sticky footer action inside `.model-picker-menu`: `<button type="button" className="model-picker-settings-btn">⚙ 打开模型与供应商设置…</button>` that closes the menu and dispatches `{ type: 'dialog', dialog: 'model' }` (with a signal or tab toggle so `ModelPickerDialog` opens directly on the `ModelsPanel` management view, or offers a two-tab header `[切换模型 | 模型与供应商]` inside `ModelPickerDialog`).
   - Upgrade `ModelPickerDialog` to host both quick model switching and full `<UiSlot id="settings.models"><ModelsPanel /></UiSlot>`, dynamically widening `.model-modal` when the `ModelsPanel` tab is active.
   - In `ReasoningPicker.tsx` line 161, change `dispatch({ type: 'dialog', dialog: 'settings', section: '模型' })` to open the contextual model hub (`dialog: 'model'`).
2. **Capabilities & Workflows Popover + Fullscreen Center (`src/overlays/capabilities/*`)**:
   - `CapabilitiesPopover.tsx`: Level 1 popover anchored above `.ask`, opened when `activePopover === 'capabilities'` (`holographic-ui-store`). Includes:
     - Quick toggle switches for installed plugins/MCP/skills/modules (`usePluginEntries`, `useHostPluginFiles`, `tuiFetchPlugins`, `tuiServerControl`).
     - Inline `⚙` button on each installed plugin row that has a matching `SettingsSectionContribution` (`getSettingsSections(plugins)`), opening `<UiSlot id="settings.plugin-section"><PluginSection contribution={...} /></UiSlot>` right inside the popover/drawer!
     - Quick workflow template launcher (`tuiFetchWorkflowTemplates`, `tuiStartWorkflowRun`).
     - Top-right `⤢` (`全屏详情`) button -> calls `openWorkshop('capabilities')`.
   - `CapabilitiesCenter.tsx`: Level 2 fullscreen center (`activeWorkshop === 'capabilities'`, `z-index: 55`), tabbed across `plugins` (`<UiSlot id="settings.plugins"><PluginsPanel /></UiSlot>`), `tools` (`<UiSlot id="settings.tools"><ToolsPanel policy={<UiSlot id="settings.permissions"><PermissionPanel /></UiSlot>} /></UiSlot>`), `skills` (`<UiSlot id="settings.builtin-skills"><BuiltinSkillsPanel /></UiSlot>`), `modules` (`<UiSlot id="settings.modules"><ModulesPanel /></UiSlot>`), `workflows` (`<UiSlot id="settings.workflows"><WorkflowsPanel /></UiSlot>`), and `discover` (`<GithubDiscoverPane location="stage" />` + `GithubDiscoverSettings`).
3. **Wallpaper Corner Anchor, Mini-Popover & Fullscreen Workshop (`src/overlays/wallpaper/*`)**:
   - `WallpaperAnchor.tsx`: Bottom-right corner button on `.chat-page`. Unfocused: pure icon only (ZERO visible text); on `:hover` or `:focus-visible`, reveals `壁纸与外观` text label smoothly. Clicking toggles `togglePopover('wallpaper')`.
   - `WallpaperPopover.tsx`: Level 1 mini-popover (`activePopover === 'wallpaper'`) with quick preset thumbnails (`images`), scrim selector (`weak | mid | strong`), appearance theme (`light | dark | system`), quick font size/zoom stepper, and top-right `⤢` (`全屏详情`) button -> `openWorkshop('wallpaper')`.
   - `WallpaperWorkshop.tsx`: Level 2 fullscreen workshop (`activeWorkshop === 'wallpaper'`) hosting full wallpaper gallery + `<UiSlot id="settings.typography"><TypographyPanel /></UiSlot>` + any wallpaper plugin settings section (`getSettingsSections(plugins)` for wallpaper) + live theme preview.
4. **Interactive `BrandMark.tsx` & `BrandMenuPopover.tsx`**:
   - Turn `BrandMark` in `.thread-head` into an accessible button (`aria-label="系统偏好与关于"`, `aria-expanded`) that calls `togglePopover('brand')`.
   - `BrandMenuPopover.tsx`: Compact popover (`activePopover === 'brand'`) hosting `<UiSlot id="settings.general"><GeneralPanel /></UiSlot>`, `BrowserSettings` (when registered), TUI host connection diagnostics (`getHostStatus`, `getTuiHostBase`, `restartTuiHost`), and `<UiSlot id="settings.about">` (version, repo, runtime).
5. **Inline Keybinding Capture in `CommandPalette.tsx` (`overlays/command-palette.css`)**:
   - Add an inline keybinding capture badge/button on each non-plugin command row inside `CommandPalette` (reusing `acceleratorFromEvent`, `isReservedAccelerator`, `withoutKeybinding`, `patchAppSettings` from `src/settings/keybindings.ts` and `src/settings/app-settings.ts`), plus a compact reset button when overridden. Keep `<UiSlot id="palette">` and add an inline `<UiSlot id="settings.keybindings">` compatibility wrapper or expandable keybinding bar inside the palette footer/header.
6. **Inline Permission Policy in `HitlDialog.tsx` (`overlays/hitl.css`)**:
   - Inside `HitlDialog.tsx` when `view.mode === 'binary_confirm'`, add an expandable **`记住此类规则 / 权限策略…`** toggle in the dialog footer area that reveals `<PermissionPanel />` inline without leaving the approval flow!

## Verification Gate

- `pnpm --dir desktop/agent-desktop test -- src/plugin/ui-slot-coverage.test.ts src/settings/keybindings.test.ts src/lib/plugin-catalog.test.ts` -> expected: `exit 0`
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
