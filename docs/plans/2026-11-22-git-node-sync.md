# 节点树 ↔ Git 同步：每个 commit 一个新节点

## 背景

时间线本应镜像项目的真实 Git，但此前只有「下一次树操作」时才懒导入钩子事件，而且宿主
`TimelineService.list` 把 `git_commit` 指针节点过滤掉了：git 里有 20 个 commit，节点树只显示
2 个快照。本仓库自己的 `.git/hooks/post-commit` 还被自动 push 钩子覆盖过，队列文件根本不存在。

用户口径：**默认每个 commit 建一个新节点**；模型显式选择的增量由既有 `cmd::tree::increment`
承担（不改它，自动同步永远走默认路径：新增节点，不合并、不改写已有节点）。

## 设计

节点策略沿用 `engineering-tree-origin-and-node-strategies.md` §3/§5：`git_commit` 是**指针节点**，
不预取文件清单；回溯仍只对快照节点生效。

### 1. Go（`native/bdy-core`）

- `internal/bdynd/git_import.go`：`SyncGitHistory(ctx, r, store)` — 按 `refs/heads` 的每个 tip 跑
  `rev-list --parents --topo-order --reverse`，与已有节点的 `GitSHA` 比对，只对**未知** commit
  批量取元数据（`git log --no-walk` 每 200 个一批），父先子后写指针节点，最后刷新 `git/<branch>`。
  与 `ImportLocalGitHistory` 的差别：只查新提交、拓扑序、不逐 commit 起子进程。
- `internal/bdynd/git_events.go`：重装钩子时把每个**非 bdynd** 的钩子按 `.bdynd-original`、
  `.bdynd-original-2`… 逐份保留（内容相同不重复存），wrapper 依次执行全部备份再记录事件；内容没变
  则不重写文件。
- `cmd/bdy-core/tree_sync.go`：`syncLocalTimeline` = 幂等装钩子 → `SyncGitHistory` → 消费事件队列；
  `syncTree` 入口。`cmd/bdy-core/main.go` 增加 `case "tree.sync"`（进程锁内）。
- `tree_ops.go`：`tree.list` 改走 `syncLocalTimeline`，读取即补齐 Git。

### 2. 宿主（`tui/src/host`）

- `bdy-timeline.ts`：`list()` 不再过滤 git 节点（父/`forkedFrom` 在全部节点里解析，
  `restorable` 仍以 native + `manifestOid` 为准）；`TimelineDeps.onTreeListed` 在每次 list 后通知。
- `bdy-service.ts`：`syncTree(root)` → `tree.sync`，2 分钟预算。
- `bdy-git-watch.ts`：按 root 去重；非递归盯 `<root>/.bdynd`（只认 `git-events.tsv` /
  `git-branches.tsv`）、`<root>/.git`、`<root>/.git/refs/heads`；400ms 防抖 + 单飞（运行中来变化
  再补一次）；`changed` 时 `hub.publish({type:'tree_changed', root, reason:'git'})`；失败只写 stderr。
- `http-host.ts` 接线；`feed/events.ts` 的 `reason` 增加 `'git'`。

### 3. 桌面（`desktop/agent-desktop`）

- `tui-types.ts` / `host-events.ts`：`reason` 增加 `'git'`；修正 `TuiTimelineNode.kind` 注释。
- `sidebar/TreeTimeline.tsx`：仍只列快照（过滤 `kind:'native'`，计数文案不变），订阅
  `subscribeTreeChanged`，时间线展开时 `loadTree(force)`。

## 边界

- 历史提交会全部显示：`tree.init` 已导入的历史指针节点进入时间线（大仓库首次打开节点数 = 提交数）。
  这是「每个 commit 一个节点」的直接结果。
- commit 节点只读：进入/回溯保持禁用（既有提示），恢复仍走 Git / worktree。
- 不改 `cmd::tree::increment`；自动同步后它对已导入 commit 返回 `imported:0`，不会重复建节点。
- 去重键是 `GitSHA`；节点只新增不重写。

## 验证

1. `go -C native/bdy-core test ./...`：钩子被删除后的 commit 由 `tree.sync` 导入且父链正确、第二次
   `changed:false`、钩子重装；用户后装的钩子保留在 `.bdynd-original-2` 且仍被执行。
2. `pnpm --filter @waw/tui test`：`list` 含 git 节点、watcher 防抖/单帧/失败不外抛。
3. `pnpm --dir desktop/agent-desktop test` + `tsc --noEmit`：feed map 接受 `reason:'git'`。
4. 真机：`pnpm build:bdy-core` 后用独立 host（`WAW_TUI_HOST_PORT=5192`）对 `~/projects/nodetree-history`
   验证 `git commit` 后时间线自动出现新节点。

## 未纳入

- 大仓库的列表分页/虚拟化（一次返回全部节点）。
- Git 节点原地回溯（不改变既有「指针节点只读」策略）。
- 合并提交的 `mergeSources` 同步（既有导入同样只取第一父）。
