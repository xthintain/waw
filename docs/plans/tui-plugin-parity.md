# TUI / agent-desktop 与 Web Agent 机制对齐 + 大模块插件化

## 目标

把 TUI 内核与 `desktop/agent-desktop` 在**机制与策略**上对齐到 `services/agent-service` 的水平，
只保留一处允许的差异：

- **传输**：TUI 用 SSE + POST 控制，Web 用 WS。（唯一不要求一致的点）

其余全部对齐：

1. 运行生命周期接缝（回合开始 / 审批 / 压缩策略 / 回合结束 / 续跑 / 唤醒 / 事件出口）。
2. 每会话并发运行、运行级 model / reasoning、断线续传游标、历史分页、token 合并、截断上限。
3. Plan / Goal / Pursuit / Scheduler / Subagent / Workflow / Memory / Hooks / Attachment /
   Present / Title / Observability / Remote 等机制存在且可被模型与 UI 使用。
4. **大模块必须是插件**：功能代码不进入 `composition.ts` / `runner.ts`，内核只提供接缝与 SDK。

判定「大模块」：自有状态机、持久化、后台循环、或自带 UI，满足其一即是。

## 现状差距（2026-10）

| 维度       | Web Agent                         | TUI 现状                                        |
| ---------- | --------------------------------- | ----------------------------------------------- |
| 生命周期链 | 运行各阶段均有钩子                | 只有 `itemToBlock` / `toolCall` 两条链          |
| 功能入口   | 模块化注册                        | plan/goal/… 只是模型可调工具，无状态机/后台循环 |
| 并发       | `activeRuns: Map<requestId, run>` | host 单活动 run                                 |
| 事件       | 22 种 `AgentStreamEvent`          | 11 种，字段子集                                 |
| 上下文     | 两阶段异步压缩 + 续跑             | 同步 extractive/summary，已有硬上限             |
| 会话       | 分页、检查点、恢复、重生成        | JSONL + `/resume`，无分页/重生成                |
| 插件       | 工具/模块/服务                    | 工具/模块/服务/UI/斜杠，但 SDK 原语不足         |

## 边界

**内核（不是插件，保持薄）**

- 插件加载器、模块注册表、命名管线引擎、工具执行器、HITL 通道、
  事件总线 + 环形缓冲、prompt 骨架、HTTP/SSE 宿主、SDK 原语。

**必选插件**：`llm-provider`、`session-store`。

**可选插件**：`compaction` `markdown` `extern` `hitl` `shell` `plan` `goal` `pursuit`
`scheduler` `subagent` `workflow` `memory` `hooks` `attachment` `present` `title`
`observability` `remote`。

**允许的差异**：SSE vs WS；存储引擎（sqlite/JSONL vs PG）；单进程 vs 微服务；
无多租户 / JWT / 部署形态对齐。

## 十二条管线

| 管线               | 形态                               | 现状 |
| ------------------ | ---------------------------------- | ---- |
| `itemToBlock`      | LLM 流项 → 渲染块                  | 已有 |
| `toolCall`         | 工具名 + 参数 → 结果               | 已有 |
| `inputEnrich`      | 用户输入 → 补齐后的输入            | 新增 |
| `promptBuild`      | 基础 prompt + 段落 → 最终 prompt   | 新增 |
| `turnStart`        | 回合开始，可注入消息               | 新增 |
| `toolApproval`     | 工具调用 → detect/allow/deny/ask   | 新增 |
| `compactionPolicy` | 用量 + 上限 → skip/soft/hard       | 新增 |
| `turnEnd`          | 回合结束通知                       | 新增 |
| `runEnd`           | 整次运行结束通知（轮数/耗时/结果） | 新增 |
| `continuation`     | 无工具回合后是否续跑、注入什么     | 新增 |
| `wakeInject`       | 运行前注入后台唤醒消息             | 新增 |
| `eventOut`         | 事件出口过滤/改写                  | 新增 |

约定：

- 空链 = identity，**行为零变化**；这是整个迁移成立的前提。
- 同步链必须纯；异步能力通过 stage 返回 Promise 由调用方 await（Step 2 再放开 2s 超时）。
- stage 只能由插入它的插件移除（`PluginModuleBridge` 现有所有权规则）。

## 分阶段

### Phase A — 内核接缝 + SDK + 打包（本轮，已完成）

