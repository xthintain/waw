# T003: 壁纸弹窗/工作坊、主题绑定双向同步与全量背景渲染审计（`de82bc28` + `7a647cab`）

- **Mode**: `READ-ONLY`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `research`
- **Workspace**: `inherit`
- **Depends On**: `-`

## Goal

对提交 `de82bc28`（壁纸主题部分）与 `7a647cab`（`fix(desktop): show all wallpapers and custom backgrounds in popover`）涉及的 `WallpaperPopover.tsx`、`WallpaperWorkshop.tsx` 及 `wallpaper-workshop.css` 进行彻底的只读 Code Review 审计，核查与 `wallpaper` 插件的双向同步、ID 格式与分组解析、性能/滚动/portal 交互及测试缺口。

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Plan reference: `/home/xthintain/gitRepo/waw/docx/desktop-changes-code-review/plan/PLAN.md`
- Target Commits:
  - `de82bc28573434296aa484d5e737807bcf43e8d7`
  - `7a647cab9d2b8e28860ff66344d69e369cac97b7`
- Audited Files（精确文件清单，均为 `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/overlays/wallpaper/` 下路径）：
  1. `WallpaperPopover.tsx`
  2. `WallpaperWorkshop.tsx`
  3. `wallpaper-workshop.css`
- Read-Only Cross-Reference Context（仅用于验证插件侧契约与双向同步真实行为，不修改）：
  - `desktop/agent-desktop/src/plugins/wallpaper-store.ts`（`THEME_BINDINGS_KEY`、`makeLocalWallpaper` ID 前缀、`readThemeBindings`、`writeThemeBindings`、`clearThemeBindings`）
  - `desktop/agent-desktop/src/plugins/wallpaper-themes.ts`（`resolveTheme`、`bindTheme`、`groupForImage`、`THEME_NONE`、`DEFAULT_THEME_ID`）
  - `desktop/agent-desktop/src/plugins/wallpaper/entry.mjs` 与 `desktop/agent-desktop/src/plugins/wallpaper/wallpaper-ui.mjs`（插件如何监听 `storage` 事件、如何应用主题、如何注册 `api.backgrounds`）
  - `desktop/agent-desktop/src/components/settings/ThemeSelect.tsx`（`.theme-select-menu` portal 渲染位置、键盘/鼠标事件处理）
  - `desktop/agent-desktop/src/plugin/registry.ts`（`RegisteredBackground` 结构、`getBackgroundImages`）

## Owned Paths (Strict Scope)

- Allowed to modify: **NONE（严格只读审计任务）**
- Forbidden / Non-goals:
  - **严禁**修改任何源码、样式、测试或文档文件。
  - **严禁**运行构建命令、测试写入或 `git commit` / `git push`。

## Audit Checkpoints（逐项核查并给出源码证据）

1. **与 `wallpaper` 插件的双向同步（`THEME_BINDINGS_KEY`、`StorageEvent`、`api.backgrounds`）**：
   - 检查 `WallpaperPopover.tsx` 中的 `notifyWallpaperBindingsChanged()`：
     `window.dispatchEvent(new StorageEvent('storage', { key: THEME_BINDINGS_KEY }))`。
     核实插件端（`entry.mjs` / `wallpaper-ui.mjs`）如何响应此 `StorageEvent`：
     - 插件端是否读取 `event.key === THEME_BINDINGS_KEY` 后立即重新解析并应用主题 CSS token？还是只检查 `event.newValue`（注意手工构造的 `new StorageEvent('storage', { key })` 中 `newValue` 为 `null`，某些监听逻辑若判断 `newValue` 或 `storageArea === localStorage` 可能会忽略或误判为删除）？
     - 反向同步：当用户在 `WallpaperWorkshop` 内嵌的插件设置（`PluginSection` / 插件弹窗）或设置页中修改了壁纸/主题绑定后，`WallpaperPopover` **自身是否监听了 `StorageEvent`** 或插件事件来刷新 `bindingTick`？若 `WallpaperPopover` 仅依赖 `[current, open, bindingTick]`，当插件侧或跨标签页改了绑定而 `open` 未重开关时，显示状态是否会陈旧？
     - 检查 `WallpaperPopover` 使用的 `ThemeSelect` 下拉选择主题后：`applyPresetTheme(value)` 中若 `theme.wallpaperId` 对应的图片存在，会同时 `bindTheme(bindings, { kind: 'image', imageId: targetImage.id }, theme.id)` **并切换当前壁纸为 `targetImage`**；而若选 `THEME_NONE`，则绑定到 `current ? { kind: 'image', imageId: current.id } : { kind: 'default' }`！核实这种设计是否存在逻辑自相矛盾：
       - 用户当前正选中「极光」壁纸，想为「极光」切换一个主题却发现下拉选中的主题直接把壁纸切成了别的图（`theme.wallpaperId`）！
       - 或者 `targetImage` 存在时绑定了 `imageId: targetImage.id`，之后用户切回「极光」，「极光」的主题依然是旧绑定；而 `resetPresetThemes()` 只 `clearThemeBindings()` 并通知，会不会同步把外观或当前壁纸还原？

