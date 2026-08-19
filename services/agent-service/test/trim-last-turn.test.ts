import { describe, expect, it } from 'vitest'
import { trimToLastUserTurn } from '../src/business/session/trim-last-turn'

describe('trimToLastUserTurn', () => {
  it('裁掉最后一轮 assistant/tool', () => {
    const msgs = [
      { role: 'user', content: 'a' },
      { role: 'assistant', content: 'half' },
      { role: 'tool', content: 'x' },
    ]
    expect(trimToLastUserTurn(msgs)).toEqual([{ role: 'user', content: 'a' }])
  })

  it('无 user 返回 null', () => {
    expect(trimToLastUserTurn([{ role: 'assistant', content: 'x' }])).toBeNull()
  })
})
