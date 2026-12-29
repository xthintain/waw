# T008: 思考卡 `1 + N` 去重、`ToolBatch`/`ToolRow` 持久化计时与减弱动效修复

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Wave**: `2`
- **Depends On**: `T002`
- **Audit Findings**: `[T002 F-01]` (`1 + N` 思考重复渲染), `[T002 F-03]` (`runStartRef` 重挂归零), `[T002 P2]` (`ThinkingBlock` `startedAt === 0 && streaming` 保护、`ToolRow` 死变量清理、`prefers-reduced-motion` 补全)

## Goal

在桌面端消除 `ThinkBatchList` 与每张 `ToolRow` 之间同一段思考文本的 `1 + N` 重复渲染（同时保留未在 `message.thinking` 出现的独立 `tool.thinking`），为 `ToolBatch` / `ToolRow` 接入持久化的 `tool.startedAt` 与 `visibilitychange` 立即刷新，并补齐 `ThinkingBlock` 边界保护与 `prefers-reduced-motion` 样式。

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Plan reference: `/home/xthintain/gitRepo/waw/docx/desktop-changes-remediation/plan/PLAN.md`
- Dependency outputs from `T002`:
  - `desktop/agent-desktop/src/types.ts`：`ToolCard` 已有可选 `startedAt?: number`
  - `desktop/agent-desktop/src/agent/tui-feed-map.ts`：实时 `running` 工具卡写入 `startedAt: Date.now()`
- Relevant files:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/ResponseCard.tsx` (lines 25-80)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/ToolBatch.tsx` (lines 32-199)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/ToolRow.tsx` (lines 32-125)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/ThinkingBlock.tsx` (lines 1-83)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/think-cards.css` (lines 280-301)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/tool-cards.css` (lines 48-65, 95-115, 360-385)

## Owned Paths (Strict Scope)

- Allowed to modify / create:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/ResponseCard.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/ToolBatch.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/ToolRow.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/ThinkingBlock.tsx`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/think-cards.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/tool-cards.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/main/thinking-tool-dedup.test.tsx` (new)
- Forbidden / Non-goals:
  - **禁止**修改 `tui/src/agent/runner-support.ts`、`runner-tools.ts`、`plugins/wallpaper/chrome.ts`、`agent/tui-feed-map.ts`。
  - **禁止**运行 `git commit` / `git push`。

## Preserved Invariants

- Demo 模式（`fixtures.ts` 中 `message.thinking` 为 `[]`，思考仅挂在 `tool.thinking` 上）及历史仅含 `tool.thinking` 的工具卡**必须继续渲染**其 `<ThinkingBlock>`。
- 已有独立调用 `<ToolBatchList tools={...} />` 或 `<ToolRow tool={...} />` 的其他调用方（无新增必传 prop）保持零破坏。

## Implementation Steps

1. **思考去重（`ResponseCard.tsx` → `ToolBatch.tsx` → `ToolRow.tsx`）**：
   - 定义共享规范化函数（如在 `ThinkingBlock.tsx` 导出 `normalizeThinkingText(text: string): string`，执行 `text.replace(/\s+/g, ' ').trim()`）。
   - 在 `ResponseCard.tsx` 中，当 `hasThinking` 为真时构造 `suppressedThinking: ReadonlySet<string>`：收录每个 `(message.thinking ?? [])` 项的 `normalizeThinkingText(part.text)` 以及整批非空段拼接后的 `normalizeThinkingText(message.thinking.map(p => p.text).join(' '))`。通过可选 prop `suppressedThinking` 传给 `<ToolBatchList>`。
   - 在 `ToolBatch.tsx`：接收可选 `suppressedThinking?: ReadonlySet<string>`，渲染 `tools.map(...)` 时额外追踪同一批次内已经展示过的 `tool.thinking` 规范化文本 `batchSeenThinking = new Set<string>()`（防止同一批并行工具在无 `message.thinking` 时把完全相同的 `tool.thinking` 重复渲染 N 次）：对每张 `ToolRow` 传入 `hideThinking={Boolean(norm && (suppressedThinking?.has(norm) || batchSeenThinking.has(norm)))}`（若未隐藏且 `norm` 非空则加入 `batchSeenThinking`）。
   - 在 `ToolRow.tsx`：接收可选 `hideThinking?: boolean`；仅当 `!hideThinking && reasoning` 时渲染 `.tool-row-stack` + `<ThinkingBlock>`。同时从 `useCardFacts` 中清理未消费的 `reasoning` 字段。
