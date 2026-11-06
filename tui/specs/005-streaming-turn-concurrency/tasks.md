## (前言)

# Tasks: streaming-turn-concurrency

**Feature**: 005-streaming-turn-concurrency
**Input**: `specs/005-streaming-turn-concurrency/spec.md`、`plan.md`
**任务总数**: 19（按用户故事分组，P1 优先；T019 由 analyze 阶段补入）

## Phase 1 · Setup

- [ ] T001 在 `backend/crates/observation-core/src/user_concurrency.rs` 增加模块内文档注释，明确「在途轮次 = 已向上游发出生成请求、尚未读完响应」的口径，标注 `active` 语义变更（对应 FR-001）
- [ ] T002 [P] 在 `backend/crates/observation-core/src/user_concurrency_tests.rs` 补测试脚手架：一个可断言 `(in_flight, parked, waiting)` 三元组的辅助函数，替换现有 `row()` 的双元组断言准备（依赖 T001）

## Phase 2 · Foundational（所有故事共用，先做完再开故事）

- [ ] T003 改 `backend/crates/observation-core/src/user_concurrency_wave.rs` 的 `pick_best_waiter`：`personal` 只由 `state.active.len()` 组成，去掉 `+ state.parked.len()`（FR-003、FR-014）
- [ ] T004 改 `backend/crates/observation-core/src/user_concurrency.rs` 的 `widen_ungated_buckets_locked`：`occupied = active.len() + waiting.len()`，不含 parked（FR-003）
- [ ] T005 在 `backend/crates/observation-core/src/user_concurrency.rs` 的 `wave_snapshot` 中把 `parked` 统计改为「不参与上限的独立计数」，并在 `UserConnectionConcurrencyItem` 上新增 `in_flight: i64` 字段（FR-014）
- [ ] T006 在 `backend/crates/observation-core/src/user_concurrency_hold.rs` 明确 `park_keys_locked` / `expire_parked_locked` 的职责收敛为「键登记 + TTL 清理」，删除任何以 parked 参与额度的注释与残留分支（FR-003、FR-016）
- [ ] T007 在 `backend/crates/audit-core/src/audit_handlers/user_connection_concurrency.rs` 的 `UserConnectionConcurrencyItem` 与装配逻辑中输出 `in_flight`（与 `active` 同值），`parked` 语义改为「等回调会话数」（FR-014）

**Checkpoint A**：`cargo test -p observation-core user_concurrency` 通过；`cargo check -p audit-core` 通过；`wave_snapshot` 在「5 parked + 0 active + limit 5」下允许新请求立即放行。

## Phase 3 · [US1] 并发只数在途推理轮次（P1，🎯 MVP）

- [ ] T008 [US1] 在 `backend/crates/observation-core/src/user_concurrency_tests.rs` 新增用例 `parked_seats_do_not_consume_quota`：limit=5，构造 0 active + 5 parked，断言 `acquire_model_user` 立即 `Ready`（SC-002，依赖 T003）
- [ ] T009 [US1] 在同文件新增用例 `in_flight_hits_limit_then_queues`：填满 5 个 active，第 6 个进入 `Queued`，且 6 号在 active 释放后按到达顺序放行（SC-001，依赖 T003）
- [ ] T010 [US1] 在 `backend/crates/inference-core/src/service_handlers/conversation_slot.rs` 保持 `park_for_continuation` 只在「本轮生成已结束」路径调用，补注释说明停放不再延长额度占用（FR-003，依赖 T006）

**Checkpoint B**：单用户 5 个等回调会话 + 新请求 → 立即生成；5 个在途 + 第 6 个 → 排队且保活。即 US1 可独立演示。

## Phase 4 · [US2] 工具续写接回会话且不被饿死（P1）

