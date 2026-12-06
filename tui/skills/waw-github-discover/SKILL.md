---
name: waw-github-discover
description: 用 GitHub 生态模糊搜索引擎（github::search / github::inspect）查找、甄别并安装插件、MCP Server、Skill 与开源项目的操作指南。
---

# GitHub 生态发现与甄别

当用户想找外部 **Skill（SKILL.md）**、**MCP Server**、**代码插件** 或 **开源项目参考** 时，按本指南使用按需工具 `github::search` 与 `github::inspect`，避免被 GitHub 原生弱搜索或高星杂烩仓库误导。

## 第一步：按需加载工具

`github::search` 与 `github::inspect` 默认按需加载，不占常驻上下文：

1. 先调用 `tool::search { q: "github" }` 找到 `github::search`、`github::inspect`。
2. 调用 `tool::load { names: ["github::search", "github::inspect"] }`。
3. 需要把查到的 Skill 或 MCP 装入本地时，再按需加载 `plugin::install` / `plugin::list`。

## 第二步：构造高质量检索

调用 `github::search` 时优先选准 `kind`：

| 用户意图                                     | 推荐 `kind` | 示例 `query`                                  |
| -------------------------------------------- | ----------- | --------------------------------------------- |
| 找方法论/工作流/规范技能书（含 `SKILL.md`）  | `skill`     | `pdf`、`浏览器自动化`、`react best practices` |
| 找可连接的工具服务（Model Context Protocol） | `mcp`       | `postgres`、`飞书`、`playwright`              |
| 找 Agent/IDE/WAW 代码插件                    | `plugin`    | `git workflow`、`theme`                       |
| 找参考实现、SDK、CLI 或开源工具              | `project`   | `rust pdf parser`、`wayland overlay`          |
| 意图宽泛、先摸底生态                         | `all`       | `数据库`、`diagram`                           |

**引擎已自动处理的事情（无需手工拼复杂 GitHub 语法）**：

- 自动把中文能力词扩展成英文并行路，同时保留原词，避免高星中文面试/电子书仓库霸榜；
- 自动拆分粘连词（如 `playwrightmcp`）与常见拼写错误（如 `playwrigt`），结果里会返回 `corrections` 与 `translations`；
- 用户在桌面端设置里配置了 GitHub Token（或环境有 `GITHUB_TOKEN`）时，会自动开启 `/search/code`（直查 `SKILL.md`、`package.json` 的 MCP SDK、`plugin.json`）并享受更高配额。

**如果一次结果不够理想**：

- 把过长的句子压缩为 1–3 个核心技术词再搜；
- 必要时传 `language`（如 `TypeScript`、`Python`）缩小范围；
- 若返回 `authMode: "anonymous"` 且结果缺少 `SKILL.md` 细节，可提醒用户在桌面端「设置 → GitHub 发现」或 `/discover` 面板中配置 GitHub Token。

## 第三步：检视候选再推荐/安装

**不要只凭搜索列表的标题和星标就让用户安装。** 对 Top 1–3 候选调用 `github::inspect { repo: "owner/repo" }`：

1. 看 `skillPaths`：确认是否真的包含 `SKILL.md`，多技能合集仓记住目标 `subdir`。
2. 看 `mcpConfigs` 与 `installSuggestions`：确认是 `npx -y <pkg>`、`uvx <pkg>` 还是需要环境变量/本地密钥的 MCP 服务。
3. 看 `readmeExcerpt`、更新时间与许可证：排除归档（archived）、无维护或依赖缺失的仓库。

## 第四步：收口与安装

- **只做推荐**：向用户列出 2–4 个最匹配候选，给出仓库链接、类别、星标、为什么匹配（结合 `matchReasons`）和一句话上手方式。
- **安装 Skill**：调用 `plugin::install { ref: "owner/repo" }`（多技能仓用 `owner/repo/subdir`）；安装前或拿不准目录时可先经 `github::inspect` 确认 `subdir`。
- **安装 MCP**：若是 `npx -y <pkg>` 包，按 `waw-plugins` 流程安装或给出标准配置，并提示所需环境变量（绝不臆造密钥）。
- **用户想自己逛**：提醒可在桌面端输入 `/discover <关键词>` 打开可视化发现面板，支持一键预览、装 Skill、加 MCP 或在内置浏览器打开仓库。
