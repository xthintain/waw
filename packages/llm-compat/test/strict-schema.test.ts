import { describe, expect, it } from 'vitest'
import { prepareStrictOpenAiTools, withStrictParameters } from '../src/tool-choice'
import type { LlmOpenAiTool } from '../src/types'

describe('withStrictParameters', () => {
  it('空 properties 也写出 required: []', () => {
    const out = withStrictParameters({ type: 'object', properties: {} })
    expect(out.required).toEqual([])
    expect(out.additionalProperties).toBe(false)
  })

  it('required 补齐 properties 全部键；原先可选字段改成可 null', () => {
    const out = withStrictParameters({
      type: 'object',
      properties: {
        query: { type: 'string', description: '关键词' },
        limit: { type: 'number', description: '条数' },
        language: { type: 'string' },
      },
      required: ['query'],
    })
    expect(out.required).toEqual(['query', 'limit', 'language'])
    expect(out.additionalProperties).toBe(false)
    expect(out.properties).toMatchObject({
      query: { type: 'string' },
      limit: { type: ['number', 'null'] },
      language: { type: ['string', 'null'] },
    })
  })

  it('嵌套 object / array item 同样补 required 与 additionalProperties', () => {
    const out = withStrictParameters({
      type: 'object',
      properties: {
        fills: {
          type: 'object',
          properties: { note: { type: 'string' } },
        },
        tags: {
          type: 'array',
          items: {
            type: 'object',
            properties: { name: { type: 'string' } },
            required: ['name'],
          },
        },
      },
      required: ['fills'],
    })
    const fills = out.properties as Record<string, Record<string, unknown>>
    expect(fills.fills.required).toEqual(['note'])
    expect(fills.fills.additionalProperties).toBe(false)
    const tags = fills.tags.items as Record<string, unknown>
    expect(tags.required).toEqual(['name'])
    expect(tags.additionalProperties).toBe(false)
  })

  it('无 required 的 schema 也能过 strict（对齐 Responses web-search 报错）', () => {
    const tool: LlmOpenAiTool = {
      type: 'function',
      function: {
        name: 'web::search',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string' },
            limit: { type: 'number' },
            language: { type: 'string' },
          },
          required: ['query'],
        },
      },
    }
    const prepared = prepareStrictOpenAiTools([tool])
    const p = prepared[0]!.function.parameters
    expect(Array.isArray(p.required)).toBe(true)
    expect(p.required).toEqual(['query', 'limit', 'language'])
    expect(p.additionalProperties).toBe(false)
  })

  it('无 type 的自由值变成有 type/anyOf 的叶子', () => {
    const out = withStrictParameters({
      type: 'object',
      properties: {
        value: { description: '字面量' },
      },
      required: ['value'],
    })
    const value = (out.properties as Record<string, Record<string, unknown>>).value
    expect(value.anyOf ?? value.type).toBeTruthy()
    assertStrictObject(out)
  })

  it('裸 object / additionalProperties:true / 缺 items 都能过 strict', () => {
    const out = withStrictParameters({
      type: 'object',
      properties: {
        inputs: { type: 'object', description: '开放对象' },
        fills: { type: 'object', additionalProperties: true },
        tags: { type: 'array' },
        mode: { oneOf: [{ type: 'string' }, { type: 'number' }] },
      },
      required: ['inputs'],
    })
    assertStrictObject(out)
    const props = out.properties as Record<string, Record<string, unknown>>
    expect(props.tags.items).toBeTruthy()
    expect(props.mode.anyOf).toBeTruthy()
    expect(props.mode.oneOf).toBeUndefined()
  })

  it('workflow patch ops 条目（混合可选/无 type/裸 object）整棵树合法', () => {
    const out = withStrictParameters({
      type: 'object',
      properties: {
        templateId: { type: 'string' },
        ops: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              op: { type: 'string' },
              nodeId: { type: 'string' },
              class_type: { type: 'string' },
              inputs: { type: 'object', description: '字面量或边引用' },
              value: { description: '字面量值' },
              slot: { type: 'number' },
              replaceAll: { type: 'boolean' },
            },
            required: ['op', 'nodeId'],
          },
        },
      },
      required: ['templateId', 'ops'],
    })
    assertStrictObject(out)
    const items = (out.properties as Record<string, { items: Record<string, unknown> }>).ops.items
    expect(items.additionalProperties).toBe(false)
    expect(items.required).toEqual([
      'op',
      'nodeId',
      'class_type',
      'inputs',
      'value',
      'slot',
      'replaceAll',
    ])
  })
})

function assertStrictObject(node: Record<string, unknown>, path = '$'): void {
  if (Array.isArray(node.anyOf)) {
    for (const [i, branch] of node.anyOf.entries()) {
      if (branch && typeof branch === 'object' && !Array.isArray(branch)) {
        assertStrictObject(branch as Record<string, unknown>, `${path}.anyOf[${i}]`)
      }
    }
    return
  }
  const types = Array.isArray(node.type) ? node.type : node.type != null ? [node.type] : []
  const isObj = types.includes('object') || node.properties != null
  if (isObj) {
    expect(node.additionalProperties, path).toBe(false)
    expect(Array.isArray(node.required), path).toBe(true)
    const props = (node.properties ?? {}) as Record<string, unknown>
    expect([...(node.required as string[])].sort(), path).toEqual(Object.keys(props).sort())
    for (const [k, v] of Object.entries(props)) {
      expect(v && typeof v === 'object', `${path}.${k}`).toBe(true)
      assertStrictObject(v as Record<string, unknown>, `${path}.${k}`)
    }
  }
  if (types.includes('array') || node.items != null) {
    expect(node.items && typeof node.items === 'object', `${path}.items`).toBe(true)
    assertStrictObject(node.items as Record<string, unknown>, `${path}.items`)
  }
  if (!isObj && !types.includes('array') && node.items == null) {
    expect(types.length > 0 || Array.isArray(node.anyOf), `${path} needs type or anyOf`).toBe(true)
  }
}
