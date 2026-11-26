// agent/echo-llm.ts — a deterministic tool loop for TESTS ONLY.
//
// Production never imports this: a session without an API key resolves to
// `./llm-unconfigured.ts`, which fails the turn with a configuration message.
// This double exists because several suites need a turn that calls a real tool
// (compaction sizes, the edit ledger, subagent nesting, tool-row rendering in a
// PTY) and must do so without a network. It lives beside the module it fakes
// because the tsconfig's `rootDir` is `src` — a helper under `test/` cannot be
// imported from a `src/**/*.test.ts` file.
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

/**
 * One echo cycle: the first call emits thinking + text + a `misc::echo` call, the
 * call after the tool result emits the closing text. The 5ms `sleep` is load
 * bearing — cancellation tests need a turn that is still open when they cancel.
 */
export function createEchoLlm(): LlmProvider {
  return {
    wireFormat: () => 'openai_chat',
    async *stream(messages, signal) {
      signal.throwIfAborted?.()
      await sleep(5)
      const userText = lastUserText(messages)
      if (!messages.some((m) => m.role === 'tool')) {
        yield { type: 'thinking', text: 'echo double — deterministic tool loop' }
        yield { type: 'text', text: `echo received \`${userText}\`` }
        yield {
          type: 'tool_call',
          tool: 'misc::echo',
          args: { text: userText, description: '回显用户输入' },
          callId: 'echo-1',
        }
        yield { type: 'finish', end: 'done', stopReason: 'tool_calls' }
      } else {
        yield { type: 'text', text: 'echo complete' }
        // Every provider ends its stream with a terminator, or the run loop sees
        // a cut stream instead of a finished turn.
        yield { type: 'finish', end: 'done', stopReason: 'stop' }
      }
    },
  }
}
