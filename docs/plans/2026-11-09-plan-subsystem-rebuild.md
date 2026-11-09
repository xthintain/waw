# Plan 子系统审计与重构方案

> 2026-11-09 · 状态：**P0–P5 已实施（Q74：计划 → 确认 → 执行 → 验证）**
> 范围：`tui/src/plugins/{plan,plan-goal,pursuit,spec}`、`services/agent-service/src/business/{plans,tools/plan.tools.ts,pursuit}`、`packages/shared-types`、desktop / web 的 Plan 面板。  
> 不涉及：工程计划文档（`docs/plans/*.md`）与产品 Plan 模式之外的调度/工作流。

## 0. 结论

Plan 现在不是"一个功能"，而是 **四套规则、三种存储、两条续跑链路、四类方法书** 叠在一起：

| 维度     | 现状                                                                                                                                                       |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 规则实现 | TUI `mutations.ts`、web `SessionPlanService`、pursuit `decide.ts` 各算一遍"当前项/是否完成"                                                                |
| 存储     | web `<ws>/.waw/plans/<planId>/{plan.md,todos.json,meta.json}` + `sessions/<id>.json` 指针；TUI `<ws>/.waw/plans/<sessionId>.json` + 一份无人读取的镜像目录 |
| 续跑     | pursuit（TUI，直读 goal+plan 文件）与 agent-service pursuit（web，直接调 plan service）                                                                    |
| 方法书   | playbook（8） / stage（3） / spec（14） / plan 构建（2），经 prompt router、summary.skill、spec 工具、create 结果四个通道下发                              |
| 契约     | `SessionPlan`（shared-types）≠ `Plan`（TUI 自带）≠ 后端实际写出的字段（无 `weight`）                                                                       |

重构目标不是"再写一版"，而是把 Plan 拆成 **core（纯规则） + store（适配器） + surfaces（工具/路由/UI） + work-source（续跑）** 四层，让 web 与 TUI 共用同一套不变量，且 plan / goal / spec 之间只通过声明式接口相连。

---

## 1. 逐部件问题

### 1.1 存储与契约（`plan-goal/store.ts`、`session-plan.service.ts`、`shared-types`）

| #   | 问题                                                                                                                                                                                                                                                                | 证据                                                                                                                                      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| P1  | **两套布局，互不可见**：web 以 planId 目录为权威、经 `sessions/<sessionId>.json` 指针发现；TUI 以 `<sessionId>.json` 为权威，只镜像 `meta.json`/`todos.json`，**不写 `plan.md`，也不写指针**。web 的 `readPlanFromDisk` 只能经指针进入，因此永远读不到 TUI 的计划。 | `tui/src/plugins/plan-goal/store.ts:102-114,178-206`；`session-plan.service.ts:404-431`                                                   |
| P2  | **镜像目录是死数据**：镜像的 `meta.json` 还丢了 `weight`，`sessionId` 写的是 `sessionKey()`（可能是 `'current'`），即使被发现也不是 web 认识的对象。                                                                                                                | `store.ts:98-100,186-204`                                                                                                                 |
| P3  | **Schema 三份且已漂移**：`weight` 只在 TUI 有；shared-types 的 `SessionPlan` 没有；后端没有任何 `weight` 读写。TUI 的 `Plan` 类型完全独立，没有编译期校验。                                                                                                         | `shared-types/src/session.ts:111-123`；`tui/src/plugins/plan-goal/store.ts:54-67`；`rg weight services/agent-service/src/business` 无结果 |
| P4  | **写盘非原子且吞错**：`writeFile` 直接覆盖；`readPlan` 捕获所有异常返回 `null`。进程在写入中途被杀 → 计划静默消失，连"文件坏了"都看不到。                                                                                                                           | `store.ts:108-114,178-206`                                                                                                                |
| P5  | **无并发控制**：宿主路由与模型工具都是 `read → await → write`，UI 点击与模型更新并发时后写覆盖先写，丢失一个 todo 的完成状态。                                                                                                                                      | `tui/src/plugins/plan/service.ts:191-203`；`plan-routes.ts:131-243`                                                                       |
| P6  | **每次 create 覆盖同一会话文件**，旧 planDir 只增不减，没有历史/归档；`clear` 只改状态不清文件，各调用点自己过滤 `cleared`。                                                                                                                                        | `service.ts:207-247`；`tools.ts:278-281`；`listPlans` 过滤                                                                                |

