# 对话输入区上方：Workflow Run 状态轨设计

日期：2026-08-12  
项目：webui-agent-workspace  
状态：已批准（2026-08-12）

## 1. 目标与范围

在 Chat 对话输入框上方展示**本会话当前活跃**工作流 Run 的整体状态与节点进度。

- **有活跃 Run 才出现**；默认**折叠**为一行摘要，不占满输入区。
- 展开为**纵向步进列表**（形态 1 折叠 + 形态 3 展开）。
- **不做**：用户主动暂停/继续、横向 DAG 画布、多 Run 历史切换、第一版 WS 推送。

对齐 ComfyUI 调研结论：Job 无 pause/resume；取消为终态。本设计不引入 `paused`。

## 2. 布局与交互

### 2.1 挂载位置

`ChatPage` 内：附件条（若有）与 `ChatInput` **之间**。

### 2.2 折叠（默认，约 28–32px）

```
[● running]  Agent  3/7  ·  systemd    [取消] [▾]
├───────────── 细进度条 ─────────────┤
```

- 状态色点 + Run 状态文案
- 当前节点 `classType` + `done/total`
- `sandboxMode` 短标签（可选）
- `取消`（仅 `queued`/`running`）；展开箭头
- 底部 1px 进度条 = `progress.done / progress.total`

### 2.3 展开（纵向 stepper，高度封顶约 160–200px，内部滚动）

按拓扑 `order`：

```
① InputText     ✓  completed
② Agent         ●  running
③ Tool          ○  pending
④ Output        ○  pending
```

- 失败行可展示一行截断 `error`
- 成功不默认展开 outputs

### 2.4 显隐与终态

| 事件                              | 行为                          |
| --------------------------------- | ----------------------------- |
| 本会话创建 Run / 发现 activeRunId | 挂载，默认折叠                |
| `completed`                       | 保留约 4s 后卸载              |
| `failed` / `cancelled`            | 保留至用户点关闭或新 Run 替换 |
| 无活跃 Run                        | 不渲染                        |

点击摘要条切换展开/折叠；取消按钮 `stopPropagation`。

## 3. 状态语义

### 3.1 Run（沿用 + 不扩展 pause）

`queued → running → completed | failed | cancelled`

### 3.2 节点（新增）

| 状态        | 含义                  |
| ----------- | --------------------- |
| `pending`   | 未轮到                |
| `running`   | 执行中                |
| `completed` | 成功                  |
| `failed`    | 本节点失败            |
| `skipped`   | 因上游失败/取消未执行 |

无 `paused` / `waiting_hitl`（第一版）。若 Agent 内 HITL 阻塞，节点保持 `running`，沿用现有 HITL 弹层；后续可再拆 `waiting_hitl`。

## 4. 数据契约

扩展 `WorkflowRunSummary`（轮询与创建响应同一形状）：

```ts
nodes?: Array<{
  id: string
  classType: string
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped'
  startedAt?: string
  endedAt?: string
  error?: string
}>
currentNodeId?: string
progress?: { done: number; total: number } // total = order.length
```

- 进度由 `execute-graph`（含 per-run worker）在节点 start/done/fail 时更新。
- `GET /workflows/runs/:id` 返回上述字段。
- 可选：`GET /workflows/runs?sessionId=&active=1` 便于挂轨发现（非必须，可用客户端记住 `activeRunId`）。
- 第一版轮询间隔 **500–1000ms**（对齐现有 `WorkflowRunPanel`）。

降级：无 `nodes` 时 Rail 仅显示 Run 级状态与进度未知。

## 5. 组件与模块边界

### 5.1 前端

| 单元                    | 职责                                       |
| ----------------------- | ------------------------------------------ |
| `WorkflowRunRail`       | 容器：折叠/展开、显隐、淡出；接入 ChatPage |
| `WorkflowRunSummaryBar` | 折叠摘要行                                 |
| `WorkflowNodeStepper`   | 展开步进列表                               |
| `useSessionWorkflowRun` | 本会话 activeRunId、轮询、取消、展开本地态 |

建议路径：`web/src/components/chat/workflow-run-rail/`。

### 5.2 后端

| 单元                     | 职责                                                      |
| ------------------------ | --------------------------------------------------------- |
| `execute-graph` 进度钩子 | 写内存 Run 进度（父进程/worker 经 result 或共享存储回传） |
| `WorkflowRunnerService`  | `getRun` 合并进度；取消仍 abort worker                    |
| `@waw/shared-types`      | 扩展 Summary 类型                                         |

Worker 进程内进度需回传父进程（例如周期性写 `runDir/progress.json`，父轮询合并；或仅在节点边界写）。推荐：**每节点边界写 `progress.json`**，父 `getRun` 读入合并到 Summary。

## 6. 错误与边界

- 节点 `failed` ⇒ Run `failed`；摘要优先节点 `error`。
- 轮询失败：保留上次快照，不闪断 UI。
- 会话切换：按新 `sessionId` 换 hook；旧轮询停止。
- Inline 模式（`WORKFLOW_INLINE=1`）与 worker 模式均需更新进度。

## 7. 验证

- 单元：progress 合并 / Summary 类型；Stepper 按 order 渲染状态。
- 集成/冒烟：创建 Input→Output Run，Rail 出现 → 进度变化 → completed 后淡出。
- 手动：折叠高度不挤压输入区；展开可滚动；取消可中断。

## 8. 非目标（明确排除）

- Comfy 式用户 pause/resume
- 第一版 WebSocket 节点事件流
- 替换工具 Hub 内 `WorkflowRunPanel`（可后续共用 hook）

## 9. 决议记录

- 范围 A + 默认折叠
- 形态：折叠状态轨 + 展开纵向 stepper
- 无暂停状态（Comfy Job 亦无）
- 进度：HTTP 轮询 + `progress.json`（worker）
