# TUI 工具 Hub + 插件 Hub 设计（`@waw/tui`）

- 日期：2026-09-08
- 状态：已批准（用户选型「绑定机制核心闭环」，方案 A：TUI 内 fork 完整闭环，与全屏 alt-screen 重构为两个独立 spec）
- 影响面：`tui/` 包内（`tui/src/agent/` 扩展 + `tui/package.json` 依赖 + `docs/tui.md` 同步）；共享契约 `@waw/shared-types` 只读复用（不改）

## 背景与目标

TUI 现工具面最小（`composition.ts` 仅注册 `shell::exec` / `fs::read_file` / `fs::write_file` / `misc::echo` / `misc::ask_human`；`cmd::apply_patch` 已写未接线），且 fork 时明确剪除了 PluginHubService / 广告面（见 `executor.ts:2` 注释）。

本次按用户设定升级为 **web-agent 式工具 hub + 插件 hub**：内置工具直接可用，扩展工具（MCP stdio 插件）经 `tool::search → tool::load` **绑定**进本轮工具广告面后才可调用；支持会话级启用/禁用、插件生命周期与 MCP 配置导入。绑定语义与 web 平台 `RunToolSurface` 完全一致。

## ① 模块落位与依赖

```
tui/src/agent/
  mcp/                         # fork web services/agent-service/src/business/mcp/（零 Nest）
    mcp-client.ts              #   McpConnection：连→列工具→注册到 registry；剪：pino Logger→layerLogger 推导、
                               #   stripActionDescription→TUI action-description.ts
    register-mcp.ts            #   connectMcpServer / registerMcpServers（StdioClientTransport）；剪同上
  plugin-hub/                  # fork web business/plugin-hub/（普通类，无 Nest / 无 DB）
    plugin-hub.ts              #   PluginHubService 剪裁版：bootstrap / load / unload / reload /
                               #   ensureToolAvailable / ensurePluginLive / useCount+recordToolUse /
                               #   list / get / isLoaded / installLocalDir(cpSync) / importFromConfig /
                               #   retryFailedLoads / reapIdle / dispose
    plugin-runtime-lifecycle.ts#   原样 fork：IDLE_TTL/IDLE_CHECK 常量 + 进程生命周期检查函数
    plugin-hub-store.ts        #   固定文件模式：~/.waw/tui/plugins.json（剪 Prisma/usePrisma 分支，恒 false）
    plugin-load-slots.ts       #   原样 fork（load 槽 + useCount）
    plugin-ref-resolver.ts     #   剪 npm 搜索/网络解析，只留本地 ref 解析
    import/                    #   expand-env / normalize-mcp-entry / parse-claude-mcp /
                               #   parse-codex-mcp / parse-plugin-import（原样 fork）
  tools/                       # 现有目录扩展
    tool-surface.ts            #   RunToolSurface fork（广告面；DEFAULT_TOOL_CATALOG_LIMIT=40）
    session-tool-disables.ts   #   SessionToolDisableStore fork（普通类）
    tool-search.tool.ts        #   tool::search
    tool-load.tool.ts          #   tool::load
    tool-management.tools.ts   #   shell::register / shell::disable / shell::enable / shell::list（元工具保护照搬）
    plugin-lifecycle.tools.ts  #   plugin::list / plugin::configure / plugin::reload / plugin::uninstall
    plugin-import.tool.ts      #   plugin::import
    web-search.tool.ts         #   fork（searxng；fetch 可注入保留）
    http-fetch.tool.ts         #   fork，适配 TUI runShell（去 cgroupPath/systemdSlice）
    calculator.tool.ts         #   misc::calc（原样 fork）
    datetime.tool.ts           #   misc::now（原样 fork）
  registry.ts                  # 已有（register/unregisterByPluginId/toOpenAiTools 已够用，不改）
  executor.ts                  # 恢复 fork 剪除段：surface disable 检查 + ensureToolAvailable + useCount 打点
  composition.ts               # 装配：builtin 增量 + surface + hub + 配套工具；apply-patch 同期接线
```

