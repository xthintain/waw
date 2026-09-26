# 插件生态的能力边界与模块化设计

> 回答三个问题：插件现在能做什么、hook / agent 进程 / 自定义工作流能否实现、
> 以及"模块化 + 不交叉 + 可禁用"该如何落地。
> 所有结论均带 file:line 证据；未实现的部分明确标注为**当前不存在**。

---

## 0. 先纠正一个前提

截图里的 `web_search: 联网搜索` **不是 waw-tui 的工具**。

TUI 的内置工具只有 6 个（`tui/src/agent/composition.ts:149-156`）：

| 工具                          | 注册处                        |
| ----------------------------- | ----------------------------- |
| `shell::exec`                 | `registerShellExecTool`       |
| `fs::read_file`               | `registerFsReadFileTool`      |
| `fs::write_file`              | `registerFsWriteFileTool`     |
| `misc::echo`                  | `registerEchoTool`            |
| `human::ask`                  | `registerAskHumanTool`        |
| `tool::search` / `tool::load` | `registerToolSearchLoadTools` |

全仓库 grep `web_search` 只命中 `.claude/worktrees/` 下 **vendor 的 VS Code/Copilot 源码**，
与产品无关。截图那行是 **Claude Code 自己 harness 的工具列表**（也就是我这边），
不是 waw-tui 渲染的。

---

## 1. 插件现在能做什么（事实）

### 1.0 先说清：**有两套**插件系统，不是一个

这是最容易搞错的地方。两者是独立模块，且是**刻意单向依赖**
（`plugin-hub/types.ts:1-9`："this module does NOT import from `agent/`"）：

|      | UI 插件                            | 工具 server（MCP）                                   |
| ---- | ---------------------------------- | ---------------------------------------------------- |
| 代码 | `tui/src/plugin/`                  | `tui/src/plugin-hub/`                                |
| 位置 | `<configDir>/plugins/*.plugin.mjs` | `config.json` 的 `plugins.servers` 或 `plugins.json` |
| 数量 | 3 种槽位                           | 3 种传输                                             |

两者只在 `/plugins` 界面里被**合并成一条光标列表的两个分区**
（`plugin/model.ts:109-126` 的 `registryRows`）——注意 `ServerRow` 是 hub 的
`ServerStatus` 的**结构性镜像**，不是 import（`plugin/model.ts:78-99`）。

### 1.1 UI 插件 API —— 9 个能力

全部在 `tui/src/plugin/api.ts` 的 `PluginApi`：

```ts
export interface PluginApi {
  readonly name: string
  readonly ui: PluginUIKit              // Box / Text / h / useState / useEffect / useRef
  mount(req: MountRequest): void        // 占一个 UI 槽位
  status(uiId, lifecycle, pids?): void  // 自报生命周期
  unmount(uiId: string): void
  servers(): ServerRow[]                // 只读
  addServer(draft): Promise<...>        // 声明一个自己带来的 MCP tool server
  tools: ToolHandle                     // 本进程工具：register / unregister / names
  modules: ModuleHandle                 // 模块集 + 流水线插入点：insertStage / removeStage / stages
}
```

**`api.tools` 是本进程工具**（`plugin/tool-handle.ts`）：`register(spec, handler)`
的 `handler` 就是本文件里的一个函数，返回字符串或 `{ content, isError? }`，可以 async、
可以 throws。**不需要第二个文件、不需要子进程、不需要协议**（对比 `addServer` 那条路）。
它注册出来的工具与 MCP 服务器提供的工具**没有任何区别**：走同一套
`search → load → call`、在 `/tools` 里列着、在 `/plugins` 里有一行自己的服务器
（`plugin:<插件名>`，pid 为 0）可以 `d` / `r` / `x`。
重名**返回 `{ ok: false, reason }` 而不是抛错**——重名是普通错误，插件该在自己的面板里说清楚。

**`api.modules` 是本程序自身的模块集与流水线**（`plugin/module-handle.ts`）：
只读的 `modules()` / `isEnabled(id)`，加上 `insertStage(pipeline, spec)` /
`removeStage(pipeline, id)` / `stages(pipeline)`。目前两条 pipeline：

| 名字          | 类型                                  | 管的是什么     |
| ------------- | ------------------------------------- | -------------- |
| `itemToBlock` | `LlmStreamItem → StreamBlock \| null` | 模型**说**的话 |
| `toolCall`    | `ToolCall → Promise<CallToolResult>`  | 模型**做**的事 |

