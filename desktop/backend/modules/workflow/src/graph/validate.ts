import type { ValidateWorkflowResult, WorkflowPrompt } from '@desktop/shared-types'
import { collectUpstreamIds, isWorkflowLink, walkInputs } from './types'
import { getNodeDefinition, knownClassTypes } from '../nodes/catalog'
import { listInputEntries, typesCompatible } from '../nodes/comfy-schema'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('workflow-validate', 'workflow', 'basic')

export function validateWorkflowPrompt(prompt: unknown): ValidateWorkflowResult {
  const startedAt = Date.now()
  if (!prompt || typeof prompt !== 'object' || Array.isArray(prompt)) {
    return { ok: false, errors: ['prompt must be an object map of nodeId → node'] }
  }
  const graph = prompt as WorkflowPrompt
  const ids = Object.keys(graph)
  if (ids.length === 0) return { ok: false, errors: ['prompt is empty'] }

  const known = knownClassTypes()
  const errors: string[] = []

  for (const id of ids) {
    const node = graph[id]
    if (!node || typeof node !== 'object') {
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
    if (!node.inputs || typeof node.inputs !== 'object' || Array.isArray(node.inputs)) {
      errors.push(`node ${id}: inputs must be an object`)
      continue
    }

    const def = getNodeDefinition(node.class_type)!
    const entries = listInputEntries(def)
    const byName = new Map(entries.map((e) => [e.name, e]))

    for (const e of entries) {
      if (e.category === 'required' && !(e.name in node.inputs)) {
        errors.push(`node ${id}: missing required input "${e.name}"`)
      }
    }

    for (const [inputName, raw] of Object.entries(node.inputs)) {
      const meta = byName.get(inputName)
      if (!meta) {
        // 允许透传未知键（宽松），但连线仍要校验目标存在
        if (isWorkflowLink(raw)) {
          const [src] = raw
          if (!graph[src]) errors.push(`node ${id}.${inputName}: link to missing node ${src}`)
        }
        continue
      }
      if (isWorkflowLink(raw)) {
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
    }

    walkInputs(node.inputs, ([src]) => {
      if (!graph[src]) errors.push(`node ${id}: link to missing node ${src}`)
    })
  }

  const order = topoSort(graph)
  if (!order) {
    errors.push('graph contains a cycle')
  }

  log.debug(
    { nodeCount: ids.length, errorCount: errors.length, ms: Date.now() - startedAt },
    'workflow validate done',
  )
  if (errors.length) return { ok: false, errors: [...new Set(errors)] }
  return { ok: true, order: order! }
}

/** Kahn 拓扑排序；有环返回 null */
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
