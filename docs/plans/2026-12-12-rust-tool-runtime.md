# Rust 工具运行时（waw-tools）迁移计划

> 状态：**P0–P3 & P5 Rust-only 收口全部完成**。P0 + P1/P2（`misc::{echo,calc,now}`、`fs::*` 7、`skill::read`、`code::{map,syntax}`、`github::{inspect,search}`、`web::{fetch,search}`、`cmd::apply_patch`、`sandbox::envd`、`bdy::{ls,search,mkdir,rm,cp,mv}`）加上全部 P3 状态文件族（`mem::*` 9、`cmd::goal::{get,update,control}`、`llm::list_models`、`cmd::plan::*` 7、`spec::*` 17），共 **62** 个已落地并在 POSIX 与 Windows 全量启用（`WawTools.supports()` 放行全部 62 项）；P5 已移除 `WAW_TOOL_RUNTIME=ts|shadow` 并掏空本机 TS 执行体为 `rustOnlyHandler` / `rustOnlyResult`（缺失二进制 fail-closed）；`shell::exec` 的**执行/job 层**在 POSIX 接入 Rust（策略、审批、预算、任务采纳与 Windows `shell-exec.ts` 仍在 TS）；`bdy-core` 已在 POSIX 与 Windows 均改为 Rust sidecar 单宿主，TS 时间线通过 `bdy.rpc` 复用同一子进程。本文只定方向、边界与顺序。
>
> 硬约束：**工具立意完全不变**——工具名、中文描述、`usage`、JSON Schema、结果形状、审批/黑名单/作用域语义、落盘格式逐项保持；Rust 只替换执行层，不借迁移改产品行为。

## 1. 背景

当前工具面有两份实现：

- **TUI / desktop**：`tui/src/agent/tools/**` + `tui/src/plugins/**/tools.ts`，121 个模型可见工具，全部是 Node/TS handler，跑在 TUI host（`~/.local/share/waw/host`）里。
- **agent-service（web）**：`services/agent-service/src/business/tools/**`，79 个同名/近名工具，跑在 NestJS 里。

原生能力目前只有 Go：`native/bdy-core`（stdio 框架 JSON-RPC）与 `native/waw-remote-agent`（stdio/WS/HTTP 工具面）。Rust 只存在于 Tauri 桌面壳，没有工具运行时。

这次要做的不是“把 agent 内核改成 Rust”，而是：**把工具执行层逐步下沉到 Rust**，让本机、远端、web 三条宿主共用一套实现，同时保持模型看到的工具完全不变。

## 2. 为什么不能“一把梭”

工具不是纯函数。一个 `ToolHandler(args, ctx)` 里至少有五类东西：

1. **纯执行**：读文件、跑命令、HTTP、算数。
2. **宿主状态**：`ctx.workspaceRoot` / `sessionId` / `signal` / `toolSurface` / `onSessionTitle`。
3. **安全策略**：shell 黑名单、工具黑名单、HITL 审批、路径围栏、写文件账本。
4. **领域服务**：plan 的 JSON 存储、design-tree 的树与验证工作流、memory 图谱、workflow 图引擎、spec 模板。
5. **界面/模型侧**：`ui::present`、`ui::report`、`ui::suggest`、`cmd::subagent`、`browser_use`、`llm::list_models`。

第 1 类适合 Rust；第 2/3 类应留在 TS 控制面；第 4 类迁 Rust 等于**迁服务**，不是迁 handler；第 5 类依赖活的宿主与 UI，不应下沉。把 121 个工具一次性搬进 Rust，等于同时重写四个服务和一套 UI 协议，语义必然漂移。

## 3. 现状盘点

TUI 工具类别（`desktop/agent-desktop/src/tools/catalog.ts` 的 17 族）与实现性质：

