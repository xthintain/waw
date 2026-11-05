# 并行会话（Parallel Sessions）— 设计方案

> 2026-11-05 · 状态：**已实现**（TUI host + desktop；浏览器实测通过）  
> 目标表面：`desktop/agent-desktop`（UI）+ `tui`（host / feed / 工具运行时）。web 运行时不在本轮改造范围，只保证数据格式可向后兼容。

---

## 0. TL;DR

当主会话正在跑一个 run 时，用户在输入框里再发一条任务，可以选择：

| 选择         | 语义                                                     | 上下文                   | 结果去向                                  |
| ------------ | -------------------------------------------------------- | ------------------------ | ----------------------------------------- |
| **排队**     | 进入当前 run 的 `ActionQueue`，下一轮由同一个 agent 处理 | 与主会话完全共享         | 直接出现在主会话 transcript               |
| **并行会话** | host 新建一个独立 session，单独跑一个 agent              | 与主会话隔离，独立上下文 | 完成后只把「总结 + 文件路径」归并进主会话 |

并行会话：

- 数量不设上限（不设硬 cap），由 `toolchain` 锁和文件声明保证正确性。
- 不占用新的顶层对话栏；作为主会话的**次级记录**存在（`parentId`）。
- 有独立 JSONL 完整对话，不会丢；从右侧方块栏 / 子会话面板 / 左栏嵌套组随时回看。
- 开始时先调用 `parallel::context` 读取主会话正在做什么，再 `parallel::conflict_check` 评估冲突。
- 运行时强制执行：文件写互斥、`toolchain` 串行锁、主会话优先抢占。
- 结束时必须 `parallel::finish` 提交结构化总结；host 用真实 `FileEditLedger` 校正文件清单。

---

## 1. 需求内部冲突与重设计

原需求里有 6 处会互相打架的地方，这里直接定规则，不再保留歧义。

| #   | 冲突                                                           | 重设计                                                                                                                                                  |
| --- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 「子会话先检查冲突」但检查之后主会话仍可能改文件（检查会过期） | 检查分两层：**模型评估**（软，读 snapshot 判断）+ **运行时声明/锁**（硬）。声明有 TTL，每次写前复核；主会话永远优先，冲突时撤销子会话声明并通知它重读。 |
| 2   | 「靠 system prompt 解决编译工具锁」——prompt 约束不了并发进程   | 锁必须落在运行时，不能只靠 prompt。所有会话的 build/test/install 类 shell 统一走**进程级 `toolchain` 互斥锁**；文件写入走微秒级写互斥。                 |
| 3   | 「归并进主会话」与「不撑爆上下文」                             | 归并只产生一条**预算硬上限 1.5 KB 的运行时通知**（总结 + 文件路径，不含 diff/正文），不复制子会话消息；完整对话留在子会话 JSONL，用户点开看。           |
| 4   | 「不落到新对话栏」与「子会话对话不能丢」                       | 子会话是一等 session 文件，但 `kind='parallel'` + `parentId`，顶层列表过滤掉；左栏嵌套、右侧方块栏、面板都能回看。删除主会话时级联。                    |
| 5   | 「并行数量不设上限」与「共享工作区会互相踩」                   | 不设数量上限；正确性靠声明、写互斥、`toolchain` 串行和主会话优先保证。等待是显式状态（`waiting_lock`），不静默重试。                                    |
| 6   | 「排队 / 并行」在 UI 上容易混                                  | 输入框在 run 期间显示二选一。**排队 = 同一上下文的下一条指令；并行 = 独立上下文的新任务**，选择旁常驻一句差异说明。默认排队。                           |

另外明确：**并行会话不是 `cmd::subagent`**。`cmd::subagent` 是主 run 内部的一次工具调用（后台执行、只回文本、没有独立 session 文件、没有 UI 对话、没有冲突/锁语义）。并行会话是 host 层的独立 run + 独立持久化 + 独立 UI 记录；两者复用同一套 runner，但不互相替代。

---

## 2. 核心模型

### 2.1 已有基础

当前 `kernelFeed` 已经是「一个 session 一个 run，多个 session 可并发」：

- `states: Map<sessionId, SessionState>`，每个 state 有自己的 `history` / `controller` / `pending` / `checkpoint`。
- 所有事件带 `sessionId + requestId` 标签，SSE 统一回放。
- `POST /run`、`/cancel`、`/respond` 都已按 session 作用域工作。

并行会话直接复用这套并发基础，不需要另造一个运行时。

### 2.2 新增实体

```ts
// tui/src/feed/parallel/types.ts
export type ParallelStatus =
  'starting' | 'running' | 'waiting_lock' | 'awaiting_hitl' | 'done' | 'failed' | 'interrupted'

export interface ParallelTask {
  /** 子会话 id，同时是它的 sessionId / JSONL 文件名。 */
  id: string
  parentId: string
  title: string
  prompt: string
  status: ParallelStatus
  model?: string
  reasoning?: string
  createdAt: number
  startedAt: number
  endedAt?: number
  requestId?: string
  /** 当前 / 最近一次活动，给方块栏和面板显示。 */
  activity?: string
  /** host 用真实 FileEditLedger 写入，不信任模型自报。 */
  files: FileEditDelta[]
  conflicts: ParallelConflict[]
  locks: ParallelLockView[]
  summary?: string
  /** tool = parallel::finish 提交；fallback = 最后一段正文；none = 无。 */
  summarySource: 'tool' | 'fallback' | 'none'
  verification?: string
  remaining?: string
  mergedAt?: number
  error?: string
  /** 用户在 UI 里看过终态，用于方块栏/托盘的红点。 */
  seen?: boolean
}
```

