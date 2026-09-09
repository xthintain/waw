# TUI 工具/插件 Hub 处理 UI 设计

> 对象：`@waw/tui` 独立 CLI（Ink 7 + alt-screen）——不是 web、不是 VS Code。
> 基础：25 工具面（17 工具 + 插件 hub，commit `ea49a9f5`）已落地，缺人类处理界面。
> 视觉身份：Tokyo Night 基调 + grok-build 符号（`theme.ts`）——本设计**扩展**该语言，不换肤。

## 0. 设计简报

- **问题**：hub 建好了，但用户在终端里看不到、也操作不了——`/tools` 只是一段 `pushSystem` 平铺文本（`run-controller.ts:312`）；插件状态/工具禁用/useCount/调用中护栏全在内存里，无呈现。
- **受众**：终端重度用户（本机管理员）。**主任务**：一瞥知道「有什么、什么在跑、什么在等批准」，并**就地处理**（启用/禁用/导入/卸载/批准/拒绝）。
- **三区**（一个屏幕上至多一个抢焦点）：
  1. **库存面板**（插件/工具 inventory）——`/tools` 升级为交互面板
  2. **运行态**（在跑什么、跑多久、插件电平）——顶栏/工具行/状态栏三段增强
  3. **审批卡**（HITL）——已有外框，重排内容层次

## 1. Token 系统（复用 + 新语义，无新色相）

| Token        | 值（现状） | 新语义                                     |
| ------------ | ---------- | ------------------------------------------ |
| `accent`     | `#7aa2f7`  | 面板选中行、输入符 ❯（**一屏只此一处亮**） |
| `ok`         | `#9ece6a`  | 插件 connected、工具 enabled、工具成功     |
| `err`        | `#f7768e`  | 插件 error、工具失败、审批危险度           |
| `warn`       | `#e0af68`  | 运行中 spinner、shell/workspace 审批       |
| `thinking`   | `#bb9af7`  | ✻ 思考流（现状不变）                       |
| `tool`       | `#7dcfff`  | 工具名（现状不变）                         |
| `ghost`      | `#7d85a3`  | 常规条目、状态栏词标                       |
| `ghostFaint` | `#565f89`  | 分区细线、面板眉标、键位提示               |
| `ember`      | `#ff9e64`  | **唯一暖强调**：审批命中规则名             |
| `userBg`     | `#292e42`  | 用户消息隔离区（现状不变）                 |

**状态点语言（symbol，不依赖颜色）**：

| 符号 | 含义                                 | 适用                                      |
| ---- | ------------------------------------ | ----------------------------------------- |
| `●`  | ok / connected / enabled             | 插件已连接、工具可用、工具成功            |
| `◌`  | loading / pending                    | 工具运行中、插件加载中（现有 pending）    |
| `○`  | disabled / not-loaded / readonly-off | 工具被禁用、插件未启用、lb env 只读       |
| `✗`  | error                                | 插件 error、工具失败（现状 err 文本带 ✗） |
| `⚠`  | warn                                 | stub 模式、审批待处理（状态栏红灯）       |

## 2. 版式与恒等式

主工作台列不变：`顶栏(2) + 视口 + 钉固(尾巴/工具行/审批/输入/状态栏) == rows`（`layout.frameLayout`）。

**Hub 面板 = 切换式覆盖层**：保留顶栏 + 状态栏 chrome；面板主体占据视口区域，行数并入恒等式：

```
frameLayout 新增 opts.hubOpen: boolean
fixed  = TOPBAR_LINES + 1(输入) + 1(状态) + hint
面板期 viewportH = 0（历史整体让位，回夹后恢复）
面板期尾部/工具行/审批 全部让位（面板打开时逼近互斥：运行中 panel 打开会先折叠尾巴）
```

窄屏降格（`columns < 56`）：条目只显示 `状态点 + 名称（截断）`，动作列整个隐掉（勿用；用 `[h] hint` 再看）。

对齐：**左对齐**。名称列定宽（动态：最长名 +2），状态列右侧对齐；不居中、不两端对齐。

