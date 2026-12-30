# Technical Plan: 插件全量结构化日志体系

## 1. 架构与模块边界决策

### 1.1 跨端契约取舍（零构建链风险方案）

- **约束检查**：`scripts/check-boundaries.mjs` 中的 `tui-no-apps` 与 `desktop-no-apps` 禁止 `tui/` 与 `desktop/agent-desktop/` 互相 `import` 源码。
- **方案选择**：在 `tui/src/plugin/plugin-log.ts` 与 `desktop/agent-desktop/src/plugin/plugin-log-store.ts` 各自声明**逐字同构**的纯 TypeScript 契约类型与常量枚举（`PLUGIN_LOG_SIDES`、`PLUGIN_LOG_LEVELS`、`PLUGIN_LOG_STAGES`、`PluginLogEntry`），并在 `desktop/agent-desktop/src/plugin/plugin-log-contract.test.ts` 中通过 `fs.readFileSync` 读取两端源码执行字面量集合与字段名一致性断言（与现有 `desktop/agent-desktop/src/agent/tui-types.test.ts` 完全同范式）。
- **理由**：`tui/package.json` 通过 `dist/index.d.ts` 消费 `@waw/shared-types`；不改动 `packages/shared-types` 可避免任何 `shared-types` 预构建遗漏导致的类型漂移或构建链失败，同时保持 Wave 1 双端完全并行。

### 1.2 UI → Host 异步上报闭环与防递归机制

- **组件边界约束**：`scripts/check-boundaries.mjs` 的 `desktop-components-no-bridge` 规定 `desktop/agent-desktop/src/components/**` 只能从 `src/agent/tui-host-api`（即 `index.ts`）导入接口，禁止直接导入 `tui-host-transport` 或 `tui-host-api/plugins.ts`。`tui-host-api/index.ts` 已包含 `export * from './plugins'`，因此在 `tui-host-api/plugins.ts` 新增的 `tuiFetchPluginLogs`、`tuiPostPluginLog`、`tuiClearPluginLogs` 自动暴露给组件层。
- **Reporter 注入模式**：
  - `plugin-log-store.ts` 不直接 `import` 网络层，而是提供 `setPluginLogReporter(reporter: ((entry: PluginLogEntry) => Promise<void> | void) | null)`；
  - 在 `boot.ts` 的 `bootPlugins()` 入口处调用 `setPluginLogReporter((entry) => void tuiPostPluginLog(entry))`（同时冲刷 `bootPlugins()` 之前可能入队的早期日志，如单元测试或预启动阶段的记录）；
  - `tuiPostPluginLog` 内部直接使用 `fetch(..., { headers: { 'Content-Type': 'application/json', ...hostAuthHeaders() }, signal: timeoutSignal(3_000) })`，外包 `try/catch` 静默处理失败（宿主未启动或 4xx/5xx 时返回 `false`），**严禁在 `tuiPostPluginLog` 内部再调用 `logPlugin`**，彻底杜绝「上报失败 → 写错误日志 → 再次上报」的死循环。

### 1.3 `useSyncExternalStore` 稳定性

- `plugin-log-store.ts` 维护不可变 `snapshot: PluginLogEntry[]`：仅在 `logPlugin` 追加或 `clearPluginUiLogs` / `resetPluginLogsForTest` 清空时重新创建新数组引用；`getPluginLogs()` 始终返回当前 `snapshot` 引用，保证 React 18 `useSyncExternalStore` 不会因返回新引用触发无限重渲染。

### 1.4 宿主多会话隔离与既有测试兼容性

- `tui/src/plugin/plugin-log.ts` 提供工厂函数 `createPluginLogStore(opts?)`：每个 `createHostSession` 拥有自己独立的 `PluginLogStore`（绑向自己的 `join(cfg.configDir, 'logs', 'plugins.jsonl')`），避免并行 Vitest 用例共享全局文件/内存状态。
- `tui/src/plugin/loader.ts` 的 `LoadPluginsDeps` 新增**可选** `logger?: PluginLogger` 字段；未传入时使用静默 no-op，确保 `tui/src/app/use-plugin-boot.ts`、`tui/src/core/manager-loader.test.ts` 与既有 `plugin-loader.test.ts` 零破坏。
- `tui/src/host/plugin-routes.ts` 调用 `session.pluginLogs?.(...)`、`session.appendPluginLog?.(...)`、`session.clearPluginLogs?.()`（若缺省则返回 `503` 或空列表），确保 `tui/src/host/host-route-gates.test.ts` 中使用局部 `{ session: { feed } }` mock 的路由测试不会抛出 `TypeError`。

### 1.5 HTTP `/plugin-logs` 路由与 CORS / 鉴权兼容

