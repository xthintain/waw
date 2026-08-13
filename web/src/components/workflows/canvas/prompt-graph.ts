import type { WorkflowInputValue, WorkflowPrompt } from '@waw/shared-types'
import type { CanvasGraphModel, CanvasNodeDef } from './types'

const LAYER_SPACING = 220
const NODE_SPACING = 100

export { parseObjectInfo } from './object-info'

function isWorkflowLink(value: unknown): value is [string, number] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === 'string' &&
    typeof value[1] === 'number'
  )
}

function sortedNodeIds(prompt: WorkflowPrompt): string[] {
  return Object.keys(prompt).sort((a, b) => {
    const numericA = Number(a)
    const numericB = Number(b)
    if (Number.isFinite(numericA) && Number.isFinite(numericB)) {
      return numericA - numericB
    }
    return a.localeCompare(b)
  })
}

export function promptToModel(prompt: WorkflowPrompt, _defs: CanvasNodeDef[]): CanvasGraphModel {
  const nodes: CanvasGraphModel['nodes'] = []
  const links: CanvasGraphModel['links'] = []

  for (const id of sortedNodeIds(prompt)) {
    const node = prompt[id]
    if (!node) continue

    const values: Record<string, unknown> = {}
    for (const [field, value] of Object.entries(node.inputs)) {
      if (isWorkflowLink(value)) {
        links.push({ srcId: value[0], srcSlot: value[1], dstId: id, dstField: field })
      } else {
        values[field] = value
      }
    }

    nodes.push({
      id,
      classType: node.class_type,
      ...(node._meta?.title ? { title: node._meta.title } : {}),
      x: node._meta?.ui?.x ?? 0,
      y: node._meta?.ui?.y ?? 0,
      values,
    })
  }

  return { nodes, links }
}

export function modelToPrompt(model: CanvasGraphModel): WorkflowPrompt {
  const prompt: WorkflowPrompt = {}

  for (const node of model.nodes) {
    const inputs = { ...node.values } as Record<string, WorkflowInputValue>
    prompt[node.id] = {
      class_type: node.classType,
      inputs,
      _meta: {
        ...(node.title ? { title: node.title } : {}),
        ui: { x: node.x, y: node.y },
      },
    }
  }

  for (const link of model.links) {
    const dstNode = prompt[link.dstId]
    if (dstNode) {
      dstNode.inputs[link.dstField] = [link.srcId, link.srcSlot]
    }
  }

  return prompt
}

function collectIncomingLinks(prompt: WorkflowPrompt): Map<string, string[]> {
  const incoming = new Map<string, string[]>()

  for (const [dstId, node] of Object.entries(prompt)) {
    for (const value of Object.values(node.inputs)) {
      if (isWorkflowLink(value)) {
        const sources = incoming.get(dstId) ?? []
        sources.push(value[0])
        incoming.set(dstId, sources)
      }
    }
  }

  return incoming
}

function nodeLayer(
  nodeId: string,
  incoming: Map<string, string[]>,
  cache: Map<string, number>,
  visiting: Set<string>,
): number {
  const cached = cache.get(nodeId)
  if (cached !== undefined) return cached
  if (visiting.has(nodeId)) return 0

  visiting.add(nodeId)
  const sources = incoming.get(nodeId) ?? []
  const layer =
    sources.length === 0
      ? 0
      : Math.max(...sources.map((sourceId) => nodeLayer(sourceId, incoming, cache, visiting) + 1))
  visiting.delete(nodeId)
  cache.set(nodeId, layer)
  return layer
}

export function autoLayoutPrompt(prompt: WorkflowPrompt): WorkflowPrompt {
  const incoming = collectIncomingLinks(prompt)
  const cache = new Map<string, number>()
  const ids = sortedNodeIds(prompt)
  const layerPositions = new Map<number, number>()
  const nextPositionForLayer = (layer: number): number => {
    const current = layerPositions.get(layer) ?? 0
    layerPositions.set(layer, current + 1)
    return current
  }

  return Object.fromEntries(
    ids.map((id) => {
      const node = prompt[id]
      if (!node) return [id, node]
      if (node._meta?.ui) return [id, node]

      const layer = nodeLayer(id, incoming, cache, new Set())
      const position = nextPositionForLayer(layer)

      return [
        id,
        {
          ...node,
          inputs: { ...node.inputs },
          _meta: {
            ...node._meta,
            ui: { x: layer * LAYER_SPACING, y: position * NODE_SPACING },
          },
        },
      ]
    }),
  ) as WorkflowPrompt
}
