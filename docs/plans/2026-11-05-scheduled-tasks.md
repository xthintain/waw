# 定时任务（`cmd::scheduler`）+ 任务面板 UI — 设计方案

> 2026-11-05 · 状态：**已落地**（`feat(tui,desktop): scheduled tasks that survive a host restart`）  
> 目标表面：`tui`（scheduler 内核 / 插件 / host 路由）+ `desktop/agent-desktop`（任务面板下半部分）。
> web 运行时（agent-service 的 `business/scheduler`）不在本轮范围。

## 0. TL;DR

| 层     | 落点                                                                           | 关键机制                                                                                      |
| ------ | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| 内核   | `tui/src/agent/scheduler.ts`                                                   | `schedule / cancel / list / restore`，可注入时钟；`subscribe` 通知变更；终止态保留为历史      |
| 插件   | `tui/src/plugins/scheduler/{index,tool}.ts`                                    | 桌面端写 `<configDir>/scheduled-jobs.json`（tmp+rename）；`cmd::scheduler` 工具；CLI 仅进程内 |
| 唤醒   | `tui/src/feed/feed.ts` 的 `setWake`                                            | 目标会话未加载时从磁盘 `session(id)` 载入再投递，重启后仍能唤醒                               |
| 路由   | `tui/src/host/scheduler-routes.ts`                                             | `GET /schedules`、`POST /schedules`、`POST /schedules/cancel`；loopback-only，模块关 → 503    |
| UI     | `desktop/agent-desktop/src/main/ScheduledTasks.tsx` + `overlays/schedules.css` | 任务弹窗下半部分：任务文本 / 指定时间或延时 / 重复（一次·每天·每周）/ 倒计时 / 取消 / 历史    |
| 统一层 | `desktop/agent-desktop/src/lib/schedule-format.ts`                             | 绝对时间、倒计时、重复标签、`datetime-local` 值（纯函数 + 单测）                              |

## 1. 行为约定

- **谁被唤醒**：任务属于创建它的会话（`ctx.sessionId`）。到点时若该会话有 run 在跑，走
  `ActionQueue` 排队（与 `cmd::task` 同一条 `setWake`），空闲则直接起一轮。
- **落盘与重启**：桌面 host 在每次变更后 250ms 防抖写 `scheduled-jobs.json`；启动时
  `restore()` 重新装表。未到期 → 继续计时；到期未触发的一次性任务 → 启动后 1.5s 补跑一次，
  行上标「宿主重启后补跑」；重复任务 → 跳到下一个 occurrence，不补发一串。
- **目标会话没打开**：`setWake` 发现 `states` 里没有该 id 时，从磁盘 `session(id)` 载入并投递，
  所以关掉应用期间保存的定时任务在重启后仍会执行。磁盘上也不存在的 id 不虚构会话。
- **CLI**：一次调用一个进程、没有可稍后唤醒的对话，因此不读不写桌面端的文件，只在进程内计时；
  工具描述里如实写明。
- **终止态保留**：`cancel` 不再删除行，而是标 `cancelled`；`fired` / `cancelled` 作为历史保留
  （上限 30 行），面板可折叠查看，模型 `action=list` 返回 `{ count, pending, jobs }`。

## 2. 影响面与回滚

- 协议：**无** `@waw/shared-types` 变更；新增的是 host 本地 HTTP 路由与桌面端类型。
- 依赖：`scheduler.ts` 的 `SchedulerJob` 新增可选字段（`cancelledAt/fireCount/restored`），
  旧读取方不受影响；`cancel()` 语义从「删除」改为「标记」，已同步改单测与 subagent 用例。
- 回滚：删除 `scheduler-routes` 注册、`ScheduledTasks` 渲染与 `schedules.css` 引用即可回到只有
  `cmd::scheduler` 工具的状态；持久化文件删除后调度回到进程内语义。

## 3. 验证

- `tui`：`pnpm --filter @waw/tui test`（178 个文件全过），含 scheduler 内核的 restore / 补跑 /
  订阅用例、`cmd::scheduler` 的本地时间解析、`/schedules` 路由用例、feed 的「未加载会话按需载入」用例。
- `desktop/agent-desktop`：`pnpm test`（349 项）+ `tsc --noEmit`；`/tmp` 实测：创建 → 落盘 →
  重启 host → 任务以 `restored: true` 恢复 → 到点触发并在目标会话起 run。
- 浏览器（:5194）实测任务弹窗：表单、倒计时、精确时间 tooltip、取消；几何位置在视口内、不溢出、不遮挡。
