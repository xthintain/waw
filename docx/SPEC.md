# WAW 全后端 Rust 化规格（SPEC）

- 状态：Batch 1 可执行稿
- 基线：`054efd80`（Gitea / GitHub `main` 同 SHA）
- 目标：把 WAW 的**后端执行面**全部迁到 Rust，同时保持现有 Web / TUI / Desktop 可观察行为不变
- 编排：`claude-cli-task-orchestrator`，工作流 DAG，最高 10 并发；每个 Wave 完成后做完整性审计

## 1. Constitution（不可交易的门禁）

1. **行为冻结优先于语言重写**：HTTP 路径、状态码、JSON / SSE / WebSocket 事件名与字段、数据库表名与列名、认证 claims、工具名称 / 描述 / `usage` / JSON Schema / 结果形状 / 错误文案，全部按现有实现冻结。Rust 不“顺手优化”协议。
2. **Strangler，不 Big Bang**：Node 与 Rust 在同一 Postgres、同一 schema 上**单写者**共存。每次只把一个可回退的边界切到 Rust；旧 Node 进程必须能在分钟级回切。
3. **契约先行**：`rust/crates/waw-contracts` 是唯一 Rust 侧线类型；`packages/shared-types` 仍是跨端线契约来源。两边通过 JSON Schema / fixture / 黑盒测试对拍，不靠“看起来一样”。
4. **工具立意不变量**：`tui/test/tool-catalog.snapshot.test.ts` 的 121 项定义冻结；Rust 迁移不得改 name / description / usage / schema / source / scope / category。Rust 只负责执行，审批 / 黑名单 / 路径策略仍在宿主策略层。
5. **数据不迁移即兼容**：不重命名表、不重命名列、不改索引语义、不改 Prisma 的 `waw` / `auth` schema 归属。**Batch 1 不新增任何 DDL**；只有先把 Prisma 的 `db push` 结果冻结成 canonical DDL snapshot，后续 Rust migration 才允许追加可回滚变更，且必须通过 `prisma migrate diff --from-schema-datasource ... --to-schema-datamodel ... --exit-code` 零漂移门禁（Prisma 5.22 的 `db push` 没有 `--dry-run`）。删除 / 改名旧列一律留到 Node 退场后。
6. **安全边界**：密钥只从现有 `.env` / DB / `config.toml` 读取，不写入日志、不进入 prompt、不提交；认证密码 bcrypt cost 10，并**保留 Node 的 72 字节截断语义**（见 A-13）；refresh token SHA-256 + 常量时间比较，JWT 类型混淆必须拒绝；WS query 中的 token 不得进入日志。
7. **每个 Wave 有可执行 Convergence Gate**：`cargo fmt --check`、`cargo clippy -- -D warnings`、`cargo test`、受影响 Node 测试、黑盒 smoke；没有运行证据不得标记完成。
8. **前端不在本迁移范围**：`web/`、`tui/` 的 Ink UI、`desktop/agent-desktop/` 的 React / Tauri 壳保持 TypeScript；只替换它们的后端内核 / 宿主。第三方 MCP server、Node 插件运行时、Go `bdy-core` / `waw-remote-agent` 作为外部进程保留，不伪装成 Rust 实现。
9. **先对拍再切换**：Batch 1 只新增 `rust/` 与 `docx/` 编排文件，不改任何现有 Node 源码；任何切流量的批次必须有独立 conformance 报告与 5 分钟回切演练。

## 2. 范围（Capability Tree）

### C1 契约与测试基线

- C1.1 冻结 HTTP / WS / SSE / DB / 工具目录 / LLM wire 的 golden fixtures。
- C1.2 黑盒 conformance harness：同一组请求分别打 Node 与 Rust，比较 status / headers / body / event 序列。
- C1.3 Rust 线类型（serde）与 TypeScript 类型的一致性检查。

### C2 数据层

- C2.1 `User` 的**有效 schema**（由 `DATABASE_URL` 的 `?schema=` / 连接默认值决定，可能是 `auth` 或 `public`）与 `waw` schema 的 sqlx 连接 / 事务；T003/T004 启动时用 `current_schema()` / `to_regclass` 断言，禁止硬编码 `auth.User`。
- C2.2 14 张 `waw_*` 表 + `User` 的 repository；CUID / UUID / 时间戳 / JSON 默认值逐项兼容。
- C2.3 L1 内存 → L2 Redis → PG 的会话 memory 行为；Redis 不可用时降级。
- C2.4 Batch 1 **只读 / repository 兼容**，不新增 `rust/migrations/` DDL；canonical DDL 由 Prisma 侧冻结为 fixture，后续变更必须先过零漂移门禁。

### C3 auth-service

