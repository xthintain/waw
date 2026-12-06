# 插件前端扩展接口 · 契约设计

本文定 **agent-desktop 插件契约**：同一 `*.plugin.mjs` 双运行时（tui-host 内核半 + 浏览器 UI 半），以及 FE 消费的贡献点（UI 覆盖、CSS、背景、快捷键、设置栏目）。与 `command-settings.md` 的关系：那篇定命令栏与设置本体的交互，本篇定插件往这些面里注入内容的 API。UI 覆盖的完整 slot 目录与冲突语义见 `design/ui-openness.md`。

## 双运行时（与 TUI 对齐）

| 进程                 | `api.capabilities`          | 职责                                                                    |
| -------------------- | --------------------------- | ----------------------------------------------------------------------- |
| tui-host `:5191`     | `tools` `modules` `servers` | `tools.register` / `addServer` / `insertStage`；`GET /tools` 为目录真相 |
| 浏览器 agent-desktop | `ui` `extras`               | `mount` / `ui` / `css` / `command` / `settingsSection` / `backgrounds`  |

作者按 flags 分支；禁止把浏览器里的 `tools.register` 当成已接入 agent。**安装目录是 `~/.waw/tui/plugins/`，app 默认不装任何插件。** 内核（`GET /plugin-files`）报告的文件才算已安装；安装版只扫这个目录与 extras，从仓库起 host 时 checkout 的 `src/plugins/` 也算（开发方便）。`src/plugins/` 另外为需要 app 组件（`../components/…`）的插件提供浏览器半。Host：`GET /plugin-files`、`GET /plugin-source/:name`、`POST /plugins/control`。

## 注册入口（插件拿到的唯一对象）

```ts
// src/plugin/types.ts（拟）
export type PluginId = string

export interface DesktopPlugin {
  id: PluginId
  name: string
  backgrounds?: BackgroundContribution
  commands?: CommandContribution[]
  settingsSections?: SettingsSectionContribution[]
  panes?: PaneContribution[]
  surfaces?: SurfaceContribution[]
}

// 返回注销函数；重复 id 注册拒绝（dev 下 console.error）
export function registerPlugin(plugin: DesktopPlugin): () => void
```

贡献点全部可选；前端各消费面按「注册即出现、注销即消失」渲染，插件不需要碰任何内部模块。

### 侧栏页签与专注页（`panes` / `surfaces`）

```ts
export interface PaneContribution {
  id: string // 插件内唯一；最终 id 为 `pane:${pluginId}:${id}`
  label: string // 页签 / 模式坞显示名
  component: ComponentType // 真正挂载的 React 组件
  dock?: boolean // 在模式坞留一个入口（派发 `waw-open-pane`）
  icon?: string // 模式坞图标名（`src/components/ui/Icon.tsx`）
  order?: number // 小者在前；缺省按注册序
}

export interface SurfaceContribution {
  id: string // 插件内唯一；最终 id 为 `plugin:${pluginId}:${id}`
  label: string
  component: ComponentType
  order?: number
}
```

- `panes` 出现在标准模式右栏（与「设计树 / 任务与汇报」并列），`surfaces` 出现在专注模式的 Stage 页签（与「代码更改 / 控制台 / 任务」并列）。两者同名不同命名空间：页签存 `<domain>:<pluginId>:<id>`，同一插件可以只提供其中一边。
- 侧栏页签选择按会话持久化在 `localStorage['waw.sidePaneTab.<sessionId>']`；插件被注销或页签消失时 `resolveSidePaneTab` 回退到仍可用的页签（`src/agent/pane-tab-store.ts`，纯函数有单测）。
- Stage 的插件页恒为 ready，不参与 `preferredSurface` 的内置页自动抢焦点；`noteSurface` 遇到 `plugin:` 前缀不会改动当前页。
- 组件统一经 `PluginRender` → `ContributionBoundary` 挂载，一个贡献点崩溃只留下错误边界，不会带走整块壳。
- **当前只有 TS 内置插件**能用这两个贡献点（`registerPlugin` 在模块加载时调用，如 `src/browser/register.tsx`）；`*.plugin.mjs` 的 `extras` 暂未暴露 `pane` / `surface`。
- 内置浏览器就是第一个使用者：`id:'waw.browser'` 注册 side pane 与 stage surface 各一个，命令 `browser.open`、斜杠 `/browser [网址]`、设置节「浏览器」都由同一份插件声明。原生侧（`src-tauri/src/browser.rs`）是单例子 WebView，前端两个位置只是它的占位框。

