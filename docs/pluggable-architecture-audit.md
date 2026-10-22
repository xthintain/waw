# 可插拔结构审计

> **这是一份「审计当时」的快照（2026-09-上旬），保留原始判断不改** ——
> 它的价值在于记录了缺口是怎么被找出来的，所以底下的 ❌ 不逐条改写。
> 缺口后来的落地情况见文末「§附：缺口现状」。

> 问题：**这个项目的可插拔结构，能不能支撑那些插件功能？**
> 不是"实现了没有"，而是**接缝在不在、朝向对不对、缺口在哪**。
>
> 结论先说：**骨架是对的，但有一个关键接缝没接上**——`ToolRegistry` 这个
> 文档里写明的"扩展点"，实际上没有任何插件路径能够到达它。

---

## 1. 结论摘要

| #   | 接缝                              | 状态            | 判断                    |
| --- | --------------------------------- | --------------- | ----------------------- |
| 1   | `plugin-hub/` ↔ `agent/` 单向依赖 | ✅ **真的单向** | 结构健康                |
| 2   | `plugin/`（UI）与两者解耦         | ✅ **零依赖**   | 结构健康                |
| 3   | `ExternToolGate` 结构性接口       | ✅ 正确         | **该仓库的样板**        |
| 4   | `LlmProvider` 结构性接口          | ✅ 正确         | 可直接换实现            |
| 5   | MCP 工具注入                      | ✅ 通           | 但**必须**起真实 server |
| 6   | **`ToolRegistry` 作为扩展点**     | ❌ **接不上**   | **核心缺口**            |
| 7   | 事件/hook 反向通道                | ❌ 无           | 缺基础设施              |
| 8   | UI 插件禁用                       | ❌ 无           | 粒度不对称              |

**一句话**：工具**进来**的通路是通的（MCP），但**注册**的通路是断的；
而且整个体系只有**下行**（宿主→插件）没有**上行**（插件→宿主）。

---

## 2. 骨架：是真的好

### 2.1 单向依赖是**实测成立**的，不是愿望

`plugin-hub/types.ts:1-8` 声称"No import from `agent/`"，实测：

```
agent/ → plugin-hub/    : 6 处，全在 composition.ts（组装根，合理）
plugin-hub/ → agent/    : 0 处  ✅
plugin/ → agent/ 或 hub/ : 0 处  ✅
```

`plugin-hub/types.ts` **import 行数为零**——完全自包含。

**为什么这重要**：它让"两个目录不会长到一起"成为**结构性事实**而非纪律。
这是可插拔架构最难的部分，这里做对了。

### 2.2 结构性接口（structural typing）是正确的手艺

`ExternToolGate`（`agent/tool-executor.ts:12-20`）和 `ExternSurface`
（`agent/tool-surface.ts:29-32`）都采用同一手法——**在消费侧声明所需形状**，
而不是 import 对方模块：

```ts
// tool-executor.ts:12-20
export interface ExternToolGate {
  isLoaded(name: string): boolean
  call(name: string, args: Record<string, unknown>): Promise<CallToolResult>
}
```

注释明说理由：_"keeps the built-in side from importing the plugin ecosystem,
and lets a built-in-only session pass nothing at all."_

**收益是具体的**：

- 插件坏掉**不可能**影响 `shell::exec`（`tool-executor.ts:27-33` 明写）
- 不用插件的会话**真的**可以传 `undefined`（`extern?` 是可选参数）
- 测试可注入 stub，无需真起 server

**这是这个仓库最值得复制的模式。**

### 2.3 `LlmProvider` 同样是干净的接缝

`agent/llm.ts:21-29`：`stream()` 是个返回 async iterable 的接口，
唯一实现来自 `@waw/llm-compat` 的 `streamWithProfile`，无 key 时降级 `createStubLlm`。
**换供应商不动 agent 内核**——这是对的。

---

## 3. 核心缺口：`ToolRegistry` 这个"扩展点"够不着

### 3.1 文档的承诺

`docs/tui.md`（「插件/扩展接口」）原文：

> ① **工具**：`composition.registry.register(def, handler)`（`ToolRegistry` 即扩展点）

**意图很清楚**：`ToolRegistry` 是设计的扩展点，内置工具少是有意的，
其余靠插件补。

### 3.2 实测：没有插件能到达它

`registry.register()` 的**全部**调用点：

```
composition.ts:156          ← 注册 tool::search / tool::load（组装根）
tools/ask-human.ts:22       ← 内置工具自己的文件
tools/echo.ts:21            ← 内置工具自己的文件
tools/fs-read-file.ts:41    ← 内置工具自己的文件
tools/fs-write-file.ts:50   ← 内置工具自己的文件
tools/shell-exec.ts:100     ← 内置工具自己的文件
```

