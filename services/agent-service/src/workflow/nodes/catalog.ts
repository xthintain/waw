import type { WorkflowNodeDefinition } from './comfy-schema'

/** 内置节点目录（ComfyUI 风格元数据；可执行子集） */
export const NODE_DEFINITIONS: WorkflowNodeDefinition[] = [
  {
    class_type: 'InputText',
    display_name: 'Text Input',
    category: 'input',
    description: '字符串入口。',
    search_aliases: ['text', 'string', 'prompt'],
    input_types: {
      required: { text: ['STRING', { multiline: true, default: '' }] },
    },
    return_types: ['STRING'],
    return_names: ['text'],
  },
  {
    class_type: 'InputJson',
    display_name: 'JSON Input',
    category: 'input',
    description: 'JSON 值入口。',
    input_types: {
      required: { value: ['JSON', { default: null }] },
    },
    return_types: ['JSON'],
    return_names: ['value'],
  },
  {
    class_type: 'InputInt',
    display_name: 'Integer Input',
    category: 'input',
    description: '整数入口。',
    input_types: {
      required: { value: ['INT', { default: 0 }] },
    },
    return_types: ['INT'],
    return_names: ['value'],
  },
  {
    class_type: 'InputFloat',
    display_name: 'Float Input',
    category: 'input',
    description: '浮点入口。',
    input_types: {
      required: { value: ['FLOAT', { default: 0, step: 0.01 }] },
    },
    return_types: ['FLOAT'],
    return_names: ['value'],
  },
  {
    class_type: 'InputBoolean',
    display_name: 'Boolean Input',
    category: 'input',
    description: '布尔入口。',
    input_types: {
      required: { value: ['BOOLEAN', { default: false }] },
    },
    return_types: ['BOOLEAN'],
    return_names: ['value'],
  },
  {
    class_type: 'Agent',
    display_name: 'Agent',
    category: 'agent',
    description: '调用会话 Agent（LLM + 工具循环）；对话写入绑定 session。',
    search_aliases: ['llm', 'chat', 'assistant'],
    input_types: {
      required: { prompt: ['STRING', { multiline: true }] },
      optional: {
        system: ['STRING', { multiline: true }],
        model_id: ['STRING', { tooltip: 'Hub 模型条目 id，可选' }],
      },
    },
    return_types: ['AGENT_REPLY', 'STRING'],
    return_names: ['reply', 'text'],
    output_tooltips: ['Agent 回复（AGENT_REPLY）', '同内容字符串'],
  },
  {
    class_type: 'Tool',
    display_name: 'Tool Call',
    category: 'agent',
    description: '单次调用已注册工具（shell_exec、http_fetch 等）。',
    search_aliases: ['function', 'mcp'],
    input_types: {
      required: {
        name: ['STRING', { tooltip: '工具名，如 shell_exec' }],
      },
      optional: {
        args: ['JSON', { default: {} }],
      },
    },
    return_types: ['STRING', 'TOOL_RESULT'],
    return_names: ['text', 'result'],
  },
  {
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
  {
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
  {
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
  {
    class_type: 'JsonGet',
    display_name: 'JSON Get',
    category: 'json',
    description: '按点路径取值，如 a.b.0',
    input_types: {
      required: {
        value: ['JSON'],
        path: ['STRING', { default: '' }],
      },
    },
    return_types: ['ANY', 'STRING'],
    return_names: ['value', 'text'],
  },
  {
    class_type: 'Switch',
    display_name: 'Switch',
    category: 'logic',
    description: 'condition 为真取 a，否则取 b。',
    input_types: {
      required: {
        condition: ['BOOLEAN'],
        a: ['ANY'],
        b: ['ANY'],
      },
    },
    return_types: ['ANY'],
    return_names: ['value'],
  },
  {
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
]

const byType = new Map(NODE_DEFINITIONS.map((d) => [d.class_type, d]))

export function getNodeDefinition(classType: string): WorkflowNodeDefinition | undefined {
  return byType.get(classType)
}

export function listNodeDefinitions(): WorkflowNodeDefinition[] {
  return [...NODE_DEFINITIONS]
}

export function knownClassTypes(): Set<string> {
  return new Set(NODE_DEFINITIONS.map((d) => d.class_type))
}
