# Verification Checklist — e2b-only-runtime

**日期**: 2026-11-06 | **环境**: preview（`ai-studio-preview` / `ai-studio-runtime-preview`）
**在线镜像**: `backend-preview:v20261106160000-preview-e2b-only-retire` / `codex-runtime-preview:同名` / `agent-gateway:v20261106113000-preview-dog-report-timeout`

## 验收结论

- **SC-001 对话工作区就绪**：通过。新会话自动分配 E2B 沙箱（`9a15c7f9…` / `iwfcp6gmqdx7k9ulld6mv`），不再出现「VM 模板已停用或隔离」。
- **SC-002 Dog Team 上报链路 10 分钟内完成**：通过。团队 `e58d78bd-9412-4931-a123-d651816141fc` 于 05:52:25 创建、05:57:39 进入 `completed`（约 5 分 14 秒），三只 dog（opportunity-discovery / customer-analysis / report-writer）全部 `completed`；三条 `dog_reported` 事件 payload 均带 `copiedTo` 共享目录路径，证明「从沙箱读回 JSONL」成功。
- **SC-003 新增 VMI 为 0**：通过。全程 `kubectl -n ai-studio-runtime-preview get vmi | wc -l` 恒为 12。
- **SC-004 沙箱未启用时 60s 内返回可区分错误**：未验证（需临时改线上 `sandbox_runtime_config.enabled`，本轮未做）。
- **SC-005 前端类型检查与静态构建**：部分通过。`pnpm type-check` 通过；`pnpm build:static` 未跑。
- **SC-006 工作区能力在沙箱上可用**：通过。`by-conversation` 200、`files/list` 列出真实文件、`terminal/execute` 返回 `sc006-ok`。
- **SC-007 纯 VM 接口返回下线语义、<1s、无 5xx**：通过。`/api/v1/k8svms/workspaces` 与 `/api/v1/vm-manager/vms` 均 400、耗时 0.06s / 0.04s。

## 复测过程中发现并已修复的缺陷

1. 第二对话撞 `max_sandboxes_per_user=1` → `find_reusable_user_sandbox` 按用户复用一个沙箱。
2. 按对话反查沙箱取不到（`k8svms` 只记首次绑定的 conversation）→ `find_user_sandbox_record` 按用户兜底。
3. 被 E2B 暂停/失联的沙箱仍占名额 → `retire_unresponsive_user_sandboxes` 复用前清理。
4. 上传路径 `prepare_owned_upload_vm_by_conversation` 仍走 `ensure_user_vm` → 改走 `prepare_chat_vm`。

## 遗留 / 未验证

- Phase 6（删 VM 代码）未开工：`k8s_vm.rs` / `vm_manager.rs` / `k8s_exec.rs` / `k8s_unified_exec.rs` / `vm_manager_user_api/` 仍在仓库。
- `dog_team.rs:725 ensure_manager_vm` 仍调 `ensure_user_vm`，当前无调用方（死代码，Phase 6 清）。
- `ensure_external_task_reserved_vm` 内仍有 `create_vm`，已无定时器调用（不可达，Phase 6 清）。
- `pnpm build:static` 与浏览器端人工走查未做。
- 存量 12 台 VMI 与 `vm_templates` 数据按约定未动。
- **环境侧问题（与本轮改动无关）**：`deepseek-v4-pro` 在模型网关 `192.168.90.51:30082` 上不被服务（`/v1/models` 仅列 `deepseek-v41-flash-1m` 等，`deepseek-v4-pro` 返回 403）。`ai_models.model_id='deepseek-v4-pro'` 与网关实际模型名不一致，导致 `smoke_dog_team_dialog.py` 中 report-writer 用的 pro 模型必然 403。改用 flash 后可正常完成。

## 结论

P1/P2/P3 三个用户故事在 preview 上均有真实运行证据，`dog_report` 卡死问题确认消失。判为**通过（含 SC-004 / SC-005-构建 / Phase 6 的明确未验证项）**。
