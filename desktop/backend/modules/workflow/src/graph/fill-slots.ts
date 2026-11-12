import type { WorkflowInputValue, WorkflowPrompt } from '@desktop/shared-types'
import { fillableClassTypes, fillValueTypeFor } from '../nodes/kinds/registry'
import { isWorkflowLink } from './types'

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

/** 从入口节点抽取可填字面量槽位（跳过连线引用）。 */
export async function extractFillSlots(prompt: WorkflowPrompt): Promise<WorkflowFillSlot[]> {
  const slots: WorkflowFillSlot[] = []
  const fillableTypes = await fillableClassTypes()
  for (const [nodeId, node] of Object.entries(prompt)) {
    if (!fillableTypes.has(node.class_type)) continue
    const inputs = node.inputs ?? {}
    for (const [field, value] of Object.entries(inputs)) {
      if (isWorkflowLink(value)) continue
      slots.push({
        key: `${nodeId}.${field}`,
        nodeId,
        field,
        classType: node.class_type,
        valueType: (await fillValueTypeFor(node.class_type)) ?? 'string',
        current: value,
        label: `${node.class_type} #${nodeId}.${field}`,
      })
    }
  }
  return slots.sort((a, b) => a.key.localeCompare(b.key))
}

/** 按 slot key 写回字面量；未知 key 忽略；不修改边。 */
export async function applyFills(
  prompt: WorkflowPrompt,
  fills: Record<string, unknown>,
): Promise<WorkflowPrompt> {
  return (await applyFillsReport(prompt, fills)).prompt
}

/**
 * 同 applyFills，但把「哪些填参真的写进去了」一并返回。
 *
 * 未知 nodeId、不可填的 class、指向边的字段都是**静默跳过**的；调用方（
 * workflow::fill_run）如果把入参原样回显成 appliedFills，模型会以为全都生效了。
 */
export async function applyFillsReport(
  prompt: WorkflowPrompt,
  fills: Record<string, unknown>,
): Promise<{ prompt: WorkflowPrompt; applied: string[]; skipped: string[] }> {
  const next: WorkflowPrompt = structuredClone(prompt)
  const fillableTypes = await fillableClassTypes()
  const applied: string[] = []
  const skipped: string[] = []
  const skip = (key: string): void => {
    skipped.push(key)
  }
  for (const [key, value] of Object.entries(fills)) {
    const dot = key.indexOf('.')
    if (dot <= 0) {
      skip(key)
      continue
    }
    const nodeId = key.slice(0, dot)
    const field = key.slice(dot + 1)
    const node = next[nodeId]
    if (!node || !fillableTypes.has(node.class_type)) {
      skip(key)
      continue
    }
    if (isWorkflowLink(node.inputs?.[field])) {
      skip(key)
      continue
    }
    node.inputs = {
      ...(node.inputs ?? {}),
      [field]: value as WorkflowInputValue,
    }
    applied.push(key)
  }
  return { prompt: next, applied, skipped }
}

/** 把 fillSlots 收成给模型看的 JSON Schema properties（fills 对象内）。 */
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
