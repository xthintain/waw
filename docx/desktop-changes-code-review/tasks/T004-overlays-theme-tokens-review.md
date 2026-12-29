# T004: 浮层 Esc 顺序、弹窗关闭切换、远端项目及亮/暗主题 Token 审计（`29332bb7` + `16e64172` + `d5dfe9c9`）

- **Mode**: `READ-ONLY`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `research`
- **Workspace**: `inherit`
- **Depends On**: `-`

## Goal

对提交 `29332bb7`、`16e64172`、`d5dfe9c9` 涉及的全局 Esc 分发、浮层状态机、工作区/能力浮层、模态框与会话列表交互、全局 `z-index` 层叠矩阵以及亮/暗主题 CSS token 替换进行彻底的只读 Code Review 审计。

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Plan reference: `/home/xthintain/gitRepo/waw/docx/desktop-changes-code-review/plan/PLAN.md`
- Target Commits:
  - `29332bb77ce48487fe66ab077e7f562579a3ff77` — `fix(desktop): fix overlay Esc order, popover toggle and remote select`
  - `16e64172...` — `fix(desktop): replace hardcoded light colors in composer and ctx-line`
  - `d5dfe9c9...` — `fix(desktop): raise modal z-index, close popover on switch and sync themes`
- Audited Files（精确文件清单，均为 `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/` 下路径）：
  1. `store/provider.tsx`
  2. `agent/holographic-ui-store.ts`
  3. `overlays/workspace/WorkspacePopover.tsx`
  4. `overlays/capabilities/CapabilitiesPopover.tsx`
  5. `components/Dialogs.tsx`
  6. `sidebar/SessionList.tsx`
  7. `styles/dialogs.css`
  8. `styles/composer.css`
  9. `styles/chat.css`
  10. `styles/markdown.css`
  11. `styles/subagent-card.css`
- Read-Only Cross-Reference Context（仅用于核对 Esc/点击关闭/主题变量/层叠顺序一致性，不修改）：
  - `29332bb7` 修改的其余文件：`agent/holographic-ui-store.test.ts`、`holographic-overhaul.test.tsx`、`main/Stage.tsx`、`overlays/brand/BrandMenuPopover.tsx`、`overlays/capabilities/CapabilitiesCenter.tsx`、`overlays/tasks/DesignTreeStage.tsx`、`overlays/tasks/TasksCenter.tsx`、`overlays/tasks/TasksPopover.tsx`、`overlays/workspace/WorkspaceCenter.tsx`
  - `desktop/agent-desktop/src/styles.css`（全部 `:root` 与 `[data-theme='dark']` 及预设主题 CSS 变量定义）
  - `desktop/agent-desktop/src/overlays/hitl.css`、`overlays/settings-controls.css`、`overlays/parallel.css`、`styles/ui-primitives.css`、`styles/sidebar.css`、`styles/app-shell.css`
  - `desktop/agent-desktop/src/sidebar/RowMenu.tsx`、`components/dialogs/RequestDialog` / `HitlDialog`、`store/reducer/sessions.ts`

## Owned Paths (Strict Scope)

- Allowed to modify: **NONE（严格只读审计任务）**
- Forbidden / Non-goals:
  - **严禁**修改任何源码、样式、测试或文档文件。
  - **严禁**运行构建命令、测试写入或 `git commit` / `git push`。

## Audit Checkpoints（逐项核查并给出源码证据）

1. **Esc 关闭优先级与焦点陷阱（`provider.tsx` & `holographic-ui-store.ts`）**：
   - 检查 `provider.tsx` 尾部的 `onKeyDown` `Escape` 分支以及依赖项：
     - 完整优先级：`getPendingHitl() !== null || getDialogRequest() !== null` -> `state.palette` -> `state.dialog` -> stale `scrimOpen` 清理 -> `dismissTopOverlay()`（`pluginSettingsId` -> `activeWorkshop` -> `activePopover` -> `scrimOpen`）-> 命令快捷键等。
     - **重点核查闭包陈旧（Stale Closure）或竞态**：`onKeyDown` 的 `useEffect` 依赖数组里是否正确包含 `state.palette`、`state.dialog` 等？或者是否误用 `state.palette` 而非 `stateRef.current.palette`？
     - 当 `RowMenu`（右键菜单）、`ThemeSelect` 下拉框、内联 `UserMessage` 编辑框或某 `<input>`/`<select>` 打开时按 `Escape`，事件冒泡顺序如何？是否会导致「先关了背后整个 popover/dialog，菜单本身却没拦截」或「同时关闭两层」？
     - 当 `CapabilitiesPopover` 打开且 `pluginSettingsId` 打开时，`dismissTopOverlay()` 先置 `pluginSettingsId = null` 并返回 `true`；如果 `pluginSettingsId` 在某种异常路径下残留而 `capabilities` 未打开，`dismissTopOverlay()` 清掉 `pluginSettingsId` 后会 fall-through 继续关闭下一层——核实是否还有其他组合（如 `openWorkshop` / `openPopover`）会让 `pluginSettingsId` 残留？
     - 检查 `Dialogs.tsx`、`WorkspacePopover.tsx`、`CapabilitiesPopover.tsx` 等模态/浮层的焦点管理（打开时是否聚焦内部、Esc 关闭后是否恢复焦点到触发按钮、是否存在焦点陷阱或 Tab 逸出背景页面）。

