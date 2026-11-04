---
name: waw-tools
description: 工具怎么找、怎么选、怎么调用不踩坑——内置工具、外部工具（插件/MCP）与技能书三者的分工。
---

# 工具与插件的查找与使用

## 三者分工

- **内置工具**：本次请求的 `tools[]` 里已经带上完整 schema，直接 function-call。不要对内置工具用 `tool::search` / `tool::load`。
- **外部工具**（插件 / MCP 提供）：必须 `tool::search` 拿到简报 → `tool::load` 加载 schema → 才能调用。少一步就会「工具不存在」。
- **技能书**（skill book）：不是工具，是知识。用 `skill::read { id }` 读正文，然后照它做；它不会被调用，也不会返回数据。

## 内置工具怎么选

按域记，不按名字背。以 `tools[]` 里实际提供的为准，下面只是选择原则：

| 要做的事               | 优先用                                     |
| ---------------------- | ------------------------------------------ |
| 读/写/列/删工作区文件  | `fs::*`（不要用 shell 的 `cat`/`ls` 代替） |
| 一次改多处、精确替换   | `cmd::apply_patch`（补丁，不是整文件重写） |
| 跑命令、跑测试、装依赖 | `shell::exec`                              |
| 找代码、看结构         | `code::map`；否则 `grep` 经 `shell::exec`  |
| 查网页 / 抓页面        | `web::search`、`web::fetch`                |
| 记住跨会话的事实       | `mem::*`                                   |
| 计划与目标             | `cmd::plan::*`、`cmd::goal::*`             |
| 需要用户拍板           | `misc::ask_human`                          |
| 访问外部能力           | 先 `tool::search` / `tool::load`           |

## 找不到想要的工具时

1. 先 `tool::search { q }` 搜一次——名字可能和你记的不同。
2. 搜到了就用 `tool::load` 加载，再调用；没搜到说明没有这个能力。
3. 不要用 shell 绕开一个本该存在的内置工具（例如 `curl` 替代 `web::fetch`），也不要编造工具名或结果。
4. 确实没有能力时，直接告诉用户缺什么，不要假装做完了。

## 调用纪律

- 参数严格按 schema 的 `required` 给，不猜参数名，不用空串/空对象占位。
- 工具失败先读错误结果再换策略，不要原样重试同一个调用。
- 被黑名单或审批拒绝时停下来，用 `misc::ask_human` 问清楚，不要换一条路绕过拒绝。
- 计划类写操作（`cmd::plan::create` 等）会走 HITL 审批；被拒绝就停下同步，不要反复重试。
- 工具结果只用自然语言总结，不要把原始 JSON 粘给用户。

## 插件生态入口

这些工具只在 `tools[]` 里出现时才可用：

| 工具                | 用途                                                     |
| ------------------- | -------------------------------------------------------- |
| `plugin::list`      | 已安装的插件 / 服务器 / 技能书及其状态                   |
| `plugin::search`    | 搜插件市场（已安装 / npm / GitHub / ClawHub）            |
| `plugin::install`   | 安装：`owner/repo[@ref]`、`clawhub:owner/slug`、npm 包名 |
| `plugin::import`    | 从 Claude/Codex MCP 配置文本导入                         |
| `plugin::configure` | 修改插件配置                                             |
| `plugin::reload`    | 重载插件                                                 |
| `plugin::uninstall` | 卸载                                                     |

装完插件后，它带来的工具仍要走 `tool::search` → `tool::load`，不会自动出现。

## 技能书

- 系统提示的「技能书」段是索引：id、一句话说明。
- 只在需要时读当前要用的那一本：`skill::read { id }`。
- 读完按书里的步骤做，不要把它当成一个能返回结果的工具。