2. **修复 `ToolBatch` 与 `ToolRow` 持久化计时（`[T002 F-03]`）**：
   - 在 `ToolRow.tsx` `useCardFacts` 中：使用 `tool.startedAt` 作为首选起始时间戳（`const start = tool.startedAt ?? runStartRef.current`），仅当 `tool.startedAt == null` 且 `running` 时以 `runStartRef.current ??= Date.now()` 兜底（并在 `tool.id` 改变时重置 `runStartRef`）。增加 `document` `'visibilitychange'` 监听，在切回 `'visible'` 时立即 `setNow(Date.now())`。
   - 在 `ToolBatch.tsx` 中：
     - 从 `tools` 读取正在运行工具的最早 `startedAt`（`runningStart`）：`tools.reduce<number | null>((min, t) => (t.status === 'running' && typeof t.startedAt === 'number' ? (min === null ? t.startedAt : Math.min(min, t.startedAt)) : min), null)`。
     - 当 `tone === 'run'` 且有 `runningStart` 时，使用 `totalDurationMs + Math.max(0, now - runningStart)`（或无已完成工具时直接 `now - runningStart`），避免先完成的工具时长被丢弃及重挂载归零；没有 `tool.startedAt` 时回退 `runStartRef`。同样在 `'visibilitychange'` 切回 `'visible'` 时立即 `setNow(Date.now())`。
3. **修复 `ThinkingBlock.tsx` 边界与 `prefers-reduced-motion`（`P2`）**：
   - `ThinkingBlock.tsx`：`hasTiming` 改为 `streaming ? block.startedAt > 0 : block.startedAt > 0 || block.finishedAt !== undefined`（防止任何意外的 `startedAt: 0 && status: 'streaming'` 算出 Unix 纪元至今 56 年）；在 `finishedAt` 上过滤 `Number.isFinite`；同样加 `visibilitychange` 立即刷新。
   - `think-cards.css`：`@media (prefers-reduced-motion: reduce)` 补充 `.think-card-caret { animation: none; }` 与 `.think-card-chevron { transition: none; }`。
   - `tool-cards.css`：`@media (prefers-reduced-motion: reduce)` 补充 `.tool-spin { animation: none; }`、`.card-b.is-run .b-head, .card-b[data-tone='run'] .b-head { animation: none; }` 及常见呼吸/旋转动效停止规则。
4. **新增单测 `desktop/agent-desktop/src/main/thinking-tool-dedup.test.tsx`**：
   - 覆盖：`ResponseCard` 同时有 `message.thinking` 与相同 `tool.thinking` 时，页面仅渲染 1 次思考卡（不渲染 `1 + N` 次）；仅存在 `tool.thinking`（如 Demo 模式）时正常显示；并行多个工具共享相同 `tool.thinking` 且无 `message.thinking` 时仅首卡显示；`ToolRow`/`ToolBatch` 卸载重挂载后仍按 `tool.startedAt` 保持连续计时；`ThinkingBlock` 在 `startedAt: 0, status: 'streaming'` 时不渲染 56 年时长。

## Verification Gate

- `pnpm --dir desktop/agent-desktop test -- src/main/thinking-tool-dedup.test.tsx` -> expected: exit `0`。
- `pnpm --dir desktop/agent-desktop build` -> expected: `tsc --noEmit && vite build` exit `0`。

## Blocker Policy

若 `ResponseCard` 在某些测试中依赖未在 `ownedPaths` 内的子组件 context，使用局部 provider/mock 包裹，禁止越界修改其他组件。

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
