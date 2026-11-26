# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

> 作用域：仅 `desktop/`（三个并列子项目）。仓库整体规则（语言、Q74 计划先行、工具调用纪律、根端口/部署）见根 `CLAUDE.md` 与 `AGENTS.md`，此处不重复；冲突时以更严格者为准。

## 三个子项目（均不在根 pnpm workspace）

| 目录                    | 角色                                                                       | 工具链                                                    | 现状                                           |
| ----------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------- |
| `desktop/vscode`        | vendor 的微软 VS Code（上游 clone）+ 本项目 web-agent 集成；桌面端实际宿主 | **npm**（`package-lock.json`，非 pnpm），`.nvmrc` 24.18.0 | 上游占绝大多数；自研只在 webAgent 子树（见下） |
| `desktop/agent-desktop` | 桌面前端壳：UI + TUI host 运行时（:5191）；模型目录在浏览器本地            | pnpm + Vite（`pnpm install --ignore-workspace`）          | `pnpm test`（vitest，纯映射/事件层）           |
| `desktop/backend`       | 从 `services/agent-service` 按能力域拆出的 `@desktop/*` 包（插件化地基）   | 自带 `pnpm-workspace.yaml`（`modules/*` + `contracts`）   | 仅结构拆分，尚不可安装/运行（见下）            |

根 `pnpm -r`（`typecheck` / `build` / `test`）**不覆盖**这三个目录；根 `pnpm lint` / `format:check` 覆盖（例外见「Lint / 格式」）。

## desktop/vscode

### 上游 vs 自研

- 上游规则以 `desktop/vscode/AGENTS.md` → `.github/copilot-instructions.md` 为准：**tab 缩进**、`npm run typecheck-client`、`scripts/test.sh --grep <pattern>`、`npm run gulp compile-extensions`，仅在改动影响模块分层时跑 `npm run valid-layers-check`；避免把全量 typecheck 当完成仪式。与根 `.prettierrc`（空格、无分号）冲突时，**该目录以上游为准，勿用根 prettier 格式化上游代码**。
- 本项目自研子树只有（根 `eslint.config.mjs` 精确纳入的就是这三处）：
  - `src/vs/platform/webAgent/**` —— 配置、工具实现、子进程管理
  - `src/vs/workbench/contrib/webAgent/**` —— Settings / Models 视图
  - `src/vs/platform/agentHost/node/webAgent*.ts` —— `WebAgent` 适配 `IAgent`、工具协议映射

  其余 `agentHost/`、`src/`、`extensions/` 为上游源码（本项目对其有少量接入补丁，如 agentHost 的接入点）——改动遵循上游 AGENTS.md 风格，不套仓库自研规则。

- **不 vendor Copilot 模拟缓存（LFS）**：`extensions/copilot/test/simulation/cache/` 上游用 Git LFS 存 98 个 sqlite（约 259 MiB），本仓库刻意不启用 LFS——带 LFS 的客户端 clone 会请求这批对象并撞上账号 LFS 配额。这些指针文件已从仓库移除，`extensions/copilot/.gitattributes` 的 sqlite 规则改为直存（不再 `filter=lfs`），根 `.gitignore` 也忽略该目录；同步上游时不要把缓存加回来。

### 运行时接线（UI 配置 → node → 子进程，三段一体）

1. UI（`webAgentSettingsView` / `webAgentModelsView`）经 `WebAgentFileDataStore` 读写 `{userDataPath}/webagent/config.json`（workdir、shell 策略、provider/model 目录）。
2. node 侧 `platform/webAgent/node/webAgentConfig.ts` 把配置折成 `WAW_LLM_*` env，**首次 spawn 时冻结**——改配置后需新开对话/重启实例才生效。
3. `platform/agentHost/node/webAgent.ts` 惰性 spawn 子进程：`node <WAW_REPO_ROOT ?? cwd>/services/agent-service/dist/cli/stdin-server.js`（`ELECTRON_RUN_AS_NODE=1`）。工具面完全由子进程自足注册，父进程只发 `input`/`history`；事件按 `AgentStreamEvent` 子集映射回 VS Code Chat 协议。无 apiKey 时 `cli/llm-from-env.ts` 降级 StubLlm。

**依赖前提**：子进程脚本是主仓库 `services/agent-service` 的构建产物，先 `pnpm --filter @waw/agent-service build`（或 `pnpm build`）。`WAW_REPO_ROOT` 需指向仓库根——Windows 用 `scripts/code-oss-dev.ps1`（自动注入）；`scripts/code.sh` 不注入且会 `cd` 到 vscode 目录，**启动前手动 `export WAW_REPO_ROOT=<仓库根>`**，否则子进程找不到 stdin-server。

本目录内构建/运行：`npm install` → `npm run compile`（或 `npm run watch`）→ `scripts/code.sh`；单测 `scripts/test.sh --run <file>`（自动 preLaunch 编译）或 `npm run test-node`（mocha，需先 compile 出 `out/`）。调试 attach 配置见 `.vscode/launch.json`；隔离 profile + CDP 驱动见 `.agents/skills/launch/`。

改集成前先读（现状与迁移事实）：

- `docs/plans/consistency-review-embeddings/review.md` —— 主项目 vs 嵌入版功能矩阵（工具注册 60 vs 嵌入侧子集、事件 22 vs 8；HITL/工作流/远端/插件未迁移）
- `docs/plans/full-migration/07-architecture-notes.md` —— 「子进程是唯一工具源」等架构事实

## desktop/agent-desktop

