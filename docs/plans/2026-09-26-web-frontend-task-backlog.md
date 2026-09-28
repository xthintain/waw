# web 前端任务清单：工程树提交图修复 + 后续项

日期：2026-09-26
范围：`web/`（前端）+ 少量文档修正；**不改 `@waw/shared-types` 协议**（T2 若走 WS 推送需先单独立项改协议）
状态：**待确认** —— 按 Q74「计划 → 确认 → 执行 → 验证」，本文件只是计划，确认后才动手

## 基线（2026-09-26 只读深挖实测）

- web 测试 45 文件 / 228 用例全过；`tsc --noEmit` 通过；`vite build` 成功（dist 5.3MB，主 chunk 1,130.94 kB / gzip 328 kB）。
- 本 checkout 的 3000/8787/5173 均未启动、`waw.target` inactive ⇒ **所有 UI 改动必须在 8787 起服务后用浏览器实测**（AGENTS.md），且不止看「有没有」，要用 `getBoundingClientRect` 核对几何位置。
- pnpm 不在 PATH，验证用 bundled 运行时：`<node> <pnpm.mjs> --filter @waw/web test | typecheck | build`。

## 任务总览

| 编号 | 任务                                         | 优先级 | 主要影响面                                                    | 依赖      |
| ---- | -------------------------------------------- | ------ | ------------------------------------------------------------- | --------- |
| T1   | 工程树提交图缺陷修复与清理                   | P0     | `lib/commit-graph-layout`、`RecentCommitRail`、tree store/api | T10       |
| T2   | 工作流运行态：节点回填 / 轮询循环 / 进度落库 | P0–P1  | workstore、dispatch、（协议）                                 | T10、决策 |
| T3   | 远端 agent 能力接线或删死代码                | P1     | `RemoteTargetsPanel`、`services/api.ts`                       | 产品决策  |
| T4   | 全局推送在 `/trees`、`/trees/chat` 丢失      | P1     | `App.tsx` 全局订阅、dispatch                                  | —         |
| T5   | 测试盲区补齐                                 | P1     | LiteGraphHost、Hub、ModelsHub、远端面板                       | T1/T2 后  |
| T6   | 文档与实现漂移修正                           | P2     | `CLAUDE.md`、`docs/architecture.md`、plans                    | —         |
| T7   | 新增 `docs/web.md`                           | P2     | `docs/`（新增）                                               | —         |
| T8   | 前端包体积与拆包                             | P2     | `vite.config.ts`、路由级懒加载                                | T5 基线   |
| T9   | 大文件与同语义复制收敛                       | P3     | 侧栏、dispatch、三处复制                                      | T1/T4 后  |
| T10  | 浏览器验证基线（前置）                       | P0     | 环境与验证脚本                                                | —         |
| T11  | Hub 一致性小缺口                             | P3     | Hub/安装对话框、图标、object_info                             | T7        |

---

## T1 工程树提交图缺陷修复与清理（合并任务，P0）

**合并理由**：以下 6 个子项落在同一批文件、同一条渲染链（`tree.list` → `layoutCommitTree/layoutCommitGraph` → SVG）、同一次浏览器验收（打开一个多分支仓的 `/trees`），拆开执行会产生重复的验证与回归成本。

### 子项与证据

1. **最近提交轨道顺序反转（已用脚本复现）**
   `layoutCommitGraph` 末尾已是新→旧（`web/src/lib/commit-graph-layout.ts:81`），`RecentCommitRail` 又做了一次 `[...graph].reverse()` 并命名 `newestFirst`（`web/src/components/engineering-tree/RecentCommitRail.tsx:30,44`）。实测：输入 `c1→c2→c3`（旧→新）经该变量渲染为 `c1→c2→c3`，最新提交被排到底部。
   → 修复：删掉二次 `reverse`；补顺序断言（top = 最新）。
