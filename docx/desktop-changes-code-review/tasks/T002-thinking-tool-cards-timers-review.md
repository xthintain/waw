# T002: 思考卡与工具卡分离、计时器及样式审计（`de82bc28`）

- **Mode**: `READ-ONLY`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `research`
- **Workspace**: `inherit`
- **Depends On**: `-`

## Goal

对提交 `de82bc28`（`feat(desktop): split thinking/tool cards, restore timers and wp themes`）中思考卡与工具卡拆分部分（`ThinkingBlock`、`ThinkBatch`、`ToolBatch`、`ToolRow` 及相关 CSS）进行彻底的只读 Code Review 审计，聚焦计时准确度、4 种卡片样式兼容性、定时器清理、重复渲染风险与无障碍样式边界。

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Plan reference: `/home/xthintain/gitRepo/waw/docx/desktop-changes-code-review/plan/PLAN.md`
- Target Commit: `de82bc28573434296aa484d5e737807bcf43e8d7`
- Audited Files（精确文件清单，均为 `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/` 下路径）：
  1. `main/ThinkingBlock.tsx`
  2. `main/ThinkBatch.tsx`
  3. `main/ToolBatch.tsx`
  4. `main/ToolRow.tsx`
  5. `styles/think-cards.css`
  6. `styles/tool-cards.css`
- Read-Only Cross-Reference Context（仅用于追踪调用链与上游数据结构，不修改）：
  - `desktop/agent-desktop/src/main/ResponseCard.tsx`（`ThinkBatchList` 与 `ToolBatchList` 如何从 `message.thinking` / `message.segments` / `message.tools` 渲染）
  - `desktop/agent-desktop/src/agent/tui-feed-map.ts`（`tool.thinking`、`tool.thinkingMs`、`block.startedAt`、`block.finishedAt`、`tool.durationMs` 如何填充）
  - `desktop/agent-desktop/src/main/RunStatus.tsx`（对比 `formatDuration` 实现与 `run-clock-format.ts` 的 `formatIntegerSeconds`）
  - `desktop/agent-desktop/src/lib/tool-batch-summary.ts`、`desktop/agent-desktop/src/settings/app-settings.ts`、`desktop/agent-desktop/src/styles.css`

## Owned Paths (Strict Scope)

- Allowed to modify: **NONE（严格只读审计任务）**
- Forbidden / Non-goals:
  - **严禁**修改任何源码、样式、测试或文档文件。
  - **严禁**运行构建命令、测试写入或 `git commit` / `git push`。

## Audit Checkpoints（逐项核查并给出源码证据）

1. **思考卡与工具卡分离是否彻底（覆盖 4 种 `toolCardStyle`）**：
   - 检查 `ToolRow.tsx` 中的 `AmbientCard`、`WebCard`、`LineCard`、`BeatsCard` 以及 `styles/tool-cards.css`、`styles/think-cards.css`：
     - 当 `tool.thinking` 存在时，`ToolRow` 用 `.tool-row-stack` 将独立 `<ThinkingBlock>` 放在 `card` 上方。检查 4 种 `toolCardStyle`（`ambient`、`web`、`line`、`beats`）在展开/收起、多工具连续排列、`SubagentCard`/`WorkflowRunCard` 穿插时，间距、边框、左对齐、缩进及 `data-style` 选择器是否完整覆盖（例如 `think-cards.css` 是否只针对 `[data-style='ambient']` 与默认态做了差异化，`web` / `line` / `beats` 下的视觉一致性如何）。
     - `ToolRow` 中 `useCardFacts` 仍然保留了 `reasoning = (tool.thinking ?? '').trim()` 的计算但未被 4 张卡片消费，确认是否存在死代码或与 `BeatsCard`「两拍」旧 CSS 类名（如 `.card-b`、`.b-stop[data-stop='think']`）的残留耦合。

2. **`startedAt: 0` + `finishedAt: tool.thinkingMs` 的边界（`ToolRow.tsx` -> `ThinkingBlock.tsx`）**：
   - 检查 `ToolRow.tsx` 构造传递给 `ThinkingBlock` 的 `block`：
     `{ id: `${tool.id}-think`, text: reasoning, status: 'done', startedAt: 0, finishedAt: tool.thinkingMs }`。
   - 检查 `ThinkingBlock.tsx`：
     - `hasTiming = streaming || block.startedAt > 0 || block.finishedAt !== undefined`
     - `formatDuration(block.startedAt, streaming ? undefined : block.finishedAt, now)` -> `(finishedAt ?? now) - startedAt`。
     - 核实边界情况：
       1. 当 `tool.thinkingMs` 为 `0` 或小于 `1000`（如 `500`）时，是否显示 `0s`（有无意义/是否应隐藏或保留）？
       2. 当 `tool.thinkingMs` 为 `undefined` 时（例如从磁盘历史恢复、`tui-history.ts` 未记录 `thinkingMs`），`hasTiming` 为 `false`，`duration` 为 `''`，但此时如果**将来**某处传入 `startedAt: 0, status: 'streaming'`（没有真实起始时间戳），`now - 0` 会算出 Unix 纪元至今（56 年）！检查所有 `ThinkingPart` 创建点是否可能出现 `startedAt === 0 && status === 'streaming'`（与 `ThinkBatch.tsx` 的 `batchThinkingDuration` 对 `start === 0` 的分支做对比）。
       3. `ThinkingBlock` 中 `startedAt: 0` 且 `finishedAt` 为负数或 `NaN` 时的容错。

