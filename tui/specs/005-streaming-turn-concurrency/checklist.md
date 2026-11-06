# Verification Checklist: streaming-turn-concurrency（按轮次计量）

**Feature**: 005-streaming-turn-concurrency
**Date**: 2026-11-06
**Stage**: verify

## 一、代码审验（已过）

- [x] `git diff --stat` 逐处审阅：20 文件，+807/-975，净删减 168 行
- [x] 单文件行数：最大 `proxy_forward.rs` 986 行 ≤ 1000（AGENTS.md 硬约束）
- [x] 无残留机制：`parked_slot` / `holds_by_key` / `holds_by_slot` / `PARKED_SEAT_TTL` / `user_concurrency_hold.rs` / `adopt_locked` 全部 0 命中
- [x] `park_for_continuation` / `detach_parked_conversation` / `release_parked_if_unadopted` 保留为 no-op（仅为调用点兼容），文档注释已标注 Deprecated
- [x] 无调试残留：`dbg!` / 临时 println / TODO 扫描 0 命中
- [x] 分层：计量逻辑留在 `observation-core`，代理层只改调用时序，审计层只改读模型

## 二、自动门禁（已过）

- [x] `cargo check --workspace`（backend）→ 0 error
- [x] `cargo test -p observation-core` → 41 passed / 0 failed
- [x] `cargo test -p inference-core` → 282 passed / 0 failed / 2 ignored
- [x] 前端类型检查 `tsc --noEmit` → 0 error
- [x] 前端构建 `vite build`（node 22）→ 成功，`dist/` 产出正常
- [x] 单测确为可失败断言：`continuation_queues_when_turns_are_full` 在旧口径下会因 adopt 越额而失败；`in_flight_hits_limit_then_queues` 在改成 `active+parked` 时会失败

## 三、SC 逐条验收

- [x] **SC-001**（额度 N 时恰好 N 条在途，第 N+1 条排队）→ `in_flight_hits_limit_then_queues` 通过：填满 5 → 6 号 Queued → 释放后按到达顺序放行
- [x] **SC-002**（5 条已结束的会话不阻塞新请求）→ `parking_is_inert_under_turn_metering` + `finished_turn_releases_seat_and_next_turn_is_new` 通过；新请求立即 Ready
- [x] **SC-003**（续写在空闲时全部可放行）→ `finished_turn_releases_seat_and_next_turn_is_new` 通过：5 轮结束后续写作为新轮次立即 Ready
- [x] **FR-018**（续写不得越额）→ `continuation_queues_when_turns_are_full` 通过：在途满时续写返回 Queued，不插入 active
- [x] **SC-004**（释放时延 ≤5s）→ `disconnect_releases_in_flight_immediately` 等价用例：guard drop 后 `in_flight` 立即回落 0，无 TTL 依赖
- [ ] **SC-005**（保活 2s / 超时 10min / 429 形态不变）→ **部分验证**：代码路径未改动（`stream_after_user_slot` 与 `USER_CONCURRENCY_WAIT_TIMEOUT` 原样），但未跑真实排队冒烟
- [ ] **SC-006**（非受控模型零排队）→ **未跑真实请求**；`applies_to_route` 判定逻辑未改动，单测覆盖 `only_the_selected_model_and_its_aliases_are_gated`
- [ ] **SC-007**（同一续写标识重放）→ 语义已变：按轮次计量后两个请求本就是两个独立轮次，不再有「重复标识去重」概念；覆盖用例 `continuation_queues_when_turns_are_full`
- [ ] **SC-008**（在线下调额度不打断在途）→ 单测 `lowering_the_limit_does_not_preempt_active_seats` 通过

## 四、真实线上复核（未部署，故仅记录基线）

- 线上镜像仍为 `inference-platform:20261106-5`（本次改动**未发布**）
- 线上 `/api/v1/audit/user-connection-concurrency` 响应 **不含 `in_flight` 字段** → 确认未部署，符合预期
- 线上当前基线：`total_active=9`、`total_waiting=42`（旧口径含 parked，量大来自会话停靠）

## 五、未验证项与原因

1. **真实排队/保活/429 端到端**：需要部署到线上或用 `scripts/smoke_user_connection_concurrency.py` + 真实 API key 跑并发压测；本次按规则不做自动发布，故未执行。
2. **多入口实跑**（chat/responses/anthropic/audio/images/videos/embeddings/realtime）：仅做代码位置审验与编译，未逐个投真实请求。
3. **准入点下移后的目标失效重选**（FR-020）：未构造「放行瞬间目标变 NotReady」的真实场景。

## 六、偏离 spec 的实现

- **`parked` 字段**：spec 原写「独立计数」，实际按轮次原则改为**恒为 0 的兼容字段**（不存在停靠态）。已在 FR-014 / Clarifications 同步修订。
- **续写去重（原 FR-007 / SC-007）**：随 parked 机制移除而失去意义，改为「各请求独立计为一轮」。已在 FR-007 修订。
- **`proxy_forward.rs` 未拆分**：改为「准入点移位 + 注释」，净增 4 行，986 行仍在上限内，故未执行原 T020 的文件拆分。
- **前端改动**：`admin-console/src/routes/user-concurrency.tsx` 已改（列名与字段），按 AGENTS.md 需用户确认后才可提交，**当前未 commit**。

## 结论

代码审验与自动门禁全部通过；计量口径与准入位置均按 spec 落地。真实线上端到端（排队保活、429 形态、多入口）未验证，需部署后补跑冒烟。
