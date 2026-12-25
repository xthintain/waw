# Technical Plan: Desktop Holographic & Contextual UI Overhaul

## 1. Affected Files & Boundaries

所有修改严格限定在 `/home/xthintain/gitRepo/waw/desktop/agent-desktop/`：

- **状态与契约层（`src/types.ts`、`src/agent/holographic-ui-store.ts`、`src/agent/tree-store.ts`、`src/browser/browser-occlusion.ts`、`src/store/*`、`src/command/registry.ts`）**：
  - 定义全息与跟随式 UI 外部外部 store（`holographic-ui-store.ts`）：管理 `scrimOpen`（全息态快照蒙版聊天开关）、`scrimPinnedByStage`（区分运行完自动冻结与用户手动 `×` 关闭）、`activePopover`（`'workspace' | 'capabilities' | 'wallpaper' | 'brand' | 'tasks' | null`）、`activeWorkshop`（`'workspace' | 'capabilities' | 'wallpaper' | 'tasks' | 'design-tree' | null`）以及各中心的子页签（`capabilitiesTab`、`pluginSettingsId`、`workspaceFilter`）。
  - 扩展 `BrowserOcclusionFlags` 增加 `scrimChat`、`contextualOverlay`、`fullscreenWorkshop`，并在 `BrowserPane.tsx` 中统一消费（5 步遮挡协议：定格静态占位快照 → `hideBrowser()` → 暗化蒙版 + 交互层 → 恢复条件满足 → `showBrowser()`）。
  - `tree-store.ts` 废除 `panel` 窄布局：`nodeTreeLayout` 始终收敛为 `'full'`（`openNodeTree` / `setNodeTreeLayout` 不再进入 `panel` 态）。
- **Chat 正文与无框呼吸工具条（`src/main/{ToolBatch,ToolRow,RunStatus,ParallelRail,TodoRail,GoalStatusBar,TaskStrip,DesignTreeAnchor}.tsx` + `src/styles/{tool-batch,tool-cards,run-status,parallel,todo-rail,task-strip,chat}.css`）**：
  - 保留 `.user`、`.response-body`（3px 蓝轨）、`.markdown-body`、`.quick-replies`、`.composer > .ask`。
  - `.tool-batch` 与 `.tool-card`（`ambient` / 默认）去框去点，头/行基准透明度 `0.60`，运行态执行 `1.35s ease-in-out` `0.60 → 0.18 → 0.60` 呼吸关键帧，展开左侧 `1px solid var(--border)` 引导线。
  - `RunStatus` 在正常聊天页工具运行态保持静默（仅保留 `<UiSlot id="chat.run-status" />` 挂载，不渲染顶部重复状态行）。
  - `ParallelRail` 仅渲染未聚焦纯微点，`hover`/`focus-visible` 浮现标题与计数。
  - `TodoRail`、`GoalStatusBar`、`TaskStrip`、`DesignTreeAnchor` 均采用无框 `60%` 单行轨，闲置零 DOM。
- **跟随式设置中心与工坊（`src/main/{ModelPicker,ReasoningPicker,BrandMark}.tsx`、`src/command/CommandPalette.tsx`、`src/components/HitlDialog.tsx`、`src/overlays/{capabilities,wallpaper,brand}/*`）**：
  - 所有组件调用宿主接口一律只通过 `src/agent/tui-host-api`（`index.ts`），严禁绕过 barrel 导入子文件或 `tui-host-transport`。
  - 通过语义包装保留 `settings.*`（19 个）与 `dialog.*`（11 个）槽位，并确保 `Settings.tsx` 在第三方插件或旧动作触发 `dialog === 'settings'` 时依然可用。
- **全屏节点树 + 网盘同步球 + 工作区/任务中心（`src/overlays/nodetree/*`、`src/overlays/workspace/*`、`src/overlays/tasks/*`）**：
  - 拆分 `NodeTreeWorkspace.tsx`（抽离 `NodeTreeDetailSection.tsx`）使文件行数保持 `<650` 行（消除 >800 行 god-file）。
  - `NodeTreeVitals.tsx` 的 `VitalsSheet` 内联挂载 `<UiSlot id="settings.netdisk"><NetdiskPanel /></UiSlot>`。
  - `WorkspacePopover` 挂载 `SessionList`、`SidebarArrange`、`TreeTimeline`、`WorkspaceActions`、`PluginSlot`、`ModeDock` 并承接全部 12 个 `sidebar.*` `<UiSlot>`；`TasksPopover` 承接 `<UiSlot id="chat.side-pane">` + `SidePane`。
