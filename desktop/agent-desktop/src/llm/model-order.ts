import type { DesktopModel } from './types'

/**
 * Which models a picker should show first, and in what order.
 *
 * A provider can expose hundreds of models while only a few are enabled. The
 * picker reads top-down, so enabled models come first — and inside each
 * partition the order is the one the user set in settings (`order`), not the
 * order the catalog happened to be discovered in. A disabled row between two
 * live ones would otherwise bury what the user can actually choose.
 *
 * The partition is stable: equal `order` values keep their relative position,
 * and nothing is re-sorted by name — the list is a catalog, not an index.
 */
export function enabledFirst(models: readonly DesktopModel[]): DesktopModel[] {
  const on: DesktopModel[] = []
  const off: DesktopModel[] = []
  for (const model of models) (model.enabled ? on : off).push(model)
  return [...sortByOrder(on), ...sortByOrder(off)]
}

/** 按用户指定的启用顺序排；同序号时保留原相对位置。 */
function sortByOrder(models: DesktopModel[]): DesktopModel[] {
  return models
    .map((model, index) => ({ model, index }))
    .sort((a, b) => a.model.order - b.model.order || a.index - b.index)
    .map((entry) => entry.model)
}
