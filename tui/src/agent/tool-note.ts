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
  // `description` is the human line, not the thing acted on — `toolIntent` owns it.
  for (const [key, v] of Object.entries(rec)) {
    if (key === 'description') continue
    if (typeof v === 'string' && v.length <= MAX_NOTE * 2) {
      const note = condense(v)
      if (note) return note
    }
  }
  return undefined
}

/**
 * The model's one-line account of this call (`args.description`), when it sent one.
 *
 * Kept off `toolNote` on purpose: the note is the command or path, and folding
 * the description into it is how the desktop card lost the sentence and showed
 * only the raw command.
 */
export function toolIntent(args: unknown): string | undefined {
  if (!args || typeof args !== 'object') return undefined
  const raw = (args as Record<string, unknown>).description
  if (typeof raw !== 'string') return undefined
  return condense(raw)
}

/** Shown to the user and returned as the tool result when the model omitted description. */
export const MISSING_CALL_DESCRIPTION =
  '缺少 description。每次工具调用必须带 description（一句话说明这次调用要做什么）。请补上 description 后重试。'

const CALL_DESCRIPTION_PARAM = {
  type: 'string',
  description: '必填。一句话说明这次调用要做什么，展示给用户。',
}

/** Advertise `description` as a required argument so the model has to write one. */
export function withCallDescription<
  T extends { properties?: Record<string, unknown>; required?: string[] },
>(schema: T): T {
  const properties = {
    ...(schema.properties ?? {}),
    description: schema.properties?.description ?? CALL_DESCRIPTION_PARAM,
  }
  const required = [...new Set([...(schema.required ?? []), 'description'])]
  return { ...schema, properties, required }
}
