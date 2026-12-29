# Technical Plan: `desktop/agent-desktop` 审计问题原子化修复

## 1. 跨端与跨模块设计决策

### 1.1 `[T001 F1]` Live `editAndResend` 宿主历史截断契约

- **现状断层**：`desktop/agent-desktop/src/store/api-runs.ts` 仅在前端派发 `edit-user-message` 截断 `session.messages`，随后向宿主发 `POST /run`（无截断语义且无 `suppressUserTurn`），导致宿主 `state.history` 与 `state.blocks` 仍保留旧上下文并将新编辑消息追加到末尾。已有 `POST /regenerate` 仅支持最后一条用户消息且不支持替换文本。
- **最小向后兼容方案**：
  1. 在 `tui/src/feed/session-turn.ts` 新增 `trimToUserTurnFromEnd(messages, fromEnd, newText?)` 与 `trimBlocksToUserTurnFromEnd(blocks, fromEnd, newText?)`：以 `fromEnd`（从末尾数起的 `role === 'user'` / `kind === 'user'` 轮次偏移，`0` 表示最后一条）定位目标用户轮次。这样即便桌面端仅加载了尾部分页（`HISTORY_PAGE = 60`），也能精确定位到宿主完整历史中的对应轮次。
  2. 在 `tui/src/feed/types.ts` 的 `Feed` 增加**可选**方法 `editAndResend?(sessionId: string | undefined, opts: EditResendOptions): Promise<RegenerateOutcome>`，保证既有测试中的 mock `Feed` 零破坏。
  3. 在 `tui/src/feed/api-session.ts` 实现 `editAndResend`：若 `state.controller` 在跑，先设 `state.abortReason = 'regenerate'`、`cancel` 并等待最多 2s 结算（与 `regenerate` 一致）；随后截断 `state.history` 与 `state.blocks`、将目标用户条目的文本更新为 `opts.prompt`（保留既有 `attachments` 与多模态非文本分片）、递增 `state.historyVersion`、清空 `state.checkpoint`，调用 `ctx.api.run(opts.prompt, { ...opts.runOpts, sessionId: id, suppressUserTurn: true })`。
  4. 在 `tui/src/host/run-routes.ts` 新增 `POST /edit-resend`（复用现有 `opts.loopback` 守卫与 `baseUrlNeedsApiKey` 校验），校验非空 `prompt` 与非负整数 `userTurnFromEnd`。
  5. 桌面端 `desktop/agent-desktop/src/agent/tui-host-api/session.ts` 新增 `tuiEditAndResend`；`api-runs.ts` 的 `editAndResend` 计算 `userTurnFromEnd`（`session.messages` 中 `idx` 之后的 `role === 'user'` 条目数），调用 `tuiEditAndResend` 替代 `tuiCancel + tuiRun`。

### 1.2 `[T002 F-01]` 思考卡去重（零后端破坏）

- 宿主 `runner-support.ts` 既实时输出 `{ kind: 'thinking', text }`（进入 `message.thinking` 由 `ThinkBatchList` 渲染），又在每个工具块上附带 `block.thinking`（由 `ToolRow` 渲染）。
- 桌面端修复策略：
  - `ResponseCard.tsx` 从 `message.thinking` 收集规范化非空思考文本集合 `suppressedThinking`（按 `\s+` 折叠并 `.trim()` 归一化，并同时收录各段与整段拼接形式），通过可选 prop 透传给 `ToolBatchList` → `ToolBatch` → `ToolRow`。
  - `ToolRow` 仅当 `tool.thinking` 的归一化文本不在 `suppressedThinking` 中时渲染前置 `<ThinkingBlock>`，从而完整保留 Demo 模式或仅挂在工具卡上的独立思考块。
  - `ToolBatch` 在渲染工具行时维护局部去重集合，防止并行多工具在无 `message.thinking` 时把同一段 `tool.thinking` 渲染多次。

### 1.3 `[T001 F4]` & `[T002 F-03]` 计时器与结束元数据

- `LastRunSummary` 保持 `{ sessionId, outcome, elapsedMs }` 不变。
- `tui-feed-map.ts` 将宿主 `run_timing` 事件中的 `endedAt`（`Date.parse` 校验为有限正数）随 `run-timing` action 传递给 `reduceRuns`。
- 新增 `lib/run-meta-store.ts` 将 `lastRunMetaBySession` 以 `waw:desktop:run-meta` 持久化至 `localStorage`（带上限裁剪与 `pruneRunMetaMap`），在 `initialState()` 读取，在 `provider.tsx` 中同步写回与清理。
- `reduceRuns` 在 `running: true`（`fresh`）时清除旧 `lastRunMetaBySession[owner]` 或不再让 `run-outcome` 从上一轮陈旧记录回退 `elapsedMs`；`host-restart` / `host-lost` 覆盖所有 `affected` / `owners` 后台会话；`delete-session` / `delete-project` / `clear-transcript` / `edit-user-message` / `rebase-session-id` 同步清理或迁移。
- `ToolCard` 新增可选 `startedAt?: number`，在 `tui-feed-map.ts` 收到 `status: 'run'` 时记录，并在 `ToolBatch` / `ToolRow` 优先作为起始时间戳，配合 `visibilitychange` 监听确保切回前台立即刷新。

