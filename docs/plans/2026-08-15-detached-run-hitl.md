# 切页后台续跑 + 任意页 HITL 弹窗（feature 计划）

> 遵循 scaffold「feature」模板：clarify-scope → blast-radius → write-plan → implement → test-verify → docs-sync。
> 已确认（2026-08-15，用户）：方案 A（前端 WS 全局单例 + run 与 socket 解耦）；后台续跑受时间/轮次限制；HITL 任意页可弹；切回后看结果再决定是否续跑。

## 1. clarify-scope（目标 / 非目标 / 验收）

**目标**：

- 切出聊天页（视图切换 / 前端不销毁全局 WS）后，agent run 在服务端**继续跑完**，不再因 WS 断开被 abort。
- HITL（human_input / shell 确认 / plan 审批）在任何页面都能弹出全局弹窗并交互。
- 切回聊天页后 `sync` 拉取后台已产生的结果，默认不自动续跑，用户看结果后决定。

**非目标**：

- 无线程/常驻任务队列；不做跨进程 run 持久化（本版仅在进程内维持后台 run）。
- 不改 Goal/Plan 的续跑语义（仍 Goal 优先）。

**验收**：

- A. 聊天页发起 run → 切到设置/插件页 → run 继续完成，切回能看到完整结果。
- B. run 遇 HITL 时，在非聊天页弹出全局确认框，响应后 run 继续。
- C. 后台 run 有超时/轮次上限，不会无限运行。
- D. 已有 WS 流式、interrupt、resume、checkpoint 能力不回归。

## 2. blast-radius（影响面）

| 文件                                                            | 改动                                                                                                                             |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `services/agent-service/src/business/tools/tool-registry.ts`    | ToolContext 增加 detached/后台相关字段（如需）                                                                                   |
| `services/agent-service/src/agents/agent-runner.ts`             | 支持「无客户端也持续循环」；HITL 改为可挂起而非仅等待当前 socket                                                                 |
| `services/agent-service/src/api/agent.gateway.ts`               | `handleDisconnect` 不再 abort run；activeRuns 与 socket 解耦；事件分发给「连接的 socket」与「无 socket 时落库」；HITL 广播给全局 |
| `services/agent-service/src/business/tools/human-input.tool.ts` | HITL 响应通道调整（不依赖单 socket）                                                                                             |
| `web/src/services/agent-ws.ts`                                  | WS 提升为 app 级全局单例，跨视图常驻                                                                                             |
| `web/src/stores/ui.store.ts`                                    | 全局 HITL 状态（pendingHitl 提升到全局）                                                                                         |
| `web/src/App.tsx` / 根布局                                      | 挂全局 HITL 弹窗组件                                                                                                             |
| `web/src/pages/ChatPage.tsx`                                    | 改从全局单例取 WS；切回时 sync                                                                                                   |

**风险**：gateway 事件分派改动较大；需保证单用户多标签页场景（同用户多 socket）HITL 不重复触发。

## 3. write-plan（分步）

1. 后端：`agent-runner` 支持 detached run（HITL 挂起 + 无 socket 继续）。
2. 后端：`agent-hub`/gateway 把 activeRuns 从 socket 解耦；disconnect 不 abort；事件落库/分发双路径。
3. 后端：HITL 全局广播（按 userId 定位，向该用户所有在线 socket 推送）。
4. 前端：`agent-ws.ts` 全局单例化，跨视图常驻。
5. 前端：全局 HITL 弹窗（App 根挂载），任意页可交互。
6. 前端：ChatPage 接全局 WS，切回 sync 拿结果，不自动续跑。
7. test-verify：补 run detached + HITL 全局弹窗单测；手动验证 A–D。
8. docs-sync：更新 architecture/plan-mode 相关说明。

## 4. 确认项（本轮待用户确认）

- 后台 run 兜底上限：**maxRounds=20 或 10 分钟超时，二者取先到**（已确认 2026-08-15）。
- 议题 1（TODO 全完成后 30s 自动消失）确认为独立小改动，随本计划一并实施。
- 议题 1（TODO 全完成后 30s 自动消失）为独立小改动，随本计划一并实施（前端 PlanPanel）。

