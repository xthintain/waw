# plugins-examples — 两个可以直接抄的插件

这里的文件是**样例**，不在 TUI 的包里。插件属于用户，装在：

```
~/.waw/tui/plugins/          # Windows: C:\Users\<你>\.waw\tui\plugins\
```

## 安装

```powershell
# 装两个样例（必须一起拷 echo-mcp-server.mjs —— echo-tools 靠它自己的位置找服务器）
New-Item -ItemType Directory -Force "$env:USERPROFILE\.waw\tui\plugins" | Out-Null
Copy-Item tui\plugins-examples\*.mjs "$env:USERPROFILE\.waw\tui\plugins\"
waw-tui          # 重启 CLI，面板会自动停靠在右侧
```

卸载：把文件删掉，重启。插件挂的界面会随之消失，它声明的服务器也从注册表里消失（`plugins.json` 里会同时被清掉）。

## 插件是什么

**一个文件名以 `.plugin.mjs` 结尾的模块**，默认导出是一个函数，启动时被调用一次：

```js
export default function myPlugin(api) {
  api.mount({
    uiId: 'my.panel',
    plugin: 'my',
    title: 'my',
    slot: 'panel',
    edge: 'right',
    lifecycle: 'boot',
    pids: [],
    render: (ctx) => null,
  })
  return () => {
    /* 退出时清理：定时器、子进程 */
  }
}
```

三个关键点：

1. **`.plugin.mjs` 是标记，不是一个目录里的所有 `.mjs`**。插件可以把自己的 MCP 服务器、辅助模块放在同一个目录里 —— 只有带标记的文件会被加载。`ls plugins/` 看到的就是 host 会加载的东西。
2. **插件文件不需要任何 import**。它住在用户的配置目录里，那里没有 `node_modules` 可以解析 `ink` / `react`，所以 host 把 UI 工具箱当参数递进来：`api.ui = { Box, Text, h, useState, useEffect, useRef }`（`h` 就是 React 的 `createElement`，所以 `.mjs` 里不用写 JSX）。用 `node:` 开头的内置模块是例外，可以照常 import。
3. **失败只影响自己**。一个插件抛异常，其他插件照常加载，CLI 照常启动，失败原因会作为一行提示出现在对话正文里。加载到一半炸掉的插件，它已经挂上的界面会被收回去 —— 不留悬空面板。

## API

| 调用                                 | 作用                                                                                                                                                                                                               |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `api.name`                           | 插件自己的名字（文件名去掉标记）                                                                                                                                                                                   |
| `api.ui`                             | UI 工具箱，见上                                                                                                                                                                                                    |
| `api.mount(req)`                     | 占一个界面槽位：`slot` 是 `panel`（停靠，`edge: left/right/bottom`）/ `topbar`（顶栏挂件）/ `overlay`（全屏，从 `/plugins` 里 enter 打开）                                                                         |
| `api.status(uiId, lifecycle, pids?)` | 上报自己的生命周期：`boot` / `active` / `done` / `error`，可带自己拥有的子进程 PID。**host 不猜插件状态，只渲染插件的上报**                                                                                        |
| `api.unmount(uiId)`                  | 摘掉自己挂过的界面                                                                                                                                                                                                 |
| `api.servers()`                      | 生态里所有工具服务器的实时列表（只读）                                                                                                                                                                             |
| `api.addServer(draft)`               | 声明一个工具服务器（`{ id, name, transport: 'stdio'\|'http'\|'sse', command?, args?, url?, autoLoad? }`）。`autoLoad: true` 表示声明完就启动；这个 Promise 在服务器**真的起来之后**才 resolve，起不来会带 `reason` |

返回值是一个清理函数，退出时被调用。**请清掉自己的定时器和子进程** —— 留着定时器会让 CLI 退出后进程不结束。

## 两个样例

### `layout-showcase.plugin.mjs` — 界面布局 + 生命周期

一次占满三种槽位：右停靠面板、顶栏挂件、全屏 overlay。它自己上报生命周期（`boot` → 半秒后 `active` → 30 秒后 `done`），你在 `/plugins`、面板标题、顶栏挂件里能同时看到 pill 变化。

面板里特意报告 **0 个子进程**并说明原因：纯 UI 插件跑在 host 进程内，不拥有子进程。那列真正会被填满的是「spawn 了东西的插件」—— 就是下面这个。

### `echo-tools.plugin.mjs` — 自带工具（load / search）

它带着一台**真的 MCP 服务器**（`echo-mcp-server.mjs`，和它放在一起），声明时 `autoLoad: true`，所以 CLI 一启动它就跑起来了。三个工具：

| 工具                | 用途                      |
| ------------------- | ------------------------- |
| `echo_text(text)`   | 原样返回，最小验证        |
| `count_words(text)` | 词数 / 字符数，有实际计算 |
| `now()`             | 当前时间，无参数工具      |

模型侧走的是完整链路：`tool::search` 查到摘要 → `tool::load` 加载完整 schema → 这时才能真正调用。`/tools` 和 `/plugins` 都能看到这台服务器；`/plugins` 里可以对它 `d`（停用）/ `x`（删除）/ `r`（重载）。

它的面板画的是**实时状态**（`api.servers()`），不是自己记的副本：`idle → active`、hub 真正入册的工具数、以及声明被拒绝时的原因。

`echo-mcp-server.mjs` **刻意不用 `@modelcontextprotocol/sdk`**：这个文件会被拷到用户的配置目录，那里没有任何 `node_modules`，用 SDK 写的服务器在仓库里能跑、用户拷过去就崩。MCP over stdio 就是按行分隔的 JSON-RPC，所以整个服务器就是那个循环。

## 调试

- 插件没生效：看对话正文有没有 `plugin <文件名> failed: ...`（加载失败会写在那里）。
- 面板是空的：`render` 必须返回 React 节点；用 `api.ui.h(api.ui.Box, ...)` 构造，别返回字符串以外的东西。
- 退出后进程不退出：清理函数里漏了 `clearInterval` / `clearTimeout`。
- 想确认界面挂上了：`/plugins` 列出所有已挂的 UI（`—` 那列表示「不占槽位」，即工具服务器）。
