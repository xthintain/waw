# 宿主重启工具（host::restart）

> 2026-11-22 · 状态：已完成（单测 + 5299 临时宿主端到端通过）

## 目标

给模型一个系统内置工具，重启 TUI 宿主进程并重新加载插件系统；重启完成后自动唤醒
发起调用的会话，让模型拿到「重启结果」继续工作。

## 为什么必须是进程重启

插件文件、MCP 服务器、工具目录、内核组合都在宿主进程里构建，且组合层刻意不支持
原地重建（重建会 recreate 插件 hub、孤儿化子进程）。所以「重启插件系统」= 换一个
宿主进程，旧进程必须退出，模型当前这一轮必然被打断。

## 语义

1. 模型调用 `host::restart{reason?}`。
2. 先过用户确认：工具返回 `__waw_tool_confirm_required__` 载荷，runner 弹 HITL；
   用户同意后带批准上下文重入工具。HITL 关闭或无人值守运行时**拒绝**，不静默执行。
3. 宿主检查安全门槛：同进程内其他会话在跑/挂在 HITL、后台任务在跑、30 秒冷却内
   已重启过、已有待处理重启记录——任一命中就返回拒绝理由。
4. 写 `<configDir>/host-restart.json`（会话、requestId、原因、端口、旧 pid/实例、
   时间），起一个 detached 监督进程：等旧 pid 退出 → 等端口释放 → 用同一
   `execPath/execArgv/entry/cwd` 拉起新宿主，日志写 `<configDir>/host-restart.log`。
5. 旧宿主有序 `shutdown('restart')`：会话落盘、插件子进程回收后退出。
6. 新宿主启动时读取重启记录（端口匹配、未过期），校验并 claim，生成报告：
   新实例/pid、耗时、插件文件与加载失败项、MCP 服务器在线数、工具数、重启原因。
7. feed 的 `wakeAfterRestart` 找到历史里未配对的 assistant tool_call，把报告作为它的
   `role:tool` 结果补进历史，把 boot repair 留下的错误卡替换成 `done` 工具块，清 checkpoint，然后以
   `suppressUserTurn` 续跑——模型直接读到工具结果继续回答。找不到悬空调用时退回
   一条系统提示续跑。
8. 桌面无需改动：传输层靠 `host_restarted`（instance 变化）重连、重载正文；自动续跑
   的事件和正文由新宿主提供。

## 拒绝条件（安全）

- 无 `sessionId`（不知道唤醒谁）。
- 同进程内存在其他 `controller`（运行中或在等 HITL）。
- 后台任务中有 `running`。
- 最近 30 秒内已完成过一次重启。
- 已存在未处理的重启记录 / 监督进程拉起失败。

## 改动范围

| 文件                                                                              | 改动                                                                 |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `tui/src/agent/approval.ts`                                                       | 新增 `__waw_tool_confirm_required__` 载荷与 `confirmOnly` 标记       |
| `tui/src/agent/runner.ts`                                                         | `confirmOnly` 不允许被 HITL-off / autoApprove 跳过，直接拒绝         |
| `tui/src/agent/desktop-ports/types.ts` / `create.ts`                              | 新增 `HostRestartPort`（仅能自重启的宿主提供）                       |
| `tui/src/agent/tools/desktop/host.ts`                                             | `host::restart` 工具：确认 → 调用端口                                |
| `tui/src/agent/tools/desktop/register.ts` / `desktop-tool-names.ts`               | 条件注册，列入宿主表面工具                                           |
| `tui/src/agent/system-prompt.ts`                                                  | 按需工具清单补 `host::restart`                                       |
| `tui/src/agent/tools/tool-search-load.ts`                                         | hub 目录抛错时仍返回内置按需包命中（坏掉的插件系统正是要重启的时候） |
| `tui/src/feed/types.ts` / `restart-wake.ts` / `api-session.ts`                    | `wakeAfterRestart` 与悬空 tool_call 查找                             |
| `tui/src/host/host-restart.ts`                                                    | 意图文件、监督进程、冷却、回调式控制器                               |
| `tui/src/host/http-host.ts`                                                       | 构建端口、注入会话、启动时执行唤醒（先于计划续跑）                   |
| `tui/src/host/session.ts`、`tui/src/feed/feed.ts`、`tui/src/agent/composition.ts` | 端口穿透                                                             |
| `docs/tui.md`                                                                     | 工具与重启语义                                                       |

CLI 与 stdio 宿主没有该工具：前者没有可替换的宿主进程，后者由父进程持有管道。
桌面前端代码不改。

## 影响面与回滚

- 只新增一个条件注册的工具和两个新模块；删除注册与端口注入即恢复原状。
- 重启会中断当前会话这一轮，并丢失运行中的后台任务——由 HITL 确认与拒绝条件兜底。
- 唤醒依赖新宿主能正常启动；起不来时旧进程已退出，由外壳/监督进程的既有恢复路径
  接管，重启记录保留到过期，下次启动仍会尝试唤醒。

## 验证

- 单测：确认门（HITL 开/关、autoApprove）、工具拒绝与成功路径、意图读写/claim/过期/
  冷却、悬空 tool_call 配对、wake 补结果并续跑、监督进程命令构造。
- `pnpm --filter @waw/tui test`、`pnpm --filter @waw/tui typecheck`、`pnpm lint`。
- 端到端：用临时 `TUI_CONFIG_DIR` + `WAW_TUI_HOST_PORT=5299` 起宿主，预置一个停在
  `host::restart` 工具调用的会话与重启记录，确认新宿主自动补齐工具结果并续跑；不触碰
  正在运行的 5191 宿主。
