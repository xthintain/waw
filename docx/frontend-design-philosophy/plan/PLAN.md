# Technical Plan: Frontend Design Philosophy Gap Audit & Module Completion

## 1. Affected Files & Boundaries

All Tier 3 changes are strictly scoped to documentation and SVG design previews (zero edits to application source code):

| Target File                                                                                  | Role in Suite                                                                                                                                                                                                                                                                        | Owner Task |
| :------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------- |
| `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy.md`                             | Master design specification expanded with 100% module coverage matrix (M1–M10), Holographic HITL/`ui::present` occlusion protocol, `UiSlot` compatibility table, and `01`–`06` SVG links                                                                                             | `T001`     |
| `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy/05-workflows-trees-netdisk.svg` | Pure-SMIL animated SVG previewing Workflows LiteGraph stage, Engineering NodeTree workbench + inline Baidu Netdisk Sync Ring login/sync popover, and Design Tree confirmation/review stage                                                                                           | `T002`     |
| `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy/06-capabilities-hitl-tasks.svg` | Pure-SMIL animated SVG previewing Chat Plan/Goal single-line rail + top-right Tasks/Parallel anchors, Capabilities/Plugins mini-popover (`⚙` inline `PluginSection`) -> Fullscreen Skills/Usage/GitHub Discover Center, and Fullscreen HITL/`ui::present` over Frozen Snapshot Scrim | `T003`     |

## 2. Design Details & Contracts

### 2.1 Full-Repo 10-Family Relocation & Contextual Anchors

1. **M1 工作流（Workflows）**:
   - **Replaced entry**: `Settings → 工作流` (`WorkflowsPanel.tsx`) and standalone sidebar navigation `WorkflowsPage.tsx`.
   - **Contextual anchor**: Slash command `/workflow` or composer capability button opens a lightweight workflow quick-pick mini-popover (recent templates + 1-click run); clicking top-right `全屏详情` (`⤢`) or model-invoked `workflow::*` opens the **100% Fullscreen LiteGraph Workflow Holographic Stage** (`WorkflowCanvasEditor.tsx` + `LiteGraphHost.tsx` + templates/run history).
   - **In-chat feedback**: Active runs appear above `.ask` (`Composer.tsx`) as an unboxed single-line progress indicator (`WorkflowRunCard.tsx` / `WorkflowRunRail.tsx`) with `60% -> 18% -> 60%` opacity breathing while executing.

2. **M2 工程树 / 节点树工作台 + 百度网盘账号合一（Engineering NodeTree & Baidu Netdisk）**:
   - **Replaced layout**: Abolish the narrow right-docked `layout === 'panel'` mode in `NodeTreeWorkspace.tsx` (`App.tsx` `data-nodetree="panel"`) and standalone `Settings → 百度网盘` (`NetdiskPanel.tsx`).
   - **Contextual anchor**: In the Project Switcher mini-popover (`Ctrl/Cmd+P`), engineering-tree project rows surface the latest snapshot badge + quick `+ 快照` button (`SnapshotDialog`). Clicking the tree icon or `全屏详情` (`⤢`) expands directly into the **100% Fullscreen NodeTree Workbench** (`NodeTreeWorkspace.tsx` / `EngineeringTreePage.tsx`), uniting DAG branch lanes (`NodeTreeCanvas` / `CommitGraph`), file diff (`NodeTreeDiffView`), merge preview (`NodeTreeMergeSheet`), and node-bound conversation (`TreeConversationPage`).
   - **Settings follow consumer UI**: `NetdiskPanel.tsx` (AppKey/SecretKey credentials + QR device login + fallback auth code) merges directly into the popover opened by clicking the top-right **Sync Ring (`NodeTreeVitals.tsx` `SyncOrb`)**. When unauthenticated, the ring renders as a dashed hollow ring; clicking opens the in-place QR/credential popover without leaving the NodeTree stage.

3. **M3 执行树（Design Tree）**:
   - **Replaced layout**: Abolish persistent right-side `SidePaneRail` tab for `DesignTreePane.tsx`.
   - **Contextual anchor**: Present only when the active session has a `DesignTree`. Appears above `.ask` as an unboxed single-line anchor showing active node + progress; when any node is in `awaiting_confirmation`, the anchor breathes `60% -> 18% -> 60%` opacity (`--warn` `#9a5b00` / `#e0a44b` semantic tone). Clicking expands into a **Document-class Holographic Fullscreen/Scrim Review Stage** supporting section inspection, inline doc editing, dependency editing, `/design-tree/reject` feedback, and parallel execution controls (`tuiDesignTreeRunStart` / `tuiDesignTreeRunCancel`).

