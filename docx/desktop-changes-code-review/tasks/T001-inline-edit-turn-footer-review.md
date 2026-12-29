# T001: 暂停态用户消息原地编辑重发与回合底部计时审计（`9c658d95`）

- **Mode**: `READ-ONLY`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `research`
- **Workspace**: `inherit`
- **Depends On**: `-`

## Goal

对提交 `9c658d95`（`feat(desktop): add inline user edit and turn footer timer`）涉及的用户气泡暂停态原地编辑重发、回合底部耗时与结束时间格式化展示、状态持久化与回归测试进行彻底的只读 Code Review 审计。

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Plan reference: `/home/xthintain/gitRepo/waw/docx/desktop-changes-code-review/plan/PLAN.md`
- Target Commit: `9c658d95c02ab5ce84d14f4adf9628f9c6f2ef5d`
- Audited Files（精确文件清单，均为 `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/` 下路径）：
  1. `main/UserMessage.tsx`
  2. `main/Transcript.tsx`
  3. `lib/run-clock-format.ts`
  4. `store/actions.ts`
  5. `store/api-runs.ts`
  6. `store/api-shared.ts`
  7. `store/api.ts`
  8. `store/reducer.ts`
  9. `store/reducer/runs.ts`
  10. `store/reducer/transcript.ts`
  11. `types.ts`
  12. `styles/turn-footer.css`
  13. `turn-footer-edit.test.tsx`
- Read-Only Cross-Reference Context（仅用于追踪调用链与宿主协议真实行为，不修改）：
  - `desktop/agent-desktop/src/agent/tui-host-api.ts`（`tuiRun` vs `tuiRegenerate` 的宿主语义）
  - `tui/src/host/` 中处理 `/run`、`/regenerate` 与会话 JSONL 历史截断的实现
  - `desktop/agent-desktop/src/play.ts` 与 `desktop/agent-desktop/src/fixtures.ts`（`playSteps` / `stepsForDraft` 是否派发 `user` 气泡）
  - `desktop/agent-desktop/src/lib/message-segments.ts`、`desktop/agent-desktop/src/slash/echo.ts`、`desktop/agent-desktop/src/lib/task-notice.ts`

## Owned Paths (Strict Scope)

- Allowed to modify: **NONE（严格只读审计任务）**
- Forbidden / Non-goals:
  - **严禁**修改任何源码、样式、测试或文档文件。
  - **严禁**运行构建命令、测试写入或 `git commit` / `git push` / 任何会改变工作区状态的命令。

## Audit Checkpoints（逐项核查并给出源码证据）

1. **暂停态编辑重发是否丢消息 / 错截断 / 产生重复气泡**：
   - 检查 `UserMessage.tsx`（`editable`、`submit()`、`onEditSubmit`）：当 `next === text.trim()`（未修改文本直接保存重发）时的分支逻辑，以及在编辑框打开期间会话突然进入 `running` 状态时 `useEffect` 关闭编辑态的行为（未保存草稿是否丢失、恢复时 `draft` 是否重置）。
   - 检查 `reducer/transcript.ts` 的 `edit-user-message`：截断 `[...session.messages.slice(0, idx), updated]` 时，若目标消息带有 `attachments`、后续包含并行子任务卡 / 后台任务回执（`user-notice`）或 `changes` / `compactions` / `runTrailBySession` / `contextBySession` 如何联动。
   - **重点核查 Live 模式协议断点**：`api-runs.ts` 的 `editAndResend` 先 dispatch `edit-user-message` 截断本地 `session.messages`，随后却调用 `tuiRun(...)` 而非类似 `tuiRegenerate` 的截断接口。对照 TUI host 后端实际处理 `/run` 的逻辑，核实：
     - 宿主端 JSONL / 内存上下文是否被截断？若未截断，模型收到的是否仍是未编辑前的完整旧上下文（甚至把新消息追加到旧多轮之后）？
     - 编辑**历史中间某条**用户消息（非最后一条）后，重载会话（`reload-session` / 重启应用）时旧消息是否重新出现且与新分支交错？
     - 若编辑时附加了附件（`target.attachments`），重发传给 `tuiRun` 的 `attachmentIds` 在历史消息中为空字符串（见 `types.ts` `MessageAttachment.id` 注释：`empty for history`），`.filter(Boolean)` 后附件是否静默丢失却未提示用户？
     - 若用户先切换到别的会话或 `session` 在异步 `bindWorkspace` 期间发生 `rebase-session-id`（例如未持久化新会话），`editAndResend` 是否存在类似 `startTui` 的 `liveId` 迁移保护？
   - **重点核查 Demo 模式路径差异**：`editAndResend` 在 `!tuiLiveRef.current` 时调用 `startDemo(sessionId, stepsForDraft(text))`。检查 `fixtures.ts` (`stepsForDraft`) 和 `play.ts` (`playSteps`) 是否会在第一拍再次 `dispatch({ type: 'user', ... })`，从而在界面上产生**两条相同的用户气泡**或跳过助手回复气泡。

