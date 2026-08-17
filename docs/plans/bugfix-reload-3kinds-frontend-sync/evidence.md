# 证据：工具变更触发点（代码路径）

所有会改变「已安装/已激活/工具集合」状态的入口，都应触发前端 `plugins_updated` 刷新事件。

## 后端 plugin-hub.service.ts

| 方法                  | 行号 | 说明                                                     |
| --------------------- | ---- | -------------------------------------------------------- |
| `refreshSlotsByUsage` | 125  | WebUI 打开/定时激活                                      |
| `loadPlugin`          | 299  | 激活单个已安装插件（search_plugins loadId / load_tools） |
| `unloadPlugin`        | 321  | 停用插件                                                 |
| `discoverPlugins`     | 331  | search_plugins：loadId / loadRef 安装+激活               |
| `install`             | 414  | 手动安装 skill/mcp/plugin                                |
| `installFromRef`      | 476  | npm 包安装                                               |
| `agentInstall`        | 495  | LLM 的 install_plugin                                    |
| `importFromConfig`    | 507  | LLM 的 import_plugins / UI 导入                          |
| `update`              | 565  | configure_plugin                                         |
| `remove`              | 623  | uninstall_plugin                                         |
| `reloadAll`           | 646  | reload_plugin（不传 id）                                 |
| `reloadOne`           | 657  | reload_plugin（传 id）                                   |

## 其它后端触发点

- `load-tools.tool.ts:81` — `hub.loadPlugin(pluginId)`（load_tools 激活）
- `tool-management.tools.ts:212` — `registry.register(def, handler)`（register_tool 动态注册）

## 前端消费点（需订阅刷新）

- `web/src/pages/ChatPage.tsx`（mount 时 `pluginHubApi.list()` 建 slashResources）
- `web/src/components/plugins/PluginManager.tsx`（`refreshList()` 手动拉取）

## 结论

后端无统一广播事件；前端无订阅。需新增 WebSocket 事件 `plugins_updated`，在上述后端方法末尾广播；前端 ChatPage/PluginManager 订阅后调用 `pluginHubApi.list()` 刷新。