- C3.1 服务内部路径 `POST /auth/local/register`、`/login`、`/refresh`、`GET /auth/me`、OAuth stub；gateway 对外路径是 `/api/auth/*`，两层要分别冻结。
- C3.2 bcrypt / JWT / refresh 轮换 / 错误码与现有响应逐字段一致；保留 Node 对 >72 字节密码的 bcrypt 截断行为，不擅自“修复”。
- C3.3 独立端口与健康检查；gateway 可反向代理。

### C4 gateway

- C4.1 静态 SPA、`/api` 代理、`/agent` WebSocket 代理、上传 / 对象存储路由。
- C4.2 JWT guard、CORS、错误体与超时语义；**WS 帧必须字节透明 1:1 转发**，不得在 gateway 再做 token 合并。
- C4.3 与 auth / agent 服务的连接池和故障回退；日志只记录 pathname，不记录带 `?token=` 的完整 URL。

### C5 LLM 运行时

- C5.1 `waw-llm` provider 抽象与 OpenAI Chat / Anthropic Messages / DeepSeek DSML 兼容 wire。
- C5.2 流式 token / thinking / tool_call / usage / stop reason；重试、retract、取消。
- C5.3 模型目录、provider 配置、reasoning effort 映射从现有 DB / config 读取。

### C6 工具执行面

- C6.1 现有 39 个 native 工具保持逐字节行为；继续迁剩余 82 个（按族）。
- C6.2 Rust 宿主通过现有 4 字节大端长度 + JSON 帧调用 `waw-tools`；TS 回退始终可用。
- C6.3 只读 / 写型 / HITL / shell job / sandbox / bdy / MCP 的边界不混用。

### C7 agent-service 核心

- C7.1 WS `/agent` 的 run / sync / interrupt / resume / regenerate / HITL / plan / goal / scheduler / subagent 消息。
- C7.2 会话、上下文压缩、prompt、工具注册、记忆、工作区、settings、LLM Hub、plugin hub、workflow REST。
- C7.3 单用户多会话隔离、断线重连补发、in-progress 落盘。

### C8 TUI 内核 / 宿主

- C8.1 本地 JSONL 会话、`/sessions`、`/run`、SSE 事件、并行会话、plan / goal / tasks / present 路由；本地 `meta.sqlite` 的项目 / 会话索引 / app_state / session_workspace 表必须保留。
- C8.2 与 `agent-service` 共用 `waw-agent` 核心语义，但保留本地文件存储契约。
- C8.3 Desktop Tauri 壳通过现有 host 协议启动 / adopt Rust 宿主；Ink UI 只做薄客户端。**宿主 stdio 是 newline-delimited JSON（`HostInbound` / `HostOutbound`，见 `tui/src/host/protocol.ts`），不是 4 字节帧；4 字节大端帧只属于 `waw-tools` / `bdy-core`。**

### C9 workflow

- C9.1 自研 graph 引擎、ComfyUI `INPUT_TYPES` / `RETURN_TYPES` 节点语义、14 个 workflow 工具。
- C9.2 runner / worker / sandbox / template / run 持久化；取消与资源回收。
- C9.3 工作流 REST 与 object_info 逐字段兼容。

### C10 plugin hub

- C10.1 plugin 注册、解析、安装、槽位、reload、MCP client。
- C10.2 Node 插件包由受限的 Node 子进程执行；Rust 管生命周期 / 策略 / 日志，不把第三方 JS 编译进 Rust。
- C10.3 `sandbox::e2b` 保留自托管 connector 行为；无 connector 时诚实报错。

### C11 切换与运维

- C11.1 systemd / 本地启动脚本支持 Rust 二进制与 Node 旧进程并行。
- C11.2 每个服务有 `/health` 版本标识与回滚开关。
- C11.3 Postgres 备份 / 恢复演练；切回 Node 不需要反向迁移。

## 3. 明确 Non-Goals

- 不重写 React Web、Ink TUI 视觉层、Tauri 前端组件。
- 不更换 PostgreSQL、不引入第二套数据库、不把 JSONL 本地会话改成 DB。
- 不改变 `packages/shared-types` 的公开字段含义；如必须改，先改契约并加一致性测试。
- 不迁移 `native/bdy-core`（Go）与 `native/waw-remote-agent`（Go）；它们是工具面外部进程。
- 不把第三方 MCP server / Node 插件源码改写成 Rust。
- 不在本批做 UI 交互、CSS、TUI 布局变更。
- 不做性能优化式的协议重构；性能目标只允许“不低于现有”。

## 4. 可观察验收场景（Convergence Gates）

### A1 认证兼容

