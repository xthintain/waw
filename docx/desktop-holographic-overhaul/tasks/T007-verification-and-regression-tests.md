# T007: Verification, Regression Test Suite & Formatting Gate

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `T006`

## Goal

Author comprehensive component/integration regression tests covering the holographic & contextual UI overhaul, verify 108/108 `UI_SLOT_IDS` coverage, run the full `desktop/agent-desktop` test suite, TypeScript/Vite production build, and root `pnpm lint` boundary checks, and format only touched files.

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Plan reference: `/home/xthintain/gitRepo/waw/docx/desktop-holographic-overhaul/plan/PLAN.md`
- Spec reference: `/home/xthintain/gitRepo/waw/docx/desktop-holographic-overhaul/plan/SPEC.md`
- Relevant files:
  - `desktop/agent-desktop/src/plugin/ui-slot-coverage.test.ts`
  - `desktop/agent-desktop/src/browser/browser-occlusion.test.ts`
  - `desktop/agent-desktop/src/main/MarkdownBody.test.tsx` (reference for React Testing Library + jsdom test environment in `desktop/agent-desktop`)

## Owned Paths (Strict Scope)

- Allowed to create:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/holographic-overhaul.test.tsx`
- Allowed to run formatting ONLY on files changed across `T001`–`T007`:
  - `npx prettier --write --end-of-line auto <touched-files>`
- Forbidden / Non-goals:
  - Do NOT run global `pnpm format` or `prettier --write .`.
  - Do NOT modify files outside `desktop/agent-desktop/`.
  - Do NOT run `git commit`, `git push`, or alter remotes.

## Implementation Steps

1. **Create `desktop/agent-desktop/src/holographic-overhaul.test.tsx`** (with `// @vitest-environment jsdom` if needed — check `MarkdownBody.test.tsx` first to match the repo's exact jsdom setup!):
   - Verify **Zero Permanent Sidebars**: render `<App />` inside `<DesktopProvider>` in `standard` mode and assert `.nav` (permanent left sidebar) and `.side-pane` (permanent right rail) are NOT in the DOM.
   - Verify **Pillar 0 Silent Chat Top & Unboxed Breathing Tool Bars**: render `<ChatPage />` during a running tool turn and assert `.run-status` does NOT render a top status line, while `.tool-batch.is-run` and `.tool-card` render unboxed without `●` dots.
   - Verify **Contextual Anchors**:
     - `ModelPicker` menu contains `打开模型与供应商设置…`.
     - Clicking `.thread-head .who` opens `WorkspacePopover`; clicking `⤢` expands `WorkspaceCenter`.
     - `WallpaperAnchor` has no visible text outside hover/focus (`sr-only` / CSS reveal) and opens `WallpaperPopover` -> `WallpaperWorkshop`.
     - Capabilities button in `.ask` opens `CapabilitiesPopover` -> `CapabilitiesCenter`.
     - `BrandMark` opens `BrandMenuPopover`.
     - `ModeDock` contains NO global `设置` button (`dock-settings`).
   - Verify **Holographic Stage & Scrim Cycle**: switch to `focus` mode, verify `Stage` renders full-width with collapsed `FocusSidebar` (`is-collapsed`), verify `toggleScrimChat()` mounts `.holographic-scrim` with centered `<ChatPage />`, and clicking blank scrim / `×` closes scrim back to fullscreen stage.
   - Verify **NodeTree Fullscreen-Only & Netdisk Orb**: `openNodeTree('demo', 'panel')` resolves `nodeTreeUi().layout === 'full'`, and opening `NodeTreeVitals` Sync Orb sheet mounts `NetdiskPanel`.
2. **Run Full Verification Suite (in exact order)**:
   - `pnpm --dir desktop/agent-desktop test` -> must exit `0` with 100% pass (0 skipped, including `ui-slot-coverage.test.ts` 108/108).
   - `pnpm --dir desktop/agent-desktop build` -> must exit `0` (`tsc --noEmit && vite build`).
   - `pnpm lint` (from repo root `/home/xthintain/gitRepo/waw`) -> must exit `0` (`eslint . && node scripts/check-boundaries.mjs`).
3. **Format Touched Files Only**:
   - Collect the exact list of files modified/created in `T001`–`T007` via `git status --short desktop/agent-desktop/` and run `pnpm exec prettier --write --end-of-line auto <touched-files>`.
   - Re-run `pnpm --dir desktop/agent-desktop test && pnpm --dir desktop/agent-desktop build && pnpm lint` after formatting so final checks run after the final edit!

## Verification Gate

- `pnpm --dir desktop/agent-desktop test` -> expected: `exit 0`
- `pnpm --dir desktop/agent-desktop build` -> expected: `exit 0`
- `pnpm lint` -> expected: `exit 0`

## Blocker Policy

If any test, build, or lint check fails due to bugs in `T001`–`T006`, report exact failing file, line, and error output under `STATUS: BLOCKED` so Tier 1 can dispatch targeted remediation to the owning task.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