- `ModuleMeta.owns`：模块声明自己拥有的工具 / 管线 / prompt 段 / UI。
- 通用工具闸门：按 `owns.tools` + 模块开关决定工具是否可见、可调用；删除 `shell::exec` 硬编码。
- `core/pipeline-names.ts` + `agent/pipelines.ts`：12 条链，空链 identity。
- runner 接入 `turnStart` / `toolApproval` / `compactionPolicy` / `turnEnd` / `runEnd` / `continuation` / `eventOut`。
- composition 接入 `inputEnrich` / `promptBuild` / `wakeInject`。
- `PluginApi` 扩展：`modules.declare` / `prompt.section` / `store` / `timers` / `events` /
  `llm` / `session`；全部有真实 host 实现。
- 插件包：`<name>.plugin.mjs` 之外支持 `<dir>/plugin.json` + `entry`。
- 测试：kernel purity、管线空链 identity、`owns` 闸门、SDK 原语、插件包加载、OFF 矩阵。

验收：现有 10 模块逐个关闭 → 对应工具消失 / stage 为空 / 段落不注入；行为零变化。
（`agent/off-matrix.test.ts` 覆盖 7 个可选模块 + 3 个必选模块的边界；“全开 = 无模块系统”逐项比对工具面、管线键和 prompt 结果。）

### Phase B — Host 对齐

- 每会话并发 run（`Map<sessionId, RunState>`），单会话单 run。
- 运行级 `modelId` / `reasoningEffort`，不再用进程级指针。
- `/events?after=<seq>` SSE 游标补发；所有控制走 POST。
- HITL 按 `sessionId + callId` 键控；`hitl_resolved` 广播。
- 历史分页、工具结果截断上限、token 合并、检查点 / 恢复 / 重生成。
- 事件契约升级为 Web 超集，双发一个版本；`@waw/shared-types` 仅类型依赖。
- 二进制附件上传 + SHA-256 去重。

Phase B 实现状态（2026-10-27）：上面各项均已落地。事件契约一项做了如下落地与一处
**偏离计划**：

- **名字对齐**：`tui/src/feed/events.ts` 采用 web `AgentStreamEvent` 的同名成员
  （`run_started` `run_timing` `run_ended` `interrupted` `error` `queued`
  `goal_updated` `plan_updated` `goal_iteration` `session_updated`
  `plugins_updated` `workflow_run_updated` `context_stats` `hitl_resolved`）。流式内容仍是
  TUI 自己的 `block`（web 的 token/thinking/tool_call/tool_result 的合并投影），
  `memory_sync` / `history_page` 由 `GET /events?after=<seq>` 补发 +
  `POST /sessions/history` 分页替代。两者在 `WEB_EVENT_CARRIERS` 表里逐条登记。
- **偏离「`@waw/shared-types` 仅类型依赖」**：**没有**从 `tui/src` 引用该包。它的
  `types` 指向 `./dist/index.d.ts`，而 `pnpm -r typecheck` 不会先构建依赖；类型依赖会让
  typecheck 依赖上一次 build 或包顺序。改为契约测试
  `tui/test/web-event-parity.test.ts`：直接读
  `packages/shared-types/src/index.ts` 的 `AgentStreamEvent` 联合，断言 22 个成员与
  `WEB_EVENT_CARRIERS` 的键集合完全相等（多一个、少一个都失败）。共享类型仍是唯一权威，
  只是校验发生在测试而不是 import 解析。
- 机制侧通过 `BundledHost.emit` 上报 goal/plan/pursuit 变化，由 feed 统一打上
  `sessionId` / `requestId`；`callId` 已进入工具块与 HITL 事件，供桌面按调用配对卡片。

### Phase C — 机制插件（已完成 2026-10-27）

`plan` `goal` `pursuit` `scheduler` `subagent` `memory` `hooks` `attachment` `present`
`title` `observability` → 全部落成 `BundledPlugin`，经 Phase A 的接缝接入，在
`/modules` 里可见、可单独关闭。

