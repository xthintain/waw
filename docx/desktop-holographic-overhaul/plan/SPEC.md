# Specification: Desktop Holographic & Contextual UI Overhaul (`desktop/agent-desktop`)

## 1. Goal

全面重构 `desktop/agent-desktop`（`@waw/agent-desktop`，Tauri 2 + React 18 桌面 UI 壳），100% 落地已批准的「全息实景与跟随式交互（Holographic & Contextual UI）」设计理念（[frontend-design-philosophy.md](../frontend-design-philosophy.md) Pillars 0–3 及全部模块 M1–M10）：彻底取消常驻左侧工作区边栏、常驻右侧 `SidePaneRail` 窄栏、窄副面板模式 `NodeTreeWorkspace`（`panel`）以及全局集中式 `⚙ 设置` 大弹窗入口，同时 100% 保留全部既有功能、测试及所有 108 个 `UI_SLOT_IDS` 插件开放契约。

## 2. Scope

### In Scope

1. **Pillar 0（正文样式基线与无框呼吸工具条）**：
   - 完整保留 `.user` 不对称冷蓝气泡（`#f2f6fb`）、`.response-body` 左侧 `3px` 蓝色渐变竖轨（`#3a7bc8 → #2c5f97 → #1e4a78`）+ `.markdown-body` + `.quick-replies`、以及 `.composer > .ask`。
   - 默认减弱/去除 `.tool-batch` 与 `.tool-card` 外围矩形白底卡片框与前导 `●` 圆点；闭合/工具行头以 `0.60` 基准不透明度呈现，运行态做 `0.60 → 0.18 → 0.60`（`1.35s ease-in-out`）呼吸循环，完成后稳定在 `0.60` 并展示耗时，展开时仅左侧 `1px` 引导竖线。
   - **默认聊天页（含动作流页面）顶部不展示置顶状态字**：`RunStatus` 在正常工具运行期间保持静默/不渲染重复状态栏，使聊天顶部与输入框上方保持绝对干净。
2. **Pillar 1 & M1/M6/M9（设置跟随 UI）**：
   - 移除 `ModeDock` 全局 `⚙ 设置` 按钮；保留 `Settings.tsx` 仅作第三方插件编程式触发 `dialog === 'settings'` 时的兼容兜底宿主。
   - `ModelPicker` 下拉菜单底部内嵌 `⚙ 打开模型与供应商设置…`，就地唤起升级后的 `ModelPickerDialog`（快速切模 + 完整 `ModelsPanel`）。
   - `.ask` 内嵌纯图标能力按钮（并对接 `/tools`、`/skills`、`/plugins`、`/modules`、`/workflow`）→ Level 1 能力与工作流快切小弹窗（含已安装插件行内 `⚙` 打开 `PluginSection`）→ 右上 `⤢` 直达 Level 2 全屏能力、工作流与 GitHub 生态发现中心。
   - 聊天页右下角壁纸入口（未聚焦仅纯图标，`:hover`/`:focus-visible` 才显出 `壁纸与外观`）→ Level 1 迷你小弹窗 → `⤢` 全屏壁纸与排版工坊（含 `TypographyPanel` 与壁纸设置节）。
   - `.thread-head` 交互式 `BrandMark` → 系统与壳偏好菜单（`GeneralPanel` 含 Linux `GraphicsRow`、`BrowserSettings`、宿主诊断、`About`）。
   - `CommandPalette`（`Ctrl/Cmd+K`）升级行内按键捕获改键（替代独立快捷键弹窗导航）。
3. **Pillar 2 & M8（全息全屏舞台、定格快照蒙版与 5 步 WebView 遮挡协同）**：
   - 零常驻边栏：`mode === 'standard'` 为全宽聊天画布；`mode === 'focus'` 为 100% 全屏全息舞台（`FocusSidebar` 收纳为可折叠/隐藏槽位兼容 HUD，不占常驻 1/6 宽度）。
   - 仅全屏舞台顶部中央渲染无框、无圆点、`0.60` 基准与 `0.60 → 0.18 → 0.60` 呼吸的活跃工具 `description`（随工具切换平滑竖向过渡）。
   - 运行结束自动（或按 `Alt+Space`）定格舞台快照并覆上暗化柔焦蒙版（`rgba(13, 18, 26, 0.89)`），居中展开正常聊天页；点击空白蒙版切换全屏检视 ↔ 聊天聚焦，点 `×` 退回全屏舞台。
   - 全屏舞台右上角提供纯图标中断键切回动作流聊天页；动作流聊天页在后台有活跃/可用舞台时，右上角显示未聚焦纯图标 `[⤢]`（仅 `:hover`/`:focus-visible` 显出 `恢复全屏界面`）。
   - 扩展 `BrowserOcclusionFlags`（`scrimChat`、`contextualOverlay`、`fullscreenWorkshop`）与 `HitlDialog` 底部内联可展开「记住此类规则 / 权限策略…」（`PermissionPanel`），严格执行 5 步 `browser_hide` / `browser_show` 遮挡协议。
