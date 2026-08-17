# Bug 复现与根因记录

日期：2026-08-15
范围：`services/agent-service` + `web`

## Bug 1：reload 未覆盖 MCP + Skill + Plugin 三类

### 触发路径

模型调用 `reload_plugin`（不传 id）→ `createReloadPluginHandler` → `hub.reloadAll()`；或 `POST /plugin-hub/reload`。

### 现状实现（services/agent-service/src/business/plugin-hub/plugin-hub.service.ts）

```ts
async reloadAll(): Promise<PluginHubEntry[]> {
  const ids = [...this.slots.queue]   // 只遍历「已激活队列」
  for (const id of ids) {
    await this.deactivatePlugin(id)
    await this.activatePlugin(id)
  }
  this.persistSlots()
  return this.list()
}
```

### 三类行为差异

| 类型   | deactivatePlugin                                                         | activatePlugin                                             | reload 效果                         |
| ------ | ------------------------------------------------------------------------ | ---------------------------------------------------------- | ----------------------------------- |
| mcp    | disconnectMcp（关进程 + unregister 工具）                                | connectStoredMcp（重启进程 + 重注册工具）                  | ✅ 正常重连重注册                   |
| skill  | 仅 unregisterByPluginId（skill 从无从注册，无害）+ 标记 installed + 出队 | 仅 `runtime.set installed` + 入队，**无路径重扫/描述刷新** | ❌ 空操作（不重新加载文档）         |
| plugin | 仅 unregisterByPluginId + 标记 installed + 出队                          | 仅 `runtime.set installed` + 入队，**无包重载/工具重注册** | ❌ 空操作，且 plugin 工具从未被注册 |

### 结论

reload 对 skill/plugin 是「出队再入队」的空转，完全没有重新加载。且根本**缺少** skill/plugin 的加载/登记/工具注册实现（全仓库仅 MCP 有 `connectMcpServer` 实现）。

## Bug 2：前端不随模型加载工具而刷新

### 触发路径

模型在后台用 `install_plugin` / `import_plugins` / `load_tools` / `reload_plugin` 装好/激活了新工具后，前端「工具 Hub」面板与 `$` 资源补全不出现新工具。

### 现状实现

- 后端 WebSocket（agent.gateway.ts）只推送 run 流式事件（token/tool_call/plan_updated/goal_updated/context_stats 等），**没有「插件/工具变更」事件类型**（AgentStreamEvent 无此类型）。
- 前端 `ChatPage.tsx` 的 `slashResources` 在 mount 时仅 `pluginHubApi.list()` 拉一次（useEffect []）。
- 前端 `PluginManager.tsx` 仅在打开面板/主动操作时 `pluginHubApi.list()` 拉取。
- 两者都不订阅任何「工具/插件变更」推送。

### 结论

后端不广播、前端不订阅 → 模型后台加载工具后前端永远不自动刷新。

## Skill / Plugin 的设计理念（从前端指令代码反推）

- `web/src/lib/slash/instructions.ts`：`skillInvokeInstruction` 只给模型「Skill 路径」，让模型读取并遵循；skill **本身不注册工具**。
- `mcpInvokeInstruction` / `pluginInvokeInstruction`：提到「工具可能仅在名称目录中」，需 search_tools → load_tools。
- `PluginHubConfig`：skill 字段仅 `path + host`；plugin 字段仅 `packageRef + version`（无 command）。
- 结论：skill=文档/知识（不注册工具）；plugin=skill+工具集合（应注册工具，当前后端无实现）；mcp=进程（注册工具，已实现）。
