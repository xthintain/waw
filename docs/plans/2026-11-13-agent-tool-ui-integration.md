# Agent 工具 / UI 集成度提升计划（2026-11-13）

起因：实际使用中「agent 与模型不能充分利用工具和 UI 展示」，最典型的是进度展示——
长任务在跑、工作流在推进、并行子任务在工作，但聊天里只看到一行通用工具卡，用户无法
一眼判断「现在到哪一步、还要多久、卡在哪」。

本计划先给出静态审计（数量、触发点、缺口），再给出分阶段改造方案。审计基于
`desktop/agent-desktop`（下称 desktop）与 `web` 两套前端，以及 `tui/`（desktop 的宿主内核）
与 `services/agent-service`（web 的 agent 运行时）。

## 1. 目标与非目标

**目标**

1. 模型「会用」：每个表达状态/进度的 UI 都有对应的工具与使用规则，模型知道何时调用。
2. 用户「看得到」：进度类 UI 默认可见或自动浮现，不再藏在默认关闭的窗格里。
3. 结果「读得懂」：结构化的工具结果（shell 输出、搜索结果、诊断、diff、安装结果）
   用专用卡片渲染，而不是折叠的 JSON。
4. 双端一致：desktop 与 web 对同一类工具给出同一种展示语义（组件可不同）。

**非目标**

- 不新增工具框架、不引入新依赖、不重写 UI。
- 不改 `@waw/shared-types` 协议，除非某一步确实需要新事件（届时先改契约再动两端）。
- 不把 63 个按需工具全部改成常驻——context 预算是刻意设计（`on-demand-policy.ts`）。

## 2. 现状审计

### 2.1 工具规模

| 端                   | 注册工具           | 每轮常驻广告    | 按需（`tool::search`/`load`） |
| -------------------- | ------------------ | --------------- | ----------------------------- |
| desktop（TUI 内核）  | **103**            | **40**          | **63**                        |
| web（agent-service） | **75**（静态统计） | 由 catalog 决定 | —                             |

### 2.2 前端专属 UI 覆盖

desktop 有 **12 个工具专属表面**（其余工具落到通用 `ToolRow`）：

| UI           | 触发                                                       | 组件                                                                             |
| ------------ | ---------------------------------------------------------- | -------------------------------------------------------------------------------- |
| 子代理       | `cmd::subagent`                                            | `main/SubagentCard.tsx`（`ToolBatch` 特判）                                      |
| 文件改动     | `cmd::apply_patch` 的 meta                                 | `main/FileChangesCard.tsx`、`surfaces/DiffSurface.tsx`                           |
| 画廊展示     | `ui::present`（HITL）                                      | `components/PresentGallery.tsx`                                                  |
| 轮末选项     | `ui::suggest`                                              | `main/QuickReplies.tsx`                                                          |
| 汇报/进度    | `ui::report`                                               | `main/SidePane.tsx`（`agent/report-store.ts`）                                   |
| 计划         | `cmd::plan::*`（7 个）                                     | `main/PlanPanel.tsx`                                                             |
| 规格索引     | `spec::*`（18 个）                                         | `main/SpecIndex.tsx`（挂在 PlanPanel 内）                                        |
| 目标         | `cmd::goal::*`（3 个）                                     | `main/GoalStatusBar.tsx`                                                         |
| 后台任务通知 | `cmd::task`                                                | `main/TaskNoticeCard.tsx`、`TaskStrip.tsx`、`components/BackgroundTaskPanel.tsx` |
| 工作流运行   | `workflow::*`（13 个）                                     | `main/TasksPanel.tsx`（专注模式「任务」页）                                      |
| 定时任务     | `cmd::scheduler`                                           | `main/ScheduledTasks.tsx`（专注模式/右栏）                                       |
| 人工确认     | `misc::ask_human`、`shell::exec` 审批、`workspace::switch` | `components/HitlDialog.tsx`                                                      |

其余约 **53 个工具**（shell/fs/web/code/mem/bdy/plugin/sandbox/llm/misc 族）只有通用行：
显示命令/参数 + 折叠结果，没有结构化渲染。

web 的专属渲染更少：`ToolExecutionCard` 只有 4 个能力分支（`isShell` / `isPatch` /
`isWorkflowRun` / `isInstall`），另有 `SubagentCard`、`WorkflowResultCard`、
`workflow-run-rail/`（含 `WorkflowNodeStepper`）、`PresentPanel`、`PlanPanel`、
`GoalStatusBar`、审批弹窗。约 **50+ 个工具**是通用卡。

