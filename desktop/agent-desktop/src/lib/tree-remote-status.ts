/**
 * How a verified project reads on the node tree: one state per branch lane,
 * and whether the remote holds anything this machine does not.
 *
 * Verify talks in refs (`main`, `git/feature`) while lanes and nodes talk in
 * branch names (`main`, `feature`), so the mapping lives here rather than in
 * the components. A branch can have both a native ref and a git ref; the state
 * shown is the one that needs the user's attention.
 */

export type RemoteBranchState =
  'synced' | 'ahead' | 'behind' | 'diverged' | 'local_only' | 'remote_only'

/** The slice of `TuiVerifyReport` this module reads. */
export type RemoteVerifyLike = {
  branches?: { ref: string; state: RemoteBranchState }[]
  synced?: number
  ahead?: number
  behind?: number
  diverged?: number
  localOnly?: number
  remoteOnly?: number
}

export const REMOTE_LABEL: Record<RemoteBranchState, string> = {
  synced: '已同步',
  ahead: '本地领先',
  behind: '远端领先',
  diverged: '已分叉',
  local_only: '仅本地',
  remote_only: '仅远端',
}

const PRIORITY: Record<RemoteBranchState, number> = {
  behind: 5,
  diverged: 4,
  remote_only: 3,
  ahead: 2,
  local_only: 1,
  synced: 0,
}

/** `git/feature` and `feature` are the same lane. */
export function refBranchName(ref: string): string {
  return ref.startsWith('git/') ? ref.slice(4) : ref
}

export function remoteStatesByBranch(
  report: RemoteVerifyLike | null | undefined,
): Map<string, RemoteBranchState> {
  const out = new Map<string, RemoteBranchState>()
  for (const branch of report?.branches ?? []) {
    const name = refBranchName(branch.ref)
    if (!name) continue
    const previous = out.get(name)
    if (!previous || PRIORITY[branch.state] > PRIORITY[previous]) {
      out.set(name, branch.state)
    }
  }
  return out
}

export function remoteBranchRows(
  report: RemoteVerifyLike | null | undefined,
): { branch: string; state: RemoteBranchState }[] {
  return [...remoteStatesByBranch(report)]
    .filter(([, state]) => state !== 'synced')
    .map(([branch, state]) => ({ branch, state }))
    .sort((a, b) => PRIORITY[b.state] - PRIORITY[a.state] || a.branch.localeCompare(b.branch))
}

/** One line for the sheet, plus whether pulling can bring anything in. */
export function remoteDigest(report: RemoteVerifyLike | null | undefined): {
  text: string
  pullable: boolean
} {
  if (!report) return { text: '远端状态未检查', pullable: false }
  const behind = report.behind ?? 0
  const diverged = report.diverged ?? 0
  const remoteOnly = report.remoteOnly ?? 0
  const ahead = report.ahead ?? 0
  const localOnly = report.localOnly ?? 0
  const pullable = behind + diverged + remoteOnly > 0
  if (pullable) {
    const parts = [
      behind > 0 ? `${behind} 个快进` : '',
      diverged > 0 ? `${diverged} 个分叉` : '',
      remoteOnly > 0 ? `${remoteOnly} 个仅远端` : '',
    ].filter(Boolean)
    return { text: `远端有新内容：${parts.join(' · ')}`, pullable }
  }
  const localPending = ahead + localOnly
  if (localPending > 0) {
    return { text: `本地 ${localPending} 个分支等待上传`, pullable }
  }
  return { text: '与远端一致', pullable }
}