- **全息全屏舞台与壳层集成（`src/main/{Stage,ChatPage,Composer,Transcript}.tsx`、`src/browser/BrowserPane.tsx`、`src/sidebar/FocusSidebar.tsx`、`src/App.tsx`、`src/sidebar/ModeDock.tsx`、`src/styles.css`、`src/overlays.css`、`src/slash/tui-commands.ts`、`src/store/{api-slash,api-send,provider}.ts(x)`）**：
  - `App.tsx` 不再挂载常驻 `StandardSidebar` 列与 `SidePaneRail` 列；`mode === 'focus'` 下 `Stage` 铺满 100% 视口，`FocusSidebar` 作为默认折叠的兼容 HUD/槽位容器保留 11 个 `focus.*` `<UiSlot>`。
  - 新增样式文件按 `styles.css`（主壳）与 `overlays.css`（浮层）的级联约束注册，确保 `base.css` 居中前、`ui-primitives.css` 居中末、`#waw-plugin-css` 始终在 `<head>` 最末生效。

## 2. Design Details & Contracts

### 2.1 `holographic-ui-store.ts` 状态契约

```ts
export type ContextualPopover =
  'workspace' | 'capabilities' | 'wallpaper' | 'brand' | 'tasks' | null
export type FullscreenWorkshop =
  'workspace' | 'capabilities' | 'wallpaper' | 'tasks' | 'design-tree' | null
export type CapabilitiesTab = 'plugins' | 'tools' | 'skills' | 'modules' | 'workflows' | 'discover'

export type HolographicUiState = {
  /** 全息舞台（mode === 'focus'）上定格快照 + 暗化蒙版 + 居中展开聊天页是否打开 */
  scrimOpen: boolean
  /** 刚刚完成一次运行并自动展开了蒙版（用户可点蒙版或 × 切回全屏舞台） */
  scrimAutoFrozen: boolean
  /** 全屏舞台是否可恢复（曾在当前会话打开过 Stage 或有活动/就绪舞台面） */
  stageAvailable: boolean
  activePopover: ContextualPopover
  activeWorkshop: FullscreenWorkshop
  capabilitiesTab: CapabilitiesTab
  /** 在能力弹窗或中心内点开某个插件的行内设置 */
  pluginSettingsId: string | null
  /** Focus HUD（保留 focus.* 插件槽位的折叠抽屉） */
  focusHudOpen: boolean
}
```

### 2.2 108/108 `UI_SLOT_IDS` 兼容宿主分布（零死 ID、零未知 ID）

| 槽位族                                              | 数量 | 新版渲染宿主（`.tsx`）                                                                                                                                                                                      | 说明                                                                            |
| :-------------------------------------------------- | :--- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------ |
| `app`, `app.body`                                   | 2    | `App.tsx`                                                                                                                                                                                                   | 原位保留                                                                        |
| `titlebar*`                                         | 3    | `TitleBar.tsx`                                                                                                                                                                                              | 原位保留                                                                        |
| `sidebar*`                                          | 12   | `WorkspacePopover.tsx` (`sidebar`, `sidebar.mark`, `sidebar.plugin-slot`, `sidebar.actions`, `sidebar.mode-dock`) + `SessionList.tsx` (4) + `SidebarArrange.tsx` (1) + `TreeTimeline.tsx` (2)               | 零常驻左侧栏；打开弹窗/中心时完整渲染                                           |
| `focus.*`                                           | 11   | `FocusSidebar.tsx`（由 `App.tsx` 以默认折叠 HUD 容器挂载）                                                                                                                                                  | 全屏舞台 100% 宽度；HUD 展开/槽位覆盖不断裂                                     |
| `chat*`                                             | 20   | `ChatPage.tsx`、`Transcript.tsx`、`GoalStatusBar.tsx`、`TodoRail.tsx`、`TaskStrip.tsx`、`RunStatus.tsx`、`Composer.tsx`、`TasksPopover.tsx` (`chat.side-pane`)、`BrowserPane.tsx`、`GithubDiscoverPane.tsx` | `chat.side-pane` 归入浮动任务弹窗；`chat.run-status` 在常规聊天页对运行工具静默 |
| `transcript*` / `response*` / `tool*` / `thinking*` | 18   | `Transcript.tsx`、`ResponseCard.tsx`、`ToolBatch.tsx`、`ToolRow.tsx`、`SubagentCard.tsx`、`WorkflowRunCard.tsx`、`ThinkBatch.tsx`、`ThinkingBlock.tsx`                                                      | 原位保留，仅 `tool.*` 去框呼吸化                                                |
| `stage*`                                            | 9    | `Stage.tsx`、`BrowserPane.tsx`、`GithubDiscoverPane.tsx`                                                                                                                                                    | 100% 全屏全息舞台                                                               |
| `dialogs` / `dialog.*`                              | 11   | `Dialogs.tsx`                                                                                                                                                                                               | 原位保留                                                                        |
| `background-tasks`                                  | 1    | `BackgroundTaskPanel.tsx`                                                                                                                                                                                   | 原位保留                                                                        |
| `settings*`                                         | 19   | `Settings.tsx`（兼容兜底）+ 跟随式工坊/弹窗复用（`ModelPickerDialog`、`CapabilitiesCenter`、`WallpaperWorkshop`、`BrandMenuPopover`、`NodeTreeVitals`、`CommandPalette`）                                   | 19 个槽位均在 `.tsx` 覆盖且运行时可被跟随式宿主或插件兜底唤醒                   |
| `palette`, `plugin.overlays`                        | 2    | `CommandPalette.tsx`、`App.tsx`                                                                                                                                                                             | 原位保留                                                                        |

