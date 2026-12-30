# T004: 桌面端 `sources.ts` 与 `boot.ts` 拉取/解析/启动全链路埋点

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Wave**: `2`
- **Depends On**: `T002`

## Goal

为 `desktop/agent-desktop/src/plugin/backend/sources.ts` 与 `desktop/agent-desktop/src/plugin/backend/boot.ts` 加上全链路结构化日志埋点，并在 `bootPlugins()` 绑定日志上报器，使桌面端在发现、拉取列表/模块、协议校验、Blob 重写、回退 `EMPTY_SOURCE` 与启停控制时的每一处原因都完全透明。

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Dependency: `T002`（`/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugin/plugin-log-store.ts` 与 `tuiPostPluginLog`）
- Relevant files:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugin/backend/sources.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugin/backend/boot.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugin/backend/sources.test.ts`

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugin/backend/sources.ts` (modify)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugin/backend/boot.ts` (modify)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugin/backend/sources.test.ts` (modify)
- Forbidden / Non-goals:
  - **禁止**修改 `loader.ts`、`extras.ts`（归属 `T005`）或 `PluginsPanel.tsx`（归属 `T006`）。
  - **禁止**修改 `wallpaper` 等任何具体插件源码，也不要改变 `resolvePluginSource` 或 `bootPlugins` 原有的返回值与业务行为（仅观测日志）。
  - **禁止**把 `token` 字符串写入任何日志字段；**禁止**运行 `git commit` / `git push`。

## Preserved Invariants & Redaction Constraints

- `fetchHostPluginNames`、`fetchHostModule`、`createAuthenticatedModuleLoader`、`resolvePluginSource`、`bootPlugins`、`setPluginEnabled`、`reloadPlugin` 的输入输出签名与语义保持 100% 不变。
- **零凭据泄漏**：日志中只记录 `hasToken: Boolean(token)`，绝不把 `token` 变量或请求头拼接进 `message` 或 `detail`；且所有异常路径均走 `logPlugin`（其内部亦会自动脱敏）。
- `sources.test.ts` 在 Node 环境不依赖全局 `fetch('/plugin-logs')`：由于 `setPluginLogReporter` 仅在 `bootPlugins()` 内绑定，`sources.ts` 单测只写入内存 `plugin-log-store`，不会触发多余网络请求。

## Implementation Steps

1. **埋点 `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugin/backend/sources.ts`**：
   - 导入 `logPlugin` from `'../plugin-log-store'` 与 `nameOf` from `'./loader'`。
   - `fetchHostPluginNames(base, token, fetchImpl)`:
     - 记录开始计时 `t0 = Date.now()`；
     - 若 `!res.ok`：记 `level: 'error'`, `stage: 'fetch'`, `message: '请求宿主插件列表失败 (HTTP ' + res.status + ')'`, `detail` 含 `{ base, hasToken: Boolean(token), status: res.status, contentType }`、`durationMs`；
     - 若 `token` 校验 `content-type` 非 JSON 或 `!sameOrigin(res.url, base)`：记 `level: 'error'`, `stage: 'fetch'`，明确指出 `non-json` 或 `foreign-origin`（不包含 raw `token`）；
     - 若 `data.contract` 不匹配 `PLUGIN_API_CONTRACT`：记 `level: 'error'`, `stage: 'resolve'`, `message: '插件协议版本不匹配'`，`detail` 含宿主与桌面协议版本；
     - 成功：记 `level: 'info'`, `stage: 'fetch'`, `message: '获取宿主插件列表成功 (N 个)'`, `detail` 含 `base`、`hasToken: Boolean(token)`、`status`、`contentType`、`contract`、具体 `files` 名称数组、`durationMs`；
     - `catch (err)`：记 `level: 'error'`, `stage: 'fetch'`，记录 `err.message` 与 `stack`、`durationMs`。
   - `fetchHostModule(base, file, token, stamp, fetchImpl)`:
     - 解析 `plugin = nameOf(file)`；计时 `t0 = Date.now()`；
     - 失败（`!res.ok`、非 JS content-type、异源、`fetch` 抛错）：记 `level: 'error'`, `stage: 'fetch'`, `plugin`, 含 `file`、`status`、`contentType`、`sameOrigin`、`durationMs`；
     - 成功：记 `level: 'debug'`, `stage: 'fetch'`, `plugin`, `detail` 含 `file`、`status: res.status`、`contentType`、`sameOrigin`、`bytes: text.length`、`durationMs`。
   - `createAuthenticatedModuleLoader`:
     - 在 `resolveRelativeModule` 解析出相对 sibling 依赖时记 `level: 'debug'`, `stage: 'resolve'`, `plugin: nameOf(from)`（或 `from`）、`from` → `spec` → `target`；非法 sibling 抛出前记 `level: 'error'`, `stage: 'resolve'`；
     - 在创建 Blob URL 与调用 `importModule` 前后计时：成功记 `level: 'debug'`, `stage: 'import'`（含 `durationMs`）；`importModule` 失败记 `level: 'error'`, `stage: 'import'`（含 `err.message` 与 `stack`）。
   - `resolvePluginSource()`:
     - 记录 `bundledSet`（`[...bundledSet]`）与 `hostNames`；
     - 当 `!hostNames` 退回 `EMPTY_SOURCE` 时，记 **`level: 'warn'`, `stage: 'discover'`, `message: '宿主插件列表不可用，退回 EMPTY_SOURCE（所有 UI 插件将缺失）'`**, `detail` 含 `base`、`hasToken: Boolean(token)`、`bundled: [...bundledSet]`；
     - 正常返回时记 `level: 'info'`, `stage: 'discover'`, `detail` 含 `hostNames`、`bundledSet`；
     - 在 `source.import(name, fresh)` 分支内分别记录命中策略：`bundled` / `authenticated-blob` / `http-esm`（含 `fresh` 与目标路径/URL，不含 token），以及 HTTP ESM `import` 异常日志。
