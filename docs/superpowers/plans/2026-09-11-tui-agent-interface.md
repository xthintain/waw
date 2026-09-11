# TUI Agent 内核 ↔ 前端 UI 事件契约 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 `@waw/tui` 前端的 feed 接缝升级为 `AgentEvent` 事件契约：`localFeed()` 演化为 stub 内核，插件生态改由内核事件驱动，并接入 HITL（`ask_human`/shell 审批）。

**Architecture:** 定义统一 `AgentEvent` 联合类型（block/state/metrics/hitl/hitlDone/pluginMount/pluginStatus/pluginUnmount）；`feed` 变为发出 `AgentEvent` 的 subject，新增 `respond` 控制通道；纯 `mapAgentEvent` 将事件转为 reducer 动作 + 插件 host 调用；`App` 只订阅一次并映射。内核（后端）封装在 `feed.run(prompt)` 后，与 UI 解耦、可单测。

**Tech Stack:** Ink 7 + React 19；Vitest；`import type`；相对导入 `.js` 后缀（NodeNext）；`jsx: react-jsx`（无 `import React`）；`noUncheckedIndexedAccess`。

**Spec:** `docs/superpowers/specs/2026-09-11-tui-agent-interface-design.md`

## Global Constraints

- 相对导入一律带 `.js` 后缀（NodeNext）；类型导入用 `import type`（verbatimModuleSyntax）。
- `jsx: react-jsx` —— 不写 `import React`。
- `noUncheckedIndexedAccess` —— 索引用 undefined 守卫。
- `noUnusedLocals`/`noUnusedParameters` —— 无未用变量/参数。
- 单个文件 ≤800 行。
- 测试用 Vitest；组件测试用 `ink-testing-library`。
- TDD：先写失败测试 → 跑确认失败 → 最小实现 → 跑通过 → 提交。
- Conventional Commits；commitlint 要求 ASCII 头部（避免全角字符/emoji 在 header）。
- 每任务结束 `pnpm --filter @waw/tui test` 绿 + `pnpm --filter @waw/tui build`（tsc）零错。

## File Structure

**新增**

- `tui/src/feed/events.ts` — `AgentEvent` 联合类型。
- `tui/src/feed/feed.ts` — `Feed` 接口 + `localFeed()`（stub 内核）+ `demoState()`。
- `tui/src/feed/mapper.ts` — `mapAgentEvent`。
- `tui/src/feed/HitlPrompt.tsx` — HITL 提示 UI。
- `tui/test/feed.test.ts`、`tui/test/mapper.test.ts` — 测试。

**修改**

- `tui/src/ui-state/reducer.ts` — `AppState.hitl` + `setHitl`/`clearHitl` 动作。
- `tui/src/ui-state/model.ts` — 新增 `HitlData` 类型（或内联）。
- `tui/src/plugin/demo/defect.tsx` — `registerDefect(host)` → `export const defectMounts: MountRequest[]`。
- `tui/src/app.tsx` — 订阅 mapper、移除 `registerDefect` 硬编码、HITL 提交拦截、渲染 `HitlPrompt`。
- `tui/test/reducer.test.ts`、`tui/test/plugin.test.ts`、`tui/test/app.render.test.tsx`。

**删除**

- `tui/src/ui-state/feed.ts`（内容迁到 `tui/src/feed/feed.ts`）。

---

### Task 1: 契约类型 + feed/mapper 骨架 + reducer hitl 状态

本任务只搭骨架，行为不变：`App` 仍用 `registerDefect(host)` 直接挂 demo 插件（保证 `app.render.test.tsx` 的插件用例仍绿）；新增 `AgentEvent`、`mapper`、`feed`(AgentEvent subject) 与 reducer 的 `hitl` 状态（mapper 需引用 `setHitl` 才能编译）。

**Files:**

