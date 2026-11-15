// TUI host API — builtin skill books and the skill market.
import type {
  TuiBuiltinSkillDetail,
  TuiBuiltinSkillRow,
  TuiSkillInstallResult,
  TuiSkillMarketResult,
  TuiSkillResolveRequest,
  TuiSkillResolveResult,
} from '../tui-types'
import { getTuiHostBase, post } from '../tui-host-transport'

/** Resolved per call: the shell may move the port after the first probe. */
const base = (): string => getTuiHostBase()

/**
 * The host's own polish budget is 60s for a book (longer than the guidance
 * note's); ours is longer again so its timeout wins and the panel reports the
 * reason instead of giving up first.
 */
const SKILL_POLISH_TIMEOUT_MS = 75_000

export async function tuiFetchBuiltinSkills(): Promise<TuiBuiltinSkillRow[]> {
  try {
    const res = await fetch(`${base()}/skills/builtin`)
    if (!res.ok) return []
    const data = (await res.json()) as { skills?: TuiBuiltinSkillRow[] }
    return data.skills ?? []
  } catch {
    return []
  }
}

/** One book in full, or null when the id is not a builtin book. */
export async function tuiFetchBuiltinSkill(id: string): Promise<TuiBuiltinSkillDetail | null> {
  try {
    const res = await fetch(`${base()}/skills/builtin/${encodeURIComponent(id)}`)
    if (!res.ok) return null
    const data = (await res.json()) as { skill?: TuiBuiltinSkillDetail }
    return data.skill ?? null
  } catch {
    return null
  }
}

type SkillSaveResponse = {
  ok: boolean
  code?: string
  message?: string
  skill?: TuiBuiltinSkillDetail
}

/** Save the whole document; empty text restores the shipped book. */
export async function tuiSaveBuiltinSkill(id: string, text: string): Promise<SkillSaveResponse> {
  return post<{ skill?: TuiBuiltinSkillDetail }>(
    `/skills/builtin/${encodeURIComponent(id)}`,
    { text },
    { timeoutMs: 30_000 },
  )
}

export async function tuiRestoreBuiltinSkill(id: string): Promise<SkillSaveResponse> {
  return post<{ skill?: TuiBuiltinSkillDetail }>(
    `/skills/builtin/${encodeURIComponent(id)}/restore`,
    {},
    { timeoutMs: 30_000 },
  )
}

export type TuiSkillPolishResult = {
  ok: boolean
  code?: string
  message?: string
  text?: string
  truncated?: boolean
  hasFrontmatter?: boolean
  strippedFrontmatter?: boolean
}

/** Rewrite the body with the default model. Sends the book's body to the provider. */
export async function tuiPolishBuiltinSkill(input: {
  id?: string
  text: string
}): Promise<TuiSkillPolishResult> {
  return post('/skills/builtin/polish', input, { timeoutMs: SKILL_POLISH_TIMEOUT_MS })
}
export type TuiResult<T> = { ok: true; value: T } | { ok: false; message: string }

export async function tuiSearchSkillMarket(
  q: string,
  sources: Array<'github' | 'clawhub'>,
  limit: number,
): Promise<TuiResult<TuiSkillMarketResult>> {
  const params = new URLSearchParams({ q, limit: String(limit) })
  if (sources.length > 0) params.set('sources', sources.join(','))
  try {
    const res = await fetch(`${base()}/plugin-market/search?${params.toString()}`)
    const data = (await res.json()) as TuiSkillMarketResult & { message?: string }
    if (!res.ok) return { ok: false, message: data.message ?? res.statusText }
    return { ok: true, value: data }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
}

export async function tuiResolveSkill(
  req: TuiSkillResolveRequest,
): Promise<TuiResult<TuiSkillResolveResult>> {
  const r = await post<TuiSkillResolveResult & { message?: string }>('/plugin-market/resolve', req)
  if (!r.ok) return { ok: false, message: r.message ?? 'preview failed' }
  return { ok: true, value: r }
}

export async function tuiInstallSkill(
  req: TuiSkillResolveRequest & { name?: string; description?: string },
): Promise<TuiResult<TuiSkillInstallResult>> {
  const r = await post<TuiSkillInstallResult & { message?: string }>('/plugin-market/install', req)
  if (!r.ok) return { ok: false, message: r.message ?? 'install failed' }
  return { ok: true, value: r }
}