4. **M4 任务、汇报、定时任务与后台任务（Tasks, Reports, Schedules & Background Tasks）**:
   - **Replaced layout**: Abolish persistent `SidePane.tsx` / `SidePaneRail.tsx` when idle (zero DOM footprint / zero right column).
   - **Contextual anchor**: Only when live background tasks (`BackgroundTaskPanel.tsx`), active/pending schedules (`ScheduledTasks.tsx` / `SchedulesPanel.tsx`), workflow tasks (`TasksPanel.tsx`), or unread reports exist, a borderless micro-counter badge appears on the right of `.thread-head` beside context token stats and the WAW brand mark (`BrandMark.tsx`). Clicking opens a compact floating Tasks/Schedules/Reports popover (with `全屏详情` `⤢` to expand to panoramic task console, also reachable via `/task` or `/schedule`). Transient single-line status (`TaskStrip.tsx`) remains unboxed above `.ask` only while a task is actively streaming or awaiting attention.

5. **M5 并行子会话（Parallel Sessions）**:
   - **Preserved composer action**: While a main run is active, `.ask` preserves the dual action (`排队 / 并行`).
   - **Contextual anchor**: When parallel child sessions exist, a minimal borderless micro-dot rail (`ParallelRail.tsx` refactored to icon/dot-only when unfocused, revealing count/title on focus/hover) floats on the right viewport edge. Clicking opens `ParallelPanel.tsx` drawer; merged outcomes enter the main transcript as borderless `NoticeCard` / `SubagentCard` summaries.

6. **M6 工具与权限、内置指导 `usage`、内置 Skill `SKILL.md` 编辑器、插件市场、内核模块与 GitHub 生态发现**:
   - **Quick-access popover**: Composer capability entry (or `/tools`, `/skills`, `/plugins`, `/modules`) opens the **Capabilities & Plugins Mini-Popover** for 1-click toggles of plugins, MCP servers, skills, and kernel modules (`ModulesPanel.tsx`). Every installed plugin row carries an inline `⚙` trigger on the right to open that plugin's dedicated `PluginSection` config sheet in-place (no global Settings tree).
   - **Fullscreen detail center**: Clicking top-right `全屏详情` (`⤢`) opens the **Fullscreen Capabilities, Builtin Skill & GitHub Ecosystem Center**, unifying:
     - `BuiltinSkillsPanel.tsx` (`SKILL.md` live editor, AI polish, byte-limit check, restore default);
     - `ToolsPanel.tsx` (tool catalog + `usage` built-in guidance editor & AI polish);
     - `PluginsPanel.tsx` + `SkillMarketPanel.tsx` + `PluginManager.tsx`;
     - `GithubDiscoverPane.tsx` + `GithubDiscoverSettings.tsx` + `DiscoverDetailDrawer.tsx` (repo search, inspection, 1-click Skill/MCP install, PAT quota settings).
   - **Permission policies (`PermissionPanel.tsx`)**: Accessible both from the Capabilities Center tab and **contextually inline from the bottom of `HitlDialog.tsx`（「记住此类规则 / 权限策略…」）** when approving/denying shell or tool executions.

7. **M7 会话内嵌计划与目标轨（Plan / Goal / Spec）**:
   - **Zero-clutter idle state**: Zero DOM occupation unless `/plan`, `/goal`, or Spec index is active in the current session.
   - **Active state**: Renders as a deduplicated, unboxed single-line status rail directly above `.ask` (`TodoRail.tsx`, `GoalStatusBar.tsx`, `SpecIndex.tsx`, web `PlanPanel.tsx`). Clicking expands upward into the interactive TODO / Spec drawer without boxes or heavy borders.

8. **M8 人机协同审批与主栏画廊展示（HITL & `ui::present`）**:
   - **Normal Chat Page**: `ui::present` (`PresentGallery.tsx` / `PresentPanel.tsx`) renders as a sandbox-isolated gallery inside the chat column.
   - **Holographic Fullscreen Stage Coordination (`browser-occlusion.ts` contract)**:
     1. When `pendingHitl` or `dialogRequest` or `ui::present` arrives while a native Tauri child WebView (`BrowserPane.tsx`) or Document stage is fullscreen:
     2. Capture/freeze the underlying stage frame as a static snapshot (`Frozen Snapshot`);
     3. Invoke native `browser_hide` (extending `browserOccluded(flags)` in `desktop/agent-desktop/src/browser/browser-occlusion.ts` so native WebView never paints over or clickjacks DOM overlays);
     4. Paint a soft dark scrim (`rgba(13, 18, 26, 0.88–0.91)`) and present centered `HitlDialog` (with inline `记住此类规则 / 权限策略…`) or `PresentGallery`;
     5. Upon user response (`tuiRespond` / WS `hitl_response`), dismiss scrim and invoke `browser_show` to seamlessly resume live fullscreen execution.

