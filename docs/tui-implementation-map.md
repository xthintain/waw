# `@waw/tui` 实现地图

> 按子系统拆解 TUI 的代码实现：进程如何装配、一次 run 如何流动、事件如何到屏幕、会话如何落盘、
> 插件与 host 各自的边界在哪里。**以代码为准**；用户可见行为见 [`tui.md`](./tui.md)，
> 模块系统见 [`tui-core-modules.md`](./tui-core-modules.md)，输入设计见
> [`tui-input-design.md`](./tui-input-design.md)。
>
> 行号以 2026-11-17 的 `main`（`b1db64d8`）为准；后续改动后请以符号名检索为准。
> 本文由 8 路子系统的代码深读 + 文档漂移/覆盖交叉校验汇总而成，§11 列出 `tui.md`
> 中已经被代码推翻的说法。

## 目录

1. [全局图与三个运行形态](#1-全局图与三个运行形态)
2. [启动与装配](#2-启动与装配)
3. [一次 run 的完整生命周期](#3-一次-run-的完整生命周期)
4. [事件层与 UI 状态](#4-事件层与-ui-状态)
5. [渲染与布局](#5-渲染与布局)
6. [持久化与会话](#6-持久化与会话)
7. [插件生态与流水线](#7-插件生态与流水线)
8. [host 控制面](#8-host-控制面)
9. [配置](#9-配置)
10. [测试三轨](#10-测试三轨)
11. [文档漂移](#11-文档漂移)
12. [反直觉点与隐性契约](#12-反直觉点与隐性契约)
13. [改动入口速查](#13-改动入口速查)
14. [值得跟踪的未决问题](#14-值得跟踪的未决问题)

---

## 1. 全局图与三个运行形态

TUI 不是"连后端的客户端"，而是一个**自带 agent 运行时的完整进程**：
`tui/src/agent/` 是从 agent-service fork 出来的独立内核，`tui/src/feed/` 是内核到 UI 的
事件总线，`tui/src/app.tsx` 是唯一的 UI 装配根，`plugin/` + `plugin-hub/` 是两套互不依赖的
扩展生态，`host/` 把同一个内核包成无头 HTTP 服务给桌面壳用。

```
终端(CLI) / 桌面(Tauri) / VS Code(stdio)
        │
        ▼
   App (app.tsx) ── mapAgentEvent(纯函数) ── appReducer(UI 唯一状态)
        │ subscribe
        ▼
   Feed (kernelFeed, feed/feed.ts)          ← 多会话 SessionState：
     history / blocks / controller / checkpoint / queue / pending HITL
        │ kernel.run(params)
        ▼
   createComposition (agent/composition.ts)
     ToolRegistry · RunToolSurface · ToolExecutor
     12 条 pipeline · PluginHub · ModuleRegistry · bundled 机制
        │ async generator
        ▼
   runAgent (agent/runner.ts) ── llmTurn ── @waw/llm-compat ── 供应商
        │                    └─ ToolExecutor → 内置工具 / MCP·插件 / 远端 RPC / 后台任务
        ▼
   AgentEvent 流 ── feed.emit(补 sessionId/requestId) ── 订阅者
                                                     └─ host: SSE /events
        │
        ▼
   local/history.ts → sessions/<id>.jsonl + meta.sqlite
```

| 形态       | 入口                         | mode      | 工具面                        | 特点                                                                 |
| ---------- | ---------------------------- | --------- | ----------------------------- | -------------------------------------------------------------------- |
| CLI        | `cli.tsx` → `render(<App/>)` | `cli`     | 9 个 slim 工具                | Ink 全屏 TUI；插件 UI 在进程内渲染                                   |
| HTTP host  | `host/http-host-entry.ts`    | `desktop` | 105 个内置工具（常驻 + 按需） | `127.0.0.1:5191`；JSON 控制面 + 单向 SSE；给 `desktop/agent-desktop` |
| stdio host | `host/stdio-host-entry.ts`   | `desktop` | 同上                          | JSON-line 协议；供 VS Code 嵌入                                      |

CLI 与 host 只在**装配**和**传输**上不同，内核是同一个 `kernelFeed`
（`host/session.ts:62-65`；CLI 是 `app.tsx:53` 的默认 `mode='cli'`）。desktop 模式多出来的：
`on-demand-policy` 工具披露、`TaskRegistry`（后台任务）、`registerDesktopBuiltinTools`、
`present` 画廊 sink，以及 host 启动时的 `repairStaleRuns / resumeInterruptedPlans`
（`http-host.ts:556-600`）——CLI 刻意不做这些。

---

## 2. 启动与装配

### 2.1 进程引导

1. `cli.tsx:8` `render(<App/>, {exitOnCtrlC:false})`——Ink 不管 Ctrl+C，退出由键盘路由决定。
2. `cli.tsx:13` 写 `\x1b[?25l` 隐藏原生光标；`cli.tsx:19` 开 SGR 鼠标上报（1000+1006）；
   退出钩子恢复光标、关上报（`cli.tsx:20-36`）。
3. `app.tsx` 挂载时先 `loadLayout()` 再 `dispatch hydrateLayout`（`:155-162`），
   **必须早于 feed 订阅**——否则插件 boot 挂上的 pane 会被旧布局覆盖。
4. `kernelFeed()` 里先 `ensureBuiltinSkillBooks()`（`feed.ts:79`），再 `createComposition`
   （`:474-508`）。

### 2.2 `createComposition`

`composition.ts:332-764` 是组合根：

1. 建 `ToolRegistry`、`PluginHub`（`plugins.json`）、`ModuleRegistry`（调用方注入或空）。
2. 建 `ToolGate`、`RunToolSurface`、`ToolExecutor`，并把 `remote-routing` stage 插进
   `toolCall` 链（`:465-476`）。
3. `createAgentPipelines` 建 12 条链（`:532-538`）；`PluginModuleBridge` 把插件可见的模块句柄
   接到同一份 registry 与 chain 上（`:539-543`）。
4. 建 `subagentPort`：共享 registry、独立 surface/executor、`maxRounds=100`、`onHtl` 恒为 no
   （`:554-660`）。
5. `runBundledPlugins(BUNDLED_PLUGINS)` 注册 plan/goal/pursuit/spec/workflow/memory/hooks/
   tasks/scheduler/… 机制工具（`:689-736`）。
6. CLI 只注册 9 个工具（`:748-764`）；desktop 走 `registerDesktopBuiltinTools`，并用
   `DESKTOP_TOOL_NAMES` 做启动断言（缺一个直接 throw）。

### 2.3 App 的职责边界

`app.tsx` 是唯一装配根：持有 reducer、feed 订阅、全局键盘路由、帧布局。它**只订阅一次**
feed（`:168`），每帧交给纯函数 `mapAgentEvent`。reducer 只记录"意图"
（`quitRequested` / `resumeRequested` / `compactRequested` / `pluginOp` / `configEffect`…），
真正的 I/O 由 `app.tsx` 的 effect 执行——这条分工贯穿全部交互，新增功能时不要破坏它。

---

## 3. 一次 run 的完整生命周期

### 3.1 提交到开跑

- 键盘 → `chunkToKeyEvents`（`input/keys.ts:99-138`，把合并读取里的 `\r` 拆出来）→
  `keyToActions` 按**固定优先级**路由：Ctrl+C → 滚轮 → overlay → Ctrl+L/M/E/O/R → menu →
  layout → palette → thinking pager → 普通输入（`keys.ts:147-201`）。
- `submit`（`ui-state/helpers.ts:214-237`）乐观追加 user block；若正在跑则 append
  "已加入运行队列"提示。
- `feed.run`（`feed/api-run.ts:49-83`）：每会话一个 `AbortController`、一个 `ActionQueue`、
  一个 `requestId`，`checkpoint={requestId,status:'running'}`。
  **同一会话同时只允许一个 run**，不同会话可并发。
- `api-run.ts:118-129` 立刻发 `run_started`，然后 `consumeSummary`（等上一轮后台摘要落地）
  → `startSummary` → `emitStats`。
- 组 `RunParams`：`messages = state.history`（**同一个数组引用**）、`signal`、
  `actionQueue`、`notices`、`onHtl`、`onProgress`、`onTurnEnd`（`:264-321`）。

### 3.2 内核主循环 `runAgent`

`runner.ts:146-200` 起手：写 user message/block、开 `open` 块、强制 checkpoint，然后每轮：

1. **每轮起始**：`dequeue()` 全量取出运行中插话，合并成一条 user 消息 + 一条 P1/P2/P3
   优先级提示（`runner.ts:215-221`）；`notices.splice(0)` 作为普通 user 消息注入
   （`:226-230`）；`turnStart` seam 可再注入。
2. **`llmTurn`**（`runner-support.ts:264-628`）：
   - 先算 `thresholdTokens`（软阈值，默认 `contextTokens × 0.85`）与 90% 硬限；
   - 同步压缩/后台摘要见 §3.5；
   - `deps.llm.stream(...)`（`:427`）→ `@waw/llm-compat`；wire 不匹配时**只在尚未产出时**
     换协议重试一次（`agent/llm.ts:97-128`）；可重试错误按 3s→6s→12s→24s→30s 退避，最多 5 次；
   - thinking 立即 emit；text 先压进 `held`（正文要等本轮 tool_call 集合确定才提交）；
     tool_call 收集进 `calls`；
   - 收尾写 assistant message（含 `tool_calls`），清 `pending.text`；
   - **`incomplete`（工具参数没写完）整轮 tool_calls 全部丢弃**，不执行任何一个
     （`runner-support.ts:603-614`）；例外：`agent/tools/repair-policy.ts` 白名单里的
     无副作用工具（`cmd::plan::*`）在参数**停在字符串中间**时由 wire 补齐后执行
     （`packages/llm-compat/src/wire/truncated-args.ts`）。
3. **finish 分类**（`packages/llm-compat/src/finish.ts:80-97` + `runner.ts:284`）：

| 分类                                             | 行为                                                                                                                                                                                                                         |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `end` / `blocked`                                | 结束本轮                                                                                                                                                                                                                     |
| `tool_use`                                       | 执行工具                                                                                                                                                                                                                     |
| `truncated` / `paused` / `broken` / `incomplete` | 注入"从中断处继续"的**普通 user 消息**再跑；连续上限 `MAX_STREAM_RESUMES=3`（`runner.ts:52`），任何带工具调用的回合把计数器清零（`:548`）。`incomplete` 的消息点名被截断的工具；预算耗尽直接产出错误块停跑，不交给计划看门狗 |
| 没有 finish item                                 | 按 `end` 处理，避免网关不守协议时重试风暴                                                                                                                                                                                    |

4. **工具执行**（`runner.ts:360-541`）：父代理串行 `await` 每个 call，没有 turn 内并发。
   `misc::ask_human` 在 executor 之前按**原始名字**拦截；其他走 `executor.call`。
5. **停止条件**：`calls.length===0 && !continuation.inject && 队列空`（`runner.ts:583`）。
   带 tool_calls 的回合不能停。`continuation` seam（pursuit 插件）决定计划/目标是否还要推进。
6. **收尾**：必须有 `close` 块 + `state` 帧（`runner.ts:640-644,673-680`），否则 feed 的
   rail/ledger 不结束。

### 3.3 工具路由：五道门

`ToolExecutor.route`（`tool-executor.ts:158-261`）顺序固定：

```
resolveToolName（宽松名字解析）
 → surface.isDisabled（含 module gate）
 → surface.isOnDemandUnloaded（未 tool::load）
 → toolBlacklist（命中返回 __waw_tool_approval_required__ marker）
 → parallel beforeWrite（per-file 写锁）
 → 内置 registry handler
 → 否则 plugin hub（extern）
```

两个关键设计：

- **广告与执行双重校验**：`toOpenAiTools` 不广告未加载的按需工具
  （`tool-surface.ts:283-311`），`route` 调用前再拒绝一次（`:177-187`）——只做前者，
  模型仍能猜名字绕过 search/load。
- **失败永远是结果不是异常**：handler throw → `toolFailure`，extern 异常 →
  `external tool failed`，pipeline stage 异常 → `tool call pipeline failed`；本轮不中断，
  模型拿到原因可重试。

### 3.4 shell 与 HITL

`shell::exec` 是本项目最厚的一条链路：

1. `resolveShellTarget()`（`shell-target.ts`）是 shell/flavor 的**唯一来源**
   （`WAW_SHELL_EXECUTABLE` > `WAW_PWSH_PATH` > 平台默认）。
2. `evaluateShellPolicy` 判黑名单。命中 → 返回 `__waw_shell_approval_required__` marker
   （`isError:false`），runner 用 `detectToolApproval` 识别后发 `hitl` 事件；用户批准 →
   带 `bypassShellBlacklist:true` **重发**（`runner.ts:498-503`）。HITL 等待时间从 `toolMs`
   中扣除。
3. `execShellWithBudget` 先拿 `toolchain` 全局锁（build/test/install 串行），再 `spawnShellJob`：
   - POSIX `-c` + `detached:true` 建进程组，杀进程用 `process.kill(-pid)`；
     pwsh 用 `-EncodedCommand`（UTF-16LE Base64，无引号注入面），杀进程用 `taskkill /T /F`；
   - 退出前有 500ms `PIPE_DRAIN_GRACE_MS`，防孙进程占住 stdout 让 `close` 永不触发；
   - 输出先 `decodeShellOutput`（解 CLIXML / 去 ANSI / CRLF→LF）再 `capHeadTail`
     （60% 头 + 40% 尾）。
4. **前台预算 ≠ 进程寿命**：desktop 下到点不杀，`job.detach()` 后交给 `TaskRegistry.adopt`，
   工具立刻返回 `{taskId,status:'running'}`；CLI 无 runtime，仍是 30s 硬杀。watch 命令
   （`pnpm dev` / `tail -f`）预算压到 5s 先拿启动输出。
5. 后台任务 settle 后 750ms 聚合，经 `host.wake` 注入会话：空闲起一轮，在跑进 `ActionQueue`。

### 3.5 上下文压缩：两条路径

| 路径       | 触发                                               | 行为                                                                                            |
| ---------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| 后台摘要   | `compactionMode='summary'` 且有 apiKey，软阈值 85% | 后台用当前模型生成 ≤10k token 摘要；**下一次 run 开始前** `consumeSummary` 应用；失败回退抽取式 |
| run 内同步 | 90% 硬限，`passes<3` 且未 stall                    | 优先 `contextSummary.take()`；否则抽取式；降幅 <5% 标 stall 停手                                |
| 软裁剪     | 非 summary 模式                                    | `compactToTarget` 0.85→0.6，从最旧 tool body 开始裁                                             |

所有压缩都**原地 splice**，保持 `messages` 数组引用——feed 持有同一个数组，任何 stage 直接
赋新数组都会让 UI 与 runner 看到两份历史，而且不报错。

### 3.6 取消与断线

- `feed.cancel`（`api-run.ts:526-562`）：`controller.abort()`、reject 所有 pending HITL、
  checkpoint 记 `interrupted` 但**保留 hitl**（供 resume 重问）、立即释放 run 槽位。
- signal 穿透 LLM 流、HITL 等待、工具 handler；`raceWithAbort` 在 abort 后**仍等工具
  Promise settle** 才返回 fallback（`tool-executor.ts:370-401`）——所以 handler 若不监听
  `ctx.signal`，整个 run 会卡住。
- "被新 run 取代"用 `superseded()` + controller 身份判定，旧 run 的快照与 `onTurnEnd`
  全部作废（`api-run.ts:73-74,207-214`）。
- 传输失败被**内联**成 `text + close(failed) + state err`（`runner.ts:645-681`），不 rethrow；
  因此 `run_ended.outcome` 可能仍是 `done`——客户端必须读 `state`/`close` 才能知道失败。

---

## 4. 事件层与 UI 状态

- `AgentEvent` 有 **26 种**（`feed/events.ts:93-238`），事件名与 web 端同词汇，
  `WEB_EVENT_CARRIERS` + parity 测试锁两端契约。
- `feed.emit` 给每帧补 `sessionId`（默认"当前选中会话"）和 run 内的 `requestId`
  （`feed.ts:123-133`）——**任何异步回调都必须显式带 sessionId**，否则后台任务/定时器的
  token 会写进用户正在看的会话。
- `mapAgentEvent` 是纯函数，但**只映射 10 种**事件（`mapper.ts:7-62`）：
  block / state / metrics / context_stats / hitl / hitlDone / pluginMount / pluginStatus /
  pluginServers / pluginUnmount。其余 `run_started`、`run_ended`、`error`、`interrupted`、
  `report_updated`、`suggestions`、`task_*`、`parallel_*` 等**在 Ink 端被静默丢弃**，
  只有桌面走 SSE 自己消费。没有 `default`、没有 `assertNever`——加新事件忘了改 mapper
  不会编译报错，界面就是不动。
- `appReducer`（`ui-state/reducer.ts`）是 UI 状态唯一所有者：blocks 合并（thinking 连续合并、
  text 连续合并、tool run 行被同名 done 行原地替换）、滚动、palette、overlay、HITL、
  思考 pager、插件槽位、意图字段。副作用一律记 intent，由 App 执行。
- 滚动模型：`scroll=0` 是贴住最新，单位是"距末尾的视觉行数"；`WHEEL_STEP=6`；
  渲染器 `fitStream` 上报 `maxScroll`，`setScrollLimit` 由 reducer 夹紧——否则 offset
  会涨过顶部，回滚先"还债"。

### 4.1 多会话并发的隐含模型

`feed` 的 `states` 是按 sessionId 的 Map（`feed.ts:95-105`），每个 `SessionState` 自带
`controller`、`queue`、`history`、`checkpoint`、`pending`。事件统一打 `sessionId/requestId`，
旧 run 的落盘由 `superseded()` 拦截。

但 **Ink App 只有一个可见会话**：`app.tsx:168` 的订阅不按 sessionId 过滤。运行中用
`/resume` 或桌面复用同一订阅时，另一会话的 block 会混进当前 transcript。桌面走 SSE，
按帧级 sessionId 自行路由，没有这个问题。

---

## 5. 渲染与布局

这是 TUI 最值得先理解的部分，因为它决定了"为什么某块内容不会溢出 / 不会画到面板上"。

### 5.1 高度预算

```
rows = useTerminalSize().rows      // 优先 getWindowSize，仅 mount + resize 事件
topbarRows = planTopbar(columns, state).rows
reserved = topbarRows + 2(status+input) + (palette ? 9 : 0) + hitlRows + 2(外框)
tail = rows ? max(rows - reserved, 2) : MAX_SAFE_INTEGER
fitStream(blocks, tail, scroll, centerColumns, thinkCtx)
```

- `planTopbar`（`shell/topbar-layout.ts:101-122`）同时给 TopBar（画什么）和 App（预留几行），
  两者不会分歧。
- `frame-budget.ts:43-56` 包含 HITL 门（`prompt 行数 + 1`）；`tui.md:87` 的公式漏了这项。
- `fitStream`（`stream/Stream.tsx:712-748`）先对每块 `lineHeights` → 总高 → `maxScroll` →
  `clamp(scroll)` → 从 `top` 正向扫到 `start`，`clipTop` 跨切口的**逻辑行整行丢弃**
  （宁少不超）；`clipBottom` 从尾部累加。实测行数 = 绘制行数，因为测量与绘制共用
  `bodyText()` + `annotate()` + `bodyTextWidth()`。
- 运行中追加一个合成 `close{label:'working',live:true}` 块，交给 fitStream 一并预算。
- **降级**：rows 缺失（管道/测试）→ 有界预算退化为无界；未知块 kind → 0 行 + 渲染 null，
  不会打崩整帧。

### 5.2 宽度预算

`planPanes(columns, layout)`（`layout/plan-panes.ts:74-111`）把整行拆给 activity bar /
停靠面板 / 中列：

- 只有 left/right 面板占列；bottom 面板是另一行。
- 若 `columns - cost - n*24 < 24`，**整体 shed**：面板全撤，`centerColumns=columns`。
- 否则从最宽面板逐列扣减，直到中列保底 24。
- `centerColumns` 同时喂给 `fitStream`、`Stream`、`EmptyState`，是"正文不会画到面板上"的
  唯一口径。Stream 再减 `BODY_CHROME_COLS=8`（外框 2 + padding/rail）。

### 5.3 正文管线

```
delta → reducer 合并 → bodyText(整块归一化，只能整块一次)
      → annotate(markdown 结构 → 带 tone 的行；围栏分支最先，内部走 syntax)
      → leading 行距（1/1.5/2；终端行是原子，行距只能插整行空行）
      → rhythm 块间距（0/1/3 空行，按关系分配；空行归后块所有并计入块高）
      → Ink 折行（CJK 宽字符感知）→ fitStream 裁剪
```

`normalizeAssistantMarkdown` 是**整篇文档级**变换，**不能逐 delta 施加**——历史 bug：
10 行被吃成 4 行。`composition.ts:355-374` 明确把 markdown 从 `itemToBlock` 链里移除了；
正确入口是 `stream/body-text.ts` 的 `bodyText()`。

### 5.4 顶栏 / 状态栏降级

从右往左丢：`fitFromLeft` 保留前缀、遇到第一个放不下就丢弃其后全部。实测
（`test/chrome-degrade.test.tsx` 钉住）：135 列全量 → 90 列没有 `◉ mm` → 80 列没有 `◇` →
60 列没有 `⚡` → 40 列以下**整行消失**（`HEADER_MIN_COLUMNS=40`）。状态栏同理：先丢
layout、再 reasoning、再 thinking，最后只剩 `enter send`。

### 5.5 终端协议

- 滚轮走 SGR `1000+1006`（`mouse.ts:18-19`），`isMouseSequence` 吞掉所有鼠标报告；
  代价是拖选要按 Shift。
- 原生光标隐藏，输入行画合成的闪烁 `▊`，避免 Windows IME 候选框落在帧右下角。
- 输入框永远 1 行：超宽时围绕光标开窗（`head + tail`），不是横向滚动。
- PTY 测试的 VT 仿真器只实现 Ink 会发的子集，并且必须处理 mode 2026 同步刷新与 ECH，
  否则会把"擦除旧帧 + 写新帧"读成两帧拼接。

---

## 6. 持久化与会话

### 6.1 会话文件

`<configDir>/sessions/<id>.jsonl`，行序固定：

```
{meta}     id/title/createdAt/workspaceRoot/config?/run?/kind?/parentId?/parallel?
{m}        每条消息
{b}        每个块
{draft}    流式中的草稿（末行）
```

- **全量重写 + tmp+rename**，并串行在 `sessionSaveChain` 上（`feed.ts:116-121,493-507`）。
- **崩溃安全**：run 一开始先写用户回合；流式中 3s 一次检查点（有正文草稿时 1s）；
  每个工具完成强制一次；轮次结束再写。每轮 `saveSession` 重写整个文件，所以中断/退出
  不丢已完成的轮次。
- **落盘写合并后的块**：内核 `blocks` 是逐 delta 一条（实时渲染需要），快照先
  `coalesceBlocks`（`agent/snapshot.ts`）再写盘——否则 764 字回答会写成 56 条块行。
  合并规则刻意与 reducer 一致（含 ``` 相接的 seam）。
- **草稿不进 blocks**：正文 text 要等本轮 tool_call 集合确定才提交（文件改动提示/压缩提示
  要排在正文之前），所以流式中只有 `{draft}` 行。进程被杀 → 下次加载 `recoverDraft`
  把它提升为"已生成的部分回答" + `(宿主中断…)` 提示，并作为 assistant 消息进入模型历史，
  续跑从断点接着写。

### 6.2 启动修复与续跑

- host 启动顺序：`syncMetaSessionsFromJsonl` → `restorePlanSnapshots` → `repairStaleRuns`
  → `listen` → `resumeInterruptedPlans`（`http-host.ts:556-600`）。
- `repairStaleRuns`（`history.ts:259-303`）的触发是 **OR**：header 记着 running/awaiting_hitl、
  或还有悬空 `tool{status:'run'}` 块、或有非空 draft。
- 只对"崩溃留下的 running 且 plan 仍 active"的会话自动续跑；`awaiting_hitl` 留给客户端
  避免重复提问；人为 interrupted 不重启。
- CLI **从不自动恢复**——启动就是全新对话，`/resume` 才是主动行为（`app.tsx:258-262` 注释）。

### 6.3 meta.sqlite

`<configDir>/meta.sqlite`（WAL，chmod 600），六张表：projects / sessions / ssh_profile /
ssh_hosts / app_state / session_workspace。只存元数据，正文永不进库。

它是**可丢缓存**：`syncMetaSessionsFromJsonl` 以 JSONL 头为准重建，清掉无 JSONL 的行。
列表排序 `pinned DESC, updated_at DESC`，过滤 `parentId` 子会话。

### 6.4 后台任务 / 定时任务 / 并行会话

- **任务**：`<configDir>/tasks/task-<id>.json|.out|.err`；启动把残留 running 标 `lost`；
  750ms 聚合唤醒；保留 200 条 / 7 天。`cmd::task` 的 `start` 转调
  `shell::exec{background:true}`，让策略/代理/远端/HITL 只在一处生效。
- **定时**：内存 `Scheduler`（clock 可注入、无 I/O）+ 仅 desktop 落 `scheduled-jobs.json`
  （250ms 防抖）；重启后一次性过期任务 1.5s 补跑一次，重复任务跳到下一次 occurrence，
  不补一串。模块关闭只隐藏工具，不取消已排的 timer。
- **并行**：子会话是普通 JSONL（`kind='parallel'` + `parentId` + `parallel` 记录）；
  进程内两层锁——claim（15min 意图声明）与 write mutex（单次调用 30s）；主会话对子会话
  **抢占而非等待**；归并只产生一个 `parallel` 块 + 一条 ≤1.5KB 通知。

### 6.5 resume 的语义

- 列出：优先 meta-db，为空则从 JSONL 同步；`/resume` 最多 10 条。
- 加载：`loadSession` → `recoverDraft` → `repairedTranscript` → `stateFor` 收养；
  有活 run 时直接返回内存视图，**绝不先杀 run**。
- 续跑：checkpoint 带 `hitl` → 重新提问；`interrupted/running` → `CONTINUE_HINT` 重跑；
  否则 `nothing`。
- `regenerate`：先 cancel 并等 `done` settle，再 `trimToLastUserTurn`，
  然后 `run(..., {suppressUserTurn:true})`——顺序错了会叠在被裁历史上。

---

## 7. 插件生态与流水线

### 7.1 轨道一：UI 插件（`plugin/`）

- 契约：`export default (api) => cleanup?`。`api` 给 `ui`（Ink 的 Box/Text + React 的
  h/hooks）、`mount/status/unmount`、`servers/addServer`、`tools.register`（进程内工具）、
  `modules`（模块声明 + 流水线插入点）、`prompt.section`、`store`、`timers`、`events.on`、
  `llm.info`、`session.info`（`plugin/api.ts:137-188`）。
- **单文件插件不需要任何 import**：`api.ui` 已带 React/Ink，插件目录甚至没有 `node_modules`。
- loader（`plugin/loader.ts`）：扫 `<configDir>/plugins/*.plugin.mjs`，同名目录包优先看
  `plugin.json`；`disabledPlugins` 命中的文件**根本不 import**；factory 抛错 →
  `dropSurfaces` 精确回滚（unmount uiIds、清 timers、撤 stage、撤 server、撤 prompt section），
  只影响自己。
- `/plugins` 管理键：`d` 启停、`x` 删除（配置声明与插件文件行只拒绝）、`r` 重载
  （改完不用重启）、`a` 一行声明 MCP server、`h` 打开插件契约（与模型侧 `plugin::help`
  同一份文本 `plugin/help.ts`）。

### 7.2 轨道二：工具生态（`plugin-hub/`）

- 四种 transport 统一成 `PluginConnection`：MCP stdio / http / sse、进程内 `local`、
  技能书 `file`。
- 工具必须走 `tool::search`（只给 brief）→ `tool::load`（给完整 schema，按会话准入）→
  `call`；`hub.call` 会校验"已编目 + 已 load + 有活连接"。
- 惰性启动：`autoLoad: true` 的声明在启动时拉起；其余第一次 `load` 时启动。stdio 子进程
  只透传 `PATH/HOME/...` 白名单环境。
- 失败隔离：一个 server 起不来只写自己的 error 状态；**没有崩溃检测或自动重连**，
  只能显式 `reload`。

### 7.3 流水线（12 条，不是 11）

`itemToBlock` / `toolCall` / `inputEnrich` / `promptBuild` / `turnStart` / `toolApproval` /
`compactionPolicy` / `turnEnd` / `runEnd` / `continuation` / `wakeInject` / `eventOut`。

- 空链严格等于旧 terminal——"没插件"与"迁移前代码"走同一条路径。
- stage 用 id 锚点插入，未知锚点拒绝而不是静默追加（`core/chain.ts:68-97`）。
- `continuation` seam 是 pursuit 插件让模型"停不下来"的地方（Goal 优先，其次是 Plan 的
  一个 must-todo）。
- `pipelines.ts:2,260` 与 `composition.ts:75,519` 的 "eleven" 是陈旧注释。

### 7.4 模块开关

`ModuleRegistry` + `owns`（tools/pipelines/promptSections/ui）是声明式门禁。
**开关只能在"使用点"读取**：`core/connectors.ts` 每次调用都问 `live(registry,id)`，
`toolGate.offers` 在广告与执行时各问一次。组装期读 `modules.has()` 会踩坑——那时
registry 还是空的。`owns.pipelines` 本身不产生运行时效果，stage 必须自己 `isEnabled`。

模块系统本身的契约（`init` 不得有副作用、`adopt` 只能一次、required 不可关）见
[`tui-core-modules.md`](./tui-core-modules.md)。

### 7.5 技能书

- 内置 29 本，随包发布（`tui/skills/`），`tsc` 不复制资产，靠向上找 `package.json` 定位。
- 播种：目标目录不存在 → `.incoming/` 再整目录 rename + `.builtin.json` 标记；目录存在但
  无标记 → 视为用户自己的书，**文件与声明都不碰**；标记版本旧 → 原子覆盖。
  `BUILTIN_SKILLS_VERSION=7` 是**手写常量**，改书必须手动 bump。
- 用户编辑写 `.edited/SKILL.md`（不碰发布副本），升级不覆盖；提示索引只列前 25 本
  （预算 4000 字符），超出显示"另有 N 个"。

---

## 8. host 控制面

- **无 WebSocket**：控制走 HTTP POST，事件走单向 SSE `/events`。
- `EventHub`（`host/event-hub.ts`）：1-based seq、2048 帧 replay ring、`subscribe(after,cb)`
  在**同一同步 tick** 内先 replay 再注册（不漏事件）、text/thinking bare delta 按 50ms 合并
  （带 ms 的 thinking 必须先 flush，否则分段边界被抹）。
- 首屏快照（host ready → metrics → context_stats → plan/goal/report/suggestions → tasks →
  live runs → bootstrap done）**直接写当前 response，不进 ring**；只有真实发生的事件可
  replay。客户端必须"先订阅再连接"。
- 路由分组：run/session、tools、tasks、schedules、spec、workspace、plugins、workflow、
  plan、parallel、llm/reconfigure、state、remote、tree/netdisk。
- **鉴权只靠 loopback + Origin 白名单**：`/events` 没有 token；很多路由（/run /events
  /sessions /workspace /plugins …）不是 loopback-only，只做 origin 校验；`/state`、
  `/shutdown`、`/tree`、`/netdisk`、`/tasks`、`/schedules`、`/spec`、`/remote/workspaces`
  等显式 loopback。
- **bdy 时间线**：host 直接 spawn `native/bdy-core`，stdin/stdout 4 字节大端长度前缀
  JSON-RPC（16MiB 帧上限），每个 RPC 进程级串行；回溯走
  `prepared → conversation_committed → native_committed` saga，
  `<root>/.bdynd/tui-restore-saga.json` 与 web 的 `agent-restore-saga.json` 刻意分离；
  节点→会话绑定权威在 `<configDir>/tree-sessions.json`，blob 里的 sessionId 只是 provenance。
- **远端 Go agent**：HTTP 长轮询（register/poll/reply），每 agent 单 waiter，双层鉴权
  （host bearer + per-agent token）；`shell::exec`/`cmd::task` 是
  `COMPOSED_REMOTE_TOOLS`，必须由 handler 自己走远端以保留策略与审批。
- **工作区按会话绑定**：`globalThis.__wawSessionWorkspaces`（`session-workspace.ts:84-98`），
  host 通过 persister 写 meta.sqlite；`ToolContext.workspaceRoot` 每次调用现取——
  中途 `workspace::switch` 对下一次调用立即生效。

---

## 9. 配置

- 优先级**按字段**：合法 env > `config.json` > 默认。注意 `autoCompact`、
  `compactThreshold`、`shellPolicy`、`toolBlacklist` **只读文件**，没有 env 覆盖。
- provider catalogue（`llm.active + llm.providers[]`）存在时压过同文件的 flat 字段；
  保存只做一层对象合并，保留未知 key。
- `configDir` 默认 `~/.waw/tui`（`TUI_CONFIG_DIR`）；`layout.json` 与 `config.json`
  同目录；写失败是 best-effort。
- CLI 的 `/model` 只写 `config.json`、**不调用 `feed.applyLlm`**——同进程运行时模型不变，
  要重启才生效；host 的 `POST /llm` 才立即改运行时。
- CLI 的 `/config` 设置项走 `reconfigure` 但不带 persist，重启即丢；面板的 `s`
  只保存 provider 目录。
- desktop 侧 `host/session.ts:55-59` 会强制清空 `shellPolicy.whitelist`——同一份
  `config.json`，CLI 里白名单生效、host 里完全不生效；`toolBlacklist` 也只在 desktop
  模式的 `ToolExecutor` 中执行。

---

## 10. 测试三轨

| 轨           | 命令                          | 环境                                         | 覆盖                                                                                             |
| ------------ | ----------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 逻辑共址单测 | `pnpm --filter @waw/tui test` | **node**（不是 jsdom）                       | `src/**/*.test.ts` + `test/**`，reducer/keys/feed/agent/组件渲染                                 |
| 渲染 harness | 同上                          | `ink-testing-library` + 自研 `mountInWindow` | 固定 135/120/90/80 列的真实帧文本；**没有 `toMatchSnapshot`**                                    |
| PTY 集成     | `test:pty`（先 build）        | 真 `node-pty` 跑 `dist/cli.js`               | 自研 VT 仿真器断言**屏幕网格**；抓的是启动引导、raw-mode 按键、SIGWINCH 这类只有真终端才有的缺陷 |

- PTY 轨刻意不进 `pnpm test`（依赖原生编译），且仓库已无 CI，所以它可能长期靠人工保鲜。
- `test/screen.test.ts`（量具自身的单测）故意留在快轨——"量错了的尺子必须由人人都会跑的
  门槛校验"。
- 渲染 harness 必须同时 stub `getWindowSize` 与 `rows/columns` 两个尺寸来源；假 stdin
  必须是真正的 `Readable`，否则按键注入静默失效。
- 测试最薄的高风险区：`syntax-check-*`（tree-sitter wasm 路径）、`feed/parallel/` 的
  helper、`use-plugin-boot.ts`、`TextInput/palette`、`http-host.ts` 的启动/SSE 分帧/关闭。

---

## 11. 文档漂移（已于 2026-11-17 回写）

以下说法曾在 [`tui.md`](./tui.md) 中存在，现已按代码修正；保留为变更记录与回归检查清单：

| 文档说法                                                    | 代码事实                                                                                                                                    |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `Esc` 中断当前运行                                          | `keys.ts` 里没有任何 `cancel` 绑定；Esc 只关思考/overlay/menu/palette。CLI 里只有退出、HTTP `/interrupt` 能中断                             |
| `Ctrl+D` 退出（运行中先中断）                               | 无此绑定；退出只有 Ctrl+C / `/quit` / 菜单                                                                                                  |
| 内存回收：200 块窗口外释放输出                              | 不存在；`grep released` 只命中资源锁的"释放"语义                                                                                            |
| thinking 块不落盘                                           | 实际会落盘（`encodeLines` 一视同仁，实测 JSONL 中大量 `kind:"thinking"`），resume 后可见                                                    |
| 跨提交无对话记忆                                            | 实际 `state.history` 跨提交复用，resume 后模型看到完整历史                                                                                  |
| 无附件上传                                                  | 有 `attachmentIds` → `local/attachments.ts` + host `/attachments` 路由                                                                      |
| 摘要失败 20s 超时回落                                       | `consumeSummary` **显式没有超时**（注释：宁可等两分钟也不要发一个即将溢出的上下文）                                                         |
| 旧会话 `<waw:protocol>` 由 `stripLegacyTurnEndPrompts` 清掉 | TUI 内核没接这个函数（只在 agent-service / desktop backend 调用）                                                                           |
| 流水线 11 条                                                | 实际 12 条（多 `inputEnrich`）；`pipelines.ts`/`composition.ts` 的注释也还是 "eleven"                                                       |
| `reserved = topbar + 2 + 2 + palette`                       | 漏了 HITL 门（`prompt 行数 + 1`），而 `frame-budget` 正是为修"审批门被顶出屏幕"而建                                                         |
| 顶栏 90 列 5 chip / 30 列仅 clock                           | 实测 90 列 4 个；40 列以下整行消失（不是只留 clock）                                                                                        |
| 模块树含 `plugin/demo/`、"SDK 只在 mcp-client 一个文件"     | `plugin/demo/` 不存在；SDK `Client` 在 `agent/composition.ts` 创建，传输与工具枚举在 `plugin-hub/{mcp-client,transports,sdk-transports}.ts` |
| `classifyLlmFinish` 归一出"四种动作"（同句却列了六种）      | 实际七种，含 `incomplete`（工具参数没写完）；`sawToolCalls` 优先于 stop reason                                                              |
| 输入 v1 仅尾部追加 + Backspace 删尾                         | 支持光标处插入/删除、左右箭头移动光标；仅缺 Delete/Home/End/历史/多行/undo                                                                  |

文档完全没写、但实现中存在的部分：多会话并发 + `superseded` 保护、`meta.sqlite` 索引层、
`report`/`suggest` 子系统、附件链路、regenerate / `GET /run-state` / `POST /interrupt`、
hooks 引擎、file-edit ledger、syntax-check、`toolDescription()` 是工具文案的唯一拼装点，
以及 `WAW_TUI_HOST_BIND` / `WAW_TUI_ALLOWED_ORIGINS` 两个环境变量。

---

## 12. 反直觉点与隐性契约

改动前最值得先知道的几条（每条都带代码位置）：

1. **进程级共享 vs 会话并发**：`RunToolSurface`、`ToolExecutor`、以及它可变的 `editLedger`
   都是 composition 单例，而 feed 明确允许多会话并发 run——两个会话同时跑时，
   `tool::load` 的准入是进程级生效，编辑账本会串味或被 `finally` 提前清空
   （`composition.ts:449-455`、`tool-executor.ts:94,107`、`runner.ts:100,692`）。
2. **CLI 的 fs 工具捕获启动时的 root**：`registerFsReadFileTool(registry, config.workspaceRoot)`
   的闭包不读 `ctx.workspaceRoot`，所以 `workspace::switch` 后仍写旧目录；desktop 版才按
   session 现取（`composition.ts:751-752` vs `desktop/fs.ts:256`）。`shell::exec` 用的是
   `ctx.workspaceRoot`。
3. **配置的 shell 黑名单默认是空的**：`config/index.ts:464-467` 只读 `config.json` 的
   `shellPolicy.blacklist`（`/config` 面板没有这一项）；`DEFAULT_BLACKLIST`/`defaultBlacklistFor`
   在运行时零调用（只是给用户参考的规则表）。兜底靠**内置结构规则**
   `matchBuiltinDestructiveRule`（`shell-policy.ts`）：按段切分、只看词首，认
   `Remove-Item -r/-Recurse`、`ri`、`del /s`、`rd /s`、`rm -r/--recursive`、`Format-Volume`、
   `Clear-Disk`、`takeown` 等；包装（`cmd /c`、`pwsh -Command`、`bash -c/-lc`）剥掉后
   **再切一次段**。规则族按**宿主平台**取，不随选中的 shell 变，所以 Windows 上开箱状态里
   `rm -rf /`、`echo hi && rm -rf /`、`del /s /q *` 都会触发 HITL。用户配置的 glob 仍是
   **整行锚定**的，`echo hi && <自定义规则>` 不命中。
4. **`ask_human` 完全绕过 toolCall 流水线**：runner 按**原始名字**在 executor 之前拦截
   （`runner.ts:417`），所以工具黑名单、并行写锁、任何 stage 都不适用于它；模型把名字
   写成变体就会落到兜底 handler 得到 `ask_human must be intercepted by the runner`。
5. **abort 被记成 `timedOut`**：`run-shell.ts:418-420` 在 abort 分支置 `timedOut=true`，
   用户中断的 CLI 命令结果看起来像超时。
6. **工具行/块合并按名字，不按 callId**：`reducer.ts:90-100` 同名工具的 done 会替换
   "最后一个" run 行；`coalesceBlocks` 同样只看工具名。将来并发工具会配错。
7. **`messages` 数组身份不可替换**：压缩、inputEnrich、wakeInject、turnStart 全用
   `splice` 原地改；赋新数组不报错但会让 UI 与 runner 看到两份历史。
8. **stage 看到的是原始工具名**：executor 先 `resolveToolName` 再判门，但 `toolCall`
   链上的 stage 拿到的是 `call.name`；按名字判断的白名单（如 hooks 的 EDIT_TOOLS）
   对 `cmd-plan-x` 这类拼写不生效。新增按名字判断的 stage 必须自己先归一化。
9. **模块开关只在"使用点"读**：connector 每次调用问 `live(registry,id)`；
   `adoptModules` 只能一次。组装期固化开关会让 `/modules` 显示 off 而工具仍可调。
10. **host 的 SSE 与多数路由没有 token**：安全依赖 loopback + Origin 白名单
    （localhost 任意端口放行）；配置了 `WAW_TUI_REMOTE_HUB_TOKEN` 后，本机 agent 不带
    Bearer 也会 403。
11. **CLI `/model` 不立即生效**：只写 `config.json`，不调 `applyLlm`；UI 文案说
    "下一轮生效"实际要重启。
12. **subagent 不继承 per-run provider**：`subagentPort` 用 `opts.runtime?.llm ?? llm`
    （进程默认），会话切了模型后派子代理，子代理仍跑默认模型；且 `autoCompact:false`，
    100 轮内没有任何压缩。
13. **事件必须自带归属**：`feed.emit` 默认打到"当前选中会话"；定时器、后台任务、插件
    emit 都必须显式带 sessionId，否则会把 token 写进别人正在看的会话。
14. **路径围栏是词法级**：`resolvePathAgainstRoots` / `resolveRemotePath` 只做
    resolve+relative 检查，不解析 symlink；root 内指向外部的符号链接可逃逸。
15. **`tool::load` 的准入是进程级的**：`RunToolSurface` 是单例，`advertise` 对所有会话生效，
    与 `tool-search-load.ts:182-184` 注释里"conversation-scoped"的说法矛盾。
16. **注释不可全信**：`pipeline` 数量、`connectors.ts` 的 markdown 开关说明、
    `sub-manager.ts`、`RemoteToolRouting.intercepts`、`backgroundable` 字段都有迁移残留。

---

## 13. 改动入口速查

| 想改什么                | 动哪里                                                                                                                                               |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 新增 AgentEvent         | `feed/events.ts` 判别联合 → `WEB_EVENT_CARRIERS`（若对应 web 事实）→ `feed/mapper.ts` 的 case（**不加就静默丢弃**）→ reducer                         |
| 新增 UI action          | `ui-state/types.ts` + `reducer.ts` + `helpers.ts`；副作用写成 intent，在 `app.tsx` 加 effect                                                         |
| 新增按键                | `input/keys.ts` 的 `KeyEvent`/`chunkToKeyEvents`/`keyToActions`，明确插在哪一级优先级；不要组件内 `useInput`                                         |
| 新增内置工具（CLI）     | `agent/tools/` 写 definition+handler → `composition.ts:748-764` 注册                                                                                 |
| 新增内置工具（desktop） | `tools/desktop/register.ts` + 名字加进 `DESKTOP_TOOL_NAMES`；默认按需，要常驻加进 `on-demand-policy` 的 ALWAYS 列表并同步系统提示的 `ON_DEMAND_RULE` |
| 新增流水线              | `core/pipeline-names.ts` + `agent/pipelines.ts` + `plugin/help.ts`（有 parity 测试）+ composition 提供真实链                                         |
| 新增流水线 stage        | `plugin/module-bridge.ts` 的 `insertStage(pipeline,{id,at?,stage})`；空链恒等，未知锚点拒绝                                                          |
| 新增 StreamBlock kind   | `ui-state/model.ts` + `Stream.tsx` 的渲染 switch + `blockLineRows/rowSample`（行数必须与渲染一致）                                                   |
| 新增停靠面板            | `layout.panes` 加 PaneMeta，或插件 `mount({slot:'panel'})`；宽度由 `planPanes` 定                                                                    |
| 新增 host 路由          | `host/<域>-routes.ts` 导出 `(req,res,url,deps)`，在 `http-host.ts:320-495` 按前缀顺序插入；业务从 `deps.session.feed` 取                             |
| 新增 bdy RPC            | `native/bdy-core/main.go` switch → `bdy-service.ts` 类型化方法（明确 timeout / recycleOnTimeout）→ loopback-only 路由                                |
| 换会话存储后端          | `feed.ts:493` 的 `sessionSink` 是唯一落盘汇点                                                                                                        |
| 新增技能书              | 放 `tui/skills/<id>/SKILL.md` 并加进 `BUILTIN_SKILL_IDS`、**手动 bump `BUILTIN_SKILLS_VERSION`**                                                     |
| 新增写工具（并行冲突）  | `feed/parallel/coordinator.ts:750-761` 的 `isWriteName` 白名单                                                                                       |
| 新增 shell 家族         | `shellTarget()` 与 `DEFAULT_SHELLS`/`shellFlavorOf`，不要散落判断 `process.platform`                                                                 |

---

## 14. 值得跟踪的未决问题

这些是代码里没有给出答案、但会影响后续设计的问题：

1. `RunToolSurface` / `ToolExecutor.editLedger` 的进程级共享，是否隐含"desktop 单进程只跑
   一个会话"的前提？feed 明确允许并发会话。
2. `tool::load` 的准入应该按会话隔离还是全局？注释与实现互相矛盾。
3. CLI 的 fs 工具捕获启动 root 是有意（CLI 只有一个工作区）还是历史遗留？
4. 子代理为何不继承本 run 的 per-run provider？切换模型后父子行为不一致。
5. 传输失败被内联为 `close(failed)`/`state err` 而不 rethrow，导致
   `run_ended.outcome='done'`——事件契约的有意设计，还是待统一？
6. `ParallelStatus` 里的 `awaiting_hitl` 从未被赋值；子会话停在 HITL 时托盘状态不会体现。
7. `module-bridge` 的 `refusalLog/stageErrorLog` 没有生产消费者，与"被拒插入在 /plugins
   可见"的设计说明不一致。
8. bottom edge pane 与 topbar plugin widgets 的行数没有进入 frame-budget，多行时会撑破帧。
9. `tool-view` 的 `wrap="truncate"` 与行预算的折行计数哪个是期望？窄终端上预算会高估。
10. `dist/**/*.test.js`：`tsconfig` 会把 118 个共址测试编译进产物，若未来把 dist 作为发布物
    需要决定清理策略。
