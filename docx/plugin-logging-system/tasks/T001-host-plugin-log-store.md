# T001: 宿主端插件结构化日志仓库、脱敏与 JSONL 落盘

- **Mode**: `CREATE`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Wave**: `1`
- **Depends On**: `-`

## Goal

在 `tui/` 中新增 `tui/src/plugin/plugin-log.ts`，提供统一插件日志契约类型、敏感信息与 base64 data URL 脱敏、500 条有界内存环形缓冲区、以及 `<configDir>/logs/plugins.jsonl` 安全落盘（含体积上限轮转/截断、查询过滤、清空与 `try/catch` 容错）。

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Spec & Plan:
  - `/home/xthintain/gitRepo/waw/docx/plugin-logging-system/plan/SPEC.md`
  - `/home/xthintain/gitRepo/waw/docx/plugin-logging-system/plan/PLAN.md`
- Reference files (read-only):
  - `/home/xthintain/gitRepo/waw/tui/src/plugin/loader.ts`
  - `/home/xthintain/gitRepo/waw/tui/src/host/session.ts`

## Owned Paths (Strict Scope)

- Allowed to create / modify:
  - `/home/xthintain/gitRepo/waw/tui/src/plugin/plugin-log.ts` (new)
  - `/home/xthintain/gitRepo/waw/tui/test/plugin-log.test.ts` (new)
- Forbidden / Non-goals:
  - **禁止**修改 `tui/src/feed/feed.ts`（尤其不要动第 57 行的 `DocumentPort` 既有错误）。
  - **禁止**修改 `tui/src/plugin/loader.ts`、`tui/src/host/session.ts`、`tui/src/host/plugin-routes.ts`（归属 `T003`）。
  - **禁止**修改 `desktop/` 下任何文件或 `packages/shared-types/`；**禁止**运行 `git commit` / `git push`。

## Preserved Invariants & Redaction Constraints

- 契约常量与字段名必须与桌面端 `plugin-log-store.ts` 保持逐字一致（供 `T006` 契约测试核验）：
  - `PLUGIN_LOG_SIDES = ['host', 'ui'] as const`
  - `PLUGIN_LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const`
  - `PLUGIN_LOG_STAGES = ['discover', 'fetch', 'resolve', 'import', 'eval', 'mount', 'extras', 'control', 'runtime', 'unload'] as const`
  - `PluginLogEntry`: `id`, `ts` (epoch ms `number`), `side`, `level`, `stage`, `plugin?`, `message`, `detail?`, `durationMs?`
- 脱敏规则（写入前必经 `sanitizePluginLogText` / `sanitizePluginLogEntry`）：
  - `X-WAW-Token`、`Authorization`、`Bearer <token>`、`token=<val>`、`apiKey=<val>` / `api_key=<val>`、`sk-[A-Za-z0-9_-]{12,}` → 替换为 `[REDACTED]`（保留字段名，抹掉凭据值）；
  - `data:[a-z0-9.+/-]+;base64,[A-Za-z0-9+/=]+`（大小写不敏感，覆盖 `data:image/...;base64,...`） → 替换为 `[redacted-data-url; len=<原长度>]`；
  - `message` 上限 500 字符、`detail` 上限 4000 字符（超出截断并附 `…[truncated]`）。
- 所有文件系统操作（`mkdirSync`、`statSync`、`readFileSync`、`appendFileSync`、`renameSync`、`writeFileSync`、`unlinkSync`）必须包裹在 `try/catch` 内，任何 I/O 报错不得向外抛出异常。

## Implementation Steps

