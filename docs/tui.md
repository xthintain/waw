# TUI 独立 CLI Agent（`@waw/tui`）

终端里的**独立 AI agent**（claude CLI / grok-build 形态）：不依赖任何后端服务，进程内自带 agent 运行时（fork 自 agent-service 最小闭环）——直连 LLM API、本机 pwsh 工具执行、HITL 审批、会话 JSONL 落盘与恢复。设计风格仿 grok-build（工具调用块 + 分割线 + 折叠截断），页面滚动交给终端原生 scrollback。

> 形态变更：此前 TUI 是连接 gateway/agent-service 的「平台瘦客户端」（登录 + WS 转发）。2026-09 起改为纯独立 CLI，登录/WS/ApiClient 全部移除，agent 内核 fork 进 `tui/src/agent/` 独立演进。

## 快速开始

```bash
pnpm --filter @waw/tui build
pnpm --filter @waw/tui start        # 交互式启动（需真实终端，不支持重定向）

# 已装机入口（本机）
waw-tui
```

无任何后端依赖；在哪个目录启动，工作区根就是哪里（AGENTS.md 自动向上收集）。

**LLM 配置**（二选一，env 优先；都不配 → stub 演示模式，可完整体验工具循环）：

```jsonc
// ~/.waw/tui/config.json（用户级，含 API Key，不入仓库）
{
  "llm": {
    "apiKey": "sk-…",
    "baseUrl": "https://api.deepseek.com/v1", // 可选
    "model": "deepseek-chat", // 缺省 gpt-4o-mini
    "wireFormat": "openai_chat", // openai_chat | anthropic_messages | openai_responses
    "temperature": 0.7, // 可选
    "reasoningEffort": "medium", // off/low/medium/high，可选
  },
}
```

或环境变量 `WAW_LLM_API_KEY` / `WAW_LLM_BASE_URL` / `WAW_LLM_MODEL` / `WAW_LLM_WIRE_FORMAT` / `WAW_LLM_TEMPERATURE` / `WAW_LLM_REASONING_EFFORT`（逐项覆盖 config.json）。

## 界面与操作

```
 ❯ 你好，帮我看看这个项目            ← 用户输入（Enter 发送）
 ● assistant                          ← 流式回答（完成后固化进 scrollback）
 ● shell::exec  在工作区执行 shell…   ← 工具调用：bullet + 名称 + description
 │  ⎿ pwsh 7 · 1.2s · 退出码 0            ← 状态 + 耗时 + 折叠输出
 ────────────────────────────────────     ← 工具调用之间的分割线
 ⋯ thinking（灰色斜体，流式）
 ── HITL ─────────────────────────────    ← 审批/提问弹层
 [Y] 批准 / [n] 拒绝 / [Esc] 取消
 ● deepseek-chat · 会话标题 · 运行中    ← 底部状态栏（stub 模式黄牌警示）
 ❯ _                                       ← 输入行
```

| 按键                | 作用                                                        |
| ------------------- | ----------------------------------------------------------- |
| `Enter`             | 发送消息                                                    |
| `Esc`               | 中断当前运行（AbortController，工具内竞速生效）             |
| `Ctrl+C`            | 运行中 = 中断；空闲 = 退出确认（再按一次退出）              |
| `Ctrl+D`            | 退出（运行中先中断再退出）                                  |
| `Ctrl+O`            | 展开/折叠最近一个工具调用的完整输出                         |
| 审批弹层 `y` / `n`  | shell 黑名单命令批准 / 拒绝                                 |
| 鼠标滚轮 / `PageUp` | 翻页（**终端原生 scrollback**，pwsh/Windows Terminal 自带） |

> 退出语义（用户确认）：**退出即中断**——运行中的 run 先 abort，不留后台任务；已落盘进度不丢。

## 斜杠命令

| 命令          | 作用                                   |
| ------------- | -------------------------------------- |
| `/new [标题]` | 新建会话并切换                         |
| `/resume`     | 列出可恢复会话；`/resume <序号         | id>` 恢复 |
| `/clear`      | 清屏（重置滚动缓冲）                   |
| `/tools`      | 列出当前可用工具（验证插件接口注册面） |
| `/help`       | 显示帮助                               |

运行中发送的普通消息**不丢弃**：进入运行队列（actionQueue），当前 run 本轮 LLM 调用前合并重发（真正的插队，非排队等下一 run）。

## 会话历史（本地 JSONL）

- 落盘位置 `~/.waw/tui/sessions/<id>.jsonl`：首行 meta（标题/时间/工作区根），其后每行一条消息。
- 每次 LLM 轮次结束（`onMessagesUpdate`）全量重写，中断/退出不丢已完成的轮次。
- 启动自动恢复**最近**一条会话并回显快照（user/agent/tool 块，工具结果按 callId 归属封口）；thinking 不落盘无法恢复。
- 标题 = 首条用户消息前 40 字符；`/resume` 按更新时间倒序列表。

## 环境变量

