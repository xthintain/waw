# TUI 独立 CLI Agent（`@waw/tui`）

终端里的**独立 AI agent**（claude CLI / grok-build 形态）：不依赖任何后端服务，进程内自带 agent 运行时（fork 自 agent-service 最小闭环）——直连 LLM API、本机 pwsh 工具执行、HITL 审批、会话 JSONL 落盘与恢复。设计风格仿 grok-build（工具调用块 + 分割线 + 折叠截断）；界面为**主屏 + 定高帧**（`app.tsx` 的 `<Box column height={rows}>`，`rows` 取可见窗口行数）：顶栏/底栏钉在帧的两端，中间视口承载全部历史并按当前列宽折行，滚轮与 PgUp/PgDn 内部滚动。

> 按子系统的代码实现（含 `file:line`、隐性契约与本文的漂移清单）见
> [`tui-implementation-map.md`](./tui-implementation-map.md)。

> 形态变更：此前 TUI 是连接 gateway/agent-service 的「平台瘦客户端」（登录 + WS 转发）。2026-09 起改为纯独立 CLI，登录/WS/ApiClient 全部移除，agent 内核 fork 进 `tui/src/agent/` 独立演进。

> **本次修正记录**：2026-09-10 的「推倒重建」（`35844083`，删除旧 tui 包）废弃了早期 alt-screen 形态。本文档的「界面与操作 / 滚动模型与尺寸跟随 / 按键 / 斜杠命令 / 环境变量 / 模块边界 / 已知边界」几节原描述该旧形态，已于 2026-09-16 按当前实现逐节重写（界面为**主屏定高帧**而非 alt-screen；滚轮走 SGR 上报而非 DECSET 1007；模块树按 `tui/src/` 实际目录重列）。保留下方几处 ⚠️ 摘记为**已删除的旧设计**，供检索历史用，不代表当前实现。

> **2026-11-17 第二批回写**：按代码修正了「回合结束语义 / 顶栏降级 / 行预算 / 按键 / 流水线数量 / 模块树 / 已知边界」中的漂移项——`Esc`/`Ctrl+D` 并无中断/退出绑定、thinking 实际落盘、对话记忆跨提交、附件已支持、摘要等待无超时、流水线为 12 条、`reserved` 需计入 HITL 门、顶栏 40 列以下整行消失、输入支持光标编辑。逐条变更记录见 [`tui-implementation-map.md`](./tui-implementation-map.md) §11。

## Agent 内核 → UI 事件契约（AgentEvent）

前端渲染层由**类型化事件流**驱动，而非硬编码路径。`tui/src/feed/events.ts` 定义判别联合 `AgentEvent`：`block` / `state` / `metrics` / `hitl` / `hitlDone` / `pluginMount` / `pluginStatus` / `pluginUnmount`。`Feed` 接口（`tui/src/feed/feed.ts`）只暴露 `subscribe` / `run(prompt)` / `respond(id, answer)` / `cancel`；`kernelFeed(config?)` 是 **真实内核工厂**——内部 `createComposition(config)` 装配 registry + 5 内置工具 + LLM + runner，`run` 经 `kernel.run(params)` 驱动 `AgentEvent` 流，`onTurnEnd` 把快照落盘会话 JSONL（默认 `config` 取 `loadConfig()`）；运行中另有进度检查点（run 开始、每 3s、每个工具完成），进程被杀也能恢复到最近快照。`subscribe` 仍先回推 `pluginMount`（挂载 `defect` 三槽位）+ `metrics` 基线，`run` 由真实 runner 发射 `state/block/hitl/…`。`localFeed()` 已删除（原 stub 内核不再存在）。

`App`（`tui/src/app.tsx`）只订阅一次 `feed.subscribe(e => mapAgentEvent(e, dispatch, host))`；纯映射器 `mapAgentEvent`（`tui/src/feed/mapper.ts`）把每个事件转为 reducer 动作或 `PluginHost` 调用，因此**插件生态由内核事件驱动**（`defect` 经 `pluginMount` 挂载为顶栏小部件 / 右 dock 面板 / overlay，无硬编码 `registerDefect` 路径）。HITL 亦经事件接线：`hitl` → reducer `setHitl` → 渲染 `HitlPrompt`；提交栏拦截 pending HITL，经 `feed.respond(id, answer)` 回传，`hitlDone` 清空。

## 回合结束语义（原生流终止信号）

run 何时结束只看 provider 自己的协议终止符，**不让模型输出任何自报标记**（2026-11 起撤销旧 `{"$waw":"turn_end"}` 契约，见 `docs/project-principles.md` 四之十一）：

- 三家 wire 都在流末尾产出一个 `finish` item（`@waw/llm-compat`）：Anthropic `message_stop` + `stop_reason`、OpenAI chat `[DONE]` + `finish_reason`、OpenAI Responses `response.completed/incomplete` + `status`。连接在终止符前断掉时 `end: 'eof'`。
- `classifyLlmFinish(finish, { sawToolCalls })` 把方言归一成七种动作：`end`（模型主动结束）、`tool_use`（执行工具）、`truncated`（`max_tokens`/`length`/`max_output_tokens`）、`paused`（Anthropic `pause_turn`）、`blocked`（拒答/内容过滤）、`broken`（`eof`）、`incomplete`（工具参数没写完）。`sawToolCalls` 优先于 stop reason：只要已收到完整工具调用，就按 `tool_use` 处理。
- runner 策略：`end`/`blocked` → 结束；`tool_use` → 执行工具；`truncated`/`paused`/`broken`/`incomplete` → 注入一条普通「从中断处继续」的 user 消息再跑一轮，连续上限 `MAX_STREAM_RESUMES = 3`（工具轮后归零）。`incomplete` 的回合**整轮 tool_calls 全部丢弃**，一个都不执行；重试消息会**点名**被截断的工具并禁止 schema 之外的字段。没有 `finish` item 的网关按 `end` 处理，避免重试风暴。
- **两个例外，都是为了不让上游缺陷变成死循环**：①白名单里的**无副作用工具**（`agent/tools/repair-policy.ts`，目前只有 `cmd::plan::*`）在参数**停在字符串中间**时由 wire 层补齐 `"`/`}` 后执行——只接受这一种可判定的形状，`{`/`:`/`,` 之后截断一律拒绝；`shell`/`fs`/`http` 永不补齐（半条 `rm -rf` 不能变成完整命令）。②重试预算耗尽时 runner 直接产出错误块并停跑，写明工具名与「上游返回不完整工具调用」，不再让计划看门狗以「模型没调工具」收场。
- 运行日志 `turn.reason` 相应记为 `end_turn` / `truncated` / `paused` / `stream_broken` / `blocked` / `no_tool_calls`（最后者是网关未发终止项时的兜底）。**`end_turn` 一律表示模型自己结束了这一轮**：它不区分「任务完成」和「做到一半停手」，后者只能靠计划/目标是否活跃（pursuit）继续推进。
- **TUI 不清理旧协议消息**：`stripLegacyTurnEndPrompts` 只被 agent-service 与 desktop backend 调用，TUI fork 的内核没有接它。旧会话里残留的 `<waw:protocol>` 催促消息会原样进入模型上下文。

## 快速开始

```bash
pnpm --filter @waw/tui build
pnpm --filter @waw/tui start        # 交互式启动（需真实终端，不支持重定向）

# 已装机入口（本机）
waw
```

无任何后端依赖；在哪个目录启动，工作区根就是哪里（AGENTS.md 自动向上收集）。

**LLM 配置**（二选一，env 优先；都不配 → 进程照常启动，但每次 run 以一条可操作的错误结束——提示去「设置 → 模型」或 `/model` 填 Key，不会伪造回复）：

```jsonc
// ~/.waw/tui/config.json（用户级，含 API Key，不入仓库）
{
  "llm": {
    "apiKey": "sk-…",
    "baseUrl": "https://api.deepseek.com/v1", // 可选
    "model": "deepseek-chat", // 缺省 gpt-4o-mini
    "wireFormat": "openai_chat", // openai_chat | anthropic_messages | openai_responses
    "temperature": 0.7, // 可选
    "reasoningEffort": "medium", // off|none|minimal|low|medium|high|xhigh|max，可选
    // 推理方言：auto 按 wire + host 推断；显式值优先（同族 wire 内生效）
    "reasoningDialect": "auto", // auto|openai_chat|openai_chat_deepseek|openai_chat_sglang|openai_responses|anthropic_claude|anthropic_deepseek|gemini_native|noop
    "contextTokens": 128000, // 可选：顶栏 ctx 计量分母（缺省只显示用量）
  },
}
```

或环境变量 `WAW_LLM_API_KEY` / `WAW_LLM_BASE_URL` / `WAW_LLM_MODEL` / `WAW_LLM_WIRE_FORMAT` / `WAW_LLM_TEMPERATURE` / `WAW_LLM_REASONING_EFFORT` / `WAW_LLM_REASONING_DIALECT` / `WAW_LLM_CONTEXT_TOKENS`（逐项覆盖 config.json）。

`reasoningEffort` 是档位（`off|none|minimal|low|medium|high|xhigh|max`），方言决定它落到 wire 的哪组字段：`openai_chat` 写 `reasoning_effort`；`openai_chat_deepseek` 写 `thinking` + `reasoning_effort: low|high|max`；`openai_chat_sglang` 只写 `chat_template_kwargs`（不发 `reasoning_effort`）。`auto` 的推断不再把**回环网关**（`127.0.0.1` / `localhost`，典型是 magpie 之类的聚合网关）当成 sglang——它按 `openai_chat` 下发，聚合网关自己决定怎么路由；局域网直连（私有 IP 或 `sglang|vllm` endpoint）仍走自托管方言。工作流 Agent 节点与子 agent 这类嵌套轮次不持有自己的 run，推理强度取**所属会话**的档位（会话未设置才回落到进程默认），方言沿用 `/llm` 推送下来的模型方言。

## 界面与操作

界面文案**全部英文**（v3 决策）。渲染是**主屏上的一块定高帧**：`app.tsx` 渲染 `<Box flexDirection="column" height={rows}>`，`rows` 来自 `lib/terminal-size.ts` 的 `useTerminalSize()`——**优先 `getWindowSize()`**（可见窗口），仅在缺失时回退 `.rows`/`.columns`。之所以不能直接用 `process.stdout.rows`：Windows console 会返回 scrollback 缓冲高度（极大），行预算随之无界，流会溢出盖住钉在底部的输入行。

以下为 **120×30 窗口下的真实渲染**（由 `tui/test/render-real.tsx` 的 `mountInWindow()` 实测，非手绘）：

```
 ◔ 08:10:03 │ ◕ 00:00:00 │ ◆ desktop-vscode ● │ ◇ gpt-4o-mini │ ◎ off │ ≡ 24k/128k ▓░░░░░░░░░ │ ↓ @85%               ○ idle
╭──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────╮
│                                                                                                                      │
│                                                                                                                      │
│                          ╭────────────────────────────────────────────────────────────────╮                          │
│                          │                                                                │                          │
│                          │                                                                │                          │
│                          │   a terminal AI agent that plans, runs sh tools, and           │                          │
│                          │   streams.                                                     │                          │
│                          │                                                                │                          │
│                          │   ──────────────────────────────────────────────────────────   │                          │
│                          │                                                                │                          │
│                          │   Commands                                                     │                          │
│                          │                                                                │                          │
│                          │   /new /resume    start or restore a session                   │                          │
│                          │   /tools /plugins tool inventory · plugin registry             │                          │
│                          │   /quit           quit waw · or ctrl+c                         │                          │
│                          │   ctrl+shift+l    layout mode                                  │                          │
│                          │   Changelog                                                    │                          │
│                          │                                                                │                          │
│                          │   v0.1.99  09-10  stream viewport · frame budget · IME         │                          │
│                          │   v0.1.97  09-08  standalone CLI hub                           │                          │
│                          │                                                                │                          │
│                          │                                                                │                          │
│                          ╰────────────────────────────────────────────────────────────────╯                          │
│                                                                                                                      │
│                                                                                                                      │
╰──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────╯
 enter send  /new /resume /clear /compact /reasoning /tools /plugins /mod…  idle  ctrl+r reasoning  ctrl+shift+l layout
 ❯ ▊
```

空会话时视口中央是 `EmptyState` 的居中卡片（`waw` 词标 + 版本 + 使命句 + hairline + Commands 速查 + Changelog）；有内容时该位置换成 `Stream` 的块列表。

- **顶栏（1–2 行，宽度自适应）**：单行表格状状态行 `a │ b │ c …`，分左组（固定 `clock` `runtime` `branch`）与右组（`state.chipOrder` 驱动的可变 chips：`model` `reasoning` `ctx` `compact` `mm` 等），agent 状态药丸（`○ idle` / `███ running` / `✓ done` / `✗ error`）钉最右。**降级策略是「从右往左丢」**：终端变窄先丢最后一个 chip，依次类推直到整行消失——没有最小宽度报错态，UI 变薄而非拒绝绘制。实测（`planTopbar` + `initialState`）：135 列 8 个 chip → 120 列 6 个 → 90 列 4 个 → 80 列 3 个 → 50 列 2 个 → 40 列以下**整行消失**（`HEADER_MIN_COLUMNS = 40`，连状态药丸也不画）。菜单标签不在其中（`ctrl+m` 聚焦菜单栏或子菜单展开时才渲染，其余时候由斜杠命令覆盖）。宽度计划由 `shell/topbar-layout.ts` 的 `planTopbar()` 唯一产出（返回 `{ cells: TopbarCell[]; state: string | null; rows }`，`TopbarCell.text` 即渲染文本、`strWidth(text)` 即预算真值），**TopBar（画什么）与 App（预留几行）读同一份**，因此两者永不至于对帧高产生分歧。`chipOrder` 由 `store/layout-store.ts` 持久化，可被 `hydrateLayout` 恢复。
- **视口（中间边框区）**：`stream/Stream.tsx` 渲染，行预算 `tail = rows - reserved`，其中 `reserved = pinnedRows + 2`、`pinnedRows = planTopbar(...).rows + 2（状态栏 + 输入行）+ (palette ? 9 : 0) + hitlRows`，`hitlRows = max(1, prompt 行数) + 1`（提示行 + 键位行），最后的 `+2` 是正文外框——`layout/frame-budget.ts` 是这套算术的唯一来源，HITL 门必须计入，否则审批弹层会把输入行挤出帧。**列宽不是终端宽度**：视口与停靠面板共用一行，`layout/plan-panes.ts` 的 `planPanes()` 把这一行分给两边（`centerColumns` 给视口/行预算/欢迎卡，`paneColumns` 给各面板），是两者宽度的唯一来源——把终端宽度交给视口内容，正是正文右对齐行与欢迎卡画到面板上的原因。折行是 CJK 宽字符感知的（`lib/ea-width.ts` 的 `strWidth`）；`fitStream()` 按**渲染后行数**（折行后的视觉行，非逻辑块数）裁剪，最新内容锚在底部，`scroll` 向上浏览。块样式：用户消息（涂底色，与输入行视觉隔离）、正文 agent、`✶` 思考、`●` 工具块（`│` 递进输出）、`·`/`✗` 系统行（HITL 不是转写块，而是钉固区的提问门，见 `feed/HitlPrompt.tsx`）；`stream/annotate.ts` 把 markdown 结构（标题/引用/列表）转成带颜色的前缀+片段，`stream/leading.ts` 决定正文行距（终端行是垂直空间的原子单位，行距只能是插入整行空行）。`stream/rhythm.ts` 决定**块与块之间的空行**，按关系而不是统一值分配：连续工具调用、连续系统行、挂在工具下的备注是 0（同一批工作），同一轮内的视角切换（思考 → 工具 → 正文 → 收尾轨道）是 1，用户消息前是 3（换轮）。空行归**后一个块**所有并计入它的高度，所以窗口顶端裁剪时先掉空气再掉内容，渲染器与行预算读同一个数；旧的 `USER_GAP` 按渲染器下标算，窗口一旦切片就会错位。运行结束后所有思考段收成 `thought · N chars · ctrl+e` 一行，只有运行中的最后一段保留窗口（`think-model.ts` 的 `thinkModeFor`），否则一段十行灰字会一直压在两句答案上——从 JSONL 重载的会话里更是永远不消失。
- **钉固区（底段）**：运行中的工具行 + HITL 弹层 + 输入行 + 状态栏。运行中（turn 未闭合）追加一个合成 `working` 底边块，交给 `fitStream` 一并预算，因此底部边缘始终反映实况。输入行渲染一个**合成的闪烁光标** `▊`（`input/TextInput.tsx`），窄宽度下缓冲区围绕光标开窗以保整行只有一行高。
- **状态栏（底）**：`enter send` + 斜杠命令名册（`/new /resume /clear /compact /reasoning /tools /plugins /modules /config /model /help /quit`）+ agent 状态 + 右侧键位提示（`ctrl+r reasoning` `ctrl+shift+l layout`）。与顶栏同样右→左降级。

> ⚠️ **以下为 2026-09-10 推倒重建前的旧设计，当前实现中不存在**，摘记供检索历史用：
>
> - 交换（exchange）的**置顶 / 完成折叠为两行存根 / `Ctrl+E` 展开交换 / 上滚分块懒加载 12 页**——当前**无交换折叠逻辑**；`Ctrl+E` 现在的语义是「折叠↔展开思考窗口」（`keys.ts:122`，`thinkToggle`）。
> - **右侧标尺（minimap）3 列**——不存在（`mm` 只是一个可选的 chip，显示开关值）。
> - **`W · A · W` 虚影词标**在顶栏——不存在；词标是 `EmptyState` 里的小写 `waw` + 版本号。
> - 固定的**宽度断点 78/64/56**——当前是 `planTopbar` 的「逐 chip 从右丢」算法。

### 滚动模型与尺寸跟随

