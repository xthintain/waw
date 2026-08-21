import { toolCapability } from '../../lib/tool-catalog'
import type {
  WorkflowInputValue,
  WorkflowNode,
  WorkflowNodeProgress,
  WorkflowPrompt,
} from '@waw/shared-types'
import { isWorkflowLink } from './is-workflow-link'

export type NodeDisplayKind = 'script' | 'tool' | 'agent' | 'input' | 'output' | 'other'

export interface NodeDisplayModel {
  id: string
  classType: string
  status: WorkflowNodeProgress['status'] | 'unknown'
  startedAt?: string
  endedAt?: string
  error?: string
  kind: NodeDisplayKind
  /** 侧栏主内容：脚本 / 命令 / 提示词等 */
  primaryLabel: string
  primaryText: string | null
  /** 完整 inputs 快照（字面量已展开为可读） */
  inputsPreview: Record<string, unknown>
  toolName?: string
}

function previewValue(v: WorkflowInputValue): unknown {
  if (isWorkflowLink(v)) return `← ${v[0]}[${v[1]}]`
  if (Array.isArray(v)) return v.map((x) => previewValue(x as WorkflowInputValue))
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, val] of Object.entries(v)) out[k] = previewValue(val as WorkflowInputValue)
    return out
  }
  return v
}

function inputsPreview(node: WorkflowNode | undefined): Record<string, unknown> {
  if (!node) return {}
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(node.inputs ?? {})) {
    out[k] = previewValue(v)
  }
  return out
}

function resolveKind(classType: string, toolName?: string): NodeDisplayKind {
  if (classType === 'Tool' && toolCapability(toolName ?? '').isShell) return 'script'
  if (classType === 'Tool') return 'tool'
  if (classType === 'Agent') return 'agent'
  if (classType.startsWith('Input')) return 'input'
  if (classType === 'Output') return 'output'
  return 'other'
}

function extractPrimary(
  classType: string,
  node: WorkflowNode | undefined,
): { label: string; text: string | null; toolName?: string } {
  if (!node) return { label: '内容', text: null }
  const inputs = node.inputs ?? {}

  if (classType === 'Tool') {
    const toolName = typeof inputs.name === 'string' ? inputs.name : undefined
    const args =
      inputs.args && typeof inputs.args === 'object' && !Array.isArray(inputs.args)
        ? (inputs.args as Record<string, unknown>)
        : {}
    if (toolCapability(toolName ?? '').isShell) {
      const command = typeof args.command === 'string' ? args.command : null
      return { label: '脚本 / 命令', text: command, toolName }
    }
    if (toolName && toolName.startsWith('web::')) {
      const url = typeof args.url === 'string' ? args.url : JSON.stringify(args, null, 2)
      return { label: '请求', text: url, toolName }
    }
    return {
      label: `工具 ${toolName ?? '?'}`,
      text: Object.keys(args).length ? JSON.stringify(args, null, 2) : null,
      toolName,
    }
  }

  if (classType === 'Agent') {
    const prompt = inputs.prompt
    const text =
      typeof prompt === 'string'
        ? prompt
        : prompt != null
          ? JSON.stringify(previewValue(prompt as WorkflowInputValue), null, 2)
          : null
    return { label: 'Agent 提示', text }
  }

  if (classType === 'InputText') {
    return {
      label: '文本输入',
      text: typeof inputs.text === 'string' ? inputs.text : null,
    }
  }

  if (classType.startsWith('Input')) {
    const value = inputs.value ?? inputs.text
    return {
      label: '输入值',
      text:
        value == null ? null : typeof value === 'string' ? value : JSON.stringify(value, null, 2),
    }
  }

  if (classType === 'Output') {
    const value = inputs.value
    return {
      label: '输出绑定',
      text:
        value == null
          ? null
          : typeof value === 'string'
            ? value
            : JSON.stringify(previewValue(value as WorkflowInputValue), null, 2),
    }
  }

  return {
    label: '节点入参',
    text: JSON.stringify(inputsPreview(node), null, 2),
  }
}

/** 将 progress 节点与 prompt 图合并为可展示模型（按执行顺序）。 */
export function buildNodeDisplayList(
  prompt: WorkflowPrompt,
  progressNodes?: WorkflowNodeProgress[],
): NodeDisplayModel[] {
  const order =
    progressNodes && progressNodes.length > 0 ? progressNodes.map((n) => n.id) : Object.keys(prompt)

  const byId = new Map(progressNodes?.map((n) => [n.id, n]) ?? [])

  return order.map((id) => {
    const def = prompt[id]
    const prog = byId.get(id)
    const classType = prog?.classType || def?.class_type || 'Unknown'
    const primary = extractPrimary(classType, def)
    return {
      id,
      classType,
      status: prog?.status ?? 'unknown',
      startedAt: prog?.startedAt,
      endedAt: prog?.endedAt,
      error: prog?.error,
      kind: resolveKind(classType, primary.toolName),
      primaryLabel: primary.label,
      primaryText: primary.text,
      inputsPreview: inputsPreview(def),
      toolName: primary.toolName,
    }
  })
}
