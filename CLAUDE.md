# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目一句话

WebUI AI Agent 工作区：多用户/团队在浏览器创建、配置、运行 AI agent 并实时查看输出。已填充核心闭环（本地账号 + JWT 会话、网关鉴权转发、agent-service WS 流式运行/中断、前端登录页 + 聊天 UI）；多步编排/HITL/会话持久化为扩展项。

## 技术决策摘要

完整决策与理由见 `docs/project-principles.md`（每项含来源 Q 编号/用户设定/调研证据）。

| 层            | 选型                                                                             |
| ------------- | -------------------------------------------------------------------------------- |
| 后端          | Node.js + NestJS + TypeScript（微服务）                                          |
| agent 运行时  | 自研可中断 async generator（流式 + 中断）；LangGraph.js 为多步/HITL 升级路径     |
| 实时          | WebSocket（双向：流式输出 + 中断/工具确认）                                      |
| 前端          | React + Vite（CSR，功能密集 dashboard）+ Zustand + React Query                   |
| ORM           | Prisma                                                                           |
| 配置+服务发现 | Nacos                                                                            |
| 认证          | OAuth2 + 本地账号兜底，JWT 会话                                                  |
| 文件存储      | MinIO                                                                            |
| Feature Flags | Unleash                                                                          |
| 日志          | pino 结构化 + request id 贯穿（Q72 门槛，骨架即就位）                            |
| 构建          | Vite + tsc/swc + pnpm（Q71 门槛，最少依赖）                                      |
| 工程          | pnpm workspace / ESLint+Prettier 严格 / Vitest / Conventional Commits / Git Flow |

**偏离规范默认**：后端架构（微服务，默认模块化单体）、配置管理（Nacos，默认 .env）、仓库组织（Monorepo，默认 Polyrepo）、前端渲染（CSR，默认 SSR）。均为用户明确指定或落在 Q7 适用场景，详见 project-principles.md「偏离默认项汇总」。

## 构建 / 测试 / Lint 命令

```bash
pnpm install                       # 安装
pnpm dev                           # 并行启动全部（需先 docker compose 基础设施）
pnpm build                         # 构建全部 workspace
pnpm test                          # 全部测试（Vitest）
pnpm --filter <pkg> test           # 单个 workspace 测试
pnpm --filter <pkg> test -- <file> # 单个测试文件
pnpm lint                          # ESLint 全量
pnpm typecheck                     # TS 类型检查
pnpm format:check                  # Prettier 检查
docker compose -f infra/docker-compose.yml up -d   # 基础设施
```

Workspace 包名：`@waw/gateway` `@waw/agent-service` `@waw/auth-service` `@waw/workspace-service` `@waw/web` `@waw/shared-types`（waw = webui-agent-workspace）。

## 工具调用规范（必须遵守）

Agent 执行任务时，工具调用必须走**真正的 function-call / tool-call**，否则工具无法执行：

- **不要把工具调用输入到正文里**。需要调用工具时，必须发出结构化的 tool-call（function-call）。**禁止**在正文/思考中以 `<invoke>`、`<tool_call>`、XML 标签、伪代码或文字描述等方式"假装"调用——这些不会真正执行，等同未调用。
- 内置工具已在 `tools[]` 中直接可用，可直接 function-call，无需 search/load。
- 扩展工具 / MCP 插件：先 `search_tools` 查简要信息，再 `load_tools` 加载详情后才能真正调用。
- 需要读文件 / 跑命令时，立即 function-call `read_file` / `shell_exec` 等，不要只写"让我去看看…"而不发出调用。
- 工具结果显示后，用自然语言简要总结；**不要**在正文粘贴原始 JSON / shell 输出。
- 若上一条 side-effect 工具（如 shell_exec 黑名单命中、部署重启服务等）需要确认或被拒绝，应停下来同步，不擅自扩大范围。

## 工具执行纪律（必须遵守）

以下为 Agent 执行 `shell_exec` / 文件读写时的行为约束，违反会导致冗余操作或内容损坏：

- **shell_exec 默认 cwd 已是仓库根目录**（`/home/xthintain/projects/webui-agent-workspace`），进程已在该目录启动。**禁止**再写 `cd /home/xthintain/projects/webui-agent-workspace` 或 `cd /home/xthintain/projects/webui-agent-workspace && …`。
- 进子目录：用**相对路径**（如 `services/agent-service`），或用 `shell_exec.cwd` 参数（须在可写根内），不要用绝对 `cd`。
- **写文件 / 命令内容一律给原始文本**：真实换行、真实引号，直接写原样内容。**不要**自写转义序列（如 `\n`、`"`、`\\`）协议 JSON 会自动处理引号转义，不需要模型手工转义。
- `write_file` 内容里要换行就用真实换行；引号就用真实引号。若发现内容出现字面量 `\n` 或 `"`，说明写错了，应改为原始字符。

## 部署约定（必须遵守）

完整说明见 [`docs/deploy-local.md`](docs/deploy-local.md)。

### 入口与端口

