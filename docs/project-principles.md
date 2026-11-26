# 项目定制规范：WebUI AI Agent 工作区

> 本文件依据《通用项目原则规范》（Q1–Q89 + M1–M3）固化本项目所有技术决策。
> 每项决策记录：决策内容 + 来源（Q 编号 / 用户设定 / Q73 调研）+ 理由（必须询问项与调研项必填）。
> 冲突时以 M1 完整优先级链为准：**安全 > 生产可用性门槛（生态稳定 Q73 > 可调试与日志 Q72 > 构建轻量 Q71）> 性能 = 体验 > 开发便利**。

- **生成日期**：2026-08-10
- **项目主题（Q1）**：WebUI AI Agent 工作区——多用户/团队在浏览器中创建、配置、运行 agent，实时查看 agent 推理与输出，管理会话、工具与记忆。
- **核心受众（Q2）**：多用户/团队平台（偏离 Q2 默认"自己先玩爽"，由用户设定；数据模型预留 user_id，多用户数据隔离）。
- **架构首要原则（Q3）**：性能首要，体验兜底。性能红线引用《规范》附录 A：LCP < 1.0s、API P95 < 100ms、P99 < 500ms、错误率 < 0.1%。

---

## 一、技术决策清单

| 层                           | 决策                                                                                                                                                                                                                                                            | 来源                                 | 理由                                                                                                                                                                                                                                                                                                                   |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 后端架构                     | 微服务                                                                                                                                                                                                                                                          | 用户设定（偏离推荐默认"模块化单体"） | 用户明确选择；运维成本高（服务发现/网关/配置中心/分布式追踪）由 infra 编排兜底                                                                                                                                                                                                                                         |
| 后端语言/框架                | Node.js + NestJS + TypeScript                                                                                                                                                                                                                                   | Q73 调研 + 用户选择                  | 全栈类型安全；NestJS v11 生态稳定（context7 High rep）                                                                                                                                                                                                                                                                 |
| 仓库组织                     | Monorepo（pnpm workspace）                                                                                                                                                                                                                                      | 偏离 Q8 默认 Polyrepo                | 满足 Q8 切换条件：前后端+多服务共享大量 TS 类型、频繁原子提交；pnpm workspace 轻量（Q71），不引入 turbo/nx                                                                                                                                                                                                             |
| agent 运行时                 | 自研可中断 async generator（当前）；LangGraph.js 保留为升级路径                                                                                                                                                                                                 | Q73 调研 → 实施期偏离（Q71/Q72）     | Q73 调研首选 LangGraph.js（durable execution + HITL + 流式）。实施期评估：当前仅需单步流式 + 中断，LangGraph 的 checkpoint/durable 机制偏重，先自研 ~40 行可中断 runner（4 测试覆盖）保持构建轻量（Q71）与可调试（Q72）。待需多步编排/HITL/断点续跑时再引入 LangGraph.js，shared-types 已预留 `human_in_the_loop` 事件 |
| 实时通信                     | WebSocket                                                                                                                                                                                                                                                       | 用户设定                             | agent 输出流式 + 双向控制（中断/工具确认）；NestJS 内置 WebSocket gateway                                                                                                                                                                                                                                              |
| 前端框架                     | React + Vite（CSR）                                                                                                                                                                                                                                             | Q73 调研 + Q7 适用场景               | React v19 生态最大（context7 High rep，6052 snippets）；dashboard 登录后使用、无 SEO → 落在 Q7 明确的 CSR 适用场景                                                                                                                                                                                                     |
| 前端状态                     | Zustand（UI）+ React Query（server）                                                                                                                                                                                                                            | 固定默认方向                         | 轻量；server state 与 UI state 分离                                                                                                                                                                                                                                                                                    |
| ORM/迁移                     | Prisma                                                                                                                                                                                                                                                          | Q17 大框架成熟                       | 类型安全；Node 生态首选                                                                                                                                                                                                                                                                                                |
| 配置中心 + 服务发现          | Nacos                                                                                                                                                                                                                                                           | 用户设定 + Q73 调研                  | context7 High rep；Node SDK 可用；官方定位含 AI agent 管理；一套搞定配置+服务发现                                                                                                                                                                                                                                      |
| 认证                         | OAuth2（第三方登录）+ 本地账号兜底                                                                                                                                                                                                                              | 用户设定                             | OAuth2 为主；本地账号满足不支持 OAuth 的用户/管理员                                                                                                                                                                                                                                                                    |
| 密码策略                     | 标准 8 位 + 基础复杂度                                                                                                                                                                                                                                          | 用户设定                             | 安全与体验平衡                                                                                                                                                                                                                                                                                                         |
| 文件存储                     | MinIO（S3 兼容，自建）                                                                                                                                                                                                                                          | 用户设定                             | 与 Docker 部署一致，自托管友好                                                                                                                                                                                                                                                                                         |
| Feature Flags                | Unleash（self-hosted）                                                                                                                                                                                                                                          | 用户设定 + Q73 调研                  | context7 High rep；React/Node/JS SDK 齐全；多用户平台灰度可控                                                                                                                                                                                                                                                          |
| 日志（Q72 门槛）             | pino（结构化）+ request id 贯穿                                                                                                                                                                                                                                 | 固定默认                             | 骨架即就位；禁止业务代码裸 console                                                                                                                                                                                                                                                                                     |
| 构建（Q71 门槛）             | Vite（前端）+ tsc/swc（后端）+ pnpm                                                                                                                                                                                                                             | 固定默认                             | 最少依赖起步                                                                                                                                                                                                                                                                                                           |
| 部署                         | Docker 容器化                                                                                                                                                                                                                                                   | 用户设定                             | 一致环境                                                                                                                                                                                                                                                                                                               |
| 开发环境                     | docker-compose 一键启动                                                                                                                                                                                                                                         | 用户设定                             | 前后端+依赖一条命令起来                                                                                                                                                                                                                                                                                                |
| 数据库/缓存                  | PostgreSQL / Redis                                                                                                                                                                                                                                              | 固定默认                             | —                                                                                                                                                                                                                                                                                                                      |
| 代码风格                     | ESLint flat + Prettier，严格（no-any/no-console/prefer-const）                                                                                                                                                                                                  | Q10/Q11/Q12                          | —                                                                                                                                                                                                                                                                                                                      |
| Git 提交                     | Conventional Commits + commitlint                                                                                                                                                                                                                               | Q13                                  | —                                                                                                                                                                                                                                                                                                                      |
| Git 分支                     | Git Flow（main/develop/feature/release/hotfix）                                                                                                                                                                                                                 | Q14                                  | —                                                                                                                                                                                                                                                                                                                      |
| 测试                         | Vitest，测试文件平行源码放置                                                                                                                                                                                                                                    | Q15                                  | —                                                                                                                                                                                                                                                                                                                      |
| Plan 模式（产品）            | 工作区 `.waw/plans` + 会话索引；串行 currentTodo；与 `/goal` 并存时 **Goal 优先续跑**                                                                                                                                                                           | 用户设定 + Q74                       | 见 `docs/plans/plan-mode.md`；Goal：会话绑定、澄清后同意、回合结束后审查/继续轮询、输入框下状态条、`/goal resume` 拉起续跑；TODO 权威不在模型上下文；模型写操作须 HITL（30s 默认同意）；用户 slash/UI 免 HITL；仅 `status===active` 时发送前确认 TODO                                                                  |
| 回合结束语义（2026-11 反转） | 只由 provider 自己的流终止符决定：Anthropic `stop_reason`/`message_stop`、OpenAI chat `finish_reason`/`[DONE]`、Responses `status`/`response.incomplete`；截断、断流（`eof`）、`pause_turn` 才续跑（连续上限 3）。**不再要求模型输出任何自报标记**              | 用户设定（撤销 2026-09-03 自报契约） | 自报标记依赖模型服从、污染正文且与 SDK 语义冲突；原生信号才能区分「模型主动结束」与「没写完」                                                                                                                                                                                                                          |
| SSH 远程 Agent               | 本机 TS Hub+Runner；远端 Go `waw-remote-agent` 工具面；会话绑定目标                                                                                                                                                                                             | 用户设定 + Q74                       | 类 VS Code Remote；完整 Models Hub 仍本机；API Key 不落远端；见 `docs/plans/2026-08-15-ssh-go-remote-agent.md`                                                                                                                                                                                                         |
| 多工作区 Project             | `WawWorkspaceProject` + Session.workspaceId；primaryRoot + extraRoots；侧栏分组对话；`switch_workspace` HITL 按 path 查/建工作区并迁移会话（工作区名由模型填写，缺省取路径名；命中既有工作区复用），workspaceId 可回迁；列表时 bootstrap 默认工作区挂靠孤儿会话 | 用户设定（Codex Desktop A+B） + Q74  | 执行围栏按 writableRoots；AGENTS/Plan 仅 primary；`WAW_MULTI_WORKSPACE=0` 回退全局根；规格见 `docs/superpowers/specs/2026-08-15-multi-workspace-projects-design.md`                                                                                                                                                    |
| 向用户展示                   | 内置 `ui::present`：聊天主栏隔离 iframe 画廊（默认九宫格，非弹窗）；模型可注入 css/html 改皮肤；选择 postMessage 回喂；缓存归属 + hold 30min / grace 60s，审计走日志                                                                                            | 用户设定                             | 截图/图示/文件在主页面展示并等人选择；iframe 与主 UI 隔离；审计要能回答来源、展示面、预览与清缓存                                                                                                                                                                                                                      |

