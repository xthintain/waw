// TUI host API — project timeline (`/tree/*`) and netdisk sync.
import type {
  TuiBranchesConsumed,
  TuiBranchesPending,
  TuiNetdiskBindReply,
  TuiNetdiskDevice,
  TuiNetdiskFlush,
  TuiNetdiskPoll,
  TuiNetdiskProjectsReply,
  TuiNetdiskStatus,
  TuiPullReport,
  TuiTimelineList,
  TuiTimelineRestore,
  TuiTimelineSnapshot,
  TuiTreeBootstrap,
  TuiTreeDiff,
  TuiTreeFile,
  TuiTreeIncrement,
  TuiTreeInit,
  TuiTreeManifest,
  TuiTreeMergeApply,
  TuiTreeMergePlan,
  TuiTreeRepair,
  TuiTreeStatus,
  TuiVerifyReport,
} from '../tui-types'
import { getTuiHostBase, post, timeoutSignal } from '../tui-host-transport'

/** Reads that only inspect local state still queue behind a busy bdy-core. */
const READ_TIMEOUT_MS = 20_000

/** `AbortSignal.timeout` rejects with `TimeoutError`; a manual abort throws `AbortError`. */
function isTimeout(error: unknown): boolean {
  return (
    error instanceof DOMException && (error.name === 'TimeoutError' || error.name === 'AbortError')
  )
}

/** Resolved per call: the shell may move the port after the first probe. */
const base = (): string => getTuiHostBase()

/**
 * Project timeline (`/tree/*` on the TUI host).
 *
 * `location` is the project's own location — the relative name the user typed
 * for a created project, or an absolute path — and the host resolves it. A
 * reply with `available: false` means the Go side (`native/bdy-core`) has not
 * been built; the sidebar hides the entry rather than offering a dead button.
 */
export async function tuiTreeNodes(location: string): Promise<TuiTimelineList> {
  try {
    const res = await fetch(`${base()}/tree/nodes?location=${encodeURIComponent(location)}`, {
      cache: 'no-store',
    })
    const data = (await res.json().catch(() => ({}))) as Partial<TuiTimelineList>
    return { ...data, ok: data.ok ?? res.ok, available: data.available ?? true }
  } catch {
    return { ok: false, available: false, message: '宿主未连接' }
  }
}

export async function tuiTreeSnapshot(body: {
  location: string
  sessionId: string
  message: string
  /** Snapshot from this node instead of HEAD; the host forks when needed. */
  parentId?: string
}): Promise<TuiTimelineSnapshot> {
  return post<TuiTimelineSnapshot>('/tree/snapshot', body)
}

export async function tuiTreeRestore(body: {
  location: string
  commitId: string
  projectId?: string
}): Promise<TuiTimelineRestore> {
  return post<TuiTimelineRestore>('/tree/restore', body)
}

/**
 * Mount an engineering tree: `.bdynd/`, Git init/import, post-commit hook and
 * the first local backup. Importing a large repository can take minutes, so
 * this call gets a budget well beyond the control-plane 30 s.
 */
export async function tuiTreeInit(body: { location: string }): Promise<TuiTreeInit> {
  return post<TuiTreeInit>('/tree/init', body, { timeoutMs: 11 * 60_000 })
}

/**
 * Mount the tree AND take the first snapshot when the timeline is empty.
 *
 * Same budget as `tree.init`: the first call may import Git history, and the
 * snapshot itself walks the working tree. `skipped:'busy'` is a normal answer
 * while a turn is running.
 */
export async function tuiTreeBootstrap(body: {
  location: string
  projectId?: string
  title?: string
}): Promise<TuiTreeBootstrap> {
  return post<TuiTreeBootstrap>('/tree/bootstrap', body, { timeoutMs: 11 * 60_000 })
}

/** Branch creations the hook recorded but the timeline does not show yet. */
export async function tuiTreePendingBranches(location: string): Promise<TuiBranchesPending> {
  try {
    const res = await fetch(
      `${base()}/tree/branches/pending?location=${encodeURIComponent(location)}`,
      { cache: 'no-store' },
    )
    const data = (await res.json().catch(() => ({}))) as Partial<TuiBranchesPending>
    return {
      ...data,
      ok: data.ok ?? res.ok,
      available: data.available ?? true,
      pending: Array.isArray(data.pending) ? data.pending : [],
    }
  } catch {
    return { ok: false, available: false, pending: [], message: '宿主未连接' }
  }
}