2. **外部点击判断漏洞（`WorkspacePopover.tsx`、`CapabilitiesPopover.tsx` 等）**：
   - 对比 `WorkspacePopover.tsx`（使用全屏 `.holo-popover-backdrop` `onMouseDown={() => closePopover()}` + 内部 `onMouseDown={(e) => e.stopPropagation()}`）与 `CapabilitiesPopover.tsx`（无 backdrop，使用 `document.addEventListener('mousedown', onPointer)` 判断 `rootRef.current?.contains(target)` 与 `target.closest('.composer-cap-btn')`）：
     - 如果用户在 `CapabilitiesPopover` 内点击一个**点击后会被立刻卸载的元素**（例如点击切换 `activeSection` 的返回键、或触发列表重排的开关），`mousedown` 在卸载前还是 `click` 触发后？以及在插件设置内打开 `ThemeSelect`（portal 到 `body` 的 `.theme-select-menu`）或 `<select>` 时，点击下拉菜单项是否会因为不在 `rootRef.current` 内而**直接把整个 `CapabilitiesPopover` 关闭**（对比 `WallpaperPopover` 特意加了 `target.closest('.theme-select-menu')`）！
     - 在 `WorkspacePopover` 中打开 `RowMenu`（如果 portal 到 `body`，查看 `RowMenu.tsx` 实现）并点击菜单项，或打开 `WorkspacePopover` 时点击页面另一处打开的触发器，`.holo-popover-backdrop` 是否拦截了指针事件导致无法一键切换到另一个浮层？

3. **远端无会话项目切换与边界（`WorkspacePopover.tsx`）**：
   - 检查 `selectRemoteProject(project)`：
     - 当 `existing` 存在时：`dispatch({ type: 'select-project', id: project.id })` 并 `setProjectExpanded(project.id, true)` + `closePopover()`。检查 `reducer/sessions.ts` 的 `select-project` 是否会把 `activeSessionId` 切到该项目的会话（还是当有多个会话/全部归档会话时选到归档会话？）。
     - 当 `existing` 不存在（无会话的远端项目）且 `isTuiHostConnected()` 为真时：`tuiNewSession({ projectId: project.id, title: '新会话' })` 是异步的——在请求尚未返回期间：
       - 用户连点两次同一个远程节点 pill 会不会并发创建两个 `'新会话'`？
       - `closePopover()` 放在 `.then()` 里：请求挂起时弹窗不关、甚至用户在等待期间手动关了弹窗或切到别的会话，等 `.then()` 回来会突然 `add-session` 强行把 `activeSessionId` 切走！
       - `tuiNewSession` 若返回 `{ ok: false, id: undefined }`（未 reject 但无 `id`）时，走 `emptySession(project.id, '新会话', undefined, modelId)` 会产生仅在前端存在的孤立 UUID 会话，后续发送时能否正确对齐？

4. **`SessionList.tsx` & `Dialogs.tsx` 切项目/建会话关闭弹窗一致性**：
   - 检查 `d5dfe9c9` 在 `Dialogs.tsx`（`OpenDialog`、`CreateDialog`）与 `SessionList.tsx`（`newChatInProject`、点击会话行）中加入的 `closePopover()`：
     - `Dialogs.tsx` 的 `OpenDialog` / `CreateDialog` 关闭弹窗或打开项目后调用 `closePopover()`，确认 `dispatch({ type: 'select-project' | 'add-project' })` 是否已关闭 `state.dialog`？若用户是从 `WorkspaceCenter`（全屏 workshop）打开的弹窗，`closePopover()` 不会关闭 `activeWorkshop` 吧？
     - `SessionList.tsx` 的 `newChatInProject` 在 `isTuiHostConnected()` 为真时同样把 `dispatch('add-session')` 和 `closePopover()` 放在异步 `.then()` 内，而且没有 `.catch()`！如果 `tuiNewSession` 网络/IPC reject，会造成什么后果（unhandled rejection + 弹窗无反馈）？
     - 检查 `SessionList.tsx` 里是否有其他入口（如 `TreeTimeline` 点击、新建并行会话跳转、`WorkspaceCenter` 内嵌 `SessionList` 等）在切换会话/项目时的弹窗关闭一致性。

