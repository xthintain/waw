/**
 * What one patch changed, per file.
 *
 * The executor used to read a patch as a single path plus one total delta: a
 * multi-file patch was attributed to its first header, and a deletion — whose
 * line count is not in the patch — was reported as a change to whatever header
 * came first. The patch text itself knows which files it touches and how many
 * lines it adds or removes in each, so the apply tool reports that directly and
 * the ledger records it without guessing.
 *
 * Only a deletion stays unknown: the patch says which file goes away, not how
 * many lines it had. The workspace snapshot fills that in when it is available.
 */
import type { ToolFileEdit } from '../types.js'
import { looksLikeCodexPatch, parseCodexOps } from './apply-patch-text.js'

/** Codex `*** Add/Update/Delete File` sections. */
function codexEdits(patch: string): ToolFileEdit[] {
  const edits: ToolFileEdit[] = []
  for (const op of parseCodexOps(patch)) {
    const path = op.path.trim()
    if (!path) continue
    if (op.kind === 'delete') {
      edits.push({ path, added: 0, removed: 0, unknown: true })
      continue
    }
    let added = 0
    let removed = 0
    for (const line of op.lines) {
      if (line.startsWith('+++') || line.startsWith('---')) continue
      if (op.kind === 'add') {
        // The applier keeps `+` and context lines as the new file's content.
        if (line.startsWith('+') || line.startsWith(' ')) added += 1
        continue
      }
      if (line.startsWith('+')) added += 1
      else if (line.startsWith('-')) removed += 1
    }
    if (added === 0 && removed === 0 && op.kind === 'update') continue
    edits.push({ path, added, removed })
  }
  return edits
}

/** `--- a/x` / `+++ b/x` → `x`; `/dev/null` means the side does not exist. */
function diffPath(raw: string): string | null {
  const value = raw.trim().split('\t')[0]?.trim() ?? ''
  if (!value || value === '/dev/null') return null
  if (value.startsWith('"') && value.endsWith('"')) return value.slice(1, -1)
  if (value.startsWith('a/') || value.startsWith('b/')) return value.slice(2)
  return value
}

/** `diff --git a/x b/y` → the two sides (quoted paths with spaces included). */
function gitHeaderPaths(line: string): { a: string | null; b: string | null } {
  const rest = line.slice('diff --git '.length).trim()
  const quoted = /^"(.+)" "(.+)"$/.exec(rest)
  if (quoted) return { a: diffPath(quoted[1] ?? ''), b: diffPath(quoted[2] ?? '') }
  const idx = rest.indexOf(' b/')
  if (idx < 0) return { a: null, b: null }
  return { a: diffPath(rest.slice(0, idx)), b: diffPath(rest.slice(idx + 1)) }
}

/** `@@ -1,3 +1,4 @@` — the counts are what make hunk lines unambiguous. */
const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

/** Standard unified diff (`diff --git` or bare `---`/`+++` hunks). */
function unifiedEdits(patch: string): ToolFileEdit[] {
  const lines = patch.split(/\r?\n/)
  const byPath = new Map<string, ToolFileEdit>()
  let current: ToolFileEdit | null = null
  let oldLeft = 0
  let newLeft = 0
  let inHunk = false

  const rowAt = (path: string): ToolFileEdit => {
    const existing = byPath.get(path)
    if (existing) return existing
    const row: ToolFileEdit = { path, added: 0, removed: 0 }
    byPath.set(path, row)
    return row
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? ''
    // Inside a hunk the header line counts from `@@` say exactly how many lines
    // belong to it, so a content line that happens to begin with `---` or `+++`
    // is a counted line, not the next file's header. `\ No newline …` is a
    // marker, not a line.
    if (inHunk) {
      if (line.startsWith('\\')) continue
      if (oldLeft > 0 || newLeft > 0) {
        if (line.startsWith('+')) {
          if (current) current.added += 1
          newLeft -= 1
        } else if (line.startsWith('-')) {
          if (current) current.removed += 1
          oldLeft -= 1
        } else {
          oldLeft -= 1
          newLeft -= 1
        }
        continue
      }
      inHunk = false
    }
    if (line.startsWith('diff --git ')) {
      const { a, b } = gitHeaderPaths(line)
      const path = b ?? a
      current = path ? rowAt(path) : null
      continue
    }
    if (line.startsWith('@@')) {
      const match = HUNK_HEADER.exec(line)
      if (match) {
        oldLeft = match[2] === undefined ? 1 : Number(match[2])
        newLeft = match[4] === undefined ? 1 : Number(match[4])
        inHunk = true
      }
      continue
    }
    if (line.startsWith('--- ') && (lines[i + 1] ?? '').startsWith('+++ ')) {
      const minus = diffPath(line.slice(4))
      const plus = diffPath((lines[i + 1] ?? '').slice(4))
      const path = plus ?? minus
      current = path ? rowAt(path) : null
      i += 1
      continue
    }
    if (!current) continue
    if (line.startsWith('+')) current.added += 1
    else if (line.startsWith('-')) current.removed += 1
  }

  return [...byPath.values()].filter((edit) => edit.added > 0 || edit.removed > 0)
}

/** Every file a patch touches, with its own line delta. */
export function parsePatchFileEdits(patch: string): ToolFileEdit[] {
  if (!patch.trim()) return []
  return looksLikeCodexPatch(patch) ? codexEdits(patch) : unifiedEdits(patch)
}
