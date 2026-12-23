# 系统架构

> 架构文档。已填充核心闭环（鉴权 + 流式 agent + 聊天 UI），多步编排/HITL/会话持久化随扩展细化。

## 1. 系统架构图

```
                       ┌──────────────────────────────────────────┐
   浏览器 dashboard ──► │  gateway (NestJS)                        │
   (React + Vite, CSR)  │  - 路由 / 鉴权(OAuth2+JWT) / WebSocket 接入 │
                       └───────┬───────────────┬──────────────────┘
                               │ HTTP/gRPC     │ WebSocket（转发）
                ┌──────────────┴───┐   ┌───────┴──────────────┐
                ▼                  ▼   ▼                      ▼
   ┌────────────────────┐  ┌──────────────────┐   ┌─────────────────────┐
   │ agent-service       │  │ auth-service     │   │ workspace-service   │
   │ NestJS + 自研 runner│  │ NestJS + Prisma  │   │ (预留，留空)         │
   │ WebSocket + Hub     │  │ OAuth2 + 本地账号│   │ 会话/项目/工具管理   │
   │ + SSH Remote Bridge │  │                  │   │                     │
   └─────────┬──────────┘  └────────┬─────────┘   └─────────────────────┘
             │                      │
             │ SSH（可选会话绑定）   │
             ▼                      │
   ┌─────────────────────┐          │
   │ waw-remote-agent    │          │
   │ Go 无 UI 工具面      │          │
   └─────────────────────┘          │
             │                      │
             │   共享基础设施（infra/docker-compose）
             ▼                      ▼
   ┌──────────┐  ┌─────────┐  ┌─────────┐  ┌──────────┐  ┌──────────┐
   │PostgreSQL│  │  Redis  │  │  Nacos  │  │  MinIO   │  │ Unleash  │
   │  (主库)  │  │(缓存/会话)│ │(配置+发现)│ │(文件存储)│ │(特性开关)│
   └──────────┘  └─────────┘  └─────────┘  └──────────┘  └──────────┘
```

远程 Agent 说明见 [`docs/plans/2026-08-15-ssh-go-remote-agent.md`](plans/2026-08-15-ssh-go-remote-agent.md)。LLM Hub 始终本机；远端仅工具执行。

## 2. 微服务划分（最小闭环）

| 服务              | 职责                                                     | 对外暴露                     | 不负责                       |
| ----------------- | -------------------------------------------------------- | ---------------------------- | ---------------------------- |
| gateway           | 路由、鉴权、WebSocket 接入、聚合                         | HTTP :3000 / WS :3000        | 业务逻辑                     |
| agent-service     | agent 运行时、流式输出、中断、LLM Hub、SSH Remote Bridge | WS :3001/agent（经 gateway） | 用户管理；远端不持有 API Key |
| auth-service      | OAuth2 登录、本地账号、JWT 签发/刷新                     | 内部 HTTP（经 gateway）      | agent 执行                   |
| workspace-service | 会话/项目/工具/记忆管理（骨架阶段预留）                  | —                            | —                            |

> 预留原则：workspace-service 骨架阶段只留目录 + README，不实现，避免提前堆代码。

### 2.1 模块边界与依赖方向（可执行门禁）

边界由 `scripts/check-boundaries.mjs` + 根 ESLint 按目录规则共同约束；`scripts/boundaries-baseline.json` 是**存量债务**清单，**只减不增**（P7 起为 0 条）。

