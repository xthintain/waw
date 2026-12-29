# T001–T004 Code Review 审计汇总与独立复核（`VERIFY.md`）

- **Date**: `2026-12-29`
- **Scope**: `29332bb7`, `16e64172`, `d5dfe9c9`, `9c658d95`, `de82bc28`, `7a647cab`
- **Mode**: Strict read-only audit (`Gemini Hydrogen (High)` 文档拆解 → 4 × `Gemini Helium (High)` 并行只读审查 → Tier 1 汇总归档)
- **Production Source Changes**: `none`（仅新增本审计文档目录）

## 严重度统计

| 任务     | 域                                                                 |    P0 |     P1 |     P2 |   Nit |
| :------- | :----------------------------------------------------------------- | ----: | -----: | -----: | ----: |
| T001     | 原地编辑重发 & 回合底部计时 (`9c658d95`)                           | **2** |  **4** |      5 |     4 |
| T002     | 思考/工具卡分离 & 计时 & 样式 (`de82bc28`)                         |     0 |  **3** |      6 |     3 |
| T003     | 壁纸预设主题 & 全量背景 (`de82bc28` + `7a647cab`)                  |     0 |  **5** |      7 |     1 |
| T004     | 浮层/Esc/z-index/主题 Token (`29332bb7` + `16e64172` + `d5dfe9c9`) |     0 |  **5** |      5 |     1 |
| **合计** |                                                                    | **2** | **17** | **23** | **9** |

## 优先修复清单（P0 + P1）

### P0（必须立即修）

1. **[T001 F1] Live `editAndResend` 仅截断前端未截断宿主历史**：`api-runs.ts:364,392-398` 调 `POST /run`（无截断语义、无 `suppressUserTurn`），模型仍看到旧上下文，重载后永久分叉。
2. **[T001 F2] Demo `editAndResend` 重复追加用户气泡**：`api-runs.ts:364-368` → `stepsForDraft(text)` 首步仍为 `{ type: 'user', text }`。

### P1（高优先级）

3. **[T002 F-01] 同一段思考在 `ThinkBatchList` 与每张 `ToolRow` 上方重复渲染 `1 + N` 次**：`runner-support.ts` + `runner-tools.ts` 同时写入 `message.thinking` 与每张 tool block，`ToolRow.tsx:108-120` 拆分后常驻展示。
4. **[T002 F-02] 壁纸插件 `chrome.ts:894-901` 覆盖了 `ambient` 思考卡左边框与淡底**：`de82bc28` 在 `think-cards.css:193-200` 的样式在壁纸主题下失效。
5. **[T002 F-03] `ToolBatch`/`ToolRow` `runStartRef` 局部计时在切会话/重挂载后归零**：`ToolCard` 缺少持久化 `startedAt`。
6. **[T003 F-01] `WallpaperPopover.tsx:115` 误用 `local:` 前缀**（实际为 `local-`），本地壁纸全被误归为 `'light'` 组。
7. **[T003 F-02] `WallpaperPopover.tsx:168` & `WallpaperWorkshop.tsx:80` `onMouseDown stopPropagation` 阻断下拉框点击空白关闭**。
8. **[T003 F-03] `WallpaperPopover` 未监听 `StorageEvent`**，插件/跨标签页/斜杠命令改绑定后回显陈旧。
9. **[T003 F-04] `applyPresetTheme` 无提示强制换图且与 `THEME_NONE` 语义不对称，`resetPresetThemes` 无二次确认**。
10. **[T003 F-05] `WallpaperWorkshop.tsx:141-181` 将插件 `PluginSection`（含 `ThemeBar`+`GalleryGrid`）置于 `.wp-gallery-sec` 之上导致双画廊重复**。
11. **[T001 F3] 编辑历史用户消息时附件 `id: ''` 被静默过滤，但 UI 芯片仍保留**。
12. **[T001 F4] `lastRunMetaBySession` 丢弃宿主 `endedAt`、仅存内存、漏记后台会话、跨轮次泄漏旧 `elapsedMs`、缺 `delete-session`/`clear-transcript`/`rebase-session-id` 清理**。
13. **[T001 F5] 深色及壁纸暗色主题下 `.user-edit-btn.primary` 白字对比度仅 `1.33:1`~`2.52:1`**。
14. **[T001 F6] `UserMessage.tsx:67-80` `Esc` 仅监听 `<textarea>`，焦点在编辑按钮上会泄漏到全局 `provider.tsx`**。
15. **[T004 F-01] `z-index` 层级倒置**：`HitlDialog`/`PresentGallery`（60）被 `.modal-back`（70）遮挡，`RequestDialog`（70）被 DOM 靠后的 `CommandPalette`/`BackgroundTaskPanel`/`PluginOverlays` 压住。
16. **[T004 F-02] `RequestDialog` `danger: true` 不聚焦弹窗内，导致 `Escape` 失效**。
17. **[T004 F-03] `WorkspacePopover.selectRemoteProject` 无防重、`.catch()` 为死代码、失败静默建孤立会话、晚到 `.then()` 强切并误关浮层、未过滤归档会话**。
18. **[T004 F-04] `HelpPanel.tsx:14-19` 独立监听 `window` `Escape` 穿透关闭背后弹窗**。
19. **[T004 F-05] 纯深色 `[data-theme='dark']` 下 `.md-inline-code`（`markdown.css:83`）与 `.prose`（`chat.css:693`）硬编码浅色，对比度约 `1:1` 不可读**。

## 独立复核结论

- 4 个 subagent 均严格保持只读，未修改任何生产源码。
- 关键证据已核实：`git diff` 与目标行号一致；`git status` 仅包含 `docx/desktop-changes-code-review/`。
- **建议下一步**：按 `P0 → P1 → P2` 分批修复（如 `/helium-atomic-dispatch` 开一轮 remediation）。
