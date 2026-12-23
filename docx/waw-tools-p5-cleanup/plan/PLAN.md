# Technical Plan: P5 Rust-Only 收口 & Legacy TS Tool Cleanup

## 1. Complete File Disposition Table (Caller-Verified)

> 所有结论均基于源码 `read_file` 与 `git grep` 实证，按 `DELETE` / `GUT_TO_STUB` / `PRESERVE_LIVE` 分类。

### A. `DELETE`（已核实零活调用方）

| File                                          | Disposition | Caller Evidence & Rationale                                                                                                                                                                                                                                        | Enforced In              |
| :-------------------------------------------- | :---------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------- |
| `tui/src/agent/tools/skill-read.ts`           | `DELETE`    | 仅被 `desktop/skill.ts`、`test/native-skill-parity.test.ts` 引用；`SKILL_READ_DEF` 迁入 `desktop/skill.ts`，行为覆盖在 `native-skill-parity.test.ts` 保留。注意 `test/skill-read.test.ts` 测的是 `plugin-hub/skill-book/read.ts`，不引用此文件！                   | `T002`                   |
| `tui/src/agent/tools/desktop/web-url.ts`      | `DELETE`    | 仅被 `desktop/web.ts` 与 `desktop/web-url.test.ts` 引用；`web::fetch` 的 SSRF URL 校验已在 Rust `native/waw-tools/src/tools/web.rs` 实现。                                                                                                                         | `T002`                   |
| `tui/src/agent/tools/desktop/web-url.test.ts` | `DELETE`    | 仅测试将删除的 `web-url.ts` 与已掏空的 `web.ts`；全部 SSRF 边界用例（含 `0177.0.0.1`、`0.0.0.0`、`[::]`、`[fd12:3456::1]`、`[::ffff:192.168.0.1]`、`printer.local`、`api.internal`、`WAW_ALLOW_PRIVATE_FETCH`）并入 `test/native-web-parity.test.ts` 直接测 Rust。 | `T002` (`T006` 补齐用例) |

### B. `GUT_TO_STUB`（保留冻结 `ToolDefinition` 与合法门禁/例外，掏空本机 TS 执行体）