**新增依赖**（`tui/package.json`）：`@modelcontextprotocol/sdk ^1.30.0`、`smol-toml ^1.8.0`（均与 agent-service 同版）。

**剪裁不搬**：Nest DI 装饰器、Prisma 后端、npm-search / npm 安装（市场）、skill-meta / SkillHub、code-guard-hooks、plugin-event-bus（无订阅者，改日志打点）、workflow / plan / goal / subagent / 远端（本就不在 TUI 域）。

## ② 绑定机制与工具清单

绑定语义（与 web `RunToolSurface` 一致，单点权威）：

- **内置工具**（`source='builtin'`）始终在 `tools[]`，直接 function-call；
- **扩展工具**（插件工具，非 builtin）需 `tool::load` 执行 `advertise` + `ensurePluginLive`（拉起 MCP stdio 进程）后才进本轮 `tools[]`；`tool::search` 检索 brief 目录（useCount 降序，默认 20 条）；
- **会话级禁用**：`shell::disable/enable` 双写（surface 本轮 + `SessionToolDisableStore` 跨 run，键 = run-controller 的 `sessionId`）；`shell::list` 出 `enabled/disabled/advertised` 三态；元工具（`tool::*` / `shell::*` / `plugin::*` / `human_input`）不可禁用（`PROTECTED_TOOL_NAMES` 照搬）；
- **插件↔工具绑定**：工具定义带 `pluginId/pluginName`；卸载级联 `unregisterByPluginId` + 关进程；使用计数（useCount）驱动目录排序；
- **执行门**：`ToolExecutor.call` 对非内置工具检查 `isAdvertised && !isDisabled`，未广告即拒绝返回 `isError`（提示先 `tool::load`）；插件工具调用前 `ensureToolAvailable`（进程未起则拉起）；调用后 `recordToolUse` 打点；
- **TUI 适配点**：`ToolContext` 新增 `toolSurface` 字段（`RunToolSurfaceLike` 结构兼容接口，避免工具→surface→registry 循环依赖，与 web 同法）；`sessionId` 已有，复用。

完成后内置工具面（21 个）：

| 类别               | 工具                                                                                         |
| ------------------ | -------------------------------------------------------------------------------------------- |
| 基础（已有）       | `shell::exec` `fs::read_file` `fs::write_file` `misc::echo` `misc::ask_human`                |
| 增量基础           | `cmd::apply_patch`（接线） `web::search` `web::fetch` `misc::calc` `misc::now`               |
| 元工具（绑定机制） | `tool::search` `tool::load` `shell::register` `shell::disable` `shell::enable` `shell::list` |
| 插件生命周期       | `plugin::list` `plugin::configure` `plugin::reload` `plugin::uninstall` `plugin::import`     |

## ③ 配置与数据流

`~/.waw/tui/config.json` 扩展：

```jsonc
{
  "workspaceRoot": "...",
  "llm": {/* 现有 */},
  "plugins": {
    "storePath": "~/.waw/tui/plugins.json", // 默认；可绝对路径
    "installDir": "~/.waw/tui/plugins", // 默认；installLocalDir 落此
    "autoLoad": [], // 可选：启动即 load 的 id 列表（默认空=惰性）
    "envMcpServers": [], // 兼容 web bootstrap 形态（可选）
  },
}
```

数据流：

1. 启动（`runtime.ts` → `createComposition`）：`plugin-hub-store` 读文件快照（**只检查不拉起**）→ builtin 工具 + 元工具注册 → `RunToolSurface(registry, usage)` 与 hub 互挂；
2. 每轮 run：runner 的 `tools` 传 `() => surface.toOpenAiTools()`（runner 已支持函数形态），system prompt 工具目录由 surface 现取；
3. `tool::load` → `ensureToolAvailable` + `advertise` → 工具进本轮 `tools[]`；
4. 闲置回收：**惰性**——每次插件工具调用前检查 `lastUsedAt`，超 `PLUGIN_IDLE_TTL_MS`（默认 15min）先关进程再决定是否重启（本轮调用即重启）；不引入定时器/scheduler；
5. 退出：`controller.shutdown` 挂 `hub.dispose()`（关全部 stdio 子进程）；`cli.ts` 既有退出/崩溃路径统一兜底（不新增 SGR/终端写入）。

