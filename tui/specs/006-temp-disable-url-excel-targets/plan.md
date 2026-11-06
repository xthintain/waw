# 技术计划：临时禁用 URL 与 Excel 多目标提交

**Feature**: `006-temp-disable-url-excel-targets`
**Spec**: [spec.md](./spec.md)
**Date**: 2026-11-06

## Technical Context

- 语言/运行时：Rust 2021（`backend/crates/*`），前端 React 19 + TypeScript（`frontend/app`）。
- 分层契约（`backend/AGENTS.md`）：`api -> application -> domain <- infrastructure`，`domain` 不含 IO crate。
- 配置来源：环境变量为主（`backend/.env`、`deploy/k8s/configmap.yaml`），已有先例 `AI_STUDIO_MOBILE_DISPATCH_ENABLED`、`AUTH_FILE_VALIDATION_ENABLED`。
- 提交入口：`POST /api/v1/project-inquiries` → `submit_project_inquiry`（`crates/api/src/handlers/project_inquiries.rs`）。
- 类别判定已有实现：`application::e2b_workflow::select_workflow(target_scope, file_names)` 与 `specified_workflow`，识别 `workflow:autopentest` / `workflow:mobile-artifact`。
- 前端提交页：`frontend/app/src/pages/public-inquiry.tsx`，四种 `ArtifactKind` = `url` / `excel` / `apk` / `miniprogram`，`buildSubmitFields` 决定写进 `target_scope` 的 `workflow:` 行。
- 测试方式：Rust 单测（`cargo test -p api -p application`）+ 在 `backend/tests/smoke/` 留一个可执行 Python 冒烟（仓库硬规则）。

## Constitution Check

`specs/.../constitution` 仍是未填写的模板（占位符未替换），门槛以仓库 `AGENTS.md` / `backend/AGENTS.md` 为准：

- 依赖方向：开关判定放在 `application::e2b_workflow`（纯函数，无 IO），API 层只做读取环境变量与映射 → **通过**。
- DTO 隔离：新增的公共配置响应定义在 `crates/api/src/dto`，不暴露 domain 实体 → **通过**。
- 迁移规则：本变更**不改表结构**，无需新迁移 → **通过**（无迁移）。
- 单文件 ≤1000 行：改动点均为小段插入，`project_inquiries.rs` 已 3900 行属既有超标，本次不再追加新模块进去；开关判定放 `application` 层 → 不加重。
- 接口改动需留 Python 冒烟：新增 `backend/tests/smoke/url_excel_submit_pause_smoke.py` → **满足**。
- 前端：新增提示文案需同时适配亮/暗色 → 计划中列入。

## 设计

### 1. 开关的定义与判定（application 层，纯函数）

在 `crates/application/src/e2b_workflow.rs` 增加：

```rust
/// Web 类（URL/Web 目标）任务是否允许提交。默认允许；只有显式暂停才拦截。
pub fn web_submit_allowed(raw: Option<&str>) -> bool

/// 这次提交是否属于 Web 类。未声明 workflow 但目标像 URL 的旧调用方也算。
pub fn is_web_submission(target_scope: &str, file_names: &[&str]) -> bool
```

- `web_submit_allowed`：值 trim + 小写后匹配 `pause` / `paused` / `off` / `disabled` → `false`；其余（含 `None`、空、乱写）→ `true`（对应 `FR-007` / `SC-006`）。
- `is_web_submission`：
  1. `specified_workflow` 返回 `Autopentest` → `true`；返回 `MobileArtifact` → `false`（安装包类优先，避免 APK 带 URL 材料被误判）。
  2. 未声明 workflow 时，看 `select_workflow` 的结果 + 目标文本：含 `http://` / `https://` 行，或文件名含 `.xlsx` / `.xlsm`（非授权书）→ `true`。
  3. 其余 → `false`。

均写成纯函数并配单测，覆盖 `FR-003` / `FR-004` / `FR-011` / `FR-012` 与三条边界。

### 2. 服务端拦截点（api 层）

`crates/api/src/handlers/project_inquiries.rs::submit_project_inquiry`：

- 在校验 `payload.validate()` 之后、真正 `state.project_inquiries.submit(...)` 之前插入判定。
- 计算 `file_names`：`payload.upload_id` 存在时读上传目录的文件名列表（复用已有 `list_directory_files`）；不存在时为空切片。
- 若 `is_web_submission(...) && !web_submit_allowed(env::var("WEB_SUBMIT_PAUSED").ok().as_deref())`：
  - `tracing::warn!(public_code_pending, workflow, upload_id, "web submit rejected by temporary pause")`（`FR-008`）
  - 返回 `ApiError::Validation("Web 类任务（URL 单目标 / Excel 多目标）临时暂停提交，请先提交 APK 或微信小程序任务。")` → HTTP 400，**不落库**（`FR-003` / `FR-005`）。
