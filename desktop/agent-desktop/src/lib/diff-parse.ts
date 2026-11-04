/**
 * Parse a patch into something a pane can draw.
 *
 * Two dialects reach this module: the unified diff the web agent's own tools
 * emit, and the `*** Add/Update/Delete File:` dialect most coding models are
 * trained to write. Neither is guaranteed to be well formed — the model wrote
 * it — so the parser is lenient by design: a line it cannot place becomes
 * context rather than an error, and only a patch with no recognizable file
 * header at all yields zero files (the caller then shows the raw text).
 *
 * Purely presentational: no file is touched, nothing is executed.
 */

export type DiffLineKind = 'add' | 'del' | 'ctx' | 'note'

export type DiffLine = {
  kind: DiffLineKind
  text: string
  oldNo: number | null
  newNo: number | null
}

export type DiffHunk = {
  header: string
  /** The hunk carried explicit line numbers (a Codex `@@` does not). */
  numbered: boolean
  lines: DiffLine[]
}

export type DiffFileStatus = 'added' | 'updated' | 'deleted' | 'renamed'

export type DiffFile = {
  path: string
  oldPath?: string
  status: DiffFileStatus
  binary: boolean
  added: number
  removed: number
  hunks: DiffHunk[]
}

export type ParsedPatch = {
  files: DiffFile[]
  added: number
  removed: number
  /** Lines handed to the renderer (hunks only, capped). */
  lineCount: number
  /** Some hunk lines were not kept because of the render cap. */
  truncated: boolean
}

/**
 * A patch is already capped at 64 KiB by the host, but a pathological input
 * (60k one-character lines) would still build a 60k-node DOM. Drawn lines are
 * capped; the +/- statistics still count every line.
 */
export const MAX_RENDER_LINES = 4000

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/

export function parsePatch(input: string): ParsedPatch {
  const text = (input.charCodeAt(0) === 0xfeff ? input.slice(1) : input).replace(/\r\n/g, '\n')
  const lines = text.split('\n')
  const files: DiffFile[] = []
  let file: DiffFile | null = null
  let hunk: DiffHunk | null = null
  let oldNo: number | null = null
  let newNo: number | null = null
  let pendingOld: string | null = null
  let lineCount = 0
  let truncated = false

  const open = (path: string, status: DiffFileStatus, oldPath?: string): DiffFile => {
    const next: DiffFile = {
      path,
      ...(oldPath ? { oldPath } : {}),
      status,
      binary: false,
      added: 0,
      removed: 0,
      hunks: [],
    }
    files.push(next)
    hunk = null
    return next
  }

  const push = (kind: DiffLineKind, value: string): void => {
    if (!file || !hunk) return
    if (lineCount >= MAX_RENDER_LINES) {
      truncated = true
    } else {
      hunk.lines.push({ kind, text: value, oldNo, newNo })
      lineCount += 1
    }
    if (kind === 'add') {
      file.added += 1
      if (newNo !== null) newNo += 1
    } else if (kind === 'del') {
      file.removed += 1
      if (oldNo !== null) oldNo += 1
    } else if (kind === 'ctx') {
      if (oldNo !== null) oldNo += 1
      if (newNo !== null) newNo += 1
    }
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? ''

    // A `--- ` inside a hunk can be a deleted line whose content starts with
    // `--`; only the pair `--- ` followed by `+++ ` opens a new file.
    const nextLine = lines[i + 1] ?? ''
    if (line.startsWith('--- ') && nextLine.startsWith('+++ ')) {
      pendingOld = pathOf(line.slice(4))
      hunk = null
      continue
    }
    if (line.startsWith('+++ ') && pendingOld !== null) {
      const oldPath = pendingOld
      const path = pathOf(line.slice(4))
      if (path === '/dev/null') {
        // Deleted: the new side is empty, so the old path is the one to show.
        file = open(oldPath, 'deleted')
      } else if (oldPath === '/dev/null') {
        file = open(path, 'added')
      } else if (oldPath === path) {
        file = open(path, 'updated')
      } else {
        file = open(path, 'updated', oldPath)
      }
      pendingOld = null
      oldNo = null
      newNo = null
      continue
    }
    if (line.startsWith('diff --git ')) {
      pendingOld = null
      hunk = null
      file = null
      continue
    }
    if (line.startsWith('*** Begin Patch') || line.startsWith('*** End Patch')) continue
    if (line.startsWith('*** Add File: ')) {
      file = open(line.slice('*** Add File: '.length).trim(), 'added')
      oldNo = null
      newNo = 1
      continue
    }
    if (line.startsWith('*** Update File: ')) {
      file = open(line.slice('*** Update File: '.length).trim(), 'updated')
      oldNo = null
      newNo = null
      continue
    }
    if (line.startsWith('*** Delete File: ')) {
      file = open(line.slice('*** Delete File: '.length).trim(), 'deleted')
      oldNo = null
      newNo = null
      continue
    }
    if (line.startsWith('*** Move to: ')) {
      if (file) {
        file.oldPath = file.path
        file.path = line.slice('*** Move to: '.length).trim()
        file.status = 'renamed'
      }
      continue
    }
    if (/^(Binary files .* differ|GIT binary patch)$/.test(line.trim())) {
      if (file) file.binary = true
      continue
    }

    const span = HUNK_HEADER.exec(line)
    if (span) {
      if (!file) file = open('(unknown)', 'updated')
      hunk = { header: line, numbered: true, lines: [] }
      file.hunks.push(hunk)
      oldNo = Number(span[1])
      newNo = Number(span[2])
      continue
    }
    // Codex hunk marker: no numbers at all.
    if (/^@@(\s.*)?$/.test(line) || line === '@@') {
      if (!file) continue
      hunk = { header: line, numbered: false, lines: [] }
      file.hunks.push(hunk)
      oldNo = null
      newNo = null
      continue
    }

    if (!file) continue
    if (!hunk) {
      // Body of `*** Add File:` before any `@@`: every line is an insertion.
      if (line.startsWith('+') || (file.status === 'added' && line.trim() !== '')) {
        hunk = { header: '', numbered: false, lines: [] }
        file.hunks.push(hunk)
      } else {
        continue
      }
    }
    if (line.startsWith('\\')) {
      push('note', line.slice(1).trim())
      continue
    }
    if (line.startsWith('+')) push('add', line.slice(1))
    else if (line.startsWith('-')) push('del', line.slice(1))
    else if (line.startsWith(' ')) push('ctx', line.slice(1))
    else if (line === '') push('ctx', '')
    else push('ctx', line)
  }

  const added = files.reduce((sum, item) => sum + item.added, 0)
  const removed = files.reduce((sum, item) => sum + item.removed, 0)
  return { files, added, removed, lineCount, truncated }
}

/** `a/src/x.ts` → `src/x.ts`; `b/x` likewise; `/dev/null` stays as-is. */
function pathOf(raw: string): string {
  const trimmed = raw.split('\t')[0]?.trim() ?? ''
  if (trimmed === '/dev/null') return trimmed
  return trimmed.replace(/^[ab]\//, '')
}
