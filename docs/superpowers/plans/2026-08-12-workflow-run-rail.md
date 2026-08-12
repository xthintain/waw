# Workflow Run Rail Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 Chat 输入框上方提供默认折叠的工作流 Run 状态轨（摘要 + 纵向节点步进），并以后端节点级进度数据驱动。

**Architecture:** `executeWorkflowGraph` 在每个节点边界更新进度；worker 模式写入 `runDir/progress.json`，父进程 `getRun` 合并进 `WorkflowRunSummary`。前端 `useSessionWorkflowRun` 按会话轮询，`WorkflowRunRail` 挂在 `ChatPage` 附件条与 `ChatInput` 之间。

**Tech Stack:** NestJS agent-service、`@waw/shared-types`、React + Vite + Tailwind（web）、vitest。

**Spec:** `docs/superpowers/specs/2026-08-12-workflow-run-rail-design.md`

## Global Constraints

- 无 `paused` / 用户暂停续跑；取消为终态。
- 默认折叠；仅本会话活跃 Run（+ 终态短时保留）。
- 第一版 HTTP 轮询 500–1000ms；不写 WS 节点事件。
- 不替换工具 Hub 内 `WorkflowRunPanel`（可共用 hook）。
- 提交仅在用户明确要求时执行（本仓库用户规则）；计划中的 Commit 步骤视为「可提交检查点」，默认跳过除非用户说 commit。

## File map

| Path                                                                    | Responsibility                                                             |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `packages/shared-types/src/index.ts`                                    | `WorkflowNodeRunStatus`、`WorkflowNodeProgress`、扩展 `WorkflowRunSummary` |
| `services/agent-service/src/workflow/runner/run-progress.ts`            | 进度模型、init/patch、读写 `progress.json`                                 |
| `services/agent-service/src/workflow/runner/execute-graph.ts`           | 节点边界调用进度钩子                                                       |
| `services/agent-service/src/workflow/worker/worker-main.ts`             | worker 传入 progress 写盘回调                                              |
| `services/agent-service/src/workflow/runner/workflow-runner.service.ts` | inline 内存进度；getRun 合并 progress.json                                 |
| `services/agent-service/test/workflow-progress.test.ts`                 | 进度单元测试                                                               |
| `web/src/stores/workflow-run.store.ts`                                  | 每会话 `activeRunId`                                                       |
| `web/src/hooks/useSessionWorkflowRun.ts`                                | 轮询 / 取消 / 展开 / 淡出                                                  |
| `web/src/components/chat/workflow-run-rail/*`                           | UI 三件套                                                                  |
| `web/src/pages/ChatPage.tsx`                                            | 挂载 Rail                                                                  |
| `web/src/components/plugins/WorkflowRunPanel.tsx`                       | 创建 Run 时写入 store                                                      |
| `docs/architecture.md`                                                  | 一行补充进度轨                                                             |

---

### Task 1: shared-types 扩展

**Files:**

- Modify: `packages/shared-types/src/index.ts`（`WorkflowRunSummary` 附近）
- Test: `services/agent-service/test/workflow-progress.test.ts`（先写类型消费断言可放 Task 2）

**Interfaces:**

- Produces:
  - `export type WorkflowNodeRunStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped'`
  - `export interface WorkflowNodeProgress { id: string; classType: string; status: WorkflowNodeRunStatus; startedAt?: string; endedAt?: string; error?: string }`
  - `WorkflowRunSummary` 增加可选：`nodes?: WorkflowNodeProgress[]`、`currentNodeId?: string`、`progress?: { done: number; total: number }`

- [ ] **Step 1: 在 `WorkflowRunSummary` 前插入类型并扩展字段**