纯 UI 壳：无 host 时走 `src/fixtures.ts` + `src/play.ts` demo 回放；**运行时后端 = TUI `kernelFeed`**（`tui/src/host/http-host-entry.ts` → `http-host.ts`，:5191，Vite 代理 `/tui-host`），不连 gateway chat。两种模式——标准：工作区侧栏（`ColumnResizer` 拖动，`layout-prefs` 记宽，可整条折叠，`Ctrl+B`）+ 会话列表 + 工具卡；聊天卡片内只有正文列（`.chat-body > .chat-column`，内部 container，输入框按列宽换行）；右栏（`.side-pane`）是 `.standard` 网格的最后一列（`src/main/SidePaneRail.tsx`），与节点树面板同一量级——铺满窗口高度、贴最右缘、不进入聊天卡片的 padding，宽度 `--side-pane-width` 由 `App` 写在 `.standard` 上，可拖动、可关闭。项目目录：**「打开」**绑本机绝对路径（必须已存在，浏览器默认从上次目录或 `$HOME` 起）；**「创建项目」**只填相对 `~/projects` 的路径（可多级），元数据存 `~/projects/<相对路径>`，宿主在第一次发消息绑定工作区时 `mkdir -p` 并绑定解析后的绝对路径（`tui/src/host/workspace-path.ts`，越界 `../` 直接 400）。默认项目的 location 为空，会话就落在宿主 cwd（`<repo>/tui`）。右栏把**汇报 / 工作流任务 / 定时任务**合成一张按创建时间倒序的块列表（`agent/side-pane-store.ts` 轮询 + 推送，块内统一折叠）。本会话首条 `report_updated` 会自动打开右栏（`store/reducer.ts` 的 `report-open`：`sidePaneDismissed` 记住手动关闭，重新手动打开才清除；会话尚未上屏时先挂到 `reportRevealPending`，切过去再开，不跨会话弹窗），其余变化只在模式坞「任务」按钮上累计未读数；专注：左 1/6 聊天 + 右侧「代码更改 / 控制台 / 任务」三页（补丁由 TUI 宿主随 apply-patch 工具块带来；控制台列本会话工具调用，自带 `useStickToBottom` 跟随与上滑后的「↓ 最新」回底按钮。浏览器 / 模型设计页签无数据源，已连同组件与 `stage.browser` `stage.model` 槽位删除）。左栏是对话线程：用户便签 + 助手答复的 Markdown 卡 + `ui::suggest` 选项，运行中的流式尾段从 `stream-store` 折进最后一条；头部 `FocusStatus` 常驻显示阶段/耗时与「已完成 / 出错 / 已中断」终态，右侧三页才是工具与补丁的工作面。计划见 `docs/plans/agent-desktop-tui-backend.md`。

**设计树（右侧副栏页签）**：本会话存在设计树（`cmd::design::*`，TUI 宿主 `.waw/design/<sessionId>.json`）时，右栏多出「设计树 / 任务与汇报」两个页签；没有树时仍只有后一页、不显示页签条。页签选择按会话存 `localStorage['waw.sidePaneTab.<sessionId>']`（`src/agent/pane-tab-store.ts`，缺省跟随内容：有树看树），`src/main/SidePane.tsx` 只做切换与挂载，内容在 `src/main/DesignTreePane.tsx`。树是纯文本树：`src/lib/design-tree-text.ts` 按 DFS 生成 `├─` / `└─` / 竖线引导行，状态字形 `✓ ◆ ● ✕ ○ –` 对应 `done / awaiting_confirmation / in_progress / blocked / pending / skipped`，当前节点带左侧强调边；模型推进（`currentNodeId` 变化）时把该行滚到中间并闪一次，用户点开的节点不被抢走。点一行整栏进入该节点的详细设计：`src/lib/design-tree-doc.ts` 把 `tag` 解析成 概述 / 机制 / 策略 / 架构 / 边界 / 验收（旧自由文本落在「设计」一节），子设计可继续下钻，文档可在页内编辑并 `POST /design-tree/update` 写回；打回在详细设计底部（`/design-tree/reject`）；确认由模型 `cmd::design::confirm_node` 完成，副栏只显示「等待模型确认」。验证进行中按 `verification.runId` 从 `side-pane-store` 取同一份 run 显示 `n/m`，失败 issue 点击直接打开对应节点，`verification.revision` 落后于树显示「树已变更，需重新验证」。`code: 'interrupted'`（上次验证随进程/对话中断）不显示给用户——`src/lib/design-tree-verification.ts` 过滤该 issue，只有它时连「验证未通过」chip 也不显示；下一轮由宿主的 turn-start 快照告诉模型重新 verify。摘要区还有一条运行条：`src/lib/design-tree-execution.ts` 根据树的 `execution` 与可执行叶子给出文案（`实现 n/m · 阻塞 k`、`集成中`、`测试中`、`测试通过`、`失败 · n 个节点`、`已停止`、`已中断`）和一个动作（`并行实现` / `重新运行` / `停止`），分别走 `POST /design-tree/run|cancel`；运行期间服务端拒绝改树（`confirm_node` 仍允许）。节点详细设计显示 `dependsOn` chips，可点击跳到依赖节点；编辑模式可从其余可执行节点增删依赖，与文档一起保存。数据层 `src/agent/design-tree-store.ts`（按 revision/updatedAt 收敛，事件 `design_tree_updated` 由 `tui-feed-map` 接入并在有树时 `report-open` 打开副栏；`src/lib/design-tree-source.ts` 统一 live / demo 取树）。模式坞「任务与汇报」在有待确认节点时打开副栏并定位到第一个待确认节点（`requestDesignPaneFocus`），角标按待确认数计数。demo 用 `fixtures.ts` 的 `DEMO_DESIGN_TREE`（每节点带分层文档，含待确认、受阻、跳过与验证失败 issue；demo 的编辑/打回写回同一 store，页签角标随之更新）。