插入失败（pipeline 不存在、锚点不存在、stage id 重复）同样返回 `{ ok, reason }`，
并且**被 host 记下来**，所以「装了但没生效」和「装上了但什么也没做」不会长得一样。

**UI 槽位**（`plugin/model.ts:14`）：`'panel' | 'topbar' | 'overlay'`。
panel 的边（`model.ts:17`）：`'left' | 'right' | 'bottom'`。

> ⚠️ **没有"对话正文内联"槽位**。`docs/tui.md:287`：
> "UI 插件的界面只出现在停靠面板 / 顶栏挂件 / overlay 三种槽位里，
> **不进对话正文**（StreamBlock 没有 plugin 类型）"。

**生命周期**（`model.ts:11`）：`'boot' | 'active' | 'done' | 'error'`，插件自报。
（工具 server 用**另一套**词汇 `'idle' | 'active' | 'done' | 'error'`，
`model.ts:76`，刻意不统一。）

**能力边界是刻意写死的**，`api.ts:11-15` 原文：

> _"It cannot remove or toggle other plugins — that is the user's call, made from the registry."_

### 1.2 工具注入：可以新增，**不能覆盖**

| 行为         | 可行                                                                 | 证据                                                  |
| ------------ | -------------------------------------------------------------------- | ----------------------------------------------------- |
| 新增一个工具 | ✅ 两条路：MCP 子进程（`addServer`）或本进程函数（`tools.register`） | `api.ts` / `tool-handle.ts` → `hub.registerLocalTool` |
| 覆盖内置工具 | ❌ **不可能**                                                        | 见下                                                  |
| 同名冲突     | ❌ **被拒**，不是静默替换                                            | `plugin-hub/registry.ts`、`hub.registerLocalTool`     |

不能覆盖有两个保障：

1. 外部工具在**另一个目录**里，`ToolExecutor` **先查内置 registry**
   （`agent/tool-executor.ts:43-59`）
2. surface 去重时**内置优先**（`agent/tool-surface.ts:121-128`）

**唯一**能改动内置 registry 的是 `ToolRegistry.unregister`（`tool-registry.ts:14`）
和 `RunToolSurface.disable/enable`（`tool-surface.ts:68-84`）——**都不对插件开放**。

### 1.3 工具如何到达模型（三层延迟）

1. **目录**：`tool::search` 只返回**简报**（`{name, brief, serverId, serverName}`，
   brief 上限 60 字符，`registry.ts:23,103-107`），默认 20 条、硬上限 50
2. **准入闸门**：`hub.load(names)` 加进私有 `loaded: Set`（`hub.ts:53,286`）；
   `hub.call` 对未加载的名字**抛错**（`hub.ts:298-300`）
3. **只有被准入的才广告给模型**：`toOpenAiTools()` 恒定发内置 + `extern.listLoaded()`
   （`tool-surface.ts:112-130`）

两个 meta 工具**刻意是内置的**（`tool-search-load.ts:4-7`）：
_"if reaching an external tool required an external tool, nothing could ever be reached"_。

> **契约已定（当时是个待决的坑）**：准入集合 `loaded` 是 hub 的状态、**跨 run 存活**，
> 除了删除类操作（`unregisterLocalTool` / `unregisterServer` / `teardown`）之外不重置。
> 即**准入是 session 级、不是 run 级**，且这是刻意选的：
> `tool::load` 是模型的准入动作，每轮重置会让它在每条用户消息后重新
> search + load，正是 search/load 拆分要省的上下文预算；
> 而插件注册的工具**不是泄漏**——注册工具就是插件存在的意义，
> 它在 `/plugins` 里是一行可以随时 `d` / `x` 的服务器。
> 不允许的只有"集合里留着一个已经不存在的工具名"，所以每条删除路径都同时清集合。

---

## 2. 你问的三件事，逐个回答

### 2.1 Hook —— ✅ 已经有了一条管道（当时是 ❌）

**当时的情况**：整个 TUI 没有任何 hook / callback / middleware / interceptor 扩展点。

全 `tui/src` grep `hook|Hook|onTurnStart|onToolCall|preTool|postTool|middleware|interceptor`，
只有 3 处**无关**命中：

