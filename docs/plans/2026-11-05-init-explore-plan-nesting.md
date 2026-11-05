# /init、explore 工作流与 Plan 子任务 — 设计方案

> 2026-11-05 · 状态：**待确认**（Q74 计划先行）  
> 目标表面：`desktop/agent-desktop`（UI）+ `tui`（host / 内置插件）。web 运行时只保证数据兼容，不在本轮改造范围。

> **2026-11-05 修订（已落地）：`/init` 改为模型驱动，不再有确认面板。**
>
> 原因：面板扫描的是**宿主进程**的 `workspaceRoot`，与「当前会话实际绑定的工作区」可能是两个目录（远程 `ssh://` 会话尤其如此）。实测中用户在 `/init` 面板里勾选的是本机 `tui/`，随后模型却在远程 `SVCFusion` 上执行——面板给出的「项目认知」和目标工作区根本不是同一份，这正是「工作区混乱」的直接来源。由用户挑选扫描范围，本身也违背「模型自己获取信息」的定位。
>
> 现行为：`/init [关注范围]` 在 `desktop/agent-desktop/src/slash/tui-commands.ts` 直接展开为 `initInstruction()` 的只读 prompt（`src/slash/instructions.ts`），立即进入 run；模型用 `fs::list_dir` / `fs::read_file` / `shell::exec`（`rg --files`、`sed`、`wc`）在**会话真实工作区**里自行梳理，只读、不写文件、不改 git、不装依赖、不部署。删除物：`overlays/InitPanel.tsx`、`overlays/init-panel.css`、`slash/init-instruction.ts`（含单测）、`tui/src/host/init-routes.ts`、`tui/src/host/init-scan.ts`（含单测）、`DialogKind` 的 `'init'`、ui-slot `dialog.init`、跨端类型 `TuiInitScan`。
>
> 下文第 1 节保留原始设计，仅作历史对照；以本节为准。

---

## 0. TL;DR

| 特性        | 落点                                                                                    | 关键机制                                                                     |
| ----------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `/init`     | desktop slash + overlay；host `GET /init/scan`                                          | 宿主只读扫描 → 分类/模块/符号/读写点 → 用户勾选确认 → 结构化 prompt 交给模型 |
| explore     | workflow 插件内置模板（`explore` / `explore-quick`）+ 任务面板                          | Run 完成 → `host.wake()`；会话忙则进 `ActionQueue` 排队，空闲则直接起跑      |
| Plan 子任务 | shared-types 可选字段 + plan 插件 `add_todo` + host `/plan/*` + PlanPanel 阶段分组/嵌套 | 不迁移存储；`parentId` / `kind:'group'` 表达“子计划 / 子任务”                |

统一原则：

1. **不新增存储引擎**。Plan 仍是 `<workspace>/.waw/plans/<sessionId>.json`；workflow 模板仍是 `<configDir>/workflows/*.json`。
2. **契约先落 `@waw/shared-types`**，扩展字段全部 optional，旧文件、旧 web 代码继续可读。
3. **host 是运行时真相**，UI 只做缓存展示；UI 的写操作一律走 host 路由，不直接读写浏览器侧文件。
4. **不自动烧模型**：`/init` 必须经过一次轻量确认才发 prompt；explore 的“完成后唤醒”在 UI 上可见、可关闭。

---

## 1. `/init` — 项目认知

### 1.1 交互流程

```
用户输入 /init [想了解的指定部分]
        │
        ├─ desktop: dispatchTuiSlash('init', scope) → { kind:'init', scope }
        │
        ▼
InitPanel（overlay）
  ├─ 自动 GET /init/scan（工作区、深度 2）
  ├─ 左栏：分类（目录/包）复选，显示文件数
  ├─ 中栏：模块列表（选中分类下），每项显示导出的模块/方法名
  ├─ 下栏：读写点摘要（读文件 / 写文件 / 网络 / DB），可展开 file:line
  ├─ 输入框：补充问题 / 指定部分（`/init xxx` 时预填，并按名称自动勾选）
  └─ [开始认知]
        │
        ├─ 会话空闲 → POST /run（prompt = buildInitPrompt(...)）
        └─ 会话在跑 → POST /queue（排队到模型，现有 ActionQueue 语义）
```

