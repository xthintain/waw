# Plan 构建指导：按任务量级计划

> 产品行为（状态机、存储、续跑）见 [`plan-mode.md`](./plan-mode.md)；本文只回答
> **什么时候该用多重的计划、以及怎么把模板裁成能执行的 todo**。
>
> 对应的构建期方法书：`waw-plan-frame`（定级、定形与拆解裁剪，P4 起两本合一），
> 随程序发布在 `tui/skills/`，启动时种入用户 skills 目录。

## 1. 问题

Plan 原来只有 `kind` 一个维度：`project` 6 步、`feature` 7 步（spec-kit）、`problem` 6 步。
于是出现两种失败：

- **小任务太重**：改一个开关默认值也被塞进 7 步 spec-kit，先建 `specs/`、写规格、写任务，
  模型在样板文档里绕圈，真正的改动只有一行。
- **大任务不够**：数据迁移、协议变更、跨端发布同样只走 7 步，没有影响面、观测与回滚，
  计划看起来"完成了"，但上线风险没有被处理。

根因不是模板本身，而是**模板被当成合同**：`kind` 决定走向，却没有任何东西决定
"这条任务需要走到多细"。

## 2. 两个维度：kind 定走向，weight 定量级

| 维度     | 取值                              | 回答的问题                   |
| -------- | --------------------------------- | ---------------------------- |
| `kind`   | `project` / `feature` / `problem` | 这是哪类工作，按哪条流程走   |
| `weight` | `quick` / `standard` / `deep`     | 这类工作这次要做到多细、多深 |

`weight` 省略时是 `standard`，与旧行为一致；旧计划文件没有这个字段也照常加载。

**kind/weight 不等于链路**。同一 `feature/standard` 可以是「新增功能」「接手项目」
「审验 diff」，对应的链路书不同，所以链路由意图决定，唯一来源是 `@waw/plan-core` 的
`TASK_ROUTES`（`planRoute(id)` 查询），system prompt 的 router 由它渲染。计划摘要只带
`kind`/`weight` 与当前 todo 的 `stage`/`skill`，不再重复一个 `playbook` 字段——那是
P1 的 `playbookForPlan(kind, weight)` 做不到的事，也是 router 与摘要互相矛盾的来源。

### 量级判据

判定顺序：**先看可逆性，再看改动面**。

| 判据       | quick                              | standard                  | deep                                         |
| ---------- | ---------------------------------- | ------------------------- | -------------------------------------------- |
| 改动面     | 1–2 个文件，单层                   | 多文件，同属一层/一个域   | 跨服务/跨端、协议、数据库、发布路径          |
| 可逆性     | 一个 commit 可回退                 | 常规回滚                  | 迁移、删除、对外契约、不可逆                 |
| 需求确定性 | 口径清楚，不需独立验收文档         | 需写清验收场景            | 需研究、决策、分阶段上线                     |
| 验收方式   | 一条命令或一个现象                 | 相关测试 + 真实入口走一遍 | 真实环境 + 回归 + 回滚验证                   |
| 计划条数   | 3                                  | kind 模板（4–9）          | 模板 + 3 条（9–15）                          |
| 典型任务   | 文案、开关、配置、单点 bug、小重构 | 新接口、新组件、模块能力  | 数据迁移、协议变更、发布、跨仓库、破坏性改动 |

不确定时取 `standard`；范围外溢再补成 `deep`。不要一上来就 `deep`，把"没想清楚"
当成"任务重大"。

只要涉及数据迁移、协议/公开接口、发布或删除，**至少 standard**；其中不可逆的直接 deep。

### 各量级生成什么

**quick（3 条）**

1. `frame` — 定形：范围、落点与验收证据（locate）
2. `change` — 实施最小改动，改完立刻验证（implement）
3. `verify` — 用真实入口复核并留下证据（verify）

不建 spec、不写 docs；验收证据必须一条命令或一个现象可判定。

**standard** — 沿用 `kind` 模板：

