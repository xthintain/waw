/**
 * ComfyUI 对齐的节点 IO 类型与定义 schema。
 * 参考 vendor/ComfyUI/nodes.py + comfy_execution/graph.get_input_info
 * 不移植图像/Latent 运行时，只迁协议与可在 Agent 工作区执行的节点。
 */

/** 槽位数据类型（连线校验用；ANY 可接任意） */
export type IoType =
  'STRING' | 'INT' | 'FLOAT' | 'BOOLEAN' | 'JSON' | 'ANY' | 'AGENT_REPLY' | 'TOOL_RESULT'

export type InputCategory = 'required' | 'optional' | 'hidden'

export interface InputExtra {
  default?: unknown
  multiline?: boolean
  min?: number
  max?: number
  step?: number
  tooltip?: string
  /** 下拉选项（ComfyUI combo） */
  options?: string[]
}

/** ComfyUI：`(TYPE, { extras })` 或仅 `TYPE` */
export type InputSpec = [IoType, InputExtra?] | IoType

export interface NodeInputTypes {
  required?: Record<string, InputSpec>
  optional?: Record<string, InputSpec>
  hidden?: Record<string, InputSpec>
}

export interface WorkflowNodeDefinition {
  class_type: string
  display_name: string
  category: string
  description: string
  search_aliases?: string[]
  input_types: NodeInputTypes
  return_types: IoType[]
  return_names?: string[]
  /** 输出提示（对齐 OUTPUT_TOOLTIPS） */
  output_tooltips?: string[]
}

function normalizeInputSpec(spec: InputSpec): { type: IoType; extra: InputExtra } {
  if (typeof spec === 'string') return { type: spec, extra: {} }
  return { type: spec[0], extra: spec[1] ?? {} }
}

export function listInputEntries(
  def: WorkflowNodeDefinition,
): Array<{ name: string; category: InputCategory; type: IoType; extra: InputExtra }> {
  const out: Array<{ name: string; category: InputCategory; type: IoType; extra: InputExtra }> = []
  for (const category of ['required', 'optional', 'hidden'] as const) {
    const block = def.input_types[category]
    if (!block) continue
    for (const [name, spec] of Object.entries(block)) {
      const n = normalizeInputSpec(spec)
      out.push({ name, category, type: n.type, extra: n.extra })
    }
  }
  return out
}

/** 源输出类型是否可接到目标输入 */
export function typesCompatible(from: IoType, to: IoType): boolean {
  if (to === 'ANY' || from === 'ANY') return true
  if (from === to) return true
  // 宽松：AGENT_REPLY / TOOL_RESULT 可当 STRING 用
  if (to === 'STRING' && (from === 'AGENT_REPLY' || from === 'TOOL_RESULT')) return true
  if (to === 'JSON' && (from === 'TOOL_RESULT' || from === 'AGENT_REPLY')) return true
  return false
}

/** ComfyUI object_info 风格条目（供 UI / 模型工具消费） */
export function toObjectInfoEntry(def: WorkflowNodeDefinition): Record<string, unknown> {
  const required: Record<string, unknown> = {}
  const optional: Record<string, unknown> = {}
  for (const e of listInputEntries(def)) {
    const payload = [e.type, e.extra]
    if (e.category === 'required') required[e.name] = payload
    else if (e.category === 'optional') optional[e.name] = payload
  }
  return {
    class_type: def.class_type,
    display_name: def.display_name,
    category: def.category,
    description: def.description,
    search_aliases: def.search_aliases ?? [],
    input: { required, optional },
    output: def.return_types,
    output_name: def.return_names ?? def.return_types.map((_, i) => `out_${i}`),
    output_tooltips: def.output_tooltips ?? [],
  }
}
