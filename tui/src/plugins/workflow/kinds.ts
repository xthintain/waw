/**
 * The executable node kinds, ported from the web agent's `workflow/nodes/kinds`.
 *
 * WHAT A NODE MAY TOUCH
 *
 * The web version receives an `AgentRunner`, a `ToolRegistry`, a `ToolExecutor`
 * and a memory. Here it receives the two ACTS those existed for, as functions:
 * `nested` (run one isolated child turn) and `callTool` (invoke a tool through
 * the kernel executor). That is the same narrowing the plugin boundary applies
 * everywhere else — a node describes what it needs done, and the program decides
 * how — and it is what keeps a node from reaching a conversation's history or
 * approving its own shell command.
 *
 * The Agent node is deliberately ISOLATED, as on the web: no parent history goes
 * in and no message goes back to the conversation, so a workflow's internal turns
 * cannot pollute the chat the user is reading.
 */
import type { CallToolResult } from '../../plugin/bundled.js'
import type { IoType, WorkflowNodeDefinition } from './types.js'
import type { NodeExecContext } from './exec-context.js'
import { executeAgentDag } from './agent-dag/execute.js'
import { executeDynamicAgents } from './dynamic-agents/execute.js'

export type { NodeExecContext }

export type NodeExecutor = (
  resolvedInputs: Record<string, unknown>,
  ctx: NodeExecContext,
) => Promise<unknown[]>

export interface NodeKind {
  def: WorkflowNodeDefinition
  execute: NodeExecutor
  /** True when the node's inputs are user-fillable template parameters. */
  fillable?: boolean
  fillValueType?: 'string' | 'number' | 'boolean' | 'json'
}

function defineNode(kind: NodeKind): NodeKind {
  return kind
}