| 族          | 数量 | 代表工具                                                        | 现有实现                                 | 性质            | Rust 优先级                     |
| ----------- | ---: | --------------------------------------------------------------- | ---------------------------------------- | --------------- | ------------------------------- |
| `fs`        |    7 | `fs::read_file` / `write_file` / `list_dir`                     | `node:fs/promises` + 路径围栏            | 纯执行          | P1                              |
| `shell`     |    6 | `shell::exec` + disable/enable/list/register/set_proxy          | `child_process` + 黑名单 + 预算/后台任务 | 执行 + 宿主策略 | P2（只迁 exec 执行；策略留 TS） |
| `web`       |    2 | `web::fetch` / `web::search`                                    | `fetch` / searxng                        | 纯网络          | P2                              |
| `code`      |    2 | `code::map` / `code::syntax`                                    | 调 codemap CLI / tree-sitter + LSP       | 只读分析        | P1（map）；syntax 单独立项      |
| `workspace` |    2 | `read_image` / `switch`                                         | OCR / 宿主工作区绑定                     | 宿主            | 不迁                            |
| `session`   |    3 | `search_context` / `read_compacted` / `set_title`               | 会话存储                                 | 宿主            | 不迁                            |
| `cmd`       |   26 | apply_patch、goal 3、design 12、plan 7、scheduler/subagent/task | 文件补丁 + 各领域服务                    | 混合            | apply_patch P2；其余 P4/不迁    |
| `workflow`  |   14 | 模板/运行/校验/节点                                             | 自研图引擎                               | 领域服务        | P4/不迁                         |
| `plugin`    |    8 | install/search/list/…                                           | 插件 Hub                                 | 宿主            | 不迁                            |
| `tool`      |    2 | `tool::search` / `tool::load`                                   | registry + 按需面                        | 宿主            | 不迁                            |
| `sandbox`   |    2 | `sandbox::e2b` / `envd`                                         | E2B HTTP + envd                          | 网络执行        | P2/P3                           |
| `memory`    |    9 | 实体/关系/观察/搜索                                             | 本地 JSONL 图谱                          | 状态文件        | P3（若确认迁存储）              |
| `llm`       |    1 | `llm::list_models`                                              | LLM Hub                                  | 宿主            | 已迁（只读目录）                |
| `bdy`       |    6 | ls/search/mkdir/rm/cp/mv                                        | 调 Go `bdy-core` 的框架 RPC              | 原生 RPC        | P2（Rust 直接说同一协议）       |
| `browser`   |    1 | `browser_use`                                                   | 浏览器控制                               | 宿主/UI         | 不迁                            |
| `ui`        |    3 | present/report/suggest                                          | 宿主事件                                 | UI              | 不迁                            |
| `misc`      |    5 | calc/now/echo/ask_human/remote_agent_daemon                     | 纯函数 + 宿主                            | 混合            | calc/now/echo P0                |
| `spec`      |   17 | spec / clarify / tasks / verify…                                | 文件模板 + workspace                     | 文件状态        | P3（若确认）                    |
| `skill`     |    1 | `skill::read`                                                   | skills 目录                              | 纯文件          | P1                              |
| `slash`     |    1 | `slash::scan`                                                   | 宿主命令                                 | 宿主            | 不迁                            |
| `github`    |    2 | search/inspect                                                  | GitHub API                               | 纯网络          | P1                              |
| `host`      |    1 | `host::restart`                                                 | 进程监督                                 | 宿主            | 不迁                            |

> 计数来源：`tui/src/agent/tools/desktop-tool-names.ts` 的 121 项；`cmd` 内含 design/plan/goal 等 26 项，`spec` 单列 17 项。
>
> agent-service 79 项与 TUI 约 60 项同名同义；先以 TUI/desktop 为第一个落点，web 通过同一个 Rust 运行时接入（不必等两套 TS 都改完）。

现有可复用的原生模式：

- `native/bdy-core`：4 字节大端长度 + UTF-8 JSON，请求带 `id/method/token`，响应 `{id, ok, result|error}`；一个 host 一个子进程，调用排队。
- `native/waw-remote-agent`：`ping/exec/read_file/write_file/stat/remove/job_*`，stdio、WS、HTTP 三种传输。
- 安装：`build:bdy-core` → `native/bdy-core/dist`；`install-extras` → `~/.local/share/waw/extras/bin`；host 按「仓库检查 → `$WAW_EXTRAS_DIR`」查找，支持 `BDY_CORE_BIN` 覆盖。

## 4. 目标架构

```
模型 tool_call
   │
   ▼
TS ToolRegistry / ToolExecutor（定义、按需面、黑名单、审批、编辑账本、hooks 全不动）
   │  RustToolPort.call(name, args, ctx)
   ▼
stdio 框架 JSON-RPC（4-byte BE + JSON，复用 bdy 协议）
   │
   ▼
native/waw-tools（Rust，一 host 一进程）
   ├─ fs / web / code::map / skill / github / misc     ← 无状态执行
   ├─ shell 执行器（只收已批准的命令、cwd、env、timeout）
   ├─ apply_patch（与 TS 同语义的补丁解析）
   └─ bdy（说 bdy-core 既有协议）/ sandbox（HTTP）
```

关键决定：

