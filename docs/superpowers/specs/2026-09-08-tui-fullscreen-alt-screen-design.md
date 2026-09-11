# TUI 全屏 alt-screen 重构设计（`@waw/tui`）

- 日期：2026-09-08
- 状态：已批准（用户选型「全屏接管 alt-screen」，设计 9 节在会话中过审后落盘）
- 影响面：`tui/` 包内（workspace 叶子包，无反向依赖）；`docs/tui.md` 同步更新

## 1. 目标与形态

终端内形态从「底锚动态区 + 终端原生 scrollback」改为 **vim/htop 式全屏接管**：

- 顶栏钉物理第 1–2 行（WAW 词标 + git/ctx + 规则线）；
- 底部钉固区：流式尾巴 + 运行工具行 + HITL 弹层 + 输入行 + 状态栏；
- 中间为内容视口：所有历史按当前列宽重排，超出视口的靠内部滚动查看；
- resize / 最大化 → 全量重排（初始尺寸由 `useWindowSize` 获取，SIGWINCH 触发重渲染即「触发式检查器」）。

## 2. 技术选型（A1：Ink 7 原生能力 + 一个自建件）

Ink 7.1.1 实测提供（`node_modules/ink/build/` 源码核verified）：

| 能力                                   | 依据                                                                       | 用途                                                  |
| -------------------------------------- | -------------------------------------------------------------------------- | ----------------------------------------------------- |
| `render({ alternateScreen: true })`    | `render.d.ts:118`、`ink.js:256`                                            | alt-screen 进出/teardown 由 Ink 自管                  |
| win32 满屏帧全清                       | `ink.js:82-119`（`shouldClearTerminalForFrame`，修复 #969 右下角写格滚动） | 动态输出高度 ≥ rows 时按满屏渲染，Windows 兼容        |
| `useCursor().setCursorPosition({x,y})` | `hooks/use-cursor.js`（文档明示 IME 用途）                                 | 真实终端光标钉在输入插入点 → 中文输入法候选框锚定正确 |
| `usePaste`（bracketed paste）          | exports                                                                    | 粘贴透传，代理不破坏                                  |

**无鼠标支持** → 滚轮接入方案见 §6（**现行为 DECSET 1007 alternate scroll，无自建基建**；初版 SGR stdin 代理方案已废弃，历史保留于 §6 修订注记）。

否决项：`ink-fullscreen` 社区包（无人维护、不解决鼠标/IME，违反 Q71 最少依赖）；blessed/neo-blessed（Windows 失修，等于全部重写）。

## 3. 渲染管线（核心重构）

- **移除 `<Static>`**：alt-screen 无终端 scrollback，Static 语义作废；`render-block.tsx`（BlockView）随之删除，块样式降维为**数据**。
- 新纯函数模块 `tui/src/ui/viewport-lines.ts`（唯一渲染源，可测）：
  - `Segment = { text; color?; dim?; bold? }`，`Line = Segment[]`；
  - `blockToSegments(block) → Line[]`：user/agent/thinking/tool/hitl/system 六类块 → segment 行（颜色常量引用 `theme.ts`，渲染由 Ink `<Text>` 完成，不经 chalk/ANSI 透传）；
  - `wrapLines(lines, columns)`：词法断行 + CJK 逐字断点（`string-width` 为**唯一新增依赖**，Ink 传递依赖转正）；连续同风格 unit 合并，行尾空格修剪；
  - `sliceViewport(lines, offset, height)`：行窗口切片（内部钳制 offset，不足补空行至 height）；
  - `clipLine(line, width)`：钉固区单行元素（状态栏/输入行）超宽截断，防 Ink 换行破坏帧高数学；
  - `blocksToLines(blocks, columns)`：连续工具块间插入全宽分割线；按 `id:columns:expanded:outputReleased:outputLen` 指纹记忆化（块对象存在原地突变——`releaseOldOutputs`——指纹必须含内容标记）。