### 2.3 原生 WebView 5 步遮挡协议

`browserOccluded(flags)` 扩展后为：

```ts
export type BrowserOcclusionFlags = {
  dialog: boolean
  palette: boolean
  fullTree: boolean
  parallel: boolean
  taskPanel: boolean
  pendingHitl: boolean
  dialogRequest: boolean
  scrimChat?: boolean
  contextualOverlay?: boolean
  fullscreenWorkshop?: boolean
}
```

在 `BrowserPane.tsx` 中订阅 `holographic-ui-store`：只要 `scrimOpen`、`activePopover !== null`、`activeWorkshop !== null`、`pendingHitl !== null`、`dialogRequest !== null` 或其他任一覆盖层开启，立即渲染静止视觉占位层并调用 `hideBrowser()`；全部归零后同步 bounds 并 `showBrowser()`。

## 3. Risks & Mitigations

| Risk                                                                                                             | Impact                      | Mitigation                                                                                                                                                             | Enforced In                  |
| :--------------------------------------------------------------------------------------------------------------- | :-------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------- |
| R-01: 迁出 `StandardSidebar` / `SidePaneRail` 后 `ui-slot-coverage.test.ts` 失败                                 | 违反 108/108 硬不变量       | 在移除旧挂载前，先于 `T004` 在 `WorkspacePopover` 与 `TasksPopover` 完成所有 `sidebar.*` 与 `chat.side-pane` `<UiSlot>` 挂载；`Settings.tsx` 保持完整槽位兜底          | T004, T006, T007             |
| R-02: `NodeTreeWorkspace.tsx` (859L) 与 `tool-cards.css` (865L) 超过 800 行限制                                  | 违反无 god-file 规则        | `T004` 抽离 `NodeTreeDetailSection.tsx` 使其降至 `<650L`；`T002` 精简冗余白卡样式使 `tool-cards.css` 降至 `<760L`                                                      | T002, T004                   |
| R-03: 既有单测（`store-dialog.test.ts` / `store-side-pane.test.ts` / `browser-occlusion.test.ts`）因行为变更回归 | `vitest` 失败               | 保留 `dialog: 'settings'` 与 `side-pane`/`report-open` 在 reducer 中的既有状态契约（视觉改为浮动任务角标+弹窗响应 `sidePaneOpen`）；新遮挡字段使用可选布尔位兼容旧调用 | T001, T006, T007             |
| R-04: 组件直接导入 `tui-host-transport` 或域子文件                                                               | `pnpm lint` 边界检查失败    | 所有组件与新 `overlays/` 目录统一 `from '../../agent/tui-host-api'`（或 `../agent/tui-host-api`）                                                                      | T003, T004, T005, T006, T007 |
| R-05: 全息自动定格蒙版导致原生 WebView 遮挡点击劫持                                                              | 用户无法点击蒙版聊天或 HITL | `scrimOpen` 直接驱动 `BrowserOcclusionFlags.scrimChat`，并确保 `hideBrowser()` 先于蒙版交互层生效                                                                      | T001, T005                   |

## 4. Execution Strategy & Wave Graph

```text
Wave 1: [T001] Foundation Contracts, Holographic UI Store, Occlusion & NodeTree Fullscreen Policy
           │
           ├───────────────────┬───────────────────┐
           ▼                   ▼                   ▼
Wave 2: [T002]              [T003]              [T004]     (100% Disjoint Owned Paths)
     Pillar 0 &          Contextual          NodeTree Fullscreen,
    Unboxed Tools       Settings Hubs        Netdisk Orb, Workspace
    & Quiet Rails       & Workshops          & Tasks/Design Stages
           │                   │                   │
           └───────────────────┴───────────────────┘
                               │
                               ▼
Wave 3:                     [T005]
                Holographic Fullscreen Stage, Scrim Chat,
               Action Stream Anchors & 5-Step WebView Occlusion
                               │
                               ▼
Wave 4:                     [T006]
                App.tsx Zero-Sidebar Shell, CSS Cascade,
                  Slash Routing & ModeDock Retirement
                               │
                               ▼
Wave 5:                     [T007]
               Regression Tests, 108/108 Slot Gate, Build & Lint
```