function asString(v: unknown, fallback = ''): string {
  return v == null ? fallback : String(v)
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

function textResult(result: CallToolResult): string {
  return result.content
    .filter((c): c is { type: 'text'; text: string } => c.type === 'text')
    .map((c) => c.text)
    .join('\n')
}

/* ------------------------------------------------------------------ inputs */

const InputText = defineNode({
  def: {
    class_type: 'InputText',
    display_name: 'Text Input',
    category: 'input',
    description: '字符串入口。',
    search_aliases: ['text', 'string', 'prompt'],
    input_types: { required: { text: ['STRING', { multiline: true, default: '' }] } },
    return_types: ['STRING'],
    return_names: ['text'],
  },
  execute: async (inputs) => [asString(inputs.text)],
  fillable: true,
  fillValueType: 'string',
})

const InputJson = defineNode({
  def: {
    class_type: 'InputJson',
    display_name: 'JSON Input',
    category: 'input',
    description: 'JSON 值入口。',
    input_types: { required: { value: ['JSON', { default: null }] } },
    return_types: ['JSON'],
    return_names: ['value'],
  },
  execute: async (inputs) => [inputs.value ?? null],
  fillable: true,
  fillValueType: 'json',
})

const InputInt = defineNode({
  def: {
    class_type: 'InputInt',
    display_name: 'Integer Input',
    category: 'input',
    description: '整数入口。',
    input_types: { required: { value: ['INT', { default: 0 }] } },
    return_types: ['INT'],
    return_names: ['value'],
  },
  execute: async (inputs) => {
    const n = Number(inputs.value ?? 0)
    return [Number.isFinite(n) ? Math.trunc(n) : 0]
  },
  fillable: true,
  fillValueType: 'number',
})

const InputFloat = defineNode({
  def: {
    class_type: 'InputFloat',
    display_name: 'Float Input',
    category: 'input',
    description: '浮点入口。',
    input_types: { required: { value: ['FLOAT', { default: 0, step: 0.01 }] } },
    return_types: ['FLOAT'],
    return_names: ['value'],
  },
  execute: async (inputs) => {
    const n = Number(inputs.value ?? 0)
    return [Number.isFinite(n) ? n : 0]
  },
  fillable: true,
  fillValueType: 'number',
})

const InputBoolean = defineNode({
  def: {
    class_type: 'InputBoolean',
    display_name: 'Boolean Input',
    category: 'input',
    description: '布尔入口。',
    input_types: { required: { value: ['BOOLEAN', { default: false }] } },
    return_types: ['BOOLEAN'],
    return_names: ['value'],
  },
  execute: async (inputs) => {
    const v = inputs.value
    if (typeof v === 'boolean') return [v]
    if (typeof v === 'string') return [v === 'true' || v === '1']
    return [Boolean(v)]
  },
  fillable: true,
  fillValueType: 'boolean',
})

/* ------------------------------------------------------------------- agent */

const AgentNode = defineNode({
  def: {
    class_type: 'Agent',
    display_name: 'Agent',
    category: 'agent',
    description: '调用会话 Agent（LLM + 工具循环）；对话写入绑定 session。',
    search_aliases: ['llm', 'chat', 'assistant'],
    input_types: {
      required: { prompt: ['STRING', { multiline: true }] },
      optional: {
        system: ['STRING', { multiline: true }],
        model_id: ['STRING', { tooltip: '模型条目 id，可选（宿主任一即拒绝）' }],
      },
    },
    return_types: ['AGENT_REPLY', 'STRING'],
    return_names: ['reply', 'text'],
    output_tooltips: ['Agent 回复（AGENT_REPLY）', '同内容字符串'],
  },
  execute: async (inputs, ctx) => {
    const prompt = asString(inputs.prompt)
    if (!prompt.trim()) throw new Error('Agent node: prompt required')
    const system = asString(inputs.system).trim()
    const modelId = asString(inputs.model_id).trim()
    const result = await ctx.nested(
      {
        prompt,
        ...(system ? { system } : {}),
        ...(modelId ? { modelId } : {}),
        // Same conversation as the run: without it the child turn fell back to
        // the process workspace while the Tool node next to it (which IS given
        // the session) ran on the remote root — half a graph on each machine.
        ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
      },
      ctx.signal,
    )
    if (!result.ok) throw new Error(result.error ?? 'Agent node failed')
    const text = result.text ?? ''
    return [text, text]
  },
})

const AgentDagNode = defineNode({
  def: {
    class_type: 'AgentDag',
    display_name: 'Agent DAG',
    category: 'agent',
    description:
      '按 spec 里的依赖图并行派发隔离子 agent；每个单元可重试，失败向依赖下游传播 blocked，全部实现后才做集成。',
    search_aliases: ['parallel', 'fan-out', 'dag', 'units'],
    input_types: {
      required: { spec: ['JSON', { tooltip: 'TuiAgentDagSpec：units / dependsOn / prompts' }] },
      optional: {
        system: ['STRING', { multiline: true }],
        integration_prompt: ['STRING', { multiline: true }],
        integration_system: ['STRING', { multiline: true }],
        model_id: ['STRING'],
        deny_tools: ['JSON', { default: [] }],
      },
    },
    return_types: ['JSON', 'STRING', 'STRING'],
    return_names: ['result', 'report', 'message'],
    output_tooltips: ['结构化结果（ok / units / integration）', '逐单元报告', '失败原因'],
  },
  execute: (inputs, ctx) => executeAgentDag(inputs, ctx),
})

const DynamicAgentsNode = defineNode({
  def: {
    class_type: 'DynamicAgents',
    display_name: 'Dynamic Agents',
    category: 'agent',
    description:
      '编排 Agent 在运行中下发新的隔离子 Agent（agent::dispatch 只在本节点派发的上下文里可见）；并发、总数与层级有上限，子 Agent 默认只读。',
    search_aliases: ['dynamic', 'dispatch', 'orchestrator', 'subagents'],
    input_types: {
      required: { prompt: ['STRING', { multiline: true }] },
      optional: {
        system: ['STRING', { multiline: true }],
        model_id: ['STRING'],
        max_concurrent: ['INT', { default: 3, tooltip: '同时运行的动态子 Agent 上限（1-6）' }],
        max_nodes: ['INT', { default: 24, tooltip: '本次运行可下发的动态节点总数上限' }],
        max_depth: ['INT', { default: 2, tooltip: '最大层级：编排器为第 0 层' }],
        deny_tools: ['JSON', { default: [], tooltip: '子 Agent 禁用工具（空前缀=默认只读列表）' }],
        wait_timeout_sec: ['INT', { default: 600, tooltip: 'agent::dispatch wait 的单次上限' }],
      },
    },
    return_types: ['JSON', 'STRING', 'STRING'],
    return_names: ['result', 'report', 'message'],
    output_tooltips: [
      '结构化结果（ok / orchestration / nodes / counts）',
      '逐节点报告 + 编排结论',
      '失败原因',
    ],
  },
  execute: (inputs, ctx) => executeDynamicAgents(inputs, ctx),
})

const ToolNode = defineNode({
  def: {
    class_type: 'Tool',
    display_name: 'Tool Call',
    category: 'agent',
    description: '单次调用已注册工具（shell::exec、web::fetch 等）。',
    search_aliases: ['function', 'mcp'],
    input_types: {
      required: { name: ['STRING', { tooltip: '工具名，如 shell::exec' }] },
      optional: { args: ['JSON', { default: {} }] },
    },
    return_types: ['STRING', 'TOOL_RESULT'],
    return_names: ['text', 'result'],
  },
  execute: async (inputs, ctx) => {
    const name = asString(inputs.name).trim()
    if (!name) throw new Error('Tool node: name required')
    // Same refusal the web runner applies: the graph cannot reach the network when
    // the run's sandbox says it may not, whatever tool name became fashionable.
    if (ctx.network === 'deny' && (name === 'web::fetch' || name === 'browser_use')) {
      throw new Error(`Tool node: network denied for ${name}`)
    }
    const result = await ctx.callTool(name, asRecord(inputs.args), ctx.signal)
    const text = textResult(result)
    if (result.isError) throw new Error(text || `tool ${name} failed`)
    return [text, result]
  },
})

/* ------------------------------------------------------------------ output */

const OutputNode = defineNode({
  def: {
    class_type: 'Output',
    display_name: 'Output',
    category: 'output',
    description: '汇总结论，写入 Run outputs。',
    input_types: {
      required: { value: ['ANY'] },
      optional: { key: ['STRING', { default: '', tooltip: '可选输出键名' }] },
    },
    return_types: ['ANY'],
    return_names: ['value'],
  },
  execute: async (inputs) => [inputs.value ?? null],
})

/* ------------------------------------------------------------------- text */

const TextCombine = defineNode({
  def: {
    class_type: 'TextCombine',
    display_name: 'Combine Text',
    category: 'text',
    description: '拼接两段文本（对齐 ConditioningCombine 思路）。',
    search_aliases: ['concat', 'join', 'merge text'],
    input_types: {
      required: {
        text_a: ['STRING', { multiline: true }],
        text_b: ['STRING', { multiline: true }],
      },
      optional: { separator: ['STRING', { default: '\n' }] },
    },
    return_types: ['STRING'],
    return_names: ['text'],
  },
  execute: async (inputs) => {
    const a = asString(inputs.text_a)
    const b = asString(inputs.text_b)
    const sep = inputs.separator == null ? '\n' : asString(inputs.separator)
    return [a + sep + b]
  },
})

const TextTemplate = defineNode({
  def: {
    class_type: 'TextTemplate',
    display_name: 'Text Template',
    category: 'text',
    description: '简单模板替换：{{key}} 取自 vars JSON。',
    input_types: {
      required: {
        template: ['STRING', { multiline: true }],
        vars: ['JSON', { default: {} }],
      },
    },
    return_types: ['STRING'],
    return_names: ['text'],
  },
  execute: async (inputs) => {
    const template = asString(inputs.template)
    const vars = asRecord(inputs.vars)
    const text = template.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, key: string) => {
      const v = vars[key]
      return v == null ? '' : String(v)
    })
    return [text]
  },
})

