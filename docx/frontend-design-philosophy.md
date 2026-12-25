# WAW 新一代前端设计理念：全息实景与跟随式交互（Holographic & Contextual UI）

- **文档位置**：`docx/frontend-design-philosophy.md`
- **动态预览图（纯原生 SVG SMIL 动画，零 `<style>` 依赖，兼容严格 CSP 与各类 Markdown 预览器）**：
  - [`01-contextual-settings.svg`](./frontend-design-philosophy/01-contextual-settings.svg) —— 理念一：设置跟随 UI（复用现有聊天正文与 `.ask` 输入框样式，工具 Bar 去框体，模型切换内嵌打开模型弹窗）
  - [`02-holographic-stage.svg`](./frontend-design-philosophy/02-holographic-stage.svg) —— 理念二：全息感受四态全流程（全屏实景 + 置顶无框工具 `description` 随动作实时过渡 + 快照蒙版展开正常聊天页）
  - [`04-action-stream-sync.svg`](./frontend-design-philosophy/04-action-stream-sync.svg) —— 理念二专项特写：动作流页面（从 0s 直接演示置顶工具 `description` 上浮接力过渡 + 下方无框工具行 1:1 逐拍跟进 + 右上恢复全屏按键聚焦显字）
  - [`03-ambient-plugins-workspace.svg`](./frontend-design-philosophy/03-ambient-plugins-workspace.svg) —— 理念三：插件与工作区极简归位（壁纸角落小弹窗 & 切换项目/Remote Agent 小弹窗，均带一键全屏展开详细细节 UI 按键）
  - [`05-workflows-trees-netdisk.svg`](./frontend-design-philosophy/05-workflows-trees-netdisk.svg) —— 工作流 LiteGraph 全息舞台、工程树/节点树工作台 + 百度网盘同步环就地登录、执行树待确认与打回流转
  - [`06-capabilities-hitl-tasks.svg`](./frontend-design-philosophy/06-capabilities-hitl-tasks.svg) —— 会话内嵌 Plan/Goal 单行轨 + 任务/并行微锚点、能力/插件/Skill(`SKILL.md`)/工具 `usage`/GitHub 生态中心、全息态 HITL/`ui::present` 定格快照蒙版与就地权限策略

---

## 0. 核心设计宣言与正文样式基线

新一代前端设计在**完整复用当前成熟的聊天正文交互格式**基础上，消除界面上的空间割裂与冗余框体噪音：

1. **正文交互格式复用当前设计，仅减弱/去除工具 Bar 框体**：
   - **完整保留现有正文与输入设计**（对齐 `desktop/agent-desktop/src/styles/{chat,markdown,composer}.css`）：
     - **用户气泡（`.user`）**：右对齐冷蓝浅底（`#f2f6fb`）+ `1px` 细描边（`#c9d7e8`）+ 标志性非对称圆角（`14px 14px 3px 14px`）；
     - **助手正文卡（`.response-body`）**：左侧 `3px` 蓝色渐变强调竖轨（`.response-body-rail`: `#3a7bc8 → #2c5f97 → #1e4a78`）+ `2px 12px 12px 2px` 圆角正文容器，内部承载完整 Markdown 排版（行内代码片 `.md-inline-code`、列表、代码块）以及答复下方的预测快捷选项卡片（`.quick-replies` / `ui::suggest`）；
     - **底部输入框（`.composer > .ask`）**：白底圆角单行组合条（左侧附件回形针 + 文本输入区 + 右侧内联推理档位选择器 `ReasoningPicker` + 模型选择器 `ModelPicker` + `#2c5f97` 蓝色上箭头发送钮）。
   - **唯独减弱或去除工具 Bar（`.tool-batch` / `.tool-card`）的框体效果与前导圆点**：
     - 取消工具批次栏与单条工具行外围的白底矩形框、`1px` 实线外框以及文字前的状态圆点（`●`）：闭合时以 `▾ + 等宽工具名 + 动作描述 + +n 计数` 轻盈排在正文上方；展开时仅以左侧一条 `1px` 细竖线缩进引导工具行，让视觉重心稳稳落在带蓝轨的 `.response-body` 正文卡上。
2. **全屏实景态置顶无框 `description`（60% 基准 + 呼吸运行态），默认聊天页不展示置顶字**：
   - **仅在全屏 Browser / Document 实景舞台展示置顶字**：当聊天流退居幕后、浏览器或 Document 铺满全屏时，置顶中央直接渲染当前工具的 `description`（无前导圆点 `●`、无任何方形 Bar 框体，默认不透明度 **`60%`** 并以 `0.60 → 0.18 → 0.60` 呼吸循环表达运行态）；
   - **默认聊天页状态不展示最上方那一行置顶字**：一旦回到或展开为正常的聊天页（含中断实景后的动作流聊天页），顶部**绝不重复展示置顶状态行**，运行状态直接由对话流内的无框工具行以 `60%` 基准不透明度叠加 `0.60 → 0.18 → 0.60` 呼吸循环呈现。
3. **图标静默、聚焦显字 + 小弹窗一键升格全屏详情**：
   - 边缘辅助按键（如动作流右上角「恢复全屏界面」、聊天页右下角「壁纸」）在鼠标未 `focus` 时仅展示纯图标，聚焦时才浮现文字；
   - 壁纸与切换项目的小弹窗兼顾「2 秒快切」与「深度管理」：小弹窗右上角均配备一枚**全屏展开按键（`⤢`）**，点击即可直接铺满全屏展示完整详细细节。

---

## 一、设置跟随 UI（Contextual Settings）：不再集中到一个总弹窗

![设置跟随 UI 动态预览](./frontend-design-philosophy/01-contextual-settings.svg)

### 1.1 哪里使用，哪里就地打开配置

