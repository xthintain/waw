import { defineNode } from '../kind'

export const InputText = defineNode({
  def: {
    class_type: 'InputText',
    display_name: 'Text Input',
    category: 'input',
    description: '字符串入口。',
    search_aliases: ['text', 'string', 'prompt'],
    input_types: {
      required: { text: ['STRING', { multiline: true, default: '' }] },
    },
    return_types: ['STRING'],
    return_names: ['text'],
  },
  execute: async (inputs) => {
    const text = inputs.text == null ? '' : String(inputs.text)
    return [text]
  },
  fillable: true,
  fillValueType: 'string',
})

export const InputJson = defineNode({
  def: {
    class_type: 'InputJson',
    display_name: 'JSON Input',
    category: 'input',
    description: 'JSON 值入口。',
    input_types: {
      required: { value: ['JSON', { default: null }] },
    },
    return_types: ['JSON'],
    return_names: ['value'],
  },
  execute: async (inputs) => {
    return [inputs.value ?? null]
  },
  fillable: true,
  fillValueType: 'json',
})

export const InputInt = defineNode({
  def: {
    class_type: 'InputInt',
    display_name: 'Integer Input',
    category: 'input',
    description: '整数入口。',
    input_types: {
      required: { value: ['INT', { default: 0 }] },
    },
    return_types: ['INT'],
    return_names: ['value'],
  },
  execute: async (inputs) => {
    const n = Number(inputs.value ?? 0)
    return [Number.isFinite(n) ? Math.trunc(n) : 0]
  },
  fillable: true,
  fillValueType: 'number',
})

export const InputFloat = defineNode({
  def: {
    class_type: 'InputFloat',
    display_name: 'Float Input',
    category: 'input',
    description: '浮点入口。',
    input_types: {
      required: { value: ['FLOAT', { default: 0, step: 0.01 }] },
    },
    return_types: ['FLOAT'],
    return_names: ['value'],
  },
  execute: async (inputs) => {
    const n = Number(inputs.value ?? 0)
    return [Number.isFinite(n) ? n : 0]
  },
  fillable: true,
  fillValueType: 'number',
})

export const InputBoolean = defineNode({
  def: {
    class_type: 'InputBoolean',
    display_name: 'Boolean Input',
    category: 'input',
    description: '布尔入口。',
    input_types: {
      required: { value: ['BOOLEAN', { default: false }] },
    },
    return_types: ['BOOLEAN'],
    return_names: ['value'],
  },
  execute: async (inputs) => {
    const v = inputs.value
    if (typeof v === 'boolean') return [v]
    if (typeof v === 'string') return [v === 'true' || v === '1']
    return [Boolean(v)]
  },
  fillable: true,
  fillValueType: 'boolean',
})
