# agent-desktop ↔ 后端全量接线计划

> 范围：`desktop/agent-desktop`（UI 壳）对接 gateway / agent-service。  
> `web/` 为完整接线参考；桌面经 Vite alias 用 `@waw/shared-types`。  
> 状态：2026-10-14 — P0 已落地；盘点合并自桌面/agent-service/web 三份清单。

## 一、桌面前端功能体现状

| 功能体                | UI 入口                   | 数据源                                             | 后端                  | 状态                                  |
| --------------------- | ------------------------- | -------------------------------------------------- | --------------------- | ------------------------------------- |
| 鉴权                  | `llm/auth.ts`             | `/api/auth` + `waw.auth`                           | auth                  | ✅                                    |
| LLM Hub / 选模 / 探活 | ModelsPanel + ModelPicker | `/api/llm-hub`                                     | llm-hub               | ✅                                    |
| 工作区 / 会话列表     | SessionList               | boot hydrate REST（失败→fixtures）                 | workspaces / sessions | ⚠️ P0 读列表；打开/创建仍偏本地       |
| 发送 / 流式           | Composer → store.send     | live：WS `run`；demo：`playSteps`                  | `/agent`              | ⚠️ P0 主路径；事件子集                |
| Slash                 | Composer + `src/slash/*`  | parse/dispatch → expand / goal\|plan_control / run | 前端 + WS             | ⚠️ P0 已有；workflow/open_panel 待 P2 |
| 中断                  | Esc / 命令                | live：`interrupt`；demo：AbortController           | WS                    | ⚠️                                    |
| 工具目录              | ToolsPanel                | 静态 `tools/catalog.ts`                            | tools                 | ❌ P1                                 |
| 应用设置              | Settings 通用             | localStorage                                       | settings              | ❌ P1                                 |
| 插件                  | 本地 `.plugin.mjs` loader | 内存                                               | plugin-hub            | ❌ P2（Hub）                          |
| 命令面板              | Ctrl+K                    | 本地 registry                                      | —                     | ✅                                    |
| 目录浏览              | FolderBrowser             | Tauri fs（可对齐 browse）                          | workspaces/browse     | ⚠️                                    |
| 专注/标准             | ModeDock                  | UI                                                 | —                     | ✅                                    |
| 工作流 UI             | —                         | —                                                  | workflows             | ❌ P2                                 |
| HITL                  | —                         | —                                                  | WS hitl_*             | ❌ P2                                 |
| 远程                  | RemoteDialog              | 本地                                               | remote-*              | ❌ P3                                 |
| bdy / 树              | —                         | —                                                  | tree / bdy            | ❌ P3                                 |
| 上传                  | —                         | —                                                  | gateway uploads       | ❌ P2+                                |

## 二、后端模块 → 前端增量

| 后端域                 | 通道                        | 桌面应对                                         | 阶段  |
| ---------------------- | --------------------------- | ------------------------------------------------ | ----- |
| auth / llm-hub         | HTTP                        | 已有                                             | —     |
| sessions / workspaces  | HTTP                        | 列表+hydrate；打开/创建/归档对齐 API             | P0→P1 |
| agent WS               | `/agent`                    | run/sync/interrupt；补 queue/resume/history/HITL | P0→P2 |
| slash                  | 客户端                      | 已移植子集；`$` 资源接 plugin-hub                | P0→P2 |
| settings / tools       | HTTP                        | 设置同步；catalog 活数据                         | P1    |
| plugin-hub             | HTTP + WS `plugins_updated` | Settings 插件页                                  | P2    |
| workflows              | HTTP + WS                   | `/workflow` + 面板                               | P2    |
| plans / goals / HITL   | WS                          | 条带 UI + GlobalHitl                             | P2    |
| remote / bdy / uploads | HTTP(/WS)                   | 后置                                             | P3    |
| scheduler/mcp/ocr/git… | 工具面                      | 随 run 工具卡，不单开页                          | —     |

**Gateway 代理缺口（走 gateway 时注意）**

- `GET /tools/catalog`、`POST /plugin-hub/import`：agent 有、gateway `agent-proxy` 可能未挂 — P1/P2 前核对或直连/补代理。

## 三、镜像 web 的最小清单（parity）

来自 web 接线盘点，桌面应对齐：

1. WS 单例 + `{ event:'agent', data }` + `sync` / `run` / `interrupt` / `queue`
2. 乐观 transcript + `run_started` / token / tool_* / `memory_sync` / 终态（P0 已有简化版）
3. Slash：parse → expand **或** goal/plan WS / workflow HTTP / open panel
4. 会话列表 REST；历史与 run **只走 WS**
5. 其后：llm-hub（已有）→ settings/tools → plugin-hub → workflows/HITL

**WS 控制**：`run` · `queue` · `interrupt` · `hitl_response` · `sync` · `history_load` · `resume` · `goal_control` · `plan_control` · `regenerate`  
**WS 事件（须逐步接）**：`token` · `thinking` · `tool_*` · `human_in_the_loop` · `hitl_resolved` · `done` · `error` · `interrupted` · `memory_sync` · `history_page` · `goal_*` · `plan_updated` · `run_started` · `context_stats` · `run_timing` · `run_ended` · `queued` · `plugins_updated` · `session_updated` · `workflow_run_updated`

## 四、实施原则

1. 契约：`@waw/shared-types`，不自造事件类型。
2. 行为镜像 web；桌面 UI 自绘。
3. `VITE_DESKTOP_DEMO=1` 强制 fixtures。
4. 验证：`pnpm start:local`（8787）+ `pnpm tauri:dev`。

## 五、交付清单

### P0（已完成）

- [x] Vite `/api` + `/agent`；alias shared-types
- [x] sessions/workspaces HTTP 客户端 + boot hydrate
- [x] WS 单例；send→run；简化 stream 分发
- [x] slash 移植 + Suggest；goal/plan_control 通路

### P1（下一步）

- [ ] 打开/创建/归档/删除会话与工作区走 REST（替换 Dialogs 纯本地）
- [ ] `GET/PUT /settings` 与 app-settings 合并
- [ ] tools 列表/catalog 活数据（确认 gateway 代理）
- [ ] stream：`thinking` / `context_stats` / `queue`

### P2

- [ ] plugin-hub UI + `$` 补全资源
- [ ] workflows slash + 最小面板
- [ ] HITL 弹窗；plan/goal 状态条
- [ ] 附件上传

### P3

- [ ] remote-targets / remote-agents
- [ ] bdy / engineering-tree（可参照 web）

## 六、回滚

- `VITE_DESKTOP_DEMO=1` 或 revert 接线提交；不改 agent-service 协议。