### 挂载、打开与关闭

```ts
api.mount({ uiId, plugin, title, slot, render, lifecycle, pids, open?: boolean,
            size?: 'sm' | 'md' | 'lg' })
api.open(uiId)   // 重新打开一个已挂载的面板/浮层（保留组件状态）
api.close(uiId)  // 关闭但不卸载
```

- `open` 缺省 false：启动时挂载的 panel 不应自动占领侧栏。入口（命令/快捷键/侧栏按钮）在用户动作里 `api.open`。
- `size` 只影响 `slot:'overlay'`：`sm` 480px（默认）、`md` 640px、`lg` 820px；画廊/表格用 `lg`，确认框保持 `sm`。
- 浮层打开时 Esc 由宿主捕获并关闭最上层浮层，不会再触发全局 `run.interrupt`。

## 0. UI 覆盖接口（100% 开放）

壳层每个可见区域都有稳定 slot id（`src/plugin/ui-slots.ts`，`api.ui.slots()` 可枚举）。插件可以替换、包裹、前后插入或隐藏任意一块；未注册时 DOM 不多一个节点。

```ts
api.ui.replace(id, ({ children }) => node, { order?: number, when?: UiWhen }) // 整块替换
api.ui.wrap(id, ({ children }) => node, { order?, when? })                     // 包裹
api.ui.before(id, () => node, { when? })                                       // 前置兄弟
api.ui.after(id, () => node, { when? })                                        // 后置兄弟
api.ui.hide(id, { when? })                                                     // 令该块不渲染（最高优先级）
api.ui.slots()                                                                 // readonly string[]
```

- 全部返回注销函数；插件卸载/禁用时宿主按 `pluginId` 统一回收。
- `order` 默认 100，小者优先；同一插件重注册 replace 会替换自己的旧实现；不同插件胜不过时保留但 `console.error`。
- `when` 让覆盖只在该插件自己的设置满足条件时生效（见 §0.2）。
- 插件 render 是真正的 React 组件，可以用 hooks；render 应保持纯（不要在里面写存储/发请求）。
- 未知 id 或缺失 `render` 的注册被拒绝并 `console.error`。

完整 slot 表、顺序规则、隔离与示例见 `design/ui-openness.md`。

## 0.1 CSS 接口

```ts
const dispose = api.css.add(cssText, { when? })          // 追加一段；dispose 只移除这一段
api.css.set(key, cssText, { when? })                    // 命名 upsert（同 key 覆盖）
api.css.remove(key?)                                    // 删一个 key；无参删本插件全部
api.css.tokens({ '--accent': '#f00' }, { when? })       // --* 变量；值中出现 ; { } 或注释标记会被拒绝
```

- 所有插件样式合成到单个 `<style id="waw-plugin-css">`，按注册序排列，每条带 `/* pluginId:key */` 归属注释。
- CSS 是全局的（这是 100% 开放的要求）；插件用前缀/`:where()` 自保，宿主不改写选择器。
- 卸载时整段回退；`tokens()` 同样随插件卸载消失。

## 0.2 设置门控与设置读取

`when` 让侧栏/主页/设置页等结构性改动的开关交给用户：

