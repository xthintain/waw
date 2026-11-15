// TUI host API — project timeline (`/tree/*`) and netdisk sync.
import type {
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
  TuiTreeInit,
  TuiVerifyReport,
} from '../tui-types'
import { getTuiHostBase, post } from '../tui-host-transport'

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
    const res = await fetch(`${base()}/tree/netdisk/status${query}`, { cache: 'no-store' })
    const data = (await res.json().catch(() => ({}))) as Partial<TuiNetdiskStatus>
    return {
      ...empty,
      ...data,
      ok: res.ok && data.ok !== false,
      available: data.available ?? true,
    }
  } catch {
    return { ...empty, ok: false, available: false, message: '宿主未连接' }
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
    const res = await fetch(`${base()}/tree/netdisk/projects${query}`, { cache: 'no-store' })
    const data = (await res.json().catch(() => ({}))) as Partial<TuiNetdiskProjectsReply>
    return {
      ...empty,
      ...data,
      ok: res.ok && data.ok !== false,
      available: data.available ?? true,
      repos: Array.isArray(data.repos) ? data.repos : [],
    }
  } catch {
    return { ...empty, ok: false, available: false, message: '宿主未连接' }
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