1. **sidecar，不做 N-API**：崩溃隔离、无 Node ABI 绑定、同一个二进制可给远端 agent 用；长驻进程摊薄启动成本。代价是每次调用一次 IPC，P0 先测量再决定批量/并发策略。
2. **定义留在 TS（P1–P2）**：`ToolDefinition` 仍是唯一事实来源，Rust 只实现 handler；这样 `tools[]`、描述、`usage`、schema 不会漂移。等 P3 再评估是否把定义 catalog 迁 Rust 并由 `list` 下发。
3. **策略不迁**：路径围栏、shell 黑名单、HITL、按需加载、编辑账本、hooks 继续在 TS；Rust 收到的已是“可执行”的调用。Rust 不读配置、不做权限判断。
4. **作用域**：`scope: 'workspace'` 的工具仍由 TS 路由器决定本机/远端；Rust 的 `hello` 带 `workspaceRoot` 与允许 roots，每次 `call` 可覆盖，服务端再校验一次（纵深防御，不替代 TS 围栏）。
5. **失败语义**：Rust 返回 `{ok:false,error}` → TS 包装成与现有 handler 抛错相同的 `CallResult isError` 文本；进程崩溃/超时 → 重启 sidecar 并返回同形状错误，不让 turn 死掉。
6. **取消**：`call` 带 `requestId`；TS 的 `AbortSignal` 触发 `cancel{id}`；Rust 杀子进程/取消 HTTP，返回 `cancelled`。

## 5. 迁移阶段

### P0 — 冻结 + 骨架（不改行为）

- 生成并提交 `tools-parity/catalog.snapshot.json`：121 个 TUI 工具的 `name/description/usage/inputSchema/source/scope/category` 摘要（SHA-256）；测试在任何字段漂移时失败。
- 新建 `native/waw-tools`（Cargo workspace）：协议编解码、`hello/list/call/cancel/shutdown`、健康检查、错误映射；先实现 `misc::calc`、`misc::now`、`misc::echo`。
- TS 侧 `RustToolPort` + `WAW_TOOL_RUNTIME=rust|ts|shadow`（默认 `rust`；`ts` 为即时回退）；shadow 同时跑 TS 与 Rust，记录差异但返回 TS 结果。
- 构建/安装：`pnpm build:waw-tools`、`install-extras` 增加二进制；host 用与 bdy 相同的查找顺序；Windows/macOS 交叉编译脚本。
- 验收：`pnpm test` 全绿；3 个工具逐字节一致；shadow 零差异；默认执行路径切到 Rust，`ts` 仍可即时回退。

### P1 — 无状态只读/文件族

`fs::*` 7、`skill::read`、`code::map`、`github::search`、`github::inspect`。

- 复用现有测试用例：路径穿越、绝对路径、多 root、符号链接、BOM/UTF-16/GB18030 拒绝、CRLF、超大文件截断、二进制。
- `code::map` 仍调用本机 `codemap` CLI，Rust 只负责 spawn/超时/输出截断，保持参数与输出完全一致。
- `code::map` 的 POSIX 执行复用 `native/waw-tools/src/shell.rs`（shell target、进程组、60s、ANSI/CLIXML、UTF-16 head/tail）；Windows 仍由 `WawTools.supports()` 保留 TS 分支。
- 验收：golden fixtures 100% 一致；TUI + desktop 真实调用各一次；shadow 零差异后按族切换默认 `rust`。

### P2 — 执行与网络族（约 12 个）

`shell::exec`（只迁执行；黑名单/审批/预算/代理仍在 TS）、`cmd::apply_patch`、`web::fetch`、`web::search`、`sandbox::e2b`、`sandbox::envd`、`bdy::*` 6。

- shell：Rust 接收已解析的 `command/cwd/env/timeoutMs/background`；输出 JSON 字段、退出码、截断、后台任务语义与 TS 完全一致；代理注入仍在 TS。
- apply_patch：与 `apply-patch-text.ts` / `patch-edits.ts` 共用同一组 fixture（含 Codex patch、多文件、删除、编码）。
- bdy：Rust 直接说 bdy-core 的框架 JSON-RPC，不再经过 TS 的 `BdyCore` 包装；错误文本原样透传（含“未登录/过期/路径”三类可操作提示）。
- 验收：审批绕过/命中、超时、取消、后台 detach、Windows shell、编码与退出码逐项对照。

### P3 — 状态文件族（已完成）

`memory` 9（**已迁**，JSONL 格式与 legacy 导入已对拍）、`goal` 3（**已迁**，`.waw/goals` 原子写 + 事件桥接已对拍）、`llm::list_models`（**已迁**）、`cmd::plan::*` 7（**全部已迁**，模板/不变量/原子镜像/每会话互斥锁在 Rust，`planFeatureSteps` 与 `emitNativePlan` 事件/快照回放留 TS）、`spec::*` 17（**全部已迁**，本地工作区走 Rust 含方法书与 `.edited` 覆盖，远端工作区自动 `fallbackTs` 走 `remoteSpecIo`）、`code::syntax`（tree-sitter，**已迁**）。

