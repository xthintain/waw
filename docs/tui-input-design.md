# TUI 主工作台输入面设计（slash 命令候选 · 光标 · 界面密度）

> 对象：`@waw/tui` 独立 CLI（Ink 7 + alt-screen 满屏帧）——主工作台视图（非 hub 面板）。
> 起因（用户三反馈）：① `/` 无命令快速匹配提醒 ② 输入行无可见光标 ③ 界面太简陋，用 frontend-design 丰富。
> 视觉身份：**延续** Tokyo Night + grok-build 符号语言（`theme.ts`）——不换肤，密度与层次升级。

## 0. 设计简报

- **问题**：输入面是用户与 CLI 的唯一对话口，但现状「只见一个 ❯」——无命令地图、无光标锚点、无空态引导；顶栏/状态栏信息段扁平无焦点。
- **主任务**：输入 `/` 立即看到**命令候选**（快速匹配 → Tab/Enter 落地）；输入时**光标钉在插入点**（IME 锚定不丢）；界面在「一屏一个焦点」原则下增加信息层次。
- **一条记忆点**：**slash 候选层**——输入 `/` 的瞬间，输入行上方浮起 1 行命令候选（accent 高亮当前项），它同时充当「内容区 | 命令区」的分区。候选层出现的时刻即屏幕唯一焦点。

## 1. Token（无新色相，只给既有 token 新语义）

| Token                  | 语义（新增）                                         |
| ---------------------- | ---------------------------------------------------- |
| `accent` `#7aa2f7`     | slash 候选**当前项**（唯一亮处）；输入符 ❯（现状）   |
| `ghostFaint` `#565f89` | 候选非当前项、空态引导行、状态栏右段 `/help`         |
| `ghost` `#7d85a3`      | 候选前缀匹配部分（`/` + 已输入的部分）不强调，普通灰 |

**判断**：不加新色相——slash 层与审批 rule 行都抢焦点时，靠「出现时机」区分（审批卡出现时候选层让位，见 §3 行为规则）。

## 2. 布局（80 列基准）

```
W · A · W  web-agent cli                       desktop-vscode  ctx 12.4k/200k
──────────────────────────────────────────────────────────────────────────────
 ❯ 年后 ──
  …8 lines · 1 tool · Ctrl+E expand
 ❯ 你好 ──
  …20 lines · 0 tools · Ctrl+E expand
                                                                              ← 视口（空态时：单行引导，见下）
 new start a session   resume list sessions   clear clear view   help  tools hub  ← slash 候选行（输入 / 时出现）
❯ /                                                                             ← 输入行（真实光标锚点，Windows 自托管修复）
● stub-llm (stub demo, no apiKey) 年后 · plugins ●2 ○1 ✗0 · ⧉ 2/∞ · tools 17            /help  ← 状态栏右段右对齐
```

**空态引导**（无历史、无运行）：视口首行 `type a message to start — /tools /resume /help`（ghostFaint，左对齐；从空视口预算内出，不占额外行）。

**状态栏**：左段（模型/会话/运行态/插件电平/槽位/工具计数）↔ 右段（`/help`）两栏 space-between——信息与提示分离；窄屏右段 clip 丢弃，不折行。

## 3. 交互行为

### 3.1 slash 候选层

- 触发：普通输入态且 `input` 以 `/` 开头（hub 表单/审批/explain 子态不触发）。
- 过滤：前缀匹配 `SLASH_COMMANDS`（new/resume/clear/help/tools 五个出口名 + hub 别名映射；输入 `/h` → `help`, `hub`→tools 显示 `/tools`）。无匹配 → 行显示 `unknown: /x`（ghostFaint，选中态仍可 Enter 触发 unknown 回执）。
- 键：**Tab** 循环候选（当前项 accent）；**Enter 不变**——仍然按当前完整输入执行（`/tools` 直接执行，`/to` 则 `unknown` 回执，与现状一致，零学习成本）；`Esc`/输入非 `/` 候选层消失。
- 行数预算：恒 1 行（`slashHint` 计入 frameLayout），与 toolActive/审批同级钉固；候选超宽 clip。
- 让位：审批/HITL 激活时候选层不渲染（审批卡是焦点）；面板打开时候选层不渲染（面板路由接管）。

### 3.2 光标（Windows 修复）

- 根因（探针实证，2026-09-09）：Ink 7.1.1 win32 + fullscreen 恒走 `clearTerminal` 帧路径（`ink.js renderInteractiveFrame`）。光标序列本身由 `log.sync` 在帧内写出（`\x1b[{n}A\x1b[{x}G\x1b[?25h`，n=自帧尾上移、x=插入点列）——但 Ink 的 `throttle`（es-toolkit，`maxWait = ceil(1000/maxFps)`）在每次提交之外还会调度 **trailing 帧**：该帧无新提交、`cursorDirty` 已被上一帧消费 → clear path **无条件重写整帧**，`log.sync` 走 `cursorWasShown && !activeCursor` 分支写出 `?25l` **隐藏光标**；此后无提交，再无 `?25h`——光标「闪现随即消失」，实感为永久不可见。
- 修法：**改 Ink，不绕 Ink**。`patches/ink@7.1.1.patch` 给 `renderInteractiveFrame` 的 clear path 补上与增量路径一致的变化门控（`output === lastOutput && staticOutput 为空 && !isCursorDirty()` 时跳过重写；卸载帧与 `<Static>` 增量不跳过），trailing 帧不再重写整帧/隐藏光标。视图侧统一走 Ink 原生 `useCursor`：`x = promptWidth + lineWidth(input)`，`y = inputRowY + 1`（1-based；24 行帧、输入行 23 → 后缀 `\x1b[1A`，探针确认）。非 win32 增量路径原生支持不变。approval 态传 `undefined` 隐藏光标（沿用「审批时隐藏光标」）。

## 4. 自审（与通用套路区隔）

- ✗ 命令面板弹层（大框 + 列表 + 边框）——**单行水平候选**，1 行不遮内容
- ✗ 新渐变色/新符号——仅复用现有 token；候选层靠 accent 一处亮
- ✗ 状态栏塞满徽标——只加「两栏」结构（左信息右提示），不加新段
- ✗ 空态大图/ASCII 框——单行 ghostFaint 引导，左对齐
- ✗ 把 Enter 改成「补全优先」——保持 Enter=执行现状，Tab 才补全（肌肉记忆零破坏）
