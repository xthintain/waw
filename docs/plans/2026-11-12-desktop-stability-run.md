# 桌面应用真机稳定性测试（2026-11-12）

对象：`desktop/agent-desktop` + TUI 宿主（`tui/src/host/`）。这是对
[`2026-11-09-desktop-stability-audit.md`](2026-11-09-desktop-stability-audit.md)
整改后的第一次复测，**只测不改**（本轮未改任何产品代码）。

脚本与用法：[`scripts/desktop-stability/README.md`](../../scripts/desktop-stability/README.md)。

## 结论摘要

- 7 个场景 + 1 次浏览器真机走查全部通过：**没有数据丢失、没有卡死、没有重复转写**。
- 3 条值得记录的观察（1 条显示类、1 条丢尾类、1 条设计取舍），无 P0/P1。
- 内存没有无界增长的证据，但只有小时级长跑才能定论（见 S7）。

## 环境与方法

- **隔离实例**：自有端口 `5301`（宿主）/ `5302`（假 LLM）/ `5300`（桌面 Vite），配置目录
  `/tmp/waw-desktop-stability`（会话 JSONL、`meta.sqlite`、工作区都在这里）。开发机自己的
  5191/5190 全程未被触碰。
- **假 LLM**：复刻 `openai_chat` SSE，支持 `[[SLOW]]`（200 chunk × 100ms）、压缩摘要请求
  （先睡 8s，再流式给摘要）、`[[CHECK]]`（回显宿主这次到底送了多少历史）。请求全部记进
  `logs/llm.log`，并且能区分 `done` 与 `aborted`（靠响应 socket 关闭判定），所以"客户端是否
  真的掐断了上游"是可证的。
- **驱动面**：全部走宿主真实 HTTP/SSE —— `/run` `/cancel` `/events` `/run-state`
  `/sessions/history` `/sessions` `/state` `/llm` `/shutdown`，与桌面端同一路径、同一鉴权
  （loopback）。SSE 帧带 `seq`，因此"重放是否缺帧/重帧"可以直接断言。
- 宿主用 `tui/dist` 真进程启动，非 mock；前端场景用 Vite dev server 走 `/tui-host` 代理连
  5301，在浏览器面板里点。

## 场景与结果

| 场景              | 关键动作                                                      | 结果                                                                                                                                                                                                             | 证据                       |
| ----------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| S1 长会话         | 单会话 25 轮                                                  | 25/25 `done`，平均 284ms；`used` 19622→30525；`/health` ≤5ms；JSONL 101 行全部可解析，用户/助手消息 25/25 都在                                                                                                   | RSS 124→148MB              |
| S2 软阈值压缩阻塞 | 窗口降到 36000（阈值 30600，硬上限 32400）；第 5 轮起后台摘要 | 第 6 轮**阻塞 8072ms** 等摘要（`blocking:true, reason:threshold`），随后 `summary-ready`（31806→28451）并在**同一轮继续**；UI 侧 7 个 user 块一个不少，历史里多一条 `[上下文压缩]`                               | 摘要 8s 延迟是假端点设定的 |
| S3 中断           | ①慢流中 `POST /cancel`；②在"等压缩"的阻塞态里 `POST /cancel`  | ①6–12ms 内 `interrupted/user_interrupt`，已生成的 123 字符落盘，下一轮正常；②同样 `interrupted`，`blocking` 清 0，且**上游摘要请求被 abort**（`llm.log: aborted mode=summary ms=1281`）                          | 两处都属于"取消即停"       |
| S4 断线重连       | 慢流中关掉 SSE，1s 后用 `?after=<lastSeq>` 重连               | run 存活（断开期间 `/run-state` = running）；重连补齐 200 个 chunk，**无缺口、无重复 seq**；`after=-1` 不回放旧帧                                                                                                | 帧序断言 + 重复 seq = 0    |
| S5 重启 / 崩溃    | `/shutdown` → 重启；再 `SIGKILL` 于慢流中                     | 干净重启：`/state`（模型目录类键）、会话列表、转写全部还在，下一轮 `[[CHECK]]` 看到完整历史；崩溃：JSONL 15 行全部可解析（无半行、无 `.tmp` 残留），重启日志 `marked 1 stale run(s) interrupted`，下一轮正常接上 | `/health` instance 变化    |
| S6 并发会话       | 两条会话并行，其中一条慢跑；对忙会话再发一轮                  | 忙会话返回 **409 `busy`**；另一条正常完成；取消只影响目标会话；两个 JSONL 各自只含自己的 turn                                                                                                                    | A: A1,A3；B: B1,B2         |
| S7 内存           | 60 轮短会话 + 30 个单轮会话                                   | 全测段 124→211MB；churn 阶段 207→211MB（≈0.13MB/会话）；单会话 40 轮 143→165MB，且新会话开始时回落到 143MB                                                                                                       | 属堆高水位，非无界增长     |
| 真机 UI           | Vite:5300 → 宿主:5301，浏览器里发消息；随后停机 8s 再拉起     | 发消息→完成（0.26s）；停机期间顶部显示 **"TUI 宿主未响应"**、转写留在屏幕上；重启后**自动恢复、无重复**，出现"最新"按钮；该会话 JSONL 42 轮无重复                                                                | 截图 + `/sessions/history` |

