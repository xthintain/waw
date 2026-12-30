# Specification: 插件全量结构化日志体系

## 1. Goal

建设贯穿 **TUI 宿主（`tui/`）** 与 **桌面前端（`desktop/agent-desktop/`）** 的全量结构化插件日志体系，并在 **设置 → 插件** 内提供可折叠的诊断面板，使诸如 `未加载到壁纸插件资源（0 张）· UI: missing · Host: loaded` 等跨端断裂现象在「发现 → 拉取 → 解析 → 导入 → 求值 → 挂载 → 扩展贡献 → 控制操作 → 运行/卸载」每一环都有清晰、可检索、已脱敏的时间线证据。

## 2. 统一日志记录契约（Canonical Contract）

宿主与桌面 UI 共同遵守以下结构化日志记录格式（以毫秒级时间戳 `ts: number` 作为排序与去重标准；宿主接收 `POST /plugin-logs` 时若收到 ISO 日期字符串，统一归一化为 epoch ms）：

```ts
export type PluginLogSide = 'host' | 'ui'
export type PluginLogLevel = 'debug' | 'info' | 'warn' | 'error'
export type PluginLogStage =
  | 'discover'
  | 'fetch'
  | 'resolve'
  | 'import'
  | 'eval'
  | 'mount'
  | 'extras'
  | 'control'
  | 'runtime'
  | 'unload'

export interface PluginLogEntry {
  id: string
  ts: number
  side: PluginLogSide
  level: PluginLogLevel
  stage: PluginLogStage
  plugin?: string
  message: string
  detail?: string
  durationMs?: number
}
```

### 2.1 容量与持久化约束

- **有界内存环形缓冲区**：宿主端与桌面 UI 端默认容量均为 **500 条**（`PLUGIN_LOG_CAPACITY = 500`），超出容量时丢弃最旧条目，严禁无限增长。
- **宿主端 JSONL 落盘**：写入 `<configDir>/logs/plugins.jsonl`，单文件大小上限 **512 KB**（`PLUGIN_LOG_MAX_BYTES = 512 * 1024`）；超过上限时安全轮转/截断为单份备份 `plugins.jsonl.1`（或保留最近一半条目），确保磁盘写入失败、目录只读或损坏行时**完全捕获异常（`try/catch`）且不阻断插件加载与 HTTP 路由**。
- **启动回填**：宿主创建日志实例时可从已有 `plugins.jsonl` 安全读取尾部最多 500 条有效 JSONL 行（跳过坏行），确保主机重启前的崩溃/加载失败现场仍可查询。

### 2.2 脱敏与体积边界（Redaction & Bounds — 硬性要求）

所有日志写入路径（宿主本地写入、宿主 `POST /plugin-logs` 入库、桌面 UI 本地写入与 `console` 镜像）必须经过同一套脱敏逻辑：

1. **认证与密钥脱敏**：严禁把 `X-WAW-Token`、`Authorization`（含 `Bearer ...`）、URL 查询参数中的 `token=...` / `apiKey=...`、常见 `sk-...` 密钥原值写入 `message` 或 `detail`；命中模式统一替换为 `[REDACTED]`（布尔标志如 `hasToken: true` 允许记录）。
2. **图片/大型 Data URL 脱敏**：严禁把完整 `data:image/...;base64,...`（或任意超长 `data:...;base64,...`）写入日志；命中后替换为 `[redacted-data-url; len=<N>]`（`extras.ts` 在 `backgrounds.add` 埋点时只记录图片 `id` 列表与数量，不传入 `url`/`previewUrl` 原文）。
3. **长度上限**：单条 `message` 截断至不超过 500 字符，`detail` 截断至不超过 4000 字符，防止异常堆栈或误抓取 HTML 响应撑爆内存或日志文件。

## 3. Scope

### In Scope

1. **宿主端（`tui/`）**：
   - 新增 `tui/src/plugin/plugin-log.ts`：日志契约类型、脱敏函数、有界环形缓冲区（500 条）、JSONL 落盘与轮转、过滤查询与清空。
   - 埋点 `tui/src/plugin/loader.ts`：`discover`（扫描目录/候选文件/同名覆盖/跳过 `NOT_UI_PLUGINS` 或 `disabled`/无效 `plugin.json`）、`import`（耗时与失败）、`eval`（缺默认导出/factory 耗时与异常 stack）、`mount`（挂载 surface 数量与最终状态）、`control`（`enable`/`disable`/`reload`/`scanSlash`）、`unload`（`dropSurfaces`）。
   - 埋点 `tui/src/host/session.ts`：初始化基于 `cfg.configDir` 的 `<configDir>/logs/plugins.jsonl` 日志仓库并注入 `loadPlugins`；记录启动扫描目录与结果摘要、`pluginSource`、`pluginModule`（解析命中/越界拒绝/404 与字节数）、`setPluginEnabled`、`reloadPlugin`；对外暴露 `pluginLogs` / `appendPluginLog` / `clearPluginLogs`。
   - 埋点与新增路由 `tui/src/host/plugin-routes.ts`：
     - 埋点 `GET /plugin-files` 与 `GET /plugin-modules/:file`（状态码、字节数、耗时，严禁记录 token）；
     - 新增 `GET /plugin-logs?side=&level=&plugin=&limit=`；
     - 新增 `POST /plugin-logs`（接收桌面 UI 上报日志并再次脱敏后落入同一份缓冲区与 JSONL 文件）；
     - 新增 `DELETE /plugin-logs`（清空内存缓冲区与 `plugins.jsonl`）。
