# waw TUI ↔ waw desktop 功能盘点（统计阶段）

> 2026-11-18。目标：按用户要求「把 waw tui 与 waw desktop 的功能同步（除 UI），允许完全重构」，
> 先做**只读统计**，不实施。所有数字来自当前工作树，命令与文件路径可复核。

统计口径：工具数 = 静态注册名去重（`name:` 字面量 + 常量解析，`parallel::*` 单独计数）；
路由数 = `tui/src/host/**` 中的路径字面量去重；行数 = `find … | xargs cat | wc -l`
（文件数/行数如含测试会标注）。未修改任何源码。

## 0. 「waw desktop」先对齐口径：三个可运行内核 + 一份拷贝

| 产品面                   | 入口                                               | 运行时内核                                                  | 代码位置                                                    |
| ------------------------ | -------------------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------- |
| **waw TUI（CLI）**       | `pnpm --filter @waw/tui start` → `tui/src/cli.tsx` | `kernelFeed(config, { mode: 'cli' })`，进程内               | `tui/src/agent` `tui/src/plugins` `tui/src/plugin-hub`      |
| **waw desktop（Tauri）** | `desktop/agent-desktop`（Tauri 壳拉起/接管宿主）   | **同一个内核**，`kernelFeed(config, { mode: 'desktop' })`   | `tui/src/host/http-host.ts` :5191 + `desktop/agent-desktop` |
| **waw in VS Code**       | `desktop/vscode` 的 webAgent 子树                  | `services/agent-service/dist/cli/stdin-server.js`（另一套） | `desktop/vscode/src/vs/platform/webAgent/**` 等 28 文件     |
| **Web dashboard**        | `web/` → gateway → `services/agent-service`        | agent-service（NestJS，WS）                                 | `services/agent-service/src`                                |
| **desktop/backend**      | 无（"尚不可运行"）                                 | agent-service 的拷贝拆分                                    | `desktop/backend/modules/*`                                 |

| 运行时          | 工具面                 | 事件                                             | 会话持久化               | 可运行                         |
| --------------- | ---------------------- | ------------------------------------------------ | ------------------------ | ------------------------------ |
| TUI CLI         | 62（+6 `parallel::*`） | 24 种契约成员（`web-event-parity.test.ts` 跟踪） | JSONL + `meta.sqlite`    | ✅                             |
| Tauri desktop   | 105 内置（+6）经 host  | 同上 + `report_updated` 等 TUI 专有              | 同上                     | ✅                             |
| VS Code 嵌入    | 平台 19 / 子进程 77    | 映射 8 / 24                                      | 每 chat JSONL + worktree | ✅（需先 build agent-service） |
| desktop/backend | 79                     | 24                                               | 声明 PG/Redis，未接线    | ❌                             |
| Web dashboard   | 79                     | 24                                               | PG/Redis                 | ✅                             |

**结论 1**：Tauri desktop 与 TUI CLI **已经共用一份内核**，不存在"两套 agent 实现"。
功能差异来自两处：① `mode` 分叉（CLI 只注册精简工具面）② host 只暴露了部分内核能力。

**结论 2**：真正的"多实现"在另外两侧——VS Code 走 agent-service stdin-server
（平台侧 19 个工具 id、子进程 77 个工具 id，但只映射 8 种事件；远端/调度缺失），
`desktop/backend` 是 agent-service 的 23 模块拷贝（290 文件 / 44.7k 行 / 79 个工具 id /
96 条 HTTP + 2 个 WS，**不可安装运行**，停更于 2026-11-12）。
若"waw desktop"包含 VS Code 宿主，同步对象就不是 TUI vs 桌面壳，
而是"把 VS Code 从 agent-service 迁到 TUI / agent-kernel"。

## 1. 代码规模（非测试源码）