`/init` 不带参数也可用：面板展示全仓分类，用户勾选后开始。`/init <部分>` 只是预填 + 自动匹配，不跳过确认。

### 1.2 宿主扫描（只读、确定性、有上限）

新增 `GET /init/scan?path=&depth=`（`tui/src/host/init-routes.ts`），纯逻辑在 `tui/src/host/init-scan.ts`：

```ts
export interface InitScan {
  root: string
  scannedAt: string
  /** 首个路径段为分类；services/packages/desktop/native 等取“组/成员”两段。 */
  categories: Array<{ name: string; dirs: number; files: number }>
  /** 有导出的源码文件，最多 240 个。 */
  modules: Array<{
    path: string
    language: string
    entry: boolean // index.* / package main / main.go / cli.*
    exports: string[] // export function/class/const/interface/type；Go func/type
    imports: string[] // 最多 12 条
  }>
  /** 关键读写点，最多 120 条。 */
  ioPoints: Array<{
    kind: 'read_file' | 'write_file' | 'network' | 'db' | 'shell'
    file: string
    line: number
    snippet: string
  }>
  manifests: Array<{ path: string; name?: string; scripts?: string[] }>
  truncated: boolean
}
```

实现约束：

- 文件枚举优先 `rg --files`（遵守 `.gitignore`），失败时退化为有上限的递归遍历。
- 默认排除 `node_modules,dist,.git,coverage,.turbo,.codemap,desktop/vscode`（上游 VS Code 树太大）。
- 上限：5000 文件 / 240 模块 / 15 符号每模块 / 120 读写点；超限 `truncated: true`，UI 明示“仅抽样”。
- 符号与读写点用正则抽取，**不解析 AST**；结果只用于“确认”，最终结论由模型用 `code::map` + `rg` + `read_file` 复核。
- 纯函数 + 临时目录单测；不写任何文件。

### 1.3 Prompt 模板

`desktop/agent-desktop/src/slash/init-instruction.ts`（纯函数，可单测）：

```ts
export function buildInitPrompt(input: {
  scope: string // 用户指定的部分，可为空
  scan: InitScan
  selectedCategories: string[]
  selectedModules: string[]
  question?: string
}): string
```

正文结构与约束：

1. 宿主扫描摘要（分类 / 模块 / 符号 / 读写点，注明“可能过期”）。
2. 用户关注范围与补充问题。
3. 要求模型：`code::map structure` 复核分类 → `code::map deps/importers` 追链路 → `shell::exec` + `rg` 验证方法名与调用点 → `fs::read_file` 读关键文件。
4. 输出（≤120 行）：项目一句话 / 目录分类地图 / 模块与方法（`file:line`）/ 关键读写点 / 主链路走向 / 未验证项与风险。
5. 硬约束：**只读、不改文件**；不确定的标注“未验证”；不要粘贴大段源码。

### 1.4 UI

新增 `desktop/agent-desktop/src/overlays/InitPanel.tsx` + `overlays/init-panel.css`，通过 `Dialogs` 的 `dialog.kind === 'init'` 挂载：

- 宽度约 `min(1040px, 92vw)`，两栏 + 底部操作区；小视口改为纵向滚动。
- 分类复选改变时，模块列表即时过滤；模块行显示 `path` 与符号 chip。
- 底部：读写点计数 chip + 输入框 + `开始认知` / `取消`。
- 扫描失败或 host 未连接：显示原因 + `重试`，不阻塞输入。

### 1.5 涉及文件

| 文件                                                  | 变更                                       |
| ----------------------------------------------------- | ------------------------------------------ |
| `tui/src/host/init-scan.ts`                           | 新增：纯扫描                               |
| `tui/src/host/init-routes.ts`                         | 新增：`GET /init/scan`                     |
| `tui/src/host/http-host.ts`                           | 接线路由                                   |
| `desktop/agent-desktop/src/overlays/InitPanel.tsx`    | 新增：确认面板                             |
| `desktop/agent-desktop/src/overlays/init-panel.css`   | 新增：样式（在 `overlays.css` 按归属插入） |
| `desktop/agent-desktop/src/slash/init-instruction.ts` | 新增：prompt 构造（纯函数）                |
| `desktop/agent-desktop/src/slash/tui-commands.ts`     | 新增 `init` 命令与 `{kind:'init'}`         |
| `desktop/agent-desktop/src/store/api.ts`              | 处理 `init` 结果（打开面板 / 排队发送）    |
| `desktop/agent-desktop/src/components/Dialogs.tsx`    | 挂载新 dialog                              |
| `desktop/agent-desktop/src/agent/tui-bridge.ts`       | `tuiInitScan()`                            |
| `docs/tui.md`（如适用）                               | 记录 `/init` 与扫描接口                    |