### 2.3 「有 UI 但看不到 / 用不上」的 6 处

1. **`ui::report` 进度窗格默认关闭**。`state.sidePaneOpen` 初始为 `false`
   （`store/state.ts`），`report_updated` 只更新 `report-store`、不打开窗格
   （`agent/tui-feed-map.ts`）。工具常驻广告、描述也写了「长任务先 open 一块」，但标准模式下
   模型写了进度，用户不点开右栏就看不到。
2. **工作流进度不在聊天里**。`workflow::run` / `workflow::fill_run` 只有通用工具行；进度只在
   专注模式「任务」页（`TasksPanel`，已有 `progress.done/total` 与 `currentNodeId`）或右栏。
   web 有聊天内 `WorkflowRunRail` + `WorkflowResultCard` + 节点步进器，desktop 缺对应卡。
3. **并行任务模型无法发起**。`parallel::*` 全是子会话工具（`feed/parallel/tools.ts`），
   创建只走 `POST /parallel`；desktop 只有用户在一轮运行中点「并行」按钮
   （`Composer.tsx` → `sendParallel`）。模型侧没有「派发并行任务」的工具，`ParallelCard` /
   `ParallelRail` 因此只服务用户手动的场景。
4. **SpecIndex 基本空转**。18 个 `spec::*` 全是按需工具，且没有 `/spec` 斜杠入口；
   模型不主动 `tool::search` 就不会加载，索引面板永远是空态。
5. **ScheduledTasks 入口隐蔽**。`cmd::scheduler` 按需，且没有 `/schedule` 斜杠命令；
   UI 只在专注模式或默认关闭的右栏。
6. **PresentGallery 很少被触发**。`ui::present` 常驻，但 system prompt 只有 `ui::suggest`
   的规则（`SUGGEST_RULE`），没有「需要用户看图/文件做选择时用 present」的规则，
   模型缺少调用动机。

### 2.4 提示词侧的规则覆盖

`tui/src/agent/system-prompt.ts` 现有：`SUGGEST_RULE`、`ON_DEMAND_RULE`、`MEMORY_RULES`、
`PROJECT_RULES`，plan/goal/task 有零散规则；**没有 `ui::report`、`ui::present` 的使用规则**。
工具描述本身写得不错（`report.ts` 的 `USAGE` 已包含「长任务先 open」「steps 原地推进」
「正文只讲结论」），但规则层缺位，模型在长任务里仍倾向于把过程贴进正文。

## 3. 参考设计（社区 / 已有 agent）

只取可迁移的结构性做法，不照抄外观：

| 参考               | 可借鉴的点                                                                                   | 落到本项目                                                                    |
| ------------------ | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Claude Code        | 任务清单是 first-class（TodoWrite/TaskUpdate），工具调用有专属行与审批卡；运行中状态一直可见 | 把 plan/todo 进度与 `ui::report` 提升为常显表面；每个工具族一个渲染分支       |
| Cursor / Codex CLI | 单行运行状态（阶段 + 耗时）、命令输出卡、diff 审阅                                           | `RunStatus` 已有；补 shell stdout/stderr 与 patch 卡的结构化展示              |
| Devin / OpenHands  | 任务列表 + 终端/浏览器双面板 + 子 agent trace                                                | 并行子任务与 subagent 需要 trace 视图（步骤/活动/结果）                       |
| Aider              | diff-first review：改动先给可审阅的 diff，再谈结论                                           | `FileChangesCard` / `DiffSurface` 已有，补「在聊天流里就地展开」              |
| LangGraph Studio   | 图运行按节点高亮，节点级进度与当前节点                                                       | desktop 的 `TuiWorkflowRun.currentNodeId/progress` 已具备，补聊天内节点进度卡 |

共同点：**进度有单一真相源、状态变化自动浮现、每个工具族有匹配的展示形态**。

## 4. 设计原则

1. **进度永远可见**：进度类表面默认展开或首次事件自动打开；用户关闭后记住选择，但不能
   「模型在跑、界面无感」。
2. **工具描述即 UI 契约**：每个工具的 `description`/`usage` 末尾写清「UI 会显示什么、何时该用」，
   让模型在选择工具时就知道展示效果（`ui::report` 已是正面例子）。