2. **`current.id.startsWith('local:')` 与实际 local id 格式核对**：
   - 检查 `WallpaperPopover.tsx` 第 115 行：`const isLocal = current.id.startsWith('local:')`。
   - 对照 `wallpaper-store.ts` (`makeLocalWallpaper`)、`wallpaper-ui.mjs`、`entry.mjs` 与 `wallpaper-store.test.ts` 中实际注册给 `api.backgrounds` 的本地壁纸 `id` 格式：
     - 若实际本地壁纸 ID 形如 `local-${now.toString(36)}-...`（连字符 `-`）而非 `local:`（冒号 `:`），核实这是否会导致 `isLocal` 永远为 `false`，从而使所有用户上传的本地壁纸被 `groupForImage({ tone }, isLocal)` 错归类为 `'light'` 组而不是 `'local'` 组！
     - 同时核实 `RegisteredBackground` 类型中是否真的暴露了 `tone` 字段，还是 `(current as RegisteredBackground & { tone?: string }).tone` 实际上总是 `undefined`（导致连内置 `'deep'` 深色壁纸也全部退化为 `'light'` 组）！请查阅 `entry.mjs` 中 `registerBackground` 的真实字段来实证！

3. **Preset Theme 与用户外观模式（`app.appearance`）及自定义绑定冲突**：
   - 检查 `WallpaperPopover` 中「预设主题（`PRESET_THEME_OPTIONS`）」与「主题（`APPEARANCES`: `浅色` / `深色` / `系统`）」交互：
     - 选中深色系预设主题时，`app.appearance` 是否随之同步，还是两者各自为政造成视觉割裂（如 `data-theme='light'` 配合深色壁纸主题 token）？
     - 当 `bg === null`（纯色模式）时，`activePresetId` 返回 `bindings.default ?? DEFAULT_THEME_ID`，界面上仍显示预设主题选择器与色块（swatches），但纯色模式下预设主题是否实际生效？

4. **23+ 壁纸全量渲染性能、滚动裁剪与无障碍**：
   - 检查 `7a647cab` 移除 `.slice(0, 8)` 后渲染 `images.map(...)` + `wallpaper-workshop.css` 的 `.wp-thumb-grid`（`max-height: 158px; overflow-y: auto`）：
     - 如果 `images` 中包含用户上传的本地图片（无 `thumbUrl` 时回退到几百 KB 的 `dataUrl` Base64）以及 20+ 张内置壁纸图片，全量以 `backgroundImage: url(...)` 同步渲染在 popover 打开瞬间是否造成解码卡顿/内存占用？是否缺少懒加载或异步解码？
     - `.wp-thumb-grid` 出现垂直滚动条时，高度 `158px`（大约 3 行缩略图）是否足够展示选中状态、滚动条在窄 `320px` popover 内是否挤压网格或导致 focus ring（`border: 2px solid var(--accent)`）被 `overflow: hidden` / `padding-right: 2px` 裁剪？
     - 检查 `.wp-thumb-label` 仅在 `:hover` / `:focus-visible` / `.on` 显示（`opacity: 0 -> 1`），无鼠标悬停设备上未选中的缩略图是否缺乏可见标签（`aria-label` 存在但视觉不可见），且 `rgb(15 23 42 / 0.72)` 遮罩下 `#fff` 文字在亮壁纸底部边缘的可读性。
     - 检查 `WallpaperPopover` 对 `data:image/` URL 拼接进 `url("${image.previewUrl ?? image.url}")` 时，如果用户图片文件名或 URL 包含引号/特殊字符是否有 CSS 引号逃逸风险（对比 `WallpaperWorkshop.tsx`）。