**工具卡与工作流卡**：工具调用有三种展示形态，设置 → 通用 →「工具卡样式」（`settings/app-settings.ts` 的 `toolCardStyle`）：`beats` 两拍卡（默认，折叠时「思考/调用」切换）、`web` 网页版单行、`line` 极简单行；三者共用 `useCardFacts`，事实来源一致，只有排版与展开方式不同（`main/ToolRow.tsx` + `styles/tool-cards.css`）。展开后统一是「执行」（宿主 note，JSON 形态经 `lib/tool-args-format.ts` 两空格美化）与「输出」（`ToolResultView` 结构化视图），直接铺开、没有第二层折叠条；第二层折叠只留给 `Hook 详情`。卡壳与代码块的颜色一律取 `styles/base.css` 变量（`.tool-card` 的设置在 `overlays/settings-controls.css` 里已收进 `.tools-panel`，不再外溢到聊天卡）。`workflow::run|fill_run|explore` 的结果换成 `main/WorkflowRunCard.tsx`：状态、`done/total`、当前节点、终态首行摘要，可展开节点/错误/输出；数据经 `agent/workflow-run-cards.ts` 跟随 `workflow_run_updated` 与 `/workflow/runs`，宿主重启后退回工具结果里的提交摘要；含这类调用的批次默认展开，折叠后仍有 `排队中 0/2` chip。批次折叠栏只描述**最新一次**调用（原始工具名 + 模型 description，`main/ToolBatch.tsx` + `lib/tool-batch-summary.ts`），之前的调用收敛为 `+n`；状态徽标也跟随最新一次调用（任何调用在飞时 `Running`，只有最新调用失败才是 `Error`，更早的失败不会把整栏钉死），由 `batchTone` 决定，展开后仍是整批逐行。正文与工具按 `ChatMessage.segments` 的到达顺序排版：连续工具仍是一栏，中途出现正文就在正文处断开、其后工具另起一栏（分组纯逻辑在 `lib/response-segments.ts`，写入集中在 `lib/message-segments.ts`）；只有最终总结时仍是「工具 → 总结」。

**TUI 宿主客户端分层**：`src/agent/tui-host-transport.ts`（base URL 解析、SSE 连接与 `after` 游标、静音/健康探测、控制请求超时、订阅面）+ `src/agent/tui-host-api/`（按域一文件：`session` `plans` `workflows` `llm` `plugins` `skills` `workspace` `tree` `tasks`，`index.ts` 是唯一入口并 re-export transport）。**组件 / main / sidebar 只从 `agent/tui-host-api` 导入**，不直接依赖 transport 或单个域文件（ESLint + `scripts/check-boundaries.mjs` 都有这条）；旧的 `tui-bridge.ts` 已删除。宿主 wire 的叶子类型（工具状态、附件、文件改动、汇报、画廊、后台任务）在 `@waw/shared-types` 的 `tui-wire.ts`，`agent/tui-types.ts` 只保留桌面自己的子集/扩展；`tui-types.test.ts` 断言"桌面不发明宿主没有的事件"。

**Mermaid 渲染**：正文里的 mermaid 围栏（`language-mermaid`）由 `src/main/MermaidBlock.tsx` 画成 SVG（渲染器在 `src/lib/mermaid-render.ts`，按需 import `mermaid`，构建时是懒加载 chunk）。它跟随 `data-theme` 用 MutationObserver 重绘（暗色用 mermaid `dark` 主题），流式期间或源码解析失败时退回源码块。`ui::present` 的 `kind:'mermaid'` 卡片走同一渲染：原生卡片直接嵌 `<MermaidBlock>`；自定义 HTML 布局的 srcdoc iframe 无法 import 模块，故画廊先渲染好 SVG，经 `TuiPresentCardView.svg` 交给 `mediaHtml`（优先于源码文本）。失败一律保留源码，不显示空白。

**连接快照**：`store/provider.tsx` 必须**先 `subscribeTuiHost` 再 `connectTuiHost`**——宿主对每个新连接只发一次状态快照（plan/goal/report/suggestions），订阅晚于连接会把整份快照丢给零个监听者。快照帧的 `sessionId` 在帧上，块本身可能没有（按会话文件存储）；`tui-feed-map` 与宿主 `session-state.ts` 都做补齐，客户端不要只读块内的 id。

**内置工具分两档**：**常驻核心**（约 40 个：shell/fs/patch、ask_human、workspace、web、`tool::search`/`tool::load`、skill、plan/goal/subagent、**memory（`mem::*` 全族）**、**会话上下文检索（`session::search_context`）**、ui 三个表面、`cmd::task`、标题）每轮都进 `tools[]`；**按需包**（spec/workflow/bdy/sandbox/plugin/code/scheduler 等）只注册、不广告，经 `tool::search` → `tool::load` 加载后按会话生效，加载前调用会被 executor 拒绝。这就是原有的插件/MCP 流程，内置包不需要连接或进程：load 只返回 schema 并准入。策略唯一来源 `tui/src/agent/tools/desktop/on-demand-policy.ts` —— **新增内置工具默认按需**，只有明确加入白名单才常驻；系统提示的 `ON_DEMAND_RULE` 负责让模型知道扩展包存在。实测广告 schema 约 78 KB → 30 KB（102 → 40 个）。设置 →「工具与权限」的「内置指导 Skill」列出 `GET /tools` 每个工具的 `usage`（definition 里「何时用我」的那半），缺指导的排在前面并标出；宿主 inventory 在 `desc` 之外独立返回 `usage`，两者不混用。该列表**可就地编辑**：每行「编辑 / 补写」展开 textarea（≤4000 字符）+ 保存 / 润色 / 取消，已覆盖的行多一个「恢复默认」并显示原 `usageDefault`；一次只开一行，草稿存在面板状态里，筛选把行藏起来时在列表上方提示「正在编辑 X」而不是丢弃。润色把草稿发给当前默认模型，只回填草稿不保存；保存写入 `~/.waw/tui/tool-guidance.json`，**下一轮对话**生效。纯逻辑在 `src/settings/tool-guidance.ts`（`draftDirty` / `canPolish` / `isEditingVisible` / `guidanceOverrideCount`），bridge 为 `tuiSaveToolGuidance` / `tuiPolishToolGuidance`（35s 超时，长于宿主 25s），宿主路由见 `tui/src/host/guidance-routes.ts`（loopback only）与 `docs/tui.md`。

