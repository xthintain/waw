# TUI Agent 内核最小闭环 设计（Spec A）

> 状态：设计定稿，待评审。实现按此走 writing-plans 拆分。Spec B（插件生态）单独为文。

## 目标

把 `@waw/tui` 的 **stub 内核**（`localFeed()` 占位）替换为**真实 agent 内核**：直连 LLM、执行 5 个内置 pwsh 工具、HITL 审批、会话 JSONL 落盘。内核产出 `AgentEvent` 事件，经现有 `Feed` 接缝驱动板式 UI。**策略借鉴 webagent（agent-service）但不还原**——TUI 是独立 CLI、无后端。

## 背景与现状

- 前端已消费 `AgentEvent`/`Feed` 契约：`feed/events.ts`（`AgentEvent` 联合）、`feed/feed.ts`（`Feed` 接口 + `localFeed()` stub）、`feed/mapper.ts`（`mapAgentEvent`）、`feed/HitlPrompt.tsx`。`App` 经 `feed.subscribe(e => mapAgentEvent(...))` 单点消费。
- webagent 运行时（`services/agent-service`）可借鉴：runner async-generator 主循环、`ToolRegistry`/`ToolExecutor`、HITL approve（tool-marker→`detectToolApproval`→`retryCtx`）、pwsh `run-shell`、`@waw/llm-compat` wire 层。
- 目标架构见 `docs/tui.md`（`agent/` `local/` `config/` 等）。本 spec 实现其 **S1 子集**（内核最小闭环）；plugin-hub 归 Spec B、全屏 UI 归后续。

## 范围

**In scope：**

- `tui/src/agent/` 内核：`composition.ts`、`runner.ts`、`llm.ts`、`stub-llm.ts`、`approval.ts`、`system-prompt.ts`、`agents-md.ts`、`run-shell.ts`、`context.ts`、`tool-surface.ts`、`tool-registry.ts`、`tool-executor.ts`、`types.ts`、`tools/`（5 内置工具）。
- `tui/src/config/index.ts`（配置解析）。
- `tui/src/local/history.ts`（会话 JSONL + `/new` `/resume` `/clear` + 启动恢复最近会话）。
- `tui/src/feed/feed.ts` 改为工厂，返回真实内核；`localFeed()` 由内核内 `stub-llm` 承接（其 demo 职责移交 stub-llm）。
- 接入 `@waw/llm-compat` 作为依赖；内置工具 5 个。

**Out of scope（后续子项目）：** plugin-hub + `plugin::*` 元工具（Spec B）；全屏 UI（`state/` zustand + `ui/` viewport-lines/minimap/swaps）；工程树；plan/goal/workflow；webagent 的 MCP 市场/导入/搜索/卸载机制原样。

## 借鉴策略（不还原）

| webagent 机制   | webagent 实现                                       | **TUI 策略替代**                                                                                                                                          |
| --------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 上下文管理/压缩 | `context_stats` + `onContextLimit`(checkpoint 压缩) | `agent/context.ts`：char/4 估算 + `contextTokens` 窗口；超窗触发**压缩**（丢弃最老工具块输出正文 / 给模型发「总结上文」小请求并替换 / 截断），无 PG/Redis |
| 会话记忆        | `ConversationMemory`(L1/L2/PG)                      | `local/history.ts` 本地 JSONL，每轮全量重写                                                                                                               |
| 工具注册        | `ToolRegistry`(@Injectable) + `RunToolSurface`      | 非 DI：`tool-registry.ts`(map+register/list/toOpenAiTools) + `tool-surface.ts`(`advertise`/`isAdvertised`/`toOpenAiTools`)                                |
| LLM 解析        | `LlmHubService`(DB 存 profile)                      | `config/index.ts`(env 优先+config.json 兜底) → `agent/llm.ts` 直接透传 `@waw/llm-compat`，无 DB                                                           |
| HITL 审批       | tool-marker → `detectToolApproval` → `retryCtx`     | `agent/approval.ts` 同策略；唯一差异：`respond` 走 `Feed` 接口而非 WS                                                                                     |
| 中断/订阅       | `AbortController` signal                            | 同策略；TUI 用 `Feed.cancel()` 驱动，且**不**永久断开订阅（修正 `localFeed.cancel` 的遗留问题）                                                           |
| 插队            | `action-queue`（运行中合并重发）                    | **本 spec 不含**（后续）；S1 运行中输入暂不入队，或仅记录忽略                                                                                             |

