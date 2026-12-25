# T008: Browser Geometry & React `<StrictMode>` Polish (`fix1`)

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `T007`

## Goal

Fix the 4 live browser (`1440×860`, `<StrictMode>`) geometry and state defects uncovered during Tier 1 Playwright verification: `.wp-anchor` / `.composer .send` overlap, `<StrictMode>` double-invocation of `consumeModelDialogTab()`, missing inline pickers in holographic scrim chat, and 1-character label wrapping in `BrandMenuPopover`.

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Plan reference: `/home/xthintain/gitRepo/waw/docx/desktop-holographic-overhaul/plan/PLAN.md`
- Relevant files:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/side-pane.css` (lines 14-31: `.chat-page > .chat-body`, `.chat-body > .chat-column`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/chat.css` (lines 1-65: `.chat-page`, `.thread-head`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/stage.css` (lines 136-210: `.holographic-scrim-chat`, `.chat-page[data-restore-stage='1'] .thread-head`, `.chat-restore-stage-btn`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/ModelPicker.tsx` (lines 14-27, 195-235: `requestModelDialogTab`, `consumeModelDialogTab`, `ModelPickerDialog`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/Composer.tsx` (lines 20-40, 355-375: `Composer`, `inlinePicker`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/ChatPage.tsx` (lines 100-125: `<Composer />`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/wallpaper/wallpaper-workshop.css` (lines 368-420: `.brand-menu-popover`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/holographic-overhaul.test.tsx` (lines 1-334)

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/side-pane.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/chat.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/stage.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/ModelPicker.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/Composer.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/ChatPage.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/wallpaper/wallpaper-workshop.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/holographic-overhaul.test.tsx`
- Forbidden / Non-goals:
  - Do NOT modify `src/App.tsx`, `src/main.tsx`, `src/sidebar/FocusSidebar.tsx`, or files outside `desktop/agent-desktop/`.
  - Keep `src/styles/stage.css` and `src/styles/chat.css` strictly `< 800` lines each!
  - Do NOT run `pnpm format` globally; do NOT run `git commit`, `git push`, or alter remotes.

## Implementation Steps

1. **Prevent `.wp-anchor` & `.chat-restore-stage-btn` overlap with `.composer .send` / `BrandMark` (`src/styles/side-pane.css`, `src/styles/chat.css`)**:
   - In `src/styles/side-pane.css`, center the reading column on full-page chat so `.composer .ask` does not stretch right into the bottom-right `.wp-anchor` corner:
     ```css
     .chat-page:not(.is-in-scrim) > .chat-body > .chat-column {
       width: 100%;
       max-width: 880px;
       margin-inline: auto;
     }
     ```
   - In `src/styles/chat.css`, add narrow-viewport clearance (`@media (max-width: 1020px)`) so `.wp-anchor` and `.chat-restore-stage-btn` never overlap `.composer .send` or `BrandMark` even when the window shrinks below `1020px`:
     ```css
     @media (max-width: 1020px) {
       .chat-page:not(.is-in-scrim) .composer {
         padding-right: 46px;
       }
       .chat-page[data-restore-stage='1'] .thread-head {
         padding-right: 36px;
       }
     }
     ```
2. **Fix React 18 `<StrictMode>` tab loss in `src/main/ModelPicker.tsx`**:
   - Replace the destructive `useState(() => consumeModelDialogTab())` initializer (lines 23-27, 222) with a pure non-mutating read:
     - Define `peekModelDialogTab(): ModelDialogTab` returning `pendingModelDialogTab` without resetting it.
     - In `ModelPickerDialog`, initialize `const [tab, setTab] = useState<ModelDialogTab>(() => peekModelDialogTab())`.
     - Inside `useEffect`, reset `pendingModelDialogTab = 'switch'` after mount (so subsequent direct opens of `dialog: 'model'` start on `'switch'` unless `requestModelDialogTab('manage')` was called, while `<StrictMode>`'s double invocation of the `useState` initializer reliably reads `'manage'`).
3. **Preserve `ReasoningPicker` & `ModelPicker` inside Holographic Scrim Chat (`src/main/Composer.tsx`, `src/main/ChatPage.tsx`, `src/styles/stage.css`)**:
   - In `src/main/Composer.tsx`, accept `{ showPickers?: boolean } = {}` on `Composer` and compute `const inlinePicker = state.mode === 'standard' || Boolean(showPickers)`.
   - In `src/main/ChatPage.tsx`, pass `<Composer showPickers />` (leaving `FocusSidebar.tsx` untouched so it omits `showPickers`).
   - In `src/styles/stage.css`, ensure `.chat-page.is-in-scrim .thread-head { padding-right: 40px; }` (keeping `stage.css` `< 800` lines; reuse existing rule or replace `.holographic-scrim-chat .thread-head` cleanly so `.holographic-scrim-close` `×` never crowds `BrandMark`).
4. **Prevent vertical 1-character wrapping in `BrandMenuPopover` (`src/overlays/wallpaper/wallpaper-workshop.css`)**:
   - Update `.brand-menu-popover` width from `min(460px, calc(100vw - 32px))` to `min(540px, calc(100vw - 32px))`.
   - Add scoped flex-wrap rules below `.brand-menu-popover`:
     ```css
     .brand-menu-popover .settings-row {
       flex-wrap: wrap;
       gap: 8px 14px;
     }

     .brand-menu-popover .settings-row-copy,
     .brand-menu-popover .settings-row > .settings-row-label {
       min-width: 120px;
     }
     ```
5. **Add `<StrictMode>` & Scrim Picker Regression Assertions (`src/holographic-overhaul.test.tsx`)**:
   - Add a test wrapping `<DesktopProvider><App /></DesktopProvider>` in React `<StrictMode>`, opening `ModelPicker` menu, clicking `.model-picker-settings-btn` (`⚙ 打开模型与供应商设置…`), and asserting `ModelPickerDialog` renders with the `'模型与供应商'` heading / `'manage'` tab selected (`aria-selected="true"`).
   - Add an assertion in the scrim test verifying `.reasoning-picker` and `.model-picker` remain rendered inside `.holographic-scrim-chat` when `scrimOpen` is `true` in `focus` mode.

## Verification Gate

- `wc -l desktop/agent-desktop/src/styles/stage.css desktop/agent-desktop/src/styles/chat.css` -> each `< 800` lines
- `pnpm --dir desktop/agent-desktop test` -> expected: `exit 0` (all tests pass, 0 skipped)
- `pnpm --dir desktop/agent-desktop build` -> expected: `exit 0` (`tsc --noEmit && vite build`)
- `pnpm lint` -> expected: `exit 0`
- Format touched files only: `pnpm exec prettier --write --end-of-line auto desktop/agent-desktop/src/styles/side-pane.css desktop/agent-desktop/src/styles/chat.css desktop/agent-desktop/src/styles/stage.css desktop/agent-desktop/src/main/ModelPicker.tsx desktop/agent-desktop/src/main/Composer.tsx desktop/agent-desktop/src/main/ChatPage.tsx desktop/agent-desktop/src/overlays/wallpaper/wallpaper-workshop.css desktop/agent-desktop/src/holographic-overhaul.test.tsx` and re-run `pnpm --dir desktop/agent-desktop test && pnpm --dir desktop/agent-desktop build && pnpm lint`.

## Blocker Policy

If blocked by line-count limits, boundary checks, or unrelated test failures, stop and return `STATUS: BLOCKED` with exact output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
