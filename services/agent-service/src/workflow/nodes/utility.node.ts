import type { NodeExecutor } from './exec-types'

export const executeInputIntNode: NodeExecutor = async (inputs) => {
  const n = Number(inputs.value ?? 0)
  return [Number.isFinite(n) ? Math.trunc(n) : 0]
}

export const executeInputFloatNode: NodeExecutor = async (inputs) => {
  const n = Number(inputs.value ?? 0)
  return [Number.isFinite(n) ? n : 0]
}

export const executeInputBooleanNode: NodeExecutor = async (inputs) => {
  const v = inputs.value
  if (typeof v === 'boolean') return [v]
  if (typeof v === 'string') return [v === 'true' || v === '1']
  return [Boolean(v)]
}

export const executeTextCombineNode: NodeExecutor = async (inputs) => {
  const a = inputs.text_a == null ? '' : String(inputs.text_a)
  const b = inputs.text_b == null ? '' : String(inputs.text_b)
  const sep = inputs.separator == null ? '\n' : String(inputs.separator)
  return [a + sep + b]
}

export const executeTextTemplateNode: NodeExecutor = async (inputs) => {
  const template = inputs.template == null ? '' : String(inputs.template)
  const vars =
    inputs.vars && typeof inputs.vars === 'object' && !Array.isArray(inputs.vars)
      ? (inputs.vars as Record<string, unknown>)
      : {}
  const text = template.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, key: string) => {
    const v = vars[key]
    return v == null ? '' : String(v)
  })
  return [text]
}

export const executeJsonGetNode: NodeExecutor = async (inputs) => {
  const path = String(inputs.path ?? '').trim()
  let cur: unknown = inputs.value
  if (path) {
    for (const part of path.split('.')) {
      if (cur == null) break
      if (Array.isArray(cur) && /^\d+$/.test(part)) {
        cur = cur[Number(part)]
      } else if (typeof cur === 'object') {
        cur = (cur as Record<string, unknown>)[part]
      } else {
        cur = undefined
        break
      }
    }
  }
  const text = cur == null ? '' : typeof cur === 'string' ? cur : JSON.stringify(cur)
  return [cur ?? null, text]
}

export const executeSwitchNode: NodeExecutor = async (inputs) => {
  const cond = Boolean(inputs.condition)
  return [cond ? inputs.a : inputs.b]
}

export const executeNoteNode: NodeExecutor = async (inputs) => {
  return [inputs.value ?? null]
}
