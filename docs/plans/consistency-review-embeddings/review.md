# 功能模块一致性审查(第二次)

> 目标:原项目(webui-agent-workspace, `@waw/agent-service`)与嵌入 vscode 版(desktop/vscode,+ services/agent-service 子进程)的功能模块一致性对比。
> 背景:上次审查时 UI 还是纯内存 mock 数据(`WebAgentMockDataStore`),本次在「三端共享配置」真实业务线落地后(UI store → 配置文件 → spawn env → 子进程真实 LLM)重新审查。
> 方法:两路并行 Explore 代理盘点(原项目 agent-service 全 9 域 / 嵌入侧全文件),关键差异点逐一源码核实,合并为一致性矩阵。只读勘查,未改任何文件。

---

## 0. 总览

| 维度 | 原项目 agent-service | 嵌入 vscode 版 | 结论 |
|---|---|---|---|
| 工具注册名 | **60**(business/tools/ 内置 + agent) | 平台侧 19 + 子进程侧 17 | 嵌入侧子集(34%) |
| 事件 AgentStreamEvent | **22** | 8(经 webAgent.ts 映射进 vscode Chat 协议) | 子集(36%) |
| 控制消息 AgentControlMessage | **10** | 3(协议方法 run/abort/ping) | 子集(30%) |
| HTTP/WS 对外表面 | **11** HTTP 控制器 + /agent WS + /remote-agent | **无**(仅 stdio JSON-RPC, 3 方法) | 子集(0%) |
| LLM 接入 | LlmHubService(provider/model CRUD + 降级 StubLlm + OCR 绑定) | env `WAW_LLM_*` → llm-from-env(有 key 真实/无 key 降级 StubLlm) | **对齐**(机制不同) |
| UI 配置/模型管理 | 前端 dashboard + llm-hub/settings API | AI Customizations(Web Agent)区:WebAgentFileDataStore → 配置文件 | **对齐**(数据面真实化) |
| 会话记忆 | L1 内存 / L2 Redis / PG 多级 + checkpoint | 内存 sessionHistory Map(每 chatURI 文本历史, 进程级) | **缩减** |
| 插件 / MCP | plugin-hub(bootstrap/slots/classify/MCP connect) | **无** | 缺失 |
| workflow 图引擎 | 图 validate/layers/patch/fill/run 全套 + per-run worker | **无** | 缺失 |
| 远端 agent / SSH | remote-agent hub + RPC + SSH + remote-targets | **无** | 缺失 |
| HITL | 3 门(shell/workspace/plan) + ask_human 中央拦截 + planApproved | **无**(webAgent.ts 不映射 onHtl / 审批事件) | 缺失 |

统计:原项目 src 173 个 TS 模块(核心能力 ~60);嵌入侧新增/迁移文件集中在 `platform/webAgent` + `workbench/contrib/webAgent` + `services/agent-service/src/cli`。整体对齐度:核心闭环(工具族核心 / LLM / UI 数据面 / 事件映射)对齐;外围域(插件 / 工作流 / 会话持久 / 远端 / HITL / HTTP 表面)未迁移。

---

## 1. 工具族对比

### 1.1 原项目 business/tools/ 工具注册 60 个(按族)

| 族 | 工具注册名 | 说明 | 嵌入侧状态 |
|---|---|---|---|
| 基础 | misc::echo / calc / now | 回声 / 四则 / 时间 | ✅ 已迁移(miscTools) |
| 网络 | web::fetch / web::search | curl 拉取 / searxng | ✅ 已迁移(webTools) |
| Shell | shell::exec | 进程组隔离、黑名单→HITL、远端 RPC 优先 | ⚠️ 有默认 handler, 无黑名单/HITL/远端 |
| 工作区 | fs::read_file / write_file / stat_path | 多可写根 | ✅ 已迁移(node/fsWorkspaceTools) |
| 浏览器 | browser_use | browser-use CLI | ⚠️ 有注册, 未验证 pass-through |
| 人机 | misc::ask_human | HITL 中央拦截 | ⚠️ 注册未接 webAgent.ts HITL 映射 |
| 记忆 | mem::* 9 个 | 本地 KnowledgeGraphStore | ✅ 已迁移(memoryTools) |
| 计划 | cmd::plan::* 5 个 | planGate HITL | ⚠️ 嵌入侧无 HITL, 逻辑在 planGoalLogic |
| 目标 | cmd::goal::* 2 个 | SessionGoalService | ⚠️ 仅逻辑, 无 service |
| 工具管理 | shell::register/disable/enable/list | 动态造工具 | ❌ 未迁移 |
| 图像 | workspace::read_image | OCR | ❌ 未迁移 |
| 沙箱 | sandbox::e2b / sandbox::envd | E2B / docker envd | ❌ 未迁移 |
| 工作区 | workspace::switch | workspaceGate HITL | ❌ 未迁移 |
| 工作流 | workflow::* 11 个 | 图引擎 | ❌ 未迁移(无图引擎) |
| 子代理 | cmd::subagent | 隔离 AgentRunner | ❌ 未迁移 |
| 远端 | misc::remote_agent_daemon | hub RPC | ❌ 未迁移 |
| 会话 | session::set_title / search_context | 标题+检索 | ⚠️ 有注册但默认未接 → 「not configured」;嵌入侧无会话持久 |
| Shell 代理 | shell::set_proxy | cloudflared 代理 | ❌ 未迁移 |
| 插件 | plugin::* 6 个 | plugin-hub | ❌ 未迁移(无 hub) |
| 工具发现 | tool::search / tool::load | 广告解耦 | ❌ 未迁移 |
| 工作流会话集 | WORKFLOW_GRAPH_TOOL_NAMES | bound 隐藏 | ❌ 未迁移(无 bound) |