**「内置 Skill」分节**（`Settings.tsx` `NAV_GROUPS` 在「工具与权限」之后，icon `book`；`/skills` 打开）：列出随包发布的技能书（`skill.source === 'builtin'` 且在 `BUILTIN_SKILL_ID_SET` 内，数量跟 `tui/skills/` 走），打开即编辑**整份 `SKILL.md`**（frontmatter + 正文）。保存写 `<skillsDir>/<id>/.edited/SKILL.md`（原子写，不碰发布副本），所以程序升级不会抹掉修改，「恢复默认」= 删 `.edited/`。正文对 `skill::read`/`spec::*` 立即生效；frontmatter 的 `description` 走 hub 重声明（`addServer`，保留开关），**下一轮对话**才进提示索引。润色只把正文发给默认模型、frontmatter 原样回贴、只回填草稿。一次编辑一本，草稿在面板状态里，搜索藏住时提示「正在编辑 X」；行内 chip：`已改` / `已关闭` / `内置版已更新`（`meta.json` 的 baseSha256 变了）/ `frontmatter 无效`。纯逻辑 `src/settings/skill-editor.ts`（`filterSkillRows`/`editedSkillCount`/`skillDraftDirty`/`canPolishSkill`/`isSkillVisible`/`skillByteLength`/`overSkillByteLimit`/`skillBadges`），bridge `tuiFetchBuiltinSkills`/`tuiFetchBuiltinSkill`/`tuiSaveBuiltinSkill`/`tuiRestoreBuiltinSkill`/`tuiPolishBuiltinSkill`（75s，长于宿主 60s），路由 `tui/src/host/builtin-skill-routes.ts`（loopback only，body 512 KiB）。**bundle 必须带 `tui/skills`**：`pack-tui-host.mjs` 已拷贝到 `<bundle>/skills`，缺失直接报错——否则新装机没有内置书，页面为空且「恢复默认」没有源。样式在 `src/overlays/settings-skills.css`（`.bskill-*`）。

**轮末快捷选项（`ui::suggest`）**：desktop 模式下**每轮正常收尾都必须**在最终总结前调用一次，给出 2–4 个结合当前任务预测的用户下一条消息（如「发布 / 不发布」）；**不阻塞本轮**（与 `misc::ask_human` 的 HITL 相反）；选项渲染在答复下方（`src/main/QuickReplies.tsx`），点击即把 `value` 作为下一条用户消息发出。落盘 `.waw/suggestions/<sessionId>.json`（整文件 tmp+rename，同计划/汇报约定），宿主连上时随快照补发，新 run 开始时删除并发 `suggestions:null`。前端 `src/agent/suggest-store.ts` 按 `updatedAt` 取新、只认宿主发的 null 清空——**`run_started` 不清**：无游标的首连会从事件环重放旧 run，若在 `run_started` 清空会把快照刚恢复的选项抹掉。系统提示里的使用规则只在 desktop 模式注入（`system-prompt.ts` 的 `SUGGEST_RULE`）。

**插件双运行时（对齐 TUI）**：同一 `*.plugin.mjs` 在 **tui-host**（`tools`/`modules`/`servers`）与 **浏览器**（`ui`/`extras`：mount + backgrounds/command/settingsSection）各 eval 一次，用 `api.capabilities` 分支。Host：`tui/src/host/session.ts` `loadPlugins` + `GET /plugin-files` `/plugin-source/:name` `POST /plugins/control`。FE：`src/plugin/backend/`（DOM UI kit + host 源优先）。**安装目录是 `~/.waw/tui/plugins/`，app 默认不带任何插件**（安装版只认这个目录；从仓库起 host 时 checkout 的 `src/plugins/` 也算已安装，方便开发）：`remote-agent` / `wallpaper` 留在仓库里按需手动装（`design/plugin-interfaces.md` 有方法），内核 `/plugin-files` 报告的文件才算已安装，`src/plugins/` 只为其中需要 app 组件的那半个提供浏览器实现。插件卸载后其 `declaredBy` server 由宿主启动时 `pruneOrphanServers` 收走，不会留在列表里。契约见 `design/plugin-interfaces.md`。设置 → 插件把内核/浏览器两半的插件、Hub 的 MCP server 与 skill 书合成一张清单（`src/lib/plugin-catalog.ts`：类别 `plugin|mcp|skill`、按名称/类别/状态搜索、每页 12 条），行内按来源走各自的开关与删除通道；纯逻辑带单测。

```bash
cd desktop/agent-desktop
pnpm install --ignore-workspace   # 必须带 --ignore-workspace
pnpm tauri:dev                    # 原生窗口：应用自己拉起/接管 TUI 宿主，退出时一并结束
pnpm --filter @waw/tui host       # 仅浏览器调试时需要：另开终端手动起 http://127.0.0.1:5191
pnpm dev                          # http://127.0.0.1:5190/（strictPort）；send 优先走 tui-host
pnpm build                        # tsc --noEmit && vite build
pnpm test                         # vitest run（src/**/*.test.ts，node 环境）
pnpm tauri:build                  # 正式安装包（deb/rpm/appimage，check-bdy-core 先行）
pnpm tauri:build:bin              # 只出本机二进制（--no-bundle），配合 install-local.sh
pnpm pack:tui-host                # 重建自包含宿主 bundle → ~/.local/share/waw/host（可传目录）
```

