# 工程树来源策略、节点类型与一次备份

状态：实施中（2026-09-09）。  
前置选择：分支用独立 `git worktree`；本地 Git 项目只对「全部分支 tip 文件并集」做一次分块备份；`git log` 全历史进树（指针节点）；用户在该树上首次对话快照起该线变为 `native`。

## 1. 产品规则（三种挂载）

打开 / 创建工程树根时，只按磁盘事实分流，禁止用「工作区列表里有没有这条路径」当唯一依据。

| 来源           | 判定                                      | 树上得到什么                                                              | 备份                                                   | 对话                                      |
| -------------- | ----------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------- |
| `fresh_init`   | 无 `.git`                                 | `git init`，把当前工作区（ignore 后）做成 **第一个节点**                  | 该节点整树一次分块备份                                 | 无；首次「新建快照」起变 `native`         |
| `git_import`   | 有 `.git`，但 **不是本 Agent 工程树项目** | 只继承 `git log --all`；当作 **刚开始的工程树**                           | 所有 **本地分支 tip** 文件并集，对象库一次分块备份     | Git 节点无对话；首次快照起该子线 `native` |
| `agent_resume` | 已是本 Agent 工程树项目                   | **继承之前的全部**：节点 DAG、对话对象、worktree 映射、pending 同步、审计 | 不重复全量备份；只续传未完成任务；新 `native` 快照增量 | 按节点恢复原先绑过的对话                  |

「整个项目作为第一个节点 / 刚开始的工程树」含义：`fresh_init` / `git_import` 都不假装有历史 Agent 对话；从挂载这一刻起才是本产品的工程树寿命。

## 2. 「是不是本 Agent 的项目」

权威：`<primaryRoot>/.bdynd/` 里可打开的 timeline。

判定为 `agent_resume` 当且仅当：

1. `.bdynd/timeline/index.sqlite` 可打开，且 `nodes` 至少 1 行；或
2. 存在已记录的 `origin=agent` 元数据（见下，避免空库误判）。

以下 **不是** `agent_resume`：

- 仅有工作区 DB 记录、从未 `tree.init` 出过节点；
- 仅有 `.git`，或仅有空的 `.bdynd`；
- `.bdynd` 损坏打不开 → **硬错误**，禁止悄悄降级成 `git_import`（会丢对话/节点）。提示修复或人工确认「忽略本地工程树、按 Git 重新继承」。

挂载成功后写入 `.bdynd/origin.json`（示例）：

```json
{
  "version": 1,
  "origin": "fresh_init | git_import | agent_resume",
  "backupOnce": true,
  "backupManifestOid": "sha256:…",
  "backupAtMs": 0
}
```

`agent_resume` 若已有该文件则不覆盖 `origin`。

## 3. 策略与节点类型

### 项目级 `origin`（上表）

### 节点 `kind`

| kind         | 谁创建                   | 身份                                | 文件怎么来                              | 对话                                        |
| ------------ | ------------------------ | ----------------------------------- | --------------------------------------- | ------------------------------------------- |
| `git_commit` | import / init 的 Git SHA | `git:<sha>`                         | 指针；恢复走 Git / 对应 branch worktree | 无对象。导入空会话 **不得**写成失败         |
| `git_branch` | 每个本地分支 tip         | 指向该 tip 的 `git_commit`，可同 id | 持久 worktree                           | 同左                                        |
| `native`     | 工程树「新建快照」       | 新 node id；可同时有 `gitSha`       | 工作区 manifest，增量对象               | **必须**有 conversation 对象（允许空 JSON） |
| `legacy`     | 旧数据                   | 无 kind 字段                        | 现有路径                                | 有则恢复，无则空会话                        |

`git_import` 的全历史都是 `git_commit`；每个本地分支额外有 `git_branch` 头。  
`fresh_init`：init + 一次 commit → 唯一的 `git_commit` + `git_branch`（如 `main`），该 commit 就是第一个节点。

## 4. Worktree（选项 B）

- **每个本地 Git 分支** 一个持久 worktree，目录不占用 `primaryRoot` 本体。  
  建议：`<primaryRoot>/.bdynd/worktrees/<safe-branch>/`（已在 `.git/info/exclude` 的 `.bdynd/` 下）。
- `primaryRoot` 保持用户原来的主工作区；工程树切换 **不** `git switch` 主工作区。
- 历史 **非 tip** 的 `git_commit`：不要在分支 worktree 里 detached checkout（会打乱该分支工作副本）。使用一次性 detached worktree（`.bdynd/worktrees/detached-<sha前12位>/`），离开节点可删。
- 同一 SHA 已有 worktree 则复用。Git 限制「同一 branch 不能两个 worktree」：branch 头与该 SHA 的 commit 节点共用同一个 branch worktree。
- WAW 本仓根：保持拒绝 in-place restore；隔离 worktree 仍允许（现有报错文案对齐）。

## 5. 一次分块备份

仅 `fresh_init` / `git_import` 在 **首次成功挂载** 时执行：