### 1.2 不变量（`mutations.ts` / `SessionPlanService` / `decide.ts`）

| #   | 问题                                                                                                                                                                                           | 证据                                                                                                        |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| P7  | **"当前项"有三份实现**：TUI 只认 must-complete **叶子**；web 不区分父子；pursuit 只按 order 取 in_progress/pending，**不排除 group**。同一份 `todos.json` 在三个入口得到不同 currentTodo。     | `mutations.ts:90-97`；`session-plan.service.ts:442-447`；`pursuit/decide.ts:36-41`                          |
| P8  | **"完成"判定不一致**：TUI 忽略非叶子；web 把 group/父项也算进 must 进度；web 允许直接完成带子项的父项，TUI 明确拒绝。desktop 走 TUI host、web 走 agent-service，于是同一个计划在两端表现不同。 | `mutations.ts:99-103,228-236`；`session-plan.service.ts:449-453,288-298`                                    |
| P9  | **阶段顺序没有被执行**：文档声称"严格 locate → implement → verify"，但 `add_todo` 永远追加到末尾，模型可以随时改 stage；新增的 locate 项会排到 verify 之后。                                   | `mutations.ts:181-218`；`docs/plans/plan-authoring.md:74`                                                   |
| P10 | **web 摘要给模型的提示是旧工具名**：`plan_update_todo` 已不存在（实际是 `cmd::plan::update_todo`），模型照抄会得到"工具不存在"。                                                               | `session-plan.service.ts:354`                                                                               |
| P11 | **HITL 不对称**：文档要求 plan 变更需 HITL（30s 自动同意），web 只在 create 前拦截，TUI 完全没有审批；同一动作换个入口就不受约束。                                                             | `plan-approval-policy.ts`；`tui/src/plugins/plan` 无 `toolApproval` 接入；`docs/plans/plan-mode.md` HITL 表 |
| P12 | **摘要字段不同**：TUI 有 `weight`/`playbook`/spec 工具提示；web 没有；`hint` 文案两端不同。模型在两个 runtime 看到不同的"权威摘要"。                                                           | `tui/src/plugins/plan/tools.ts:29-65`；`session-plan.service.ts:327-357`                                    |

### 1.3 与其他子系统的耦合

| #   | 问题                                                                                                                                                                                                                                                   | 证据                                                                                                                   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| P13 | **plan ↔ goal 共用 store 文件**：`plan-goal/store.ts` 同时定义 `Plan` 与 `Goal`，pursuit 直接读写两者并硬编码 Goal 优先；任一侧换存储都会拖上另一侧。                                                                                                  | `store.ts:1-7`；`pursuit/index.ts:50-79`                                                                               |
| P14 | **plan ↔ pursuit 规则重复**：pursuit 自己判断 `mustCompleteAllDone`/`currentMustTodo`/迭代上限，与 plan 模块的规则各维护一份，已经出现 P7/P8 的语义差。                                                                                                | `pursuit/decide.ts:25,36-47,174-183`；`mutations.ts:90-103`                                                            |
| P15 | **plan ↔ spec 硬编码**：`feature` 模板直接写死 7 个 `spec::*` 步骤，`SPEC_TOOL_BY_SCAFFOLD` / `SPEC_SKILL_BY_SCAFFOLD` 常驻 plan；spec 模块关闭时，计划仍命令模型调用不存在的工具、读不存在的书。spec 自己还有一套 feature stage，与 todo stage 平行。 | `service.ts:84-92`；`stages.ts:47-73`；`spec/index.ts:33-90`                                                           |
| P16 | **plan ↔ 方法书有四套入口**：playbook 由 summary + prompt router 下发，stage/spec 书由 `currentTodo.skill` 下发，构建书由 create 结果下发；模型每轮要自己调和四个路由提示，且 `playbookForPlan` 与 prompt 路由表是两份映射。                           | `tui/src/agent/system-prompt.ts:89-103,125-138`；`plan/playbooks.ts:36-42`                                             |
| P17 | **plan ↔ nudge 的模块归属声明是错的**：`owns.pipelines: ['plan']` 里没有 `plan` 这条管线；真正插入的是 `toolCall`，却没有声明。卸载/开关时 nudge 是否随之移除取决于 loader 的隐式行为，而不是契约。                                                    | `plan/index.ts:36,42-46`；`tui/src/core/pipeline-names.ts`                                                             |
| P18 | **UI/路由直接绑在 `PlanService` 上**：host `/plan/*`、desktop PlanPanel、web PlanPanel、`plan_updated`/session-state 都依赖具体 service 形状，任何 core 重构都会穿透到四个表面。                                                                       | `tui/src/host/plan-routes.ts`；`desktop/agent-desktop/src/main/PlanPanel.tsx`；`web/src/components/chat/PlanPanel.tsx` |

