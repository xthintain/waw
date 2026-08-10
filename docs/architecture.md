# 系统架构

> 本文件是骨架阶段的架构骨架文档。随着功能填充逐步细化。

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
   │ agent-service      │  │ auth-service     │   │ workspace-service   │
   │ NestJS + LangGraph │  │ NestJS + Prisma  │   │ (预留，骨架留空)     │
   │ WebSocket 流式     │  │ OAuth2 + 本地账号│   │ 会话/项目/工具管理   │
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

| 服务              | 职责                                          | 对外暴露                     | 不负责         |
| ----------------- | --------------------------------------------- | ---------------------------- | -------------- |
| gateway           | 路由、鉴权、WebSocket 接入、聚合              | HTTP :3000 / WS :3000        | 业务逻辑       |
| agent-service     | agent 运行时（LangGraph）、流式输出、工具调用 | 内部 gRPC/HTTP（经 gateway） | 用户管理、存储 |
| auth-service      | OAuth2 登录、本地账号、JWT 签发/刷新          | 内部 HTTP（经 gateway）      | agent 执行     |
| workspace-service | 会话/项目/工具/记忆管理（骨架阶段预留）       | —                            | —              |

> 预留原则：workspace-service 骨架阶段只留目录 + README，不实现，避免提前堆代码。

## 3. 关键数据流

### 3.1 agent 流式运行

浏览器 → gateway(WS) → agent-service(WS) → LangGraph 运行 → 流式 token 经 WS 回浏览器。

- 每个请求带 request id，贯穿 gateway → agent-service → 日志。
- 中断/工具确认走同一 WS 连接的反向消息（WebSocket 双向的价值所在）。

### 3.2 OAuth2 登录

浏览器 → gateway → auth-service → OAuth2 provider(GitHub/Google，待用户配置) → 回调 → auth-service 签发 JWT(access+refresh) → 浏览器存储 → 后续请求带 access token。

## 4. 跨切关注点

- **日志（Q72）**：pino 结构化日志，request id 由 gateway 生成、向下游透传；错误响应带 request id。
- **配置（Q73→Nacos）**：服务启动从 Nacos 拉取配置，.env 仅放引导 Nacos 地址与密钥。
- **Feature Flags（Unleash）**：gateway 侧评估，agent-service 侧按 flag 切换行为。
- **可调试性**：开发环境 docker-compose 一键复现生产同款日志格式。

## 5. 后续细化（待功能填充时）

- 数据库 ER 图（auth-service 用户表、workspace-service 会话/项目表）
- agent 工具调用协议
- 分布式追踪接入（Nacos 服务发现后考虑 OpenTelemetry）