| kind      | todo                                                                           |
| --------- | ------------------------------------------------------------------------------ |
| `problem` | 复现 → 假设 → 证据 → 最小修复 → 回归 → 复盘                                    |
| `feature` | specify → clarify → spec-plan → spec-tasks → spec-analyze → implement → verify |
| `project` | 采集需求 → 固化决策 → 写原则 → 初始化目录 → 日志骨架 → 最小闭环验证            |

**deep** — standard + 三条，插在各自阶段内（计划仍严格 locate → implement → verify）：

| 插入位置                | todo                  | 阶段      |
| ----------------------- | --------------------- | --------- |
| 最后一个 locate 之后    | `blast-radius` 影响面 | locate    |
| 最后一个 implement 之后 | `observability` 观测  | implement |
| 最后一个 verify 之前    | `rollback` 回滚/降级  | verify    |

三条都要求写清可判定内容：影响面逐项"受影响/不受影响"；观测写明看什么、怎样算成功；
回滚写明触发条件、步骤、回滚后的验证。

## 3. 构建流程

先判断**是否需要计划**：问答、解释、查询与一步改动直接做；只有跨多步、需要记录进度/证据、
可能中断后续跑的工作才进入下面的流程。需要计划时再按量级选深度。

```text
从 router 选链路（TASK_ROUTES → waw-playbook-*）
   → 定级定形（waw-plan-frame 第 1–4 步）
   → cmd::plan::create { objective, kind, weight }
   → 裁剪拆解（waw-plan-frame 第 5 步）
   → 按 currentTodo.skill 读阶段书执行
```

### 3.1 定级定形

创建计划前先答五件事：目标、非目标、验收证据、落点、可逆性。写不出验收证据就先别创建
计划——那只会把含糊变成一串含糊的 todo。详见 `waw-plan-frame`。

```text
cmd::plan::create { objective: "…", kind: "feature", weight: "quick" }
```

创建结果只返回计划本身：`kind`/`weight`、`currentTodo` 及其 `skill`（要读的阶段书）。
不再附带 `construction.books`——构建方法只需要一本 `waw-plan-frame`，prompt 与工具描述
已经点名，结果里再列一次只是第三个入口。

### 3.2 裁剪拆解

模板是草稿，不是合同。创建后按实际落点做四件事：

| 动作 | 工具                                                        | 用法                                              |
| ---- | ----------------------------------------------------------- | ------------------------------------------------- |
| 删   | `cmd::plan::delete_todo { todoId }`                         | 不适用的项删掉，不要为了"完整"保留                |
| 改   | `cmd::plan::update_todo { todoId, title }`                  | 标题换成实际文件/模块与验证命令                   |
| 补   | `cmd::plan::add_todo { title, stage, mustComplete }`        | 迁移、兼容、开关/灰度、文档同步等模板没覆盖的工作 |
| 分组 | `cmd::plan::add_todo { kind: "group", title }` + `parentId` | 超过 15 条或一份交付物下步骤过多时，最多 3 层     |

一条好 todo 同时有：动作、落点、证据、阶段、一轮可完成。反例与改法见
`waw-plan-frame` 第 5 步。

## 4. 三个实例

### quick：把功能开关默认值改为开启

```text
weight: quick
1. 定形：确认开关名、默认值、受影响入口；证据 = 启动后读接口返回 true  [locate]
2. 在 config/features.ts 改默认值，跑该模块单测                          [implement]
3. 用真实入口重新加载并确认行为，记录命令与输出                          [verify]
```

不建 `specs/`，不写 plan.md；三步关掉即完成。

### standard：新增一个只读接口

```text
weight: standard / kind: feature
1. spec::specify 写用户故事、FR/SC、验收场景
2. spec::clarify 一次问全（≤3 问）
3. spec::plan 写技术上下文、原则检查、影响面
4. spec::tasks 拆 T### 并标 [P]
5. spec::analyze 核对覆盖与歧义
6. spec::implement 按 tasks 逐项实现并勾选
7. spec::verify 对照 SC 写 verify.md
```

