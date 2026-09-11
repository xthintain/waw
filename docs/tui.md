# TUI 独立 CLI Agent（`@waw/tui`）

终端里的**独立 AI agent**（claude CLI / grok-build 形态）：不依赖任何后端服务，进程内自带 agent 运行时（fork 自 agent-service 最小闭环）——直连 LLM API、本机 pwsh 工具执行、HITL 审批、会话 JSONL 落盘与恢复。设计风格仿 grok-build（工具调用块 + 分割线 + 折叠截断）；界面为**全屏 alt-screen 接管**（vim/htop 形态，2026-09 设计定稿）：顶栏/底栏钉物理边缘，中间视口承载全部历史并按当前列宽折行，滚轮与 PgUp/PgDn 内部滚动。

> 形态变更：此前 TUI 是连接 gateway/agent-service 的「平台瘦客户端」（登录 + WS 转发）。2026-09 起改为纯独立 CLI，登录/WS/ApiClient 全部移除，agent 内核 fork 进 `tui/src/agent/` 独立演进。

## Agent 内核 → UI 事件契约（AgentEvent）

前端渲染层由**类型化事件流**驱动，而非硬编码路径。`tui/src/feed/events.ts` 定义判别联合 `AgentEvent`：`block` / `state` / `metrics` / `hitl` / `hitlDone` / `pluginMount` / `pluginStatus` / `pluginUnmount`。`Feed` 接口（`tui/src/feed/feed.ts`）只暴露 `subscribe` / `run(prompt)` / `respond(id, answer)` / `cancel`；默认 `localFeed()` 是 **stub 内核**——首次 `subscribe` 即发射 `pluginMount`（挂载 `defect` 三槽位）+ `metrics` 基线，`run` 时发射 `state('run') → block(open/text/meta/close) → state('done')`。

`App`（`tui/src/app.tsx`）只订阅一次 `feed.subscribe(e => mapAgentEvent(e, dispatch, host))`；纯映射器 `mapAgentEvent`（`tui/src/feed/mapper.ts`）把每个事件转为 reducer 动作或 `PluginHost` 调用，因此**插件生态由内核事件驱动**（`defect` 经 `pluginMount` 挂载为顶栏小部件 / 右 dock 面板 / overlay，无硬编码 `registerDefect` 路径）。HITL 亦经事件接线：`hitl` → reducer `setHitl` → 渲染 `HitlPrompt`；提交栏拦截 pending HITL，经 `feed.respond(id, answer)` 回传，`hitlDone` 清空。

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
    "contextTokens": 128000, // 可选：顶栏 ctx 计量分母（缺省只显示用量）
  },
}
```

或环境变量 `WAW_LLM_API_KEY` / `WAW_LLM_BASE_URL` / `WAW_LLM_MODEL` / `WAW_LLM_WIRE_FORMAT` / `WAW_LLM_TEMPERATURE` / `WAW_LLM_REASONING_EFFORT` / `WAW_LLM_CONTEXT_TOKENS`（逐项覆盖 config.json）。

## 界面与操作

界面文案**全部英文**（v3 决策）。**全屏 alt-screen 接管**：Ink 7 `alternateScreen` 渲染，顶栏/底栏钉物理边缘，帧高恒等于终端行数（`layout.frameLayout` 是唯一事实源）。三段：

```
W · A · W  web-agent cli                    desktop-vscode ↑5   ctx 48.2k/200k
──────────────────────────────────────────────────────────────────────────────
 (视口：全部历史按当前列宽折行；不足一屏时顶部补空行，内容贴钉固区)
 ❯ review the tui status bar design
 ✻ user wants the chrome reviewed…
 ● shell::exec  pwsh -Command "Get-ChildItem tui/src/ui"   done · 1.4s
   ⎿ Directory: D:\gitRepo\web-agent\tui\src\ui
