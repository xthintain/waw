# T005: 桌面端 `loader.ts` 与 `extras.ts` 生命周期及贡献点埋点

- **Mode**: `EDIT / CREATE`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Wave**: `2`
- **Depends On**: `T002`

## Goal

为桌面 UI 端的插件加载器 `desktop/agent-desktop/src/plugin/backend/loader.ts` 与桌面扩展 API `desktop/agent-desktop/src/plugin/backend/extras.ts` 增加全量结构化埋点，捕获模块导入、factory 执行与异常栈、`mount`/`dropSurfaces`/`enable`/`disable`/`reload` 控制流，以及 `backgrounds`/`command`/`slash`/`settingsSection` 注册与拒绝原因（严格禁止写入 base64 data URL 或密钥默认值）。

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Dependency: `T002`（`/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugin/plugin-log-store.ts`）
- Relevant files:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugin/backend/loader.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugin/backend/extras.ts`

## Owned Paths (Strict Scope)

- Allowed to create / modify:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugin/backend/loader.ts` (modify)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugin/backend/extras.ts` (modify)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugin/backend/loader-extras-log.test.ts` (new)
- Forbidden / Non-goals:
  - **禁止**修改 `sources.ts`、`boot.ts`（归属 `T004`）或 `PluginsPanel.tsx`（归属 `T006`）。
  - **禁止**改变 `loadPlugins`、`PluginControl` 或 `createDesktopExtras` 的原有行为与返回值。
  - **禁止**将壁纸 `image.url` / `previewUrl` 原文或 `SettingsField.default`（尤其 `secret: true` 字段）写入日志。
  - **禁止**运行 `git commit` / `git push`。

## Preserved Invariants & Redaction Constraints

- **绝对禁止 data URL 原文入日志**：`extras.ts` 在 `backgrounds.add(images)` 中只取 `images.length` 和 `images.map((img) => img.id)`（最多附带前若干个 id 或完整 id 列表与 `fit`/`tone` 元信息），绝不把 `img.url` 或 `img.previewUrl` 传入 `logPlugin`。
- **绝对禁止 secret 字段默认值入日志**：`settingsSection(section)` 只记录 `section.title`、字段数量与字段 `id` 列表（`section.fields.map((f) => f.id)`），不读取也不记录 `f.default`。
- 保持既有 `console.error` 提示行为或与 `logPlugin`（`logPlugin` 本身会镜像到 `console`）协同而不重复打扰（`slash()` 无效/冲突时直接用 `logPlugin({ level: 'warn' | 'error', ... })` 即可自带 `console` 镜像，避免同一错误双份刷屏）。

## Implementation Steps

1. **埋点 `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugin/backend/loader.ts`**：
   - 导入 `logPlugin` from `'../plugin-log-store'`。
   - 在 `loadPlugins(deps)` 入口：
     - 记录 `source.list()` 原始名单与被 `NOT_UI_PLUGINS` 过滤的插件（`stage: 'discover'`, `level: 'debug'`）；
     - 若插件位于 `off`（`disabled`）列表被跳过：记 `stage: 'discover'`, `level: 'info'`, `plugin: name`, `message: '跳过已禁用插件'`。
   - 在 `install(name, fresh)` 内：
     - `deps.source.import(name, fresh)` 前后计时 `tImport`：成功记 `stage: 'import'`, `level: 'debug'`, `plugin: name`, `durationMs`；
     - 若 `typeof mod.default !== 'function'`：在 throw 前或 catch 中明确标记 `stage: 'eval'`；
     - `mod.default(api)` 前后计时 `tEval`：成功记 `stage: 'eval'`, `level: 'debug'`, `plugin: name`, `durationMs`；
     - `host.mount` / `host.unmount` 包装内：记 `stage: 'mount'`, `level: 'debug'`, `plugin: name`, `detail` 含 `uiId`, `slot`, `title`；
     - `slash` 导出存在时，记录 `registerSlashExport` 接受与拒绝的数量及原因（有 rejected 时记 `warn`）；
     - 完成时记 `stage: 'mount'`, `level: 'info'`, `plugin: name`, `message: 'UI 插件加载完成'`, `durationMs`（总耗时）；
     - `catch (err)` 时：记 `stage: failStage`（`'import'` 或 `'eval'`/`'mount'`）, `level: 'error'`, `plugin: name`, `message: errMsg`, `detail: err instanceof Error ? err.stack : undefined`, `durationMs`。
   - 在 `dropSurfaces(name)` 内：
     - 若 `rt.teardown()` 抛错，记 `stage: 'unload'`, `level: 'warn'`, `plugin: name`, `detail: stack`；
     - 记录卸载的 `uiIds` 数量与资源回收完成（`stage: 'unload'`, `level: 'debug'`, `plugin: name`）。
   - 在 `control` 的 `enable` / `disable` / `reload` 内：
     - 拒绝或完成均记 `stage: 'control'`, `plugin: name`（拒绝 `warn`，成功 `info`，失败 `error`）。