- **移除全局「⚙ 设置」总入口**：不再保留囊括通用、模型、快捷键、工具、插件等七八个分节的集中式设置大弹窗。
- **模型切换器内嵌「打开模型弹窗」UI**：
  1. 点击输入框 `.ask` 右侧现有的模型选择器（`ModelPicker`）；
  2. 向上弹出的分组模型下拉菜单（`.model-picker-menu`）底部直接内嵌 **`⚙ 打开模型与供应商设置…`**；
  3. 点击该入口即就地唤起单一职责的 **模型配置弹窗（Model Hub）**，关闭后焦点原路回到输入框。

| 原集中式设置模块              | 新一代「跟随 UI」归位锚点                          | 唤起交互                                                   |
| :---------------------------- | :------------------------------------------------- | :--------------------------------------------------------- |
| **模型与供应商（Model Hub）** | `.ask` 输入框内 `ModelPicker` 下拉菜单底部内嵌入口 | 点击模型切换 → 点底部 `⚙ 模型设置…` 打开模型弹窗           |
| **推理强度（Reasoning）**     | `.ask` 输入框内 `ReasoningPicker` 菜单             | 就地切换档位并勾选新会话默认强度                           |
| **工具权限与指导**            | 无框工具 Bar 悬停微菜单 / 斜杠命令面板             | 就地切换审批策略或编辑该工具 `usage`                       |
| **壁纸外观**                  | 最初聊天页面**壁纸右下角落**微图标                 | 小弹窗快选 → 点小弹窗 `⤢` 按键直接全屏展示壁纸细节         |
| **Remote Agent 远端连接**     | 前端壳「切换项目与对话」小弹窗                     | 小弹窗快切 → 点小弹窗 `⤢` 按键直接全屏展示工作区与远端详情 |
| **快捷键**                    | 命令栏（`Ctrl/Cmd + K`）命令行右侧按键区           | 在对应命令旁直接点按捕获改键                               |

---

## 二、全息感受（Holographic Stage）：全屏实景 + 置顶工具 `description` 同步流转

![全息感受动态预览](./frontend-design-philosophy/02-holographic-stage.svg)

### 2.1 全屏浏览器 / Document + 置顶无框 `description` 实时同步

- **浏览器 / Document 全屏化**：模型操作浏览器或 Document 时 **100% 铺满全屏**，把真实界面与光标/DOM 交互直接展示给用户。
- **置顶中央无 Bar 框，直接展示工具 `description` 跟上动作**：
  - 置顶中央不用任何方形 Bar 框体，直接渲染模型当前工具调用的 `description`（例如从 `访问 /login 填入测试凭证并触发 401 响应` 平滑上浮过渡到 `测量行内错误提示 DOM 几何位置与视口边界`），每一次文案切换都与底层真实操作严格同步。

### 2.2 操作结束：快照静止加蒙版 + 展开为正常聊天页

```mermaid
stateDiagram-v2
    [*] --> 全息执行态: 全屏浏览器/Document + 置顶无框工具 description 随动作过渡
    全息执行态 --> 快照蒙版聊天态: 操作结束（全屏界面静止快照 + 蒙版遮罩 + 展开正常聊天页）
    全息执行态 --> 动作流聊天页: 快捷键 / 点击微图标中断界面展示（置顶与下方动作流同步推进工具 description）
    动作流聊天页 --> 全息执行态: 鼠标聚焦右上纯图标（显出「恢复全屏界面」文字）点击或按快捷键
    快照蒙版聊天态 --> 全屏界面检视态: 点击空白蒙版（切换状态）或点击关闭图标
    全屏界面检视态 --> 快照蒙版聊天态: 快捷键（Alt+Space）或点击置顶无框提示文字再次切换
```

- **全屏快照静止 + 蒙版聚焦输出**：当模型操作结束时，全屏浏览器 / Document 定格为**静止快照**并覆上暗化柔焦蒙版；置顶区域直接展开为**正常的聊天页视图**（现有的 `.user` 气泡、**去除框体的工具 Bar**、带左侧 `3px` 蓝轨的 `.response-body` 正文卡、`.quick-replies` 与 `.ask` 输入框），把用户专注力聚焦到模型输出上。
- **点击蒙版切换 / 点击关闭回归界面**：点击空白蒙版可切换「输出聚焦 ↔ 底层界面」状态；点击右上角 `×` 关闭模型输出展开层，重新把注意力交还给全屏界面；通过快捷键（`Alt + Space`）或置顶微字可再次切换。

### 2.3 动作流页面（默认聊天页状态）：不展示置顶字，对话内工具行 60% 呼吸推进 + 「恢复全屏界面」聚焦显字

![动作流页面专项动态预览](./frontend-design-philosophy/04-action-stream-sync.svg)

- **默认聊天页状态不展示最上方置顶字**：
  - 隐去浏览器/Document 实景回到常规聊天页状态后，界面顶部保持干净，**不再渲染最上方那一行置顶状态字**（避免与下方对话流重复）；
  - 对话流内的无框工具行默认不透明度为 **`60%`**，当前正在执行的那一行直接做 **`0.60 → 0.18 → 0.60` 的不透明度循环呼吸**展示运行状态；该步完成后停止波动、稳定停留在 `60%` 并附上耗时（`0.6s ▸`），全部动作完成后紧接着滑入带 `3px` 蓝轨的 `.response-body` 正文卡。
- **「恢复全屏界面」未聚焦不展示文字**：右上角按键在**鼠标未 `focus` 时仅显示一枚无框四角展开纯图标，完全不展示文字**；仅当鼠标移上聚焦时，左侧才展开 `恢复全屏界面` 字样。

---

## 三、插件与工作区极简归位：角落/微锚点小弹窗 + 一键全屏展示详细细节

![插件与工作区归位动态预览](./frontend-design-philosophy/03-ambient-plugins-workspace.svg)

### 3.1 壁纸插件：聊天页角落小弹窗 → 按键直达「全屏壁纸详情工作坊」

