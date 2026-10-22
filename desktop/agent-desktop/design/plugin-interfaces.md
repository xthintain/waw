# 插件前端扩展接口 · 契约设计

本文定 **agent-desktop 插件契约**：同一 `*.plugin.mjs` 双运行时（tui-host 内核半 + 浏览器 UI 半），以及 FE 消费的三个贡献点（背景、快捷键、设置栏目）。与 `command-settings.md` 的关系：那篇定命令栏与设置本体的交互，本篇定插件往这两个面里注入内容的 API。

## 双运行时（与 TUI 对齐）

| 进程                 | `api.capabilities`          | 职责                                                                    |
| -------------------- | --------------------------- | ----------------------------------------------------------------------- |
| tui-host `:5191`     | `tools` `modules` `servers` | `tools.register` / `addServer` / `insertStage`；`GET /tools` 为目录真相 |
| 浏览器 agent-desktop | `ui` `extras`               | `mount` / `command` / `settingsSection` / `backgrounds`                 |

作者按 flags 分支；禁止把浏览器里的 `tools.register` 当成已接入 agent。安装目录：`~/.waw/tui/plugins/`（及 bundled `desktop/agent-desktop/src/plugins/`）。Host：`GET /plugin-files`、`GET /plugin-source/:name`、`POST /plugins/control`。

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
}

// 返回注销函数；重复 id 注册拒绝（dev 下 console.error）
export function registerPlugin(plugin: DesktopPlugin): () => void
```

三个贡献点全部可选；前端各消费面按「注册即出现、注销即消失」渲染，插件不需要碰任何内部模块。

## 1. 背景接口

```ts
export interface BackgroundImage {
  id: string
  label: string // 选择器里显示，如「极光」
  url: string // 仅允许 https: / data: / blob:
  fit?: 'cover' | 'contain' | 'tile' // 默认 cover
}

export interface BackgroundContribution {
  pluginId: PluginId
  images: BackgroundImage[]
}

export interface BackgroundSelection {
  pluginId: PluginId
  imageId: string
  scrim: 'weak' | 'mid' | 'strong' // 白遮罩档：0.82 / 0.66 / 0.50
}

// store 状态：state.background: BackgroundSelection | null（null = 默认纯色）
```

**消费面**

| 位置                    | 行为                                                                     |
| ----------------------- | ------------------------------------------------------------------------ |
| 设置 → 通用「背景」     | 下拉列出全部来源（内置在前、插件在后，label 带插件前缀）+「清除」按钮    |
| 设置 → 通用「背景遮罩」 | 分段 弱/中/强，写 `scrim`                                                |
| 命令栏                  | 「切换背景…」（列全部图片）、「清除背景」                                |
| `ChatPage`              | 聊天面板圆角区内两层绝对定位：图片层 + 遮罩层，均 `pointer-events: none` |

**规则**：url 白名单外直接拒绝注册；图片加载失败静默回退默认背景（不弹错）；切换来源不清除 `scrim` 档位。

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

## 3. 设置栏目接口

```ts
export interface FieldOption {
  value: string
  label: string
}

export type SettingsField =
  | { kind: 'toggle'; id: string; label: string; description?: string; default: boolean }
  | { kind: 'select'; id: string; label: string; options: FieldOption[]; default: string }
  | { kind: 'segmented'; id: string; label: string; options: FieldOption[]; default: string }
  | {
      kind: 'input'
      id: string
      label: string
      placeholder?: string
      secret?: boolean
      default: string
    }

export interface SettingsSectionContribution {
  pluginId: PluginId
  title: string // 左栏 / chips 显示名
  fields: SettingsField[]
}
```

**规则**

- 设置左栏：内置六节之后画分隔线 +「插件」组标，贡献节按注册序追加；紧凑浮层的顶部 chips 同序追加。
- 字段纯声明式渲染，控件复用内置样式（开关 / 分段 / 下拉 / 输入同款 token）；前端不解释字段语义。
- 值持久化：`localStorage['waw:plugin:settings:{pluginId}']`（JSON，按 `field.id` 存值）；读失败或缺键用 `default`。
- 插件注销时其设置节与存储键一并移除（存储键保留由实现决定，接口层不暴露删除 API）。

## 演示插件

`src/plugins/remote-agent.plugin.mjs`：按 `capabilities` 分支——host 注册 `remote::ping` / `remote::daemon`，浏览器挂面板 + 设置节 + 命令。兼作双运行时回归样例。

## 实现落点（现状）

| 文件                                  | 角色                                                              |
| ------------------------------------- | ----------------------------------------------------------------- |
| `src/plugin/types.ts`                 | 契约类型（BackgroundImage / CommandContribution / SettingsField） |
| `src/plugin/registry.ts`              | 贡献注册表                                                        |
| `src/plugin/backend/`                 | TUI 插件后端移植 + desktop extras + `capabilities`                |
| `src/plugins/remote-agent.plugin.mjs` | 双运行时演示                                                      |
| `tui/src/host/session.ts`             | host `loadPlugins`（内核半权威）                                  |
| `src/components/Settings.tsx`         | 插件开关以 host 为准                                              |
| `src/sidebar/PluginSlot.tsx`          | 渲染 `api.mount` panel                                            |

### 后端（`src/plugin/backend/`）

| 文件                                   | 适配                                    |
| -------------------------------------- | --------------------------------------- |
| `api.ts`                               | DOM UI kit + `capabilities`             |
| `loader.ts` / `sources.ts` / `boot.ts` | host 源优先；UI 半不接 tools            |
| `extras.ts`                            | backgrounds / command / settingsSection |

浏览器侧 `tools.register` / `addServer` 拒绝并指向 host；host 走真实 PluginHub。
