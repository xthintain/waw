# Adversarial Debate Audit Log

## Pre-Execution Plan & Baseline Audit

基线：`054efd80`。审计类型：只读 Red/Blue/Judge；任何 subagent 不得改仓库源码或提交。

| ID   | Severity | Risk Surface               | Confirmed Gap / Blind Spot                                                                                                                               | Required Guardrail in Tasks                                                                                                                 |
| ---- | -------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| A-01 | CRITICAL | 数据库 / Prisma 兼容       | Prisma 的 `cuid()`、`uuid()`、`Json` 默认值、`TIMESTAMP(3)`（非 timestamptz）、schema 归属在 Rust 侧容易“近似实现”。                                     | T003 用真实 DDL / 现有 DB 做 fixture；CUID 只做格式+唯一性+单调，不做固定 golden；`NaiveDateTime` + UTC `Z`；结构相等；Batch 1 不新增 DDL。 |
| A-02 | CRITICAL | 单写者 / 切换              | Node 与 Rust 同时写同一 session / memory 会导致覆盖、丢消息；现有 gateway 没有按 user/session 的路由键。                                                 | 按服务边界切；禁止双写；切换前 drain L1 / 停定时器 / 关孤儿 run；按 user 切必须先加路由层。                                                 |
| A-03 | HIGH     | WS / SSE 事件              | 事件顺序、requestId / callId、50ms 合并、`retract` / `memory_sync` 等边界在 Rust 重写中容易丢；合并器实际在 agent-service / TUI EventHub，不在 gateway。 | T002 冻结事件枚举；T005 WS 字节透明；T008 合并器 + CAS；T009 EventHub seq/replay；T012 事件序列断言。                                       |
| A-04 | HIGH     | 工具目录冻结               | 121 项目录的 snapshot 只有 name+digest；sidecar `hello` 只返回 39 个名字，不能验证 description/schema。                                                  | T002 从 TUI composition 生成完整 121 项 fixture；T007 只断言 sidecar 39 个名字；不得用 Rust 重算 digest 覆盖 fixture。                      |
| A-05 | HIGH     | 并发文件冲突               | 9 个 worker 同改 workspace / `Cargo.lock` / contracts / migrations 会互相覆盖；空 `crates/*` 会让 T001 自己的 gate 失败。                                | T001 预建 11 个 stub + `Cargo.lock` + `rust/.gitignore`；T002/T003/T012 独占共享路径；per-crate gate；`CARGO_BUILD_JOBS=1`。                |
| A-06 | HIGH     | 认证安全                   | bcrypt rounds、JWT claims / type、refresh 轮换、`timingSafeEqual` 语义若变化，会造成令牌混用或会话失效；Node 对 >72 字节密码是截断语义。                 | T004 与 Node fixture 对拍；pin truncating bcrypt；冻结 `iat`/jti/TTL；测试 wrong type / expired / malformed / refresh replay。              |
| A-07 | HIGH     | LLM 流式 / 取消            | Rust `reqwest` / SSE 的 chunk 边界、tool_call 拼接、abort 传播与 Node fetch 不同，可能产生重复工具或半截消息。                                           | T006 fake SSE + 真实 provider 双测；取消 / timeout / retry 测试；T008 run loop 用 trait 注入。                                              |
| A-08 | MEDIUM   | TUI 本地存储               | JSONL append、原子写、plan snapshots、goal quarantine、`meta.sqlite` 索引容易在 Rust 中简化；宿主 stdio 实际是 JSON lines。                              | T009 以现有文件为 golden；JSONL 而非 4-byte；`meta.sqlite` schema 冻结；写路径原子 + 损坏数据测试。                                         |
| A-09 | MEDIUM   | 插件 / MCP 的“全 Rust”边界 | 第三方 Node 插件、MCP server、e2b connector 不能在 Rust 内重写；若伪装会破坏安装/运行。                                                                  | T011 明确 Node 子进程边界；Rust 只做生命周期 / 策略；无 Node 时诚实错误。                                                                   |
| A-10 | MEDIUM   | 上线与回滚                 | 一次性替换 3000/3001/3002 端口会断 WS，且旧 Node 可能已不兼容新 schema。                                                                                 | 双栈端口 / systemd 并行；health 带版本；回切脚本；DB 只加不删。                                                                             |
| A-11 | MEDIUM   | 范围膨胀                   | “全后端”容易把 web / Ink UI / Tauri 壳 / Go 工具也拖进来，导致无穷 diff。                                                                                | SPEC Non-Goals 明确；Batch 1 只新增 `rust/`，不改现有 Node 源码。                                                                           |
| A-12 | LOW      | 构建环境                   | Rust 1.99 / Fedora / 原生依赖（sqlx、bcrypt、openssl）与 CI 缺失，可能本机能过、干净机不能过。                                                           | T001 固定 toolchain；优先 rustls / 纯 Rust；README 记录系统依赖；后续加 `cargo audit`。                                                     |
| A-13 | HIGH     | 密码截断                   | Node bcrypt 对 >72 字节静默截断；Rust bcrypt 的 non_truncating API 会拒绝旧用户。                                                                        | T004 使用 truncating `bcrypt::verify/hash`，加 100-byte / CJK 测试；是否修复截断另立决策，不混入 parity。                                   |
| A-14 | HIGH     | 日志泄露                   | gateway 现有 `path = req.url` 会把 `?token=` 写入日志；tower-http 默认 TraceLayer 也会记录 URI。                                                         | T005 只记 pathname；T004 同样；捕获日志断言失败于 `token=`/JWT。                                                                            |
| A-15 | HIGH     | 跨租户控制面               | Node 的 interrupt 只按 requestId、HITL 只按 callId 查找，未校验 userId，存在 IDOR。                                                                      | T008 校验 `run.userId` / `hitl.userId`；作为显式安全 deviation 记入 AUDIT；加负向测试。                                                     |