### 1.4 生命周期与模型可用性

| #   | 问题                                                                                                       | 证据                                         |
| --- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| P19 | 模型没有 pause/resume 工具，只有宿主 `/plan/status`；"用户暂停后模型继续"只能靠 UI。                       | `tools.ts:286-293`；`plan-routes.ts:245-264` |
| P20 | `sessionKey()` 在无会话时回落到 `'current'`，多个无会话调用共享同一份计划；镜像里还会把这个值写给 web 看。 | `store.ts:94-100`                            |
| P21 | 计划没有"证据/验收"字段，验收信息只能塞进 title；`detailAnchor` 只是标题 slug，plan.md 在 TUI 侧不生成。   | `store.ts:39-52`；`service.ts:166-180`       |

---

## 2. 目标架构

```
packages/shared-types（或 packages/plan-core，纯函数，无 I/O）
  ├─ types: SessionPlan / PlanTodoItem / PlanStage / PlanWeight（补齐 weight）
  ├─ invariants: normalize / currentTodo / mustTodos / advance / closeIfDone
  ├─ templates: quick / project / feature(基础) / problem
  └─ route: planRoute(kind, weight) → { playbook, stages, constructionBooks }
        │
        ├── adapters/plan-store-web  (<id>/{plan.md,todos.json,meta.json} + pointer)
        └── adapters/plan-store-tui  (<sessionId>.json，原子写)
                │
                ├── surfaces: cmd::plan::* 工具 / host /plan/* / plan_updated
                └── work-source: planPending(session) → 是否续跑 + 注入文案
```

四条边界：

1. **core 不知道磁盘、不知道 UI、不知道 spec/goal**；所有规则只在这里定义一次。
2. **store 适配器只做序列化/反序列化与原子写**；web 与 TUI 各自实现，但读出的对象必须通过同一套 `normalizePlan`。
3. **spec 以"计划步骤贡献者"接入**：`spec.planSteps()` 返回 scaffold 行、工具名、方法书 id；plan 在 spec 模块启用时合并，关闭时不出现。plan 不再 import spec 的映射表。
4. **pursuit 变成 work-source 注册表**：goal 与 plan 各自实现 `pendingContinuation(session)`，pursuit 只按优先级询问；不再直接读对方的 store，也不再实现 plan 的 currentTodo 规则。

方法书只保留 **一条路由来源**：`planRoute()` 同时生成 prompt 路由表与 `summary.playbook`，`currentTodo.skill` 仍由 core 计算；spec 步骤书由 spec 贡献，不再在 plan 内写死。

---

## 3. 分阶段执行计划

### P0 — 止血（低风险，可独立提交）

- 修 `hint` 的旧工具名（P10）。
- 修 `owns` 声明：`tools` + `pipelines: ['toolCall']`（P17）。
- `writePlan`/`writeGoal` 改临时文件 + `rename`；`readPlan` 解析失败时记录 logger 并把坏文件改名为 `.corrupt-<ts>`，返回 `null` 前留下证据（P4）。
- pursuit 的 `currentMustTodo`/`mustCompleteAllDone` 改为调用 core（P7/P14 的第一刀）。
- spec 关闭时 `feature` 模板不再注入 spec 步骤（先加能力检查，P15）。
- 补齐/统一 `summaryForModel` 的 `hint`（P12）。
- 测试：`plan`/`pursuit` 单测 + 新增"坏文件不静默"、"spec off 无 spec 步骤"用例。

