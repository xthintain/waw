# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目一句话

WebUI AI Agent 工作区：多用户/团队在浏览器创建、配置、运行 AI agent 并实时查看输出。已实现：本地账号 + JWT、网关鉴权转发、agent-service WS 流式运行/中断、内置工具族 + MCP/插件 Hub + LLM Hub、会话 memory（L1/Redis/PG 三级）、工作流 Canvas 编辑器与图运行器、远端 agent（Go）、Plan/Goal HITL。workspace-service 仍为预留骨架。

## 技术决策摘要

完整决策与理由见 `docs/project-principles.md`（每项含来源 Q 编号/用户设定/调研证据）；运行时/协议/数据流与扩展状态见 `docs/architecture.md`。

| 层            | 选型                                                                                                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 后端          | Node.js + NestJS（Fastify，非 Express）+ TypeScript 微服务                                                                                                                |
| agent 运行时  | 自研可中断 async generator（流式 + 中断）；**工作流为自研图引擎**（`workflow/`，node kinds + per-run worker），LangGraph.js/LangGraph 已是过去参考，非升级路径            |
| 实时          | WebSocket（双向：流式输出 + interrupt / hitl_response / tool 获批）                                                                                                       |
| 前端          | React 18 + Vite（CSR，功能密集 dashboard）+ TanStack React Query + Zustand + Tailwind                                                                                     |
| 工作流画布    | `@comfyorg/litegraph`（ComfyUI 系节点语义：`INPUT_TYPES`/`RETURN_TYPES`/`object_info`）                                                                                   |
| ORM           | Prisma（agent-service / auth-service 各一 schema）                                                                                                                        |
| 配置+服务发现 | Nacos（**可选容器**；核心本地路径走 .env，不经 Nacos）                                                                                                                    |
| 认证          | OAuth2 + 本地账号兜底，JWT 会话（refresh 轮换 + SHA-256 tokenHash）                                                                                                       |
| 文件存储      | 默认本地 `UPLOAD_LOCAL_DIR`（`data/uploads`）；可选 MinIO（S3，gateway 直连）                                                                                             |
| 日志          | **统一 `@waw/logger` 包**（pino 结构化 + request id 贯穿 + 循环落盘日志），前端 `web/src/shared/logger.ts` 对齐同契约                                                     |
| LLM 接入      | **`@waw/llm-compat` 包**：多供应商兼容层（openai_chat / openai_responses / anthropic_messages / 预留 gemini_native）+ 推理强度（reasoning）与采样参数方言                 |
| Feature Flags | Unleash（可选容器）                                                                                                                                                       |
| 构建          | Vite + tsc + pnpm（Q71 门槛，最少依赖；pnpm-workspace `allowBuilds` 白名单）                                                                                              |
| 工程          | pnpm workspace / ESLint+Prettier 严格 / Vitest / Conventional Commits + commitlint / 本地 lint+test（CI 已移除，无 `.github/`）                                           |
| 许可          | **PolyForm Noncommercial License 1.0.0**（原创源码与文档；`LICENSE` + 根 `package.json`）：个人/研究/教育/非营利/政府可用，**商业使用需另行授权**；第三方依赖保留各自许可 |

**偏离规范默认**：后端架构（微服务，默认模块化单体）、配置管理（Nacos，默认 .env）、仓库组织（Monorepo，默认 Polyrepo）、前端渲染（CSR，默认 SSR）。均为用户明确指定或落在 Q7 适用场景，详见 project-principles.md「偏离默认项汇总」。

## Monorepo 布局

pnpm workspace（`pnpm-workspace.yaml`：`services/*` `web` `tui` `packages/*`）：