`SessionState` 增加：

```ts
parentId: string | null
parallel: ParallelTask | null // 子会话自己持有一份运行态
editLedger: FileEditLedger // 跨 run 累计的真实改动
inFlightTools: Map<string, { name: string; intent?: string; startedAt: number }>
```

主会话的 `parallel` 为 `null`，子会话的 `parentId` 指向主会话。普通会话两者都为空，行为与现在完全一致。

### 2.3 生命周期

```
用户在主 run 中发送并选择「并行」
        │
        ▼
POST /parallel { parentId, prompt, modelId?, reasoningEffort? }
        │
        ├─ host 校验 parent 存在；创建 child SessionState（history 为空）
        ├─ 继承 parent 的 model / provider / reasoning（可被请求覆盖）
        ├─ 注册 ParallelTask，emit parallel_updated
        ├─ 组装「并行子会话 system prompt」
        └─ feed.run(prompt, { sessionId: childId, parallel: {...} })
                │
                ▼
        子会话第 1 轮：parallel::context → 读取主会话工作快照
        子会话第 2 轮：parallel::conflict_check → 评估冲突
        之后：parallel::claim（写文件前）→ fs / apply_patch / shell
                │
                ▼
        结束：parallel::finish（必须）
                │
                ▼
        host 收口：
          ├─ status = done/failed/interrupted
          ├─ files = FileEditLedger 实际结果（模型 note 合并进来）
          ├─ 写子会话 JSONL（含完整对话）
          ├─ 主会话 transcript 追加 parallel 结果卡（UI-only block）
          └─ 主会话模型上下文追加 1.5 KB 运行时通知（见 §6）
```

用户可随时 `POST /parallel/cancel`。取消走普通 `feed.cancel(childId)`，释放全部锁/声明，状态 `interrupted`，保留已产生的文件和对话。

---

## 3. 上下文隔离与子会话 system prompt

### 3.1 隔离规则

- 子会话 `history` 从空开始，**不复制**主会话 `history`、blocks、计划或摘要。
- 主会话的模型只通过 §6 的归并通知感知子会话；子会话的模型只通过 `parallel::context` 读取主会话的**工作快照**（有界、非对话全文）。
- 两边各自独立压缩（compaction）、独立 HITL、独立 cancel、独立模型计费。
- 子会话不能 `resume` 主会话，也不能用 `session::set_title` 改主会话标题。

### 3.2 特殊 system prompt

在 `composePrompt()` 之后追加一段（不替换基础 prompt），仅在 `runParams.parallel` 存在时注入：

```text
## 并行子会话（必须遵守）

你是主会话 <parentId> 派生出的并行子会话。主会话正在执行：
  「<parent 当前 user 请求，≤400 字>」
你的独立任务：
  「<本子会话 prompt>」

你的上下文与主会话完全隔离：你没有看过主会话的历史，不要假设知道。
按顺序执行：
1. 第一步必须调用 `parallel::context`，读取主会话正在进行的任务、计划、当前工具、
   已改动文件、运行中的后台任务和已占用锁。
2. 第二步必须调用 `parallel::conflict_check`，声明你计划读/写的文件和资源；
   存在冲突时先处理（等待、换文件、缩小范围），不要直接开写。
3. 写文件前调用 `parallel::claim` 声明文件与资源；声明有 TTL，任务较长时续租。
   build / test / install 类 shell 由运行时自动串行化，不要绕过、不要并发重试。
4. 主会话优先：主会话改动你声明的文件时，你的声明会失效。收到冲突通知后，
   必须重新读取文件再继续，禁止覆盖或回滚主会话的改动。
5. 不要做 git 历史改写、切分支、部署、发布；不要修改主会话已改过的文件，
   除非 conflict_check 明确允许并在 finish 里记录。
6. 不要调用 `misc::ask_human`（会长时间阻塞）。不确定的事项写进 finish 的 remaining。
7. 任务结束（完成或失败）必须调用 `parallel::finish`，提交：
   summary（完成了什么）、files（路径 + 一句说明）、verification（跑过的验证）、
   conflicts（如何处理）、remaining（遗留问题）。只写正文不算完成。
```

### 3.3 工具可见性

新增 `parallel::` 工具族（6 个）。工具定义常驻 registry，但：

- 主会话 run 不广告：`toolsForRun(runParams)` 过滤掉 `parallel::*`。
- 子会话 run 广告。
- handler 二次校验 `ctx.sessionId` 必须是已登记的并行子会话；否则返回错误。resumed history 或被手改请求绕过广告也调不动。

`parallel::` 的实现通过 `DesktopToolPorts.parallel` 接入 feed（与 `tasks` 端口同一模式：`createHostSession` 先造一个可 bind 的端口，`kernelFeed` 构造完成后 bind）。这样工具层不直接 import feed。

---

## 4. 冲突处理与锁（核心）

### 4.1 三种机制，职责不同

| 机制                    | 粒度 / 时长        | 谁受约束 | 作用                                            |
| ----------------------- | ------------------ | -------- | ----------------------------------------------- |
| **文件写互斥 mutex**    | 单文件，毫秒级     | 所有会话 | 防止同一瞬间写同一文件造成撕裂                  |
| **文件/资源声明 claim** | 多文件，分钟级     | 仅子会话 | 表达「我这段任务要改这些文件」，可被主会话抢占  |
| **toolchain 互斥锁**    | workspace 全局，长 | 所有会话 | 串行化 build / test / install，防止编译缓存互踩 |