| 区域                                                                            | 文件 | 行数   | 说明                                    |
| ------------------------------------------------------------------------------- | ---- | ------ | --------------------------------------- |
| `tui/src`（全部）                                                               | 454  | 82,464 | 含 UI/渲染                              |
| `tui/src` 内核侧（agent/feed/host/plugins/plugin/plugin-hub/core/local/config） | —    | 51,634 | 非测试；桌面复用这份                    |
| `desktop/agent-desktop/src`                                                     | 371  | 52,568 | 客户端（UI + 非 UI 映射/状态/LLM 目录） |
| `desktop/agent-desktop/src-tauri/src`                                           | 6    | 2,035  | 宿主监管、文件选择、SSH 发现、图形守卫  |
| `desktop/backend/modules`                                                       | 290  | 44,673 | agent-service 拷贝（不可运行）          |
| `desktop/vscode` 自研 webAgent 子树                                             | 28   | 996    | 另加对上游的接入补丁                    |
| `services/agent-service/src`                                                    | 250  | 38,776 | Web 后端参考实现                        |

## 2. 能力矩阵（非 UI）

图例：✅ 可用；△ 部分/有条件；❌ 没有；— 不适用（无该表面）。

| 能力域                                       | TUI CLI                            | desktop（host + 客户端）                    | 判定 / 证据                                                   |
| -------------------------------------------- | ---------------------------------- | ------------------------------------------- | ------------------------------------------------------------- |
| 多轮 run 循环、流式中断、resume、regenerate  | ✅                                 | ✅                                          | 同一内核；`tui/src/agent/runner.ts`、`feed/api-session.ts`    |
| 运行中插队（queue）                          | ✅                                 | ✅                                          | `agent/action-queue.ts`、`POST /queue`                        |
| HITL（ask_human / shell 审批 / 工具审批）    | ✅                                 | ✅                                          | `agent/approval.ts`、`runner.ts:452-544`                      |
| 上下文压缩（软阈值 + 90% 硬上限 + 后台摘要） | ✅                                 | ✅                                          | `context.ts`、`context-summary.ts`、`runner-support.ts`       |
| 会话级模型 / reasoning                       | △ 单会话，进程级                   | △ 客户端维护                                | 见 §6.3（host 只有进程级指针）                                |
| 并行子会话（`/parallel`）                    | △ 工具在，无入口                   | ✅                                          | `feed/parallel/*`、`host/parallel-routes.ts`                  |
| 后台任务（`cmd::task`）                      | ❌                                 | ✅                                          | `plugins/tasks/index.ts` 在 CLI 不安装                        |
| shell / fs 核心                              | △ `shell::exec` + 读写两个文件工具 | ✅ shell 管理 + 7 个 fs + patch             | 见 §3                                                         |
| 网络（`web::search/fetch`）                  | ❌                                 | ✅                                          | 仅桌面注册                                                    |
| 插件 / MCP 运行时                            | ✅ 搜索+加载+调用                  | ✅ 全量 + 管理工具                          | CLI 无 `plugin::*`                                            |
| 技能书                                       | ✅ 读                              | ✅ 读 + 编辑 + 市场                         | `skill::read` vs `/skills/builtin*`、`/plugin-market/*`       |
| Plan / Goal / Pursuit                        | ✅                                 | ✅                                          | 同一 bundled 插件                                             |
| Memory（本地知识图谱）                       | ✅                                 | ✅                                          | `plugins/memory/tools.ts`，JSONL                              |
| Spec-kit                                     | ✅ 17 工具                         | ✅ + 管理页                                 | `plugins/spec`                                                |
| Workflow 图引擎                              | ✅ 14 工具（进程内）               | ✅ + 运行页；**图编辑缺**                   | `plugins/workflow`；桌面 Canvas 未移植                        |
| Subagent                                     | ✅                                 | ✅                                          | `plugins/subagent`                                            |
| 定时任务                                     | △ 内存态                           | ✅ 持久化                                   | `plugins/scheduler/index.ts:84-106`                           |
| 远端 agent 控制面                            | ❌                                 | ✅                                          | 桌面注册 `misc::remote_agent_daemon`；host `/remote/agents/*` |
| 远端工作区（SSH 执行）                       | ❌                                 | ✅                                          | `agent/remote/*`；host `/ssh/*`                               |
| 工程树 / 网盘                                | ❌                                 | ✅ host 与工具均已接线                      | 已修：`bdy::*` 经 `BdyNetdiskPort` 走同一 bdy-core 子进程     |
| 沙箱（e2b / envd）                           | ❌                                 | △ `sandbox::envd` 可用，`sandbox::e2b` 空壳 | `tools/desktop/sandbox-bdy.ts`                                |
| 浏览器自动化（browser_use）                  | ❌                                 | ✅                                          | 依赖本机 browser-use CLI                                      |
| 代码智能（codemap / syntax）                 | ❌                                 | △ map 可用，syntax 只接 tree-sitter         | `tools/desktop/code.ts`                                       |
| 工作区切换 / 读图                            | ❌                                 | ✅ 切换与 OCR 读图均可用                    | `tools/desktop/workspace.ts`、`agent/ocr/`                    |
| 跨会话上下文检索                             | ❌                                 | ✅                                          | `session::search_context`                                     |
| 附件（内容寻址存储）                         | △ 存储与注入在，无上传入口         | ✅                                          | `local/attachments.ts`、`POST /attachments`                   |
| OCR                                          | ❌                                 | ✅ 读图 OCR 已移植                          | `agent/ocr/`（无 Hub 绑定/SQLite 对话库）                     |
| Git 信息                                     | ❌                                 | ✅                                          | `agent/git-info.ts`（分支/远端/脏文件数）                     |
| LLM 目录 / Key 管理                          | ✅ `config.json` + `/config`       | ✅ 客户端 hub + `/state`                    | 两套存储与编辑路径                                            |
| 输出风格 / 主题                              | ✅                                 | ✅ / 桌面设置                               | 同一 prompt 装配                                              |
| Present / Report / Suggest 表面              | ❌                                 | ✅                                          | `ui::present/report/suggest`                                  |
| 内建 Skill 编辑、工具指导编辑                | ❌                                 | ✅                                          | host 路由，loopback only                                      |

