# 架构事实笔记(迁移依据)

> 目标:把 web-agent 剩余外围域全部迁移进 vscode 嵌入版(desktop/vscode),直到与 `docs/plans/consistency-review-embeddings/review.md` 完全对齐。测试只做编译门。

## 已确认的架构事实(本轮核实)

### 工具面:子进程是唯一工具源

- stdin-server(子进程)内部 `ToolRegistry.registerBuiltinTools()` 注册全部内置工具;
- `resolveRunParams` 用 `toolRegistry.toOpenAiTools()` 把这些工具传给 AgentRunner(LLM 工具上下文);
- webAgent.ts 的 SendMessage 只发 `input`/`history`,**不发 tools**——工具完全由子进程自足。
- 结论:在子进程侧 `registerBuiltinTools` 补注册工具 = 工具面完成迁移。无需改 webAgent.ts / webAgentServerTools.ts。

### LLM 域

- `cli/llm-from-env.ts` 已透传 `reasoningEffort`/`systemPrompt`,走 `streamWithProfile` 纯数据;
- vscode `toWebAgentLlmEnv` 已折 baseUrl/apiKey/model/wireFormat/temperature,侧重构**未注入 reasoningEffort**(候选补点,非阻塞)。

### 工具执行上下文(ToolContext)

- 子进程侧 ToolContext 已含 requestId/signal/writableRoots/shellProxy 等;
- vscode 侧 `toWebAgentToolContext`(webAgentServerTools.ts)从 session workingDirectories[0] 折 writableRoots。

### 纯文件 store 模板

- `business/knowledge-graph.store.ts`: `@Injectable()` 但构造只取可选 string(文件路径),纯 fs。是「子进程内纯文件持久化」的可复用范例。

## 侦查 A(✅ 已返回):settings 依赖工具域分级

### 结论:阻塞点不是 Nest/Prisma,是「上下文缺字段」

- `WorkspaceSettingsService`:`new WorkspaceSettingsService()` 零依赖可实例化,`@Optional() prisma` 未传时走 **JSON 文件回退**(`data/workspace-settings.json`),无 Nest 容器/无 DB/无 Redis。
- `ToolContext` 已声明 `userId?` / `sessionId?` / `toolSurface?` / `writableRoots?`,均为 optional。
- **真正的迁移阻塞**(不是架构,是接线):stdin-server 的 `resolveRunParams` 只见 requestId/sessionId(随机)/signal,未见 `userId`/`toolSurface` → `workspace::switch`(多路径)/`session::set_title`/`tool-management`(disable/enable/list)缺上下文而拒。

### 工具分级(子进程内可迁移性)

| 工具                                 | 依赖 service                                            | DB/Prisma      | 网络              | 子进程迁移                   |
| ------------------------------------ | ------------------------------------------------------- | -------------- | ----------------- | ---------------------------- |
| `fs::read_file/write_file/stat_path` | `WorkspaceSettingsService`(+opt `SshRemoteService`)     | 无(JSON 回退)  | 无(本地 fs)       | ✅ 可直接                    |
| `sandbox::envd`                      | **无**                                                  | 无             | 无(Docker socket) | ✅ 最干净                    |
| `workspace::switch` 全局路径         | 仅 `WorkspaceSettingsService`                           | 无             | 无                | ✅ 可                        |
| `workspace::switch` 多路径           | + `WorkspaceProjectsStore`/`SessionStore`(均有内存回退) | 无             | 无                | ⚠️ 需 `ctx.userId/sessionId` |
| `shell::register`(tool-management)   | `WorkspaceSettingsService`(+opt remote)                 | 无             | 无(本地 shell)    | ✅ 可(advertise 已可选链)    |
| `shell::disable/enable/list`         | `WorkspaceSettingsService`                              | 无             | 无                | ⚠️ 需 `ctx.toolSurface`      |
| `workspace::read_image`              | `WorkspaceSettingsService`(+opt llmHub)                 | 无(SQLite)     | **是**(OCR fetch) | ⚠️ 需网络/OCR key,否则降级   |
| `sandbox::e2b`                       | settings + `E2bSandboxConnector`+History                | 历史有文件回退 | **是**(E2B API)   | ❌ 需外部 E2B,降级           |
| `session::set_title`                 | `SessionStore`(`InMemorySessionStore` 无 DB)            | 无             | 无                | ⚠️ 需 `ctx.userId/sessionId` |

### 迁移路径(settings 域)

- stdin-server 侧:构造 `new WorkspaceSettingsService()`(文件回退)→ 传给 `registerBuiltinTools(registry, settings)`;`resolveRunParams` 补 `userId`/`sessionId`/`toolSurface` 进 `ToolContext`。
- 网络依赖(read_image/e2b):离线降级——注册但运行时 catch 网络失败返回错误文本,或 `isEnabled` gating 不入 LLM context。
- `SshRemoteService` 一律 `undefined`,跳过 remote 分支。

