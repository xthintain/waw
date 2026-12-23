# T002: TS Cross-Process `plan` Lock, Unique Temp Filenames & `planDir` Fencing

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `-`

## Goal

Implement cross-process lockfile serialization (`.waw/plans/<sessionKey>.lock`) and unique atomic temp filenames in `session-file.ts` + `plan/service.ts`, and fence `planDir` in `plan/store.ts` (`WAW-AUDIT-02`, `WAW-AUDIT-07`, `WAW-AUDIT-09` TS half).

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-gap-remediation\plan\PLAN.md` (§2.1, §2.2)
- Relevant files:
  - `D:\workspace\waw\tui\src\plugins\session-file.ts` (lines 11–80: `sessionKey`, `sessionFilePath`, `writeJsonAtomic`)
  - `D:\workspace\waw\tui\src\plugins\session-file.test.ts` (lines 1–41: existing `sessionFilePath` tests)
  - `D:\workspace\waw\tui\src\plugins\plan\service.ts` (lines 98–186: `serialized`, `commit`, `mutate`, `create`, `clear`)
  - `D:\workspace\waw\tui\src\plugins\plan\service.test.ts` (lines 134–169: concurrent edits tests)
  - `D:\workspace\waw\tui\src\plugins\plan\store.ts` (lines 73–93: `writePlan` joining `plan.planDir`)
  - `D:\workspace\waw\tui\src\plugins\plan\store.test.ts` (lines 46–69: plan store durability tests)
  - `D:\workspace\waw\tui\src\agent\tools\resolve-path.ts` (lines 1–154: `resolvePathAgainstRoots`)

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `D:\workspace\waw\tui\src\plugins\session-file.ts`
  - `D:\workspace\waw\tui\src\plugins\session-file.test.ts`
  - `D:\workspace\waw\tui\src\plugins\plan\service.ts`
  - `D:\workspace\waw\tui\src\plugins\plan\service.test.ts`
  - `D:\workspace\waw\tui\src\plugins\plan\store.ts`
  - `D:\workspace\waw\tui\src\plugins\plan\store.test.ts`
- Forbidden / Non-goals:
  - Do not modify `native/waw-tools/` files (Rust half is in `T004`/`T006`).
  - Do not modify `tui/src/plugins/plan/index.ts` or `tui/src/plugins/plan/tools.ts`.
  - Do not refactor unrelated code or modify unowned paths.
  - Do not run `git commit`, `git push`, or alter remotes.

## Implementation / Research Steps

1. In `D:\workspace\waw\tui\src\plugins\session-file.ts`:
   - Add a module-level monotonic counter `let tempSeq = 0` and change `writeJsonAtomic` temp path (line 77) to `` `${file}.${process.pid}.${tempSeq++}.tmp` ``; also check `lstat(file)` before writing/renaming to refuse writing through a symlink target.
   - Export `withLockFile<T>(lockPath: string, fn: () => Promise<T>, opts?: { timeoutMs?: number; staleMs?: number }): Promise<T>`:
     - Ensure parent dir exists (`mkdir(dirname(lockPath), { recursive: true })`).
     - Acquire via `open(lockPath, 'wx')`, write `JSON.stringify({ pid: process.pid, createdAt: Date.now() })`, and **immediately `await handle.close()`** so Windows stale-lock eviction can `unlink` without an open-handle sharing error.
     - On `EEXIST`: `stat(lockPath)` (ignoring `ENOENT`), evict via `unlink` if `Date.now() - st.mtimeMs > staleMs` (default `30_000`), otherwise sleep 10–40ms and retry until `timeoutMs` (default `10_000`).
     - Release via `await unlink(lockPath).catch(() => {})` in `finally`.
   - Export `sessionLockPath(workspaceRoot: string, dir: string, id?: string): string` using `assertSafeStateDir(dir)` + `resolvePathAgainstRoots(workspaceRoot, `.waw/${dir}/${sessionKey(id)}.lock`)`.
2. In `D:\workspace\waw\tui\src\plugins\plan\service.ts`:
   - Inside `serialized(sessionId, run)`, wrap `run` with `withLockFile(sessionLockPath(workspaceRoot, 'plans', sessionId), run)` so all mutations (`create`, `addTodo`, `updateTodo`, `deleteTodo`, `setStatus`, `clear`) serialize across both in-process calls and external Rust `waw-tools` calls.
3. In `D:\workspace\waw\tui\src\plugins\plan\store.ts`:
   - In `writePlan` (around line 80), fence `plan.planDir` before writing `meta.json` and `todos.json`: reject empty, absolute (`isAbsolute` / `hasRoot`), Windows drive/UNC (`^[a-zA-Z]:` / `^[\\/]{2}`), or `..` segments, resolve via `resolvePathAgainstRoots(workspaceRoot, plan.planDir)`, and refuse if `dir`, `meta.json`, or `todos.json` is a symlink (`lstatSync`).
4. Add unit tests:
   - `session-file.test.ts`: concurrent `writeJsonAtomic` temp uniqueness + `withLockFile` mutual exclusion and stale-lock eviction.
   - `plan/service.test.ts`: two separate `createPlanService(root)` instances running concurrent `addTodo` / `updateTodo` preserve both updates via lockfile serialization.
   - `plan/store.test.ts`: `writePlan` rejects `../outside`, absolute, drive/UNC `planDir`, and symlinked `planDir` targets.

## Verification Gate

- `pnpm.cmd --dir tui exec vitest run src/plugins/session-file.test.ts src/plugins/plan/service.test.ts src/plugins/plan/store.test.ts` -> expected: exit `0`, all tests pass.
- `pnpm.cmd --dir tui run typecheck` -> expected: exit `0`.
- `node scripts/check-boundaries.mjs` -> expected: exit `0`, 0 new errors.

## Blocker Policy

If blocked by missing dependencies, permissions, ambiguity, or failures outside owned paths, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths (or `none`)
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
