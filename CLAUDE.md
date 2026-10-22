# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目一句话

WebUI AI Agent 工作区：多用户/团队在浏览器创建、配置、运行 AI agent 并实时查看输出。已实现：本地账号 + JWT、网关鉴权转发、agent-service WS 流式运行/中断、内置工具族 + MCP/插件 Hub + LLM Hub、会话 memory（L1/Redis/PG 三级）、工作流 Canvas 编辑器与图运行器、远端 agent（Go）、Plan/Goal HITL。workspace-service 仍为预留骨架。

## 技术决策摘要

完整决策与理由见 `docs/project-principles.md`（每项含来源 Q 编号/用户设定/调研证据）；运行时/协议/数据流与扩展状态见 `docs/architecture.md`。

| 层            | 选型                                                                                                                                                           |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 后端          | Node.js + NestJS（Fastify，非 Express）+ TypeScript 微服务                                                                                                     |
| agent 运行时  | 自研可中断 async generator（流式 + 中断）；**工作流为自研图引擎**（`workflow/`，node kinds + per-run worker），LangGraph.js/LangGraph 已是过去参考，非升级路径 |
| 实时          | WebSocket（双向：流式输出 + interrupt / hitl_response / tool 获批）                                                                                            |
| 前端          | React 18 + Vite（CSR，功能密集 dashboard）+ TanStack React Query + Zustand + Tailwind                                                                          |
| 工作流画布    | `@comfyorg/litegraph`（ComfyUI 系节点语义：`INPUT_TYPES`/`RETURN_TYPES`/`object_info`）                                                                        |
| ORM           | Prisma（agent-service / auth-service 各一 schema）                                                                                                             |
| 配置+服务发现 | Nacos（**可选容器**；核心本地路径走 .env，不经 Nacos）                                                                                                         |
| 认证          | OAuth2 + 本地账号兜底，JWT 会话（refresh 轮换 + SHA-256 tokenHash）                                                                                            |
| 文件存储      | 默认本地 `UPLOAD_LOCAL_DIR`（`data/uploads`）；可选 MinIO（S3，gateway 直连）                                                                                  |
| 日志          | **统一 `@waw/logger` 包**（pino 结构化 + request id 贯穿 + 循环落盘日志），前端 `web/src/shared/logger.ts` 对齐同契约                                          |
| LLM 接入      | **`@waw/llm-compat` 包**：多供应商兼容层（openai_chat / openai_responses / anthropic_messages / 预留 gemini_native）+ 推理强度（reasoning）与采样参数方言      |
| Feature Flags | Unleash（可选容器）                                                                                                                                            |
| 构建          | Vite + tsc + pnpm（Q71 门槛，最少依赖；pnpm-workspace `allowBuilds` 白名单）                                                                                   |
| 工程          | pnpm workspace / ESLint+Prettier 严格 / Vitest / Conventional Commits + commitlint / CI（`.github/workflows/ci.yml`）                                          |

**偏离规范默认**：后端架构（微服务，默认模块化单体）、配置管理（Nacos，默认 .env）、仓库组织（Monorepo，默认 Polyrepo）、前端渲染（CSR，默认 SSR）。均为用户明确指定或落在 Q7 适用场景，详见 project-principles.md「偏离默认项汇总」。

## Monorepo 布局

pnpm workspace（`pnpm-workspace.yaml`：`services/*` `web` `tui` `packages/*`）：

