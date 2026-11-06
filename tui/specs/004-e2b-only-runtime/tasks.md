# Tasks: e2b-only-runtime

**Feature**: `004-e2b-only-runtime` | **Plan**: `specs/004-e2b-only-runtime/plan.md`
**目标环境**: preview。策略：**先切沙箱-only 上线（Phase 1-3），再删 VM 代码（Phase 4-6）**。

约定：`[P]` = 与其他任务不同文件且无依赖；`[USn]` 对应 spec 用户故事。

---

## Phase 1 — Setup（无依赖，可并行）

- [ ] T001 [P] 在 `backend/crates/ai-studio-services/src/services/sandbox_settings.rs` 的 `SandboxRuntimeConfig` 增加 `max_sandboxes_per_user: u32`（`serde(default = "default_max_sandboxes_per_user")`，缺省 1），同步改 `validate_config` 与 `Default`
- [ ] T002 [P] 在 `backend/scripts/` 新增 `smoke_e2b_only_runtime.py`：登录 preview → 建会话 → 发一条需要读文件的指令 → 断言首个工具调用落在沙箱工作区、无 VM 模板报错、会话 completed
- [ ] T003 [P] 在 `backend/scripts/` 新增 `smoke_e2b_dog_report.py`：复用 Dog Team 上报链路，断言 `dog_report` 读回 JSONL 成功且团队进入 completed（覆盖 SC-002）

---

## Phase 2 — Foundational（所有故事的前置，完成前不开工 US1/US2/US3）

- [ ] T004 在 `k8svm.rs` 的 `create_external_task_sandbox_row`（约 1750 行）把 `purpose` 从硬编码 `VmPurpose::ExternalTask` 改为入参 `purpose: VmPurpose`，`studioSource` 元数据同步取自入参；更新两个既有调用点（`allocate_external_task_sandbox_locked`、`create_external_task_sandbox_row` 的调用方）
- [ ] T005 在 `k8svm.rs` 新增 `ensure_user_sandbox(owner_user_id, conversation_id, name) -> AppResult<K8sVmModel>`：复用 `find_vm_by_conversation_for_user` 命中 `namespace='e2b'` 且 `sandbox_agent_responds` 则返回；否则 `allocate_user_sandbox` 创建（`purpose = VmPurpose::Internal`，`studioSource = "user-chat"`）。依赖 T001、T004
- [ ] T006 在 `k8svm.rs` 新增 `allocate_user_sandbox`：限额取 `config.max_sandboxes_per_user` 与 `count_user_sandboxes_in_use(user_id)` 比较，超限返回 `AppError::RateLimit("沙箱数量已达上限：当前 N，上限 M")`；跨副本单飞复用 `reserve_sandbox_allocation` / `release_sandbox_allocation`（它们按 `owner_user_id` 主键，语义通用）。依赖 T004、T005
- [ ] T007 在 `k8svm.rs` 新增 `count_user_sandboxes_in_use(user_id)`：`k8svms` 中 `user_id = $1 AND namespace = 'e2b' AND status = 'active'` 计数，不含软删。依赖 T004
- [ ] T008 在 `k8svm.rs` 新增 `require_sandbox_enabled() -> AppResult<SandboxRuntimeConfig>`：未启用返回 `AppError::BadRequest("沙箱运行时未启用：请先在 sandbox_runtime_config 打开 enabled")`，`defaultTemplateId` 为空返回 `AppError::BadRequest("沙箱已启用，但 defaultTemplateId 为空")`。用于 FR-004 的可区分错误
- [ ] T009 在 `k8svm.rs` 把 `ensure_external_task_sandbox`（1457 行）里「未启用即 `Ok(None)` 回退 VM」的分支删掉，改为调用 `require_sandbox_enabled()` 后直接走沙箱；返回类型从 `AppResult<Option<K8sVmModel>>` 改为 `AppResult<K8sVmModel>`，同步改 `get_or_create_external_task_vm`（1352）与 `assign_external_task_sandbox`（1874）。依赖 T008

**Checkpoint Phase 2**：`./backend/scripts/run_backend_cached.sh --check` 通过；此时沙箱-only 的底层能力已就绪，但 `prepare_chat_vm` 尚未切换。

---

## Phase 3 — US1 🎯 MVP：对话与任务一律跑在 E2B 沙箱