5. **`theme-select-menu` Portal 在 Popover 内点击不误关**：
   - 检查 `WallpaperPopover.tsx` 的 `document.addEventListener('mousedown', onPointer)` 逻辑与 `ThemeSelect.tsx`：
     - `if (target.closest('.theme-select-menu')) return` 是否足够安全？当在 popover **内部**打开 `ThemeSelect` 下拉菜单后，再去点击 `ThemeSelect` 外部的空白处（但仍在 `WallpaperPopover` 内，或直接点出 popover 外），`ThemeSelect` 自身和 `WallpaperPopover` 的事件顺序如何？
     - 为什么 `WallpaperPopover` 同时在根 `<div>` 上写了 `onMouseDown={(event) => event.stopPropagation()}` 又在 `document` 上监听 `mousedown`？当 `WallpaperPopover` 打开时，点击其他 popover 的触发按钮（如工作区按钮、能力按钮）时，`document` `mousedown` 先触发 `closePopover()`，随后按钮 `onClick` 触发 `togglePopover(...)` 能否正确切换而不发生闪关？
     - 检查 `WallpaperPopover` 在 Esc 键下打开了 `ThemeSelect` 下拉菜单时，按 `Esc` 是先关闭 `ThemeSelect` 下拉菜单，还是被 `provider.tsx` 的 `dismissTopOverlay()` 直接关闭整个 `WallpaperPopover`？

6. **`WallpaperWorkshop` 顺序、插件分段与重复控件风险**：
   - 检查 `WallpaperWorkshop.tsx`：
     - 组件顺序：`wp-preview-card` -> `wallpaperSections` (`PluginSection`) -> `wp-gallery-sec`（全量画廊） -> `TypographyPanel`。核实 `wallpaperSections`（即 wallpaper 插件自身注册的设置节）里是否已经包含了壁纸画廊 / 轮换 / 主题绑定 UI，从而导致在 `WallpaperWorkshop` 里出现**两套壁纸画廊或两套冲突的主题/轮换控件**！
     - 对比 `WallpaperPopover` 的 `SCRIMS` 文案（`柔和 / 平衡 / 清晰`）与 `WallpaperWorkshop`（`更柔和 / 平衡 / 更清晰`），以及 `WallpaperWorkshop` 缺失预设主题（`ThemeSelect`）选择器的问题。
     - 检查 `WallpaperWorkshop.tsx` 的 `wp-workshop-back` 未做键盘焦点陷阱与 `Esc` 返回焦点，以及 `wp-preview-bg` 使用原图 `current.url` 与缩略图 `previewUrl` 的一致性。

7. **测试覆盖缺口**：
   - 核实 `WallpaperPopover` 和 `WallpaperWorkshop` 是否有专门的组件测试（尤其是 `7a647cab` 全量展示、本地壁纸 `isLocal` 分组、与插件 `THEME_BINDINGS_KEY` 双向同步、`ThemeSelect` portal 点击不误关等）。

## Verification Commands (Read-Only Only)

```bash
git show de82bc28 -- desktop/agent-desktop/src/overlays/wallpaper/
git show 7a647cab
rg -n "THEME_BINDINGS_KEY|registerBackground|local:|local-|theme-select-menu" desktop/agent-desktop/src/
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
