---
name: waw-plugins
description: 写一个 waw 插件或技能书，并安装、验证的完整流程；动手前先调用 plugin::help 拿权威契约。
---

# 写插件与安装插件

## 先读权威契约

`plugin::help` 返回当前版本真正支持的 `api` 面、文件位置、工具门控和一份可跑的最小骨架。**写之前调用它**；本文只给流程和判断，不复制 API 清单（清单会随版本变，`plugin::help` 不会）。

## 两种形态，先选对

| 形态              | 是什么                                                        | 放哪                                                                           |
| ----------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `*.plugin.mjs`    | 代码插件：注册工具、声明 MCP 服务器、贡献 prompt / 流水线阶段 | `<configDir>/plugins/`（默认 `~/.waw/tui/plugins/`），或包目录 + `plugin.json` |
| `SKILL.md` 技能书 | 纯知识，不注册工具；模型用 `skill::read` 读了照做             | `<configDir>/skills/<id>/`                                                     |

只是「让模型知道怎么做」→ 写技能书；需要「真的能执行一个动作」→ 写代码插件。

## 写代码插件

1. 一个文件，文件名以 `.plugin.mjs` 结尾；默认导出工厂函数：

   ```js
   export default function (api) {
     api.name // 插件名
     // 注册能力……
     return () => {
       /* 可选：卸载时清理 */
     }
   }
   ```

2. 在工厂里按需注册，别在模块顶层跑副作用：
   - `api.tools.register(spec, handler)` —— 进程内工具，没有子进程；注册后模型仍需 `tool::search` / `tool::load` 才能调用。
   - `api.addServer(draft)` —— 声明一个 MCP 服务器（stdio / http / sse）。
   - `api.prompt.section(id, text)` —— 往系统提示词加一段；传 `null` 移除。
   - `api.modules.insertStage(pipeline, spec)` —— 挂到工具调用/回合等流水线（高级用法，先看 `plugin::help`）。
   - `api.store` / `api.timers` / `api.events` —— 小状态、定时器、事件订阅。
3. 同一文件在桌面壳里还会以浏览器半再执行一次，用 `api.capabilities` 分支；`api.ui.replace`、`api.css`、`api.settingsSection` 这类能力只在浏览器半存在。
4. 工具命名用 `域::动作`（如 `git::status`），description 写清楚"什么时候该用"，handler 失败要返回 `isError` 结果而不是抛异常。
5. 不要把工具结果写死成示例数据，也不要静默吞错——模型和用户都要能看到失败。

## 写技能书

- 目录名就是 id：`<configDir>/skills/<id>/SKILL.md`。
- frontmatter 只解析两个字段，别的写了也不会读：

  ```md
  ---
  name: my-skill
  description: 一句话说明什么时候该读它
  ---
  ```

- 正文写"步骤 + 判断 + 出口条件"，不要写工具清单（会过期）。单文件 ≤ 256 KiB；需要拆分时放 `references/*.md`，用 `skill::read { id, file }` 读。
- 技能书装好后会出现于系统提示词的 `## Installed skills` 索引里，模型按需读，不会整本注入。

## 安装

- **代码插件**：把 `.plugin.mjs`（或包目录）放进 `<configDir>/plugins/`，然后在 `/plugins` 里按 `r` 重载（或重启 TUI）。
- **技能书 / MCP / npm 包**：`plugin::install { ref }`，ref 三种形态：
  - `owner/repo`、`owner/repo/subdir`、`owner/repo@tag` —— GitHub 技能书
  - `clawhub:owner/slug` —— ClawHub 技能书
  - npm 包名 —— 安装并作为 MCP 服务器声明
- 安装前可以 `plugin::search` 看市场里有没有现成的；装完 `plugin::list` 确认状态。

## 验证

1. `plugin::list`（或 `/plugins`）看到条目且状态正常，不是 `failed`。
2. 工具类插件：`tool::search { q }` 能找到它带来的工具，`tool::load` 后实际调用一次。
3. 技能书：`skill::read { id }` 能读到正文，且索引里描述正确。
4. prompt / 流水线类改动：开一轮真实的对话，确认新段落或新阶段真的生效，而不是只看文件写对了。

## 创建工具时的形态分流与 WAW 内置工具速查地图

### 先分流：给环境加能力，还是改造 WAW 本身

| 需求                                                                     | 选什么                                                                         |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| 给当前环境新增一个可执行动作（调用 API、跑脚本、查数据）                 | 写**代码插件** `*.plugin.mjs`（`api.tools.register`），或接已有 **MCP** 服务器 |
| 只是让模型知道一套做法/规范/流程                                         | 写**技能书** `SKILL.md`（`skill::read` 读取，不注册工具）                      |
| 安装现成能力                                                             | `plugin::search` → `plugin::install`（插件、技能书、npm 包）                   |
| 用户**明确要求改造 WAW 仓库本身**（增删/修正内置工具、按需策略、工具面） | 才改内置工具源码；先读本节落点地图，不要盲翻十几个无关文件                     |

给当前环境加能力**优先写插件**，不要为了加一个工具去改 WAW 内置工具或仓库源码。改 WAW 内置工具时也先 `tool::search` / `plugin::help` 对齐契约，再按下面地图直达目标文件。

### WAW 内置工具落点地图（改造仓库时核对）

| 要改什么                                         | 权威落点（按当前仓库实际路径）                                                                          |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| 内置工具名总表（注册断言/清单）                  | `tui/src/agent/tools/desktop-tool-names.ts`                                                             |
| 常驻 vs 按需策略（新增内置工具默认按需）         | `tui/src/agent/tools/desktop/on-demand-policy.ts`                                                       |
| 桌面内置工具注册入口（含 Rust hostFor 装配）     | `tui/src/agent/tools/desktop/register.ts`                                                               |
| 各工具族定义/schema/usage（纯工具 + 处理器）     | `tui/src/agent/tools/desktop/<family>.ts`（`fs.ts` `shell.ts` `plugin.ts` `skill.ts` 等）               |
| 共享工具定义辅助 / 工具查找加载                  | `tui/src/agent/tools/desktop/skill.ts`（`skill::read` 定义）、`tui/src/agent/tools/tool-search-load.ts` |
| 工具广告面（常驻/按需门禁、加载前拒绝）          | `tui/src/agent/tool-surface.ts`                                                                         |
| 工具执行与分发（含 `tool::load` 准入检查、HITL） | `tui/src/agent/tool-executor.ts`                                                                        |
| 内置插件注册的工具族（如 `workflow::*`）         | `tui/src/plugins/workflow/tools.ts`（由 bundled plugin 注册，不在 `register.ts`）                       |
| Rust sidecar 路由名单 / 执行实现                 | `tui/src/agent/tools/desktop/native-runtime.ts` 的 `NATIVE_TOOL_NAMES` + `native/waw-tools/`            |
| 工具定义冻结快照与测试                           | `tui/test/fixtures/tool-catalog.snapshot.json`、`tui/test/tool-catalog.snapshot.test.ts`                |
| 系统提示里的按需发现规则                         | `tui/src/agent/system-prompt.ts` 的 `ON_DEMAND_RULE`                                                    |
| 内置技能书清单/版本                              | `tui/src/plugin-hub/skill-book/builtin.ts`                                                              |

**改内置工具后的验证顺序**：先跑相关工具族单测与 `tool-catalog.snapshot.test.ts`；若有意改了定义，用 `UPDATE_TOOL_SNAPSHOT=1` 重新生成快照并审 diff；涉 Rust 迁移的工具同时跑 `native/waw-tools` 侧测试并确认 TS/Rust 行为一致。
