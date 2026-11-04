/**
 * The plugin store — which servers the ecosystem knows about, on disk.
 *
 * It records DECLARATIONS, not live state: nothing here starts a process or
 * claims a server is running. That is why it can be read at boot cheaply and
 * why a crashed or uninstalled server costs nothing until something asks for its
 * tools — the store is a list of what COULD be started.
 *
 * A corrupt file must never break the CLI. The store is a convenience, and
 * losing it costs the user a re-import; refusing to boot costs them the tool.
 */
import { describe, expect, it } from 'vitest'
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PluginStore } from '../src/plugin-hub/store.js'
import type { PluginServer } from '../src/plugin-hub/types.js'

const tmp = () => mkdtempSync(join(tmpdir(), 'waw-store-'))

const srv = (id: string, over: Partial<PluginServer> = {}): PluginServer => ({
  id,
  name: id,
  transport: 'stdio',
  command: 'node',
  args: ['server.js'],
  origin: 'config',
  ...over,
})

describe('PluginStore — declarations on disk', () => {
  it('starts empty when the file does not exist', () => {
    const s = new PluginStore(join(tmp(), 'plugins.json'))
    expect(s.list()).toEqual([])
  })

  it('round-trips a server through save and load', () => {
    const path = join(tmp(), 'plugins.json')
    const a = new PluginStore(path)
    a.upsert(srv('fs', { name: 'filesystem', env: { ROOT: '/w' } }))
    const b = new PluginStore(path)
    expect(b.list()).toHaveLength(1)
    expect(b.get('fs')).toMatchObject({
      name: 'filesystem',
      transport: 'stdio',
      command: 'node',
      env: { ROOT: '/w' },
    })
  })

  it('creates the parent directory rather than failing on a fresh install', () => {
    const path = join(tmp(), 'nested', 'deep', 'plugins.json')
    new PluginStore(path).upsert(srv('x'))
    expect(existsSync(path)).toBe(true)
  })

  it('replaces an existing server on upsert instead of duplicating it', () => {
    const s = new PluginStore(join(tmp(), 'plugins.json'))
    s.upsert(srv('a', { command: 'node' }))
    s.upsert(srv('a', { command: 'python' }))
    expect(s.list()).toHaveLength(1)
    expect(s.get('a')?.command).toBe('python')
  })

  it('removes a server by id, and reports whether it was there', () => {
    const s = new PluginStore(join(tmp(), 'plugins.json'))
    s.upsert(srv('a'))
    expect(s.remove('a')).toBe(true)
    expect(s.remove('a')).toBe(false)
    expect(s.list()).toEqual([])
  })

  it('writes readable JSON', () => {
    const path = join(tmp(), 'plugins.json')
    new PluginStore(path).upsert(srv('a'))
    expect(JSON.parse(readFileSync(path, 'utf8')).servers).toHaveLength(1)
  })
})

describe('PluginStore — a broken file must not break the CLI', () => {
  it('starts empty on unparseable JSON rather than throwing', () => {
    const path = join(tmp(), 'plugins.json')
    writeFileSync(path, '{ this is not json')
    expect(() => new PluginStore(path).list()).not.toThrow()
    expect(new PluginStore(path).list()).toEqual([])
  })

  it('keeps the readable entries when one entry is malformed', () => {
    // A single bad entry should cost that entry, not the whole catalogue.
    const path = join(tmp(), 'plugins.json')
    writeFileSync(
      path,
      JSON.stringify({
        servers: [srv('good'), { id: 'bad' }, null, { id: 'x', transport: 'nonsense' }],
      }),
    )
    expect(new PluginStore(path).list().map((s) => s.id)).toEqual(['good'])
  })

  it('ignores a file whose top level is the wrong shape', () => {
    const path = join(tmp(), 'plugins.json')
    writeFileSync(path, JSON.stringify(['not', 'an', 'object']))
    expect(new PluginStore(path).list()).toEqual([])
  })

  it('fills in a missing origin rather than dropping the server', () => {
    const path = join(tmp(), 'plugins.json')
    // `command` is present because a stdio server without one could never start;
    // this case is about the DEFAULTED field, not about validity.
    writeFileSync(
      path,
      JSON.stringify({ servers: [{ id: 'a', name: 'a', transport: 'stdio', command: 'node' }] }),
    )
    expect(new PluginStore(path).get('a')?.origin).toBe('config')
  })
})

describe('PluginStore — built-in and installed skill books', () => {
  const book = (id: string, source: 'builtin' | 'github' = 'builtin'): PluginServer => ({
    id,
    name: id,
    transport: 'file',
    origin: 'skill',
    skill: {
      source,
      ref: source === 'builtin' ? 'waw-tui/builtin' : `acme/${id}`,
      files: ['SKILL.md'],
    },
  })

  it('round-trips a built-in book, provenance included', () => {
    const path = join(tmp(), 'plugins.json')
    new PluginStore(path).upsert(book('waw-tools'))
    expect(new PluginStore(path).get('waw-tools')?.skill).toMatchObject({
      source: 'builtin',
      ref: 'waw-tui/builtin',
    })
  })

  it('still rejects an unknown provenance', () => {
    const path = join(tmp(), 'plugins.json')
    writeFileSync(
      path,
      JSON.stringify({
        servers: [
          {
            id: 'x',
            name: 'x',
            transport: 'file',
            origin: 'skill',
            skill: { source: 'ftp', ref: 'r' },
          },
        ],
      }),
    )
    expect(new PluginStore(path).list()).toEqual([])
  })

  it('ensureDeclaration writes a declaration without touching the off-decision', () => {
    const path = join(tmp(), 'plugins.json')
    // A parked book whose declaration has not been written yet — the state a
    // first boot after switching it off would see.
    writeFileSync(path, JSON.stringify({ servers: [], disabled: ['waw-tools'] }))
    const a = new PluginStore(path)
    expect(a.get('waw-tools')).toBeUndefined()

    // The seeding path. `upsert` here would clear the decision and switch the
    // user's parked book back on, every boot.
    expect(a.ensureDeclaration(book('waw-tools'))).toBe(true)
    const b = new PluginStore(path)
    expect(b.get('waw-tools')).toBeDefined()
    expect(b.disabledIds()).toEqual(['waw-tools'])
  })

  it('ensureDeclaration skips an identical declaration so boot does not rewrite the file', () => {
    const path = join(tmp(), 'plugins.json')
    const a = new PluginStore(path)
    a.ensureDeclaration(book('waw-tools'))
    const before = readFileSync(path, 'utf8')
    expect(a.ensureDeclaration(book('waw-tools'))).toBe(false)
    expect(readFileSync(path, 'utf8')).toBe(before)
  })
})