2. **主画布布局对多根/孤儿分支产出 NaN（已用脚本复现）**
   `layoutCommitTree` 只把「最后一个无父节点」当根（`web/src/lib/commit-graph-layout.ts:121-126`），未可达节点在 `:154-159` 仍被 `!` 断言取值。实测 5 节点输入（两个根 + 一个父节点不在输入里）→ 3 个节点 `x/y` 为 NaN，SVG 中直接画丢。
   → 修复：收集**全部**根；未可达节点（孤儿/父缺失/环）给确定坐标或显式跳过；加多根、孤儿、父缺失、环四组用例。
3. **`layoutCommitTree` 零单测**：`web/test/commit-graph-layout.test.ts:3` 只 import 了 rail 用的 lane 算法。
4. **死代码/死状态（grep 复核）**：`unparkWorkspaceChatSession`（`web/src/lib/tree-chat-session.ts:22`）、store `setMode/setArchived`（`web/src/stores/engineering-tree.store.ts:28-32,62-66`）、`treeApi.timelineStatus` 与 `TimelineEntry`（`web/src/services/tree-api.ts:86`）、只算不读的 `activeLanes/parentLane`（`commit-graph-layout.ts:71-79`）。删除或补消费方，二选一。
5. **重复实现**：`TreeConversationPage.loadTree` 与 `EngineeringTreePage.loadTree` 近似复制（`TreeConversationPage.tsx:41-70` vs `EngineeringTreePage.tsx:117-135`）；`TimelineStatusResult` 在前端声明两份（`tree-api.ts:38-43`、`stores/tree-types.ts:68-73`）。
   → 抽公共 hook/类型，行为不变（测试全绿为界）。
6. **`/tree/add` 缺口**：网关与 agent-service 已有该路由，前端 `treeApi` 未接（`services/gateway/src/api/agent-proxy.controller.ts:341-347`、`services/agent-service/src/api/bdy.controller.ts:173-180`）。要么接「添加快照」入口，要么从网关路由删除，不留悬空能力。

### 改动范围

- `web/src/lib/commit-graph-layout.ts`、`web/src/components/engineering-tree/RecentCommitRail.tsx`、`CommitGraph.tsx`（如涉及兜底坐标）、`TreeConversationPage.tsx`、`EngineeringTreePage.tsx`、`stores/engineering-tree.store.ts`、`services/tree-api.ts`、`lib/tree-chat-session.ts`
- 测试：`web/test/commit-graph-layout.test.ts`（补 tree 布局）、`recent-commits.test.ts`（补顺序）、`engineering-tree.test.tsx`

### 验收标准

- 新增用例先红后绿：多根/孤儿/父缺失不再出现 NaN；rail 顶部为最新提交。
- `pnpm --filter @waw/web test` 与 `typecheck` 全绿；既有 228 用例不回归。
- 8787 用真实多分支仓打开 `/trees`：画布节点数与 `tree.list` 返回数一致（抽样核对），rail 顺序与详情面板一致。

### 风险与回滚

- 风险：布局兜底坐标若简单置 0 会让孤儿节点叠在原点，需明确「独立列/独立行」策略；rail 顺序修复会改变既有截图基线。
- 回滚：纯前端文件级 `git revert`，无数据/协议影响。

---

## T2 工作流运行态：节点回填 / 轮询循环 / 进度落库（P0–P1，含协议决策）

1. **节点级回填不可用**：`workflow_run_updated` 只带 `{runId,status}`（`packages/shared-types/src/index.ts:435-441`），且 store 丢弃非终态推送（`web/src/stores/workflow-run.store.ts:37-38`）；画布节点色只在「提交快照」与「终态」两刻变化，运行中不会逐节点点亮。worker 其实已写 `progress.json`（`services/agent-service/src/workflow/worker/worker-main.ts:71`、`run-progress.ts:98-101`）。
2. **疑似请求循环（静态推断，需先证实再改）**：`WorkflowRunPanel` 第二个 effect 依赖整个 `run` 对象且 body 内 `setRun`（`web/src/components/plugins/WorkflowRunPanel.tsx:104-110`），与 `:95` 注释「替代 800ms 轮询」矛盾。**先复现**（Network/日志计数）再定性，遵循排查铁律。
3. **进度不落库**：DB 只有 promptJson/status/resultJson（`workflow-runner.service.ts:351-369,371-421`），进程重启后历史详情 `nodes` 为空 → 节点状态全 `unknown`。