## 3. 逐屏 Mockup（80 列基准）

### 3.1 视图 A —— 主工作台 + 运行态增强（默认视图）

```
W · A · W  web-agent cli                       desktop-vscode  ctx 12.4k/200k
──────────────────────────────────────────────────────────────────────────────
❯ 检查一下 MCP 插件                              │ --  (ruler minimap)
⎿ ● plugin::list · 2 plugins                   │ --
⎿ ● tool::load · filesystem · 2 tools          │ --
✻ 先看插件状态再动手…                             │
agent 文本流…                                   │
◌ fs::read_file · package.json · 1.2s · fs2    │ ==  ← 运行中工具行（增强）
⚑ Shell command approval
│ command: rm -rf *                            │  ← 审批卡（见 3.3）
│ rule: blacklist · rm -rf *                   │
│ [Y] approve  [n] deny  [E] deny+explain  Esc │
❯                                              │
● gpt-4o (stub demo, no apiKey)  ⠋ running · plugins ●2 ○1 ✗0 · ⧉ 2/∞ · tools 17 · /help
```

（状态行为实际渲染段序：busy 用 Braille spinner 帧、插件三态计数、槽位 `⧉ l/m`（无上限恒 `∞`）、工具总数恒显。）

（左列内容宽 = columns - RULER_WIDTH；右 ruler 如现状）

**运行态增强点（delta 清单）**：

1. `RunningToolRow`：`spinner + tool(bold,tool色) + summary(dim) + elapsed(tool色) + plugin 源(ghostFaint)`——恒 1 行：`◌ fs::read_file · package.json · 1.2s · fs2`
   - `ToolBlock` 加 `pluginId?`（run-controller 从 registry 定义取），未知源不显示
   - elapsed 用 `formatMs`（theme.ts 已有），>=1s 显示 `1.2s`
2. `StatusBar` 加段：`plugins ●2 ○1`（hub.list() 计数：connected/not-loaded）+ `tools 17`；busy 时 `运行中 ◌ 2/3`（2/3 = hub slots.queue 占用/上限，`getMaxLoadedPlugins`）；stub 黄牌保留
3. 顶栏 `A` 点燃逻辑不变；ctx 计量不变

### 3.2 视图 B —— `/tools` 面板（hub inventory，交互覆盖层）

```
W · A · W  web-agent cli                       desktop-vscode
──────────────────────────────────────────────────────────────────────────────
 tools · 3 plugins · 17 tools                  ← 眉标 ghostFaint + 汇总，下无规则线
 ●  filesystem        mcp    2 tools  loaded 4×   [c] cfg [u] uninstall
 ○  env:github        mcp    env      (readonly)
 ✗  legacy-fs         mcp    error   last: spawn ENOENT  [r] reload
 ────────────────────────────────────────────── ← 分区细线（ghostFaint）
 ●  shell::exec       builtin enabled  used 12×
 ○  fs::write_file    builtin disabled          [e] enable
 ◌  tool::load        builtin running…
 ──────────────────────────────────────────────
 [j/k] move  [Enter] tools  [l] load  [u] uninstall  [r] reload
 [c] configure  [d] disable  [e] enable  [i] import  [q] close
❯                                              ← 输入行保留（不抢）
● gpt-4o · idle · 17 tools /hub /help
```

**行为规则**：

- 打开：`/tools`（别名 `/hub`）——覆盖层替换视口；关闭 `q`/`Esc`，回到原 scrollOffset
- 数据源：`composition.pluginHub.list()`（PluginHubEntry：status/loaded/toolCount/useCount/tools）+ `surface.statusSnapshot()`（enabled/disabled/advertised）
- 三档排列：插件段（stored + env + builtin 摘要行）→ 工具段（按 registry.list() 序）
- 两段标题不复刻 top bar 的 `·` 样式——分区只用 ghostFaint 细线
- 动作映射（与工具层同名，不造新词）：`l`=load / `u`=uninstall / `r`=reload / `c`=configure（内联最小表单）/ `d`=disable / `e`=enable / `i`=import（粘贴 claude/codex MCP JSON）
- 保护名单（PROTECTED_TOOL_NAMES）条目动作键灰显（`[d]` → `d` ghostFaint + 提示 `protected`）
- 动作结果以 `pushSystem` 单行回执（`uninstalled legacy-fs` / `enabled fs::write_file`），不弹二层面板

