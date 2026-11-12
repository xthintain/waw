# 桌面应用真机稳定性测试（2026-11-12）

对象：`desktop/agent-desktop` + TUI 宿主（`tui/src/host/`）。这是对
[`2026-11-09-desktop-stability-audit.md`](2026-11-09-desktop-stability-audit.md)
整改后的第一次复测，**测的阶段只测不改**（测试本身未改产品代码）；跑完后依命单独修了
下面「新发现 1」（见该节的修复记录）。

脚本与用法：[`scripts/desktop-stability/README.md`](../../scripts/desktop-stability/README.md)。

## 结论摘要

- 7 个场景 + 1 次浏览器真机走查全部通过：**没有数据丢失、没有卡死、没有重复转写**。
- 3 条值得记录的观察（1 条显示类、1 条丢尾类、1 条设计取舍），无 P0/P1；前两条已修复
  （见「新发现 1、2」），第 3 条仍待决策。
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

### 1. 宿主重启后，上下文计量条会短暂描述"另一个会话"（P3，显示）— 已修复

宿主 bootstrap 的 `context_stats` 帧不带 `sessionId`，桌面端用 `ctx.sessionId`（当前打开的
会话）兜底（`desktop/agent-desktop/src/agent/tui-feed-map.ts` 的 `context_stats` 分支），于是
宿主**活动会话**的填充度被记到了屏幕上那条会话名下。

实测：宿主重启后界面显示 `19k / 60k`——那是宿主活动（空）会话的 prompt+tools 开销
（bootstrap 帧 `promptTokens 7481 + toolTokens 11726, historyTokens 0`），而屏幕上这条会话其实
已经 32k。给它发一轮后计量条才跳回 32k（自愈）。

影响：仅误导显示，不影响发送；重启后到该会话再跑一轮之间会有一段时间的数字对不上。
建议：宿主 bootstrap 按会话补一份 stats，或前端对"不属于当前会话"的 stats 先标记未知而不是
当作当前会话的值。

**修复记录（2026-11-12）**：查证时又发现第二条归因路径——桌面端打开会话正文时，把 `/resume`
**已经算好的** `contextStats` 直接丢掉了，计量条于是退回"流上最后一条"值（页面上量到的
`17k` 是转写估算，宿主的真值是 `37328`）。两处一起修，并把归属讲清楚：

- 宿主 `tui/src/feed/api-core.ts`：`contextStats()` 在没有活动会话时返回 `null`（不再把占位会话的
  数字当答案），`subscribe` 发出的 `metrics` / `context_stats` 都带 `sessionId`；
  `tui/src/host/asset-routes.ts` 的 `/events` bootstrap 按 `currentSessionId()` 给这两帧定归属——
  没有活动会话就只发全局配置（无 `sessionId`、无 `ctxUsed`），`context_stats` 一帧不发。
- 桌面端 `desktop/agent-desktop/src/store/provider.tsx`：正文加载后把 `/resume` 的 `contextStats`
  落进**这条**会话。映射抽到 `desktop/agent-desktop/src/store/context-stats.ts`，三条打开正文的
  入口（页面启动的懒加载、`/resume` 命令、发消息前的 peek）共用一份，顺带补齐了原先只有一处
  带上的 `blocking` 与 prompt/tool/history 拆分。
- 测试：`tui/test/host-events-bootstrap.test.ts` 两个用例锁住两个方向（有活动会话→两帧带
  `sessionId`；无活动会话→不发 `context_stats`、`metrics` 不带 `ctxUsed`）；
  `desktop/agent-desktop/src/store/context-stats.test.ts` 锁住映射本身。

线路证据（隔离实例，宿主 5301）：空宿主 bootstrap 只有
`{"metrics":{"model","reasoning","ctxCap","compactAt"}}`；`/resume` 采纳那条 20 轮会话后变成
`metrics.sessionId + context_stats{usedTokens:37328, historyTokens:18122, promptTokens:7480,
toolTokens:11726}`。界面复核（Vite:5300 → 5301）：整页加载 `37k`；宿主重启后 14s 内采样 117 次、
值恒为 `37k`（旧代码在这里翻成另一个空会话的数字）；两条会话来回切换分别显示 `0` 与 `37k`，
无串台。

