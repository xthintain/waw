// 工程树共享类型：commit 快照节点 / 归档节点 / 时间线条目。
// 与后端 bdy-core 的 tree.* / timeline.* 方法结果对齐。

/** 一个 commit 快照节点（git worktree 快照 / bdynd 归档节点统一形态）。 */
export interface TreeSnapshotNode {
  /** commit 内容寻址 id（如 sha256:...） */
  id: string
  /** 父节点 id；根节点为空 */
  parentId: string | null
  /** 分支名 */
  branch: string
  /** 提交序号（同分支内递增） */
  seq: number
  /** 提交信息首行 */
  message: string
  /** 相对时间展示（如 "2 分钟前"） */
  timeLabel: string
  /** 变更统计：+新增 −删除（可选） */
  added?: number
  deleted?: number
  /** 提交时间 ms（排序/是否最新） */
  timeMs?: number
  /** 是否已归档到 bdynd */
  archived?: boolean
  /** 是否为当前 worktree 的 HEAD */
  isHead?: boolean
  /** git_commit | native | legacy */
  kind?: string
  gitSha?: string
}

/** 后端 /api/tree/nodes 返回的原始节点（未做 UI 装饰）。 */
export interface TreeNodeRaw {
  commitId: string
  parentId?: string
  branch: string
  seq: number
  message: string
  timeMs: number
  gitSha?: string
  kind?: string
}

/** 时间线条目（bdynd timeline）。 */
export interface TimelineEntry {
  blockId: string
  kind: 'node' | 'segment' | 'archive' | 'checkpoint'
  state: string
  size: number
  createdAtMs: number
}

export interface TreeStatusResult {
  root: string
  dir: string
  branch: string
  remoteRoot: string
  added: string[] | null
  modified: string[] | null
  deleted: string[] | null
}

export interface TreeSnapshotResult {
  commitId: string
  parentId?: string
  seq: number
  branch: string
  message: string
  files?: string[]
  forked?: boolean
}

export interface TimelineStatusResult {
  nodes: number
  objects: number
  blocks_by_state: Record<string, number>
  branches: string[] | null
}