### 1.2 嵌入侧工具面
- 平台侧(`webAgentServerTools.ts` + node 组合):工具 id 19,含 misc 3 + web 2 + mem 9 + fs 3 + shell::exec 默认 handler + browser_use + misc::ask_human。**2 个已注册但默认不接线**(session::set_title / session::search_context → 视图显示「not configured」)。审批集 `WEBAGENT_CONFIRM_TOOLS = fs::write_file / fs::delete_file / session::set_title / misc::ask_human`;writableRoots = workingDirectories[0]。
- 子进程侧(stdin-server 的 registerBuiltinTools):17 个注册名(misc 3 + web 2 + mem 9 + shell::exec + browser_use + ask_human)。无 settings(→ shell 默认策略),无 session 工具。

### 1.3 差异要点
1. **HITL 全部缺失**:3 门(shell/workspace/plan)+ ask_human 拦截在嵌入侧**未映射**到 vscode Chat 审批流(webAgent.ts 无 onHtl 相关事件映射)。审批集只是服务端记录,UI 层无对应审批 UI。
2. **shell-policy 未接入**:原项目 `evaluateShellCommand`(黑名单→HITL / 白名单拒绝 / allowCustomCwd)在嵌入侧**未实现**(二期),shell 命令默认执行,无安全门槛。
3. **远端优先未接**:原 shell::exec 远端 RPC 优先,嵌入侧无远端无 RPC。
4. **计划/目标仅逻辑**:planGoalLogic 是纯函数,无 planGate / 30s 自动同意 / goal 状态机;也不影响 run。
5. **工具管理/OCR/沙箱/图/子代理/远端/插件**均未迁移。

---

## 2. LLM 接入对比

| 点 | 原项目 | 嵌入侧 | 对齐 |
|---|---|---|---|
| 供应商/模型 CRUD | LlmHubService(file/Prisma repo) + bootstrap env seed | 配置文件 providers[]/models[](file) + UI Models 视图可改 + setModelEnabled | ✅ 机制不同, 数据面等价 |
| 模型选择 | activeProfile(activateModel) + getModelEntry(contextTokens) | UI defaultModel + spawn env WAW_LLM_MODEL | ⚠️ 嵌入侧 UI 模型 ≠ Chat 面板 webagent-default stub(不同源) |
| 降级 | 无 profile → StubLlm | 无 key → StubLlm | ✅ 语义一致 |
| wire 映射 | streamWithProfile(openai_chat/anthropic_messages/...) | llm-from-env streamWithProfile(同) | ✅ |
| reasoningEffort | resolveReasoningEffort | env WAW_LLM_REASONING__(未注入)(需二期) | ⚠️ 未接 |
| OCR 绑定 | ensureOcrBoundFromEnv | ❌ | 缺失 |
| 多 provider | 可多 provider 切换 | env 只注入 active profile(p1) | ⚠️ 收敛 |

**关键差异**:Chat 面板的模型选择器仍显示单一 `webagent-default` stub(webAgent.ts `WEBAGENT_MODEL_ID`),`changeModel` no-op;真实运行只用配置文件的 active profile。**UI Models 视图(配置文件,可改)与 Chat 面板 model 选择器(webagent-default,不可选)不同源**——用户改默认模型后需重启/新开对话才生效,且面板看不到 config 里的模型列表。

