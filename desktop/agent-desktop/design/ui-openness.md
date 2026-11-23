# 前端开放度：UI 覆盖与 CSS 管理

目标：**插件的开放度是 100%**——壳层的每一块可见区域（bar、面板、消息块、浮层）都有稳定 slot id；插件可以替换、包裹、前后插入、隐藏任意一块，并注入/更新/移除自己的 CSS。默认不注册任何覆盖时，DOM 与既有样式**逐字节不变**。

契约入口：`api.ui`（覆盖）与 `api.css`（样式）。二者**只在浏览器半存在**（`api.capabilities.extras` 为 true）。tui-host 走 TUI 自己的 api，没有 `api.ui.replace/hide/slots`、`api.css`、`api.settings`；同一文件必须按 `capabilities` 分支，无条件调用会抛错。

## 1. 覆盖 API

```js
// 整块替换：默认内容作为第二参数传入，可复用也可丢弃
api.ui.replace('chat.composer', ({ children }) => h(MyComposer, { children }))

// 包裹：默认内容通过 children 传入，可加壳、加事件、改布局
api.ui.wrap('sidebar', ({ children }) => h('div', { className: 'my-shell' }, children))

// 前后插入兄弟节点
api.ui.before('titlebar', () => h(MyStatusStrip))
api.ui.after('chat.run-status', () => h(MyQueueBadge))

// 只控制“是否存在”，并交给用户的一个设置决定
api.ui.hide('sidebar.mode-dock', { when: 'compactSidebar' })

// 整块替换主页（也是设置驱动；见 §3.1）
api.ui.replace('chat', renderHome, { when: { setting: 'homeLayout', equals: 'plugin' } })

// 枚举全部可用 id
api.ui.slots() // readonly string[]
```

三个方法都返回**注销函数**；插件被禁用/重载/卸载时，宿主还会按 pluginId 统一回收（即使插件忘了调用返回值）。

### 生效顺序

| kind               | 规则                                                                                                                                                                   |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hide`             | 最高优先级；有任何 hide 即不渲染。                                                                                                                                     |
| `replace`          | 按 `order` 升序、再按注册顺序；**第一个生效**。同一插件重注册会替换自己的旧 replace；不同插件且新注册胜不过时保留但不渲染，并 `console.error` 说明需要更小的 `order`。 |
| `wrap`             | 全部生效；先注册者在外层（后者包裹前者）。                                                                                                                             |
| `before` / `after` | 全部生效，按 `order`/注册顺序排列。                                                                                                                                    |

`order` 默认 100；需要“压过已有替换”的插件传更小的值（如 `{ order: 10 }`）。

### 隔离

- 每个插件 render 在自己的 React 组件里执行，**render 内可以用 hooks**；覆盖变更只会重渲染该 slot。
- render 抛错会冒泡到该 slot 所在的边界：面板/浮层已有 boundary；壳层 slot 若抛错由 React 错误边界处理。插件应自行保证 render 纯（不在 render 里写存储/发请求）。
- 未知 slot id 或缺失 `render` 的注册会被拒绝并 `console.error`，不会静默无效。

## 2. Slot 目录

`api.ui.slots()` 与 `src/plugin/ui-slots.ts` 是同一份真相。当前覆盖：

| 分组       | id                                                                                                                                                                                                                                                                                                           |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 应用框架   | `app` `app.body`                                                                                                                                                                                                                                                                                             |
| 标题栏     | `titlebar` `titlebar.title` `titlebar.controls`                                                                                                                                                                                                                                                              |
| 标准侧栏   | `sidebar` `sidebar.mark` `sidebar.plugin-slot` `sidebar.actions` `sidebar.sessions` `sidebar.arrange` `sidebar.project` `sidebar.session` `sidebar.item-actions` `sidebar.mode-dock`                                                                                                                         |
| 专注侧栏   | `focus.sidebar` `focus.aurora` `focus.head` `focus.mark` `focus.title` `focus.log` `focus.slot` `focus.composer` `focus.hints` `focus.mode-dock`                                                                                                                                                             |
| 聊天面     | `chat` `chat.background` `chat.thread` `chat.thread-head` `chat.context` `chat.log` `chat.jump` `chat.run-status` `chat.composer` `chat.composer.ask` `chat.composer.pickers` `chat.slash-suggest` `chat.reasoning-picker` `chat.model-picker`                                                               |
| 消息块     | `transcript.user` `transcript.response` `response` `response.tools` `response.thinking` `response.changes` `response.body` `response.markdown` `tool.batch` `tool.row` `thinking.block` `thinking.batch`                                                                                                     |
| 专注右舞台 | `stage` `stage.tabs` `stage.surface` `stage.diff` `stage.console`                                                                                                                                                                                                                                            |
| 对话浮层   | `dialogs` `dialog.hitl` `dialog.open` `dialog.create` `dialog.model` `dialog.remote` `dialog.folder-browser`                                                                                                                                                                                                 |
| 设置       | `settings` `settings.head` `settings.nav` `settings.nav.item` `settings.content` `settings.general` `settings.typography` `settings.models` `settings.modules` `settings.keybindings` `settings.tools` `settings.permissions` `settings.plugins` `settings.plugin-section` `settings.about` `settings.field` |
| 其它浮层   | `palette` `plugin.overlays`                                                                                                                                                                                                                                                                                  |

`sidebar.project` / `sidebar.session` / `sidebar.item-actions` 是**逐项** slot：替换/包裹会作用于每个项目、会话行与其操作区（当前上下文不暴露具体 id；需要逐项差异化时用 CSS 或自带列表替换 `sidebar.sessions`）。

`transcript.*`、`response.*`、`tool.batch` / `tool.row`、`thinking.*` 是**按出现次数**的 slot：一个回合里每段正文（`response.body` / `response.markdown`）、每个工具批次（`response.tools` / `tool.batch`）、文件改动卡（`response.changes`）各挂一次；替换/包裹会对每一处生效。正文与工具按到达顺序交错，时机由 `src/lib/response-segments.ts` 的分组决定。

**常驻与按需**：`titlebar`、`chat.background`、`chat.run-status` 在默认内容为空时也保持挂载，插件可以在浏览器（无原生标题栏）、未设壁纸、空闲时自己补一块。`titlebar.title` / `titlebar.controls` 只在原生 Tauri 窗口里有默认内容；`sidebar.*` 只在标准模式、`focus.*` 只在专注模式、`stage.*` 只在对应 tab、`dialog.*` / `settings.*` 只在对应对话框/分节打开时挂载——这是它们“存在”的时机，插件注册时不能假设默认内容已经存在。

新增 slot 是兼容变更；重命名是破坏性变更，必须同步本文与 `ui-slots.ts`。

## 3. CSS API

```js
// 追加（返回函数只移除这一段）
const dispose = api.css.add('.my-card { border-radius: 12px }')