- [ ] T011 [US2] 在 `backend/crates/observation-core/src/user_concurrency_tests.rs` 新增用例 `continuation_after_five_parked_gets_seat`：5 个会话全部 parked、在途为 0，依次回传 5 个工具结果，断言 5 段续写全部 `Ready`、无一 `Queued`；**同时反向断言**：在途已达 limit 时新的续写必须 `Queued`，不得直接插入 active（SC-003、SC-001、FR-018，依赖 T008）
- [ ] T012 [US2] 在同文件新增用例 `duplicate_continuation_key_counts_once`：同一续写键重放两次，断言 `in_flight` 增量最多 1（SC-007、FR-007，依赖 T011）
- [ ] T013 [US2] 在 `backend/crates/inference-core/src/service_handlers/user_concurrency_admit.rs` 复核 `begin_api_key_live_activity_with_payload` / `start_api_key_live_activity_waiting_with_payload`：续写键仍传入但不改变准入顺序，补注释（FR-006，依赖 T003）
- [ ] T019 [US2] 在 `backend/crates/observation-core/src/user_concurrency_hold.rs` 的 `adopt_locked` 增加额度复查：仅当 `state.active.len() < state.configured_limit` 时才把命中键的槽迁移到 `new_request_id`；否则返回 `AdoptLock::Miss`，由 `begin_conversation` 落到正常排队路径（FR-018、FR-006、SC-001，依赖 T003、T011）

**Checkpoint C**：agent 工具链 5 轮 + 5 次回调全通，无 429；在途已满时续写正确排队而非越额占用，即 US2 可独立演示。

## Phase 5 · [US3] 运营看到在途与连接两个数（P2）

- [ ] T014 [US3] 在 `admin-console/src/routes/` 下并发页面把 `parked` 的文案改为「等回调会话」，并展示 `in_flight`（FR-014，依赖 T007）
- [ ] T015 [US3] 检查 `admin-console/src/routeTree.gen.ts` 是否需同步注册；若并发页为既有页面仅改字段展示则记录「无需变更」的核对结论（AGENTS.md 前端硬规则）

**Checkpoint D**：并发页能区分「在途 1 / 等回调 4」，且额度判定以在途为准，即 US3 可独立演示。

## Phase 6 · [US4] 排队与超时语义不变（P3）

- [ ] T016 [US4] 在 `backend/crates/inference-core/src/service_handlers/user_concurrency_admit.rs` 复核 `stream_after_user_slot` 的保活节奏（2 秒）与释放路径未受改动影响，补注释锚定 SC-005（依赖 T013）
- [ ] T017 [US4] 在 `backend/crates/observation-core/src/user_concurrency_tests.rs` 新增用例 `disconnect_releases_in_flight_immediately`：guard drop 后 `in_flight` 立刻回落为 0，不依赖 30 分钟 TTL（SC-004、FR-015，依赖 T003）

**Checkpoint E**：既有 `scripts/smoke_user_connection_concurrency.py` 与新 `scripts/smoke_user_concurrency_inflight.py` 均通过，出错形态与 429 阈值未变。

## Phase 7 · 收口验证

- [ ] T018 串行执行 `cargo check`（`backend/`）、`cargo test -p observation-core`、`npm run build`（`admin-console/`），并在真实线上用 `GET /api/v1/audit/user-connection-concurrency` 断言 `in_flight == active`、`in_flight ≤ concurrency_limit`；核对近 30 分钟 429 仍全部为 600s 排队超时（SC-001、SC-005、SC-006）

## 需求覆盖对照

- FR-001 / FR-005 → T001、T007、T018
- FR-002 / FR-015 → T017
- FR-003 / FR-004 → T003、T004、T005、T006、T010
- FR-006 / FR-007 → T011、T012、T013、T019
- FR-008 / FR-009 / FR-010 → T009、T016
- FR-011 / FR-012 / FR-013 → T004、T013（沿用既有配置与按用户×模型计数，不新增改动）
- FR-014 → T005、T007、T014、T015
- FR-016 / FR-017 → T006、T018
- FR-018（任何准入路径都不得越额）→ T003、T019、T011 的反向断言
- SC-001 / SC-002 / SC-003 → T008、T009、T011、T019、T018
- SC-004 / SC-005 / SC-006 → T016、T017、T018
- SC-007 → T012
- SC-008（额度在线下调不打断在途）→ T003 已保证「只影响新请求」；T009 的放行顺序用例断言存量不受影响
- 前端提交约束（AGENTS.md：前端改动需用户确认后才提交）→ T014/T015 完成后单独汇报，不自动 commit（T018 只做后端 cargo 与线上断言，不代替该确认）

## 依赖与并行