- `app.tsx:71` — Ink 的进程退出钩子
- `cli.tsx:15` — 鼠标退出钩子
- `plugin/api.ts:8` — 注释里说 React 的 `useState/useEffect/useRef`（"hooks"）

具体地：`RunParams` 每轮 run 只有 `onHtl` / `onTurnEnd` 两个回调且都不对插件开放；
工具执行是**直线调用**（`agent/runner.ts`）；`AgentEvent` 联合是**单向下游流**，
只有 `pluginMount` / `pluginStatus` / `pluginUnmount` / `pluginServers` 四个**输出**事件，
**没有可订阅的输入**；`PluginHost` 只有 `mount/status/unmount/open/close/closeOf`。

**当时的结论**：插件无法观察轮次开始/结束、工具调用、工具执行前后。

**现在的接法**（见 §1.1 的 `api.modules`）：不是 `onHook(kind, fn)`，而是**具名管道**
（`core/chain.ts`）——插件把一个 stage 插到某个位置，stage 拿到输入和一个 `next`
（跑完剩下的链），可以改入参、改返回值、或者不调 `next` 来取消：

```ts
// 当时建议的「ToolExecutor.call() 里加 runHooks(before) / runHooks(after)」，
// 实际落地成了这一条链：ToolExecutor 的**路由本身**就是链的终点。
api.modules.insertStage('toolCall', {
  id: 'my-guard',
  at: 'other-stage', // 可选：锚点 id，不是下标
  stage: async (call, next) => {
    const result = await next(call) // 这一次工具调用的结果
    return result.isError ? result : annotate(result)
  },
})
```

已经开的两个位置：`itemToBlock`（模型**说**的话）和 `toolCall`（模型**做**的事，
含内置工具与插件工具）。**轮次开始/结束、系统提示组装还没开**——
每个都是一次「命名一个 entry + 把直线调用换成链的终点」，结构上不需要新设计。

**空链 = 原函数**，这是所有迁移都能不改变行为的原因：`itemToBlock` 换成链时 894 个测试
一个没改。

**仍然没有的**：一个能**订阅事件**的上行通道。管道是**同步嵌在流程里**的干预点，
不是事件总线——插件不能"收到轮次结束的通知然后异步做点什么"。要做那个，
`AgentEvent` 需要一条反向通道。

> agent-service 里有一份可参考的、**可写干预**的实现：
> `services/agent-service/src/business/hooks/code-guard-hooks.ts`（`hook:syntax-guard`、
> `hook:line-count-guard`），它把 hook 结果**注入模型上下文**
> （`=== hook:<pluginId> ===` 块，见 `tool-executor.ts` 的 `applyHookReports`）。
> 想清楚「可写干预」的上下文污染问题的话，那份实现是现成的参考答案。

### 2.2 用 agent 进程创建 agent 进程 —— ⚠️ 技术上不可行，且**不建议**

**现状**：

- agent 内核**完全进程内**：`runAgent`（`agent/runner.ts:212`）就是个普通 async generator，
  `createComposition`（`composition.ts:123`）在同一进程里组装，`feed.run()` 进程内消费
  （`feed/feed.ts:302-308`）
- **没有** `subagent` / `task` / delegation 概念，内置只有 5 个工具
  （`docs/tui.md:260-268`）
- 唯一的子进程是：(a) MCP stdio server（`plugin-hub/transports.ts:63-68`），
  (b) `shell::exec` 的 pwsh 子进程

**插件能启动子进程，但只有两种形式**：

1. 作为 MCP stdio 工具 server（`api.ts:53` `addServer`）
2. 自己起的裸进程，通过 `api.status(uiId, lifecycle, pids)` **上报 PID**
   （`plugin/model.ts:20-25`；例子见 `plugins-examples/echo-tools.plugin.mjs:116-120`）

所以"插件产生新 agent 进程"实际只有一条路：

| 路径                                                | 可行性                | 代价                                                                                                 |
| --------------------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------- |
| 插件声明一个 MCP server，server 内部自己跑 LLM 循环 | ✅ 技术上能           | 插件得自己实现 LLM 调用、工具循环、上下文管理——**等于重写一个内核**，且绕过 HITL / 超时 / 上下文预算 |
| `PluginApi` 新增 `spawnAgent(prompt, opts)`         | ❌ 现在没有，且不建议 | 要定：用哪个 provider？上下文从哪来？结果怎么回？失败怎么报？**且会绕过所有管治**                    |

