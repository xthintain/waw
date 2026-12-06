import { Component, StrictMode, type ErrorInfo, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { initBrowserBridge } from './browser/browser-store'
// Registers the built-in browser plugin before the first render, so its pane,
// stage tab, command, slash and settings section exist from boot.
import './browser/register'
// Registers the built-in GitHub ecosystem discovery plugin (/discover, dock pane, settings).
import './github-discover/register'
import { installFocusModality } from './lib/focus-modality'
import { applyAppearanceTheme } from './settings/apply-appearance'
import { isTauriRuntime } from './shell/isTauri'
import { DesktopProvider } from './store'
import './styles.css'
import './sidebar/focus.css'
import './overlays.css'
import './shell/shell.css'

// Apply zoom/theme before first paint so uiZoom>1 cannot clip the composer.
applyAppearanceTheme()
installFocusModality()
// A page reload leaves the native browser child alive; hide it and reconcile
// its address before the new UI paints.
initBrowserBridge()
// The rounded window frame is a Tauri-window shape (styles/app-shell.css);
// plain-browser dev keeps the square viewport.
if (isTauriRuntime()) document.documentElement.dataset.tauri = ''

const root = document.getElementById('root')
if (!root) throw new Error('root missing')

class BootErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // eslint-disable-next-line no-console -- boot failure must reach the console
    console.error('[desktop boot]', error, info.componentStack)
  }

  render() {
    if (this.state.error) {
      return (
        <pre
          style={{
            padding: 24,
            whiteSpace: 'pre-wrap',
            color: '#9b3b3b',
            font: '13px/1.45 ui-monospace, monospace',
          }}
        >
          {this.state.error.stack || this.state.error.message}
        </pre>
      )
    }
    return this.props.children
  }
}

try {
  createRoot(root).render(
    <StrictMode>
      <BootErrorBoundary>
        <DesktopProvider>
          <App />
        </DesktopProvider>
      </BootErrorBoundary>
    </StrictMode>,
  )
  root.dataset.booted = '1'
} catch (err) {
  // eslint-disable-next-line no-console -- boot failure must reach the console
  console.error('[desktop boot]', err)
  // Build the node instead of interpolating into HTML: a boot error can carry
  // a message from plugin code, and this screen must not execute it.
  const pre = document.createElement('pre')
  pre.style.cssText =
    'padding:24px;white-space:pre-wrap;color:#9b3b3b;font:13px/1.45 ui-monospace,monospace'
  pre.textContent = String(err instanceof Error ? err.stack || err.message : err)
  root.replaceChildren(pre)
}
