// 应用根：未鉴权 → 登录页（或 VITE_SKIP_LOGIN 自动登录）；已鉴权 → 布局。
import { useEffect, useRef, useState } from 'react'
import { ViewHost, ViewPane } from './components/ui/ViewPane'
import { AppLayout } from './layouts/AppLayout'
import { autoLoginCredentials, isSkipLoginEnabled, performAutoLogin } from './lib/auto-login'
import { ChatPage } from './pages/ChatPage'
import { LoginPage } from './pages/LoginPage'
import { PluginsPage } from './pages/PluginsPage'
import { SessionsPage } from './pages/SessionsPage'
import { SettingsPage } from './pages/SettingsPage'
import { EngineeringTreePage } from './components/engineering-tree/EngineeringTreePage'
import { TreeConversationPage } from './components/engineering-tree/TreeConversationPage'
import { WorkflowsPage } from './pages/WorkflowsPage'
import { formatApiError, pluginHubApi } from './services/api'
import { getAgentWs } from './services/agent-ws'
import { GlobalHitlModal } from './components/GlobalHitlModal'
import { isAccessExpiringSoon, useAuthStore } from './stores/auth.store'
import { type AppView, useUiStore } from './stores/ui.store'
import { viewFromPath } from './lib/app-route'
import { useLiveRunsStore } from './stores/live-runs.store'
import { createLogger } from './shared/logger'
import './styles/gemini-tree.css'
import './styles/gemini-tree-widgets.css'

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

  // 已登录：进入页面先确保 access 新鲜（后台 keepalive 由 auth.store 维护）
  useEffect(() => {
    if (!token) return
    void useAuthStore
      .getState()
      .ensureFreshAccessToken()
      .catch((err) => {
        log.warn('boot ensureFresh failed', {
          err: err instanceof Error ? err.message : String(err),
        })
      })
  }, [token])

  // 打开 WebUI（鉴权就绪）时刷新插件激活集一次；token 续期不再重复触发
  const slotsRefreshedRef = useRef(false)
  useEffect(() => {
    if (!token || slotsRefreshedRef.current) return
    slotsRefreshedRef.current = true
    void pluginHubApi.refreshSlots().catch((err) => {
      log.warn('plugin activations refresh failed', {
        err: err instanceof Error ? err.message : String(err),
      })
    })
  }, [token])

  // 全局 WS 订阅：确保连接存在，并把 HITL 事件写入全局 store（任意页弹窗）。
  // 注意：不接管 run 流式事件（仍由 ChatPage 处理），此处只兜底 HITL + 保持连接/断线重连。
  useEffect(() => {
    if (!token) return
    const ws = getAgentWs()
    let cancelled = false
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null

    const connect = (): void => {
      void useAuthStore
        .getState()
        .ensureFreshAccessToken()
        .then((access) => {
          if (!cancelled && access) ws.connect(access)
        })
        .catch(() => undefined)
    }

    connect()
    const unsub = ws.subscribe({
      onOpen: () => {
        // 断线重连后主动对账：触发侧栏 reload（服务端权威 running 列表），
        // 并给当前可见会话发 sync 刷新运行态/上下文。修复「部署重启后会话永久显示运行中」。
        useUiStore.getState().bumpSessionList()
        const sid = useUiStore.getState().activeSessionId
        if (sid && sid !== 'new') {
          ws.send({ type: 'sync', sessionId: sid })
        }
      },
      onEvent: (e) => {
        if (e.type === 'human_in_the_loop') {
          const hitl = {
            callId: e.callId,
            prompt: e.prompt,
            sessionId: e.sessionId,
            kind: e.kind,
            options: e.options,
            shell: e.shell,
            workspace: e.workspace,
            plan: e.plan,
            present: e.present,
          }
          useUiStore.getState().setGlobalHitl(hitl)
          if (e.kind === 'present' && e.sessionId) {
            useUiStore.getState().openChatSession(e.sessionId)
          }
        }
        if (e.type === 'hitl_resolved') {
          useUiStore.getState().clearGlobalHitlByCallId(e.callId)
        }
        // 全局运行态：run 结束（无论在哪一页/哪个会话）无条件更新，避免「对话已结束仍显示运行中」
        if (e.type === 'run_ended') {
          const store = useLiveRunsStore.getState()
          store.markFinished(e.sessionId, { interrupted: e.outcome === 'interrupted' })
          store.clearContext(e.sessionId)
        }
      },
      onClose: () => {
        if (cancelled) return
        // 短暂断线后自动重连；服务端 run 后台续跑，sync 时经 activeRun 再挂上
        if (reconnectTimer) clearTimeout(reconnectTimer)
        reconnectTimer = setTimeout(connect, 800)
      },
    })
    return () => {
      cancelled = true
      if (reconnectTimer) clearTimeout(reconnectTimer)
      unsub()
    }
  }, [token])

  useEffect(() => {
    const apply = (): void => {
      const next = viewFromPath(window.location.pathname)
      if (useUiStore.getState().view !== next) {
        useUiStore.getState().setView(next, { history: 'none' })
      }
    }
    apply()
    window.addEventListener('popstate', apply)
    return () => window.removeEventListener('popstate', apply)
  }, [])

  if (!token) {
    if (autoLoginPending) {
      return (
        <div className="flex h-screen items-center justify-center bg-[var(--color-surface)] text-sm text-[var(--color-ink-muted)]">
          正在自动登录…
        </div>
      )
    }
    if (skipLogin && autoLoginError) {
      return (
        <div className="flex h-screen flex-col items-center justify-center gap-3 bg-[var(--color-surface)] px-6 text-center text-sm text-[var(--color-ink)]">
          <p className="text-red-600">自动登录失败：{autoLoginError}</p>
          <p className="text-[var(--color-ink-muted)]">
            请确认 auth-service 已启动，且账号 {autoLoginCredentials().email} 已注册。
          </p>
          <button
            type="button"
            className="ui-btn-primary"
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
  if (view === 'trees') {
    // 工程树 = 独立全屏树状图（不带工作区侧栏），与节点对话页同一套 Gemini 主题。
    return (
      <div className="gemini-theme h-screen w-full overflow-hidden bg-[#f8fafd] transition-opacity duration-300 ease-out">
        <EngineeringTreePage />
        <GlobalHitlModal />
      </div>
    )
  }
  if (view === 'treeChat') {
    return (
      <div className="gemini-theme h-screen w-full overflow-hidden bg-[#f8fafd] transition-opacity duration-300 ease-out">
        <TreeConversationPage />
        <GlobalHitlModal />
      </div>
    )
  }
  return (
    <AppLayout>
      <AppViews view={view} />
      <GlobalHitlModal />
    </AppLayout>
  )
}

/** 侧栏切页：首次访问再挂载，之后保活 + 淡入淡出，避免整页重载的先后感 */
function AppViews({ view }: { view: AppView }) {
  const [seen, setSeen] = useState<ReadonlySet<AppView>>(() => new Set<AppView>(['chat', view]))

  useEffect(() => {
    setSeen((prev) => {
      if (prev.has(view)) return prev
      const next = new Set(prev)
      next.add(view)
      return next
    })
  }, [view])

  return (
    <ViewHost>
      {seen.has('settings') ? (
        <ViewPane active={view === 'settings'}>
          <SettingsPage />
        </ViewPane>
      ) : null}
      {seen.has('plugins') ? (
        <ViewPane active={view === 'plugins'}>
          <PluginsPage />
        </ViewPane>
      ) : null}
      {seen.has('workflows') ? (
        <ViewPane active={view === 'workflows'}>
          <WorkflowsPage />
        </ViewPane>
      ) : null}
      {seen.has('sessions') ? (
        <ViewPane active={view === 'sessions'}>
          <SessionsPage />
        </ViewPane>
      ) : null}
      <ViewPane active={view === 'chat'}>
        <div className="h-full min-h-0">
          <ChatPage />
        </div>
      </ViewPane>
    </ViewHost>
  )
}
