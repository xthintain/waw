// human_input：HITL 工具定义（MCP 标准）。执行不走 ToolExecutor——
// AgentRunner 按工具名拦截，产 human_in_the_loop 事件，等前端 hitl_response。
// 注册到 ToolRegistry 仅是为了进入 LLM 的 tools 列表（OpenAI tool_use）。
import type { CallToolResult, HitlOption, ToolDefinition } from '@desktop/shared-types'
import type { ToolContext, ToolHandler } from '@desktop/shared/tools/tool-registry'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('human-input', 'tool', 'basic')

/** A dialog is a decision, not a menu of everything. */
export const ASK_HUMAN_MAX_OPTIONS = 6

/**
 * 模型可能给字符串或 `{ label, value?, description? }`；统一归一化，
 * 让桌面弹窗、Web 弹窗与终端看到同一份 `HitlOption[]`，并由界面追加「Other」。
 */
export function normalizeAskHumanOptions(raw: unknown): HitlOption[] {
  if (!Array.isArray(raw)) return []
  const out: HitlOption[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (out.length >= ASK_HUMAN_MAX_OPTIONS) break
    let label = ''
    let value = ''
    let description: string | undefined
    if (typeof item === 'string') {
      label = item.trim()
      value = label
    } else if (item && typeof item === 'object') {
      const row = item as { label?: unknown; value?: unknown; description?: unknown }
      label = typeof row.label === 'string' ? row.label.trim() : ''
      value = typeof row.value === 'string' ? row.value.trim() : ''
      if (!label && value) label = value
      if (!value && label) value = label
      if (typeof row.description === 'string' && row.description.trim()) {
        description = row.description.trim()
      }
    }
    if (!label || !value || seen.has(value)) continue
    seen.add(value)
    out.push({ value, label, ...(description ? { description } : {}) })
  }
  return out
}

export const humanInputTool: ToolDefinition = {
  name: 'misc::ask_human',
  description:
    'Ask the human operator a question and wait for their reply (human-in-the-loop). Use when a decision, confirmation or missing information blocks the work. Provide 2–6 concrete options when the answer is a choice; the UI always adds an "Other" free-text option.',
  inputSchema: {
    type: 'object',
    properties: {
      prompt: {
        type: 'string',
        description:
          'Question shown to the human (Markdown allowed). State the decision and its consequence; do not inline the options here.',
      },
      options: {
        type: 'array',
        description:
          'Concrete answers the human can pick. Keep 2–6; the UI always appends "Other / 自定义".',
        maxItems: ASK_HUMAN_MAX_OPTIONS,
        items: {
          type: 'object',
          properties: {
            label: { type: 'string', description: 'Short text shown on the option' },
            value: {
              type: 'string',
              description: 'Value returned to the model; defaults to label',
            },
            description: {
              type: 'string',
              description: 'One line on the consequence or trade-off',
            },
          },
          required: ['label'],
        },
      },
    },
    required: ['prompt'],
  },
  usage:
    '向人工操作者提问并等待回复（human-in-the-loop）。需要确认、取舍或缺失信息时使用；选项放在 options 里（2–6 个），界面会固定追加「Other / 自定义」让用户自由回答。',
  source: 'builtin',
}

/** 兜底 handler：正常路径不会被调用（runner 先拦截）；防误调给出明确错误。 */
export const humanInputHandler: ToolHandler = async (
  _args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<CallToolResult> => {
  log.warn(
    { requestId: ctx.requestId, event: 'human_input.fallback_called' },
    'human_input fallback handler invoked (should be intercepted by runner)',
  )
  return {
    content: [
      {
        type: 'text',
        text: 'human_input must be handled via HITL channel (AgentRunner + hitl_response)',
      },
    ],
    isError: true,
  }
}