---

## 2. explore 工作流

### 2.1 内置模板（不落盘）

新增 `tui/src/plugins/workflow/builtin-templates.ts`，导出两张 ComfyUI API 图：

- `explore`：定位 → 追踪 → 综合（3 个 Agent 阶段）
- `explore-quick`：定位 → 综合（2 个阶段，成本更低）

`WorkflowTemplateStore` 增加“内置模板合并”能力：

- `list()` = 磁盘模板 + 未被同名文件覆盖的内置模板；内置项带 `builtin: true`。
- `get(id)` 先读磁盘，再回退内置。
- `update(id)` 对内置模板写入一份磁盘副本（shadow），此后以用户副本为准。
- 删除磁盘副本即恢复内置模板。**不产生种子文件、不改动用户目录。**

图结构（`explore`）：

```json
{
  "1": { "class_type": "InputText", "inputs": { "text": "" }, "_meta": { "title": "探索主题" } },
  "2": { "class_type": "Agent", "inputs": { "prompt": ["1", 0], "system": "<LOCATE>" } },
  "3": {
    "class_type": "TextCombine",
    "inputs": { "text_a": ["1", 0], "text_b": ["2", 0], "separator": "\n\n---\n\n" }
  },
  "4": { "class_type": "Agent", "inputs": { "prompt": ["3", 0], "system": "<TRACE>" } },
  "5": {
    "class_type": "TextCombine",
    "inputs": { "text_a": ["3", 0], "text_b": ["4", 0], "separator": "\n\n---\n\n" }
  },
  "6": { "class_type": "Agent", "inputs": { "prompt": ["5", 0], "system": "<SYNTH>" } },
  "7": { "class_type": "Output", "inputs": { "key": "report", "value": ["6", 0] } }
}
```

三个 system prompt 的分工：

- `LOCATE`：用 `code::map structure` 给目录/分类，用 `rg` 找符号与文件，产出候选入口与相关文件清单。
- `TRACE`：对候选文件用 `code::map deps/importers` + `rg` 追调用链、数据流、读写点；每条结论带 `file:line`。
- `SYNTH`：合并前两段，输出「机制/策略/链路/读写点/风险/未验证」结构化报告；只读，不改文件。

`workflow::explore` 便捷工具（同插件注册）：`{ topic, depth?: 'quick'|'deep', notify?: boolean }` → 选模板并 `runs.start()`，返回 run 摘要。

### 2.2 完成唤醒 / 忙时排队

扩展现有 `WorkflowResources`：

```ts
export interface WorkflowResources {
  // …现有字段
  /** Run 进入终态后是否把结果唤醒到绑定的会话。默认 'none'。 */
  notify?: 'none' | 'wake'
}
```

`WorkflowRuns` 依赖新增 `wake(task, sessionId)`（由插件工厂注入 `host.wake`）：

- `completed` 且有 `outputs.report`：拼一条唤醒消息；
- `failed`：只发一行失败原因，便于模型决定是否重试；
- `cancelled`：不唤醒。
- 唤醒结果记到 `WorkflowRunSummary.notified` / `wakeError`，任务面板可见。

唤醒消息（截断到 ~6k 字符）：

```
[explore] 代码探索完成：<topic>
状态：completed · 耗时：1m23s
报告：
<report>
（完整节点进度在「任务」面板；结论请自行用 code::map / rg 核实到 file:line。）
```

`host.wake` 的现有语义正好满足需求：目标会话有 run → `state.queue.push(task)`（同轮内被消费，绝不覆盖）；空闲 → `api.run(task, { sessionId })`。不需要新队列。