**TUI 宿主的生命周期归 Tauri 壳**（`src-tauri/src/tui_host.rs`）：启动时若 :5191 已在监听就**接管**该进程（先 `/health` 取 `instance` 里的 pid，再核 `/proc/<pid>/cmdline` 含 `http-host`，避免误杀复用 pid 的其他服务），否则自己 spawn 一个单 Node 进程并等它就绪；退出（`RunEvent::Exit`）时先 `POST /shutdown` 让宿主自己 dispose 会话与 bdy-core/MCP 子进程，1.2s 后再按进程组 TERM → KILL，接管的宿主按 pid 同样处理。仓库根解析顺序：`WAW_HOST_BUNDLE` → `~/.local/share/waw/host`（自包含 bundle）→ `WAW_REPO_ROOT` → `~/.config/waw/desktop.json` 的 `repoRoot` → 编译期路径 → 从可执行文件向上找；release 构建优先跑 `tui/dist/host/http-host-entry.js`，debug 构建才走 tsx 源码。生命周期决策追加到 `~/.local/state/waw/tui-host.log`（`[supervisor]` 行）——包括前端请求重启（`restart requested by the frontend`）。壳还有一个守卫线程 `watch_host`（每 4s）：reap 已退出的子进程（`std::process::Child` 不 reap 就会变僵尸，而僵尸仍能通过 `kill(pid,0)`）、端口连续 ~8s 无人监听就 `ensure_running`（30s 内不重复）、端口有人但壳未持有时 `adopt`（`host::restart` 的替换进程是 detached 监督进程拉起的，壳必须接手，否则退出 app 时杀不掉它）；退出流程先 `begin_quit()` 让守卫停下。因此**不要再为原生窗口手动起 host**；只有 `pnpm dev` 的浏览器模式没有壳来管进程。

**自包含宿主 bundle**：`scripts/pack-tui-host.mjs` 把编译后的 `tui/dist`、生产 `node_modules` 和本地 workspace 包（`shared-types`/`plan-core`/`llm-compat`）装进 `~/.local/share/waw/host`，附 `host-bundle.json` 版本戳，并在打包内实际启动一次 `/health` + 依赖解析检查。`scripts/install-local.sh` 默认调用它（`WAW_SKIP_HOST_BUNDLE=1` 可跳过），并写 `~/.local/share/waw/install.json`（版本/commit/二进制 sha256/bundle 版本/extras 版本）。因此 `~/.local/bin/WAW` 不再依赖仓库树；仓库搬家后重跑安装即可。仅本机调试二进制时用 `pnpm tauri:build:bin`（`tauri build --no-bundle`），正式安装包仍走 `pnpm tauri:build`。

**bundle 外的运行时产物（extras）**：`bdy-core`、`waw-remote-agent` **不进** app bundle，由 `scripts/install-extras.mjs`（`pnpm install:extras`，`WAW_SKIP_BUILD=1` 只装现有 `dist/`）编译到 `$WAW_EXTRAS_DIR`（默认 `~/.local/share/waw/extras`）：`bin/bdy-core`、`bin/waw-remote-agent`，并写 `extras.json`。`plugins/` 目录保留但**为空**——插件不随安装包分发（见上一段），手动装进 `~/.waw/tui/plugins/`。宿主解析顺序是 **仓库优先**（`pnpm dev` 用当前源码）→ extras；插件目录还可用 `WAW_DESKTOP_PLUGINS_DIR` 覆盖，两个 Go 二进制仍可用 `BDY_CORE_BIN` / `WAW_REMOTE_AGENT_BIN` 覆盖。`install-local.sh` 默认调用它（`WAW_SKIP_EXTRAS=1` 可跳过）——重编译二进制不必重装 app，反之亦然。装完需重启 app 才换到新宿主。

**桌面持久状态**：模型目录（含 API Key）与会话级模型绑定存在宿主 `meta.sqlite` 的 `app_state` 表（`GET/POST/DELETE /state`，loopback only），localStorage 只是浏览器模式的缓存；工作区绑定存 `session_workspace` 表，宿主启动时 hydrate。清站点数据/换 origin/重装壳不会丢这些值。插件两半通过 `api.contract = 'waw-plugin/1'` 与 `/plugin-files` 的 `contract` 字段握手，不一致时前端跳过宿主插件并提示。`tauri.conf.json` 已配置生产 CSP（允许 `http://127.0.0.1:*` 的宿主插件/附件与 `'unsafe-inline'` 样式），`devCsp` 另给 Vite 放宽；内联启动错误提示的 hash 由 Tauri 构建期自动注入。

**图形兼容守卫**（`src-tauri/src/prefs.rs`）：WebKitGTK 2.54 的 DMABUF 渲染器在 NVIDIA + Wayland 上提交的 buffer 不带 acquire point，合成器回 `wp_linux_drm_syncobj_surface_v1 ... Missing acquire timeline`，GDK 随即以 `Error 71` abort（WebKit #324551，已在 main 修复、尚未进发行版；同现象 stemdeck#780）。**主要解法是 NVIDIA 官方的 `__NV_DISABLE_EXPLICIT_SYNC=1`**——上游确认它保留 DMA-BUF 渲染与 WebGL，只关掉显式同步；`main()` 在 NVIDIA + Wayland 且要开 DMABUF 时自动设置它（WebKit 升级到含 322671@main 的版本后可去掉）。`main()` 在创建 webview 前读 `desktop.json` 的 `webkitDmabuf`，其余守卫作为补充：

- 若开启，写 `~/.local/state/waw/graphics-guard.json`（`pid` + `startedAt` + `confirmed`），正常退出删除；webview 存活 15s 后后台线程把 `confirmed` 置真。下次启动时，进程已死且**未确认**即判定上次启动崩溃（与隔多久无关），记录到 `~/.local/state/waw/graphics-state.json`（`broken` + 当时 WebKit 版本）。
- `graphics-state.json` 命中当前 WebKit 版本 → 以后每次启动直接走兼容渲染，**不再尝试、不再崩溃**；WebKit 升级（版本变化）或用户在设置里重新开启该开关时清除该记录，重试一次。
- **绝不改写用户的 `webkitDmabuf`**：偏好保持用户设定，`snapshot()` 多返回 `fallback`（原因文案），设置行据此显示「已开启，但当前环境已回退兼容渲染」；`restartRequired` 在 fallback 时不再为真。记录属于存活进程时不判崩溃（第二实例安全）。
- `WAW_WEBKIT_DMABUF=0/1` 始终优先；设置面板的「重启」会先清掉本进程自己设的 `WEBKIT_DISABLE_DMABUF_RENDERER`（哨兵 `WAW_DMABUF_APPLIED`），否则重启进程继承旧变量、新开的加速选项永远不生效。