| 目录                         | 角色                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `services/gateway`           | 唯一浏览器入口：静态 SPA（`WEB_DIST`）+ `/api` 反代 + 同源 `/agent` WS 反代 + 上传（`api/uploads`）+ JWT 校验                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `services/agent-service`     | agent 运行时核心（体积最大，见下）；WS 侧 50ms 合并同类 token 帧（`business/agent-gateway/token-coalesce.ts`）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `services/auth-service`      | 本地账号 + OAuth2（stub）+ JWT 签发/刷新/轮换；仅经 gateway 访问                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `services/workspace-service` | **预留空壳**（仅 README），会话/项目/工具/记忆管理未来迁入                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `web`                        | React dashboard（CSR 视图由 `lib/app-route.ts` 的 `viewFromPath` 解析，无 react-router：`/` `/sessions` `/workflows` `/plugins` `/settings` `/trees` `/trees/chat`；`/trees*` 为全屏页，未知路径回落 `/`）：`pages`（chat/sessions/plugins/workflows/settings/login）+ `components/engineering-tree`（工程树全屏页）+ `stores`（auth/chat-messages/live-runs/workflow-run/engineering-tree/ui；`ui.store.ts` 只是导出面，实现在 `ui-shell.slice.ts` / `ui-conversation.slice.ts`）+ `lib/slash`（`/goal /plan /loop /btw /workflow /subagent` 与 `$` 面板）                                                                                                                                                                                                                                                                                                                                                                                                     |
| `tui`                        | **独立 CLI agent**（`@waw/tui`，2026-09 起不再连平台）：Ink 7 + React 19；进程内 agent 内核（fork 自 agent-service@8cce5c34，`tui/src/agent/` 独立演进）——直连 LLM（`~/.waw/tui/config.json` + `WAW_LLM_*`，无 key 时不伪造回复、每轮以配置错误结束）、HITL、会话 JSONL 落盘与 `/resume`；主屏 + 定高帧界面（中间视口内部滚动，非 alt-screen）+ grok-build 工具块；共享内置工具包 121 个（CLI 115 个，桌面多 6 个宿主表面；常驻 `tools[]` 55 / CLI 51，其余按需加载），扩展包按需加载；斜杠命令 `/new /resume /clear /compact /reasoning /tools /plugins /modules /config /model /help /quit`；推理强度 8 档（`off                                                                                                                                                                                                                                                                                                                                              | none | minimal | low | medium | high | xhigh | max`，`Ctrl+R`循环 off→low→medium→high）；插件两面：工具走 ToolRegistry，UI 插件走`tui/src/plugin/`（启动扫 `<configDir>/plugins/*.plugin.mjs`），详见 `docs/tui.md` |
| `packages/shared-types`      | **前后端契约唯一权威**：`AgentStreamEvent`/`AgentControlMessage`/`SessionMessage`/`ToolDefinition`/`WorkflowNode`/`Attachment`/LLM Hub DTO 等（改协议先改这里）；另含 `auth.ts`（`AuthResult`）、`llm-wire.ts`（wire 消息）、`tui-wire.ts`（TUI 宿主与 desktop 共用的叶子类型）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `packages/llm-compat`        | 各供应商 wire 格式 / auth / endpoint / presets（cc-switch 思路精简版），被 agent-service 与 tui（fork 后的 `tui/src/agent/llm.ts`）依赖                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `packages/plan-core`         | **Plan 纯规则层**：类型（复用 `@waw/shared-types`）、不变量（current/推进/嵌套/关闭）、起始模板、playbook 路由；无 I/O、无 UI、无 spec/goal 依赖，被 tui 与 agent-service 共用                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `packages/dev-runtime`       | **跨平台本地编排**（非 Docker）：嵌入式 Postgres 二进制 + 多服务子进程 + 单入口 :8787 反代（`runtime-state` `proxy` `processes`）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `packages/logger`            | `@waw/logger`：pino + Nest logging interceptor + 循环落盘（http.interceptor）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `native/waw-remote-agent`    | Go 远端无 UI 工具面：worker（stdio / WS 逆连 `--dial-ws` / HTTP 长轮询 `--dial-http`）与 daemon 双进程 supervisor（两种远端传输任选，worker 继承 daemon 的选择）；不调 LLM、不持 API Key                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `native/bdy-core`            | **工程树内核**（Go，模块名 `baiduyunStorage`，无 CLI）：百度网盘版本存储 + 本地内容寻址仓库 `bdynd`。agent-service spawn `native/bdy-core/dist/bdy-core`，走 stdin/stdout 4 字节大端长度前缀 JSON-RPC；无独立端口/systemd unit。详见下节                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `native/waw-tools`           | **工具执行层 Rust sidecar（P5 Rust-only 收口）**：stdio 4 字节大端长度前缀 JSON-RPC，已迁 62 个工具（`misc`/`fs`/`skill::read`/`code::{map,syntax}`/`github::{inspect,search}`/`web::{fetch,search}`/`cmd::apply_patch`/`cmd::goal::{get,update,control}`/`llm::list_models`/`cmd::plan::*`/`sandbox::envd`/`bdy::*`/`mem::*`/`spec::*`）；已移除 `WAW_TOOL_RUNTIME=ts\|shadow` 切换，缺失二进制 fail-closed，`kernelFeed` / `http-host` 统一注入 `WawTools`；显式例外为远端 `fs::*`/`cmd::apply_patch`（`remote/adapters.ts`）、远端 `spec::*`（`host.fallbackTs` → `remoteSpecIo`）、Lua `code::syntax`（`NATIVE_SYNTAX_FALLBACK` → `luaparse`）、`shell::exec` 原生 job 仅 POSIX（Windows 走 `shell-exec.ts`）与 `bdy::{rm,cp,mv}` HITL 确认（TS `bdyConfirmGate`）；定义、schema、审批与路径策略全在 TS，`tui/test/fixtures/tool-catalog.snapshot.json` 冻结 121 个工具定义；构建 `pnpm build:waw-tools`、测试 `pnpm test:waw-tools`（不在 `pnpm test` 内） |
| `desktop/`                   | **非 pnpm workspace 成员，两个并列子项目**：`agent-desktop`（Tauri 2 + Vite/React 桌面壳，后端取 TUI `kernelFeed` :5191）、`backend`（从 agent-service 拆出的 `@desktop/*` 能力包，尚不可运行）。根 `pnpm -r` **不覆盖**这两个目录；构建/测试/风格规则见 `desktop/CLAUDE.md`。vendor 的 VS Code 集成（`desktop/vscode`，17,188 文件）已于 2026-11-25 整体移除，需要时从 git 历史取                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `scripts/`                   | 部署（`deploy-local-domain*.sh` `restart-backend.sh`）、smoke（`*-smoke.mjs`）、win（见下）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `tools/pdb/`                 | **非 workspace 成员**的 pwsh + node-pty 交互式 CLI 调试器（ConPTY 整屏快照/回放）；自带 `package-lock.json`，需在其目录单独 `npm install`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `infra/`                     | `docker-compose.yml`（可选完整栈：PG/Redis/Nacos/MinIO/Unleash）、`docker-compose.prod.yml`（正式+nginx）、`systemd/`、`nginx/`、`k8s/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `rust/`                      | **非 workspace 成员**的 Rust 后端重写工作区（Cargo workspace，`crates/*`，edition 2021 / resolver 2）：strangler 路线把后端执行面逐步迁到 Rust（`waw-contracts`/`waw-db`/`waw-auth`/`waw-gateway`/`waw-llm`/`waw-tools-host`/`waw-agent`/`waw-host`/`waw-workflow`/`waw-plugins`/`waw-runtime`/`waw-agent-service`/`waw-conformance`）；Batch 1 已全部有实现，Node 仍是唯一写者、尚无运行时流量路由到此；规格/计划/任务矩阵在 `docx/SPEC.md`、`docx/PLAN.md`、`docx/TASKS.md` 与 `rust/README.md`。门禁 `scripts/check-rust.sh`（fmt + clippy `-D warnings` + test，默认 `CARGO_BUILD_JOBS=1` 防 OOM）；与 `native/waw-tools`（独立 sidecar）不是一回事                                                                                                                                                                                                                                                                                                         |
| `docx/`                      | 设计/规格文档与 fixture（`SPEC.md`/`PLAN.md`/`TASKS.md`/`AUDIT.md`、`fixtures/`）；非代码、非 workspace                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `windows/`                   | **非 workspace 成员**的 Windows 专用适配（只在 Windows 生效，不进任何包编译/测试路径）：`wallpaper-tint/` 是壁纸主题 UI 插件 `windows-tint.plugin.mjs` + 安装脚本 `install.mjs`（装到 `~/.waw/tui/plugins/`，支持 `--uninstall` / `--selftest`，`WAW_PLUGIN_DIR` 可覆盖）；与 `scripts/win/`（Windows 服务启停）不是一回事，详见 `windows/README.md`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

`native/*`、`desktop/`、`tools/pdb/`、`windows/`、`rust/` 均不在 pnpm workspace 内（根 `pnpm -r` 不覆盖）；Go 模块用 `go -C native/<项目> test ./...` 单独测，Rust 后端工作区用 `scripts/check-rust.sh` 或 `cargo test --workspace`（在 `rust/` 下）单独测。

agent-service（`services/agent-service/src`）按 `api / business / shared / config` 分层，另有同级的 `agents/`（run 主循环）、`workflow/`（图引擎）、`db/`（PrismaService）；200+ 文件，**业务集中在 `business/`**：

- `agents/`：`agent-runner.ts`（可中断 async generator 主循环）、`tool-approval-hitl`、按 wire 的 `finish`（stopReason/end）终止或续跑；system prompt 组装在 `business/prompts/`（每轮由 run loop 调用）
- `api/`：HTTP controller + 两个 WS gateway（`agent.gateway.ts` 对话、`remote-agent.gateway.ts` 远端逆连）；控制消息按职责拆在同目录 `agent-gateway-{control,resume,hitl,jobs}.ts`，run 主循环在 `business/agent-gateway/run-loop.ts`
- `business/tools/`：**内置工具族**（`builtin/` 纯工具、`host/` shell/fs/沙箱/远端、`workflow/`；`shell-exec` `web-search` `http-fetch` `plan` `goal` `memory` `e2b-sandbox` `envd-manage` `browser-use` `read-image` `subagent` `present` `workflow.*` `remote-agent-daemon` `workspace-fs` 等 40+）+ `surface/` 的 `tool-registry`/`tool-executor`（MCP 标准 `ToolDefinition`）与 `search_tools`/`load_tools`
- `business/plugin-hub/`：外部插件（MCP stdio / skill / hook）市场注册与激活（`search_tools` / `load_tools` 广告解耦）
- `business/llm-hub/`：模型供应商/模型管理（file 或 Prisma 存储）
- `workflow/`（与 `business/` 同级）：`graph/`（validate/layers/patch/fill-slots）、`nodes/kinds`（node 唯一源 def+execute）、`runner/`（execute-graph）、`worker/`（per-run worker 子进程，父进程只编排；单测可 `WORKFLOW_INLINE=1`）、`sandbox/`（每-run 运行目录 + cgroup/systemd-run 限 CPU/内存）、`templates/`（模板 CRUD）
- `business/session/`：会话运行（session-run / session-event-bus）、Prisma 会话与 memory 存储、跨会话上下文检索；memory 权威实现在 `business/conversation-memory.ts`（L1 进程内存，空闲 30 分钟卸载 → L2 Redis 直写 → 300ms 防抖异步刷 PG）
- 其他业务域：`business/agent-gateway/`（run-loop/delivery/stream-effects/token-coalesce）、`business/prompts/`（system prompt 组装）、`business/context/`（上下文压缩）、`business/goals|plans|pursuit/`（Plan/Goal HITL 续跑）、`business/ocr/`、`business/scheduler/`、`business/settings/`、`business/workspaces/`、`business/hooks/`、`business/git/`、`business/mcp/`、`business/bdy/`（工程树，见下节）、`business/remote/`（SSH/token）
- `shared/`：`jwt-auth.guard` `ws-auth` `action-queue`（运行中插队重发）`run-shell`（shell 执行 + HITL 审批）`redis` `logger` 等横切件

## 工程树与 bdy-core

**工程树**给工作区目录做原地快照，并可在快照节点间切换 checkout（前端 `/trees` 全屏页）。

- 链路：`web/src/components/engineering-tree/` + `stores/engineering-tree.store.ts` + `services/tree-api.ts` → gateway（`api/agent-proxy/bdy-proxy.controller.ts` 的 14 个显式 `/api/tree/*` 路由转发为 agent-service `/tree/*`）→ agent-service `@Controller('tree')`（`api/bdy.controller.ts`）→ `business/bdy/bdy-core.service.ts` → Go 子进程。
- **RPC 方法族**：`ping`；`tree.init/status/add/snapshot/list/switch/checkout`、分支/清单/合并 `tree.branches.pending|consume` `tree.sync|manifest|file|diff|increment` `tree.merge.plan|merge.apply`；事务式恢复 `tree.restore.prepare/commit/recover/abort`；`timeline.status`；`netdisk.status/auth.begin/auth.poll/auth.import/sync.flush/audit`、项目同步 `netdisk.projects|bind|pull|verify` 与文件操作 `netdisk.ls/search/mkdir/rm/cp/mv`。分发是 `cmd/bdy-core/main.go` 的单个 `switch req.Method`（`serve` 单 goroutine 逐帧串行）；树/快照/恢复分支取进程级 `c.lock()`，netdisk 传输走 `transferMu`，可与后台重试并发。
- **网盘即权威存储**：远端项目根有 `project.json`（稳定 `projectId`，本地 `.bdynd/config.json` 绑定，同名目录不串仓）；分支以 `timelines/b-<branchFile>.json` 全量索引 + `timelines/branches.json` tip 列表发布，ref 最后写；分支名编码成扁平文件名（`git%2Fmain`）。上传顺序为块 → 内容对象 → 索引 → ref，失败由进程内重试调度器（`BDY_SYNC_RETRY_MS`，默认 30s）补传；`netdisk.pull` 只补不覆盖，分叉的远端 tip 另存为 `pull/<branch>-<hash8>`。
- 模型工具 `bdy::ls|search|mkdir|rm|cp|mv` 走同一 RPC（`business/tools/builtin/bdy-netdisk.tools.ts`）。
- 工作副本即工作区 `primaryRoot`（其下 `.bdynd/` 为 bdynd 仓库：`HEAD` `config.json` `refs/` `objects/` `lfs/` `logs/` `index.json`，以及 `timeline/`（`index.sqlite` + refs/timelines/checkpoints/archives/pending））；配置 `.waw/bdy/config.json`（`BDY_CONFIG_HOME` 指定，Node 侧 `bdy-config.ts` 权威解析，可用 `BDY_APP_KEY`/`BDY_SECRET_KEY` 覆盖）。
- **stdout 专用于 RPC 帧**，Go 侧只能在 stderr 打 pino 形 JSON 日志（`service=bdy-core`），Node 侧按白名单过滤后才转存。
- **跨存储一致性靠 restore saga**：`<root>/.bdynd/agent-restore-saga.json` 维护 `prepared → conversation_committed → native_committed` 三阶段，跨越 `.bdynd` 文件与 conversation memory；重启后 `tree.restore.recover` 决定补完或回滚。恢复期间拒绝 snapshot/add/netdisk 写。
- 快照本地持久化后立即返回，网盘上传后台串行；同步审计落 `.bdynd/timeline/index.sqlite` 的 `sync_audit` 表。
- 构建：`pnpm build:bdy-core`（产物 `native/bdy-core/dist/bdy-core`，可用 `BDY_CORE_BIN` 覆盖）。Go 测试不在 `pnpm test` 内：两个模块分别 `go -C native/bdy-core test ./...` 与 `go -C native/waw-remote-agent test ./...`。
- **信任边界**：`--token` 会被传递但 Go 侧 `handle` 不校验，安全性依赖「只有本机 agent-service 能 spawn 该子进程」，不要把 bdy-core 暴露成网络服务。

## 请求与运行链路（新增功能落点）

- **HTTP 新增接口**：`web/src/services/api.ts`（或对应 service）→ gateway `src/api/*.controller.ts`（`JwtAuthGuard` 校验；多数目录接口用通用 forward）→ agent-service `src/api/*.controller.ts` → `business/*` service → Prisma。gateway 只做校验/转发，不写业务；新 DTO/事件先落 `@waw/shared-types`。
- **一次对话 run**：浏览器连 `ws(s)://<host>/agent?token=<access jwt>`（gateway 同源反代）→ agent-service `api/agent.gateway.ts` 校验 token 绑定 userId → `run` 到达生成 `requestId`，先回 `tool_call{tool:'session'}` 绑定前端 → `agents/agent-runner.ts` 循环「LLM 流式 → tool_call → `tool-executor`/HITL → 回喂」→ 事件经 `AgentStreamEvent` 推回。
- **控制消息**：`interrupt` 按 requestId 取消 AbortController；`hitl_response` 解锁 `pendingHitl`；`sync` 重连补发 `memory_sync` + activeRun；`resume` 从 checkpoint 续跑。**disconnect 不杀 run**：只卸下推送 socket，run 后台继续，重连靠 `sync` 对齐运行态与半截消息。
- **持久化**：agent-service Prisma 有 `WawSession` / `WawSessionMemory` / `WawSessionRun` / `WawLlm*` / `WawWorkspace*` / `WawWorkflow*` / `WawPlugin*` 等；auth-service 只有 `User`。运行中半截助手按 400ms 防抖落盘。
- **本地数据目录**（均 gitignore）：`data/`（uploads、plugins、runs、ocr、image-b64-cache）、`.waw/`（嵌入式 PG、plans、bdy 配置、runtime.json）、工作区内的 `.bdynd/`。

## 数据与协议要点

- **契约**：一切跨服务/跨端类型出自 `@waw/shared-types`。`AgentStreamEvent`（token/thinking/tool_call/tool_result/plan_updated/…）+ `AgentControlMessage`（run/interrupt/hitl_response/sync/resume）走同一条 WS。**改协议先改 shared-types，再动两端。**
- **WS 鉴权**：连接 URL 携 `?token=<access jwt>`；run 到达后服务端生成 requestId，先回推 `tool_call{tool:'session'}` 让前端绑定，中断按 requestId 取消对应 AbortController。
- **Run 隔离**：工作流 Run 独立目录 + Abort 管道 + cgroup/systemd-run 瞬时 slice 限 CPU/内存。
- **Redis key**：`waw:mem:{userId}:{sessionId}`（TTL 7d）；`REDIS_ENABLED` 默认 0，本地可不用。
- 完整数据流（登录/刷新、流式运行、memory 三级、附件上传、上下文压缩）见 `docs/architecture.md`。

## 构建 / 测试 / Lint / 运行命令

```bash
pnpm install                       # 安装（原生依赖已在 pnpm-workspace.yaml 的 allowBuilds 白名单；新增未列入的原生依赖才需 pnpm approve-builds）
pnpm setup                         # 生成 .env（若不存在）+ 准备嵌入式 PG + prisma db push
pnpm start:local                   # 拉起 PG + 三后端 + web + 单入口反代 → http://127.0.0.1:8787/（无需 Docker）
pnpm stop:local  /  pnpm status:local
pnpm db:init / pnpm db:serve       # 仅数据库：一次性初始化 / 常驻（systemd 用）
pnpm dev                           # 高级热重载：gateway:3000 agent:3001 auth:3002 web:5173（需外部 PG）
pnpm dev:backend / pnpm restart:backend
pnpm build                         # 构建全部 workspace（agent/auth build 内含 prisma generate）
pnpm build:backend                 # 构建 shared-types + plan-core + auth/agent/gateway（不含 llm-compat；干净检出先 pnpm build 或单独构建它）
pnpm test                          # 全部测试（= pnpm -r test；不含 Go 与 desktop/）
pnpm --filter <pkg> test           # 单个 workspace 测试
pnpm --filter <pkg> test -- <file> # 单个测试文件（如 pnpm --filter @waw/agent-service test -- workflow-runner.test.ts）
pnpm --filter @waw/web test -- test/chat-page.test.tsx   # web（jsdom）
pnpm --filter @waw/tui test -- test/reducer.test.ts      # tui（node 环境）
pnpm --filter @waw/agent-service build                    # 只重建后端产物（部署/需要 dist 时）
pnpm --filter @waw/shared-types build && pnpm --filter @waw/llm-compat build && pnpm --filter @waw/plan-core build  # 改共享包后
pnpm lint / pnpm typecheck / pnpm format:check
pnpm lint:eslint / pnpm lint:boundaries  # 分别只跑 ESLint / 模块边界检查
pnpm version:show / version:next   # 按上一 tag 以来的 Conventional Commits 计算版本（详见 docs/versioning.md）
pnpm version:bump / version:tag    # 写全部 manifest / 打 vX.Y.Z tag；pnpm release = bump + tag
pnpm deploy:domain                 # 本机生产部署（systemd user，见下；非用户明确要求不得执行）
pnpm build:remote-agent            # 原生 Go 远端 agent（native/waw-remote-agent/build.sh）
pnpm build:bdy-core                # 原生 Go 工程树内核（native/bdy-core/build.sh → native/bdy-core/dist/bdy-core）
pnpm build:waw-tools               # 原生 Rust 工具运行时（native/waw-tools/build.sh → native/waw-tools/dist）
pnpm build:remote-agent:win / pnpm build:bdy-core:win   # Windows 侧构建（.ps1）
pnpm build:waw-tools:win           # Windows 侧构建 waw-tools
go -C native/bdy-core test ./...   # Go 侧测试：工程树内核（不在 pnpm test 范围内）
go -C native/waw-remote-agent test ./...  # Go 侧测试：远端 agent
pnpm test:waw-tools                # Rust sidecar 测试：native/waw-tools（不在 pnpm test 范围内）
scripts/check-rust.sh              # Rust 后端工作区门禁：fmt + clippy -D warnings + test（rust/，CARGO_BUILD_JOBS=1）
cargo test --workspace             # 在 rust/ 下单独跑（同 README；勿并行多 job 防 OOM）
pnpm smoke:slash | smoke:stream | smoke:compress | smoke:format | smoke:remote-agent   # 端到端 smoke 脚本
pnpm --filter @waw/tui start      # 独立 CLI agent（需交互式终端；先 build；无后端依赖）
pnpm --filter @waw/tui dev        # TUI 热重载（tsx 直跑 src/cli.tsx）
pnpm --filter @waw/tui host       # TUI 内核宿主 http://127.0.0.1:5191（agent-desktop 后端）
pnpm --filter @waw/tui host:stdio # 同一内核的 stdio 宿主（VS Code 嵌入 / 子进程使用）
pnpm --filter @waw/tui test:pty   # PTY 集成测试（先 build；依赖 node-pty 原生构建）
# 桌面壳（非 workspace，详见 desktop/CLAUDE.md）
pnpm --dir desktop/agent-desktop install --ignore-workspace   # 必须带 --ignore-workspace
pnpm --dir desktop/agent-desktop dev              # 浏览器 UI http://127.0.0.1:5190/
pnpm --dir desktop/agent-desktop tauri:dev        # 原生窗口（app 自管 TUI 宿主 :5191）
pnpm --dir desktop/agent-desktop build            # 前端产物（tsc --noEmit + vite build）
pnpm --dir desktop/agent-desktop tauri:build      # 正式安装包（deb/rpm/NSIS/MSI，内置 TUI 宿主 + Node）
pnpm --dir desktop/agent-desktop tauri:build:bin  # 仅本机二进制（--no-bundle）
pnpm build:bdy-core                               # 桌面项目时间线的原生内核；tauri:build 缺它直接报错
bash desktop/agent-desktop/scripts/install-local.sh          # Linux 开发安装（~/.local/bin/WAW）
pwsh -NoProfile -ExecutionPolicy Bypass -File desktop/agent-desktop/scripts/install-desktop-win.ps1  # Windows 安装
```

Node 版本：根 `engines` 声明 `>=20`，但 `tui` 自己要求 `>=22.13.0`（Ink 7 + React 19）；改动 TUI 或其宿主时用 Node 22。

无 CI：发版 = 打 tag + 本机构建安装包 + `gh release` 上传（版本规则见 `docs/versioning.md`）。在对应平台用 `pnpm tauri:build` 产出安装包（Linux: deb/rpm；Windows: NSIS/MSI；内置 TUI 宿主与 Node 运行时）；开发路径用 `scripts/install-local.sh` / `install-desktop-win.ps1`。

Workspace 包名：`@waw/gateway` `@waw/agent-service` `@waw/auth-service` `@waw/web` `@waw/tui` `@waw/shared-types` `@waw/llm-compat` `@waw/plan-core` `@waw/dev-runtime` `@waw/logger`（waw = webui-agent-workspace）；`services/workspace-service` 只是预留骨架（仅 README，无 package.json），不是 workspace 包。

测试默认放各包 `test/`（vitest，node 环境为主；web 用 jsdom + Testing Library）。agent-service / tui / web 的 vitest 配置同时收集 `test/` 与被测模块同目录的 `src/**/*.test.ts`。agent-service 测试可直接 `import` 业务模块；跑工作流 runner 单测用 `WORKFLOW_INLINE=1`。tui 默认轨排除 `test/pty/**`（真 PTY 归 `test:pty`，需先 build 并依赖 node-pty 原生模块）；`test/setup.ts` 把 `TUI_CONFIG_DIR` 指向临时目录，避免写用户 `~/.waw/tui`。

**两条验证纪律**（与 `AGENTS.md` 一致，冲突时以更严格者为准）：

- **前端/交互/布局改动必须在 8787 测试环境用浏览器真实验证**，确认几何位置（视口内、不遮挡、不溢出），不能只凭构建通过或代码审查下结论。
- **`pnpm format:check` 仍会失败，但量级已降下来**：`desktop/vscode` 移除后不再有 1.3 万上游文件与解析失败，目前只剩约 60 个既有未格式化文件（CSS/HTML/设计板/脚本等），exit 1。**不要**用 `pnpm format` / `prettier --write .` 全量重排，只格式化自己改动的文件。另：Windows 检出（`core.autocrlf=true`）会让它把每个文本文件都报成未格式化（EOL 与 `endOfLine: lf` 不符），本机看真实差异用 `npx prettier --check --end-of-line auto .`。

## 端口与部署约定（必须遵守）

完整说明见 [`docs/deploy-local.md`](docs/deploy-local.md) 与 `AGENTS.md`。

| 模式             | 浏览器入口                 | 启动                                                                                                                                   |
| ---------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| **本机生产**     | **http://127.0.0.1:3000/** | `pnpm deploy:domain`（systemd user）                                                                                                   |
| 跨平台开发       | http://127.0.0.1:8787/     | `pnpm start:local`（dev-runtime）                                                                                                      |
| 高级热重载       | http://127.0.0.1:5173/     | `pnpm dev`                                                                                                                             |
| **Windows 单机** | http://127.0.0.1:8080/     | `scripts/win/waw-service.ps1`（计划任务 `WAW-Agent-Stack` 登录自启，无窗口 `run-hidden.vbs`；dist 进程崩溃自动重启，日志 `logs/win/`） |

`pnpm start:local` 内部端口：entry `8787`；gateway / agent / auth / web 默认 `18000 / 18001 / 18002 / 18173`，被占用时自动顺延，实际值见 `.waw/runtime.json`。它用 `nest start --watch` + Vite 常驻，源码改动会自动重编译；只改共享包（`shared-types` / `plan-core` / `llm-compat`）时先构建对应包（`start:local` 启动时已各构建一次）。浏览器一律走 8787（前端相对路径 `/api`、`/agent`）。

- **监听地址与信任边界**：三个后端 `src/main.ts` 与 dev-runtime 反代都 `listen(..., '0.0.0.0')`；表中的 `127.0.0.1` 只是入口 URL，不代表只绑回环。部署到有公网地址的机器前必须用防火墙/反向代理限制访问，不要把 gateway/agent-service 直接暴露公网（OAuth2 仍是 stub，仅有本地账号 + JWT）。TUI host 默认 `127.0.0.1:5191`（`WAW_TUI_HOST_BIND` 可改），多数路由不带 token，安全性依赖 loopback + Origin 白名单，不要暴露到非受信网络。
- **禁止自动部署**：除非用户本轮明确说「部署 / 发布 / deploy」，不得启动 `deploy-local-domain*` 或等价流程；明确要求时用后台包装 `bash scripts/deploy-local-domain-bg.sh`（部署会重启后端 service、打断当前对话）。
- **生产入口是 gateway :3000 单端口**（SPA + `/api` + 同源 `/agent` WS），不经过 nginx/TLS/域名反代。前端生产 env：`VITE_API_URL=/api`、WS 由页面 host 推导（相对路径），不要写 `https://` 或独立端口。
- systemd user 单元：`waw-postgres`（`WAW_FORCE_EMBEDDED_PG=1`）、`waw-auth-service`、`waw-agent-service`、`waw-gateway`（`WEB_DIST=<repo>/web/dist`）。状态：`systemctl --user status waw.target`；服务日志走 journal：`journalctl --user -u waw-gateway -u waw-agent-service -u waw-auth-service -n 50 --no-pager`（旧文档里的 `/tmp/waw-logs/*.log` 已废弃，不要再按它排查）。
- `infra/systemd/*.service` 模板里的绝对路径由 `scripts/deploy-local-domain.sh` 部署时校正：从 `EnvironmentFile=-<repo>/.env` 推导模板仓库根并替换为当前 `$ROOT`，同时校正 node/PATH 与 `waw-postgres` 的 ExecStart；随后 `daemon-reload` 并分别重启各 unit。仓库搬家后重跑部署即可，无需手改 unit。
- 部署日志：`/tmp/waw-deploy/deploy-run.log`；PID：`/tmp/waw-deploy/deploy.pid`。
- 健康检查：`curl http://127.0.0.1:300{0,1,2}/health` + `curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/`。
- 部署会重启 agent-service 致 WebSocket 断开，完成后刷新页面即可。部署前先确认是否有新改动需要重新部署（对比上次部署时间）。
- 容器正式环境（可选）：`docker compose --env-file infra/docker.env -f infra/docker-compose.prod.yml up -d --build`（nginx 入口，见 `infra/nginx/docker-web.conf`）；与 systemd 本机路径二选一。

## Q74 计划先行约定（必须遵守）

所有计划编写与代码更改走：**计划 → 确认 → 执行 → 验证**。

- 实现功能前先呈现计划（目标、改动范围、涉及文件、影响面、回滚）获确认；小改动可豁免计划文档但仍先说明要做什么。
- **大改动前必须** `codemap blast-radius --ref main .`（或 `codemap --diff --ref main` / `--importers <file> --depth 2`）评估影响面，写入计划；本机未安装 codemap 时用 `git diff --stat` + `rg` 查调用点替代。
- 偏离计划时停下来同步，不擅自扩大范围。
- 架构决策变更同步更新 `docs/project-principles.md` 并注明原因。
- **产品 Plan 模式**（会话 TODO）见 `docs/plans/plan-mode.md`，与工程 `docs/plans/*.md` 计划文档区分；产品 Plan 落盘在 workspace `.waw/plans/`（模型只见 `currentTodo`），工程计划在 `docs/plans/` / `docs/superpowers/plans/`。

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

- `shell_exec` 默认 cwd 已是仓库根目录。**禁止**写绝对路径 `cd` 或 `cd … && …`（也不要在脚本里写死检出路径）。
- 进子目录：用**相对路径**（如 `services/agent-service`），或 `shell_exec.cwd` 参数（须在可写根内），不要用绝对 `cd`。
- **写文件 / 命令内容一律给原始文本**：真实换行、真实引号，直接写原样内容。**不要**自写转义序列（如 `\n`、`"`、`\\`）——工具协议 JSON 会自动处理引号转义。若发现内容出现字面量 `\n` 或 `"`，说明写错了，应改为原始字符。

## 编码规则与本机约定

- 本仓库硬性工程规则以本文件为准（用户全局 `~/.claude/CLAUDE.md` 只放语言与环境约定，不含工程规则）：分层职责见「分层职责（Q9）」，文件 ≤800 行 / 硬上限 1000 与命名分类见「文件命名与目录分类」，统一日志 `@waw/logger` 与错误处理见「技术决策摘要」；运行时/端口/排查规则见 `AGENTS.md`（冲突时以更严格者为准）。
- **模块边界门禁**：`pnpm lint` 内含 `node scripts/check-boundaries.mjs`（zone 表与契约归属见 `docs/architecture.md` §2.1）。跨区 import 会直接失败；`scripts/boundaries-baseline.json` 只减不增，新增一条视为该改动失败，必须改设计而不是加基线。
- **双环境**：Linux + systemd user 部署（本机为 Arch，登录 shell zsh；不要假定发行版或 fish/bash）；另有 Windows 11 + pwsh 单机路径（`scripts/win/`，无第三方依赖，MJS + PS1），Windows 上勿当 Linux 用 systemd。终端命令按当前 shell 调整；项目内 shell 脚本以 bash 为准，Windows 用对应 `.ps1`/`.mjs`。
- **ESLint 硬规则**：禁止裸 `console`（用 `@waw/logger` / 前端 `web/src/shared/logger.ts`；仅 `main.ts`、`config/`、CLI、smoke 脚本例外）、禁止 `any`、禁止绝对路径与 `@/` `~/` 别名 import（一律相对路径或 `@waw/*` 包名）。`desktop/` 下两个子项目各自纳入（规则覆盖 `agent-desktop`、`backend` 与其 `scripts/*.mjs`）。
- 排查 Bug 走 `AGENTS.md`「问题排查铁律」：先定性再定位、codemap 追依赖、沿链路逐层核实、证据支撑结论、修复后复现验证；上下文/运行态问题必须同时查服务端与前端两侧。

## codemap 使用约定

- 结构/依赖/影响面查询优先走 codemap（项目根执行 `codemap .`），而非全目录扫描。
- 结构图：`codemap --exclude node_modules,dist,.git,coverage,.turbo,.codemap .`
- 依赖流：`codemap --deps --exclude node_modules,dist,.git,coverage,.turbo .`
- 影响面（某文件被谁依赖）：`codemap --importers <file> --depth 2`
- 大改前看改动影响（Q74）：`codemap --diff --ref main`
- 跨会话/跨 agent 交接：用 MCP codemap 的 `get_handoff` 工具（CLI 无 handoff 子命令）
- 基线结构快照：`.codemap/structure-baseline.txt`（骨架阶段生成）

## M1 决策优先级链（任何决策都按此排序）

**安全 > 生产可用性门槛（生态稳定 Q73 > 可调试与日志 Q72 > 构建轻量 Q71）> 性能 = 体验 > 开发便利**。门槛项不满足直接淘汰，不参与权衡。

## 母本规范

决策依据是《通用项目原则规范》（条款 Q1–Q89 + M1–M3，条目以母本 `00-index.md` 为准）。母本随 nova-assistant 插件安装，路径带版本号、升级会变：

```
~/.claude/plugins/cache/general-project-template/nova-assistant/<版本>/skills/nova-assistant/reference/
```

定位时不要写死版本：`find ~/.claude/plugins -path '*nova-assistant*/reference/00-index.md'`。遇到新决策点：先 Grep 母本定位条目（`Grep "Q55" path=<reference 目录>`），按条目类型（固定默认 / 必须询问 / 用户输入 / 门槛）处理；母本未覆盖按 M3 泛化原则网络研究后补全。

