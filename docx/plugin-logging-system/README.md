# 插件全量结构化日志体系（Plugin Logging System）

- **Status**: `READY`
- **Tier 1 (Plan & Verify)**: Main conversation model
- **Tier 2 (Doc & Task Author)**: `Gemini Hydrogen (High)`
- **Tier 3 (Atomic Executor)**: `Gemini Helium (High)`
- **Execution Mode**: `wave-subagents`（Wave 1 并行 2 个契约/存储基座任务 → Wave 2 并行 4 个埋点/路由/UI 任务）
- **Created**: `2026-12-30`

## 背景与目标

针对桌面端出现 `未加载到壁纸插件资源（0 张）· UI: missing · Host: loaded` 但缺乏可观测手段的问题，本计划在不改动任何业务插件（如 `wallpaper`）加载逻辑的前提下，建设覆盖 **TUI 宿主端（`tui/`）+ 桌面浏览器端（`desktop/agent-desktop/`）+ 设置 → 插件面板 UI** 的全量结构化插件日志体系，实现：

1. 统一结构化日志契约（Host / UI 同构、含 `stage`、`durationMs`、`detail`、严格脱敏规则）；
2. 宿主端有界内存环形缓冲区（500 条）+ `<configDir>/logs/plugins.jsonl` 安全落盘与滚动截断 + HTTP 查询/上报/清空路由；
3. 桌面 UI 端 `useSyncExternalStore` 外部日志仓库 + `console` 镜像 + 异步 fire-and-forget 上报（防循环报错）；
4. 宿主扫描/导入/求值/挂载/路由与桌面发现/拉取/ESM 加载/factory 执行/extras 注册全链路埋点；
5. 设置 → 插件页（及能力中心复用的 `PluginsPanel`）内置可折叠「插件日志」诊断面板（合并、去重、筛选、搜索、复制、清空、详情展开）。

## 显式非目标

- 本轮**不修复** `wallpaper` 插件本身为什么 `UI: missing`（先通过全量日志体系把链路完全可视化）。
- **不触碰**既有的 `tui/src/feed/feed.ts:57` `DocumentPort` TypeScript 错误。
- **不跨应用直接 import 源码**（严格遵守 `scripts/check-boundaries.mjs`）。

## Directory Map

- [plan/SPEC.md](./plan/SPEC.md) — 目标、范围、统一日志契约、脱敏约束、非目标与验收门禁
- [plan/PLAN.md](./plan/PLAN.md) — 跨端技术架构、边界取舍、单一文件归属矩阵与两波次执行 DAG
- [tasks/INDEX.md](./tasks/INDEX.md) — 6 个原子任务总表（Wave / 依赖 / 严格 `ownedPaths` / 状态）
- [tasks/T001-host-plugin-log-store.md](./tasks/T001-host-plugin-log-store.md) — Wave 1 · 宿主端环形日志仓库、脱敏工具与 JSONL 落盘
- [tasks/T002-desktop-plugin-log-store-and-api.md](./tasks/T002-desktop-plugin-log-store-and-api.md) — Wave 1 · 桌面端日志 Store、纯数据合并/筛选/格式化函数与 Host API 客户端
- [tasks/T003-host-plugin-instrumentation-and-routes.md](./tasks/T003-host-plugin-instrumentation-and-routes.md) — Wave 2 · 宿主 Loader / Session 全链路埋点与 `/plugin-logs` HTTP 路由
- [tasks/T004-desktop-sources-boot-instrumentation.md](./tasks/T004-desktop-sources-boot-instrumentation.md) — Wave 2 · 桌面端 `sources.ts` 与 `boot.ts` 拉取/解析/启动全链路埋点
- [tasks/T005-desktop-loader-extras-instrumentation.md](./tasks/T005-desktop-loader-extras-instrumentation.md) — Wave 2 · 桌面端 `loader.ts` 与 `extras.ts` 生命周期及贡献点埋点
- [tasks/T006-settings-plugin-log-panel-ui.md](./tasks/T006-settings-plugin-log-panel-ui.md) — Wave 2 · 设置 → 插件折叠日志面板 UI、样式、单测与跨端契约一致性测试
- [runs/](./runs/) — 留空由 Tier 1 归档执行报告与最终复核 `VERIFY.md`