```ts
export type WorkflowNodeRunStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped'

export interface WorkflowNodeProgress {
  id: string
  classType: string
  status: WorkflowNodeRunStatus
  startedAt?: string
  endedAt?: string
  error?: string
}

export interface WorkflowRunSummary {
  id: string
  sessionId: string
  status: WorkflowRunStatus
  sandboxMode: WorkflowSandboxMode
  createdAt: string
  endedAt?: string
  error?: string
  outputs?: Record<string, unknown>
  nodes?: WorkflowNodeProgress[]
  currentNodeId?: string
  progress?: { done: number; total: number }
}
```

- [ ] **Step 2: 确认 web / agent-service 经 workspace 引用能解析新类型**（`pnpm --filter @waw/agent-service exec tsc --noEmit` 或现有 typecheck）

Expected: 无类型错误（尚未实现进度逻辑亦可）

- [ ] **Step 3: Commit（仅当用户要求）**

```bash
git add packages/shared-types/src/index.ts
git commit -m "feat(types): extend WorkflowRunSummary with node progress"
```

---

### Task 2: run-progress 模块（TDD）

**Files:**

- Create: `services/agent-service/src/workflow/runner/run-progress.ts`
- Test: `services/agent-service/test/workflow-progress.test.ts`

**Interfaces:**

- Produces:
  - `createInitialProgress(order: string[], prompt: WorkflowPrompt): WorkflowNodeProgress[]`
  - `markNodeRunning(nodes, nodeId): { nodes; currentNodeId; progress }`
  - `markNodeCompleted(nodes, nodeId): …`
  - `markNodeFailed(nodes, nodeId, error): …`（其后全部 `skipped`）
  - `writeProgressFile(runDir: string, snapshot): void`
  - `readProgressFile(runDir: string): { nodes; currentNodeId?; progress? } | null`
  - `snapshotFromNodes(nodes, currentNodeId?): { nodes; currentNodeId?; progress }` where `done = count(completed|failed|skipped)`, `total = nodes.length`

- [ ] **Step 1: 写失败测试**

```ts
import { describe, expect, it } from 'vitest'
import {
  createInitialProgress,
  markNodeCompleted,
  markNodeFailed,
  markNodeRunning,
  snapshotFromNodes,
} from '../src/workflow/runner/run-progress'
import type { WorkflowPrompt } from '@waw/shared-types'

const prompt: WorkflowPrompt = {
  '1': { class_type: 'InputText', inputs: { text: 'a' } },
  '2': { class_type: 'Output', inputs: { value: ['1', 0] } },
}

describe('run-progress', () => {
  it('初始化全部 pending', () => {
    const nodes = createInitialProgress(['1', '2'], prompt)
    expect(nodes.map((n) => n.status)).toEqual(['pending', 'pending'])
    expect(snapshotFromNodes(nodes).progress).toEqual({ done: 0, total: 2 })
  })

  it('running → completed 推进 done', () => {
    let nodes = createInitialProgress(['1', '2'], prompt)
    let s = markNodeRunning(nodes, '1')
    expect(s.currentNodeId).toBe('1')
    expect(s.nodes[0]!.status).toBe('running')
    s = markNodeCompleted(s.nodes, '1')
    expect(s.progress).toEqual({ done: 1, total: 2 })
  })

  it('failed 后跳过后续', () => {
    let nodes = createInitialProgress(['1', '2'], prompt)
    nodes = markNodeRunning(nodes, '1').nodes
    const s = markNodeFailed(nodes, '1', 'boom')
    expect(s.nodes[0]!.status).toBe('failed')
    expect(s.nodes[0]!.error).toBe('boom')
    expect(s.nodes[1]!.status).toBe('skipped')
  })
})
```

- [ ] **Step 2: 运行确认失败**

Run: `cd services/agent-service && pnpm exec vitest run test/workflow-progress.test.ts`

Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现 `run-progress.ts`**

实现上述函数；`writeProgressFile` / `readProgressFile` 用 `join(runDir,'progress.json')` + `writeFileSync`/`readFileSync`/`existsSync`。

- [ ] **Step 4: 测试通过**

