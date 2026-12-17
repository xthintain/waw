import { buildAuthHeaders } from './auth'
import type { LlmAuthStrategy, LlmWireFormat } from './types'
import { readResponseTextBounded } from './wire/read-bounded'

/** probe 响应体读取上限（防止响应头到达后无限流式灌数据）。 */
export const PROBE_MAX_BODY_BYTES = 2 * 1024 * 1024
/** 非 2xx 探测错误里展示的响应体前缀长度。 */
export const PROBE_ERROR_SNIPPET_CHARS = 200
const CLOUD_METADATA_HOST = '169.254.169.254'

/**
 * 校验 probe 的 baseUrl：仅允许 http(s) 与带 host 的合法 URL，拒绝云元数据地址。
 * 本机与内网地址（127.0.0.1 / 192.168.x.x 等本地模型网关）保持可用。
 */
export function validateProbeBaseUrl(rawBaseUrl: string): string | null {
  const raw = rawBaseUrl.trim()
  if (!raw) return 'baseUrl is required'
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return `invalid baseUrl: ${raw}`
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return `unsupported baseUrl protocol: ${parsed.protocol.replace(/:$/, '')}`
  }
  if (!parsed.hostname) return 'baseUrl must include a host'
  const host = parsed.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
  if (host === CLOUD_METADATA_HOST) return 'metadata address is not allowed'
  return null
}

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

/** 在超时控制下执行 fetch，并把超时控制覆盖到 consume 读取 body 的全程。 */
async function withTimeoutFetch<T>(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  consume: (res: Response) => Promise<T>,
): Promise<T> {
  const ctrl = new AbortController()
  const timer = setTimeout(
    () => ctrl.abort(new Error(`probe timed out after ${timeoutMs}ms`)),
    timeoutMs,
  )
  const onAbort = () => ctrl.abort()
  init.signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal })
    return await consume(res)
  } finally {
    clearTimeout(timer)
    init.signal?.removeEventListener('abort', onAbort)
  }
}

async function fetchProbeStatus(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ ok: boolean; status: number; statusText: string }> {
  return withTimeoutFetch(url, init, timeoutMs, async (res) => {
    const out = { ok: res.ok, status: res.status, statusText: res.statusText }
    await res.body?.cancel().catch(() => undefined)
    return out
  })
}

async function fetchProbeText(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  maxBytes: number,
): Promise<{ ok: boolean; status: number; statusText: string; text: string }> {
  return withTimeoutFetch(url, init, timeoutMs, async (res) => ({
    ok: res.ok,
    status: res.status,
    statusText: res.statusText,
    text: await readResponseTextBounded(res, maxBytes),
  }))
}

/** 拉取上游模型列表（OpenAI 兼容 GET /v1/models） */
export async function probeRemoteModels(req: ProbeRequest): Promise<ProbeModelsResult> {
  const wire = req.wireFormat ?? 'openai_chat'
  const invalid = validateProbeBaseUrl(req.baseUrl)
  if (invalid) {
    return { ok: false, models: [], latencyMs: 0, endpoint: req.baseUrl, error: invalid }
  }
  const endpoint = buildModelsListUrl(req.baseUrl, wire)
  const started = Date.now()
  try {
    const res = await fetchProbeText(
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
      PROBE_MAX_BODY_BYTES,
    )
    const latencyMs = Date.now() - started
    if (!res.ok) {
      const text = res.text
      return {
        ok: false,
        models: [],
        latencyMs,
        endpoint,
        error: `HTTP ${res.status}${text ? `: ${text.slice(0, PROBE_ERROR_SNIPPET_CHARS)}` : ''}`,
      }
    }
    const json: unknown = JSON.parse(res.text)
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
  const invalid = validateProbeBaseUrl(req.baseUrl)
  if (invalid) {
    return { ok: false, status: 'unreachable', latencyMs: 0, detail: invalid, checked: [] }
  }
  const checked: string[] = []
  const started = Date.now()
  const headers = {
    accept: 'application/json',
    ...buildAuthHeaders(req.authStrategy ?? 'bearer', req.apiKey?.trim() ?? ''),
  }

  for (const url of buildHealthCandidateUrls(req.baseUrl)) {
    checked.push(url)
    try {
      const res = await fetchProbeStatus(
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
