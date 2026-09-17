/**
 * The plugin loader — the contract a plugin file is written against.
 *
 * A plugin is a `.mjs` in the user's config directory whose default export is
 * called once with the plugin API. Two properties matter more than the happy
 * path, because a plugin is third-party code running inside the CLI:
 *
 *   · one bad plugin costs ONLY itself. A file that throws on import, exports the
 *     wrong thing, or explodes while mounting must leave the other plugins and
 *     the boot intact — a plugin directory that can make the CLI unstartable is a
 *     worse bug than any plugin.
 *   · nothing is left half-mounted. A plugin that claimed a surface and then
 *     threw gets that surface taken back down: a pane pointing at a render that
 *     does not exist is worse than no pane.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadPlugins } from '../src/plugin/loader.js'
import type { PluginHost } from '../src/plugin/host.js'
import type { MountRequest, PluginLifecycle } from '../src/plugin/model.js'
import type { ServerRow } from '../src/plugin/model.js'

/** A host that records what plugins asked for, without a reducer behind it. */
function spyHost() {
  const mounted: MountRequest[] = []
  const statuses: Array<{ uiId: string; lifecycle: PluginLifecycle; pids?: number[] }> = []
  const unmounted: string[] = []
  const host: PluginHost = {
    mount: (req) => void mounted.push(req),
    status: (uiId, lifecycle, pids) => void statuses.push({ uiId, lifecycle, pids }),
    unmount: (uiId) => void unmounted.push(uiId),
    open: () => {},
    close: () => {},
    closeOf: () => () => {},
  }
  return { host, mounted, statuses, unmounted }
}

/**
 * A plugin directory OUTSIDE the repo, but still tilde-free and inside the
 * bundler's root.
 *
 * `os.tmpdir()` here is `C:\Users\ADMINI~1\AppData\Local\Temp` — an 8.3 path.
 * `pathToFileURL` encodes that tilde as `%7E`, which node decodes and Vite's
 * dynamic-import handler does not, so the plugin import fails in a way that looks
 * like a loader bug and is not one. `node_modules/` is gitignored, always present
 * in a test run, and has no tilde.
 */
const TMP_ROOT = join(process.cwd(), 'node_modules', '.waw-plugins-test')

function pluginDir(files: Record<string, string>): string {
  mkdirSync(TMP_ROOT, { recursive: true })
  const dir = mkdtempSync(join(TMP_ROOT, 'p-'))
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body)
  return dir
}

const deps = (host: PluginHost, dir: string) => ({
  dir,
  host,
  servers: (): ServerRow[] => [],
  addServer: async () => ({ ok: true }),
})

describe('loading a plugin directory', () => {
  it('calls each plugin with an api that names it', async () => {
    const { host, mounted } = spyHost()
    const dir = pluginDir({
      'hello.plugin.mjs': `export default (api) => {
        api.mount({ uiId: 'hello.panel', plugin: api.name, title: 'hello', slot: 'panel', lifecycle: 'boot', pids: [], render: () => null })
      }`,
    })
    const res = await loadPlugins(deps(host, dir))
    expect(res.loaded).toEqual(['hello'])
    expect(res.failed).toEqual([])
    expect(mounted).toHaveLength(1)
    // The api carries the plugin's own name, so a plugin can label itself
    // without being told it.
    expect(mounted[0]).toMatchObject({ uiId: 'hello.panel', plugin: 'hello', slot: 'panel' })
  })

  it('is simply "no plugins" when the directory does not exist', async () => {
    // The normal first-run state, not an error.
    const { host } = spyHost()
    const res = await loadPlugins(deps(host, join(TMP_ROOT, 'not-installed')))
    expect(res).toMatchObject({ loaded: [], failed: [] })
  })

  it("ignores everything that is not a .plugin.mjs — including a plugin's helper", async () => {
    // The case that forced the marker: a plugin ships its MCP server next to
    // itself. Reporting that server as a broken PLUGIN was both wrong and noisy.
    const { host } = spyHost()
    const dir = pluginDir({
      'notes.txt': 'not a plugin',
      'README.md': '# hi',
      'echo-mcp-server.mjs': 'process.stdin.on("data", () => {})',
    })
    const res = await loadPlugins(deps(host, dir))
    expect(res.loaded).toEqual([])
    expect(res.failed).toEqual([])
  })

  it('still fails loudly for a marked plugin whose export is wrong', async () => {
    // The other half of the trade: skipping invalid files silently would hide a
    // real plugin with a typo in its export.
    const { host } = spyHost()
    const dir = pluginDir({ 'typo.plugin.mjs': 'export default { not: "a function" }' })
    const res = await loadPlugins(deps(host, dir))
    expect(res.failed.map((f) => f.file)).toEqual(['typo.plugin.mjs'])
  })
})

