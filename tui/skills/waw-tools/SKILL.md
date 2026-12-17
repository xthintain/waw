---
name: waw-tools
description: 工具怎么找、怎么选、怎么调用不踩坑——内置工具、外部工具（插件/MCP）与技能书三者的分工。
---

# 工具与插件的查找与使用

## 四类来源，先分清

1. **常驻内置工具**：本次请求的 `tools[]` 里已经带上完整 schema（描述末尾带「用法：」），直接 function-call。已经出现在 `tools[]` 里的工具**不要**再对它调 `tool::search` / `tool::load`。
2. **按需内置扩展包**（`workflow::*`、`spec::*`、`plugin::*`、`code::*`、`github::*`、`bdy::*`、`sandbox::*`、`cmd::scheduler`、`host::restart`、`llm::list_models` 等）：默认**不在** `tools[]` 中，必须先 `tool::search { q }` 拿到简报 → `tool::load` 加载 schema → 才能调用。少一步就会「工具不存在」。
3. **外部插件 / MCP 工具**（`*.plugin.mjs` 注册的工具、MCP server 带来的工具）：同样必须 `tool::search` → `tool::load`，加载后与常驻工具一样直接调用。
4. **技能书**（skill book）：不是工具，是知识。系统提示词末尾 `## Installed skills` 只是索引；用 `skill::read { id }` 读正文（书内其他文件用 `skill::read { id, file }`），然后照它做；它不会被调用，也不会返回数据。

> [!IMPORTANT]
> 需要了解工具、工作流、插件用法或接入方式时，先读对应技能书（`waw-tools` / `waw-plugins` / `waw-workflow`），或调 `tool::search` / `plugin::help`；**不要去仓库源码里翻实现来猜用法**。

## 内置工具怎么选

按域记，不按名字背。以 `tools[]` 里实际提供的为准，下面只是选择原则：

| 要做的事               | 优先用                                              |
| ---------------------- | --------------------------------------------------- |
| 读/写/列/删工作区文件  | `fs::*`（不要用 shell 的 `cat`/`ls` 代替）          |
| 一次改多处、精确替换   | `cmd::apply_patch`（补丁，不是整文件重写）          |
| 跑命令、跑测试、装依赖 | `shell::exec`                                       |
| 找代码、看结构         | `code::map`（若可用）；否则 `grep` 经 `shell::exec` |
| 查网页 / 抓页面        | `web::search`、`web::fetch`                         |
| 记住跨会话的事实       | `mem::*`                                            |
| 计划与目标             | `cmd::plan::*`、`cmd::goal::*`                      |
| 需要用户拍板           | `misc::ask_human`                                   |
| 访问外部能力           | 先 `tool::search` / `tool::load`                    |

## 找不到想要的工具时

1. 先 `tool::search { q }` 搜一次——名字可能和你记的不同。
2. 搜到了就用 `tool::load` 加载，再调用；没搜到说明没有这个能力。
3. 不要用 shell 绕开一个本该存在的内置工具（例如 `curl` 替代 `web::fetch`），也不要编造工具名或结果。
4. 确实没有能力时，直接告诉用户缺什么，不要假装做完了。

## 调用纪律

- 每个调用都必须带 `description`（这一句说明你为什么要调它）；缺了会被拒绝。
- 参数严格按 schema 的 `required` 给，不猜参数名，不用空串/空对象占位。
- 工具失败先读错误结果再换策略，不要原样重试同一个调用。
- 被黑名单或审批拒绝时停下来，用 `misc::ask_human` 问清楚，不要换一条路绕过拒绝。
- 工具结果只用自然语言总结，不要把原始 JSON 粘给用户。

## 向用户提问（`misc::ask_human`）

- `prompt` 写清楚要决定什么、每个选择的后果；选项不要塞进正文，放进 `options`。
- `options` 给 2–6 个具体答案：`label` 是短句，`description` 一句后果/取舍；界面固定追加「Other / 自定义」，用户始终能自己写。
- 计划未完成时它是继续工作的求助通道：阻塞就问，获答后继续推进；不要用提问换一个提前收尾。
- 只有确认目标不可能完成（约束冲突、资源缺失且用户也无法提供）时，才请用户决定收窄或放弃；不要自行判定「做不了」。

## 插件生态入口

这些工具属于按需内置扩展包（`plugin::help` 除外，它是常驻入口）：先在 `tool::search { q: "plugin" }` 里找到并用 `tool::load` 加载，之后才可用（CLI 精简模式不提供）。

| 工具                | 用途                                                     |
| ------------------- | -------------------------------------------------------- |
| `plugin::list`      | 已安装的插件 / 服务器 / 技能书及其状态                   |
| `plugin::search`    | 搜插件市场（GitHub / ClawHub / npm）                     |
| `plugin::install`   | 安装：`owner/repo[@ref]`、`clawhub:owner/slug`、npm 包名 |
| `plugin::uninstall` | 卸载（内置技能书不能卸载，只能停用）                     |
| `plugin::reload`    | 重载插件                                                 |
| `plugin::help`      | 插件接入契约与最小骨架（常驻；写插件前必读）             |

装完插件后，它带来的工具仍要走 `tool::search` → `tool::load`，不会自动出现。

## 技能书

- 系统提示词末尾的 `## Installed skills` 是索引：名称、id、一句话说明。
- 只在需要时读当前要用的那一本：`skill::read { id }`；书内还有别的文件时用 `skill::read { id, file }`。
- 入门三本：`waw-tools`（工具查找与调用纪律）、`waw-plugins`（插件/技能书/内置工具改造落点）、`waw-workflow`（工作流图、模板与运行）。
- 读完按书里的步骤做，不要把它当成一个能返回结果的工具。