---

## 二、Q73 调研记录

**调研手段**：本环境 WebSearch / WebFetch(GitHub) / Google AI 被网络策略拦截，改用 context7 库索引（Source Reputation + Code Snippets 数 + 已发布版本号）作生态活跃度代理证据。版本号来自 context7 索引（非训练记忆）；"最近提交/维护活跃度"的实时性证据无法获取，需在有网络环境复核。

### 选定项证据

| 候选                          | context7 证据                                                                                                     | 结论                            |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| LangGraph（JS/Python）        | High rep；已发 1.0.x 稳定版；5019 snippets（Python ref）；durable execution + HITL + 流式                         | ✅ 选 JS 版（后端全 TS）        |
| NestJS                        | High rep；v11.1.x；3637 snippets                                                                                  | ✅ 后端框架                     |
| FastAPI（备选）               | High rep；2349 snippets                                                                                           | 用户选 Node 路线，未采用        |
| React                         | High rep；v19；6052 snippets                                                                                      | ✅ 前端                         |
| Nacos                         | High rep；Node/Go/Python SDK；2258 snippets；官方描述含 AI agent 管理                                             | ✅ 配置+服务发现                |
| Unleash                       | High rep；React/Node/JS SDK；9551 snippets                                                                        | ✅ Feature Flags                |
| MCP（Model Context Protocol） | High rep；6434 snippets；Anthropic 开放标准；官方 TS SDK；Tool/CallToolResult 接口                                | ✅ 工具定义/执行标准（harness） |
| OpenAI tool_use               | 事实标准；所有 OpenAI 兼容 API 支持；messages+tools / delta.tool_calls；inputSchema 与 MCP 同为 JSON Schema，兼容 | ✅ LLM 工具调用协议             |

### 淘汰项

| 候选                   | 淘汰理由                                                                |
| ---------------------- | ----------------------------------------------------------------------- |
| SolidJS                | 性能最强但生态/组件库小于 React，按 M1"生态稳定"门槛落选                |
| AutoGen                | High rep 但偏多 agent 研究；生产工作台选 LangGraph 的 durable execution |
| Consul / etcd / Apollo | 偏通用 KV 或 Java 生态；Nacos 一套搞定配置+服务发现且契合 AI agent      |
| 模块化单体（架构）     | 用户明确选微服务，遵从（M2 覆盖规则）                                   |

---

## 三、偏离默认项汇总

