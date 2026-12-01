# 命令栏与设置 · 设计说明

配套设计稿：`command-bar.svg`（命令栏浮层，标准模式背景）、`settings.svg`（设置：标准大卡 + 专注紧凑浮层 + 插件分节小样）。风格沿用 `board.html` 的 token 与窗框（1440×860、radius 16、`#1c212b` / `#5c6572` / `#8a929e` / `#2c5f97`、Noto Sans CJK SC），遮罩/圆角/阴影对齐现有 `.modal`（`styles.css`）。本文件只定设计，未动实现代码。

## 命令栏（Command Palette）

### 唤起与关闭

| 入口         | 行为                                                        |
| ------------ | ----------------------------------------------------------- |
| `Ctrl/Cmd+K` | 全局唤起；输入框聚焦时也生效（`preventDefault` 阻断浏览器） |
| `Esc`        | 关闭，焦点还给唤起前的元素                                  |
| 点击遮罩     | 关闭（复用 `.modal-back` 交互）                             |

### 交互

- 打开即自动聚焦输入框；`↑↓` 移动高亮，`Enter` 执行，`Home/End` 跳首尾。
- 过滤：对命令 label 做不区分大小写的子串匹配（中文直接包含），空查询显示全部。
- 高亮：`#edf2f9` 圆角 8 + 左侧 3px accent 竖条（见 `command-bar.svg` 选中行）。
- 命令分四组渲染：会话 / 项目 / 视图 / 运行。仅运行中可用的命令（中断运行）在空闲时置灰而非隐藏。
- a11y：`role="dialog"` + 列表 `role="listbox"`，高亮项用 `aria-activedescendant` 跟踪。

### 命令清单（初版）

| id                  | 标签             | 快捷键   | 动作                         | 可用条件      |
| ------------------- | ---------------- | -------- | ---------------------------- | ------------- |
| command.new-session | 新建会话         | Ctrl N\* | 空会话并选中                 | —             |
| session.clear       | 清空当前会话记录 | —        | `clear-transcript`           | —             |
| project.open        | 打开项目…        | Ctrl O\* | `dialog: 'open'`             | —             |
| project.create      | 创建项目…        | —        | `dialog: 'create'`           | —             |
| remote.connect      | 远程连接…        | —        | `dialog: 'remote'`           | —             |
| view.standard       | 切换到标准模式   | Ctrl 1\* | `setMode('standard')`        | mode≠standard |
| view.focus          | 切换到专注模式   | Ctrl 2\* | `setMode('focus')`           | mode≠focus    |
| settings.open       | 打开设置         | Ctrl ,   | `dialog: 'settings'`         | —             |
| run.interrupt       | 中断运行         | Esc\*\*  | abort 当前回放（`abortRef`） | `running`     |

`*` 浏览器保留键，见下节约束。`**` Esc 中断仅在命令栏未打开且 `running` 时生效；栏开着时 Esc 先关栏，不冲突。

## 设置

### 入口（三处）

1. `Ctrl/Cmd+,`
2. 命令栏「打开设置」
3. 模式坞下方一行「齿轮 + 设置」（标准/专注两处 mode-dock 同款）——只做图标时被读成亮度键，故保留文字

### 形态

单一浮层组件，复用现有 modal 模式（`DialogKind` 加 `'settings'`，由 `Dialogs` 渲染）。宽度 `min(960px, calc(100% - 64px))`，内部左分节栏 + 右内容两列；窗口窄（<1100px）时收缩为紧凑版（640，无左栏、分节改顶部 chips）——对应 `settings.svg` 第二窗。Esc / × / 点遮罩关闭。

### 分节与字段（fixtures-only，不接后端）

| 分节       | 字段（控件）                                                                                                                                                                      |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 通用       | 外观（分段 浅色/深色/跟随系统）、语言（下拉）、启动时恢复上次会话（开关）、关闭窗口最小化到托盘（开关）、推理强度默认值（分段 轻/均衡/深入）、发送快捷键（分段 Enter/Ctrl+Enter） |
| 模型       | 默认模型（下拉，占位 fixture）、供应商一行                                                                                                                                        |
| 快捷键     | 键位表（名称 + 键帽，同 `settings.svg` 第二窗）；改键后续版本开放                                                                                                                 |
| 工具与权限 | shell 执行需批准（开关）、文件写入范围（分段 项目内/任意路径）、浏览器自动化（开关）                                                                                              |
| 插件       | 插件列表（名称 + 类型 chip MCP/Skill + 描述 + 状态点 + 启用开关）、添加插件（ghost 按钮）、脚注「演示数据；接入后端后与插件 Hub 同源」，见 `settings.svg` 第三窗                  |
| 关于       | 版本 0.1.0 · demo、仓库一行                                                                                                                                                       |

## 浏览器演示的快捷键约束

agent-desktop 目前跑在浏览器（vite :5190）。以下键浏览器已保留、页面无法可靠拦截：

- `Ctrl+N`（新窗口）、`Ctrl+O`（打开文件）、`Ctrl+T/W`、`Ctrl+1..9`（切标签）——mockup 保留 VS Code 习惯键位；浏览器 demo 接线时用命令栏 / Alt+N 兜底，Electron/webview 壳中再解绑为 Ctrl。
- `Ctrl+K`、`Ctrl+,`、`Esc`、`↑↓`/`Enter`——可 `preventDefault`，demo 即可用。

## 实现落点（确认设计后再动代码）

| 文件                             | 改动                                                                      |
| -------------------------------- | ------------------------------------------------------------------------- |
| `src/types.ts`                   | `DialogKind` 加 `'settings'`；`AppState` 不变（走 dialog）                |
| `src/store.tsx`                  | 无需新 action（复用 `dialog`）；命令执行走现有 dispatch                   |
| `src/command/registry.ts`        | 新增：命令表（id/label/group/shortcut/enabled/run）                       |
| `src/command/CommandPalette.tsx` | 新增：浮层 + 过滤 + 键盘导航，挂 `App`（与 `Dialogs` 并列）               |
| `src/components/Settings.tsx`    | 新增：`Dialogs` 内 `'settings'` 分支（两列/紧凑自适应）                   |
| `src/sidebar/ModeDock.tsx`       | 齿轮按钮（`dispatch({ type: 'dialog', dialog: 'settings' })`）            |
| `src/styles.css`                 | palette / settings 两段样式，沿用现有 token；键盘监听放桌面组件 useEffect |

无新增依赖；不接后端；fixtures 不动。