/* ------------------------------------------------------------------- logic */

const JsonGet = defineNode({
  def: {
    class_type: 'JsonGet',
    display_name: 'JSON Get',
    category: 'json',
    description: '按点路径取值，如 a.b.0',
    input_types: {
      required: { value: ['JSON'], path: ['STRING', { default: '' }] },
    },
    return_types: ['ANY', 'STRING'],
    return_names: ['value', 'text'],
  },
  execute: async (inputs) => {
    const path = asString(inputs.path).trim()
    let cur: unknown = inputs.value
    if (path) {
      for (const part of path.split('.')) {
        if (cur == null) break
        if (Array.isArray(cur) && /^\d+$/.test(part)) {
          cur = cur[Number(part)]
        } else if (typeof cur === 'object') {
          cur = (cur as Record<string, unknown>)[part]
        } else {
          cur = undefined
          break
        }
      }
    }
    const text = cur == null ? '' : typeof cur === 'string' ? cur : JSON.stringify(cur)
    return [cur ?? null, text]
  },
})

const SwitchNode = defineNode({
  def: {
    class_type: 'Switch',
    display_name: 'Switch',
    category: 'logic',
    description: 'condition 为真取 a，否则取 b。',
    input_types: {
      required: { condition: ['BOOLEAN'], a: ['ANY'], b: ['ANY'] },
    },
    return_types: ['ANY'],
    return_names: ['value'],
  },
  execute: async (inputs) => [inputs.condition ? inputs.a : inputs.b],
})

