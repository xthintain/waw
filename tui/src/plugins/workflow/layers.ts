/**
 * Group a topological order into dependency layers: nodes in one layer have no
 * edge between them, so a layer is a safe parallel batch.
 *
 * The runner's ready-pool scheduler does not need this to execute, but the canvas
 * and the progress rail do — and computing it from the same `collectUpstreamIds`
 * the scheduler uses keeps the two views from disagreeing about the graph.
 */
import { collectUpstreamIds } from './types.js'
import type { WorkflowPrompt } from './types.js'

export function layerByDependency(prompt: WorkflowPrompt, order: readonly string[]): string[][] {
  const layers: string[][] = []
  const placed = new Set<string>()
  const remaining = new Set(order)

  while (remaining.size > 0) {
    const layer: string[] = []
    for (const id of remaining) {
      if (collectUpstreamIds(prompt, id).every((u) => placed.has(u))) layer.push(id)
    }
    // A ready set that never fills is a cycle; the validator refuses those, so
    // stopping here keeps a malformed graph from looping forever.
    if (layer.length === 0) break
    for (const id of layer) {
      placed.add(id)
      remaining.delete(id)
    }
    layers.push(layer)
  }
  return layers
}
