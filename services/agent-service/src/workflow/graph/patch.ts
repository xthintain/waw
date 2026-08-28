// workflow 图增量补丁：支持对已有 prompt 图做逐点修改，
// 让模型不需要每次重建整张图，规避「空格占位 / 一次性全量改写」问题。
import type { WorkflowInputValue, WorkflowPrompt } from '@waw/shared-types'
import { isWorkflowLink } from './types'
import { getNodeDefinition } from '../nodes/catalog'
import { listInputEntries } from '../nodes/comfy-schema'
import { validateWorkflowPrompt } from './validate'
import { layerLogger } from '../../shared/logger'

const log = layerLogger('workflow-patch', 'workflow', 'basic')

export type PatchOpType =
  'addNode' | 'removeNode' | 'renameNode' | 'setInput' | 'setLink' | 'removeInput' | 'updateNode'

export interface AddNodeOp {
  op: 'addNode'
  nodeId: string
  class_type: string
  /** 新建节点的 inputs（可选，先给字面量） */
  inputs?: Record<string, WorkflowInputValue>
  title?: string
  /** nodeId 已存在时：默认报错跳过；'overwrite' 则覆盖已有节点 */
  onExists?: 'error' | 'overwrite'
}

export interface RemoveNodeOp {
  op: 'removeNode'
  nodeId: string
  /** 移除时若下游仍引用本节点：默认清掉这些引用（不破坏图）。true 则报错。 */
  strict?: boolean
}

export interface RenameNodeOp {
  op: 'renameNode'
  nodeId: string
  newId: string
  /** 同时更新所有指向旧 nodeId 的边引用（默认 true） */
  updateLinks?: boolean
}

export interface SetInputOp {
  op: 'setInput'
  nodeId: string
  field: string
  value: WorkflowInputValue
}

export interface SetLinkOp {
  op: 'setLink'
  nodeId: string
  field: string
  /** 源节点 id */
  src: string
  /** 输出槽位，默认 0 */
  slot?: number
}

export interface RemoveInputOp {
  op: 'removeInput'
  nodeId: string
  field: string
}

export interface UpdateNodeOp {
  op: 'updateNode'
  nodeId: string
  /** 仅替换列出的字段；其余保留 */
  inputs?: Record<string, WorkflowInputValue>
  title?: string
  /** 若为 true，先清空全部 inputs 再写入 inputs */
  replaceAll?: boolean
}

export type PatchOp =
  AddNodeOp | RemoveNodeOp | RenameNodeOp | SetInputOp | SetLinkOp | RemoveInputOp | UpdateNodeOp

export interface PatchTemplateRequest {
  prompt: WorkflowPrompt
  ops: PatchOp[]
}

export interface PatchTemplateResult {
  ok: boolean
  prompt?: WorkflowPrompt
  applied: number
  skipped?: string[]
  errors?: string[]
  validation?: { ok: boolean; errors?: string[] }
}

export function applyWorkflowPatch(req: PatchTemplateRequest): PatchTemplateResult {
  const startedAt = Date.now()
  log.debug({ opCount: Array.isArray(req.ops) ? req.ops.length : 0 }, 'workflow patch start')
  const next: WorkflowPrompt = structuredClone(req.prompt)
  const skipped: string[] = []
  const errors: string[] = []
  let applied = 0

  const ops = Array.isArray(req.ops) ? req.ops : []
  for (const op of ops) {
    const r = applyOneOp(next, op)
    if (r.error) {
      if (r.fatal) errors.push(r.error)
      else skipped.push(r.error)
    } else {
      applied += 1
    }
  }

  const validation = validateWorkflowPrompt(next)
  log.debug(
    {
      applied,
      skippedCount: skipped.length,
      errorCount: errors.length,
      ms: Date.now() - startedAt,
    },
    'workflow patch done',
  )
  return {
    ok: errors.length === 0,
    prompt: next,
    applied,
    skipped: skipped.length ? skipped : undefined,
    errors: errors.length ? errors : undefined,
    validation,
  }
}

type OpResult = { error?: string; fatal?: boolean }

