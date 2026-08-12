// 会话鉴权状态（UI 状态分支：用 Zustand；token 同步给 api 模块 + localStorage）。
import { create } from 'zustand'
import { isSkipLoginEnabled, performAutoLogin } from '../lib/auto-login'
import { authApi, type AuthResult, setAuthToken } from '../services/api'
import { clearLogContext, createLogger, setLogContext } from '../shared/logger'

const log = createLogger('auth.store')

const STORAGE_KEY = 'waw.auth'

interface AuthUser {
  userId: string
  email: string
}

interface PersistedAuth {
  token: string
  refreshToken: string
  user: AuthUser
}

function loadPersisted(): PersistedAuth | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? (JSON.parse(raw) as PersistedAuth) : null
  } catch {
    return null
  }
}

/** access 是否已过期或将在 skewMs 内过期；非 JWT 形态视为不过期（测试/桩 token） */
export function isAccessExpiringSoon(token: string, skewMs = 60_000): boolean {
  const parts = token.split('.')
  if (parts.length !== 3) return false
  try {
    const payload = JSON.parse(atob(parts[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as {
      exp?: number
    }
    if (typeof payload.exp !== 'number') return false
    return payload.exp * 1000 < Date.now() + skewMs
  } catch {
    return false
  }
}

interface AuthState {
  token: string | null
  refreshToken: string | null
  user: AuthUser | null
  setSession: (r: AuthResult) => void
  logout: () => void
  /** 用 refresh 换发；失败则 logout 并抛错 */
  refreshSession: () => Promise<string>
  /** 若 access 将过期则 refresh，返回可用 access */
  ensureFreshAccessToken: () => Promise<string | null>
}

const initial = loadPersisted()
if (initial) {
  setAuthToken(initial.token)
  setLogContext({ userId: initial.user.userId })
  log.info('session restored', { userId: initial.user.userId, email: initial.user.email })
} else {
  log.info('no persisted session')
}

let refreshInFlight: Promise<string> | null = null

export const useAuthStore = create<AuthState>((set, get) => ({
  token: initial?.token ?? null,
  refreshToken: initial?.refreshToken ?? null,
  user: initial?.user ?? null,
  setSession: (r) => {
    const user = { userId: r.userId, email: r.email }
    setAuthToken(r.accessToken)
    setLogContext({ userId: r.userId })
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ token: r.accessToken, refreshToken: r.refreshToken, user }),
    )
    set({ token: r.accessToken, refreshToken: r.refreshToken, user })
    log.info('session set', { userId: r.userId, email: r.email })
  },
  logout: () => {
    setAuthToken(null)
    clearLogContext()
    localStorage.removeItem(STORAGE_KEY)
    set({ token: null, refreshToken: null, user: null })
    log.info('logged out')
  },
  refreshSession: async () => {
    if (refreshInFlight) return refreshInFlight
    refreshInFlight = (async () => {
      const rt = get().refreshToken ?? loadPersisted()?.refreshToken
      if (!rt) {
        get().logout()
        throw new Error('no refresh token')
      }
      try {
        const r = await authApi.refresh(rt)
        get().setSession(r)
        log.info('session refreshed', { userId: r.userId })
        return r.accessToken
      } catch (err) {
        log.error('refresh failed', { err: err instanceof Error ? err.message : String(err) })
        if (isSkipLoginEnabled()) {
          try {
            const r = await performAutoLogin()
            get().setSession(r)
            log.info('auto re-login after refresh failure', { userId: r.userId })
            return r.accessToken
          } catch (autoErr) {
            log.error('auto re-login failed', {
              err: autoErr instanceof Error ? autoErr.message : String(autoErr),
            })
          }
        }
        get().logout()
        throw err
      } finally {
        refreshInFlight = null
      }
    })()
    return refreshInFlight
  },
  ensureFreshAccessToken: async () => {
    const token = get().token
    if (!token) return null
    if (!isAccessExpiringSoon(token)) return token
    return get().refreshSession()
  },
}))
