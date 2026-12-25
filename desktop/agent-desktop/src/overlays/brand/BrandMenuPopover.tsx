import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  getHolographicUi,
  getHolographicUiVersion,
  closePopover,
  subscribeHolographicUi,
} from '../../agent/holographic-ui-store'
import { getHostStatus, subscribeHostStatus } from '../../agent/host-status'
import { getTuiHostBase, restartTuiHost } from '../../agent/tui-host-api'
import { BrowserSettings } from '../../browser/BrowserSettings'
import { GeneralPanel } from '../../components/settings/GeneralPanel'
import { Section } from '../../components/settings/SettingsRow'
import { UiSlot } from '../../plugin/UiSlot'

type BrandTab = 'general' | 'browser' | 'about'

const PHASE_LABEL: Record<string, string> = {
  starting: '启动中',
  connected: '已连接',
  unavailable: '不可用',
  restarting: '重启中',
}

/**
 * Compact system preferences & diagnostics popover opened from `BrandMark`.
 *
 * Hosts `GeneralPanel`, `BrowserSettings`, TUI host diagnostics / restart, and
 * the `settings.about` slot without opening a fullscreen Settings dialog.
 */
export function BrandMenuPopover() {
  useSyncExternalStore(subscribeHolographicUi, getHolographicUiVersion, getHolographicUiVersion)
  const open = getHolographicUi().activePopover === 'brand'
  const hostStatus = useSyncExternalStore(subscribeHostStatus, getHostStatus, getHostStatus)
  const [tab, setTab] = useState<BrandTab>('general')
  const [restarting, setRestarting] = useState(false)
  const [restartNote, setRestartNote] = useState('')
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointer = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (rootRef.current?.contains(target)) return
      if (target.closest('.thread-brand-btn')) return
      closePopover()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      closePopover()
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  if (!open) return null

  const handleRestart = async () => {
    setRestarting(true)
    setRestartNote('')
    try {
      const ok = await restartTuiHost()
      setRestartNote(ok ? '已发送重启指令' : '当前运行环境不支持直接重启（请手动重启宿主）')
    } finally {
      setRestarting(false)
    }
  }

  return (
    <div
      ref={rootRef}
      className="brand-menu-popover"
      role="dialog"
      aria-label="系统偏好与关于"
      onMouseDown={(event) => event.stopPropagation()}
    >
      <header className="brand-menu-head">
        <strong>系统偏好与关于</strong>
        <button
          type="button"
          className="cap-icon-btn"
          aria-label="关闭"
          onClick={() => closePopover()}
        >
          ×
        </button>
      </header>

      <nav className="brand-menu-tabs" role="tablist" aria-label="系统偏好分页">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'general'}
          className={tab === 'general' ? 'brand-menu-tab on' : 'brand-menu-tab'}
          onClick={() => setTab('general')}
        >
          通用
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'browser'}
          className={tab === 'browser' ? 'brand-menu-tab on' : 'brand-menu-tab'}
          onClick={() => setTab('browser')}
        >
          浏览器
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'about'}
          className={tab === 'about' ? 'brand-menu-tab on' : 'brand-menu-tab'}
          onClick={() => setTab('about')}
        >
          宿主与关于
        </button>
      </nav>

      <div className="brand-menu-body">
        {tab === 'general' ? (
          <UiSlot id="settings.general">
            <GeneralPanel />
          </UiSlot>
        ) : null}

        {tab === 'browser' ? <BrowserSettings /> : null}

        {tab === 'about' ? (
          <>
            <div className="brand-host-card">
              <div className="brand-host-row">
                <span>宿主状态</span>
                <span>
                  <i className={hostStatus.phase === 'connected' ? 'dot on' : 'dot'} aria-hidden />{' '}
                  {PHASE_LABEL[hostStatus.phase] ?? hostStatus.phase}（尝试 {hostStatus.attempt}）
                </span>
              </div>
              <div className="brand-host-row">
                <span>宿主地址</span>
                <code>{getTuiHostBase()}</code>
              </div>
              {hostStatus.message ? <p className="cap-inline-err">{hostStatus.message}</p> : null}
              <div className="brand-host-actions">
                <button
                  type="button"
                  className="btn ghost"
                  disabled={restarting}
                  onClick={() => void handleRestart()}
                >
                  {restarting ? '重启中…' : '重启 TUI 宿主'}
                </button>
                {restartNote ? <span className="settings-row-note">{restartNote}</span> : null}
              </div>
            </div>

            <UiSlot id="settings.about">
              <Section title="关于">
                <div className="settings-row">
                  <span className="settings-row-label">版本</span>
                  <span className="settings-row-value">{__APP_VERSION__}</span>
                </div>
                <div className="settings-row">
                  <span className="settings-row-label">仓库</span>
                  <span className="settings-row-value">xthintain/waw</span>
                </div>
                <div className="settings-row">
                  <span className="settings-row-label">运行时</span>
                  <span className="settings-row-value">{getTuiHostBase()}（kernelFeed）</span>
                </div>
              </Section>
            </UiSlot>
          </>
        ) : null}
      </div>
    </div>
  )
}
