# System Prompt 任务链路（Playbooks）设计与实施计划

> 状态：已实施（2026-11-06；TUI/desktop 已完成，web 运行时未同步路由器）
> 日期：2026-11-06
> 范围：TUI / desktop 优先，web 运行时后续对齐
> 相关：[`plan-mode.md`](./plan-mode.md)、[`2026-11-06-spec-kit.md`](./2026-11-06-spec-kit.md)、[`../tui.md`](../tui.md)

## 1. 背景与目标

当前 system prompt 已经规定了「先建计划、三阶段（locate → implement → verify）、按 `currentTodo.skill` 读当前阶段书」，也把方法拆成了 21 本按需读取的 skill book。但它没有回答一个更前置的问题：

**用户这句话属于哪条任务链路？先做什么、用哪些工具、什么算完成？**

模型因此经常把不同链路混在一起：把「了解项目」当成「创建项目」，把「审验」当成「再跑一遍测试」，把「发布」当成普通实现，或者在排障时直接改代码、跳过稳定复现。计划模板只提供 `project / feature / problem` 三种骨架，无法表达「接手现有项目」「只做 review」「灰度上线」等常见意图。

本计划要做的是：

1. 盘点现有全部工具与技能书，给出**可命名、可验收**的链路目录；
2. 在 system prompt 增加一个**轻量路由器**（意图 → 计划 kind/weight → 第一本书），而不是把所有链路正文抄进 prompt；
3. 把链路细节放进 6–8 本 `waw-playbook-*` 技能书，按需读取；
4. 让计划摘要直接带出「本计划适用哪本 playbook」，保证模型在工作点上也看得到。

## 2. 现状资产盘点

### 2.1 工具面（desktop 模式 101 个工具名）

| 族                 | 数量 | 代表工具                                                                               | 能力                                           |
| ------------------ | ---: | -------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `fs`               |    7 | `fs::read_file` `fs::write_file` `fs::list_dir` `fs::move`                             | 工作区内文件读写与增删改                       |
| `cmd::apply_patch` |    1 | —                                                                                      | 按文本补丁改文件，保留上下文                   |
| `workspace`        |    2 | `workspace::switch` `workspace::read_image`                                            | 切工作区根、读图                               |
| `shell`            |    6 | `shell::exec` `shell::register/list/enable/disable/set_proxy`                          | 执行命令与命令白名单管理                       |
| `cmd::task`        |    1 | `cmd::task`                                                                            | 后台长任务：start/list/status/output/wait/kill |
| `code`             |    2 | `code::map` `code::syntax`                                                             | 结构/依赖/调用方/diff 图；tree-sitter 语法检查 |
| `session`          |    2 | `session::search_context` `session::set_title`                                         | 跨会话历史检索、标题                           |
| `web`              |    2 | `web::search` `web::fetch`                                                             | 联网搜索（SearXNG）与 GET 抓取                 |
| `browser_use`      |    1 | `browser_use`                                                                          | browser-use 脚本驱动浏览器                     |
| `cmd::plan::*`     |    6 | create / add_todo / update_todo / delete_todo / clear / get                            | 计划与串行 TODO                                |
| `cmd::goal::*`     |    3 | get / update / control                                                                 | 目标澄清、确认、审计、暂停/恢复                |
| `cmd::subagent`    |    1 | —                                                                                      | 隔离子代理，支持 tasks 并发、后台、maxRounds   |
| `cmd::scheduler`   |    1 | —                                                                                      | 定时/周期唤醒本会话                            |
| `spec::*`          |   17 | new / specify / clarify / plan / tasks / analyze / implement / verify / constitution … | spec-kit 产物与索引，每个能力自动带方法书      |
| `workflow::*`      |   12 | list_nodes / validate / save_template / run / explore / fill_run / build_link          | 图模板、校验、运行、探索                       |
| `plugin::*`        |    8 | search / install / import / configure / reload / uninstall / list / help               | 插件市场与安装                                 |
| `skill` / `tool`   |    3 | `skill::read` `tool::search` `tool::load`                                              | 读技能书、发现/加载外部工具                    |
| `mem::*`           |    9 | create_entities / create_relations / search_nodes / open_nodes / read_graph …          | 本地知识图谱                                   |
| `sandbox`          |    2 | `sandbox::e2b` `sandbox::envd`                                                         | 远端沙箱与 envd 生命周期                       |
| `bdy::*`           |    6 | ls / search / mkdir / rm / cp / mv                                                     | 百度网盘文件操作                               |
| `ui`               |    2 | `ui::present` `ui::report`                                                             | 画廊点选（HITL）、右侧汇报窗格                 |
| `misc`             |    5 | ask_human / calc / now / remote_agent_daemon / echo                                    | 提问、计算、远端 daemon 控制                   |
| `llm` / `slash`    |    2 | `llm::list_models` `slash::scan`                                                       | 模型目录、斜杠命令扫描                         |

