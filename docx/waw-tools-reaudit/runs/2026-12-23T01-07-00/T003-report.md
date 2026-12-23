# T003 Audit Report — Lens C: `spec::*` & `cmd::plan::*` (+ `goal.rs`) Business Logic & TS↔Rust Parity (post-`98cda141`)

- **Executor**: `Gemini Helium (High)` (`81510270-3546-4f0a-b1b9-d21a770c813a`)
- **Status**: `DONE` | **Mode**: `READ-ONLY`

## 1. Remediation Check (`WAW-AUDIT-10`, `11`, Logic Parity)

- `WAW-AUDIT-10`: `NOT_REMEDIATED` (deferred by Tier 1 plan) — `spec_sections.rs:26-43,71-87,98-113` (`C-02`: `js_slice_range` also **duplicates** supplementary-plane emoji across paginated reads!).
- `WAW-AUDIT-11`: `REMEDIATED` (`templates.ts:33-35` -> `register.ts:29,179-183` -> `native-runtime.ts:233-235` -> `spec_ops.rs:35-39` -> `spec_store.rs:263-280`), with residual `__templatesDir` passthrough note (`C-04`).
- Multi-project session root resolution (`plan`/`goal` on `ports.workspaceRoot`; `spec` on `ports.rootFor`/`localRootFor` + remote `fallbackTs`): **CLEAN (matches TS)**.
- `spec::*` 17-tool dispatch, method books, error messages, stage monotonicity, and `plan_core`/`plan_templates` invariants/summaries: **CLEAN (full parity verified)**.

## 2. Candidate Findings

- **C-01 (P2, Omission)**: Unconditional `plan_updated`/`goal_updated` emit and `plan: null` snapshot write on `clear` when no state exists (`plan.rs:502-522`, `goal.rs:262-271`, `register.ts:55-67,85-89` vs TS `plan/service.ts:177-186`, `goal/tools.ts:162-168`).
- **C-02 (P3, Omission — `WAW-AUDIT-10`)**: `spec_sections.rs:26-43` (`js_slice_range`) uses `if next > offset && pos < end`, duplicating straddling supplementary-plane chars (e.g. `"😀a"` paged by 1 returns `"😀"`, `"😀"`, `"a"` -> `"😀😀a"`). `parse_h2` (`71-87`) and `first_heading` (`98-113`) drop `#`-only headings (`"## #"`, `"# #"`) unlike TS regexes.
- **C-03 (P3, New Regression — low impact)**: `spec_store.rs:412-423` (`feature_index_unchanged`) ignores `updatedAt` so `specs/<id>/index.json#updatedAt` can lag `.specify/index.json` when dir mtime changes without artifact changes (no current consumer reads `specs/<id>/index.json#updatedAt`).
- **C-04 (P2, Latent Bug)**: Unsanitized model-supplied `__templatesDir` (and other `__*` keys) pass through `native-runtime.ts:229-235` when `host.*` is omitted.
- **C-05 (P3, Latent Bug)**: `plan.rs:134-137` skips mirror writes when `planDir` is missing in JSON, whereas TS `plan/store.ts:113-114` throws `非法的 planDir：undefined`.
- **C-06 (P3, Latent Bug)**: Neither TS (`plan/tools.ts:191`) nor Rust (`plan.rs:377`) validates `update_todo` `status` enum at runtime (HTTP `/plan/todo` validates it); `goal.rs:64-65` quarantine uses raw `fs::rename` instead of `rename_with_retry`.