> 已写入 `registerBuiltinTools` 签名核实:第 2 参 `settings?`,第 4 参 `opts?.{projects, sessions, llmHub}`;`ToolContext` 字段见 tool-registry.ts:28。

## 侦查 B(✅ 已返回):插件/MCP、LLM Hub、会话 memory 分级

### 插件/MCP 域

- `PluginHubService`(构造只需 `registry: ToolRegistry` 必需 + `@Optional() prisma`):无库时自动降级文件存储(`data/plugin-hub.json`/`plugin-slots.json`,`PLUGIN_HUB_STORE_PATH`/`PLUGIN_SLOT_STORE_PATH` 可控)。**可直接 `new PluginHubService(toolRegistry)` 无容器运行**。
- 激活流:`mkdir data/plugins/<id>` → npm install → spawn `StdioClientTransport(command, args, env)`。**真正 spawn 外部 MCP 子进程**(非 DB/网络搜索)。
- 依赖出网子功能:`npm-search.ts`(`fetch registry.npmjs.org`)、`plugin-local-install.ts`(本地 `npm install`+出网)。需降级(离线返回空/失败)。
- 8 个插件工具(`tool::search/load`、`plugin::install/import/list/configure/reload/uninstall/search`)经 `registerAgentTools(registry, hub)` 聚合注册;`load_tools` 需 `ctx.toolSurface`。
- 结论:**PluginHubService 本体可迁移(纯文件+内存)**;install/search/激活 MCP 需出网/npm/进程,离线降级 catch。

### LLM Hub 域

- `LlmHubService`(构造需 `agentCfg: AgentConfig` + `@Optional() prisma`):无 `DATABASE_URL` 或设 `LLM_HUB_STORE_PATH` 时走 `FileLlmHubRepository`(纯 JSON 文件)。**可直接 `new LlmHubService(agentCfg)` 无容器运行**。
- 与 `cli/llm-from-env` 职责重叠:`llm-from-env` 已是零依赖 LLM 工厂(纯 `LlmProvider` 接口,透传 `streamWithProfile`),无 Nest/文件/Hub,**已足够「折真实 LLM」**。
- 仅当需 LLM Hub **管理面**(供应商分表/preset/model profile/`getProfileForHubModelAsync`/OCR 绑定/reasoning effort 解析)才需引入 `LlmHubService`(文件模式)。副作用:`probeProviderHealth/probeRemoteModels` 出网探测;`ensureOcrBoundFromEnv` 仅配 OCR_API_KEY 时写文件。
- 结论:LLM 域用 `llm-from-env`(已在子进程);LlmHubService 文件模式仅是「需管理面时」的选项,非本期必要。

### 会话 memory 三级

- **`KnowledgeGraphStore` + 9 个 `mem::*`**:纯文件(`memory.jsonl`,`MEMORY_FILE_PATH`/`WAW_DATA_ROOT` 可控),`node:fs`,无子进程/无 DB/无网络,**可直接运行且已注册**。9 工具:`mem::create_entities/relations/add_observations/delete_entities/delete_observations/delete_relations/read_graph/search_nodes/open_nodes`。
- **L1 内存**:`InMemoryConversationMemory`(纯 Map,无依赖)可运行。
- **L2/L3**:`PrismaConversationMemory`(L1 内存 + L2 Redis + 防抖刷 PG)强依 PG/Redis → **需降级到 `InMemoryConversationMemory`**。
- `PrismaSessionStore` 强依 PG(GitInfoService 可选) → **需换 `InMemorySessionStore`**(内存,数据不持久)。
- `session::set_title`/`search_context`:只依赖 `SessionStore` 接口,不直接碰 Prisma;`search_context` 无 prisma 时自动 `dataSource='memory'`(只扫 L1),有 prisma 叠加 PG 快照。→ **注入 `InMemorySessionStore` + `InMemoryConversationMemory` 即可可运行(降级内存检索)**。
- `SessionRunService`:`@Optional() prisma`,无 prisma 直接 no-op,可降级。
- 结论:**`mem::*` 已可运行**;会话三级降到内存级(`InMemorySessionStore`/`InMemoryConversationMemory`),`session::*` 工具可注册但按 memory-only 检索。

### 汇总:B 域分级