| 偏离项                       | 默认值         | 采用值                              | 偏离依据                                                                                                                                                                                                                                                                  |
| ---------------------------- | -------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q6 后端架构                  | 模块化单体     | 微服务                              | 用户明确指定（M2 覆盖）                                                                                                                                                                                                                                                   |
| Q7 前端渲染                  | SSR（Next.js） | CSR（Vite+React）                   | 落在 Q7 明确的 CSR 适用场景（登录后 dashboard，无 SEO）                                                                                                                                                                                                                   |
| Q8 仓库组织                  | Polyrepo       | Monorepo                            | 满足 Q8 切换条件（共享类型 / 原子提交 / 多服务）                                                                                                                                                                                                                          |
| 必问 #7 配置管理             | .env           | 配置中心（Nacos）                   | 用户明确指定（M2 覆盖）                                                                                                                                                                                                                                                   |
| 工具/harness 标准（M3 泛化） | 规范未覆盖     | MCP 工具标准 + OpenAI tool_use 协议 | Q73 调研：MCP（Anthropic 开放标准，High rep / 6434 snippets / 官方 TS SDK）作工具定义/执行；OpenAI tool_use（事实标准，所有兼容 API 支持）作 LLM 调用协议；inputSchema 同为 JSON Schema 兼容。P2 引入 `@modelcontextprotocol/sdk` 连外部 MCP server（含 browser-use MCP） |

> 注：Q6 与配置中心两项偏离由用户明确指定，遵从；但带来更高运维复杂度，已由 infra 编排（docker-compose 含 Nacos）兜底。
> 注：工具/harness 补全走 M3 泛化原则（规范未覆盖 agent 工具调用专项）。分阶段 P0–P6 见 `docs/architecture.md` §6（均已落地；P6 为 `MCP_SERVERS` 配置就绪）。外部 MCP **进程**走 Plugin Hub 同一条生命周期：启动只检查、`tool::load`/调用才拉起、闲置 15 分钟关闭；不另建激活子系统。P2 引入 MCP SDK 属重量级依赖，已对照 Q71 基线评估（agent-service 新增 1 个生产依赖 + 其传递依赖，构建时间预期增量 <1s，超预期需补测）。

---

## 四、Q71 构建基线目标（骨架后实测填入）

实测环境：Node v26.3.1 / pnpm 11.15.1 / 本机单次串行（`pnpm -r`）。

| 指标                       | 目标    | 实测（2026-08-10）                                                     |
| -------------------------- | ------- | ---------------------------------------------------------------------- |
| 依赖总数（根 + workspace） | —       | 715 包（含 NestJS×3 + React + Vite + Prisma 全栈）                     |
| Lint（全量 eslint .）      | < 3s    | 1.1s                                                                   |
| Typecheck（pnpm -r）       | < 10s   | 3.1s                                                                   |
| 后端单服务冷构建（nest）   | < 10s   | 全量 build 5.2s（含 3 服务 + shared + web）                            |
| 前端冷构建（Vite）         | < 5s    | 702ms / 87 模块 / 产物 179KB JS(gzip 58KB)+10.2KB CSS(gzip 2.8KB)      |
| 测试（vitest run）         | —       | 全量 ~4s / 14 文件 56 用例全绿（auth13 + gateway11 + agent16 + web16） |
| 前端增量（HMR）            | < 500ms | _待 dev 实跑测_                                                        |

> 每次新增重量级依赖前对照本基线评估，超出预期需在本文件注明理由。填充血肉（auth + 聊天 UI + WS 流式）后前端产物从 172KB→179KB JS、CSS 从 6.6KB→10.2KB，仍远低于红线；未引入 LangGraph.js，改用自研可中断 async generator（更轻，符合 Q71）。聊天 Markdown 引入 `react-markdown` + `remark-gfm` + `rehype-sanitize`（sanitize 满足 Q48）；上传用 `minio` SDK，无 MinIO 时回落本地目录（见 `architecture.md` §8）。

---

## 四之二、内置工具族系命名约定（本任务新增）

内置工具不再平铺下划线命名，改用**命名空间族系**命名，canonical 名即唯一调用 key：

- **独立族两层** `<族>::<动作>`：`workflow::run`、`fs::read_file`、`shell::exec`、`sandbox::e2b`、`plugin::install`、`web::fetch`、`session::set_title`、`workspace::switch`、`misc::calc`。
- **slash 对应工具归 `cmd` 族三层** `cmd::<族>::<动作>`：`cmd::goal::get`、`cmd::plan::create`、`cmd::subagent`。
- **UI 展示**对 `cmd::` 开头的名字去 `cmd::` 前缀（最后一节向前）；canonical 名不变、映射唯一不交叉。
- `ToolDefinition.name` 存 canonical 名；注册/查找/调用/前端分组均以它为唯一 key。
- `browser_use` 不作为内置工具（归扩展工具面）；未实现命令（loop/btw）不预写。
- `subagent` 增加 `background` 后台运行参数：派发后立即返回 runId，服务端后台任务 store + 轮询取结果。
- `subagent` 后台任务完成回调（onWake）：结果写入 store 后经 `subagent-wake-bus` 广播给 gateway，自动唤醒主对话——会话有活跃 run 则入队 `ActionQueue` 排队插队（绝不覆盖），无活跃 run 则经服务端接口直接起新 run 续跑（不用用户气泡）。
- `scheduler`（`cmd::scheduler`）：内置定时器工具。`schedule`（默认）/ `cancel` / `list`。设置定时器与目标任务，到点经 gateway 接口直接唤醒对话执行目标任务（不用用户气泡）；到点若该会话有 run 在跑则入队排队、绝不覆盖。定时器为进程内内存（随 agent-service 重启消失）。

## 四之三、上下文压缩策略（本任务新增）

上下文压缩改为**模型压缩**而非规则抽取，并异步化：

- **模型压缩**：达阈值时由 LLM（复用会话 active model，走 `LlmHubService.stream` 同一路由，temperature/wireFormat/reasoningEffort 等配置一致，不直连）生成压缩摘要。压缩后全长 ≤10k tokens，不设下限。
- **优先级权重指标**（注入压缩 prompt）：先后顺序越靠后越重；出现次数越多越重；用户确定性表达（必须/一定/可能）越肯定越重；其余由模型自主判断。
- **异步化**：达阈值取完整阈值上下文后台压缩，当前对话并发不阻塞；本次对话结束或上下文达真正满窗时注入「压缩后上下文 + system prompt + 超出阈值完整上下文」并清空旧上下文；下次 run 前若未完成则等待。
- **降级**：保留原抽取式摘要作为降级路径（模型压缩失败/无 LLM 时回落）。
- **UI**：前端 `ChatStatusBar` 显示「压缩中/等待压缩」提示，状态经 WS `context_stats`（带 compressing 标记）或新事件下发。
- **TUI / agent-desktop 对齐**（2026-10）：同一语义移植到 `tui/src/agent/context-summary.ts`——后台模型摘要 + 抽取式兜底 + 90% run 内同步压缩；agent-desktop 只消费 TUI host 的 `context_stats` 与 `/compact`，不自建压缩引擎。刻意差异：TUI 压缩后保留 recent 段（不丢最近消息），硬上限在 run 内继续而非中止/续跑。