## 模块与方法隔离（必须遵守）

适用于此后**所有改动与重构**：先定边界，再写代码。边界不是文档约定——`pnpm lint` 会执行（ESLint 按目录规则 + `scripts/check-boundaries.mjs`），`scripts/boundaries-baseline.json` 必须保持为空。

**一、模块隔离（谁可以依赖谁）**

1. 依赖方向单向：`packages/*` ← app（services / web / tui / desktop）。`packages/shared-types` 是叶子，不 import 任何 `@waw/*`；业务服务之间不互相 import 源码；web / tui / desktop 之间不互相 import 源码。
2. 分层只向下：`api → business → shared/config`。`business` 不 import `api`、`agents`；`shared` / `config` 不 import `business`；`workflow/graph` 只依赖 shared-types 与同域纯函数（禁 `node:fs`、`@nestjs/*`、`prisma`）。
3. 跨模块只走公开入口：目录对外用 `index.ts`（或区块的 `public.ts`），禁止绕过入口 import 深层文件；新接缝用 `ports.ts` / `contracts.ts`——依赖接口而非实现，真实实现在组合根绑定。
4. 一个业务域一个目录，域内按职责拆。禁止 god-domain（一个目录背多个域）与 god-file（>800 行，或同时处理 I/O、协议、UI）；拆分按职责，不按行数切。
5. 契约唯一来源：跨服务/跨端类型一律 `@waw/shared-types`，同一类型不在两端各写一份。确因构建链必须留副本时，必须有字节/结构一致性测试，并把原因写进 `docs/architecture.md` §2.1。
6. 新增依赖方向 = 改设计，不是改基线：先改 `docs/architecture.md` §2.1 与脚本规则，再提交；给基线新增条目视为该改动失败。
7. 前端另守：`stores` / `lib` / `hooks` 不依赖 `components/*`（共享类型下沉 `lib/`）；组件只经统一 public 入口取其他区块的组件；通用 UI 不 import 业务组件。

