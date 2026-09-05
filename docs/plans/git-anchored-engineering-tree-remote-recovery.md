# Git 锚定工程树与百度远端恢复

## 当前实现与边界（2026-08-16）

已实现：真实 Git 仓库初始化会安装可链式 `post-commit` hook（原 hook 先运行），只把 SHA、父 SHA、分支和时间追加到 `.bdynd/git-events.tsv`；`.bdynd/` 写入仓库私有 `.git/info/exclude`，不会修改受版本控制的 `.gitignore`。`tree.list`、`tree.snapshot` 与 `tree.checkout` 会消费事件队列，并以 `git_sha` 幂等创建 `git:<sha>` timeline 节点。

Git 事件通过 `git ls-tree` 与 `git show <sha>:<path>` 从指定提交生成不可变、过滤后的文件 manifest，不会因延迟消费把后续未提交改动归入旧提交。普通 WebUI 快照也会生成 manifest；`.git`、`.bdynd`、`.waw`、依赖、构建和运行态目录会排除（当前不合并 `.gitignore`）。manifest、文件和会话均为 timeline 内容对象并进入 pending 同步任务。

切换含 manifest 的节点时，bdy-core 先下载缺失对象、校验哈希、在暂存目录物化并恢复受管理文件、补齐会话对象；全部成功后才更新 timeline `HEAD`。应用失败会删除已新建文件并回滚备份。Git 节点不写入 legacy bdynd `HEAD`。Git 锚定字段同时写入 SQLite 与 NodeBlock 保留 `OpAttr`。

限制：实际百度 sandbox 尚未在本次验收中使用；远端从零发现并重建节点索引尚未实现（已验证保留节点索引、清空本地内容对象后的远端补齐）；当前不自动创建隔离 Git worktree，WAW 主仓库原地恢复会明确拒绝；agent-service/UI 的会话持久化导入和阶段化 UI 反馈仍是后续工作。

## 后续路线图（原计划）

## 背景与目标

目标状态：真实 Git commit 是工程树节点的版本锚点。每个节点包含：

- 真实 Git SHA、父 SHA、分支与提交元数据；
- 按工程树忽略规则过滤后的项目文件 manifest；
- 触发节点时的会话 `MemorySnapshot`；
- 可上传百度网盘对象库、可在本地对象缺失时按需恢复的节点/文件/对话对象。

选择旧节点时，系统必须同步完成：远端缺块下载、对象哈希校验、临时恢复树物化、目标 Git 状态对齐、对话恢复；所有步骤成功后才更新 checkout/UI。WAW 主仓库不能原地覆盖恢复，必须使用隔离 worktree 或明确维护模式。

## 已确认现状与差距

1. `EngineeringTreePage` 通过按钮调用 `/tree/snapshot`；外部 `git commit` 不触发节点。
2. `snapshotTree` 调用 `bdynd.Add` 与 `bdynd.Commit`，节点保存 bdynd OID，不保存真实 Git SHA。
3. bdynd 默认忽略 `.git`、`.bdynd`、`.waw`、`node_modules`、构建目录等，但不自动合并 `.gitignore`。
4. timeline NodeBlock 当前只引用会话对象；项目文件 bdynd blob/tree/commit 没有被映射为远端可恢复 manifest 或 `PendingSync.ObjectIDs`。
5. 百度同步已具备目录初始化、缺对象上传、重试、分片续传和 refs 最后提交，但当前只上传节点块与对话对象。
6. `DownloadBlock`、`RestoreNode`、`ReplayDeltas`、`DownloadBatch` 等恢复原语存在，但 `tree.switch` 没有调用，恢复依赖本地 `.bdynd`。
7. WAW monorepo 会静默跳过文件 checkout，不能将其视为“项目文件已恢复”。

## 总体架构决策

```text
真实 Git 提交
  → GitCommitObserver / 显式 commit API
  → 工程树节点（gitSha 为版本锚点）
      ├─ 文件 manifest（path → content object hash / mode）
      ├─ 对话 MemorySnapshot object
      └─ NodeBlock / refs
  → 本地 .bdynd timeline + SQLite 索引
  → PendingSync 任务
  → 百度对象库（对象、节点块、manifest、refs）

节点恢复
  → 读取目标节点和 manifest
  → 缺块检测
  → 百度下载缺失对象并校验 hash
  → 临时恢复目录物化
  → Git SHA / manifest 校验
  → 原子切换目标工作树
  → await 导入对话快照
  → 更新 checkout / UI
```