| 区域                                     | 允许依赖                           | 禁止依赖                                                                                       |
| ---------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------- |
| `packages/shared-types`                  | 无（契约叶子）                     | 任何 `@waw/*` 包、services/web/tui/desktop                                                     |
| 其他 `packages/*`                        | 其他 packages、第三方库            | services / web / tui / desktop                                                                 |
| `services/*`                             | packages、共享基础设施             | web / tui / desktop；其他服务的源码包                                                          |
| `web` / `tui`                            | packages、自己的 `src`             | services / desktop / 对方源码                                                                  |
| `tui` → `native/waw-tools`（sidecar）    | stdio 4 字节大端 JSON-RPC 协议调用 | 源码互相 import；Rust 读 TS 配置/做权限判断（62 项已迁工具 Rust-only，缺失二进制 fail-closed） |
| `desktop/agent-desktop`                  | packages、自己的 `src`             | services / web / tui 源码（唯一例外：工具能力字典的可比性测试）                                |
| desktop `components/` `main/` `sidebar/` | `agent/tui-host-api`（分组入口）   | `agent/tui-host-transport`、单个 `tui-host-api/*` 域模块                                       |
| agent-service `api/`                     | business、shared、config、workflow | 直接使用 Prisma（`db/`）                                                                       |
| agent-service `business/`                | business、shared、config、workflow | `api/`、`agents/`（逆向依赖）                                                                  |
| agent-service `shared/`、`config/`       | 同层、packages                     | `business/`、`api/`、`agents/`                                                                 |
| `workflow/graph/`                        | 自身、shared-types、同域纯函数     | `node:fs`、`@nestjs/*`、`prisma`、runner/worker                                                |
| `web/src/{stores,lib,hooks}`             | services、lib、types               | `components/chat/*`（公共入口 `components/chat/public` 除外）                                  |
| `web/src/components/ui`                  | 通用组件                           | `components/models/*`                                                                          |

门禁命令：

```bash
node scripts/check-boundaries.mjs            # 新增违规即失败（对比基线）
node scripts/check-boundaries.mjs --report   # 按规则统计
node scripts/check-boundaries.mjs --cycles   # 循环依赖报告（仅报告）
pnpm lint                                    # ESLint + 边界检查
```

新增依赖方向前先改本表与脚本规则；基线中出现新条目视为失败。

**契约归属（P7 收口）**

| 契约                                                                           | 唯一来源                                      | 使用方                                                             |
| ------------------------------------------------------------------------------ | --------------------------------------------- | ------------------------------------------------------------------ |
| `AuthResult`                                                                   | `packages/shared-types/src/auth.ts`           | auth-service（签发）、web（消费）                                  |
| `LlmWireFormat` / `LlmAuthStrategy` / `LlmMessage` / user content 块           | `packages/shared-types/src/{llm,llm-wire}.ts` | `@waw/llm-compat`、agent-service                                   |
| TUI 宿主 wire 叶子类型（工具状态、附件元信息、文件改动、汇报、画廊、后台任务） | `packages/shared-types/src/tui-wire.ts`       | tui（别名 re-export）、desktop 壳                                  |
| web 事件名                                                                     | `packages/shared-types/src/agent-events.ts`   | tui 的 `WEB_EVENT_CARRIERS`（`tui/test/web-event-parity.test.ts`） |

**已知重复、刻意暂不合并**（改一处要同步另一处，测试会提醒）：