### 2.2 技能书（21 本）

- 总纲 2 本：`waw-tools`（内置/外部工具/技能书分工）、`waw-plugins`（写插件与安装）。
- 计划构建 2 本：`waw-plan-frame`（定级定形）、`waw-plan-decompose`（裁剪模板）。
- 阶段 3 本：`waw-stage-locate` / `waw-stage-implement` / `waw-stage-verify`。
- spec-kit 14 本：constitution / specify / clarify / plan / research / data-model / contracts / quickstart / tests / tasks / analyze / implement / checklist / verify。

### 2.3 计划模板（7 种骨架）

| 种类               | standard                                                               | deep 追加            |  步骤数 |
| ------------------ | ---------------------------------------------------------------------- | -------------------- | ------: |
| quick（不分 kind） | frame → change → verify                                                | —                    |       3 |
| project            | 采集必问项 → 固化决策 → 原则文档 → 目录/工程配置 → 日志骨架 → 最小闭环 | 影响面 / 观测 / 回滚 |  6（9） |
| feature            | 规格 → 消歧 → 技术计划 → 任务拆分 → 一致性分析 → 实现 → 验收           | 同上                 | 7（10） |
| problem            | 复现 → 假设 → 证据 → 修复 → 回归 → 复盘                                | 同上                 |  6（9） |

### 2.4 横向能力（可挂到任意链路）

`cmd::subagent`（并行/隔离）、`cmd::task`（后台长任务）、`cmd::scheduler`（定时）、`workflow::*`（图编排）、`browser_use`（浏览器）、远端/沙箱/网盘（执行面）、`mem::*` + `session::search_context`（记忆）、`ui::present` + `ui::report`（人与进度表面）、`plugin::*` + `tool::*`（扩展）。

## 3. 链路目录（31 条，7 类，12 条核心）

记号：★ = 核心链路；「→」= 主要步骤；`[书]` = 该步应读的技能书；「证据」= 关闭该链路前必须留下的东西。

### A. 认知与定位（4）

**A1 ★ 项目接手 / 认知（onboarding）**
触发：了解这个项目、从哪里开始、怎么跑、有哪些坑。
步骤：目录与入口（`fs::list_dir` + `code::map structure`）→ 依赖与调用流（`code::map deps`）→ 构建/测试/启动（`shell::exec`）→ 风险清单（`code::syntax` + `session::search_context`）→ 产出项目地图。
书：`waw-stage-locate`；计划：feature/standard（或 quick）。
证据：能指出入口文件、构建/测试/启动命令、关键模块、已知风险与下一步。

**A2 ★ 影响面 / 调用链**
触发：改这个函数会影响谁、协议/数据能不能动。
步骤：目标符号（`fs::read_file`）→ 调用方（`code::map importers --depth 2`）→ 依赖流（`code::map deps`）→ 协议/数据/测试（`spec::read` / `code::map diff`）→ 影响清单。
书：`waw-stage-locate`；deep 计划的 `blast-radius` 行。
证据：受影响文件、调用方、协议、数据迁移点、需要复跑的测试清单。