- Git 是版本锚点和开发者可见历史；bdynd 是工程树对象索引与远端恢复元数据，不再自建竞争性 commit 历史。
- 文件恢复 manifest 是远端恢复权威；不能仅靠本地 bdynd index 或对话 object。
- 所有远端对象先于 refs 上传；refs 最后更新。
- 恢复采用临时目录 + 校验 + 原子切换，失败不破坏当前项目状态。
- WAW 根默认 `metadata_only`，不得伪装为完整恢复；完整恢复使用隔离 Git worktree。

## 阶段 0：迁移保护与基线

### 实施

1. 记录当前 `.bdynd` schema/version，在 `config.json` 增加 format version。
2. 为已有 bdynd 节点增加兼容读取：没有 `gitSha/manifest` 的节点标为 legacy，仅允许本地 metadata 浏览；不自动声称可远端完整恢复。
3. 新建专用测试项目根，不在运行中的 WAW 主工作区做 in-place 恢复测试。
4. 写迁移/回滚说明：新格式写入失败时保留旧 timeline，不删除任何旧对象或 refs。

### 验收

- 旧 `.bdynd` 仍可 list/checkout metadata；
- 新节点格式与旧节点格式可被 UI 区分；
- 迁移失败不删旧数据库/对象。

## 阶段 1：真实 Git 锚定与触发入口

### 实施

1. 新增 Git commit 读取服务，使用参数数组执行：

   ```text
   git rev-parse HEAD
   git rev-parse HEAD^
   git branch --show-current
   git status --porcelain
   ```

2. 定义唯一节点创建策略：

   - 首选显式“创建工程树节点”动作，要求工作树 clean 且读取当前 Git HEAD；
   - 外部 Git commit 通过可控 post-commit hook 或 HEAD watcher 被发现后入队；
   - dirty 工作树不得伪装为 Git 锚定节点，明确拒绝或另建 `dirty_snapshot` 类型。

3. 扩展 NodeMeta / SQLite `nodes`：保存 `git_sha`、`git_parent_sha`、`git_branch`、`format_version`、`manifest_oid`、`conversation_oid`。
4. 节点 parent 与 Git parent 校验；工程树分支来自 Git DAG，不再仅依赖时间戳判断。

### 受影响区域

- `services/agent-service/src/business/git/*`
- `services/agent-service/src/api/bdy.controller.ts`
- `native/bdy-core/cmd/bdy-core/tree_ops.go`
- `native/bdy-core/internal/bdynd/timeline/db.go`
- shared-types / web tree types

### 验收

- 两个真实 `git commit` 生成两个节点，`gitSha == git rev-parse HEAD`；
- 外部 shell Git commit 可被指定入口发现；
- 没有 Git commit 时，不能生成 Git 锚定节点；
- 从旧 SHA 创建节点时 parent/branch 关系与 Git DAG 一致。

## 阶段 2：可恢复文件 manifest

### 实施

1. 定义 manifest object：

   ```json
   {
     "version": 1,
     "gitSha": "...",
     "ignorePolicyHash": "...",
     "entries": [{ "path": "src/a.ts", "oid": "sha256:...", "size": 12, "mode": "100644" }]
   }
   ```

2. 文件来源二选一并固定：

   - 推荐直接读取真实 Git tree/blob，避免 bdynd 再创建第二套文件提交；
   - 若保留 bdynd 对象，必须将其 blob/tree 显式转为 manifest object refs。

3. 将默认 bdynd 忽略规则与 `.gitignore` 评估结果合并，并把最终 ignore policy/hash 固化在节点。
4. 文件 manifest、每个文件对象和 conversation object 都写入 NodeBlock refs 与 `PendingSync.ObjectIDs`。
5. 明确删除语义：恢复时目标 manifest 外、但属于受管理范围的文件必须删除；忽略目录、`.git`、`.bdynd`、`.waw` 不触碰。

### 验收

- 项目包含新增/修改/删除/空文件/二进制/依赖目录时 manifest 精确；
- `.git`、`.bdynd`、`.waw`、依赖与构建目录不进入 manifest；
- 每个 manifest object、文件 object、对话 object 都进入 pending 任务；
- 相同内容的文件对象按哈希去重。

## 阶段 3：百度对象同步完整性

### 实施