**选项（需拍板）**：A) 服务端把 progress 增量经 WS 推送（须先改 shared-types，属协议变更）；B) 运行中低频 `getRun` 拉取（简单，但与「去轮询」决策冲突，需评估）；C) 服务端定期把 progress 快照落库，解决重启回放。
**验收**：运行中画布可见逐节点着色（或明确降级为「仅终态」，并把 UI 文案/徽章对齐）；重启后历史详情节点状态不再是全 unknown；无重复请求。

---

## T3 远端 agent 能力接线或删死代码（P1）

- `remoteTargetsApi.update/disconnect`（`web/src/services/api.ts:366-376`）与 `remoteAgentsApi.online/issueToken`（`:379-389`）在 web 内**零调用点**；UI 缺「远端在线 agent 列表 / token 签发」，`status` 也只在手动 reload 时更新（`RemoteTargetsPanel.tsx:26-40`）。
- 决策：接 UI（在线列表 + 签发/断开 + 状态刷新）或删 API 声明，避免「看着有、其实没有」。

---

## T4 全局推送在 `/trees`、`/trees/chat` 视图丢失（P1）

- `workflow_run_updated`/`plugins_updated` 只在聊天 hook 的 dispatch 里处理（`web/src/lib/chat-stream-dispatch.ts:665-672`）；App 根全局订阅只兜 HITL 与 `run_ended`（`web/src/App.tsx:139-165`）。而 `/trees`、`/trees/chat` 是整屏视图、卸载 AppLayout/ChatPage（`App.tsx:222-238`），这两个视图内工作流推送会丢。
- 修复方向：把「与当前页面无关的全局事件」（workflow run 状态、plugins、session_updated）上移到 App 根订阅（或独立全局订阅模块），聊天 hook 只保留会话相关事件。
- 验收：在 `/trees/chat` 触发一次 workflow run，rail/history 仍能收到终态并补全。

---

## T5 测试盲区补齐（P1）

| 盲区                      | 现状                                           | 建议用例                                            |
| ------------------------- | ---------------------------------------------- | --------------------------------------------------- |
| `LiteGraphHost` 挂载/交互 | `workflow-canvas-entry.test.tsx:35-51` 全 mock | 挂载后节点/widget 数、只读态、applyTones            |
| Hub 安装/导入/配置        | 仅 `plugins-page.test.tsx:68-107`              | ref 安装三段式、config.toml 导入、readonly 隐藏按钮 |
| ModelsHub CRUD            | 仅 `provider-icons.test.ts:4-13`               | provider/model 增删改、激活、只发不收 key           |
| RemoteTargetsPanel        | 无                                             | 四类鉴权表单分支、测试按钮、绑定                    |
| `layoutCommitTree`        | 无                                             | 见 T1                                               |

---

## T6 文档与实现漂移修正（P2，纯文档）

- `CLAUDE.md:38` 与 `docs/architecture.md:118` 称 gateway 做「50ms token 合并」；实际是 **agent-service** 的 `StreamTextCoalescer`（`services/agent-service/src/api/token-coalesce.ts:7`），gateway 的 `/agent` 是裸管道 upgrade（`services/gateway/src/shared/proxy-agent-ws.ts:26-57`）。
- `docs/plans/git-anchored-engineering-tree-remote-recovery.md:11` 称「agent-service/UI 会话导入仍是后续工作」，实际已由 `services/agent-service/src/api/bdy.controller.ts:249-438` 落地。

---

## T7 新增 `docs/web.md`（P2）

web 侧目前没有独立文档。建议大纲：浏览器拓扑与端口 → 目录地图 → 路由/视图 → WS 协议与事件分发 → 会话隔离与运行态对账 → 状态与持久化键 → 功能面清单 → 设计系统 → 观测与测试 → 「改哪里」索引。写完后在 `CLAUDE.md` 文档地图里加一行。

---

## T8 前端包体积与拆包（P2）