**我的建议**：这件事该做成一个 **`subagent` 工具**，不是插件 API。
agent-service 已有 `business/tools/subagent.tool.ts` 可参考——**工具**天然受
HITL、超时、上下文预算管辖，而插件 API 直接开一个 agent 会把这些全绕过去。

> 补充一个**重要的坑**：`ServerDraft`（`plugin/server-draft.ts:19-25`）
> **没有 `env` 字段**。所以插件作者（或按 `a` 键手写）声明的 server
> **无法设置环境变量**——只有直接写 `plugins.json` / `config.json` 才行。
> 要做"插件带自己的 LLM key 起一个 agent"，这个缺口必须先补。

### 2.3 自定义工作流（plan→todo 式，分步实现）—— ✅ **已有完整设计，只是不在 TUI**

**TUI 侧现状：完全没有。**

- `panes/panes.tsx:29` 是唯一出现 "workflow" 的地方，而且是**字面占位符**：
  `if (p.id === 'workflow') return <Text>{'workflow graph\n(placeholder)'}</Text>`
- `stream/tool-icon.ts:25` 有个 `workflow` 图标条目，但**没有任何东西产生这种工具**
- 全 `tui/src` grep `todo`：**代码里零命中**
- `docs/tui.md:286` 把 "workflow…" 列在不支持的工具族里

最接近的现有物是 **action queue**（`agent/action-queue.ts`），但那是
**用户**驱动的运行中插话批处理（`runner.ts:238-243`），**不对插件开放**
（`ActionQueue` 由 feed 每轮创建，`RunParams.actionQueue` 不暴露给插件）。

**而 agent-service 里这套东西是完整跑起来的**——这正是 `docs/plans/plan-mode.md`
描述的东西。

核心机制（`docs/plans/plan-mode.md`）：

```
(无 Plan) → plan_create (HITL) → active ⇄ paused
                │
                └── 全部 must-do 关闭 → done
```

**存储**（权威在磁盘，不在上下文）：

| 层     | 路径                                          |
| ------ | --------------------------------------------- |
| 工作区 | `{workspace}/.waw/plans/<id>/plan.md`         |
| 工作区 | `…/todos.json`（有序 must-do + 状态）         |
| 会话   | memory / Prisma（活跃 plan 索引）             |
| WS     | `plan_updated` — **不回灌 LLM messages 全文** |

**串行推进**（`plan-mode.md`「串行推进」）——这就是你说的"一个一个实现"：

1. 创建后**仅第 1 个** must-do 为 `in_progress`
2. 模型可见摘要**只有 `currentTodo` + 进度**（`plan_get` / `summaryForModel`）
3. `plan_update_todo` 完成当前项后**自动**下一项 `in_progress`
4. Run 结束时若仍是 TODO 态 → **注入 continuation（仅当前项）再跑**

**模型侧只有 5 个工具**（`business/tools/plan.tools.ts:28-34`）：
`cmd::plan::create` / `update_todo` / `delete_todo` / `clear` / `get`。

**TUI 缺的只是这套东西**：`ls tui/src/agent/tools/` 没有 plan/todo。
`tui/src/agent/approval.ts:1` 的注释也说 HITL 是"borrowed from agent-service's
tool-approval-hitl, **reduced to the shell gate**"——所以 TUI 只有 shell 审批，没有 plan HITL。

---

## 3. 模块化：你真正问的问题

> "每个模块都只能是不交叉的功能，而且通过插件生态可以进行调用或者禁用或者使用模块的接口"

这个诉求是**对的**，而且仓库里已经有一个正面样板和一个反面教训。

### 3.1 正面样板：`ExternToolGate` 的结构化依赖

`tui/src/agent/tool-executor.ts:12-20`：

```ts
/**
 * The slice of the plugin hub this executor uses. Structural, so the executor
 * depends on the hub's SHAPE rather than its module — which keeps the built-in
 * side from importing the plugin ecosystem, and lets a built-in-only session
 * pass nothing at all.
 */
export interface ExternToolGate {
  isLoaded(name: string): boolean
  call(name: string, args): Promise<CallToolResult>
}
```

**这是"不交叉"的正确做法**：内置侧**不 import 插件生态**，只依赖一个结构性接口（shape），
所以：

- 插件坏掉**不会**影响 `shell::exec`（`tool-executor.ts:27-33` 的注释明说）
- 只用内置的会话可以**完全不传** `extern`

