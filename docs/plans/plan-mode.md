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

| 层     | 路径                                  | 内容                                 |
| ------ | ------------------------------------- | ------------------------------------ |
| 工作区 | `{workspace}/.waw/plans/<id>/plan.md` | 详情                                 |
| 工作区 | `…/todos.json`                        | 有序 must-do + 状态                  |
| 工作区 | `…/meta.json`                         | 元数据                               |
| 会话   | memory / Prisma                       | 活跃 plan 索引                       |
| WS     | `plan_updated` / `memory_sync.plan`   | 推前端；**不**回灌 LLM messages 全文 |

## 串行推进

1. 创建后仅第 1 个 must-do 为 `in_progress`。
2. 模型可见摘要只有 `currentTodo` + 进度（`plan_get` / `summaryForModel`）；`currentTodo` 带 `stage`（locate / implement / verify）与对应技能书 `skill`。阶段书是 `waw-stage-*`；spec-kit 步骤是 `waw-spec-*`（由对应 `spec::*` 工具自动附带）；quick 计划的第一步是 `waw-plan-frame`。模型按 `skill` 读当前那一本。
   旧 todo 没有 `stage` 时按 `scaffoldStep` 回退（`business/plans/plan-stages.ts`），旧数据无需迁移。
   计划规模由创建时的 `weight` 决定（`quick` 3 步 / `standard` kind 模板 / `deep` 模板 + 影响面、观测、回滚）；构建方法见 [`plan-authoring.md`](./plan-authoring.md)。
3. `plan_update_todo` 可改正文标题与/或状态；完成当前项后自动下一项 `in_progress`。
4. Run 结束时：若 **Goal 不续跑** 且 Plan 仍为 TODO 态 → 注入 continuation（仅当前项）再跑。

## Goal vs Plan

同时活跃时：**Goal 优先续跑**；Plan 面板仍展示，但不自动续跑直到 Goal 结束/暂停。

Goal 绑在会话 ID 上：设定后先 `clarifying`（subagent 澄清，可问用户）→ 用户同意 → `active` 追求。模型 `turn_end` 且未 complete 时，服务端先注入短自我审查，未完成再注入「继续…停止轮询用户」。中断/达上限变为 `interrupted`，输入框下状态条可 `/goal resume`。`paused` 为用户暂停。

## HITL

| 入口                                                                   | HITL             |
| ---------------------------------------------------------------------- | ---------------- |
| `/plan`、`plan_control`、Plan 面板                                     | 否（用户已同意） |
| `plan_create` / `plan_update_todo` / `plan_delete_todo` / `plan_clear` | 是；30s 默认同意 |

## 工具面

- `plan_create`（`kind` + `weight`）/ `plan_update_todo`（含 edit）/ `plan_delete_todo` / `plan_clear` / `plan_get`

## 发送前确认

仅当存在 **active** Plan 时，普通消息发送前弹出确认（可改面板 / 清除后再发）。`paused` / `done` / 无 Plan 不弹。
