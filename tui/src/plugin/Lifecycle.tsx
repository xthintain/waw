import { Text } from 'ink'
import type { PluginLifecycle } from './model.js'

/** Lifecycle → color, shared by the Overlay header and the PluginRegistry list. */
export const lifecycleColor: Record<PluginLifecycle, string> = {
  boot: '#F5B942',
  active: '#4ADE80',
  done: '#45E0C0',
  error: '#FA6B6B',
}

export function LifecyclePill({ lifecycle }: { lifecycle: PluginLifecycle }) {
  return <Text color={lifecycleColor[lifecycle]}>[{lifecycle}]</Text>
}
