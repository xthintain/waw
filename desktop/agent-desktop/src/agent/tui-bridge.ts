/**
 * Browser client for the Node TUI host (HTTP + SSE on :5191, proxied as /tui-host).
 */
import type {
  TuiAgentEvent,
  TuiApplyLlmPatch,
  TuiLlmSnapshot,
  TuiModulesView,
  TuiProjectMeta,
  TuiServerRow,
  TuiSessionMeta,
  TuiStreamBlock,
  TuiToolEntry,
} from './tui-types'

const BASE =
  (import.meta.env.VITE_TUI_HOST_URL as string | undefined)?.replace(/\/+$/, '') || '/tui-host'

type Listener = {
  onEvent?: (event: TuiAgentEvent) => void
  onStatus?: (connected: boolean) => void
}

let source: EventSource | null = null
let connected = false
const listeners = new Set<Listener>()

function notifyStatus(next: boolean): void {
  if (connected === next) return
  connected = next
  for (const l of listeners) l.onStatus?.(next)
}

async function post<T extends Record<string, unknown> = { ok: boolean }>(
  path: string,
  body?: unknown,
): Promise<T & { ok: boolean; message?: string }> {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  try {
    const data = (await res.json()) as T & { ok?: boolean; message?: string }
    return { ...data, ok: data.ok ?? res.ok }
  } catch {
    return { ok: res.ok, message: res.statusText } as T & { ok: boolean; message?: string }
  }
}

export function getTuiHostBase(): string {
  return BASE
}

export function isTuiHostConnected(): boolean {
  return connected
}

export async function probeTuiHost(): Promise<boolean> {
  try {
    const res = await fetch(`${BASE}/health`, { method: 'GET' })
    if (!res.ok) return false
    const data = (await res.json()) as { ok?: boolean }
    return data.ok === true
  } catch {
    return false
  }
}

export function connectTuiHost(): boolean {
  if (typeof EventSource === 'undefined') return false
  if (source) {
    notifyStatus(source.readyState === EventSource.OPEN)
    return true
  }
  const es = new EventSource(`${BASE}/events`)
  source = es
  es.onopen = () => notifyStatus(true)
  es.onerror = () => notifyStatus(false)
  es.onmessage = (msg) => {
    try {
      const event = JSON.parse(msg.data) as TuiAgentEvent
      for (const l of listeners) l.onEvent?.(event)
    } catch {
      /* ignore malformed */
    }
  }
  return true
}

export function disconnectTuiHost(): void {
  source?.close()
  source = null
  notifyStatus(false)
}

export function subscribeTuiHost(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export async function tuiRun(prompt: string): Promise<{ ok: boolean; id?: string }> {
  const r = await post<{ ok: boolean; id?: string }>('/run', { prompt })
  return { ok: r.ok, id: typeof r.id === 'string' ? r.id : undefined }
}

export async function tuiQueue(text: string): Promise<boolean> {
  const r = await post('/queue', { text })
  return r.ok
}

export async function tuiRespond(id: string, answer: string): Promise<boolean> {
  const r = await post('/respond', { id, answer })
  return r.ok
}

export async function tuiCancel(): Promise<boolean> {
  const r = await post('/cancel')
  return r.ok
}

export async function tuiNewSession(): Promise<{ ok: boolean; id?: string }> {
  const r = await post<{ ok: boolean; id?: string }>('/new-session')
  return { ok: r.ok, id: typeof r.id === 'string' ? r.id : undefined }
}

export async function tuiCompact(): Promise<unknown> {
  const r = await post<{ ok: boolean; report?: unknown }>('/compact')
  return r.report ?? null
}

export async function tuiSetReasoning(effort: string): Promise<boolean> {
  const r = await post('/reasoning', { effort })
  return r.ok
}

export async function tuiFetchModules(): Promise<TuiModulesView | null> {
  try {
    const res = await fetch(`${BASE}/modules`)
    if (!res.ok) return null
    return (await res.json()) as TuiModulesView
  } catch {
    return null
  }
}

export async function tuiSetModule(id: string, enabled: boolean): Promise<boolean> {
  const r = await post('/modules', { id, enabled })
  return r.ok
}

export async function tuiFetchTools(): Promise<TuiToolEntry[]> {
  try {
    const res = await fetch(`${BASE}/tools`)
    if (!res.ok) return []
    const data = (await res.json()) as { tools?: TuiToolEntry[] }
    return data.tools ?? []
  } catch {
    return []
  }
}

export async function tuiFetchPlugins(): Promise<TuiServerRow[]> {
  try {
    const res = await fetch(`${BASE}/plugins`)
    if (!res.ok) return []
    const data = (await res.json()) as { servers?: TuiServerRow[] }
    return data.servers ?? []
  } catch {
    return []
  }
}

export async function tuiFetchSessions(): Promise<TuiSessionMeta[]> {
  try {
    const res = await fetch(`${BASE}/sessions`)
    if (!res.ok) return []
    const data = (await res.json()) as { sessions?: TuiSessionMeta[] }
    return data.sessions ?? []
  } catch {
    return []
  }
}

export async function tuiFetchProjects(): Promise<TuiProjectMeta[]> {
  try {
    const res = await fetch(`${BASE}/projects`)
    if (!res.ok) return []
    const data = (await res.json()) as { projects?: TuiProjectMeta[] }
    return data.projects ?? []
  } catch {
    return []
  }
}

export async function tuiUpsertProject(project: TuiProjectMeta): Promise<boolean> {
  const r = await post('/projects', project)
  return r.ok
}

export async function tuiPatchSessionMeta(
  id: string,
  patch: { projectId?: string; title?: string; pinned?: boolean; archived?: boolean },
): Promise<boolean> {
  const r = await post('/sessions/meta', { id, ...patch })
  return r.ok
}

export async function tuiSyncMeta(): Promise<boolean> {
  const r = await post('/meta/sync')
  return r.ok
}

export async function tuiResume(
  id: string,
): Promise<{ ok: boolean; title?: string; blocks?: TuiStreamBlock[]; message?: string }> {
  return post<{ ok: boolean; title?: string; blocks?: TuiStreamBlock[] }>('/resume', { id })
}

export async function tuiFetchLlm(): Promise<TuiLlmSnapshot | null> {
  try {
    const res = await fetch(`${BASE}/llm`)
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
