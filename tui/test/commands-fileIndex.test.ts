import { describe, expect, it } from 'vitest'
import { commands, filterCommands } from '../src/slash/index.js'
import { fileIndex, filterFiles } from '../src/input/fileIndex.js'
import { filterTools, toolIndex } from '../src/input/toolIndex.js'

describe('commands', () => {
  it('exposes the slash commands', () => {
    expect(commands.map((c) => c.name)).toEqual([
      'new',
      'resume',
      'clear',
      'reasoning',
      'tools',
      'plugins',
      'help',
      'quit',
    ])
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

describe('toolIndex', () => {
  it('exposes the full inventory with kinds', () => {
    expect(toolIndex.length).toBeGreaterThan(0)
    const kinds = new Set(toolIndex.map((t) => t.kind))
    expect(kinds.has('tool')).toBe(true)
    expect(kinds.has('mcp')).toBe(true)
    expect(kinds.has('skill')).toBe(true)
  })

  it('filterTools matches by name or description', () => {
    expect(filterTools('shell::exec').map((t) => t.name)).toContain('shell::exec')
    expect(filterTools('browser').map((t) => t.name)).toContain('mcp-browser')
  })

  it('empty query returns the whole index', () => {
    expect(filterTools('')).toEqual(toolIndex)
  })
})
