# T001–T006 Plugin Logging System 独立验证报告（`VERIFY.md`）

- **Date**: `2026-12-30`
- **Waves**: Wave 1 (`T001` ∥ `T002`) → Wave 2 (`T003` ∥ `T004` ∥ `T005` ∥ `T006`)
- **Doc Author**: `Gemini Hydrogen (High)`
- **Executors**: `Gemini Helium (High)` × 6
- **Verifier**: Main conversation model (Tier 1)

## 验证门禁结果

| 门禁                                                                                                                                                                                         | 结果                                                      |
| :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------- |
| `pnpm --dir desktop/agent-desktop build`                                                                                                                                                     | `exit 0` (`tsc --noEmit && vite build`)                   |
| `pnpm --dir desktop/agent-desktop test`                                                                                                                                                      | `exit 0`（`160/160` files, `1173/1173` tests）            |
| `pnpm --filter @waw/tui exec vitest run test/plugin-log.test.ts test/host-plugin-logs.test.ts test/plugin-loader.test.ts src/host/host-route-gates.test.ts src/host/session-plugins.test.ts` | `exit 0`（`5/5` files, `54/54` tests）                    |
| `pnpm lint`                                                                                                                                                                                  | `exit 0`（ESLint + 边界检查 `1761` 文件，基线 0，新增 0） |

## 交付清单

- **宿主端 (`tui/`)**：
  - `tui/src/plugin/plugin-log.ts`：统一契约、脱敏（`X-WAW-Token`、`Authorization`、`Bearer`、`token`/`apiKey`/`sk-...`、`data:...;base64,...`）、500 条环形缓冲区、`<configDir>/logs/plugins.jsonl` 持久化（512 KB 滚动）。
  - `tui/src/plugin/loader.ts`、`tui/src/host/session.ts`、`tui/src/host/plugin-routes.ts`：全链路埋点 + `GET/POST/DELETE /plugin-logs`。
- **桌面 UI 端 (`desktop/agent-desktop/`)**：
  - `desktop/agent-desktop/src/plugin/plugin-log-store.ts`：外部 store + `console` 镜像 + reporter 注入 + 脱敏。
  - `desktop/agent-desktop/src/lib/plugin-logs.ts`：合并/去重/筛选/格式化纯函数。
  - `desktop/agent-desktop/src/agent/tui-host-api/plugins.ts`：`tuiFetchPluginLogs`、`tuiPostPluginLog`（防递归）、`tuiClearPluginLogs`。
  - `desktop/agent-desktop/src/plugin/backend/{sources,boot,loader,extras}.ts`：`discover`/`fetch`/`resolve`/`import`/`eval`/`mount`/`extras`/`control`/`unload` 全链路埋点。
  - `desktop/agent-desktop/src/components/settings/PluginLogPanel.tsx`、`PluginsPanel.tsx`、`overlays/settings-controls.css`：可折叠日志查看器（筛选、详情展开、JSONL 复制、清空）。
  - `desktop/agent-desktop/src/plugin/plugin-log-contract.test.ts`：双端契约一致性守卫。

## 后续注记

- `tui/src/plugin/loader.ts` 埋点后为 1082 行，后续可独立拆分目录扫描职责。
- 下一步：重启新版 WAW 后打开「设置 → 插件 → 诊断日志」，即可直接查看 `wallpaper` 插件在 `UI: missing · Host: loaded` 场景下的精确断点日志。
