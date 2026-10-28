/**
 * The conversation's title: one tool, one job.
 *
 * A mechanism because it owns a piece of the SESSION's state and the sidebar
 * shows it — not because it is large. The title is not a description the model
 * writes into the transcript; it is a rename request the program applies, which
 * is why it goes through the host instead of a file.
 */
import type { BundledHost } from '../../plugin/bundled.js'
import type { ToolDefinition, ToolHandler } from '../../agent/types.js'
import { jsonResult, textResult } from '../../agent/tools/_result.js'

export const TITLE_TOOL_NAME = 'session::set_title'

export function titleTools(host: BundledHost): Array<[ToolDefinition, ToolHandler]> {
  return [
    [
      {
        name: TITLE_TOOL_NAME,
        description:
          'Set the sidebar title for this chat thread. Call once early in a conversation, as soon as the user intent is clear — even when the current title is still the raw first user message. Prefer a short Chinese summary of the intent (≤40 chars).',
        inputSchema: {
          type: 'object',
          properties: {
            title: {
              type: 'string',
              description: 'Short thread title shown in the sidebar (≤40 chars).',
            },
          },
          required: ['title'],
        },
        usage:
          '对话开始后、意图已明确时调用一次，把侧栏从原始用户消息改成 ≤40 字中文标题；不要重复调用。',
        source: 'builtin',
        category: 'session',
      },
      async (args, ctx) => {
        const raw = args.title
        if (typeof raw !== 'string') return textResult('title must be a string', true)
        const title = raw.replace(/\s+/g, ' ').trim()
        if (!title) return textResult('title must not be empty', true)
        if (title === '新会话') return textResult('title must not be the default placeholder', true)
        const normalized = title.slice(0, 40)
        // A run carries ITS conversation's sink. The host's is the fallback for a
        // call made outside a run (a slash command, a test), where "the active
        // conversation" is the only sensible answer.
        ;(ctx.onSessionTitle ?? host.session.setTitle)(normalized)
        return jsonResult({ ok: true, title: normalized })
      },
    ],
  ]
}
