# 简要复盘

## 问题

1. reload 工具（reloadAll/reloadOne）只对 MCP 有真实重载，未覆盖 Skill / Plugin三类；且前端工具面板不随模型后台加载工具而更新。
2. 模型用内部工具（install_plugin / import_plugins / load_tools / reload_plugin）加载工具后，前端「工具 Hub」与 `$` 资源补全不自动刷新。

## 根因

- **Bug 1**：`reloadAll` 只遍历 `slots.queue`（已激活队列），且对 `kind !== 'mcp'` 只做「出队再入队 + 标记 installed」，无真实重新加载；也未纳入未激活已安装项与 env MCP。skill/plugin 的「重新登记/刷新元数据/注册工具」逻辑缺失。
- **Bug 2**：后端 WebSocket 无「插件/工具变更」事件类型与广播；前端 ChatPage / PluginManager 只在挂载或手动操作时拉取 `GET /plugin-hub`，不订阅任何变更推送。

## 修复

- 后端 reload 覆盖三类：遍历全部已安装项 + 补 env MCP；新增 `reloadEntry`（mcp 重连重注册、skill/plugin 重登记）与 `refreshNonMcpMeta`（skill 走 `readSkillFrontmatter` 刷新 SKILL.md 描述）。
- 后端事件通道：新增 `plugin-event-bus`（setBroadcast/emit），`AgentGateway.afterInit` 注册广播，向所有 WS 客户端推 `plugins_updated`；plugin-hub 各变更方法（install/import/update/remove/load/unload/reload）末尾触发。
- 前端同步：ui.store 加 `pluginHubEpoch`；ChatPage 收到 `plugins_updated` 后 bump 并重拉 slashResources；PluginManager 监听 epoch 自动 refreshList。

## 验证

- typecheck：agent-service / web / auth-service / gateway / llm-compat / dev-runtime 全部通过。
- 测试：plugin 相关 31 个用例全通过，含新增的「reloadAll 覆盖所有已安装 + 刷新 skill 描述 + 触发 plugins_updated 广播」回归用例。
- 构建：web `vite build` 成功。

## 遗留 / 说明

- plugin（PluginPackageConfig）后端目前仍只有登记、无工具注册实现（与 skill 同为「非进程型」登记条目）；reload 对 plugin 会重登记并触发前端刷新。若后续要 plugin 真正提供工具，需另行实现「包→工具注册」协议（与 mcp 一致或新协议），本修复未臆造。
- skill 定位为文档/知识（`$skill` 只给路径读文档），不注册工具，符合现有前端理念。
- `remote-agent.gateway.ts` 为仓库既有未跟踪文件，非本次改动。