## 四之四、skill 宿主目录书籍化（本任务新增）

skill 不再外链 `~/.claude/skills/<name>`，改为**整体复制到项目本地**并聚合为书籍条目：

- **整体复制**：以宿主目录为单位 `cp -r <源宿主目录> → data/plugins/<目录名>`，目录名即 skill/plugin 名称。
- **一个条目一本书**：登记为一个 `PluginHubEntry`（kind=skill，name=目录名，config 含 root 源宿主根 + installPath + 子 skill 元数据数组），UI 展示为书籍📚可展开子 skill。
- **plugin.json 归类**：目录含 `plugin.json`/`plugins.json` manifest → 归类为 plugin（聚合一个插件内多个组件）。
- **存量迁移**：旧外链 skill 条目删除，按宿主目录重装为书。

## 四之五、统一日志系统（本任务新增）

统一三后端服务 + workflow worker + 前端的日志体系，目标是「找到问题 → 解决问题」最短路径：一条 requestId 贯穿全链路，按「层」过滤、按「细节」升降、可开关但默认全开。

- **统一实现**：新建 `@waw/logger` workspace 包（`packages/logger`），gateway / agent-service / auth-service 与 workflow worker 共用同一份 pino 实现；前端保持自研 logger，但对齐同一套 `layer/detail` 字段契约与开关语义。
- **字段契约**：每条日志固定带 `service`（gateway/agent/auth/web）、`module`、`event`（语义事件名，如 `run.started`）、`requestId`（跨服务透传）、`layer`（分层）、`detail`（细节）。
- **分层（layer，11 类）**：`http` | `ws` | `llm` | `run` | `tool` | `remote` | `plugin` | `workflow` | `db` | `auth` | `sys`。`LOG_LAYERS` 白名单过滤，空 = 全部。
- **细节（detail 5 级）**：`none` | `basic` | `summary` | `debug` | `trace`。`LOG_DETAIL` 设上限，`LOG_<LAYER>_DETAIL` 可逐层覆盖。
- **两级开关（env，默认全开）**：`LOG_ENABLED=true|false`（总开关，false 时业务日志静默，框架/致命错误保留）；`LOG_LEVEL=trace|debug|info|warn|error|silent`（级别）。
- **requestId 全链路透传**：gateway 拦截器取 `req.id` 生成，转发时带 `x-request-id` 头；agent/auth 拦截器优先读该头；WS 升级握手同样透传；前端经 `agent-ws`/`api` 注入并随 error/warn 回传。
- **脱敏（安全门槛）**：pino `redact` 对 `token/password/authorization/cookie/secret` 以及网盘 `accessToken/access_token/refreshToken/app_key/secret_key` 等字段脱敏；API Key 与凭据不落日志。
- **工程树 / bdy-core**：HTTP `layer=http`；agent 业务与子进程 `layer=remote`；bdy-core 只在 **stderr** 打 pino 形 JSON（`service=bdy-core`，`event=bdy-core.*`），stdout 专用于 RPC 帧。`requestId` 由前端 `treeApi`（一项操作生成一次，重试复用）→ `x-request-id` → gateway → agent → RPC 帧 → Go context 透传。快照入队会将该 ID 持久化在 pending 任务中，后台重试沿用；无原请求的任务以稳定 `sync:<commit短哈希>` 作为关联 ID。
- **工程树阶段事件**：gateway 发 `tree.proxy.start/done/failed`；agent 发 `tree.snapshot.local.*`、`tree.restore.lock/files/conversation/unlock.*`；bdy-core 发 `snapshot.local.done`、`sync.queued/item.*`、`upload.precreate/rapid/part/create.*`、`ref.*`。每层带阶段、耗时、结果/错误分类与 root/commit/block 安全短标识，保证同一 ID 可跨层检索。
- **工程树日志脱敏**：禁止记录 access/refresh token、authorization、密码、会话正文、快照说明、文件正文、文件名、multipart 内容、完整本机 root 和完整远端路径。路径以不可逆短 hash 替代；百度阶段仅记录大小、part/总数、是否有 uploadId、HTTP/errno 与安全错误分类。
- **落盘轮转（可选）**：`LOG_FILE=/var/log/waw/<service>.log` + pino-roll（size/daily）；不配置则保持 stdout/journald。
- **HTTP 入口日志全覆盖**：三服务均注册统一拦截器，记录 method/url/status/ms/requestId（消除「agent/auth 无入口日志」黑洞）。
- **前端**：按 `layer/detail` 过滤；`VITE_LOG_LEVEL` 设级别；`VITE_LOG_UPLOAD` 控制 prod 上报级别（默认 error/warn，可提到 info），上报字段与后端 `stripKnown` 对齐。
- **兼容**：保留 `rootLogger` / `requestLogger` / `PinoLoggerService` 导出名，存量 import 不改。

> 决策来源：用户设定（统一/可开关/分层/分细节，2026-08-28 确认）+ Q72（可调试与日志门槛）。`@waw/logger` 为 workspace 新成员（Q71 评估：轻量、无新增重量依赖；pino 三服务已同版本）。落盘轮转 pino-roll v4（pino ^9 兼容）。

## 四之六、代码深度清理准则（2026-09-03 新增）

> 代码清理以真实依赖和产品入口为证据，不以文件名、体积或单次静态扫描结果直接判定。

- **循环依赖**：先用 codemap 与语言级扫描器确认静态导入环和调用链；优先通过分层调整、稳定契约抽取或共享类型下沉断环，不用不可控的延迟加载掩盖初始化依赖。
- **孤儿文件**：必须同时排除静态导入、动态加载、路由、配置、脚本、文档入口、类型声明和静态资源引用；证据不足即保留。
- **重复/旧模块**：删除前确认唯一替代实现，或确认相应产品功能已移除；受影响 workspace 必须完成构建、定向测试和断链检查。
- **项目边界**：本准则适用于仓库源码、受跟踪脚本/文档和可重建构建产物；不默认清理 `.waw/pg`、`.waw/plans`、`data/plugins`、服务运行数据或用户工作区。
- **规则同步**：若 `.gitignore`、项目原则或文档保留了已证实无用的历史内容，清理改动必须同步更新相关规则与说明；安全、数据可恢复性和生产可用性仍优先。

