# WebUI AI Agent 工作区

多用户/团队在浏览器中创建、配置、运行 AI agent，实时查看 agent 推理与输出，管理会话、工具与记忆。

> 本仓库已搭骨架并填充核心闭环：本地账号注册/登录 + JWT 会话、网关鉴权转发、agent-service WebSocket 流式运行/中断、前端登录页 + 聊天 UI。后续多步编排/HITL/会话持久化/工具管理为扩展项，详见 [`docs/project-principles.md`](docs/project-principles.md) 与 [`docs/architecture.md`](docs/architecture.md)。

## 技术栈

- **后端**：Node.js + NestJS + TypeScript（微服务：gateway / agent-service / auth-service）
- **agent 运行时**：自研可中断 async generator（流式 token + 中断）；多步编排为自研图引擎（`workflow/`，node kinds + per-run worker），LangGraph.js 已是过去参考，非升级路径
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
- 与 `/goal` 同时活跃时 **Goal 优先续跑**（澄清同意后审查/继续；输入框下状态条；`/goal resume` 恢复中断）
- 详见 [`docs/plans/plan-mode.md`](docs/plans/plan-mode.md)

## 工程树

工程树用于给工作区目录做原地快照，并可在快照节点之间切换 checkout。启动本地环境后打开 `http://127.0.0.1:8787/trees`，或从侧栏进入「工程树」。

- 顶栏项目下拉来自 `/api/workspaces`，每个项目使用自己的 `primaryRoot` 作为工程树根。
- 「创建树」时可浏览并选择已有目录，或在当前目录新建一个单层文件夹；确认后该目录就是新项目的 `primaryRoot`，并在其中初始化 `.bdynd/` 后加载快照树。
- 通过「新建文件夹」创建的项目根会自动初始化本地 Git：默认分支 `main`，且仅写该仓库局部身份 `WebUI Agent <agent@localhost>`；不会修改用户全局 Git 配置。已有目录不会被重新初始化或覆盖。
- 新建文件夹只允许在已存在的绝对父目录下创建单层名称；不支持递归路径、`.` / `..`、路径分隔符或覆盖已有目录。
- 快照、切换、当前 checkout 与网盘状态都走真实 `/api/tree/*`，不再维护纯前端 mock。快照在项目文件、节点和对话对象完成本地持久化并写入 SQLite 待同步队列后立即返回；网盘上传在后台进行，失败时保留 `index.sqlite` 中的任务、重试信息和分片续传状态。
- 节点 block 仍先核对远端存在性；内容对象直接走百度 `precreate/upload`，由 `return_type=2` 秒传或正常上传完成，避免不稳定的对象父目录预查询。非秒传但缺少 `uploadId` 时任务保持 pending 并显示诊断，不会丢弃本地节点。
- **同步审计**：每个提交的安全阶段历史保存在 `.bdynd/timeline/index.sqlite` 的 `sync_audit` 表，即使同步队列清空或进程重启也可查询。工程树选中节点后自动加载该提交的审计；记录只含提交/对象摘要、阶段、结果、尝试次数及安全的 HTTP/错误码/request ID，不含 token、密钥、完整路径或文件内容。
- 切换节点是同步回溯：项目文件和对话记录都恢复成功后才更新 checkout。页面会显示回溯阶段，并在恢复期间锁定快照、节点切换、项目切换、刷新和网盘写操作。
- **排查日志**：每次工程树 API 操作使用同一个 `requestId` 串联浏览器、gateway、agent-service、bdy-core 与后台网盘任务；可按该 ID 检查 `tree.proxy.*`、`tree.snapshot.*`、`tree.restore.*`、`bdy-core.sync.*`、`bdy-core.upload.*`。日志只记录 root/远端路径短摘要、节点/对象短标识、阶段、耗时和错误分类，不记录 token、会话/文件正文、文件名或完整本机路径。

更多约定见 [`docs/project-principles.md`](docs/project-principles.md) 的 bdy-core 与工程树章节。

## Linux 本机部署

`pnpm deploy:domain` 构建后端 + 前端，用 systemd 用户服务托管。浏览器入口 **http://127.0.0.1:3000/**（gateway 提供静态页、`/api`、同源 `/agent`）。详见 [`docs/deploy-local.md`](docs/deploy-local.md) 与 [`infra/README.md`](infra/README.md)。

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

## 统一日志系统

三后端服务（gateway / agent-service / auth-service）+ workflow worker 共用 `@waw/logger` 包，前端 `web/src/shared/logger.ts` 对齐同一套 `layer/detail` 契约。目标：一条 `requestId` 贯穿全链路，按「层」过滤、按「细节」升降、可开关但默认全开，让「找到问题 → 解决问题」最短。

- **分层（layer）**：`http` | `ws` | `llm` | `run` | `tool` | `remote` | `plugin` | `workflow` | `db` | `auth` | `sys`。
- **细节（detail）**：`none` | `basic` | `summary` | `debug` | `trace`，`LOG_<LAYER>_DETAIL` 可逐层覆盖。
- **requestId 全链路**：gateway 生成 → `x-request-id` 头透传到 agent/auth 与 WS 网关；前端经 `agent-ws`/`api` 注入并随 error/warn 回传 `/api/client-logs`。

日志开关（env，默认全开）：

| 变量                 | 说明                                                | 默认       |
| -------------------- | --------------------------------------------------- | ---------- |
| `LOG_ENABLED`        | 总开关；`false` 时业务日志静默（框架/致命错误保留） | `true`     |
| `LOG_LEVEL`          | `trace/debug/info/warn/error/silent`                | `info`     |
| `LOG_LAYERS`         | 层白名单，逗号分隔（`http,llm,run`）；空=全部       | 全部       |
| `LOG_DETAIL`         | 细节上限                                            | `basic`    |
| `LOG_<LAYER>_DETAIL` | 逐层细节覆盖，如 `LOG_RUN_DETAIL=trace`             | —          |
| `LOG_SERVICE`        | 每条日志的 service 字段（gateway/agent/auth）       | 各服务默认 |
| `LOG_FILE`           | 落盘路径（pino-roll 轮转：10M/天）；不配则 stdout   | —          |
| `LOG_ROTATE`         | `size`(10M) / `daily`                               | `size`     |

前端编译期：`VITE_LOG_LEVEL`（级别）、`VITE_LOG_LAYERS`（层白名单）、`VITE_LOG_DETAIL`（细节）、`VITE_LOG_UPLOAD`（prod 上报级别，默认 `warn`，可 `info`）。

排查示例：`LOG_LAYERS=run LOG_RUN_DETAIL=trace` 只看 run 层细节；`grep '<requestId>' <LOG_FILE 或 journalctl>` 对齐一次操作全链路。

## 项目结构

见仓库内 `services/`（gateway / auth-service / agent-service）、`web/`、`packages/`（含 `@waw/dev-runtime` 本地编排）、`infra/`。
