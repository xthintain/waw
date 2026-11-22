/**
 * A line diff for the node-tree drawer.
 *
 * The host reports per-path counts between two nodes but not the patch text,
 * so the drawer reads both versions and compares them here. That keeps the
 * host contract small; the cost is this pure function, which is tested on its
 * own. Huge files are refused rather than frozen: the drawer says the file is
 * too large and the counts from the host still explain the change.
 */

export type DiffLineKind = 'add' | 'delete' | 'context' | 'hunk' | 'note'

export type DiffLine = {
  kind: DiffLineKind
  text: string
}

export type LineDiffResult = {
  lines: DiffLine[]
  /** False when the input exceeded the comparison budget. */
  complete: boolean
}

const MAX_SIDE_LINES = 800
const MAX_OUTPUT_LINES = 700

function splitLines(text: string): string[] {
  if (!text) return []
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  // A trailing newline is a terminator, not an empty last line.
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

function hunkHeader(beforeCount: number, afterCount: number): DiffLine {
  return { kind: 'hunk', text: `@@ ${beforeCount} 行 → ${afterCount} 行 @@` }
}

/**
 * A classic LCS table. Both files are capped first; a single changed line in
 * a 5000-line file does not justify a 25-million-cell table.
 */
export function diffLines(before: string, after: string): LineDiffResult {
  const a = splitLines(before)
  const b = splitLines(after)
  if (a.length > MAX_SIDE_LINES || b.length > MAX_SIDE_LINES) {
    return {
      lines: [
        {
          kind: 'note',
          text: `文件超过 ${MAX_SIDE_LINES} 行，未逐行对比`,
        },
      ],
      complete: false,
    }
  }

  const width = b.length + 1
  const table = new Uint32Array((a.length + 1) * width)
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      const at = i * width + j
      table[at] =
        a[i] === b[j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
    }
  }

  const lines: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      lines.push({ kind: 'context', text: a[i] })
      i += 1
      j += 1
    } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
      lines.push({ kind: 'delete', text: a[i] })
      i += 1
    } else {
      lines.push({ kind: 'add', text: b[j] })
      j += 1
    }
  }
  while (i < a.length) {
    lines.push({ kind: 'delete', text: a[i] })
    i += 1
  }
  while (j < b.length) {
    lines.push({ kind: 'add', text: b[j] })
    j += 1
  }

  const changed = lines.some((line) => line.kind !== 'context')
  if (!changed) return { lines: [], complete: true }

  // Trim the long unchanged head and tail; the drawer is a preview, not a
  // full-file reader. Three lines of context is the usual hunk convention.
  const first = lines.findIndex((line) => line.kind !== 'context')
  let last = lines.length - 1
  while (last > first && lines[last].kind === 'context') last -= 1
  const start = Math.max(0, first - 3)
  const end = Math.min(lines.length, last + 4)
  const window = lines.slice(start, end)

  const output: DiffLine[] = [hunkHeader(a.length, b.length)]
  let count = output.length
  for (const line of window) {
    if (count >= MAX_OUTPUT_LINES) {
      output.push({ kind: 'note', text: '对比过长，只显示开头部分' })
      break
    }
    output.push(line)
    count += 1
  }
  if (start > 0) output.splice(1, 0, { kind: 'note', text: '…' })
  if (end < lines.length) output.push({ kind: 'note', text: '…' })
  return { lines: output, complete: true }
}
