/**
 * 把任意 JSON Schema 收成 OpenAI Responses / structured outputs 的 strict 形态。
 * 不针对某个工具：覆盖无 type、裸 object、开放 additionalProperties、缺 items、oneOf 等样式。
 */
const STRIP_KEYS = [
  '$schema',
  '$id',
  '$comment',
  'examples',
  'default',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
  'uniqueItems',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'pattern',
  'patternProperties',
  'unevaluatedProperties',
  'minProperties',
  'maxProperties',
  'dependentRequired',
  'dependentSchemas',
  'if',
  'then',
  'else',
  'not',
] as const

const JSON_SCALAR_ANY_OF: Record<string, unknown>[] = [
  { type: 'string' },
  { type: 'number' },
  { type: 'boolean' },
  { type: 'null' },
]

export function ensureStrictJsonSchema(schema: Record<string, unknown>): Record<string, unknown> {
  return normalizeNode(structuredClone(schema))
}

function normalizeNode(node: Record<string, unknown>): Record<string, unknown> {
  if (typeof node.$ref === 'string') return node

  stripUnsupported(node)

  if (Array.isArray(node.oneOf) && !Array.isArray(node.anyOf)) {
    node.anyOf = node.oneOf
    delete node.oneOf
  }

  for (const key of ['anyOf', 'allOf'] as const) {
    const list = node[key]
    if (!Array.isArray(list)) continue
    node[key] = list.map((item) => (isPlainObject(item) ? normalizeNode(item) : item))
  }

  for (const defsKey of ['$defs', 'definitions'] as const) {
    const defs = node[defsKey]
    if (!isPlainObject(defs)) continue
    const next: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(defs)) {
      next[k] = isPlainObject(v) ? normalizeNode(v) : v
    }
    node[defsKey] = next
  }

  inferMissingType(node)

  const types = schemaTypes(node)
  const isObject = types.includes('object') || node.properties != null
  if (isObject) normalizeObject(node)

  if (types.includes('array') || node.items != null || node.prefixItems != null) {
    normalizeArray(node)
  }

  return node
}

function inferMissingType(node: Record<string, unknown>): void {
  if (schemaTypes(node).length > 0) return
  if (Array.isArray(node.anyOf) || Array.isArray(node.allOf) || typeof node.$ref === 'string')
    return

  if (node.properties != null || node.additionalProperties !== undefined) {
    node.type = 'object'
    return
  }
  if (node.items != null || node.prefixItems != null) {
    node.type = 'array'
    return
  }

  const description = node.description
  for (const k of Object.keys(node)) delete node[k]
  if (typeof description === 'string') node.description = description
  node.anyOf = JSON_SCALAR_ANY_OF.map((b) => ({ ...b }))
}

function normalizeObject(node: Record<string, unknown>): void {
  if (node.type == null || schemaTypes(node).length === 0) node.type = 'object'

  node.additionalProperties = false
  const propsRaw = node.properties
  const props: Record<string, unknown> = isPlainObject(propsRaw) ? propsRaw : {}
  node.properties = props

  const origRequired = new Set(
    Array.isArray(node.required)
      ? node.required.filter((x): x is string => typeof x === 'string')
      : [],
  )
  const keys = Object.keys(props)
  node.required = keys

  for (const key of keys) {
    const child = props[key]
    if (!isPlainObject(child)) {
      props[key] = normalizeNode({ type: 'string' })
      continue
    }
    const normalized = normalizeNode(child)
    props[key] = origRequired.has(key) ? normalized : makeNullable(normalized)
  }
}

function normalizeArray(node: Record<string, unknown>): void {
  if (Array.isArray(node.prefixItems)) {
    node.prefixItems = node.prefixItems.map((item) =>
      isPlainObject(item) ? normalizeNode(item) : item,
    )
  }
  if (Array.isArray(node.items)) {
    node.items = {
      anyOf: node.items.map((item) =>
        isPlainObject(item) ? normalizeNode(item) : { type: 'string' },
      ),
    }
  } else if (isPlainObject(node.items)) {
    node.items = normalizeNode(node.items)
  } else if (node.items == null) {
    node.items = { type: 'string' }
  }
}

function stripUnsupported(node: Record<string, unknown>): void {
  for (const k of STRIP_KEYS) delete node[k]
}

function schemaTypes(node: Record<string, unknown>): string[] {
  if (Array.isArray(node.type)) return node.type.filter((t): t is string => typeof t === 'string')
  if (typeof node.type === 'string') return [node.type]
  return []
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v != null && typeof v === 'object' && !Array.isArray(v)
}

function isAlreadyNullable(schema: Record<string, unknown>): boolean {
  if (schemaTypes(schema).includes('null')) return true
  if (Array.isArray(schema.anyOf)) {
    return schema.anyOf.some(
      (x) => isPlainObject(x) && (x.type === 'null' || schemaTypes(x).includes('null')),
    )
  }
  return false
}

function makeNullable(schema: Record<string, unknown>): Record<string, unknown> {
  if (isAlreadyNullable(schema)) return schema
  const types = schemaTypes(schema)
  if (types.length > 0) {
    return { ...schema, type: [...types, 'null'] }
  }
  if (Array.isArray(schema.anyOf)) {
    return { ...schema, anyOf: [...schema.anyOf, { type: 'null' }] }
  }
  return { anyOf: [schema, { type: 'null' }] }
}