2. **桌面 UI 端（`desktop/agent-desktop/`）**：
   - 新增 `desktop/agent-desktop/src/plugin/plugin-log-store.ts`：`useSyncExternalStore` 兼容的外部 store（稳定快照引用）、500 条环形缓冲区、脱敏、`console` 镜像、通过注入 reporter 异步 fire-and-forget 上报至宿主 `POST /plugin-logs`。
   - 新增 `desktop/agent-desktop/src/lib/plugin-logs.ts`：合并去重、筛选、文本/JSONL 格式化纯函数。
   - 扩展 `desktop/agent-desktop/src/agent/tui-host-api/plugins.ts`：`tuiFetchPluginLogs`、`tuiPostPluginLog`、`tuiClearPluginLogs`。
   - 全链路埋点：
     - `desktop/agent-desktop/src/plugin/backend/sources.ts`：`fetchHostPluginNames`、`fetchHostModule`、`createAuthenticatedModuleLoader`、`resolvePluginSource`（包括退回 `EMPTY_SOURCE` 时的 `warn`/`error` 明确提示）；
     - `desktop/agent-desktop/src/plugin/backend/boot.ts`：`bootPlugins`（绑定 reporter、记录 `source.list()`、`initialFiles`、`disabled`、最终 `control.list()`）、`setPluginEnabled`、`reloadPlugin`；
     - `desktop/agent-desktop/src/plugin/backend/loader.ts`：`loadPlugins` / `install` / `dropSurfaces` / `enable` / `disable` / `reload`；
     - `desktop/agent-desktop/src/plugin/backend/extras.ts`：`backgrounds.add`（数量与 `id` 列表）、`backgrounds.remove`、`command`、`slash`、`settingsSection`。
3. **设置 → 插件日志面板 UI**：
   - 新增 `desktop/agent-desktop/src/components/settings/PluginLogPanel.tsx`（及 `overlays/settings-controls.css` 增量样式）并挂载于 `PluginsPanel.tsx`：
     - 可折叠面板（收起态显示总条数与错误/警告计数徽标）；
     - 展开/刷新时拉取宿主日志并与本地 UI 日志按 `id` 去重、按 `ts` 排序合并；
     - 筛选：`side`（全部 / Host / UI）、`level`（全部 / Error / Warn / Info / Debug）、插件名/关键词搜索；
     - 操作：刷新、复制全部（JSONL）、清空（同时清 UI 与 Host）、单条 `detail`/stack 折叠展开。
4. **跨端契约与边界测试**：
   - 新增 `desktop/agent-desktop/src/plugin/plugin-log-contract.test.ts` 验证宿主与桌面端契约字段与联合字面量逐字一致。

### Explicit Non-Goals & Preserved Invariants

- **不修复** `wallpaper` 插件本身的 `UI: missing` 根因；不修改 `desktop/agent-desktop/src/plugins/wallpaper*` 或 `remote-agent*`。
- **不触碰** `tui/src/feed/feed.ts:57` 既有的 `DocumentPort` 类型错误。
- **不修改** `packages/shared-types`（采用同构类型 + `plugin-log-contract.test.ts` 契约校验，避免引入 `@waw/shared-types` 预构建依赖风险）。
- **不破坏** `LoadPluginsDeps`（`logger` 为可选参数）与 `HostSession` 测试 mock 兼容性（`plugin-routes.ts` 对 `session.pluginLogs?.()` 等采用可选链容错）。

## 4. Acceptance Scenarios & Convergence Gates

1. **宿主日志仓库与路由单测通过**：
   - `pnpm --filter @waw/tui exec vitest run test/plugin-log.test.ts test/host-plugin-logs.test.ts test/plugin-loader.test.ts test/host-route-gates.test.ts src/host/session-plugins.test.ts` → exit `0`。
2. **桌面端日志 Store、全链路埋点、面板组件与契约校验通过**：
   - `pnpm --dir desktop/agent-desktop exec vitest run src/plugin/plugin-log-store.test.ts src/plugin/plugin-log-contract.test.ts src/plugin/backend/sources.test.ts src/plugin/backend/loader-extras-log.test.ts src/components/settings/PluginLogPanel.test.tsx src/lib/plugin-catalog.test.ts` → exit `0`。
3. **桌面端全量测试与构建通过**：
   - `pnpm --dir desktop/agent-desktop test && pnpm --dir desktop/agent-desktop build` → exit `0`。
4. **仓库级模块边界与代码规范检查通过**：
   - `pnpm lint` → exit `0`（`scripts/boundaries-baseline.json` 保持 0 新增违规）。
