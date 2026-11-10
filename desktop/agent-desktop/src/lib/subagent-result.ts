/**
 * What a `cmd::subagent` call actually did, read from its tool result.
 *
 * The tool answers in JSON (`{ count, results }`, or a background/status
 * envelope). The generic tool row would show that object as a wall of text;
 * this parser turns it into the few facts a card can draw: how many children,
 * which finished, and the first line of each answer.
 *
 * The result is truncated by the transport (4 000 chars), so a large run can
 * arrive as broken JSON. That is not an error to report: the card falls back to
 * the raw text and says so.
 */

export type SubagentChild = {
  id: string
  ok: boolean
  text?: string
  error?: string
}

export type SubagentReport =
  /** Foreground dispatch: every child has settled. */
  | { kind: 'finished'; count: number; children: SubagentChild[] }
  /** `background: true`: only a run id came back. */
  | { kind: 'background'; runId: string; count: number }
  /** `action: status|wait` on a background run. */
  | { kind: 'status'; runId: string; status: string; children: SubagentChild[] }
  /** Not JSON we recognise (a text error, a truncated payload, an older host). */
  | { kind: 'raw' }

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null
}

function childrenOf(raw: unknown): SubagentChild[] {
  if (!Array.isArray(raw)) return []
  const out: SubagentChild[] = []
  for (const item of raw) {
    const rec = asRecord(item)
    if (!rec) continue
    const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `sub-${out.length + 1}`
    out.push({
      id,
      ok: rec.ok === true,
      ...(typeof rec.text === 'string' && rec.text ? { text: rec.text } : {}),
      ...(typeof rec.error === 'string' && rec.error ? { error: rec.error } : {}),
    })
  }
  return out
}

export function parseSubagentResult(result: string): SubagentReport {
  const text = result.trim()
  if (!text) return { kind: 'raw' }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { kind: 'raw' }
  }
  const rec = asRecord(parsed)
  if (!rec) return { kind: 'raw' }

  if (rec.submitted === true && typeof rec.runId === 'string') {
    return {
      kind: 'background',
      runId: rec.runId,
      count: typeof rec.count === 'number' ? rec.count : 0,
    }
  }

  if (typeof rec.runId === 'string' && typeof rec.status === 'string') {
    return {
      kind: 'status',
      runId: rec.runId,
      status: rec.status,
      children: childrenOf(rec.results),
    }
  }

  if (Array.isArray(rec.results)) {
    const children = childrenOf(rec.results)
    return {
      kind: 'finished',
      count: typeof rec.count === 'number' ? rec.count : children.length,
      children,
    }
  }

  return { kind: 'raw' }
}

/** One line of a child's answer: its first non-empty line, bounded. */
export function firstLine(text: string | undefined, max = 120): string {
  const line =
    (text ?? '')
      .split('\n')
      .find((part) => part.trim())
      ?.trim() ?? ''
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}
