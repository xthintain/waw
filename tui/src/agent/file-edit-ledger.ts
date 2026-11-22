// Run-scoped ledger of files the agent wrote. Populated by the tool executor;
// formatted by the runner and emitted as a meta block immediately before the
// final assistant note (the three-part end-of-turn summary).
import { existsSync, readFileSync, statSync } from 'node:fs'
import { relative, resolve } from 'node:path'

export interface FileEditDelta {
  /** Display path (relative to workspace when possible). */
  path: string
  added: number
  removed: number
  /**
   * The file was written but the line delta is unknowable here: a remote
   * workspace's files are not on this machine, and a shell redirect writes
   * content this process never sees. The row must not read as +0 -0.
   */
  unknown?: boolean
  /** Last time this run wrote the file; parallel conflict checks use it. */
  updatedAt?: number
}

export class FileEditLedger {
  private readonly byPath = new Map<string, FileEditDelta>()

  /** Merge a delta for one path (absolute or relative display key). */
  record(displayPath: string, added: number, removed: number): void {
    const key = displayPath.replace(/\\/g, '/')
    const prev = this.byPath.get(key)
    if (!prev) {
      this.byPath.set(key, { path: key, added, removed, updatedAt: Date.now() })
      return
    }
    prev.added += added
    prev.removed += removed
    prev.updatedAt = Date.now()
  }

  /**
   * Remember that a path was written, without claiming a line delta.
   *
   * Once a path is unknown the run's total for it stays unknown: a later
   * counted edit cannot recover the lines the earlier one wrote.
   */
  recordUnknown(displayPath: string): void {
    const key = displayPath.replace(/\\/g, '/')
    const prev = this.byPath.get(key)
    if (!prev) {
      this.byPath.set(key, {
        path: key,
        added: 0,
        removed: 0,
        unknown: true,
        updatedAt: Date.now(),
      })
      return
    }
    prev.unknown = true
    prev.updatedAt = Date.now()
  }

  /** Record before→after line counts for a full-file rewrite. */
  recordLineRewrite(displayPath: string, beforeLines: number, afterLines: number): void {
    const added = Math.max(0, afterLines - beforeLines)
    const removed = Math.max(0, beforeLines - afterLines)
    // A rewrite that keeps the same length still changed content: show ±0 so the
    // path appears in the ledger (otherwise silent full-file swaps vanish).
    if (added === 0 && removed === 0 && beforeLines === afterLines && afterLines > 0) {
      this.record(displayPath, 0, 0)
      return
    }
    this.record(displayPath, added, removed)
  }

  /**
   * Replace rows with what a workspace snapshot measured.
   *
   * The snapshot sees every file the run changed, no matter how it changed —
   * a shell command, a script the model wrote, a formatter. Its rows therefore
   * supersede the per-call guesses for the same paths, and its counts replace
   * an `unknown` that a redirect scan could not resolve. Rows outside the
   * snapshot's reach (another host, a path outside the workspace) stay as the
   * per-call pass recorded them.
   */
  applySnapshot(rows: readonly FileEditDelta[]): void {
    for (const row of rows) {
      const key = row.path.replace(/\\/g, '/')
      this.byPath.set(key, {
        path: key,
        added: row.added,
        removed: row.removed,
        ...(row.unknown ? { unknown: true } : {}),
        updatedAt: Date.now(),
      })
    }
  }

  isEmpty(): boolean {
    return this.byPath.size === 0
  }

  entries(): FileEditDelta[] {
    return [...this.byPath.values()].sort((a, b) => a.path.localeCompare(b.path))
  }

  /**
   * One meta block body. Returns null when nothing was written this run.
   * Format:
   *   改动文件：
   *     src/a.ts  +12 -3
   *     src/b.ts  +5 -0
   *     remote/c.txt          ← written, delta unknown
   */
  formatMeta(): string | null {
    const rows = this.entries()
    if (rows.length === 0) return null
    const lines = ['改动文件：']
    for (const r of rows) {
      lines.push(r.unknown ? `  ${r.path}` : `  ${r.path}  +${r.added} -${r.removed}`)
    }
    return lines.join('\n')
  }

  clear(): void {
    this.byPath.clear()
  }
}

/** Count lines in a UTF-8 text file; 0 if missing / empty / unreadable. */
export function countFileLines(absPath: string): number {
  try {
    if (!existsSync(absPath)) return 0
    const st = statSync(absPath)
    if (!st.isFile()) return 0
    const text = readFileSync(absPath, 'utf8')
    if (text.length === 0) return 0
    return text.split(/\r?\n/).length
  } catch {
    return 0
  }
}

/** Count +/- content lines in a unified / apply_patch diff (headers ignored). */
export function countPatchLineDelta(patch: string): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const line of patch.split(/\r?\n/)) {
    if (
      line.startsWith('+++') ||
      line.startsWith('---') ||
      line.startsWith('@@') ||
      line.startsWith('diff ') ||
      line.startsWith('***')
    ) {
      continue
    }
    if (line.startsWith('+')) added += 1
    else if (line.startsWith('-')) removed += 1
  }
  return { added, removed }
}

/** Prefer a workspace-relative display path. */
export function displayPathFor(workspaceRoot: string, absOrRel: string): string {
  const abs =
    absOrRel.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(absOrRel)
      ? absOrRel
      : resolve(workspaceRoot, absOrRel)
  const rel = relative(workspaceRoot, abs)
  if (!rel || rel.startsWith('..')) return absOrRel.replace(/\\/g, '/')
  return rel.replace(/\\/g, '/') || absOrRel.replace(/\\/g, '/')
}
