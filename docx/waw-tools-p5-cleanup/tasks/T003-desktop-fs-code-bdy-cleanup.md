# T003: Desktop `fs`, `code`, and `bdy` tool families cleanup

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `T001`

## Goal

掏空桌面端 `fs`（7 个 `fs::*` + `cmd::apply_patch`）、`code::map` 的本机 TS 执行体；收口 `code::syntax` 仅保留 Lua (`luaparse`) 回退；并在 `desktop/bdy.ts` 中提取 `bdyConfirmGate` HITL 门禁以替代纯 TS 执行体。

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-p5-cleanup\plan\PLAN.md`
- Relevant files:
  - `D:\workspace\waw\tui\src\agent\tools\desktop\fs.ts` (lines 1-408)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\code.ts` (lines 1-323)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\code.test.ts` (lines 1-33)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\bdy.ts` (lines 1-347)
  - `D:\workspace\waw\tui\src\agent\tools\desktop\bdy.test.ts` (lines 1-234)
  - `D:\workspace\waw\tui\src\agent\syntax-check-engine.ts` (PRESERVE_LIVE — used by `plugins/hooks/engine.ts` & Lua fallback)

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `D:\workspace\waw\tui\src\agent\tools\desktop\fs.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\code.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\code.test.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\bdy.ts`
  - `D:\workspace\waw\tui\src\agent\tools\desktop\bdy.test.ts`
- Forbidden / Non-goals:
  - Do NOT delete or modify `tui/src/agent/tools/apply-patch-text.ts`, `patch-edits.ts`, `read-file-slice.ts`, `text-file-encoding.ts`, `resolve-path.ts`, `tui/src/agent/remote/*`, or `tui/src/agent/syntax-check-*.ts`.
  - Do NOT change any `ToolDefinition` field (`name`, `description`, `inputSchema`, `usage`, `source`, `scope`, `category`, `readOnly`).
  - Do NOT run `git commit`, `git push`, or alter remotes.

## Implementation Steps

1. **`desktop/fs.ts`**：
   - 删除本机 `node:fs/promises` / `git apply` / `applyCodexPatch` / `sliceReadFileContent` / `parsePatchFileEdits` 执行代码。
   - 保留 `registerDesktopFsTools(registry: ToolRegistry, _root?: DesktopRoot)` 签名及全部 8 个冻结 `ToolDefinition`（7 个 `fs::*` + `cmd::apply_patch`），handler 均改为 `rustOnlyHandler(name)`。（远端会话由 `composition.ts` `remote-routing` 在进入 handler 前拦截至 `remote/adapters.ts`。）
2. **`desktop/code.ts` & `desktop/code.test.ts`**：
   - 删除 `buildCodemapCommand`、`mergeExclude`、`CODEMAP_ACTIONS` 的 shell 执行逻辑（`CODEMAP_ACTIONS` 若 schema enum 需要则仅保留常量数组），`code::map` handler 改为 `rustOnlyHandler('code::map')`。
   - `code::syntax` 保留参数校验（`path` 必填、`language` 合法性）、`resolvePathAgainstRoots` 与 `collectSourceFiles`，并**仅对 `detected === 'lua'`（或 `forcedLang === 'lua'`）调用 `parseSourceInProcess({ lang: 'lua', file, text })`**；若收集到任何非 Lua 文件或 `forcedLang && forcedLang !== 'lua'`，返回 `rustOnlyResult('code::syntax')`。
   - 更新 `code.test.ts`：覆盖 `code::map` 返回 `rustOnlyResult`、非 Lua `.rs`/`.ts` 返回 `rustOnlyResult`、Lua `.lua` 正常通过 `luaparse` 解析并返回诊断结果。
3. **`desktop/bdy.ts` & `desktop/bdy.test.ts`**：
   - 保留 `BDY_TOOLS` 冻结定义、`netdiskErrorText`、`unavailable` 判断。
   - 将 `bdy::rm`、`bdy::cp`、`bdy::mv` 的 HITL 确认逻辑抽取为导出函数：
     `export async function bdyConfirmGate(name: string, args: Record<string, unknown>, ctx: ToolContext, bdy?: BdyNetdiskPort): Promise<CallToolResult | undefined>`
     （当 `!bdy` 或 `!bdy.available()` 时返回对应 `textResult(blocked, true)`；当需要确认且 `!ctx.confirmApproved` 时返回 `toolConfirmRequiredResult(...)`；若无需确认或已批准则返回 `undefined`；必填参数缺失时可继续在 Rust 或此处校验）。
   - `registerDesktopBdyTools` 的 handler 先执行 `const blocked = unavailable(def.name); if (blocked) return textResult(blocked, true)` 与 `const gated = await bdyConfirmGate(def.name, args, ctx, bdy); if (gated) return gated`，然后返回 `rustOnlyResult(def.name)`（不再直接调 `port.ls`/`search`/`mkdir`/`rm`/`cp`/`mv` 执行操作）。
   - 更新 `bdy.test.ts`：保留未接线 / `!available` / `netdiskErrorText` / `bdy::rm` 与 `bdy::cp`/`mv`（`home`、`overwrite`、冲突检测）HITL 确认测试；将原“直接调用 mock `port.ls/search/...` 执行”的断言更新为验证已批准/安全调用在无 native runtime 时返回 `rustOnlyResult`。

## Verification Gate

- `pnpm.cmd --filter @waw/tui exec vitest run src/agent/tools/desktop/code.test.ts src/agent/tools/desktop/bdy.test.ts test/tool-catalog.snapshot.test.ts src/agent/remote/adapters.test.ts` -> expected: exit `0`

## Blocker Policy

If blocked by missing dependencies, permissions, ambiguity, or failures outside owned paths, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths (or `none`)
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