### 1.4 共享文件单一归属矩阵

为防止任何并行冲突，以下高频共享文件在各自所属波次均仅有**唯一**拥有者：

| 共享文件                                                             | 唯一归属任务 | 波次   |
| :------------------------------------------------------------------- | :----------- | :----- |
| `desktop/agent-desktop/src/plugins/wallpaper/chrome.ts`              | `T004`       | Wave 1 |
| `desktop/agent-desktop/src/styles/base.css`                          | `T004`       | Wave 1 |
| `desktop/agent-desktop/src/styles/dialogs.css`                       | `T005`       | Wave 1 |
| `desktop/agent-desktop/src/types.ts`                                 | `T002`       | Wave 1 |
| `desktop/agent-desktop/src/store/actions.ts`                         | `T002`       | Wave 1 |
| `desktop/agent-desktop/src/agent/tui-feed-map.ts`                    | `T002`       | Wave 1 |
| `desktop/agent-desktop/src/agent/tui-host-api/session.ts`            | `T002`       | Wave 1 |
| `desktop/agent-desktop/src/overlays/wallpaper/WallpaperPopover.tsx`  | `T003`       | Wave 1 |
| `desktop/agent-desktop/src/overlays/wallpaper/WallpaperWorkshop.tsx` | `T003`       | Wave 1 |
| `desktop/agent-desktop/src/store/reducer/runs.ts`                    | `T006`       | Wave 2 |
| `desktop/agent-desktop/src/store/reducer/transcript.ts`              | `T006`       | Wave 2 |
| `desktop/agent-desktop/src/store/reducer/sessions.ts`                | `T006`       | Wave 2 |
| `desktop/agent-desktop/src/store/provider.tsx`                       | `T006`       | Wave 2 |
| `desktop/agent-desktop/src/store/api-runs.ts`                        | `T007`       | Wave 2 |
| `desktop/agent-desktop/src/main/UserMessage.tsx`                     | `T007`       | Wave 2 |
| `desktop/agent-desktop/src/main/Transcript.tsx`                      | `T007`       | Wave 2 |
| `desktop/agent-desktop/src/main/ResponseCard.tsx`                    | `T008`       | Wave 2 |
| `desktop/agent-desktop/src/main/ToolBatch.tsx`                       | `T008`       | Wave 2 |
| `desktop/agent-desktop/src/main/ToolRow.tsx`                         | `T008`       | Wave 2 |
| `desktop/agent-desktop/src/overlays/workspace/WorkspacePopover.tsx`  | `T009`       | Wave 2 |
| `desktop/agent-desktop/src/sidebar/SessionList.tsx`                  | `T009`       | Wave 2 |

## 2. 执行波次 DAG

- **Wave 1**（5 个完全不相交的任务并行）：
  - `T001`：TUI Host `/edit-resend` 端点与会话截断重跑
  - `T002`：桌面端基础类型、Action、Clock/Timer 共享字段与 `tui-feed-map` 透传
  - `T003`：壁纸弹窗与工坊缺陷修复
  - `T004`：主题 Token、深色可读性与壁纸插件 `chrome.ts` 修复
  - `T005`：浮层 `z-index` 层序、`RequestDialog` / `HelpPanel` / `CapabilitiesPopover` 修复
- **Wave 2**（依赖 Wave 1 契约就绪后，4 个完全不相交的任务并行）：
  - `T006`（dependsOn: `T002`）：`lastRunMetaBySession` 生命周期/持久化、`select-project` 归档优先跳过与历史附件清理
  - `T007`（dependsOn: `T001`, `T002`）：Live & Demo `editAndResend` 联动与 `UserMessage` 编辑 Esc/焦点修复
  - `T008`（dependsOn: `T002`）：思考卡 `1 + N` 去重、工具持久化计时与减弱动效修复
  - `T009`（dependsOn: `T006`）：`WorkspacePopover.selectRemoteProject` 与 `SessionList.newChatInProject` 并发/报错/归档修复

## 3. 风险与缓解

| Risk | Impact                                                              | Mitigation                                                                                       | Enforced In |
| :--- | :------------------------------------------------------------------ | :----------------------------------------------------------------------------------------------- | :---------- |
| R-01 | `tui/src/feed/feed.ts:57` 既有 `DocumentPort` TS 错误阻塞整包 `tsc` | 不触碰 `feed.ts` 该行；`Feed` 新方法设为可选并在 `tui/` 跑精准 `vitest` 门禁                     | `T001`      |
| R-02 | `chrome.ts` 属于壁纸插件生成器，样式与 `base.css` 存在覆盖优先级    | `chrome.ts` 与 `base.css` 同归 `T004` 统一声明 `--accent-ink` 与 `--warn`，并用单测断言 CSS 输出 | `T004`      |
| R-03 | `.bgt-panel-back` 使用 `display: contents`，在其上设 `z-index` 无效 | `T005` 明确将 `z-index: 72` 加在 `.bgt-panel` 本体与 `.palette-back` 上                          | `T005`      |
| R-04 | `tuiNewSession` 返回 `{ ok: false }` 而不 reject                    | `T009` 显式校验 `created.ok && created.id` 并保留 `.catch()`，失败时报错不建孤立会话             | `T009`      |