- **第一级（壁纸角落小弹窗）**：入口位于最初聊天页面壁纸右下角落（未聚焦仅纯图标无文字）。点击就地弹出轻量小卡片（常用预设缩略图、主题色提取开关、柔化滑块），不打断当前聊天页整体感。
- **第二级（一键全屏详细细节）**：小弹窗右上角设有 **`⤢`（全屏详情）UI 按键**。点击后直接铺满全屏进入**壁纸与主题视觉工作坊**——全尺寸实时背景预览、多分类壁纸图库（动态流光 / 自然肌理 / 纯色极简 / 本地导入裁切）、毛玻璃模糊半径、明暗双主题 `--accent` 色彩映射对比与卡片透光度精调一应俱全；调完点右上收起即回聊天画布。

### 3.2 切换项目 × 对话 × Remote Agent：壳层小弹窗 → 按键直达「全屏工作区与远端详情中心」

- **第一级（按需合一小弹窗）**：取消常驻左侧栏，通过快捷键（`Ctrl/Cmd + P`）或壳层左上角轻量项目微标唤起小弹窗，将**本地/工程树项目、Remote Agent 远端节点与当前项目对话列表**合在一处供快速切换。
- **第二级（一键全屏详细细节）**：小弹窗右上角同样配备 **`⤢`（全屏详情）UI 按键**。点击后直接全屏展开**工作区与 Remote Agent 详情中心**：
  - **左栏（全部工作区与远端拓扑）**：完整呈现本地目录、工程树分支/快照数及百度网盘同步环、全部 Remote Agent 远端主机在线状态；
  - **中栏（节点深度细节与运维）**：选中项目的绝对路径、可写根围栏（`writableRoots`）、工程树最近快照节点预览，或所选 Remote Agent 的传输通道（SSH 守护 / `--dial-ws` / `--dial-http`）、往返延迟（RTT）、远端 Go worker 版本、重连/日志诊断与新建远端主机表单；
  - **右栏（全量对话检索与并行任务）**：跨会话全文检索、活跃并行子会话状态与一键切入。

---

## 四、全仓库前端模块 100% 归位矩阵（Desktop × Web 对齐）

为消除「集中式设置大弹窗」「常驻右侧窄栏」「窄面板版节点树」三类空间割裂，本节对 `desktop/agent-desktop/src/` 与 `web/src/` 的全部 **10 大模块族（M1–M10）**给出 100% 归位契约。所有旧入口均映射到「就地微锚点 / 小弹窗快切」与「一键 `⤢` 全屏详情舞台」两级结构，且闲置态零常驻 DOM 占位。

### 4.1 总览表（M1–M10 模块族 × 源码 × 新归位 × 交互链路）