2. **埋点 `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugin/backend/boot.ts`**：
   - 导入 `logPlugin`, `setPluginLogReporter` from `'../plugin-log-store'` 及 `tuiPostPluginLog` from `'../../agent/tui-host-api'`（或 `../../agent/tui-host-api/plugins` — 注意 `boot.ts` 在 `src/plugin/backend/` 下，不在 `components/`，导入 `../../agent/tui-host-api` 更统一）。
   - 在 `bootPlugins()` 内第一时间绑定：`setPluginLogReporter((entry) => void tuiPostPluginLog(entry))`；
   - 记录 `bootPlugins` 关键节点：
     - 启动前/完成 `resolvePluginSource()` 与 `tuiFetchPluginFiles()` 后，记 `stage: 'discover'`，明确列出 `source.list()`、`initialFiles`（名称与状态）、计算出的 `disabled` 列表；
     - `loadPlugins` 返回后，记 `stage: 'mount'` 汇总：`loaded`、`disabled`、`failed` 名单与总耗时 `durationMs`（若 `failed.length > 0` 用 `level: 'warn'` 否则 `'info'`）。
   - 在 `setPluginEnabled(name, enabled)` 与 `reloadPlugin(name)` 中：
     - 记 `stage: 'control'`, `plugin: name`，记录 `reachable`、`hostResult`（`ok`, `reason`）、`uiResult`（`ok`, `reason`），以及 UI 失败触发宿主机回滚时的 `warn` 日志。
3. **补充 `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugin/backend/sources.test.ts`**：
   - 在 `beforeEach`/`afterEach` 调用 `resetPluginLogsForTest()`；
   - 在既有测试用例后增加（或补充）断言：
     - `fetchHostPluginNames` 成功时写入 `fetch` info 日志且 `detail` 包含文件名、不包含 `'secret'` token；
     - 403 / 非 JSON / 异源 / 协议不匹配时写入 `error` 日志且同样不包含 `'secret'`；
     - `fetchHostModule` 与 `createAuthenticatedModuleLoader` 写入 `fetch` / `resolve` / `import` 日志及 `bytes`/`durationMs`；
     - `resolvePluginSource` 在 `fetch` 失败退回 `EMPTY_SOURCE` 时产生 `warn` 日志。

## Verification Gate

- `pnpm --dir desktop/agent-desktop exec vitest run src/plugin/backend/sources.test.ts src/plugin/plugin-log-store.test.ts` -> expected: exit `0`。
- `pnpm --dir desktop/agent-desktop build` -> expected: exit `0`。
- `pnpm lint` -> expected: exit `0`。

## Blocker Policy

如测试或构建遇到环境缺失，立即停止并返回 `STATUS: BLOCKED` 及完整输出。

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
