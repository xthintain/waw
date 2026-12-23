# T002: Desktop simple tool families cleanup (`misc`, `skill`, `web`, `sandbox`, `browser-ui-llm`)

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `T001`

## Goal

掏空桌面端简单迁移工具族（`misc`、`skill`、`web`、`sandbox::envd`、`llm::list_models`）的本机 TS 执行体并删除零调用方死文件（`skill-read.ts`、`web-url.ts`、`web-url.test.ts`），同时保持冻结 `ToolDefinition` 与同文件未迁移工具完好。

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-p5-cleanup\plan\PLAN.md`
- Relevant files:
  - `D:\workspace\waw\tui\src\agent\tools\desktop\misc.ts` (lines 1-67)
  - `D:\workspace\waw\tui\src\agent\tools\echo.ts` (PRESERVE_LIVE — referenced by `runner.test.ts`, `hard-limit.test.ts`, `runner-queued-attachments.test.ts`)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\skill.ts` (lines 1-17)
  - `D:\workspace\waw\tui\src\agent\tools\skill-read.ts` (lines 1-120 — DELETE)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\web.ts` (lines 1-118)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\web-url.ts` (lines 1-193 — DELETE)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\web-url.test.ts` (lines 1-167 — DELETE)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\sandbox.ts` (lines 1-174)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\browser-ui-llm.ts` (lines 1-128)

## Owned Paths (Strict Scope)

- Allowed to modify / delete:
  - `D:\workspace\waw\tui\src\agent\tools\desktop\misc.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\skill.ts`
  - `D:\workspace\waw\tui\src\agent\tools\skill-read.ts` (DELETE)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\web.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\web-url.ts` (DELETE)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\web-url.test.ts` (DELETE)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\sandbox.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\browser-ui-llm.ts`
- Forbidden / Non-goals:
  - Do NOT delete or modify `tui/src/agent/tools/echo.ts` or `tui/test/skill-read.test.ts` (tests `plugin-hub/skill-book/read.ts`).
  - Do NOT modify `ask-human.ts`, `sandbox::e2b`, or `browser_use`.
  - Do NOT change any `ToolDefinition` field (`name`, `description`, `inputSchema`, `usage`, `source`, `scope`, `category`, `readOnly`).
  - Do NOT run `git commit`, `git push`, or alter remotes.

## Implementation Steps

1. **`desktop/misc.ts`**：
   - 将 `misc::echo` 注册改为 `registry.upsert(echoDefinition, rustOnlyHandler('misc::echo'))`（从 `../echo.js` 仅导入 `echoDefinition`；不得修改 `echo.ts`）。
   - 保留 `registerAskHumanTool(registry)` 原样不动。
   - 保留 `misc::calc` 与 `misc::now` 的冻结 `ToolDefinition`，handler 改为 `rustOnlyHandler('misc::calc')` 与 `rustOnlyHandler('misc::now')`。
2. **`desktop/skill.ts` & 删除 `skill-read.ts`**：
   - 将 `skill-read.ts` 中的 `SKILL_READ_TOOL` 与 `SKILL_READ_DEF` 逐字迁入 `desktop/skill.ts`（注意保留函数签名 `registerDesktopSkillTools(registry: ToolRegistry, _ports?: DesktopToolPorts)` 兼容现有调用方），handler 改为 `rustOnlyHandler(SKILL_READ_TOOL)`。
   - 删除 `tui/src/agent/tools/skill-read.ts`。
3. **`desktop/web.ts` & 删除 `web-url.ts` / `web-url.test.ts`**：
   - 在 `desktop/web.ts` 中删除 `curlBinary`/`runShell`/`searxngBaseUrl`/`web-url` 相关执行逻辑与导入，保留 `web::fetch` 与 `web::search` 的冻结 `ToolDefinition`，handler 改为 `rustOnlyHandler('web::fetch')` 与 `rustOnlyHandler('web::search')`（保留 `registerDesktopWebTools(registry: ToolRegistry, _root?: DesktopRoot)` 参数签名兼容 `register.ts`）。
   - 删除 `tui/src/agent/tools/desktop/web-url.ts` 与 `tui/src/agent/tools/desktop/web-url.test.ts`。
4. **`desktop/sandbox.ts`**：
   - 保留 `ENVD_ACTIONS` 与 `sandbox::envd` 冻结 `ToolDefinition`，删除 `docker` CLI 执行体，handler 改为 `rustOnlyHandler('sandbox::envd')`。
   - 保留 `E2B_ACTIONS` 与 `sandbox::e2b` 原样不动；保留 `registerDesktopSandboxTools(registry: ToolRegistry, _root?: DesktopRoot)` 签名。
5. **`desktop/browser-ui-llm.ts`**：
   - 保留 `browser_use` 完整实现与 `registerDesktopBrowserUiLlmTools(registry, ports)` 签名不变。
   - 保留 `llm::list_models` 冻结 `ToolDefinition`，handler 改为 `rustOnlyHandler('llm::list_models')`。

## Verification Gate

- `pnpm.cmd --filter @waw/tui exec vitest run test/tool-catalog.snapshot.test.ts src/agent/tools/desktop/register.test.ts src/agent/tools/desktop/browser-ui-llm.test.ts` -> expected: exit `0`
- `Test-Path D:\workspace\waw\tui\src\agent\tools\skill-read.ts; Test-Path D:\workspace\waw\tui\src\agent\tools\desktop\web-url.ts; Test-Path D:\workspace\waw\tui\src\agent\tools\desktop\web-url.test.ts` -> expected: all `False`

## Blocker Policy

If blocked by missing dependencies, permissions, ambiguity, or failures outside owned paths, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths (or `none`)
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