```ts
type UiWhen =
  | string // 该设置 truthy
  | {
      setting: string
      equals?: unknown
      notEquals?: unknown
      oneOf?: readonly unknown[]
      truthy?: boolean
    }

api.ui.hide('sidebar', { when: 'compactSidebar' })
api.ui.replace('chat', renderHome, { when: { setting: 'homeLayout', equals: 'plugin' } })
api.css.set('skin', '…', { when: { setting: 'theme', oneOf: ['neon', 'compact'] } })
```

- 求值发生在**读取时**（slot 解析 / CSS 合成），所以插件工厂一执行就按持久化值生效、刷新后保留，不需要重放 `onChange`。插件异步 boot，注册前可能有一帧默认壳。
- 同窗口写入与其它窗口的 `storage` 事件都会立即让覆盖生效/失效。
- 设置记录就是 `settingsSection` 写的那份：`localStorage['waw:plugin:settings:{pluginId}']`。

插件也可以直接读写：

```ts
api.settings.get<T>(fieldId)          // 单个值（启动时用它恢复，而不是等 onChange）
api.settings.all()                    // 整份记录
api.settings.set(fieldId, value)      // 写入并立即触发所有 when 重新求值
api.settings.subscribe(values => …)   // 任何来源、任何窗口的变化
```

## 1. 背景接口

```ts
export type BackgroundFit = 'cover' | 'contain' | 'tile'
export type BackgroundMotion = 'none' | 'drift' | 'zoom'

export interface BackgroundImage {
  id: string
  label: string // 选择器里显示，如「极光」
  url: string // 仅允许 https: / blob: / data:image/*
  previewUrl?: string // 画廊缩略图（本地大图用它，避免每卡解码原图）
  fit?: BackgroundFit // 默认 cover
  motion?: BackgroundMotion // 默认 none；系统「减少动态效果」时自动静止
  position?: string // CSS background-position，默认 center；tile 时为 0 0
  tileSize?: string // fit=tile 的瓦片边长，默认 640px
}

export interface BackgroundContribution {
  pluginId: PluginId
  images: BackgroundImage[]
}

export interface BackgroundSelection {
  pluginId: PluginId
  imageId: string
  scrim: 'weak' | 'mid' | 'strong' // 白遮罩档：0.82 / 0.66 / 0.50
  fit?: BackgroundFit // 选择级覆盖
  motion?: BackgroundMotion
  position?: string
}

// store 状态：state.background: BackgroundSelection | null（null = 默认纯色）
// 选择持久化在 localStorage['waw:desktop:background']，重载后恢复；
// 插件停用/图片消失时 resolveBackground 返回 null（回退纯色），但选择保留。
```

**消费面**

| 位置                    | 行为                                                                     |
| ----------------------- | ------------------------------------------------------------------------ |
| 设置 → 通用「背景」     | 下拉列出全部来源（内置在前、插件在后，label 带插件前缀）+「清除」按钮    |
| 设置 → 通用「背景遮罩」 | 分段 更柔和/平衡/更清晰，写 `scrim`（数值映射见上表）                    |
| 命令栏                  | 「切换背景…」（列全部图片）、「清除背景」                                |
| `ChatPage`              | 聊天面板圆角区内：裁剪容器 `.chat-bg` + 可动层 `.chat-bg-layer` + 遮罩层 |

**规则**

- url 白名单：`https:` / `blob:` / `data:image/*`；控制字符、首尾空白直接拒绝。`blob:` 不持久，插件应避免把它写进选择。
- **tile 是真正的重复**（`background-repeat: repeat` + `tileSize`），不是把一张图拉伸。
- 动效只在 `.chat-bg-layer` 上做 transform；`.chat-bg` 负责裁剪，缩放不会溢出圆角。`prefers-reduced-motion: reduce` 时取消动画。
- 图片加载失败静默回退纯色（不渲染遮罩），不弹错。
- `backgrounds.add(images)` 按 `id` upsert；`backgrounds.remove(id)` 删除，若正好是当前选择则清空选择。
- 切换来源不清除 `scrim`；改 scrim 时保留 fit/motion/position 等选择级字段。

