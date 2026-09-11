# TUI Agent 内核 ↔ 前端 UI 接口（事件契约）设计

> 状态：设计定稿，待评审。实现按此设计走 writing-plans 拆分。

## 目标

为 `@waw/tui`（独立 CLI agent）定义 **Agent 内核 → 前端 UI** 的运行时接口契约，使前端渲染层（含插件生态 overlay/panel/topbar/registry）由**真实 agent 运行时**驱动，而非当前的 `localFeed()` 占位符与硬编码 `registerDefect`。

一句话：**内核是黑盒，前端只消费一个类型化事件流；插件生态的生命周期/PID 由内核事件上报，而不是前端自报。**

## 背景与现状

- `@waw/tui` 2026-09 起为独立 CLI（无平台连接），进程内自带 agent 运行时（fork 自 agent-service 最小闭环，见 `docs/tui.md`）。
- **当前代码树是前端-only**：`tui/src/` 无 `agent/`、`ui/`、`state/`、`local/` 等 `docs/tui.md` 描述的目标模块；`App` 用 `useReducer` + `localFeed()` 占位 feed 渲染 `StreamBlock`，附着 `defect` 示例插件（前端占位，自报 lifecycle+PID）。
- 前端已具备的接缝：
  - `feed`：`subscribe(cb→StreamBlock)` / `run(prompt)` / `cancel()`。
  - reducer：`agentState`（idle/run/done/err）、`blocks: StreamBlock[]`、`metrics: TopMetrics`、`plugins/overlay/topbarOn`。
  - 插件 host：`mount/status/unmount/open/close`；`registry` 存 render（reducer 只存可序列化槽位元数据）。
- 因此本设计是**前瞻性契约**：内核（后端）后续实现，前端按此契约接入。

## 形态（已确认）

**A 事件契约**：定义统一 `AgentEvent` 联合类型；`feed` 升级为发出 `AgentEvent` 的 subject；**纯 mapper** 将事件转为 reducer 动作 + 插件 host 调用。内核封装在 `feed.run(prompt)` 之后，与 UI 解耦、可单测。

## 契约类型

`tui/src/feed/events.ts` —— 内核产出的唯一事件面：

```ts
import type { StreamBlock, AgentState, TopMetrics } from '../ui-state/model.js'
import type { PluginLifecycle, MountRequest } from '../plugin/model.js'

/** 内核→前端 的单条运行时事件。内核是事件唯一来源。 */
export type AgentEvent =
  | { type: 'block'; block: StreamBlock } // 流式内容（user/text/thinking/tool…）
  | { type: 'state'; state: AgentState } // idle/run/done/err 迁移
  | { type: 'metrics'; metrics: Partial<TopMetrics> } // 顶栏 model/ctx/reasoning 等
  | { type: 'hitl'; id: string; prompt: string; suggest?: string } // 需用户应答（ask_human / shell 审批）
  | { type: 'hitlDone'; id: string } // 该 HITL 已被处理，撤下提示
  | { type: 'pluginMount'; request: MountRequest } // 挂载插件 UI（含 render，同进程）
  | { type: 'pluginStatus'; uiId: string; lifecycle: PluginLifecycle; pids?: number[] }
  | { type: 'pluginUnmount'; uiId: string }
```

**确认决策**：

- **HITL 纳入 v1**：随契约一并提供 `feed.respond` 控制通道 + `AppState.hitl` 状态 + HITL 提示 UI，支撑 `ask_human` 与 shell 审批。
- **插件 render 同进程直传**：内核与 UI 同进程，`pluginMount` 事件携带 `MountRequest`（含 `render: PluginUIRender`）。

## Feed 接缝升级

`tui/src/feed/feed.ts` —— 外层形状不变，`subscribe` 改传 `AgentEvent`，新增 `respond` 控制通道：

```ts
export interface Feed {
  /** 开始一次运行（prompt）。内核随后通过 subscribe 代理发射 AgentEvent。 */
  run(prompt: string): void
  /** 把用户对某个 HITL 的应答交回内核。 */
  respond(id: string, answer: string): void
  /** 停止运行并断开订阅。 */
  cancel(): void
  /** 订阅事件流，返回退订函数。 */
  subscribe(cb: (e: AgentEvent) => void): () => void
}
```

## 纯 mapper

`tui/src/feed/mapper.ts` —— 事件 → reducer 动作 / 插件 host 调用，可单测：