**A3 需求消歧**
触发：需求含糊、验收标准不清、存在取舍。
步骤：复述目标 → 找歧义（`spec::read` / 代码现状）→ 一次问全（`misc::ask_human`，≤3 问）→ 写回验收口径（`spec::clarify` / `spec::specify`）。
书：`waw-spec-clarify`（工具自动带）；计划：feature/locate。
证据：用户故事、FR/SC、验收场景，且无「待定」。

**A4 外部调研 / 技术选型**
触发：需要外部资料、版本/许可、方案对比。
步骤：检索（`web::search`）→ 读官方来源（`web::fetch`）→ 对比（版本/许可/维护状态）→ 记录结论（`spec::research` 或计划 todo）→ 取舍（`misc::ask_human`）。
书：`waw-spec-research`；证据：每条结论带来源 URL 与适用条件。

### B. 问题修复（5）

**B1 ★ Bug 复现 → 根因 → 修复 → 回归（problem 模板）**
触发：报错、行为不符、线上问题。
步骤：稳定复现（`shell::exec` / 测试命令）→ 假设与排除顺序 → 证据（日志、断点、`code::map importers`、`session::search_context`）→ 最小修复（`cmd::apply_patch` / `fs::write_file`）→ 回归（同路径复跑 + 相邻用例）→ 复盘。
书：`waw-stage-locate` → `waw-stage-implement` → `waw-stage-verify`；计划：problem。
证据：修复前可复现的失败、修复后同路径通过、回归范围与结果。

**B2 线上故障 / 日志排查**
触发：线上报错、指标异常、部署后故障。
步骤：采集（`shell::exec` 日志/`web::fetch` 指标）→ 时间线 → 可疑变更（`code::map diff`）→ 回滚或修复（`misc::ask_human` 后）→ 验证 → 记录。
工具补充：`ui::report` 开一块实时进度；不可逆操作先问人。
证据：时间线、根因/排除项、回滚或修复后的验证结果。

**B3 性能剖析**
触发：慢、卡、内存/CPU 高。
步骤：基线测量（`shell::exec` / `cmd::task`）→ profile → 热点（`code::map`）→ 最小优化 → 同条件复测。
书：`waw-stage-locate/implement/verify`；计划：deep。
证据：优化前后同一命令的数值对比与测试结果。

**B4 构建 / 依赖故障**
触发：install/build 失败、镜像/网络、工具链。
步骤：读 manifest/lockfile → 最小复现（`shell::exec`）→ 区分代码/网络/版本 → 修复或 pin → 干净构建。
证据：失败命令与输出、修复命令、干净环境通过。

**B5 兼容 / 回归对比**
触发：升级、重构、行为可能变化。
步骤：旧行为基线 → 变更面（`code::map diff`）→ 双跑/差分 → 归因 → 结论。
证据：旧/新对照结果与差异解释。

### C. 功能交付（4）

**C1 ★ 小改动（quick）**
触发：一两处文件、可逆、一条命令可验收。
步骤：定形（范围/落点/验收，`waw-plan-frame`）→ 最小改动（`cmd::apply_patch`）→ 语法检查（`code::syntax`）→ 真实入口验证（`shell::exec`）。
书：`waw-plan-frame` + 三阶段书；计划：quick。
证据：一条可复跑的命令输出。

**C2 ★ 标准功能交付（feature + spec-kit）**
触发：新功能、多文件、需要规格。
步骤：`spec::new` → `spec::specify` → `spec::clarify` → `spec::plan` → `spec::tasks` → `spec::analyze` → `spec::implement` → `spec::verify`；按需 `spec::research` / `spec::data-model` / `spec::contracts` / `spec::quickstart` / `spec::tests` / `spec::checklist`。
书：每步工具自动带 `waw-spec-*`；实现阶段读 `waw-stage-implement`。
证据：spec 验收场景逐条通过 + checklist 勾选 + 真实 run 记录。

