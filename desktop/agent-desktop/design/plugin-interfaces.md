# 插件前端扩展接口 · 契约设计

本文只定 **agent-desktop 前端消费面**的三个插件贡献点接口：背景、快捷键、设置栏目。插件加载器 / 沙箱 / 生命周期属后续设计，不在本篇。视觉稿（SVG）在契约确认后再出。与 `command-settings.md` 的关系：那篇定命令栏与设置本体的交互，本篇定插件往这两个面里注入内容的 API。不接后端，演示走 fixture。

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

## 演示 fixture（走完整 loader 路径）

`src/plugins/demo.plugin.mjs`：单文件、default export factory、零 import，一张渐变图（data: url）+ `Ctrl+Alt+B` 切换背景 + 一个设置节（三个字段：toggle 启用演示背景、segmented 遮罩档、input 标签）+ 一个 `api.mount` 面板。它经 TUI 移植的 loader 加载，兼作 loader 回归样例（旧的 `demo-fixture.ts` 编程式注册已删除）。

## 实现落点（现状）

| 文件                             | 角色                                                              |
| -------------------------------- | ----------------------------------------------------------------- |
| `src/plugin/types.ts`            | 契约类型（BackgroundImage / CommandContribution / SettingsField） |
| `src/plugin/registry.ts`         | 贡献注册表（upsert/remove + `useSyncExternalStore` 订阅）         |
| `src/plugin/backend/`            | **TUI 插件后端移植**（见下）                                      |
| `src/plugins/demo.plugin.mjs`    | 演示插件（loader 路径回归样例）                                   |
| `src/store.tsx`                  | `background` 选择 + keydown 分发 + boot 装配                      |
| `src/components/Settings.tsx`    | 通用加背景/遮罩行；快捷键合并插件组；插件节渲染；loader 行开关    |
| `src/command/CommandPalette.tsx` | 「插件」命令分组 + 背景切换命令                                   |
| `src/overlays.css`               | `.chat-page` 背景层 + 遮罩层；冲突键帽红样式；插件面板            |
| `src/sidebar/PluginSlot.tsx`     | 渲染 `api.mount` 的 panel（render 查 render-registry）            |

### 后端移植（`src/plugin/backend/`，源自 `tui/src/plugin/`）

| 文件                   | 来源        | 适配（全部在前端侧）                                             |
| ---------------------- | ----------- | ---------------------------------------------------------------- |
| `model.ts` 等 4 个     | 原样拷贝    | 零改动（纯类型）                                                 |
| `api.ts`               | `api.ts`    | UI kit：ink Box/Text → DOM div/span，`h`/hooks 不变              |
| `loader.ts`            | `loader.ts` | 注入 `PluginSource`（Vite glob 代替 node:fs）；控制动词全保留    |
| `host.ts`              | `host.ts`   | dispatch 目标换 `surface-store`（TUI 是 reducer）                |
| `extras.ts`            | 新增        | TUI `PluginApi` 之上扩展三贡献点（backgrounds/command/settings） |
| `sources.ts` `boot.ts` | 新增        | 打包源 + 启动装配 + loader 状态响应式暴露                        |

后端契约（factory(api)、mount/status/unmount、enable/disable/reload、撞键规则）与 TUI 一致；接口冲突一律改前端。

无新增依赖；不接服务端后端（plugin hub 接入留待后续，`addServer` 目前返回拒绝说明）。
