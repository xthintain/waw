# T005: Wave 2 — Independent Adversarial Verification & Synthesis

- **Mode**: `READ-ONLY`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `research`
- **Workspace**: `inherit`
- **Depends On**: `T001, T002, T003, T004`

## Goal

Independently verify every candidate finding from Wave 1 (`T001`–`T004`) against live source files, eliminate false positives into an explicit `REFUTED` table, reconcile all `WAW-AUDIT-01..14` items from `GAP-AUDIT-REPORT.md`, and produce a deduplicated, severity-ranked (`P0`–`P3`) final re-audit report with concrete minimal fixes.

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-reaudit\plan\PLAN.md`
- Prior audit reference: `D:\workspace\waw\CLAUDE-GAP-AUDIT-20261218-013129\GAP-AUDIT-REPORT.md`
- Prior verification reference: `D:\workspace\waw\docx\waw-tools-gap-remediation\runs\2026-12-23T00-58-00\VERIFY.md`
- Inputs injected by Tier 1 at launch: full Wave 1 reports from `T001`, `T002`, `T003`, and `T004`.

## Owned Paths (Strict Scope)

- Allowed to modify (empty if `READ-ONLY`):
  - _(none — strictly READ-ONLY)_
- Forbidden / Non-goals:
  - Do NOT create, modify, format, or delete any file in the repository.
  - Do NOT run `git commit`, `git push`, `cargo build`, `build.ps1`, or any write/test command.
  - Do NOT accept any Wave 1 claim on trust — every confirmed finding MUST be re-read at `file:line`.
  - Do NOT audit unrelated `document` / `waw-doc` WIP hunks.

## Implementation / Research Steps

1. Collect every candidate finding and `RISKS_OR_NOTES` cross-lens handoff from `T001`, `T002`, `T003`, and `T004`.
2. For EACH candidate finding, play devil's advocate and re-read the cited `file:line` plus surrounding callers/guards directly in the live workspace:
   - Verify whether an upstream guard, lock, schema constraint, TS wrapper, or platform invariant already prevents the alleged bug (if so, move to `REFUTED` with exact `file:line` counter-evidence!).
   - Verify whether cross-lens interactions create a higher-severity issue or reveal a shared root cause (deduplicate overlapping findings across `T001`–`T004`).
3. Reconcile against `D:\workspace\waw\CLAUDE-GAP-AUDIT-20261218-013129\GAP-AUDIT-REPORT.md`:
   - Explicitly status all 14 items (`WAW-AUDIT-01` through `WAW-AUDIT-14`) as `REMEDIATED`, `PARTIALLY_REMEDIATED`, `NOT_REMEDIATED`, or `DEFERRED` with `file:line` citations.
4. Assign final calibrated severities (`P0` Critical/Data-loss/RCE/Auth-bypass, `P1` High/Security-boundary/Concurrency-corruption/Multi-session-misroute, `P2` Medium/Parity-bug/Latent-production-bug, `P3` Low/Edge-case/Test-gap/Doc-drift) and write concrete minimal fixes for every confirmed finding.

## Verification Gate

- Every `CONFIRMED` finding and every `REFUTED` item has directly observed `file:line` quotes/references; zero duplicate findings across lenses; zero repo modifications -> expected: `STATUS: DONE`.

## Blocker Policy

If any Wave 1 report is missing or a cited source file cannot be read, stop and return `STATUS: BLOCKED` with details.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: `none`
- `SUMMARY`: Complete synthesized re-audit markdown report containing:
  1. **Executive Verdict on Commit `98cda141`**
  2. **Prior Audit (`WAW-AUDIT-01..14`) Reconciliation Table**
  3. **Confirmed Findings (`P0` / `P1` / `P2` / `P3`)**: deduplicated, numbered (`REAUDIT-01`, `REAUDIT-02`, ...), each with `Severity`, `Category`, `Origin Lens(es)`, `Locations (file:line)`, `Verified Root Cause & Trigger`, `Impact`, `Concrete Minimal Fix`
  4. **Refuted Candidates (`REFUTED`)**: every rejected Wave 1 claim with exact `file:line` counter-evidence
- `VERIFICATION`: summary of independently re-read files/lines and confirmation of zero writes
- `RISKS_OR_NOTES`: recommended follow-up remediation wave order (if any `P0`/`P1`/`P2` confirmed)
