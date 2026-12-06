/**
 * GitHub Personal Access Token persistence and live rate-limit probing.
 *
 * Stored in `<configDir>/github.json` with `0600` permissions via atomic
 * rename. Raw tokens NEVER leave this module to the UI or model — callers
 * receive only a masked hint (`ghp_••••a1b2`) plus verified login/quota state.
 *
 * Precedence: `process.env.GITHUB_TOKEN` > saved file token > anonymous.
 */
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { renameWithRetry } from '../local/atomic-rename.js'
import { restrictToCurrentUser } from '../local/fs-perms.js'
import type { GithubRateLimitBucket, GithubTokenStatus, TokenSource } from './types.js'

const FILE_NAME = 'github.json'
const MAX_TOKEN_LEN = 300
const USER_AGENT = 'waw-github-discover/1'

interface StoredGithubConfig {
  token?: string
  updatedAt?: string
}

/** Serializes writes so concurrent saves cannot interleave. */
let writeChain: Promise<unknown> = Promise.resolve()

/**
 * Process-level default configDir registered by the host/plugin at boot.
 * Lets modules like `skill-book/github.ts` share the user-configured token
 * without changing every signature across the codebase.
 */
let defaultConfigDir = ''
let onTokenChangedHook: (() => void) | null = null

export function setDefaultGithubConfigDir(configDir: string): void {
  defaultConfigDir = configDir.trim()
}

export function getDefaultGithubConfigDir(): string {
  return defaultConfigDir
}

export function onGithubTokenChanged(listener: () => void): void {
  onTokenChangedHook = listener
}

export function githubConfigPath(configDir: string): string {
  return join(configDir, FILE_NAME)
}

function apiBase(): string {
  return (process.env.GITHUB_API_BASE?.trim() || 'https://api.github.com').replace(/\/+$/, '')
}

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function maskGithubToken(token: string): string {
  const t = token.trim()
  if (!t) return ''
  const prefixMatch = /^(github_pat_|gh[pousr]_)/.exec(t)
  const prefix = prefixMatch ? prefixMatch[1]! : ''
  if (t.length <= prefix.length + 6) return `${prefix}••••`
  return `${prefix}••••${t.slice(-4)}`
}

function readStoredTokenSync(configDir: string): string {
  if (!configDir) return ''
  const filePath = githubConfigPath(configDir)
  if (!existsSync(filePath)) return ''
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as StoredGithubConfig
    return clean(parsed?.token)
  } catch {
    return ''
  }
}

async function readStoredToken(configDir: string): Promise<string> {
  if (!configDir) return ''
  try {
    const raw = await readFile(githubConfigPath(configDir), 'utf8')
    const parsed = JSON.parse(raw) as StoredGithubConfig
    return clean(parsed?.token)
  } catch {
    return ''
  }
}

/** Synchronous lookup used by HTTP header builders (including skill-book). */
export function resolveGithubTokenSync(configDir?: string): { token: string; source: TokenSource } {
  const envToken = clean(process.env.GITHUB_TOKEN)
  if (envToken) return { token: envToken, source: 'env' }
  const dir = clean(configDir) || defaultConfigDir
  const fileToken = readStoredTokenSync(dir)
  if (fileToken) return { token: fileToken, source: 'file' }
  return { token: '', source: 'none' }
}

export async function resolveGithubToken(
  configDir?: string,
): Promise<{ token: string; source: TokenSource; hasFileToken: boolean }> {
  const dir = clean(configDir) || defaultConfigDir
  const fileToken = await readStoredToken(dir)
  const envToken = clean(process.env.GITHUB_TOKEN)
  if (envToken) return { token: envToken, source: 'env', hasFileToken: Boolean(fileToken) }
  if (fileToken) return { token: fileToken, source: 'file', hasFileToken: true }
  return { token: '', source: 'none', hasFileToken: false }
}

export async function readGithubTokenState(configDir?: string): Promise<GithubTokenStatus> {
  const resolved = await resolveGithubToken(configDir)
  return {
    configured: Boolean(resolved.token),
    source: resolved.source,
    tokenHint: maskGithubToken(resolved.token),
    hasFileToken: resolved.hasFileToken,
  }
}

export class GithubCredentialError extends Error {}

export function validateGithubTokenFormat(raw: string): string {
  const token = raw.trim()
  if (!token) throw new GithubCredentialError('请输入 GitHub Token')
  if (token.length > MAX_TOKEN_LEN) {
    throw new GithubCredentialError('Token 长度异常，请确认粘贴的是 GitHub Personal Access Token')
  }
  if (/\s/.test(token)) {
    throw new GithubCredentialError('Token 不能包含空格或换行符')
  }
  return token
}