要点：**用户可见能力里没有"CLI 有而桌面没有"的项**；差异全部是"桌面多出来"或"两套实现"。
内核级接口有几个只能 CLI 进程内拿到（`providerModels`、`panelSettings`、`addPlugin(draft)` 等），
见 §6.2，属于 host 暴露面缺口，不是用户功能缺口。

## 3. 工具面：CLI 是桌面的严格子集

- 桌面内置工具名清单（权威）：`tui/src/agent/tools/desktop-tool-names.ts` → **105** 个；
  另有 feed 级 `parallel::*` 6 个 → **111**。
- CLI 模式实际注册：9 个核心（`shell::exec` `fs::read_file` `fs::write_file` `misc::echo`
  `misc::ask_human` `tool::search` `tool::load` `plugin::help` `skill::read`）+ 各 bundled
  插件自带工具（plan 7 / goal 3 / spec 17 / workflow 14 / memory 9 / subagent 1 /
  scheduler 1 / title 1）→ **62** 个。
- **差集：桌面独有 43 个，CLI 独有 0 个**（`tui/src/agent/composition.ts:738-764` 的 if/else）。

桌面独有的 43 个，按域分组：

| 域          | 工具                                                                                                                                      |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 文件/补丁   | `fs::stat_path` `fs::list_dir` `fs::mkdir` `fs::remove` `fs::move` `cmd::apply_patch`                                                     |
| 网络        | `web::fetch` `web::search`                                                                                                                |
| 工作区      | `workspace::switch` `workspace::read_image`                                                                                               |
| 代码智能    | `code::map` `code::syntax`                                                                                                                |
| Shell 管理  | `shell::register` `shell::list` `shell::disable` `shell::enable` `shell::set_proxy`                                                       |
| 插件管理    | `plugin::list` `plugin::search` `plugin::install` `plugin::uninstall` `plugin::reload` `plugin::configure` `plugin::import` `slash::scan` |
| 沙箱/浏览器 | `sandbox::e2b` `sandbox::envd` `browser_use`                                                                                              |
| 工程树/网盘 | `bdy::ls` `bdy::search` `bdy::mkdir` `bdy::rm` `bdy::cp` `bdy::mv`                                                                        |
| 会话/后台   | `session::search_context` `cmd::task`                                                                                                     |
| 杂项        | `misc::calc` `misc::now` `misc::remote_agent_daemon` `llm::list_models`                                                                   |
| UI 表面     | `ui::present` `ui::report` `ui::suggest`                                                                                                  |