- `tui/src/host/http-io.ts` 的 `applyCors` 与 `cors` 已允许 `GET,POST,DELETE,OPTIONS` 与 `X-WAW-Token`、`Content-Type`。
- `GET /plugin-logs` 支持查询参数：
  - `side`：`host` | `ui`（非法或为空忽略）
  - `level`：`debug` | `info` | `warn` | `error`（按精确级别或筛选，支持精确匹配，同时前端如需按单个级别过滤可直接使用）
  - `plugin`：子串忽略大小写匹配 `entry.plugin`（或为空忽略）
  - `limit`：正整数，默认/上限 `500`
  - 返回 `200 { ok: true, logs, total }`。
- `POST /plugin-logs` 使用 `readJsonObject(req, 64 * 1024)`（或允许 `{ entry }` / 单对象 `{ message, ... }` / `{ entries: [...] }` 最多 50 条），校验 `message` 非空字符串后经 `sanitizePluginLogEntry` 脱敏并入库（默认 `side: 'ui'`，允许显式 `'ui' | 'host'` 仅白名单字段），返回 `200 { ok: true, count }`；格式非法返回 `400 { ok: false, reason }`。
- `DELETE /plugin-logs` 清空宿主内存环形缓冲区与 `<configDir>/logs/plugins.jsonl`，返回 `200 { ok: true }`。

## 2. 脱敏规则与诊断可读性

| 风险内容                                                          | 脱敏处理                                                                           | 适用点                                              |
| :---------------------------------------------------------------- | :--------------------------------------------------------------------------------- | :-------------------------------------------------- |
| `X-WAW-Token` / `Authorization` / `Bearer <val>`                  | 替换为 `X-WAW-Token=[REDACTED]` / `Authorization=[REDACTED]` / `Bearer [REDACTED]` | `sanitizePluginLogText`                             |
| URL query `?token=...` / `&token=...` / `apiKey=...`              | 参数值替换为 `[REDACTED]`                                                          | `sanitizePluginLogText`                             |
| `sk-[A-Za-z0-9_-]{12,}` 类 API Key                                | 替换为 `sk-[REDACTED]`                                                             | `sanitizePluginLogText`                             |
| `data:image/...;base64,<payload>`（或任意 `data:...;base64,...`） | 替换为 `[redacted-data-url; len=<N>]`                                              | `sanitizePluginLogText` + `extras.ts` 不传 URL 原文 |
| 超长 `message` / `detail`                                         | `message <= 500`、`detail <= 4000`，超出附加 `…[truncated]`                        | `sanitizePluginLogEntry`                            |

## 3. 关键链路埋点覆盖矩阵（定位 `UI: missing · Host: loaded`）

| 阶段       | 宿主端（`tui/`）                                              | 桌面 UI 端（`desktop/agent-desktop/`）                                  | 关键可观测信息                                                                                                 |
| :--------- | :------------------------------------------------------------ | :---------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------- |
| `discover` | `loader.ts` + `session.ts`                                    | `sources.ts` + `boot.ts` + `loader.ts`                                  | 扫描目录、`bundledSet`、`hostNames`、`disabled`、`NOT_UI_PLUGINS`、`EMPTY_SOURCE` 回退                         |
| `fetch`    | `plugin-routes.ts` (`/plugin-files`, `/plugin-modules/:file`) | `sources.ts` (`fetchHostPluginNames`, `fetchHostModule`)                | `base`、`hasToken`（布尔）、HTTP status、`content-type`、`contract`、文件清单、字节数、耗时                    |
| `resolve`  | `session.ts` (`pluginSource`, `pluginModule`)                 | `sources.ts` (`createAuthenticatedModuleLoader`, `resolvePluginSource`) | 模块路径解析、相对依赖、`bundled` vs `authenticated-blob` vs `http-esm` 分流、越界/404 原因                    |
| `import`   | `loader.ts` (`importPlugin`)                                  | `sources.ts` + `loader.ts`                                              | 动态 import 耗时、临时 reload 副本名、import 异常 `message` + `stack`                                          |
| `eval`     | `loader.ts` (`mod.default`)                                   | `loader.ts` (`mod.default`, `mod.slash`)                                | 默认导出类型检查、factory 执行耗时、factory 异常 `message` + `stack`                                           |
| `mount`    | `loader.ts` (`api.mount`)                                     | `loader.ts` (`api.mount`, `unmount`)                                    | `uiIds`、`slot`、最终状态 `loaded`/`failed`                                                                    |
| `extras`   | —                                                             | `extras.ts`                                                             | `backgrounds.add`（数量+`id` 列表）、`backgrounds.remove`、`command`、`slash`（含冲突拒因）、`settingsSection` |
| `control`  | `loader.ts` + `session.ts`                                    | `boot.ts` + `loader.ts`                                                 | `enable`/`disable`/`reload`/`scanSlash`、宿主与 UI 双端结果与回滚                                              |
| `unload`   | `loader.ts` (`dropSurfaces`)                                  | `loader.ts` (`dropSurfaces`)                                            | `teardown` 异常、`uiIds`/extras/css/settings 回收                                                              |

## 4. 共享文件单一归属矩阵