---

## 3. 事件 / 控制消息对比

### 3.1 AgentStreamEvent(22) vs 嵌入侧事件映射(8)

原项目共 22 种:token/thinking/tool_call/tool_result/human_in_the_loop/hitl_resolved/done/error/interrupted/memory_sync/history_page/goal_updated/plan_updated/goal_iteration/run_started/context_stats/run_timing/run_ended/queued/plugins_updated/session_updated/(error 计 1)。

嵌入侧 webAgent.ts 事件映射 8:`token`→ChatResponsePart+ChatDelta;`tool_call`→ChatToolCallStart;`tool_result`→ChatToolCallComplete;`interrupted`→ChatTurnCancelled;`error`→ChatError;`done`→ChatTurnComplete;`thinking`→no-op(不映射 ReasoningPart);其余(human_in_the_loop/hitl_resolved/memory_sync/goal_* /plan_*/run_started/context_stats/run_timing/run_ended/queued/plugins_updated/session_updated/history_page)未映射。

### 3.2 子进程 → vscode 协议
| vscode 协议方法 | 子进程方法 |
|---|---|
| run | run |
| abort | abort |
| — | ping |

协议方法 3(run/abort/ping)。ControlMessage 12/10 种(run/queue/interrupt/hitl_response/sync/resume/regenerate/goal_control/plan_control/...)未迁移。

---

## 4. UI 数据面对比(本次审查重点)

| 面 | 上次审查(切换前) | 本次审查(三端共享配置后) | 结论 |
|---|---|---|---|
| Settings 视图 | WebAgentMockDataStore(内存假数据) | WebAgentFileDataStore → 读/写 `{userDataPath}/webagent/config.json`(workdir/shellPolicy/defaultModel/autoApproveTools) | ✅ **真实化** |
| Models 视图 | Mock(DeepSeek+OpenAI+Local 假模型) | uiModelsFromConfig(this._config) → 配置文件 providers[]/models[](默认 DeepSeek p1/m1),setModelEnabled 写盘 | ✅ **真实化** |
| 模型选择 | — | UI 可改 defaultModel,但 Chat 面板 webagent-default stub 不变(不同源) | ⚠️ 待接 |
| 文件权威 | — | 启动读文件,onDidChange 只下发本进程改动;默认模板写一次不覆盖 | ✅ |

UI 两个视图零改动(仍由 `IWebAgentDataStore` 驱动),仅换实现类 = contribution 里 `new WebAgentFileDataStore(userDataProfilesService, fileService)`。`WebAgentMockDataStore` 仍在 `webAgentData.ts:104` 存在但废弃(死代码)。

---

## 5. 会话 / 记忆 / 持久化对比

| 面 | 原项目 | 嵌入侧 |
|---|---|---|
| 会话持久 | PrismaSessionStore + PG | ❌ 无(无 DB) |
| 消息记忆 | L1 内存 + L2 Redis(TTL 7d)+ 防抖 PG | ⚠️ 内存 sessionHistory Map(进程级, 每 chatURI 文本轮) |
| checkpoint | RunCheckpoint(status/partialAssistantText/pendingHitl) | ❌ 无 |
| resume/regenerate | 支持(trim-to-last-turn 等) | ⚠️ 仅 history 回喂, 无 resume 协议 |
| 标题/检索 | session::set_title + search_context(PG/L1 检索) | ⚠️ 工具注册但未接(no persistence → not configured) |
| 压缩 | 异步模型压缩 pendingTask | ❌ 无 |

getMessages 恒空(webAgent.ts `getMessages: async () => []`);history 靠 sendMessage 累积内存 Map,进程重启即失。

---

## 6. 后端业务域(全部未迁移)

| 域 | 原项目模块 | 嵌入侧 | 影响 |
|---|---|---|---|
| plugin-hub(MCP/skill/plugin) | bootstrap/slots/classify/MCP connect/tool 广告解耦 | ❌ 无 | 无 MCP 工具、无插件市场 |
| workflow 图引擎 | graph/layers/patch/fill/nodes/execute/runner | ❌ 无 | 无 Canvas 工作流 |
| 会话 memory 三级 | conversation-memory | ❌ 仅内存历史 | 无跨会话记忆 |
| remote hub/SSH | remote-agent | ❌ 无 | 无远端 agent |
| HITL | 3 门 + ask_human | ❌ 无 | 无审批流 |
| HTTP/WS | 11 controller + /agent WS | ❌ 无(stdin-server 仅 stdio) | 无 REST/WS 表面 |
| config(env/Nacos) | AgentConfig | env 注入 | ⚠️ 子集 |
| auth | jwt-auth.guard / ws-auth / access-token | ❌ 无(本地 vscode 会话, 无服务端鉴权) | 合理:客户端内场 |

