// agent/stub-llm.ts — no-apiKey demo fallback. Deterministic echo tool loop so the
// board UI exercises the full tool call → result → reply cycle without a model.
import type { LlmMessage } from '@waw/llm-compat'
import type { LlmProvider } from './llm.js'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function lastUserText(messages: LlmMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.role === 'user') return typeof m.content === 'string' ? m.content : ''
  }
  return ''
}

/** One echo cycle: first call emits thinking+text+tool_call, then a final text. */
export function createStubLlm(): LlmProvider {
  return {
    async *stream(messages, signal) {
      signal.throwIfAborted?.()
      await sleep(5)
      const userText = lastUserText(messages)
      if (!messages.some((m) => m.role === 'tool')) {
        yield { type: 'thinking', text: 'stub: no apiKey — demo loop' }
        yield { type: 'text', text: `stub echo loop (no apiKey) · received \`${userText}\`` }
        yield {
          type: 'tool_call',
          tool: 'misc::echo',
          args: { text: userText, description: '回显用户输入' },
          callId: 'stub-1',
        }
        yield { type: 'finish', end: 'done', stopReason: 'tool_calls' }
      } else {
        yield { type: 'text', text: 'echo complete (stub)' }
        // Every provider ends its stream with a terminator; the demo must too,
        // or the run loop sees a cut stream instead of a finished turn.
        yield { type: 'finish', end: 'done', stopReason: 'stop' }
      }
    },
  }
}