/**
 * Turn pending branch creations into fork nodes plus their conversations.
 *
 * Resolves only after bdy-core appended the nodes (the child serialises its
 * RPCs), so the caller can navigate to the fork as soon as this settles.
 */
export async function tuiTreeConsumeBranches(body: {
  location: string
  projectId?: string
}): Promise<TuiBranchesConsumed> {
  return post<TuiBranchesConsumed>('/tree/branches/consume', body, { timeoutMs: 11 * 60_000 })
}

/**
 * Start the unattended repair conversation for a failed bootstrap.
 *
 * Only `started:false` is routine (an earlier attempt is still running); the
 * desktop then waits for that run's end instead of stacking attempts.
 */
export async function tuiTreeRepair(body: {
  location: string
  projectId?: string
  stage: string
  message: string
  nodeCount?: number
}): Promise<TuiTreeRepair> {
  return post<TuiTreeRepair>('/tree/repair', body)
}

/** HEAD, branch and per-branch node counts for the workbench header. */
export async function tuiTreeStatus(location: string): Promise<TuiTreeStatus> {
  return getTreeRead<TuiTreeStatus>('/tree/status', { location })
}

/** The files a node holds, with sizes. A Git pointer node materializes lazily. */
export async function tuiTreeManifest(location: string, node: string): Promise<TuiTreeManifest> {
  return getTreeRead<TuiTreeManifest>('/tree/manifest', { location, node })
}

/** One file's text at a node; the diff drawer reads both sides this way. */
export async function tuiTreeFile(
  location: string,
  node: string,
  path: string,
  maxBytes?: number,
): Promise<TuiTreeFile> {
  return getTreeRead<TuiTreeFile>('/tree/file', {
    location,
    node,
    path,
    ...(maxBytes ? { maxBytes: String(maxBytes) } : {}),
  })
}

/** Per-path line counts between two nodes. */
export async function tuiTreeDiff(
  location: string,
  from: string,
  to: string,
): Promise<TuiTreeDiff> {
  return getTreeRead<TuiTreeDiff>('/tree/diff', { location, from, to })
}

/** What merging `theirs` into `ours` would do; writes nothing. */
export async function tuiTreeMergePlan(
  location: string,
  ours: string,
  theirs: string,
): Promise<TuiTreeMergePlan> {
  return post<TuiTreeMergePlan>('/tree/merge/plan', { location, ours, theirs })
}

/**
 * Merge `theirs` into `ours` and snapshot the result.
 *
 * `abort` (default) refuses when any path conflicts; `markers` writes the
 * conflict markers into the working tree and creates no node.
 */
export async function tuiTreeMergeApply(body: {
  location: string
  sessionId: string
  ours: string
  theirs: string
  message?: string
  conflictPolicy?: 'abort' | 'markers'
}): Promise<TuiTreeMergeApply> {
  return post<TuiTreeMergeApply>('/tree/merge/apply', body)
}

/** Import Git commits made after a Git pointer node. */
export async function tuiTreeIncrement(
  location: string,
  commitId: string,
  ref?: string,
): Promise<TuiTreeIncrement> {
  return post<TuiTreeIncrement>('/tree/increment', {
    location,
    commitId,
    ...(ref ? { ref } : {}),
  })
}

/**
 * A read that still queues behind bdy-core's process-wide lock. A refused
 * connection means the host is gone; a timeout means it is busy.
 */
async function getTreeRead<T extends { ok: boolean; available?: boolean; message?: string }>(
  path: string,
  query: Record<string, string>,
): Promise<T> {
  const search = new URLSearchParams(query).toString()
  try {
    const res = await fetch(`${base()}${path}?${search}`, {
      cache: 'no-store',
      signal: timeoutSignal(READ_TIMEOUT_MS),
    })
    const data = (await res.json().catch(() => ({}))) as Partial<T>
    return { ...data, ok: data.ok ?? res.ok, available: data.available ?? true } as T
  } catch (error) {
    const timeout = isTimeout(error)
    return {
      ok: false,
      available: timeout,
      message: timeout ? '读取节点内容超时' : '宿主未连接',
    } as T
  }
}