### deep：会话表新增字段并回填历史数据

```text
weight: deep / kind: feature
1. spec::specify
2. spec::clarify
3. spec::plan
4. spec::tasks
5. spec::analyze
6. 影响面：读写该表的所有服务、缓存 key、导出任务、旧客户端        [locate]
7. spec::implement 迁移脚本 + 双写/兼容读
8. 观测：迁移进度、失败率、双写差异日志；成功判据 = 差异为 0      [implement]
9. spec::verify 新旧路径对照 + 历史样本回放
10. 回滚：触发条件、停止双写、回退脚本、回滚后验证                 [verify]
```

## 5. 与 spec-kit 的关系

- `feature` + `standard/deep` 才走 spec-kit；`quick` 永远不建 spec。
- spec 模块关闭时，新建的 `feature` 计划回退为普通六步模板
  （clarify-scope → blast-radius → write-plan → implement → test-verify → docs-sync），
  不再命令模型调用不存在的 `spec::*` 工具。
- spec-kit 的每个 todo 用对应能力工具（`spec::specify` / `spec::plan` / …），
  工具结果顶部自动带 `waw-spec-*` 方法书，不需要另行 `skill::read`。
- `deep` 只是在 spec-kit 计划里补三条工程风险项，不替换 spec-kit，也不要求额外文档。
- 需求一句话说不清、或验收要别人复跑时，不要用 `quick`；那说明它本来就该 standard。

## 6. 反模式

| 反模式                          | 后果                                   | 正确做法                                 |
| ------------------------------- | -------------------------------------- | ---------------------------------------- |
| 所有 feature 都建 7 步 spec-kit | 小改动淹没在文档里，token 与时间都浪费 | 按量级选 quick，或 standard 后删不适用项 |
| 大改动只写三步                  | 没有影响面/回滚，上线才发现漏调用方    | 涉及协议/数据/发布用 deep                |
| 用 deep 掩盖没想清楚            | 计划很长但没有可判定的验收             | 先补验收证据；deep 的前提是影响面可枚举  |
| 模板原样不动                    | todo 与实际文件/验收对不上             | 创建后立刻删/改/补                       |
| todo 写成"实现 X"               | 无法判断何时完成，容易提前标完成       | 写成"在 file 做 action，用 command 验证" |
| 已有计划又新建一个              | 两份计划并存，续跑指向错误目标         | 改现有计划的 todo，必要时换 weight 语义  |

## 7. 机制落点

| 内容                                 | 位置                                                                                        |
| ------------------------------------ | ------------------------------------------------------------------------------------------- |
| `PlanWeight` 类型与计划字段          | `packages/plan-core/src/types.ts`（TUI 落盘在 `tui/src/plugins/plan/store.ts`）             |
| 模板、`templateFor`、`buildTodos`    | `packages/plan-core/src/templates.ts`（`tui/src/plugins/plan/service.ts` 只做适配）         |
| feature 的 spec 步骤                 | `tui/src/plugins/spec/plan-steps.ts`（spec 模块的 `planSteps()` 贡献，关闭时回退普通模板）  |
| `cmd::plan::create` 的 `weight` 参数 | `tui/src/plugins/plan/tools.ts`                                                             |
| 构建书与阶段书的映射                 | `tui/src/plugins/plan/stages.ts`（`PLAN_CONSTRUCTION_SKILL_IDS`、`PLAN_SKILL_BY_SCAFFOLD`） |
| 内置书清单与版本                     | `tui/src/plugin-hub/skill-book/builtin.ts`                                                  |
| 链路路由表                           | `packages/plan-core/src/route.ts`（`TASK_ROUTES`，prompt router 与 `skill` 指向同一份）     |
| 方法书正文                           | `tui/skills/waw-plan-frame/SKILL.md`、`tui/skills/waw-playbook-*/SKILL.md`                  |
| 回归测试                             | `tui/src/plugins/plan/stages.test.ts`                                                       |

改模板或权重时同步更新本文件与 `plan-mode.md` 的「串行推进」一节。
