import { useSyncExternalStore } from 'react'
import { getHostStatus, setHostStatus, subscribeHostStatus } from './host-status'
import { restartTuiHost } from './tui-host-api'
import { isTauriRuntime } from '../shell/isTauri'

const PHASE_TEXT = {
  starting: '正在连接 TUI 宿主…',
  unavailable: 'TUI 宿主未响应',
  restarting: '正在重启 TUI 宿主…',
  connected: '',
} as const

/**
 * A thin bar between the title bar and the workspace while the host is not
 * reachable. Without it the app looks merely empty (or stuck on fixtures) and
 * the only way to find out is to read the supervisor log.
 */
export function HostStatusBar() {
  const status = useSyncExternalStore(subscribeHostStatus, getHostStatus, getHostStatus)
  // The first probe failing once is the normal cold start; do not flash.
  if (status.phase === 'connected') return null
  if (status.phase === 'starting' && status.attempt < 2) return null

  const text = PHASE_TEXT[status.phase] || status.message || 'TUI 宿主不可用'
  const detail =
    status.message && status.message !== text && status.phase !== 'unavailable'
      ? ` · ${status.message}`
      : ''
  return (
    <div className="host-status" role="status" aria-live="polite" data-phase={status.phase}>
      <span className="host-status-text">
        {text}
        {detail}
      </span>
      <span className="host-status-base" title="宿主地址">
        {status.base}
      </span>
      {isTauriRuntime() ? (
        // Never disabled: the state it was disabled in — "正在重启 TUI 宿主…" —
        // is exactly the one where the automatic attempt had gone nowhere and
        // the user needed to ask again. A second ask is cheap (the shell adopts
        // a host that came up in the meantime).
        <button
          type="button"
          className="host-status-retry"
          onClick={() => {
            setHostStatus({ phase: 'restarting', message: '正在重启 TUI 宿主…' })
            void restartTuiHost()
          }}
        >
          重启宿主
        </button>
      ) : null}
    </div>
  )
}
