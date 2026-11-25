/**
 * The run's file-change statistic, measured from the workspace itself.
 *
 * One capture when the run begins, one when it ends, and the difference between
 * them is what the turn changed — through a tool, a shell command, a script the
 * model ran, a formatter, or a background task that finished late. This is the
 * only method that sees a `python x.py` write a file; parsing shell redirects
 * can never get there.
 *
 * A backend failure is never the run's failure: the port simply reports nothing,
 * and the per-call ledger (tools that measured themselves, the redirect scan)
 * is what the summary shows, exactly as before this existed.
 */
import type { FileEditDelta } from '../file-edit-ledger.js'
import { remoteCapabilitiesFor } from '../remote/capabilities.js'
import { remoteFlavorOf } from '../remote/flavor.js'
import { remoteToolRouting } from '../remote/routing.js'
import { getSessionWorkspace } from '../session-workspace.js'
import { LocalGitSnapshot } from './git-local.js'
import { captureLocalManifest, diffManifests, type Manifest } from './manifest.js'
import { RemoteGitSnapshot, RemoteManifestSnapshot, type RemoteShell } from './remote.js'
import { capRows } from './rows.js'

export interface WorkspaceChangePort {
  /** Take the before picture. Called once, before any tool runs. */
  begin(): Promise<void>
  /** Diff against the before picture. Called once, at the run's final summary. */
  finish(): Promise<FileEditDelta[]>
}

interface Backend {
  begin(): Promise<void>
  end(): Promise<FileEditDelta[]>
}

class LocalManifestBackend implements Backend {
  private before: Manifest | null = null

  constructor(
    private readonly root: string,
    private readonly signal?: AbortSignal,
  ) {}

  async begin(): Promise<void> {
    this.before = await captureLocalManifest(this.root, {
      ...(this.signal ? { signal: this.signal } : {}),
    })
  }

  async end(): Promise<FileEditDelta[]> {
    if (!this.before) return []
    const after = await captureLocalManifest(this.root, {
      ...(this.signal ? { signal: this.signal } : {}),
    })
    return diffManifests(this.before, after)
  }
}

/** Try each backend in order; the first that can take a before picture wins. */
class FirstAvailable implements Backend {
  private active: Backend | null = null

  constructor(private readonly candidates: readonly Backend[]) {}

  async begin(): Promise<void> {
    for (const candidate of this.candidates) {
      try {
        await candidate.begin()
        this.active = candidate
        return
      } catch {
        // A workspace that is not a git repository, a host without git, a
        // directory over the file budget — the next backend is the answer.
      }
    }
    this.active = null
  }

  async end(): Promise<FileEditDelta[]> {
    if (!this.active) return []
    try {
      return await this.active.end()
    } catch {
      return []
    }
  }
}

/** One line per remote root, so a long session does not repeat it every turn. */
const warnedWindowsSnapshots = new Set<string>()

function warnWindowsSnapshots(root: string): void {
  if (warnedWindowsSnapshots.has(root)) return
  warnedWindowsSnapshots.add(root)
  // eslint-disable-next-line no-console -- TUI has no logger yet; stderr is the log
  console.error(
    `[workspace-changes] Windows remote ${root}: no Git Bash on the host, so the POSIX snapshot scripts cannot run; this run reports only per-call edits`,
  )
}

export interface WorkspaceChangeOptions {
  root: string
  sessionId?: string
  signal?: AbortSignal
  /** Test seam: run the remote scripts through a local shell. */
  shell?: RemoteShell
}

export function createWorkspaceChanges(options: WorkspaceChangeOptions): WorkspaceChangePort {
  const { root, signal, sessionId } = options
  const workspace = getSessionWorkspace(sessionId)

  const windowsRemote = workspace?.kind === 'remote' && remoteFlavorOf(workspace.root) === 'windows'
  const remoteShell =
    options.shell ??
    (workspace?.kind === 'remote'
      ? (remoteToolRouting.workspacePort(options.sessionId) as RemoteShell | null)
      : null)

  // The snapshot scripts are POSIX sh (`find -print0`, `xargs`, `git -C` with a
  // shell env block). A Windows remote can run them only when its agent found
  // Git Bash; without it they would fail silently and read as "nothing
  // changed", so the backend stays empty and the reason is logged once.
  //
  // Choosing is async on purpose: a run can start before the bind's warm has
  // finished the agent's `ping`, and asking the transport then (one SSH
  // round-trip at most) beats silently losing the first run's diff.
  let backend: Backend | null = null

  async function chooseBackend(): Promise<Backend> {
    if (backend) return backend
    if (workspace?.kind === 'remote') {
      if (windowsRemote) {
        let caps = remoteCapabilitiesFor(workspace.sshHost)
        if (!caps && remoteShell?.shellCapabilities) {
          caps = await remoteShell.shellCapabilities().catch(() => null)
        }
        if (!caps?.posixScripts) {
          warnWindowsSnapshots(workspace.root)
          backend = new FirstAvailable([])
          return backend
        }
      }
      backend = remoteShell
        ? new FirstAvailable([
            new RemoteGitSnapshot(remoteShell, workspace.root, sessionId),
            new RemoteManifestSnapshot(remoteShell, workspace.root, sessionId),
          ])
        : new FirstAvailable([])
      return backend
    }
    backend = new FirstAvailable([
      new LocalGitSnapshot(root, signal, undefined, sessionId),
      new LocalManifestBackend(root, signal),
    ])
    return backend
  }

  let finished = false
  return {
    async begin(): Promise<void> {
      try {
        await (await chooseBackend()).begin()
      } catch {
        // Nothing to report; the per-call ledger is the fallback.
      }
    },
    async finish(): Promise<FileEditDelta[]> {
      if (finished) return []
      finished = true
      const rows = await (await chooseBackend()).end()
      return capRows(rows)
    },
  }
}