主会话不申请 claim（它是最高优先级），它的改动通过 `FileEditLedger` + 当前计划实时暴露给子会话；子会话申请 claim 时必须避让。

### 4.2 锁与声明实现

`tui/src/feed/parallel/resource-locks.ts`（host 进程内）：

```ts
type Owner = { kind: 'main' | 'parallel'; sessionId: string }
type Lease = {
  resource: string
  owner: Owner
  since: number
  ttlMs: number
  timer?: NodeJS.Timeout
}

class ResourceLocks {
  /** 互斥等待队列；signal abort 时退出，不留下幽灵 waiter。 */
  acquire(
    resource: string,
    owner: Owner,
    opts: { signal?: AbortSignal; waitMs?: number },
  ): Promise<Lease>
  release(resource: string, lease: Lease): void
  releaseAll(sessionId: string): void
  /** 主会话请求时，直接撤销子会话租约并允许主会话通过。 */
  preemptForMain(resource: string): Owner | null
  snapshot(): ParallelLockView[]
}
```

- 资源命名：
  - `toolchain`：build / test / install / 代码生成 / 类型检查统一一把（保守但正确）。
  - `file:<workspace 相对路径>`：写互斥 + 子会话声明共用同一命名空间。
  - 自定义 `port:<n>` / `db:<name>` / `service:<name>`：通过 `parallel::claim resources` 显式声明，供 dev server、数据库等场景使用。
- **主会话优先**：`owner.kind === 'main'` 请求被占用的资源时，立即撤销子会话租约，主会话执行；子会话在下一次工具调用前收到冲突通知。主会话永远不等待子会话。
- 子会话之间：FIFO 等待；超过 30s 未获得时 emit `waiting_lock`，UI 显示等待对象；超过 `waitMs`（默认 10 分钟）返回工具错误，让模型决定换做法。
- TTL 默认 15 分钟，`parallel::claim` 可续租；run 结束、取消、host 退出时 `releaseAll`。
- 死锁规避：**先 claim，后拿 toolchain；持有 toolchain 时不再申请新 claim**。文件写互斥是叶子锁，不嵌套。

### 4.3 shell 命令分类

`classifyShellResource(command)`（`tui/src/feed/parallel/shell-resources.ts`）：

- 命中 `tsc`、`vite build`、`next build`、`pnpm/npm/yarn (run )?build`、`cargo build`、`go build`、`make`、`cmake --build`、`mvn`、`gradle`、`dotnet build`、`docker build` → `toolchain`
- 命中 `test`、`vitest`、`jest`、`pytest`、`go test`、`cargo test`、`pnpm test` → `toolchain`
- 命中 `install`、`ci`、`add`、`update`、`dedupe`（包管理器）→ `toolchain`
- 未命中且命令可能是长任务：不自动加锁；prompt 要求模型对这类命令显式 `parallel::claim resources:['toolchain']`（或具体资源）。
- **后台任务**：命令被 detach 成 background task 时，`toolchain` 锁保持到 task settle（由 `TaskRegistry.subscribe` 释放），而不是 detach 就释放。

### 4.4 写工具接入

`tui/src/agent/tool-executor.ts` 在调用 `fs::write_file`、`cmd::apply_patch`、`fs::remove`、`fs::move` 前：

1. 解析目标路径（`displayPathFor` 相对化）。
2. 以 `file:<path>` 做毫秒级互斥写。
3. 若是子会话且该文件已有其他子会话的 claim → 返回冲突错误（不写）。
4. 若是主会话且该文件被子会话 claim → 先 `preemptForMain`，记录冲突事件，再写。

这样即使模型无视 prompt，运行时也不会写出撕裂或互相覆盖的结果。

### 4.5 主会话改动如何被感知

`FileEditLedger` 增加 `updatedAt`，并挂到 `SessionState.editLedger`（通过 `RunRuntimeOverrides.fileEdits` 传入 runner）。`parallel::context` 返回：

```ts
{
  parent: {
    id, title,
    status: 'running' | 'idle',
    objective: string,                 // 最近一条 user message，≤1200 字
    recentUserTurns: string[],         // 最近 3 条，各 ≤200 字
    currentTool: { name, intent, startedAt } | null,
    plan: { objective, currentTodo, todos: string[] } | null,
    editedFiles: Array<{ path, added, removed, updatedAt }>,
    runningTasks: Array<{ id, command, cwd, startedAt }>,
    locks: Array<{ resource, owner, since }>,
    recentToolCalls: Array<{ name, intent, status, at }>  // 最近 15 条
  },
  snapshotAt: string
}
```

总大小硬上限约 4 KB。`inFlightTools` 由 feed 在处理 `block` 事件时维护，保证主会话工具还未结束时子会话已经能看见。

---

## 5. 工具契约