## 组件边界

```
tui/src/
  app.tsx                 装配：useReducer + feed.subscribe(mapper) + 键位。feed 改为 kernelFeed(loadConfig())
  feed/
    events.ts             AgentEvent 契约（现有，不动）
    feed.ts               ★ 改为工厂：loadConfig() → kernelFeed(cfg)；无 apiKey 内部降级。删除 localFeed
    mapper.ts             mapAgentEvent（现有，不动）
    HitlPrompt.tsx        （现有，不动）
  config/
    index.ts              ★ loadConfig：env(WAW_LLM_*) 覆盖 config.json(~/.waw/tui/config.json)；解析默认值
  agent/                  ★ 内核（新增）
    types.ts              内部类型：ToolDefinition/ToolHandler/CallToolResult/ToolContext/RunParams/LlmMessage/LlmStreamItem/OpenAiTool/PendingHitl
    llm.ts                resolveLlm(cfg) → LlmProvider{stream(messages,signal,tools?,opts?): AsyncIterable<LlmStreamItem>}
    stub-llm.ts           无 apiKey 降级：返回一个 echo 工具循环的 LlmProvider（demo 兜底）
    tool-registry.ts      ToolRegistry：register/get/list/toOpenAiTools
    tool-surface.ts       RunToolSurface：advertise/isAdvertised/isDisabled/toOpenAiTools
    tool-executor.ts      ToolExecutor.call(name,args,ctx)：surface.isDisabled 检查 + raceWithAbort + code-guard
    run-shell.ts          runShell(opts)：pwsh EncodedCommand/UTF-16LE/taskkill 树杀/超时/截断
    approval.ts           SHELL_APPROVAL_REQUIRED payload → detectToolApproval → ToolApprovalRequest；deny text
    runner.ts             runAgent(params): AsyncIterable<AgentEvent>（async generator 主循环）
    composition.ts        createComposition(config)：registry + 5 工具注册 + resolveLlm + surface + executor 装配；返回 createKernel()
    system-prompt.ts      CLI 身份 + 工具铁律 + AGENTS.md reminder
    agents-md.ts          向上收集 AGENTS.md/CLAUDE.md（到 .git 停）
    context.ts            estimateTokens(char/4) + shouldCompact + compact（超窗压缩策略）
    tools/                5 内置工具：shell-exec.ts fs-read-file.ts fs-write-file.ts echo.ts ask-human.ts
  local/
    history.ts            ★ 会话 JSONL：saveMeta/append/full rewrite + list + load(snapshot 恢复) + 标题提取
  （现有前端 shell/stream/panes/input/plugin/ui-state/store/lib/isolated/layout 不动）
```

### 各文件职责边界

- **`agent/runner.ts`** —— 唯一主循环。接收 `RunParams{prompt, signal, messages, tools(): OpenAiTool[], onHtl}`，`for await` 消耗 `llm.stream(...)`，`yield` `AgentEvent`：
  - `state('run')`（进入）、`block{kind:'user',text}`（用户消息）、`block{kind:'open',label:'agent'}`。
  - `item.type==='text'` → `block{kind:'text'}`；`item.type==='thinking'` → `block{kind:'thinking'}`；`item.type==='tool_call'` → 累积 `toolCalls[]`（逐个 `block{kind:'tool',status:'run'}`）。
  - 处理 `toolCalls`：对每个，先 `executor.call(...)`；若返回 `SHELL_APPROVAL_REQUIRED` marker → 走 `approval.ts` 生成 HITL → `yield {type:'hitl',...}` → `await onHtl(hitl)` → 同意（带 `retryCtx.bypassShellBlacklist` 重跑）/ 拒绝（`deniedApprovalResult`）。`ask_human` 同样拦截为 HITL。
  - 结果 → `block{kind:'tool',status:'done',output,duration}`（或 `status:'err'`）→ 回喂 `messages.push({role:'tool',...})`。
  - 结束：`block{kind:'close'}` + `state('done')`；`signal.aborted` → `state('err')` 或 `interrupted` 语义。
  - `metrics` 随 `run_started`/`context_stats` 发射（model/ctxUsed/reasoning，ctx 用 `context.ts` 估算）。