3. **结构化优先**：结果有稳定结构就渲染结构，不把 JSON 丢给用户。
4. **渐进披露**：按需工具保持按需，但要给「空态引导 + 一句加载提示」，而不是空白面板。
5. **规则与 UI 一一对应**：prompt 里提到的 UI 必须真的存在；存在的 UI 必须有对应规则或
   工具描述，避免「写了没人用」。
6. **双端语义一致**：能力判定（shell/patch/workflow/install/search/diagnostics）用同一套
   语义字典；desktop 与 web 各自实现，但判定结果一致。

## 5. 工作流与改动点

### A. 进度可见性（P0）

| 编号 | 改动                                                                                                                       | 落点                                                                                                                | 验收                                                                       |
| ---- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| A1   | 首条 `report_updated` 自动打开右栏（或仅在模式坞显示未读徽标，见待决项）；用户手动关闭后本会话不再自动开                   | `store/api.ts` / `agent/tui-feed-map.ts` / `main/ChatPage.tsx`                                                      | 模型 `ui::report open` 后，标准模式无需点击即可看到窗格；关闭后不反复弹    |
| A2   | 聊天内工作流进度卡：`ToolRow` 对 `workflow::run`/`fill_run` 特判，显示状态、`done/total`、当前节点、耗时，终态显示结果摘要 | `main/ToolBatch.tsx` 或新 `main/WorkflowRunCard.tsx`，数据取 `agent/workflow-run-store.ts` + `tuiFetchWorkflowRuns` | 运行中卡片随 `workflow_run_updated` 更新；与专注模式 `TasksPanel` 数字一致 |
| A3   | 计划步骤条常显：`PlanPanel` 在顶部已挂载，补「当前 todo + 进度条」，完成项折叠                                             | `main/PlanPanel.tsx`                                                                                                | 模型更新 todo 后，聊天顶部立即反映当前项                                   |
| A4   | 并行/子代理 trace：`ParallelCard` 补 activity/步骤与终态；`SubagentCard` 补子任务进度                                      | `main/ParallelCard.tsx`、`main/SubagentCard.tsx`                                                                    | 并行子会话运行时卡片有活动行；结束后有结果摘要                             |

### B. 模型使用规则（P0）

| 编号 | 改动                                                                                                                   | 落点                                                           | 验收                                              |
| ---- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------- |
| B1   | 新增 `REPORT_RULE`：预计超过约 1 分钟的任务/多进程/需要留存的结论 → `ui::report`；步骤用 `step` 原地推进；正文只讲结论 | `tui/src/agent/system-prompt.ts`（`desktop` 分支注入）         | 长任务场景模型主动 open；正文不再刷「步骤 1/2/3」 |
| B2   | 新增 `PRESENT_RULE`：需要在图/文件/HTML 之间做选择时用 `ui::present`，不要用文字罗列选项                               | 同上                                                           | 视觉选择场景触发画廊而非纯文本                    |
| B3   | `ON_DEMAND_RULE` 补具体触发：需要规格流程/工作流图/定时任务/网盘时先搜索加载；并在错误里提示下一步                     | 同上 + `tool::search` 的描述                                   | 需要 spec/scheduler 的场景能稳定搜到并加载        |
| B4   | 每个工具的 `usage` 补一行「UI：…」（显示在工具目录与模型上下文中）                                                     | `tui/src/agent/tools/desktop/*.ts`、`business/tools/*.tool.ts` | 抽查 10 个工具，描述能回答「调用后用户看到什么」  |
| B5   | 规则与实现同测：新增规则时同步新增一条「该规则提到的工具必须在 desktop 注册」的测试                                    | `tui/src/agent/tools/desktop/alignment.test.ts`                | 规则里出现未注册工具即失败                        |

### C. 结构化结果渲染（P1）

| 编号 | 改动                                                                                                                                                                                                   | 落点                                          | 验收                                    |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------- | --------------------------------------- |
| C1   | 能力字典统一：desktop 的 `tools/catalog.ts` 增加与 web `tool-catalog.ts` 对齐的 capability（`isShell`/`isPatch`/`isWorkflowRun`/`isInstall`，新增 `isSearchResults`/`isDiagnostics`/`isFileList`）     | `desktop/.../tools/catalog.ts`                | 两个前端对同一工具名给出相同 capability |
| C2   | `ToolRow` 增加分支：shell 输出拆 stdout/stderr；搜索结果列表；`code::syntax` 诊断（文件:行:列 + 消息）；`plugin::install` 结果摘要；`fs::list_dir`/`bdy::ls` 文件列表；`mem::read_graph` 实体/关系计数 | `main/ToolRow.tsx`（或拆 `main/tool-views/`） | 上述 6 类结果不再以 JSON 为主视图       |
| C3   | 空态与错误态：结果为空、字段缺失、工具失败时给出「为什么 + 下一步」，不显示空折叠块                                                                                                                    | 同上                                          | 失败工具卡一眼能看出原因                |