其中 `cmd::task` 在 CLI **故意**不安装（`tui/src/plugins/tasks/index.ts:18-20`：
一次调用一个进程，没有会话可唤醒）；`ui::*` 在 CLI 没有渲染面；其余是 mode 分叉的直接结果。

## 4. Host 暴露面

- `tui/src/host/*` 共注册 **96** 条路由（含 SSE `/events`、静态附件、`/shutdown`）。
- `desktop/agent-desktop/src/agent/tui-host-api/**` 共 **95** 个导出函数（10 个 transport + 9 个域文件），
  覆盖约 70 条路径；`/state`、`/ssh/*`、`/events`、`/remote/workspaces/*` 由 transport/其它模块直接调用。
- 主要域：run/session 生命周期、LLM 配置与探活、会话/项目/工作区/SSH、
  plugins/tools/guidance/skills、parallel 子会话、tasks、scheduler、spec、reports、
  plan、workflow、remote agents、bdy tree/netdisk、app state、attachments、present。
- 桌面**未使用**的 host 面：`/remote/agents/*`（Go agent 注册/长轮询，由远端 worker 自己用）、
  `/attachments` 的删除、部分 `/tree/netdisk/*`（看图/绑定以外的接口）；
  这些属于"host 为其它调用方保留"，不算同步缺口。

附带发现（不计入同步范围，建议另开修）：`GET /ssh/settings` 会明文返回已存 SSH passphrase；
`/plugin-market/*` 注释称 loopback-only，但路由本身没有 loopback 检查
（`tui/src/host/skill-routes.ts:7-26`）；`/run`、`/llm`、`/permissions` 等也不在 loopback 白名单内，
目前只靠默认 `127.0.0.1` 绑定兜底。

内核能力**未**经 HTTP 暴露（CLI 可用、桌面不可用）：
`feed.providerModels()`（活动供应商模型列表）、`feed.panelSettings()`（实时 shell/leading/theme/阈值）、
`feed.setSessionConfig()`、`feed.addPlugin(draft)`（任意 MCP/进程内 server 声明）、
`feed.parallelAll()`、`feed.askPresent()` 发起面、goal 读取（只有 SSE 快照）、
workflow 图编辑/删除、spec 写操作、task 创建、provider 目录编辑（CLI `/config` 面板）。

## 5. 重复实现与漂移（同一逻辑写了两遍）

