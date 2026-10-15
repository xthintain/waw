import { useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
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
      {node}
    </div>
  )
}