**二、方法隔离（函数/类做什么）**

1. 一个函数一件事，名字说清输入→输出；不把「取数 + 转换 + 渲染 + 落盘」塞进一个函数。副作用（I/O、网络、时钟、随机、全局状态）集中在边界（service / tool / controller），纯逻辑放 `lib/` 或同域纯函数模块，便于单测。
2. 跨模块调用经参数/端口注入依赖，不在函数内部直接 `new` 别的业务实现或 import 其单例；单例只允许已登记的接缝（如事件总线 setter）。
3. 参数超过 3 个或需要布尔开关时改传对象/上下文；不要用一个布尔参数切换两套行为，拆成两个函数。
4. 一个方法只操作自己拥有的状态：不改别的 store / service 的内部字段，只调其公开方法；React 侧同理，不跨 store 直接改 state。
5. 提炼而不是复制：同一逻辑出现第二次就抽到所属域；确因构建链不能共享时，加一致性测试（参照 `web/test/shared-frontend-utils.test.ts`）。
6. 拆分/搬迁只做移动：导出名、路由、事件名、action 形状、selector 与 CSS 顺序逐字保持；行为变化另起提交。

**执行**：提交前 `pnpm lint`（含边界）必过；跨目录改动先跑 `node scripts/check-boundaries.mjs --report`。大重构按阶段提交、每阶段独立验证（参照 `docs/plans/architecture-cleanup.md`）。

