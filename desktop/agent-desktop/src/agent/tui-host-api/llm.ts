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

/**
 * The models the KERNEL's active provider offers, probed live.
 *
 * Not the desktop's own catalogue: that one lives in `meta.sqlite` behind
 * `/state` and can name a provider this host is not using. This answers what the
 * process would send a request to right now, which is what a diagnostics view (or
 * the Models panel's "what does this endpoint have" line) needs.
 *
 * `ok: false` is the probe failing, which is a different fact from an empty list.
 */
export async function tuiFetchProviderModels(): Promise<{
  ok: boolean
  models: string[]
  reason?: string
}> {
  try {
    const res = await fetch(`${base()}/llm/models`, {
      // The probe reaches the network; a wedged endpoint must not hang the panel.
      signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(30_000) : undefined,
    })
    if (!res.ok) return { ok: false, models: [], reason: `HTTP ${res.status}` }
    const data = (await res.json()) as { ok?: boolean; models?: unknown; reason?: string }
    return {
      ok: data.ok === true,
      models: Array.isArray(data.models)
        ? data.models.filter((m): m is string => typeof m === 'string')
        : [],
      ...(data.reason ? { reason: data.reason } : {}),
    }
  } catch (err) {
    return {
      ok: false,
      models: [],
      reason: err instanceof Error ? err.message : '本机 host 未响应',
    }
  }
}

/**
 * What the panel must SHOW: the runtime's own settings, not the constants a
 * client was built with.
 *
 * `leading` and `theme` are terminal rendering parameters — a desktop panel that
 * displayed them would present Ink's layout as an application setting.
 */
export async function tuiFetchPanelSettings(): Promise<{
  ok: boolean
  shell?: string
  leading?: string
  theme?: string
  autoCompact?: string
  threshold?: string
  message?: string
}> {
  try {
    const res = await fetch(`${base()}/panel-settings`)
    const data = (await res.json()) as Record<string, unknown>
    if (!res.ok) {
      return { ok: false, message: typeof data.message === 'string' ? data.message : 'unavailable' }
    }
    return {
      ok: true,
      ...(typeof data.shell === 'string' ? { shell: data.shell } : {}),
      ...(typeof data.leading === 'string' ? { leading: data.leading } : {}),
      ...(typeof data.theme === 'string' ? { theme: data.theme } : {}),
      ...(typeof data.autoCompact === 'string' ? { autoCompact: data.autoCompact } : {}),
      ...(typeof data.threshold === 'string' ? { threshold: data.threshold } : {}),
    }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : '本机 host 未响应' }
  }
}
