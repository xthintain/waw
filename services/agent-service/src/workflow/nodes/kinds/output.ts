import { defineNode } from '../kind'

export const Output = defineNode({
  def: {
    class_type: 'Output',
    display_name: 'Output',
    category: 'output',
    description: '汇总结论，写入 Run outputs。',
    input_types: {
      required: { value: ['ANY'] },
      optional: { key: ['STRING', { default: '', tooltip: '可选输出键名' }] },
    },
    return_types: ['ANY'],
    return_names: ['value'],
  },
  execute: async (inputs) => [inputs.value ?? null],
})
