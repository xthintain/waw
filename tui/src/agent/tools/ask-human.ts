// agent/tools/ask-human.ts — misc::ask_human (intercepted by the runner as a HITL).
import type { ToolDefinition } from '../types.js'
import type { ToolRegistry } from '../tool-registry.js'

export const ASK_HUMAN_TOOL = 'misc::ask_human'

export const askHumanDefinition: ToolDefinition = {
  name: ASK_HUMAN_TOOL,
  description: '向用户提出一个问题并等待回答；答案会作为本次工具结果返回。',
  inputSchema: {
    type: 'object',
    properties: { question: { type: 'string' } },
    required: ['question'],
  },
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
