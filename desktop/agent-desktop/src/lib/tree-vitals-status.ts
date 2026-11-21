/**
 * The two readings the node-tree vitals rail draws: where the tree is (nodes,
 * branches, HEAD) and whether the snapshots have reached the netdisk.
 *
 * Pure — the component supplies the host's status and the store's nodes. The
 * status half deliberately speaks in *phases* rather than in the host's raw
 * fields, because the rail has one glyph per phase and the mapping is the part
 * worth testing: `pending` alone cannot tell "queued" from "backing off", and
 * `exception` means the queue gave up rather than "still retrying".
 *
 * The host's queue aggregate describes only the OLDEST pending row
 * (`native/bdy-core/cmd/bdy-core/netdisk_ops.go:499-516`), so `diagnostic` and
 * `attempt` say what the queue is stuck on, not that every row failed.
 */

/** The slice of `TuiNetdiskStatus` this module reads. */
export type SyncStatusLike = {
  ok?: boolean
  available?: boolean
  hasApp?: boolean
  token?: { valid?: boolean }
  sync?: {
    pending?: number
    /** `missing_credentials` | `expired` | `pending_flush` | '' */
    reason?: string
    exception?: boolean
    tokenValid?: boolean
    project?: { bound?: boolean; name?: string }
    syncDiagnostic?: unknown
    syncAttempt?: number
    /** Absolute epoch ms; 0 = due now. */
    syncNextRetryMs?: number
    syncCommitId?: string
  }
}

export type SyncPhase =
  'unknown' | 'unsupported' | 'signed-out' | 'unbound' | 'synced' | 'queued' | 'retrying' | 'failed'

export type SyncVitals = {
  phase: SyncPhase
  pending: number
  bound: boolean
  /** Project name from the local binding, when there is one. */
  projectName: string
  /** Failed attempts on the oldest pending row. */
  attempt: number
  /** Milliseconds until the retry; 0 means "now" or "not waiting". */
  retryInMs: number
  commitShort: string
  diagnostic: string
  /** One sentence for aria-label and the expanded sheet. */
  label: string
}

const EMPTY: SyncVitals = {
  phase: 'unknown',
  pending: 0,
  bound: false,
  projectName: '',
  attempt: 0,
  retryInMs: 0,
  commitShort: '',
  diagnostic: '',
  label: '网盘状态未知',
}

function diagnosticText(raw: unknown): string {
  if (!raw || typeof raw !== 'object') return ''
  const detail = raw as Record<string, unknown>
  const message = typeof detail.message === 'string' ? detail.message : ''
  if (message) return message
  const kind = typeof detail.errorKind === 'string' ? detail.errorKind : ''
  const status = typeof detail.httpStatus === 'number' ? String(detail.httpStatus) : ''
  const stage = typeof detail.stage === 'string' ? detail.stage : ''
  return [kind, status, stage].filter(Boolean).join(' · ')
}

function retryLabel(retryInMs: number): string {
  if (retryInMs <= 0) return '等待重试'
  const seconds = Math.ceil(retryInMs / 1000)
  return seconds >= 60 ? `${Math.ceil(seconds / 60)} 分钟后重试` : `${seconds} 秒后重试`
}

export function deriveSyncVitals(status: SyncStatusLike | null, now: number): SyncVitals {
  if (!status || status.ok === false) return EMPTY
  if (status.available === false) {
    return { ...EMPTY, phase: 'unsupported', label: '缺少 bdy-core，无法同步' }
  }

  const sync = status.sync
  const pending = Math.max(0, Math.trunc(sync?.pending ?? 0))
  const bound = Boolean(sync?.project?.bound)
  const projectName = sync?.project?.name ?? ''
  const attempt = Math.max(0, Math.trunc(sync?.syncAttempt ?? 0))
  const nextRetry = sync?.syncNextRetryMs ?? 0
  const retryInMs = nextRetry > 0 ? Math.max(0, nextRetry - now) : 0
  const diagnostic = diagnosticText(sync?.syncDiagnostic)
  const commitShort = (sync?.syncCommitId ?? '').slice(0, 8)
  // Two independent sources: the credential file (top level) and bdy-core's
  // own classification (sync.tokenValid). Either saying "valid" is enough;
  // both saying "no" is what the signed-out glyph means.
  const tokenValid = status.token?.valid === true || sync?.tokenValid === true

  const base = { pending, bound, projectName, attempt, retryInMs, commitShort, diagnostic }

  if (!status.hasApp || !tokenValid) {
    return { ...base, phase: 'signed-out', label: '未登录百度网盘，快照只在本地排队' }
  }
  if (sync?.exception) {
    return { ...base, phase: 'failed', label: `待上传 ${pending} 个快照的等待已过期` }
  }
  if (pending > 0) {
    if (diagnostic && retryInMs > 0) {
      const retry = retryLabel(retryInMs)
      return {
        ...base,
        phase: 'retrying',
        label: `同步失败，第 ${Math.max(attempt, 1)} 次尝试，${retry}`,
      }
    }
    return { ...base, phase: 'queued', label: `正在上传 ${pending} 个快照` }
  }
  if (bound) return { ...base, phase: 'synced', label: '已同步到网盘' }
  return { ...base, phase: 'unbound', label: '尚未绑定网盘项目' }
}

// ---- branch bars ------------------------------------------------------------

export type BranchSourceNode = { id: string; branch: string }

export type BranchBar = {
  branch: string
  count: number
  /** This branch holds the checked-out node. */
  head: boolean
}

export type BranchBars = {
  bars: BranchBar[]
  /** Branches beyond `max`; the rail draws one muted tick for all of them. */
  overflow: number
}

/**
 * One bar per branch, HEAD's branch first, the rest in the order the branches
 * first appear (which is the order the timeline grew them).
 */
export function deriveBranchBars(
  nodes: BranchSourceNode[],
  checkoutId: string,
  max = 8,
): BranchBars {
  const byBranch = new Map<string, number>()
  let headBranch = ''
  for (const node of nodes) {
    byBranch.set(node.branch, (byBranch.get(node.branch) ?? 0) + 1)
    if (node.id === checkoutId) headBranch = node.branch
  }
  const all: BranchBar[] = []
  for (const [branch, count] of byBranch) all.push({ branch, count, head: branch === headBranch })
  all.sort((a, b) => Number(b.head) - Number(a.head))
  return { bars: all.slice(0, Math.max(1, max)), overflow: Math.max(0, all.length - max) }
}

export type NodeSummary = {
  total: number
  branches: number
  forks: number
  restorable: number
}

export function summarizeNodes(
  nodes: { branch: string; forkedFrom?: unknown; restorable: boolean }[],
): NodeSummary {
  return {
    total: nodes.length,
    branches: new Set(nodes.map((node) => node.branch)).size,
    forks: nodes.filter((node) => Boolean(node.forkedFrom)).length,
    restorable: nodes.filter((node) => node.restorable).length,
  }
}