// 命名 upsert：同一 key 后写覆盖前写，适合随设置变化的样式
api.css.set('mood', '.chat-page { --accent: #ff6b6b }')

// 删除一个 key，或删除本插件全部样式
api.css.remove('mood')
api.css.remove()

// 主题变量（只接受 --* 名；值里不允许 ; { } 或注释标记）
api.css.tokens({ '--accent': '#ff6b6b', '--radius-card': '14px' })
```

- 所有插件的样式合成到**一个** `<style id="waw-plugin-css">`，按注册顺序排列；后注册者在同优先级下胜出。
- 每条规则带 `/* pluginId:key */` 归属注释；插件卸载时整段移除。
- `tokens()` 等价于 `set('tokens', ':root{…}')`，同样随插件卸载回退。
- CSS 是**全局**的（这是“100% 开放”的要求）；插件应通过自己的前缀/`:where()` 降低误伤，宿主不做选择器改写。

## 3.1 由插件自己的设置决定是否生效

覆盖默认总是生效；带上 `when` 就变成“用户打开这个设置才生效”。这对**侧栏、主页、设置页**这类结构性改动是必须的——插件不应擅自改壳。

```js
// 简写：该设置 truthy 时生效
api.ui.hide('sidebar', { when: 'compactSidebar' })

