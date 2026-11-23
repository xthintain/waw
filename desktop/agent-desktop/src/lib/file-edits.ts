import type { FileChange } from '../types'

/**
 * The run's edit tally, in the shapes this shell needs to draw it.
 *
 * The host sends it structured (`files` on the meta block). Transcripts written
 * before that field existed carry only the CLI's text list, so the same rows
 * are recovered from the note — one parser, used by live events and replay,
 * keeps a reloaded conversation identical to the one that just ran.
 */

const HEADER = /^改动文件[：:]/

/**
 * Read `改动文件：` + `  path  +N -M` rows back into structured changes.
 *
 * Returns null for anything that is not a tally, so ordinary meta notes still
 * reach the transcript as text. Paths may contain spaces (shell heredocs);
 * the counts are the last two tokens, which is what the host writes.
 */
export function parseEditNote(text: string): FileChange[] | null {
  const lines = text.split(/\r?\n/)
  if (!HEADER.test(lines[0]?.trim() ?? '')) return null
  const changes: FileChange[] = []
  for (const line of lines.slice(1)) {
    if (!line.trim()) continue
    const counted = line.match(/^\s+(.+?)\s+\+(\d+)\s+-(\d+)\s*$/)
    if (counted) {
      changes.push({ path: counted[1]!, added: Number(counted[2]), removed: Number(counted[3]) })
      continue
    }
    // A row with no counts: the host wrote the file but could not measure it
    // (remote workspace / shell redirect). Path-only, not "+0 -0".
    const bare = line.match(/^\s+(.+?)\s*$/)
    if (bare) changes.push({ path: bare[1]!, added: 0, removed: 0, unknown: true })
  }
  return changes.length > 0 ? changes : null
}

/**
 * Discard devices and kernel pseudo-files.
 *
 * `cmd > /dev/null 2>&1` is how a read-only command silences output; it is not
 * a file edit. Older hosts counted every redirect target, so their transcripts
 * carry `/dev/null +0 -0` rows — drop them wherever the tally is assembled.
 */
const NON_FILE_PATH =
  /^(?:\/dev\/(?:null|zero|full|random|urandom|stdin|stdout|stderr|tty|console|fd(?:\/.*)?|pts\/.*)|\/proc\/.*|\/sys\/.*)$/i

/**
 * The snapshot folds a very long list into one informational row. It is not a
 * file and must not be drawn or counted as one.
 */
const FOLD_MARKER = /^…其余(?:\s*\d+\s*个文件未逐条列出|改动未逐条列出)$/

export function isRealFileChange(path: string): boolean {
  const normalized = path.replace(/\\/g, '/')
  if (NON_FILE_PATH.test(normalized)) return false
  if (FOLD_MARKER.test(normalized)) return false
  const base = normalized.slice(normalized.lastIndexOf('/') + 1)
  return !/^(?:nul|con|prn|aux|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(base)
}

export function realFileChanges(changes: FileChange[]): FileChange[] {
  return changes.filter((change) => isRealFileChange(change.path))
}

/** Merge rows by path, summing deltas; insertion order is preserved. */
export function mergeChanges(
  current: FileChange[] | undefined,
  incoming: FileChange[],
): FileChange[] {
  const merged = realFileChanges(current ?? [])
  for (const change of realFileChanges(incoming)) {
    const index = merged.findIndex((row) => row.path === change.path)
    if (index < 0) {
      merged.push({ ...change })
      continue
    }
    const prev = merged[index]!
    const unknown = Boolean(prev.unknown || change.unknown)
    merged[index] = {
      path: prev.path,
      added: unknown ? 0 : prev.added + change.added,
      removed: unknown ? 0 : prev.removed + change.removed,
      ...(unknown ? { unknown: true } : {}),
    }
  }
  return merged
}

export type FileChangeTotals = {
  files: number
  added: number
  removed: number
  /** Rows whose delta is unknown; the sums above cover only the known ones. */
  unknownFiles: number
}

export function changeTotals(changes: FileChange[]): FileChangeTotals {
  return changes.reduce(
    (total, change) =>
      change.unknown
        ? { ...total, files: total.files + 1, unknownFiles: total.unknownFiles + 1 }
        : {
            ...total,
            files: total.files + 1,
            added: total.added + change.added,
            removed: total.removed + change.removed,
          },
    { files: 0, added: 0, removed: 0, unknownFiles: 0 },
  )
}

/** Split `a/b/c.ts` into the directory (dimmed) and the file name. */
export function splitPath(path: string): { dir: string; name: string } {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  if (cut < 0) return { dir: '', name: path }
  return { dir: path.slice(0, cut + 1), name: path.slice(cut + 1) }
}

/**
 * Bar widths for one file, as fractions of the run's largest change (0..1).
 *
 * GitHub's diff-stat bars scale every row against the same maximum, so a
 * 200-line file and a 2-line file are comparable at a glance; `added` and
 * `removed` split that row's own width.
 */
export function changeBar(change: FileChange, max: number): { added: number; removed: number } {
  const total = change.added + change.removed
  if (total <= 0 || max <= 0) return { added: 0, removed: 0 }
  const width = Math.max(0.08, total / max)
  return {
    added: (change.added / total) * width,
    removed: (change.removed / total) * width,
  }
}
