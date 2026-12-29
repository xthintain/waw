# T004: 主题 Token、纯深色可读性与壁纸插件 `chrome.ts` 修复

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Wave**: `1`
- **Depends On**: `-`
- **Audit Findings**: `[T001 F5]`, `[T002 F-02]`, `[T004 F-05]`, `[T004 P2]` (`--stop` → `--danger`、`chrome.ts` 补 `--warn`)

## Goal

修复 `[data-theme='dark']` 下 `.md-inline-code` 与 `.prose` 的低对比度硬编码浅色、补齐 `--accent-ink` 与壁纸 `chrome.ts` 的 `--warn` token、把 `chat.css` 中失效的 `--stop` 改为 `--danger`，并恢复壁纸主题下 `ambient` 思考卡的左边框与淡底样式。

## Context

- Workspace: `/home/xthintain/gitRepo/waw`
- Plan reference: `/home/xthintain/gitRepo/waw/docx/desktop-changes-remediation/plan/PLAN.md`
- Relevant files:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/base.css` (lines 40-90: `:root,[data-theme='light']` 与 `[data-theme='dark']` tokens)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugins/wallpaper/chrome.ts` (lines 19-42: `.desk` token 定义；lines 894-905: `.think-batch[data-style='ambient']` / `.think-card[data-style='ambient']`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/turn-footer.css` (lines 101-106: `.user-edit-btn.primary`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/markdown.css` (lines 80-87: `.md-inline-code`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/chat.css` (lines 158-203: `--stop`；lines 690-696: `.prose`)
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugins/wallpaper-themes.test.ts` (lines 80-120: CSS 生成断言)

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/base.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugins/wallpaper/chrome.ts`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/turn-footer.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/markdown.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/styles/chat.css`
  - `/home/xthintain/gitRepo/waw/desktop/agent-desktop/src/plugins/wallpaper-themes.test.ts`
- Forbidden / Non-goals:
  - **禁止**修改 `styles/dialogs.css`、`styles/think-cards.css`、`styles/tool-cards.css`（分属 `T005` / `T008`）。
  - **禁止**运行全量 `prettier`（仅可按需格式化本任务改动文件）；**禁止**运行 `git commit` / `git push`。

## Preserved Invariants

- 壁纸插件通过 `.desk .chat-page ...` 提供的专属配色覆盖继续有效（`.desk .chat-page .prose`、`.desk .chat-page .md-inline-code` 等保留原样）。
- 21 套壁纸预设主题全部在 `ThemeUi` 中自带 `accentInk` 与 `warn`，不得破坏任何主题的现有结构。

## Implementation Steps

1. **补齐 `--accent-ink`（`styles/base.css`）**：
   - 在 `:root, [data-theme='light']` 增加 `--accent-ink: #fff;`。
   - 在 `[data-theme='dark']` 增加 `--accent-ink: #0d1827;`（在 `#6ea8e0` 上对比度 > 8:1）。
2. **修复 `.user-edit-btn.primary` 对比度（`styles/turn-footer.css`）**：
   - 将第 104 行 `color: #fff;` 改为 `color: var(--accent-ink, #fff);`。
   - 为 `.user-edit-trigger` 和 `.user-edit-btn` 补全无障碍 `:focus-visible` 提示（不依赖 hover）。
3. **修复纯深色主题 `.md-inline-code` 与 `.prose`（`styles/markdown.css`、`styles/chat.css`）**：
   - `markdown.css:80-87`：`.md-inline-code` 将 `background: #e8eaee;` 替换为 `background: var(--surface-muted); color: var(--ink);`。
   - `chat.css:690-696`：`.prose` 将 `color: #2a313c;` 替换为 `color: var(--ink);`。
   - `chat.css:159,201`：将 `var(--stop, #b4322f)` 替换为 `var(--danger, #b42318)`（解决 `base.css` 未定义 `--stop` 的问题）。
4. **修复壁纸插件 `chrome.ts`**：
   - 在 `.desk`（lines 20-40）补充：`--accent-ink: ${ui.accentInk};` 与 `--warn: ${ui.warn};`。
   - 在 lines 894-901 恢复 `ambient` 思考卡左边框与淡底：
     ```css
     .desk .chat-page .think-batch[data-style='ambient'],
     .desk .chat-page .think-card[data-style='ambient'] {
       background: color-mix(in srgb, ${ui.thinkBg} 52%, transparent);
       border: 0;
       border-left: 2px solid color-mix(in srgb, ${ui.thinkBorder} 85%, transparent);
       box-shadow: none;
       border-radius: 0 8px 8px 0;
     }
     ```
5. **扩展单测（`plugins/wallpaper-themes.test.ts`）**：
   - 断言所有 21 套主题生成的 `sheets.chrome` 均包含 `--accent-ink: ${theme.ui.accentInk}`、`--warn: ${theme.ui.warn}`，且 `.think-card[data-style='ambient']` 规则含 `border-left: 2px solid` 与 `ui.thinkBg`。

## Verification Gate

- `pnpm --dir desktop/agent-desktop test -- src/plugins/wallpaper-themes.test.ts src/turn-footer-edit.test.tsx` -> expected: exit `0`。
- `pnpm --dir desktop/agent-desktop build` -> expected: `tsc --noEmit && vite build` exit `0`。

## Blocker Policy

若发现 `wallpaper-themes.test.ts` 中对 `chrome` 的快照/包含断言与新规则冲突，核实预期后更新对应测试断言（仅限 `ownedPaths` 内）。

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
