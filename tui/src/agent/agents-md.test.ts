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

  it('falls back to the machine-wide files when the project has none', () => {
    const root = join(tmpdir(), `agents-md-empty-${Date.now()}`)
    mkdirSync(join(root, '.git'), { recursive: true })
    const globalDir = join(tmpdir(), `agents-md-global-${Date.now()}`)
    mkdirSync(globalDir, { recursive: true })
    writeFileSync(join(globalDir, 'AGENTS.md'), 'global rules')
    writeFileSync(join(globalDir, 'CLAUDE.md'), 'global claude rules')

    const found = collectAgentsMd(root, [
      join(globalDir, 'AGENTS.md'),
      join(globalDir, 'CLAUDE.md'),
    ])
    expect(found.map((f) => f.content)).toEqual(['global rules', 'global claude rules'])
    expect(found.every((f) => f.global)).toBe(true)
    // An explicit empty list is how a caller says "project files only".
    expect(collectAgentsMd(root, [])).toEqual([])
  })

  it('never mixes global files into a project that has its own rules', () => {
    const root = join(tmpdir(), `agents-md-own-${Date.now()}`)
    mkdirSync(join(root, '.git'), { recursive: true })
    writeFileSync(join(root, 'CLAUDE.md'), 'project rules')
    const globalDir = join(tmpdir(), `agents-md-global2-${Date.now()}`)
    mkdirSync(globalDir, { recursive: true })
    writeFileSync(join(globalDir, 'AGENTS.md'), 'global rules')

    const found = collectAgentsMd(root, [join(globalDir, 'AGENTS.md')])
    expect(found.map((f) => f.content)).toEqual(['project rules'])
    expect(found.some((f) => f.global)).toBe(false)
  })
})
