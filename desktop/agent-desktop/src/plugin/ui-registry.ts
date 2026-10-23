/**
 * UI override registry: the browser half's answer to "can a plugin change what
 * every bar/component looks like, or whether it exists at all?".
 *
 * Resolution rules (documented in `design/ui-openness.md`):
 *   1. `hide` wins over everything — the component does not render.
 *   2. `replace` renders instead of the default; lowest `order` first, then
 *      registration order. The first replace wins; later ones are ignored (and
 *      reported when registered).
 *   3. `wrap` composes around the result (replace or default). Registration
 *      order is outermost-first.
 *   4. `before` / `after` render siblings around the result.
 *
 * The registry stores descriptors only. `UiSlot` turns them into elements, so
 * each plugin render runs inside its own component and may use hooks safely.
 */
import type { ReactNode } from 'react'
import { isValidWhen, whenPasses, type UiWhen } from './gates'
import { subscribeSettings } from './settings-events'
import { isKnownUiSlot } from './ui-slots'

export type UiContributionKind = 'replace' | 'before' | 'after' | 'wrap' | 'hide'

export interface UiContribution {
  /** Monotonic registration sequence, used as the tie-breaker for equal order. */
  seq: number
  id: string
  pluginId: string
  kind: UiContributionKind
  order: number
  /** Apply only while this plugin's stored settings satisfy `when`. */
  when?: UiWhen
  render?: (ctx: { id: string; children: ReactNode }) => ReactNode
}

export interface UiContributionOptions {
  /** Lower wins for `replace`; lower is outermost for `wrap`. Default 100. */
  order?: number
  /** Gate on the plugin's own settings; omitted = always. */
  when?: UiWhen
}

export interface ResolvedUiSlot {
  hidden: boolean
  replace: UiContribution | null
  wraps: UiContribution[]
  before: UiContribution[]
  after: UiContribution[]
}

let contributions: UiContribution[] = []
let sequence = 0
let version = 0
const listeners = new Set<() => void>()

function emit(): void {
  version += 1
  for (const listener of listeners) listener()
}

export function subscribeUi(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getUiVersion(): number {
  return version
}

export function registerUiContribution(input: {
  id: string
  pluginId: string
  kind: UiContributionKind
  order?: number
  when?: UiWhen
  render?: UiContribution['render']
}): () => void {
  if (!isKnownUiSlot(input.id)) {
    // Unknown ids are almost always typos; refusing is better than a silent
    // no-op the author cannot debug. The catalogue is the contract.
    // eslint-disable-next-line no-console -- plugin author needs the reason
    console.error(`[plugin] 未知 UI slot：${input.id}（api.ui.slots() 可查）`)
    return () => {}
  }
  if (input.when !== undefined && !isValidWhen(input.when)) {
    // A malformed gate in a .mjs file must be a loud refusal, not a render-time
    // TypeError that takes the shell down.
    // eslint-disable-next-line no-console -- plugin author needs the reason
    console.error(`[plugin] 非法的 when 条件：${input.id}`)
    return () => {}
  }
  if (input.kind !== 'hide' && typeof input.render !== 'function') {
    // eslint-disable-next-line no-console -- plugin author needs the reason
    console.error(`[plugin] ${input.kind} 需要 render 函数：${input.id}`)
    return () => {}
  }
  const order = typeof input.order === 'number' ? input.order : 100
  if (input.kind === 'replace') {
    // Re-registering your own replace is a live update, not a conflict: drop
    // the previous one so the new render takes over deterministically.
    contributions = contributions.filter(
      (item) =>
        !(item.id === input.id && item.pluginId === input.pluginId && item.kind === 'replace'),
    )
    const existing = resolveUiSlot(input.id).replace
    if (existing && existing.pluginId !== input.pluginId && order >= existing.order) {
      // eslint-disable-next-line no-console -- conflict must be visible
      console.error(
        `[plugin] UI slot "${input.id}" 已被 ${existing.pluginId} 替换` +
          `（order ${existing.order}）；本次 order ${order} 不会生效，需要更小的 order。`,
      )
    }
  }
  const contribution: UiContribution = {
    seq: ++sequence,
    id: input.id,
    pluginId: input.pluginId,
    kind: input.kind,
    order,
    ...(input.when !== undefined ? { when: input.when } : {}),
    ...(input.render ? { render: input.render } : {}),
  }
  contributions = [...contributions, contribution]
  emit()
  return () => {
    contributions = contributions.filter((item) => item !== contribution)
    emit()
  }
}

/** Drop every override a plugin installed (loader disable/reload/unload). */
export function removePluginUi(pluginId: string): void {
  const next = contributions.filter((item) => item.pluginId !== pluginId)
  if (next.length === contributions.length) return
  contributions = next
  emit()
}

export function listUiContributions(id?: string): UiContribution[] {
  return id ? contributions.filter((item) => item.id === id) : [...contributions]
}

function ordered(id: string, kind: UiContributionKind): UiContribution[] {
  return contributions
    .filter((item) => item.id === id && item.kind === kind && whenPasses(item.pluginId, item.when))
    .sort((a, b) => a.order - b.order || a.seq - b.seq)
}

export function resolveUiSlot(id: string): ResolvedUiSlot {
  const hides = ordered(id, 'hide')
  return {
    hidden: hides.length > 0,
    replace: ordered(id, 'replace')[0] ?? null,
    wraps: ordered(id, 'wrap'),
    before: ordered(id, 'before'),
    after: ordered(id, 'after'),
  }
}

/** Test/reset hook: drop every contribution and notify subscribers. */
export function resetUiContributions(): void {
  if (contributions.length === 0) return
  contributions = []
  emit()
}

// A settings flip changes which gated contributions are active. Slots resolve
// their gate on read, so a version bump is all that is needed.
subscribeSettings(() => {
  if (contributions.some((item) => item.when !== undefined)) emit()
})