### 2. 单轮正文被持有到回合结束，崩溃会丢"这一轮已生成的正文"（P2，设计取舍，与 B-03 同源）— 已修复（正文可恢复）

`tui/src/agent/runner-support.ts` 把一轮内的 text 块放在 `held` 里，等该轮结束才 `yield`。后果：

- 一轮很长的回答在宿主/桌面上**没有逐 token 直播**（TUI 的 `streamContent` 只解决 wire 层，
  这里又被收回）；
- `SIGKILL` 时丢的是"当前回合已生成但未提交"的正文：崩溃前慢流跑了 2.5s，重启后该会话
  用户消息在、助手块不存在（`ASSISTANT` 计数 0）。

干净 `/shutdown` 不受影响（A-11 会等 settle）。若要保住崩溃前的正文，需要回合内流式落盘或
正文 checkpoint；是否值得做取决于产品对"半截回答"的取舍。

**修复记录（2026-11-12）**：保住正文，不改"正文最后才提交"的展示顺序（文件修改/压缩提示排在正文前是有意的）。

- 会话文件多一条末行 `{draft}`：`SessionFile.draft` 与 `encodeLines` / `loadSession`（`tui/src/local/history.ts`）。流式时 `llmTurn` 把已生成正文写进 run 级的 `pending.text`，`runner.ts` 的进度检查点在有待提交正文时把间隔从 3s 缩到 1s 并带上 `TurnSnapshot.pendingText`，`api-run.ts` 的 `persistRun` 把它落成 `draft`。回合提交/中断的最终保存不带 draft，所以正常结束的会话里不会留草稿。
- 草稿**不进 `blocks`**：运行中重载的客户端（桌面正文加载走 `tuiFetchHistory` 读磁盘）否则会先画出草稿、回合提交后再看到同一段文字一遍；它只在崩溃**之后**才变成可见正文。
- 恢复走 `recoverDraft()`（`local/history.ts`）：把草稿提升为正文块 + `(宿主中断：以上为已生成的部分回答)` 提示 + assistant 消息——下一轮从它接着写，与 web 端 `partialAssistantText` 同一语义。启动的 `repairStaleRuns` 会写回并清掉草稿（之后所有读取方、包括桌面的分页历史都能看到）；`feed.session()` 加载时也会在内存里提升（Ink CLI 没有启动 repair）。
- 实测（隔离实例 5311/5312，`scenarios.mjs restart`）：慢流 2.5s 时 `SIGKILL`——磁盘上有 `{draft}`（170 字符，`blocks` 里没有正文块，`partialBlockBeforeRepair=false`）；重启后 `draftAfterRepair=null`、正文块/提示/assistant 消息都在（`partialBlockRecovered` / `partialNoteRecovered` / `partialInHistory`）、`/resume` 能取到、补跑一轮 `done`；正常完成的回合各只出现一次（`answerCopies=1`、`crashTurnCopies=1`）。界面复核：桌面打开该会话看到 `SLOW-START#4 chunk0…chunk20` + `（提示）(宿主中断：以上为已生成的部分回答)`，下一轮 `CHECK users=5` 证明模型历史里带着这段。
- 测试：`tui/src/local/history.test.ts`（草稿往返、提升、repair 清理）、`tui/src/agent/runner.test.ts`（检查点带草稿、终态无草稿、草稿不在 `blocks`）、`tui/test/feed-resume.test.ts`（打开崩溃会话的转写与历史）。

仍保留的取舍：正文依旧不逐 token 直播（要直播就得让提示块排到正文之后）。主动 `cancel` 的语义不变——它本来就会把已生成的正文当普通回答提交（S3 实测 122 字落盘），这次只是让**崩溃**也得同样结果。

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