| 文件                                                                    | 唯一归属任务 | 波次   |
| :---------------------------------------------------------------------- | :----------- | :----- |
| `tui/src/plugin/plugin-log.ts`                                          | `T001`       | Wave 1 |
| `tui/test/plugin-log.test.ts`                                           | `T001`       | Wave 1 |
| `desktop/agent-desktop/src/plugin/plugin-log-store.ts`                  | `T002`       | Wave 1 |
| `desktop/agent-desktop/src/lib/plugin-logs.ts`                          | `T002`       | Wave 1 |
| `desktop/agent-desktop/src/agent/tui-host-api/plugins.ts`               | `T002`       | Wave 1 |
| `desktop/agent-desktop/src/plugin/plugin-log-store.test.ts`             | `T002`       | Wave 1 |
| `tui/src/plugin/loader.ts`                                              | `T003`       | Wave 2 |
| `tui/src/host/session.ts`                                               | `T003`       | Wave 2 |
| `tui/src/host/plugin-routes.ts`                                         | `T003`       | Wave 2 |
| `tui/test/host-plugin-logs.test.ts`                                     | `T003`       | Wave 2 |
| `desktop/agent-desktop/src/plugin/backend/sources.ts`                   | `T004`       | Wave 2 |
| `desktop/agent-desktop/src/plugin/backend/boot.ts`                      | `T004`       | Wave 2 |
| `desktop/agent-desktop/src/plugin/backend/sources.test.ts`              | `T004`       | Wave 2 |
| `desktop/agent-desktop/src/plugin/backend/loader.ts`                    | `T005`       | Wave 2 |
| `desktop/agent-desktop/src/plugin/backend/extras.ts`                    | `T005`       | Wave 2 |
| `desktop/agent-desktop/src/plugin/backend/loader-extras-log.test.ts`    | `T005`       | Wave 2 |
| `desktop/agent-desktop/src/components/settings/PluginLogPanel.tsx`      | `T006`       | Wave 2 |
| `desktop/agent-desktop/src/components/settings/PluginsPanel.tsx`        | `T006`       | Wave 2 |
| `desktop/agent-desktop/src/overlays/settings-controls.css`              | `T006`       | Wave 2 |
| `desktop/agent-desktop/src/components/settings/PluginLogPanel.test.tsx` | `T006`       | Wave 2 |
| `desktop/agent-desktop/src/plugin/plugin-log-contract.test.ts`          | `T006`       | Wave 2 |

## 5. 两波次执行 DAG

- **Wave 1**（2 个完全不相交的任务并行）：
  - `T001`：宿主端 `tui/src/plugin/plugin-log.ts` 日志存储、脱敏与 JSONL 持久化
  - `T002`：桌面端 `plugin-log-store.ts`、`lib/plugin-logs.ts` 与 `tui-host-api/plugins.ts` 日志客户端
- **Wave 2**（4 个完全不相交的任务并行，依赖 Wave 1 各自端契约）：
  - `T003`（dependsOn: `T001`）：宿主 `loader.ts`、`session.ts`、`plugin-routes.ts` 埋点与 `/plugin-logs` 路由
  - `T004`（dependsOn: `T002`）：桌面端 `sources.ts`、`boot.ts` 全链路埋点
  - `T005`（dependsOn: `T002`）：桌面端 `loader.ts`、`extras.ts` 全链路埋点
  - `T006`（dependsOn: `T001, T002`）：设置 → 插件 `PluginLogPanel` UI、CSS 样式、单测及契约一致性测试

## 6. 风险与缓解

| Risk | Impact                                                                  | Mitigation                                                                           | Enforced In            |
| :--- | :---------------------------------------------------------------------- | :----------------------------------------------------------------------------------- | :--------------------- |
| R-01 | `tui/src/feed/feed.ts:57` 既有 `DocumentPort` TS 错误阻塞整包 `tsc`     | 不修改 `feed.ts`；针对 `tui/` 跑精准 `vitest` 用例验证                               | `T001`, `T003`         |
| R-02 | `POST /plugin-logs` 失败再触发 `logPlugin` 导致无限请求循环             | `tuiPostPluginLog` 严禁调用 `logPlugin`，失败静默返回 `false`                        | `T002`, `T004`         |
| R-03 | `sources.test.ts` 在 Node 环境下调用未 mock 的 `/plugin-logs` fetch     | `plugin-log-store` 通过 `setPluginLogReporter` 注入，仅 `bootPlugins()` 绑定网络上报 | `T002`, `T004`         |
| R-04 | `components/settings/` 绕过 `tui-host-api` 触发 `check-boundaries` 失败 | `PluginLogPanel.tsx` 严格从 `../../agent/tui-host-api` 导入 API                      | `T006`                 |
| R-05 | 完整壁纸 `data:image/...;base64,...` 撑爆日志与内存                     | `extras.ts` 仅传图片 `id` 与数量；双端 `sanitizePluginLogText` 强制剥离 data URL     | `T001`, `T002`, `T005` |
