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

const USAGE = `在每轮最终总结之前给出可点击的下一步（不阻塞）。这是常规收尾的一部分，不是可选项。

什么时候用：
- 每一轮正常收尾都必须用一次。选项是你对用户下一条消息的预测：结合本轮任务的具体对象、当前状态和已有结论，写出用户接下来最可能发来的 ${SUGGEST_MIN_OPTIONS}–${SUGGEST_MAX_OPTIONS} 条具体消息。
- label 要能直接当作一条用户消息读通，例如「把 P0 三项一起执行」「先只清 journald 限额」「给我看 coredump 的占用明细」；不要写「继续」「好的」「还有什么」这类空泛话术。
- 作为最后一个 tool call 调用，消息里不带正文；随后正常输出最终总结。

什么时候不用：
- 本轮以 misc::ask_human 阻塞等待时：选项已在 ask_human 里给出，不要再叠加 ui::suggest。
- 即使用户需要提供自由文本（路径、账号、一段描述），也要给出 ${SUGGEST_MIN_OPTIONS}–${SUGGEST_MAX_OPTIONS} 个最可能的预测消息，而不是只留一句开放式问题。

规则：
- ${SUGGEST_MIN_OPTIONS}–${SUGGEST_MAX_OPTIONS} 个选项；label 必须能直接当作一条用户消息读通。
- 正文不要重复这些选项；调用后正常收尾，不要等回复。
- 同一轮多次调用以最后一次为准。`

const definition: ToolDefinition = {
  name: SUGGEST_TOOL,
  description:
    'Required before the final reply of every normally finished turn: offer 2–4 clickable messages the user is most likely to send next, predicted from this task’s concrete objects and state (not generic “continue”). Non-blocking: the turn ends normally and a click becomes the user’s next message. When you must wait for an answer, misc::ask_human already carries its own choices.',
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
