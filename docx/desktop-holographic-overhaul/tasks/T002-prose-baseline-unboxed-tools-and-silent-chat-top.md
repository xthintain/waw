# T002: Pillar 0 Prose Baseline, Unboxed Breathing Tools, Silent Chat Top & Minimal Rails

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `T001`

## Goal

Implement Pillar 0 and M5/M7 visual behavior on the Chat transcript and composer rails: preserve `.user` and `.response-body` prose styling, unbox `.tool-batch`/`.tool-card` with `0.60` opacity + `1.35s` breathing, silence top-of-chat `RunStatus` during normal tool runs, convert `ParallelRail` to unfocused pure micro-dots, and unify `TodoRail`/`GoalStatusBar`/`TaskStrip`/`DesignTreeAnchor` as unboxed `60%` single-line rails.

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Plan reference: `/home/xthintain/gitRepo/waw/docx/desktop-holographic-overhaul/plan/PLAN.md`
- Design reference: `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy.md` (§0, §2.3, §4.2 M3, §4.3 M5/M7)
- Relevant files:
  - `src/main/ToolBatch.tsx`, `src/styles/tool-batch.css`
  - `src/main/ToolRow.tsx`, `src/styles/tool-cards.css` (currently 865 lines — must stay `<800` lines!)
  - `src/main/RunStatus.tsx`, `src/styles/run-status.css`
  - `src/main/ParallelRail.tsx`, `src/styles/parallel.css`
  - `src/main/TodoRail.tsx`, `src/styles/todo-rail.css`
  - `src/main/GoalStatusBar.tsx`, `src/styles/chat.css`
  - `src/main/TaskStrip.tsx`, `src/styles/task-strip.css`

## Owned Paths (Strict Scope)

- Allowed to modify / create:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/ToolBatch.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/ToolRow.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/RunStatus.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/ParallelRail.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/TodoRail.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/GoalStatusBar.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/TaskStrip.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/DesignTreeAnchor.tsx` (new, `<160` lines)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/tool-batch.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/tool-cards.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/run-status.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/parallel.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/todo-rail.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/task-strip.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/chat.css`
- Forbidden / Non-goals:
  - Do NOT alter `.user` bubble styling, `.response-body` / `.response-body-rail` (`3px` blue gradient `#3a7bc8 → #2c5f97 → #1e4a78`), `.markdown-body`, or `.quick-replies` in `chat.css`.
  - Do NOT remove any `<UiSlot id="...">` tags (`tool.batch`, `tool.row`, `chat.run-status`, `chat.plan`, `chat.goal`, `chat.tasks`, `chat.context`, `chat.log`, `chat.jump`, `chat.thread`, `chat.thread-head`).
  - Do NOT modify `ChatPage.tsx`, `Transcript.tsx`, `Composer.tsx`, or `App.tsx` (owned by T005/T006).

## Implementation Steps

1. **Unboxed Breathing Tool Bars (`ToolBatch.tsx`, `ToolRow.tsx`, `tool-batch.css`, `tool-cards.css`)**:
   - In `ToolBatch.tsx` & `tool-batch.css`: make `.tool-batch` unboxed by default (no outer `1px` border, no white card slab background, no `●` dot). Set `.tool-batch-head` base opacity to `0.60`; when `tone === 'run'`, apply a `1.35s ease-in-out infinite` opacity breathing keyframe (`0.60 → 0.18 → 0.60`); when settled (`done`/`err`), hold steady `0.60` opacity (brightening to `0.95` on `:hover`) with subtle duration text; when expanded (`is-open`), indent `.tool-batch-body` with a single `1px solid var(--border)` left guide line. Keep `<UiSlot id="tool.batch">` intact.
   - In `ToolRow.tsx` & `tool-cards.css`: remove outer rectangular card borders and leading status dots (`●`) on `AmbientCard` (and soften `BeatsCard`/`WebCard`/`LineCard` to match unboxed ambient styling by default while preserving `useCardFacts`, `ArgsView`, `ResultSection`, `HooksDetailBlock`, `TaskChip`, and `<UiSlot id="tool.row">`). Apply `0.60` base opacity and `0.60 → 0.18 → 0.60` (`1.35s`) breathing on running tool rows. **Keep `tool-cards.css` strictly `<780` lines** by pruning redundant white-box border/shadow overrides.
