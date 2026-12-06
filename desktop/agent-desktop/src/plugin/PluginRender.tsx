/**
 * Mounts one plugin-provided component inside its own error boundary.
 *
 * The component is called as a component (not as a render function), so hooks
 * inside a plugin pane are legal. If it throws, only that pane disappears and
 * the shell keeps working — the same contract as `<UiSlot>`.
 */
import { createElement, type ComponentType } from 'react'
import { ContributionBoundary } from './UiSlot'

export function PluginRender({ component }: { component: ComponentType }) {
  return createElement(ContributionBoundary, null, createElement(component))
}