| 模块            | 拥有                            | 关闭后的效果                                                                |
| --------------- | ------------------------------- | --------------------------------------------------------------------------- |
| `attachment`    | pipeline `inputEnrich`          | 模型只收到用户输入的文字；图片不内联、不附路径块（transcript 仍显示附件名） |
| `goal`          | `goal::*` 工具                  | 模型不再能设置/查询目标                                                     |
| `hooks`         | pipeline `toolCall`             | 工具调用前后钩子（注入式校验）不再运行                                      |
| `memory`        | `mem::*` / 记忆工具             | 模型不再能读写会话记忆                                                      |
| `observability` | pipelines `turnStart` `turnEnd` | 不再写 `<configDir>/runs/<session>.jsonl`                                   |
| `plan`          | `plan::*` 工具                  | 模型不再能维护 TODO 计划                                                    |
| `present`       | `ui::present`（仅 desktop）     | 不再向模型提供画廊工具                                                      |
| `pursuit`       | pipeline `continuation`         | goal/plan 自动续跑停止，回到“有工具调用才继续”                              |
| `scheduler`     | `cmd::scheduler`                | 不再能安排延时唤醒                                                          |
| `subagent`      | `cmd::subagent`                 | 不再能派发隔离子 agent（已在跑的会跑完）                                    |
| `title`         | `session::set_title`            | 模型不再能改会话标题                                                        |

实现要点：

- 依赖异步工作的接缝（`continuation`、`inputEnrich`）在类型上允许返回 Promise，调用方
  `await`；链路本身仍同步。
- 机制需要但内核才知道的能力统一由 `BundledHost` 注入：`wake`（调度唤醒）、
  `nested`（隔离子运行）、`session.setTitle`、`mode`、`present`（画廊表面）。
- 没有画廊表面时，`ui::present` 仍存在（desktop）并明确拒绝，而不是假装用户看过；
  Phase E 只要给 composition 传 `present`，工具行为即可接上，插件不需要改。
- 附件存储（`local/attachments.ts`，按内容寻址 + 索引）属于内核 I/O，与 web 的
  `data/uploads` 对应；`attachment` 插件只负责“模型看到什么”。

### Phase D — 工作流与远端（已完成 2026-10-27）

- **工作流**：`workflow` 模块（`tui/src/plugins/workflow/`）。node kinds 保持单一源（声明与执行同处），
  图校验 / 分层 / `execute-graph` 与 web 的语义对齐；模板、运行、绑定经模块 api
  （`feed.moduleApi('workflow')`）给页面用；`workflow::*` 工具随模块开关出现或消失。
- **远端**：`remote` 模块（`tui/src/plugins/remote/` + `tui/src/remote/hub.ts`）。控制面走
  **HTTP 长轮询**而不是 WS 逆连——这是唯一允许的传输差异，除此之外方法面与 web 一致。
  - hub 与传输解耦（`register` / `listOnline` / `poll` / `reply` / `call` / `disconnect`）。
    `call` 在入队**之前**登记 pending（否则 agent 可能比映射写得更快），支持超时与 abort；
    离线扫描 + 排队 TTL 保证不会无限等待；重注册保留队列与 pending，只释放旧的长轮询。
  - host 路由 `tui/src/host/remote-routes.ts`：`GET /remote/agents`、`POST /remote/agents/register`、
    `GET /remote/agents/poll`、`POST /remote/agents/reply`。两层鉴权：
    `WAW_TUI_REMOTE_HUB_TOKEN`（未设置时只接受 loopback）+ 注册时登记的 per-agent token。
  - Go 侧新增 `--dial-http`（`native/waw-remote-agent/http_transport.go`）：注册 → 长轮询 →
    后台 goroutine 批量 `reply`；daemon 的 `--dial-ws` / `--dial-http` 收敛成同一个
    `controlPlane` 抽象（读一帧 / 写一帧 / 关闭），worker 继承 daemon 选定的传输。
  - 工具 `misc::remote_agent_daemon` 由该模块拥有：desktop 注册（有接入面），CLI 只声明模块
    （没有 HTTP 入站，不提供必然失败的入口）。
- **测试**：`tui/src/remote/hub.test.ts`、`tui/src/host/remote-routes.test.ts`、
  `tui/src/plugins/remote/index.test.ts`；Go 侧 `http_transport_test.go`（含 `-race`）。
- **范围排除（用户 2026-10-27 确认）**：远端对齐到上述机制为止；桌面侧**继续使用现有的
  `remote-agent.plugin.mjs` 插件面**（双运行时：host tools/modules + 浏览器 UI/extras），
  不再为此新增桌面原生 UI 或进一步的逐项对齐。