### 3.2 反面教训：三份 markdown 归一化的自律拷贝

`CLAUDE.md` 里明确写着这是**刻意的**、**勿合并**：

> _助手 Markdown 归一化有 3 份自律拷贝，是刻意设计、勿合并_

这是因为用户要求 TUI 不得引用 web-agent 侧文件。**这是"物理隔离"而非"接口隔离"**，
代价是"改一处要手动对齐另两处"。

### 3.3 建议的模块化原则

综合上面两点，落地时按这个优先级：

| 优先级 | 做法                                  | 理由                                                          |
| ------ | ------------------------------------- | ------------------------------------------------------------- |
| 1      | **结构化接口**（像 `ExternToolGate`） | 零耦合，可单独测试，故障隔离                                  |
| 2      | **事件/消息总线**                     | 解耦但有运行时依赖，需要定义 schema                           |
| 3      | 共享包（`packages/*`）                | 只有在多方**真实复用**时才抽，否则是过度设计                  |
| 4      | 自律拷贝                              | 仅当"物理隔离"是硬需求时（如 TUI vs web），且必须写明对齐责任 |

**禁用/启用：粒度是"server id"，不是模块，而且 UI 插件根本没有禁用。**

事实（`plugin-hub/types.ts:55-61` `PluginServer.enabled`，`hub.ts:141-163` `setEnabled`）：

| 对象        | 能禁用吗                                   | 证据                                      |
| ----------- | ------------------------------------------ | ----------------------------------------- |
| 工具 server | ✅ `d` 键切换                              | `feed/feed.ts:519-525`                    |
| UI 插件     | ❌ **只有 mount/unmount 单个 `uiId` 界面** | `api.ts:42,46`；`plugin/model.ts:101-108` |
| 模块        | ❌ **完全没有这个概念**                    | —                                         |

几个反直觉的细节：

- 禁用会**拆进程并从目录和已加载集合中同时撤下工具**（`hub.ts:220-235`）；
  重新启用**只抬标志位，不启动任何东西**（`hub.ts:152-156`）
- **config 声明的 server 不能删除，只能禁用**（`hub.ts:120-132`），
  且它的开关**不落盘**（`hub.ts:146-148`），非 config 的才写入（`hub.ts:157-162`）
- UI 插件是**整个文件级全有全无**：一个 default export，一个可选 cleanup
  （`plugin/loader.ts:29-30`）；mount 中途抛错会卸载该插件已挂的**全部**界面
  （`loader.ts:93-105`）

**要做模块级**，最小设计是在 config 里加 `modules: { <id>: { enabled: boolean } }`，
由 composition 决定注册哪些工具——**不要让模块自己决定**，否则又变成交叉。

---

## 4. 如果要动手，建议的顺序

| 步骤  | 内容                                                  | 影响面                       | 依赖                    |
| ----- | ----------------------------------------------------- | ---------------------------- | ----------------------- |
| **1** | TUI 加 hook 点（`ToolExecutor` + `PluginApi.onHook`） | `tool-executor.ts`, `api.ts` | 无                      |
| **2** | 移植 plan/todo 到 TUI                                 | 新 tools + 存储 + HITL       | 建议先有 1              |
| **3** | 模块级 enable/disable                                 | `config` + `composition.ts`  | 无                      |
| **4** | `subagent` 工具（不是插件 API）                       | 新 tool                      | 需要 2 的上下文隔离思路 |

**每一个都该先写计划文档**（Q74），并且 1 和 2 都建议**先看 agent-service 的现成实现**——
不是照抄，而是它已经踩过的坑（HITL 时序、上下文注入格式、串行推进的状态机）不必再踩一遍。

---

## 5. 需要你定的三件事

1. **hook 注入模型上下文 vs 只显示在 UI？** agent-service 选了前者（`hookBlock` 追加进工具返回）。前者有力量，但会让上下文变长、且模型可能被 hook 的输出带偏。
2. **plan/todo 移植到 TUI 时，存储放哪？** TUI 现在是"独立 CLI，2026-09 起不再连平台"（`CLAUDE.md`），所以 `.waw/plans/` 这种工作区落盘是合适的；但会话索引要不要也落盘需要定。
3. **模块化的边界划在哪？** 是按 `tui/src/agent/tools/*` 一个文件一个模块，还是按域（agent / stream / plugin / config）？这决定了 enable/disable 的粒度。