---

## 五、待决项（必问项未到时机）

| 必问项                                   | 时机                | 当前               |
| ---------------------------------------- | ------------------- | ------------------ |
| #10 依赖更新策略                         | 维护期              | 暂用 Renovate 默认 |
| #11 用户反馈方式                         | 面向公众时          | 非公开，暂不触发   |
| #12 用户行为分析                         | 上线前              | 暂不触发           |
| Learning contribution：OAuth2 providers  | 骨架后由用户填 .env | 待用户填写         |
| Learning contribution：LLM 默认模型/温度 | 骨架后由用户填 .env | 待用户填写         |

---

## 六、查阅指引

- 本规范母本：`~/.claude/plugins/cache/general-project-template/nova-assistant/<版本>/skills/nova-assistant/reference/`（Q1–Q89 + M1–M3；`<版本>` 随插件升级变化，用 `find ~/.claude/plugins -path '*nova-assistant*/reference/00-index.md'` 定位，条目以 `00-index.md` 为准）。
- 遇到新决策点：先 Grep 母本定位条目（`Grep "Q55" path=...`），按条目类型（固定默认 / 必须询问 / 用户输入）处理；母本未覆盖按 M3 泛化原则网络研究后补全。
- 所有架构更改走 Q74 Workflow：计划 → 确认 → 执行 → 验证；大改前用 `codemap blast-radius --ref main .` 评估影响面。

---

## 四之六、bdy-core 集成（百度网盘版本存储 → 工程树，2026-09-02 新增，2026-09-03 修订）

> 将 `baiduyunStorage` 作为 **monorepo 内自管理的 Go 模块** 接入 `native/bdy-core/`，
> 为工程树提供 **工作区目录原地快照**（主工作区仍是 `primaryRoot`；工程树分支 checkout 使用 `.bdynd/worktrees/*` 隔离 Git worktree，不 `git switch` 主目录）。

- **落位**：`internal/baidu`、`internal/bdynd`、`internal/bdynd/timeline`、`internal/auth`、
  `internal/config`、`cmd/bdy-core`。已删除未接入产品的 CLI 面：`pkg/baidund`、`internal/repo`、
  `internal/lfs`、以及 stash/rebase/merge/grep/pack/clone 等。
- **通道**：agent-service spawn `dist/bdy-core` + `RemoteRpcClient` 长度前缀 JSON-RPC；
  无独立端口/systemd unit。配置 `.waw/bdy/config.json`（`BDY_CONFIG_HOME`），
  可用 `BDY_APP_KEY` / `BDY_SECRET_KEY` 覆盖。
- **业务模块**：`bdy.controller.ts` + `bdy-core.service.ts` + `bdy-config.ts` + `bdy-core-logs.ts`。
  Agent 网盘命令族 `bdy::ls|search|mkdir|rm|cp|mv` 经同一 RPC（`netdisk.ls` 等），对齐 `baiduyunStorage` 的 `bdy cmd` 与 filemanager copy/move。
  不存在 `tree-snapshot.service.ts` / `bdy-timeline.store.ts` / `WorktreeSwitcher`。
- **前端**：`/trees` 独立路由（刷新可直开）；`treeApi` 走真实 `/api/tree/*`；
  画布为 commit DAG + 当前 checkout。
- **本产品仓库当工作区**：`LooksLikeWawMonorepo` 时 `tree.switch` 只改 HEAD/对话，不回写文件
  （避免冲掉 nest --watch）。独立项目根则原地 Checkout。
- **数据**：`.bdynd/` 在 `primaryRoot` 内；对话对象见四之九；网盘路径见四之十。

---

## 四之七、工程树前端接入（2026-09-02；路由/项目管理修订 2026-09-03）

> 侧栏「工程树」进入全屏页；地址为 `/trees`，不依赖先打开聊天工作区。

- 导航：`AppView` 含 `'trees'`，侧栏为 `<a href="/trees">`。
- 页面：`EngineeringTreePage` + `CommitGraph` + `TreeSearchBar`。
- 项目管理：工程树页顶栏直接读取 `/api/workspaces`，用下拉切换 `WorkspaceProject.primaryRoot`；
  「创建树」复用 `WorkspaceProjectModal` 创建工作区项目：可在目录选择器中选择已有目录，或在当前目录新建文件夹后选择它；
  所选目录即 `primaryRoot`，随后初始化该项目的 `.bdynd/` 并加载 checkout。
- Git：`POST /api/workspaces/directories` 成功创建新目录后自动执行 `git init --initial-branch=main`，并仅写该仓库局部
  `user.name=WebUI Agent`、`user.email=agent@localhost`；不改用户 global/system 配置。Git 初始化失败则回收刚创建的目录；已有目录不会被覆盖或重初始化。
- 目录创建边界：`POST /api/workspaces/directories` 仅接受已存在的绝对父目录和一个单层名称；拒绝空名、`.`、`..`、路径分隔符、递归创建与覆盖已有目录。
- 后端：`tree.init/status/add/snapshot/list/switch/checkout` + `netdisk.*`。快照以项目节点、对话对象和待同步任务已本地持久化为完成条件，远端上传在后台串行执行；页面区分 `snapshotting` / `syncing` / `restoring`，其中 `restoring` 锁定项目切换、节点切换、快照、刷新和网盘写操作，直到文件与对话恢复完成。

---

## 四之八、工程树纯前端 mock（已废止）

> 2026-09-02 曾用 localStorage mock 让页面先可见。现已接真实 `/api/tree` 与 bdy-core，
> `MOCK_TREE_ROOT` 已删除，不再维护 mock 实现。

---

## 四之九、工程树节点绑定对话 + 回溯必分叉（2026-09-02 新增）