5. **`z-index` 层级矩阵完整性（`dialogs.css` 等）**：
   - 对照全局 `rg -n "z-index:" desktop/agent-desktop/src/` 输出，梳理完整的层叠阶梯（含：`bg-layer`、`stage`、`wp-anchor`、`popover` 48、`node-tree` 50/60、`workshop` 52/55、`hitl` 60、`modal-back` 70、`settings-controls` `.theme-select-menu` 80、`parallel` 80、`ui-primitives` 300、`sidebar` `RowMenu` 320、`app-shell` 500）：
     - `d5dfe9c9` 把 `dialogs.css` 第 4 行 `.modal-back` 提到了 `z-index: 70`，核实第 384 行或 `dialogs.css` 其他 `.modal-back` / `RequestDialog` / `HitlDialog` 是否一致？
     - `HitlDialog` (`z-index: 60`) 会不会反被 `modal-back` (`z-index: 70`) 遮挡（注意 `provider.tsx` 中 HITL Esc 优先级高于 `state.dialog`，但 `z-index` 却反过来了！）？
     - `RequestDialog` 的 `z-index` 在哪里定义，是否高于 `modal-back` (70) 与 `workshop` (55)？
     - `ThemeSelect` 下拉菜单（`z-index: 80`）在 `.modal-back`（70）之上，但在 `RowMenu`（320）与 toast/tooltip（300）之下；若 `ThemeSelect` 位于 `WallpaperPopover`（48）内且同一视口存在其他层，确认无遮挡断裂。

6. **亮/暗主题 CSS Token 遗漏与对比度检查（`16e64172` + `d5dfe9c9`）**：
   - 检查 `composer.css`、`chat.css`、`markdown.css`、`subagent-card.css`：
     - 用 `rg` 扫描这 4 个文件（以及关联的 `turn-footer.css` / `dialogs.css`）是否**仍有遗漏的硬编码颜色**（如 `#fff`、`#...`、`rgb(...)`、`rgba(...)`），区分合理用途（如阴影半透明、品牌色文字 `#fff` 配合 `var(--accent)`）与真实漏网硬编码。
     - 检查 `styles.css` 中 `[data-theme='dark']` 以及 `wallpaper-theme-data.ts` 预设主题是否均完整定义了这些 CSS 变量：`--surface`、`--surface-muted`、`--ink`、`--ink-soft`、`--muted`、`--faint`、`--border`、`--hover`、`--active`、`--accent`、`--ok`、`--warn`、`--danger`。
     - 重点检查替换后的 `color-mix(in srgb, ...)` 表达式（如 `color-mix(in srgb, var(--warn) 45%, var(--border))`、`.regenerate:hover` 等）在浅色、深色、高对比/壁纸毛玻璃主题下的边框与文字对比度。

7. **模块隔离与测试覆盖缺口**：
   - 检查 `WorkspacePopover`、`CapabilitiesPopover`、`Dialogs`、`SessionList` 是否存在绕过公开入口的依赖，或重复的 `newSession` / `selectRemoteProject` 逻辑散落多处。
   - 对照 `holographic-ui-store.test.ts` 和 `holographic-overhaul.test.tsx`，盘点缺失的回归测试（如 `CapabilitiesPopover` 内点击 `.theme-select-menu`、`WorkspacePopover` 无会话远程节点并发点击/host 断连、`HitlDialog` 与 `state.dialog` 同时存在时的 `z-index`/Esc 行为、`SessionList` `tuiNewSession` reject 处理等）。

## Verification Commands (Read-Only Only)

```bash
git show 29332bb7 --stat
git show 29332bb7
git show 16e64172
git show d5dfe9c9
rg -n "#[0-9a-fA-F]{3,8}|rgb\(|rgba\(" desktop/agent-desktop/src/styles/composer.css desktop/agent-desktop/src/styles/chat.css desktop/agent-desktop/src/styles/markdown.css desktop/agent-desktop/src/styles/subagent-card.css
rg -n "z-index:" desktop/agent-desktop/src/
```

## Output Format & Required Return Structure

按严重度分级输出全部发现：**`P0` / `P1` / `P2` / `Nit`**。每条发现必须包含：

- **标题与级别**
- **证据位置**（精确到 `file:line`）
- **触发路径**
- **最小修复建议**

并在末尾严格按以下字段回报：

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: `none`
- `SUMMARY`: 3–5 条核心发现摘要（附 `file:line`）
- `VERIFICATION`: 执行的只读命令、退出码与核实范围
- `RISKS_OR_NOTES`: 关联跨模块观察或测试缺口清单
