/**
 * Git → timeline watcher.
 *
 * A commit made in a project is a timeline node; that is the product rule. The
 * Go kernel keeps the timeline true on its own (hooks + a refs backfill on every
 * read), but a desktop that is already looking at the tree has no reason to
 * re-read. This watcher supplies the last piece: it watches the project's real
 * Git state and `.bdynd`'s hook queues, runs `tree.sync` after Git changes, and
 * publishes the existing `tree_changed` event when the timeline grew.
 *
 * Copies of this module's triggers are harmless: sync is idempotent and keyed by
 * commit SHA. The watcher therefore favours "one event too many" over any
 * filename pattern clever enough to miss a commit.
 */
import { watch, type FSWatcher } from 'node:fs'
import { join } from 'node:path'
import type { AgentEvent } from '../../feed/events.js'

export type TreeChangedEvent = Extract<AgentEvent, { type: 'tree_changed' }>

export type GitWatchOptions = {
  /** `tree.sync` for one root; resolves with whether the timeline grew. */
  sync: (root: string) => Promise<{ changed: boolean }>
  /** Publishes a `tree_changed` frame on the host's event channel. */
  publish: (event: TreeChangedEvent) => void
  /** Diagnostics only: a watcher never fails a request or the process. */
  log?: (line: string) => void
  debounceMs?: number
  /** Test seam in place of `node:fs.watch`. */
  watchDir?: (dir: string, onChange: (filename: string | null) => void) => FSWatcher | null
}

type RootWatch = {
  root: string
  /** Directory → handle. A dir that could not be opened is retried on the next ensure. */
  watchers: Map<string, FSWatcher>
  sync: (root: string) => Promise<{ changed: boolean }>
  publish: (event: TreeChangedEvent) => void
  log: (line: string) => void
  debounceMs: number
  timer: NodeJS.Timeout | null
  running: boolean
  pending: boolean
}

/** Hook-written queues: a commit or branch creation the timeline has not read. */
const QUEUE_FILES = new Set(['git-events.tsv', 'git-branches.tsv'])

function defaultWatch(dir: string, onChange: (filename: string | null) => void): FSWatcher | null {
  try {
    const watcher = watch(dir, { persistent: false }, (_event, filename) =>
      onChange(filename === null ? null : String(filename)),
    )
    // A watched directory can disappear (project deleted); stop listening to it
    // rather than crash the host.
    watcher.on('error', () => watcher.close())
    return watcher
  } catch {
    // Not every root has `.git/refs/heads` yet, and a project may have no
    // `.bdynd` until it is initialised. A missing directory is not an error.
    return null
  }
}

export class GitWatcher {
  private readonly roots = new Map<string, RootWatch>()

  constructor(private readonly options: GitWatchOptions) {}

  /**
   * Watch `root`; called whenever the timeline is listed. Idempotent, and it
   * retries directories a previous call could not open: `.bdynd` or `.git`
   * may only appear after the first list (a project converted to a tree).
   */
  ensure(root: string): void {
    let state = this.roots.get(root)
    if (!state) {
      state = {
        root,
        watchers: new Map(),
        sync: this.options.sync,
        publish: this.options.publish,
        log: this.options.log ?? (() => undefined),
        debounceMs: this.options.debounceMs ?? 400,
        timer: null,
        running: false,
        pending: false,
      }
      this.roots.set(root, state)
    }
    const watchDir = this.options.watchDir ?? defaultWatch
    const rootState = state
    const schedule = (): void => scheduleSync(rootState)
    for (const dir of watchedDirs(root)) {
      if (state.watchers.has(dir)) continue
      const isQueue = dir === join(root, '.bdynd')
      const watcher = watchDir(dir, (filename) => {
        if (!isQueue || filename === null || QUEUE_FILES.has(filename)) schedule()
      })
      if (watcher) state.watchers.set(dir, watcher)
    }
  }

  /** Stop every watcher (tests and host shutdown). */
  close(): void {
    for (const state of this.roots.values()) {
      for (const watcher of state.watchers.values()) watcher.close()
      if (state.timer) clearTimeout(state.timer)
    }
    this.roots.clear()
  }
}

/**
 * Hook queues, the Git dir and the branch refs.
 *
 * Commits rewrite `.git/index` and `COMMIT_EDITMSG`; fetches and moved refs
 * touch `packed-refs` and `refs/heads`. Watching directories (not
 * `.git/logs/HEAD`) keeps this to three handles per project and still covers
 * commits made by tooling that bypassed the hook.
 */
function watchedDirs(root: string): string[] {
  return [join(root, '.bdynd'), join(root, '.git'), join(root, '.git', 'refs', 'heads')]
}

function scheduleSync(state: RootWatch): void {
  if (state.timer) clearTimeout(state.timer)
  state.timer = setTimeout(() => {
    state.timer = null
    void runSync(state)
  }, state.debounceMs)
  state.timer.unref?.()
}

async function runSync(state: RootWatch): Promise<void> {
  if (state.running) {
    // One sync at a time; a change that lands mid-flight re-runs once after.
    state.pending = true
    return
  }
  state.running = true
  try {
    const { changed } = await state.sync(state.root)
    if (changed) state.publish({ type: 'tree_changed', root: state.root, reason: 'git' })
  } catch (error) {
    state.log(`[tui-host] git watch sync failed: ${messageOf(error)}`)
  } finally {
    state.running = false
    if (state.pending) {
      state.pending = false
      scheduleSync(state)
    }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
