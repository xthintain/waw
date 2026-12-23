# T005-fix1: Wire shared `WawTools` in remaining unit tests (`tool-pipeline`, `on-demand`, `hooks/wiring`, `feed`, `feed-context`)

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `T005`

## Goal

为剩余 5 个在全量 334 文件并发 `@waw/tui test` 中暴露的测试文件注入单文件共享的 `WawTools` 实例（并在 `afterAll` 中回收），解决无 `nativeTools` 调用 `misc::echo`/`misc::calc`/`fs::write_file` 失败以及 `feed.test.ts`/`feed-context.test.ts` 重复派生未关闭子进程导致的并发超时问题。

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-p5-cleanup\plan\PLAN.md`
- Relevant files:
  - `D:\workspace\waw\tui\src\agent\tool-pipeline.test.ts` (lines 189-247: `a PLUGIN can reach the pipeline` 调用 `misc::echo`)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\on-demand.test.ts` (lines 25-37, 80-112: `setup()` 无 `nativeTools`，`misc::calc` 调用失败)
  - `D:\workspace\waw\tui\src\plugins\hooks\wiring.test.ts` (lines 50-68: `createComposition(cfgFor(root), { mode: 'desktop' })` 无 `nativeTools`，`fs::write_file` 调用失败)
  - `D:\workspace\waw\tui\test\feed.test.ts` (lines 36-38: 每次 `kernelFeed(config, { llm: createEchoLlm() })` 都各自创建 `ownedNativeTools = new WawTools()` 且未共享/未及时关闭)
  - `D:\workspace\waw\tui\test\feed-context.test.ts` (lines 140-165: `readyFeed(cfg)` 多次调用 `kernelFeed(cfg)` 未共享 `nativeTools` 也未 `dispose()`)

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `D:\workspace\waw\tui\src\agent\tool-pipeline.test.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\on-demand.test.ts`
  - `D:\workspace\waw\tui\src\plugins\hooks\wiring.test.ts`
  - `D:\workspace\waw\tui\test\feed.test.ts`
  - `D:\workspace\waw\tui\test\feed-context.test.ts`
- Forbidden / Non-goals:
  - Do NOT modify any production source files (`tui/src/feed/*`, `tui/src/agent/*`, `tui/src/plugins/*`).
  - Do NOT modify any other test files or WIP files (`composition.ts`, `http-host.ts`, `session.ts`, `desktop-ports/*`, `tool-catalog.snapshot.json`).
  - Do NOT run `git commit`, `git push`, or alter remotes.

## Implementation Steps

1. **`tui/src/agent/tool-pipeline.test.ts`**：
   - 导入 `WawTools, resolveWawToolsBinary`（来自 `../host/native-tools/waw-tools.js`）；在文件顶部或 `describe('a PLUGIN can reach the pipeline', ...)` 中创建共享 `nativeTools = binary ? new WawTools(binary) : undefined` 并在 `afterAll` 调用 `nativeTools?.close()`。
   - 在 `a PLUGIN can reach the pipeline` 中调用 `misc::echo` 的用例（line 194 `inserts through the module handle`、line 209 `takes it out again on unload`、line 225 `bites during a REAL run`）传入 `{ ...(nativeTools ? { nativeTools } : {}) }`，对依赖实际执行 Rust `misc::echo` 的断言使用 `it.skipIf(!binary)`（或对 `describe` 仅在需要执行 Rust 工具的用例加 `skipIf(!binary)`，保留无工具执行的 pipeline 结构校验用例 `names every pipeline` 无条件运行）。
2. **`tui/src/agent/tools/desktop/on-demand.test.ts`**：
   - 导入 `WawTools, resolveWawToolsBinary`（来自 `../../../host/native-tools/waw-tools.js`）；维护文件级共享 `client = binary ? new WawTools(binary) : null`，在 `afterAll` 调用 `client?.close()`。
   - 在 `setup()` 中向 `createComposition(cfg, { mode: 'desktop', ...(client ? { nativeTools: client } : {}) })` 传入共享 `client`。
   - 对实际调用 `misc::calc` 验证结果 `'6'` 的用例（`finds it by search, loads the schema, then calls it like a core tool`）若仅最后一行需要 binary，可使用 `if (binary)` 或 `it.skipIf(!binary)`；其余目录/门禁/模块开关断言保持无条件运行。
3. **`tui/src/plugins/hooks/wiring.test.ts`**：
   - 导入 `WawTools, resolveWawToolsBinary`（来自 `../../host/native-tools/waw-tools.js`）；维护共享 `client = binary ? new WawTools(binary) : null`，在 `afterAll` 调用 `client?.close()`（同时在用例 `finally` 调 `c.bundled.dispose()`）。
   - `describe.skipIf(!binary)` 中创建 `createComposition(cfgFor(root), { mode: 'desktop', nativeTools: client! })`，让 `fs::write_file` 正常通过 Rust 执行并触发 `SyntaxGuard` 与 `LineCountGuard`。
4. **`tui/test/feed.test.ts`**：
   - 导入 `WawTools, resolveWawToolsBinary`（来自 `../src/host/native-tools/waw-tools.js`）；在文件级创建单一共享 `nativeTools = new WawTools(resolveWawToolsBinary())`（注意：`vi.mock('../src/agent/composition.js', ...)` 在文件顶部，使用 `afterAll` 统一 `nativeTools.close()`）。
   - 更新 `kernelFeed` 包装器：`createFeed(config, { llm: createEchoLlm(), nativeTools })`（不再让 21 个测试各自派生独立 `ownedNativeTools`）。注意：为避免 `feed` 泄漏定时器/会话文件句柄，可在合适处或依赖 `afterAll(() => nativeTools.close())` 清理单一 sidecar。
5. **`tui/test/feed-context.test.ts`**：
   - 导入 `WawTools, resolveWawToolsBinary`（来自 `../src/host/native-tools/waw-tools.js`）；在文件级创建单一共享 `nativeTools = new WawTools(resolveWawToolsBinary())`，并在 `afterAll` 中调用 `nativeTools.close()`。
   - 更新 `readyFeed(cfg)`：`const feed = kernelFeed(cfg, { nativeTools })`，并在每个测试的 `finally` 中调用 `await feed.dispose?.()`，彻底消除多实例并发残留。

## Verification Gate

- `pnpm.cmd --filter @waw/tui exec vitest run src/agent/tool-pipeline.test.ts src/agent/tools/desktop/on-demand.test.ts src/plugins/hooks/wiring.test.ts test/feed.test.ts test/feed-context.test.ts` -> expected: exit `0`
- `pnpm.cmd --filter @waw/tui test` -> expected: exit `0` (334/334 files pass under full parallel load)

## Blocker Policy

If blocked by missing dependencies, permissions, ambiguity, or failures outside owned paths, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths (or `none`)
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
