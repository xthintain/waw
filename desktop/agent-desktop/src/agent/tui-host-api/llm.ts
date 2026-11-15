// TUI host API — model endpoints, provider snapshot and per-session reasoning.
import type { TuiApplyLlmPatch, TuiLlmSnapshot } from '../tui-types'
import { getTuiHostBase, post } from '../tui-host-transport'

/** Resolved per call: the shell may move the port after the first probe. */
const base = (): string => getTuiHostBase()

/**
 * Set the effort for one conversation.
 *
 * The host keeps an effort PER session; sending no id would land on whichever
 * conversation the host last touched, so the caller's id travels with it.
 */
export async function tuiSetReasoning(effort: string, sessionId?: string): Promise<boolean> {
  const r = await post('/reasoning', { effort, ...(sessionId ? { sessionId } : {}) })
  return r.ok
}
export async function tuiProbeModels(body: {
  baseUrl: string
  apiKey?: string
  wireFormat?: string
  authStrategy?: string
}): Promise<{
  ok: boolean
  models: Array<{ id: string; ownedBy?: string }>
  endpoint?: string
  error?: string
}> {
  try {
    const data = await post<{
      ok: boolean
      models?: Array<{ id: string; ownedBy?: string }>
      endpoint?: string
      error?: string
    }>('/llm/probe-models', body)
    return {
      ok: data.ok,
      models: data.models ?? [],
      endpoint: data.endpoint,
      error: data.error ?? data.message,
    }
  } catch (err) {
    return { ok: false, models: [], error: err instanceof Error ? err.message : '本机 host 未响应' }
  }
}

export async function tuiFetchLlm(): Promise<TuiLlmSnapshot | null> {
  try {
    const res = await fetch(`${base()}/llm`)
    if (!res.ok) return null
    return (await res.json()) as TuiLlmSnapshot
  } catch {
    return null
  }
}

export async function tuiApplyLlm(
  patch: TuiApplyLlmPatch,
): Promise<{ ok: boolean; reason?: string }> {
  const r = await post('/llm', patch)
  return { ok: r.ok, reason: r.message }
}