| 逻辑               | TUI                                                                  | desktop                                                         | 差异（diff 行数）                                                                      |
| ------------------ | -------------------------------------------------------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| markdown 归一化    | `tui/src/lib/normalize-markdown.ts`                                  | `desktop/agent-desktop/src/lib/normalize-markdown.ts`           | +1 −40（桌面少一截）                                                                   |
| 工具输出消毒       | `tui/src/lib/tool-output-sanitize.ts`                                | `desktop/agent-desktop/src/lib/tool-output-sanitize.ts`         | 字节相同                                                                               |
| 补丁解析           | `tui/src/agent/patch-diff.ts`                                        | `desktop/agent-desktop/src/lib/diff-parse.ts`                   | +213 −38                                                                               |
| 文件改动台账       | `tui/src/agent/file-edit-ledger.ts`                                  | `desktop/agent-desktop/src/lib/file-edits.ts`                   | +78 −102                                                                               |
| 计划树             | `tui/src/plugins/plan/snapshot.ts`                                   | `desktop/agent-desktop/src/lib/plan-tree.ts`                    | +112 −87                                                                               |
| 工作流阶段         | `tui/src/plugins/workflow/progress.ts`                               | `desktop/agent-desktop/src/lib/workflow-stages.ts`              | +67 −76                                                                                |
| 任务提示           | `tui/src/agent/task-notice.ts`                                       | `desktop/agent-desktop/src/lib/task-notice.ts`                  | +86 −63                                                                                |
| 项目类型           | `tui/src/local/project-kind.ts`                                      | `desktop/agent-desktop/src/lib/project-kind.ts`                 | +18 −11                                                                                |
| 时间/调度/任务格式 | `tui/src/lib/format.ts`                                              | `.../run-clock-format.ts` `schedule-format.ts` `task-format.ts` | +19/−47、+67/−37、+87/−39                                                              |
| 模型目录/排序      | `tui/src/config/provider-choices.ts`、`model-choices.ts`             | `.../llm/presets.ts`、`model-order.ts`                          | +188 −471、+15 −75                                                                     |
| LLM 解析           | `tui/src/agent/llm.ts`                                               | `.../llm/store.ts`                                              | +687 −115（职责不同）                                                                  |
| llm-compat 方言    | `packages/llm-compat/src/{presets,context-db,reasoning,defaults}.ts` | `.../llm/{presets,context-db,reasoning,defaults}.ts`            | **本地 fork**；文件头注明"必须保持同步"（agent-desktop 不在根 workspace，无法 import） |

还有一组**不在 TUI 侧**的重复：桌面客户端与 `web/` 前端各写了一份同类纯逻辑——
`normalize-markdown`、`tool-output-sanitize`、`subagent-result`、`schedule-format`、
`tool-args-format` / `tool-result-view`（web 为 `lib/tool-run.ts`）、`present-sandbox`、
`use-stick-to-bottom`、`run-clock-format`。这些是"两个 React 客户端"的重复，若做 C/D
应一并下沉，否则只对齐 TUI 仍会留下第二份漂移源。

另外 `tui/src` 与 `desktop/backend/modules` 有 32 个同名模块、2 个字节相同的文件
（`syntax-check-languages.ts` / `syntax-check-parse.ts`），但大多已漂移：
`agent-runner.ts` +746/−660、`tool-executor.ts` +107/−375、`system-prompt` +119/−265、
`session-plan.service.ts` +449/−162、`session-goal.service.ts` +266/−148、
`normalize-assistant-markdown.ts` +54/−479。`desktop/backend` 与 `services/agent-service`
仅 31 个文件字节相同——它是一份**会持续漂移的快照**。

## 6. 两侧真实缺口

### 6.1 TUI / CLI 缺（桌面有）

- 43 个内置工具（上表），其中 `web::fetch` / `web::search` / `fs::*` 扩展 / `cmd::apply_patch`
  是日常能力缺口；插件管理、沙箱、bdy、代码智能是整族缺口。
- 后台任务（`cmd::task` + `TaskRegistry`）——CLI 单进程模型决定，属于合理差异。
- 并行子会话：工具与内核在，但没有 CLI 入口（host 的 `/parallel*` 只在桌面用）。
- 远端控制面与远端工作区：`remote` 模块在 CLI 只声明，不注册 `misc::remote_agent_daemon`；
  远端工作区绑定/路由只在 host 侧。
- 工程树 / 网盘（bdy-core）、附件上传入口、内建 Skill 编辑、工具指导编辑、
  app state（`meta.sqlite`）——全部依赖 host 路由，CLI 无 HTTP 面。