9. **M9 字体排版、通用系统偏好、图形兼容守卫、宿主状态与命令栏兜底**:
   - **Typography & Zoom (`TypographyPanel.tsx`, `ThemeSelect.tsx`)**: Font family (`--app-font-family`, `--app-font-display`, `--app-font-mono`), font size (`--app-font-size`), optical UI zoom (`--app-zoom`), and light/dark/system theme merge into the bottom-right **Wallpaper & Appearance Corner Popover -> Fullscreen Visual & Typography Workshop** (extending `03-ambient-plugins-workspace.svg` workshop).
   - **Shell System Preferences (`GeneralPanel.tsx`, `GraphicsRow.tsx`, `TitleBar.tsx`, `NoticeBar.tsx`)**: Startup session restore, close-to-tray, language, Linux WebKit DMABUF hardware acceleration guard (`GraphicsRow.tsx`), About/Version, and Host reconnect/restart live in the compact **WAW Brand Mark Micro-Menu** (`BrandMark.tsx` / `TitleBar.tsx`).
   - **Host Health (`HostStatusBar.tsx`)**: Zero visual presence when connected; mounts a single unobtrusive top status line only on disconnect/error, clicking triggers host reconnect/restart diagnostics.
   - **Keyboard Hub & Web Multi-User (`CommandPalette.tsx`, `KeybindingsPanel.tsx`, `LoginPage.tsx`, `SessionsPage.tsx`)**: `CommandPalette` (`Ctrl/Cmd+K`) provides inline right-side key-capture rebinding per command (replacing standalone `KeybindingsPanel`) and instant jump to any contextual popover or fullscreen center. Web `LoginPage` auth & logout attach to the bottom user identity row of the top-left Workspace Switcher popover; Web `SessionsPage` (archived & full-history search) merges into the Workspace Switcher's `全屏详情` center (`03` SVG right column).

10. **M10 100% 插件开放度（`UiSlot` 与 CSS 顺序契约保留）**:
    - All stable slot IDs in `desktop/agent-desktop/src/plugin/ui-slots.ts` (`UI_SLOT_IDS`) remain 100% backward-compatible via explicit semantic relocation or compatibility aliases (while obeying `ui-slot-coverage.test.ts` 1-to-1 rendered vs. declared invariant when code changes are implemented later):
      - `chat.*`, `response.*`, `tool.batch`, `tool.row`, `tool.subagent`, `tool.workflow-run`, `thinking.*` -> preserved directly on the refactored borderless transcript & composer.
      - `stage.*`, `stage.browser`, `stage.github-discover`, `stage.tasks` -> map to Holographic Fullscreen Stages (`Browser/Document`, `Workflow LiteGraph`, `NodeTree`, `Capabilities/GitHub`, `Tasks Panoramic`).
      - `settings.*` (`settings.models`, `settings.typography`, `settings.workflows`, `settings.netdisk`, `settings.tools`, `settings.permissions`, `settings.builtin-skills`, `settings.plugins`, `settings.plugin-section`, `settings.modules`, `settings.general`, `settings.keybindings`, `settings.about`) -> map to their respective contextual popovers / fullscreen workshops (`UiSlot` compatibility wrapper preserves third-party `PluginSection` rendering).
      - `sidebar.*` & `focus.*` -> map to the Workspace Switcher popover & Fullscreen Workspace Center slots (`sidebar.project`, `sidebar.session`, `sidebar.timeline`, `sidebar.item-actions`), keeping zero-chrome idle footprint while preserving plugin injection hooks.
    - `desktop/agent-desktop/src/styles/base.css` public CSS custom properties (`--app-font-*`, `--app-zoom`, `--accent`, `--ok`, `--warn`, `--danger`, `--ink*`, `--surface*`, `--border`, `--window-edge`, `--think-*`) and `styles.css` CSS import ordering (plus `css-registry.ts` plugin overrides) remain invariant so wallpaper & UI plugins continue functioning with zero breakage.

### 2.2 Pure-SMIL SVG Technical Contract (`T002` & `T003`)

Both `05-workflows-trees-netdisk.svg` and `06-capabilities-hitl-tasks.svg` MUST strictly enforce:

