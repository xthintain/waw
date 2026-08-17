import { useCallback, useEffect, useState } from 'react'
import type { RemoteTarget } from '@waw/shared-types'
import { formatApiError, remoteTargetsApi, sessionsApi } from '../../services/api'

/** 会话绑定 / 解绑 SSH 远程目标 */
export function SessionRemoteBind({
  sessionId,
  remoteTargetId,
  disabled,
  onBound,
}: {
  sessionId?: string | null
  remoteTargetId?: string | null
  disabled?: boolean
  onBound?: (remoteTargetId: string | null) => void
}) {
  const [targets, setTargets] = useState<RemoteTarget[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const reload = useCallback(async () => {
    try {
      setTargets(await remoteTargetsApi.list())
    } catch {
      setTargets([])
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  if (!sessionId || sessionId === 'new') return null

  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="text-[var(--color-ink-muted)]">远程</span>
      <select
        className="ui-field !py-1 text-xs"
        disabled={disabled || busy}
        value={remoteTargetId ?? ''}
        onChange={(e) => {
          const v = e.target.value
          void (async () => {
            setBusy(true)
            setErr(null)
            try {
              const id = v || null
              await sessionsApi.updateMeta(sessionId, { remoteTargetId: id })
              if (id) {
                try {
                  await remoteTargetsApi.test(id)
                } catch {
                  // 绑定仍成功；测试失败只提示
                }
              }
              onBound?.(id)
            } catch (e) {
              setErr(formatApiError(e))
            } finally {
              setBusy(false)
            }
          })()
        }}
      >
        <option value="">本机</option>
        {targets.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </select>
      {err && <span className="text-red-600">{err}</span>}
    </div>
  )
}