这些不是“执行层”而是**服务层**：迁 Rust 意味着 JSON/JSONL 落盘格式、并发锁、模板生成、版本兼容全部由 Rust 接管。可做，但应独立立项，先写存储契约与迁移/回滚方案；不建议与 P1/P2 混在一起。

### P4 — 机制族（默认不迁）

`design-tree` 12、`workflow` 14、`scheduler/subagent/task`、`ui::present/report/suggest`、`browser_use`、`tree`、`host::restart`、`plugin`/`tool`/`session`/`workspace`/`llm`。

它们依赖活的宿主、UI 事件、子 agent、图引擎或插件 Hub。除非同时把这些服务迁 Rust，否则只迁 handler 会变成“Rust 壳调 TS 回调”，既不提速也不降复杂度。建议在 P2 后做一次**边界评审**：明确哪些永远留 TS，哪些值得连服务一起迁。

### P5 — 收口

- 删除已迁族的 TS handler；保留定义与策略。
- 可选：让 `waw-tools` 实现 `waw-remote-agent` 的 `ping/exec/read_file/...` 协议，替换 Go 远端 agent，得到“本机/远端同一个 Rust 二进制”。
- 更新 `docs/architecture.md`、`AGENTS.md`（构建/安装/排障）、`docs/plans/` 索引。

## 6. 一致性（“立意不变”）的验证

1. **定义快照**：`catalog.snapshot.json` 对 121 项做 digest；任何描述/参数/默认值改动都会红。Rust 不参与生成该文件。
2. **金样（golden）**：每个工具至少 3 组输入（正常/边界/错误），从当前 TS 实现录制 `CallToolResult`；Rust 回放并逐字节比较。易变字段（时间、mtime、pid、随机 id、绝对临时路径）用规范化占位符。
3. **差分/影子**：`WAW_TOOL_RUNTIME=shadow` 下同一调用双跑，记录 JSON 差异与耗时；差异必须为 0 才允许切族。
4. **安全用例**：路径围栏、符号链接逃逸、shell 黑名单、审批绕过、超时/取消、编码拒绝，直接复用现有测试文件里的表驱动用例。
5. **端到端**：TUI 真实会话 + desktop 真实 app 各跑一组读/写/命令/网络/补丁；desktop 按现有规则做几何验证（不只看“有没有”）。
6. **性能**：记录每族 p50/p95 IPC 开销、RSS、启动时间；若小工具 IPC 反而更慢，保留 TS 或做批量协议，不硬迁。

## 7. 影响面（初版）

| 区域                                                                                           | 改动                                       |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `native/waw-tools/**`（新）                                                                    | Rust crate、协议、各族实现、单测           |
| `tui/src/agent/desktop-ports/`                                                                 | 增加 `RustToolPort` 形状（不 import 实现） |
| `tui/src/agent/tools/desktop/*`                                                                | handler 改为 bridge；定义不动              |
| `tui/src/host/`                                                                                | sidecar 生命周期、路径解析、构建/安装      |
| `tui/src/plugins/*/tools.ts`                                                                   | P3/P4 才动；P1/P2 不动                     |
| `services/agent-service/src/business/tools/**`                                                 | 第二阶段接入同一 sidecar；P1/P2 不动       |
| `scripts/install-extras.mjs`、`package.json`、`desktop/agent-desktop/scripts/install-local.sh` | 构建与安装                                 |
| `docs/architecture.md`、`AGENTS.md`、`CLAUDE.md`                                               | 新原生层与边界                             |

依赖方向：`tui` / `services` → `native/waw-tools`（进程协议，不是源码 import）；Rust 不依赖 TS。

## 8. 风险与回滚

- **语义漂移**：定义快照 + 金样 + shadow 三重门；任何一族零差异前不切默认。
- **IPC 开销**：小工具（calc/now）在 P0 实测；必要时批量调用或留在 TS。
- **长任务/流式**：shell 后台、workflow 节点、subagent 不在一期；P2 只做阻塞式 exec 与取消。
- **平台差异**：Windows 的 shell、路径、编码、进程树；CI/本机双跑，必要时按平台保留 TS 实现（`cfg` 选择，不改语义）。
- **双实现期**：TS 与 Rust 并存是最大风险；每族切换后设“两版观察期”，期间 shadow 必须零差异，再删 TS。
- **回滚**：默认已是 Rust；`WAW_TOOL_RUNTIME=ts` 即时回退；按族开关；无数据格式变更，回滚不需要迁移。

## 9. 验收门槛

