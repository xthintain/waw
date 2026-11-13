import { describe, expect, it } from 'vitest'
import { buildToolInventory } from './toolIndex.js'

describe('tool inventory', () => {
  it('carries the usage note beside the description', () => {
    const [entry] = buildToolInventory({
      tools: [
        {
          name: 'fs::read_file',
          description: '读文件',
          usage: '  读之前先 stat  ',
          source: 'builtin',
        },
      ],
      servers: [],
    })
    expect(entry).toMatchObject({
      kind: 'tool',
      name: 'fs::read_file',
      desc: '读文件',
      usage: '读之前先 stat',
      source: 'builtin',
    })
  })

  it('omits usage when the definition has none', () => {
    const [entry] = buildToolInventory({
      tools: [{ name: 'misc::echo', description: 'echo' }],
      servers: [],
    })
    expect(entry).not.toHaveProperty('usage')
  })
})
