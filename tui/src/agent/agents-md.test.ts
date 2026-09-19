import { describe, expect, it } from 'vitest'
import { tmpdir } from 'node:os'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { collectAgentsMd } from './agents-md.js'

describe('collectAgentsMd', () => {
  it('collects AGENTS.md up to the git root and stops', () => {
    const root = join(tmpdir(), `agents-md-${Date.now()}`)
    const sub = join(root, 'src')
    mkdirSync(sub, { recursive: true })
    mkdirSync(join(root, '.git'), { recursive: true })
    writeFileSync(join(root, 'AGENTS.md'), 'root rules')
    writeFileSync(join(sub, 'CLAUDE.md'), 'sub rules')
    const found = collectAgentsMd(sub)
    expect(found.some((f) => f.content.includes('root rules'))).toBe(true)
    expect(found.some((f) => f.content.includes('sub rules'))).toBe(true)
    expect(found.length).toBe(2)
  })
})