`design/` 存界面稿与 `design/live-vs-design.md`（设计 vs 实现核对报告，含几何越界检查方法）；改 UI 后按该报告方法复核。

**项目时间线（bdy-core）**：侧栏项目行下的「时间线」（`src/sidebar/TreeTimeline.tsx` + 状态在 `src/agent/tree-store.ts`）列该项目的本地快照：`+ 快照` 打开 `dialog.snapshot`，点节点打开 `dialog.restore`（`SnapshotDialog` / `RestoreDialog`）。数据来自 TUI host 的 `/tree/*`（`tui/src/host/bdy/`，宿主直接 spawn `native/bdy-core`，**需先 `pnpm build:bdy-core`**，二进制缺失时整块隐藏）。快照同时存当前文件与这段对话；回溯是整组替换文件并切到节点自己的会话（没有对话的节点开空会话），在旧节点上继续后再快照会自动分叉、行按父链缩进。只在本地项目（kind `local`）与「工程树项目」（kind `tree`，有 location）下出现，远端与默认项目不显示。工程树项目由工具栏独立按钮（`TreeProjectDialog`）创建：`POST /tree/init` 先建 `.bdynd/`、git init/导入历史并装 hook，成功后落 `kind:'tree'` 项目并绑定工作区；失败不留项目。

**工程树自动引导**（`src/agent/tree-bootstrap.ts` + `src/lib/bootstrap-policy.ts`）：打开 / 创建项目、或把本地项目切为工程树（侧栏项目行「转为工程树」、命令 `project.tree.switch`，均先确认一次）时调用 `POST /tree/bootstrap` —— 幂等 init，时间线还没有 native 节点才建空会话并拍「工程树初始化 · 首次快照」，然后把项目标成 `kind:'tree'`（`project-kind` + `tuiUpsertProject`，只写一次）并 `loadTree(...,{force:true})`。单飞 + 60s 冷却（`manual`/`repair-retry` 除外），有 run 在跑时让宿主回 `{skipped:'busy'}` 并在该会话结束后重试一次。hydrate 后对已是 `tree` 的项目串行补跑（`bootstrapHydratedProjects`，延迟 1.5s）。打开/创建/工程树项目创建都会把项目行展开，首个节点和「工程树初始化」会话直接可见；项目行副标题上的进度 chip 是引导期间唯一的可见反馈（转点 + 浮层说明 `检查… / 初始化… / 首快照… / 修复中…`，失败是警示图标、名字在浮层里，重试在节点树面板里）。失败**不弹错误**：交给默认模型——`/tree/repair` 由宿主拼好受约束的提示词并开 `autoApproveTools`（仅宿主内部，不从通用 `/run` 读），桌面只在面板/时间线写一行「正在自动修复…」，该会话 `run_ended` 后以 `repair-retry` 重跑，最多 2 次（`src/agent/tree-repair.ts`），用尽后安静降级。成功后后台 `planNetdiskAutoBind`（`src/lib/netdisk-autobind.ts`）按规范路径 / 同名唯一匹配自动绑定网盘项目，歧义或被占用只留安静提示。

**Git 分支自动分叉**（`src/agent/tree-branch.ts`）：bdy-core 的 `reference-transaction` 钩子把新建分支记进 `.bdynd/git-branches.tsv`，宿主在 `tree.branches.consume` 里同步追加分叉节点（父 = 分支点，manifest = 该 commit，空对话，只给该分支建 ref，不动工作区）。桌面在任一 `run_ended|interrupted|error` 后 250ms 防抖：`branches.pending` 为空就什么也不做（不闪面板）；否则打开节点树、`await` `branches.consume`、`loadTree(force)`，对当前检出分支的最新 fork **不 restore** 地 `attach-session` → `select-session` → 关闭面板 → 专注模式；有 live run 时显示「等待任务结束后进入」并轮询（10 分钟上限），用户切走项目则取消、只留角标；`enteredForks` 去重防事件重放。时间线头部的分支 chip 与状态复用 `branchState`。

**节点树工作台**（`src/overlays/nodetree/` + `src/lib/node-tree-layout.ts`）：一个组件两种布局——`panel` 占标准/专注模式网格的最后一列（`app-shell.css` 的 `[data-nodetree='panel']`，320–480px，960 宽窗口下聊天仍可用），`full` 是 `position:fixed; inset:0; z-index:50`（低于 dialogs 70 / HITL 60），布局偏好存 `localStorage['waw.nodeTree.layout']`。列表按分支分 lane（面板 4 / 全屏 6，行高 30 / lane 宽 22）；分支 chip 跳到该分支最新节点，搜索框（`lib/node-tree-search.ts`）只降不匹配行的透明度并高亮命中字面，不改变行数/几何。双亲节点画双圈 + 虚线 merge 边（`mergeSources`），详情显示「合并自」并可跳回源节点。详情按节展示变更（`/tree/diff`，根节点用 `/tree/manifest`）、对话与冲突；点文件在面板内展开 diff 抽屉（两侧 `/tree/file` + `lib/text-diff.ts`，大文件/二进制只给说明）。对比从详情启动：图下方出现对比条，点另一行替换右端，详情列出 `/tree/diff` 文件。合并在 HEAD 上打开预演 sheet（`/tree/merge/plan`）：基点/源/目标、关系标签、冲突清单；无冲突才可「合并」（`/tree/merge/apply`，带当前项目会话 id），有冲突只能「写入冲突标记」，标记成功后详情与分支条显示冲突，不产生节点。选中详情仍可「进入专注」（仅 HEAD，`enterNodeInFocus` restore:false）、「回溯并进入」（非 HEAD，一次内联确认后 `restoreTree` → 切节点会话 → 专注）、「从此节点分叉」（`snapshotTree(..., parentId)`，留在页面）。键盘 ↑↓ / Home / End / `/` 聚焦搜索 / Esc（先关 sheet、再退对比、最后关工作台）；状态行在首次加载与回溯/快照时只画一个脉冲点，引导降级时就地给重试图标。无宿主且项目是 `demo` 时渲染 `DEMO_TREE_NODES` + `DEMO_TREE_CHANGES` / `DEMO_TREE_MERGE_PLAN`（带「演示数据」角标）；真实写入后宿主发 `tree_changed`，工作台 `loadTree(force)` 再选新节点。入口：时间线头部「节点树」（`.tree-nodes-btn`，再点收起）、项目行 icon、模式坞「节点」（仅 tree 项目）、命令 `tree.nodes`。演示验证：`VITE_DESKTOP_DEMO=1 pnpm dev`。