describe('a plugin that fails costs only itself', () => {
  it('keeps loading the others, and says which file and why', async () => {
    const { host, mounted } = spyHost()
    const dir = pluginDir({
      'a-good.plugin.mjs': `export default (api) => api.mount({ uiId: 'good', plugin: 'a-good', title: 'g', slot: 'topbar', lifecycle: 'active', pids: [], render: () => null })`,
      'b-broken.plugin.mjs': `throw new Error('module blew up on import')`,
      'c-wrong-shape.plugin.mjs': `export default 42`,
    })
    const res = await loadPlugins(deps(host, dir))
    expect(res.loaded).toEqual(['a-good'])
    expect(res.failed.map((f) => f.file)).toEqual([
      'b-broken.plugin.mjs',
      'c-wrong-shape.plugin.mjs',
    ])
    expect(res.failed[0]!.error).toMatch(/module blew up/)
    expect(res.failed[1]!.error).toMatch(/default export/)
    expect(mounted).toHaveLength(1)
  })

  it('takes back a surface a plugin claimed before it threw', async () => {
    // Otherwise the pane survives, pointing at a render that was never usable.
    const { host, mounted, unmounted } = spyHost()
    const dir = pluginDir({
      'half.plugin.mjs': `export default (api) => {
        api.mount({ uiId: 'half.panel', plugin: 'half', title: 'h', slot: 'panel', lifecycle: 'boot', pids: [], render: () => null })
        throw new Error('died after mounting')
      }`,
    })
    const res = await loadPlugins(deps(host, dir))
    expect(res.loaded).toEqual([])
    expect(mounted.map((m) => m.uiId)).toEqual(['half.panel'])
    expect(unmounted).toEqual(['half.panel'])
  })

  it('reports a rejection the same way as a throw', async () => {
    const { host } = spyHost()
    const dir = pluginDir({
      'async-bad.plugin.mjs': `export default async () => { throw new Error('async boom') }`,
    })
    const res = await loadPlugins(deps(host, dir))
    expect(res.failed[0]).toMatchObject({ file: 'async-bad.plugin.mjs' })
    expect(res.failed[0]!.error).toMatch(/async boom/)
  })
})

describe('disposing what was loaded', () => {
  it('runs each plugin teardown and unmounts every surface', async () => {
    // A plugin that leaves a timer behind keeps the process alive after quit.
    const { host, unmounted } = spyHost()
    const dir = pluginDir({
      'keeper.plugin.mjs': `export default (api) => {
        globalThis.__torn = false
        api.mount({ uiId: 'keeper.panel', plugin: 'keeper', title: 'k', slot: 'panel', lifecycle: 'active', pids: [], render: () => null })
        return () => { globalThis.__torn = true }
      }`,
    })
    const res = await loadPlugins(deps(host, dir))
    res.dispose()
    expect(globalThis.__torn).toBe(true)
    expect(unmounted).toEqual(['keeper.panel'])
  })

  it('does not let one plugin teardown stop the next', async () => {
    const { host } = spyHost()
    const dir = pluginDir({
      'a-throws.plugin.mjs': `export default () => () => { throw new Error('teardown boom') }`,
      'b.plugin.mjs': `export default () => { globalThis.__bTorn = false; return () => { globalThis.__bTorn = true } }`,
    })
    const res = await loadPlugins(deps(host, dir))
    expect(() => res.dispose()).not.toThrow()
    expect(globalThis.__bTorn).toBe(true)
  })
})

describe('the api a plugin is handed', () => {
  it('exposes the UI kit, so a plugin file needs no imports', async () => {
    // The contract is WHICH primitives are there, not what JS type ink gives
    // them: `Box` is a forwardRef object in ink 7, so asserting `function` would
    // be asserting an implementation detail of the UI library.
    const { host } = spyHost()
    const dir = pluginDir({
      'kit.plugin.mjs': `export default (api) => {
        globalThis.__kit = Object.keys(api.ui).sort()
      }`,
    })
    await loadPlugins(deps(host, dir))
    expect(globalThis.__kit).toEqual(['Box', 'Text', 'h', 'useEffect', 'useRef', 'useState'])
  })

  it('exposes the server list and the ability to declare one', async () => {
    const { host } = spyHost()
    const seen: unknown[] = []
    const dir = pluginDir({
      'decl.plugin.mjs': `export default async (api) => {
        globalThis.__servers = api.servers()
        globalThis.__declared = await api.addServer({ id: 'x', name: 'x', transport: 'stdio', command: 'node', autoLoad: true })
      }`,
    })
    const base = deps(host, dir)
    const res = await loadPlugins({
      ...base,
      servers: () => {
        seen.push(1)
        return []
      },
      addServer: async (draft) => {
        globalThis.__draft = draft
        return { ok: true }
      },
    })
    expect(res.loaded).toEqual(['decl'])
    expect(globalThis.__draft).toMatchObject({ id: 'x', command: 'node', autoLoad: true })
  })
})
