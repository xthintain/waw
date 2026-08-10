// StubLlm 单测：流式产出、中断生效、无密钥即可跑。
import { describe, expect, it } from 'vitest'
import { StubLlm } from '../src/business/stub-llm'

async function collect(stream: AsyncIterable<string>): Promise<string> {
  let out = ''
  for await (const tok of stream) {
    out += tok
  }
  return out
}

describe('StubLlm', () => {
  it('产出非空 token 流', async () => {
    const stub = new StubLlm()
    const text = await collect(stub.stream('你好世界', new AbortController().signal))
    expect(text).toContain('[stub-llm]')
    expect(text).toContain('你好世界')
  })

  it('中断后立即停止产出', async () => {
    const stub = new StubLlm()
    const ac = new AbortController()
    const tokens: string[] = []
    for await (const tok of stub.stream('a b c d e f g h i j', ac.signal)) {
      tokens.push(tok)
      if (tokens.length === 2) {
        ac.abort()
      }
    }
    // 中断后不再产出，且已产出的 token 数有限
    expect(tokens.length).toBeLessThanOrEqual(3)
  })
})
