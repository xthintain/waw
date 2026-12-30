# T003: 宿主 Loader / Session 全链路埋点与 `/plugin-logs` HTTP 路由

- **Mode**: `EDIT / CREATE`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Wave**: `2`
- **Depends On**: `T001`

## Goal

完成 TUI 宿主侧插件全链路埋点（`tui/src/plugin/loader.ts`、`tui/src/host/session.ts`、`tui/src/host/plugin-routes.ts`），并在 `plugin-routes.ts` 新增 `GET /plugin-logs`、`POST /plugin-logs`、`DELETE /plugin-logs` 路由，打通宿主侧诊断与 UI 上报汇总落盘。

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Dependency: `T001`（`/home/xthintain/gitRepo/waw/tui/src/plugin/plugin-log.ts`）
- Relevant files:
  - `/home/xthintain/gitRepo/waw/tui/src/plugin/loader.ts`
  - `/home/xthintain/gitRepo/waw/tui/src/host/session.ts`
  - `/home/xthintain/gitRepo/waw/tui/src/host/plugin-routes.ts`
  - `/home/xthintain/gitRepo/waw/tui/src/host/http-io.ts` (read-only: `readJsonObject`, `sendJson`, `cors`, `JSON_BODY_LIMIT`)
  - `/home/xthintain/gitRepo/waw/tui/src/host/host-route-gates.test.ts` (read-only reference)

## Owned Paths (Strict Scope)

- Allowed to create / modify:
  - `/home/xthintain/gitRepo/waw/tui/src/plugin/loader.ts` (modify)
  - `/home/xthintain/gitRepo/waw/tui/src/host/session.ts` (modify)
  - `/home/xthintain/gitRepo/waw/tui/src/host/plugin-routes.ts` (modify)
  - `/home/xthintain/gitRepo/waw/tui/test/host-plugin-logs.test.ts` (new)
- Forbidden / Non-goals:
  - **禁止**修改 `tui/src/feed/feed.ts`、`tui/src/plugin/plugin-log.ts`（归属 `T001`）、`tui/src/app/use-plugin-boot.ts` 或 `desktop/` 下任何文件。
  - **禁止**破坏 `LoadPluginsDeps` 向后兼容性（`logger` 必须为可选字段）。
  - **禁止**运行 `git commit` / `git push`。

## Preserved Invariants & Security Constraints

- `LoadPluginsDeps.logger` 为可选字段（`logger?: PluginLogger`），所有既有的 `loadPlugins(...)` 调用方（如 `use-plugin-boot.ts`、`plugin-loader.test.ts`）无需改动即可继续工作。
- `HostSession` 新增的 `pluginLogs` / `appendPluginLog` / `clearPluginLogs` 方法在 `plugin-routes.ts` 中通过 `session.pluginLogs?.(...)` 可选链调用，确保仅 mock `{ feed }` 的既有测试（如 `host-route-gates.test.ts`）不崩溃。
- **严禁记录凭据**：`plugin-routes.ts` 在埋点 `GET /plugin-files` 与 `GET /plugin-modules/:file` 时，绝不能把请求头中的 `X-WAW-Token`、`Authorization` 或 query token 写入日志。
- `POST /plugin-logs` 使用 `readJsonObject(req, 64 * 1024)` 读取，校验输入格式合法性（否则返回 `400`），并经 `appendPluginLog` 调用 `ingest` 进行服务端二次脱敏后写入内存与 JSONL。

## Implementation Steps

1. **埋点 `/home/xthintain/gitRepo/waw/tui/src/plugin/loader.ts`**：
   - 导入 `type PluginLogger`, `type PluginLogInput` from `'./plugin-log.js'`。
   - 在 `LoadPluginsDeps` 增加 `logger?: PluginLogger`。
   - 在 `loadPlugins(deps)` 内定义局部助手 `emitLog(input: Omit<PluginLogInput, 'side'>)`，仅当 `deps.logger` 存在时调用（外包 `try/catch` 避免日志自身影响启动）。
   - 埋点覆盖：
     - `discover`：扫描目录列表（`dir` + `extraDirs`）、发现的插件清单（`name`, `file`, `dir`）、被后来目录同名覆盖的 shadow 提示（`debug`）、因 `NOT_UI_PLUGINS` 忽略的 `core-manager.plugin.mjs`（`debug`）、包目录存在 `plugin.json` 但无效/越界/入口缺失（`warn`）、处于 `disabled` 列表而被跳过（`info`）。
     - `import`：`importPlugin` 耗时 `durationMs`、是否 `fresh`（含临时文件名 basename，不含敏感内容）；import 抛出异常时记录 `error`（`message` + `err.stack` 放 `detail`）。
     - `eval`：缺 `default` 导出时记录 `error`；`mod.default(api)` 执行完成记录 `eval` `durationMs`；factory 抛错记录 `error`（`message` + `err.stack`）。
     - `mount`：记录插件最终 `loaded`（含挂载 `uiIds` 数量、prompt section 数量）或 `failed` 状态。
     - `unload`：`dropSurfaces(name)` 卸载表面与阶段/服务器，若 `teardown` 抛错记录 `warn`（含 `stack`）。
     - `control`：`enable(name)`、`disable(name)`、`reload(name)`、`scanSlash()` 记录操作与结果（成功 `info`，拒绝/失败 `warn`/`error`）。
