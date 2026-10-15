# agent-desktop 后端 = TUI 模块（架构纠偏）

> 2026-10-14：相对「接 gateway」纠偏——桌面壳的**运行时后端**直接复用 TUI 内核模块；  
> WebView 不能跑 Node shell/MCP，故内核以 **Node 宿主进程** 跑，前端经 IPC/本地协议消费 `AgentEvent`。

## 一、TUI 后端模块清单

| 模块域                | 路径                   | 职责                                                             | 桌面现状                  |
| --------------------- | ---------------------- | ---------------------------------------------------------------- | ------------------------- |
| **agent 内核**        | `tui/src/agent/`       | runner / llm / tools / compaction / shell / HITL / system-prompt | ✅ 经 tui-host            |
| **composition**       | `agent/composition.ts` | 组装 registry+hub+modules+run→AgentEvent                         | ✅ kernelFeed             |
| **core 模块系统**     | `tui/src/core/`        | llm/runner/tools/…                                               | ✅ Settings → 模块        |
| **plugin**            | `tui/src/plugin/`      | loader/host/api                                                  | ✅ `plugin/backend/`      |
| **plugin-hub**        | `tui/src/plugin-hub/`  | MCP/本地工具目录                                                 | ✅ Settings → 插件 / 工具 |
| **feed**              | `tui/src/feed/`        | `AgentEvent` + kernelFeed                                        | ✅ tui-feed-map           |
| **slash**             | `tui/src/slash/`       | TUI 命令集                                                       | ✅ tui-commands           |
| **local**             | `tui/src/local/`       | 会话 JSONL                                                       | ✅ /resume + 设置 → 会话  |
| **config**            | `tui/src/config/`      | `~/.waw/tui/config.json`                                         | ✅ applyLlm ↔ ModelPicker |
| **stream / ui-state** | `stream/` `ui-state/`  | Ink 渲染                                                         | FE 自绘                   |

Built-in module ids：`llm` `runner` `tools`（required）+ `compaction` `markdown` `extern` `hitl` `shell` `prompt` `session`（optional）。

## 二、前端模块

| FE 模块                         | 状态              |
| ------------------------------- | ----------------- |
| `agent/tui-bridge`              | ✅                |
| `agent/tui-feed-map`            | ✅                |
| HITL 弹窗                       | ✅                |
| Settings → Modules / 会话 / Hub | ✅                |
| Slash 对齐 TUI                  | ✅                |
| ModelPicker ↔ host              | ✅ `tui-llm-sync` |

## 三、运行时形态

```
[Vite/Tauri FE] --HTTP+SSE /tui-host--> [Node: tui/src/host/http-host → kernelFeed]
                                         └─ tools / plugin-hub / shell / llm
（stdio 行协议：tui/src/host/stdio-host.ts，供后续 Tauri sidecar）
```

- 禁止在浏览器进程直接 `import` 会 `spawn`/`fs` 的工具实现。
- LLM：TUI `resolveLlm` 为运行时真相；桌面 llm-hub HTTP 仅作目录/设置，经 `applyLlm` 同步进 host。
- `VITE_DESKTOP_DEMO=1` 或 host 未启动时回放 fixtures。

## 四、执行阶段

### T0 — 纠偏 + FE 骨架

- [x] 本文档
- [x] Node `tui-host`（HTTP+SSE + stdio）
- [x] FE bridge + feed mapper；`send` 优先走 host
- [x] HITL；Settings → 模块
- [x] Slash：TUI commands

### T1 — 对齐

- [x] plugin-hub 状态进设置/工具
- [x] local history resume（`/resume` + 设置 → 会话）
- [x] 配置与桌面 ModelPicker 双向（`applyLlm` + `tui-llm-sync`）

### T2 — 收尾

- [x] 去掉对 gateway chat WS 的默认依赖（Hub 设置仍可走 HTTP）
- [x] 更新 `desktop/CLAUDE.md`

## 五、与旧「gateway 接线」文档关系

`agent-desktop-backend-wiring.md` 仍作 **web 契约对照**；**运行时真相以本文为准**。  
`src/agent/ws.ts` 保留作可选联调参考，桌面 `send` 不再走 gateway chat。

## 六、Desktop 专有工具模式（2026-10-15）

- http-host / `createHostSession` 使用 `kernelFeed(cfg, { mode: 'desktop' })`。
- Ink CLI 仍为 `mode: 'cli'`（精简 8 工具）。
- Desktop handlers / ports 仅存在于 `tui/src/agent/tools/desktop/**` 与 `tui/src/agent/desktop-ports/**`，**不** import agent-service / `@desktop/tool`。
- 权威名清单：`tui/src/agent/tools/desktop-tool-names.ts`（含 `plugin::help`）。
- agent-desktop 设置 → 工具：以 `GET /tools` 为唯一目录；`catalog.ts` 仅作 summary/HITL 元数据。
