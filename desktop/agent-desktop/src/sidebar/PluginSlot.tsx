import { Component, useEffect, useSyncExternalStore, type ErrorInfo, type ReactNode } from 'react'
import {
  getSurfaces,
  patchSurface,
  renderOf,
  subscribeSurfaces,
  type MountedSurface,
} from '../plugin/backend/surface-store'

/**
 * The left-rail slot where plugins mount panels.
 *
 * Reads the backend's surface store (loader → host → store); a render function
 * is looked up at display time from the render-registry, so the store stays
 * serializable — the same split the TUI draws between its reducer and registry.
 */
/** Plugin-owned modal. The desktop only supplies the backdrop. */
export function PluginOverlays() {
  const surfaces = useSyncExternalStore(subscribeSurfaces, getSurfaces, getSurfaces)
  // Closed overlays stay mounted (hidden) so `api.open` restores their state.
  const overlays = surfaces.filter((item) => item.slot === 'overlay')
  if (overlays.length === 0) return null
  return (
    <>
      {overlays.map((surface) => (
        <PluginOverlay key={surface.uiId} surface={surface} />
      ))}
    </>
  )
}

function PluginOverlay({ surface }: { surface: MountedSurface }) {
  const render = renderOf(surface.uiId)
  const close = () => patchSurface(surface.uiId, { open: false })

  // Esc closes the topmost OPEN plugin modal. Capture + stopImmediatePropagation
  // so the global Esc binding (run.interrupt) does not also fire: opening a
  // gallery mid-run and pressing Esc must not abort the answer. Lower overlays
  // bail out without stopping the event, letting the visually topmost one win.
  useEffect(() => {
    if (!surface.open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      const open = document.querySelectorAll('.plugin-overlay[data-open="1"]')
      const top = open[open.length - 1]
      if (top?.getAttribute('data-ui-id') !== surface.uiId) return
      event.preventDefault()
      event.stopImmediatePropagation()
      patchSurface(surface.uiId, { open: false })
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [surface.uiId, surface.open])

  if (!render) return null
  let node: ReactNode = null
  try {
    node = render({ lifecycle: surface.lifecycle, pids: surface.pids, close })
  } catch {
    return null
  }
  const content = <PluginPanelBoundary title={surface.title}>{node}</PluginPanelBoundary>
  // Same element tree in both states: switching the wrapper shape on close
  // would remount the plugin subtree and throw its state away.
  return (
    <div
      className="modal-back"
      role="presentation"
      aria-hidden={surface.open ? undefined : true}
      style={surface.open ? undefined : { display: 'none' }}
      onMouseDown={surface.open ? close : undefined}
    >
      <div
        className="modal plugin-overlay"
        data-open={surface.open ? '1' : undefined}
        data-ui-id={surface.uiId}
        data-size={surface.size ?? 'sm'}
        role="dialog"
        aria-modal={surface.open ? true : undefined}
        aria-label={surface.title}
        onMouseDown={(event) => event.stopPropagation()}
      >
        {content}
      </div>
    </div>
  )
}

export function PluginSlot() {
  const surfaces = useSyncExternalStore(subscribeSurfaces, getSurfaces, getSurfaces)
  // Same rule for panels: close hides, it does not throw away component state.
  const panels = surfaces.filter((item) => item.slot === 'panel')
  if (panels.length === 0) return null
  return (
    <div className="plugin-slot">
      {panels.map((surface) => (
        <PluginPanel key={surface.uiId} surface={surface} />
      ))}
    </div>
  )
}

function PluginPanel({ surface }: { surface: MountedSurface }) {
  const render = renderOf(surface.uiId)
  if (!render) return null
  const ctx = {
    lifecycle: surface.lifecycle,
    pids: surface.pids,
    close: () => patchSurface(surface.uiId, { open: false }),
  }
  let node: ReactNode = null
  try {
    node = render(ctx)
  } catch {
    // A plugin render that throws costs only its panel — same isolation rule
    // the loader applies to a factory that throws.
    return null
  }
  return (
    <div
      className="plugin-panel"
      role="group"
      aria-label={surface.title}
      style={surface.open ? undefined : { display: 'none' }}
      aria-hidden={surface.open ? undefined : true}
    >
      <PluginPanelBoundary title={surface.title}>{node}</PluginPanelBoundary>
    </div>
  )
}

/** Isolate React render errors inside a plugin panel from the rest of the desk. */
class PluginPanelBoundary extends Component<
  { title: string; children: ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // eslint-disable-next-line no-console -- a crashed plugin panel must be visible
    console.error(`[plugin panel ${this.props.title}]`, error, info.componentStack)
  }

  render() {
    if (this.state.error) {
      return (
        <p className="empty-hint" style={{ color: '#9b3b3b' }}>
          插件面板出错：{this.state.error.message}
        </p>
      )
    }
    return this.props.children
  }
}