### P1 — 抽出 core，行为不变

- 新建纯模块（建议 `packages/plan-core`，tui 与 agent-service 都可依赖；若不想新增 workspace 包，则 `shared-types` 只放类型，纯函数放 `tui/src/plugins/plan/core.ts` 并由 web 复制单测——**推荐前者**）。
- 迁移 `mutations.ts` 的嵌套/分组/推进/关闭规则与 `templates`，保持现有导出名做薄包装，避免一次性改调用点。
- 增加"两端同一份 fixture → 同一 normalize 结果"的契约测试。
- 回滚：core 与旧实现并存，行为由快照测试锁定。

### P2 — web 采用同一 core 与契约

- `SessionPlan` 补 `weight`；后端 `SessionPlanService` 改为调用 core，删除自己的 `TEMPLATES`/`currentMustTodo`/`advanceAfterClosing`/`renumberTodos`。
- web `feature` 模板切到 spec-kit 步骤，与 TUI 对齐；`plan_mode` 文档同步。
- 统一 `summaryForModel`（含 `weight`/`playbook`/正确工具名）。
- 读兼容：先读 `<sessionId>.json`，不存在再走 planId 指针；写入时只写一种权威布局，另一种仅在迁移期生成。
- HITL：明确策略并落到两端——建议 TUI 对 `create` 接入 `toolApproval`（可复用 ask_human，30s 自动同意），update/delete/clear 保持直接执行，与现有 web 策略一致。

### P3 — 解耦 goal / spec / pursuit

- 拆 `plan-goal/store.ts` 为 `plan/store.ts`、`goal/store.ts`、`session-file.ts`（路径/原子写/坏文件处理）。
- spec 实现 `planSteps()` 贡献接口；plan 只在 spec 启用时合并。
- pursuit 改为 work-source 注册表：`goalPending` 优先，`planPending` 次之；plan 的续跑条件（叶子、阶段、idle、40 轮）只在 core 中定义。
- 模块声明与实际 stage/工具一致，补卸载测试。

### P4 — 方法书与提示词收敛

- `planRoute()` 作为唯一路由表，prompt router 从它生成（或至少由同一常量渲染），删除重复映射。
- 评估 25 本书：保留 playbook 作为"链路"，stage 作为"阶段动作"，spec 书由 spec 工具附带；删除或合并与 playbook 重复的 construction 文案，目标是模型每轮只看到"一条主路由 + 当前 stage"。
- 更新 `docs/plans/plan-mode.md`、`plan-authoring.md`、`docs/architecture.md` 的存储/路由描述。

### P5 — 表面与验证

- desktop PlanPanel：显示 `weight`/`playbook`（若上阶段保留），group 与 stage 顺序按 core 校验。
- web PlanPanel：确认摘要字段与新事件兼容。
- 验证矩阵：
  - `pnpm --filter @waw/tui test`、`pnpm --filter @waw/agent-service test`、`pnpm --filter @waw/shared-types build`。
  - TUI host（独立端口/配置目录）跑 `/plan create` → 模型推进 → 重启后计划仍在。
  - 8787 环境浏览器验证 web Plan 面板；desktop `pnpm --dir desktop/agent-desktop build` + 面板几何检查。
  - 坏文件、spec off、并发 UI+模型更新三个回归用例。

---

## 4. 影响面

| 区域                      | 改动                                                | 风险                               |
| ------------------------- | --------------------------------------------------- | ---------------------------------- |
| `packages/shared-types`   | `weight` 字段；可能新增 `plan-core` 包              | 低；字段可选，旧文件可读           |
| `tui/src/plugins/plan`    | core 迁移、store 拆分、summary/route 调整           | 中；规则行为由快照测试锁定         |
| `tui/src/plugins/pursuit` | 改成 work-source 注册表                             | 中；goal 优先语义必须保持          |
| `tui/src/plugins/spec`    | 暴露 `planSteps()`，移除 plan 内硬编码              | 低                                 |
| `agent-service`           | plan service 重写为 core 适配器；模板/摘要/指针读取 | 中；web 运行时是生产入口，需要回归 |
| desktop / web UI          | 摘要字段、weight/playbook 展示、HITL 提示           | 低-中；需浏览器几何验证            |
| 数据                      | 读兼容优先；不做破坏性迁移；旧 `<id>/` 目录保留     | 低；可随时回退到旧布局             |

