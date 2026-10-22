# TUI 模块系统

> 每个模块的完整接口、coreManager 如何组装程序、以及插件如何插入流程。
> 本文由实现生成，不是另一份需要同步的说明——接口定义在
> `tui/src/core/module.ts`，契约的测试在同目录的 `*.test.ts`。

---

## 1. 三个概念

| 概念           | 是什么                                           | 定义处                |
| -------------- | ------------------------------------------------ | --------------------- |
| **Module**     | 程序的一个能力，包成可开关、可替换、可定位的东西 | `core/module.ts`      |
| **Chain**      | 一条有名字的管道，插件可以在指定位置插入 stage   | `core/chain.ts`       |
| **SubManager** | 必须一起动的几个模块，对外只开一扇小门           | `core/sub-manager.ts` |

---

## 2. Module 契约

```ts
interface ModuleMeta {
  id: string
  required: boolean // 缺了就拒绝启动
  summary: string // 一行说明，用于 /modules
  needs?: string[] // 依赖的模块 id
}

interface Module<T> {
  readonly meta: ModuleMeta
  readonly api: T // 这个模块对外提供的能力
  init?(ctx: ModuleCtx): void | Promise<void> // 不得有副作用
  start?(ctx: ModuleCtx): void | Promise<void> // 开始工作
  dispose?(): void | Promise<void> // 必须幂等
}
```

**`init` 不得有副作用**（不起进程、不连网络、不写文件）。理由：管理器要能先把整张图建起来、
发现缺依赖、然后中止——此时**什么都还没启动**，不需要回滚。

**`required` 是关于程序的陈述，不是关于有没有用。** 判定标准是"没有它程序还是不是同一个程序"：

| 模块         | required | 为什么                                                             |
| ------------ | -------- | ------------------------------------------------------------------ |
| `llm`        | ✅       | 没有它就没有 agent，只剩一个答不上话的 REPL                        |
| `tools`      | ✅       | 没有工具就是聊天框；且两个 meta 工具在这里，砍掉会断掉所有外部工具 |
| `runner`     | ✅       | 它就是那个循环                                                     |
| `compaction` | ❌       | 关掉 = 上下文无界增长，程序照跑                                    |
| `markdown`   | ❌       | 关掉 = 原文直出                                                    |
| `extern`     | ❌       | 关掉 = MCP 工具不可用                                              |
| `hitl`       | ❌       | 关掉 = shell 命令不再需要审批                                      |
| `shell`      | ❌       | 关掉 = `shell::exec` 不可用                                        |
| `prompt`     | ❌       | 关掉 = 系统提示不组装 AGENTS.md                                    |
| `session`    | ❌       | 关掉 = 不落盘                                                      |

---

## 3. 插入点：Chain

```ts
type Stage<I, O> = (input: I, next: (i: I) => O) => O

chain.insert({ id, stage }, at?)   // at 是锚点 id，不是下标
chain.run(input)
chain.remove(id)
```

**位置用锚点 id 而不是下标**：下标在并发插入时会错位，"插在 LLM 输出阶段之前"不该因为
先插了别的东西而改变含义。

**空链就是它包的那个函数。** 这是整个迁移成立的基础：`itemToBlock` 换成链之后，
894 个测试**一个没改、一个没红**。

### 目前的管道

| 名字          | 类型                                  | 端点在哪儿                            | 管的是什么     |
| ------------- | ------------------------------------- | ------------------------------------- | -------------- |
| `itemToBlock` | `LlmStreamItem → StreamBlock \| null` | `runner.ts:148`                       | 模型**说**的话 |
| `toolCall`    | `ToolCall → Promise<CallToolResult>`  | `ToolExecutor.route`（executor 持有） | 模型**做**的事 |

```
llm.stream()        ──▶ [ 可插拔链 ] ──▶ itemBlock() ──▶ block ──▶ 屏幕
model 发起工具调用   ──▶ [ 可插拔链 ] ──▶ 路由到目录 ──▶ CallToolResult ──▶ 回给模型
```