**C3 ★ 深水区变更（协议 / 数据 / 发布 / 不可逆）**
触发：跨层、改协议、改数据模型、发布或不可逆操作。
步骤：影响面（`code::map importers/deps/diff`）→ 契约与数据模型（`spec::contracts` / `spec::data-model`）→ 迁移与兼容 → 实现 → 观测（`ui::report`）→ 回滚演练 → 验收。
书：`waw-spec-plan` / `contracts` / `data-model` + `waw-stage-*`；计划：deep。
证据：调用方清单、迁移/回滚命令、观测指标、回滚演练结果。

**C4 测试先行**
触发：行为明确、需要防回归。
步骤：`spec::tests` 写失败用例 → 实现 → 全量/定向测试 → 记录覆盖率或断言清单。
证据：先红后绿的测试记录。

### D. 新建与治理（4）

**D1 ★ 新项目骨架（project 模板）**
触发：从零建项目、初始化骨架。
步骤：采集必问项（`misc::ask_human`）→ 固化决策/门槛 → 原则文档（`spec::constitution`）→ 目录与工程配置（`fs::*` / `shell::exec`）→ 日志 / request id 骨架 → 最小闭环（`shell::exec`）。
书：`waw-spec-constitution` + `waw-stage-*`；计划：project。
证据：目录树、可运行命令、日志样例、原则文档条款。

**D2 ★ Spec-driven 新功能（完整 spec-kit）**
触发：需要完整规格、契约、任务拆分。
步骤：见 C2 的 7 步；额外产物按需：research / data-model / contracts / quickstart / tests / checklist。
书：14 本 spec 书按步骤自动带；证据：`specs/<NNN>-<slug>/` 下产物齐全且互相一致。

**D3 宪法 / 原则修订**
触发：新增不可谈判约束、调整工程门槛。
步骤：读现状 → 条款化（每条可判定）→ 影响面（`code::map diff`）→ 迁移计划 → 复核。
书：`waw-spec-constitution`；证据：每条原则有检查方式与适用边界。

**D4 架构重设计 / 迁移**
触发：跨模块重构、技术栈替换、服务拆分。
步骤：现状地图（`code::map structure/deps`）→ 质量属性与约束（`misc::ask_human`）→ 方案对比（`web::search`）→ 影响面/迁移步骤 → 分阶段落地 → 回滚预案。
书：`waw-spec-plan` / `waw-stage-*`；计划：deep。
证据：方案取舍理由、迁移顺序、每阶段可回滚点。

### E. 复核与交付（5）

**E1 ★ 代码审验（review）**
触发：看这段 diff、审一下、合并前检查。
步骤：读 diff（`shell::exec git diff`）→ 逐处检查（正确性/边界/错误处理/并发）→ 静态检查（`code::syntax`）→ 调用方影响（`code::map importers`）→ 运行验证 → 结论。
书：`waw-stage-verify`；证据：按文件列出的问题与「已验证/未验证」边界。

**E2 ★ 真实验证 / 冒烟**
触发：确认真的能用、跑一下、冒烟。
步骤：起环境（`shell::exec` / `cmd::task`）→ 主路径 → 关键分支 → 负向用例 → 证据（日志/截图/`ui::report`）。
书：`waw-stage-verify`；工具补充：`browser_use` + `workspace::read_image` 做 UI 证据。
证据：真实入口的输出，不只是单测。

**E3 发布上线（灰度 / 回滚）**
触发：上线、发布、部署。
步骤：构建（`cmd::task`）→ 配置/迁移 → 发布（**先 `misc::ask_human` 获准**）→ 冒烟 → 观测 → 回滚预案。
书：`waw-stage-verify`；计划：deep 的 `observability` + `rollback` 行。
证据：发布命令与版本、冒烟结果、观测指标、回滚命令。