export function saveGithubToken(configDir: string, rawToken: string): Promise<GithubTokenStatus> {
  const run = async (): Promise<GithubTokenStatus> => {
    const token = validateGithubTokenFormat(rawToken)
    await mkdir(configDir, { recursive: true })
    const target = githubConfigPath(configDir)
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`
    const payload: StoredGithubConfig = {
      token,
      updatedAt: new Date().toISOString(),
    }
    await writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    await restrictToCurrentUser(tmp)
    await renameWithRetry(tmp, target)
    await restrictToCurrentUser(target)
    onTokenChangedHook?.()
    return readGithubTokenState(configDir)
  }
  const next = writeChain.then(run, run)
  writeChain = next.catch(() => undefined)
  return next
}

export function clearGithubToken(configDir: string): Promise<GithubTokenStatus> {
  const run = async (): Promise<GithubTokenStatus> => {
    const target = githubConfigPath(configDir)
    try {
      await unlink(target)
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
    }
    onTokenChangedHook?.()
    return readGithubTokenState(configDir)
  }
  const next = writeChain.then(run, run)
  writeChain = next.catch(() => undefined)
  return next
}

interface RawRateBucket {
  limit?: number
  remaining?: number
  reset?: number
}

function parseBucket(raw: RawRateBucket | undefined): GithubRateLimitBucket | undefined {
  if (!raw || typeof raw.limit !== 'number' || typeof raw.remaining !== 'number') return undefined
  const resetSec = typeof raw.reset === 'number' ? raw.reset : 0
  return {
    limit: raw.limit,
    remaining: raw.remaining,
    resetAt: resetSec > 0 ? new Date(resetSec * 1000).toISOString() : '',
  }
}

export function buildGithubHeaders(
  token: string,
  extra?: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = {
    accept: 'application/vnd.github+json',
    'user-agent': USER_AGENT,
    'x-github-api-version': '2022-11-28',
    ...extra,
  }
  if (token.trim()) headers.authorization = `Bearer ${token.trim()}`
  return headers
}

/**
 * Verify the active token against GitHub `/user` (if configured) and fetch live
 * rate-limit buckets from `/rate_limit`. Never throws on network errors — returns
 * a structured status with `valid: false` and `error` instead.
 */
export async function probeGithubToken(
  configDir?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GithubTokenStatus> {
  const baseState = await readGithubTokenState(configDir)
  const resolved = await resolveGithubToken(configDir)
  const headers = buildGithubHeaders(resolved.token)

  const fetchJson = async (
    path: string,
  ): Promise<{ ok: boolean; status: number; headers: Headers; body: unknown }> => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 8_000)
    try {
      const res = await fetchImpl(`${apiBase()}${path}`, { headers, signal: controller.signal })
      const body = await res.json().catch(() => null)
      return { ok: res.ok, status: res.status, headers: res.headers, body }
    } finally {
      clearTimeout(timer)
    }
  }

  try {
    const rateRes = await fetchJson('/rate_limit')
    const resources = (rateRes.body as { resources?: Record<string, RawRateBucket> } | null)
      ?.resources
    const rateLimit = resources
      ? {
          core: parseBucket(resources.core),
          search: parseBucket(resources.search),
          codeSearch: parseBucket(resources.code_search),
        }
      : undefined

    if (!resolved.token) {
      return {
        ...baseState,
        valid: rateRes.ok,
        ...(rateLimit ? { rateLimit } : {}),
        ...(rateRes.ok ? {} : { error: `GitHub API 返回 ${rateRes.status}` }),
      }
    }

    const userRes = await fetchJson('/user')
    if (!userRes.ok) {
      const msg =
        userRes.status === 401
          ? 'Token 无效或已过期（401 Unauthorized）'
          : `GitHub 校验失败（HTTP ${userRes.status}）`
      return {
        ...baseState,
        valid: false,
        error: msg,
        ...(rateLimit ? { rateLimit } : {}),
      }
    }

    const user = (userRes.body ?? {}) as { login?: string; name?: string }
    const scopesHeader = userRes.headers.get('x-oauth-scopes') ?? ''
    const scopes = scopesHeader
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)

    return {
      ...baseState,
      valid: true,
      ...(user.login ? { login: user.login } : {}),
      ...(user.name ? { name: user.name } : {}),
      ...(scopes.length > 0 ? { scopes } : {}),
      ...(rateLimit ? { rateLimit } : {}),
    }
  } catch (err) {
    return {
      ...baseState,
      valid: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}
