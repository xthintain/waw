import { defineNode } from '../kind'

export const JsonGet = defineNode({
  def: {
    class_type: 'JsonGet',
    display_name: 'JSON Get',
    category: 'json',
    description: '按点路径取值，如 a.b.0',
    input_types: {
      required: {
        value: ['JSON'],
        path: ['STRING', { default: '' }],
      },
    },
    return_types: ['ANY', 'STRING'],
    return_names: ['value', 'text'],
  },
  execute: async (inputs) => {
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
  },
})