**E4 事故复盘**
触发：故障后的复盘、改进项。
步骤：时间线（`session::search_context`）→ 根因 → 影响 → 改进项 → 验证改进（`code::map diff`）。
工具补充：`ui::report` 一块一块写；`mem::*` 沉淀实体/关系。
证据：每条改进项有负责人/验收方式（或明确待定）。

**E5 文档同步**
触发：代码改了文档没改、契约/README 过期。
步骤：diff（`code::map diff`）→ 找文档缺口（`spec::index/spec::read`）→ 更新（`fs::*`）→ 链接/命令校验（`shell::exec`）。
证据：文档与代码一致的可验证点（命令、路径、契约字段）。

### F. 自动化与并行（4）

**F1 ★ 子代理并行**
触发：可独立拆分的调研、审阅、多文件实现。
步骤：拆任务（写清边界与产出）→ `cmd::subagent { tasks: [...] }`（可 `background: true`）→ 汇总 → 逐项核对/合并 → 主会话验证。
约束：并行写同一文件会冲突；写操作按文件集串行，调研/审阅可并发。
证据：每个子任务的结果与文件清单；主会话二次验证。

**F2 后台长任务**
触发：构建、安装、批量处理、长测试。
步骤：`cmd::task start`（或 `shell::exec` 超预算自动转后台）→ 继续别的工作 → `output/wait` → 验证。
证据：任务 id、退出码、输出尾部。

**F3 定时 / 周期任务**
触发：每天早上跑、每隔 N 分钟检查、/loop。
步骤：`cmd::scheduler schedule`（`delayMs` / `runAt` / `intervalMs`）→ 立即执行一次 → 回报 id 与停止条件；取消用 `cancel`。
证据：任务 id、间隔、取消方式。

**F4 工作流画布**
触发：多节点流水线、可复用模板、图运行。
步骤：`workflow::list_nodes` / `get_node_info` → `validate` → `save_template` → `run`（或 `templateId`）→ `explore` / `fill_run` → `build_link`。
证据：模板 id、校验结果、run 状态与产物。

### G. 扩展与表达（5）

**G1 浏览器自动化 / UI 验证**
触发：网页操作、截图证据、端到端验证。
步骤：`browser_use` 脚本（可选 url）→ 截图落工作区 → `workspace::read_image` 读字 → 断言/继续；API 层用 `web::fetch`。
证据：截图路径 + 断言结果。

**G2 远端 / 沙箱 / 网盘**
触发：远端机器、隔离环境、网盘文件。
步骤：`workspace::switch`（本地）或远端绑定 → `sandbox::e2b` / `sandbox::envd` 或 `bdy::*` → 操作 → 回收/校验。
约束：远端工作区不支持 spec；bdy-core 只应由本机 agent-service 拉起，不暴露网络。
证据：操作前后状态与校验命令。

**G3 跨会话知识 / 记忆**
触发：以前怎么解决的、沉淀经验。
步骤：`session::search_context` 检索 → 提炼 → `mem::create_entities/create_relations/add_observations` → 后续 `mem::search_nodes` / `open_nodes`。
证据：实体/关系名与来源会话。

**G4 插件 / 技能 / MCP 扩展**
触发：需要外部工具、安装插件、写技能书。
步骤：`waw-tools` 分清内置/外部 → `tool::search` → `tool::load` → 调用；安装 `plugin::search/install/import/configure/reload`；开发先 `plugin::help` + `waw-plugins`。
证据：工具名可调用、插件状态、失败原因。

**G5 展示 / 汇报**
触发：多方案选择、长任务进度、结论留存。
步骤：画廊选择 `ui::present`（pick_one/pick_many/confirm）；长任务 `ui::report`（open/step/update/summary/facts/artifacts）；截图用 `workspace::read_image`。
证据：用户选择回执、report 终态（done/failed/partial/cancelled）。

## 4. 组合空间与计数口径

