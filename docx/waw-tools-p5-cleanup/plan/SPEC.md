# Specification: P5 Rust-Only 收口 & Legacy TS Tool Cleanup

## 1. Goal

将已在 `native/waw-tools` 落地的 62 个工具的执行层彻底收口为 Rust-only（移除 `WAW_TOOL_RUNTIME=ts|shadow` 双跑与静默 TS 回退），清理对应冗余 TS 执行代码与死文件，同时完整保留冻结的 121 项 `ToolDefinition` 目录、远端工作区路由、`code::syntax` Lua `luaparse` 回退、HTTP 路由依赖与全部非迁移机制。

## 2. Scope

### In Scope

- `tui/src/agent/tools/desktop/native-runtime.ts` 切换为 Rust-only：移除 `WAW_TOOL_RUNTIME=ts|shadow`、`SHADOW_SAFE`、`comparable` 差分比对及对本机 TS handler 的静默回退；当原生端口不可用或工具未实现时 fail-closed 返回明确错误；保留 `edits` ledger、`__*` 注入/清洗、`allowRoot`、`onNativeResult`、`host.fallbackTs`（远端 `spec::*`）及 `NATIVE_SYNTAX_FALLBACK`（Lua）。
- 为 CLI / `stdio-host` / `kernelFeed`（`tui/src/feed/feed.ts`）补齐默认 `WawTools` 生命周期注入与 `dispose()` 回收，保证未显式传 `nativeTools` 的 `kernelFeed()` 仍通过 Rust `waw-tools` 执行 62 个工具。
- 引入共享 `rustOnlyResult` / `rustOnlyHandler` 辅助函数，对 62 个已迁工具清理或掏空本机 TS 执行体：
  - 彻底删除零非回退调用方的死文件：`tui/src/agent/tools/skill-read.ts`、`tui/src/agent/tools/desktop/web-url.ts`、`tui/src/agent/tools/desktop/web-url.test.ts`。
  - 保留冻结的 `ToolDefinition`、远端路由、`bdy` HITL 确认门禁与 `code::syntax` Lua `luaparse` 回退，掏空本机 TS 执行体：`desktop/{misc,fs,skill,code,web,sandbox,bdy,browser-ui-llm}.ts`、`plugins/memory/tools.ts`、`plugins/github-discover/index.ts`、`plugins/goal/tools.ts`、`plugins/plan/tools.ts`、`plugins/spec/tools.ts`。
- 将 14 个 `tui/test/native-*-parity.test.ts`（依赖已被掏空 TS 执行体的对拍测试）转为直接验证 `waw-tools` 行为契约/金样/边界的测试，并更新受影响单测（`alignment.test.ts`、`skill-read-cli.test.ts`、`skill-market-tools.test.ts`、`plugins/runner.test.ts`、`plugins/goal/index.test.ts`、`plugin-e2e.test.ts`、`plan/*.test.ts`、`spec/tools.test.ts`、`desktop/{code,bdy,native-runtime}.test.ts`、`shell-exec-native.test.ts`）。
- 更新 `AGENTS.md`、`CLAUDE.md`、`docs/tui.md`、`docs/architecture.md`、`docs/plans/2026-12-12-rust-tool-runtime.md`、`tui/skills/waw-plugins/SKILL.md`。

### Explicit Non-Goals

- 不修改任何 `ToolDefinition`（`name` / `description` / `usage` / `inputSchema` / `source` / `scope` / `category` / `readOnly`），`tui/test/tool-catalog.snapshot.test.ts` 必须原样通过。
- 不触碰预先存在的无关 WIP 文件：`tui/src/agent/desktop-ports/types.ts`、`tui/src/agent/desktop-ports/create.ts`、`tui/src/agent/composition.ts`、`tui/src/host/http-host.ts`、`tui/src/host/session.ts`、`tui/test/fixtures/tool-catalog.snapshot.json`、`desktop/agent-desktop/**`、`native/waw-doc/**`。
- 不删除或修改 `native/bdy-core`、`native/waw-remote-agent`、`services/agent-service/**` 或 `tui/src/agent/remote/**`。
- 不改动未迁至 Rust 的 59 个工具（`shell::*`、`workspace::*`、`session::*`、`plugin::*`、`tool::*`、`slash::scan`、`cmd::design::*`、`cmd::scheduler`、`cmd::subagent`、`cmd::task`、`workflow::*`、`sandbox::e2b`、`browser_use`、`ui::*`、`misc::ask_human`、`misc::remote_agent_daemon`、`doc::*`、`host::restart`）。
- 不修改 `native/waw-tools/` Rust 源码，也不修改任何既有 `docx/`（`docx/waw-tools-gap-remediation` 等）。

## 3. Acceptance Scenarios & Convergence Gates

1. **Scenario 1 — Rust-only 运行与 Fail-Closed**：当 `waw-tools` 可用时，62 个已迁工具全部走 Rust sidecar（含 `kernelFeed()` 默认构造的 CLI 与 stdio-host）；当 `nativeTools` 端口不可用（`available() === false`）且非远端 `fallbackTs` / Lua 回退时，直接返回明确的 `isError: true` 错误，不静默回退到 TS 执行。
   - Verified by: `pnpm.cmd --filter @waw/tui exec vitest run src/agent/tools/desktop/native-runtime.test.ts test/native-wiring.test.ts` -> exit `0`
2. **Scenario 2 — 远端工作区与合法例外不受影响**：远端工作区会话中 `fs::*` / `cmd::apply_patch` 继续走 `composition.ts` -> `remoteToolRouting.call` -> `remote/adapters.ts`；`spec::*` 继续走 `host.fallbackTs` -> `remoteSpecIo`；`code::syntax` 对 Lua 文件继续经 `NATIVE_SYNTAX_FALLBACK` 走 `luaparse`；`bdy::{rm,cp,mv}` 在 Rust 执行前保留 TS HITL 确认门禁。
   - Verified by: `pnpm.cmd --filter @waw/tui exec vitest run src/agent/remote/adapters.test.ts src/agent/remote/composition.test.ts src/plugins/spec/remote-io.test.ts src/agent/tools/desktop/bdy.test.ts test/native-syntax-parity.test.ts` -> exit `0`
3. **Scenario 3 — 目录契约与模块边界冻结**：121 个工具定义 SHA-256 快照零变化，模块边界零违规。
   - Verified by: `pnpm.cmd --filter @waw/tui exec vitest run test/tool-catalog.snapshot.test.ts; node scripts/check-boundaries.mjs` -> exit `0`
4. **Scenario 4 — 全量测试、类型检查与门禁通过**：`@waw/tui` 全部 vitest、typecheck、`pnpm.cmd lint` 与 Rust `waw-tools` 测试全部通过。
   - Verified by: `pnpm.cmd --filter @waw/tui test; pnpm.cmd --filter @waw/tui typecheck; pnpm.cmd lint; pnpm.cmd test:waw-tools` -> exit `0`
