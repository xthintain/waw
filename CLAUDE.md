# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目概览

WebUI AI Agent 工作区：多用户/团队通过浏览器创建、配置和运行 AI agent，并实时查看输出。当前代码已覆盖本地账号/JWT、WebSocket 流式会话与中断、工具调用与 HITL、MCP/插件 Hub、会话与 memory 持久化、工作流图执行、附件上传、SSH 远程工具执行，以及**工程树（百度网盘版本存储）**；`workspace-service` 仍是预留目录，不是实际持久化服务。

关键技术：Node.js 20+、NestJS、TypeScript、React + Vite（CSR）、Zustand、React Query、Prisma/PostgreSQL、pnpm workspace、Vitest、pino，以及一个内嵌的 Go 模块 `native/bdy-core`（百度网盘时间线）。文件默认落本地文件系统，可选 MinIO；Redis/Nacos/MinIO/Unleash 等 Docker 组件不是核心登录/聊天路径的启动前提。

架构决策与理由见 `docs/project-principles.md`，运行时细节见 `docs/architecture.md`，排查铁律与部署/测试纪律见 `AGENTS.md`（与本文件一起注入，冲突时以更严格者为准）。

## 常用命令

```bash
pnpm install                         # 安装全部 workspace 依赖
pnpm setup                           # 首次初始化 .env、嵌入式 PostgreSQL 和 Prisma schema
pnpm start:local                     # 推荐：跨平台本地运行，统一入口 http://127.0.0.1:8787
pnpm stop:local                      # 停止本地 orchestrator 和子进程
pnpm status:local                    # 查看本地运行状态（读 .waw/runtime.json）

pnpm dev                             # 高级热重载；需自行提供 PostgreSQL/固定端口环境
pnpm dev:backend                     # 只启动三个后端服务
pnpm build                           # 构建全部 workspace
pnpm build:backend                   # 构建 shared-types 和三个后端
pnpm build:bdy-core                  # 构建 Go 模块 native/bdy-core → dist/bdy-core
pnpm test                            # 运行有 test 脚本的 workspace 测试
pnpm lint                            # ESLint 全量检查
pnpm typecheck                       # TypeScript 全量类型检查
pnpm format:check                    # Prettier 检查
```

定向测试：

```bash
pnpm --filter @waw/agent-service test
pnpm --filter @waw/agent-service test -- test/plan-hitl.test.ts
pnpm --filter @waw/llm-compat test -- test/strict-schema.test.ts
cd native/bdy-core && go test ./...    # Go 侧测试（不在 pnpm test 范围内）
```

并非每个 workspace 都定义了 `test` 脚本；`logger`、`shared-types`、`dev-runtime` 当前没有独立测试命令。

其他已提供流程：

```bash
pnpm db:init                          # 确保 PostgreSQL 和 schema 可用（一次性）
pnpm db:serve                         # 确保数据库可用并保持嵌入式 PG 常驻
pnpm restart:backend                  # 重启本机后端
pnpm build:remote-agent               # 构建 Go SSH remote agent
pnpm smoke:slash / smoke:compress / smoke:stream / smoke:format
```

仅当需要可选基础设施时运行：

```bash
docker compose -f infra/docker-compose.yml up -d
```

## 运行拓扑

| 模式              | 浏览器入口               | 启动方式             | 用途                                                        |
| ----------------- | ------------------------ | -------------------- | ----------------------------------------------------------- |
| 本地 orchestrator | `http://127.0.0.1:8787/` | `pnpm start:local`   | 推荐开发路径；`@waw/dev-runtime` 管理数据库、进程和统一反代 |
| 固定端口热重载    | `http://127.0.0.1:5173/` | `pnpm dev`           | 自行管理 PostgreSQL；Vite 与后端分端口运行                  |
| systemd 本机生产  | `http://127.0.0.1:3000/` | `pnpm deploy:domain` | gateway 提供 SPA、`/api` 和同源 `/agent` WS                 |

生产拓扑中 gateway `:3000` 是唯一浏览器入口；agent-service `:3001` 和 auth-service `:3002` 是内部服务。不使用 nginx/TLS/域名反代。完整部署说明见 `docs/deploy-local.md`。

**禁止自动部署：**除非用户在当前请求中明确要求部署/发布/deploy，否则不得运行 `pnpm deploy:domain`、`deploy-local-domain*` 或等价流程。明确要求部署时使用 `scripts/deploy-local-domain-bg.sh`，因为重启 agent-service 会断开当前 WebSocket。

## 架构与依赖边界

### 请求与实时数据流

- HTTP：浏览器 → gateway `/api` → auth-service 或 agent-service。gateway 负责入口鉴权、代理和聚合，不承载业务规则。
- 实时运行：浏览器 → gateway 同源 `/agent` → agent-service WebSocket → agent runner/LLM/tool loop；中断和 HITL 响应沿同一连接反向传递。
- `requestId` 在 gateway、后端、WS 事件和日志之间透传；排障时优先用它关联全链路。
- gateway 会合并连续流式帧（50ms token 合并）；协议契约以 `@waw/shared-types` 为准，不要在前后端分别复制事件类型。

