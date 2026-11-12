// GitHub REST 公共封装：统一鉴权头、基地址、限速与 404 的报错文案。
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('github-api', 'plugin', 'basic')

const DEFAULT_BASE = 'https://api.github.com'

export function githubBase(): string {
  return process.env.GITHUB_API_BASE ?? DEFAULT_BASE
}

export function githubHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'user-agent': 'waw-agent-plugin-hub',
    ...extra,
  }
  const token = process.env.GITHUB_TOKEN
  if (token) headers.authorization = `Bearer ${token}`
  return headers
}

export async function githubJson<T>(path: string, timeoutMs = 8_000): Promise<T> {
  const res = await fetch(`${githubBase()}${path}`, {
    headers: githubHeaders(),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (res.status === 403 || res.status === 429) {
    log.warn({ path, status: res.status, event: 'github_api.rate_limited' }, 'rate limited')
    throw new Error(
      'GitHub API rate limited — set GITHUB_TOKEN in .env to raise the quota (anonymous: 10 req/min)',
    )
  }
  if (res.status === 404) throw new Error(`GitHub resource not found: ${path}`)
  if (!res.ok) throw new Error(`GitHub API failed: ${res.status} ${res.statusText}`)
  return (await res.json()) as T
}
