/**
 * Incremental graph edits, ported from the web agent's `graph/patch.ts`.
 *
 * The point of a patch (rather than "send me the whole graph again") is that the
 * model can change one field of one node without restating the rest — which is
 * where whole-graph rewrites lose links and fill in placeholders. Semantics are
 * kept identical so a patch accepted there behaves the same here, including the
 * odd corners: a non-fatal op is SKIPPED (reported in `skipped`), a fatal one is
 * an error, and validation runs regardless so the caller sees whether the result
 * is runnable.
 */
import { getNodeDefinition } from './kinds.js'
import { isWorkflowLink, type WorkflowNode, type WorkflowPrompt } from './types.js'
import { validateWorkflowPrompt } from './validate.js'

export type PatchOpType =
  'addNode' | 'removeNode' | 'renameNode' | 'setInput' | 'setLink' | 'removeInput' | 'updateNode'

type NodeInputs = Record<string, unknown>

export interface AddNodeOp {
  op: 'addNode'
  nodeId: string
  class_type: string
  /** New node's literal inputs (optional). */
  inputs?: NodeInputs
  title?: string
  /** When the id exists: default skip; `'overwrite'` replaces the node. */
  onExists?: 'error' | 'overwrite'
}

export interface RemoveNodeOp {
  op: 'removeNode'
  nodeId: string
  /** When downstream nodes still reference it: default strips those refs; true errors. */
  strict?: boolean
}

export interface RenameNodeOp {
  op: 'renameNode'
  nodeId: string
  newId: string
  /** Rewrite links that point at the old id (default true). */
  updateLinks?: boolean
}

export interface SetInputOp {
  op: 'setInput'
  nodeId: string
  field: string
  value: unknown
}

export interface SetLinkOp {
  op: 'setLink'
  nodeId: string
  field: string
  /** Source node id. */
  src: string
  /** Output slot, default 0. */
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
  /** Only the listed fields are replaced. */
  inputs?: NodeInputs
  title?: string
  /** Clear all inputs before writing `inputs`. */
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
  return {
    ok: errors.length === 0,
    prompt: next,
    applied,
    ...(skipped.length ? { skipped } : {}),
    ...(errors.length ? { errors } : {}),
    validation,
  }
}

interface OpResult {
  error?: string
  fatal?: boolean
}

function applyOneOp(prompt: WorkflowPrompt, op: PatchOp): OpResult {
  switch (op.op) {
    case 'addNode': {
      const { nodeId, class_type, inputs, title } = op
      if (!nodeId || !class_type)
        return { error: 'addNode: nodeId/class_type required', fatal: true }
      if (!getNodeDefinition(class_type)) {
        return { error: `addNode ${nodeId}: unknown class_type ${class_type}`, fatal: true }
      }
      if (prompt[nodeId] && op.onExists !== 'overwrite') {
        return { error: `addNode ${nodeId}: 已存在（可用 onExists=overwrite 覆盖）` }
      }
      prompt[nodeId] = {
        class_type,
        inputs: inputs ?? {},
        ...(title ? { _meta: { title } } : {}),
      }
      return {}
    }
    case 'removeNode': {
      const { nodeId, strict } = op
      if (!prompt[nodeId]) return { error: `removeNode ${nodeId}: 不存在` }
      if (strict) {
        for (const other of Object.values(prompt)) {
          if (other === prompt[nodeId]) continue
          if (referencesNode(other.inputs, nodeId)) {
            return { error: `removeNode ${nodeId}: 仍被下游引用（strict）`, fatal: true }
          }
        }
      }
      delete prompt[nodeId]
      if (!strict) stripRefsTo(prompt, nodeId)
      return {}
    }
    case 'renameNode': {
      const { nodeId, newId, updateLinks } = op
      if (!prompt[nodeId]) return { error: `renameNode ${nodeId}: 不存在` }
      if (prompt[newId]) return { error: `renameNode: 目标 id ${newId} 已存在` }
      prompt[newId] = prompt[nodeId]!
      delete prompt[nodeId]
      if (updateLinks !== false) {
        for (const other of Object.values(prompt)) replaceRefTo(other, nodeId, newId)
      }
      return {}
    }
    case 'setInput': {
      const node = prompt[op.nodeId]
      if (!node) return { error: `setInput ${op.nodeId}: 不存在` }
      node.inputs = { ...(node.inputs ?? {}), [op.field]: op.value }
      return {}
    }
    case 'setLink': {
      const node = prompt[op.nodeId]
      if (!node) return { error: `setLink ${op.nodeId}: 不存在` }
      node.inputs = { ...(node.inputs ?? {}), [op.field]: [op.src, op.slot ?? 0] }
      return {}
    }
    case 'removeInput': {
      const node = prompt[op.nodeId]
      if (!node) return { error: `removeInput ${op.nodeId}: 不存在` }
      const inputs = { ...(node.inputs ?? {}) }
      delete inputs[op.field]
      node.inputs = inputs
      return {}
    }
    case 'updateNode': {
      const node = prompt[op.nodeId]
      if (!node) return { error: `updateNode ${op.nodeId}: 不存在` }
      node.inputs = op.replaceAll
        ? { ...(op.inputs ?? {}) }
        : { ...(node.inputs ?? {}), ...(op.inputs ?? {}) }
      if (op.title !== undefined) node._meta = { ...(node._meta ?? {}), title: op.title }
      return {}
    }
    default:
      return { error: `未知 op: ${(op as { op?: string }).op ?? ''}`, fatal: true }
  }
}

function referencesNode(inputs: NodeInputs | undefined, nodeId: string): boolean {
  return collectRefs(inputs).has(nodeId)
}

function stripRefsTo(prompt: WorkflowPrompt, nodeId: string): void {
  for (const other of Object.values(prompt)) {
    const next: NodeInputs = {}
    for (const [k, v] of Object.entries(other.inputs ?? {})) {
      if (isWorkflowLink(v) && v[0] === nodeId) continue
      next[k] = v
    }
    other.inputs = next
  }
}

function replaceRefTo(node: WorkflowNode, oldId: string, newId: string): void {
  const next: NodeInputs = {}
  for (const [k, v] of Object.entries(node.inputs ?? {})) {
    next[k] = isWorkflowLink(v) && v[0] === oldId ? [newId, v[1]] : v
  }
  node.inputs = next
}

function collectRefs(inputs: NodeInputs | undefined): Set<string> {
  const set = new Set<string>()
  const walk = (v: unknown): void => {
    if (isWorkflowLink(v)) set.add(v[0])
    else if (Array.isArray(v)) v.forEach(walk)
    else if (v && typeof v === 'object') Object.values(v as NodeInputs).forEach(walk)
  }
  for (const v of Object.values(inputs ?? {})) walk(v)
  return set
}