- 帧高恒等式：`2(顶栏) + viewportH + 尾巴行 + 工具行 + HITL行 + 1(输入) + 1(状态) + hint行 == rows`（见 §4）。高度不恰好时降级为底锚（Ink 满屏判定 `>=`），只影响钉框精度不破坏渲染。
- 流式尾巴、HITL prompt 均先经 `wrapLines` 再计数/截断，保证行数与 Ink 实际渲染一致。

## 4. 帧预算（`layout.ts` 纯函数，测试先行）

```
fixedChrome = 2(顶栏) + 1(输入) + 1(状态) + (exitHint?1:0)
overlay     = (activeTool?1:0) + (hitl? hitlLines : 0)
available   = rows - fixedChrome - overlay
tailMax     = streaming ? min(STREAM_TAIL_MAX, available) : 0
viewportH   = available - tailMax
```

- 替换旧 `dynamicTailLines`（去掉 min-3 下限：小终端下强制 3 行会顶穿满屏帧）；
- `hitlLines = 2(边框) + 1(标题) + (command?1:0) + wrapLines(prompt, columns-4).length + 1(键位提示)`——HITL 内容同时用同一 wrap 预折行，保证计数与渲染一致；
- 视口内容底部对齐（空行垫顶部，内容贴钉固区）。

## 5. 滚动模型（`chat-store.ts`）

- 新增 `scrollOffset: number`（视口底之上的行数；**0 = 自动跟随**，>0 = 回看历史）——不设独立 pinned 字段（offset===0 即 pinned，单一事实源）；
- 动作：`scrollViewport(delta, maxOffset)`（钳制 [0, maxOffset]）、`scrollToBottom()`；`maxOffset = max(0, 总行数 - viewportH)` 由视图层计算传入；
- 滚轮 ±3 行；PgUp/PgDn ±viewportH；发消息（`addUserText`）自动回底；
- resize 后 offset 语义按新 wrap 重钳制（sliceViewport 内钳制兜底）。

### 5.1 置顶 → 折叠 → 展开 → 分块懒加载（2026-09-08 定稿，用户设定完整闭环）

**交换（exchange）** = 一条 user 消息 + 其后所有块（直到下一条 user 消息）；`viewport-lines.buildViewportLines(blocks, columns, view)` 按交换三态物化：

- `view[head] = -1` **实况全量**：run 进行中，问题带钉视口顶（`pinnedUserId`），回答/工具在下方正常展开（帧预算 `pinnedLines` 保底，尾巴让位）；置顶窗口 `sliceWindowTop` 自锚点切片，物化即缓存引用；
- `view[head] = 0` **折叠存根**：两行（`❯ 问题` 底色行 + `⋯ N lines · M tools · Ctrl+E expand` 摘要行）。`runFinished` 自动折叠本交换（解钉回底）；resume 历史默认全折叠；
- `view[head] > 0` **展开懒加载**：自尾部物化 N 行（块边界可部分切片），截断处 `⋯ +N lines` 标记行；`Ctrl+E` 切换（目标 = 视口顶最近交换，展开首屏 = 一页）；上滚触标记 → `loadMoreExchange` 增载 **12 页**（标记出视口即停；底锚偏移下增载插在视口之上，画面不跳）。

**展开用键盘而非鼠标点击**：点击需重开 SGR 鼠标上报，会吃掉终端原生拖选复制（§6 已弃用该方案）。`Ctrl+E` 目标交换 = 视口顶行最近的 range。

### 5.2 顶部对齐 / 顺带总结 / 右侧标尺（2026-09-08 追加，用户设定）