**状态轨**（`src/overlays/nodetree/NodeTreeVitals.tsx` + `src/agent/tree-vitals.ts` + `src/lib/tree-vitals-status.ts`）：标题与节点图之间一行，图形承载两件事——左 HEAD 徽章（序号 + 状态环，`busy` 时旋转）、中每个分支一根竖条（高度∝节点数、当前分支点亮、点击跳到该分支最新节点）、右同步环（外环=绑定；`queued` 轨道点=待上传数；`retrying` 倒计时弧按 `2^(attempt-1)` 秒归一；`failed` 断开；`signed-out` 虚线）。点同步环展开明细（节点/分支/分叉计数、绑定名、队列深度、最早一条的诊断），以及项目同步的全部操作：`NodeTreeSync` 负责远端项目选择与绑定、`立即同步 / 检查远端 / 拉取 N 个分支`、上传进度（`syncProgress(pending, batchTotal)`，批次峰值当分母）、按分支的远端状态（`synced / ahead / behind / diverged / local_only / remote_only`，见 `lib/tree-remote-status.ts`）；失败用结构化块（`NetdiskProblemBlock` + `lib/netdisk-problem.ts`：标题/原因/接口与请求 ID 字段）。网盘状态由 `tree-vitals` 每 12s 读一次 `GET /tree/netdisk/status`（refcount，节点树关闭即停；快照/回溯成功后 400ms 额外刷新一次）；纯相位推导在 `lib/tree-vitals-status.ts`，八种 phase 均有单测。演示数据 `demoSyncVitals` 走同一条推导路径。

网盘登录仍走设置，未登录时快照本地排队。设置 →「百度网盘」**只管账号**：AppKey/SecretKey 与扫码登录（`src/components/settings/NetdiskPanel.tsx` + `src/agent/netdisk-store.ts`，轮询计时器在 store 里，关掉设置不中断登录）；凭据存 `~/.waw/tui/bdy/config.json`（0600，界面只显示脱敏尾号）。**项目同步不在设置里**——绑定、上传进度、远端分支状态、拉取/校验/立即同步都在节点树的同步明细（见上）；网盘是项目时间线的权威存储（稳定 projectId 绑定，同名目录不串仓；分叉的远端 tip 另存为 `pull/<branch>-<hash8>`，绝不覆盖本地提交）。账号状态读失败时设置显示「读取中…」→「状态未知」并给出结构化错误，不猜「未登录」。宿主路由 `GET /tree/netdisk/status|projects`、`POST /tree/netdisk/{credentials,auth/begin,auth/poll,bind,pull,verify,sync}` 见 `tui/src/host/bdy/bdy-netdisk-routes.ts`；样式在 `src/overlays/settings-netdisk.css`（`.netdisk-*`）。

**快捷键可改**：设置 →「快捷键」列出命令默认按键，点按键区进入捕获（组合键保存、Backspace/Delete 解绑为「仅命令栏」、Esc 放弃），每行与整表都能恢复默认。覆盖存在 `app-settings.keybindings`（`Record<commandId, string | null>`，`null` = 解绑），`buildCommands` 用 `resolveKeys` 合并后重建命令表，冲突按「先注册者拥有快捷键」在行上标出；插件命令只读。纯规则在 `src/settings/keybindings.ts`（`acceleratorFromEvent` / `isValidAccelerator` / `sanitizeKeybindings` / `isPaletteShortcut`），禁止裸字母、`Ctrl+K` 与 `Ctrl+Shift+P` 都保留给命令栏（后者是编辑器肌肉记忆的别名）。应用级逃逸键在 `command/registry.ts` 的「应用」组：`Ctrl+R` 重新载入界面（webview reload，重跑 `bootPlugins` 并重连同一宿主，正文与运行态从宿主重读）、`Ctrl+Shift+R` 重启应用（`invoke('restart_app')`，先 `tui_host::stop` 再重启，仅打包壳内启用）。