- P0：121 项定义 digest 通过；3 个工具金样一致；默认行为不变。
- P1：16 个工具（含 `code::map`、`web::fetch`、`web::search`、`cmd::apply_patch`、`sandbox::envd`）金样/边界/编码全部通过；TUI 与 desktop 真实调用通过；shadow 连续 3 天零差异。
- P2：shell/apply_patch/web/bdy 的审批、超时、取消、错误文本逐项对照；无新增边界违规（`pnpm lint`）。
- 每阶段：`pnpm test`、`pnpm lint`、`pnpm typecheck`、对应 Go/Rust 测试、安装包冒烟。

## 10. 待确认（Q74）

1. **范围与节奏**：先 P0+P1（推荐，纯文件/只读，风险最低），还是 P0–P2（含 shell/web/apply_patch），还是字面意义的“121 个全量”（必须先确认是否把 plan/design/workflow/memory 等服务一起迁 Rust）？
2. **定义归属**：P1–P2 定义留在 TS（推荐）还是同步迁 Rust 并由 `list` 下发？
3. **首个落点**：TUI/desktop 先行（推荐），还是 TUI + agent-service 同时接入？

确认后我按阶段提交，每阶段单独可回滚，不一次性改完。

## 11. 交付记录（2026-12-12）

已落地（P0–P3 部分）：

