/**
 * Plugin UI state, as the desktop host keeps it.
 *
 * The TUI host forwards mount/status/unmount into its reducer
 * (`ui-state/reducer.ts`). The desktop has no such reducer — its app state is
 * `store.tsx` — so the serializable half of a mount lives HERE, in a tiny
 * subscribe-able store, and the render functions live beside it in
 * `render-registry.ts` (same split the TUI draws: reducer never sees a
 * function).
 */
import { getUI } from './render-registry'
import type { PluginUIRender } from './model'

/** One mounted surface, serializable (no render function — that stays in the registry). */
export interface MountedSurface {
  uiId: string
  plugin: string
  title: string
  slot: 'panel' | 'topbar' | 'overlay' | 'action'
  edge?: 'left' | 'right' | 'bottom'
  key?: string
  lifecycle: 'boot' | 'active' | 'done' | 'error'
  pids: number[]
  open: boolean
  /** Overlay width class; see MountRequest.size. */
  size?: 'sm' | 'md' | 'lg'
}

let surfaces: MountedSurface[] = []
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

export function mountSurface(surface: MountedSurface): void {
  surfaces = [...surfaces.filter((item) => item.uiId !== surface.uiId), surface]
  emit()
}

export function patchSurface(uiId: string, patch: Partial<Omit<MountedSurface, 'uiId'>>): void {
  let changed = false
  surfaces = surfaces.map((item) => {
    if (item.uiId !== uiId) return item
    changed = true
    return { ...item, ...patch }
  })
  if (changed) emit()
}

export function unmountSurface(uiId: string): void {
  const next = surfaces.filter((item) => item.uiId !== uiId)
  if (next.length === surfaces.length) return
  surfaces = next
  emit()
}

export function getSurfaces(): MountedSurface[] {
  return surfaces
}

export function subscribeSurfaces(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function renderOf(uiId: string): PluginUIRender | undefined {
  return getUI(uiId)
}
