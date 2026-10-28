/**
 * ComfyUI's `INPUT_TYPES` / `RETURN_TYPES` reading rules.
 *
 * Kept separate from the node kinds so the validator can answer "is this link
 * type-compatible?" without importing the node implementations (which reach the
 * agent runtime, and would make validation depend on a live LLM).
 */
import type {
  InputCategory,
  InputExtra,
  InputSpec,
  IoType,
  WorkflowNodeDefinition,
} from './types.js'

export interface InputEntry {
  name: string
  category: InputCategory
  type: IoType
  extra: InputExtra
}

function normalizeInputSpec(spec: InputSpec): { type: IoType; extra: InputExtra } {
  if (typeof spec === 'string') return { type: spec, extra: {} }
  return { type: spec[0], extra: spec[1] ?? {} }
}

export function listInputEntries(def: WorkflowNodeDefinition): InputEntry[] {
  const out: InputEntry[] = []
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

/** Can an output of `from` feed an input of `to`? */
export function typesCompatible(from: IoType, to: IoType): boolean {
  if (to === 'ANY' || from === 'ANY') return true
  if (from === to) return true
  // Lenient: a reply/result is text (and structured JSON) as far as wires care.
  if (to === 'STRING' && (from === 'AGENT_REPLY' || from === 'TOOL_RESULT')) return true
  if (to === 'JSON' && (from === 'TOOL_RESULT' || from === 'AGENT_REPLY')) return true
  return false
}

/** ComfyUI `object_info` entry, for the UI and the model-facing tool. */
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
