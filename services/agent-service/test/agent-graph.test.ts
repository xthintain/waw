import { describe, expect, it } from 'vitest'
import { runAgent } from '../src/agents/agent-graph'

describe('runAgent (skeleton)', () => {
  it('echoes the input as a token stream', async () => {
    const out = await runAgent({ input: 'hello', agentId: 'a1' })
    expect(out.tokens.length).toBeGreaterThan(0)
    expect(out.tokens.join(' ')).toContain('hello')
  })
})