> baidustorage timeline 四表（`nodes` / `blocks` / `refs` / `objects`）与 NodeBlock
> delta/object 格式不改。补的是**约定**：对话是节点上的普通内容对象；从非最新节点
> 再 commit **一律分叉**（用时间戳判定是否回溯，不再比较描述/功能特征）。

- **节点身份**：`nodes.node_id` = bdynd commit OID；`parent_id` / `branch` / `seq` /
  `timestamp_ms` / `message` 仍只描述项目快照元数据。对话不进这些列。
- **对话绑定（不改表）**：
  1. 把当时会话的 `MemorySnapshot`（`uiMessages` + `llmMessages` + checkpoint/goal/plan）
     序列化为 JSON，内容寻址 `sha256:…`，写入 `timeline/objects/<oid>`，并
     `objects` 表 `RecordObject`（`block_id` = 该 node block）。
  2. NodeBlock 增加一条普通 upsert：`path = .waw/conversation.json`，`object_id = oid`。
     与 `a.txt` 同机制；`ConversationPath` 只是保留路径，不是新 schema。
  3. 一个节点至多一个对话对象（严格对应）。新 commit 拍当下整段对话，不做对话 diff。
- **回溯 / 重塑**：`tree.switch` 按 commit 恢复工作区文件，并读出该节点的 conversation
  blob，交给 agent-service `applySnapshot` 覆盖当前会话 UI+LLM memory。用户等于回到
  该时间点的项目 + 对话，之后的历史仍留在树上。
- **分叉规则（时间戳，无描述比对）**：
  - 全图最新节点 = `max(timestamp_ms)`（并列再比 `seq`）。
  - 当前 checkout / 选中节点 **就是** 最新 → 下一次 commit 沿当前 `branch` 线性追加。
  - 选中节点 **不是** 最新（用户从途中某点重新开发）→ **一定分叉**：
    `parent_id = 选中节点`，新 `branch` 由说明生成，`seq` 从该分支 1 起。
    理由：若下一 commit 与旧线相同，用户不会去选旧节点再 commit。
- **本轮不做**：对话列新表、改 NodeBlock header 字段。网盘路径与凭据等待见四之十。

---

## 四之十、网盘约定路径与凭据异常等待（2026-09-03 新增）

> 依据百度网盘开放平台《权限与配额》：第三方应用只能使用 `/apps/{appname}`
> （用户侧展示 `/我的应用数据/{appname}`）。本应用 `appname` = `baiduyunStorage`。

- **固定根**：`/apps/baiduyunStorage`。工程树项目目录：
  `/apps/baiduyunStorage/nd/repos/<repo>/`（其下 `archives/` `refs/` `objects/`）。
- **凭据**：用户登录或粘贴 `access_token` 确认。产品有效期 **1 个月**（2592000s，
  与开放平台 access_token 默认 TTL 对齐；更长的值截到 30 天）。
- **异步上传与异常等待**：snapshot 不等待远端上传；未上传节点记在同一 `index.sqlite` 的 `sync_pending` / `sync_meta`（进程内按仓库长驻连接，WAL）。任务保存重试次数、错误、下次重试时间和每个远端对象的 `uploadId` / 分片进度。打开仓库时若仍有旧的 `sync-wait.json` 会导入后删除。节点 block 保留远端存在性核对；内容对象直接走百度 `precreate/upload`；refs 只能在对象上传完成后发布。用户更新凭据后 `netdisk.sync.flush` 可重放队列。
- **持久化同步审计**：同一 SQLite 的 `sync_audit` 表按 `commit_id` 保存阶段史，不替代待传队列。审计覆盖本地入队、目录准备、节点 block、每个内容对象上传/分片确认、refs 发布、失败/重试与最终发布；`netdisk.audit` 只读查询，工程树选中节点后自动加载。审计只保存提交/对象摘要、阶段、结果、尝试、`uploadId` 是否存在及安全 HTTP/errno/request ID，不保存 token、AK/SK、完整路径、请求/响应体或文件内容。
- **百度预创建分支**：`precreate.return_type=2` 视为秒传，但仍需经过目标对象确认才可发布 refs；空 `block_list` 不得调用分片接口；非秒传但缺少 `uploadId` 时保留 pending 与诊断，不丢本地节点、不声称远端已上传。
- **同步回溯**：同一项目根的 `tree.switch` 从文件恢复到 session memory 导入整体互斥；恢复期间服务端拒绝 snapshot / add / netdisk flush，checkout 仅在完整恢复成功后更新。
- **本轮不做**：CLI。

## 四之十一、回合结束语义：原生流终止符（2026-09-03 自报契约，2026-11-10 撤销）

**现行规则（2026-11-10 起）**：run 是否结束只看 provider 协议自己的终止信号，模型不再输出任何标记。

- 三家 wire 归一成一个 `finish` item（`@waw/llm-compat`）：Anthropic `message_stop` + `stop_reason`、OpenAI chat `[DONE]` + `finish_reason`、OpenAI Responses `response.completed` / `response.incomplete` + `status`；终止符前断流记 `end: 'eof'`。
- `classifyLlmFinish` 归一为 `end` / `tool_use` / `truncated` / `paused` / `blocked` / `broken`。`end`、`blocked` 结束 run；`truncated`、`paused`、`broken` 注入一条普通续跑提示（不是协议标记），连续上限 3 次；`tool_use` 照常执行工具。
- `end_turn`（或 `stop` / `completed`）只表示模型结束了自己的回合，不区分任务是否完成；任务没做完时由计划/目标 pursuit 继续，而不是靠协议强制。
- 旧会话里持久化的 `<waw:protocol>` 催促消息在加载时由 `stripLegacyTurnEndPrompts` 清除。

**撤销原因**：自报标记要求模型每轮记得写一行 JSON，弱模型会漏写或把标记写进正文；它还把「是否结束」从 SDK 已有的信号变成模型服从性问题，并与三家协议自带的截断/断流语义重复。原规则（`{"$waw":"turn_end","v":1,"sig":"e7b0c4a19d2f"}`、system 每轮注入、未写出则催促）保留在本条的历史里供检索。

## 四之十二、TUI CLI 客户端（2026-09-07 新增，本任务）

**目标**：`tui/`（`@waw/tui`）— 终端客户端，最小闭环 = 登录 → 会话列表/新建 → WS 流式聊天 → 中断 → HITL；不实现业务功能，只定模块边界。**在 desktop-vscode 分支开发**（pwsh 原生化成果在该分支）。

