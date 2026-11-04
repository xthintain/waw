# 设计稿 vs 实时实现 核对报告

核对日期：2026-10-10；核对对象：`design/*.png`（界面稿）vs 实时运行的 http://127.0.0.1:5190/（vite，PID 185258）。
方法：读图（三张设计稿）+ 源码事实（`src/**`）+ 实时浏览器量测（`getBoundingClientRect` / `aria-*` / 交互点击）。只读核对，**未改动任何实现代码**。

视口实测 1876×922；界面稿窗口 1440×860（`board.html` `.win`）。`Emulation.setDeviceMetricsOverride` 不生效，故**按比例与结构核对**，不逐像素比。

---

## 一、符合设计的部分

### 标准模式（结构与卡片全中）

| 项          | 设计稿                            | 实时                                                                                          | 结论      |
| ----------- | --------------------------------- | --------------------------------------------------------------------------------------------- | --------- |
| 骨架        | 白色侧栏 + 聊天主区               | `aside.nav`(0–200px) + `section.chat-page`(200–1864px)                                        | ✅        |
| 标题区      | 「登录页的错误提示 / web-agent」  | `div.thread > div.who`（`<strong>` + `<span>`）                                               | ✅        |
| 用户气泡    | 右对齐浅蓝                        | `p.user` 右对齐浅蓝（`styles.css:253 max-width:78%`）                                         | ✅        |
| 响应卡      | 白圆角卡：导语 + 分隔 + 工具行    | `div.response > p.prose` + `div.tools`                                                        | ✅        |
| 工具行标题  | 说明粗体在左，类别标签 + 状态在右 | `button.tool-head > strong` + `span.name` + `span.state.ok/.run`                              | ✅        |
| 参数/结果块 | 灰底 `参数`/`结果` 两段           | `div.tool-body > p + pre` ×2                                                                  | ✅        |
| 状态配色    | 完成绿 / 运行中蓝                 | 完成 `rgb(34,114,78)`、运行中 `rgb(44,95,151)`、说明 `rgb(28,33,43)`、类别 `rgb(138,146,158)` | ✅        |
| 底部输入    | 「接着改」+ 圆形蓝色 ↑            | `form.composer > textarea[placeholder=接着改]` + `button.send`                                | ✅        |
| 横向溢出    | —                                 | `offscreen = []`（两种模式均空）                                                              | ✅ 无越界 |

### 专注模式（结构全中）

| 项        | 设计稿                                           | 实时                                                                                                    | 结论        |
| --------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------- | ----------- |
| 左右分栏  | 左聊天占 1/6                                     | `div.focus-body` 网格 `minmax(0,1fr) minmax(0,5fr)`（`styles.css:56`）→ 313 : 1563 = **16.6% : 83.3%**  | ✅ 精确 1/6 |
| 左栏内容  | 会话标题 + 用户请求 + 当前工具槽 + 输入 + 模式坞 | `section.focus-chat[aria-label=聊天]`：`Mark`+标题 / `FocusLog` / `FocusSlot` / `Composer` / `ModeDock` | ✅          |
| 槽位语义  | 当前工具整段盖住上一条，不并列                   | `FocusSlot` 单槽：无则空 `<div class="slot"/>`；有则一个 `<small>`+`<p>`                                | ✅          |
| 主画面    | `section.stage` + 四个 tab                       | `section.stage[aria-label=主画面]`，`button[role=tab]` ×4（代码更改/浏览器/控制台/模型设计），条高 48px | ✅          |
| tab 切换  | 可切换                                           | 实测：点 tab#0 → `aria-label=代码更改`、`aria-selected=true`、内容=diff；点 tab#1 → 回浏览器            | ✅ 正常     |
| diff 内容 | `8 -` 弹层 / `8 +` 行内错误                      | `DiffSurface` `.row.del`/`.row.add` 行号 8、标记 `-`/`+`，文案逐字一致                                  | ✅          |

---

## 二、与设计稿不一致（差异清单）

按「影响演示效果」从高到低：

### D1 · 专注模式首屏不是设计稿那一页 ⚠️

- **设计稿**：`workspace-focus.png` 首屏 = `代码更改` tab 激活，展示 diff（`src / pages / LoginPage.tsx`）。
- **实时**：首屏 = `浏览器` tab 激活，展示登录表单。
- **根因（代码事实）**：`fixtures.ts:21-22` 登录会话 `readySurfaces:['diff','browser']` + `activeSurface:'browser'`；且 `store.tsx` 收到新工具时会把 `activeSurface` 顶成该工具的 surface。
- **定性**：不是 bug，是**演示数据与界面稿的叙事时刻不同**（实时数据把「浏览器打开」当最新步骤）。但用户点开专注模式第一眼看到的不是设计稿那张图。