## 2. 快捷键接口（命令）

```ts
export interface CommandContribution {
  id: string // `${pluginId}.${name}`，全局唯一
  label: string // 命令栏 / 设置页显示名
  group?: string // 命令栏分组名，默认「插件」
  keys?: string // 'Ctrl+Alt+B'；缺省 = 仅命令栏可达
  enabled?: () => boolean // 缺省恒 true；false 时行置灰
  run: () => void | Promise<void>
}
```

**规则**

- 合并顺序：内置命令表 → 插件（按注册序）。**撞键时先注册者绑定保持**；后注册行在设置页标红（键帽 `#fdecea` + 文字 `#b42318`）并附「与「xxx」冲突」，不参与 keydown 分发，仅命令栏可达。
- 键位串规范化存储（`Ctrl+Alt+B`，比较前排序修饰键）；展示层 mac 把 `Ctrl`→`⌘`、`Alt`→`⌥`。
- 全局 keydown：命令栏开时先吃导航键（Esc 关栏）；空闲时命中绑定则 `preventDefault()` 后调 `run()`；`enabled()===false` 不分发。
- `run()` 抛错吞掉并 `console.error`（桌面壳暂无 toast）。

**消费面**：设置 → 快捷键（内置组 + 「来自插件」组 + 冲突行）；命令栏「插件」分组；`DesktopProvider` 挂一个 keydown effect 按 registry 分发。

## 2.1 斜杠命令

插件支持斜杠，当且仅当模块导出 `slash`（数组，或返回数组的同步函数）。桌面加载插件时读这一次并登记；没有该导出就不注册。模型要再检测时调用内置工具 `slash::scan`（重新 import，不重跑工厂）。`plugin::reload` 只重连插件服务器，不做这件事。

```js
export const slash = [
  {
    name: 'note', // 不含 /；^[a-z][a-z0-9-]{0,31}$
    description: '在侧栏记一条',
    usage: '/note <文本>',
    argsRequired: true,
    run(args) {
      return `已记录：${args}`
    },
  },
]
```

- 内置名（`/new`、`/help`、`/goal` 等）冲突则丢弃该条。
- 同一插件内重名、缺 description、缺 `run` 的条目丢弃。插件之间同名，先加载者保留。
- `run` 返回字符串时作为本地回复；返回空则只执行动作。
- 补全：无查询时内置在前、插件命令附在后面；有查询时插件命中排在内置前面。匹配是名字前缀或描述包含。
- 回车：先走内置 `dispatchTuiSlash`；未命中再执行已登记的 `run(args)`。
- `slash::scan` 的结果列出名字；浏览器看到这次工具调用后自己再读 `slash` 导出，把 `run` 绑进输入框。host 不执行 `run`。
- **推荐用模块级 `export const slash`，不要只用 `api.slash()`**：`slash::scan` 重新只读模块导出；没有导出时会把该插件的运行时命令清空。模块级 `run` 可以委托给工厂里设置的一个变量。

## 3. 设置栏目接口

```ts
export interface FieldOption {
  value: string
  label: string
}

type FieldBase = {
  id: string
  label: string
  description?: string
  /** 值写入 localStorage 之后调用；插件可立即响应（重排轮换、重应用背景）。 */
  onChange?: (value: unknown) => void
}

export type SettingsField =
  | (FieldBase & { kind: 'toggle'; default: boolean })
  | (FieldBase & { kind: 'select'; options: FieldOption[]; default: string })
  | (FieldBase & { kind: 'segmented'; options: FieldOption[]; default: string })
  | (FieldBase & {
      kind: 'input'
      placeholder?: string
      secret?: boolean
      default: string
    })

export interface SettingsSectionContribution {
  pluginId: PluginId
  title: string // 左栏 / chips 显示名
  fields: SettingsField[]
  render?: () => ReactNode // 字段下方的自定义面板
}
```

