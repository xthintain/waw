# 假设与排除顺序

## Bug 1：reload 覆盖三类

优先假设（按可能性降序）：

1. **reloadAll 遍历范围错误** — 只遍历 `slots.queue`（激活队列），漏掉已安装未激活项与 env MCP。→ 改为遍历 `store.load()` 所有已安装 + 补 env MCP。
2. **skill/plugin 无真实重新加载** — activate 分支对 skill/plugin 只是 `runtime.set + 入队`，不重扫、不刷新、不注册工具。→ 补 kind 分派的 reload 逻辑。
3. **plugin 工具注册缺失** — 全仓库无 plugin 工具注册实现（对比 mcp 有 connectMcpServer）。

排除顺序：

- 先确认不是「遍历范围」单一问题（结论：是，但还不够，需补 skill/plugin 加载）。
- 再确认「skill/plugin activate 是空转」（结论：是）。
- 最后确认 plugin 工具来源协议（当前无，需定义最小可行形式）。

## Bug 2：前端不同步

优先假设：

1. **后端无事件广播** — agent.gateway 只推 run 流式事件，无 `plugins_updated` 类型。
2. **前端不订阅** — ChatPage/PluginManager 只在挂载/手动时 `pluginHubApi.list()`。

排除顺序：

- 后端加事件类型 + 在 install/import/reload/load_tools/refresh 后广播。
- 前端 ChatPage（slashResources）与 PluginManager 订阅该事件并自动 refresh。

## 修复落点（拟）

- 后端：`plugin-hub.service.ts`（reloadAll/reloadOne 分派 + 触发事件）、`agent.gateway.ts`（广播）、`shared-types`（事件类型）、`load-tools.tool.ts`（广播触发）。
- 前端：`agent-ws.ts`（订阅类型）、`ChatPage.tsx`、`PluginManager.tsx`。