### D2 · `控制台` / `模型设计` 两个 tab 永远点不开 ⚠️

- **实时**：两 tab 恒为 `class="off"` + `disabled`（初始实测 `dis=true cls="off"`），点击无任何反应。
- **根因**：tab 的 `disabled={!ready}`，`ready = session.readySurfaces.includes(id)`；而全量 grep `surface:` 只有 `diff` / `browser`（fixtures.ts 137/145/160/165 行、play.ts:111）——**没有任何工具步产出 `console` 或 `model`**。
- **连带**：`ConsoleSurface.tsx` / `ModelSurface.tsx` 是**死代码**（组件存在、演示里无路径可达）。
- **定性**：设计稿四个 tab 等权重并列，实时只通 2/4。README 第 19 行「右侧主画面按工具打开代码 diff、浏览器、控制台、模型设计」与实际不符。

### D3 · 侧栏宽度 200px，界面稿 260px（同比例）

- **界面稿**：`board.html` `.standard { grid-template-columns: 260px minmax(0,1fr) }`（1440 宽下占 18.1%）。
- **实时**：`styles.css:50` → `grid-template-columns: 200px minmax(0,1fr)`（1876 宽下占 10.7%）。
- **定性**：设计稿是**固定像素**（260px）不是比例，实时也是固定像素（200px）。两者都非响应式，但取值不同，窄屏下视觉密度差得更远。

### D4 · 「看一轮」按钮不存在 ⚠️

- **README 第 11 行**：「点『看一轮』看同一段任务在两种模式下的样子。」
- **实时**：DOM 无此按钮；`src` 全量 grep `看一轮|演示|一轮` = **0 匹配**。
- **实际入口**：只有 `Composer` 的发送键（`store.tsx:235 send()` → `stepsForDraft()`）。即「看一轮」这个承诺的入口在实现里缺失（或被改名未同步文档）。

### D5 · README「点开才看参数和结果」与实际相反

- **README 第 15 行**：「说明在标题上，**点开才看**参数和结果」。
- **实际**：`ToolRow.tsx:7` `useState(tool.status === 'done')` → **完成的工具默认展开**，`useEffect` 在 status→done 时强制 `setOpen(true)`。实时实测：完成卡 `aria-expanded=true` + `.tool-body` 可见；运行中卡 `aria-expanded=false` 无 body（点击也无反应，因为 `if (done)` 才切）。
- **设计稿** `response.png`：完成卡是**展开**的（含 `参数`/`结果` 两块）——**实现与设计稿一致，README 才是错的**。

### D6 · README 描述的侧栏内容与实现不符

- **README 第 15 行**：「左上是打开、创建项目、远程。下面是当前项目的文件。」
- **设计稿** `workspace-standard.png` 侧栏：工作区 + 打开/创建/远程；项目列表（web-agent / edge-worker）+ 会话列表——**不是**「当前项目的文件」。
- **实时** `StandardSidebar.tsx`：`SessionList`（会话）——**同样不是文件列表**。
- **定性**：README 这句与设计稿、实现**三方都不符**（最像是一句过期描述）。

---

## 三、结论

**标准模式：符合设计稿**（结构、配色、卡片、气泡、输入区全部对齐，无溢出）。
**专注模式：结构符合**（1/6 分栏、单槽、四 tab、diff 内容全部对齐），但**有 4 处演示层面的偏差**：

1. 首屏是浏览器页，不是设计稿的 diff 页（D1）；
2. `控制台`/`模型设计` 两个 tab 死锁，对应两个 surface 组件在演示中不可达（D2）；
3. 侧栏 200px ≠ 界面稿 260px（D3，设计稿与实现都是固定像素）；
4. 「看一轮」按钮、README 三处文案（D4/D5/D6）与实现或与设计稿不符。

**性质判断**：全部差异集中在「**演示数据/文档**」层，**没有一处是布局或交互机制的结构性缺陷**——`styles.css` 与各 surface 组件的实现忠实于设计稿。要消除差异，改的是 `fixtures.ts`（补 `console`/`model` surface 步骤、调 `activeSurface`）、`README.md`（改文案）和 `styles.css:50`（对齐 260px），均不动组件结构。

---

## 附：实时量测原始值（视口 1876×922）

