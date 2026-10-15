/** 桌面壳鉴权：与 web 共用 `waw.auth`，经 Vite `/api` 代理打 gateway。 */

const STORAGE_KEY = 'waw.auth'
const API_BASE = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') || '/api'

type AuthResult = {
  userId: string
  email: string
  accessToken: string
  refreshToken: string
}

type PersistedAuth = {
  token: string
  refreshToken: string
  user: { userId: string; email: string }
}

function readPersisted(): PersistedAuth | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as PersistedAuth
    if (!parsed?.token) return null
    return parsed
  } catch {
    return null
  }
}

function writePersisted(result: AuthResult): void {
  const next: PersistedAuth = {
    token: result.accessToken,
    refreshToken: result.refreshToken,
    user: { userId: result.userId, email: result.email },
  }
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
}

function credentials(): { email: string; password: string } {
  return {
    email:
      (import.meta.env.VITE_AUTO_LOGIN_EMAIL as string | undefined)?.trim() || 'demo@example.com',
    password: (import.meta.env.VITE_AUTO_LOGIN_PASSWORD as string | undefined) || 'Demo1234',
  }
}

async function postAuth(path: string, body: unknown): Promise<AuthResult> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(text || `HTTP ${res.status}`)
  }
  return (await res.json()) as AuthResult
}

async function login(): Promise<AuthResult> {
  const { email, password } = credentials()
  return postAuth('/auth/local/login', { email, password })
}

async function refresh(refreshToken: string): Promise<AuthResult> {
  return postAuth('/auth/refresh', { refreshToken })
}

/** 确保本源有可用 JWT；失败时返回 false（Hub 将降级本地缓存）。 */
export async function ensureDesktopAuth(): Promise<boolean> {
  const existing = readPersisted()
  if (existing?.refreshToken) {
    try {
      const renewed = await refresh(existing.refreshToken)
      writePersisted(renewed)
      return true
    } catch {
      // fall through to login
    }
  }
  try {
    const result = await login()
    writePersisted(result)
    return true
  } catch {
    return false
  }
}

export function getDesktopAccessToken(): string | null {
  return readPersisted()?.token ?? null
}
