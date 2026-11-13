# Plan 模式（产品态）

> 工程向 Q74「计划→确认→执行→验证」见母本与 `scaffold` skill。  
> 本文描述 **会话内 Plan / TODO 产品行为**（与写 `docs/plans/*.md` 工程计划文档不同）。

## 状态机

```text
(无 Plan)
   │ /plan create | plan_create (HITL)
   ▼
 active  ←── resume ←── paused
   │                      ▲
   │ pause                │
   ├──────────────────────┘
   │
   ├── 全部 must-do 关闭 / /plan done → done（退出续跑）
   └── /plan clear | plan_clear → cleared / null（退出 TODO 态）
```

**TODO 态（会触发续跑与发送前确认）**：`status === 'active'` 且仍有未完成 must-do。

## 权威存储

| 层     | 路径                                      | 内容                                             |
| ------ | ----------------------------------------- | ------------------------------------------------ |
| 工作区 | `{workspace}/.waw/plans/<sessionId>.json` | **权威**：完整 SessionPlan（web / TUI 共用）     |
| 工作区 | `{workspace}/.waw/plans/<id>/plan.md`     | 详情（创建时生成；当前作为展示/迁移镜像）        |
| 工作区 | `…/<id>/todos.json`、`…/<id>/meta.json`   | 旧布局镜像（迁移期内继续写）                     |
| 工作区 | `…/.waw/plans/sessions/<sessionId>.json`  | 旧 `activePlanId` 指针；读到旧布局时补写会话文件 |
| 会话   | memory / Prisma                           | 活跃 plan 索引                                   |
| WS     | `plan_updated` / `memory_sync.plan`       | 推前端；**不**回灌 LLM messages 全文             |

读取顺序：会话文件 → 旧指针 + `<id>/`。写盘以会话文件为准，旧布局仅作迁移期镜像；坏文件改名为 `.corrupt-<ts>` 后按“无计划”继续。

## 串行推进

1. 创建后仅第 1 个 must-do 为 `in_progress`。
2. 模型可见摘要只有 `currentTodo` + 进度（`plan_get` / `summaryForModel`）；`currentTodo` 带 `stage`（locate / implement / verify）与对应技能书 `skill`。阶段书是 `waw-stage-*`；spec-kit 步骤是 `waw-spec-*`（由对应 `spec::*` 工具自动附带）；quick 计划的第一步是 `waw-plan-frame`。模型按 `skill` 读当前那一本。链路书（`waw-playbook-*`）只由 system prompt 的 router 选择，不进入摘要（见「链路路由」）。
   旧 todo 没有 `stage` 时按 `scaffoldStep` 回退（`business/plans/plan-stages.ts`），旧数据无需迁移。
   计划规模由创建时的 `weight` 决定（`quick` 3 步 / `standard` kind 模板 / `deep` 模板 + 影响面、观测、回滚）；构建方法见 [`plan-authoring.md`](./plan-authoring.md)。
   `weight` 缺省为 `standard`；`feature` 在 spec 模块可用时走 spec-kit 七步，不可用时（当前 agent-service 没有 `spec::*` 工具与 `waw-spec-*` 书）回退普通六步。
3. `cmd::plan::update_todo` 可改正文标题、状态与/或阶段；完成当前项后自动下一项 `in_progress`。
4. Run 结束时：若 **Goal 不续跑** 且 Plan 仍为 TODO 态 → 注入 continuation（仅当前项）再跑；若 must-do 已全部关闭但计划仍 `active` → 注入「结束计划」提醒（最多 `MAX_CLOSE_REMINDERS` 次），要求模型调用 `cmd::plan::update status="done"`。最后一项完成**不会**自动结束计划；`cmd::plan::update` 也接受 `active` 重新打开，`done` 会拒绝仍有未关闭 must todo 的计划。TUI 另在每轮前注入紧凑 TODO 快照（仅在计划变化时刷新），并在宿主重启时从 `<configDir>/plan-snapshots/` 补回当前 workspace root 缺失的 active 计划。

## 链路路由

`kind`/`weight` 只描述计划形状（几步、多深），不决定「这是哪条工作链路」：同一
`feature/standard` 可能对应新增功能、接手项目或审验 diff。链路因此按意图选择，唯一
来源是 `@waw/plan-core` 的 `TASK_ROUTES`（`planRoute(id)` 查询；`tui/src/agent/task-chain-router.ts`
逐行渲染进 system prompt）。8 本 `waw-playbook-*` 由 router 按 id 点名，按需 `skill::read`。

摘要（`summaryForModel` / `plan_get`）**不再携带 `playbook` 字段**：`kind`+`weight` 推不出
链路（P1 的 `playbookForPlan` 对 onboard / verify-release / observe / orchestrate 给不出
正确结果），而一个与实际选择矛盾的字段比没有字段更糟。模型在选择链路时读一次 playbook，
之后每轮只看 `currentTodo.stage` / `currentTodo.skill`。

## Goal vs Plan

同时活跃时：**Goal 优先续跑**；Plan 面板仍展示，但不自动续跑直到 Goal 结束/暂停。

Goal 绑在会话 ID 上：设定后先 `clarifying`（subagent 澄清，可问用户）→ 用户同意 → `active` 追求。模型 `turn_end` 且未 complete 时，服务端先注入短自我审查，未完成再注入「继续…停止轮询用户」。中断/达上限变为 `interrupted`，输入框下状态条可 `/goal resume`。`paused` 为用户暂停。

## HITL

| 入口                                                                                           | HITL             |
| ---------------------------------------------------------------------------------------------- | ---------------- |
| `/plan`、`plan_control`、Plan 面板                                                             | 否（用户已同意） |
| `cmd::plan::create` / `cmd::plan::update_todo` / `cmd::plan::delete_todo` / `cmd::plan::clear` | 是；30s 默认同意 |

## 工具面

- `cmd::plan::create`（`kind` + `weight`）/ `cmd::plan::update_todo`（title/status/stage）/ `cmd::plan::delete_todo` / `cmd::plan::clear` / `cmd::plan::get`

## 发送前确认

仅当存在 **active** Plan 时，普通消息发送前弹出确认（可改面板 / 清除后再发）。`paused` / `done` / 无 Plan 不弹。
