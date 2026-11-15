// TUI host API — workflow templates and runs.
import type { TuiWorkflowRun, TuiWorkflowTemplate } from '../tui-types'
import { getTuiHostBase, post } from '../tui-host-transport'

/** Resolved per call: the shell may move the port after the first probe. */
const base = (): string => getTuiHostBase()

export async function tuiFetchWorkflowTemplates(): Promise<TuiWorkflowTemplate[] | null> {
  try {
    const res = await fetch(`${base()}/workflow/templates`)
    if (!res.ok) return null
    const data = (await res.json()) as { ok?: boolean; templates?: unknown }
    if (!data.ok || !Array.isArray(data.templates)) return null
    return data.templates as TuiWorkflowTemplate[]
  } catch {
    return null
  }
}

export async function tuiSaveWorkflowTemplate(input: {
  name: string
  description?: string
  prompt: Record<string, unknown>
}): Promise<{ ok: boolean; template?: TuiWorkflowTemplate; message?: string }> {
  const r = await post<{ template?: TuiWorkflowTemplate }>('/workflow/templates', input)
  return { ok: r.ok, template: r.template, message: r.message }
}

/** Runs live in host memory, so `null` means "host unreachable / module off". */
export async function tuiFetchWorkflowRuns(sessionId?: string): Promise<TuiWorkflowRun[] | null> {
  const query = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ''
  try {
    const res = await fetch(`${base()}/workflow/runs${query}`)
    if (!res.ok) return null
    const data = (await res.json()) as { ok?: boolean; runs?: unknown }
    if (!data.ok || !Array.isArray(data.runs)) return null
    return data.runs as TuiWorkflowRun[]
  } catch {
    return null
  }
}

export async function tuiStartWorkflowRun(input: {
  templateId?: string
  prompt?: Record<string, unknown>
  sessionId?: string
  /** Shown in the task panel and in the wake message. */
  label?: string
  /** Literal input slots (`<nodeId>.<field>`, e.g. `1.text`) for a template. */
  fills?: Record<string, unknown>
  /** Per-run overrides merged over the template's resources. */
  resources?: Record<string, unknown>
}): Promise<{ ok: boolean; run?: TuiWorkflowRun; message?: string }> {
  const r = await post<{ run?: TuiWorkflowRun }>('/workflow/run', input)
  return { ok: r.ok, run: r.run, message: r.message }
}

export async function tuiCancelWorkflowRun(
  runId: string,
): Promise<{ ok: boolean; message?: string }> {
  const r = await post('/workflow/runs/cancel', { runId })
  return { ok: r.ok, message: r.message }
}
