/**
 * Deciding which netdisk project a freshly mounted local project should bind.
 *
 * Pure: the caller supplies the app root (from `netdisk.status`) and the list
 * of remote projects, this says what to do. The rule is deliberately narrow —
 * one exact match, otherwise nothing. The host creates its own remote project
 * on the first flush, so guessing here would only ever produce the wrong
 * binding (two same-named checkouts are exactly the case the stable
 * `projectId` exists for).
 */
export type RemoteProjectLike = {
  remoteRoot: string
  dirName: string
  name: string
  projectId?: string
  /** The open local project already points at this remote. */
  bound: boolean
}

export type NetdiskAutoBindPlan =
  | { action: 'bind'; remoteRoot: string; projectId?: string; name: string }
  | { action: 'already-bound'; remoteRoot: string }
  /** No remote project matches; the first flush creates the canonical one. */
  | { action: 'none' }
  | { action: 'ambiguous'; candidates: string[] }
  /** The matching remote already belongs to another local project identity. */
  | { action: 'bound-elsewhere'; remoteRoot: string; projectId: string }

/** The canonical remote directory this code base creates for a project name. */
export function canonicalRemoteRoot(appRoot: string, name: string): string {
  const root = appRoot.replace(/[/\\]+$/, '')
  return root ? `${root}/nd/repos/${name}` : ''
}

export function planNetdiskAutoBind(input: {
  appRoot: string
  /** The local project's directory name (the last path segment). */
  name: string
  /** The identity already bound locally (`.bdynd/config.json`), when there is one. */
  localProjectId?: string
  repos: RemoteProjectLike[]
}): NetdiskAutoBindPlan {
  const name = input.name.trim()
  if (!name) return { action: 'none' }

  const canonical = canonicalRemoteRoot(input.appRoot, name)
  // The canonical path is the identity this codebase publishes; a dirName match
  // is the fallback for projects created by an earlier naming scheme.
  const byPath = canonical ? input.repos.filter((repo) => repo.remoteRoot === canonical) : []
  const candidates =
    byPath.length > 0 ? byPath : input.repos.filter((repo) => repo.dirName === name)

  if (candidates.length === 0) return { action: 'none' }
  if (candidates.length > 1) {
    return { action: 'ambiguous', candidates: candidates.map((repo) => repo.remoteRoot) }
  }
  const match = candidates[0]!
  if (match.bound) return { action: 'already-bound', remoteRoot: match.remoteRoot }
  if (input.localProjectId && match.projectId && match.projectId !== input.localProjectId) {
    return { action: 'bound-elsewhere', remoteRoot: match.remoteRoot, projectId: match.projectId }
  }
  return {
    action: 'bind',
    remoteRoot: match.remoteRoot,
    ...(match.projectId ? { projectId: match.projectId } : {}),
    name,
  }
}