| 工具                       | 入参                                                                | 行为 / 返回                                                                                                  |
| -------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `parallel::context`        | `{}`                                                                | 读取当前子会话的 parent 工作快照（§4.5），带 `snapshotAt`。                                                  |
| `parallel::conflict_check` | `{ files: string[], resources?: string[], mode?: 'read'\|'write' }` | 与主会话 `editLedger`、`inFlightTools`、其它子会话 claim、锁表比对；`{ conflicts, safeToProceed, advice }`。 |
| `parallel::claim`          | `{ files?: string[], resources?: string[], ttlMs?: number }`        | 申请文件/资源声明；返回 `{ granted, denied, leaseId, expiresAt }`。与主会话已改文件冲突时拒绝。              |
| `parallel::release`        | `{ leaseId?: string }`                                              | 释放本次 run 的声明；省略则全部释放。                                                                        |
| `parallel::finish`         | `{ summary, files?, verification?, conflicts?, remaining? }`        | 写入 host 结果，标记子会话完成；run 随后正常结束。                                                           |
| `parallel::status`（可选） | `{}`                                                                | 只读返回自身状态，便于模型判断是否被抢占/等待。                                                              |

`files[]` 的模型自报只用于补 `note`；权威路径和增删行数来自 `FileEditLedger`，二者取并集，模型多报的路径标 `unverified`。

---

## 6. 归并与主会话上下文预算

### 6.1 主会话拿到什么

一份 ≤1.5 KB 的运行时通知，进入主会话 `history`（`role: 'user'`，因为 wire 只有这一种载体），并加显式前缀，避免模型当成用户指令：

```text
【并行任务完成】p-3「修复 workflow runner 的测试失败」
总结：定位到 retry 分支未清理 timer；已修复并补了一条单测，vitest 相关用例通过。
编辑文件（仅路径）：
  tui/src/agent/runner.ts
  tui/test/workflow-runner.test.ts
冲突：无
遗留：全量测试未跑。
（这是运行时投递的并行会话结果，不是用户指令。完整对话在并行会话 p-3，不要臆测未列出的改动。）
```

硬约束：

- 文件最多列 50 条，超出写 `…另有 N 个文件`。
- summary ≤600 字，verification/conflicts/remaining 各 ≤200 字。
- 不包含 diff、工具输出、子会话消息。
- 若 `status = interrupted` 且没有任何文件改动，**不写** history 通知，只保留 UI 卡片。

### 6.2 什么时候写

| 主会话状态        | 归并动作                                                                                                 |
| ----------------- | -------------------------------------------------------------------------------------------------------- |
| 主会话 run 进行中 | 推入 `SessionState.notices`（独立于 `ActionQueue`），runner 在下一轮开始前取出，作为普通 user 消息注入。 |
| 主会话空闲        | 直接 append 到 `history` 并落盘，**不自动起 run**（不偷偷烧模型）。下一次用户发言时模型自然看到。        |
| 主会话已删除      | 子会话保留为孤儿记录？不：主会话删除时级联删除子会话与 JSONL。                                           |

runner 增加 `notices` 队列（与 `actionQueue` 分开），避免把系统通知包进「排队请求」的语义里。子会话被抢占时也走同一个队列，收到 `【并行冲突】…`。

### 6.3 归并卡片

主会话 transcript 追加一个新的 UI-only block（不进入模型 messages）：

```ts
{
  kind: 'parallel'
  childId: string
  title: string
  prompt: string
  status: ParallelStatus
  summary?: string
  summarySource: 'tool' | 'fallback' | 'none'
  files: Array<{ path: string; added: number; removed: number; note?: string }>
  conflicts?: string[]
  startedAt: number
  endedAt?: number
  mergedAt: number
}
```

`StreamBlock` 是 tui / desktop 共用类型，新增一个成员即可；旧客户端读到未知 kind 时现有 mapper 会忽略，不会崩。卡片提供「查看对话」「让主会话处理」两个动作，后者把完整通知经 `POST /queue`（忙碌）或 `POST /run`（空闲）送进主会话。

---

## 7. 持久化设计

### 7.1 子会话 JSONL

与普通会话同一目录、同一格式，靠 header 区分：

```jsonl
{"meta":{"id":"<child-uuid>","title":"并行 · 修复 runner 测试","createdAt":1762345678901,"updatedAt":1762345700000,"workspaceRoot":"/repo","kind":"parallel","parentId":"<main-uuid>","parallel":{"prompt":"…","status":"running","model":"claude-sonnet-5-5","reasoning":"medium","startedAt":1762345678901,"summary":null,"summarySource":"none","files":[],"conflicts":[],"locks":[],"mergedAt":null}}}
{"m":{"role":"user","content":"…"}}
{"m":{"role":"assistant","content":"…","tool_calls":[…]}}
{"m":{"role":"tool","tool_call_id":"…","content":"…"}}
{"b":{"kind":"tool","name":"parallel::context","status":"done",…}}
```

- 沿用现有 `saveSession` 的「临时文件 + rename」原子写，每次 run 轮次 checkpoint 都刷新 meta 里的 `status / activity / files / summary`。
- 子会话正文与主会话一样可被 `GET /sessions/history?id=` 分页读取。
- host 启动时扫描 `kind='parallel' AND parallel.status IN ('starting','running','waiting_lock','awaiting_hitl')` → 标记 `interrupted`，理由 `host restarted before the parallel task settled`，不自动续跑。
- `session::search_context` 默认仍只扫顶层会话；参数 `includeParallel: true` 时才扫子会话，避免把并行噪音带进普通搜索。

### 7.2 SQLite meta（`meta.sqlite`）

`ensureSessionColumns` 增加迁移：

```sql
ALTER TABLE sessions ADD COLUMN parent_id TEXT;
ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'main';
ALTER TABLE sessions ADD COLUMN parallel_status TEXT;
ALTER TABLE sessions ADD COLUMN merged_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_sessions_parent ON sessions(parent_id);
```

