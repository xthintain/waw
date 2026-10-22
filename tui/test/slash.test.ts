import { describe, expect, it } from 'vitest'
import {
  commands,
  completeSlash,
  filterSlash,
  parseSlash,
  slashTarget,
} from '../src/slash/index.js'

describe('slash module — parsing', () => {
  it('splits name and argument', () => {
    expect(parseSlash('/reasoning')).toMatchObject({ name: 'reasoning', arg: '', hasArg: false })
    expect(parseSlash('/reasoning high')).toMatchObject({
      name: 'reasoning',
      arg: 'high',
      hasArg: true,
    })
    // Extra spaces / case are tolerated.
    expect(parseSlash('/REASONING   medium ')).toMatchObject({ name: 'reasoning', arg: 'medium' })
    // A bare slash is a command line with an empty name (the palette lists all).
    expect(parseSlash('/')).toMatchObject({ name: '', arg: '' })
  })

  it('rejects non-slash lines', () => {
    expect(parseSlash('reasoning high')).toBeNull()
    expect(parseSlash('')).toBeNull()
  })
})

describe('slash module — palette list', () => {
  it('matches the NAME part, so an argument never empties the list', () => {
    expect(filterSlash('/rea').map((c) => c.name)).toEqual(['reasoning'])
    // Regression: `/reasoning high` used to match nothing (the whole line was
    // fed to the name filter), so picking it silently did nothing.
    expect(filterSlash('/reasoning high').map((c) => c.name)).toEqual(['reasoning'])
    expect(filterSlash('/reasoning ').map((c) => c.name)).toEqual(['reasoning'])
  })

  it('an empty query lists everything and `/` alone lists everything', () => {
    expect(filterSlash('/')).toHaveLength(commands.length)
    expect(filterSlash('/nonexistent')).toEqual([])
  })

  it('the target prefers the typed name over the cursor row', () => {
    // Typed full name + argument, even with the cursor parked elsewhere.
    expect(slashTarget('/reasoning high', 0)?.name).toBe('reasoning')
    expect(slashTarget('/reasoning', 5)?.name).toBe('reasoning')
    // Partial name → the cursor row decides (the list matches name OR desc).
    const partial = filterSlash('/res')
    expect(partial.length).toBeGreaterThan(1)
    expect(slashTarget('/res', 0)?.name).toBe(partial[0]!.name)
    expect(slashTarget('/nonexistent', 0)).toBeUndefined()
  })
})

describe('slash module — tab completion', () => {
  it('completes the selected command and opens the argument slot', () => {
    expect(completeSlash('/rea', 0)).toBe('/reasoning ')
    expect(completeSlash('/', 0)).toBe(`/${commands[0]!.name} `)
    expect(completeSlash('/reasoning high', 0)).toBe('/reasoning ')
  })

  it('returns null when nothing matches (the key is then a no-op)', () => {
    expect(completeSlash('/nonexistent', 0)).toBeNull()
  })
})

describe('slash module — quit is a first-class command', () => {
  it('is registered (the palette, /help and tab-completion all read this list)', () => {
    expect(commands.map((c) => c.name)).toContain('quit')
    expect(commands.find((c) => c.name === 'quit')?.kb).toBe('Ctrl+C')
  })

  it('resolves from the typed line, and completes from the prefix', () => {
    expect(slashTarget('/quit', 0)?.name).toBe('quit')
    // Typed through the palette's Enter path with a trailing space + no argument.
    expect(slashTarget('/quit ', 0)?.name).toBe('quit')
    expect(filterSlash('/q').map((c) => c.name)).toEqual(['quit'])
    expect(completeSlash('/q', 0)).toBe('/quit ')
  })
})
