// StubLlm 单测：P3 接口——产 LlmStreamItem（text | tool_call）；传 echo 工具时模拟工具调用决定；
// 中断生效；无密钥即可跑。
import { describe, expect, it } from 'vitest'
import { StubLlm } from '../src/business/stub-llm'
import type { LlmMessage, LlmStreamItem } from '../src/business/llm-provider'
import type { OpenAiTool } from '../src/business/tools/surface/tool-registry'

const echoTool: OpenAiTool = {
  type: 'function',
  function: {
    name: 'misc::echo',
    description: 'misc::echo',
    parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  },
}

function userMsg(text: string): LlmMessage[] {
  return [{ role: 'user', content: text }]
}

async function collect(stream: AsyncIterable<LlmStreamItem>): Promise<LlmStreamItem[]> {
  const out: LlmStreamItem[] = []
  for await (const it of stream) {
    out.push(it)
  }
  return out
}

describe('StubLlm', () => {
  it('无工具时仅产文本 text 项', async () => {
    const stub = new StubLlm()
    const items = await collect(stub.stream(userMsg('你好世界'), new AbortController().signal))
    const text = items
      .filter((i) => i.type === 'text')
      .map((i) => (i as { text: string }).text)
      .join('')
    expect(text).toContain('[stub-llm]')
    expect(text).toContain('你好世界')
    expect(items.some((i) => i.type === 'tool_call')).toBe(false)
  })

  it('传 echo 工具时第一轮仅产 tool_call 决定（无 text，等回喂后第二轮再产文本）', async () => {
    const stub = new StubLlm()
    const items = await collect(
      stub.stream(userMsg('hello'), new AbortController().signal, [echoTool]),
    )
    // 工具调用之后是协议终止项：真实 provider 都会这样结束流。
    expect(items.map((i) => i.type)).toEqual(['tool_call', 'finish'])
    const tc = items[0] as {
      type: 'tool_call'
      tool: string
      args: { text: string }
      callId: string
    }
    expect(tc.tool).toBe('misc::echo')
    expect(tc.args.text).toBe('hello')
  })

  it('中断后立即停止产出', async () => {
    const stub = new StubLlm()
    const ac = new AbortController()
    const items: LlmStreamItem[] = []
    for await (const it of stub.stream(userMsg('a b c d e f g h i j'), ac.signal)) {
      items.push(it)
      if (items.filter((i) => i.type === 'text').length === 2) {
        ac.abort()
      }
    }
    expect(items.filter((i) => i.type === 'text').length).toBeLessThanOrEqual(3)
  })
})