### Phase E — 桌面 UI 对齐（已完成 2026-10-27）

新事件、面板、多工具卡 / 多 surface、附件、错误/中断/重试/重生成/重命名、分页、
插件与工作流页面。

- **新事件**：`run_started` / `run_timing` / `run_ended` / `interrupted` / `error` /
  `goal_updated` / `plan_updated` / `goal_iteration` 均映射到桌面 store；中断按原因着色。
- **面板**：`/plugins` 类斜杠命令（`open_panel`）落到设置对应分区（插件 / 工作流），
  不再回一句“尚未接到桌面端”。
- **多工具卡 / 多 surface**：同一轮多个 tool_call 各自成卡；browser / diff / console / model
  四个专注模式 surface 与 web 对齐。
- **附件**：`POST /attachments` 内容寻址上传、索引、随轮次发送。
- **错误 / 中断 / 重试 / 重生成**：客户端错误卡 + `POST /cancel` + `POST /resume`
  （`continue`）+ `regenerate`（裁回最后一条用户消息后重跑）。
- **重命名**：项目与会话行内重命名（`rename-project` / `rename-session` reducers +
  `POST /projects` / `POST /sessions/meta`）。
- **分页**：`GET /sessions/history?before=` 向前翻页，滚动到顶续拉。
- **`ui::present`**：composition 在 desktop 模式下收到真实 `present` sink
  （`feed.askPresent`）；`hitl` 事件携带 `kind:'present'` + 画廊请求，答案走 `/respond` 的
  JSON（与 web `PresentPanel` 同一形状）。`path` 卡片按工作区围栏登记
  `<hitlId>/<itemId>` 预览，由 `GET /present/:hitlId/:itemId` 提供，随请求结束删除；
  桌面画廊复用 web 的 iframe sandbox 皮肤（`data-present-id` 点选协议、模型 css/html 消毒）。
- **范围排除（用户 2026-10-27 确认）**：工作流**工具**不再为对齐而复刻；工作流页面 / 模板 /
  运行列表继续可用，但不要求与 web 的 `workflow.*` 工具面逐项一致。

## 影响面

Phase A 触及 `tui/src/core/*`、`tui/src/plugin/*`、`tui/src/agent/{composition,runner,pipelines}.ts`、
`tui/src/feed/*`（事件出口）、`tui/src/app.tsx`（API 构造）。均为 TUI 内部；
不触碰 gateway / agent-service / Prisma / 部署脚本。

## 回滚

- 每条新链都有 identity 终端；删除 stage 即回到旧行为。
- `owns` 缺省时不改变闸门结果（无 owner 即放行）。
- 插件包支持是**新增扫描路径**，`.plugin.mjs` 路径不变。
- 任一步失败可单独 revert 对应 commit（不 squash）。

## 验证

```bash
pnpm --filter @waw/tui test
pnpm --filter @waw/tui typecheck
pnpm --dir desktop/agent-desktop test
pnpm --dir desktop/agent-desktop build   # tsc --noEmit + vite build
pnpm lint
```

新增测试：

- `tui/test/kernel-purity.test.ts`：`composition.ts` / `runner.ts` 不出现功能模块名。
- `tui/src/core/pipeline-names.test.ts`：11 个名字与文档一致。
- `tui/src/agent/pipelines.test.ts`：空链 identity；stage 插入/移除；eventOut 过滤。
- `tui/src/agent/off-matrix.test.ts`：每个可选模块关闭的后果 + 全开与无模块系统一致。
- `tui/src/core/registry.test.ts`：`owns` 索引、`unregister` 规则。
- `tui/src/plugin/api.test.ts`：SDK 原语与诚实降级。
- `tui/src/plugin/module-bridge.test.ts`：`declare` / unload 顺序 / stage 抛错隔离。
- `tui/test/plugin-loader.test.ts`：插件包（`plugin.json`）加载；loader 自带的 `store` / `timers` / prompt 段清理。
- `tui/src/plugin/help.test.ts`：帮助里的管线名与 `PIPELINE_LIST` 同源。

## 不做

- 不改 cc-switch、不恢复局域网端点、不打印 API key。
- 不部署、不重启 gateway。
- 不把 `desktop/vscode` 上游树纳入改造。