- OCR：`workspace::read_image` 已接真 OCR（`tui/src/agent/ocr/`：OpenAI-compatible vision，
  固定 `enable_thinking:false`，配置读 `OCR_API_KEY` / `OCR_BASE_URL` / `OCR_MODEL`）；未配 key 时
  工具明确报出变量名。与 web 的差异只在于不读 LLM Hub、不落 SQLite 对话审计。
- Git 信息：`tui/src/agent/git-info.ts` 已补齐（分支 / origin / 未提交文件数），以 5s 缓存同步取用并注入系统提示；与 web 的 `git-info.service.ts` 同源，但不需要 Nest 的 workspace service。
- 工作流运行隔离：agent-service 有 per-run worker + cgroup；TUI 为进程内执行
  （`tui/src/plugins/workflow/runs.ts:2`，`index.ts:14` 明确"不做进程隔离/cgroup"）。

### 6.2 desktop 缺（CLI 有 / 内核有）

- 活动供应商的模型列表读取（`feed.providerModels()`）与实时面板设置读取（`feed.panelSettings()`）。
- 任意 server 草案声明（`feed.addPlugin(draft)`）——桌面只能开关已声明的 server。
- CLI 的 `/config` 供应商目录编辑流程（桌面有 Models 面板，但走 `/state`，不是同一路径）。
- **工作流图编辑**：桌面只有模板/运行/取消，图编辑标注"Canvas 尚未移植"
  （`desktop/agent-desktop/src/components/settings/WorkflowsPanel.tsx:138-142`）。
- **并行任务 + 附件**：Composer 直接拒绝"并行任务暂不支持附件"
  （`desktop/agent-desktop/src/main/Composer.tsx:168`）。
- **浏览器侧插件的 tools/modules/MCP 能力**：桌面插件 UI 半部只允许 ui/extras，
  `addServer` 等明确拒绝（`src/plugin/backend/boot.ts:87-103`）。
- 终端专属能力（主题探测、鼠标、PTY、`/clear` 视口）不属于功能缺口。

### 6.3 架构性错位：会话级 LLM 意图在客户端

宿主只有一个进程级模型指针与 reasoning 计数（`feed` 的进程级配置），因此桌面**不得不在客户端**
维护：每会话模型绑定（`src/llm/session-models.ts`）、每会话 reasoning
（`src/llm/session-reasoning.ts`）、以及每次 run 自带 `baseUrl/apiKey/wireFormat`
（`TuiRunTarget`，因为 `/llm` 是进程级、可能被另一窗口覆盖）。CLI 则天然只有一个会话。
这是"同步"里最值得重构的一条：**把会话级 LLM 绑定下沉到内核/host**，
桌面与 CLI 共享同一语义，客户端不再各存一份。

### 6.4 桌面独有工具里的空壳（同步前必须先定性）

| 工具                          | 现状                                                                                                  | 证据                                                   |
| ----------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `sandbox::e2b`                | 声明了，执行恒返回 unsupported（即使有 `E2B_API_KEY`）                                                | `tui/src/agent/tools/desktop/sandbox-bdy.ts:243-251`   |
| ~~`bdy::*`（6 个）~~          | **已修**：经 `BdyNetdiskPort` 调用 bdy-core，三种降级（未接线 / 未构建 / 未登录）分开报               | `tools/desktop/bdy.ts`、`host/bdy/bdy-netdisk-port.ts` |
| ~~`workspace::read_image`~~   | **已修**：接入 vision OCR（`agent/ocr/`），无 key 时指明 OCR_API_KEY；远端适配器仍为降级              | `agent/ocr/*`、`tools/desktop/workspace.ts`            |
| `code::syntax`                | 只接了进程内 tree-sitter/Lua；LSP/编译器回退未接                                                      | `tools/desktop/code.ts:145-168`                        |
| `cmd::subagent` 后台模式      | 不自动唤醒父会话，只能轮询 status/wait                                                                | `tui/src/plugins/subagent/tool.ts:227-257`             |
| ~~`session::search_context`~~ | **已修**：归档集合由宿主 meta 缓存经端口注入；默认过滤、`includeArchived` 生效、命中带真实 `archived` | `tools/desktop/session.ts`、`desktop-ports/types.ts`   |