磁盘完整性另做了一次全量校验：50 个会话文件、0 行解析失败、无 `.tmp` 残留、文件名与
`meta.id` 全部一致（`saveSession` 的 tmp+rename 原子写在崩溃下也成立）。

## 与审查文档已知项的对照

- **A-04/A-05**：`WAW_TUI_HOST_PORT` 生效（5301）；宿主不可用时界面明确显示"TUI 宿主未响应"而不是静默 demo。✅
- **A-06/B-07**：断线按 cursor 补齐、`after=-1` 只从现在开始、重连后正文无重复。✅
- **A-11**：`/shutdown` 会等落盘，重启后会话零丢失；`SIGKILL` 也不会破坏文件（只有本轮未提交的正文会丢，见下）。✅
- **B-03**：同会话重复 `/run` 返回 409 `code:busy`，前端据此提示。✅
- **C-01/C-06**：`/state` 落 `meta.sqlite`，宿主重启后仍在。✅
- **崩溃修复**：启动时 `repairStaleRuns` 把残留 `running` 改成 `interrupted`。✅
- **A-07**：浏览器模式下没有自动重启能力（那是 Tauri 壳的 `restart_tui_host`）。本轮**未覆盖原生壳**，此项未复测。
- **G-01/G-04**（Origin 白名单、body 上限）：本轮未复测。

## 新发现

### 1. 宿主重启后，上下文计量条会短暂描述"另一个会话"（P3，显示）

宿主 bootstrap 的 `context_stats` 帧不带 `sessionId`，桌面端用 `ctx.sessionId`（当前打开的
会话）兜底（`desktop/agent-desktop/src/agent/tui-feed-map.ts` 的 `context_stats` 分支），于是
宿主**活动会话**的填充度被记到了屏幕上那条会话名下。

实测：宿主重启后界面显示 `19k / 60k`——那是宿主活动（空）会话的 prompt+tools 开销
（bootstrap 帧 `promptTokens 7481 + toolTokens 11726, historyTokens 0`），而屏幕上这条会话其实
已经 32k。给它发一轮后计量条才跳回 32k（自愈）。

影响：仅误导显示，不影响发送；重启后到该会话再跑一轮之间会有一段时间的数字对不上。
建议：宿主 bootstrap 按会话补一份 stats，或前端对"不属于当前会话"的 stats 先标记未知而不是
当作当前会话的值。

### 2. 单轮正文被持有到回合结束，崩溃会丢"这一轮已生成的正文"（P2，设计取舍，与 B-03 同源）

`tui/src/agent/runner-support.ts` 把一轮内的 text 块放在 `held` 里，等该轮结束才 `yield`。后果：

- 一轮很长的回答在宿主/桌面上**没有逐 token 直播**（TUI 的 `streamContent` 只解决 wire 层，
  这里又被收回）；
- `SIGKILL` 时丢的是"当前回合已生成但未提交"的正文：崩溃前慢流跑了 2.5s，重启后该会话
  用户消息在、助手块不存在（`ASSISTANT` 计数 0）。

干净 `/shutdown` 不受影响（A-11 会等 settle）。若要保住崩溃前的正文，需要回合内流式落盘或
正文 checkpoint；是否值得做取决于产品对"半截回答"的取舍。

### 3. 回合一开始就超过 90% 硬上限时，后台摘要会被丢弃而不是被等待（观察）

第一次把窗口压到 26000 复现时看到：硬上限通道 `deps.contextSummary.invalidate()` 掉正在进行的
后台摘要，改用抽取式压缩，`blocking` 帧只闪一下（毫秒级）而不是等到摘要完成；LLM 日志里那条
摘要请求随后才跑完，但结果不会被采用（`summaryMessages: 0`）。

安全上这是对的（不能带着超限上下文发请求），但等于"窗口相对固定开销很小"的会话里模型摘要
白做。如果希望摘要也能救场，可在硬上限通道前先 await 摘要一小段时间（与软阈值同一条等待
语义），代价是这一轮更慢。

## 未覆盖范围

- Tauri 原生壳：A-07 自动重启、A-10 supervisor 回收、F-03 协议版本提示、CSP/Origin 运行时。
- Windows/macOS 路径；bdy-core/时间线/网盘；插件/MCP/HITL/远端 agent/附件与 OCR。
- 小时级以上长跑（S7 的内存结论因此有限）。
- 真实供应商行为：本轮假端点没有 usage 帧、没有 429/超时/协议错配（wire 切换路径）。

## 复现

```bash
pnpm --filter @waw/tui build
node scripts/desktop-stability/fake-llm.mjs &
node scripts/desktop-stability/start-host.mjs
node scripts/desktop-stability/scenarios.mjs            # 全部；也可只跑 soak compact 等
```
