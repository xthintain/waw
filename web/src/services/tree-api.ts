// 工程树 API：经 gateway POST /api/tree/* → agent-service → bdy-core 本地节点库。
import { apiPost } from './api'
import type { TreeNodeRaw, TreeSnapshotResult, TreeStatusResult } from '../stores/tree-types'
import { createLogger } from '../shared/logger'

const log = createLogger('tree-api')
const remote = { layer: 'remote' as const, detail: 'basic' as const }

async function logged<T>(event: string, run: () => Promise<T>): Promise<T> {
  log.info(`${event}.start`, { ...remote, event: `${event}.start` })
  try {
    const res = await run()
    log.info(`${event}.done`, { ...remote, event: `${event}.done` })
    return res
  } catch (err) {
    log.error(`${event}.fail`, {
      ...remote,
      event: `${event}.fail`,
      err: err instanceof Error ? err.message : String(err),
    })
    throw err
  }
}

export interface TreeInitParams {
  root: string
  remoteRoot?: string
}
export interface TreeInitResult {
  dir: string
}
export interface TreeListResult {
  nodes: TreeNodeRaw[]
}
export interface TimelineStatusResult {
  nodes: number
  objects: number
  blocks_by_state: Record<string, number>
  branches: string[] | null
}

export const treeApi = {
  init: (params: TreeInitParams): Promise<TreeInitResult> =>
    logged('tree.init', () => apiPost('/tree/init', params)),

  status: (root: string): Promise<TreeStatusResult> =>
    logged('tree.status', () => apiPost('/tree/status', { root })),

  snapshot: (
    root: string,
    message: string,
    opts?: { archive?: boolean; sessionId?: string; parentId?: string },
  ): Promise<TreeSnapshotResult & { forked?: boolean }> =>
    logged('tree.snapshot', () =>
      apiPost('/tree/snapshot', {
        root,
        message,
        archive: opts?.archive,
        sessionId: opts?.sessionId,
        parentId: opts?.parentId,
      }),
    ),

  list: (root: string): Promise<TreeListResult> =>
    logged('tree.list', () => apiPost('/tree/list', { root })),

  currentCheckout: async (root: string): Promise<string | null> => {
    const res = await logged('tree.checkout', () =>
      apiPost<{ commitId?: string }>('/tree/checkout', { root }),
    )
    return res.commitId || null
  },

  switchTo: (root: string, commitId: string, sessionId?: string): Promise<{ commitId: string }> =>
    logged('tree.switch', () => apiPost('/tree/switch', { root, commitId, sessionId })),

  timelineStatus: (root: string): Promise<TimelineStatusResult> =>
    logged('tree.timeline', () => apiPost('/tree/timeline-status', { root })),

  netdiskStatus: (root: string): Promise<NetdiskStatus> =>
    logged('tree.netdisk.status', () => apiPost('/tree/netdisk/status', { root })),

  netdiskImport: (
    root: string,
    accessToken: string,
    opts?: { refreshToken?: string; expiresIn?: number },
  ): Promise<unknown> =>
    logged('tree.netdisk.import', () =>
      apiPost('/tree/netdisk/auth/import', {
        root,
        accessToken,
        refreshToken: opts?.refreshToken,
        expiresIn: opts?.expiresIn,
      }),
    ),

  netdiskBegin: (): Promise<{
    deviceCode: string
    userCode: string
    verificationUrl: string
    qrcodeUrl?: string
    interval: number
  }> => logged('tree.netdisk.begin', () => apiPost('/tree/netdisk/auth/begin', {})),

  netdiskPoll: (deviceCode: string, root: string): Promise<unknown> =>
    logged('tree.netdisk.poll', () => apiPost('/tree/netdisk/auth/poll', { deviceCode, root })),

  netdiskSync: (root: string): Promise<{ synced: number; pending: number; state: string }> =>
    logged('tree.netdisk.sync', () => apiPost('/tree/netdisk/sync', { root })),
}

export interface NetdiskStatus {
  appRoot: string
  userVisibleRoot: string
  remoteRoot: string
  tokenValid: boolean
  expiresAt?: string
  hasApp: boolean
  exception: boolean
  reason?: string
  pending: number
  waitMessage?: string
}