另有两条非工具差异：`gemini_native` 只有类型没有 wire 适配器（`packages/llm-compat/src/wire/index.ts:10-16`）；
CLI 的 `toolBlacklist` 配置**不生效**——只有 desktop 把黑名单传给 executor（`composition.ts:450-455`）。

### 6.5 两侧都缺（agent-service / desktop-backend 有）

| 能力                                                                        | agent-service 证据                                   | TUI 现状                       | 是否建议同步                                    |
| --------------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------ | ----------------------------------------------- |
| 视觉 OCR 管线（客户端、附件 enrichment、b64 缓存、OCR 会话）                | `modules/ocr/src/*`                                  | 只有空壳 `read_image`          | **建议**：桌面日常能力                          |
| 服务端 LLM Hub（Provider/Model CRUD、preset、health/remote 探活、OCR 绑定） | `modules/llm-hub/src/*`                              | 文件配置 + `/llm/probe-models` | 部分：本地单机不需要 Prisma 仓储，探活/绑定可要 |
| PG/Redis 三级会话记忆、Prisma session store                                 | `modules/session/src/prisma-*`                       | JSONL + meta.sqlite            | 不建议（允许的存储差异）                        |
| 多租户 / JWT / WS 鉴权                                                      | `jwt-auth.guard.ts`、`ws-auth.ts`                    | loopback 控制面                | 不建议（单机产品）                              |
| workflow per-run worker + systemd/cgroup 隔离                               | `workflow/src/worker/*`                              | 进程内、运行仅内存             | 可选；取决于是否要防跑飞                        |
| 远端 agent 入站 WS + enrollment token + SSH 目标库                          | `remote-agent.gateway.ts`、`remote-targets.store.ts` | HTTP 长轮询 + SSH 工作区       | 传输差异已获准，token/目标库可补                |
| 真实 E2B 连接器 + 历史库                                                    | `tool/src/e2b-sandbox.connector.ts`                  | 空壳                           | 可选（依赖外部服务）                            |
| Git 信息（分支/脏状态）                                                     | `git-info.service.ts`                                | **已补** `agent/git-info.ts`   | 完成                                            |
| `ui::layout_spec` 工具                                                      | `tool/src/layout-spec.tool.ts`                       | 无                             | 视 UI 需要                                      |
| npm registry 插件搜索/安装                                                  | `plugin/src/hub/npm-*.ts`                            | 只有 GitHub/ClawHub skill book | 可选                                            |
| present 审计/来源记录                                                       | `tool/src/present-*.ts`                              | 无审计存储                     | 可选                                            |

按既有计划（`docs/plans/tui-plugin-parity.md`），存储引擎、单进程 vs 微服务、
无多租户属于"允许的差异"；上表已逐项标注是否建议同步。

## 7. 同步方案（待确认）

按"先行为、后结构"排序。工作量是单人估算，含测试与验证。

### 方案 A：CLI 与桌面工具面一致（1 周）

1. `composition.ts` 的 `else` 分支改为"注册桌面全量包 + 能力降级"：CLI 下不注册
   `ui::present/report/suggest`、`cmd::task`、`misc::remote_agent_daemon`，其余全注册。
2. CLI 也启用按需广告（`ToolDisclosure`）与 `ON_DEMAND_RULE`，否则一次多付 ~70 KB schema。
3. 把 `toolBlacklist` 真正传给 CLI executor（当前只有 desktop 传，见 §6.4）。
4. 端口注入：`DesktopToolPorts` 里与宿主无关的（rootFor、shellPolicy、tasks=null）在 CLI 适配；
   与宿主强绑定的（report/suggest/present/disables）不注入。