| 变量                   | 说明                                           | 默认                       |
| ---------------------- | ---------------------------------------------- | -------------------------- |
| `TUI_CONFIG_DIR`       | 用户级配置目录                                 | `~/.waw/tui`               |
| `TUI_LOG_FILE`         | 日志落盘路径；`''` 关闭                        | `<configDir>/logs/tui.log` |
| `WAW_LLM_*`            | LLM 配置（见上）                               | —                          |
| `WAW_SHELL_POLICY`     | shell 三态：`ask`/`allowCustomCwd`/`whitelist` | `ask`                      |
| `WAW_WS_ROOT`          | shell 工作区根（缺省进程 cwd）                 | 进程 cwd                   |
| `WAW_SHELL_EXECUTABLE` | pwsh 之外的 shell 兜底（如 `cmd`）             | pwsh                       |
| `WAW_PWSH_PATH`        | 指定 pwsh 可执行路径                           | PATH 解析                  |
| 其余 `LOG_*`           | 与后端同契约（`@waw/logger`）                  | —                          |

> TUI 日志只落盘不写 stdout（会破坏 Ink 渲染）；排查用 `LOG_LAYERS=run,tool` 后 grep requestId。

## 模块边界

```
tui/src/
  cli.ts        入口：副作用 logging → render(<App/>) → waitUntilExit → 退出码
  runtime.ts    单例装配：loadConfig → createComposition → RunController
  config/       env + config.json → 配置对象（单职责：解析+默认值）
  logging/      @waw/logger 接入 + 落盘默认值（TUI 唯一日志出口）
  agent/        agent 内核（fork 自 agent-service@8cce5c34，独立演进）：
    composition.ts  createComposition：registry + 工具注册 + LLM 解析 + runner 装配
    runner.ts       主循环：LLM 流 → 工具调用 → HITL → 回喂 → 结束契约（async generator）
    llm.ts          resolveLlm（config.json + WAW_LLM_* env）→ @waw/llm-compat 透传
    stub-llm.ts     无 apiKey 降级：echo 工具循环演示
    approval.ts     shell 审批 gate（SHELL_APPROVAL_REQUIRED payload → HITL）
    action-queue.ts 运行中插队队列（用户消息合并重发）
    turn-end.ts     WAW_TURN_END_JSON 流式过滤 + nudge
    system-prompt.ts CLI 身份 + 工具铁律 + AGENTS.md reminder
    agents-md.ts    AGENTS.md/CLAUDE.md 向上收集（到 .git 停）
    run-shell.ts    pwsh 原生执行（EncodedCommand/UTF-16LE/树杀/截断）
    tools/          ToolRegistry（即 CLI 插件接口）+ shell/fs/echo/ask_human
  local/        history.ts：会话 JSONL 存取 + resume 块快照（纯逻辑）
  state/        zustand stores（chat 滚动块 / run-controller 驱动）
  ui/           Ink 组件（App/Chat/ToolCallBlock/HitlPrompt/StatusBar/…）
  theme.ts      颜色/符号常量
tui/test/       逻辑单测（runner 全链/策略门/pwsh 双套/store/命令/history/配置）
```

### 内置工具面（v1）

| 工具              | 说明                                                     |
| ----------------- | -------------------------------------------------------- |
| `shell::exec`     | pwsh 原生执行（黑名单→HITL 审批；cwd 强制落工作区根）    |
| `fs::read_file`   | 读工作区内文件（路径围栏 resolvePathAgainstRoots）       |
| `fs::write_file`  | 写文件（默认创建父目录；围栏同上）                       |
| `misc::echo`      | stub 演示用（真实模型下无意义，保留演示工具循环 UI）     |
| `misc::ask_human` | 向用户提问（HITL，runner 拦截为 human_in_the_loop 事件） |

**插件接口 = ToolRegistry**：外部代码拿到 `composition.registry` 后 `register(def, handler)` 即扩展工具；system prompt 的工具目录与 `toOpenAiTools()` 每轮从 registry 现取，注册即生效。

## Windows pwsh 适配

`shell::exec` 的 pwsh 原生化与 agent-service 同源（fork 前是 `be1d8d30` 批次 A-D，fork 后独立维护）：

- argv 直启 pwsh（`-NoProfile -NoLogo -NonInteractive -EncodedCommand`，UTF-16LE Base64——无引号歧义/注入面），`windowsHide` 不弹窗。
- `WAW_SHELL_EXECUTABLE` / `WAW_PWSH_PATH` 可覆盖；cmd 兜底分支。
- 脚本前导：`[Console]::OutputEncoding=UTF8`（防中文 GBK 乱码）+ `$ErrorActionPreference='Stop'` + `exit $LASTEXITCODE`（退出码保真）。
- 超时/中断树杀 `taskkill /PID <pid> /T /F`（先于 child.kill，防孙进程持有管道挂死）。
- `shell-policy` 含 win32 黑名单（diskpart / del /s / Remove-Item -Recurse / reg delete / format 等，命中走 HITL 审批；`whitelist` 策略=拒绝一切 shell）。
- 工具 description 注入「Windows 走 pwsh 7+」语法提示，模型据此写 PowerShell 语法。
- Linux/macOS 路径（bash / detached 进程组）不变。

## 已知边界（v1）

- 工具面仅 shell/fs/ask_human；其余工具族（web-search、e2b、browser-use、workflow…）后续经插件接口接入。
- 无附件上传、无上下文压缩（超限靠 LLM 供应商自身报错）。
- thinking 块不落盘，resume 后不可回看；工具输出折叠视图内不做独立 pager（靠终端 scrollback）。
- stub 演示模式仅验证 UI 与工具循环，不产出真实推理。