- **机制层可枚举**：7 种计划模板 × 3 个阶段 = 21 个「阶段 × 书」槽位；spec-kit 15 个能力工具 × 3 阶段 = 45 个工具-阶段对（只有部分是常用组合）。
- **横向能力**：8 类（子代理、后台任务、定时、工作流、浏览器、远端/沙箱/网盘、记忆、插件/展示）可以挂到任意链路内部，产生 31 × 8 = 248 个「朴素变体」。
- **实用链路**：按「有明确触发条件 + 至少两个工具/书组合 + 有独立验收证据」收敛，得到 **31 条**；其中 **12 条核心**（A1、A2、B1、C1、C2、C3、D1、D2、E1、E2、F1、F2）。
- 其余组合要么是同一链路的 weight 变体（quick/standard/deep），要么只是步内工具替换，不构成独立链路。

## 5. 现状缺口

1. **没有意图路由器**：模型只能从 `cmd::plan::create` 的描述里推断 kind/weight；「了解现有项目」「只做 review」「发布」没有对应骨架。
2. **onboarding 没有模板**：`project` 是「新建项目」，不是「接手已有项目」；A1/A2 目前只能借 feature/quick 计划手写 todo。
3. **review 不是独立链路**：E1 依赖 verify 阶段书，用户单独说「审一下」时没有入口。
4. **release 没有模板**：deep 计划有 observability/rollback 行，但发布步骤（构建、迁移、灰度、观察）没有书面链路。
5. **无链路级验收契约**：31 条链路的「完成证据」没有统一写法，模型容易把「跑过命令」当成「验证过」。
6. **计划摘要不带 playbook**：`summaryForModel` 只给 stage/skill；工作点上没有「本计划属于哪条链路」的提示。

## 6. 设计

### 6.1 system prompt 只放路由器

在 `STAGE_METHOD_RULES` 之前插入一段（约 10–15 行）「任务链路选择」：

```text
## 任务链路选择（先判定，再建计划）
先判断用户要的是哪条链路，再决定 plan kind/weight 与第一步；链路细节读对应 playbook，不要把全部步骤写进推理。
- 接手/了解现有项目 → feature/standard → code::map structure + waw-stage-locate → waw-playbook-onboard
- 排障/修 bug → problem/standard（数据/发布用 deep）→ 稳定复现 + waw-stage-locate → waw-playbook-diagnose
- 小改/单点 → quick → waw-plan-frame → waw-playbook-deliver
- 新功能/需求 → feature/standard+ → spec::new → waw-playbook-deliver
- 新项目 → project/standard（跨层用 deep）→ 必问项 + waw-spec-constitution → waw-playbook-build-spec
- 协议/数据/发布/不可逆 → deep → blast-radius/observability/rollback → waw-playbook-deep-change
- 调研/选型 → quick 或 feature/locate → web::search + waw-spec-research → waw-playbook-build-spec
- 审验/验收/上线 → verify → git diff + 真实运行 → waw-playbook-verify-release
- 并行/长任务/定时/工作流 → 按需 quick → cmd::subagent / cmd::task / cmd::scheduler / workflow::* → waw-playbook-orchestrate
- 知识沉淀/展示 → quick → session::search_context / mem::* / ui::report / ui::present → waw-playbook-observe
不确定时选 standard，并在第一个 locate todo 里写清「走哪条链路、完成证据是什么」。
```

### 6.2 新增 8 本 playbook 技能书（按需读取）

| 书 id                         | 覆盖链路          | 内容要点                                           |
| ----------------------------- | ----------------- | -------------------------------------------------- |
| `waw-playbook-onboard`        | A1、A2            | 项目地图、入口、构建/测试、风险；影响面查询顺序    |
| `waw-playbook-diagnose`       | B1–B5             | 复现→假设→证据→修复→回归；线上/性能/构建/兼容变体  |
| `waw-playbook-deliver`        | C1、C2、C4        | quick / feature / 测试先行；spec-kit 何时升级      |
| `waw-playbook-deep-change`    | C3、D4            | 影响面、契约/数据、迁移、观测、回滚演练            |
| `waw-playbook-build-spec`     | D1–D3、A4         | 新项目、完整 spec、宪法、调研                      |
| `waw-playbook-verify-release` | E1–E3             | diff 审验、真实 run、发布/灰度/回滚                |
| `waw-playbook-observe`        | E4、E5、G3、G5    | 复盘、文档同步、记忆沉淀、汇报                     |
| `waw-playbook-orchestrate`    | F1–F4、G1、G2、G4 | 子代理、后台任务、定时、工作流、浏览器、远端、插件 |

