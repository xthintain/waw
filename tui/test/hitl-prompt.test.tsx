import { describe, expect, it } from 'vitest'
import { render } from 'ink-testing-library'
import { HitlPrompt } from '../src/feed/HitlPrompt.js'

describe('HitlPrompt', () => {
  it('shows the question and optional suggestion', () => {
    const { lastFrame } = render(
      <HitlPrompt hitl={{ id: 'a', prompt: '允许执行?', suggest: 'yes' }} />,
    )
    const f = lastFrame()
    expect(f).toContain('允许执行')
    expect(f).toContain('yes')
  })
})