路由 `POST /workflow/run` 的资源合并改为：

```ts
resources = { ...template.resources, ...(body.resources ?? {}) }
```

这样 UI 只传 `{ notify:'none' }` 不会丢掉模板的 `timeoutSec` 等资源。

### 2.3 任务面板（新 UI）

新增 `desktop/agent-desktop/src/main/TasksPanel.tsx`（dialog `tasks`）+ `styles/tasks.css`：

```
┌ 任务 ────────────────────────────────────────────────┐
│ 新建探索                                            │
│ [主题………………]  深度(快速/深入)  ☑完成后唤醒模型      │
│ [开始探索]                                          │
├ 进行中 / 排队 ───────────────────────────────────────┤
│ ● explore  <topic>   运行中 2/6  [取消]              │
│ ○ explore  <topic>   排队中（当前对话结束后执行）     │
├ 已完成 ──────────────────────────────────────────────┤
│ ✓ explore  <topic>   1m23s   [看报告] [再跑] [发给模型]│
└──────────────────────────────────────────────────────┘
```

- 入口：`ModeDock` 增加“任务”按钮（标准/专注两种模式都可达）；`/explore` 打开面板；Plan 行上的“转为探索”预填主题。
- 状态：`workflow_run_updated` 事件驱动；有非终态 Run 时 2s 轮询进度（与 `WorkflowsPanel` 一致）。
- “发给模型”：未勾选自动唤醒时，手动把报告 `tuiQueue()` / `send()`。
- 面板内置“内置模板”标识；不提供图编辑器（Canvas 仍未移植）。

### 2.4 涉及文件

| 文件                                                    | 变更                                     |
| ------------------------------------------------------- | ---------------------------------------- |
| `tui/src/plugins/workflow/builtin-templates.ts`         | 新增：两张内置图 + 三段 system prompt    |
| `tui/src/plugins/workflow/templates.ts`                 | 内置模板合并 / shadow / `builtin` 标记   |
| `tui/src/plugins/workflow/types.ts`                     | `WorkflowResources.notify`、run 摘要字段 |
| `tui/src/plugins/workflow/runs.ts`                      | 终态唤醒 + 记录结果                      |
| `tui/src/plugins/workflow/tools.ts`                     | `workflow::explore` 工具                 |
| `tui/src/plugins/workflow/index.ts`                     | 注入 `wake`                              |
| `tui/src/host/workflow-routes.ts`                       | resources 合并；透传 notify              |
| `desktop/agent-desktop/src/main/TasksPanel.tsx`         | 新增：任务面板                           |
| `desktop/agent-desktop/src/styles/tasks.css`            | 新增：样式                               |
| `desktop/agent-desktop/src/agent/workflow-run-store.ts` | 查询辅助（按会话、活跃计数）             |
| `desktop/agent-desktop/src/agent/tui-bridge.ts`         | 已存在 run 接口，补 notify 参数          |
| `desktop/agent-desktop/src/sidebar/ModeDock.tsx`        | “任务”入口                               |
| `desktop/agent-desktop/src/slash/tui-commands.ts`       | `/explore [topic]`                       |

---

## 3. Plan 子任务 / 子计划

### 3.1 数据模型（全部 optional，向后兼容）

`@waw/shared-types/src/session.ts` 与 `tui/src/plugins/plan-goal/store.ts` 同步扩展：

```ts
export interface PlanTodoItem {
  // …现有字段
  /** 父项 id；省略 = 顶层项。 */
  parentId?: string
  /** 'task'（默认）= 可执行项；'group' = 子计划分组，本身不推进。 */
  kind?: 'task' | 'group'
}
```

**不变量**（在 `plugins/plan/mutations.ts` 中集中实现）：

1. 最大嵌套深度 2（顶层 → 子项 → 孙项）；超过则拒绝并返回原因。
2. `group` 不能是 `currentTodo`；`currentTodo` 只在**叶子任务**中按 `order` 选择。
3. `group` 的状态由子项推导：全部 completed/skipped → completed；否则 pending。
4. 关闭一个叶子后，自动把下一个 pending 叶子设为 `in_progress`。
5. 删除父项级联删除全部后代；重排 `order` 时保持子树连续。
6. 既有 `mustCompleteAllDone` 只看叶子。