2. **`lastRunMetaBySession` 落盘 / 重连 / 切会话一致性**：
   - 检查 `types.ts` (`lastRunMetaBySession`)、`reducer/runs.ts`（`host-restart`、`host-lost`、`run-timing`、`run-outcome`、`running`）以及 `Transcript.tsx` 读取逻辑：
     - `lastRunMetaBySession` 是否落盘（localStorage / SQLite / host meta）？应用重启或刷新后旧会话还能否恢复耗时与结束时间？
     - 当宿主发送 `run_timing` 后又紧接着发生 `run-outcome` / `running: false`、或某会话在后台结束（非 `activeSessionId`）时，`lastRunMetaBySession[sessionId]` 是否正确记录？
     - `running: true` 开始新一轮时，`lastRunMetaBySession[owner]` 是否应该清除或保留？若在运行中切会话，或一轮未跑完被中止（`cancel` / `interrupted`）直接进 `running: false` 而未触发 `run-outcome` / `run-timing` 时，`Transcript.tsx` 会显示上一轮残留的 `turnElapsedMs` 还是空值？
     - `Transcript.tsx` 中 `turnEndedAt = sessionLastMeta?.endedAt ?? session.updatedAt`：对于新创建的空会话或从未跑过的历史会话，`session.updatedAt` 充当 `turnEndedAt` 是否在 `canRegenerate` 为真时给出误导性的结束时间？以及 `formatTurnEndedAt(turnEndedAt)` 未订阅时钟 tick 时，跨过午夜或跨过 2 天阈值后是否会停留在旧格式？

3. **2 天阈值与本地时区边界（`lib/run-clock-format.ts`）**：
   - 检查 `formatTurnEndedAt(endedAt, now)` 与 `formatFullTimestamp(ts)`：
     - `now - endedAt > TWO_DAYS_MS`（`2 * 24 * 60 * 60 * 1000`）按毫秒差判断 vs 自然日跨度判断的语义差异（如 47 小时前跨了两个自然日仍显示 `MM-DD HH:mm`，是否可能显示为前天但无年份）。
     - `endedAt > now`（时钟回拨或未来时间戳）时：`now - endedAt` 为负，是否会落入 `MM-DD HH:mm`？
     - `formatIntegerSeconds` 与 `formatRunDuration` 在 `NaN` / `Infinity` / 小于 1000ms（如 `450ms` 显示 `0s`）或 >= 1 小时的格式差异（`Transcript.tsx` 用 `formatRunDuration` 还是 `formatIntegerSeconds`）。

4. **CSS 主题、布局与焦点 / 键盘交互**：
   - 检查 `UserMessage.tsx` 与 `styles/turn-footer.css`：
     - `.user-edit-btn.primary` 使用 `color: #fff` 配 `background: var(--accent)`：在亮/暗主题或壁纸自定义预设主题下，`var(--accent)` 偏亮时白色文字对比度是否足够？
     - `.user-edit-trigger` 默认 `opacity: 0`，仅在 `.user-turn:hover` / `.user-turn:focus-within` 显现：触屏/无 hover 设备或键盘 Tab 遍历未聚焦子元素时，按钮可发现性与焦点顺序（Trigger 放在 `<p className="user">` 之前，在气泡右侧还是左侧？与 `.user-bubble-row` `justify-content: flex-end` 的视觉关系）。
     - 点击「取消」或按 `Esc` 退出编辑态后，焦点是否回归原触发按钮或丢失到 `body`？
     - 编辑框打开时全局 `Esc` 监听器（`provider.tsx`）与 `UserMessage.tsx` `onKeyDown` 的传播拦截（`event.stopPropagation()`）：如果焦点不在 `<textarea>` 上（例如焦点在「保存并重发」或「取消」按钮上）按 `Esc`，会关闭编辑框还是误触发浮层关闭？
     - `SlashTurn` 与 `TaskNoticeCard` 绕过 `UserMessage` 不可编辑，但 `canRegenerate` 在最后一条仅是 `TaskNoticeCard`（`role === 'user'`）的会话中是否会被误判为可重新生成？

5. **模块隔离与测试覆盖缺口**：
   - 对照 `AGENTS.md` 检查 `turn-footer-edit.test.tsx` 及新增导出是否符合单向依赖与纯净边界。
   - 盘点缺失的测试场景（如 live/demo `editAndResend` 行为、IME 组合键 `isComposing`、`Esc` 焦点回归、`lastRunMetaBySession` 在 `host-restart`/`run-outcome`/多会话并发下的行为、`turn-footer` 在 `Transcript` 组件级渲染集成测试等）。

## Verification Commands (Read-Only Only)

```bash
git show 9c658d95 --stat
git show 9c658d95
rg -n "editAndResend|edit-user-message|lastRunMetaBySession|tuiRegenerate" desktop/agent-desktop/src/ tui/src/
```

## Output Format & Required Return Structure

按严重度分级输出全部发现：**`P0` / `P1` / `P2` / `Nit`**。每条发现必须包含：

- **标题与级别**（例如 `[P0] ...`）
- **证据位置**（精确到 `file:line` 与相关函数/分支）
- **触发路径**（前置条件 -> 用户/系统操作 -> 实际异常表现）
- **最小修复建议**（仅描述修复思路与边界，不直接改动代码）

并在末尾严格按以下字段回报：

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: `none`
- `SUMMARY`: 3–5 条核心发现摘要（附 `file:line`）
- `VERIFICATION`: 执行的只读命令、退出码与核实范围
- `RISKS_OR_NOTES`: 关联跨模块观察或测试缺口清单