- T002 依赖 T001；T008–T017 全部依赖 Phase 2 完成（T003–T007）。
- 标 [P] 的仅 T002，其余因共享 `user_concurrency_tests.rs` 或同文件而必须串行。
- 所有 `cargo` 命令必须串行执行，不得并行。

## Phase 4b · [US5] 准入点下移到推理 dispatch 前（P1，追加需求）

> 追加需求：信号量位置从「HTTP 请求入口」改为「真正发起推理之前」。
> 现状：`proxy_chat.rs:113` / `proxy_responses.rs:108` / `proxy_forward_chat.rs:157` 等入口一进来就 `begin_api_key_live_activity_with_payload`，然后才选目标、校验 Ready、改写 payload、dispatch。
> 前置约束：`proxy_forward.rs` 已 982 行（上限 1000），改动前先拆文件（T020）。

- [ ] T020 拆分 `backend/crates/inference-core/src/service_handlers/proxy_forward.rs`：把流式与非流式两条主流程抽到新文件 `proxy_forward_stream.rs` / `proxy_forward_json.rs`，`proxy_forward.rs` 保留入口与路由分派，拆分后每文件 ≤ 600 行（AGENTS.md 行数硬约束，依赖 T019）
- [ ] T021 [US5] 在 `backend/crates/inference-core/src/service_handlers/user_concurrency_admit.rs` 抽出「准入前后分离」的两个 API：`reserve_user_concurrency_owner(state, caller, route_name) -> OwnerSeatRequest`（只解析 owner/limit/model，不排队、不占位）与 `admit_user_concurrency_seat(state, seat_request, request_id, continuation_keys) -> Admission`（真正排队与占位）（FR-019，依赖 T020）
- [ ] T022 [US5] 在 `backend/crates/inference-core/src/service_handlers/proxy_chat.rs` 把 `begin_api_key_live_activity_with_payload` 从入口（当前 113 行附近）移到 `proxy_chat_after_admission` 内部、`acquire_scheduled_inference_target_with_prefix_cache` 与 `is_upstream_service_ready` 校验通过之后、`execute_upstream_request` 之前；排队期 SSE 保活改由 `stream_after_user_slot` 在「已选定目标」后接管（FR-019、FR-009，依赖 T021）
- [ ] T023 [US5] 在 `backend/crates/inference-core/src/service_handlers/proxy_responses.rs` 按 T022 同样模式位移准入（当前 108 行入口处 → 就绪校验后、dispatch 前）（FR-019，依赖 T021）
- [ ] T024 [US5] 在 `backend/crates/inference-core/src/service_handlers/proxy_forward_chat.rs`、`proxy_forward.rs`（拆分后的两个文件）、`proxy_forward_hosted.rs`、`proxy_managed_hosted.rs`、`proxy_anthropic.rs`、`proxy_audio.rs`、`proxy_images.rs`、`proxy_embeddings.rs`、`proxy_videos.rs`、`inference_realtime_handlers.rs` 逐一按 T022 模式位移准入；每个入口补一行注释标注「准入点 = dispatch 前」（FR-019、FR-021，依赖 T022、T023）
- [ ] T025 [US5] 在 `backend/crates/inference-core/src/service_handlers/user_concurrency_admit.rs` 补「放行后重校验目标」逻辑：`stream_after_user_slot` / 非流式放行路径进入前重新校验 `is_upstream_service_ready`，失效则走既有换目标重试且不重新排队，换不出目标按既有失败码结束并释放席位（FR-020，依赖 T022）
- [ ] T026 [US5] 在 `backend/crates/inference-core/src/service_handlers/tests.rs` 新增用例：`admission_happens_right_before_dispatch`（断言目标选择与 Ready 校验失败时不占席位、不产生排队）、`invalidated_target_after_admission_does_not_requeue`（放行后目标失效 → 换目标成功且席位不重复排队）（FR-019、FR-020，依赖 T025）

**Checkpoint F**：`/api/v1/audit/user-connection-concurrency` 的 `in_flight` 只反映真正在生成中的请求；构造「目标不存在 / 实例未 Ready」的请求，并发视图不出现排队与占位；排队请求在放行瞬间才计数。即 US5 可独立演示。