| 目录                         | 角色                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `services/gateway`           | 唯一浏览器入口：静态 SPA（`WEB_DIST`）+ `/api` 反代 + 同源 `/agent` WS 反代（50ms token 合并）+ 上传（`api/uploads`）+ JWT 校验                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `services/agent-service`     | agent 运行时核心（体积最大，见下）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `services/auth-service`      | 本地账号 + OAuth2（stub）+ JWT 签发/刷新/轮换；仅经 gateway 访问                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `services/workspace-service` | **预留空壳**（仅 README），会话/项目/工具/记忆管理未来迁入                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `web`                        | React dashboard（CSR，视图由 `lib/app-route.ts` + `stores/ui.store.ts` 驱动）：`pages/`（Chat/Login/Plugins/Sessions/Settings/Workflows；models/trees 不是独立页）+ `stores/`（auth/chat-messages/live-runs/workflow-run/ui/engineering-tree）+ `hooks/`（会话/工作流运行）+ `services/`（`agent-ws` `api` `tree-api` `upload`）+ `lib/`（`slash` `chat-stream-dispatch` `live-run-registry` `app-route` `tree-*` `normalize-markdown`）+ `components/`（扁平文件，非按域分目录）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `tui`                        | **独立 CLI agent**（`@waw/tui`，2026-09 起不再连平台）：Ink 7 + React 19；进程内 agent 内核（fork 自 agent-service@8cce5c34，`tui/src/agent/` 独立演进）——直连 LLM（`~/.waw/tui/config.json` + `WAW_LLM_*`，无 key 降级 stub 演示）、pwsh 工具（`shell::exec` `fs::read_file` `fs::write_file` `misc::echo` `human::ask` `tool::search`/`tool::load`/`plugin::help`）、HITL 审批、会话 JSONL 落盘；斜杠命令以 `tui/src/slash/commands.ts` 的 `COMMANDS` 为唯一源（`/new /resume /clear /compact /reasoning /tools /plugins /modules /config /model /help /quit`）。**内核→UI 走 `tui/src/feed/events.ts` 的 `AgentEvent` 判别联合**（`block`/`state`/`metrics`/`hitl`/`hitlDone`/`pluginMount`/`pluginStatus`/`pluginUnmount`）→ `feed/mapper.ts` → `ui-state/reducer.ts`——**加 UI 事件先扩这个联合，勿硬编码渲染路径**。尺寸取 `lib/terminal-size.ts` 的 `useTerminalSize()`（择 `getWindowSize()`，规避 Windows console 把 scrollback 当 `stdout.rows` 导致流溢出到输入行）。**`tui/src/core/` 是模块系统**：`Module`（`core/module.ts`；`init` 不得有副作用，`required` 判定标准是「没有它程序还是不是同一个程序」）+ `Chain`（`core/chain.ts`，插件可插入 stage 的具名管道）+ `SubManager`（必须同进退的几个模块，对外只开一扇门），装配入口 `core/bootstrap.ts`，`coreManager` 本身即插件；`/modules` 面板可开关非必需模块。**加可选能力要新增 module + 插入点，不要直接调内核内部**。详见 `docs/tui.md`、`docs/tui-core-modules.md` |
| `packages/shared-types`      | **前后端契约唯一权威**：`AgentStreamEvent`/`AgentControlMessage`/`SessionMessage`/`ToolDefinition`/`WorkflowNode`/`Attachment`/LLM Hub DTO 等（改协议先改这里）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `packages/llm-compat`        | 各供应商 wire 格式 / auth / endpoint / presets（cc-switch 思路精简版），被 agent-service 与 tui（fork 后的 `tui/src/agent/llm.ts`）依赖                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `packages/dev-runtime`       | **跨平台本地编排**（非 Docker）：嵌入式 Postgres 二进制 + 多服务子进程 + 单入口 :8787 反代（`runtime-state` `proxy` `processes`）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `packages/logger`            | `@waw/logger`：pino + Nest logging interceptor + 循环落盘（http.interceptor）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `native/waw-remote-agent`    | Go 远端无 UI 工具面：worker（stdio / WS 逆连 `--dial-ws`）与 daemon 双进程 supervisor；不调 LLM、不持 API Key                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `native/bdy-core`            | Go 百度网盘时间线库（模块名仍为 `baiduyunStorage`），**无 CLI**：agent-service 子进程 spawn，走 stdin/stdout 长度前缀 JSON-RPC（`tree.init/status/add/snapshot/list/switch/checkout` + `netdisk.status/auth.begin/poll/import/sync.flush`）。webui 侧 `business/bdy/` + `api/bdy.controller.ts`；配置在项目 `.waw/bdy/config.json`（`BDY_CONFIG_HOME`）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `tools/pdb`                  | pwsh + node-pty 交互式 CLI 调试环境（ConPTY 整屏快照/回放），**非 workspace 成员**、非项目组成，仅供调试 TUI 类交互程序                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `desktop/`                   | **非 pnpm workspace 成员，三个并列子项目**：`vscode`（vendor 的微软 VS Code 上游 clone + web-agent 集成，npm 工具链）、`agent-desktop`（Tauri 2 + Vite/React 桌面壳，后端取 TUI `kernelFeed` :5191）、`backend`（从 agent-service 拆出的 `@desktop/*` 能力包，尚不可运行）。根 `pnpm -r` **不覆盖**这三个目录；构建/测试/风格规则见 `desktop/CLAUDE.md` 与 `desktop/vscode/AGENTS.md`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `scripts/`                   | 部署（`deploy-local-domain*.sh` `restart-backend.sh`）、smoke（`*-smoke.mjs`）、win（见下）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `infra/`                     | `docker-compose.yml`（可选完整栈：PG/Redis/Nacos/MinIO/Unleash）、`docker-compose.prod.yml`（正式+nginx）、`systemd/`、`nginx/`、`k8s/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

agent-service（`services/agent-service/src`）按 `api / business / shared / config` 分层（120+ 文件，**业务集中在 `business/`**）：

- `agents/`：runner（可中断 async generator 主循环）、system prompt 构建、`tool-approval-hitl`
- `business/tools/`：**内置工具族**（`shell-exec` `web-search` `http-fetch` `plan` `goal` `memory` `e2b-sandbox` `envd-manage` `browser-use` `read-image` `subagent` `workflow.*` `remote-agent-daemon` 等 40+）+ `tool-registry`/`tool-executor`（MCP 标准 `ToolDefinition`）
- `business/plugin-hub/`：外部插件（MCP stdio / skill）市场注册与激活（`search_tools` / `load_tools` 广告解耦）
- `business/llm-hub/`：模型供应商/模型管理（file 或 Prisma 存储）
- `business/workflow/` → 独立 `workflow/` 域：`graph/`（validate/layers/patch/fill-slots）、`nodes/kinds`（node 唯一源 def+execute）、`runner/`（execute-graph）、`worker/`（per-run worker 子进程，父进程只编排；单测可 `WORKFLOW_INLINE=1`）
- `business/session/`：conversation-memory（L1 内存 → L2 Redis 防抖 → 落 PG）、计划/目标（session-plan/session-goal）
- `business/remote/`：远端 agent RPC、SSH、token 管理
- `shared/`：`jwt-auth.guard` `ws-auth` `action-queue`（运行中插队重发）`run-shell`（shell 执行 + HITL 审批）`redis` `logger` 等横切件

> 上表列的是主要域，**不是全部**——`business/` 下还有 `bdy` `context` `git` `goals` `hooks` `mcp` `ocr` `plans` `pursuit` `scheduler` `settings` `workspaces` 等，新增代码前先 `ls services/agent-service/src/business` 核对现状。

## 数据与协议要点

- **契约**：一切跨服务/跨端类型出自 `@waw/shared-types`。`AgentStreamEvent`（token/thinking/tool_call/tool_result/plan_updated/…）+ `AgentControlMessage`（run/interrupt/hitl_response/sync/resume）走同一条 WS。**改协议先改 shared-types，再动两端。**
- **WS 鉴权**：连接 URL 携 `?token=<access jwt>`；run 到达后服务端生成 requestId，先回推 `tool_call{tool:'session'}` 让前端绑定，中断按 requestId 取消对应 AbortController。
- **Run 隔离**：工作流 Run 独立目录 + Abort 管道 + cgroup/systemd-run 瞬时 slice 限 CPU/内存。
- **Redis key**：`waw:mem:{userId}:{sessionId}`（TTL 7d）；`REDIS_ENABLED` 默认 0，本地可不用。
- 完整数据流（登录/刷新、流式运行、memory 三级、附件上传、上下文压缩）见 `docs/architecture.md`。

## 构建 / 测试 / Lint / 运行命令

```bash
pnpm install                       # 安装（若提示 embedded-postgres build 被忽略：pnpm approve-builds 再装）
pnpm setup                         # 生成 .env（若不存在）+ 准备嵌入式 PG + prisma db push
pnpm start:local                   # 拉起 PG + 三后端 + web + 单入口反代 → http://127.0.0.1:8787/（无需 Docker）
pnpm stop:local  /  pnpm status:local
pnpm db:init / pnpm db:serve       # 仅数据库：一次性初始化 / 常驻（systemd 用）
pnpm dev                           # 高级热重载：gateway:3000 agent:3001 auth:3002 web:5173（需外部 PG）
pnpm dev:backend / pnpm restart:backend
pnpm build                         # 构建全部 workspace（agent/auth build 内含 prisma generate）
pnpm build:backend                 # 只构建 backend（shared-types → auth/agent/gateway）
pnpm test                          # 全部测试（Vitest）
pnpm --filter <pkg> test           # 单个 workspace 测试
pnpm --filter <pkg> test -- <file> # 单个测试文件（如 pnpm --filter @waw/agent-service test -- workflow-runner.test.ts）
pnpm lint / pnpm typecheck / pnpm format:check
pnpm deploy:domain                 # 本机生产部署（systemd user，见下；非用户明确要求不得执行）
pnpm build:remote-agent            # 原生 Go 远端 agent（native/waw-remote-agent/build.sh）
pnpm smoke:slash | smoke:stream | smoke:compress | smoke:format   # 端到端 smoke 脚本
node scripts/workflow-smoke.mjs    # 工作流端到端（另见 scripts/smoke-remote-agent-pod.sh 等）
pnpm --filter @waw/tui start      # 独立 CLI agent（需交互式终端；先 build；无后端依赖）
pnpm --filter @waw/tui dev        # TUI 热重载（tsx 直跑 src/cli.tsx）
pnpm --filter @waw/tui test       # TUI 测试（含 src/**/*.test.ts 共址用例）
pnpm build:bdy-core:win           # 原生 Go 百度网盘库（Windows；Linux 用 build:bdy-core）
# 桌面壳（非 workspace，详见 desktop/CLAUDE.md）
pnpm --dir desktop/agent-desktop install --ignore-workspace  # 必须带 --ignore-workspace
pnpm --filter @waw/tui host                                  # 另开终端：TUI 内核宿主 http://127.0.0.1:5191
pnpm --dir desktop/agent-desktop dev                         # 浏览器 UI http://127.0.0.1:5190/（tauri:dev 出原生窗口）
```

**CI 全量门槛**（`.github/workflows/ci.yml`，PR 与 main/develop 推送）：`format:check → lint → typecheck → build → test`，五步全绿才算过；本地提交前按同序自检。

`pnpm start:local` 与 `pnpm dev` 的区别：前者由 `@waw/dev-runtime` 统一编排（嵌入式 PG + 单入口 8787，跑 **dist 产物**，后端改动需重建）；后者并行拉起四个 dev server 走热重载，需自备外部 PG。

Workspace 包名：`@waw/gateway` `@waw/agent-service` `@waw/auth-service` `@waw/workspace-service` `@waw/web` `@waw/tui` `@waw/shared-types` `@waw/llm-compat` `@waw/dev-runtime` `@waw/logger`（waw = webui-agent-workspace）。运行环境：Node ≥20、pnpm ≥10（CI 固定 Node 20 + pnpm 11；`packageManager` 固定 pnpm 11.15.1）。

测试放各包 `test/`（vitest，node 环境为主；web 用 jsdom + Testing Library）。agent-service 测试可直接 `import` 业务模块；跑工作流 runner 单测用 `WORKFLOW_INLINE=1`。**例外：`tui` 是双轨**——`test/`（渲染/集成）+ `src/**/*.test.ts`（逻辑共址），`tui/vitest.config.ts` 两边都 include。

> **助手 Markdown 归一化有 3 份自律拷贝，是刻意设计、勿合并**：`web/src/lib/normalize-markdown.ts`（引 `@waw/shared-types`）、`services/agent-service/src/business/normalize-assistant-markdown.ts`、`tui/src/lib/normalize-markdown.ts`（自包含，连 `turn-end`/`tool-output-sanitize` 一并拷贝）。三方须语义同步，但**不共享模块**——用户明确要求 TUI 不得引用 web-agent 侧文件（改一处时手动对齐另两处）。

## 端口与部署约定（必须遵守）

完整说明见 [`docs/deploy-local.md`](docs/deploy-local.md) 与 `AGENTS.md`。

| 模式             | 浏览器入口                 | 启动                                                                                                                                   |
| ---------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| **本机生产**     | **http://127.0.0.1:3000/** | `pnpm deploy:domain`（systemd user）                                                                                                   |
| 跨平台开发       | http://127.0.0.1:8787/     | `pnpm start:local`（dev-runtime）                                                                                                      |
| 高级热重载       | http://127.0.0.1:5173/     | `pnpm dev`                                                                                                                             |
| **Windows 单机** | http://127.0.0.1:8080/     | `scripts/win/waw-service.ps1`（计划任务 `WAW-Agent-Stack` 登录自启，无窗口 `run-hidden.vbs`；dist 进程崩溃自动重启，日志 `logs/win/`） |

- **禁止自动部署**：除非用户本轮明确说「部署 / 发布 / deploy」，不得启动 `deploy-local-domain*` 或等价流程；明确要求时用后台包装 `bash scripts/deploy-local-domain-bg.sh`（部署会重启后端 service、打断当前对话）。
- **生产入口是 gateway :3000 单端口**（SPA + `/api` + 同源 `/agent` WS），不经过 nginx/TLS/域名反代。前端生产 env：`VITE_API_URL=/api`、WS 由页面 host 推导（相对路径），不要写 `https://` 或独立端口。
- systemd user 单元：`waw-postgres`（`WAW_FORCE_EMBEDDED_PG=1`）、`waw-auth-service`、`waw-agent-service`、`waw-gateway`（`WEB_DIST=<repo>/web/dist`）。状态：`systemctl --user status waw.target`；服务日志：`/tmp/waw-logs/{gateway,agent,auth}.log`（被 /tmp 清理导致 209/STDOUT 时先 `mkdir -p /tmp/waw-logs` 再 restart）。
- 部署日志：`/tmp/waw-deploy/deploy-run.log`；PID：`/tmp/waw-deploy/deploy.pid`。
- 健康检查：`curl http://127.0.0.1:300{0,1,2}/health` + `curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/`。
- 部署会重启 agent-service 致 WebSocket 断开，完成后刷新页面即可。部署前先确认是否有新改动需要重新部署（对比上次部署时间）。
- 容器正式环境（可选）：`docker compose --env-file infra/docker.env -f infra/docker-compose.prod.yml up -d --build`（nginx 入口，见 `infra/nginx/docker-web.conf`）；与 systemd 本机路径二选一。