──────────────────────────────────────────────────────────────────────────────
 ⠋ shell::exec  del /s /q C:\temp\scratch  (Run a PowerShell command…)
 ╭──────────────────────────────────────────────────────╮
 │ ⚑ Shell command approval                             │
 │ command: del /s /q C:\temp\scratch                   │
 │ The model wants to run a destructive command…        │
 │ [Y] approve    [n] deny    Esc interrupt             │
 ╰──────────────────────────────────────────────────────╯
 ❯ _                                      ← 真实终端光标（IME 候选框锚定）
 ● deepseek-chat  cli design  ⠋ running · Esc to interrupt  /help
```

- **顶栏（钉固 1–2 行）**：`W · A · W` 虚影词标（灰阶 ghost + ember interpunct；运行中 A 点亮 accent 蓝）+ 副标；右段 git 分支/领先（零 spawn 读 `.git/HEAD`，ahead 每 run 刷新）+ `ctx 用量/窗口`（char/4 估计，窗口 `contextTokens`，水位 ≥60% 黄 / ≥85% 红）。
- **视口（中间窗口）**：全部已完成块按当前列宽折行（`viewport-lines` CJK 宽字符感知），不足一屏顶部补空行；**历史超出视口 → 滚轮回看**。块样式：用户消息 = **前后两道全宽分页线 + 中间涂底色**（`bg_highlight`，与输入行视觉彻底隔离）、正文 agent、`✻` 思考、`●` 工具块（`⎿` 递进输出，连续工具块间全宽 dim 分割线）、`⚑` HITL 记录、`·`/`✗` 系统行。
- **钉固区（底段）**：流式尾巴（流式时优先占满剩余行，置顶期给问题块让位）+ 运行工具行 + HITL 弹层 + 输入行 + 状态栏。
- **置顶与折叠（用户设定，完整闭环）**：
  1. **发送 → 置顶**：问题块钉在视口顶（底色带 + 双分页线），回答流与工具调用在下方正常展开（帧预算给置顶块保底，尾巴让位）；运行中插队的消息开新交换、不抢钉。
  2. **完成 → 折叠**：run 结束时整段交换自动折叠为**两行存根**（`❯ 问题` 底色行 + 摘要行），视口回底。**存根自视口顶向下对齐**（顶部对齐——新交换在下方追加、旧存根向上翻页，视口顶下方留白）。resume 载入的历史交换默认全折叠。
  3. **顺带总结**：run 结束后向模型发一个 fire-and-forget 的小请求，一段话总结本交换——回填存根摘要行（`⋯ 总结 · Ctrl+E expand`）；无 LLM（stub）或失败回退行数统计（`⋯ N lines · M tools · Ctrl+E expand`）。
  4. **右侧标尺（minimap）**：视口右侧 3 列标尺——每段完成的交换一行 `--`（贴近其存根行；内容超屏后按比例压缩，**翻页出屏仍可见**），实况交换 `==`，可滚动时以 `│` 示出当前视口窗位。
  5. **展开（Ctrl+E）**：展开目标 = 视口顶最近的交换；首屏 = 恰一页（自尾部物化），顶部以 `⋯ +N lines` 标记示出未载入量。**键盘触发而非鼠标点击**：点击需重开鼠标上报，会吃掉拖选复制。
  6. **分块懒加载**：向上滚到标记行 → 自动增载 **12 页**（标记上移出视口即停；增载内容插在视口之上，加载时画面不跳）。再按 Ctrl+E 收起。
- **宽度断点**：<78 列隐藏 ↑ahead，<64 列隐藏副标，<56 列隐藏 ctx；右段/状态栏/输入行超宽整行 clip（`clipLine`），**任何单行元素不换行**——帧高恒定是全屏形态的硬约束。
- **状态栏**：`● 模型`（stub 黄牌）+ 会话标题 + `⠋ running · Esc to interrupt` + `/help`。

### 滚动模型与尺寸跟随

- **滚动**：`scrollOffset`（视口底之上行数，**0 = 自动跟随最新**）；↑/↓ ±3 行、PgUp/PgDn ±视口高；上滚回看、发消息自动回底。滚轮走 **alternate scroll（DECSET 1007）**：alt-screen 下终端把滚轮转成 ↑/↓ 方向键——**不占用鼠标**，终端原生拖选/复制直接可用（旧 SGR 上报方案会吃掉拖选，已弃用）。
- **resize / 最大化 → 全量重排**：所有内容在 React 状态里，`useWindowSize()`（SIGWINCH）触发 → 按新列宽重折行（逐块指纹缓存）→ 视口重切片 → 帧重算。这是「触发式检查器」的落地：没有任何 append-only 固化内容。
- **输入与 IME**：`useCursor` 把真实终端光标钉到输入插入点（Ink 7 该钩子即为此设计），中文输入法候选框锚定正确；输入按列宽尾截断（append-only 输入，光标恒在末尾）。
- **重绘纪律**：TopBar/StatusBar selector 订阅；行级 memo + 逐块折行缓存（resize/expanded/released 变指纹才重算）；每 80ms spinner 帧只重绘所在行（帧高恒定无闪烁）；git/ctx 只在 bootstrap 与 run 结束刷新，绝不逐帧 spawn。
- **降级**：极端小屏（钉固区+HITL 超过行数）时帧高溢出由 Ink 满屏帧路径兜底（底锚渲染），只影响钉框精度不破坏输出。

| 按键                           | 作用                                                                    |
| ------------------------------ | ----------------------------------------------------------------------- |
| `Enter`                        | 发送消息                                                                |
| `Esc`                          | 中断当前运行（AbortController，工具内竞速生效）                         |
| `Ctrl+C`                       | 运行中 = 中断；空闲 = 退出确认（再按一次退出）                          |
| `Ctrl+D`                       | 退出（运行中先中断再退出；退出即恢复主屏与鼠标模式）                    |
| `Ctrl+O`                       | 展开/折叠最近一个工具调用的完整输出                                     |
| `Ctrl+E`                       | 折叠 ↔ 展开视口顶最近的**交换**（展开首屏一页，上滚自动分块加载 12 页） |
| 滚轮 / `↑` `↓` / `PgUp` `PgDn` | **内部滚动**回看历史（offset 0 = 跟随最新；发消息自动回底）             |
| 鼠标拖选                       | **终端原生选择复制**（滚轮经 1007 转方向键，鼠标不被占用）              |
| 审批弹层 `y` / `n`             | shell 黑名单命令批准 / 拒绝                                             |

> 退出语义（用户确认）：**退出即中断**——运行中的 run 先 abort，不留后台任务；已落盘进度不丢。退出统一恢复终端（主屏 + 光标 + 关闭鼠标上报）。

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
    tools/          ToolRegistry（即 CLI 插件接口）+ 17 工具面（shell/fs/echo/apply_patch/tool::*/plugin::*）
    plugin-hub/     PluginHubService：MCP stdio 生命周期（bootstrap 检查/惰性拉起/闲置回收/dispose）+ PluginHubStore
  local/        history.ts：会话 JSONL 存取 + resume 块快照（纯逻辑）
  state/        zustand stores（chat 块 + 滚动 offset / run-controller 驱动）+ git-status.ts（零 spawn 分支）
  ui/           全屏渲染层：
                chat-view.tsx    视口 + 钉固区装配（帧高恒等式 + 键位 + useCursor）
                viewport-lines.ts 纯函数管线：块→segment→CJK 折行→切片/clip（唯一渲染源，可测）
                layout.ts        帧预算 frameLayout + 宽度断点（纯逻辑，可测）
                top-bar/status-bar/hitl-prompt/running-tool-row/line-view/spinner
                text-input.tsx   useLineInput（显示与光标由 ChatView 统一）
  theme.ts      颜色/符号常量（ghost 灰阶 / ember / ctx 水位 / 用户消息隔离区底色）
tui/test/       逻辑单测（帧预算/视口管线/帧高 smoke/store/runner 全链/pwsh 双套/history/配置）
```