### 3.2 模型工具

- 新增 `cmd::plan::add_todo`：
  ```ts
  { title: string, parentId?: string, kind?: 'task'|'group', stage?: 'locate'|'implement'|'verify', mustComplete?: boolean }
  ```
- `cmd::plan::update_todo`：允许改 `title/status/stage`；完成 group 时要求其子项全部关闭（否则拒绝）。
- `cmd::plan::delete_todo`：级联删除；返回删除数量。
- `summaryForModel` 保持只暴露 `currentTodo`，但 `currentTodo` 永不指向 group。

### 3.3 宿主 API（供 UI 编辑）

plan 插件声明模块 api（随模块开关一起失效）：

```ts
api.modules.declare({
  id: 'plan',
  api: { read, addTodo, updateTodo, deleteTodo, setStatus }, // 内部复用同一套 mutations，并 emit plan_updated
})
```

新增 `tui/src/host/plan-routes.ts`：

| 方法   | 路径           | 请求                                                          | 返回           |
| ------ | -------------- | ------------------------------------------------------------- | -------------- |
| `GET`  | `/plan`        | `?sessionId=`                                                 | `{ ok, plan }` |
| `POST` | `/plan/todo`   | `{ sessionId, op:'add'\|'update'\|'delete', … }`              | `{ ok, plan }` |
| `POST` | `/plan/status` | `{ sessionId, status:'active'\|'paused'\|'done'\|'cleared' }` | `{ ok, plan }` |

模块关闭时返回 503（与 `/workflow/*` 一致），不伪装成空计划。UI 收到响应后 `syncPlanFromServer`；同时插件照常广播 `plan_updated`，其他客户端也能对齐。

### 3.4 PlanPanel UI

重做 `desktop/agent-desktop/src/main/PlanPanel.tsx`（保持折叠头部摘要）：

- 展开后按阶段分组：`理解 (locate)` / `修改 (implement)` / `验证 (verify)`。
- 每个阶段标题右侧 `+ 任务` / `+ 子计划`，点击出现行内输入（Enter 提交，Esc 取消）。
- 每行：状态 glyph、标题、`+ 子项`（叶子/一层 group 可用）、`×` 删除（二次点击确认）、`→ 探索`。
- 子项缩进渲染；group 行显示 `计划` chip 与子项进度 `2/5`，本身不可标记完成。
- 已完成项仍可折叠；全部完成后 30s 自动隐藏（保留现有行为）。
- 旧的 `parentId` 缺失项按顶层渲染；未知 `stage` 落到“理解”。

纯 helpers（`desktop/agent-desktop/src/lib/plan-tree.ts`）负责：按阶段分组、树构建、后代进度、可添加判定；带单测，组件只做渲染。

### 3.5 涉及文件

| 文件                                            | 变更                                      |
| ----------------------------------------------- | ----------------------------------------- |
| `packages/shared-types/src/session.ts`          | `parentId` / `kind` 可选字段              |
| `tui/src/plugins/plan-goal/store.ts`            | 同步类型                                  |
| `tui/src/plugins/plan/mutations.ts`             | 新增：嵌套/推进/级联/分组推导             |
| `tui/src/plugins/plan/tools.ts`                 | 复用 mutations；新增 `add_todo`           |
| `tui/src/plugins/plan/index.ts`                 | 声明模块 api                              |
| `tui/src/host/plan-routes.ts`                   | 新增：UI 编辑接口                         |
| `tui/src/host/http-host.ts`                     | 接线路由                                  |
| `desktop/agent-desktop/src/main/PlanPanel.tsx`  | 阶段分组 / 嵌套 / 行内新增                |
| `desktop/agent-desktop/src/lib/plan-tree.ts`    | 新增：树与阶段纯逻辑                      |
| `desktop/agent-desktop/src/slash/plan-store.ts` | `applyPlanSnapshot()`                     |
| `desktop/agent-desktop/src/agent/tui-bridge.ts` | `tuiPlanAddTodo` / `tuiPlanUpdateTodo` 等 |
| `desktop/agent-desktop/src/styles/chat.css`     | 嵌套、阶段头、行内输入样式                |

