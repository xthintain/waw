import { describe, expect, it } from 'vitest'
import { buildSystemPrompt } from './system-prompt.js'

describe('buildSystemPrompt', () => {
  it('mentions the workspace root and tool rules', () => {
    const p = buildSystemPrompt({ workspaceRoot: 'D:/ws' })
    expect(p).toContain('D:/ws')
    expect(p).toContain('shell::exec')
    expect(p).toContain('pwsh')
  })
})
