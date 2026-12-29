# T003: 壁纸弹窗与工坊缺陷修复（`local-` / 下拉阻断 / `StorageEvent` / 语义与去重）

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Wave**: `1`
- **Depends On**: `-`
- **Audit Findings**: `[T003 F-01]`, `[T003 F-02]`, `[T003 F-03]`, `[T003 F-04]`, `[T003 F-05]`, `[T003 P2]` (`url(${JSON.stringify(...)})` 与文案统一)

## Goal

修复 `WallpaperPopover` 与 `WallpaperWorkshop` 中的本地壁纸分组前缀错误、内部点击阻断 `ThemeSelect` 关闭、缺少 `StorageEvent` 反向同步、预设主题语义/文案不对称与无确认还原、以及工作坊双画廊重复问题。

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Plan reference: `/home/xthintain/gitRepo/waw/docx/desktop-changes-remediation/plan/PLAN.md`
- Relevant files:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/wallpaper/WallpaperPopover.tsx` (lines 1-340)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/wallpaper/WallpaperWorkshop.tsx` (lines 1-190)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/wallpaper/wallpaper-workshop.css` (lines 150-390)
  - 只读对照：`/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugins/wallpaper-store.ts` (`makeLocalWallpaper` 使用 `local-` 前缀、`LOCAL_KEY`、`THEME_BINDINGS_KEY`)
  - 只读对照：`/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugins/wallpaper/wallpaper-ui.mjs` (line 130-137 两步确认 `确认清除？`；line 155 `套用「...」主题（含壁纸）`)
  - 只读对照：`/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/components/settings/ThemeSelect.tsx` (lines 76-81 `document` `mousedown` 关闭下拉菜单)

## Owned Paths (Strict Scope)

- Allowed to modify / create:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/wallpaper/WallpaperPopover.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/wallpaper/WallpaperWorkshop.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/wallpaper/wallpaper-workshop.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/wallpaper/wallpaper-overlays.test.tsx` (new)
- Forbidden / Non-goals:
  - **禁止**修改 `src/plugins/wallpaper/*`、`src/components/settings/ThemeSelect.tsx`、`src/styles/*`。
  - **禁止**运行 `git commit` / `git push`。

## Preserved Invariants

- 不改变 `THEME_BINDINGS_KEY` 存储结构与 `wallpaper-themes.ts` 解析优先级。
- 点击 `WallpaperPopover` 内部或 `ThemeSelect` 浮层选项（`.theme-select-menu`）或 `.wp-anchor` 时，不能误关 `WallpaperPopover`。
- 当壁纸插件未提供 `PluginSection`（或插件被禁用）时，`WallpaperWorkshop` 仍能降级展示内置 `.wp-gallery-sec`。

## Implementation Steps

1. **修复 `[T003 F-01]`（`WallpaperPopover.tsx:115-116`）**：
   - 将 `current.id.startsWith('local:')` 改为 `current.id.startsWith('local-')`。
   - 直接读取 `current.tone`（`RegisteredBackground` 已继承 `BackgroundImage.tone?: string`），移除冗余类型断言。
2. **修复 `[T003 F-02]`（`WallpaperPopover.tsx:168` & `WallpaperWorkshop.tsx:74,80`）**：
   - 移除 `WallpaperPopover.tsx` 根 `<div className="wp-popover">` 上的 `onMouseDown={(event) => event.stopPropagation()}`（其自身 `document` `mousedown` 已检查 `rootRef.current?.contains(target)`，去掉 `stopPropagation` 后点击弹窗内空白处即可正常关闭打开中的 `ThemeSelect` 下拉框）。
   - 在 `WallpaperWorkshop.tsx` 移除 `.wp-workshop` 上的 `onMouseDown={(event) => event.stopPropagation()}`，并将 `.wp-workshop-back` 改为 `onMouseDown={(event) => { if (event.target === event.currentTarget) closeWorkshop() }}`。
