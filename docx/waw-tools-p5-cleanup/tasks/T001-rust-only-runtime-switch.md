# T001: Rust-only runtime switch, shared stub helper & kernelFeed WawTools wiring

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `-`

## Goal

将 `native-runtime.ts` 切换为 Rust-only（移除 `ts`/`shadow` 与静默 TS 回退），在 `_result.ts` 提供共享 `rustOnlyResult`/`rustOnlyHandler`，并在 `kernelFeed` 默认注入可回收的 `WawTools` 实例。

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-p5-cleanup\plan\PLAN.md`
- Relevant files:
  - `D:\workspace\waw\tui\src\agent\tools\_result.ts` (lines 1-22: `textResult`, `jsonResult`, `unsupported`)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\native-runtime.ts` (lines 1-306: `WAW_TOOL_RUNTIME`, `SHADOW_SAFE`, `comparable`, `withPatchEdits`, `applyNativeToolRuntime`)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\native-runtime.test.ts` (lines 1-571)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\shell.ts` (lines 50-100: `nativeToolRuntimeMode()` checks)
  - `D:\workspace\waw\tui\src\agent\tools\shell-exec-native.test.ts` (lines 130-248: `WAW_TOOL_RUNTIME` setup)
  - `D:\workspace\waw\tui\src\feed\feed.ts` (lines 72-105, 670-690: `kernelFeed` & `createComposition`)
  - `D:\workspace\waw\tui\src\feed\api-context.ts` & `D:\workspace\waw\tui\src\feed\api-session.ts` (lines 577-620: `dispose()`)

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `D:\workspace\waw\tui\src\agent\tools\_result.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\native-runtime.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\native-runtime.test.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\shell.ts`
  - `D:\workspace\waw\tui\src\agent\tools\shell-exec-native.test.ts`
  - `D:\workspace\waw\tui\src\feed\feed.ts`
  - `D:\workspace\waw\tui\src\feed\api-context.ts`
  - `D:\workspace\waw\tui\src\feed\api-session.ts`
- Forbidden / Non-goals:
  - Do NOT touch WIP files: `tui/src/agent/desktop-ports/{types,create}.ts`, `tui/src/agent/composition.ts`, `tui/src/host/http-host.ts`, `tui/src/host/session.ts`, `tui/test/fixtures/tool-catalog.snapshot.json`, `desktop/agent-desktop/**`, `native/waw-doc/**`.
  - Do NOT modify `tui/src/agent/tools/desktop/register.ts` (owned by T005).
  - Do NOT modify `tui/src/agent/tools/shell-exec.ts`.
  - Do NOT run `git commit`, `git push`, or alter remotes.

## Implementation Steps

1. **`tui/src/agent/tools/_result.ts`**：新增并导出：
   - `rustOnlyResult(name: string, reason?: string): CallToolResult`：返回 `{ content: [{ type: 'text', text: \`工具 ${name} 依赖 waw-tools 原生运行时，当前不可用${detail}（请先运行 pnpm build:waw-tools）\` }], isError: true }`。
   - `rustOnlyHandler(name: string): ToolHandler`：`async () => rustOnlyResult(name)`。
2. **`tui/src/agent/tools/desktop/native-runtime.ts`**：
   - 移除 `SHADOW_SAFE`、`comparable()`、`WAW_TOOL_RUNTIME=ts|shadow` 分支、shadow 双跑及对 `!port.available()` / `isMissingNativeTool()` 的静默 TS 回退。
   - 保留 `RuntimeMode = 'rust'` 与 `export function nativeToolRuntimeMode(): RuntimeMode { return 'rust' }`（供未触碰的 `http-host.ts` WIP 继续编译）。
   - 为 `applyNativeToolRuntime` 增加可选第 6 参数 `beforeCall?: (name: string, args: Record<string, unknown>, ctx: ToolContext) => Promise<CallToolResult | undefined> | CallToolResult | undefined`。
   - 调整包装器顺序：
     1. 先算 `const host = hostFor ? hostFor(name, args, ctx) : undefined`；
     2. 若 `host?.fallbackTs === true`（远端 `spec::*`），`return original(args, ctx)`（必须在 `!port.available()` 之前！）；
     3. 若 `!port.available()`，`return rustOnlyResult(name, port.unavailableReason())`；
     4. 若 `beforeCall` 返回 `CallToolResult`，直接返回；
     5. 剥离 `__*`、注入可控 `host` 字段、调 `allowRoot` 与 `port.call(...)`；
     6. `withPatchEdits(name, args, result)`；若 `isNativeFallback(result)`（Lua `NATIVE_SYNTAX_FALLBACK`），`return original(args, ctx)`；
     7. 若 `isMissingNativeTool(result)`，返回 `rustOnlyResult(name, '当前 waw-tools 二进制未包含该工具，请重新构建')`（不回退 TS）；
     8. 调用 `onNativeResult?.(name, args, ctx, result)` 并返回 `result`。
3. **`tui/src/agent/tools/desktop/native-runtime.test.ts`**：
   - 删除 `ts` / `shadow` / `falls back to TS when binary unavailable` / `falls back to TS when binary does not implement` 用例；
   - 新增/更新用例验证：
     - `!port.available()` 返回 `isError: true` 且包含 `waw-tools` 提示且不调用 `original`；
     - `isMissingNativeTool` 返回 `isError: true` 且不调用 `original`；
     - `host.fallbackTs === true` 即使在 `!port.available()` 时仍调用 `original`；
     - `NATIVE_SYNTAX_FALLBACK` 调用 `original`；
     - `beforeCall` 返回 `CallToolResult` 时拦截 `port.call`；
     - 保留 `__*` 剥离/注入、`withPatchEdits`、`onNativeResult`、`emitNativeGoal`、`emitNativePlan` 测试。
4. **`tui/src/agent/tools/desktop/shell.ts` & `tui/src/agent/tools/shell-exec-native.test.ts`**：
   - 在 `shell.ts` 中移除死 `nativeToolRuntimeMode() === 'rust'` 判断（改为直接使用 `nativeShell && nativeShell.available()`），保留 Windows `shell-exec.ts`、POSIX 审批/黑名单/预算、`allowRoot` 与 `nativeShell` 接线不变；
   - 在 `shell-exec-native.test.ts` 中清理多余的 `WAW_TOOL_RUNTIME = 'rust'` 设置与恢复逻辑。
5. **`tui/src/feed/feed.ts`、`api-context.ts`、`api-session.ts`**：
   - 在 `feed.ts` 中导入 `WawTools`（`../host/native-tools/waw-tools.js`）；当 `opts.nativeTools` 未提供时创建 `const ownedNativeTools = opts.nativeTools ? null : new WawTools()`（懒启动），将 `opts.nativeTools ?? ownedNativeTools` 传给 `createComposition`。
   - 通过 `FeedCtx`（`api-context.ts`）暴露 `disposeNativeTools?: () => void`，并在 `api-session.ts` `dispose()` 末尾调用 `ctx.disposeNativeTools?.()` 以关闭 `ownedNativeTools`。

## Verification Gate

- `pnpm.cmd --filter @waw/tui exec vitest run src/agent/tools/desktop/native-runtime.test.ts src/agent/tools/shell-exec-native.test.ts test/feed.test.ts` -> expected: exit `0`, all tests pass
- `pnpm.cmd --filter @waw/tui typecheck` -> expected: exit `0`
- `node scripts/check-boundaries.mjs` -> expected: exit `0`

## Blocker Policy

If blocked by missing dependencies, permissions, ambiguity, or failures outside owned paths, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths (or `none`)
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
