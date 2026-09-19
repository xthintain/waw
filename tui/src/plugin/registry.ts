import type { PluginUIRender } from './model.js'

/**
 * Plugin UI render functions, keyed by uiId. The reducer never sees these —
 * it only holds serializable slot descriptors. Kept out of the reducer so the
 * state machine stays pure and unit-testable; the render layer (Overlay /
 * pane body / TopBar widget) looks a render up from here at display time.
 */
const registry = new Map<string, PluginUIRender>()

export function registerUI(uiId: string, render: PluginUIRender): void {
  registry.set(uiId, render)
}

export function getUI(uiId: string): PluginUIRender | undefined {
  return registry.get(uiId)
}

export function removeUI(uiId: string): void {
  registry.delete(uiId)
}

/** Clear all registered UI (for tests / a clean re-register). */
export function clearRegistry(): void {
  registry.clear()
}
