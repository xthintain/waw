# TUI 改造：纯独立 CLI agent（v1 最小内核 + 插件接口预留）

> 状态：待用户最终确认
> 日期：2026-09-07
> 决策链（三次修订，全部记录）：
> ① 用户拍板「纯独立 CLI」，放弃连平台
> ② 用户修订「把 agent-service 复制一份到 tui 文件夹中来改，不走跨包复用」
> ③ 用户裁剪 v1 范围（2026-09-07）：「先把基础的内置工具集成到 cli，只实现 pwsh 基础命令执行、读写，slash 命令实现 /new /resume 这些不涉及其他因素的。我打算其他工具通过 cli 的插件接口去实现」
> 复制来源：`services/agent-service/src` @ desktop-vscode 当前 HEAD（执行时记录精确 commit）

## 目标

`tui/` 从「平台瘦客户端」改为**纯独立 CLI agent**：把 agent-service 运行时的**最小闭环复制**为 `tui/src/agent/`（fork，进程内直驱），v1 只带 pwsh 执行 + 文件读写两个内置工具，其余工具留给插件接口。免后端栈、免登录，像 Claude Code 一样开箱即用。

## v1 范围（用户裁剪）

| 含           | 内容                                                                                                                                                                                   |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| agent 主循环 | runner 进程内直驱：`for await (const ev of runner.run(params))` → chat-store（`AgentStreamEvent` 契约不变）                                                                            |
| 内置工具     | `shell::exec`（pwsh 原生执行 be1d8d30：argv + -EncodedCommand + UTF8 + taskkill 树杀 + 黑名单 + HITL 审批 Y/n）；`fs::read_file` / `fs::write_file`（本机、workspace root = 启动 cwd） |
| slash 命令   | `/new`（新会话）`/resume`（列出+切换历史会话）`/clear` `/help` `/tools`（列注册工具，验证插件面）                                                                                      |
| 插件接口     | **ToolRegistry 即扩展点**（`register(ToolDefinition, handler)`，内置工具自身就这么注册）——文档说明注册方式；文件式/MCP 式插件加载列为后续                                              |
| LLM          | `~/.waw/tui/config.json` + `WAW_LLM_*` env（与 VS Code 宿主同名）；无 apiKey → stub-llm 演示模式 + 警示块                                                                              |
| 会话         | LlmMessage[] 历史 + JSONL 落盘 `~/.waw/tui/sessions/`；重启自动恢复最近会话                                                                                                            |

**不做（后续经插件接口）**：workflow、plan/goal、subagent、search-context、plugin-hub（MCP 市场）、remote、e2b/dockerode/tree-sitter 等云沙箱/重依赖工具、`fs::stat_path` 等。

## 复制面（最小闭环 ~12 文件，以 tsc 驱动收敛）

```
tui/src/agent/
├── runner.ts           ← agents/agent-runner.ts        【改】剥离 @nestjs/common 装饰器为普通类
├── turn-end.ts         ← agents/turn-end-protocol.ts   纯函数，shared-types 依赖
├── approval.ts         ← agents/tool-approval-hitl.ts   【改】只留 shell 审批 gate
├── system-prompt.ts    ← agents/agent-system-prompt.ts  【改】CLI 版身份（去平台/多用户语料）
├── agents-md.ts        ← agents/agents-md.ts           AGENTS.md 项目指引读取（若 runner 依赖则保留）
├── llm.ts              ← business/llm-provider 契约 + cli/llm-from-env 模式【改】接 config.json
├── stub-llm.ts         ← business/stub-llm.ts           无 key 演示模式
├── run-shell.ts        ← shared/run-shell.ts            【改】去 cgroup/systemd-run 分支
├── tools/
│   ├── registry.ts     ← tools/tool-registry.ts         ToolDefinition/ToolContext/ToolRegistry（插件接口）
│   ├── executor.ts     ← tools/tool-executor.ts
│   ├── shell-policy.ts ← settings/shell-policy.ts       【改】logger 接 TUI 侧
│   ├── shell.tool.ts   ← cli/shell-policy.ts 的 policy handler + shell::exec def
│   └── fs.tools.ts     ← tools/workspace-fs.tools.ts    【改】只留 read_file/write_file，去远端 RPC 分支
└── composition.ts      ← stdin-server 装配模板【改】去 stdio 循环：registry+runner+工具注册+策略门
```

