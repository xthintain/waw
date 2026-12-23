# T002 Audit Report — Lens B: Path Fencing, Symlinks/Junctions & Cross-Platform Security (post-`98cda141`)

- **Executor**: `Gemini Helium (High)` (`55cbf03d-3201-4e43-8cd1-be732aa4058b`)
- **Status**: `DONE` | **Mode**: `READ-ONLY`

## 1. Remediation Check (`WAW-AUDIT-03`, `07`, `08`)

- `WAW-AUDIT-03`: `PARTIAL` — Rust `spec_store.rs` & `spec_ops.rs` fenced, but TS `localSpecIo` (`tui/src/plugins/spec/io.ts:29-48`) remains unfenced (live on `/spec/*` HTTP routes & TS/fallback), model-supplied `__templatesDir` passes through when `specTemplatesDir()` is `null`, and `write_workspace_index` uses cached `paths.specify_dir`.
- `WAW-AUDIT-07`: `PARTIAL` — `fence_plan_dir` (`plan.rs:68-106`) & `fencePlanDir` (`plan/store.ts:35-57`) reject outside escapes, but do not restrict `planDir` to `.waw/plans/<id>` and skip intermediate symlink checks.
- `WAW-AUDIT-08`: `NOT_REMEDIATED` — `runtime.rs:110-134,211-218` unchanged (deferred by Tier 1 plan).

## 2. Candidate Findings

- **F-B1 (P1, Omission)**: TS `localSpecIo` (`tui/src/plugins/spec/io.ts:29-48`) remains completely unfenced; live on HTTP `/spec/*` routes (`spec-routes.ts:101,182` -> `spec/index.ts:99`) and on `WAW_TOOL_RUNTIME=ts` / fallback (`native-runtime.ts:214,223,261-267`).
- **F-B2 (P2, Omission)**: `fence_plan_dir` (`plan.rs:68-106`) & `fencePlanDir` (`plan/store.ts:35-57`) accept arbitrary workspace subdirs (`.`, `.waw`, `.waw/plans`, `.waw/goals`, `src`) overwriting `meta.json`/`todos.json`, and do not reject intermediate internal symlinks (`.waw`, `.waw/plans`).
- **F-B3 (P2, Omission)**: `hello`/`call` `workspaceRoot` & allowed-roots contract unimplemented (`runtime.rs:110-134,211-218`; previously `WAW-AUDIT-08`).
- **F-B4 (P2, Latent Bug)**: `native-runtime.ts:229-242` spreads raw model `args` into `nativeArgs` without stripping `__*` internal host keys (`__templatesDir`, `__configDir`, `__sessionId`, `__skillsDir`, `__models`, `__activeModelId`, `__featureSteps`). When `specTemplatesDir()` returns `null` (packaged build missing `templates/spec-kit`), model-supplied `args.__templatesDir` passes straight to unfenced `spec_store.rs:263-271` (`shipped_template`) and copies arbitrary external `*-template.md` files into the workspace!
- **F-B5 (P3, Latent Bug)**: `planDir` serializes with `\` on Windows (`plan.rs:279-283`, `plan/service.ts:162`); if opened on POSIX, `\` is treated as a literal filename character creating top-level `.waw\plans\<id>`.
- **F-B6 (P3, Omission)**: `skill.rs:44-66,114-125,210-225,255` & TS `skill-book/read.ts:67,81,108` do not fence canonicalized `book` inside `skills_dir`, use case-sensitive `starts_with` instead of `within_root`, and omit `validate_target_segments` in `split_relative_path`.
- **F-B7 (P3, Latent Bug)**: Windows edge cases in `path_fence.rs:14-57` & `fs.rs:53-62,402`: omits extended device names (`CONIN$`, `CONOUT$`, `CLOCK$`, `COM0`, `LPT0`, superscripts); verbatim `\\?\` root vs non-verbatim absolute target mismatch; `fs::remove` `paths_equal(&root, &resolved)` at `fs.rs:402` runs on uncanonicalized paths so Windows 8.3 short-name alias (`MYPROJ~1`) can bypass `"cannot remove workspace root"`.
- **F-B8 (P3, Omission)**: `spec_store.rs:455-462` (`write_workspace_index`) uses cached `paths.specify_dir.join("index.json")` + `reject_symlink_target` instead of `fence_write_rel`.