### D. 模型侧并行（P2）

| 编号 | 改动                                                                                                                                                 | 落点                                                                      | 验收                                              |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------- |
| D1   | 新增 parent 侧工具 `parallel::spawn`（或 `cmd::subagent` 增加 `parallel:true`）：参数为 prompt、可选模型/推理强度。默认按需或常驻需评估 context 预算 | `tui/src/feed/parallel/tools.ts` 或 `agent/tools/desktop/suggest.ts` 附近 | 模型可在主会话派发并行子任务；`ParallelCard` 出现 |
| D2   | 并行结果合并：子任务结束后把摘要作为结构化卡片返回主会话，不要求模型轮询                                                                             | 宿主 `feed/parallel/coordinator.ts` + desktop store                       | 主会话无需手动刷新即可看到结果                    |
| D3   | 写冲突沿用 `parallel::claim`；spawn 前做冲突预检                                                                                                     | 已有机制                                                                  | 两个子任务写同一文件时被拒并给建议                |

### E. 按需能力入口（P2）

| 编号 | 改动                                                                                                                         | 落点                                   | 验收                               |
| ---- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ---------------------------------- |
| E1   | 斜杠入口：`/spec`（规格流程）、`/schedule`（定时任务）、`/workflow`（工作流模板）——仅当已加载时直达，未加载时提示先加载      | `desktop/.../slash/`、`tui/src/slash/` | 用户不必知道工具名也能触发对应面板 |
| E2   | 空态引导：`SpecIndex` 无内容时显示「运行 spec::new 或 /spec」；`ScheduledTasks` 无任务时显示「让模型用 cmd::scheduler 排期」 | 对应组件                               | 空面板不再像坏掉                   |
| E3   | 设置→工具目录支持「加载并查看」，加载后插入一条可复制的提示语                                                                | `desktop/.../settings/ToolsPanel.tsx`  | 用户可手动把能力交给模型           |

### F. 可观测与验收（P1）

| 编号 | 改动                                                                                                           | 落点                                     | 验收                                             |
| ---- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------ |
| F1   | 宿主侧计数（仅日志/调试面板，不加协议）：工具调用数、UI 表面触发数、report 窗格打开数                          | `tui/src/host/*` 或 desktop debug store  | 能回答「某工具调用了 N 次，其中 UI 渲染了 M 次」 |
| F2   | 指标：专属 UI 触发率 = 有专属 UI 的工具调用中实际渲染专属卡的比例；进度可见延迟（从 run 开始到首个进度卡出现） | 同上                                     | 改造前后可对比                                   |
| F3   | 测试：store/reducer 单测 + 组件渲染测试（vitest）；desktop 手动清单（长任务、工作流、并行、spec/日程空态）     | `desktop/agent-desktop/src/**/*.test.ts` | 新增分支均有测试；手动清单全过                   |

## 6. 分期与工作量

| 阶段    | 内容                                       | 预估     | 依赖                      |
| ------- | ------------------------------------------ | -------- | ------------------------- |
| Phase 0 | A1 + A2 + B1 + B2（进度可见性 + 两条规则） | 0.5–1 天 | 无                        |
| Phase 1 | C1 + C2（6 类结构化工具卡）                | 1–1.5 天 | A2 的卡片容器             |
| Phase 2 | D1–D3（模型侧并行）                        | 1–2 天   | 需要产品确认（预算/HITL） |
| Phase 3 | A3/A4 + E1–E3 + F1–F3                      | 1 天     | Phase 0/1 落地后          |

先 desktop，再评估 web 复用：capability 判定与卡片语义可以共享，组件各自实现。

## 7. 风险与取舍

- **context 预算**：规则文本会增加每轮固定开销。用短规则（每条 1–2 行）+ 工具描述承载细节，
  不重复罗列。