| 模式                    | 浏览器入口                 | 启动                 |
| ----------------------- | -------------------------- | -------------------- |
| **本机生产（systemd）** | **http://127.0.0.1:3000/** | `pnpm deploy:domain` |
| 跨平台开发              | http://127.0.0.1:8787/     | `pnpm start:local`   |
| 高级热重载              | http://127.0.0.1:5173/     | `pnpm dev`           |

本机生产由 **gateway :3000** 直接提供：静态 SPA（`WEB_DIST=web/dist`）+ `/api` + 同源 `/agent` WebSocket 反代到 agent-service :3001。auth-service 在 :3002，仅经 gateway 访问。

### 命令与日志

- **禁止自动部署**：除非用户在本轮明确说「部署 / 发布 / deploy」，否则不得启动 `deploy-local-domain` / `deploy-local-domain-bg` 或等价流程。
- 用户明确要求部署时：用后台包装启动（输出重定向到日志文件），因为部署会重启后端 service、打断当前对话。
- 推荐：`bash scripts/deploy-local-domain-bg.sh` —— 写约定 log/pid，优先 `systemd-run --user`（对话结束也不杀构建）。
- 直接前台：`bash scripts/deploy-local-domain.sh`（构建完再切流重启，缩短不可用窗口）。
- 部署日志：`/tmp/waw-deploy/deploy-run.log`；PID：`/tmp/waw-deploy/deploy.pid`。
- 服务运行日志：`/tmp/waw-logs/{gateway,agent,auth}.log`（unit 含 `ExecStartPre=/bin/mkdir -p /tmp/waw-logs`）。
- systemd：`systemctl --user status waw.target`；单元在 `infra/systemd/`。

### 部署行为

- 构建后端 + `web` 生产包 → 安装/更新 user systemd units → 重启 `waw-postgres`、`waw-auth-service`、`waw-agent-service`、`waw-gateway`。
- 健康检查：`3000/3001/3002` 的 `/health` + `3000/` 返回 HTML。
- 部署会重启 agent-service 导致 WebSocket 断开（前端暂时看不到对话），属正常现象；完成后刷新页面即可。
- 部署前先确认是否有新的代码改动需要重新部署（对比上次部署时间）。

## Q74 计划先行约定（必须遵守）

所有计划编写与代码更改走：**计划 → 确认 → 执行 → 验证**。

- 实现功能前先呈现计划（目标、改动范围、涉及文件、影响面、回滚）获确认；小改动可豁免计划文档但仍先说明要做什么。
- **大改动前必须** `codemap blast-radius --ref main .` 评估影响面，写入计划。
- 偏离计划时停下来同步，不擅自扩大范围。
- 架构决策变更同步更新 `docs/project-principles.md` 并注明原因。
- **产品 Plan 模式**（会话 TODO）见 `docs/plans/plan-mode.md`，与工程 `docs/plans/*.md` 计划文档区分。

## codemap 使用约定

- 结构/依赖/影响面查询优先走 codemap（CLI 或 MCP 工具），而非全目录扫描。
- 结构图：`codemap --exclude node_modules,dist,.git,coverage,.turbo,.codemap .`
- 依赖流：`codemap --deps --exclude node_modules,dist,.git,coverage,.turbo .`
- 影响面（某文件被谁依赖）：`codemap --importers <file> --depth 2`
- 大改前看改动影响（Q74）：`codemap --diff --ref main`
- 跨会话/跨 agent 交接：用 MCP codemap 的 `get_handoff` 工具（CLI 无 handoff 子命令）
- 基线结构快照：`.codemap/structure-baseline.txt`（骨架阶段生成，81 文件）

## M1 决策优先级链（任何决策都按此排序）

**安全 > 生产可用性门槛（生态稳定 Q73 > 可调试与日志 Q72 > 构建轻量 Q71）> 性能 = 体验 > 开发便利**。门槛项不满足直接淘汰，不参与权衡。

## 母本规范

决策依据是《通用项目原则规范》（Q1–Q74 + M1–M3）。遇到新决策点：先 Grep 母本定位条目（`Grep "Q55" path=...`，母本在 `~/.claude/plugins/.../project-scaffold/skills/project-scaffold/reference/`），按条目类型处理；母本未覆盖按 M3 泛化原则网络研究后补全。

## 分层职责（Q9）

| 层                                | 做                                | 不做                       |
| --------------------------------- | --------------------------------- | -------------------------- |
| api（controller）                 | 入参校验、调用 business、返回响应 | 不写业务逻辑、不直接操作库 |
| business（service）               | 业务逻辑、事务                    | 不处理 HTTP 格式           |
| shared（logger/middleware/guard） | 横切关注点                        | 不含业务逻辑               |
| config                            | 从环境/Nacos 读取配置             | —                          |

## 待决项（Learning contribution，需用户填写）

- `.env` 中的 OAuth2 providers（GitHub/Google…）
- `.env` 中的 LLM 默认模型与温度
- 必问项 #10/#11/#12 待时机