每本 80–150 行：进入条件、步骤（工具/书）、验收证据、常见错误、与其他链路的切换点。

**索引上限（必须处理）**：prompt 里的技能书索引只列前 25 本（`skill-book/read.ts` 的 `books.slice(0, 25)`），当前 21 本已接近上限。8 本 playbook 必须追加在 `BUILTIN_SKILL_IDS` 末尾（阶段书之后），这样现有 21 本仍全部可见；playbook 不进索引，但路由器直接点名 id，`skill::read { id }` 仍可读。若后续希望它们也出现在索引里，再单独把上限从 25 提到 35（一行改动 + 测试），不与本轮混在一起。

### 6.3 计划摘要带 playbook

在 `tui/src/plugins/plan/tools.ts` 的 `summaryForModel` 中按 `kind + weight` 派生 `playbook` 字段（不新增存储、不改协议）：

```ts
playbook: 'waw-playbook-diagnose' // problem
```

`cmd::plan::create` 的返回与 `cmd::plan::get` 都会带出它，模型无需记忆映射表。

### 6.4 不新增计划 kind（本轮）

新增 `explore` / `review` kind 会同时改 TUI、agent-service、desktop Plan 面板与 prd 文档，收益有限。先通过 playbook + feature/quick 计划覆盖；若实测「接手项目」和「纯 review」频繁出现，再按 Q74 单独提案。

### 6.5 web 运行时对齐

web 的 `agent-system-prompt.ts` 保留同一段路由器；playbook 书由 TUI 的技能书目录提供（web 的 skill 来源不同，需确认其是否能读 `tui/skills`）。本轮先做 TUI/desktop；web 只同步路由文案，不复制书。

## 7. 实施步骤（文件级）

实施记录：8 本 playbook 全部落地；`BUILTIN_SKILLS_VERSION` 4 → 5；路由器已插入静态 prompt；`summaryForModel` 已带 `playbook`；`docs/tui.md` 增补「任务链路与 playbook」；tui 全量测试、typecheck、lint、prettier 通过。web 侧未改。

1. 新增 `tui/skills/waw-playbook-*/SKILL.md` 8 本。
2. `tui/src/plugin-hub/skill-book/builtin.ts`：把 8 个 id 加入 `BUILTIN_SKILL_IDS`，`BUILTIN_SKILLS_VERSION` +1。
3. `tui/src/agent/system-prompt.ts`：新增 `TASK_CHAIN_ROUTER_RULES` 并插入 `STAGE_METHOD_RULES` 之前。
4. `tui/src/plugins/plan/tools.ts`：`summaryForModel` 增加 `playbook` 派生；`create` 返回自然带上。
5. 单测：
   - `system-prompt`：路由器文本存在且包含 8 个书 id。
   - `plan/tools`：problem → diagnose、project → build-spec、feature/quick → deliver、deep → deep-change。
   - `builtin`：8 个新书被 seed 且顺序在阶段书之前/之后符合预期。
6. 文档：`docs/tui.md` 增补「任务链路与 playbook」一节；本文件状态改为「已实施」。

## 8. 影响面与回滚

- 影响面：system prompt 增加约 200–300 字；技能书从 21 本增至 29 本，其中 8 本 playbook 追加在清单末尾、不进 25 本 prompt 索引（由路由器按 id 点名，`skill::read` 可读）；计划摘要多一个字段（向后兼容）。
- 不改协议、不改 Prisma、不改计划文件格式；旧会话无需迁移。
- 回滚：删除 8 个 id 与 prompt 段落即可；`playbook` 字段可保留（可选字段）。
- 风险：prompt 变长可能稀释注意力；用「只放路由器 + 按需读书」控制；若模型仍混链路，再把某条链路的 3 行摘要提升进 prompt。

