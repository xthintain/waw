// agent/tools/ask-human.ts — misc::ask_human (intercepted by the runner as a HITL).
import type { ToolDefinition } from '../types.js'
import type { ToolRegistry } from '../tool-registry.js'

export const ASK_HUMAN_TOOL = 'misc::ask_human'

export const askHumanDefinition: ToolDefinition = {
  name: ASK_HUMAN_TOOL,
  description:
    'Ask the human operator a question and wait for the answer. Use when confirmation or missing information is required.',
  inputSchema: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: 'Question shown to the human' },
    },
    required: ['prompt'],
  },
  usage: '向人工操作者提问并等待回复（human-in-the-loop）。需要确认或缺失信息时使用。',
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