| 决策点                 | 结论                                                                                                                                                                                                                                      | 来源                                          |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| 技术栈                 | Node ≥22.4 + React 19 + **Ink 7.1.1**（React 终端渲染）+ TypeScript ESM                                                                                                                                                                   | 用户设定 + Q73 调研                           |
| 分发形态               | pnpm workspace 包（`pnpm --filter @waw/tui start`），不打包独立 exe                                                                                                                                                                       | 用户设定                                      |
| 页滚动与内存           | **Ink `<Static>` + 终端原生缓冲区**（用户确认）：不占全屏 alt-screen，已完成块一次性推入终端 scrollback 后脱离渲染树（Windows Terminal/pwsh 滚轮与 PageUp 翻页）；应用内存只保有界动态区 + 工具输出 head/tail 截断（各 20 行，预览 6 行） | 用户确认（2026-09-07）                        |
| UI 设计风格            | **仿 grok-build**（xai-org/grok-build，Apache 2.0）：工具调用 = bullet + 名称 + **description** + summary + 状态色 + 耗时 + 折叠输出；**变化**：工具调用之间加明确分割线                                                                  | 用户设定（2026-09-07 拍板，不再重复询问）     |
| 会话交互               | **斜杠命令**（用户确认）：登录后自动进最近会话（无则新建）；/new 新建、/sessions 列出、/clear 清屏、/help                                                                                                                                 | 用户确认（2026-09-07）                        |
| 默认入口               | `http://127.0.0.1:3000`（生产 gateway，SPA+/api+/agent 同源）；`TUI_BASE_URL` 可覆盖                                                                                                                                                      | 用户确认（2026-09-07）                        |
| token 过期             | **v1 简化：401 → 提示重新登录**；refresh 轮换列为扩展项                                                                                                                                                                                   | 用户确认（2026-09-07）                        |
| 键位                   | Esc=中断运行；Ctrl+C 运行中=中断、空闲=双击退出确认；Ctrl+D=退出                                                                                                                                                                          | 用户确认（2026-09-07）                        |
| HITL 操作              | 审批类 Y 批准 / n 拒绝（不占输入行）；提问类复用主输入行 Enter 发送                                                                                                                                                                       | 用户确认（2026-09-07）                        |
| 退出行为               | **退出即中断**：退出前若有运行中 run 自动发送 `interrupt`                                                                                                                                                                                 | 用户确认（2026-09-07）                        |
| 默认 shell（agent 侧） | **复用 desktop-vscode 既有 pwsh 原生化成果**（`be1d8d30`：`-EncodedCommand` UTF-16LE + windowsHide + taskkill /T 树杀 + 退出码保真 + UTF-8 前导 + shell-policy win32 黑名单），本任务不再改写                                             | 用户设定（「使用已经改写好的 pwsh 工具」）    |
| 状态管理               | zustand v5（与 web 前端同选型，心智一致，体积小）                                                                                                                                                                                         | Q73 调研 + 仓库一致性（执行方定，用户未反对） |
| WS 客户端              | 全局 `WebSocket`（undici，Node ≥22.4 内建），**不引入 `ws` 依赖**；发送统一包信封 `{event:'agent', data}`                                                                                                                                 | Q71 最少依赖 + 契约事实                       |
| 日志                   | 复用 `@waw/logger`（pino + layer/detail + requestId）；TUI 必须落盘（`LOG_FILE` 默认 `.waw/logs/tui.log`）——pino 写 stdout 会破坏 Ink 渲染                                                                                                | Q72 + Ink 约束                                |

**Q73 调研记录（Ink 生态，2026-09-07）**：

- **Ink 7.1.1**（Vercel 维护，github.com/vadimdemedes/ink）：要求 Node ≥22.0.0、React ≥19.2.0；`render`/`useInput`/`useApp`/`useStdin`/`Static`/`setBracketedPasteMode` API 稳定；Claude Code / Gemini CLI / Cloudflare 等生产 CLI 均基于 Ink——生态稳定门槛通过。
- **React 19.2**：与 web 前端 React 18 不同代（Ink 7 强制要求）；TUI 与 web 互不共享运行时组件，无版本冲突。
- **grok-build**：scrollback 块类型 agent/tool/thinking/user/system；工具块 `name + summary + error + output + elapsed_ms`，折叠 header、verb-group 聚合（"Read 3 files"）；截断上限 `EDIT_HL_MAX_BYTES/LINES`——本仓库取其「块模型 + 折叠 + 截断」三要素，不搬 ratatui 全屏 alt-screen（与终端原生页滚动冲突）。

**偏离记录**：

- 仓库根 `engines.node >=20`，TUI 包单独 `>=22.4.0`（Ink 7 + 全局 WebSocket 要求）。偏离理由：Ink 7 硬性门槛；本机 Node 24.18 满足。TUI 是叶子消费者，不影响其余 workspace 成员。
- 前端表达层新添第二种宿主（浏览器 CSR + 终端 Ink），同属"前端表达层"职责，分包不混装。

## 四之十三、TUI 独立 CLI 形态（2026-09-07 变更，用户拍板）

**变更**：`tui/` 从「连接 gateway/agent-service 的平台瘦客户端」改为**纯独立 CLI agent**（claude CLI / grok-build 形态）：直连 LLM API + 本机工具，单机单人，无登录/WS/ApiClient；agent-service 最小闭环 **fork** 进 `tui/src/agent/`（约 20 文件，基线 `8cce5c34`）独立演进，不跨包复用（用户明确：「他们不能够走复用」）。UI 层（块模型/键位/`<Static>` 滚动）零改动，仅换驱动层。

