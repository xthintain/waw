// 会话鉴权状态（UI 状态分支：用 Zustand；token 同步给 api 模块 + localStorage）。
// Q72：登录/恢复/登出都落日志，并把 userId 注入日志上下文，便于跨边界追踪。
import { create } from 'zustand'
import { type AuthResult, setAuthToken } from '../services/api'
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

interface AuthState {
  token: string | null
  user: AuthUser | null
  setSession: (r: AuthResult) => void
  logout: () => void
}

// 启动时从 localStorage 恢复，并把 token 注入 api 模块
const initial = loadPersisted()
if (initial) {
  setAuthToken(initial.token)
  setLogContext({ userId: initial.user.userId })
  log.info('session restored', { userId: initial.user.userId, email: initial.user.email })
} else {
  log.info('no persisted session')
}

export const useAuthStore = create<AuthState>((set) => ({
  token: initial?.token ?? null,
  user: initial?.user ?? null,
  setSession: (r) => {
    const user = { userId: r.userId, email: r.email }
    setAuthToken(r.accessToken)
    setLogContext({ userId: r.userId })
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ token: r.accessToken, refreshToken: r.refreshToken, user }),
    )
    set({ token: r.accessToken, user })
    log.info('session set', { userId: r.userId, email: r.email })
  },
  logout: () => {
    setAuthToken(null)
    clearLogContext()
    localStorage.removeItem(STORAGE_KEY)
    set({ token: null, user: null })
    log.info('logged out')
  },
}))
