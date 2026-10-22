import { defineNode } from '../kind'

export const Switch = defineNode({
  def: {
    class_type: 'Switch',
    display_name: 'Switch',
    category: 'logic',
    description: 'condition 为真取 a，否则取 b。',
    input_types: {
      required: {
        condition: ['BOOLEAN'],
        a: ['ANY'],
        b: ['ANY'],
      },
    },
    return_types: ['ANY'],
    return_names: ['value'],
  },
  execute: async (inputs) => {
    const cond = Boolean(inputs.condition)
    return [cond ? inputs.a : inputs.b]
  },
})