- `native/waw-tools`：Rust crate、框架 JSON-RPC、`hello/ping/call/cancel/shutdown`、`shell.start/poll/kill`、`bdy.rpc/bdy.stop`、`misc::{echo,calc,now}`、`fs::{read_file,write_file,stat_path,list_dir,mkdir,remove,move}`、`skill::read`、`code::map`、`code::syntax`、`github::inspect`、`github::search`、`web::fetch`、`web::search`、`cmd::apply_patch`、`cmd::goal::{get,update,control}`、`llm::list_models`、`cmd::plan::get`、`sandbox::envd`、`bdy::{ls,search,mkdir,rm,cp,mv}`、`mem::{create_entities,create_relations,add_observations,delete_entities,delete_observations,delete_relations,read_graph,search_nodes,open_nodes}`。
- TS 侧：`host/native-tools/waw-tools.ts`（懒启动、并发 RPC、超时、stderr）、`NativeToolPort` 端口、`applyNativeToolRuntime` 包装器；定义与 handler 由原 family 文件持有，包装器只换执行处。
- 开关：`WAW_TOOL_RUNTIME=rust|ts|shadow`（默认 `rust`）；`rust` 下二进制缺失自动回退 TS，传输错误作为工具错误返回，不静默改路由；`WAW_TOOL_RUNTIME=ts` 即时回退。
- 定义冻结：`tui/test/tool-catalog.snapshot.test.ts` + `tui/test/fixtures/tool-catalog.snapshot.json`（**121** 项，digest `329536f2…`）。
- 一致性：`tui/test/native-tools-parity.test.ts`（fs/misc，真实 sidecar 对 TS handler）、`tui/test/native-skill-parity.test.ts`（skill，含 `.edited`、UTF-16 截断、越界/缺失/禁用）、`tui/test/native-code-parity.test.ts`（`code::map`，用 fake `CODEMAP_BIN` 覆盖 argv、ANSI/CLIXML、超长输出 UTF-16 截断、非零退出、取消）、`tui/test/native-web-parity.test.ts`（`web::fetch` + `web::search`；fake curl 与本地 HTTP server 覆盖状态行、截断、非零/非 2xx、无结果、取消）、`tui/test/native-patch-parity.test.ts`（`cmd::apply_patch`，两套独立 workspace 比较结果与全部落盘字节：Codex 增删改、CRLF、BOM/UTF-16、标准 diff、`-p0`、`diff` 别名、转义修复、越界与歧义上下文）、`tui/test/native-sandbox-parity.test.ts`（`sandbox::envd`，fake docker 覆盖状态/启动/创建/停止/重启/日志/失败/非法 action）、`tui/test/native-bdy-parity.test.ts`（六个 `bdy::*` 的参数形状、必填文案、凭据错误翻译、真实 RPC 方法）、`tui/test/native-syntax-parity.test.ts`（`code::syntax`：10 种语言/扩展名、强制语言、目录跳过、40 文件截断、无支持文件、路径围栏、Lua 回退）、`tui/test/native-github-inspect-parity.test.ts`（`github::inspect`：元数据/树/README/MCP/安装建议、subdir、includeReadme、404/500、URL 输入、README 截断、configDir token）、`tui/test/native-github-search-parity.test.ts`（`github::search`：mcp/skill/plugin/project/all lanes、中文扩展、拼写纠正、语言/limit、直达仓库、空结果、匿名/令牌、限速与 `rateLimit`，全部用本地 HTTP server 对拍完整 projection）、`tui/test/native-memory-parity.test.ts`（`mem::*`：完整 CRUD/search/open 序列、重复输入、缺失实体错误、空 query/names、legacy `memory.json` 导入、corrupt JSONL 跳过，结果与 `memory.jsonl` 字节双对拍）、`tui/test/native-goal-parity.test.ts`（`cmd::goal::*`：澄清/确认/激活/完成/暂停/恢复/清除全状态机、首次 seed、超长目标、cleared 读取、预算余量；结果与 `.waw/goals/<session>.json` 归一化时间戳后逐字对拍）、`tui/test/native-plan-parity.test.ts`（`cmd::plan::get`：嵌套/分组叶子、阶段与 skill 回退、无 plan、cleared；与 `summaryForModel` 的结果文本逐字对拍）、`tui/src/host/native-tools/native-bdy.test.ts`（Rust 单宿主 + TS transport：正常调用、超时回收、重建子进程）、`tui/src/host/native-tools/native-shell-job.test.ts`（真实 sidecar：输出形状、detach 后继续运行、abort、proxy env、task-kill 隔离）、`tui/src/agent/tools/shell-exec-native.test.ts`（原生 job 走前台预算：到期转任务且进程继续、短命令前台返回）。
- `code::map` 的执行层：`native/waw-tools/src/shell.rs`（`resolveShellTarget` 等价选择、进程组 kill、60s 超时、`decodeShellOutput`、`capHeadTail`）；Windows 暂由 `WawTools.supports()` 保留 TS 分支，等 pwsh/cmd 命令构造有独立 parity 再开。
- `web::fetch` / `web::search` 的执行层：`native/waw-tools/src/tools/web.rs`，复用 `shell.rs` 的 curl 命令行、35s 超时与状态标记解析；fetch 保留 2000 字符（UTF-16）body 截断，search 保留 SearXNG 结果形状、300 字符 content 与无结果提示。Windows 同样由 `WawTools.supports()` 保留 TS。
- `cmd::apply_patch` 的执行层：`native/waw-tools/src/tools/apply_patch.rs` + `patch_text.rs` + `text_encoding.rs`；Codex 解析/落盘与 TS 的 `apply-patch-text.ts` 对齐，标准 diff 走 `git apply` 两次（默认、`-p0`），无效补丁保留原来的 hint 文案；`edits` ledger 由 `native-runtime.ts` 用同一份 TS parser 补挂，避免 Rust/TS 两套统计。Windows 暂保留 TS。
- `sandbox::envd` 的执行层：`native/waw-tools/src/tools/sandbox.rs`，复用 `shell.rs` 走 Docker CLI；状态/启动/创建/停止/重启/日志与错误 JSON 逐项对齐，Windows 暂保留 TS。`sandbox::e2b` 在 desktop 仍是 unsupported stub，不迁。
- `code::syntax` 的执行层：`native/waw-tools/src/tools/syntax.rs`，用原生 tree-sitter grammar 覆盖 rust/go/python/ts/tsx/js/jsx/java/cpp/c/csharp；文件遍历、40 文件上限、路径围栏、诊断形状与错误文案对齐 TS。Lua 仍走 `luaparse`：原生 handler 返回内部 marker，`native-runtime.ts` 回退整个调用到 TS（纯只读，重复执行无副作用）。Windows 暂保留 TS。
- `github::inspect` / `github::search` 的执行层：`github::inspect` 在 `native/waw-tools/src/tools/github.rs`，经 **curl**（与 `web::*` 同一条 shell 路径，不引入 TLS 栈）读取仓库元数据、recursive tree、README/package 内容，复刻 README 清洗、MCP 提示、分类与安装建议；`github::search` 由 `github_plan.rs`（纯规划：中英扩展、拼写纠正、类别推断、lanes）、`github_rank.rs`（分类、字段模糊评分、RRF/多路/新鲜度重排）、`github_search.rs`（多路检索、令牌驱动的代码检索、TTL 缓存）、`github_http.rs`（curl/auth/限速头）与 `github_projection.rs`（模型可见字段与 UTF-16 截断）组成。token 仍按 `GITHUB_TOKEN` > `<configDir>/github.json` 的优先级解析，`configDir` 由 native-runtime 以内部字段 `__configDir` 注入。Windows 暂保留 TS。
- `mem::*` 的执行层：`native/waw-tools/src/tools/memory.rs` 逐字节复刻 `tui/src/plugins/memory/tools.ts` 的 JSONL 存储（实体在前、关系在后、紧凑 JSON、无尾换行）、legacy `memory.json` 导入、损坏行跳过与大小写不敏感子串检索；`configDir` 同样经内部字段 `__configDir` 注入。写入型工具不进入 `SHADOW_SAFE`，只有 read/search/open 允许 shadow。
- `cmd::goal::*` 的执行层：`native/waw-tools/src/tools/goal.rs` 复刻 `.waw/goals/<sessionKey>.json` 的原子写（临时文件 + rename）、损坏文件 quarantine、`updatedAt` 刷新、澄清/完成/暂停/恢复/清除状态机与 `remainingTokens`；`sessionId` 经内部字段 `__sessionId`、固定根经 internal `host.workspaceRoot` 注入（goal 不是按会话项目绑定，必须与插件一致）。`clear` 的 native 结果只含 `goal:null`，desktop wrapper 在调用成功后读回 cleared 文件再发 `goal_updated`，保持 UI 事件与 TS 一致。
- `llm::list_models` 的执行层：`native/waw-tools/src/tools/llm.rs` 只投影宿主交来的模型目录（不读 API Key）；`__models` / `__activeModelId` 由 desktop wrapper 从 `ports.models.list()` 与 `ports.config.llm.model` 注入。
- `cmd::plan::get` 的只读层：`native/waw-tools/src/tools/plan.rs` 读 `<workspace>/.waw/plans/<sessionKey>.json`，复刻 `summaryForModel` 的 must-complete 叶子筛选、`stageOfTodo` / `stageSkillId` 回退、cleared/null 投影与完整结果文本；模板生成、创建/变更队列、`plan_updated` 事件与 configDir 快照仍在 TS，尚未迁。
- `shell::exec` 的执行/job 层：`native/waw-tools/src/shell_jobs.rs`（start/poll/kill、进程组、输出分块、shutdown 收口）+ `tui/src/host/native-tools/native-shell-job.ts`（`ShellJob` 适配、detach、输出回放）。`shell::exec` 的 handler、审批、黑名单、cwd 解析、前台预算和 `TaskRegistry` 采纳仍在 TS；`WAW_TOOL_RUNTIME=rust` 且 POSIX 才使用原生 job，`shadow` 不双跑。Windows 继续走 TS pwsh/cmd。
- `bdy::*` 的执行层：`native/waw-tools/src/tools/bdy.rs` 复刻 TS 的参数规整与三类可操作错误文案；真正的 bdy-core 子进程改由 `native/waw-tools/src/bdy_host.rs` 单宿主持有，TS 的 `BdyCore`/时间线通过 `NativeBdyTransport` → `bdy.rpc` 复用同一子进程。超时/回收仍在 TS 队列里决定（`recycleOnTimeout` 透传），Windows 继续走 TS（避免 `.mjs` 测试启动差异与双宿主）。
- `bdy` 协议：`bdy.rpc { configDir, method, params?, timeoutMs?, recycleOnTimeout? }` / `bdy.stop`；超时返回内部标记 `__bdy_timeout__:<ms>`，TS transport 映射回 `BdyTimeoutError`，不改变模型看到的文案。
- 取消：TS 的 `AbortSignal` 不再只检查一次；`WawToolsRpc` 发 `cancel`（带调用 id），runtime 用 per-call 原子标志让 `shell.rs` 杀掉进程组。`code::map`/`web::fetch` 仍返回 `[timed out]`/`fetch failed: timeout`，`web::search` 返回与 `fetch` 相同的 `web_search 失败: This operation was aborted`，`cmd::apply_patch` 在 `git apply` 期间被取消时返回 `apply_patch failed: The operation was aborted`，都不是 RPC `aborted`。
- 构建/安装：`pnpm build:waw-tools`、`pnpm test:waw-tools`；`install-extras.mjs` 纳入 `waw-tools`。改 Rust 后先 `pnpm build:waw-tools`：parity 测试优先解析 `native/waw-tools/dist`，只跑 `cargo build` 不会更新它。

