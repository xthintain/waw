import { defineNode } from '../kind'

export const TextCombine = defineNode({
  def: {
    class_type: 'TextCombine',
    display_name: 'Combine Text',
    category: 'text',
    description: '拼接两段文本（对齐 ConditioningCombine 思路）。',
    search_aliases: ['concat', 'join', 'merge text'],
    input_types: {
      required: {
        text_a: ['STRING', { multiline: true }],
        text_b: ['STRING', { multiline: true }],
      },
      optional: { separator: ['STRING', { default: '\n' }] },
    },
    return_types: ['STRING'],
    return_names: ['text'],
  },
  execute: async (inputs) => {
    const a = inputs.text_a == null ? '' : String(inputs.text_a)
    const b = inputs.text_b == null ? '' : String(inputs.text_b)
    const sep = inputs.separator == null ? '\n' : String(inputs.separator)
    return [a + sep + b]
  },
})
