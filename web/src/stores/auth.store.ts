// 会话鉴权状态（UI 状态分支：用 Zustand；token 同步给 api 模块 + localStorage）。
// WebUI 打开期间主动用 refreshToken 续期 access，避免 15m TTL 静默过期。
import { create } from 'zustand'
import { isSkipLoginEnabled, performAutoLogin } from '../lib/auto-login'
import { authApi, type AuthResult, setAuthRefreshHandlers, setAuthToken } from '../services/api'
import { clearLogContext, createLogger, setLogContext } from '../shared/logger'

const log = createLogger('auth.store')

const STORAGE_KEY = 'waw.auth'
/** access 提前续期窗口（默认 2 分钟） */
const ACCESS_SKEW_MS = 120_000
/** keepalive 最短等待，避免 tight loop */
const KEEPALIVE_MIN_DELAY_MS = 5_000
/** 无法解析 exp 时的兜底巡检间隔 */
const KEEPALIVE_FALLBACK_MS = 5 * 60_000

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

/** 解析 JWT exp（秒）；失败返回 null */
export function readAccessExpSec(token: string): number | null {
  const parts = token.split('.')
  if (parts.length !== 3) return null
  try {
    const payload = JSON.parse(atob(parts[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as {
      exp?: number
    }
    return typeof payload.exp === 'number' ? payload.exp : null
  } catch {
    return null
  }
}

/** access 是否已过期或将在 skewMs 内过期；非 JWT 形态视为不过期（测试/桩 token） */
export function isAccessExpiringSoon(token: string, skewMs = ACCESS_SKEW_MS): boolean {
  const exp = readAccessExpSec(token)
  if (exp == null) return false
  return exp * 1000 < Date.now() + skewMs
}

/** 距下次应触发续期的毫秒数 */
export function msUntilAccessRefresh(token: string, skewMs = ACCESS_SKEW_MS): number {
  const exp = readAccessExpSec(token)
  if (exp == null) return KEEPALIVE_FALLBACK_MS
  return Math.max(KEEPALIVE_MIN_DELAY_MS, exp * 1000 - Date.now() - skewMs)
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
let keepaliveTimer: ReturnType<typeof setTimeout> | null = null
let visibilityHooked = false

function clearKeepalive(): void {
  if (keepaliveTimer != null) {
    clearTimeout(keepaliveTimer)
    keepaliveTimer = null
  }
}

function scheduleSessionKeepalive(): void {
  clearKeepalive()
  const token = useAuthStore.getState().token
  if (!token || typeof window === 'undefined') return
  const delay = msUntilAccessRefresh(token)
  log.info('session keepalive scheduled', { delayMs: delay })
  keepaliveTimer = setTimeout(() => {
    void (async () => {
      try {
        await useAuthStore.getState().ensureFreshAccessToken()
      } catch (err) {
        log.warn('keepalive refresh failed', {
          err: err instanceof Error ? err.message : String(err),
        })
      } finally {
        if (useAuthStore.getState().token) scheduleSessionKeepalive()
      }
    })()
  }, delay)
}

function hookVisibilityRefresh(): void {
  if (visibilityHooked || typeof document === 'undefined') return
  visibilityHooked = true
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return
    if (!useAuthStore.getState().token) return
    void useAuthStore
      .getState()
      .ensureFreshAccessToken()
      .then(() => scheduleSessionKeepalive())
      .catch(() => {
        /* ensureFresh / refreshSession 已处理 logout */
      })
  })
  window.addEventListener('focus', () => {
    if (!useAuthStore.getState().token) return
    void useAuthStore
      .getState()
      .ensureFreshAccessToken()
      .catch(() => undefined)
  })
}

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
    scheduleSessionKeepalive()
    hookVisibilityRefresh()
  },
  logout: () => {
    clearKeepalive()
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

// 打破循环依赖：api 在发请求前/401 时回调本 store
setAuthRefreshHandlers({
  ensureFresh: () => useAuthStore.getState().ensureFreshAccessToken(),
  forceRefresh: () => useAuthStore.getState().refreshSession(),
})

if (initial?.token) {
  scheduleSessionKeepalive()
  hookVisibilityRefresh()
}
