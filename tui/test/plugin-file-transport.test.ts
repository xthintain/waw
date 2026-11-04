/**
 * `transport: 'file'` — a skill book is a server row with no process and no tools.
 *
 * These cases pin the three properties the rest of the feature relies on: the
 * book is active the moment it is declared, `tool::load` never starts it while
 * looking for someone else's tool, and enable/disable/remove behave like any
 * other server.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { PluginHub } from '../src/plugin-hub/hub.js'
import { PluginStore } from '../src/plugin-hub/store.js'
import type { McpConnection } from '../src/plugin-hub/mcp-client.js'
import type { PluginServer } from '../src/plugin-hub/types.js'

function book(id: string, over: Partial<PluginServer> = {}): PluginServer {
  return {
    id,
    name: id,
    transport: 'file',
    origin: 'skill',
    skill: { source: 'clawhub', ref: `awspace/${id}`, files: ['SKILL.md'] },
    ...over,
  }
}

function mkHub(servers: PluginServer[]) {
  const made: string[] = []
  const hub = new PluginHub({
    servers,
    connect: (s) => {
      made.push(s.id)
      return {
        id: s.id,
        connect: vi.fn(async () => {}),
        listTools: vi.fn(async () => []),
        call: vi.fn(async () => ({ content: [] })),
        close: vi.fn(async () => {}),
      } as unknown as McpConnection
    },
  })
  return { hub, made }
}

describe('PluginHub — skill books', () => {
  it('is active with zero tools and never opens a connection', () => {
    const { hub, made } = mkHub([book('pdf')])
    const st = hub.status()[0]!
    expect(st).toMatchObject({ state: 'active', toolCount: 0, transport: 'file' })
    expect(st.skill).toMatchObject({ source: 'clawhub', ref: 'awspace/pdf' })
    expect(made).toEqual([])
  })

  it('is not started while tool::load hunts for an unknown name', async () => {
    const { hub, made } = mkHub([book('pdf')])
    const res = await hub.load(['ghost'])
    expect(res.loaded).toEqual([])
    expect(made).toEqual([])
    expect(hub.status()[0]!.state).toBe('active')
  })

  it('disables, re-enables and removes like any other server', () => {
    const { hub } = mkHub([book('pdf')])
    hub.setEnabled('pdf', false)
    expect(hub.status()[0]).toMatchObject({ state: 'idle', enabled: false })
    hub.setEnabled('pdf', true)
    expect(hub.status()[0]).toMatchObject({ state: 'active', enabled: true })
    expect(hub.removeServer('pdf')).toEqual({ ok: true })
    expect(hub.status()).toEqual([])
  })
})

describe('PluginStore — skill books on disk', () => {
  it('round-trips provenance through save and load', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'waw-skill-store-')), 'plugins.json')
    const a = new PluginStore(path)
    a.upsert(
      book('pdf', {
        skill: {
          source: 'github',
          ref: 'acme/skills/skills/pdf@main',
          githubRepo: 'acme/skills',
          githubRef: 'main',
          subdir: 'skills/pdf',
          files: ['SKILL.md', 'references/forms.md'],
          installedAt: '2026-11-04T00:00:00.000Z',
        },
      }),
    )
    const b = new PluginStore(path)
    expect(b.list()[0]).toMatchObject({
      id: 'pdf',
      transport: 'file',
      origin: 'skill',
      skill: {
        source: 'github',
        ref: 'acme/skills/skills/pdf@main',
        subdir: 'skills/pdf',
        files: ['SKILL.md', 'references/forms.md'],
      },
    })
    const raw = JSON.parse(readFileSync(path, 'utf8')) as { servers: unknown[] }
    expect(raw.servers).toHaveLength(1)
  })

  it('drops a file entry that has no provenance', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'waw-skill-store-')), 'plugins.json')
    writeFileSync(path, JSON.stringify({ servers: [{ id: 'x', transport: 'file' }], disabled: [] }))
    expect(new PluginStore(path).list()).toEqual([])
  })

  it('keeps older stdio entries readable', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'waw-skill-store-')), 'plugins.json')
    writeFileSync(
      path,
      JSON.stringify({
        servers: [{ id: 'fs', transport: 'stdio', command: 'node', origin: 'config' }],
      }),
    )
    expect(new PluginStore(path).list()).toEqual([
      expect.objectContaining({ id: 'fs', transport: 'stdio' }),
    ])
  })
})