- `StreamBlock`：TUI 内核块带 `callId`/`taskId`/`stats`，TUI 渲染块另有 `expanded`/`live`，desktop 只取渲染所需字段；合并属于协议变更。
- `AgentEvent` vs `TuiAgentEvent`：desktop 是子集，另有桥接层合成的 `host`/`host_restarted`/`stream_gap`；由 `desktop/agent-desktop/src/agent/tui-types.test.ts` 断言"桌面不发明宿主没有的事件"。
- `ContextStats`（`reason` 字面量联合 vs string）、`Suggestion`（`sessionId` 必填 vs 可选）、`ParallelTask`（desktop 少 `aside`）：差异见 `tui-wire.ts` 头注释，不强行合并。
- `normalize-markdown.ts`：web / tui / desktop 三份已漂移，未合并；`slash/parse.ts` 与 `tool-output-sanitize.ts` 目前逐字节一致，由 `web/test/shared-frontend-utils.test.ts` 守住。
- 工具能力字典 `tool-catalog.ts`：web 与 desktop 各一份 + 可比性测试（`desktop/agent-desktop/src/tools/catalog.test.ts`）。
- `apply-patch-text.ts` 与 `text-file-encoding.ts`：agent-service（`business/tools/host/`）与 tui（`agent/tools/`）各一份，TUI 不得 import agent-service 源码；改编码支持要两处同步，各自 `apply-patch*-encoding/-text` 测试覆盖同一组用例（UTF-8 / BOM / UTF-16LE/BE / 拒绝 GB18030 与无 BOM UTF-16）。P5 Rust-only 收口后，TUI 侧 `apply-patch-text.ts` 继续保留，供远端工作区 `agent/remote/adapters.ts` 与 `native-runtime.ts`（`edits` ledger 解析）使用。
- `native/waw-tools` sidecar 执行层边界（P5 Rust-only 收口）：62 个已迁工具为 Rust-only（`WAW_TOOL_RUNTIME=ts|shadow` 已移除；`kernelFeed` / `http-host` 统一注入 `WawTools`）；TS 仅保留定义/schema/审批与显式例外——远端 `fs::*`/`cmd::apply_patch`（`remote/adapters.ts`）、远端 `spec::*`（`host.fallbackTs` → `remoteSpecIo`）、Lua `code::syntax`（`NATIVE_SYNTAX_FALLBACK` → `luaparse`）、`shell::exec` 原生 job 仅 POSIX（Windows 走 `shell-exec.ts`）以及 `bdy::{rm,cp,mv}` HITL 确认（`bdyConfirmGate`）。

**改动规则（必须遵守）**：所有后续改动与重构按根 `CLAUDE.md`「模块与方法隔离」执行（`AGENTS.md` 有同文摘要）。落到本节的约束是：依赖方向单向且只走公开入口；跨端契约只在 `@waw/shared-types`，副本必须有一致性测试；纯逻辑与副作用分离，跨模块依赖经端口注入；拆分/搬迁只做移动，行为变化另起提交。门禁为 `pnpm lint`（ESLint + `check-boundaries`），基线保持为空——新增依赖方向要先改本节与脚本规则，不得加基线。

## 3. 关键数据流

### 3.1 agent 流式运行

浏览器 → gateway(WS 接入) → agent-service(WS /agent) → 自研 runner（LLM Provider，无 key 时走 stub）→ 流式 `token` / `thinking` 经 WS 回浏览器（gateway **50ms 合并**连续同类帧）。`thinking` 与正文分离：流式时消息气泡顶部横幅滚动预览；结束后折叠进正文时间线（默认可展开）。

- 握手鉴权：连接 URL 携 `?token=<access jwt>`，agent-service 校验 access 类型后绑定 userId。
- **requestId 由服务端生成**：`run` 消息到达后 agent-service 生成 requestId，先回推一条 `tool_call{tool:'session', args:{sessionId,requestId}}` 让前端绑定，随后 token/done/error 事件均带该 requestId。
- 中断走同一 WS 连接的反向消息 `{type:'interrupt', requestId}`，agent-service 按 requestId 取消对应 AbortController（WebSocket 双向的价值所在）。
- 会话隔离：InMemorySessionStore 按 (userId, sessionId) 隔离，`sessionId:'new'` 创建新会话。

### 3.2 注册/登录与 JWT 会话

- **本地账号（已实现）**：浏览器 → gateway(`POST /api/auth/local/{register,login}`) → auth-service（bcrypt 校验密码，签发 access+refresh JWT）→ 浏览器持久化 → 后续请求带 access token，gateway 守卫校验后转发。
- **刷新（已实现）**：`POST /api/auth/refresh` 携带 refresh token；auth-service 校验、做 token 轮换（旧 hash 失效、写新 hash 到 `User.refreshTokenHash`）。
- **refresh token 哈希用 SHA-256（非 bcrypt）**：JWT 长 > 72 字节，bcrypt 会截断到前 72 字节，共享前缀的不同 token 会产生相同哈希——故高熵 token 用 SHA-256 + timingSafeEqual，bcrypt 仅用于低熵密码。
- **OAuth2（占位 stub）**：`POST /api/auth/oauth/:provider` 诚实地返回 `OAUTH_UNCONFIGURED`，待用户在 `.env` 填 provider 配置后实现回调流程。