Run: 同上  
Expected: PASS

- [ ] **Step 5: Commit（仅当用户要求）**

---

### Task 3: execute-graph 接入进度钩子

**Files:**

- Modify: `services/agent-service/src/workflow/runner/execute-graph.ts`
- Modify: `services/agent-service/test/workflow-progress.test.ts`（可选：钩子调用计数）或扩展现有 graph 测

**Interfaces:**

- Consumes: Task 2 的 mark* / createInitialProgress / writeProgressFile
- Produces: `ExecuteGraphInput.onProgress?: (snap) => void`；循环内每个节点 start/done/fail 调用

- [ ] **Step 1: 扩展 `ExecuteGraphInput`**

```ts
onProgress?: (snap: {
  nodes: import('@waw/shared-types').WorkflowNodeProgress[]
  currentNodeId?: string
  progress?: { done: number; total: number }
}) => void
```

- [ ] **Step 2: 在 for 循环内维护 `nodes` 数组并回调**

伪代码：

```ts
let nodes = createInitialProgress(input.order, input.prompt)
const emit = () => input.onProgress?.(snapshotFromNodes(nodes, currentNodeId))
// 每节点：
nodes = markNodeRunning(nodes, nodeId).nodes
currentNodeId = nodeId
emit()
try {
  // exec...
  nodes = markNodeCompleted(nodes, nodeId).nodes
  emit()
} catch (e) {
  nodes = markNodeFailed(nodes, nodeId, message).nodes
  emit()
  throw e
}
```

取消时：当前 running 标 `failed` 或保持并由 Run `cancelled` 表达；其余 `skipped`（与 `markNodeFailed` 一致即可）。

- [ ] **Step 3: 跑 `test/workflow-graph.test.ts` + `test/workflow-progress.test.ts`**

Expected: PASS

- [ ] **Step 4: Commit（仅当用户要求）**

---

### Task 4: worker 写 progress.json + 父进程 getRun 合并

**Files:**

- Modify: `services/agent-service/src/workflow/worker/worker-main.ts`
- Modify: `services/agent-service/src/workflow/runner/workflow-runner.service.ts`
- Modify: `services/agent-service/test/workflow-worker.test.ts`（断言 result 旁存在过 progress 或 getRun 字段——worker 测可断言 progress.json 在执行中被写）

**Interfaces:**

- Consumes: `writeProgressFile` / `readProgressFile`
- Inline：`memoryStore` 的 summary 上直接挂 `nodes/currentNodeId/progress`
- Worker：`onProgress` → `writeProgressFile(job.sandbox.runDir, snap)`
- `getRun`：若存在 `data/runs/{id}/`，`readProgressFile` 合并进返回的 Summary

- [ ] **Step 1: worker-main 传入 onProgress 写盘**

```ts
onProgress: (snap) => writeProgressFile(job.sandbox.runDir, snap),
```

- [ ] **Step 2: workflow-runner inline 分支同步 patch memoryStore summary 字段**

- [ ] **Step 3: getRun / rowToSummary 合并 progress.json（文件优先覆盖内存同名字段）**

注意：`dispose` 可能删目录；终态前保证最后一次 progress 已写入；`completed` 后 progress 可随 result 留在内存 summary。

- [ ] **Step 4: 跑 `pnpm exec vitest run test/workflow-*.test.ts`**

Expected: PASS；必要时加断言 `progress.total === 2`

- [ ] **Step 5: Commit（仅当用户要求）**

---

### Task 5: 前端 store + hook

**Files:**

- Create: `web/src/stores/workflow-run.store.ts`
- Create: `web/src/hooks/useSessionWorkflowRun.ts`
- Modify: `web/src/components/plugins/WorkflowRunPanel.tsx`（createRun 成功后 `setActiveRunId(sessionId, run.id)`）
- Modify: `web/src/services/api.ts` 若需（已有 getRun/cancel）

**Interfaces:**

