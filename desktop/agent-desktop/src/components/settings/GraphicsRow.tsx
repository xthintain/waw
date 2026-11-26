import { isTauri } from '@tauri-apps/api/core'
import { useEffect, useState } from 'react'
import {
  fetchGraphicsPrefs,
  graphicsSupported,
  restartDesktopApp,
  setWebkitDmabuf,
  type GraphicsPrefs,
} from '../../settings/desktop-graphics'

/**
 * Settings → 通用 → 硬件加速.
 *
 * WebKitGTK's DMABUF path is faster but can break rendering on some Wayland /
 * driver combinations. The app defaults to the safe software path; this row is
 * the opt-in, persisted where Rust can read it before the webview starts.
 */
export function GraphicsRow() {
  const supported = graphicsSupported()
  const [prefs, setPrefs] = useState<GraphicsPrefs | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!supported) return
    let alive = true
    void fetchGraphicsPrefs()
      .then((next) => {
        if (alive) setPrefs(next)
      })
      .catch((err: unknown) => {
        if (alive) setError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      alive = false
    }
  }, [supported])

  if (!supported) {
    // A browser dev session keeps the label-only placeholder (the preference
    // lives in the shell, not in localStorage); the Windows shell hides the row
    // outright, because WebView2 has no renderer to switch. Rust's `supported`
    // is the authority once it answers.
    if (isTauri()) return null
    return (
      <div className="settings-row">
        <div className="settings-row-copy">
          <span className="settings-row-label">硬件加速</span>
        </div>
      </div>
    )
  }

  if (prefs?.supported === false) return null

  const enabled = prefs?.webkitDmabuf ?? false
  const locked = Boolean(prefs?.envOverride)
  const toggle = async () => {
    if (locked || busy) return
    setBusy(true)
    setError(null)
    try {
      setPrefs(await setWebkitDmabuf(!enabled))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="settings-row">
      <div className="settings-row-copy">
        <span className="settings-row-label">硬件加速（WebKit DMABUF）</span>
        <span className="settings-row-note">
          {locked
            ? `已由环境变量 WAW_WEBKIT_DMABUF=${prefs?.envOverride} 接管，修改此项无效`
            : prefs?.fallback
              ? prefs.fallback
              : prefs?.restartRequired
                ? '已保存；重启应用后生效'
                : ''}
        </span>
        {error ? <span className="settings-row-note settings-error">{error}</span> : null}
      </div>
      <div className="settings-row-control">
        {prefs?.restartRequired ? (
          <button
            type="button"
            className="btn ghost"
            onClick={() => void restartDesktopApp()}
            title="重启以应用硬件加速设置"
          >
            立即重启
          </button>
        ) : null}
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label="硬件加速"
          className={enabled ? 'switch on' : 'switch'}
          disabled={locked || busy || prefs == null}
          onClick={() => void toggle()}
        >
          <span />
        </button>
      </div>
    </div>
  )
}