2. **Silent Chat Top (`RunStatus.tsx`, `run-status.css`)**:
   - On the normal Chat Page (including Action Stream), `RunStatus` MUST NOT render a top-center or above-composer status text bar duplicating what the unboxed breathing tool rows already show!
   - Update `RunStatus.tsx` so during normal active runs (`ownsRun`) and normal `done` completion, it returns `<UiSlot id="chat.run-status" />` without rendering `.run-status` text bars (keep `formatDuration` and `lastRunLabel` exports intact because `ToolRow.tsx`, `WorkflowRunCard.tsx`, and tests/focus-run import them!). Optionally render `.run-status` ONLY if `terminal?.outcome === 'error'` or `'interrupted'` as a subtle minimal notice if needed, or keep `chat.run-status` completely clean during active/done tool runs.
3. **Unfocused Micro-Dot `ParallelRail` (`ParallelRail.tsx`, `parallel.css`)**:
   - Refactor `ParallelRail.tsx` & `parallel.css` so right-edge `.parallel-rail` renders pure minimal micro-dots (`.parallel-dot` 8px–10px indicator with subtle status color/pulse) with **ZERO visible text labels when unfocused**; reveal the count badge and task title tooltip/chip ONLY on `.parallel-rail:hover` / `.parallel-block:hover` / `:focus-visible`. Remove the `60px` `.thread` right padding reservation (`padding-right: 60px`) so the chat column stays full-width.
4. **Consolidated Single-Line `60%` Rails above `.ask` (`TodoRail.tsx`, `GoalStatusBar.tsx`, `TaskStrip.tsx`, `todo-rail.css`, `task-strip.css`, `chat.css`)**:
   - Style `.todo-rail-head`, `.goal-capsule`, and `.bgt-strip-open` as unboxed single-line `60%` opacity status rails (no heavy pill borders or white card slabs; idle = zero DOM while keeping `<UiSlot id="chat.plan">`, `<UiSlot id="chat.goal">`, `<UiSlot id="chat.tasks">` mounted).
5. **Create `src/main/DesignTreeAnchor.tsx` (M3)**:
   - Export `DesignTreeAnchor()` reading `designTreeForSession(session.id)` (via `subscribeDesignTrees`).
   - Idle (`!tree`) = returns `null` (zero DOM).
   - Active: renders an unboxed single-line `60%` anchor above `.ask` showing tree progress (`done/total`) and awaiting count; when any node has `status === 'awaiting_confirmation'`, apply `--warn` text color with the `0.60 → 0.18 → 0.60` (`1.35s`) breathing animation; clicking calls `openWorkshop('design-tree')` from `holographic-ui-store`. Add `.design-anchor` styles into `chat.css` (or `todo-rail.css`, keeping `chat.css` `<780` lines).

## Verification Gate

- `wc -l desktop/agent-desktop/src/styles/tool-cards.css desktop/agent-desktop/src/styles/chat.css desktop/agent-desktop/src/main/DesignTreeAnchor.tsx` -> each `< 800` lines
- `pnpm --dir desktop/agent-desktop test -- src/plugin/ui-slot-coverage.test.ts src/main/WorkflowRunCard.test.ts src/lib/tool-batch-summary.test.ts` -> expected: `exit 0`
- `pnpm --dir desktop/agent-desktop build` -> expected: `exit 0`

## Blocker Policy

If blocked by missing exports from `T001`, boundary errors, or test failures outside owned paths, stop and return `STATUS: BLOCKED`.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
