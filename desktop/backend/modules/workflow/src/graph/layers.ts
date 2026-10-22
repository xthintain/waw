import type { WorkflowPrompt } from '@desktop/shared-types'
import { collectUpstreamIds } from './types'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('workflow-layers', 'workflow', 'basic')

/**
 * 把拓扑序节点分层：同一层内节点之间无相互依赖（可并行），
 * 层与层之间按依赖先后排列。
 *
 * 做法：逐层收集「所有上游均已入层」的节点（Kahn 思想的层版），
 * 保证每一层内的节点可安全地并发执行。
 */
export function layerByDependency(prompt: WorkflowPrompt, order: string[]): string[][] {
  const layers: string[][] = []
  const placed = new Set<string>()
  const remaining = new Set(order)

  while (remaining.size > 0) {
    const layer: string[] = []
    for (const id of remaining) {
      const ups = collectUpstreamIds(prompt, id)
      const ready = ups.every((u) => placed.has(u))
      if (ready) layer.push(id)
    }
    if (layer.length === 0) {
      break
    }
    for (const id of layer) {
      placed.add(id)
      remaining.delete(id)
    }
    layers.push(layer)
  }
  log.debug({ layerCount: layers.length, nodeCount: order.length }, 'workflow layers computed')
  return layers
}
