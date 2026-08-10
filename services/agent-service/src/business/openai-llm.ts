// OpenAICompatibleLlm：配置 LLM_API_KEY 后启用。通过 OpenAI 兼容 /chat/completions
// 的 SSE 流式接口逐 token 产出。仅在有密钥时使用；无密钥由 StubLlm 兜底。
import type { LlmConfig, LlmProvider } from './llm-provider'

export class OpenAICompatibleLlm implements LlmProvider {
  constructor(private readonly cfg: LlmConfig) {}

  async *stream(prompt: string, signal: AbortSignal): AsyncIterable<string> {
    const url = `${this.cfg.baseUrl ?? 'https://api.openai.com/v1'}/chat/completions`
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.cfg.apiKey}`,
      },
      body: JSON.stringify({
        model: this.cfg.model,
        temperature: this.cfg.temperature,
        stream: true,
        messages: [{ role: 'user', content: prompt }],
      }),
      signal,
    })
    if (!res.ok || !res.body) {
      throw new Error(`LLM request failed: ${res.status} ${res.statusText}`)
    }

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    for (;;) {
      const { value, done } = await reader.read()
      if (done) {
        break
      }
      buffer += decoder.decode(value, { stream: true })
      // SSE 事件以空行分隔
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed.startsWith('data:')) {
          continue
        }
        const data = trimmed.slice(5).trim()
        if (data === '[DONE]') {
          return
        }
        const delta = extractDelta(data)
        if (delta) {
          yield delta
        }
      }
    }
  }
}

function extractDelta(data: string): string | undefined {
  try {
    const json = JSON.parse(data) as { choices?: { delta?: { content?: string } }[] }
    return json.choices?.[0]?.delta?.content
  } catch {
    return undefined
  }
}