- Root `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1440 860" font-family="'Segoe UI Variable Text', 'Segoe UI', 'Noto Sans CJK SC', 'PingFang SC', 'Microsoft YaHei UI', sans-serif">` with `<title>...</title>` and `<defs>` (matching `01`–`04` SVGs).
- **Zero `<style>` tags** anywhere in the SVG (`<style` count = `0`). Only pure native SMIL `<animate>` and `<animateTransform>`.
- **Non-initial phase visibility**: Phase 1 starts with `opacity="1"`; Phases 2..N start with explicit XML attribute `opacity="0"` so static SVG viewers at `t=0` never render overlapping screens.
- **Seamless phase cross-fades**: Cycle duration `18s` or `20s`, `repeatCount="indefinite"`, `keyTimes` ending at `1` returning cleanly to Phase 1 values (`values="...;..."`).
- **Explicit cursor path**: Cursor `<g transform="translate(X, Y)">` starts at an explicit non-`(0,0)` coordinate matching Phase 1 resting position and ends at the exact same coordinate at `keyTimes="1"`.
- **Inline code formatting**: Use `<tspan font-family="'Cascadia Mono', Consolas, 'Noto Sans Mono CJK SC', monospace" ...>` inside `<text>` lines; never guess fixed pixel `x` offsets next to proportional CJK text.
- **Visual baseline fidelity**:
  - User bubble `.user`: `#f2f6fb` fill, `#c9d7e8` 1px stroke, asymmetric `14px 14px 3px 14px` path.
  - Assistant `.response-body`: `#ffffff` fill, `#e2e8f0` 1px stroke, `2px 12px 12px 2px` path + left `3px` vertical gradient rail (`#3a7bc8 -> #2c5f97 -> #1e4a78`).
  - Tool rows: zero box borders, zero leading `●` dots, `60%` base opacity (`0.60 -> 0.18 -> 0.60` SMIL breathing while active).
  - Top-center status text: **only** visible on Fullscreen Holographic Stages (never in normal Chat Page state).
  - Corner/edge helper buttons: icon-only when unfocused; text reveals on cursor hover/focus.
  - Mini popovers: include top-right `全屏详情` button (`⤢`) highlighted before expanding to fullscreen.

## 3. Risks & Mitigations

| Risk                                                                                       | Impact                                                              | Mitigation                                                                                                                                 | Enforced In      |
| :----------------------------------------------------------------------------------------- | :------------------------------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------- | :--------------- |
| R-01: Missing or inaccurate symbol/file paths in the 10-family matrix                      | Tier 3 doc cites non-existent files or omits existing panels        | Every file path in `T001` is grounded in verified repo paths listed in `SPEC.md` and checked via verification script                       | T001             |
| R-02: `<style>` tag or overlapping `t=0` layers in new SVGs                                | Fails CSP-strict Markdown viewers or renders garbled frames at rest | Hard verification gate checks `<style` count `== 0`, XML validity via `xml.etree.ElementTree`, and explicit `opacity="0"` on Phases 2–4    | T002, T003       |
| R-03: Top-center status text or boxed/dotted tool bars leaking into normal chat frames     | Violates core design invariants                                     | Explicit phase-by-phase layout coordinates & checklists in `T002`/`T003` separating Fullscreen Stage top-center text from normal Chat Page | T001, T002, T003 |
| R-04: Disjoint `ownedPaths` violation or accidental edits to `01..04-*.svg` or source code | Breaks parallel execution isolation                                 | `T001`, `T002`, `T003` have strictly disjoint single-file `ownedPaths` and explicit forbidden list                                         | T001, T002, T003 |

## 4. Execution Strategy & Wave Graph

- **Wave 1 (Parallel, 3 disjoint atomic tasks)**:
  - `T001`: Expand `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy.md` (owns only the master `.md` file; references `./frontend-design-philosophy/05-workflows-trees-netdisk.svg` and `./frontend-design-philosophy/06-capabilities-hitl-tasks.svg` by exact contract filenames).
  - `T002`: Create `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy/05-workflows-trees-netdisk.svg` (owns only `05-*.svg`).
  - `T003`: Create `/home/xthintain/gitRepo/waw/docx/frontend-design-philosophy/06-capabilities-hitl-tasks.svg` (owns only `06-*.svg`).
- **Post-Wave 1 (Tier 1 Convergence Verification)**:
  - Verify `T001`, `T002`, `T003` outputs jointly: markdown links resolve to existing `01`–`06` SVGs, Prettier check passes on `.md`, XML/SMIL/zero-`<style>` checks pass on both `.svg` files, and `pnpm lint` exits `0`.
