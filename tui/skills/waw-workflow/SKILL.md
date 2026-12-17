---
name: waw-workflow
description: 工作流（workflow::*）使用指南：按需加载工具、发现节点、管理模板、增量改图、校验、填参运行与查询结果，以及图设计要点与常见避坑。
---

# 工作流图与模板

## 先加载工具（`workflow::*` 默认按需）

`workflow::*` 属于按需内置扩展包，默认不在 `tools[]` 里：

1. `tool::search { q: "workflow" }` 看简报；
2. `tool::load` 加载需要的工具（如 `workflow::list_nodes`、`workflow::run` 等）；
3. 加载后直接调用；同一会话内加载过就不必重复 load。

不了解工具/工作流/插件用法时先读对应技能书（`waw-tools` / `waw-plugins` / `waw-workflow`），不要翻仓库源码猜参数。

## 工具全表（14 个，按用途分组）

### 节点发现

| 工具                      | 用途                                                                                      | 关键参数             |
| ------------------------- | ----------------------------------------------------------------------------------------- | -------------------- |
| `workflow::list_nodes`    | 列出可用节点类型（`class_type` / 分类 / 输入输出类型）；建图前先看                        | `category?` `q?`     |
| `workflow::get_node_info` | 取单个节点完整 `INPUT_TYPES` / `RETURN_TYPES`（对齐 ComfyUI object_info）；已知类名直接查 | `class_type`（必填） |

### 模板管理

| 工具                        | 用途                                                                                   | 关键参数                                                |
| --------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `workflow::list_templates`  | 列已保存模板（id / 名称 / 说明 / 更新时间 / 节点数 / 是否内置）；`q` 可过滤            | `q?`                                                    |
| `workflow::get_template`    | 读单个模板完整内容（含 prompt 图）；改图前先取                                         | `templateId`（必填）                                    |
| `workflow::save_template`   | 把校验通过的图存为新模板（出现在「工作流」页）                                         | `name` `prompt`（必填）`description?`                   |
| `workflow::update_template` | 整体替换名称、说明或整张图（至少给一项）                                               | `templateId`（必填）`name?` `description?` `prompt?`    |
| `workflow::patch_template`  | 对现有模板增量打补丁（推荐改图方式），返回 `applied` / `skipped` / `errors` 与校验结果 | `templateId` `ops`（必填）`validateAfter?`（默认 true） |

`patch_template` 的 `ops` 是顺序执行的数组，每条必须带 `op` 与 `nodeId`：

- `addNode`：`class_type`（必填）、`inputs?`、`title?`、`onExists?`（`error` 默认 / `overwrite`）
- `removeNode`：`strict?`（下游仍引用时报错，默认剥离引用）
- `renameNode`：`newId`（必填）、`updateLinks?`（默认 true）
- `setInput`：`field`、`value`
- `setLink`：`field`、`src`、`slot?`（默认 0）
- `removeInput`：`field`
- `updateNode`：`inputs?`、`title?`、`replaceAll?`

补丁后若校验未通过，工具会报告结果而不写回模板，按 `validation.errors` 修正后重新 patch。

### 图构连与校验

| 工具                   | 用途                                                                          | 关键参数                             |
| ---------------------- | ----------------------------------------------------------------------------- | ------------------------------------ |
| `workflow::build_link` | 构造 ComfyUI 风格边引用 `[srcNodeId, outputSlot]`，写进目标节点 `inputs` 字段 | `src_node_id` `slot`（必填）         |
| `workflow::validate`   | 校验整图（拓扑/必填输入/槽位类型/成环）；提交 run 或存模板前应调用            | `templateId?` 或 `prompt?`（二选一） |

`workflow::validate` 传 `templateId` 时自动读取该模板的图校验，免回填整图；既无 `prompt` 也无 `templateId`、或传空串/空对象会报错，不要反复空调用。

### 填参、运行与结果查询

| 工具                  | 用途                                                                                                         | 关键参数                                                                        |
| --------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| `workflow::run`       | 提交 Run（两种方式：`prompt` 整图 或 `templateId` 自动读图，优先 templateId）；返回提交快照 `status: queued` | `templateId?` `prompt?` `sessionId?` `memoryMb?` `timeoutSec?` `maxConcurrent?` |
| `workflow::fill_run`  | **模板填参专用**：当前会话已绑定模板时只填可编辑入参 `fills`（键为 `nodeId.field`），系统用模板图提交        | `fills`（必填）`note?`                                                          |
| `workflow::explore`   | 用内置探索模板调查代码（定位 → 追踪 → 综合，只读，结论带 file:line）；完成后默认唤醒当前会话                 | `topic`（必填）`depth?`（`quick` / `deep` 默认）`notify?`（默认 true）          |
| `workflow::get_run`   | 查某次 Run 的当前状态、进度、节点与 outputs；`runId` 省略 = 本会话最新                                       | `runId?` `includeOutputs?`（默认 true）                                         |
| `workflow::list_runs` | 列本会话的 Run（新的在前）：id、状态、进度、错误；不返回 outputs                                             | `limit?`（默认 10，上限 50）                                                    |

`fill_run` 依赖会话绑定：先用 `workflow::run` 传 `templateId` 跑一次（或从「工作流」页运行）建立绑定，否则会报「当前会话未绑定工作流模板」。新提交后绑定更新。

## 节点类型速查