2. **埋点与接入 `/home/xthintain/gitRepo/waw/tui/src/host/session.ts`**：
   - 导入 `createPluginLogStore`, `type PluginLogEntry`, `type PluginLogFilter`, `type PluginLogInput` from `'../plugin/plugin-log.js'`。
   - 在 `HostSession` 类型上增加：
     - `pluginLogs(filter?: PluginLogFilter): PluginLogEntry[]`
     - `appendPluginLog(entry: PluginLogInput): PluginLogEntry`
     - `clearPluginLogs(): void`
   - 在 `createHostSession` 内部创建会话级日志仓库：
     `const pluginLog = createPluginLogStore({ filePath: join(cfg.configDir, 'logs', 'plugins.jsonl') })`
   - 将 `logger: pluginLog` 传给 `loadPlugins({ ..., logger: pluginLog })`。
   - 记录关键宿主机生命周期事件：
     - 启动前记录 `discover`（`dir` 与 `bundled` 目录清单）；
     - 启动结束后记录汇总 `discover`（`loaded`、`disabled`、`failed` 数量与名单，及修剪的 orphan servers）；
     - `pluginSource(name)`：命中或缺失/读失败记录 `resolve`（绝不把源码全文写入日志）；
     - `pluginModule(file)`：解析命中（所在目录、字节长度）或非法路径/扩展名拒绝/`404`（含已检索的候选目录列表，助于定位文件在哪个目录缺失！）记录 `resolve`；
     - `setPluginEnabled`、`reloadPlugin`：记录 `control` 入口及 `persistDisabled` 失败原因（若有）。
3. **埋点与新增路由 `/home/xthintain/gitRepo/waw/tui/src/host/plugin-routes.ts`**：
   - 导入 `readJsonObject` from `'./http-io.js'` 及 `PLUGIN_LOG_LEVELS`, `PLUGIN_LOG_SIDES`, `PLUGIN_LOG_STAGES`, `type PluginLogFilter`, `type PluginLogInput` from `'../plugin/plugin-log.js'`。
   - 在 `GET /plugin-files`：计时并通过 `session.appendPluginLog?.({ side: 'host', level: 'info', stage: 'fetch', message: ..., detail: ..., durationMs })` 记录返回的 `files` 数量、插件名列表与 `contract`。
   - 在 `GET /plugin-modules/:file`：计时并记录 `file`、HTTP 状态码（`400`/`404`/`200`）、`Content-Type`、字节长度 `Buffer.byteLength(result.body)` 与 `durationMs`（**严禁记录任何 header 中的 token**）。
   - 新增 `GET /plugin-logs`：
     - 从 `url.searchParams` 解析 `side`、`level`、`plugin`、`stage`、`limit`（默认 500，夹在 `1..500`；非法 `side`/`level` 忽略或按白名单过滤）。
     - 若 `!session.pluginLogs`，返回 `503 { ok: false, reason: 'plugin logs unavailable' }`；否则调用 `session.pluginLogs(filter)` 返回 `200 { ok: true, logs, total: logs.length }`。
   - 新增 `POST /plugin-logs`：
     - 使用 `readJsonObject(req, 64 * 1024)` 读取 body；
     - 支持单条 `{ message, side?, level?, stage?, plugin?, detail?, durationMs?, id?, ts? }` 或批量 `{ entries: [...] }`（最多 50 条）；
     - 校验必填 `message` 为非空 string，合法化 `side`（默认 `'ui'`）、`level`（默认 `'info'`）、`stage`（默认 `'runtime'`）；非法输入返回 `400 { ok: false, reason }`；
     - 若 `!session.appendPluginLog` 返回 `503`；否则逐条调用 `session.appendPluginLog(...)` 并返回 `200 { ok: true, count }`。
   - 新增 `DELETE /plugin-logs`：
     - 若 `!session.clearPluginLogs` 返回 `503`；否则调用 `session.clearPluginLogs()` 返回 `200 { ok: true }`。
4. **新建 `/home/xthintain/gitRepo/waw/tui/test/host-plugin-logs.test.ts`**：
   - 使用临时目录验证 `loadPlugins` + `createHostSession` 在 `<configDir>/logs/plugins.jsonl` 产生结构化日志（包含 `discover`、`import`、`eval`、`mount`、失败 plugin 的 `error` + stack、`pluginModule` 的命中与 404）。
   - 搭建轻量化 `createServer` 调 `handlePluginRoutes`（类似 `host-route-gates.test.ts`）测试：
     - `GET /plugin-files` 与 `GET /plugin-modules/demo.plugin.mjs` 写入 fetch 日志且不含请求带上的 `X-WAW-Token`；
     - `POST /plugin-logs` 入库、服务端二次脱敏（`Authorization: Bearer secret` / `data:image/png;base64,...`）、400 校验拒绝；
     - `GET /plugin-logs?side=ui&level=error&plugin=wall&limit=10` 精确筛选；
     - `DELETE /plugin-logs` 清空内存与磁盘 JSONL 文件。

## Verification Gate

- `pnpm --filter @waw/tui exec vitest run test/plugin-log.test.ts test/host-plugin-logs.test.ts test/plugin-loader.test.ts test/host-route-gates.test.ts src/host/session-plugins.test.ts` -> expected: exit `0`。
- `pnpm lint` -> expected: exit `0`。

## Blocker Policy

如因环境或依赖缺失导致测试无法运行，立即停止并返回 `STATUS: BLOCKED` 及完整命令输出。

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
