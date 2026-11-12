# 桌面后端

从 web-agent 的 agent-service、`packages/llm-compat`、`packages/shared-types`、`packages/logger` 拷出的后端。按能力拆成 `modules/` 下的独立包，给以后的插件生态留缝。前端仍在 `desktop/agent-desktop`，这轮不拆。

本目录不加入仓库根的 pnpm workspace。重新拷贝：`node desktop/backend/scripts/split-from-agent.mjs`。

模块之间的引用写成 `@desktop/<id>/...`。同一个包内部仍是相对路径。`contracts` 是插件要实现的接口；现有代码还没有改成只依赖这层接口。

| 包                                                                                               | 角色                                                        |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| `llm-compat`                                                                                     | 多供应商模型协议                                            |
| `tool`                                                                                           | 内置工具与执行器（工具契约在 `shared/tools`）               |
| `plugin`                                                                                         | 插件 Hub 与 MCP                                             |
| `llm-hub`                                                                                        | 模型供应商与模型目录                                        |
| `session`                                                                                        | 会话与记忆，自带 `session::set_title` / `search_context`    |
| `workflow`                                                                                       | 工作流图                                                    |
| `remote`                                                                                         | 远端 agent / SSH                                            |
| `agent`                                                                                          | 运行循环                                                    |
| `settings` `workspace` `hooks` `plans` `goals` `scheduler` `ocr` `bdy` `context` `git` `pursuit` | 其余能力，同一拆法                                          |
| `shared` `shared-types` `logger`                                                                 | 基础；`shared/tools` 是 ToolRegistry 与内置包 id 等工具契约 |
| `host`                                                                                           | 组合根（API、配置、数据库、启动）。不是插件                 |

归属例外写在脚本的 `reassign` 里（目录遍历之后再覆盖）：工具契约下沉到 `shared/tools`，会话工具归 `session/tools`，这样 `session` 不必依赖 `@desktop/tool`（后者依赖所有能力包）。

`tool` 与 `plugin` 仍互相引用对方的具体类型，这是从原来的服务里原样带过来的。新插件走 `contracts`，不要再增加这种交叉。
