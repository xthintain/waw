/**
 * Pick the ONE argument a tool row should show under its header.
 *
 * A tool row says which tool ran, never what it was told to do — so
 * `shell::exec ✓ done` reports success the reader cannot evaluate. The fix is
 * not to dump the argument object: `fs::write_file` carries the whole file body,
 * which would swamp the row and the frame budget with it. One descriptive value,
 * collapsed to a single line and truncated, is what a reader scans for.
 */

/** Keys that say what a tool ACTED ON, most descriptive first. */
const DESCRIPTIVE = [
  'command',
  'path',
  'file_path',
  'pattern',
  'query',
  'url',
  'question',
  'prompt',
]

/** Longest note to draw. A row is ~100 columns and carries a prefix already. */
const MAX_NOTE = 120

/** Collapse to one line and bound the length, marking what was cut. */
function condense(value: string): string | undefined {
  const oneLine = value.replace(/\s+/g, ' ').trim()
  if (!oneLine) return undefined
  return oneLine.length > MAX_NOTE ? `${oneLine.slice(0, MAX_NOTE - 1)}…` : oneLine
}

/**
 * The note for `tool` given its arguments, or `undefined` when there is nothing
 * worth showing (an argument-less tool such as `misc::echo`).
 *
 * The tool name is part of the signature because the caller has it and a future
 * per-tool override belongs here; the key heuristic is deliberately uniform
 * today, so it is not consulted yet.
 */
export function toolNote(_tool: string, args: unknown): string | undefined {
  if (!args || typeof args !== 'object') return undefined
  const rec = args as Record<string, unknown>

  // The known descriptive keys first, in priority order — `command` before a
  // `cwd` that only says where it ran.
  for (const key of DESCRIPTIVE) {
    const v = rec[key]
    if (typeof v === 'string') {
      const note = condense(v)
      if (note) return note
    }
  }

  // An unknown tool: the first short string is the best guess available, but a
  // long one is more likely a payload (`content`, `body`) than a descriptor.
  for (const v of Object.values(rec)) {
    if (typeof v === 'string' && v.length <= MAX_NOTE * 2) {
      const note = condense(v)
      if (note) return note
    }
  }
  return undefined
}
