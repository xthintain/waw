# T005: 浮层 `z-index` 层序与 `RequestDialog` / `HelpPanel` / `CapabilitiesPopover` 交互修复

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Wave**: `1`
- **Depends On**: `-`
- **Audit Findings**: `[T004 F-01]`, `[T004 F-02]`, `[T004 F-04]`, `[T004 P2]` (`CapabilitiesPopover` `.theme-select-menu` 外部点击保护)

## Goal

确立全局浮层的严格 `z-index` 阶梯、修复 `RequestDialog` 在 `danger: true` 时不聚焦弹窗与 `Escape` 失效、移除 `HelpPanel` 重复的 `window` `Escape` 监听，并修复 `CapabilitiesPopover` 内操作 `ThemeSelect` 下拉框被误判为外部点击关闭。

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Plan reference: `/home/xthintain/gitRepo/waw/docx/desktop-changes-remediation/plan/PLAN.md`
- Relevant files:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/dialogs.css` (line 4: `.modal-back`; line 384: `.request-back`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/command-palette.css` (line 3: `.palette-back`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/background-tasks.css` (lines 5-15: `.bgt-panel-back` 为 `display: contents`，`.bgt-panel` 为 `position: fixed`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/hitl.css` (line 4: `.hitl-back`)
  - 只读对照：`/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/parallel.css` (line 10: `.parallel-back` 已有 `z-index: 80`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/components/RequestDialog.tsx` (lines 16-55)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/components/HelpPanel.tsx` (lines 10-25)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/capabilities/CapabilitiesPopover.tsx` (lines 90-165)
  - 只读对照：`/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/store/provider.tsx` (lines 775-810 全局 Esc 优先级)

## Owned Paths (Strict Scope)

- Allowed to modify / create:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/dialogs.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/command-palette.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/background-tasks.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/hitl.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/components/RequestDialog.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/components/HelpPanel.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/capabilities/CapabilitiesPopover.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays-esc-zindex.test.tsx` (new)
- Forbidden / Non-goals:
  - **禁止**修改 `store/provider.tsx`、`overlays/parallel.css`、`overlays/settings-controls.css`（`.theme-select-menu` 已有 `z-index: 80`）。
  - **禁止**运行 `git commit` / `git push`。

## Preserved Invariants

- 严格遵守全局 `z-index` 层序：
  - `.modal-back`: `70`
  - `.palette-back` & `.bgt-panel`: `72`
  - `.hitl-back`: `75`
  - `.request-back`: `78`
  - `.parallel-back`: `80`（保持不变）
- 危险确认对话框（`RequestDialog` `danger: true`）默认焦点落于取消按钮而非危险确认按钮，防止误按 `Enter` 触发删除。

## Implementation Steps

1. **修正 `z-index` 阶梯**：
   - `styles/dialogs.css:4`：保持 `.modal-back { z-index: 70; }`。
   - `styles/dialogs.css:384`：`.request-back { z-index: 78; }`。
   - `overlays/command-palette.css`：为 `.palette-back` 增加 `z-index: 72;`。
   - `overlays/background-tasks.css`：`.bgt-panel-back` 是 `display: contents`，故在 `.bgt-panel` 规则中明确增加 `z-index: 72;`。
   - `overlays/hitl.css:4`：`.hitl-back` 从 `z-index: 60;` 提升至 `z-index: 75;`。
2. **修复 `RequestDialog.tsx`**：
   - 增加 `cancelRef = useRef<HTMLButtonElement>(null)` 并绑定到取消 `<button>`。
   - 在 `useEffect`（依赖 `[request?.id]`）中：
     - `prompt` 聚焦 `inputRef.current?.focus()`
     - `confirm` 且 `request.danger` 时聚焦 `cancelRef.current?.focus()`
     - `confirm` 且 `!request.danger` 时聚焦 `confirmRef.current?.focus()`
   - 增加 `useEffect` 在 `request` 打开时向 `window` 注册 capture 阶段 `keydown`（`window.addEventListener('keydown', onKey, true)`）：拦截 `Escape` 并 `event.preventDefault(); event.stopPropagation(); cancel()`（若 `window` capture 已处理，`div.request-modal` 上的冒泡 `onKeyDown` 可精简移除以免重复触发）。
3. **修复 `HelpPanel.tsx`**：
   - 删除 lines 14-19 冗余的 `useEffect` `window.addEventListener('keydown', onKey)`（以及不再使用的 `useEffect` import），由 `provider.tsx` 全局优先级栈统一在 `HitlDialog` / `RequestDialog` / `CommandPalette` 之后关闭 `state.dialog`。
4. **修复 `CapabilitiesPopover.tsx`**：
   - 在 `useEffect` 的 `onPointer` 外部点击判断中补充：`if (target.closest('.theme-select-menu')) return`（对齐 `WallpaperPopover.tsx`）。
   - 移除根 `.cap-popover` 上的 `onMouseDown={(event) => event.stopPropagation()}`（避免阻断内置 `PluginSection` 内 `ThemeSelect` 下拉菜单的 `document` 外部点击关闭）。
5. **新增测试 `desktop/agent-desktop/src/overlays-esc-zindex.test.tsx`**：
   - 验证 `RequestDialog` 在 `danger: true` 时聚焦取消按钮，且无论焦点在取消按钮或弹窗外元素上按 `Escape` 均能解析为 `null` 并阻断传播。
   - 验证 `HelpPanel` 挂载后不再注册覆盖全局的 `window` `Escape` 穿透（在模拟上层有拦截或 `CommandPalette` 先处理时不会穿透关闭）。
   - 验证 `CapabilitiesPopover` 打开且渲染 `ThemeSelect` 时点击 `.theme-select-menu` 选项不关闭浮层、点击浮层空白处不误关浮层且能收起下拉框。
   - 验证 CSS 规则中 `.modal-back` (`70`) < `.palette-back`/`.bgt-panel` (`72`) < `.hitl-back` (`75`) < `.request-back` (`78`) < `.parallel-back` (`80`)。

## Verification Gate

- `pnpm --dir desktop/agent-desktop test -- src/overlays-esc-zindex.test.tsx src/holographic-overhaul.test.tsx src/lib/dialog-request.test.ts` -> expected: exit `0`。
- `pnpm --dir desktop/agent-desktop build` -> expected: `tsc --noEmit && vite build` exit `0`。

## Blocker Policy

若发现 `holographic-overhaul.test.tsx` 对 `.cap-popover` `mousedown` 有耦合假设，查明原因后报告或在测试范围确认；不得越界修改 `provider.tsx`。

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
