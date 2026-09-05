// 工程树状态：当前工程根、分支、节点树、选中节点、当前 checkout、归档状态。
import { create } from 'zustand'
import type { TreeSnapshotNode } from './tree-types'

export type TreeViewMode = 'snapshots' | 'timeline'
export type TreeOperationPhase = 'idle' | 'loading' | 'snapshotting' | 'syncing' | 'restoring'

export interface EngineeringTreeState {
  /** 当前工程根（primaryRoot） */
  workspaceId: string | null
  workspaceRoot: string | null
  setWorkspace: (id: string | null, root: string | null) => void

  /** 节点树（commit DAG，按 seq 排序） */
  nodes: TreeSnapshotNode[]
  setNodes: (nodes: TreeSnapshotNode[]) => void

  /** 当前选中节点 id */
  selectedNodeId: string | null
  setSelectedNodeId: (id: string | null) => void

  /** 当前 checkout 的节点 id（若已切换） */
  currentCheckoutId: string | null
  setCurrentCheckoutId: (id: string | null) => void

  /** 归档状态：map nodeId -> 已归档 */
  archived: Record<string, boolean>
  setArchived: (nodeId: string, archived: boolean) => void

  /** 子视图：快照树 / 时间线 */
  mode: TreeViewMode
  setMode: (mode: TreeViewMode) => void

  /** 加载/保存中（兼容现有调用）；新代码优先读取 operationPhase。 */
  busy: boolean
  setBusy: (busy: boolean) => void

  /** 当前树操作阶段；restoring 是强互斥锁，避免文件和对话恢复途中继续写入。 */
  operationPhase: TreeOperationPhase
  setOperationPhase: (phase: TreeOperationPhase) => void

  /** 错误 */
  error: string | null
  setError: (error: string | null) => void
}

export const useEngineeringTreeStore = create<EngineeringTreeState>((set) => ({
  workspaceId: null,
  workspaceRoot: null,
  setWorkspace: (id, root) => set({ workspaceId: id, workspaceRoot: root }),

  nodes: [],
  setNodes: (nodes) => set({ nodes }),

  selectedNodeId: null,
  setSelectedNodeId: (id) => set({ selectedNodeId: id }),

  currentCheckoutId: null,
  setCurrentCheckoutId: (id) => set({ currentCheckoutId: id }),

  archived: {},
  setArchived: (nodeId, archived) =>
    set((s) => ({ archived: { ...s.archived, [nodeId]: archived } })),

  mode: 'snapshots',
  setMode: (mode) => set({ mode }),

  busy: false,
  setBusy: (busy) => set({ busy }),

  operationPhase: 'idle',
  setOperationPhase: (operationPhase) => set({ operationPhase }),

  error: null,
  setError: (error) => set({ error }),
}))
