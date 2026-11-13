import { prepareMessagesForWire } from '../flatten-tool-history'
import type { LlmStreamItem, LlmWireAdapter, LlmWireContext, LlmWireFormat } from '../types'
import { AnthropicMessagesWire } from './anthropic-messages'
import { OpenAiChatWire } from './openai-chat'
import { OpenAiResponsesWire } from './openai-responses'
import { wireFormatSupported } from '../endpoint'

const openAi = new OpenAiChatWire()
const anthropic = new AnthropicMessagesWire()
const responses = new OpenAiResponsesWire()

export function getWireAdapter(wireFormat: LlmWireFormat): LlmWireAdapter {
  if (wireFormat === 'anthropic_messages') return anthropic
  if (wireFormat === 'openai_chat') return openAi
  if (wireFormat === 'openai_responses') return responses
  throw new Error(`wire format not implemented yet: ${wireFormat}`)
}

export async function* streamWithProfile(ctx: LlmWireContext): AsyncIterable<LlmStreamItem> {
  if (!wireFormatSupported(ctx.profile.wireFormat)) {
    throw new Error(`unsupported wire format: ${ctx.profile.wireFormat}`)
  }
  const adapter = getWireAdapter(ctx.profile.wireFormat)
  yield* adapter.stream({ ...ctx, messages: prepareMessagesForWire(ctx.messages) })
}

export { OpenAiChatWire, AnthropicMessagesWire, OpenAiResponsesWire }
export { buildResponsesBody } from './responses-request'
export { parseResponsesSse } from './openai-responses'
export {
  WIRE_TOOL_NAME_PATTERN,
  collectCanonicalToolNames,
  createWireToolNameMap,
  looseToolName,
  sanitizeWireToolName,
  wireToolNameMapFromContext,
} from './tool-name'