4. **Pillar 3.2 & M2/M3/M4/M5/M7（工作区/远端、全屏节点树+网盘球、执行树、任务、并行、计划轨）**：
   - `.thread-head .who` 或 `Ctrl/Cmd+P` / `Ctrl/Cmd+B` 打开 Level 1 工作区/会话/远端小弹窗 → `⤢` 3 栏全屏工作区与 Remote Agent 中心。
   - `NodeTreeWorkspace` 废除窄 `panel` 模式，统一全屏工作台；`NetdiskPanel` 合入 `NodeTreeVitals` 同步球弹出明细 `VitalsSheet`。
   - M3 `DesignTreeAnchor`：闲置零 DOM，存在树时 `.ask` 上方单行无框锚点（`awaiting_confirmation` 时 `--warn` 呼吸）→ 全屏/蒙版文档审阅舞台 `DesignTreeStage`。
   - M4 `.thread-head-side` 任务微计数角标（闲置零 DOM）→ Level 1 浮动面板 → `⤢` 全屏任务控制台。
   - M5 `ParallelRail` 重构为视口右缘未聚焦纯微点轨（聚焦/悬停才显标题）。
   - M7 `TodoRail`、`GoalStatusBar`、`TaskStrip` 收敛为 `.ask` 上方无框单行 `60%` 轨（闲置零 DOM）。
5. **硬性契约不变量**：
   - `108/108` `UI_SLOT_IDS` 双向覆盖测试（`src/plugin/ui-slot-coverage.test.ts`）持续通过。
   - `styles/base.css` 公开 CSS 变量与 `styles.css` / `overlays.css` 层叠顺序保持兼容，`#waw-plugin-css` 与壁纸主题无缝生效。
   - 遵守 `pnpm lint`（ESLint + `scripts/check-boundaries.mjs`）且无 `>800` 行 god-file、无 `utils.ts`/`helpers.ts`/`common.ts`/`misc/`。

### Explicit Non-Goals

- 禁止修改 `web/`、`tui/`、`services/`、`packages/`、`native/` 以及 `desktop/agent-desktop/src-tauri/` 下的任何代码。
- 禁止覆盖既有 `docx/SPEC.md`、`docx/PLAN.md`、`docx/TASKS.md`、`docx/frontend-design-philosophy.md` 或 `docx/frontend-design-philosophy/*.svg`。
- 禁止全仓运行 `pnpm format`（仅对修改到的文件执行 `npx prettier --write --end-of-line auto <files>`）。

## 3. Acceptance Scenarios & Convergence Gates

1. **108/108 插件槽位双向契约**：`UI_SLOT_IDS` 中每个 ID 都在 `desktop/agent-desktop/src/**/*.tsx` 的 `<UiSlot id="...">` 中渲染，且无未知 ID。
   - Verified by: `pnpm --dir desktop/agent-desktop test -- src/plugin/ui-slot-coverage.test.ts` -> expected: `exit 0` (`2 passed`)
2. **原生 WebView 5 步遮挡协议**：当 `pendingHitl`、`dialogRequest`、`scrimChat`、`contextualOverlay`、`fullscreenWorkshop`、`dialog`、`palette`、`fullTree`、`parallel`、`taskPanel` 任一为 `true` 时，`browserOccluded(flags)` 返回 `true`。
   - Verified by: `pnpm --dir desktop/agent-desktop test -- src/browser/browser-occlusion.test.ts` -> expected: `exit 0`
3. **全量桌面单测与新建全息交互回归测试**：包含 store reducer、模式切换、定格蒙版生命周期、NodeTree 全屏约束、命令栏快捷键及组件渲染测试全部通过。
   - Verified by: `pnpm --dir desktop/agent-desktop test` -> expected: `exit 0` (0 failed, 0 skipped)
4. **TypeScript 类型检查与 Vite 生产构建**：
   - Verified by: `pnpm --dir desktop/agent-desktop build` -> expected: `exit 0` (`tsc --noEmit && vite build`)
5. **仓库边界与 ESLint 门禁**：组件/overlay 仅从 `src/agent/tui-host-api` 导入宿主 API，无越界依赖或 lint 报错。
   - Verified by: `pnpm lint` -> expected: `exit 0` (`eslint . && node scripts/check-boundaries.mjs`)