- 现状：主 chunk 1,130.94 kB / gzip 328 kB，Vite 已告警 >500 kB；mermaid 已按图分包。
- 手段：`manualChunks`（React/Query/Zustand、litegraph、markdown 链）、路由级 `React.lazy`（工程树、工作流画布、Hub）、仅在需要时 import 重型模块。
- 验收：主 chunk gzip ≤ 250 kB，且构建无 >500 kB 警告（或保留明确的豁免清单与理由）。改前先用 T5 的体积基线留档。

---

## T9 大文件与同语义复制收敛（P3）

- 超 800 行自律线：`SidebarSessionChrome.tsx` 879 行、`chat-stream-dispatch.ts` 747 行（后者接近）。
- 同语义复制三处：`isWorkflowLink`（`components/workflows/is-workflow-link.ts:2-9` 与 `canvas/prompt-graph.ts:9-16`，后端另有实现）；助手 Markdown 归一化三拷贝（web / agent-service / tui，**刻意不共享**，但需要对齐机制）。
- 收敛方式：前者抽公共模块或加「一致性测试」；后者建议加固定语料 + 三实现输出比对的校验脚本（若判定标准难统一，则退化为 checklist + 变更纪律，写进 `docs/web.md`）。

---

## T10 浏览器验证基线（P0 前置）

- 起环境：`pnpm start:local`（:8787）或用户明确要求时 `pnpm deploy:domain`（:3000，会断当前 WS）。
- 验证清单：登录/续期、流式 token、中断、运行中切会话再切回（缓存/续看）、断线重连（重启 agent-service 或刷新）、HITL 四类弹窗、present 沙箱、附件上传（大文件分片）、workflow run rail、`/trees` 深链。
- 方法：截图 + `browser_evaluate` 读关键区块 `getBoundingClientRect`，越界元素集合必须为空。

---

## T11 Hub 一致性小缺口（P3）

- **hook 无手动安装/配置入口**：安装对话框只覆盖 mcp/skill/plugin（`web/src/components/plugins/InstallDialog.tsx:330-333`），配置对话框同样只处理三类（`web/src/components/plugins/ConfigDialog.tsx:39,76-78`），hook 只能依赖只读内置项。
- **全局重载 API 未被 UI 使用**：`pluginHubApi.reload()`（`web/src/services/api.ts:292`）存在，但 Hub 只用单条重载（`PluginManager.tsx:56-76`）。
- **provider 图标白名单硬编码 11 个**（`web/src/lib/provider-icons.ts:2-14`），新增预设需同步前端。
- **`object_info` 的 hidden 输入被忽略**：前端只取 required/optional（`web/src/components/workflows/canvas/object-info.ts:69-72`），而 schema 定义 hidden 分类（`services/agent-service/src/workflow/nodes/comfy-schema.ts:11,55-62`）；当前 kinds 未使用 hidden，属潜在缺口而非现网 bug。
- **验收**：逐项决策「补齐 / 明确不补并写进 `docs/web.md`」，不留悬空能力。

## 执行顺序与依赖

1. T10（环境基线）→ T1（本轮主任务，改完 T10 验证）。
2. T2 先证实「请求循环」，再定 A/B/C 选项；若选 A 则拆出协议变更前置任务。
3. T4 与 T2 有交叠（都在推送层），建议同一批改、合并验证。
4. T5 随后补测；T6、T7 为纯文档，可随时并行。
5. T8、T9 属体验/维护性，放最后。

## 全局门槛

- 每个任务收尾执行仓库 CI 同序自检：`format:check → lint → typecheck → build → test` 五步全绿。
- 涉及 UI 的改动必须补浏览器实测证据；涉及协议的改动必须先改 `packages/shared-types` 再改两端。

## 不在本清单范围

- 远端从零发现/重建节点索引、隔离 Git worktree、WAW 主仓库原地恢复（见 `docs/plans/git-anchored-engineering-tree-remote-recovery.md`）。
- Go 侧（bdy-core / remote-agent）改动、部署与端口策略变更。
- `/tree/add` 若选择「删除路由」，属网关/后端改动，需另开任务。
