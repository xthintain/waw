# 项目定制规范：WebUI AI Agent 工作区

> 本文件依据《通用项目原则规范》（Q1–Q74 + M1–M3）固化本项目所有技术决策。
> 每项决策记录：决策内容 + 来源（Q 编号 / 用户设定 / Q73 调研）+ 理由（必须询问项与调研项必填）。
> 冲突时以 M1 完整优先级链为准：**安全 > 生产可用性门槛（生态稳定 Q73 > 可调试与日志 Q72 > 构建轻量 Q71）> 性能 = 体验 > 开发便利**。

- **生成日期**：2026-08-10
- **项目主题（Q1）**：WebUI AI Agent 工作区——多用户/团队在浏览器中创建、配置、运行 agent，实时查看 agent 推理与输出，管理会话、工具与记忆。
- **核心受众（Q2）**：多用户/团队平台（偏离 Q2 默认"自己先玩爽"，由用户设定；数据模型预留 user_id，多用户数据隔离）。
- **架构首要原则（Q3）**：性能首要，体验兜底。性能红线引用《规范》附录 A：LCP < 1.0s、API P95 < 100ms、P99 < 500ms、错误率 < 0.1%。

---

## 一、技术决策清单

| 层                  | 决策                                                                                                                                                                                                                                                            | 来源                                 | 理由                                                                                                                                                                                                                                                                                                                   |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 后端架构            | 微服务                                                                                                                                                                                                                                                          | 用户设定（偏离推荐默认"模块化单体"） | 用户明确选择；运维成本高（服务发现/网关/配置中心/分布式追踪）由 infra 编排兜底                                                                                                                                                                                                                                         |
| 后端语言/框架       | Node.js + NestJS + TypeScript                                                                                                                                                                                                                                   | Q73 调研 + 用户选择                  | 全栈类型安全；NestJS v11 生态稳定（context7 High rep）                                                                                                                                                                                                                                                                 |
| 仓库组织            | Monorepo（pnpm workspace）                                                                                                                                                                                                                                      | 偏离 Q8 默认 Polyrepo                | 满足 Q8 切换条件：前后端+多服务共享大量 TS 类型、频繁原子提交；pnpm workspace 轻量（Q71），不引入 turbo/nx                                                                                                                                                                                                             |
| agent 运行时        | 自研可中断 async generator（当前）；LangGraph.js 保留为升级路径                                                                                                                                                                                                 | Q73 调研 → 实施期偏离（Q71/Q72）     | Q73 调研首选 LangGraph.js（durable execution + HITL + 流式）。实施期评估：当前仅需单步流式 + 中断，LangGraph 的 checkpoint/durable 机制偏重，先自研 ~40 行可中断 runner（4 测试覆盖）保持构建轻量（Q71）与可调试（Q72）。待需多步编排/HITL/断点续跑时再引入 LangGraph.js，shared-types 已预留 `human_in_the_loop` 事件 |
| 实时通信            | WebSocket                                                                                                                                                                                                                                                       | 用户设定                             | agent 输出流式 + 双向控制（中断/工具确认）；NestJS 内置 WebSocket gateway                                                                                                                                                                                                                                              |
| 前端框架            | React + Vite（CSR）                                                                                                                                                                                                                                             | Q73 调研 + Q7 适用场景               | React v19 生态最大（context7 High rep，6052 snippets）；dashboard 登录后使用、无 SEO → 落在 Q7 明确的 CSR 适用场景                                                                                                                                                                                                     |
| 前端状态            | Zustand（UI）+ React Query（server）                                                                                                                                                                                                                            | 固定默认方向                         | 轻量；server state 与 UI state 分离                                                                                                                                                                                                                                                                                    |
| ORM/迁移            | Prisma                                                                                                                                                                                                                                                          | Q17 大框架成熟                       | 类型安全；Node 生态首选                                                                                                                                                                                                                                                                                                |
| 配置中心 + 服务发现 | Nacos                                                                                                                                                                                                                                                           | 用户设定 + Q73 调研                  | context7 High rep；Node SDK 可用；官方定位含 AI agent 管理；一套搞定配置+服务发现                                                                                                                                                                                                                                      |
| 认证                | OAuth2（第三方登录）+ 本地账号兜底                                                                                                                                                                                                                              | 用户设定                             | OAuth2 为主；本地账号满足不支持 OAuth 的用户/管理员                                                                                                                                                                                                                                                                    |
| 密码策略            | 标准 8 位 + 基础复杂度                                                                                                                                                                                                                                          | 用户设定                             | 安全与体验平衡                                                                                                                                                                                                                                                                                                         |
| 文件存储            | MinIO（S3 兼容，自建）                                                                                                                                                                                                                                          | 用户设定                             | 与 Docker 部署一致，自托管友好                                                                                                                                                                                                                                                                                         |
| Feature Flags       | Unleash（self-hosted）                                                                                                                                                                                                                                          | 用户设定 + Q73 调研                  | context7 High rep；React/Node/JS SDK 齐全；多用户平台灰度可控                                                                                                                                                                                                                                                          |
| 日志（Q72 门槛）    | pino（结构化）+ request id 贯穿                                                                                                                                                                                                                                 | 固定默认                             | 骨架即就位；禁止业务代码裸 console                                                                                                                                                                                                                                                                                     |
| 构建（Q71 门槛）    | Vite（前端）+ tsc/swc（后端）+ pnpm                                                                                                                                                                                                                             | 固定默认                             | 最少依赖起步                                                                                                                                                                                                                                                                                                           |
| 部署                | Docker 容器化                                                                                                                                                                                                                                                   | 用户设定                             | 一致环境                                                                                                                                                                                                                                                                                                               |
| 开发环境            | docker-compose 一键启动                                                                                                                                                                                                                                         | 用户设定                             | 前后端+依赖一条命令起来                                                                                                                                                                                                                                                                                                |
| 数据库/缓存         | PostgreSQL / Redis                                                                                                                                                                                                                                              | 固定默认                             | —                                                                                                                                                                                                                                                                                                                      |
| 代码风格            | ESLint flat + Prettier，严格（no-any/no-console/prefer-const）                                                                                                                                                                                                  | Q10/Q11/Q12                          | —                                                                                                                                                                                                                                                                                                                      |
| Git 提交            | Conventional Commits + commitlint                                                                                                                                                                                                                               | Q13                                  | —                                                                                                                                                                                                                                                                                                                      |
| Git 分支            | Git Flow（main/develop/feature/release/hotfix）                                                                                                                                                                                                                 | Q14                                  | —                                                                                                                                                                                                                                                                                                                      |
| 测试                | Vitest，测试文件平行源码放置                                                                                                                                                                                                                                    | Q15                                  | —                                                                                                                                                                                                                                                                                                                      |
| Plan 模式（产品）   | 工作区 `.waw/plans` + 会话索引；串行 currentTodo；与 `/goal` 并存时 **Goal 优先续跑**                                                                                                                                                                           | 用户设定 + Q74                       | 见 `docs/plans/plan-mode.md`；TODO 权威不在模型上下文；模型写操作须 HITL（30s 默认同意）；用户 slash/UI 免 HITL；仅 `status===active` 时发送前确认 TODO                                                                                                                                                                |
| SSH 远程 Agent      | 本机 TS Hub+Runner；远端 Go `waw-remote-agent` 工具面；会话绑定目标                                                                                                                                                                                             | 用户设定 + Q74                       | 类 VS Code Remote；完整 Models Hub 仍本机；API Key 不落远端；见 `docs/plans/2026-08-15-ssh-go-remote-agent.md`                                                                                                                                                                                                         |
| 多工作区 Project    | `WawWorkspaceProject` + Session.workspaceId；primaryRoot + extraRoots；侧栏分组对话；`switch_workspace` HITL 按 path 查/建工作区并迁移会话（工作区名由模型填写，缺省取路径名；命中既有工作区复用），workspaceId 可回迁；列表时 bootstrap 默认工作区挂靠孤儿会话 | 用户设定（Codex Desktop A+B） + Q74  | 执行围栏按 writableRoots；AGENTS/Plan 仅 primary；`WAW_MULTI_WORKSPACE=0` 回退全局根；规格见 `docs/superpowers/specs/2026-08-15-multi-workspace-projects-design.md`                                                                                                                                                    |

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
> 注：工具/harness 补全走 M3 泛化原则（规范未覆盖 agent 工具调用专项）。分阶段 P0–P6 见 `docs/architecture.md` §6（均已落地；P6 为 `MCP_SERVERS` 配置就绪，填入 browser-use-mcp 等即可热接）。P2 引入 MCP SDK 属重量级依赖，已对照 Q71 基线评估（agent-service 新增 1 个生产依赖 + 其传递依赖，构建时间预期增量 <1s，超预期需补测）。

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
- **脱敏（安全门槛）**：pino `redact` 对 `token/password/authorization/cookie/secret` 等字段脱敏；API Key 不落日志。
- **落盘轮转（可选）**：`LOG_FILE=/var/log/waw/<service>.log` + pino-roll（size/daily）；不配置则保持 stdout/journald。
- **HTTP 入口日志全覆盖**：三服务均注册统一拦截器，记录 method/url/status/ms/requestId（消除「agent/auth 无入口日志」黑洞）。
- **前端**：按 `layer/detail` 过滤；`VITE_LOG_LEVEL` 设级别；`VITE_LOG_UPLOAD` 控制 prod 上报级别（默认 error/warn，可提到 info），上报字段与后端 `stripKnown` 对齐。
- **兼容**：保留 `rootLogger` / `requestLogger` / `PinoLoggerService` 导出名，存量 import 不改。