### 3.3 并行会话（TUI host / desktop）

主会话 run 进行中，桌面输入框提供「排队 / 并行」二选一。并行不新建顶层对话：

1. desktop `POST /tui-host/parallel {parentId, prompt}` → host 创建子 session（`kind='parallel'`、`parentId`、`parallel` 任务记录），起独立 run，SSE 事件带 `sessionId + requestId`。
2. 子会话 system prompt 要求先 `parallel::context` 读主会话快照，再 `parallel::conflict_check` 声明读写文件/资源；写文件前 `claim`，build/test/install 走进程级 `toolchain` 锁。
3. 结束时必须 `parallel::finish` 提交 `summary` / `files` / `verification`；host 用子会话 `FileEditLedger` 校正文件清单。失败 run 不生成伪总结。
4. 归并只写一条 ≤1.5 KB 通知（总结 + 文件路径）到主会话（在跑进 `notices`，空闲写一条 user 通知）+ 一个 `parallel` 流块；子会话完整对话不进入主上下文。
5. 子会话是完整 JSONL（meta 带 `parentId` / `parallel`），顶层 `/sessions` 过滤 `parentId`；`/parallel?parentId=` 合并 live + 冷记录，`/parallel/one|cancel|seen|remove` 供方块栏与抽屉使用。删除主会话级联删除子会话。

## 4. 跨切关注点

- **日志（Q72）**：pino 结构化日志，request id 由 gateway 生成、向下游透传；错误响应带 request id。
- **配置**：核心本地路径走 `.env`（各服务启动即读）；Nacos 是**可选容器**，仅在显式启用的部署里承担配置/发现，不作为启动前提。
- **Feature Flags（Unleash）**：gateway 侧评估，agent-service 侧按 flag 切换行为。
- **可调试性**：开发环境 docker-compose 一键复现生产同款日志格式。

## 5. 后续细化（待功能填充时）

- ~~会话上下文 memory / 断点续联~~：已落地（见 §7）；**Redis L2 热缓存 + 防抖刷 PG** 已接入。
- ~~聊天 Markdown + 附件上传~~：已落地（见 §8）；agent 侧暂为文本 enrichment，后续可接多模态/读文件工具。
- ~~侧栏 Agents / 会话 / 工具~~：已落地目录 HTTP（agent-service `/agents` `/sessions` `/tools`，经 gateway `/api/*` 代理）+ 前端导航页；会话仍为进程内 SessionStore，workspace-service + PostgreSQL 为持久化升级路径。
- 会话列表持久化：当前 SessionStore 仍为内存元数据；workspace-service + PostgreSQL 承载多端会话目录。
- 多步编排：**自研图引擎**（`workflow/`，见下条的 node kinds + per-run worker）是唯一路径；LangGraph.js 只是早期参考，不是升级目标。
- **工作流图引擎（一期）**：运行入口保留在工具 Hub；「工作流」页管理模板，并提供 LiteGraph 画布用于新建/编辑模板、自动排布缺少 `_meta.ui` 的图、画布内校验、选择会话后直接 Run/取消与节点状态着色。节点目录对齐 ComfyUI（`INPUT_TYPES`/`RETURN_TYPES`/槽位类型校验 + `GET /api/workflows/object_info`）。内置工具 `workflow_list_nodes` / `workflow_get_node_info` / `workflow_validate` / `workflow_save_template` / `workflow_run` / `workflow_build_link` 供模型直接建图；画布 Run 与工具 Hub Run 共用 `workflowsApi` + `useWorkflowRunStore`，Chat 输入区上方挂载默认折叠的本会话 Run 进度轨。**Run 隔离**：每 Run 独立目录 + Abort 管道；Linux 优先直接 cgroup，否则 `systemd-run --user` 瞬时 slice（`MemoryMax`/`CPUQuota`/`TasksMax`）。**默认 per-run worker**：父进程只编排，经 `systemd-run --slice=…`（或退化直 spawn）拉起 `workflow/worker/worker-main`，worker 内 Nest ApplicationContext 自举 LLM/工具/DB 后执行整图（含 Agent）；`result.json` 回传。单测可用 `WORKFLOW_INLINE=1`。shell 子进程仍继承同一 slice。内置节点以 `workflow/nodes/kinds` 的 `NodeKind`（`def` + `execute`）为唯一源；`object_info` 与 executor 均由其派生。
- 数据库 ER 图（auth-service 用户表已含 `refreshTokenHash`、workspace-service 会话/项目表）。
- 分布式追踪：待出现跨服务追踪需求时评估 OpenTelemetry；当前不依赖 Nacos 服务发现。