## Pre-Execution Verdict

- 状态：**RED TEAM CONFIRMED / PLAN AMENDED**
- Red Team 回归（2026-12-12）：2 个只读审计共确认 4 个 CRITICAL、11 个 HIGH；关键证据已人工复核：
  - 空 `crates/*` 会让 T001 的 `cargo metadata` 失败；
  - 宿主 stdio 实际是 JSON lines，4-byte 只属于工具 sidecar；
  - 50ms 合并器在 `agent-service` / TUI `EventHub`，不在 gateway；
  - Prisma DDL 是 `TIMESTAMP(3)`，不是 `timestamptz`；
  - `auth` service 内部路径是 `/auth/*`，gateway 才是 `/api/auth/*`；
  - sidecar `hello` 只返回 39 个名字，121 项完整定义必须由 TUI composition 生成 fixture；
  - T012 的 conformance 路径不在 workspace members 内。
- 已修改：SPEC / PLAN / TASKS / dispatch.json：T001 预建 11 个 stub、T003 取消 Batch 1 DDL、T005 去掉合并器、T009 改 JSONL、T012 改为独立 `waw-conformance` crate、T002 增加完整目录 / 控制消息、T004 路径与 bcrypt/JWT 约束、T008 增加 CAS / 跨用户校验。
- 待办：**Judge verdict = PASS_WITH_GUARDRAILS**（2026-12-12）；RF-01–RF-04 修复后才 dispatch：gate 改为 package-scoped、auth health 补 requestId、移除不存在的 `db push --dry-run`、并发降到 3；RF-05–RF-13 中 MEDIUM 修复已补入 T009 / PLAN / T004。
- 通过条件：无未缓解 `CRITICAL`；所有 `HIGH` 有 task / gate 对应；`docx/dispatch.json` 的 `ownedPaths` **同一 wave 内**无重叠（T001 的 `rust/crates/` 是 wave 1 父目录，wave 2+ 才 fan-out，不按前缀判冲突）。

## Red Team Confirmed Findings（Batch 1）

| ID    | Severity | Finding                           | 处理                                                  |
| ----- | -------- | --------------------------------- | ----------------------------------------------------- |
| RT-01 | CRITICAL | T001 空 members glob 自阻断       | T001 预建 11 个 stub + `Cargo.lock`；per-crate gate   |
| RT-02 | CRITICAL | auth schema 不能硬编码            | T003/T004 运行时 `current_schema()`；隔离 schema      |
| RT-03 | CRITICAL | `prisma db push` 与 Rust DDL 漂移 | Batch 1 不新增 DDL；canonical fixture + dry-run 门禁  |
| RT-04 | CRITICAL | 宿主 stdio 协议描述错误           | T009 改 JSON lines；4-byte 仅 sidecar                 |
| RT-05 | HIGH     | gateway 合并器位置错误            | T005 字节透明；T008/T009 合并器                       |
| RT-06 | HIGH     | 121 项目录只有 digest             | T002 生成完整 121 项 fixture；T007 只对 39 名字       |
| RT-07 | HIGH     | auth 服务路径 / gateway 路径混淆  | T004 `/auth/*`；T012 分 base URL                      |
| RT-08 | HIGH     | JWT `iat` / TTL / alg 未冻结      | T004 claims / TTL / alg 测试                          |
| RT-09 | HIGH     | bcrypt >72 字节截断               | T004 truncating API + CJK/长密码测试                  |
| RT-10 | HIGH     | `?token=` 进入日志                | T005/T004 pathname-only + 捕获日志断言                |
| RT-11 | HIGH     | 跨用户 interrupt / HITL           | T008 校验 userId；安全 deviation                      |
| RT-12 | HIGH     | 双发 run 竞态                     | T008 同步 CAS；双发测试                               |
| RT-13 | HIGH     | T012 不在 workspace               | 改为 `rust/crates/waw-conformance/`                   |
| RT-14 | HIGH     | 并发编译 / Cargo.lock / target    | T001 预建 + `.gitignore` + `CARGO_BUILD_JOBS=1`       |
| RT-15 | MEDIUM   | meta.sqlite / JSONL 未纳入        | T009 storage trait + schema fixture；Phase 4 独立任务 |