### 内置工具面（v1，共 17 个）

| 工具                | 说明                                                                    |
| ------------------- | ----------------------------------------------------------------------- |
| `shell::exec`       | pwsh 原生执行（黑名单→HITL 审批；cwd 强制落工作区根）                   |
| `fs::read_file`     | 读工作区内文件（路径围栏 resolvePathAgainstRoots）                      |
| `fs::write_file`    | 写文件（默认创建父目录；围栏同上）                                      |
| `misc::echo`        | stub 演示用（真实模型下无意义，保留演示工具循环 UI）                    |
| `misc::ask_human`   | 向用户提问（HITL，runner 拦截为 human_in_the_loop 事件）                |
| `cmd::apply_patch`  | 应用补丁（unified diff 走 git apply；Codex `*** Begin Patch` 本地应用） |
| `tool::search`      | 搜索已发现的扩展工具简要（不含内置）                                    |
| `tool::load`        | 加载扩展工具详细用法到本轮上下文并加入 tools[]（拉起外部进程）          |
| `shell::register`   | 注册临时 shell 模板工具（`{{arg}}` 插值，本轮自动 load）                |
| `shell::disable`    | 临时禁用本会话工具广告（不可禁用元工具）                                |
| `shell::enable`     | 重新启用此前禁用的工具（空则启用全部）                                  |
| `shell::list`       | 列出本轮工具广告状态（enabled / disabled / advertised）                 |
| `plugin::list`      | 列出插件 Hub（loaded / useCount / toolCount）                           |
| `plugin::configure` | 更新已安装插件配置（name/description/env；version 仅记录元数据）        |
| `plugin::reload`    | 重载插件（传 id 重载单个；不传重载全部已拉起进程）                      |
| `plugin::uninstall` | 断开 MCP + 移除 Hub 元数据 + 删除安装目录（仅限插件安装根内）           |
| `plugin::import`    | 从 Claude（.mcp.json）/ Codex（config.toml）配置文本导入 stdio MCP      |