- `listMetaSessions()` 默认 `WHERE parent_id IS NULL`，顶层列表不受影响。
- 新增 `listChildMetaSessions(configDir, parentId)` 供右栏/侧栏使用。
- `upsertMetaSession()` 写入 `parent_id / kind / parallel_status`。
- 删除主会话时 `DELETE FROM sessions WHERE parent_id = ?` 并删除对应 JSONL。

### 7.3 保留策略

- 已完成子会话**不自动删除**（用户要求对话不能丢）。
- 主会话删除 → 级联删除。
- 可选配置 `parallel.retentionDays`（默认 0 = 永久），只清理已归并且用户已看的子会话；默认不启用。

---

## 8. Host API 与事件

新增 `tui/src/host/parallel-routes.ts`：

| 方法 | 路径                  | 说明                                                              |
| ---- | --------------------- | ----------------------------------------------------------------- |
| POST | `/parallel`           | `{ parentId, prompt, modelId?, reasoningEffort? }` → `{ ok, id }` |
| GET  | `/parallel?parentId=` | 该主会话的子会话列表（含终态、summary、files、mergedAt）          |
| GET  | `/parallel/one?id=`   | 单个子会话详情（面板冷启动）                                      |
| POST | `/parallel/cancel`    | `{ id }` → 取消子会话 run                                         |
| POST | `/parallel/merge`     | `{ id, force? }` → 手动重新归并（幂等，已归并则 no-op）           |
| POST | `/parallel/seen`      | `{ id, seen: true }` → 清除红点（只写 meta，不写 JSONL 正文）     |
| POST | `/parallel/delete`    | `{ id }` → 删除子会话（仅终态；运行中先 cancel）                  |

复用现有路由：`POST /cancel`、`POST /respond`、`GET /sessions/history?id=` 对子会话直接生效。

事件（`AgentEvent` 扩展）：

```ts
| { type: 'parallel_started'; task: ParallelTask }   // sessionId = parentId
| { type: 'parallel_updated'; task: ParallelTask }   // 状态/文件/锁/进度变化
| { type: 'parallel_merged'; parentId: string; childId: string; block: ParallelBlock }
| { type: 'parallel_removed'; parentId: string; childId: string }
```

- `parallel_*` 事件顶层带 `parentId` / `parallelId`，同时 `sessionId` 设为 `parentId`，便于桌面把「主会话相关」分组。
- 子会话自己的 `block` / `run_started` / `hitl` 事件仍用 `sessionId = childId`；桌面并行 store 识别到 childId 后接管，不再交给主 reducer。
- HITL：子会话的 `hitl` 事件进全局 `hitl-store`，弹窗标题带「并行 · <title>」；回答时带 child sessionId。子会话因此可以停下等审批，但不会静默卡死。

---

## 9. UI 设计

### 9.1 整体布局

标准模式（右栏常驻，空时隐藏）：

```text
┌────────────┬──────────────────────────────────────┬────┐
│ 左栏        │ 主会话 Transcript                    │ ▣  │ ← 并行方块栏 64px
│ 主会话      │   …                                  │ ▣  │
│  └ 并行 3   │   ┌──────────────────────────────┐   │ ▣  │
│            │   │ 并行结果卡 p-3  已完成  [查看] │   │    │
│            │   └──────────────────────────────┘   │    │
│            │  TaskStrip                           │    │
│            │  RunStatus                           │    │
│            │  Composer  [排队 | 并行]             │    │
└────────────┴──────────────────────────────────────┴────┘
```

专注模式：`FocusSidebar | 并行方块栏(56px) | Stage`；零子会话时方块栏整列隐藏，Stage 恢复原宽度。

### 9.2 Composer：排队 / 并行

- 仅当 `sessionOwnsRun(state, session.id)` 为真时出现分段控件：`[排队] [并行]`。
- 默认 `排队`（保持现有语义）；选择记在 `localStorage`，按主会话 id 作用域可选。
- 发送时：
  - 排队 → `POST /queue { text, sessionId }`，立即在 transcript 里以淡色「排队中」气泡回显（现有 `queued` 事件已有）。
  - 并行 → `POST /parallel { parentId: session.id, prompt }`，不污染主 transcript；输入框清空，方块栏立即出现一张 `starting` 方块，托盘提示「已派发并行任务 p-3」。
- 控件下方一行说明：`排队＝同一上下文继续；并行＝独立上下文，完成后归并摘要`。
- 附件：v1 并行发送暂不携带附件（按钮置灰并说明）；避免把附件解析复制进子会话。

### 9.3 右侧方块栏（ParallelRail）

`desktop/agent-desktop/src/main/ParallelRail.tsx`：

```text
┌────┐
│并行│  ← 折叠按钮 + 计数
├────┤
│ 1◉ │  running（旋转环）
│ 2✓ │  done（绿）+ 红点未看
│ 3! │  conflict/waiting_lock（琥珀）
│ 4× │  failed（红）
└────┘
```

- 方块 44×44，圆角，序号 = 该主会话子会话的稳定序号（创建顺序，不因完成重排）。
- 状态不只靠颜色：环 + 角标（`◉ ✓ ! ×`），`aria-label` 含序号、标题、状态。
- hover tooltip：任务摘要 + 已运行时长 + 改动文件数。
- 点击打开子会话面板；`Shift+Click` 或右键菜单：停止 / 重试 / 删除。
- 顶部计数 `N`；无子会话时整个栏 `display:none`。
- 折叠状态存 `localStorage`；折叠后保留一条 8px 的竖条+计数角标。

