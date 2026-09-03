# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目概览

WebUI AI Agent 工作区：多用户/团队通过浏览器创建、配置和运行 AI agent，并实时查看输出。当前代码已覆盖本地账号/JWT、WebSocket 流式会话与中断、工具调用与 HITL、MCP/插件 Hub、会话与 memory 持久化、工作流图执行、附件和 SSH 远程工具执行；`workspace-service` 仍是预留目录，不是实际持久化服务。

关键技术：Node.js 20+、NestJS、TypeScript、React + Vite（CSR）、Zustand、React Query、Prisma/PostgreSQL、pnpm workspace、Vitest、pino。文件默认落本地文件系统，可选 MinIO；Redis/Nacos/MinIO/Unleash 等 Docker 组件不是核心登录/聊天路径的启动前提。

架构决策与理由见 `docs/project-principles.md`，运行时细节见 `docs/architecture.md`。

## 常用命令

```bash
pnpm install                         # 安装全部 workspace 依赖
pnpm setup                           # 首次初始化 .env、嵌入式 PostgreSQL 和 Prisma schema
pnpm start:local                     # 推荐：跨平台本地运行，统一入口 http://127.0.0.1:8787
pnpm stop:local                      # 停止本地 orchestrator 和子进程
pnpm status:local                    # 查看本地运行状态

pnpm dev                             # 高级热重载；需自行提供 PostgreSQL/固定端口环境
pnpm dev:backend                     # 只启动三个后端服务
pnpm build                           # 构建全部 workspace
pnpm build:backend                   # 构建 shared-types 和三个后端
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
```

并非每个 workspace 都定义了 `test` 脚本；`logger`、`shared-types`、`dev-runtime` 当前没有独立测试命令。

其他已提供流程：

```bash
pnpm db:init                          # 确保 PostgreSQL 和 schema 可用（一次性）
pnpm db:serve                         # 确保数据库可用并保持嵌入式 PG 常驻
pnpm restart:backend                  # 重启本机后端
pnpm build:remote-agent               # 构建 Go SSH remote agent
pnpm smoke:slash                      # slash 命令 smoke
pnpm smoke:compress                   # 上下文压缩 smoke
pnpm smoke:stream                     # 流式聊天 smoke
pnpm smoke:format                     # 格式化链路 smoke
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

生产拓扑中 gateway `:3000` 是唯一浏览器入口；agent-service `:3001` 和 auth-service `:3002` 是内部服务。完整部署说明见 `docs/deploy-local.md`。

**禁止自动部署：**除非用户在当前请求中明确要求部署/发布/deploy，否则不得运行 `pnpm deploy:domain`、`deploy-local-domain*` 或等价流程。明确要求部署时使用 `scripts/deploy-local-domain-bg.sh`，因为重启 agent-service 会断开当前 WebSocket。

## 架构与依赖边界

### 请求与实时数据流

- HTTP：浏览器 → gateway `/api` → auth-service 或 agent-service。gateway 负责入口鉴权、代理和聚合，不承载业务规则。
- 实时运行：浏览器 → gateway 同源 `/agent` → agent-service WebSocket → agent runner/LLM/tool loop；中断和 HITL 响应沿同一连接反向传递。
- `requestId` 在 gateway、后端、WS 事件和日志之间透传；排障时优先用它关联全链路。
- gateway 会合并连续流式帧；协议契约以 `@waw/shared-types` 为准，不要在前后端分别复制事件类型。

### 后端职责

- `services/gateway`：浏览器入口、JWT guard、HTTP/WS 代理、静态 SPA、上传/object storage API。
- `services/auth-service`：本地账号、JWT access/refresh、Prisma 用户数据；OAuth provider 仍需环境配置。
- `services/agent-service`：核心业务边界，包含 agent runner、LLM Hub、工具/HITL、MCP 与插件 Hub、session/memory、Plan/Goal、workflow worker、workspace 绑定和 SSH remote bridge。
- `services/workspace-service`：仅预留说明；不要把新持久化逻辑默认放到这里。

agent-service 在配置 `DATABASE_URL` 且未指定文件型 `LLM_HUB_STORE_PATH` 时使用 Prisma session/conversation 存储，否则相关实现可回退到内存或文件配置。Redis 是 conversation memory 的可选 L2；不可用时不应阻断核心对话。

### 共享包

- `@waw/shared-types`：浏览器与服务之间的协议和 DTO 权威来源。
- `@waw/logger`：三个后端及 workflow worker 的结构化日志契约。
- `@waw/llm-compat`：LLM provider wire-format、工具 schema 与兼容层；agent-service 依赖它。
- `@waw/dev-runtime`：本地 setup、嵌入式 PostgreSQL、进程生命周期和 `:8787` 反代。

### 分层规则

NestJS 服务遵循 `api/controller → business/service → data/infrastructure` 的依赖方向：controller 只做协议适配和校验，业务决策放 business，数据实现不反向依赖 HTTP 层。跨服务稳定契约进入 `shared-types`；具体业务代码不要下沉到共享包。

## 工作流、工具与持久化要点

- 工具入口由 `ToolRegistry`/`ToolExecutor` 统一；内置工具与外部 MCP 工具共享 JSON Schema 契约。
- 扩展工具采用两阶段发现：模型先通过 `search_tools` 获得简要信息，再用 `load_tools` 将完整 schema 加入当前轮次。不要默认把所有插件 schema 注入上下文。
- workflow 的节点定义与执行实现集中在 agent-service workflow 子系统；默认每次 run 使用独立 worker/运行目录，测试可用 `WORKFLOW_INLINE=1`。
- 产品 Plan/Goal 状态与工程实施计划不是同一概念：产品状态见 `docs/plans/plan-mode.md`；工程计划写在 `docs/plans/` 或 `docs/superpowers/plans/`。
- 上传默认使用本地目录；只有配置 `MINIO_*` 时才使用 MinIO。上传策略和附件协议以 gateway 与 `shared-types` 为准。

## 修改流程与影响面

代码更改遵循 **计划 → 确认 → 执行 → 验证**。小改动可不单独写计划文档，但开始前仍应说明范围；大改动先运行 `codemap --diff --ref main`，并把影响面和回滚方式写入计划。偏离已确认范围时先同步，架构决策变化同时更新 `docs/project-principles.md`。

结构和依赖查询优先使用 codemap：

```bash
codemap --exclude node_modules,dist,.git,coverage,.turbo,.codemap .
codemap --deps --exclude node_modules,dist,.git,coverage,.turbo .
codemap --importers <file> --depth 2
codemap --diff --ref main
```

决策优先级：**安全 > 生产可用性（生态稳定 > 可调试与日志 > 构建轻量）> 性能 = 体验 > 开发便利**。
