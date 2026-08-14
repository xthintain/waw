// 登录/注册页：本地账号。登录成功后写入 auth store，App 切换到聊天页。
import { useState } from 'react'
import { authApi } from '../services/api'
import { useAuthStore } from '../stores/auth.store'
import { createLogger } from '../shared/logger'

const log = createLogger('LoginPage')

type Mode = 'login' | 'register'

export function LoginPage() {
  const setSession = useAuthStore((s) => s.setSession)
  const [mode, setMode] = useState<Mode>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  async function submit(e: React.FormEvent): Promise<void> {
    e.preventDefault()
    setError(null)
    setLoading(true)
    log.info('submit', { mode, email })
    try {
      const result =
        mode === 'login'
          ? await authApi.login(email, password)
          : await authApi.register(email, password)
      log.info('submit ok', { mode, userId: result.userId })
      setSession(result)
    } catch (err) {
      const msg = err instanceof Error ? err.message : '操作失败'
      log.error('submit failed', { mode, email, err: msg })
      setError(msg)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-[linear-gradient(180deg,#f7efe6_0%,#fffaf5_45%)]">
      <form onSubmit={submit} className="ui-card w-80 space-y-4 p-6">
        <h1 className="text-xl font-semibold text-[var(--color-ink)]">Agent 工作区</h1>
        <p className="text-sm text-[var(--color-ink-muted)]">
          {mode === 'login' ? '登录到你的工作区' : '创建账号'}
        </p>

        <label className="block text-sm">
          <span className="text-[var(--color-ink-muted)]">邮箱</span>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="ui-field mt-1"
            placeholder="you@example.com"
            autoComplete="email"
          />
        </label>

        <label className="block text-sm">
          <span className="text-[var(--color-ink-muted)]">密码（≥8 位，含字母与数字）</span>
          <input
            type="password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="ui-field mt-1"
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
          />
        </label>

        {error && (
          <p className="text-sm text-red-600" role="alert">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={loading}
          className="ui-btn-primary w-full disabled:opacity-50"
        >
          {loading ? '处理中…' : mode === 'login' ? '登录' : '注册'}
        </button>

        <button
          type="button"
          onClick={() => {
            setMode(mode === 'login' ? 'register' : 'login')
            setError(null)
          }}
          className="w-full text-sm text-[var(--color-ink-muted)] underline"
        >
          {mode === 'login' ? '没有账号？去注册' : '已有账号？去登录'}
        </button>
      </form>
    </div>
  )
}
