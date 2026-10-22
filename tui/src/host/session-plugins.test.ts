/**
 * Host session loads UI plugins against the kernel hub (desktop parity).
 */
import { describe, expect, it } from 'vitest'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { loadConfig } from '../config/index.js'
import { createHostSession } from './session.js'

const PROBE = `
export default function probe(api) {
  if (api.capabilities?.tools) {
    api.tools.register(
      { name: 'probe::echo', description: 'host plugin probe' },
      (args) => String(args.text ?? 'ok'),
    )
  }
}
`

describe('createHostSession plugins', () => {
  it('registers in-process tools from a configDir plugin file', async () => {
    const root = join(tmpdir(), `waw-host-plugins-${Date.now()}`)
    const plugins = join(root, 'plugins')
    mkdirSync(plugins, { recursive: true })
    writeFileSync(join(plugins, 'probe.plugin.mjs'), PROBE, 'utf8')
    writeFileSync(join(root, 'config.json'), JSON.stringify({ plugins: {} }, null, 2), 'utf8')

    const base = loadConfig()
    const session = createHostSession({
      ...base,
      configDir: root,
      plugins: { ...base.plugins, storePath: join(root, 'plugins.json'), disabledPlugins: [] },
    })

    try {
      await session.ready
      const probe = session.pluginFiles().find((f) => f.name === 'probe')
      expect(probe?.state).toBe('loaded')

      const servers = session.feed.pluginServers?.() ?? []
      const row = servers.find((s) => s.id === 'plugin:probe' || s.name === 'probe')
      expect(row?.toolCount ?? 0).toBeGreaterThanOrEqual(1)

      const off = await session.setPluginEnabled('probe', false)
      expect(off.ok).toBe(true)
      const after = session.feed.pluginServers?.() ?? []
      expect(after.some((s) => s.id === 'plugin:probe' && (s.toolCount ?? 0) > 0)).toBe(false)
    } finally {
      await session.dispose()
      rmSync(root, { recursive: true, force: true })
    }
  }, 30_000)
})