`toolCall` 的终端就是 `ToolExecutor` 原先的**路由**本身（`tool-executor.ts` 的
`route`），空链 = 原函数，所以包成链没有改变任何行为 —— 和 `itemToBlock` 一样。
它的输出槽是 `Promise`，因为工具调用是异步的，stage 想拿到结果再决定怎么处理就得 await：

```js
// 改入参：工具根本拿不到原值（脱敏要在这一步做，改返回值已经晚了）
stage: (call, next) => next({ ...call, args: { ...call.args, secret: '███' } })
// 改返回值
stage: async (call, next) => redact(await next(call))
// 取消这次调用：不调 next
stage: () => Promise.resolve({ content: [{ type: 'text', text: 'denied' }], isError: true })
```

**两个位置合起来才是完整的**：只有 `itemToBlock` 时，插件能看模型说的话，但碰不到
任何一次工具调用 —— 脱敏、参数修复、缓存、审计全都写不出来。

插件这样插入（见 `plugins-examples/text-filter.plugin.mjs`）：

```js
api.modules.insertStage('itemToBlock', {
  id: 'my-stage',
  at: 'other-stage', // 可选：插在某个 stage 之前
  stage: (item, next) => {
    const block = next(item) // 后面整条链的结果
    return block && block.kind === 'text'
      ? { ...block, text: block.text.replaceAll('SECRET', '██████') }
      : block
  },
})
```

---

## 4. SubManager

```ts
interface SubManager {
  readonly id: string
  readonly members: string[]
  setEnabled(id, on): { ok: boolean; reason?: string }
  status(): { id; enabled; required }[]
}
```

**只有两个方法，刻意如此。** 一旦它开始转发成员的能力，它就成了整个子系统的门面，
所有消费者都会依赖门面而不是部件——那正是这套设计要消除的耦合，只是抬高了一层。

**成员之间可以随意互联**：`compaction` 直接调 `tokenCount` 不是越界，
它们本来就是一个单元——这正是它们成组的原因。

**开关是逐个成员的，不是整组的。** 整组开关等于提供一个只会把事情弄坏的控件
（没有 `llm` 程序就不是程序了）。

### 分组判据：共享状态

| 组             | 成员                            | 共享什么                 |
| -------------- | ------------------------------- | ------------------------ |
| `conversation` | `llm`, `compaction`, `markdown` | 同一个 `LlmMessage[]`    |
| `tools`        | `tools`, `extern`               | 同一份工具目录与准入集合 |

---

## 5. coreManager：作为插件的管理器

`plugins-examples/core-manager.plugin.mjs` **就是**模块集。改这个文件 → 重启 → 程序换个样子组装。

### 不可插件化的残余（`core/bootstrap.ts`）

只有四步，每步都不可再省：

1. 扫描插件目录 —— 总得有东西找到管理器
2. 建一个**空** registry —— registry 必须先存在才能被填
3. 请管理器填它 —— 模块集是管理器的知识
4. 接住管理器失败 —— 坏掉的插件不能把程序搞死

这不是设计缺陷，是任何自举系统的**不动点**。`cli.tsx` 对进程而言是同一个角色。

### 降级：不是可选项

用户能装的插件，用户就能装坏。所以第 4 步是**真的分支**：

| 情况                                 | 行为       | 是否提示                       |
| ------------------------------------ | ---------- | ------------------------------ |
| 管理器正常                           | 用它的集合 | 静默                           |
| **没装**                             | 用内置集合 | **静默**（首次运行的正常状态） |
| 加载失败                             | 用内置集合 | ⚠️ 报告                        |
| 抛错                                 | 用内置集合 | ⚠️ 报告                        |
| 一个都没注册                         | 用内置集合 | ⚠️ 报告                        |
| 集合不可用（禁了 required / 缺依赖） | 用内置集合 | ⚠️ 报告                        |

