/**
 * The ComfyUI-shaped workflow graph, as this program stores it.
 *
 * WHY THESE TYPES ARE COPIED rather than imported from `@waw/shared-types`: the
 * TUI is a standalone build (see `tui/src/agent/types.ts` for the same reason) and
 * that package's types resolve to `dist/`, so importing them would make this
 * package's typecheck depend on a prior build. The shapes below are the subset of
 * the web agent's contract the graph engine actually reads; the wire names
 * (`class_type`, `inputs`, `[srcNodeId, slot]`) are deliberately identical so a
 * template saved on one runtime opens on the other.
 */

/** Slot value types (link validation; ANY accepts everything). */
export type IoType =
  'STRING' | 'INT' | 'FLOAT' | 'BOOLEAN' | 'JSON' | 'ANY' | 'AGENT_REPLY' | 'TOOL_RESULT'

export type InputCategory = 'required' | 'optional' | 'hidden'

export interface InputExtra {
  default?: unknown
  multiline?: boolean
  min?: number
  max?: number
  step?: number
  tooltip?: string
  /** Combo options (ComfyUI combo). */
  options?: string[]
}

/** ComfyUI: `(TYPE, { extras })` or just `TYPE`. */
export type InputSpec = [IoType, InputExtra?] | IoType

export interface NodeInputTypes {
  required?: Record<string, InputSpec>
  optional?: Record<string, InputSpec>
  hidden?: Record<string, InputSpec>
}

export interface WorkflowNodeDefinition {
  class_type: string
  display_name: string
  category: string
  description: string
  search_aliases?: string[]
  input_types: NodeInputTypes
  return_types: IoType[]
  return_names?: string[]
  output_tooltips?: string[]
}

/** One node in a stored graph. `inputs` values are literals or `[srcId, slot]`. */
export interface WorkflowNode {
  class_type: string
  inputs?: Record<string, unknown>
  _meta?: { title?: string }
}

/** ComfyUI API format: nodeId → node. */
export type WorkflowPrompt = Record<string, WorkflowNode>

export interface WorkflowResources {
  memoryMb?: number
  cpuShares?: number
  diskMb?: number
  timeoutSec?: number
  network?: 'allow' | 'deny'
  /** Global concurrency cap; 0/absent = every ready node runs at once. */
  maxConcurrent?: number
  /**
   * Run 进入终态后是否把结果唤醒到绑定会话：`none`（默认）不打扰，
   * `wake` 交给 feed——会话在跑就排队，空闲就起一轮。取消永远不唤醒。
   */
  notify?: 'none' | 'wake'
}

export const DEFAULT_WORKFLOW_RESOURCES: Required<WorkflowResources> = {
  memoryMb: 512,
  cpuShares: 512,
  diskMb: 1024,
  timeoutSec: 600,
  network: 'allow',
  maxConcurrent: 0,
  notify: 'none',
}

export function mergeResources(partial?: WorkflowResources): Required<WorkflowResources> {
  return {
    memoryMb: partial?.memoryMb ?? DEFAULT_WORKFLOW_RESOURCES.memoryMb,
    cpuShares: partial?.cpuShares ?? DEFAULT_WORKFLOW_RESOURCES.cpuShares,
    diskMb: partial?.diskMb ?? DEFAULT_WORKFLOW_RESOURCES.diskMb,
    timeoutSec: partial?.timeoutSec ?? DEFAULT_WORKFLOW_RESOURCES.timeoutSec,
    network: partial?.network ?? DEFAULT_WORKFLOW_RESOURCES.network,
    maxConcurrent: partial?.maxConcurrent ?? DEFAULT_WORKFLOW_RESOURCES.maxConcurrent,
    notify: partial?.notify ?? DEFAULT_WORKFLOW_RESOURCES.notify,
  }
}

/** nodeId → its output slots. */
export type NodeOutputs = Map<string, unknown[]>

export interface BuiltinWorkflowTemplate {
  id: string
  name: string
  description: string
  prompt: WorkflowPrompt
  resources?: WorkflowResources
  createdAt: string
  updatedAt: string
  builtin: true
  /** Only the owning mechanism may start this template. */
  trigger?: 'design-tree'
  /** A user file may not shadow or update this builtin. */
  locked?: boolean
}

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