## Post-Execution Verification Audit

- 状态：**BATCH 1 COMPLETE / AUDITED**
- 工作区门禁（用户环境，`CARGO_BUILD_JOBS=1`）：`bash scripts/check-rust.sh` → **exit 0**（`cargo fmt --all --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace` 全绿）；独立运行 `cargo fmt --all --check` / `cargo clippy --workspace --all-targets -- -D warnings` 也均 exit 0。
- 文件边界：`git status` 仅新增 `rust/`、`docx/`、`scripts/check-rust.sh`、`scripts/contracts/`、`scripts/rust-conformance/`；**没有修改任何现有 Node / TS / Prisma / web 源文件**，未提交。
- 仓库门禁：`pnpm lint` → exit 0（扫描 1645 个文件，边界基线 0 条，新增 0 条 error）。
- 真实 sidecar：`cargo test -p waw-tools-host --test sidecar -- --ignored` → **1 passed**（真实 `native/waw-tools` hello 39 个工具）。
- 11 个 crate 全部存在且 >stub；单文件均 <800 行；`rust/Cargo.lock` 已生成。
- 关键产物：`docx/fixtures/contracts/tool-catalog.json` **121 条完整定义**；`health.json` 冻结 auth `{status,requestId,service:'auth-service'}` 与 gateway `{status,requestId,service:'gateway'}`；`docx/fixtures/schema/{auth,waw}.sql` + `check-drift.sh`；`rust/crates/waw-host/tests/fixtures/*.jsonl` Node stdio 回放。

| Task | Dispatcher 结果          | 独立复核                                                                                                         | 备注                                                                                                      |
| ---- | ------------------------ | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| T001 | completed                | `cargo metadata --no-deps`；11 stubs + `Cargo.lock` + `.gitignore`                                               | workspace 可编译                                                                                          |
| T002 | completed                | `cargo test -p waw-contracts` **22 passed**；fixture count=121；health allow-list 仅 requestId                   | 契约完整                                                                                                  |
| T003 | **failed (timeout 30m)** | 手工恢复后 `cargo test -p waw-db` **61 + 8 passed, 2 ignored**；`fmt`/`clippy` 全绿；修复 2 个 clippy + 1 个 fmt | 30 分钟 task timeout 前已写完代码，未返回报告；**代码已审计通过**                                         |
| T004 | **failed (timeout 30m)** | 手工恢复后 `cargo test -p waw-auth` **66 passed**；`fmt`/`clippy` 全绿                                           | 修复测试自身错误：UTF-16 长度样例、`a@b.co` 是合法邮箱、parallel barrier 第二次调用死锁；不是产品代码偏差 |
| T005 | completed                | `cargo test -p waw-gateway` **48 passed**                                                                        | byte-transparent WS / pathname-only logs                                                                  |
| T006 | completed                | `cargo test -p waw-llm` **85 passed**；workspace clippy 修复 3 处                                                | SSE/provider parity                                                                                       |
| T007 | completed                | `cargo test -p waw-tools-host` **32 passed**；真实 sidecar ignored 测试 39 names                                 | 39/82 边界                                                                                                |
| T008 | completed                | `cargo test -p waw-agent` **44 passed**                                                                          | CAS / userId / 50ms coalescer                                                                             |
| T009 | completed                | `cargo test -p waw-host` **61 passed**；JSONL fixture 回放                                                       | stdio/SSE host                                                                                            |
| T010 | completed                | `cargo test -p waw-workflow` **42 passed**                                                                       | graph/validate/execute                                                                                    |
| T011 | completed                | `cargo test -p waw-plugins` **63 passed**                                                                        | MCP lifecycle                                                                                             |
| T012 | completed                | `cargo test -p waw-conformance` **44+2+4+1 passed**；`run.sh --self-test` **5/5**                                | 独立 crate                                                                                                |

**Residual / deviations（不是 Batch 1 blocker）**

- T003/T004 的 dispatcher 状态保留 `failed`（30 分钟 timeout），但产物已在审计 wave 手工复核并修复；若要求 dispatcher 绿色，可单独重跑，代价是重复编译。
- T002/T011 明确记录：`rust/Cargo.lock` 作为依赖解析副产物被更新（T001 拥有），未手工改锁文件。
- T006 `openai_chat.rs` 799 行，接近 800 上限；后续拆分任务处理。
- T011 第三方 MCP 仍是 Node 子进程边界；Rust 不内嵌 JS。
- 所有真实 DB 测试默认 `#[ignore]`，只有 `WAW_RUST_TEST_DATABASE_URL`/`TEST_DATABASE_URL` 才运行；Batch 1 未连生产 DB。
- 未做浏览器验证：Batch 1 没有前端/交互改动；现有 Node 服务未切换，`8787` 不受影响。
- **已提交并推送**：Batch 1 的 `rust/` 骨架与 Phase 1 的 conformance fixtures 均已在 `main` 上（Gitea + GitHub 同步，Baidu 备份 `push_sync_done`）。