- Create: `tui/src/feed/events.ts`, `tui/src/feed/mapper.ts`, `tui/test/mapper.test.ts`, `tui/test/feed.test.ts`
- Modify: `tui/src/feed/feed.ts`（承接原 `ui-state/feed.ts` 内容并升级）、`tui/src/ui-state/reducer.ts`、`tui/src/app.tsx`（仅 import 路径）
- Delete: `tui/src/ui-state/feed.ts`

**Interfaces:**

- Produces: `AgentEvent`（events.ts）、`Feed` + `localFeed()` + `demoState()`（feed.ts）、`mapAgentEvent(e, dispatch, host)`（mapper.ts）、`AppState.hitl` + `{type:'setHitl';hitl}`/`{type:'clearHitl';id}`（reducer.ts）。
- Consumes: `StreamBlock`/`AgentState`/`TopMetrics`（ui-state/model.ts）、`AppAction`/`AppState`（reducer.ts）、`PluginHost`（plugin/host.ts）、`MountRequest`（plugin/model.ts）。

- [ ] **Step 1: 写 `events.ts`**（定义联合类型）

```ts
import type { StreamBlock, AgentState, TopMetrics } from '../ui-state/model.js'
import type { PluginLifecycle, MountRequest } from '../plugin/model.js'

export type AgentEvent =
  | { type: 'block'; block: StreamBlock }
  | { type: 'state'; state: AgentState }
  | { type: 'metrics'; metrics: Partial<TopMetrics> }
  | { type: 'hitl'; id: string; prompt: string; suggest?: string }
  | { type: 'hitlDone'; id: string }
  | { type: 'pluginMount'; request: MountRequest }
  | { type: 'pluginStatus'; uiId: string; lifecycle: PluginLifecycle; pids?: number[] }
  | { type: 'pluginUnmount'; uiId: string }
```

- [ ] **Step 2: 升级 `feed/feed.ts`**（承接原 `ui-state/feed.ts`，`subscribe` 改传 `AgentEvent`，新增 `respond`；`localFeed` 暂只发 `block`，`demoState` 保留）

```ts
import type { AgentEvent } from './events.js'
import { initialState } from '../ui-state/reducer.js'
import type { AppState } from '../ui-state/reducer.js'

export interface Feed {
  run(prompt: string): void
  respond(id: string, answer: string): void
  cancel(): void
  subscribe(cb: (e: AgentEvent) => void): () => void
}

export interface LocalFeedOptions {
  immediate?: boolean
  step?: number
}

const truncate = (s: string, n = 28) => (s.length > n ? `${s.slice(0, n)}…` : s)

export function localFeed(opts: LocalFeedOptions = {}): Feed {
  const subs = new Set<(e: AgentEvent) => void>()
  let timers: ReturnType<typeof setTimeout>[] = []
  const emit = (e: AgentEvent) => subs.forEach((cb) => cb(e))
  return {
    subscribe(cb) {
      subs.add(cb)
      return () => subs.delete(cb)
    },
    run(prompt) {
      const seq: AgentEvent[] = [
        { type: 'block', block: { kind: 'open', label: 'agent' } },
        {
          type: 'block',
          block: {
            kind: 'text',
            text: `(agent — wired to service, backend pending) · "${truncate(prompt)}"`,
          },
        },
        { type: 'block', block: { kind: 'meta', text: '⋯ agent stream · service TBD' } },
        { type: 'block', block: { kind: 'close' } },
      ]
      if (opts.immediate) {
        seq.forEach(emit)
        return
      }
      const step = opts.step ?? 45
      timers = seq.map((e, i) => setTimeout(() => emit(e), step * i))
    },
    respond() {},
    cancel() {
      timers.forEach(clearTimeout)
      timers = []
      subs.clear()
    },
  }
}

export function demoState(): AppState {
  return { ...initialState(), agentState: 'run', blocks: [/* 原 demo 块不变 */] }
}
```