- 每个文件头注「复制自 agent-service@<commit>，fork 后独立演进」
- **依赖新增≈0**：不引入 Nest/Prisma/MCP SDK/e2b/dockerode/tree-sitter（Q71 守住）；tsc 收敛后如实记录实际新增

## TUI 侧改动

**删除（瘦客户端层）**：`src/api/`、`src/ws/`、`src/state/auth-store.ts`、`src/ui/login-view.tsx`、`src/state/session-controller.ts`、`test/ws-envelope.test.ts`、`test/api-client.test.ts`

**新增**：

- `src/local/history.ts` — 事件流 → LlmMessage[] 构建（user / assistant+tool_calls / tool）+ JSONL 存取 + resume
- `src/state/run-controller.ts` — send（命令→本地；消息→runner.run+history）/ interrupt（AbortController 直达）/ respondHitl（onHtl Promise 桥）/ shutdown

**修改**：

- `src/config/env.ts` — 去 baseUrl/wsUrl；加 configDir/sessionsDir/workspaceRoot（启动 cwd）
- `src/state/chat-store.ts` — `wsState`→`runnerState`；去 memory_sync hydrate 与 `tool_call{tool:'session'}` 伪调用分支
- `src/ui/app.tsx`（去 login 直进 ChatView）、`status-bar.tsx`（runner 状态+模型名+工具计数）、`chat-view.tsx`（run-controller 接线）、`commands.ts`（/new /resume /clear /help /tools）
- `src/cli.ts`、`src/runtime.ts` — 装配 composition

## 测试

- 移植：`run-shell-win32.test.ts`、`shell-policy-win32.test.ts`（pwsh 行为铁律）
- 新增：composition 冒烟（stub-llm 进程内 echo 工具循环）、history 构建+JSONL、llm-config、run-controller（FakeRunner）、chat-store 18 例适配

## 文档

- `docs/tui.md` 重写（独立 CLI：配置、命令、插件接口说明、fork 来源）
- `docs/project-principles.md` 形态变更 + v1 范围决策 + fork 维护约定（agent-service 侧修复不再自动同步）
- `CLAUDE.md` tui 行更新；`waw-tui.cmd` 不变

## 影响面（Q74）

- `tui/`：workspace 叶子，无外部 importers；体积 ~3k → ~6-8k 行（最小闭环）
- `agent-service` / `@waw/llm-compat` / `@waw/shared-types`：零改动
- codemap blast-radius 不可用（ast-grep 缺失），Grep 直查结论

## 回滚

- Commit 1：`tui(agent): 复制 agent-service 最小运行时闭环（fork 来源 <commit>）`
- Commit 2：`tui(agent): 进程内接线 + UI 适配 + 配置/历史 + 测试`
- Commit 3：docs 更新
- 各自独立 revert；瘦客户端代码在 git 历史可找回

## 验证

1. `pnpm --filter @waw/tui typecheck/build/test/lint/prettier`
2. 非 TTY 冒烟（人话报错 exit 1）
3. 真实 TTY 人工冒烟清单：无 key→stub 警示演示；配置后真实 LLM + pwsh 工具循环（如「列出当前目录」）；Esc 中断；黑名单命令（如 `rm -rf` 变体）→ Y/n 审批；`/resume` 恢复；退出即中断
4. 日志：TUI `tui.1.log`（runner 事件 requestId 贯穿）

## 已知边界（v1）

- 插件接口仅进程内注册 API（ToolRegistry），无文件式/MCP 加载器
- resume 回显为块快照，不重放流式动画
- `present` 类 HITL 文本降级显示
- 输入行仅尾部追加+Backspace（沿用现状）
- 工具面仅 shell::exec + fs::read/write；其余能力待插件接口