## 分层职责（Q9）

| 层                                | 做                                | 不做                       |
| --------------------------------- | --------------------------------- | -------------------------- |
| api（controller）                 | 入参校验、调用 business、返回响应 | 不写业务逻辑、不直接操作库 |
| business（service）               | 业务逻辑、事务                    | 不处理 HTTP 格式           |
| shared（logger/middleware/guard） | 横切关注点                        | 不含业务逻辑               |
| config                            | 从环境/Nacos 读取配置             | —                          |

## 文件命名与目录分类（必须遵守）

目标：**只读路径就能判断「这是什么、属于哪一层/哪块界面、改动会不会外溢」**。项目的可塑造性来自「新增东西总有明确归属」，可读性来自「同类东西总在同一处」。新建文件前先回答：它属于哪个业务域或哪块界面？答不上来就先补分类，不要新建 `misc/`、`utils.ts`、`helpers.ts`、`common.ts` 这类无主文件/目录。

**通用**

- 文件名一律 kebab-case（`session-run.service.ts`、`use-stick-to-bottom.ts`）；React 组件用 PascalCase 且与文件同名（`ToolRow.tsx`、`SettingsPage.tsx`）。
- 一个文件一个职责；单文件 ≤800 行（硬上限 1000），超了按职责拆，不要按行数硬切。
- 测试与被测模块同名 `*.test.ts`，放同目录或该包的 `test/`（以各包 vitest 配置为准）。
- 目录名表达「哪一层 / 哪块界面」，不表达技术栈，也不要用 `new/`、`old/`、`tmp/`、`v2/`、`backup/` 这类临时语义目录进主干。

