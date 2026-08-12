import type { NodeExecutor } from './exec-types'

export const executeOutputNode: NodeExecutor = async (inputs) => {
  return [inputs.value ?? null]
}
