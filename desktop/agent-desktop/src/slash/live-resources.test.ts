import { describe, expect, it } from 'vitest'
import { hostSlashResources } from './live-resources'
import type { TuiPluginFileRow } from '../agent/tui-host-api'
import type { TuiServerRow } from '../agent/tui-types'

function server(over: Partial<TuiServerRow>): TuiServerRow {
  return {
    id: 'srv',
    name: 'srv',
    transport: 'stdio',
    state: 'connected',
    toolCount: 0,
    pids: [],
    enabled: true,
    origin: 'local',
    ...over,
  }
}

describe('hostSlashResources', () => {
  it('keys a skill book by the id skill::read takes, not its display name', () => {
    const items = hostSlashResources(
      [
        server({
          id: 'waw-spec-specify',
          name: 'Spec: Specify',
          transport: 'file',
          kind: 'skill',
          description: '写规格',
          state: 'idle',
        }),
      ],
      [],
    )
    expect(items).toEqual([
      {
        id: 'waw-spec-specify',
        name: 'waw-spec-specify',
        kind: 'skill',
        description: '写规格',
        loaded: true,
        status: 'idle',
      },
    ])
  })

  it('lists MCP servers and plugin files beside the books', () => {
    const files: TuiPluginFileRow[] = [
      { name: 'remote-agent', file: 'remote-agent.plugin.mjs', dir: '/p', state: 'loaded' },
      { name: 'notes', file: 'notes.plugin.mjs', dir: '/p', state: 'failed', reason: 'boom' },
    ]
    const items = hostSlashResources(
      [
        server({ id: 'gitlab', name: 'gitlab', transport: 'sse' }),
        server({ id: 'book-a', name: 'Book A', transport: 'file', kind: 'skill' }),
      ],
      files,
    )
    expect(items.map((i) => [i.name, i.kind])).toEqual([
      ['gitlab', 'mcp'],
      ['book-a', 'skill'],
      ['remote-agent', 'plugin'],
      ['notes', 'plugin'],
    ])
    expect(items.find((i) => i.name === 'notes')).toMatchObject({
      description: 'boom',
      loaded: false,
      status: 'failed',
    })
  })

  it('keeps the first row when a name resolves twice', () => {
    const items = hostSlashResources(
      [
        server({ id: 'dup', name: 'dup', transport: 'sse' }),
        server({ id: 'dup', name: 'dup', transport: 'sse', description: 'second' }),
      ],
      [],
    )
    expect(items).toHaveLength(1)
    expect(items[0]!.description).toBeUndefined()
  })
})