## Q74 计划先行约定（必须遵守）

所有计划编写与代码更改走：**计划 → 确认 → 执行 → 验证**。

- 实现功能前先呈现计划（目标、改动范围、涉及文件、影响面、回滚）获确认；小改动可豁免计划文档但仍先说明要做什么。
- **大改动前必须** `codemap blast-radius --ref main .` 评估影响面，写入计划。
- 偏离计划时停下来同步，不擅自扩大范围。
- 架构决策变更同步更新 `docs/project-principles.md` 并注明原因。
- **产品 Plan 模式**（会话 TODO）见 `docs/plans/plan-mode.md`，与工程 `docs/plans/*.md` 计划文档区分；产品 Plan 落盘在 workspace `.waw/plans/`（模型只见 `currentTodo`），工程计划在 `docs/plans/` / `docs/superpowers/plans/`。

## 规范母本与文档地图

| 文档                                                                                | 角色                                                                                                |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `docs/project-principles.md`                                                        | **决策母本**：每个技术决策 + 来源（Q 编号 / 用户设定 / Q73 调研）+ 理由；改架构决策必须同步更新此处 |
| `docs/architecture.md`                                                              | 架构图、微服务划分、关键数据流（流式运行 / JWT / memory 三级 / 附件）、工具 harness P0–P6 阶段表    |
| `docs/deploy-local.md`                                                              | 本机 systemd 部署与排障                                                                             |
| `docs/tui.md` / `docs/tui-core-modules.md`                                          | TUI 用户面（渲染 / 按键 / 斜杠命令 / 模块边界）与模块系统接口                                       |
| `docs/tui-hub-ui.md` / `docs/tui-input-design.md`                                   | TUI 工具/插件 Hub 面板与主工作台输入面的视觉/交互设计（Tokyo Night + grok-build 语言）              |
| `desktop/CLAUDE.md`                                                                 | `desktop/` 三个子项目的作用域规则（根 `pnpm -r` 不覆盖、各自工具链与 Lint 例外）                    |
| `docs/db-schema-plan.md`                                                            | PG schema `waw` 表结构与存储介质决策（agent-service 迁移计划）                                      |
| `docs/pluggable-architecture-audit.md` / `docs/plugin-capability-and-modularity.md` | 可插拔接缝审计与插件能力边界（带 `file:line` 证据，标注「当前不存在」的部分）                       |
| `docs/plans/` / `docs/superpowers/`                                                 | 工程计划与规格（与产品 Plan 的 `.waw/plans/` 命名空间分离）                                         |