| 决策点     | 结论                                                                                                                                                                          | 来源                                         |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| 产品形态   | 纯独立 CLI（放弃连平台；多用户/共享会话留给 web 端）                                                                                                                          | 用户拍板（AskUserQuestion，2026-09-07）      |
| 内核来源   | fork agent-service 最小闭环（runner/工具/审批/action-queue/turn-end 等），此后独立演进                                                                                        | 用户设定（「复制一份到 tui 文件夹」）        |
| v1 工具面  | 仅 `shell::exec`（pwsh+黑名单+HITL）/ `fs::read_file` / `fs::write_file` / `misc::echo`（stub 演示）/ `misc::ask_human`（HITL）；其余工具经插件接口（= ToolRegistry）后续接入 | 用户设定（「先把基础的内置工具集成到 cli」） |
| 斜杠命令   | `/new` `/resume` `/clear` `/help` `/tools`（只做不涉其他因素的）                                                                                                              | 用户设定                                     |
| LLM 配置   | `~/.waw/tui/config.json`（含 apiKey，用户级不入仓库）+ `WAW_LLM_*` env 逐项覆盖；无 key 降级 StubLlm（演示模式）                                                              | 用户拍板（「文件+env+引导」）                |
| 会话历史   | JSONL 落盘 `~/.waw/tui/sessions/` + 启动恢复最近会话 + `/resume` 切换                                                                                                         | 用户拍板（「JSONL 落盘+恢复」）              |
| 上下文依赖 | 新增仅 `@waw/llm-compat`（workspace:*）；无 Nest/Prisma/MCP SDK/e2b/dockerode/tree-sitter                                                                                     | Q71 构建轻量                                 |
| 装配层     | `createComposition`（registry+工具+LLM+runner 一次性组装）→ `RunController`（runner 直驱 chat-store，HITL Promise 桥 + AbortController）                                      | 执行方定（Q9 分层）                          |
| 运行中插队 | 保留 agent-service actionQueue 语义：运行中消息合并重发（真插队），非排队下一 run                                                                                             | 与 agent-service 行为对齐                    |
| 日志       | 落盘默认改为 `<configDir>/logs/tui.log`（不再挂仓库 `.waw/`）；`LOG_*` 契约不变                                                                                               | Q72 + 独立形态（用户目录自治）               |

**fork 剪除面**（相对 agent-service 源）：Nest 装饰器、present 卡片、plan/workspace 审批 gate、plugin-hub 广告面、code-guard-hooks、远端 RPC、cgroup/systemd-run 沙箱、apply-patch 修复分支、上下文压缩回调；`AgentStreamEvent` 平台事件（run_started/queued/memory_sync 等）由 run-controller 的 store action 直驱替代。

## 四之十四、模块与方法隔离（2026-11-15 新增，用户要求）

**决策**：把 P1–P7 架构整理中形成的边界规则固化为全仓硬规则，此后所有改动与重构必须遵守；完整条文见根 `CLAUDE.md`「模块与方法隔离」，`AGENTS.md` 有同文摘要，可执行门禁与契约归属见 `docs/architecture.md` §2.1。

| 决策点   | 结论                                                                                                                   | 来源                                        |
| -------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| 门禁方式 | 自研只读 `scripts/check-boundaries.mjs`（zone 表 + 基线 ratchet + `--cycles`）+ 按目录 ESLint；不引 dependency-cruiser | Q71 构建轻量 + 用户设定（不新增第三方依赖） |
| 基线策略 | `scripts/boundaries-baseline.json` 只减不增，P7 起为 0；新增违规必须改设计                                             | 用户设定（计划确认）                        |
| 契约归属 | 跨端类型唯一来源 `@waw/shared-types`（含 `auth` / `llm-wire` / `tui-wire`），副本必须有一致性测试                      | 审计四类问题之一：契约复制                  |
| 模块隔离 | 依赖单向 + 公开入口 + `ports`/`contracts` 接缝；禁 god-domain / god-file                                               | 审计问题：层次倒挂、域级成环                |
| 方法隔离 | 一个函数一件事、副作用集中边界、依赖注入、状态归属、搬迁只做移动                                                       | 用户要求（2026-11-15）                      |

**理由**：P1–P7 审计发现的问题集中在契约复制、层次倒挂、god-domain 与缺少可执行边界四类；仅靠文档约定会随时间失效，因此把边界做成 ESLint 规则 + 只读脚本，并把「模块隔离 / 方法隔离」作为改动时的默认动作。执行记录（基线 30 → 0、各阶段验证）见 `docs/plans/architecture-cleanup.md`。

**偏离记录**：tui 仍保留 `agent/types.ts` 的内核契约（fork 自 agent-service，独立演进），但纯 wire 叶子类型改由 shared-types 提供；`normalize-markdown.ts` 等已漂移副本暂不合并，已在 `docs/architecture.md` 记录。

## 四之十五、移除 desktop/vscode 桌面集成（2026-11-25 用户决定）

**决策**：整体删除 `desktop/vscode`（vendor 的微软 VS Code 上游 clone + 本项目 webAgent 集成，17,188 个跟踪文件），代码从 git 历史可取；桌面形态只保留 `desktop/agent-desktop`（Tauri 2 壳 + TUI 内核宿主 :5191）。

| 决策点     | 结论                                                                                       | 来源                     |
| ---------- | ------------------------------------------------------------------------------------------ | ------------------------ |
| 删除范围   | 上游树与自研 webAgent 子树一并删除（`src/vs/{platform,workbench}/**/webAgent`、agentHost） | 用户设定（明确要求）     |
| 桌面形态   | `desktop/agent-desktop` 为唯一桌面端；VS Code 不再是交付面                                 | 用户设定                 |
| 历史文档   | `docs/plans/` 下 vscode 相关计划/评审保留为历史记录，不再作为实现指引                      | 本次处理约定             |
| stdio 入口 | `services/agent-service/src/cli/*`（stdin-server / llm-from-env / shell-policy）随之删除   | 用户设定（「一并删掉」） |

**理由**：上游 1.2 万+ 文件随上游漂移，任何集成改动都等于改上游树，rebase/diff 成本长期存在；而 webAgent 只是 TUI 内核能力的一个子集（事件 22→8，HITL/工作流/插件未迁移，见 `docs/plans/consistency-review-embeddings/review.md`），Tauri 壳 + TUI 宿主已覆盖桌面形态。移除后 `pnpm lint` / 边界扫描回到自研代码，`format:check` 不再整树误报。

**影响**：root `CLAUDE.md`、`desktop/CLAUDE.md`、`README.md`、`eslint.config.mjs`、`.gitignore`、`docs/versioning.md` 已同步改为「两个子项目」；`services/agent-service/src/cli/` 一并删除；pre-commit 不再有上游全文件重排问题。
