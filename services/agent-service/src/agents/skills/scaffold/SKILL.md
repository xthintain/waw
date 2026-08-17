# scaffold — 计划先行（Q74）内置 Skill

精简版项目原则脚手架。用于 **产品 Plan 模式** 写「建项目 / 做功能 / 解问题」的必须完成清单。

> **两套「计划」勿混淆**
>
> - **产品 Plan**：会话 UI + `.waw/plans/` TODO（见 `docs/plans/plan-mode.md`）
> - **工程 Q74**：改代码前写 `docs/plans/*.md` 并获用户确认——本 skill 模板服务于前者，精神对齐后者。

## 何时使用

- 用户 `/plan` 或模型经 HITL 同意后调用 `plan_create`
- 需要按规范拆解可验证步骤，而不是边做边猜

## 总流程（必须遵守）

**计划 → 确认 → 执行 → 验证**

1. 先写出有序「必须完成」列表（must-complete）
2. 用户在 UI 确认 / 调整后再执行（发送前确认仅 `active` Plan）
3. **一次只推进 currentTodo**；完成后自动下一项
4. 每步可独立验证；用户可编辑/删除/清除以退出 TODO 态

## 三类计划模板

### project（新建项目骨架）

| order | scaffoldStep        | 标题锚点建议                  |
| ----- | ------------------- | ----------------------------- |
| 1     | gather-requirements | 采集主题与必须询问项          |
| 2     | freeze-decisions    | 固化技术决策（门槛 Q71–Q74）  |
| 3     | write-principles    | 写 docs/project-principles.md |
| 4     | scaffold-dirs       | 初始化目录与工程配置          |
| 5     | logging-baseline    | 日志 / request id 骨架就位    |
| 6     | verify              | 跑通最小闭环并记录验证        |

### feature（现有仓库加功能）

| order | scaffoldStep  | 标题锚点建议                  |
| ----- | ------------- | ----------------------------- |
| 1     | clarify-scope | 明确目标、非目标、验收标准    |
| 2     | blast-radius  | 影响面（谁依赖、改哪些层）    |
| 3     | write-plan    | 分步实现计划（每步可验证）    |
| 4     | implement     | 按计划实现                    |
| 5     | test-verify   | 测试与手动验收                |
| 6     | docs-sync     | 同步规范/README（若决策变更） |

### problem（排障 / 修复）

| order | scaffoldStep | 标题锚点建议              |
| ----- | ------------ | ------------------------- |
| 1     | reproduce    | 稳定复现与现象记录        |
| 2     | hypothesize  | 假设与排除顺序            |
| 3     | evidence     | 收集证据（日志/代码路径） |
| 4     | fix          | 最小修复                  |
| 5     | regression   | 回归验证                  |
| 6     | postmortem   | 简要复盘（可选 must）     |

## 写 plan.md 的约定

- 用 `## N. 标题` 作为章节；`detailAnchor` 用标题 slug（小写、空格变 `-`）
- 每条 TODO 的 `scaffoldStep` 必须来自上表
- `mustComplete: true` 的项未完成前不应把 plan 标为 `done`

## 与模型上下文的边界

- 完整 TODO 列表只存在 `.waw/plans/<id>/todos.json` 与前端 Plan 面板
- 模型用 `plan_get` / `plan_update_todo` 摘要仅含 **currentTodo**；禁止把整表粘进对话
- 与 `/goal` 同时活跃时：**Goal 优先续跑**
