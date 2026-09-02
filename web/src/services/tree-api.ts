// 工程树 API —— 纯前端 mock 版（不请求后端 /api/tree）。
// 目标：先把工程树页面上线可见可交互；所有数据为本地内存 + localStorage 持久化，
// 接口（bdy-core / bdynd）后续接入时再替换为真实 HTTP 调用。
import type { TreeNodeRaw, TreeSnapshotResult, TreeStatusResult } from '../stores/tree-types'

/** mock 工程根（无真实后端，固定取默认路径展示） */
export const MOCK_TREE_ROOT = '/workspaces/demo-project'

// —— 本地持久化 key ——
const LS_NODES = 'waw.tree.mock.nodes'
const LS_CHECKOUT = 'waw.tree.mock.checkout'
const LS_ARCHIVED = 'waw.tree.mock.archived'

export interface TreeInitParams {
  root: string
  remoteRoot?: string
}
export interface TreeInitResult {
  dir: string
}
export interface TreeAddParams {
  root: string
  paths?: string[]
}
export interface TreeListParams {
  root: string
}
export interface TreeListResult {
  nodes: TreeNodeRaw[]
}
export interface TreeTimelineStatusParams {
  root: string
}
export interface TimelineStatusResult {
  nodes: number
  objects: number
  blocks_by_state: Record<string, number>
  branches: string[] | null
}

/** 生成伪 commit id（sha256 前缀风格） */
function mockCommitId(seed: string): string {
  // 确定性伪哈希：把 seed 转成 64 位十六进制（mock 用）
  let h = 0x811c9dc5
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  const hex = (h >>> 0).toString(16).padStart(8, '0')
  return `sha256:${hex}${hex}${hex}${hex}`
}

/** 首次访问时的种子节点（模拟已有一批历史 commit）。 */
function seedNodes(): TreeNodeRaw[] {
  const now = Date.now()
  const n1: TreeNodeRaw = {
    commitId: mockCommitId('seed-1'),
    branch: 'main',
    seq: 1,
    message: 'chore: 初始化工程树示例',
    timeMs: now - 86_400_000 * 3,
  }
  const n2: TreeNodeRaw = {
    commitId: mockCommitId('seed-2'),
    parentId: n1.commitId,
    branch: 'main',
    seq: 2,
    message: 'feat: 添加项目快照树原型',
    timeMs: now - 86_400_000,
  }
  const n3: TreeNodeRaw = {
    commitId: mockCommitId('seed-3'),
    parentId: n2.commitId,
    branch: 'main',
    seq: 3,
    message: 'feat: 接入对话快照设计草案',
    timeMs: now - 3600_000 * 5,
  }
  return [n1, n2, n3]
}

function loadNodes(): TreeNodeRaw[] {
  try {
    const raw = localStorage.getItem(LS_NODES)
    if (raw) {
      const parsed = JSON.parse(raw) as TreeNodeRaw[]
      if (Array.isArray(parsed) && parsed.length) return parsed
    }
  } catch {
    // ignore
  }
  const seeds = seedNodes()
  try {
    localStorage.setItem(LS_NODES, JSON.stringify(seeds))
  } catch {
    // ignore
  }
  return seeds
}

function saveNodes(nodes: TreeNodeRaw[]): void {
  try {
    localStorage.setItem(LS_NODES, JSON.stringify(nodes))
  } catch {
    // ignore
  }
}

function loadCheckout(): string | null {
  try {
    return localStorage.getItem(LS_CHECKOUT)
  } catch {
    return null
  }
}

function saveCheckout(id: string): void {
  try {
    localStorage.setItem(LS_CHECKOUT, id)
  } catch {
    // ignore
  }
}

export function loadArchivedMap(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(LS_ARCHIVED)
    return raw ? (JSON.parse(raw) as Record<string, boolean>) : {}
  } catch {
    return {}
  }
}

function saveArchivedMap(map: Record<string, boolean>): void {
  try {
    localStorage.setItem(LS_ARCHIVED, JSON.stringify(map))
  } catch {
    // ignore
  }
}

/** 模拟异步（让 UI 有 loading 手感）。 */
function delay(ms = 200): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

export const treeApi = {
  /** 初始化工程库（mock 直接返回成功） */
  init: async (_body: TreeInitParams): Promise<TreeInitResult> => {
    await delay()
    return { dir: `${_body.root}/.bdynd` }
  },

  /** 查看工作区状态（mock 固定返回 main + remote 占位） */
  status: async (_root: string): Promise<TreeStatusResult> => {
    await delay()
    return {
      root: _root || MOCK_TREE_ROOT,
      dir: `${_root || MOCK_TREE_ROOT}/.bdynd`,
      branch: 'main',
      remoteRoot: '/apps/baiduyunStorage/nd/repos/demo-project',
      added: [],
      modified: [],
      deleted: [],
    }
  },

  /** 暂存路径（mock 无副作用） */
  add: async (_body: TreeAddParams): Promise<{ added: string[] }> => {
    await delay()
    return { added: _body.paths ?? ['.'] }
  },

  /** 创建快照（本地新增节点 + 持久化） */
  snapshot: async (
    _root: string,
    message: string,
    archive?: boolean,
  ): Promise<TreeSnapshotResult> => {
    await delay(300)
    const nodes = loadNodes()
    const last = nodes.length ? nodes[nodes.length - 1] : null
    const seq = (last?.seq ?? 0) + 1
    const node: TreeNodeRaw = {
      commitId: mockCommitId(`snapshot-${seq}-${Date.now()}`),
      parentId: last?.commitId ?? undefined,
      branch: 'main',
      seq,
      message: message.trim(),
      timeMs: Date.now(),
    }
    nodes.push(node)
    saveNodes(nodes)
    saveCheckout(node.commitId)
    if (archive) {
      const map = loadArchivedMap()
      map[node.commitId] = true
      saveArchivedMap(map)
    }
    return {
      commitId: node.commitId,
      parentId: node.parentId,
      seq,
      branch: node.branch,
      message: node.message,
    }
  },

  /** 节点列表（commit DAG） */
  list: async (_root: string): Promise<TreeListResult> => {
    await delay()
    return { nodes: loadNodes() }
  },

  /** 当前 checkout（mock 本地持久化） */
  currentCheckout: async (): Promise<string | null> => {
    await delay(50)
    return loadCheckout()
  },

  /** 切换节点（mock 本地持久化） */
  switchTo: async (commitId: string): Promise<{ commitId: string }> => {
    await delay(300)
    saveCheckout(commitId)
    return { commitId }
  },

  /** 归档状态（mock 本地持久化） */
  archivedMap: async (): Promise<Record<string, boolean>> => {
    await delay(50)
    return loadArchivedMap()
  },

  /** bdynd 时间线状态（mock 统计） */
  timelineStatus: async (_root: string): Promise<TimelineStatusResult> => {
    await delay()
    const nodes = loadNodes()
    return {
      nodes: nodes.length,
      objects: nodes.length * 2,
      blocks_by_state: { active: nodes.length, pending: 0, garbage: 0, deleted: 0 },
      branches: ['main'],
    }
  },
}
