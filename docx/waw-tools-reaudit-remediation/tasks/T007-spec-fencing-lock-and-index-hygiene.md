# T007: `spec` TS Workspace Fencing, Cross-Process `.specify/spec.lock` & Index Hygiene

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `T003`

## Goal

Fix `REAUDIT-03`, `REAUDIT-08`, `REAUDIT-26`, `REAUDIT-27`, and `REAUDIT-32` (`spec` symlink/concurrency coverage) across `spec_ops.rs`, `spec_store.rs`, `tui/src/plugins/spec/{io,service,index}.ts`, and spec test suites.

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-reaudit-remediation\plan\PLAN.md`
- Relevant files:
  - `D:\workspace\waw\native\waw-tools\src\tools\spec_ops.rs` (lines 1-695)
  - `D:\workspace\waw\native\waw-tools\src\tools\spec_store.rs` (lines 412-465)
  - `D:\workspace\waw\tui\src\plugins\spec\io.ts` (lines 1-109)
  - `D:\workspace\waw\tui\src\plugins\spec\service.ts` (lines 1-542)
  - `D:\workspace\waw\tui\src\plugins\spec\index.ts` (lines 1-127)
  - `D:\workspace\waw\tui\test\native-spec-parity.test.ts` (lines 1-377)
  - `D:\workspace\waw\tui\test\host-spec-routes.test.ts` (lines 1-239)

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `D:\workspace\waw\native\waw-tools\src\tools\spec_ops.rs`
  - `D:\workspace\waw\native\waw-tools\src\tools\spec_store.rs`
  - `D:\workspace\waw\tui\src\plugins\spec\io.ts`
  - `D:\workspace\waw\tui\src\plugins\spec\service.ts`
  - `D:\workspace\waw\tui\src\plugins\spec\index.ts`
  - `D:\workspace\waw\tui\test\native-spec-parity.test.ts`
  - `D:\workspace\waw\tui\test\host-spec-routes.test.ts`
- Forbidden / Non-goals:
  - Do not modify `spec_sections.rs` (owned by `T004`) or `spec-routes.ts` (routes delegate to `spec/index.ts`).
  - Do not violate `scripts/check-boundaries.mjs` (`tui/src/plugins/spec/` may import `../../agent/tools/resolve-path.js`, `../../local/atomic-rename.js`, and `../session-file.js`).
  - Do not run `git commit` / `git push` or alter remotes.

## Implementation Steps

1. **Fence & make atomic TS local `SpecIo` (`REAUDIT-03, 08`)**:
   - In `tui/src/plugins/spec/io.ts`:
     - Keep `localSpecIo` exported if needed for backwards-compat types/tests, and export `createLocalSpecIo(workspaceRoot: string): SpecIo` (and mark `isLocalSpecIo` or tag it via a `WeakSet<SpecIo>` so `service.ts` knows when it's local!).
     - Inside `createLocalSpecIo(workspaceRoot)`:
       - `assertInside(targetPath)`: validate via `resolvePathAgainstRoots(workspaceRoot, targetPath)`; if `!ok`, throw `new Error(resolved.reason)`.
       - `assertNoSymlinkComponents(fencedAbs)`: walk every relative segment from `workspaceRoot` down to `fencedAbs` via `lstat` (ignoring `ENOENT`) and throw if `st.isSymbolicLink()`, matching Rust `fence_write_rel` / `ensure_dir_rel`!
       - `read`: `readFile(assertInside(path), 'utf8')`.
       - `write`: `const abs = assertInside(path); await assertNoSymlinkComponents(abs); await mkdir(dirname(abs), { recursive: true });` write via unique sibling temp file (`open(tmp, 'wx')`, `pid` + `seq`) and `renameWithRetry(tmp, abs)` (cleaning up `tmp` on error)!
       - `mkdir`: `const abs = assertInside(path); await assertNoSymlinkComponents(abs);` check existing non-dir via `lstat`, then `mkdir(abs, { recursive: true })`.
       - `readdir`: `readdir(assertInside(path))`.
       - `stat`: call `const abs = assertInside(path)` **outside** the `try/catch` (so workspace/symlink escapes ALWAYS throw instead of returning `null`!), then `try { const st = await stat(abs); return { isDirectory: st.isDirectory(), mtimeMs: st.mtimeMs } } catch (err) { if (code === 'ENOENT') return null; throw err; }` (wait: check if `lstat` is symlink when `stat` fails with `ENOENT` on dangling symlink — `resolvePathAgainstRoots` already fails closed on dangling symlinks!).
   - In `tui/src/plugins/spec/service.ts` and `tui/src/plugins/spec/index.ts`:
     - Default `io` in `createSpecService(workspaceRoot, io = createLocalSpecIo(workspaceRoot))` (and if caller passes `localSpecIo`, replace with `createLocalSpecIo(workspaceRoot)` so ALL local `createSpecService` callers get fenced atomic IO!).
     - In `spec/index.ts`: `serviceForRoot(root, undefined, 'local')` passes `createLocalSpecIo(root)` (already covered by default arg).
2. **Cross-process `.specify/spec.lock` across Rust & TS (`REAUDIT-08`)**:
   - In `native/waw-tools/src/tools/spec_ops.rs`:
     - Add `acquire_spec_lock(workspace: &Path) -> Result<CrossProcessLock, String>` using `fence_write_rel(workspace, &format!("{SPECIFY_DIR}/spec.lock"))?` -> `CrossProcessLock::acquire(&lock_path)`.
     - Acquire BOTH `scoped_lock("spec", workspace, "workspace")` AND `acquire_spec_lock(workspace)?` in `op_index`, `op_read`, `op_write`, `op_create`, `op_write_contract`, `op_toggle_task`, and `op_analyze`.
   - In `tui/src/plugins/spec/service.ts`:
     - Add an in-process per-normalized-`workspaceRoot` async queue + `withLockFile(lockPath, fn)` wrapper `withSpecLock(fn)` for local workspaces (`isLocalIo`), where `lockPath` is fenced via `resolvePathAgainstRoots(workspaceRoot, '.specify/spec.lock')`!
     - Wrap `index`, `read`, `write`, `create`, `writeContract`, `toggleTask`, and `analyze` in `withSpecLock`.
3. **Harden `write_workspace_index` & document `feature_index_unchanged` (`REAUDIT-26, 27`)**:
   - In `native/waw-tools/src/tools/spec_store.rs:455-462` (`write_workspace_index`): replace `let target = paths.specify_dir.join("index.json"); reject_symlink_target(&target)?;` with `let target = fence_write_rel(&paths.workspace_root, &format!("{SPECIFY_DIR}/index.json"))?;`.
   - In `spec_store.rs:412-423` (`feature_index_unchanged`): add a concise doc comment explaining that `updatedAt` is intentionally excluded from equality comparison so `scan_workspace` does not rewrite unchanged `specs/<id>/index.json` files and bump directory mtimes.
4. **Tests (`REAUDIT-32`)**:
   - In `native-spec-parity.test.ts`:
     - Add `.specify/` symlink escape and `specs/001-ok/spec.md` symlink escape tests for BOTH Rust and TS `createSpecService` (`D-09` / `REAUDIT-32`)!
     - Add cross-process concurrency test racing TS `createSpecService` + two Rust `WawTools` clients toggling tasks / writing specs simultaneously without corrupting files or leaving `.tmp`/`.lock` files.
   - In `host-spec-routes.test.ts`:
     - Add test verifying HTTP `GET /spec/read` and `POST /spec/write` / `POST /spec/create` reject traversal/symlink escapes via `createLocalSpecIo`!

## Verification Gate

- `cargo test --manifest-path D:\workspace\waw\native\waw-tools\Cargo.toml spec` -> expected: exit `0`.
- `cargo build --release --manifest-path D:\workspace\waw\native\waw-tools\Cargo.toml; $env:WAW_TOOLS_BIN='D:\workspace\waw\native\waw-tools\target\release\waw-tools.exe'; pnpm.cmd --filter @waw/tui test -- test/native-spec-parity.test.ts test/host-spec-routes.test.ts; Remove-Item Env:WAW_TOOLS_BIN -ErrorAction SilentlyContinue` -> expected: exit `0`.

## Blocker Policy

If blocked by missing dependencies or failures outside owned paths, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths (or `none`)
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
