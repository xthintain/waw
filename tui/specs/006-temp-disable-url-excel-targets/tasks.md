# Tasks: 临时禁用 URL 与 Excel 多目标提交

**Feature**: `006-temp-disable-url-excel-targets`
**Plan**: [plan.md](./plan.md)
**Spec**: [spec.md](./spec.md)

## Phase 1 Setup

- [ ] T001 在 `backend/crates/application/src/e2b_workflow.rs` 旁新增测试模块占位（若已有 `#[cfg(test)] mod tests` 则复用，不新建文件）
- [ ] T002 读 `backend/crates/api/src/handlers/mod.rs` 与 `backend/crates/api/src/routes/v1/mod.rs`，确认新增 handler/DTO 的导出与注册位置

## Phase 2 Foundational

- [ ] T003 在 `backend/crates/application/src/e2b_workflow.rs` 实现 `pub fn web_submit_allowed(raw: Option<&str>) -> bool`：trim + 小写后匹配 `pause`/`paused`/`off`/`disabled` 返回 `false`，其余（含 `None`、空、非法值）返回 `true`（FR-001 / FR-007 / SC-006）
- [ ] T004 在 `backend/crates/application/src/e2b_workflow.rs` 实现 `pub fn is_web_submission(target_scope: &str, file_names: &[&str]) -> bool`：`workflow:mobile-artifact` → `false`；`workflow:autopentest` → `true`；未声明时按 `select_workflow` + 目标含 `http(s)://` 或非授权书 `.xlsx`/`.xlsm` 判定（FR-003 / FR-004 / FR-011）
- [ ] T005 为 T003/T004 补单测，覆盖：APK 带 URL 材料不误判、xlsx 当授权书不误判、旧调用方只有 URL 仍拦截、非法开关值放行（依赖 T003、T004）
- [ ] T006 新增 `backend/crates/api/src/dto/submit_capabilities.rs`，定义公共只读响应 DTO（`webSubmitAllowed` + `pauseMessage`），并在 `crates/api/src/dto/mod.rs` 导出

## Phase 3 User Story 1 — 暂停期间提交入口收敛（P1）🎯 MVP

- [ ] T007 新增 `backend/crates/api/src/handlers/submit_capabilities.rs`，实现 `GET /api/v1/submit-capabilities` 只读 handler（读 `WEB_SUBMIT_PAUSED`），在 `handlers/mod.rs` 导出（依赖 T003、T006）
- [ ] T008 在 `backend/crates/api/src/routes/v1/mod.rs` 注册 `/api/v1/submit-capabilities`（依赖 T007）
- [ ] T009 在 `backend/crates/api/src/handlers/project_inquiries.rs::submit_project_inquiry` 的 `payload.validate()` 之后、`state.project_inquiries.submit(...)` 之前插入拦截：解析 upload 目录文件名 → `is_web_submission` → `web_submit_allowed`，命中则 `tracing::warn!` 并返回 400 Validation，不落库（依赖 T003、T004；FR-003 / FR-005 / FR-008）
- [ ] T010 在 `frontend/app/src/pages/public-inquiry.tsx` 页面加载时 `GET /api/v1/submit-capabilities`，存 `webSubmitAllowed`（FR-002）
- [ ] T011 在 `frontend/app/src/pages/public-inquiry.tsx` 让 `canSubmit` 吸收 `webSubmitAllowed`：`url`/`excel` 且暂停时禁用提交按钮，并在选择器下渲染暂停提示（亮/暗两套样式）（依赖 T010；FR-002 / FR-009）
- [ ] T012 新增 `backend/tests/smoke/url_excel_submit_pause_smoke.py`：断言 capabilities 为 false、URL 提交 400、Excel 提交 400、APK 提交 201、库里任务数只增加 1（依赖 T007、T009）

**Checkpoint（P1）**：开关配 `pause` 时，URL 与 Excel 无法提交（页面禁用 + 服务端 400），APK 正常 201。单独交付即为完整 MVP。

## Phase 4 User Story 2 — 开关可恢复（P2）

- [ ] T013 在 `backend/.env.example` 增加 `WEB_SUBMIT_PAUSED=`，并在 `deploy/k8s/configmap.yaml` 写 `WEB_SUBMIT_PAUSED: "pause"`（依赖 T009）
- [ ] T014 补冒烟的可恢复分支（或独立脚本参数）：开关置为非暂停值时 URL 提交 201（依赖 T012）

**Checkpoint（P2）**：改配置 + 重启即可恢复，URL/Excel 回到原行为。

## Phase 5 User Story 3 — 存量任务不受影响（P3）

- [ ] T015 确认拦截只在提交入口，不改调度、进度、报告下载路径；用一条已存在的 URL 任务查询进度确认仍正常（FR-006）

**Checkpoint（P3）**：暂停期间在途任务照常推进到终态。

## Phase 6 上线

- [ ] T016 本地验证：`cargo test -p application -p api`、`cd frontend/app && pnpm build`、跑 T012 冒烟
- [ ] T017 提交并推送 `main`，盯 `.gitea/workflows/aipentest-release.yml` 到全绿
- [ ] T018 核对 `kubectl -n aipentest get deploy` 镜像与 Fleet pin 一致（≥15s 后仍一致）
- [ ] T019 线上验收：对真实服务跑一次 T012 冒烟，确认 capabilities=false、URL/Excel 400、APK 201

## 覆盖对照

| 需求          | 任务                   |
| ------------- | ---------------------- |
| FR-001        | T003、T013             |
| FR-002        | T010、T011             |
| FR-003        | T004、T009             |
| FR-004        | T004、T012             |
| FR-005        | T009                   |
| FR-006        | T015                   |
| FR-007        | T003                   |
| FR-008        | T009                   |
| FR-009        | T011                   |
| FR-010        | T013、T014             |
| FR-011        | T004、T005             |
| FR-012        | T009（不改上传）、T005 |
| SC-001~SC-006 | T012、T014、T019       |