2. **埋点 `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugin/backend/extras.ts`**：
   - 导入 `logPlugin` from `'../plugin-log-store'`。
   - `backgrounds.add(images)`：记 `stage: 'extras'`, `level: 'info'`, `plugin: pluginId`, `message: '注册壁纸资源 (' + images.length + ' 张)'`, `detail: JSON.stringify({ ids: images.map((i) => i.id), total: accumulated.backgrounds.images.length })`（**严禁包含 `url` / `previewUrl`**）。
   - `backgrounds.remove(imageId)`：记 `stage: 'extras'`, `level: 'info'`, `plugin: pluginId`, `message: '移除壁纸资源: ' + imageId`, `detail` 注明是否清除了当前选中壁纸。
   - `command(command)`：记 `stage: 'extras'`, `level: 'debug'`, `plugin: pluginId`, `message: '注册命令: ' + command.id`, `detail: command.label`。
   - `slash(command)`：
     - 名称无效、与内置冲突、已被其他插件占用时，记 `stage: 'extras'`, `level: 'warn'`, `plugin: pluginId` 写明原因；
     - 重复同插件同命令跳过记 `debug`；
     - 成功注册记 `stage: 'extras'`, `level: 'info'`, `plugin: pluginId`, `message: '注册斜杠命令 /' + name`。
   - `settingsSection(section)`：记 `stage: 'extras'`, `level: 'debug'`, `plugin: pluginId`, `message: '注册设置分区: ' + section.title`, `detail: JSON.stringify({ fieldCount: section.fields.length, fieldIds: section.fields.map((f) => f.id), hasCustomRender: Boolean(section.render) })`。
3. **创建 `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugin/backend/loader-extras-log.test.ts`**：
   - 覆盖场景：
     - 正常加载 + `extras.backgrounds.add`（传入含大段 `data:image/png;base64,AAAA...` 的图片对象）→ 验证 `getPluginLogs()` 包含 `import`/`eval`/`mount`/`extras` 日志，且日志任何字段**均不包含** `data:image/png;base64`；
     - 禁用插件被跳过（`discover`）；
     - 插件 import 报错 / 缺默认导出 / factory 抛错 → 记录 `error` 级别日志并含 `detail` stack；
     - `enable` / `disable` / `reload` 产生 `control` 与 `unload` 日志；
     - `slash` 内置冲突 / 无效名称产生 `warn` 日志；`settingsSection` 不记录 `secret: true` 字段默认值。

## Verification Gate

- `pnpm --dir desktop/agent-desktop exec vitest run src/plugin/backend/loader-extras-log.test.ts src/plugin/plugin-log-store.test.ts` -> expected: exit `0`。
- `pnpm --dir desktop/agent-desktop build` -> expected: exit `0`。
- `pnpm lint` -> expected: exit `0`。

## Blocker Policy

如测试或构建因环境问题失败，立即停止并返回 `STATUS: BLOCKED` 及完整输出。

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
