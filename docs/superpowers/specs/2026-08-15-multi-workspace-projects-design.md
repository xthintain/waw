# 设计：多工作区对话 + 多文件夹 Project（Codex Desktop A+B）

> 日期：2026-08-15  
> 状态：已确认并实现 P0+P1+P2（2026-08-15）  
> 对标：Codex Desktop「Project → Threads」+ 2026-07 multi-folder（primary + secondary roots）

## 1. 目标

让用户能：

1. **A**：维护多个工作区（Project）；每个下有多条对话；在该对话里跑任务时，执行围栏落在该工作区。
2. **B**：单个工作区可挂多个本地文件夹；指定 **primary**（Git / `AGENTS.md` / skills / Plan 落盘）；secondary 可读可写，但不驱动配置发现。

非目标（首版不做）：

- 每文件夹独立权限档案（只读/拒绝）——与 Codex app 当前一致，全 roots 同级可写。
- workspace-service 独立微服务拆分（仍落在 agent-service + Prisma `waw`）。
- 浏览器选文件夹（Web 无系统目录选择器）——路径由用户输入 / 设置页 / API；本机部署场景足够。
- 跨用户共享工作区目录。

## 2. 核心模型

```text
User
 └─ WorkspaceProject[]          // A：多工作区
      ├─ name, userId
      ├─ primaryRoot            // B：主根（绝对路径）
      ├─ extraRoots[]           // B：次根（绝对路径，去重，不含 primary）
      ├─ remoteTargetId?        // 可选：默认远程执行面（会话可覆盖）
      └─ Session[]              // 对话归属本 Project
           ├─ workspaceId
           ├─ remoteTargetId?   // 会话级覆盖
           └─ …既有字段
```

### 解析规则（执行围栏）

对任意路径操作（`shell_exec` cwd、`read_file`/`write_file`/`stat_path`、动态 `register_tool`）：

1. 取会话所属 `WorkspaceProject`。
2. **允许根集合** = `{ primaryRoot } ∪ extraRoots`（规范化后）。
3. 路径必须落在**某一个**允许根内（与 Codex writable roots 语义一致）。
4. **默认 cwd / Plan / AGENTS.md / skills 发现** 只用 `primaryRoot`。
5. 若会话绑定 `remoteTargetId`（或继承 Project 默认）：执行面走远端；远端围栏仍是该 remote 的 `remoteWorkspaceRoot`（首版 **远端仍单根**；多 folder 仅约束本机路径面。远端多根列为 follow-up）。

### 全局 `WawWorkspaceSettings.workspaceRoot`

降级为：

- **无 Project 的遗留会话** 回退根；
- 「快速打开」创建默认 Project 时的种子路径；
- Settings 页仍可编辑，但 UI 文案改为「默认工作区根（新建 Project 时预填）」。

`switch_workspace` 工具语义调整：

- **不再**默默改全局 settings；
- 改为：在当前会话所属 Project 上「提议更换 primaryRoot」或「把会话移到另一 Project」——须 HITL；具体动作见 §5。

## 3. 数据与 API

### Prisma（`waw` schema）

```prisma
model WawWorkspaceProject {
  id              String   @id
  userId          String
  name            String
  primaryRoot     String
  extraRoots      Json     // string[]
  remoteTargetId  String?
  archived        Boolean  @default(false)
  createdAt       DateTime @default(now())
  updatedAt       DateTime @updatedAt
  sessions        WawSession[]

  @@index([userId, updatedAt(sort: Desc)])
  @@map("waw_workspace_projects")
  @@schema("waw")
}

// WawSession 增加：
workspaceId String?
workspace   WawWorkspaceProject? @relation(...)
```

迁移：现有会话 `workspaceId = null`；首次列表时可用全局 `workspaceRoot` 自动创建「默认工作区」并回填（可选，一次性 bootstrap）。

### HTTP（经 gateway `/api`）

| 方法   | 路径                       | 说明                                                  |
| ------ | -------------------------- | ----------------------------------------------------- |
| GET    | `/workspaces`              | 当前用户 Project 列表（含 sessionCount）              |
| POST   | `/workspaces`              | `{ name, primaryRoot, extraRoots?, remoteTargetId? }` |
| PATCH  | `/workspaces/:id`          | 改名 / primary / extraRoots / remote / archive        |
| DELETE | `/workspaces/:id`          | 归档或硬删（硬删前会话须空或一并归档）                |
| POST   | `/workspaces/:id/sessions` | 在该 Project 下新建会话                               |
| PATCH  | `/sessions/:id`            | 增加 `workspaceId`；创建时可选带上                    |

