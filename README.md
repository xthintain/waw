# WebUI AI Agent 工作区

多用户/团队在浏览器中创建、配置、运行 AI agent，实时查看 agent 推理与输出，管理会话、工具与记忆。

> 本仓库已搭骨架并填充核心闭环：本地账号注册/登录 + JWT 会话、网关鉴权转发、agent-service WebSocket 流式运行/中断、前端登录页 + 聊天 UI。后续多步编排/HITL/会话持久化/工具管理为扩展项，详见 [`docs/project-principles.md`](docs/project-principles.md) 与 [`docs/architecture.md`](docs/architecture.md)。

## 技术栈

- **后端**：Node.js + NestJS + TypeScript（微服务：gateway / agent-service / auth-service）
- **agent 运行时**：自研可中断 async generator（流式 token + 中断）；LangGraph.js 保留为后续多步编排/HITL 升级路径
- **实时通信**：WebSocket
- **前端**：React + Vite（CSR，功能密集 dashboard）+ Zustand + React Query
- **ORM**：Prisma + PostgreSQL（本地可由 `embedded-postgres` 本机托管，无需 Docker）
- **认证**：OAuth2（第三方登录）+ 本地账号兜底，JWT 会话
- **文件存储**：默认本地文件系统；可选 MinIO（S3）
- **日志**：pino（结构化，request id 贯穿）
- **工程**：pnpm workspace（monorepo）/ ESLint + Prettier / Vitest / Conventional Commits + commitlint

## 本地开发（跨平台推荐）

Windows / macOS / Linux 同一套命令，**不需要 Docker**：

```bash
pnpm install
# 若提示 embedded-postgres 构建被忽略：pnpm approve-builds 后再次 pnpm install
pnpm setup          # 生成 .env（若不存在）+ 准备嵌入式 PG + prisma db push
pnpm start:local    # 拉起 PG（如需）+ auth/agent/gateway/web + 单入口反代
```

浏览器打开提示的地址（默认 **http://127.0.0.1:8787/**）。

停止：`Ctrl+C` 或另开终端执行 `pnpm stop:local`。数据保留在 `.waw/pg/`。

| 命令                | 作用                                         |
| ------------------- | -------------------------------------------- |
| `pnpm setup`        | 初始化环境与数据库 schema                    |
| `pnpm db:init`      | 确保 Postgres + schema（一次性，可停嵌入式） |
| `pnpm db:serve`     | 确保 Postgres + schema 并常驻（systemd 用）  |
| `pnpm start:local`  | 一键本地运行时（单入口端口）                 |
| `pnpm stop:local`   | 停止 orchestrator / 子进程                   |
| `pnpm status:local` | 查看 `.waw/runtime.json`                     |
| `pnpm dev`          | 高级：自管外部 PG 与固定端口的并行热重载     |

强制使用嵌入式 Postgres（即使 `.env` 里已有可连通的 `DATABASE_URL`）：

```bash
WAW_FORCE_EMBEDDED_PG=1 pnpm start:local
```

## 可选：Docker 完整基础设施

仅当需要 Redis / Nacos / MinIO / Unleash 等扩展组件时：

```bash
docker compose -f infra/docker-compose.yml up -d
```

核心注册/登录/聊天路径**不依赖**上述服务。详见 [`infra/README.md`](infra/README.md)。

## Plan 模式（会话 TODO）

- `/plan <目标>` 创建有序 must-do（落盘 `{workspace}/.waw/plans/`，UI 面板展示）
- 一次只推进当前项；`/plan clear` 或面板「清除」退出 TODO 态
- 与 `/goal` 同时活跃时 **Goal 优先续跑**
- 详见 [`docs/plans/plan-mode.md`](docs/plans/plan-mode.md)

## Linux 本机域名部署

`pnpm deploy:domain`（systemd + nginx）仍可用于本机域名入口，见 [`infra/README.md`](infra/README.md)。部署会先启动 `waw-postgres`（`db-serve`：嵌入式或外部库 + `prisma db push`），再拉起 auth/agent/gateway。

## 环境变量

见 [`.env.example`](.env.example)。`pnpm start:local` 会向子进程注入 `DATABASE_URL`、内部端口与 `REDIS_ENABLED=0`。

## 常用命令

| 命令                              | 作用                    |
| --------------------------------- | ----------------------- |
| `pnpm install`                    | 安装全部 workspace 依赖 |
| `pnpm setup` / `pnpm start:local` | 跨平台本地一键路径      |
| `pnpm build`                      | 构建所有 workspace      |
| `pnpm test`                       | 运行所有测试（Vitest）  |
| `pnpm lint`                       | ESLint 全量检查         |
| `pnpm format`                     | Prettier 格式化         |
| `pnpm typecheck`                  | TS 类型检查             |
| `codemap --diff --ref main`       | 大改前看改动影响（Q74） |

## 项目结构

见仓库内 `services/`（gateway / auth-service / agent-service）、`web/`、`packages/`（含 `@waw/dev-runtime` 本地编排）、`infra/`。