| 模块族                        | 旧入口 / 既有源码锚点（Desktop & Web）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | 新一代归位锚点（两级结构）                                                                                                                                 | 核心交互与运行态语义                                                                                                                                            |
| :---------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **M1 工作流**                 | `desktop/agent-desktop/src/components/settings/WorkflowsPanel.tsx`、`desktop/agent-desktop/src/main/WorkflowRunCard.tsx`；Web：`web/src/pages/WorkflowsPage.tsx`、`web/src/components/workflows/canvas/{WorkflowCanvasEditor,LiteGraphHost}.tsx`、`web/src/components/workflows/{WorkflowTemplatesPanel,WorkflowRunsHistoryPanel}.tsx`、`web/src/components/chat/workflow-run-rail/WorkflowRunRail.tsx`、`web/src/components/chat/WorkflowResultCard.tsx`                                                                                                                                                                                          | 第一级：`/workflow` 或输入框能力钮唤起轻量模板快选小弹窗；第二级：点 `⤢ 全屏详情` 或模型调用 `workflow::*` 进入 **100% 全屏 LiteGraph 工作流全息舞台**     | 聊天态仅在 `.ask` 上方以无框单行进度条（`WorkflowRunCard` / `WorkflowRunRail`）展示 `done/total`，运行中执行 `0.60 → 0.18 → 0.60` 呼吸；结果以无框卡片回流会话  |
| **M2 工程树 / 节点树 + 网盘** | 废除 `desktop/agent-desktop/src/overlays/nodetree/NodeTreeWorkspace.tsx` 的 `layout === 'panel'` 窄副面板模式及独立 `Settings → 百度网盘`（`NetdiskPanel.tsx`）；涵盖 `NodeTree{Vitals,Canvas,DiffView,MergeSheet,Sync,Detail,CompareBar,Subbar,Changes}.tsx`、`sidebar/{TreeTimeline,TreeProjectMark}.tsx`、`components/netdisk/NetdiskProblemBlock.tsx`、`components/{TreeProjectDialog,SnapshotDialog,RestoreDialog}.tsx`；Web：`web/src/components/engineering-tree/{EngineeringTreePage,TreeConversationPage,CommitGraph,RecentCommitRail,TreeRightPanel,TreeComposer,TreeConversationChat,TreeLogPanel,TreeSearchBar,TreeChatMoreSheet}.tsx` | 第一级：项目切换小弹窗（`Ctrl/Cmd+P`）内工程树行附带最近快照徽标与 `+ 快照`（`SnapshotDialog`）；第二级：点树图标或 `⤢ 全屏详情` 铺满 **全屏节点树工作台** | 百度网盘凭证（AppKey/SecretKey）与扫码/授权码登录并入工作台右上 **同步环（`NodeTreeVitals.tsx` 同步球）** 小弹窗；未登录呈虚线空心环，点击就地完成鉴权          |
| **M3 执行树**                 | 废除常驻右侧 `SidePaneRail` 页签；涉及 `desktop/agent-desktop/src/main/DesignTreePane.tsx`、`desktop/agent-desktop/src/lib/design-tree-{doc,execution,rows,source,text,verification}.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 仅当当前会话存在 `DesignTree` 时在 `.ask` 上方挂载无框单行锚点；点击展开为 **文档级全息全屏 / 蒙版审阅舞台**                                               | 存在 `awaiting_confirmation` 节点时单行锚点以 `--warn`（`#9a5b00` / `#e0a44b`）执行 `0.60 → 0.18 → 0.60` 呼吸；全屏舞台内完成文档编辑、依赖调整、打回与并行执行 |
| **M4 任务 / 汇报 / 定时**     | 废除闲置常驻 `SidePane.tsx`、`SidePaneRail.tsx`；涵盖 `desktop/agent-desktop/src/main/{TasksPanel,ScheduledTasks,TaskStrip,TaskNoticeCard}.tsx`、`desktop/agent-desktop/src/components/BackgroundTaskPanel.tsx`；Web：`web/src/components/chat/SchedulesPanel.tsx`                                                                                                                                                                                                                                                                                                                                                                                 | 仅在存在后台任务、定时任务、工作流任务或未读汇报时，于 `.thread-head` 右侧出现无框微计数角标；点击弹出浮动小弹窗（右上 `⤢` 直达全屏任务控制台）            | 闲置时零 DOM 占位、无右栏；运行中仅在 `.ask` 上方保留单行无框 `TaskStrip`；亦可通过 `/task` 或 `/schedule` 直接唤起                                             |
| **M5 并行子会话**             | `desktop/agent-desktop/src/main/{ParallelRail,ParallelCard}.tsx`、`desktop/agent-desktop/src/overlays/ParallelPanel.tsx`、`desktop/agent-desktop/src/sidebar/ParallelSessionRows.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `.ask` 保留主运行期「排队 / 并行」双动作；有并行子会话时，视口右缘悬浮 **未聚焦纯微点轨**（`ParallelRail` 重构为仅图标/微点）                              | 鼠标聚焦或悬停时浮现数量与标题；点击展开 `ParallelPanel` 抽屉检视/切换子会话，合流结论以无框 `NoticeCard` / `SubagentCard` 写入主会话                           |
| **M6 能力 / 插件 / 生态**     | `desktop/agent-desktop/src/components/settings/{ToolsPanel,PermissionPanel,BuiltinSkillsPanel,PluginsPanel,PluginSection,ModulesPanel,SkillMarketPanel}.tsx`、`desktop/agent-desktop/src/github-discover/{GithubDiscoverPane,GithubDiscoverSettings,DiscoverDetailDrawer,register}.tsx`；Web：`web/src/pages/PluginsPage.tsx`、`web/src/components/{PluginManager,plugins/{PluginManager,PluginDialog,ConfigDialog,InstallDialog,McpConfigForm,PluginConfigForm,SkillConfigForm,ToolList}}.tsx`                                                                                                                                                    | 第一级：能力按钮或 `/tools`、`/skills`、`/plugins`、`/modules` 唤起小弹窗（开关插件/MCP/Skill/内核模块）；第二级：`⤢` 进入 **全屏能力与 GitHub 生态中心**  | 每个已安装插件行右侧内嵌 `⚙`，就地打开专属 `PluginSection` 配置页；`PermissionPanel` 同时嵌入 `HitlDialog` 底部「记住此类规则 / 权限策略…」                     |
| **M7 会话内嵌计划 / 目标轨**  | `desktop/agent-desktop/src/main/{TodoRail,GoalStatusBar,SpecIndex}.tsx`；Web：`web/src/components/chat/{PlanPanel,GoalStatusBar,PlanApprovalModal,PlanSendConfirmModal}.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | 仅当 `/plan`、`/goal` 或 Spec 索引激活时，在 `.ask` 上方渲染去重后的无框单行状态轨；闲置态零 DOM 占位                                                      | 点击单行轨向上平滑展开交互式 TODO / Spec 抽屉，无外层矩形框或重描边，保持主聊天流阅读连贯性                                                                     |
| **M8 HITL 与主栏画廊**        | `desktop/agent-desktop/src/components/{HitlDialog,PresentGallery,RequestDialog,FolderBrowser}.tsx`、`desktop/agent-desktop/src/browser/{BrowserPane,browser-occlusion}.ts`；Web：`web/src/components/GlobalHitlModal.tsx`、`web/src/components/chat/{PresentPanel,PresentImageGrid,PresentSandbox,ShellApprovalModal,WorkspaceSwitchModal,PlanApprovalModal}.tsx`                                                                                                                                                                                                                                                                                  | 普通聊天态：`ui::present` 以沙箱隔离画廊内嵌会话列；全息全屏态：走「定格快照 + `browser_hide` + 暗化蒙版 + 居中弹窗 + `browser_show`」五步协同协议         | 审批窗口底部直接内联「记住此类规则 / 权限策略…」（`PermissionPanel`）；详见[第五节](#五全息态人机协同hitl--uipresent与原生-webview-遮挡协同规范)                |
| **M9 排版 / 壳偏好 / 兜底**   | `desktop/agent-desktop/src/components/settings/{TypographyPanel,GeneralPanel,GraphicsRow,KeybindingsPanel,ThemeSelect}.tsx`、`desktop/agent-desktop/src/agent/HostStatusBar.tsx`、`desktop/agent-desktop/src/components/NoticeBar.tsx`、`desktop/agent-desktop/src/shell/TitleBar.tsx`、`desktop/agent-desktop/src/command/CommandPalette.tsx`；Web：`web/src/pages/{LoginPage,SessionsPage,SettingsPage}.tsx`                                                                                                                                                                                                                                     | 字体/缩放/主题并入右下角「壁纸与外观工作坊」；通用偏好/图形守卫/关于并入 WAW 品牌微标菜单；快捷键并入 `CommandPalette`（`Ctrl/Cmd+K`）行内改键             | `HostStatusBar` 仅在断连/异常时顶部浮现单行重连条；Web `LoginPage` 身份与登出挂载至左上项目切换小弹窗底部；`SessionsPage` 归入全屏工作区中心右栏                |
| **M10 插件开放度契约**        | `desktop/agent-desktop/src/plugin/{ui-slots.ts,ui-slot-coverage.test.ts,UiSlot.tsx,css-registry.ts,registry.ts}`、`desktop/agent-desktop/src/{styles.css,styles/base.css}`、`web/src/styles/{base.css,tokens.css}`                                                                                                                                                                                                                                                                                                                                                                                                                                 | 通过语义迁移与兼容包裹层保留全部 **108 个 `UI_SLOT_IDS`**、公开 CSS 变量与层叠顺序                                                                         | 遵循 `ui-slot-coverage.test.ts` 的 1-to-1 渲染/声明不变量；详见[第六节](#六100-插件开放度uislot-兼容映射与-css-令牌契约)                                        |

### 4.2 工作流、工程树 / 节点树、百度网盘与执行树（M1–M3）

![工作流与工程树、网盘、执行树动态预览](./frontend-design-philosophy/05-workflows-trees-netdisk.svg)

- **M1 工作流（Workflows）**：
  - 废除原 `Settings → 工作流`（`WorkflowsPanel.tsx`）和孤立侧栏页（`WorkflowsPage.tsx`）。
  - 会话内敲入 `/workflow` 或点输入框能力图标弹出轻量模板列表（最近模板 + 一键运行）；点右上 `⤢ 全屏详情` 或由模型触发 `workflow::*` 时直接展开 **100% 全屏 LiteGraph 全息舞台**（`WorkflowCanvasEditor.tsx` + `LiteGraphHost.tsx` + `WorkflowTemplatesPanel.tsx` + `WorkflowRunsHistoryPanel.tsx`）。
  - 全屏执行时置顶中央显示无框、`60%` 基准不透明度呼吸的当前节点/工具 `description`；退回聊天页后顶部**不展示置顶字**，改由 `.ask` 上方的无框单行 `WorkflowRunCard.tsx` / `WorkflowRunRail.tsx` 跟随 `done/total` 进度。
- **M2 工程树 / 节点树工作台 + 百度网盘合一**：
  - 彻底废除 `NodeTreeWorkspace.tsx` 的窄副面板模式（`layout === 'panel'` / `data-nodetree="panel"`），不再挤压主聊天流。
  - 在 `Ctrl/Cmd+P` 项目切换小弹窗中，工程树项目行直接展示最新快照标签与快捷 `+ 快照`（`SnapshotDialog.tsx`）；点树图标或 `⤢` 直接进入 **100% 全屏节点树工作台**，统一承载分支 DAG（`NodeTreeCanvas.tsx` / `CommitGraph.tsx`）、文件差异（`NodeTreeDiffView.tsx`）、合并预览（`NodeTreeMergeSheet.tsx`）、时间线（`TreeTimeline.tsx` / `RecentCommitRail.tsx`）、快照恢复（`RestoreDialog.tsx`）以及节点绑定会话（`TreeConversationPage.tsx` + `TreeComposer.tsx` + `TreeConversationChat.tsx` + `TreeLogPanel.tsx` + `TreeSearchBar.tsx` + `TreeChatMoreSheet.tsx`）。
  - **网盘设置跟随消费端**：原 `Settings → 百度网盘`（`NetdiskPanel.tsx`）合并进右上角 **同步环（`NodeTreeVitals.tsx` 的 sync orb）** 点击弹出的小弹窗，同时承接 `NetdiskProblemBlock.tsx` 与 `NodeTreeSync.tsx`。未鉴权时同步环呈现为**虚线空心环**，点击就地完成 AppKey/SecretKey 填写、扫码登录或授权码回退，无需离开工作台。
- **M3 执行树（Design Tree）**：
  - 废除常驻右侧 `SidePaneRail` 页签（`DesignTreePane.tsx`）。
  - 当且仅当会话绑定 `DesignTree` 时，`.ask` 上方渲染无框单行执行树锚点（显示当前节点与进度）。若任一节点处于 `awaiting_confirmation` 待确认态，文字以 `--warn`（浅色 `#9a5b00` / 深色 `#e0a44b`）执行 `0.60 → 0.18 → 0.60` 呼吸。点击锚点展开文档级全息审阅舞台，完成文档内联编辑、依赖检查、打回（`/design-tree/reject`）以及并行执行启动/取消。

### 4.3 任务、并行、能力生态、内嵌计划与系统偏好兜底（M4–M9）

![能力插件、全息 HITL 与任务并行动态预览](./frontend-design-philosophy/06-capabilities-hitl-tasks.svg)

- **M4 任务、汇报、定时与后台任务**：
  - 闲置时 `SidePane.tsx` / `SidePaneRail.tsx` 彻底退场（零右栏、零占位）。
  - 仅在有存活后台任务（`BackgroundTaskPanel.tsx`）、激活或待跑定时任务（`ScheduledTasks.tsx` / `SchedulesPanel.tsx`）、工作流任务（`TasksPanel.tsx`）或未读汇报（`TaskNoticeCard.tsx`）时，在 `.thread-head` 右侧（上下文 token 计数与 WAW 品牌微标旁）亮起一枚无框微计数角标。点击弹出紧凑浮动面板，右上 `⤢` 可升格至全屏任务控制台；临时单行流状态 `TaskStrip.tsx` 仅在活跃期间无框停留在 `.ask` 上方。
- **M5 并行子会话**：
  - 主运行期间 `.ask` 保留「排队 / 并行」双动作。存在并行子会话时，视口右缘悬浮无框纯微点轨（`ParallelRail.tsx` 未聚焦仅圆点/图标，聚焦或悬停展开计数与标题）。点击打开 `ParallelPanel.tsx` 抽屉检视或切入子会话；`ParallelSessionRows.tsx` 归入全屏工作区中心，合流摘要以无框 `ParallelCard.tsx` / `NoticeCard` 回到主会话。
- **M6 能力中心（工具 `usage`、权限、Skill `SKILL.md`、插件市场、模块与 GitHub 生态发现）**：
  - **第一级（轻量快切小弹窗）**：经输入框能力按钮或 `/tools`、`/skills`、`/plugins`、`/modules` 打开，提供插件、MCP、Skill 与内核模块（`ModulesPanel.tsx`）的一键开关。每条已安装插件右侧内嵌 `⚙`，点击就地打开该插件专属 `PluginSection.tsx` 配置页，不再经由全局设置导航树跳转。
  - **第二级（全屏详情中心）**：点击小弹窗右上 `⤢ 全屏详情` 展开统一工作台，聚合 `BuiltinSkillsPanel.tsx`（`SKILL.md` 实时编辑、AI 润色、字节上限检查、恢复默认）、`ToolsPanel.tsx`（工具目录与内置 `usage` 指导编辑器）、`PluginsPanel.tsx` + `SkillMarketPanel.tsx` + Web `PluginsPage.tsx` / `PluginManager.tsx`（含 `PluginDialog` / `ConfigDialog` / `InstallDialog` / `McpConfigForm` / `PluginConfigForm` / `SkillConfigForm` / `ToolList`），以及 `github-discover/GithubDiscoverPane.tsx`、`github-discover/GithubDiscoverSettings.tsx`、`github-discover/DiscoverDetailDrawer.tsx`（仓库搜索、详审、Skill/MCP 一键安装与 PAT 配额配置）。
  - **权限策略双入口**：`PermissionPanel.tsx` 既作为能力中心页签存在，也**就地嵌入 `HitlDialog.tsx` 底部「记住此类规则 / 权限策略…」**，让审批决策当场沉淀为长期策略。
- **M7 会话内嵌计划与目标轨**：
  - `TodoRail.tsx`、`GoalStatusBar.tsx`、`SpecIndex.tsx`（Web 对应 `PlanPanel.tsx`、`GoalStatusBar.tsx`）遵循「不用即隐身」原则：仅当 `/plan`、`/goal` 或 Spec 索引存在时在 `.ask` 上方合并为去重单行无框状态轨，点击向上展开交互式抽屉。
- **M9 字体排版、壳层偏好、图形兼容守卫、宿主健康与 Web 多用户**：
  - **字体与缩放**：`TypographyPanel.tsx`（`--app-font-family`、`--app-font-display`、`--app-font-mono`、`--app-font-size`、`--app-zoom`）与 `ThemeSelect.tsx`（浅/深/跟随系统）合入右下角「壁纸与外观小弹窗 → 全屏视觉与排版工作坊」。
  - **壳层偏好与图形守卫**：`GeneralPanel.tsx`（启动恢复会话、关闭最小化到托盘、语言）、Linux WebKitGTK DMABUF 硬件加速开关（`GraphicsRow.tsx`，受 `WAW_WEBKIT_DMABUF` 环境变量优先级控制）、`TitleBar.tsx` 与 `NoticeBar.tsx`、版本关于与宿主重启/重连收口至 **WAW 品牌微标菜单**。
  - **宿主状态条**：`HostStatusBar.tsx` 在连接正常时零占位；仅断连或异常时在壳顶部挂载单行轻提示条，点击触发诊断/重连。
  - **命令栏与 Web 多用户**：`CommandPalette.tsx`（`Ctrl/Cmd+K`）承担全局跳转与行内按键捕获改键（替代独立 `KeybindingsPanel.tsx`）；Web 端 `LoginPage.tsx` 的账号态/登出贴合左上项目切换小弹窗底部用户行，`SessionsPage.tsx`（归档与全量检索）并入全屏工作区中心右栏，原 `SettingsPage.tsx` 作为薄路由兼容壳逐步重定向至对应就地入口。

---

## 五、全息态人机协同（HITL & `ui::present`）与原生 WebView 遮挡协同规范

在桌面端（Tauri）中，内置浏览器（`BrowserPane.tsx`）以**原生子 WebView** 形式绘制在主 DOM 图层之上。若全息全屏态下直接弹出审批卡或展示画廊，原生 WebView 会遮挡 DOM 蒙版甚至造成点击劫持。为此制定**常规聊天态 vs. 全息全屏态**双轨协同契约：

- **常规聊天态**：`PresentGallery.tsx`（Web：`PresentPanel.tsx` + `PresentImageGrid.tsx` + `PresentSandbox.tsx`）直接以沙箱隔离画廊嵌入会话列；`HitlDialog.tsx`、`RequestDialog.tsx`、`FolderBrowser.tsx`（Web：`GlobalHitlModal.tsx`、`ShellApprovalModal.tsx`、`PlanApprovalModal.tsx`、`WorkspaceSwitchModal.tsx`）在当前视图之上居中弹出。
- **全息全屏态五步协同协议**（严格对齐 `desktop/agent-desktop/src/browser/browser-occlusion.ts` 中的 `BrowserOcclusionFlags` 与 `browserOccluded(flags)`）：
  1. **事件抵达**：底层执行态下收到 `pendingHitl`、`dialogRequest`（对应 `BrowserOcclusionFlags` 中的布尔位）或 `ui::present` 展示事件，同时 `browserOccluded(flags)` 计算为 `true`（该集合亦覆盖 `dialog`、`palette`、`fullTree`、`parallel`、`taskPanel`）；
  2. **定格快照（Frozen Snapshot）**：截取/冻结当前全屏浏览器或 Document 舞台画面为静态快照帧，避免隐藏原生 WebView 瞬间出现黑屏或白闪；
  3. **隐藏原生子 WebView（`browser_hide`）**：调用宿主原生指令 `browser_hide` 移开子 WebView，确保 DOM 叠层绝对可交互、不被底层点击穿透；
  4. **软暗化蒙版 + 居中协同界面**：铺设暗化柔焦蒙版（`rgba(13, 18, 26, 0.88–0.91)`），在其上居中呈现 `HitlDialog`（底部就地内联 **`记住此类规则 / 权限策略…`** 以唤出 `PermissionPanel` 规则保存，无需跳离审批流）或 `PresentGallery` 画廊视图；
  5. **回执与恢复（`browser_show`）**：用户完成批准/拒绝/提交或关闭画廊后，若 `browserOccluded(flags)` 归回 `false`，卸载蒙版并调用 `browser_show` 无缝恢复全屏实时 WebView 与光标现场。

```mermaid
sequenceDiagram
    participant Stage as "全息全屏舞台 (BrowserPane)"
    participant Guard as "遮挡守卫 (browser-occlusion.ts)"
    participant Native as "Tauri 原生子 WebView"
    participant Overlay as "蒙版与协同层 (HitlDialog / PresentGallery)"
    participant User as "用户"

    Stage->>Guard: 收到 pendingHitl / dialogRequest / ui::present
    Guard-->>Stage: browserOccluded(flags) == true
    Stage->>Stage: 1. 定格当前画面为 Frozen Snapshot
    Guard->>Native: 2. 调用 browser_hide 隐藏原生子 WebView
    Stage->>Overlay: 3. 渲染暗化蒙版 (rgba 13,18,26,0.88-0.91) + 居中卡片
    Note over Overlay: HitlDialog 底部内联 PermissionPanel 保存规则
    User->>Overlay: 4. 审批确认 / 规则保存 / 检视完毕
    Overlay-->>Guard: 清空遮挡标志位 (browserOccluded == false)
    Guard->>Native: 5. 调用 browser_show 恢复实时全屏界面
```

---

## 六、100% 插件开放度（`UiSlot` 兼容映射与 CSS 令牌契约）

重构界面形态**绝不削弱插件体系能力**。`desktop/agent-desktop/src/plugin/ui-slots.ts` 声明的全部 **108 个稳定 `UI_SLOT_IDS`** 继续作为插件唯一契约词汇，并以 `desktop/agent-desktop/src/plugin/ui-slot-coverage.test.ts` 的双向扫描测试作为硬性不变量：**渲染的每一个 `<UiSlot id="...">` 必须已在 `UI_SLOT_IDS` 声明，且声明的每一个 ID 必须在壳层实际渲染**（不得留死 ID）。

### 6.1 `UI_SLOT_IDS` 分组迁移与兼容映射表（108 / 108 全覆盖）

| `UI_SLOT_IDS` 分组                                                                                                                                                                                                                                                                                                                                                                               | 数量 | 新一代全息 / 跟随式归位映射                                                                                                                                                                                                                                                                                                                 | 兼容策略                                                                                                                            |
| :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------- |
| `app`, `app.body`                                                                                                                                                                                                                                                                                                                                                                                | 2    | 应用根容器与主画布（全屏舞台与聊天页共用根壳）                                                                                                                                                                                                                                                                                              | 原位保留                                                                                                                            |
| `titlebar`, `titlebar.title`, `titlebar.controls`                                                                                                                                                                                                                                                                                                                                                | 3    | 顶部无边框窗口控制条与品牌微标区域                                                                                                                                                                                                                                                                                                          | 原位保留（普通聊天页不叠加置顶状态字）                                                                                              |
| `sidebar`, `sidebar.mark`, `sidebar.plugin-slot`, `sidebar.actions`, `sidebar.sessions`, `sidebar.arrange`, `sidebar.project`, `sidebar.session`, `sidebar.timeline`, `sidebar.timeline.node`, `sidebar.item-actions`, `sidebar.mode-dock`                                                                                                                                                       | 12   | 迁移至「切换项目与对话」小弹窗与 **全屏工作区中心**（含工程树时间线快照与远端节点行）                                                                                                                                                                                                                                                       | 保留全部槽位名，闲置态零常驻侧栏宽度，打开弹窗/全屏中心时仍接受插件注入                                                             |
| `focus.sidebar`, `focus.aurora`, `focus.head`, `focus.mark`, `focus.title`, `focus.log`, `focus.slot`, `focus.tasks`, `focus.composer`, `focus.hints`, `focus.mode-dock`                                                                                                                                                                                                                         | 11   | 映射至全息舞台侧/浮层微控件与全屏聚焦态背景极光层                                                                                                                                                                                                                                                                                           | 原位或兼容别名包裹，保障既有聚焦态插件不失联                                                                                        |
| `chat`, `chat.background`, `chat.thread`, `chat.thread-head`, `chat.context`, `chat.goal`, `chat.plan`, `chat.tasks`, `chat.side-pane`, `chat.side-pane.browser`, `chat.side-pane.github-discover`, `chat.log`, `chat.jump`, `chat.run-status`                                                                                                                                                   | 14   | 主聊天画布、壁纸背景层、`.thread-head`（含任务微计数角标）、`.ask` 上方单行 `goal`/`plan`/`tasks` 轨及按需挂载的浮动/全屏子面                                                                                                                                                                                                               | 槽位不变；`chat.side-pane*` 改为按需浮层/抽屉渲染，闲置不占列宽                                                                     |
| `chat.composer`, `chat.composer.ask`, `chat.composer.pickers`, `chat.slash-suggest`, `chat.reasoning-picker`, `chat.model-picker`                                                                                                                                                                                                                                                                | 6    | `.ask` 单行输入组合条、斜杠菜单、内联推理强度与模型选择器（含底部 `⚙ 模型设置…`）                                                                                                                                                                                                                                                           | 原位保留                                                                                                                            |
| `transcript.user`, `transcript.task-notice`, `transcript.response`, `transcript.file-change`, `response`, `response.tools`, `response.thinking`, `response.compaction`, `response.changes`, `response.notice`, `response.body`, `response.markdown`                                                                                                                                              | 12   | 聊天消息流：保留 `.user` 不对称气泡与 `.response-body` 左侧 `3px` 蓝轨，仅减弱 `response.tools` 框体                                                                                                                                                                                                                                        | 原位保留                                                                                                                            |
| `tool.batch`, `tool.row`, `tool.subagent`, `tool.workflow-run`, `thinking.block`, `thinking.batch`                                                                                                                                                                                                                                                                                               | 6    | 无框、无前导圆点的工具批次/工具行（`60%` 基准不透明度 + `0.60 → 0.18 → 0.60` 呼吸）、子代理卡、工作流单行进度卡与思考块                                                                                                                                                                                                                     | 原位保留（仅去除视觉框体与圆点，DOM 槽位边界不变）                                                                                  |
| `stage`, `stage.tabs`, `stage.surface`, `stage.overview`, `stage.diff`, `stage.console`, `stage.tasks`, `stage.browser`, `stage.github-discover`                                                                                                                                                                                                                                                 | 9    | **全息全屏舞台家族**：浏览器/Document、工作流 LiteGraph、工程树 Diff/合并、任务全景控制台与 GitHub 生态发现中心                                                                                                                                                                                                                             | 原位保留；多类舞台共用置顶无框 `60%` 呼吸 `description` 与右上 `⤢ / ×`                                                              |
| `dialogs`, `dialog.hitl`, `dialog.open`, `dialog.create`, `dialog.tree`, `dialog.model`, `dialog.remote`, `dialog.snapshot`, `dialog.restore`, `dialog.folder-browser`, `dialog.help`                                                                                                                                                                                                            | 11   | 单一职责就地弹窗族（HITL 走第五节五步遮挡协同，模型弹窗由 `ModelPicker` 唤起，远端/快照/恢复挂靠项目小弹窗）                                                                                                                                                                                                                                | 原位保留                                                                                                                            |
| `background-tasks`                                                                                                                                                                                                                                                                                                                                                                               | 1    | `.thread-head` 任务微计数角标弹出的后台任务浮层与全屏任务控制台                                                                                                                                                                                                                                                                             | 原位保留                                                                                                                            |
| `settings`, `settings.head`, `settings.nav`, `settings.nav.item`, `settings.content`, `settings.general`, `settings.typography`, `settings.models`, `settings.modules`, `settings.workflows`, `settings.netdisk`, `settings.keybindings`, `settings.tools`, `settings.builtin-skills`, `settings.permissions`, `settings.plugins`, `settings.plugin-section`, `settings.about`, `settings.field` | 19   | **去中心化兼容映射**：按模块分别映射至 `ModelPicker` 弹窗（`models`）、壁纸与排版工作坊（`typography`）、工作流舞台（`workflows`）、网盘同步环小弹窗（`netdisk`）、能力与生态中心（`tools`/`permissions`/`builtin-skills`/`plugins`/`plugin-section`/`modules`）、`CommandPalette`（`keybindings`）及 WAW 品牌微标菜单（`general`/`about`） | 保留全部 `settings.*` 槽位与兼容包裹层，确保第三方 `PluginSection` 零修改渲染；代码落地时须同步维持 `ui-slot-coverage.test.ts` 通过 |
| `palette`, `plugin.overlays`                                                                                                                                                                                                                                                                                                                                                                     | 2    | `CommandPalette`（`Ctrl/Cmd+K`，含行内改键）与全局插件自由叠层根节点                                                                                                                                                                                                                                                                        | 原位保留                                                                                                                            |

> **不变量提示**：在后续代码落地阶段，任何迁出 `Settings.tsx` 的槽位仍必须经由 `<UiSlot id="settings.*">` 在其新的跟随式宿主内挂载（或通过版本化别名迁移并同步更新 `ui-slots.ts` 与 `ui-slot-coverage.test.ts`），禁止出现「插件查询 `api.ui.slots()` 可见但界面永不渲染」的静默失效。

### 6.2 公开 CSS 令牌与样式层叠契约（`base.css` & `styles.css`）

1. **`desktop/agent-desktop/src/styles/base.css` 公开 CSS 变量（浅/深双主题成对声明，插件经 `api.css.tokens()` 直接读写）**：
   - **排版与缩放**：`--app-font-family`、`--app-font-display`、`--app-font-mono`、`--app-font-size`（默认 `14px`）、`--app-zoom`（默认 `1`）；
   - **语义色**：`--accent`（浅 `#2c5f97` / 深 `#6ea8e0`）、`--ok`（`#22724e` / `#3dba7e`）、`--warn`（`#9a5b00` / `#e0a44b`）、`--danger`（`#b42318` / `#f07171`）；
   - **墨色、表面与边框**：`--ink`、`--ink-strong`、`--ink-soft`、`--muted`、`--faint`、`--hover`、`--active`、`--surface`、`--surface-muted`、`--border`、`--window-edge`；
   - **思考与气泡**：`--think-bg`、`--think-bg-open`、`--think-border`、`--think-fg`、`--think-fg-soft`、`--think-fg-faint`。
   - Web 端共享语义对齐见 `web/src/styles/base.css` 与 `web/src/styles/tokens.css`（保持双端各自的变量前缀与主题色板清晰隔离，避免跨端覆盖）。
2. **`styles.css` `@import` 顺序与 `css-registry.ts` 运行时注入规则**：
   - `desktop/agent-desktop/src/styles.css` 的 `@import` 先后本身即层叠规则：新增或拆分样式块必须维持既有相对顺序（如 `base.css` 居首、`browser.css` 紧随 `stage.css`、`github-discover.css` 接在其后、`ui-primitives.css` 居末以压制容器裁剪）。
   - `desktop/agent-desktop/src/plugin/css-registry.ts` 将全部插件规则（含 `api.css.tokens()` 生成的 `:root { ... }` 块与 `when` 条件门控样式）按注册序动态汇总写入 `<head>` 末尾的 `<style id="waw-plugin-css" data-waw-plugin-css>`，**永远排在应用样式之后**，因此壁纸与 UI 插件使用同选择器即可直接覆盖，无需堆高特异度。
   - 任何涉及 `Settings`、`Sidebar`、`Tool` 或 `Stage` 的重构，均须保留上述类名可见面、变量名及注入先后顺序，从而实现 **100% 插件生态兼容**。
