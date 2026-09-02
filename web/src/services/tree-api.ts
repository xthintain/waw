// 工程树 API：调用 agent-service BdyController（gateway 暴露 /api/tree）。
import { apiPost } from './api'
import type {
  TimelineStatusResult,
  TreeNodeRaw,
  TreeSnapshotResult,
  TreeStatusResult,
} from '../stores/tree-types'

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

export interface TreeSnapshotParams {
  root: string
  message: string
  archive?: boolean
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

export const treeApi = {
  /** 初始化工程库（bdy nd init） */
  init: (body: TreeInitParams) => apiPost<TreeInitResult>('/tree/init', body),
  /** 查看工作区状态（分支 / remote / 增删改） */
  status: (root: string) => apiPost<TreeStatusResult>('/tree/status', { root } as TreeListParams),
  /** 暂存路径（add .） */
  add: (root: string, paths?: string[]) =>
    apiPost<{ added: string[] }>('/tree/add', { root, paths } as TreeAddParams),
  /** 创建快照（commit） */
  snapshot: (root: string, message: string, archive?: boolean) =>
    apiPost<TreeSnapshotResult>('/tree/snapshot', {
      root,
      message,
      archive,
    } as TreeSnapshotParams),
  /** 节点列表（commit DAG） */
  list: (root: string) => apiPost<TreeListResult>('/tree/list', { root } as TreeListParams),
  /** bdynd 时间线状态 */
  timelineStatus: (root: string) =>
    apiPost<TimelineStatusResult>('/tree/timeline-status', { root } as TreeTimelineStatusParams),
}