**没有一个是插件路径。**

再验证插件侧拿得到什么（`app.tsx:222-227`）：

```ts
const res = await loadPlugins({
  dir: join(resolveConfigDir(), 'plugins'),
  host,
  servers: () => feed.pluginServers?.() ?? [],
  addServer: (draft) => feed.addPlugin?.(draft) ?? ...,
})
```

**四个参数，没有 `composition`、没有 `registry`。**

查三处插件面：

| 面对插件的模块                   | 是否暴露 tool registry                                  |
| -------------------------------- | ------------------------------------------------------- |
| `plugin/api.ts`（`PluginApi`）   | ❌ 无                                                   |
| `plugin/host.ts`（`PluginHost`） | ❌ 无（它的 `register` 是 `registerUI`，**UI** 注册表） |
| `plugin/loader.ts`               | ❌ 无                                                   |

### 3.3 所以现状是

```
插件要加工具  ──X──▶  ToolRegistry.register()      ← 断的
插件要加工具  ─────▶  addServer() → MCP 子进程     ← 通的，但要起进程
```

**这不是"没实现"，是"接缝朝向不对"**：
`ToolRegistry` 被**设计**成扩展点，但只对**编译期**（内置工具文件）开放，
对**运行期**（插件）不开放。文档描述的是**意图**，不是**事实**。

### 3.4 影响

对你想做的事，这个缺口是**决定性的**：

- **hook**：hook 本质是"在某接缝挂一个运行期回调"。现在运行期**根本进不来**，
  所以 hook 不是"加个插点"，而是要**先开一条运行期入口**
- **工作流**：plan/todo 若做成插件，同样要走这条入口
- **`subagent`**：同上

**三条路都卡在同一个地方**——这不是三个功能，是**一个基础设施缺口**。

---

## 4. 只有下行，没有上行

这是比 §3 更根本的一点。

现有的事件流（`feed/events.ts:10-36` 的 `AgentEvent`）里，插件相关的四个成员：

```
pluginMount | pluginStatus | pluginUnmount | pluginServers
```

**全部是宿主 → 插件的下行通知**（"你被挂了"、"这是生态列表"）。

**没有任何上行通道**：插件无法观察轮次开始/结束、工具调用、工具执行前后。
`RunParams`（`agent/types.ts:98-117`）只有 `onHtl` / `onTurnEnd` 两个回调，
且**都不对插件开放**；`PluginHost`（`plugin/host.ts:13-26`）只有
`mount/status/unmount/open/close/closeOf`。

**所以当前架构是"插件是终端"**：宿主告诉它状态，它画 UI 或提供工具，
**它不能参与流程**。

你设想的"插件调用/禁用/使用模块接口"——**"调用"和"使用接口"都需要上行通道**，
现在不存在。

---

## 5. 粒度不对称

`docs/tui.md` 与代码都显示：

| 对象        | 能禁用          | 粒度                        |
| ----------- | --------------- | --------------------------- |
| 工具 server | ✅ `d` 键       | server id                   |
| **UI 插件** | ❌              | 只能 mount/unmount 单个界面 |
| **模块**    | ❌ **无此概念** | —                           |

UI 插件是**文件级全有全无**（`plugin/loader.ts:29-30`：一个 default export、
一个可选 cleanup）。

你提的"每个模块不交叉、可调用/禁用"——**模块这个概念在代码里不存在**。
存在的只有"server"和"plugin file"两种单位，都比"模块"粗或细。

---

## 6. 那么，你的设计初衷成立吗？

**成立，但只走通了一半。**

你的意图是：**内置少 → 其余靠插件补 → 插件是唯一的扩展面**。

现状是：

| 维度                               | 通了吗                    |
| ---------------------------------- | ------------------------- |
| 工具从外部进来                     | ✅ 通（MCP）              |
| 工具以**同等方式**注册（不经进程） | ❌ 不通                   |
| 插件影响流程（hook/工作流）        | ❌ 不通（无上行）         |
| 模块化 + 可禁用                    | ⚠️ 只有 server 级         |
| 两套插件系统不互相污染             | ✅ **通，且是结构性保证** |

**最关键的判断**：这个骨架**值得继续走**，因为 §2 那三件事（单向依赖、
结构接口、清理干净的依赖图）是**最难改的**，已经做对了。
缺的是 §3/§4——**运行期入口和上行通道**，那是**加法**，不是重构。

---

## 7. 缺口的形状（不是方案，是先看清）

把 §3 和 §4 合起来看，缺的是**同一个东西的两面**：