| File                                            | Disposition              | What Is Removed                                                                                                                                                      | What Is Preserved & Why                                                                                                                                                                                                                                 | Enforced In |
| :---------------------------------------------- | :----------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :---------- |
| `tui/src/agent/tools/desktop/native-runtime.ts` | `GUT_TO_STUB` / Simplify | 移除 `WAW_TOOL_RUNTIME=ts\|shadow` 分支、`SHADOW_SAFE`、`comparable()`、对 `!port.available()` 与 `isMissingNativeTool` 的静默 TS 回退；新增可选 `beforeCall` 钩子。 | 保留 `NATIVE_TOOL_NAMES`、`nativeToolRuntimeMode(): 'rust'`（`http-host.ts` WIP 依赖！）、`__*` 参数剥离与注入、`allowRoot`、`withPatchEdits`、`onNativeResult`、`host.fallbackTs`（提前到 `!port.available()` 之前检查！）、`NATIVE_SYNTAX_FALLBACK`。 | `T001`      |
| `tui/src/agent/tools/desktop/misc.ts`           | `GUT_TO_STUB`            | 掏空 `misc::echo`、`misc::calc`、`misc::now` 本机执行体为 `rustOnlyHandler`。                                                                                        | 保留三者冻结 `ToolDefinition`（`misc::echo` 复用 `echoDefinition`）及未迁移的 `registerAskHumanTool(registry)`。                                                                                                                                        | `T002`      |
| `tui/src/agent/tools/desktop/skill.ts`          | `GUT_TO_STUB`            | 移除对 `../skill-read.js` 的调用。                                                                                                                                   | 内联冻结的 `SKILL_READ_DEF`，handler 改为 `rustOnlyHandler('skill::read')`。                                                                                                                                                                            | `T002`      |
| `tui/src/agent/tools/desktop/web.ts`            | `GUT_TO_STUB`            | 删除 `curlBinary`/`runShell`/`searxngBaseUrl`/`web-url` 执行代码。                                                                                                   | 保留 `web::fetch` 与 `web::search` 冻结 `ToolDefinition`，handler 改为 `rustOnlyHandler`。                                                                                                                                                              | `T002`      |
| `tui/src/agent/tools/desktop/sandbox.ts`        | `GUT_TO_STUB`            | 删除 `sandbox::envd` 的 `docker` CLI 执行代码。                                                                                                                      | 保留 `sandbox::envd` 冻结定义（`rustOnlyHandler`）与未迁移的 `sandbox::e2b` stub（原样不动）。                                                                                                                                                          | `T002`      |
| `tui/src/agent/tools/desktop/browser-ui-llm.ts` | `GUT_TO_STUB`            | 删除 `llm::list_models` 的 `ports.models.list()` 投影体。                                                                                                            | 保留 `llm::list_models` 冻结定义（`rustOnlyHandler`）与未迁移的 `browser_use` 完整实现。                                                                                                                                                                | `T002`      |
| `tui/src/agent/tools/desktop/fs.ts`             | `GUT_TO_STUB`            | 删除 7 个 `fs::*` 与 `cmd::apply_patch` 本机 `node:fs` / `git apply` / `applyCodexPatch` 执行体。                                                                    | 保留 8 个冻结 `ToolDefinition`（`rustOnlyHandler`）；远端 `fs::*` 与 `cmd::apply_patch` 由 `composition.ts` 在调用 handler 前拦截至 `remote/adapters.ts`。                                                                                              | `T003`      |
| `tui/src/agent/tools/desktop/code.ts`           | `GUT_TO_STUB`            | 删除 `code::map` 的 `buildCodemapCommand`/`mergeExclude`/`runShell` 执行体；删除 `code::syntax` 对非 Lua 语言的 `parseSourceInProcess` 调用。                        | 保留 `code::map` 与 `code::syntax` 冻结定义；`code::syntax` 仅保留 Lua (`luaparse`) 分支以承接 `NATIVE_SYNTAX_FALLBACK`，非 Lua 返回 `rustOnlyResult('code::syntax')`。                                                                                 | `T003`      |
| `tui/src/agent/tools/desktop/bdy.ts`            | `GUT_TO_STUB`            | 删除 `port.ls`/`search`/`mkdir`/`rm`/`cp`/`mv` 的 TS 转发执行体。                                                                                                    | 保留 `BDY_TOOLS` 冻结定义、`netdiskErrorText`、`unavailable` 判断与提取出的 `bdyConfirmGate`（`bdy::rm`/`cp`/`mv` HITL 确认门禁，在 `register.ts` 的 `beforeCall` 与直接调用兜底中同时生效），确认后交由 Rust 或返回 `rustOnlyResult`。                 | `T003`      |
| `tui/src/plugins/memory/tools.ts`               | `GUT_TO_STUB`            | 删除 `loadGraph`/`loadLegacyGraph`/`saveGraph` 及 9 个 CRUD/search 本机 JSONL 实现。                                                                                 | 保留 `MEMORY_TOOL_NAMES`、`registerMemoryTools` 签名与 9 个冻结 `ToolDefinition`（`rustOnlyHandler`）。                                                                                                                                                 | `T004`      |
| `tui/src/plugins/github-discover/index.ts`      | `GUT_TO_STUB`            | 删除 `searchGithubDiscover`/`inspectGithubRepo` 工具执行体。                                                                                                         | 保留 `GITHUB_DISCOVER_MODULE_ID`、`GITHUB_SEARCH_TOOL`、`GITHUB_INSPECT_TOOL`、`setDefaultGithubConfigDir`、`api.modules.declare` 与两个冻结定义（`rustOnlyHandler`）。                                                                                 | `T004`      |
| `tui/src/plugins/goal/tools.ts`                 | `GUT_TO_STUB`            | 删除 `readGoal`/`writeGoal`/`withGoalLock` 状态机执行体。                                                                                                            | 保留 `GOAL_TOOL_NAMES`、`GoalChange` 类型、`goalTools` 签名与 3 个冻结定义（`rustOnlyHandler`）。                                                                                                                                                       | `T004`      |
| `tui/src/plugins/plan/tools.ts`                 | `GUT_TO_STUB`            | 删除 7 个 `cmd::plan::*` 通过 `PlanService` 的本机写/读执行体。                                                                                                      | 保留 `PLAN_TOOL_NAMES`、`summaryForModel`（测试及模型摘要契约参考）、`planTools` 签名与 7 个冻结定义（`rustOnlyHandler`）。                                                                                                                             | `T004`      |
| `tui/src/plugins/spec/tools.ts`                 | `GUT_TO_STUB`            | 掏空本机工作区的 TS 执行体为 `rustOnlyResult(name)`。                                                                                                                | 保留 `SPEC_BOOK_BY_TOOL`、`SPEC_TOOL_NAMES`、`SpecToolDeps`、`specTools` 签名与 17 个冻结定义；当 `getRemoteWorkspace(ctx.sessionId)` 为真时继续走 `serviceFor(ctx)` -> `remoteSpecIo`（并保留 `methodText` 方法书前置块）。                            | `T004`      |