## 9. 验证方案

1. **单测**：上述 3 组；`pnpm --filter @waw/tui test`；`typecheck`。
2. **脚本化模型**：用 scripted LLM 跑 6 个意图（接手/排障/小改/新功能/新项目/审验），断言首次 `cmd::plan::create` 的 kind/weight 与首个 `skill::read` 或 `spec::*` 符合路由器。
3. **真实模型冒烟**：在隔离 host（自有 `TUI_CONFIG_DIR` / 端口 / PID）里跑 3 条核心链路（A1、B1、C2），检查计划 todo 与证据字段；不触碰用户正在使用的进程。
4. **回归**：现有 1883 个 tui 测试全绿；spec 书自动附带行为不变。

## 10. 已决定

- 8 本 playbook 全做（不先缩到 3 本）。
- `playbook` 字段本轮就加进计划摘要，常驻在工作点上。
- web 运行时本轮未同步，仍用 `agent-system-prompt.ts` 的旧方法段；后续单独对齐路由文案（不复制书）。

## 附录：31 条链路索引

| 编号 | 链路           | 核心 | 计划 kind/weight | 主书                    |
| ---- | -------------- | :--: | ---------------- | ----------------------- |
| A1   | 项目接手       |  ★   | feature/standard | playbook-onboard        |
| A2   | 影响面         |  ★   | feature/deep     | playbook-onboard        |
| A3   | 需求消歧       |      | feature/standard | waw-spec-clarify        |
| A4   | 外部调研       |      | quick/standard   | waw-spec-research       |
| B1   | Bug 修复       |  ★   | problem/standard | playbook-diagnose       |
| B2   | 线上故障       |      | problem/deep     | playbook-diagnose       |
| B3   | 性能           |      | feature/deep     | playbook-diagnose       |
| B4   | 构建依赖       |      | problem/standard | playbook-diagnose       |
| B5   | 兼容回归       |      | feature/standard | playbook-diagnose       |
| C1   | 小改动         |  ★   | quick            | playbook-deliver        |
| C2   | 标准功能       |  ★   | feature/standard | playbook-deliver        |
| C3   | 深水区变更     |  ★   | feature/deep     | playbook-deep-change    |
| C4   | 测试先行       |      | feature/standard | playbook-deliver        |
| D1   | 新项目         |  ★   | project/standard | playbook-build-spec     |
| D2   | Spec 新功能    |  ★   | feature/standard | playbook-build-spec     |
| D3   | 宪法原则       |      | project/standard | playbook-build-spec     |
| D4   | 架构迁移       |      | project/deep     | playbook-deep-change    |
| E1   | 代码审验       |  ★   | quick/feature    | playbook-verify-release |
| E2   | 真实验证       |  ★   | quick/feature    | playbook-verify-release |
| E3   | 发布上线       |      | feature/deep     | playbook-verify-release |
| E4   | 事故复盘       |      | problem/standard | playbook-observe        |
| E5   | 文档同步       |      | quick            | playbook-observe        |
| F1   | 子代理并行     |  ★   | 按需             | playbook-orchestrate    |
| F2   | 后台长任务     |  ★   | 按需             | playbook-orchestrate    |
| F3   | 定时任务       |      | 按需             | playbook-orchestrate    |
| F4   | 工作流画布     |      | 按需             | playbook-orchestrate    |
| G1   | 浏览器验证     |      | quick            | playbook-orchestrate    |
| G2   | 远端/沙箱/网盘 |      | 按需             | playbook-orchestrate    |
| G3   | 跨会话记忆     |      | quick            | playbook-observe        |
| G4   | 插件扩展       |      | 按需             | playbook-orchestrate    |
| G5   | 展示汇报       |      | 按需             | playbook-observe        |