### 后端职责

- `services/gateway`：浏览器入口、JWT guard、HTTP/WS 代理、静态 SPA、上传/object storage API、`/api/client-logs`。
- `services/auth-service`：本地账号、JWT access/refresh、Prisma 用户数据；OAuth provider 仍需环境配置。
- `services/agent-service`：核心业务边界，包含 agent runner、LLM Hub、工具/HITL、MCP 与插件 Hub、session/memory、Plan/Goal、workflow worker、workspace 绑定、SSH remote bridge 和 bdy-core bridge。
- `services/workspace-service`：仅预留说明；不要把新持久化逻辑默认放到这里。

agent-service 在配置 `DATABASE_URL` 且未指定文件型 `LLM_HUB_STORE_PATH` 时使用 Prisma session/conversation 存储，否则可回退到内存或文件配置。Redis 是 conversation memory 的可选 L2；不可用时不应阻断核心对话。

### agent-service 内部分层

`api/controller → business/service → data/infrastructure`，依赖方向向下，工具执行不反向依赖 runner：

- `src/api/`：协议适配层。`agent.gateway.ts` 是 WS 主入口（`@WebSocketGateway({ path: '/agent' })`，约 2350 行，是仓库最大文件，改动需谨慎），`remote-agent.gateway.ts` 是 `/remote-agent`；其余为 HTTP controller（`bdy`→`tree`、`workspaces`、`workflows`、`sessions`、`plugin-hub`、`llm-hub` 等，全部经 `JwtAuthGuard` + `LoggingInterceptor`）。
- `src/agents/`：`agent-runner.ts` 的 `AgentRunner.run()` 是与传输层无关的 async generator（只注入 `LlmProvider` 和可选 `ToolExecutor`，不碰 WS/存储）；系统提示构建与 turn-end 契约在同目录。
- `src/business/`：业务能力，按子域分目录——`tools/`（内置工具 + `tool-registry.ts`/`tool-executor.ts` harness）、`llm-hub/`、`mcp/`、`plugin-hub/`、`session*/`、`plans/`、`goals/`、`pursuit/`、`context/`、`remote/`、`workspaces/`、`bdy/`、`git/`、`scheduler/`、`ocr/`、`hooks/`。
- `src/workflow/`：图执行，`nodes/kinds` 的 `NodeKind`（`def` + `execute`）是节点唯一源；`graph/execute-graph.ts` 是两种运行模式共用的执行内核；`runner/`、`worker/`、`sandbox/`。

关键边界：`ToolRegistry` 只存定义（name → definition/handler），`ToolExecutor.call()` 是唯一执行路径（含 disabled 检查、插件懒加载、`signal` 竞速与 code-guard hooks）。`LlmProvider` 接口由 `LlmHubService` 实现（`useExisting` 绑定），runner 不触碰具体 LLM 细节。WS 网关承载持久化与 checkpoint，runner 保持纯流式。

内置工具采用**命名空间族系**命名，canonical 名即唯一调用 key：`workspace::*`、`shell::*`、`bdy::*`、`workflow::*`、`cmd::plan::*`、`cmd::goal::*` 等（见 `docs/project-principles.md` §四之二）。

### 共享包

- `@waw/shared-types`：浏览器与服务之间的协议和 DTO 权威来源。
- `@waw/logger`：三个后端及 workflow worker 的结构化日志契约（`layer`/`detail` 分层，`LOG_<LAYER>_DETAIL` 可逐层覆盖）。
- `@waw/llm-compat`：LLM provider wire-format、工具 schema 与兼容层；agent-service 依赖它。
- `@waw/dev-runtime`：本地 setup、嵌入式 PostgreSQL、进程生命周期和 `:8787` 反代。

跨服务稳定契约进入 `shared-types`；具体业务代码不要下沉到共享包。

### native/bdy-core（Go）

内嵌的百度网盘时间线库，Go 模块名为 `baiduyunStorage`（目录叫 `native/bdy-core`），**没有 CLI**。agent-service 以子进程 spawn `dist/bdy-core`，经 stdin/stdout **4 字节大端长度前缀 JSON-RPC** 通信（帧编解码复用 `business/remote/remote-rpc.client.ts`，与 SSH remote-agent 同一套）；无独立端口或 systemd unit。业务封装在 `src/business/bdy/`（`bdy-core.service.ts` / `bdy-config.ts` / `bdy-core-logs.ts`）。

