/**
 * Template parameters: the literal inputs of `InputText` / `InputInt` / … nodes.
 *
 * A template's INPUT nodes are its knobs — the things a caller fills per run —
 * so this module is what turns a stored graph into a small form (`extractFillSlots`),
 * applies what the caller supplied (`applyFills`), and describes the form to the
 * model as JSON Schema (`fillSlotsToJsonSchemaProperties`). Links are never
 * fillable: replacing a wire with a literal would silently cut the graph.
 *
 * Ported from the web agent's `fill-slots.ts`; the async wrappers there exist
 * because its node registry loads lazily. Here the kinds are in-process, so the
 * exports are synchronous — same semantics, one less await for every caller.
 */
import { fillableClassTypes, fillValueTypeFor } from './kinds.js'
import { isWorkflowLink, type WorkflowNode, type WorkflowPrompt } from './types.js'

export interface WorkflowFillSlot {
  /** `nodeId.field` */
  key: string
  nodeId: string
  field: string
  classType: string
  valueType: 'string' | 'number' | 'boolean' | 'json'
  current: unknown
  label: string
}

/** Literal slots of the input nodes, links skipped, sorted by key. */
export function extractFillSlots(prompt: WorkflowPrompt): WorkflowFillSlot[] {
  const slots: WorkflowFillSlot[] = []
  const fillable = fillableClassTypes()
  for (const [nodeId, node] of Object.entries(prompt)) {
    if (!fillable.has(node.class_type)) continue
    for (const [field, value] of Object.entries(node.inputs ?? {})) {
      if (isWorkflowLink(value)) continue
      slots.push({
        key: `${nodeId}.${field}`,
        nodeId,
        field,
        classType: node.class_type,
        valueType: fillValueTypeFor(node.class_type) ?? 'string',
        current: value,
        label: `${node.class_type} #${nodeId}.${field}`,
      })
    }
  }
  return slots.sort((a, b) => a.key.localeCompare(b.key))
}

/** Write literals back by slot key; unknown keys and links are left alone. */
export function applyFills(prompt: WorkflowPrompt, fills: Record<string, unknown>): WorkflowPrompt {
  const next: WorkflowPrompt = structuredClone(prompt)
  const fillable = fillableClassTypes()
  for (const [key, value] of Object.entries(fills)) {
    const dot = key.indexOf('.')
    if (dot <= 0) continue
    const nodeId = key.slice(0, dot)
    const field = key.slice(dot + 1)
    const node: WorkflowNode | undefined = next[nodeId]
    if (!node || !fillable.has(node.class_type)) continue
    if (isWorkflowLink(node.inputs?.[field])) continue
    node.inputs = { ...(node.inputs ?? {}), [field]: value }
  }
  return next
}

/** The fill slots as JSON Schema properties for the model's `fills` object. */
export function fillSlotsToJsonSchemaProperties(
  slots: WorkflowFillSlot[],
): Record<string, Record<string, unknown>> {
  const props: Record<string, Record<string, unknown>> = {}
  for (const s of slots) {
    const base: Record<string, unknown> = {
      description: `${s.label}（当前: ${JSON.stringify(s.current)}）`,
    }
    if (s.valueType === 'boolean') base.type = 'boolean'
    else if (s.valueType === 'number') base.type = 'number'
    else if (s.valueType !== 'json') base.type = 'string'
    props[s.key] = base
  }
  return props
}
