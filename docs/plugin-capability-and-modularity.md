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

### 1.1 UI 插件 API —— 只有 6 个能力

全部在 `tui/src/plugin/api.ts:36-56`：

```ts
export interface PluginApi {
  readonly name: string
  readonly ui: PluginUIKit              // Box / Text / h / useState / useEffect / useRef
  mount(req: MountRequest): void        // 占一个 UI 槽位
  status(uiId, lifecycle, pids?): void  // 自报生命周期
  unmount(uiId: string): void
  servers(): ServerRow[]                // 只读
  addServer(draft): Promise<...>        // 声明一个自己带来的 MCP tool server
}
```

**没有 `registerTool`**——工具**只能**经由 `addServer` 声明的 MCP 子进程进入
（`api.ts:53` → `feed.addPlugin` → `hub.addServer` → MCP `listTools()`
→ `ExternRegistry.register`，见 `plugin-hub/hub.ts:369`）。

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

| 行为         | 可行                                | 证据                           |
| ------------ | ----------------------------------- | ------------------------------ |
| 新增一个工具 | ✅ 但**必须**由真实 MCP server 提供 | `api.ts:53` → `hub.ts:369`     |
| 覆盖内置工具 | ❌ **不可能**                       | 见下                           |
| 同名冲突     | ❌ **直接抛错**，不是静默替换       | `plugin-hub/registry.ts:34-39` |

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

> ⚠️ **一个真实的坑**：准入集合 `loaded` 是 **hub 的状态，跨 run 存活**，
> 除了 `teardown` 之外**没有任何地方显式重置**（`hub.ts:234`）。
> 所以"这轮加载过的工具"下一轮**仍然被广告给模型**。
> 做 hook / 工作流时如果依赖"每轮干净的工具集"，必须先处理这件事。

---

## 2. 你问的三件事，逐个回答

### 2.1 Hook —— ❌ 当前不存在，但**实现路径最短**

**现状：整个 TUI 没有任何 hook / callback / middleware / interceptor 扩展点。**

全 `tui/src` grep `hook|Hook|onTurnStart|onToolCall|preTool|postTool|middleware|interceptor`，
只有 3 处**无关**命中：

- `app.tsx:71` — Ink 的进程退出钩子
- `cli.tsx:15` — 鼠标退出钩子
- `plugin/api.ts:8` — 注释里说 React 的 `useState/useEffect/useRef`（"hooks"）

具体地：

- `RunParams`（`agent/types.ts:98-117`）是每轮 run 的**完整**契约，只有
  `onHtl` / `onTurnEnd` 两个回调，且**都不对插件开放**
  （`onTurnEnd` 由 feed 自己接，`feed/feed.ts:278-300`）
- 工具执行是**直线调用**（`agent/runner.ts:276` 和 `287`），中间没有插点
- `AgentEvent` 联合（`feed/events.ts:10-36`）是**单向下游流**：只有
  `pluginMount` / `pluginStatus` / `pluginUnmount` / `pluginServers` 四个**输出**事件，
  **没有可订阅的输入**
- `PluginHost`（`plugin/host.ts:13-26`）只有 `mount/status/unmount/open/close/closeOf`

**所以插件无法观察：轮次开始/结束、工具调用、工具执行前后。**

**但 agent-service 里已经有一份完整可用的参考实现**，就是你想要的东西：

`services/agent-service/src/business/hooks/code-guard-hooks.ts` 实现了两个 hook 插件：

- `hook:syntax-guard` — 写代码后自动语法检查
- `hook:line-count-guard` — 行数守卫

它的机制（`code-guard-hooks.ts:34-36`）：

```ts
// hook 追加块的分隔格式：
// === hook:<pluginId> === ... === end hook:<pluginId> ===
export function hookBlock(pluginId: string, body: string): string {
  return `\n=== hook:${pluginId} ===\n${body}\n=== end hook:${pluginId} ===`
}
```

**关键设计**：hook 结果**注入模型上下文**（追加到工具返回文本），而不只是一条 UI 提示。
挂载点在 `services/agent-service/src/business/tools/tool-executor.ts:74-80`：

```ts
const reports = await runCodeGuardHooks(...)
result = applyHookReports(result, reports)
```

**TUI 要做的最小改动**：`ToolExecutor.call()` 里加同样的两步
（`runHooks(before)` / `runHooks(after)`），`PluginApi` 加一个 `onHook(kind, fn)`。
这是**加法，不动现有结构**——`ExternToolGate` 那种"结构化依赖"的写法（`tool-executor.ts:12-20`）
已经证明这个仓库擅长这种接法。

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
