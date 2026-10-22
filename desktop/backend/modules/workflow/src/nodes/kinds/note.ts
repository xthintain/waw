import { defineNode } from '../kind'

export const Note = defineNode({
  def: {
    class_type: 'Note',
    display_name: 'Note / Passthrough',
    category: 'utils',
    description: '透传任意值，可附注释（不参与运算）。',
    input_types: {
      required: { value: ['ANY'] },
      optional: { note: ['STRING', { multiline: true, default: '' }] },
    },
    return_types: ['ANY'],
    return_names: ['value'],
  },
  execute: async (inputs) => [inputs.value ?? null],
})