`UpdateSessionRequest` / `Session` / `SessionRuntimeMeta` 增加 `workspaceId`、`workspaceName`、`primaryRoot`、`writableRoots`（展示用）。

## 4. 业务链路（集中）

```text
run 开始
  → 加载 session + workspace
  → resolveExecutionRoots(session)
  → ToolContext.sandboxRoot = primaryRoot
  → ToolContext.writableRoots = primary ∪ extra
  → shell/fs 校验走 writableRoots
  → AGENTS.md / skills / plan 路径相对 primaryRoot
```

新增模块建议（边缘模块化）：

| 模块                                              | 职责                    |
| ------------------------------------------------- | ----------------------- |
| `business/workspaces/workspace-projects.store.ts` | CRUD + 用户隔离         |
| `business/workspaces/resolve-execution-roots.ts`  | 纯函数：session → roots |
| `api/workspaces.controller.ts`                    | HTTP 入参               |
| `web/.../WorkspaceSidebar.tsx`                    | 侧栏分组 UI             |

禁止在 controller 里写围栏逻辑；`evaluateShellCommand` / fs tools 注入 `writableRoots`。

## 5. 工具与 HITL

| 工具                                    | 新语义                                                                                                             |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `switch_workspace`                      | HITL 后：更新**当前 Project** 的 `primaryRoot`（或把会话 `workspaceId` 指到另一 Project）。禁止只改全局 settings。 |
| `shell_exec` / fs / `register_tool`     | 围栏 = writableRoots                                                                                               |
| 新增（可选首版）`workspace_add_root`    | 向当前 Project `extraRoots` 追加路径（HITL）                                                                       |
| 新增（可选首版）`workspace_set_primary` | 在已有 roots 中切换 primary（HITL）                                                                                |

首版可只改 `switch_workspace` + Settings/API 编辑 extraRoots；模型侧 add_root 工具可第二迭代。

## 6. UI（模仿 Codex Desktop）

侧栏结构：

```text
[+] 工作区 / 打开路径
▾ Project A          (primary 短路径)
    对话 1
    对话 2
▾ Project B
    对话 …
— 未归属 —           (迁移期)
    旧会话
```

- 选中 Project 后点「新对话」→ `POST /workspaces/:id/sessions`。
- 聊天顶栏 / 状态栏展示：`工作区 · primary · +N roots · 远程?`。
- Settings：「编辑工作区」弹层：primary、extraRoots 列表、增删、设为 primary；绑定默认 remote。

## 7. 分阶段交付

| 阶段   | 内容                                                                                             | 验收                                  |
| ------ | ------------------------------------------------------------------------------------------------ | ------------------------------------- |
| **P0** | WorkspaceProject CRUD + Session.workspaceId + 侧栏分组 + 新建对话挂 Project + 执行用 primaryRoot | 两 Project 各跑一条 shell，cwd 不同   |
| **P1** | extraRoots + 围栏允许多根；UI 编辑 roots；AGENTS/Plan 仍仅 primary                               | 次根可读文件，改 primary 外配置不加载 |
| **P2** | `switch_workspace` / 可选 add_root 工具对齐；bootstrap 旧会话；文档与 principles                 | 单测 + 冒烟脚本                       |

远程：P0 允许 Project 默认 `remoteTargetId`；远端多根不做。

## 8. 风险与回滚

- **影响面**：session store、agent gateway run 上下文、shell/fs、侧栏、settings、Prisma。
- **回滚**：feature 开关 `WAW_MULTI_WORKSPACE=0` 时忽略 workspaceId，退回全局 root（建议 P0 带上）。
- **安全**：roots 必须规范化；禁止 `..` 逃逸；跨用户不可见。

## 9. 成功标准

1. 用户可创建 ≥2 个本地 Project，各自独立对话列表。
2. 在 Project A / B 各执行任务，文件与 shell 落在对应 primary（及 P1 的 extraRoots）。
3. 单 Project 可配置多个 folder，primary 驱动 Git 展示 / AGENTS / Plan 路径。
4. 不破坏既有 remote agentWs 绑定与 Models Hub。
