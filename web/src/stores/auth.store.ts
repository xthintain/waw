// 会话鉴权状态（UI 状态分支：用 Zustand；token 同步给 api 模块 + localStorage）。
import { create } from 'zustand'
import { type AuthResult, setAuthToken } from '../services/api'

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
}

export const useAuthStore = create<AuthState>((set) => ({
  token: initial?.token ?? null,
  user: initial?.user ?? null,
  setSession: (r) => {
    const user = { userId: r.userId, email: r.email }
    setAuthToken(r.accessToken)
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ token: r.accessToken, refreshToken: r.refreshToken, user }),
    )
    set({ token: r.accessToken, user })
  },
  logout: () => {
    setAuthToken(null)
    localStorage.removeItem(STORAGE_KEY)
    set({ token: null, user: null })
  },
}))
