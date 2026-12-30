// TUI host API — modules, permissions, tools, guidance and plugin servers.
import type { TuiModulesView, TuiServerRow, TuiToolEntry } from '../tui-types'
import type { PluginLogEntry, PluginLogLevel, PluginLogSide } from '../../plugin/plugin-log-store'
import { getTuiHostBase, hostAuthHeaders, post, timeoutSignal } from '../tui-host-transport'

/** Resolved per call: the shell may move the port after the first probe. */
const base = (): string => getTuiHostBase()

export async function tuiFetchModules(): Promise<TuiModulesView | null> {
  try {
    const res = await fetch(`${base()}/modules`)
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

/**
 * Declare an MCP server the user typed, rather than one already in the store.
 *
 * `autoLoad` is passed through: a server the user asked to start should be
 * running when the call returns. The host refuses this route from a non-loopback
 * peer because it spawns a process, so the caller must be on the machine.
 *
 * The hub does not broadcast a catalogue change, so the caller should re-read
 * `tuiFetchPlugins()` afterwards.
 */
export async function tuiAddPluginServer(draft: {
  id: string
  name: string
  transport: 'stdio' | 'http' | 'sse'
  command?: string
  args?: string[]
  url?: string
  autoLoad?: boolean
}): Promise<{ ok: boolean; reason?: string }> {
  // The hub's refusals travel as `reason` (the same word its control route uses);
  // the transport only fills `message` for a failure it made itself.
  const r = await post<{ reason?: string }>('/plugin-servers', draft)
  const reason = r.reason ?? r.message
  return { ok: r.ok, ...(reason ? { reason } : {}) }
}

export async function tuiFetchPermissions(): Promise<{
  shellBlacklist: string[]
  toolBlacklist: string[]
} | null> {
  try {
    const res = await fetch(`${base()}/permissions`)
    if (!res.ok) return null
    const data = (await res.json()) as {
      shellBlacklist?: string[]
      toolBlacklist?: string[]
    }
    return {
      shellBlacklist: data.shellBlacklist ?? [],
      toolBlacklist: data.toolBlacklist ?? [],
    }
  } catch {
    return null
  }
}

export async function tuiSavePermissions(body: {
  shellBlacklist: string[]
  toolBlacklist: string[]
}): Promise<{ ok: boolean; reason?: string }> {
  const r = await post('/permissions', body)
  return { ok: r.ok, reason: r.message }
}

export async function tuiFetchTools(): Promise<TuiToolEntry[]> {
  try {
    const res = await fetch(`${base()}/tools`)
    if (!res.ok) return []
    const data = (await res.json()) as { tools?: TuiToolEntry[] }
    return data.tools ?? []
  } catch {
    return []
  }
}
/**
 * The host's own polish budget is 25s; ours is longer so its timeout wins and
 * the panel reports the reason instead of giving up first.
 */
const POLISH_TIMEOUT_MS = 35_000

export type TuiToolGuidanceSave = {
  name?: string
  usage?: string
  usageDefault?: string
  overridden?: boolean
}

/**
 * Store the user's "when to use me" note for a built-in tool. The note reaches
 * the provider on the NEXT run, not the one already streaming; `usage: ''`
 * restores the definition's own note.
 */
export async function tuiSaveToolGuidance(
  name: string,
  usage: string,
): Promise<TuiToolGuidanceSave & { ok: boolean; code?: string; message?: string }> {
  return post('/tool-guidance', { name, usage })
}

export type TuiToolGuidancePolish = {
  name?: string
  text?: string
  truncated?: boolean
}

/** Rewrite the draft with the default model. Sends the text to the provider. */
export async function tuiPolishToolGuidance(input: {
  name?: string
  text: string
}): Promise<TuiToolGuidancePolish & { ok: boolean; code?: string; message?: string }> {
  return post('/tool-guidance/polish', input, { timeoutMs: POLISH_TIMEOUT_MS })
}
export async function tuiFetchPlugins(): Promise<TuiServerRow[]> {
  try {
    const res = await fetch(`${base()}/plugins`)
    if (!res.ok) return []
    const data = (await res.json()) as { servers?: TuiServerRow[] }
    return data.servers ?? []
  } catch {
    return []
  }
}

export type TuiPluginFileRow = {
  name: string
  file: string
  dir: string
  state: 'loaded' | 'disabled' | 'failed'
  reason?: string
}

export async function tuiFetchPluginFiles(): Promise<TuiPluginFileRow[]> {
  try {
    const res = await fetch(`${base()}/plugin-files`)
    if (!res.ok) return []
    const data = (await res.json()) as { files?: TuiPluginFileRow[] }
    return data.files ?? []
  } catch {
    return []
  }
}

export async function tuiFetchPluginSource(
  name: string,
): Promise<{ ok: boolean; source?: string; reason?: string }> {
  try {
    const res = await fetch(`${base()}/plugin-source/${encodeURIComponent(name)}`)
    const data = (await res.json()) as { ok?: boolean; source?: string; reason?: string }
    return {
      ok: Boolean(data.ok && data.source),
      source: data.source,
      reason: data.reason,
    }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}

export async function tuiPluginControl(
  name: string,
  op: 'enable' | 'disable' | 'reload',
): Promise<{ ok: boolean; reason?: string }> {
  const r = await post<{ ok: boolean; reason?: string }>('/plugins/control', { name, op })
  return { ok: r.ok, reason: r.reason ?? r.message }
}

/**
 * Hub SERVER control (MCP servers and skill books) — distinct from
 * `tuiPluginControl`, which drives the `*.plugin.mjs` files. `toggle` carries no
 * direction: the hub resolves it next to the state it reads.
 */
export async function tuiServerControl(
  id: string,
  op: 'toggle' | 'remove' | 'reload',
): Promise<{ ok: boolean; reason?: string }> {
  const r = await post<{ ok: boolean; reason?: string }>('/plugin-servers/control', { id, op })
  return { ok: r.ok, reason: r.reason ?? r.message }
}

export async function tuiFetchPluginLogs(filter?: {
  side?: PluginLogSide
  level?: PluginLogLevel
  plugin?: string
  limit?: number
}): Promise<{ ok: boolean; logs: PluginLogEntry[]; reason?: string }> {
  const params = new URLSearchParams()
  if (filter?.side) params.set('side', filter.side)
  if (filter?.level) params.set('level', filter.level)
  if (filter?.plugin) params.set('plugin', filter.plugin)
  if (typeof filter?.limit === 'number' && Number.isFinite(filter.limit) && filter.limit > 0) {
    params.set('limit', String(Math.floor(filter.limit)))
  }
  const qs = params.toString()
  const url = `${base()}/plugin-logs${qs ? `?${qs}` : ''}`
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: hostAuthHeaders(),
      signal: timeoutSignal(5_000),
    })
    let data: { ok?: boolean; logs?: PluginLogEntry[]; reason?: string } | null = null
    try {
      data = (await res.json()) as { ok?: boolean; logs?: PluginLogEntry[]; reason?: string }
    } catch {
      data = null
    }
    if (!res.ok || data?.ok === false) {
      return { ok: false, logs: [], reason: data?.reason ?? `HTTP ${res.status}` }
    }
    return { ok: true, logs: Array.isArray(data?.logs) ? data.logs : [] }
  } catch (err) {
    return {
      ok: false,
      logs: [],
      reason: err instanceof Error ? err.message : String(err),
    }
  }
}

/**
 * 将单条 UI 插件日志 fire-and-forget 上报给宿主。
 *
 * 严禁在此函数内调用 `logPlugin`，避免上报失败触发无限递归。
 */
export async function tuiPostPluginLog(entry: PluginLogEntry): Promise<boolean> {
  try {
    const res = await fetch(`${base()}/plugin-logs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...hostAuthHeaders() },
      body: JSON.stringify(entry),
      signal: timeoutSignal(3_000),
    })
    return res.ok
  } catch {
    return false
  }
}

export async function tuiClearPluginLogs(): Promise<{ ok: boolean; reason?: string }> {
  try {
    const res = await fetch(`${base()}/plugin-logs`, {
      method: 'DELETE',
      headers: hostAuthHeaders(),
      signal: timeoutSignal(5_000),
    })
    let data: { ok?: boolean; reason?: string } | null = null
    try {
      data = (await res.json()) as { ok?: boolean; reason?: string }
    } catch {
      data = null
    }
    if (!res.ok || data?.ok === false) {
      return { ok: false, reason: data?.reason ?? `HTTP ${res.status}` }
    }
    return { ok: true }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}
