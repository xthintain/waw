/**
 * `fs.rename` for the write-then-rename files this app keeps outside a
 * database: session JSONL, plan/goal/report/suggestion files, bdy's saga and
 * bindings, the task registry.
 *
 * POSIX replaces the target atomically and never reports a sharing error. On
 * Windows the rename is `MoveFileEx`, which fails with EPERM or EBUSY while
 * another process holds the target open without `FILE_SHARE_DELETE` — Defender
 * scanning the file just written, the search indexer, an editor. Those holds
 * are transient: a few dozen milliseconds later the same rename succeeds, so a
 * single attempt turns a temporary scan into a lost write or a 500 on the API.
 *
 * The retry is Windows-only on purpose. On POSIX these codes mean something
 * structural (a read-only mount, a directory in the way) that retrying cannot
 * fix, and Linux keeps exactly the single-attempt behaviour it had before.
 */
import { rename } from 'node:fs/promises'

type Rename = (from: string, to: string) => Promise<void>

/** Windows codes that mean "someone has it open", not "this can never work". */
const SHARING_VIOLATIONS = new Set(['EPERM', 'EACCES', 'EBUSY'])

/** ~300ms of total patience: long enough for a scanner pass, short enough not to stall a turn. */
const WINDOWS_RETRY_DELAYS_MS = [20, 40, 80, 160]

export interface RenameDeps {
  /** Injected in tests; the real `fs.rename` otherwise. */
  rename?: Rename
  platform?: NodeJS.Platform
  /** Retry backoff; `[]` disables it (POSIX, and tests). */
  delaysMs?: number[]
}

export async function renameWithRetry(
  from: string,
  to: string,
  deps: RenameDeps = {},
): Promise<void> {
  const attemptRename = deps.rename ?? rename
  const platform = deps.platform ?? process.platform
  const delays = platform === 'win32' ? (deps.delaysMs ?? WINDOWS_RETRY_DELAYS_MS) : []
  for (let attempt = 0; ; attempt += 1) {
    try {
      await attemptRename(from, to)
      return
    } catch (err) {
      const delay = delays[attempt]
      const code = (err as NodeJS.ErrnoException | null)?.code
      // ENOENT (a racing claimer took it) and a missing target are decisions,
      // not delays: only a sharing violation earns another attempt.
      if (delay === undefined || !code || !SHARING_VIOLATIONS.has(code)) throw err
      await sleep(delay)
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => {
    // Deliberately not unref'd: the process must not exit between the tmp write
    // and the rename that publishes it.
    setTimeout(done, ms)
  })
}
