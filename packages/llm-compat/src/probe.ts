import { buildAuthHeaders } from './auth'
import type { LlmAuthStrategy, LlmWireFormat } from './types'

function trimBase(url: string): string {
  return url.replace(/\/+$/, '')
}

/** OpenAI 兼容 /models 列表 URL */
export function buildModelsListUrl(
  baseUrl: string,
  wireFormat: LlmWireFormat = 'openai_chat',
): string {
  const base = trimBase(baseUrl)
  if (wireFormat === 'gemini_native') {
    return base
  }
  if (base.endsWith('/v1/models')) return base
  if (base.endsWith('/models')) return base
  if (base.endsWith('/v1')) return `${base}/models`
  if (base.endsWith('/anthropic')) return `${base}/v1/models`
  return `${base}/v1/models`
}

/** 健康检查候选 URL（按顺序尝试） */
export function buildHealthCandidateUrls(baseUrl: string): string[] {
  const base = trimBase(baseUrl)
  const root = base.replace(/\/v1$/, '')
  const urls = [`${root}/health`, `${root}/v1/models`, `${base}/models`]
  return [...new Set(urls)]
}

type ModelListRow = {
  id?: unknown
  name?: unknown
  owned_by?: unknown
  ownedBy?: unknown
}

function modelRows(json: unknown): ModelListRow[] {
  if (Array.isArray(json)) return json as ModelListRow[]
  if (!json || typeof json !== 'object') return []
  const body = json as { data?: unknown; models?: unknown }
  if (Array.isArray(body.data)) return body.data as ModelListRow[]
  if (Array.isArray(body.models)) return body.models as ModelListRow[]
  return []
}

/** OpenAI `{ data: [{ id }] }` and cc-switch `{ models: [{ id|name }] }`. */
export function parseModelsListBody(json: unknown): Array<{ id: string; ownedBy?: string }> {
  const out: Array<{ id: string; ownedBy?: string }> = []
  const seen = new Set<string>()
  for (const row of modelRows(json)) {
    if (!row || typeof row !== 'object') continue
    const idRaw = typeof row.id === 'string' ? row.id : typeof row.name === 'string' ? row.name : ''
    const id = idRaw.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    const owned =
      typeof row.owned_by === 'string'
        ? row.owned_by
        : typeof row.ownedBy === 'string'
          ? row.ownedBy
          : undefined
    out.push(owned ? { id, ownedBy: owned } : { id })
  }
  return out
}

export interface ProbeModelsResult {
  ok: boolean
  models: Array<{ id: string; ownedBy?: string }>
  latencyMs: number
  endpoint: string
  error?: string
}

export interface ProbeHealthResult {
  ok: boolean
  status: 'healthy' | 'degraded' | 'unreachable'
  latencyMs: number
  endpoint?: string
  detail?: string
  checked: string[]
}

export interface ProbeRequest {
  baseUrl: string
  apiKey?: string
  authStrategy?: LlmAuthStrategy
  wireFormat?: LlmWireFormat
  signal?: AbortSignal
  timeoutMs?: number
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  const onAbort = () => ctrl.abort()
  init.signal?.addEventListener('abort', onAbort)
  try {
    return await fetch(url, { ...init, signal: ctrl.signal })
  } finally {
    clearTimeout(timer)
    init.signal?.removeEventListener('abort', onAbort)
  }
}

/** 拉取上游模型列表（OpenAI 兼容 GET /v1/models） */
export async function probeRemoteModels(req: ProbeRequest): Promise<ProbeModelsResult> {
  const wire = req.wireFormat ?? 'openai_chat'
  const endpoint = buildModelsListUrl(req.baseUrl, wire)
  const started = Date.now()
  try {
    const res = await fetchWithTimeout(
      endpoint,
      {
        method: 'GET',
        headers: {
          accept: 'application/json',
          ...buildAuthHeaders(req.authStrategy ?? 'bearer', req.apiKey?.trim() ?? ''),
        },
        signal: req.signal,
      },
      req.timeoutMs ?? 12_000,
    )
    const latencyMs = Date.now() - started
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      return {
        ok: false,
        models: [],
        latencyMs,
        endpoint,
        error: `HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}`,
      }
    }
    const json: unknown = await res.json()
    const models = parseModelsListBody(json)
    return { ok: true, models, latencyMs, endpoint }
  } catch (err) {
    return {
      ok: false,
      models: [],
      latencyMs: Date.now() - started,
      endpoint,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

/** 健康检查：优先 /health，回退 /models */
export async function probeProviderHealth(req: ProbeRequest): Promise<ProbeHealthResult> {
  const checked: string[] = []
  const started = Date.now()
  const headers = {
    accept: 'application/json',
    ...buildAuthHeaders(req.authStrategy ?? 'bearer', req.apiKey?.trim() ?? ''),
  }

  for (const url of buildHealthCandidateUrls(req.baseUrl)) {
    checked.push(url)
    try {
      const res = await fetchWithTimeout(
        url,
        { method: 'GET', headers, signal: req.signal },
        req.timeoutMs ?? 8_000,
      )
      const latencyMs = Date.now() - started
      if (res.ok) {
        return { ok: true, status: 'healthy', latencyMs, endpoint: url, checked }
      }
      if (res.status >= 500) {
        return {
          ok: false,
          status: 'degraded',
          latencyMs,
          endpoint: url,
          detail: `HTTP ${res.status}`,
          checked,
        }
      }
    } catch {
      /* try next */
    }
  }

  return {
    ok: false,
    status: 'unreachable',
    latencyMs: Date.now() - started,
    detail: 'all health candidates failed',
    checked,
  }
}
