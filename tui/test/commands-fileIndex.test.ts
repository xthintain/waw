import { describe, expect, it } from 'vitest'
import { commands, filterCommands } from '../src/slash/index.js'
import { fileIndex, filterFiles } from '../src/input/fileIndex.js'

describe('commands', () => {
  it('exposes the slash commands', () => {
    expect(commands.map((c) => c.name)).toEqual([
      'new',
      'resume',
      'clear',
      'compact',
      'reasoning',
      'tools',
      'plugins',
      'modules',
      'config',
      'model',
      'help',
      'quit',
    ])
  })

  it('filterCommands matches by prefix or description', () => {
    // `ne` matches `new` by name, `reasoning` and `config` by description — a
    // description match is a match, which is the rule the palette has always used.
    expect(filterCommands('ne').map((c) => c.name)).toEqual(['new', 'reasoning', 'config'])
    expect(filterCommands('clear').map((c) => c.name)).toEqual(['clear'])
    // description match
    expect(filterCommands('session').map((c) => c.name)).toContain('resume')
    // empty query returns all
    expect(filterCommands('')).toHaveLength(commands.length)
  })
})

describe('fileIndex', () => {
  it('filterFiles matches a substring', () => {
    const r = filterFiles('reducer')
    expect(r.some((f) => f.path.includes('reducer.ts'))).toBe(true)
  })

  it('filterFiles matches a subsequence (fuzzy)', () => {
    const r = filterFiles('llm')
    expect(r.some((f) => f.path.includes('llm'))).toBe(true)
  })

  it('empty query returns the whole index', () => {
    expect(filterFiles('')).toHaveLength(fileIndex.length)
  })
})
