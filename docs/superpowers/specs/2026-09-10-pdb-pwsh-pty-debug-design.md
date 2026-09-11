# pdb — pwsh+node-pty 交互调试环境设计

> 对象：独立调试工具（非 `@waw/tui` 内建）。用于运行/调试**交互式命令行程序**（如 `claude` cli、其它交互 TUI），
> 给它们一个虚拟 TTY（ConPTY），实时看到整屏「页面」、键盘输入，并能**抓取/回放**屏幕快照。
> 起因（用户）：需要一个「可视且可交互的 pwsh 进程 + 完整页面 UI」，不是测试 pwsh 命令输出，而是调试在 pwsh 中执行的交互式命令。

## 0. 目标与非目标

- **目标**：`pdb` 交互式启动目标程序进 ConPTY；实时呈现其整屏；键盘透传；带标签快照 + 回放；支持多个/连续运行；交互态与编辑器态可切换。
- **非目标**：不做 ANSI 语义解析（屏幕状态重建靠**原始字节回放**）；不做多会话分屏/窗口管理（后续可扩展）；不接入 `@waw/tui`；不解析/翻译目标程序内容。

## 1. 交付位置与依赖

- 目录：`tools/pdb/`（**不进 pnpm workspace**，避免 Q71 `allowBuilds` 白名单与 node-pty 原生编译污染主工作区）。
  - `pdb.ps1` —— pwsh 交互环（入口 `./tools/pdb/pdb.ps1`）。
  - `pdb-pty.mjs` —— node-pty 服务器（JSON-Lines 协议）。
  - `package.json` —— 声明 `node-pty` 依赖（标准包；Windows 需 node-gyp/VS build tools，用户确认可接受）。
  - `README.md` —— 用法/命令/示例。
- 依赖装法：在 `tools/pdb/` 内 `npm install`（独立安装；不写进根 workspace 锁文件）。
- 运行时：无需联网；需要 `pwsh`（已 7.6.6）、`node`、Windows 10 1809+（ConPTY）。当前人在 Windows Terminal 中运行。

## 2. 架构

```
目标程序(claude cli / 任意交互程序)
        ⇅ ConPTY
pdb-pty.mjs (node-pty.spawn)   <- 入站 {input|resize|spawn}
        ⇅ (stdin/out JSON-Lines)
pdb.ps1 (交互环: 命令解析/页面/快照/回放/键盘转发)
        ⇅ 原样写回
真实终端 (用户看到的整屏「页面」)
```

- **`pdb-pty.mjs`（底层）**：`node-pty.spawn(program, args, { cols, rows, cwd, env })`。
  - 协议（stdio，JSON-Lines，每行一个 JSON）：
    - 入站：`{"type":"spawn","program","args","cols","rows","cwd","env"}` / `{"type":"input","data"}` / `{"type":"resize","cols","rows"}` / `{"type":"kill"}`。
    - 出站：`{"type":"output","data","ts"}` / `{"type":"exit","code"}` / `{"type":"error","message"}`。
  - **不解析 ANSI**：`output` 透传原始字节；快照/回放依赖原始输出序列。
  - 支持一次 `spawn`（单目标）；新 spawn 前先 kill 旧的（若仍在运行）。

- **`pdb.ps1`（pwsh 交互环）**：
  - `pdb>` 提示读行（PSReadLine 可用）；解析命令。
  - `run <program> [args…]`：启动底层服务器 → spawn 目标 → 进入**透传态**。
  - 透传态：把目标 `output` 原样写入当前终端；把当前终端原始输入输送给目标（键盘直通）；同时把 `output` 追加进内存 `$screen` 缓冲（按标签快照/写文件）。
  - **Ctrl-x 检测**：透传态中 pwsh 扫描输入字节流，遇到 `0x18`（Ctrl-X）前缀即停止透传，进入一小段命令态（`d`/`q`/`r` 等）；其它字节一律原样转发给目标（含 Ctrl-C、方向键、滚轮 → 目标程序自身语义）。这样键盘直通与 detach/quit 不冲突。
  - 透传态退出：`Ctrl-x d`（detach，回 `pdb>`，屏幕缓冲保留）、`Ctrl-x q`（quit 目标 + 回 `pdb>`）、目标自身退出（收到 `exit` 事件，回 `pdb>` 并告知退出码）。
  - 编辑器态命令：`snapshot [name]`、`replay <name|last>`、`resize <cols>x<rows>`、`pause`/`resume`、`history`、`exit`。