## 6. 工具/harness 补全计划（P0–P6，按 Q74 分阶段闭环）

> 选型（Q73 证据见 `project-principles.md` §二）：工具定义/执行用 **MCP 标准**（`ToolDefinition` name+description+JSON Schema inputSchema，`CallToolResult` content blocks）；LLM 调用用 **OpenAI tool_use** 协议（messages+tools，delta.tool_calls）。两者 inputSchema 同为 JSON Schema，兼容。harness = `ToolRegistry` + `ToolExecutor`，统一注册内置工具与外部 MCP server 工具。

| 阶段 | 状态        | 内容                                                                                               | 依赖    | 可验证                                              |
| ---- | ----------- | -------------------------------------------------------------------------------------------------- | ------- | --------------------------------------------------- |
| P0   | ✅          | 契约 + 选型固化：shared-types 加 `ToolDefinition`/`CallToolResult`；docs 记选型                    | —       | typecheck + 文档                                    |
| P1   | ✅          | harness 本体：`ToolRegistry`+`ToolExecutor` + 内置 echo/calculator/datetime/http_fetch/human_input | —       | 单测                                                |
| P2   | ✅          | 外部 MCP 连接：`@modelcontextprotocol/sdk` client，统一注册内置+外部工具                           | MCP SDK | 单测(mock server)                                   |
| P3   | ✅          | LLM 工具能力：`LlmProvider` 加 `tools` + tool_call；OpenAI 解析 `delta.tool_calls`；Stub 模拟      | P0      | 单测                                                |
| P4   | ✅          | Runner 工具循环 + HITL 暂停等 `hitl_response` + 中断贯通                                           | P1/P3   | 单测                                                |
| P5   | ✅          | gateway 转发 + 前端工具展示与 HITL UI                                                              | P4      | WS e2e（stub：session→echo→tool_result→token→done） |
| P6   | ✅ 配置就绪 | browser-use 等经 `MCP_SERVERS` stdio 接入（见 `.env.example`）；无 API Key 不强制拉起              | P2/P4   | 配置文档 + MCP client 单测                          |