- **顶部对齐**：`sliceViewport` 内容不足一屏时**底部补空行**——折叠存根自视口顶向下展开（新交换在下方追加、旧存根向上翻页），输入区仍钉底。
- **顺带总结**：`run-controller` 在 run 结束（finally，读走 pinnedUserId 后）fire-and-forget 调 LLM 一段话总结本交换（`exchangeSlice` 取最后一条 user 起的 Q/A 压平），回填 `chat-store.exchangeSummaries`；存根摘要行优先展示总结，无 LLM/失败回退行数统计。
- **右侧标尺（minimap）**：`layout.buildRuler`——视口右侧 `RULER_WIDTH=3` 列；内容不满屏 1:1 对齐（标记贴近存根行），超屏按比例压缩（翻页出屏仍可见）；每段完成交换一行 `--`、实况 `==`、可滚动时 `│` 示出视口窗位。视口内容折行宽度让出标尺列（`columns - RULER_WIDTH`）。

## 6. 滚轮方案（2026-09-08 二次修订：SGR 代理 → alternate scroll）

**修订原因**：初版 SGR 鼠标上报（`\x1b[?1000h\x1b[?1006h` + stdin 代理剥滚轮）占用了终端鼠标——原生拖选/复制失效，用户明确要求恢复直接拖选。

**现行方案**：DECSET 1007（alternate scroll）——alt-screen 激活时终端把滚轮转成 ↑/↓ 方向键，鼠标完全不被占用：

- `cli.ts` 启动写 `\x1b[?1007h`、退出/崩溃写 `\x1b[?1007l`（Windows Terminal 支持，tmux 同款）；
- ↑/↓ 在 ChatView `useInput` 中滚动视口 ±3 行（滚轮一格）；Ink 走正常按键流；
- `mouse-stdin.ts` stdin 代理**整体删除**（自建基建归零）；
- **直接拖选/复制恢复终端原生**；降级：不支持 1007 的终端滚轮无效，方向键/PgUp/PgDn 兜底。

## 7. 输入与 IME

- `TextInput` 保持尾部追加模型；显示内容按 `columns` 尾部截断（append-only 输入下光标恒在末尾，尾截断即正确视口）；
- ChatView 用 `useCursor` 把真实终端光标钉到输入插入点（`y = 0-based 帧行号`、`x = 2 + 显示宽度`，源自 `cursor-helpers.buildCursorSuffix` 语义）；去掉装饰用 inverse 光标块，审批态置 `undefined`。
- **y 补偿 +1（2026-09-08 实证修复）**：Ink 7.1.1 满屏帧输出不带尾换行（`ink.js:755`），`buildCursorSuffix` 假设写帧后光标在第 N 行行首——实际停在最后一行行尾（N-1 行），上移量多算一格，光标落在 y-1（「输入框与游标不在一行」bug）。传 `y+1` 补偿；探针脚本实证后删除。

## 8. 边界与取舍

- **复制**：滚轮走 1007 不占鼠标，**直接拖选即终端原生复制**；alt 缓冲退出即弃，全量历史在 `~/.waw/tui/sessions/*.jsonl`（`/resume` 可回看）。
- **console 禁令**：`patchConsole: false` 下任何直写 stdout 砸帧；stub 模式回包属流式 token（非直写），仅做英文转换。
- **内存回收**：`releaseOldOutputs` 保留（200 块窗口外释放工具正文）；released 提示文案改为指向会话文件（不再有 scrollback）。
- 退出恢复：waitUntilExit / uncaughtException 路径统一 `DISABLE_MOUSE`；alt-screen 恢复由 Ink teardown 负责。

## 9. 测试与验证门

- 新增：`viewport-lines.test.ts`（tokenize/wrap CJK 宽字符/合并/边界、slice 钳制与补位、clip、指纹缓存含 released 突变、用户块双分页线+底色）、`layout.test.ts` 重写（frameLayout 各态）、`chat-view.test.ts` 帧高 smoke（renderToString 恒 24 行）、`chat-store.test.ts` 增滚动用例。
- 调整：blocks/chat-store 中「终端 scrollback」相关断言改视口语义。
- 门：`pnpm --filter @waw/tui typecheck && test && build` + scoped eslint + prettier --check。
- 人工验证：最大化/拖拽 resize 全量重排；滚轮回看历史；中文输入法候选框锚定输入行；HITL 期间帧不塌。
