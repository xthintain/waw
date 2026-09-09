import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PluginHubStore } from '../src/agent/plugin-hub/plugin-hub-store.js'
import type { StoredPluginHubEntry } from '../src/agent/plugin-hub/plugin-hub-store.js'

function entry(id: string, name: string): StoredPluginHubEntry {
  return {
    id,
    kind: 'mcp',
    name,
    config: { name, command: 'echo', args: ['-n', 'x'] },
    installedAt: '2026-09-08T00:00:00.000Z',
    updatedAt: '2026-09-08T00:00:00.000Z',
  }
}

describe('PluginHubStore（文件模式）', () => {
  it('upsert/remove/find 持久化到 JSON；重开实例可读回', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wah-plugins-'))
    const path = join(dir, 'plugins.json')
    const store = new PluginHubStore(path)
    store.upsert(entry('a', 'alpha'))
    store.upsert(entry('a', 'alpha2'))
    expect(store.findById('a')?.name).toBe('alpha2')
    const reloaded = new PluginHubStore(path)
    expect(reloaded.load().map((e) => e.name)).toEqual(['alpha2'])
    expect(reloaded.remove('a')).toBe(true)
    expect(reloaded.load()).toEqual([])
    rmSync(dir, { recursive: true, force: true })
  })

  it('损坏 JSON 回退空数组；重写格式为 { entries: [...] }', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wah-plugins-'))
    const path = join(dir, 'plugins.json')
    writeFileSync(path, '{ not json', 'utf8')
    const store = new PluginHubStore(path)
    expect(store.load()).toEqual([])
    store.upsert(entry('b', 'beta'))
    const raw = JSON.parse(readFileSync(path, 'utf8'))
    expect(raw.entries.map((e: { id: string }) => e.id)).toEqual(['b'])
    rmSync(dir, { recursive: true, force: true })
  })
})
