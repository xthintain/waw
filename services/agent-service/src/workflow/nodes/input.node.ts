import type { NodeExecutor } from './exec-types'

export const executeInputTextNode: NodeExecutor = async (inputs) => {
  const text = inputs.text == null ? '' : String(inputs.text)
  return [text]
}

export const executeInputJsonNode: NodeExecutor = async (inputs) => {
  return [inputs.value ?? null]
}