1. 收集所有本地分支 tip 的 `ls-tree` 并集（`fresh_init` 只有一个 tip）。
2. 按现有 ignore 写成 content-addressed 对象 + 一份 `backupManifest`。
3. 入队百度分片上传；`origin.backupOnce=true`。
4. **禁止**对每个历史 SHA 再 `CaptureGitCommitManifest`。
5. 之后 `git_commit` 只存 SHA/parent/branch/message；恢复优先本地 Git 对象。网盘那份是 tip 并集灾备，不是逐 commit 时光机。

`agent_resume`：不跑全量；只 `sync.flush` 已有 pending。  
哈希已存在：审计 `dedup`，不是失败。  
策略性跳过：审计 `backup_skipped`，不是 pending 失败。

用户首次 **native 快照** 之后：该节点及子线按现有 snapshot 路径做增量对象 + 对话备份。

## 6. `git_import` 继承 `git log`

- `git rev-list --all --parents`（及本地 `refs/heads`）幂等写入节点；已有 `git_sha` 跳过。
- parent 指向已有 `git:<parent>`；缺 parent（浅克隆）则该点为根，不报错。
- 远程 tracking 分支：第一期 **只继承本地 refs/heads**，避免 origin 上千条。文档写明。
- 与 `agent_resume` 同时存在 Git 新提交：只补 **timeline 里还没有的 SHA** 为 `git_commit`，不复制已有 native 节点。

## 7. 对话（原第五问，由三种来源收口）

| 情景                                             | 行为                                                                                                                 |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `fresh_init` 第一个节点 / 全部 `git_import` 节点 | 无对话。可看树、切 worktree；「进入此对话」打开 **该节点自己的空会话**，**不得**覆盖其它节点已存的 conversation 对象 |
| 某条线上首次工程树快照                           | 该节点升为 `native`，绑当时会话                                                                                      |
| `agent_resume` 的 `native` / 旧节点              | 切到该节点则恢复 **该节点** 上的对话                                                                                 |
| 从 `native` 点切到祖先 `git_commit`              | 换 worktree + 该 git 节点的空会话；native 节点上的 blob **保持不动**                                                 |

实现约束：废除「整个工作区共用一个工程树 session 再 switch 灌空快照」的做法。会话键至少是 `workspaceId + nodeId`。无 conversation oid 时：`LoadConversationJSONEnsured` 返回空；agent **不得** `DownloadBlock` 去找对话；restore saga 的 `empty: true` 为正常。

`native` 声明了 oid 但对象没有：这才是错误。

## 8. 禁止误报（测试必须覆盖）

不是错误：

- git 节点无对话；
- `backupOnce` 后不再全量入队；
- 本地 Git 可 checkout 时，网盘未完成 **不**挡住切 worktree；
- dirty 主工作区（切的是隔离 worktree）；
- `MustFork` 只作用于 **native 提交**；git 节点跟 Git DAG，不用 `max(timestamp_ms)` 去跟 git 历史比。

是错误：

- 损坏 `.bdynd` 当 `git_import`；
- `native` 丢 conversation 对象；
- 首次全量备份失败却标已同步；
- `git_commit` 带上 conversation；
- 无 Git 却走 `git_import`；
- 有 Git 却 `git init` 覆盖。

`fresh_init` 的 `git init`：沿用现有局部 `user.name`/`user.email`，不改 global。提交信息固定产品文案（如 `engineering-tree: initial snapshot`）。非空目录、已有文件：`git add` 受 ignore 约束。无法 commit 的空目录：允许「空树第一节点」或明确失败，实施时选一种并测。

## 9. 影响面

- `native/bdy-core`：origin 探测、`git init`+first commit、`rev-list` 继承、停止每个 hook SHA 的全量 manifest、worktree add/list、backupOnce、NodeMeta.kind、restore 按 kind 分流。
- `services/agent-service` `bdy.controller.ts`：挂载 API、按节点会话、无对话不失败、resume 不二次全量。
- `web`：节点 kind、Git 节点与 native 入口区分、会话按节点。
- `docs/project-principles.md`：更新「bdynd 工作副本 = primaryRoot，不是 git worktree」——改为主工作区仍是 primaryRoot，工程树分支 checkout 为 `.bdynd/worktrees/*`。

## 10. 实施顺序

1. origin 探测 + 硬错误（损坏 bdynd）+ `origin.json`。
2. `fresh_init` / `git_import` 挂载（第一节点 vs git log）+ 单测。
3. backupOnce（分支 tip 并集）+ 禁止 per-commit manifest。
4. 每分支 worktree + 历史 detached worktree。
5. 按节点会话 + native 升级。
6. `agent_resume` 全量继承 + 增量 git SHA。
7. 前端 kind / 入口。
8. 8787 用独立临时 Git 仓验收，不在 WAW 本仓 in-place。

## 11. 回滚

只加 origin/kind/worktree 目录；不删旧 timeline。失败的挂载不写 `backupOnce=true`。用户可删 `.bdynd/worktrees` 而不删节点库。
