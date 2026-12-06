// agent/llm-unconfigured.ts — what a session without an API Key gets instead of a
// model.
//
// There used to be a stub here: a deterministic echo loop that faked thinking, a
// reply and a `misc::echo` call so the UI could be demoed without a key. It read
// as a real answer, so a configured-but-keyless host looked broken rather than
// unconfigured — the user saw "stub echo loop (no apiKey)" in the transcript with
// no hint about what to do. A session with nowhere to send its request now fails
// the turn with one actionable line instead.
import type { LlmProvider } from './llm-provider.js'

/** The message a keyless session shows in place of an answer. */
export function unconfiguredMessage(model: string): string {
  return (
    `未配置模型的 API Key —— 在「设置 → 模型」里给当前 provider 填上 Key 后重试` +
    `（TUI 可用 /model）。当前模型：${model}`
  )
}

/**
 * A typed failure, so the runner can present it as a configuration note rather
 * than as `run failed · …`: nothing about the endpoint or the wire format went
 * wrong, the request was never sent.
 */
export class LlmUnconfiguredError extends Error {
  constructor(readonly model: string) {
    super(unconfiguredMessage(model))
    this.name = 'LlmUnconfiguredError'
  }
}

/**
 * The provider a session without a key resolves to. It throws on the first
 * iteration rather than at resolution: a host must still START without a key —
 * the settings panel is where one gets added, and a throw during composition
 * would take the whole process down before it could draw.
 */
export function createUnconfiguredLlm(model: string): LlmProvider {
  return {
    wireFormat: () => 'openai_chat',
    // eslint-disable-next-line require-yield -- the throw IS the stream
    async *stream() {
      throw new LlmUnconfiguredError(model)
    },
  }
}