### 9.4 子会话面板（ParallelPanel）

右侧抽屉，宽度 `min(620px, 52vw)`，`role="dialog"`（非模态，主聊天仍可看）；窄屏（<900px）加背景遮罩并全宽。

```text
┌───────────────────────────────────────────────┐
│ 2 修复 runner 测试   ● 运行中   sonnet · 3m12s │
│ [停止] [重试] [关闭]                            │
├───────────────────────────────────────────────┤
│ [概览] [对话] [改动] [冲突]                     │
├───────────────────────────────────────────────┤
│ 任务：…                                        │
│ 当前：shell::exec pnpm test（1m20s）           │
│ 总结：…（完成后）                              │
│ 文件：src/a.ts +12 -3   note…                  │
│ 验证：…  遗留：…                               │
└───────────────────────────────────────────────┘
```

- **概览**：prompt、当前活动、summary、files 表、conflicts、locks、verification、remaining。
- **对话**：子会话完整 transcript。冷启动用 `GET /sessions/history?id=`，运行中直接吃 SSE 的 child 事件；复用 `tui-history.ts` 的 block→message 映射和 `Transcript` 的只读渲染子集。滚动位置不随主聊天变动。
- **改动**：子会话 apply_patch 工具块里的 `diff`，按文件聚合；底部显示真实 `+/-` 行数。
- **冲突**：时间线（`claim` / `preempt` / `conflict_detected` / `re-read`），让用户能判断为什么某次改动被拒绝。
- 面板头显示状态与耗时；`stop` 调 `/parallel/cancel`；`retry` 用同一 prompt 新建一个子会话（保留旧的作为记录）。
- 切换主会话时关闭面板（避免把 A 的子会话挂在 B 的界面上）。

### 9.5 归并卡片（主 transcript）

`ParallelCard.tsx`，在 `Transcript` 中作为普通 block 渲染：

```text
┌────────────────────────────────────────────────────┐
│ ▣ 并行会话 p-3 · 已完成          2 个文件 · 3m12s   │
│ 修复 workflow runner 的测试失败                     │
│ 定位到 retry 分支未清理 timer；已修复并补单测。      │
│ src/agent/runner.ts  +8 -2   test/workflow-runner…  │
│ [查看对话]  [让主会话处理]                           │
└────────────────────────────────────────────────────┘
```

- 点击「查看对话」打开面板；「让主会话处理」把 §6.1 的通知发进主会话（忙碌走 queue，空闲走 run）。
- 卡片是主会话 JSONL 里的 `{kind:'parallel'}` block，重启后仍存在。

### 9.6 托盘（完成提示）

`components/ParallelToast.tsx`，右下角、Composer 上方，最多 3 条堆叠：

- 终态且 `seen=false` 时出现，8s 自动消失（hover 暂停）。
- 内容：状态图标、标题、一行总结、`[查看] [知道了]`。
- 点击查看即 `POST /parallel/seen`；只点「知道了」也标记 seen，但方块栏保留记录。
- `role="status"` + `aria-live="polite"`，不抢焦点。

### 9.7 左栏嵌套组

`SessionList` 在选中的主会话行下方插入：

```text
主会话 · 修复构建失败
  └ 并行会话 · 3
      1 ◉ 修复 runner 测试        2m
      2 ✓ 补 README 示例          5m
      3 ✓ 更新类型定义            7m
```

- 只对当前选中的主会话展开（避免列表爆炸）；其它主会话行右侧显示小徽标 `▣2`。
- 子会话永远不进入顶层会话列表。
- 点击行打开面板；键盘可达。

---

## 10. 代码落点（改动面）

> 实施前先跑 `codemap --diff --ref main .`（或 `codemap --importers <file> --depth 2`）把影响面写进实施记录；本机无 codemap 时用 `git diff --stat` + `rg` 查调用点。

### host / kernel

| 文件                                            | 改动                                                                                                                         |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `tui/src/feed/session-state.ts`                 | `parentId` / `parallel` / `editLedger` / `inFlightTools` / `notices`                                                         |
| `tui/src/feed/parallel/`（新目录）              | `types.ts` `coordinator.ts` `resource-locks.ts` `shell-resources.ts` `context-snapshot.ts` `merge.ts` `prompt.ts` `tools.ts` |
| `tui/src/feed/api-run.ts`                       | 子会话 run 分支、`parallel` 选项、notices 注入、子会话状态回写、finish 收口                                                  |
| `tui/src/feed/api-session.ts`                   | 子会话不进入 `activeId` 切换；`newSession` 不受影响；删除级联                                                                |
| `tui/src/feed/feed.ts`                          | bind 并行端口、`parallel` API、`notices` 队列                                                                                |
| `tui/src/feed/types.ts`                         | `RunOptions.parallel`、`Feed.parallel` 方法                                                                                  |
| `tui/src/feed/events.ts`                        | 4 个 `parallel_*` 事件                                                                                                       |
| `tui/src/agent/composition.ts`                  | 并行 prompt 注入、per-run 工具过滤、`fileEdits` 传入 runner                                                                  |
| `tui/src/agent/runner.ts` / `runner-support.ts` | `notices` 队列（与 actionQueue 分开）、文件编辑时间戳                                                                        |
| `tui/src/agent/file-edit-ledger.ts`             | `updatedAt`；合并外部 notes 不改行数                                                                                         |
| `tui/src/agent/tool-executor.ts`                | 写工具的文件互斥、claim 校验、主会话抢占                                                                                     |
| `tui/src/agent/tools/desktop/shell.ts`          | build/test/install 命令走 `toolchain` 锁（含后台任务持有到 settle）                                                          |
| `tui/src/agent/tools/desktop/parallel.ts`（新） | 6 个 `parallel::*` 工具 + 调用方校验                                                                                         |
| `tui/src/agent/tools/desktop-tool-names.ts`     | 注册表补 6 个名字                                                                                                            |
| `tui/src/agent/desktop-ports/types.ts`          | `parallel` 端口                                                                                                              |
| `tui/src/local/history.ts`                      | `SessionMeta.kind/parentId/parallel` 解析与保存；`listSessions` 过滤                                                         |
| `tui/src/local/meta-db.ts`                      | 迁移 4 列、`listChildMetaSessions`、父过滤                                                                                   |
| `tui/src/host/parallel-routes.ts`（新）         | 7 条路由                                                                                                                     |
| `tui/src/host/http-host.ts`                     | 挂载路由                                                                                                                     |
| `tui/src/host/session-state.ts`                 | 新连接补发 `parallel_updated`（现存子会话）                                                                                  |
| `tui/src/agent/system-prompt.ts`                | 增加「运行时通知前缀」规则（与后台任务并列）                                                                                 |