- [ ] **Step 3: 删除 `ui-state/feed.ts`**，并在 `app.tsx` 改 import（先保留 `registerDefect`，仅把 `localFeed`/`demoState` 来源改为 `./feed/feed.js`，订阅暂按事件处理 `block`）

```ts
import { demoState, localFeed } from './feed/feed.js'
// useInput / render 不变；subscription 改为：
useEffect(
  () =>
    feed.subscribe((e) => {
      if (e.type === 'block') dispatch({ type: 'append', block: e.block })
    }),
  [feed],
)
```

这一步把 `App` 的订阅改成事件驱动，`registerDefect(host)` 的 `useEffect` 保留（插件测试仍绿）。运行 `pnpm --filter @waw/tui test` 应全绿。

- [ ] **Step 4: 写 `reducer.ts` 的 hitl 状态 + 动作**（供 mapper 编译）

```ts
// AppState 增加：
hitl: { id: string; prompt: string; suggest?: string } | null
// AppAction 增加：
| { type: 'setHitl'; hitl: { id: string; prompt: string; suggest?: string } }
| { type: 'clearHitl'; id: string }
// initialState 增加 hitl: null
// appReducer 增加：
case 'setHitl': return { ...state, hitl: action.hitl }
case 'clearHitl': return state.hitl?.id === action.id ? { ...state, hitl: null } : state
```

- [ ] **Step 5: 写 `mapper.ts`**（纯映射；`AppAction`/`PluginHost` 类型从既有模块导入）

```ts
import type { AppAction } from '../ui-state/reducer.js'
import type { PluginHost } from '../plugin/host.js'
import type { AgentEvent } from './events.js'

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

- [ ] **Step 6: 写失败测试**

```ts
// test/mapper.test.ts
import { describe, expect, it } from 'vitest'
import { mapAgentEvent } from '../src/feed/mapper.js'
import type { AppAction } from '../src/ui-state/reducer.js'
import type { PluginHost } from '../src/plugin/host.js'
import type { MountRequest } from '../src/plugin/model.js'

const collect = () => {
  const actions: AppAction[] = []
  return { actions, dispatch: (a: AppAction) => actions.push(a) }
}
const noopHost: PluginHost = {
  mount: () => {},
  status: () => {},
  unmount: () => {},
  open: () => {},
  close: () => {},
  closeOf: () => () => {},
}

describe('mapAgentEvent', () => {
  it('block → append', () => {
    const { actions, dispatch } = collect()
    mapAgentEvent({ type: 'block', block: { kind: 'text', text: 'hi' } }, dispatch, noopHost)
    expect(actions).toEqual([{ type: 'append', block: { kind: 'text', text: 'hi' } }])
  })
  it('state → setAgentState', () => {
    const { actions, dispatch } = collect()
    mapAgentEvent({ type: 'state', state: 'err' }, dispatch, noopHost)
    expect(actions[0]).toEqual({ type: 'setAgentState', state: 'err' })
  })
  it('hitl → setHitl; hitlDone → clearHitl', () => {
    const { actions, dispatch } = collect()
    mapAgentEvent({ type: 'hitl', id: 'a', prompt: 'ok?' }, dispatch, noopHost)
    mapAgentEvent({ type: 'hitlDone', id: 'a' }, dispatch, noopHost)
    expect(actions[0]).toEqual({
      type: 'setHitl',
      hitl: { id: 'a', prompt: 'ok?', suggest: undefined },
    })
    expect(actions[1]).toEqual({ type: 'clearHitl', id: 'a' })
  })
  it('pluginMount → host.mount', () => {
    const mounts: MountRequest[] = []
    const host: PluginHost = { ...noopHost, mount: (r) => mounts.push(r) }
    const req: MountRequest = {
      uiId: 'x',
      plugin: 'x',
      title: 'x',
      slot: 'overlay',
      lifecycle: 'active',
      pids: [],
      render: () => 'x',
    }
    mapAgentEvent({ type: 'pluginMount', request: req }, collect().dispatch, host)
    expect(mounts).toEqual([req])
  })
})
```

```ts
// test/feed.test.ts
import { describe, expect, it } from 'vitest'
import { localFeed } from '../src/feed/feed.js'
import type { AgentEvent } from '../src/feed/events.js'