**回滚**：每个 Phase 独立提交。P1 保留旧实现包装；P2 的读取顺序可一步切回指针布局；P3 的 work-source 注册表可退回直接调用；数据文件不删除。

---

## 5. 实施记录

### P0 — 已完成（2026-11-09）

- `tui/src/plugins/plan/index.ts`：`owns.pipelines` 从不存在 `'plan'` 改为实际插入的 `'toolCall'`。
- `tui/src/plugins/plan-goal/store.ts`：`writePlan` / `writeGoal` 改为同目录临时文件 + `rename`；读取到无法解析的文件时改名为 `<file>.corrupt-<ts>` 并返回 `null`，不再静默覆盖唯一副本。TUI 没有 logger，隔离文件本身就是证据（偏差已记录）。
- `tui/src/plugins/pursuit/decide.ts`：`currentMustTodo` / `mustCompleteAllDone` 改用 plan 模块的叶子规则（`nextMustTodo` / `mustTodos`），pursuit 不再把 group 当成 current。
- `tui/src/plugins/plan/service.ts`：新增 `PlanServiceOptions.specEnabled` 与 `PLAIN_FEATURE_TEMPLATE`；spec 关闭时 feature 计划不再包含 `spec::*` 步骤。deep 行按 scaffoldStep 去重（普通模板已有 `blast-radius`）。
- `services/agent-service/.../session-plan.service.ts`：摘要 hint 的旧工具名 `plan_update_todo` 改为 `cmd::plan::update_todo`。
- 测试：新增 `plan/service.test.ts`（spec on/off、deep 去重、stage 单调）与 `plan-goal/store.test.ts`（无 `.tmp` 残留、坏文件隔离）；tui 200 文件 / 1953 用例、agent-service 114 文件 / 649 用例全过。

### P1 — 已完成（2026-11-09）

- 新增 `packages/plan-core`（`@waw/plan-core`）：契约类型别名、`normalizePlan` / `currentTodo` / `mustTodos` / `addTodo` / `updateTodo` / `deleteTodo`、起始模板（quick / project / feature / problem / plain feature / deep 行）、`playbookForPlan`、`STAGE_BY_SCAFFOLD` 与 `stageOfTodo`。无 I/O、无 UI、无 spec/goal 依赖。
- `packages/shared-types`：`SessionPlan` 补可选 `weight`，新增 `PlanWeight` / `PLAN_WEIGHTS`，TUI 与后端不再各写一份。
- TUI 侧保留原有 import 路径做薄包装：`plan/mutations.ts`、`plan/playbooks.ts`、`plan/stages.ts`、`plan/service.ts`、`plan-goal/store.ts` 转发到 core；行为不变，调用点无需迁移。
- 契约测试 `packages/plan-core/test/plan-core.test.ts`：web 形状（无 weight/stage/嵌套）与 TUI 形状归一化后得到同一个 current、同样的 stage；嵌套计划的 group 不被当成 must-do，级联删除与继承 stage 均覆盖。
- 验证：`pnpm typecheck` 全 workspace 通过；plan-core 8 用例、tui 201 文件 / 1957 用例、agent-service 114 文件 / 649 用例全过。`@waw/plan-core` 已加入 tui 依赖与 CLAUDE.md 布局表。

### P2 — 已完成（2026-11-09）