**图标优先、按需浮层**：壳内控件不再把功能名写在界面上——模式坞、时间线头部、节点树标题/动作、推理强度都用图标；项目行与会话行的操作走右键菜单（`sidebar/RowMenu.tsx`：菜单项图标 + 文字，右键或聚焦行后 Shift+F10 / 菜单键打开，↑↓ / Home / End / Esc，位置由 `sidebar/row-menu.ts` 的 `placeMenu` 夹进窗口并按 `uiZoom` 换算），行上不再常驻芯片；名字由 `Tip`（`src/components/ui/Tip.tsx`）在悬停 300ms 或键盘 `:focus-visible` 时以浮层给出（聚焦立即、同一时刻全局只开一个、portal 到 body 并按视口夹取，滚动/点击即收）。图标集是 `src/components/ui/Icon.tsx`（16 单位、1.4 描边、`currentColor`），样式 `.ui-tip` / `.ui-tip-glyph` / `.sr-only` 在 `src/styles/ui-primitives.css`。几何在 `src/lib/tip-placement.ts`：浮层挂在 `documentElement` 内，`left`/`top` 是布局长度，必须先除以 `uiZoom()`（`--app-zoom`）再写入——`getBoundingClientRect()` 已是缩放后的屏幕像素，直接写会让标签在 90% 缩放下偏到控件上方很远，越靠窗口底部偏得越多。约定：**按钮保留 `aria-label`**；纯图形标签（工程树 / 已归档 / 已置顶 / 演示数据）与只剩图形的状态行用 `.sr-only` 或 `aria-label` 补读屏文本；项目名、会话标题、节点消息、分支名、SHA、计数、模型名、表单标签与占位符、错误与确认后果仍是正文，不图标化。原生 `title` 只在内容是数据（如完整路径）时保留，功能名一律走 `Tip`（两者同时存在会出现两个气泡）。

**样式按布局拆分**：`src/styles.css` / `src/overlays.css` 只是 `@import` 入口，规则分别在 `src/styles/`（主壳：`base` `app-shell` `sidebar` `chat` `composer` `dialogs` …）与 `src/overlays/`（浮层：`command-palette` `settings-*` `model-hub` `hitl` `remote` …），一个界面区块一个文件。入口只负责顺序（主壳 → 浮层 → `sidebar/focus.css` → `shell/shell.css`）；搬迁/拆分不得改选择器、类名、CSS 变量和先后顺序 —— 插件 CSS 覆盖与壁纸主题依赖这些。右栏与任务块属于主壳区块：标准模式的右侧栏是 `src/styles/side-pane.css`（网格列规则在 `app-shell.css`，`--side-pane-width` 由 `App` 写在 `.standard` 上），专注模式 Stage 的 `tasks` 页仍用 `tasks-panel.css` / `scheduled-tasks.css`，都不放进 `overlays/`；新增 UI 的颜色一律用 `styles/base.css` 的公开变量，便于壁纸主题与插件直接覆盖。分类与命名的总规则见根 `CLAUDE.md`「文件命名与目录分类」。

**状态按职责拆分**：`src/store.tsx` 只做导出面，实现在 `src/store/`——`actions`（Action 联合）、`reducer`（纯 reducer）、`state`（初始值/派生查询）、`usage`（用量记账）、`session-mutations`（会话变更与注记）、`provider`（React 上下文）、`api`（宿主调用）。新增状态逻辑先想清归属，不要回填成 `store/helpers.ts` 这类无主文件。模型目录与设置面板的纯逻辑同理放在 `src/llm/`（`model-auto` `format` `defaults`）与 `src/settings/`（`panel-geometry` `panel-rect-store` `app-settings`），各自带同目录单测。

## desktop/backend

从 `services/agent-service` + `packages/{llm-compat,shared-types,logger}` **拷贝拆分**出的能力包（23 模块 / 290 文件），跨模块引用改写为 `@desktop/<id>/...`；`contracts/` 是插件要实现的接口（现有代码尚未只依赖它）。`host` 是组合根（Nest 启动，`PORT` 默认 3001），不是插件。归属例外写在脚本的 `reassign`：工具契约（ToolRegistry / 内置包 id / 描述拼装）下沉 `shared/tools`，`session` 自带 `session::*` 工具（`session/tools`），因此 `session` 不依赖 `@desktop/tool`。

```bash
node desktop/backend/scripts/split-from-agent.mjs   # 重新从源拷贝；先 rm -rf modules/ 再重建
```

- **重跑脚本会清掉 `modules/` 下的一切手改**（含 `src`、`package.json`、`module.json`）——行为改动应先改 `services/agent-service`，再重跑拆分；`contracts/` 不在删除范围。
- 尚不可运行：无 lockfile/node_modules；`package.json` 只声明 `@desktop/*` workspace 依赖（源码 import 的 `@nestjs/*`、`pino`、`@modelcontextprotocol/sdk` 等未声明）；无 tsconfig、无 test 脚本。现有 2 个 `*.test.ts` 既不被根 `pnpm test` 触达、也无 runner 配置——需先接线才能跑。
- `tool` ↔ `plugin` 交叉引用是历史遗留；新插件走 `contracts`，不要增加这种交叉。

## Lint / 格式 / 测试对 desktop/ 的实际覆盖

- **`pnpm lint`**：覆盖 `agent-desktop`、`backend`（含 `scripts/*.mjs` 的 Node 全局声明）与上述三个 webAgent 子树；`desktop/vscode` 其余上游树在 `eslint.config.mjs` ignores 中排除。
- **`pnpm format:check`**：会扫描整个 `desktop/vscode` 上游树。**已知现状**：实测约 1.3 万个文件待重排（12,974 个在 `desktop/vscode`，tab/分号 vs 根 `.prettierrc`）+ 约 48 个文件解析失败（多为上游 fixture/文档），exit 2——不要用 `pnpm format` / `prettier --write .` 去「修」，上游风格以 `copilot-instructions.md` 为准。
- **pre-commit（husky + lint-staged）**：对所有暂存 `*.ts/*.tsx` 跑 `eslint --fix` + `prettier --write`，**包括 desktop/vscode**（已实测整文件被按根风格重排）；提交 vscode 文件时注意会产生全文件 diff，按需取舍。
- **`pnpm typecheck` / `pnpm build` / `pnpm test`**：`pnpm -r` 只达根 workspace 成员，**不覆盖 desktop/ 任何部分**；desktop 各走各的链（vscode：`npm run typecheck-client` + `scripts/test.sh`；backend：待接线；agent-desktop：`pnpm build` 内置 `tsc --noEmit`，另有 `pnpm test` 的 vitest 映射/事件层用例）。
