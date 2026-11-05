// agent/tools/ask-human.ts — misc::ask_human (intercepted by the runner as a HITL).
import type { HitlOption, ToolDefinition } from '../types.js'
import type { ToolRegistry } from '../tool-registry.js'

export const ASK_HUMAN_TOOL = 'misc::ask_human'

/** Cap option lists: a dialog is a decision, not a menu of everything. */
export const ASK_HUMAN_MAX_OPTIONS = 6

/**
 * The model may send strings or `{ label, value?, description? }` objects.
 * Both are normalized here so every surface (desktop dialog, web modal,
 * terminal) sees the same `HitlOption[]`, and the UI can append "Other".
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

export const askHumanDefinition: ToolDefinition = {
  name: ASK_HUMAN_TOOL,
  description:
    'Ask the human operator a question and wait for the answer. Use when a decision, confirmation or missing information blocks the work. Provide 2–6 concrete options when the answer is a choice; the UI always adds an "Other" free-text option.',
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
  category: 'misc',
}

export function registerAskHumanTool(registry: ToolRegistry): void {
  // Runner intercepts this tool by name before executing it (builds the HITL).
  // This handler is a safety fallback that should never run.
  registry.register(askHumanDefinition, async () => ({
    content: [{ type: 'text', text: 'ask_human must be intercepted by the runner' }],
    isError: true,
  }))
}