## ④ 错误与边界

- **MCP 拉起失败**：单个 server 失败不阻塞其它（web 同款「记日志后继续」）；`tool::load` 返回 `isError` + 原因，`plugin::reload` 可重试；
- **未广告调用**：拒绝文案明确指向 `tool::load`；`tool::load` 对 builtin 返回「内置工具始终可用，不可 load」（web 同）；
- **元工具保护**：`shell::disable` 对保护名单跳过并回报 `skipped: [{name, reason: 'protected'}]`；
- **卸载冲突**：load/调用中卸载 → 先 `unregisterByPluginId` 级联移除 registry 工具 → 再关进程；调用中进程被关则调用方收到错误结果（web 生命周期顺序沿用）；
- **配置导入**：claude 源（`~/.claude.json` mcpServers / `.mcp.json`）与 codex 源（TOML）解析失败**跳过并记录**，不阻断其余导入（`import/` 各 parse 已有 try-per-entry 语义，沿用）；
- **Windows**：`StdioClientTransport` 支持 win32 `command/args`；`web::fetch` 依赖 Win11 自带 curl（`runShell` 走 pwsh 原生化路径；失败降级提示）;
- **stub 模式**（无 apiKey）：目录/`tool::search`/`tool::load` 照常可用（demo 可跑），仅 LLM 为 stub；
- **会话禁用持久**：`SessionToolDisableStore` 与 TUI 会话生命周期一致（内存态；`/resume` 会话复用同一 `sessionId` 时禁用延续——v1 不落盘，重启即重置，文档注明）。

## ⑤ 测试与验证

单测（`tui/test/`）：

- `tool-surface.test.ts`：advertise/isAdvertised/disable/enable/toOpenAiTools/briefCatalog/searchBriefs/statusSnapshot/detailFor（含内置过滤、useCount 排序、钳制）
- `session-tool-disables.test.ts`：disable/enable/enableAll/list/isDisabled + read_image 别名
- `plugin-hub-store.test.ts`：文件读写/持久化/损坏回退（临时目录）
- `plugin-hub-import.test.ts`：parse-claude-mcp / parse-codex-mcp / parse-plugin-import（JSON+TOML 样例、失败跳过、env 展开）
- `plugin-hub.test.ts`：installLocalDir/load/unload/ensureToolAvailable/reapIdle（MCP 用 InMemoryTransport，仿 agent-service `mcp-client.test.ts`）
- `executor.test.ts` 增：广告门（未广告拒绝）、打点
- 新工具：`web-search`（fetch mock）、`http-fetch`（shell mock）、`calc`、`now`、`apply-patch` 接线
- `composition` 冒烟测试：`createComposition` 后 `registry.list()` 恰为 21 个工具 + surface/hub 装配正确
- 回归：`layout / chat-view / chat-store / blocks` 等既有测试不受影响

门：`pnpm --filter @waw/tui typecheck && test && build` + prettier --check。

人工验证：真实 MCP server（如 filesystem）走 `plugin::import`（或本地目录安装）→ `tool::search` → `tool::load` → 调用 → `shell::disable/enable/list` → `plugin::reload` → `plugin::uninstall`；stub 模式跑通目录/搜索/加载；Windows pwsh 下 `web::fetch` 走通。

## 实现顺序（与全屏重构的关系）

本 spec 与「2026-09-08-tui-fullscreen-alt-screen-design」为**两个独立 spec**。建议先完成并提交全屏重构（当前工作树未提交），再按本 spec 开实现，避免单个 diff 混杂两域改动（Q74 计划先行）。