- **点选**：`fitStream()` 除了切片还返回 `rowOwners`——**每一条画出来的行属于哪一个块**（与行预算同一份高度测量）。`input/click-target.ts` 把 SGR 鼠标报告（`[<0;x;yM`，1-based）换算成正文带内的行，再查 `rowOwners` 得到全局块索引，发给 `blockClick`。正文带矩形由 `bandGeometry()` 给出：顶栏行 + 外框 1 行、左边框 + 活动栏 + 左侧面板 + 间距。**只有左键按下（`M`）算点击**——释放会变成连按两次，拖拽会把路过的块全展开，带修饰键的是终端自己的选区。覆盖层/菜单/布局模式下不响应（那时正文不在屏幕上）。**提示语按「按键真的会作用到谁」决定**：`ctrl+o` / `ctrl+e` 只作用页面上最后一块，所以只有那一块写 `ctrl+o expand · or click`，其余块写 `click to expand`——之前每块都印快捷键，一页四处只有一处会动。同一个定位也修正了按键本身：`visibleLast`（App 从 `fitStream` 上报）让 `Ctrl+O` 命中**屏幕上**最后一张卡，而不是转录里最后一张（后者常常在视野之外）。
- **滚动**：`state.scroll`（**0 = 自动跟随最新**，单位为「距末尾的视觉行数」）；`WHEEL_STEP = 6`（按视觉行计，不是 3——正文 1.5 行距下每隔一行是空白，3 视觉行几乎只动一行字）。上滚回看、发消息自动回底。两条不变量：**窗口绝不超出正文带**（超了会顶飞钉固底栏、终端残留未覆写的行）；**offset 由 reducer 按渲染器上报的真实上限夹紧**（`setScrollLimit`），否则它会一路涨过顶部，回滚时要先「还债」才动。整行不可切分，所以上下边缘各可能留 ≤(行高-1) 行的余量。
- **滚轮走 SGR 鼠标上报（DECSET 1000 + 1006）**，不是 alternate scroll：`lib/mouse.ts` 的 `enableMouse()` 在 `cli.tsx` 启动时开启、`disableMouse()` 在 `process.on('exit')` 恢复。Ink 自身无鼠标支持，唯一路径是终端协议——序列以 `[<64;…M`（上）/`[<65;…M`（下）到达 `useInput`，`wheelFromInput()` 解出方向，`isMouseSequence()` 把**所有**鼠标报告吞掉（漏到输入缓冲会显示成字面量 `[<0;10;5M`）。**代价写明**：上报开启期间终端不再自己做拖选，Windows Terminal 等需按住 Shift 选择。**未用 1002/1003**（会灌入 drag/motion 噪声）；**未用 1007**。
- **resize → 重排**：`useTerminalSize()` 只被动取尺寸——挂载时读一次，之后仅由终端 `resize` 事件推送更新，**不轮询、不逐帧探测**（尺寸系统调用是 O(resize) 而非 O(frame)）。`App` 读这一份快照，再把**派生宽度**（`planPanes` 的中间列）当 prop 传下去——帧内所有消费者（流行预算、欢迎卡）用同一个数，不会混用两个尺寸，也不会有第二个组件自己去量终端。
- **降级**：`rows` 缺失时（测试 harness / 管道，两者都不是正数）`tail` 取 `Number.MAX_SAFE_INTEGER`，即**有界预算退化为无界**，调用方不会被截断。
- **输入与光标**：原生终端光标在启动时被隐藏（`cli.tsx` 写 `\x1b[?25l`），App 在输入行渲染一个**合成的闪烁光标**——否则原生光标停在帧的右下角，Windows 中文输入法会把候选框弹在那里。
- **重绘纪律**：尺寸只在 `resize` 事件更新（见上），不逐帧探测。

> ⚠️ 旧文档在此处写的 `scrollOffset` / `useWindowSize()`（SIGWINCH）/ `viewport-lines.ts` 指纹缓存 / 每 80ms 只重绘所在行 / `layout.frameLayout` 均为旧实现，当前不存在。

| 按键                  | 作用                                                                               |
| --------------------- | ---------------------------------------------------------------------------------- |
| `Enter`               | 发送消息                                                                           |
| `Esc`                 | 关闭当前浮层/思考窗口/菜单/调色板（**CLI 中不中断运行**）                          |
| `Ctrl+C`              | **任何模式下都是退出**（优先级最高，含 overlay/菜单/布局模式/调色板）              |
| `Ctrl+E`              | 折叠 ↔ 展开**页面上最后一段思考**（`thinkToggle`；不是交换折叠）                   |
| `Ctrl+O`              | 折叠 ↔ 展开**页面上最后一条工具输出**（`toolToggle`；默认 6 行 + `⋯ N more`）      |
| 鼠标左键点块          | 展开/收起**点中的那一块**（工具卡即 `toolToggle`；思考段打开 pager）               |
| `Ctrl+R`              | 循环推理强度 off → low → medium → high → off（其余档位经 `/reasoning` 或菜单设置） |
| `Ctrl+L`              | 切换布局模式（`Ctrl+Shift+L` 同效；Ink 无法可靠区分该修饰键，故不 gate）           |
| `Ctrl+M`              | 聚焦/关闭菜单栏                                                                    |
| 滚轮                  | **内部滚动**回看历史（任何模式下都生效；`WHEEL_STEP=6` 视觉行，0 = 跟随）          |
| `↑` `↓` `PgUp` `PgDn` | 页面/光标导航（思考 pager 聚焦时归 pager）                                         |
| 鼠标拖选              | 需按住 **Shift**（SGR 上报期间终端不自行选择；见上「滚轮」）                       |
| 审批弹层 `y` / `n`    | shell 黑名单命令批准 / 拒绝（输入后 Enter 提交）                                   |

> 退出语义：**退出即中断**——运行中的 run 先 abort，不留后台任务；已落盘进度不丢。退出统一恢复终端（光标 + 关闭鼠标上报）。
>
> **CLI 没有「中断但保留会话」的按键**：`Esc` 不绑 cancel，`Ctrl+D` 也没有绑定。要停只能退出（`Ctrl+C` / `/quit`，退出即中断）；桌面端走 HTTP 的 `/interrupt`（或 `/cancel`）控制面。

### 配色与字形（终端自适应）

TUI **不画自己的底色**，它画在终端底色上。因此配色不是「一套好看的颜色」，而是「两套能在各自底色上读清的颜色」——同一份近黑底调色板落在浅色 kitty 上，正文对比度只有 1.16:1（WCAG AA 要求 4.5:1）。

- **两套变体**：`theme.ts` 导出 `THEME_VARIANTS.dark`（原设计板数值）与 `THEME_VARIANTS.light`（浅色底专用）。组件里**没有硬编码 hex**，一律写 `theme.<token>`；`theme` 是活绑定，`setThemeMode()` 替换它，下一次重绘即生效（无需重启）。
- **启动判定**（`cli.tsx` → `lib/terminal-theme.ts`）：显式配置优先——`WAW_TUI_THEME=dark|light` 或 `~/.waw/tui/config.json` 的 `theme`；否则向终端发 **OSC 11** 查询背景色，按 WCAG 相对亮度 > 0.18 判浅/深。查询有 120ms 上限、**先开 raw mode 再发**（否则终端会把回复回显成 `^[]11;rgb:…^G` 糊在首帧上），回复从 stdin 摘除并把同批用户按键 `unshift` 回去；**终端不答就回落深色**，绝不挂起。
- **`/config` 的 palette 行**在 `auto → dark → light` 间循环（`config/panel-keys.ts`），改运行中变体；`auto` 不会重新查询，只表示「下次启动再判断」。
- **底色的另一半：字形**。全部界面符号收进 `theme.ts` 的 `glyph`（按角色命名，不按形状）与 `stream/tool-icon.ts` 的工具图标表。三条硬门槛（`test/glyphs.test.ts` 用真实字体 cmap 断言，不是 `fc-match` 猜）：
  1. **等宽一列**——否则行预算与实画宽度不一致，右侧会错位；
  2. **字体里真有这个字形**——缺字会被 fallback 字体（衬线/emoji/CJK）接管，字重和高度都不对。曾经画着 `⑂ ▤ ▮ ⎿ ⚑ ✻ ◷` 等 16 个字体里没有的符号；
  3. **没有 emoji presentation**——`⚡` 在 cmap 里有、宽度也算一列，但终端按 emoji 画成两格彩色，整行基线被它带偏（现为 `◎`）。这条用 Unicode `Extended_Pictographic` 属性判定，不是维护黑名单。
- **对比度是测试项，不是审美判断**：两套变体的 13 个承载文字的 token 都必须 ≥ 4.5:1（`dim` 因此从 `#5B6B80`（3.55:1）调到 `#74849C`）；`accent` 与正文的区分度用**彩度差**衡量而非对比度——青绿在近黑上 11.7:1、正文 14.6:1，比值只有 1.25，但一个是饱和色、一个是中性色，视觉上毫不含糊。
- **两处已知陷阱**：模块级表**不能在 import 时读 `theme.x`**（会在切到浅色后继续发深色 hex，`test/theme-swap.test.ts` 钉住三个曾经这样写的表面）；颜色终端里 Ink 对非 TTY stdout 会降级成无色，所以配色测试断言的是**解析函数**，不是渲染帧。
- 真实 PTY 帧对照见 `docs/theme-preview.html`（浅/深两块，各自只出现本变体的颜色）。

## 斜杠命令

注册表在 `tui/src/slash/commands.ts`（纯数据 + `filterCommands` 名字/描述过滤，模块整体无 React 无状态，可单测）。**匹配只看行的 NAME 部分**，所以 `/reasoning high` 在参数输入期间仍匹配到 `reasoning` 并把参数交给 handler。

| 命令                | 作用                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------- |
| `/new`              | 新建会话并切换（`Ctrl+N`）                                                            |
| `/resume`           | 列出可恢复会话并恢复                                                                  |
| `/clear`            | 清屏（重置滚动缓冲）                                                                  |
| `/compact`          | 立即压缩当前会话上下文                                                                |
| `/reasoning [级别]` | 设置推理强度 `off\|none\|minimal\|low\|medium\|high\|xhigh\|max`（`Ctrl+R` 循环四档） |
| `/tools`            | 打开工具清单（全屏 overlay，`esc` 关闭；不改布局）                                    |
| `/plugins`          | 打开插件注册表                                                                        |
| `/modules`          | 查看程序由哪些模块组成                                                                |
| `/config`           | 打开配置面板                                                                          |
| `/model`            | 选择当前供应商的模型                                                                  |
| `/help`             | 显示帮助                                                                              |
| `/quit`             | 退出 waw（`Ctrl+C`）                                                                  |

运行中发送的普通消息**不丢弃**：进入运行队列（`tui/src/agent/action-queue.ts`），当前 run 下一轮 LLM 调用前 dequeue 合并重发并注入 P1/P2/P3 优先级指引（真正的插队，非排队等下一 run）。

**斜杠命令打开的都是瞬态界面，绝不改布局**：`/tools` `/plugins` `/config` `/model` `/modules` 一律是全屏 overlay（`esc` 关），不写入 `layout.json`。曾经的例外是 `/tools`——它把工具清单**停靠**成右侧面板，而面板属于持久化布局，于是「看一眼工具」会把主页永久改成一张工具表（下次启动仍如此）。停靠面板只由**插件的 panel 槽位**与 `layout.json` 决定（`panes/panes.tsx`；宽度由 `planPanes()` 分配）。

## 会话历史（本地 JSONL）

- 落盘位置 `<configDir>/sessions/<id>.jsonl`（`configDir` 默认 `~/.waw/tui`）：首行 meta（标题/时间/工作区根/会话配置），其后 `{m}` 消息行与 `{b}` 块行；流式中可能多一条末行 `{draft}`（见下）。
- **崩溃安全**：不只在回合结束写文件——run 一开始先写用户回合（新会话因此立即产生可恢复文件），流式过程中每 3s 与每个工具完成各写一次进度快照；会话写入串行化，避免旧快照晚于新快照落盘把内容截回去。
- **本轮正文的草稿**：正文块要等本轮的 tool_call 集合确定才提交（文件修改提示/压缩提示要排在正文之前），所以流式中的正文**不在 `blocks` 里**。它作为 `{draft}` 行单独落盘（有正文时检查点缩到 1s），回合提交时清除；进程被杀则留下这条草稿，下次打开（启动 `repairStaleRuns` 或 `feed.session()` 加载）时提升为「已生成的部分回答」正文块 + 一条 `(宿主中断…)` 提示，并作为 assistant 消息进入模型历史（与 web 端 `partialAssistantText` 一致），续跑从断点接着写。草稿刻意不进 `blocks`：运行中重载会话的客户端否则会先画出草稿、回合提交后再看到同一段文字一遍。
- **每次 LLM 轮次结束全量重写整个文件**（`saveSession`，`encodeLines` 重新编码所有行），中断/退出不丢已完成的轮次。
- **落盘的是合并后的块，不是原始 delta**：内核的 `blocks` 是**逐 delta 一条**（实时渲染需要，reducer 边画边合并），但快照经 `agent/snapshot.ts` 的 `coalesceBlocks()` 合并后再写盘——否则一次回答会写成几十条块行（实测：764 字曾写成 56 条）。
- **启动是全新对话**——**刻意不自动恢复**。打开旧转写是主动行为（`/resume`），绝不能是启动副作用：否则 CLI 一开就顶着上一条对话，旧内容会被误当成当前会话。`feed.sessions()` / `feed.session()` 只为 `/resume` 这条路径存在。（注：推倒重建前的旧实现曾 `bootstrap()` 自动恢复最近会话，2026-09-16 按产品决定改为不恢复。）
- **`/resume` 打开全屏选择器**（覆盖层 `__sessions__`，`app/SessionPicker.tsx`）：`↑↓` 移动、`Enter` 打开、`Esc` 取消、`a` 显示全部目录。行 = 8 位短 id + 标题 + 相对时间（非当前目录时补目录名）。旧行为是把 10 行 UUID 打印进正文、再让用户把 id 打回来——那不是选择，因为列表上没有任何东西能被按键选中。**`/resume <id>` 仍可直接打开**（显式 id 是越过目录隔离的出口），id 不存在时报 `no session "<id>"` 而非静默失败。
- **按目录隔离**（`local/session-scope.ts`）：每行按会话头部的 `workspaceRoot` 与启动目录比较，规范化（展开 `~` → `resolve` → 尽力 `realpath` → 去尾分隔符 → win32 折叠大小写）后相等才算同一目录。默认只显示 `current` 与 `unknown`；`other` 分组藏在 `a` 后面而不是删除。空 root（旧文件 / HTTP 新建行）归入「unknown directory」，绝不默认算作当前目录。**恢复会话会重新绑定它记录的目录**（`feed.session()` 里 `setSessionWorkspace`，且仅当该路径在本机存在）——否则「看着 A 的对话、改 B 的文件」。
- 这两个字段分工明确：`resumeRequested` 是「去读列表」的意图（App 一执行即清），`sessionPicker` 是那个留在屏幕上的界面（选完或 Esc 才消失）。行的排序由纯函数 `orderSessions()`、可见性由 `visibleSessions()` 决定，**reducer 与渲染器调同一对函数**，所以高亮行与 Enter 打开的行永远一致。
- **运行中拒绝 resume**：`feed/mapper.ts` 的事件不带 sessionId，边跑边换会话会让旧 run 的 token 灌进新恢复的转写。守卫在 App 的 effect 里查 `feed.liveRuns()`（真实的 controller），而不是查 `agentState`——后者是视图值，`/help`、`/tools` 在 turn 进行中会把它改写成 `done`；`sessionPick` 与 `restore` 里各有一道兜底。
- **打开会话的竞态**：`feed.session()` 要读文件，所以「读取中又 /new 或又 /resume」是可能的。两边各有一个序号：Feed 的 `adoptSeq` 让迟到的读取放弃接管（不改 `activeId`），App 的 `resumeSeq` 让迟到的结果不 dispatch；否则最后读完的那个文件会覆盖用户最新一次的意图。
- **HITL 的归属**：`respond(id, answer, sessionId?)` 按「谁持有这个问题」路由——先找 `pending` 里有该 id 的会话，再找 checkpoint 里记着该问题的会话，最后才回落到 active。省略 sessionId 不会再把答案送到前台会话。
- **取消不吞问题**：取消一个停在提问上的回合会保留 `hitl`（checkpoint 状态记为 `interrupted`）。`resume` 遇到带 `hitl` 的 checkpoint 会重新提问而不是继续跑，稍后 `respond` 仍接受这个答案；旧行为是两者都丢掉，history 尾部留下悬空 `tool_calls`。
- **`newSession({ stopActive:false })`**：HTTP 的 `POST /new-session` 用它，新建对话不会停掉别的会话正在跑的回合；终端 `/new` 仍默认停止当前会话（`stopActive` 默认 true）。
- reducer 只记录 `resumeRequested`（读文件是 I/O，由 App 执行——与 `quitRequested` 同一分工）；会话文件的读写经 `Feed.sessions()` / `Feed.session()` 这条缝。唯一的例外是目录归属判定：`canonicalRoot()` 会对路径做 `realpath`（只读元数据，不读会话内容），因为「两个拼写是不是同一个目录」必须在分类那一刻回答。
- `restore` 会清掉旧会话的视图态（scroll / palette / 待答 HITL / turn 时钟），保留 layout 与 metrics（它们描述工作区与模型，没变）。
- 标题 = 首条用户消息前 40 字符（取**首个非空行**，空标题回落 `(untitled)`——标题占一行列表项，内嵌换行会把行折断）。

## 插件（UI 插件 + 工具服务器）

TUI 有两种插件，都归 `/plugins` 注册表管，但**面向不同的东西**：

|          | UI 插件                                                                                     | 工具服务器（MCP）                                                        |
| -------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 是什么   | 一个 `.plugin.mjs` 模块，或一个带 `plugin.json` 的插件包，占一个界面槽位                    | 一个子进程，提供工具                                                     |
| 住哪     | `<configDir>/plugins/*.plugin.mjs`，或 `<configDir>/plugins/<name>/plugin.json`（用户目录） | `config.json` 的 `plugins.servers`，或 `plugins.json`，或用 `a` 现场声明 |
| 能看到   | 面板 / 顶栏挂件 / 全屏 overlay                                                              | `/plugins`、`/tools` 里的行 + 工具数                                     |
| 生命周期 | **插件自己上报**（boot/active/done/error，可带子进程 pid）；host 只渲染上报                 | hub 按连接状态报（idle/active/done/error）                               |
| 起点     | `api.mount()`（`tui/src/plugin/loader.ts` 启动时扫目录加载）                                | `tool::load` 按需启动；`autoLoad: true` 则在声明后立刻启动               |

**插件契约**（`src/plugin/api.ts`）：默认导出 `(api) => cleanup?`，`api` 给 `ui`（ink 的 `Box`/`Text` + React 的 `h`/hooks —— 单文件插件因此**不需要任何 import**，它所在目录没有 `node_modules`）、`mount`/`status`/`unmount`、只读的 `servers()`、`addServer(draft)`（自带工具服务器，`autoLoad` 时这个 Promise 在服务器真的起来后才 resolve）、`tools`（**本进程工具**，`register(spec, handler)` —— 不用第二个文件、不用子进程、不用协议，注册出来的工具走同一套 search → load → call）、`modules`（模块集与**流水线插入点**：12 条链——`itemToBlock` / `toolCall` / `inputEnrich` / `promptBuild` / `turnStart` / `toolApproval` / `compactionPolicy` / `turnEnd` / `runEnd` / `continuation` / `wakeInject` / `eventOut`，名单以 `src/core/pipeline-names.ts` 为唯一来源；`declare(meta)` 声明自己的模块与 `owns`）、`prompt.section(id, text | null)`、`store`（插件目录内 `.state/<name>.json`）、`timers`（卸载时自动清除）、`events.on(type | '*')`、`llm.info()`、`session.info()`。

插件包写法：目录内 `plugin.json` 写 `{ "entry": "./index.mjs" }`，目录名即插件名，entry 可以 import 同目录的辅助文件（entry 不得指向包外）。同名的 `<name>.plugin.mjs` 优先于目录。