```ts
export function mapAgentEvent(
  e: AgentEvent,
  dispatch: (a: AppAction) => void,
  host: PluginHost,
): void {
  switch (e.type) {
    case 'block':
      dispatch({ type: 'append', block: e.block })
      break
    case 'state':
      dispatch({ type: 'setAgentState', state: e.state })
      break
    case 'metrics':
      dispatch({ type: 'setMetrics', metrics: e.metrics })
      break
    case 'hitl':
      dispatch({ type: 'setHitl', hitl: { id: e.id, prompt: e.prompt, suggest: e.suggest } })
      break
    case 'hitlDone':
      dispatch({ type: 'clearHitl', id: e.id })
      break
    case 'pluginMount':
      host.mount(e.request)
      break
    case 'pluginStatus':
      host.status(e.uiId, e.lifecycle, e.pids)
      break
    case 'pluginUnmount':
      host.unmount(e.uiId)
      break
  }
}
```

边界：`dispatch` 为 `useReducer` 的稳定 dispatcher；`host` 为 `createPluginHost(dispatch)` 实例。mapper 内不持状态，纯转发。

## App 装配

- `App` 内 `feed.subscribe(e => mapAgentEvent(e, dispatch, host))`，替换当前仅 `append` 的订阅。
- `localFeed()` 演化为 **stub 内核**：`run` 时发射 `state('run') → block(open/text/…) → block(close) → state('done')`，并发射 `metrics` 与 `pluginMount`（挂载 `defect` 三槽位）——demo 端到端仍可演示，真实内核只需替换 `localFeed()`。
- 插件事件经 mapper 走现有 `host`，故插件生态由**内核事件**驱动，`registerDefect` 硬编码路径移除。
- HITL 提示渲染于输入区上方：`hitl` 非空时输入行显示问题，提交经 `feed.respond(id, answer)`，随后 `hitlDone` 撤下。

## 前端状态新增

`tui/src/ui-state/reducer.ts`：

- `AppState.hitl: { id: string; prompt: string; suggest?: string } | null`
- 动作 `{ type: 'setHitl'; hitl: {…} }`、`{ type: 'clearHitl'; id: string }`
- `submit` 在有 pending HITL 时改为 `feed.respond`（由 App 拦截），而非追加用户块。

`metrics` 事件复用现有 `setMetrics`（顶栏实时更新）。

## 错误与生命周期

- 内核异常：发射 `state('err')`（必要时追加一条 `block('text')` 说明）；`cancel()` 后不再发事件。
- `pluginUnmount` 清理槽位；覆盖了现有 `pluginUnmount` reducer 逻辑。
- `hitlDone` 对未知 id 是 no-op（幂等）。
- 一次 `run` 以 `state('done'|'err')` 收尾；下轮 `run` 重置。

## 测试

- **mapper（表驱动单测）**：每种 `AgentEvent` → 期望的 dispatch / host 调用（mock dispatcher + mock host）。
- **stub 内核**：`localFeed().run(...)` 发射的 `AgentEvent` 序列符合预期；`respond`/`cancel` 行为。
- **reducer**：`setHitl`/`clearHitl`、`submit` 与 HITL 交互。
- **App 集成**：demo 下由 stub 事件驱动流 + 插件三槽位 + HITL 提示（沿用 setImmediate/waitFrame 轮询模式）。

## 影响面 / 冲突

- 不触碰 `layout-model.ts`、`plugin/model.ts`、`registry.ts`、`host.ts` 的既有接口（`feed`/mapper 仅新增映射）。
- `app.tsx` 订阅与映射逻辑小改；`cli.tsx` 不变。
- 插件生态改由 stub 内核 `pluginMount` 事件驱动：`registerDefect(host)` 的 3 次 `host.mount` 转为 stub 内核发射 `pluginMount` 事件（`registerDefect` 可保留为 stub 内部的挂载定义 helper），`test/plugin.test.ts` 中针对 `registerDefect` 的断言随之调整（改为断言 stub 内核发出的 `pluginMount` 事件序列）。
- 其余既有 88 条测试保持绿，新增 mapper/stub/hitl 覆盖。

## 待实现（由 writing-plans 拆分）

1. `events.ts`（`AgentEvent` 类型）
2. `feed.ts` 升级（`respond` + `AgentEvent` subject）
3. `mapper.ts`（纯映射）+ 单测
4. `stub-llm`/`localFeed` 改发 `AgentEvent`（stub 内核）
5. reducer：`hitl` 状态 + `setHitl/clearHitl` + submit 拦截
6. HITL 提示 UI（输入区上方）
7. `app.tsx` 接线（订阅 mapper、移除 `registerDefect` 硬编码、HITL 提交）
8. 测试与验证