### desktop

| 文件                                                             | 改动                                           |
| ---------------------------------------------------------------- | ---------------------------------------------- |
| `desktop/agent-desktop/src/agent/parallel-store.ts`（新）        | 子会话 Map、事件路由、hydrate、seen/未读、订阅 |
| `desktop/agent-desktop/src/agent/parallel-types.ts`（新）        | 与 host 对齐的视图类型                         |
| `desktop/agent-desktop/src/lib/parallel-format.ts`（新）         | 状态文本、耗时、文件行数、序号                 |
| `desktop/agent-desktop/src/main/ParallelRail.tsx`（新）          | 右侧方块栏                                     |
| `desktop/agent-desktop/src/overlays/ParallelPanel.tsx`（新）     | 抽屉与四个页签                                 |
| `desktop/agent-desktop/src/main/ParallelCard.tsx`（新）          | 主会话归并卡片                                 |
| `desktop/agent-desktop/src/components/ParallelToast.tsx`（新）   | 托盘                                           |
| `desktop/agent-desktop/src/sidebar/SessionList.tsx`              | 选中主会话下的嵌套组 + 徽标                    |
| `desktop/agent-desktop/src/main/Composer.tsx`                    | 忙碌时「排队 / 并行」分段控件与发送分支        |
| `desktop/agent-desktop/src/main/ChatPage.tsx`                    | 挂载 Rail                                      |
| `desktop/agent-desktop/src/App.tsx` / `Stage.tsx`                | 专注模式布局                                   |
| `desktop/agent-desktop/src/store/provider.tsx`                   | SSE 事件先过 ParallelStore，再进主 reducer     |
| `desktop/agent-desktop/src/agent/tui-types.ts` / `tui-bridge.ts` | 事件与 `/parallel*` 请求                       |
| `desktop/agent-desktop/src/styles/parallel-rail.css`（新）       | 方块栏                                         |
| `desktop/agent-desktop/src/styles/parallel-card.css`（新）       | 归并卡片                                       |
| `desktop/agent-desktop/src/overlays/parallel-panel.css`（新）    | 抽屉                                           |
| `desktop/agent-desktop/src/styles.css` / `overlays.css`          | 按既有顺序 `@import`（主壳 → 浮层）            |

---

## 11. 边界与失败处理

| 场景                                 | 行为                                                                                         |
| ------------------------------------ | -------------------------------------------------------------------------------------------- |
| 主会话在子会话运行中结束             | 子会话继续跑；归并时主会话空闲 → 静默写 history + 卡片。                                     |
| 主会话被取消                         | 不自动取消子会话（用户可能仍需要它的结果）；UI 在 rail 顶部提示「主会话已停止」。            |
| 子会话被取消                         | 释放全部声明/锁；保留已写文件和完整对话；状态 `interrupted`；无文件则不写主 history 通知。   |
| 子会话模型调用失败                   | 状态 `failed`；有文件仍归并「部分改动」提示；卡片与托盘可见。                                |
| 子会话请求 shell 审批                | HITL 进全局队列，弹窗标注「并行 · 标题」；无人回答则一直 park，不超时自动批准。              |
| host 重启                            | 子会话文件中的 running 状态标记为 `interrupted`；锁表清空；不自动恢复。                      |
| 同一文件被主会话抢写                 | 主会话直接写；子会话声明撤销并收到冲突通知；冲突时间线记录。                                 |
| 两个子会话写同一文件                 | 后申请者 `claim` 被拒绝，必须等/换文件；若绕过 claim 直接写，executor 返回冲突错误。         |
| `toolchain` 长时间占用               | 子会话等待超时（10 分钟）→ 工具错误，模型可改做只读工作或写进 remaining。                    |
| 模型忘记调用 `parallel::finish`      | 兜底：最后一段 assistant 正文截断 1200 字作为 fallback summary；卡片标注「自动摘录」。       |
| 并行发送带附件                       | v1 置灰并提示「并行任务暂不支持附件，请排队发送」。                                          |
| 主会话删除                           | 级联删除子会话 meta + JSONL；运行中的先 cancel。                                             |
| 旧客户端读到 `kind:'parallel'` block | 未知 block kind 被现有 mapper 忽略，不崩；顶层列表过滤由 host 做。                           |
| 并行功能关闭（配置开关）             | `parallel.enabled=false` 时 Composer 只显示排队，host `/parallel` 返回 503，已有记录仍可看。 |