- `packages/shared-types`：`plan_control` 的 create 载荷补 `weight?: PlanWeight`；`SessionPlan` / `PLAN_WEIGHTS` 沿用 P1 契约。
- `packages/plan-core`：exports 补 `require` 条件；`services/agent-service` 增加 `@waw/plan-core` 依赖，`dev` 与根 `build:backend`、`packages/dev-runtime` 的 setup/start 都会先构建 core（避免全新 checkout 起服务时 `dist` 缺失）。
- `SessionPlanService` 改为 core 适配器：删除自带 `TEMPLATES` / `inferKind` / `currentMustTodo` / `mustCompleteAllDone` / `advanceAfterClosing` / `renumberTodos` / `ensureCurrentInProgress`，改成 `buildTemplateTodos` / `updateTodo` / `deleteTodo` / `setPlanStatus` / `mustTodos` / `currentTodo` / `nextMustTodo`；关闭父项会按 core 规则被拒绝并把原因抛给工具层。
- 存储：权威副本改为 `<ws>/.waw/plans/<sessionId>.json`（与 TUI 相同，原子写 + 坏文件隔离）；读取顺序为会话文件 → 旧 `sessions/<id>.json` 指针 + `<planId>/`，读到旧布局时补写会话文件；`<planId>/{plan.md,todos.json,meta.json}` 在迁移期继续写。
- 摘要与续跑：`summaryForModel` 增加 `weight`，hint 使用 `cmd::plan::update_todo`；`buildPlanContinuationPrompt` 改用 `nextMustTodo` 并修正旧工具名 `plan_update_todo` → `cmd::plan::update_todo`；`plan-stages.ts` 的阶段推导改为 core。
- 工具：`cmd::plan::create` 增加 `weight`（quick|standard|deep），`cmd::plan::update_todo` 增加 `stage`；`/plan` slash 创建设置 `weight` 的链路已在 `plan_control` 契约中打通（前端命令暂未暴露 weight 参数）。
- 与审计计划的偏差（均有证据）：
  1. **web feature 模板仍用普通六步**，没有切到 spec-kit：`services/agent-service` 没有 `spec::*` 工具，也没有 `waw-spec-*` 书（`services/agent-service/skills/` 仅 4 本）。若按文档切到 spec-kit，计划会命令模型调用不存在的工具——正是 P15/P0 已修过的同类问题。因此调用 `buildTemplateTodos(kind, weight, false)`，等 spec 能力移植后再翻转该标志。
  2. **摘要暂不含 `playbook`**：agent-service 没有 8 本 `waw-playbook-*`。字段先留给 P4 决定“移植书”还是“删字段”，避免摘要指向不可读的书。
  3. **TUI 的 create HITL 未在 P2 落地**：TUI runner 是「先执行工具、再从结果识别审批」的模型；要在副作用前拦截 `cmd::plan::create`，需要两阶段工具 + 新的 approval payload + retry ctx + 30s 超时钩子，属于独立行为变更。P2 先保持现状（TUI 无 plan HITL），在 P3/P4 前单独处理。
- 测试：新增 `weight` / quick 模板 / 会话文件 / 旧指针迁移断言；`pnpm --filter @waw/agent-service test` 114 文件 / 651 用例通过（15 skipped），`pnpm typecheck` 全 workspace 通过。

### P3 — 已完成（2026-11-09）

