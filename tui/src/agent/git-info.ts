// agent/git-info.ts — the workspace's Git identity, for the prompt and the header.
//
// The web runtime has a `git-info.service.ts` that injects a Nest workspace
// service; a single-user program reads the same three facts with `git` directly.
// All of it is best-effort: a directory that is not a repository, a missing git
// binary, or a detached HEAD leaves the field undefined rather than failing the
// turn. "No branch" is a normal answer here.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export interface GitInfo {
  /** The checked-out branch, or `HEAD` detached. */
  branch?: string
  /** `origin`'s URL, when one is configured. */
  remote?: string
  /** Files with uncommitted changes, when `status` was asked for. */
  dirty?: number
}

/**
 * Config overrides prepended to every git invocation.
 *
 * A workspace is untrusted input: its `.git/config` can name commands git runs
 * automatically (`core.fsmonitor`, hooks via `core.hooksPath`, `diff.external`).
 * `-c` overrides the repository config for this child process only, without
 * modifying the user's repository. `/dev/null` works on Git for Windows too.
 */
const SAFE_GIT_CONFIG_ARGS = [
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'diff.external=false',
]

/** One short, quiet git call. Any failure is an absent value, not an error. */
function git(root: string, args: string[], timeoutMs = 3000): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      'git',
      [...SAFE_GIT_CONFIG_ARGS, ...args],
      // `-C` rather than `cwd`: the root may be a path the shell would need to
      // quote, and execFile already passes an argv array.
      { cwd: root, timeout: timeoutMs, windowsHide: true, encoding: 'utf8' },
      (err, stdout) => resolve(err ? null : String(stdout).trim()),
    )
  })
}

/**
 * Read the branch (and optionally the dirtiness) of `root`.
 *
 * `status` costs a second call and walks the work tree, so only ask for it where
 * the answer is shown to a person — the prompt carries the branch, which is what
 * changes how a model words a commit message.
 */
export async function readGitInfo(root: string, opts: { status?: boolean } = {}): Promise<GitInfo> {
  // A `.git` file (worktree, submodule) also counts, so `existsSync` on the
  // directory alone would miss every linked worktree.
  if (!existsSync(join(root, '.git'))) return {}
  const branch = await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])
  const remote = await git(root, ['remote', 'get-url', 'origin'])
  const info: GitInfo = {
    ...(branch && branch !== 'HEAD' ? { branch } : {}),
    ...(remote ? { remote } : {}),
  }
  if (opts.status && branch) {
    const porcelain = await git(root, ['status', '--porcelain'])
    if (porcelain !== null) {
      info.dirty = porcelain ? porcelain.split('\n').filter(Boolean).length : 0
    }
  }
  return info
}

/**
 * A cache with a short TTL, because the prompt is built SYNCHRONOUSLY.
 *
 * `composePrompt` runs per run AND for the context meter, which is called on
 * every render. A `git` child process there would be a process spawn per frame,
 * so the answer is cached and refreshed in the background: one stale prompt line
 * is a fair price for not blocking the UI on a subprocess.
 */
const TTL_MS = 5_000
const cache = new Map<string, { info: GitInfo; at: number; pending: boolean }>()

export function cachedGitInfo(root: string, now: () => number = Date.now): GitInfo {
  const hit = cache.get(root)
  if (!hit || now() - hit.at > TTL_MS) {
    if (!hit?.pending) void refreshGitInfo(root)
    return hit?.info ?? {}
  }
  return hit.info
}

/** Read now and replace the cache entry. Exported so a caller can await it. */
export async function refreshGitInfo(root: string): Promise<GitInfo> {
  const existing = cache.get(root)
  if (existing) existing.pending = true
  else cache.set(root, { info: {}, at: 0, pending: true })
  try {
    // `status` is included: the line is shown when a turn about committing is
    // likely, and "3 uncommitted changes" is exactly what decides whether one is.
    const info = await readGitInfo(root, { status: true })
    cache.set(root, { info, at: Date.now(), pending: false })
    return info
  } catch {
    const fallback = { info: existing?.info ?? {}, at: Date.now(), pending: false }
    cache.set(root, fallback)
    return fallback.info
  }
}

/** Test seam: forget everything read so far. */
export function clearGitInfoCache(): void {
  cache.clear()
}

/** One line for the prompt: `分支 feature/x（3 个未提交改动）`. */
export function formatGitInfo(info: GitInfo): string {
  if (!info.branch) return ''
  const dirty =
    info.dirty === undefined ? '' : info.dirty > 0 ? `，${info.dirty} 个未提交改动` : '，工作区干净'
  return `Git 分支：\`${info.branch}\`${dirty}。`
}
