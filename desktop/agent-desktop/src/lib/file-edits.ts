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
    const match = line.match(/^\s+(.+?)\s+\+(\d+)\s+-(\d+)\s*$/)
    if (!match) continue
    changes.push({ path: match[1]!, added: Number(match[2]), removed: Number(match[3]) })
  }
  return changes.length > 0 ? changes : null
}

/** Merge rows by path, summing deltas; insertion order is preserved. */
export function mergeChanges(
  current: FileChange[] | undefined,
  incoming: FileChange[],
): FileChange[] {
  const merged = [...(current ?? [])]
  for (const change of incoming) {
    const index = merged.findIndex((row) => row.path === change.path)
    if (index < 0) {
      merged.push({ ...change })
      continue
    }
    const prev = merged[index]!
    merged[index] = {
      path: prev.path,
      added: prev.added + change.added,
      removed: prev.removed + change.removed,
    }
  }
  return merged
}

export type FileChangeTotals = {
  files: number
  added: number
  removed: number
}

export function changeTotals(changes: FileChange[]): FileChangeTotals {
  return changes.reduce(
    (total, change) => ({
      files: total.files + 1,
      added: total.added + change.added,
      removed: total.removed + change.removed,
    }),
    { files: 0, added: 0, removed: 0 },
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