**母本优先级链（M1，任何决策都按此排序）**：安全 > 生产可用性门槛（生态稳定 Q73 > 可调试与日志 Q72 > 构建轻量 Q71）> 性能 = 体验 > 开发便利。门槛项不满足直接淘汰，不参与权衡。

**母本本身**是《通用项目原则规范》（Q1–Q74 + M1–M3），以 Claude Code 插件 `nova-assistant@general-project-template` 分发（源码 git@gitee.com:xthintain/general-project-template.git 的 `plugin/`）。遇到新决策点：先 Grep 母本定位条目（`Grep "Q55" path=...`，母本在 `~/.claude/plugins/cache/general-project-template/nova-assistant/<version>/skills/nova-assistant/reference/`），按条目类型处理；母本未覆盖按 M3 泛化原则研究后补全，并记入 `docs/project-principles.md`。

## 分层职责（Q9）

| 层                                | 做                                | 不做                       |
| --------------------------------- | --------------------------------- | -------------------------- |
| api（controller）                 | 入参校验、调用 business、返回响应 | 不写业务逻辑、不直接操作库 |
| business（service）               | 业务逻辑、事务                    | 不处理 HTTP 格式           |
| shared（logger/middleware/guard） | 横切关注点                        | 不含业务逻辑               |
| config                            | 从环境/Nacos 读取配置             | —                          |