- [ ] T010 [US1] 在 `k8svm.rs:813 prepare_chat_vm` 把「外部任务用户 / 普通用户」两条分支合并为一条：先 `require_sandbox_enabled()`，再 `find_external_task_assigned_vm_for_conversation` → 命中 e2b 且应答则返回；否则 `ensure_user_sandbox`；沙箱未就绪返回 `AppError::RateLimit("沙箱 agent 尚未就绪，请稍后重试")`。删除 `user_is_external_task_service` 分支判断。依赖 T005、T006、T008、T009
- [ ] T011 [US1] 在 `k8svm.rs` 删除 `prepare_chat_vm` 后半段的 VM 分支（`ensure_user_vm` / `create_vm` / `find_dog_team_manager_vm_for_conversation` / `get_vm_by_user` / `user_vm_resource_preference` 调用链），使该函数不再有任何路径可达 `create_vm`。依赖 T010
- [ ] T012 [US1] 在 `k8svm.rs` 把 `ensure_user_vm`（535）与 `create_vm`（2137）标注并停止被调用（Phase 4 删除）；确认 `rg 'ensure_user_vm\(|create_vm\(' backend/crates` 无残留调用点（除定义与 Phase 4 待删处）。依赖 T011
- [ ] T013 [US1] 在 `k8svm.rs` 把 `SANDBOX_AGENT_READY_TIMEOUT`（35 行，当前 120s）与 `wait_for_sandbox_agent` 的错误语义对齐：超时不再只 warn，而是让调用方拿到 `RateLimit`；`prepare_chat_vm` 的 `CHAT_WORKSPACE_PREPARE_TIMEOUT`（`chat.rs:67`，300s）保持不变。依赖 T010
- [ ] T014 [US1] 在 `k8svm.rs` 让 `get_vm_by_conversation`（4656）在无沙箱时返回可区分的 `AppError::NotFound("该对话尚未分配沙箱")`，不再回退 `get_vm_by_user`（会取到历史 KubeVirt 行）。依赖 T010
- [ ] T015 [US1] 在 `workspace_agent::ensure_agent_config_with_secret` 的基础上，确认普通用户沙箱也写 `agent_configs`（`secret_key = config.agent_secret_key`、`callback_base_url = k8s_runtime_config.agent_callback_base_url`）；若 `agent_secret_key` 为空则 `prepare_chat_vm` 直接返回 `BadRequest` 而不是静默 401。依赖 T005
- [ ] T016 [US1] 跑 T002 的 `smoke_e2b_only_runtime.py`，要求连续 3 次通过；同时 `kubectl -n ai-studio-runtime-preview get vmi` 前后数量不变。依赖 T010-T015

**Checkpoint Phase 3**：US1 可独立验收 —— preview 上普通对话与外部任务都落在沙箱，模板 quarantine 不再影响主流程，无新增 VMI。**此处即可上线一批。**

---

## Phase 4 — US2：VM 入口不再出现

- [ ] T017 [P] [US2] 在 `backend/crates/ai-studio-web/src/routes/k8svms.rs` 把 6 条纯 VM 路由改为返回「能力已下线」`AppError::BadRequest("该能力已下线：工作区已统一使用 E2B 沙箱")`：`/count`（2857）、`/workspaces`（GET/POST，2859）、`/workspaces/{k8svm_id}`（2862）、`/workspaces/{k8svm_id}/reset`（2863）、`/workspaces/{k8svm_id}/restart`（2865）、`/{k8svm_id}/terminal/execute`（2872）、`/{k8svm_id}/files/upload`（2873）。URL 与 method 不变
- [ ] T018 [P] [US2] 在 `k8svms.rs` 的 `get_user_vm_count`（2078）改为返回 `count = count_user_sandboxes_in_use`、`max_count = max_sandboxes_per_user`、`supports_multi_vm = false`，使前端配额展示与沙箱一致（依赖 T007）
- [ ] T019 [US2] 删除 `frontend/src/app/admin/vm-manager/` 与 `frontend/src/app/admin/vms/` 两个目录，并从 `frontend/src/router.tsx` 删掉 `AdminVmManagerPage` / `AdminVmsPage` 的 import 与 route 定义
- [ ] T020 [US2] 检查 `frontend/src/lib/api.ts` 中 `k8svms` 的 24 处调用，确认只保留 `/by-conversation/*` 与 `/count`；对其他纯 VM 端点的调用（若有）改为不渲染或提示已下线。`cd frontend && pnpm type-check` 必须通过
- [ ] T021 [US2] 在 `backend/crates/ai-studio-web/src/routes/vm_manager_skill.rs` 的 handler 上返回「能力已下线」，并从 `routes/mod.rs:175` 摘掉 `/vm-manager` nest 的注册（或保留路径、改 handler 语义，按 T017 口径统一）

**Checkpoint Phase 4**：US2 可独立验收 —— VM 页面不存在、纯 VM 接口返回 400 且 <1s、`pnpm type-check` 与 `cargo check` 均通过。

---

## Phase 5 — US3：沙箱不可用时明确失败，不回退 VM

