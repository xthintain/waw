# T006: 设置 → 插件折叠日志面板 UI、样式、单测与跨端契约校验

- **Mode**: `CREATE / EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Wave**: `2`
- **Depends On**: `T001, T002`

## Goal

在桌面端 `设置 → 插件`（`PluginsPanel.tsx`）新增可折叠的「插件日志」诊断面板组件 `PluginLogPanel.tsx` 及样式，支持拉取合并宿主 + UI 日志（去重排序）、按 `side` / `level` / 插件关键词筛选、刷新、复制全部、清空与展开详情；同时新增跨端契约一致性测试 `plugin-log-contract.test.ts`。

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Dependencies:
  - `T001`（`/home/xthintain/gitRepo/waw/tui/src/plugin/plugin-log.ts`）
  - `T002`（`/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugin/plugin-log-store.ts`, `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/lib/plugin-logs.ts`, `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/agent/tui-host-api/plugins.ts`）
- Relevant files:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/components/settings/PluginsPanel.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/settings-controls.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/agent/tui-host-api/index.ts` (read-only barrel)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/agent/tui-types.test.ts` (read-only reference for contract parity test)

## Owned Paths (Strict Scope)

- Allowed to create / modify:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/components/settings/PluginLogPanel.tsx` (new)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/components/settings/PluginsPanel.tsx` (modify)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/settings-controls.css` (modify)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/components/settings/PluginLogPanel.test.tsx` (new)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugin/plugin-log-contract.test.ts` (new)
- Forbidden / Non-goals:
  - **禁止**在 `components/settings/` 内直接 `import` `tui-host-transport` 或 `tui-host-api/plugins`（必须走 `../../agent/tui-host-api` 分组入口，否则 `pnpm lint` 的 `desktop-components-no-bridge` 会失败）。
  - **禁止**修改 `tui/`、`boot.ts`、`sources.ts`、`loader.ts`、`extras.ts` 或 `plugin-log-store.ts`。
  - **禁止**运行 `git commit` / `git push`。

## Preserved Invariants & Boundary Constraints

- `PluginsPanel.tsx` 保持原有「已安装」列表与「安装 skill」区域功能、搜索、分页、开关控制完全不变；仅挂载 `<PluginLogPanel />`。
- 所有 CSS 变量沿用 `styles/base.css` 公开变量（`--surface`、`--surface-muted`、`--border`、`--ink`、`--muted`、`--faint`、`--accent`、`--danger`、`--warn`），确保浅色/深色/壁纸主题下对比度可读且无水平溢出。
- 避免将 `PluginsPanel.tsx` 写成超长 god-file：日志展示逻辑与状态完全放在 `PluginLogPanel.tsx`（内部保持精简清晰）。

## Implementation Steps

1. **创建 `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/components/settings/PluginLogPanel.tsx`**：
   - 从 `../../agent/tui-host-api` 导入 `tuiClearPluginLogs`, `tuiFetchPluginLogs`。
   - 从 `../../plugin/plugin-log-store` 导入 `clearPluginUiLogs`, `getPluginLogs`, `subscribePluginLogs`, `type PluginLogLevel`, `type PluginLogSide`。
   - 从 `../../lib/plugin-logs` 导入 `filterPluginLogs`, `formatPluginLogTime`, `formatPluginLogsJsonl`, `mergePluginLogs`。
   - 状态与交互：
     - `open`（默认 `false` 折叠）：折叠按钮显示「插件日志」、当前合并后（或 UI + 已拉取 Host）总数徽标、若有 `error`/`warn` 计数则显示警示 chip；
     - `useSyncExternalStore(subscribePluginLogs, getPluginLogs)` 订阅实时 UI 日志；
     - 展开时（`useEffect` 监听 `open`）自动调用 `refresh()` 拉取 `tuiFetchPluginLogs({ limit: 500 })` 存入 `hostLogs` state；若拉取失败，设置 `hostError` 提示（仍保留并展示本地 UI 日志）；
     - 合并：`const merged = useMemo(() => mergePluginLogs(hostLogs, uiLogs), [hostLogs, uiLogs])`；
     - 筛选器：
       - `side`：`all`（全部）/ `host`（Host）/ `ui`（UI）
       - `level`：`all`（全部）/ `error`（Error）/ `warn`（Warn）/ `info`（Info）/ `debug`（Debug）
       - `query`：插件名 / 关键词搜索框（`aria-label="搜索插件日志"`）
     - 操作按钮：
       - `刷新`（禁用防重 `loading`）
       - `复制全部`（调用 `navigator.clipboard?.writeText(formatPluginLogsJsonl(filtered))`，显示简短「已复制」状态；无 clipboard 时给出温和提示而非抛未捕获异常）
       - `清空`（并发调用 `clearPluginUiLogs()` 与 `await tuiClearPluginLogs()`，同步清 `hostLogs`；如宿主机返回失败则展示错误提示）
     - 日志列表区（可滚动容器 `max-height: 320px`）：
       - 空状态展示「暂无插件日志。」或「没有匹配的插件日志。」
       - 每条渲染：时间（`formatPluginLogTime(entry.ts)`）、`side` 徽标（`HOST` / `UI`）、`level` 徽标、阶段 `stage`、插件名 `plugin`（若有）、耗时 `${durationMs}ms`（若有）、`message`；
       - 当 `entry.detail` 存在时提供可点击展开/收起的小按钮（`详情` / `收起`），展开后渲染 `<pre className="plugin-log-detail">{entry.detail}</pre>`。
