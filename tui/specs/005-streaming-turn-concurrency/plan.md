# Implementation Plan: streaming-turn-concurrency

**Feature**: 005-streaming-turn-concurrency | **Spec**: `specs/005-streaming-turn-concurrency/spec.md`
**Status**: Draft | **Created**: 2026-11-06

## Summary

把用户并发额度的计量对象从「HTTP 请求占用的会话席位」改为「正在被上游生成的推理轮次」。核心改动只有一句话：**等待工具回调的会话不再占用额度**，生成结束即释放，续写作为新一轮重新参与准入。

## Technical Context

- Language / runtime: Rust（edition 2021），tokio + axum + rama，`sqlx` + PostgreSQL。
- 相关 crate：`observation-core`（计数器本体）、`inference-core`（准入与代理调用点）、`audit-core`（并发视图）。
- 主要依赖：`uuid`、`tokio::sync::Notify`、`std::sync::Mutex`、`async-stream`。
- 存储：无新增持久化。计数仍是进程内存态（`Arc<Mutex<TrackerInner>>`）。
- 测试方式：`cargo test -p observation-core user_concurrency`（单测）+ `scripts/smoke_user_connection_concurrency*.py`（真实线上/本地冒烟）。
- 目标平台：单副本平台进程（多副本时上限 = 副本数 × 每用户额度，本次不变）。
- 规模：受控路由 1 条（线上 `deepseek-v41-flash-1m`），并发用户数十级，等待队列数十级。
- 性能约束：所有改动都在已有 Mutex 临界区内，不得引入 await 持锁；单次操作保持 O(活跃桶 + 排队长度)。

## Constitution Check

仓库 `.specify/memory/constitution.md` 仍是模板占位符；以 `AGENTS.md` 为事实上的宪法。逐条对照：

- 「高内聚低耦合，按职责分层」→ 通过：改动集中在 `observation-core::user_concurrency*`，`inference-core` 只调整调用时序，`audit-core` 只调整读模型。
- 「单文件 ≤ 1000 行」→ 通过：`user_concurrency.rs` 现 741 行，本次以删减 + 拆分 `user_concurrency_inflight.rs` 为限，目标 ≤ 800 行。
- 「禁止废弃依赖/旧方法」→ 不引入新依赖，不新增迁移脚本。
- 「平台业务配置必须落库，不得只靠 env」→ 通过：额度来源沿用 `admin_users.concurrency_limit` 与 `system_user_connection_concurrency_settings`，本次不改配置模型。
- 「修复运行态问题必须先重放真实证据」→ 通过：已在上一次核查中留证（线上快照、429 全部为 600s 排队超时、parked=5/waiting>0 的典型形态）。
- 「前端改动需用户确认才能提交」→ 本次预计只改并发视图字段展示，若动前端则单独汇报、不自动 commit。
- 「每次改完必须 cargo check / npm run build 通过」→ 纳入 verify todo。
- 无 Complexity Tracking 违背项。

## Phase 0 研究结论

### R1 · 各入口「生成开始/结束」的可挂载点在哪？

- 结论：托管流式与转发流式都在 `proxy_managed_hosted.rs` / `proxy_forward_hosted.rs` 的 `async_stream::stream!` 内驱动上游；非流式在 `run_hosted_json_loop` 完成整轮。准入在 `user_concurrency_admit.rs` 的 `start_api_key_live_activity_waiting_with_payload` / `begin_api_key_live_activity_with_payload`。
- 依据：两处 `park_for_continuation` 调用点都紧邻 `turn.stop_reason == "tool_use"`，说明代理层已能准确判定「本轮生成结束」。

### R2 · 现在为什么会被 parked 饿死？

- 结论：`pick_best_waiter` 用 `personal = active.len() + parked.len()` 判定是否可放行，`parked` 因此挤占了额度。
- 依据：`backend/crates/observation-core/src/user_concurrency_wave.rs:64`。

### R3 · 续写复用 presently 怎么工作，改口径后还要不要？

- 结论：`adopt_locked` 用 `holds_by_key` 把续写绑定到原 slot，避免重复占位。改口径后 parked 不占位，续写**不再需要靠 adopt 换取额度**；键集合降级为会话归属/审计用途，adopt 仍保留但不参与额度判定。
- 依据：`user_concurrency_hold.rs:120` `adopt_locked`、`user_concurrency.rs` `begin_conversation`。