> 决策来源：用户设定（统一/可开关/分层/分细节，2026-08-28 确认）+ Q72（可调试与日志门槛）。`@waw/logger` 为 workspace 新成员（Q71 评估：轻量、无新增重量依赖；pino 三服务已同版本）。落盘轮转 pino-roll v4（pino ^9 兼容）。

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

- 本规范母本：`~/.claude/plugins/.../project-scaffold/skills/project-scaffold/reference/`（Q1–Q74 + M1–M3）。
- 遇到新决策点：先 Grep 母本定位条目（`Grep "Q55" path=...`），按条目类型（固定默认 / 必须询问 / 用户输入）处理；母本未覆盖按 M3 泛化原则网络研究后补全。
- 所有架构更改走 Q74 Workflow：计划 → 确认 → 执行 → 验证；大改前用 `codemap blast-radius --ref main .` 评估影响面。

---

## 四之六、bdy-core 集成（百度网盘版本存储 → 工程树，2026-09-02 新增）

> 将外部 Go 仓库 `baiduyunStorage`（百度网盘客户端 + bdynd 分层时间线版本库）作为
> **monorepo 内自管理的 Go 模块**接入，为前端「工程树」页面提供项目快照能力
> （git worktree 快照 + bdynd 归档）。本轮不含对话记录快照（下一轮单独设计
> encode/decode 与注入聊天）。

