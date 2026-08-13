import { LiteGraph } from '@comfyorg/litegraph'
import type { LGraph, LGraphNode, NodeId } from '@comfyorg/litegraph'
import type { CanvasGraphModel } from './types'

const NODE_TYPE_PREFIX = 'waw/'
const WAW_ID_PROPERTY = 'wawId'

type LiteGraphProperty = string | number | boolean | object | undefined

function asWorkflowNode(node: LGraphNode): boolean {
  return node.type.startsWith(NODE_TYPE_PREFIX)
}

function classTypeFromNode(node: LGraphNode): string {
  return node.type.slice(NODE_TYPE_PREFIX.length)
}

function nextNumericId(existingIds: Iterable<string>): string {
  let max = 0
  for (const id of existingIds) {
    const numericId = Number(id)
    if (Number.isInteger(numericId) && numericId > max) {
      max = numericId
    }
  }
  return String(max + 1)
}

function workflowIdForNode(node: LGraphNode, nextId: () => string): string {
  const rawId = node.properties[WAW_ID_PROPERTY]
  if (typeof rawId === 'string' && rawId.length > 0) return rawId
  if (typeof rawId === 'number' && Number.isFinite(rawId)) return String(rawId)

  const generatedId = nextId()
  node.properties[WAW_ID_PROPERTY] = generatedId
  return generatedId
}

function setNodeValue(node: LGraphNode, field: string, value: unknown): void {
  node.properties[field] = value as LiteGraphProperty

  const widget = node.widgets?.find((item) => item.name === field)
  if (widget) {
    widget.value = value as string | number | boolean | object | undefined
  }
}

function inputValue(node: LGraphNode, field: string): unknown {
  const widget = node.widgets?.find((item) => item.name === field)
  if (widget) return widget.value
  if (Object.prototype.hasOwnProperty.call(node.properties, field)) return node.properties[field]
  return undefined
}

export function modelToLGraph(model: CanvasGraphModel, graph: LGraph): void {
  graph.clear()

  const nodesByModelId = new Map<string, LGraphNode>()

  for (const modelNode of model.nodes) {
    const type = `${NODE_TYPE_PREFIX}${modelNode.classType}`
    const graphNode = LiteGraph.createNode(type, modelNode.title)
    if (!graphNode) {
      throw new Error(`Workflow node type is not registered: ${type}`)
    }

    graphNode.id = modelNode.id
    graphNode.title = modelNode.title ?? graphNode.title
    graphNode.pos = [modelNode.x, modelNode.y]
    graphNode.properties = { ...graphNode.properties, [WAW_ID_PROPERTY]: modelNode.id }

    for (const [field, value] of Object.entries(modelNode.values)) {
      setNodeValue(graphNode, field, value)
    }

    graph.add(graphNode)
    nodesByModelId.set(modelNode.id, graphNode)
  }

  for (const link of model.links) {
    const source = nodesByModelId.get(link.srcId)
    const target = nodesByModelId.get(link.dstId)
    if (!source || !target) continue

    const targetSlot = target.findInputSlot(link.dstField)
    if (targetSlot === -1) continue
    source.connect(link.srcSlot, target, targetSlot)
  }
}

export function lgraphToModel(graph: LGraph): CanvasGraphModel {
  const workflowNodes = graph.nodes.filter((node): node is LGraphNode => asWorkflowNode(node))
  const assignedIds = new Set<string>()
  for (const node of workflowNodes) {
    const rawId = node.properties[WAW_ID_PROPERTY]
    if (typeof rawId === 'string' && rawId.length > 0) assignedIds.add(rawId)
    if (typeof rawId === 'number' && Number.isFinite(rawId)) assignedIds.add(String(rawId))
  }

  const idByGraphNode = new Map<NodeId, string>()
  const nextId = (): string => {
    const id = nextNumericId(assignedIds)
    assignedIds.add(id)
    return id
  }

  const nodes: CanvasGraphModel['nodes'] = workflowNodes.map((node) => {
    const id = workflowIdForNode(node, nextId)
    assignedIds.add(id)
    idByGraphNode.set(node.id, id)

    const linkedInputs = new Set(
      node.inputs.filter((input) => input.link !== null).map((input) => input.name),
    )
    const values: Record<string, unknown> = {}

    for (const input of node.inputs) {
      if (linkedInputs.has(input.name)) continue
      const value = inputValue(node, input.name)
      if (value !== undefined) values[input.name] = value
    }

    return {
      id,
      classType: classTypeFromNode(node),
      ...(node.title ? { title: node.title } : {}),
      x: node.pos[0] ?? 0,
      y: node.pos[1] ?? 0,
      values,
    }
  })

  const links: CanvasGraphModel['links'] = []
  for (const link of graph.links.values()) {
    const srcId = idByGraphNode.get(link.origin_id)
    const dstId = idByGraphNode.get(link.target_id)
    const dstNode = graph.getNodeById(link.target_id)
    const dstField =
      dstNode && 'inputs' in dstNode ? dstNode.inputs[link.target_slot]?.name : undefined
    if (!srcId || !dstId || !dstField) continue

    links.push({
      srcId,
      srcSlot: link.origin_slot,
      dstId,
      dstField,
    })
  }

  return { nodes, links }
}