function applyOneOp(prompt: WorkflowPrompt, op: PatchOp): OpResult {
  switch (op.op) {
    case 'addNode': {
      const a = op as AddNodeOp
      const { nodeId, class_type, inputs, title } = a
      if (!nodeId || !class_type)
        return { error: 'addNode: nodeId/class_type required', fatal: true }
      const def = getNodeDefinition(class_type)
      if (!def) return { error: `addNode ${nodeId}: unknown class_type ${class_type}`, fatal: true }
      if (prompt[nodeId]) {
        if (a.onExists !== 'overwrite') {
          return { error: `addNode ${nodeId}: 已存在（可用 onExists=overwrite 覆盖）` }
        }
        // overwrite：保留 id，替换类与 inputs
        prompt[nodeId] = { class_type, inputs: inputs ?? {}, _meta: title ? { title } : undefined }
        return {}
      }
      prompt[nodeId] = { class_type, inputs: inputs ?? {}, _meta: title ? { title } : undefined }
      return {}
    }
    case 'removeNode': {
      const r = op as RemoveNodeOp
      const { nodeId, strict } = r
      if (!prompt[nodeId]) return { error: `removeNode ${nodeId}: 不存在` }
      if (strict) {
        for (const other of Object.values(prompt)) {
          if (other === prompt[nodeId]) continue
          if (referencesNode(other, nodeId)) {
            return { error: `removeNode ${nodeId}: 仍被下游引用（strict）`, fatal: true }
          }
        }
      }
      delete prompt[nodeId]
      if (!strict) stripRefsTo(prompt, nodeId)
      return {}
    }
    case 'renameNode': {
      const r = op as RenameNodeOp
      const { nodeId, newId, updateLinks } = r
      if (!prompt[nodeId]) return { error: `renameNode ${nodeId}: 不存在` }
      if (prompt[newId]) return { error: `renameNode: 目标 id ${newId} 已存在` }
      prompt[newId] = prompt[nodeId]
      delete prompt[nodeId]
      if (updateLinks !== false) {
        for (const other of Object.values(prompt)) {
          replaceRefTo(other, nodeId, newId)
        }
      }
      return {}
    }
    case 'setInput': {
      const s = op as SetInputOp
      const node = prompt[s.nodeId]
      if (!node) return { error: `setInput ${s.nodeId}: 不存在` }
      node.inputs = { ...(node.inputs ?? {}), [s.field]: s.value }
      return {}
    }
    case 'setLink': {
      const s = op as SetLinkOp
      const node = prompt[s.nodeId]
      if (!node) return { error: `setLink ${s.nodeId}: 不存在` }
      node.inputs = { ...(node.inputs ?? {}), [s.field]: [s.src, s.slot ?? 0] }
      return {}
    }
    case 'removeInput': {
      const s = op as RemoveInputOp
      const node = prompt[s.nodeId]
      if (!node) return { error: `removeInput ${s.nodeId}: 不存在` }
      const inputs = { ...(node.inputs ?? {}) }
      delete inputs[s.field]
      node.inputs = inputs
      return {}
    }
    case 'updateNode': {
      const s = op as UpdateNodeOp
      const node = prompt[s.nodeId]
      if (!node) return { error: `updateNode ${s.nodeId}: 不存在` }
      node.inputs = s.replaceAll
        ? { ...(s.inputs ?? {}) }
        : { ...(node.inputs ?? {}), ...(s.inputs ?? {}) }
      if (s.title !== undefined) node._meta = { ...(node._meta ?? {}), title: s.title }
      return {}
    }
    default:
      return { error: `未知 op: ${(op as { op?: string }).op ?? ''}`, fatal: true }
  }
}

function referencesNode(
  node: { inputs?: Record<string, WorkflowInputValue> },
  nodeId: string,
): boolean {
  return collectRefs(node).has(nodeId)
}

function stripRefsTo(prompt: WorkflowPrompt, nodeId: string): void {
  for (const other of Object.values(prompt)) {
    const inputs = other.inputs ?? {}
    const next: Record<string, WorkflowInputValue> = {}
    for (const [k, v] of Object.entries(inputs)) {
      if (isWorkflowLink(v) && v[0] === nodeId) continue
      next[k] = v
    }
    other.inputs = next
  }
}

function replaceRefTo(
  node: { inputs?: Record<string, WorkflowInputValue> },
  oldId: string,
  newId: string,
): void {
  const inputs = node.inputs ?? {}
  const next: Record<string, WorkflowInputValue> = {}
  for (const [k, v] of Object.entries(inputs)) {
    next[k] = isWorkflowLink(v) && v[0] === oldId ? [newId, v[1]] : v
  }
  node.inputs = next
}

function collectRefs(node: { inputs?: Record<string, WorkflowInputValue> }): Set<string> {
  const set = new Set<string>()
  const walk = (v: WorkflowInputValue): void => {
    if (isWorkflowLink(v)) set.add(v[0])
    else if (Array.isArray(v)) v.forEach(walk)
    else if (v && typeof v === 'object')
      Object.values(v as Record<string, WorkflowInputValue>).forEach(walk)
  }
  for (const v of Object.values(node.inputs ?? {})) walk(v)
  return set
}

/** 供前端 / 工具在展示可编辑字段时参考：列出某节点的必填+可选输入名。 */
export function listEditableFields(classType: string): string[] {
  const def = getNodeDefinition(classType)
  if (!def) return []
  return listInputEntries(def).map((e) => e.name)
}
