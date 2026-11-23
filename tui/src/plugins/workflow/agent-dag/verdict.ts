/**
 * The only shape AgentDag insists on: a JSON object whose `ok` is boolean.
 *
 * Everything else in the object is preserved, because the caller owns the
 * verdict's vocabulary (`summary`, `files`, `tests`, `reason`, …). Parsing
 * tolerantly is the same rule the design verifier uses: a model that wraps the
 * object in prose still gets read, while a missing verdict is a failure rather
 * than an optimistic pass.
 */
export type AgentVerdict = { ok: boolean; [key: string]: unknown }

function rawText(raw: unknown): string {
  if (typeof raw === 'string') return raw
  if (raw && typeof raw === 'object' && 'text' in raw) {
    return String((raw as { text?: unknown }).text ?? '')
  }
  return ''
}

export function parseAgentVerdict(raw: unknown): AgentVerdict | null {
  const trimmed = rawText(raw).trim()
  if (!trimmed) return null
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const parsed = JSON.parse(trimmed.slice(start, end + 1)) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const record = parsed as Record<string, unknown>
    if (typeof record.ok !== 'boolean') return null
    return record as AgentVerdict
  } catch {
    return null
  }
}

export function verdictReason(verdict: AgentVerdict | null): string | undefined {
  if (!verdict) return undefined
  const reason = verdict.reason
  return typeof reason === 'string' && reason.trim() ? reason.trim() : undefined
}
