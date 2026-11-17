import { Text } from 'ink'
import type { PluginLifecycle } from './model.js'
import { theme, type Theme } from '../theme.js'

/**
 * Lifecycle → palette token, shared by the Overlay header and the registry list.
 *
 * A token rather than a hex: the palette is swapped at runtime (dark/light), so
 * a colour captured at module load would pin every pill to the boot variant.
 */
const lifecycleToken: Record<PluginLifecycle, keyof Theme> = {
  boot: 'warn',
  active: 'ok',
  done: 'accent',
  error: 'err',
}

/** The colour for a lifecycle, resolved against the palette in force. */
export function lifecycleColor(lifecycle: PluginLifecycle): string {
  return theme[lifecycleToken[lifecycle]]
}

export function LifecyclePill({ lifecycle }: { lifecycle: PluginLifecycle }) {
  return <Text color={lifecycleColor(lifecycle)}>[{lifecycle}]</Text>
}
