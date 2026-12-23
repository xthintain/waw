# T006: Convert desktop parity tests & verify `native-wiring.test.ts`

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `T005`

## Goal

将依赖已掏空 TS handler 的 8 个桌面工具对拍测试与 `native-wiring.test.ts` 转换为直接针对 `waw-tools` 的 Rust 契约/金样/回归测试，完整保留全部边界、SSRF、编码、符号链接与 HITL/路由断言。

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-p5-cleanup\plan\PLAN.md`
- Relevant files:
  - `D:\workspace\waw\tui\test\native-tools-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-skill-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-code-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-syntax-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-web-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-patch-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-sandbox-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-bdy-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-wiring.test.ts`

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `D:\workspace\waw\tui\test\native-tools-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-skill-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-code-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-syntax-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-web-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-patch-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-sandbox-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-bdy-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-wiring.test.ts`
- Forbidden / Non-goals:
  - Do NOT delete any behavior/edge-case test coverage (SSRF hosts, Win32 reserved names, symlink escape, CRLF/UTF-16/GB18030, cancellation, Lua fallback, `fallbackTs`, `edits` ledger).
  - Do NOT modify production source files or plugin parity tests (owned by T007).
  - Do NOT run `git commit`, `git push`, or alter remotes.

## Implementation Steps

1. **`native-tools-parity.test.ts`**：移除 `registerDesktopFsTools` / `registerDesktopMiscTools` 的 TS 双跑对比，改为对 `client.call(...)` 的直接契约与边界断言（保留 `misc::{echo,calc}` 除零/非法操作符/浮点精度、`fs::*` 读写/分段行号/`includeHidden`/mkdir/move/remove 非空拒删/越界/Win32 保留设备名全部断言）。
2. **`native-skill-parity.test.ts`**：移除 `skill-read.ts` 导入，改为直接测 `client.call('skill::read', ...)` 的 `.edited/SKILL.md` 覆盖、nested `references/forms.md`、UTF-16 截断、Win32 保留名拒绝、越界/禁用/未知 book 错误及 symlink/junction 逃逸拒绝。
3. **`native-code-parity.test.ts`**：移除 `registerDesktopCodeTools` 的 TS 对比，直接测 `client.call('code::map', ...)` 与 fake `CODEMAP_BIN` 的 argv、ANSI/CLIXML 清洗、UTF-16 截断、非零退出、非法 action、`importers` 缺 `file` 与取消超时。
4. **`native-syntax-parity.test.ts`**：非 Lua 用例（10 种语言/扩展名、强制语言、目录排除、40 文件截断、无支持文件、路径围栏）转为直接断言 `client.call('code::syntax', ...)` 的 JSON 结果；**保留**通过 `applyNativeToolRuntime(registry, client!, ...)` 调用 `lua.lua` 触发 `NATIVE_SYNTAX_FALLBACK` 回退到 `desktop/code.ts` `luaparse` 的完整端到端用例（清理死 `WAW_TOOL_RUNTIME = 'rust'`）。
5. **`native-web-parity.test.ts`**：移除 `registerDesktopWebTools` 的 TS 对比，直接断言 `client.call('web::fetch' | 'web::search', ...)`（含 fake curl、2000 字符截断、live loopback、SearXNG 结果/无结果/500/abort），并**补齐并入**原 `web-url.test.ts` 中的全部 SSRF 用例（`0177.0.0.1`、`0.0.0.0`、`[::]`、`[fd12:3456::1]`、`[::ffff:192.168.0.1]`、`printer.local`、`api.internal`、`WAW_ALLOW_PRIVATE_FETCH`）。
6. **`native-patch-parity.test.ts`**：移除 `registerDesktopFsTools` 的 TS 对比，直接测 `client.call('cmd::apply_patch', ...)`（及经 `applyNativeToolRuntime` 验证 `edits` ledger），保留 Codex 增删改、CRLF、BOM/UTF-16、GB18030 拒绝、unified diff、`-p0`、越界与歧义上下文、磁盘字节快照断言。
7. **`native-sandbox-parity.test.ts`**：移除 `registerDesktopSandboxTools` 的 TS 对比，直接用 fake docker 验证 `client.call('sandbox::envd', ...)` 全部子命令与错误 JSON。
8. **`native-bdy-parity.test.ts` & `native-wiring.test.ts`**：检查并移除 `native-wiring.test.ts` 中过时的 `WAW_TOOL_RUNTIME` 设置（验证 `fallbackTs: true`、composition wiring、dual-session `plan_updated`/`goal_updated`、`__templatesDir`、`nativeShell` 全部通过）。

## Verification Gate

- `pnpm.cmd --filter @waw/tui exec vitest run test/native-tools-parity.test.ts test/native-skill-parity.test.ts test/native-code-parity.test.ts test/native-syntax-parity.test.ts test/native-web-parity.test.ts test/native-patch-parity.test.ts test/native-sandbox-parity.test.ts test/native-bdy-parity.test.ts test/native-wiring.test.ts` -> expected: exit `0`

## Blocker Policy

If blocked by missing dependencies, permissions, ambiguity, or failures outside owned paths, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths (or `none`)
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
