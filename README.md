# WAW — WebUI AI Agent Workspace

> 浏览器、终端与桌面三端共用的可中断 AI Agent 工作区。

WAW 是一个自托管的 AI Agent 工作区：创建会话、选择模型与工具，然后实时查看推理过程、工具调用与结果。会话、计划、记忆与工作流持久化；浏览器断开后运行继续，重连即可对齐。

源码与文档以中文为主；每次提交使用 Conventional Commits，版本号由提交历史推导（当前 `v0.7.0`）。

**English overview** — WAW is a self-hosted workspace for creating and running AI agents. It ships three user-facing surfaces that share one agent runtime — a multi-user web dashboard (`services/` + `web/`), a standalone terminal agent (`tui/`, whose copy of the runtime is an independent fork), and a Tauri desktop shell (`desktop/agent-desktop`) — plus a UI-less Go remote agent (`native/waw-remote-agent`) that is a tool plane only, with no LLM call and no embedded runtime. Runs stream over WebSocket, survive disconnects, and support interruption, HITL tool approval and resumption. Sessions, memory and workflows persist in PostgreSQL; session plans are JSON files under the workspace's `.waw/plans/`, shared with the terminal agent.

![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-brightgreen)
![pnpm >= 10](https://img.shields.io/badge/pnpm-%3E%3D10-blue)
![License: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-orange)

## 目录

- [简介](#简介)
- [功能特性](#功能特性)
- [架构](#架构)
- [快速开始](#快速开始)
- [端口与入口](#端口与入口)
- [仓库结构](#仓库结构)
- [常用命令](#常用命令)
- [配置](#配置)
- [部署](#部署)
- [安全说明](#安全说明)
- [已知限制](#已知限制)
- [文档](#文档)
- [参与贡献](#参与贡献)
- [许可](#许可)

## 简介

仓库是一个 pnpm monorepo（包名 `webui-agent-workspace`），同一套 agent 内核支撑 Web / 终端 / 桌面三种形态（终端内核是从 agent-service fork 后独立演进的）；远端 Agent 是独立的 Go 工具面，不内嵌该内核：

| 形态           | 组成                      | 说明                                                                | 入口                                                |
| -------------- | ------------------------- | ------------------------------------------------------------------- | --------------------------------------------------- |
| **Web 平台**   | `services/`、`web/`       | 多用户 dashboard：流式对话、会话、工作流画布、插件、设置            | `:8787`（`pnpm start:local`）/ `:3000`（本机生产）  |
| **终端 Agent** | `tui/`（`@waw/tui`）      | 独立 CLI agent，进程内内核，直连 LLM，不依赖后端服务                | `pnpm --filter @waw/tui start`                      |
| **桌面应用**   | `desktop/agent-desktop`   | Tauri 2 壳，后端是 TUI 内核宿主；也可只用浏览器开发 UI              | `WAW` 应用 / `http://127.0.0.1:5190/`，宿主 `:5191` |
| **远端 Agent** | `native/waw-remote-agent` | Go 工具面：SSH 拉起 stdio、WS 逆连、HTTP 长轮询；不调 LLM、不持密钥 | `pnpm build:remote-agent`                           |

## 功能特性

- **可中断的 Agent 运行时**：自研 async generator 主循环，token / thinking 经 WebSocket 流式输出；工具调用走 HITL 审批；断线不杀 run，重连 `sync` 补发运行态与半截消息，`interrupt` 按 requestId 取消，`resume` 从 checkpoint 续跑。
- **工具族**：40+ 内置工具，按域命名（`shell::exec`、`fs::*`、`cmd::apply_patch`、`cmd::subagent`、`web::search` / `web::fetch`、`mem::*`、`cmd::plan::*`、`cmd::goal::*`、`workflow::*`、`plugin::*`、`bdy::*`、`sandbox::envd`）。内置工具常驻 `tools[]`；插件与 MCP 工具先经 `search_tools` → `load_tools` 才会进入当轮运行，避免 prompt 携带全部已装工具（TUI 中对应 `tool::search` / `tool::load`）。
- **插件、MCP 与技能**：Plugin Hub 安装技能书（`SKILL.md`）、MCP server 与插件包，按内容分类；MCP 进程在首次 `load_tools` 时惰性启动，空闲 15 分钟卸载。传输层在 TUI 侧支持 stdio / http / sse，agent-service 的生产装配目前为 stdio。桌面 / TUI 的插件契约是双运行时 `.plugin.mjs`（内核半端 `tools` / `modules` / `servers`，浏览器半端 `ui` / `extras`）。桌面应用不内置插件，需要时装入 `~/.waw/tui/plugins/`。
- **模型接入**：LLM Hub 管理供应商与模型（文件或 Prisma 存储）。`@waw/llm-compat` 支持 `openai_chat`、`openai_responses`、`anthropic_messages`（预留 `gemini_native`），含各供应商的鉴权策略与推理强度 / 采样参数方言；会话绑定模型。
- **工作流**：自研图引擎（13 种节点：`Input*`、`Agent`、`Tool`、`Output`、`TextCombine`、`TextTemplate`、`JsonGet`、`Switch`、`Note`），每次运行在独立 worker 子进程中执行；画布基于 `@comfyorg/litegraph`，节点契约沿用 ComfyUI 风格（`INPUT_TYPES` / `RETURN_TYPES` / `object_info`）。
- **会话与记忆**：三级存储（进程内存 → Redis（可选）→ PostgreSQL），写入防抖、空闲 30 分钟卸载、运行 checkpoint，并在模型窗口 90% 处压缩上下文。
- **计划与目标**：会话级计划状态机（`active` / `paused` / `done` / `cleared`，权威文件在 `.waw/plans/`）；计划创建走 HITL（`cmd::plan::create`），TODO 编辑直接生效；目标续跑优先于计划续跑。
- **工程树**：对工作区目录做原地快照，可在快照节点间切换 checkout；底层是 Go 内核 `bdy-core`，以百度网盘为权威存储（稳定 `projectId`、可恢复上传、同步审计、事务式恢复）。
- **可观测性**：`@waw/logger` 让 `requestId` 从 gateway 贯穿到 worker；日志按层（`http` `ws` `llm` `run` `tool` `remote` `plugin` `workflow` `db` `auth` `sys`）与细节等级过滤。Redis、Nacos、MinIO、Unleash 均为可选，只有启用这些组件时才需要。

## 架构

Web 平台的请求路径：

```mermaid
flowchart LR
  B[Browser SPA] -->|/api + WS /agent| G[gateway]
  G --> AG[agent-service]
  G --> AU[auth-service]
  AG --> LLM[LLM providers]
  AG --> PG[(PostgreSQL)]
  AG -. optional .-> RD[(Redis)]
  AG --> BDY[bdy-core / Go]
  AG --> WF[workflow worker]
```

终端与桌面两种形态共用 agent 内核（终端为独立演进的 fork），不经过 gateway；远端 Agent 不内嵌内核，只作为工具面接入：

```mermaid
flowchart LR
  TUI[WAW CLI] --> LLM[LLM providers]
  DESK[Desktop shell] --> HOST[TUI kernel host :5191]
  HOST --> LLM
  REM[remote agent / Go] -. WS reverse-connect .-> AG[agent-service]
  REM -. HTTP long-poll .-> HOST
```

- **gateway**：唯一的浏览器入口——静态 SPA + `/api` 反代 + 同源 `/agent` WebSocket，转发前校验 JWT。
- **agent-service**：运行主循环、工具、Plugin Hub、LLM Hub、工作流引擎与持久化（Prisma：会话、记忆、运行、LLM、工作流、插件、工作区）。
- **auth-service**：本地账号（bcrypt）与 JWT access / refresh 轮换（refresh 仅存 SHA-256 哈希）。OAuth2 端点目前是 stub，返回 `OAUTH_UNCONFIGURED`；可用的是本地账号。
- **workspace-service**：预留空壳，会话 / 项目 / 记忆管理尚未迁入。

## 快速开始

前置要求：Node.js >= 20、pnpm >= 10。TUI 与其宿主需要 Node >= 22.13（Ink 7 + React 19）。构建桌面壳或 Rust 工具运行时（`native/waw-tools`）需要 Rust（`rustup`）与 Linux 下的 Tauri 系统依赖（webkit2gtk 等）；Go 内核（`bdy-core`、`waw-remote-agent`）需要 Go 工具链。

### Web 平台（无需 Docker）

```bash
pnpm install        # 若提示 embedded-postgres 构建被忽略：pnpm approve-builds 后再装
pnpm setup          # 生成 .env、准备嵌入式 PostgreSQL、prisma db push
pnpm start:local    # PostgreSQL + auth / agent / gateway / web，单入口反代
```

打开 **http://127.0.0.1:8787/**（入口端口由 `WAW_ENTRY_PORT` 控制；内部端口自动分配并写入 `.waw/runtime.json`）。`pnpm stop:local` 停止；数据保留在 `.waw/pg/`。

### 终端 Agent

```bash
pnpm --filter @waw/tui build
pnpm --filter @waw/tui start        # 不安装、不依赖后端，直连你的 LLM
```

配置写在 `~/.waw/tui/config.json`（`apiKey`、`baseUrl`、`model`、`wireFormat`、`reasoningEffort` 等），或使用 `WAW_LLM_*` 环境变量。没有 key 时程序仍会启动，但每轮运行以一条说明配置位置的错误结束，不会伪造回复。会话以 JSONL 存放在 `~/.waw/tui/sessions/`，`/resume` 可重新打开。

TUI 的工具执行层走 Rust sidecar `native/waw-tools`（已移除 `WAW_TOOL_RUNTIME=ts|shadow` 切换，固定 Rust-only；二进制缺失或原生工具未实现时 fail-closed 返回明确错误，不再静默回退 TS）。工具定义/schema/审批/路径策略仍在 TS（由 `tui/test/fixtures/tool-catalog.snapshot.json` 冻结，当前 HEAD 121 个）。

### 桌面应用

```bash
# Linux：先构建，安装脚本只复制已完成的 release 二进制
# 安装后：二进制在 ~/.local/bin/WAW，并写入桌面项、宿主 bundle 与 extras
pnpm --dir desktop/agent-desktop install --ignore-workspace
pnpm build:bdy-core
pnpm --dir desktop/agent-desktop tauri:build:bin
bash desktop/agent-desktop/scripts/install-local.sh
```

```powershell
# Windows：构建 extras、宿主 bundle 与外壳，然后把 WAW.exe 装到
# %LOCALAPPDATA%\Programs\WAW 并创建开始菜单快捷方式
pwsh -NoProfile -ExecutionPolicy Bypass -File desktop\agent-desktop\scripts\install-desktop-win.ps1
```

```bash
# 同一套 UI 的纯浏览器开发（无 Tauri 窗口）
pnpm --dir desktop/agent-desktop install --ignore-workspace   # --ignore-workspace 必须
pnpm --dir desktop/agent-desktop dev                          # http://127.0.0.1:5190/
pnpm --filter @waw/tui host                                   # 内核宿主 :5191
```

**官方安装包**（deb / rpm / pacman / NSIS / MSI）自带完整的 TUI 宿主与 Node 运行时：装完即可用，不需要系统 Node、不需要仓库检出，也不写 `~/.local/share/waw/host`。Linux 装到 `/usr/lib/WAW/resources/host`，Windows 装到安装目录下的 `resources\host`。

上面的 `install-local.sh` / `install-desktop-win.ps1` 是开发路径：它们把同一套宿主 bundle 装到 `~/.local/share/waw/host`（用系统 Node），原生二进制（`bdy-core`、`waw-remote-agent`、`waw-tools`）在 `~/.local/share/waw/extras/bin`，同样不依赖源码检出。

### 远端 Agent

```bash
pnpm build:remote-agent        # Linux / macOS
pnpm build:remote-agent:win    # Windows（PowerShell）
```

产物在 `native/waw-remote-agent/dist/`。远端 agent 不调用 LLM，也不保存 API Key；插件与安装方式见 [waw-plugin-remote-agent](https://github.com/xthintain/waw-plugin-remote-agent)。

## 端口与入口

| 模式                      | 浏览器 / 客户端入口                | 说明                                                                        |
| ------------------------- | ---------------------------------- | --------------------------------------------------------------------------- |
| 跨平台开发                | `http://127.0.0.1:8787/`           | `pnpm start:local`；内部默认 `18000 / 18001 / 18002 / 18173`，占用时顺延    |
| 本机生产（Linux systemd） | `http://127.0.0.1:3000/`           | `pnpm deploy:domain`；gateway 同时反代 agent `:3001`、auth `:3002`          |
| Windows 单机              | `http://127.0.0.1:8080/`           | `scripts/win/waw-service.ps1`；计划任务 `WAW-Agent-Stack`                   |
| 高级热重载                | `http://127.0.0.1:5173/`           | `pnpm dev`；gateway `:3000`、agent `:3001`、auth `:3002`，需外部 PostgreSQL |
| 桌面 UI / 内核宿主        | `http://127.0.0.1:5190/` / `:5191` | Vite 代理 `/tui-host`；Tauri 壳负责监管 `:5191`                             |
| 可选基础设施              | `5432` `6379` `8848` `9001` `4242` | PostgreSQL、Redis、Nacos、MinIO、Unleash（`infra/docker-compose.yml`）      |

## 仓库结构

pnpm workspace 成员：`services/*`、`web`、`tui`、`packages/*`。`desktop/`、`native/` 与 `rust/` **不在** workspace 内，根目录的 `pnpm -r` 不会构建或测试它们。

| 路径                              | 角色                                                                                               |
| --------------------------------- | -------------------------------------------------------------------------------------------------- |
| `services/gateway`                | 浏览器入口：SPA、`/api` 反代、`/agent` WS 反代、上传、JWT 校验                                     |
| `services/agent-service`          | 运行主循环、工具、Plugin Hub、LLM Hub、工作流引擎、会话记忆、Prisma schema                         |
| `services/auth-service`           | 本地账号、JWT access / refresh 轮换                                                                |
| `services/workspace-service`      | 预留空壳（仅 README）                                                                              |
| `web`                             | React + Vite dashboard：`/` `/sessions` `/workflows` `/plugins` `/settings` `/trees` `/trees/chat` |
| `tui`                             | `@waw/tui` — 独立 Ink 7 + React 19 CLI agent；`host` / `host:stdio` 两种宿主                       |
| `packages/shared-types`           | 前后端契约唯一权威（`AgentStreamEvent`、`AgentControlMessage`、`WorkflowNode` 等）                 |
| `packages/llm-compat`             | 供应商 wire 格式、鉴权与预设                                                                       |
| `packages/plan-core`              | TUI 与 agent-service 共用的纯计划规则                                                              |
| `packages/dev-runtime`            | 嵌入式 PostgreSQL + 服务子进程 + 单入口反代（`pnpm start:local`）                                  |
| `packages/logger`                 | `@waw/logger`：pino、requestId 贯穿、按层过滤、循环落盘                                            |
| `native/bdy-core`                 | Go 工程树 / 网盘内核，经 stdin/stdout JSON-RPC 被 agent-service 拉起                               |
| `native/waw-tools`                | Rust 工具执行层 sidecar（stdio 4 字节大端长度前缀 + JSON-RPC，Rust-only、缺失 fail-closed）        |
| `native/waw-remote-agent`         | Go 远端工具面（stdio、WS 逆连、HTTP 长轮询；不持 LLM 密钥）                                        |
| `desktop/agent-desktop`           | Tauri 2 + Vite / React 桌面壳，后端为 TUI 内核宿主                                                 |
| `desktop/backend`                 | 从 agent-service 拆出的 `@desktop/*` 能力包，尚不可安装或运行                                      |
| `rust/`                           | Rust 后端重写工作区（Cargo workspace，`crates/*`，strangler 路线；尚无运行时流量路由到此）         |
| `scripts/`、`infra/`、`tools/pdb` | 部署与 smoke 脚本、可选的 Docker / systemd / k8s、交互式 pty 调试器                                |
| `docs/`                           | 架构、决策、部署、TUI 与计划文档（中文）                                                           |

## 常用命令

| 命令                                                                            | 作用                                                                                                                         |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `pnpm setup` / `pnpm start:local` / `pnpm stop:local`                           | 跨平台本地路径（嵌入式 PostgreSQL，入口 `:8787`）                                                                            |
| `pnpm dev`                                                                      | 固定端口热重载，需外部 PostgreSQL                                                                                            |
| `pnpm db:init` / `pnpm db:serve`                                                | 一次性初始化 / 常驻数据库                                                                                                    |
| `pnpm build` / `pnpm build:backend`                                             | 构建全部 workspace 成员 / 只构建 shared-types、plan-core 与 auth/agent/gateway（不含 llm-compat，干净检出请先 `pnpm build`） |
| `pnpm test`                                                                     | `pnpm -r test`，仅 workspace 成员；`@waw/dev-runtime` 用 `node:test`                                                         |
| `pnpm lint` / `pnpm typecheck`                                                  | ESLint + 模块边界门禁 / workspace 级 `tsc`                                                                                   |
| `pnpm build:bdy-core[:win]` / `pnpm build:remote-agent[:win]`                   | 构建 Go 内核（产物在 `native/*/dist/`）                                                                                      |
| `pnpm build:waw-tools[:win]` / `pnpm test:waw-tools`                            | 构建 / 测试 Rust 工具运行时（`native/waw-tools`；测试不在根 `pnpm test` 内）                                                 |
| `scripts/check-rust.sh`                                                         | Rust 后端工作区门禁：fmt + clippy `-D warnings` + test（`rust/`，默认 `CARGO_BUILD_JOBS=1`）                                 |
| `pnpm deploy:domain`                                                            | Linux 本机生产：构建 + systemd user units，入口 `:3000`                                                                      |
| `pnpm version:show \| next \| bump \| tag`、`pnpm release`                      | 按 Conventional Commits 计算 SemVer                                                                                          |
| `pnpm smoke:slash \| stream \| compress \| format \| remote-agent`              | 端到端 smoke 脚本                                                                                                            |
| `pnpm --filter @waw/tui start \| dev \| host \| host:stdio`                     | 运行终端 Agent、热重载或内核宿主                                                                                             |
| `pnpm --dir desktop/agent-desktop dev \| tauri:dev \| build \| tauri:build:bin` | 浏览器 UI / 原生窗口 / UI 产物 / 仅二进制                                                                                    |

两点需要提前说明：

- `pnpm test` 覆盖不到 Go 模块（`go -C native/bdy-core test ./...`）、Rust 工具运行时（`pnpm test:waw-tools`）、Rust 后端工作区（`scripts/check-rust.sh` / `cargo test --workspace`）与 `desktop/`（`agent-desktop` 有自己的 vitest 套件，`desktop/backend` 尚无 runner）。工作流 runner 测试会在文件内自行设置 `WORKFLOW_INLINE=1`（Vitest 环境下也会自动走内联 worker），无需手动传入。
- `pnpm format:check` 仍会报约 60 个既有未格式化文件（`web/src/styles`、`desktop/agent-desktop/src` 下的 CSS，`scripts/` 下的 smoke / 构建 `.mjs`，以及少量设计板 HTML）。只格式化自己改动的文件，不要对整棵树执行 `prettier --write .`。

## 配置

环境变量来自 `.env`（模板见 [`.env.example`](.env.example)）；`pnpm start:local` 会把 `DATABASE_URL`、内部端口与 `REDIS_ENABLED=0` 注入子进程。核心项：

| 变量                                           | 用途                                              |
| ---------------------------------------------- | ------------------------------------------------- |
| `DATABASE_URL`                                 | PostgreSQL 连接串；本地由嵌入式 PostgreSQL 填写   |
| `REDIS_ENABLED`                                | 默认 `0`；此时记忆只走 L1 内存 + PostgreSQL       |
| `UPLOAD_LOCAL_DIR` / `MINIO_*`                 | 附件存储：本地目录（默认 `data/uploads`）或 MinIO |
| `LOG_ENABLED`、`LOG_LEVEL`、`LOG_LAYERS`       | 日志总开关、级别与层白名单                        |
| `LOG_DETAIL`、`LOG_<LAYER>_DETAIL`、`LOG_FILE` | 细节上限、单层覆盖、循环落盘文件                  |

日志在 gateway、agent-service、auth-service、工作流 worker 与前端之间遵循同一契约：`requestId` 从 gateway（`x-request-id`）经 HTTP 与 WS 贯穿到每一行，每行带层（`http` `ws` `llm` `run` `tool` `remote` `plugin` `workflow` `db` `auth` `sys`）与细节等级（`none` … `trace`）。因此 `LOG_LAYERS=run LOG_RUN_DETAIL=trace` 可以只放大一层，按 `requestId` 又能把一次操作从头串到尾。浏览器端在构建期读取 `VITE_LOG_LEVEL` / `VITE_LOG_LAYERS` / `VITE_LOG_DETAIL` / `VITE_LOG_UPLOAD`。

## 部署

- **Linux（systemd user units）**：`pnpm deploy:domain` 安装 `waw-postgres`、`waw-auth-service`、`waw-agent-service`、`waw-gateway` 与 `waw.target`；浏览器入口 `http://127.0.0.1:3000/`（gateway 提供 SPA、`/api` 与同源 `/agent` WS）。日志走用户 journal。详见 [`docs/deploy-local.md`](docs/deploy-local.md)。`infra/systemd/*.service` 中的绝对路径是作者机器的安装产物，仓库搬家后需同步 unit 再 `daemon-reload`。
- **Windows 单机**：`scripts/win/waw-service.ps1 register` 创建登录计划任务 `WAW-Agent-Stack`，无窗口启动整套服务并自动重启崩溃的 dist 进程；入口 `http://127.0.0.1:8080/`，日志在 `logs/win/`。
- **容器（可选）**：`docker compose -f infra/docker-compose.yml up -d` 拉起 PostgreSQL、Redis、Nacos、MinIO 与 Unleash 供开发使用。核心的注册 / 登录 / 对话链路只需要 PostgreSQL（`pnpm start:local` 自带嵌入式实例），其余均为可选。正式 compose 见 `infra/docker-compose.prod.yml`，先复制 `infra/docker.env.example` 为 `infra/docker.env`（该文件已被 gitignore，带真实密钥）。

部署会重启后端并断开 WebSocket；等当前运行结束或刷新页面即可。本地开发只改代码时，重启 `pnpm start:local` 的子进程就够了。

## 安全说明

- 本项目默认面向**本机 / 单机**使用场景设计，但 gateway、agent-service 与 auth-service 按代码默认监听 `0.0.0.0`（见各自 `src/main.ts`），只有入口地址写成了回环。部署到有公网地址的机器前，务必用防火墙或反向代理限制访问；不要把 `gateway`、`agent-service` 直接暴露到公网——OAuth2 尚未接入，当前只有本地账号 + JWT。
- 所有密钥（数据库密码、`JWT_SECRET`、LLM API Key、OAuth secret、远端共享 token）都放在未跟踪的 `.env` 或 `config.toml` 中。仓库只提交 `.example` 模板。
- `bdy-core` 经 stdin/stdout JSON-RPC 由 agent-service 拉起，不监听端口；不要把它包装成网络服务。
- 远端 agent 不保存 LLM 密钥；共享 token 请自行生成并只下发给受信主机。
- 发现安全问题时，请先轮换受影响凭据，再通过私下渠道联系维护者；不要在公开议题里粘贴真实密钥。

## 已知限制

- 本地账号 + JWT 是当前可用的鉴权路径；OAuth2 供应商为 stub。
- `workspace-service` 是占位空壳，`desktop/backend` 尚不可安装或运行。
- `desktop/` 与 `native/` 不在 pnpm workspace 内，需要单独构建与测试。
- 安装包体积因此明显增大（每个约 50–90 MB，宿主 bundle 约 1.05 万文件）；这是自带 Node 与生产依赖的代价。

## 文档

| 文档                                                       | 内容                                                               |
| ---------------------------------------------------------- | ------------------------------------------------------------------ |
| [`docs/architecture.md`](docs/architecture.md)             | 运行、协议与数据流：登录、流式运行、记忆三级、附件上传、上下文压缩 |
| [`docs/project-principles.md`](docs/project-principles.md) | 技术决策与理由（编号 Q 条目）                                      |
| [`docs/deploy-local.md`](docs/deploy-local.md)             | 本机生产部署、端口与排障                                           |
| [`docs/tui.md`](docs/tui.md)                               | 终端 Agent：按键、斜杠命令、插件、会话、宿主                       |
| [`docs/versioning.md`](docs/versioning.md)                 | SemVer 策略、tag 与 `scripts/version.mjs` 的修改范围               |
| [`docs/plans/`](docs/plans/)                               | 工程计划与事后复盘                                                 |
| [`AGENTS.md`](AGENTS.md)、[`CLAUDE.md`](CLAUDE.md)         | 工作规则：架构边界、测试环境与端口                                 |
| [`desktop/CLAUDE.md`](desktop/CLAUDE.md)                   | 两个桌面子项目的作用域规则                                         |

## 参与贡献

- 提交说明使用 [Conventional Commits](https://www.conventionalcommits.org/)；版本号与发布由 `pnpm version:*` / `pnpm release` 推导。
- 改动后至少运行 `pnpm lint`（含模块边界检查）与受影响包的测试；前端 / 交互 / 布局改动需在真实浏览器中验证几何位置，不能只凭构建通过下结论。
- 提交前只格式化自己改动的文件（`npx prettier --write --end-of-line auto <files>`），不要全量重排。
- 仓库目前没有 CI；门禁在本地执行。

## 许可

本项目原创源码与文档采用 [PolyForm Noncommercial License 1.0.0](LICENSE)：个人使用、研究、教育、非营利组织与政府机构使用均为许可用途；**商业使用需另行取得授权**（请通过 GitHub 议题联系维护者）。

第三方依赖保留各自许可（见 `package.json`、`pnpm-lock.yaml`、`go.mod` 及各包随附的许可文件），本许可不限制这些许可授予的权利。
