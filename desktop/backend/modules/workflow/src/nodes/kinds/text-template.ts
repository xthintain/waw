import { defineNode } from '../kind'

export const TextTemplate = defineNode({
  def: {
    class_type: 'TextTemplate',
    display_name: 'Text Template',
    category: 'text',
    description: '简单模板替换：{{key}} 取自 vars JSON。',
    input_types: {
      required: {
        template: ['STRING', { multiline: true }],
        vars: ['JSON', { default: {} }],
      },
    },
    return_types: ['STRING'],
    return_names: ['text'],
  },
  execute: async (inputs) => {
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
  },
})