几张刻意的规矩：**失败只影响自己**（一个插件抛错，其他照常加载，原因作为一行提示写进对话正文）；**半挂载会被收回**（挂到一半抛错的插件，已挂界面被撤掉，不留悬空面板）；**文件名 `.plugin.mjs` 是标记**（插件可以把自己的 MCP 服务器、辅助模块放在同一目录，`ls` 就能看出 host 会加载什么）；**关掉一个插件要能再打开**（loader 报出文件清单，`/plugins` 里那张 `off` 行就是开关的另一头，选择落在 `config.json` 的 `plugins.disabledPlugins`，重启后不再 import 那个文件）。

现成样例见 [`tui/plugins-examples/`](../tui/plugins-examples/README.md)：`layout-showcase`（三种槽位 + 可观察的生命周期）、`echo-tools`（自带真子进程 MCP 服务器，工具走完 search → load → call）、`in-process-tools`（本进程函数工具 + 插进 `toolCall` 流水线看每一次工具调用）、`text-filter`（插进 `itemToBlock`）、`core-manager`（模块集本身）。

**注册表操作键**（`/plugins` 里）：`↑↓` 走一张单表（UI 插件、`off`/`failed` 的插件文件、工具服务器三段）、`enter` 打开选中的 UI（`off`/`failed` 的文件行则是加载它）、`d` 启停（服务器翻转 `enabled`；插件文件卸载或加载，并写回 `config.json`）、`x` 删除服务器（`config.json` 声明的、以及插件文件行都只拒绝不删，并说明该按哪个键）、`r` 重载（服务器重连；插件文件重新读盘，改完不用重启）、`a` 声明一台新服务器（一行式 `id command [args…]`，URL 自动识别为 http）、`h` 打开**插件怎么写**的帮助（契约 + 可跑的最小骨架，全屏 overlay）。

`h` 与模型侧的 `plugin::help` 工具读的是**同一份文本**（`tui/src/plugin/help.ts` 的 `pluginContractText()`）——写插件的人和写插件的模型看一个契约，不是两个。为什么它必须是**内置**工具：插件加载失败时，唯一能解释「为什么失败」的东西不能是插件本身（同 `tool::search`/`tool::load` 的理由）。那份 api 清单以**数据**形式存放（每条带机器可校验的点分 key path），`src/plugin/help.test.ts` 拿真实的 `createPluginApi(...)` 逐条走一遍——文档漏掉一个能力比没有更糟，因为作者会据此断定它不存在。

**从浏览器/桌面声明服务器**：`POST /plugin-servers { id, name, transport, command?, args?, url?, autoLoad? }`
（`host/plugin-routes.ts`）。这是唯一能把用户刚输入的一行声明变成 hub 服务器的 HTTP 入口，也是唯一**能
spawn 任意进程**的插件路由，所以它**只接受 loopback**；`id` 必须匹配 `[A-Za-z0-9._:-]{1,64}`，`stdio` 必填
`command`，`http`/`sse` 必填合法的 `http(s)` URL。`declaredBy` **不透传**——归属决定卸载时回收谁，客户端不
能声明别人的服务器。`feed.addPlugin` 会 `await hub.startAutoLoad()`，慢服务器会表现为请求超时（30s）而不是
失败；调用方成功后应重拉 `GET /plugins`，因为 hub 不广播清单变化。

**报错必须真实展示**（贯穿所有工具与插件，不是某一条路径的补丁）：

| 失败                                             | 展示成                                                                                                                                                                                                                                                               |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 工具执行失败（内置 / 插件 / 审批被拒 / 中断）    | 工具行 `✗ err`，**保留输出的尾部**（栈与编译器报错的结论在末尾），带 `⋯ N earlier lines · ctrl+o expand`                                                                                                                                                             |
| 工具失败但没给文本                               | `✗ err` + `(failed with no message)`——不留一个无法处理的空失败                                                                                                                                                                                                       |
| 工具 handler 抛异常                              | 变成 `"<工具名> failed: <原因>"` 的工具结果（**不是** `tool aborted`，也不结束整轮），模型拿到原因可以重试                                                                                                                                                           |
| **shell 命令失败**                               | `exit N` 一行 + **stderr 优先**（原因在 stderr 末尾）+ stdout，且每行真正换行；不再是 `{"exitCode":…}` JSON 信封（信封的 `\n` 转义会让整条报错被横向截断成一坨）                                                                                                     |
| **pwsh 的错误流**                                | 落盘前解码：真正的原始形态是 `#< CLIXML` 文档 + `_x001B_[31;1m`（ANSI）与 `_x000D__x000A_`（换行）转义——不解码时用户和模型都只看到转义噪音，等于没有错误信息                                                                                                         |
| **长输出**                                       | 源头就**保住两头**（缓冲中段折叠），解码后再按预算截断；只留头部正是长报错丢失结论的原因                                                                                                                                                                             |
| 插件加载失败                                     | 正文里 `✗ plugin <文件> failed: <原因>`（错误色 + 标记，无颜色也能读）                                                                                                                                                                                               |
| 服务器起不来                                     | `/plugins` 行下、`/tools` 行内给出真实原因；spawn 失败会诊断为 `command not found: "<程序>"`（SDK 只会说 `Connection closed`）                                                                                                                                       |
| 整轮失败                                         | 收尾 rail 走错误色（不再和 `done` 同色）                                                                                                                                                                                                                             |
| **模型什么都没返回**                             | 正文里 `✗ 模型没有返回任何内容（无文本/无工具调用/无思考）——检查模型 id、端点地址与 wireFormat`。实测某 OpenAI 兼容网关对**不存在的 model id** 在 `/v1/responses` 上回 `200` + `output: []`，于是整轮安静地 `done`、正文空白——和"模型无话可说"完全一样，用户无从分辨 |
| 被拒绝的操作（删 config 声明、对 UI 行按管理键） | 注册表下方 amber 提示，不是静默 no-op                                                                                                                                                                                                                                |

> **shell 的 fail-fast 语义（设计如此，不是丢错误）**：`shell::exec` 的 pwsh 前导设了 `$ErrorActionPreference = 'Stop'`，所以**第一个出错的 cmdlet 就中止脚本**，后面的语句不会执行（退出码非 0，错误本身照常展示）。多步命令要"出错继续"，自己写 `-ErrorAction Continue`。

## 宿主自重启（`host::restart`）

插件系统在进程启动时装配（插件文件、MCP 子进程、工具目录都挂在它上面），所以「重新加载插件系统」等于**换一个宿主进程**，不能原地重建。模型经内置工具 `host::restart` 发起（按需包：先 `tool::search` 再 `tool::load`；hub 目录本身坏掉时 search 仍返回内置包命中），链路如下：

1. **确认**：第一次调用只返回 `__waw_tool_confirm_required__` 标记，runner 弹出 HITL（`tool_approval`，提示文案在 `agent/tools/desktop/host.ts`）。这不是普通黑名单审批：`confirmOnly` 的调用在 HITL 关闭 / 无人值守 / `toolApproval=allow` 时**拒绝执行**，绝不静默重发。批准后的重入带 `confirmApproved`（不是 `bypassToolBlacklist`——覆盖黑名单不等于同意重启）。
2. **前置拒绝**（都返回可读原因给模型，宿主继续运行）：没有会话可唤醒；还有别的会话在跑；还有后台任务在跑（重启会丢它们的输出）；30s 冷却内重复请求；已有未处理的重启意图。
3. **意图与监督进程**：写 `<configDir>/host-restart.json`（会话 id、requestId、原因、端口、旧 pid/instance、时间），再写监督配置并启动一个 detached `node -e` 监督进程（不依赖 bundle 里的额外脚本）。监督进程等旧 pid 退出**且**端口释放（各 60s 上限）后，用同一 `execPath` / `execArgv` / 入口 / cwd / env 重新拉起宿主；启动失败则清掉意图并如实回报，宿主不退出。**旧进程的「存活」按 `/proc/<pid>/stat` 的状态位判断，`Z`/`X` 视为已死**：桌面壳把它当 `std::process::Child` 持有，只在 app 退出时才 reap，所以旧宿主通常是一个仍能通过 `kill(pid, 0)` 的僵尸——早先的 `kill(pid, 0)` 判断会让监督进程一直等到 60s 上限然后静默不拉起。等待超时、端口被占、spawn 失败现在都会写一行 `[tui-host-restart] …` 到 `host-restart.log`。
4. **退出**：约 200ms 后走既有 `shutdown()`（会话落盘 → bdy-core → SSE/端口）。若 8s 宽限内没有退出，撤销重启并回报。
5. **唤醒**：新宿主在 `listen` 后、`resumeInterruptedPlans` **之前**领取意图（rename 即锁，`host-restart.claimed.json`）。它从会话历史里找到旧进程留下的未回填 `tool_call`（`feed/restart-wake.ts` 的 `findDanglingToolCall`），把重启报告作为该调用的 `role:tool` 结果写回，替换掉 boot repair 留下的「此工具未记录结果」错误卡，然后以 `suppressUserTurn` 续跑同一轮——用户消息不会重复。没有悬挂调用时报告落成 meta 块并以系统提示开一轮。
6. **报告与冷却**：报告含新实例/pid、耗时、插件文件（加载/停用/失败）、工具服务器在线数、当前工具数、重启原因与失败清单；完成后写 `host-restart-last.json`（冷却依据），过程日志在 `<configDir>/host-restart.log`。超过 10 分钟的意图视为上一轮没回来，直接丢弃。

桌面侧不需要额外协议：宿主 `/health` 的 `instance` 变化即触发既有的 `host_restarted`（清空 live run、重读正文）。CLI 与 stdio 宿主不注入 `HostRestartPort`，因此不注册该工具。

**谁负责把宿主拉回来**（四层，任一层成功即可；另可在连接横幅点「重启宿主」，任何未连接状态都可点、不再在「正在重启」时置灰）：监督进程（上面第 3 步，`host::restart` 的正常路径）；桌面壳的守卫线程（`tui_host.rs` 的 `watch_host`，每 4s：reap 已退出子进程、端口连续两次无人监听时 `ensure_running`、30s 内不重复尝试、对等监听但未持有的进程执行 adopt，退出中 `begin_quit` 后停止）；前端 `recoverHost`（`agent/host-recovery.ts`，连接断开后 6s 起探测，必要时 `invoke('restart_tui_host')` 并等 12×1.5s 的启动窗口，仍不行就 20s 一轮继续，直到 `/events` 重连）。前端确认宿主不可达时派发 `host-lost`：所有仍 `running` 的工具卡落成 `error`（「TUI 宿主已断开，这次调用没有返回结果」）、thinking 收尾、slot 停转——不会再出现断线后卡片永远 `Running`。新宿主出现后 `host-restarted` 照旧把 `bodyLoaded` 置假，用磁盘上的正文（含唤醒报告）覆盖这段临时结论。

## 工作方法与内置技能书

**先评估任务强度，再决定是否建计划**——这条规则写在静态 base prompt（`STAGE_METHOD_RULES`，
`agent/system-prompt.ts`），而不是某个模块的 prompt section：远程工作区的 run 只注入
`skills` 这一节，模块 section 会被丢掉，方法段必须活下来。问答、解释、查询与一步改动直接做；
只有跨多步、需要记录进度/证据、可能中断后续跑的工作才建计划，并按 quick / standard / deep
选择深度。计划一旦存在，仍按三阶段串行推进。它由三件东西落地：

| 件         | 在哪                                                                               | 管什么                                                                                  |
| ---------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| 计划任务   | `cmd::plan::create`（`plugins/plan/`），落 `<workspace>/.waw/plans/<session>.json` | `kind` 定走向、`weight` 定量级；每项 todo 带 `stage`：`locate` → `implement` → `verify` |
| 构建技能书 | `tui/skills/waw-plan-frame/SKILL.md`                                               | 创建前定级定形；创建后把模板裁成可独立验收的 todo                                       |
| 链路路由   | `packages/plan-core/src/route.ts` 的 `TASK_ROUTES`                                 | 意图 → 链路书；prompt router 逐行渲染，摘要不重复链路                                   |
| 阶段技能书 | `tui/skills/waw-stage-{locate,implement,verify}/SKILL.md`                          | 该阶段做什么、产出什么、何时问用户、出口条件                                            |
| 即时推进   | `cmd::plan::update_todo` 的返回摘要 + pursuit 续跑提示                             | 每次返回都带 `currentTodo.stage` 与 `currentTodo.skill`                                 |

模型在每个阶段**起点自己读一本**（`skill::read { id }`），不是一次性灌进 prompt。`summaryForModel`
的 `currentTodo` 因此是方法的载体：关掉一个 locate todo 的那次返回里，`skill` 已经变成
`waw-stage-implement`，模型不需要猜自己在哪一阶段。旧计划（没有 `stage` 字段，或由 web 端写入）
由 `plugins/plan/stages.ts` 的 `stageOfTodo` 按 `scaffoldStep` 推导，未知步骤回落到 locate。

**无计划时的非阻断提示**：plan 模块在 `toolCall` 流水线上装了一个阶段（`plugins/plan/nudge.ts`），
文件被改（`cmd::apply_patch` / `fs::apply_patch` / `fs::write_file`）且当前没有 `active` 计划时，
在该工具结果后追加一行 `[建议] 这次文件改动没有建计划；如果后续还要多步推进或需要回滚，可用 cmd::plan::create 记录进度。`
它是**建议不是闸**：结果仍然成功（不改 `isError`），每个会话最多提示一次；plan 模块关掉时
阶段随 `owns.pipelines` 一起消失。

### 正文版式

正文规则分两层，思路是「能判定的动作写进提示词，审美交给版式行」：

- **结构与证据（固定，不随版式变）**：只作用于最终总结（工具调用之间没有正文）；结论先行；只用两级标题与一层列表；风险、假设与未验证项单列；结论要能被核对——给 `file:line`、命令、日志原文或指标，没验证就写「未验证」。终端不渲染的表格与 ASCII 图由渲染约定禁止。
- **版式（只管语气与篇幅）**：渲染层不做按风格改写，也不碰代码块、路径与日志原文。

| 版式              | 规则                                                       |
| ----------------- | ---------------------------------------------------------- |
| `concise`（默认） | 第一行给结论、通常不分节、尽量 ≤15 行                      |
| `professional`    | 结论 / 依据 / 做法 / 风险分层，结论带证据，语气可归档      |
| `cute`            | 温和短句、少量语气词，每节最多一个表情；代码与路径保持原样 |

默认值取 `config.json` 的 `outputStyle`（`WAW_OUTPUT_STYLE` 优先；非法值回落到 `concise`）；用户在对话里明确点名版式时覆盖默认值。三要素总结、证据要求、工具纪律与事实准确性不因版式改变。

### 内置技能书

| id                    | 内容                                                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `waw-tools`           | 工具怎么找、怎么选、怎么调用：内置 vs 外部 vs 技能书的分工                                                                |
| `waw-plugins`         | 怎么写一个插件或技能书，怎么装、怎么验证（先 `plugin::help` 拿契约）                                                      |
| `waw-priority-test`   | 测试优先级：先测改动/新模块本身，长测试到「复现修复」即止，最后做综合稳定性审查                                           |
| `waw-plan-frame`      | 计划构建（一本）：定级、定形，创建后把模板裁成有序、可独立验收的 todo                                                     |
| `waw-stage-locate`    | 定位：目标/非目标、验收标准、影响面、证据；本阶段不改实现代码                                                             |
| `waw-stage-implement` | 实现：入口条件、方案取舍、最小改动、每步可验证                                                                            |
| `waw-stage-verify`    | 复核：代码审验（diff/边界/分层/lint+test）+ 真实 run 复核                                                                 |
| `waw-playbook-*`      | 任务链路：接手/排障/交付/深水区/建规格/复核发布/复盘/编排，见下节                                                         |
| `waw-spec-*`          | spec-kit 各阶段方法（constitution / specify / clarify / plan / tasks / analyze / implement / checklist / verify），见下节 |

它们以 Markdown 随包发布（`tui/skills/`，`tsc` 不复制，靠 `package.json` 向上定位），启动时由
`ensureBuiltinSkillBooks()` 播种到 `<skillsDir>/`（`TUI_CONFIG_DIR` 默认的 `skills/`）：

- 目标目录不存在 → 先写 `.incoming/` 再整目录 `rename`，最后写 `.builtin.json` 标记；
- 目录存在但没有标记 → 视为**用户自己装的同名书**，文件与声明都不碰；
- 标记版本旧 → 原子覆盖 `SKILL.md` 并重写标记（`BUILTIN_SKILLS_VERSION` 是手写常量，不用包版本——开发期不 bump 版本）；
- 声明走 `PluginStore.ensureDeclaration`（**不是** `upsert`）：它只写声明、不碰「关掉」这个决定，否则每次启动都会把用户关掉的书重新打开；
- 内置书**不能卸载**（`removeServer` 拒绝，`installSkill` 也拒绝装到这些 id 上），只能用 `d` 关掉；关掉的书照常播种与声明，只是不再出现在 prompt 索引里。

播种失败（源目录缺失、技能目录不可写）只跳过那一本，不阻断启动。

### 编辑内置书（`.edited/` 覆盖层）

发布副本是升级会重写的资产，所以用户的修改**不写进 `SKILL.md`**，而是写
`<skillsDir>/<id>/.edited/SKILL.md`（原子 tmp + rename，`meta.json` 记下保存时的
`baseSha256` / `baseVersion`）。播种器只写发布文件名，因此升级永远不碰 `.edited/`；
删掉该目录就是完整回滚，「恢复默认」执行的正是这一删除。

- **读取**：`readSkillText({ skillsDir, id })` 与 `readSkillFile({ …, file: 'SKILL.md' })` 都先解析
  `.edited/SKILL.md`（结果带 `edited`），所以 `skill::read`、`spec::*` 与桌面编辑器看到的是同一份；
  `readSkillText({ base: true })` 才读发布副本，编辑器用它做「等同发布即清除」比较与默认值展示。
- **保存**：`saveSkillEdit()` 把空白或与发布本完全相同的内容视为**清除**；单本上限仍是
  `SKILL_FILE_MAX_BYTES`（256 KiB），超限抛 `SkillEditTooLarge`。
- **提示索引**：索引读的是 hub 的 **declaration**（`plugins.json`），不是文件。保存后经
  `PluginHub.addServer` 重声明（保留关/开决定、不拉起任何进程），下一轮 `composePrompt` 才读到新的
  frontmatter `description`；正文本身对 `skill::read` 立即生效。启动时 `ensureDeclaration` 用
  `effectiveBookMeta()` 写入覆盖后的 name/description，多窗口由 `plugins_updated{reason:'skill-edit'}` 刷新。
- **路由**（`host/builtin-skill-routes.ts`，全部 loopback-only）：
  `GET /skills/builtin`、`GET /skills/builtin/:id`（两份全文）、`POST /skills/builtin/:id`（`text:''` = 恢复）、
  `POST /skills/builtin/:id/restore`、`POST /skills/builtin/polish`（只回填草稿，不保存）。
  body 上限 512 KiB，润色超时 60s；错误码 `403 / 404 unknown_skill / 413 too_large /
409 no_api_key / 502 provider_failed / 504 timeout / 499 aborted / 500 write_failed`。
- **润色**（`agent/skill-book-polish.ts`）：只把正文发给默认模型（输入上限 48k 字符，输出 64k 按段落截断），
  system prompt 禁止新增能力/删限制/改命令；草稿的 frontmatter 原样回贴，模型回贴的 frontmatter 与整段外层围栏会被剥掉。