- Produces:
  - `useWorkflowRunStore`: `{ activeBySession: Record<string,string>; setActiveRunId(sessionId, runId); clearSession(sessionId) }`
  - `useSessionWorkflowRun(sessionId: string | null)` → `{ run, expanded, setExpanded, cancel, dismiss, visible }`

- [ ] **Step 1: 实现 zustand store（与 `ui.store` 同风格）**

- [ ] **Step 2: 实现 hook**

行为：

- 有 `activeRunId` 时每 800ms `workflowsApi.getRun`
- `completed`：`visible` 保持至 `Date.now()+4000` 后 `clearSession`
- `failed|cancelled`：`dismiss()` 才 clear
- `cancel()` → `workflowsApi.cancelRun`

- [ ] **Step 3: WorkflowRunPanel 提交成功写入 store**

- [ ] **Step 4: Commit（仅当用户要求）**

---

### Task 6: WorkflowRunRail UI + ChatPage 挂载

**Files:**

- Create: `web/src/components/chat/workflow-run-rail/WorkflowRunSummaryBar.tsx`
- Create: `web/src/components/chat/workflow-run-rail/WorkflowNodeStepper.tsx`
- Create: `web/src/components/chat/workflow-run-rail/WorkflowRunRail.tsx`
- Create: `web/src/components/chat/workflow-run-rail/index.ts`
- Modify: `web/src/pages/ChatPage.tsx`（附件条与 ChatInput 之间）
- Optional test: `web` 若有 vitest 组件测则加；否则手动验证

**Interfaces:**

- Consumes: `useSessionWorkflowRun(activeSessionId)`
- `WorkflowRunRail` props: `sessionId: string | null`

- [ ] **Step 1: SummaryBar** — 状态点、当前 classType、`done/total`、取消、▾、底进度条；点击条 toggle（取消 stopPropagation）

- [ ] **Step 2: NodeStepper** — `max-h-[200px] overflow-y-auto`；按 `run.nodes` 渲染；无 nodes 时显示「节点进度暂不可用」

- [ ] **Step 3: Rail** — `!visible` return null；默认 `expanded=false`

- [ ] **Step 4: ChatPage 插入**

```tsx
<WorkflowRunRail sessionId={activeSessionId ?? sessionIdRef.current} />
```

放在 pendingFiles 块之后、`ChatInput` 之前。

- [ ] **Step 5: 手动/冒烟** — 工具 Hub 提交本会话 Run → Chat 底栏出现轨 → 进度变化 → 完成淡出

- [ ] **Step 6: 更新 `docs/architecture.md` 工作流条目一行（进度轨）

- [ ] **Step 7: Commit（仅当用户要求）**

---

### Task 7: 回归与清理

**Files:** 无强制新文件

- [ ] **Step 1: `cd services/agent-service && pnpm exec vitest run test/workflow-*.test.ts`**

Expected: 全部 PASS

- [ ] **Step 2: `bash scripts/cleanup-workflow-sandboxes.sh --runs`**（测完清 slice）

- [ ] **Step 3: `node scripts/workflow-smoke.mjs`（需后端在跑）**

Expected: ALL SMOKE CHECKS PASSED；可选用 curl 轮询 getRun 看到 `nodes`

- [ ] **Step 4: 自检对照 spec §2–§7 勾选覆盖**

---

## Spec coverage check

| Spec 项                  | Task           |
| ------------------------ | -------------- |
| 折叠摘要 + 进度条        | 6              |
| 展开纵向 stepper         | 6              |
| 显隐/淡出/失败保留       | 5              |
| 节点状态五态（无 pause） | 1–3            |
| Summary 扩展字段         | 1              |
| progress.json + getRun   | 4              |
| ChatPage 挂载            | 6              |
| 不替换 RunPanel          | 5 仅写入 store |
| 验证                     | 2,4,7          |

## Placeholder scan

无 TBD / «implement later» / 空测试步骤。