3. **`runStartRef` 在 `tool` 切换或组件重挂时的计时准确性（`ToolBatch.tsx` & `ToolRow.tsx`）**：
   - 检查 `ToolBatch.tsx` 的 `runStartRef` 与 `useEffect(..., [tone])`：
     - 当同一个 `ToolBatch` 内从 tool A（`running`）无缝过渡到 tool B（`running`），`tone` 始终为 `'run'`，`runStartRef.current` **不会重置**，但若 A 已结束（有 `durationMs`）而 B 正在跑，显示的 `spent` 是整批首次 `run` 至今的时间，而不是 A 的 `durationMs` + B 的运行时间；且当用户切走会话再切回来（组件卸载重挂载），`runStartRef.current` 重置为 `Date.now()`（重新从 `0s` 计起），丢失了之前已运行的时间！
     - 检查 `ToolRow.tsx` 的 `useCardFacts`：`runStartRef` 依赖 `[running]`。若 React 复用同一个 `ToolRow` 实例或同一会话重载导致组件重挂载，`runStartRef` 同样从 `0s` 重新计数；而如果组件 key 不变但 `tool.id` 改变（如有此情况）或 React StrictMode 双重 mount/effect，检查 `runStartRef` 是否会在 `cleanup` 里漏清或保留旧值。
     - 核查 `ToolBatch` 与 `ToolRow` 是否有 `tool.startedAt` 可用却未用、或者切换标签页后台运行（`visibilityState !== 'visible'`）切回前台时 `now` 是否要等最多 1000ms 才刷新。

4. **interval 清理与 `visibilityState` 行为**：
   - 检查 `ThinkingBlock.tsx`、`ThinkBatch.tsx`、`ToolBatch.tsx`、`ToolRow.tsx` 中的 4 个 `window.setInterval(..., 1000)`：
     - 当页面从后台切回前台（`visibilitychange` 事件）时，是否会立即更新一次 `now`，还是干等下一个 1 秒 tick？
     - 组件卸载、状态从 `streaming` / `running` 变为完成时，`clearInterval` 是否严格成对清理？
     - 长会话中有几十个并发/流式卡时，是否各自维护独立的 1s interval（相比共享 clock hook 如 `use-now.ts`）。

5. **思考与工具重复显示风险**：
   - 对照 `ResponseCard.tsx` 和 `tui-feed-map.ts`，检查：同一段模型思考有没有可能既进入 `message.thinking`（由 `ThinkBatchList` 渲染），又被写入 `tool.thinking`（由 `ToolRow` 再次渲染为 `<ThinkingBlock>`）？或者在流式阶段与工具落地阶段切换时发生重复/闪烁？
   - 检查 `ThinkBatch` 展开后内部 `<ThinkingBlock key={block.id} block={block} />` 与 `ThinkBatch` 头部是否重复展示相同信息或产生嵌套卡片边框叠加问题（如 `ThinkBatch[data-style='ambient']` 内的 `ThinkingBlock[data-style='ambient']` 出现双重左边框与双重背景叠加）。

6. **CSS 对比度、`prefers-reduced-motion` 与可访问性**：
   - 检查 `styles/think-cards.css` 和 `styles/tool-cards.css`：
     - `think-cards.css` 对 `.think-card-head:hover` 使用硬编码 `rgb(44 95 151 / 0.04)` 和 `[data-theme='dark']` `rgb(110 168 224 / 0.08)`，检查在其他自定义壁纸预设主题（如暗色非 `[data-theme='dark']` 或特定色系）下的适应性。
     - `prefers-reduced-motion: reduce` 只关闭了 `ambient` 下的 chevron `transition`，但未关闭 `.think-card-caret` 的 `think-blink` 动画、非 `ambient` 下的 `.think-card-chevron` transition、以及 `tool-cards.css` 中的 `.tool-spin` / 呼吸动画！
     - 检查 `ThinkingBlock.tsx` 与 `ThinkBatch.tsx` 头部按钮的键盘可聚焦样式（`:focus-visible`）、`aria-expanded`、`ThinkBatch` 的 `data-tone` 或空 `preview` 处理。

7. **测试覆盖缺口**：
   - 检查 `desktop/agent-desktop` 下是否存在针对 `ThinkingBlock`、`ThinkBatch`、`ToolBatch`、`ToolRow` 的单测，梳理缺失的测试点。

## Verification Commands (Read-Only Only)

```bash
git show de82bc28 -- desktop/agent-desktop/src/main/ desktop/agent-desktop/src/styles/
rg -n "ThinkingBlock|ThinkBatchList|ToolBatchList|ToolRow|thinkingMs|startedAt" desktop/agent-desktop/src/
```

## Output Format & Required Return Structure

按严重度分级输出全部发现：**`P0` / `P1` / `P2` / `Nit`**。每条发现必须包含：

- **标题与级别**
- **证据位置**（精确到 `file:line`）
- **触发路径**
- **最小修复建议**

并在末尾严格按以下字段回报：

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: `none`
- `SUMMARY`: 3–5 条核心发现摘要（附 `file:line`）
- `VERIFICATION`: 执行的只读命令、退出码与核实范围
- `RISKS_OR_NOTES`: 关联跨模块观察或测试缺口清单
