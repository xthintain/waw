# T005: Wire `bdyConfirmGate` in `register.ts` & update affected unit tests

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `T002, T003, T004`

## Goal

在 `register.ts` 中通过 `beforeCall` 挂载 `bdyConfirmGate`（保护 `registerDesktopDocumentTools` WIP 不受任何干扰），并更新直接调用已掏空 TS handler 或无 `nativeTools` 创建 `createComposition` 的全部非对拍单测。

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-p5-cleanup\plan\PLAN.md`
- Relevant files:
  - `D:\workspace\waw\tui\src\agent\tools\desktop\register.ts` (lines 1-266 — **WIP WARNING: preserve `registerDesktopDocumentTools` untouched!**)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\alignment.test.ts` (lines 1-548)
  - `D:\workspace\waw\tui\test\skill-read-cli.test.ts` (lines 1-96)
  - `D:\workspace\waw\tui\test\skill-market-tools.test.ts` (lines 1-125, 270-360)
  - `D:\workspace\waw\tui\src\plugins\runner.test.ts` (lines 195-450)
  - `D:\workspace\waw\tui\src\plugins\goal\index.test.ts` (lines 1-150)
  - `D:\workspace\waw\tui\test\plugin-e2e.test.ts` (lines 70-230)
  - `D:\workspace\waw\tui\src\plugins\plan\nudge.test.ts`, `stages.test.ts`, `tools.test.ts`
  - `D:\workspace\waw\tui\src\plugins\spec\tools.test.ts`

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `D:\workspace\waw\tui\src\agent\tools\desktop\register.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\alignment.test.ts`
  - `D:\workspace\waw\tui\test\skill-read-cli.test.ts`
  - `D:\workspace\waw\tui\test\skill-market-tools.test.ts`
  - `D:\workspace\waw\tui\src\plugins\runner.test.ts`
  - `D:\workspace\waw\tui\src\plugins\goal\index.test.ts`
  - `D:\workspace\waw\tui\test\plugin-e2e.test.ts`
  - `D:\workspace\waw\tui\src\plugins\plan\nudge.test.ts`
  - `D:\workspace\waw\tui\src\plugins\plan\stages.test.ts`
  - `D:\workspace\waw\tui\src\plugins\plan\tools.test.ts`
  - `D:\workspace\waw\tui\src\plugins\spec\tools.test.ts`
- Forbidden / Non-goals:
  - **CRITICAL WIP WARNING**: In `register.ts`, do NOT touch `registerDesktopDocumentTools(registry, ports)` or its import line!
  - Do NOT delete or modify `tui/test/skill-read.test.ts` (tests `plugin-hub/skill-book/read.ts`).
  - Do NOT modify `tui/src/agent/composition.ts` or any `desktop-ports/*.ts` WIP file.
  - Do NOT modify any `tui/test/native-*.test.ts` (owned by T006/T007).
  - Do NOT run `git commit`, `git push`, or alter remotes.

## Implementation Steps

1. **`desktop/register.ts`**：
   - 从 `./bdy.js` 导入 `bdyConfirmGate`；
   - 向 `applyNativeToolRuntime` 传入第 6 个参数 `beforeCall`：当 `name === 'bdy::rm' || name === 'bdy::cp' || name === 'bdy::mv'` 时调用 `bdyConfirmGate(name, args, ctx, ports.bdy)`；
   - 保持 `registerDesktopDocumentTools` 及所有其他注册/事件回放逻辑原样不动。
2. **直接调 `createComposition` 且执行 62 个工具的集成单测**：
   - `desktop/alignment.test.ts`、`test/skill-read-cli.test.ts`、`plugins/runner.test.ts`、`plugins/goal/index.test.ts`、`test/plugin-e2e.test.ts`：
     - 引入 `WawTools, resolveWawToolsBinary`（来自 `host/native-tools/waw-tools.js`）；在 `beforeAll`/`afterAll`（或 `setup()` 清理回调）创建并 `close()` `WawTools` 实例，传入 `createComposition(cfg, { ..., nativeTools })`；
     - 对真正执行 Rust 工具的测试块（如 `alignment.test.ts` 执行层、`skill-read-cli.test.ts`、`runner.test.ts` 中 `mem::*`/`cmd::plan::*`、`goal/index.test.ts` 中 `cmd::goal::control`、`plugin-e2e.test.ts` 中 `misc::echo`）在无 binary 时使用 `skipIf(!binary)`，schema/definition/module 元数据断言保持无条件运行。
3. **`test/skill-market-tools.test.ts`**：
   - 在 `describe('plugin::list / plugin::uninstall / skill::read')` 中对 `skill::read` 用例通过 `applyNativeToolRuntime` + `WawTools`（`skipIf(!binary)`）注入 `skillsDir` / `skill` / `available` 执行 `skill::read`（同时保留一条验证未包装时返回 `rustOnlyResult` 的断言，或通过 `applyNativeToolRuntime` 完整测试读写/禁用/未知书）。
4. **`plugins/plan/{nudge,stages,tools}.test.ts`**：
   - `nudge.test.ts`：第 70 行改为直接 `await createPlanService(dir).create({ objective: 'x' })`，不再通过 `planTools` 建计划。
   - `stages.test.ts`：将测试 `createPlanService` + `summaryForModel` 的 `setup()` 改为直接调用 `service.create` / `service.updateTodo` + `summaryForModel`（保留全部 stage/weight/skill 断言）。
   - `tools.test.ts`：保留服务层不变量测试（调 `createPlanService` + `setStatus` 或经 `WawTools` 调用 `cmd::plan::update`），并断言直接调用 `planTools(service)` handler 返回 `isError: true` 的 Rust-only 错误。
5. **`plugins/spec/tools.test.ts`**：
   - 将本机工作区通过 `specTools` 测试 `createSpecService` 的用例拆至/核对 `spec/service.test.ts`（或保留在远端会话 `setSessionWorkspace('s1', { kind: 'remote', sshHost: 'h', root })` 下测试 `specTools` 完整流程！），并显式断言非远端直接调用 `specTools` handler 返回 `isError: true` 的 Rust-only 错误，清理 `afterEach(() => clearSessionWorkspaces())`。

## Verification Gate

- `pnpm.cmd --filter @waw/tui exec vitest run src/agent/tools/desktop/alignment.test.ts test/skill-read-cli.test.ts test/skill-market-tools.test.ts src/plugins/runner.test.ts src/plugins/goal/index.test.ts test/plugin-e2e.test.ts src/plugins/plan/nudge.test.ts src/plugins/plan/stages.test.ts src/plugins/plan/tools.test.ts src/plugins/spec/tools.test.ts test/skill-read.test.ts test/tool-catalog.snapshot.test.ts` -> expected: exit `0`

## Blocker Policy

If blocked by missing dependencies, permissions, ambiguity, or failures outside owned paths, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths (or `none`)
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