3. **修复 `[T003 F-03]`（`WallpaperPopover.tsx`）**：
   - 增加 `useEffect` 监听 `window` 的 `'storage'` 事件：当 `event.key === THEME_BINDINGS_KEY || event.key === LOCAL_KEY || event.key === null` 时触发 `setBindingTick((v) => v + 1)`，确保插件设置页、斜杠命令或跨标签页改写绑定后弹窗回显同步更新。
4. **修复 `[T003 F-04]`（`WallpaperPopover.tsx`）**：
   - **语义与文案对齐**：
     - 将标签/提示明确为「预设主题（含壁纸）」（并在 `PRESET_THEME_OPTIONS` 或控制行说明切换预设主题会同步应用对应壁纸）。
     - 对称性修正：当处于纯色模式（`!current` / `bg === null`）时，不再误把 `bindings.default` 的预设主题与色块当作当前生效主题（纯色模式无壁纸主题：`ThemeSelect` 传 `disabled={!current}` 或占位「纯色模式不使用主题」，`activePreset` 在 `!current` 时为 `null`）；或者允许在纯色下选预设直接切到该主题及其壁纸，同时选 `THEME_NONE` 在 `current` 存在时绑定当前图 `THEME_NONE`、在 `!current` 时绑定 `default` 为 `THEME_NONE`——注意确保：**选任意预设主题会切到该主题含壁纸；选 `THEME_NONE` 清除当前壁纸主题效果，且文案显式标注「预设主题（含壁纸）」**。
   - **两步确认 `resetPresetThemes`**：
     - 增加 `const [confirmReset, setConfirmReset] = useState(false)`（弹窗关闭或超过 3s 自动复位），首次点击「还原默认」变为「确认还原？」，再次点击才执行 `clearThemeBindings(); notifyWallpaperBindingsChanged(); setBindingTick(...)`。
5. **修复 `[T003 F-05]`（`WallpaperWorkshop.tsx:141-181`）**：
   - 计算 `const hasPluginGallery = wallpaperSections.some((sec) => sec.pluginId === 'wallpaper' && Boolean(sec.render))`。
   - 仅当 `!hasPluginGallery` 时渲染 `.wp-gallery-sec`，消除与 `PluginSection` 内 `ThemeBar + GalleryGrid` 的双画廊重复。
   - 对齐 `WallpaperWorkshop.tsx` 的 `SCRIMS` 文案为 `柔和 / 平衡 / 清晰`（与 `WallpaperPopover.tsx` 一致）。
6. **修复 CSS `url()` 转义与滚动细节（`WallpaperPopover.tsx`、`WallpaperWorkshop.tsx`、`wallpaper-workshop.css`）**：
   - 两处 `backgroundImage` 均改用 `` `url(${JSON.stringify(image.previewUrl ?? image.url)})` `` 与 `` `url(${JSON.stringify(current.url)})` ``。
   - 在 `wallpaper-workshop.css` 确保 `.wp-thumb-grid` 有轻微内边距（如 `padding: 2px`）避免选中态边框或焦点环在滚动容器边缘被裁剪，并添加 `.wp-hint-sub` 等小样式（如需要）。
7. **新增组件测试 `desktop/agent-desktop/src/overlays/wallpaper/wallpaper-overlays.test.tsx`**：
   - 覆盖 `local-` 前缀识别、内部点击不触发 `stopPropagation` 阻断 `ThemeSelect` 关闭、`StorageEvent` 触发回显刷新、`resetPresetThemes` 两步确认、`WallpaperWorkshop` 在有 `wallpaper` 插件节时不渲染重复 `.wp-gallery-sec`，以及含引号 URL 的安全转义。

## Verification Gate

- `pnpm --dir desktop/agent-desktop test -- src/overlays/wallpaper/wallpaper-overlays.test.tsx` -> expected: exit `0`。
- `pnpm --dir desktop/agent-desktop build` -> expected: `tsc --noEmit && vite build` exit `0`。

## Blocker Policy

若发现 `ThemeSelect` 在 `jsdom` 测试环境中因 `getBoundingClientRect` / `createPortal` 需要额外 mock，在 `wallpaper-overlays.test.tsx` 内局部 mock，不得修改 `ThemeSelect.tsx`。

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