**后端（`services/*`、`packages/*`、`native/*`）**

- 先分层（api / business / shared / config，见上节 Q9），层内再**按业务域一个目录**：目录名就是域（`session/`、`plugin-hub/`、`llm-hub/`、`bdy/`）。
- 文件名 `<域>-<职责>.ts`，Nest 构件的层后缀固定：`*.controller.ts` / `*.gateway.ts` / `*.service.ts` / `*.guard.ts`；工具文件按粒度命名——单工具 `*.tool.ts`（如 `shell-exec.tool.ts`），成族多工具 `*.tools.ts`（如 `memory.tools.ts`）；纯领域工具不带后缀放进所属域目录，不要跨域堆放。
- 横切件（logger、redis、action-queue、jwt、ws-auth）进 `shared/`；跨服务/跨端契约一律 `@waw/shared-types`，业务域之间不互相 import 具体实现。
- Go 侧：RPC 内核类项目沿用 `native/<项目>/cmd/<入口>|internal`（如 bdy-core 的 `cmd/bdy-core` + `internal/{auth,baidu,bdynd,config}`），一个 RPC 方法族一个文件，与 `main.go` 的分发表一一对应；无 RPC 分发表的单二进制 worker/daemon（如 `waw-remote-agent`）保持根级 `package main` 平铺。
- Rust 后端工作区（`rust/crates/*`）：一个 crate 一个职责（见 `rust/README.md` 表），wire 契约/DB/auth/gateway/LLM/工具宿主/agent 核心/host/workflow/plugins 各自独立；Batch 1 约束是不可改 Node 行为/协议/schema、不做 DDL（等 Prisma DDL fixture 与零漂移门禁）。