- **Go 模块落位**：整体复制进 `native/bdy-core/`（`internal/baidu`、`internal/bdynd`、
  `internal/bdynd/timeline`、`internal/config`、`internal/lfs`、`pkg/baidund` 保留；
  `internal/cli`、`cmd/*` CLI 入口舍弃），新增 `cmd/bdy-core` 纯库入口 main。
  - 理由：仿 `native/waw-remote-agent` 先例（monorepo 自管理 Go 模块，构建/版本随仓库走，
    部署脚本有 go 检测分支）；不做 submodule（避免双仓库同步负担与不可移植绝对路径）。
- **集成通道**：agent-service **spawn 子进程 + stdin/stdout 4 字节大端长度前缀 JSON 帧 RPC**
  （原样复用 `RemoteRpcClient` 帧编解码 + `spawn` 生命周期 + token 注入）。
  - 理由：与 `waw-remote-agent` 完全同构；不加新端口/新 systemd unit/新鉴权层；
    规避纯 TS 重写网盘客户端与版本库的风险。
- **token 来源**：先读 `~/.config/bdy/config.json`（复用现有百度网盘授权），缺失则报错提示配置；
  后续支持 `BDY_ACCESS_TOKEN` 环境变量兜底（用户已确认：A 优先、B 兜底）。
- **后端新增模块**：`services/agent-service/src/api/bdy.controller.ts`（`@Controller('tree')`，
  gateway 经 `AgentProxyController` 暴露 `/api/tree`）；业务层
  `services/agent-service/src/business/bdy/`：
  - `bdy-core.service.ts`：spawn bdy-core 子进程 + `RemoteRpcClient` 帧通信 + 生命周期
    （`onModuleDestroy` 关闭，仿 `ssh-remote.service.ts`）
  - `tree-snapshot.service.ts`：项目快照（git worktree + commit → bdynd 节点）
  - `bdy-timeline.store.ts`：节点/快照元数据（Prisma `waw` schema 或内存，仿 workspace-projects.store）
  - 模块装配：扁平 `AppModule` 直接加 `controllers`/`providers`，不新建 feature module。
- **前端**：`ui.store` 加 `view: 'trees'` + 侧栏导航「工程树」+ `EngineeringTreePage`
  （三栏：侧栏/树形画布/右详情抽屉）+ `treeApi` + `engineering-tree.store`。
  树形画布用 Sugiyama 分层布局渲染 commit DAG，节点区分「当前 worktree / git 快照 /
  bdynd 归档」三态；`WorktreeSwitcher` 显示当前 checkout 并支持一键切换。
- **构建/部署影响**：Go toolchain 仅构建 bdy-core 时必需；`deploy-local-domain.sh` 已有
  go 检测分支（`native/waw-remote-agent` 同款），追加 `native/bdy-core/build.sh` 步骤即可；
  不新增 systemd unit（bdy-core 为 agent-service 子进程）；`start:local` 由
  `BdyCoreService.onModuleInit` 惰性拉起，dev-runtime 零改动。