## 3. 关键行为与状态机

- 状态：`pdb>`（空闲/编辑）⇄ `run`（透传）。
- **嵌套终端态（难点）**：`run` 时进入透传，把目标所有 escape（含 alt-screen 进出、1007 alternate scroll）透明转发给真实终端；`detach`/`exit`/目标退出时，pdb 需**恢复自身页面**——清屏（或退出 alt-screen）并重绘 `pdb>` 页面，避免目标程序的 alt-screen 吃掉 pdb 的 UI。
- 快照/回放：快照 = 累积的 `$screen` 原始字节（+ 当时 cols/rows）；`replay` = 进入临时 alt-screen（或清屏）后**原样重发**该字节段 → 目标整屏重现（用于冻结/回看/对比）。回放结束按 `q` 或自动返回 `pdb>`。
- 多目标连续运行：`detach` 后再 `run` 新目标（旧屏幕缓冲按名字保留，不自动覆盖）。

## 4. 错误处理

- spawn 失败（程序不存在/权限/信号）：`pdb-pty` 出 `{"type":"error",...}` → pwsh 侧 `Write-Error` + 单行回执，状态回 `pdb>`。
- 目标退出：出 `exit` 事件 → pwsh 记录退出码、告知、回 `pdb>`。
- 快照/回放文件 IO 失败：捕获并回执（不中断交互环）。
- Ctrl+C：透传态转发给目标程序；`pdb>` 态清空当前输入行（不退出）。
- 底层服务器进程异常退出：pwsh 侧检测子进程消失 → 提示并回到 `pdb>`（或重建，若中途损坏则报错）。

## 5. 测试

- `pdb-pty.mjs`：用 `node:test`（或 vitest）——
  - spawn 一个打印并退出的简单命令（如 `pwsh -NoProfile -Command "'hi'"`），断言收到 `output` 且含 `hi`、随后 `exit` code 0。
  - `resize` 调用不报错且改变 pty 尺寸（可用一个打印 `$Host.UI.RawUI.WindowSize` 的 pwsh 断言）。
  - spawn 不存在程序 → 断言收到 `error` 事件。
  - 单测不依赖真实 TTY（纯 JSON-Lines 驱动）。
- `pdb.ps1`：命令解析、快照存/取、回放序列、状态转移抽成纯函数（`pdb-core` 部分），用 Pester 或 pwsh 内最小断言覆盖：
  - 命令解析（`run`/`snapshot`/`replay`/`resize`/`exit` 等）。
  - 快照按名字存取、`replay` 序列指向正确字节段。
  - 状态机：`run→透传→detach→pdb>`；目标退出回 `pdb>`。
- 数据流 dry-run：提供 `-DryRun`/无 TTY 模式，把输出的原始字节写进日志文件，便于 CI/无终端验证「目标程序输出 → pwsh 缓冲 →（回放）重建」不丢字节。
- TDD：先写底层协议单测再加交互层。

## 6. 验收（人工）

1. `pwsh ./tools/pdb/pdb.ps1` → 出现 `pdb>`。
2. `pdb> run claude` → claude cli 完整 UI 出现，键盘/方向键/滚轮可用，光标可交互。
3. `Ctrl-x d` → 回 `pdb>`，屏幕保留；`pdb> replay last` → claude cli 整屏重新出现（冻结/回看）。
4. `pdb> run pwsh` → 起一个交互 pwsh 页面，可输入命令看输出；`exit` 或 `Ctrl-x q` 正常回到 `pdb>`。
5. `resize 120x40` 改变页面尺寸；`snapshot` 标签存取无误。
6. spawn 不存在程序（如 `run nope`）→ 单行错误回执，不崩溃。