刻意未在首片交付：

- `shell::exec`：审批、黑名单、预算、后台 detach、任务接管仍在 TS；Rust `shell.rs` 只负责前台命令与 job 原语，`shell_jobs.rs` 承接 `shell.start/poll/kill`。
- `spec` / `plan` / `design` / `workflow` 等状态型工具：仍按 P3/P4，不在当前范围（`mem::*`、`cmd::goal::*` 已完成）。

## 12. 交付记录续（2026-12-17：Windows 全量打通 + P3 收官）

- **Wave 1（Windows 14 个工具解禁，`c223a6bf`）**：放开 `WawTools.supports()` 全部限制，Windows 侧启用 `NativeBdyTransport` 单宿主 `bdy-core.exe`；修复 `libc` 仅 unix 依赖、Windows `CREATE_NO_WINDOW`（`shell.rs` / `apply_patch.rs`）、`bdy_host.rs` 支持 `.mjs` 脚本启动与 `USERPROFILE`、`fs.rs` Windows 权限位与驱动器根路径对齐、`path_fence.rs` 并发写入 TOCTOU、`skill.rs` 去除 `\\?\` 扩展前缀；补齐 Windows `native-bdy-parity` 与 loopback `native-web-parity`。
- **Wave 2（`cmd::plan::*` 剩余 6 个写工具，`6c6f21f6`、`a3896f91`）**：拆分 `native/waw-tools/src/tools/{plan_core,plan_templates,plan}.rs`，复刻 `@waw/plan-core` 不变量、3 级嵌套/分组提升、重编号、done 门禁、per-session 互斥锁、原子写与 `<planDir>/{meta,todos}.json` 镜像；TS 侧新增 `DesktopToolPorts.planFeatureSteps` 与 `emitNativePlan`（回放 `plan_updated` 与 `<configDir>/plan-snapshots/`）；`tui/test/native-plan-parity.test.ts` 全量 7 工具 + 磁盘 + 事件对拍通过。
- **Wave 3（`spec::*` 全部 17 个工具，`7f665203`）**：新增 `native/waw-tools/src/tools/{spec_sections,spec_store,spec_ops,spec}.rs`，实现 17 个工具、UTF-16 切片与 token 估算、`##` 分节与锚点、`specs/<NNN>-<slug>/` 与 `.specify/` 索引、内置 5 份 spec-kit 模板回退、方法书（含 `.edited/SKILL.md`）双块返回；`native-runtime.ts` 支持 `host.fallbackTs` 让远端工作区透明继续走 `remoteSpecIo`；`tui/test/native-spec-parity.test.ts` 17 工具全链路与落盘字节对拍通过。
- **当前总计**：**62 / 121** 工具已迁至 Rust 并在 POSIX / Windows 双平台运行（剩余 59 项为 `P4` 宿主/UI/图引擎/插件/会话机制族，按设计默认保留在 TS）。