- **边界**：只有 `skill.source === 'builtin'` 且带 `.builtin.json` 的书可编辑；用户装的同名书
  没有标记，路由 404，绝不会在它旁边创建 `.edited/`。关闭的书仍列出、可编辑，只是不进索引、`skill::read` 拒绝。

### 任务链路与 playbook

阶段书回答「当前 todo 怎么做」，但不回答更前置的问题：**用户这句话属于哪条链路、先做什么、什么算完成**。这一层由 `TASK_CHAIN_ROUTER_RULES`（`agent/system-prompt.ts`，插在 `STAGE_METHOD_RULES` 之前）负责：先判定意图，再决定 `cmd::plan::create` 的 kind/weight 与第一步，并把链路细节交给对应 playbook。

路由表本身在 `@waw/plan-core` 的 `TASK_ROUTES`（`packages/plan-core/src/route.ts`），`tui/src/agent/task-chain-router.ts` 只负责把它渲染成 prompt 行。P4 之前这里是一份手写映射，与 `playbookForPlan(kind, weight)` 并存，两条规则对 onboard / verify-release / observe / orchestrate 给不出同一个答案；现在链路按意图选择，`planRoute(id)` 是唯一查询入口。

路由器只放一行一条映射，不抄步骤；9 本 `waw-playbook-*` 按需读取：

| id                             | 覆盖                                                 |
| ------------------------------ | ---------------------------------------------------- |
| `waw-playbook-onboard`         | 接手既有项目、影响面/调用链查询（本链路不改实现）    |
| `waw-playbook-diagnose`        | 复现 → 根因 → 修复 → 回归；线上/性能/构建/兼容变体   |
| `waw-playbook-deliver`         | quick 三步、feature + spec-kit、测试先行             |
| `waw-playbook-deep-change`     | 协议/数据/发布/不可逆与架构迁移：影响面、回滚演练    |
| `waw-playbook-build-spec`      | 新项目骨架、完整 spec、宪法原则、外部调研            |
| `waw-playbook-verify-release`  | diff 审验、真实入口冒烟、发布/灰度/回滚              |
| `waw-playbook-observe`         | 事故复盘、文档同步、记忆沉淀、展示汇报               |
| `waw-playbook-orchestrate`     | 子代理、后台任务、定时、工作流、浏览器/远端/插件     |
| `waw-playbook-preflight-audit` | 规划前审计/改前扫漏洞与缺口：三条审计轴 + 三视角复核 |

- 9 本追加在 `BUILTIN_SKILL_IDS` **末尾**（阶段书之后），因此不挤占 prompt 索引的 25 本上限；它们由路由器按 id 点名，`skill::read` 仍可读，索引尾部显示「另有 N 个已安装 skill 未列出」。
- 计划摘要**不带 `playbook` 字段**。`kind`+`weight` 推不出链路（同一 `feature/standard` 可以是新增功能、接手项目或审验），P1 的 `playbookForPlan` 因此与 router 矛盾；摘要改为只给 `kind`/`weight`/`currentTodo.stage`/`currentTodo.skill`，链路在选择时由 router 读一次。这样 TUI 与 agent-service 的摘要字段也完全一致。

## 规格工作流（spec-kit 移植）

