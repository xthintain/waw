# Implementation Plan: e2b-only-runtime

**Branch**: `004-e2b-only-runtime` | **Date**: 2026-11-06 | **Spec**: `specs/004-e2b-only-runtime/spec.md`
**Target**: preview 环境（`ai-studio-preview` / `ai-studio-runtime-preview`）

## Summary

把 `K8sVmService::prepare_chat_vm` 从「按用户类型分流到 KubeVirt 或 E2B」改为**无条件走 E2B**，新增一条普通用户可用的沙箱分配路径（现有分配器只服务 `external_task_runtime_principals` 登记用户），把纯 VM 语义的 6 条路由改为「能力已下线」，停掉所有 VM 后台循环（预热池、运行时对账、golden snapshot 清理、外部任务预留 VM），最后删除前端 `admin/vm-manager` 与 `admin/vms` 页面。

## Technical Context

- **语言/版本**：Rust `edition = "2024"`，cargo workspace（`backend/Cargo.toml`）
- **主要依赖**：axum 0.8、SeaORM 1.1 + sqlx-postgres、tokio、reqwest（`danger_accept_invalid_certs(true)`，E2B 用自签证书）
- **存储**：PostgreSQL（`k8svms`、`agent_configs`、`system_settings.sandbox_runtime_config`、`external_task_runtime_principals`、`external_task_sandbox_allocations`）
- **测试**：仓库无常规单测；验证靠 `backend/scripts/smoke_*.py` 真实 HTTP/SSE 路径 + 线上手工核对
- **目标平台**：linux/arm64（集群 9 节点全 arm64）
- **性能与规模**：preview 单副本 backend；沙箱上限按 `sandbox_runtime_config.maxTasksPerSandbox=4`，用户级上限沿用 `max_vm_count=1` 语义
- **构建与上线**：**编译在 xthintain 容器**（`/root/work/backend`，`build-backend.sh` / `build-runtime.sh`），产物 scp 回本机 → `docker build --platform linux/arm64` → `docker push 192.168.90.52:30002` → `kubectl -n ai-studio-preview set image` + `rollout status`
- **前端**：Rsbuild + TanStack Router 静态路由表（`frontend/src/router.tsx`），删除页面必须同时删路由常量

## Constitution Check

项目无 `.specify/memory/constitution.md`（未初始化 spec-kit），改用 `CLAUDE.md` + `AGENTS.md` + 全局记忆作为门槛：

- **就地修，不留清单**：本计划把 VM 路径删干净，而不是加开关；符合。
- **结论必须有本地证据**：每一步都给出可重放的验证命令；符合。
- **分层**：业务逻辑留在 `services/`，路由只做编排（`ai-studio-web/src/routes/k8svms.rs` 不写业务）；符合。
- **不并发跑 Cargo/部署**：构建串行在 xthintain，且本机不再跑 cargo；符合。
- **AGENTS.md 第 11 条**：线上更新需用户批准 —— 用户本轮已明确授权。
- **AGENTS.md 第 308 条**：禁止在 Docker build 阶段编源码 —— 本条使用 `deploy/backend-runtime.Dockerfile` 只拷产物；符合。

**结论：门槛通过，无需 Complexity Tracking。**

## Project Structure

### 后端（改动落点）

- `backend/crates/ai-studio-services/src/services/k8svm.rs`（5545 行）
  - `prepare_chat_vm`（813）→ 改为沙箱-only
  - 新增 `ensure_user_sandbox` / `allocate_user_sandbox`
  - `create_external_task_sandbox_row`（1750）→ 增加 `purpose` 参数
  - 删除 `ensure_user_vm`（535）、`create_vm`（2137）、`ensure_prewarm_pool`（2230）、`prewarm_pool_status`（2371）、`spawn_prewarm_refill`（289）、`spawn_runtime_state_reconcile`（181）、`trigger_prewarm_refill`（318）、`wait_for_new_user_vm_agent_ready`、`ensure_existing_workspace_k8s_resources`、`ensure_workspace_start_dependencies`
  - 删除 `ensure_external_task_reserved_vm`（4071）、`ensure_ai_pentest_reserved_vm`（4080）
