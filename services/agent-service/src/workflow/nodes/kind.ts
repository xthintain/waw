import type { WorkflowNodeDefinition } from './comfy-schema'
import type { NodeExecutor } from './exec-types'

export interface NodeKind {
  def: WorkflowNodeDefinition
  execute: NodeExecutor
  fillable?: boolean
  fillValueType?: 'string' | 'number' | 'boolean' | 'json'
}

export function defineNode(kind: NodeKind): NodeKind {
  return kind
}