### 3.3 视图 C —— 审批卡（内容层次重排）

```
⚑ Shell command approval                    (圆角框，warn 边——现状保留)
   shell::exec                              ← 来源行（ghostFaint，新；事件无 tool/plugin 字段，固定文本）
   command: rm -rf *                        ← inverse（现状保留）
   rule: blacklist · rm -rf *               ← ember 唯一暖强调（新）
   黑名单命中：禁止 rm -rf *。拒绝或改用白名单命令。  ← prompt（warn 内容区）
   [Y] approve  [n] deny  [E] deny+explain  Esc interrupt   ← 键位行（dim）
```

- 层级（从上到下）：标题 → **来源行**（shell_approval 显示 shell::exec，其余品类无）→ 命令（inverse）→ **命中规则**（ember）→ 原因 → 键位
- 无 command 的品类（plan_approval/workspace_switch/prompt）：prompt + 键位；prompt 类沿用输入行回复
- 新增键 `E`（大写，仅 shell_approval）＝ deny + explain：输入行预填 `deny: ` 前缀（**审批卡保留**），输入原因 Enter 提交（空输入回退标准 deny）；Esc 退回审批面（新 flow，见 §5 实施面）
- 危险度：shell_approval/workspace_switch = warn；plan_approval = accent；prompt/present = 无框（现状）

## 4. 状态机

**面板**：`closed → open(加载 hub.list + snapshot) → ready/narrow → closed`（Esc 任何态可关；加载中显示 ◌ 单行）
**插件条目态**：`installed(○) → loading(◌) → connected(●) / error(✗) → uninstalled`（reload 重走 loading）
**工具态**：`enabled(●) / disabled(○) / protected(◢ 灰键) / running(◌)`
**审批**：`pending(⚠ 状态栏) → approved / denied / denied+explain → cleared`

## 5. 实施映射（分阶段，供确认后执行）

| Phase     | 文件                                                                                                                                                                                                                             | 内容                                          |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| P1 面板   | `state/commands.ts` `state/chat-store.ts`（+hubOpen/selection/hubEntries）`ui/hub-panel.tsx`（新）`ui/layout.ts`（+hubOpen 预算）`state/run-controller.ts`（/tools 打开 + hub.* 动作）`test/{hub-panel,layout,commands}.test.ts` | 最小闭环：打开/浏览/关闭 + l/u/r/c/d/e/i 动作 |
| P2 运行态 | `state/blocks.ts`（ToolBlock.pluginId）`state/run-controller.ts` `ui/tool-call-block.tsx` `ui/status-bar.tsx` `test/*`                                                                                                           | 工具行 elapsed+源；状态栏 plugins/tools 段    |
| P3 审批   | `state/blocks.ts`（ActiveHitl.tool?/rule?）`ui/hitl-prompt.tsx` `ui/chat-view.tsx`（E 键）`test/*`                                                                                                                               | 来源行/rule 行/E=deny+explain                 |

**质量底线**：色盲安全（符号非颜色判定）；仅键盘（j/k/Enter/单键）；窄屏降格；帧恒等式仍成立（hubOpen 计入预算）；全部 TDD。

## 6. 自审：与通用套路的区隔

- ✗ 满屏 ASCII 大框/表格花框 —— 单行条目 + 分区细线
- ✗ 每插件一张卡片 —— 一屏列表 + 两列对齐
- ✗ 面板顶部 ALL-CAPS 眉标 —— ghostFaint 小写词标（延续现有「web-agent cli」副标）
- ✗ 中段额外 `·` 连接串 —— 中点是 W·A·W 身份专属；面板内不用
- ✗ neon 高亮 —— accent 只在选中行；ember 只在 rule 行
