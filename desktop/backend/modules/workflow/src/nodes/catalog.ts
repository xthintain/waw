import type { WorkflowNodeDefinition } from './comfy-schema'
import { ALL_NODE_KINDS } from './kinds/index'

/** 内置节点目录（ComfyUI 风格元数据；可执行子集） */
export const NODE_DEFINITIONS: WorkflowNodeDefinition[] = ALL_NODE_KINDS.map((k) => k.def)

const byType = new Map(NODE_DEFINITIONS.map((d) => [d.class_type, d]))

export function getNodeDefinition(classType: string): WorkflowNodeDefinition | undefined {
  return byType.get(classType)
}

export function listNodeDefinitions(): WorkflowNodeDefinition[] {
  return [...NODE_DEFINITIONS]
}

export function knownClassTypes(): Set<string> {
  return new Set(NODE_DEFINITIONS.map((d) => d.class_type))
}