`plugins/spec/` 完整移植 [github/spec-kit](https://github.com/github/spec-kit) 的规格先行流程，
并加了一层**索引**：模型在任何时刻只读当前阶段需要的那一节，不整篇读计划。产物与目录沿用
spec-kit 约定，脚本（建目录/拷模板）由工具内部实现，不需要 Python/shell。

### 目录与产物

```text
<workspace>/.specify/
  memory/constitution.md      # 项目宪法（首次 scaffold 从模板播种，可改）
  templates/*-template.md     # 项目可编辑副本（优先于随包模板）
  index.json                  # 派生缓存：feature 列表（幂等重建，不是真相）
specs/<NNN>-<slug>/
  spec.md  plan.md  research.md  data-model.md  quickstart.md  tasks.md  checklist.md
  contracts/
  index.json                  # 派生缓存：产物 + 分节（同样每次从磁盘重算）
```

阶段：`specify → clarify → plan → tasks → analyze → implement → verify`，写在 feature 的
`stage` 上；产物文件本身是唯一真相，两个 `index.json` 只给 UI 与其它客户端读。

### 索引与分节

- 分节只按 `##` 切（`###` 属于父节）；`intro` 是首个标题前的前言；锚点取标题 slug
  （`Requirements *(mandatory)*` → `requirements`），中文标题回落到 `sec-<n>`，重名加 `-2`。
- `spec::index` 只给**地图**：feature、stage、每个产物的 token 量、每节的锚点与字符数。
- `spec::read` 一次给一节（可带 `offset/maxChars`，默认 32k、上限 64k，超出返回 `nextOffset`）；
  `contracts` 是目录，要再给 `file`。
- 写入按**能力**拆成独立工具，每个只产出一类文件：`spec::specify` / `spec::clarify`（spec.md）、
  `spec::plan`、`spec::research`、`spec::data-model`、`spec::contracts`（`contracts/<file>.md`）、
  `spec::quickstart`、`spec::tasks`、`spec::tests`、`spec::checklist`、`spec::analyze`（只读核对）、
  `spec::implement`（勾选 `T###`）、`spec::verify`、`spec::constitution`。通用写工具
  `spec::write` 已删除。
- **调用时自动带方法书**：每个能力工具的结果第一个 block 是对应 `waw-spec-*` 的 SKILL.md 全文，
  第二个 block 才是 JSON 结果。书取自 `<skillsDir>`（与 `skill::read` 同一份，用户改过也生效），
  缺书时给一行警告并继续。计划/续跑提示因此不再要求先 `skill::read`。
- 每次写入后重建索引；读取时也重扫，所以手改文件、git checkout、另一个 run 的写入都不会让模型
  读到过期表格。`stage` 只前进：在 implement 阶段回改 spec 不会把 feature 拖回 `specify`。
- 根解析：工具用会话的**本地**绑定根（`localRootFor`），不是 host 启动目录；会话绑定远端时明确
  拒绝，而不是把规格写进本机的另一个仓库。

### 计划集成

`feature` 计划的 `standard` / `deep` 模板是 spec-kit 七步（`plugins/plan/service.ts`），
每一步的 `scaffoldStep` 经 `SPEC_SKILL_BY_SCAFFOLD`（`plugins/plan/stages.ts`）指向对应方法书。
`weight: quick` 不走 spec-kit，只生成 `frame → change → verify` 三步；`deep` 在七步基础上补
`blast-radius`（locate）、`observability`（implement）、`rollback`（verify），插在各自阶段内。
量级判据与裁剪方法见 [`plans/plan-authoring.md`](./plans/plan-authoring.md)。

| scaffoldStep     | 阶段      | 方法书               |
| ---------------- | --------- | -------------------- |
| `specify`        | locate    | `waw-spec-specify`   |
| `clarify`        | locate    | `waw-spec-clarify`   |
| `spec-plan`      | locate    | `waw-spec-plan`      |
| `spec-tasks`     | locate    | `waw-spec-tasks`     |
| `spec-analyze`   | locate    | `waw-spec-analyze`   |
| `spec-implement` | implement | `waw-spec-implement` |
| `spec-verify`    | verify    | `waw-spec-verify`    |

旧计划（`clarify-scope` / `write-plan` …）继续按 `STAGE_BY_SCAFFOLD` 回落到三本阶段书，
不需要迁移。`SPEC_TOOL_BY_SCAFFOLD` 给出每个 spec todo 对应的能力工具；续跑提示直接点名该
工具（方法书随调用附带），不再要求 `skill::read`。`constitution` / `checklist` / `tests` /
`contracts` 等不属于七步 todo 的产物，用各自的能力工具按需写。

### 成本

17 个工具（schema ≈ 2.2k tokens）、19 本方法书让 prompt 里的技能索引从 6 本 ≈ 370 tokens
涨到 19 本 ≈ 1.1k tokens，另加一节 ≈ 150 tokens 的 `## 规格` 提示；合计常驻 ≈ +3k tokens。
方法书在**调用能力工具时**随结果注入（每本 ≈ 0.6–1.2k tokens），计划/规格正文仍按节读——
常驻换成了随用随取。

### host 路由与 UI

`GET /spec/index?feature=&sessionId=`、`GET /spec/read?feature=&artifact=&file=&section=&offset=&maxChars=&sessionId=`
（`host/spec-routes.ts`）：仅 loopback、模块关闭时 503；根按 `sessionId` 的本地绑定解析，
远端绑定返回 400。桌面端 Plan 面板下半部分
「规格索引」（`main/SpecIndex.tsx`）用它们渲染 feature → 产物 → 分节，点一节才取该节正文。

写路径是同一文件里的四个 POST，与读共用根解析与模块开关（写还要额外问 `isModuleEnabled`，因为模块
关掉后 `moduleApi` 仍返回 api）：

| 端点             | 内容                                                                    |
| ---------------- | ----------------------------------------------------------------------- |
| `/spec/write`    | `{ sessionId, feature?, artifact?, section?, content, mode? }`          |
| `/spec/create`   | `{ sessionId, name, description?, stage? }`                             |
| `/spec/contract` | `{ sessionId, feature?, file, content, mode? }`（`append`/`overwrite`） |
| `/spec/task`     | `{ sessionId, feature?, taskId, done? }`                                |

四条都**必须带 `sessionId`**：缺省根是进程所在目录，写进去就是一份用户没要的文件。路由只做参数
校验与委托（`api.forRoot(root)` 的既有方法），不拼 markdown、不解析小节——否则桌面与模型会从同一
请求产出不同文件。远端绑定的会话在这里一律 400（没有本地根），此时模型侧的 `remoteSpecIo` 仍是
唯一写入路径；这是已知的能力不对称，不是路由 bug。写是文件级 last-write-wins，与正在跑的模型 run
可能互相覆盖，路由层没有锁。

## 执行树（`cmd::design::*`）

把一次设计——新项目，或对现有项目的整体性修改/更新——表达成
`module → feature → capability/description` 的节点树。桌面壳把它放在**右侧副栏的
「执行树」页签**：按 `tree(1)` 的写法铺成文本树（`├─` / `└─` / 竖线引导），当前
节点带强调边，模型推进时自动滚到中间；点一行进入该节点的**详细设计**（概述 /
机制 / 策略 / 架构 / 边界 / 验收），子设计可继续下钻，计划可就地编辑。副栏的两个
页签「执行树 / 任务与汇报」按会话记住选择，没有选择时打开有树的那一页；专注模式
没有副栏，切回标准模式即恢复。收到 `design_tree_updated` 会自动打开副栏。

每个节点必须带 `tag`（该节点的详细设计文档，分层书写；机制与策略每条给出可点名
的设计决定）：

```
## 概述
一句话说明交付什么。
## 机制
- 命名决定：怎么运转。
## 策略
- 命名决定：为什么这样取舍。
## 架构
- 落点：文件 / 模块。
## 边界
- 不做什么、失败时怎样。
## 验收
- 可检验的结果。
```

旧树里的自由文本仍可读（整段落在「设计」一节），但新写或重写的 tag 必须分层。

可执行叶子（无子节点的 `capability` / `description`，唯一判定在 `leaf.ts` 的
`isExecutableLeaf`；有子节点的分组 `capability` / `description` 不派发）的 tag 必须是
**原子计划**：`## 概述` 一句话、`## 验收` 一条、`## 架构` 至多 3 个落点；多件事拆成
兄弟叶子并用 `depends_on` 串联（`module` / `feature` / 父 capability 只是分组，不受限）。
结构检查对带标题且形状合规的叶子报 `tag_not_atomic`，在 `verify` 预检硬拦截，`close`
不重跑结构检查；旧自由文本 tag 不受影响。「落点」按文件路径计（`## 架构` 中的文件 /
路径 token，反引号里的模块名不算落点）。`add_node` / `update_node` 写入成功后在返回体
附 `atomicityWarnings` 软警告（不拒绝写入）；`cmd::design::run` 启动前对全部执行单元
做同一原子检查，命中 `tag_not_atomic` 默认拒绝启动并列出节点与原因，显式
`allow_non_atomic: true` 才放行（返回体带 `atomicityWarnings`；宿主路由
`POST /design-tree/run` 接受同名字段或 `allowNonAtomic`）。

- **机制**：与 plan 同构的 bundled plugin（`tui/src/plugins/design-tree/`）。
  纯规则在 `tree.ts`，磁盘 `.waw/design/<sessionId>.json`，configDir 快照
  `design-snapshots/`（强杀 / 重开 / 换 workspace root 后回填），事件
  `design_tree_updated`，连接快照由 `host/session-state.ts` 补发。
- **一次一个分支（手动模式）**：`start_node` 至多一个 `in_progress`；模型
  `complete_node` 只能推进到 `awaiting_confirmation`，自检后用 `confirm_node`
  置 `done`（可批量）。桌面只保留打回（宿主路由 `POST /design-tree/reject`，与工具
  共用同一套 service）。计划编辑走 `POST /design-tree/update`（`title` / `tag` /
  `dependsOn`），改已确认或待确认节点的计划同样退回 `pending`。
- **依赖与并行实现**：节点用 `dependsOn`（节点 id 列表）声明先后关系，经
  `add_node` / `update_node` 写入，不是 tag 里的一段散文；自依赖、未知 id、成环会被
  拒绝，删除被外部节点依赖的子树也会被拒绝（错误里列出依赖者）。`cmd::design::run`
  起一次并行实现（宿主路由 `POST /design-tree/run`，`POST /design-tree/run/cancel`
  停止）：只派发状态为 `pending` / `blocked` / `in_progress` 的**无子节点**
  `capability` / `description` 叶子（有子节点的分组 capability/description 不派发），
  `done` / `skipped` / `awaiting_confirmation` 视为已满足；依赖
  未满足的节点停在 `waiting`、不占并发也不派 agent，依赖一完成就派发新的 `nested`
  agent（同会话 workspace、无 HITL、隔离子 run）；依赖失败沿传递闭包变 `blocked`，
  与失败无关的分支照常跑完，单节点失败先重试一次。全部实现后 `execution.phase` 走
  `integrating → testing`：一个集成 agent 跨节点接线并跑真实测试（`testCommand`
  可指定，否则自己判断），最多修 3 轮，测试通过运行才算 `passed`。运行快照落在
  `DesignTree.execution`，节点状态沿用 `in_progress` / `awaiting_confirmation` /
  `blocked` 映射；运行期间 service 拒绝改树（`cancel` 后才能改），`confirm_node`
  仍允许。执行句柄只在内存里，进程重启后 `read` 把残留的 `running` 改写成
  `interrupted`（running 条目记 `failed`），并同步把该次运行中仍为 `in_progress`
  的节点回退为 `pending`（note「运行被中断」；中断不是失败也不是依赖阻塞，退回
  pending 才能被 `nextNode` 选中、手动 `start_node` 继续或重新 `run` 幂等重派）、
  已实现保持 `awaiting_confirmation`、`done` / `skipped` 不动；归一化结果写盘一次并
  发一次 `design_tree_updated`。
- **落点冲突预检**：启动前解析每个执行单元 tag 的 `## 架构` 落点（`tag-rules.ts` 的
  `archLandingPoints` / `pathTokens`）。两个彼此没有依赖关系（双向传递闭包都不可达）
  的叶子声明同一路径即冲突：不拒绝运行，而是在本次调度里按既有依赖的拓扑序给后者加
  隐式依赖串行化（不改树上用户声明的 `dependsOn`），冲突与串行化决定写入
  `execution.conflicts` 并经工具返回 `execution.conflicts` 暴露；无落点的单元不参与
  冲突判定。
- **并行写的边界**：TUI 没有 per-node worktree，所有实现 agent 在同一个会话
  workspace 里并发写文件；默认并发 3（上限 6），每个 agent 只改自己 tag「架构」落点
  与接线必需文件；重叠落点对自动串行，其余跨节点冲突仍由集成阶段兜底，不保证无冲突。
- **更新机制**：`add_node` / `update_node` / `move_node` / `delete_node` 随时
  可改。改一个已确认或待确认节点的计划，会自动退回 `pending` 并清掉确认；上游因
  `update_node` 改计划退回 `pending` 或被用户打回（`reject`）时，所有传递依赖它且
  状态为 `awaiting_confirmation` / `done` 的下游节点在同一次修改里级联重置为
  `pending`、清掉确认，note 写明「上游「<标题>」变更，需重新实现/确认」，
  `in_progress` / `pending` / `blocked` / `skipped` 不动，工具/路由返回 `cascaded`
  列出被重置节点（一次 revision +1）；`awaiting_confirmation` 仍视为满足依赖。
  已 `close status="done"` 的树用 `close status="active"` 重开，改完必须重新
  验证。任何节点变化都会让 `revision` +1，旧验证结论随之过期。
- **完整性验证（增量）**：`verify` 先跑结构检查（空 tag、tag 缺段、叶子 tag 非原子、
  feature 无子节点、同级重名、未完成，以及最近一次并行实现的集成测试未通过 →
  `integration_test_failed`），再只为「子树指纹变了、落点代码摘要变了或上次没通过」
  的 feature 启动并发工作流（每个 feature 一个只读 `Agent` → `Output`，
  `maxConcurrent: 4`、`timeoutSec: 900`、`network: deny`），工具同步等待结果
  （`WorkflowRuns.wait`）。其余 feature 沿用 `verification.features` 的上次结论；
  全部未变时直接重盖 `passed`（`scope: []`），不启动 run。`full: true` 才整棵树重跑。
  `verification.features[featureId] = { fingerprint, ok, checkedAt, codeDigest?, issues? }`，
  指纹覆盖 feature 自身与全部子孙的 id / kind / 状态 / 标题 / 依赖 / tag
  （`tree.ts` 的 `featureFingerprint`），note 与顺序不算——它们不进验证员的输入。
- **落点代码摘要（C1）**：`code-digest.ts` 从每个 feature 及其后代 tag 的 `## 架构`
  提取相对落点路径（`archLandingPoints`，拒绝绝对路径与 `..` 逃逸），对存在文件算
  SHA-256 截断 16 hex（缺失记 `missing`，>2MB 按 size+mtime 降级），合成该 feature 的
  `codeDigest`（无落点则为 `undefined`），再按 `featureId=digest` 排序哈希成整棵树的
  `verification.codeDigest`。`dirtyFeatures` 比较上次记录的 `codeDigest` 与当前值
  （旧记录缺字段而当前有值也视为脏）；`verify` 把逐 feature 与整树摘要落盘。
  `close status="done"` 时 service 重新采集当前摘要，与 `verification.codeDigest`
  不一致即拒绝（「验证后工作区落点代码已变更，请重新 `cmd::design::verify`」）；
  旧树无 `verification.codeDigest` 仍可关闭。
- **集成测试门禁（C2）**：最近一次并行实现的 `execution.test.status === 'failed'`
  时，`verify` 的结构预检直接返回 `integration_test_failed` 并写 `failed`，不启动只读
  验证 Agent；`close status="done"` 同样拒绝并提示集成测试未通过。从未运行过并行实现
  （`execution` 为空）或最近一次 `test.status === 'passed'` 不拦截。
- **证据校验（C3）**：验证只读 Agent 的提示要求 `ok: true` 时在 JSON 回复提供
  `evidence: ["relative/path.ts:10-25", ...]`。`parseVerdict` 兼容 `string[]` 或非空
  `string`，提取相对路径并去掉 `:line` / `:start-end` 后缀；声称通过但无有效 evidence、
  或注入的 `pathExists`（宿主按 `workspaceRoot` 注入）判定所有声称文件都不存在时，
  降级为 `ok: false` 并产出 `insufficient_evidence` issue；至少一条证据文件存在才放行。
  纯单测不传 `pathExists` 时只检查 evidence 非空、不碰磁盘。
- **超时与解析失败**：超时/失败的 run 仍会解析已产出的 Output：完成的功能保留
  结论，其余记 `no_verdict`（带 `nodeId`），工具错误带上 run 的失败原因。run 正常
  结束但个别回复解析不出来时，只对这些功能重试一次。
- **验证期间锁树**：`mutate` / `close` / `clear` 在 `verification.status === 'running'`
  时一律拒绝；`running` 的守卫按 `activeVerifications` 里的 runId 判断，不再按
  revision（`read` 已把死掉的 run 改写成 `failed`）。解析失败记为 `no_verdict`，
  不会当作通过。`close status="done"` 要求 `verification.status === 'passed'`、
  `verification.revision === tree.revision` 且落点代码摘要一致（见上）。
- **取消验证（D4）**：`POST /design-tree/verify/cancel`（无活跃验证 409，成功 200 +
  `{ tree }`）走 service 的 `cancelVerification`：调用 verifier 的 `cancel(runId)`
  透传 workflow `runs.cancel`，从 `activeVerifications` 移除并落盘 `status: 'failed'`、
  `endedAt` 与 issue `interrupted`「完整性验证已被取消，没有结论；需要重新 verify」，
  触发 `design_tree_updated` 解除锁树；晚到的原 `verify` 协程结果因 runId 已不在
  `activeVerifications` 而被丢弃，不会覆盖已取消状态。
- **验证中断的恢复**：run 只在内存里。进程在验证中死亡后，磁盘上残留的
  `running` 会被 service 的 `read` 改写成 `failed`（issue code `interrupted`），
  否则 `verify` / `close` 会被永远挡住。连接快照（`session-state.ts`）与
  `GET /design-tree` 一样经 service 读取，重连后不会再显示「验证中」。
  `interrupted` 是给模型的系统注记而不是给用户的错误：副栏不显示该 issue
  也不显示「验证未通过」；下一轮 turn-start 的执行树快照会写明「上次完整性
  验证被中断，没有结论；继续之前先重新 verify，通过后才能 close」。
- **中断执行提示（D5）**：`tree.execution?.status === 'interrupted'` 时，turn-start 的
  `[系统·执行树快照]` 追加一行「上次并行实现被中断，残留进行中节点已回退待处理；
  可用 `cmd::design::run` 重新执行未完成单元。」（快照指纹也包含 execution 状态，
  状态变化会刷新旧快照）。
- **方法书**：`tui/skills/waw-design-tree/SKILL.md`，`open` 的返回体前置全文；
  系统提示的桌面规则段在模块开启时注入。
- **标识**：内部标识仍为 `design-*`（`cmd::design::*`、`design_tree_updated`、
  `.waw/design/`、`/design-tree*`、`Design*` 契约），用户可见名为「执行树」。
- **开关**：`/modules` 关掉 `design-tree` 即隐藏工具、turn-start 注入与
  副栏「执行树」页签的数据来源；已有树文件保留。

## 工作流（`workflow::*` 与内置模板）

工作流是一张 ComfyUI API 格式的图（`prompt`: `nodeId → { class_type, inputs, _meta? }`），
由 `tui/src/plugins/workflow/` 执行：`runs.ts` 管 run 生命周期（提交快照 `queued` → 后台执行 → 终态，
唤醒会话/报告截断 `WAKE_REPORT_MAX`），`execute-graph.ts` 按拓扑序跑节点，`kinds.ts` 注册节点类型，
`templates.ts` 管模板（内置模板不落盘，编辑才写 shadow JSON）。工具面 `workflow::*`（`tools.ts`）
按需广告：先 `tool::search` → `tool::load`。方法书是 `tui/skills/waw-workflow/SKILL.md`。

### 内置模板

| id                | 形状                                                                                      | 触发                                                    |
| ----------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `explore`         | 定位 → 追踪 → 综合，只读调查代码（结论带 `file:line`）                                    | 手动 / `workflow::explore`（默认唤醒）                  |
| `explore-quick`   | 定位 → 综合                                                                               | 手动 / `workflow::explore { depth: quick }`             |
| `preflight-audit` | `InputText(scope)` → `DynamicAgents` → `Output(report/result)` → `JsonGet(ok)` → `Assert` | 手动 `workflow::run { templateId }`（`notify: wake`）   |
| 设计并行模板      | 每个 feature 一个只读 `Agent` → `Output`                                                  | `trigger: design-tree`，只能由执行树启动，手动 run 被拒 |

`preflight-audit` 是「规划前审计」的独立运行形态：主对话不参与，编排 Agent 在隔离子 turn 里按技能书
`waw-playbook-preflight-audit` 跑三条审计轴（逻辑缺口 / 漏洞 / 契约漂移）与三视角复核
（REACHABILITY / IMPACT / DEFENSES，≥2/3 票进确认清单），报告写 `.waw/audits/<YYYYMMDD-HHmmss>/AUDIT-REPORT.md`。
完成后唤醒一条**摘要**（报告路径 + 计数 + 覆盖披露 + Top 风险 ≤1500 字符），报告正文不回流；
失败唤醒带原因；取消不唤醒（`runs.ts` 的 `auditWakeMessage` 按 `templateId` 分支）。

### `DynamicAgents` 节点与运行内工具 `agent::dispatch`

外层图仍是启动前校验的静态图（入口 → 编排节点 → 输出/断言），**节点内部动态**：编排 Agent 在运行中
用运行内工具 `agent::dispatch` 下发子 Agent，派发多少、派给谁由它自己决定（`dynamic-agents/execute.ts`）。

- 参数：`action`（`dispatch` 默认 / `wait` 可带 `ids` / `status`）、`task` / `tasks`（`prompt` 必填，
  `id?` `title?` `system?` `dependsOn?`）、`timeoutMs`。超并发 / 总数 / 层级上限返回 `isError` 与非空原因，不静默丢弃。
- 依赖：`dependsOn` 是必须先完成的节点 id，只能指向已提交的节点或**本批排在前面的节点**——这一条规则让
  自依赖与成环不可表达（违反时整批拒绝、不创建任何节点）。被依赖的节点未完成时本节点停在 `blocked`；
  依赖完成才进 `queued`，依赖失败/跳过则本节点结算为 `skipped` 并写明「依赖节点失败：<id>」。
- 上限：`max_concurrent`（默认 3）、`max_nodes`（默认 24）、`max_depth`（默认 2，子 Agent 可再下一层）、
  `wait_timeout_sec`（默认 600）。
- 只读默认：子 Agent 默认带 `DEFAULT_SUBAGENT_DENY_TOOLS`（写工具全禁）；编排 Agent 保留 `fs::write_file`
  （写报告），其余编排工具按 `ORCHESTRATOR_DENY_TOOLS` 禁。节点 `deny_tools` 非空时替换子 Agent 那份默认表。
- 输出三槽：`result`（JSON，含 `orchestration.text` 与 `counts`）、`report`（STRING）、`message`（STRING）。
- 进度：每个动态子 Agent 是一条**子进度行**（`SubProgressRow`，`role: 'dynamic'`），经
  `reportSubProgress` 上报；桌面「任务与汇报」面板的 `TasksPanel.tsx` 已能渲染。

**运行内工具注入（实例私有，不动进程共享 `ToolRegistry`）**：

1. `RunToolSurface.addLocal(def)`（`tui/src/agent/tool-surface.ts`）：存进该次 run 私有的 `locals` 表，
   `toOpenAiTools()` 在 registry 之后追加、`detailFor()` 能查到；**不经过 on-demand 门禁**（这是本次运行
   显式授予的能力，不是包），仍受 `disabled` 与 gate 约束。
2. `ToolExecutor.setLocalTools(map)`（`tui/src/agent/tool-executor.ts`）：`route()` 在 `isDisabled` / on-demand /
   黑名单检查之后、registry 解析之前命中 local handler，仍走 `raceWithAbort` 与 `toolFailure`。
3. `BundledNestedInput.extraTools`（`tui/src/plugin/bundled.ts`）：`composition.ts` 组装 nested 时把 local
   handlers 交给 `nestedExecutor.setLocalTools`。因此 `agent::dispatch` 只出现在该节点派发的 child 上下文，
   主对话与并发 run 看不到，child 结束即随对象失效；`agent::dispatch` 不在 `DESKTOP_TOOL_NAMES`、不进工具目录快照。

## 远端 agent（TUI host 作为控制面）

web 平台的远端 agent 逆连 `ws://…/remote-agent`；TUI 的 host 是普通 HTTP 服务，所以同一套
「agentId + 每 agent token」走 HTTP 长轮询。**传输是唯一差异**：方法名与语义和 web 平面一致
（`ping` / `exec` / `read_file` / `write_file` / `stat` / `list_dir` / `mkdir` / `remove` /
`move` / `cancel`；daemon 侧 `daemon_status` / `daemon_start` / `daemon_stop` / `daemon_restart`）。

| 端点                                            | 用途                                               |
| ----------------------------------------------- | -------------------------------------------------- |
| `GET /remote/agents`                            | 在线列表                                           |
| `POST /remote/agents/register`                  | 注册 / 刷新会话（host 重启后 agent 重新注册）      |
| `GET /remote/agents/poll?agentId=&token=&wait=` | 长轮询取请求；**404 表示会话已不在**，agent 重注册 |
| `POST /remote/agents/reply`                     | 回传响应（可批量）                                 |

host 侧两层鉴权：`WAW_TUI_REMOTE_HUB_TOKEN`（未设置时只接受 loopback 注册）与注册时登记的
per-agent token（每次 poll / reply 都校验，故第二个进程抢不走已注册的 id）。

```bash
# host
WAW_TUI_REMOTE_HUB_TOKEN=secret pnpm --filter @waw/tui host   # http://127.0.0.1:5191

# worker（工具面）：--workspace 是默认根，--root 可重复追加允许根
waw-remote-agent --workspace /srv/app --root /srv/other --token secret --agent-id pod-a \
  --dial-http http://127.0.0.1:5191

# daemon（命令面 + 监督 worker）
waw-remote-agent --daemon --workspace /srv/app --token secret --agent-id pod-a \
  --dial-http http://127.0.0.1:5191
```

- 模型侧工具 `misc::remote_agent_daemon{agentId, action(status|stop|start|restart)}` 由 `remote`
  模块提供，经 hub 发到 `<agentId>:daemon`（30s 超时）。**desktop 模式注册该工具；CLI 没有
  接入面，只声明模块**（`/modules` 里能看到它，但不会给模型一个必然失败的入口）。
- **连接快照**：`GET /events` 对每个新连接**只发一次**状态快照（`tui/src/host/session-state.ts`：metrics/context_stats 之后是 plan/goal/report/suggestions），只写给这条连接，不进 replay ring。客户端必须**先订阅再连接**，否则这唯一一份快照无人接收（桌面的 `provider` 即按此顺序）。report 块按会话文件存储，块本身可能没有 `sessionId`，宿主组装帧时才补上；客户端也要接受帧级 `sessionId` 作为回落。
- **工作区按会话绑定**：`POST /workspace { sessionId, location }` 只改该会话的根（`tui/src/agent/session-workspace.ts` 的 map）。`location` 是 `ssh://主机别名/绝对路径`（远程；Windows 主机写 `ssh://别名/C:/Users/…`，内部根统一正斜杠并保留盘符）、本机绝对路径（「打开」已有目录，必须存在），或相对 `~/projects` 的路径（「创建项目」，可多级，如 `cli/tool`，宿主按需 `mkdir -p`；`~/` 会展开成真实 home，`../` 越界一律 400）；空 location 只清自己的绑定，回到宿主配置的默认根（宿主进程的 cwd）。run 的 prompt 取本会话的根；**每次工具调用都重新解析**（`ToolContext.workspaceRoot` 由 `buildToolContext` 现取，桌面工具经 `DesktopToolPorts.rootFor(sessionId)`），所以 `workspace::switch` 中途换根对下一次调用立即生效，并发对话也不会共享/覆盖同一个全局工作区。并行子会话继承父会话的绑定，删除时一并清除。远程绑定的根在另一台机器上，因此只进 prompt 与远端路由，本机工具仍以默认根为准。plan/goal 仍落在程序启动根（会话状态、按 sessionId 存，不随项目迁移）。
- **一个 agent 可服务多个根**：`--workspace` 永远是默认根与相对路径基准，`--root <abs>`（可重复）追加允许根；请求里的 `cwd`/路径必须落在任一允许根内，否则返回 `path outside allowed roots`。
- **shell 回退**：`exec` 优先 `bash -lc`，镜像里没有 bash（Alpine 等）时自动用 `sh -lc`。**Windows 远端**默认 PowerShell（`pwsh` 7+ → `powershell` 5.1，`-NoProfile -NoLogo -NonInteractive -Command`，尾部 `exit $LASTEXITCODE`、强制 UTF-8、`$ErrorActionPreference='Stop'` 并把异常写成纯文本），**不兜底 cmd.exe**；同时探测 **Git Bash**（`Git\bin\bash.exe` / `Git\usr\bin\bash.exe` / `%LOCALAPPDATA%\Programs\Git\…`，跑 `uname -s` 必须是 `MINGW*`/`MSYS*`——`System32\bash.exe` 是 WSL，路径语义不同，明确拒绝）。`exec` / `job_start` 带可选 `shell` 参数（`auto`/`powershell`/`gitbash`/`posix`），由调用方声明命令写的是哪种语法，**两种都可用时由模型逐条选择**（`shell::exec` / `cmd::task` 已暴露该参数与提示），不适用的选择会返回可用 shell 列表而不是静默换 shell。桥接先跑 POSIX 探针再改走 PowerShell；引导脚本一律 `-EncodedCommand`（base64/UTF-16LE，默认 `powershell`，该主机没有 5.1 时探针自动改用 `pwsh`），上传的 `.exe` 按**探测到的 arch + 内容哈希**命名（运行中的 exe 不能被覆盖，amd64/arm64 各有构建）；根、命令引号与 `mkdir`/`rm`/`mv` 均由 flavor 分支（`tui/src/agent/remote/{flavor,commands}.ts`、`desktop/agent-desktop/src/plugins/remote-os.mjs`）。**Windows 的盘符各自是一个根**：探测（`USERPROFILE` 那次往返）同时用 `[IO.DriveInfo]::GetDrives()` 列出就绪盘符，桥在 spawn 时把每个盘符作为 `--root 'D:/'` 追加，浏览 agent 的起点取 **HOME 所在盘**（HOME 不在就取第一个就绪盘符，绝不假定 `C:`），因此可列出任意盘；目录浏览器再经 `POST /remote/drives` 拿到 `[{name:'C:',path:'C:/'},…]` 显示盘符下拉，切盘即跳到 `<盘符>/`（`FolderBrowser`），面包屑从该盘符重新开始，不再把 Windows 当成只有 `C:/` 一棵树。worker 的 `ping` 回报 `os`/`shell`/`shells`/`posixShell`/`capabilities`；协议号 6 只有 Windows 强制，POSIX 远端仍接受 5，不会因升级被强制重装。远端稳定性观测用 `node desktop/agent-desktop/scripts/soak-remote.mjs <ssh主机> [--minutes 30] [--interval 5] [--workspace 远端绝对路径]`：主机、时长、节奏、工作区全部来自参数（默认工作区是远端 HOME），每轮混合 ping/列目录/两种 shell/文件读写/后台任务启动+终止，并按样本记录 worker 的 WS、句柄、线程与 agent 数量，结束时打印 p50/p95 与失败清单；`scripts/smoke-remote-windows.mjs <ssh主机>` 同理不再内置默认主机。
- **改动行数统计**：远端工作区写出的文件由传输插件量行数（`desktop/agent-desktop/src/plugins/remote-exec.mjs` 的 `lineCount`，经同一条 `exec` 通道——`/tmp` 这类根外路径也要能量到，而 `read_file`/`stat` 受允许根围栏限制）。`tool-executor` 写前、写后各取一次，按 `\r?\n` 拆分的语义与本地 `countFileLines` 对齐（`write_file` 的写后值直接取 content 参数）；插件未提供该能力或测量失败时，该行仍记 unknown，不会被写成 `+0 -0`。这是**逐次调用**的兜底统计；工具自己量过、或本轮跑过工作区快照时，以更准的那份为准（见下两条）。
- **工具自报改动**：`CallToolResult.edits`（`ToolFileEdit[]`）让写完就掌握行数的工具直接上报。`cmd::apply_patch`（本地与远端同一实现）按 unified diff 的 `@@` 行数或 Codex `*** Add/Update File` 段逐文件统计：多文件补丁不再被记成首个文件的总额，纯删除记 unknown（补丁只说删哪个文件，不说它原来几行）。执行器见到 `edits` 就跳过路径启发式；没有 `edits` 的工具行为不变。
- **运行级工作区快照**（`tui/src/agent/workspace-changes/`）：run 开始时拍一次，最终纯文本回合再拍一次，两次之差就是这一轮真正改了什么——脚本、格式化器、`python x.py` 写出的文件都看得到，解析 shell 重定向永远到不了这里。快照行按路径**替换**逐次调用的猜测行（`FileEditLedger.applySnapshot`，unknown 也会被真实计数覆盖），只报告一次；任一后端失败都静默降级为逐次统计，不影响 run 本身。
  - **git 工作区**按两棵树比较：快照用私有 `GIT_DIR`（`${WAW_SNAPSHOT_DIR:-~/.waw/snapshots}/git-<worktree hash>`），通过 `objects/info/alternates` 借用项目对象、复制项目 index 以复用 stat 缓存；每次拍快照用临时 index 跑 `diff-files --name-only` + `ls-files --others --exclude-standard` → `update-index` → `write-tree`，最后一次 `git diff --numstat -z -M`。项目的 index 与对象库不被改写。工作区是仓库子目录时只统计该子树，显示路径相对工作区根。**私有 store 的 `info/exclude` 在每次快照时重建**：镜像项目自己的 `$GIT_COMMON_DIR/info/exclude`（工程树的 `.bdynd/` 只写在那里，不在 `.gitignore`），并固定排除应用自己的 `.bdynd/`、`.waw/`，同时把旧 store index 里残留的这两类路径 `--force-remove` —— 否则 bdy-core 在 run 期间写的 SQLite WAL 与 pending 节点块会被算成本轮改动（本地与远端脚本同此规则）。
  - **非 git 目录**（以及没有 git 的主机）按两份 stat 清单比较：size + `%y` 纳秒 mtime，忽略 `node_modules` 等重目录；行数只给「最近修改的」文件量（≤1500 个、单文件 ≤2 MiB、总量 ≤64 MiB、10 秒预算），量不到的文件仍会被列出，行数记 unknown。git 工作区里的远端清单走 `git ls-files`，自然遵守 ignore 规则。
  - **远端**用同一批 POSIX 脚本经 `exec` 通道在目标机上执行，比较也在目标机完成，只把有变化的行传回来（`exec` 结果上限 512 KiB，整份清单放不下）；快照状态留在目标机 `~/.waw/snapshots`。**Windows 远端**：远端 agent 探测到 Git Bash 时，同一批脚本以 `shell:"posix"` 交给 Git Bash 执行（`find`/`xargs`/`git` 均来自 Git for Windows），整轮快照/代码更改照常工作；没有 Git Bash 时后端为空，界面只显示逐次调用的编辑统计，宿主 stderr 对每个根说明一次原因。首轮若早于 bind 的预热 ping 到达，快照会先向传输查询一次 shell 能力（最多一次 SSH 往返）再决定，不会因为「还不知道有没有 Git Bash」而跳过这一轮。
  - **行数口径**：快照行用逻辑行（换行符个数，末行无换行再 +1），与 `git diff --numstat` 一致；逐次调用里的 `countFileLines` 保留旧的 `split(/\r?\n/)` 语义（会多算末尾空行）。单轮行数上限 1000，超出附一条「其余 N 个文件未逐条列出」。本地 git、本地普通目录、远端三条路径的测试分别在 `workspace-changes/{local,remote,tracker}.test.ts`，远端脚本用本机 `/bin/sh` 执行同一份脚本。
- 断线处理：worker 退避重连；daemon 的 worker 回收宽限期仍是 `--idle-stop`（默认 30m）。
- 与 `--dial-ws` 并存时以 `--dial-http` 为准，并在 stderr 明说。

## 后台任务（前台预算 / `cmd::task`）

构建、测试、`pnpm dev` 动辄几分钟，把整轮对话卡在工具调用上不划算。桌面（`pnpm --filter
@waw/tui host`）里 `shell::exec` 有一个**前台预算**：到点不杀进程，而是把它**摘到后台任务**
继续跑，工具调用立刻返回 `{ taskId, status: 'running', detached: true }`，对话马上空出来。

| 场景                                                                   | 行为                                                                       |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 普通命令                                                               | 前台等 `foregroundMs`（默认 120000），到点 detach，进程继续跑              |
| 模型给 `timeoutMs`                                                     | 用它当本次**前台预算**（不是杀死阈值）；`0` = 立即转后台                   |
| watch 类命令（`pnpm dev` / `tail -f` / `watch` / `Get-Content -Wait`） | 预算取 `min(foregroundMs, 5000)`：先拿启动输出再转后台                     |
| `shell::exec` 传 `background:true`                                     | 立即转后台                                                                 |
| 用户中断运行                                                           | 前台进程照旧**杀死**；任务记 `killed` 且**不唤醒**；已在后台的任务不受影响 |
| 超过 `maxMs`（默认 30 分钟）                                           | killTree，记 `failed(timeout)`，防挂死进程一直占着                         |
| `cmd::task action=start`                                               | 显式挂起，立即返回 `taskId`，不等待                                        |

**预算是「本次调用等多久」，不是「进程活多久」** —— 这是与 `runShell` 旧超时语义的根本区别。
CLI 保持旧行为（30s 杀死、无任务），预算只由桌面注册处注入。

- 任务记录落 `<configDir>/tasks/<taskId>.json|.out|.err`（`agent/task-registry.ts`），进程退出
  由宿主 `dispose()` 显式 kill；下次启动把仍 `running` 的记录标 `lost`，不投递。
- 结算后 750ms 聚合窗口：同一会话的多个任务合成一条通知，**空闲则起一轮、在跑则进
  `ActionQueue`**（复用 `kernel.bundled.setWake`），注入文本以 `【后台任务完成】` 开头。
- 三种客户端来源就此对齐：`task_updated` 事件（行状态，连接时补发快照）、`task_notice` 事件
  （注入对话的原文）、`/tasks` 系列 HTTP 路由（面板补数据）。
- `cmd::task`（bundled 插件 `plugins/tasks/`）：`action: start|list|status|output|wait|kill`；
  `start` 转调 `shell::exec{background:true}`，让策略 / 代理 / 远程 / HITL 只在一处生效。远程
  工作区没有本地 shell，会明确回「仅支持本机 shell」，不假称已挂起。
- 桌面前端：`main/TaskStrip.tsx`（聊天区任务条，专注模式 compact 药丸）、
  `components/BackgroundTaskPanel.tsx`（列表 + 日志尾部 + 停止，`Ctrl+Shift+T`）、工具卡上的
  `后台任务 · 状态` 标记、Transcript 里的通知卡（`lib/task-notice.ts` 解析原文）。

## 定时任务（`cmd::scheduler`）

后台任务是「现在就跑」，定时任务是「到点再叫醒模型」。两者共用宿主的 `setWake` 端口：
到点空闲就起一轮，正在跑就进 `ActionQueue` 排队（绝不覆盖当前这一轮）。

- 工具 `cmd::scheduler`（bundled 插件 `plugins/scheduler/`）：
  `action: schedule | cancel | list`。`runAt` 接受 ISO 8601、本地墙钟（`2026-11-06 09:30`）或
  epoch ms，`delayMs` 是相对延时，`intervalMs` 用于重复（`86400000` = 每天）。`list` 返回
  `{ count, pending, jobs }`，取消后行仍以 `cancelled` 留在历史里。
- 内核 `agent/scheduler.ts`：`schedule / cancel / list / restore / subscribe`，时钟可注入，
  不做 I/O —— 落盘是插件的事，单测不碰磁盘。`cancel` 保留终止行（历史上限 30 条）。
- **持久化**：桌面 host 写 `<configDir>/scheduled-jobs.json`（250ms 防抖，tmp + rename）。
  启动时 `restore()`：未到期的继续计时；一次性任务到期未触发 → 启动后 1.5s **补跑一次**并标
  「宿主重启后补跑」；重复任务 → 算到下一个 occurrence，不补发一串。卸载时先 flush 再清 timer。
- **目标会话没打开**：`setWake` 在 `states` 里找不到目标 id 时，用 `session(id)` 从磁盘载入再投递，
  因此重启后仍能唤醒关掉的对话；磁盘上也没有的 id 不虚构会话，事件不会落到当前打开的聊天里。
- **CLI**：一次调用一个进程，没有可稍后唤醒的对话，因此不读不写桌面端的文件（避免覆盖），
  只在进程内计时；退出即失效。
- host 路由（loopback-only，模块关 → 503）：`GET /schedules?sessionId=`、`POST /schedules`、
  `POST /schedules/cancel`。
- 桌面 UI：任务弹窗（侧栏「任务」）下半部分 `main/ScheduledTasks.tsx` —— 任务文本 +「指定时间 /
  延时」+ 重复（一次·每天·每周）+ 倒计时行 + 取消 + 折叠历史；纯格式化在
  `lib/schedule-format.ts`（含 `datetime-local` 的本地时间换算与单测）。

## 并行会话（`parentId` 子会话）

主机对话正在跑 run 时，用户可以再发一条任务并选择**并行**：host 新建一个隔离 session，独立
上下文执行，完成后只把有界总结与文件路径合并回主会话。

- 入口：`POST /parallel {parentId, prompt}`；`GET /parallel?parentId=`、`GET /parallel/one`、
  `POST /parallel/{cancel,seen,remove}`。子会话不会出现在 `GET /sessions`。
- `GET /parallel/all`：跨 parent 的全部子会话快照，给刚连上、还不知道哪些 parent 有子会话的客户端。
  它只包含**已加载**的 state（先 `parallelHydrate`），所以重启后仍要按 parentId 调 `GET /parallel`
  （那里才是唯一会补上 cold meta 行的地方）。
- 子会话工具（只在子 run 注入）：`parallel::context`（主会话快照）、`parallel::conflict_check`、
  `parallel::claim` / `release`（文件/资源声明）、`parallel::finish`（结构化总结）、
  `parallel::status`。主 run 的工具列表会过滤掉这些。
- 冲突处理是运行时硬约束，不只靠 prompt：文件写入走 per-file 互斥与声明，主会话写入会抢占子会话
  声明并通知它重读；build/test/install 共享一把进程级 `toolchain` 锁，等待状态为 `waiting_lock`。
- 状态：`starting → running → done | failed | interrupted`（首次工具块到达即 `running`）。失败 run
  不生成兜底总结；取消/重启残留在启动时标为 `interrupted`。
- 归并：每个子会话只产生一个 `parallel` 流块 + 一条 ≤1.5 KB 通知。主会话忙碌时通知进
  `notices`，随下一轮模型上下文投递；不会自动起 run。
- 持久化：子会话是普通 JSONL（`~/.waw/tui/sessions/<id>.jsonl`），meta 增加 `kind='parallel'`、
  `parentId` 与完整 `parallel` 任务记录；SQLite `meta.sqlite` 同步 `kind` / `parent_id` /
  `parallel_json`。删除主会话会级联删除子会话文件与 meta 行。
- 桌面 UI：右侧方块栏 `ParallelRail`、transcript 合并卡片 `ParallelCard`、抽屉
  `ParallelPanel`（总结/文件/冲突/完整子会话）、左栏嵌套行 `ParallelSessionRows`；输入框 run 中显示
  `排队 / 并行`。完整设计见 `docs/plans/2026-11-05-parallel-sessions.md`。

## 项目时间线（bdy-core 快照 / 回溯 / 分叉）

桌面端把「工作区文件 + 当时那段对话」存成同一个节点，项目行下给出一条可折叠的时间线。宿主
（`tui/src/host/bdy/`）默认**直接 spawn** `native/bdy-core`，不经 gateway / agent-service，语义与
web 工程树一致。P5 Rust-only 收口后，当 `native/waw-tools` 可用时（POSIX 与 Windows 均适用）由
`native/waw-tools` 的 `BdyHost` **单宿主持有**（`bdy.rpc` / `bdy.stop`），TS 时间线与 `bdy::*` 原生工具
复用同一子进程；仅在 `waw-tools` 二进制不可用时 `bdyCoreFor` 才无 `NativeBdyTransport` 直连 `bdy-core`。
（`WAW_TOOL_RUNTIME=ts|shadow` 已在 P5 移除；62 个已迁工具为 Rust-only、缺失二进制 fail-closed，定义/schema
仍全在 TS 并以 `tui/test/fixtures/tool-catalog.snapshot.json` 冻结。）

- **构建**：`pnpm build:bdy-core`（产物 `native/bdy-core/dist/bdy-core`，`BDY_CORE_BIN` 可覆盖）；
  宿主 cwd 是 `<repo>/tui`，默认候选 `../native/bdy-core/dist/bdy-core[.exe]`。缺失时 `/tree/*`
  统一 503 `{available:false}`，桌面隐藏入口，不弹错误。
- **路由**（`host/bdy/bdy-routes.ts`，**只接受 loopback**——回溯会改用户文件）：

| 端点                                                                               | 用途                                                                         |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `GET /tree/nodes?location=`                                                        | 节点列表 + `checkoutId`（HEAD 指向的节点）                                   |
| `POST /tree/init {location}`                                                       | 建 `.bdynd/`、git init/导入历史、装 hook；重复调用是幂等的 resume            |
| `POST /tree/bootstrap {location,projectId?,title?}`                                | 打开的自动引导：init → 无 native 节点时建空会话并拍首个快照                  |
| `POST /tree/snapshot {location,sessionId,message,parentId?}`                       | 存一个节点；**不带 `parentId` 时按当前分支的 HEAD 选父**                     |
| `POST /tree/restore {location,commitId,projectId?}`                                | 文件与对话一起回到该节点                                                     |
| `GET /tree/branches/pending?location=`                                             | 未消费的 Git 建分支事件（branch/sha/nodeId/currentBranch），只读             |
| `POST /tree/branches/consume {location,projectId?}`                                | 同步消费建分支事件：追加分叉节点、绑定/新建空会话，返回 forks                |
| `POST /tree/repair {location,projectId?,stage,message,nodeCount?}`                 | 起一个标题为「工程树自动修复」的会话，提示词由宿主拼装                       |
| `GET /tree/status?location=`                                                       | HEAD、当前分支、节点/原生节点计数、逐分支 tip                                |
| `GET /tree/manifest?location=&node=`                                               | 节点的文件清单（Git 指针节点按需物化一次）                                   |
| `GET /tree/file?location=&node=&path=&maxBytes=`                                   | 单文件文本；二进制/超限用 `binary`/`truncated` 标记                          |
| `GET /tree/diff?location=&from=&to=`                                               | 两节点逐文件状态与行数（不返回补丁文本）                                     |
| `POST /tree/merge/plan {location,ours,theirs}`                                     | 只读预演：关系（same/fast_forward/contained/diverged/unrelated）、基点、冲突 |
| `POST /tree/merge/apply {location,sessionId,ours,theirs,message?,conflictPolicy?}` | 合并并快照；`abort` 默认，`markers` 只写冲突标记、不建节点                   |
| `POST /tree/increment {location,commitId,ref?}`                                    | 从 Git 指针节点起导入后继 commit；幂等                                       |

- **`tree.init` 现在也由自动引导调用**：桌面打开 / 创建项目、或把本地项目切为工程树时走
  `/tree/bootstrap`——init 幂等（保留 `projectId`、remote 与默认分支，不重写身份），时间线还没有
  native 节点时建一个持久空会话并拍「工程树初始化 · 首次快照」，`alreadyMounted` 时跳过重新导入。
  有 run 在跑时返回 `{skipped:'busy'}`，失败响应带 `stage`（resolve/init/list/session/snapshot）
  供桌面区分「树已建、只差首快照」。工程树创建会导入已有 Git 历史、在 `.git/hooks` 装
  post-commit 与 reference-transaction 钩子，并把首份 branch-tip 备份排进网盘待传队列（未登录时
  留在本地，登录后续传）。回溯走 `restore.prepare → 写会话 → restore.commit → restore.recover`，
  与 web 同一套 saga。
- **节点树镜像真实 Git：每个 commit 一个节点**（`tree_sync.go`）。`tree.list` 每次读取前先跑
  同一份 `syncLocalTimeline`：幂等重装钩子 → 按 `refs/heads` 兜底导入时间线还不知道的 commit
  （`SyncGitHistory`，只写指针节点、不预取文件清单）→ 消费钩子队列。所以**打开/刷新时间线就能看到
  期间发生的提交**，不依赖钩子是否还在；钩子被工具重写（本仓库的自动 push 钩子就是）也不会漏，
  原钩子按 `.bdynd-original`、`.bdynd-original-2`… 逐份保留并先于 bdynd 执行。
- **三层同步**：① post-commit hook 写 `.bdynd/git-events.tsv`（最快）；② 上面 refs 兜底（钩子缺失
  时仍正确）；③ 宿主 `bdy-git-watch.ts` 盯 `.bdynd/` 的队列文件、`.git/` 与 `.git/refs/heads`，
  400ms 防抖后调 `tree.sync`，有新增就 `hub.publish({type:'tree_changed', reason:'git'})`。
  第一层 `tree.list` 已经在原地同步，watcher 只负责让**已经打开**的界面不用手动刷新；同步幂等，
  重复触发无害。`tree.sync` 是 RPC（不在 HTTP 路由表里），给 watcher 用，2 分钟预算。
- **列表口径**：`/tree/nodes` 返回**全部**节点（`kind:'native'` 快照 + `kind:'git'` 指针）。
  侧栏时间线只列快照（它是「快照 + 对话」的列表，commit 节点没有对话可开）；节点树工作台列全部，
  git 节点按既有指针策略只读（`restorable:false`，进入/回溯按钮禁用）。`cmd::tree::list` 工具
  默认 `includeGit:false`，模型侧视角不变。
- **快照父节点按分支选**：无显式 `parentId` 时依次尝试当前分支 ref → 沿 `git rev-list HEAD` 找
  最近 native 锚点 → commit 的父节点；在 Git 分支上快照不会挂回 main 或另一个分叉。
- **一个节点一份对话**：快照把会话 blob 写进节点，同时在 `<configDir>/tree-sessions.json` 记
  `root|commitId → sessionId`（侧文件权威，blob 可能来自网页端）。回溯打开该节点自己的会话；
  节点没有对话（或 blob 是 web 形状）时开一个**空会话**，绝不借用别的节点；会话标题沿用原会话名，
  没有则回落节点信息。
- **分叉**：在旧节点上继续对话后再快照，因为父节点是 HEAD，就会自动分叉（`forked:true`，新分支
  `branch-from-<node>`）；侧栏按父链缩进，最深 3 级。节点同样接受显式 `parentId`，桌面节点树页面
  的「从此节点分叉」就靠它，不必先回溯。
- **Git 建分支 = 自动分叉节点**：`reference-transaction` 钩子只把 `refs/heads/*` 的新建事件写进
  `.bdynd/git-branches.tsv`（全程 `|| true`，不阻塞 git）；下次 `snapshot` / `branches.pending` /
  `branches.consume` 时同步消费——节点 id 由 `branch + base sha` 决定（重复消费幂等），父节点是
  该 sha 对应的 native 节点（或沿历史回溯到的最近锚点），文件清单取分支点那个 commit，消息
  「Git 分支 X 从 <base8> 分叉」，只给该分支建 ref，**不动工作区、不 checkout、不 reset**。节点带
  `gitSha` 与 `forkedFrom`，桌面据此画分支 lane。桌面在 run 结束后防抖消费，面板显示「正在初始化
  分支节点…」，节点与空会话建好后自动进入该节点的对话；有 run 在跑时等它结束再进，用户切走项目
  则只留角标。
- **失败自愈**：`/tree/repair` 复用/创建一个「工程树自动修复」会话，提示词由宿主写死（只读写项目
  根；禁止 `git reset --hard` / `git clean -fd` / `rm -rf` / 删 `.bdynd`；改动前备份到
  `.bdynd/repair-backup/<ts>/`），该 run 带 `autoApproveTools`（**只由宿主内部设置**，不读通用
  `/run` 的 body，避免任何本机客户端借一个布尔值绕过审批）；桌面最多重试 2 次，用尽后安静降级。
- **并发与配额**：对话 blob 上限 8 MiB（16 MiB 整帧留给外层 JSON，超限提示先 `/compact`）；同一
  root 同时只允许一个回溯；该 root 下有会话在跑、或网页端留着 `agent-restore-saga.json` 时 409。
- **崩溃恢复**：`.bdynd/tui-restore-saga.json` 记 `prepared → conversation_committed →
native_committed`；宿主启动时扫有 journal 的项目，补完或把两侧一起回滚（备份在
  `<configDir>/sessions/<id>.jsonl.tui-restore-backup`）。
- **三路合并**：`merge.plan` 以 ParentID + `mergeSources` 的最近共同祖先为 base，逐路径判定
  「两边相同 / 只有一边变 / 文本合并 / 冲突」；文本走 `git merge-file -p --diff3`，二进制按 NUL
  字节识别。`merge.apply` 先确认工作区与 ours 清单一致（有未快照改动直接拒绝，不先写文件），
  再一次性写出一份新 manifest 并生成**双亲节点**（主父 `ParentID`，另一父写进 `mergeSources`，
  同时进 node 块 meta 与 SQLite `node_merges`，分支索引/网盘拉取都会带上它）。默认 `abort`：
  有冲突就返回 `applied:false`，不碰工作区。`markers` 只把冲突标记写进工作区、返回
  `markers:true`，**不建节点**，桌面据此显示「冲突 N」。合并节点在缓存/索引里仍是单亲可达，
  `restore` 与分支 lane 不需要理解多亲。
- **模型工具 `cmd::tree::*`**：`status / list / search / review / compare / add_node / increment /
checkout_node / merge`（`tui/src/agent/tools/desktop/tree.ts`）。它们不是按需包：宿主在会话
  绑定的工作区存在 `.bdynd/config.json` 时逐轮广告，普通项目完全不出现；远端工作区没有对应
  handler，也自动不广告。写操作成功后发 `tree_changed {root,nodeId?,reason}`，桌面节点树据此
  `loadTree(force)`，不需要轮询。
- **副作用**：首次快照在项目里建 `.bdynd/`；回溯是**整组替换**（快照之后新建的文件会消失），
  需要保留两边改动时用上面的三路合并。默认项目没有独立目录、仓库根自身都会被拒绝（同 web 的
  原地恢复保护）。

## 网盘认证（设置 → 百度网盘）

桌面设置里可以扫码登录百度网盘，让时间线的快照在后台同步。登录走百度的设备码流程：
`auth.begin` 拿 `qrcodeUrl`（百度托管的二维码图片）+ `userCode`，宿主按 `interval`
轮询 `auth.poll`，成功后 token 落进 bdy-core 的配置文件。

- **应用凭据**在设置里填写（AppKey / SecretKey），写入 `<configDir>/bdy/config.json`
  （`BDY_CONFIG_HOME`，目录 0700、文件 0600），界面只显示脱敏尾四位。`BDY_APP_KEY` /
  `BDY_SECRET_KEY` 环境变量优先，此时设置里的输入不生效、保存会被拒绝。写文件前会
  `stopAndWait()` 停掉子进程并等它退出——后台 flush 持有旧配置副本，重启后不会把新
  app_key 覆盖回去。
- **路由**（`host/bdy/bdy-netdisk-routes.ts`，仅 loopback）：

| 端点                                 | 行为                                                                                                              |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `GET /tree/netdisk/status?location=` | 账号状态读配置文件（**不调 RPC**，避免为无项目的设置页创建 `.bdynd/`）；有项目时附带 `sync`（远端路径、待上传数） |
| `POST /tree/netdisk/credentials`     | `{appKey,secretKey}` → 保存 → 回脱敏状态                                                                          |
| `POST /tree/netdisk/auth/begin`      | 预检凭据后向百度申请设备码，返回二维码字段                                                                        |
| `POST /tree/netdisk/auth/poll`       | `{deviceCode,location?}` → `state: pending/slow_down/expired/denied/done`                                         |
| `GET /tree/netdisk/projects`         | `{location?}` → 网盘里的项目列表（名称、`projectId` 短号、分支、是否已绑定），无本地项目也能用                    |
| `POST /tree/netdisk/bind`            | `{location,projectId?/remoteRoot?,name?}` → 绑定项目身份（旧仓库补建 `project.json`）                             |
| `POST /tree/netdisk/pull`            | `{location,dryRun?}` → 下拉：每分支 `new/fast_forward/up_to_date/diverged` + 新增节点数                           |
| `POST /tree/netdisk/verify`          | `{location}` → 只读对比，逐分支 `synced/ahead/behind/diverged/local_only/remote_only`                             |
| `POST /tree/netdisk/sync`            | `{location}` → 立刻补传待上传队列（与重试调度器同一条路径）                                                       |

- **等待不是错误**：百度把「还没确认」放在 RPC 错误串里（`oauth error
authorization_pending`）。宿主把 pending / slow_down / expired / denied 映射成 200 +
  `state`，只有真正的失败（HTTP 5xx、凭据缺失）才 400——web 端把所有错误都当 pending
  的写法在这里被纠正。
- **`slow_down`** 会把轮询间隔再放宽 5 秒；到期（`expiresIn`）或拒绝后 store 停止计时。
- **超时自愈**：Go 侧没有 HTTP 客户端超时，且每个 RPC 持进程级互斥锁。netdisk 调用
  超时会让宿主 `stopAndWait()` 杀掉卡住的子进程并重拉（下一次调用自动恢复），时间线
  不受影响，只会在同一瞬间的树操作上短暂失败。
- **登录不需要项目**：`status` 在没有本地项目时回 `needsProject:true`，只展示账号状态；
  poll 不带 `root` 时只保存 token，带 `root` 时顺带重放该项目的暂存上传队列。
- 二维码图片只接受 `https` 的 `qrcodeUrl`；加载失败时面板退回「打开授权页 + 授权码」。

## 网盘项目同步（项目对齐 / 分支存储 / 下拉）

网盘不只是本地仓库的副本出口：每个项目根带一份**稳定身份**，分支以索引完整发布，换机器
后可以绑定同一项目并拉回全部节点。入口集中在「设置 → 百度网盘 → 项目同步」。

### 远端布局

`<AppRoot>/nd/repos/<目录名>/`（`AppRoot` 默认 `/apps/baiduyunStorage`；用户在网盘里看到的是
`/我的应用数据/baiduyunStorage`）：

| 路径                            | 内容                                                                                                                           |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `project.json`                  | 项目身份：`projectId`（uuid）、显示名、创建时间、默认分支、`minReader`。目录名只作展示，不承担身份。                           |
| `archives/node-<id>.block`      | 快照块。块头带节点/父/分支/序号/作者/时间；`.bdynd/meta/node` op 携带提交说明与 kind，`.bdynd/meta/git-anchor` 携带 Git 锚点。 |
| `objects/sha256/<xx>/<id>`      | 内容寻址对象；恢复时按需下载，下拉不预取。                                                                                     |
| `timelines/b-<branchFile>.json` | 单分支完整索引：该 ref 的全部节点、父链、说明、块 SHA/大小。                                                                   |
| `timelines/branches.json`       | 项目级分支 tip 列表；项目列表用它显示分支数与更新时间。                                                                        |
| `refs/heads/<branchFile>.json`  | 分支发布点（最后写入）。兼容旧读者的 `refs/HEAD` 仍会上传，但下拉不依赖它。                                                    |

`branchFile` 把分支名编码成一个扁平文件名：保留 `[A-Za-z0-9._-]`，其余字节写成 `%XX`
（`git/main` → `git%2Fmain`），超过 160 字符改用 `h-<sha256 前 16 位>`。这修掉了旧实现里
`git/<branch>` 的 ref 因父目录不存在而永远上传失败的问题。索引文件带 `schema` 与
`sha256:` 校验和；ref 兼容旧的 `{node_id, updated_at_ms}`。

### 项目对齐（安全优先）

- 首次上传时远端无任何数据 → 生成 `project.json`，并把 `projectId` / `projectName` 写进本地
  `.bdynd/config.json`。
- 两边 `projectId` 一致 → 正常同步。
- 远端已有数据但本地未绑定（或 ID 不同）→ **拒绝上传**，提示在设置里显式绑定，绝不自动吞并
  别人的历史。
- 远端有历史数据但没有 `project.json` → 只有显式绑定才补建身份（报告 `adopted:true`）。
- 绑定后目录改名也不会脱钩；同名目录也不再互相串仓。

### 上传顺序与重试

一个待上传项按 `node block → content objects → 分支索引 → 分支 ref → HEAD` 发布：ref 是
发布点，索引先于 ref，保证「看得到 ref 就能重建整条分支」。失败写
`sync_pending.next_retry_ms`，bdy-core 进程内的重试调度器（`BDY_SYNC_RETRY_MS`，默认 30s，
`0` 关闭）串行补传；设置里的「立即同步」走同一路径。多设备不再因全局 HEAD 互相覆盖：分支
以 `refs/heads/*` 为准。

### 下拉（补齐并保留双方）

`netdisk.pull` 只改本地 `refs` 与时间线索引，不动工作区文件：

- 本地没有该分支 → 导入缺失节点并建 ref（`new`）。
- 本地 tip 是远端祖先 → 导入并前移（`fast_forward`）；相等 → `up_to_date`。
- 双方分叉 → **不动原分支**，远端独有节点导入到 `pull/<branch>-<hash8>`（重名加 `-2`…），
  报告 `diverged` + `keptAs`。
- 本地独有分支 → 忽略，绝不删除。
- 导入按 `node_id` 幂等（`INSERT OR IGNORE`）；块先下到 `pending/`、校验 SHA 后 rename。
  旧块没有说明 op 时用索引条目补齐。

RPC 在 `cmd/bdy-core/main.go` 的 switch 里：`netdisk.projects / bind / pull / verify`。
`netdisk.status` 额外返回 `project:{projectId,name,bound}`（只读本地 config，不走网络）。
`netdisk.pull` 幂等，超时不回收子进程（10 分钟预算）；其余读调用超时会回收子进程。

## 环境变量

| 变量                         | 说明                                                                             | 默认                 |
| ---------------------------- | -------------------------------------------------------------------------------- | -------------------- |
| `TUI_CONFIG_DIR`             | 用户级配置目录                                                                   | `~/.waw/tui`         |
| `WAW_LLM_*`                  | LLM 配置（见上，7 个）                                                           | —                    |
| `WAW_WS_ROOT`                | shell 工作区根（缺省进程 cwd）                                                   | 进程 cwd             |
| `WAW_TUI_SKILLS_DIR`         | 技能书目录（`skill::read` / prompt 索引都读它）                                  | `<configDir>/skills` |
| `WAW_TUI_BUILTIN_SKILLS_DIR` | 内置书的**源**目录（测试 / 打包时覆盖包内 `tui/skills`）                         | 包根 `skills/`       |
| `WAW_TUI_HOST_PORT`          | `pnpm --filter @waw/tui host` 的端口                                             | `5191`               |
| `WAW_TUI_THEME`              | 配色变体 `dark`/`light`；`auto`（或不设）启动时查 OSC 11 判定                    | `auto`               |
| `WAW_SHELL_EXECUTABLE`       | 指定 shell：名字（`pwsh`/`cmd`/`bash`/`sh`/`zsh`）或绝对路径；**两个平台都生效** | 平台默认             |
| `WAW_PWSH_PATH`              | 仅 Windows：指定 pwsh 可执行路径（排空 PATH 依赖场景）                           | PATH 解析            |
| `WAW_TUI_REMOTE_HUB_TOKEN`   | 远端控制面的 bearer token；未设置时 `/remote/agents/*` 只接受 loopback           | —                    |
| `WAW_TASK_FOREGROUND_MS`     | `shell::exec` 的前台预算毫秒（`config.json` 的 `tasks.foregroundMs` 次之）       | `120000`             |
| `WAW_TASK_MAX_MS`            | 单个后台任务的最长生命（超过即杀，记 `failed(timeout)`）                         | `1800000`            |

> ⚠️ 旧文档列的 `TUI_LOG_FILE` / `WAW_SHELL_POLICY` / 其余 `LOG_*` **在当前 `config/index.ts` 中不存在**（`TUI_LOG_FILE` 与 `WAW_SHELL_POLICY` grep 命中为零），尚未确认是随推倒重建一并移除还是待恢复——**以代码为准**。

## 模块边界

```
tui/src/
  cli.tsx       入口：render(<App/>, {exitOnCtrlC:false}) → 隐藏原生光标 → enableMouse()
                → 退出钩子恢复光标/鼠标（SIGINT/SIGTERM 共用 cleanup）
  app.tsx       装配中枢：reducer（dispatch）+ feed 订阅 + 全局键盘路由 + 帧布局
                （useTerminalSize → reserved → fitStream → 三段渲染），唯一 owner
  config/       env + config.json → AppConfig（单职责：解析+默认值）；session-config.ts
  agent/        agent 内核（fork 自 agent-service@8cce5c34，独立演进）：
    composition.ts  createComposition：registry + 5 内置工具注册 + LLM 解析 + runner 装配
    runner.ts       runAgent 主循环：LLM 流 → 工具调用 → HITL → 回喂 → 按 finish 终止或续跑（async generator）
    action-queue.ts 每 run 排队：每轮起始 dequeue 连续消息合并 + 注入 P1/P2/P3 优先级指引
    llm.ts          resolveLlm（config.json + WAW_LLM_* env）→ @waw/llm-compat 透传
    llm-unconfigured.ts 无 apiKey：resolveLlm 返回一个首次迭代即抛错、带修 Key 指引的 provider
    approval.ts     HITL 审批 gate（shell 黑名单 SHELL_APPROVAL_REQUIRED → hitl 事件）
    shell-target.ts 平台判定的唯一来源：shell 名 → { executable, argv, flavor }（纯函数）
    shell-policy.ts shell 黑名单/围栏策略（按 flavor 分表，策略与执行分离，可单测）
    shell-output.ts 命令输出解码（CLIXML 解包 / ANSI 剥离 / 首尾保留截断，纯函数）
    context.ts      上下文管理（token 估算/工具正文截断/压缩报告，contextTokens 预算）
    context-summary.ts 模型摘要 + 抽取式兜底 + 安全切分（跨 run 压缩，见「已知边界」）
    system-prompt.ts CLI 身份 + 工具铁律 + AGENTS.md reminder
    agents-md.ts    AGENTS.md/CLAUDE.md 向上收集（到 .git 停）
    run-shell.ts    子进程执行（pwsh -EncodedCommand / POSIX -c，进程组树杀，截断）
    tool-registry.ts ToolRegistry：register(def, handler)，即 CLI 插件/工具扩展点
    tool-executor.ts ToolExecutor：执行已注册工具并回喂结果
    tool-surface.ts  RunToolSurface：对模型的广告面（内置始终完整 schema）
    tool-note.ts    取一个「最有描述性」的参数作为工具行第二行（命令/路径），非整个 payload
    snapshot.ts     coalesceBlocks：写盘前把逐 delta 块合并，避免一次回答落成几十行
    types.ts        RunParams / ToolDefinition / CallToolResult / PendingHitl / TurnSnapshot
    tools/          5 内置工具：shell::exec / fs::read_file / fs::write_file / misc::echo / misc::ask_human
  feed/         内核→UI 事件层：
    events.ts       AgentEvent 判别联合（唯一契约，加事件先扩这里）
    feed.ts         Feed 接口（subscribe/run/queue/respond/cancel）+ kernelFeed 工厂
    mapper.ts       mapAgentEvent：AgentEvent → reducer 动作 / PluginHost 调用（纯函数）
    HitlPrompt.tsx  HITL 审批弹层
  ui-state/     model.ts 数据模型 + reducer.ts（AppState/AppAction，UI 状态唯一所有者）
  slash/        commands.ts 注册表 + index.ts 解析/过滤/补全（纯模块，无 React 无状态）
  input/        keys.ts（KeyEvent 归一化 + 全局键路由优先级）、TextInput.tsx、palette.tsx
  stream/       Stream.tsx（渲染 + fitStream 行预算裁剪）、annotate.ts（markdown 结构→
                带色前缀/片段；**围栏分支先于任何 markdown 规则**，内部文本走 syntax）、
                syntax.ts + syntax-keywords.ts（围栏代码着色：6 语言关键词/注释/引号表，
                认不出的语言不着色）、tone.ts（Tone→颜色唯一映射 + ALL_TONES）、
                tool-row.ts（命令行分段 + 输出上限/折叠计数）、leading.ts（行距策略）、
                rhythm.ts（块间距策略：同批 0 / 同轮换视角 1 / 换轮 3，归后块所有）、
                body-text.ts（**整块正文的唯一归一化入口** `bodyText`——渲染与行预算都走它；
                markdown 归一化是「整篇文档级」变换，**不可逐 delta 施加**，见该文件注释）、
                tool-icon.ts、EmptyState.tsx
  shell/        TopBar / StatusBar / menu.ts / topbar-layout.ts
                （planTopbar 是顶栏宽度与预留行数的唯一来源）/ fit-left.ts
  panes/        panes.tsx（中心容器）、ToolsShelf.tsx
  app/          AppOverlay.tsx（全屏覆盖层的组合根）、SessionPicker.tsx（`/resume` 列表）、
                shell-actions.ts、use-plugin-boot.ts
  core/         模块系统（pipeline-names / chain / registry / connectors / bootstrap / module）
  plugin/       插件宿主：host.ts（插件运行时接口）、api.ts（插件拿到的那份 API）、
                loader.ts（启动时扫 <configDir>/plugins/*.plugin.mjs）、registry.ts（uiId→render）、
                model.ts、server-draft.ts（`a` 的一行式声明语法）、help.ts（插件契约文本）、
                Overlay.tsx、PluginRegistry.tsx、Lifecycle.tsx
  plugins/      bundled 机制（plan / goal / pursuit / spec / workflow / memory / hooks /
                tasks / scheduler / remote / title / present / attachment / observability）
  plugin-hub/   插件生态本体（自包含，不 import agent/）：hub.ts（唯一门面：search/load/call
                + 增删改查 + startAutoLoad）、mcp-client.ts / transports.ts / sdk-transports.ts
                （MCP 的传输与工具枚举；SDK `Client` 在 `agent/composition.ts` 创建）、
                registry.ts（工具目录）、store.ts（plugins.json）、types.ts
  layout/       frame-budget.ts（固定区行数预算：顶栏/状态栏/输入/调色板/审批弹层）
                plan-panes.ts（行宽预算：中间列 vs 停靠面板，窄终端下先压缩再撤掉面板）
  isolated/     layout-model.ts（布局引擎纯状态机，无 Ink 依赖，可独立单测）
  store/        layout-store.ts（布局持久化）
  local/        history.ts：会话 JSONL 存取（save/list/load）+ 标题派生（纯逻辑）
                session-scope.ts：workspaceRoot 规范化与「当前目录/其他/未知」判定
  lib/          terminal-size.ts（useTerminalSize，择 getWindowSize）、mouse.ts（SGR 滚轮）、
                ea-width.ts（CJK 宽度）、format.ts、build-info.ts、useClock.ts、
                normalize-markdown.ts / tool-output-sanitize.ts（自包含拷贝，见 CLAUDE.md）
  theme.ts      两套配色（dark / light，活绑定 + setThemeMode）+ 等宽字形表 glyph
  lib/terminal-theme.ts  OSC 11 背景查询与亮度判定（命令行参数/配置优先）
tui/test/       渲染与集成测试（app.render / components / stream / hitl-prompt / mapper …）
tui/src/**/*.test.ts  逻辑共址单测（reducer / keys / feed / agent/* / config/*）
```

### 内置工具面（共享包，HEAD 共 121 个，下表为核心示例）

| 工具              | 说明                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------ |
| `shell::exec`     | 执行所选 shell（平台默认 pwsh / sh；黑名单→HITL 审批；cwd 强制落工作区根）           |
| `fs::read_file`   | 读工作区内文件（路径围栏 resolvePathAgainstRoots）                                   |
| `fs::write_file`  | 写文件（默认创建父目录；围栏同上）                                                   |
| `misc::echo`      | 原样回显（怀疑工具链路不通时做一次无副作用往返；PTY 用例与测试假模型用它验证工具行） |
| `misc::ask_human` | 向用户提问（HITL，runner 拦截为 hitl 事件）                                          |
| `tool::search`    | 外部工具简报（插件 / MCP 的工具，按关键词）                                          |
| `tool::load`      | 载入某个外部工具的完整 schema 并准入本次运行                                         |
| `plugin::help`    | 插件生态的接入契约与最小骨架（与 `/plugins` 的 `h` 同一份文本）                      |
| `skill::read`     | 读已安装技能书（内置 / GitHub / ClawHub），默认读 `SKILL.md`                         |

**一个包，两个宿主**：CLI 与 desktop 注册**同一份**内置工具包（`tui/src/agent/tools/desktop/register.ts`），
只差宿主能不能承载某个**表面**。表面由端口是否存在表达（`DesktopToolPorts.report/suggest` 可选），而不是
一个让工具包分支的 mode 字符串：

| 宿主    | 注册 | `tools[]` | 缺席                                                                                             |
| ------- | ---- | --------- | ------------------------------------------------------------------------------------------------ |
| CLI     | 115  | 51        | `ui::present` `ui::report` `ui::suggest` `cmd::task` `misc::remote_agent_daemon` `host::restart` |
| desktop | 121  | 55        | —                                                                                                |

两个宿主都启用**按需广告**（`ToolDisclosure`）：常驻核心是执行/文件/HITL/工作区/网络/search+load/skill/
design tree/plan/goal/subagent/memory/会话上下文检索 `session::search_context`/标题；其余包（spec/workflow/bdy/sandbox/
plugin/code/github/scheduler/llm/browser_use 等，以及工程树等条件包）只注册不广告，走与插件/MCP **同一条**
`tool::search` → `tool::load` 流程：search 只给
brief，load 返回完整 schema 并按会话准入，加载后与核心工具同权；广告期（`toOpenAiTools`）与执行期
（`ToolExecutor`）都会拒绝未加载的按需工具。策略在 `tui/src/agent/tools/desktop/on-demand-policy.ts`，新增内置
工具默认按需。**六个宿主表面工具**列在 `desktop-tool-names.ts` 的 `HOST_SURFACE_TOOLS`，注册断言会跳过它们。
当前 HEAD 的工具目录以 `tui/test/fixtures/tool-catalog.snapshot.json`（快照测试）为权威（121 个）；改动工具定义需显式更新该 fixture。

系统提示的规则按**表面**注入而不是按 mode（`system-prompt.ts` 的 `surfacesOf`）：没有任务注册表的宿主拿到
「把等待留在一次 shell 调用里」而不是「挂后台用 `cmd::task`」；`TASK_CHAIN_ROUTER_RULES` 同样按
`renderTaskChainRouter({tasks})` 渲染，从 orchestrate 行里去掉 `cmd::task`。`toolBlacklist` 两个宿主都生效
（以前只有 desktop 把黑名单给 executor，CLI 配了不生效）。

宿主 `GET /tools` 的每条 inventory 除 `desc` 外还带 `usage`（definition 里「用法」的原文，没有就不带）；桌面设置
「工具与权限」用它做「内置指导 Skill」的缺漏审计。

**工具指导可在设置里就地改写**：`description + "\n\n用法：" + usage` 只在 `tui/src/agent/tool-guidance.ts` 的 `toolDescription()` 一处拼装，`ToolRegistry.toOpenAiTools` 与 `RunToolSurface.toWire` 都经过它——所以覆盖层不需要第二个落点。用户的改写存 `<configDir>/tool-guidance.json`（默认 `~/.waw/tui/`，形状 `{version:1, usage:{[name]:text}}`，整文件 tmp+rename，解析失败先隔离成 `.corrupt-<ts>` 再回默认），由 `tool-guidance-store.ts` 在 `kernelFeed` 初始化时同步读入；只对内置工具（`!source || source==='builtin'`）生效，同名 MCP/插件工具不会继承。覆盖后 `GET /tools` 的行额外带 `usageDefault`（definition 原值）与 `overridden:true`，编辑面板据此显示「已改 / 恢复默认」。写接口仅 loopback：`POST /tool-guidance {name,usage}`（`usage` 空白 = 删除覆盖，>4000 字符 400）与 `POST /tool-guidance/polish {name?,text}`（**把草稿发给当前默认模型**重写，只回填草稿不保存；无 Key 409 `no_api_key`，上游失败 502，25s 超时 504）。保存后**下一轮** run 的 `tools[].function.description` 才变，本轮已广告的 schema 不变。

**插件/扩展接口**：两条路。① **工具**：`composition.registry.register(def, handler)`（`ToolRegistry` 即扩展点），对模型可见的广告面由 `RunToolSurface` 控制（内置工具始终完整 schema）；外部的走 `plugin-hub/`，模型经 `tool::search` → `tool::load` 取用。② **UI**：`tui/src/plugin/`，插件模块经 `api.mount()` 挂 `panel`/`topbar`/`overlay` 并自报生命周期，宿主只按报告渲染；加载器与 API 见「插件」一节。

## 跨平台 shell（Windows pwsh / Linux POSIX）

`shell::exec` 的平台判定**只有一处**：`agent/shell-target.ts` 的 `resolveShellTarget()`。
它把 shell 名字解析成 `{ name, executable, argv, flavor }`（`flavor` 为 `pwsh` | `posix`），
其余所有地方——执行、黑白名单、系统提示、工具 description、审批弹窗、`/config` 面板——
都向它取答案，不再各自 `process.platform === 'win32'`。

> 之所以收敛到一处：这些判断原本散在 5 个文件里，彼此并不一致。面板提供的 shell 开关在
> Linux 上只经 `isWin` 短路、**根本不起作用**（`runShell` 的 POSIX 分支走
> `spawn(cmd, { shell: true })`，Node 固定用 `/bin/sh`），而系统提示又对 Linux 上的模型
> 说「Windows + pwsh 7+」——模型据此写 PowerShell，每条命令都失败。

**Windows（flavor = pwsh）**，与 agent-service 同源（fork 前是 `be1d8d30` 批次 A-D，fork 后独立维护）：

- argv 直启 pwsh（`-NoProfile -NoLogo -NonInteractive -EncodedCommand`，UTF-16LE Base64——无引号歧义/注入面），`windowsHide` 不弹窗。
- `WAW_SHELL_EXECUTABLE` / `WAW_PWSH_PATH` 可覆盖；cmd 兜底分支（`/d /s /c`）。
- 脚本前导：`[Console]::OutputEncoding=UTF8`（防中文 GBK 乱码）+ `$ErrorActionPreference='Stop'` + `exit $LASTEXITCODE`（退出码保真）。
- 超时/中断树杀 `taskkill /PID <pid> /T /F`（先于 child.kill，防孙进程持有管道死锁）。
- shell 黑名单 = `config.json` 的 `shellPolicy.blacklist`（默认空；只能改 `config.json`，`/config` 面板没有这一项）+ 内置结构规则（见「两平台共同」；`defaultBlacklistFor('pwsh')` 只是给用户参考的一份 Windows + POSIX 规则表）。
- 失败命令的 stderr 是 `#< CLIXML` 序列化文档，由 `shell-output.ts` 解开（见「已知边界」）。

**Linux / macOS（flavor = posix）**：

- argv 直启所选 shell（`-c <命令>`），`detached: true` 独立进程组；默认 `sh`（一定存在），
  `/config` 面板可在 `sh` → `bash` → `zsh` 之间循环，也可写绝对路径。
- `WAW_SHELL_EXECUTABLE` 生效——这正是它以前失效的地方。解析按**每次调用**进行，
  所以面板改完对**下一次工具调用**即刻生效（无需重开 run）。
- 超时/中断 `process.kill(-pid, SIGTERM)` 整组杀，500ms 后 `SIGKILL` 补刀（孤儿进程持有
  管道会让 `close` 永不触发、Promise 挂死）。
- shell 黑名单 = `config.json` 的 `shellPolicy.blacklist`（同上，默认空，`/config` 面板没有这一项）+ 内置结构规则；
  `defaultBlacklistFor('posix')` 里的规则表（`sudo`/`doas`/`mkfs`/`dd if=`+`dd of=`/
  `rm -rf|fr|r|R`/`shutdown`/`reboot`/`poweroff`/`halt`/`init 0|6`/`history -c`/fork bomb）
  **不含** Windows 规则——`del`/`diskpart` 在 POSIX 只是普通词，列了也永不命中，只会让
  清单看起来比实际更长。
- glob 匹配**大小写敏感**（Windows 侧不敏感）：`RM -RF /` 对 POSIX shell 是与 `rm -rf /`
  不同的词，大小写折叠只会放宽到拦住 shell 自己本来就会拒绝的东西。

**两平台共同**：

- 工具 description 与系统提示注入**当前生效的 shell**（`shellHint()` / `platformName()`）
  及对应语法示例——模型据此决定写 PowerShell 还是 POSIX 语法。
- 审批弹窗报真正会执行这条命令的 shell（原先 Linux 上写 dead 的 `bash`，实际是 `/bin/sh`）。
- `isWatchCommand` 按 flavor 取超时名单：POSIX 认 `tail -f`/`watch`/`journalctl -f`，
  pwsh 认 `Get-Content -Wait`/`Wait-Process`。此前只认前者，pwsh 下 `Get-Content -Wait`
  会占满整个 30s 默认超时。
- **内置结构规则** `matchBuiltinDestructiveRule`（`shell-policy.ts`）：整行 glob 表达不了
  「参数出现在任意位置」，所以按每段命令（`;` / `&&` / `||` / `|` / 换行切开）的**第一个词**
  判定——`Remove-Item`/`ri`/`rm`/`rd`/`rmdir`/`del`/`erase` 带递归参数（`-r`…`-Recurse`、
  `/s`，`rm` 另认 `-rf`/`--recursive`）、磁盘类 `Format-Volume`/`Clear-Disk`/`Initialize-Disk`/
  `Remove-Partition`、`takeown`；`cmd /c|/k …`、`pwsh -Command|-c …`、`bash -c / -lc / -ec …`
  这类包装先剥掉，里面那段**再切一次段**（`-Command "cd x; Remove-Item -Recurse C:\tmp"`
  的尾巴也算）。规则族按**宿主平台**取（Windows 上 cmd/Git Bash 一样认 `del`/`rd`），
  不随 `/config` 选的 shell 变。只认词首，`git rm -r --cached .`、`echo del /s /q x` 不误伤。
  命中记作 `builtin:*`，与黑名单走同一条 HITL 越权路径；**不受** `shellPolicy.blacklist`
  是否为空影响。
- `shell::exec` 的 `cwd` 参数解析失败时**返回错误**而不是静默回落工作区根——静默换目录
  会让命令成功、模型以为跑在它要的目录里，之后推导的每条路径都错一层。

## 测试（三条轨）

| 轨           | 命令                              | 覆盖                                                                                                  |
| ------------ | --------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 逻辑共址单测 | `pnpm --filter @waw/tui test`     | `src/**/*.test.ts` + `test/**`（reducer / keys / feed / agent / 组件渲染）——**CI 门槛跑的就是这一条** |
| PTY 集成测试 | `pnpm --filter @waw/tui test:pty` | `test/pty/**`：真 `node-pty` 里跑 `dist/cli.js`，按键 → 屏幕（脚本自带 `pnpm build`）                 |

`test/pty/` 为什么单开一条轨：它依赖 `node-pty`（原生模块，要编译），不能压进 CI 的必备门槛。
它测的是**进程渲染出来的屏幕**，而不是 React 树——`ink-testing-library` 用假 stdout 跑测试，看不到
`cli.tsx` 的启动引导（隐藏光标 `\x1b[?25l`、鼠标上报）、Ink 的 raw-mode stdin、按键解析、
以及 SIGWINCH 重排；至今抓到的缺陷**全部**住在这些地方（例如 Ink 不把 CR 从合并读取里拆出来，
见 `src/input/keys.ts` 的 `chunkToKeyEvents`）。

断言读的是**屏幕网格**而不是字节流：`test/pty/screen.ts` 是自包含的 VT 仿真器（重放 Ink 发出的
那个子集 + 宽字形占 2 格 + mode 2026 同步刷新），`session.ts` 是驱动器（沙箱化 `TUI_CONFIG_DIR`、
写入指向本机假端点的 `config.json`、删除 `WAW_LLM_API_KEY`，保证走 `fake-llm.ts` 的脚本化 SSE 而
绝不碰真模型）。这个测量工具自身的单测
`test/screen.test.ts` **刻意留在快轨**——量错了的尺子必须由人人都会跑的门槛来校验。

## 已知边界（v1）

- 内置工具面：CLI 注册 115 个（= 共享包的 121 减去 6 个宿主表面工具），其中 51 个常驻在 `tools[]`，
  其余走 `tool::search` → `tool::load`。`plugin-hub/` 支持 MCP stdio 与 http/sse 三种传输，`file` 传输即技能书
  （`SKILL.md`，只读不提供工具，用户改过的正文从 `.edited/` 读）。npm 市场安装与从 claude mcpServers /
  codex TOML 的**导入器**（`origin: 'import'`）已有客户端入口，但没有独立的 npm registry 搜索。
- 仍有一个**空壳**（可用但总是诚实拒绝，不会假成功）：`sandbox::e2b`（有 `E2B_API_KEY` 也不执行，
  需内嵌 SDK）。已补实的两项：`bdy::*` 六个网盘工具走宿主 bdy-core 子进程（`agent/tools/desktop/bdy.ts`
  - `host/bdy/bdy-netdisk-port.ts`）；`workspace::read_image` 接 vision OCR（`agent/ocr/`，配置
    `OCR_API_KEY` / `OCR_BASE_URL` / `OCR_MODEL`，固定 `enable_thinking:false`，输出被截断看
    `finishReason`）。远端绑定的会话里 `read_image` 仍走远端降级。详见
    [`docs/plans/2026-11-18-tui-desktop-parity-inventory.md`](plans/2026-11-18-tui-desktop-parity-inventory.md) §6.4。
- UI 插件的界面只出现在停靠面板 / 顶栏挂件 / overlay 三种槽位里，**不进对话正文**（StreamBlock 没有 plugin 类型）；插件输出的正文只有加载失败提示（meta 块）。
- MCP 服务器的 `pids` 列恒为空：SDK 把子进程句柄藏在 transport 私有字段里，hub 报 `pids: []` 而不是去戳私有 API。UI 插件自己 spawn 的子进程可以自己上报。
- **上下文压缩**（`agent/context-summary.ts` + `feed/feed.ts` + runner）已与 web agent 对齐：超过 `contextTokens × 阈值`（默认 85%）时，后台用当前模型生成 ≤10k tokens 摘要，**不阻塞本轮**；下一轮以「`[上下文压缩]` 摘要 + 最近消息」继续。摘要失败回落抽取式摘要（**没有超时**：`consumeSummary` 会等摘要落地或 run 被 abort，宁可多等也不发一个即将溢出的上下文）；上下文到窗口 **90%** 时 runner 在 run 内同步压缩并继续本轮（每 run 最多 3 次，降幅 <5% 停手）。**开轮即超硬上限的回合不启动后台摘要**（`startSummary` 用与 runner 同源的原始估计判定）：那一轮的同步折叠必然把刚启动的摘要作废，启动它只会点亮一个永远落不了地的 `compressing` 并发出一个毫秒级被掐的请求。**保留规则**（2026-11-12 起，见 [`docs/plans/2026-11-12-tui-compaction-quality.md`](plans/2026-11-12-tui-compaction-quality.md)）：两条路径都保留工具调用参数与工具结果的**头尾两端**（命令、路径、报错原文都在这里），抽取兜底按 **token 预算**（窗口 10%）而不是固定 40 行，**上一轮摘要原文透传**（不再截成一行 160 字符），所有预算按 `estimateTokens` 折算（中文 1 字符 ≈ 1 token，按字符算会放大 4 倍），硬上限推进切分时把跨过的那段折进摘要而不是静默丢弃。`compaction` 模块关闭时全部停用；无 key 的会话（`compactionMode` 由 `apiKey` 推导）没有可用的摘要模型，只走同步抽取式。压缩提示带 `metaKind:'compaction'` 并写出前后 token 数（压缩是唯一会删信息的行为，不能静默）。ctx 计量为 char/4 估计，非供应商精确 usage。
- **跨提交有对话记忆**：`state.history` 在同一会话内跨提交复用（`feed/api-run.ts` 的 `messages = state.history`），`/resume` 后模型也能看到完整历史；多轮对话因此不限于单次 run。并行子会话与主会话的上下文互相隔离，只通过有界总结归并。
- **有附件上传**：`RunOptions.attachmentIds` → `local/attachments.ts`（内容寻址存储、按哈希去重），host 提供 `POST/GET /attachments`，`StreamBlock.user.attachments` 负责渲染；`inputEnrich` 阶段可把附件内容并入本轮输入。
- **复制/选区**：滚轮走 SGR 鼠标上报（1000+1006），**上报期间终端不再自行拖选**——需按住 **Shift** 选择复制（Windows Terminal 等通行做法）；退出时 `disableMouse()` 恢复。会话内容留在主屏 scrollback（非 alt 缓冲），全量历史另存 `~/.waw/tui/sessions/*.jsonl`（`/resume` 可回看）。
- **视口只保留 `fitStream` 裁剪范围内的块**：没有「200 块窗口外释放工具输出」的机制，也没有 `released` 标记（旧文档此条不成立）。完整历史在会话 JSONL，回看靠 `/resume`；内存里的旧块不会自动释放正文，长会话的内存随块数增长。
- thinking 块**会**落盘（`coalesceBlocks` 合并后写入 `{b}` 行），resume 后以折叠窗口呈现、`Ctrl+E` 展开；工具输出折叠视图内不做独立 pager（`Ctrl+O` 展开或调宽终端）。
- 输入支持在光标处插入/删除（左右箭头移动光标、Backspace 删前一个字符），但没有 `Delete` 键、Home/End、输入历史、多行与 undo；极窄终端（<20 列）下顶栏右段/副标自动隐藏。
- 没有 API Key 时不会伪造回复：一次 run 以一条 `err` 元信息块结束（写明当前模型与去哪里填 Key），
  进程照常存活、会话历史照常落盘；填上 Key 后同一进程的下一轮即生效（Key 在每次解析 provider 时读取，不缓存标志）。