- **自动打开窗格会打断阅读**：只在首条 report 且用户未手动关闭过时自动开；之后靠未读徽标。
- **双端漂移**：capability 判定若两端各写一份，容易不同步；Phase 1 先对齐语义并加对照测试，
  再考虑抽包。
- **并行工具的产品风险**：模型自主派发子任务会消耗额度、可能写冲突；D1 建议默认关闭或
  需 HITL，等观测数据再放开。
- **不新增协议**：F1 的计数只进日志；若未来要做「UI 遥测」需要新事件，先改 `@waw/shared-types`。

## 8. 验收场景（手动）

1. **长任务**：让模型跑一个 60–120 秒的构建 → 右栏自动出现 report，步骤原地更新，
   正文只有结论。
2. **工作流**：`workflow::run` 一个多节点模板 → 聊天内卡片显示 `done/total` 与当前节点，
   结束后显示输出摘要。
3. **并行**：主会话运行中派发一个并行子任务 → `ParallelRail`/`ParallelCard` 出现并随活动更新，
   结束后主会话收到摘要。
4. **空态**：未加载 spec/scheduler 时打开对应面板 → 显示「如何启用」，而不是空白。
5. **规则一致性**：`alignment.test.ts` 校验 prompt 中提到的每个工具都已注册。

## 9. 待决项

1. A1 选择「自动打开右栏」还是「只加未读徽标」？建议前者 + 记住用户关闭。
2. D1 并行工具默认常驻还是按需？是否需要 HITL/额度上限？
3. C1 的 capability 字典是否抽到 `@waw/shared-types`（跨端共享）还是两端各一份 + 对照测试？
4. web 端是否同步 Phase 0（report 是 desktop 独有工具，web 可先做 workflow 进度卡）。

## 10. 落地记录（2026-11-13，Phase 0 + 工具卡形态）

### 10.1 已完成

| 项               | 实现                                                                                                                                                                                                                                             | 验证                                                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| A1 自动开右栏    | `report-open` reducer：本会话首条 `report_updated` 打开右栏；`sidePaneDismissed` 记住手动关闭，重新手动打开才清除                                                                                                                                | `store-side-pane.test.ts`（7 例）+ 浏览器：连接快照即开、关闭后不再弹                                    |
| A1′ 连接快照可达 | ① `provider` 先 `subscribeTuiHost` 再 `connectTuiHost`——宿主的连接快照只发一次，订阅晚于连接就全部丢失；② 快照块本身不带 `sessionId`（按会话文件存储），`tui-feed-map` 回落到帧级 `sessionId`；③ `session-state` 组装帧时把 `sessionId` 盖到块上 | 桌面 + TUI 两侧单测；浏览器实测右栏出现「工具卡验证」块                                                  |
| A1″ 迟到快照     | 会话尚未上屏时先挂起（`reportRevealPending`），切到该会话 / 侧栏 hydrate 命名它时再打开，不跨会话弹窗                                                                                                                                            | reducer 单测（挂起 / 切换揭示 / 关闭丢弃）                                                               |
| A2 工作流卡      | `main/WorkflowRunCard.tsx`（状态、`done/total`、进度条、当前节点、终态首行摘要、可展开节点/错误/输出）；`agent/workflow-run-cards.ts` 合并刷新；宿主重启后退回工具结果里的提交摘要；折叠栏恒显 `排队中 0/2` 进度 chip                            | `WorkflowRunCard.test.ts`、`workflow-run-cards.test.ts`、`workflow-format.test.ts`；浏览器 1440/960 几何 |
| A2′ 折叠栏可见   | 含 `workflow::run                                                                                                                                                                                                                                | fill_run                                                                                                 | explore` 的批次默认展开，折叠后 chip 仍显示状态与进度 | 浏览器实测 |
| B1/B2 提示词     | `system-prompt.ts` 的 `REPORT_RULE` / `PRESENT_RULE`，仅 desktop 注入；`alignment.test.ts` 校验规则提到的工具均已注册                                                                                                                            | TUI 单测                                                                                                 |
| 工具卡形态       | 设置 → 通用 →「工具卡样式」：`beats` 两拍卡（原样）/ `web` 网页版单行 / `line` 极简单行；三态共用 `useCardFacts`，只改排版                                                                                                                       | `app-settings.test.ts`；浏览器三种形态 + 展开                                                            |

### 10.2 语义决定