- ✅ 可直接迁移(零降级):`PluginHubService`+存储+8 插件工具(activate 需 npm+进程)、`LlmHubService` 文件模式(如不需管理面则 `llm-from-env` 更轻)、`KnowledgeGraphStore`+9 `mem::*`、`InMemorySessionStore`、`InMemoryConversationMemory`。
- ⚠️ 需降级/切换:插件 `npm-search`/`npm install`(离线 catch 降级)、`PrismaSessionStore`→`InMemorySessionStore`、`PrismaConversationMemory`→`InMemoryConversationMemory`。
- ❌ 强依赖(无容器不可用):`PrismaSessionStore`、`PrismaConversationMemory`(L2/L3)、`PrismaLlmHubRepository`、PluginHub 的 PG 后端 —— 全部仅在「有 `DATABASE_URL`/传了 prisma」时启用,无容器下调至文件/内存即可绕开。

## 侦查 C(✅ 已返回):workflow 图引擎、远端 agent/SSH、HTTP 表面分级

### workflow 图引擎(11 个 `workflow::*` 工具)

- `graph/`+`nodes/`(catalog/comfy-schema/kind/registry)+`run-progress`:纯函数,无 DB/Redis/网络 → ✅ 可迁。
- `WorkflowRunnerService`(`@Injectable`):构造注入 `AgentRunner/ToolRegistry/ToolExecutor/@Inject('ConversationMemory')/@Inject('SessionStore')/@Optional(PluginHubService)/@Optional(PrismaService)`。**服务类本身是普通类(装饰器仅 DI 标记),可手动 `new` 装配**。
- `execute-graph.ts`:`ExecuteGraphInput` 只注入 agentRunner/memory/tools/toolExecutor/onProgress,无 Prisma/Redis。
- `workflow-worker.module.ts`:已有「无 HTTP/WS 的轻量 Nest 上下文」自举模板(`NestFactory.createApplicationContext()`,不 listen)。
- 执行机制两条路径:inline(`WORKFLOW_INLINE=1`/`VITEST=true`,父进程跑,不 spawn worker)/ per-run worker(`spawn` + systemd/cgroup,Linux)。
- **结论:可迁移(需组合装配)**。手动 `new WorkflowRunnerService(...)` + `WORKFLOW_INLINE=1`(Windows 无 systemd,避免 spawn worker);`WorkflowTemplateService` `@Optional(Prisma)` 有 `MemTemplate` 内存兜底。
- 工具分级:`workflow::list_nodes/get_node_info/validate/build_link` 纯函数无服务依赖;`save_template/list_templates/get_template/update_template/patch_template` 依赖 `templates`;`run/fill_run` 依赖 `runner`+`sessions`。
- ⚠️ stdin-server 当前**未注册** `registerWorkflowTools()`,需补。

### 远端 agent / SSH

- **`cmd::subagent`(subagent.tool.ts)**:`SubagentToolDeps = { runner, tools, pluginHub, settings, userId?, sessionId?, resources? }`。无 DB/Redis/HITL 回调需求;`BackgroundStore` 进程内内存 Map。**全部依赖可无 Nest/无 DB 组装。✅ 可迁(stdio 当前未注册 `registerSubagentTool()`)**。
- Go agent **worker(stdio)**:`ssh-remote.service.spawnLocal()` = `spawn(bin, ['--workspace',...])` → `new RemoteRpcClient(child.stdin, child.stdout, token)` 纯 stdio 帧 RPC,无需 WS/HTTP。native `main.go` `serveToolAgent()` `dialWS==""` 走 `serveStdio(os.Stdin)`。**✅ 可迁**(需 `WAW_REMOTE_AGENT_BIN` Go binary 存在)。
- `RemoteAgentHub`/`RemoteAgentTokenService`/`remote-rpc.client`:纯内存/stdin 管道,无 DB/Redis → ✅ 可迁。
- `RemoteTargetsStore`:`@Optional(Prisma)` 但 `usePrisma = Boolean(prisma) && !REMOTE_TARGETS_PATH` → 无 DB 走 `REMOTE_TARGETS_PATH` JSON 文件 → ⚠️ 需降级(JSON 文件)。
- `SshRemoteService`:子进程 spawn/ssh/scp,需 Go binary → ⚠️ 需降级(`WAW_REMOTE_AGENT_BIN`)。
- **Go `--daemon` + `remote_agent_daemon` 工具:✅ 已迁(2026-10-27 更新)**——原判断「daemon 硬性依赖 `--dial-ws` 逆连」已不成立:Go 侧新增 `--dial-http`(`http_transport.go`,register/poll/reply 长轮询),TUI host 提供对应 `/remote/agents/*` 路由,`remote` 模块持有 `misc::remote_agent_daemon`,daemon 与 worker 共用同一传输抽象。stdio 子进程仍可用 worker 模式拉起 Go agent。

### HTTP/WS 对外表面(api/)

