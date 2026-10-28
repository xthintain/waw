/**
 * Register a mechanism's tools as a unit.
 *
 * A mechanism whose second tool failed to register is half-present, which is
 * worse than absent: the caller turns the first failure into a thrown error so
 * the loader takes back whatever did land.
 */
import type { BundledHost } from '../plugin/bundled.js'
import type { ToolDefinition, ToolHandler } from '../agent/types.js'

export function registerTools(
  host: BundledHost,
  entries: ReadonlyArray<readonly [ToolDefinition, ToolHandler]>,
): { ok: boolean; reason?: string } {
  const results: Array<{ ok: boolean; reason?: string }> = []
  for (const [def, handler] of entries) results.push(host.tools.register(def, handler))
  return results.find((r) => !r.ok) ?? { ok: true }
}