## 关键简化（2026-08-15 复核后采用）

前端为 **SPA**（App.tsx 按 view 切换页面，不刷新）。据此把「后端 run 与 socket 解耦」简化为：

- **前端 WS 模块级全局单例**（agent-ws.ts 导出复用实例）：ChatPage 挂载复用、卸载不 close → 切页 WS 保持连接 → 后端 `handleDisconnect` 不触发 → run 自动继续。
- **HITL 弹窗上移 App 根**：WS 事件在 App 层接收，pendingHitl 存全局 store，任意页渲染全局确认框。
- 后端仅需确认 HITL 在无 ChatPage 订阅时仍可被全局接收（已有广播按用户/多 socket 能力校验），核心逻辑基本不动。
- 兜底上限仍 maxRounds=20 / 10min 超时（防御 WS 异常断开场景）。

## 实施记录（2026-08-15）

### 议题 1：TODO 全完成后 30s 自动消失

- `web/src/components/chat/PlanPanel.tsx`：新增 `hidden` 状态 + `useEffect`，当所有 must-do 完成（underway.length===0）时 30s 后隐藏整个面板；用户可 `/plan` 重新唤起。

### 议题 2：切页后台续跑 + 任意页 HITL 弹窗（方案 A 简化版）

根因：SPA `ViewPane` 保活 ChatPage（切页不卸载），WS 连接本不断；用户感知「切页暂停」主要是 **HITL 弹窗渲染在隐藏的 ChatPage 视图内无法响应 → run 挂起**。

改动（后端零改动）：

- `web/src/services/agent-ws.ts`：`AgentWsClient` 重构为**模块级全局单例**（`getAgentWs()`），支持多订阅者 `subscribe()`；`connect(token, bootstrap?)` 已连接则复用不重建；切页不销毁连接。
- `web/src/stores/ui.store.ts`：新增全局 `globalHitl` / `setGlobalHitl` / `clearGlobalHitl`。
- `web/src/App.tsx`：登录后订阅全局 WS 单例，把 `human_in_the_loop` 写入全局 store；`AppLayout` 内挂载 `<GlobalHitlModal/>`（ViewPane 外，任意页可见）。
- `web/src/components/GlobalHitlModal.tsx`（新增）：读全局 store 渲染 Shell/Workspace/PlanApproval/通用 prompt 弹窗，响应时经全局 WS 单例发送 `hitl_response` + 清 store。
- `web/src/components/GlobalHitlModal.tsx`（增强）：通用 prompt 弹窗支持粘贴/选择图片附件，上传后本地展示缩略图；随 `hitl_response` 附带 `attachments`，agent-service 走 `enrichInputForLlm`（read-image OCR）注入工具结果回喂模型（一次性、不持久化到会话历史）。
- `web/src/pages/ChatPage.tsx`：改用 `getAgentWs()` 单例（订阅/取消订阅，不 new/不 close）；HITL 事件经 dispatch 写入全局 store（不再局部渲染弹窗）。

### 验证

- web 25 测试文件 / 123 测试全部通过（含更新后的 plan-ui、chat-page、agent-ws）
- web build ✅ / web typecheck ✅ / agent-service typecheck ✅

## 追加修复：Plan「发送前确认」免重复征求（2026-08-15）

问题：用户对 active plan 的「发送前确认」每次发送、刷新页面、重新部署后都被反复征求。
方案 A：同一 planId 且当前进行中 todoId 相同 → 免弹；当前项推进后重新确认一次。

改动（后端零改动，仅前端）：

- `web/src/lib/slash/plan-store.ts`：新增 `hasAcknowledgedPlanSendConfirm` / `acknowledgePlanSendConfirm` / `clearPlanSendAck`，用 `localStorage`（key `waw.planSendAck`）持久化 `{ planId, currentTodoId, ackedAt }`（跨刷新/重部署保留）。
- `web/src/pages/ChatPage.tsx`：`confirmPlanBeforeSend` 先查免弹标记；「继续发送」时写标记；「清除 Plan 并发送」与 plan 变非 active 时清标记。

验证：web 26 测试文件 / 129 测试通过（含新增 `plan-send-ack.test.ts` 6 项）；web typecheck/build 通过。