2. **修改 `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/components/settings/PluginsPanel.tsx`**：
   - 导入 `{ PluginLogPanel } from './PluginLogPanel'`；
   - 在已安装列表（及分页器）之后、`<h4 className="settings-subhead">安装 skill</h4>` 之前挂载 `<PluginLogPanel />`（带 `<h4 className="settings-subhead">诊断日志</h4>` 或直接在 `PluginLogPanel` 内渲染统一小标题）。
3. **修改 `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/settings-controls.css`**：
   - 在文件末尾 `/* 插件列表 */` 之后新增 `/* 插件日志 */` 区块：
     - `.plugin-log-panel`、`.plugin-log-head`、`.plugin-log-controls`、`.plugin-log-actions`、`.plugin-log-list`（`max-height: 320px; overflow: auto;`）、`.plugin-log-row`、`.plugin-log-meta`、`.plugin-log-msg`（`word-break: break-word;`）、`.plugin-log-detail`（`white-space: pre-wrap; overflow-x: auto; max-height: 180px;`）以及 `.chip.err` / `.chip.warn` 配色样式。
4. **创建 `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/components/settings/PluginLogPanel.test.tsx`**：
   - 使用 `// @vitest-environment jsdom`、`@testing-library/react`（`render`, `fireEvent`, `waitFor`, `cleanup`）。
   - Mock `../../agent/tui-host-api` 的 `tuiFetchPluginLogs` 与 `tuiClearPluginLogs`。
   - 覆盖测试：
     - 折叠态显示总条数与错误计数，点击展开后拉取 Host 日志并与 UI 日志按 `id` 去重合并渲染；
     - 筛选 `side`（`Host` / `UI`）、`level`（`Error` / `Warn` / `Info`）与插件关键词搜索；
     - 点击单条 `详情` 按钮展开/收起 `detail`；
     - 点击 `复制全部` 调用 `navigator.clipboard.writeText` 输出包含筛选后日志的 JSONL；
     - 点击 `清空` 清空 UI Store 并调用 `tuiClearPluginLogs()`。
5. **创建 `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugin/plugin-log-contract.test.ts`**：
   - 参照 `desktop/agent-desktop/src/agent/tui-types.test.ts`，用 `readFileSync` 读取 `tui/src/plugin/plugin-log.ts` 与 `desktop/agent-desktop/src/plugin/plugin-log-store.ts`，断言两端的 `PLUGIN_LOG_SIDES`、`PLUGIN_LOG_LEVELS`、`PLUGIN_LOG_STAGES` 字面量集合及 `PluginLogEntry` 接口字段集合 100% 一致（确保两端契约永不静默漂移，且不产生源码交叉 import）。

## Verification Gate

- `pnpm --dir desktop/agent-desktop exec vitest run src/components/settings/PluginLogPanel.test.tsx src/plugin/plugin-log-contract.test.ts src/plugin/plugin-log-store.test.ts src/plugin/backend/sources.test.ts src/plugin/backend/loader-extras-log.test.ts` -> expected: exit `0`。
- `pnpm --dir desktop/agent-desktop test && pnpm --dir desktop/agent-desktop build` -> expected: exit `0`。
- `pnpm lint` -> expected: exit `0`（确认 `desktop-components-no-bridge`、`tui-no-apps`、`desktop-no-apps` 全部通过）。

## Blocker Policy

如测试、类型检查或边界检查失败，立即停止并返回 `STATUS: BLOCKED` 或 `FAILED` 及完整命令输出。

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
