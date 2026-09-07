# @waw/tui — web-agent 独立 CLI

终端里的独立 AI agent（claude CLI / grok-build 形态）：不依赖任何后端，进程内自带 agent 运行时——直连 LLM API、本机 pwsh 工具执行、HITL 审批、会话 JSONL 落盘与恢复。设计仿 grok-build（工具调用块 + 分割线 + 折叠截断），页滚动交给终端原生 scrollback（Windows Terminal 滚轮 / PageUp）。

```bash
pnpm install
pnpm --filter @waw/tui build
pnpm --filter @waw/tui start        # 需真实终端（TTY）；在哪个目录启动，工作区就是哪里
```

- LLM 配置：`~/.waw/tui/config.json`（含 apiKey，用户级不入仓库）或 `WAW_LLM_*` 环境变量；都不配 → stub 演示模式
- 内置工具：`shell::exec`（pwsh + 黑名单 HITL）/ `fs::read_file` / `fs::write_file` / `misc::ask_human`；其余工具经 ToolRegistry 插件接口接入
- 斜杠命令：`/new` `/resume` `/clear` `/help` `/tools`
- 完整说明（按键 / 环境变量 / 内存与页滚动设计 / 模块边界）：[`docs/tui.md`](../docs/tui.md)
- 内核来源：fork 自 agent-service@8cce5c34 最小闭环（`src/agent/`），独立演进不复用跨包
- 日志：`@waw/logger`，默认落盘 `~/.waw/tui/logs/tui.log`（stdout 被 Ink 占用）

测试：`pnpm --filter @waw/tui test`
