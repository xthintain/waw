# T002: 桌面端插件日志 Store、纯工具库与 Host API 客户端

- **Mode**: `CREATE / EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Wave**: `1`
- **Depends On**: `-`

## Goal

实现桌面 UI 端的有界结构化日志 Store（`plugin-log-store.ts`，兼容 `useSyncExternalStore`、`console` 镜像、脱敏与异步 reporter 注入）、纯数据合并/筛选/格式化工具（`lib/plugin-logs.ts`），并在 `agent/tui-host-api/plugins.ts` 补齐 `tuiFetchPluginLogs`、`tuiPostPluginLog`、`tuiClearPluginLogs`。

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Spec & Plan:
  - `/home/xthintain/gitRepo/waw/docx/plugin-logging-system/plan/SPEC.md`
  - `/home/xthintain/gitRepo/waw/docx/plugin-logging-system/plan/PLAN.md`
- Relevant files:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/agent/tui-host-api/plugins.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/agent/tui-host-api/index.ts` (already does `export * from './plugins'`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/agent/tui-host-transport.ts` (`getTuiHostBase`, `hostAuthHeaders`, `timeoutSignal`)

## Owned Paths (Strict Scope)

- Allowed to create / modify:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugin/plugin-log-store.ts` (new)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/lib/plugin-logs.ts` (new)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/agent/tui-host-api/plugins.ts` (modify)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugin/plugin-log-store.test.ts` (new)
- Forbidden / Non-goals:
  - **禁止**修改 `tui/` 下任何文件；**禁止**在 `desktop/` 内直接 `import` `tui/` 源码。
  - **禁止**在 `T002` 创建 `plugin-log-contract.test.ts`（归属 `T006`，在 `T001` 完成后运行）。
  - **禁止**在 `tuiPostPluginLog` 内调用 `logPlugin`（防止上报失败引起无限递归）。
  - **禁止**运行 `git commit` / `git push`。

## Preserved Invariants & Redaction Constraints

- **契约同构**：`plugin-log-store.ts` 导出的 `PLUGIN_LOG_SIDES`、`PLUGIN_LOG_LEVELS`、`PLUGIN_LOG_STAGES`、`PluginLogEntry` 必须与 `SPEC.md` §2 完全一致。
- **`useSyncExternalStore` 不变量**：`getPluginLogs()` 必须返回**稳定引用的不可变数组快照**，仅在写入或清空日志时生成新数组引用。
- **防循环报错**：`tuiPostPluginLog` 使用原生 `fetch` + `hostAuthHeaders()` + `timeoutSignal(3_000)`，任何 HTTP 非 2xx 或网络异常仅 `return false`，绝不写入 `logPlugin` 或抛出未捕获 rejection。
- **脱敏**：与宿主同口径抹除 `X-WAW-Token`、`Authorization`、`Bearer ...`、`?token=` / `apiKey=` / `sk-...` 与 `data:...;base64,...`，并截断超长 `message`（500）/ `detail`（4000）。

## Implementation Steps

1. **创建 `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugin/plugin-log-store.ts`**：
   - 定义与 `SPEC.md` 一致的常量与类型：`PLUGIN_LOG_CAPACITY = 500`、`PLUGIN_LOG_SIDES`、`PLUGIN_LOG_LEVELS`、`PLUGIN_LOG_STAGES`、`PluginLogSide`、`PluginLogLevel`、`PluginLogStage`、`PluginLogEntry`、`PluginLogInput`。
   - 实现 `sanitizePluginLogText(text: string): string` 与 `sanitizePluginLogEntry`（脱敏 + 长度截断）。
   - 维护环形缓冲区（上限 500 条）、不可变 `snapshot: PluginLogEntry[]`、`listeners: Set<() => void>`、以及可选 `reporter: ((entry: PluginLogEntry) => Promise<void> | void) | null` 与预绑定待冲刷队列 `pendingReport: PluginLogEntry[]`（上限 200 条，防止启动前堆积）。
   - 导出：
     - `getPluginLogs(): PluginLogEntry[]`
     - `subscribePluginLogs(listener: () => void): () => void`
     - `setPluginLogReporter(next: ((entry: PluginLogEntry) => Promise<void> | void) | null): void`（绑定新 reporter 时异步 fire-and-forget 冲刷 `pendingReport`，内部 `try/catch` / `.catch(() => {})` 吞掉上报异常）
     - `logPlugin(input: Omit<PluginLogInput, 'side'> & { side?: PluginLogSide }): PluginLogEntry`（生成唯一 `id` 如 `ui-${ts}-${++seq}`，写入缓冲区并更新 `snapshot`，按 level 镜像到 `console.debug/info/warn/error`（如 `[plugin:${entry.stage}]${entry.plugin ? ` [${entry.plugin}]` : ''} ${entry.message}`），异步触发 `reporter(entry)`或暂存`pendingReport`）
     - `clearPluginUiLogs(): void`（清空缓冲区、`pendingReport`，更新 `snapshot` 并通知监听者）
     - `resetPluginLogsForTest(): void`（清空并重置 `reporter = null`，专供单测 `afterEach` 使用）
2. **创建 `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/lib/plugin-logs.ts`**：
   - 纯函数，不依赖任何 React 组件或网络层：
     - `mergePluginLogs(hostLogs: readonly PluginLogEntry[], uiLogs: readonly PluginLogEntry[]): PluginLogEntry[]`：按 `id` 去重（若同 `id` 出现多次保留后者或保留更完整记录），按 `ts` 升序排序（同 `ts` 按 `id` 稳定排序）。
     - `filterPluginLogs(logs: readonly PluginLogEntry[], filter: { side?: 'all' | PluginLogSide; level?: 'all' | PluginLogLevel; query?: string }): PluginLogEntry[]`：`query` 忽略大小写匹配 `plugin`、`stage`、`message`、`detail`。
     - `formatPluginLogTime(ts: number): string`：格式化为 `HH:mm:ss.SSS` 本地可读时间（无效时间戳回退 `'--:--:--.---'`）。
     - `formatPluginLogsText(logs: readonly PluginLogEntry[]): string`：输出人类可读的多行诊断文本（含 `detail`）。
     - `formatPluginLogsJsonl(logs: readonly PluginLogEntry[]): string`：每条一行 JSONL 字符串。
3. **修改 `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/agent/tui-host-api/plugins.ts`**：
   - 从 `../tui-host-transport` 额外导入 `hostAuthHeaders`、`timeoutSignal`。
   - 从 `../../plugin/plugin-log-store` 导入类型 `PluginLogEntry`, `PluginLogLevel`, `PluginLogSide`。
   - 新增并导出：
     - `tuiFetchPluginLogs(filter?: { side?: PluginLogSide; level?: PluginLogLevel; plugin?: string; limit?: number }): Promise<{ ok: boolean; logs: PluginLogEntry[]; reason?: string }>`：构造 `URLSearchParams` 调用 `GET ${base()}/plugin-logs?...`（带 `hostAuthHeaders()` 与 `timeoutSignal(5_000)`），失败时返回 `{ ok: false, logs: [], reason }`。
     - `tuiPostPluginLog(entry: PluginLogEntry): Promise<boolean>`：调用 `POST ${base()}/plugin-logs` 发送 JSON body（带 `hostAuthHeaders()` 与 `timeoutSignal(3_000)`），失败静默返回 `false`，**绝不调用 `logPlugin`**。
     - `tuiClearPluginLogs(): Promise<{ ok: boolean; reason?: string }>`：调用 `DELETE ${base()}/plugin-logs`（带 `hostAuthHeaders()` 与 `timeoutSignal(5_000)`），解析 `{ ok, reason }`，异常返回 `{ ok: false, reason }`。
   - 注意：`agent/tui-host-api/index.ts` 已 `export * from './plugins'`，无需修改 `index.ts`。
4. **创建 `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugin/plugin-log-store.test.ts`**：
   - 测试 `getPluginLogs()` 快照引用稳定性与变更后刷新；
   - 测试超过 500 条环形淘汰；
   - 测试 `sanitizePluginLogText` 脱敏 `X-WAW-Token`、`Bearer`、`token=`、`data:image/png;base64,...`；
   - 测试 `setPluginLogReporter` 冲刷 `pendingReport` 且 reporter 抛错/reject 时不崩溃、不递归产生新日志；
   - 测试 `lib/plugin-logs.ts` 的 `mergePluginLogs` 去重排序、`filterPluginLogs` 筛选、`formatPluginLogsText`/`Jsonl`；
   - 使用 mock `globalThis.fetch` 测试 `tuiFetchPluginLogs`、`tuiPostPluginLog`（含携带 `X-WAW-Token` 或无 token 及 500 失败不抛错）、`tuiClearPluginLogs`。

## Verification Gate

- `pnpm --dir desktop/agent-desktop exec vitest run src/plugin/plugin-log-store.test.ts` -> expected: exit `0`。
- `pnpm --dir desktop/agent-desktop build` -> expected: exit `0`（`tsc --noEmit && vite build` 无报错）。
- `pnpm lint` -> expected: exit `0`。

## Blocker Policy

如遇到 `vitest` 或 `vite` 构建失败，立即停止并返回 `STATUS: BLOCKED` 及完整输出。

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
