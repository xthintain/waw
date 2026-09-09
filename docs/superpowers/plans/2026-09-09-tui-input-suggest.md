# 主工作台输入面实施计划（光标修复 · slash 候选 · 界面密度）

> 设计依据：`docs/tui-input-design.md`（2026-09-09，本计划随附）。
> 范围：`@waw/tui` 输入面（chat-view/layout/commands/status-bar）；**不改 `@waw/shared-types`**、无新依赖。
> 前置：hub 处理 UI P1–P3 已落地（`763bfbe3`/`48ff96cc`/`6201b0c0`）。

**Goal:** ① Windows 下输入行真实光标可见（Ink 原生 useCursor + `patches/ink@7.1.1.patch` 根因修复）② `/` 命令快速匹配候选层（Tab 循环、Enter 行为不变）③ 界面密度提升：状态栏两栏（/help 右对齐）+ 空态单行引导。

**Architecture:** 全部落在 `tui/src/ui/` + `tui/src/state/commands.ts` + `patches/ink@7.1.1.patch`。帧恒等式：slash 候选行 = 钉固 1 行（frameLayout 加 `slashHint` 预算，与 toolActive 同列）；空态引导行 = 视口内占位（不占额外预算）；光标 = Ink 原生 `useCursor`（win32 与其余统一）。

---

### P-A: 光标修复（Ink 原生路径 + clear path 门控补丁）

**根因**（探针 3 实证，非最初判定的「Ink 不输出定位」）：win32 满屏恒走 `renderInteractiveFrame` clear path；Ink `throttle`（es-toolkit，`maxWait=ceil(1000/maxFps)`）每次提交还会调度 trailing 帧——无新提交、`cursorDirty` 已消费 → clear path **无条件重写整帧**，`log.sync` 走 `cursorWasShown && !activeCursor` 分支写出 `?25l` 隐藏光标，末帧无 `?25h`（探针：无补丁 burst 后 LAST_TAIL 以 `?2026l` 收尾，无光标序列）。

**Files:**

- Patch: `patches/ink@7.1.1.patch`（`pnpm-workspace.yaml` `patchedDependencies`）：`renderInteractiveFrame` clear path 补门控——`!isUnmounting && output === lastOutput && staticOutput === '' && !log.isCursorDirty()` 时跳过重写（与增量路径一致；`<Static>` 增量与卸载帧不跳过）。
- Modify: `tui/src/ui/chat-view.tsx`（统一 Ink 原生 `useCursor`：`setCursorPosition({ x: promptWidth + lineWidth(clippedInput), y: inputRowY + 1 })`，1-based 自输出顶部，24 行帧输入行 23 → 后缀 `\x1b[1A` 探针确认；`approval && !inExplain` 传 `undefined` 隐藏。）
- Test: `tui/test/chat-view.cursor.test.ts`（新增回归：假 TTY 显式 24×80 + maxFps 30 + 突发 `abcde`（10ms 间隔）→ **最后一帧**结尾含 `\x1b[{n}A\x1b[{x}G\x1b[?25h` 且无 `?25l`、含 `\x1b[1A`）；`tui/test/chat-view.test.ts` 3 用例改写为原生断言（初始化/输入右移/approval 无光标）；现有帧文本用例回归（剥 ANSI，不受影响）。

**注意**：测试环境 `renderToString` 无 AppContext → 光标断言仅走 `render()` 假 TTY 路径（keyRender / keyRender30）。补丁在 `pnpm install` 时应用，CI 需全新安装（patches/ 随仓库提交）。

### P-B: slash 命令候选层

**Files:**

- Modify: `tui/src/state/commands.ts`（`SLASH_COMMANDS` 表 `[{ name, alias?, desc }]`；纯函数 `matchSlashCommands(input): { name, desc }[]`（前缀匹配、hub→tools 归一、无匹配返回 unknown 项）、`slashCycle(delta, len): number`（wrap））
- Modify: `tui/src/ui/layout.ts`（`frameLayout` opts 加 `slashHint: boolean` → 钉固 1 行，viewportH 减 1；`slashLines` 恒等式）
- Modify: `tui/src/ui/chat-view.tsx`（局部 state `slashSel: number`；`useInput` 路由：普通态 `key.tab` 且 `/` 前缀 → cycle（`e`/`E` 分支不碰 Tab）；`Enter` 分支不变；渲染：`slashHint && !hubForm && !approval` 时在输入行上方插 1 行候选（`matchSlashCommands` 产出→ `Line`：当前项 accent、其余 ghostFaint、超宽 clip）；slash/lookup 状态随 input 变化重置 `slashSel`）
- Test: `tui/test/commands.test.ts`（matchSlashCommands 前缀/别名/unknown/空输入 null）、`tui/test/layout.test.ts`（slashHint 恒等式）、`tui/test/chat-view.test.ts`（假 TTY：`/`→候选行出现 + `/tools` 高亮；Tab 循环；`/to`+Enter = unknown 回执（行为不变回归）；`/tools`+Enter 打开面板回归；approval/explain 态候选行不出现；帧高恒 24）

**键位规则**：Tab 循环；Enter=执行（现状语义）；候选层只读提示 + 光标不改。

### P-C: 界面密度（两栏状态栏 + 空态引导）

**Files:**

- Modify: `tui/src/ui/status-bar.tsx`（拆两栏：左段现有行（合并 `·` 分隔?——保留双空格），右段 ` /help` ghostFaint；`Box justifyContent="space-between"` 两 `LineView`（右段 clip 到 `columns - 左段宽 - 1`，窄屏右段丢）——恒 1 行）
- Modify: `tui/src/ui/chat-view.tsx`（视口空且无 run 时：首渲染行 `type a message to start — /tools /resume /help` ghostFaint + 其余空行，仍占 viewportH）
- Test: `tui/test/status-bar.test.ts`（两栏结构：右段在行尾？测渲染文本 endswith `/help`——renderToString 下 `space-between` 输出含空格填充，断言右段存在 + 总行数 1）、`tui/test/chat-view.test.ts`（全新态首行含引导文案；非空视口无引导；帧高恒 24）

---

## 全门（每部分收尾）

```bash
pnpm --filter @waw/tui test && pnpm --filter @waw/tui typecheck && pnpm --filter @waw/tui build
npx prettier --write tui/src/ui/chat-view.tsx tui/src/ui/layout.ts tui/src/ui/status-bar.tsx tui/src/state/commands.ts tui/test/commands.test.ts tui/test/chat-view.test.ts tui/test/layout.test.ts tui/test/status-bar.test.ts docs/tui-input-design.md
npx eslint <上述 .ts/.tsx>
```

## 验收（人工）

1. `/` → 候选行浮现（`new resume clear help tools`），`/to` 只剩 `tools`；Tab 循环高亮；`/tools`+Enter 打开面板（与现状一致）；`/xy`+Enter 回执 unknown。
2. 输入任何字符/中文：光标块钉在 ❯ 后插入点（Windows Terminal），IME 候选框锚定正确；审批卡时无光标；Esc/退出后终端光标恢复。
3. 状态栏 `/help` 贴右端；空闲新会话视口首行有单行引导。
4. 面板开/关、审批、streaming、slash 候选组合下帧高恒 24，无闪烁。