### C. `PRESERVE_LIVE`（经调用方核实，必须保留）

| File(s)                                                                                                                                                                            | Disposition                    | Exact Caller Evidence & Why Preserved                                                                                                                                                                      |
| :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tui/src/agent/tools/echo.ts`                                                                                                                                                      | `PRESERVE_LIVE`                | 被 `agent/runner.test.ts`、`agent/hard-limit.test.ts`、`agent/runner-queued-attachments.test.ts` 直接调用 `registerEchoTool`；`desktop/misc.ts` 仅复用其 `echoDefinition`。                                |
| `tui/src/agent/tools/apply-patch-text.ts`, `patch-edits.ts`, `read-file-slice.ts`, `text-file-encoding.ts`, `resolve-path.ts`                                                      | `PRESERVE_LIVE`                | 被 `agent/remote/adapters.ts`、`desktop/native-runtime.ts`、`agent/patch-diff.ts`、`agent/tool-executor.ts`、`agent/tools/shell-exec.ts`、`plugins/{hooks,plan,present,spec}` 与 `feed/feed.ts` 活跃使用。 |
| `tui/src/agent/syntax-check-engine.ts`, `syntax-check-languages.ts`, `syntax-check-parse.ts`                                                                                       | `PRESERVE_LIVE`                | 被 `plugins/hooks/engine.ts`（tree-sitter WASM + `luaparse`）与 `desktop/code.ts`（Lua 回退）活跃使用。                                                                                                    |
| `tui/src/agent/tools/shell-exec.ts`, `desktop/shell.ts`, `shell-budget.ts`                                                                                                         | `PRESERVE_LIVE`                | `shell::exec` 的策略/黑名单/HITL/预算/Windows `pwsh/cmd` 与远端桥接全在 TS；仅清理 `shell.ts` 与 `shell-exec-native.test.ts` 中的死 `ts` 模式分支与环境变量。                                              |
| `tui/src/github-discover/*`                                                                                                                                                        | `PRESERVE_LIVE`                | 被 `host/github-discover-routes.ts`（HTTP `/github-discover/*`）与 `plugin-hub/skill-book/github.ts` 活跃使用。                                                                                            |
| `tui/src/plugins/goal/{index,store}.ts`                                                                                                                                            | `PRESERVE_LIVE`                | 被 `host/run-routes.ts`、`plugins/pursuit/*`、`host/session-state.ts` 活跃使用。                                                                                                                           |
| `tui/src/plugins/plan/{index,store,service,snapshot,mutations,stages,nudge,turn-start}.ts`                                                                                         | `PRESERVE_LIVE`                | 被 `host/plan-routes.ts`、`host/http-host.ts`、`feed/feed.ts`、`desktop/register.ts`（`emitNativePlan` / `createPlanSnapshotStore`）活跃使用。                                                             |
| `tui/src/plugins/spec/{index,io,service,store,sections,templates,plan-steps}.ts`                                                                                                   | `PRESERVE_LIVE`                | 被 `host/spec-routes.ts`（`/spec/*`）、`host/http-host.ts`、`desktop/register.ts`（`specTemplatesDir`）与远端工作区 `remoteSpecIo` 活跃使用。                                                              |
| `tui/src/plugins/memory/index.ts`                                                                                                                                                  | `PRESERVE_LIVE`                | 注册 `memory` bundled plugin 与模块开关（`/modules`）。                                                                                                                                                    |
| `tui/test/skill-read.test.ts`                                                                                                                                                      | `PRESERVE_LIVE`                | 测的是 `tui/src/plugin-hub/skill-book/read.ts`（被 `host/builtin-skill-routes.ts`、`plugins/spec/index.ts`、`plugin-hub/` 使用），与待删除的 `agent/tools/skill-read.ts` 无关。                            |
| `tui/src/host/native-tools/{waw-tools,native-bdy,native-shell-job}.ts`                                                                                                             | `PRESERVE_LIVE`                | Rust sidecar 生命周期、单宿主 `bdy-core` 与 POSIX 原生 shell job 宿主适配层。                                                                                                                              |
| **WIP 禁改文件**：`desktop-ports/{types,create}.ts`, `composition.ts`, `http-host.ts`, `session.ts`, `tool-catalog.snapshot.json`, `desktop/agent-desktop/**`, `native/waw-doc/**` | `PRESERVE_LIVE` (DO NOT TOUCH) | 预先存在的 `waw-doc` WIP 改动；不得修改。                                                                                                                                                                  |

---

## 2. Design Details & Contracts

### 2.1 Shared `rustOnlyResult` / `rustOnlyHandler` (`tui/src/agent/tools/_result.ts`)

```ts
export function rustOnlyResult(name: string, reason?: string): CallToolResult {
  const detail = reason?.trim() ? `：${reason.trim()}` : ''
  return textResult(
    `工具 ${name} 依赖 waw-tools 原生运行时，当前不可用${detail}（请先运行 pnpm build:waw-tools）`,
    true,
  )
}

export function rustOnlyHandler(name: string): ToolHandler {
  return async () => rustOnlyResult(name)
}
```

### 2.2 `native-runtime.ts` Rust-Only Semantics

- 移除 `WAW_TOOL_RUNTIME=ts|shadow` 判断、`SHADOW_SAFE`、`comparable()`；`RuntimeMode = 'rust'`，`nativeToolRuntimeMode(): RuntimeMode` 固定返回 `'rust'`（保证未触碰的 `http-host.ts` 正常编译）。
- `applyNativeToolRuntime` 增加可选第 6 参数：
  ```ts
  beforeCall?: (
    name: string,
    args: Record<string, unknown>,
    ctx: ToolContext,
  ) => Promise<CallToolResult | undefined> | CallToolResult | undefined
  ```
- 包装器执行顺序（逐项对齐需求）：
  1. `const host = hostFor ? hostFor(name, args, ctx) : undefined`
  2. 若 `host?.fallbackTs === true`（远端 `spec::*`）：`return original(args, ctx)`（**必须在 `!port.available()` 之前**，避免远端 `spec::*` 因本机二进制缺失而阻断）。
  3. 若 `!port.available()`：`return rustOnlyResult(name, port.unavailableReason())`（不再调用 `original`）。
  4. 若 `beforeCall` 返回 `CallToolResult`（例如 `bdy::{rm,cp,mv}` 需要 HITL 确认或未接线校验）：直接返回该结果，不调用 Rust sidecar。
  5. 剥离 `__*` 模型参数、注入受控 `host` 字段（`__configDir` / `__sessionId` / `__skillsDir` / `__templatesDir` / `__models` / `__activeModelId` / `__featureSteps`）、调用 `allowRoot` 与 `port.call(...)`。
  6. 若 `isNativeFallback(result)`（`code::syntax` 遇到 Lua）：`return original(args, ctx)`。
  7. 若 `isMissingNativeTool(result)`：不静默回退 TS，返回 `rustOnlyResult(name, '当前 waw-tools 二进制未包含该工具，请重新构建')`（或保留清晰的 `isError: true` 错误）。
  8. 执行 `onNativeResult?.(name, args, ctx, result)` 并返回 `withPatchEdits(name, args, result)`。

### 2.3 CLI / `stdio-host` / `kernelFeed` Native Runtime Wiring

- 由于 `composition.ts` 与 `session.ts` 在 WIP 禁改列表内，而 `cli.tsx`（`App`）与 `stdio-host.ts` 均通过 `kernelFeed()`（`tui/src/feed/feed.ts`）启动，且此前只有 `http-host.ts` 传入 `nativeTools = new WawTools()`：
  - 在 `tui/src/feed/feed.ts` 中，当 `opts.nativeTools` 未提供时创建 `const ownedNativeTools = opts.nativeTools ? null : new WawTools()`（`WawTools` 为懒启动，不调工具时不 spawn 子进程），传给 `createComposition(..., { nativeTools: opts.nativeTools ?? ownedNativeTools })`。
  - 在 `tui/src/feed/api-context.ts` 与 `tui/src/feed/api-session.ts` 的 `dispose()` 中调用 `ctx.disposeNativeTools?.()` -> `ownedNativeTools.close()`，确保进程与测试退出时优雅关闭 sidecar。

### 2.4 Remote Workspaces & `bdy` HITL Gate

- **Remote `fs::*` & `cmd::apply_patch`**：经实证 `composition.ts:555-565` 的 `executor.toolCall` `remote-routing` 阶段会在调用 `registry` handler 之前拦截全部 `scope: 'workspace'` 且非 `remoteHandler` 的工具，路由至 `remoteToolRouting.call` -> `remote/adapters.ts`。因此 `desktop/fs.ts` 掏空为 `rustOnlyHandler` 完全不影响远端 `fs::*` 与 `cmd::apply_patch`。
- **Remote `spec::*`**：`plugins/spec/index.ts` 注册 `remoteHandler: true`；`register.ts` 对远端会话返回 `{ fallbackTs: true }`；`plugins/spec/tools.ts` 检查 `getRemoteWorkspace(ctx.sessionId)`，远端走 `serviceFor(ctx)` -> `remoteSpecIo`，本机（绕过 `applyNativeToolRuntime` 直接调用时）返回 `rustOnlyResult(name)`。
- **`bdy::{rm,cp,mv}` HITL Gate**：在 `desktop/bdy.ts` 中保留 `unavailable` 语义与抽取出的 `bdyConfirmGate(name, args, ctx, bdy)`（含 `bdy::rm` 确认与 `bdy::cp`/`mv` 的 `home`/`overwrite`/目标冲突确认），并通过 `register.ts` 的 `beforeCall` 接入 `applyNativeToolRuntime`，彻底消除原先 P2 中 Rust 分支绕过 `bdy` HITL 确认的隐患。

---

## 3. Risks & Mitigations

| Risk                                                                                                                            | Impact                                         | Mitigation                                                                                                                | Enforced In            |
| :------------------------------------------------------------------------------------------------------------------------------ | :--------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------ | :--------------------- |
| R-01: 误改 WIP 文件（`register.ts` 里的 `registerDesktopDocumentTools` 或 `composition.ts` / `http-host.ts` / `snapshot.json`） | 破坏并行进行的 `waw-doc` 功能                  | 在 `T001`/`T005` 显式列出禁改清单；`T005` 仅对 `register.ts` 做 `beforeCall` 精确行级编辑                                 | `T001`, `T005`         |
| R-02: `kernelFeed()` 或直调 `createComposition()` 的单测在无 `nativeTools` 下因 TS 掏空而失败                                   | CLI、PTY 测试、集成测试失败                    | `T001` 在 `feed.ts` 默认挂载 `ownedNativeTools`；`T005` 为直调 `createComposition` 的集成测试传入 `WawTools` 并 `close()` | `T001`, `T005`         |
| R-03: 误删 `test/skill-read.test.ts` 或 `remote/adapters.ts` 依赖的 `apply-patch-text.ts` / `read-file-slice.ts`                | 丢失 `skill-book/read.ts` 单测或破坏远端工作区 | 文件处置表核实 `PRESERVE_LIVE`，显式禁止删除                                                                              | `T002`, `T003`, `T005` |
| R-04: `bdy::rm`/`cp`/`mv` 掏空后丢失 HITL 确认                                                                                  | 高危网盘删改无确认直接执行                     | `T003` 提取 `bdyConfirmGate`，`T005` 挂载到 `register.ts` `beforeCall`                                                    | `T003`, `T005`         |
| R-05: 转换 parity 测试时丢失边界/SSRF/编码/并发覆盖                                                                             | Rust 行为回归失守                              | `T006`、`T007` 保留每个 `it(...)` 场景并转为直接 Rust 契约/金样/落盘断言，同时吸收 `web-url.test.ts` 用例                 | `T006`, `T007`         |

---

## 4. Execution Strategy & Wave Graph

- **Wave 1**: `T001` — `native-runtime.ts` Rust-only 切换 + `_result.ts` `rustOnlyHandler` + `feed.ts` 默认 `WawTools` 注入 + `shell.ts`/`shell-exec-native.test.ts`/`native-runtime.test.ts`
- **Wave 2** (depends on `T001`, strictly disjoint `ownedPaths`):
  - `T002` — 桌面简单工具族（`misc`, `skill`, 删除 `skill-read.ts`, `web`, 删除 `web-url.ts` & `web-url.test.ts`, `sandbox`, `browser-ui-llm`）
  - `T003` — 桌面 `fs` / `code` / `bdy` 工具族及 `code.test.ts` / `bdy.test.ts`
  - `T004` — 插件工具族（`memory`, `github-discover`, `goal`, `plan`, `spec`）
- **Wave 3** (depends on `T002`, `T003`, `T004`):
  - `T005` — `register.ts` 接入 `bdyConfirmGate` + 更新非对拍单测（`alignment.test.ts`, `skill-read-cli.test.ts`, `skill-market-tools.test.ts`, `plugins/runner.test.ts`, `plugins/goal/index.test.ts`, `plugin-e2e.test.ts`, `plan/{nudge,stages,tools}.test.ts`, `spec/tools.test.ts`）
- **Wave 4** (depends on `T005`, strictly disjoint `ownedPaths`):
  - `T006` — 桌面 8 个 parity + `native-wiring.test.ts` 转为直接 Rust 契约/金样测试
  - `T007` — 插件 6 个 parity 测试转为直接 Rust 契约/金样测试
- **Wave 5** (depends on `T006`, `T007`):
  - `T008` — 文档更新（`AGENTS.md`, `CLAUDE.md`, `docs/tui.md`, `docs/architecture.md`, `docs/plans/2026-12-12-rust-tool-runtime.md`, `tui/skills/waw-plugins/SKILL.md`）+ 全量验收门禁
