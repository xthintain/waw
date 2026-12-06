// TUI host API — GitHub ecosystem discovery (token management, fuzzy search, repo inspect).
import { getTuiHostBase, post } from '../tui-host-transport'

const base = (): string => getTuiHostBase()

export type TuiDiscoverKind = 'all' | 'skill' | 'mcp' | 'plugin' | 'project'
export type TuiDetectedKind = 'skill' | 'mcp' | 'plugin' | 'project'

export interface TuiGithubRateLimitBucket {
  limit: number
  remaining: number
  resetAt: string
}

export interface TuiGithubTokenStatus {
  configured: boolean
  source: 'env' | 'file' | 'none'
  tokenHint: string
  hasFileToken: boolean
  login?: string
  name?: string
  valid?: boolean
  error?: string
  scopes?: string[]
  rateLimit?: {
    core?: TuiGithubRateLimitBucket
    search?: TuiGithubRateLimitBucket
    codeSearch?: TuiGithubRateLimitBucket
  }
}

export interface TuiDiscoverHit {
  fullName: string
  owner: string
  repo: string
  url: string
  description: string
  kind: TuiDetectedKind
  secondaryKinds: TuiDetectedKind[]
  score: number
  stars: number
  forks: number
  language: string
  license: string
  updatedAt: string
  defaultBranch: string
  matchReasons: string[]
  signals: {
    hasSkillMd: boolean
    skillPaths: string[]
    mcpHints: string[]
    pluginHints: string[]
    officialOrg: boolean
    archived: boolean
    topics: string[]
  }
  installRef: string
  installKind: 'skill' | 'mcp-npx' | 'mcp-uvx' | 'plugin' | 'repo'
  installCommand?: string
  skillSubdir?: string
}

export interface TuiDiscoverSearchResult {
  query: string
  kind: TuiDiscoverKind
  authMode: 'token' | 'anonymous'
  elapsedMs: number
  cached: boolean
  corrections: Array<{ from: string; to: string }>
  translations: Array<{ from: string; to: string[] }>
  lanesRun: Array<{
    id: string
    api: 'repos' | 'code'
    q: string
    label: string
    count: number
    error?: string
  }>
  rateLimited: boolean
  rateLimit?: TuiGithubRateLimitBucket
  warnings: string[]
  hits: TuiDiscoverHit[]
}

export interface TuiRepoInspectDetail {
  fullName: string
  url: string
  description: string
  stars: number
  forks: number
  language: string
  license: string
  defaultBranch: string
  updatedAt: string
  topics: string[]
  kind: TuiDetectedKind
  readmeExcerpt: string
  readmeTruncated: boolean
  skillPaths: string[]
  pluginFiles: string[]
  mcpConfigs: Array<{
    file: string
    packageName?: string
    command?: string
    args?: string[]
    transport?: 'stdio' | 'http' | 'sse'
    url?: string
    rawSnippet?: string
  }>
  installSuggestions: Array<{
    kind: 'skill' | 'mcp-stdio' | 'mcp-http' | 'plugin' | 'clone'
    label: string
    ref?: string
    subdir?: string
    id?: string
    command?: string
    args?: string[]
    url?: string
  }>
  rootFiles: string[]
}

export type TuiDiscoverReply<T> = { ok: true; value: T } | { ok: false; message: string }

export async function tuiFetchGithubToken(
  probe = false,
): Promise<TuiDiscoverReply<TuiGithubTokenStatus>> {
  try {
    const q = probe ? '?probe=1' : ''
    const res = await fetch(`${base()}/github-discover/token${q}`)
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean
      status?: TuiGithubTokenStatus
      message?: string
    }
    if (!res.ok || !data.status) {
      return {
        ok: false,
        message: data.message || `读取 GitHub 令牌状态失败（HTTP ${res.status}）`,
      }
    }
    return { ok: true, value: data.status }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
}

export async function tuiSaveGithubToken(
  token: string,
): Promise<TuiDiscoverReply<TuiGithubTokenStatus>> {
  const r = await post<{ status?: TuiGithubTokenStatus }>('/github-discover/token', { token })
  if (!r.ok || !r.status) {
    return { ok: false, message: r.message || '保存 GitHub 令牌失败' }
  }
  return { ok: true, value: r.status }
}

export async function tuiClearGithubToken(): Promise<TuiDiscoverReply<TuiGithubTokenStatus>> {
  try {
    const res = await fetch(`${base()}/github-discover/token`, { method: 'DELETE' })
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean
      status?: TuiGithubTokenStatus
      message?: string
    }
    if (!res.ok || !data.status) {
      return { ok: false, message: data.message || `清除 GitHub 令牌失败（HTTP ${res.status}）` }
    }
    return { ok: true, value: data.status }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
}

export async function tuiSearchGithubDiscover(params: {
  query: string
  kind?: TuiDiscoverKind
  language?: string
  limit?: number
  includeCode?: boolean
  refresh?: boolean
}): Promise<TuiDiscoverReply<TuiDiscoverSearchResult>> {
  try {
    const search = new URLSearchParams()
    search.set('q', params.query)
    if (params.kind) search.set('kind', params.kind)
    if (params.language) search.set('language', params.language)
    if (params.limit) search.set('limit', String(params.limit))
    if (params.includeCode !== undefined) search.set('code', params.includeCode ? '1' : '0')
    if (params.refresh) search.set('refresh', '1')

    const res = await fetch(`${base()}/github-discover/search?${search.toString()}`)
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean
      result?: TuiDiscoverSearchResult
      message?: string
    }
    if (!res.ok || !data.result) {
      return { ok: false, message: data.message || `GitHub 搜索失败（HTTP ${res.status}）` }
    }
    return { ok: true, value: data.result }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
}

export async function tuiInspectGithubRepo(params: {
  repo: string
  subdir?: string
  includeReadme?: boolean
}): Promise<TuiDiscoverReply<TuiRepoInspectDetail>> {
  const r = await post<{ detail?: TuiRepoInspectDetail }>('/github-discover/inspect', params)
  if (!r.ok || !r.detail) {
    return { ok: false, message: r.message || '检视仓库详情失败' }
  }
  return { ok: true, value: r.detail }
}
