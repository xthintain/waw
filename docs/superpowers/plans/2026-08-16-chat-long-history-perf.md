# Chat 长历史加载性能 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 大会话打开/刷新更快：首包变小、按需加载更早消息、视口懒渲染；修复虚拟滚动叠层导致用户气泡不可见。

**Architecture:** WS `memory_sync` 默认只下发最近窗口 + 瘦身工具结果；`history_load` 上滑补更早页。前端先稳定全量渲染窗口内消息，用 IntersectionObserver 懒 hydrate Markdown/工具详情；窗口极大时再启用测量稳健的虚拟列表。流式更新保持只碰最后一条助手消息。

**Tech Stack:** NestJS agent-gateway、@waw/shared-types、Zustand、React、可选 @tanstack/react-virtual（仅大窗口）

**Spec:** 本计划即规格（用户确认「全部都做」：分页 sync 瘦身 + 懒渲染 + 流式收紧 + 安全虚拟化）

## Global Constraints

- 不改变 LLM `llmMessages` 权威存储；只瘦 **UI wire**。
- 工具结果瘦身后可标 `truncated: true`；展开时允许仅显示摘要（首版不强制二次拉全文）。
- 默认窗口 `CHAT_HISTORY_WINDOW` = 60；`CHAT_TOOL_RESULT_MAX_CHARS` = 2000。
- 部署须 `nohup` 后台；先验证再部署。

## File map

| File                                                              | Role                                                                      |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `packages/shared-types/src/index.ts`                              | sync/history_load/memory_sync/history_page 契约；SessionToolRun.truncated |
| `services/agent-service/src/business/session/slim-ui-messages.ts` | 窗口切片 + 工具结果瘦身                                                   |
| `services/agent-service/src/api/agent.gateway.ts`                 | handleSync / handleHistoryLoad                                            |
| `web/src/stores/chat-messages.store.ts`                           | prepend、hasMoreOlder、totalHint                                          |
| `web/src/lib/chat-stream-dispatch.ts`                             | memory_sync / history_page                                                |
| `web/src/pages/ChatPage.tsx`                                      | 发 sync/history_load                                                      |
| `web/src/components/chat/ChatCanvas.tsx`                          | 稳定列表 + 顶加载 + 懒渲染 + 条件虚拟化                                   |
| `web/src/components/chat/LazyViewport.tsx`                        | IntersectionObserver 占位                                                 |
| tests                                                             | slim-ui-messages + dispatch + canvas 行为                                 |

---

### Task 1: shared-types 契约

- [ ] 扩展 `AgentControlMessage`: `sync` 可选 `limit`；新增 `history_load`
- [ ] 扩展 `memory_sync`: `hasMoreOlder`, `historyMode: 'replace'`
- [ ] 新增 `history_page`: messages, hasMoreOlder, prepend
- [ ] `SessionToolRun` / result 侧允许 `truncated?: boolean`（挂在 run 上）

### Task 2: 后端 slim + 窗口 sync

- [ ] 实现 `sliceUiMessagesWindow` + `slimUiMessagesForWire`
- [ ] `handleSync` 使用窗口+瘦身；打日志含 total/sent
- [ ] `handleHistoryLoad` 返回 `history_page`

### Task 3: 前端 store + dispatch + ChatPage

- [ ] store: `prependMessages`, `hasMoreOlder`, `setHistoryMeta`
- [ ] handlers for memory_sync meta + history_page
- [ ] ChatPage: sync 后根据 hasMoreOlder；滚动顶触发 history_load

### Task 4: ChatCanvas 稳定 + 懒渲染

- [ ] 去掉当前会叠层的绝对定位虚拟列表（先全量窗口）
- [ ] `LazyViewport` 包 Markdown/展开前的重块
- [ ] 顶哨兵加载更早历史

### Task 5: 流式收紧

- [ ] token/tool handlers 确保只 map 命中的 streaming 消息；store 无变化则不 set

### Task 6: 条件安全虚拟化

- [ ] 仅当 `messages.length >= 120` 启用 virtualizer
- [ ] 使用 measureElement；行容器加 `content-visibility` 兜底；流式中的最后一条强制非虚拟/稳定测量

### Task 7: 测试与部署

- [ ] 单测 slim + window
- [ ] 前端相关测试更新 mock
- [ ] `nohup` 部署；手动打开大会话验证用户/助手气泡均可见且加载更快
