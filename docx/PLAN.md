# WAW 全后端 Rust 化技术计划（PLAN）

- 基线：`054efd80`
- 规模基线（本机实测）：backend-ish TypeScript 约 162k 行（`services/agent-service/src` 2.0 MB、`tui/src` 5.3 MB、`packages` 1.7 MB），473 个测试文件；Rust 现有约 10k 行（`native/waw-tools`）。
- 结论：这是一次多阶段迁移，不是单次提交。采用 **Strangler + 单写者 + 契约对拍**；禁止一次性删除 NestJS / TUI 内核。

## 1. 目标架构

```text
rust/
  Cargo.toml                 # workspace；members = crates/*
  rust-toolchain.toml
  crates/
    waw-contracts/           # serde DTO、JSON Schema、错误码、事件枚举
    waw-db/                  # sqlx PgPool、migrations、repositories
    waw-auth/                # axum auth-service 二进制
    waw-gateway/             # axum gateway 二进制（静态/API/WS 代理）
    waw-llm/                 # provider 抽象 + wire 适配 + 流式解析
    waw-tools-host/          # 对 native/waw-tools 的 Rust 调用/管理（不重写策略）
    waw-agent/               # 共享 agent 内核：run loop、session、context、plans/goals
    waw-host/                # TUI / Desktop 宿主二进制（HTTP + SSE + stdio）
    waw-workflow/            # graph / nodes / runner / worker
    waw-plugins/             # plugin hub、MCP client、Node runner 生命周期
    waw-conformance/         # 黑盒 harness（独立 crate；rust/tests/** 不是成员）
    waw-runtime/             # 组合根适配器（agent core ↔ DB / LLM / tools）
    waw-agent-service/       # agent-service HTTP 二进制（health/tools/agents/sessions）
  tests/                     # 仅 shared fixtures，不是 cargo package
```

### 1.1 边界与依赖

- `waw-contracts` 是唯一允许被所有 crate 依赖的叶子；不依赖 DB / axum / LLM。
- `waw-db` 只依赖 `waw-contracts` + sqlx；不 import axum。
- `waw-auth`、`waw-gateway`、`waw-host` 是组合根，负责把真实实现注入端口；业务 crate 不直接 `new` 具体实现。
- `waw-agent` 通过端口取 `Llm`、`ToolExecutor`、`Store`、`EventSink`、`Clock`、`Workspace`；Web 服务与 TUI host 共用同一套核心，差异只在适配器。
- `waw-tools-host` 只做 sidecar 生命周期 / 帧协议 / 工具目录；审批、黑名单、路径策略仍在宿主策略层，不搬进 Rust。
- 前端（`web/`、`tui/` Ink UI、`desktop/agent-desktop/` React）不 import Rust 源码；只经现有 HTTP / WS / SSE / stdio 线协议。

### 1.2 技术选型（默认）

| 层           | 选型                                               | 理由                                                              |
| ------------ | -------------------------------------------------- | ----------------------------------------------------------------- |
| HTTP / WS    | `axum` + `tower-http` + `tokio`                    | 成熟、WebSocket/SSE 支持完整；与现有 Fastify 行为可用黑盒测试锁定 |
| DB           | `sqlx` + PostgreSQL（运行时 `query` / `query_as`） | 不引入 ORM；auth schema 运行时决定，避免 `query!` 宏依赖编译期 DB |
| 序列化       | `serde` / `serde_json`（保留字段顺序）             | 事件 / 工具结果顺序敏感                                           |
| LLM HTTP     | `reqwest` + `rustls` + `tokio-stream`              | 不依赖 Node fetch；支持 SSE                                       |
| JWT          | `jsonwebtoken`                                     | HS256 claims 与现有 `jsonwebtoken` 对齐                           |
| 密码         | `bcrypt`（cost 10）                                | 与现有 hash 兼容；不换成 Argon2                                   |
| refresh hash | `sha2` + 常量时间比较                              | 现有契约明确不用 bcrypt                                           |
| ID           | `cuid`（v1 兼容） / `uuid`                         | Prisma `cuid()` 与 `uuid()` 必须保持格式                          |
| Redis        | `redis` crate                                      | memory L2；不可用时降级                                           |
| 日志         | `tracing` + `tracing-subscriber` JSON              | 结构化、可 grep，不打印密钥                                       |
| 错误         | `thiserror` + 显式 HTTP 映射                       | 保留错误文案与状态码                                              |

## 2. 数据与存储契约

### 2.1 schema

