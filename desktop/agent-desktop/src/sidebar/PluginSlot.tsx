import { Component, useSyncExternalStore, type ErrorInfo, type ReactNode } from 'react'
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
  const overlays = surfaces.filter((item) => item.slot === 'overlay' && item.open)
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
  if (!render) return null
  const close = () => patchSurface(surface.uiId, { open: false })
  let node: ReactNode = null
  try {
    node = render({ lifecycle: surface.lifecycle, pids: surface.pids, close })
  } catch {
    return null
  }
  return (
    <div className="modal-back" role="presentation" onMouseDown={close}>
      <div
        className="modal plugin-overlay"
        role="dialog"
        aria-modal="true"
        aria-label={surface.title}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <PluginPanelBoundary title={surface.title}>{node}</PluginPanelBoundary>
      </div>
    </div>
  )
}

export function PluginSlot() {
  const surfaces = useSyncExternalStore(subscribeSurfaces, getSurfaces, getSurfaces)
  const panels = surfaces.filter((item) => item.slot === 'panel' && item.open)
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
    <div className="plugin-panel" role="group" aria-label={surface.title}>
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