// 完整条件（全部满足才生效）
api.ui.replace('chat', renderHome, {
  when: { setting: 'homeLayout', equals: 'plugin' },
})
api.css.set('skin', '.sidebar { --row-height: 26px }', {
  when: { setting: 'theme', oneOf: ['neon', 'compact'] },
})
api.ui.wrap('settings', wrapper, {
  when: { setting: 'dense', truthy: false },
})
```

`when` 支持：

| 形式                              | 含义                    |
| --------------------------------- | ----------------------- |
| `'settingId'`                     | 值为 truthy             |
| `{ setting, equals }`             | 严格相等（`Object.is`） |
| `{ setting, notEquals }`          | 不等于                  |
| `{ setting, oneOf: [...] }`       | 属于其中之一            |
| `{ setting, truthy: true/false }` | 显式要求 truthy / falsy |

多个条件同时给出时按 AND 组合。未写入的字段先取对应 `settingsSection` 声明的 `default`，再叠加已存值；没有声明 default 的字段按 `undefined` 处理（从而为 false）。形状非法的 `when`（如 `null`、非数组 `oneOf`）在注册时被拒绝并 `console.error`，不会拖垮渲染。

**求值时机**：每次解析 slot / 合成 CSS 时读取当前设置，所以插件工厂一执行就按持久化值生效，不需要重放 `onChange`；同一窗口写入与其它窗口的 `storage` 事件都会立即触发重渲染/重合成。插件是异步 boot 的，刷新后到工厂注册贡献之间可能有一帧默认壳（不是门控求值的问题）。

**设置来自哪里**：就是插件 `settingsSection` 写入的那份记录（`localStorage['waw:plugin:settings:{pluginId}']`）。插件也可以用 `api.settings` 读写：

```js
api.settings.get('compactSidebar') // 单个值
api.settings.all() // 整份记录（只读副本）
api.settings.set('compactSidebar', true) // 写入并立即触发所有 when 重新求值
const off = api.settings.subscribe((values) => {
  // 任何来源、任何窗口的设置变化
})
```

注意：`settingsSection` 字段的 `onChange` **只在用户操作后触发**；启动时请用 `api.settings.get()` 读取初始值（或直接依赖 `when`）。

## 4. 为什么默认不改变 DOM

`UiSlot` 在没有贡献时直接返回 `children`，不产生额外元素。现有 CSS 的 `> .child`、grid/flex 关系因此保持不变。只有注册了覆盖的 slot 才会多出插件自己的节点。

## 5. 示例

**隐藏标题栏与模式坞**

```js
api.ui.hide('titlebar')
api.ui.hide('sidebar.mode-dock')
```

**给整个聊天区加一层自定义背景**

```js
api.ui.replace('chat.background', () => h('div', { className: 'my-bg' }))
api.css.add(`
  .my-bg { position:absolute; inset:0; border-radius:18px; pointer-events:none;
           background: conic-gradient(from 180deg, #dbeafe, #fae8ff, #d1fae5, #dbeafe); }
`)
```

**替换输入框**

```js
api.ui.replace('chat.composer', () => h(MyComposer))
```

**用设置控制是否显示（声明式，不需要 onChange）**

```js
api.settingsSection({
  title: '布局',
  fields: [
    {
      id: 'hideSidebar',
      label: '隐藏侧栏',
      kind: 'toggle',
      default: false,
    },
  ],
})
api.ui.hide('sidebar', { when: 'hideSidebar' })
```

覆盖注册/注销是即时的（注册表通知所有 `UiSlot`），`when` 会跟随设置自动生效或失效——刷新后也按持久化值恢复。

**给侧栏加一个「我的主页」入口，主页随设置切换**

```js
// 侧栏入口：写自己的设置，不直接改壳
api.ui.after('sidebar.actions', () =>
  h(
    'button',
    {
      type: 'button',
      onClick: () => api.settings.set('view', 'plugin'),
      title: '我的主页',
    },
    '⌂',
  ),
)

// 主页本身：设置指向插件时才接管，切回 chat 就恢复默认
api.ui.replace('chat', () => h(MyHome), {
  when: { setting: 'view', equals: 'plugin' },
})
```

**调整侧栏密度（不动 DOM）**

```js
api.css.set(
  'density',
  `
  .nav .row { min-height: 28px }
  .nav .project-head { padding-block: 4px }
`,
)
```

## 6. 边界

- 只覆盖**渲染**与**样式**。React 内部状态、store reducer、网络/WS 行为仍由壳拥有；插件通过 `api.command` / `api.slash` / tools 触发动作。
- 原生窗口按钮（最小化/最大化/关闭）的**行为**不可替换；`titlebar` slot 可替换其**外观**，也可隐藏（用户仍可用系统快捷键）。
- tui-host 侧没有 `api.ui.replace/hide/slots`、`api.css`、`api.settings`；插件必须先判断 `api.capabilities.extras`，再使用浏览器专属能力。
- 多个插件同时替换同一 slot：先到先得 + `order`；冲突会记录到控制台。插件作者应在文档里声明自己占用的 slot。

## 7. 测试

- `src/plugin/ui-registry.test.ts`：默认透传、replace/wrap/before/after 顺序、hide 优先级、order 冲突、按插件卸载。
- `src/plugin/ui-slot-coverage.test.ts`：扫描 `<UiSlot id>`，保证「渲染的 id 都在目录里」且「目录里的 id 都有渲染点」。
- `src/plugin/css-registry.test.ts`：合成顺序、upsert、单段 disposer、按插件清理、token 校验。
- `pnpm build`（tsc + Vite）覆盖 slot 接线；`pnpm test`（node）覆盖纯逻辑。
