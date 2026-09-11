import { describe, expect, it } from 'vitest'
import { commands, filterCommands } from '../src/input/commands.js'
import { fileIndex, filterFiles } from '../src/input/fileIndex.js'

describe('commands', () => {
  it('exposes the five slash commands', () => {
    expect(commands.map((c) => c.name)).toEqual(['new', 'resume', 'clear', 'tools', 'help'])
  })

  it('filterCommands matches by prefix or description', () => {
    expect(filterCommands('ne').map((c) => c.name)).toEqual(['new'])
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