```
standard: mode=standard  nav=0..200(w200)   chatPage=200..1864(w1664)  offscreen=[]
focus:    mode=focus-body focusChat=0..313(w313) stage=313..1876(w1563) tabs h=48  offscreen=[]
tab 初始: 代码更改 dis=false sel=false cls=null | 浏览器 dis=false sel=true cls="on"
          控制台  dis=true  sel=false cls="off" | 模型设计 dis=true sel=false cls="off"
tool 行:  [完成  aria-expanded=true  body=true] [运行中 aria-expanded=false body=false(点击无效)]
```

---

## 四、重构修复与复测（2026-10-12）

按上表 D1–D6 做了修复（改 `fixtures.ts` / `ToolRow.tsx` / `styles.css` / `README.md`，不动组件结构），`tsc --noEmit` + `vite build` 全绿，5190 实测复核：

| #   | 修复                                                                                                                  | 复测证据（@1440×860）                                                                                                 |
| --- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| D1  | `loginSession.activeSurface` → `'diff'`                                                                               | 焦点首屏 `stage [aria-label]=代码更改`，四 tab 中「代码更改」`aria-selected=true`                                     |
| D2  | 补 `browser::console` / `model::design` 步骤（fixture 卡 + `DEMO_STEPS` + `stepsForDraft`）+ `readySurfaces` 四面齐备 | 四 tab 全部 `dis=false`；点「控制台」→ `aria-selected` 移到第 3 个、stage label=控制台（原死锁已通）                  |
| D3  | `styles.css:50` 侧栏 `200px → 260px`                                                                                  | `aside.nav` 实测 260px                                                                                                |
| D4  | README:11「看一轮」→「输入框写一句再回车（或点 ↑）」                                                                  | 文案与唯一入口（Composer `send`）一致                                                                                 |
| D5  | `ToolRow` 运行中卡也允许展开                                                                                          | 点运行中卡 → `aria-expanded=true`，body 显示 `参数\|url: /login\|结果\|运行中…`；完成卡默认展开不变（README:15 同步） |
| D6  | README:15「当前项目的文件」→「按项目分组的会话列表」（与实现 `SessionList` 一致）                                     | 文案与实现一致                                                                                                        |

**几何复测（视口 1440×860，修复后）**：

```
标准: aside.nav=260  body.scrollWidth==clientWidth==1440 (hOverflow=0)  off=[]
专注: focus-chat=240 : stage=1200 (240/1440≈1/6)  hOverflow=0  off=[]
重放: 输入回车 → diff/console/model/browser 四卡依次出现，四 surface 全点亮
tab:  代码更改 sel=true | 浏览器/控制台/模型设计 全 dis=false（原 控制台/模型设计 恒 disabled 已消除）
```

**结论**：D1–D6 全部修复并通过浏览器复测；四 tab 从 2/4 可用 → 4/4 可用，两个 surface 组件不再不可达，几何无溢出，README 三处文案与实现对齐。

---

## 五、四个假面板的清理（2026-11-04）

上一节的 D2 是用 fixture 步骤把两个死页签「点亮」的：`browser::console` / `model::design` 只是演示卡，真实链路里既没有浏览器数据也没有模型数据。四个 surface 组件本身也全是硬编码 JSX（`LoginPage.tsx` 的假 diff、假登录页、两行假日志、三个假线框）。同时 `tui-feed-map` 把每张工具卡都标成 `console`，reducer 又在每个 `tool` 事件里无条件抢焦点，所以模型一动工具，专注模式就被切到假控制台。

本次改成两块有真实数据的面板：

| 面板     | 数据来源                                                                                                               | 行为                                                                                       |
| -------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 代码更改 | TUI 宿主在 apply-patch 工具块上新增的 `diff` 字段（`cmd::apply_patch` / `fs::apply_patch`，≤ 64 KiB，`diffTruncated`） | 取**最近一条带补丁**的卡；徽标沿用该卡状态（应用中 / 已应用 / 失败），解析失败回退原始文本 |
| 控制台   | 本会话全部工具卡                                                                                                       | 最近 100 条：状态、工具名、说明、耗时、结果前 6 行 / 600 字；运行中自动跟随尾部            |

焦点的规则也一起改了：`activeSurface` 为 null 时聚焦本次 surface；仅当**新出现**的 surface 排名更高（diff 2 > console 1）且用户没手点过页签时才接管；用户点过页签后置 `surfacePinned`，不再被抢。

**破坏性变更**：`stage.browser` / `stage.model` 从 `UI_SLOT_IDS` 删除，已安装插件的对应贡献会变成 unknown-slot（仓库内无使用者）。旧会话没有 `diff` 字段，代码更改页签保持不可用，向后兼容、无需迁移。
