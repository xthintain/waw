# T004: Plugin tool families cleanup (`memory`, `github-discover`, `goal`, `plan`, `spec`)

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `T001`

## Goal

掏空内置插件侧 5 族已迁移工具（`mem::*`、`github::{search,inspect}`、`cmd::goal::*`、`cmd::plan::*`、本机 `spec::*`）的本机 TS 执行体，同时保留全部冻结 `ToolDefinition`、远端 `spec::*` 执行路径及 HTTP 路由/插件 API 依赖的 store 与 service。

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-p5-cleanup\plan\PLAN.md`
- Relevant files:
  - `D:\workspace\waw\tui\src\plugins\memory\tools.ts` (lines 1-481)
  - `D:\workspace\waw\tui\src\plugins\github-discover\index.ts` (lines 1-208)
  - `D:\workspace\waw\tui\src\plugins\goal\tools.ts` (lines 1-204)
  - `D:\workspace\waw\tui\src\plugins\plan\tools.ts` (lines 1-350)
  - `D:\workspace\waw\tui\src\plugins\spec\tools.ts` (lines 1-426)

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `D:\workspace\waw\tui\src\plugins\memory\tools.ts`
  - `D:\workspace\waw\tui\src\plugins\github-discover\index.ts`
  - `D:\workspace\waw\tui\src\plugins\goal\tools.ts`
  - `D:\workspace\waw\tui\src\plugins\plan\tools.ts`
  - `D:\workspace\waw\tui\src\plugins\spec\tools.ts`
- Forbidden / Non-goals:
  - Do NOT delete or modify `tui/src/github-discover/*`, `tui/src/plugins/goal/{index,store}.ts`, `tui/src/plugins/plan/{index,store,service,snapshot,mutations,stages,nudge,turn-start}.ts`, `tui/src/plugins/spec/{index,io,service,store,sections,templates,plan-steps}.ts`, or `tui/src/plugins/memory/index.ts`.
  - Do NOT change any `ToolDefinition` field or exported constant/type names (`MEMORY_TOOL_NAMES`, `GITHUB_DISCOVER_MODULE_ID`, `GITHUB_SEARCH_TOOL`, `GITHUB_INSPECT_TOOL`, `GOAL_TOOL_NAMES`, `GoalChange`, `PLAN_TOOL_NAMES`, `summaryForModel`, `SPEC_BOOK_BY_TOOL`, `SPEC_TOOL_NAMES`, `SpecToolDeps`, `SpecCapabilityTool`).
  - Do NOT run `git commit`, `git push`, or alter remotes.

## Implementation Steps

1. **`plugins/memory/tools.ts`**：
   - 删除 `loadGraph`、`loadLegacyGraph`、`saveGraph`、`Entity`/`Relation`/`Graph` 及 9 个本机 JSONL CRUD/search handler 实现；
   - 保留 `TOOLS` 数组（9 个冻结 `ToolDefinition`）、`MEMORY_TOOL_NAMES` 与 `registerMemoryTools(host: BundledHost, _configDir: string)`，每个工具注册 `rustOnlyHandler(def.name)`。
2. **`plugins/github-discover/index.ts`**：
   - 保留 `GITHUB_DISCOVER_MODULE_ID`、`GITHUB_SEARCH_TOOL`、`GITHUB_INSPECT_TOOL`、`searchDefinition`、`inspectDefinition`、`setDefaultGithubConfigDir(host.paths.configDir)`（供 HTTP 路由/插件使用）及 `api.modules.declare(...)`；
   - 删除 `searchGithubDiscover`、`inspectGithubRepo`、`VALID_KINDS` 等工具执行体，将 `searchHandler` / `inspectHandler` 替换为 `rustOnlyHandler(GITHUB_SEARCH_TOOL)` / `rustOnlyHandler(GITHUB_INSPECT_TOOL)`。
3. **`plugins/goal/tools.ts`**：
   - 保留 `GOAL_TOOL_NAMES`、`GoalChange` 类型、`goalTools(_workspaceRoot: string, _onChange?: GoalChange)` 签名与 3 个冻结 `ToolDefinition`，删除 `readGoal`/`writeGoal`/`withGoalLock` 执行体，handler 全部替换为 `rustOnlyHandler(name)`。
4. **`plugins/plan/tools.ts`**：
   - 保留 `PLAN_TOOL_NAMES`、`summaryForModel`（供测试与外部引用）与 `planTools(_service: PlanService)` 签名及 7 个冻结 `ToolDefinition`，删除 7 个 `service.*` 调用体，handler 全部替换为 `rustOnlyHandler(name)`。
5. **`plugins/spec/tools.ts`**：
   - 保留 `SPEC_BOOK_BY_TOOL`、`SpecCapabilityTool`、`SPEC_TOOL_NAMES`、`SpecToolDeps`、`specTools(deps)` 与全部 17 个冻结 `ToolDefinition`。
   - 每个 handler 入口检查 `getRemoteWorkspace(ctx.sessionId)`（来自 `../../agent/session-workspace.js`）：
     - 当**非远端**工作区（`!getRemoteWorkspace(ctx.sessionId)`）时，直接返回 `rustOnlyResult(name)`；
     - 当**为远端**工作区时，保持现有 `deps.serviceFor(ctx)`（即 `remoteSpecIo`）+ `withMethod` / `jsonResult` / `fail` 逻辑完整不变！

## Verification Gate

- `pnpm.cmd --filter @waw/tui exec vitest run test/tool-catalog.snapshot.test.ts src/agent/remote/composition.test.ts src/host/github-discover-routes.test.ts` -> expected: exit `0`
- `pnpm.cmd --filter @waw/tui typecheck` -> expected: errors (if any) strictly confined to downstream test files owned by T005–T007; zero errors in `src/plugins/{memory,github-discover,goal,plan,spec}` non-test files!

## Blocker Policy

If blocked by missing dependencies, permissions, ambiguity, or failures outside owned paths, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths (or `none`)
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