const AssertNode = defineNode({
  def: {
    class_type: 'Assert',
    display_name: 'Assert',
    category: 'logic',
    description: 'condition 为假时让整个 run 失败；after 只用于排先后（例如先让 Output 落盘）。',
    input_types: {
      required: { condition: ['BOOLEAN'] },
      optional: {
        message: ['STRING', { multiline: true }],
        after: ['ANY'],
      },
    },
    return_types: ['BOOLEAN'],
    return_names: ['ok'],
  },
  execute: async (inputs) => {
    if (!inputs.condition) {
      throw new Error(asString(inputs.message).trim() || 'assertion failed')
    }
    return [true]
  },
})

/* ------------------------------------------------------------------- utils */

const Note = defineNode({
  def: {
    class_type: 'Note',
    display_name: 'Note / Passthrough',
    category: 'utils',
    description: '透传任意值，可附注释（不参与运算）。',
    input_types: {
      required: { value: ['ANY'] },
      optional: { note: ['STRING', { multiline: true, default: '' }] },
    },
    return_types: ['ANY'],
    return_names: ['value'],
  },
  execute: async (inputs) => [inputs.value ?? null],
})

/**
 * The built-in kinds, in the web agent's order.
 *
 * The order is not cosmetic: it is the order `/object_info` and `workflow::list_nodes`
 * present, and the order the canvas (Phase E) groups by category.
 */
export const ALL_NODE_KINDS: readonly NodeKind[] = [
  InputText,
  InputJson,
  InputInt,
  InputFloat,
  InputBoolean,
  AgentNode,
  AgentDagNode,
  DynamicAgentsNode,
  ToolNode,
  OutputNode,
  TextCombine,
  TextTemplate,
  JsonGet,
  SwitchNode,
  AssertNode,
  Note,
]

const BY_TYPE = new Map(ALL_NODE_KINDS.map((k) => [k.def.class_type, k]))

export function getNodeKind(classType: string): NodeKind | undefined {
  return BY_TYPE.get(classType)
}

export function getNodeDefinition(classType: string): WorkflowNodeDefinition | undefined {
  return BY_TYPE.get(classType)?.def
}

export function listNodeDefinitions(): WorkflowNodeDefinition[] {
  return ALL_NODE_KINDS.map((k) => k.def)
}

export function knownClassTypes(): Set<string> {
  return new Set(BY_TYPE.keys())
}

export function fillableClassTypes(): Set<string> {
  return new Set(ALL_NODE_KINDS.filter((k) => k.fillable === true).map((k) => k.def.class_type))
}

export function fillValueTypeFor(classType: string): NodeKind['fillValueType'] | undefined {
  const kind = BY_TYPE.get(classType)
  return kind?.fillable ? kind.fillValueType : undefined
}

/** Re-exported so a node file's IO type and the schema's agree by construction. */
export type { IoType }