- `auth-service`：`User` 表的**有效 schema 由连接串 `?schema=` 决定**（代码默认 `auth`，但部署可配置；不能硬编码 `auth.User`）。T003/T004 启动时执行 `current_schema()` / `to_regclass('"User"')` 断言，并用 Node 创建的同一 schema 做交叉可见性测试。
- `agent-service`：`waw` schema 的 14 张表：`waw_llm_providers`、`waw_llm_models`、`waw_llm_hub_settings`、`waw_workspace_settings`、`waw_workspace_projects`、`waw_sessions`、`waw_session_memory`、`waw_session_runs`、`waw_workflow_runs`、`waw_workflow_templates`、`waw_remote_targets`、`waw_plugin_hub_entries`、`waw_plugin_slot_settings`、`waw_e2b_sandbox_history`。

### 2.2 兼容规则

1. **表名 / 列名 / 类型 / 默认值**逐列冻结；**Batch 1 不新增任何 DDL**。`src/prisma` 的 `db push` 是当前 DDL 的唯一事实来源；T002/T003 先用 `prisma migrate diff --from-empty --to-schema-datamodel`（或等价 SQL dump）冻结 canonical DDL fixture，后续 Rust migration 才允许追加可回滚变更，且必须通过 `prisma migrate diff --from-schema-datasource ... --to-schema-datamodel ... --exit-code` 零漂移（Prisma 5.22 无 `db push --dry-run`）。
2. `cuid()`：必须生成与 Prisma 同格式的 25 字符 CUID v1（`c` 前缀、时间戳、计数器、指纹、随机段）。**不做固定 golden**（时间/计数器必然变化）；测试用格式正则 + 10k 唯一性 + 同毫秒单调递增。`WawSession.id` 是应用层 `s` + 10 hex，Rust 必须镜像，不能改成 CUID。
3. `DateTime`：Prisma DDL 实际是 `TIMESTAMP(3)`（**无时区**），不是 `timestamptz`。Rust 用 `NaiveDateTime` 解码，并显式按 UTC 序列化为毫秒 ISO-8601（带 `Z`）；`updatedAt` 是 `NOT NULL` 无 DB 默认，INSERT 必须显式赋值。
4. `Json` 列：Rust 用 `serde_json::Value`；Postgres `jsonb` 会规范化 key 顺序，**只做结构相等**，不做字节/顺序相等；保存前按现有默认值（如 `[]`）补齐。
5. `waw_session_memory` 的 L1/L2/PG 防抖刷写：Rust 先实现同语义单写者；Node 与 Rust 不得同时写同一 session。切换前必须 `drain()` 每个 L1 entry、取消 300ms flush 定时器、清理 30 分钟 idle sweep，并关闭孤儿 `waw_session_runs.endedAt`。
6. 删除 / 归档一律保留现有级联语义；Rust 侧用事务 + FK 验证，不自行补 cascade。
7. 真实测试不得写生产 schema；用每次运行创建的隔离 schema（如 `waw_conformance_<pid>` / `auth_conformance_<pid>`），并在结束后 drop；Node 与 Rust 的 refresh 轮换测试不能共享同一 user。
8. **Batch 1 DB 策略**：T003 的真实 DB 测试默认 `#[ignore]`，只有显式 `WAW_RUST_TEST_DATABASE_URL` 才执行；没有 DB 时 `cargo test -p waw-db` 仍必须绿。T012 只做 self-test，不依赖 live DB。`sqlx` 使用运行时 `query` / `query_as`，**不使用 `query!` 编译期宏**（auth schema 是运行时决定的，且本机没有 `.sqlx` cache / SQLX_OFFLINE）。

### 2.3 读写切换

- 阶段 1：Rust 只读（shadow read）→ 与 Node 比对，不对外返回。
- 阶段 2：**按服务边界**切写（先 auth，再 agent 的只读/低风险域）；当前 gateway 没有按 user/session 的路由键，**不做“指定 test 用户写”这种无法落地的粒度**。如后续需要按用户切，先新增 `user→writer` / `session→writer` 路由层并纳入任务。
- 阶段 3：全量单写者；旧 Node 进程保留只读 / 回切开关。
- 切换前必须 drain L1 memory、取消 flush 定时器、关闭孤儿 run；任何阶段发现差异立即切回 Node，Rust 停止写，不回滚已提交的兼容数据。

## 3. 线协议契约

### 3.1 Web / gateway

- SPA 静态目录：`WEB_DIST`；未命中路由回 `index.html`；`/api`、`/agent` 同源。
- auth service 内部路径是 `/auth/*`；gateway 对外是 `/api/auth/*`，两者都要冻结。
- `/agent`：WS 文本帧；握手 `?token=<access JWT>`；服务端生成 requestId；事件顺序 `tool_call(session)` → token/thinking/tool_*/done/error；`interrupt` 反向消息。
- **gateway 是字节透明的 WS 反代**（参考 `proxy-agent-ws.ts`）：不得二次缓冲 / 合并 token；50ms 合并属于 `waw-agent` 的 `StreamTextCoalescer` 与 TUI `EventHub`，不是 gateway。
- 上传 / present / client-log / object storage：先保留代理，Rust gateway 只做透明转发，待后续独立迁移。
- 日志只记录 pathname；带 `?token=` 的 upgrade 不得把完整 URL 写入日志。