- **controller 层全部是纯 HTTP 薄层**(业务已下沉到 business):`workflows/tools/agents/remote-targets/remote-agents/settings/workspaces/sessions/llm-hub/plugin-hub.controller` 均委托 business 服务。**不迁移(架构取舍)**——无 HTTP 表面就不需要 controller;business 逻辑已可复用。
- `agent.gateway.ts`(WS 聊天表面):非薄层,处理 run/interrupt/disconnect/sync/resume/hitl_response + memory 回喂/checkpoint/压缩/goal。底层全委托 business。**架构性取舍:完整 WS 编排不迁移**;`cli/stdin-server` 已用 stdio JSON-RPC 桥接最小 run/HITL 路径。已剥离可复用纯模块:`api/run-stream-effects.ts`、`api/apply-plan-control.ts`、`api/token-coalesce.ts`。
- `JwtAuthGuard/FastifyAdapter/WsAdapter/AllExceptionsFilter/main.ts`:`HTTP 专属,不迁移`。`db/prisma.service.ts`:`不迁移`(无 DB 时 InMemory/文件兜底)。

### C 域迁移分级汇总

- ✅ 可迁移(需装配):workflow 图引擎(11 工具,`WORKFLOW_INLINE=1`)、`cmd::subagent`、remote stdio worker/`RemoteTargetsStore`(JSON 文件)/`RemoteAgentHub`/`RemoteAgentTokenService`、Go `--daemon`+`remote_agent_daemon`(`--dial-http` 长轮询,TUI host 已提供)。
- ⚠️ 需降级:`SshRemoteService`(需 `WAW_REMOTE_AGENT_BIN`)、`RemoteTargetsStore`(JSON 文件)、Windows 沙箱(`degraded`)。
- ❌ 架构性取舍(不迁):HTTP/WS controller 层、`agent.gateway` 完整 WS 编排、`JwtAuthGuard`/Fastify/WsAdapter、`db/prisma.service`。

---

## 综合迁移清单(三侦查已齐,2026-09-03)

### 原则

- **子进程是唯一工具源**:在 stdin-server 侧 `registerBuiltinTools` 补注册工具 = 工具面完成迁移(LLM 已拿 `toOpenAiTools` 全量)。
- **能 no-Nest/no-DB 组装的都迁移**;强依赖 PG/Redis/网络的**降级为文件/内存/catch**;HTTP/WS 表面**不迁**(体积大且嵌入侧无此表面)。

### 迁移执行顺序(依赖耦合递增)

1. **settings 域**(A):stdin-server 构造 `new WorkspaceSettingsService()`(文件回退)→ `registerBuiltinTools(registry, settings)`;`resolveRunParams` 补 `userId`/`sessionId`/`toolSurface`/`writableRoots` 进 `ToolContext`。解锁 `fs::*`/`workspace::switch`/`tool-management`/`sandbox::envd`/`session::set_title`。read_image/e2b 网络降级(catch)。
2. **memory 域**(B):`InMemorySessionStore` + `InMemoryConversationMemory` 替 Prisma 实现;`session::set_title`/`search_context` 注册(降级 memory-only 检索)。`mem::*` 已注册不动。
3. **插件/MCP 域**(B):`new PluginHubService(toolRegistry)` → `registerAgentTools(registry, hub)`。install/search/激活需出网,npm-search/install catch 降级;load_tools 需 `ctx.toolSurface`。
4. **LLM Hub 域**(B):本期用 `llm-from-env` 已够;如需管理面再 `new LlmHubService(agentCfg)`(文件模式)。可选。
5. **workflow 域**(C):`new WorkflowRunnerService(agentRunner, registry, executor, memory, sessions)` + `new WorkflowTemplateService()` → `registerWorkflowTools(registry, { runner, templates, sessions })`;`WORKFLOW_INLINE=1`。`workflow::*` 11 工具注册。
6. **subagent 域**(C):`registerSubagentTool(registry, { runner, tools, pluginHub, settings, userId, sessionId })`。
7. **remote 域**(C,不迁 daemon):`SshRemoteService` 需 Go binary;本期注入 `RemoteAgentHub`+`RemoteTargetsStore`(JSON 文件)+`RemoteAgentTokenService`,worker 模式;`remote_agent_daemon` 工具**不注册**(需 WS)。

### 收尾

- 验证:AgentRunner 组装错误(缺依赖)会在 run 时暴露;编译门用 `npx tsc -p tsconfig.json` 重建 dist + vscode `typecheck-client`/`valid-layers-check` + `cli/*.test.ts` 探针。
- 每步回归:确保 misc::echo 循环/abort/多轮 history/StubLlm 降级/真实 LLM 不回归。

> 已汇总三侦查(A/B/C)结论。下一步:落盘正式迁移计划文档,按序实施。