- RPC 方法族：`ping`；`tree.init/status/add/snapshot/list/switch/checkout`；事务式恢复 `tree.restore.prepare/commit/recover/abort`；`timeline.status`；`netdisk.status/auth.begin/auth.poll/auth.import/sync.flush/audit` 与文件操作 `netdisk.ls/search/mkdir/rm/cp/mv`。分发是 `cmd/bdy-core/main.go` 里的单个 `switch req.Method`，**每个分支都取进程级互斥锁，整个服务按进程串行化**。
- 工作副本即用户工作区 `primaryRoot`（其下 `.bdynd/`，含 `objects/`、`refs/`、`index.json` 与 `timeline/index.sqlite`）；配置在 `.waw/bdy/config.json`（由 `BDY_CONFIG_HOME` 指定，Node 侧 `bdy-config.ts` 是权威解析者，可用 `BDY_APP_KEY`/`BDY_SECRET_KEY` 覆盖）。
- **stdout 专用于 RPC 帧**，bdy-core 只能在 stderr 打 pino 形 JSON 日志（`service=bdy-core`），Node 侧按 `SAFE_FIELDS` 白名单过滤后才转存。
- **跨存储一致性靠 restore saga**：`api/bdy.controller.ts` 在 `<root>/.bdynd/agent-restore-saga.json` 维护 `prepared → conversation_committed → native_committed` 三阶段日志，跨越 `.bdynd` 文件与 conversation memory 两个存储；重启后 `tree.restore.recover` 决定补完还是回滚。`restoringRoots` 是 per-root 互斥，恢复期间拒绝 snapshot/add/netdisk 写。
- 本产品仓库自身当工作区时 `tree.switch` 只改 HEAD/对话、不回写文件（避免冲掉 `nest --watch`）；独立项目根才原地 Checkout。
- 构建：`pnpm build:bdy-core` 或 `bash native/bdy-core/build.sh`（产物 `dist/bdy-core`，可用 `BDY_CORE_BIN` 覆盖）。
- **信任边界**：`--token` 会被传递，但 Go 侧 `handle` 不校验它——安全性依赖「只有本机 agent-service 能 spawn 该子进程」这一约定，不要把 bdy-core 暴露成网络服务。

工程树链路：前端 `/trees`（`web/src/components/engineering-tree/` + `stores/engineering-tree.store.ts` + `services/tree-api.ts`）→ gateway（`agent-proxy.controller.ts` 把 `/api/tree/*` 转发到 `/tree/*`）→ agent-service `@Controller('tree')`（`api/bdy.controller.ts`）→ `business/bdy/` → Go 子进程。快照本地持久化后立即返回，网盘上传在后台串行执行；同步审计落在 `.bdynd/timeline/index.sqlite` 的 `sync_audit` 表。前端 `operationPhase` 的 `restoring` 是硬互斥，镜像后端行为。

## 工作流、工具与持久化要点

- 工具入口由 `ToolRegistry`/`ToolExecutor` 统一；内置工具与外部 MCP 工具共享 JSON Schema 契约。
- 扩展工具采用两阶段发现：模型先通过 `search_tools` 获得简要信息，再用 `load_tools` 将完整 schema 加入当前轮次。不要默认把所有插件 schema 注入上下文。
- 插件/MCP **进程**生命周期单一路径：启动只检查、`tool::load` 或调用才拉起、闲置 15 分钟关闭。
- workflow 的节点定义与执行实现集中在 agent-service workflow 子系统。默认每次 run 起独立子进程 worker（`worker/spawn-workflow-worker.ts` 拉起 `worker-main.ts`，内部自举一个无 HTTP/WS 的精简 Nest 上下文），运行目录 `data/runs/<runId>`（`WORKFLOW_RUNS_ROOT` 可覆盖）下写 `job.json`/`result.json`/`progress.json`；`WORKFLOW_INLINE=1` 或 `VITEST=true` 走同进程。两种模式共用 `graph/execute-graph.ts` 内核。
- 产品 Plan/Goal 状态与工程实施计划不是同一概念：产品状态见 `docs/plans/plan-mode.md`（落盘在 workspace `.waw/plans`）；工程计划写在 `docs/plans/` 或 `docs/superpowers/plans/`。
- 上传默认使用本地目录；只有配置 `MINIO_*` 时才使用 MinIO。上传策略和附件协议以 gateway 与 `shared-types` 为准。

## 修改流程与影响面

代码更改遵循 **计划 → 确认 → 执行 → 验证**。小改动可不单独写计划文档，但开始前仍应说明范围；大改动先运行 `codemap --diff --ref main`，并把影响面和回滚方式写入计划。偏离已确认范围时先同步，架构决策变化同时更新 `docs/project-principles.md`。

前端/交互/布局改动必须在 8787 测试环境用浏览器真实验证（含元素几何位置，而非只看是否出现），不得只凭构建通过下结论——详见 `AGENTS.md`。

结构和依赖查询优先使用 codemap：

```bash
codemap --exclude node_modules,dist,.git,coverage,.turbo,.codemap .
codemap --deps --exclude node_modules,dist,.git,coverage,.turbo .
codemap --importers <file> --depth 2
codemap --diff --ref main
```

决策优先级：**安全 > 生产可用性（生态稳定 > 可调试与日志 > 构建轻量）> 性能 = 体验 > 开发便利**。