## Phase 1 Live Parity Audit

- 环境：嵌入式 PostgreSQL 已启动（`:5432`）；Node auth `:13003`、Node gateway `:13004`、Rust auth `:13002`、Rust gateway `:13000` 四进程同时运行，共用同一数据库与 `JWT_SECRET`。
- Auth 黑盒：`docx/fixtures/conformance/auth-parity.json` 对 Node/Rust 各跑一遍，`health + login + refresh + me + old-refresh replay + wrong password + missing bearer` → **4/4 cases passed**（`rust/target/conformance/auth-parity-report.json`）。
- Gateway 黑盒：`docx/fixtures/conformance/gateway-auth-parity.json` 对 Node/Rust gateway 各跑一遍，`health + /api/auth/login + /api/auth/me + wrong password + missing bearer` → **4/4 cases passed**（`rust/target/conformance/gateway-auth-parity-report.json`）。
- SPA：Node/Rust gateway `GET /` 的 `sha256` 完全一致（`f89cf87b…`）。
- Fastify 请求体解析错误也已对拍：`application/json` 空体 / 非法 JSON 在 register/login/refresh 上均返回 Node 的 **字符串** `message`（不是嵌套异常对象），由 `waw-auth/src/api.rs` 的 `fastify_json_body_error` + `plain_error_response` 实现；`cargo test -p waw-auth` 全绿，`cargo test --workspace` 全绿。
- 复现命令：
  ```bash
  bash scripts/rust-conformance/run.sh --run \
    --baseline http://127.0.0.1:13003 --candidate http://127.0.0.1:13002 \
    --suite /home/xthintain/gitRepo/waw/docx/fixtures/conformance/auth-parity.json \
    --report /home/xthintain/gitRepo/waw/rust/target/conformance/auth-parity-report.json
  bash scripts/rust-conformance/run.sh --run \
    --baseline http://127.0.0.1:13004 --candidate http://127.0.0.1:13000 \
    --suite /home/xthintain/gitRepo/waw/docx/fixtures/conformance/gateway-auth-parity.json \
    --report /home/xthintain/gitRepo/waw/rust/target/conformance/gateway-auth-parity-report.json
  ```
- **P1-DEV-01（MEDIUM，OAuth HTTP deviation）**：Node `GET /auth/oauth/:provider` 实际返回 `200 {"message":"unexpected: <provider>","provider":...}`，因为 controller 未 `await` 异步 `oauthLogin()`；Rust 返回诚实的 `未配置` / `策略待接入` 消息。两者都不签发 token。当前 conformance suite **不包含 OAuth**，切换前需决定「保留 Rust 诚实消息」或「镜像 Node 的 unhandled-promise 行为」；前者更正确，后者才是逐字 parity。未改任何一侧。
- 未完成：gateway `/agent` 真实 WS 对拍需要 Node agent-service `:13001` 与 Rust agent（Phase 3）；本轮仅验证 T005 的字节透明单测。auth/gateway 的 systemd 双栈与流量切换未执行（需用户明确“部署”）。

## Phase 2 Data/Session Progress

- `waw-db/src/memory.rs`：冻结 Node `waw_session_memory` 的 checkpoint 封装（`_wawGoalStore` / `_wawPlanStore`）、`decodeCheckpointFromPg` / `encodeCheckpointForPg`、snapshot richness 选择规则，以及 `SessionMemoryService` 的 PG 读写（写时按 session owner 对齐 `userId`，strict 模式缺 session 报错）。
- 单元测试：`cargo test -p waw-db --lib memory` → **7 passed**。
- 真实 DB：在嵌入式 PostgreSQL 上跑隔离 schema 的 `db_roundtrip` → **3/3 passed**（含 `session_memory_snapshot_roundtrip`，验证 checkpoint/goal/plan 写入与读回、purge、cascade）。
- 边界：PG 持久化腿已冻结；L1 / 300 ms 防抖 / idle sweep / Redis L2 已实现，但本机没有 Redis 服务，`RedisSnapshotCache` 尚未做真实 Redis 往返（仅 key/TTL/JSON 形状单测）。
- `waw-runtime::memory`：`ConversationMemory` 实现 Node 的 L1 进程缓存、300 ms 防抖刷 PG、checkpoint/goal/plan 立即刷写、`hydrate` 的 richer-snapshot 规则、`sweep_idle` 与 `purge`。`SnapshotStore` / `SnapshotCache` 两个端口让 PG/Redis/测试替身可替换；无 Tokio runtime 时只更新 L1，需显式 `flush_now`。普通变更立即写 L2、防抖写 PG，checkpoint 等恢复状态立即 flush；`DbSessionStore` 走该缓存层。`cargo test -p waw-runtime` → **13 passed**。
- `waw-runtime::redis_cache`：`RedisSnapshotCache` 使用精确 key `waw:mem:<userId>:<sessionId>`、7 天 TTL、camelCase 快照 JSON；连接失败返回 `CacheError` 由上层降级，不阻塞 run。
- `waw-runtime::tools`：`WawToolsExecutor` 把 `waw_agent::ToolExecutor` 接到 `waw-tools` sidecar；`definitions_from_catalog` 从冻结的 121 项目录按 `hello.tools` 过滤出可执行定义；`Cancellation` 通过 25 ms 轮询桥接到 sidecar token；非 sidecar 工具在 spawn 前直接返回 `not available in the native sidecar`。真实二进制 smoke：`WAW_TOOLS_BIN=… cargo test -p waw-runtime --test sidecar_smoke -- --ignored` → **1 passed**（`hello` 39 项 + `misc::echo` 往返）。

