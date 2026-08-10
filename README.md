# WebUI AI Agent 工作区

多用户/团队在浏览器中创建、配置、运行 AI agent，实时查看 agent 推理与输出，管理会话、工具与记忆。

> 本仓库已搭骨架并填充核心闭环：本地账号注册/登录 + JWT 会话、网关鉴权转发、agent-service WebSocket 流式运行/中断、前端登录页 + 聊天 UI。后续多步编排/HITL/会话持久化/工具管理为扩展项，详见 [`docs/project-principles.md`](docs/project-principles.md) 与 [`docs/architecture.md`](docs/architecture.md)。

## 技术栈

- **后端**：Node.js + NestJS + TypeScript（微服务：gateway / agent-service / auth-service）
- **agent 运行时**：自研可中断 async generator（流式 token + 中断）；LangGraph.js 保留为后续多步编排/HITL 升级路径
- **实时通信**：WebSocket
- **前端**：React + Vite（CSR，功能密集 dashboard）+ Zustand + React Query
- **ORM**：Prisma
- **配置中心 + 服务发现**：Nacos
- **认证**：OAuth2（第三方登录）+ 本地账号兜底，JWT 会话
- **文件存储**：MinIO（S3 兼容，自建）
- **Feature Flags**：Unleash（self-hosted）
- **日志**：pino（结构化，request id 贯穿）
- **基础设施**：PostgreSQL / Redis / Docker / docker-compose
- **工程**：pnpm workspace（monorepo）/ ESLint + Prettier / Vitest / Conventional Commits + commitlint / Git Flow

## 本地开发

```bash
# 1. 安装依赖
pnpm install

# 2. 复制环境变量模板并填写
cp .env.example .env
#   编辑 .env：至少填 OAuth2 providers 与 LLM 模型（见 Learning contribution 注释）

# 3. 一键启动基础设施 + 服务
docker compose -f infra/docker-compose.yml up -d   # Nacos/MinIO/Unleash/PG/Redis
pnpm dev                                            # 各服务 + 前端并行启动

# 4. 初始化数据库（auth-service）
pnpm --filter @waw/auth-service prisma migrate dev
```

## 环境变量

见 [`.env.example`](.env.example)，每个键有注释。运行时优先读服务级 `.env`，回退根 `.env`。

## 常用命令

| 命令                                                                  | 作用                    |
| --------------------------------------------------------------------- | ----------------------- |
| `pnpm install`                                                        | 安装全部 workspace 依赖 |
| `pnpm dev`                                                            | 并行启动所有服务 + 前端 |
| `pnpm build`                                                          | 构建所有 workspace      |
| `pnpm test`                                                           | 运行所有测试（Vitest）  |
| `pnpm lint`                                                           | ESLint 全量检查         |
| `pnpm format`                                                         | Prettier 格式化         |
| `pnpm typecheck`                                                      | TS 类型检查             |
| `docker compose -f infra/docker-compose.yml up -d`                    | 启动基础设施            |
| `codemap --diff --ref main`                                           | 大改前看改动影响（Q74） |
| `codemap --importers <file> --depth 2`                                | 看某文件被谁依赖        |
| `codemap --exclude node_modules,dist,.git,coverage,.turbo,.codemap .` | 结构图                  |

## 项目结构

```
webui-agent-workspace/
├── services/                # 后端微服务
│   ├── gateway/             # API 网关：路由/鉴权/WS 接入
│   ├── agent-service/       # agent 运行时（自研可中断 runner + WS 流式）
│   ├── auth-service/        # OAuth2 + 本地账号 + JWT
│   └── workspace-service/   # 预留（骨架阶段留空）
├── web/                     # 前端 dashboard（React + Vite）
├── packages/shared-types/   # 前后端共享类型契约
├── infra/                   # docker-compose 编排
├── docs/                    # 项目规范 + 架构文档
└── 根配置（pnpm workspace / ESLint / Prettier / CI）
```

每个服务内部按 `api / business / shared / config` 分层（Q9 + NestJS module 约定）。