**插件接口 = RunToolSurface 广告面 + PluginHubService**：外部代码拿到 `composition.registry` 后 `register(def, handler)` 即扩展工具；对模型可见的广告面由 `RunToolSurface` 控制（内置工具始终完整 schema；扩展工具需 `tool::load` 广告后才进 `tools[]`），扩展工具进程生命周期（stdio 子进程启动/闲置回收/退出清理）由 `PluginHubService` 管理——启动只检查不拉起，`tool::load`/实际调用才启用，退出时 `RunController.shutdown()` 触发 `hub.dispose()` 关全部子进程。插件元数据落 `~/.waw/tui/plugins.json`，本地目录安装落 `~/.waw/tui/plugins/`（`config.json` 的 `plugins` 段可覆盖两路径；`MCP_SERVERS` 环境变量提供只读 env MCP 配置）。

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

- 工具面 17 个（内置 6，含 cmd::apply_patch + 元工具 11：tool::* 2 / shell::* 管理 4 / plugin::* 5），其余工具族（web-search、e2b、browser-use、workflow…）后续经插件接口接入；npm 市场安装、skill（frontmatter）类型仍不支持，只能本地目录安装 / 配置文本导入 stdio MCP。
- 无附件上传、无上下文压缩（超限靠 LLM 供应商自身报错）；ctx 计量为 char/4 估计，非供应商精确 usage。
- **复制/选区**：滚轮经 alternate scroll（1007）转方向键，鼠标完全不被占用——**直接拖选/复制**（终端原生）；退出后主屏无会话内容（alt 缓冲语义），全量历史在 `~/.waw/tui/sessions/*.jsonl`（`/resume` 可回看）。
- **内存回收**：200 块窗口外的旧工具块释放输出正文（视口上滚可见 released 标记，全量在会话 JSONL）。
- thinking 块不落盘，resume 后不可回看；工具输出折叠视图内不做独立 pager（Ctrl+O 展开或调宽终端）。
- 输入 v1 仅尾部追加 + Backspace 删尾（无中途编辑/历史输入）；极窄终端（<20 列）下顶栏右段/副标自动隐藏。
- stub 演示模式仅验证 UI 与工具循环，不产出真实推理。