## Phase 3 Agent-Service HTTP Progress

- 新增 `rust/crates/waw-agent-service`（axum + `waw-auth` HS256 + `waw-db` + `waw-runtime`）；启动时执行 `current_schema()` / `assert_waw_schema()`，加载 Agent 工具面后监听 `PORT`（默认 3001）。
- 已实现：`GET /health`、`GET /tools`、`GET /tools/catalog`、`GET /agents`、`GET /sessions`、`POST /sessions`、`GET /sessions/running`、`PATCH /sessions/:id`、`POST /sessions/:id/archive`、`POST /sessions/:id/unarchive`、`GET /sessions/:id/context`、`DELETE /sessions/:id`、`DELETE /sessions`。JWT 校验、Nest 错误信封 `{statusCode,message,requestId}`、request-id 透传、创建/归档 201、删除 204、上下文 token 估算（CJK 1 token、其余 4 字符/token）与 Node 对齐。
- **工具面口径**：Node agent-service 实际注册 79 项（registration order），不是 TUI 的 121 项目录。新增冻结 fixture `docx/fixtures/contracts/agent-service-tools.json`（79 项，含 `pluginId` / `pluginName` / `category` / `usage` / `source` 原样）；`GET /tools` 与 `/tools/catalog` 在真实 Node/Rust 双进程下与 Node 输出 **JSON 深度相等**（79/79）。121 项目录继续只服务共享内核与 sidecar 执行面。
- `GET /agents` 读取 `waw_llm_hub_settings.activeModelId` → `waw_llm_models` → `waw_llm_providers`，返回 Node 同款 `name` / `model`；同库实测与 Node 输出 **JSON 深度相等**。
- 真实 DB smoke（嵌入式 PostgreSQL，Node auth `:13003` 签发 token、Rust service `:13010`、Node agent-service `:13001`）：`/health` 200；`/tools` 79 项；`POST /sessions` → **201** 并写入 `waw_sessions`（含默认 `workspaceId`，`reasoningEffort` 与 Node 一样回 `off`）；`PATCH`、`archive`/`unarchive`、`GET /sessions/:id/context`、`GET /sessions/running` 与 Node 同库实测字段/状态码一致（archive 201，context `{usedTokens:1,limitTokens:128000,thresholdTokens:600}`，running 返回最近 30 分钟 `done`/`interrupted`）；`DELETE /sessions/:id` → **204** 并触发 `ConversationMemory::purge`。
- **`/agent` WebSocket 已落地**（`src/ws.rs`）：`GET /agent?token=…` 用 HS256 校验后升级；`run` / `sync` / `interrupt` / `hitl_response` 四条主链路在真实 DB + 假 LLM 下跑通。`run` 返回 `run_started{limitTokens,thresholdTokens}`，`sync` 返回与 Node 同形的 `memory_sync{messages,checkpoint,sessionMeta,hasMoreOlder,totalCount,goal,plan,activeRun}`；`sessionMeta` 已补齐 `activeModelId`/`reasoningEffort`/`defaultReasoningEffort`/`supportedReasoningEfforts`/`workspaceName`/`primaryRoot`/`writableRoots`/`usedTokens`/`limitTokens`/`thresholdTokens`/`compressed`，与 Node 实测字段逐项一致。
- **run 事件与上下文用量**：`ContextSink` 在 `run_started` 后、每次非 `session` 工具调用/结果后、收尾前发 `context_stats`。冻结 Node 估算口径为「用户/助手文本按 UTF-16 + CJK，助手 `tool_calls` 序列化、工具结果 `content` 数组序列化」，实测 `misc::echo` 单轮双端完全一致：`3 → 3 → 32 → 42 → 45`。`interrupt` 发 `interrupted{reason:"user_interrupt"}` + `run_ended{outcome:"interrupted"}`；HITL 发 `human_in_the_loop{prompt,callId,kind:"prompt",options:[{value,label}]}`，`hitl_response` 回复后 run 收尾。
- **UI 消息落库修复**：`DbSessionStore::save_messages` 原来只写 `llmMessages`，导致 `sync` 的 `messages` 永远为空；现按 `skip(previous.len())` 增量把新增 user/assistant 文本写入 `uiMessages`（user 文本从 `LlmUserContent` 抽取，assistant 仅非空），实测重连可拿回完整对话。
- **system prompt 已对齐**：`src/prompts.rs` 冻结 Node 的静态段（Agent base + body layout + stage method + memory/project rules + tool-calling 硬规则），并按 79 项 surface 动态生成「内置工具使用帮助 / 名目录」，加载随包技能书索引、扩展目录空态、执行工作区（含 `allowCustomCwd` 策略）、AGENTS.md/CLAUDE.md（含全局回退标记）与会话标题提醒。以同一 session/工作区在 Node 与 Rust 各跑一次，抓取发给上游的 `system` 文本：**42,601 字节逐字节相同**。
- **断线重连已验证**：第二个 socket 发 `sync` 时，`sync_session` 先 `attach_and_snapshot` 换新 sink，并用 `BufferedSink` 把过程中到达的事件缓存；等 `memory_sync`（含 `activeRun{requestId,startedAt,text,blocks}`）写出后再回放，实测长流 run 在 `tok0` 后 sync 能拿回 `activeRun.text="tok0 tok1 "`，事件不会抢在快照前到达。旧 socket 断开后 run 继续，`interrupt` 仍可终止。
- 测试：`cargo test -p waw-agent-service` → **32 passed**；`cargo clippy -p waw-agent-service --all-targets -- -D warnings` 0；`cargo test -p waw-runtime -p waw-contracts -p waw-agent-service` 全绿。Node/Rust 双进程实测：`/agent` 的 `sync` 空会话/有工具轮次均与 Node 字段一致，`run` 的工具调用、工具结果、token、`context_stats`（3/3/32/42/45）与 `done` 事件逐帧同序同形。
- **会话定时任务读取**：已实现 `GET /sessions/:id/schedules` → `{schedules:[]}`（与 Node 空表同形）与 `DELETE /sessions/:id/schedules/:jobId`（无调度器时按 Node 返回 404 `schedule not found`）；`cmd::scheduler` 的进程内登记尚未移植，故当前只会是空表。
- **宿主工具已接入 11 项**：`session::set_title`（`HostTools` 直接改会话标题，标题归一化/40 字截断/默认标题拒绝与 Node 同口径）、`shell::exec`（POSIX sh、超时/取消/1 MiB 输出截断、cwd 限制在 primary/额外 roots，`shellPolicy.blacklist` + POSIX 破坏性规则在启动前拦截；HITL 越权审批尚未接入，命中即拒绝）、`llm::list_models`（直接读 `LlmHubRepository`，返回 `activeModelId` / `count` / `models[{id,modelId,label,providerId,providerName,active}]`，`to_string_pretty` 两空格与 Node 同形；实测 fake provider 调用后 tool_result 正是该结构）、`tool::search` / `tool::load`（扩展工具面无扩展时：search 返回 `{query,count:0,hits:[]}`，load 对内建与未知名字按 Node 分别回 skipped 原因并 `isError:true`；两者都不把内建工具当可加载项）与 `session::search_context`（`search_context.rs` 逐项移植 `conversation-context-search.service.ts`：scope/session/archived/source/ui|llm/roles/matchMode/exclude/since/until/limit/maxSessions、`[workflow:*]` 噪声过滤、10×词命中+20×短语+5×标题评分、UTF-16 `length`/320 字截断、按分数与 createdAt 倒序；实测 `query:"shell done", scope:"all", limit:3` 返回 `sessionsScanned:34 / messagesScanned:170 / count:3`，三条命中均来自 ui、分数 40，文本与标题正确）与 `cmd::plan::get`（新增 `plan.rs`：读 `.waw/plans/<session>.json`，兼容旧 `sessions/<id>.json` 指针布局；按 `mustTodos`（mustComplete 且无子项）、`currentTodo`（in_progress）、`stage` 回退表与 `waw-stage-*` 技能 id 生成 Node 同形摘要。实测摘要 `mustCompleteProgress:"1/3"`、currentTodo `t2/implement/waw-stage-implement`；`sync` 的 `plan` 也返回完整 `SessionPlan`）、`cmd::plan::update_todo` / `delete_todo` / `update` / `clear`（按 `plan-core` 的 `updateTodo`/`deleteTodo`/`setPlanStatus` 移植：唯一 current 叶子、完成自动推进、分组状态由子项 rollup、删分组级联、`done` 前拦截未关闭 must todo；持久化写 canonical + `planDir/{meta,todos}.json`，`clear` 写 `cleared` 墓碑并清 pointer。E2E 用单步假 provider 实测：`t2 completed` → `2/3`，`done` 被拒（`openTodos:[t3]`），`t3 completed` → `3/3`，`done` 返回 `ended:true`，`clear` 返回 `cleared:true` 且文件状态 `cleared`）。`HostTools.definitions()` 现在返回完整 79 项面，模型实际收到的 `tools[]` 与 Node 同数（实测 fake provider 两轮都是 79）。
- **浏览器端到端已跑通**：Rust gateway `:13011` → Rust auth → Rust agent-service `:13010` + 假 provider，真实 Chromium 登录后侧栏显示工作区/27 条会话、模型选择器显示 `stub-model`、上下文栏 `98 / 128k`；在**未预建会话**的输入框直接发送，服务端按 Node `handleRun` 语义用 `sessionId:"new"` 自动建会话（`CreateSessionInput` + 默认工作区），前端收到首帧 `tool_call{session}` 后把可见会话从 `new` 切到真实 id，`shell::exec` 卡片显示「完成 27ms」，消息落库后侧栏会话数从 27 变 28。
- **为 UI 补齐的 HTTP 面**：`GET/PUT /settings`（与 Node 同形 `workspaceRoot` / `shell{whitelist,blacklist,allowCustomCwd}` / `shellProxy` / `updatedAt`，PUT 按字段合并、默认黑名单与 Node 相同）、`GET /workspaces`（真实 project 表 + `ensure_default_workspace`）、`GET /llm-hub`（providers/models/activeModelId，API key 只回 `hasApiKey` + 末四位掩码）、`GET /remote-targets` 与 `GET /plugin-hub`/`POST /plugin-hub/refresh-slots`（当前空表，等 remote/plugin 域迁移）、`POST /client-logs`（公开 204，与 Node `@Public` 一致）。workspace 的 `POST/PATCH/DELETE /workspaces(/:id)`、`POST /workspaces/:id/sessions`、`GET /workspaces/browse` 与 `POST /workspaces/directories`（含 `git init`）也已实现；llm-hub 的安装/探活、plugin/remote 的写接口仍未移植。
- **运行中排队消息（`queue`）已实现**：`waw-agent/src/action_queue.rs` 复刻 Node `ActionQueue` 的用户侧语义（1-based seq、批量取出、`[排队请求 n]` 合并文与附件行、优先级提示），WS 在活跃 run 的队列上 `push_user` 并回 `queued{sessionId,seq,text}`；无活跃 run 时与 Node 同文报错「当前无运行中的对话，请直接发送」。run loop 在下一轮 LLM 前把整批消息与 `QUEUED_INPUT_PRIORITY_REMINDER` 追加到历史并落盘。实测：run 中入队 `queued follow-up` + `note.txt` → `queued seq:1` → 完成后 `sync` 消息里出现合并后的 `[排队请求 1]` 与 `[附件: note.txt]`。
- **上下文压缩（抽取式）已接入 run loop**：`waw-agent/src/compaction.rs` 按 Node `context-compressor.ts` 逐条移植（CJK token 估算、`COMPACT_CLIP` 头尾保留、摘要透传、10% 窗口预算夹 600–10k、90% 硬上限推进切分、摘要超限时按 25% 窗口头尾截断）。run 在每轮 LLM 调用前检查，超窗口 90% 时发 `context_stats{compressing:true,blocking:true,reason:"hard-limit"}` → 压缩并落盘 → 发 `compressed` 终态与 Node 同文 `notice`，整轮只尝试一次。压缩边界重注入 AGENTS.md 与工具目录/MCP 规则 `<system-reminder>`。**未移植的是「模型写的摘要」**（`model-context-compressor` / `applyModelSummary`），当前只走抽取式兜底。端到端验证：把模型窗口临时调成 1000、用假 provider 连续产出 6 KB 工具结果，第三轮 run 里真实收到 `context_stats{compressing:true,blocking:true,reason:"hard-limit"}` → `context_stats{compressing:false,blocking:false,compressed:true}` → `notice`「上下文已达窗口 90%，已压缩（4781 → 6208 tokens），本轮继续。」并继续输出 `token`/`done`；验证后已把窗口恢复 128000。
- **`resume` / `history_load` 已实现**（Node `agent-gateway-resume.ts` / `agent-gateway-control.ts` / `slim-ui-messages.ts` 逐项移植）：
  - `history_load`（`src/history.rs`）：`{sessionId, beforeMessageId, limit?}` → `history_page{sessionId, messages, hasMoreOlder, beforeMessageId}`。`resolveHistoryWindow` 缺省 40、夹 `1..=500`；锚点缺失或在索引 0 时回空页；`slimUiMessagesForWire` 按 2000 字符共享预算截断（超限补 `\n…(truncated)`，空内容回 `…(truncated)`，JSON part 按序列化长度计），JS UTF-16 `length`/`slice` 口径（CJK 1 单元，不劈开代理对）；无活跃 run 时先 `finalizeStaleInProgress` 把 streaming thinking 定稿为 done、running 工具置 error 并冻结结果文案。
  - `sync` 同时对齐 `prepareUiMessagesForWire`：按 payload `limit`（缺省 60，夹 `1..=500`）下发最近窗口并同样瘦身，`hasMoreOlder`/`totalCount` 由窗口计算。
  - `resume`（`src/resume.rs`）：解析 checkpoint（`requestId/status/messages/partialAssistantText/pendingHitl`，未知字段忽略）。先 `hydrate` 再取 checkpoint（Node 不 hydrate；这是扩大可恢复窗口的安全修正）。显式 `modelId` 走 `resolveRunModelRef`（Hub id → modelId/label，歧义优先 active），找不到报「模型不存在：X。请在模型选择器中重新选择。」，会话绑定失效回退 Hub active 并 warn；`resolveReasoningEffort`（run → session → model 默认 → off）并把 `persistMeta` 的 `activeModelId`/`reasoningEffort` 写回会话。
  - awaiting_hitl：重发 `tool_call{tool:"session",args:{sessionId,requestId,resumable:true}}` 与 `human_in_the_loop`（prompt/callId/kind/shell/workspace/plan/present，无 options），等待 gateway 持有的 `resume_hitl` map（等价 Node `pendingHtl`，带 userId 校验）；`hitl_response` 在 registry 返 `NotFound` 后回落该 map，`interrupt` 以空响应唤醒等待（Node 会永久悬挂）且保留 checkpoint；收到回复后广播 `hitl_resolved`、向 LLM messages 追加 `{role:"tool"}`、UI 追加 `→ response`、清 checkpoint，以原 requestId 续跑。
  - interrupted：有 `partialAssistantText` 时向 LLM messages 追加 assistant，UI 追加 `${partial}\n[已中断，续跑中…]`；清 checkpoint；追加 `[系统] 上次生成被中断，请基于已有上下文继续完成回答。`（LLM 为 user、UI 为 system），以原 requestId 续跑；其它状态回 `checkpoint status not resumable: <status>`。
  - 续跑复用新抽出的 `run_entry::spawn_session_run`（原 `ws.rs` 的 start_run 主体下沉，`ws.rs` 由 907 行降到 581 行）；启动前 `setLlmMessages` 冻结续跑历史，使 `DbSessionStore::save_messages` 的增量 UI 追加不重复写用户可见消息。`resume` 在独立 task 执行，避免等待 HITL 阻塞同一 socket 的 `hitl_response`/`interrupt`。
  - 已知差异：`presentArtifactStore.scheduleDrop(callId)` 未移植（Rust 无 present 存储）；续跑未做附件 OCR enrich；核心在 run 正常结束时仍不清 checkpoint（Node done 时 clear），完成后 `resume` 会回 `checkpoint status not resumable: running` 而非 `no resumable checkpoint`（`memory_sync` 对两者都不下发 summary）。
  - `partialAssistantText` 现在取「当前轮未提交文本」：`Attempt::Cancelled`/`TurnEnd::Cancelled`/`EndState::Interrupted` 携带该轮 streamed text（Node `onPartialText` 口径，而不是整轮 run 的累计文本），重试已撤回的文本不计；新增集成测试验证两段 token 中只保存被中断轮的那一段且不重复进 `messages`。
  - 测试新增 14 条（checkpoint 编解码与 partial text、中断轮 partial 选择、finalize 半截草稿、history 窗口/分页/截断/UTF-16、模型引用解析、resume checkpoint 解析）；`cargo test -p waw-agent -p waw-runtime -p waw-agent-service` 全绿（waw-agent 31+14、waw-runtime 7+13、agent-service 43），`cargo clippy --workspace --all-targets -- -D warnings` 与 `cargo fmt --all --check` 0 告警。
- 尚未实现：`goal_control` / `plan_control`（当前回 `notice` 占位）、模型摘要式压缩、真实 LLM provider 端到端；`resume` / `history_load` 目前只有单元与契约层验证，**尚未做 Node/Rust 双进程（真实 WS）对拍**；`/tools` 的 79 项中 50 项可执行（sidecar 39 + 宿主 11），其余 29 项（plan 创建、goal 变更、ui、workspace、plugin、workflow、scheduler、subagent、browser_use、shell 注册等）仍会诚实报不可用。因此 Node agent-service 仍是唯一 79 项工具全可用的服务，Rust 侧已能完成真实对话/建会话/shell，但**未切换流量、未部署**。
