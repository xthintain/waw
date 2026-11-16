import type { DesktopModel } from './types'

/**
 * Which models a picker should show first.
 *
 * A provider can expose hundreds of models while only a few are enabled. The
 * list order is the provider's own (catalog) order, so a disabled model sits
 * wherever it was discovered — often between two enabled ones — and the picker
 * reads as one long grey list with a few live rows scattered in it.
 *
 * The partition is stable: enabled models keep their relative order, and so do
 * the disabled ones below them. Nothing is re-sorted by name or size, because
 * the list is a catalog, not an index.
 */
export function enabledFirst(models: readonly DesktopModel[]): DesktopModel[] {
  const on: DesktopModel[] = []
  const off: DesktopModel[] = []
  for (const model of models) (model.enabled ? on : off).push(model)
  return [...on, ...off]
}