- **`agent/llm.ts`** —— 解析配置 → 构造 `LlmProvider`。用 `@waw/llm-compat` 的 wire context/适配器，或高层 facade（以 `@waw/llm-compat` 实际导出为准）。`reasoningEffort`/`temperature`/`systemPrompt` 传入。
- **`agent/run-shell.ts`** —— 与 agent-service 同源策略：argv 直启 pwsh（`-NoProfile -NoLogo -NonInteractive -EncodedCommand`，UTF-16LE Base64），`windowsHide`；`[Console]::OutputEncoding=UTF8` + `$ErrorActionPreference='Stop'` + `exit $LASTEXITCODE`；超时/中断 `taskkill /PID <pid> /T /F` 先于 `child.kill`；`maxOutputBytes` 截断；`WAW_SHELL_EXECUTABLE`/`WAW_PWSH_PATH` 覆盖；cmd 兜底。
- **`agent/context.ts`** —— `estimateTokens(text)=ceil(text.length/4)`；`shouldCompact(used,cap)`（水位 ≥60% 黄/≥85% 红，超 cap 压缩）；`compact(messages)` 策略：去掉最老 `role:'tool'` 的 `output` 正文（保留 note），或发「总结上文」小请求替换。
- **`config/index.ts`** —— `loadConfig({env, configDir})`：`WAW_LLM_*` 逐项覆盖 `config.json`；缺省 model `gpt-4o-mini`、wireFormat `openai_chat`、contextTokens `128000`、temperature `0.7`、reasoningEffort `off`；无 apiKey → `stub:true`。
- **`local/history.ts`** —— `~/.waw/tui/sessions/<id>.jsonl`：首行 meta（id/标题/createdAt/updatedAt/workspaceRoot/cmd），其后每行 1 条消息（`LlmMessage` 或 `SessionBlock` 快照）。`save(session)` 每轮全量重写；`list()` 按 updatedAt 倒序；`load(id)` 恢复快照（user/agent/tool 块，工具结果按 callId 封口）；`titleFrom(text)`=前 40 字符。slash：`/new`（新建并切换）、`/resume`（列/恢复）、`/clear`（清屏缓冲，不删文件）。

## 内核 ↔ 前端接口

`Feed` 形状不变（`feed/feed.ts`），但实现来源换成内核：

```ts
export function kernelFeed(cfg: AppConfig): Feed {
  const kernel = createComposition(cfg)   // registry+llm+surface+executor
  let controller: AbortController | null = null
  const subs = new Set<(e: AgentEvent) => void>()
  let pendingHtl: PendingHitl | null = null
  return {
    subscribe(cb) { subs.add(cb); return () => subs.delete(cb) },
    run(prompt) {
      controller = new AbortController()
      const params = { prompt, signal: controller.signal, messages: [], tools: kernel.surface.toOpenAiTools, onHtl: ... }
      ;(async () => {
        for await (const e of kernel.run(params)) subs.forEach((cb) => cb(e))
      })().catch((err) => subs.forEach((cb) => cb({ type: 'state', state: 'err' })))
    },
    respond(id, answer) { pendingHtl?.resolve(answer) },
    cancel() { controller?.abort() },   // 不清空 subs —— 修正 localFeed.cancel 遗留
  }
}
```

`run(prompt)` 发射 `state('run') → 用户块 → open → … → close → state('done')`；`respond` 解析 pending HITL；`cancel()` 仅中断 run，**不**断开订阅。

## 内置工具（5 个）

| 工具              | 说明                                                                            |
| ----------------- | ------------------------------------------------------------------------------- |
| `shell::exec`     | pwsh 原生执行；黑名单→HITL 审批；cwd 强制落工作区根（`WAW_WS_ROOT` 或进程 cwd） |
| `fs::read_file`   | 读工作区内文件（路径围栏 `resolvePathAgainstRoots`）                            |
| `fs::write_file`  | 写文件（默认创建父目录；围栏同上）                                              |
| `misc::echo`      | stub 演示用（真实模型下保留演示工具循环 UI）                                    |
| `misc::ask_human` | 向用户提问（HITL，runner 拦截为 `hitl` 事件）                                   |

路径围栏：`workspaceRoot` 为根，`path.relative`（非字符串前缀，兼容 Windows 反斜杠/大小写）判 `isPathInsideRoot`。

## 生命周期与错误

