# T010: `hello`/`allow_root`/`call` Allowed-Roots Contract & Wiring Tests

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `T004, T008, T009`

## Goal

Implement the `REAUDIT-12` (`WAW-AUDIT-08`) `hello`/`allow_root`/`call`/`shell.start` allowed-roots contract across Rust (`runtime.rs`) and TS (`waw-tools.ts`, `native-runtime.ts`, `register.ts`, `desktop/shell.ts`), and close `REAUDIT-32` wiring tests (`shell-exec-native.test.ts` `spawn` spy, `waw-tools.test.ts`, `native-wiring.test.ts`).

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-reaudit-remediation\plan\PLAN.md` (Contract B)
- Relevant files:
  - `D:\workspace\waw\native\waw-tools\src\runtime.rs` (lines 1-300)
  - `D:\workspace\waw\tui\src\host\native-tools\waw-tools.ts` (lines 1-443)
  - `D:\workspace\waw\tui\src\host\native-tools\waw-tools.test.ts` (lines 1-74)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\native-runtime.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\register.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\shell.ts` (lines 45-140)
  - `D:\workspace\waw\tui\src\agent\tools\shell-exec-native.test.ts` (lines 125-156)
  - `D:\workspace\waw\tui\test\native-wiring.test.ts` (lines 1-325)
- **CRITICAL WIP WARNING**:
  `register.ts` has pre-existing unstaged `document`/`waw-doc` WIP changes (`registerDesktopDocumentTools`). Preserve all `document` WIP edits untouched! Avoid touching `desktop-ports/types.ts`, `http-host.ts`, `session.ts`, and `composition.ts`.

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `D:\workspace\waw\native\waw-tools\src\runtime.rs`
  - `D:\workspace\waw\tui\src\host\native-tools\waw-tools.ts`
  - `D:\workspace\waw\tui\src\host\native-tools\waw-tools.test.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\native-runtime.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\register.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\shell.ts`
  - `D:\workspace\waw\tui\src\agent\tools\shell-exec-native.test.ts`
  - `D:\workspace\waw\tui\test\native-wiring.test.ts`
- Forbidden / Non-goals:
  - Do NOT touch `desktop-ports/types.ts`, `http-host.ts`, `session.ts`, or `composition.ts`.
  - Do NOT break standalone `new WawTools(binary)` parity test files (they construct `WawTools` without `allowedRoots` and call `client.call` against temp dirs).
  - Do NOT violate `scripts/check-boundaries.mjs` (`agent/` must NOT import `host/`).
  - Do NOT run `git commit` / `git push` or alter remotes.

## Implementation Steps

1. **Rust `runtime.rs` allowed-roots enforcement (`REAUDIT-12`)**:
   - Add `allowed_roots: Arc<Mutex<Option<Vec<PathBuf>>>>` to `Runtime` (initialized to `None`).
   - Define `HelloParams` (`#[serde(default)] workspace_root: Option<String>, allowed_roots: Option<Vec<String>>`) and `AllowRootParams` (`#[serde(default)] root: Option<String>, roots: Option<Vec<String>>`).
   - Helper `canonicalize_root(raw: &str) -> Result<PathBuf, String>`: trim, reject empty, canonicalize via `crate::tools::path_fence::canonicalize_best_effort(Path::new(raw))`.
   - In `"hello"`:
     - Parse `HelloParams` permissively (if `request.params.is_null()` or empty object, both fields are `None`, keeping `allowed_roots` unchanged).
     - If `allowed_roots` is `Some(list)` or `workspace_root` is `Some(...)`: collect all non-empty roots (`workspace_root` + `allowed_roots`), canonicalize each (returning `Response::error` if any fails), dedup, and store `Some(roots)` in `self.allowed_roots`.
   - Add `"allow_root"` RPC method:
     - Parse `AllowRootParams`, collect `root` + `roots`, canonicalize each, promote `self.allowed_roots` from `None` to `Some(vec![])` if needed, append deduped canonical roots, return `Response::ok(id, json!({ "ok": true }))`.
   - Enforce on `"call"`:
     - When `self.allowed_roots` holds `Some(roots)`:
       - Reject missing/empty `params.workspace_root` (`ToolResult::error("workspaceRoot is required when allowedRoots are configured")`).
       - Canonicalize `workspace_root` via `path_fence::canonicalize_best_effort`.
       - Verify `roots.iter().any(|allowed| crate::tools::path_fence::within_root(allowed, &canonical_ws))`; otherwise return `Response::ok(id, json!(ToolResult::error(format!("workspaceRoot not in allowed roots: {}", workspace_root.display()))))`.
   - Enforce on `"shell.start"`:
     - When `self.allowed_roots` holds `Some(roots)`:
       - Canonicalize `Path::new(&params.cwd)` via `path_fence::canonicalize_best_effort` and verify `within_root` against `roots`; otherwise return `Response::error(id, format!("cwd not in allowed roots: {}", params.cwd))`.
   - Add Rust unit tests in `runtime.rs` testing: (a) permissive legacy mode (`allowed_roots = None`), (b) `hello` with `allowedRoots` rejecting out-of-root `call` & `shell.start`, (c) `allow_root` dynamically adding a second project root, (d) empty `allowedRoots: []` denying all `call`s.