- [ ] T022 [US3] 在 `k8svm.rs` 复查全部 `sandbox_runtime_enabled()` 调用点，确认没有 `Ok(None)` / `else` 形式的 VM 回退分支残留：`ensure_external_task_sandbox`、`get_or_create_external_task_vm`、`assign_external_task_sandbox`、`prepare_chat_vm`
- [ ] T023 [US3] 在 `backend/crates/ai-studio-web/src/routes/external_tasks.rs` 移除 4 处 VM 定时器：`reconcile_external_task_vm_start_timeouts`（103）、`cleanup_idle_external_task_vms`（128）、`ensure_external_task_reserved_vm`（134）、`ensure_ai_pentest_reserved_vm`（139）；沙箱的空闲回收改走既有 `retire_unresponsive_external_task_sandboxes`
- [ ] T024 [US3] 在 `backend/crates/ai-studio-services/src/services/mod.rs:164-166` 移除 `spawn_prewarm_refill` / `spawn_runtime_state_reconcile` / `spawn_longhorn_golden_snapshot_cleanup` 三处启动
- [ ] T025 [US3] 在 `backend/crates/ai-studio-web/src/routes/admin/k8s.rs:1564` 移除 `spawn_prewarm_refill` 调用；该文件的其它 K8s 管理能力保留
- [ ] T026 [US3] 验证 FR-004 的可区分错误：临时把 `sandbox_runtime_config.enabled` 置 false，跑 T002 脚本，断言 60s 内返回「沙箱运行时未启用」；恢复配置后再次断言正常。**此步会改线上 DB 单行配置，执行前需单独确认**

**Checkpoint Phase 5**：US3 可独立验收 —— 关闭沙箱后对话与外部任务都在 60s 内给出可区分错误，`get vmi` 无新增。

---

## Phase 6 — 删除 VM 代码（US1/US2/US3 上线稳定后再做）

- [ ] T027 删除 `backend/crates/ai-studio-services/src/services/k8s_vm.rs`（2692 行）、`k8s_exec.rs`（20）、`k8s_unified_exec.rs`（153），并从 `services/mod.rs` 摘掉 `pub use` 与模块声明
- [ ] T028 删除 `backend/crates/ai-studio-services/src/services/vm_manager.rs`（1026 行）与 `vm_manager_user_api/`（`mod.rs`/`delete.rs`/`legacy.rs`），摘掉 `ServiceContainer` 中的 `vm_manager` 字段
- [ ] T029 删除 `backend/crates/ai-studio-web/src/routes/vm_manager_skill.rs` 与 `routes/mod.rs:175` 的 `/vm-manager` nest
- [ ] T030 在 `k8svm.rs` 删除 VM 生命周期方法：`ensure_user_vm`、`create_vm`、`ensure_prewarm_pool`、`prewarm_pool_status`、`spawn_prewarm_refill`、`trigger_prewarm_refill`、`spawn_runtime_state_reconcile`、`reconcile_runtime_state_once`、`spawn_longhorn_golden_snapshot_cleanup`、`wait_for_new_user_vm_agent_ready`、`ensure_existing_workspace_k8s_resources`、`ensure_workspace_start_dependencies`、`spawn_dog_team_...`（若引 VM）、`ensure_external_task_reserved_vm`、`ensure_ai_pentest_reserved_vm`、`reset_user_workspace` / `reset_one_workspace` / `restart_one_workspace` / `workspace_resources` / `update_workspace_resources` 的 VM 实现体
- [ ] T031 在 `backend/crates/ai-studio-services/Cargo.toml` 与 `ai-studio-web/Cargo.toml` 移除 `kube` / `k8s-openapi` 依赖（保留 `k8s_settings.rs` / `k8s_publish.rs` 所需部分，若其依赖 kube 则仅保留最小集）
- [ ] T032 归档 `deploy/fleet/ai-studio-sit` / `ai-studio-uat` 的 VMI 清单引用与 `vmagent-gateway-egress.yaml`（preview 无 Fleet 目录，只需确认不新增）
- [ ] T033 全量校验：`rg -n 'KubeVirt|kube::|k8s_openapi|vmi' backend/crates` 无运行期引用；`cargo check`（xthintain）与 `pnpm type-check` 通过；preview 跑 T002 + T003 双 smoke

**Checkpoint Phase 6**：VM 运行时代码在仓库中不再可达，编译链与两条 smoke 全绿。

---

## 需求覆盖对照

- FR-001/FR-003 → T005、T006、T010
- FR-002 → T009、T023
- FR-004 → T008、T022、T026
- FR-005 → T017 保留 `/by-conversation/*`；T020 前端不动
- FR-006 → T017、T021
- FR-007 → T019、T020
- FR-008 → T013、T015
- FR-009 → T006（`reserve_sandbox_allocation` 单飞 + 限额）
- FR-010 → T005（复用前先 `sandbox_agent_responds`，失败换新）
- FR-011 → T025（只动 VM 相关，其余保留）
- FR-012 → 分阶段：Phase 3 上线可回滚，Phase 6 才删代码
- SC-001 → T016
- SC-002 → T003、T016
- SC-003 → T016、T026（`get vmi` 前后对比）
- SC-004 → T026
- SC-005 → T020、T033
- SC-006 → T016 + 手工验证终端/文件/产物/浏览器/Android
- SC-007 → T017（400 + <1s）

## 并行与依赖

- 可并行：T001 / T002 / T003 / T017 / T018
- 硬串行：T004 → T005 → T006 → T010 → T011 → T016
- Phase 6 全部在 Phase 3/4/5 上线观察稳定后开始；T027-T032 之间有多处交叉引用，建议按编号顺序做
