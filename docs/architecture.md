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
   │ WebSocket 流式      │  │ OAuth2 + 本地账号│   │ 会话/项目/工具管理   │
   └─────────┬──────────┘  └────────┬─────────┘   └─────────────────────┘
             │                      │
             │   共享基础设施（infra/docker-compose）
             ▼                      ▼
   ┌──────────┐  ┌─────────┐  ┌─────────┐  ┌──────────┐  ┌──────────┐
   │PostgreSQL│  │  Redis  │  │  Nacos  │  │  MinIO   │  │ Unleash  │
   │  (主库)  │  │(缓存/会话)│ │(配置+发现)│ │(文件存储)│ │(特性开关)│
   └──────────┘  └─────────┘  └─────────┘  └──────────┘  └──────────┘
```

## 2. 微服务划分（最小闭环）

| 服务              | 职责                                                       | 对外暴露                     | 不负责         |
| ----------------- | ---------------------------------------------------------- | ---------------------------- | -------------- |
| gateway           | 路由、鉴权、WebSocket 接入、聚合                           | HTTP :3000 / WS :3000        | 业务逻辑       |
| agent-service     | agent 运行时（自研可中断 async generator）、流式输出、中断 | WS :3001/agent（经 gateway） | 用户管理、存储 |
| auth-service      | OAuth2 登录、本地账号、JWT 签发/刷新                       | 内部 HTTP（经 gateway）      | agent 执行     |
| workspace-service | 会话/项目/工具/记忆管理（骨架阶段预留）                    | —                            | —              |

> 预留原则：workspace-service 骨架阶段只留目录 + README，不实现，避免提前堆代码。

## 3. 关键数据流

### 3.1 agent 流式运行

浏览器 → gateway(WS 接入) → agent-service(WS /agent) → 自研 runner（LLM Provider，无 key 时走 stub）→ 流式 token 经 WS 回浏览器。

- 握手鉴权：连接 URL 携 `?token=<access jwt>`，agent-service 校验 access 类型后绑定 userId。
- **requestId 由服务端生成**：`run` 消息到达后 agent-service 生成 requestId，先回推一条 `tool_call{tool:'session', args:{sessionId,requestId}}` 让前端绑定，随后 token/done/error 事件均带该 requestId。
- 中断走同一 WS 连接的反向消息 `{type:'interrupt', requestId}`，agent-service 按 requestId 取消对应 AbortController（WebSocket 双向的价值所在）。
- 会话隔离：InMemorySessionStore 按 (userId, sessionId) 隔离，`sessionId:'new'` 创建新会话。

### 3.2 注册/登录与 JWT 会话

- **本地账号（已实现）**：浏览器 → gateway(`POST /api/auth/local/{register,login}`) → auth-service（bcrypt 校验密码，签发 access+refresh JWT）→ 浏览器持久化 → 后续请求带 access token，gateway 守卫校验后转发。
- **刷新（已实现）**：`POST /api/auth/refresh` 携带 refresh token；auth-service 校验、做 token 轮换（旧 hash 失效、写新 hash 到 `User.refreshTokenHash`）。
- **refresh token 哈希用 SHA-256（非 bcrypt）**：JWT 长 > 72 字节，bcrypt 会截断到前 72 字节，共享前缀的不同 token 会产生相同哈希——故高熵 token 用 SHA-256 + timingSafeEqual，bcrypt 仅用于低熵密码。
- **OAuth2（占位 stub）**：`POST /api/auth/oauth/:provider` 诚实地返回 `OAUTH_UNCONFIGURED`，待用户在 `.env` 填 provider 配置后实现回调流程。

## 4. 跨切关注点

- **日志（Q72）**：pino 结构化日志，request id 由 gateway 生成、向下游透传；错误响应带 request id。
- **配置（Q73→Nacos）**：服务启动从 Nacos 拉取配置，.env 仅放引导 Nacos 地址与密钥。
- **Feature Flags（Unleash）**：gateway 侧评估，agent-service 侧按 flag 切换行为。
- **可调试性**：开发环境 docker-compose 一键复现生产同款日志格式。

## 5. 后续细化（待功能填充时）

- 会话持久化：当前 InMemorySessionStore 重启即失，后续落 workspace-service + PostgreSQL。
- 多步编排/HITL：引入 LangGraph.js（shared-types 已预留 `human_in_the_loop` 事件），替代单步 runner。
- 数据库 ER 图（auth-service 用户表已含 `refreshTokenHash`、workspace-service 会话/项目表）。
- agent 工具调用协议（`tool_call`/`tool_result` 事件已定义，执行端待实现）。
- 分布式追踪接入（Nacos 服务发现后考虑 OpenTelemetry）。
