import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  configureGuidanceStore,
  resetGuidanceStore,
  saveGuidanceOverride,
} from '../agent/tool-guidance-store.js'
import { buildToolInventory } from './toolIndex.js'

const dirs: string[] = []

afterEach(() => {
  resetGuidanceStore()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function configuredStore(): string {
  const dir = mkdtempSync(join(tmpdir(), 'waw-guidance-index-'))
  dirs.push(dir)
  configureGuidanceStore(dir)
  return dir
}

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

  it('shows the user edit and keeps the definition note beside it', async () => {
    const dir = configuredStore()
    await saveGuidanceOverride(dir, 'fs::read_file', '只在要改文件时读。')
    const [entry] = buildToolInventory({
      tools: [
        { name: 'fs::read_file', description: '读文件', usage: '读之前先 stat', source: 'builtin' },
      ],
      servers: [],
    })
    expect(entry).toMatchObject({
      usage: '只在要改文件时读。',
      usageDefault: '读之前先 stat',
      overridden: true,
    })
  })

  it('marks a tool customized even when it had no note before', async () => {
    const dir = configuredStore()
    await saveGuidanceOverride(dir, 'misc::now', '要时间基准时取一次。')
    const [entry] = buildToolInventory({
      tools: [{ name: 'misc::now', description: '当前时间', source: 'builtin' }],
      servers: [],
    })
    expect(entry).toMatchObject({
      usage: '要时间基准时取一次。',
      usageDefault: '',
      overridden: true,
    })
  })

  it('does not blame an external server row for a built-in override', async () => {
    const dir = configuredStore()
    await saveGuidanceOverride(dir, 'remote-agent', '内置时代的说明')
    const rows = buildToolInventory({
      tools: [],
      servers: [
        {
          id: 'remote-agent',
          name: 'remote-agent',
          kind: 'mcp',
          transport: 'stdio',
          enabled: true,
          state: 'active',
          toolCount: 3,
          pids: [],
          origin: 'config',
        },
      ],
    })
    expect(rows[0]).not.toHaveProperty('overridden')
    expect(rows[0]).not.toHaveProperty('usage')
  })
})