### 3.2 TUI / Desktop host

- HTTP host：`/health`、`/tools`、`/run`、`/sessions`、`/sessions/:id`、`/parallel*`、`/plan*`、`/goal*`、`/tasks*`、`/present*`、`/spec*`、`/workflow*`、`/plugins*` 等现有路径。
- SSE：事件名 / `data` JSON / `id` / 重连语义与现有 `event-hub` 一致。
- stdio host：**newline-delimited JSON**（`HostInbound` / `HostOutbound`，见 `tui/src/host/protocol.ts`）；不是 4 字节帧。4 字节大端长度 + JSON 只用于 `waw-tools` / `bdy-core`。
- 本地 JSONL：`<configDir>/sessions/<id>.jsonl`、meta、`meta.sqlite`（projects / sessions / ssh_profile / ssh_hosts / app_state / session_workspace）、plan snapshots、goals、tasks 的路径和字段不变。
- Desktop Tauri 壳通过 `WAW_TUI_HOST_PORT` / host locate 逻辑启动 / adopt；Rust host 必须支持 `--restart` 平滑替换（沿用现有 host-restart 语义），且 launch / adopt 代码在 Phase 4 有独立任务。

### 3.3 工具 sidecar

- 继续使用 `native/waw-tools` 的 4 字节大端 + JSON；`hello` 返回目录；`call` 参数 / 结果 / 错误形状冻结。
- `WAW_TOOL_RUNTIME=rust` 默认，`ts` 即时回退；二进制缺失自动回退 TS。
- 已迁 39 个；剩余 82 个按族迁，每族 parity 绿后才加入 `NATIVE_TOOL_NAMES`。
- `shadow` 只双跑只读工具；写型工具不双跑。

## 4. 分阶段计划

### Phase 0：基线与契约（Batch 1）

- Rust workspace、contracts、sqlx schema、conformance harness 骨架。
- 不改变任何现有 Node 行为；`pnpm` 测试必须仍绿。
- 出口：`rust/` 可 `cargo test`；contracts fixture 与 `packages/shared-types` 对拍；DB repository 测试在有 `WAW_RUST_TEST_DATABASE_URL` 的隔离 schema 上通过；无 DB 时默认忽略，不阻塞 Batch 1。

### Phase 1：auth + gateway（低耦合，优先切）

- auth：register / login / refresh / me / OAuth stub；bcrypt / JWT / refresh 轮换完全兼容。
- gateway：先只做健康检查 + `/api/auth` 代理；再接管 SPA / `/api` / `/agent`；WS 只做字节透明反代，合并器测试放在 agent core / EventHub。
- 出口：auth 黑盒对拍全绿；gateway 可把 auth 流量切到 Rust，Node auth 保活回切。

### Phase 2：数据/会话 + 工具宿主

- `waw-db` 14 表 repository；session memory；工具宿主把 native 39 项接进 Rust agent；剩余工具族按族 parity。
- 出口：同一 DB 双读一致；工具目录 121 冻结；真实 sidecar smoke。

### Phase 3：agent-service 核心

- run loop / WS / sync / interrupt / resume / HITL / plans / goals / scheduler / subagent；REST 控制器按域分批。
- 出口：Web 端真实对话 + 工具调用 + 断线重连；Node 与 Rust 事件序列对拍。
- 进度（2026-12-13）：REST 会话域已对拍；`/agent` 的 `run` / `sync` / `interrupt` / `hitl_response` 已落地并完成事件与 `sessionMeta` / `context_stats` 对拍（`misc::echo` 单轮 token 序列 3/3/32/42/45 双端一致）；`queue` / `resume` / `history_load` / `goal_control` / `plan_control`、压缩、system prompt、真实 provider 与调度器仍待做。

### Phase 4：TUI / Desktop 宿主

- `waw-host` 接管 HTTP/SSE/stdio；本地 JSONL 与 plan/goal 文件兼容；Desktop adopt / restart。
- 出口：TUI 306+ 测试等价通过；桌面 5190/5191 真机 smoke。

### Phase 5：workflow / plugin hub / 剩余域

- graph、nodes、runner、worker、templates；plugin hub + MCP client；bdy / remote / sandbox 边界。
- 出口：workflow 全链路 run/cancel；plugin 安装 / 槽位 / MCP 工具调用；无 Node 时诚实错误。

### Phase 6：退场