- 分层（Q9）：`agents/agent-runner.ts`（编排）→ `business/tool-registry.ts`/`tool-executor.ts`（harness）→ `business/llm-provider.ts`（模型）→ `business/tools/*`（内置工具）。依赖方向向下，工具执行不反向依赖 runner。
- 可观测（Q72）：每次 tool_call/tool_result 落日志，带 requestId/callId/tool/args 摘要/耗时。
- 构建轻量（Q71）：P1 不引新依赖（内置工具用 Node 内置 + fetch）；P2 引 MCP SDK 后对照 §四基线补测构建时间。
- **插件 Hub（本地化 + 工具发现）**：元数据 `PLUGIN_HUB_STORE_PATH`；包体 `PLUGIN_INSTALL_ROOT/<id>`。**进程生命周期（单一路径）**：agent-service 启动 / `POST /plugin-hub/refresh-slots` **只检查**已安装与 `MCP_SERVERS` 配置（命令/安装目录/路径），**不拉起** stdio。模型经 `tool::search`（可用上次连接缓存的工具名）→ `tool::load` **才启用**对应 MCP 进程并注册 schema；工具执行同样会确保进程在线。闲置 **15 分钟**（无在途调用）关闭进程，再次 load/调用再拉起。`reload_plugin` 单条会重拉；`reloadAll` 只重连当前已在线的进程。失败重试仅针对「曾经 load 失败」的条目。内置工具始终完整可用。模型工具另含：`search_plugins` / `install_plugin` / `list_plugins` / `configure_plugin` / `reload_plugin` / `uninstall_plugin`。

## 7. 上下文 memory 与断点续联

> Q71：不引入 LangGraph，自研轻量 `ConversationMemory` + checkpoint。
> Q55：热路径 **L1 进程内存 → L2 Redis → 防抖异步刷 PostgreSQL**（300ms 合并；checkpoint / clear / purge 立即 flush）。Redis 不可用时降级 L1+防抖 PG，不阻断对话。

| 能力       | 机制                                                                                                                                                                                                                                                                                      |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 多轮上下文 | `run` 时把会话 LLM messages 作为 `history` 回喂；每轮 `onMessagesUpdate` 写 L1/Redis，防抖落 PG                                                                                                                                                                                           |
| UI 还原    | 并行存 `SessionMessage[]`；重连 `sync` → hydrate（Redis 优先，否则 PG）→ `memory_sync`                                                                                                                                                                                                    |
| 中断/断线  | 产 `interrupted` 事件 + 存 checkpoint（`interrupted` / `awaiting_hitl`），立即刷盘                                                                                                                                                                                                        |
| 续联       | 控制消息 `resume`：HITL 重发 prompt，或带「继续完成」提示从中断点续跑                                                                                                                                                                                                                     |
| 上下文压缩 | 跨对话：达阈值异步模型压缩，下轮 run 合并；**run 内硬上限**：单轮累积超窗口 90% 即中断本轮 → 抽取式压缩全量 memory → 复用同一 requestId/delivery 自动续跑（前端气泡无缝）                                                                                                                 |
| 前端       | `sessionStorage.waw.sessionId`；连上后自动 `sync`；断点条「继续」                                                                                                                                                                                                                         |
| 实时通道   | **WebSocket**（双向：`interrupt` / `hitl_response`）；gateway **50ms token 合并**降帧，不做硬限频；不改 SSE                                                                                                                                                                               |
| 向用户展示 | `ui::present` → **聊天主栏**隔离 iframe（默认九宫格，非全局弹窗）；可选 `css`/`html`；`hitl_response` 为 `{action,selected,comment}`；文件预览 `GET /api/present/:callId/:itemId`；`provenance` + 审计 `present.indexed/shown/previewed/resolved/dropped`（shown 的 surface=`chat_main`） |

**`ui::present` 归属与审计（只走日志，不落库、无独立后台页）**：checkpoint/HITL 载荷里每项带 `provenance`（不含绝对路径与文件字节）。工作区文件预览缓存只索引 `absPath`；`dataUrl` 只暂存字节并记 sha256。生命周期：`indexed` → `shown`（`surface=hitl_sandbox`）→ `previewed`（`surface=present_preview_http`）→ `resolved` → `dropped`。缓存周期：等待 HITL **hold 30min**；选择/中断后 **grace 60s** 再清索引；15s sweep 兜底。`dropped.reason`=`hold_ttl|resolved_grace|sweep|explicit`。不落 dataUrl/body。查询：`journalctl --user -u waw-agent-service | grep '"module":"present-audit"'`。本地 `pnpm start:local` 同字段在 agent-service stdout。