- 一次 `run` 以 `state('done')` 或 `state('err')` 收尾；下轮 `run` 重置。
- `cancel()`：`controller.abort()` → runner 内 `catch`/`aborted` 分支 → `state('err')`（必要时追加 `block{kind:'text'}` 说明），**不**清空订阅。
- `respond(id, answer)` 对未知 id 是 no-op（幂等）。
- 上下文超限：`context.ts` 检测 → 触发压缩 → 继续；若供应商自身报错，以 `state('err')` 结束。
- 工具输出截断至 `maxOutputBytes`，超长 `block{kind:'tool',output}` 截断并附 `⋯ truncated` 标记。

## 会话 JSONL 与 slash

- 落盘 `~/.waw/tui/sessions/<id>.jsonl`；`TUI_CONFIG_DIR` 可覆盖目录。
- 启动自动恢复**最近**一条会话并回显快照（user/agent/tool 块；thinking 不落盘不可恢复）。
- 标题 = 首条用户消息前 40 字符；`/resume` 按更新时间倒序列表。
- 退出语义：**退出即中断**——运行中 run 先 abort，已落盘进度不丢。

## 配置

`config/index.ts` 读 `~/.waw/tui/config.json` + `WAW_LLM_*` env（env 逐项覆盖）。字段见 `docs/tui.md`「LLM 配置」。无 apiKey → `stub:true`，`llm.ts` 返回 stub-llm。

## 测试

- **agent/llm.test.ts**：config→resolve；无 key→stub；reasoningEffort/temperature 透传（mock `@waw/llm-compat`）。
- **agent/run-shell.test.ts**：pwsh 执行（成功/失败/超时/截断），用临时脚本；win32 树杀分支（mock spawn）。
- **agent/tool-registry.test.ts** / **tool-surface.test.ts**：register/get/list/toOpenAiTools；advertise/isDisabled 逻辑。
- **agent/runner.test.ts**：stub-llm 驱动主循环——输入 prompt → 产出 `state('run')→用户块→open→text→close→state('done')` 序列；含 tool_call→tool_result；`ask_human`→hitl→respond→重跑；shell 审批 marker→hitl→同意/拒绝；`signal.aborted`→state('err')。
- **agent/approval.test.ts**：marker→`ToolApprovalRequest`；deny→denied 结果。
- **agent/context.test.ts**：estimateTokens/shouldCompact/compact。
- **local/history.test.ts**：JSONL 写/读/恢复快照/列表/titleFrom。
- **config/index.test.ts**：env 覆盖 config.json；缺省值；stub。
- **feed/feed.test.ts**（替换旧 stub 测试）：kernelFeed 发射序列；respond 解析 HITL；cancel 中断且订阅保留。
- **app.render.test.tsx**：现有插件/HITL 用例保持绿（feed 换成内核后由 stub-llm 驱动）。

## 影响面 / 冲突

- **不触碰** `feed/events.ts`、`feed/mapper.ts`、`feed/HitlPrompt.tsx`、`ui-state/*`、`plugin/*` 既有接口。
- `feed/feed.ts` 删 `localFeed()`，改为 `loadConfig()` + `kernelFeed()`；`app.tsx` 仅改 feed 来源（`import { kernelFeed }` 或保持 `localFeed` 名，取决实现）。
- 现 `test/feed.test.ts` 对 `localFeed` 的断言改对 `kernelFeed`/stub-llm 行为。
- 依赖新增：`@waw/llm-compat`。`config.json` 与 `WAW_LLM_*` 已在 `~/.waw/tui` 约定。

## 待实现（由 writing-plans 拆分）

1. `agent/types.ts`
2. `config/index.ts` + 单测
3. `agent/llm.ts` + `stub-llm.ts` + 单测（含 `@waw/llm-compat` 接入）
4. `agent/run-shell.ts` + 单测
5. `agent/tool-registry.ts` + `tool-surface.ts` + `tool-executor.ts` + 单测
6. `agent/approval.ts` + `agent/context.ts` + 单测
7. `agent/tools/`（5 工具）+ 单测
8. `agent/system-prompt.ts` + `agent/agents-md.ts`
9. `agent/runner.ts` + 全链单测
10. `agent/composition.ts` + `createComposition`
11. `local/history.ts` + slash 接线 + 单测
12. `feed/feed.ts` 改造（kernelFeed）+ 删 localFeed
13. `app.tsx`、`commands`/`menu` 接线（slash 持久化）
14. 全量验收 + docs/tui.md 更新