**前端（`web/`、`tui/`、`desktop/agent-desktop/`）**

- **按界面区块分类，不按控件类型堆平**：`components/<区块>/`（`chat/`、`engineering-tree/`、`settings/`、`sidebar/`、`main/`）、页面进 `pages/`、状态进 `stores/`（`<域>.store.ts`）、接口进 `services/`、纯函数进 `lib/`、hook 用 `useXxx.ts`。
- 一个区块的组件、样式、子组件放同一目录；跨区块复用的才上移。插件/工具类代码只进 `plugins/`、`tools/`、`plugin/`，不混进界面组件目录。
- **CSS 按布局拆分**：一个界面区块一个文件（`styles/sidebar.css`、`styles/composer.css`、`overlays/settings-panel.css`）；入口 `styles.css` / `overlays.css` 只做 `@import` 排顺序，不写规则。拆分/搬迁**不得改选择器、类名、CSS 变量和文件先后顺序** —— 插件覆盖与主题依赖这些（约定见 `desktop/agent-desktop/src/styles.css` 头注释）。
- 样式入口的加载顺序也是规则的一部分：主壳 → 浮层 → 专注模式/外壳，新增样式表按归属插入对应位置，不要追加到末尾图省事。

**例外与搬迁**

- 框架/上游约定优先（`*.plugin.mjs` 由插件契约固定、Nest/Prisma 生成物）。
- 既有结构合理时不要为了整齐而搬迁；确实需要目录重构，按 Q74 先给计划（影响面、涉及的 import、回滚方式），确认后再动。

## 文档地图

- 运行/协议/数据流：`docs/architecture.md`
- 技术决策与理由（Q 编号）：`docs/project-principles.md`
- 版本与发版（SemVer / tag / `scripts/version.mjs` 同步范围）：`docs/versioning.md`
- 本机部署与排障：`docs/deploy-local.md`
- 工程计划（Q74）：`docs/plans/`（含专题 postmortem/reproduce）与 `docs/superpowers/plans|specs/`
- TUI：`docs/tui.md`（另有 `tui-hub-ui.md`、`tui-input-design.md`）
- Rust 后端重写：`rust/README.md` + `docx/SPEC.md` / `docx/PLAN.md` / `docx/TASKS.md`
- desktop 两个子项目的作用域规则：`desktop/CLAUDE.md`（根 `pnpm -r` 不覆盖）
- 排查铁律/测试环境/端口：`AGENTS.md`

## 待决项（Learning contribution，需用户填写）

- `.env` 中的 OAuth2 providers（GitHub/Google…）
- `.env` 中的 LLM 默认模型与温度（agent-service 现以 LLM Hub 管理，`.env` 默认值已非唯一来源）
- 必问项 #10/#11/#12 待时机
