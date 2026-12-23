# T008: Update documentation & run full P5 verification suite

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `T006, T007`

## Goal

更新项目文档以准确反映 P5 Rust-only 收口状态（移除 `WAW_TOOL_RUNTIME=ts|shadow` 描述、更新保留边界与死文件清理结果），并执行全量 `@waw/tui` 测试、类型检查、边界门禁与 Rust 测试。

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-p5-cleanup\plan\PLAN.md`
- Relevant files:
  - `D:\workspace\waw\AGENTS.md` (lines 45-52)
  - `D:\workspace\waw\CLAUDE.md` (lines 52-55)
  - `D:\workspace\waw\docs\tui.md` (lines 818-825)
  - `D:\workspace\waw\docs\architecture.md` (lines 70-100)
  - `D:\workspace\waw\docs\plans\2026-12-12-rust-tool-runtime.md` (status & P5 section)
  - `D:\workspace\waw\tui\skills\waw-plugins\SKILL.md` (line 97: remove stale `skill-read.ts` reference)

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `D:\workspace\waw\AGENTS.md`
  - `D:\workspace\waw\CLAUDE.md`
  - `D:\workspace\waw\docs\tui.md`
  - `D:\workspace\waw\docs\architecture.md`
  - `D:\workspace\waw\docs\plans\2026-12-12-rust-tool-runtime.md`
  - `D:\workspace\waw\tui\skills\waw-plugins\SKILL.md`
- Forbidden / Non-goals:
  - Do NOT modify any TypeScript/Rust/Go source or test files.
  - Do NOT touch unrelated sections of `AGENTS.md`, `CLAUDE.md`, `docs/architecture.md`, or `docs/tui.md`.
  - Do NOT run `git commit`, `git push`, or alter remotes.

## Implementation Steps

1. **`AGENTS.md` & `CLAUDE.md`**：
   - 将「Rust 工具运行时（waw-tools，渐进迁移）」与 `CLAUDE.md` 组件表更新为 P5 Rust-only 状态：
     - 说明 62 个已迁工具为 Rust-only（无 `WAW_TOOL_RUNTIME=ts|shadow` 运行时切换，缺失二进制时 fail-closed 返回明确错误；`kernelFeed` 为 CLI / host 统一注入 `WawTools`）；
     - 保留明确例外说明：远端工作区 `fs::*`/`cmd::apply_patch` 经 `remote/adapters.ts`、`spec::*` 经 `fallbackTs` -> `remoteSpecIo`、`code::syntax` 对 Lua 经 `NATIVE_SYNTAX_FALLBACK` 走 `luaparse`、`shell::exec` 原生 job 仅 POSIX + Windows 走 `shell-exec.ts`、`bdy::{rm,cp,mv}` HITL 确认在 TS。
2. **`docs/tui.md` & `docs/architecture.md`**：
   - 更新 `docs/tui.md` 第 818-825 行的 `WAW_TOOL_RUNTIME=ts|shadow` 陈旧描述为 Rust-only 收口现状（保留 `bdy-core` 在 `waw-tools` 单宿主说明）。
   - 在 `docs/architecture.md` §2.1 补充/对齐 `native/waw-tools` sidecar 执行层边界（与 `apply-patch-text.ts` 保留用于 `remote/adapters.ts` 的说明）。
3. **`docs/plans/2026-12-12-rust-tool-runtime.md`**：
   - 更新顶部状态为 **P0–P3 & P5 Rust-only 收口全部完成**，新增 `## 13. P5 收口记录` 简述 62 个工具 Rust-only、死文件删除、`WAW_TOOL_RUNTIME=ts|shadow` 移除与对拍测试转契约测试。
4. **`tui/skills/waw-plugins/SKILL.md`**：
   - 第 97 行移除已删除的 `tui/src/agent/tools/skill-read.ts`（`skill::read` 定义现位于 `tui/src/agent/tools/desktop/skill.ts`）。
5. **运行完整验收门禁**（逐条执行并记录真实输出）。

## Verification Gate

- `pnpm.cmd --filter @waw/tui exec vitest run test/tool-catalog.snapshot.test.ts` -> expected: exit `0`
- `pnpm.cmd --filter @waw/tui test` -> expected: exit `0`
- `pnpm.cmd --filter @waw/tui typecheck` -> expected: exit `0`
- `pnpm.cmd lint` -> expected: exit `0`（含 `node scripts/check-boundaries.mjs` 0 error）
- `pnpm.cmd test:waw-tools` -> expected: exit `0`

## Blocker Policy

If blocked by missing dependencies, permissions, ambiguity, or failures outside owned paths, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths (or `none`)
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