- **数据围栏**：`.bdynd`/`.bdy` 目录必须落在 `resolve-execution-roots` 的 writable 根内；
  timeline 版本库在 primaryRoot 内初始化，避免越权。
- **路由声明顺序**：静态子路由（如 `tree/status`、`tree/timeline`）须在 `tree/:workspaceId/...`
  之前声明（吸取 `workspaces/browse` 教训）。
- **风险**：帧协议严格对齐 `maxFrameBytes`（16MB）；bdy-core 长任务（上传/checkpoint）需
  `AbortSignal`/超时/进程组清理防孤儿；token 只经帧内 `token` 字段注入，不落日志。

---

## 四之七、工程树前端 P0（2026-09-02 新增）

> 在 bdy-core 集成之上，落地前端「工程树」专注模式的第一期（P0）：
> 侧栏新增导航项，主区渲染 commit 快照树 + 节点详情 + 新建快照并归档。

- **导航接入**：`ui.store` 的 `AppView` 增加 `'trees'`；`AppLayout` 导航加「工程树」
  （排在「聊天」之后）；`App.tsx` 的 `AppViews` 按现有保活+淡入淡出机制挂载
  `EngineeringTreePage`（首次访问再挂载）。
- **前端新增**：
  - `web/src/stores/engineering-tree.store.ts`（工程根/节点/选中/当前 checkout/归档状态）
  - `web/src/stores/tree-types.ts`（`TreeSnapshotNode`/`TreeNodeRaw`/`TimelineEntry` 等共享类型）
  - `web/src/services/tree-api.ts`（调 `/api/tree/*`，`init/status/add/snapshot/list/timeline-status`）
  - `web/src/components/engineering-tree/EngineeringTreePage.tsx`（三栏：header + commit 树 + 右详情/新建快照）
  - `web/test/engineering-tree.test.tsx`（`decorateNodes` 装饰与 mock 冒烟）
- **后端新增**：
  - `services/agent-service/src/business/bdy/bdy-core.service.ts`：spawn `native/bdy-core/dist/bdy-core`
    子进程 + `RemoteRpcClient` stdio 帧通信 + `onModuleDestroy` 关闭（惰性拉起，dev 零改动）
  - `services/agent-service/src/api/bdy.controller.ts`：`@Controller('tree')` 提供
    `init/status/add/snapshot/list/timeline-status`
  - `app.module.ts` 装配 `BdyController` + `BdyCoreService`（扁平 providers）
  - gateway `agent-proxy.controller.ts` 增加 `/api/tree/*` 转发（静态子路由全声明，无 `:id` 冲突）
- **数据源说明**：P0 节点来自 `tree.list`（bdynd Git 风格版本库 commit），后端尚未实现真正的
  git worktree 切换/restore（P1 补 `tree.switch/restore`）；「当前 HEAD」为前端乐观状态。
- **验证**：web typecheck + 32 测试文件 182 用例全绿；agent-service 84 文件 461 用例全绿；
  gateway 6 文件 22 用例全绿；bdy-core stdio `tree.list` 真实工作区冒烟通过。

---

## 四之八、工程树纯前端 mock 上线（2026-09-02 新增）

> 用户决策：**先限制只做前端，先把前端上线，接口都不接**。工程树页面改为纯前端
> mock 版，不依赖后端 `/api/tree` 与 bdy-core，本地内存 + localStorage 持久化即可
> 完整交互，前端先可见可上线。

- **tree-api 改纯前端 mock**：`web/src/services/tree-api.ts` 不再 `apiPost` 请求后端；
  改为本地 `localStorage` 持久化（`waw.tree.mock.*`），提供
  `init/status/add/snapshot/list/currentCheckout/switchTo/archivedMap/timelineStatus`。
  - seed 3 个示例 commit 节点；`snapshot` 本地新增节点并成为当前 checkout；
    `switchTo` 更新 checkout 并持久化。
  - 接口形状保留真实后端签名（后续接 bdy-core 时仅替换实现，不动调用方）。
- **页面去后端依赖**：`EngineeringTreePage` 移除 `workspacesApi.list` 调用，改用固定
  mock 工程（`MOCK_TREE_ROOT = /workspaces/demo-project`）；「切换到此节点」调用
  `treeApi.switchTo` 真实持久化。
- **不影响后端**：agent-service `BdyController`/`BdyCoreService`、gateway `/api/tree/*`
  代理、`native/bdy-core` 保留（供后续 P1 接入，前端 mock 版不调用）。
- **验证**：web typecheck 通过；eslint 通过；32 测试文件 184 用例全绿（含 4 个 mock
  本地闭环用例：seed 列表 / snapshot 新增 + checkout / switchTo 持久化 / decorateNodes）；
  `pnpm --filter @waw/web build` 成功（产物可上线）。
