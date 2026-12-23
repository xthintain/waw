# T007: Convert plugin parity tests to direct Rust contract tests

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `T005`

## Goal

将依赖已掏空插件 TS handler 的 6 个插件对拍测试转换为直接针对 `waw-tools` 的 Rust 契约/金样/落盘测试，完整保留全部 CRUD、状态机、方法书、投影与并发锁断言。

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-p5-cleanup\plan\PLAN.md`
- Relevant files:
  - `D:\workspace\waw\tui\test\native-github-inspect-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-github-search-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-memory-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-goal-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-plan-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-spec-parity.test.ts`

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `D:\workspace\waw\tui\test\native-github-inspect-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-github-search-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-memory-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-goal-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-plan-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-spec-parity.test.ts`
- Forbidden / Non-goals:
  - Do NOT modify production source files or desktop parity tests (owned by T006).
  - Do NOT remove assertions on disk bytes, `.edited/SKILL.md`, corrupt JSONL/JSON quarantine, concurrency locks, or `emitNativePlan`.
  - Do NOT run `git commit`, `git push`, or alter remotes.

## Implementation Steps

1. **`native-github-inspect-parity.test.ts`**：移除 `inspectGithubRepo` TS 对比，改为直接对本地 mock HTTP server 下 `client.call('github::inspect', ...)` 的结构、README 清洗、MCP 提示、subdir、404/500、URL 与 `configDir` token 断言。
2. **`native-github-search-parity.test.ts`**：移除 `searchGithubDiscover` TS 对比，改为直接对本地 mock HTTP server 下 `client.call('github::search', ...)` 的多路 lanes、中文扩展、拼写纠错、排序分数、限速头、空结果与投影字段断言。
3. **`native-memory-parity.test.ts`**：移除 `registerMemoryTools` TS 对比，直接测 `client.call('mem::*', ...)` 完整 CRUD/search/open 序列、重复去重、缺失实体错误、legacy `memory.json` 导入、corrupt JSONL 跳过及精确 `memory.jsonl` 行格式。
4. **`native-goal-parity.test.ts`**：移除 `goalTools` TS 对比，直接测 `client.call('cmd::goal::*', ...)` 完整状态机、首次 seed、超长目标拒绝、cleared 读取、`remainingTokens`、`.waw/goals/<session>.json` 落盘结构与多客户端并发锁。
5. **`native-plan-parity.test.ts`**：移除 `planTools` TS handler 对比（可保留 `summaryForModel` 纯函数断言或直接结构断言），直接测全部 7 个 `cmd::plan::*` Rust 工具、`featureSteps` 注入、嵌套分组提升、done 门禁、`.waw/plans/<session>.json` + `<planDir>/{meta,todos}.json` 落盘及 `emitNativePlan` 事件/快照回放。
6. **`native-spec-parity.test.ts`**：移除 `specTools` TS handler 对比（可保留 `SPEC_BOOK_BY_TOOL` 常量覆盖校验），直接测全部 17 个 `spec::*` Rust 工具、`specs/<NNN>-<slug>/` + `.specify/` 落盘、分节锚点读写、UTF-16 切片、`contracts`/`tasks`/`implement`/`analyze` 与 `.edited/SKILL.md` 双块返回。

## Verification Gate

- `pnpm.cmd --filter @waw/tui exec vitest run test/native-github-inspect-parity.test.ts test/native-github-search-parity.test.ts test/native-memory-parity.test.ts test/native-goal-parity.test.ts test/native-plan-parity.test.ts test/native-spec-parity.test.ts` -> expected: exit `0`

## Blocker Policy

If blocked by missing dependencies, permissions, ambiguity, or failures outside owned paths, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths (or `none`)
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
