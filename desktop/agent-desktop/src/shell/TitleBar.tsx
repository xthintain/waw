import { getCurrentWindow } from '@tauri-apps/api/window'
import { useEffect, useState } from 'react'
import { isTauriRuntime } from './isTauri'
import { UiSlot } from '../plugin/UiSlot'
import { Mark } from '../sidebar/Mark'

function MinimizeIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path d="M2 6h8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}

function MaximizeIcon({ restored }: { restored: boolean }) {
  if (restored) {
    return (
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
        <path
          d="M3.5 4.5h5v5h-5zM4.5 3.5h5v5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
      </svg>
    )
  }
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <rect
        x="2.5"
        y="2.5"
        width="7"
        height="7"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        rx="0.5"
      />
    </svg>
  )
}

function CloseIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path
        d="M3 3l6 6M9 3l-6 6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function TitleBar() {
  const [active, setActive] = useState(false)
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    if (!isTauriRuntime()) return
    setActive(true)
    const win = getCurrentWindow()
    void win.isMaximized().then(setMaximized)
    let unlisten: (() => void) | undefined
    void win
      .onResized(() => {
        void win.isMaximized().then(setMaximized)
      })
      .then((fn) => {
        unlisten = fn
      })
    return () => {
      unlisten?.()
    }
  }, [])

  // Windows drops the window's rounded corners while maximized; the CSS frame
  // follows the same shape (styles/app-shell.css), so it has to know.
  useEffect(() => {
    if (!active) return
    document.documentElement.dataset.maximized = maximized ? 'true' : 'false'
  }, [active, maximized])

  // Not a Tauri window (browser dev): there is no native chrome to drive, but
  // the slot stays mounted so a plugin can still supply its own title bar.
  if (!active) return <UiSlot id="titlebar" />

  const win = getCurrentWindow()

  return (
    <UiSlot id="titlebar">
      <header className="titlebar">
        <UiSlot id="titlebar.title">
          <div className="titlebar-title" data-tauri-drag-region>
            {/* The sidebar already exposes the product name; this copy is
                decorative, so hide the mark's role/aria-label here. */}
            <span aria-hidden="true">
              <Mark />
            </span>
            <span>WAW</span>
          </div>
        </UiSlot>
        <UiSlot id="titlebar.controls">
          <div className="titlebar-controls">
            <button
              type="button"
              className="titlebar-btn"
              aria-label="最小化"
              onClick={() => void win.minimize()}
            >
              <MinimizeIcon />
            </button>
            <button
              type="button"
              className="titlebar-btn"
              aria-label={maximized ? '还原' : '最大化'}
              onClick={() => void win.toggleMaximize()}
            >
              <MaximizeIcon restored={maximized} />
            </button>
            <button
              type="button"
              className="titlebar-btn titlebar-btn-close"
              aria-label="关闭"
              onClick={() => void win.close()}
            >
              <CloseIcon />
            </button>
          </div>
        </UiSlot>
      </header>
    </UiSlot>
  )
}
