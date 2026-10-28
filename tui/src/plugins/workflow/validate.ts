/**
 * Graph validation: required inputs, dangling links, slot ranges, wire types and
 * acyclicity — the same checks the web agent runs before a run or a save, so a
 * template rejected there is rejected here for the same reason.
 */
import { getNodeDefinition, knownClassTypes } from './kinds.js'
import { listInputEntries, typesCompatible } from './schema.js'
import { collectUpstreamIds, isWorkflowLink, walkInputs } from './types.js'
import type { WorkflowPrompt } from './types.js'

export interface ValidateWorkflowResult {
  ok: boolean
  errors?: string[]
  /** Topological order, present only when the graph is valid. */
  order?: string[]
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

export function validateWorkflowPrompt(prompt: unknown): ValidateWorkflowResult {
  if (!isPlainObject(prompt)) {
    return { ok: false, errors: ['prompt must be an object map of nodeId → node'] }
  }
  const graph = prompt as WorkflowPrompt
  const ids = Object.keys(graph)
  if (ids.length === 0) return { ok: false, errors: ['prompt is empty'] }

  const known = knownClassTypes()
  const errors: string[] = []

  for (const id of ids) {
    const node = graph[id]
    if (!isPlainObject(node)) {
      errors.push(`node ${id}: invalid`)
      continue
    }
    if (typeof node.class_type !== 'string' || !node.class_type.trim()) {
      errors.push(`node ${id}: class_type required`)
      continue
    }
    if (!known.has(node.class_type)) {
      errors.push(`node ${id}: unknown class_type ${node.class_type}`)
      continue
    }
    if (!isPlainObject(node.inputs)) {
      errors.push(`node ${id}: inputs must be an object`)
      continue
    }

    const def = getNodeDefinition(node.class_type)!
    const entries = listInputEntries(def)
    const byName = new Map(entries.map((e) => [e.name, e]))
    const inputs = node.inputs

    for (const e of entries) {
      if (e.category === 'required' && !(e.name in inputs)) {
        errors.push(`node ${id}: missing required input "${e.name}"`)
      }
    }

    for (const [inputName, raw] of Object.entries(inputs)) {
      const meta = byName.get(inputName)
      if (!meta) {
        // Unknown keys pass through (lenient), but a link in one still has to
        // point at a node that exists.
        if (isWorkflowLink(raw) && !graph[raw[0]]) {
          errors.push(`node ${id}.${inputName}: link to missing node ${raw[0]}`)
        }
        continue
      }
      if (!isWorkflowLink(raw)) continue
      const [src, slot] = raw
      const srcNode = graph[src]
      if (!srcNode) {
        errors.push(`node ${id}.${inputName}: link to missing node ${src}`)
        continue
      }
      const srcDef = getNodeDefinition(srcNode.class_type)
      if (!srcDef) continue
      if (slot < 0 || slot >= srcDef.return_types.length) {
        errors.push(
          `node ${id}.${inputName}: slot ${slot} out of range for ${srcNode.class_type} (outputs=${srcDef.return_types.length})`,
        )
        continue
      }
      const fromType = srcDef.return_types[slot]!
      if (!typesCompatible(fromType, meta.type)) {
        errors.push(
          `node ${id}.${inputName}: type mismatch ${srcNode.class_type}[${slot}]:${fromType} → ${meta.type}`,
        )
      }
    }

    walkInputs(node.inputs, ([src]) => {
      if (!graph[src]) errors.push(`node ${id}: link to missing node ${src}`)
    })
  }

  const order = topoSort(graph)
  if (!order) errors.push('graph contains a cycle')

  if (errors.length) return { ok: false, errors: [...new Set(errors)] }
  return { ok: true, order: order! }
}

/** Kahn topological sort; `null` when the graph has a cycle. */
export function topoSort(prompt: WorkflowPrompt): string[] | null {
  const ids = Object.keys(prompt)
  const indeg = new Map<string, number>()
  const adj = new Map<string, string[]>()
  for (const id of ids) {
    indeg.set(id, 0)
    adj.set(id, [])
  }
  for (const id of ids) {
    for (const up of collectUpstreamIds(prompt, id)) {
      if (!indeg.has(up)) continue
      adj.get(up)!.push(id)
      indeg.set(id, (indeg.get(id) ?? 0) + 1)
    }
  }
  const q = ids.filter((id) => (indeg.get(id) ?? 0) === 0)
  const order: string[] = []
  while (q.length) {
    const cur = q.shift()!
    order.push(cur)
    for (const next of adj.get(cur) ?? []) {
      const d = (indeg.get(next) ?? 1) - 1
      indeg.set(next, d)
      if (d === 0) q.push(next)
    }
  }
  return order.length === ids.length ? order : null
}