- **存储拆分**：`tui/src/plugins/plan-goal/` 删除，拆为 `plugins/session-file.ts`（`sessionKey` / `sessionFilePath` / `writeJsonAtomic` / `readJsonQuarantining`）、`plugins/plan/store.ts`、`plugins/goal/store.ts`。plan 与 goal 各自一个文件布局，pursuit 分别 import 两侧；plan 镜像 `meta.json` 现在带上 `weight`（P2 审计的 P2 条）。全部调用点（feed、host 路由、observability、工具、测试）已迁移，无残留 `plan-goal` 引用。
- **spec 贡献接口**：`packages/plan-core` 的 `templateFor` / `buildTemplateTodos` 第三个参数由 `specEnabled: boolean` 改为 `featureSteps?: readonly TemplateRow[] | null`；`PLAN_TEMPLATES.feature` 回到普通六步，core 不再写死 `spec::*` 工具名或 `waw-spec-*` 书名。新增 `tui/src/plugins/spec/plan-steps.ts`（七行 spec 步骤），`SpecModuleApi.planSteps()` 暴露它；plan 插件通过 `api.modules.get<PlanStepsProvider>('spec')?.planSteps()` 合并，且仍保留远端会话检查（`spec::*` 在远端一律拒绝，故远端退回普通模板）。
- **模块句柄补 `get<T>(id)`**：`ModuleHandle.get` / bridge / `EMPTY_MODULE_HANDLE` / `help.ts` 同步；契约明确 `get` 回答“是什么”、`isEnabled` 回答“能不能用”，关闭后 `get` 仍可解析——这正是 plan 读 spec 贡献时需要的两问。bridge 测试覆盖关闭后仍可读。
- **pursuit 改 work-source 注册表**：新增 `plugins/pursuit/work-sources.ts`（`goalSource` 先、`planSource` 后），`decidePursuit` 只遍历注册表；plan 的叶子/空闲/40 轮条件移入 `packages/plan-core/src/pursuit.ts` 的 `decidePlanPursuit`，web 的 `shouldContinuePlanPursuit` 与 TUI 共用它。web 的 `MAX_PLAN_ITERATIONS` 改为 re-export，删除本地常量与分支。
- **声明与实际一致 + 卸载测试**：`runner.test.ts` 新增断言——plan 的 `owns.tools` 等于 `PLAN_TOOL_NAMES`、`owns.pipelines` 为 `['toolCall']` 且该 stage 确实在链上；plan / spec / pursuit 卸载后工具、prompt 段、nudge stage、continuation stage 与模块全部消失；plan 在 spec 开启时从 `specify` 起步、关闭时从 `clarify-scope` 起步。
- 偏差与说明：
  1. `plan/tools.ts` 的 create 描述不再硬编码 “feature 计划走 spec-kit”。是否走 spec 由计划行的实际内容决定，工具描述不能假设某个模块存在——否则关掉 spec 后描述本身就在误导模型。
  2. `@waw/plan-core` 的 `STAGE_BY_SCAFFOLD` 保留 spec 步骤映射：模板已不产出这些行，但磁盘上的旧计划仍在读，删掉会把它们重新判成 locate。
  3. P2 记录中的第 1 条偏差（web 用普通六步）在 P3 后不再是“临时标志”：`buildTemplateTodos(kind, weight)` 的默认就是普通模板，agent-service 没有可贡献的模块，语义自洽。
- 验证：plan-core 10 用例、tui 203 文件 / 1978 用例、agent-service 114 文件 / 651 用例、web 55 文件 / 346 用例全过；`pnpm typecheck` 全 workspace 通过。

### P4 — 已完成（2026-11-09）

- **路由单表**：`packages/plan-core/src/route.ts` 改为 `TASK_ROUTES`（11 行：意图 → `kind?`/`weight`/`opening`/`playbook`）+ `planRoute(id)` + `routeShape(row)`。删除 `playbookForPlan(kind, weight)`：`kind`+`weight` 只描述计划形状，推不出链路——同一 `feature/standard` 可以是新增功能（deliver）、接手项目（onboard）、审验（verify-release），这也是旧 router 与旧派生函数对 onboard / verify-release / observe / orchestrate / research 给出不同答案的根因。
- **prompt router 生成**：新增 `tui/src/agent/task-chain-router.ts`，逐行渲染 `TASK_ROUTES`；`TASK_CHAIN_ROUTER_RULES = renderTaskChainRouter()`。router 行不再硬编码 `spec::*` / `waw-spec-*`（P3 之后 plan 不能假设 spec 存在）；测试断言每个 route 的意图与 book 都出现在 prompt 里。
- **摘要与结果去重**：`summaryForModel` 删除 `playbook`（TUI 与 agent-service 字段集因此完全一致，P2 记录的偏差 2 以“删字段”收口）；`cmd::plan::create` 结果删除 `construction.books`，构建方法只在工具描述与 router 各出现一次。
- **书收敛**：`waw-plan-decompose` 合并进 `waw-plan-frame`（一本覆盖定级、定形、拆分与开工检查），`BUILTIN_SKILLS_VERSION` 5 → 6，内置书 29 → 28（20 本 handbook 仍在 25 本索引内，8 本 playbook 仍追加在末尾按 id 读取）；`waw-playbook-deliver` 的选档判据表改为指向 `waw-plan-frame` 的步骤映射，不再复制定级表；`STAGE_METHOD_RULES` 的 spec 句子改为“能力工具自带方法”，不再点名某个模块。
- 文档：`plan-mode.md` 新增「链路路由」；`plan-authoring.md` 的构建流程、create 结果、机制落点改为单书单表；`docs/tui.md` 的书表与 router 段同步；`docs/architecture.md` §3.2 记录 core 单一规则源。