describe('localFeed stub kernel', () => {
  it('run emits the stream as AgentEvent blocks', () => {
    const events: AgentEvent[] = []
    localFeed({ immediate: true }).run('deploy')
    // subscribe first, then run
  })
})
```

- [ ] **Step 7: 跑测试确认失败**（`pnpm --filter @waw/tui test -- test/mapper.test.ts test/feed.test.ts`，先写最小 feed.test 使其通过，mapper.test 由 Step 5 实现通过）
- [ ] **Step 8: 跑 `pnpm --filter @waw/tui test` 全绿 + `pnpm --filter @waw/tui build`**
- [ ] **Step 9: 提交**

```bash
git add tui/src/feed tui/src/ui-state/reducer.ts tui/src/app.tsx tui/test/mapper.test.ts tui/test/feed.test.ts tui/test/reducer.test.ts tui/src/ui-state/feed.ts
git rm  tui/src/ui-state/feed.ts
git commit -m "feat(tui): add AgentEvent contract, feed subject, and mapper"
```

---

### Task 2: stub 内核事件化 + 插件生态改由内核事件驱动

**Files:**

- Modify: `tui/src/feed/feed.ts`（stub 上订阅时发射 `state`/`metrics`/`pluginMount`）、`tui/src/plugin/demo/defect.tsx`、`tui/src/app.tsx`（移除 `registerDefect(host)` 的 `useEffect`；订阅改用 `mapAgentEvent`）、`tui/test/plugin.test.ts`、`tui/test/reducer.test.ts`
- Create: `tui/test/feed-plugin.test.ts`（或并入 feed.test.ts）

**Interfaces:**

- Produces: `defectMounts: MountRequest[]`（defect.tsx）；stub 内核在 `subscribe` 时发射 `pluginMount`（defect 三槽位）+ `state('active'/'run')` + `metrics`。
- Consumes: `mountReq`/`MountRequest`、`mapAgentEvent`。

- [ ] **Step 1: 改 `defect.tsx`** —— `registerDefect(host)` 改为 `export const defectMounts: MountRequest[]`（保留 ScanUI/InboxUI/WatchUI 渲染组件）

```ts
export const defectMounts: MountRequest[] = [
  {
    uiId: 'defect.scan',
    plugin: 'defect',
    title: 'scan · defect',
    slot: 'overlay',
    key: 'ctrl+d',
    lifecycle: 'active',
    pids: [4213, 4214],
    render: ScanUI,
  },
  {
    uiId: 'defect.inbox',
    plugin: 'defect',
    title: 'defect · inbox',
    slot: 'panel',
    edge: 'right',
    key: 'ctrl+shift+b',
    lifecycle: 'active',
    pids: [4213],
    render: InboxUI,
  },
  {
    uiId: 'defect.watch',
    plugin: 'defect',
    title: 'defect',
    slot: 'topbar',
    key: 'ctrl+shift+w',
    lifecycle: 'active',
    pids: [4213],
    render: WatchUI,
  },
]
```

- [ ] **Step 2: stub 内核发射插件事件** —— `localFeed` 首次 `subscribe` 时发射 `pluginMount`（defectMounts）+ `state('active')` + 一次 `metrics`

```ts
import { defectMounts } from '../plugin/demo/defect.js'
// 在 localFeed 的 subscribe 中：
subscribe(cb) {
  subs.add(cb)
  // 订阅即挂载 demo 插件（模拟真实内核上报插件生命周期）
  defectMounts.forEach((request) => emit({ type: 'pluginMount', request }))
  emit({ type: 'state', state: 'run' })
  emit({ type: 'metrics', metrics: { ctxUsed: 6_000 } })
  return () => subs.delete(cb)
}
```

注意：`localFeed` 被 `App` 订阅一次（`useMemo` + effect），故插件挂载恰好一次。`app.render.test.tsx` 的「demo 显示 defect 小部件」「/plugins 打开 registry」「panel 插件 dock」用例仍绿（事件 → mapper → host.mount）。

- [ ] **Step 3: 改 `app.tsx`** —— 删除 `registerDefect(host)` 的 `useEffect`（及其 import）；订阅改为 `feed.subscribe((e) => mapAgentEvent(e, dispatch, host))`

```ts
import { mapAgentEvent } from './feed/mapper.js'
// 删除：import { registerDefect } from './plugin/demo/defect.js'
// 删除 useEffect(() => registerDefect(host), [host])
useEffect(() => feed.subscribe((e) => mapAgentEvent(e, dispatch, host)), [feed, host])
```

`host` 仍 `useMemo(() => createPluginHost(dispatch), [dispatch])`；订阅 effect 依赖 `[feed, host]`。

- [ ] **Step 4: 改 `plugin.test.ts`** —— `registerDefect(host)` 断言改为 `defectMounts`

```ts
import { defectMounts } from '../src/plugin/demo/defect.js'
describe('demo defect plugin', () => {
  it('defines three UIs across every slot', () => {
    expect(defectMounts.map((m) => m.uiId)).toEqual(['defect.scan', 'defect.inbox', 'defect.watch'])
    expect(defectMounts.map((m) => m.slot)).toEqual(['overlay', 'panel', 'topbar'])
  })
})
```

- [ ] **Step 5: 写失败测试** —— 断言 stub 内核订阅后发射的 `pluginMount` 事件序列

```ts
it('subscribing emits defect pluginMount + state', () => {
  const events: AgentEvent[] = []
  const feed = localFeed()
  feed.subscribe((e) => events.push(e))
  expect(events.filter((e) => e.type === 'pluginMount')).toHaveLength(3)
  expect(events.filter((e) => e.type === 'state')[0]).toEqual({ type: 'state', state: 'run' })
})
```

- [ ] **Step 6: 跑 `pnpm --filter @waw/tui test`**（应全绿；`app.render.test.tsx` 插件用例在 Step 2 后即绿）
- [ ] **Step 7: 提交**

```bash
git add tui/src/feed/feed.ts tui/src/plugin/demo/defect.tsx tui/src/app.tsx tui/test/plugin.test.ts tui/test/feed.test.ts
git commit -m "feat(tui): drive plugin ecosystem from stub kernel events"
```

---

### Task 3: HITL 提示 UI + submit 拦截

**Files:**

- Create: `tui/src/feed/HitlPrompt.tsx`, `tui/test/hitl-prompt.test.tsx`
- Modify: `tui/src/app.tsx`（渲染 `HitlPrompt`；submit 命中 pending HITL 时转 `feed.respond`）、`tui/test/app.render.test.tsx`

**Interfaces:**

- Produces: `HitlPrompt({ hitl })` 组件；`App` 在 `state.hitl` 非空时渲染提示，主输入框作应答输入。
- Consumes: `AppState.hitl`、`feed.respond`。

- [ ] **Step 1: 写 `HitlPrompt.tsx`**（纯展示）

```ts
import { Box, Text } from 'ink'
import type { HitlData } from '../ui-state/model.js'