---

## 12. 实施阶段与验证

### Phase 1 — host 核心（可独立验证）

1. session 模型：`parentId` / `kind` / `parallel` / `editLedger` / `notices` + JSONL/SQLite 迁移。
2. `ResourceLocks` + shell 分类 + 写工具互斥（先不开子会话，单测直接调）。
3. `POST /parallel` + 子会话 run + 特殊 prompt + `parallel::context/conflict_check/claim/release/finish`。
4. 归并：finish → 真实 files → 主 history 通知（忙碌/空闲两条路径）→ `parallel` block。
5. 重启恢复、取消、级联删除、HITL 路由。

验证：`pnpm --filter @waw/tui test`；新增单测覆盖锁、抢占、快照上限、归并预算、子会话隔离。

### Phase 2 — desktop 状态与 UI

1. `parallel-store` + SSE 路由 + hydrate。
2. Composer 分段控件与发送分支。
3. 右侧方块栏、抽屉面板、归并卡片、托盘、左栏嵌套。
4. 专注模式布局与窄屏遮罩。

验证：`pnpm --dir desktop/agent-desktop test`；然后 **在真实浏览器里验证**（`pnpm --dir desktop/agent-desktop dev` + `pnpm --filter @waw/tui host`）：

- 主会话运行中 → 排队 / 并行各发一条；
- 方块栏在视口内、不遮挡 Composer、不溢出；
- 面板打开/关闭、四个页签、停止/重试；
- 归并卡片位置、重启后仍在；
- 窄屏（375×812）下 rail 折叠、面板全宽；
- 深色/浅色主题对比度。

### Phase 3 — 回归与文档

- `pnpm --filter @waw/tui test`、`pnpm --dir desktop/agent-desktop test`、`pnpm lint`、`pnpm typecheck`。
- `docs/architecture.md` 补并行会话数据流；`docs/tui.md` 补 `parallel::*` 工具与锁语义。
- 不新增 CI 流程（仓库无 CI），以本地命令 + 浏览器验证为准。

### 回滚

- 代码层：`parallel.enabled` 默认随 desktop 开启；关闭后不注册 `/parallel`、不显示 UI，现有排队语义不变。
- 数据层：SQLite 迁移是新增列，旧代码忽略；JSONL 新字段对旧解析器透明；子会话文件可直接删。
- 回调：删除 `parent_id` 非空的 meta 行与 JSONL 即可清空所有并行记录。

---

## 13. 明确不做（v1）

- 不做 worktree / 分支隔离（共享工作区 + claim + 锁）。若后续需要强隔离，再加 `isolation: 'worktree'`，归并改为分支提示。
- 不做由主 agent 主动 spawn 并行会话（只做用户触发）。`parallel::*` 工具只对子会话可见。
- 不做并行会话之间的消息通信（只能通过文件与主会话归并）。
- 不做跨设备/跨 host 的并行会话（host 进程内）。
- 不做附件、语音、图片输入进子会话。
- 不做自动删除已完成子会话。

---

## 14. 实现决策（已落地）

1. **锁的保守程度**：v1 用一把 workspace 级 `toolchain` 锁串行 build/test/install。并行任务编译时会排队并显示 `waiting_lock`，不静默重试；有实际痛点再按命令细分。
2. **归并是否自动唤醒主会话**：不自动起 run。主会话忙碌时结果进入 `notices`（随下一轮模型上下文投递），空闲时只写一条 user 级通知；UI 侧用合并卡片展示，由用户决定是否让主会话接着处理。
3. **子会话模型**：继承 host 会话模型（不把 desktop Hub 的模型 id 传给 host，避免 404）；子会话的 `parallel::*` 工具仅对子会话可见。

## 15. 实现与验证记录

- 代码落点：`tui/src/feed/parallel/`（coordinator / tools / locks / context-snapshot）、`tui/src/feed/api-run.ts`、`tui/src/feed/api-session.ts`、`tui/src/local/{history,meta-db}.ts`、`tui/src/host/parallel-routes.ts`；desktop `src/agent/{parallel-store,parallel-types,tui-bridge,tui-feed-map}.ts`、`src/main/{ParallelRail,ParallelCard,Composer}.tsx`、`src/overlays/ParallelPanel.tsx`、`src/sidebar/ParallelSessionRows.tsx`。
- 自动化：`pnpm --filter @waw/tui test`（174 文件 / 1763 用例）、desktop `pnpm test`（44 文件 / 320 用例）、两侧 typecheck / build、定向 ESLint 全绿。新增 coordinator 用例覆盖：未知父会话拒绝、有界归并、跨子会话写冲突、provider 失败不伪造总结。
- 浏览器实测（http://127.0.0.1:5190 + host :5191）：运行中显示「排队 / 并行」；子会话方块状态 `启动中 → 运行中 → 已完成`；右侧方块栏、合并卡片、左栏嵌套行、子会话抽屉（总结/验证/冲突/完整对话/工具）均正常；960px 宽度无横向溢出。
- 已知现状：根 `pnpm build` 在 `services/agent-service` 因 `LlmStreamItem` 与 `@waw/llm-compat` 的 `LlmStreamUsage` 漂移而失败（`cc62bb58` 遗留，非本次改动）；本次只跑 TUI/desktop 构建。