1. 保留现有远端目录初始化、缺对象 `Exists`、断点续传、错误解析与 refs 最后提交。
2. 上传任务按对象保存状态：queued/uploading/verified/failed、重试时间、uploadId、requestedParts、completedParts。
3. 上传顺序：manifest / 文件对象 / 对话对象 / NodeBlock → 分支 ref → HEAD ref。
4. 上传 ref 前验证所有对象远端可读；禁止 ref 指向缺对象。
5. 远端文件名使用安全编码，不把本地 ID 中的 provider 非法字符直接带入路径。

### 验收

- fake transfer 预置部分对象：仅上传缺失对象；
- 中断后重启：已完成 part 不重复上传；
- 新项目真实百度 sandbox：pending 清零，远端目录/对象/refs 均可列举；
- 日志不泄露 token、完整路径、文件名、内容或 multipart body。

## 阶段 4：远端缺块恢复与原子切换

### 实施

1. `tree.switch` 读取节点 NodeBlock / manifest；本地缺失时调用 `DownloadBlock` / `DownloadBatch` 下载并校验 hash。
2. 从 manifest 计算缺失文件对象；按需下载、校验并物化到临时恢复目录。
3. 临时目录完成后校验：

   - manifest entries hash/mode；
   - 目标 Git SHA 是否一致；
   - conversation object 是否存在且可解析。

4. 校验成功后才切换：

   ```text
   downloading
   → verifying
   → materializing
   → restoring_git
   → restoring_conversation
   → done
   ```

5. `BdyController` 必须 await 对话 import 的持久化完成；任何阶段失败时 checkout 不变，工作树保留旧状态或执行明确回滚。
6. 返回结构化恢复结果和阶段错误；UI 只在 `done` 时更新当前 checkout。

### 验收

- 删除本地 timeline node/object 文件后，从 fake 百度远端完整恢复；
- 只缺一个 object 时只下载该 object；
- 下载 hash 不匹配时删除临时文件、旧工作树和会话不变；
- 对话导入失败时不得报告完整成功；
- 快照 A → 修改 B → 清空本地可恢复对象 → 恢复 A，逐文件 hash、Git SHA、会话消息均一致。

## 阶段 5：WAW monorepo 隔离恢复

### 实施

1. 删除/替换静默跳过 checkout 的行为。
2. WAW 主仓库默认 `metadata_only`；API 明确返回 restore mode，不得给 UI 假的“已恢复文件”。
3. 提供隔离 Git worktree 模式：

   ```text
   git worktree add <safe-target-dir> <gitSha>
   → 在该目录物化 manifest
   → 会话/工程树绑定迁移到隔离根
   ```

4. 维护模式必须显式停服务、备份、恢复、重新构建/启动；不能作为默认交互。
5. 禁止覆盖运行中的源码、`.waw` 运行数据、bdy-core 二进制与数据库目录。

### 验收

- WAW 主根切换不修改源码，API 返回 metadata_only/isolated_worktree；
- 隔离 worktree 的 Git SHA、文件 hash、对话快照均正确；
- 原工作区服务进程持续存活；
- 恢复锁覆盖文件恢复、会话导入与 UI checkout 更新整个过程。

## 阶段 6：可观测性、迁移与上线验收

### 实施

1. 保留统一 requestId：web → gateway → agent → bdy-core → pending sync；后台重试沿用原 ID。
2. 为 manifest、缺块下载、临时树校验、Git 对齐、恢复模式、事务回滚增加白名单结构化日志事件。
3. 更新 README、`docs/project-principles.md` 和迁移说明，明确 legacy 节点限制与 WAW 模式。
4. 为 Git 锚定、manifest、远端恢复、WAW 模式写单测/集成测试/8787 真实验收。

### 完成审计

- 真实 Git commit 与工程树节点一一可追溯；
- 百度端具备完整可恢复对象集合，而非只有节点/对话；
- 本地缺块时可从远端恢复；
- 普通项目能完整恢复项目/Git/对话；
- WAW 主根不发生静默假恢复；
- 所有日志可按 requestId 跨层关联且敏感扫描通过；
- legacy 节点的能力限制可见、可解释、不会误报完整恢复。

## 回滚策略

- 新格式增加字段/对象，不删除旧 `.bdynd` 数据；旧节点始终按 legacy 只读路径处理。
- 每次恢复先在临时目录验证，失败删除临时目录，不覆盖原工作树。
- 远端 refs 只在全部对象验证后更新；失败保留 pending，避免远端 HEAD 指向缺对象。
- WAW 恢复默认隔离，不触及运行根。