- 自动开右栏**只对本会话**且只对「未手动关闭」生效；迟到快照挂起到该会话上屏为止，绝不跨会话弹窗。
- 工作流卡的数据优先级：宿主 `/workflow/runs` 的最新 run → 工具结果里的提交摘要（宿主重启后）。
- 工具卡形态只影响排版；状态、耗时、args、hooks、结果的来源完全一致。

### 10.3 待决项结论

1. A1：采用「自动打开 + 记住关闭」。
2. D1：本轮不做模型侧并行工具，等并行 UI（A4）与观测数据（F1）就绪再评估。
3. C1 capability 字典仍按「两端各一份 + 对照测试」推进，未抽包。
4. web 端本轮不同步（report 是 desktop 专属）；C2 结构化工具卡可作为下一步复用点。

## 11. 落地记录（2026-11-13，Phase 1 = C1 + C2 + 空/错态）

### 11.1 已完成

| 项          | 实现                                                                                                                                                                                                                                     | 验证                                                                                          |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| C1 能力字典 | `tools/catalog.ts` 新增 `ToolCapability` + `toolCapability()`：与 web 同义的 `isShell/isPatch/isWorkflowRun/isInstall`，另加 `isSearchResults/isDiagnostics/isFileList/isMemoryGraph`；规则按「分类 + 名称末段」匹配，`mem::*` 归 memory | `catalog.test.ts`（4 例），其中对照 web `tool-catalog.ts` 逐名比较四个共同能力                |
| C2 结果模型 | 新增纯函数 `lib/tool-result-view.ts`：`buildToolResultView()` 只解析**形状确实匹配**的结果，六类之外一律 `raw`；时间/大小归一（ISO / Unix 秒、字节单位）也在此                                                                           | `tool-result-view.test.ts`（33 例）：每类形状、空态、错误 payload、截断 JSON、缺字段          |
| C2 视图组件 | `main/tool-views/`：`ToolResultView` 分发 + `ShellResult`（stdout/stderr 分栏）/`SearchResults`/`DiagnosticsResult`（文件:行:列）/`InstallResult`/`FileListResult`/`MemoryGraphResult`/`ResultFailure`                                   | 组件只排版；分支由上面的纯函数单测覆盖（desktop vitest 为 node 环境，无 jsdom，沿用既有先例） |
| C2 三态共用 | `ToolRow` 的三种卡（beats/web/line）只把「结果」区域换成 `<ToolResultView>`；beats 兜底仍 `.b-out`，web/line 仍 `.tool-pre`，其余排版与事实不变                                                                                          | 浏览器三种形态各渲染 8 张结果卡，事实文本一致                                                 |
| C3 空/错态  | 每类都有空态（无输出 / 0 条结果 / 目录为空 / 空图谱）与「下一步」；工具失败给原因（`failureReason`）+ 按工具族的下一步（`failureNextStep`），原文收进 `<details>`，不渲染空折叠块                                                        | 失败安装卡与 0 结果搜索卡浏览器实测                                                           |
| 样式        | 新增 `styles/tool-views.css`（只 `.tv-*` 类名、颜色全用 `base.css` 公开变量），按既有顺序插在 `tool-cards.css` 之后                                                                                                                      | 1440×860 / 960×600 三种卡形态均无横向溢出、结果块不越出父容器                                 |
| Demo 回放   | 无宿主时输入「结果视图」回放八条工具结果（六类 + 失败 + 0 结果）；`Step` 增 `status:'error'`，`play.ts` 走 `tool-result` 以复现错误卡                                                                                                    | `pnpm build` + 真浏览器                                                                       |

### 11.2 语义决定与边界

- **capability 决定「问哪种形状」，形状不匹配退回原文**：`shell::list` 属 shell 族但返回广告快照，长输出被宿主截到 4000 字符时 JSON 也不完整——两者都显示原文，绝不显示半个解析结果。
- `mem::read_graph` 是 web 尚未消费的能力（`isMemoryGraph`），因此对照测试只比四个共同字段；C1 的待决项 3 维持「两端各一份 + 对照测试」。
- `bdy::ls` 已具备文件列表能力，但 desktop 的 bdy 工具目前仍是占位错误（未接 bdy-core），所以桌面端看到的是失败卡；接上 RPC 后无需再改 UI。
- 未做：搜索结果分页/展开全文、诊断点击跳文件、shell 输出 ANSI 着色（都不影响「6 类结果不再以 JSON 为主视图」的验收）。