节点以 ComfyUI API 格式存储：`prompt` 是 `nodeId → { class_type, inputs, _meta? }` 的对象；`inputs` 里的值是字面量或边引用 `[srcNodeId, outputSlot]`。实际清单与 schema 以 `workflow::list_nodes` / `workflow::get_node_info` 为准，常见类型：

- **input**：`InputText`（STRING）、`InputJson`（JSON）、`InputInt`（INT）、`InputFloat`（FLOAT）、`InputBoolean`（BOOLEAN）——可被 `fill_run` 填参；
- **agent**：`Agent`（`prompt` 必填，`system?`，`model_id?`；输出 `AGENT_REPLY`/`STRING`，隔离的对话写入绑定 session）、`AgentDag`（按 `spec` 依赖图并行派发隔离子 agent，`system?` `integration_prompt?` `integration_system?` `model_id?` `deny_tools?`）、`DynamicAgents`（外层图静态、节点内部动态：编排 Agent 用运行内工具 `agent::dispatch` 在运行中下发子 Agent，`prompt` `system?` `model_id?` `max_concurrent?` `max_nodes?` `max_depth?` `deny_tools?` `wait_timeout_sec?`；输出 `result`(JSON) / `report`(STRING) / `message`(STRING)）、`Tool`（单次调用已注册工具：`name` 必填，`args?`）；
- **output**：`Output`（`value` 必填，`key?` 作为 Run outputs 的键名）；
- **text**：`TextCombine`（`text_a` `text_b` `separator?`）、`TextTemplate`（`template` + `vars` JSON，`{{key}}` 替换）；
- **json / logic / utils**：`JsonGet`（`value` + `path` 点路径如 `a.b.0`）、`Switch`（`condition` 为真取 `a` 否则 `b`）、`Assert`（`condition` 为假整个 run 失败；`message?` `after?` 仅排先后）、`Note`（透传 `value`，`note?` 注释）。

内置模板：`explore`（定位→追踪→综合）、`explore-quick`（定位→综合）、`preflight-audit`（规划前审计：`DynamicAgents` 编排 + 动态子 Agent，`notify: 'wake'`，可手动 run）、设计并行模板（`trigger: 'design-tree'`，只能由执行树启动，不能手动 run）。

`DynamicAgents` 的 `agent::dispatch` 是**运行内工具**：只注入该节点派发的编排/子 Agent 的上下文（不进 `tools[]`、不进工具目录），节点结束即消失。`action` 取 `dispatch`（默认，立即返回）/ `wait`（可带 `ids`）/ `status`；超并发、总数、层级上限返回错误与原因。动态子 Agent 在进度里显示为节点内的子进度行（`role: 'dynamic'`）。

`task` / `tasks` 可带 `dependsOn`（必须先完成的节点 id）：只能指向已提交的节点，或**本批中排在前面的节点**（自依赖与成环因此不可表达，违反时整批拒绝、不建节点）。依赖未满足时节点停在 `blocked`，依赖完成后自动 `queued`，依赖失败/跳过则本节点结算为 `skipped` 并带原因。用它把「采集 → 每条候选的三个复核视角」一次串成 DAG。

## 设计要点

- **先校验再存/跑**：`validate` 的 `order` 给出拓扑序；错误含缺必填、悬空边、槽位越界、类型不匹配（`ANY` 与任意类型互容；`AGENT_REPLY` / `TOOL_RESULT` 可接 `STRING` / `JSON`）与成环。
- **改现有模板用 `patch_template`**，不要整图重写；只有整体替换才用 `update_template`。修改前先 `get_template` 看原图。
- **`fill_run` 只填 input 节点的字面量槽位**（`nodeId.field`），边引用不参与填参；不要同时传完整 `prompt`，也不要为此再调 `run` / `validate`。
- **`templateId` 优先**：跑已有模板直接 `workflow::run { templateId }`，不必先取整图。
- Agent 节点是隔离的子 turn，不继承父会话历史：上游结论必须用 `TextCombine` / 链接显式传给下游（参考内置 explore 模板的写法），并在 system 里写清约束（只读、输出格式、证据要求）。
- 资源约束在 `run` 里可调：`memoryMb`、`timeoutSec`、`maxConcurrent`（>0 启用全局排队，0/缺省同层全并发）；Run 在宿主内存中执行，重启后不可查。
- `Assert` 用来让不合格的结果显式失败，而不是静默产出；需要先落 Output 再断言时用 `after` 串联。

## 常见避坑

1. **把 `run` 返回的 `status: queued` 当终态**：执行在后台继续，必须用 `workflow::get_run`（或先 `list_runs`）查终态、节点进度与 outputs；`get_run` 的 `runId` 省略即本会话最新 Run。
2. **调用未加载的 `workflow::*`**：先 `tool::search { q: "workflow" }` → `tool::load`。
3. **`validate` 空调用**：必须给 `prompt` 或 `templateId`；空串/空对象/空白都返回错误。
4. **`fill_run` 未绑定模板**：先 `workflow::run { templateId }` 或从工作流页运行一次建立绑定。
5. **手工拼图时遗漏 `class_type` / `inputs` 非对象 / 边槽位越界**：用 `get_node_info` 确认必填输入与输出槽位，用 `build_link` 构造边。
6. **手动运行 `trigger: design-tree` 内置模板**会被拒绝，那是执行树的入口。
7. **runId 只属于当前会话**：跨会话查询会被拒绝；run 只存在宿主内存，重启后不可查。