1. **创建 `/home/xthintain/gitRepo/waw/tui/src/plugin/plugin-log.ts`**：
   - 导出字面量数组与类型：
     - `PLUGIN_LOG_CAPACITY = 500`
     - `PLUGIN_LOG_MAX_BYTES = 512 * 1024`
     - `PLUGIN_LOG_SIDES`, `PluginLogSide`
     - `PLUGIN_LOG_LEVELS`, `PluginLogLevel`
     - `PLUGIN_LOG_STAGES`, `PluginLogStage`
     - `PluginLogEntry`, `PluginLogInput`（`id?`, `ts?: number | string`, `side`, `level`, `stage`, `plugin?`, `message`, `detail?`, `durationMs?`）, `PluginLogFilter`（`side?`, `level?`, `plugin?`, `stage?`, `limit?`）, `PluginLogger`（`log(input: Omit<PluginLogInput, 'side'> & { side?: PluginLogSide }): PluginLogEntry`）, `PluginLogStore`（`log`, `ingest`, `query`, `clear`, `size`）。
   - 实现 `normalizeTimestamp(ts?: number | string): number`：支持有限正数 epoch ms 或 ISO 字符串（`Date.parse`），无效时回退 `Date.now()`。
   - 实现 `sanitizePluginLogText(raw: string): string` 与 `clipText(text: string, maxLen: number): string`。
   - 实现 `sanitizePluginLogEntry(input: PluginLogInput, fallbackId: string): PluginLogEntry`：规范化 `id`、`ts`、`side`、`level`、`stage`、可选 `plugin`（去首尾空白，空串省略）、`message`（脱敏+<=500）、可选 `detail`（脱敏+<=4000）、可选有限非负 `durationMs`（`Math.round` 或保留整数 ms）。
   - 实现 `createPluginLogStore(opts?: { capacity?: number; filePath?: string; maxBytes?: number }): PluginLogStore`：
     - 内存环形数组 `entries: PluginLogEntry[]`（上限 `capacity`，默认 500）。
     - 若配置 `filePath`：
       - 初始化时在 `try/catch` 内尝试读取既有 JSONL 尾部最多 `capacity` 条有效记录并填充缓冲区（跳过空行与损坏 JSON）；
       - 每次 `log` / `ingest` 追加写入一行 `${JSON.stringify(entry)}\n` 前先检查文件大小，若 `size >= maxBytes` 则在 `try/catch` 内执行单份滚动（例如将当前文件 `renameSync` 为 `${filePath}.1` 或截断重写为内存中最近记录），确保磁盘占用受控；
       - `clear()` 清空内存数组，并在 `try/catch` 内将 `filePath`（及 `${filePath}.1` 如存在）安全截断/删除。
     - `query(filter?)`：按 `side`、`level`、`stage`、`plugin`（不区分大小写子串匹配）过滤，若有 `limit`（夹在 `1..capacity`），取最新的 `limit` 条（保持时间升序返回）。
     - `log(input)` 默认补 `side: input.side ?? 'host'`；`ingest(input)` 用于接收外部上报（如 `POST /plugin-logs`），默认补 `side: input.side ?? 'ui'` 并同样强制脱敏、写入内存与 JSONL。
2. **创建 `/home/xthintain/gitRepo/waw/tui/test/plugin-log.test.ts`**：
   - 验证超过 500 条（或自定义 `capacity: 5`）时正确淘汰最旧条目、保留最新条目；
   - 验证 `sanitizePluginLogText` / `sanitizePluginLogEntry` 正确抹掉 `X-WAW-Token`、`Authorization: Bearer ...`、`?token=abc`、`sk-...` 与 `data:image/png;base64,...`，并对超长 `message`/`detail` 截断；
   - 验证 `query({ side, level, plugin, stage, limit })` 过滤与切片顺序；
   - 验证 JSONL 持久化：写入文件 → 重新创建同 `filePath` 的 store 能回填历史条目 → 超过 `maxBytes` 触发安全轮转不报错 → `clear()` 清空内存与文件；
   - 验证当 `filePath` 指向不可写路径（如已存在同名目录）时 `log()` 与 `clear()` 不抛异常、内存缓冲区仍正常工作。

## Verification Gate

- `pnpm --filter @waw/tui exec vitest run test/plugin-log.test.ts` -> expected: exit `0`，所有用例通过。
- `pnpm lint` -> expected: exit `0`。

## Blocker Policy

如测试工具链因环境缺失无法启动，立即停止并返回 `STATUS: BLOCKED` 及完整输出。

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