**规则**

- 设置左栏：内置六节之后画分隔线 +「插件」组标，贡献节按注册序追加；紧凑浮层的顶部 chips 同序追加。
- 字段纯声明式渲染，控件复用内置样式（开关 / 分段 / 下拉 / 输入同款 token）；前端不解释字段语义。
- 值持久化：`localStorage['waw:plugin:settings:{pluginId}']`（JSON，按 `field.id` 存值）；读失败或缺键用 `default`。
- `onChange` 抛错会被吞掉，不影响设置页。
- 插件注销时其设置节与存储键一并移除（存储键保留由实现决定，接口层不暴露删除 API）。

## 演示插件（按需安装，不随 app 分发）

两个插件都留在仓库里，但 `install-extras.mjs` 不再把它们装进 extras，前端也不再把 bundled 列表当成已安装——装与不装以宿主找到的文件为准，所以新装机的设置 → 插件里没有它们。需要时手动装：

- `src/plugins/remote-agent.plugin.mjs`：按 `capabilities` 分支——host 注册 `remote::ping` / `remote::daemon`，浏览器挂面板 + 设置节 + 命令。兼作双运行时回归样例。浏览器半依赖 app 组件，装它要在 `~/.waw/tui/plugins/` 放**整组文件**（`remote-agent.plugin.mjs` 与 `remote-os/exec/rpc/status/bridge.mjs`），UI 半仍由打包模块提供。
- `src/plugins/wallpaper/entry.mjs`：纯浏览器插件（host 侧空载返回），提供 13 张离线 SVG 壁纸、本地图片导入、轮换、命令/斜杠/设置栏目，并用 `api.css.set('wallpaper-ui', …)` 演示样式注入与卸载回退。装它跑 `node scripts/build-wallpaper-dropin.mjs --install`（单文件 drop-in，照片内联）。设计见 `design/wallpaper-plugin.md`。

## 实现落点（现状）

| 文件                                  | 角色                                                              |
| ------------------------------------- | ----------------------------------------------------------------- |
| `src/plugin/types.ts`                 | 契约类型（BackgroundImage / CommandContribution / SettingsField） |
| `src/plugin/registry.ts`              | 贡献注册表                                                        |
| `src/plugin/ui-slots.ts`              | slot id 唯一目录                                                  |
| `src/plugin/ui-registry.ts`           | UI 贡献注册/解析（replace / wrap / before / after / hide）        |
| `src/plugin/UiSlot.tsx`               | 壳层插槽渲染器（无贡献时原样透传）                                |
| `src/plugin/PluginRender.tsx`         | `panes` / `surfaces` 组件的错误边界入口                           |
| `src/plugin/css-registry.ts`          | 插件 CSS 合成与按插件回收                                         |
| `src/browser/`                        | 内置浏览器插件（页面、状态、URL 规则、注册）                      |
| `src/plugin/backend/`                 | TUI 插件后端移植 + desktop extras + `capabilities`                |
| `src/plugins/remote-agent.plugin.mjs` | 双运行时演示                                                      |
| `tui/src/host/session.ts`             | host `loadPlugins`（内核半权威）                                  |
| `src/components/Settings.tsx`         | 插件开关以 host 为准                                              |
| `src/sidebar/PluginSlot.tsx`          | 渲染 `api.mount` panel                                            |

### 后端（`src/plugin/backend/`）

| 文件                                   | 适配                                          |
| -------------------------------------- | --------------------------------------------- |
| `api.ts`                               | DOM UI kit + `capabilities`                   |
| `loader.ts` / `sources.ts` / `boot.ts` | host 源优先；UI 半不接 tools                  |
| `extras.ts`                            | backgrounds / command / settingsSection       |
| `ui-controls.ts`                       | `api.ui` / `api.css` 浏览器实现（按插件回收） |

浏览器侧 `tools.register` / `addServer` 拒绝并指向 host；host 走真实 PluginHub。
