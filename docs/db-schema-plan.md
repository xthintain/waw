# 数据库与 API 计划（agent-service PostgreSQL 迁移）

> 存储介质：PostgreSQL 16（与 auth-service 共用 `agent_workspace` 库，**独立 schema `waw`**，不影响 `public.User`）。
> 性能：结构化数据落 PG；热路径 memory = **L1 内存 + L2 Redis + 防抖异步刷 PG**；运行指标异步写入。

## 表结构

| 表名                   | 用途                     | 主要字段                                                                                                                             |
| ---------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `waw_llm_providers`    | LLM 供应商凭据           | id, name, presetId, baseUrl, apiKey, wireFormat, authStrategy, temperature                                                           |
| `waw_llm_models`       | 模型条目 + 运行配置      | id, providerId, modelId, **contextTokens**, **compressThresholdTokens**, **supportedReasoningEfforts[]**, **defaultReasoningEffort** |
| `waw_llm_hub_settings` | 全局 active 模型         | id=global, activeModelId                                                                                                             |
| `waw_sessions`         | 会话元数据               | id, userId, title, archived, **activeModelId**, **reasoningEffort**, **gitBranch**, **gitRemote**                                    |
| `waw_session_memory`   | LLM/UI 消息 + checkpoint | sessionId, llmMessages (JSON), uiMessages (JSON), checkpoint (JSON)                                                                  |
| `waw_session_runs`     | 单次 run 指标            | requestId, durationMs, contextTokensUsed, compressed                                                                                 |

Prisma schema：`services/agent-service/prisma/schema.prisma`

## HTTP API

### LLM Hub（`/llm-hub`）

| 方法            | 路径                   | 说明                                     |
| --------------- | ---------------------- | ---------------------------------------- |
| GET             | `/presets`             | 内置预设                                 |
| GET             | `/`                    | 快照 providers + models + activeModelId  |
| POST            | `/from-preset`         | 从预设安装                               |
| POST/PUT/DELETE | `/providers/:id`       | 供应商 CRUD                              |
| POST            | `/models`              | 添加模型（可带 context/reasoning 字段）  |
| **PUT**         | **`/models/:id`**      | **更新模型配置（上下文/压缩阈值/推理）** |
| POST            | `/models/:id/activate` | 激活模型                                 |
| DELETE          | `/models/:id`          | 删除模型                                 |

### 会话（`/sessions`）

| 方法      | 路径           | 说明                                           |
| --------- | -------------- | ---------------------------------------------- |
| GET       | `/`            | 列表                                           |
| POST      | `/`            | 新建（自动写入 git 分支）                      |
| **PATCH** | **`/:id`**     | **更新 activeModelId / reasoningEffort / git** |
| POST      | `/:id/archive` | 归档                                           |
| DELETE    | `/:id`         | 删除                                           |

## WebSocket 事件（新增）

| 事件                      | 方向 | 说明                            |
| ------------------------- | ---- | ------------------------------- |
| `memory_sync.sessionMeta` | S→C  | 会话模型默认推理、Git 分支      |
| `run_started`             | S→C  | 开始计时                        |
| `context_stats`           | S→C  | used/limit/threshold/compressed |
| `run_timing`              | S→C  | elapsedMs                       |

## 迁移

1. 设置 `DATABASE_URL`（agent-service `.env` 或根 `.env`）
2. `pnpm --filter @waw/agent-service prisma:push`
3. 首次启动自动从 `data/llm-hub.json` 导入（若 DB 为空）

测试仍可用 `LLM_HUB_STORE_PATH` 强制 JSON 文件后端。

## 已清理

- 删除 `llm-hub-store.ts`（由 `llm-hub-file-repository` + `llm-hub-prisma-repository` 替代）
- 删除 `LlmHubEntry` 废弃类型
- 移除未使用的 `createLlmProvider()` 工厂（生产走 `LlmHubService`）

## 待办（后续）

- Plugin Hub：**元数据 JSON**（`PLUGIN_HUB_STORE_PATH`）+ **包体本地**（`PLUGIN_INSTALL_ROOT`/`data/plugins/<id>`，可按元数据 npm 恢复）；迁 PG 仍后续
- ~~Redis 热缓存层（Q55）~~：已落地（L1 + Redis L2 + 防抖刷 PG；见 architecture §7）
- workspace-service 独立微服务拆分