Given 一个由 Node 创建的隔离 conformance schema（不是生产 auth），when 调用服务内 `/auth/local/register` → `/login` → `/refresh` → `/auth/me`（gateway 侧对应 `/api/auth/*`），then 响应字段、JWT claims（含 `iat` 与类型）、refresh 轮换、错误码与 Node 基线一致；旧 Node 签发的 access token 仍可被 Rust gateway 验证；>72 字节密码的截断行为与 Node 一致或作为显式 deviation 记录。
验证：`cargo test -p waw-auth`、独立 conformance schema、`curl` 真机。

### A2 数据兼容

Given 现有 Postgres，when Rust 服务读取 14 张表，then 行数、列值、JSON 结构、时间戳文本与 Prisma 结果一致；Rust 不新增 DDL，Node 仍能读写同一行。真实 DDL 是 `TIMESTAMP(3)`（无时区），Rust 必须用 `NaiveDateTime` + 显式 UTC `Z` 序列化，而不是假设 `timestamptz`。
验证：`cargo test -p waw-db` + 隔离 schema 的 Node 写入 / Rust 双读；不双写；`prisma migrate diff --from-schema-datasource ... --to-schema-datamodel ... --exit-code` 零漂移（Batch 1 无 DDL，默认跳过）。

### A3 WS / SSE 事件兼容

Given Web 客户端连接 `/agent`，when run 一次带工具调用的对话，then `tool_call` / `tool_result` / `token` / `done` 序列、requestId、callId、错误体与 Node 基线一致；interrupt 能取消；gateway 对帧零缓冲，50ms 合并只发生在 agent core / EventHub。
验证：WebSocket conformance harness；至少一个真实 provider 或 stub；双发 run 只允许一个 ActiveRun；跨用户 interrupt / HITL 被拒绝。

### A4 工具目录冻结

Given 121 项工具定义，when Rust 宿主启动并 `hello`，then sidecar 返回的 39 个名字与完整定义 fixture 的对应项一致；未迁移 82 项保留 TS 并标记来源；`tui/test/fixtures/tool-catalog.snapshot.json` 的 name+digest 仍通过。
验证：完整 `docx/fixtures/contracts/tool-catalog.json`（121 项，name/description/usage/inputSchema/source/scope/category）+ sidecar `hello` + 逐工具 smoke；不得用 Rust 重新生成 digest 覆盖 fixture。

### A5 TUI 宿主兼容

Given Desktop / TUI 客户端，when 调用 `/health`、`/sessions`、`/run`，then SSE 事件、JSONL 落盘、`meta.sqlite` 索引、并行会话、plan/goal 文件与现有 host 一致；宿主 stdio 是 JSON lines，不是 4 字节帧。
验证：现有 TUI 测试 + 真机 5191 / 5190；回放 Node 宿主捕获的 stdio 会话。

### A6 工作流兼容

Given 一个已保存 workflow，when validate / object_info / run / cancel，then 图校验、节点 schema、run 状态与 detail 响应一致。
验证：workflow fixture + 真机 run。

### A7 插件兼容

Given plugin hub 记录与一个 MCP server，when list / install / reload / tool call，then 记录、槽位、进程生命周期与错误文案一致；无 Node 时给出诚实错误。
验证：plugin hub tests + 真机子进程。

### A8 切换与回滚

Given 任一阶段，when Rust 服务异常，then 旧 Node 进程能在 5 分钟内接管，DB 无破坏性变更，客户端无需改配置；切换前必须 drain L1 memory / 取消定时器 / 关闭孤儿 run，且同一 session 只有一个 writer epoch。
验证：演练脚本 + health / 进程核对；PG/Redis 中无孤儿 `endedAt`；非 owner 写入被拒绝。

### A9 安全偏差显式化

Given 现有 Node 的跨用户 `interrupt` / HITL 只按 requestId / callId 查找，when Rust 实现同一入口，then 必须校验 `run.userId` / `hitl.userId`，拒绝跨租户操作；该安全修复作为显式 deviation 记录在 `AUDIT.md`，不伪装成 byte-for-byte parity。

### A10 日志卫生

Given 一个带 `?token=` 的 WebSocket upgrade，when gateway / auth 记录日志，then 只出现 pathname 或 allow-list query key，日志中不出现 `token=`、JWT、refresh token、密码。验证：捕获日志测试。

## 5. 非功能门禁

- 每个 Rust 二进制 `cargo clippy --all-targets -- -D warnings` 通过。
- `cargo fmt --check` 通过。
- 新增 Rust 文件 ≤ 800 行（硬上限 1000），业务域不合并 god-module。
- 单元测试覆盖协议解析、错误分支、取消、超时、空数据、损坏数据。
- 任何写路径必须有幂等 / 原子写 / 失败恢复测试。
- 日志不得出现 API key、JWT、refresh token、密码、私钥。
- 性能：同机同数据集，p95 延迟不高于 Node 基线的 1.2 倍；内存不高于 1.5 倍（首版允许记录差异，不阻塞正确性）。