- 安装包类走原有路径，一行不改（`FR-004`）。
- 上传接口 `project_inquiry_files.rs` 不动（`FR-012`）。

### 3. 前端开关下发（新增公共只读接口）

新增 `GET /api/v1/submit-capabilities`（无需登录，与 `mobile-ticker-settings` 同为公共读）：

```json
{ "webSubmitAllowed": true, "pauseMessage": "Web 类任务（URL 单目标 / Excel 多目标）临时暂停提交" }
```

- handler 放 `crates/api/src/handlers/mobile_ticker_settings.rs` 同级的新文件 `submit_capabilities.rs`（小文件，避免继续撑大现有 handler）；
- DTO 放 `crates/api/src/dto/submit_capabilities.rs`；
- 路由注册在 `routes/v1/mod.rs` 现有公共路由旁。

### 4. 前端体验（`public-inquiry.tsx`）

- 页面加载时 `GET /api/v1/submit-capabilities`，存 `webSubmitAllowed`。
- 当 `artifactKind` 为 `url` 或 `excel` 且 `webSubmitAllowed === false` 时：
  - 提交按钮不可用（并入现有 `canSubmit`）；
  - 在 `kindRef` 选择器下方渲染一条提示（复用现有 `error` 区域样式，亮/暗色各一套）；
  - URL / Excel 两个按钮保留可点，但点击后提示原因，避免用户以为按钮坏了。
- `canSubmit` 计算里同时吸收服务端拒绝：提交返回 400 时把后端 message 显示在现有 `error` 区（已是现状）。

### 5. 上线步骤（本计划的"上线"部分）

1. 代码合并前本地验证：`cargo test -p api -p application`；`pnpm build`（`frontend/app`）；跑新冒烟。
2. `deploy/k8s/configmap.yaml` 与 `backend/.env.example` 显式写：
   ```yaml
   WEB_SUBMIT_PAUSED: 'pause'
   ```
   （对应 spec 假设「上线时必须显式写暂停」）
3. 提交 + 推送 `main` → 触发 `.gitea/workflows/aipentest-release.yml`（CI 构建 api/web 镜像 + 更新 Fleet pin）。
4. 用 `python3 scripts/ci-run-status.py` 或 CI 页面盯到全绿；随后确认 `kubectl -n aipentest get deploy` 的 image 与 Fleet pin 一致。
5. 线上验收（`runbooks/aipentest_k8s_release.md` 口径）：对真实服务跑一次 Python 冒烟，断言
   - `GET /api/v1/submit-capabilities` 返回 `webSubmitAllowed=false`；
   - 提交 URL 单目标与 Excel 多目标 → 400 且库里无新任务；
   - 提交 APK → 201。

## Project Structure（改动落点）

- `backend/crates/application/src/e2b_workflow.rs` — 新增 `web_submit_allowed` / `is_web_submission` + 单测。
- `backend/crates/api/src/handlers/project_inquiries.rs` — `submit_project_inquiry` 插入拦截。
- `backend/crates/api/src/handlers/submit_capabilities.rs` — 新增只读 handler。
- `backend/crates/api/src/dto/submit_capabilities.rs` — 新增 DTO。
- `backend/crates/api/src/handlers/mod.rs`、`routes/v1/mod.rs` — 导出与注册路由。
- `frontend/app/src/pages/public-inquiry.tsx` — 读取能力、禁用提交、提示文案（亮/暗）。
- `backend/.env.example`、`deploy/k8s/configmap.yaml` — 新配置项。
- `backend/tests/smoke/url_excel_submit_pause_smoke.py` — 新增冒烟。

## 可验证性

| 步骤           | 怎么看                                                            |
| -------------- | ----------------------------------------------------------------- |
| 判定纯函数     | `cargo test -p application e2b_workflow::pause` 全绿              |
| 服务端拦截     | 冒烟断言 400 + 库里任务数不变                                     |
| 安装包不受影响 | 冒烟断言 APK 提交 201                                             |
| 前端           | `pnpm build` 通过；本地打开提交页，URL/Excel 呈暂停态、APK 可提交 |
| 上线           | CI 全绿 + Fleet image 一致 + 线上冒烟通过                         |

## Complexity Tracking

无宪法违背项需要豁免。唯一取舍：选择「新增一个公共能力接口」而不是把开关塞进现有 `mobile-ticker-settings`（那个接口语义是跑马灯，塞进去会造成语义污染）；代价是多一个 handler 文件。
