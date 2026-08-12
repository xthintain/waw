// 应用根：未鉴权 → 登录页（或 VITE_SKIP_LOGIN 自动登录）；已鉴权 → 布局。
import { useEffect, useRef, useState } from 'react'
import { AppLayout } from './layouts/AppLayout'
import { autoLoginCredentials, isSkipLoginEnabled, performAutoLogin } from './lib/auto-login'
import { ChatPage } from './pages/ChatPage'
import { LoginPage } from './pages/LoginPage'
import { PluginsPage } from './pages/PluginsPage'
import { SessionsPage } from './pages/SessionsPage'
import { SettingsPage } from './pages/SettingsPage'
import { WorkflowsPage } from './pages/WorkflowsPage'
import { formatApiError, pluginHubApi } from './services/api'
import { isAccessExpiringSoon, useAuthStore } from './stores/auth.store'
import { useUiStore } from './stores/ui.store'
import { createLogger } from './shared/logger'

const log = createLogger('App')

export function App() {
  const token = useAuthStore((s) => s.token)
  const view = useUiStore((s) => s.view)
  const skipLogin = isSkipLoginEnabled()
  const [autoLoginPending, setAutoLoginPending] = useState(() => skipLogin)
  const [autoLoginError, setAutoLoginError] = useState<string | null>(null)
  const [autoLoginRetry, setAutoLoginRetry] = useState(0)

  useEffect(() => {
    if (!skipLogin) {
      setAutoLoginPending(false)
      return
    }

    let cancelled = false

    async function ensureDevSession(): Promise<void> {
      setAutoLoginPending(true)
      setAutoLoginError(null)
      const st = useAuthStore.getState()
      const current = st.token

      if (current && !isAccessExpiringSoon(current, 30_000)) {
        if (!cancelled) setAutoLoginPending(false)
        return
      }

      if (current && st.refreshToken) {
        try {
          await st.refreshSession()
          if (!cancelled) setAutoLoginPending(false)
          return
        } catch {
          // refreshSession 在 skip-login 下会尝试 performAutoLogin；仍失败则继续显式登录
        }
      }

      const { email } = autoLoginCredentials()
      log.info('auto login', { email })
      try {
        const r = await performAutoLogin()
        if (!cancelled) st.setSession(r)
      } catch (err) {
        if (!cancelled) {
          setAutoLoginError(formatApiError(err))
        }
        log.error('auto login failed', { err: err instanceof Error ? err.message : String(err) })
      } finally {
        if (!cancelled) setAutoLoginPending(false)
      }
    }

    void ensureDevSession()
    return () => {
      cancelled = true
    }
  }, [skipLogin, autoLoginRetry])

  // 打开 WebUI（鉴权就绪）时刷新插件发现槽位一次；token 续期不再重复触发
  const slotsRefreshedRef = useRef(false)
  useEffect(() => {
    if (!token || slotsRefreshedRef.current) return
    slotsRefreshedRef.current = true
    void pluginHubApi.refreshSlots().catch((err) => {
      log.warn('plugin slots refresh failed', {
        err: err instanceof Error ? err.message : String(err),
      })
    })
  }, [token])

  if (!token) {
    if (autoLoginPending) {
      return (
        <div className="flex h-screen items-center justify-center bg-gray-50 text-sm text-gray-600">
          正在自动登录…
        </div>
      )
    }
    if (skipLogin && autoLoginError) {
      return (
        <div className="flex h-screen flex-col items-center justify-center gap-3 bg-gray-50 px-6 text-center text-sm text-gray-700">
          <p className="text-red-600">自动登录失败：{autoLoginError}</p>
          <p className="text-gray-500">
            请确认 auth-service 已启动，且账号 {autoLoginCredentials().email} 已注册。
          </p>
          <button
            type="button"
            className="rounded bg-gray-900 px-4 py-2 text-white"
            onClick={() => {
              useAuthStore.getState().logout()
              setAutoLoginRetry((n) => n + 1)
            }}
          >
            重试自动登录
          </button>
        </div>
      )
    }
    return <LoginPage />
  }
  return (
    <AppLayout>
      {view === 'settings' && <SettingsPage />}
      {view === 'plugins' && <PluginsPage />}
      {view === 'workflows' && <WorkflowsPage />}
      {view === 'sessions' && <SessionsPage />}
      <div className={view === 'chat' ? 'h-full' : 'hidden'}>
        <ChatPage />
      </div>
    </AppLayout>
  )
}