### R4 · 观测字段怎么兼容？

- 结论：保留 `active`/`parked` 字段名；`active` 语义变为「在途轮次」，`parked` 变为「等回调会话数（不参与上限）」，新增 `in_flight`。前端并发页若展示 parked 需改文案为「等回调会话」，不改交互。

### R5 · 断连/取消怎么释放？

- 结论：`UserConcurrencyGuard::drop` 已经是所有权释放点；改为不 park 后，drop 直接释放计数，天然满足「5 秒内释放」，不再依赖 `PARKED_SEAT_TTL` 兜底。
- 依据：`user_concurrency.rs` `impl Drop for UserConcurrencyGuard`。

## Phase 1 设计

### 数据模型（内存态，`observation-core`）

- `OwnerState.active: HashMap<String, ()>` → 重命名为语义上的 in-flight 集合：每个元素 = 一条正在被上游生成的轮次（`request_id`）。
- `OwnerState.parked: HashMap<String, Instant>` → 继续存在，但**不参与任何额度判定**；仅用于观测与 30 分钟清理。
- `TrackerInner.holds_by_key` / `holds_by_slot`：保留，键→slot 映射用于续写归属；不参与放行。
- 额度判定：`personal = state.active.len()`（唯一改动点，位于 `pick_best_waiter`）。
- `widen_ungated_buckets_locked`：`occupied = active.len() + waiting.len()`（去掉 parked）。

### 状态迁移

```
到达 → waiting（排队）
  ↑ 可放行条件：active < limit
放行 → active（在途，计入额度）
生成结束（完成/截断/工具调用/出错） → 释放 active
  └─ 若是工具调用/非终态停止：写入 holds_by_key，parked 记录一条（不占额度）
续写到达 → 作为新一轮走「到达」流程；命中 holds_by_key 仅用于归属
断连/取消 → drop 释放 active
```

### 契约：`GET /api/v1/audit/user-connection-concurrency`

字段变更（只增不改名）：

| 字段                                                            | 改动                                                 |
| --------------------------------------------------------------- | ---------------------------------------------------- |
| `active`                                                        | 语义改为「在途轮次」，值为 `OwnerState.active.len()` |
| `parked`                                                        | 语义改为「等回调会话数」，不参与上限                 |
| `in_flight`                                                     | 新增，与 `active` 同值，供新脚本使用                 |
| `concurrency_limit` / `waiting` / `peak_*` / `network_inflight` | 不变                                                 |

额度判定口径：`in_flight < concurrency_limit` 才可放行。

### 目录落点（真实路径）

- `backend/crates/observation-core/src/user_concurrency.rs`：额度判定、guard 生命周期、snapshot。
- `backend/crates/observation-core/src/user_concurrency_hold.rs`：去掉「停车即占位」，保留键注册与 TTL 清理。
- `backend/crates/observation-core/src/user_concurrency_wave.rs`：`pick_best_waiter` 判定改为只看 active。
- `backend/crates/observation-core/src/user_concurrency_tests.rs`：新增「parked 不占额度」「续写不被自身阻塞」用例。
- `backend/crates/inference-core/src/service_handlers/conversation_slot.rs`：停放仅登记键，不再延长占位。
- `backend/crates/inference-core/src/service_handlers/proxy_managed_hosted.rs`、`proxy_forward_hosted.rs`：生成结束处显式释放。
- `backend/crates/audit-core/src/audit_handlers/user_connection_concurrency.rs`：输出 `in_flight`。
- `scripts/smoke_user_concurrency_inflight.py`（新增）：验证 SC-001/SC-002/SC-003。

### 明确不做的

- 不引入跨副本共享计数。
- 不引入续写预留额度或优先队列。
- 不改排队上限（10 分钟）、保活节奏（2 秒）、429/SSE error 形态。
- 不改额度配置模型与前端交互。

## 验证策略

- 单测：`cargo test -p observation-core`，覆盖 parked 不占额度、续写直接可放行、断连即释放。
- 真实冒烟：`scripts/smoke_user_connection_concurrency.py`（既有）+ 新增 inflight 脚本。
- 线上复核：`/api/v1/audit/user-connection-concurrency` 断言 `active + 0 ≤ limit` 且 `in_flight == active`；`request_logs` 中 429 全部为 600s 排队超时。