---

## 7. 回归项确认(本次)

- misc::echo 工具循环 ✅(已验证)
- abort → interrupted ✅(已验证, 慢工具中止)
- 多轮 history ✅(已验证)
- StubLlm 降级 ✅(无 key → token 可见)
- 真实 LLM 组装 ✅(fake key + 不可达端口 → fetch failed 证明上游尝试)
- 配置文件闭环 ✅(UI 写 → 文件 → env → 子进程真实 LLM)

---

## 8. 对齐度小结

**对齐(核心闭环)**:
- 工具族核心:misc 3/web 2/mem 9/fs 3 ✅
- LLM 接入:streamWithProfile 真实/StubLlm 降级 ✅
- UI 数据面:配置文件真实化(三端共享)✅
- 事件映射 8(面板可见核心)✅
- 子进程协议(run/abort/ping)✅

**未对齐(外围域)**:
- HITL(3 门 + ask_human 映射)缺失
- shell-policy 安全门槛缺失(二期, 已有 planGoalLogic)
- 会话记忆持久化(session-history)缺失
- 模型选择不同源(UI config models vs Chat webagent-default stub)
- 插件/workflow/远端/HTTP 全部缺失

**对 P0 的建议**(优先级从高到低):
1. **Chat 面板模型选择器接入 config models**(模型选择器复用 `webagent-default` 单值 stub → provider.models 从 config[defaultModel] 读;changeModel → 更新 config。消除「UI 改模型 / 面板不生效」断点)
2. **shell-policy 轻量还原(** `WAW_SHELL_POLICY`/`WAW_WS_ROOT` → evaluateShellCommand 判定,shell::exec 网关)
3. 会话 history 持久化(内存 → JSONL 文件,如 knowledgeGraphStore 模式)
4. HITL 映射(shell/ask_human → vscode Chat 审批流)

---

*来源:Agent A(原项目全 9 域源码克隆)/ Agent B(嵌入侧全文件克隆)+ 关键点源码核实(webAgentFileDataStore / webAgent.ts / stdin-server.ts / webAgentData.ts)。只读勘查,未改文件。*

---

## 9. P0 完成情况（2026-09-03 增补，非勘查结论）

上表为 P0 建议的**落地记录**，逐项闭环：

| P0 | 状态 | 实现 |
|---|---|---|
| 1. 模型选择器接入 config models | ✅ | `webAgentConfig.ts` `toWebAgentLlmEnv(config, modelId?)` + `setWebAgentDefaultModel`；`webAgent.ts` 构造读 config models 填 `_models`、`changeModel` 写回 defaultModelId（冻结语义）。 |
| 2. shell-policy 轻量还原 | ✅ | `cli/shell-policy.ts`：`readShellPolicyFromEnv`（WAW_SHELL_POLICY/WAW_WS_ROOT）+ `evaluateChildShellCommand`（黑名单/cwd 落根/deny）+ `createPolicyShellExecHandler`。`stdin-server` 覆盖 shell::exec；`webAgentConfig.buildWebAgentChildEnv` 注入 WAW_SHELL_*。inc. 探针测试。 |
| 3. 会话 history 持久化 | ✅ | `webAgent/node/webAgentHistory.ts`（JSONL load/append/clear/chatKeyHash）；`webAgent.ts` sendMessage lazy-load + append historyTail + disposeChat clear；`getMessages` 从 `_sessionHistory` 构造简化 `Turn[]`。 |
| 4. HITL 映射 | ✅ | `shell-policy` 黑名单(ask)→`ShellApprovalRequiredPayload`→`detectToolApproval`→`human_in_the_loop`；`stdin-server` + `hitl_response` 帧+`onHtl` 挂起；`webAgentProcess` + `hitlResponse()`；`webAgent.ts` 映射 `pending_confirmation` + `respondToPermissionRequest` 回传。 |

验证门：vscode `typecheck-client` + `valid-layers-check` 全绿；agent-service `cli/` 探针 10 测试全绿；dist `npx tsc -p tsconfig.json` 重建（暂存基线错误与 P0 无关）；协议 smoke（ping/hitl_response/run）通过。