**"没装"不提示**：没人配置过的程序本来就没有管理器，每次都报是在训练用户忽略这条消息。
**"装了但坏"必须提示**：这意味着用户编辑的文件不是实际运行的文件，
而这一点他无法从"程序还能跑"推断出来。

真终端验证过双向：正常的静默加载，故意写坏的打印
`模块降级：the core manager failed: deliberately broken for the test` 且 TUI 仍能跑。

---

## 6. 插件能拿到什么

`PluginApi`（`plugin/api.ts`）在原有 6 个能力之外，多了 `modules`：

```ts
interface ModuleHandle {
  modules(): ModuleInfo[] // 有哪些模块、开没开
  isEnabled(id: string): boolean
  insertStage(pipeline, spec) // 插入
  removeStage(pipeline, id) // 移除
  stages(pipeline): string[] // 这条管道里有什么
}
```

**拒绝会被记住**，不只是返回。一个静默失败的 stage 和一个装上了但没效果的 stage
看起来一模一样——而拒绝理由是唯一能区分它们的信息，所以它被存下来供面板显示。

**只读别人的插件**：一个插件只能移除**自己**插入的 stage。宿主按插件名记账，
卸载时由**宿主**负责清理，不依赖插件自己的 teardown——插件在返回清理函数前崩溃的话，
它的 stage 会永远留在管道里，而一个作者已经不在的 stage 比没有更糟：没人能解释它在那干嘛。

---

## 7. 查看：`/modules`

真终端输出：

```
◇ modules   10/10 on   coreManager

  conversation   the context: what produces it, what shortens it, what renders it
    llm               on    required
    compaction        on    optional
    markdown          on    optional

  tools   the tool path: the catalogue, the advertise surface, and the router
    tools             on    required
    extern            on    optional

  ungrouped
    runner            on    required
    hitl              on    optional
    ...
```

第一行的 `coreManager` / `built-in fallback` 是这个面板存在的首要理由——
没有它，跑在降级路径上的会话和正常会话看起来完全一样。

---

## 8. 文件位置

```
tui/src/core/                     被依赖的抽象层，不 import agent/
  module.ts       Module 契约
  chain.ts        有序插入点
  registry.ts     模块与开关、校验、生命周期
  sub-manager.ts  分组
  bootstrap.ts    不可插件化的残余 + 降级
  manager-loader.ts  在磁盘上找管理器
  modules/builtin.ts 把现有能力包成 Module

tui/src/plugin/
  module-handle.ts  插件编译所依据的形状（不 import core/）
  module-bridge.ts  宿主侧：记账、拒绝、按插件清理

tui/plugins-examples/
  core-manager.plugin.mjs       模块集本身
  text-filter.plugin.mjs        插进 itemToBlock 的示范
  in-process-tools.plugin.mjs   本进程工具 + 插进 toolCall 的示范
```

---

## 9. 尚未完成

- **管道开了两条，还有几处没开。** 轮次开始/结束、系统提示组装还没成链。
  每个都是一次「命名一个 entry」，结构上不需要新设计。
  （工具调用前后已经开了：`toolCall`。）
- **模块的 `api` 尚未绑定。** coreManager 注册的是**声明**，`get(id)` 返回
  `undefined`。把声明绑到实际的 live 对象上是 composition 的活（它才持有那些对象）。
  在那之前，编辑模块集改变的是程序**声称**自己由什么组成，还不是它**如何运行**。
- **`ASK_HUMAN_TOOL` 仍是字符串比较**（`runner.ts`）。HITL 拦截靠名字比对而不是能力声明，
  做成可选模块之前必须改成能力查询，否则"禁用 hitl"会静默失效。
- ~~**注册的 per-run 契约未定**~~ → **已定：session 级**。准入集合 `loaded` 跨 run
  存活是刻意的（每轮重置会让模型在每条消息后重新 search + load，浪费 search/load
  拆分要省的上下文预算），写进 `plugin-hub/hub.ts` 的字段注释。
  运行期工具注册的入口（`api.tools.register`）已经开了。