5. 验收：off-matrix 增加 CLI 工具面断言；PTY 冒烟；`/tools` 清单从 62 提到 100
   （105 减去 5 个宿主表面：`ui::present/report/suggest`、`cmd::task`、`misc::remote_agent_daemon`）。

### 方案 B：补齐"有工具但没实现"的能力（2–3 周）

按 §6.4 / §6.5 的优先级：

| 项               | 内容                                                                                                                                              | 估算   |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| ~~bdy 工具接线~~ | **已完成**：`bdy::*` 走 host 已有的 `bdy-core` JSON-RPC 服务（`scope: host`，不参与 workspace 路由）                                              | 完成   |
| ~~OCR~~          | **已完成**：`agent/ocr/` 移植 vision OCR 客户端与 `OCR_*` 配置，`read_image` 已接；附件仍按 image_url 直送（单机不需要 Hub 绑定与 SQLite 对话库） | 完成   |
| ~~Git 信息~~     | **已完成**：`agent/git-info.ts`（分支/远端/未提交改动数，缓存后注入系统提示）                                                                     | 完成   |
| E2B              | 移植 connector + 历史库；无 key 时保持诚实的 unsupported                                                                                          | 3–5 天 |
| 远端             | 补 enrollment token 与目标库；传输仍走 HTTP 长轮询                                                                                                | 3 天   |
| host 缺口路由    | `providerModels`、`panelSettings`、`addPlugin(draft)`、`parallelAll`、goal 读、task 创建、workflow 图 CRUD、spec 写                               | 1 周   |

### 方案 C：抽出 `packages/agent-kernel`（2–3 周）

- 现状：desktop 并不 import `tui/src`（它只经 HTTP 消费宿主），所以这一步不是为桌面解耦，
  而是为 **VS Code 复用**与 **TUI 应用/库分层**。
- 把与 Ink 无关的 `agent/core/feed/host/plugins/plugin/plugin-hub/local/config`
  移入 `packages/agent-kernel`（可再拆 `agent-host`），TUI 只留
  `stream/ui-state/input/panes/shell/app`。
- 桌面客户端中与内核重复的纯逻辑（§5 表：markdown、tool-output、diff、plan-tree、
  workflow-stages、task-notice、llm-compat fork）下沉为 `packages/agent-wire`（或并入
  `shared-types` / `llm-compat`），删除两份实现。
- 注意：`desktop/agent-desktop` 不在根 workspace，消费共享包要靠 Vite/tsconfig alias
  （现在 alias `@waw/shared-types`）或 `file:` 依赖；`llm-compat` fork 是这套机制的代价。

### 方案 D：彻底单内核（在 C 之上 + 3–5 周）

- `desktop/vscode` 改为 spawn `agent-kernel` 的 stdio 宿主，废掉 agent-service 的
  `cli/stdin-server.js` 这条线；事件映射从 8 种补到内核全集。
- `desktop/backend` 二选一：删除（推荐，若 web 继续用 services/agent-service），
  或重写为 agent-kernel 的 Nest 适配层（工作量大、收益低）。
- 收益："一套能力、四个壳"；风险：vscode 上游树回归面、web 后端契约。

**建议**：先 A（行为立刻可见）→ B（把空壳补实）→ 再决定 C/D。
若目标只是"TUI 与桌面功能一致"，A+B 即可达成，C 是工程整理，D 是产品线收敛。

## 8. 验证门槛（沿用仓库纪律）

- `pnpm --filter @waw/tui test`（含 off-matrix / PTY）；
- `pnpm --dir desktop/agent-desktop test` + `build`；
- `pnpm lint`（含 `check-boundaries.mjs`，基线必须为空）；
- 前端/交互改动在 8787 或桌面真实环境验证；
- 不部署、不重启用户进程。