---

## 4. 影响面与风险

- **协议/类型**：`SessionPlan` 只加可选字段，web 的 `PlanPanel` 与 agent-service 的 plan service 不需要同步改动即可继续工作；若 web 侧对 plan 做严格 schema 校验，需要补 ignored 字段（已确认当前为普通 JSON 读写，无严格校验）。
- **Workflow 资源合并**：`resources = template.resources` 改为浅合并，行为变化仅在于 UI 可覆盖单项；旧调用不传 resources 时结果不变。
- **唤醒成本**：`notify:'wake'` 会自动触发一次模型 turn。默认仅 explore 模板开启，UI 复选框可见；普通模板默认 `none`。
- **单进程执行**：explore 的 3 个 Agent 阶段共用宿主进程，长任务会占用事件循环/模型配额；用 `timeoutSec` 与 `maxConcurrent=1` 限制（模板 resources 预置）。
- **上游 VS Code 树**：扫描默认排除 `desktop/vscode`，避免 /init 被 1.3 万文件淹没；用户可显式选择该目录（深度受限）。
- **Plan 文件跨运行时**：TUI 的 `.waw/plans/<sessionId>.json` 与 web 共享布局；本轮不对 web 的写入路径做嵌套支持，web 写入的旧计划仍可在桌面展开（顶层）。

## 5. 回滚

- 全部为增量改动，无数据库迁移、无文件格式版本升级。
- 回滚 = revert 对应 commit；旧代码读取带 `parentId/kind` 的 plan 文件会忽略未知字段，按顶层项展示，不会损坏数据。
- 内置 workflow 模板是虚拟合并，不写用户目录；若用户通过 UI 编辑过内置模板，磁盘上会留一份 shadow JSON，删除即可恢复内置。
- `/init` 与任务面板是新增入口，移除后不影响既有 slash/工作流页。

## 6. 验证计划

**单测**

- `tui/src/host/init-scan.test.ts`：临时目录分类、入口识别、上限与排除、非法路径。
- `tui/src/plugins/workflow/builtin-templates.test.ts`：两张图 `validateWorkflowPrompt` 通过、输出键为 `report`。
- `tui/src/plugins/workflow/runs.test.ts`：completed/failed/cancelled 的 notify 行为；wake 被拒绝时记录原因。
- `tui/src/plugins/plan/mutations.test.ts`：嵌套添加、叶子推进、group 推导、级联删除、深度限制、旧格式兼容。
- `desktop/agent-desktop/src/lib/plan-tree.test.ts`：阶段分组、树构建、后代进度。
- `desktop/agent-desktop/src/slash/init-instruction.test.ts`：选中范围/空范围/截断扫描的 prompt 结构。

**构建**

```bash
pnpm --filter @waw/shared-types build
pnpm --filter @waw/tui test
pnpm --filter @waw/tui build
pnpm --dir desktop/agent-desktop test
pnpm --dir desktop/agent-desktop build
```

**真实验证**（桌面壳的 8787 等价环境）

```bash
pnpm --filter @waw/tui host
pnpm --dir desktop/agent-desktop dev   # http://127.0.0.1:5190/
```

逐项确认：`/init` 面板几何（视口内、不遮挡、可滚动）、勾选过滤、排队发送；`/explore` 运行/排队/取消/唤醒消息；Plan 阶段分组、行内新增子项、级联删除、刷新后状态一致。

## 7. 实施顺序

1. `shared-types` + plan store/mutations + 单测（纯逻辑，先稳住数据模型）。
2. plan 模块 api + host `/plan/*` + desktop bridge/store。
3. PlanPanel 阶段分组/嵌套 UI + 样式。
4. workflow 内置模板 + notify/wake + 单测。
5. workflow 路由资源合并 + desktop 类型/桥接。
6. TasksPanel + dialog + 入口 + `/explore`。
7. init-scan + `/init/scan` + 单测。
8. InitPanel + `/init` + prompt builder + 单测。
9. 全量构建 + 5190 真实验证 + 文档同步。

每步可独立提交；第 3、6、8 步完成后各做一次桌面壳目视验证，避免最后集中返工。
