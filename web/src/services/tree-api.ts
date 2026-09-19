// 工程树 API：经 gateway POST /api/tree/* → agent-service → bdy-core 本地节点库。
import { apiPost } from './api'
import { randomUUID } from '../shared/random-id'
import type { TreeNodeRaw, TreeSnapshotResult, TreeStatusResult } from '../stores/tree-types'
import { createLogger } from '../shared/logger'

const log = createLogger('tree-api')
const remote = { layer: 'remote' as const, detail: 'basic' as const }

async function logged<T>(event: string, run: (requestId: string) => Promise<T>): Promise<T> {
  const requestId = randomUUID()
  log.info(`${event}.start`, { ...remote, event: `${event}.start`, requestId })
  try {
    const res = await run(requestId)
    const extra =
      event === 'tree.init' && res && typeof res === 'object'
        ? {
            origin: (res as { origin?: string }).origin,
            imported: (res as { imported?: number }).imported,
            backupOnce: (res as { backupOnce?: boolean }).backupOnce,
          }
        : {}
    log.info(`${event}.done`, { ...remote, event: `${event}.done`, requestId, ...extra })
    return res
  } catch (err) {
    log.error(`${event}.fail`, {
      ...remote,
      event: `${event}.fail`,
      requestId,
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
  origin?: string
  backupOnce?: boolean
  backupManifestOid?: string
  imported?: number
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
    logged('tree.init', (requestId) => apiPost('/tree/init', params, { requestId })),

  status: (root: string): Promise<TreeStatusResult> =>
    logged('tree.status', (requestId) => apiPost('/tree/status', { root }, { requestId })),

  snapshot: (
    root: string,
    message: string,
    opts?: { archive?: boolean; sessionId?: string; parentId?: string },
  ): Promise<TreeSnapshotResult & { forked?: boolean }> =>
    logged('tree.snapshot', (requestId) =>
      apiPost(
        '/tree/snapshot',
        {
          root,
          message,
          archive: opts?.archive,
          sessionId: opts?.sessionId,
          parentId: opts?.parentId,
        },
        { requestId },
      ),
    ),

  list: (root: string): Promise<TreeListResult> =>
    logged('tree.list', (requestId) => apiPost('/tree/list', { root }, { requestId })),

  currentCheckout: async (root: string): Promise<string | null> => {
    const res = await logged('tree.checkout', (requestId) =>
      apiPost<{ commitId?: string }>('/tree/checkout', { root }, { requestId }),
    )
    return res.commitId || null
  },

  switchTo: (root: string, commitId: string, sessionId?: string): Promise<{ commitId: string }> =>
    logged('tree.switch', (requestId) =>
      apiPost('/tree/switch', { root, commitId, sessionId }, { requestId }),
    ),

  timelineStatus: (root: string): Promise<TimelineStatusResult> =>
    logged('tree.timeline', (requestId) =>
      apiPost('/tree/timeline-status', { root }, { requestId }),
    ),

  netdiskStatus: (root: string): Promise<NetdiskStatus> =>
    logged('tree.netdisk.status', (requestId) =>
      apiPost('/tree/netdisk/status', { root }, { requestId }),
    ),

  netdiskAudit: (root: string, commitId: string): Promise<NetdiskAuditResult> =>
    logged('tree.netdisk.audit', (requestId) =>
      apiPost('/tree/netdisk/audit', { root, commitId }, { requestId }),
    ),

  netdiskImport: (
    root: string,
    accessToken: string,
    opts?: { refreshToken?: string; expiresIn?: number },
  ): Promise<unknown> =>
    logged('tree.netdisk.import', (requestId) =>
      apiPost(
        '/tree/netdisk/auth/import',
        {
          root,
          accessToken,
          refreshToken: opts?.refreshToken,
          expiresIn: opts?.expiresIn,
        },
        { requestId },
      ),
    ),

  netdiskBegin: (): Promise<{
    deviceCode: string
    userCode: string
    verificationUrl: string
    qrcodeUrl?: string
    interval: number
  }> =>
    logged('tree.netdisk.begin', (requestId) =>
      apiPost('/tree/netdisk/auth/begin', {}, { requestId }),
    ),

  netdiskPoll: (deviceCode: string, root: string): Promise<unknown> =>
    logged('tree.netdisk.poll', (requestId) =>
      apiPost('/tree/netdisk/auth/poll', { deviceCode, root }, { requestId }),
    ),

  netdiskSync: (root: string): Promise<{ synced: number; pending: number; state: string }> =>
    logged('tree.netdisk.sync', (requestId) =>
      apiPost('/tree/netdisk/sync', { root }, { requestId }),
    ),
}

export interface NetdiskAuditEvent {
  version: number
  timeMs: number
  commitId: string
  blockId?: string
  objectId?: string
  stage: string
  outcome: 'start' | 'done' | 'failed' | 'retry' | 'skipped'
  attempt?: number
  hasUploadId?: boolean
  diagnostic?: NetdiskSyncDiagnostic
}

export interface NetdiskAuditResult {
  commitId: string
  events: NetdiskAuditEvent[]
}

export interface NetdiskSyncDiagnostic {
  stage: string
  provider?: string
  errorKind?: string
  errorCode?: string
  httpStatus?: number
  requestId?: string
  message?: string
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
  syncDiagnostic?: NetdiskSyncDiagnostic
  syncAttempt?: number
  syncNextRetryMs?: number
  syncCommitId?: string
}