2. **TS `WawTools` root registration (`waw-tools.ts`)**:
   - Update `WawTools` constructor to `constructor(binary: string | null = resolveWawToolsBinary(), opts?: { allowedRoots?: string[] })`.
   - Maintain `private readonly allowedRoots = new Set<string>()` (resolved paths), `private strictRoots = opts?.allowedRoots !== undefined`, and `private helloSync: Promise<void> | null = null`.
   - When `opts?.allowedRoots` is passed, seed `this.allowedRoots` with `resolve(r)` for each non-empty string.
   - Add `async allowRoot(root: string): Promise<void>`:
     - Trim; if empty return. Set `this.strictRoots = true`.
     - Add `const abs = resolve(root)` to `this.allowedRoots`.
     - If `this.rpc` already exists, await `this.helloSync` (if any) and call `await this.rpc.call('allow_root', { root: abs })`.
   - In `ensure()`: when spawning a new child, if `this.strictRoots`, immediately queue `this.helloSync = rpc.call('hello', { allowedRoots: [...this.allowedRoots] }).then(() => undefined)` (swallowing/clearing on error only so `call`/`request` surfaces it).
   - In `call()` and `request()`: await `this.helloSync` (when non-null) BEFORE sending `'call'` or `'shell.*'`! That guarantees `hello { allowedRoots }` always lands first even on initial spawn or respawn.
3. **Wire trusted TS root registration (`register.ts`, `native-runtime.ts`, `desktop/shell.ts`)**:
   - Use an internal structural helper type `type RootAllowingPort = NativeToolPort & { allowRoot?: (root: string) => Promise<void> }` in `native-runtime.ts` / `register.ts` / `desktop/shell.ts` (avoiding touching `desktop-ports/types.ts`!).
   - In `register.ts` (`registerDesktopBuiltinTools`): if `ports.nativeTools` has `allowRoot`, call `void (ports.nativeTools as RootAllowingPort).allowRoot(ports.workspaceRoot).catch(() => {})` at registration so strict mode is enabled on host startup.
   - In `native-runtime.ts` (`applyNativeToolRuntime`): inside `invoke()`, compute `const trustedRoot = host && typeof host.workspaceRoot === 'string' ? host.workspaceRoot : resolveRoot(ctx.sessionId)` (strictly from trusted TS resolvers, never `args`), and if `(port as RootAllowingPort).allowRoot` exists, `await (port as RootAllowingPort).allowRoot!(trustedRoot)` BEFORE `port.call(...)`!
   - In `desktop/shell.ts` (`registerDesktopShellTools`): inside the `shell::exec` wrapper (`lines 66-140`), before `inner(...)` or `execShellWithBudget(...)`, if `nativeShell && nativeToolRuntimeMode() === 'rust' && nativeShell.available()` and `(ports.nativeTools as RootAllowingPort | undefined)?.allowRoot`, `await (ports.nativeTools as RootAllowingPort).allowRoot!(root)` (where `root = ports.rootFor(ctx.sessionId)` — trusted TS root, never `args.cwd`!).
4. **Tests (`REAUDIT-32`)**:
   - In `waw-tools.test.ts`: test `new WawTools(binary, { allowedRoots: [root1] })` rejects `call` against unauthorized `root2` and allows `root2` only after `client.allowRoot(root2)`, plus rejects `shell.start` with unauthorized `cwd`.
   - In `shell-exec-native.test.ts`: in `'selects the native job through registerDesktopShellTools in rust mode'` (`lines 129-155`), add `vi.spyOn(jobs!, 'spawn')` and assert `expect(spawnSpy).toHaveBeenCalledTimes(1)` so the test actually proves `nativeShell` was used rather than falling back to TS!
   - In `native-wiring.test.ts`: add test verifying `fallbackTs: true` in `hostFor` falls back to original TS handler in `rust` mode, and `createComposition` with real `WawTools` registers `workspaceRoot` and rejects unauthorized `workspaceRoot` calls!

## Verification Gate

- `cargo test --manifest-path D:\workspace\waw\native\waw-tools\Cargo.toml` -> expected: exit `0`.
- `cargo build --release --manifest-path D:\workspace\waw\native\waw-tools\Cargo.toml; $env:WAW_TOOLS_BIN='D:\workspace\waw\native\waw-tools\target\release\waw-tools.exe'; pnpm.cmd --filter @waw/tui test -- src/host/native-tools/waw-tools.test.ts src/agent/tools/shell-exec-native.test.ts test/native-wiring.test.ts; Remove-Item Env:WAW_TOOLS_BIN -ErrorAction SilentlyContinue` -> expected: exit `0`.

## Blocker Policy

If blocked by missing dependencies, `document` WIP conflicts, boundary errors, or failures outside owned paths, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths (or `none`)
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
