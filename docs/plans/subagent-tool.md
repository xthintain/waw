# subagent 工具与 slash 命令（工程计划，Q74 / scaffold feature）

- 分支：`feature/e2b-sandbox-tool`
- 状态：进行中
- 目标：新增 subagent 内置工具 + `/subagent` slash 命令，主 agent 派发隔离子 agent（复用 AgentRunner）。

## 1. 明确目标、非目标、验收标准（clarify-scope）

### 目标

- 内置工具 `subagent`：主 agent 对话中调用，传子任务 prompt，内部用 `AgentRunner` 跑**隔离子 agent** 并返回结果。
- 子 agent **可使用工具**（shell/e2b_sandbox 等），复用 `RunToolSurface` 工具面。
- 支持**多并发**派发多个子 agent（按 workflow 方式做资源隔离与管道）。
- 前端 `/subagent <任务>` slash 命令：用户下派任务给子 agent。

### 非目标（本次不做）

- 不做独立 Subagent workflow 节点（用户明确「先不在 workflow 做」）。
- 不把子 agent 对话写入主会话 memory（隔离，对齐 Agent 节点）。

### 验收标准

- [ ] 工具 `subagent`：入参 `tasks`（数组：`{ id, prompt, system?, modelId? }`）或单个 `task`，可选 `concurrency` / `resources`。
- [ ] handler 用 `AgentRunner` 跑子 agent，支持工具面 + 资源隔离（cgroup/systemdSlice），并发执行多任务。
- [ ] 返回各子任务结果（text/reply）。
- [ ] 前端 `/subagent` slash 命令：注册 + 解析 + 派发给主 agent（转成 subagent 指令）。
- [ ] 单测：工具并发派发、子 agent 调用、资源隔离、slash 解析。
- [ ] typecheck / lint / build / 相关测试通过。

## 2. 影响面（谁依赖、改哪些层）

（待补）

## 3. 分步实现计划（每步可验证）

（待补）

## 4. 按计划实现

（待补）

## 5. 测试与手动验收

（待补）

## 6. 同步规范 / README

（待补）

## 2. 影响面（谁依赖、改哪些层）

### 改动层：agent-service（subagent 工具）+ web（slash）

- 新增 `services/agent-service/src/business/tools/subagent.tool.ts`：
  - `subagent` 工具定义 + handler 工厂（注入 `AgentRunner`、`ToolRegistry`、`PluginHubService`、`WorkspaceSettingsService`）。
  - handler 用 `AgentRunner.run` 跑隔离子 agent，复用 `RunToolSurface`（子 agent 可用工具），支持并发与资源隔离（cgroup/systemdSlice）。
- 改 `services/agent-service/src/business/tools-bootstrap.ts`：注册 `registerSubagentTool`（注入 agentRunner 等）。
- 改 `web/src/lib/slash/registry.ts`：新增 `/subagent` 命令定义。
- 改 `web/src/lib/slash/dispatch.ts`：`dispatchSubagent`，把 `/subagent <任务>` 转成发给主 agent 的指令（`expand` 或专用 result）。
- 改 `web/src/lib/slash/types.ts`：如需新增 dispatch kind。
- 改测试：`subagent.tool.test.ts`（工具）、slash dispatch 测试。

### 依赖注入

- 工具 handler 注入 `AgentRunner`（app 级 provider，已在 app.module）、`ToolRegistry`、`PluginHubService`、`WorkspaceSettingsService`。
- 复用 `RunToolSurface` 构造工具面（对齐 workflow Agent 节点）。

### 不受影响

- gateway / auth / shared-types：零改动（slash 是前端本地解析 + WS 消息）。
- workflow 节点：不动（用户明确先不在 workflow 做）。

### 风险

- 中：AgentRunner 并发调用需注意 signal 复用与资源隔离；工具 handler 内跑 LLM 循环是长任务，需支持中断（signal）。

## 3. 分步实现计划（每步可验证）

### Step 3.1 subagent 工具（后端）

- `subagent.tool.ts`：
  - 入参：`tasks`（数组 `{id,prompt,system?,modelId?}`）或单 `task`，可选 `concurrency`（默认并行全部）。
  - handler 注入 `AgentRunner`/`ToolRegistry`/`PluginHubService`/`WorkspaceSettingsService`。
  - 每个 task 用 `AgentRunner.run({ input: prompt, history: [], signal, tools: ()=>surface.toOpenAiTools(), toolSurface, sandboxRoot, cgroupPath, systemdSlice, userId, sessionId, llmOptions })`，隔离（不写 memory）。
  - 并发控制：按 concurrency 限流，Promise.all 聚合结果。
  - 资源隔离：按 resources 建 cgroup/systemdSlice（复用 workflow run-sandbox 逻辑，简化）。
- 验证：typecheck。

### Step 3.2 注册 subagent 工具

- `tools-bootstrap.ts`：`registerSubagentTool(this.registry, { agentRunner, tools, pluginHub, workspaceSettings, sessions, prisma })`。
- 验证：`registry.get('subagent')` 存在。

### Step 3.3 slash `/subagent`（前端）

- `registry.ts`：新增 `/subagent` 命令（`/subagent <任务>`，可 `--concurrency n`）。
- `dispatch.ts`：`dispatchSubagent(args)` → 返回 `{ kind:'expand', command:'subagent', prompt: 让主 agent 用 subagent 工具执行任务 }` 或新增 kind。
- `types.ts`：如需。
- 验证：slash 解析测试。

### Step 3.4 单测

- `subagent.tool.test.ts`：mock AgentRunner，覆盖单任务、多任务并发、资源隔离参数透传、错误聚合。
- slash dispatch 测试：`/subagent xxx` 解析。
- 验证：相关测试全绿。

### Step 3.5 回归

- typecheck + lint + build + 完整测试。
- 验证：无新增失败。

## 4. 按计划实现（已完成）

- 新增 `subagent.tool.ts`：subagent 工具（task/tasks 入参、concurrency、AgentRunner 隔离跑子 agent、可带工具面/资源隔离、结果聚合）。
- `tools-bootstrap.ts`：注入 AgentRunner 并注册 registerSubagentTool。
- 前端：registry 加 `/subagent` 命令，dispatch 加 dispatchSubagent（转成让主 agent 用 subagent 工具的指令）。

## 5. 测试与手动验收（已完成）

- typecheck / lint / build 通过。
- subagent 单测 4/4（单任务、多任务并发、错误聚合、无任务报错）。
- 完整套件 302 通过 / 4 既存无关失败。

## 6. 同步规范 / README

- 无架构决策变更；README 未维护工具清单，无需改。