/**
 * The netdisk login's account state, plus (when a project location resolves)
 * that project's sync status. `needsProject` is a normal state, not an error:
 * logging in works without a project.
 */
export async function tuiFetchNetdiskStatus(location: string): Promise<TuiNetdiskStatus> {
  const empty: TuiNetdiskStatus = {
    ok: false,
    available: true,
    hasApp: false,
    appSource: 'missing',
    appKeyHint: '',
    secretKeyHint: '',
    token: { present: false, valid: false, expiresAt: '', source: 'none' },
    needsProject: true,
  }
  try {
    const query = location.trim() ? `?location=${encodeURIComponent(location)}` : ''
    const res = await fetch(`${base()}/tree/netdisk/status${query}`, {
      cache: 'no-store',
      signal: timeoutSignal(READ_TIMEOUT_MS),
    })
    const data = (await res.json().catch(() => ({}))) as Partial<TuiNetdiskStatus>
    return {
      ...empty,
      ...data,
      ok: res.ok && data.ok !== false,
      available: data.available ?? true,
    }
  } catch (error) {
    const timeout = isTimeout(error)
    return {
      ...empty,
      ok: false,
      // A timeout means the host is there but busy; only a refused connection
      // takes the feature offline.
      available: timeout,
      message: timeout ? '读取网盘状态超时' : '宿主未连接',
    }
  }
}

export async function tuiNetdiskSaveCredentials(body: {
  appKey: string
  secretKey: string
}): Promise<TuiNetdiskStatus> {
  return post<TuiNetdiskStatus>('/tree/netdisk/credentials', body)
}

export async function tuiNetdiskAuthBegin(): Promise<TuiNetdiskDevice> {
  return post<TuiNetdiskDevice>('/tree/netdisk/auth/begin', {})
}

export async function tuiNetdiskAuthPoll(body: {
  deviceCode: string
  location?: string
}): Promise<TuiNetdiskPoll> {
  return post<TuiNetdiskPoll>('/tree/netdisk/auth/poll', body)
}

/**
 * Every project root under the app sandbox. Works without a local project —
 * the picker must list remotes before anything is bound.
 */
export async function tuiNetdiskProjects(location: string): Promise<TuiNetdiskProjectsReply> {
  const empty: TuiNetdiskProjectsReply = { ok: false, available: true, repos: [] }
  try {
    const query = location.trim() ? `?location=${encodeURIComponent(location)}` : ''
    const res = await fetch(`${base()}/tree/netdisk/projects${query}`, {
      cache: 'no-store',
      signal: timeoutSignal(READ_TIMEOUT_MS),
    })
    const data = (await res.json().catch(() => ({}))) as Partial<TuiNetdiskProjectsReply>
    return {
      ...empty,
      ...data,
      ok: res.ok && data.ok !== false,
      available: data.available ?? true,
      repos: Array.isArray(data.repos) ? data.repos : [],
    }
  } catch (error) {
    const timeout = isTimeout(error)
    return {
      ...empty,
      ok: false,
      available: timeout,
      message: timeout ? '读取远端项目超时' : '宿主未连接',
    }
  }
}

export async function tuiNetdiskBind(body: {
  location: string
  projectId?: string
  remoteRoot?: string
  name?: string
}): Promise<TuiNetdiskBindReply> {
  return post<TuiNetdiskBindReply>('/tree/netdisk/bind', body)
}

/** Imports what the remote has and the local timeline does not; never rewrites. */
export async function tuiNetdiskPull(body: {
  location: string
  dryRun?: boolean
}): Promise<TuiPullReport> {
  return post<TuiPullReport>('/tree/netdisk/pull', body)
}

export async function tuiNetdiskVerify(location: string): Promise<TuiVerifyReport> {
  return post<TuiVerifyReport>('/tree/netdisk/verify', { location })
}

export async function tuiNetdiskSync(
  location: string,
): Promise<TuiNetdiskFlush & { ok: boolean; message?: string }> {
  return post<TuiNetdiskFlush>('/tree/netdisk/sync', { location })
}
