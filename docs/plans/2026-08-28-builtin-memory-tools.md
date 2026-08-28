# 内置知识图谱记忆工具（mem::*）

> 把 mcp-memory（`@modelcontextprotocol/server-memory`）从外部 MCP 插件改为 agent-service 内置工具，无子进程、无插件依赖，数据兼容旧格式。

## 背景

- 原 mcp-memory 以 MCP stdio 子进程方式运行，9 个工具（`create_entities` 等）挂在插件 Hub 下，模型需 `tool::load` 广告后才可用，且进程常驻一个 Node 子进程。
- `server-memory` 本身是"无状态知识图谱 CRUD"：读写 `memory.jsonl`（JSONL：`{type:'entity'|'relation', ...}`），检索为子串包含匹配。

## 改动

| 文件                                                           | 内容                                                                                                                                                           |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `services/agent-service/src/business/knowledge-graph.store.ts` | 新增 `KnowledgeGraphStore`：内存 JSONL 读写（`data/memory.jsonl`，可用 `MEMORY_FILE_PATH` 覆盖），实现 server-memory 同语义的 9 个操作 + 旧 `memory.json` 迁移 |
| `services/agent-service/src/business/tools/memory.tools.ts`    | 新增 9 个内置工具 `mem::*`（`category: 'memory'`），handler 直接调 store，错误返回 isError                                                                     |
| `services/agent-service/src/business/tools/index.ts`           | `registerBuiltinTools` 内注册 memory 工具（`new KnowledgeGraphStore()`，无依赖）                                                                               |
| `services/agent-service/test/memory.tools.test.ts`             | 单测：store CRUD/检索/落盘 + 工具注册与 handler                                                                                                                |

## 工具清单（内置，category=memory，始终在 tools[]）

- `mem::create_entities` / `mem::create_relations` / `mem::add_observations`
- `mem::delete_entities` / `mem::delete_observations` / `mem::delete_relations`
- `mem::read_graph` / `mem::search_nodes` / `mem::open_nodes`

## 数据兼容

- 旧插件数据在 `data/plugins/e6b358c8…/…/server-memory/dist/memory.jsonl`；已复制到 `data/memory.jsonl`（内置默认路径）。
- 格式与 server-memory 完全一致（JSONL），内置 store 可直接读取。
- 旧版单 JSON 文件 `memory.json`（老 server-memory 遗留）自动迁移。

## 与外部插件的取舍

- 保留插件安装目录不动（不卸载），避免破坏其它 MCP 管理流程；后续可手动 `uninstall_plugin` 清理。
- 内置实现省去子进程与 MCP 协议开销；语义完全对齐 server-memory（含 `search_nodes` 子串匹配）。

## 后续可选

- 语义检索升级（embedding）与 run 自动召回注入（见前文讨论），本改动仅做"内置化"，不做检索增强。