- `backend/crates/ai-studio-services/src/services/k8s_vm.rs`（2692 行）+ `k8s_exec.rs` + `k8s_unified_exec.rs` → 删除
- `backend/crates/ai-studio-services/src/services/vm_manager.rs`（1026 行）+ `vm_manager_user_api/` → 删除
- `backend/crates/ai-studio-web/src/routes/k8svms.rs` → 6 条纯 VM 路由改为「已下线」
- `backend/crates/ai-studio-web/src/routes/vm_manager_skill.rs` → 删除
- `backend/crates/ai-studio-web/src/routes/mod.rs` → 摘掉 `vm-manager` nest
- `backend/crates/ai-studio-services/src/services/mod.rs` → 摘掉 `k8svm.spawn_*` 三处
- `backend/crates/ai-studio-web/src/routes/external_tasks.rs` → 摘掉 4 处 VM 定时器

**保留**（不是 VM 专属，勿误删）：

- `k8s_settings.rs` —— `agent_callback_base_url` 沙箱也要用
- `k8s_publish.rs` —— publish-pod 预览，与 KubeVirt workspace 无关
- `k8svms.rs` 的 `/by-conversation/*` 30 条路由 —— 沙箱复用

### 前端

- 删除 `frontend/src/app/admin/vm-manager/`、`frontend/src/app/admin/vms/`
- `frontend/src/router.tsx` → 删 `AdminVmManagerPage` / `AdminVmsPage` 两个 import 与路由
- `frontend/src/lib/api.ts` 的 `k8svms` 调用**不改**

## Phase 0 研究项（已在本轮查完，结论记录在此）

- **R1｜普通用户如何拿沙箱？** 现有 `allocate_external_task_sandbox` 走 `external_task_runtime_policy()`，普通用户查不到 policy 直接 `Authorization` 报错。→ 结论：新增独立分配器，不依赖 principals 表；限额取 `sandbox_runtime_config` 新增字段 `maxSandboxesPerUser`（缺省 1），复用 `external_task_sandbox_allocations` 做跨副本单飞（它按 `owner_user_id` 主键，语义通用）。
- **R2｜`VmPurpose` 枚举够不够？** 只有 `Internal` / `ExternalTask`。→ 普通用户沙箱用 `Internal`，无需迁移。
- **R3｜沙箱 agent 的 secret 从哪来？** 模板镜像内置 `agentSecretKey`（`sandbox_runtime_config.agentSecretKey` = `F8nb...`），`create_external_task_sandbox_row` 已用 `ensure_agent_config_with_secret` 写入 `agent_configs`。→ 普通用户沙箱走同一函数即可。
- **R4｜沙箱 agent 注册地址可达吗？** `agent_configs.callback_base_url = http://ai-studio-backend.ai-studio-preview.svc.cluster.local:8000`，沙箱在集群外，走的是公网入口。历史 e2b 行（`c14b6234` 等）证明这条路跑通过。→ 不改配置。
- **R5｜死代码删除的边界？** `k8s_publish.rs` / `k8s_settings.rs` 不能删；`previews.rs` 依赖 `k8svm` 但只用 `/by-conversation/*` 能力。→ 只删 workspace VM 生命周期。
- **R6｜前端删页会不会构建失败？** `router.tsx` 静态 import，删页面必须同步删 import，否则 `tsc --noEmit` 直接报错。→ 同步改。

## Phase 1 数据模型 / 契约

**无表结构变更**。新增一个配置字段：

```
SandboxRuntimeConfig {
  ...existing,
  maxSandboxesPerUser: u32  // 缺省 1，serde(default)
}
```

**内部契约变化**：

- `K8sVmService::prepare_chat_vm` 语义从「可能返回 KubeVirt VM」改为「一定返回 E2B 沙箱行」；失败只可能是 `RateLimit`（沙箱未就绪/正在创建）或 `BadRequest`（沙箱未启用/模板缺失）。
- 6 条纯 VM 路由统一返回 `AppError::BadRequest("该能力已下线：工作区已统一使用 E2B 沙箱")`，HTTP 400，<1s。

## 验证方式（每个 Phase 后立即执行）

- 编译：`./backend/scripts/run_backend_cached.sh --check`（本机，仅 typecheck；真正构建在 xthintain）
- 前端：`cd frontend && pnpm type-check`
- 上线后：preview 起真实对话 + `kubectl -n ai-studio-runtime-preview get vmi` 前后对比为 0 新增
