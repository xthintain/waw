/**
 * A local OpenAI-compatible endpoint for the PTY suite.
 *
 * A PTY test spawns the real `waw`, so it cannot inject a provider the way an
 * in-process test does. It used to rely on the kernel's no-key stub model, which
 * is gone: a keyless session now fails with a configuration error. What replaces
 * it is this server — a scripted `openai_chat` endpoint the child is pointed at
 * through its own `config.json`. The run therefore goes through the REAL wire
 * path (`@waw/llm-compat`'s SSE parser) and is still deterministic and offline.
 *
 * The script is the same one the in-process double uses (`src/agent/echo-llm.ts`):
 * the first round thinks, says `echo received \`<prompt>\`` and calls
 * `misc::echo` with the prompt; the round after the tool result says
 * `echo complete`.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'

export interface EchoModel {
  /** Write this as `<TUI_CONFIG_DIR>/config.json` before the child starts. */
  config: Record<string, unknown>
  close(): Promise<void>
}

interface ChatBody {
  messages?: Array<{ role?: string; content?: unknown }>
}

function lastUserText(messages: ChatBody['messages']): string {
  for (let i = (messages?.length ?? 0) - 1; i >= 0; i--) {
    const m = messages?.[i]
    if (m?.role === 'user') return typeof m.content === 'string' ? m.content : ''
  }
  return ''
}

function sse(res: ServerResponse, payload: unknown): void {
  res.write(`data: ${JSON.stringify(payload)}\n\n`)
}

function answer(body: string, res: ServerResponse): void {
  let messages: ChatBody['messages'] = []
  try {
    messages = (JSON.parse(body) as ChatBody).messages ?? []
  } catch {
    /* a malformed body still gets a well-formed (if empty) answer */
  }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  if (messages.some((m) => m.role === 'tool')) {
    sse(res, { choices: [{ delta: { content: 'echo complete' }, finish_reason: null }] })
    sse(res, { choices: [{ delta: {}, finish_reason: 'stop' }] })
  } else {
    const text = lastUserText(messages)
    // `reasoning_content` is what the openai_chat parser reads for the thought
    // row; without it the "thinking" assertion below would be testing nothing.
    sse(res, {
      choices: [{ delta: { reasoning_content: '看着输入，回显它' }, finish_reason: null }],
    })
    sse(res, {
      choices: [{ delta: { content: `echo received \`${text}\`` }, finish_reason: null }],
    })
    sse(res, {
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: 'echo-1',
                type: 'function',
                function: {
                  name: 'misc::echo',
                  arguments: JSON.stringify({ text, description: '回显用户输入' }),
                },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    })
    sse(res, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
  }
  res.write('data: [DONE]\n\n')
  res.end()
}

/** Start the endpoint and return the config that points a child at it. */
export async function startEchoModel(): Promise<EchoModel> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => answer(body, res))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('pty: fake model has no port')
  const baseUrl = `http://127.0.0.1:${address.port}/v1`
  const provider = {
    id: 'pty-echo',
    label: 'pty echo',
    baseUrl,
    wireFormat: 'openai_chat',
    model: 'echo',
    apiKey: 'pty-test-key',
  }
  return {
    config: {
      llm: {
        providers: [provider],
        active: provider.id,
        model: provider.model,
        wireFormat: provider.wireFormat,
        baseUrl,
        apiKey: provider.apiKey,
        contextTokens: 128_000,
      },
    },
    close: () =>
      new Promise<void>((resolve) => {
        // The child holds a keep-alive socket; `close()` alone would wait for it
        // and hang afterAll. The session kills the child first, so this only
        // reaps a socket that is already dead.
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}