- 删除 NestJS / TUI Node 内核、pnpm 依赖、systemd Node unit；保留 TS 前端与 Go 外部工具。
- 出口：全部健康检查、回归、回滚演练；tag / release。

## 5. Batch 1 任务图（本次 dispatch）

| ID   | 依赖 | 责任                                                      | 路径                                                                                                                                                        |
| ---- | ---- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T001 | —    | workspace + 11 个 stub crate + toolchain + 编译脚本       | `rust/Cargo.toml`、`rust/Cargo.lock`、`rust/.gitignore`、`rust/crates/**`（仅 stub）、`rust/rust-toolchain.toml`、`rust/README.md`、`scripts/check-rust.sh` |
| T002 | T001 | contracts + full 121 tool fixture + health bodies         | `rust/crates/waw-contracts/`、`docx/fixtures/contracts/`、`scripts/contracts/`                                                                              |
| T003 | T002 | sqlx repositories（**无 DDL**）+ canonical schema fixture | `rust/crates/waw-db/`、`docx/fixtures/schema/`                                                                                                              |
| T004 | T003 | auth service（`/auth/*`）                                 | `rust/crates/waw-auth/`                                                                                                                                     |
| T005 | T002 | gateway skeleton（字节透明 WS）                           | `rust/crates/waw-gateway/`                                                                                                                                  |
| T006 | T002 | LLM adapter                                               | `rust/crates/waw-llm/`                                                                                                                                      |
| T007 | T002 | tools host（sidecar 4-byte 帧）                           | `rust/crates/waw-tools-host/`                                                                                                                               |
| T008 | T002 | agent core + StreamTextCoalescer                          | `rust/crates/waw-agent/`                                                                                                                                    |
| T009 | T002 | TUI host skeleton（JSONL stdio）                          | `rust/crates/waw-host/`                                                                                                                                     |
| T010 | T002 | workflow skeleton                                         | `rust/crates/waw-workflow/`                                                                                                                                 |
| T011 | T002 | plugin hub skeleton                                       | `rust/crates/waw-plugins/`                                                                                                                                  |
| T012 | T002 | conformance harness（独立 crate，自测）                   | `rust/crates/waw-conformance/`、`scripts/rust-conformance/`                                                                                                 |

Batch 1 只交付**可编译、可测试的骨架 + 契约 + 数据层**；不切流量、不改现有 Node 源码。T004 auth 在 T003 后执行；其余 9 个 crate 在 T002 后并行。

## 6. 风险与缓解

| 风险                                        | 影响               | 缓解                                                                                             |
| ------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------ |
| 162k 行 TS 行为被低估                       | 工期 / 隐性回归    | 黑盒 conformance 先行；按域切，不按文件切                                                        |
| LLM 流式 / tool call 语义差异               | 对话中断、重复工具 | golden SSE 对拍；真实 provider + stub 双测                                                       |
| WS / SSE 顺序、50ms 合并                    | UI 卡顿 / 重复     | gateway 字节透明；合并器在 `waw-agent` / EventHub 单独测；事件序列断言                           |
| Prisma 数据形状（CUID、Timestamp(3)、Json） | 旧数据不可读       | 真实 DDL fixture；CUID 正则/唯一性；NaiveDateTime + Z；结构相等；只读 shadow 一轮                |
| 双写冲突                                    | 会话损坏           | 单写者；按服务边界切；切换前 drain / epoch；禁止双写                                             |
| 插件 / MCP 依赖 Node                        | “全 Rust”不彻底    | 明确外部进程边界；Rust 管生命周期，不重写第三方包                                                |
| TUI / Desktop 双实现漂移                    | 两套核心分叉       | `waw-agent` 共享；host / service 只做适配器；JSONL + meta.sqlite 有 golden                       |
| 大任务并发文件冲突                          | 覆盖 / 编译失败    | T001 预建 stub；每个 task 独立 `ownedPaths`；per-crate gate；共享 contract / workspace 在 Wave 1 |
| Rust 编译并发 OOM                           | worker 批量失败    | 共享 target 但限制每 task `CARGO_BUILD_JOBS=1`；审计阶段串行；失败任务单独重跑                   |
| 一次性切服务不可回滚                        | 生产不可用         | feature flag + 旧 Node 保活 + 5 分钟回切演练                                                     |

## 7. 工作量与节奏

- 以当前单人 + 10 并发 Claude worker 估算：Batch 1 约 1–2 天机时；Phase 1–2 约 1–2 周；Phase 3–4 约 2–4 周；Phase 5–6 约 2–3 周。真实工期取决于 parity 失败轮次。
- **不承诺“一次 dispatch 完成整个后端”**；每次 dispatch 只做可独立验证的 Wave，完成后审计，再生成下一批 `dispatch.*.json`。
- 里程碑以“可回切的服务边界”计，不以代码行数计。