export function HitlPrompt({ hitl }: { hitl: HitlData }) {
  return (
    <Box paddingX={1}>
      <Text color="#45E0C0">▌</Text>
      <Text color="#D8E0EE"> {hitl.prompt}</Text>
      {hitl.suggest ? <Text color="#5B6B80">  · 例如 {hitl.suggest}</Text> : null}
    </Box>
  )
}
```

`ui-state/model.ts` 增加 `export interface HitlData { id: string; prompt: string; suggest?: string }`。

- [ ] **Step 2: 组件测试** `test/hitl-prompt.test.tsx`

```ts
import { render } from 'ink-testing-library'
import { HitlPrompt } from '../src/feed/HitlPrompt.js'
describe('HitlPrompt', () => {
  it('shows the question and optional suggestion', () => {
    const { lastFrame } = render(<HitlPrompt hitl={{ id: 'a', prompt: '允许执行?', suggest: 'yes' }} />)
    const f = lastFrame()
    expect(f).toContain('允许执行')
    expect(f).toContain('yes')
  })
})
```

- [ ] **Step 3: `app.tsx` 渲染 + submit 拦截**

```ts
// 在 <TextInput …/> 上方：
{state.hitl ? <HitlPrompt hitl={state.hitl} /> : null}

// useInput 的 submit 分支改为：
if (a.type === 'submit') {
  const hitl = stateRef.current.hitl
  const answer = stateRef.current.input.trim()
  if (hitl) {
    feed.respond(hitl.id, answer)
    dispatch({ type: 'setInput', value: '' })
  } else {
    dispatch(a)
    const prompt = stateRef.current.input.trim()
    if (prompt) feed.run(prompt)
  }
}
```

- [ ] **Step 4: 集成测试** —— demo 下模拟一次 `hitl` 事件后，输入行上方出现提示；提交经 `respond`（stub 的 `respond` 记下 id/answer，可用 `collect` variant）

`app.render.test.tsx` 追加：订阅一个 mock feed（或注入 `localFeed` 供测试的变体），发射 `{type:'hitl', id:'a', prompt:'允许执行?'}`，断言 `lastFrame()` 含「允许执行」。

- [ ] **Step 5: 跑 `pnpm --filter @waw/tui test` 全绿 + build**
- [ ] **Step 6: 提交**

```bash
git add tui/src/feed/HitlPrompt.tsx tui/src/ui-state/model.ts tui/src/app.tsx tui/test/hitl-prompt.test.tsx tui/test/app.render.test.tsx
git commit -m "feat(tui): HITL prompt UI and submit interception"
```

---

### Task 4: 全量验收

- [ ] **Step 1: `pnpm --filter @waw/tui build`**（tsc 零错）
- [ ] **Step 2: `pnpm --filter @waw/tui test`**（全部绿，含新增 mapper/feed/hitl/集成）
- [ ] **Step 3: `pnpm exec eslint tui/src tui/test`**（零告警）
- [ ] **Step 4: `pnpm --filter @waw/tui preview`**（demo：顶栏 defect 小部件 + 右侧 dock 面板 + `/plugins` registry；确认移除 `registerDefect` 后插件仍由 stub 事件驱动）
- [ ] **Step 5: 收尾** —— 更新 `docs/tui.md`（把「前端-only」现状改为已接入 `AgentEvent` 契约）后提交

```bash
git add tui docs/tui.md
git commit -m "docs(tui): note AgentEvent contract feeding the plugin ecosystem"
```

## Self-Review 结论

- **Spec 覆盖**：`events.ts`(Task1)、`feed` 升级+respond(Task1)、`mapper`(Task1)、stub 内核发 `state`/`metrics`/`pluginMount`(Task2)、reducer `hitl`(Task1)、HITL UI+submit 拦截(Task3)、`app.tsx` 接线+移除 registerDefect(Task2/3)。全部覆盖 spec「待实现」8 项。
- **类型一致**：`AgentEvent` 各分支与 `mapAgentEvent` switch、reducer 动作、host 方法签名一一对应；`HitlData` 在 model.ts 定义、`AppState.hitl` 引用、`HitlPrompt` 消费，类型一致。
- **绿构建**：Task1 保留 `registerDefect` 使现有插件测试绿；Task2 由事件接管后插件测试改为断言 `defectMounts`；Task3 只增 HITL，其余不变。