> 适用于 `services/*/src` 与 `tui/src`（TUI 的对应分层见 `docs/tui-core-modules.md`）。

## 工具调用规范（必须遵守）

Agent 执行任务时，工具调用必须走**真正的 function-call / tool-call**，否则工具无法执行：

- **不要把工具调用输入到正文里**。需要调用工具时，必须发出结构化的 tool-call（function-call）。**禁止**在正文/思考中以 `<invoke>`、`<tool_call>`、XML 标签、伪代码或文字描述等方式"假装"调用——这些不会真正执行，等同未调用。
- 内置工具已在 `tools[]` 中直接可用，可直接 function-call，无需 search/load。
- 扩展工具 / MCP 插件：先 `search_tools` 查简要信息，再 `load_tools` 加载详情后才能真正调用。
- 需要读文件 / 跑命令时，立即 function-call（`read_file`/`shell_exec`），不要只写"让我去看看…"而不发出调用。
- 工具结果显示后，用自然语言简要总结；**不要**在正文粘贴原始 JSON / shell 输出。
- 若上一条 side-effect 工具（如 shell_exec 黑名单命中、部署重启服务等）需要确认或被拒绝，应停下来同步，不擅自扩大范围。

## 工具执行纪律（必须遵守）

以下为 Agent 执行 `shell_exec` / 文件读写时的行为约束，违反会导致冗余操作或内容损坏：