```
现在：  宿主 ──(工具元数据)──▶ 模型          [内置注册表，编译期封闭]
        宿主 ──(状态下行)────▶ 插件          [插件是终端]

需要：  宿主 ──(工具元数据)──▶ 模型
        宿主 ◀──(注册/回调)─── 插件          ← 缺这个方向
```

注意一个**已有的先例**：MCP 那条路其实**已经解决了"外部工具进入"**这个问题，
只是走的是**进程外**（server 子进程 + `listTools()` + `ExternRegistry.register`）。

所以真正的问题不是"怎么让外部工具进来"——**那个已经解决了**；
而是：

> **为什么"进程内的插件"不能像"进程外的 MCP server"一样注册工具？**

两者现在的差别是**运输方式**（进程内外），而**不是能力**。
`ExternRegistry.register`（`plugin-hub/registry.ts:25`）做的事，
和 `ToolRegistry.register` 是**同一件事**，只是前者可被运行期填充、后者不能。

---

## 8. 一个必须注意的既有缺陷

修 §3 之前要先处理这个，否则新入口会立刻踩到：

**`loaded` 准入集合跨 run 存活、从不重置**（`plugin-hub/hub.ts:234`
只在 `teardown` 清），所以**这轮加载过的工具，下一轮仍然被广告给模型**
（`tool-surface.ts:112-130` 读 `extern.listLoaded()`）。

对现状（MCP 工具）这只是"广告面偏大"，危害有限。
**但一旦插件能在运行期注册工具，这就是"插件可以永久改变后续每一轮的工具集"**——
一个插件的副作用会泄漏到所有后续 run。

**先定契约（注册是否 per-run），再开入口。**

---

## 9. 需要你定的

1. **运行期注册的粒度**：per-run 还是 per-session？（决定 §8 怎么修）
2. **上行通道的范围**：只读观察（hook 收事件），还是可写干预（改工具结果）？
   agent-service 的 `code-guard-hooks.ts` 选了**可写**（往工具结果里追加
   `=== hook:<id> ===` 块），力量大但要考虑上下文污染
3. **"模块"是什么单位**：现有单位是 server / plugin-file。要不要引入第三个概念？
   引入就要定义它与前两者的关系，否则又多一层需要对齐的东西

---

## 附：缺口现状（2026-09-25 补记）

本节的职责只有一个：让上面的 ❌ 不会被误读成今天的代码。原始判断保留不改。

| §   | 当时的判断                    | 现在                                                                                                |
| --- | ----------------------------- | --------------------------------------------------------------------------------------------------- |
| 1   | `plugin-hub/` ↔ `agent/` 单向 | ✅ 仍然单向                                                                                         |
| 2   | `plugin/` 与两者解耦          | ✅ 仍然零依赖                                                                                       |
| 3   | `ExternToolGate` 结构性接口   | ✅ 仍然正确                                                                                         |
| 4   | `LlmProvider` 结构性接口      | ✅ 仍然正确                                                                                         |
| 5   | MCP 工具注入，但必须起 server | ✅ 通了，**且不再必须起 server**：`api.tools.register` 在本进程注册函数工具                         |
| 6   | **`ToolRegistry` 作为扩展点** | ✅ **接上了**：插件不再需要够到内置 registry——它注册进**另一套目录**，两者对模型是同一种工具        |
| 7   | 事件/hook 反向通道            | 🟡 **部分**：`toolCall` / `itemToBlock` 管道给了**同步干预点**；**事件订阅**仍然没有                |
| 8   | UI 插件禁用                   | ✅ 通了：`d` 卸载、写进 `config.json` 的 `disabledPlugins`、重启不再 import，`off` 行是开关的另一头 |

**§8 那个「先定契约再开入口」的缺陷**：契约定了 —— **准入是 session 级，不是 run 级**，
理由是 `tool::load` 若要每轮重置，模型就得在每条用户消息后重新 search + load，
把 search/load 拆分要省的上下文预算花掉；而插件注册工具本来就是插件的用途，
它在 `/plugins` 里是一行随时可 `d` / `x` 的服务器。写在 `plugin-hub/hub.ts` 的
`loaded` 字段注释里。

**§9 三个待你定的问题**：1 已定（session 级）；2 选了**可写干预**（管道 stage 可以改
入参、改返回值、不调 `next` 取消）；3 暂不引入第三个概念——`api.tools` 注册的工具
挂在**既有的 server 单位**下（`plugin:<插件名>`），所以它自动有行、有开关、有重载、
有一处 `unregisterServer` 收回全部，不需要新概念。

现状的权威描述见 `docs/plugin-capability-and-modularity.md` 与 `docs/tui-core-modules.md`。
