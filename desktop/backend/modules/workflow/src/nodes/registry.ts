import type { NodeExecutor } from './exec-types'
import { ALL_NODE_KINDS } from './kinds/index'

export type { NodeExecContext, NodeExecutor } from './exec-types'

const EXECUTORS: Record<string, NodeExecutor> = Object.fromEntries(
  ALL_NODE_KINDS.map((k) => [k.def.class_type, k.execute]),
)

export function getNodeExecutor(classType: string): NodeExecutor | undefined {
  return EXECUTORS[classType]
}
