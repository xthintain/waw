# T003: Lens C — `spec::*` & `cmd::plan::*` Business Logic & TS↔Rust Parity Audit

- **Mode**: `READ-ONLY`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `research`
- **Workspace**: `inherit`
- **Depends On**: `-`

## Goal

Produce a strictly read-only, line-cited line-by-line parity and logic audit comparing Rust `spec_store.rs` / `spec_ops.rs` / `spec_sections.rs` / `plan.rs` / `plan_core.rs` / `plan_templates.rs` / `goal.rs` against TS `tui/src/plugins/spec/*.ts`, `tui/src/plugins/plan/*.ts`, `tui/src/plugins/goal/*`, and `packages/plan-core/src/*.ts` after commit `98cda141`.

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-reaudit\plan\PLAN.md`
- Prior audit reference: `D:\workspace\waw\CLAUDE-GAP-AUDIT-20261218-013129\GAP-AUDIT-REPORT.md` (`WAW-AUDIT-10`, `WAW-AUDIT-11`, refuted multi-root & spec parity checks)
- Relevant files:
  - `D:\workspace\waw\native\waw-tools\src\tools\spec_store.rs` (708 lines: `feature_index_unchanged:412`, `write_feature_index:425`, `scan_workspace:508`, `advance_stage:536`, `seed_templates:296`)
  - `D:\workspace\waw\native\waw-tools\src\tools\spec_ops.rs` (695 lines: `op_index`, `op_read`, `op_write`, `op_create`, `op_write_contract`, `op_toggle_task`, `op_analyze`)
  - `D:\workspace\waw\native\waw-tools\src\tools\spec_sections.rs` (243 lines)
  - `D:\workspace\waw\native\waw-tools\src\tools\plan.rs` (798 lines: `get`, `create`, `add_todo`, `update_todo`, `delete_todo`, `update`, `clear`)
  - `D:\workspace\waw\native\waw-tools\src\tools\plan_core.rs` (580 lines) & `plan_templates.rs` (309 lines)
  - `D:\workspace\waw\tui\src\plugins\spec\{index,io,sections,service,store,templates,tools,plan-steps}.ts`
  - `D:\workspace\waw\tui\src\plugins\plan\{index,mutations,nudge,service,snapshot,stages,store,tools,turn-start}.ts`
  - `D:\workspace\waw\packages\plan-core\src\{index,invariants,pursuit,route,stages,templates,types}.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\register.ts` (239 lines: `hostFor` root resolution for `plan`, `goal`, `spec`)

## Owned Paths (Strict Scope)

- Allowed to modify (empty if `READ-ONLY`):
  - _(none — strictly READ-ONLY)_
- Forbidden / Non-goals:
  - Do NOT create, modify, format, or delete any file in the repository.
  - Do NOT run `git commit`, `git push`, `cargo build`, `build.ps1`, or any write/test command.
  - Do NOT audit unrelated `document` / `waw-doc` WIP hunks.

## Implementation / Research Steps

1. Audit `spec_store.rs` `feature_index_unchanged` (`412-454`) vs TS `spec/store.ts` & `spec/service.ts`:
   - Verify what fields `feature_index_unchanged` ignores (`updatedAt`!) and trace every caller (`write_feature_index`, `scan_feature_entry`, `scan_workspace`, `op_write`, `op_create`, `op_toggle_task`, `op_write_contract`, `op_index`, `advance_stage`) to determine whether stale `updatedAt` breaks any reader, UI freshness check, or TS parity.
   - Check `write_workspace_index` (`spec_store.rs:455`) — does it also skip rewrite or always bump `updatedAt`? Compare with TS `spec/store.ts`!
2. Compare `spec_ops.rs` & `spec_sections.rs` line-by-line against `tui/src/plugins/spec/{service,tools,sections,templates}.ts`:
   - Check `op_create`, `op_write`, `op_write_contract`, `op_toggle_task`, `op_read`, `op_analyze`: stage monotonicity, error conditions/messages, `seed_templates` / `seed_constitution` overwrite behavior, UTF-16 slicing & `parse_h2` (`WAW-AUDIT-10`), and `__templatesDir` override behavior when `templatesDir` is passed vs embedded fallback.
3. Compare `plan.rs` & `plan_core.rs` & `plan_templates.rs` line-by-line against `tui/src/plugins/plan/{service,store,tools}.ts` & `packages/plan-core/src/*.ts`:
   - Specifically check `plan.rs::clear` (`502+`) vs TS `plan/service.ts::clear`: what happens when NO plan exists on disk? Does `plan.rs::clear` return a different shape or cause `emitNativePlan` (`register.ts:76-105`) to fire `plan_updated` unconditionally whereas TS `service.clear` skips `onChange` when no plan existed?
   - Check `create`, `add_todo`, `update_todo`, `delete_todo`, `update` invariants, `status` transitions, `pursuit` / `detailAnchor`, and `planFeatureSteps` handling.
4. Check multi-project session root resolution (`cmd::plan::*` / `cmd::goal::*` vs `spec::*`):
   - Inspect `register.ts`, `native-runtime.ts`, `composition.ts`, `plan/index.ts`, `goal/index.ts`, `spec/index.ts` to verify whether `cmd::plan::*` and `cmd::goal::*` using `ports.workspaceRoot` instead of `ports.rootFor(ctx.sessionId)` breaks multi-project sessions (and whether TS `plan`/`goal` plugins share the same or differ).

## Verification Gate

- Direct `read_file` verification of every cited `file:line` across Rust and TS parity pairs -> expected: 0 unverified line numbers, 0 workspace modifications, `STATUS: DONE`.

## Blocker Policy

If any required file is unreadable or a path is missing, stop and return `STATUS: BLOCKED` with the exact missing path or error.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: `none`
- `SUMMARY`: Structured markdown report containing:
  1. **Parity & Remediation Check (`WAW-AUDIT-10`, `11` & logic parity)**: status with `file:line`
  2. **Candidate Findings**: each with `Title`, `Proposed Severity (P0-P3)`, `Category (Omission | New Regression | Latent Bug)`, `Locations (file:line)`, `Divergence / Root Cause`, `Impact`, `Suggested Minimal Fix`
  3. **Checked & Clean / Refuted Items**: parity areas verified identical with `file:line`
- `VERIFICATION`: list of files/line ranges directly read and confirmation of zero writes
- `RISKS_OR_NOTES`: any cross-lens interactions handed off to Wave 2 (`T005`)