- `shell_exec` 默认 cwd 已是仓库根目录。**禁止**再写 `cd /home/xthintain/projects/webui-agent-workspace` 或 `cd … && …`（本机上这条路径是另一环境的旧引用，不适用）。
- 进子目录：用**相对路径**（如 `services/agent-service`），或 `shell_exec.cwd` 参数（须在可写根内），不要用绝对 `cd`。
- **写文件 / 命令内容一律给原始文本**：真实换行、真实引号，直接写原样内容。**不要**自写转义序列（如 `\n`、`"`、`\\`）——工具协议 JSON 会自动处理引号转义。若发现内容出现字面量 `\n` 或 `"`，说明写错了，应改为原始字符。

## 编码规则与本机约定

- 本仓库硬性工程规则（分层职责、文件 ≤800/1000 行、测试要求、统一配置/日志/错误处理等）见用户全局 `~/.claude/CLAUDE.md`；运行时/端口/排查规则见 `AGENTS.md`（冲突时以更严格者为准）。
- **双平台**：Windows 11 + pwsh 与 Arch Linux + zsh 都在使用。终端命令按当前平台选语法（项目内 bash 脚本照旧用 bash）。Windows 部署用 `scripts/win/`（无第三方依赖，MJS + PS1），勿把 Windows 机当 Linux 用 systemd；Linux 部署用 `pnpm deploy:domain`（systemd user）。
- 排查 Bug 走 `AGENTS.md`「问题排查铁律」：先定性再定位、codemap 追依赖、沿链路逐层核实、证据支撑结论、修复后复现验证；上下文/运行态问题必须同时查服务端与前端两侧。

## codemap 使用约定

- 结构/依赖/影响面查询优先走 codemap（项目根执行 `codemap .`），而非全目录扫描。
- 结构图：`codemap --exclude node_modules,dist,.git,coverage,.turbo,.codemap .`
- 依赖流：`codemap --deps --exclude node_modules,dist,.git,coverage,.turbo .`
- 影响面（某文件被谁依赖）：`codemap --importers <file> --depth 2`
- 大改前看改动影响（Q74）：`codemap --diff --ref main`
- 跨会话/跨 agent 交接：用 MCP codemap 的 `get_handoff` 工具（CLI 无 handoff 子命令）
- 基线结构快照：`.codemap/structure-baseline.txt`（骨架阶段生成）

## 待决项（Learning contribution，需用户填写）

- `.env` 中的 OAuth2 providers（GitHub/Google…）
- `.env` 中的 LLM 默认模型与温度（agent-service 现以 LLM Hub 管理，`.env` 默认值已非唯一来源）
- 必问项 #10/#11/#12 待时机
