/**
 * `ui::suggest` — clickable next steps at the end of a reply.
 *
 * The non-blocking sibling of `misc::ask_human`: ask_human parks the run until
 * a person answers, which is right when the answer decides what to do next.
 * When the work is DONE and the next move is one of a few obvious choices, the
 * model should close the turn normally and let the reader take a shortcut.
 *
 * The tool returns immediately. It writes the options through the suggest
 * service (which emits one frame and persists the file for a reload), so the
 * desktop draws them under the last message; a click sends the option's value
 * as the user's next message through the ordinary run path.
 */
import { jsonResult } from '../_result.js'
import type { CallToolResult, ToolDefinition, ToolHandler } from '../../types.js'
import type { ToolRegistry } from '../../tool-registry.js'
import { readableModelText } from '../../text-unescape.js'
import {
  normalizeSuggestOptions,
  SUGGEST_MAX_OPTIONS,
  SUGGEST_MIN_OPTIONS,
} from '../../../suggest/types.js'
import type { SuggestService } from '../../../suggest/service.js'

export const SUGGEST_TOOL = 'ui::suggest'

const USAGE = `在答复末尾给出可点击的下一步（不阻塞）。

什么时候用：
- 本轮工作已经收尾，但用户下一步通常只有几种选择（发布/不发布、继续查/先停、修 A/修 B）。
- 把选项放在最终总结末尾，让用户点一下就能作为下一条消息发回，省去手动输入。

什么时候不用：
- 还需要用户先回答才能继续做事 → 用 misc::ask_human（会等待）。
- 需要自由文本（路径、账号、一段描述）→ 直接在正文里问，或 ask_human。
- 已经有明确的下一步要执行 → 直接做，不要问。

规则：
- ${SUGGEST_MIN_OPTIONS}–${SUGGEST_MAX_OPTIONS} 个选项；label 必须能直接当作一条用户消息读通。
- 正文不要重复这些选项；调用后正常收尾，不要等回复。
- 同一轮多次调用以最后一次为准。`

const definition: ToolDefinition = {
  name: SUGGEST_TOOL,
  description:
    'Offer 2–4 clickable next steps under the final reply. Non-blocking: the turn ends normally and a click becomes the user’s next message. Use when the work is finished and the next move is a small choice; use misc::ask_human when you must wait for an answer.',
  inputSchema: {
    type: 'object',
    properties: {
      prompt: {
        type: 'string',
        description: 'Optional one line shown above the buttons (the question they answer)',
      },
      options: {
        type: 'array',
        description: `${SUGGEST_MIN_OPTIONS}–${SUGGEST_MAX_OPTIONS} choices; the label is sent as the user message`,
        minItems: SUGGEST_MIN_OPTIONS,
        maxItems: SUGGEST_MAX_OPTIONS,
        items: {
          type: 'object',
          properties: {
            label: { type: 'string', description: 'Short text on the button' },
            value: {
              type: 'string',
              description: 'Text sent as the user message; defaults to label',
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
    required: ['options'],
  },
  usage: USAGE,
  source: 'builtin',
  category: 'ui',
}

export function registerDesktopSuggestTools(registry: ToolRegistry, suggest: SuggestService): void {
  const handler: ToolHandler = async (args, ctx): Promise<CallToolResult> => {
    const options = normalizeSuggestOptions(args.options)
    if (options.length < SUGGEST_MIN_OPTIONS) {
      return jsonResult(
        { error: `options must contain at least ${SUGGEST_MIN_OPTIONS} distinct choices` },
        true,
      )
    }
    // A prompt is read by a person: undo the escaped newlines a model writes.
    const prompt = readableModelText(String(args.prompt ?? '')).trim()
    const result = await suggest.show(ctx.sessionId, {
      ...(prompt ? { prompt } : {}),
      options,
    })
    if (!result.ok) return jsonResult({ error: result.error }, true)
    return jsonResult({
      ok: true,
      shown: options.length,
      note: 'Options are now clickable under this reply. Do not repeat them in the body; end the turn normally (do not wait).',
    })
  }
  registry.register(definition, handler)
}