协议增量：`sync` / `resume` 控制消息；`memory_sync` / `interrupted` / `plan_updated` / `goal_updated` 事件（见 `@waw/shared-types`）。

### 3.2 Plan 模式与 Goal

产品 Plan / TODO 状态机、存储与 HITL 见 [`docs/plans/plan-mode.md`](../plans/plan-mode.md)。摘要：

- TODO 权威在工作区 `.waw/plans/` + UI；模型只见 `currentTodo`。
- **结束是显式动作**：最后一项完成不会自动把计划置为 `done`；模型须调用 `cmd::plan::update`（`done` 要求所有 must todo 已 completed/skipped，可由 `active` 重新打开）。must todo 全关但计划仍 `active` 时，续跑与 TUI 每轮注入「结束计划」提醒（`MAX_CLOSE_REMINDERS` 上限），而不是普通续跑提示。
- **计划随对话保存**：TUI 每轮前把紧凑 TODO 快照注入对话（仅在计划变化时刷新），并按会话存 `<configDir>/plan-snapshots/<sessionId>.json`；宿主启动时把当前 workspace root 缺失的 `active` 计划补回（`done`/`paused`/`cleared` 不复活），崩溃遗留的 `running` run 在其计划仍活跃时自动续跑。
- 规则唯一来源是 `@waw/plan-core`：`normalizePlan`/`currentTodo`/`mustTodos`、模板、续跑判定（含 `buildPlanClosePrompt`），以及意图 → 链路书的 `TASK_ROUTES`（`planRoute(id)`）。TUI system prompt 的 router 由该表逐行渲染；摘要不给 `playbook` 字段，因为 `kind`+`weight` 推不出链路。
- **状态根不是安装目录**：自包含宿主 bundle 以 `host-bundle.json` 自识别，`.waw` 落在 `$TUI_CONFIG_DIR/workspace`（`WAW_WS_ROOT` 优先）。此前用进程 cwd（即 bundle 目录）做根，每次重打包都会删掉计划文件。
- Run 结束续跑：**Goal 优先**，否则 Plan（仅 `active` 且有未完成 must-do）。
- 工程向 Q74 计划文档仍写在 `docs/plans/` 或 `docs/superpowers/plans/`，与产品 Plan 目录命名空间分离（产品落盘在 workspace `.waw/plans`）。

Redis key：`waw:mem:{userId}:{sessionId}`（TTL 7d）；`REDIS_HOST` / `REDIS_PORT` / `REDIS_ENABLED`。

## 8. 聊天 Markdown 与附件上传

> 阈值：≤16MB 直传，>16MB 且 ≤50MB 分块；MIME 白名单（图片 / PDF / 文本 / 常见 Office）；客户端 SHA-256 秒传、图片压缩、分块并行（上限 3）；网关每用户每小时 10 次 init 限流。

| 层                    | 职责                                                                        |
| --------------------- | --------------------------------------------------------------------------- |
| `@waw/shared-types`   | `Attachment` / `UPLOAD_POLICY` / `run.attachments`                          |
| gateway `api/uploads` | init → PUT content/parts → complete；GET meta/content                       |
| 存储                  | 配置 `MINIO_*` 用 MinIO；否则本地 `UPLOAD_LOCAL_DIR`（默认 `data/uploads`） |
| web                   | `MarkdownBody`（GFM + sanitize）；`uploadFile`；Chat 附件芯片 / 拖拽粘贴    |
| agent-service         | `run` 附带 `attachments`，把文件名与 URL 拼进 LLM 输入（暂不读字节/多模态） |

环境变量见 `services/gateway/.env.example`（`MINIO_ENDPOINT` / `MINIO_BUCKET` / `PUBLIC_API_BASE` / `UPLOAD_LOCAL_DIR`）。