### P5 — 已完成（2026-11-09）

- **共享 stage 表**：`packages/shared-types` 新增契约数据 `PLAN_STAGE_ORDER` 与 `STAGE_BY_SCAFFOLD`（含 spec 行）；`@waw/plan-core` 的规则函数改为引用它并继续 re-export。desktop 不在 pnpm workspace 内、不能依赖 plan-core（`invariants` 引 `node:crypto`），此前保留了自己的旧表，P3 之后 spec 行会漂到 locate；现在 `plan-tree.ts` 直接用 shared-types 的表与顺序。
- **面板**：desktop `PlanPanel` 头部显示 `kind/weight`（如 `feature/standard`），`.plan-sub` 加省略号防止长标题换行；web `PlanPanel` 同样显示，缺省 weight 按 `standard`。web 测试与 desktop 测试各补一条断言。
- **并发**：TUI `createPlanService` 为每个会话加 read→write 串行队列（`create`/`addTodo`/`updateTodo`/`deleteTodo`/`setStatus`/`clear` 全部入队），宿主路由与模型工具并发时不再互相覆盖；回归测试覆盖“并发新增 + 完成”与“不同会话不互相阻塞”。agent-service 的 `SessionPlanService` 全程同步 fs 调用，同一事件循环内没有可插入的 await，无需改动。
- **验证矩阵**：
  - 测试：plan-core 12、tui 202 文件 / 1975 用例、agent-service 114 文件 / 651 用例、web 55 文件 / 346 用例、desktop 62 文件 / 427 用例全过；坏文件隔离、spec off、并发三个回归用例均在列。
  - `pnpm typecheck`：workspace 其余包通过；tui 唯一错误在 `src/host/bdy/bdy-timeline.ts`，来自另一并发会话未提交的改动，未触碰。`pnpm --dir desktop/agent-desktop build` 通过。
  - 浏览器（独立进程，不碰 :5191 / :3000）：`TUI_CONFIG_DIR=/tmp/... WAW_WS_ROOT=/tmp/... WAW_TUI_HOST_PORT=5300 pnpm --filter @waw/tui host` + `WAW_TUI_HOST_PORT=5300 pnpm --dir desktop/agent-desktop dev`；执行 `/plan` 创建后，面板显示 `进度 0/7 · feature/standard`，stage 分组为 理解 5 项 / 修改 1 项（`spec-implement`）/ 验证 1 项（`spec-verify`）；重启 host 后 `GET /plan?sessionId=…` 仍返回同一 7 项计划（重启持久化）。
  - **未做**：web 的 8787 浏览器验证。`pnpm start:local` 会与 systemd `waw-postgres` 共用 `.waw/pg` 与 :15432，违反“不得影响正在使用的进程”；web 面板改动（一行文本 + 缺省 weight 回退）由 jsdom 测试覆盖，未在真实浏览器复核几何。

## 6. 待确认事项

1. **权威存储布局**：推荐"每会话一份 `sessionId.json` 为权威，`<id>/plan.md` 作为派生展示"，web 读兼容旧指针；备选是反过来以 `<id>/` 为权威并让 TUI 完整镜像。
2. **跨 runtime 范围**：P2 是否本轮就统一 web 运行时（推荐是），还是先只做 TUI + 读兼容。
3. **TUI HITL**：plan 变更是否接入 `toolApproval`（推荐 create 审批、30s 自动同意，与 web 一致）。
4. **方法书收敛力度**：推荐保留 playbook/stage/spec 三类但只留一条路由来源；是否进一步合并 playbook 与 stage。

确认后按 P0 → P1 → P2 → P3 → P4 → P5 执行，每个 Phase 单独验证并汇报。
