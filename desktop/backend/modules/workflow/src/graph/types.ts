import type { WorkflowPrompt, WorkflowResources } from '@desktop/shared-types'

export const DEFAULT_WORKFLOW_RESOURCES: Required<WorkflowResources> = {
  memoryMb: 512,
  cpuShares: 512,
  diskMb: 1024,
  timeoutSec: 600,
  network: 'allow',
  maxConcurrent: 0,
}

export function mergeResources(partial?: WorkflowResources): Required<WorkflowResources> {
  return {
    memoryMb: partial?.memoryMb ?? DEFAULT_WORKFLOW_RESOURCES.memoryMb,
    cpuShares: partial?.cpuShares ?? DEFAULT_WORKFLOW_RESOURCES.cpuShares,
    diskMb: partial?.diskMb ?? DEFAULT_WORKFLOW_RESOURCES.diskMb,
    timeoutSec: partial?.timeoutSec ?? DEFAULT_WORKFLOW_RESOURCES.timeoutSec,
    network: partial?.network ?? DEFAULT_WORKFLOW_RESOURCES.network,
    maxConcurrent: partial?.maxConcurrent ?? DEFAULT_WORKFLOW_RESOURCES.maxConcurrent,
  }
}

export type NodeOutputs = Map<string, unknown[]>

export function isWorkflowLink(v: unknown): v is [string, number] {
  return (
    Array.isArray(v) &&
    v.length === 2 &&
    typeof v[0] === 'string' &&
    typeof v[1] === 'number' &&
    Number.isInteger(v[1])
  )
}

export function collectUpstreamIds(prompt: WorkflowPrompt, nodeId: string): string[] {
  const node = prompt[nodeId]
  if (!node) return []
  const ids = new Set<string>()
  walkInputs(node.inputs, (link) => {
    ids.add(link[0])
  })
  return [...ids]
}

export function walkInputs(value: unknown, onLink: (link: [string, number]) => void): void {
  if (isWorkflowLink(value)) {
    onLink(value)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) walkInputs(item, onLink)
    return
  }
  if (value && typeof value === 'object') {
    for (const v of Object.values(value as Record<string, unknown>)) {
      walkInputs(v, onLink)
    }
  }
}

function resolveInputValue(value: unknown, outputs: NodeOutputs): unknown {
  if (isWorkflowLink(value)) {
    const outs = outputs.get(value[0])
    if (!outs) throw new Error(`missing upstream outputs for node ${value[0]}`)
    if (value[1] < 0 || value[1] >= outs.length) {
      throw new Error(`slot ${value[1]} out of range for node ${value[0]}`)
    }
    return outs[value[1]]
  }
  if (Array.isArray(value)) {
    return value.map((v) => resolveInputValue(v, outputs))
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = resolveInputValue(v, outputs)
    }
    return out
  }
  return value
}

export function resolveNodeInputs(
  inputs: Record<string, unknown>,
  outputs: NodeOutputs,
): Record<string, unknown> {
  const resolved: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(inputs)) {
    resolved[k] = resolveInputValue(v, outputs)
  }
  return resolved
}
