// 节点对话「功能」浮层：挂到 document.body，避免被对话卡片 overflow 裁切、避免打开当次点击落到遮罩上立刻关掉。
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import type { PluginHubEntry, RemoteTarget, WorkspaceSettings } from '@waw/shared-types'
import {
  formatApiError,
  pluginHubApi,
  remoteTargetsApi,
  sessionsApi,
  settingsApi,
} from '../../services/api'
import type { ChatRunStatus } from '../../components/chat/ChatStatusBar'
import { ModelsHub } from '../models/ModelsHub'
import { SelectMenu } from '../ui/SelectMenu'

const BACKDROP_ARM_MS = 280

function formatTokenCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1000) return `${Math.round(n / 1000)}k`
  return String(n)
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  const s = ms / 1000
  if (s < 60) return `${s.toFixed(1)}s`
  const m = Math.floor(s / 60)
  const rest = Math.round(s % 60)
  return `${m}:${String(rest).padStart(2, '0')}`
}

export function TreeChatMoreSheet({
  open,
  onClose,
  sessionId,
  runStatus,
  remoteTargetId,
  onRemoteBound,
  connected,
  connError,
  onRetryConnection,
  email,
  onLogout,
  disabled,
  anchorRef,
}: {
  open: boolean
  onClose: () => void
  sessionId: string | null
  runStatus: ChatRunStatus | null
  remoteTargetId: string | null
  onRemoteBound: (id: string | null) => void
  connected: boolean
  connError: string | null
  onRetryConnection: () => void
  email?: string
  onLogout: () => void
  disabled?: boolean
  anchorRef?: RefObject<HTMLButtonElement | null>
}) {
  const titleId = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  const [shown, setShown] = useState(open)
  const [entered, setEntered] = useState(false)
  const [armed, setArmed] = useState(false)
  const [anchorBox, setAnchorBox] = useState<{ right: number; bottom: number } | null>(null)
  const [loading, setLoading] = useState(false)
  const [plugins, setPlugins] = useState<PluginHubEntry[]>([])
  const [targets, setTargets] = useState<RemoteTarget[]>([])
  const [settings, setSettings] = useState<WorkspaceSettings | null>(null)
  const [remoteBusy, setRemoteBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [page, setPage] = useState<'session' | 'models' | 'tools'>('session')

  const reload = useCallback(async (): Promise<void> => {
    setLoading(true)
    setErr(null)
    try {
      const [p, t, s] = await Promise.all([
        pluginHubApi.list().catch(() => [] as PluginHubEntry[]),
        remoteTargetsApi.list().catch(() => [] as RemoteTarget[]),
        settingsApi.get().catch(() => null),
      ])
      setPlugins(p)
      setTargets(t)
      setSettings(s)
    } catch (e) {
      setErr(formatApiError(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (open) {
      setShown(true)
      void reload()
      const arm = window.setTimeout(() => setArmed(true), BACKDROP_ARM_MS)
      return () => window.clearTimeout(arm)
    }
    setArmed(false)
    setEntered(false)
    const hide = window.setTimeout(() => setShown(false), 220)
    return () => window.clearTimeout(hide)
  }, [open, reload])

  useLayoutEffect(() => {
    if (!shown || !open) {
      setEntered(false)
      return
    }
    const id = window.requestAnimationFrame(() => setEntered(true))
    return () => window.cancelAnimationFrame(id)
  }, [shown, open])

  useLayoutEffect(() => {
    if (!shown) return
    const place = (): void => {
      const el = anchorRef?.current
      if (!el) {
        setAnchorBox(null)
        return
      }
      const r = el.getBoundingClientRect()
      setAnchorBox({
        right: Math.max(12, window.innerWidth - r.right),
        bottom: Math.max(12, window.innerHeight - r.top + 10),
      })
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [shown, anchorRef])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!shown || typeof document === 'undefined') return null

  const pct =
    runStatus && runStatus.limitTokens > 0
      ? Math.min(100, Math.round((runStatus.usedTokens / runStatus.limitTokens) * 100))
      : 0

  return createPortal(
    <div
      className={`gemini-theme g-sheet${armed ? ' is-armed' : ''}${entered ? ' is-open' : ''}`}
      role="presentation"
    >
      <div
        className="g-sheet__backdrop"
        aria-hidden
        onPointerDown={(e) => {
          e.preventDefault()
          if (!armed) return
          onClose()
        }}
      />
      <div
        ref={panelRef}
        className="g-sheet__panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        style={anchorBox ?? undefined}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="g-sheet__head">
          <h2 id={titleId}>功能</h2>
          <button type="button" className="g-sheet__close" onClick={onClose}>
            完成
          </button>
        </div>
        {err ? <p className="g-sheet__err">{err}</p> : null}
        {loading ? <p className="g-sheet__hint">读取工作区配置…</p> : null}

        <div className="g-sheet__tabs" role="tablist" aria-label="功能分页">
          {(
            [
              ['session', '会话'],
              ['models', '模型'],
              ['tools', '工具'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={page === id}
              id={`${titleId}-${id}`}
              aria-controls={`${titleId}-panel`}
              className="g-sheet__tab"
              onClick={() => setPage(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div
          className="g-sheet__page"
          role="tabpanel"
          id={`${titleId}-panel`}
          aria-labelledby={`${titleId}-${page}`}
        >
          {page === 'session' ? (
            <>
              <section className="g-sheet__sec">
                <h3>连接</h3>
                <p>
                  {connected ? '已连接' : (connError ?? '未连接')}
                  {email ? ` · ${email}` : ''}
                </p>
                {!connected ? (
                  <button type="button" className="g-sheet__btn" onClick={onRetryConnection}>
                    重试连接
                  </button>
                ) : null}
                <button
                  type="button"
                  className="g-sheet__btn g-sheet__btn--ghost"
                  onClick={onLogout}
                >
                  登出
                </button>
              </section>

              <section className="g-sheet__sec">
                <h3>上下文</h3>
                {runStatus ? (
                  <>
                    <div className="g-sheet__meter" aria-hidden>
                      <span style={{ width: `${pct}%` }} />
                    </div>
                    <p>
                      {formatTokenCount(runStatus.usedTokens)} /{' '}
                      {formatTokenCount(runStatus.limitTokens)}
                      {runStatus.compressed ? ' · 已压缩' : ''}
                      {runStatus.compressing ? ' · 压缩中' : ''}
                      {runStatus.running ? ` · 本轮 ${formatDuration(runStatus.elapsedMs)}` : ''}
                    </p>
                  </>
                ) : (
                  <p>发送消息后显示用量。默认阈值与工作区相同。</p>
                )}
              </section>

              <section className="g-sheet__sec">
                <h3>执行面</h3>
                {!sessionId || sessionId === 'new' ? (
                  <p>建立会话后可绑定远程。</p>
                ) : (
                  <SelectMenu
                    className="g-sheet__select-wrap"
                    aria-label="远程执行目标"
                    portal
                    placement="top"
                    disabled={disabled || remoteBusy}
                    value={remoteTargetId ?? ''}
                    placeholder="本机"
                    options={[
                      { value: '', label: '本机' },
                      ...targets.map((t) => ({ value: t.id, label: t.name })),
                    ]}
                    onChange={(v) => {
                      void (async () => {
                        setRemoteBusy(true)
                        setErr(null)
                        try {
                          const id = v || null
                          await sessionsApi.updateMeta(sessionId, { remoteTargetId: id })
                          if (id) {
                            try {
                              await remoteTargetsApi.test(id)
                            } catch {
                              // 绑定仍成功
                            }
                          }
                          onRemoteBound(id)
                        } catch (err) {
                          setErr(formatApiError(err))
                        } finally {
                          setRemoteBusy(false)
                        }
                      })()
                    }}
                  />
                )}
                {runStatus?.gitBranch ? <p>Git {runStatus.gitBranch}</p> : null}
                {runStatus?.workspaceName ? <p>项目 {runStatus.workspaceName}</p> : null}
              </section>

              <section className="g-sheet__sec">
                <h3>设置</h3>
                <p>工作区根：{settings?.workspaceRoot || '（与工作区设置相同）'}</p>
                <p>
                  Shell 白名单 {settings?.shell.whitelist.length ?? 0} 条 · 黑名单{' '}
                  {settings?.shell.blacklist.length ?? 0} 条
                </p>
              </section>
            </>
          ) : null}

          {page === 'models' ? (
            <section className="g-sheet__sec">
              <h3>提供商与模型</h3>
              <ModelsHub compact />
            </section>
          ) : null}

          {page === 'tools' ? (
            <section className="g-sheet__sec">
              <h3>工具与插件</h3>
              {plugins.length === 0 ? (
                <p>还没有已安装的工具。工作区「工具」页可安装；此处列表同源。</p>
              ) : (
                <ul className="g-sheet__list">
                  {plugins.map((p) => (
                    <li key={p.id}>
                      <span>{p.name}</span>
                      <span>{p.kind}</span>
                      <span>{p.status}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : null}
        </div>
      </div>
    </div>,
    document.body,
  )
}