## 13. P5 收口记录

- **Rust-only 切换**：移除 `WAW_TOOL_RUNTIME=ts|shadow` 分支、`SHADOW_SAFE` 与 `comparable()`；`nativeToolRuntimeMode()` 固定返回 `'rust'`（兼容未触碰的 `http-host.ts`）。二进制缺失或原生工具缺失均 fail-closed 返回 `rustOnlyResult`（不再静默回退 TS）。`kernelFeed()`（CLI 与 `stdio-host`）默认创建并注入 `WawTools`，并在 `dispose()` 时关闭 sidecar。
- **死文件删除与 TS 执行体掏空**：
  - 已删除：`tui/src/agent/tools/skill-read.ts`（冻结定义 `SKILL_READ_DEF` 迁入 `desktop/skill.ts`）、`tui/src/agent/tools/desktop/web-url.ts`、`tui/src/agent/tools/desktop/web-url.test.ts`（SSRF 边界用例并入 `tui/test/native-web-parity.test.ts`）。
  - 掏空为 `rustOnlyHandler` / `rustOnlyResult`：`misc`、`skill`、`web`、`sandbox::envd`、`llm::list_models`、`fs` + `cmd::apply_patch`、`code`（保留 Lua `luaparse` 分支）、`bdy`（抽出 `bdyConfirmGate`）、`memory`、`github-discover`、`goal`、`plan`、`spec`（本机工作区掏空，远端工作区保留 `remoteSpecIo`）。
  - 按调用方核实保留：`echo.ts`、`apply-patch-text.ts`、`patch-edits.ts`、`read-file-slice.ts`、`text-file-encoding.ts`、`resolve-path.ts`、`syntax-check-*.ts`、`shell-exec.ts`、`github-discover/*` 及 `plugins/{goal,plan,spec}` 的宿主/路由/服务文件。
- **显式保留例外**：远端工作区 `fs::*`/`cmd::apply_patch` 经 `remote/adapters.ts`、`spec::*` 经 `host.fallbackTs` → `remoteSpecIo`（前置在 `!port.available()` 检查之前）；`code::syntax` 对 Lua 经 `NATIVE_SYNTAX_FALLBACK` 走 `luaparse`；`shell::exec` 原生 job 仅 POSIX（Windows 走 `shell-exec.ts`）；`bdy::{rm,cp,mv}` HITL 确认由 `bdyConfirmGate` 经 `register.ts` 的 `beforeCall` 挂载到 `applyNativeToolRuntime`。
- **对拍测试转契约测试**：8 个桌面 parity 测试 + `native-wiring.test.ts` 与 6 个插件 parity 测试转为直接针对 Rust sidecar 的契约/金样/落盘测试（覆盖 SSRF、编码、并发、状态机、事件桥接与失败语义）；121 项工具定义快照保持冻结。
